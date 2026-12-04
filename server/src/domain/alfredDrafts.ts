// The rules for Alfred's drafts: who a name in the user's message resolves to, which email a reply
// answers and which account a new email goes from, and where a draft he wrote stands now.
//
// A new email goes only to an address found in the user's mail (someone they wrote to, or who wrote to
// them) or typed in their own message, never a guessed one. A name matches a person when each of its
// words is a whole word of their name ("Sam" finds Sam Ortiz, not Samantha), or it is their
// address's part before the @. Two people match, or one person at two addresses: he asks which.
import type {AnswerDraftState, Recipient} from '@setpoint/shared';
import type {Block} from '@setpoint/shared/richText';

/** One time a person was seen in the user's mail. */
export interface SeenPerson {
  address: string;
  name: string | null;
  at: string;
}

export type Resolved =
  | {found: 'one'; person: Recipient}
  | {found: 'several'; people: Recipient[]}
  | {found: 'none'};

const ADDRESS = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const words = (text: string) => text.toLowerCase().split(/[\s.,'"()<>_-]+/).filter(Boolean);

/** Each address once, its latest name, the most recently seen first. The user's own left out. */
function people(seen: SeenPerson[], own: string[]): Recipient[] {
  const skip = new Set(own.map(address => address.toLowerCase()));
  const byAddress = new Map<string, {person: Recipient; last: string; namedAt: string}>();
  for (const one of seen) {
    const address = one.address.trim().toLowerCase();
    if (!address || skip.has(address)) continue;
    const kept = byAddress.get(address) ?? {person: {name: null, address}, last: one.at, namedAt: ''};
    if (one.at > kept.last) kept.last = one.at;
    if (one.name?.trim() && one.at >= kept.namedAt) {
      kept.person = {name: one.name.trim(), address};
      kept.namedAt = one.at;
    }
    byAddress.set(address, kept);
  }
  return [...byAddress.values()].sort((a, b) => b.last.localeCompare(a.last)).map(one => one.person);
}

/**
 * Who the user means by `named` (a name, or an address): someone in their mail, or an address they
 * typed in one of their own messages (`typed`).
 */
export function resolvePerson(named: string, seen: SeenPerson[], own: string[], typed: string[] = []): Resolved {
  const asked = named.trim().replace(/^<|>$/g, '');
  const known = people(seen, own);
  if (ADDRESS.test(asked)) {
    const address = asked.toLowerCase();
    if (own.some(one => one.toLowerCase() === address)) return {found: 'none'};
    const person = known.find(one => one.address === address);
    if (person) return {found: 'one', person};
    return typed.some(text => text.toLowerCase().includes(address)) ? {found: 'one', person: {name: null, address}} : {found: 'none'};
  }
  const query = words(asked);
  if (!query.length) return {found: 'none'};
  const matching = known.filter(person => {
    const name = words(person.name ?? '');
    const local = person.address.split('@')[0]!;
    return query.every(word => name.includes(word)) || query.join('.') === local || query.join('') === local;
  });
  if (!matching.length) return {found: 'none'};
  return matching.length === 1 ? {found: 'one', person: matching[0]!} : {found: 'several', people: matching};
}

/** An email of a thread, as the reply rule reads it. */
export interface ThreadEmail {
  id: number;
  sent: boolean;
  receivedAt: string;
}

/**
 * The email a reply answers: the newest in the thread the user didn't send (so it goes from the
 * account that got it), or with only their own, the newest of those. Null for an empty thread.
 */
export function replyTarget(thread: ThreadEmail[]): number | null {
  const newest = (list: ThreadEmail[]) => [...list].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || b.id - a.id)[0]?.id ?? null;
  return newest(thread.filter(email => !email.sent)) ?? newest(thread);
}

/**
 * The account a new email goes from: the one the user last wrote to that person from, among the
 * accounts connected now; else `fallback` (the account a new message starts from).
 */
export function newEmailAccount(wroteFrom: {accountId: number; at: string}[], accounts: number[], fallback: number | null): number | null {
  const latest = wroteFrom.filter(one => accounts.includes(one.accountId)).sort((a, b) => b.at.localeCompare(a.at))[0];
  return latest?.accountId ?? fallback;
}

/** A draft as the card's state reads it: its fields now, and its send. */
export interface DraftNow {
  to: Recipient[];
  cc: Recipient[];
  subject: string;
  body: Block[];
  // How many files are attached: Alfred writes none, so any is the user's.
  files: number;
  sendState: 'held' | 'sending' | 'failed' | null;
}

/** A draft as Alfred wrote it. Its Cc is kept since redos came in; an older record has none to compare. */
export interface WrittenDraft {
  to: Recipient[];
  cc?: Recipient[];
  subject: string;
  body: Block[];
}

/** A value as JSON with its keys in order and nothing undefined, so two saves of the same words compare equal. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value).filter(([, one]) => one !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, one]) => `${JSON.stringify(key)}:${canonical(one)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const sameRecipients = (a: Recipient[], b: Recipient[]) => a.length === b.length && a.every((one, at) => one.address.toLowerCase() === b[at]!.address.toLowerCase());

/** Whether the user changed the draft since Alfred wrote it: its To or Cc, subject or words, or attached a file. */
export function editedSince(written: WrittenDraft, now: Pick<DraftNow, 'to' | 'cc' | 'subject' | 'body' | 'files'>): boolean {
  return !sameRecipients(written.to, now.to) || (written.cc !== undefined && !sameRecipients(written.cc, now.cc)) || now.files > 0
    || written.subject !== now.subject || canonical(written.body) !== canonical(now.body);
}

/** Where a draft Alfred wrote stands: gone (sent or deleted), on its way out, or waiting, his or edited. */
export function draftState(stored: {written: WrittenDraft; sent?: boolean}, now: DraftNow | null): AnswerDraftState {
  if (!now) return stored.sent ? 'sent' : 'deleted';
  if (now.sendState) return now.sendState;
  return editedSince(stored.written, now) ? 'edited' : 'ready';
}
