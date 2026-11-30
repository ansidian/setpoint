// What makes no sense in an item as a change would leave it, as a table: each case, and the words
// it's refused in (null lets it through).
import {describe, expect, test} from 'vitest';
import {zoned} from '../src/dev/sample.ts';
import {itemProblem} from '../src/domain/itemChecks.ts';
import type {ItemAsChanged, ItemChange} from '../src/domain/itemChecks.ts';

const ZONE = 'America/Los_Angeles';
// The seed's clock: Wed, Oct 7, 9:12 AM.
const NOW = zoned('2026-10-07', '09:12');
const dentist: ItemAsChanged = {
  kind: 'event', all_day: false, starts_at: zoned('2026-10-07', '14:30'), start_date: null, due_date: null, due_at: null,
  reminders: [30], place: 'Smile Dental', address: '1420 Elm St', recurrence: null, repeats: false,
};
const rent: ItemAsChanged = {...dentist, kind: 'task', starts_at: null, due_date: '2026-10-07', reminders: [], place: null, address: null};
const none: ItemChange = {added: [], leaveOn: false, dueChanged: false};

describe('what an item change is refused for', () => {
  test.each<[string, Partial<ItemAsChanged>, Partial<ItemChange>, string | null]>([
    ['a reminder still to come', {}, {added: [60]}, null],
    ['a reminder at this very minute', {}, {added: [318]}, null],
    ['a reminder already passed today, by its time', {}, {added: [360]}, 'The reminder at 8:30 AM has already passed.'],
    ['a reminder already passed on another day, by its day and time', {starts_at: zoned('2026-10-05', '14:30')}, {added: [10]}, 'The reminder at Mon, Oct 5, 2:20 PM has already passed.'],
    ['the earliest of several passed', {}, {added: [60, 400, 360]}, 'The reminder at 7:50 AM has already passed.'],
    ['a past event\'s reminders it already had are not judged', {starts_at: zoned('2026-10-05', '14:30'), reminders: [30]}, none, null],
    ['a repeating series: later occurrences still remind', {starts_at: zoned('2026-08-31', '07:00'), repeats: true}, {added: [10]}, null],
    ['an all-day event counts from its midnight', {all_day: true, starts_at: null, start_date: '2026-10-07'}, {added: [60]}, 'The reminder at Tue, Oct 6, 11:00 PM has already passed.'],
    ['a dated task counts from Settings\' time', {...rent}, {added: [60]}, 'The reminder at 8:00 AM has already passed.'],
    ['a timed task counts from its time', {...rent, due_at: zoned('2026-10-07', '19:00')}, {added: [60]}, null],
    ['a repeating task is not judged', {...rent, repeats: true}, {added: [60]}, null],
    ['a reminder on a task with no date', {...rent, due_date: null}, {added: [0]}, 'A reminder needs a due date.'],
    ['a task with no date and no reminders', {...rent, due_date: null}, none, null],
    ['a task\'s time on its due date', {...rent, due_at: zoned('2026-10-07', '23:30')}, none, null],
    ['a task\'s time on another day, in the owner\'s zone', {...rent, due_at: '2026-10-08T07:30:00.000Z'}, {dueChanged: true}, 'A task\'s time is on its due date.'],
    ['a task\'s time on another day as Todoist has it, left alone by the change', {...rent, due_at: '2026-10-08T07:30:00.000Z'}, none, null],
    ['a rule on a task', {...rent, recurrence: 'RRULE:FREQ=DAILY'}, none, 'A task repeats by its Todoist repeat, not a rule.'],
    ['Time to Leave on a timed event with a place', {}, {leaveOn: true}, null],
    ['Time to Leave on a task', {...rent}, {leaveOn: true}, 'A task has no Time to Leave.'],
    ['Time to Leave on an all-day event', {all_day: true, starts_at: null, start_date: '2026-10-08'}, {leaveOn: true}, 'Time to Leave needs a start time and a place.'],
    ['Time to Leave on an event with only an address', {place: null}, {leaveOn: true}, null],
    ['Time to Leave on an event with no place', {place: null, address: null}, {leaveOn: true}, 'Time to Leave needs a start time and a place.'],
    ['Time to Leave on an event with a blank place', {place: '  ', address: ' '}, {leaveOn: true}, 'Time to Leave needs a start time and a place.'],
    ['Time to Leave kept on as the place comes off', {place: null}, none, null],
  ])('%s', (_, item, change, problem) => {
    expect(itemProblem({...dentist, ...item}, {...none, ...change}, {now: NOW, taskTime: '09:00', timeZone: ZONE})).toBe(problem);
  });

  test('a dated task with Settings\' task time at None counts from 9:00 AM', () => {
    expect(itemProblem(rent, {...none, added: [30]}, {now: NOW, taskTime: null, timeZone: ZONE})).toBe('The reminder at 8:30 AM has already passed.');
  });
});
