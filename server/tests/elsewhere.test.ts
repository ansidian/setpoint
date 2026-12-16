// The composer's warning that a recipient is known only from another account's mail. The rule as a
// table first, then the endpoint against an ephemeral database with two accounts.
import {eq} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import * as t from '../src/db/schema.ts';
import {elsewhere} from '../src/domain/elsewhere.ts';
import type {Elsewhere, Mail} from '../src/domain/elsewhere.ts';
import {upsertMessages} from '../src/sync/mailMirror.ts';
import type {FetchedMessage} from '../src/sync/mailMirror.ts';
import {signedIn, world} from './helpers.ts';

const WORK = 1;
const PERSONAL = 2;
const SCHOOL = 3;
// Each account's addresses, the account's own first, then its aliases.
const accounts = new Map([
  [WORK, ['me@work.example', 'team@work.example']],
  [PERSONAL, ['me@home.example']],
  [SCHOOL, ['me@school.example']],
]);

let day = 0;
const at = () => `2026-11-${String(++day % 28 + 1).padStart(2, '0')}T12:00:00Z`;
/** Mail the user sent from `account` (from its own address unless another is named) to `to`. */
const sent = (account: number, to: string[], from = accounts.get(account)![0]!, when = at()): Mail =>
  ({account, sent: true, people: false, trashed: false, from, to, at: when});
/** Mail `sender` sent to `account`, triaged as People unless `people` is false. */
const heard = (account: number, sender: string, {people = true, trashed = false} = {}): Mail =>
  ({account, sent: false, people, trashed, from: sender, to: [accounts.get(account)![0]!], at: at()});

describe('elsewhere', () => {
  test.each<[string, {from: number; recipients: string[]; mail: Mail[]}, Elsewhere[]]>([
    ['someone written to only from another account is warned of', {
      from: WORK, recipients: ['maya@x.org'], mail: [sent(PERSONAL, ['maya@x.org'])],
    }, [{address: 'maya@x.org', accounts: [{account_id: PERSONAL, address: 'me@home.example'}]}]],
    ['someone who wrote only to another account, as People, is warned of', {
      from: WORK, recipients: ['maya@x.org'], mail: [heard(PERSONAL, 'maya@x.org')],
    }, [{address: 'maya@x.org', accounts: [{account_id: PERSONAL, address: 'me@home.example'}]}]],
    ['someone in both circles is not', {
      from: WORK, recipients: ['maya@x.org'], mail: [sent(PERSONAL, ['maya@x.org']), heard(WORK, 'maya@x.org')],
    }, []],
    ['someone in no circle (a first email) is not', {
      from: WORK, recipients: ['new@x.org'], mail: [sent(PERSONAL, ['maya@x.org'])],
    }, []],
    ['Cc of sent mail counts as written to', {
      from: PERSONAL, recipients: ['leo@x.org'], mail: [sent(WORK, ['boss@x.org', 'leo@x.org'])],
    }, [{address: 'leo@x.org', accounts: [{account_id: WORK, address: 'me@work.example'}]}]],
    ['people in different accounts each name theirs', {
      from: WORK, recipients: ['maya@x.org', 'sam@x.org', 'kofi@x.org'], mail: [sent(PERSONAL, ['maya@x.org']), heard(SCHOOL, 'sam@x.org'), sent(WORK, ['kofi@x.org'])],
    }, [
      {address: 'maya@x.org', accounts: [{account_id: PERSONAL, address: 'me@home.example'}]},
      {address: 'sam@x.org', accounts: [{account_id: SCHOOL, address: 'me@school.example'}]},
    ]],
    ['someone in two other accounts names both, in the accounts\' order', {
      from: WORK, recipients: ['ana@x.org'], mail: [heard(SCHOOL, 'ana@x.org'), sent(PERSONAL, ['ana@x.org'])],
    }, [{address: 'ana@x.org', accounts: [{account_id: PERSONAL, address: 'me@home.example'}, {account_id: SCHOOL, address: 'me@school.example'}]}]],
    ['the user\'s own addresses are never warned of, nor make a circle', {
      from: PERSONAL, recipients: ['me@work.example', 'team@work.example'], mail: [sent(WORK, ['me@work.example', 'me@home.example']), heard(WORK, 'team@work.example')],
    }, []],
    ['trashed mail doesn\'t count', {
      from: WORK, recipients: ['maya@x.org'], mail: [heard(PERSONAL, 'maya@x.org', {trashed: true})],
    }, []],
    ['a sender triaged as anything but People doesn\'t join a circle', {
      from: WORK, recipients: ['news@shop.example'], mail: [heard(PERSONAL, 'news@shop.example', {people: false})],
    }, []],
    ['addresses compare whatever their case, and answer in lower case', {
      from: WORK, recipients: ['Maya@X.org'], mail: [sent(PERSONAL, ['MAYA@x.ORG'])],
    }, [{address: 'maya@x.org', accounts: [{account_id: PERSONAL, address: 'me@home.example'}]}]],
    ['an alias counts as its account', {
      from: WORK, recipients: ['maya@x.org'], mail: [sent(WORK, ['maya@x.org'], 'team@work.example')],
    }, []],
    ['a recipient twice is answered once', {
      from: WORK, recipients: ['maya@x.org', 'maya@x.org'], mail: [sent(PERSONAL, ['maya@x.org'])],
    }, [{address: 'maya@x.org', accounts: [{account_id: PERSONAL, address: 'me@home.example'}]}]],
    ['the account\'s address is the one last sent to them from', {
      from: PERSONAL, recipients: ['maya@x.org'],
      mail: [sent(WORK, ['maya@x.org'], 'team@work.example', '2026-10-01T00:00:00Z'), sent(WORK, ['maya@x.org'], 'me@work.example', '2026-09-01T00:00:00Z')],
    }, [{address: 'maya@x.org', accounts: [{account_id: WORK, address: 'team@work.example'}]}]],
    ['known only by their mail in, the account\'s first address', {
      from: PERSONAL, recipients: ['maya@x.org'], mail: [heard(WORK, 'maya@x.org')],
    }, [{address: 'maya@x.org', accounts: [{account_id: WORK, address: 'me@work.example'}]}]],
    ['an address the account no longer sends as gives way to its first', {
      from: PERSONAL, recipients: ['maya@x.org'], mail: [sent(WORK, ['maya@x.org'], 'old@work.example')],
    }, [{address: 'maya@x.org', accounts: [{account_id: WORK, address: 'me@work.example'}]}]],
  ])('%s', (_name, {from, recipients, mail}, expected) => {
    expect(elsewhere({from, recipients, mail, accounts})).toEqual(expected);
  });
});

describe('POST /api/mail/people/elsewhere', () => {
  async function twoAccounts() {
    const w = world();
    const createdAt = w.store.now().toISOString();
    const work = w.store.db.insert(t.accounts).values({provider: 'gmail', label: 'Work', address: 'me@work.example', colour: 'comf', icon: 'work', position: 0, createdAt}).returning().get().id;
    const personal = w.store.db.insert(t.accounts).values({provider: 'gmail', label: 'Personal', address: 'me@home.example', colour: 'cool', icon: 'person', position: 1, createdAt}).returning().get().id;
    w.store.db.insert(t.sendAs).values({accountId: work, address: 'team@work.example', name: 'Team', primary: false, position: 1}).run();
    let next = 0;
    const add = (account: number, message: Partial<FetchedMessage>, columns: Partial<typeof t.messages.$inferInsert> = {}) => {
      next += 1;
      const id = upsertMessages(w.store, account, [{
        providerId: `m${next}`, threadId: `t${next}`, rfc822Id: null, fromName: '', fromAddress: 'someone@x.org', subject: 'Hi', snippet: '', bodyText: 'Hi.', bodyHtml: null,
        receivedAt: `2026-11-${String(next).padStart(2, '0')}T12:00:00.000Z`, senderAuth: null, attachments: [], unread: false, trashed: false, archived: false, ...message,
      }]).inserted[0]!;
      if (Object.keys(columns).length) w.store.db.update(t.messages).set(columns).where(eq(t.messages.id, id)).run();
    };
    const to = (...addresses: string[]) => ({to: addresses.map(address => ({name: null, address})), cc: [], replyTo: [], references: [], inReplyTo: null});
    const api = await signedIn(w);
    const ask = async (account: number, addresses: string[]) => {
      const answer = await api.send('POST', '/api/mail/people/elsewhere', {body: {account_id: account, addresses}});
      expect(answer.status).toBe(200);
      return answer.body.people;
    };
    return {w, api, work, personal, add, to, ask};
  }

  test('names who only the other account knows, with the address From would take there', async () => {
    const {work, personal, add, to, ask} = await twoAccounts();
    add(personal, {sent: true, received: false, fromAddress: 'me@home.example', recipients: to('maya@x.org')});
    add(work, {sent: true, received: false, fromAddress: 'team@work.example', recipients: to('leo@x.org')});
    add(work, {fromAddress: 'boss@x.org', recipients: to('me@work.example')}, {kind: 'people'});
    add(personal, {fromAddress: 'boss@x.org', recipients: to('me@home.example')}, {kind: 'people'});
    expect(await ask(work, ['Maya@x.org', 'boss@x.org', 'new@x.org', 'me@home.example'])).toEqual([
      {address: 'maya@x.org', accounts: [{account_id: personal, address: 'me@home.example'}]},
    ]);
    expect(await ask(personal, ['leo@x.org', 'maya@x.org'])).toEqual([
      {address: 'leo@x.org', accounts: [{account_id: work, address: 'team@work.example'}]},
    ]);
  });

  test('trashed mail and senders not triaged as People join no circle', async () => {
    const {work, personal, add, to, ask} = await twoAccounts();
    add(personal, {sent: true, received: false, fromAddress: 'me@home.example', recipients: to('gone@x.org')}, {trashedAt: '2026-11-20T00:00:00.000Z'});
    add(personal, {fromAddress: 'deals@shop.example', recipients: to('me@home.example')}, {kind: 'updates'});
    add(personal, {fromAddress: 'ana@x.org', recipients: to('me@home.example')}, {kind: 'people'});
    expect(await ask(work, ['gone@x.org', 'deals@shop.example', 'ana@x.org'])).toEqual([
      {address: 'ana@x.org', accounts: [{account_id: personal, address: 'me@home.example'}]},
    ]);
  });

  test('refuses an account that isn\'t one, and a recipient that isn\'t an address', async () => {
    const {api, work} = await twoAccounts();
    expect((await api.send('POST', '/api/mail/people/elsewhere', {body: {account_id: 99, addresses: ['a@x.org']}})).status).toBe(400);
    expect((await api.send('POST', '/api/mail/people/elsewhere', {body: {account_id: work, addresses: ['nobody']}})).status).toBe(400);
  });
});
