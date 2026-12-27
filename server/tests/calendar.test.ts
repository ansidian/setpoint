// The calendar's read queries and item changes over the seed: ranges with recurring events
// expanded, recurring scope, failures in place and Move back.
import {eq} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {confirmCommand, failCommand, moveBackCommand} from '../src/commands/index.ts';
import {completeItem, createItem, deleteItem, updateItem} from '../src/commands/items.ts';
import * as t from '../src/db/schema.ts';
import {zoned} from '../src/dev/sample.ts';
import {parse} from '../src/errors.ts';
import {calendarList, itemsInRange, weatherDays} from '../src/queries/items.ts';
import {itemCreateInput, itemScopeInput, itemUpdateInput} from '@setpoint/shared';
import {liveEvents, world} from './helpers.ts';
import type {World} from './helpers.ts';

const pacific = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-US', {timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}).format(new Date(iso)) : null);
const itemId = (w: World, title: string) => w.store.db.select().from(t.items).where(eq(t.items.title, title)).get()!.id;
const day = (w: World, date: string) => itemsInRange(w.store, date, new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)).items;
const titles = (w: World, date: string) => day(w, date).map(item => `${item.kind === 'task' ? (item.done ? '● ' : '○ ') : ''}${item.title}${item.starts_at ? ` ${pacific(item.starts_at)!.split(', ').at(-1)}` : ''}`);

describe('items in a range', () => {
  test('Wed, Oct 7: the tasks, Gym, Dentist', () => {
    const w = world({seed: true});
    expect(titles(w, '2026-10-07')).toEqual(['○ CS 101 lab report', '○ Pay rent', 'Gym 7:00 AM', 'Dentist 2:30 PM']);
  });

  test('Fri, Oct 9: Gym, Study group overlapping Dinner with Sam', () => {
    const w = world({seed: true});
    expect(titles(w, '2026-10-09')).toEqual(['Gym 7:00 AM', 'Study group 6:30 PM', 'Dinner with Sam 7:00 PM']);
  });

  test('October: each recurring occurrence keyed by its start, Gym at 7 AM across the DST change', () => {
    const w = world({seed: true});
    const october = itemsInRange(w.store, '2026-10-01', '2026-11-08').items;
    const gym = october.filter(item => item.title === 'Gym');
    // Fri Oct 2, then Mon, Wed and Fri for four weeks, then Nov 2, 4 and 6 (after the change on Nov 1).
    expect(gym).toHaveLength(16);
    expect(new Set(gym.map(item => pacific(item.starts_at)!.split(', ').at(-1)))).toEqual(new Set(['7:00 AM']));
    expect(gym[0]).toMatchObject({key: `${gym[0]!.id}@${gym[0]!.starts_at}`, occurrence_start: gym[0]!.starts_at, recurring: true});
  });

  // The month's and the day's reads both start inside it: a list shows an event on every day it touches.
  test.each<[string, string | null, string[]]>([
    ['on its own', null, ['2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12']],
    ['repeating', 'RRULE:FREQ=MONTHLY', ['2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12', '2026-11-10', '2026-11-12']],
  ])('an event over several days, %s, is in the range of each day it runs into, and no other', (_name, recurrence, days) => {
    const w = world({seed: true});
    createItem(w.store, itemCreateInput.parse({
      kind: 'event', calendar_id: calendarList(w.store)[0]!.id, title: 'Cabin weekend', starts_at: zoned('2026-10-09', '18:00'), ends_at: zoned('2026-10-12', '10:00'), recurrence,
    }));
    const on = ['2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12', '2026-10-13', '2026-11-08', '2026-11-10', '2026-11-12', '2026-11-13'];
    expect(on.filter(date => day(w, date).some(item => item.title === 'Cabin weekend'))).toEqual(days);
  });

  test('a subscribed calendar is read-only, and weather off shows none', () => {
    const w = world({seed: true});
    expect(calendarList(w.store).filter(calendar => !calendar.writable).map(calendar => calendar.name)).toEqual(['Holidays in United States']);
    expect(weatherDays(w.store, '2026-10-01', '2026-11-01', false)).toEqual([]);
  });
});

describe('item changes', () => {
  test('creating an event shows it at once, pending, with Settings\' reminder default', () => {
    const w = world({seed: true});
    const personal = calendarList(w.store)[0]!.id;
    const command = createItem(w.store, itemCreateInput.parse({
      kind: 'event', calendar_id: personal, title: 'Coffee with Priya', starts_at: zoned('2026-10-08', '10:00'), ends_at: zoned('2026-10-08', '10:30'),
    }));
    expect(day(w, '2026-10-08').find(item => item.title === 'Coffee with Priya')).toMatchObject({reminders: [10], command: {kind: 'item_create', state: 'pending', provider: 'google_calendar'}});
    expect(liveEvents(w).at(-1)).toMatchObject({type: 'items', items: [command.targetId], calendars: [personal], commands: [command.id]});
    // Move back on a failed create removes it.
    failCommand(w.store, command.id, 'Calendar usage limits exceeded. (403)');
    moveBackCommand(w.store, command.id);
    expect(day(w, '2026-10-08').find(item => item.title === 'Coffee with Priya')).toBeUndefined();
  });

  test('board 19b: a move that fails stays at its new time with Google\'s words, then moves back', () => {
    const w = world({seed: true});
    const dinner = itemId(w, 'Dinner with Sam');
    const command = updateItem(w.store, dinner, itemUpdateInput.parse({changes: {starts_at: zoned('2026-10-10', '19:00'), ends_at: zoned('2026-10-10', '21:00')}}));
    failCommand(w.store, command.id, 'The requested event was modified by another client. (409 Conflict)');
    const moved = day(w, '2026-10-10').find(item => item.title === 'Dinner with Sam')!;
    expect(moved.command).toMatchObject({state: 'failed', provider_message: 'The requested event was modified by another client. (409 Conflict)', can_move_back: true});
    expect(pacific(moved.command!.previous!.starts_at)).toBe('Fri, Oct 9, 7:00 PM');
    expect(() => updateItem(w.store, dinner, itemUpdateInput.parse({changes: {title: 'Dinner'}}))).toThrow(/failed/);
    moveBackCommand(w.store, command.id);
    expect(titles(w, '2026-10-09')).toContain('Dinner with Sam 7:00 PM');
    expect(day(w, '2026-10-10').find(item => item.title === 'Dinner with Sam')).toBeUndefined();
  });

  test('a recurring move, This event: only Wednesday\'s Gym moves to Thursday', () => {
    const w = world({seed: true});
    const gym = itemId(w, 'Gym');
    const command = updateItem(w.store, gym, itemUpdateInput.parse({
      changes: {starts_at: zoned('2026-10-08', '07:00'), ends_at: zoned('2026-10-08', '08:00')}, scope: 'this', occurrence_start: zoned('2026-10-07', '07:00'),
    }));
    expect(titles(w, '2026-10-07')).not.toContain('Gym 7:00 AM');
    expect(titles(w, '2026-10-08')).toContain('Gym 7:00 AM');
    expect(titles(w, '2026-10-14')).toContain('Gym 7:00 AM');
    // The command is on the occurrence that moved.
    expect(day(w, '2026-10-08').find(item => item.title === 'Gym')!.command).toMatchObject({id: command.id, state: 'pending'});
    expect(day(w, '2026-10-12').find(item => item.title === 'Gym')!.command).toBeNull();
    // Move back puts it back on Wednesday.
    failCommand(w.store, command.id, 'Backend Error');
    moveBackCommand(w.store, command.id);
    expect(titles(w, '2026-10-07')).toContain('Gym 7:00 AM');
    expect(titles(w, '2026-10-08')).not.toContain('Gym 7:00 AM');
  });

  test('a recurring move, This and following: from Oct 7 on, Wednesday → Thursday', () => {
    const w = world({seed: true});
    updateItem(w.store, itemId(w, 'Gym'), itemUpdateInput.parse({
      changes: {starts_at: zoned('2026-10-08', '07:00'), ends_at: zoned('2026-10-08', '08:00')}, scope: 'following', occurrence_start: zoned('2026-10-07', '07:00'),
    }));
    expect(titles(w, '2026-09-30')).toContain('Gym 7:00 AM');
    expect(titles(w, '2026-10-05')).toContain('Gym 7:00 AM');
    expect(titles(w, '2026-10-07')).not.toContain('Gym 7:00 AM');
    expect(titles(w, '2026-10-08')).toContain('Gym 7:00 AM');
    expect(titles(w, '2026-10-14')).not.toContain('Gym 7:00 AM');
    expect(titles(w, '2026-10-15')).toContain('Gym 7:00 AM');
    expect(w.store.db.select().from(t.items).where(eq(t.items.title, 'Gym')).all().map(item => item.recurrence)).toEqual([
      'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261007T135959Z', 'RRULE:FREQ=WEEKLY;BYDAY=MO,TH,FR',
    ]);
  });

  test('a recurring move, All events: Wednesday → Thursday, past ones too', () => {
    const w = world({seed: true});
    updateItem(w.store, itemId(w, 'Gym'), itemUpdateInput.parse({
      changes: {starts_at: zoned('2026-10-08', '07:00'), ends_at: zoned('2026-10-08', '08:00')}, scope: 'all', occurrence_start: zoned('2026-10-07', '07:00'),
    }));
    expect(titles(w, '2026-09-30')).not.toContain('Gym 7:00 AM');
    expect(titles(w, '2026-10-01')).toContain('Gym 7:00 AM');
    expect(titles(w, '2026-10-05')).toContain('Gym 7:00 AM');
    expect(titles(w, '2026-10-14')).not.toContain('Gym 7:00 AM');
  });

  test.each<['all' | 'following']>([['all'], ['following']])('a recurring move across the end of daylight saving keeps the clock\'s time (%s)', scope => {
    const w = world({seed: true});
    updateItem(w.store, itemId(w, 'Gym'), itemUpdateInput.parse({
      changes: {starts_at: zoned('2026-11-02', '07:00'), ends_at: zoned('2026-11-02', '08:00')}, scope, occurrence_start: zoned('2026-10-30', '07:00'),
    }));
    expect(titles(w, '2026-10-21')).toContain('Gym 7:00 AM');
    expect(titles(w, '2026-11-04')).toContain('Gym 7:00 AM');
  });

  test('deleting waits for the provider: one occurrence, then the series', () => {
    const w = world({seed: true});
    const gym = itemId(w, 'Gym');
    const one = deleteItem(w.store, gym, itemScopeInput.parse({scope: 'this', occurrence_start: zoned('2026-10-09', '07:00')}));
    expect(day(w, '2026-10-09').find(item => item.title === 'Gym')!.command).toMatchObject({kind: 'item_delete', state: 'pending'});
    confirmCommand(w.store, one.id);
    expect(titles(w, '2026-10-09')).not.toContain('Gym 7:00 AM');
    expect(titles(w, '2026-10-12')).toContain('Gym 7:00 AM');
    const all = deleteItem(w.store, gym, itemScopeInput.parse({scope: 'all'}));
    confirmCommand(w.store, all.id);
    expect(itemsInRange(w.store, '2026-08-01', '2026-12-31').items.filter(item => item.title === 'Gym')).toEqual([]);
  });

  test('completing a task', () => {
    const w = world({seed: true});
    const rent = itemId(w, 'Pay rent');
    const command = completeItem(w.store, rent, true);
    expect(day(w, '2026-10-07').find(item => item.title === 'Pay rent')).toMatchObject({done: true, command: {kind: 'item_complete', state: 'pending', provider: 'todoist'}});
    confirmCommand(w.store, command.id);
    expect(() => completeItem(w.store, rent, true)).toThrow(/already done/);
  });

  test('a new task may have no date, but not a time or a repeat without one; an existing task keeps its date', () => {
    const w = world({seed: true});
    const todoist = calendarList(w.store).find(calendar => calendar.provider === 'todoist')!.id;
    expect(itemCreateInput.parse({kind: 'task', calendar_id: todoist, title: 'Learn piano'})).toMatchObject({due_date: null, due_at: null});
    expect(() => createItem(w.store, itemCreateInput.parse({kind: 'task', calendar_id: todoist, title: 'Stretch', repeat: 'every day'}))).toThrow(/repeat needs a due date/);
    expect(() => updateItem(w.store, itemId(w, 'Pay rent'), itemUpdateInput.parse({changes: {due_date: null, due_at: null}}))).toThrow(/date is taken off in Todoist/);
  });
});

describe('item changes that make no sense', () => {
  const calendars = (w: World) => {
    const list = calendarList(w.store);
    return {personal: list[0]!.id, todoist: list.find(calendar => calendar.provider === 'todoist')!.id};
  };
  const gymOn = (w: World, date: string) => day(w, date).find(item => item.title === 'Gym')!;

  test('a reminder already passed is refused by its moment; one it had, a series\' and Settings\' default are not judged', () => {
    const w = world({seed: true});
    const {personal} = calendars(w);
    const dentist = itemId(w, 'Dentist');
    expect(() => updateItem(w.store, dentist, itemUpdateInput.parse({changes: {reminders: [30, 360]}}))).toThrow('The reminder at 8:30 AM has already passed.');
    expect(() => updateItem(w.store, dentist, itemUpdateInput.parse({changes: {reminders: [30, 60]}}))).not.toThrow();
    const monday = {kind: 'event', calendar_id: personal, title: 'Standup', starts_at: zoned('2026-10-05', '14:30'), ends_at: zoned('2026-10-05', '15:00')};
    expect(() => createItem(w.store, itemCreateInput.parse({...monday, reminders: [15]}))).toThrow('The reminder at Mon, Oct 5, 2:15 PM has already passed.');
    const created = createItem(w.store, itemCreateInput.parse(monday));
    confirmCommand(w.store, created.id);
    const standup = created.targetId;
    expect(day(w, '2026-10-05').find(item => item.title === 'Standup')).toMatchObject({reminders: [10]});
    // Settings' default sent, as the editor sends it once the row is touched, isn't judged.
    expect(() => createItem(w.store, itemCreateInput.parse({...monday, title: 'Retro', reminders: [10]}))).not.toThrow();
    expect(() => updateItem(w.store, standup, itemUpdateInput.parse({changes: {title: 'Team standup'}}))).not.toThrow();
    // This event counts from the occurrence; All events leaves later occurrences to remind.
    const gym = gymOn(w, '2026-10-07');
    expect(() => updateItem(w.store, gym.id, itemUpdateInput.parse({changes: {reminders: [10, 5]}, scope: 'this', occurrence_start: gym.occurrence_start}))).toThrow('The reminder at 6:55 AM has already passed.');
    expect(() => updateItem(w.store, gym.id, itemUpdateInput.parse({changes: {reminders: [10, 5]}, scope: 'all', occurrence_start: gym.occurrence_start}))).not.toThrow();
  });

  test('a repeating event\'s occurrence can\'t end before it starts, in any scope', () => {
    const w = world({seed: true});
    const gym = gymOn(w, '2026-10-09');
    for (const scope of ['this', 'following', 'all'] as const) {
      expect(() => updateItem(w.store, gym.id, itemUpdateInput.parse({changes: {ends_at: zoned('2026-10-09', '06:30')}, scope, occurrence_start: gym.occurrence_start}))).toThrow('An event can\'t end before it starts.');
    }
    // Later in the day than the series' first occurrence's end is fine.
    expect(() => updateItem(w.store, gym.id, itemUpdateInput.parse({changes: {starts_at: zoned('2026-10-09', '08:00'), ends_at: zoned('2026-10-09', '09:00')}, scope: 'this', occurrence_start: gym.occurrence_start}))).not.toThrow();
  });

  test('a repeating task\'s done occurrence stays as it was, in words that say what to change instead', () => {
    const w = world({seed: true});
    const {todoist} = calendars(w);
    const stretch = createItem(w.store, itemCreateInput.parse({kind: 'task', calendar_id: todoist, title: 'Stretch', due_date: '2026-10-07', repeat: 'every day'})).targetId;
    const done = completeItem(w.store, stretch, true).targetId;
    const words = 'A repeating task\'s done occurrence stays as it was, so change the task on its next day.';
    expect(() => updateItem(w.store, done, itemUpdateInput.parse({changes: {title: 'Stretch more'}}))).toThrow(words);
    expect(() => deleteItem(w.store, done, itemScopeInput.parse({}))).toThrow(words);
  });

  test('a task\'s reminders need its date, its time is on it, it repeats by Todoist\'s words, and Time to Leave is a timed event\'s with a place', () => {
    const w = world({seed: true});
    const {personal, todoist} = calendars(w);
    const task = {kind: 'task', calendar_id: todoist, title: 'Learn piano'};
    expect(() => createItem(w.store, itemCreateInput.parse({...task, reminders: [0]}))).toThrow('A reminder needs a due date.');
    expect(() => createItem(w.store, itemCreateInput.parse({...task, recurrence: 'RRULE:FREQ=DAILY'}))).toThrow('A task repeats by its Todoist repeat, not a rule.');
    expect(() => createItem(w.store, itemCreateInput.parse({...task, due_date: '2026-10-08', due_at: '2026-10-09T07:30:00.000Z'}))).toThrow('A task\'s time is on its due date.');
    expect(() => createItem(w.store, itemCreateInput.parse({...task, leave_reminder: true}))).toThrow('A task has no Time to Leave.');
    const rent = itemId(w, 'Pay rent');
    expect(() => updateItem(w.store, rent, itemUpdateInput.parse({changes: {due_at: '2026-10-08T07:30:00.000Z'}}))).toThrow('A task\'s time is on its due date.');
    expect(() => updateItem(w.store, rent, itemUpdateInput.parse({changes: {leave_reminder: true}}))).toThrow('A task has no Time to Leave.');
    expect(() => createItem(w.store, itemCreateInput.parse({
      kind: 'event', calendar_id: personal, title: 'Call Mom', starts_at: zoned('2026-10-08', '18:00'), ends_at: zoned('2026-10-08', '18:30'), leave_reminder: true,
    }))).toThrow('Time to Leave needs a start time and a place.');
    // Taking the place off later keeps it, unsent.
    expect(() => updateItem(w.store, itemId(w, 'Dentist'), itemUpdateInput.parse({changes: {place: null, address: null}}))).not.toThrow();
  });

  test('Time to Leave turns on for an event Google gave a street address and no place', () => {
    const w = world({seed: true});
    // Google's "1420 Elm St, Springfield" is all address, so the place stays empty.
    const dentist = itemId(w, 'Dentist');
    w.store.db.update(t.items).set({place: null, address: '1420 Elm St, Springfield', leaveReminder: false}).where(eq(t.items.id, dentist)).run();
    expect(() => updateItem(w.store, dentist, itemUpdateInput.parse({changes: {leave_reminder: true}}))).not.toThrow();
  });

  test('a limit the user can reach reads as a sentence, without the field\'s path', () => {
    expect(() => parse(itemUpdateInput, {changes: {reminders: [50_000]}})).toThrow(/^A reminder goes within 4 weeks either side\.$/);
    expect(() => parse(itemUpdateInput, {changes: {reminders: Array.from({length: 11}, (_, at) => at)}})).toThrow(/^An item has 10 reminders at most\.$/);
    expect(() => parse(itemUpdateInput, {changes: {title: 'x'.repeat(501)}})).toThrow(/^Title is over the 500-character limit\.$/);
    expect(() => parse(itemUpdateInput, {changes: {place: 'x'.repeat(301)}})).toThrow(/^Place is over the 300-character limit\.$/);
    expect(() => parse(itemUpdateInput, {changes: {labels: Array.from({length: 51}, (_, at) => `l${at}`)}})).toThrow(/^A task has 50 labels at most\.$/);
    // What only the API can send keeps its path.
    expect(() => parse(itemUpdateInput, {changes: {reminders: ['soon']}})).toThrow(/^changes\.reminders\.0: /);
  });
});
