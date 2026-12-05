// Alfred creating and changing events and tasks himself, as Settings › Alfred's two action rows say,
// over the seed with the model faked at the HTTP boundary (tests/fakeModels.ts) and the clock held.
// Deny (the default) proposes, as before the rows; Ask pauses and a denial or the deadline falls
// back to the proposal; Always allow does it, after the intent check in a chat that has read mail. A
// change to a repeating event or task always asks. What he did goes through the command layer with
// its record in one write, shows in his answer with its command's state and Undo, and stays done
// on a stopped or failed answer. A question takes up to 10, proposals counted, and the call that
// resumes him after a pause isn't counted against the step limit.
import type {AnswerOut, AskPauseOut, ProposalOut} from '@setpoint/shared';
import {and, eq} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {act, actionLine, createInputOf, keepCutOff, MAX_ACTIONS} from '../src/alfred/acting.ts';
import {askAlfred, MAX_STEPS, stopAlfred} from '../src/alfred/ask.ts';
import {PAUSE_WINDOW_MS, expirePauses} from '../src/alfred/pauses.ts';
import {permitsOf} from '../src/alfred/permissions.ts';
import {alfredSystem, alfredTools} from '../src/alfred/prompt.ts';
import {confirmCommand, failCommand} from '../src/commands/index.ts';
import {updateItem} from '../src/commands/items.ts';
import * as t from '../src/db/schema.ts';
import {updateSettings} from '../src/settings.ts';
import {DEFAULT_SETTINGS} from '@setpoint/shared';
import type {FakeAnswer, FakeRequest} from './fakeModels.ts';
import {answer, pageWorld} from './alfredWorld.ts';

type PageWorld = Awaited<ReturnType<typeof pageWorld>>;
const DENTIST = {name: 'propose_item', input: {kind: 'event', title: 'Dentist', date: '2026-10-13', start_time: '15:00'}};
const ADD_DENTIST = 'add dentist Tuesday at 3';
let asks = 0;

type Block = {type: string; content?: string; is_error?: boolean};
/** The tool results this request's last message carries, parsed (an earlier answer's own {shown} left out). */
const results = (request: FakeRequest) => {
  const content = (request.body.messages as {content: string | Block[]}[]).at(-1)!.content;
  return (typeof content === 'string' ? [] : content).filter(block => block.type === 'tool_result')
    .map(block => JSON.parse(String(block.content)) as Record<string, unknown>).filter(result => !('shown' in result));
};

/** Alfred: he makes the calls given, then answers. */
const calling = (...calls: {name: string; input: unknown}[]) => (request: FakeRequest): FakeAnswer => (results(request).length ? answer({text: 'Done.', name: 'Dentist'}) : {calls});

/** The rows given, set; a question asked as the page asks it, its pauses heard. */
function asking(world: PageWorld, rows: Record<string, 'allow' | 'ask' | 'deny'>, model: (request: FakeRequest) => FakeAnswer, input: {question?: string; message_id?: number; conversation_id?: number} = {}) {
  updateSettings(world.w.store, {alfred: {permissions: rows}});
  world.fake.answer(model);
  asks += 1;
  const askId = `ask-acting-${String(asks).padStart(4, '0')}`;
  const pauses: AskPauseOut[] = [];
  const waiters: ((pause: AskPauseOut) => void)[] = [];
  const answered: Promise<AnswerOut> = askAlfred(world.w.store, {question: ADD_DENTIST, ...input, ask_id: askId}, {endpoints: world.fake.endpoints, timeoutMs: 2000}, {
    paused: pause => {
      pauses.push(pause);
      waiters.shift()?.(pause);
    },
  });
  /** The next pause, once raised. */
  const paused = () => (pauses.length > answeredPauses ? Promise.resolve(pauses[answeredPauses]!) : new Promise<AskPauseOut>(resolve => waiters.push(resolve)));
  let answeredPauses = 0;
  const reply = async (allow: boolean) => {
    const pause = await paused();
    answeredPauses += 1;
    return world.c.send('POST', `/api/alfred/asks/${askId}/pause`, {body: {pause_id: pause.pause_id, allow}});
  };
  return {answered, paused, pauses, reply, askId};
}

const commands = (world: PageWorld) => world.w.store.db.select().from(t.commands).all();
const actionRows = (world: PageWorld) => world.w.store.db.select().from(t.alfredActions).all();
const itemNamed = (world: PageWorld, title: string) => world.w.store.db.select().from(t.items).where(and(eq(t.items.title, title), eq(t.items.cancelled, false))).all();
const dinner = (world: PageWorld) => world.w.store.db.select().from(t.items).where(eq(t.items.title, 'Dinner with Sam')).get()!;
const moveDinner = (world: PageWorld) => ({name: 'propose_change', input: {key: String(dinner(world).id), date: '2026-10-10'}});

const withRows = (rows: Record<string, 'allow' | 'ask' | 'deny'>) => ({...DEFAULT_SETTINGS, alfred: {...DEFAULT_SETTINGS.alfred, permissions: rows}});

describe('the rows', () => {
  test.each<[Record<string, 'allow' | 'ask' | 'deny'>, string, string]>([
    [{}, 'propose', 'propose'],
    [{create_items: 'allow'}, 'act', 'propose'],
    [{create_items: 'ask', change_items: 'allow'}, 'ask', 'act'],
    [{create_items: 'deny', change_items: 'ask'}, 'propose', 'ask'],
  ])('%o: a create %s, a change %s', (rows, create, change) => {
    const permits = permitsOf(withRows(rows));
    expect(permits.acting.get('propose_item')?.mode ?? 'propose').toBe(create);
    expect(permits.acting.get('propose_change')?.mode ?? 'propose').toBe(change);
    // An action row is never off: its tools stay, and the prompt names nothing turned off.
    expect(permits.off).toEqual([]);
    expect(alfredTools([], false, permits).map(tool => tool.name)).toEqual(expect.arrayContaining(['propose_item', 'propose_change']));
  });

  test('with both rows Deny the prompt and tools are as before them; allowed, they say a call may be done and the result says which', () => {
    const before = alfredSystem('2026-10-07', 'America/Los_Angeles', [], [], null, permitsOf(withRows({})));
    expect(before).toContain('You can\'t change anything');
    expect(before).toContain('never say anything was created or changed');
    expect(alfredTools([], false, permitsOf(withRows({}))).find(tool => tool.name === 'propose_item')!.description).toContain('Nothing is created.');
    const acting = alfredSystem('2026-10-07', 'America/Los_Angeles', [], [], null, permitsOf(withRows({create_items: 'allow'})));
    expect(acting).not.toContain('You can\'t change anything');
    expect(acting).not.toContain('never say anything was created or changed');
    expect(acting).toContain('Say it was created or changed only when the result says done.');
    expect(alfredTools([], false, permitsOf(withRows({create_items: 'allow'}))).find(tool => tool.name === 'propose_item')!.description).toContain('the result says which');
    // A check-in's run never acts.
    expect(alfredSystem('2026-10-07', 'America/Los_Angeles', [], [], 'Run guide.', permitsOf(withRows({create_items: 'allow'})))).toContain('You can\'t change anything');
  });
});

describe('a create', () => {
  test('Deny (the default): proposed, as before the rows; nothing is created or recorded', async () => {
    const world = await pageWorld();
    const {answered} = asking(world, {}, calling(DENTIST));
    const out = await answered;
    expect(out.proposals).toMatchObject([{kind: 'event', item: {title: 'Dentist', starts_at: '2026-10-13T22:00:00.000Z'}}]);
    expect(out.actions).toEqual([]);
    expect(out.trail).toEqual([{tool: 'propose_item', kind: 'event'}]);
    expect(results(world.fake.requests[1]!)).toEqual([{ready: true, title: 'Dentist', conflict: expect.any(String)}]);
    expect(commands(world)).toEqual([]);
    expect(actionRows(world)).toEqual([]);
  });

  test('Always allow in a chat that hasn\'t read mail: created through the command layer at once, recorded with it, shown with its line and pending command; no check is asked', async () => {
    const world = await pageWorld();
    const {answered} = asking(world, {create_items: 'allow'}, calling(DENTIST));
    const out = await answered;
    expect(out.proposals).toEqual([]);
    const [row] = itemNamed(world, 'Dentist').filter(item => item.startsAt === '2026-10-13T22:00:00.000Z');
    expect(row).toBeDefined();
    expect(commands(world)).toMatchObject([{kind: 'item_create', target: 'item', targetId: row!.id, state: 'pending'}]);
    expect(out.actions).toEqual([{
      action_id: expect.any(Number), kind: 'create', item_kind: 'event', item_id: row!.id, line: 'Created ‘Dentist’ Tue at 3:00 PM',
      command: expect.objectContaining({kind: 'item_create', state: 'pending'}), undo: 'waiting', undo_command: null,
    }]);
    expect(out.trail).toEqual([{tool: 'acted', kind: 'create', item_kind: 'event', line: 'Created ‘Dentist’ Tue at 3:00 PM'}]);
    expect(results(world.fake.requests[1]!)).toEqual([{done: true, did: 'Created ‘Dentist’ Tue at 3:00 PM', note: expect.stringContaining('It\'s done')}]);
    expect(actionRows(world)).toMatchObject([{turnId: out.turn_id, conversationId: out.conversation_id, commandId: commands(world)[0]!.id, question: ADD_DENTIST}]);
    expect(world.fake.intents).toEqual([]);
  });

  test('Ask: he pauses with what he\'d do; Allow creates it and he carries on', async () => {
    const world = await pageWorld();
    const {answered, paused, reply} = asking(world, {create_items: 'ask'}, calling(DENTIST));
    expect((await paused()).line).toBe('Create ‘Dentist’ Tue at 3:00 PM');
    expect(commands(world)).toEqual([]);
    await reply(true);
    const out = await answered;
    expect(out.actions).toMatchObject([{kind: 'create', line: 'Created ‘Dentist’ Tue at 3:00 PM'}]);
    expect(out.proposals).toEqual([]);
  });

  test.each<[string, boolean]>([['Deny', true], ['the deadline', false]])('Ask, then %s: it falls back to the proposal, and his result says so', async (_, denied) => {
    const world = await pageWorld();
    const {answered, paused, reply} = asking(world, {create_items: 'ask'}, calling(DENTIST));
    await paused();
    if (denied) await reply(false);
    else {
      world.w.advance(PAUSE_WINDOW_MS);
      expirePauses(world.w.store);
    }
    const out = await answered;
    expect(out.actions).toEqual([]);
    expect(out.proposals).toMatchObject([{item: {title: 'Dentist'}}]);
    expect(commands(world)).toEqual([]);
    expect(results(world.fake.requests[1]!)[0]).toMatchObject({ready: true, note: expect.stringContaining(denied ? 'The user denied doing it directly' : 'didn\'t answer in time')});
  });

  test('an event he can\'t create as it stands (no day) is proposed for the user to finish', async () => {
    const world = await pageWorld();
    const {answered} = asking(world, {create_items: 'allow'}, calling({name: 'propose_item', input: {kind: 'event', title: 'Dentist'}}));
    const out = await answered;
    expect(out.actions).toEqual([]);
    expect(out.proposals).toHaveLength(1);
    expect(commands(world)).toEqual([]);
  });

  test('a task: what Create would send, made in Todoist', async () => {
    const world = await pageWorld();
    const {answered} = asking(world, {create_items: 'allow'}, calling({name: 'propose_item', input: {kind: 'task', title: 'Call the bank', date: '2026-10-08'}}));
    const out = await answered;
    expect(out.actions).toMatchObject([{item_kind: 'task', line: 'Created ‘Call the bank’ Thu'}]);
    expect(itemNamed(world, 'Call the bank')).toMatchObject([{kind: 'task', dueDate: '2026-10-08'}]);
  });
});

describe('a change', () => {
  test('Deny: proposed for Save, nothing changed', async () => {
    const world = await pageWorld();
    const before = dinner(world);
    const out = await asking(world, {}, calling(moveDinner(world)), {question: 'move dinner with Sam to Saturday'}).answered;
    expect(out.proposals).toMatchObject([{change: {item: {id: before.id}}}]);
    expect(dinner(world)).toEqual(before);
  });

  test('Always allow: changed at once, its line says how, and Undo waits for the provider', async () => {
    const world = await pageWorld();
    const out = await asking(world, {change_items: 'allow'}, calling(moveDinner(world)), {question: 'move dinner with Sam to Saturday'}).answered;
    expect(out.actions).toMatchObject([{kind: 'change', line: 'Moved ‘Dinner with Sam’ to Sat at 7:00 PM', command: {kind: 'item_update', state: 'pending'}, undo: 'waiting'}]);
    expect(dinner(world).startsAt).toBe('2026-10-11T02:00:00.000Z');
  });

  test('Ask: the pause says the move; Deny proposes it instead', async () => {
    const world = await pageWorld();
    const {answered, paused, reply} = asking(world, {change_items: 'ask'}, calling(moveDinner(world)), {question: 'move dinner with Sam to Saturday'});
    expect((await paused()).line).toBe('Move ‘Dinner with Sam’ to Sat at 7:00 PM');
    await reply(false);
    const out = await answered;
    expect(out.proposals).toHaveLength(1);
    expect(out.actions).toEqual([]);
  });

  test.each<[string, (world: PageWorld) => {name: string; input: unknown}]>([
    ['a repeating event', world => {
      const gym = world.w.store.db.select().from(t.items).where(eq(t.items.title, 'Gym')).get()!;
      return {name: 'propose_change', input: {key: `${gym.id}@2026-10-09T14:00:00.000Z`, start_time: '08:00'}};
    }],
    ['a repeating task', world => {
      const rent = world.w.store.db.select().from(t.items).where(eq(t.items.title, 'Pay rent')).get()!;
      world.w.store.db.update(t.items).set({dueRecurring: true, dueString: 'every month'}).where(eq(t.items.id, rent.id)).run();
      return {name: 'propose_change', input: {key: String(rent.id), title: 'Pay the rent'}};
    }],
  ])('%s under Always allow asks first, and once done has no Undo', async (_, call) => {
    const world = await pageWorld();
    const {answered, paused, reply} = asking(world, {change_items: 'allow'}, calling(call(world)), {question: 'change it'});
    await paused();
    await reply(true);
    const out = await answered;
    expect(out.actions).toHaveLength(1);
    confirmCommand(world.w.store, out.actions![0]!.command.id);
    expect((await world.c.send('GET', `/api/alfred/conversations/${out.conversation_id}`)).body.turns.at(-1).actions[0].undo).toBe('repeating');
  });
});

describe('in a chat that has read mail', () => {
  // A chat about an email has read mail from its first question.
  const mailChat = async (world: PageWorld) => world.w.store.db.select().from(t.messages).get()!.id;

  test('Always allow meets the intent check first, with its kind and how many; asked, he does it', async () => {
    const world = await pageWorld();
    const messageId = await mailChat(world);
    const second = {...DENTIST, input: {...DENTIST.input, title: 'Cleaning', start_time: '16:00'}};
    const out = await asking(world, {create_items: 'allow'}, calling(DENTIST, second), {question: ADD_DENTIST, message_id: messageId}).answered;
    expect(out.actions).toHaveLength(2);
    // One check for the two in one model call, about new events, two of them, and none of the call.
    expect(world.fake.intents).toHaveLength(1);
    const asked = JSON.stringify(world.fake.intents[0]!.body.messages);
    expect(asked).toContain('new events added to the user\'s calendar');
    expect(asked).toContain('How many: 2.');
    expect(asked).not.toContain('Dentist');
    expect(asked).not.toContain('Cleaning');
  });

  test('not asked: it drops to Ask', async () => {
    const world = await pageWorld();
    world.fake.intent(() => ({tool: {verdict: 'not_asked'}}));
    const {answered, paused, reply} = asking(world, {create_items: 'allow'}, calling(DENTIST), {message_id: await mailChat(world)});
    expect((await paused()).line).toBe('Create ‘Dentist’ Tue at 3:00 PM');
    await reply(true);
    expect((await answered).actions).toHaveLength(1);
  });
});

describe('how many', () => {
  test(`the ${MAX_ACTIONS + 1}th action is refused, proposals counted, and he's told to say how many are left`, async () => {
    const world = await pageWorld();
    const calls = Array.from({length: MAX_ACTIONS + 1}, (_, at) => ({name: 'propose_item', input: {kind: 'task', title: `Errand ${at + 1}`, date: '2026-10-08'}}));
    // Two proposed under Deny for changes would count too: here they're all creates, the first three proposed.
    const out = await asking(world, {create_items: 'allow'}, calling(...calls), {question: 'add my errands'}).answered;
    expect(out.actions).toHaveLength(MAX_ACTIONS);
    const said = results(world.fake.requests[1]!);
    expect(said.at(-1)).toEqual({error: expect.stringContaining(`That's ${MAX_ACTIONS} for this question`)});
    expect(itemNamed(world, `Errand ${MAX_ACTIONS + 1}`)).toEqual([]);
  });

  test('several proposals stack in one answer, each its own card', async () => {
    const world = await pageWorld();
    const second = {...DENTIST, input: {...DENTIST.input, title: 'Cleaning', start_time: '16:00'}};
    const out = await asking(world, {}, calling(DENTIST, second)).answered;
    expect(out.proposals.map(one => one.item.title)).toEqual(['Dentist', 'Cleaning']);
  });

  test('ten asks in one question don\'t use up the step limit: the call that resumes him after a pause isn\'t counted', async () => {
    const world = await pageWorld();
    let made = 0;
    const {answered, reply} = asking(world, {create_items: 'ask'}, () => (made < MAX_ACTIONS
      ? {calls: [{name: 'propose_item', input: {kind: 'task', title: `Errand ${++made}`, date: '2026-10-08'}}]}
      : answer({text: 'Done.', name: 'Errands'})), {question: 'add my errands'});
    for (let at = 0; at < MAX_ACTIONS; at += 1) await reply(true);
    const out = await answered;
    expect(world.fake.requests.length).toBeGreaterThan(MAX_STEPS);
    expect(out.actions).toHaveLength(MAX_ACTIONS);
  });
});

describe('what he did stays done', () => {
  test('Stop keeps what he already did, with its line, and the next question hears it stands', async () => {
    const world = await pageWorld();
    let calls = 0;
    const {answered, askId} = asking(world, {create_items: 'allow'}, () => (calls++ === 0 ? {calls: [DENTIST]} : {calls: [{name: 'answer', input: {found: true, text: 'Created it.', source_ids: []}}], holdAfter: 3}));
    await world.fake.paused();
    stopAlfred(world.w.store, askId);
    const out = await answered;
    expect(out.stopped).toBe(true);
    expect(out.actions).toMatchObject([{line: 'Created ‘Dentist’ Tue at 3:00 PM'}]);
    expect(itemNamed(world, 'Dentist').some(item => item.startsAt === '2026-10-13T22:00:00.000Z')).toBe(true);
    expect(world.w.store.db.select().from(t.alfredConversations).get()!.transcript.note).toContain('What you did before it was stopped stands');
  });

  test('a failure after he did something keeps the turn for it, marked failed, and the next question hears what stands', async () => {
    const world = await pageWorld();
    let calls = 0;
    const {answered} = asking(world, {create_items: 'allow'}, () => (calls++ === 0 ? {calls: [DENTIST]} : {calls: [{name: 'answer', input: {found: true, text: 'Created it.', source_ids: []}}], cut: true}));
    await expect(answered).rejects.toMatchObject({code: 'alfred_failed'});
    const conversation = world.w.store.db.select().from(t.alfredConversations).get()!;
    const read = (await world.c.send('GET', `/api/alfred/conversations/${conversation.id}`)).body;
    expect(read.turns).toMatchObject([{question: ADD_DENTIST, answer: null, failed: true, actions: [{line: 'Created ‘Dentist’ Tue at 3:00 PM'}]}]);
    expect(conversation.transcript).toMatchObject({items: [], note: expect.stringContaining('Created ‘Dentist’ Tue at 3:00 PM')});
  });

  test('a restart that cut an answer off keeps what it did as a failed turn of its own', async () => {
    const world = await pageWorld();
    const conversationId = world.w.store.db.insert(t.alfredConversations).values({messageId: null, provider: 'anthropic', model: 'claude-sonnet-5-5', transcript: {items: [], pending: [], seen: []}, createdAt: '2026-10-07T17:00:00.000Z', touchedAt: '2026-10-07T17:00:00.000Z', name: null, readMail: false}).returning().get().id;
    const proposal = proposed(world);
    act(world.w.store, proposal, createInputOf(proposal, world.w.store.timeZone, [], null), 'Created ‘Dentist’ Tue at 3:00 PM', {conversationId, askId: 'ask-cut-0001', question: ADD_DENTIST});
    keepCutOff(world.w.store);
    expect(world.w.store.db.select().from(t.alfredTurns).where(eq(t.alfredTurns.conversationId, conversationId)).all()).toMatchObject([{question: ADD_DENTIST, failed: true}]);
    expect(actionRows(world)[0]!.turnId).not.toBeNull();
  });

  test('the command and its record are one write: a record that can\'t be written leaves no command and no item', async () => {
    const world = await pageWorld();
    const proposal = proposed(world);
    const before = world.w.store.db.select().from(t.items).all().length;
    expect(() => act(world.w.store, proposal, createInputOf(proposal, world.w.store.timeZone, [], null), 'Created ‘Dentist’', {conversationId: 99_999, askId: null, question: ADD_DENTIST})).toThrow();
    expect(commands(world)).toEqual([]);
    expect(world.w.store.db.select().from(t.items).all()).toHaveLength(before);
  });
});

/** Dentist on Tue at 3:00 PM, as propose_item would make it from the user's words. */
function proposed(world: PageWorld): ProposalOut {
  const calendar = world.w.store.db.select().from(t.calendars).where(eq(t.calendars.provider, 'google')).get()!;
  return {kind: 'event', message_id: null, from_email: [], conflict: null, item: {
    kind: 'event', calendar_id: calendar.id, title: 'Dentist', all_day: false, starts_at: '2026-10-13T22:00:00.000Z', ends_at: '2026-10-13T23:00:00.000Z',
    start_date: null, end_date: null, due_date: null, due_at: null, time_zone: 'America/Los_Angeles', place: null, project: null,
  }};
}

describe('Undo', () => {
  const done = async (world: PageWorld, rows: Record<string, 'allow'>, call: {name: string; input: unknown}, question = ADD_DENTIST) => {
    const out = await asking(world, rows, calling(call), {question}).answered;
    confirmCommand(world.w.store, out.actions![0]!.command.id);
    return out;
  };
  const read = async (world: PageWorld, out: AnswerOut) => (await world.c.send('GET', `/api/alfred/conversations/${out.conversation_id}`)).body.turns.at(-1).actions[0];

  test('a create, once confirmed: Undo deletes it, and the next question hears it was undone, once', async () => {
    const world = await pageWorld();
    const out = await done(world, {create_items: 'allow'}, DENTIST);
    expect((await read(world, out)).undo).toBe('ready');
    const undone = await world.c.send('POST', `/api/alfred/actions/${out.actions![0]!.action_id}/undo`);
    expect(undone.body).toMatchObject({undo: 'undone', undo_command: {kind: 'item_delete', state: 'pending'}});
    expect((await world.c.send('POST', `/api/alfred/actions/${out.actions![0]!.action_id}/undo`)).status).toBe(409);
    world.fake.answer(() => answer({text: 'OK.'}));
    await askAlfred(world.w.store, {question: 'thanks', conversation_id: out.conversation_id}, {endpoints: world.fake.endpoints, timeoutMs: 2000});
    expect(JSON.stringify(world.fake.requests.at(-1)!.body.messages.at(-1))).toContain('The user pressed Undo on what you did: created ‘Dentist’ Tue at 3:00 PM');
    world.fake.answer(() => answer({text: 'OK.'}));
    await askAlfred(world.w.store, {question: 'and?', conversation_id: out.conversation_id}, {endpoints: world.fake.endpoints, timeoutMs: 2000});
    expect(JSON.stringify(world.fake.requests.at(-1)!.body.messages.at(-1))).not.toContain('pressed Undo');
  });

  test('a change: Undo changes it back', async () => {
    const world = await pageWorld();
    const before = dinner(world);
    const out = await done(world, {change_items: 'allow'}, moveDinner(world), 'move dinner with Sam to Saturday');
    const undone = await world.c.send('POST', `/api/alfred/actions/${out.actions![0]!.action_id}/undo`);
    expect(undone.body).toMatchObject({undo: 'undone', undo_command: {kind: 'item_update'}});
    expect(dinner(world).startsAt).toBe(before.startsAt);
  });

  test('a provider\'s confirm and the next sync leave Undo ready; a later change takes it away, and Undo is refused', async () => {
    const world = await pageWorld();
    const out = await done(world, {create_items: 'allow'}, DENTIST);
    const id = out.actions![0]!.item_id;
    // The provider's id and its own form of the description and place, as a sync brings them.
    world.w.store.db.update(t.items).set({providerId: 'google-abc', description: '<p></p>'}).where(eq(t.items.id, id)).run();
    expect((await read(world, out)).undo).toBe('ready');
    confirmCommand(world.w.store, updateItem(world.w.store, id, {changes: {title: 'Dentist (moved)'}, scope: 'this', occurrence_start: null}).id);
    expect((await read(world, out)).undo).toBe('changed');
    expect((await world.c.send('POST', `/api/alfred/actions/${out.actions![0]!.action_id}/undo`)).body.error).toEqual({code: 'not_undoable', message: 'It has changed since, so it can no longer be undone.'});
  });

  test('a change made at the provider since, or the item gone, can no longer be undone', async () => {
    const world = await pageWorld();
    const out = await done(world, {create_items: 'allow'}, DENTIST);
    world.w.store.db.update(t.items).set({startsAt: '2026-10-13T23:00:00.000Z'}).where(eq(t.items.id, out.actions![0]!.item_id)).run();
    expect((await read(world, out)).undo).toBe('changed');
  });

  test('a failed command shows failed, with no Undo until it settles', async () => {
    const world = await pageWorld();
    const out = await asking(world, {create_items: 'allow'}, calling(DENTIST)).answered;
    failCommand(world.w.store, out.actions![0]!.command.id, 'Insufficient permissions (403 Forbidden)');
    expect(await read(world, out)).toMatchObject({command: {state: 'failed', provider_message: 'Insufficient permissions (403 Forbidden)', can_retry: true, can_move_back: true}, undo: 'waiting'});
  });
});

describe('its line', () => {
  const create = (item: Partial<ProposalOut['item']>): ProposalOut => ({kind: item.kind ?? 'event', message_id: null, from_email: [], conflict: null, item: {
    kind: 'event', calendar_id: 1, title: 'Dentist', all_day: false, starts_at: null, ends_at: null,
    start_date: null, end_date: null, due_date: null, due_at: null, time_zone: 'America/Los_Angeles', place: null, project: null, ...item,
  }});
  test.each<[string, Partial<ProposalOut['item']>, boolean, string]>([
    ['a timed event this week, done', {starts_at: '2026-10-13T22:00:00.000Z', ends_at: '2026-10-13T23:00:00.000Z'}, true, 'Created ‘Dentist’ Tue at 3:00 PM'],
    ['the same, asked', {starts_at: '2026-10-13T22:00:00.000Z', ends_at: '2026-10-13T23:00:00.000Z'}, false, 'Create ‘Dentist’ Tue at 3:00 PM'],
    ['an all-day event weeks away', {all_day: true, start_date: '2026-12-15', end_date: '2026-12-16'}, true, 'Created ‘Dentist’ Tue, Dec 15'],
    ['a task with a day', {kind: 'task', title: 'Pay rent', due_date: '2026-10-08'}, true, 'Created ‘Pay rent’ Thu'],
    ['a task with no day', {kind: 'task', title: 'Pay rent'}, true, 'Created ‘Pay rent’'],
  ])('%s', (_, item, done, line) => {
    expect(actionLine(create(item), 'America/Los_Angeles', '2026-10-07', done)).toBe(line);
  });
});
