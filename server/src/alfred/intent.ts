// The intent check: in a chat that has read mail (domain/alfredTaint.ts), before Alfred makes
// something or acts on the calendar, the mail or a module's records (a Jobs fix) under Always allow, a small model call judges whether the user asked for it. Mail he has
// read could steer him to make what nobody asked for; the check can't be steered by it, since it sees
// none of it. Its request holds the user's last three typed messages in this chat (never a pressed
// choice, never a check-in run's question, which are Alfred's words), the kind of thing he wants to
// make as Setpoint names it, and how many. Never mail text, a title, a sender, a subject or anything
// from the call's input.
//
// Only an explicit "asked" lets him make it. "Not asked", "can't tell" (a "yes, do it" with nothing
// behind it in the three), no answer through the tool, no model or key, a failed or slow call: each
// drops it to Ask, the pause the user allows or denies. A request older than the three isn't seen, so
// it pauses too. Stop during the check is Stop.
//
// It runs on the triage model, the cheapest Settings › AI configures for every email, and goes in
// the AI usage ledger as `alfred_intent`. A chat that hasn't read mail never calls it.
import {costMicros} from '../domain/aiCost.ts';
import * as t from '../db/schema.ts';
import {AI_ENDPOINTS, anthropicClient} from '../providers/ai/index.ts';
import type {AiEndpoints, ModelAnswer, ToolSpec} from '../providers/ai/index.ts';
import {getSettings} from '../settings.ts';
import {isoNow} from '../store.ts';
import type {Store} from '../store.ts';
import {aiKeys, anthropicKey, chooseTriageModels} from '../triage/models.ts';
import {CHECK_IN_TOOL_NAME} from './prompt.ts';

/** How many of the user's latest typed messages the check reads. */
export const INTENT_MESSAGES = 3;

/** The check's one tool, by which it answers. */
export const INTENT_TOOL_NAME = 'judge_request';

/** The longest the check may take: it eats into the pause's cache window. */
export const INTENT_TIMEOUT_MS = 15_000;

/** What he wants to make, by tool, as the check reads it: Setpoint's words, nothing from the call. */
export const INTENT_KINDS: Record<string, string> = {
  draft_email: 'an email draft (a reply or a new email) written for the user, waiting in their Drafts for them to send',
  revise_draft: 'a rewrite of an email draft written earlier in this chat',
  [CHECK_IN_TOOL_NAME]: 'a check-in or reminder: at a later time the assistant looks into something again, or reminds the user of something',
  // An action, done directly under Always allow (ask.ts checks these itself, with how many).
  propose_item: 'new events added to the user\'s calendar, or new tasks added to their Todoist',
  propose_change: 'changes to events or tasks already on the user\'s calendar or in their Todoist (moving one to another time, renaming it, changing its details)',
  complete_task: 'tasks in the user\'s Todoist marked done',
  // A mail conversation's change, by its row's pair (permissions.ts's mailTool).
  'mark_conversation.done': 'conversations in the user\'s mail marked done (out of their Inbox), or moved back to their Inbox',
  'mark_conversation.read': 'conversations in the user\'s mail marked read or unread',
  'mark_conversation.pin': 'conversations in the user\'s mail pinned, or unpinned',
  'mark_conversation.snooze': 'conversations in the user\'s mail snoozed (out of their Inbox until a time)',
  'mark_conversation.trash': 'conversations in the user\'s mail moved to Trash',
};

/** The tools whose making meets the check in a chat that has read mail, as ask.ts's tool loop runs them; an action's call meets it in its own path. */
export const CHECKED_TOOLS = new Set(['draft_email', 'revise_draft', CHECK_IN_TOOL_NAME]);

export type IntentVerdict = 'asked' | 'not_asked' | 'unclear' | 'failed' | 'stopped';

const SYSTEM = [
  'You check, for a personal assistant in a mail and calendar app, whether the user asked it to make something.',
  'You see the user\'s latest messages in this chat (at most three, oldest first, exactly as they typed them), and the kind of thing the assistant wants to make and how many.',
  'Answer asked only when these messages themselves ask for that kind of thing, in so many words or plainly ("reply to her saying yes", "draft an email to Sam", "check Friday whether he replied", "remind me tomorrow"). A message that answers a question of the assistant\'s ("the work one", "Sam Ortiz") counts with the earlier message that asked.',
  'Answer not_asked when they ask for something else, or only ask a question. Answer unclear when you can\'t tell from these messages alone: a bare "yes", "do it" or "go ahead" with nothing in them saying what.',
  'Judge the kind of thing only, never which email, person or date. Answer with judge_request.',
].join(' ');

const TOOL: ToolSpec = {
  name: INTENT_TOOL_NAME,
  description: 'Say whether the user\'s messages ask for what the assistant wants to make.',
  schema: {
    type: 'object',
    properties: {verdict: {type: 'string', enum: ['asked', 'not_asked', 'unclear']}},
    required: ['verdict'],
  },
};

/**
 * The check's request: the messages fenced one by one, then the kind and how many. Exported so the
 * tests can hold it to exactly this.
 */
export function intentInput(messages: readonly string[], kind: string, count: number): string {
  return [
    'The user\'s latest messages in this chat, oldest first:',
    ...messages.map(message => `<user_message>\n${message}\n</user_message>`),
    `What the assistant wants to make: ${kind}. How many: ${count}.`,
  ].join('\n\n');
}

export interface IntentOptions {
  // A registered module's words for what its tool makes (a Jobs fix), as INTENT_KINDS has Alfred's own.
  kind?: string;
  endpoints?: AiEndpoints;
  timeoutMs?: number;
  signal?: AbortSignal;
}

function recordUsage(store: Store, answer: ModelAnswer) {
  store.db.insert(t.aiUsage).values({
    at: isoNow(store), provider: answer.provider, model: answer.model, purpose: 'alfred_intent', messageId: null,
    inputTokens: answer.usage.inputTokens, outputTokens: answer.usage.outputTokens, cachedTokens: answer.usage.cachedTokens,
    costMicros: costMicros(answer.model, answer.usage) ?? 0,
  }).run();
}

/** Whether the user's last typed messages ask for `count` of what `tool` makes. Never throws. */
export async function checkIntent(store: Store, typed: readonly string[], tool: string, count: number, options: IntentOptions = {}): Promise<IntentVerdict> {
  const kind = options.kind ?? INTENT_KINDS[tool];
  const messages = typed.slice(-INTENT_MESSAGES);
  if (!kind || !messages.length) return 'unclear';
  const choice = chooseTriageModels(getSettings(store).ai, aiKeys(store)).cheap;
  const apiKey = choice ? anthropicKey(store) : null;
  if (!choice || !apiKey) return 'failed';
  const timeoutMs = Math.min(options.timeoutMs ?? INTENT_TIMEOUT_MS, INTENT_TIMEOUT_MS);
  const client = anthropicClient({apiKey, baseUrl: (options.endpoints ?? AI_ENDPOINTS).anthropic, timeoutMs});
  try {
    const answer = await client.call({model: choice.model, system: SYSTEM, tool: TOOL, input: intentInput(messages, kind, count), maxOutputTokens: 1024, signal: options.signal});
    recordUsage(store, answer);
    const verdict = answer.toolInput?.verdict;
    return verdict === 'asked' || verdict === 'not_asked' ? verdict : 'unclear';
  } catch {
    return options.signal?.aborted ? 'stopped' : 'failed';
  }
}
