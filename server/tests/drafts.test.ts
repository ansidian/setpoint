// Drafts through the API, on the seed: started filled on the server, one per email and kind, saved
// as the user types, listed, discarded, marked on their email's row, and held by Send for Undo.
import {SEED_NOW, SEND_HOLD_MS} from '@setpoint/shared';
import {and, eq, lte} from 'drizzle-orm';
import fs from 'node:fs';
import {describe, expect, test} from 'vitest';
import {openDatabase} from '../src/db/open.ts';
import * as t from '../src/db/schema.ts';
import {devProvider} from '../src/providers/dev/index.ts';
import {sweepEmptyDrafts} from '../src/sending/drafts.ts';
import {SendWorker} from '../src/sending/worker.ts';
import {SyncEngine} from '../src/sync/engine.ts';
import {Adapters} from '../src/sync/registry.ts';
import {removeMessages} from '../src/sync/mailMirror.ts';
import {liveEvents, signedIn, world} from './helpers.ts';
import type {World} from './helpers.ts';

// The seed: Business (1) is user@studio.example.com, Personal (2) user@example.com, Work (3)
// user@work.example.org. Theo Walsh's last email to Personal is 55, and the last mail the user
// sent went from Work.
const THEO = 55;
const SAM_LEE = 21;
const PERSONAL = 2;
const BUSINESS = 1;
const WORK = 3;
const DAY = 24 * 60 * 60_000;

async function setup() {
  const w = world({seed: true});
  const api = await signedIn(w);
  return {w, api};
}

const setHeaders = (w: World, id: number, fields: Partial<typeof t.messages.$inferInsert>) =>
  w.store.db.update(t.messages).set(fields).where(eq(t.messages.id, id)).run();

const body = (text: string) => [{type: 'paragraph', runs: [{text, marks: [], href: null}]}];

describe('Starting a draft', () => {
  test('a reply is filled on the server: to the sender, its subject, from the address the email came to', async () => {
    const {api} = await setup();
    const started = await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}});
    expect(started.status).toBe(201);
    expect(started.body).toMatchObject({
      kind: 'reply', message_id: THEO, from: {account_id: PERSONAL, address: 'user@example.com'},
      to: [{name: 'Theo Walsh', address: 'theo.walsh@example.org'}], cc: [], bcc: [], subject: 'Re: Cabin weekend in November', body: [], send: null,
    });
  });

  test('reply all adds the others less the user\'s own addresses; Reply-To answers when set', async () => {
    const {w, api} = await setup();
    setHeaders(w, SAM_LEE, {
      toRecipients: [{name: 'User', address: 'user@example.com'}, {name: 'June Park', address: 'june.park@example.org'}],
      ccRecipients: [{name: null, address: 'user@studio.example.com'}, {name: 'Ravi Menon', address: 'ravi.menon@example.org'}],
      replyTo: [{name: 'Sam (home)', address: 'sam.home@example.com'}],
    });
    const all = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply_all', message_id: SAM_LEE}})).body;
    expect({to: all.to, cc: all.cc, subject: all.subject}).toEqual({
      to: [{name: 'Sam (home)', address: 'sam.home@example.com'}, {name: 'June Park', address: 'june.park@example.org'}],
      cc: [{name: 'Ravi Menon', address: 'ravi.menon@example.org'}], subject: 'Re: Dinner Friday?',
    });
  });

  test('one draft per email and kind: starting it again returns it as it was left', async () => {
    const {api} = await setup();
    const reply = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}})).body;
    await api.send('PATCH', `/api/mail/drafts/${reply.id}`, {body: {body: body('Count me in.')}});
    const again = await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}});
    expect(again.body).toMatchObject({id: reply.id, body: body('Count me in.')});
    const forward = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'forward', message_id: THEO}})).body;
    const all = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply_all', message_id: THEO}})).body;
    expect(new Set([reply.id, forward.id, all.id]).size).toBe(3);
    expect(forward).toMatchObject({to: [], subject: 'Fwd: Re: Cabin weekend in November'});
    // New messages are any number.
    const first = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'new'}})).body;
    const second = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'new'}})).body;
    expect(first.id).not.toBe(second.id);
    // Only the reply has anything written.
    expect((await api.send('GET', '/api/mail/drafts')).body.count).toBe(1);
  });

  test('a new message starts from the account last sent from, or the one asked for', async () => {
    const {api} = await setup();
    expect((await api.send('POST', '/api/mail/drafts', {body: {kind: 'new'}})).body).toMatchObject({message_id: null, from: {account_id: WORK, address: 'user@work.example.org'}, to: [], subject: ''});
    expect((await api.send('POST', '/api/mail/drafts', {body: {kind: 'new', account_id: BUSINESS}})).body.from).toEqual({account_id: BUSINESS, address: 'user@studio.example.com'});
  });

  test.each([
    [{kind: 'reply'}, 400],
    [{kind: 'new', message_id: THEO}, 400],
    [{kind: 'reply', message_id: 9999}, 404],
  ])('%j is refused', async (input, status) => {
    const {api} = await setup();
    expect((await api.send('POST', '/api/mail/drafts', {body: input})).status).toBe(status);
  });
});

describe('From', () => {
  test('each account with its own address and the name it last sent with, then its aliases; a new message\'s account', async () => {
    const {api} = await setup();
    const from = (await api.send('GET', '/api/mail/from')).body;
    expect(from.default_account_id).toBe(WORK);
    expect(from.accounts.map((account: {account_id: number}) => account.account_id)).toEqual([1, 2, 3, 4, 5]);
    expect(from.accounts[1]).toEqual({account_id: PERSONAL, addresses: [{address: 'user@example.com', name: 'User', primary: true}]});
    // Business's "Send mail as" list in the seed: its own address, then an alias.
    expect(from.accounts[0].addresses).toEqual([{address: 'user@studio.example.com', name: 'User', primary: true}, {address: 'hello@studio.example.com', name: 'Studio', primary: false}]);
  });
});

describe('Saving', () => {
  test('only the fields sent change, the last write wins, and the answer is small', async () => {
    const {api} = await setup();
    const draft = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'new'}})).body;
    const saved = await api.send('PATCH', `/api/mail/drafts/${draft.id}`, {body: {subject: 'Lunch', to: [{name: 'Sam Ortiz', address: 'Sam.Ortiz@Example.org'}], body: body('Noon?')}});
    expect(saved.body).toEqual({id: draft.id, updated_at: SEED_NOW});
    await api.send('PATCH', `/api/mail/drafts/${draft.id}`, {body: {body: body('Noon? Or 1?')}});
    await api.send('PATCH', `/api/mail/drafts/${draft.id}`, {body: {bcc: [{name: null, address: 'june.park@example.org'}], from: {account_id: BUSINESS, address: 'user@studio.example.com'}}});
    expect((await api.send('GET', `/api/mail/drafts/${draft.id}`)).body).toMatchObject({
      subject: 'Lunch', to: [{name: 'Sam Ortiz', address: 'sam.ortiz@example.org'}], bcc: [{name: null, address: 'june.park@example.org'}],
      body: body('Noon? Or 1?'), from: {account_id: BUSINESS, address: 'user@studio.example.com'},
    });
  });

  test('a reply\'s quote is the full original until the user trims it, and null puts it back', async () => {
    const {api} = await setup();
    const reply = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}})).body;
    expect(reply.quote).toBeNull();
    await api.send('PATCH', `/api/mail/drafts/${reply.id}`, {body: {quote: body('Only this line')}});
    expect((await api.send('GET', `/api/mail/drafts/${reply.id}`)).body.quote).toEqual(body('Only this line'));
    await api.send('PATCH', `/api/mail/drafts/${reply.id}`, {body: {quote: null}});
    expect((await api.send('GET', `/api/mail/drafts/${reply.id}`)).body.quote).toBeNull();
  });

  test.each([
    [{from: {account_id: BUSINESS, address: 'user@example.com'}}, 'From is not one of that account\'s addresses.'],
    [{to: [{name: null, address: 'not an address'}]}, 'to.0.address: Not an email address.'],
    [{body: [{type: 'script', text: 'x'}]}, null],
    [{cc: [], extra: true}, null],
  ])('%j is refused', async (input, message) => {
    const {api} = await setup();
    const draft = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'new'}})).body;
    const refused = await api.send('PATCH', `/api/mail/drafts/${draft.id}`, {body: input});
    expect(refused.status).toBe(400);
    if (message) expect(refused.body.error.message).toBe(message);
  });
});

describe('Listing and discarding', () => {
  test('Drafts lists the last changed first, its email\'s row carries the mark, and Discard takes it away', async () => {
    const {w, api} = await setup();
    const reply = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}})).body;
    w.advance(60_000);
    const fresh = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'new'}})).body;
    await api.send('PATCH', `/api/mail/drafts/${fresh.id}`, {body: {subject: 'Lunch'}});
    w.advance(60_000);
    await api.send('PATCH', `/api/mail/drafts/${reply.id}`, {body: {body: body('Count me in, see you Friday.')}});
    const listed = (await api.send('GET', '/api/mail/drafts')).body;
    expect(listed).toMatchObject({count: 2, drafts: [
      {id: reply.id, kind: 'reply', message_id: THEO, account_id: PERSONAL, subject: 'Re: Cabin weekend in November', snippet: 'Count me in, see you Friday.', send_state: null},
      {id: fresh.id, kind: 'new', message_id: null},
    ]});
    expect((await api.send('GET', `/api/mail/messages/${THEO}`)).body.draft).toBe(true);
    expect((await api.send('GET', `/api/mail/messages/${THEO - 2}`)).body.draft).toBeUndefined();
    expect(liveEvents(w).some(event => event.type === 'mail' && event.drafts?.includes(reply.id) && event.messages.includes(THEO))).toBe(true);

    expect((await api.send('DELETE', `/api/mail/drafts/${reply.id}`)).status).toBe(204);
    expect((await api.send('GET', `/api/mail/drafts/${reply.id}`)).status).toBe(404);
    expect((await api.send('GET', '/api/mail/drafts')).body.count).toBe(1);
    expect((await api.send('GET', `/api/mail/messages/${THEO}`)).body.draft).toBeUndefined();
  });

  test('a reply\'s start and discard name its email on the live stream, and a save that writes it or empties it again; other saves the draft only', async () => {
    const {w, api} = await setup();
    const mailEvents = () => liveEvents(w).flatMap(event => (event.type === 'mail' ? [event] : []));
    const reply = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}})).body;
    expect(mailEvents().at(-1)).toMatchObject({messages: [THEO], drafts: [reply.id]});
    await api.send('PATCH', `/api/mail/drafts/${reply.id}`, {body: {body: body('Count me in.')}});
    expect(mailEvents().at(-1)).toMatchObject({messages: [THEO], drafts: [reply.id]});
    await api.send('PATCH', `/api/mail/drafts/${reply.id}`, {body: {body: body('Count me in, see you Friday.')}});
    expect(mailEvents().at(-1)).toMatchObject({messages: [], drafts: [reply.id]});
    await api.send('PATCH', `/api/mail/drafts/${reply.id}`, {body: {body: []}});
    expect(mailEvents().at(-1)).toMatchObject({messages: [THEO], drafts: [reply.id]});
    await api.send('PATCH', `/api/mail/drafts/${reply.id}`, {body: {body: []}});
    expect(mailEvents().at(-1)).toMatchObject({messages: [], drafts: [reply.id]});
    await api.send('DELETE', `/api/mail/drafts/${reply.id}`);
    expect(mailEvents().at(-1)).toMatchObject({messages: [THEO], drafts: [reply.id]});
  });

  test.each([
    ['a reply', {kind: 'reply', message_id: THEO}, {body: body('Count me in.')}],
    ['a reply to all', {kind: 'reply_all', message_id: THEO}, {subject: 'Re: Cabin weekend, dates'}],
    ['a forward', {kind: 'forward', message_id: THEO}, {to: [{name: null, address: 'june.park@example.org'}]}],
    ['a reply re-addressed', {kind: 'reply', message_id: THEO}, {to: [{name: null, address: 'june.park@example.org'}]}],
    ['a new message', {kind: 'new'}, {subject: 'Lunch'}],
  ])('%s left as the server filled it is in no Drafts list, count or row mark; the first change shows it, and undoing it hides it', async (_name, start, change) => {
    const {api} = await setup();
    const draft = (await api.send('POST', '/api/mail/drafts', {body: start})).body;
    const shown = async () => {
      const listed = (await api.send('GET', '/api/mail/drafts')).body;
      const marked = (await api.send('GET', `/api/mail/messages/${THEO}`)).body.draft === true;
      return {listed: listed.drafts.some((row: {id: number}) => row.id === draft.id), count: listed.count, marked};
    };
    const answers = start.kind !== 'new';
    expect(await shown()).toEqual({listed: false, count: 0, marked: false});
    await api.send('PATCH', `/api/mail/drafts/${draft.id}`, {body: change});
    expect(await shown()).toEqual({listed: true, count: 1, marked: answers});
    // Put back as it started.
    const undo = Object.fromEntries(Object.keys(change).map(key => [key, key === 'body' ? [] : draft[key]]));
    await api.send('PATCH', `/api/mail/drafts/${draft.id}`, {body: undo});
    expect(await shown()).toEqual({listed: false, count: 0, marked: false});
    // R again gets the same empty draft back.
    if (answers) expect((await api.send('POST', '/api/mail/drafts', {body: start})).body.id).toBe(draft.id);
  });

  test('a draft being sent counts though nothing was written in it', async () => {
    const {w, api} = await setup();
    const reply = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}})).body;
    w.store.db.update(t.drafts).set({sendState: 'failed', sendError: 'Refused.'}).where(eq(t.drafts.id, reply.id)).run();
    expect((await api.send('GET', '/api/mail/drafts')).body.count).toBe(1);
    expect((await api.send('GET', `/api/mail/messages/${THEO}`)).body.draft).toBe(true);
  });

  test('empty drafts untouched for a day are swept; written ones, ones being sent and ones touched since stay', async () => {
    const {w, api} = await setup();
    const start = async (input: object) => (await api.send('POST', '/api/mail/drafts', {body: input})).body.id as number;
    const untouched = await start({kind: 'reply', message_id: THEO});
    const fresh = await start({kind: 'new'});
    const written = await start({kind: 'forward', message_id: THEO});
    await api.send('PATCH', `/api/mail/drafts/${written}`, {body: {body: body('FYI')}});
    const failed = await start({kind: 'reply_all', message_id: THEO});
    w.store.db.update(t.drafts).set({sendState: 'failed', sendError: 'Refused.'}).where(eq(t.drafts.id, failed)).run();
    w.advance(DAY - 60_000);
    // Touched since: a save that leaves it empty.
    await api.send('PATCH', `/api/mail/drafts/${fresh}`, {body: {subject: ''}});
    expect(sweepEmptyDrafts(w.store)).toBe(0);
    w.advance(60_000);
    expect(sweepEmptyDrafts(w.store)).toBe(1);
    const ids = w.store.db.select({id: t.drafts.id}).from(t.drafts).all().map(row => row.id);
    expect(ids).not.toContain(untouched);
    expect(ids).toEqual(expect.arrayContaining([fresh, written, failed]));
    expect(liveEvents(w).at(-1)).toMatchObject({type: 'mail', messages: [THEO], drafts: [untouched]});
  });

  test('a draft outlives its email: the user\'s text stays, answering nothing', async () => {
    const {w, api} = await setup();
    const reply = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}})).body;
    await api.send('PATCH', `/api/mail/drafts/${reply.id}`, {body: {body: body('Still here.')}});
    const row = w.store.db.select().from(t.messages).where(eq(t.messages.id, THEO)).get()!;
    removeMessages(w.store, row.accountId, [row.providerId]);
    expect((await api.send('GET', `/api/mail/drafts/${reply.id}`)).body).toMatchObject({message_id: null, body: body('Still here.')});
  });
});

describe('Send holds the email for Undo', () => {
  test('held for six seconds and frozen; Undo returns the draft untouched', async () => {
    const {w, api} = await setup();
    const draft = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}})).body;
    await api.send('PATCH', `/api/mail/drafts/${draft.id}`, {body: {body: body('Count me in.')}});
    const held = await api.send('POST', `/api/mail/drafts/${draft.id}/send`);
    expect(held.body.send).toEqual({state: 'held', send_at: new Date(Date.parse(SEED_NOW) + SEND_HOLD_MS).toISOString(), scheduled: false, error: null});
    expect(w.store.db.select().from(t.jobs).where(eq(t.jobs.kind, 'send')).all()).toMatchObject([{draftId: draft.id, state: 'queued', runAt: held.body.send.send_at}]);
    // A late save can't change what goes out, nor can a second Send or a Discard.
    expect((await api.send('PATCH', `/api/mail/drafts/${draft.id}`, {body: {subject: 'Changed'}})).body.error.code).toBe('draft_held');
    expect((await api.send('POST', `/api/mail/drafts/${draft.id}/send`)).status).toBe(409);
    expect((await api.send('GET', '/api/mail/drafts')).body.drafts[0]).toMatchObject({send_state: 'held', scheduled: false});

    w.advance(5000);
    const undone = await api.send('POST', `/api/mail/drafts/${draft.id}/undo`);
    expect(undone.status).toBe(200);
    expect(undone.body).toMatchObject({id: draft.id, send: null, body: body('Count me in.'), subject: 'Re: Cabin weekend in November', to: draft.to});
    expect(w.store.db.select().from(t.jobs).where(eq(t.jobs.kind, 'send')).all()).toEqual([]);
    expect((await api.send('POST', `/api/mail/drafts/${draft.id}/undo`)).body.error.code).toBe('draft_not_held');
  });

  test('a draft with no one to send to is refused', async () => {
    const {api} = await setup();
    const draft = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'new'}})).body;
    const refused = await api.send('POST', `/api/mail/drafts/${draft.id}/send`);
    expect(refused).toMatchObject({status: 400, body: {error: {message: 'Add someone to send it to.'}}});
  });

  test('discarding a held draft takes its send with it', async () => {
    const {w, api} = await setup();
    const draft = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}})).body;
    await api.send('POST', `/api/mail/drafts/${draft.id}/send`);
    expect((await api.send('DELETE', `/api/mail/drafts/${draft.id}`)).status).toBe(204);
    expect(w.store.db.select().from(t.jobs).where(eq(t.jobs.kind, 'send')).all()).toEqual([]);
  });
});

describe('Send later holds it until its moment', () => {
  // The seed with a send worker on the dev provider, as `npm run try` sends: no network. `during`
  // runs while the provider has the email, before it answers.
  async function sending(during: () => Promise<void> = async () => {}) {
    const w = world({seed: true});
    const engine: SyncEngine = new SyncEngine({store: w.store, adapters: new Adapters({}, devProvider()), workers: [new SendWorker({
      store: w.store, send: async (sourceId, mail) => {
        await during();
        return engine.sendMail(sourceId, mail);
      }, findSent: (sourceId, query) => engine.findSent(sourceId, query),
      attachment: (sourceId, message, id) => engine.attachment(sourceId, message, id),
      emailSource: (sourceId, message) => engine.emailSource(sourceId, message),
    })]});
    const api = await signedIn(w, {engine});
    const run = async () => {
      for (let round = 0; round < 5; round += 1) {
        await engine.tick();
        await engine.settled();
        if (!w.store.db.select().from(t.jobs).where(and(eq(t.jobs.kind, 'send'), lte(t.jobs.runAt, w.store.now().toISOString()), eq(t.jobs.state, 'queued'))).all().length) break;
      }
    };
    const draft = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}})).body;
    await api.send('PATCH', `/api/mail/drafts/${draft.id}`, {body: {body: body('Count me in.')}});
    return {w, api, run, id: draft.id as number};
  }
  const tomorrow = new Date(Date.parse(SEED_NOW) + DAY).toISOString();

  test('held until tomorrow, listed with its moment, and sent through the provider once it comes', async () => {
    const {w, api, run, id} = await sending();
    const held = await api.send('POST', `/api/mail/drafts/${id}/send`, {body: {send_at: tomorrow}});
    expect(held.body.send).toEqual({state: 'held', send_at: tomorrow, scheduled: true, error: null});
    expect(w.store.db.select().from(t.jobs).where(eq(t.jobs.kind, 'send')).all()).toMatchObject([{draftId: id, state: 'queued', runAt: tomorrow}]);
    expect((await api.send('GET', '/api/mail/drafts')).body.drafts.find((row: {id: number}) => row.id === id)).toMatchObject({send_state: 'held', send_at: tomorrow, scheduled: true});

    // Past Send's own hold, nothing goes.
    w.advance(SEND_HOLD_MS);
    await run();
    expect((await api.send('GET', `/api/mail/drafts/${id}`)).body.send).toMatchObject({state: 'held'});

    w.advance(DAY);
    await run();
    expect((await api.send('GET', `/api/mail/drafts/${id}`)).status).toBe(404);
    const rows = (await api.send('GET', '/api/mail/sent')).body.days.flatMap((day: {rows: {subject: string}[]}) => day.rows);
    expect(rows[0]).toMatchObject({subject: 'Re: Cabin weekend in November', sent_only: true});
  });

  test('Undo before then returns it editable, with no send left', async () => {
    const {w, api, id} = await sending();
    await api.send('POST', `/api/mail/drafts/${id}/send`, {body: {send_at: tomorrow}});
    w.advance(DAY / 2);
    expect((await api.send('POST', `/api/mail/drafts/${id}/undo`)).body).toMatchObject({id, send: null, body: body('Count me in.')});
    expect(w.store.db.select().from(t.jobs).where(eq(t.jobs.kind, 'send')).all()).toEqual([]);
    expect(w.store.db.select({scheduled: t.drafts.scheduled}).from(t.drafts).where(eq(t.drafts.id, id)).get()).toEqual({scheduled: false});
    expect((await api.send('PATCH', `/api/mail/drafts/${id}`, {body: {subject: 'Changed'}})).status).toBe(200);
    expect((await api.send('GET', '/api/mail/drafts')).body.drafts.find((row: {id: number}) => row.id === id)).toMatchObject({send_state: null, send_at: null, scheduled: false});
  });

  test.each<[string, string]>([
    ['in the past', new Date(Date.parse(SEED_NOW) - 60_000).toISOString()],
    ['under a minute ahead', new Date(Date.parse(SEED_NOW) + 59_000).toISOString()],
  ])('a moment %s is refused, and the draft stays editable', async (_, at) => {
    const {w, api, id} = await sending();
    expect(await api.send('POST', `/api/mail/drafts/${id}/send`, {body: {send_at: at}})).toMatchObject({status: 400, body: {error: {message: 'Pick a time ahead.'}}});
    expect((await api.send('GET', `/api/mail/drafts/${id}`)).body.send).toBeNull();
    expect(w.store.db.select().from(t.jobs).where(eq(t.jobs.kind, 'send')).all()).toEqual([]);
  });

  test('a minute ahead is taken, and Send with no body still holds six seconds', async () => {
    const {api, id} = await sending();
    const soon = new Date(Date.parse(SEED_NOW) + 60_000).toISOString();
    expect((await api.send('POST', `/api/mail/drafts/${id}/send`, {body: {send_at: soon}})).body.send).toMatchObject({state: 'held', send_at: soon});
    await api.send('POST', `/api/mail/drafts/${id}/undo`);
    expect((await api.send('POST', `/api/mail/drafts/${id}/send`)).body.send).toMatchObject({send_at: new Date(Date.parse(SEED_NOW) + SEND_HOLD_MS).toISOString(), scheduled: false});
  });

  test('a scheduled send stays scheduled while it\'s sending; refused, it\'s a draft again, unmarked, and Try again is a plain Send', async () => {
    const seen: unknown[] = [];
    const {w, api, run, id} = await sending(async () => {
      seen.push((await api.send('GET', '/api/mail/drafts')).body.drafts.find((row: {id: number}) => row.id === id));
    });
    await api.send('PATCH', `/api/mail/drafts/${id}`, {body: {to: [{name: null, address: 'nobody@refused.example'}]}});
    await api.send('POST', `/api/mail/drafts/${id}/send`, {body: {send_at: tomorrow}});
    const listed = async () => (await api.send('GET', '/api/mail/drafts')).body.drafts.find((row: {id: number}) => row.id === id);

    w.advance(DAY);
    await run();
    // While the provider had it: still Scheduled's, with its moment.
    expect(seen).toMatchObject([{send_state: 'sending', send_at: tomorrow, scheduled: true}]);
    expect(await listed()).toMatchObject({send_state: 'failed', send_at: null, scheduled: false});
    expect(w.store.db.select({scheduled: t.drafts.scheduled}).from(t.drafts).where(eq(t.drafts.id, id)).get()).toEqual({scheduled: false});
    expect((await api.send('GET', `/api/mail/drafts/${id}`)).body.send).toMatchObject({state: 'failed', scheduled: false});
    expect((await api.send('POST', `/api/mail/drafts/${id}/send`)).body.send).toMatchObject({state: 'held', scheduled: false});
  });
});

describe('An email being sent is no longer a draft', () => {
  test('a plain Send: its email loses the Draft mark and its conversation the Draft line, saying a reply is sending; Undo brings both back', async () => {
    const {w, api} = await setup();
    const draft = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}})).body;
    await api.send('PATCH', `/api/mail/drafts/${draft.id}`, {body: {body: body('Count me in.')}});
    const shown = async () => {
      const conversation = (await api.send('GET', `/api/mail/conversations/${THEO}`)).body;
      return {marked: (await api.send('GET', `/api/mail/messages/${THEO}`)).body.draft === true, draft: conversation.draft, sending: conversation.sending};
    };
    expect(await shown()).toEqual({marked: true, draft: {id: draft.id, message_id: THEO}, sending: false});

    await api.send('POST', `/api/mail/drafts/${draft.id}/send`);
    expect(await shown()).toEqual({marked: false, draft: null, sending: true});
    // Still listed, for the page that sent it to learn how it ends.
    expect((await api.send('GET', '/api/mail/drafts')).body.drafts).toMatchObject([{id: draft.id, send_state: 'held', scheduled: false}]);
    w.store.db.update(t.drafts).set({sendState: 'sending'}).where(eq(t.drafts.id, draft.id)).run();
    expect(await shown()).toEqual({marked: false, draft: null, sending: true});
    w.store.db.update(t.drafts).set({sendState: 'held'}).where(eq(t.drafts.id, draft.id)).run();

    await api.send('POST', `/api/mail/drafts/${draft.id}/undo`);
    expect(await shown()).toEqual({marked: true, draft: {id: draft.id, message_id: THEO}, sending: false});
  });

  test('a send that failed is a draft again, and a scheduled one keeps its mark and Draft line', async () => {
    const {w, api} = await setup();
    const draft = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: THEO}})).body;
    await api.send('PATCH', `/api/mail/drafts/${draft.id}`, {body: {body: body('Count me in.')}});
    const shown = async () => {
      const conversation = (await api.send('GET', `/api/mail/conversations/${THEO}`)).body;
      return {marked: (await api.send('GET', `/api/mail/messages/${THEO}`)).body.draft === true, draft: conversation.draft?.id ?? null, sending: conversation.sending};
    };
    await api.send('POST', `/api/mail/drafts/${draft.id}/send`, {body: {send_at: new Date(Date.parse(SEED_NOW) + DAY).toISOString()}});
    expect(await shown()).toEqual({marked: true, draft: draft.id, sending: false});
    w.store.db.update(t.drafts).set({sendState: 'failed', sendError: 'Refused.', scheduled: false}).where(eq(t.drafts.id, draft.id)).run();
    expect(await shown()).toEqual({marked: true, draft: draft.id, sending: false});
  });
});

describe('The migration that marks Send later\'s holds', () => {
  test('a hold already there further ahead than Send\'s own six seconds is marked scheduled; a six-second one and a failed one aren\'t', () => {
    const {sqlite} = openDatabase(':memory:');
    try {
      // The database as it stood before: no mark.
      sqlite.pragma('foreign_keys = OFF');
      sqlite.exec('ALTER TABLE drafts DROP COLUMN scheduled');
      // The migration judges by SQLite's own clock as it runs, so the holds are set by it too.
      const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();
      const insert = sqlite.prepare(`INSERT INTO drafts (kind, account_id, from_address, to_recipients, cc_recipients, bcc_recipients, subject, body, created_at, updated_at, send_state, send_at)
        VALUES ('new', 1, 'user@example.com', '[]', '[]', '[]', ?, '[]', ?, ?, ?, ?)`);
      insert.run('Tomorrow', SEED_NOW, SEED_NOW, 'held', ahead(DAY));
      insert.run('Six seconds', SEED_NOW, SEED_NOW, 'held', ahead(SEND_HOLD_MS));
      insert.run('Failed', SEED_NOW, SEED_NOW, 'failed', null);
      insert.run('Never sent', SEED_NOW, SEED_NOW, null, null);
      const migration = fs.readFileSync(new URL('../drizzle/0081_draft_scheduled.sql', import.meta.url), 'utf8');
      for (const statement of migration.split('--> statement-breakpoint')) sqlite.exec(statement);
      expect(sqlite.prepare('SELECT subject, scheduled FROM drafts ORDER BY id').all()).toEqual([
        {subject: 'Tomorrow', scheduled: 1}, {subject: 'Six seconds', scheduled: 0}, {subject: 'Failed', scheduled: 0}, {subject: 'Never sent', scheduled: 0},
      ]);
    } finally {
      sqlite.close();
    }
  });
});
