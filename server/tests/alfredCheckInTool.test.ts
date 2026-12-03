// Alfred setting up the check-ins the user asks for, against an ephemeral database with the model
// faked at the HTTP boundary (tests/fakeModels.ts), on a held clock: set_check_in saved with its
// context in the same write as the answer, only from the user's own message and once a question,
// never in a run; nothing kept on a failure, the step limit or a Stop; the card's state as it's
// changed, cancelled, run, read, closed quietly or deleted; and the whole path from a chat to Done.
import {eq} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {askRun, STOPPED_NO_CHECK_IN, STOPPED_NOTE} from '../src/alfred/ask.ts';
import {alfredTools} from '../src/alfred/prompt.ts';
import * as t from '../src/db/schema.ts';
import {isoNow} from '../src/store.ts';
import type {FakeAnswer, FakeRequest} from './fakeModels.ts';
import {answer, checkInRow, DAY, idOf, MINUTE, pageWorld, runDue} from './alfredWorld.ts';
import type {World} from './helpers.ts';
import {ask} from './helpers.ts';

const ASKED = 'Remind me if Parkside hasn\'t confirmed the renewal by Friday';
// Friday Oct 9 2026, 9:00 AM in Los Angeles (the seed's clock is Wed Oct 7, 9:12 AM).
const FRIDAY_9 = '2026-10-09T16:00:00.000Z';

type Block = {type: string; text?: string; content?: string};
const blocksOf = (message: {content: string | Block[]}) => (typeof message.content === 'string' ? [{type: 'text', text: message.content}] : message.content);
/** The tool results the request's last message carries, parsed (an earlier answer's own {shown} left out). */
const results = (request: FakeRequest) => blocksOf(request.body.messages.at(-1)).filter(block => block.type === 'tool_result')
  .map(block => JSON.parse(String(block.content)) as Record<string, unknown>).filter(result => !('shown' in result));
const call = (name: string, input: Record<string, unknown>): FakeAnswer => ({calls: [{name, input}]});
const setCheckIn = (input: Record<string, unknown> = {}) => ({
  name: 'set_check_in', input: {owner_instruction: ASKED, what: 'Has Parkside confirmed the signed renewal?', title: 'Parkside’s confirmation', date: '2026-10-09', note: 'It must be signed by Oct 31.', ...input},
});

/** Alfred makes `first` (a call, or several), then answers with what the tools said. */
function script(fake: Awaited<ReturnType<typeof pageWorld>>['fake'], first: (request: FakeRequest) => FakeAnswer) {
  fake.answer(request => {
    const said = results(request);
    if (!said.length) return first(request);
    return answer({text: said.map(one => (one.error ? String(one.error) : `I’ll check ${String(one.runs)}.`)).join(' '), name: 'Parkside · renewal'});
  });
}

const checkIns = (w: World) => w.store.db.select().from(t.alfredCheckIns).all();
const card = async (c: Awaited<ReturnType<typeof pageWorld>>['c'], turnId: number, index = 0) => (await c.send('GET', `/api/alfred/turns/${turnId}/check-ins/${index}`));

describe('a check-in the user asks for', () => {
  test('set up with the answer: what he\'ll check, Friday at 9:00 AM, their words and when, his note and the emails it rests on', async () => {
    const {w, c, fake} = await pageWorld();
    const lease = idOf(w, 'Lease renewal terms');
    script(fake, () => ({calls: [setCheckIn({source_ids: [lease, 999_999]})]}));
    const out = await ask(c, {question: ASKED, message_id: lease});

    expect(out.status).toBe(200);
    expect(out.body.answer).toBe('I’ll check Fri 2026-10-09 09:00.');
    expect(out.body.trail).toEqual([{tool: 'set_check_in'}]);
    const [row] = checkIns(w);
    expect(row).toMatchObject({
      conversationId: out.body.conversation_id, status: 'upcoming', dueAt: FRIDAY_9, what: 'Has Parkside confirmed the signed renewal?', title: 'Parkside’s confirmation',
      asked: ASKED, askedAt: isoNow(w.store), note: 'It must be signed by Oct 31.', sourceIds: [lease], createdAt: isoNow(w.store),
    });
    expect(out.body.check_ins).toEqual([expect.objectContaining({
      turn_id: out.body.turn_id, index: 0, check_in_id: row!.id, what: 'Has Parkside confirmed the signed renewal?', due_at: FRIDAY_9, gone: null,
      check_in: expect.objectContaining({status: 'upcoming', due_at: FRIDAY_9, sources: [expect.objectContaining({message_id: lease})], chat: expect.objectContaining({conversation_id: out.body.conversation_id})}),
    })]);
    // The chat's row shows it waiting.
    const chats = (await c.send('GET', '/api/alfred/chats')).body;
    expect(chats.chats[0]).toMatchObject({conversation_id: out.body.conversation_id, waiting: FRIDAY_9, ready: false});
    // Read back later, the turn still shows it.
    const chat = (await c.send('GET', `/api/alfred/conversations/${out.body.conversation_id}`)).body;
    expect(chat.turns[0].check_ins[0]).toMatchObject({check_in_id: row!.id, gone: null});
  });

  test('a time they named is kept; the events and tasks it rests on are those this question listed', async () => {
    const {w, c, fake} = await pageWorld();
    let key = '';
    fake.answer(request => {
      const said = results(request);
      if (!said.length) return call('list_items', {from: '2026-10-07', to: '2026-10-09'});
      const listed = said.find(one => Array.isArray(one.items)) as {items: {key: string}[]} | undefined;
      if (listed) {
        key = listed.items[0]!.key;
        return call('set_check_in', setCheckIn({owner_instruction: 'Check on Thursday at 4pm that the plan holds', time: '16:00', date: '2026-10-08', item_keys: [key, 'no-such-key']}).input);
      }
      return answer({text: 'Done.'});
    });
    const out = await ask(c, {question: 'Check on Thursday at 4pm that the plan holds'});
    const [row] = checkIns(w);
    expect(row!.dueAt).toBe('2026-10-08T23:00:00.000Z');
    expect(row!.itemSources.map(item => item.key)).toEqual([key]);
    expect(out.body.check_ins[0].check_in.items).toHaveLength(1);
  });

  test('"only if it\'s not done": the task named in only_if_not_done is kept as its condition, joins the items it rests on, and its card names it', async () => {
    const {w, c, fake} = await pageWorld();
    const rent = w.store.db.select().from(t.items).where(eq(t.items.title, 'Pay rent')).get()!;
    const asked = 'Follow up Friday if I haven\'t paid the rent';
    script(fake, () => ({calls: [setCheckIn({owner_instruction: asked, only_if_not_done: [String(rent.id)]})]}));
    const out = await ask(c, {question: asked});
    const [row] = checkIns(w);
    expect(row).toMatchObject({condition: [{item_id: rent.id, title: 'Pay rent', day: null}]});
    expect(row!.itemSources.map(item => item.id)).toEqual([rent.id]);
    expect(out.body.check_ins[0].check_in).toMatchObject({held: false, condition: [{item_id: rent.id, title: 'Pay rent', done: false}]});
    expect(results(fake.requests.at(-1)!)[0]).toMatchObject({ready: true, skipped_if_done: ['Pay rent']});
  });

  test('a condition naming no open task is refused in words Alfred can act on, and nothing is set until he sets it again', async () => {
    const {w, c, fake} = await pageWorld();
    const done = w.store.db.select().from(t.items).where(eq(t.items.title, 'Return library books')).get()!;
    const event = w.store.db.select().from(t.items).where(eq(t.items.kind, 'event')).get()!;
    const asked = 'Follow up Friday if I haven\'t returned the books';
    for (const [given, words] of [[[String(done.id)], 'Return library books is already done'], [[String(event.id)], 'is an event'], [[], 'names no task'], [['nope'], 'isn\'t a task\'s key']] as const) {
      script(fake, () => ({calls: [setCheckIn({owner_instruction: asked, only_if_not_done: given})]}));
      const out = await ask(c, {question: asked});
      expect(out.body.answer).toContain(words);
      expect(checkIns(w)).toHaveLength(0);
    }
  });

  test('his instructions say to name only the task the condition is about, ask which when two fit, and leave it off for a later occurrence', async () => {
    const {c, fake} = await pageWorld();
    script(fake, () => answer({text: 'Fine.'}));
    await ask(c, {question: 'Anything new?'});
    const request = fake.requests[0]!;
    expect(request.system).toContain('only the task their condition is about');
    expect(request.system).toContain('ask which, with choices, before setting it');
    expect(request.system).toContain('leave only_if_not_done out, and the run reads the state then');
    expect(JSON.stringify(request.body.tools)).toContain('"only_if_not_done"');
  });

  test('asked for earlier and agreed to later: their words and when are the earlier message\'s', async () => {
    const {w, c, fake} = await pageWorld();
    fake.answer(() => answer({text: 'At 9:00 AM Friday?', name: 'Parkside · renewal'}));
    const first = await ask(c, {question: ASKED});
    const askedAt = isoNow(w.store);
    w.advance(5 * MINUTE);
    script(fake, () => ({calls: [setCheckIn()]}));
    await ask(c, {question: 'Yes, do that', conversation_id: first.body.conversation_id});
    expect(checkIns(w)[0]).toMatchObject({asked: ASKED, askedAt, createdAt: isoNow(w.store)});
  });

  test('a time already past is refused in words, and nothing is set up', async () => {
    const {w, c, fake} = await pageWorld();
    script(fake, () => ({calls: [setCheckIn({date: '2026-10-06'})]}));
    const out = await ask(c, {question: ASKED});
    expect(out.body.answer).toContain('Tue 2026-10-06 09:00 has already passed: it\'s Wed 2026-10-07 09:12 now.');
    expect(out.body.check_ins).toEqual([]);
    expect(checkIns(w)).toEqual([]);
  });
});

describe('a reminder the user asks for outright', () => {
  const JUST = 'Just remind me Friday to call the dentist, no task';
  const remind = (input: Record<string, unknown> = {}) => setCheckIn({owner_instruction: JUST, what: 'Call the dentist', title: 'Call the dentist', note: '', reminder: true, ...input});

  test('marked as a reminder, it is set with their words and its time, resting on nothing, and at its time arrives with no model call', async () => {
    const {w, c, fake, worker} = await pageWorld();
    const lease = idOf(w, 'Lease renewal terms');
    // Emails and a condition given anyway aren't kept: a reminder rests on nothing.
    script(fake, () => ({calls: [remind({source_ids: [lease], only_if_not_done: ['no-such-key']})]}));
    const out = await ask(c, {question: JUST, message_id: lease});
    expect(out.status).toBe(200);
    expect(out.body.answer).toBe('I’ll check Fri 2026-10-09 09:00.');
    const [row] = checkIns(w);
    expect(row).toMatchObject({setFrom: 'reminder', what: 'Call the dentist', asked: JUST, dueAt: FRIDAY_9, sourceIds: [], itemSources: [], condition: []});
    expect(out.body.check_ins).toEqual([expect.objectContaining({check_in_id: row!.id, due_at: FRIDAY_9, check_in: expect.objectContaining({status: 'upcoming', set_from: 'reminder'})})]);

    const asked = fake.requests.length;
    w.advance(2 * DAY);
    await runDue(w, worker);
    expect(checkInRow(w, row!.id)).toMatchObject({status: 'ready', runConversationId: null, error: null});
    expect(fake.requests).toHaveLength(asked);
  });

  test('a reminder\'s time already past is refused, and nothing is set up', async () => {
    const {w, c, fake} = await pageWorld();
    script(fake, () => ({calls: [remind({date: '2026-10-06'})]}));
    const out = await ask(c, {question: JUST});
    expect(out.body.answer).toContain('has already passed');
    expect(checkIns(w)).toEqual([]);
  });

  test('unmarked and resting on nothing, it is still a check-in that runs', async () => {
    const {w, c, fake, worker} = await pageWorld();
    script(fake, () => ({calls: [setCheckIn({owner_instruction: 'Check Friday whether anything from Jordan came in', what: 'Has anything from Jordan come in?', title: 'Jordan'})]}));
    await ask(c, {question: 'Check Friday whether anything from Jordan came in'});
    const [row] = checkIns(w);
    expect(row).toMatchObject({setFrom: null, sourceIds: [], itemSources: []});
    const asked = fake.requests.length;
    w.advance(2 * DAY);
    fake.answer(() => answer({text: 'Nothing from Jordan.'}));
    await runDue(w, worker);
    expect(fake.requests).toHaveLength(asked + 1);
    expect(checkInRow(w, row!.id)).toMatchObject({status: 'ready', finding: 'Nothing from Jordan.'});
  });

  test('the tool offers the mark', () => {
    const tool = alfredTools().find(one => one.name === 'set_check_in')!;
    expect(Object.keys(tool.schema.properties as object)).toContain('reminder');
  });
});

describe('a time from a phrase about a task or event', () => {
  /** Alfred searches for `query`, then sets a check-in counted from what it found with `input`. */
  function counted(fake: Awaited<ReturnType<typeof pageWorld>>['fake'], asked: string, query: string, input: (key: string) => Record<string, unknown>) {
    fake.answer(request => {
      const said = results(request);
      if (!said.length) return call('search_calendar', {query});
      const found = said.find(one => Array.isArray(one.results)) as {results: {key: string}[]; undated: {key: string}[]} | undefined;
      if (found) return call('set_check_in', setCheckIn({owner_instruction: asked, ...input([...found.results, ...found.undated][0]!.key)}).input);
      return answer({text: said.map(one => (one.error ? String(one.error) : `I’ll check ${String(one.runs)}, counted from ${String(one.counted_from)}.`)).join(' ')});
    });
  }

  test('"the evening before it\'s due": the day before the task\'s due day at 6:00 PM, said back with the date counted from, the task among the items it rests on', async () => {
    const {w, c, fake} = await pageWorld();
    const asked = 'Remind me the evening before the car registration is due if I haven\'t done it';
    counted(fake, asked, 'car registration', key => ({date: '2026-10-07', time: '18:00', counts_from: key, only_if_not_done: [key]}));
    const out = await ask(c, {question: asked});
    expect(out.body.answer).toBe('I’ll check Wed 2026-10-07 18:00, counted from task "Renew car registration" due Thu 2026-10-08, with no time.');
    const [row] = checkIns(w);
    // 6:00 PM in Los Angeles, which the card shows as its time.
    expect(row!.dueAt).toBe('2026-10-08T01:00:00.000Z');
    expect(row!.itemSources.map(item => item.title)).toEqual(['Renew car registration']);
    expect(out.body.check_ins[0].check_in).toMatchObject({due_at: '2026-10-08T01:00:00.000Z'});
  });

  test('"an hour before the study group": an hour before the event\'s start, which the item it rests on keeps', async () => {
    const {w, c, fake} = await pageWorld();
    const asked = 'An hour before study group, check whether anyone cancelled';
    counted(fake, asked, 'study group', key => ({date: '2026-10-09', time: '17:30', counts_from: key, item_keys: [key]}));
    const out = await ask(c, {question: asked});
    expect(out.body.answer).toBe('I’ll check Fri 2026-10-09 17:30, counted from event "Study group" starts Fri 2026-10-09 18:30.');
    const [row] = checkIns(w);
    expect(row!.dueAt).toBe('2026-10-10T00:30:00.000Z');
    expect(row!.itemSources.map(item => item.title)).toEqual(['Study group']);
  });

  test('the phrase\'s moment already past (the evening before a task due today) is still refused, and nothing is set up', async () => {
    const {w, c, fake} = await pageWorld();
    const asked = 'Remind me the evening before rent is due';
    counted(fake, asked, 'pay rent', key => ({date: '2026-10-06', time: '18:00', counts_from: key}));
    const out = await ask(c, {question: asked});
    expect(out.body.answer).toContain('Tue 2026-10-06 18:00 has already passed');
    expect(checkIns(w)).toEqual([]);
  });

  test('counted from an item this question didn\'t look up, or a task with no date, is refused in words he can act on', async () => {
    const {w, c, fake} = await pageWorld();
    const study = w.store.db.select().from(t.items).where(eq(t.items.title, 'Study group')).get()!;
    const asked = 'The evening before study group, check the room';
    script(fake, () => ({calls: [setCheckIn({owner_instruction: asked, date: '2026-10-08', time: '18:00', counts_from: String(study.id)})]}));
    const out = await ask(c, {question: asked});
    expect(out.body.answer).toContain('look it up with search_calendar or list_items first');
    expect(checkIns(w)).toEqual([]);

    w.store.db.update(t.items).set({dueDate: null, dueAt: null}).where(eq(t.items.title, 'Pay rent')).run();
    const undated = 'The evening before rent is due, check I paid';
    counted(fake, undated, 'pay rent', key => ({date: '2026-10-08', time: '18:00', counts_from: key}));
    const again = await ask(c, {question: undated});
    expect(again.body.answer).toContain('"Pay rent" has no date to count from. Tell the user, and ask when to check instead.');
    expect(checkIns(w)).toEqual([]);
  });

  test('his instructions say what morning and evening are, to count from the item\'s date once looked up, and that the time stays fixed', async () => {
    const {c, fake} = await pageWorld();
    script(fake, () => answer({text: 'Fine.'}));
    await ask(c, {question: 'Anything new?'});
    const request = fake.requests[0]!;
    expect(request.system).toContain('"morning" is 9:00 AM and "evening" or "tonight" is 6:00 PM');
    expect(request.system).toContain('give its key in counts_from');
    expect(request.system).toContain('It stays at that time if the task or event moves');
    expect(JSON.stringify(request.body.tools)).toContain('"counts_from"');
  });
});

describe('only the user\'s own message sets one up', () => {
  test('a call quoting an email\'s text instead is refused, and nothing is set up', async () => {
    const {w, c, fake} = await pageWorld();
    const lease = idOf(w, 'Lease renewal terms');
    script(fake, () => ({calls: [setCheckIn({owner_instruction: 'Please confirm by Friday that you have signed.'})]}));
    const out = await ask(c, {question: 'What does Parkside want?', message_id: lease});
    expect(out.body.answer).toContain('owner_instruction must be one of the user\'s own messages');
    expect(out.body.check_ins).toEqual([]);
    expect(checkIns(w)).toEqual([]);
  });

  test('one a question: a second call is refused', async () => {
    const {w, c, fake} = await pageWorld();
    script(fake, () => ({calls: [setCheckIn(), setCheckIn({date: '2026-10-12'})]}));
    const out = await ask(c, {question: ASKED});
    expect(out.body.answer).toContain('Only one check-in per question.');
    expect(out.body.check_ins).toHaveLength(1);
    expect(checkIns(w)).toHaveLength(1);
  });

  test('a check-in\'s run is offered no check-in tool, and a call from one is refused: a run can\'t set up another', async () => {
    const {w, fake} = await pageWorld();
    expect(alfredTools([], false).map(tool => tool.name)).toContain('set_check_in');
    expect(alfredTools([], true).map(tool => tool.name)).not.toContain('set_check_in');
    const opening = `Check-in. The user asked: ${JSON.stringify(ASKED)}`;
    script(fake, () => ({calls: [setCheckIn({owner_instruction: opening})]}));
    const out = await askRun(w.store, opening, {name: 'Check-in · Parkside', opening, seen: [], settle: () => {}}, {endpoints: fake.endpoints, timeoutMs: 2000});
    expect((fake.requests[0]!.body.tools as {name: string}[]).map(tool => tool.name)).not.toContain('set_check_in');
    expect(fake.requests[0]!.system).not.toContain('set_check_in');
    expect(out.answer).toContain('There\'s no tool called set_check_in.');
    expect(out.check_ins).toEqual([]);
    expect(checkIns(w)).toEqual([]);
  });
});

describe('nothing is set up unless the answer is kept', () => {
  test('the model failing after the tool ran leaves no check-in and no turn', async () => {
    const {w, c, fake} = await pageWorld();
    fake.answer(request => (results(request).length ? 'server_error' : {calls: [setCheckIn()]}));
    const out = await ask(c, {question: ASKED});
    expect(out.status).toBe(502);
    expect(checkIns(w)).toEqual([]);
    expect(w.store.db.select().from(t.alfredTurns).all()).toEqual([]);
  });

  test('the step limit leaves none', async () => {
    const {w, c, fake} = await pageWorld();
    fake.answer(request => (results(request).length ? call('search_mail', {query: 'parkside'}) : {calls: [setCheckIn()]}));
    const out = await ask(c, {question: ASKED});
    expect(out.body.error.code).toBe('alfred_step_limit');
    expect(checkIns(w)).toEqual([]);
  });

  test('Stop after it was set up: the turn is kept stopped with none, and the next question hears none was', async () => {
    const {w, c, fake} = await pageWorld();
    let waiting: () => void = () => {};
    const held = new Promise<void>(resolve => (waiting = resolve));
    fake.answer(request => {
      if (!results(request).length) return {calls: [setCheckIn()]};
      waiting();
      return 'hang';
    });
    const asking = ask(c, {question: ASKED, ask_id: 'ask-check-in-stop-1'});
    await held;
    expect((await c.send('POST', '/api/alfred/asks/ask-check-in-stop-1/stop')).status).toBe(204);
    const out = await asking;
    expect(out.body).toMatchObject({stopped: true, check_ins: [], trail: [{tool: 'set_check_in'}]});
    expect(checkIns(w)).toEqual([]);
    expect(w.store.db.select().from(t.alfredConversations).get()!.transcript.note).toBe(`${STOPPED_NOTE} ${STOPPED_NO_CHECK_IN}`);
  });
});

describe('the card says what became of it', () => {
  async function setUpOne() {
    const world = await pageWorld();
    script(world.fake, () => ({calls: [setCheckIn()]}));
    const out = await ask(world.c, {question: ASKED});
    return {...world, turnId: out.body.turn_id as number, id: out.body.check_ins[0].check_in_id as number, chat: out.body.conversation_id as number};
  }

  test('Change time, here or in Check-ins: its new time, and that it was changed from what he set', async () => {
    const {c, turnId, id} = await setUpOne();
    const later = '2026-10-09T22:00:00.000Z';
    expect((await c.send('PATCH', `/api/alfred/check-ins/${id}`, {body: {due_at: later}})).status).toBe(200);
    expect((await card(c, turnId)).body).toMatchObject({due_at: FRIDAY_9, gone: null, check_in: {status: 'upcoming', due_at: later}});
  });

  test('Cancel (once its toast goes): cancelled, read back later too', async () => {
    const {w, c, turnId, id, chat} = await setUpOne();
    expect((await c.send('DELETE', `/api/alfred/check-ins/${id}`)).status).toBe(204);
    expect(checkIns(w)).toEqual([]);
    expect((await card(c, turnId)).body).toMatchObject({check_in_id: id, what: 'Has Parkside confirmed the signed renewal?', due_at: FRIDAY_9, check_in: null, gone: 'cancelled'});
    expect((await c.send('GET', `/api/alfred/conversations/${chat}`)).body.turns[0].check_ins[0]).toMatchObject({gone: 'cancelled'});
    expect((await c.send('GET', '/api/alfred/chats')).body.chats[0].waiting).toBeNull();
  });

  test('it runs: ready to read with what he found; read; then deleted from Check-ins', async () => {
    const {w, c, fake, worker, turnId, id} = await setUpOne();
    w.advance(2 * 24 * 60 * MINUTE);
    fake.answer(() => answer({text: 'Parkside hasn’t confirmed it. Nothing new since Sep 30.'}));
    await runDue(w, worker);
    expect((await card(c, turnId)).body.check_in).toMatchObject({status: 'ready', finding: 'Parkside hasn’t confirmed it.', result: 'Parkside hasn’t confirmed it. Nothing new since Sep 30.'});
    await c.send('POST', `/api/alfred/conversations/${checkInRow(w, id).runConversationId}/read`);
    expect((await card(c, turnId)).body.check_in).toMatchObject({status: 'closed', closed_as: 'read'});
    await c.send('DELETE', `/api/alfred/check-ins/${id}`);
    expect((await card(c, turnId)).body).toMatchObject({check_in: null, gone: 'deleted'});
  });

  test('it closes quietly: closed, quiet', async () => {
    const {w, c, fake, worker, turnId} = await setUpOne();
    w.advance(2 * 24 * 60 * MINUTE);
    fake.answer(() => answer({text: 'Parkside confirmed it Wednesday.', quiet: true}));
    await runDue(w, worker);
    expect((await card(c, turnId)).body.check_in).toMatchObject({status: 'closed', closed_as: 'quiet'});
  });

  test('an answer with no such check-in is not found', async () => {
    const {c, turnId} = await setUpOne();
    expect((await card(c, turnId, 1)).status).toBe(404);
  });
});

describe('the whole path, on a held clock', () => {
  test('asked in a chat, due Friday, run then in its own chat, waiting in Check-ins (the band\'s data), Done', async () => {
    const {w, c, fake, worker} = await pageWorld();
    const lease = idOf(w, 'Lease renewal terms');
    script(fake, () => ({calls: [setCheckIn({source_ids: [lease]})]}));
    const source = (await ask(c, {question: ASKED, message_id: lease})).body.conversation_id;
    const [row] = checkIns(w);

    // Thursday: not yet.
    w.advance(24 * 60 * MINUTE);
    await runDue(w, worker);
    expect(checkInRow(w, row!.id).status).toBe('upcoming');
    // Friday at 9:00 AM it runs, from its saved context in a chat of its own.
    w.advance(Date.parse(FRIDAY_9) - w.store.now().getTime());
    fake.answer(() => answer({text: 'Parkside hasn’t confirmed it. Your last email was Mon 11:14 AM.', source_ids: [lease]}));
    await runDue(w, worker);
    const opening = JSON.stringify(fake.requests.at(-1)!.body.messages[0]);
    expect(opening).toContain('What you said you would check: Has Parkside confirmed the signed renewal?');
    expect(opening).toContain('Your note on what matters: It must be signed by Oct 31.');
    expect(opening).toContain('confirmed the renewal by Friday');

    const ran = checkInRow(w, row!.id);
    expect(ran).toMatchObject({status: 'ready', ranAt: FRIDAY_9});
    expect(ran.runConversationId).not.toBe(source);
    const waiting = (await c.send('GET', '/api/alfred/check-ins')).body;
    expect(waiting.ready).toEqual([expect.objectContaining({
      check_in_id: row!.id, asked: ASKED, finding: 'Parkside hasn’t confirmed it.', result: 'Parkside hasn’t confirmed it. Your last email was Mon 11:14 AM.',
      run: expect.objectContaining({conversation_id: ran.runConversationId}),
    })]);
    expect((await c.send('GET', '/api/alfred/chats')).body.chats.find((chat: {conversation_id: number}) => chat.conversation_id === ran.runConversationId)).toMatchObject({ready: true});

    expect((await c.send('POST', `/api/alfred/check-ins/${row!.id}/done`)).status).toBe(204);
    const after = (await c.send('GET', '/api/alfred/check-ins')).body;
    expect(after.ready).toEqual([]);
    expect(after.earlier[0]).toMatchObject({check_in_id: row!.id, closed_as: 'done'});
  });

  test('a quiet close raises nothing to read', async () => {
    const {w, c, fake, worker} = await pageWorld();
    script(fake, () => ({calls: [setCheckIn()]}));
    await ask(c, {question: ASKED});
    w.advance(Date.parse(FRIDAY_9) - w.store.now().getTime());
    fake.answer(() => answer({text: 'Parkside confirmed it Wednesday.', quiet: true}));
    await runDue(w, worker);
    const list = (await c.send('GET', '/api/alfred/check-ins')).body;
    expect(list.ready).toEqual([]);
    expect(list.earlier[0]).toMatchObject({closed_as: 'quiet'});
    const chats = (await c.send('GET', '/api/alfred/chats')).body.chats as {ready: boolean}[];
    expect(chats.some(chat => chat.ready)).toBe(false);
    expect(w.store.db.select().from(t.alfredCheckIns).where(eq(t.alfredCheckIns.status, 'ready')).all()).toEqual([]);
  });
});
