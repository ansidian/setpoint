// The command layer (after mantel's `control`). Every change to a
// provider is a command:
// - It's created pending, with the mirror changed at once where the change shows at once (opening
//   an email drops the unread counts, a moved event sits at its new time at .5 opacity). `previous`
//   keeps what Move back restores.
// - The source's adapter carries it out as a durable job, with the one retry policy for what a
//   retry can fix.
// - It's confirmed when the provider says so, or failed with the provider's own message. A failed
//   one stays in place until Try again or Move back. Nothing quietly reverts.
// One command per target at a time: a second change waits until the first settles (a partial
// unique index enforces this too). A delete is the one exception: it cancels the waiting change
// and takes its place, unless that change's request is already on its way to the provider.
import type {CalendarColour, TodoistColour, CommandKind, CommandOut, CommandRetryOut, CommandTarget, ItemWhen, SourceProvider} from '@setpoint/shared';
import {and, eq, inArray} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import {nextCommandState} from '../domain/commandStates.ts';
import type {CommandEvent} from '../domain/commandStates.ts';
import {conflict, notFound} from '../errors.ts';
import {enqueueJob} from '../sync/jobs.ts';
import {isoNow, noteLive, transaction} from '../store.ts';
import type {Store} from '../store.ts';
import {deleteItemInMirror, restoreItems} from './itemMirror.ts';
import type {ItemDeletion, ItemSnapshot} from './itemMirror.ts';

export type CommandRow = typeof t.commands.$inferSelect;

/** What a command touched, for the live event it rides on. */
export interface Touched {
  messages?: number[];
  accounts?: number[];
  items?: number[];
  calendars?: number[];
}

/** What Move back restores: emails' read and trash state, items' rows, items the change created, and calendars' and Todoist projects' colours. */
export interface Previous {
  messages?: {id: number; unread: boolean; trashedAt: string | null; openedAt: string | null}[];
  calendars?: {id: number; colour: CalendarColour | null}[];
  projects?: {id: number; colour: TodoistColour | null}[];
  items?: ItemSnapshot[];
  created?: number[];
}

export interface NewCommand {
  target: CommandTarget;
  kind: CommandKind;
  sourceId: number | null;
  payload: Record<string, unknown>;
  /**
   * Runs first, in the command's transaction. It changes the mirror where the change shows at once.
   * It says which target it's about, what Move back restores and what it touched. A change that
   * shows only once confirmed (deleting an item) changes nothing here.
   */
  prepare: () => Prepared;
}

export interface Prepared {
  targetId: number;
  previous?: Previous | null;
  previousWhen?: ItemWhen | null;
  touched: Touched;
}

const ACTIVE = ['pending', 'failed'] as const;

export function activeCommand(store: Store, target: CommandTarget, targetId: number): CommandRow | null {
  return store.db.select().from(t.commands)
    .where(and(eq(t.commands.target, target), eq(t.commands.targetId, targetId), inArray(t.commands.state, [...ACTIVE]))).get() ?? null;
}

export function activeCommands(store: Store, target?: CommandTarget): CommandRow[] {
  return store.db.select().from(t.commands)
    .where(and(inArray(t.commands.state, [...ACTIVE]), target ? eq(t.commands.target, target) : undefined)).all();
}

function sourceProviders(store: Store): Map<number, SourceProvider> {
  return new Map(store.db.select({id: t.sources.id, provider: t.sources.provider}).from(t.sources).all().map(row => [row.id, row.provider]));
}

export function presentCommand(row: CommandRow, providers: Map<number, SourceProvider>, retries: Map<number, CommandRetryOut> = new Map()): CommandOut {
  const failed = row.state === 'failed';
  return {
    id: row.id, target: row.target, target_id: row.targetId, kind: row.kind, state: row.state,
    provider: row.sourceId === null ? null : providers.get(row.sourceId) ?? null,
    provider_message: row.providerMessage, retry: row.state === 'pending' ? retries.get(row.id) ?? null : null, can_retry: failed, can_move_back: failed,
    previous: row.previousWhen ?? null, created_at: row.createdAt, settled_at: row.settledAt,
  };
}

/** Commands waiting to try again: their jobs, queued after a failed try. */
function pendingRetries(store: Store): Map<number, CommandRetryOut> {
  const jobs = store.db.select({commandId: t.jobs.commandId, runAt: t.jobs.runAt, lastErrorAt: t.jobs.lastErrorAt}).from(t.jobs)
    .where(and(eq(t.jobs.kind, 'command'), eq(t.jobs.state, 'queued'))).all();
  return new Map(jobs.filter(job => job.commandId !== null && job.lastErrorAt !== null)
    .map(job => [job.commandId!, {failed_at: job.lastErrorAt!, next_at: job.runAt}]));
}

/** Presents commands with their providers and retries looked up once. */
export function commandPresenter(store: Store): (row: CommandRow) => CommandOut {
  const providers = sourceProviders(store);
  const retries = pendingRetries(store);
  return row => presentCommand(row, providers, retries);
}

function noteTouched(store: Store, row: CommandRow, touched: Touched) {
  if (row.target === 'item' || row.target === 'calendar' || row.target === 'project') noteLive(store, {type: 'items', items: touched.items ?? [], calendars: touched.calendars ?? [], commands: [row.id]});
  else noteLive(store, {type: 'mail', messages: touched.messages ?? [], accounts: touched.accounts ?? [], commands: [row.id]});
}

/**
 * Creates a pending command, applies it to the mirror where it shows at once, and queues it for its
 * provider. Refused, changing nothing, while the target has another active command.
 */
export function createCommand(store: Store, command: NewCommand): CommandRow {
  return transaction(store, () => {
    const prepared = command.prepare();
    const active = activeCommand(store, command.target, prepared.targetId);
    if (active) {
      throw active.state === 'pending'
        ? conflict('command_pending', 'The last change is still waiting for its provider.')
        : conflict('command_failed', 'The last change failed; try it again or move it back first.');
    }
    const row = store.db.insert(t.commands).values({
      target: command.target, targetId: prepared.targetId, kind: command.kind, sourceId: command.sourceId,
      payload: {...command.payload, touched: prepared.touched}, previous: (prepared.previous ?? null) as Record<string, unknown> | null,
      previousWhen: prepared.previousWhen ?? null, createdAt: isoNow(store),
    }).returning().get();
    enqueueJob(store, {kind: 'command', key: `command:${row.id}`, commandId: row.id, sourceId: command.sourceId});
    noteTouched(store, row, prepared.touched);
    return row;
  });
}

const touchedOf = (row: CommandRow) => (row.payload.touched ?? {}) as Touched;

function transition(store: Store, commandId: number, event: CommandEvent, then: (row: CommandRow) => Partial<CommandRow>): CommandRow {
  return transaction(store, () => {
    const row = store.db.select().from(t.commands).where(eq(t.commands.id, commandId)).get();
    if (!row) throw notFound('No such command.');
    const next = nextCommandState(row.state, event);
    if (!next) throw conflict('command_state', `A ${row.state} change can't be ${event === 'move_back' ? 'moved back' : event === 'retry' ? 'tried again' : `${event}ed`}.`);
    const updated = store.db.update(t.commands).set({state: next, ...then(row)}).where(eq(t.commands.id, commandId)).returning().get()!;
    noteTouched(store, updated, touchedOf(updated));
    return updated;
  });
}

/** Effects that show only once the provider confirms: a deleted item goes. */
function applyOnConfirm(store: Store, row: CommandRow) {
  if (row.kind === 'item_delete') deleteItemInMirror(store, row.payload as unknown as ItemDeletion);
}

/** Move back: what the mirror held before the change, restored as it was. */
function restorePrevious(store: Store, row: CommandRow) {
  const previous = row.previous as Previous | null;
  if (!previous) return;
  for (const message of previous.messages ?? []) {
    store.db.update(t.messages).set({unread: message.unread, trashedAt: message.trashedAt, openedAt: message.openedAt}).where(eq(t.messages.id, message.id)).run();
  }
  for (const calendar of previous.calendars ?? []) store.db.update(t.calendars).set({colour: calendar.colour}).where(eq(t.calendars.id, calendar.id)).run();
  for (const project of previous.projects ?? []) store.db.update(t.todoistProjects).set({colour: project.colour}).where(eq(t.todoistProjects.id, project.id)).run();
  if (previous.items || previous.created) restoreItems(store, previous.items ?? [], previous.created ?? []);
}

/** The provider confirmed. */
export function confirmCommand(store: Store, commandId: number): CommandRow {
  return transition(store, commandId, 'confirm', row => {
    applyOnConfirm(store, row);
    return {settledAt: isoNow(store), providerMessage: null};
  });
}

/** The provider refused, in its own words. */
export function failCommand(store: Store, commandId: number, providerMessage: string): CommandRow {
  return transition(store, commandId, 'fail', () => ({settledAt: isoNow(store), providerMessage}));
}

/** The provider couldn't take it for now. Still pending, it carries the provider's words until it's tried again. */
export function noteRetrying(store: Store, commandId: number, providerMessage: string) {
  const row = store.db.update(t.commands).set({providerMessage})
    .where(and(eq(t.commands.id, commandId), eq(t.commands.state, 'pending'))).returning().get();
  if (row) noteTouched(store, row, touchedOf(row));
}

/** Try again: pending once more, and back in the provider's queue. */
export function retryCommand(store: Store, commandId: number): CommandRow {
  return transaction(store, () => {
    const row = transition(store, commandId, 'retry', () => ({settledAt: null, providerMessage: null, attempts: 0}));
    enqueueJob(store, {kind: 'command', key: `command:${row.id}`, commandId: row.id, sourceId: row.sourceId});
    return row;
  });
}

/** Move back: the change is abandoned and the mirror shows what it held before. */
export function moveBackCommand(store: Store, commandId: number): CommandRow {
  return transition(store, commandId, 'move_back', row => {
    restorePrevious(store, row);
    return {settledAt: isoNow(store)};
  });
}

/**
 * A delete taking the place of a change still waiting (pending or failed): its queued job is
 * dropped and the mirror shows what it held before, as Move back does. Refused while its job is
 * running, a request already on its way to the provider, whose answer may have done the change.
 */
export function cancelCommand(store: Store, commandId: number): CommandRow {
  return transaction(store, () => {
    const running = store.db.select({id: t.jobs.id}).from(t.jobs).where(and(eq(t.jobs.commandId, commandId), eq(t.jobs.state, 'running'))).get();
    if (running) throw conflict('command_pending', 'The last change is still waiting for its provider.');
    store.db.update(t.jobs).set({state: 'done', finishedAt: isoNow(store), leaseUntil: null})
      .where(and(eq(t.jobs.commandId, commandId), eq(t.jobs.state, 'queued'))).run();
    return transition(store, commandId, 'cancel', row => {
      restorePrevious(store, row);
      return {settledAt: isoNow(store)};
    });
  });
}

export function getCommand(store: Store, commandId: number): CommandRow {
  const row = store.db.select().from(t.commands).where(eq(t.commands.id, commandId)).get();
  if (!row) throw notFound('No such command.');
  return row;
}

/** The change to its series an item is waiting on, and the item before it (null for one the change made). */
export interface SeriesChange {
  command: CommandRow;
  before: ItemSnapshot | null;
}

/**
 * The items a waiting or failed change to a series holds, beside its target, which show the change
 * too: the occurrences of one Google expands, as rows of their own, and what This and following made
 * of any series (the new series, or the event that stays). A series drawn by its rule has such rows
 * too once it's moved with days deleted.
 */
export function seriesChanges(store: Store): Map<number, SeriesChange> {
  const changes = new Map<number, SeriesChange>();
  for (const command of activeCommands(store, 'item')) {
    const previous = command.previous as Previous | null;
    if (command.kind !== 'item_update' || command.payload.scope === undefined) continue;
    const made = command.payload.scope !== 'this' && (previous?.created?.length ?? 0) > 0;
    if (!previous?.items?.some(item => item.id === command.targetId && (item.expanded || made))) continue;
    for (const item of previous.items) changes.set(item.id, {command, before: item});
    for (const id of previous.created ?? []) changes.set(id, {command, before: null});
    changes.delete(command.targetId);
  }
  return changes;
}

/**
 * The series a waiting or failed This and following ends, or "Does not repeat" does, each with the
 * start its occurrences go from ('' for every one). Their rows are gone here, or the new series',
 * so a sync that still finds them at the provider leaves them out.
 */
export function seriesEnding(store: Store): Map<number, string> {
  return new Map(activeCommands(store, 'item').flatMap(command => {
    const {changes, scope, occurrence_start: from} = command.payload as {changes?: {recurrence?: string | null}; scope?: string; occurrence_start?: string | null};
    if (command.kind !== 'item_update' || (scope !== 'following' && scope !== 'all')) return [];
    const {items = [], created = []} = (command.previous ?? {}) as Previous;
    // From its first occurrence, This and following is All events, which ends nothing by itself.
    const split = scope === 'following' && created.length > 0 && from && items.find(item => item.id === command.targetId)?.startsAt !== from;
    return split ? [[command.targetId, from] as const] : changes?.recurrence === null ? [[command.targetId, ''] as const] : [];
  }));
}

/**
 * Items a change still holds (pending or failed): its target, the item it names, and the rows it
 * created or snapshotted. A sync leaves these as they are. So the provider's older state doesn't
 * undo a pending change, and a failed one stays in place until Try again or Move back. `except` is a
 * change that has been made, whose rows take what the provider now has.
 */
export function itemsHeldByCommands(store: Store, except?: number): Set<number> {
  const held = new Set<number>();
  for (const row of activeCommands(store, 'item')) {
    if (row.id === except) continue;
    held.add(row.targetId);
    if (typeof row.payload.item_id === 'number') held.add(row.payload.item_id);
    const previous = row.previous as Previous | null;
    for (const id of previous?.created ?? []) held.add(id);
    for (const item of previous?.items ?? []) held.add(item.id);
  }
  return held;
}
