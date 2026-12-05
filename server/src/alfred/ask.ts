// Alfred: a question, answered by a model that uses Setpoint's own queries as tools. The emails
// the answer rests on are its sources. Follow-up turns go in a short thread held here by id. "Ask
// about this email" scopes a thread to one email. When the mail doesn't say, the answer is null and
// `searched` says what Alfred searched ("Couldn't find that in your mail or calendar"). The events
// and tasks an answer rests on are sources too, and the job applications while Jobs registers its
// tools. Anything Alfred would create is a proposal, and a fix a registered module offers (Jobs'
// merge, assign, status…) is one too, applied only by the user through that module's route.
//
// Every model call goes in the AI usage ledger (purpose `alfred`), a stopped one too. A failed call
// saves nothing: the thread stays as it was before the question, so asking again works.
//
// Each model call streams. Whoever asked hears each step of the trail as it's taken and the
// answer's words as `answer`'s input is written (`AskListener`). A question asked with an ask id can
// be stopped by it (POST /api/alfred/asks/:id/stop): the model call ends at once, and the turn is
// kept, marked stopped, with its trail and any words written. Every tool call the model had begun
// is closed with a "stopped by the user" result, and the next question first tells the model the
// user stopped that answer (and, when it had proposed something, that none of it was shown, as a
// stopped turn shows no proposals or fixes), so the transcript a follow-up continues is whole.
//
// The tool loop has a step limit and one reminder when a turn ends without the expected tool call.
// The provider and model are bound when the thread starts. A failure restores the transcript.
// Chats are kept until the user deletes them (chats.ts): Alfred names one in its first answer,
// through `answer`'s `name`, and an archived one takes no follow-up. A check-in's run (checkIns.ts)
// is a question of its own in a new chat, from its saved context alone. A check-in Alfred sets up when
// the user asks (settingCheckIns.ts) goes in with the answer that set it up, as a draft does.
//
// An answer that asks which of a few things the user means keeps the choices it offers (2 to 4, its
// `answer`'s `choices`), none in a check-in's run. A follow-up the page says was pressed counts as
// pressed only when its words are among the choices this chat's answers offered. A pressed choice's
// words are Alfred's, perhaps written after reading mail, so they are never among the messages a
// tool that creates something may quote as the user's own (`owner_instruction`), then or later.
import type {AnswerApplicationOut, AnswerItemOut, AnswerOut, FixProposalOut, AnswerSourceOut, AskContext, AskPage, AskStep, EmphasisOut, ProposalOut} from '@setpoint/shared';
import {asc, eq, inArray} from 'drizzle-orm';
import {withBody} from '../db/bodies.ts';
import * as t from '../db/schema.ts';
import {costMicros} from '../domain/aiCost.ts';
import {localDay, localTime} from '../domain/time.ts';
import {toolWhen} from '../domain/checkInTime.ts';
import {givenName, RUN_GUIDE} from '../domain/alfredChats.ts';
import {answerChoices, wasPressed} from '../domain/alfredChoices.ts';
import {notFound, SetpointError} from '../errors.ts';
import {AI_ENDPOINTS, anthropicConversation} from '../providers/ai/index.ts';
import type {AiEndpoints, ConverseTurn, StreamedTurn, ToolCall, ToolResult} from '../providers/ai/index.ts';
import {partialString} from '../domain/partialJson.ts';
import {getSettings, savedPlaces} from '../settings.ts';
import {isoNow, noteLive, transaction} from '../store.ts';
import type {Store} from '../store.ts';
import type {SyncEngine} from '../sync/engine.ts';
import {ProviderError} from '../sync/errors.ts';
import {aiKeys, anthropicKey} from '../triage/models.ts';
import {chooseAlfredModel} from './models.ts';
import {alfredSystem, alfredTools, ANSWER_NUDGE, fenced, MAX_OUTPUT_TOKENS} from './prompt.ts';
import {attachmentFile} from '../queries/mailBody.ts';
import {inviteOf} from './proposals.ts';
import {deniedTools, permitsOf} from './permissions.ts';
import {enabledRegistrations, offeredRegistrations} from './registered.ts';
import type {AlfredRegistration} from './registered.ts';
import {attachmentAsked, runTool} from './tools.ts';
import type {ToolContext} from './tools.ts';
import {CHECK_IN_TOOL_NAME, DRAFT_TOOL_NAMES, WRITE_BODY_TOOL_NAME} from './prompt.ts';
import {keepCheckIns, presentCheckIns, runCheckInTool} from './settingCheckIns.ts';
import type {CheckInContext, PreparedCheckIn} from './settingCheckIns.ts';
import {earlierDrafts, keepDrafts, presentDrafts, replyingTo, runDraftTool, runWriteBody, UNWRITTEN, unwritten} from './drafting.ts';
import type {DraftingContext, PreparedDraft} from './drafting.ts';

export interface AlfredOptions {
  // The provider's base URL. Tests point it at a fake on 127.0.0.1.
  endpoints?: AiEndpoints;
  timeoutMs?: number;
  // Reads an email's invite for a proposal, and a PDF for read_attachment. Without it, a proposal is
  // the text's and no PDF can be read.
  engine?: SyncEngine | null;
  // Tools a removable module registers (Jobs', from server.ts), offered while it's on.
  registered?: AlfredRegistration[];
}

/** Model turns per question before Alfred gives up (writing a draft's body takes them too) */
export const MAX_STEPS = 10;

// The questions in flight that can be stopped, by the page's ask id.
const inFlight = new WeakMap<Store, Map<string, AbortController>>();

function stoppersOf(store: Store): Map<string, AbortController> {
  let stoppers = inFlight.get(store);
  if (!stoppers) inFlight.set(store, (stoppers = new Map()));
  return stoppers;
}

/** POST /api/alfred/asks/:id/stop: stops that question where it is. One already answered, or unknown, is left be. */
export function stopAlfred(store: Store, askId: string) {
  stoppersOf(store).get(askId)?.abort();
}

/** Whoever asked, hearing the question's trail and words as they come. */
export interface AskListener {
  // A step of the trail, as it's taken.
  step?: (step: AskStep) => void;
  // The answer's words so far, as `answer`'s input is written.
  words?: (text: string) => void;
}

/** The result a tool call gets when the user stopped the answer before it ran. */
export const STOPPED_RESULT = 'Stopped by the user.';
/** Said before the next question after a stopped answer. */
export const STOPPED_NOTE = 'The user stopped your last answer before you finished it.';
/** Added when that answer had prepared a proposal or a fix: a stopped turn shows none. */
export const STOPPED_UNSHOWN = 'Nothing you proposed in it was shown to them.';
/** Added when that answer had readied a draft, written or not: a stopped turn keeps none. */
export const STOPPED_UNSAVED = 'No draft from it was saved to Drafts.';
/** Added when that answer had set up a check-in: a stopped turn keeps none. */
export const STOPPED_NO_CHECK_IN = 'No check-in from it was set up.';

/** A call still being written whose input has all come: its JSON whole. */
function wholeInput(call: {id: string; name: string; partialJson: string}): ToolCall | undefined {
  try {
    const input: unknown = JSON.parse(call.partialJson);
    return input && typeof input === 'object' && !Array.isArray(input) ? {id: call.id, name: call.name, input: input as Record<string, unknown>} : undefined;
  } catch {
    return undefined;
  }
}

// As a tool's own failure says it.
const stoppedResult = (call: {id: string}): ToolResult => ({id: call.id, output: JSON.stringify({error: STOPPED_RESULT}), error: true});

/** A tool call as a step the card can say: what's searched, whose email is read. */
function stepOf(store: Store, name: string, input: Record<string, unknown> | null, registered: AlfredRegistration[]): AskStep | null {
  const owner = registered.find(one => one.tools.some(tool => tool.name === name));
  if (owner) return owner.step(store, name, input);
  if (name === 'search_mail' && typeof input?.query === 'string') return {tool: 'search_mail', query: input.query};
  if (name === 'get_email') {
    const id = Number(input?.message_id);
    const row = Number.isSafeInteger(id) ? store.db.select({organisation: t.messages.organisation, fromName: t.messages.fromName}).from(t.messages).where(eq(t.messages.id, id)).get() : undefined;
    return row ? {tool: 'get_email', from: row.organisation ?? row.fromName} : null;
  }
  if (name === 'list_items') return {tool: 'list_items'};
  if (name === 'search_calendar' && typeof input?.query === 'string') return {tool: 'search_calendar', query: input.query};
  if (name === 'propose_item' && (input?.kind === 'event' || input?.kind === 'task')) return {tool: 'propose_item', kind: input.kind};
  if (name === 'propose_change') return {tool: 'propose_change'};
  if (name === 'draft_email' && (input?.kind === 'reply' || input?.kind === 'new')) {
    if (input.kind === 'new') return typeof input.to === 'string' && input.to.trim() ? {tool: 'draft_email', kind: 'new', to: input.to.trim().slice(0, 80)} : null;
    // Named by whom the reply answers: the thread's newest email the user didn't send.
    const answered = replyingTo(store, Number(input.message_id));
    return answered ? {tool: 'draft_email', kind: 'reply', to: answered.sent ? answered.toName : answered.organisation ?? answered.fromName} : null;
  }
  if (name === 'revise_draft') return {tool: 'revise_draft'};
  if (name === CHECK_IN_TOOL_NAME) return {tool: 'set_check_in'};
  return null;
}

type Conversation = typeof t.alfredConversations.$inferSelect;
type Turn = typeof t.alfredTurns.$inferSelect;

const BODY_LIMIT = 20_000;

/** The email Ask about this email attaches to the thread's first question. */
function aboutEmail(store: Store, messageId: number, question: string): string {
  const row = withBody(store.db, store.db.select().from(t.messages).where(eq(t.messages.id, messageId)).get()!);
  const account = store.db.select({label: t.accounts.label}).from(t.accounts).where(eq(t.accounts.id, row.accountId)).get();
  const body = row.bodyText.length > BODY_LIMIT ? `${row.bodyText.slice(0, BODY_LIMIT)}\n[…the rest of this email was cut]` : row.bodyText;
  return [
    `The user is reading this email (message_id ${row.id}, ${account?.label ?? 'an account'}, ${localDay(row.receivedAt, store.timeZone)} ${localTime(row.receivedAt, store.timeZone)}) and asks about it.`,
    fenced(row.id, [`From: ${row.fromName} <${row.fromAddress}>${row.organisation ? ` (${row.organisation})` : ''}`, `Subject: ${row.subject}`, `Key date: ${row.keyDate ?? 'none'}`, '', body].join('\n')),
    `The user's question: ${question}`,
  ].join('\n\n');
}

const PAGE_NAMES: Record<AskPage, string> = {
  inbox: 'Inbox', sent: 'Sent', drafts: 'Drafts', snoozed: 'Snoozed', scheduled: 'Scheduled', calendar: 'Calendar', news: 'News', jobs: 'Jobs', alfred: 'Alfred', settings: 'Settings',
};

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const withWeekday = (date: string) => `${WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]} ${date}`;

/**
 * What was on screen when a thread's first question was asked from ⌘K or the phone's button, as one
 * line before the question: the page, the dates in view on the Calendar, and what's open. Built from
 * ids and dates only, and an open item's own title.
 */
export function contextLine(store: Store, context: AskContext, registered: AlfredRegistration[] = []): string {
  let open = 'with nothing open';
  if (context.email_id !== undefined) {
    open = `with the email message_id ${context.email_id} open (read it with get_email)`;
  } else if (context.item) {
    const row = store.db.select({kind: t.items.kind, title: t.items.title}).from(t.items).where(eq(t.items.id, context.item.id)).get();
    const key = context.item.at ? `${context.item.id}@${context.item.at}` : String(context.item.id);
    open = row ? `with the calendar ${row.kind} ${JSON.stringify(row.title)} open (key ${key})` : 'with nothing open';
  } else if (context.application_id !== undefined) {
    open = registered[0]?.openApplication(context.application_id) ?? `with job application ${context.application_id} open`;
  }
  const viewing = context.dates ? `, viewing ${withWeekday(context.dates.from)} to ${withWeekday(context.dates.to)}` : '';
  const means = [open !== 'with nothing open' && '"this" is what\'s open', viewing && 'a weekday is the one in view'].filter(Boolean).join(', and ');
  return `The user is on ${PAGE_NAMES[context.page]}${viewing}, ${open}.${means ? ` So ${means}.` : ''}`;
}

/** Each phrase's first place in the text, for bold runs. */
function emphasisOf(text: string, phrases: string[]): EmphasisOut[] {
  const runs: EmphasisOut[] = [];
  for (const phrase of phrases) {
    if (!phrase.trim()) continue;
    const start = text.indexOf(phrase);
    if (start >= 0 && !runs.some(run => start < run.end && start + phrase.length > run.start)) runs.push({start, end: start + phrase.length});
  }
  return runs.sort((a, b) => a.start - b.start);
}

function sourcesOf(store: Store, ids: number[]): AnswerSourceOut[] {
  if (!ids.length) return [];
  const rows = new Map(store.db.select().from(t.messages).where(inArray(t.messages.id, ids)).all().map(row => [row.id, row]));
  return ids.flatMap(id => {
    const row = rows.get(id);
    return row ? [{message_id: row.id, account_id: row.accountId, subject: row.subject, organisation: row.organisation, from_name: row.fromName, received_at: row.receivedAt, pinned: row.pinnedAt !== null}] : [];
  });
}

/**
 * The emails cited, one per mail thread: its newest the user didn't send (or, with only their own
 * replies cited, the newest of those), where the thread is first cited. The reader shows the rest.
 */
function onePerThread(store: Store, ids: number[]): number[] {
  if (ids.length < 2) return ids;
  const rows = store.db.select({id: t.messages.id, accountId: t.messages.accountId, threadId: t.messages.threadId, sent: t.messages.sent, receivedAt: t.messages.receivedAt})
    .from(t.messages).where(inArray(t.messages.id, ids)).all();
  const byId = new Map(rows.map(row => [row.id, row]));
  const threads = new Map<string, (typeof rows)[number]>();
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) continue;
    const key = `${row.accountId} ${row.threadId}`;
    const kept = threads.get(key);
    const better = !kept || (kept.sent && !row.sent) || (kept.sent === row.sent && row.receivedAt > kept.receivedAt);
    // A Map keeps the place a key was first set, so the thread stays where it was first cited.
    if (better) threads.set(key, row);
  }
  return [...threads.values()].map(row => row.id);
}

/** A turn as the Answer card shows it. */
export function present(store: Store, conversationId: number, turn: Turn): AnswerOut {
  const fixes: FixProposalOut[] = turn.fixes.map(({evidence_ids: evidence, ...fix}) => ({...fix, evidence: sourcesOf(store, evidence)}));
  return {
    conversation_id: conversationId, turn_id: turn.id, at: turn.at, question: turn.question, answer: turn.answer, emphasis: turn.emphasis,
    sources: sourcesOf(store, turn.sourceIds), items: turn.itemSources, applications: turn.applicationSources, searched: turn.searched, proposals: turn.proposals, fixes,
    trail: turn.trail, stopped: turn.stopped, choices: turn.choices, pressed: turn.pressed, drafts: presentDrafts(store, turn.id, turn.drafts), check_ins: presentCheckIns(store, turn.id, turn.checkIns),
  };
}

/** Whether a chat can no longer be continued: begun on OpenAI, when it was a provider, with a transcript Claude can't continue. */
export const ended = (thread: Pick<Conversation, 'provider'>) => thread.provider !== 'anthropic';

/** Marks the thread's proposals before `turnId` that weren't acted on as replaced. */
function replaceEarlier(store: Store, conversationId: number, turnId: number) {
  const turns = store.db.select({id: t.alfredTurns.id, proposals: t.alfredTurns.proposals}).from(t.alfredTurns).where(eq(t.alfredTurns.conversationId, conversationId)).all();
  for (const turn of turns) {
    if (turn.id >= turnId || !turn.proposals.some(proposal => !proposal.acted && !proposal.replaced)) continue;
    const proposals = turn.proposals.map(proposal => (proposal.acted ? proposal : {...proposal, replaced: true}));
    store.db.update(t.alfredTurns).set({proposals}).where(eq(t.alfredTurns.id, turn.id)).run();
  }
}

/**
 * POST /api/alfred/acted with `fix`: an answer's fix was applied, so the next question says so, or
 * undone, so it no longer is (and one already said is said again, undone).
 */
export function fixActed(store: Store, turnId: number, index: number, acted: boolean) {
  const turn = store.db.select({fixes: t.alfredTurns.fixes}).from(t.alfredTurns).where(eq(t.alfredTurns.id, turnId)).get();
  if (!turn?.fixes[index]) throw notFound('No such fix.');
  const fixes = turn.fixes.map((fix, at) => (at === index ? {...fix, acted} : fix));
  store.db.update(t.alfredTurns).set({fixes}).where(eq(t.alfredTurns.id, turnId)).run();
}

/**
 * POST /api/alfred/acted: an answer's proposal was created or saved, so a later one leaves it be
 * and the next question says so. Acted wins over replaced.
 */
export function proposalActed(store: Store, turnId: number, index: number) {
  const turn = store.db.select({proposals: t.alfredTurns.proposals}).from(t.alfredTurns).where(eq(t.alfredTurns.id, turnId)).get();
  const proposal = turn?.proposals[index];
  if (!turn || !proposal) throw notFound('No such proposal.');
  if (proposal.acted && !proposal.replaced) return;
  const proposals = turn.proposals.map((one, at) => {
    if (at !== index) return one;
    const {replaced: _replaced, ...kept} = one;
    return {...kept, acted: true};
  });
  store.db.update(t.alfredTurns).set({proposals}).where(eq(t.alfredTurns.id, turnId)).run();
}

/** The emails as an answer's sources show them, for a check-in's saved ones. */
export const answerSources = sourcesOf;

function recordUsage(store: Store, turn: ConverseTurn | StreamedTurn, messageId: number | null) {
  store.db.insert(t.aiUsage).values({
    at: isoNow(store), provider: turn.provider, model: turn.model, purpose: 'alfred', messageId,
    inputTokens: turn.usage.inputTokens, outputTokens: turn.usage.outputTokens, cachedTokens: turn.usage.cachedTokens,
    costMicros: costMicros(turn.model, turn.usage) ?? 0,
  }).run();
}

interface Final {
  found: boolean;
  text: string;
  sourceIds: number[];
  itemKeys: string[];
  applicationIds: number[];
  emphasis: string[];
  // A chat's name, given in its first answer.
  name: string | null;
  // A check-in's run: nothing the user needs to read.
  quiet: boolean;
  // The choices it offers when it asks which one the user means, as Setpoint keeps them (none when they fail).
  choices: string[];
}

function finalOf(input: Record<string, unknown> | null): Final {
  const ids = Array.isArray(input?.source_ids) ? input.source_ids : [];
  const phrases = Array.isArray(input?.emphasis) ? input.emphasis : [];
  const keys = Array.isArray(input?.item_keys) ? input.item_keys : [];
  const applications = Array.isArray(input?.application_ids) ? input.application_ids : [];
  return {
    found: input?.found !== false,
    text: typeof input?.text === 'string' ? input.text.trim() : '',
    sourceIds: ids.map(Number).filter(id => Number.isSafeInteger(id) && id > 0),
    itemKeys: keys.filter((key): key is string => typeof key === 'string'),
    applicationIds: applications.map(Number).filter(id => Number.isSafeInteger(id) && id > 0),
    emphasis: phrases.filter((phrase): phrase is string => typeof phrase === 'string'),
    name: givenName(input?.name),
    quiet: input?.quiet === true,
    choices: answerChoices(input?.choices),
  };
}

type AskInput = {question: string; conversation_id?: number; message_id?: number; context?: AskContext; fix?: {turn_id: number; index: number}; ask_id?: string; tab?: boolean; choice?: boolean};

/**
 * A check-in's run, asked by the server (checkIns.ts): a new chat named `name`, its first message
 * the saved context, its emails already seen so the answer may cite them. Asked again, it runs in
 * its chat (`chat`) when that's still there, archived or not: a fresh start from the opening, on
 * Settings › AI's model, its answer a new turn after what was said there. `settle` runs inside the
 * write that keeps the answer, with the chat, the turn and whether it closes quietly.
 */
export interface RunAsk {
  name: string;
  opening: string;
  seen: number[];
  chat?: number | null;
  settle: (conversationId: number, turnId: number, answer: {text: string | null; quiet: boolean}) => void;
}

/** POST /api/alfred/ask: a question, a follow-up in a thread, or one about an email. */
export const askAlfred = (store: Store, input: AskInput, options: AlfredOptions = {}, listener: AskListener = {}): Promise<AnswerOut> =>
  beginAsk(store, input, options)(listener);

/** A check-in's run: its question in a new chat of its own. */
export const askRun = (store: Store, question: string, run: RunAsk, options: AlfredOptions = {}): Promise<AnswerOut> =>
  beginAsk(store, {question}, options, run)();

/**
 * A question, checked before anything is asked (a thread gone or ended, no key throws here), so a
 * stream opens only for one that will be answered. Its ask id can stop it from now on. The function
 * it gives asks it.
 */
export function beginAsk(store: Store, input: AskInput, options: AlfredOptions = {}, checkIn: RunAsk | null = null): (listener?: AskListener) => Promise<AnswerOut> {
  const now = isoNow(store);
  let thread: Conversation | null = null;
  // A run asked again goes on in its chat, not as a follow-up there but a fresh start (so not
  // `thread`), whatever the chat's model or archive.
  const runChat = checkIn?.chat ? store.db.select().from(t.alfredConversations).where(eq(t.alfredConversations.id, checkIn.chat)).get() ?? null : null;
  if (input.conversation_id) {
    thread = store.db.select().from(t.alfredConversations).where(eq(t.alfredConversations.id, input.conversation_id)).get() ?? null;
    if (!thread) throw notFound('No such conversation.');
    if (ended(thread)) throw new SetpointError('conversation_ended', 'This conversation began on a model Setpoint no longer offers; start a new chat.', 410);
    if (thread.archivedAt) throw new SetpointError('conversation_archived', 'This chat is archived; unarchive it to ask more.', 409);
  }
  const scope = thread ? thread.messageId : input.message_id ?? null;
  if (!thread && scope !== null) {
    const email = store.db.select({id: t.messages.id, trashedAt: t.messages.trashedAt}).from(t.messages).where(eq(t.messages.id, scope)).get();
    if (!email || email.trashedAt) throw notFound('No such email.');
  }

  // The model: the thread's own, or Settings › AI's choice for a new thread (a run's too).
  const keys = aiKeys(store);
  const chosen = thread ? {choice: {provider: thread.provider, model: thread.model}, missing: null} : chooseAlfredModel(getSettings(store).ai, keys);
  const apiKey = chosen.choice ? anthropicKey(store) : null;
  if (!chosen.choice || !apiKey) {
    throw new SetpointError('alfred_no_key', chosen.missing ?? `This conversation used ${chosen.choice!.model}; add its key in Settings › AI, or ask again to start over.`, 503);
  }
  const {provider, model} = chosen.choice;
  const endpoints = options.endpoints ?? AI_ENDPOINTS;
  const client = anthropicConversation({apiKey, baseUrl: endpoints.anthropic, timeoutMs: options.timeoutMs});

  const earlier = thread ? store.db.select().from(t.alfredTurns).where(eq(t.alfredTurns.conversationId, thread.id)).orderBy(asc(t.alfredTurns.id)).all() : [];
  let items = [...(thread?.transcript.items ?? [])];
  // Settings › Alfred's rows, read for each question (a run's too): a denied row's tools are left out.
  // The registered tools on for this question (Jobs', while it's on and its reading is allowed).
  const permits = permitsOf(getSettings(store), enabledRegistrations(store, options.registered));
  const denied = deniedTools(permits);
  const registered = offeredRegistrations(enabledRegistrations(store, options.registered), denied);
  // A thread's first question carries the email it's about, or what was on screen.
  // Proposals the user created or saved since Alfred last heard: said before the follow-up, each once,
  // so a change to one goes to the item now on the calendar.
  const noted = new Set(thread?.transcript.noted ?? []);
  const acted = earlier.flatMap(turn => turn.proposals.flatMap((proposal, index) => (proposal.acted && !noted.has(`${turn.id}:${index}`) ? [{key: `${turn.id}:${index}`, turn, proposal}] : [])));
  // Fixes applied since, keyed apart from the proposals ("fix:turn:index"). One undone after it was
  // said is said as undone, and its key goes, so applying it again is said again. Fixes aren't
  // replaced: each stands on its own.
  const fixKey = (turnId: number, index: number) => `fix:${turnId}:${index}`;
  const applied = earlier.flatMap(turn => turn.fixes.flatMap((fix, index) => (fix.acted && !noted.has(fixKey(turn.id, index)) ? [{key: fixKey(turn.id, index), fix}] : [])));
  const undone = earlier.flatMap(turn => turn.fixes.flatMap((fix, index) => (!fix.acted && noted.has(fixKey(turn.id, index)) ? [{key: fixKey(turn.id, index), fix}] : [])));
  const actedLine = [
    ...acted.map(({turn, proposal}) => {
      // Set as a reminder instead: its words and time as set, which may have been edited.
      const set = proposal.reminder === undefined ? undefined : turn.checkIns[proposal.reminder];
      if (set) return `The user set a reminder instead of creating the proposed task ${JSON.stringify(proposal.item.title)}, so no task was created: ${JSON.stringify(set.what)}, ${toolWhen(set.due_at, store.timeZone)}${set.gone ? ', which they have since cancelled' : ''}.`;
      return `The user ${proposal.change ? 'saved the proposed change to' : 'created the proposed'} ${proposal.kind} ${JSON.stringify(proposal.item.title)}.`;
    }),
    ...applied.map(({fix}) => `The user applied the proposed fix ${JSON.stringify(fix.line)}.`),
    ...undone.map(({fix}) => `The user undid the fix ${JSON.stringify(fix.line)}.`),
  ].join(' ');
  // The fix on screen as a follow-up is asked: one of this thread's, in its own words.
  const shownTurn = input.fix ? earlier.find(turn => turn.id === input.fix!.turn_id) : undefined;
  const shownFix = shownTurn?.fixes[input.fix!.index];
  const fixLine = shownTurn && shownFix
    ? `The user is looking at your proposed fix ${input.fix!.index + 1} of ${shownTurn.fixes.length}, ${JSON.stringify(shownFix.line)}${shownFix.acted ? ', which they applied' : ''}, so "this" is that fix.`
    : '';
  const before = [actedLine, fixLine].filter(Boolean).join(' ');
  const firstText = thread ? (before ? `${before}\n\nThe user's question: ${input.question}` : input.question)
    : checkIn ? checkIn.opening
    : scope !== null ? aboutEmail(store, scope, input.question)
      : input.context ? `${contextLine(store, input.context, registered)}\n\nThe user's question: ${input.question}` : input.question;
  // After a stopped answer, the model hears that first.
  const opening = thread?.transcript.note ? `${thread.transcript.note}\n\n${firstText}` : firstText;
  items = client.continueWith(items, opening, thread?.transcript.pending ?? []);

  // A press of one of the choices this chat's answers offered: Alfred's words, not the user's. Any
  // answer's counts, not only the latest: a page not yet showing a reply sent elsewhere still offers them.
  const pressed = input.choice === true && wasPressed(input.question, earlier.flatMap(turn => turn.choices));
  // The user's own messages, the only ones a tool that creates something may quote: never a pressed
  // choice, this one or an earlier one.
  const own = [...earlier.filter(turn => !turn.pressed).map(turn => ({question: turn.question, at: turn.at})), ...(pressed ? [] : [{question: input.question, at: now}])];
  const context: ToolContext = {
    store, read: [], searched: [], proposals: [], invites: new Map(), files: new Map(), documents: new Set(), items: new Map(), registered, applications: new Map(), fixes: [],
    seen: new Set([...(thread?.transcript.seen ?? []), ...(scope !== null ? [scope] : []), ...(checkIn?.seen ?? [])]),
    questions: own.map(one => one.question),
  };
  const system = alfredSystem(localDay(now, store.timeZone), store.timeZone, registered, savedPlaces(store), checkIn ? RUN_GUIDE : null, permits);
  const tools = alfredTools(registered, checkIn !== null, permits);
  // A call to a tool this question doesn't offer (one a chat's earlier answers used, since turned off).
  const offered = new Set(tools.map(tool => tool.name));
  // The drafts Alfred writes: none in a check-in's run, which has no user's message to ask for one.
  const drafting: DraftingContext | null = checkIn || !offered.has('draft_email') ? null : {store, questions: context.questions, seen: context.seen, drafts: [], earlier: earlierDrafts(earlier)};
  // The check-in Alfred sets up: none in a run, which can never set up another.
  const settingUp: CheckInContext | null = checkIn || !offered.has(CHECK_IN_TOOL_NAME) ? null : {
    store, now, asked: own, seen: context.seen, items: context.items!, checkIns: [],
  };

  const stopper = new AbortController();
  const stoppers = stoppersOf(store);
  if (input.ask_id) stoppers.set(input.ask_id, stopper);
  return listener => run(listener).finally(() => {
    if (input.ask_id && stoppers.get(input.ask_id) === stopper) stoppers.delete(input.ask_id);
  });

  async function run(listener: AskListener = {}): Promise<AnswerOut> {
    const signal = stopper.signal;
    let final: Final | null = null;
    let pending: ToolResult[] = [];
    let nudged = false;
    // Told the draft it readied has no body yet (once).
    let unwrittenSaid = false;
    // The trail, as the card shows it: each step once, a step taken twice in a row shown once.
    const trail: AskStep[] = [];
    // Stopped: the answer's words written so far, null for none.
    let stopped: {words: string | null} | null = null;
    const took = (step: AskStep | null) => {
      if (!step || JSON.stringify(trail.at(-1)) === JSON.stringify(step)) return;
      trail.push(step);
      listener.step?.(step);
    };
    let said = '';
    const heard = (text: string) => {
      if (text === said) return;
      said = text;
      listener.words?.(text);
    };
    try {
      for (let step = 0; step < MAX_STEPS && !final && !stopped; step += 1) {
        if (signal.aborted) {
          stopped = {words: null};
          break;
        }
        const turn: StreamedTurn = await client.converseStream({
          model, system, tools, transcript: items, maxOutputTokens: MAX_OUTPUT_TOKENS, signal,
        }, call => {
          // An answer that will be refused for an unwritten draft isn't shown as it's written.
          if (call.name !== 'answer' || (unwritten(drafting) && !unwrittenSaid)) return;
          const words = partialString(call.partialJson, 'text');
          if (words !== null) heard(words.trimStart());
        });
        recordUsage(store, turn, scope);
        items.push(...turn.assistant);
        if (turn.stop === 'stopped') {
          // Stopped while it wrote: an answer already whole stands (its input all come, though its
          // block hadn't yet said it closed), else the words it had written.
          const whole = turn.toolCalls.find(call => call.name === 'answer') ?? (turn.open?.name === 'answer' ? wholeInput(turn.open) : undefined);
          if (whole) {
            final = finalOf(whole.input);
            pending = [...turn.toolCalls, ...(turn.open ? [turn.open] : [])].map(call => (call.id === whole.id ? {id: call.id, output: JSON.stringify({shown: true})} : stoppedResult(call)));
            break;
          }
          const open = turn.open?.name === 'answer' ? partialString(turn.open.partialJson, 'text')?.trim() : null;
          stopped = {words: open || null};
          // Every call it had begun, the one still being written too, is closed as stopped.
          pending = [...turn.toolCalls, ...(turn.open ? [turn.open] : [])].map(stoppedResult);
          break;
        }
        if (turn.stop === 'refusal') throw new SetpointError('alfred_declined', 'The model declined to answer that.', 422);
        if (turn.toolCalls.length) {
          const results: ToolResult[] = [];
          for (const call of turn.toolCalls) {
            if (signal.aborted) {
              results.push(stoppedResult(call));
              continue;
            }
            if (call.name === 'answer' && !final && unwritten(drafting) && !unwrittenSaid) {
              // A draft readied and never written: he's told once, to write it or say he didn't.
              unwrittenSaid = true;
              results.push({id: call.id, output: JSON.stringify({error: UNWRITTEN}), error: true});
              continue;
            }
            if (call.name === 'answer' && !final) {
              final = finalOf(call.input);
              results.push({id: call.id, output: JSON.stringify({shown: true})});
              continue;
            }
            if (!offered.has(call.name)) {
              results.push({id: call.id, output: JSON.stringify({error: denied.has(call.name) ? `${call.name} is turned off in Settings › Alfred.` : `There's no tool called ${call.name}.`}), error: true});
              continue;
            }
            took(stepOf(store, call.name, call.input, registered));
            if ((DRAFT_TOOL_NAMES as readonly string[]).includes(call.name) || call.name === WRITE_BODY_TOOL_NAME) {
              // He readies the draft, then writes its body himself.
              const outcome = !drafting ? {output: JSON.stringify({error: `There's no tool called ${call.name}.`}), error: true}
                : call.name === WRITE_BODY_TOOL_NAME ? runWriteBody(drafting, call.input) : runDraftTool(drafting, call.name, call.input);
              results.push({id: call.id, output: outcome.output, ...(outcome.error ? {error: true} : {})});
              continue;
            }
            if (call.name === CHECK_IN_TOOL_NAME) {
              const outcome = settingUp ? runCheckInTool(settingUp, call.input) : {output: JSON.stringify({error: `There's no tool called ${call.name}.`}), error: true};
              results.push({id: call.id, output: outcome.output, ...(outcome.error ? {error: true} : {})});
              continue;
            }
            if (await prepared(call)) {
              results.push(stoppedResult(call));
              continue;
            }
            const outcome = runTool(context, call.name, call.input);
            results.push({id: call.id, output: outcome.output, ...(outcome.error ? {error: true} : {}), ...(outcome.document ? {document: outcome.document} : {})});
          }
          if (signal.aborted && !final) {
            stopped = {words: null};
            pending = results;
          } else if (final) pending = results;
          else items.push(...client.toolResults(results));
        } else if (!nudged) {
          // One reminder: a turn that ends without the answer tool is asked once more.
          nudged = true;
          items = client.continueWith(items, ANSWER_NUDGE);
        } else {
          final = {found: Boolean(turn.text.trim()), text: turn.text.trim(), sourceIds: [], itemKeys: [], applicationIds: [], emphasis: [], name: null, quiet: false, choices: []};
        }
      }
    } catch (error) {
      if (error instanceof ProviderError) throw new SetpointError('alfred_failed', error.message, 502);
      throw error;
    }
    if (stopped) return keepStopped(stopped.words);
    if (!final) throw new SetpointError('alfred_step_limit', 'Alfred ran out of steps before answering. Try a narrower question.', 422);

    // Sources are the emails the answer names that this thread has seen (one per mail thread), and the events and tasks it
    // names that list_items or search_calendar gave this question. With neither, they are the email it's about, or the
    // ones it read for this answer.
    const found = final.found && Boolean(final.text);
    let sourceIds = found ? onePerThread(store, [...new Set(final.sourceIds.filter(id => context.seen.has(id)))]) : [];
    const itemSources: AnswerItemOut[] = found ? [...new Set(final.itemKeys)].flatMap(key => context.items!.get(key) ?? []) : [];
    const applicationSources: AnswerApplicationOut[] = found ? [...new Set(final.applicationIds)].flatMap(id => context.applications!.get(id) ?? []) : [];
    if (found && !sourceIds.length && !itemSources.length && !applicationSources.length) sourceIds = scope !== null ? [scope] : onePerThread(store, context.read);
    // What it searched. For a question about one email that it couldn't answer without searching, that email.
    const searched = found || context.searched.length || scope === null ? context.searched : sourcesOf(store, [scope]).map(source => source.subject);
    const proposals: ProposalOut[] = context.proposals;
    const fixes = context.fixes ?? [];

    const quiet = final.quiet;
    return save({
      answer: found ? final.text : null, emphasis: found ? emphasisOf(final.text, final.emphasis) : [],
      sourceIds, itemSources, applicationSources, searched, proposals, fixes,
      // A check-in's run asks the user nothing, so it offers none; nor does an answer that couldn't find it.
      choices: found && !checkIn ? final.choices : [],
    }, null, final.name, quiet, drafting?.drafts ?? [], settingUp?.checkIns ?? []);

    /**
     * Readies what a tool call needs that the tools can't wait for: a proposal takes what the email's
     * invite says, and a PDF's bytes come through the email's account (errors leave none). True when
     * the user stopped the answer meanwhile, so the call isn't run.
     */
    async function prepared(call: ToolCall): Promise<boolean> {
      const proposed = call.name === 'propose_item' ? Number(call.input?.message_id) : null;
      if (proposed && context.seen.has(proposed) && !context.invites!.has(proposed)) context.invites!.set(proposed, await inviteOf(store, options.engine ?? null, proposed));
      const pdf = call.name === 'read_attachment' ? attachmentAsked(context, call.input) : null;
      if (pdf && 'id' in pdf && !context.files!.has(pdf.id)) {
        context.files!.set(pdf.id, await attachmentFile(store, options.engine ?? null, pdf.messageId, pdf.id).then(file => new Uint8Array(file.content), () => null));
      }
      return signal.aborted;
    }

    /** The stopped turn, kept: its trail and the words written, and the thread ready to go on from it. */
    function keepStopped(words: string | null): AnswerOut {
      const proposed = context.proposals.length > 0 || (context.fixes?.length ?? 0) > 0;
      const wrote = (drafting?.drafts.length ?? 0) > 0;
      const setUp = (settingUp?.checkIns.length ?? 0) > 0;
      return save({answer: words, emphasis: [], sourceIds: [], itemSources: [], applicationSources: [], searched: [], proposals: [], fixes: [], stopped: true},
        [STOPPED_NOTE, proposed && STOPPED_UNSHOWN, wrote && STOPPED_UNSAVED, setUp && STOPPED_NO_CHECK_IN].filter(Boolean).join(' '));
    }

    /**
     * Saves the thread and its new turn; `note` is said before the next question. A chat not yet
     * named takes the name its answer gave (a run chat has its check-in's).
     */
    function save(answered: Omit<typeof t.alfredTurns.$inferInsert, 'id' | 'conversationId' | 'at' | 'question' | 'trail' | 'drafts' | 'checkIns'>, note: string | null, name: string | null = null, quiet = false, written: PreparedDraft[] = [], setUp: PreparedCheckIn[] = []): AnswerOut {
      return transaction(store, () => {
        const unsaid = new Set(undone.map(one => one.key));
        const kept = [...noted].filter(key => !unsaid.has(key));
        const transcript = {items, pending, seen: [...context.seen], noted: [...kept, ...acted.map(one => one.key), ...applied.map(one => one.key)], ...(note ? {note} : {})};
        let conversationId: number;
        if (thread) {
          conversationId = thread.id;
          // Named now if its first answer was stopped before it named it. Read inside the write, so a rename meanwhile stands.
          const unnamed = name && !checkIn && store.db.select({name: t.alfredConversations.name}).from(t.alfredConversations).where(eq(t.alfredConversations.id, thread.id)).get()?.name === null;
          store.db.update(t.alfredConversations).set({transcript, touchedAt: now, ...(unnamed ? {name} : {})}).where(eq(t.alfredConversations.id, thread.id)).run();
        } else if (runChat) {
          conversationId = runChat.id;
          store.db.update(t.alfredConversations).set({transcript, provider, model, touchedAt: now, archivedAt: null}).where(eq(t.alfredConversations.id, runChat.id)).run();
        } else {
          conversationId = store.db.insert(t.alfredConversations).values({
            messageId: scope, provider, model, transcript, createdAt: now, touchedAt: now, name: checkIn ? checkIn.name : name,
          }).returning({id: t.alfredConversations.id}).get().id;
          // Asked from Alfred's window: it opens as a tab on every device with its first answer.
          if (input.tab && !checkIn) store.db.insert(t.alfredTabs).values({conversationId, openedAt: now}).onConflictDoNothing().run();
        }
        // His drafts go into Drafts with the answer that wrote them.
        const {kept: drafts} = keepDrafts(store, written);
        // And his check-ins go in with the answer that set them up.
        const checkIns = keepCheckIns(store, conversationId, now, setUp);
        const turn = store.db.insert(t.alfredTurns).values({conversationId, at: now, question: input.question, pressed, trail, ...answered, drafts, checkIns}).returning().get();
        // A new proposal replaces the thread's earlier ones not yet created or saved. Read here, inside
        // the write, so a Create pressed while Alfred answered stands.
        if (answered.proposals?.length) replaceEarlier(store, conversationId, turn.id);
        checkIn?.settle(conversationId, turn.id, {text: answered.answer ?? null, quiet});
        noteLive(store, {type: 'alfred', conversations: [conversationId], check_ins: checkIns.map(one => one.check_in_id)});
        return present(store, conversationId, turn);
      });
    }
  }
}
