// The changes Setpoint keeps while it's offline and sends once it's back (api/queue.ts keeps them):
// read and unread, Done, pin and unpin, snooze and unsnooze, and a task's complete and uncomplete. Everything
// else is refused at once, as it is with nothing kept. These are the pure rules: which changes are
// kept, how two to the same thing fold together, what an answer does to one being sent, and how the
// queue shows on an answer from before it.
import type {AllOut, InboxOut, ItemOut, ItemsOut, MailConversationOut, MessageOut, MessageRowOut, SnoozedOut} from '@setpoint/shared';
import {holds} from './conversation.ts';
import {inboxAfterDone, inboxAfterOpen, inboxAfterPin, inboxAfterSnooze, inboxAfterUnread, inboxAfterUnsnooze} from './inbox.ts';

/** What a kept change changes: one email's conversation (by any of its emails' ids), or one task. */
export interface QueuedTarget {
  kind: 'conversation' | 'item';
  id: number;
}

export interface QueuedChange {
  // Its place in the queue: later changes have higher ones.
  seq: number;
  // The call it goes out as, the same as the online change's.
  method: string;
  path: string;
  body?: unknown;
  // The thing and what about it (`done:12`): two changes with one key fold together.
  key: string;
  target: QueuedTarget;
  // What it makes it: unread or not, Done, pinned, the snooze's time (false: unsnoozed), the task done.
  value: boolean | string;
  // A pin's row as it was shown, for the Pinned shelf when the Inbox's groups don't hold it (pinned
  // from All), and a snoozed or unsnoozed one's, for its place in Snoozed or back in the Inbox.
  row?: MessageRowOut;
}

type Field = 'read' | 'done' | 'pin' | 'snooze' | 'complete';
// A pin or a task's check can only flip, so its opposite brings back what was there before.
const FLIPS = new Set<Field>(['pin', 'complete']);

const CONVERSATION = /^\/mail\/conversations\/(\d+)\/(open|read|done|pin|snooze|unsnooze)$/;
const COMPLETE = /^\/items\/(\d+)\/complete$/;

/** The change as it's kept, if it's one that is (without its place in the queue), or null when it's refused offline. */
export function queueableChange(method: string, path: string, body: unknown): Omit<QueuedChange, 'seq'> | null {
  if (method !== 'POST') return null;
  const input = (body ?? {}) as {unread?: unknown; done?: unknown; pinned?: unknown; until?: unknown};
  const kept = (field: Field, kind: QueuedTarget['kind'], id: number, value: boolean | string) =>
    ({method, path, ...(body === undefined ? {} : {body}), key: `${field}:${id}`, target: {kind, id}, value});
  const task = COMPLETE.exec(path);
  if (task) return typeof input.done === 'boolean' ? kept('complete', 'item', Number(task[1]), input.done) : null;
  const found = CONVERSATION.exec(path);
  if (!found) return null;
  const id = Number(found[1]);
  switch (found[2]) {
    case 'open': return kept('read', 'conversation', id, false);
    case 'read': return typeof input.unread === 'boolean' ? kept('read', 'conversation', id, input.unread) : null;
    // Done only: taking Done back is the Undo of one still kept, or waits until Setpoint is back.
    case 'done': return input.done === true ? kept('done', 'conversation', id, true) : null;
    case 'pin': return typeof input.pinned === 'boolean' ? kept('pin', 'conversation', id, input.pinned) : null;
    case 'snooze': return typeof input.until === 'string' ? kept('snooze', 'conversation', id, input.until) : null;
    // Unsnooze is the snooze's own change, to none: the later of the two stands.
    case 'unsnooze': return kept('snooze', 'conversation', id, false);
    default: return null;
  }
}

const fieldOf = (change: Pick<QueuedChange, 'key'>) => change.key.slice(0, change.key.indexOf(':')) as Field;

/**
 * The queue with `next` in it. Two changes to the same thing fold to the later, which goes at the end.
 * A pin or a check and its opposite cancel out, and both go.
 */
export function foldChange(queue: QueuedChange[], next: QueuedChange): QueuedChange[] {
  const earlier = queue.find(one => one.key === next.key);
  const rest = queue.filter(one => one !== earlier);
  if (earlier && FLIPS.has(fieldOf(next)) && earlier.value !== next.value) return rest;
  return [...rest, next];
}

/** What an answer does to a change being sent: whether it goes, and what's sent next. */
export interface Outcome {
  change: 'sent' | 'dropped' | 'kept';
  then: 'next' | 'again' | 'stop';
}

/**
 * An answer's outcome, by its status and code (0 for no connection). A 401 keeps the whole queue for
 * after the sign-in. Another refusal means the thing has gone or changed elsewhere: that change goes,
 * and the screen shows the server's. Setpoint not answering keeps it for the next time, in order.
 */
export function answerOutcome(status: number, code: string): Outcome {
  if (status >= 200 && status < 300) return {change: 'sent', then: 'next'};
  if (status === 401) return {change: 'kept', then: 'stop'};
  // The server has it already (sent before, its answer lost on the way back): nothing more to do.
  if (code === 'unchanged') return {change: 'sent', then: 'next'};
  // Its last change still waits for its provider (read, then Done straight after): asked again shortly.
  if (code === 'command_pending') return {change: 'kept', then: 'again'};
  if (status >= 400 && status < 500) return {change: 'dropped', then: 'next'};
  return {change: 'kept', then: 'stop'};
}

/** The item a sent check's answer named in place of its own, and which way that check went. */
export interface HandOver {
  id: number;
  done: boolean;
}

/**
 * The item a sent check handed over to, from the server's answer, or null. A repeating task's
 * completion is answered with the done occurrence it made, and the reopen of that occurrence with
 * the task, the occurrence gone: the check's Undo goes to that item. A kept check's at-once answer
 * could only give its own id.
 */
export function handedOver(change: QueuedChange, answer: unknown): HandOver | null {
  if (change.target.kind !== 'item' || typeof change.value !== 'boolean') return null;
  const named = (answer as {target_id?: unknown} | undefined)?.target_id;
  return typeof named === 'number' && named !== change.target.id ? {id: named, done: change.value} : null;
}

/** Where a task's check goes: the opposite of a sent check that handed over goes to the item it handed over to. */
export function completePath(id: number, done: boolean, handed: ReadonlyMap<number, HandOver>): string {
  const over = handed.get(id);
  return `/items/${over && over.done !== done ? over.id : id}/complete`;
}

/** The toast for changes the server refused as they were sent: "1 change couldn’t sync, the email changed elsewhere". */
export function syncFailureLine(dropped: {email: number; task: number}): string {
  const total = dropped.email + dropped.task;
  const what = dropped.task === 0 ? (total === 1 ? 'the email' : 'the emails') : dropped.email === 0 ? (total === 1 ? 'the task' : 'the tasks') : 'they';
  return `${total} ${total === 1 ? 'change' : 'changes'} couldn’t sync, ${what} changed elsewhere`;
}

/** A row as the change leaves it. */
function rowAfter<T extends MessageRowOut>(row: T, change: QueuedChange): T {
  switch (fieldOf(change)) {
    case 'read': return {...row, unread: change.value as boolean};
    case 'done': return {...row, done: true};
    case 'pin': return {...row, pinned: change.value as boolean};
    case 'snooze': {
      if (change.value === false) {
        const {snoozed_until: _until, ...rest} = row;
        return rest as T;
      }
      const {returned_at: _returned, ...rest} = row;
      return {...rest, snoozed_until: change.value as string} as T;
    }
    default: return row;
  }
}

function inboxAfter(inbox: InboxOut, change: QueuedChange): InboxOut {
  const id = change.target.id;
  switch (fieldOf(change)) {
    case 'read': return change.value ? inboxAfterUnread(inbox, id) : inboxAfterOpen(inbox, id);
    case 'done': return inboxAfterDone(inbox, id);
    case 'pin': return inboxAfterPin(inbox, id, change.value as boolean, change.row ?? null);
    case 'snooze': return change.value === false ? (change.row ? inboxAfterUnsnooze(inbox, change.row) : inbox) : inboxAfterSnooze(inbox, id);
    default: return inbox;
  }
}

/** Snoozed as a snooze or unsnooze leaves it: out of the list, or in it at its new time, soonest first. */
function snoozedAfter(snoozed: SnoozedOut, change: QueuedChange): SnoozedOut {
  const rows = snoozed.rows.filter(row => !holds(row, change.target.id));
  const row = change.row ?? snoozed.rows.find(one => holds(one, change.target.id));
  if (change.value === false || !row) return {...snoozed, rows};
  return {...snoozed, rows: [...rows, rowAfter(row, change)].sort((a, b) => a.snoozed_until!.localeCompare(b.snoozed_until!) || a.id - b.id)};
}

const taskAfter = (item: ItemOut, change: QueuedChange): ItemOut => {
  const done = change.value as boolean;
  const subtasks = item.subtasks.some(one => one.id === change.target.id) ? item.subtasks.map(one => (one.id === change.target.id ? {...one, done} : one)) : item.subtasks;
  return item.id === change.target.id ? {...item, done, subtasks} : subtasks === item.subtasks ? item : {...item, subtasks};
};

const isMailPath = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}?`);

/** Whether the queue shows on `path`'s answers: the Inbox, All, the counts, Snoozed, an email or conversation, the calendar's items. */
export const queueTouches = (path: string) => isMailPath(path, '/mail/inbox') || isMailPath(path, '/mail/all') || path === '/mail/counts' || path === '/mail/snoozed'
  || path.startsWith('/mail/conversations/') || path.startsWith('/mail/messages/') || isMailPath(path, '/items');

/**
 * The answer for `path` with the queue shown on it: what each kept change does at once, as it did
 * when it was made. An answer that has a change already shows it as it is, so it never changes twice.
 */
export function queuedView(path: string, data: unknown, queue: QueuedChange[]): unknown {
  if (!queue.length || data === undefined || data === null) return data;
  const mail = queue.filter(change => change.target.kind === 'conversation');
  const tasks = queue.filter(change => change.target.kind === 'item');
  if (isMailPath(path, '/mail/inbox')) return mail.reduce(inboxAfter, data as InboxOut);
  if (isMailPath(path, '/mail/all')) {
    return mail.reduce((all, change) => ({...all, days: all.days.map(day => ({...day, rows: day.rows.map(row => (holds(row, change.target.id) ? rowAfter(row, change) : row))}))}), data as AllOut);
  }
  if (path.startsWith('/mail/conversations/')) {
    return mail.reduce((conversation, change) => (holds(conversation.row, change.target.id) || conversation.emails.some(email => email.id === change.target.id)
      ? {...conversation, row: rowAfter(conversation.row, change), emails: conversation.emails.map(email => rowAfter(email, change))}
      : conversation), data as MailConversationOut);
  }
  if (path.startsWith('/mail/messages/')) {
    return mail.reduce((message, change) => (holds(message, change.target.id) ? rowAfter(message, change) : message), data as MessageOut);
  }
  if (path === '/mail/snoozed') return mail.filter(change => fieldOf(change) === 'snooze').reduce(snoozedAfter, data as SnoozedOut);
  if (isMailPath(path, '/items')) return tasks.reduce((items, change) => ({...items, items: items.items.map(item => taskAfter(item, change))}), data as ItemsOut);
  return data;
}

/** Whether a list's row has a change waiting to be sent: its waiting mark. */
export const rowWaits = (row: Pick<MessageRowOut, 'id' | 'thread'>, queue: QueuedChange[]) =>
  queue.some(change => change.target.kind === 'conversation' && holds(row, change.target.id));

/** Whether a task (or one of its subtasks) has a change waiting to be sent. */
export const taskWaits = (task: {id: number; subtasks?: {id: number}[]}, queue: QueuedChange[]) =>
  queue.some(change => change.target.kind === 'item' && (change.target.id === task.id || (task.subtasks ?? []).some(one => one.id === change.target.id)));
