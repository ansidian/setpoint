// Triage as it runs: durable jobs on the engine, Unsorted while it's down and re-sorted once it
// recovers, the health line, the ledger, backfilled history, once per email, and the learning loop
// and its API (pattern prompts, Yes into a learned rule, No into quiet, rules, AI), and
// new Attention and FYI mail sent by push once sorted.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import {and, eq} from 'drizzle-orm';
import {describe, expect, onTestFinished, test, vi} from 'vitest';
import {CLAUDE_MODELS, DEFAULT_FAMILIES, MODEL_FAMILIES} from '@setpoint/shared';
import type {RuleTrash} from '@setpoint/shared';
import {confirmCommand, failCommand, moveBackCommand} from '../src/commands/index.ts';
import {openMessage, setDone, setPinned, trashMessage} from '../src/commands/mail.ts';
import {trashDueAt} from '../src/domain/triageRules.ts';
import {RuleTrashScheduler} from '../src/triage/ruleTrash.ts';
import {openDatabase} from '../src/db/open.ts';
import * as t from '../src/db/schema.ts';
import {Notifier} from '../src/notify/index.ts';
import {inbox} from '../src/queries/mail.ts';
import {setSecret} from '../src/secrets/store.ts';
import {getSettings, updateSettings} from '../src/settings.ts';
import {isoNow} from '../src/store.ts';
import {upsertMessages} from '../src/sync/mailMirror.ts';
import {rereadCodes} from '../src/triage/codes.ts';
import {promptInput} from '../src/triage/prompt.ts';
import {aiOverview, answerPrompt, createRule, currentPrompts, deleteRule, listRules, updateRule} from '../src/triage/learning.ts';
import {FAKE_KEYS, fakeModels} from './fakeModels.ts';
import {pushedDevice} from './fakePush.ts';
import type {FakeAnswer} from './fakeModels.ts';
import {signedIn} from './helpers.ts';
import {triageWorld} from './triageWorld.ts';

// Real HTTP round trips to the fake, dozens per test: generous under a loaded machine.
vi.setConfig({testTimeout: 30_000});

const decision = (changes: Record<string, unknown> = {}): FakeAnswer => ({tool: {
  lane: 'fyi', kind: 'updates', organisation: 'Northwind Engineering', via: null, type: 'newsletter', key_date: null, summary: 'New posts', security: null,
  protected_class: null, confidence: 0.9, ...changes,
}});

async function setup(fixtures: string[] = [], timeoutMs?: number) {
  const fake = await fakeModels();
  const world = triageWorld(fake.endpoints, {timeoutMs, fixtures});
  const deliver = (changes: Parameters<typeof world.fetched>[0] = {}, account = 'Jobs', backfill = false) =>
    upsertMessages(world.store, world.accountId(account), [world.fetched(changes)], {backfill}).inserted[0]!;
  return {fake, world, deliver};
}

describe('what OpenAI left in the database', () => {
  test('a saved GPT model sorts with Claude\'s default and stays saved, and its ledger rows still count', async () => {
    const {fake, world, deliver} = await setup();
    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    updateSettings(world.store, {ai: {triage_model: 'gpt-5.4-mini'}});
    world.store.db.insert(t.aiUsage).values({at: isoNow(world.store), provider: 'openai', model: 'gpt-5.4-mini', purpose: 'triage', inputTokens: 100, outputTokens: 10, cachedTokens: 0, costMicros: 120}).run();
    fake.answer(() => decision());
    const id = deliver({subject: 'Northwind Engineering Digest · October'});
    await world.drain();
    expect(world.message(id)).toMatchObject({lane: 'fyi', triageSource: 'cheap_model'});
    expect(fake.requests.map(request => request.model)).toEqual([CLAUDE_MODELS.sonnet.id]);
    expect(getSettings(world.store).ai.triage_model).toBe('gpt-5.4-mini');
    expect(world.store.db.select().from(t.aiUsage).all().map(row => [row.provider, row.model])).toEqual([['openai', 'gpt-5.4-mini'], ['anthropic', CLAUDE_MODELS.sonnet.id]]);
    expect(aiOverview(world.store)).toMatchObject({usage_30_days: {calls: 2}, triage: {cheap: {model: CLAUDE_MODELS.sonnet.id}}});
  });
});

describe('triage down and back', () => {
  test('with no key, new mail waits in Unsorted and the Inbox says triage is down; a key sorts it', async () => {
    const {fake, world, deliver} = await setup();
    fake.answer(() => decision());
    const id = deliver({subject: 'Northwind Engineering Digest · October'});
    await world.drain();
    expect(world.message(id).lane).toBeNull();
    expect(world.status()).toEqual({state: 'down', as_of: null, reason: 'Triage has no model to ask: add an Anthropic key in Settings › AI.', unsorted: 1});
    expect(inbox(world.store).groups.find(group => group.group === 'unsorted')!.rows.map(row => row.id)).toEqual([id]);
    expect(fake.requests).toHaveLength(0);

    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    world.worker.configurationChanged();
    await world.drain();
    expect(world.message(id)).toMatchObject({lane: 'fyi', kind: 'updates', type: 'newsletter', organisation: 'Northwind Engineering', triageSource: 'cheap_model'});
    expect(world.status()).toMatchObject({state: 'healthy', reason: null, unsorted: 0});
    expect(inbox(world.store).groups.some(group => group.group === 'unsorted')).toBe(false);
  });

  test.each<[string, FakeAnswer, string, boolean]>([
    // name, the provider's answer, the reason shown, retried by the policy
    ['429', 'rate_limited', 'Anthropic: Number of request tokens has exceeded your per-minute rate limit (429)', true],
    ['529 overloaded', 'overloaded', 'Anthropic: Overloaded (529)', true],
    ['a timeout', 'hang', 'Anthropic didn\'t answer in time.', true],
    ['a refused key', {status: 401, body: {type: 'error', error: {type: 'authentication_error', message: 'invalid x-api-key'}}}, 'Anthropic: invalid x-api-key (401). Check the Anthropic key in Settings › AI.', false],
  ])('%s: Unsorted with the provider\'s words, and re-sorted once triage recovers', async (_, failure, reason, retried) => {
    // A hang needs a request limit short enough to reach in the test. The other rows keep the world's.
    const {fake, world, deliver} = await setup([], failure === 'hang' ? 1500 : undefined);
    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    fake.answer(() => decision());
    const first = deliver({subject: 'First'});
    await world.drain();
    const healthyAt = world.status().as_of;
    expect(healthyAt).not.toBeNull();

    world.advance(60_000);
    fake.answer(() => failure);
    const second = deliver({subject: 'Second'});
    await world.drain();
    expect(world.message(second).lane).toBeNull();
    expect(world.status()).toEqual({state: 'down', as_of: healthyAt, reason, unsorted: 1});
    expect(world.job(second)).toMatchObject(retried ? {state: 'queued', attempts: 1} : {state: 'failed', attempts: 1});
    expect(world.message(first).lane).toBe('fyi');

    // The provider is back. A refused key waits for a new key (or the next resort). A transient
    // failure retries on its own after the policy's backoff.
    fake.answer(() => decision());
    world.advance(5 * 60_000);
    await world.drain();
    expect(world.message(second)).toMatchObject({lane: 'fyi', triageSource: 'cheap_model'});
    expect(world.status()).toMatchObject({state: 'healthy', unsorted: 0});
  });

  test('a recovery runs the others waiting out their backoff at once', async () => {
    const {fake, world, deliver} = await setup();
    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    fake.answer(() => 'overloaded');
    const ids = [deliver({subject: 'One'}), deliver({subject: 'Two'}), deliver({subject: 'Three'})];
    await world.drain();
    expect(ids.map(id => world.message(id).lane)).toEqual([null, null, null]);
    // A new email gets through first. Its success brings the others forward.
    fake.answer(() => decision());
    const fresh = deliver({subject: 'Four'});
    await world.drain();
    await world.drain();
    expect([...ids, fresh].map(id => world.message(id).lane)).toEqual(['fyi', 'fyi', 'fyi', 'fyi']);
  });

  test('a rule\'s lane stands while the model is down, with what can be read without it', async () => {
    const {fake, world, deliver} = await setup();
    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    fake.answer(() => 'overloaded');
    const id = deliver({fromName: 'Tailspin Toys', fromAddress: 'deals@tailspintoys.example', subject: 'Flash sale: 40% off', bodyText: 'Today only. Unsubscribe'}, 'Personal');
    await world.drain();
    expect(world.message(id)).toMatchObject({lane: 'noise', kind: null, organisation: 'Tailspin Toys', triageSource: 'rule'});
    expect(world.status().state).toBe('down');
  });
});

describe('once per email, history, the ledger', () => {
  test('each email is triaged once: a second job for it asks nothing', async () => {
    const {fake, world, deliver} = await setup();
    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    fake.answer(() => decision());
    const id = deliver();
    await world.drain();
    world.store.db.insert(t.jobs).values({kind: 'triage', key: `triage:${id}`, messageId: id, runAt: world.store.now().toISOString(), createdAt: world.store.now().toISOString()}).run();
    await world.drain();
    expect(fake.requests).toHaveLength(1);
  });

  test('a code only in the HTML part is found, for new mail and history alike', async () => {
    const {fake, world, deliver} = await setup();
    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    fake.answer(() => decision({kind: 'security', type: 'verification_code', organisation: 'Contoso'}));
    const passcode = {subject: 'Your loan one-time passcode', bodyText: '', bodyHtml: '<p>This one-time code is only valid for 15 minutes:<br><br>730158</p>'};
    const fresh = deliver(passcode);
    const old = deliver({...passcode, receivedAt: '2026-04-02T16:00:00.000Z'}, 'Jobs', true);
    await world.drain();
    expect(world.message(fresh)).toMatchObject({code: '730158', codeExpiresAt: '2026-10-07T16:15:00.000Z'});
    expect(world.message(old).code).toBe('730158');
  });

  test('backfilled history is sorted at once by the rules-only pass, with no model call; protected history keeps its flag but not Attention', async () => {
    const {fake, world, deliver} = await setup();
    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    const old = deliver({fromName: 'Woodgrove Bank', fromAddress: 'no-reply@woodgrovebank.example', subject: 'Statement ready', receivedAt: '2026-03-02T16:00:00.000Z'}, 'Personal', true);
    const locked = deliver({fromName: 'Google', fromAddress: 'no-reply@accounts.google.example', subject: 'Your password was changed', receivedAt: '2026-04-02T16:00:00.000Z'}, 'Personal', true);
    expect(world.message(old)).toMatchObject({lane: 'fyi', kind: 'money', type: 'statement', organisation: 'Woodgrove Bank', triageSource: 'history'});
    expect(world.message(locked)).toMatchObject({lane: 'fyi', protected: true, kind: 'security'});
    await world.drain();
    expect(fake.requests).toHaveLength(0);
    expect(world.store.db.select().from(t.jobs).where(eq(t.jobs.kind, 'triage')).all()).toEqual([]);
  });

  test('every model call goes into the AI usage ledger with its tokens and cost', async () => {
    const {fake, world, deliver} = await setup();
    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    fake.answer(request => (request.model === CLAUDE_MODELS.sonnet.id
      ? {...decision({lane: 'attention', kind: 'career'}) as {tool: Record<string, unknown>}, usage: {input: 1000, output: 100, cacheRead: 2000}}
      : {...decision({lane: 'attention', kind: 'career'}) as {tool: Record<string, unknown>}, usage: {input: 1000, output: 100}}));
    const id = deliver({subject: 'Interview availability'});
    await world.drain();
    const ledger = world.store.db.select().from(t.aiUsage).where(eq(t.aiUsage.messageId, id)).all();
    expect(ledger.map(entry => ({model: entry.model, input: entry.inputTokens, output: entry.outputTokens, cached: entry.cachedTokens, cost: entry.costMicros, purpose: entry.purpose}))).toEqual([
      // Sonnet 5.6: $2 in, $0.10 cached, $10 out; Opus 5.6: $4 in, $20 out (per million).
      {model: CLAUDE_MODELS.sonnet.id, input: 3000, output: 100, cached: 2000, cost: 2000 + 200 + 1000, purpose: 'triage'},
      {model: CLAUDE_MODELS.opus.id, input: 1000, output: 100, cached: 0, cost: 4000 + 2000, purpose: 'triage'},
    ]);
  });
});

describe('which model reads an email', () => {
  const UPS = {fromName: 'UPS', fromAddress: 'auto@ups.example', subject: 'Your package was delivered', bodyText: 'Left at front door.'};
  const upsRule = (world: Awaited<ReturnType<typeof setup>>['world']) =>
    createRule(world.store, {match: {from_domains: ['ups.example']}, lane: 'fyi', kind: 'deliveries', enabled: true, mark_read: false, trash: 'never'});

  test('a written sender rule\'s email is read once by the History model, in the rule\'s lane with that read\'s fields', async () => {
    const {fake, world, deliver} = await setup();
    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    upsRule(world);
    fake.answer(() => decision({lane: 'noise', kind: null, organisation: 'UPS', type: 'shipping', key_date: '2026-10-09', summary: 'Delivered to the front door'}));
    const id = deliver(UPS);
    await world.drain();
    expect(fake.requests.map(request => request.model)).toEqual([CLAUDE_MODELS.haiku.id]);
    expect(world.message(id)).toMatchObject({lane: 'fyi', kind: 'deliveries', triageSource: 'rule', organisation: 'UPS', summary: 'Delivered to the front door', keyDate: '2026-10-09'});
    expect(world.store.db.select().from(t.aiUsage).where(eq(t.aiUsage.messageId, id)).all().map(row => row.model)).toEqual([CLAUDE_MODELS.haiku.id]);
  });

  test('whichever model reads it must write the summary: the tool takes a string there, never null', async () => {
    const {fake, world, deliver} = await setup();
    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    upsRule(world);
    fake.answer(() => decision());
    deliver(UPS);
    deliver({fromName: 'Northwind', fromAddress: 'news@northwind.example', subject: 'New posts', bodyText: 'Three new posts this week.'});
    await world.drain();
    expect(fake.requests).toHaveLength(2);
    for (const request of fake.requests) {
      const schema = (request.body as {tools: {input_schema: {properties: Record<string, unknown>; required: string[]}}[]}).tools[0]!.input_schema;
      expect(schema.properties.summary).toEqual({type: 'string'});
      expect(schema.required).toContain('summary');
    }
  });

  test.each<[string, (world: Awaited<ReturnType<typeof setup>>['world']) => void, Parameters<Awaited<ReturnType<typeof setup>>['deliver']>[0], string]>([
    // name, the rules and settings, the email, the triage source
    ['no rule decides it', () => {}, {subject: 'Northwind Engineering Digest · October'}, 'cheap_model'],
    ['a learned rule (organisation and type) sorts it', world => {
      world.store.db.insert(t.triageRules).values({origin: 'learned', match: {organisation: 'Northwind Engineering', type: 'newsletter'}, lane: 'fyi', kind: 'updates', position: 0, createdAt: isoNow(world.store)}).run();
    }, {subject: 'Northwind Engineering Digest · October'}, 'learned_rule'],
    ['a user rule decides hard-risk mail', upsRule, {...UPS, subject: 'Payment due for your shipment'}, 'rule'],
    ['History is set to Sonnet', world => {
      upsRule(world);
      updateSettings(world.store, {ai: {history_model: 'sonnet'}});
    }, UPS, 'rule'],
  ])('%s: Sonnet reads it', async (_, arrange, email, source) => {
    const {fake, world, deliver} = await setup();
    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    arrange(world);
    fake.answer(() => decision());
    const id = deliver(email);
    await world.drain();
    expect(fake.requests.map(request => request.model)).toEqual([CLAUDE_MODELS.sonnet.id]);
    expect(world.message(id).triageSource).toBe(source);
  });
});

describe('a long body', () => {
  const PROMO = {fromName: 'Tailspin Toys', fromAddress: 'deals@tailspintoys.example', subject: 'Kites: 40% off'};
  const link = (at: number) => `https://click.tailspintoys.example/${String(at).padStart(4, '0')}/${'a1b2c3d4'.repeat(30)}`;
  const linkHeavy = Array.from({length: 120}, (_, at) => `Shop kite ${at + 1} [${link(at)}]`).join('\n');
  const tooLong = 'Kites for every wind. '.repeat(1000);

  test('a promo that is mostly tracking links is read whole, each link as its domain, and settles to Noise', async () => {
    const {fake, world, deliver} = await setup();
    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    fake.answer(() => decision({lane: 'noise', kind: null}));
    expect(linkHeavy.length).toBeGreaterThan(20_000);
    const ruled = deliver({...PROMO, bodyText: linkHeavy});
    const unruled = deliver({...PROMO, subject: 'Kites are here', bodyText: linkHeavy});
    await world.drain();
    expect(world.message(ruled)).toMatchObject({lane: 'noise', kind: null, triageSource: 'rule'});
    expect(world.message(unruled)).toMatchObject({lane: 'noise', kind: null, triageSource: 'cheap_model'});
    expect(fake.requests).toHaveLength(2);
    for (const {input} of fake.requests) {
      expect(input).not.toContain('https://');
      expect(input).toContain('Shop kite 1 tailspintoys\nShop kite 2 tailspintoys\n');
      expect(input).toContain('Shop kite 120 tailspintoys');
      expect(input).not.toContain('The body was cut short');
    }
  });

  test('a body cut short: a rule\'s Noise stands, built-in or the user\'s own, and a model\'s is FYI', async () => {
    const {fake, world, deliver} = await setup();
    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    createRule(world.store, {match: {from_domains: ['fabrikam.example']}, lane: 'noise', kind: null, enabled: true, mark_read: false, trash: 'never'});
    fake.answer(() => decision({lane: 'noise', kind: null}));
    const builtIn = deliver({...PROMO, bodyText: tooLong});
    const own = deliver({...PROMO, fromAddress: 'news@fabrikam.example', subject: 'Kites are here', bodyText: tooLong});
    const model = deliver({...PROMO, subject: 'Kites are here', bodyText: tooLong});
    await world.drain();
    expect([builtIn, own, model].map(id => world.message(id).lane)).toEqual(['noise', 'noise', 'fyi']);
    expect(world.message(model).kind).toBe('other');
    for (const {input} of fake.requests) expect(input).toContain('[The body was cut short here; the rest wasn\'t sent.]');
  });

  test('a body cut at the stored ceiling is cut short too, however little of it is outside links', () => {
    const email = {accountLabel: null, ...PROMO, receivedAt: '2026-10-07T16:00:00.000Z', snippet: ''};
    const body = `Kites ${link(1)}\n`.repeat(1000).slice(0, 200_000);
    expect(promptInput({...email, bodyText: body}).incomplete).toBe(false);
    expect(promptInput({...email, bodyText: `${body}…`}).incomplete).toBe(true);
  });
});

describe('a written rule\'s actions', () => {
  const UPS = {fromName: 'UPS', fromAddress: 'auto@ups.example', subject: 'Your package was delivered', bodyText: 'Left at front door.'};
  const ruleCommands = (world: Awaited<ReturnType<typeof setup>>['world'], id: number) =>
    world.store.db.select().from(t.commands).where(and(eq(t.commands.target, 'message'), eq(t.commands.targetId, id))).all();

  async function withRule(actions: {mark_read: boolean; trash: RuleTrash}) {
    const env = await setup();
    const rule = createRule(env.world.store, {match: {from_domains: ['ups.example']}, lane: 'noise', kind: null, enabled: true, ...actions});
    // Mail arriving after the rule was saved.
    env.world.advance(60_000);
    return {...env, rule};
  }

  test.each([
    [{mark_read: true, trash: 'now'}, {unread: false, trashed: true}, {kind: 'trash', payload: {mark_read: true}}],
    [{mark_read: false, trash: 'now'}, {unread: true, trashed: true}, {kind: 'trash', payload: {mark_read: false}}],
    [{mark_read: true, trash: 'never'}, {unread: false, trashed: false}, {kind: 'mark_read', payload: {unread: false}}],
    // A delay only stores when it's due. The minute pass sends the trash.
    [{mark_read: false, trash: '1d'}, {unread: true, trashed: false}, null],
    [{mark_read: true, trash: '1h'}, {unread: false, trashed: false}, {kind: 'mark_read', payload: {unread: false}}],
  ] as const)('new mail a rule with %j sorts ends %j, by the command %j', async (actions, state, command) => {
    const {world, deliver, rule} = await withRule(actions);
    const id = deliver({...UPS, receivedAt: isoNow(world.store)});
    await world.drain();
    const row = world.message(id);
    expect({lane: row.lane, triageRuleId: row.triageRuleId, unread: row.unread, trashed: row.trashedAt !== null}).toEqual({lane: 'noise', triageRuleId: rule.id, ...state});
    const commands = ruleCommands(world, id);
    if (!command) return expect(commands).toEqual([]);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({kind: command.kind, payload: {message_id: id, rule_id: rule.id, ...command.payload}, previous: {messages: [{id, unread: true, trashedAt: null}]}});
  });

  test('protected mail is never marked read or trashed by any rule', async () => {
    const {world, deliver} = await withRule({mark_read: true, trash: 'now'});
    const id = deliver({...UPS, subject: 'Your password was changed', receivedAt: isoNow(world.store)});
    await world.drain();
    expect(world.message(id)).toMatchObject({lane: 'attention', protected: true, unread: true, trashedAt: null});
    expect(ruleCommands(world, id)).toEqual([]);
  });

  test('mail that arrived before the rule was saved, and backfilled history, are sorted but never acted on', async () => {
    const {world, deliver, rule} = await withRule({mark_read: true, trash: 'now'});
    const before = deliver({...UPS, receivedAt: new Date(world.store.now().getTime() - 5 * 60_000).toISOString()});
    const history = deliver({...UPS, receivedAt: '2026-04-02T16:00:00.000Z'}, 'Jobs', true);
    await world.drain();
    for (const id of [before, history]) {
      expect(world.message(id)).toMatchObject({lane: 'noise', triageRuleId: rule.id, unread: true, trashedAt: null});
      expect(ruleCommands(world, id)).toEqual([]);
    }
  });

  test('turning a rule on again acts only on mail from then on', async () => {
    const {world, deliver, rule} = await withRule({mark_read: true, trash: 'never'});
    updateRule(world.store, rule.id, {enabled: false});
    const arrivedWhileOff = isoNow(world.store);
    world.advance(60_000);
    updateRule(world.store, rule.id, {enabled: true});
    const id = deliver({...UPS, receivedAt: arrivedWhileOff});
    await world.drain();
    expect(world.message(id)).toMatchObject({lane: 'noise', unread: true});
  });

  test('an email with a change of its own waiting is sorted, and acted on, once that change settles', async () => {
    const {world, deliver} = await withRule({mark_read: false, trash: 'now'});
    const id = deliver({...UPS, receivedAt: isoNow(world.store)});
    const open = openMessage(world.store, id)!;
    await world.drain();
    expect(world.message(id).lane).toBeNull();
    moveBackCommand(world.store, open.id);
    world.advance(10 * 60_000);
    await world.drain();
    expect(world.message(id)).toMatchObject({lane: 'noise', trashedAt: expect.any(String)});
    expect(ruleCommands(world, id).map(command => command.kind)).toEqual(['open', 'trash']);
  });

  test('a learned rule only sorts: it can\'t be given actions', async () => {
    const {world} = await setup();
    const learned = world.store.db.insert(t.triageRules).values({origin: 'learned', match: {organisation: 'Northwind'}, lane: 'fyi', kind: 'updates', position: 0, createdAt: isoNow(world.store)}).returning().get();
    expect(() => updateRule(world.store, learned.id, {mark_read: true})).toThrow('A learned rule only sorts');
    expect(() => updateRule(world.store, learned.id, {trash: 'now'})).toThrow('A learned rule only sorts');
    expect(listRules(world.store).find(rule => rule.id === learned.id)).toMatchObject({mark_read: false, trash: 'never'});
  });
});

describe('a rule\'s delayed trash', () => {
  const UPS = {fromName: 'UPS', fromAddress: 'auto@ups.example', subject: 'Your package was delivered', bodyText: 'Left at front door.'};
  type World = Awaited<ReturnType<typeof setup>>['world'];
  const trashes = (world: World, id: number) =>
    world.store.db.select().from(t.commands).where(and(eq(t.commands.target, 'message'), eq(t.commands.targetId, id), eq(t.commands.kind, 'trash'))).all();
  const row = (world: World, id: number) => inbox(world.store).groups.flatMap(group => group.rows).find(one => one.id === id);

  /** A rule trashing ups.example mail `trash` after it arrives, and one email from it, sorted. */
  async function delayed(trash: RuleTrash = '1h') {
    const env = await setup();
    const rule = createRule(env.world.store, {match: {from_domains: ['ups.example']}, lane: 'fyi', kind: 'deliveries', enabled: true, mark_read: false, trash});
    env.world.advance(60_000);
    const arrived = isoNow(env.world.store);
    const id = env.deliver({...UPS, receivedAt: arrived});
    await env.world.drain();
    const pass = new RuleTrashScheduler({store: env.world.store});
    return {...env, rule, id, arrived, pass};
  }

  test.each([
    ['15m', 15 * 60_000], ['1h', 3_600_000], ['1d', 86_400_000], ['1w', 7 * 86_400_000],
  ] as const)('a rule trashing %s after arrival stores that due time on the email, by the rule that sorted it, and the row shows it', async (trash, delay) => {
    const {world, id, arrived, rule} = await delayed(trash);
    const due = new Date(Date.parse(arrived) + delay).toISOString();
    expect(world.message(id)).toMatchObject({trashDueAt: due, triageRuleId: rule.id, trashedAt: null});
    expect(row(world, id)?.trash_due_at).toBe(due);
  });

  test.each([['never', null], ['now', null], ['15m', '2026-10-07T16:15:00.000Z'], ['1w', '2026-10-14T16:00:00.000Z']] as const)(
    'Trash %s from an arrival at 16:00 is due at %s', (trash, due) => expect(trashDueAt('2026-10-07T16:00:00.000Z', trash)).toBe(due));

  test('the pass leaves it until it\'s due, then trashes it once through the user\'s Trash command, the due time gone', async () => {
    const {world, id, rule, pass} = await delayed('1h');
    world.advance(60 * 60_000 - 1000);
    await pass.tick();
    expect(world.message(id).trashedAt).toBeNull();
    expect(trashes(world, id)).toEqual([]);
    world.advance(1000);
    await pass.tick();
    expect(world.message(id)).toMatchObject({trashedAt: expect.any(String), trashDueAt: null});
    expect(trashes(world, id)).toEqual([expect.objectContaining({state: 'pending', payload: expect.objectContaining({message_id: id, rule_id: rule.id, delayed: true})})]);
    await pass.tick();
    expect(trashes(world, id)).toHaveLength(1);
  });

  test('a restart catches up on everything that fell due while the server was down, however long ago', async () => {
    const {world, id} = await delayed('15m');
    world.advance(30 * 86_400_000);
    await new RuleTrashScheduler({store: world.store}).tick();
    expect(world.message(id).trashedAt).not.toBeNull();
  });

  test('pinning cancels it, and unpinning doesn\'t bring it back', async () => {
    const {world, id, pass} = await delayed('1h');
    setPinned(world.store, id, true);
    expect(world.message(id).trashDueAt).toBeNull();
    setPinned(world.store, id, false);
    expect(world.message(id).trashDueAt).toBeNull();
    expect(row(world, id)?.trash_due_at).toBeNull();
    world.advance(2 * 3_600_000);
    await pass.tick();
    expect(world.message(id).trashedAt).toBeNull();
  });

  test('opening it and Done don\'t spare it', async () => {
    const {world, id, pass} = await delayed('1h');
    const open = openMessage(world.store, id)!;
    confirmCommand(world.store, open.id);
    setDone(world.store, id, true);
    world.advance(3_600_000);
    await pass.tick();
    expect(world.message(id).trashedAt).not.toBeNull();
  });

  test('protected mail is never trashed, even with a due time on it', async () => {
    const {world, id, pass} = await delayed('1h');
    world.store.db.update(t.messages).set({protected: true}).where(eq(t.messages.id, id)).run();
    world.advance(3_600_000);
    await pass.tick();
    expect(world.message(id).trashedAt).toBeNull();
  });

  test('an email with a change of its own waiting keeps its due time for the next pass', async () => {
    const {world, id, pass} = await delayed('1h');
    const open = openMessage(world.store, id)!;
    world.advance(3_600_000);
    await pass.tick();
    expect(world.message(id)).toMatchObject({trashedAt: null, trashDueAt: expect.any(String)});
    confirmCommand(world.store, open.id);
    await pass.tick();
    expect(world.message(id)).toMatchObject({trashedAt: expect.any(String), trashDueAt: null});
  });

  test('a trash the provider refuses fails in place and the next pass tries it again; Move back cancels it', async () => {
    const {world, id, pass} = await delayed('1h');
    world.advance(3_600_000);
    await pass.tick();
    const [sent] = trashes(world, id);
    failCommand(world.store, sent!.id, 'Gmail is unavailable.');
    await pass.tick();
    expect(trashes(world, id).map(command => command.state)).toEqual(['pending']);
    failCommand(world.store, sent!.id, 'Gmail is unavailable.');
    moveBackCommand(world.store, sent!.id);
    world.advance(3_600_000);
    await pass.tick();
    expect(world.message(id)).toMatchObject({trashedAt: null, trashDueAt: null});
    expect(trashes(world, id).map(command => command.state)).toEqual(['reverted']);
  });

  test('the user\'s own refused trash isn\'t the pass\'s to try again', async () => {
    const {world, deliver, pass} = await delayed('1h');
    const id = deliver({subject: 'Hello', receivedAt: isoNow(world.store)});
    await world.drain();
    const own = trashMessage(world.store, id, true);
    failCommand(world.store, own.id, 'Gmail is unavailable.');
    await pass.tick();
    expect(trashes(world, id).map(command => command.state)).toEqual(['failed']);
  });
});

describe('turning off or deleting a rule with trashes waiting', () => {
  const UPS = {fromName: 'UPS', fromAddress: 'auto@ups.example', subject: 'Your package was delivered', bodyText: 'Left at front door.'};

  /** A rule trashing ups.example mail an hour after it arrives, three emails from it sorted, one of them pinned. */
  async function waiting() {
    const env = await setup();
    const rule = createRule(env.world.store, {match: {from_domains: ['ups.example']}, lane: 'fyi', kind: 'deliveries', enabled: true, mark_read: false, trash: '1h'});
    env.world.advance(60_000);
    const ids = [1, 2, 3].map(n => env.deliver({...UPS, subject: `Delivered ${n}`, receivedAt: isoNow(env.world.store)}));
    await env.world.drain();
    setPinned(env.world.store, ids[2]!, true);
    const pass = new RuleTrashScheduler({store: env.world.store});
    const later = async () => {
      env.world.advance(2 * 3_600_000);
      await pass.tick();
    };
    return {...env, rule, ids, later};
  }
  const listed = (world: Awaited<ReturnType<typeof waiting>>['world'], id: number) => listRules(world.store).find(rule => rule.id === id);

  test('each rule counts the emails it has waiting to be trashed, a pinned one not among them', async () => {
    const {world, rule} = await waiting();
    expect(listed(world, rule.id)?.trashes_waiting).toBe(2);
    const other = createRule(world.store, {match: {from_domains: ['fedex.example']}, lane: 'fyi', kind: null, enabled: true, mark_read: false, trash: '1h'});
    expect(other.trashes_waiting).toBe(0);
  });

  test('turning it off with Cancel them clears their due times, so they stay', async () => {
    const {world, rule, ids, later} = await waiting();
    expect(updateRule(world.store, rule.id, {enabled: false, waiting: 'cancel'})).toMatchObject({enabled: false, trashes_waiting: 0});
    expect(ids.map(id => world.message(id).trashDueAt)).toEqual([null, null, null]);
    await later();
    expect(ids.map(id => world.message(id).trashedAt)).toEqual([null, null, null]);
  });

  test('turning it off with Let them run, or no answer, leaves them to go to the trash as planned', async () => {
    for (const waitingAnswer of ['run', undefined] as const) {
      const {world, rule, ids, later} = await waiting();
      expect(updateRule(world.store, rule.id, {enabled: false, waiting: waitingAnswer})).toMatchObject({enabled: false, trashes_waiting: 2});
      await later();
      expect(ids.map(id => world.message(id).trashedAt !== null)).toEqual([true, true, false]);
    }
  });

  test('deleting it with Cancel them clears their due times first', async () => {
    const {world, rule, ids, later} = await waiting();
    deleteRule(world.store, rule.id, 'cancel');
    expect(ids.map(id => world.message(id)).map(message => [message.trashDueAt, message.triageRuleId])).toEqual([[null, null], [null, null], [null, null]]);
    await later();
    expect(ids.map(id => world.message(id).trashedAt)).toEqual([null, null, null]);
  });

  test('deleting it with Let them run still trashes them when due, the rule gone', async () => {
    const {world, rule, ids, later} = await waiting();
    deleteRule(world.store, rule.id, 'run');
    expect(world.message(ids[0]!)).toMatchObject({trashDueAt: expect.any(String), triageRuleId: null});
    await later();
    expect(ids.map(id => world.message(id).trashedAt !== null)).toEqual([true, true, false]);
  });

  test('editing it leaves its waiting trashes alone, and only turning it off can answer for them', async () => {
    const {world, rule, ids} = await waiting();
    const before = ids.map(id => world.message(id).trashDueAt);
    expect(updateRule(world.store, rule.id, {trash: 'never', mark_read: true}).trashes_waiting).toBe(2);
    expect(ids.map(id => world.message(id).trashDueAt)).toEqual(before);
  });
});

// A delayed trash's payload without the touched ids: what sent it.
const cause = ({touched: _touched, ...payload}: Record<string, unknown>) => payload;

describe('a verification code\'s trash at its expiry', () => {
  type World = Awaited<ReturnType<typeof setup>>['world'];
  const CODE = {fromName: 'Contoso', fromAddress: 'no-reply@contoso.example', subject: 'Your sign-in code is 482913', bodyText: 'Enter 482913 to sign in.'};
  const trashes = (world: World, id: number) =>
    world.store.db.select().from(t.commands).where(and(eq(t.commands.target, 'message'), eq(t.commands.targetId, id), eq(t.commands.kind, 'trash'))).all();
  const row = (world: World, id: number) => inbox(world.store).groups.flatMap(group => group.rows).find(one => one.id === id);

  /** New mail with a code, sorted by the model as a code email, and the minute pass. */
  async function coded(changes: Parameters<World['fetched']>[0] = {}, answer: Record<string, unknown> = {}) {
    const env = await setup();
    setSecret(env.world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    env.fake.answer(() => decision({kind: 'security', type: 'verification_code', organisation: 'Contoso', ...answer}));
    const arrived = isoNow(env.world.store);
    const id = env.deliver({...CODE, receivedAt: arrived, ...changes});
    await env.world.drain();
    const expires = new Date(Date.parse(arrived) + 15 * 60_000).toISOString();
    return {...env, id, arrived, expires, pass: new RuleTrashScheduler({store: env.world.store})};
  }

  test('new mail with a code row is due for the trash at its code\'s expiry, and the row says so', async () => {
    const {world, id, expires} = await coded();
    expect(world.message(id)).toMatchObject({code: '482913', codeExpiresAt: expires, codeTrash: true, trashDueAt: expires});
    expect(row(world, id)).toMatchObject({code: {value: '482913', expires_at: expires}, trash_due_at: expires});
  });

  test('the pass trashes it at expiry, once, as a code\'s trash with no rule, leaving it unread', async () => {
    const {world, id, pass} = await coded();
    world.advance(15 * 60_000 - 1000);
    await pass.tick();
    expect(trashes(world, id)).toEqual([]);
    world.advance(1000);
    await pass.tick();
    expect(world.message(id)).toMatchObject({trashedAt: expect.any(String), trashDueAt: null, unread: true});
    const [sent] = trashes(world, id);
    expect(cause(sent!.payload)).toEqual({message_id: id, code: true, delayed: true});
    await pass.tick();
    expect(trashes(world, id)).toHaveLength(1);
  });

  test('a restart catches up on a code that expired while the server was down, and a refused trash is tried again', async () => {
    const {world, id} = await coded();
    world.advance(86_400_000);
    const pass = new RuleTrashScheduler({store: world.store});
    await pass.tick();
    const [sent] = trashes(world, id);
    expect(sent).toMatchObject({state: 'pending'});
    failCommand(world.store, sent!.id, 'Gmail is unavailable.');
    await pass.tick();
    expect(trashes(world, id).map(command => command.state)).toEqual(['pending']);
  });

  test('an email the model typed as a code email but with no code found is never trashed', async () => {
    const {world, id, pass} = await coded({subject: 'Verify your email address', bodyText: 'Open the link to verify your email.'});
    expect(world.message(id)).toMatchObject({type: 'verification_code', code: null, codeTrash: false, trashDueAt: null});
    world.advance(86_400_000);
    await pass.tick();
    expect(world.message(id).trashedAt).toBeNull();
  });

  test('protected mail with a code in it is never a code row and never trashed', async () => {
    const {world, id, pass} = await coded({subject: 'Your password was changed', bodyText: 'Your password was changed. If this wasn\'t you, use code 482913.'});
    expect(world.message(id)).toMatchObject({protected: true, code: null, codeTrash: false, trashDueAt: null});
    world.advance(86_400_000);
    await pass.tick();
    expect(world.message(id).trashedAt).toBeNull();
  });

  test('backfilled history and mail sorted after its code expired keep their code but are never trashed', async () => {
    const env = await setup();
    setSecret(env.world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    env.fake.answer(() => decision({kind: 'security', type: 'verification_code', organisation: 'Contoso'}));
    const history = env.deliver({...CODE, receivedAt: '2026-04-02T16:00:00.000Z'}, 'Jobs', true);
    // Triage was down past the code's expiry: its row was never in the Inbox to be seen.
    const late = env.deliver({...CODE, receivedAt: new Date(env.world.store.now().getTime() - 20 * 60_000).toISOString()});
    await env.world.drain();
    for (const id of [history, late]) expect(env.world.message(id)).toMatchObject({code: '482913', codeTrash: false, trashDueAt: null});
    await new RuleTrashScheduler({store: env.world.store}).tick();
    for (const id of [history, late]) expect(env.world.message(id).trashedAt).toBeNull();
  });

  test.each([
    ['before', 5 * 60_000, true],
    ['after', 20 * 60_000, false],
  ] as const)('pinned, then unpinned %s it expires: trashed at the original expiry is %s', async (_when, unpinAt, trashed) => {
    const {world, id, expires, pass} = await coded();
    setPinned(world.store, id, true);
    expect(world.message(id).trashDueAt).toBeNull();
    expect(row(world, id)?.trash_due_at ?? null).toBeNull();
    world.advance(unpinAt);
    setPinned(world.store, id, false);
    expect(world.message(id).trashDueAt).toBe(trashed ? expires : null);
    world.advance(86_400_000);
    await pass.tick();
    expect(world.message(id).trashedAt !== null).toBe(trashed);
  });

  test('changing the Code expiry later doesn\'t move a code already waiting', async () => {
    const {world, id, expires} = await coded();
    updateSettings(world.store, {mail: {code_expiry_minutes: 60}});
    expect(world.message(id).trashDueAt).toBe(expires);
  });

  test('reading it again and finding no code takes its trash away', async () => {
    const {world, id} = await coded();
    world.store.db.update(t.messages).set({subject: 'Welcome to Contoso', snippet: ''}).where(eq(t.messages.id, id)).run();
    world.store.db.update(t.messageBodies).set({bodyText: 'Glad to have you.'}).where(eq(t.messageBodies.messageId, id)).run();
    rereadCodes(world.store, {apply: true});
    expect(world.message(id)).toMatchObject({code: null, codeTrash: false, trashDueAt: null});
  });
});

describe('a code email a written rule also trashes later', () => {
  const CODE = {fromName: 'Contoso', fromAddress: 'no-reply@contoso.example', subject: 'Your sign-in code is 482913', bodyText: 'Enter 482913 to sign in.'};

  async function both(trash: RuleTrash, expiryMinutes = 15) {
    const env = await setup();
    setSecret(env.world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    updateSettings(env.world.store, {mail: {code_expiry_minutes: expiryMinutes}});
    const rule = createRule(env.world.store, {match: {from_domains: ['contoso.example']}, lane: 'fyi', kind: 'security', enabled: true, mark_read: false, trash});
    env.world.advance(60_000);
    const arrived = isoNow(env.world.store);
    const id = env.deliver({...CODE, receivedAt: arrived});
    await env.world.drain();
    const at = (minutes: number) => new Date(Date.parse(arrived) + minutes * 60_000).toISOString();
    return {...env, rule, id, at, pass: new RuleTrashScheduler({store: env.world.store})};
  }

  test('a rule trashing an hour later: the code\'s earlier expiry wins, and the rule counts none waiting', async () => {
    const {world, rule, id, at, pass} = await both('1h');
    expect(world.message(id)).toMatchObject({triageRuleId: rule.id, codeTrash: true, trashDueAt: at(15)});
    expect(listRules(world.store).find(one => one.id === rule.id)?.trashes_waiting).toBe(0);
    updateRule(world.store, rule.id, {enabled: false, waiting: 'cancel'});
    expect(world.message(id).trashDueAt).toBe(at(15));
    world.advance(15 * 60_000);
    await pass.tick();
    expect(cause(world.store.db.select().from(t.commands).where(and(eq(t.commands.targetId, id), eq(t.commands.kind, 'trash'))).get()!.payload))
      .toEqual({message_id: id, code: true, delayed: true});
  });

  test('a rule trashing 15 min later with codes kept an hour: the rule\'s earlier time wins, and cancelling it hands back to the code\'s expiry', async () => {
    const {world, rule, id, at} = await both('15m', 60);
    expect(world.message(id)).toMatchObject({codeTrash: true, trashDueAt: at(15)});
    expect(listRules(world.store).find(one => one.id === rule.id)?.trashes_waiting).toBe(1);
    updateRule(world.store, rule.id, {enabled: false, waiting: 'cancel'});
    expect(world.message(id).trashDueAt).toBe(at(60));
  });

  test('the rule\'s earlier trash, when it runs, names the rule', async () => {
    const {world, rule, id, pass} = await both('15m', 60);
    world.advance(15 * 60_000);
    await pass.tick();
    expect(cause(world.store.db.select().from(t.commands).where(and(eq(t.commands.targetId, id), eq(t.commands.kind, 'trash'))).get()!.payload))
      .toEqual({message_id: id, rule_id: rule.id, delayed: true});
  });
});

describe('new mail by push', () => {
  async function notifying() {
    const fake = await fakeModels();
    const world = triageWorld(fake.endpoints, {notifier: store => new Notifier(store, {publicUrl: 'https://setpoint.example.com'})});
    const push = await pushedDevice(world.store);
    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    updateSettings(world.store, {notifications: {attention_mail: true, fyi_mail: true}});
    const deliver = (changes: Parameters<typeof world.fetched>[0] = {}, backfill = false) =>
      upsertMessages(world.store, world.accountId('Jobs'), [world.fetched(changes)], {backfill}).inserted[0]!;
    const log = () => world.store.db.select().from(t.notifications).all();
    return {fake, push, world, deliver, log};
  }

  test('FYI mail, once sorted, reaches the device from its sender with its subject, opening it, once', async () => {
    const {fake, push, world, deliver} = await notifying();
    fake.answer(() => decision());
    const id = deliver({fromName: 'Northwind Engineering', subject: 'Northwind Engineering Digest · October'});
    await world.drain();
    expect(world.message(id).lane).toBe('fyi');
    expect(push.shown().map(({title, body, navigate}) => ({title, body, navigate}))).toEqual([{
      title: 'Northwind Engineering', body: 'Northwind Engineering Digest · October', navigate: `https://setpoint.example.com/inbox/${id}`,
    }]);
    world.worker.configurationChanged();
    await world.drain();
    expect(push.pushed).toHaveLength(1);
  });

  test('each lane follows its own switch, and Noise never notifies', async () => {
    const {fake, push, world, deliver, log} = await notifying();
    updateSettings(world.store, {notifications: {fyi_mail: false}});
    const sorted = [];
    for (const lane of ['attention', 'fyi', 'noise'] as const) {
      fake.answer(() => decision({lane}));
      const id = deliver({subject: lane});
      await world.drain();
      sorted.push(world.message(id).lane);
    }
    expect(sorted).toEqual(['attention', 'fyi', 'noise']);
    expect(log().map(row => [row.body, row.state, row.error])).toEqual([['attention', 'sent', null], ['fyi', 'skipped', 'FYI mail notifications are off.']]);
    expect(push.shown().map(shown => shown.body)).toEqual(['attention']);
  });

  test('history, mail read before it was sorted, and mail that waited over an hour for triage stay quiet', async () => {
    const {fake, push, world, deliver, log} = await notifying();
    fake.answer(() => decision());
    deliver({subject: 'From the backfill'}, true);
    deliver({subject: 'Read in Gmail', unread: false});
    deliver({subject: 'An hour and a minute old', receivedAt: new Date(world.store.now().getTime() - 61 * 60_000).toISOString()});
    deliver({subject: 'Just in', receivedAt: world.store.now().toISOString()});
    await world.drain();
    expect(log().map(row => row.body)).toEqual(['Just in']);
    expect(push.pushed).toHaveLength(1);
  });
});

describe('the learning loop', () => {
  test('the base seed raises no prompt; board 09\'s four Northwind digests, cleared unopened, make one', () => {
    expect(currentPrompts(triageWorld({anthropic: 'http://127.0.0.1:9'}).store)).toEqual([]);
    const {world} = triageWorldOnly();
    const [prompt] = currentPrompts(world.store);
    expect(prompt).toMatchObject({organisation: 'Northwind Engineering', type: 'newsletter', count: 4, protected: false, lane: 'fyi', kind: 'updates'});
    expect(prompt!.message_ids).toHaveLength(4);
    // The same prompt keeps its id.
    expect(currentPrompts(world.store)[0]!.id).toBe(prompt!.id);
  });

  test('reading the prompts again with nothing changed writes nothing; a real change is written', () => {
    const {world} = triageWorldOnly();
    const changes = () => (world.store.sqlite.prepare('select total_changes() as n').get() as {n: number}).n;
    const stored = () => world.store.db.select().from(t.patternPrompts).all();
    // The first time the pattern is met, its prompt is written down.
    const before = changes();
    const first = currentPrompts(world.store);
    expect(changes()).toBe(before + 1);
    expect(stored()).toMatchObject([{id: first[0]!.id, organisation: 'Northwind Engineering', count: 4, answer: null}]);
    const once = changes();
    expect(currentPrompts(world.store)).toEqual(first);
    expect(changes()).toBe(once);

    // A fifth digest cleared unopened: the same prompt, its count and emails written.
    const [fifth] = upsertMessages(world.store, world.accountId('Jobs'), [world.fetched({subject: 'Northwind Engineering Digest · October 8'})], {backfill: true}).inserted;
    world.store.db.update(t.messages).set({backfill: false, lane: 'attention', organisation: 'Northwind Engineering', type: 'newsletter', kind: 'updates'}).where(eq(t.messages.id, fifth!)).run();
    setDone(world.store, fifth!, true);
    const grown = changes();
    const [prompt] = currentPrompts(world.store);
    expect(prompt).toMatchObject({id: first[0]!.id, count: 5});
    expect(prompt!.message_ids).toContain(fifth);
    expect(changes()).toBe(grown + 1);
    expect(stored()).toMatchObject([{id: first[0]!.id, count: 5, messageIds: prompt!.message_ids}]);
  });

  test('an unchanged read of the prompts takes no write lock', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setpoint-prompts-'));
    onTestFinished(() => fs.rmSync(dir, {recursive: true, force: true}));
    const {world} = triageWorldOnly();
    const file = path.join(dir, 'setpoint.db');
    fs.writeFileSync(file, world.store.sqlite.serialize());
    const {sqlite, db} = openDatabase(file);
    const other = new Database(file);
    onTestFinished(() => {
      other.close();
      sqlite.close();
    });
    const store = {...world.store, sqlite, db};
    const [prompt] = currentPrompts(store);
    // Another writer (the sync or triage worker) holds the write lock, and this one won't wait.
    sqlite.pragma('busy_timeout = 0');
    other.prepare('begin immediate').run();
    expect(currentPrompts(store)).toMatchObject([{id: prompt!.id, count: 4}]);
    other.prepare('rollback').run();
  });

  test('protected mail cleared unopened four times gets no prompt', () => {
    const {world} = triageWorldOnly();
    const account = world.accountId('Personal');
    for (const day of [1, 2, 3, 4]) {
      const [id] = upsertMessages(world.store, account, [world.fetched({subject: `Password changed ${day}`})], {backfill: true}).inserted;
      world.store.db.update(t.messages).set({backfill: false, lane: 'attention', protected: true, organisation: 'Google', type: 'alert', kind: 'security'}).where(eq(t.messages.id, id!)).run();
      setDone(world.store, id!, true);
    }
    expect(currentPrompts(world.store).map(prompt => prompt.organisation)).toEqual(['Northwind Engineering']);
  });

  test('Yes makes a learned rule that sends the next one to FYI; No keeps it quiet', async () => {
    const {fake, world, deliver} = await setup(['new-digest']);
    setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    const [prompt] = currentPrompts(world.store);
    expect(answerPrompt(world.store, prompt!.id, 'yes')).toEqual([]);
    expect(listRules(world.store).filter(rule => rule.origin === 'learned')).toMatchObject([
      {match: {organisation: 'Northwind Engineering', type: 'newsletter'}, lane: 'fyi', kind: 'updates', matches_this_month: 0},
    ]);
    // The cheap model would put the next digest in Attention. The learned rule sends it to FYI.
    fake.answer(() => decision({lane: 'attention', confidence: 0.95}));
    const id = deliver({subject: 'Northwind Engineering Digest · October 7'});
    await world.drain();
    expect(world.message(id)).toMatchObject({lane: 'fyi', kind: 'updates', triageSource: 'learned_rule'});
    expect(listRules(world.store).find(rule => rule.origin === 'learned')!.matches_this_month).toBe(1);

    // No: the prompt for another pattern stays quiet even as the count grows.
    const account = world.accountId('Jobs');
    const clear = (subject: string) => {
      const [cleared] = upsertMessages(world.store, account, [world.fetched({subject})], {backfill: true}).inserted;
      world.store.db.update(t.messages).set({backfill: false, lane: 'attention', organisation: 'Fabrikam', type: 'confirmation', kind: 'career'}).where(eq(t.messages.id, cleared!)).run();
      setDone(world.store, cleared!, true);
    };
    for (const n of [1, 2, 3, 4]) clear(`Fabrikam ${n}`);
    const fabrikam = currentPrompts(world.store).find(candidate => candidate.organisation === 'Fabrikam')!;
    expect(fabrikam.count).toBe(4);
    answerPrompt(world.store, fabrikam.id, 'no');
    clear('Fabrikam 5');
    expect(currentPrompts(world.store)).toEqual([]);
    expect(() => answerPrompt(world.store, fabrikam.id, 'yes')).toThrow('answered already');
  });

  test('an opened one before Done ends the run; undoing a learned rule keeps its prompt quiet', () => {
    const {world} = triageWorldOnly();
    const account = world.accountId('Jobs');
    const [opened] = upsertMessages(world.store, account, [world.fetched({subject: 'Digest', unread: false})], {backfill: true}).inserted;
    world.store.db.update(t.messages).set({backfill: false, lane: 'attention', organisation: 'Northwind Engineering', type: 'newsletter', kind: 'updates'}).where(eq(t.messages.id, opened!)).run();
    openMessage(world.store, opened!);
    setDone(world.store, opened!, true);
    expect(currentPrompts(world.store)).toEqual([]);

    const fresh = triageWorldOnly().world;
    const [prompt] = currentPrompts(fresh.store);
    answerPrompt(fresh.store, prompt!.id, 'yes');
    deleteRule(fresh.store, listRules(fresh.store).find(rule => rule.origin === 'learned')!.id);
    expect(currentPrompts(fresh.store)).toEqual([]);
    expect(fresh.store.db.select().from(t.patternPrompts).where(and(eq(t.patternPrompts.id, prompt!.id), eq(t.patternPrompts.answer, 'no'))).get()).toBeDefined();
  });
});

function triageWorldOnly() {
  // Board 09's fixture: four Northwind Engineering digests cleared unopened.
  return {world: triageWorld({anthropic: 'http://127.0.0.1:9'}, {fixtures: ['new-digest']})};
}

describe('the API', () => {
  test('prompts, answers, rules, triage health and AI as the web app reads them', async () => {
    const {world} = triageWorldOnly();
    const api = await signedIn(world, {triage: world.worker});
    expect((await api.send('GET', '/api/mail/triage')).body).toEqual({state: 'healthy', as_of: null, reason: null, unsorted: 0, history: {state: 'not_started', done: 0, total: 0}});
    const prompts = (await api.send('GET', '/api/mail/prompts')).body;
    expect(prompts).toEqual([expect.objectContaining({id: expect.any(Number), organisation: 'Northwind Engineering', type: 'newsletter', count: 4, protected: false})]);
    expect((await api.send('POST', `/api/mail/prompts/${prompts[0].id}`, {body: {answer: 'yes'}})).body).toEqual([]);
    expect((await api.send('POST', `/api/mail/prompts/${prompts[0].id}`, {body: {answer: 'no'}})).body.error.code).toBe('answered');
    expect((await api.send('POST', '/api/mail/prompts/999', {body: {answer: 'no'}})).status).toBe(404);

    const created = await api.send('POST', '/api/mail/rules', {body: {match: {from_domains: ['woodgrovebank.example']}, lane: 'fyi', kind: 'money'}});
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({origin: 'written', match: {from_domains: ['woodgrovebank.example']}, lane: 'fyi', kind: 'money', position: 0, enabled: true, imported: false});
    expect((await api.send('POST', '/api/mail/rules', {body: {match: {from_domains: ['x.example']}, lane: 'noise', kind: 'money'}})).body.error.message).toContain('Noise has no kind');
    expect((await api.send('POST', '/api/mail/rules', {body: {match: {subject_regex: '(['}, lane: 'fyi'}})).status).toBe(400);
    // A field's "doesn't contain" only narrows a match: on its own it has nothing to match.
    expect((await api.send('POST', '/api/mail/rules', {body: {match: {subject_excludes: ['return'], body_excludes: ['refund']}, lane: 'noise'}})).body.error.message).toContain('A rule needs something to match');
    const second = (await api.send('POST', '/api/mail/rules', {body: {match: {subject_includes: ['registrar']}, lane: 'attention'}})).body;
    expect((await api.send('PUT', '/api/mail/rules/order', {body: {rule_ids: [second.id, created.body.id]}})).body.map((rule: {id: number}) => rule.id).slice(0, 2)).toEqual([second.id, created.body.id]);
    expect((await api.send('PATCH', `/api/mail/rules/${created.body.id}`, {body: {enabled: false}})).body.enabled).toBe(false);
    // Only turning a rule off answers for its waiting trashes.
    expect((await api.send('PATCH', `/api/mail/rules/${created.body.id}`, {body: {enabled: false, waiting: 'cancel'}})).body.trashes_waiting).toBe(0);
    expect((await api.send('PATCH', `/api/mail/rules/${created.body.id}`, {body: {lane: 'fyi', waiting: 'cancel'}})).status).toBe(400);
    expect((await api.send('DELETE', `/api/mail/rules/${second.id}?waiting=later`)).status).toBe(400);
    const rules = (await api.send('GET', '/api/mail/rules')).body;
    expect(rules.map((rule: {origin: string}) => rule.origin)).toEqual(['written', 'written', 'learned']);
    expect((await api.send('DELETE', `/api/mail/rules/${second.id}?waiting=cancel`)).status).toBe(204);

    expect((await api.send('GET', '/api/ai')).body).toMatchObject({
      keys: {anthropic: false, openai: false}, triage: {cheap: null, strong: null, history: null}, usage_30_days: {calls: 0, cost_usd: 0},
      defaults: DEFAULT_FAMILIES,
    });
    // An OpenAI key stored when it was a provider stays stored, and reads as no key.
    expect((await api.send('PUT', '/api/secrets/openai_api_key', {body: {value: FAKE_KEYS.openai}})).status).toBe(204);
    expect((await api.send('GET', '/api/secrets')).body).toContainEqual({name: 'openai_api_key', set: true, updated_at: expect.any(String)});
    expect((await api.send('GET', '/api/ai')).body).toMatchObject({keys: {anthropic: false, openai: false}, triage: {cheap: null, strong: null, history: null}, alfred: null});
    expect((await api.send('PUT', '/api/secrets/anthropic_api_key', {body: {value: FAKE_KEYS.anthropic}})).status).toBe(204);
    const claude = {cheap: {provider: 'anthropic', model: CLAUDE_MODELS.sonnet.id}, strong: {provider: 'anthropic', model: CLAUDE_MODELS.opus.id}, history: {provider: 'anthropic', model: CLAUDE_MODELS.haiku.id}};
    expect((await api.send('GET', '/api/ai')).body.triage).toEqual(claude);
    expect((await api.send('GET', '/api/ai')).body.alfred).toEqual({provider: 'anthropic', model: CLAUDE_MODELS.opus.id});
    // Each family is offered once, at its current model.
    expect((await api.send('GET', '/api/ai')).body.models).toEqual(MODEL_FAMILIES.map(family => ({family, ...CLAUDE_MODELS[family]})));
    expect((await api.send('PATCH', '/api/settings', {body: {ai: {triage_model: 'haiku'}}})).status).toBe(200);
    // The defaults stay as they are, whatever is chosen, so the picker can mark them.
    expect((await api.send('GET', '/api/ai')).body.defaults).toEqual(DEFAULT_FAMILIES);
    expect((await api.send('GET', '/api/ai')).body.triage).toEqual({...claude, cheap: {provider: 'anthropic', model: CLAUDE_MODELS.haiku.id}});
    // Keys stay write-only.
    const secrets = JSON.stringify((await api.send('GET', '/api/secrets')).body);
    expect(secrets).not.toContain(FAKE_KEYS.openai);
    expect(secrets).not.toContain(FAKE_KEYS.anthropic);
  });
});
