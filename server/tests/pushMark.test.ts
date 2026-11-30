// Whether Setpoint will send a push for an item (its mark on chips, lines and the detail): the rule
// as a table, then the items read over the seed as Settings change.
import {describe, expect, test} from 'vitest';
import {zoned} from '../src/dev/sample.ts';
import {pushOf} from '../src/domain/push.ts';
import type {PushItem, PushSettings} from '../src/domain/push.ts';
import {itemDetail, itemsInRange} from '../src/queries/items.ts';
import {setSecret} from '../src/secrets/store.ts';
import {updateSettings} from '../src/settings.ts';
import {world} from './helpers.ts';

const ZONE = 'America/Los_Angeles';
const START = zoned('2026-10-07', '14:30');
const event: PushItem = {
  id: 2, kind: 'event', title: 'Dentist', all_day: false, starts_at: START, start_date: null, due_date: null, due_at: null, done: false,
  reminders: [], place: 'Smile Dental', project: null, occurrence_start: null, leave_reminder: false, read_only: false,
};
const on: PushSettings = {reminders: true, timeToLeave: true, taskTime: '09:00', timeZone: ZONE};
const PLACE = 'Smile Dental, 1420 Elm St';

describe('whether a push will come', () => {
  test.each<[string, Partial<PushItem>, string, Partial<PushSettings>, {reminders: number[]; time_to_leave: boolean} | null]>([
    ['a reminder', {reminders: [30]}, PLACE, {}, {reminders: [30], time_to_leave: false}],
    ['Time to Leave', {leave_reminder: true}, PLACE, {}, {reminders: [], time_to_leave: true}],
    ['both', {reminders: [30], leave_reminder: true}, PLACE, {}, {reminders: [30], time_to_leave: true}],
    ['neither', {}, PLACE, {}, null],
    // The Reminders switch gates both kinds.
    ['Reminders off: nothing, Time to Leave too', {reminders: [30], leave_reminder: true}, PLACE, {reminders: false}, null],
    ['Time to Leave off, or no Home or places key', {leave_reminder: true}, PLACE, {timeToLeave: false}, null],
    ['Time to Leave off keeps the reminders', {reminders: [30], leave_reminder: true}, PLACE, {timeToLeave: false}, {reminders: [30], time_to_leave: false}],
    ['Time to Leave to a video call', {leave_reminder: true}, 'Zoom', {}, null],
    ['Time to Leave with no place', {leave_reminder: true}, '', {}, null],
    ['Time to Leave on an all-day event', {leave_reminder: true, all_day: true, starts_at: null, start_date: '2026-10-07'}, PLACE, {}, null],
    ['Time to Leave on a read-only event', {leave_reminder: true, read_only: true}, PLACE, {}, null],
    // A Google calendar's default reminders are the item's own by now (normalize.ts).
    ['an all-day event\'s reminder', {all_day: true, starts_at: null, start_date: '2026-10-07', reminders: [900]}, '', {}, {reminders: [900], time_to_leave: false}],
    ['a dated task: Settings\' task time', {kind: 'task', starts_at: null, due_date: '2026-10-08', place: null}, '', {}, {reminders: [0], time_to_leave: false}],
    ['a dated task with the task time at None', {kind: 'task', starts_at: null, due_date: '2026-10-08', place: null}, '', {taskTime: null}, null],
    ['a done task', {kind: 'task', starts_at: null, due_date: '2026-10-08', done: true, reminders: [10]}, '', {}, null],
    ['a task with no date', {kind: 'task', starts_at: null, due_date: null, reminders: [10]}, '', {}, null],
  ])('%s', (_, change, location, settings, expected) => {
    const push = pushOf({...event, ...change}, location, {...on, ...settings});
    expect(push && {reminders: push.reminders.map(reminder => reminder.minutes), time_to_leave: push.time_to_leave !== null}).toEqual(expected);
  });

  test('each reminder says when it goes, and Time to Leave counts until the start', () => {
    expect(pushOf({...event, reminders: [30], leave_reminder: true}, PLACE, on)).toEqual({reminders: [{at: zoned('2026-10-07', '14:00'), minutes: 30}], time_to_leave: {until: START}});
  });
});

describe('the items read', () => {
  const pushes = (store: ReturnType<typeof world>['store']) => new Map(itemsInRange(store, '2026-10-07', '2026-10-09').items
    .filter(item => item.kind === 'event').map(item => [item.title, item.push && {reminders: item.push.reminders.map(one => one.minutes), time_to_leave: item.push.time_to_leave !== null}]));

  test('marks the seed\'s events that will push, and not one that won\'t', () => {
    const {store} = world({seed: true});
    const read = pushes(store);
    expect(read.get('Dentist')).toEqual({reminders: [30], time_to_leave: false});
    expect(read.get('Coffee with Jo')).toBeNull();
  });

  test('Time to Leave counts once Home and the places key are set, without a route estimate', () => {
    const {store} = world({seed: true});
    setSecret(store, 'places_api_key', 'maps-key');
    updateSettings(store, {calendar: {home: {label: 'Home', address: '100 Example St', lat: 34.1016, lng: -118.3267}}});
    expect(pushes(store).get('Dentist')).toEqual({reminders: [30], time_to_leave: true});
    expect(itemDetail(store, itemsInRange(store, '2026-10-07', '2026-10-08').items.find(item => item.title === 'Dentist')!.id).push?.time_to_leave).toEqual({until: zoned('2026-10-07', '14:30')});
    updateSettings(store, {time_to_leave: {enabled: false}});
    expect(pushes(store).get('Dentist')).toEqual({reminders: [30], time_to_leave: false});
  });

  test('Settings\' Reminders off: nothing is marked', () => {
    const {store} = world({seed: true});
    updateSettings(store, {notifications: {reminders: false}});
    expect([...pushes(store).values()].every(push => push === null)).toBe(true);
  });
});
