// Several actions of one row in one model response, under Ask (or dropped to it by the intent
// check), are one pause with a list the user can untick: the ticked are done, the rest proposed as a
// denial proposes them, and Deny or the deadline proposes them all. Different rows pause apart, in
// the order their first came. Over the seed with the model faked at the HTTP boundary and the clock
// held.
import type {AnswerOut, AskPauseOut} from '@setpoint/shared';
import {eq} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {MAX_ACTIONS} from '../src/alfred/acting.ts';
import {askAlfred} from '../src/alfred/ask.ts';
import {expirePauses, PAUSE_WINDOW_MS} from '../src/alfred/pauses.ts';
import * as t from '../src/db/schema.ts';
import {updateSettings} from '../src/settings.ts';
import type {FakeAnswer, FakeRequest} from './fakeModels.ts';
import {answer, idOf, pageWorld} from './alfredWorld.ts';

type PageWorld = Awaited<ReturnType<typeof pageWorld>>;
let asks = 0;

type Block = {type: string; content?: string};
/** The tool results this request's last message carries, parsed. */
const results = (request: FakeRequest) => {
  const content = (request.body.messages as {content: string | Block[]}[]).at(-1)!.content;
  return (typeof content === 'string' ? [] : content).filter(block => block.type === 'tool_result')
    .map(block => JSON.parse(String(block.content)) as Record<string, unknown>).filter(result => !('shown' in result));
};

/** Alfred: he makes the calls given in one response, then answers. */
const calling = (...calls: {name: string; input: unknown}[]) => (request: FakeRequest): FakeAnswer => (results(request).length ? answer({text: 'Done.', name: 'Errands'}) : {calls});
const errand = (at: number) => ({name: 'propose_item', input: {kind: 'task', title: `Errand ${at}`, date: '2026-10-08'}});
const errands = (count: number) => Array.from({length: count}, (_, at) => errand(at + 1));

/** The rows given, set; a question asked as the page asks it, its pauses heard and answered by id. */
function asking(world: PageWorld, rows: Record<string, 'allow' | 'ask' | 'deny'>, model: (request: FakeRequest) => FakeAnswer, input: {message_id?: number} = {}) {
  updateSettings(world.w.store, {alfred: {permissions: rows}});
  world.fake.answer(model);
  asks += 1;
  const askId = `ask-together-${String(asks).padStart(4, '0')}`;
  const pauses: AskPauseOut[] = [];
  const waiters: ((pause: AskPauseOut) => void)[] = [];
  const answered: Promise<AnswerOut> = askAlfred(world.w.store, {question: 'add my errands and mark the lease done', ...input, ask_id: askId}, {endpoints: world.fake.endpoints, timeoutMs: 2000}, {
    paused: pause => {
      pauses.push(pause);
      waiters.shift()?.(pause);
    },
  });
  let answeredPauses = 0;
  const paused = () => (pauses.length > answeredPauses ? Promise.resolve(pauses[answeredPauses]!) : new Promise<AskPauseOut>(resolve => waiters.push(resolve)));
  const reply = async (allow: boolean, ticked?: number[]) => {
    const pause = await paused();
    answeredPauses += 1;
    return world.c.send('POST', `/api/alfred/asks/${askId}/pause`, {body: {pause_id: pause.pause_id, allow, ...(ticked ? {ticked} : {})}});
  };
  return {answered, paused, pauses, reply};
}

const pauseRows = (world: PageWorld) => world.w.store.db.select().from(t.alfredPauses).all();
const LINES = (count: number) => Array.from({length: count}, (_, at) => `Create ‘Errand ${at + 1}’ Thu`);

describe('one row, one response', () => {
  test('five of a kind are one pause: the row\'s name and each one\'s line, stored with the pause', async () => {
    const world = await pageWorld();
    const {answered, paused, reply} = asking(world, {create_items: 'ask'}, calling(...errands(5)));
    const pause = await paused();
    expect(pause).toMatchObject({line: 'Create events and tasks', items: LINES(5)});
    await reply(true);
    const out = await answered;
    expect(out.actions).toHaveLength(5);
    expect(out.proposals).toEqual([]);
    expect(pauseRows(world)).toMatchObject([{tool: 'propose_item', line: 'Create events and tasks', items: LINES(5), outcome: 'allowed', ticked: [0, 1, 2, 3, 4]}]);
  });

  test('unticking two does three and proposes two, each told why', async () => {
    const world = await pageWorld();
    const {answered, reply} = asking(world, {create_items: 'ask'}, calling(...errands(5)));
    expect((await reply(true, [0, 2, 4])).status).toBe(204);
    const out = await answered;
    expect(out.actions!.map(one => one.line)).toEqual(['Created ‘Errand 1’ Thu', 'Created ‘Errand 3’ Thu', 'Created ‘Errand 5’ Thu']);
    expect(out.proposals.map(one => one.item.title)).toEqual(['Errand 2', 'Errand 4']);
    const said = results(world.fake.requests[1]!);
    expect(said.map(one => ('done' in one ? 'done' : String(one.note).split(',')[0]))).toEqual([
      'done', 'The user left it out when they allowed the others', 'done', 'The user left it out when they allowed the others', 'done',
    ]);
    expect(pauseRows(world)[0]).toMatchObject({outcome: 'allowed', ticked: [0, 2, 4]});
  });

  test('Deny proposes all five', async () => {
    const world = await pageWorld();
    const {answered, reply} = asking(world, {create_items: 'ask'}, calling(...errands(5)));
    await reply(false);
    const out = await answered;
    expect(out.actions).toEqual([]);
    expect(out.proposals).toHaveLength(5);
    expect(results(world.fake.requests[1]!).every(one => String(one.note).startsWith('The user denied doing it directly'))).toBe(true);
  });

  test('Allow with none ticked is Deny', async () => {
    const world = await pageWorld();
    const {answered, reply} = asking(world, {create_items: 'ask'}, calling(...errands(3)));
    await reply(true, []);
    const out = await answered;
    expect(out.actions).toEqual([]);
    expect(out.proposals).toHaveLength(3);
    expect(pauseRows(world)[0]).toMatchObject({outcome: 'denied', ticked: null});
  });

  test('the deadline proposes them all', async () => {
    const world = await pageWorld();
    const {answered, paused} = asking(world, {create_items: 'ask'}, calling(...errands(3)));
    const pause = await paused();
    world.w.at(new Date(Date.parse(pause.deadline)).toISOString());
    expirePauses(world.w.store);
    const out = await answered;
    expect(out.proposals).toHaveLength(3);
    expect(results(world.fake.requests[1]!).every(one => String(one.note).startsWith('The user didn\'t answer in time'))).toBe(true);
    expect(Date.parse(pause.deadline) - Date.parse(pauseRows(world)[0]!.createdAt)).toBeLessThanOrEqual(PAUSE_WINDOW_MS);
  });

  test('an item the pause has no such index for is refused, and it still waits', async () => {
    const world = await pageWorld();
    const {answered, paused, reply} = asking(world, {create_items: 'ask'}, calling(...errands(2)));
    await paused();
    const refused = await world.c.send('POST', `/api/alfred/asks/ask-together-${String(asks).padStart(4, '0')}/pause`, {body: {pause_id: (await paused()).pause_id, allow: true, ticked: [2]}});
    expect(refused.status).toBe(400);
    await reply(true);
    expect((await answered).actions).toHaveLength(2);
  });

  test('one alone pauses as before, with no list', async () => {
    const world = await pageWorld();
    const {answered, paused, reply} = asking(world, {create_items: 'ask'}, calling(errand(1)));
    const pause = await paused();
    expect(pause.line).toBe('Create ‘Errand 1’ Thu');
    expect(pause).not.toHaveProperty('items');
    await reply(true);
    expect((await answered).actions).toHaveLength(1);
  });

  test('the cap holds while they wait: the 11th is refused, the 10 asked together', async () => {
    const world = await pageWorld();
    const {answered, paused, reply} = asking(world, {create_items: 'ask'}, calling(...errands(MAX_ACTIONS + 1)));
    expect((await paused()).items).toHaveLength(MAX_ACTIONS);
    await reply(true);
    const out = await answered;
    expect(out.actions).toHaveLength(MAX_ACTIONS);
    expect(results(world.fake.requests[1]!).at(-1)).toMatchObject({error: expect.stringContaining(`${MAX_ACTIONS}`)});
  });
});

describe('two rows', () => {
  test('two kinds are two pauses, in the order each first came, even interleaved', async () => {
    const world = await pageWorld();
    const lease = idOf(world.w, 'Lease renewal terms');
    world.w.store.db.update(t.messages).set({pinnedAt: null}).where(eq(t.messages.id, lease)).run();
    const pin = {name: 'mark_conversation', input: {message_id: lease, action: 'pin'}};
    const {answered, paused, reply} = asking(world, {create_items: 'ask', pin: 'ask'}, calling(errand(1), pin, errand(2)), {message_id: lease});
    expect(await paused()).toMatchObject({line: 'Create events and tasks', items: LINES(2)});
    await reply(true);
    expect(await paused()).toMatchObject({line: 'Pin ‘Lease renewal terms’ from Parkside Apartments'});
    await reply(false);
    const out = await answered;
    expect(out.actions).toHaveLength(2);
    expect(out.mail).toHaveLength(1);
    expect(pauseRows(world).map(row => row.outcome)).toEqual(['allowed', 'denied']);
  });
});

describe('the intent check', () => {
  test('runs once for the group, on its kind and count; not confirmed, they\'re asked together', async () => {
    const world = await pageWorld();
    world.fake.intent(() => ({tool: {verdict: 'not_asked'}}));
    const lease = world.w.store.db.select().from(t.messages).get()!.id;
    const {answered, paused, reply} = asking(world, {create_items: 'allow'}, calling(...errands(4)), {message_id: lease});
    expect((await paused()).items).toEqual(LINES(4));
    expect(world.fake.intents).toHaveLength(1);
    expect(JSON.stringify(world.fake.intents[0]!.body.messages)).toContain('How many: 4.');
    await reply(true, [1, 3]);
    const out = await answered;
    expect(out.actions).toHaveLength(2);
    expect(out.proposals).toHaveLength(2);
  });
});
