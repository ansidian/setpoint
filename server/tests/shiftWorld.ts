// The user's shift: a weekday series on the fake Google, one Google expands or one drawn by its
// rule, with what the series tests do to it and read of it.
import {itemScopeInput, itemUpdateInput} from '@setpoint/shared';
import type {ItemChanges, RecurringScope} from '@setpoint/shared';
import {asc} from 'drizzle-orm';
import {deleteItem, updateItem} from '../src/commands/items.ts';
import * as t from '../src/db/schema.ts';
import {zoned} from '../src/dev/sample.ts';
import {addDays, localDay} from '../src/domain/time.ts';
import type {GoogleEvent} from '../src/providers/gcal/api.ts';
import {itemsInRange} from '../src/queries/items.ts';
import {calendarWorld, PERSONAL} from './calendarWorld.ts';

export const ZONE = 'America/Los_Angeles';
export const WEEKDAYS = 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
export const TUE_THU = 'RRULE:FREQ=WEEKLY;BYDAY=TU,TH';
// Days off: Thu, Oct 1, Mon, Oct 12 and Thu, Nov 26.
export const OFF = 'EXDATE;TZID=America/Los_Angeles:20261001T090000,20261012T090000,20261126T090000';
export const FIRST_OFF = 'EXDATE;TZID=America/Los_Angeles:20261001T090000';
export const SPLIT = '2026-10-08';

export async function shiftWorld(recurrence = [OFF, WEEKDAYS]) {
  const world = await calendarWorld();
  const {w, google, run, day} = world;
  const put = (event: Partial<GoogleEvent> = {}) => google.put(PERSONAL, {
    id: 'shift', summary: 'Shift', location: 'Harbor Office, 40 Pier Rd', start: {dateTime: zoned('2026-09-28', '09:00'), timeZone: ZONE}, end: {dateTime: zoned('2026-09-28', '17:00'), timeZone: ZONE},
    recurrence, ...event,
  });
  put();
  await run();
  const shifts = (date: string) => day(date).filter(entry => entry.title.startsWith('Shift'));
  const shift = (date: string) => shifts(date)[0]!;
  const change = (changes: ItemChanges, scope: RecurringScope, date = SPLIT) => updateItem(w.store, shift(date).id, itemUpdateInput.parse({changes, scope, occurrence_start: shift(date).occurrence_start ?? undefined}));
  const remove = async (date: string) => {
    deleteItem(w.store, shift(date).id, itemScopeInput.parse({scope: 'this', occurrence_start: shift(date).occurrence_start ?? undefined}));
    await run();
  };
  const rows = () => w.store.db.select().from(t.items).orderBy(asc(t.items.id)).all();
  /** The local days from Sep 28 to Nov 30 the series shows, one entry for each event on each day it touches. One read, as a read for each day is slow. */
  const days = () => {
    const entries = itemsInRange(w.store, '2026-09-28', '2026-12-01').items.filter(entry => entry.title.startsWith('Shift'))
      .map(entry => [localDay(entry.starts_at!, ZONE), localDay(Date.parse(entry.ends_at!) - 1, ZONE)] as const);
    return Array.from({length: 64}, (_, at) => addDays('2026-09-28', at)).flatMap(date => entries.filter(([first, last]) => first <= date && date <= last).map(() => date));
  };
  const refuse = () => google.fault({method: 'PATCH', path: /\/events\//, response: {status: 400, body: {error: {code: 400, message: 'Invalid value', errors: [{reason: 'invalid', message: 'Invalid value'}]}}}});
  return {...world, shift, shifts, change, remove, rows, days, refuse, put};
}

export const at = (date: string, start: string, end: string) => ({starts_at: zoned(date, start), ends_at: zoned(date, end)});
export const TEN = at(SPLIT, '10:00', '18:00');

/** The two ways the calendar draws a series. */
export const KINDS: [string, string[]][] = [['one Google expands', [OFF, WEEKDAYS]], ['one drawn by its rule', [WEEKDAYS]]];
