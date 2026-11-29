// After-sorting rules as pure tables: which apply to an email once it has landed, and how their
// actions combine with each other and with a written rule's.
import {describe, expect, test} from 'vitest';
import {afterRulesFor, combineActions} from '../src/domain/afterSorting.ts';
import type {AfterRule, Landed} from '../src/domain/afterSorting.ts';

const SAVED = '2026-10-07T12:00:00.000Z';
const rule = (id: number, lane: AfterRule['lane'], kind: AfterRule['kind'] = null, changes: Partial<AfterRule> = {}): AfterRule =>
  ({id, lane, kind, markRead: true, trash: 'never', since: SAVED, ...changes});
const landed = (changes: Partial<Landed> = {}): Landed =>
  ({lane: 'noise', kind: null, receivedAt: '2026-10-07T13:00:00.000Z', protected: false, backfill: false, ...changes});

const RULES = [rule(1, 'noise'), rule(2, 'fyi'), rule(3, 'fyi', 'updates'), rule(4, 'fyi', 'career')];

describe('which after-sorting rules apply', () => {
  test.each([
    ['Noise', landed(), [1]],
    ['FYI · Updates: any kind and its own kind', landed({lane: 'fyi', kind: 'updates'}), [2, 3]],
    ['FYI · Money: only any kind', landed({lane: 'fyi', kind: 'money'}), [2]],
    ['FYI with no kind: only any kind', landed({lane: 'fyi', kind: null}), [2]],
    ['Attention: none, ever', landed({lane: 'attention'}), []],
    ['protected mail: none', landed({lane: 'fyi', kind: 'updates', protected: true}), []],
    ['backfilled history: none', landed({backfill: true}), []],
    ['mail that arrived before the rule was saved: none', landed({receivedAt: '2026-10-07T11:59:59.000Z'}), []],
    ['mail that arrived as it was saved', landed({receivedAt: SAVED}), [1]],
    ['Unsorted: none', landed({lane: null}), []],
  ] as const)('%s', (_, email, ids) => {
    expect(afterRulesFor(RULES, email).map(one => one.id)).toEqual(ids);
  });
});

describe('how actions combine', () => {
  test.each([
    ['nothing at all', [], null],
    ['one mark read', [{markRead: true, trash: 'never'}], {markRead: true, trash: 'never'}],
    ['read if any says so', [{markRead: false, trash: '1d'}, {markRead: true, trash: 'never'}], {markRead: true, trash: '1d'}],
    ['the earliest trash', [{markRead: false, trash: '1w'}, {markRead: false, trash: '15m'}, {markRead: false, trash: '1h'}], {markRead: false, trash: '15m'}],
    ['now beats any delay', [{markRead: false, trash: '15m'}, {markRead: false, trash: 'now'}], {markRead: false, trash: 'now'}],
    ['a delay beats never', [{markRead: false, trash: 'never'}, {markRead: false, trash: '1w'}], {markRead: false, trash: '1w'}],
    ['nothing to do is nothing', [{markRead: false, trash: 'never'}], null],
  ] as const)('%s', (_, actions, combined) => {
    expect(combineActions(actions)).toEqual(combined);
  });
});
