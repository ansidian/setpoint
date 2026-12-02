// Check in on this: its words as a table (domain/checkInSheet.ts), and POST /api/alfred/check-ins
// against an ephemeral database with the streaming fake, which it never asks: a task's (one-off,
// undated, repeating) "only if it's not done" by default and off when turned off, an email's resting
// on that email, the refusals, and the run told it was set from the sheet. The seed's clock is
// Wed Oct 7, 2026 in Los Angeles.
import {and, eq} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import * as t from '../src/db/schema.ts';
import {sheetWords} from '../src/domain/checkInSheet.ts';
import {isoNow} from '../src/store.ts';
import {answer, checkInRow, DAY, idOf, lastText, MINUTE, pageWorld, runDue} from './alfredWorld.ts';
import type {World} from './helpers.ts';

const ZONE = 'America/Los_Angeles';
const FRI_9 = '2026-10-09T16:00:00.000Z';

describe('its words', () => {
  test.each([
    ['a task, In 3 days', {kind: 'task', title: 'Pay rent', day: null}, 'days3',
      {title: 'Pay rent', what: 'Whether Pay rent is done', asked: 'Check in on this · In 3 days'}],
    ['a repeating task, named by its occurrence\'s day', {kind: 'task', title: 'Water the plants', day: '2026-10-07'}, 'tomorrow',
      {title: 'Water the plants', what: 'Whether Water the plants (Wed, Oct 7) is done', asked: 'Check in on this · Tomorrow'}],
    ['an email, Next week', {kind: 'email', subject: 'Lease renewal terms'}, 'week',
      {title: 'Lease renewal terms', what: 'Whether “Lease renewal terms” has had a reply', asked: 'Check in on this · Next week'}],
    ['an email with no subject', {kind: 'email', subject: '  '}, 'week',
      {title: '(no subject)', what: 'Whether “(no subject)” has had a reply', asked: 'Check in on this · Next week'}],
    ['a picked time: its moment', {kind: 'task', title: 'Pay rent', day: null}, 'pick',
      {title: 'Pay rent', what: 'Whether Pay rent is done', asked: 'Check in on this · Fri, Oct 9, 9:00 AM'}],
  ] as const)('%s', (_, thing, choice, words) => {
    expect(sheetWords(thing, choice, FRI_9, ZONE)).toEqual(words);
  });

  test('a long title is cut to 60 for its chat\'s name', () => {
    expect(sheetWords({kind: 'task', title: 'x'.repeat(80), day: null}, 'week', FRI_9, ZONE).title).toHaveLength(60);
  });
});

describe('POST /api/alfred/check-ins', () => {
  const taskOf = (w: World, title: string) => w.store.db.select().from(t.items).where(and(eq(t.items.title, title), eq(t.items.kind, 'task'))).get()!;
  const repeating = (w: World) => {
    const {id: _id, ...rent} = taskOf(w, 'Pay rent');
    return w.store.db.insert(t.items).values({...rent, providerId: 'water-plants', title: 'Water the plants', dueRecurring: true, dueString: 'every wed', doneAt: null}).returning().get();
  };
  const inDays = (w: World, days: number) => new Date(w.store.now().getTime() + days * DAY).toISOString();
  type Client = Awaited<ReturnType<typeof pageWorld>>['c'];
  const set = (c: Client, body: Record<string, unknown>) => c.send('POST', '/api/alfred/check-ins', {body: {choice: 'days3', ...body}});

  test('from a task: resting on that task alone, "only if it\'s not done", with no chat and no model call', async () => {
    const {w, c, fake} = await pageWorld();
    const rent = taskOf(w, 'Pay rent');
    const due = inDays(w, 3);
    const response = await set(c, {from: {kind: 'task', item_id: rent.id}, due_at: due, note: 'Before the landlord asks'});
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      title: 'Pay rent', what: 'Whether Pay rent is done', asked: 'Check in on this · In 3 days', asked_at: isoNow(w.store), note: 'Before the landlord asks',
      due_at: due, status: 'upcoming', chat: null, run: null, set_from: 'task', sources: [],
      items: [{id: rent.id, kind: 'task', title: 'Pay rent'}], condition: [{item_id: rent.id, title: 'Pay rent', day: null, done: false}], held: false,
    });
    expect(fake.requests).toEqual([]);
    expect(w.store.db.select().from(t.alfredConversations).all()).toEqual([]);
    expect((await c.send('GET', '/api/alfred/check-ins')).body.upcoming).toMatchObject([{check_in_id: response.body.check_in_id}]);
  });

  test('"only if it\'s not done" turned off: an ordinary check-in on the task', async () => {
    const {w, c} = await pageWorld();
    const rent = taskOf(w, 'Pay rent');
    const response = await set(c, {from: {kind: 'task', item_id: rent.id}, due_at: inDays(w, 3), only_if_not_done: false});
    expect(response.body).toMatchObject({condition: [], items: [{id: rent.id}], set_from: 'task'});
  });

  test('a task with no date, and a repeating one named by its open occurrence, its tick after it was set putting it on hold', async () => {
    const {w, c} = await pageWorld();
    const piano = w.store.db.insert(t.items).values({...(({id: _id, ...rest}) => rest)(taskOf(w, 'Pay rent')), providerId: 'learn-piano', title: 'Learn piano', dueDate: null}).returning().get();
    expect((await set(c, {from: {kind: 'task', item_id: piano.id}, due_at: inDays(w, 7), choice: 'week'})).body)
      .toMatchObject({what: 'Whether Learn piano is done', condition: [{title: 'Learn piano', day: null}]});

    const plants = repeating(w);
    const response = await set(c, {from: {kind: 'task', item_id: plants.id}, due_at: inDays(w, 1), choice: 'tomorrow'});
    expect(response.body).toMatchObject({what: 'Whether Water the plants (Wed, Oct 7) is done', condition: [{item_id: plants.id, day: '2026-10-07', done: false}], held: false});
    w.advance(MINUTE);
    await c.send('POST', `/api/items/${plants.id}/complete`, {body: {done: true, occurrence_date: '2026-10-07'}});
    expect((await c.send('GET', '/api/alfred/check-ins')).body.upcoming.find((one: {check_in_id: number}) => one.check_in_id === response.body.check_in_id)).toMatchObject({held: true});
  });

  test('from an email: resting on that email alone, with no condition and no model call', async () => {
    const {w, c, fake} = await pageWorld();
    const lease = idOf(w, 'Lease renewal terms');
    const response = await set(c, {from: {kind: 'email', message_id: lease}, due_at: inDays(w, 7), choice: 'week'});
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      title: 'Lease renewal terms', what: 'Whether “Lease renewal terms” has had a reply', asked: 'Check in on this · Next week', note: '',
      set_from: 'email', chat: null, sources: [{message_id: lease}], items: [], condition: [],
    });
    expect(fake.requests).toEqual([]);
  });

  test('refused: a task already done, a repeating task\'s done occurrence, an event, and what isn\'t there', async () => {
    const {w, c} = await pageWorld();
    const done = taskOf(w, 'Return library books');
    const plants = repeating(w);
    const {id: _id, ...base} = plants;
    const occurrence = w.store.db.insert(t.items).values({...base, providerId: 'water-plants@2026-09-30', recurringItemId: plants.id, originalStart: '2026-09-30', dueDate: '2026-09-30', doneAt: '2026-09-30T18:00:00.000Z'}).returning().get();
    const event = w.store.db.select().from(t.items).where(eq(t.items.kind, 'event')).get()!;
    const due = inDays(w, 3);
    for (const [item_id, status, error] of [[done.id, 409, 'This task is already done.'], [occurrence.id, 409, 'This task is already done.'], [event.id, 409, 'Only a task can be checked in on here.'], [999_999, 404, 'No such task.']] as const) {
      const response = await set(c, {from: {kind: 'task', item_id}, due_at: due});
      expect([response.status, response.body.error?.message ?? response.body.message]).toEqual([status, error]);
    }
    expect((await set(c, {from: {kind: 'email', message_id: 999_999}, due_at: due})).status).toBe(404);
    expect(w.store.db.select().from(t.alfredCheckIns).all()).toEqual([]);
  });

  test('its run is told it was set from the sheet, with the user\'s note as theirs, and a done task skips it with no run', async () => {
    const {w, c, fake, worker} = await pageWorld();
    const rent = taskOf(w, 'Pay rent');
    const lease = idOf(w, 'Lease renewal terms');
    const email = (await set(c, {from: {kind: 'email', message_id: lease}, due_at: inDays(w, 1), choice: 'tomorrow', note: 'Parkside owes me the signed copy'})).body.check_in_id;
    const task = (await set(c, {from: {kind: 'task', item_id: rent.id}, due_at: inDays(w, 1), choice: 'tomorrow'})).body.check_in_id;
    await c.send('POST', `/api/items/${rent.id}/complete`, {body: {done: true}});
    w.advance(DAY);
    fake.answer(() => answer({text: 'Parkside hasn’t replied.'}));
    await runDue(w, worker);

    expect(checkInRow(w, task)).toMatchObject({status: 'closed', closedAs: 'skipped'});
    expect(checkInRow(w, email)).toMatchObject({status: 'ready', finding: 'Parkside hasn’t replied.'});
    expect(fake.requests).toHaveLength(1);
    const opening = lastText(fake.requests[0]!);
    expect(opening).toContain('with Check in on this, on the email below, with no words of their own but their note.');
    expect(opening).toContain('Their note: Parkside owes me the signed copy');
    expect(opening).toContain('What it checks: Whether “Lease renewal terms” has had a reply');
    expect(opening).toContain(`message_id ${lease}`);
    expect(opening).not.toContain('The user asked,');
    expect(opening).not.toContain('Your note on what matters');
  });
});
