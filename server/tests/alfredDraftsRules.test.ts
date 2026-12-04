// The rules for Alfred's drafts (domain/alfredDrafts.ts), as tables: who a name resolves to, the email
// a reply answers, the account a new email goes from, and where a draft he wrote stands now.
import type {Recipient} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {draftState, editedSince, newEmailAccount, replyTarget, resolvePerson} from '../src/domain/alfredDrafts.ts';
import type {DraftNow, SeenPerson} from '../src/domain/alfredDrafts.ts';

const SEEN: SeenPerson[] = [
  {address: 'sam.ortiz@example.org', name: 'Sam Ortiz', at: '2026-09-20T10:00:00.000Z'},
  {address: 'sam.lee@example.com', name: 'Sam Lee', at: '2026-10-01T10:00:00.000Z'},
  {address: 'samantha.ng@example.com', name: 'Samantha Ng', at: '2026-10-02T10:00:00.000Z'},
  {address: 'theo.walsh@example.org', name: 'Theo Walsh', at: '2026-10-03T10:00:00.000Z'},
  {address: 'theo@walsh.example', name: 'Theo Walsh', at: '2026-08-03T10:00:00.000Z'},
  {address: 'june.park@work.example.org', name: null, at: '2026-09-03T10:00:00.000Z'},
  {address: 'june.park@work.example.org', name: 'June Park', at: '2026-09-04T10:00:00.000Z'},
  {address: 'user@example.com', name: 'The User', at: '2026-10-04T10:00:00.000Z'},
];
const OWN = ['user@example.com'];
const person = (name: string | null, address: string): Recipient => ({name, address});

describe('who a name in the user\'s message resolves to', () => {
  test.each([
    ['a whole word of one name', 'Theo Walsh', {found: 'several', people: [person('Theo Walsh', 'theo.walsh@example.org'), person('Theo Walsh', 'theo@walsh.example')]}],
    ['a first name two people share: both, newest first', 'Sam', {found: 'several', people: [person('Sam Lee', 'sam.lee@example.com'), person('Sam Ortiz', 'sam.ortiz@example.org')]}],
    ['a whole name: the one', 'Sam Ortiz', {found: 'one', person: person('Sam Ortiz', 'sam.ortiz@example.org')}],
    ['any case', 'sam lee', {found: 'one', person: person('Sam Lee', 'sam.lee@example.com')}],
    ['whole words only: Samantha isn\'t Sam', 'Samantha', {found: 'one', person: person('Samantha Ng', 'samantha.ng@example.com')}],
    ['part of a word matches no one', 'Sama', {found: 'none'}],
    ['the latest name an address was seen with', 'June', {found: 'one', person: person('June Park', 'june.park@work.example.org')}],
    ['an address\'s part before the @', 'june.park', {found: 'one', person: person('June Park', 'june.park@work.example.org')}],
    ['an address in the mail', 'Sam.Ortiz@example.org', {found: 'one', person: person('Sam Ortiz', 'sam.ortiz@example.org')}],
    ['an address in angle brackets', '<sam.lee@example.com>', {found: 'one', person: person('Sam Lee', 'sam.lee@example.com')}],
    ['an address in no email: none, never a guess', 'zelda@example.com', {found: 'none'}],
    ['no one by that name', 'Zelda', {found: 'none'}],
    ['the user\'s own name is left out', 'The User', {found: 'none'}],
    ['the user\'s own address is left out', 'user@example.com', {found: 'none'}],
    ['nothing named', '  ', {found: 'none'}],
  ])('%s', (_, named, resolved) => {
    expect(resolvePerson(named, SEEN, OWN)).toEqual(resolved);
  });

  test.each([
    ['an address the user typed in their own message', 'zelda@example.com', ['email zelda@example.com that I\'m late'], {found: 'one', person: person(null, 'zelda@example.com')}],
    ['typed in another case', 'Zelda@Example.com', ['email zelda@example.com that I\'m late'], {found: 'one', person: person(null, 'zelda@example.com')}],
    ['one they didn\'t type', 'zelda@example.com', ['email Zelda that I\'m late'], {found: 'none'}],
    ['their own, even typed', 'user@example.com', ['email user@example.com a note'], {found: 'none'}],
  ])('%s', (_, named, typed, resolved) => {
    expect(resolvePerson(named, SEEN, OWN, typed)).toEqual(resolved);
  });
});

describe('the email a reply answers', () => {
  const email = (id: number, sent: boolean, receivedAt: string) => ({id, sent, receivedAt});
  test.each([
    ['the newest the user didn\'t send', [email(1, false, '2026-10-01T10:00:00Z'), email(2, true, '2026-10-02T10:00:00Z'), email(3, false, '2026-10-03T10:00:00Z')], 3],
    ['not the user\'s own reply after it', [email(1, false, '2026-10-01T10:00:00Z'), email(2, true, '2026-10-02T10:00:00Z')], 1],
    ['the thread given in any order', [email(3, false, '2026-10-03T10:00:00Z'), email(1, false, '2026-10-01T10:00:00Z')], 3],
    ['the same moment: the later id', [email(4, false, '2026-10-03T10:00:00Z'), email(5, false, '2026-10-03T10:00:00Z')], 5],
    ['only the user\'s own: the newest of those', [email(6, true, '2026-10-01T10:00:00Z'), email(7, true, '2026-10-04T10:00:00Z')], 7],
    ['an empty thread: none', [], null],
  ])('%s', (_, thread, target) => {
    expect(replyTarget(thread)).toBe(target);
  });
});

describe('the account a new email goes from', () => {
  test.each([
    ['the one the user last wrote to that person from', [{accountId: 3, at: '2026-09-01T00:00:00Z'}, {accountId: 2, at: '2026-10-01T00:00:00Z'}], [1, 2, 3], 1, 2],
    ['given in any order', [{accountId: 2, at: '2026-10-01T00:00:00Z'}, {accountId: 3, at: '2026-09-01T00:00:00Z'}], [1, 2, 3], 1, 2],
    ['that account gone: the next latest', [{accountId: 3, at: '2026-09-01T00:00:00Z'}, {accountId: 9, at: '2026-10-01T00:00:00Z'}], [1, 2, 3], 1, 3],
    ['never written to: a new message\'s account', [], [1, 2, 3], 1, 1],
    ['no accounts at all: none', [], [], null, null],
  ])('%s', (_, wrote, accounts, fallback, chosen) => {
    expect(newEmailAccount(wrote, accounts, fallback)).toBe(chosen);
  });
});

const paragraph = (text: string) => [{type: 'paragraph' as const, runs: [{text, marks: [], href: null}]}];
const WRITTEN = {to: [person('Theo Walsh', 'theo.walsh@example.org')], cc: [], subject: 'Re: Cabin weekend', body: paragraph('Is there parking?')};
// The draft as Drafts has it now: Alfred's drafts are written with no files.
const NOW = {...WRITTEN, files: 0};

describe('whether the user changed a draft since Alfred wrote it', () => {
  test.each([
    ['as he wrote it', {}, false],
    ['the address in another case', {to: [person('Theo', 'Theo.Walsh@example.org')]}, false],
    ['the same words saved with their keys in another order', {body: [{runs: [{href: null, marks: [], text: 'Is there parking?'}], type: 'paragraph' as const}]}, false],
    ['a word typed', {body: paragraph('Is there parking? Thanks')}, true],
    ['the subject changed', {subject: 'Parking'}, true],
    ['someone added', {to: [...WRITTEN.to, person('June Park', 'june.park@work.example.org')]}, true],
    ['the one it goes to changed', {to: [person('Theo Walsh', 'theo@walsh.example')]}, true],
    ['someone added in Cc', {cc: [person('June Park', 'june.park@work.example.org')]}, true],
    ['a file attached', {files: 1}, true],
  ])('%s', (_, change, edited) => {
    expect(editedSince(WRITTEN, {...NOW, ...change})).toBe(edited);
  });

  test('a draft written before its Cc was kept: its Cc is not compared, a file still is', () => {
    const {cc: _cc, ...older} = WRITTEN;
    expect(editedSince(older, {...NOW, cc: [person('June Park', 'june.park@work.example.org')]})).toBe(false);
    expect(editedSince(older, {...NOW, files: 1})).toBe(true);
  });
});

describe('where a draft Alfred wrote stands', () => {
  const now = (change: Partial<DraftNow> = {}): DraftNow => ({...NOW, sendState: null, ...change});
  test.each([
    ['waiting as he wrote it', {written: WRITTEN}, now(), 'ready'],
    ['edited by the user', {written: WRITTEN}, now({body: paragraph('Mine now.')}), 'edited'],
    ['given a Cc by the user', {written: WRITTEN}, now({cc: [person('June Park', 'june.park@work.example.org')]}), 'edited'],
    ['a file attached by the user', {written: WRITTEN}, now({files: 1}), 'edited'],
    ['held by Send or Send later', {written: WRITTEN}, now({sendState: 'held'}), 'held'],
    ['sending, edited or not', {written: WRITTEN}, now({sendState: 'sending', subject: 'Parking'}), 'sending'],
    ['failed to send', {written: WRITTEN}, now({sendState: 'failed'}), 'failed'],
    ['gone, marked sent', {written: WRITTEN, sent: true}, null, 'sent'],
    ['gone, not sent: deleted', {written: WRITTEN}, null, 'deleted'],
  ] as const)('%s', (_, stored, draft, state) => {
    expect(draftState(stored, draft)).toBe(state);
  });
});
