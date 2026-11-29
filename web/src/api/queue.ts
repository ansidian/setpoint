// The changes made while Setpoint is offline that are kept and sent once it's back: read and unread,
// Done, pin and unpin, snooze and unsnooze, and a task's complete and uncomplete (logic/queue.ts has the rules).
// Every other change is refused at once, as ever.
//
// A kept change shows at once, as an online one does, and its row carries the waiting mark until
// it's sent. Its call answers at once too, with an answer of its own: a conversation change's Undo
// takes it back out of the queue (or, sent meanwhile, sends the server's own Undo), and a task's
// Undo is its opposite, which cancels it (or, sent meanwhile, goes to the item the server handed
// over to: the done occurrence a repeating task's completion made, or the task its reopen put back). The queue is
// kept in IndexedDB (api/offline.ts), so it outlives the app being closed. Every answer shows it on
// top, kept ones included, until it's sent.
//
// iOS has no Background Sync, so the queue is only sent while Setpoint is open: when the live stream
// comes back, and when Setpoint answers at launch or a sign-in. It goes in order, each change as the
// same call the online change makes. A change made while the queue is still going goes behind it. A
// 401 keeps the whole queue for after the sign-in; another refusal drops that change, and one toast
// says how many couldn't sync; Setpoint not answering keeps it for the next time. Signing out
// discards it, unsent.
import {useSyncExternalStore} from 'react';
import {answerOutcome, completePath, foldChange, handedOver, queueableChange, queuedView, queueTouches, syncFailureLine, taskWaits} from '../logic/queue.ts';
import type {HandOver, QueuedChange} from '../logic/queue.ts';
import type {AllOut, CommandOut, ConversationChangeOut, ConversationUndo, InboxOut, MessageRowOut} from '@setpoint/shared';
import {holds} from '../logic/conversation.ts';
import {ApiFailure, attachQueue, cachedPaths, getCached, OFFLINE_REFUSAL, refreshAll, sendNow, setCached, viewAgain} from './client.ts';
import {keepChanges, keptChanges} from './offline.ts';

let queue: QueuedChange[] = [];
// The change being sent, at the queue's head: a later one never folds into it.
let inFlight: QueuedChange | null = null;
// Bumped by discarding the queue, so a send on its way finds it's no longer wanted.
let generation = 0;
let lastSeq = 0;
const nextSeq = () => (lastSeq = Math.max(lastSeq + 1, Date.now() * 1000));

const listeners = new Set<() => void>();
const changed = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The changes waiting to be sent, in order: the rows' waiting mark and Sign out's question. */
export const useWaiting = () => useSyncExternalStore(subscribe, () => queue);

/** Whether a task, or one of its subtasks, has a change waiting to be sent: its waiting mark. */
export function useTaskWaits(): (task: {id: number; subtasks?: {id: number}[]}) => boolean {
  const waiting = useWaiting();
  return task => taskWaits(task, waiting);
}

function save(next: QueuedChange[]) {
  queue = next;
  void keepChanges(queue);
  changed();
}

// The queue as the device kept it, read once at launch. Until it's read, a change made online waits
// behind it too, and once read, what's shown takes it on.
let read = false;
const loaded = keptChanges().then(kept => {
  if (kept.length) {
    lastSeq = Math.max(lastSeq, ...kept.map(change => change.seq));
    save([...kept, ...queue].reduce(foldChange, [] as QueuedChange[]));
  }
}).catch(() => {}).finally(() => {
  read = true;
  if (queue.length) viewAgain();
});

// Each conversation change's at-once answer, by its Undo, so the Undo can take that change back out.
const undos = new WeakMap<ConversationUndo, number>();
// A sent conversation change's Undo from the server, by its place in the queue, for an Undo pressed
// after it went.
const sentUndos = new Map<number, ConversationUndo>();
// The item a sent check handed over to, by the item it was kept for: a repeating task's done
// occurrence from its completion, and the task from that occurrence's reopen. The Undo of a check
// kept offline has only the item's own id, and goes to that item instead.
const handed = new Map<number, HandOver>();

/** Where task `id`'s Complete or Reopen goes (completeItem's call). */
export const taskCompletePath = (id: number, done: boolean) => completePath(id, done, handed);

// The send on its way, settled once its answer is in.
let sending: Promise<unknown> = Promise.resolve();

/** The answer a kept change gives at once, in place of the server's. */
function answerFor(change: QueuedChange): Promise<unknown> {
  if (change.target.kind === 'item') {
    const now = new Date().toISOString();
    const command: CommandOut = {
      id: 0, target: 'item', target_id: change.target.id, kind: change.value ? 'item_complete' : 'item_reopen', state: 'pending', provider: null,
      provider_message: null, retry: null, can_retry: false, can_move_back: false, previous: null, created_at: now, settled_at: null,
    };
    return Promise.resolve(command);
  }
  if (change.path.endsWith('/open')) {
    // The conversation as last seen, read now; with none kept, the reader shows it isn't available.
    const path = `/mail/conversations/${change.target.id}`;
    const conversation = getCached(path);
    return conversation === undefined ? Promise.reject(new ApiFailure(0, 'offline', OFFLINE_REFUSAL)) : Promise.resolve(queuedView(path, conversation, [change]));
  }
  const undo: ConversationUndo = {emails: [], read: [], trashed: []};
  undos.set(undo, change.seq);
  return Promise.resolve({commands: [], undo} satisfies ConversationChangeOut);
}

// The row a snooze or unsnooze is about to take off its list, as shown, by the email it's called
// for: noted just before the change (api/mail.ts), so a kept one knows where it goes.
const leaving = new Map<number, MessageRowOut>();

/** The row a snooze or unsnooze of email `id` takes off its list, noted before it goes (null: none shown). */
export function noteLeavingRow(id: number, row: MessageRowOut | null) {
  if (row) leaving.set(id, row);
  else leaving.delete(id);
}

/** Email `id`'s conversation's row as shown, from the Inbox's groups or All's days, for a pin's shelf. */
function withRow(id: number): {row?: MessageRowOut} {
  const rows = [
    ...cachedPaths('/mail/inbox').flatMap(path => getCached<InboxOut>(path)?.groups.filter(group => group.group !== 'pinned').flatMap(group => group.rows) ?? []),
    ...cachedPaths('/mail/all').flatMap(path => getCached<AllOut>(path)?.days.flatMap(day => day.rows) ?? []),
  ];
  const row = rows.find(one => holds(one, id));
  return row ? {row} : {};
}

function keep(method: string, path: string, body: unknown, offline: boolean): Promise<unknown> | null {
  // Online with nothing waiting, a change goes as ever.
  if (!offline && read && !queue.length) return null;
  const found = queueableChange(method, path, body);
  if (!found) return null;
  // The same check kept anew hands over to an item not known yet: its Undo cancels it in the queue.
  if (found.target.kind === 'item' && handed.get(found.target.id)?.done === found.value) handed.delete(found.target.id);
  const noted = leaving.get(found.target.id);
  leaving.delete(found.target.id);
  const row = found.key.startsWith('snooze:') ? (noted ? {row: noted} : withRow(found.target.id)) : found.key.startsWith('pin:') && found.value ? withRow(found.target.id) : {};
  const change: QueuedChange = {...found, seq: nextSeq(), ...row};
  const head = inFlight && queue[0] === inFlight ? [inFlight] : [];
  save([...head, ...foldChange(queue.slice(head.length), change)]);
  if (!offline) void flushQueue();
  return answerFor(change);
}

const INBOX = '/mail/inbox';
const COUNTS = '/mail/counts';

/** An answer with the queue on it. While mail changes wait, the counts are the Inbox's, which shows them. */
function view(path: string, data: unknown): unknown {
  const shown = queuedView(path, data, queue);
  if (!queue.some(change => change.target.kind === 'conversation')) return shown;
  if (path === COUNTS) return getCached<InboxOut>(INBOX)?.counts ?? shown;
  if (path === INBOX && getCached(COUNTS) !== undefined) queueMicrotask(() => setCached(COUNTS, (shown as InboxOut).counts));
  return shown;
}

attachQueue({keep, view, touches: queueTouches});

/**
 * A conversation change's Undo, for undoChange. One still waiting is taken out of the queue and
 * shows as it was, so there's nothing to send: null. One being sent is waited for. One already sent
 * gives the server's own Undo to send instead, and one the server refused, null. Any other Undo is as given.
 */
export async function undoFor(undo: ConversationUndo): Promise<ConversationUndo | null> {
  const seq = undos.get(undo);
  if (seq === undefined) return undo;
  if (inFlight?.seq === seq) await sending.catch(() => {});
  const found = queue.find(change => change.seq === seq);
  if (found && found !== inFlight) {
    undos.delete(undo);
    save(queue.filter(change => change !== found));
    viewAgain();
    return null;
  }
  undos.delete(undo);
  const sent = sentUndos.get(seq) ?? null;
  sentUndos.delete(seq);
  return sent;
}

let failures: (line: string) => void = () => {};
/** What says that changes couldn't sync: the failure toast (app/toast.ts). */
export function onSyncFailures(say: (line: string) => void) {
  failures = say;
}

// A change refused while its conversation's last still waits for the provider is asked again, as afterPending does.
const PENDING_WAIT_MS = 250;
const PENDING_TRIES = 40;

let flushing: Promise<void> | null = null;

/** Sends what's waiting, in order, one at a time; stops at a change Setpoint couldn't take now. */
export function flushQueue(): Promise<void> {
  flushing ??= (async () => {
    const run = generation;
    await loaded;
    const dropped = {email: 0, task: 0};
    let settled = false;
    let tries = 0;
    try {
      while (queue.length && run === generation) {
        const change = queue[0]!;
        inFlight = change;
        let status = 200;
        let code = 'ok';
        // A check kept while its opposite was on its way goes to the item that one handed over to.
        const path = change.target.kind === 'item' ? completePath(change.target.id, change.value as boolean, handed) : change.path;
        const send = sendNow<unknown>(change.method, path, change.body);
        sending = send;
        try {
          const answer = await send;
          const undo = (answer as Partial<ConversationChangeOut> | undefined)?.undo;
          if (change.target.kind === 'conversation' && undo) sentUndos.set(change.seq, undo);
          const over = handedOver(change, answer);
          if (over) handed.set(change.target.id, over);
        } catch (error) {
          status = error instanceof ApiFailure ? error.status : 0;
          code = error instanceof ApiFailure ? error.code : 'unreachable';
        }
        inFlight = null;
        if (run !== generation) return;
        const outcome = answerOutcome(status, code);
        if (outcome.change !== 'kept') {
          settled = true;
          save(queue.filter(one => one !== change));
        }
        if (outcome.change === 'dropped') dropped[change.target.kind === 'item' ? 'task' : 'email'] += 1;
        if (outcome.then === 'stop') break;
        if (outcome.then === 'again') {
          if (++tries >= PENDING_TRIES) break;
          await new Promise(resolve => setTimeout(resolve, PENDING_WAIT_MS));
          continue;
        }
        tries = 0;
      }
    } finally {
      inFlight = null;
      flushing = null;
    }
    if (dropped.email + dropped.task) failures(syncFailureLine(dropped));
    // What's shown loads again: the server's now, a change it refused included.
    if (settled) refreshAll();
  })();
  return flushing;
}

/** Signing out: what's waiting is discarded, not sent. */
export function discardQueue() {
  generation += 1;
  inFlight = null;
  queue = [];
  sentUndos.clear();
  handed.clear();
  changed();
}
