// Reminders' anchors and words as tables: what an item's reminders count from, a preset's words,
// any other offset as its moment with the offset quiet beside it, the order they're shown in, and
// the 4 weeks either side.
import type {ItemOut} from '@setpoint/shared';
import {SEED_TIME_ZONE} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {customProblem, hasPassed, inOrder, pushAhead, pushLine, lineOffsets, linePassed, offsetAt, reminderAnchor, reminderLines, reminderMoment, reminderWords, relativeLine, rowReminders, withLine} from '../src/logic/reminders.ts';

const zone = SEED_TIME_ZONE;
const at = (date: string, time: string) => new Date(Date.parse(`${date}T${time}:00-07:00`)).toISOString();
const ms = (date: string, time: string) => Date.parse(at(date, time));
type When = Pick<ItemOut, 'kind' | 'all_day' | 'starts_at' | 'start_date' | 'due_date' | 'due_at'>;
const when = (fields: Partial<When>): When => ({kind: 'event', all_day: false, starts_at: null, start_date: null, due_date: null, due_at: null, ...fields});

describe('what reminders count from', () => {
  test.each<[string, Partial<When>, string | null, number | null]>([
    ['a timed event: its start', {starts_at: at('2026-10-27', '14:00')}, null, ms('2026-10-27', '14:00')],
    ['an all-day event: its midnight', {all_day: true, start_date: '2026-10-27'}, '18:00', ms('2026-10-27', '00:00')],
    ['a timed task: its due time', {kind: 'task', due_date: '2026-10-27', due_at: at('2026-10-27', '17:00')}, '09:00', ms('2026-10-27', '17:00')],
    ['a dated task: Settings\' task time', {kind: 'task', due_date: '2026-10-27'}, '18:30', ms('2026-10-27', '18:30')],
    ['a dated task at None: 9:00 AM', {kind: 'task', due_date: '2026-10-27'}, null, ms('2026-10-27', '09:00')],
    ['a task with no date: nothing', {kind: 'task'}, '09:00', null],
  ])('%s', (_, fields, taskTime, anchor) => expect(reminderAnchor(when(fields), taskTime, zone)).toBe(anchor));

  test('a moment picked is its offset, and moves with the item', () => {
    const anchor = ms('2026-10-27', '14:00');
    expect(offsetAt(anchor, ms('2026-10-25', '20:00'))).toBe(2520);
    expect(offsetAt(anchor, ms('2026-10-27', '16:00'))).toBe(-120);
    expect(reminderMoment(ms('2026-10-28', '14:00'), 2520)).toBe(ms('2026-10-26', '20:00'));
  });
});

describe('words', () => {
  const anchor = ms('2026-10-27', '14:00');
  test.each<[number, {text: string; quiet: string | null; custom: boolean}]>([
    [10, {text: '10 min before', quiet: null, custom: false}],
    [0, {text: 'At the start', quiet: null, custom: false}],
    [1440, {text: '1 day before', quiet: null, custom: false}],
    [2520, {text: 'Sun, Oct 25, 8:00 PM', quiet: '1 day 18 hrs before', custom: true}],
    [-120, {text: 'Tue, Oct 27, 4:00 PM', quiet: '2 hrs after', custom: true}],
    [90, {text: 'Tue, Oct 27, 12:30 PM', quiet: '1 hr 30 min before', custom: true}],
    [-60, {text: 'Tue, Oct 27, 3:00 PM', quiet: '1 hr after', custom: true}],
  ])('%i min', (minutes, words) => expect(reminderWords(minutes, anchor, zone)).toEqual(words));

  test('with no anchor (a task with no date), an offset reads as itself', () => {
    expect(reminderWords(-2880, null, zone)).toEqual({text: '2 days after', quiet: null, custom: true});
    expect(relativeLine(45)).toBe('45 min before');
  });

  test('the detail: the presets in one line, then each other one at its moment', () => {
    expect(reminderLines([60, 10, -120, 2520], anchor, zone)).toEqual([
      {text: '10 min, 1 hour before', quiet: null},
      {text: 'Sun, Oct 25, 8:00 PM', quiet: '1 day 18 hrs before'},
      {text: 'Tue, Oct 27, 4:00 PM', quiet: '2 hrs after'},
    ]);
    expect(reminderLines([], anchor, zone)).toEqual([]);
  });

  test('shown before-ones nearest the start first, then after-ones the same', () => {
    expect(inOrder([-120, 60, 0, -10, 2520, 10, 10])).toEqual([0, 10, 60, 2520, -10, -120]);
  });
});

describe('4 weeks either side', () => {
  test.each<[number, string | null]>([
    [40_320, null],
    [-40_320, null],
    [40_321, 'That\'s more than 4 weeks before: a reminder goes within 4 weeks either side.'],
    [-40_321, 'That\'s more than 4 weeks after: a reminder goes within 4 weeks either side.'],
  ])('%i min', (minutes, problem) => expect(customProblem(minutes)).toBe(problem));
});

describe('a moment gone by', () => {
  const anchor = Date.parse('2026-10-21T17:00:00.000Z');
  test.each<[number, number, boolean]>([
    [60, Date.parse('2026-10-21T15:59:00.000Z'), false],
    [60, Date.parse('2026-10-21T16:00:00.000Z'), false],
    [60, Date.parse('2026-10-21T16:01:00.000Z'), true],
    [-30, Date.parse('2026-10-21T17:20:00.000Z'), false],
  ])('%i min at %i', (minutes, now, passed) => expect(hasPassed(anchor, minutes, now)).toBe(passed));

  test('is refused before the 4 weeks are', () => {
    expect(customProblem(50_000, true)).toBe('That reminder\'s time has already passed.');
  });
});

describe('the line\'s reminders', () => {
  const anchor = ms('2026-10-27', '14:00');
  test('an offset is itself; a moment is its offset from the item\'s moment', () => {
    expect(lineOffsets([{minutes: 60}, {date: '2026-10-25', time: 20 * 60}, {date: '2026-10-27', time: 16 * 60}], anchor, zone)).toEqual([60, 2520, -120]);
  });
  test('a moment counts real minutes across a change of clocks, and past 4 weeks that way it goes', () => {
    // Clocks go back on Sun, Nov 1, 2026: Sat, Oct 31, 9:00 AM is 49 hours before Mon, Nov 2, 9:00 AM.
    expect(lineOffsets([{date: '2026-10-31', time: 9 * 60}], Date.parse('2026-11-02T09:00:00-08:00'), zone)).toEqual([2940]);
    // 28 days on the clock, but 40,380 minutes.
    expect(lineOffsets([{date: '2026-10-31', time: 9 * 60}], Date.parse('2026-11-28T09:00:00-08:00'), zone)).toEqual([]);
  });
  test('the same reminder twice is one; with no anchor there are none', () => {
    expect(lineOffsets([{minutes: 2520}, {date: '2026-10-25', time: 20 * 60}], anchor, zone)).toEqual([2520]);
    expect(lineOffsets([{minutes: 60}], null, zone)).toEqual([]);
  });
  test('given now, one gone by is left out, and the line says so', () => {
    // Mon, Oct 26 at 3:00 PM: a day before 2:00 PM on the 27th has gone by, an hour before hasn't.
    const now = ms('2026-10-26', '15:00');
    expect(lineOffsets([{minutes: 1440}, {minutes: 60}], anchor, zone, now)).toEqual([60]);
    expect(linePassed([{minutes: 1440}, {minutes: 60}], anchor, zone, now)).toBe(true);
    expect(linePassed([{minutes: 60}], anchor, zone, now)).toBe(false);
    expect(linePassed([{minutes: 1440}], anchor, zone, null)).toBe(false);
    expect(linePassed([{minutes: 1440}], null, zone, now)).toBe(false);
  });

  test.each<[string, number[] | null, number[], number[] | null]>([
    ['no line: what was picked', [10], [], [10]],
    ['no line and nothing picked: Settings\' default', null, [], null],
    ['a new item\'s line replaces the default', null, [60], [60]],
    ['what\'s ticked sits beside the line\'s', [10], [60], [10, 60]],
    ['an edited item\'s line adds to its own', [10, 1440], [60, 10], [10, 60, 1440]],
    ['10 at most, what\'s picked first', [1, 2, 3, 4, 5, 6, 7, 8, 9], [60, 120], [1, 2, 3, 4, 5, 6, 7, 8, 9, 60]],
  ])('%s', (_, picked, line, reminders) => expect(withLine(picked, line)).toEqual(reminders));

  test.each<[string, number[], number[] | null, number[], {reminders: number[] | null; byHand: boolean}]>([
    ['a reminder ticked beside the line\'s is picked', [10, 60], null, [60], {reminders: [10], byHand: false}],
    ['one picked taken out', [60], [10], [60], {reminders: [], byHand: false}],
    ['one the item had and the line says too stays the item\'s', [60, 1440], [60], [60], {reminders: [60, 1440], byHand: false}],
    ['one the line set taken out: the reminders are set by hand', [10], [10], [60], {reminders: [10], byHand: true}],
  ])('the row: %s', (_, list, picked, line, result) => expect(rowReminders(list, picked, line)).toEqual(result));
});

describe('what the detail\'s bell says will come', () => {
  type Pushed = Parameters<typeof pushLine>[0] & When;
  const dentist = at('2026-10-07', '14:30');
  const reminder = (start: string, minutes: number) => ({at: new Date(Date.parse(start) - minutes * 60_000).toISOString(), minutes});
  const leave = {until: dentist};
  // Before any of them goes.
  const early = ms('2026-10-07', '08:00');
  test.each<[string, Partial<Pushed>, number, string | null]>([
    ['nothing', {push: null}, early, null],
    ['a reminder', {push: {reminders: [reminder(dentist, 30)], time_to_leave: null}}, early, 'Reminder 30 min before'],
    ['a reminder and Time to Leave', {push: {reminders: [reminder(dentist, 30)], time_to_leave: leave}}, early, 'Reminder 30 min before · Time to Leave'],
    ['Time to Leave alone', {push: {reminders: [], time_to_leave: leave}}, early, 'Time to Leave'],
    ['several, at the start among them', {push: {reminders: [reminder(dentist, 10), reminder(dentist, 0)], time_to_leave: null}}, early, 'Reminders at the start, 10 min before'],
    ['a dated task: at its moment', {kind: 'task', starts_at: null, due_date: '2026-10-07', push: {reminders: [{at: at('2026-10-07', '09:00'), minutes: 0}], time_to_leave: null}}, early, 'Reminder at 9:00 AM'],
    ['an all-day event\'s, the day before: its day too', {all_day: true, starts_at: null, start_date: '2026-10-12', push: {reminders: [{at: at('2026-10-11', '09:00'), minutes: 900}], time_to_leave: null}}, early, 'Reminder Sun, Oct 11, 9:00 AM'],
    // Only what's still to come.
    ['a reminder gone: Time to Leave alone', {push: {reminders: [reminder(dentist, 30)], time_to_leave: leave}}, ms('2026-10-07', '14:10'), 'Time to Leave'],
    ['one of two reminders gone: the other', {push: {reminders: [reminder(dentist, 10), reminder(dentist, 30)], time_to_leave: null}}, ms('2026-10-07', '14:10'), 'Reminder 10 min before'],
    ['all gone: nothing', {push: {reminders: [reminder(dentist, 30)], time_to_leave: leave}}, ms('2026-10-07', '14:30'), null],
  ])('%s', (_, fields, now, line) => {
    expect(pushLine({...when({starts_at: dentist}), push: null, ...fields}, now, zone)).toBe(line);
  });
});

describe('the pushes still to come', () => {
  const start = at('2026-10-07', '14:30');
  const reminder = {at: at('2026-10-07', '14:00'), minutes: 30};
  const minute = 60_000;
  test.each<[string, Parameters<typeof pushAhead>[0], number, ReturnType<typeof pushAhead>]>([
    ['none', null, ms('2026-10-07', '08:00'), null],
    ['a reminder just before its moment', {reminders: [reminder], time_to_leave: null}, ms('2026-10-07', '14:00') - minute, {reminders: [reminder], time_to_leave: null}],
    ['a reminder at its moment: gone', {reminders: [reminder], time_to_leave: null}, ms('2026-10-07', '14:00'), null],
    ['a reminder just after its moment', {reminders: [reminder], time_to_leave: null}, ms('2026-10-07', '14:00') + minute, null],
    ['Time to Leave just before the start', {reminders: [], time_to_leave: {until: start}}, ms('2026-10-07', '14:30') - minute, {reminders: [], time_to_leave: {until: start}}],
    ['Time to Leave just after the start', {reminders: [], time_to_leave: {until: start}}, ms('2026-10-07', '14:30') + minute, null],
    ['the reminder gone, Time to Leave to come', {reminders: [reminder], time_to_leave: {until: start}}, ms('2026-10-07', '14:10'), {reminders: [], time_to_leave: {until: start}}],
  ])('%s', (_, push, now, ahead) => expect(pushAhead(push, now)).toEqual(ahead));
});
