// The sync engine, driven by a fake adapter through every health state, and the
// command layer run through it: confirmed, retried, failed in place. It also covers the dev
// provider, which serves only dev sources.
import {eq} from 'drizzle-orm';
import {describe, expect, onTestFinished, test, vi} from 'vitest';
import {commandPresenter} from '../src/commands/index.ts';
import {openMessage, snoozeMessage} from '../src/commands/mail.ts';
import {updateItem} from '../src/commands/items.ts';
import * as t from '../src/db/schema.ts';
import {zoned} from '../src/dev/sample.ts';
import {Notifier} from '../src/notify/index.ts';
import {boardRefusals, devProvider} from '../src/providers/dev/index.ts';
import {sourceList} from '../src/queries/sources.ts';
import {writeSourceCredentials} from '../src/secrets/store.ts';
import type {AdapterContext, SourceAdapter} from '../src/sync/adapter.ts';
import {SyncEngine} from '../src/sync/engine.ts';
import {ProviderError, sourceFailure} from '../src/sync/errors.ts';
import {Adapters} from '../src/sync/registry.ts';
import {itemUpdateInput} from '@setpoint/shared';
import {pushedDevice} from './fakePush.ts';
import {liveEvents, world} from './helpers.ts';
import type {World} from './helpers.ts';

const SECOND = 1000;

/** A fake adapter whose next check does what the test says: succeed, fail, or hang until released. */
function fakeAdapter() {
  type Next = {ok: true} | {error: Error} | {hang: true};
  let next: Next = {ok: true};
  let release: ((error?: ProviderError) => void) | null = null;
  const calls: {kind: string; cursor?: string | null; credentials: unknown}[] = [];
  let cursor = 0;
  const check = (kind: string, context: AdapterContext, from?: string | null) => {
    calls.push({kind, cursor: from, credentials: context.credentials()});
    if ('error' in next) return Promise.reject(next.error);
    if ('hang' in next) return new Promise<void>((resolve, reject) => (release = error => (error ? reject(error) : resolve())));
    return Promise.resolve();
  };
  const adapter: SourceAdapter = {
    async sync(context, from) {
      await check('sync', context, from);
      cursor += 1;
      return {cursor: `history-${cursor}`};
    },
    sweep: context => check('sweep', context),
    async execute() {
      if ('error' in next) throw next.error;
    },
  };
  return {
    adapter, calls,
    succeed: () => (next = {ok: true}),
    fail: (error: Error) => (next = {error}),
    hang: () => (next = {hang: true}),
    release: (error?: ProviderError) => release?.(error),
  };
}

/** An iCloud account polled every minute, with credentials: stale after 3 minutes without a check. */
function icloud(w: World) {
  const account = w.store.db.insert(t.accounts).values({provider: 'icloud', label: 'iCloud', address: 'user@example.net', colour: 'ink2', icon: 'cloud', position: 0, createdAt: w.store.now().toISOString()}).returning().get();
  const source = w.store.db.insert(t.sources).values({provider: 'icloud', accountId: account.id, syncMode: 'poll', intervalSeconds: 60, createdAt: w.store.now().toISOString()}).returning().get();
  writeSourceCredentials(w.store, source.id, {kind: 'app_password', username: 'user@example.net', password: 'abcd-efgh-ijkl-mnop'});
  return source.id;
}

const health = (w: World, sourceId: number) => sourceList(w.store).find(source => source.id === sourceId)!.health;
const healthEvents = (w: World) => liveEvents(w).filter(event => event.type === 'health');

describe('a fake adapter through the four health states', () => {
  test('healthy, failing, stale, needs reconnect, and healthy again', async () => {
    const w = world();
    const push = await pushedDevice(w.store);
    const fake = fakeAdapter();
    const engine = new SyncEngine({store: w.store, adapters: new Adapters({icloud: fake.adapter}), notifier: new Notifier(w.store, {publicUrl: 'https://setpoint.example.com'})});
    const id = icloud(w);

    // Healthy: the first check runs at once, from no cursor, with the decrypted credentials.
    await engine.tick();
    await engine.settled();
    expect(health(w, id)).toMatchObject({state: 'healthy', as_of: w.store.now().toISOString()});
    expect(fake.calls).toEqual([{kind: 'sync', cursor: null, credentials: {kind: 'app_password', username: 'user@example.net', password: 'abcd-efgh-ijkl-mnop'}}]);
    const lastSuccess = w.store.now().toISOString();

    // Not due yet: no check.
    w.advance(30 * SECOND);
    await engine.tick();
    await engine.settled();
    expect(fake.calls).toHaveLength(1);

    // Failing: the next check runs from the stored cursor and the provider errors.
    w.advance(30 * SECOND);
    fake.fail(new ProviderError('transient', 'IMAP: Too many simultaneous connections', {status: 503}));
    await engine.tick();
    await engine.settled();
    expect(fake.calls[1]).toMatchObject({kind: 'sync', cursor: 'history-1'});
    expect(health(w, id)).toEqual({state: 'failing', as_of: lastSuccess, reason: 'IMAP: Too many simultaneous connections', detail: null, last_check_at: w.store.now().toISOString()});
    // The retry policy brings it back in 30 seconds, not before.
    w.advance(29 * SECOND);
    await engine.tick();
    await engine.settled();
    expect(fake.calls).toHaveLength(2);
    w.advance(SECOND);
    fake.succeed();
    await engine.tick();
    await engine.settled();
    expect(fake.calls).toHaveLength(3);
    expect(health(w, id).state).toBe('healthy');

    // Stale: a check hangs, so none finishes within twice the interval plus the grace.
    w.advance(60 * SECOND);
    fake.hang();
    await engine.tick();
    expect(fake.calls).toHaveLength(4);
    w.advance(3 * 60 * SECOND + SECOND);
    await engine.tick();
    expect(health(w, id)).toMatchObject({state: 'stale', as_of: new Date(Date.parse(w.store.now().toISOString()) - 4 * 60 * SECOND - SECOND).toISOString()});
    // No second check starts while the first hangs.
    expect(fake.calls).toHaveLength(4);

    // Needs reconnect: the hung check ends with the credentials refused.
    fake.release(new ProviderError('auth', 'AUTHENTICATIONFAILED Invalid credentials', {status: 401}));
    await engine.settled();
    expect(health(w, id)).toMatchObject({state: 'needs_reconnect', reason: 'AUTHENTICATIONFAILED Invalid credentials'});
    // One notification, and no more checks until new credentials arrive.
    w.advance(10 * 60 * SECOND);
    await engine.tick();
    await engine.settled();
    expect(fake.calls).toHaveLength(4);
    expect(push.shown().map(shown => [shown.title, shown.navigate])).toEqual([['iCloud needs sign-in', 'https://setpoint.example.com/settings/accounts']]);

    // Reconnected: new credentials clear it, and the next check is healthy.
    fake.succeed();
    writeSourceCredentials(w.store, id, {kind: 'app_password', username: 'user@example.net', password: 'qrst-uvwx-yzab-cdef'});
    await engine.tick();
    await engine.settled();
    expect(health(w, id).state).toBe('healthy');
    expect(fake.calls.at(-1)!.credentials).toMatchObject({password: 'qrst-uvwx-yzab-cdef'});

    // Each change was announced once, naming the source: healthy, failing, healthy, stale, needs
    // reconnect, stale (no check for ten minutes) until the new credentials' check, healthy.
    expect(healthEvents(w)).toEqual(Array.from({length: 7}, () => ({type: 'health', sources: [id]})));
    engine.stop();
  });

  test('a push source sweeps on its schedule instead of syncing', async () => {
    const w = world();
    const fake = fakeAdapter();
    const account = w.store.db.insert(t.accounts).values({provider: 'gmail', label: 'Work', address: 'user@work.example.org', colour: 'comf', icon: 'work', position: 0, createdAt: w.store.now().toISOString()}).returning().get();
    w.store.db.insert(t.sources).values({provider: 'gmail', accountId: account.id, syncMode: 'push', intervalSeconds: 300, createdAt: w.store.now().toISOString()}).run();
    const engine = new SyncEngine({store: w.store, adapters: new Adapters({gmail: fake.adapter})});
    await engine.tick();
    await engine.settled();
    expect(fake.calls.map(call => call.kind)).toEqual(['sweep']);
    engine.pushed(1);
    await engine.tick();
    await engine.settled();
    expect(fake.calls.map(call => call.kind)).toEqual(['sweep', 'sync']);
  });

  test('a push while its sync is running syncs again once that one is done, since the running one may have read the provider before the change', async () => {
    const w = world();
    const fake = fakeAdapter();
    const account = w.store.db.insert(t.accounts).values({provider: 'gmail', label: 'Work', address: 'user@work.example.org', colour: 'comf', icon: 'work', position: 0, createdAt: w.store.now().toISOString()}).returning().get();
    w.store.db.insert(t.sources).values({provider: 'gmail', accountId: account.id, syncMode: 'push', intervalSeconds: 300, createdAt: w.store.now().toISOString()}).run();
    const engine = new SyncEngine({store: w.store, adapters: new Adapters({gmail: fake.adapter})});
    await engine.tick();
    await engine.settled();
    fake.hang();
    engine.pushed(1);
    await engine.tick();
    expect(fake.calls.map(call => call.kind)).toEqual(['sweep', 'sync']);
    // Two more pushes while it runs: one more sync, not two.
    engine.pushed(1);
    engine.pushed(1);
    fake.succeed();
    fake.release();
    await engine.settled();
    await engine.tick();
    await engine.settled();
    expect(fake.calls.map(call => call.kind)).toEqual(['sweep', 'sync', 'sync']);
    await engine.tick();
    await engine.settled();
    expect(fake.calls.map(call => call.kind)).toEqual(['sweep', 'sync', 'sync']);
  });

  test('a sync a restart caught mid-run runs again as the server starts, not once its lease runs out', async () => {
    const w = world();
    const fake = fakeAdapter();
    const sourceId = icloud(w);
    const before = new SyncEngine({store: w.store, adapters: new Adapters({icloud: fake.adapter})});
    fake.hang();
    await before.tick();
    expect(fake.calls.map(call => call.kind)).toEqual(['sync']);
    // The restart: a new engine on the same database, the old run never finished.
    fake.succeed();
    const after = new SyncEngine({store: w.store, adapters: new Adapters({icloud: fake.adapter})});
    after.start(60 * SECOND);
    onTestFinished(() => after.stop());
    await after.settled();
    expect(fake.calls.map(call => call.kind)).toEqual(['sync', 'sync']);
    expect(w.store.db.select().from(t.jobs).where(eq(t.jobs.key, `sync:${sourceId}`)).all().map(job => job.state)).toEqual(['done']);
  });
});

describe('one Google consent, one reconnect alert', () => {
  /** A Google account as Connect Gmail leaves it: Gmail and Calendar, each with the same consent. */
  function google(w: World) {
    const now = w.store.now().toISOString();
    const account = w.store.db.insert(t.accounts).values({provider: 'gmail', label: 'Personal', address: 'user@example.com', colour: 'cool', icon: 'person', position: 0, createdAt: now}).returning().get();
    return (['gmail', 'google_calendar'] as const).map(provider => {
      const source = w.store.db.insert(t.sources).values({provider, accountId: account.id, syncMode: 'poll', intervalSeconds: 60, createdAt: now}).returning().get();
      writeSourceCredentials(w.store, source.id, {kind: 'oauth', refresh_token: 'refresh-personal', access_token: null, expires_at: null, scope: null});
      return source.id;
    });
  }

  test('a revoked consent refused by Gmail and Calendar alike sends "Personal needs sign-in" once; a later revocation, once more', async () => {
    const w = world();
    const push = await pushedDevice(w.store);
    const [gmail, calendar] = [fakeAdapter(), fakeAdapter()];
    const engine = new SyncEngine({store: w.store, adapters: new Adapters({gmail: gmail.adapter, google_calendar: calendar.adapter}), notifier: new Notifier(w.store, {publicUrl: 'https://setpoint.example.com'})});
    const ids = google(w);
    const revoked = new ProviderError('auth', 'Google refused Setpoint\'s access: Token has been expired or revoked. (invalid_grant) (400 Bad Request)', {status: 400});

    // Both refuse in the same round.
    gmail.fail(revoked);
    calendar.fail(revoked);
    await engine.tick();
    await engine.settled();
    expect(ids.map(id => health(w, id).state)).toEqual(['needs_reconnect', 'needs_reconnect']);
    expect(push.shown().map(shown => shown.title)).toEqual(['Personal needs sign-in']);

    // Reconnected (both sources take the new consent), then revoked again: Calendar first, Gmail a minute later.
    gmail.succeed();
    calendar.succeed();
    for (const id of ids) writeSourceCredentials(w.store, id, {kind: 'oauth', refresh_token: 'refresh-personal-2', access_token: null, expires_at: null, scope: null});
    await engine.tick();
    await engine.settled();
    w.advance(60 * SECOND);
    calendar.fail(revoked);
    await engine.tick();
    await engine.settled();
    w.advance(60 * SECOND);
    gmail.fail(revoked);
    await engine.tick();
    await engine.settled();
    expect(ids.map(id => health(w, id).state)).toEqual(['needs_reconnect', 'needs_reconnect']);
    expect(push.shown().map(shown => shown.title)).toEqual(['Personal needs sign-in', 'Personal needs sign-in']);
  });
});

describe('commands through the engine', () => {
  test('the dev provider confirms an open; the live events name the email and its command', async () => {
    const w = world({seed: true});
    const engine = new SyncEngine({store: w.store, adapters: new Adapters({}, devProvider())});
    const northwind = w.store.db.select().from(t.messages).where(eq(t.messages.subject, 'Interview availability for Software Engineer I')).get()!;
    const command = openMessage(w.store, northwind.id)!;
    await engine.tick();
    await engine.settled();
    expect(w.store.db.select().from(t.commands).where(eq(t.commands.id, command.id)).get()).toMatchObject({state: 'confirmed', providerMessage: null});
    const mail = liveEvents(w).filter(event => event.type === 'mail');
    expect(mail).toEqual([
      {type: 'mail', messages: [northwind.id], accounts: [northwind.accountId], commands: [command.id]},
      {type: 'mail', messages: [northwind.id], accounts: [northwind.accountId], commands: [command.id]},
    ]);
  });

  test('a snooze sent late behind its email\'s open (both kept offline) returns the email once the open is confirmed', async () => {
    const w = world({seed: true});
    const engine = new SyncEngine({store: w.store, adapters: new Adapters({}, devProvider())});
    const northwind = w.store.db.select().from(t.messages).where(eq(t.messages.subject, 'Interview availability for Software Engineer I')).get()!;
    openMessage(w.store, northwind.id);
    snoozeMessage(w.store, northwind.id, new Date(w.store.now().getTime() - 60 * SECOND).toISOString());
    // The open still waits for its provider, so the email stays due.
    expect(w.store.db.select().from(t.messages).where(eq(t.messages.id, northwind.id)).get()!.snoozedUntil).not.toBeNull();
    await engine.tick();
    await engine.settled();
    expect(w.store.db.select().from(t.messages).where(eq(t.messages.id, northwind.id)).get()).toMatchObject({snoozedUntil: null, returnedAt: w.store.now().toISOString()});
  });

  test('held, the dev provider keeps a change pending until it\'s let go, then confirms it', async () => {
    const w = world({seed: true});
    let holding = true;
    let asked = 0;
    const held = () => {
      asked += 1;
      return holding;
    };
    const engine = new SyncEngine({store: w.store, adapters: new Adapters({}, devProvider({held}))});
    const northwind = w.store.db.select().from(t.messages).where(eq(t.messages.subject, 'Interview availability for Software Engineer I')).get()!;
    const command = openMessage(w.store, northwind.id)!;
    await engine.tick();
    const state = () => w.store.db.select().from(t.commands).where(eq(t.commands.id, command.id)).get()!.state;
    // Asked again after the first answer: it's waiting on the hold, not done.
    await vi.waitFor(() => expect(asked).toBeGreaterThan(1));
    expect(state()).toBe('pending');
    holding = false;
    await engine.settled();
    expect(state()).toBe('confirmed');
  });

  test('board 19b through the dev provider: the move fails with Google\'s 409, in place', async () => {
    const w = world({seed: true});
    const engine = new SyncEngine({store: w.store, adapters: new Adapters({}, devProvider({refuse: boardRefusals}))});
    const dinner = w.store.db.select().from(t.items).where(eq(t.items.title, 'Dinner with Sam')).get()!;
    const command = updateItem(w.store, dinner.id, itemUpdateInput.parse({changes: {starts_at: zoned('2026-10-10', '19:00'), ends_at: zoned('2026-10-10', '21:00')}}));
    await engine.tick();
    await engine.settled();
    expect(w.store.db.select().from(t.commands).where(eq(t.commands.id, command.id)).get()).toMatchObject({
      state: 'failed', providerMessage: 'The requested event was modified by another client. (409 Conflict)',
    });
    expect(w.store.db.select().from(t.items).where(eq(t.items.id, dinner.id)).get()!.startsAt).toBe(zoned('2026-10-10', '19:00'));
  });

  test('a transient failure stays pending and retries; a permanent one fails with the provider\'s words', async () => {
    const w = world({seed: true});
    const fake = fakeAdapter();
    // The seed's Gmail sources, served by the fake instead of the dev provider.
    w.store.db.update(t.sources).set({dev: false}).run();
    const engine = new SyncEngine({store: w.store, adapters: new Adapters({gmail: fake.adapter})});
    const statement = w.store.db.select().from(t.messages).where(eq(t.messages.subject, 'Statement ready')).get()!;
    fake.fail(new ProviderError('transient', 'Backend Error', {status: 503}));
    const command = openMessage(w.store, statement.id)!;
    await engine.tick();
    await engine.settled();
    const state = () => w.store.db.select().from(t.commands).where(eq(t.commands.id, command.id)).get()!;
    // Still pending, it carries the provider's words while it waits to try again, and says so live.
    expect(state()).toMatchObject({state: 'pending', providerMessage: 'Backend Error'});
    // And says when that was, and when it's tried next.
    expect(commandPresenter(w.store)(state()).retry).toEqual({failed_at: w.store.now().toISOString(), next_at: new Date(w.store.now().getTime() + 30 * SECOND).toISOString()});
    expect(liveEvents(w).filter(event => event.type === 'mail')).toEqual([
      {type: 'mail', messages: [statement.id], accounts: [statement.accountId], commands: [command.id]},
      {type: 'mail', messages: [statement.id], accounts: [statement.accountId], commands: [command.id]},
    ]);
    fake.fail(new ProviderError('permanent', 'Requested entity was not found.', {status: 404}));
    w.advance(30 * SECOND);
    await engine.tick();
    await engine.settled();
    expect(state()).toMatchObject({state: 'failed', providerMessage: 'Requested entity was not found.'});
  });

  test('a fault of Setpoint\'s own says so in plain words, on the source and on the change, with the raw error kept for the tooltip and the log', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());
    const w = world({seed: true});
    const fake = fakeAdapter();
    w.store.db.update(t.sources).set({dev: false, lastCheckAt: null}).run();
    const engine = new SyncEngine({store: w.store, adapters: new Adapters({gmail: fake.adapter})});
    const statement = w.store.db.select().from(t.messages).where(eq(t.messages.subject, 'Statement ready')).get()!;
    const source = w.store.db.select().from(t.sources).where(eq(t.sources.accountId, statement.accountId)).all().find(row => row.provider === 'gmail')!;
    const raw = new Error('UNIQUE constraint failed: messages.id');
    fake.fail(raw);
    const command = openMessage(w.store, statement.id)!;
    const state = () => w.store.db.select().from(t.commands).where(eq(t.commands.id, command.id)).get()!;
    await engine.tick();
    await engine.settled();
    expect(health(w, source.id)).toMatchObject({state: 'failing', reason: 'Setpoint couldn\'t read Gmail.', detail: 'UNIQUE constraint failed: messages.id'});
    expect(state()).toMatchObject({state: 'pending', providerMessage: 'Setpoint couldn\'t send this change.'});
    expect(logged.mock.calls.filter(call => call.includes(raw)).length).toBeGreaterThanOrEqual(2);
    // Tried again until the retries run out, it fails in place with the same words.
    for (let tries = 0; tries < 20 && state().state === 'pending'; tries += 1) {
      w.advance(3600 * SECOND);
      await engine.tick();
      await engine.settled();
    }
    expect(state()).toMatchObject({state: 'failed', providerMessage: 'Setpoint couldn\'t send this change.'});
    // The provider's own error next: its words, and no detail left from before.
    fake.fail(new ProviderError('transient', 'Backend Error (503 Service Unavailable)', {status: 503}));
    w.advance(3600 * SECOND);
    await engine.tick();
    await engine.settled();
    expect(health(w, source.id)).toMatchObject({state: 'failing', reason: 'Backend Error (503 Service Unavailable)', detail: null});
  });

  test.each([
    ['a request that never got there', new TypeError('fetch failed', {cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), {code: 'ENOTFOUND'})}), 'Couldn\'t reach Gmail (ENOTFOUND).', null],
    ['an answer cut off', new TypeError('terminated'), 'Couldn\'t reach Gmail.', null],
    ['no answer in time', new DOMException('The operation was aborted due to timeout', 'TimeoutError'), 'The provider didn\'t answer in time.', null],
    ['a provider\'s refusal', new ProviderError('permanent', 'Not Found (404 Not Found)', {status: 404}), 'Not Found (404 Not Found)', null],
    ['a bug', new TypeError('x is not a function'), 'Setpoint couldn\'t read Gmail.', 'x is not a function'],
  ])('what a source failed on: %s', (_, caught, message, detail) => {
    const failure = sourceFailure(caught, 'Gmail', 'Setpoint couldn\'t read Gmail.');
    expect([failure.error.message, failure.detail]).toEqual([message, detail]);
  });

  test('a change that retried and then went through settles with no words', async () => {
    const w = world({seed: true});
    const fake = fakeAdapter();
    w.store.db.update(t.sources).set({dev: false}).run();
    const engine = new SyncEngine({store: w.store, adapters: new Adapters({gmail: fake.adapter})});
    const statement = w.store.db.select().from(t.messages).where(eq(t.messages.subject, 'Statement ready')).get()!;
    fake.fail(new ProviderError('transient', 'Scheduled maintenance (503 Service Unavailable)', {status: 503}));
    const command = openMessage(w.store, statement.id)!;
    await engine.tick();
    await engine.settled();
    fake.succeed();
    w.advance(30 * SECOND);
    await engine.tick();
    await engine.settled();
    expect(w.store.db.select().from(t.commands).where(eq(t.commands.id, command.id)).get()).toMatchObject({state: 'confirmed', providerMessage: null});
  });

  test('a running engine sends a change on as it\'s made, not at its next tick', async () => {
    const w = world({seed: true});
    const engine = new SyncEngine({store: w.store, adapters: new Adapters({}, devProvider())});
    // Ticks a minute apart: only the change itself can start its job in time.
    engine.start(60 * SECOND);
    onTestFinished(() => engine.stop());
    await engine.settled();
    const dinner = w.store.db.select().from(t.items).where(eq(t.items.title, 'Dinner with Sam')).get()!;
    const command = updateItem(w.store, dinner.id, itemUpdateInput.parse({changes: {starts_at: zoned('2026-10-09', '20:00'), ends_at: zoned('2026-10-09', '22:00')}}));
    await vi.waitFor(() => {
      expect(w.store.db.select().from(t.commands).where(eq(t.commands.id, command.id)).get()).toMatchObject({state: 'confirmed'});
    }, {timeout: 2 * SECOND});
  });

  test('a command with no adapter for its source fails, saying so', async () => {
    const w = world({seed: true});
    const engine = new SyncEngine({store: w.store, adapters: new Adapters()});
    const statement = w.store.db.select().from(t.messages).where(eq(t.messages.subject, 'Statement ready')).get()!;
    const command = openMessage(w.store, statement.id)!;
    await engine.tick();
    await engine.settled();
    expect(w.store.db.select().from(t.commands).where(eq(t.commands.id, command.id)).get()).toMatchObject({
      state: 'failed', providerMessage: 'Setpoint has no connection to send this change through.',
    });
  });
});

describe('the dev provider never serves a real account', () => {
  test('the registry gives it only dev sources without credentials', () => {
    const dev = devProvider();
    const adapters = new Adapters({}, dev);
    const w = world({seed: true});
    const source = w.store.db.select().from(t.sources).get()!;
    expect(adapters.adapterFor(source)).toBe(dev);
    expect(adapters.adapterFor({...source, dev: false})).toBeNull();
    expect(adapters.adapterFor({...source, credentials: 'sp2:…'})).toBeNull();
  });

  test('a dev source can\'t take credentials, by the API\'s rule and the database\'s', () => {
    const w = world({seed: true});
    const source = w.store.db.select().from(t.sources).get()!;
    expect(() => writeSourceCredentials(w.store, source.id, {kind: 'api_key', key: 'x'})).toThrow(/dev source/);
    expect(() => w.store.db.update(t.sources).set({credentials: 'sp2:x'}).where(eq(t.sources.id, source.id)).run()).toThrow(/CHECK constraint failed: sources_dev_credentials/);
  });

  test('handed a real source anyway, it refuses', async () => {
    const w = world({seed: true});
    const source = {...w.store.db.select().from(t.sources).get()!, dev: false};
    const context: AdapterContext = {store: w.store, source, credentials: () => null, signal: new AbortController().signal};
    await expect(devProvider().sync(context, null)).rejects.toThrow(/only the seed's dev sources/);
  });
});
