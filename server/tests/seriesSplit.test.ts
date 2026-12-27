// This and following on a series with an occurrence after it changed on its own: the new part shows
// the change's state, and each of its days once, the same whether Google expands the series or
// Setpoint draws it by its rule, and the same right after the change as once Google has it.
import type {ItemChanges} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {moveBackCommand, retryCommand} from '../src/commands/index.ts';
import {deleteItem} from '../src/commands/items.ts';
import {itemDetail} from '../src/queries/items.ts';
import {PERSONAL} from './calendarWorld.ts';
import {at, KINDS, shiftWorld, SPLIT, TEN, TUE_THU, WEEKDAYS} from './shiftWorld.ts';

const LATE = {title: 'Shift (late)', ...at('2026-10-14', '11:00', '19:00')};
const LOST = {status: 503, body: {error: {code: 503, message: 'Backend Error', errors: [{reason: 'backendError'}]}}};
const FRONT = {title: 'Shift (front desk)'};

/** The series with Wed, Oct 14 changed on its own, and what the calendar shows of the new part. */
async function lateWorld(lines: string[]) {
  const made = await shiftWorld(lines);
  made.change(LATE, 'this', '2026-10-14');
  await made.run();
  const read = () => made.days().filter(date => date >= SPLIT).flatMap(date => made.shifts(date).map(({title, starts_at, ends_at, recurrence}) => [title, starts_at, ends_at, recurrence]));
  return {...made, read};
}

const CHANGES: [string, ItemChanges][] = [
  ['a title', FRONT],
  ['a time', TEN],
  ['a day', at('2026-10-09', '09:00', '17:00')],
  ['a time and rule', {...TEN, recurrence: TUE_THU}],
];

describe.each(KINDS)('This and following on a series, %s', (_kind, lines) => {
  test.each(CHANGES)('%s: every day of the new part shows once, pending, as Google then has it', async (_, changes) => {
    const {w, run, shift, days, change, command, read} = await lateWorld(lines);
    const sent = change(changes, 'following');
    const shown = [days(), read()];
    expect(new Set(days()).size).toBe(days().length);
    expect(shown.join()).not.toContain('(late)');
    for (const date of days().filter(one => one > '2026-10-09')) expect(shift(date).command).toMatchObject({id: sent.id, state: 'pending'});
    await run();
    expect(command(sent.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect([days(), read()]).toEqual(shown);
    expect(shift('2026-11-24').command).toBeNull();
    w.advance(25 * 3600_000);
    await run();
    expect([days(), read()]).toEqual(shown);
  });

  test('from the one changed on its own: it shows once, with the new series\' values', async () => {
    const {w, run, shifts, change, days} = await lateWorld(lines);
    const before = days();
    change(FRONT, 'following', '2026-10-14');
    // Right after, once Google has it, and after a whole read.
    for (const wait of [0, 25 * 3600_000, 0]) {
      expect(days()).toEqual(before);
      expect(shifts('2026-10-14')).toMatchObject([{...FRONT, ...at('2026-10-14', '09:00', '17:00')}]);
      await run();
      w.advance(wait);
    }
  });

  test('refused: the new part is failed with Try again and Move back, and Move back restores every row exactly', async () => {
    const {w, run, shift, shifts, change, rows, refuse} = await lateWorld(lines);
    const before = rows();
    refuse();
    const sent = change(TEN, 'following');
    await run();
    for (const date of [SPLIT, '2026-10-14', '2026-11-20']) expect(shift(date).command).toMatchObject({id: sent.id, state: 'failed', can_retry: true, can_move_back: true});
    expect(itemDetail(w.store, shift('2026-11-20').id).command).toMatchObject({id: sent.id, state: 'failed'});
    moveBackCommand(w.store, sent.id);
    expect(rows()).toEqual(before);
    expect(shifts('2026-10-14')).toMatchObject([{...LATE, command: null}]);
  });

  test.each(['PATCH', 'POST'])('refused at its %s, then Try again: pending again, then as it showed', async method => {
    const {w, google, run, shift, change, read, command} = await lateWorld(lines);
    google.fault({method, path: /\/events/, response: {status: 400, body: {error: {code: 400, message: 'Invalid value', errors: [{reason: 'invalid', message: 'Invalid value'}]}}}});
    const sent = change(TEN, 'following');
    const shown = read();
    await run();
    expect(shift('2026-11-20').command).toMatchObject({state: 'failed'});
    retryCommand(w.store, sent.id);
    expect(shift('2026-11-20').command).toMatchObject({id: sent.id, state: 'pending'});
    await run();
    expect(command(sent.id).state).toBe('confirmed');
    expect(read()).toEqual(shown);
  });

  test('until it settles, the new part takes no other change and no delete', async () => {
    const {w, run, shift, change, refuse} = await lateWorld(lines);
    refuse();
    change(FRONT, 'following');
    const remove = () => deleteItem(w.store, shift('2026-11-20').id, {scope: 'this', occurrence_start: shift('2026-11-20').occurrence_start});
    for (const words of ['The last change is still waiting for its provider.', 'The last change failed; try it again or move it back first.']) {
      for (const scope of ['this', 'following', 'all'] as const) expect(() => change({title: 'Shift (again)'}, scope, '2026-11-20')).toThrow(words);
      expect(remove).toThrow(words);
      await run();
    }
  });

  test.each([['the changes since', 0], ['the whole calendar', 25 * 3600_000]])('a sync of %s that passes meanwhile leaves the new part as changed', async (_, wait) => {
    const {w, google, engine, source, run, shift, change, read, command} = await lateWorld(lines);
    if (wait) w.advance(wait);
    google.fault({method: 'PATCH', path: /\/events\/shift/, response: LOST});
    const sent = change(FRONT, 'following');
    const shown = read();
    google.put(PERSONAL, {...google.events(PERSONAL).find(event => event.summary === LATE.title)!, description: 'Bring the keys'});
    engine.pushed(source.id);
    await run();
    expect(command(sent.id).state).toBe('pending');
    expect(read()).toEqual(shown);
    expect(shift('2026-10-14').command).toMatchObject({id: sent.id});
    w.advance(30_000);
    await run();
    expect(command(sent.id).state).toBe('confirmed');
    expect(read()).toEqual(shown);
  });

  test('an occurrence whose own change is waiting isn\'t taken away under it', async () => {
    const {change} = await shiftWorld(lines);
    change(LATE, 'this', '2026-10-14');
    expect(() => change(FRONT, 'following')).toThrow('The last change is still waiting for its provider.');
  });

  test('Does not repeat: the event that stays shows it too, and takes no delete until it settles', async () => {
    const {w, run, shift, change, refuse} = await shiftWorld(lines);
    refuse();
    const sent = change({recurrence: null}, 'following');
    expect(shift(SPLIT)).toMatchObject({recurring: false, command: {id: sent.id, state: 'pending'}});
    expect(() => deleteItem(w.store, shift(SPLIT).id, {scope: 'this', occurrence_start: null})).toThrow('The last change is still waiting for its provider.');
    await run();
    expect(shift(SPLIT).command).toMatchObject({id: sent.id, state: 'failed', can_move_back: true});
  });
});

test.each<[string, string]>([['the new series\'', 'POST'], ['the removed occurrence\'s', 'DELETE']])('a series drawn by its rule, %s answer lost: made once, and nothing of the old occurrence is left at Google', async (_, method) => {
  const {w, google, run, change, read, command} = await lateWorld([WEEKDAYS]);
  google.fault({method, path: /\/events/, response: LOST, done: true});
  const sent = change(FRONT, 'following');
  const shown = read();
  await run();
  w.advance(30_000);
  await run();
  expect(command(sent.id)).toMatchObject({state: 'confirmed', providerMessage: null});
  expect(read()).toEqual(shown);
  const left = google.events(PERSONAL).filter(event => event.summary?.startsWith('Shift') && event.status !== 'cancelled');
  expect(left.map(event => [event.summary, Boolean(event.recurrence)])).toEqual([['Shift', true], [FRONT.title, true]]);
});

test('deleting a day of the old part of a series drawn by its rule cancels the change, and the one changed on its own is back', async () => {
  const {w, run, shift, shifts, change, command} = await lateWorld([WEEKDAYS]);
  const sent = change(FRONT, 'following');
  deleteItem(w.store, shift('2026-10-07').id, {scope: 'this', occurrence_start: shift('2026-10-07').occurrence_start});
  expect(command(sent.id).state).toBe('reverted');
  await run();
  expect(shifts('2026-10-07')).toEqual([]);
  expect(shifts('2026-10-14')).toMatchObject([LATE]);
});

test('made all-day from the one changed on its own, a series drawn by its rule shows it once', async () => {
  const {w, shifts, change, rows, refuse, run} = await lateWorld([WEEKDAYS]);
  const before = rows();
  refuse();
  const sent = change({all_day: true, start_date: '2026-10-14', end_date: '2026-10-15', starts_at: null, ends_at: null}, 'following', '2026-10-14');
  expect(shifts('2026-10-14')).toMatchObject([{title: 'Shift', all_day: true, command: {id: sent.id, state: 'pending'}}]);
  await run();
  moveBackCommand(w.store, sent.id);
  expect(rows()).toEqual(before);
});

test('a rule whose days can\'t be worked out here, on a series drawn by its rule: only its first shows, as with nothing changed on its own', async () => {
  const {change, days, shift} = await lateWorld([WEEKDAYS]);
  change({...TEN, recurrence: 'RRULE:FREQ=MONTHLY;BYDAY=2TH'}, 'following');
  expect(days().filter(date => date >= SPLIT)).toEqual([SPLIT]);
  expect(shift(SPLIT)).toMatchObject({...TEN, command: {state: 'pending'}});
});
