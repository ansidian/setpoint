// Calendar changes as commands: create, change (with recurring scope), delete, and complete or
// reopen a task. Each goes to the calendar's source: its Google account's Calendar connection, or
// Todoist. A Google calendar's colour and a Todoist project's go the same way.
import type {GoogleColour, TodoistColour, ItemCreateInput, ItemUpdateInput, ItemScopeInput} from '@setpoint/shared';
import {colourShade, googleColourLabel, isGoogleColour, setProject, whenProblem} from '@setpoint/shared';
import type {CalendarColour} from '@setpoint/shared';
import {and, asc, eq, isNull} from 'drizzle-orm';
import {litSetNow} from '../calendarSets.ts';
import * as t from '../db/schema.ts';
import {calendarWritable} from '../domain/calendarAccess.ts';
import {eventColoursOn} from '../domain/colours.ts';
import {bySiblingOrder, orderKeyBetween, singleMove} from '../domain/orderKey.ts';
import {ruleFor} from '../domain/recurrence.ts';
import {itemProblem} from '../domain/itemChecks.ts';
import {conflict, invalid, notFound} from '../errors.ts';
import {getSettings} from '../settings.ts';
import {isoNow, noteLive, transaction} from '../store.ts';
import type {Store} from '../store.ts';
import {activeCommand, activeCommands, cancelCommand, createCommand, seriesChanges} from './index.ts';
import type {CommandRow} from './index.ts';
import {repeatAfter} from '../providers/todoist/due.ts';
import {todoistCalendar} from '../providers/todoist/sync.ts';
import {changeItemInMirror, isLocalProviderId, localProviderId, reopenableOccurrences, whenOf} from './itemMirror.ts';
import type {ItemRow} from './itemMirror.ts';

function calendar(store: Store, calendarId: number) {
  const row = store.db.select().from(t.calendars).where(eq(t.calendars.id, calendarId)).get();
  if (!row) throw notFound('No such calendar.');
  return row;
}

/** A calendar the user can only read (a subscribed holiday calendar) takes no change. */
export function refuseReadOnlyCalendar(row: {accessRole: string | null}) {
  if (!calendarWritable(row.accessRole)) throw invalid('This calendar is read-only.');
}

/** An event's own colour is one its calendar offers (its event labels, or the eleven colorIds). */
function refuseColourNotOn(row: typeof t.calendars.$inferSelect, colour: CalendarColour | null | undefined) {
  if (!colour || eventColoursOn(row.eventLabels).includes(colour)) return;
  throw invalid(`${row.name} has no ${isGoogleColour(colour) ? googleColourLabel(colour) : `colour ${colourShade(colour)}`} in Google Calendar.`);
}

/** The source a calendar's changes go through. */
export function calendarSourceId(store: Store, calendarId: number): number | null {
  const row = calendar(store, calendarId);
  const source = row.provider === 'todoist'
    ? store.db.select().from(t.sources).where(eq(t.sources.provider, 'todoist')).orderBy(asc(t.sources.dev)).get()
    : row.accountId === null ? undefined : store.db.select().from(t.sources).where(and(eq(t.sources.provider, 'google_calendar'), eq(t.sources.accountId, row.accountId))).get();
  return source?.id ?? null;
}

function item(store: Store, itemId: number): ItemRow {
  const row = store.db.select().from(t.items).where(eq(t.items.id, itemId)).get();
  if (!row || row.cancelled) throw notFound('No such item.');
  return row;
}

/**
 * Where a task made with no project goes, as Todoist is sent it: the lit calendar set's project,
 * else Settings' default project, else the Inbox. The mirror has it there from the start rather than from a later sync, which may never
 * bring it back, because a sync that ran while the create was on its way has already gone past it.
 */
function taskProjectByDefault(store: Store, defaultProject: string | null): string | null {
  const projects = store.db.select({name: t.todoistProjects.name, inbox: t.todoistProjects.inbox}).from(t.todoistProjects).orderBy(asc(t.todoistProjects.position)).all();
  return setProject(litSetNow(store), projects, defaultProject);
}

/**
 * The task a new subtask goes under, and where. It goes after its last subtask, by an order key
 * when its subtasks all have one, and by place as well. A task Todoist doesn't have yet takes none,
 * because a subtask's own subtasks are added in Todoist (Setpoint's checklist is one level).
 */
function subtaskPlace(store: Store, parentId: number, calendarId: number) {
  const parent = item(store, parentId);
  if (parent.kind !== 'task' || parent.calendarId !== calendarId || parent.recurringItemId !== null) throw invalid('A subtask goes under a Todoist task.');
  if (parent.parentProviderId !== null) throw invalid('A subtask\'s own subtasks are added in Todoist.');
  if (isLocalProviderId(parent.providerId)) throw invalid('This task isn\'t in Todoist yet; add its subtasks once it is.');
  const siblings = store.db.select().from(t.items)
    .where(and(eq(t.items.calendarId, parent.calendarId), eq(t.items.parentProviderId, parent.providerId), isNull(t.items.recurringItemId), eq(t.items.cancelled, false))).all().sort(bySiblingOrder);
  // Todoist puts each at the end as it arrives, so they go one after another, in the order added.
  if (siblings.some(sibling => {
    const active = activeCommand(store, 'item', sibling.id);
    return active?.kind === 'item_create' && active.state === 'pending';
  })) {
    throw conflict('command_pending', 'The subtask before it is still on its way to Todoist.');
  }
  const last = siblings.at(-1);
  const orderKey = siblings.every(sibling => sibling.orderKey !== null) ? orderKeyBetween(last?.orderKey ?? null, null) : null;
  return {parent, parentProviderId: parent.providerId, childOrder: Math.max(-1, ...siblings.map(sibling => sibling.childOrder ?? -1)) + 1, orderKey};
}

export function createItem(store: Store, input: ItemCreateInput): CommandRow {
  const target = calendar(store, input.calendar_id);
  refuseReadOnlyCalendar(target);
  if ((target.provider === 'todoist') !== (input.kind === 'task')) throw invalid(input.kind === 'task' ? 'Tasks go in Todoist.' : 'Events go in a Google calendar.');
  if (input.kind === 'task' && input.colour) throw invalid('Todoist tasks have no colour of their own.');
  refuseColourNotOn(target, input.colour);
  if (input.kind === 'event' && (input.labels.length || input.repeat)) throw invalid('Labels and a Todoist repeat are a task\'s; an event repeats by its rule.');
  // Todoist would drop a repeat sent without the day it starts on.
  if (input.kind === 'task' && input.repeat && !input.due_date) throw invalid('A repeat needs a due date.');
  const settings = getSettings(store);
  // Settings' default reminder isn't the user's pick, so a past event still takes it, sent or left out.
  const byDefault = input.kind === 'event' ? settings.reminders.event_minutes_before : null;
  const problem = itemProblem({...input, reminders: input.reminders ?? [], repeats: input.recurrence !== null || input.repeat !== null},
    {added: (input.reminders ?? []).filter(minutes => minutes !== byDefault), leaveOn: input.leave_reminder, dueChanged: true}, {now: isoNow(store), taskTime: settings.reminders.task_time, timeZone: store.timeZone});
  if (problem) throw invalid(problem);
  const place = input.parent_id === undefined ? null : subtaskPlace(store, input.parent_id, input.calendar_id);
  return createCommand(store, {
    target: 'item', kind: 'item_create', sourceId: calendarSourceId(store, input.calendar_id), payload: {input},
    prepare: () => {
      const id = store.db.insert(t.items).values({
        calendarId: input.calendar_id, providerId: localProviderId(), kind: input.kind, title: input.title, allDay: input.all_day,
        startsAt: input.starts_at, endsAt: input.ends_at, startDate: input.start_date, endDate: input.end_date, dueDate: input.due_date, dueAt: input.due_at,
        timeZone: input.time_zone ?? (input.recurrence ? store.timeZone : null), recurrence: input.recurrence && ruleFor(input.recurrence, input.all_day, input.time_zone ?? store.timeZone), place: input.place, address: input.address,
        attendees: input.attendees, reminders: input.reminders ?? (input.kind === 'event' && settings.reminders.event_minutes_before !== null ? [settings.reminders.event_minutes_before] : []), leaveReminder: input.kind === 'event' && input.leave_reminder, leaveBuffer: input.kind === 'event' ? input.leave_buffer : null,
        // A subtask is in its task's project, as Todoist puts it.
        project: place ? place.parent.project : input.kind === 'task' ? input.project ?? taskProjectByDefault(store, settings.todoist.default_project) : input.project, colour: input.colour,
        labels: input.labels, dueString: input.repeat, dueRecurring: input.repeat !== null, description: input.description,
        ...(place ? {parentProviderId: place.parentProviderId, childOrder: place.childOrder, orderKey: place.orderKey} : {}),
      }).returning({id: t.items.id}).get().id;
      return {targetId: id, previous: {created: [id]}, touched: {items: place ? [id, place.parent.id] : [id], calendars: [input.calendar_id]}};
    },
  });
}

/** A subtask's task, whose checklist redraws when the subtask changes. */
function parentOf(store: Store, row: ItemRow): number[] {
  if (row.parentProviderId === null) return [];
  const parent = store.db.select({id: t.items.id}).from(t.items).where(and(eq(t.items.calendarId, row.calendarId), eq(t.items.providerId, row.parentProviderId))).get();
  return parent ? [parent.id] : [];
}

const DONE_OCCURRENCE = 'A repeating task\'s done occurrence stays as it was, so change the task on its next day.';

/**
 * An item's times before the change's own: a repeating event's are its occurrence's, the one named,
 * whose end moves with its start when the series moves (This and following, All events) as
 * `changeItemInMirror` moves it.
 */
function whenAsChanged(row: ItemRow, changes: ItemUpdateInput['changes'], scope: ItemUpdateInput['scope'], occurrenceStart: string | null) {
  const when = whenOf(row);
  if (!row.recurrence || row.recurringItemId !== null || row.allDay || !occurrenceStart || !row.startsAt || !row.endsAt) return when;
  const end = Date.parse(occurrenceStart) + Date.parse(row.endsAt) - Date.parse(row.startsAt);
  const shift = scope !== 'this' && changes.starts_at ? Date.parse(changes.starts_at) - Date.parse(occurrenceStart) : 0;
  return {...when, starts_at: occurrenceStart, ends_at: new Date(end + shift).toISOString()};
}

const unsettled = (command: CommandRow) => (command.state === 'pending'
  ? conflict('command_pending', 'The last change is still waiting for its provider.')
  : conflict('command_failed', 'The last change failed; try it again or move it back first.'));

/**
 * The occurrences of a series Google expands are rows of their own, which a change to the series
 * holds. So one takes no change of its own until its series' settles, nor the series one while an
 * occurrence it would change has its own.
 */
function refuseUnsettledOccurrences(store: Store, row: ItemRow, input: ItemUpdateInput) {
  const held = seriesChanges(store).get(row.id);
  if (held) throw unsettled(held.command);
  const series = input.scope === 'this' ? undefined : row.recurringItemId === null ? row : item(store, row.recurringItemId);
  // This and following and "Does not repeat" take occurrences away, of a series drawn by its rule too.
  if (!series?.expanded && input.scope !== 'following' && input.changes.recurrence !== null) return;
  if (!series) return;
  const from = input.scope === 'following' ? row.originalStart ?? input.occurrence_start : null;
  const occurrences = new Set(store.db.select({id: t.items.id, originalStart: t.items.originalStart}).from(t.items).where(eq(t.items.recurringItemId, series.id)).all()
    .filter(one => from === null || one.originalStart! >= from).map(one => one.id));
  const own = activeCommands(store, 'item').find(command => occurrences.has(command.targetId));
  if (own) throw unsettled(own);
}

/** A change, with its recurring scope when it's an occurrence of a recurring event. */
export function updateItem(store: Store, itemId: number, input: ItemUpdateInput): CommandRow {
  const row = item(store, itemId);
  if (row.readOnly) throw invalid('Google Calendar doesn\'t let this kind of event be changed here.');
  refuseReadOnlyCalendar(calendar(store, row.calendarId));
  if (row.kind === 'task' && row.recurringItemId !== null) throw invalid(DONE_OCCURRENCE);
  if (row.kind === 'event' && ((input.changes.labels?.length ?? 0) > 0 || input.changes.repeat)) throw invalid('Labels and a Todoist repeat are a task\'s; an event repeats by its rule.');
  // A task with no date is on no page, so taking a task's date off here would leave it nowhere to
  // see or undo. A subtask stays in its task's checklist, so its date comes off here, with its time,
  // repeat and reminders.
  if (row.kind === 'task' && input.changes.due_date === null && row.parentProviderId === null) throw invalid('A task\'s date is taken off in Todoist.');
  // Todoist takes a subtask moved to another project out from under its task, and Setpoint would lose it.
  if (row.parentProviderId !== null && input.changes.project !== undefined && input.changes.project !== row.project) throw invalid('A subtask stays in its task\'s project.');
  const changes = {...input.changes};
  if (row.kind === 'task' && changes.due_date === null) Object.assign(changes, {due_at: null, repeat: null, reminders: []});
  if (row.kind === 'task' && (changes.due_date !== undefined || changes.due_at !== undefined || changes.repeat !== undefined)) {
    // A new date goes to Todoist with the repeat in one due string, or Todoist would drop the repeat.
    const repeat = repeatAfter(row, changes.repeat);
    if (repeat === undefined) throw invalid('Todoist didn\'t say how this task repeats, so its date changes in Todoist.');
    changes.repeat = repeat;
  }
  const when = {...whenAsChanged(row, changes, input.scope, input.occurrence_start), ...changes};
  const problem = whenProblem({kind: row.kind, ...when}) ?? itemProblem({
    ...when, kind: row.kind, reminders: changes.reminders ?? row.reminders ?? [], place: changes.place !== undefined ? changes.place : row.place,
    address: changes.address !== undefined ? changes.address : row.address,
    recurrence: changes.recurrence !== undefined ? changes.recurrence : row.recurrence,
    repeats: row.kind === 'task' ? (changes.repeat !== undefined ? changes.repeat !== null : row.dueRecurring) : (row.recurrence !== null || row.recurringItemId !== null) && input.scope !== 'this',
  }, {
    added: (changes.reminders ?? []).filter(minutes => !(row.reminders ?? []).includes(minutes)), leaveOn: changes.leave_reminder === true && !row.leaveReminder,
    dueChanged: changes.due_date !== undefined || changes.due_at !== undefined,
  }, {now: isoNow(store), taskTime: getSettings(store).reminders.task_time, timeZone: store.timeZone});
  if (problem) throw invalid(problem);
  if (row.kind === 'task' && changes.colour) throw invalid('Todoist tasks have no colour of their own.');
  refuseColourNotOn(calendar(store, changes.calendar_id ?? row.calendarId), changes.colour);
  const moving = changes.calendar_id !== undefined && changes.calendar_id !== row.calendarId;
  if (moving) {
    const from = calendar(store, row.calendarId);
    const to = calendar(store, changes.calendar_id!);
    refuseReadOnlyCalendar(to);
    if (to.provider !== from.provider) throw invalid('An item stays an event or a task.');
    // Google's events.move: within one Google account, and a series as a whole (it refuses an
    // occurrence, "cannotChangeOrganizerOfInstance"). This and following starts a new series there.
    if (row.kind === 'event' && to.accountId !== from.accountId) throw invalid('An event moves only between calendars of the same Google account.');
    if (row.kind === 'event' && (row.recurrence || row.recurringItemId !== null) && input.scope === 'this') {
      throw invalid('Google Calendar moves a repeating event to another calendar only as a series: choose This and following or All events.');
    }
  }
  // An occurrence has no rule of its own at Google, so a new one, or none, is its series'.
  if (row.kind === 'event' && changes.recurrence !== undefined && (row.recurrence || row.recurringItemId !== null) && input.scope === 'this') {
    throw invalid('Google Calendar changes how an event repeats only for the series: choose This and following or All events.');
  }
  refuseUnsettledOccurrences(store, row, input);
  return createCommand(store, {
    target: 'item', kind: 'item_update', sourceId: calendarSourceId(store, row.calendarId),
    // An occurrence that is a row of its own may have moved by the time this is sent: its start is kept from before.
    payload: {item_id: row.id, changes, scope: input.scope, occurrence_start: input.occurrence_start ?? (input.scope === 'this' ? null : row.originalStart), ...(moving ? {from_calendar_id: row.calendarId} : {})},
    prepare: () => {
      const result = changeItemInMirror(store, row, changes, input.scope, input.occurrence_start, store.timeZone);
      return {targetId: result.targetId, previous: result.previous, previousWhen: result.previousWhen, touched: {items: [...result.touched, ...parentOf(store, row)], calendars: [row.calendarId]}};
    },
  });
}

/**
 * Deletes once the provider confirms. Until then the item shows pending. A change still waiting on
 * the item (pending or failed) is cancelled first, in the same transaction, and the delete takes its
 * place. A create that never reached the provider leaves nothing to delete, and an occurrence moved
 * on its own goes back to its series, which is deleted from that occurrence, in the scope asked for.
 */
export function deleteItem(store: Store, itemId: number, input: ItemScopeInput): CommandRow {
  return transaction(store, () => {
    let row = item(store, itemId);
    if (row.readOnly) throw invalid('Google Calendar doesn\'t let this kind of event be deleted here.');
    refuseReadOnlyCalendar(calendar(store, row.calendarId));
    if (row.kind === 'task' && row.recurringItemId !== null) throw invalid(DONE_OCCURRENCE);
    if ((row.recurrence || row.expanded) && row.recurringItemId === null && input.scope !== 'all' && !input.occurrence_start) throw invalid('Name the occurrence (occurrence_start) to delete part of a recurring event.');
    const series = seriesChanges(store).get(row.id);
    // A change that made this occurrence, or moved it to a new series, would take it away again: it settles first.
    if (series && (!series.before || series.before.recurringItemId !== row.recurringItemId)) throw unsettled(series.command);
    const waiting = activeCommand(store, 'item', row.id) ?? series?.command;
    if (waiting) {
      const cancelled = cancelCommand(store, waiting.id);
      const left = store.db.select().from(t.items).where(eq(t.items.id, row.id)).get();
      // A create or change that made this event repeat: without it one of its days is the whole event, so it settles first.
      if (input.scope !== 'all' && row.recurrence && !left?.recurrence && !left?.expanded) throw unsettled(waiting);
      if (!left) {
        return row.recurringItemId !== null && row.originalStart
          ? deleteItem(store, row.recurringItemId, {scope: input.scope, occurrence_start: row.originalStart})
          : cancelled;
      }
      // "Does not repeat" had made the whole series this one event, so deleting it leaves none of it.
      if (left.recurringItemId === null && (left.recurrence || left.expanded) && !row.recurrence) return queueDelete(store, left, {scope: 'all', occurrence_start: null});
      row = left;
    }
    return queueDelete(store, row, input);
  });
}

function queueDelete(store: Store, row: ItemRow, input: ItemScopeInput): CommandRow {
  return createCommand(store, {
    target: 'item', kind: 'item_delete', sourceId: calendarSourceId(store, row.calendarId),
    payload: {item_id: row.id, scope: input.scope, occurrence_start: input.occurrence_start},
    prepare: () => ({targetId: row.id, previousWhen: whenOf(row), touched: {items: [row.id, ...parentOf(store, row)], calendars: [row.calendarId]}}),
  });
}

/**
 * Completes or reopens a task. A repeating task completes one occurrence, named by its due date:
 * only the one Todoist has open now, and only once. The completed occurrence becomes a row of its
 * own, done on its day, which stays after Todoist moves the task on (the tombstone). Meanwhile the
 * task itself is hidden on that day. The task's latest done occurrence reopens, by its own id. The
 * row goes and the task is back on that day, and the change is the task's own. An older one stays
 * done.
 */
export function completeItem(store: Store, itemId: number, done: boolean, occurrenceDate: string | null = null): CommandRow {
  const row = item(store, itemId);
  if (row.kind !== 'task') throw invalid('Only tasks are completed.');
  if (row.dueRecurring && row.recurringItemId === null) {
    if (!done) throw invalid('A repeating task reopens from its done occurrence.');
    const date = occurrenceDate ?? row.dueDate!;
    if (date !== row.dueDate) throw conflict('occurrence_not_open', `This task isn't open on ${date} in Todoist.`);
    const already = store.db.select({id: t.items.id}).from(t.items).where(and(eq(t.items.recurringItemId, row.id), eq(t.items.originalStart, date))).get();
    if (already) throw conflict('unchanged', 'That occurrence is already done.');
    return createCommand(store, {
      target: 'item', kind: 'item_complete', sourceId: calendarSourceId(store, row.calendarId), payload: {item_id: row.id, done, occurrence_date: date},
      prepare: () => {
        const {id: _id, ...base} = row;
        const id = store.db.insert(t.items).values({
          ...base, providerId: `${row.providerId}@${date}`, recurringItemId: row.id, originalStart: date, dueDate: date, doneAt: isoNow(store), cancelled: false,
        }).returning({id: t.items.id}).get().id;
        return {targetId: id, previous: {created: [id]}, touched: {items: [id, row.id], calendars: [row.calendarId]}};
      },
    });
  }
  if (row.recurringItemId !== null && !done) {
    const task = item(store, row.recurringItemId);
    if (!reopenableOccurrences(store).has(row.id)) throw invalid('Todoist has moved this repeating task on; only its latest done occurrence reopens.');
    if (!task.dueString) throw invalid('Todoist didn\'t say how this task repeats, so it reopens in Todoist.');
    return createCommand(store, {
      target: 'item', kind: 'item_reopen', sourceId: calendarSourceId(store, row.calendarId), payload: {item_id: task.id, done, occurrence_date: row.originalStart},
      prepare: () => {
        store.db.delete(t.items).where(eq(t.items.id, row.id)).run();
        store.db.update(t.items).set({dueDate: row.dueDate, dueAt: row.dueAt}).where(eq(t.items.id, task.id)).run();
        return {targetId: task.id, previous: {items: [row, task]}, touched: {items: [row.id, task.id], calendars: [row.calendarId]}};
      },
    });
  }
  if ((row.doneAt !== null) === done) throw conflict('unchanged', done ? 'That task is already done.' : 'That task is already open.');
  // A subtask's check redraws its parent's checklist. The parent itself stays as it is.
  const parent = parentOf(store, row);
  return createCommand(store, {
    target: 'item', kind: done ? 'item_complete' : 'item_reopen', sourceId: calendarSourceId(store, row.calendarId), payload: {item_id: row.id, done},
    prepare: () => {
      store.db.update(t.items).set({doneAt: done ? isoNow(store) : null}).where(eq(t.items.id, row.id)).run();
      return {targetId: row.id, previous: {items: [row]}, touched: {items: [row.id, ...parent], calendars: [row.calendarId]}};
    },
  });
}

/**
 * A task's subtasks in a new order, every one named once. They show in it at once. Todoist
 * orders siblings by their order keys. So the one subtask that moved gets a new key between its new
 * neighbours' and only it is sent. Subtasks Todoist gave no keys are each sent their place instead.
 * The change is the task's (an `item_update`), and Move back puts the subtasks back as they were.
 */
export function reorderSubtasks(store: Store, itemId: number, ids: number[]): CommandRow {
  const row = item(store, itemId);
  if (row.kind !== 'task' || row.recurringItemId !== null) throw invalid('Only a task has subtasks.');
  const subtasks = store.db.select().from(t.items)
    .where(and(eq(t.items.calendarId, row.calendarId), eq(t.items.parentProviderId, row.providerId), isNull(t.items.recurringItemId), eq(t.items.cancelled, false))).all();
  const known = new Set(subtasks.map(subtask => subtask.id));
  if (ids.length !== known.size || new Set(ids).size !== ids.length || ids.some(id => !known.has(id))) throw invalid('Name each of the task\'s subtasks once.');
  const now = [...subtasks].sort(bySiblingOrder).map(subtask => subtask.id);
  if (now.every((id, at) => id === ids[at])) throw conflict('unchanged', 'The subtasks are already in that order.');
  const keys = new Map(subtasks.map(subtask => [subtask.id, subtask.orderKey]));
  let moved: {id: number; order_key: string} | null = null;
  if (subtasks.every(subtask => subtask.orderKey !== null)) {
    const id = singleMove(now, ids);
    if (id === null) throw invalid('Move one subtask at a time.');
    const at = ids.indexOf(id);
    const key = orderKeyBetween(at > 0 ? keys.get(ids[at - 1]!)! : null, at < ids.length - 1 ? keys.get(ids[at + 1]!)! : null);
    if (key === null) throw invalid('Todoist\'s order of these subtasks can\'t be read; reorder them in Todoist.');
    moved = {id, order_key: key};
  }
  return createCommand(store, {
    target: 'item', kind: 'item_update', sourceId: calendarSourceId(store, row.calendarId), payload: {item_id: row.id, subtask_ids: ids, ...(moved ? {moved} : {})},
    prepare: () => {
      ids.forEach((id, at) => store.db.update(t.items).set({childOrder: at, ...(moved?.id === id ? {orderKey: moved.order_key} : {})}).where(eq(t.items.id, id)).run());
      return {targetId: row.id, previous: {items: subtasks}, touched: {items: [row.id, ...ids], calendars: [row.calendarId]}};
    },
  });
}

/**
 * A Google calendar's colour, picked from Google's own and written to the user's calendar list at
 * Google, so Google's own app matches. It shows at once, pending until Google confirms.
 */
export function setCalendarColour(store: Store, calendarId: number, colour: GoogleColour): CommandRow {
  const row = calendar(store, calendarId);
  if (row.provider !== 'google') throw invalid('Todoist has no calendar colour; it shows its ring.');
  if (row.colour === colour) throw conflict('unchanged', 'That calendar already has that colour.');
  return writeCalendarColour(store, row.id, colour);
}

/** The colour to Google as a command: the picked one, or one sync found Setpoint wrote before (calendarColourOf). */
export function writeCalendarColour(store: Store, calendarId: number, colour: GoogleColour): CommandRow {
  const row = calendar(store, calendarId);
  return createCommand(store, {
    target: 'calendar', kind: 'calendar_colour', sourceId: calendarSourceId(store, row.id), payload: {colour},
    prepare: () => {
      store.db.update(t.calendars).set({colour}).where(eq(t.calendars.id, row.id)).run();
      return {targetId: row.id, previous: {calendars: [{id: row.id, colour: row.colour}]}, touched: {calendars: [row.id]}};
    },
  });
}

/**
 * A Todoist project's colour, picked from Todoist's own and written to Todoist, so its
 * apps match. Its tasks' rings take it. It shows at once, pending until Todoist confirms. The
 * Inbox's is Setpoint's own, as Todoist refuses changes to it: kept here, with no command (null).
 */
export function setProjectColour(store: Store, providerId: string, colour: TodoistColour): CommandRow | null {
  const row = store.db.select().from(t.todoistProjects).where(eq(t.todoistProjects.providerId, providerId)).get();
  if (!row) throw notFound('No such Todoist project.');
  if ((row.ownColour ?? row.colour) === colour) throw conflict('unchanged', 'That project already has that colour.');
  // Todoist's calendar row stands for its tasks in the live event, so the rings redraw.
  const calendarId = todoistCalendar(store).id;
  if (row.inbox) {
    store.db.update(t.todoistProjects).set({ownColour: colour}).where(eq(t.todoistProjects.id, row.id)).run();
    noteLive(store, {type: 'items', items: [], calendars: [calendarId], commands: []});
    return null;
  }
  return createCommand(store, {
    target: 'project', kind: 'project_colour', sourceId: calendarSourceId(store, calendarId), payload: {colour},
    prepare: () => {
      store.db.update(t.todoistProjects).set({colour}).where(eq(t.todoistProjects.id, row.id)).run();
      return {targetId: row.id, previous: {projects: [{id: row.id, colour: row.colour as TodoistColour | null}]}, touched: {calendars: [calendarId]}};
    },
  });
}
