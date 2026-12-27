// Calendar changes as the mirror shows them, including recurring scope (This event, This and
// following, All events), in Google's model. That's a recurring item with an RFC 5545 rule, and
// exceptions for single occurrences (`recurring_item_id` + `original_start`, a deleted occurrence is
// a cancelled exception). The command layer applies these up front (or, for deletes, on
// confirmation). A provider adapter makes the same change at the provider.
import {randomBytes} from 'node:crypto';
import type {ItemChanges, ItemWhen, RecurringScope} from '@setpoint/shared';
import {and, eq, gte, inArray, isNotNull, isNull, sql} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import {ruleFor} from '../domain/recurrence.ts';
import {occursAt, untilMoved} from '../domain/seriesMove.ts';
import {addDays, daysBetween, localDay, localTime, weekday, zonedInstant} from '../domain/time.ts';
import {invalid} from '../errors.ts';
import {transaction} from '../store.ts';
import type {Store} from '../store.ts';
import {planAll, planFollowing} from './seriesRows.ts';
import type {SeriesPlan} from './seriesRows.ts';

export type ItemRow = typeof t.items.$inferSelect;
export type ItemSnapshot = ItemRow;

const RRULE_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

export const localProviderId = () => `local-${randomBytes(9).toString('base64url')}`;
/** A row the provider doesn't have yet, still on the id it was made with. */
export const isLocalProviderId = (providerId: string) => providerId.startsWith('local-');

export function whenOf(row: Pick<ItemRow, 'allDay' | 'startsAt' | 'endsAt' | 'startDate' | 'endDate' | 'dueDate' | 'dueAt'>): ItemWhen {
  return {all_day: row.allDay, starts_at: row.startsAt, ends_at: row.endsAt, start_date: row.startDate, end_date: row.endDate, due_date: row.dueDate, due_at: row.dueAt};
}

/** API changes as columns. */
export function changeColumns(changes: ItemChanges): Partial<ItemRow> {
  const columns: Partial<ItemRow> = {};
  const map: [keyof ItemChanges, keyof ItemRow][] = [
    ['calendar_id', 'calendarId'], ['title', 'title'], ['all_day', 'allDay'], ['starts_at', 'startsAt'], ['ends_at', 'endsAt'],
    ['start_date', 'startDate'], ['end_date', 'endDate'], ['due_date', 'dueDate'], ['due_at', 'dueAt'], ['time_zone', 'timeZone'],
    ['recurrence', 'recurrence'], ['place', 'place'], ['address', 'address'], ['attendees', 'attendees'], ['reminders', 'reminders'], ['leave_reminder', 'leaveReminder'], ['leave_buffer', 'leaveBuffer'], ['project', 'project'], ['colour', 'colour'], ['labels', 'labels'], ['description', 'description'],
  ];
  for (const [from, to] of map) if (changes[from] !== undefined) (columns as Record<string, unknown>)[to] = changes[from];
  // A task's repeat is its due words until Todoist answers with its own.
  if (changes.repeat !== undefined) Object.assign(columns, {dueString: changes.repeat, dueRecurring: changes.repeat !== null});
  return columns;
}

/** Replaces UNTIL (and any COUNT) so the series ends before `before`. */
export function endRuleBefore(rule: string, before: string): string {
  const until = new Date(Date.parse(before) - 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const parts = rule.replace(/^RRULE:/, '').split(';').filter(part => part && !/^(UNTIL|COUNT)=/.test(part));
  return `RRULE:${[...parts, `UNTIL=${until}`].join(';')}`;
}

/** Moves a weekly rule's day: Gym on Wednesdays moved to Thursday for all events is MO,TH,FR. */
export function swapRuleDay(rule: string, from: number, to: number): string {
  if (from === to) return rule;
  return rule.replace(/BYDAY=([A-Z,]+)/, (_, days: string) => {
    const list = days.split(',').map(day => (day === RRULE_DAYS[from] ? RRULE_DAYS[to]! : day));
    return `BYDAY=${[...new Set(list)].sort((a, b) => ((RRULE_DAYS.indexOf(a) + 6) % 7) - ((RRULE_DAYS.indexOf(b) + 6) % 7)).join(',')}`;
  });
}

function snapshot(store: Store, ids: number[]): ItemSnapshot[] {
  return ids.length ? store.db.select().from(t.items).where(inArray(t.items.id, ids)).all() : [];
}

/**
 * The done occurrences that reopen: each repeating task's latest, while the task still
 * repeats. Todoist puts the task back on that day. An older one is a record of work done, as Todoist
 * treats it.
 */
export function reopenableOccurrences(store: Store): Set<number> {
  const done = store.db.select({id: t.items.id, taskId: t.items.recurringItemId, day: t.items.originalStart}).from(t.items)
    .where(and(eq(t.items.kind, 'task'), isNotNull(t.items.recurringItemId), isNotNull(t.items.doneAt))).all();
  const latest = new Map<number, {id: number; day: string}>();
  for (const row of done) {
    const seen = latest.get(row.taskId!);
    if (!seen || row.day! > seen.day) latest.set(row.taskId!, {id: row.id, day: row.day!});
  }
  if (!latest.size) return new Set();
  const repeating = new Set(store.db.select({id: t.items.id}).from(t.items)
    .where(and(inArray(t.items.id, [...latest.keys()]), isNull(t.items.recurringItemId), eq(t.items.dueRecurring, true), eq(t.items.cancelled, false))).all().map(row => row.id));
  return new Set([...latest].filter(([taskId]) => repeating.has(taskId)).map(([, occurrence]) => occurrence.id));
}

/**
 * Clears the way for occurrences to change places: one row's new start or id may be another's old
 * one, and a series has one row for each.
 */
function vacate(store: Store, ids: number[]) {
  if (!ids.length) return;
  store.db.update(t.items).set({originalStart: sql`'moving:' || ${t.items.id}`, providerId: sql`'moving:' || ${t.items.id}`})
    .where(and(inArray(t.items.id, ids), isNotNull(t.items.recurringItemId))).run();
}

/** Move back: deletes what the change created and puts the changed rows back as they were. */
export function restoreItems(store: Store, rows: ItemSnapshot[], created: number[]) {
  if (created.length) store.db.delete(t.items).where(inArray(t.items.id, created)).run();
  vacate(store, rows.map(row => row.id));
  for (const row of rows) {
    const {id, ...rest} = row;
    const updated = store.db.update(t.items).set(rest).where(eq(t.items.id, id)).run();
    if (!updated.changes) store.db.insert(t.items).values(row).run();
  }
}

/** One occurrence of a recurring item: its start and end. */
function occurrenceOf(master: ItemRow, occurrenceStart: string) {
  const duration = Date.parse(master.endsAt!) - Date.parse(master.startsAt!);
  return {startsAt: occurrenceStart, endsAt: new Date(Date.parse(occurrenceStart) + duration).toISOString()};
}

function newRow(store: Store, values: Omit<ItemRow, 'id'>): number {
  return store.db.insert(t.items).values(values).returning({id: t.items.id}).get().id;
}

export interface ItemChangeResult {
  // The item the change is about: the one changed, or the exception made for one occurrence.
  targetId: number;
  previous: {items: ItemSnapshot[]; created: number[]};
  previousWhen: ItemWhen;
  touched: number[];
}

/**
 * Applies a change to the mirror. A recurring item's occurrence (`occurrenceStart`) changes alone
 * (an exception), with the ones after it (the series splits), or with every one (the series moves,
 * past ones too, and a weekly rule follows the day).
 */
export function changeItemInMirror(store: Store, item: ItemRow, changes: ItemChanges, scope: RecurringScope, occurrenceStart: string | null, timeZone: string): ItemChangeResult {
  const columns = changeColumns(changes);
  const ruled = (rule: string) => ruleFor(rule, columns.allDay ?? item.allDay, columns.timeZone ?? item.timeZone ?? timeZone);
  if (columns.recurrence) columns.recurrence = ruled(columns.recurrence);
  if (columns.recurrence === null && scope !== 'this') {
    const series = item.recurringItemId === null ? item : store.db.select().from(t.items).where(eq(t.items.id, item.recurringItemId)).get()!;
    if (series.recurrence || series.expanded) return endRepeat(store, series, changes, columns, scope, item.recurringItemId === null ? occurrenceStart : item.originalStart);
  }
  // An exception changed on its own is a plain change. With following or all, its series changes.
  if (item.recurringItemId !== null && scope !== 'this') {
    const master = store.db.select().from(t.items).where(eq(t.items.id, item.recurringItemId)).get()!;
    return changeItemInMirror(store, master, changes, scope, item.originalStart, timeZone);
  }
  if (!item.recurrence || item.recurringItemId !== null) {
    const previous = snapshot(store, [item.id]);
    store.db.update(t.items).set(columns).where(eq(t.items.id, item.id)).run();
    return {targetId: item.id, previous: {items: previous, created: []}, previousWhen: whenOf(item), touched: [item.id]};
  }
  if (!occurrenceStart) throw invalid('Name the occurrence (occurrence_start) to change a recurring event.');
  if (item.allDay || !item.startsAt) return changeAllDaySeries(store, item, changes, columns, scope);
  const occurrence = occurrenceOf(item, occurrenceStart);
  const previousWhen = {...whenOf(item), starts_at: occurrence.startsAt, ends_at: occurrence.endsAt};
  const {id: _id, ...base} = item;

  if (scope === 'this') {
    const id = newRow(store, {
      ...base, startsAt: occurrence.startsAt, endsAt: occurrence.endsAt, recurrence: null, providerId: localProviderId(),
      recurringItemId: item.id, originalStart: occurrenceStart, cancelled: false, ...columns,
    });
    return {targetId: id, previous: {items: [], created: [id]}, previousWhen, touched: [id, item.id]};
  }

  // Following or all: the occurrence's new time sets the series' shift.
  const newStart = columns.startsAt ?? occurrence.startsAt;
  const newEnd = columns.endsAt ?? new Date(Date.parse(occurrence.endsAt) + Date.parse(newStart) - Date.parse(occurrence.startsAt)).toISOString();
  const duration = Date.parse(newEnd) - Date.parse(newStart);
  // Days are the series' own zone's, as its rule's are.
  const [oldZone, zone] = [item.timeZone ?? timeZone, columns.timeZone ?? item.timeZone ?? timeZone];
  const [fromDay, toDay] = [localDay(occurrence.startsAt, oldZone), localDay(newStart, zone)];
  // By the clock on the wall, as a move across a daylight saving change isn't a whole number of days.
  const moved = Date.parse(newStart) !== Date.parse(occurrence.startsAt) || zone !== oldZone;
  const startsAt = moved ? zonedInstant(addDays(localDay(item.startsAt, oldZone), daysBetween(fromDay, toDay)), localTime(newStart, zone), zone) : item.startsAt;
  const swapped = swapRuleDay(columns.recurrence ?? (columns.allDay ? ruled(item.recurrence) : item.recurrence), weekday(fromDay), weekday(toDay));
  const rule = untilMoved(swapped, {rule: item.recurrence, startsAt: item.startsAt, zone: oldZone}, {rule: swapped, startsAt, zone});
  const previous = snapshot(store, [item.id]);

  if (scope === 'all' || occurrenceStart === item.startsAt) {
    const after = {...columns, startsAt, endsAt: new Date(Date.parse(startsAt) + duration).toISOString(), recurrence: rule};
    // Moved with days deleted on their own, the series takes them as days off, and Google expands it from then on.
    const series = {rule: item.recurrence, startsAt: item.startsAt, zone: oldZone};
    const daysOff = !item.expanded && moved && !columns.allDay && store.db.select().from(t.items).where(and(eq(t.items.recurringItemId, item.id), eq(t.items.cancelled, true))).all()
      .some(row => occursAt(series, row.originalStart!));
    if (item.expanded || daysOff) return changeExpandedSeries(store, item, {...after, expanded: true}, columns, previousWhen);
    store.db.update(t.items).set(after).where(eq(t.items.id, item.id)).run();
    // A series moved to another calendar takes its occurrences with it, as Google's events.move does.
    const exceptions = columns.calendarId === undefined ? [] : store.db.select().from(t.items).where(eq(t.items.recurringItemId, item.id)).all();
    if (exceptions.length) store.db.update(t.items).set({calendarId: columns.calendarId}).where(eq(t.items.recurringItemId, item.id)).run();
    return {targetId: item.id, previous: {items: [...previous, ...exceptions], created: []}, previousWhen, touched: [item.id, ...exceptions.map(row => row.id)]};
  }
  store.db.update(t.items).set({recurrence: endRuleBefore(item.recurrence, occurrenceStart)}).where(eq(t.items.id, item.id)).run();
  const id = newRow(store, {
    ...base, ...columns, startsAt: newStart, endsAt: newEnd, recurrence: rule.replace(/;?COUNT=\d+/, ''), providerId: localProviderId(),
    recurringItemId: null, originalStart: null, cancelled: false,
  });
  const rows = store.db.select().from(t.items).where(and(eq(t.items.recurringItemId, item.id), gte(t.items.originalStart, occurrenceStart))).all();
  const deleted = rows.filter(row => row.cancelled);
  // Days deleted on their own are days off of the new series, which Google then expands.
  if (item.expanded || (deleted.length && !columns.allDay)) {
    const series = snapshot(store, [id])[0]!;
    const plan = planFollowing(rows, item, series, occurrenceStart, localProviderId, {now: store.now(), timeZone: store.timeZone});
    if (plan.expanded !== series.expanded) store.db.update(t.items).set({expanded: plan.expanded}).where(eq(t.items.id, id)).run();
    const {changed, created} = applyPlan(store, plan);
    return {targetId: item.id, previous: {items: [...previous, ...rows], created: [id, ...created]}, previousWhen, touched: [item.id, id, ...changed, ...created]};
  }
  return {targetId: item.id, previous: {items: [...previous, ...deleted], created: [id]}, previousWhen, touched: [item.id, id]};
}

/** What an occurrence changed on its own can have of its own, beside its time. The rest is its series'. */
const OWN = ['title', 'place', 'address', 'reminders', 'leaveReminder', 'leaveBuffer', 'colour', 'description', 'transparency'] as const;

/**
 * Does not repeat: the occurrence stays as one event, as it was (with what it had of its own) and
 * with the change's other fields. With This and following the series ends before it, and it's an event
 * of its own. With All events, or from the first occurrence, the series becomes it, so it keeps the
 * series' id at Google. The other occurrences' rows go with the part they belong to.
 */
function endRepeat(store: Store, series: ItemRow, changes: ItemChanges, columns: Partial<ItemRow>, scope: RecurringScope, occurrenceStart: string | null): ItemChangeResult {
  if (series.allDay || !series.startsAt) return changeAllDaySeries(store, series, changes, columns, scope);
  if (!occurrenceStart) throw invalid('Name the occurrence (occurrence_start) to change a recurring event.');
  const rows = store.db.select().from(t.items).where(eq(t.items.recurringItemId, series.id)).all();
  const own = rows.find(row => row.originalStart === occurrenceStart && !row.cancelled);
  const opened = own ?? {...series, ...occurrenceOf(series, occurrenceStart)};
  const single: Partial<ItemRow> = {
    ...Object.fromEntries(OWN.map(key => [key, opened[key]])),
    allDay: opened.allDay, startsAt: opened.startsAt, endsAt: opened.endsAt, startDate: opened.startDate, endDate: opened.endDate, timeZone: opened.timeZone,
    // A new start alone keeps the length.
    ...(columns.startsAt && opened.startsAt && opened.endsAt ? {endsAt: new Date(Date.parse(opened.endsAt) + Date.parse(columns.startsAt) - Date.parse(opened.startsAt)).toISOString()} : {}),
    ...columns, recurrence: null, expanded: false,
  };
  const previousWhen = whenOf(opened);
  const following = scope === 'following' && occurrenceStart !== series.startsAt;
  const gone = following ? rows.filter(row => row.originalStart! >= occurrenceStart) : rows;
  if (gone.length) store.db.delete(t.items).where(inArray(t.items.id, gone.map(row => row.id))).run();
  const previous = [series, ...gone];
  const touched = previous.map(row => row.id);
  if (!following) {
    store.db.update(t.items).set(single).where(eq(t.items.id, series.id)).run();
    return {targetId: series.id, previous: {items: previous, created: []}, previousWhen, touched};
  }
  if (series.recurrence) store.db.update(t.items).set({recurrence: endRuleBefore(series.recurrence, occurrenceStart)}).where(eq(t.items.id, series.id)).run();
  const {id: _id, ...base} = series;
  const id = newRow(store, {...base, ...single, providerId: localProviderId(), etag: null, icalUid: null, recurringItemId: null, originalStart: null, cancelled: false});
  return {targetId: series.id, previous: {items: previous, created: [id]}, previousWhen, touched: [...touched, id]};
}

/** What moves an all-day series' days, which its day rows (Google's instances) can't follow here. */
const ALL_DAY_TIMING: (keyof ItemChanges)[] = ['all_day', 'starts_at', 'ends_at', 'start_date', 'end_date', 'time_zone', 'recurrence'];

/**
 * All events on a repeating all-day event: Google expands the series, so its days are rows of their
 * own, and the change goes on the series and its rows. A change to its days, or from one day
 * on, isn't supported yet. One day on its own is a plain change to its row.
 */
function changeAllDaySeries(store: Store, master: ItemRow, changes: ItemChanges, columns: Partial<ItemRow>, scope: RecurringScope): ItemChangeResult {
  if (scope !== 'all') throw invalid('Changing a repeating all-day event from one day on isn\'t supported yet: choose This event or All events.');
  if (ALL_DAY_TIMING.some(key => changes[key] !== undefined)) throw invalid('Moving the days of a repeating all-day event isn\'t supported yet.');
  return changeExpandedSeries(store, master, columns, columns, whenOf(master));
}

/** What says when an item is, which an occurrence works out from its series rather than takes from it. */
const WHEN = ['allDay', 'startsAt', 'endsAt', 'startDate', 'endDate', 'timeZone', 'recurrence'] as const;

/** All events on a series Google expands: the series takes `after`, and its occurrences' rows change with it. */
function changeExpandedSeries(store: Store, master: ItemRow, after: Partial<ItemRow>, columns: Partial<ItemRow>, previousWhen: ItemWhen): ItemChangeResult {
  const rows = store.db.select().from(t.items).where(eq(t.items.recurringItemId, master.id)).all();
  const fields = {...columns};
  for (const key of WHEN) delete fields[key];
  store.db.update(t.items).set(after).where(eq(t.items.id, master.id)).run();
  const plan = planAll(rows, master, {...master, ...after}, fields, localProviderId, {now: store.now(), timeZone: store.timeZone});
  const {created} = applyPlan(store, plan);
  const ids = [master.id, ...rows.map(row => row.id)];
  return {targetId: master.id, previous: {items: [master, ...rows], created}, previousWhen, touched: [...ids, ...created]};
}

function applyPlan(store: Store, plan: SeriesPlan): {changed: number[]; created: number[]} {
  const removed = plan.removes.map(row => row.id);
  if (removed.length) store.db.delete(t.items).where(inArray(t.items.id, removed)).run();
  vacate(store, plan.updates.filter(({set}) => set.originalStart !== undefined).map(({row}) => row.id));
  for (const {row, set} of plan.updates) {
    // A row vacated keeps its id at Google when its start is still its own.
    const values = set.originalStart === undefined ? set : {providerId: row.providerId, ...set};
    if (Object.keys(values).length) store.db.update(t.items).set(values).where(eq(t.items.id, row.id)).run();
  }
  return {changed: [...removed, ...plan.updates.map(({row}) => row.id)], created: plan.creates.map(values => newRow(store, values))};
}

export interface ItemDeletion {
  item_id: number;
  scope: RecurringScope;
  occurrence_start: string | null;
}

/** One occurrence of a series as a cancelled exception: the row a sync already brought for it, or a new one. */
function cancelOccurrence(store: Store, master: ItemRow, originalStart: string) {
  const there = store.db.update(t.items).set({cancelled: true}).where(and(eq(t.items.recurringItemId, master.id), eq(t.items.originalStart, originalStart))).run();
  if (there.changes) return;
  const {id: _id, ...base} = master;
  newRow(store, {...base, ...occurrenceOf(master, originalStart), recurrence: null, providerId: localProviderId(), recurringItemId: master.id, originalStart, cancelled: true});
}

/** Deletes in the mirror, once the provider confirms: an occurrence, it and the ones after, or the series. */
export function deleteItemInMirror(store: Store, deletion: ItemDeletion) {
  const item = store.db.select().from(t.items).where(eq(t.items.id, deletion.item_id)).get();
  if (!item) return;
  if (item.recurringItemId !== null) {
    if (deletion.scope === 'this') {
      store.db.update(t.items).set({cancelled: true}).where(eq(t.items.id, item.id)).run();
      return;
    }
    deleteItemInMirror(store, {item_id: item.recurringItemId, scope: deletion.scope, occurrence_start: item.originalStart});
    return;
  }
  if (!item.recurrence || deletion.scope === 'all' || !deletion.occurrence_start || deletion.occurrence_start === item.startsAt) {
    if (item.recurrence && deletion.scope === 'this' && deletion.occurrence_start) {
      // The first occurrence alone.
      cancelOccurrence(store, item, deletion.occurrence_start);
      return;
    }
    store.db.delete(t.items).where(eq(t.items.id, item.id)).run();
    return;
  }
  if (deletion.scope === 'following') {
    store.db.update(t.items).set({recurrence: endRuleBefore(item.recurrence, deletion.occurrence_start)}).where(eq(t.items.id, item.id)).run();
    return;
  }
  cancelOccurrence(store, item, deletion.occurrence_start);
}

/** Gives a mirror row the provider's id, taking it from a row a racing sync made for the same event. */
export function claimProviderId(store: Store, itemId: number, providerId: string, etag?: string | null) {
  transaction(store, () => {
    const row = store.db.select().from(t.items).where(eq(t.items.id, itemId)).get();
    if (!row) return;
    const twin = store.db.select().from(t.items).where(and(eq(t.items.calendarId, row.calendarId), eq(t.items.providerId, providerId))).get();
    if (twin && twin.id !== itemId) store.db.delete(t.items).where(eq(t.items.id, twin.id)).run();
    store.db.update(t.items).set({providerId, ...(etag === undefined ? {} : {etag})}).where(eq(t.items.id, itemId)).run();
  });
}

