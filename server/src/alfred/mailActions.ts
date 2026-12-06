// What Alfred does to a mail conversation (mark_conversation): Done or back to the Inbox, read or
// unread, pinned or unpinned, snoozed until a moment or moved to Trash, through the same functions the Inbox's own routes call
// (commands/conversation.ts), so the whole conversation changes as a row's action changes it. Each
// pair is one row of Settings › Alfred (permissions.ts's mailTool); ask.ts decides whether a call is
// proposed, asked for or done.
//
// A call names the conversation by one of its emails this chat has seen. It's refused, under any
// row, when there's nothing to change, as the Inbox offers no such action: an email not seen or
// trashed, a conversation of the user's own mail only, Done for one already done or outside
// Attention, back to the Inbox for one not done, read for one already read (unread likewise), Pin
// for one already pinned or snoozed, Unpin for one not pinned, Snooze until the moment it's already
// snoozed until. A snooze takes a day and, when the user named one, a time; with none it's the time
// the Inbox's own snooze gives (Settings' task time, else 9:00 AM). A moment already past is
// refused, when it's proposed and again when it's done (an Ask can outlast it). He has no unsnooze
// or way back from Trash: only Undo of his own snooze or trash.
//
// The conversation is named on screen by its newest email that came to the user, its subject and
// sender ("Mark ‘Lease renewal’ from Jordan done"). Those are other people's words: the intent check
// never sees them (it judges the row's kind alone).
//
// Done, it's recorded with what he changed (alfred_actions, kind `mail`), in the same write. Its Undo
// puts back what he changed and only that, so a pin made since stays (undoing a Done brings back a
// snooze the Done ended), and only while the
// conversation is still as he left it: once anything changed what he set (the user, another answer,
// the provider), it can no longer be undone. A read or unread is a provider command per email: the
// line waits while one does, and a refusal fails in place on the Inbox's row as any read change does.
// A trash is too, but its line shows its commands (presentMail): pending, confirmed, or failed with
// the provider's words, Try again and Move back; its Undo is a command per email back out of Trash,
// which its line then shows. Undo of a snooze ends it, as it was before.
import type {AnswerMailActionOut, ConversationUndo, MailAction, MailProposalOut} from '@setpoint/shared';
import {MAIL_ACTIONS} from '@setpoint/shared';
import {and, eq, inArray} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import {conflict} from '../errors.ts';
import {setConversationDone, setConversationPinned, setConversationRead, snoozeConversation, trashConversation, undoConversation, undoConversationPart} from '../commands/conversation.ts';
import type {ConversationChange, UndoField} from '../commands/conversation.ts';
import {commandPresenter} from '../commands/index.ts';
import {snoozeEnd} from '../domain/checkInTime.ts';
import {localDay} from '../domain/time.ts';
import {getSettings} from '../settings.ts';
import {isoNow, noteLive, transaction} from '../store.ts';
import type {Store} from '../store.ts';
import type {ToolContext, ToolOutcome} from './tools.ts';
import type {ActionFor} from './acting.ts';
import {clock, dayWords} from './lineWords.ts';

type MessageRow = typeof t.messages.$inferSelect;

const fail = (reason: string): ToolOutcome => ({output: JSON.stringify({error: reason}), error: true});
const integer = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : null);

/** The conversation as a line names it: ‘Lease renewal’ from Jordan. */
const named = (proposal: Pick<MailProposalOut, 'subject' | 'from'>) => `‘${proposal.subject.trim() || 'No subject'}’ from ${proposal.from}`;

/** A snooze's end as a line says it, from `store`'s today: "Mon at 9:00 AM", "Tue, Dec 15 at 9:00 AM". */
function untilWords(store: Store, until: string): string {
  return `${dayWords(localDay(until, store.timeZone), localDay(isoNow(store), store.timeZone))} at ${clock(until, store.timeZone)}`;
}

/**
 * What a mail action does, as a line: asked ("Mark ‘Lease renewal’ from Jordan done") or done
 * ("Marked …"). A snooze says until when, by `store`'s zone and today.
 */
export function mailLine(proposal: Pick<MailProposalOut, 'action' | 'subject' | 'from' | 'until'>, done: boolean, store: Store): string {
  const it = named(proposal);
  switch (proposal.action) {
    case 'done': return `${done ? 'Marked' : 'Mark'} ${it} done`;
    case 'inbox': return `${done ? 'Moved' : 'Move'} ${it} back to the Inbox`;
    case 'read': return `${done ? 'Marked' : 'Mark'} ${it} read`;
    case 'unread': return `${done ? 'Marked' : 'Mark'} ${it} unread`;
    case 'pin': return `${done ? 'Pinned' : 'Pin'} ${it}`;
    case 'unpin': return `${done ? 'Unpinned' : 'Unpin'} ${it}`;
    case 'snooze': return `${done ? 'Snoozed' : 'Snooze'} ${it} until ${untilWords(store, proposal.until!)}`;
    case 'trash': return `${done ? 'Moved' : 'Move'} ${it} to Trash`;
  }
}

/** The emails of the conversation an email is in that came to the user and aren't trashed, oldest first. */
function cameIn(store: Store, row: MessageRow): MessageRow[] {
  return store.db.select().from(t.messages).where(and(eq(t.messages.accountId, row.accountId), eq(t.messages.threadId, row.threadId))).all()
    .filter(one => one.received && one.trashedAt === null)
    .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id - b.id);
}

/** Why there's nothing to change, as the Inbox wouldn't offer it, or null. */
function unchanged(action: MailAction, rows: MessageRow[], until: string | null): string | null {
  const newest = rows.at(-1)!;
  switch (action) {
    case 'done':
      if (rows.every(row => row.doneAt !== null)) return 'That conversation is already done. Say so.';
      return newest.lane === 'attention' ? null : 'Only a conversation in the Inbox\'s Attention is marked done. Say so.';
    case 'inbox': return rows.some(row => row.doneAt !== null) ? null : 'That conversation isn\'t done; it\'s already in the Inbox. Say so.';
    case 'read': return rows.some(row => row.unread) ? null : 'That conversation is already read. Say so.';
    case 'unread': return rows.some(row => !row.unread) ? null : 'That conversation is already unread. Say so.';
    case 'pin':
      if (rows.some(row => row.snoozedUntil !== null)) return 'That conversation is snoozed, and a snoozed conversation can\'t be pinned. Say so.';
      return rows.some(row => row.pinnedAt === null) ? null : 'That conversation is already pinned. Say so.';
    case 'unpin': return rows.some(row => row.pinnedAt !== null) ? null : 'That conversation isn\'t pinned. Say so.';
    case 'snooze': return rows.some(row => !sameMoment(row.snoozedUntil, until)) ? null : 'That conversation is already snoozed until then. Say so.';
    // Trashed emails are left out already: what's here can go.
    case 'trash': return null;
  }
}

const sameMoment = (a: string | null, b: string | null) => a !== null && b !== null && Date.parse(a) === Date.parse(b);

/** What a mark_conversation call would do, as a proposal, or why it can't. Nothing is kept. */
export function mailProposalFor(context: ToolContext, input: Record<string, unknown> | null): MailProposalOut | ToolOutcome {
  if (!input) return fail('The arguments weren\'t a JSON object.');
  const messageId = integer(input.message_id);
  if (!messageId || !context.seen.has(messageId)) return fail('message_id must be an email from this conversation\'s searches or reads: find the email first.');
  const action = input.action;
  if (!(MAIL_ACTIONS as readonly unknown[]).includes(action)) return fail(`action must be one of ${MAIL_ACTIONS.join(', ')}.`);
  const row = context.store.db.select().from(t.messages).where(eq(t.messages.id, messageId)).get();
  if (!row || row.trashedAt) return fail(`No email with message_id ${messageId}; it may have been trashed. Search again.`);
  const rows = cameIn(context.store, row);
  if (!rows.length) return fail('That conversation is only mail the user sent, so it has no Done, read state or pin here. Say so.');
  let until: string | null = null;
  if (action === 'snooze') {
    const end = snoozeEnd(input.date, input.time, getSettings(context.store).reminders.task_time, context.store.timeZone, isoNow(context.store));
    if ('refused' in end) return fail(end.refused);
    until = end.until;
  }
  const why = unchanged(action as MailAction, rows, until);
  if (why) return fail(why);
  const newest = rows.at(-1)!;
  const proposal = {action: action as MailAction, message_id: messageId, subject: newest.subject, from: newest.organisation ?? (newest.fromName || newest.fromAddress), ...(until ? {until} : {})};
  return {...proposal, line: mailLine(proposal, false, context.store)};
}

/** Whether a mark_conversation call failed: its reason, for the model. */
export const failedMail = (value: MailProposalOut | ToolOutcome): value is ToolOutcome => 'output' in value;

/** What a mail action's record keeps: what he did, its Undo, and the read or trash commands it sent (and its Undo's). */
interface MailAfter {
  action: MailAction;
  message_id: number;
  undo: ConversationUndo;
  commands: number[];
  // A snooze's end.
  until?: string;
  // A trash's Undo: the commands bringing each email back.
  undo_commands?: number[];
}

/** The change itself, through the Inbox's own functions. */
function change(store: Store, action: MailAction, messageId: number, until: string | undefined): ConversationChange {
  switch (action) {
    case 'done': case 'inbox': return setConversationDone(store, messageId, action === 'done');
    case 'read': case 'unread': return setConversationRead(store, messageId, action === 'unread');
    case 'pin': case 'unpin': return setConversationPinned(store, messageId, action === 'pin');
    case 'snooze': return snoozeConversation(store, messageId, until!);
    case 'trash': return trashConversation(store, messageId);
  }
}

/**
 * Changes the conversation as a proposal says, and records it in the same write. Throws what the
 * change refuses (nothing left to change), recording nothing.
 */
export function actMail(store: Store, proposal: MailProposalOut, line: string, done: ActionFor): number {
  return transaction(store, () => {
    // A pause can outlast a snooze's time: it's refused then, as it would be proposed.
    if (proposal.until && Date.parse(proposal.until) <= store.now().getTime()) throw conflict('unchanged', 'That time has passed.');
    const changed = change(store, proposal.action, proposal.message_id, proposal.until);
    if (!changed.undo.emails.length && !changed.undo.read.length && !changed.undo.trashed.length) throw conflict('unchanged', 'Nothing in that conversation needed changing.');
    const after: MailAfter = {
      action: proposal.action, message_id: proposal.message_id, undo: changed.undo, commands: changed.commands.map(command => command.id), ...(proposal.until ? {until: proposal.until} : {}),
    };
    return store.db.insert(t.alfredActions).values({
      conversationId: done.conversationId, askId: done.askId, question: done.question, kind: 'mail', itemKind: null, itemId: null,
      commandId: null, line, after: after as unknown as Record<string, unknown>, inverse: null, createdAt: isoNow(store),
    }).returning({id: t.alfredActions.id}).get().id;
  });
}

/** Whether an email he changed is still as he left it. */
function asLeft(after: MailAfter, row: MessageRow): boolean {
  switch (after.action) {
    case 'done': return row.doneAt !== null;
    case 'inbox': return row.doneAt === null;
    case 'read': return !row.unread;
    case 'unread': return row.unread;
    case 'pin': return row.pinnedAt !== null;
    case 'unpin': return row.pinnedAt === null;
    case 'snooze': return sameMoment(row.snoozedUntil, after.until ?? null);
    case 'trash': return row.trashedAt !== null;
  }
}

type ActionRow = typeof t.alfredActions.$inferSelect;

/** Whether its Undo can work now. */
function undoState(store: Store, row: ActionRow): AnswerMailActionOut['undo'] {
  if (row.undoneAt) return 'undone';
  const after = row.after as unknown as MailAfter;
  const states = after.commands.length ? store.db.select({state: t.commands.state}).from(t.commands).where(inArray(t.commands.id, after.commands)).all().map(command => command.state) : [];
  // A trash refused by its provider isn't done: nothing to undo until Try again or Move back settles it.
  if (states.includes('pending') || (after.action === 'trash' && states.includes('failed'))) return 'waiting';
  const ids = [...after.undo.emails.map(email => email.id), ...after.undo.read.map(email => email.id), ...after.undo.trashed];
  const rows = store.db.select().from(t.messages).where(inArray(t.messages.id, ids)).all();
  if (rows.length < ids.length || rows.some(one => (after.action !== 'trash' && one.trashedAt !== null) || !asLeft(after, one))) return 'changed';
  return 'ready';
}

/** A mail action as its line shows it. */
export function presentMail(store: Store, row: ActionRow): AnswerMailActionOut {
  const after = row.after as unknown as MailAfter;
  // A trash shows its commands, its Undo's once sent.
  const shown = after.action !== 'trash' ? [] : after.undo_commands ?? after.commands;
  const present = commandPresenter(store);
  const commands = shown.length ? store.db.select().from(t.commands).where(inArray(t.commands.id, shown)).all().map(present) : [];
  return {action_id: row.id, kind: 'mail', action: after.action, message_id: after.message_id, line: row.line, undo: undoState(store, row), commands};
}

/** The fields of an email's own state each action changes, which its Undo puts back. */
const FIELDS: Partial<Record<MailAction, UndoField[]>> = {
  // Done ends a snooze, so its Undo brings the snooze back.
  done: ['done_at', 'opened_before_done', 'snoozed_until', 'returned_at'], inbox: ['done_at', 'opened_before_done'],
  // A pin cancels a waiting trash, and an unpin can bring a code's back.
  pin: ['pinned_at', 'trash_due_at'], unpin: ['pinned_at', 'trash_due_at'],
  // A snooze clears a return mark and cancels a waiting trash, as a pin does; its Undo ends it and puts those back.
  snooze: ['snoozed_until', 'returned_at', 'trash_due_at'],
};

/** Undo: what he changed put back, while it can work (409 not_undoable once it can't). */
export function undoMail(store: Store, row: ActionRow) {
  transaction(store, () => {
    const state = undoState(store, row);
    if (state === 'undone') throw conflict('not_undoable', 'That was already undone.');
    if (state === 'waiting') throw conflict('not_undoable', 'It isn’t done yet, so there’s nothing to undo.');
    if (state === 'changed') throw conflict('not_undoable', 'It has changed since, so it can no longer be undone.');
    const after = row.after as unknown as MailAfter;
    const {action, undo} = after;
    const fields = FIELDS[action];
    let set: Partial<ActionRow> = {undoneAt: isoNow(store)};
    if (action === 'trash') {
      // Each email back out of Trash, a command each, which the line shows from now on.
      const back = undoConversation(store, {emails: [], read: [], trashed: undo.trashed});
      set = {...set, after: {...after, undo_commands: back.commands.map(command => command.id)} as unknown as Record<string, unknown>};
    } else if (fields) undoConversationPart(store, {...undo, read: [], trashed: []}, fields);
    else undoConversation(store, {emails: [], read: undo.read, trashed: []});
    store.db.update(t.alfredActions).set(set).where(eq(t.alfredActions.id, row.id)).run();
    noteLive(store, {type: 'alfred', conversations: [row.conversationId], check_ins: []});
  });
}
