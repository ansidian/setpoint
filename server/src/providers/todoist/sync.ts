// Todoist into the mirror, polled (Todoist's webhook only wakes a sync sooner). Todoist's sync
// token is the cursor ("*" for everything). A refused token is retried once as a full sync. A full
// sync is the whole list (open tasks it leaves out are gone). Deletions arrive as `is_deleted`, and
// each sync applies in one transaction. A task with no date is kept like any other, off the
// calendar, so one that loses its date stays.
//
// Completed occurrences of repeating tasks are kept (ea_completed_tasks). Completing one in
// Setpoint makes its row at once (src/commands/items.ts). Ones completed in Todoist's apps are read
// from its activity log, so they no longer vanish when Todoist moves the task on. Todoist's
// completed list never holds a repeating task's occurrence, only tasks really checked, so one-off
// tasks still come from there. A sync never prunes them for being absent. They go with their task
// when it's deleted, or when the log shows the task put back on their day (an Undo in Todoist's
// app, or Setpoint's reopen). The log can list a close a few seconds after the sync that saw the
// task move on, so a move the log doesn't yet explain is looked at again soon after
// (src/domain/repeatMoves.ts).
import {isTodoistColour} from '@setpoint/shared';
import {and, eq, inArray, isNull, notInArray} from 'drizzle-orm';
import {localDay} from '../../domain/time.ts';
import {activeCommands, itemsHeldByCommands} from '../../commands/index.ts';
import type {ItemRow} from '../../commands/itemMirror.ts';
import * as t from '../../db/schema.ts';
import {isoNow, noteLive, transaction} from '../../store.ts';
import type {Store} from '../../store.ts';
import {isSyncTokenRefused} from './api.ts';
import type {SyncAnswer, TodoistActivity, TodoistApi, TodoistTask} from './api.ts';
import {readDue} from './due.ts';

const DAY = 86_400_000;
// How far back the first look at completed tasks goes.
export const COMPLETED_FIRST_LOOK_MS = 14 * DAY;
// How far back any look at the activity log goes, the first included: inside the week Todoist's
// Free plan keeps. Asked for more, Todoist refuses the whole read (403 PREMIUM_ONLY, seen on the
// user's account), which would read as a revoked connection.
export const ACTIVITY_LOOK_MS = 6 * DAY;
// How far before its cursor each look starts again. Todoist's log can list a close a moment after
// its webhook's sync has looked (or Setpoint's clock can trail Todoist's), and a look that began
// right at the cursor would never see it. Reading an event twice changes nothing.
export const ACTIVITY_OVERLAP_MS = 10 * 60_000;

/** The one Todoist calendar row ("Todoist", one more toggle), made on connect. */
export function todoistCalendar(store: Store) {
  const found = store.db.select().from(t.calendars).where(eq(t.calendars.provider, 'todoist')).get();
  if (found) return found;
  const position = store.db.select({id: t.calendars.id}).from(t.calendars).all().length;
  return store.db.insert(t.calendars).values({provider: 'todoist', providerId: 'todoist', name: 'Todoist', colour: null, position}).returning().get();
}

/**
 * A task's columns from Todoist. Its reminders are Setpoint's own, which Todoist never holds. One
 * with no date is kept too (Alfred's search finds it), and no page shows it but its task's checklist.
 */
function taskColumns(task: TodoistTask, projects: Map<string, string>, timeZone: string): Partial<ItemRow> {
  const due = task.due ? readDue(task.due, timeZone) : null;
  return {
    kind: 'task', title: task.content, allDay: true, startsAt: null, endsAt: null, startDate: null, endDate: null,
    dueDate: due?.dueDate ?? null, dueAt: due?.dueAt ?? null, dueString: task.due?.string ?? null, dueRecurring: Boolean(task.due?.is_recurring),
    project: (task.project_id && projects.get(task.project_id)) || null, recurrence: null, labels: task.labels ?? [], description: task.description || null,
    parentProviderId: task.parent_id ?? null, childOrder: task.parent_id ? task.child_order ?? null : null, orderKey: task.parent_id ? task.order_key ?? null : null,
  };
}

/**
 * One sync: incremental from `cursor`, or everything. Returns the next cursor. It returns null to
 * keep the one there is when a change held a task or project the answer named, because Todoist's
 * token can't move past one change alone. So the next sync reads it again, until the hold has ended
 * and it applies.
 */
export async function syncTodoist(store: Store, api: TodoistApi, cursor: string | null): Promise<{cursor: string | null; moved: Moved[]}> {
  let answer: SyncAnswer;
  let full = !cursor;
  try {
    answer = await api.sync(cursor ?? '*');
  } catch (error) {
    if (!cursor || !isSyncTokenRefused(error)) throw error;
    full = true;
    answer = await api.sync('*');
  }
  full = full || Boolean(answer.full_sync);
  const {skipped, moved} = applySync(store, answer, full);
  return {cursor: skipped ? null : answer.sync_token, moved};
}

/** A repeating task's due moved to a later day: Todoist's id, the day it left and the day it landed on. */
export interface Moved {
  task: string;
  from: string;
  to: string;
}

/**
 * Applies a sync's answer. `skipped` when it left a task or a project's colour as it was because a
 * change holds it. `moved` lists the repeating tasks whose due it moved to a later day, which a
 * close in Todoist does before its log may say so (src/domain/repeatMoves.ts).
 */
export function applySync(store: Store, answer: SyncAnswer, full: boolean): {skipped: boolean; moved: Moved[]} {
  return transaction(store, () => {
    const calendar = todoistCalendar(store);
    // Projects first, so tasks get their names. A full sync lists them all, so one it leaves out is
    // gone. The others keep their ids, which a colour change's command names.
    const projectRows = answer.projects ?? [];
    const before = JSON.stringify(store.db.select().from(t.todoistProjects).all());
    if (full) store.db.delete(t.todoistProjects).where(notInArray(t.todoistProjects.providerId, projectRows.map(project => project.id))).run();
    // A colour waiting for Todoist, or failed in place, stays until Try again or Change back. As for a
    // held task, naming a held project counts as a skip, so the token stays and the next sync
    // reads its colour again once the hold has ended.
    const heldProjects = new Set(activeCommands(store, 'project').map(row => row.targetId));
    let skipped = false;
    for (const project of projectRows) {
      if (project.is_deleted || project.is_archived) {
        store.db.delete(t.todoistProjects).where(eq(t.todoistProjects.providerId, project.id)).run();
        continue;
      }
      const values = {name: project.name, position: project.child_order ?? 0, inbox: Boolean(project.inbox_project), colour: isTodoistColour(project.color) ? project.color : null};
      const found = store.db.select().from(t.todoistProjects).where(eq(t.todoistProjects.providerId, project.id)).get();
      if (found && heldProjects.has(found.id)) skipped = true;
      if (found) store.db.update(t.todoistProjects).set(heldProjects.has(found.id) ? {...values, colour: found.colour} : values).where(eq(t.todoistProjects.id, found.id)).run();
      else store.db.insert(t.todoistProjects).values({providerId: project.id, ...values}).run();
    }
    const projectsChanged = JSON.stringify(store.db.select().from(t.todoistProjects).all()) !== before;
    const projects = new Map(store.db.select().from(t.todoistProjects).all().map(row => [row.providerId, row.name]));
    // Labels, for the editor's picker. A task names its labels itself.
    if (full) store.db.delete(t.todoistLabels).run();
    for (const label of answer.labels ?? []) {
      if (label.is_deleted) {
        store.db.delete(t.todoistLabels).where(eq(t.todoistLabels.providerId, label.id)).run();
        continue;
      }
      const values = {name: label.name, position: label.item_order ?? 0};
      store.db.insert(t.todoistLabels).values({providerId: label.id, ...values}).onConflictDoUpdate({target: t.todoistLabels.providerId, set: values}).run();
    }

    const held = itemsHeldByCommands(store);
    const tasks = store.db.select().from(t.items).where(and(eq(t.items.calendarId, calendar.id), isNull(t.items.recurringItemId))).all();
    const byId = new Map(tasks.map(row => [row.providerId, row]));
    const seen = new Set<number>();
    const touched = new Set<number>();
    const moved: Moved[] = [];
    const now = isoNow(store);

    for (const task of answer.items ?? []) {
      const found = byId.get(task.id);
      if (found) seen.add(found.id);
      if (found && held.has(found.id)) {
        skipped = true;
        continue;
      }
      if (task.is_deleted) {
        // Deleted: it goes, with its completed occurrences.
        if (found) {
          store.db.delete(t.items).where(eq(t.items.id, found.id)).run();
          touched.add(found.id);
        }
        continue;
      }
      const columns = taskColumns(task, projects, store.timeZone);
      const doneAt = task.checked ? (found?.doneAt ?? task.completed_at ?? now) : null;
      if (found) {
        if (found.dueRecurring && columns.dueRecurring && found.dueDate && columns.dueDate && columns.dueDate > found.dueDate) moved.push({task: task.id, from: found.dueDate, to: columns.dueDate});
        const updated = store.db.update(t.items).set({...columns, doneAt}).where(eq(t.items.id, found.id)).returning().get()!;
        if (JSON.stringify(found) !== JSON.stringify(updated)) touched.add(found.id);
      } else {
        const row = store.db.insert(t.items).values({calendarId: calendar.id, providerId: task.id, ...columns, reminders: [], doneAt} as typeof t.items.$inferInsert).returning().get();
        seen.add(row.id);
        touched.add(row.id);
      }
    }
    // A full sync lists every open task, so an open one it left out is gone. Done ones are history
    // (a full sync leaves completed tasks out).
    if (full) {
      for (const row of tasks) {
        if (seen.has(row.id) || row.doneAt !== null || row.providerId.startsWith('local-')) continue;
        if (held.has(row.id)) {
          skipped = true;
          continue;
        }
        store.db.delete(t.items).where(eq(t.items.id, row.id)).run();
        touched.add(row.id);
      }
    }
    // A project's new colour redraws its tasks' rings.
    if (touched.size || projectsChanged) noteLive(store, {type: 'items', items: [...touched].sort((a, b) => a - b), calendars: [calendar.id], commands: []});
    return {skipped, moved};
  });
}

/**
 * Tasks completed in Todoist's apps since the last look, from its completed list: a one-off task is
 * marked done. The list never holds a repeating task's occurrence (those come from the activity log,
 * syncActivity). A repeating task in it was completed for good, and its last occurrence becomes its
 * done row on its day (once). A look that left a held task alone ends where it began, so the next
 * one reads it again.
 */
export async function syncCompleted(store: Store, api: TodoistApi, since: string | null): Promise<string> {
  const until = isoNow(store);
  const from = since ?? new Date(store.now().getTime() - COMPLETED_FIRST_LOOK_MS).toISOString();
  const completed = await api.completed(from, until);
  const skipped = transaction(store, () => {
    const calendar = todoistCalendar(store);
    const held = itemsHeldByCommands(store);
    const touched = new Set<number>();
    let skipped = false;
    const ids = [...new Set(completed.map(task => task.id))];
    const tasks = ids.length ? store.db.select().from(t.items).where(and(eq(t.items.calendarId, calendar.id), inArray(t.items.providerId, ids), isNull(t.items.recurringItemId))).all() : [];
    const byId = new Map(tasks.map(row => [row.providerId, row]));
    for (const task of completed) {
      const row = byId.get(task.id);
      const due = task.due ? readDue(task.due, store.timeZone) : null;
      if (!row) continue;
      if (held.has(row.id)) {
        skipped = true;
        continue;
      }
      const doneAt = task.completed_at ? new Date(task.completed_at).toISOString() : until;
      if (due && (task.due?.is_recurring || row.dueRecurring)) {
        // The occurrence it completed, unless Setpoint already holds it.
        const exists = store.db.select({id: t.items.id}).from(t.items).where(and(eq(t.items.recurringItemId, row.id), eq(t.items.originalStart, due.dueDate))).get();
        if (exists) continue;
        const {id: _id, ...base} = row;
        const created = store.db.insert(t.items).values({
          ...base, providerId: `${row.providerId}@${due.dueDate}`, dueDate: due.dueDate, dueAt: due.dueAt, recurringItemId: row.id, originalStart: due.dueDate, doneAt, cancelled: false,
        }).returning({id: t.items.id}).get();
        touched.add(created.id);
      } else if (row.doneAt === null) {
        store.db.update(t.items).set({doneAt}).where(eq(t.items.id, row.id)).run();
        touched.add(row.id);
      }
    }
    if (touched.size) noteLive(store, {type: 'items', items: [...touched].sort((a, b) => a - b), calendars: [calendar.id], commands: []});
    return skipped;
  });
  return skipped ? from : until;
}

/**
 * An event's extra data by its API names (`completed_due_date_local`). Todoist's own connector shows
 * the same fields camel-cased (`completedDueDateLocal`), the only form seen on the user's account,
 * so either is read.
 */
function extraOf(event: TodoistActivity): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(event.extra_data ?? {})) extra[key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)] = value;
  return extra;
}

/** A due in the activity log as a local day: an instant's in the user's zone, or a floating time's own. */
function logDay(value: unknown, timeZone: string): string | null {
  if (typeof value !== 'string') return null;
  if (/(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    const at = Date.parse(value);
    return Number.isNaN(at) ? null : localDay(new Date(at).toISOString(), timeZone);
  }
  return /^\d{4}-\d{2}-\d{2}/.exec(value)?.[0] ?? null;
}

/**
 * Occurrences of repeating tasks completed in Todoist's apps since the last look, from its
 * activity log. A `completed` event of a repeating task names the occurrence's day
 * (`completed_due_date_local`), which becomes its done row (once). An undo leaves that event and
 * adds an `updated` one putting the due back, with no `uncompleted`. So an update that lands the
 * task on a day it holds a done row for undoes it. The row goes, as does one the same look would
 * make. Each occurrence is settled by its last event. One-off tasks are left to the completed list.
 * Each look starts ACTIVITY_OVERLAP_MS before its cursor. A look that left a held task's event alone
 * ends where it began, so the next one reads it again.
 */
export async function syncActivity(store: Store, api: TodoistApi, since: string | null): Promise<{cursor: string; rescheduled: Set<string>}> {
  const until = isoNow(store);
  const earliest = new Date(store.now().getTime() - ACTIVITY_LOOK_MS).toISOString();
  const start = since && since > earliest ? since : earliest;
  const again = new Date(Date.parse(start) - ACTIVITY_OVERLAP_MS).toISOString();
  const from = again > earliest ? again : earliest;
  const events: TodoistActivity[] = [...await api.activities('completed', from, until), ...await api.activities('updated', from, until)]
    .sort((a, b) => Date.parse(a.event_date) - Date.parse(b.event_date) || (a.id ?? 0) - (b.id ?? 0));
  // Each due an update put a task on, as `<task>@<day>`: a reschedule, which explains a move.
  const rescheduled = new Set<string>();
  for (const event of events) {
    const day = event.event_type === 'updated' ? logDay(extraOf(event).due_date, store.timeZone) : null;
    if (day) rescheduled.add(`${event.object_id}@${day}`);
  }
  const skipped = transaction(store, () => {
    const calendar = todoistCalendar(store);
    const held = itemsHeldByCommands(store);
    const ids = [...new Set(events.map(event => event.object_id))];
    const tasks = ids.length ? store.db.select().from(t.items).where(and(eq(t.items.calendarId, calendar.id), inArray(t.items.providerId, ids), isNull(t.items.recurringItemId))).all() : [];
    const byId = new Map(tasks.map(row => [row.providerId, row]));
    // Each occurrence's last word: done (when, and at what time), or put back open.
    const settled = new Map<string, {task: ItemRow; day: string; done: {at: string; dueAt: string | null} | null}>();
    let skipped = false;
    for (const event of events) {
      const task = byId.get(event.object_id);
      const extra = extraOf(event);
      if (!task) continue;
      if (held.has(task.id)) {
        skipped = true;
        continue;
      }
      if (event.event_type === 'completed') {
        if (extra.is_recurring !== true) continue;
        const day = logDay(extra.completed_due_date_local, store.timeZone) ?? logDay(extra.completed_due_date, store.timeZone);
        if (!day) continue;
        const dueAt = extra.has_time === true && typeof extra.completed_due_date === 'string' && !Number.isNaN(Date.parse(extra.completed_due_date)) ? new Date(extra.completed_due_date).toISOString() : null;
        settled.set(`${task.id}@${day}`, {task, day, done: {at: new Date(event.event_date).toISOString(), dueAt}});
      } else if (event.event_type === 'updated') {
        const day = logDay(extra.due_date, store.timeZone);
        if (day) settled.set(`${task.id}@${day}`, {task, day, done: null});
      }
    }
    const touched = new Set<number>();
    for (const {task, day, done} of settled.values()) {
      const exists = store.db.select({id: t.items.id}).from(t.items).where(and(eq(t.items.recurringItemId, task.id), eq(t.items.originalStart, day))).get();
      if (done && !exists) {
        const {id: _id, ...base} = task;
        const created = store.db.insert(t.items).values({
          ...base, providerId: `${task.providerId}@${day}`, dueDate: day, dueAt: done.dueAt, recurringItemId: task.id, originalStart: day, doneAt: done.at, cancelled: false,
        }).returning({id: t.items.id}).get();
        touched.add(created.id);
        touched.add(task.id);
      } else if (!done && exists && held.has(exists.id)) {
        skipped = true;
      } else if (!done && exists) {
        store.db.delete(t.items).where(eq(t.items.id, exists.id)).run();
        touched.add(exists.id);
        touched.add(task.id);
      }
    }
    if (touched.size) noteLive(store, {type: 'items', items: [...touched].sort((a, b) => a - b), calendars: [calendar.id], commands: []});
    return skipped;
  });
  return {cursor: skipped ? start : until, rescheduled};
}
