// The occurrences of a series Google expands, as a change to the series leaves them. Each is a row
// of its own (server/src/providers/gcal/sync.ts), so All events and This and following change those
// rows with the series, as Google will:
// - An occurrence changed or deleted on its own keeps what it has (Google keeps an exception's
//   changes when its series changes). One deleted stays off when the series moves. A new series (This and following) starts without the changes,
//   and with the deleted days as its days off.
// - The mirror holds no EXDATE or RDATE. The days off are the old rule's days with no row, and the
//   extra days are the rows off the rule.
// - A row that starts at another time takes a local id, as Google's id for it isn't known yet. The
//   sync finds it by its series and original start.
// Days that can't be worked out here (a rule the expander doesn't cover, a switch to or from all
// day) stay where they are until Google's instances come in.
import type * as t from '../db/schema.ts';
import {occurrenceDates, parseRule} from '../domain/recurrence.ts';
import {occursAt, seriesMove} from '../domain/seriesMove.ts';
import {addDays, daysBetween, localDay, localTime, zonedInstant} from '../domain/time.ts';

type ItemRow = typeof t.items.$inferSelect;
type NewItemRow = Omit<ItemRow, 'id'>;

const DAY = 86_400_000;
// The window Google's instances are read for, for series it expands.
export const INSTANCES_BACK_MS = 120 * DAY;
export const INSTANCES_AHEAD_MS = 550 * DAY;

/** What a change does to a series' occurrence rows. */
export interface SeriesPlan {
  updates: {row: ItemRow; set: Partial<ItemRow>}[];
  removes: ItemRow[];
  creates: NewItemRow[];
  // Whether the series is still drawn from its rows. A new one with no days off or extra days is drawn by its rule.
  expanded: boolean;
}

export interface SeriesClock {
  now: Date;
  timeZone: string;
}

const length = (row: ItemRow) => (row.allDay ? daysBetween(row.startDate!, row.endDate!) : Date.parse(row.endsAt!) - Date.parse(row.startsAt!));
const beforeStart = (reminders: number[] | null) => (reminders ?? []).filter(minutes => minutes >= 0);
const OWN = ['title', 'place', 'address', 'leaveReminder', 'leaveBuffer', 'colour', 'description', 'transparency', 'sourceUrl'] as const;

/** Whether an occurrence was changed on its own: it isn't what its series makes it. */
export function changedAlone(row: ItemRow, series: ItemRow): boolean {
  const start = row.allDay ? row.startDate : row.startsAt;
  return row.allDay !== series.allDay || start !== row.originalStart || length(row) !== length(series)
    || OWN.some(key => row[key] !== series[key])
    || JSON.stringify(row.attendees ?? []) !== JSON.stringify(series.attendees ?? [])
    // The reminders after the start are Setpoint's own, which Google's copies never have.
    || beforeStart(row.reminders).join() !== beforeStart(series.reminders).join();
}

/** A timed series' starts by local day in [from, to), as Google gives them, days off aside. Null when the rule isn't covered here. */
function ruleStarts(series: ItemRow, zone: string, from: string, to: string): Map<string, string> | null {
  const rule = series.recurrence === null ? null : parseRule(series.recurrence, until => localDay(until, zone));
  if (!rule) return null;
  const time = localTime(series.startsAt!, zone);
  const first = localDay(series.startsAt!, zone);
  return new Map(occurrenceDates(rule, first, from < first ? first : from, to)
    .map(date => [date, zonedInstant(date, time, zone)] as const)
    // An UNTIL that is a date alone leaves that day out of a timed series.
    .filter(([date, start]) => (rule.untilAt ? start <= rule.untilAt : !rule.untilDate || date < rule.untilDate)));
}

const endOf = (start: string, series: ItemRow) => new Date(Date.parse(start) + length(series)).toISOString();

/** The days shown, and what the old rule says of them. */
function readDays(rows: ItemRow[], before: ItemRow, zone: string) {
  const day = (row: ItemRow) => localDay(row.originalStart!, zone);
  const dates = rows.map(day).sort();
  const [first, last] = [dates[0], dates.at(-1)];
  const old = first === undefined ? null : ruleStarts(before, zone, first, addDays(last!, 1));
  const shown = new Set(rows.filter(row => !row.cancelled).map(day));
  return {
    day, old,
    off: old ? [...old.keys()].filter(date => !shown.has(date)) : [],
    isExtra: (row: ItemRow) => old !== null && old.get(day(row)) !== row.originalStart,
    first, last,
  };
}

/** The local days new occurrences are worked out for: Google's window, or as far as the rows go. */
function windowOf(first: string | undefined, last: string | undefined, {now}: SeriesClock, zone: string): [string, string] {
  const from = localDay(now.getTime() - INSTANCES_BACK_MS, zone);
  const to = addDays(localDay(now.getTime() + INSTANCES_AHEAD_MS, zone), 1);
  return [first !== undefined && first < from ? first : from, last !== undefined && last >= to ? addDays(last, 1) : to];
}

/**
 * All events: `after` is the series once changed and `fields` what each occurrence takes beside its
 * time. A series drawn by its rule comes here when it moves with days deleted on their own, which are
 * its days off from then on. It has rows only for its exceptions, and the rest are made.
 */
export function planAll(rows: ItemRow[], before: ItemRow, after: ItemRow, fields: Partial<ItemRow>, localId: () => string, clock: SeriesClock): SeriesPlan {
  const plan: SeriesPlan = {updates: [], removes: [], creates: [], expanded: true};
  const own = rows.filter(row => row.cancelled || changedAlone(row, before));
  // A series moved to another calendar takes these with it too, as Google's events.move does.
  const moved = fields.calendarId === undefined ? {} : {calendarId: fields.calendarId};
  for (const row of own) plan.updates.push({row, set: moved});
  const rest = rows.filter(row => !own.includes(row));
  const keepDays = (list: ItemRow[]) => list.forEach(row => plan.updates.push({row, set: fields}));

  const [oldZone, zone] = [before.timeZone ?? clock.timeZone, after.timeZone ?? clock.timeZone];
  const sameTime = before.allDay === after.allDay && (before.allDay || (before.startsAt === after.startsAt && length(before) === length(after) && oldZone === zone));
  if (before.allDay || after.allDay || (sameTime && before.recurrence === after.recurrence)) {
    keepDays(rest);
    return plan;
  }
  const {day, old, off, isExtra, first, last} = readDays(rows, before, oldZone);
  const was = {rule: before.recurrence!, startsAt: before.startsAt!, zone: oldZone};
  const move = seriesMove(was, {rule: after.recurrence!, startsAt: after.startsAt!, zone});
  const extra = rest.filter(isExtra);
  const regular = rest.filter(row => !isExtra(row));
  const place = (row: ItemRow, start: string) => {
    const at = {startsAt: start, endsAt: endOf(start, after), timeZone: after.timeZone, originalStart: start};
    plan.updates.push({row, set: {...fields, ...at, ...(start === row.originalStart ? {} : {providerId: localId(), etag: null})}});
  };
  const taken = new Set(own.map(row => row.originalStart));
  const placeOnce = (row: ItemRow, start: string) => {
    if (taken.has(start)) plan.removes.push(row);
    else place(row, start);
    taken.add(start);
  };
  if (before.expanded && before.recurrence === after.recurrence && !move.days) {
    for (const row of rest) placeOnce(row, move.instant(row.originalStart!, 0));
    return plan;
  }
  const {id: _id, ...base} = after;
  const next = ruleStarts(after, zone, ...windowOf(first, last, clock, zone));
  if (!old || !next || first === undefined) {
    keepDays(rest);
    if (!before.expanded) plan.creates.push(occurrence(base, after, after.startsAt!, localId()));
    return plan;
  }
  // The extra days and the days off move with the series, as its lines at Google do.
  for (const row of extra) placeOnce(row, move.instant(row.originalStart!, move.days));
  const deleted = own.filter(row => row.cancelled && occursAt(was, row.originalStart!)).map(day);
  const daysOff = new Set([...[...(before.expanded ? off : []), ...deleted].map(date => addDays(date, move.daysOff(date))), ...own.filter(row => !row.cancelled).map(day)]);
  const wanted = new Map([...next].filter(([date, start]) => !daysOff.has(date) && !taken.has(start)));
  assign(regular, wanted, day, move.days, place, row => plan.removes.push(row));
  for (const start of wanted.values()) plan.creates.push(occurrence(base, after, start, localId()));
  return plan;
}

/** Gives each row a wanted day, its own first, then the one the move takes it to. What's left in `wanted` has no row. */
function assign(rows: ItemRow[], wanted: Map<string, string>, day: (row: ItemRow) => string, shift: number, place: (row: ItemRow, start: string) => void, drop: (row: ItemRow) => void) {
  const pass = (list: ItemRow[], by: number) => list.filter(row => {
    const date = addDays(day(row), by);
    const start = wanted.get(date);
    if (start === undefined) return true;
    wanted.delete(date);
    place(row, start);
    return false;
  });
  const rest = pass(rows, 0);
  (shift ? pass(rest, shift) : rest).forEach(drop);
}

const occurrence = (base: NewItemRow, series: ItemRow, start: string, providerId: string): NewItemRow => ({
  ...base, startsAt: start, endsAt: endOf(start, series), recurrence: null, expanded: false, providerId, etag: null, recurringItemId: series.id, originalStart: start, cancelled: false,
});

/**
 * This and following: `rows` are the old series' from `from` on, and `after` the new series, made.
 * They become the new series' occurrences, but for the deleted ones, which are its days off. A series
 * drawn by its rule has rows only for those and the ones changed alone. With days deleted, the new one
 * gets the rest. With none, or once it's all-day, it's drawn by its rule too, and needs none of them.
 */
export function planFollowing(all: ItemRow[], before: ItemRow, after: ItemRow, from: string, localId: () => string, clock: SeriesClock): SeriesPlan {
  const plan: SeriesPlan = {updates: [], removes: [], creates: [], expanded: true};
  const {id: _id, ...base} = after;
  const taken = new Set<string>();
  const place = (row: ItemRow, start: string) => {
    if (taken.has(start)) return void plan.removes.push(row);
    taken.add(start);
    plan.updates.push({row, set: occurrence(base, after, start, localId())});
  };
  const [oldZone, zone] = [before.timeZone ?? clock.timeZone, after.timeZone ?? clock.timeZone];
  const {day, old, off: missing, isExtra, last} = readDays(all, before, oldZone);
  const deleted = all.filter(row => row.cancelled);
  const rows = all.filter(row => !row.cancelled);
  plan.removes.push(...deleted);
  if (!before.expanded && (!deleted.length || after.allDay)) {
    plan.removes.push(...rows);
    plan.expanded = false;
    return plan;
  }
  const next = after.allDay ? null : ruleStarts(after, zone, ...windowOf(undefined, last, clock, zone));

  if (after.allDay) {
    // The occurrence the change was made on is where it was put. The rest wait for Google.
    for (const row of rows) {
      const first = row.originalStart === from;
      const when = first ? {allDay: true, startsAt: null, endsAt: null, startDate: after.startDate, endDate: after.endDate, originalStart: after.startDate!}
        : {allDay: row.allDay, startsAt: row.startsAt, endsAt: row.endsAt, startDate: row.startDate, endDate: row.endDate, originalStart: row.originalStart};
      plan.updates.push({row, set: {...occurrence(base, before, row.originalStart!, localId()), recurringItemId: after.id, ...when}});
    }
    return plan;
  }
  const move = seriesMove({rule: before.recurrence!, startsAt: from, zone: oldZone}, {rule: after.recurrence!, startsAt: after.startsAt!, zone});
  const time = localTime(after.startsAt!, zone);
  const sameRule = before.recurrence!.replace(/;?(COUNT|UNTIL)=[^;]+/g, '') === after.recurrence!.replace(/;?(COUNT|UNTIL)=[^;]+/g, '');
  if (!old || !next) {
    // The same rule on the same days only changes its time. Otherwise the changed occurrence alone is known.
    const changed = rows.find(row => row.originalStart === from);
    if (changed) place(changed, after.startsAt!);
    else plan.creates.push(occurrence(base, after, after.startsAt!, localId()));
    for (const row of rows) if (row.originalStart !== from) place(row, sameRule && !move.days ? zonedInstant(day(row), time, zone) : row.originalStart!);
    return plan;
  }
  // The days off and the extra days move with the series, as its lines at Google do.
  const off = [...(before.expanded ? missing : []), ...deleted.filter(row => !isExtra(row)).map(day)];
  const extra = rows.filter(isExtra);
  plan.expanded = off.length > 0 || extra.length > 0 || deleted.length > 0;
  if (!plan.expanded) {
    plan.removes.push(...rows);
    return plan;
  }
  for (const row of extra) place(row, move.instant(row.originalStart!, move.days));
  const gone = new Set(off.map(date => addDays(date, move.daysOff(date))));
  const wanted = new Map([...next].filter(([date, start]) => !gone.has(date) && !taken.has(start)));
  assign(rows.filter(row => !isExtra(row)), wanted, day, move.days, place, row => plan.removes.push(row));
  for (const start of wanted.values()) plan.creates.push(occurrence(base, after, start, localId()));
  return plan;
}
