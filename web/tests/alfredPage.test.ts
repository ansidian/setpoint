// Alfred's page's words and small rules (logic/alfredPage.ts), as
// tables: a run's moment, an Earlier row's day and how it closed, what the editor may save, and how
// long chats are kept.
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {checkInProblem, closedLine, keptLine, pastDay, pastWhen} from '../src/logic/alfredPage.ts';
import {instantAt} from '../src/logic/format.ts';

/** A wall-clock time in the seed's zone as an instant. */
const zoned = (date: string, time: string) => instantAt(date, Number(time.slice(0, 2)) * 60 + Number(time.slice(3)), SEED_TIME_ZONE);

const NOW = Date.parse(SEED_NOW);

describe('when a check-in ran', () => {
  test.each([
    ['today: the time', zoned('2026-10-07', '09:00'), '9:00 AM', 'Today'],
    ['yesterday', zoned('2026-10-06', '18:00'), 'Yesterday 6:00 PM', 'Yesterday'],
    ['this week: the weekday', zoned('2026-10-03', '09:00'), 'Sat 9:00 AM', 'Sat'],
    ['earlier: the date', zoned('2026-09-21', '08:30'), 'Sep 21, 8:30 AM', 'Sep 21'],
    ['another year: with it', zoned('2025-12-30', '08:30'), 'Dec 30, 2025, 8:30 AM', 'Dec 30, 2025'],
  ])('%s', (_, at, when, day) => {
    expect(pastWhen(at, NOW, SEED_TIME_ZONE)).toBe(when);
    expect(pastDay(at, NOW, SEED_TIME_ZONE)).toBe(day);
  });
});

describe('how an Earlier check-in closed', () => {
  test.each([
    ['closed quietly, with its finding', {closed_as: 'quiet', closed_at: zoned('2026-10-06', '18:00'), finding: 'Nothing new from Sam.'}, 'Closed quietly · Nothing new from Sam.'],
    ['closed quietly, no finding', {closed_as: 'quiet', closed_at: zoned('2026-10-06', '18:00'), finding: null}, 'Closed quietly'],
    ['Done, earlier in the week', {closed_as: 'done', closed_at: zoned('2026-10-03', '11:45'), finding: 'Your bill is ready.'}, 'Done Sat'],
    ['read today', {closed_as: 'read', closed_at: zoned('2026-10-07', '09:05'), finding: null}, 'Read today'],
    ['Done yesterday', {closed_as: 'done', closed_at: zoned('2026-10-06', '09:05'), finding: null}, 'Done yesterday'],
  ] as const)('%s', (_, checkIn, line) => {
    expect(closedLine(checkIn, NOW, SEED_TIME_ZONE)).toBe(line);
  });
});

describe('the check-in editor\'s Save', () => {
  test.each([
    ['what and a time to come', 'Has Parkside replied?', zoned('2026-10-12', '09:00'), null],
    ['nothing to check', '  ', zoned('2026-10-12', '09:00'), 'Say what Alfred will check'],
    ['too long', 'x'.repeat(501), zoned('2026-10-12', '09:00'), 'At most 500 characters'],
    ['a time already past', 'Has Parkside replied?', zoned('2026-10-07', '09:00'), 'Pick a time still to come'],
    ['now itself', 'Has Parkside replied?', SEED_NOW, 'Pick a time still to come'],
  ])('%s', (_, what, dueAt, problem) => {
    expect(checkInProblem(what, dueAt, NOW)).toBe(problem);
  });
});

test.each([
  [1, 'Chats are kept until you delete them, and archived after a day untouched'],
  [7, 'Chats are kept until you delete them, and archived after 7 days untouched'],
  [30, 'Chats are kept until you delete them, and archived after 30 days untouched'],
  [null, 'Chats are kept until you delete them'],
])('the new chat pane\'s foot, archiving after %s', (days, line) => {
  expect(keptLine(days)).toBe(line);
});
