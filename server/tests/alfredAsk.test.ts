// A row of Settings › Alfred set to Ask, on the server, with the model faked at the HTTP boundary
// (tests/fakeModels.ts) and the clock held: a call under Ask pauses the turn and runs nothing until
// the user answers; Allow runs it and he carries on from its result; Deny gives him the denial; the
// deadline, reached by moving the clock, counts as denied; Stop during the pause leaves the
// transcript whole; a check-in's run treats Ask as allowed; and a pause a restart left waiting is
// expired at its deadline.
import type {AnswerOut, AskPauseOut} from '@setpoint/shared';
import {DEFAULT_SETTINGS} from '@setpoint/shared';
import {eq} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {askAlfred, EXPIRED_RESULT, REFUSED_RESULT, STOPPED_RESULT} from '../src/alfred/ask.ts';
import {armPauses, expirePauses, PAUSE_WINDOW_MS} from '../src/alfred/pauses.ts';
import {askedTools, permitsOf} from '../src/alfred/permissions.ts';
import {alfredSystem, alfredTools} from '../src/alfred/prompt.ts';
import * as t from '../src/db/schema.ts';
import {updateSettings} from '../src/settings.ts';
import {isoNow} from '../src/store.ts';
import type {FakeRequest} from './fakeModels.ts';
import {answer, pageWorld, runDue, setUp} from './alfredWorld.ts';
import {ask} from './helpers.ts';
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
async function asking(rows: string[], model: Parameters<Awaited<ReturnType<typeof pageWorld>>['fake']['answer']>[0]) {
  const world = await pageWorld();
  updateSettings(world.w.store, {alfred: {permissions: Object.fromEntries(rows.map(row => [row, 'ask']))}});
  world.fake.answer(model);
  const pauses: AskPauseOut[] = [];
  const resumed: number[] = [];
  let heard: (pause: AskPauseOut) => void = () => {};
  const next = () => new Promise<AskPauseOut>(resolve => (heard = resolve));
  let waiting = next();
  const answered: Promise<AnswerOut> = askAlfred(world.w.store, {question: QUESTION, ask_id: ASK_ID}, {endpoints: world.fake.endpoints, timeoutMs: 2000}, {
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
  test('pauses the turn: the pause is heard and stored with its line and deadline, and nothing runs or is asked of the model meanwhile', async () => {
    const {w, fake, paused, reply, answered} = await asking(['read_mail'], thenAnswer(SEARCH));
    const started = isoNow(w.store);
    const pause = await paused();
    expect(pause).toEqual({pause_id: expect.any(Number), line: 'Search your mail for “lease renewal”', deadline: new Date(Date.parse(started) + PAUSE_WINDOW_MS).toISOString()});
    expect(PAUSE_WINDOW_MS).toBe(270_000);
    expect(fake.requests).toHaveLength(1);
    expect(pauseRows(w)).toMatchObject([{id: pause.pause_id, askId: ASK_ID, conversationId: null, tool: 'search_mail', line: pause.line, deadline: pause.deadline, outcome: null}]);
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

  test('an answer for another question, or with no such pause, is left be', async () => {
    const {w, paused, reply, answered} = await asking(['read_mail'], thenAnswer(SEARCH));
    const pause = await paused();
    expect((await reply(pause, false, 'ask-another-0001')).status).toBe(204);
    expect((await reply({...pause, pause_id: pause.pause_id + 1}, false)).status).toBe(204);
    expect(pauseRows(w)[0]!.outcome).toBeNull();
    await reply(pause, true);
    expect((await answered).trail).toHaveLength(1);
    // Answered already: a second press changes nothing.
    await reply(pause, false);
    expect(pauseRows(w)[0]!.outcome).toBe('allowed');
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
