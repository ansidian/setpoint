// When a check-in Alfred sets up runs (domain/checkInTime.ts), as a table: the day he gives at the
// time the user named, or 9:00 AM, in their zone across a daylight-saving change; a moment already
// past refused in words he can say back; the one-year limit; and a day or time that doesn't parse.
import {describe, expect, test} from 'vitest';
import {checkInDue, toolWhen} from '../src/domain/checkInTime.ts';

// Wed Oct 7 2026, 9:12 AM in Los Angeles.
const NOW = '2026-10-07T16:12:00.000Z';
const ZONE = 'America/Los_Angeles';

describe('the moment a check-in runs', () => {
  test.each([
    ['"by Friday": Friday at 9:00 AM', '2026-10-09', undefined, '2026-10-09T16:00:00.000Z'],
    ['a blank time is none', '2026-10-09', '  ', '2026-10-09T16:00:00.000Z'],
    ['a time given', '2026-10-08', '16:00', '2026-10-08T23:00:00.000Z'],
    ['later today', '2026-10-07', '17:30', '2026-10-08T00:30:00.000Z'],
    ['before the clocks go back: PDT', '2026-10-30', undefined, '2026-10-30T16:00:00.000Z'],
    ['after they go back on Nov 1: PST', '2026-11-02', undefined, '2026-11-02T17:00:00.000Z'],
    ['a year and a day ahead, the last day allowed', '2027-10-08', undefined, '2027-10-08T16:00:00.000Z'],
  ])('%s', (_, date, time, due) => {
    expect(checkInDue(date, time, ZONE, NOW)).toEqual({due_at: due});
  });

  test.each([
    ['earlier today', '2026-10-07', '08:00', '2026-10-07 08:00 has already passed: it\'s Wed 2026-10-07 09:12 now. Tell the user, and ask when to check instead.'],
    ['today at 9:00 AM, minutes ago', '2026-10-07', undefined, 'Wed 2026-10-07 09:00 has already passed: it\'s Wed 2026-10-07 09:12 now. Tell the user, and ask when to check instead.'],
    ['yesterday', '2026-10-06', '18:00', 'Tue 2026-10-06 18:00 has already passed: it\'s Wed 2026-10-07 09:12 now. Tell the user, and ask when to check instead.'],
    ['this very minute', '2026-10-07', '09:12', 'Wed 2026-10-07 09:12 has already passed: it\'s Wed 2026-10-07 09:12 now. Tell the user, and ask when to check instead.'],
    ['more than a year away', '2027-10-09', undefined, 'That is more than a year away. Ask the user for a nearer day.'],
    ['a day that isn\'t one', '2026-02-30', undefined, 'date must be a day, YYYY-MM-DD.'],
    ['a weekday\'s name', 'Friday', undefined, 'date must be a day, YYYY-MM-DD.'],
    ['no day', undefined, '09:00', 'date must be a day, YYYY-MM-DD.'],
    ['a 12-hour time', '2026-10-09', '4pm', 'time must be a 24-hour HH:MM, or left out for 9:00 AM.'],
    ['an hour past 23', '2026-10-09', '24:00', 'time must be a 24-hour HH:MM, or left out for 9:00 AM.'],
  ])('refused: %s', (_, date, time, words) => {
    const refused = checkInDue(date, time, ZONE, NOW);
    expect(refused).toEqual({refused: expect.stringContaining(words)});
  });

  test('the tool says a moment as its weekday, day and 24-hour time in the zone', () => {
    expect(toolWhen('2026-11-02T17:00:00.000Z', ZONE)).toBe('Mon 2026-11-02 09:00');
  });
});
