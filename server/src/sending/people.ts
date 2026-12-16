// Recipient suggestions (src/domain/people.ts ranks them): everyone named in To or Cc of mail the
// user sent, and the senders of received mail triaged as People, so automated mail stays out. A
// year of mail is a few thousand rows, read whole for each lookup.
//
// The composer's line under From asks which recipients only another account knows
// (src/domain/elsewhere.ts), from the same mail split by account.
//
// Mail search's `from:` and `to:` take one list each, ranked the same way: everyone who sent the user
// mail, automated senders too, and everyone the user sent to.
import type {ElsewhereInput, ElsewhereOut, PeopleOut} from '@setpoint/shared';
import {and, eq, isNull, or} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import {elsewhere} from '../domain/elsewhere.ts';
import {rankPeople} from '../domain/people.ts';
import {invalid} from '../errors.ts';
import type {Seen} from '../domain/people.ts';
import type {Store} from '../store.ts';
import {sendAddresses} from './drafts.ts';

export function suggestPeople(store: Store, query: string, limit: number, mode: 'compose' | 'from' | 'to' = 'compose'): PeopleOut {
  const own = [...sendAddresses(store).values()].flat().map(address => address.address);
  const now = store.now().toISOString();
  if (mode === 'from') {
    const senders: Seen[] = store.db.select({address: t.messages.fromAddress, name: t.messages.fromName, at: t.messages.receivedAt}).from(t.messages)
      .where(and(eq(t.messages.received, true), isNull(t.messages.trashedAt))).orderBy(t.messages.id).all();
    return {people: rankPeople({written: senders, heard: [], own, query, now, limit})};
  }
  const sent = store.db.select({to: t.messages.toRecipients, cc: t.messages.ccRecipients, at: t.messages.receivedAt}).from(t.messages)
    .where(and(eq(t.messages.sent, true), isNull(t.messages.trashedAt))).all();
  const written: Seen[] = sent.flatMap(row => [...(row.to ?? []), ...(row.cc ?? [])].map(recipient => ({address: recipient.address, name: recipient.name, at: row.at})));
  if (mode === 'to') return {people: rankPeople({written, heard: [], own, query, now, limit})};
  const heard: Seen[] = store.db.select({address: t.messages.fromAddress, name: t.messages.fromName, at: t.messages.receivedAt}).from(t.messages)
    .where(and(eq(t.messages.received, true), eq(t.messages.kind, 'people'), isNull(t.messages.trashedAt))).orderBy(t.messages.id).all();
  return {people: rankPeople({written, heard, own, query, now, limit})};
}

/** Who of these recipients only another account than `account_id`'s knows, and which. */
export function findElsewhere(store: Store, {account_id: from, addresses}: ElsewhereInput): ElsewhereOut {
  const accounts = new Map([...sendAddresses(store)].map(([id, list]) => [id, list.map(address => address.address)]));
  if (!accounts.has(from)) throw invalid('No such account.');
  if (!addresses.length) return {people: []};
  const mail = store.db.select({
    account: t.messages.accountId, sent: t.messages.sent, kind: t.messages.kind, received: t.messages.received, trashedAt: t.messages.trashedAt,
    from: t.messages.fromAddress, to: t.messages.toRecipients, cc: t.messages.ccRecipients, at: t.messages.receivedAt,
  }).from(t.messages).where(or(eq(t.messages.sent, true), and(eq(t.messages.received, true), eq(t.messages.kind, 'people')))).all()
    .map(row => ({
      account: row.account, sent: row.sent, people: row.received && row.kind === 'people', trashed: row.trashedAt !== null, from: row.from,
      to: [...(row.to ?? []), ...(row.cc ?? [])].map(recipient => recipient.address), at: row.at,
    }));
  return {people: elsewhere({from, recipients: addresses, mail, accounts})};
}
