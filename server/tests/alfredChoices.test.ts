// Alfred's choices over the seed, the model faked at the HTTP boundary (tests/fakeModels.ts): an
// answer that asks which of a few things the user means keeps its choices with its turn, a set that
// fails Setpoint's rules is dropped, and a check-in's run offers none. A press sends the choice's words
// as the next question, and the server checks them against the choices of the answer before it. A
// pressed choice's words are Alfred's, so they are never the user's own message: a check-in quoting
// them is refused, while the earlier typed message, the same words typed and a "press" of words that
// weren't offered all count. A proposal and a draft quote nothing: in a chat that hasn't read mail
// they're made after a press as after a typed message (in one that has, the intent check never sees
// the pressed words: alfredIntent.test.ts). A choice an older answer offered counts as pressed too,
// and a reminder set from a later proposal records the typed message.
import {eq} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {answerChoices, CHOICE_MAX} from '../src/domain/alfredChoices.ts';
import * as t from '../src/db/schema.ts';
import {setSecret} from '../src/secrets/store.ts';
import {answer, DAY, pageWorld, runDue, setUp} from './alfredWorld.ts';
import {FAKE_KEYS, fakeModels} from './fakeModels.ts';
import type {FakeAnswer, FakeRequest} from './fakeModels.ts';
import {ask, signedIn, world} from './helpers.ts';

type Block = {type: string; text?: string; content?: string};
const blocksOf = (message: {content: string | Block[]}) => (typeof message.content === 'string' ? [{type: 'text', text: message.content}] : message.content);
/** The tool results the request's last message carries, parsed (an earlier answer's own {shown} left out). */
const results = (request: FakeRequest) => blocksOf(request.body.messages.at(-1)).filter(block => block.type === 'tool_result')
  .map(block => JSON.parse(String(block.content)) as Record<string, unknown>).filter(result => !('shown' in result));
const call = (name: string, input: Record<string, unknown>): FakeAnswer => ({calls: [{name, input}]});

const DENTIST = 'Dentist · Tue 3:00 PM';
const CLEANING = 'Cleaning · Thu 10:00 AM';
const REFUSED = 'owner_instruction must be one of the user\'s own messages';

async function choicesWorld() {
  const fake = await fakeModels();
  const w = world({seed: true});
  w.store.db.delete(t.alfredCheckIns).run();
  w.store.db.delete(t.alfredConversations).run();
  setSecret(w.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
  const options = {endpoints: fake.endpoints, timeoutMs: 2000};
  const c = await signedIn(w, {alfred: options, drafting: options});
  return {w, c, fake};
}
type ChoicesWorld = Awaited<ReturnType<typeof choicesWorld>>;

/** Alfred answers with `choices` (and no tool call). */
const asking = (fake: ChoicesWorld['fake'], choices: unknown, text = 'Which one?') => fake.answer(() => answer({text, choices, name: 'Which one'}));

/** Alfred makes `first`, writes a short body once a draft is readied, then answers with what the tool said. */
function script(fake: ChoicesWorld['fake'], first: FakeAnswer) {
  fake.answer(request => {
    const said = results(request);
    if (!said.length) return first;
    if (said.some(one => one.addressed)) return call('write_body', {text: 'Hi,\n\nRunning late.'});
    return answer({text: said.map(one => (one.error ? String(one.error) : 'Done.')).join(' ')});
  });
}

/** A typed question answered with two choices, then the first choice pressed with Alfred making `then`. */
async function pressed(world: ChoicesWorld, typed: string, choices: string[], then: FakeAnswer, press: Record<string, unknown> = {}) {
  asking(world.fake, choices);
  const first = await ask(world.c, {question: typed});
  expect(first.body.choices).toEqual(choices);
  script(world.fake, then);
  const out = await ask(world.c, {question: choices[0], conversation_id: first.body.conversation_id, choice: true, ...press});
  return {first, out};
}

const proposal = () => call('propose_item', {kind: 'event', title: 'Dentist', date: '2026-10-13', start_time: '15:00'});
const draft = (_instruction: string, to = 'Sam Ortiz') => call('draft_email', {kind: 'new', to, subject: 'Running late'});
const checkIn = (instruction: string) => call('set_check_in', {owner_instruction: instruction, what: 'Has the dentist confirmed?', title: 'Dentist', date: '2026-10-09', note: ''});

/** What each tool made for an answer. */
const made = {
  proposal: (body: {proposals: unknown[]}) => body.proposals.length,
  draft: (body: {drafts?: unknown[]}) => body.drafts?.length ?? 0,
  'check-in': (body: {check_ins?: unknown[]}) => body.check_ins?.length ?? 0,
};
const TOOLS: [keyof typeof made, string, (instruction: string) => FakeAnswer][] = [
  ['proposal', 'move the dentist one to Tuesday at 3', proposal],
  ['draft', 'email Sam that I\'m running late', draft],
  ['check-in', 'check Friday whether the dentist has confirmed', checkIn],
];

describe('an answer\'s choices', () => {
  test('kept with its turn and returned, there again when the chat is read back, and a press marks the next turn as pressed', async () => {
    const world = await choicesWorld();
    const {first, out} = await pressed(world, 'when is my dentist appointment?', [DENTIST, CLEANING], answer({text: 'Tue at 3:00 PM.'}));
    expect(first.body.pressed).toBe(false);
    expect(out.body).toMatchObject({question: DENTIST, pressed: true, choices: []});
    const chat = (await world.c.send('GET', `/api/alfred/conversations/${first.body.conversation_id}`)).body;
    expect(chat.turns.map((turn: {choices: string[]; pressed: boolean}) => [turn.choices, turn.pressed])).toEqual([[[DENTIST, CLEANING], false], [[], true]]);
    const rows = world.w.store.db.select().from(t.alfredTurns).where(eq(t.alfredTurns.conversationId, first.body.conversation_id)).all();
    expect(rows.map(row => [row.choices, row.pressed])).toEqual([[[DENTIST, CLEANING], false], [[], true]]);
  });

  test('an answer that couldn\'t find it offers none', async () => {
    const {c, fake} = await choicesWorld();
    fake.answer(() => answer({found: false, text: '', choices: [DENTIST, CLEANING]}));
    const out = await ask(c, {question: 'when is my dentist appointment?'});
    expect(out.body.choices).toEqual([]);
  });

  test('a check-in\'s run offers none', async () => {
    const {w, fake, worker} = await pageWorld();
    const id = setUp(w, null, -DAY);
    fake.answer(() => answer({text: 'Which confirmation?', choices: [DENTIST, CLEANING], quiet: false}));
    await runDue(w, worker);
    const run = w.store.db.select().from(t.alfredCheckIns).where(eq(t.alfredCheckIns.id, id)).get()!;
    const turns = w.store.db.select().from(t.alfredTurns).where(eq(t.alfredTurns.conversationId, run.runConversationId!)).all();
    expect(turns.map(turn => turn.choices)).toEqual([[]]);
  });

  test.each<[string, unknown, string[]]>([
    ['two', [DENTIST, CLEANING], [DENTIST, CLEANING]],
    ['four, trimmed', [` ${DENTIST} `, CLEANING, 'Checkup · Fri', 'X-ray · Mon'], [DENTIST, CLEANING, 'Checkup · Fri', 'X-ray · Mon']],
    ['none given', undefined, []],
    ['not a list', DENTIST, []],
    ['one', [DENTIST], []],
    ['five', [DENTIST, CLEANING, 'Checkup · Fri', 'X-ray · Mon', 'Filling · Wed'], []],
    ['an empty one', [DENTIST, '  '], []],
    ['a repeated one', [DENTIST, CLEANING, DENTIST], []],
    ['repeated but for case and spacing', [DENTIST, 'dentist  · tue 3:00 pm'], []],
    ['one not words', [DENTIST, 3], []],
    ['one too long', [DENTIST, 'x'.repeat(CHOICE_MAX + 1)], []],
    ['one at the limit', [DENTIST, 'x'.repeat(CHOICE_MAX)], [DENTIST, 'x'.repeat(CHOICE_MAX)]],
  ])('%s', (_name, given, kept) => {
    expect(answerChoices(given)).toEqual(kept);
  });

  test('a set that fails is dropped and the answer shows without them', async () => {
    const {c, fake} = await choicesWorld();
    asking(fake, [DENTIST, DENTIST]);
    const out = await ask(c, {question: 'when is my dentist appointment?'});
    expect(out.body).toMatchObject({answer: 'Which one?', choices: []});
  });
});

describe('a pressed choice is not the user\'s own ask', () => {
  test('a check-in quoting the pressed words is refused, and one quoting the earlier typed message goes through', async () => {
    const world = await choicesWorld();
    const typed = 'check Friday whether the dentist has confirmed';
    const refused = await pressed(world, typed, [DENTIST, CLEANING], checkIn(DENTIST));
    expect(refused.out.body.answer).toContain(REFUSED);
    expect(refused.out.body.check_ins).toEqual([]);

    const allowed = await pressed(world, typed, [DENTIST, CLEANING], checkIn(typed));
    expect(allowed.out.body.answer).not.toContain(REFUSED);
    expect(allowed.out.body.check_ins).toHaveLength(1);
  });

  test.each<[keyof typeof made, string, string[], FakeAnswer]>([
    ['proposal', 'move the dentist one to Tuesday at 3', [DENTIST, CLEANING], proposal()],
    ['draft', 'email Sam that I\'m running late', ['Sam Ortiz · sam.ortiz@example.org', 'Sam Lee · sam.lee@example.com'], draft('')],
  ])('a %s quotes nothing, so in a chat that hasn\'t read mail it\'s made after a press, with no intent check', async (kind, typed, choices, make) => {
    const world = await choicesWorld();
    const {out} = await pressed(world, typed, choices, make);
    expect(out.body.pressed).toBe(true);
    expect(made[kind](out.body)).toBe(1);
    expect(world.fake.intents).toEqual([]);
  });

  test.each(TOOLS)('a %s quoting the same words typed goes through', async (kind, typed, make) => {
    const world = await choicesWorld();
    asking(world.fake, [DENTIST, CLEANING]);
    const first = await ask(world.c, {question: typed});
    script(world.fake, make(DENTIST));
    const out = await ask(world.c, {question: DENTIST, conversation_id: first.body.conversation_id});
    expect(out.body.pressed).toBe(false);
    expect(out.body.answer).not.toContain(REFUSED);
    expect(made[kind](out.body)).toBe(1);
  });

  test.each(TOOLS)('a "press" of words the answer didn\'t offer is typed, and a %s may quote it', async (kind, typed, make) => {
    const world = await choicesWorld();
    asking(world.fake, [DENTIST, CLEANING]);
    const first = await ask(world.c, {question: typed});
    script(world.fake, make('the other one'));
    const out = await ask(world.c, {question: 'the other one', conversation_id: first.body.conversation_id, choice: true});
    expect(out.body.pressed).toBe(false);
    expect(made[kind](out.body)).toBe(1);
  });

  test('a press after an answer with no choices is typed', async () => {
    const world = await choicesWorld();
    asking(world.fake, []);
    const first = await ask(world.c, {question: 'when is my dentist appointment?'});
    script(world.fake, proposal());
    const out = await ask(world.c, {question: DENTIST, conversation_id: first.body.conversation_id, choice: true});
    expect(out.body.pressed).toBe(false);
    expect(out.body.proposals).toHaveLength(1);
  });

  test('a choice an older answer offered, pressed later (a page not yet showing the reply), is pressed too, and can\'t be quoted', async () => {
    const world = await choicesWorld();
    const typed = 'check Friday whether the dentist has confirmed';
    asking(world.fake, [DENTIST, CLEANING]);
    const first = await ask(world.c, {question: typed});
    asking(world.fake, []);
    await ask(world.c, {question: 'the Tuesday one', conversation_id: first.body.conversation_id});
    script(world.fake, checkIn(DENTIST));
    const out = await ask(world.c, {question: DENTIST, conversation_id: first.body.conversation_id, choice: true});
    expect(out.body.pressed).toBe(true);
    expect(out.body.answer).toContain(REFUSED);
    expect(out.body.check_ins).toEqual([]);
  });

  test('a task proposed after a press and set as a reminder instead records the typed message that asked for it, not the pressed words', async () => {
    const world = await choicesWorld();
    const typed = 'remind me to call the dentist Tuesday';
    const task = call('propose_item', {kind: 'task', title: 'Call the dentist', date: '2026-10-13'});
    const {first, out} = await pressed(world, typed, [DENTIST, CLEANING], task);
    expect(out.body.proposals).toHaveLength(1);
    const set = await world.c.send('POST', `/api/alfred/turns/${out.body.turn_id}/proposals/0/reminder`, {body: {title: 'Call the dentist', due_date: '2026-10-13', due_at: null}});
    expect(set.status).toBe(200);
    const row = world.w.store.db.select().from(t.alfredCheckIns).where(eq(t.alfredCheckIns.id, set.body.check_in_id)).get()!;
    expect(row).toMatchObject({asked: typed, askedAt: first.body.at});
  });

  test('a later typed question still can\'t have the pressed words quoted', async () => {
    const world = await choicesWorld();
    const typed = 'move the dentist one to Tuesday at 3';
    const {first} = await pressed(world, typed, [DENTIST, CLEANING], answer({text: 'Tuesday\'s, then.'}));
    script(world.fake, checkIn(DENTIST));
    const out = await ask(world.c, {question: 'yes, go ahead', conversation_id: first.body.conversation_id});
    expect(out.body.answer).toContain(REFUSED);
    expect(out.body.check_ins).toEqual([]);
  });

  test('an address in a pressed choice doesn\'t count as one the user typed', async () => {
    const world = await choicesWorld();
    const typed = 'email Zelda that I\'m running late';
    const choices = ['zelda@nowhere.example', 'zelda@elsewhere.example'];
    const {out} = await pressed(world, typed, choices, draft(typed, choices[0]));
    expect(out.body.answer).toContain('No one matching "zelda@nowhere.example" is in the user\'s mail');
    expect(out.body.drafts).toEqual([]);
  });
});
