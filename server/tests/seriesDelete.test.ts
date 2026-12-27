// Deleting part of a series: a day of one whose repeat hasn't reached Google waits for that to settle,
// as without its repeat that day is the whole event; and This and following takes every later day.
import {itemCreateInput, itemUpdateInput} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {createItem, deleteItem, updateItem} from '../src/commands/items.ts';
import {calendarWorld, PERSONAL} from './calendarWorld.ts';
import {at, KINDS, shiftWorld, ZONE} from './shiftWorld.ts';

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

describe.each(KINDS)('This and following deleted from a series, %s', (_kind, lines) => {
  test.each<[string, boolean]>([['every later day', false], ['every later day, one changed on its own too', true]])('%s is gone once Google has it, with no sync to wait for', async (_, changed) => {
    const {w, google, run, shift, days, change, command} = await shiftWorld(lines);
    if (changed) {
      change({title: 'Shift (late)', ...at('2026-10-21', '11:00', '19:00')}, 'this', '2026-10-21');
      await run();
    }
    const before = days();
    const {id, occurrence_start} = shift(DAY);
    const sent = deleteItem(w.store, id, {scope: 'following', occurrence_start});
    // Until Google confirms, they stay, as any delete's do.
    expect(days()).toEqual(before);
    await run();
    expect(command(sent.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    const left = before.filter(date => date < DAY);
    expect(days()).toEqual(left);
    expect(google.event(PERSONAL, 'shift')).toMatchObject({status: 'confirmed'});
    // Nor does a later read, or a whole one, bring one back.
    for (const wait of [15 * 60_000, 25 * 3600_000]) {
      w.advance(wait);
      await run();
      expect(days()).toEqual(left);
    }
  });
});
