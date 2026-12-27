// The calendar's read queries: items in a range with recurring events expanded,
// one item, the calendars and the weather. Events and Todoist tasks are one item model.
import type {CalendarOut, CommandOut, ItemOut, ItemsOut, SubtaskOut, TimeToLeaveOut, TodoistLabelOut, TodoistProjectOut, WeatherDayOut} from '@setpoint/shared';
import {eventLink, isTodoistColour} from '@setpoint/shared';
import {and, asc, eq, gte, isNotNull, lt} from 'drizzle-orm';
import {activeCommands, commandPresenter, seriesChanges} from '../commands/index.ts';
import {reopenableOccurrences, whenOf} from '../commands/itemMirror.ts';
import * as t from '../db/schema.ts';
import {eventColoursOn} from '../domain/colours.ts';
import {calendarWritable} from '../domain/calendarAccess.ts';
import {bySiblingOrder} from '../domain/orderKey.ts';
import {occurrenceDates, parseRule} from '../domain/recurrence.ts';
import {pushOf} from '../domain/push.ts';
import type {PushSettings} from '../domain/push.ts';
import {localDay, localTime, zonedInstant} from '../domain/time.ts';
import {notFound} from '../errors.ts';
import {joinLocation} from '../providers/gcal/normalize.ts';
import {repeatOf} from '../providers/todoist/due.ts';
import {readSecret} from '../secrets/store.ts';
import {getSettings} from '../settings.ts';
import type {Store} from '../store.ts';

type ItemRow = typeof t.items.$inferSelect;

/**
 * The calendars the user can only read (a subscribed holiday calendar). Every event on one is
 * read-only, as Google's own kinds of event are, so nothing in Setpoint offers to change it.
 */
function readOnlyCalendars(store: Store): Set<number> {
  const rows = store.db.select({id: t.calendars.id, accessRole: t.calendars.accessRole}).from(t.calendars).all();
  return new Set(rows.filter(row => !calendarWritable(row.accessRole)).map(row => row.id));
}

/**
 * Each Todoist task's subtasks by the task's Todoist id, in Todoist's order. A repeating
 * subtask's done occurrences are rows of their own and aren't listed. Each task's id by its
 * Todoist id too, so a subtask names its task.
 */
interface SubtaskIndex {
  byParent: Map<string, SubtaskOut[]>;
  taskIds: Map<string, number>;
}

function subtasksByParent(rows: ItemRow[], commands: Map<number, CommandOut>): SubtaskIndex {
  const taskIds = new Map(rows.filter(row => row.kind === 'task' && row.recurringItemId === null && !row.cancelled).map(row => [row.providerId, row.id]));
  const byParent = new Map<string, SubtaskOut[]>();
  const children = rows.filter(row => row.parentProviderId !== null && row.recurringItemId === null && !row.cancelled && taskIds.has(row.parentProviderId)).sort(bySiblingOrder);
  for (const row of children) {
    const list = byParent.get(row.parentProviderId!) ?? [];
    list.push({
      id: row.id, title: row.title, done: row.doneAt !== null, command: commands.get(row.id) ?? null,
      parent_id: taskIds.get(row.parentProviderId!)!, due_date: row.dueDate, due_at: row.dueAt, reminders: row.reminders ?? [],
    });
    byParent.set(row.parentProviderId!, list);
  }
  return {byParent, taskIds};
}

/**
 * The series' rules, by the series' id. An occurrence that is a row (one Google expands, or one
 * changed on its own) has no rule of its own, and is presented with its series'.
 */
type SeriesRules = Map<number, string>;
const rulesOf = (rows: Pick<ItemRow, 'id' | 'recurrence'>[]): SeriesRules => new Map(rows.flatMap(row => (row.recurrence !== null ? [[row.id, row.recurrence]] : [])));
const seriesRules = (store: Store): SeriesRules => rulesOf(store.db.select({id: t.items.id, recurrence: t.items.recurrence}).from(t.items).where(isNotNull(t.items.recurrence)).all());

const todoistTasks = (store: Store) => store.db.select().from(t.items).where(eq(t.items.kind, 'task')).all();

function present(row: ItemRow, command: CommandOut | null, locked: Set<number>, reopenable: Set<number>, subtasks: SubtaskIndex, push: PushSettings, rules: SeriesRules, occurrence?: {start: string; end: string}, leave: Map<string, TimeToLeaveOut> = new Map()): ItemOut {
  const start = occurrence?.start ?? row.startsAt;
  const item: Omit<ItemOut, 'push'> = {
    key: occurrence ? `${row.id}@${occurrence.start}` : String(row.id),
    id: row.id, calendar_id: row.calendarId, kind: row.kind, title: row.title,
    all_day: row.allDay, starts_at: occurrence?.start ?? row.startsAt, ends_at: occurrence?.end ?? row.endsAt,
    start_date: row.startDate, end_date: row.endDate, due_date: row.dueDate, due_at: row.dueAt,
    time_zone: row.timeZone, recurring: row.recurrence !== null || row.expanded || row.recurringItemId !== null || row.dueRecurring, recurrence: (row.recurringItemId !== null && rules.get(row.recurringItemId)) || row.recurrence,
    occurrence_start: occurrence?.start ?? null,
    place: row.place, address: row.address, attendees: row.attendees ?? [], reminders: row.reminders ?? [], leave_reminder: row.leaveReminder, leave_buffer: row.leaveBuffer, project: row.project,
    done: row.doneAt !== null, done_at: row.doneAt, command,
    can_reopen: row.kind === 'task' && row.doneAt !== null && (row.recurringItemId === null ? !row.dueRecurring : reopenable.has(row.id)),
    read_only: row.readOnly || locked.has(row.calendarId), birthday: row.birthday, due_string: row.dueString, time_to_leave: (row.leaveReminder && start && leave.get(`${row.id}@${start}`)) || null, colour: row.colour,
    labels: row.labels ?? [], repeat: row.dueRecurring ? repeatOf(row.dueString) : null,
    link: row.kind === 'event' ? eventLink({place: row.place, address: row.address, source_url: row.sourceUrl}) : null,
    transparency: row.kind === 'event' ? row.transparency : null,
    description: row.description,
    subtasks: (row.kind === 'task' && row.recurringItemId === null && subtasks.byParent.get(row.providerId)) || [],
    parent_id: (row.parentProviderId !== null && subtasks.taskIds.get(row.parentProviderId)) || null,
  };
  return {...item, push: pushOf(item, joinLocation(row.place, row.address), push)};
}

/** What decides whether a push will come, read once for a whole read. */
function pushSettings(store: Store): PushSettings {
  const settings = getSettings(store);
  return {
    reminders: settings.notifications.reminders,
    timeToLeave: settings.time_to_leave.enabled && settings.calendar.home !== null && readSecret(store, 'places_api_key') !== null,
    taskTime: settings.reminders.task_time, timeZone: store.timeZone,
  };
}

/** Time to Leave's latest estimates, by occurrence ("12@2026-10-07T21:30:00.000Z"). */
function leaveTimes(store: Store): Map<string, TimeToLeaveOut> {
  const rows = store.db.select().from(t.travelEstimates).where(isNotNull(t.travelEstimates.leaveAt)).all();
  return new Map(rows.map(row => {
    const travel = Math.max(1, Math.ceil(row.durationSeconds! / 60));
    // The buffer the leave time used: the start, less the leave time, less the travel.
    const buffer = Math.max(0, Math.floor((Date.parse(row.occurrenceStart) - Date.parse(row.leaveAt!)) / 60_000) - travel);
    return [`${row.itemId}@${row.occurrenceStart}`, {leave_at: row.leaveAt!, travel_minutes: travel, buffer_minutes: buffer, checked_at: row.checkedAt!}];
  }));
}

function itemCommands(store: Store): Map<number, CommandOut> {
  const presentCommand = commandPresenter(store);
  // An occurrence of a series Google expands shows its series' change, from its own time before. A change of its own comes first.
  const series = [...seriesChanges(store)].map(([id, {command, before}]) => [id, {...presentCommand(command), previous: before && whenOf(before)}] as const);
  return new Map([...series, ...activeCommands(store, 'item').map(row => [row.targetId, presentCommand(row)] as const)]);
}

/** A recurring event's occurrences overlapping [fromAt, toAt), skipping those an exception replaces. */
function occurrences(row: ItemRow, from: string, to: string, fromAt: string, toAt: string, replaced: Set<string>, timeZone: string) {
  const zone = row.timeZone ?? timeZone;
  const duration = Date.parse(row.endsAt!) - Date.parse(row.startsAt!);
  const first = localDay(row.startsAt!, zone);
  const rule = parseRule(row.recurrence!, until => localDay(until, zone));
  // A rule this expander doesn't cover shows its first occurrence. The provider's expansion takes over.
  const dates = rule ? occurrenceDates(rule, first, from < first ? first : daysBefore(from, Math.max(1, Math.ceil(duration / DAY))), to) : [first];
  const time = localTime(row.startsAt!, zone);
  return dates
    .map(date => {
      const start = zonedInstant(date, time, zone);
      return {start, end: new Date(Date.parse(start) + duration).toISOString()};
    })
    // UNTIL is inclusive of an occurrence starting exactly then (RFC 5545).
    .filter(occurrence => occurrence.start < toAt && occurrence.end > fromAt && !replaced.has(occurrence.start) && (!rule?.untilAt || occurrence.start <= rule.untilAt));
}

const DAY = 86_400_000;
// An occurrence that started before the range, by as many days as it lasts, can still run into it.
const daysBefore = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00.000Z`) - days * DAY).toISOString().slice(0, 10);

/** Items in [from, to) (local dates), recurring events expanded, ordered by when they happen. */
export function itemsInRange(store: Store, from: string, to: string): ItemsOut {
  const fromAt = zonedInstant(from, '00:00', store.timeZone);
  const toAt = zonedInstant(to, '00:00', store.timeZone);
  const commands = itemCommands(store);
  const locked = readOnlyCalendars(store);
  const reopenable = reopenableOccurrences(store);
  const rows = store.db.select().from(t.items).all();
  const subtasks = subtasksByParent(rows, commands);
  const replaced = new Map<number, Set<string>>();
  for (const row of rows) {
    if (row.recurringItemId !== null) replaced.set(row.recurringItemId, (replaced.get(row.recurringItemId) ?? new Set()).add(row.originalStart!));
  }
  const items: ItemOut[] = [];
  const leave = leaveTimes(store);
  const push = pushSettings(store);
  const rules = rulesOf(rows);
  for (const row of rows) {
    if (row.cancelled) continue;
    const command = commands.get(row.id) ?? null;
    if (row.kind === 'task') {
      // A task with no date is on no day: a subtask's is in its task's checklist, and a task of its own
      // only Alfred's search finds.
      if (row.dueDate === null) continue;
      // A repeating task done on this day is its completed occurrence's row, not the task's.
      const doneHere = row.recurringItemId === null && replaced.get(row.id)?.has(row.dueDate!);
      if (row.dueDate >= from && row.dueDate < to && !doneHere) items.push(present(row, command, locked, reopenable, subtasks, push, rules));
    } else if (row.expanded && row.recurringItemId === null) {
      // Google expands this series, so its occurrences are rows.
      continue;
    } else if (row.allDay) {
      if (row.startDate! < to && row.endDate! > from) items.push(present(row, command, locked, reopenable, subtasks, push, rules));
    } else if (row.recurrence && row.recurringItemId === null) {
      for (const occurrence of occurrences(row, from, to, fromAt, toAt, replaced.get(row.id) ?? new Set(), store.timeZone)) items.push(present(row, command, locked, reopenable, subtasks, push, rules, occurrence, leave));
    } else if (row.startsAt! < toAt && row.endsAt! > fromAt) {
      items.push(present(row, command, locked, reopenable, subtasks, push, rules, undefined, leave));
    }
  }
  const when = (item: ItemOut) => item.starts_at ?? zonedInstant(item.start_date ?? item.due_date!, '00:00', store.timeZone);
  // All-day items and tasks first on their day, then by time.
  items.sort((a, b) => when(a).localeCompare(when(b)) || Number(b.all_day) - Number(a.all_day) || a.title.localeCompare(b.title));
  return {from, to, items};
}

/** Rows presented as the range read presents them, with their commands and Time to Leave. */
export function itemPresenter(store: Store): (row: ItemRow, occurrence?: {start: string; end: string}) => ItemOut {
  const commands = itemCommands(store);
  const locked = readOnlyCalendars(store);
  const leave = leaveTimes(store);
  const reopenable = reopenableOccurrences(store);
  const subtasks = subtasksByParent(todoistTasks(store), commands);
  const push = pushSettings(store);
  const rules = seriesRules(store);
  return (row, occurrence) => present(row, commands.get(row.id) ?? null, locked, reopenable, subtasks, push, rules, occurrence, leave);
}

export function itemDetail(store: Store, itemId: number): ItemOut {
  const row = store.db.select().from(t.items).where(eq(t.items.id, itemId)).get();
  if (!row || row.cancelled) throw notFound('No such item.');
  const commands = itemCommands(store);
  return present(row, commands.get(row.id) ?? null, readOnlyCalendars(store), reopenableOccurrences(store), subtasksByParent(todoistTasks(store), commands), pushSettings(store), seriesRules(store));
}

export function calendarList(store: Store): CalendarOut[] {
  const presentCommand = commandPresenter(store);
  const commands = new Map(activeCommands(store, 'calendar').map(row => [row.targetId, presentCommand(row)]));
  return store.db.select().from(t.calendars).orderBy(asc(t.calendars.position)).all().map(row => ({
    id: row.id, provider: row.provider, account_id: row.accountId, name: row.name, colour: row.colour, position: row.position, visible: row.visible, listed: row.listed,
    writable: calendarWritable(row.accessRole), event_colours: row.provider === 'google' ? eventColoursOn(row.eventLabels) : [], command: commands.get(row.id) ?? null,
  }));
}

export function setCalendarShown(store: Store, calendarId: number, shown: {visible?: boolean; listed?: boolean}): CalendarOut {
  const updated = store.db.update(t.calendars).set(shown).where(eq(t.calendars.id, calendarId)).returning().get();
  if (!updated) throw notFound('No such calendar.');
  return calendarList(store).find(calendar => calendar.id === calendarId)!;
}

/** Day forecasts in [from, to), when Settings › Calendar has weather on. */
export function weatherDays(store: Store, from: string, to: string, enabled: boolean): WeatherDayOut[] {
  if (!enabled) return [];
  return store.db.select().from(t.weatherDays).where(and(gte(t.weatherDays.date, from), lt(t.weatherDays.date, to), isNotNull(t.weatherDays.condition)))
    .orderBy(t.weatherDays.date).all().map(row => ({date: row.date, condition: row.condition, high_f: row.highF, low_f: row.lowF}));
}

/** Todoist's projects with their colours, and a colour change waiting for Todoist or failed. */
export function todoistProjects(store: Store): TodoistProjectOut[] {
  const presentCommand = commandPresenter(store);
  const commands = new Map(activeCommands(store, 'project').map(row => [row.targetId, presentCommand(row)]));
  return store.db.select().from(t.todoistProjects).orderBy(asc(t.todoistProjects.position)).all()
    .map(row => {
      const colour = row.ownColour ?? row.colour;
      return {id: row.providerId, name: row.name, inbox: row.inbox, colour: isTodoistColour(colour) ? colour : null, visible: row.visible, command: commands.get(row.id) ?? null};
    });
}

/** Shows or hides a Todoist project's tasks in Calendar: Setpoint's own, not a change to Todoist. */
export function setProjectShown(store: Store, providerId: string, visible: boolean): void {
  const updated = store.db.update(t.todoistProjects).set({visible}).where(eq(t.todoistProjects.providerId, providerId)).returning().get();
  if (!updated) throw notFound('No such Todoist project.');
}

/** Todoist's labels, for a task's labels picker. */
export function todoistLabels(store: Store): TodoistLabelOut[] {
  return store.db.select().from(t.todoistLabels).orderBy(asc(t.todoistLabels.position), asc(t.todoistLabels.name)).all()
    .map(row => ({id: row.providerId, name: row.name}));
}
