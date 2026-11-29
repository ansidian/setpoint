// After-sorting rules as triage runs them: "When an email lands in Noise → mark read", acting
// after whatever sorted it (the model, a rule, the unsure default) without changing its lane, with
// the provider faked at its boundary and the record on an ephemeral database.
import {and, eq} from 'drizzle-orm';
import {describe, expect, test, vi} from 'vitest';
import {afterRuleInput} from '@setpoint/shared';
import * as t from '../src/db/schema.ts';
import {Notifier} from '../src/notify/index.ts';
import {setSecret} from '../src/secrets/store.ts';
import {updateSettings} from '../src/settings.ts';
import {isoNow} from '../src/store.ts';
import {upsertMessages} from '../src/sync/mailMirror.ts';
import {createAfterRule, deleteAfterRule, listAfterRules, updateAfterRule} from '../src/triage/afterSorting.ts';
import {createRule, listRules} from '../src/triage/learning.ts';
import {RuleTrashScheduler} from '../src/triage/ruleTrash.ts';
import {FAKE_KEYS, fakeModels} from './fakeModels.ts';
import type {FakeAnswer} from './fakeModels.ts';
import {fakeNtfy} from './fakeNtfy.ts';
import {signedIn} from './helpers.ts';
import {triageWorld} from './triageWorld.ts';

vi.setConfig({testTimeout: 30_000});

const decision = (changes: Record<string, unknown> = {}): FakeAnswer => ({tool: {
  lane: 'noise', kind: null, organisation: 'Contoso Outlet', via: null, type: 'promotion', key_date: null, summary: 'A sale', security: null,
  protected_class: null, confidence: 0.9, ...changes,
}});

async function setup(notify = false) {
  const fake = await fakeModels();
  const ntfy = notify ? await fakeNtfy() : null;
  const world = triageWorld(fake.endpoints, notify ? {notifier: store => new Notifier(store, {publicUrl: 'https://setpoint.example.com'})} : {});
  setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
  if (ntfy) updateSettings(world.store, {notifications: {ntfy_server: ntfy.url, attention_mail: true, fyi_mail: true}});
  const deliver = (changes: Parameters<typeof world.fetched>[0] = {}, backfill = false) =>
    upsertMessages(world.store, world.accountId('Jobs'), [world.fetched({receivedAt: isoNow(world.store), ...changes})], {backfill}).inserted[0]!;
  const commands = (id: number) => world.store.db.select().from(t.commands).where(and(eq(t.commands.target, 'message'), eq(t.commands.targetId, id))).all();
  const add = (input: Record<string, unknown>) => {
    const rule = createAfterRule(world.store, afterRuleInput.parse(input));
    // Mail arriving after it was saved.
    world.advance(60_000);
    return rule;
  };
  return {fake, ntfy, world, deliver, commands, add};
}

describe('an after-sorting rule acts on mail once it lands', () => {
  test('Noise the model sorted arrives read, by the user\'s own Mark read, its lane and sorting kept, and the rule counts it', async () => {
    const {fake, world, deliver, commands, add} = await setup();
    const rule = add({lane: 'noise', mark_read: true});
    fake.answer(() => decision());
    const id = deliver({subject: 'Contoso this week'});
    await world.drain();
    expect(world.message(id)).toMatchObject({lane: 'noise', triageSource: 'cheap_model', triageRuleId: null, unread: false, trashedAt: null});
    expect(commands(id)).toEqual([expect.objectContaining({kind: 'mark_read', payload: expect.objectContaining({message_id: id, unread: false, rule_id: null})})]);
    expect(listAfterRules(world.store)).toEqual([expect.objectContaining({id: rule.id, lane: 'noise', kind: null, mark_read: true, trash: 'never', enabled: true, matches_this_month: 1})]);
  });

  test('FYI · Updates trashing an hour later stores the due time, and the minute pass trashes it then', async () => {
    const {fake, world, deliver, add} = await setup();
    add({lane: 'fyi', kind: 'updates', trash: '1h'});
    fake.answer(() => decision({lane: 'fyi', kind: 'updates', type: 'newsletter'}));
    const arrived = isoNow(world.store);
    const id = deliver({subject: 'Digest', receivedAt: arrived});
    await world.drain();
    expect(world.message(id)).toMatchObject({lane: 'fyi', kind: 'updates', unread: true, trashDueAt: new Date(Date.parse(arrived) + 3_600_000).toISOString()});
    world.advance(3_600_000);
    await new RuleTrashScheduler({store: world.store}).tick();
    expect(world.message(id).trashedAt).not.toBeNull();
    const trash = world.store.db.select().from(t.commands).where(and(eq(t.commands.targetId, id), eq(t.commands.kind, 'trash'))).get()!;
    expect(trash.payload).toMatchObject({message_id: id, after_sorting: true, delayed: true});
    expect(trash.payload).not.toHaveProperty('rule_id');
  });

  test('FYI any kind and FYI · Updates both apply to an Updates email; another kind meets only any kind', async () => {
    const {fake, world, deliver, add} = await setup();
    const any = add({lane: 'fyi', mark_read: true});
    const updates = add({lane: 'fyi', kind: 'updates', trash: '1d'});
    fake.answer(request => decision({lane: 'fyi', kind: JSON.stringify(request.input).includes('Invoice') ? 'money' : 'updates'}));
    const digest = deliver({subject: 'Digest'});
    const invoice = deliver({subject: 'Invoice'});
    await world.drain();
    expect(world.message(digest)).toMatchObject({kind: 'updates', unread: false, trashDueAt: expect.any(String)});
    expect(world.message(invoice)).toMatchObject({kind: 'money', unread: false, trashDueAt: null});
    expect(Object.fromEntries(listAfterRules(world.store).map(rule => [rule.id, rule.matches_this_month]))).toEqual({[any.id]: 2, [updates.id]: 1});
  });

  test('Attention, protected mail, backfilled history and mail from before the rule was saved are never acted on', async () => {
    const {fake, world, deliver, commands, add} = await setup();
    const before = new Date(world.store.now().getTime() - 1000).toISOString();
    add({lane: 'noise', mark_read: true, trash: 'now'});
    add({lane: 'fyi', mark_read: true, trash: 'now'});
    fake.answer(request => decision(JSON.stringify(request.input).includes('Meeting') ? {lane: 'attention'} : {}));
    const ids = [
      deliver({subject: 'Meeting moved'}),
      deliver({subject: 'Your password was changed'}),
      deliver({subject: 'Old sale', receivedAt: '2026-04-02T16:00:00.000Z'}, true),
      deliver({subject: 'Sale from before', receivedAt: before}),
    ];
    await world.drain();
    for (const id of ids) {
      expect(world.message(id)).toMatchObject({unread: true, trashedAt: null, trashDueAt: null});
      expect(commands(id)).toEqual([]);
    }
    expect(listAfterRules(world.store).map(rule => rule.matches_this_month)).toEqual([0, 0]);
  });

  test('a rule turned off does nothing, and turned on again acts only on mail from then on', async () => {
    const {fake, world, deliver, add} = await setup();
    const rule = add({lane: 'noise', mark_read: true});
    updateAfterRule(world.store, rule.id, {enabled: false});
    fake.answer(() => decision());
    const whileOff = deliver({subject: 'While off'});
    await world.drain();
    expect(world.message(whileOff).unread).toBe(true);
    const arrivedWhileOff = isoNow(world.store);
    world.advance(60_000);
    updateAfterRule(world.store, rule.id, {enabled: true});
    const late = deliver({subject: 'Late', receivedAt: arrivedWhileOff});
    const fresh = deliver({subject: 'Fresh'});
    await world.drain();
    expect([world.message(late).unread, world.message(fresh).unread]).toEqual([true, false]);
  });
});

describe('with a written rule\'s actions', () => {
  const UPS = {fromName: 'UPS', fromAddress: 'auto@ups.example', subject: 'Your package was delivered', bodyText: 'Left at front door.'};

  test('read if any says so, trash at the earliest due time, as one change; the written rule keeps the email', async () => {
    const {world, deliver, commands, add} = await setup();
    const written = createRule(world.store, {match: {from_domains: ['ups.example']}, lane: 'fyi', kind: 'deliveries', enabled: true, mark_read: false, trash: '1w'});
    add({lane: 'fyi', mark_read: true, trash: '1d'});
    const arrived = isoNow(world.store);
    const id = deliver({...UPS, receivedAt: arrived});
    await world.drain();
    expect(world.message(id)).toMatchObject({lane: 'fyi', triageRuleId: written.id, unread: false, trashDueAt: new Date(Date.parse(arrived) + 86_400_000).toISOString()});
    expect(commands(id).map(command => command.kind)).toEqual(['mark_read']);
    // The day's trash is the after-sorting rule's, so the written rule has none waiting.
    expect(listRules(world.store).find(rule => rule.id === written.id)).toMatchObject({matches_this_month: 1, trashes_waiting: 0});
  });

  test('the written rule\'s earlier trash wins, and stays its own to cancel', async () => {
    const {world, deliver, add} = await setup();
    const written = createRule(world.store, {match: {from_domains: ['ups.example']}, lane: 'fyi', kind: 'deliveries', enabled: true, mark_read: false, trash: '15m'});
    add({lane: 'fyi', kind: 'deliveries', trash: '1w'});
    const arrived = isoNow(world.store);
    const id = deliver({...UPS, receivedAt: arrived});
    await world.drain();
    expect(world.message(id).trashDueAt).toBe(new Date(Date.parse(arrived) + 15 * 60_000).toISOString());
    expect(listRules(world.store).find(rule => rule.id === written.id)?.trashes_waiting).toBe(1);
  });

  test('a written rule trashing now and an after-sorting rule marking read are one trash that marks it read', async () => {
    const {world, deliver, commands, add} = await setup();
    createRule(world.store, {match: {from_domains: ['ups.example']}, lane: 'noise', kind: null, enabled: true, mark_read: false, trash: 'now'});
    add({lane: 'noise', mark_read: true});
    const id = deliver(UPS);
    await world.drain();
    expect(world.message(id)).toMatchObject({unread: false, trashedAt: expect.any(String)});
    expect(commands(id)).toEqual([expect.objectContaining({kind: 'trash', payload: expect.objectContaining({mark_read: true})})]);
  });
});

describe('saving them', () => {
  test('one rule per lane and kind; FYI any kind and one FYI kind are different pairs', async () => {
    const {world, add} = await setup();
    add({lane: 'noise', mark_read: true});
    const any = add({lane: 'fyi', mark_read: true});
    const updates = add({lane: 'fyi', kind: 'updates', mark_read: true});
    expect(() => add({lane: 'noise', trash: '1w'})).toThrow('There’s already a rule for Noise');
    expect(() => add({lane: 'fyi', mark_read: true})).toThrow('There’s already a rule for FYI');
    expect(() => updateAfterRule(world.store, any.id, {kind: 'updates'})).toThrow('There’s already a rule for FYI · Updates');
    deleteAfterRule(world.store, updates.id);
    expect(updateAfterRule(world.store, any.id, {kind: 'updates'})).toMatchObject({lane: 'fyi', kind: 'updates'});
  });

  test.each([
    ['Attention', {lane: 'attention', mark_read: true}],
    ['Noise with a kind', {lane: 'noise', kind: 'updates', mark_read: true}],
    ['a rule that does nothing', {lane: 'noise'}],
  ])('%s is refused', (_, input) => {
    expect(afterRuleInput.safeParse(input).success).toBe(false);
  });

  test('an edit that leaves it doing nothing is refused, and moving it to Noise drops its kind', async () => {
    const {world, add} = await setup();
    const rule = add({lane: 'fyi', kind: 'updates', mark_read: true});
    expect(() => updateAfterRule(world.store, rule.id, {mark_read: false})).toThrow('A rule needs something to do');
    expect(updateAfterRule(world.store, rule.id, {lane: 'noise'})).toMatchObject({lane: 'noise', kind: null});
  });
});

describe('notifications', () => {
  test('FYI an after-sorting rule marks read doesn\'t notify; without it, it does', async () => {
    const {fake, ntfy, world, deliver, add} = await setup(true);
    fake.answer(request => decision({lane: 'fyi', kind: JSON.stringify(request.input).includes('Digest') ? 'updates' : 'money'}));
    add({lane: 'fyi', kind: 'updates', mark_read: true});
    deliver({subject: 'Digest'});
    deliver({subject: 'Invoice'});
    await world.drain();
    expect(ntfy!.published.map(message => message.body.message)).toEqual(['Invoice']);
  });
});

describe('the API', () => {
  test('after-sorting rules as the web app reads and writes them', async () => {
    const {world} = await setup();
    const api = await signedIn(world, {triage: world.worker});
    const noise = await api.send('POST', '/api/mail/after-rules', {body: {lane: 'noise', mark_read: true}});
    expect(noise.status).toBe(201);
    expect(noise.body).toEqual({id: expect.any(Number), lane: 'noise', kind: null, enabled: true, mark_read: true, trash: 'never', created_at: expect.any(String), matches_this_month: 0});
    const taken = await api.send('POST', '/api/mail/after-rules', {body: {lane: 'noise', trash: '1w'}});
    expect([taken.status, taken.body.error.code]).toEqual([409, 'taken']);
    expect((await api.send('POST', '/api/mail/after-rules', {body: {lane: 'attention', mark_read: true}})).status).toBe(400);
    const updates = (await api.send('POST', '/api/mail/after-rules', {body: {lane: 'fyi', kind: 'updates', trash: '1w'}})).body;
    await api.send('POST', '/api/mail/after-rules', {body: {lane: 'fyi', mark_read: true}});
    expect((await api.send('GET', '/api/mail/after-rules')).body.map((rule: {lane: string; kind: string | null}) => [rule.lane, rule.kind])).toEqual([['noise', null], ['fyi', null], ['fyi', 'updates']]);
    expect((await api.send('PATCH', `/api/mail/after-rules/${updates.id}`, {body: {enabled: false}})).body.enabled).toBe(false);
    expect((await api.send('PATCH', `/api/mail/after-rules/${updates.id}`, {body: {trash: 'never'}})).status).toBe(400);
    expect((await api.send('DELETE', `/api/mail/after-rules/${updates.id}`)).status).toBe(204);
    expect((await api.send('DELETE', `/api/mail/after-rules/${updates.id}`)).status).toBe(404);
  });
});
