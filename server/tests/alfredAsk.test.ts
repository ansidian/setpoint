// A row of Settings › Alfred set to Ask, on the server, with the model faked at the HTTP boundary
// (tests/fakeModels.ts) and the clock held: a call under Ask pauses the turn and runs nothing until
// the user answers; Allow runs it and he carries on from its result; Deny gives him the denial; the
// deadline, reached by moving the clock, counts as denied; Stop during the pause leaves the
// transcript whole; a check-in's run treats Ask as allowed; and a pause a restart left waiting is
// expired at its deadline. A question waiting at a pause shows in its chat wherever it's read (its
// chat, its row, its tab), a new chat kept for it, until its turn ends; the first answer wins.
import type {AnswerOut, AskPauseOut} from '@setpoint/shared';
import {DEFAULT_SETTINGS} from '@setpoint/shared';
import {eq} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {askAlfred, EXPIRED_RESULT, REFUSED_RESULT, STOPPED_RESULT} from '../src/alfred/ask.ts';
import {armPauses, expirePauses, PAUSE_WINDOW_MS} from '../src/alfred/pauses.ts';
import {dropUnanswered} from '../src/alfred/answering.ts';
import {askedTools, permitsOf} from '../src/alfred/permissions.ts';
import {alfredSystem, alfredTools} from '../src/alfred/prompt.ts';
import * as t from '../src/db/schema.ts';
import {updateSettings} from '../src/settings.ts';
import {isoNow} from '../src/store.ts';
import type {FakeRequest} from './fakeModels.ts';
import {answer, pageWorld, runDue, setUp} from './alfredWorld.ts';
import {ask, liveEvents} from './helpers.ts';
import type {World} from './helpers.ts';

const ASK_ID = 'ask-paused-0001';
const QUESTION = 'When must I sign the lease renewal?';
const SEARCH = {name: 'search_mail', input: {query: 'lease renewal'}};
const ANSWERED = answer({text: 'By Oct 31, 2026.', name: 'Lease'});

type Block = {type: string; tool_use_id?: string; content?: unknown; is_error?: boolean};
/** The tool results a request sends back, each as its text and whether it's an error. */
const resultsOf = (request: FakeRequest) => ((request.body.messages as {content: Block[] | string}[]).at(-1)!.content as Block[])
  .filter(block => block.type === 'tool_result').map(block => ({text: JSON.stringify(block.content), error: block.is_error === true}));
const pauseRows = (w: World) => w.store.db.select().from(t.alfredPauses).all();

/** The sample's world with `rows` set to Ask, and a question asked with an ask id, its pauses heard as they come. */
async function asking(rows: string[], model: Parameters<Awaited<ReturnType<typeof pageWorld>>['fake']['answer']>[0], input: {conversation_id?: number; tab?: boolean} = {}, given?: Awaited<ReturnType<typeof pageWorld>>) {
  const world = given ?? await pageWorld();
  updateSettings(world.w.store, {alfred: {permissions: Object.fromEntries(rows.map(row => [row, 'ask']))}});
  world.fake.answer(model);
  const pauses: AskPauseOut[] = [];
  const resumed: number[] = [];
  let heard: (pause: AskPauseOut) => void = () => {};
  const next = () => new Promise<AskPauseOut>(resolve => (heard = resolve));
  let waiting = next();
  const answered: Promise<AnswerOut> = askAlfred(world.w.store, {question: QUESTION, ask_id: ASK_ID, ...input}, {endpoints: world.fake.endpoints, timeoutMs: 2000}, {
    paused: pause => {
      pauses.push(pause);
      heard(pause);
    },
    resumed: id => resumed.push(id),
  });
  /** The next pause, once it's raised. */
  const paused = async () => {
    const pause = await waiting;
    waiting = next();
    return pause;
  };
  const reply = (pause: AskPauseOut, allow: boolean, askId = ASK_ID) => world.c.send('POST', `/api/alfred/asks/${askId}/pause`, {body: {pause_id: pause.pause_id, allow}});
  return {...world, pauses, resumed, answered, paused, reply};
}

/** The model: the calls given first, then the answer. */
const thenAnswer = (...calls: {name: string; input: unknown}[]) => (request: FakeRequest) => (request.body.messages.length === 1 ? {calls} : ANSWERED);

describe('a call under Ask', () => {
  test('pauses the turn: the pause is heard and stored with its line, deadline and chat (a new one kept for it), and nothing runs or is asked of the model meanwhile', async () => {
    const {w, fake, paused, reply, answered} = await asking(['read_mail'], thenAnswer(SEARCH));
    const started = isoNow(w.store);
    const pause = await paused();
    expect(pause).toEqual({pause_id: expect.any(Number), line: 'Search your mail for “lease renewal”', deadline: new Date(Date.parse(started) + PAUSE_WINDOW_MS).toISOString(), conversation_id: expect.any(Number)});
    expect(PAUSE_WINDOW_MS).toBe(270_000);
    expect(fake.requests).toHaveLength(1);
    expect(pauseRows(w)).toMatchObject([{id: pause.pause_id, askId: ASK_ID, conversationId: pause.conversation_id, tool: 'search_mail', line: pause.line, deadline: pause.deadline, outcome: null}]);
    await reply(pause, true);
    await answered;
  });

  test('Allow: the tool runs, he carries on from its result, the trail takes its step, and each model call is in the ledger', async () => {
    const {w, fake, paused, reply, answered, resumed} = await asking(['read_mail'], thenAnswer(SEARCH));
    const pause = await paused();
    expect((await reply(pause, true)).status).toBe(204);
    const out = await answered;
    expect(out).toMatchObject({answer: 'By Oct 31, 2026.', trail: [{tool: 'search_mail', query: 'lease renewal'}], searched: ['lease renewal'], stopped: false});
    expect(resultsOf(fake.requests[1]!)).toEqual([{text: expect.stringContaining('Lease renewal terms'), error: false}]);
    expect(resumed).toEqual([pause.pause_id]);
    expect(pauseRows(w)).toMatchObject([{outcome: 'allowed', conversationId: out.conversation_id}]);
    expect(w.store.db.select().from(t.aiUsage).all()).toHaveLength(2);
  });

  test('Deny: the tool doesn\'t run, his result says the user denied it, and the trail shows nothing', async () => {
    const {w, fake, paused, reply, answered} = await asking(['read_mail'], thenAnswer(SEARCH));
    await reply(await paused(), false);
    const out = await answered;
    expect(REFUSED_RESULT).toContain('The user denied this.');
    expect(resultsOf(fake.requests[1]!)).toEqual([{text: expect.stringContaining('The user denied this.'), error: true}]);
    expect(out).toMatchObject({trail: [], searched: []});
    expect(pauseRows(w)).toMatchObject([{outcome: 'denied'}]);
  });

  test('the deadline, reached by moving the clock, counts as denied, and an Allow pressed after it is too', async () => {
    const {w, fake, paused, reply, answered} = await asking(['read_mail'], thenAnswer(SEARCH));
    const pause = await paused();
    w.advance(PAUSE_WINDOW_MS - 1);
    expirePauses(w.store);
    expect(pauseRows(w)[0]!.outcome).toBeNull();
    w.advance(1);
    await reply(pause, true);
    await answered;
    expect(EXPIRED_RESULT).toContain('counts as denied');
    expect(resultsOf(fake.requests[1]!)[0]).toMatchObject({error: true, text: expect.stringContaining('counts as denied')});
    expect(pauseRows(w)).toMatchObject([{outcome: 'expired'}]);
  });

  test('the deadline expires a pause nobody answers', async () => {
    const {w, fake, paused, answered} = await asking(['read_mail'], thenAnswer(SEARCH));
    await paused();
    w.advance(PAUSE_WINDOW_MS);
    expirePauses(w.store);
    await answered;
    expect(resultsOf(fake.requests[1]!)[0]).toMatchObject({error: true, text: expect.stringContaining('didn\'t answer in time')});
  });

  test('an answer for another question, or with no such pause, is not found and changes nothing', async () => {
    const {w, paused, reply, answered} = await asking(['read_mail'], thenAnswer(SEARCH));
    const pause = await paused();
    expect((await reply(pause, false, 'ask-another-0001')).status).toBe(404);
    expect((await reply({...pause, pause_id: pause.pause_id + 1}, false)).status).toBe(404);
    expect(pauseRows(w)[0]!.outcome).toBeNull();
    await reply(pause, true);
    expect((await answered).trail).toHaveLength(1);
  });

  test('the first answer wins: a later one, from any screen, is refused, saying how it ended', async () => {
    const {w, paused, reply, answered} = await asking(['read_mail'], thenAnswer(SEARCH));
    const pause = await paused();
    expect((await reply(pause, true)).status).toBe(204);
    const again = await reply(pause, false);
    expect(again.status).toBe(409);
    expect(again.body).toEqual({error: {code: 'pause_answered', message: 'It was already allowed'}});
    expect(pauseRows(w)[0]!.outcome).toBe('allowed');
    expect((await answered).trail).toHaveLength(1);
  });

  test('several in one response are asked one at a time, in order', async () => {
    const second = {name: 'search_mail', input: {query: 'parkside'}};
    const {fake, paused, reply, answered} = await asking(['read_mail'], thenAnswer(SEARCH, second));
    const first = await paused();
    expect(first.line).toBe('Search your mail for “lease renewal”');
    await reply(first, true);
    const next = await paused();
    expect(next.line).toBe('Search your mail for “parkside”');
    await reply(next, false);
    const out = await answered;
    expect(resultsOf(fake.requests[1]!).map(result => result.error)).toEqual([false, true]);
    expect(out.trail).toEqual([{tool: 'search_mail', query: 'lease renewal'}]);
  });

  test('the same call denied once in an answer is denied again unasked', async () => {
    let calls = 0;
    const {fake, pauses, paused, reply, answered} = await asking(['read_mail'], () => (calls++ < 2 ? {calls: [SEARCH]} : ANSWERED));
    await reply(await paused(), false);
    await answered;
    expect(pauses).toHaveLength(1);
    expect(resultsOf(fake.requests[2]!)[0]!.error).toBe(true);
  });

  test('Stop during the pause ends the turn as Stop does: nothing ran, the call is closed as stopped, and the follow-up goes on from it', async () => {
    const {w, c, fake, paused, answered} = await asking(['read_mail'], thenAnswer(SEARCH));
    await paused();
    expect((await c.send('POST', `/api/alfred/asks/${ASK_ID}/stop`)).status).toBe(204);
    const out = await answered;
    expect(out).toMatchObject({stopped: true, trail: [], answer: null});
    expect(fake.requests).toHaveLength(1);
    expect(pauseRows(w)).toMatchObject([{outcome: 'stopped'}]);
    const transcript = w.store.db.select().from(t.alfredConversations).where(eq(t.alfredConversations.id, out.conversation_id)).get()!.transcript;
    expect(transcript.pending).toEqual([expect.objectContaining({output: JSON.stringify({error: STOPPED_RESULT}), error: true})]);
    updateSettings(w.store, {alfred: {permissions: {}}});
    fake.answer(() => ANSWERED);
    const next = await ask(c, {question: 'Try again', conversation_id: out.conversation_id});
    expect(next.status).toBe(200);
    expect(resultsOf(fake.requests[1]!)).toEqual([{text: expect.stringContaining(STOPPED_RESULT), error: true}]);
  });

  test('the stream says so: paused, then resumed, then the answer', async () => {
    const {w, c, fake} = await pageWorld();
    updateSettings(w.store, {alfred: {permissions: {read_mail: 'ask'}}});
    fake.answer(thenAnswer(SEARCH));
    // Answered by the route once the pause is stored, as the page would.
    const pressing = (async () => {
      while (!pauseRows(w).length) await new Promise(resolve => setImmediate(resolve));
      await c.send('POST', `/api/alfred/asks/${ASK_ID}/pause`, {body: {pause_id: pauseRows(w)[0]!.id, allow: true}});
    })();
    const out = await ask(c, {question: QUESTION, ask_id: ASK_ID});
    await pressing;
    expect(out.status).toBe(200);
    expect(out.events.map((event: {type: string}) => event.type).filter((type: string) => type !== 'words')).toEqual(['paused', 'resumed', 'step', 'answer']);
  });
});

describe('a question waiting elsewhere', () => {
  type Client = Awaited<ReturnType<typeof pageWorld>>['c'];
  // The answer, its stream held part way until the check lets it go.
  const HELD = {calls: [{name: 'answer', input: {found: true, source_ids: [], text: 'By Oct 31, 2026.', name: 'Lease'}}], holdAfter: 3};
  const read = async (c: Client, id: number) => (await c.send('GET', `/api/alfred/conversations/${id}`));
  const rowOf = async (c: Client, id: number) => (await c.send('GET', '/api/alfred/chats')).body.chats.find((chat: {conversation_id: number}) => chat.conversation_id === id);

  test('a new chat is kept at its first pause: its read carries the question and the pause, its row is marked and named by it, and the pause rides on the alfred event', async () => {
    const {w, c, paused, reply, answered} = await asking(['read_mail'], thenAnswer(SEARCH));
    const pause = await paused();
    const id = pause.conversation_id!;
    const chat = await read(c, id);
    expect(chat.status).toBe(200);
    expect(chat.body).toMatchObject({name: QUESTION, turns: [], answering: {ask_id: ASK_ID, question: QUESTION, trail: [], pause}});
    expect(await rowOf(c, id)).toMatchObject({name: QUESTION, answering: true, paused: pause.line, last_answer: null});
    expect(liveEvents(w)).toContainEqual({type: 'alfred', conversations: [id], check_ins: []});
    await reply(pause, true);
    const out = await answered;
    expect(out.conversation_id).toBe(id);
    expect((await read(c, id)).body).toMatchObject({name: 'Lease', answering: null, turns: [{answer: 'By Oct 31, 2026.'}]});
    expect(await rowOf(c, id)).toMatchObject({answering: false, paused: null});
  });

  test('once answered, the read shows him carrying on: the pause gone, the step taken, the next pause when it comes', async () => {
    const second = {name: 'search_mail', input: {query: 'parkside'}};
    const {c, paused, reply, answered} = await asking(['read_mail'], thenAnswer(SEARCH, second));
    const first = await paused();
    await reply(first, true);
    const next = await paused();
    expect((await read(c, first.conversation_id!)).body.answering).toEqual({ask_id: ASK_ID, question: QUESTION, trail: [{tool: 'search_mail', query: 'lease renewal'}], pause: next});
    await reply(next, false);
    await answered;
  });

  test('between a pause and the answer, the read has no pause waiting', async () => {
    let calls = 0;
    const {c, fake, paused, reply, answered} = await asking(['read_mail'], () => (calls++ === 0 ? {calls: [SEARCH]} : HELD));
    const pause = await paused();
    await reply(pause, true);
    await fake.paused();
    expect((await read(c, pause.conversation_id!)).body.answering).toMatchObject({ask_id: ASK_ID, pause: null, trail: [{tool: 'search_mail', query: 'lease renewal'}]});
    expect(await rowOf(c, pause.conversation_id!)).toMatchObject({answering: true, paused: null});
    fake.release();
    await answered;
  });

  test('a follow-up with no pause shows only where it was asked, as before', async () => {
    const {c, fake} = await pageWorld();
    fake.answer(() => ANSWERED);
    const id = (await ask(c, {question: QUESTION})).body.conversation_id;
    fake.answer(() => (HELD));
    const following = ask(c, {question: 'And the deposit?', conversation_id: id, ask_id: ASK_ID});
    await fake.paused();
    expect((await read(c, id)).body.answering).toBeNull();
    expect(await rowOf(c, id)).toMatchObject({answering: false, paused: null});
    fake.release();
    await following;
  });

  test('asked from the window, the new chat is a tab from its pause, saying which question waits there and its pause', async () => {
    const {c, paused, reply, answered} = await asking(['read_mail'], thenAnswer(SEARCH), {tab: true});
    const pause = await paused();
    expect((await c.send('GET', '/api/alfred/tabs')).body.tabs).toEqual([{conversation_id: pause.conversation_id, name: QUESTION, message_id: null, turns: 0, asking: ASK_ID, pause_id: pause.pause_id}]);
    await reply(pause, false);
    await answered;
    expect((await c.send('GET', '/api/alfred/tabs')).body.tabs).toMatchObject([{conversation_id: pause.conversation_id, turns: 1, asking: null, pause_id: null}]);
  });

  test('a follow-up\'s pause shows in its chat, after what was said there', async () => {
    const world = await pageWorld();
    world.fake.answer(() => ANSWERED);
    const id = (await ask(world.c, {question: 'Hello'})).body.conversation_id;
    let calls = 0;
    const {c, paused, reply, answered} = await asking(['read_mail'], () => (calls++ === 0 ? {calls: [SEARCH]} : ANSWERED), {conversation_id: id}, world);
    const pause = await paused();
    expect(pause.conversation_id).toBe(id);
    expect((await read(c, id)).body).toMatchObject({turns: [{question: 'Hello'}], answering: {question: QUESTION, pause}});
    await reply(pause, true);
    await answered;
    expect((await read(c, id)).body).toMatchObject({turns: [{question: 'Hello'}, {question: QUESTION}], answering: null});
  });

  test('a new chat whose turn fails before its answer is removed', async () => {
    let calls = 0;
    const {w, c, paused, reply, answered} = await asking(['read_mail'], () => (calls++ === 0 ? {calls: [SEARCH]} : {status: 400, body: {error: {message: 'Bad request'}}}));
    const pause = await paused();
    await reply(pause, true);
    await expect(answered).rejects.toMatchObject({code: 'alfred_failed'});
    expect((await read(c, pause.conversation_id!)).status).toBe(404);
    // Its pauses go with it, as a deleted chat's do.
    expect(pauseRows(w)).toEqual([]);
  });

  test('when Setpoint starts, a chat kept at a pause whose answer a restart lost is removed, and one with something said stays', async () => {
    const {w, c, fake} = await pageWorld();
    fake.answer(() => ANSWERED);
    const kept = (await ask(c, {question: 'Hello'})).body.conversation_id;
    const now = isoNow(w.store);
    const lost = w.store.db.insert(t.alfredConversations).values({provider: 'anthropic', model: 'claude-sonnet-5-5', transcript: {items: [], pending: [], seen: []}, createdAt: now, touchedAt: now}).returning().get().id;
    for (const conversationId of [kept, lost]) {
      w.store.db.insert(t.alfredPauses).values({askId: 'ask-before-0001', conversationId, tool: 'search_mail', line: 'Search', createdAt: now, deadline: now, outcome: 'expired'}).run();
    }
    dropUnanswered(w.store);
    expect((await read(c, lost)).status).toBe(404);
    expect((await read(c, kept)).status).toBe(200);
  });
});

describe('the lines and the tools asked', () => {
  test.each([
    ['read_calendar', {name: 'search_calendar', input: {query: 'dentist'}}, 'Search your calendar for “dentist”'],
    ['read_calendar', {name: 'list_items', input: {from: '2026-10-07', to: '2026-10-08'}}, 'Look at your calendar and tasks'],
    ['set_check_ins', {name: 'set_check_in', input: {what: 'Has Parkside replied?', date: '2026-10-09', owner_instruction: QUESTION, source_ids: [], note: 'x'}}, 'Set a check-in for Fri, Oct 9, 9:00 AM'],
    ['write_drafts', {name: 'draft_email', input: {kind: 'new', to: 'Dana', subject: 'Lease', owner_instruction: QUESTION}}, 'Write an email to Dana'],
  ])('%s: %j reads as %s', async (row, call, line) => {
    const {paused, reply, answered} = await asking([row], thenAnswer(call));
    const pause = await paused();
    expect(pause.line).toBe(line);
    await reply(pause, false);
    expect((await answered).trail).toEqual([]);
  });

  test('a draft is asked for as he readies it, never as he writes its body, and Ask keeps every tool and the prompt as Always allow has them', () => {
    const permits = permitsOf({...DEFAULT_SETTINGS, alfred: {...DEFAULT_SETTINGS.alfred, permissions: {read_mail: 'ask', read_attachments: 'ask', read_calendar: 'ask', write_drafts: 'ask', set_check_ins: 'ask'}}});
    expect([...askedTools(permits).keys()]).toEqual(['search_mail', 'get_email', 'read_attachment', 'list_items', 'search_calendar', 'draft_email', 'revise_draft', 'set_check_in']);
    expect(permits.off).toEqual([]);
    expect(alfredTools([], false, permits)).toEqual(alfredTools());
    expect(alfredSystem('2026-10-07', 'America/Los_Angeles', [], [], null, permits)).toBe(alfredSystem('2026-10-07', 'America/Los_Angeles'));
  });
});

test('a check-in\'s run has nobody to ask: Ask counts as allowed there', async () => {
  const {w, fake, worker} = await pageWorld();
  updateSettings(w.store, {alfred: {permissions: {read_mail: 'ask'}}});
  setUp(w, null, 0);
  fake.answer(thenAnswer(SEARCH));
  await runDue(w, worker);
  expect(fake.requests).toHaveLength(2);
  expect(resultsOf(fake.requests[1]!)).toEqual([{text: expect.stringContaining('Lease renewal terms'), error: false}]);
  expect(pauseRows(w)).toEqual([]);
});

test('on start, a pause a restart left waiting is expired once past its deadline', async () => {
  const {w} = await pageWorld();
  const now = isoNow(w.store);
  const stored = (deadline: number) => w.store.db.insert(t.alfredPauses).values({askId: 'ask-gone-00001', tool: 'search_mail', line: 'x', createdAt: now, deadline: new Date(Date.parse(now) + deadline).toISOString()}).returning().get().id;
  const past = stored(-1);
  const coming = stored(60_000);
  armPauses(w.store);
  const outcome = (id: number) => w.store.db.select().from(t.alfredPauses).where(eq(t.alfredPauses.id, id)).get()!.outcome;
  expect([outcome(past), outcome(coming)]).toEqual(['expired', null]);
  w.advance(60_000);
  expirePauses(w.store);
  expect(outcome(coming)).toBe('expired');
});
