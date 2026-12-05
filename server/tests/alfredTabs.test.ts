// Alfred's tabs against an ephemeral database: a new chat asked from his window opens as a tab with
// its first answer (and only then), a chat opened and closed as one, archiving (by hand or on its own)
// and deleting closing it, an archived chat refusing to open, and each change on the live feed.
import {describe, expect, test} from 'vitest';
import {updateSettings} from '../src/settings.ts';
import {answer, DAY, idOf, MINUTE, pageWorld} from './alfredWorld.ts';
import {ask, liveEvents} from './helpers.ts';

type Tab = {conversation_id: number; name: string; message_id: number | null; turns: number};

async function tabs(c: Awaited<ReturnType<typeof pageWorld>>['c']): Promise<Tab[]> {
  return (await c.send('GET', '/api/alfred/tabs')).body.tabs;
}

describe('a new chat asked from the window', () => {
  test('opens as a tab with its first answer, named and counted, in the order opened; one asked elsewhere (Alfred\'s page) doesn\'t', async () => {
    const {c, fake} = await pageWorld();
    expect(await tabs(c)).toEqual([]);
    fake.answer(() => answer({text: 'Friday.', name: 'Dinner with Sam'}));
    const dinner = (await ask(c, {question: 'When is dinner?', tab: true})).body.conversation_id;
    fake.answer(() => answer({text: 'Noon.'}));
    const lunch = (await ask(c, {question: 'And lunch?', tab: true})).body.conversation_id;
    fake.answer(() => answer({text: 'Nothing.'}));
    await ask(c, {question: 'On the page'});
    expect(await tabs(c)).toEqual([
      {conversation_id: dinner, name: 'Dinner with Sam', message_id: null, turns: 1, asking: null, pause_id: null},
      {conversation_id: lunch, name: 'And lunch?', message_id: null, turns: 1, asking: null, pause_id: null},
    ]);
    // A follow-up keeps its place and counts its turn.
    fake.answer(() => answer({text: 'Blue Door.'}));
    await ask(c, {question: 'Where?', conversation_id: dinner, tab: true});
    expect((await tabs(c)).map(tab => [tab.conversation_id, tab.turns])).toEqual([[dinner, 2], [lunch, 1]]);
    // Chats marks the open ones.
    const rows = (await c.send('GET', '/api/alfred/chats')).body.chats as {conversation_id: number; tab: boolean}[];
    expect(Object.fromEntries(rows.map(row => [row.conversation_id, row.tab]))).toEqual({[dinner]: true, [lunch]: true, [rows.find(row => ![dinner, lunch].includes(row.conversation_id))!.conversation_id]: false});
  });

  test('one about an email says which email, so any device finds that email\'s tab', async () => {
    const {w, c, fake} = await pageWorld();
    const email = idOf(w, 'Lease renewal terms');
    fake.answer(() => answer({text: 'By Oct 31.'}));
    const id = (await ask(c, {question: 'When do I sign?', message_id: email, tab: true})).body.conversation_id;
    expect(await tabs(c)).toEqual([{conversation_id: id, name: 'When do I sign?', message_id: email, turns: 1, asking: null, pause_id: null}]);
  });

  test('a first question that fails opens no tab', async () => {
    const {c, fake} = await pageWorld();
    fake.answer(() => ({status: 500}));
    expect((await ask(c, {question: 'When is dinner?', tab: true})).status).not.toBe(200);
    expect(await tabs(c)).toEqual([]);
  });
});

describe('open and close', () => {
  test('a chat opens as a tab at the end (once), and closing it keeps the chat; each rides on the live feed', async () => {
    const {w, c, fake} = await pageWorld();
    fake.answer(() => answer({text: 'Friday.'}));
    const a = (await ask(c, {question: 'When is dinner?'})).body.conversation_id;
    const b = (await ask(c, {question: 'And lunch?', tab: true})).body.conversation_id;
    const before = liveEvents(w).length;
    expect((await c.send('POST', '/api/alfred/tabs', {body: {conversation_id: a}})).status).toBe(204);
    expect((await c.send('POST', '/api/alfred/tabs', {body: {conversation_id: a}})).status).toBe(204);
    expect((await tabs(c)).map(tab => tab.conversation_id)).toEqual([b, a]);
    expect(liveEvents(w).slice(before).some(event => event.type === 'alfred' && event.conversations.includes(a))).toBe(true);

    const closing = liveEvents(w).length;
    expect((await c.send('DELETE', `/api/alfred/tabs/${b}`)).status).toBe(204);
    expect((await tabs(c)).map(tab => tab.conversation_id)).toEqual([a]);
    expect(liveEvents(w).slice(closing).some(event => event.type === 'alfred' && event.conversations.includes(b))).toBe(true);
    // The chat is still there, and closing again changes nothing.
    expect((await c.send('GET', `/api/alfred/conversations/${b}`)).status).toBe(200);
    expect((await c.send('DELETE', `/api/alfred/tabs/${b}`)).status).toBe(204);
  });

  test('a chat that isn\'t there, or is archived, can\'t open as a tab', async () => {
    const {c, fake} = await pageWorld();
    fake.answer(() => answer({text: 'Friday.'}));
    const id = (await ask(c, {question: 'When is dinner?'})).body.conversation_id;
    await c.send('POST', `/api/alfred/conversations/${id}/archive`);
    const refused = await c.send('POST', '/api/alfred/tabs', {body: {conversation_id: id}});
    expect([refused.status, refused.body.error.code]).toEqual([409, 'conversation_archived']);
    expect((await c.send('POST', '/api/alfred/tabs', {body: {conversation_id: 999}})).status).toBe(404);
    expect((await c.send('POST', '/api/alfred/tabs', {body: {}})).status).toBe(400);
    expect(await tabs(c)).toEqual([]);
  });
});

describe('archiving and deleting close the tab', () => {
  test('archived by hand, its tab closes, and unarchiving doesn\'t open it again; deleted, it goes with the chat', async () => {
    const {c, fake} = await pageWorld();
    fake.answer(() => answer({text: 'Friday.'}));
    const a = (await ask(c, {question: 'When is dinner?', tab: true})).body.conversation_id;
    const b = (await ask(c, {question: 'And lunch?', tab: true})).body.conversation_id;
    await c.send('POST', `/api/alfred/conversations/${a}/archive`);
    expect((await tabs(c)).map(tab => tab.conversation_id)).toEqual([b]);
    await c.send('POST', `/api/alfred/conversations/${a}/unarchive`);
    expect((await tabs(c)).map(tab => tab.conversation_id)).toEqual([b]);
    await c.send('DELETE', `/api/alfred/conversations/${b}`);
    expect(await tabs(c)).toEqual([]);
  });

  test('archived on its own, untouched past Settings › Alfred\'s time, its tab closes too', async () => {
    const {w, c, fake, worker} = await pageWorld();
    updateSettings(w.store, {alfred: {archive_after_days: 1}});
    fake.answer(() => answer({text: 'Friday.'}));
    const old = (await ask(c, {question: 'When is dinner?', tab: true})).body.conversation_id;
    w.advance(DAY - MINUTE);
    const fresh = (await ask(c, {question: 'And lunch?', tab: true})).body.conversation_id;
    w.advance(2 * MINUTE);
    worker.schedule();
    expect((await tabs(c)).map(tab => tab.conversation_id)).toEqual([fresh]);
    expect(old).not.toBe(fresh);
  });
});
