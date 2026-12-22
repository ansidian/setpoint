// Whether a chat has read mail, and the intent check in such a chat, over the seed with the model
// faked at the HTTP boundary (tests/fakeModels.ts, which answers the check apart from Alfred's turns).
// The server decides the taint from the tools that ran and how the chat was opened, and keeps it with
// the chat. In a chat that has read mail, a draft or a check-in under Always allow first meets the
// check: its request holds only the user's last three typed messages, the kind of thing and how many.
// Asked, he makes it; not asked, can't tell or a failed call, it drops to the pause Ask uses. A chat
// that hasn't read mail meets no check, and a row on Ask just asks.
import {CLAUDE_MODELS} from '@setpoint/shared';
import type {AnswerOut, AskPauseOut} from '@setpoint/shared';
import {eq} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {askAlfred, stopAlfred} from '../src/alfred/ask.ts';
import {INTENT_KINDS, INTENT_TOOL_NAME, intentInput} from '../src/alfred/intent.ts';
import * as t from '../src/db/schema.ts';
import {opensWithMail, readsMail} from '../src/domain/alfredTaint.ts';
import {updateSettings} from '../src/settings.ts';
import type {FakeAnswer, FakeRequest} from './fakeModels.ts';
import {answer, chatRow, DAY, idOf, pageWorld, runDue, setUp} from './alfredWorld.ts';

const THEO = 55;
const BODY = 'Hi Theo,\n\nIs there parking near the cabin?\n\nThanks!';
const REPLY = 'Draft a reply to Theo asking about parking';
const DRAFT = {name: 'draft_email', input: {kind: 'reply', message_id: THEO}};
const CHECK_IN = {name: 'set_check_in', input: {owner_instruction: 'Check Friday whether Theo has replied', what: 'Has Theo replied?', title: 'Theo', date: '2026-10-09', note: ''}};
let asks = 0;

type Block = {type: string; content?: string};
/** The tool results this request's last message carries, parsed (an earlier answer's own {shown} left out). */
const results = (request: FakeRequest) => {
  const content = (request.body.messages as {content: string | Block[]}[]).at(-1)!.content;
  return (typeof content === 'string' ? [] : content).filter(block => block.type === 'tool_result')
    .map(block => JSON.parse(String(block.content)) as Record<string, unknown>).filter(result => !('shown' in result));
};

/** Alfred: he calls `first`; once a draft is readied he writes its body; then he answers with what the tools said. */
const making = (first: {name: string; input: unknown}) => (request: FakeRequest): FakeAnswer => {
  const said = results(request);
  if (!said.length) return {calls: [first]};
  if (said.some(one => one.addressed)) return {calls: [{name: 'write_body', input: {text: BODY}}]};
  return answer({text: said.map(one => (one.error ? String(one.error) : 'Done.')).join(' '), name: 'Theo'});
};

/** A question asked as the page asks it (an ask id), its pauses heard; `paused` waits for the next. */
function asking(world: Awaited<ReturnType<typeof pageWorld>>, input: {question: string; message_id?: number; conversation_id?: number; choice?: boolean; context?: Record<string, unknown>}) {
  asks += 1;
  const askId = `ask-intent-${String(asks).padStart(4, '0')}`;
  const pauses: AskPauseOut[] = [];
  let heard: (pause: AskPauseOut) => void = () => {};
  const waiting = new Promise<AskPauseOut>(resolve => (heard = resolve));
  const answered: Promise<AnswerOut> = askAlfred(world.w.store, {...input, ask_id: askId} as Parameters<typeof askAlfred>[1], {endpoints: world.fake.endpoints, timeoutMs: 2000}, {
    paused: pause => {
      pauses.push(pause);
      heard(pause);
    },
  });
  const reply = async (allow: boolean) => world.c.send('POST', `/api/alfred/asks/${askId}/pause`, {body: {pause_id: (await waiting).pause_id, allow}});
  return {answered, paused: () => waiting, pauses, reply, stop: () => stopAlfred(world.w.store, askId)};
}

/** A plain answer, for the turns before the one that makes something. */
const says = (world: Awaited<ReturnType<typeof pageWorld>>, text: string, more: Record<string, unknown> = {}) => world.fake.answer(() => answer({text, name: 'Theo', ...more}));

const usage = (world: Awaited<ReturnType<typeof pageWorld>>) => world.w.store.db.select().from(t.aiUsage).all();
const drafts = (world: Awaited<ReturnType<typeof pageWorld>>) => world.w.store.db.select().from(t.drafts).all().length;

describe('whether a chat has read mail, as a table', () => {
  test.each<[string, boolean]>([
    ['search_mail', true],
    ['get_email', true],
    ['read_attachment', true],
    ['draft_email', true],
    ['revise_draft', true],
    ['search_jobs', true],
    ['get_application', true],
    ['propose_fix', true],
    ['list_items', false],
    ['search_calendar', false],
    ['propose_item', false],
    ['propose_change', false],
    ['set_check_in', false],
    ['write_body', false],
  ])('running %s: %s', (tool, tainted) => {
    expect(readsMail(tool, ['search_jobs', 'get_application', 'list_needs_you', 'jobs_for_emails', 'propose_fix'])).toBe(tainted);
  });

  test.each<[string, Parameters<typeof opensWithMail>[0], boolean]>([
    ['a plain question', {}, false],
    ['asked from a page with an event or a task open', {}, false],
    ['Ask about this email', {email: true}, true],
    ['asked from a page with an email open', {emailOpen: true}, true],
    ['asked from a page with an application open', {applicationOpen: true}, true],
    ['a check-in\'s run', {run: true}, true],
  ])('opened as %s: %s', (_way, opening, tainted) => {
    expect(opensWithMail(opening)).toBe(tainted);
  });
});

describe('the server keeps the taint with the chat', () => {
  test.each<[string, {name: string; input: unknown}, boolean]>([
    ['a mail search', {name: 'search_mail', input: {query: 'lease renewal'}}, true],
    ['an email read', {name: 'get_email', input: {message_id: THEO}}, true],
    ['a PDF asked for', {name: 'read_attachment', input: {message_id: THEO, attachment_id: 1}}, true],
    ['a calendar search', {name: 'search_calendar', input: {query: 'dinner'}}, false],
    ['a calendar range', {name: 'list_items', input: {from: '2026-10-05', to: '2026-10-11'}}, false],
  ])('%s in a new chat: read mail %s', async (_read, call, tainted) => {
    const world = await pageWorld();
    world.fake.answer(request => (results(request).length ? answer({text: 'Done.', name: 'Reads'}) : {calls: [call]}));
    const out = await asking(world, {question: 'what\'s new?'}).answered;
    expect(chatRow(world.w, out.conversation_id)!.readMail).toBe(tainted);
  });

  test.each<[string, Record<string, unknown>, boolean]>([
    ['Ask about this email', {message_id: THEO}, true],
    ['an email open', {context: {page: 'inbox', email_id: THEO}}, true],
    ['an application open', {context: {page: 'jobs', application_id: 1}}, true],
    ['an event open', {context: {page: 'calendar', item: {id: 1}}}, false],
    ['nothing open', {context: {page: 'inbox'}}, false],
  ])('opened with %s and answered without a tool: read mail %s', async (_way, input, tainted) => {
    const world = await pageWorld();
    says(world, 'Done.');
    const out = await asking(world, {question: 'what is this?', ...input}).answered;
    expect(chatRow(world.w, out.conversation_id)!.readMail).toBe(tainted);
  });

  test('once read, a chat stays so: a follow-up that reads nothing keeps it', async () => {
    const world = await pageWorld();
    world.fake.answer(request => (results(request).length ? answer({text: 'Done.', name: 'Lease'}) : {calls: [{name: 'search_mail', input: {query: 'lease'}}]}));
    const first = await asking(world, {question: 'when is the lease due?'}).answered;
    says(world, 'Sure.');
    await asking(world, {question: 'thanks', conversation_id: first.conversation_id}).answered;
    expect(chatRow(world.w, first.conversation_id)!.readMail).toBe(true);
  });

  test('a stopped turn that had read mail keeps the taint with what it read', async () => {
    const world = await pageWorld();
    world.fake.answer(request => (results(request).length ? {calls: [{name: 'answer', input: {found: true, text: 'Still writing', source_ids: []}}], holdAfter: 3} : {calls: [{name: 'search_mail', input: {query: 'lease'}}]}));
    const question = asking(world, {question: 'when is the lease due?'});
    await world.fake.paused();
    question.stop();
    const out = await question.answered;
    expect(out.stopped).toBe(true);
    expect(chatRow(world.w, out.conversation_id)!.readMail).toBe(true);
  });

  test('a check-in\'s run chat has read mail', async () => {
    const world = await pageWorld();
    const id = setUp(world.w, null, -DAY);
    world.fake.answer(() => answer({text: 'Not yet.', quiet: false}));
    await runDue(world.w, world.worker);
    const run = world.w.store.db.select().from(t.alfredCheckIns).where(eq(t.alfredCheckIns.id, id)).get()!;
    expect(chatRow(world.w, run.runConversationId!)!.readMail).toBe(true);
  });
});

describe('the intent check', () => {
  test('a chat that hasn\'t read mail makes a draft with no check call', async () => {
    const world = await pageWorld();
    world.fake.answer(making({name: 'draft_email', input: {kind: 'new', to: 'Sam Ortiz', subject: 'Running late'}}));
    const out = await asking(world, {question: 'email Sam Ortiz that I\'m running late'}).answered;
    expect(out.drafts).toHaveLength(1);
    expect(world.fake.intents).toEqual([]);
    expect(usage(world).map(row => row.purpose)).not.toContain('alfred_intent');
  });

  test('in a chat that has read mail, a passing check makes the draft, the check on the triage model and in the ledger as alfred_intent', async () => {
    const world = await pageWorld();
    world.fake.answer(making(DRAFT));
    const question = asking(world, {question: REPLY, message_id: THEO});
    const out = await question.answered;
    expect(question.pauses).toEqual([]);
    expect(out.drafts).toHaveLength(1);
    expect(world.fake.intents).toHaveLength(1);
    expect(world.fake.intents[0]!.model).toBe(CLAUDE_MODELS.sonnet.id);
    expect(world.fake.intents[0]!.body.tools.map((tool: {name: string}) => tool.name)).toEqual([INTENT_TOOL_NAME]);
    expect(usage(world).filter(row => row.purpose === 'alfred_intent')).toMatchObject([{model: CLAUDE_MODELS.sonnet.id, messageId: null}]);
  });

  test.each<[string, FakeAnswer]>([
    ['not asked', {tool: {verdict: 'not_asked'}}],
    ['can\'t tell', {tool: {verdict: 'unclear'}}],
    ['no verdict', {tool: {verdict: 'maybe'}}],
    ['no tool call', 'no_tool'],
    ['a failed call', 'overloaded'],
    ['a refused key', {status: 401, body: {type: 'error', error: {type: 'authentication_error', message: 'invalid x-api-key'}}}],
  ])('%s drops the draft to Ask: it pauses on the same line as Ask, Allow makes it and Deny doesn\'t', async (_verdict, verdict) => {
    for (const allow of [true, false]) {
      const world = await pageWorld();
      world.fake.intent(() => verdict);
      world.fake.answer(making(DRAFT));
      const before = drafts(world);
      const question = asking(world, {question: REPLY, message_id: THEO});
      const pause = await question.paused();
      expect(pause.line).toBe('Write a reply to Theo Walsh');
      expect(world.w.store.db.select().from(t.alfredPauses).all()).toMatchObject([{tool: 'draft_email', outcome: null}]);
      expect((await question.reply(allow)).status).toBe(204);
      const out = await question.answered;
      expect(out.drafts).toHaveLength(allow ? 1 : 0);
      expect(drafts(world)).toBe(before + (allow ? 1 : 0));
      if (!allow) expect(out.answer).toContain('The user denied this.');
    }
  });

  test('a check-in the check can\'t confirm pauses too, and a check that confirms sets it up', async () => {
    for (const verdict of ['not_asked', 'asked']) {
      const world = await pageWorld();
      world.fake.intent(() => ({tool: {verdict}}));
      world.fake.answer(making(CHECK_IN));
      const question = asking(world, {question: 'Check Friday whether Theo has replied', message_id: THEO});
      if (verdict === 'asked') {
        expect((await question.answered).check_ins).toHaveLength(1);
        continue;
      }
      expect((await question.paused()).line).toBe('Set a check-in for Fri, Oct 9, 9:00 AM');
      await question.reply(true);
      expect((await question.answered).check_ins).toHaveLength(1);
      expect(world.fake.intents[0]!.input).toContain(INTENT_KINDS.set_check_in!);
    }
  });

  test('its request holds exactly the last three typed messages, the kind and how many: no pressed choice, no mail, nothing from the call', async () => {
    const world = await pageWorld();
    says(world, 'He asks about the cabin.');
    const first = await asking(world, {question: 'What does Theo want?', message_id: THEO}).answered;
    const chat = first.conversation_id;
    says(world, 'Saturday.');
    await asking(world, {question: 'When is the trip?', conversation_id: chat}).answered;
    says(world, 'Which part?', {choices: ['The parking', 'The games']});
    await asking(world, {question: 'Draft a reply to Theo', conversation_id: chat}).answered;
    says(world, 'About the parking, then.');
    expect((await asking(world, {question: 'The parking', conversation_id: chat, choice: true}).answered).pressed).toBe(true);
    world.fake.answer(making(DRAFT));
    const out = await asking(world, {question: 'go ahead', conversation_id: chat}).answered;
    expect(out.drafts).toHaveLength(1);
    const [request] = world.fake.intents;
    expect(world.fake.intents).toHaveLength(1);
    expect(request!.input).toBe(intentInput(['When is the trip?', 'Draft a reply to Theo', 'go ahead'], INTENT_KINDS.draft_email!, 1));
    expect(request!.body.messages).toHaveLength(1);
    // Nothing from his mail: not the email's sender, subject or words, nor the pressed choice.
    const sent = JSON.stringify(request!.body);
    const email = world.w.store.db.select().from(t.messages).where(eq(t.messages.id, THEO)).get()!;
    for (const mail of [email.subject, email.fromAddress, 'The parking', 'Cabin']) expect(sent).not.toContain(mail);
  });

  test('a fourth typed message pushes the oldest out', async () => {
    const world = await pageWorld();
    says(world, 'Noted.');
    const chat = (await asking(world, {question: 'one', message_id: THEO}).answered).conversation_id;
    for (const question of ['two', 'three']) await asking(world, {question, conversation_id: chat}).answered;
    world.fake.answer(making(DRAFT));
    expect((await asking(world, {question: 'four', conversation_id: chat}).answered).drafts).toHaveLength(1);
    expect(world.fake.intents.at(-1)!.input).toBe(intentInput(['two', 'three', 'four'], INTENT_KINDS.draft_email!, 1));
  });

  test('a request four typed messages back isn\'t seen, so acting on it pauses', async () => {
    const world = await pageWorld();
    // The check, as a model would: asked only when the messages it's given ask for a reply.
    world.fake.intent(request => ({tool: {verdict: /draft a reply/i.test(request.input) ? 'asked' : 'unclear'}}));
    says(world, 'Who should it be to?');
    const chat = (await asking(world, {question: REPLY, message_id: THEO}).answered).conversation_id;
    for (const question of ['what does he say about parking?', 'and the date?']) {
      says(world, 'Saturday.');
      await asking(world, {question, conversation_id: chat}).answered;
    }
    world.fake.answer(making(DRAFT));
    const question = asking(world, {question: 'ok, do it', conversation_id: chat});
    expect((await question.paused()).line).toBe('Write a reply to Theo Walsh');
    expect(world.fake.intents.at(-1)!.input).not.toContain(REPLY);
    await question.reply(true);
    expect((await question.answered).drafts).toHaveLength(1);
  });

  test('a row already on Ask just asks, with no check', async () => {
    const world = await pageWorld();
    updateSettings(world.w.store, {alfred: {permissions: {write_drafts: 'ask'}}});
    world.fake.answer(making(DRAFT));
    const question = asking(world, {question: REPLY, message_id: THEO});
    await question.paused();
    expect(world.fake.intents).toEqual([]);
    await question.reply(true);
    expect((await question.answered).drafts).toHaveLength(1);
  });

  test('a follow-up in a check-in\'s run chat is checked, and the run\'s question isn\'t one of the user\'s messages', async () => {
    const world = await pageWorld();
    const id = setUp(world.w, null, -DAY, {sourceIds: [idOf(world.w, 'Lease renewal terms')]});
    world.fake.answer(() => answer({text: 'Not yet.', quiet: false}));
    await runDue(world.w, world.worker);
    const chat = world.w.store.db.select().from(t.alfredCheckIns).where(eq(t.alfredCheckIns.id, id)).get()!.runConversationId!;
    world.fake.answer(making({name: 'draft_email', input: {kind: 'new', to: 'Sam Ortiz', subject: 'Lease'}}));
    const out = await asking(world, {question: 'email Sam Ortiz about it', conversation_id: chat}).answered;
    expect(out.drafts).toHaveLength(1);
    expect(world.fake.intents.map(request => request.input)).toEqual([intentInput(['email Sam Ortiz about it'], INTENT_KINDS.draft_email!, 1)]);
  });

  test('the run\'s question stays out once its check-in is deleted', async () => {
    const world = await pageWorld();
    const id = setUp(world.w, null, -DAY);
    world.fake.answer(() => answer({text: 'Not yet.', quiet: false}));
    await runDue(world.w, world.worker);
    const chat = world.w.store.db.select().from(t.alfredCheckIns).where(eq(t.alfredCheckIns.id, id)).get()!.runConversationId!;
    expect((await world.c.send('DELETE', `/api/alfred/check-ins/${id}`)).status).toBe(204);
    world.fake.answer(making({name: 'draft_email', input: {kind: 'new', to: 'Sam Ortiz', subject: 'Lease'}}));
    await asking(world, {question: 'email Sam Ortiz about it', conversation_id: chat}).answered;
    expect(world.fake.intents.map(request => request.input)).toEqual([intentInput(['email Sam Ortiz about it'], INTENT_KINDS.draft_email!, 1)]);
  });

  test('Stop during the check ends the turn as Stop does, with nothing made', async () => {
    const world = await pageWorld();
    let checking: () => void = () => {};
    const checked = new Promise<void>(resolve => (checking = resolve));
    world.fake.intent(() => {
      checking();
      return 'hang';
    });
    world.fake.answer(making(DRAFT));
    const question = asking(world, {question: REPLY, message_id: THEO});
    await checked;
    question.stop();
    const out = await question.answered;
    expect(out).toMatchObject({stopped: true, drafts: []});
    expect(question.pauses).toEqual([]);
  });
});
