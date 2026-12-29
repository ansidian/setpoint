// "Does not repeat" on a series. This and following keeps the opened occurrence as an event of its
// own, and the later ones go. All events keeps only it, and the past ones go too. What goes and what
// stays is the same here and at Google, after a lost answer too, and nothing goes there before the
// event that stays is safe.
import type {ItemChanges, RecurringScope} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {moveBackCommand, retryCommand} from '../src/commands/index.ts';
import {deleteItem, updateItem} from '../src/commands/items.ts';
import {zoned} from '../src/dev/sample.ts';
import {PERSONAL} from './calendarWorld.ts';
import {at, KINDS, OFF, shiftWorld, SPLIT, WEEKDAYS, ZONE} from './shiftWorld.ts';

const NONE: ItemChanges = {recurrence: null};
const SCOPES: RecurringScope[] = ['following', 'all'];
const EACH = KINDS.flatMap(([kind, lines]) => SCOPES.map(scope => [scope, kind, lines] as [RecurringScope, string, string[]]));
const LOST = {status: 503, body: {error: {code: 503, message: 'Backend Error', errors: [{reason: 'backendError'}]}}};
const LATE = {title: 'Shift (late)', ...at('2026-10-14', '11:00', '19:00')};
const EARLY = {title: 'Shift (early)', ...at('2026-09-30', '07:00', '15:00')};

/** The series with a day deleted and a day changed on their own on each side of SPLIT. */
async function ownWorld(lines: string[]) {
  const made = await shiftWorld(lines);
  const {google, run, change, remove} = made;
  await remove('2026-10-02');
  await remove('2026-10-20');
  change(EARLY, 'this', '2026-09-30');
  await run();
  change(LATE, 'this', '2026-10-14');
  await run();
  /** What Google shows of it: each series and event, and the occurrences changed on their own. */
  const atGoogle = () => google.events(PERSONAL).filter(event => event.summary?.startsWith('Shift') && event.status !== 'cancelled')
    .map(event => `${event.summary} ${event.recurringEventId ? 'occurrence' : event.recurrence ? 'series' : 'event'} ${event.start!.dateTime}`).sort();
  return {...made, atGoogle};
}

const kept = (scope: RecurringScope, days: string[]) => (scope === 'all' ? [SPLIT] : [...days.filter(day => day < SPLIT), SPLIT]);
const single = (title: string, start: string) => `${title} event ${start}`;
const PAST = [`Shift (early) occurrence ${EARLY.starts_at}`, `Shift series ${zoned('2026-09-28', '09:00')}`];

describe('the opened occurrence stays, as an event of its own', () => {
  const ANSWERS: [string, RecurringScope[], {method: string; path: RegExp}[]][] = [
    ['', SCOPES, []],
    [', the series\' answer lost', SCOPES, [{method: 'PATCH', path: /\/events\/shift/}]],
    [', the new event\'s answer lost', ['following'], [{method: 'POST', path: /\/events$/}]],
    [', a leftover\'s answer lost', SCOPES, [{method: 'DELETE', path: /\/events\/shift_/}]],
    [', every answer lost', SCOPES, [{method: 'POST', path: /\/events$/}, {method: 'PATCH', path: /\/events\/shift/}, {method: 'DELETE', path: /\/events\/shift_/}]],
  ];
  test.each(ANSWERS.flatMap(([how, scopes, lost]) => EACH.filter(([scope]) => scopes.includes(scope)).map(([scope, kind, lines]) => [scope, kind, how, lines, lost] as const)))('%s, %s%s', async (scope, _, _how, lines, lost) => {
    const {w, google, run, shift, shifts, change, days, rows, command, atGoogle} = await ownWorld(lines);
    const shown = kept(scope, days());
    for (const fault of lost) google.fault({...fault, response: LOST, done: true});
    const sent = change({...NONE, title: 'Shift (last)', ...at(SPLIT, '10:00', '15:00')}, scope);
    const expectShown = () => {
      expect(days()).toEqual(shown);
      expect(shifts(SPLIT)).toMatchObject([{title: 'Shift (last)', ...at(SPLIT, '10:00', '15:00'), recurring: false, recurrence: null}]);
      if (scope === 'following') expect(shift('2026-09-30')).toMatchObject(EARLY);
    };
    expectShown();
    expect(shift(SPLIT).command).toMatchObject({id: sent.id, state: 'pending'});
    for (let tries = 0; tries < 5; tries += 1) {
      await run();
      w.advance(10 * 60_000);
    }
    expect(command(sent.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    const expectSettled = () => {
      expectShown();
      expect(shift(SPLIT).command).toBeNull();
      expect(atGoogle()).toEqual([single('Shift (last)', zoned(SPLIT, '10:00')), ...(scope === 'all' ? [] : PAST)].sort());
    };
    expectSettled();
    // A whole read of the calendar brings nothing back.
    w.advance(25 * 3600_000);
    await run();
    expectSettled();
    if (scope === 'all') expect(rows().filter(row => row.recurringItemId !== null)).toEqual([]);
  });

  test.each(EACH)('%s from one changed on its own keeps what that one has: %s', async (scope, _, lines) => {
    const {run, shift, shifts, change, days, atGoogle} = await ownWorld(lines);
    const shown = [...(scope === 'all' ? [] : days().filter(day => day < '2026-10-14')), '2026-10-14'];
    // The editor sees its series' rule, so None is a change.
    expect(shift('2026-10-14').recurrence).toBe(WEEKDAYS);
    change({...NONE, description: 'Bring the keys'}, scope, '2026-10-14');
    for (let settled = 0; settled < 2; settled += 1) {
      expect(days()).toEqual(shown);
      expect(shifts('2026-10-14')).toMatchObject([{...LATE, description: 'Bring the keys', recurring: false}]);
      await run();
    }
    expect(atGoogle()).toEqual([single('Shift (late)', LATE.starts_at), ...(scope === 'all' ? [] : [PAST[0], PAST[1]])].sort());
  });

  test.each(EACH)('%s from the first occurrence leaves that one alone: %s', async (scope, _, lines) => {
    const {run, change, days, atGoogle} = await ownWorld(lines);
    change(NONE, scope, '2026-09-28');
    expect(days()).toEqual(['2026-09-28']);
    await run();
    expect(days()).toEqual(['2026-09-28']);
    expect(atGoogle()).toEqual([single('Shift', zoned('2026-09-28', '09:00'))]);
  });

  test('This and following takes the extra days after it too, and keeps those before', async () => {
    const {google, run, change, days} = await shiftWorld([OFF, WEEKDAYS, 'RDATE;TZID=America/Los_Angeles:20261003T090000,20261017T090000']);
    const shown = kept('following', days());
    expect(shown).toContain('2026-10-03');
    change(NONE, 'following');
    expect(days()).toEqual(shown);
    await run();
    expect(days()).toEqual(shown);
    expect(google.event(PERSONAL, 'shift')!.recurrence).toEqual([OFF, `${WEEKDAYS};UNTIL=20261008T155959Z`, 'RDATE;TZID=America/Los_Angeles:20261003T090000']);
  });

  test.each(EACH)('%s with a move to another calendar: %s', async (scope, _, lines) => {
    const {w, google, run, shift, change, days, calendar} = await ownWorld(lines);
    google.addCalendar({id: 'classes@example.com', summary: 'Classes', backgroundColor: '#16a765'});
    w.advance(16 * 60_000);
    await run();
    const [shown, to] = [kept(scope, days()), calendar('classes@example.com').id];
    change({...NONE, calendar_id: to}, scope);
    for (let settled = 0; settled < 2; settled += 1) {
      expect(days()).toEqual(shown);
      expect(shift(SPLIT)).toMatchObject({calendar_id: to, recurring: false});
      await run();
    }
    expect(google.events('classes@example.com').filter(event => event.status !== 'cancelled')).toMatchObject([{summary: 'Shift', start: {dateTime: zoned(SPLIT, '09:00')}}]);
  });

  test('an all-day series is refused, as its other changes of day are', async () => {
    const {w, google, run, day} = await shiftWorld();
    google.put(PERSONAL, {id: 'trash', summary: 'Trash day', start: {date: '2026-09-30'}, end: {date: '2026-10-01'}, recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=WE']});
    w.advance(16 * 60_000);
    await run();
    const trash = day('2026-10-14').find(entry => entry.title === 'Trash day')!;
    expect(() => updateItem(w.store, trash.id, {changes: NONE, scope: 'following', occurrence_start: null})).toThrow('from one day on isn\'t supported yet');
    expect(() => updateItem(w.store, trash.id, {changes: NONE, scope: 'all', occurrence_start: null})).toThrow('Moving the days of a repeating all-day event isn\'t supported yet.');
  });
});

describe('nothing is lost', () => {
  const refusal = {status: 400, body: {error: {code: 400, message: 'Invalid value', errors: [{reason: 'invalid', message: 'Invalid value'}]}}};
  const FAULTS: [string, RecurringScope, string][] = [['the series refused', 'all', 'PATCH'], ['the series refused', 'following', 'PATCH'], ['the new event refused', 'following', 'POST']];
  const REFUSED = FAULTS.flatMap(([what, scope, method]) => KINDS.map(([kind, lines]) => [what, scope, kind, method, lines] as const));

  test.each(REFUSED)('%s (%s, %s): Google has the whole series and nothing more, and Move back restores every row exactly', async (_, scope, _kind, method, lines) => {
    const {w, google, run, change, rows, days, command, atGoogle} = await ownWorld(lines);
    const [before, shown, held] = [rows(), days(), atGoogle()];
    google.fault({method, path: /\/events/, response: refusal});
    const sent = change({...NONE, title: 'Shift (last)'}, scope);
    await run();
    expect(command(sent.id)).toMatchObject({state: 'failed', providerMessage: 'Invalid value (400 Bad Request)'});
    expect(atGoogle()).toEqual(held);
    moveBackCommand(w.store, sent.id);
    expect(rows()).toEqual(before);
    w.advance(25 * 3600_000);
    await run();
    expect(days()).toEqual(shown);
  });

  test.each(REFUSED)('%s (%s, %s), then Try again: it is made once', async (_, scope, _kind, method, lines) => {
    const {w, google, run, change, days, command, atGoogle} = await ownWorld(lines);
    const shown = kept(scope, days());
    google.fault({method, path: /\/events/, response: refusal});
    const sent = change({...NONE, title: 'Shift (last)'}, scope);
    await run();
    retryCommand(w.store, sent.id);
    await run();
    expect(command(sent.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect(days()).toEqual(shown);
    expect(atGoogle()).toEqual([single('Shift (last)', zoned(SPLIT, '09:00')), ...(scope === 'all' ? [] : PAST)].sort());
  });

  test.each(EACH)('changed in Google meanwhile, %s is refused before anything is made or removed: %s', async (scope, _, lines) => {
    const {google, run, change, put, command, atGoogle} = await ownWorld(lines);
    const sent = change(NONE, scope);
    put({description: 'Bring the keys'});
    const held = atGoogle();
    await run();
    expect(command(sent.id)).toMatchObject({state: 'failed', providerMessage: 'Precondition Failed (412 Precondition Failed)'});
    expect(atGoogle()).toEqual(held);
    expect(google.event(PERSONAL, 'shift')!.recurrence).toEqual(lines);
  });

  test('a series Google answers is still repeating is put back as it was, and the change fails in place', async () => {
    const {google, run, change, command} = await shiftWorld([WEEKDAYS]);
    google.fault({method: 'PATCH', path: /\/events\/shift/, response: {status: 200, body: {id: 'shift', recurrence: [WEEKDAYS]}}, done: true});
    const sent = change({...NONE, title: 'Shift (last)'}, 'all');
    await run();
    expect(command(sent.id)).toMatchObject({state: 'failed', providerMessage: 'Google Calendar kept this event repeating, so it was put back as it was.'});
    expect(google.event(PERSONAL, 'shift')).toMatchObject({summary: 'Shift', recurrence: [WEEKDAYS], start: {dateTime: zoned('2026-09-28', '09:00'), timeZone: ZONE}, end: {dateTime: zoned('2026-09-28', '17:00')}});
  });

  test.each(EACH)('a sync that passes meanwhile brings none back, %s: %s', async (scope, _, lines) => {
    const {google, engine, source, run, change, days} = await ownWorld(lines);
    const shown = kept(scope, days());
    google.fault({method: scope === 'all' ? 'PATCH' : 'POST', path: /\/events/, response: LOST});
    change(NONE, scope);
    const late = google.events(PERSONAL).find(event => event.summary === 'Shift (late)')!;
    google.put(PERSONAL, {...late, description: 'Bring the keys'});
    engine.pushed(source.id);
    await run();
    expect(days()).toEqual(shown);
  });

  test.each(KINDS)('deleted while All events waits, the event takes its whole series with it (%s)', async (_, lines) => {
    const {w, run, shift, change, days, atGoogle} = await ownWorld(lines);
    change(NONE, 'all');
    deleteItem(w.store, shift(SPLIT).id, {scope: 'this', occurrence_start: null});
    await run();
    expect(days()).toEqual([]);
    expect(atGoogle().filter(line => line.includes('series'))).toEqual([]);
  });

  // This and following is refused the same whatever it changes (seriesSplit.test.ts).
  test.each(KINDS)('an occurrence whose own change is waiting isn\'t taken away under it by All events: %s', async (_, lines) => {
    const {change} = await shiftWorld(lines);
    change({title: 'Shift (late)'}, 'this', '2026-10-14');
    expect(() => change(NONE, 'all')).toThrow('The last change is still waiting for its provider.');
  });
});
