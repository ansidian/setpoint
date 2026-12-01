// Alfred's page against an ephemeral database: chats kept and named, renamed, archived (a follow-up
// refused) and unarchived, deleted, found by search; and check-ins changed, done, read and deleted.
// Their runs are alfredCheckIns.test.ts's.
import {eq} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import * as t from '../src/db/schema.ts';
import {isoNow} from '../src/store.ts';
import {answer, chatRow, checkInRow, DAY, lastText, MINUTE, pageWorld, setUp} from './alfredWorld.ts';
import {ask, liveEvents} from './helpers.ts';

describe('chats are kept and named', () => {
  test('Alfred names a chat in his first answer and only then; it\'s listed newest first with the start of its last answer, a week on still continued', async () => {
    const {w, c, fake} = await pageWorld();
    fake.answer(request => answer({text: lastText(request).includes('dinner') ? 'Friday at 7.' : 'Blue Door.', name: lastText(request).includes('dinner') ? 'Dinner with Sam' : 'Something else'}));
    const first = (await ask(c, {question: 'When is dinner?'})).body;
    fake.answer(() => answer({text: 'At noon.'}));
    const other = (await ask(c, {question: 'And lunch?'})).body;
    w.advance(7 * DAY);
    fake.answer(() => answer({text: 'Blue Door.', name: 'Something else'}));
    await ask(c, {question: 'Where?', conversation_id: first.conversation_id});

    const chats = (await c.send('GET', '/api/alfred/chats')).body;
    expect(chats.chats.map((chat: {name: string; last_answer: string}) => [chat.name, chat.last_answer])).toEqual([
      ['Dinner with Sam', 'Blue Door.'],
      // Not named: its first question stands in.
      ['And lunch?', 'At noon.'],
    ]);
    expect(chatRow(w, other.conversation_id)!.name).toBeNull();
    // His name tool is in the prompt and the answer tool.
    expect(fake.requests[0]!.system).toContain('In your first answer in a conversation, give it a name');
    expect(JSON.stringify(fake.requests[0]!.body.tools)).toContain('"name":{"type":"string"');
  });

  test('a rename stands: a first answer named late (the first was stopped) doesn\'t take its place', async () => {
    const {c, fake} = await pageWorld();
    fake.answer(() => answer({text: 'Friday.'}));
    const id = (await ask(c, {question: 'When is dinner?'})).body.conversation_id;
    expect((await c.send('PATCH', `/api/alfred/conversations/${id}`, {body: {name: 'Sam’s dinner'}})).status).toBe(204);
    fake.answer(() => answer({text: 'Blue Door.', name: 'Dinner with Sam'}));
    await ask(c, {question: 'Where?', conversation_id: id});
    expect((await c.send('GET', `/api/alfred/conversations/${id}`)).body.name).toBe('Sam’s dinner');
    expect((await c.send('PATCH', `/api/alfred/conversations/${id}`, {body: {name: '  '}})).status).toBe(400);
    expect((await c.send('PATCH', '/api/alfred/conversations/999', {body: {name: 'X'}})).status).toBe(404);
  });

  test('one with no name yet takes the name a later answer gives', async () => {
    const {w, c, fake} = await pageWorld();
    fake.answer(() => answer({text: 'Friday.'}));
    const id = (await ask(c, {question: 'When is dinner?'})).body.conversation_id;
    fake.answer(() => answer({text: 'Blue Door.', name: 'Dinner with Sam'}));
    await ask(c, {question: 'Where?', conversation_id: id});
    expect(chatRow(w, id)!.name).toBe('Dinner with Sam');
  });
});

describe('archive, unarchive, delete and search', () => {
  test('an archived chat leaves Chats for Archived and refuses a follow-up; unarchived, it\'s back, touched now, and continues', async () => {
    const {w, c, fake} = await pageWorld();
    fake.answer(() => answer({text: 'Friday.', name: 'Dinner'}));
    const id = (await ask(c, {question: 'When is dinner?'})).body.conversation_id;
    expect((await c.send('POST', `/api/alfred/conversations/${id}/archive`)).status).toBe(204);
    expect((await c.send('GET', '/api/alfred/chats')).body).toEqual({chats: [], archived: 1});
    expect((await c.send('GET', '/api/alfred/chats?archived=1')).body.chats.map((chat: {conversation_id: number}) => chat.conversation_id)).toEqual([id]);
    const refused = await ask(c, {question: 'Where?', conversation_id: id});
    expect([refused.status, refused.body.error.code]).toEqual([409, 'conversation_archived']);
    expect(fake.requests).toHaveLength(1);

    w.advance(3 * DAY);
    expect((await c.send('POST', `/api/alfred/conversations/${id}/unarchive`)).status).toBe(204);
    expect(chatRow(w, id)).toMatchObject({archivedAt: null, touchedAt: isoNow(w.store)});
    fake.answer(() => answer({text: 'Blue Door.'}));
    expect((await ask(c, {question: 'Where?', conversation_id: id})).status).toBe(200);
    expect(liveEvents(w).some(event => event.type === 'alfred' && event.conversations.includes(id))).toBe(true);
  });

  test('delete removes a chat and its turns; a check-in set up in it stays, and one waiting to be read in it closes', async () => {
    const {w, c, fake} = await pageWorld();
    fake.answer(() => answer({text: 'Friday.'}));
    const source = (await ask(c, {question: 'When is dinner?'})).body.conversation_id;
    fake.answer(() => answer({text: 'Noon.'}));
    const run = (await ask(c, {question: 'Lunch?'})).body.conversation_id;
    const kept = setUp(w, source, DAY);
    const ready = setUp(w, source, -MINUTE, {status: 'ready', runConversationId: run, ranAt: isoNow(w.store)});

    expect((await c.send('DELETE', `/api/alfred/conversations/${source}`)).status).toBe(204);
    expect((await c.send('GET', `/api/alfred/conversations/${source}`)).status).toBe(404);
    expect(w.store.db.select().from(t.alfredTurns).where(eq(t.alfredTurns.conversationId, source)).all()).toEqual([]);
    expect(checkInRow(w, kept)).toMatchObject({conversationId: null, status: 'upcoming'});
    expect((await c.send('DELETE', `/api/alfred/conversations/${run}`)).status).toBe(204);
    expect(checkInRow(w, ready)).toMatchObject({runConversationId: null, status: 'closed', closedAs: 'done'});
    expect((await c.send('DELETE', `/api/alfred/conversations/${run}`)).status).toBe(404);
  });

  test('search finds chats by every word in anything said, Archived included, with what it matched', async () => {
    const {c, fake} = await pageWorld();
    fake.answer(() => answer({text: 'By Oct 31, per Parkside.', name: 'Lease renewal'}));
    const lease = (await ask(c, {question: 'When must I sign the lease?'})).body.conversation_id;
    fake.answer(() => answer({text: 'Friday at 7.', name: 'Dinner'}));
    await ask(c, {question: 'When is dinner?'});
    await c.send('POST', `/api/alfred/conversations/${lease}/archive`);

    const found = (await c.send('GET', `/api/alfred/chats?q=${encodeURIComponent('parkside sign')}`)).body;
    expect(found.chats).toMatchObject([{conversation_id: lease, archived_at: expect.any(String), match: {text: 'By Oct 31, per Parkside.', start: 15, end: 23}}]);
    expect((await c.send('GET', '/api/alfred/chats?q=parkside+brunch')).body.chats).toEqual([]);
  });
});

describe('check-ins\' states', () => {
  test('an upcoming one changes what and when; once run it can\'t; Done and opening its chat close it; delete removes it', async () => {
    const {w, c, fake} = await pageWorld();
    fake.answer(() => answer({text: 'Friday.'}));
    const source = (await ask(c, {question: 'When is dinner?'})).body.conversation_id;
    const id = setUp(w, source, DAY);
    const due = new Date(Date.parse(isoNow(w.store)) + 2 * DAY).toISOString();
    const changed = await c.send('PATCH', `/api/alfred/check-ins/${id}`, {body: {what: 'Has Parkside replied?', due_at: due}});
    expect(changed.body).toMatchObject({what: 'Has Parkside replied?', due_at: due, status: 'upcoming', chat: {conversation_id: source}});
    expect((await c.send('PATCH', `/api/alfred/check-ins/${id}`, {body: {what: ' '}})).status).toBe(400);
    expect((await c.send('POST', `/api/alfred/check-ins/${id}/done`)).status).toBe(409);

    w.store.db.update(t.alfredCheckIns).set({status: 'ready', ranAt: isoNow(w.store)}).where(eq(t.alfredCheckIns.id, id)).run();
    expect((await c.send('PATCH', `/api/alfred/check-ins/${id}`, {body: {what: 'Later?'}})).status).toBe(409);
    expect((await c.send('GET', '/api/alfred/check-ins')).body.ready.map((one: {check_in_id: number}) => one.check_in_id)).toEqual([id]);
    expect((await c.send('POST', `/api/alfred/check-ins/${id}/done`)).status).toBe(204);
    expect(checkInRow(w, id)).toMatchObject({status: 'closed', closedAs: 'done'});
    // Done twice stays Done.
    await c.send('POST', `/api/alfred/check-ins/${id}/done`);
    expect((await c.send('GET', '/api/alfred/check-ins')).body.earlier).toMatchObject([{check_in_id: id, closed_as: 'done'}]);

    fake.answer(() => answer({text: 'Noon.'}));
    const run = (await ask(c, {question: 'Lunch?'})).body.conversation_id;
    const read = setUp(w, source, -MINUTE, {status: 'ready', runConversationId: run, ranAt: isoNow(w.store)});
    expect((await c.send('GET', '/api/alfred/chats')).body.chats.find((chat: {conversation_id: number}) => chat.conversation_id === run).ready).toBe(true);
    expect((await c.send('POST', `/api/alfred/conversations/${run}/read`)).status).toBe(204);
    expect(checkInRow(w, read)).toMatchObject({status: 'closed', closedAs: 'read'});

    expect((await c.send('DELETE', `/api/alfred/check-ins/${read}`)).status).toBe(204);
    expect((await c.send('DELETE', `/api/alfred/check-ins/${read}`)).status).toBe(404);
  });
});
