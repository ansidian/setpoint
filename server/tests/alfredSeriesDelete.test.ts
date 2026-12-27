// Alfred's delete of one of a series' events, or of it and those after, from the key his calendar
// tools gave him to what the fake Google is left with: the same whether Google expands the series
// (each occurrence a row of its own) or Setpoint draws it by its rule. What isn't asked for stays.
import type {AskPauseOut, ProposalOut} from '@setpoint/shared';
import {and, eq, isNull} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {actionLine} from '../src/alfred/acting.ts';
import {askAlfred} from '../src/alfred/ask.ts';
import {runTool} from '../src/alfred/tools.ts';
import {deleteItem} from '../src/commands/items.ts';
import * as t from '../src/db/schema.ts';
import {localDay} from '../src/domain/time.ts';
import {setSecret} from '../src/secrets/store.ts';
import {updateSettings} from '../src/settings.ts';
import {answer} from './alfredWorld.ts';
import {PERSONAL} from './calendarWorld.ts';
import {FAKE_KEYS, fakeModels} from './fakeModels.ts';
import {signedIn} from './helpers.ts';
import {at, KINDS, OFF, shiftWorld, WEEKDAYS, ZONE} from './shiftWorld.ts';

const DAY = '2026-10-15';
const WORDS = {this: 'this event only', following: 'this and following events', all: 'all events in the series'};
type Scope = keyof typeof WORDS;

/** The series, and Alfred's tools over it. */
async function deleting(lines: string[]) {
  const made = await shiftWorld(lines);
  const {w} = made;
  const call = (name: string, input: Record<string, unknown>) => {
    const context = {store: w.store, seen: new Set<number>(), read: [], searched: [], questions: ['delete it'], proposals: [] as ProposalOut[], items: new Map()};
    const output = JSON.parse(runTool(context, name, input).output) as Record<string, unknown>;
    return {output, proposal: context.proposals[0]};
  };
  const listed = (date: string) => (call('list_items', {from: date, to: date, query: 'shift'}).output.items as {key: string}[])[0]!.key;
  const series = () => w.store.db.select().from(t.items).where(and(eq(t.items.providerId, 'shift'), isNull(t.items.recurringItemId))).get()!;
  const commands = () => w.store.db.select().from(t.commands).where(eq(t.commands.kind, 'item_delete')).all();
  /** The days left at Google once it has the delete, which the calendar shows at once, and after a whole read. */
  const settled = async () => {
    await made.run();
    expect(commands().map(row => [row.state, row.providerMessage])).toEqual([['confirmed', null]]);
    const there = made.google.event(PERSONAL, 'shift');
    const days = there && there.status !== 'cancelled'
      ? made.google.instances(PERSONAL, 'shift', '2026-09-28T07:00:00.000Z', '2026-12-01T08:00:00.000Z').filter(one => one.status !== 'cancelled').map(one => localDay(one.start!.dateTime!, ZONE)) : [];
    expect(made.days()).toEqual(days);
    w.advance(25 * 3600_000);
    await made.run();
    expect(made.days()).toEqual(days);
    return days;
  };
  return {...made, call, listed, series, commands, settled};
}

const left = (days: string[], scope: Scope) => days.filter(date => (scope === 'this' ? date !== DAY : scope === 'following' ? date < DAY : false));

describe.each(KINDS)('Alfred deletes from a series, %s', (_kind, lines) => {
  test.each<[string, Scope, Record<string, unknown>]>([
    ['one day, by default', 'this', {}],
    ['one day', 'this', {scope: 'this'}],
    ['a day and those after', 'following', {scope: 'following'}],
    ['the whole series', 'all', {scope: 'all'}],
  ])('%s, by the key he was given: the proposal says it, and its Delete does only that', async (_, scope, input) => {
    const {w, days, call, listed, commands, settled} = await deleting(lines);
    const before = days();
    const {output, proposal} = call('delete_item', {key: listed(DAY), ...input});
    expect(output).toEqual({ready: true, title: 'Shift', delete: true, scope});
    expect(proposal).toMatchObject({item: at(DAY, '09:00', '17:00'), close: {kind: 'delete', scope}});
    expect(actionLine(proposal!, ZONE, '2026-10-07', false)).toBe(`Delete ‘Shift’ Thu, Oct 15 at 9:00 AM, ${WORDS[scope]}`);
    expect(commands()).toEqual([]);
    // As the proposal's Delete sends it (web/src/api/items.ts, closeSettled).
    const {item} = proposal!.close!;
    const c = await signedIn(w);
    expect((await c.send('POST', `/api/items/${item.id}/delete`, {body: {scope: proposal!.close!.scope, occurrence_start: item.occurrence_start}})).status).toBe(200);
    expect(await settled()).toEqual(left(before, scope));
  });

  test('the next one, by the key a search gave', async () => {
    const {w, days, call, settled} = await deleting(lines);
    const before = days();
    const found = call('search_calendar', {query: 'shift'}).output.results as {key: string; date: string}[];
    expect(found).toHaveLength(1);
    const {proposal} = call('delete_item', {key: found[0]!.key});
    const {item, scope} = proposal!.close!;
    deleteItem(w.store, item.id, {scope, occurrence_start: item.occurrence_start});
    expect(await settled()).toEqual(before.filter(date => date !== found[0]!.date));
  });

  test('one changed on its own: the line has its own title and time, and only it goes', async () => {
    const {w, run, change, days, call, listed, settled} = await deleting(lines);
    const before = days();
    change({title: 'Shift (late)', ...at(DAY, '11:00', '19:00')}, 'this', DAY);
    await run();
    const {output, proposal} = call('delete_item', {key: listed(DAY)});
    expect(output).toMatchObject({ready: true, scope: 'this'});
    expect(actionLine(proposal!, ZONE, '2026-10-07', false)).toBe('Delete ‘Shift (late)’ Thu, Oct 15 at 11:00 AM, this event only');
    const {item, scope} = proposal!.close!;
    deleteItem(w.store, item.id, {scope, occurrence_start: item.occurrence_start});
    expect(await settled()).toEqual(left(before, 'this'));
  });

  test.each<[string, Scope]>([['one day', 'this'], ['a day and those after', 'following']])('%s, asked of the user first: Allow does only what the ask said', async (_, scope) => {
    const {w, days, listed, settled} = await deleting(lines);
    const before = days();
    const fake = await fakeModels();
    setSecret(w.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    updateSettings(w.store, {alfred: {permissions: {delete_items: 'ask'}}});
    const c = await signedIn(w);
    const key = listed(DAY);
    let asked = 0;
    fake.answer(() => (asked++ ? answer({text: 'Done.', name: 'Shift'}) : {calls: [{name: 'delete_item', input: {key, scope}}]}));
    const asks: string[] = [];
    const replies: Promise<unknown>[] = [];
    const out = await askAlfred(w.store, {question: 'delete that shift', ask_id: 'ask-series-delete'}, {endpoints: fake.endpoints, timeoutMs: 2000}, {
      paused: (pause: AskPauseOut) => {
        asks.push(pause.line);
        replies.push(c.send('POST', '/api/alfred/asks/ask-series-delete/pause', {body: {pause_id: pause.pause_id, allow: true}}));
      },
    });
    await Promise.all(replies);
    expect(asks).toEqual([`Delete ‘Shift’ Thu, Oct 15 at 9:00 AM, ${WORDS[scope]}`]);
    expect(out.actions).toMatchObject([{kind: 'delete', line: asks[0]!.replace('Delete', 'Deleted'), undo: 'none'}]);
    expect(await settled()).toEqual(left(before, scope));
  });

  test.each<[string, Record<string, unknown>]>([['with no scope', {}], ['this', {scope: 'this'}], ['following', {scope: 'following'}]])('the series itself, no occurrence named, %s: refused, saying how to name one', async (_, input) => {
    const {call, series, commands} = await deleting(lines);
    const {output, proposal} = call('delete_item', {key: String(series().id), ...input});
    expect(output).toEqual({error: expect.stringContaining('use that occurrence\'s own key from list_items')});
    expect(proposal).toBeUndefined();
    expect(commands()).toEqual([]);
  });

  test('a change to the series itself, no occurrence named, is refused rather than proposed to fail on Save', async () => {
    const {call, series} = await deleting(lines);
    for (const scope of ['this', 'following', 'all']) {
      const {output, proposal} = call('propose_change', {key: String(series().id), title: 'Work', scope});
      expect(output).toEqual({error: expect.stringContaining('own key from list_items')});
      expect(proposal).toBeUndefined();
    }
  });

  test.each<Scope>(['this', 'following', 'all'])('a change to one by the key he was given, %s, changes only what it says', async scope => {
    const {run, days, shift, call, listed, change} = await deleting(lines);
    const before = days();
    const {proposal} = call('propose_change', {key: listed(DAY), title: 'Shift (desk)', scope});
    expect(proposal!.change).toMatchObject({scope, changes: {title: 'Shift (desk)'}});
    change(proposal!.change!.changes, proposal!.change!.scope, DAY);
    await run();
    expect(days()).toEqual(before);
    const renamed = days().filter(date => shift(date).title === 'Shift (desk)');
    expect(renamed).toEqual(before.filter(date => (scope === 'this' ? date === DAY : scope === 'following' ? date >= DAY : true)));
  });
});

// A series with no rule of its own, only dates: Google expands it, and its row has no rule to go by.
const DATES = 'RDATE;TZID=America/Los_Angeles:20261001T090000,20261015T090000,20261020T090000';

describe('a series of dates with no rule', () => {
  test('one day goes alone, and the series named with no occurrence is refused', async () => {
    const {w, days, call, listed, series, commands, settled} = await deleting([DATES]);
    const before = days();
    expect(before).toContain(DAY);
    expect(series()).toMatchObject({recurrence: null, expanded: true});
    expect(call('delete_item', {key: String(series().id)}).output).toEqual({error: expect.stringContaining('own key from list_items')});
    // Nor does the command layer take the series for a single event.
    expect(() => deleteItem(w.store, series().id, {scope: 'this', occurrence_start: null})).toThrow('Name the occurrence');
    expect(commands()).toEqual([]);
    const {item, scope} = call('delete_item', {key: listed(DAY)}).proposal!.close!;
    deleteItem(w.store, item.id, {scope, occurrence_start: item.occurrence_start});
    expect(await settled()).toEqual(left(before, 'this'));
  });

  test('a day and those after go, its extra dates too, and those before stay', async () => {
    const {w, days, call, listed, settled} = await deleting([DATES]);
    const before = days();
    const {item, scope} = call('delete_item', {key: listed(DAY), scope: 'following'}).proposal!.close!;
    deleteItem(w.store, item.id, {scope, occurrence_start: item.occurrence_start});
    expect(await settled()).toEqual(left(before, 'following'));
  });

  test('the whole series, named by itself, says it is all of it', async () => {
    const {call, series} = await deleting([DATES]);
    const {output, proposal} = call('delete_item', {key: String(series().id), scope: 'all'});
    expect(output).toMatchObject({ready: true, scope: 'all'});
    expect(actionLine(proposal!, ZONE, '2026-10-07', false)).toContain('all events in the series');
  });
});

test.each<[string, boolean, string]>([['on its way', false, 'still waiting for its provider'], ['failed', true, 'try it again or move it back first']])('a day of a new part whose This and following is %s: nothing is deleted, and he is told why', async (_, fails, why) => {
  const {w, refuse, run, days, change, listed, commands} = await deleting([OFF, WEEKDAYS]);
  if (fails) refuse();
  change({title: 'Shift (desk)'}, 'following');
  if (fails) await run();
  const before = days();
  const fake = await fakeModels();
  setSecret(w.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
  updateSettings(w.store, {alfred: {permissions: {delete_items: 'ask'}}});
  const c = await signedIn(w);
  const key = listed(DAY);
  let asked = 0;
  fake.answer(() => (asked++ ? answer({text: 'It couldn’t be deleted yet.', name: 'Shift'}) : {calls: [{name: 'delete_item', input: {key}}]}));
  const out = await askAlfred(w.store, {question: 'delete that shift', ask_id: 'ask-series-unsettled'}, {endpoints: fake.endpoints, timeoutMs: 2000}, {
    paused: (pause: AskPauseOut) => void c.send('POST', '/api/alfred/asks/ask-series-unsettled/pause', {body: {pause_id: pause.pause_id, allow: true}}),
  });
  const told = JSON.stringify(fake.requests.at(-1)!.body.messages);
  expect(told).toContain('Setpoint couldn\'t delete it: ');
  expect(told).toContain(why);
  expect(out.actions).toEqual([]);
  expect(commands()).toEqual([]);
  expect(days()).toEqual(before);
});
