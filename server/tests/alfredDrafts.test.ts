// Alfred's drafts over the seed, with the model faked at the HTTP boundary (tests/fakeModels.ts):
// Alfred's turns stream, and Help me write's turn (the body) is the fake's `write_draft` call. The
// seed's Theo Walsh thread is the reply (his last email is 55, on the Personal account), Sam Lee wrote
// to the user and the user wrote to Sam Ortiz, so "Sam" is two people. Sending goes through the send
// worker's own path on the dev provider: no test sends mail or reaches a provider.
import {SEND_HOLD_MS} from '@setpoint/shared';
import {plainText} from '@setpoint/shared/richText';
import type {Block as RichBlock} from '@setpoint/shared/richText';
import {and, eq, lte} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {askRun, STOPPED_NOTE, STOPPED_UNSAVED} from '../src/alfred/ask.ts';
import {alfredTools} from '../src/alfred/prompt.ts';
import * as t from '../src/db/schema.ts';
import {devProvider} from '../src/providers/dev/index.ts';
import {setSecret} from '../src/secrets/store.ts';
import {SendWorker} from '../src/sending/worker.ts';
import {SyncEngine} from '../src/sync/engine.ts';
import {Adapters} from '../src/sync/registry.ts';
import {FAKE_KEYS, fakeModels} from './fakeModels.ts';
import type {FakeAnswer, FakeRequest} from './fakeModels.ts';
import {ask, signedIn, world} from './helpers.ts';
import type {World} from './helpers.ts';

const THEO = 55;
const PERSONAL = 2;
const REPLY = 'Draft a reply to Theo asking about parking';
const BODY = 'Hi Theo,\n\nIs there parking near the cabin?\n\nThanks!';
const plain = (body: RichBlock[]) => plainText(body).trim();
const paragraph = (text: string) => ({type: 'paragraph', runs: [{text, marks: [], href: null}]});

type Block = {type: string; text?: string; content?: string; is_error?: boolean};
const blocksOf = (message: {content: string | Block[]}) => (typeof message.content === 'string' ? [{type: 'text', text: message.content}] : message.content);
const isWriter = (request: FakeRequest) => (request.body.tools as {name: string}[]).some(tool => tool.name === 'write_draft');
/** The tool results the request's last message carries, parsed. */
// The earlier answer's own result ({shown}), which a follow-up's first request carries, isn't one.
const results = (request: FakeRequest) => blocksOf(request.body.messages.at(-1)).filter(block => block.type === 'tool_result')
  .map(block => JSON.parse(String(block.content)) as Record<string, unknown>).filter(result => !('shown' in result));
/** The latest user words in the request. */
const asked = (request: FakeRequest) => blocksOf(request.body.messages.at(-1)).filter(block => block.type === 'text').map(block => block.text).join('');
const answer = (text: string): FakeAnswer => ({calls: [{name: 'answer', input: {found: true, text, source_ids: [], name: 'Theo · parking'}}]});
const call = (name: string, input: Record<string, unknown>): FakeAnswer => ({calls: [{name, input}]});

/**
 * The fake as Alfred and Help me write: Alfred makes `first` (a call, or several), then answers with
 * what the tool said; Help me write writes `body`.
 */
function script(fake: Awaited<ReturnType<typeof fakeModels>>, first: (request: FakeRequest) => FakeAnswer, body: string | ((request: FakeRequest) => FakeAnswer) = BODY) {
  fake.answer(request => {
    if (isWriter(request)) return typeof body === 'string' ? call('write_draft', {text: body}) : body(request);
    const said = results(request);
    if (!said.length) return first(request);
    return answer(said.map(one => (one.error ? String(one.error) : 'Ready in Drafts.')).join(' '));
  });
}

async function draftWorld(withEngine = false) {
  const fake = await fakeModels();
  const w = world({seed: true});
  w.store.db.delete(t.alfredCheckIns).run();
  w.store.db.delete(t.alfredConversations).run();
  setSecret(w.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
  const engine: SyncEngine | null = withEngine ? new SyncEngine({store: w.store, adapters: new Adapters({}, devProvider()), workers: [new SendWorker({
    store: w.store, send: (sourceId, mail) => engine!.sendMail(sourceId, mail), findSent: (sourceId, query) => engine!.findSent(sourceId, query),
    attachment: (sourceId, message, id) => engine!.attachment(sourceId, message, id),
    emailSource: (sourceId, message) => engine!.emailSource(sourceId, message),
  })]}) : null;
  const options = {endpoints: fake.endpoints, timeoutMs: 2000};
  const c = await signedIn(w, {alfred: options, drafting: options, ...(engine ? {engine} : {})});
  return {w, c, fake, engine};
}

const drafts = (w: World) => w.store.db.select().from(t.drafts).all();
const turns = (w: World) => w.store.db.select().from(t.alfredTurns).all();
const draftRow = (w: World, id: number) => w.store.db.select().from(t.drafts).where(eq(t.drafts.id, id)).get();
const card = async (c: Awaited<ReturnType<typeof draftWorld>>['c'], turnId: number, index = 0) => (await c.send('GET', `/api/alfred/turns/${turnId}/drafts/${index}`)).body;
const replyTo = (question = REPLY): FakeAnswer => call('draft_email', {owner_instruction: question, kind: 'reply', message_id: THEO});

describe('a reply Alfred drafts', () => {
  test('it answers Theo\'s newest email from the account it came to, its body Help me write\'s, saved to Drafts with the answer and recorded under mail_drafts', async () => {
    const {w, c, fake} = await draftWorld();
    const before = drafts(w).length;
    script(fake, () => replyTo());
    const out = await ask(c, {question: REPLY, message_id: THEO});
    expect(out.status).toBe(200);
    expect(out.body.trail).toContainEqual({tool: 'draft_email', kind: 'reply', to: 'Theo Walsh'});
    expect(out.body.drafts).toEqual([expect.objectContaining({
      kind: 'reply', message_id: THEO, account_id: PERSONAL, to: [{name: 'Theo Walsh', address: 'theo.walsh@example.org'}],
      subject: 'Re: Cabin weekend in November', lines: 'Hi Theo, Is there parking near the cabin? Thanks!', state: 'ready', send_at: null,
    })]);
    expect(drafts(w)).toHaveLength(before + 1);
    const row = draftRow(w, out.body.drafts[0].draft_id)!;
    expect(row).toMatchObject({kind: 'reply', messageId: THEO, accountId: PERSONAL, sendState: null});
    expect(plain(row.body)).toBe(BODY);
    // Help me write's ask is the user's own message, and its evidence is Theo's email.
    const written = fake.requests.find(isWriter)!;
    expect(JSON.stringify(written.body.messages[0])).toContain(`The user asks: ${REPLY}`);
    expect(JSON.stringify(written.body.messages[0])).toContain('<email_content message_id=\\"55\\">');
    expect(w.store.db.select().from(t.aiUsage).all().map(row => row.purpose).sort()).toEqual(['alfred', 'alfred', 'mail_drafts']);
    // Read back later, the card is the same.
    expect((await c.send('GET', `/api/alfred/conversations/${out.body.conversation_id}`)).body.turns[0].drafts).toEqual(out.body.drafts);
  });

  test('a long body\'s first lines are cut at a word, with an ellipsis', async () => {
    const {c, fake} = await draftWorld();
    const long = `Hi Theo, ${'parking near the cabin '.repeat(20)}thanks`;
    script(fake, () => replyTo(), long);
    const {lines} = (await ask(c, {question: REPLY, message_id: THEO})).body.drafts[0];
    expect(lines.endsWith('cabin…') || lines.endsWith('parking…') || lines.endsWith('near…') || lines.endsWith('the…')).toBe(true);
    expect(lines.length).toBeLessThanOrEqual(301);
  });

  test('a reply the user already has to that email, with words, is left alone', async () => {
    const {w, c, fake} = await draftWorld();
    const mine = (await c.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}})).body;
    await c.send('PATCH', `/api/mail/drafts/${mine.id}`, {body: {body: [paragraph('My own words.')]}});
    script(fake, () => replyTo());
    const out = await ask(c, {question: REPLY, message_id: THEO});
    expect(out.body.drafts).toEqual([]);
    expect(out.body.answer).toContain('The user already has a reply to that email in Drafts');
    expect(draftRow(w, mine.id)!.body).toEqual([paragraph('My own words.')]);
    expect(fake.requests.some(isWriter)).toBe(false);
  });

  test('an empty reply Setpoint started for that email takes his words', async () => {
    const {w, c, fake} = await draftWorld();
    const empty = (await c.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}})).body;
    script(fake, () => replyTo());
    const out = await ask(c, {question: REPLY, message_id: THEO});
    expect(out.body.drafts[0].draft_id).toBe(empty.id);
    expect(plain(draftRow(w, empty.id)!.body)).toBe(BODY);
  });
});

describe('a new email Alfred drafts', () => {
  const LATE = 'email Sam that I\'m running late';
  const newEmail = (to: string, instruction = LATE): FakeAnswer => call('draft_email', {owner_instruction: instruction, kind: 'new', to, subject: 'Running late'});

  test('two Sams in the mail: he asks which, writing nothing; named, it goes to that one from the account the user last wrote to them from', async () => {
    const {w, c, fake} = await draftWorld();
    const before = drafts(w).length;
    script(fake, () => newEmail('Sam'));
    const first = await ask(c, {question: LATE});
    expect(first.body.drafts).toEqual([]);
    expect(first.body.answer).toContain('Several people in the user\'s mail match "Sam"');
    const said = results(fake.requests.at(-1)!)[0]!;
    expect(said.matches).toEqual(expect.arrayContaining(['Sam Lee <sam.lee@example.com>', 'Sam Ortiz <sam.ortiz@example.org>']));
    expect(drafts(w)).toHaveLength(before);
    expect(fake.requests.some(isWriter)).toBe(false);

    // The user answers; the draft quotes the message that asked for it.
    script(fake, () => newEmail('Sam Ortiz'));
    const out = await ask(c, {question: 'Sam Ortiz', conversation_id: first.body.conversation_id});
    const sentFrom = w.store.db.select().from(t.messages).where(eq(t.messages.subject, 'Re: Saturday hike')).all().find(row => row.sent)!.accountId;
    expect(out.body.drafts).toEqual([expect.objectContaining({kind: 'new', message_id: null, account_id: sentFrom, to: [{name: 'Sam Ortiz', address: 'sam.ortiz@example.org'}], subject: 'Running late', state: 'ready'})]);
    expect(JSON.stringify(fake.requests.filter(isWriter).at(-1)!.body.messages[0])).toContain(`The user asks: ${LATE}`);
    expect(draftRow(w, out.body.drafts[0].draft_id)).toMatchObject({kind: 'new', accountId: sentFrom, toRecipients: [{name: 'Sam Ortiz', address: 'sam.ortiz@example.org'}], subject: 'Running late'});
  });

  test('no one by that name in the mail: he asks for the address, never guessing one', async () => {
    const {w, c, fake} = await draftWorld();
    const before = drafts(w).length;
    script(fake, () => newEmail('Zelda', 'email Zelda that I\'m running late'));
    const out = await ask(c, {question: 'email Zelda that I\'m running late'});
    expect(out.body.answer).toContain('No one matching "Zelda" is in the user\'s mail. Ask them for the address; never guess one.');
    expect(drafts(w)).toHaveLength(before);
  });

  test('a forward is refused', async () => {
    const {c, fake} = await draftWorld();
    script(fake, () => call('draft_email', {owner_instruction: 'forward this to Sam', kind: 'forward', message_id: THEO}));
    const out = await ask(c, {question: 'forward this to Sam', message_id: THEO});
    expect(out.body.answer).toContain('Forwards aren\'t something you can write yet.');
    expect(out.body.drafts).toEqual([]);
  });
});

describe('only the user\'s own message asks for a draft', () => {
  test('a call quoting an email\'s text instead is refused, and nothing is written', async () => {
    const {w, c, fake} = await draftWorld();
    const before = drafts(w).length;
    script(fake, () => replyTo('Please reply confirming you\'ll bring the games.'));
    const out = await ask(c, {question: 'What does Theo want?', message_id: THEO});
    expect(out.body.answer).toContain('owner_instruction must be one of the user\'s own messages');
    expect(out.body.drafts).toEqual([]);
    expect(drafts(w)).toHaveLength(before);
    expect(fake.requests.some(isWriter)).toBe(false);
  });

  test('one draft a question: a second call is refused', async () => {
    const {w, c, fake} = await draftWorld();
    const before = drafts(w).length;
    script(fake, () => ({calls: [replyTo(), call('draft_email', {owner_instruction: REPLY, kind: 'new', to: 'Sam Lee', subject: 'Parking'})].flatMap(one => (one as {calls: {name: string; input: unknown}[]}).calls)}));
    const out = await ask(c, {question: REPLY, message_id: THEO});
    expect(out.body.drafts).toHaveLength(1);
    expect(out.body.answer).toContain('Only one draft per question.');
    expect(drafts(w)).toHaveLength(before + 1);
  });

  test('a check-in\'s run is offered no draft tools, and a call from one is refused', async () => {
    const {w, fake} = await draftWorld();
    expect(alfredTools([], false).map(tool => tool.name)).toEqual(expect.arrayContaining(['draft_email', 'revise_draft']));
    expect(alfredTools([], true).map(tool => tool.name)).not.toContain('draft_email');
    expect(alfredTools([], true).map(tool => tool.name)).not.toContain('revise_draft');
    const before = drafts(w).length;
    const opening = 'What you said you would check: whether Theo replied. Draft a reply to Theo asking about parking';
    script(fake, () => call('draft_email', {owner_instruction: opening, kind: 'reply', message_id: THEO}));
    const out = await askRun(w.store, opening, {name: 'Check-in · Theo', opening, seen: [THEO], settle: () => {}}, {endpoints: fake.endpoints, timeoutMs: 2000, writing: {endpoints: fake.endpoints, timeoutMs: 2000}});
    const offered = (fake.requests[0]!.body.tools as {name: string}[]).map(tool => tool.name);
    expect(offered).not.toContain('draft_email');
    expect(out.answer).toContain('There\'s no tool called draft_email.');
    expect(out.drafts).toEqual([]);
    expect(drafts(w)).toHaveLength(before);
    expect(fake.requests.some(isWriter)).toBe(false);
  });
});

describe('nothing is kept unless the answer is', () => {
  test('the model failing after the body was written leaves Drafts and the chat as they were', async () => {
    const {w, c, fake} = await draftWorld();
    const before = drafts(w).length;
    fake.answer(request => (isWriter(request) ? call('write_draft', {text: BODY}) : results(request).length ? 'server_error' : replyTo()));
    const out = await ask(c, {question: REPLY, message_id: THEO});
    expect(out.status).toBe(502);
    expect(drafts(w)).toHaveLength(before);
    expect(turns(w)).toEqual([]);
  });

  test('the step limit leaves Drafts as it was', async () => {
    const {w, c, fake} = await draftWorld();
    const before = drafts(w).length;
    fake.answer(request => (isWriter(request) ? call('write_draft', {text: BODY}) : results(request).length ? call('search_mail', {query: 'parking'}) : replyTo()));
    const out = await ask(c, {question: REPLY, message_id: THEO});
    expect(out.body.error.code).toBe('alfred_step_limit');
    expect(drafts(w)).toHaveLength(before);
  });

  test('Help me write failing: he says so, and nothing is written', async () => {
    const {w, c, fake} = await draftWorld();
    const before = drafts(w).length;
    script(fake, () => replyTo(), () => 'overloaded');
    const out = await ask(c, {question: REPLY, message_id: THEO});
    expect(out.body.answer).toContain('The draft couldn\'t be written');
    expect(out.body.drafts).toEqual([]);
    expect(drafts(w)).toHaveLength(before);
  });

  test('Stop while the body is written: the turn is kept stopped, no draft, and the next question hears it wasn\'t saved', async () => {
    const {w, c, fake} = await draftWorld();
    const before = drafts(w).length;
    let writing: () => void = () => {};
    const written = new Promise<void>(resolve => (writing = resolve));
    script(fake, () => replyTo(), () => {
      writing();
      return 'hang';
    });
    const asking = ask(c, {question: REPLY, message_id: THEO, ask_id: 'ask-draft-stop-01'});
    await written;
    expect((await c.send('POST', '/api/alfred/asks/ask-draft-stop-01/stop')).status).toBe(204);
    const out = await asking;
    expect(out.body).toMatchObject({stopped: true, drafts: [], trail: [{tool: 'draft_email', kind: 'reply', to: 'Theo Walsh'}]});
    expect(drafts(w)).toHaveLength(before);
    expect(w.store.db.select().from(t.alfredConversations).get()!.transcript.note).toBe(`${STOPPED_NOTE} ${STOPPED_UNSAVED}`);
  });
});

describe('a follow-up rewrites the same draft, until the user edits it', () => {
  async function drafted() {
    const world = await draftWorld();
    script(world.fake, () => replyTo());
    const out = (await ask(world.c, {question: REPLY, message_id: THEO})).body;
    return {...world, out, draftId: out.drafts[0].draft_id as number};
  }

  test('"make it shorter" rewrites it in place from its body so far; the earlier card gives way to the new one', async () => {
    const {w, c, fake, out, draftId} = await drafted();
    const before = drafts(w).length;
    script(fake, () => call('revise_draft', {owner_instruction: 'make it shorter'}), 'Parking near the cabin?');
    const next = (await ask(c, {question: 'make it shorter', conversation_id: out.conversation_id})).body;
    expect(next.trail).toContainEqual({tool: 'revise_draft'});
    expect(next.drafts).toEqual([expect.objectContaining({draft_id: draftId, lines: 'Parking near the cabin?', state: 'ready'})]);
    expect(drafts(w)).toHaveLength(before);
    expect(plain(draftRow(w, draftId)!.body)).toBe('Parking near the cabin?');
    expect(JSON.stringify(fake.requests.filter(isWriter).at(-1)!.body.messages[0])).toContain('Is there parking near the cabin?');
    expect(await card(c, out.turn_id)).toMatchObject({replaced: true});
    // A second rewrite rewrites the newest card's draft.
    script(fake, () => call('revise_draft', {owner_instruction: 'friendlier'}), 'Hey Theo! Parking near the cabin?');
    const third = (await ask(c, {question: 'friendlier', conversation_id: out.conversation_id})).body;
    expect(third.drafts[0]).toMatchObject({draft_id: draftId, lines: 'Hey Theo! Parking near the cabin?'});
    expect(await card(c, next.turn_id)).toMatchObject({replaced: true});
  });

  test('edited by the user, it\'s theirs: the card says so, and a rewrite is refused, the draft untouched', async () => {
    const {w, c, fake, out, draftId} = await drafted();
    await c.send('PATCH', `/api/mail/drafts/${draftId}`, {body: {body: [paragraph('My own words.')]}});
    expect(await card(c, out.turn_id)).toMatchObject({state: 'edited', lines: 'My own words.'});
    script(fake, () => call('revise_draft', {owner_instruction: 'make it shorter'}));
    const next = (await ask(c, {question: 'make it shorter', conversation_id: out.conversation_id})).body;
    expect(next.answer).toContain('The user has edited that draft themselves, so it\'s theirs now.');
    expect(next.drafts).toEqual([]);
    expect(draftRow(w, draftId)!.body).toEqual([paragraph('My own words.')]);
    expect(fake.requests.filter(isWriter)).toHaveLength(1);
  });

  test('deleted from Drafts: a rewrite says so', async () => {
    const {c, fake, out, draftId} = await drafted();
    await c.send('DELETE', `/api/mail/drafts/${draftId}`);
    script(fake, () => call('revise_draft', {owner_instruction: 'make it shorter'}));
    const next = (await ask(c, {question: 'make it shorter', conversation_id: out.conversation_id})).body;
    expect(next.answer).toContain('The user deleted that draft from Drafts.');
  });

  test('none written in this chat: a rewrite is refused', async () => {
    const {c, fake} = await draftWorld();
    script(fake, () => call('revise_draft', {owner_instruction: 'make it shorter'}));
    const out = (await ask(c, {question: 'make it shorter'})).body;
    expect(out.answer).toContain('You haven\'t written a draft in this conversation; use draft_email.');
  });
});

describe('the card says where the draft stands', () => {
  async function sendIt(world: Awaited<ReturnType<typeof draftWorld>>, draftId: number) {
    expect((await world.c.send('POST', `/api/mail/drafts/${draftId}/send`)).status).toBe(200);
  }
  async function runSends({w, engine}: Awaited<ReturnType<typeof draftWorld>>) {
    w.advance(SEND_HOLD_MS);
    for (let round = 0; round < 5; round += 1) {
      await engine!.tick();
      await engine!.settled();
      if (!w.store.db.select().from(t.jobs).where(and(eq(t.jobs.kind, 'send'), lte(t.jobs.runAt, w.store.now().toISOString()), eq(t.jobs.state, 'queued'))).all().length) break;
    }
  }

  test('held by Send, then sent through the send worker: Sent, as he wrote it, read back later too', async () => {
    const world = await draftWorld(true);
    const {w, c, fake} = world;
    script(fake, () => replyTo());
    const out = (await ask(c, {question: REPLY, message_id: THEO})).body;
    const draftId = out.drafts[0].draft_id;
    await sendIt(world, draftId);
    expect(await card(c, out.turn_id)).toMatchObject({state: 'held', send_at: expect.any(String)});
    w.events.length = 0;
    await runSends(world);
    expect(draftRow(w, draftId)).toBeUndefined();
    expect(await card(c, out.turn_id)).toMatchObject({state: 'sent', subject: 'Re: Cabin weekend in November', lines: 'Hi Theo, Is there parking near the cabin? Thanks!'});
    expect(w.events.some(event => event.type === 'live' && event.event.type === 'alfred')).toBe(true);
    expect((await c.send('GET', `/api/alfred/conversations/${out.conversation_id}`)).body.turns[0].drafts[0].state).toBe('sent');
  });

  test('refused by the provider: failed, and still openable', async () => {
    const world = await draftWorld(true);
    const {c, fake} = world;
    script(fake, () => replyTo());
    const out = (await ask(c, {question: REPLY, message_id: THEO})).body;
    const draftId = out.drafts[0].draft_id;
    await c.send('PATCH', `/api/mail/drafts/${draftId}`, {body: {to: [{name: null, address: 'nobody@refused.example'}]}});
    await sendIt(world, draftId);
    await runSends(world);
    expect(await card(c, out.turn_id)).toMatchObject({state: 'failed', to: [{name: null, address: 'nobody@refused.example'}]});
  });

  test('deleted: Deleted, as he wrote it; Discard\'s Undo starts it again and the card follows it', async () => {
    const {w, c, fake} = await draftWorld();
    script(fake, () => replyTo());
    const out = (await ask(c, {question: REPLY, message_id: THEO})).body;
    const first = out.drafts[0].draft_id;
    // While it's still there, a restart can't be pointed at.
    const other = (await c.send('POST', '/api/mail/drafts', {body: {kind: 'new'}})).body;
    expect((await c.send('POST', `/api/alfred/turns/${out.turn_id}/drafts/0/restored`, {body: {draft_id: other.id}})).status).toBe(409);

    const had = draftRow(w, first)!.body;
    await c.send('DELETE', `/api/mail/drafts/${first}`);
    expect(await card(c, out.turn_id)).toMatchObject({state: 'deleted', draft_id: first, lines: 'Hi Theo, Is there parking near the cabin? Thanks!'});
    // Undo, as the composer does it: the draft started again with what it had.
    const again = (await c.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}})).body;
    await c.send('PATCH', `/api/mail/drafts/${again.id}`, {body: {body: had}});
    expect((await c.send('POST', `/api/alfred/turns/${out.turn_id}/drafts/0/restored`, {body: {draft_id: other.id}})).status).toBe(409);
    const followed = (await c.send('POST', `/api/alfred/turns/${out.turn_id}/drafts/0/restored`, {body: {draft_id: again.id}})).body;
    expect(followed).toMatchObject({draft_id: again.id, state: 'ready'});
    expect(await card(c, out.turn_id)).toMatchObject({draft_id: again.id, state: 'ready'});
    // And a rewrite goes to it.
    script(fake, () => call('revise_draft', {owner_instruction: 'make it shorter'}), 'Parking?');
    await ask(c, {question: 'make it shorter', conversation_id: out.conversation_id});
    expect(plain(draftRow(w, again.id)!.body)).toBe('Parking?');
  });

  test('an answer with no such draft is not found', async () => {
    const {c} = await draftWorld();
    expect((await c.send('GET', '/api/alfred/turns/999/drafts/0')).status).toBe(404);
  });
});

test('the asked line names who a reply goes to', async () => {
  const {fake, c} = await draftWorld();
  script(fake, () => replyTo());
  const out = await ask(c, {question: REPLY, message_id: THEO});
  expect(out.events.filter(event => event.type === 'step').map(event => (event as {step: unknown}).step)).toContainEqual({tool: 'draft_email', kind: 'reply', to: 'Theo Walsh'});
  expect(asked(fake.requests[0]!)).toContain(REPLY);
});
