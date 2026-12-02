// Ask again's times, as a table: Tomorrow, In 3 days and Next week from today, each at the hour the
// check-in last ran (its due time, in the user's zone), across a change of clocks too; and where Pick
// a time starts; and what Pick a time can be set to: only moments still to come.
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {askAgainOptions, askAgainPickStart, pickFirstDay, pickTime, pickTimes, readPickDay, readPickTimeOn} from '../src/logic/askAgain.ts';
import {instantAt} from '../src/logic/format.ts';

const zone = SEED_TIME_ZONE;
const zoned = (date: string, time: string) => instantAt(date, Number(time.slice(0, 2)) * 60 + Number(time.slice(3)), zone);
// The seed's clock: 9:12 AM Pacific on Wed, Oct 7 (UTC−7).
const now = Date.parse(SEED_NOW);

describe('the choices: from today, at the hour it ran', () => {
  test.each([
    ['ran this morning at 9:00', zoned('2026-10-07', '09:00'), now, [
      ['Tomorrow', 'Thu, Oct 8, 9:00 AM', zoned('2026-10-08', '09:00')],
      ['In 3 days', 'Sat, Oct 10, 9:00 AM', zoned('2026-10-10', '09:00')],
      ['Next week', 'Wed, Oct 14, 9:00 AM', zoned('2026-10-14', '09:00')],
    ]],
    ['ran days ago, at 4:30 PM: counted from today, not from then', zoned('2026-10-02', '16:30'), now, [
      ['Tomorrow', 'Thu, Oct 8, 4:30 PM', zoned('2026-10-08', '16:30')],
      ['In 3 days', 'Sat, Oct 10, 4:30 PM', zoned('2026-10-10', '16:30')],
      ['Next week', 'Wed, Oct 14, 4:30 PM', zoned('2026-10-14', '16:30')],
    ]],
    // The clocks go back on Nov 1: the same 9:00 AM, an hour later in UTC.
    ['across the change of clocks', zoned('2026-10-30', '09:00'), Date.parse(zoned('2026-10-30', '10:00')), [
      ['Tomorrow', 'Sat, Oct 31, 9:00 AM', '2026-10-31T16:00:00.000Z'],
      ['In 3 days', 'Mon, Nov 2, 9:00 AM', '2026-11-02T17:00:00.000Z'],
      ['Next week', 'Fri, Nov 6, 9:00 AM', '2026-11-06T17:00:00.000Z'],
    ]],
  ] as const)('%s', (_, dueAt, at, expected) => {
    expect(askAgainOptions(dueAt, at, zone).map(option => [option.label, option.when, option.at])).toEqual(expected);
  });

  test('Pick a time starts at Tomorrow\'s moment', () => {
    expect(askAgainPickStart(zoned('2026-10-02', '16:30'), now, zone)).toBe(zoned('2026-10-08', '16:30'));
  });
});

describe('Pick a time offers only moments still to come', () => {
  const at = (date: string, time: string) => Date.parse(zoned(date, time));
  test.each([
    ['this morning: today', at('2026-10-07', '09:12'), '2026-10-07'],
    ['11:40 PM: today, 11:45 PM still to come', at('2026-10-07', '23:40'), '2026-10-07'],
    ['11:50 PM: none left today, so tomorrow', at('2026-10-07', '23:50'), '2026-10-08'],
  ])('its first day %s', (_, now, day) => expect(pickFirstDay(now, zone)).toBe(day));

  test.each([
    ['today, from the next quarter hour', '2026-10-07', '9:15 AM', 59],
    ['on the quarter hour: the next one', '2026-10-07', '9:30 AM', 58],
    ['tomorrow: the whole day', '2026-10-08', '12:00 AM', 96],
  ])('%s', (_, date, first, count) => {
    const now = date === '2026-10-07' && first === '9:30 AM' ? at('2026-10-07', '09:15') : at('2026-10-07', '09:12');
    const times = pickTimes(date, now, zone);
    expect([times[0]!.label, times.length]).toEqual([first, count]);
  });

  test.each([
    ['a time to come stays', '2026-10-07', 10 * 60, 10 * 60],
    ['one gone by moves to the day\'s first', '2026-10-07', 8 * 60 + 30, 9 * 60 + 15],
    ['another day keeps it', '2026-10-08', 8 * 60 + 30, 8 * 60 + 30],
  ])('a time on its day: %s', (_, date, minutes, kept) => {
    expect(pickTime(date, minutes, now, zone)).toBe(kept);
  });

  test.each([
    ['a time to come', '2026-10-07', '3pm', 15 * 60],
    ['a minute ahead, off the list', '2026-10-07', '9:13 am', 9 * 60 + 13],
    ['now: refused', '2026-10-07', '9:12 am', null],
    ['gone by: refused', '2026-10-07', '8am', null],
    ['gone by today, but tomorrow', '2026-10-08', '8am', 8 * 60],
    ['not a time', '2026-10-08', 'soon', null],
  ])('typed: %s', (_, date, text, minutes) => {
    expect(readPickTimeOn(date, text, 9 * 60, now, zone)).toBe(minutes);
  });

  test.each([
    ['today', 'Oct 7', '2026-10-07'],
    ['a day to come', 'Oct 9', '2026-10-09'],
    ['a day gone by, read ahead to next year', 'Oct 6', '2027-10-06'],
    ['a day gone by, its year given: refused', 'Oct 6, 2026', null],
  ])('a typed day: %s', (_, text, day) => expect(readPickDay(text, now, zone)).toBe(day));
});
