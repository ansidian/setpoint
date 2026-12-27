// Where moving a whole series takes its days off, and the end This and following gave it.
import {describe, expect, test} from 'vitest';
import {seriesMove, untilMoved} from '../src/domain/seriesMove.ts';
import {zoned} from '../src/dev/sample.ts';

const zone = 'America/Los_Angeles';
const series = (rule: string, date: string, time = '09:00') => ({rule: `RRULE:FREQ=${rule}`, startsAt: zoned(date, time), zone});
const WEEKDAYS = 'WEEKLY;BYDAY=MO,TU,WE,TH,FR';

describe('a day off after a change of day', () => {
  test.each([
    ['the same day, another time', series(WEEKDAYS, '2026-09-28'), series(WEEKDAYS, '2026-09-28', '10:00'), '2026-10-12', 0],
    ['a weekly day moved: with it', series('WEEKLY;BYDAY=TU', '2026-09-29'), series('WEEKLY;BYDAY=WE', '2026-09-30'), '2026-10-13', 1],
    ['a weekly rule that names no day: with it', series('WEEKLY', '2026-09-29'), series('WEEKLY', '2026-09-28'), '2026-10-13', -1],
    ['a monthly day moved: with it', series('MONTHLY', '2026-09-15'), series('MONTHLY', '2026-09-17'), '2026-11-15', 2],
    ['the moved day of several: with it', series('WEEKLY;BYDAY=MO,WE,FR', '2026-09-28'), series('WEEKLY;BYDAY=MO,TH,FR', '2026-09-29'), '2026-10-14', 1],
    ['another day of several: stays', series('WEEKLY;BYDAY=MO,WE,FR', '2026-09-28'), series('WEEKLY;BYDAY=MO,TH,FR', '2026-09-29'), '2026-10-12', 0],
    ['the moved day, onto a day the series has: that day keeps its own event', series(WEEKDAYS, '2026-09-28'), series('WEEKLY;BYDAY=MO,TU,TH,FR', '2026-09-29'), '2026-10-14', 0],
    ['every other day, a day on: with it', series('DAILY;INTERVAL=2', '2026-10-01'), series('DAILY;INTERVAL=2', '2026-10-02'), '2026-10-05', 1],
    ['every day, a day on: stays', series('DAILY', '2026-10-01'), series('DAILY', '2026-10-02'), '2026-10-05', 0],
    ['a weekly day, a week on: stays', series('WEEKLY;BYDAY=TU', '2026-09-29'), series('WEEKLY;BYDAY=TU', '2026-10-06'), '2026-10-13', 0],
    ['a weekly day, moved to start on its own day off: stays', series('WEEKLY;BYDAY=TU', '2026-10-06'), series('WEEKLY;BYDAY=TU', '2026-10-13'), '2026-10-13', 0],
    ['a rule that names its days itself: stays', series('MONTHLY;BYDAY=2TU', '2026-10-13'), series('MONTHLY;BYDAY=2TU', '2026-10-14'), '2026-11-10', 0],
  ])('%s', (_, before, after, date, days) => expect(seriesMove(before, after).daysOff(date)).toBe(days));
});

describe('an UNTIL after a move', () => {
  const [before, earlier, later] = ['09:00', '08:00', '10:00'].map(time => series(WEEKDAYS, '2026-09-28', time)) as [ReturnType<typeof series>, ReturnType<typeof series>, ReturnType<typeof series>];
  const until = (rule: string, end: string) => `RRULE:FREQ=${rule};UNTIL=${end}`;
  test.each([
    ['a second before a split, moved earlier', before, earlier, until(WEEKDAYS, '20261008T155959Z'), until(WEEKDAYS, '20261008T145959Z')],
    ['a second before a split, moved later', before, later, until(WEEKDAYS, '20261008T155959Z'), until(WEEKDAYS, '20261008T155959Z')],
    ['on the last occurrence, moved later', before, later, until(WEEKDAYS, '20261008T160000Z'), until(WEEKDAYS, '20261008T170000Z')],
    ['the end of a day', before, earlier, until(WEEKDAYS, '20261009T065959Z'), until(WEEKDAYS, '20261009T065959Z')],
    ['a date alone', before, earlier, until(WEEKDAYS, '20261008'), until(WEEKDAYS, '20261008')],
    ['a second before a split, moved to the day before', series('WEEKLY;BYDAY=TU', '2026-09-29'), series('WEEKLY;BYDAY=MO', '2026-09-28'), until('WEEKLY;BYDAY=TU', '20261013T155959Z'), until('WEEKLY;BYDAY=TU', '20261012T155959Z')],
    ['a second before a split, moved past a day it still has', series('WEEKLY;BYDAY=MO,WE,FR', '2026-09-28'), series('WEEKLY;BYDAY=MO,TU,WE', '2026-09-25'), until('WEEKLY;BYDAY=MO,WE,FR', '20261009T155959Z'), until('WEEKLY;BYDAY=MO,WE,FR', '20261009T155959Z')],
  ])('%s', (_, from, to, rule, moved) => expect(untilMoved(rule, {...from, rule}, to)).toBe(moved));
});
