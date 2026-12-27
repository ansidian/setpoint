// Alfred creating and changing events and tasks himself, as Settings › Alfred's two action rows say,
// over the seed with the model faked at the HTTP boundary (tests/fakeModels.ts) and the clock held.
// Deny (the default) proposes, as before the rows; Ask pauses and a denial or the deadline falls
// back to the proposal; Always allow does it, after the intent check in a chat that has read mail. A
// change to a repeating event or task always asks. What he did goes through the command layer with
// its record in one write, shows in his answer with its command's state and Undo, and stays done
// on a stopped or failed answer. A question takes up to 10, proposals counted, and the call that
// resumes him after a pause isn't counted against the step limit.
import type {AnswerItemActionOut, AnswerOut, AskPauseOut, ItemOut, ProposalOut, RecurringScope} from '@setpoint/shared';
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
import {CLAUDE_MODELS, DEFAULT_SETTINGS} from '@setpoint/shared';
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
      item: {key: String(row!.id), id: row!.id, kind: 'event', calendar_id: row!.calendarId, title: 'Dentist', date: '2026-10-13', start: '2026-10-13T22:00:00.000Z', all_day: false, occurrence_start: null},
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
    confirmCommand(world.w.store, (out.actions![0] as AnswerItemActionOut).command.id);
    expect((await world.c.send('GET', `/api/alfred/conversations/${out.conversation_id}`)).body.turns.at(-1).actions[0].undo).toBe('repeating');
  });

  test('a repeating event\'s occurrence he changed: his line opens that occurrence', async () => {
    const world = await pageWorld();
    const gym = world.w.store.db.select().from(t.items).where(eq(t.items.title, 'Gym')).get()!;
    const {answered, paused, reply} = asking(world, {change_items: 'ask'}, calling({name: 'propose_change', input: {key: `${gym.id}@2026-10-09T14:00:00.000Z`, title: 'Gym (legs)'}}), {question: 'rename friday\'s gym'});
    await paused();
    await reply(true);
    const out = await answered;
    // Changed alone, the occurrence is an item of its own: the line opens it, as the calendar lists it that day.
    const opened = (out.actions![0] as AnswerItemActionOut).item!;
    expect(opened).toMatchObject({title: 'Gym (legs)', date: '2026-10-09'});
    expect(opened.id).not.toBe(gym.id);
    const listed = (await world.c.send('GET', '/api/items?from=2026-10-09&to=2026-10-10')).body.items.map((item: {key: string}) => item.key);
    expect(listed).toContain(opened.key);
    // The series later has a day off added in Google, which then expands it: the line opens it still.
    world.w.store.db.update(t.items).set({expanded: true}).where(eq(t.items.id, gym.id)).run();
    const later = (await world.c.send('GET', `/api/alfred/conversations/${out.conversation_id}`)).body.turns.at(-1).actions[0];
    expect(later.item).toMatchObject({id: opened.id, date: '2026-10-09'});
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
    const conversationId = world.w.store.db.insert(t.alfredConversations).values({messageId: null, provider: 'anthropic', model: CLAUDE_MODELS.sonnet.id, transcript: {items: [], pending: [], seen: []}, createdAt: '2026-10-07T17:00:00.000Z', touchedAt: '2026-10-07T17:00:00.000Z', name: null, readMail: false}).returning().get().id;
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
    confirmCommand(world.w.store, (out.actions![0] as AnswerItemActionOut).command.id);
    return out;
  };
  const read = async (world: PageWorld, out: AnswerOut) => (await world.c.send('GET', `/api/alfred/conversations/${out.conversation_id}`)).body.turns.at(-1).actions[0];

  test('a create, once confirmed: Undo deletes it, and the next question hears it was undone, once', async () => {
    const world = await pageWorld();
    const out = await done(world, {create_items: 'allow'}, DENTIST);
    expect((await read(world, out)).undo).toBe('ready');
    const undone = await world.c.send('POST', `/api/alfred/actions/${out.actions![0]!.action_id}/undo`);
    expect(undone.body).toMatchObject({undo: 'undone', undo_command: {kind: 'item_delete', state: 'pending'}});
    // Undone, it's gone: the line opens nothing.
    expect(undone.body.item).toBeNull();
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

  describe('of a repeat he gave a one-off event', () => {
    const repeating = (world: PageWorld, more: object = {}) => ({name: 'propose_change', input: {key: String(dinner(world).id), repeat: 'weekly', ...more}});
    const undo = (world: PageWorld, out: AnswerOut) => world.c.send('POST', `/api/alfred/actions/${out.actions![0]!.action_id}/undo`);

    test.each<[string, object]>([['a repeat alone', {}], ['a repeat and a new day', {date: '2026-10-10'}]])('%s: Undo makes it a single event again, as it was', async (_, more) => {
      const world = await pageWorld();
      const before = dinner(world);
      const out = await done(world, {change_items: 'allow'}, repeating(world, more), 'make dinner with Sam weekly');
      expect(dinner(world).recurrence).toMatch(/^RRULE:FREQ=WEEKLY/);
      expect((await read(world, out)).undo).toBe('ready');
      expect((await undo(world, out)).body).toMatchObject({undo: 'undone', undo_command: {kind: 'item_update', state: 'pending'}});
      expect(dinner(world)).toEqual(before);
    });

    test('with an occurrence changed on its own since, it can no longer be undone', async () => {
      const world = await pageWorld();
      const out = await done(world, {change_items: 'allow'}, repeating(world), 'make dinner with Sam weekly');
      const next = new Date(Date.parse(dinner(world).startsAt!) + 7 * 86_400_000).toISOString();
      confirmCommand(world.w.store, updateItem(world.w.store, dinner(world).id, {changes: {title: 'Dinner with Sam and Lee'}, scope: 'this', occurrence_start: next}).id);
      expect((await read(world, out)).undo).toBe('changed');
    });

    test('an all-day event\'s has no Undo, as how an all-day event repeats can\'t be changed here', async () => {
      const world = await pageWorld();
      const {id} = dinner(world);
      world.w.store.db.update(t.items).set({allDay: true, startsAt: null, endsAt: null, startDate: '2026-10-09', endDate: '2026-10-10'}).where(eq(t.items.id, id)).run();
      const out = await done(world, {change_items: 'allow'}, repeating(world), 'make dinner with Sam weekly');
      expect((await read(world, out)).undo).toBe('repeating');
      expect((await undo(world, out)).status).toBe(409);
    });
  });

  test('a provider\'s confirm and the next sync leave Undo ready; a later change takes it away, and Undo is refused', async () => {
    const world = await pageWorld();
    const out = await done(world, {create_items: 'allow'}, DENTIST);
    const id = (out.actions![0] as AnswerItemActionOut).item_id;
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
    world.w.store.db.update(t.items).set({startsAt: '2026-10-13T23:00:00.000Z'}).where(eq(t.items.id, (out.actions![0] as AnswerItemActionOut).item_id)).run();
    expect((await read(world, out)).undo).toBe('changed');
  });

  test('a failed command shows failed, with no Undo until it settles', async () => {
    const world = await pageWorld();
    const out = await asking(world, {create_items: 'allow'}, calling(DENTIST)).answered;
    failCommand(world.w.store, (out.actions![0] as AnswerItemActionOut).command.id, 'Insufficient permissions (403 Forbidden)');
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

  const close = (kind: 'complete' | 'delete', item: Partial<ProposalOut['item']> & {recurring?: boolean}, scope: RecurringScope = 'all'): ProposalOut => {
    const proposal = create(item);
    return {...proposal, close: {kind, item: {...proposal.item, id: 1, recurring: false, ...item} as unknown as ItemOut, scope}};
  };
  test.each<[string, ProposalOut, boolean, string]>([
    ['a task completed', close('complete', {kind: 'task', title: 'Car wash', due_date: '2026-10-08'}), true, 'Completed ‘Car wash’'],
    ['a task to complete, asked', close('complete', {kind: 'task', title: 'Car wash'}), false, 'Complete ‘Car wash’'],
    ['a repeating task, by its open occurrence', close('complete', {kind: 'task', title: 'Water plants', due_date: '2026-10-08', recurring: true}), true, 'Completed ‘Water plants’ for Thu'],
    ['an event to delete', close('delete', {starts_at: '2026-10-13T22:00:00.000Z', ends_at: '2026-10-13T23:00:00.000Z'}), false, 'Delete ‘Dentist’ Tue at 3:00 PM'],
    ['a repeating event\'s occurrence, deleted', close('delete', {starts_at: '2026-10-13T22:00:00.000Z', recurring: true}, 'this'), true, 'Deleted ‘Dentist’ Tue at 3:00 PM, this event only'],
    ['a repeating task, deleted', close('delete', {kind: 'task', title: 'Water plants', due_date: '2026-10-08', recurring: true}), true, 'Deleted ‘Water plants’ Thu, and all its repeats'],
  ])('%s', (_, proposal, done, line) => {
    expect(actionLine(proposal, 'America/Los_Angeles', '2026-10-07', done)).toBe(line);
  });
});

describe('complete and delete', () => {
  const rent = (world: PageWorld) => world.w.store.db.select().from(t.items).where(eq(t.items.title, 'Pay rent')).get()!;
  const completeRent = (world: PageWorld) => ({name: 'complete_task', input: {key: String(rent(world).id)}});
  const deleteDinner = (world: PageWorld) => ({name: 'delete_item', input: {key: String(dinner(world).id)}});
  const gym = (world: PageWorld) => world.w.store.db.select().from(t.items).where(eq(t.items.title, 'Gym')).get()!;
  const repeating = (world: PageWorld) => world.w.store.db.update(t.items).set({dueRecurring: true, dueString: 'every month'}).where(eq(t.items.id, rent(world).id)).run();
  const read = async (world: PageWorld, out: AnswerOut) => (await world.c.send('GET', `/api/alfred/conversations/${out.conversation_id}`)).body.turns.at(-1).actions[0];

  test.each<[Record<string, 'allow' | 'ask' | 'deny'>, string, string]>([
    [{}, 'propose', 'propose'],
    [{complete_items: 'allow', delete_items: 'ask'}, 'act', 'ask'],
    [{complete_items: 'ask', delete_items: 'deny'}, 'ask', 'propose'],
    // Delete never goes above Ask, whatever is stored.
    [{delete_items: 'allow'}, 'propose', 'ask'],
  ])('%o: a complete %s, a delete %s', (rows, complete, remove) => {
    const permits = permitsOf(withRows(rows));
    expect(permits.acting.get('complete_task')?.mode).toBe(complete);
    expect(permits.acting.get('delete_item')?.mode).toBe(remove);
    expect(alfredTools([], false, permits).map(tool => tool.name)).toEqual(expect.arrayContaining(['complete_task', 'delete_item']));
  });

  test('the prompt no longer leaves complete and delete to the item\'s card: Deny proposes them', () => {
    const before = alfredSystem('2026-10-07', 'America/Los_Angeles', [], [], null, permitsOf(withRows({})));
    expect(before).not.toContain('You never complete or delete anything');
    expect(before).toContain('complete_task and delete_item only propose');
    // Complete allowed, create and change denied: he isn't told he can't change anything.
    const completing = alfredSystem('2026-10-07', 'America/Los_Angeles', [], [], null, permitsOf(withRows({complete_items: 'allow'})));
    expect(completing).not.toContain('You can\'t change anything');
    expect(completing).toContain('Say it was completed or deleted only when the result says done.');
  });

  test('a complete under Deny (the default): a Complete proposal, nothing done', async () => {
    const world = await pageWorld();
    const before = rent(world);
    const out = await asking(world, {}, calling(completeRent(world)), {question: 'mark pay rent done'}).answered;
    expect(out.proposals).toMatchObject([{kind: 'task', item: {title: 'Pay rent'}, close: {kind: 'complete', item: {id: before.id}}}]);
    expect(out.trail).toEqual([{tool: 'complete_task'}]);
    expect(results(world.fake.requests[1]!)).toEqual([{ready: true, title: 'Pay rent', complete: true}]);
    expect(commands(world)).toEqual([]);
    expect(rent(world)).toEqual(before);
  });

  test('a complete under Always allow: done at once with its line; confirmed, Undo reopens it', async () => {
    const world = await pageWorld();
    const out = await asking(world, {complete_items: 'allow'}, calling(completeRent(world)), {question: 'mark pay rent done'}).answered;
    expect(out.proposals).toEqual([]);
    expect(out.actions).toMatchObject([{kind: 'complete', item_kind: 'task', item_id: rent(world).id, line: 'Completed ‘Pay rent’', command: {kind: 'item_complete', state: 'pending'}, undo: 'waiting'}]);
    expect(out.trail).toEqual([{tool: 'acted', kind: 'complete', item_kind: 'task', line: 'Completed ‘Pay rent’'}]);
    expect(rent(world).doneAt).not.toBeNull();
    expect(world.fake.intents).toEqual([]);
    confirmCommand(world.w.store, (out.actions![0] as AnswerItemActionOut).command.id);
    // A completed task is still there: the line opens it.
    expect(await read(world, out)).toMatchObject({undo: 'ready', item: {id: rent(world).id, kind: 'task', title: 'Pay rent'}});
    const undone = await world.c.send('POST', `/api/alfred/actions/${out.actions![0]!.action_id}/undo`);
    expect(undone.body).toMatchObject({undo: 'undone', undo_command: {kind: 'item_reopen'}});
    expect(rent(world).doneAt).toBeNull();
  });

  test('a complete under Ask: the pause says it; Deny proposes it instead', async () => {
    const world = await pageWorld();
    const {answered, paused, reply} = asking(world, {complete_items: 'ask'}, calling(completeRent(world)), {question: 'mark pay rent done'});
    expect((await paused()).line).toBe('Complete ‘Pay rent’');
    await reply(false);
    const out = await answered;
    expect(out.actions).toEqual([]);
    expect(out.proposals).toMatchObject([{close: {kind: 'complete'}}]);
    expect(results(world.fake.requests[1]!)[0]).toMatchObject({ready: true, note: expect.stringContaining('they can complete themselves')});
  });

  test('a repeating task completes its open occurrence, which Undo reopens', async () => {
    const world = await pageWorld();
    repeating(world);
    const task = rent(world);
    const out = await asking(world, {complete_items: 'allow'}, calling(completeRent(world)), {question: 'mark pay rent done'}).answered;
    expect(out.actions).toMatchObject([{kind: 'complete', line: 'Completed ‘Pay rent’ for Wed'}]);
    const occurrence = world.w.store.db.select().from(t.items).where(eq(t.items.recurringItemId, task.id)).get()!;
    expect(occurrence).toMatchObject({originalStart: task.dueDate, doneAt: expect.any(String)});
    expect((out.actions![0] as AnswerItemActionOut).item_id).toBe(occurrence.id);
    confirmCommand(world.w.store, (out.actions![0] as AnswerItemActionOut).command.id);
    expect((await read(world, out)).undo).toBe('ready');
    expect((await world.c.send('POST', `/api/alfred/actions/${out.actions![0]!.action_id}/undo`)).body).toMatchObject({undo: 'undone', undo_command: {kind: 'item_reopen'}});
  });

  test('a repeating task Todoist didn\'t say how it repeats can only reopen in Todoist, so it asks first', async () => {
    const world = await pageWorld();
    world.w.store.db.update(t.items).set({dueRecurring: true, dueString: null}).where(eq(t.items.id, rent(world).id)).run();
    const {answered, paused, reply} = asking(world, {complete_items: 'allow'}, calling(completeRent(world)), {question: 'mark pay rent done'});
    await paused();
    await reply(true);
    const out = await answered;
    confirmCommand(world.w.store, (out.actions![0] as AnswerItemActionOut).command.id);
    expect((await read(world, out)).undo).toBe('repeating');
  });

  test.each<[string, (world: PageWorld) => {name: string; input: unknown}, string]>([
    ['a done task', world => {
      world.w.store.db.update(t.items).set({doneAt: '2026-10-06T17:00:00.000Z'}).where(eq(t.items.id, rent(world).id)).run();
      return completeRent(world);
    }, 'is already done'],
    ['a read-only task', world => {
      world.w.store.db.update(t.items).set({readOnly: true}).where(eq(t.items.id, rent(world).id)).run();
      return completeRent(world);
    }, 'is read-only in Setpoint'],
    ['an event', world => ({name: 'complete_task', input: {key: String(dinner(world).id)}}), 'only Todoist tasks are completed'],
  ])('a complete of %s is refused, under any row, in words he can pass on', async (_, call, words) => {
    for (const rows of [{}, {complete_items: 'allow'}] as Record<string, 'allow' | 'ask' | 'deny'>[]) {
      const world = await pageWorld();
      const out = await asking(world, rows, calling(call(world)), {question: 'mark it done'}).answered;
      expect(results(world.fake.requests[1]!)).toEqual([{error: expect.stringContaining(words)}]);
      expect(out.proposals).toEqual([]);
      expect(commands(world)).toEqual([]);
    }
  });

  test('a complete under Always allow in a chat that has read mail meets the intent check first', async () => {
    const world = await pageWorld();
    world.fake.intent(() => ({tool: {verdict: 'not_asked'}}));
    const messageId = world.w.store.db.select().from(t.messages).get()!.id;
    const {answered, paused, reply} = asking(world, {complete_items: 'allow'}, calling(completeRent(world)), {question: 'mark pay rent done', message_id: messageId});
    expect((await paused()).line).toBe('Complete ‘Pay rent’');
    expect(JSON.stringify(world.fake.intents[0]!.body.messages)).toContain('tasks in the user\'s Todoist marked done');
    await reply(true);
    expect((await answered).actions).toHaveLength(1);
  });

  test('a delete under Deny (the default): a Delete proposal, nothing deleted', async () => {
    const world = await pageWorld();
    const before = dinner(world);
    const out = await asking(world, {}, calling(deleteDinner(world)), {question: 'delete dinner with Sam'}).answered;
    expect(out.proposals).toMatchObject([{kind: 'event', close: {kind: 'delete', item: {id: before.id}, scope: 'all'}}]);
    expect(results(world.fake.requests[1]!)).toEqual([{ready: true, title: 'Dinner with Sam', delete: true}]);
    expect(dinner(world)).toEqual(before);
    expect(commands(world)).toEqual([]);
  });

  test.each<[string, 'ask' | 'allow']>([['Ask', 'ask'], ['a stored Always allow', 'allow']])('a delete under %s pauses; Allow deletes it, and its line has no Undo', async (_, state) => {
    const world = await pageWorld();
    const id = dinner(world).id;
    const {answered, paused, reply} = asking(world, {delete_items: state}, calling(deleteDinner(world)), {question: 'delete dinner with Sam'});
    const line = (await paused()).line;
    expect(line).toMatch(/^Delete ‘Dinner with Sam’ /);
    expect(commands(world)).toEqual([]);
    await reply(true);
    const out = await answered;
    expect(out.actions).toMatchObject([{kind: 'delete', item_id: id, line: line.replace('Delete', 'Deleted'), command: {kind: 'item_delete'}, undo: 'none'}]);
    expect(results(world.fake.requests[1]!)[0]).toMatchObject({done: true, note: expect.stringContaining('a delete has no Undo')});
    confirmCommand(world.w.store, (out.actions![0] as AnswerItemActionOut).command.id);
    // Gone: no Undo, and the line opens nothing.
    expect(await read(world, out)).toMatchObject({undo: 'none', item: null});
    expect((await world.c.send('POST', `/api/alfred/actions/${out.actions![0]!.action_id}/undo`)).body.error).toEqual({code: 'not_undoable', message: 'A delete can’t be undone.'});
  });

  test('a repeating event\'s delete takes this one by default, and the ask says which', async () => {
    const world = await pageWorld();
    const key = `${gym(world).id}@2026-10-09T14:00:00.000Z`;
    const {answered, paused, reply} = asking(world, {delete_items: 'ask'}, calling({name: 'delete_item', input: {key}}), {question: 'delete Friday\'s gym'});
    expect((await paused()).line).toBe('Delete ‘Gym’ Fri at 7:00 AM, this event only');
    await reply(true);
    const out = await answered;
    expect(commands(world)).toMatchObject([{kind: 'item_delete', payload: {scope: 'this', occurrence_start: '2026-10-09T14:00:00.000Z'}}]);
    expect(out.actions).toMatchObject([{line: 'Deleted ‘Gym’ Fri at 7:00 AM, this event only'}]);
  });

  test.each<[string, 'all' | 'following', string]>([
    ['the whole series', 'all', 'all events in the series'],
    ['from then on', 'following', 'this and following events'],
  ])('a repeating event\'s delete of %s says so, and sends what the calendar\'s own Delete sends', async (_, scope, words) => {
    const world = await pageWorld();
    const id = gym(world).id;
    const {answered, paused, reply} = asking(world, {delete_items: 'ask'}, calling({name: 'delete_item', input: {key: `${id}@2026-10-09T14:00:00.000Z`, scope}}), {question: 'delete the gym'});
    expect((await paused()).line).toBe(`Delete ‘Gym’ Fri at 7:00 AM, ${words}`);
    await reply(true);
    await answered;
    expect(commands(world)).toMatchObject([{kind: 'item_delete', targetId: id, payload: {item_id: id, scope, occurrence_start: '2026-10-09T14:00:00.000Z'}}]);
  });

  test.each<[string, boolean]>([['Deny', true], ['the deadline', false]])('a delete under Ask, then %s: it falls back to the Delete proposal, nothing deleted', async (_, denied) => {
    const world = await pageWorld();
    const before = dinner(world);
    const {answered, paused, reply} = asking(world, {delete_items: 'ask'}, calling(deleteDinner(world)), {question: 'delete dinner with Sam'});
    await paused();
    if (denied) await reply(false);
    else {
      world.w.advance(PAUSE_WINDOW_MS);
      expirePauses(world.w.store);
    }
    const out = await answered;
    expect(out.actions).toEqual([]);
    expect(out.proposals).toMatchObject([{close: {kind: 'delete', item: {id: before.id}}}]);
    expect(results(world.fake.requests[1]!)[0]).toMatchObject({ready: true, delete: true, note: expect.stringContaining('they can delete themselves')});
    expect(commands(world)).toEqual([]);
    expect(dinner(world)).toEqual(before);
  });

  test.each<[string, (world: PageWorld) => {name: string; input: unknown}, string]>([
    ['an event on a calendar Setpoint can only read', world => {
      const holidays = world.w.store.db.select().from(t.calendars).where(eq(t.calendars.accessRole, 'reader')).get()!;
      const holiday = world.w.store.db.select().from(t.items).where(eq(t.items.calendarId, holidays.id)).get()!;
      return {name: 'delete_item', input: {key: String(holiday.id)}};
    }, 'can only read'],
    ['a done task', world => {
      world.w.store.db.update(t.items).set({doneAt: '2026-10-06T17:00:00.000Z'}).where(eq(t.items.id, rent(world).id)).run();
      return {name: 'delete_item', input: {key: String(rent(world).id)}};
    }, 'is already done'],
    ['a recurring event named by its series, for one of its events', world => ({name: 'delete_item', input: {key: String(gym(world).id)}}), 'use that occurrence\'s own key'],
  ])('a delete of %s is refused, under any row', async (_, call, words) => {
    for (const rows of [{}, {delete_items: 'ask'}] as Record<string, 'allow' | 'ask' | 'deny'>[]) {
      const world = await pageWorld();
      const out = await asking(world, rows, calling(call(world)), {question: 'delete it'}).answered;
      expect(results(world.fake.requests[1]!)).toEqual([{error: expect.stringContaining(words)}]);
      expect(out.proposals).toEqual([]);
      expect(commands(world)).toEqual([]);
    }
  });

  test('an item he acted on shows once, as his line: it drops out of the answer\'s cited items, which keep the rest', async () => {
    const world = await pageWorld();
    const [task, other] = [rent(world), dinner(world)];
    let step = 0;
    const out = await asking(world, {complete_items: 'allow', delete_items: 'deny'}, () => {
      step += 1;
      if (step === 1) return {calls: [{name: 'list_items', input: {from: '2026-10-01', to: '2026-10-31'}}]};
      if (step === 2) return {calls: [completeRent(world)]};
      return answer({text: 'Done, and dinner is still on.', item_keys: [String(task.id), String(other.id)]});
    }, {question: 'mark pay rent done; is dinner still on?'}).answered;
    expect(out.actions).toMatchObject([{kind: 'complete', item_id: task.id}]);
    expect(out.items.map(item => item.title)).toEqual(['Dinner with Sam']);
    expect((await world.c.send('GET', `/api/alfred/conversations/${out.conversation_id}`)).body.turns.at(-1).items.map((item: {title: string}) => item.title)).toEqual(['Dinner with Sam']);
  });

  test('a complete or delete the user pressed is said before the next question', async () => {
    const world = await pageWorld();
    const out = await asking(world, {}, calling(completeRent(world)), {question: 'mark pay rent done'}).answered;
    await world.c.send('POST', '/api/alfred/acted', {body: {turn_id: out.turn_id, index: 0}});
    world.fake.answer(() => answer({text: 'OK.'}));
    await askAlfred(world.w.store, {question: 'thanks', conversation_id: out.conversation_id}, {endpoints: world.fake.endpoints, timeoutMs: 2000});
    expect(JSON.stringify(world.fake.requests.at(-1)!.body.messages.at(-1))).toContain('The user completed the task \\"Pay rent\\", as you proposed.');
  });
});
