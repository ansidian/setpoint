// A check-in asked for "only if it's not done" (domain/checkInCondition.ts), as tables: which tasks
// set_check_in may name, and when they count as done. A repeating task's dates follow the fake's
// trial: due Wed Oct 7, weekly, the check-in set Mon Oct 5.
import {describe, expect, test} from 'vitest';
import type {ConditionItem, ConditionState} from '../src/domain/checkInCondition.ts';
import {conditionMet, conditionTaskDone, nameCondition} from '../src/domain/checkInCondition.ts';

const SET = '2026-10-05T17:00:00.000Z';
const BEFORE = '2026-10-01T17:00:00.000Z';
const AFTER = '2026-10-09T17:00:00.000Z';
// Asked again on Oct 12, after a run on Oct 9: it still compares against when it was set.
const ASKED_AGAIN = '2026-10-12T17:00:00.000Z';

const task = (id: number, title: string, more: Partial<ConditionItem> = {}): ConditionItem => ({
  id, kind: 'task', title, doneAt: null, recurringItemId: null, dueRecurring: false, dueDate: '2026-10-08', ...more,
});
const ITEMS = new Map<string, ConditionItem>([
  ['1', task(1, 'Car Wash')],
  ['2', task(2, 'Water the plants', {dueRecurring: true, dueDate: '2026-10-07'})],
  ['3', task(3, 'Learn piano', {dueDate: null})],
  ['4', task(4, 'File the 1040', {doneAt: BEFORE})],
  ['5', task(5, 'Water the plants', {recurringItemId: 2, doneAt: BEFORE, dueDate: '2026-09-30'})],
  ['6', {...task(6, 'Dentist'), kind: 'event'}],
  ['7@2026-10-08T17:00:00.000Z', {...task(7, 'Standup'), kind: 'event'}],
]);
const find = (key: string) => ITEMS.get(key) ?? null;

describe('naming the condition\'s tasks', () => {
  test.each([
    ['left out: an ordinary check-in', undefined, {tasks: []}],
    ['null: an ordinary check-in', null, {tasks: []}],
    ['a one-off task', ['1'], {tasks: [{item_id: 1, title: 'Car Wash', day: null}]}],
    ['a repeating task: its open occurrence, by the day it\'s due now', ['2'], {tasks: [{item_id: 2, title: 'Water the plants', day: '2026-10-07'}]}],
    ['a task with no date', ['3'], {tasks: [{item_id: 3, title: 'Learn piano', day: null}]}],
    ['several tasks, a key given twice kept once', ['1', '2', '1'], {tasks: [{item_id: 1, title: 'Car Wash', day: null}, {item_id: 2, title: 'Water the plants', day: '2026-10-07'}]}],
  ])('%s', (_, given, named) => {
    expect(nameCondition(given, find)).toEqual(named);
  });

  test.each([
    ['no key at all', [], 'names no task'],
    ['only blanks', ['  '], 'names no task'],
    ['not a list', '1', 'names no task'],
    ['a key that isn\'t an item', ['999'], '999 isn\'t a task\'s key'],
    ['an event', ['6'], 'Dentist is an event'],
    ['an occurrence of a recurring event', ['7@2026-10-08T17:00:00.000Z'], 'Standup is an event'],
    ['a task already done', ['4'], 'File the 1040 is already done'],
    ['a repeating task\'s done occurrence row', ['5'], 'is a done occurrence of a repeating task'],
    ['one good key beside a refused one', ['1', '4'], 'File the 1040 is already done'],
  ])('refused: %s', (_, given, words) => {
    const out = nameCondition(given, find);
    expect(out).toEqual({refused: expect.stringContaining(words)});
  });
});

const oneOff = (doneAt: string | null): ConditionState => ({task: {doneAt}, occurrencesDoneAt: []});
const repeating = (...occurrencesDoneAt: string[]): ConditionState => ({task: {doneAt: null}, occurrencesDoneAt});

describe('whether a named task is done', () => {
  test.each([
    ['one-off, open', oneOff(null), SET, false],
    ['one-off, ticked', oneOff(AFTER), SET, true],
    ['one-off, ticked then reopened', oneOff(null), SET, false],
    ['deleted: not done, so the check-in runs and says it\'s gone', {task: null, occurrencesDoneAt: []}, SET, false],
    ['repeating, nothing completed', repeating(), SET, false],
    ['repeating, completed before the check-in was set (last week\'s)', repeating(BEFORE), SET, false],
    ['repeating, completed on its day after it was set', repeating('2026-10-07T18:00:00.000Z'), SET, true],
    ['repeating, postponed to Fri and completed there', repeating(AFTER), SET, true],
    ['repeating, pulled earlier to Tue and completed there', repeating('2026-10-06T18:00:00.000Z'), SET, true],
    ['repeating, left overdue and completed two days late', repeating('2026-10-09T20:00:00.000Z'), SET, true],
    ['repeating, completed then unticked (the done row gone)', repeating(BEFORE), SET, false],
    ['repeating, completed in the same second it was set', repeating(SET), SET, false],
    ['asked again: ticked between its run and the Ask again still counts', repeating(AFTER), SET, true],
    ['asked again: ticked after the Ask again', repeating('2026-10-13T17:00:00.000Z'), SET, true],
    ['asked again: never ticked', repeating(BEFORE), SET, false],
  ])('%s', (_, state, setAt, done) => {
    expect(conditionTaskDone(state, setAt)).toBe(done);
  });

  test('asked again, it doesn\'t measure from the new time: that would follow the task to its next day', () => {
    expect(conditionTaskDone(repeating(AFTER), SET)).toBe(true);
    expect(conditionTaskDone(repeating(AFTER), ASKED_AGAIN)).toBe(false);
  });
});

describe('whether the condition holds the check-in', () => {
  test.each([
    ['no tasks named: never', [], false],
    ['its one task done', [oneOff(AFTER)], true],
    ['its one task open', [oneOff(null)], false],
    ['every task done', [oneOff(AFTER), repeating(AFTER)], true],
    ['one of two still open', [oneOff(AFTER), repeating()], false],
    ['one of two deleted', [oneOff(AFTER), {task: null, occurrencesDoneAt: []}], false],
  ])('%s', (_, states, held) => {
    expect(conditionMet(states, SET)).toBe(held);
  });
});
