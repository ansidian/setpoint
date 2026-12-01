// Find in email's rules (src/logic/find.ts) as tables: the scope a key opens on each page with and
// without an email open, where the words fall in a text (case, accents and spaces aside, never
// across a line), how stepping wraps, how the field's count reads, and whose folded quote it reads.
import {describe, expect, test} from 'vitest';
import {countFinds, findableOpen, findCount, findLabel, findRuns, findScope, findsQuoted, stepFind} from '../src/logic/find.ts';
import type {Route} from '../src/logic/route.ts';

describe('the scope a key opens', () => {
  test.each<[Route['page'], boolean, 'find' | 'slash', 'email' | 'page']>([
    ['inbox', true, 'find', 'email'],
    ['inbox', true, 'slash', 'page'],
    ['inbox', false, 'find', 'page'],
    ['inbox', false, 'slash', 'page'],
    ['sent', true, 'find', 'email'],
    ['sent', true, 'slash', 'page'],
    ['sent', false, 'find', 'page'],
    ['snoozed', true, 'find', 'email'],
    ['snoozed', false, 'find', 'page'],
    ['drafts', true, 'find', 'page'],
    ['jobs', true, 'find', 'page'],
    ['calendar', false, 'find', 'page'],
    ['news', false, 'slash', 'page'],
  ])('%s, an email open: %s, %s searches the %s', (page, open, key, scope) => {
    expect(findScope(page, open, key)).toBe(scope);
  });
});

describe('the scope a key opens on a page as it is: Alfred\'s page searches the open chat as mail searches the open email', () => {
  test.each<[string, Route, 'find' | 'slash', 'email' | 'page']>([
    ['Chats, a chat open', {page: 'alfred', section: 'chats', open: 5}, 'find', 'email'],
    ['Chats, a chat open', {page: 'alfred', section: 'chats', open: 5}, 'slash', 'page'],
    ['Chats, none open (Alfred\'s day or New chat)', {page: 'alfred', section: 'chats', open: null}, 'find', 'page'],
    ['Chats, none open (Alfred\'s day or New chat)', {page: 'alfred', section: 'chats', open: null}, 'slash', 'page'],
    ['Archived, a chat open', {page: 'alfred', section: 'chats', open: 10, archived: true}, 'find', 'email'],
    ['Archived, a chat open', {page: 'alfred', section: 'chats', open: 10, archived: true}, 'slash', 'page'],
    ['Check-ins, a check-in open', {page: 'alfred', section: 'check-ins', open: 2}, 'find', 'page'],
    ['Check-ins, none open', {page: 'alfred', section: 'check-ins', open: null}, 'find', 'page'],
    ['the Inbox, an email open', {page: 'inbox', open: 12}, 'find', 'email'],
    ['the Inbox, none open', {page: 'inbox', open: null}, 'find', 'page'],
    ['Drafts, a draft open', {page: 'drafts', open: 4}, 'find', 'page'],
    ['Calendar', {page: 'calendar', date: null, item: null, at: null}, 'find', 'page'],
  ])('%s: %s searches the %s', (_, route, key, scope) => {
    expect(findScope(route.page, findableOpen(route), key)).toBe(scope);
  });
});

describe('the field\'s placeholder while it searches what\'s open', () => {
  test.each([
    ['an email, by its subject', 'Cabin weekend', undefined, 'Search Cabin weekend'],
    ['an email with no subject', '  ', undefined, 'Search this email'],
    ['a chat, by its name', 'Lease renewal', 'this chat', 'Search Lease renewal'],
    ['a chat whose name hasn\'t come', '', 'this chat', 'Search this chat'],
  ])('%s', (_, subject, unnamed, label) => {
    expect(findLabel(subject, unnamed)).toBe(label);
  });
});

describe('how many times the words fall in a text', () => {
  test.each([
    ['each time, not overlapping', 'Cooler? A cooler.', 'cooler', 2],
    ['whatever the case', 'BRING THE COOLER', 'Cooler', 1],
    ['accents aside, both ways', 'Café crème', 'cafe creme', 1],
    ['accents typed', 'cafe', 'café', 1],
    ['inside a longer word', 'Coolers', 'cool', 1],
    ['several words as one phrase, spaces aside', 'board   games', ' board games ', 1],
    ['a phrase in another order', 'games board', 'board games', 0],
    ['never across a line', 'board\ngames', 'board games', 0],
    ['runs that would overlap, once each', 'aaaa', 'aa', 2],
    ['no words', 'anything', '   ', 0],
    ['not there', 'cabin', 'cooler', 0],
  ])('%s', (_, text, query, count) => {
    expect(countFinds(text, query)).toBe(count);
  });

  test.each([
    ['plain text', 'Bring the cooler.', 'cooler', [{start: 10, end: 16}]],
    ['after an accent folded away', 'Crème brûlée', 'brulee', [{start: 6, end: 12}]],
    ['after a wide character', '😀 cooler', 'cooler', [{start: 3, end: 9}]],
    ['across a run of spaces', 'a  b', 'a b', [{start: 0, end: 4}]],
  ])('where they fall, in the text\'s own places: %s', (_, text, query, runs) => {
    expect(findRuns(text, query)).toEqual(runs);
  });
});

describe('stepping wraps at either end', () => {
  test.each([
    [0, 3, 1, 1],
    [2, 3, 1, 0],
    [0, 3, -1, 2],
    [1, 3, -1, 0],
    [0, 1, 1, 0],
    [0, 0, 1, 0],
  ] as const)('from %i of %i by %i: %i', (current, total, delta, next) => {
    expect(stepFind(current, total, delta)).toBe(next);
  });
});

describe('the field\'s count', () => {
  test.each([
    [0, 12, 'cooler', '1 of 12'],
    [2, 12, 'cooler', '3 of 12'],
    [5, 3, 'cooler', '3 of 3'],
    [0, 0, 'cooler', 'No matches'],
    [0, 0, '', null],
    [0, 4, '  ', null],
  ])('%i of %i for "%s": %s', (current, total, query, line) => {
    expect(findCount(current, total, query)).toBe(line);
  });
});

describe('whose folded quoted history find reads', () => {
  test.each([
    [0, 1, true],
    [0, 2, true],
    [1, 2, false],
    [0, 5, true],
    [3, 5, false],
    [4, 5, false],
  ])('the email at %i of %i, oldest first: %s', (position, emails, reads) => {
    expect(findsQuoted(position, emails)).toBe(reads);
  });
});
