// Alfred: a question, answered by a model that uses Setpoint's own queries as tools. The emails
// the answer rests on are its sources. Follow-up turns go in a short thread held here by id. "Ask
// about this email" scopes a thread to one email. When the mail doesn't say, the answer is null and
// `searched` says what Alfred searched ("Couldn't find that in your mail or calendar"). The events
// and tasks an answer rests on are sources too, and the job applications while Jobs registers its
// tools. Anything Alfred would create is a proposal, unless Settings › Alfred lets him do it himself
// (below), and so is a fix a registered module offers (Jobs' merge, assign, status…), applied by the
// user through that module's route.
//
// Every model call goes in the AI usage ledger (purpose `alfred`, the intent check's `alfred_intent`),
// a stopped one too. A failed call saves nothing: the thread stays as it was before the question, so
// asking again works.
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
// A tool whose row in Settings › Alfred is Ask pauses the turn before it runs (pauses.ts): whoever
// asked hears what he wants to do and its deadline, and the tool runs only on Allow. Denied, or
// unanswered by the deadline, its result says so and he carries on without it; Stop ends the turn as
// Stop does. Several reads in one response are asked one at a time, in order, and the trail takes a step
// only once it's allowed. A check-in's run has nobody to ask, so there Ask counts as allowed.
// From its first pause until its turn ends, the question shows in its chat wherever the chat is
// read (answering.ts): a new chat is kept from then, so a reload or another screen finds it.
//
// An answer that asks which of a few things the user means keeps the choices it offers (2 to 4, its
// `answer`'s `choices`), none in a check-in's run. A follow-up the page says was pressed counts as
// pressed only when its words are among the choices this chat's answers offered. A pressed choice's
// words are Alfred's, perhaps written after reading mail, so they are never among the user's own
// messages, then or later: not for the intent check, nor for the words a check-in keeps. Nor is a
// check-in run's question, which is the check-in's own line.
//
// The server decides whether a chat has read mail (domain/alfredTaint.ts), from the tools that ran
// and how it was opened, and keeps it with the chat. In one that has, a draft or a check-in under
// Always allow first meets the intent check (intent.ts): unless it confirms the user asked for it in
// their last three typed messages, it drops to the same pause as Ask. A chat that hasn't read mail
// meets no check, and a row on Ask just asks.
//
// Creating, changing, completing and deleting events and tasks are action rows (permissions.ts): the
// model keeps its four tools (propose_item, propose_change, complete_task, delete_item), and the row
// decides what a call does. Deny proposes it, as before the rows. Ask
// pauses with what he'd do ("Create ‘Dentist’ Tue at 3:00 PM"); Allow does it, and a denial or the
// deadline falls back to the proposal. Always allow does it, first meeting the intent check in a chat
// that has read mail (anything but "asked" drops to Ask), and a change to a repeating event or task
// always asks. A delete never goes above Ask, whatever is stored: it can't be brought back. Done, it goes through the command layer with its record in the same write (acting.ts),
// and the result tells him what happened, so he says "created" only when it was. A question takes up
// to 10 actions, proposals counted.
//
// A registered module's fix (Jobs' propose_fix) has an action row of the module's too (Fix
// applications). Deny proposes it, as before; Ask pauses with the fix's own line; Always allow
// applies it, always first meeting the intent check, since reading the module counts as reading mail.
// Allowed, the module applies it as its route would, in the same write as its record (acting.ts),
// with the module's Undo. Up to five fixes a question, applied and proposed, inside the 10.
//
// A mail conversation's Done, read state, pin, snooze and trash are action rows too, one row each
// pair (snooze and trash one each), over one tool (mark_conversation, its action a field; a
// snooze's day and time aren't part of what the intent check sees either). Deny proposes it, a chip with Apply; Ask pauses with
// the chip's words; Always allow does it, always first meeting the intent check (acting on mail is
// reading it), which sees the row's kind and how many, never the conversation's subject or sender.
// Done, it goes through the Inbox's own functions with its record (mailActions.ts), with Undo. Each
// counts in the 10.
//
// The actions of one row a model call asks about (Ask, or dropped to it) pause once, with a list:
// they're asked about together once the loop reaches a call that isn't an action, or the call's end,
// a pause for each row in the order its first came. The user can untick any before Allow: the ticked
// are done, and the rest fall back to proposals, as a denial does. One alone pauses as before.
//
// A model call that resumes him after a pause isn't counted
// against the step limit, so asking can't use it up. What he did stays done on a stopped or failed
// answer: such a turn is kept for its actions, which nothing rolls back.
import type {AnswerApplicationOut, AnswerItemOut, AnswerOut, FixProposalOut, AnswerSourceOut, AskContext, AskPage, AskPauseOut, AskStep, EmphasisOut, MailAction, MailProposalOut, ProposalAction, ProposalOut} from '@setpoint/shared';
import {MAIL_ACTIONS, proposalAction} from '@setpoint/shared';
import {asc, eq, inArray} from 'drizzle-orm';
import {withBody} from '../db/bodies.ts';
import * as t from '../db/schema.ts';
import type {StoredFix} from '../db/schema.ts';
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
import {actionMode, actionRow, askedTools, deniedTools, MAIL_TOOL, mailTool, permissionRows, permitsOf} from './permissions.ts';
import {actMail, failedMail, mailLine, mailProposalFor} from './mailActions.ts';
import type {AlfredPermission} from './permissions.ts';
import {PAUSE_WINDOW_MS, pausesOfChat, raisePause} from './pauses.ts';
import type {PauseOutcome} from './pauses.ts';
import {answeringEnded, dropIfUnanswered, pauseEnded, pauseShown, trailTaken} from './answering.ts';
import {forModels} from '../domain/searchBody.ts';
import {checkInDue} from '../domain/checkInTime.ts';
import {sheetMoment} from '../domain/checkInSheet.ts';
import {enabledRegistrations, fixingOf, MAX_FIXES, offeredRegistrations} from './registered.ts';
import type {AlfredRegistration, Fixing} from './registered.ts';
import {attachmentAsked, failedCall, isActionTool, proposalFor, proposedResult, runTool} from './tools.ts';
import type {ActionTool} from './tools.ts';
import {act, actFix, actionLine, actionsKept, createInputOf, failedNote, MAX_ACTIONS, presentActions, undoneLines, undoneNoted} from './acting.ts';
import {opensWithMail, readsMail} from '../domain/alfredTaint.ts';
import {CHECKED_TOOLS, checkIntent} from './intent.ts';
import type {IntentVerdict} from './intent.ts';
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
  // Setpoint's own origin, for the "From:" link an item he creates from an email carries.
  origin?: string | null;
  // Tools a removable module registers (Jobs', from server.ts), offered while it's on.
  registered?: AlfredRegistration[];
}

/** Model turns per question before Alfred gives up (writing a draft's body takes them too; resuming after a pause doesn't) */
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
  // A pause for the user's Allow or Deny, and its end, however it ended.
  paused?: (pause: AskPauseOut) => void;
  resumed?: (pauseId: number) => void;
}

// Said after a denied call: never "couldn't find", since he didn't look.
const withoutIt = (why: string) => `Don't ask for it again in this answer: go on without it. If you can't answer without it, answer with found true and say in one line that you didn't because ${why}.`;
/** The result a call under Ask gets when the user denied it. */
export const REFUSED_RESULT = `The user denied this. ${withoutIt('they denied it')}`;
/** The result a call under Ask gets when the user didn't answer by its deadline. */
export const EXPIRED_RESULT = `The user didn't answer in time, so this counts as denied. ${withoutIt('they didn\'t answer in time')}`;

/** The result an action gets past the most a question may do or propose. */
const TOO_MANY = `That's ${MAX_ACTIONS} for this question, the most one question can do or propose, so this wasn't done: don't call it again. Say how many of what they asked for are left, and that they can ask again for those.`;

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

/** What the user does to a proposal of each kind, and what's done once he does it himself. */
/**
 * An action asked about, waiting for its row's pause (the actions of one row in a model call are
 * asked together): its line in the pause, and what its answer does.
 */
interface Asking {
  call: ToolCall;
  row: AlfredPermission;
  line: string;
  // A Jobs fix, counted against MAX_FIXES while it waits.
  fix?: boolean;
  finish: (verdict: PauseOutcome | 'unticked') => ToolResult | Promise<ToolResult>;
}

/** Why an action asked about falls back to a proposal. */
const WHY: Record<'denied' | 'expired' | 'unticked', string> = {
  denied: 'The user denied doing it directly',
  expired: 'The user didn\'t answer in time',
  unticked: 'The user left it out when they allowed the others',
};

const VERB: Record<ProposalAction, string> = {create: 'create', change: 'save', complete: 'complete', delete: 'delete'};
const DONE_WORDS: Record<ProposalAction, string> = {
  create: 'created on the user\'s calendar', change: 'changed on the user\'s calendar', complete: 'marked done in the user\'s Todoist', delete: 'deleted from the user\'s calendar',
};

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
  if (name === 'complete_task') return {tool: 'complete_task'};
  if (name === 'delete_item') return {tool: 'delete_item'};
  if (name === MAIL_TOOL && (MAIL_ACTIONS as readonly unknown[]).includes(input?.action)) return {tool: 'mark_conversation', action: input!.action as MailAction};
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

/**
 * What a pause says he wants to do, as the user reads it: "Search your mail for “lease renewal”",
 * "Write a reply to Jordan", "Set a check-in for Fri, Oct 9, 9:00 AM". From the call's step, else
 * its row's name.
 */
function pauseLine(context: ToolContext, call: ToolCall, row: AlfredPermission): string {
  const {store} = context;
  if (call.name === 'read_attachment') {
    const pdf = attachmentAsked(context, call.input);
    return 'filename' in pdf ? `Read the PDF “${pdf.filename}”` : row.name;
  }
  if (call.name === CHECK_IN_TOOL_NAME) {
    const due = checkInDue(call.input?.date, call.input?.time, store.timeZone, isoNow(store));
    const kind = call.input?.reminder === true ? 'reminder' : 'check-in';
    return 'due_at' in due ? `Set a ${kind} for ${sheetMoment(due.due_at, store.timeZone)}` : `Set a ${kind}`;
  }
  const step = stepOf(store, call.name, call.input, context.registered ?? []);
  if (!step) return row.name;
  if (step.tool === 'search_mail') return `Search your mail for “${step.query}”`;
  if (step.tool === 'get_email') return `Read ${step.from}’s email`;
  if (step.tool === 'list_items') return 'Look at your calendar and tasks';
  if (step.tool === 'search_calendar') return `Search your calendar for “${step.query}”`;
  if (step.tool === 'draft_email') return step.kind === 'reply' ? `Write a reply to ${step.to}` : `Write an email to ${step.to}`;
  if (step.tool === 'revise_draft') return 'Rewrite the draft';
  if (step.tool === 'search_jobs') return step.query ? `Search your applications for “${step.query}”` : 'Look through your applications';
  if (step.tool === 'get_application') return `Read ${step.company}’s application`;
  if (step.tool === 'list_needs_you') return 'Read Jobs’ Needs you';
  if (step.tool === 'jobs_for_emails') return 'Match the emails he read to your applications';
  return row.name;
}

type Conversation = typeof t.alfredConversations.$inferSelect;
type Turn = typeof t.alfredTurns.$inferSelect;

const BODY_LIMIT = 20_000;

/** The email Ask about this email attaches to the thread's first question. */
function aboutEmail(store: Store, messageId: number, question: string): string {
  const row = withBody(store.db, store.db.select().from(t.messages).where(eq(t.messages.id, messageId)).get()!);
  const account = store.db.select({label: t.accounts.label}).from(t.accounts).where(eq(t.accounts.id, row.accountId)).get();
  const read = forModels(row.bodyText);
  const body = read.length > BODY_LIMIT ? `${read.slice(0, BODY_LIMIT)}\n[…the rest of this email was cut]` : read;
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
export function present(store: Store, conversationId: number, turn: Turn, registered: AlfredRegistration[] = []): AnswerOut {
  const fixes: FixProposalOut[] = turn.fixes.map(({evidence_ids: evidence, ...fix}) => ({...fix, evidence: sourcesOf(store, evidence)}));
  return {
    conversation_id: conversationId, turn_id: turn.id, at: turn.at, question: turn.question, answer: turn.answer, emphasis: turn.emphasis,
    sources: sourcesOf(store, turn.sourceIds), items: turn.itemSources, applications: turn.applicationSources, searched: turn.searched, proposals: turn.proposals, fixes, mail: turn.mail,
    trail: turn.trail, stopped: turn.stopped, choices: turn.choices, pressed: turn.pressed, drafts: presentDrafts(store, turn.id, turn.drafts), check_ins: presentCheckIns(store, turn.id, turn.checkIns),
    actions: presentActions(store, turn.id, registered), ...(turn.failed ? {failed: true} : {}),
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
 * POST /api/alfred/acted with `mail`: an answer's mail proposal was applied, so the next question
 * says so, or undone, so it no longer is (and one already said is said again, undone).
 */
export function mailActed(store: Store, turnId: number, index: number, acted: boolean) {
  const turn = store.db.select({mail: t.alfredTurns.mail, conversationId: t.alfredTurns.conversationId}).from(t.alfredTurns).where(eq(t.alfredTurns.id, turnId)).get();
  if (!turn?.mail[index]) throw notFound('No such proposal.');
  const mail = turn.mail.map((one, at) => (at === index ? {...one, acted} : one));
  store.db.update(t.alfredTurns).set({mail}).where(eq(t.alfredTurns.id, turnId)).run();
  // The chat shows it on the user's other screens too: applied, the chip goes; undone, it's back.
  noteLive(store, {type: 'alfred', conversations: [turn.conversationId], check_ins: []});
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
  // Mail proposals applied since, and undone, as fixes are ("mail:turn:index").
  const mailKey = (turnId: number, index: number) => `mail:${turnId}:${index}`;
  const mailApplied = earlier.flatMap(turn => turn.mail.flatMap((one, index) => (one.acted && !noted.has(mailKey(turn.id, index)) ? [{key: mailKey(turn.id, index), one}] : [])));
  const mailUndone = earlier.flatMap(turn => turn.mail.flatMap((one, index) => (!one.acted && noted.has(mailKey(turn.id, index)) ? [{key: mailKey(turn.id, index), one}] : [])));
  const actedLine = [
    ...acted.map(({turn, proposal}) => {
      // Set as a reminder instead: its words and time as set, which may have been edited.
      const set = proposal.reminder === undefined ? undefined : turn.checkIns[proposal.reminder];
      if (set) return `The user set a reminder instead of creating the proposed task ${JSON.stringify(proposal.item.title)}, so no task was created: ${JSON.stringify(set.what)}, ${toolWhen(set.due_at, store.timeZone)}${set.gone ? ', which they have since cancelled' : ''}.`;
      const did = {create: 'created the proposed', change: 'saved the proposed change to', complete: 'completed the', delete: 'deleted the'}[proposalAction(proposal)];
      return `The user ${did} ${proposal.kind} ${JSON.stringify(proposal.item.title)}${proposal.close ? ', as you proposed' : ''}.`;
    }),
    ...applied.map(({fix}) => `The user applied the proposed fix ${JSON.stringify(fix.line)}.`),
    ...undone.map(({fix}) => `The user undid the fix ${JSON.stringify(fix.line)}.`),
    ...mailApplied.map(({one}) => `The user applied your proposal: ${mailLine(one, true, store)}.`),
    ...mailUndone.map(({one}) => `The user undid it after applying your proposal: ${mailLine(one, true, store)}; it's back as it was.`),
  ].join(' ');
  // The fix on screen as a follow-up is asked: one of this thread's, in its own words.
  const shownTurn = input.fix ? earlier.find(turn => turn.id === input.fix!.turn_id) : undefined;
  const shownFix = shownTurn?.fixes[input.fix!.index];
  const fixLine = shownTurn && shownFix
    ? `The user is looking at your proposed fix ${input.fix!.index + 1} of ${shownTurn.fixes.length}, ${JSON.stringify(shownFix.line)}${shownFix.acted ? ', which they applied' : ''}, so "this" is that fix.`
    : '';
  // What the user undid of what he did himself, since he last heard.
  const undid = thread ? undoneLines(store, thread.id) : {line: '', ids: []};
  const before = [actedLine, undid.line, fixLine].filter(Boolean).join(' ');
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
  // The user's own typed messages: never a pressed choice, this one or an earlier one, nor a check-in
  // run's question in its chat (the check-in's line, Alfred's words).
  const own = [...earlier.filter(turn => !turn.pressed && !turn.run).map(turn => ({question: turn.question, at: turn.at})), ...(pressed ? [] : [{question: input.question, at: now}])];
  // Whether the chat holds mail: kept with it, or from how this first question was asked, and set as
  // a tool that reads mail runs.
  let readMail = (thread?.readMail ?? false) || opensWithMail({
    email: scope !== null, emailOpen: input.context?.email_id !== undefined, applicationOpen: input.context?.application_id !== undefined, run: checkIn !== null,
  });
  const context: ToolContext = {
    store, read: [], searched: [], proposals: [], invites: new Map(), files: new Map(), documents: new Set(), items: new Map(), registered, applications: new Map(), fixes: [],
    seen: new Set([...(thread?.transcript.seen ?? []), ...(scope !== null ? [scope] : []), ...(checkIn?.seen ?? [])]),
  };
  const system = alfredSystem(localDay(now, store.timeZone), store.timeZone, registered, savedPlaces(store), checkIn ? RUN_GUIDE : null, permits);
  const tools = alfredTools(registered, checkIn !== null, permits);
  // A call to a tool this question doesn't offer (one a chat's earlier answers used, since turned off).
  const offered = new Set(tools.map(tool => tool.name));
  // The tools that pause for the user, each with its row: none in a check-in's run.
  const asked = checkIn ? new Map<string, AlfredPermission>() : askedTools(permits);
  // The drafts Alfred writes: none in a check-in's run, which has no user's message to ask for one.
  const drafting: DraftingContext | null = checkIn || !offered.has('draft_email') ? null : {store, questions: own.map(one => one.question), seen: context.seen, drafts: [], earlier: earlierDrafts(earlier)};
  // The check-in Alfred sets up: none in a run, which can never set up another.
  const settingUp: CheckInContext | null = checkIn || !offered.has(CHECK_IN_TOOL_NAME) ? null : {
    store, now, asked: own, seen: context.seen, items: context.items!, checkIns: [],
  };

  const stopper = new AbortController();
  const stoppers = stoppersOf(store);
  if (input.ask_id) stoppers.set(input.ask_id, stopper);
  // A new chat kept at its first pause, so it can be read before its answer; and the chat this
  // question shows in, from its first pause (none before, nor without an ask id to answer it by).
  let begun: number | null = null;
  let shownIn: number | null = null;
  return listener => run(listener).catch((error: unknown) => {
    if (begun !== null) dropIfUnanswered(store, begun);
    throw error;
  }).finally(() => {
    if (input.ask_id && stoppers.get(input.ask_id) === stopper) stoppers.delete(input.ask_id);
    if (shownIn !== null) answeringEnded(store, shownIn, input.ask_id!);
  });

  /** A new chat, kept at its first pause with nothing said yet (its first answer fills it in), and opened as a tab when asked from the window. */
  function begin(): number {
    if (begun !== null) return begun;
    begun = transaction(store, () => {
      const id = store.db.insert(t.alfredConversations).values({
        messageId: scope, provider, model, transcript: {items: [], pending: [], seen: []}, createdAt: now, touchedAt: now, name: null, readMail,
      }).returning({id: t.alfredConversations.id}).get().id;
      if (input.tab) store.db.insert(t.alfredTabs).values({conversationId: id, openedAt: now}).onConflictDoNothing().run();
      return id;
    });
    return begun;
  }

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
      if (shownIn !== null) trailTaken(store, shownIn, input.ask_id!, trail);
    };
    // The pauses raised in no chat yet (no ask id), given the new chat's id once kept, and the calls denied (asked again, denied unasked).
    const raised: number[] = [];
    const denials = new Map<string, PauseOutcome>();
    // The intent check's verdict for each kind (and, for an action, how many) this question, asked once: its request is the same each time.
    const intents = new Map<string, Promise<IntentVerdict>>();
    // What he did himself this question (alfred_actions' ids), with their lines, and the calls whose
    // denial fell back to a proposal (so the same call again doesn't stack a second card).
    const actions: number[] = [];
    const actionLines: string[] = [];
    // The keys of the items he acted on (changed, completed or deleted), left out of the answer's cited items.
    const actedKeys = new Set<string>();
    const fellBack = new Set<string>();
    // The fixes he applied himself this question, counted with those proposed against MAX_FIXES, and
    // the applications they touched, left out of the answer's cited ones.
    let fixesDone = 0;
    const fixedApplications = new Set<number>();
    // His proposals to change a mail conversation this question, for the user's Apply.
    const mails: MailProposalOut[] = [];
    // What a question has taken of its MAX_ACTIONS: done, proposed, fixes and mail proposals.
    const taken = () => context.proposals.length + actions.length + (context.fixes?.length ?? 0) + mails.length + waitingCount();
    // The actions this model call asks about, waiting to be asked together, by their row (see `held`).
    const waiting = new Map<string, {row: AlfredPermission; members: {slot: number; ask: Asking}[]}>();
    const waitingCount = (fixes = false) => [...waiting.values()].reduce((sum, group) => sum + group.members.filter(one => !fixes || one.ask.fix).length, 0);
    // A pause was raised in this model call's tools: the call that resumes him isn't a step.
    let raisedNow = false;
    // How many of each action tool he did, all told and before this model call.
    const doneBy = new Map<string, number>();
    let doneEarlier = new Map<string, number>();
    const registeredTools = registered.flatMap(one => one.tools.map(tool => tool.name));
    // When the model call that led to a pause started: its deadline counts from there.
    let callStarted = isoNow(store);
    let said = '';
    const heard = (text: string) => {
      if (text === said) return;
      said = text;
      listener.words?.(text);
    };
    try {
      let steps = 0;
      let resuming = false;
      while (steps < MAX_STEPS && !final && !stopped) {
        if (!resuming) steps += 1;
        resuming = false;
        if (signal.aborted) {
          stopped = {words: null};
          break;
        }
        callStarted = isoNow(store);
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
            if (isActionTool(call.name)) {
              held(results, await actionCall(call, turn.toolCalls));
              continue;
            }
            if (call.name === MAIL_TOOL) {
              // Its result names the conversation, by its subject and sender.
              readMail = true;
              held(results, await mailCall(call, turn.toolCalls));
              continue;
            }
            const fixing = fixingOf(registered, call.name)?.fixing;
            if (fixing) {
              if (readsMail(call.name, registeredTools)) readMail = true;
              held(results, await fixCall(call, turn.toolCalls, fixing));
              continue;
            }
            // Any other call waits for the actions before it to be asked about.
            await askWaiting(results);
            let row = asked.get(call.name);
            if (!row && readMail && makes(call.name)) {
              // A chat that has read mail: unless the check confirms the user asked, it drops to Ask.
              const intent = await intended(call.name);
              if (intent === 'stopped') {
                results.push(stoppedResult(call));
                continue;
              }
              if (intent !== 'asked') row = permissionRows(registered).find(one => one.tools.includes(call.name));
            }
            if (row) {
              const verdict = await pause(call, row);
              if (verdict === 'stopped') {
                results.push(stoppedResult(call));
                continue;
              }
              if (verdict !== 'allowed') {
                results.push({id: call.id, output: JSON.stringify({error: verdict === 'denied' ? REFUSED_RESULT : EXPIRED_RESULT}), error: true});
                continue;
              }
            }
            took(stepOf(store, call.name, call.input, registered));
            if (readsMail(call.name, registeredTools)) readMail = true;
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
          await askWaiting(results);
          resuming = raisedNow;
          raisedNow = false;
          doneEarlier = new Map(doneBy);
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
      // What he did stays done: the turn is kept for it, then the failure goes on as before.
      if (actions.length) keepFailed();
      if (error instanceof ProviderError) throw new SetpointError('alfred_failed', error.message, 502);
      throw error;
    }
    if (stopped) return keepStopped(stopped.words);
    if (!final) {
      if (actions.length) keepFailed();
      throw new SetpointError('alfred_step_limit', 'Alfred ran out of steps before answering. Try a narrower question.', 422);
    }

    // Sources are the emails the answer names that this thread has seen (one per mail thread), and the events and tasks it
    // names that list_items or search_calendar gave this question. With neither, they are the email it's about, or the
    // ones it read for this answer.
    const found = final.found && Boolean(final.text);
    let sourceIds = found ? onePerThread(store, [...new Set(final.sourceIds.filter(id => context.seen.has(id)))]) : [];
    const cited: AnswerItemOut[] = found ? [...new Set(final.itemKeys)].flatMap(key => context.items!.get(key) ?? []) : [];
    // An item he changed, completed or deleted shows once, as his action's line: its cited row would be out of date.
    const itemSources = cited.filter(item => !actedKeys.has(item.key));
    // An application a fix he applied touched shows as his action's line: its cited row would be out of date.
    const named: AnswerApplicationOut[] = found ? [...new Set(final.applicationIds)].flatMap(id => context.applications!.get(id) ?? []) : [];
    const applicationSources = named.filter(application => !fixedApplications.has(application.application_id));
    if (found && !sourceIds.length && !cited.length && !named.length) sourceIds = scope !== null ? [scope] : onePerThread(store, context.read);
    // What it searched. For a question about one email that it couldn't answer without searching, that email.
    const searched = found || context.searched.length || scope === null ? context.searched : sourcesOf(store, [scope]).map(source => source.subject);
    const proposals: ProposalOut[] = context.proposals;
    const fixes = context.fixes ?? [];

    const quiet = final.quiet;
    return save({
      answer: found ? final.text : null, emphasis: found ? emphasisOf(final.text, final.emphasis) : [],
      sourceIds, itemSources, applicationSources, searched, proposals, fixes, mail: mails,
      // A check-in's run asks the user nothing, so it offers none; nor does an answer that couldn't find it.
      choices: found && !checkIn ? final.choices : [],
    }, null, final.name, quiet, drafting?.drafts ?? [], settingUp?.checkIns ?? []);

    /**
     * Pauses for the user's Allow or Deny: its deadline one cache window from the start of the
     * model call that led to it. The same call denied before in this question is denied again unasked.
     */
    async function pause(call: ToolCall, row: AlfredPermission, line: string = pauseLine(context, call, row)) {
      const key = `${call.name} ${JSON.stringify(call.input)}`;
      const before = denials.get(key);
      if (before) return before;
      raisedNow = true;
      const verdict = (await raise(call.name, line)).outcome;
      if (verdict === 'denied' || verdict === 'expired') denials.set(key, verdict);
      return verdict;
    }

    /**
     * An action call's result, or its place kept while it waits to be asked about: the actions of
     * one row in one model call are asked about together, once the loop reaches a call that isn't
     * an action, or the model call's end.
     */
    function held(results: ToolResult[], prepared: ToolResult | Asking) {
      if (!('finish' in prepared)) {
        results.push(prepared);
        return;
      }
      const slot = results.push(stoppedResult(prepared.call)) - 1;
      const group = waiting.get(prepared.row.id) ?? {row: prepared.row, members: []};
      group.members.push({slot, ask: prepared});
      waiting.set(prepared.row.id, group);
    }

    /**
     * Asks about the actions waiting, a pause for each row in the order its first came, and puts
     * each one's result in its place. One alone pauses as any call does; several pause once, with
     * a list the user can untick. A call denied before in this question is denied again unasked.
     */
    async function askWaiting(results: ToolResult[]) {
      while (waiting.size) {
        const [id, group] = waiting.entries().next().value!;
        const keyOf = (ask: Asking) => `${ask.call.name} ${JSON.stringify(ask.call.input)}`;
        const fresh = group.members.filter(one => !denials.has(keyOf(one.ask)));
        let outcomes: (PauseOutcome | 'unticked')[] = [];
        if (fresh.length === 1) outcomes = [await pause(fresh[0]!.ask.call, group.row, fresh[0]!.ask.line)];
        else if (fresh.length > 1) {
          raisedNow = true;
          const verdict = await raise(fresh[0]!.ask.call.name, group.row.name, fresh.map(one => one.ask.line));
          outcomes = fresh.map((_, index) => (verdict.outcome === 'allowed' && !verdict.ticked.includes(index) ? 'unticked' : verdict.outcome));
          fresh.forEach((one, index) => {
            const outcome = outcomes[index]!;
            if (outcome === 'denied' || outcome === 'expired' || outcome === 'unticked') denials.set(keyOf(one.ask), outcome === 'expired' ? 'expired' : 'denied');
          });
        }
        // The group leaves the waiting before its results are made: each takes a place in the count as it's done or proposed.
        waiting.delete(id);
        for (const one of group.members) {
          const index = fresh.indexOf(one);
          const outcome = index >= 0 ? outcomes[index]! : denials.get(keyOf(one.ask)) as 'denied' | 'expired';
          results[one.slot] = await one.ask.finish(outcome);
        }
      }
    }

    /** Raises a pause and waits for it, shown in its chat: its deadline one cache window from the start of the model call that led to it. */
    async function raise(tool: string, line: string, items?: string[]) {
      const deadline = new Date(Date.parse(callStarted) + PAUSE_WINDOW_MS).toISOString();
      // A pause that can be answered (it has an ask id) shows in its chat, a new one kept for it.
      const chat = input.ask_id ? thread?.id ?? begin() : null;
      const raisedPause = raisePause(store, {askId: input.ask_id ?? null, conversationId: chat, tool, line, items, deadline}, signal);
      listener.paused?.(raisedPause.pause);
      if (chat === null) raised.push(raisedPause.pause.pause_id);
      else {
        shownIn = chat;
        pauseShown(store, chat, {askId: input.ask_id!, question: input.question, trail}, raisedPause.pause);
      }
      const verdict = await raisedPause.outcome;
      listener.resumed?.(raisedPause.pause.pause_id);
      if (chat !== null) pauseEnded(store, chat, input.ask_id!);
      return verdict;
    }

    /** Whether this call would make a draft or a check-in this question (one it offers and can keep). */
    function makes(name: string) {
      if (!CHECKED_TOOLS.has(name)) return false;
      return name === CHECK_IN_TOOL_NAME ? settingUp !== null : drafting !== null;
    }

    /**
     * The intent check for `count` of what `name` makes, once a question for each kind and count: the
     * user's typed messages, its kind (a module's own words for its tool's, `kind`) and how many.
     */
    function intended(name: string, count = 1, kind?: string): Promise<IntentVerdict> {
      const key = `${name} ${count}`;
      let verdict = intents.get(key);
      if (!verdict) {
        verdict = checkIntent(store, own.map(one => one.question), name, count, {kind, endpoints, timeoutMs: options.timeoutMs, signal});
        intents.set(key, verdict);
      }
      return verdict;
    }

    /**
     * An action tool's call (propose_item, propose_change, complete_task, delete_item): built as a
     * proposal, then proposed, asked for or done as
     * its row in Settings › Alfred says (see the top of this file). `calls` are the model call's own,
     * for how many of this kind the intent check is asked about.
     */
    async function actionCall(call: ToolCall, calls: ToolCall[]): Promise<ToolResult | Asking> {
      const name = call.name as ActionTool;
      const refused = (reason: string): ToolResult => ({id: call.id, output: JSON.stringify({error: reason}), error: true});
      if (taken() >= MAX_ACTIONS) return refused(TOO_MANY);
      const key = `${call.name} ${JSON.stringify(call.input)}`;
      if (fellBack.has(key)) return refused('That is already proposed in your answer; don\'t propose it again.');
      if (await prepared(call)) return stoppedResult(call);
      const built = proposalFor(context, name, call.input);
      if (failedCall(built)) return {id: call.id, output: built.output, error: true};
      const keep = (extra: Record<string, unknown> = {}): ToolResult => {
        took(stepOf(store, call.name, call.input, registered));
        context.proposals.push(built);
        const result = proposedResult(built, extra);
        return {id: call.id, output: result.output};
      };
      const row = actionRow(permits, name);
      let mode = checkIn || !row ? 'propose' : actionMode(permits, name);
      if (mode === 'propose') return keep();
      const action = proposalAction(built);
      const create = action === 'create' ? createInputOf(built, store.timeZone, savedPlaces(store), options.origin ?? null) : null;
      if (action === 'create' && !create) return keep({note: 'It needs a day (or a calendar) before it can be created, so it\'s proposed for the user to finish and create. Say so; never say it was created.'});
      // The calendar has no Undo for a repeating item's change, so it never goes above Ask.
      if (mode === 'act' && built.change?.item.recurring) mode = 'ask';
      // A delete can't be brought back, so it never goes above Ask whatever the row holds; nor a
      // repeating task's complete that only Todoist can reopen.
      if (mode === 'act' && (action === 'delete' || (action === 'complete' && built.close!.item.recurring && !built.close!.item.due_string))) mode = 'ask';
      if (mode === 'act' && readMail) {
        // How many: those of this kind done in earlier model calls, and this call's own of it.
        const intent = await intended(name, (doneEarlier.get(name) ?? 0) + calls.filter(one => one.name === name).length);
        if (intent === 'stopped') return stoppedResult(call);
        if (intent !== 'asked') mode = 'ask';
      }
      const today = localDay(isoNow(store), store.timeZone);
      if (mode === 'ask') {
        return {call, row: row!, line: actionLine(built, store.timeZone, today, false), finish: verdict => {
          if (verdict === 'stopped') return stoppedResult(call);
          if (verdict !== 'allowed') {
            fellBack.add(key);
            return keep({note: `${WHY[verdict]}, so it's proposed instead: a card in your answer they can ${VERB[action]} themselves. Say so in a few words; never say it was done.`});
          }
          return doIt(built);
        }};
      }
      return doIt(built);

      /** Does it: allowed by its row, or by the user. */
      function doIt(built: ProposalOut): ToolResult {
      if (signal.aborted) return stoppedResult(call);
      const line = actionLine(built, store.timeZone, today, true);
      let done: ReturnType<typeof act>;
      try {
        done = act(store, built, create, line, {conversationId: thread?.id ?? begin(), askId: input.ask_id ?? null, question: input.question});
      } catch (error) {
        if (!(error instanceof SetpointError)) throw error;
        // Completing or deleting fails the same way from a card, so it's refused rather than proposed.
        if (built.close) return refused(`Setpoint couldn't ${VERB[action]} it: ${error.message} Say so; never say it was done.`);
        return keep({note: `Setpoint couldn't do it directly (${error.message}), so it's proposed instead for the user to look at. Say so; never say it was done.`});
      }
      actions.push(done.actionId);
      actionLines.push(line);
      const acted = (built.close ?? built.change)?.item.key;
      if (acted) actedKeys.add(acted);
      doneBy.set(name, (doneBy.get(name) ?? 0) + 1);
      took({tool: 'acted', kind: action, item_kind: built.kind, line});
      const shown = action === 'delete' ? 'shown in your answer (a delete has no Undo)' : 'shown in your answer with Undo';
      return {id: call.id, output: JSON.stringify({done: true, did: line, note: `It's done: ${DONE_WORDS[action]} now, ${shown}. Say so in a few words.`})};
      }
    }

    /**
     * A registered module's proposing call (Jobs' propose_fix): built as a fix, then proposed, asked
     * for or applied as its row in Settings › Alfred says, as an action is. Applied, it always meets
     * the intent check first: a module's reads count as mail read. Up to MAX_FIXES a question,
     * applied and proposed, inside the MAX_ACTIONS.
     */
    async function fixCall(call: ToolCall, calls: ToolCall[], fixing: Fixing): Promise<ToolResult | Asking> {
      const refused = (reason: string): ToolResult => ({id: call.id, output: JSON.stringify({error: reason}), error: true});
      const fixes = context.fixes ?? (context.fixes = []);
      if (taken() >= MAX_ACTIONS) return refused(TOO_MANY);
      if (fixes.length + fixesDone + waitingCount(true) >= MAX_FIXES) return refused(`Only ${MAX_FIXES} fixes per answer; propose the rest when the user asks again.`);
      const key = `${call.name} ${JSON.stringify(call.input)}`;
      if (fellBack.has(key)) return refused('That is already proposed in your answer; don\'t propose it again.');
      const row = actionRow(permits, call.name);
      let mode = checkIn || !row ? 'propose' : actionMode(permits, call.name);
      // Proposed, as before the rows: the step as he prepares it, then the chip.
      if (mode === 'propose') took(stepOf(store, call.name, call.input, registered));
      const built: StoredFix[] = [];
      const outcome = runTool({...context, fixes: built}, call.name, call.input);
      const fix = built[0];
      if (outcome.error || !fix) return {id: call.id, output: outcome.output, error: true};
      const keep = (extra: Record<string, unknown> = {}): ToolResult => {
        if (mode !== 'propose') took(stepOf(store, call.name, call.input, registered));
        fixes.push(fix);
        return {id: call.id, output: Object.keys(extra).length ? JSON.stringify({...JSON.parse(outcome.output) as object, ...extra}) : outcome.output};
      };
      if (mode === 'propose') return keep();
      if (mode === 'act') {
        // How many: those applied in earlier model calls, and this call's own.
        const intent = await intended(call.name, (doneEarlier.get(call.name) ?? 0) + calls.filter(one => one.name === call.name).length, fixing.intent);
        if (intent === 'stopped') return stoppedResult(call);
        if (intent !== 'asked') mode = 'ask';
      }
      if (mode === 'ask') {
        return {call, row: row!, line: fix.line, fix: true, finish: verdict => {
          if (verdict === 'stopped') return stoppedResult(call);
          if (verdict !== 'allowed') {
            fellBack.add(key);
            const why = verdict === 'denied' ? 'The user denied applying it directly' : WHY[verdict];
            return keep({note: `${why}, so it's proposed instead: a fix in your answer they can apply themselves. Say so in a few words; never say it was done.`});
          }
          return applyIt(fix);
        }};
      }
      return applyIt(fix);

      /** Applies it: allowed by its row, or by the user. */
      function applyIt(fix: StoredFix): ToolResult {
      if (signal.aborted) return stoppedResult(call);
      const line = fixing.done(fix);
      let applied: ReturnType<typeof actFix>;
      try {
        applied = actFix(store, fixing, fix, line, {conversationId: thread?.id ?? begin(), askId: input.ask_id ?? null, question: input.question});
      } catch (error) {
        if (!(error instanceof SetpointError)) throw error;
        return refused(`Setpoint couldn't apply it: ${error.message} Say so; never say it was done.`);
      }
      actions.push(applied.actionId);
      for (const id of applied.cited) fixedApplications.add(id);
      actionLines.push(line);
      fixesDone += 1;
      doneBy.set(call.name, (doneBy.get(call.name) ?? 0) + 1);
      took({tool: 'acted', kind: 'fix', line});
      return {id: call.id, output: JSON.stringify({done: true, did: line, note: 'It\'s done: applied now, shown in your answer with Undo. Say so in a few words.'})};
      }
    }

    /**
     * A mark_conversation call: built as a proposal, then proposed, asked for or done as its pair's
     * row in Settings › Alfred says (see the top of this file). Done, it always meets the intent
     * check first: acting on mail is reading it. `calls` are the model call's own, for how many of
     * this row's the check is asked about.
     */
    async function mailCall(call: ToolCall, calls: ToolCall[]): Promise<ToolResult | Asking> {
      const refused = (reason: string): ToolResult => ({id: call.id, output: JSON.stringify({error: reason}), error: true});
      if (taken() >= MAX_ACTIONS) return refused(TOO_MANY);
      const key = `${call.name} ${JSON.stringify(call.input)}`;
      if (fellBack.has(key)) return refused('That is already proposed in your answer; don\'t propose it again.');
      const built = mailProposalFor(context, call.input);
      if (failedMail(built)) return {id: call.id, output: built.output, error: true};
      const tool = mailTool(built.action);
      const keep = (extra: Record<string, unknown> = {}): ToolResult => {
        const proposal = built as MailProposalOut;
        took({tool: 'mark_conversation', action: proposal.action});
        mails.push(proposal);
        return {id: call.id, output: JSON.stringify({ready: true, proposed: proposal.line, ...extra})};
      };
      const row = actionRow(permits, tool);
      let mode = checkIn || !row ? 'propose' : actionMode(permits, tool);
      if (mode === 'propose') return keep();
      if (mode === 'act') {
        // How many of this row's: those done in earlier model calls, and this call's own.
        const ofRow = calls.filter(one => one.name === MAIL_TOOL && (MAIL_ACTIONS as readonly unknown[]).includes(one.input?.action) && mailTool(one.input!.action as MailAction) === tool).length;
        const intent = await intended(tool, (doneEarlier.get(tool) ?? 0) + ofRow);
        if (intent === 'stopped') return stoppedResult(call);
        if (intent !== 'asked') mode = 'ask';
      }
      if (mode === 'ask') {
        return {call, row: row!, line: built.line, finish: verdict => {
          if (verdict === 'stopped') return stoppedResult(call);
          if (verdict !== 'allowed') {
            fellBack.add(key);
            return keep({note: `${WHY[verdict]}, so it's proposed instead: a card in your answer they can apply themselves. Say so in a few words; never say it was done.`});
          }
          return markIt(built as MailProposalOut);
        }};
      }
      return markIt(built);

      /** Does it: allowed by its row, or by the user. */
      function markIt(built: MailProposalOut): ToolResult {
      if (signal.aborted) return stoppedResult(call);
      const line = mailLine(built, true, store);
      let actionId: number;
      try {
        actionId = actMail(store, built, line, {conversationId: thread?.id ?? begin(), askId: input.ask_id ?? null, question: input.question});
      } catch (error) {
        if (!(error instanceof SetpointError)) throw error;
        return refused(`Setpoint couldn't do it: ${error.message} Say so; never say it was done.`);
      }
      actions.push(actionId);
      actionLines.push(line);
      doneBy.set(tool, (doneBy.get(tool) ?? 0) + 1);
      took({tool: 'acted', kind: 'mail', action: built.action, line});
      return {id: call.id, output: JSON.stringify({done: true, did: line, note: 'It\'s done now, shown in your answer with Undo. Say so in a few words.'})};
      }
    }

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
      const proposed = context.proposals.length > 0 || (context.fixes?.length ?? 0) > 0 || mails.length > 0;
      const wrote = (drafting?.drafts.length ?? 0) > 0;
      const setUp = (settingUp?.checkIns.length ?? 0) > 0;
      const did = actionLines.length ? `What you did before it was stopped stands, and the user can see it: ${actionLines.join('; ')}.` : '';
      return save({answer: words, emphasis: [], sourceIds: [], itemSources: [], applicationSources: [], searched: [], proposals: [], fixes: [], mail: [], stopped: true},
        [STOPPED_NOTE, did, proposed && STOPPED_UNSHOWN, wrote && STOPPED_UNSAVED, setUp && STOPPED_NO_CHECK_IN].filter(Boolean).join(' '));
    }

    /**
     * A turn that failed after he had done something, kept for that: its question and what he did,
     * and the chat's transcript as it was before the question (as a failure leaves it), with a note
     * of what stands said before the next.
     */
    function keepFailed() {
      save({answer: null, emphasis: [], sourceIds: [], itemSources: [], applicationSources: [], searched: [], proposals: [], fixes: [], mail: [], failed: true}, failedNote(actionLines), null, false, [], [], true);
    }

    /**
     * Saves the thread and its new turn; `note` is said before the next question. A chat not yet
     * named takes the name its answer gave (a run chat has its check-in's).
     */
    function save(answered: Omit<typeof t.alfredTurns.$inferInsert, 'id' | 'conversationId' | 'at' | 'question' | 'trail' | 'drafts' | 'checkIns'>, note: string | null, name: string | null = null, quiet = false, written: PreparedDraft[] = [], setUp: PreparedCheckIn[] = [], failed = false): AnswerOut {
      return transaction(store, () => {
        const unsaid = new Set([...undone, ...mailUndone].map(one => one.key));
        const kept = [...noted].filter(key => !unsaid.has(key));
        // A failed turn leaves the transcript as it was before the question, which wasn't heard.
        const transcript = failed
          ? {...(thread?.transcript ?? {items: [], pending: [], seen: []}), ...(note ? {note} : {})}
          : {items, pending, seen: [...context.seen], noted: [...kept, ...acted.map(one => one.key), ...applied.map(one => one.key), ...mailApplied.map(one => one.key)], ...(note ? {note} : {})};
        // Set once the chat holds mail; never cleared.
        let conversationId: number;
        if (thread) {
          conversationId = thread.id;
          // Named now if its first answer was stopped before it named it. Read inside the write, so a rename meanwhile stands.
          const unnamed = name && !checkIn && store.db.select({name: t.alfredConversations.name}).from(t.alfredConversations).where(eq(t.alfredConversations.id, thread.id)).get()?.name === null;
          store.db.update(t.alfredConversations).set({transcript, touchedAt: now, ...(readMail ? {readMail} : {}), ...(unnamed ? {name} : {})}).where(eq(t.alfredConversations.id, thread.id)).run();
        } else if (begun !== null) {
          conversationId = begun;
          pausesOfChat(store, raised, begun);
          // Named by its first answer, unless the user named it meanwhile. Its tab, if any, opened as it was kept.
          const unnamed = name && store.db.select({name: t.alfredConversations.name}).from(t.alfredConversations).where(eq(t.alfredConversations.id, begun)).get()?.name === null;
          store.db.update(t.alfredConversations).set({transcript, touchedAt: now, ...(readMail ? {readMail} : {}), ...(unnamed ? {name} : {})}).where(eq(t.alfredConversations.id, begun)).run();
        } else if (runChat) {
          conversationId = runChat.id;
          store.db.update(t.alfredConversations).set({transcript, provider, model, touchedAt: now, archivedAt: null, readMail: true}).where(eq(t.alfredConversations.id, runChat.id)).run();
        } else {
          conversationId = store.db.insert(t.alfredConversations).values({
            messageId: scope, provider, model, transcript, createdAt: now, touchedAt: now, name: checkIn ? checkIn.name : name, readMail,
          }).returning({id: t.alfredConversations.id}).get().id;
          pausesOfChat(store, raised, conversationId);
          // Asked from Alfred's window: it opens as a tab on every device with its first answer.
          if (input.tab && !checkIn) store.db.insert(t.alfredTabs).values({conversationId, openedAt: now}).onConflictDoNothing().run();
        }
        // His drafts go into Drafts with the answer that wrote them.
        const {kept: drafts} = keepDrafts(store, written);
        // And his check-ins go in with the answer that set them up.
        const checkIns = keepCheckIns(store, conversationId, now, setUp);
        const turn = store.db.insert(t.alfredTurns).values({conversationId, at: now, question: input.question, pressed, run: checkIn !== null, trail, ...answered, drafts, checkIns}).returning().get();
        // What he did himself goes with the turn; the undos said before the question are said.
        actionsKept(store, actions, turn.id);
        if (!failed) undoneNoted(store, undid.ids);
        // A new proposal replaces the thread's earlier ones not yet created or saved. Read here, inside
        // the write, so a Create pressed while Alfred answered stands.
        if (answered.proposals?.length) replaceEarlier(store, conversationId, turn.id);
        checkIn?.settle(conversationId, turn.id, {text: answered.answer ?? null, quiet});
        noteLive(store, {type: 'alfred', conversations: [conversationId], check_ins: checkIns.map(one => one.check_in_id)});
        return present(store, conversationId, turn, options.registered);
      });
    }
  }
}
