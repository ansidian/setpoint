// The Todoist adapter: one source, polled every 5 minutes (Todoist's webhook, ./webhook.ts, only
// wakes a sync sooner), with the access token from Todoist's OAuth (stored as the source's key, and
// Todoist's tokens don't expire). Changes go through the command layer: create, change, complete (a
// repeating task's occurrence), reopen (a repeating task's done occurrence by a Sync command) and
// delete, and a project's colour. Each is pending until Todoist answers. It sends `due_lang: en` so
// a due string reads as English. It also comes with the occurrence check before a repeating task is
// closed (src/commands/items.ts), and with Todoist's own words when Todoist refuses.
import {and, eq, isNull} from 'drizzle-orm';
import type {CommandRow} from '../../commands/index.ts';
import type {ItemRow} from '../../commands/itemMirror.ts';
import {litSetNow} from '../../calendarSets.ts';
import * as t from '../../db/schema.ts';
import {afterLook, foundMove} from '../../domain/repeatMoves.ts';
import type {RepeatMove} from '../../domain/repeatMoves.ts';
import {localDay, localTime} from '../../domain/time.ts';
import {getSettings} from '../../settings.ts';
import {isoNow} from '../../store.ts';
import type {Store} from '../../store.ts';
import type {AdapterContext, SourceAdapter} from '../../sync/adapter.ts';
import {ProviderError} from '../../sync/errors.ts';
import {claimProviderId} from '../../commands/itemMirror.ts';
import {requestIdFor, TodoistApi} from './api.ts';
import type {TodoistApiOptions, TodoistTask} from './api.ts';
import {readDue, repeatOf, writeDue} from './due.ts';
import {syncActivity, syncCompleted, syncTodoist, todoistCalendar} from './sync.ts';

// The sync_cursors scope that keeps the moves waiting for an explanation, as JSON.
const MOVES = 'repeat_moves';

export type TodoistOptions = TodoistApiOptions;

function api(options: TodoistOptions, context: AdapterContext): TodoistApi {
  const credentials = context.credentials();
  if (credentials?.kind !== 'api_key') throw new ProviderError('auth', 'Todoist isn\'t connected; connect it in Settings › Accounts.');
  return new TodoistApi(options, credentials.key, context.signal);
}

const itemRow = (store: Store, id: number) => store.db.select().from(t.items).where(eq(t.items.id, id)).get() ?? null;

/** A row's due as Todoist is sent it: with its repeat, when it repeats. */
const dueOf = (store: Store, row: ItemRow) => ({...writeDue({dueDate: row.dueDate, dueAt: row.dueAt, repeat: row.dueRecurring ? repeatOf(row.dueString) : null}, store.timeZone), due_lang: 'en'});

/**
 * The due a reopened occurrence puts back, as the Sync command takes it: the day (with its
 * time, wall-clock in the user's zone) and the repeat as Todoist words it.
 */
function occurrenceDue(store: Store, row: ItemRow) {
  const date = row.dueAt ? `${localDay(row.dueAt, store.timeZone)}T${localTime(row.dueAt, store.timeZone)}:00` : row.dueDate;
  return {date, string: row.dueString, lang: 'en', is_recurring: true};
}

/** Todoist's answer is the truth for the due it worked out: "every mon starting Wed" lands on Monday. */
function takeDue(store: Store, rowId: number, task: TodoistTask) {
  const due = task.due ? readDue(task.due, store.timeZone) : null;
  if (!due) return;
  store.db.update(t.items).set({dueDate: due.dueDate, dueAt: due.dueAt, dueString: task.due!.string ?? null, dueRecurring: Boolean(task.due!.is_recurring)}).where(eq(t.items.id, rowId)).run();
}

/**
 * A project's Todoist id by name. Else the lit calendar set's project's, else Settings' default
 * project's (names too, as the editor and proposals show them). Else Todoist's Inbox (by leaving it out).
 */
function projectId(store: Store, name: string | null): string | undefined {
  return namedProject(store, name) ?? namedProject(store, litSetNow(store)?.project ?? null) ?? namedProject(store, getSettings(store).todoist.default_project);
}

const namedProject = (store: Store, name: string | null) =>
  (name ? store.db.select().from(t.todoistProjects).where(eq(t.todoistProjects.name, name)).get()?.providerId : undefined);

/** A project the user chose to make: made in Todoist, then listed here at once rather than at the next sync. */
async function newProject(store: Store, todoist: TodoistApi, name: string, requestId: string): Promise<string> {
  const project = await todoist.createProject(name, requestId);
  store.db.insert(t.todoistProjects).values({providerId: project.id, name: project.name, position: project.child_order ?? 0, inbox: false}).onConflictDoNothing().run();
  return project.id;
}

function readCursor(store: Store, sourceId: number, scope: string) {
  return store.db.select().from(t.syncCursors).where(and(eq(t.syncCursors.sourceId, sourceId), eq(t.syncCursors.scope, scope))).get()?.cursor ?? null;
}

function writeCursor(store: Store, sourceId: number, scope: string, cursor: string) {
  const updatedAt = isoNow(store);
  store.db.insert(t.syncCursors).values({sourceId, scope, cursor, updatedAt}).onConflictDoUpdate({target: [t.syncCursors.sourceId, t.syncCursors.scope], set: {cursor, updatedAt}}).run();
}

const readMoves = (store: Store, sourceId: number): RepeatMove[] => JSON.parse(readCursor(store, sourceId, MOVES) ?? '[]') as RepeatMove[];
const writeMoves = (store: Store, sourceId: number, moves: RepeatMove[]) => writeCursor(store, sourceId, MOVES, JSON.stringify(moves));

/**
 * A poll: the sync, then the completed list and the activity log. Returns the sync's next cursor
 * (null keeps the one there is), and when to look again while a repeating task's move is
 * unexplained (src/domain/repeatMoves.ts).
 */
async function poll(options: TodoistOptions, context: AdapterContext, cursor: string | null, full: boolean): Promise<{next: string | null; again: string | null}> {
  const {store, source} = context;
  const todoist = api(options, context);
  const {cursor: next, moved} = await syncTodoist(store, todoist, full ? null : cursor);
  // Kept before the reads below: should one fail, the next sync won't see the move again.
  const known = readMoves(store, source.id);
  const found = moved.filter(move => !known.some(other => other.task === move.task && other.from === move.from)).map(move => foundMove(move.task, move.from, move.to, store.now()));
  if (found.length) writeMoves(store, source.id, [...known, ...found]);
  writeCursor(store, source.id, 'completed', await syncCompleted(store, todoist, readCursor(store, source.id, 'completed')));
  const activity = await syncActivity(store, todoist, readCursor(store, source.id, 'activity'));
  writeCursor(store, source.id, 'activity', activity.cursor);
  const moves = readMoves(store, source.id);
  if (!moves.length) return {next, again: null};
  const calendar = todoistCalendar(store);
  // Explained by its done row on the day it left, or by an update that put it on its new day. One
  // gone, or no longer repeating, is dropped.
  const explained = (move: RepeatMove) => {
    const task = store.db.select().from(t.items).where(and(eq(t.items.calendarId, calendar.id), eq(t.items.providerId, move.task), isNull(t.items.recurringItemId))).get();
    if (!task?.dueRecurring) return true;
    if (activity.rescheduled.has(`${move.task}@${move.to}`)) return true;
    return store.db.select({id: t.items.id}).from(t.items).where(and(eq(t.items.recurringItemId, task.id), eq(t.items.originalStart, move.from))).get() !== undefined;
  };
  const after = afterLook(moves, explained, store.now());
  writeMoves(store, source.id, after.moves);
  return {next, again: after.next};
}

async function execute(options: TodoistOptions, context: AdapterContext, command: CommandRow) {
  const {store} = context;
  const todoist = api(options, context);
  const requestId = (step = '') => requestIdFor(command.id, step);
  if (command.kind === 'project_colour') {
    const project = store.db.select().from(t.todoistProjects).where(eq(t.todoistProjects.id, command.targetId)).get();
    if (!project) throw new ProviderError('permanent', 'This project is no longer in Todoist.');
    await todoist.updateProject(project.providerId, {color: command.payload.colour}, requestId());
    return;
  }
  const target = itemRow(store, command.targetId);
  switch (command.kind) {
    case 'item_create': {
      if (!target) return;
      // A subtask goes under its task, in the task's project, at the end of its subtasks.
      const parent = target.parentProviderId;
      const create = parent === null && (command.payload.input as {create_project?: boolean} | undefined)?.create_project && target.project && !namedProject(store, target.project);
      const project = parent !== null ? undefined : create ? await newProject(store, todoist, target.project!, requestId('project')) : projectId(store, target.project);
      const task = await todoist.createTask({
        content: target.title, ...(parent !== null ? {parent_id: parent} : {}), ...(project ? {project_id: project} : {}), ...dueOf(store, target), ...(target.labels?.length ? {labels: target.labels} : {}),
        ...(target.description ? {description: target.description} : {}),
      }, requestId());
      claimProviderId(store, target.id, task.id);
      takeDue(store, target.id, task);
      if (parent !== null && (task.order_key || task.child_order !== undefined)) {
        store.db.update(t.items).set({...(task.order_key ? {orderKey: task.order_key} : {}), ...(task.child_order !== undefined ? {childOrder: task.child_order} : {})}).where(eq(t.items.id, target.id)).run();
      }
      return;
    }
    case 'item_update': {
      if (!target) return;
      // A task's subtasks reordered. The one that moved is sent its new order key. Subtasks
      // without keys are each sent their place, by the Sync command Todoist is retiring for the keys.
      if (Array.isArray(command.payload.subtask_ids)) {
        const moved = command.payload.moved as {id: number; order_key: string} | undefined;
        if (moved) {
          const row = itemRow(store, moved.id);
          if (row) await todoist.command('item_update', {id: row.providerId, order_key: moved.order_key}, requestId());
          return;
        }
        const places = (command.payload.subtask_ids as number[]).map((id, at) => ({id: itemRow(store, id)?.providerId, child_order: at})).filter(place => place.id);
        if (places.length) await todoist.command('item_reorder', {items: places}, requestId());
        return;
      }
      const changes = (command.payload.changes ?? {}) as Record<string, unknown>;
      const body: Record<string, unknown> = {};
      if (changes.title !== undefined) body.content = target.title;
      if (changes.due_date !== undefined || changes.due_at !== undefined || changes.repeat !== undefined) Object.assign(body, dueOf(store, target));
      if (changes.labels !== undefined) body.labels = target.labels ?? [];
      // Todoist's update takes a string and keeps what's left out. An empty one clears it.
      if (changes.description !== undefined) body.description = target.description ?? '';
      if (Object.keys(body).length) takeDue(store, target.id, await todoist.updateTask(target.providerId, body, requestId('update')));
      if (changes.project !== undefined) {
        const project = projectId(store, target.project);
        if (project) await todoist.moveTask(target.providerId, project, requestId('move'));
      }
      return;
    }
    case 'item_complete': {
      if (!target) return;
      // A repeating task's occurrence closes the task itself. Todoist moves it on.
      const task: ItemRow | null = target.recurringItemId === null ? target : itemRow(store, target.recurringItemId);
      if (task) await todoist.closeTask(task.providerId, requestId());
      return;
    }
    case 'item_reopen':
      if (!target) return;
      // A repeating task's done occurrence reopens as Todoist's own Undo does, by the Sync
      // command that puts the task back on that day. Todoist's reopen does nothing on it.
      if (typeof command.payload.occurrence_date === 'string') await todoist.command('item_update_date_complete', {id: target.providerId, due: occurrenceDue(store, target), is_forward: 0}, requestId());
      else await todoist.reopenTask(target.providerId, requestId());
      return;
    case 'item_delete': {
      const row = itemRow(store, command.payload.item_id as number);
      if (!row) return;
      try {
        await todoist.deleteTask(row.providerId, requestId());
      } catch (error) {
        // Already gone in Todoist: the delete is done.
        if (!(error instanceof ProviderError && error.status === 404)) throw error;
      }
      return;
    }
    default:
      throw new ProviderError('permanent', `Todoist can't ${command.kind.replace('item_', '')} a task.`);
  }
}

export function todoistAdapter(options: TodoistOptions = {}): SourceAdapter {
  return {
    async sync(context, cursor) {
      const {next, again} = await poll(options, context, cursor, false);
      return {cursor: next, again};
    },
    // The sweep: everything again, repairing what an incremental sync missed. A move it finds
    // waits for the next sync.
    async sweep(context) {
      const {next} = await poll(options, context, null, true);
      if (next !== null) writeCursor(context.store, context.source.id, '', next);
    },
    execute: (context, command) => execute(options, context, command),
  };
}

