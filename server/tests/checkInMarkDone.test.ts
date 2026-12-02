// Mark done on a check-in's finding (domain/checkInMarkDone.ts), as a table: when a check-in rests on
// one open task, and what it completes. A repeating task's dates follow the condition's table: due
// Wed Oct 7, weekly, the check-in set Mon Oct 5.
import {expect, test} from 'vitest';
import type {MarkDoneItem} from '../src/domain/checkInMarkDone.ts';
import {markDoneTask} from '../src/domain/checkInMarkDone.ts';

const SET = '2026-10-05T17:00:00.000Z';
const BEFORE = '2026-10-01T17:00:00.000Z';
const AFTER = '2026-10-09T17:00:00.000Z';

const task = (id: number, title: string, more: Partial<MarkDoneItem> = {}): MarkDoneItem => ({
  id, kind: 'task', title, cancelled: false, doneAt: null, recurringItemId: null, dueRecurring: false, dueDate: '2026-10-08', ...more,
});
const ITEMS = new Map<number, MarkDoneItem>([
  [1, task(1, 'Car Wash')],
  [2, task(2, 'Water the plants', {dueRecurring: true, dueDate: '2026-10-07'})],
  [3, task(3, 'Learn piano', {dueDate: null})],
  [4, task(4, 'File the 1040', {doneAt: BEFORE})],
  // Water the plants' done occurrence from last week, before the check-in was set.
  [5, task(5, 'Water the plants', {recurringItemId: 2, doneAt: BEFORE, dueDate: '2026-09-30'})],
  [6, {...task(6, 'Dentist'), kind: 'event'}],
  [7, task(7, 'Pay rent', {cancelled: true})],
  [8, task(8, 'Pay rent')],
]);
const find = (id: number) => ITEMS.get(id) ?? null;

const CAR_WASH = {item_id: 1, title: 'Car Wash', occurrence_date: null};
const PLANTS = {item_id: 2, title: 'Water the plants', occurrence_date: '2026-10-07'};

test.each([
  ['one open one-off task', 0, [1], [], CAR_WASH],
  ['a repeating task: its occurrence due now', 0, [2], [BEFORE], PLANTS],
  ['a repeating task with its own done occurrence from before as context: still one task', 0, [2, 5], [BEFORE], PLANTS],
  ['only the done occurrence given: the task it belongs to', 0, [5], [BEFORE], PLANTS],
  ['a task with no date', 0, [3], [], {item_id: 3, title: 'Learn piano', occurrence_date: null}],
  ['the same task given twice', 0, [1, 1], [], CAR_WASH],
  ['a repeating task with an occurrence completed since it was set: done', 0, [2], [AFTER], null],
  ['a one-off task already ticked', 0, [4], [], null],
  ['a task since deleted', 0, [99], [], null],
  ['a task cancelled in Todoist', 0, [7], [], null],
  ['two tasks', 0, [1, 8], [], null],
  ['one open task and a done one', 0, [1, 4], [], null],
  ['a task and an event', 0, [1, 6], [], null],
  ['an event alone', 0, [6], [], null],
  ['a task and an email', 1, [1], [], null],
  ['emails alone', 2, [], [], null],
  ['nothing', 0, [], [], null],
])('%s', (_, sourceCount, itemIds, occurrences, expected) => {
  expect(markDoneTask({sourceCount, itemIds, createdAt: SET}, find, id => (id === 2 ? occurrences : []))).toEqual(expected);
});
