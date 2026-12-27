// Deleting one day of an event whose repeat hasn't reached Google: it waits for that to settle, as
// without its repeat that day is the whole event.
import {itemCreateInput, itemUpdateInput} from '@setpoint/shared';
import {expect, test} from 'vitest';
import {createItem, deleteItem, updateItem} from '../src/commands/items.ts';
import {calendarWorld, PERSONAL} from './calendarWorld.ts';
import {at, ZONE} from './shiftWorld.ts';

const DAY = '2026-10-15';

test.each<['this' | 'following', boolean]>([['this', false], ['following', false], ['this', true], ['following', true]])('a later day (%s) of an event whose new repeat hasn\'t reached Google (failed: %s) is refused: deleting it would take the whole event', async (scope, fails) => {
  const {w, google, run, item, day} = await calendarWorld();
  await run();
  if (fails) google.fault({method: 'PATCH', path: /\/events\//, response: {status: 400, body: {error: {code: 400, message: 'Invalid value', errors: [{reason: 'invalid', message: 'Invalid value'}]}}}});
  updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {recurrence: 'RRULE:FREQ=WEEKLY'}, scope: 'all'}));
  if (fails) await run();
  const dinner = (date: string) => day(date).find(one => one.title === 'Dinner with Sam');
  const later = dinner('2026-10-16')!;
  expect(later.command?.state).toBe(fails ? 'failed' : 'pending');
  expect(() => deleteItem(w.store, later.id, {scope, occurrence_start: later.occurrence_start})).toThrow(fails ? 'The last change failed' : 'still waiting');
  await run();
  expect([dinner('2026-10-09'), dinner('2026-10-16')]).toMatchObject([{id: later.id}, {id: later.id}]);
  expect(google.event(PERSONAL, 'dinner')).toMatchObject({status: 'confirmed'});
});

test.each<'this' | 'following'>(['this', 'following'])('a later day (%s) of a new repeating event that hasn\'t reached Google is refused, and the event stays', async scope => {
  const {w, run, calendar, day} = await calendarWorld();
  await run();
  createItem(w.store, itemCreateInput.parse({kind: 'event', calendar_id: calendar(PERSONAL).id, title: 'Shift', all_day: false, ...at('2026-10-08', '09:00', '17:00'), time_zone: ZONE, recurrence: 'RRULE:FREQ=WEEKLY'}));
  const later = day(DAY).find(one => one.title === 'Shift')!;
  expect(() => deleteItem(w.store, later.id, {scope, occurrence_start: later.occurrence_start})).toThrow('still waiting');
  await run();
  expect(day(DAY).map(one => one.title)).toContain('Shift');
});
