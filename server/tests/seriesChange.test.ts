// A change to every occurrence, or to one and those after it, of a series Google expands. Its
// occurrences are rows of their own, so each shows the change at once, pending, and Google's
// instances then match the rows already there.
import {itemScopeInput, itemUpdateInput} from '@setpoint/shared';
import type {ItemChanges, RecurringScope} from '@setpoint/shared';
import {asc} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {moveBackCommand, retryCommand} from '../src/commands/index.ts';
import {deleteItem, updateItem} from '../src/commands/items.ts';
import * as t from '../src/db/schema.ts';
import {zoned} from '../src/dev/sample.ts';
import {addDays, localDay} from '../src/domain/time.ts';
import type {GoogleEvent} from '../src/providers/gcal/api.ts';
import {itemsInRange} from '../src/queries/items.ts';
import {calendarWorld, PERSONAL} from './calendarWorld.ts';

const ZONE = 'America/Los_Angeles';
const WEEKDAYS = 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
const TUE_THU = 'RRULE:FREQ=WEEKLY;BYDAY=TU,TH';
// Days off: Thu, Oct 1, Mon, Oct 12 and Thu, Nov 26.
const OFF = 'EXDATE;TZID=America/Los_Angeles:20261001T090000,20261012T090000,20261126T090000';
const FIRST_OFF = 'EXDATE;TZID=America/Los_Angeles:20261001T090000';
const SPLIT = '2026-10-08';

async function shiftWorld(recurrence = [OFF, WEEKDAYS]) {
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
  const rows = () => w.store.db.select().from(t.items).orderBy(asc(t.items.id)).all();
  /** The local days from Sep 28 to Nov 30 the series shows, one entry for each event on each day it touches. One read, as a read for each day is slow. */
  const days = () => {
    const entries = itemsInRange(w.store, '2026-09-28', '2026-12-01').items.filter(entry => entry.title.startsWith('Shift'))
      .map(entry => [localDay(entry.starts_at!, ZONE), localDay(Date.parse(entry.ends_at!) - 1, ZONE)] as const);
    return Array.from({length: 64}, (_, at) => addDays('2026-09-28', at)).flatMap(date => entries.filter(([first, last]) => first <= date && date <= last).map(() => date));
  };
  const refuse = () => google.fault({method: 'PATCH', path: /\/events\//, response: {status: 400, body: {error: {code: 400, message: 'Invalid value', errors: [{reason: 'invalid', message: 'Invalid value'}]}}}});
  return {...world, shift, shifts, change, rows, days, refuse, put};
}

const at = (date: string, start: string, end: string) => ({starts_at: zoned(date, start), ends_at: zoned(date, end)});
const TEN = at(SPLIT, '10:00', '18:00');

describe('All events', () => {
  test.each<[string, ItemChanges, Record<string, unknown>]>([
    ['title', {title: 'Shift (front desk)'}, {title: 'Shift (front desk)'}],
    ['place', {place: 'North Office', address: '9 Hill St'}, {place: 'North Office', address: '9 Hill St'}],
    ['Time to Leave', {leave_reminder: true, leave_buffer: 15}, {leave_reminder: true, leave_buffer: 15}],
    ['notifications', {reminders: [5, 30]}, {reminders: [5, 30]}],
    ['colour', {colour: 'basil'}, {colour: 'basil'}],
  ])('its %s changes on every occurrence at once, pending, and Google\'s instances match those rows', async (_, changes, shown) => {
    const {run, shift, change, days, command} = await shiftWorld();
    const [ids, before] = [['2026-09-29', SPLIT, '2026-11-20'].map(date => shift(date).id), days()];
    const sent = change(changes, 'all');
    for (const date of ['2026-09-29', SPLIT, '2026-11-20']) expect(shift(date)).toMatchObject({...shown, command: {id: sent.id, state: 'pending'}});
    expect(days()).toEqual(before);
    await run();
    expect(command(sent.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect(['2026-09-29', SPLIT, '2026-11-20'].map(date => shift(date).id)).toEqual(ids);
    for (const date of ['2026-09-29', SPLIT, '2026-11-20']) expect(shift(date)).toMatchObject({...shown, command: null});
    expect(days()).toEqual(before);
  });

  test('its calendar changes on every occurrence at once', async () => {
    const {google, w, run, shift, days, change, calendar} = await shiftWorld();
    google.addCalendar({id: 'classes@example.com', summary: 'Classes', backgroundColor: '#16a765'});
    w.advance(16 * 60_000);
    await run();
    const [before, id, to] = [days(), shift('2026-10-20').id, calendar('classes@example.com').id];
    change({calendar_id: to}, 'all');
    expect(shift('2026-10-20')).toMatchObject({calendar_id: to, command: {state: 'pending'}});
    await run();
    expect(shift('2026-10-20')).toMatchObject({id, calendar_id: to, command: null});
    expect(days()).toEqual(before);
  });

  test('a new time shows on every occurrence at once, and Google\'s instances match those rows', async () => {
    const {run, shift, shifts, change, rows} = await shiftWorld();
    const [id, count] = [shift('2026-11-20').id, rows().length];
    change(TEN, 'all');
    // The clock's time holds across the end of daylight saving.
    for (const date of ['2026-09-29', SPLIT, '2026-11-20']) expect(shift(date)).toMatchObject({...at(date, '10:00', '18:00'), command: {state: 'pending'}});
    expect(shifts('2026-10-12')).toEqual([]);
    expect(rows()).toHaveLength(count);
    await run();
    expect(shift('2026-11-20')).toMatchObject({id, ...at('2026-11-20', '10:00', '18:00'), command: null});
    expect(shifts('2026-11-20')).toHaveLength(1);
    expect(shifts('2026-10-12')).toEqual([]);
  });

  // A day off goes where its own occurrence goes. A day the series still has keeps what it had.
  test.each<[string, string[], [string, string], string[], string[]]>([
    ['Fridays to Saturdays, a Friday off', ['20261016', '20261012'], ['2026-10-09', '2026-10-10'], ['2026-10-12', '2026-10-17'], ['2026-10-10', '2026-10-13', '2026-10-19']],
    ['Wednesdays onto Thursdays, a Wednesday off', ['20261014'], ['2026-10-07', '2026-10-08'], ['2026-10-14'], ['2026-10-13', '2026-10-15']],
    ['Wednesdays onto Thursdays, a Thursday off', ['20261015'], ['2026-10-07', '2026-10-08'], ['2026-10-15'], ['2026-10-13', '2026-10-16']],
  ])('a new day, at a new time: %s', async (_, off, [day, to], gone, there) => {
    const {run, shift, shifts, change, days} = await shiftWorld([`EXDATE;TZID=America/Los_Angeles:${off.map(date => `${date}T090000`).join(',')}`, WEEKDAYS]);
    change(at(to, '10:00', '18:00'), 'all', day);
    const shown = days();
    for (const date of gone) expect(shifts(date)).toEqual([]);
    for (const date of there) expect(shift(date)).toMatchObject(at(date, '10:00', '18:00'));
    await run();
    expect(days()).toEqual(shown);
  });

  test('a weekly class moved to the next day takes its day off and its extra day with it', async () => {
    const {run, shift, change, days} = await shiftWorld(['EXDATE;TZID=America/Los_Angeles:20261012T090000', 'RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261103T075959Z', 'RDATE;TZID=America/Los_Angeles:20261016T130000']);
    change(at('2026-10-06', '10:00', '18:00'), 'all', '2026-10-05');
    const shown = days();
    expect(shown).toEqual(['2026-09-29', '2026-10-06', '2026-10-17', '2026-10-20', '2026-10-27']);
    expect(shift('2026-10-17')).toMatchObject(at('2026-10-17', '14:00', '22:00'));
    await run();
    expect(days()).toEqual(shown);
    expect(shift('2026-10-17')).toMatchObject({...at('2026-10-17', '14:00', '22:00'), command: null});
  });

  // Google keeps the cancelled occurrence at its old start, so the series takes a day off at its new one.
  const KINDS: [string, string[]][] = [['one Google expands', [OFF, WEEKDAYS]], ['one drawn by its rule', [WEEKDAYS]]];
  type Shifts = Awaited<ReturnType<typeof shiftWorld>>;
  const remove = async ({w, shift, run}: Shifts, date: string) => {
    deleteItem(w.store, shift(date).id, itemScopeInput.parse({scope: 'this', occurrence_start: shift(date).occurrence_start ?? undefined}));
    await run();
  };
  const daysOffAt = ({google}: Shifts) => google.event(PERSONAL, 'shift')!.recurrence!.filter(line => line.startsWith('EXDATE')).flatMap(line => line.split(':')[1]!.split(',')).sort();

  test.each(KINDS.flatMap(([kind, lines]) => [['All events', '2026-10-08', false], ['All events, its answer lost', '2026-10-08', true], ['This and following from its first', '2026-09-28', false]].map(([how, date, lost]) => [kind, how, lines, date, lost] as [string, string, string[], string, boolean])))('a day deleted on its own stays deleted at a new time: %s, %s', async (_, how, lines, date, lost) => {
    const made = await shiftWorld(lines);
    const {w, google, run, shift, change, days, command} = made;
    await remove(made, '2026-10-20');
    const before = days();
    if (lost) google.fault({method: 'PATCH', path: /\/events\/shift/, response: {status: 503, body: {error: {code: 503, message: 'Backend Error'}}}, done: true});
    const sent = change(at(date, '10:00', '18:00'), how.startsWith('All') ? 'all' : 'following', date);
    const expectShown = (state: unknown) => {
      expect(days()).toEqual(before);
      for (const one of ['2026-09-29', '2026-10-21', '2026-11-20']) expect(shift(one)).toMatchObject({...at(one, '10:00', '18:00'), command: state});
    };
    expectShown(expect.objectContaining({id: sent.id, state: 'pending'}));
    await run();
    w.advance(30_000);
    await run();
    expect(command(sent.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expectShown(null);
    w.advance(25 * 3600_000);
    await run();
    expectShown(null);
    expect(daysOffAt(made).filter(day => day.startsWith('20261020'))).toEqual(['20261020T100000']);
  });

  test.each(KINDS)('moved twice, then back to its first time: only the deleted day is off (%s)', async (_, lines) => {
    const made = await shiftWorld(lines);
    const {w, run, change, days, command} = made;
    await remove(made, '2026-10-20');
    const before = days();
    for (const [start, end] of [['10:00', '18:00'], ['11:00', '19:00'], ['09:00', '17:00'], ['10:00', '18:00']] as const) {
      const sent = change(at(SPLIT, start, end), 'all');
      expect(days()).toEqual(before);
      await run();
      expect(command(sent.id)).toMatchObject({state: 'confirmed', providerMessage: null});
      w.advance(25 * 3600_000);
      await run();
      expect(days()).toEqual(before);
      expect(daysOffAt(made).filter(day => day.startsWith('20261020'))).toEqual([`20261020T${start.replace(':', '')}00`]);
    }
  });

  test('its day moved: a deleted day of the moved weekday goes with it, and one of another stays', async () => {
    const made = await shiftWorld(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR']);
    const {run, change, days} = made;
    await remove(made, '2026-10-14');
    await remove(made, '2026-10-19');
    change(at('2026-10-08', '10:00', '18:00'), 'all', '2026-10-07');
    const shown = days();
    for (const date of ['2026-10-14', '2026-10-15', '2026-10-19']) expect(shown).not.toContain(date);
    for (const date of ['2026-10-12', '2026-10-16', '2026-10-22']) expect(shown).toContain(date);
    await run();
    expect(days()).toEqual(shown);
    expect(daysOffAt(made)).toEqual(['20261015T100000', '20261019T100000']);
  });

  test.each(KINDS)('a day deleted on its own and the move refused: Move back restores every row exactly (%s)', async (_, lines) => {
    const made = await shiftWorld(lines);
    const {w, run, shift, change, rows, days, refuse} = made;
    await remove(made, '2026-10-20');
    const [before, shown] = [rows(), days()];
    refuse();
    const sent = change(TEN, 'all');
    await run();
    expect(shift('2026-10-21').command).toMatchObject({id: sent.id, state: 'failed', can_move_back: true});
    moveBackCommand(w.store, sent.id);
    expect(rows()).toEqual(before);
    expect(days()).toEqual(shown);
  });

  test.each(KINDS)('a series that isn\'t moved keeps its lines as they are, its deleted day still deleted (%s)', async (_, lines) => {
    const made = await shiftWorld(lines);
    const {google, run, change, days} = made;
    await remove(made, '2026-10-20');
    const before = days();
    change({title: 'Shift (front desk)', ...at(SPLIT, '09:00', '18:00')}, 'all');
    await run();
    expect(google.event(PERSONAL, 'shift')!.recurrence).toEqual(lines);
    expect(days()).toEqual(before);
  });

  test('a weekly class moved a week on, to start on its own day off: nothing that day, and it first shows the week after', async () => {
    const {google, run, change, days, command} = await shiftWorld(['EXDATE;TZID=America/Los_Angeles:20261005T090000', 'RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261027T065959Z']);
    expect(days()).toEqual(['2026-09-28', '2026-10-12', '2026-10-19', '2026-10-26']);
    const sent = change(at('2026-10-05', '10:00', '18:00'), 'all', '2026-09-28');
    const shown = ['2026-10-12', '2026-10-19', '2026-10-26'];
    expect(days()).toEqual(shown);
    await run();
    expect(command(sent.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect(days()).toEqual(shown);
    expect(google.event(PERSONAL, 'shift')).toMatchObject({start: {dateTime: zoned('2026-10-05', '10:00')}, recurrence: ['EXDATE;TZID=America/Los_Angeles:20261005T100000', 'RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261027T065959Z']});
  });

  test.each([['one Google expands', [OFF, WEEKDAYS]], ['one drawn by its rule', [WEEKDAYS]]])('a series ended by This and following, then moved earlier: the day it was split at doesn\'t come back (%s)', async (_, lines) => {
    const {google, run, shifts, change} = await shiftWorld(lines);
    change({title: 'Shift (front desk)'}, 'following');
    await run();
    change(at('2026-10-07', '08:00', '16:00'), 'all', '2026-10-07');
    const expectShown = () => {
      expect(shifts('2026-10-07')).toMatchObject([at('2026-10-07', '08:00', '16:00')]);
      expect(shifts(SPLIT)).toMatchObject([{title: 'Shift (front desk)', ...at(SPLIT, '09:00', '17:00')}]);
    };
    expectShown();
    await run();
    expectShown();
    expect(google.event(PERSONAL, 'shift')!.recurrence).toContain(`${WEEKDAYS};UNTIL=20261008T145959Z`);
  });

  test('a new repeat rule shows its days at once, the days off still off', async () => {
    const {run, shift, change, days} = await shiftWorld();
    const id = shift('2026-10-20').id;
    change({recurrence: TUE_THU}, 'all');
    const expected = ['2026-09-29', '2026-10-06', '2026-10-08', '2026-10-13', '2026-10-15', '2026-10-20', '2026-10-22', '2026-10-27', '2026-10-29',
      '2026-11-03', '2026-11-05', '2026-11-10', '2026-11-12', '2026-11-17', '2026-11-19', '2026-11-24'];
    expect(days()).toEqual(expected);
    expect(shift('2026-10-20')).toMatchObject({id, recurrence: TUE_THU, command: {state: 'pending'}});
    await run();
    expect(days()).toEqual(expected);
    expect(shift('2026-10-20')).toMatchObject({id, command: null});
  });

  test('a rule with days it didn\'t have shows the new days at once, one row each once Google has them', async () => {
    const {run, shift, change, days} = await shiftWorld([OFF, TUE_THU]);
    change({recurrence: 'RRULE:FREQ=WEEKLY;BYDAY=TU,TH,SA'}, 'all');
    expect(shift('2026-10-10')).toMatchObject({...at('2026-10-10', '09:00', '17:00'), command: {state: 'pending', previous: null}});
    const [id, shown] = [shift('2026-10-10').id, days()];
    await run();
    expect(shift('2026-10-10')).toMatchObject({id, command: null});
    expect(days()).toEqual(shown);
  });

  test('a daily series moved a day on: each row takes its new day, and Google\'s ids don\'t cross', async () => {
    const {run, change, days, command, rows} = await shiftWorld([OFF, 'RRULE:FREQ=DAILY;UNTIL=20261021T065959Z']);
    const sent = change(at('2026-10-09', '09:00', '17:00'), 'all');
    const shown = days();
    expect(shown).not.toContain('2026-09-28');
    await run();
    expect(command(sent.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect(days()).toEqual(shown);
    expect(rows().filter(row => row.providerId.startsWith('local-'))).toEqual([]);
  });

  test('a day moved across the end of daylight saving: every occurrence keeps the clock\'s time, as Google then has it', async () => {
    const {google, run, shift, change, days} = await shiftWorld([FIRST_OFF, TUE_THU]);
    change(at('2026-11-02', '09:00', '17:00'), 'all', '2026-10-29');
    const shown = days();
    for (const date of ['2026-10-06', '2026-11-02', '2026-11-10']) expect(shift(date)).toMatchObject(at(date, '09:00', '17:00'));
    await run();
    expect(google.event(PERSONAL, 'shift')!.start!.dateTime).toBe(zoned('2026-10-02', '09:00'));
    expect(days()).toEqual(shown);
    for (const date of ['2026-10-06', '2026-11-02', '2026-11-10']) expect(shift(date)).toMatchObject({...at(date, '09:00', '17:00'), command: null});
  });

  test('a rule whose days can\'t be worked out here: every occurrence stays, pending', async () => {
    const {shift, change, days} = await shiftWorld();
    const before = days();
    change({recurrence: 'RRULE:FREQ=MONTHLY;BYDAY=2TU'}, 'all');
    expect(days()).toEqual(before);
    for (const date of ['2026-09-29', '2026-11-20']) expect(shift(date).command).toMatchObject({state: 'pending'});
  });

  test('an occurrence changed on its own keeps what it has, as Google keeps it, and is pending meanwhile', async () => {
    const {run, shift, change} = await shiftWorld();
    change({title: 'Shift (late)', ...at('2026-10-14', '11:00', '19:00')}, 'this', '2026-10-14');
    await run();
    change({title: 'Shift (front desk)', ...TEN}, 'all');
    const own = {title: 'Shift (late)', ...at('2026-10-14', '11:00', '19:00')};
    expect(shift('2026-10-14')).toMatchObject({...own, command: {state: 'pending'}});
    expect(shift('2026-10-15')).toMatchObject({title: 'Shift (front desk)', ...at('2026-10-15', '10:00', '18:00')});
    await run();
    expect(shift('2026-10-15')).toMatchObject({title: 'Shift (front desk)', command: null});
  });
});

describe('This and following', () => {
  test('a new title shows from that day on at once; the days before stay, with nothing pending', async () => {
    const {run, shift, change, days} = await shiftWorld();
    const [before, id] = [days(), shift('2026-11-20').id];
    const sent = change({title: 'Shift (front desk)'}, 'following');
    const expectShown = (command: unknown) => {
      expect(shift('2026-10-07')).toMatchObject({title: 'Shift', command: null});
      for (const date of [SPLIT, '2026-11-20']) expect(shift(date)).toMatchObject({title: 'Shift (front desk)', command});
      expect(shift('2026-11-20').id).toBe(id);
      expect(days()).toEqual(before);
    };
    expectShown(expect.objectContaining({id: sent.id, state: 'pending'}));
    await run();
    expectShown(null);
  });

  test('a new time and a new rule show from that day on, the days off still off', async () => {
    const {run, shift, change, days} = await shiftWorld();
    change({...TEN, recurrence: TUE_THU}, 'following');
    const expected = ['2026-09-28', '2026-09-29', '2026-09-30', '2026-10-02', '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-13', '2026-10-15', '2026-10-20', '2026-10-22',
      '2026-10-27', '2026-10-29', '2026-11-03', '2026-11-05', '2026-11-10', '2026-11-12', '2026-11-17', '2026-11-19', '2026-11-24'];
    expect(days()).toEqual(expected);
    expect(shift('2026-10-07')).toMatchObject({...at('2026-10-07', '09:00', '17:00'), command: null});
    expect(shift('2026-11-24')).toMatchObject({...at('2026-11-24', '10:00', '18:00'), command: {state: 'pending'}});
    const id = shift('2026-11-24').id;
    await run();
    expect(days()).toEqual(expected);
    expect(shift('2026-11-24')).toMatchObject({id, ...at('2026-11-24', '10:00', '18:00'), command: null});
  });

  const lostAnswer = {status: 503, body: {error: {code: 503, message: 'Backend Error', errors: [{reason: 'backendError'}]}}};
  const KINDS: [string, string[]][] = [['one Google expands', [OFF, WEEKDAYS]], ['one drawn by its rule', [WEEKDAYS]]];
  const CHANGES: [string, ItemChanges, string][] = [['a new title', {title: 'Shift (front desk)'}, '09:00'], ['a new time', TEN, '10:00']];
  const LOST: [string, 'PATCH' | 'POST' | null][] = [['the answers came', null], ['the split\'s answer was lost', 'PATCH'], ['the new series\' answer was lost', 'POST']];
  test.each(KINDS.flatMap(kind => CHANGES.flatMap(changed => LOST.map(lost => [kind[0], changed[0], lost[0], kind[1], changed[1], changed[2], lost[1]] as const))))('a day deleted on its own stays deleted: %s, %s, %s', async (_, _change, _lost, lines, changes, time, lost) => {
    const {w, google, run, shift, shifts, change, days, command} = await shiftWorld([...lines]);
    deleteItem(w.store, shift('2026-10-20').id, itemScopeInput.parse({scope: 'this', occurrence_start: shift('2026-10-20').occurrence_start ?? undefined}));
    await run();
    const before = days();
    expect(before).not.toContain('2026-10-20');
    if (lost) google.fault({method: lost, path: lost === 'POST' ? /\/events$/ : /\/events\/shift/, response: lostAnswer, done: true});
    const sent = change(changes, 'following');
    const end = time === '09:00' ? '17:00' : '18:00';
    const expectShown = (state: unknown) => {
      expect(days()).toEqual(before);
      expect(shifts('2026-10-20')).toEqual([]);
      for (const date of [SPLIT, '2026-10-21', '2026-11-20']) expect(shift(date)).toMatchObject({title: changes.title ?? 'Shift', ...at(date, time, end), command: state});
      expect(shift('2026-10-06')).toMatchObject(at('2026-10-06', '09:00', '17:00'));
    };
    expectShown(expect.objectContaining({id: sent.id, state: 'pending'}));
    await run();
    w.advance(30_000);
    await run();
    expect(command(sent.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expectShown(null);
    w.advance(25 * 3600_000);
    await run();
    expectShown(null);
    expect(google.events(PERSONAL).filter(event => event.recurrence && event.summary?.startsWith('Shift'))).toHaveLength(2);
  });

  test.each(KINDS)('beside a day deleted on its own, one changed on its own takes the new series\' values (%s)', async (_, lines) => {
    const {w, run, shift, shifts, change} = await shiftWorld(lines);
    deleteItem(w.store, shift('2026-10-20').id, itemScopeInput.parse({scope: 'this', occurrence_start: shift('2026-10-20').occurrence_start ?? undefined}));
    await run();
    change({title: 'Shift (late)', ...at('2026-10-14', '11:00', '19:00')}, 'this', '2026-10-14');
    await run();
    change({title: 'Shift (front desk)'}, 'following');
    const own = {title: 'Shift (front desk)', ...at('2026-10-14', '09:00', '17:00')};
    expect(shifts('2026-10-14')).toMatchObject([{...own, command: {state: 'pending'}}]);
    await run();
    expect(shifts('2026-10-14')).toMatchObject([{...own, command: null}]);
    expect(shifts('2026-10-20')).toEqual([]);
  });

  test.each(KINDS)('a day deleted on its own, then a new day for Wednesdays: the deleted Monday stays deleted (%s)', async (_, lines) => {
    const {w, run, shift, shifts, change, days} = await shiftWorld(lines);
    for (const date of ['2026-10-19', '2026-10-28']) {
      deleteItem(w.store, shift(date).id, itemScopeInput.parse({scope: 'this', occurrence_start: shift(date).occurrence_start ?? undefined}));
      await run();
    }
    change({...at('2026-10-10', '09:00', '17:00')}, 'following', '2026-10-07');
    const shown = days();
    for (const date of ['2026-10-19', '2026-10-31']) expect(shifts(date)).toEqual([]);
    for (const date of ['2026-10-20', '2026-10-24']) expect(shifts(date)).toHaveLength(1);
    await run();
    expect(days()).toEqual(shown);
  });

  test('a day deleted on its own and the change refused: Move back restores every row exactly, of a series drawn by its rule', async () => {
    const {w, run, shift, change, rows, days, refuse} = await shiftWorld([WEEKDAYS]);
    deleteItem(w.store, shift('2026-10-20').id, itemScopeInput.parse({scope: 'this', occurrence_start: shift('2026-10-20').occurrence_start ?? undefined}));
    await run();
    const [before, shown] = [rows(), days()];
    refuse();
    const sent = change(TEN, 'following');
    await run();
    expect(shift('2026-10-21').command).toMatchObject({id: sent.id, state: 'failed', can_move_back: true});
    moveBackCommand(w.store, sent.id);
    expect(rows()).toEqual(before);
    expect(days()).toEqual(shown);
  });

  test('extra days move with it', async () => {
    const {shift, change} = await shiftWorld([OFF, WEEKDAYS, 'RDATE;TZID=America/Los_Angeles:20261017T090000']);
    change(TEN, 'following');
    expect(shift('2026-10-17')).toMatchObject({...at('2026-10-17', '10:00', '18:00'), command: {state: 'pending'}});
  });

  test('with no days off left, the new series is drawn by its rule, once, pending until Google has it', async () => {
    const {run, shift, change, days, rows} = await shiftWorld([FIRST_OFF, WEEKDAYS]);
    const before = days();
    change({title: 'Shift (front desk)'}, 'following');
    expect(days()).toEqual(before);
    expect(shift('2026-11-20')).toMatchObject({title: 'Shift (front desk)', command: {state: 'pending'}});
    const key = shift('2026-11-20').key;
    await run();
    expect(days()).toEqual(before);
    expect(shift('2026-11-20')).toMatchObject({key, title: 'Shift (front desk)', command: null});
    expect(rows().filter(row => row.title === 'Shift (front desk)')).toHaveLength(1);
  });

  test('a rule whose days can\'t be worked out here: the occurrences stay, pending, and the changed one is where it was put', async () => {
    const {shift, change, days} = await shiftWorld();
    const before = days();
    change({...TEN, recurrence: 'RRULE:FREQ=MONTHLY;BYDAY=2TH'}, 'following');
    expect(days()).toEqual(before);
    expect(shift(SPLIT)).toMatchObject({...TEN, command: {state: 'pending'}});
    expect(shift('2026-11-20').command).toMatchObject({state: 'pending'});
    expect(shift('2026-10-07').command).toBeNull();
  });
});

describe('until Google settles it', () => {
  test.each<[string, ItemChanges, RecurringScope]>([
    ['a title, All events', {title: 'Shift (front desk)'}, 'all'],
    ['a time, All events', TEN, 'all'],
    ['a day, All events', at('2026-10-09', '09:00', '17:00'), 'all'],
    ['a rule, All events', {recurrence: 'RRULE:FREQ=WEEKLY;BYDAY=TU,SA'}, 'all'],
    ['a title, This and following', {title: 'Shift (front desk)'}, 'following'],
    ['a time and rule, This and following', {...TEN, recurrence: 'RRULE:FREQ=WEEKLY;BYDAY=TU,SA'}, 'following'],
  ])('%s Google refuses is failed on the occurrences, and Move back restores every row exactly', async (_, changes, scope) => {
    const {w, run, shift, change, rows, days, refuse} = await shiftWorld();
    change({title: 'Shift (late)'}, 'this', '2026-10-14');
    await run();
    const before = rows();
    refuse();
    const sent = change(changes, scope);
    const shown = days();
    await run();
    expect(shift('2026-10-20').command).toMatchObject({id: sent.id, state: 'failed', can_retry: true, can_move_back: true});
    expect(days()).toEqual(shown);
    moveBackCommand(w.store, sent.id);
    expect(rows()).toEqual(before);
  });

  test.each<RecurringScope>(['all', 'following'])('Try again after a refusal is pending on the occurrences again, then confirmed (%s)', async scope => {
    const {w, run, shift, change, days, refuse, command} = await shiftWorld();
    refuse();
    const sent = change({title: 'Shift (front desk)', recurrence: TUE_THU}, scope);
    const shown = days();
    await run();
    retryCommand(w.store, sent.id);
    expect(shift('2026-10-20').command).toMatchObject({id: sent.id, state: 'pending'});
    await run();
    expect(command(sent.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect(days()).toEqual(shown);
    expect(shift('2026-10-20')).toMatchObject({title: 'Shift (front desk)', command: null});
  });

  test('each occurrence\'s own time before is the one its failure names', async () => {
    const {run, shift, change, refuse} = await shiftWorld();
    refuse();
    change(TEN, 'all');
    await run();
    expect(shift('2026-10-20').command!.previous).toMatchObject(at('2026-10-20', '09:00', '17:00'));
  });

  test('a sync that passes meanwhile leaves the occurrences as changed', async () => {
    const {google, engine, source, run, shift, change, put, days} = await shiftWorld();
    google.fault({method: 'PATCH', path: /\/events\//, response: {status: 503, body: {error: {code: 503, message: 'Backend Error'}}}});
    change({title: 'Shift (front desk)', recurrence: TUE_THU}, 'all');
    const shown = days();
    put({description: 'Bring the keys'});
    engine.pushed(source.id);
    await run();
    expect(days()).toEqual(shown);
    expect(shift('2026-10-20')).toMatchObject({title: 'Shift (front desk)', command: {state: 'pending'}});
  });

  test('the change made but its instances not read: confirmed, and the next sync brings them', async () => {
    const {google, run, shift, shifts, change, command} = await shiftWorld();
    google.fault({method: 'GET', path: /\/events\/shift\/instances/, response: {status: 503, body: {error: {code: 503, message: 'Backend Error'}}}});
    const sent = change({title: 'Shift (front desk)'}, 'all');
    await run();
    expect(command(sent.id).state).toBe('confirmed');
    expect(shift('2026-10-20')).toMatchObject({title: 'Shift (front desk)', command: null});
    expect(shifts('2026-10-20')).toHaveLength(1);
  });

  test('one of its occurrences takes no change of its own until then; deleting it cancels the change and deletes it', async () => {
    const {w, run, shift, shifts, change, command} = await shiftWorld();
    const sent = change({title: 'Shift (front desk)'}, 'all');
    expect(() => change({title: 'Shift (late)'}, 'this', '2026-10-20')).toThrow('The last change is still waiting for its provider.');
    deleteItem(w.store, shift('2026-10-20').id, itemScopeInput.parse({scope: 'this'}));
    expect(command(sent.id).state).toBe('reverted');
    await run();
    expect(shifts('2026-10-20')).toEqual([]);
    expect(shift('2026-10-21')).toMatchObject({title: 'Shift', command: null});
  });
});

test('a series that no longer needs Google\'s expansion is drawn by its rule, its changed and deleted occurrences kept', async () => {
  const {w, engine, source, run, change, put, days, rows} = await shiftWorld();
  change({title: 'Shift (late)'}, 'this', '2026-10-14');
  deleteItem(w.store, rows().find(row => row.originalStart === zoned('2026-10-20', '09:00'))!.id, itemScopeInput.parse({scope: 'this'}));
  await run();
  put({recurrence: [WEEKDAYS]});
  engine.pushed(source.id);
  await run();
  expect(days()).toContain('2026-10-12');
  expect(days()).not.toContain('2026-10-20');
  expect(days().filter(date => date === '2026-10-14')).toHaveLength(1);
  expect(rows().filter(row => row.recurringItemId !== null).map(row => row.originalStart)).toEqual([zoned('2026-10-14', '09:00'), zoned('2026-10-20', '09:00')]);
});
