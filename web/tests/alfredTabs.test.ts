// Alfred's tabs' rules (logic/alfredTabs.ts), as tables: which tab a question goes to (the one empty
// tab included), which is selected after a close and after the server's list changes, and how this
// device's tabs follow the server's list with opens and closes on their way.
import {describe, expect, test} from 'vitest';
import {followServer, selectedAfterChange, selectedAfterClose, tabFor} from '../src/logic/alfredTabs.ts';
import type {TabAsk, TabRef} from '../src/logic/alfredTabs.ts';

const tab = (key: string, conversation: number | null, email: number | null = null, empty = false): TabRef => ({key, conversation, email, empty});

describe('which tab a question goes to', () => {
  const open = [tab('a', 1), tab('b', 2, 40), tab('c', 3), tab('d', 4, 40), tab('e', null, null, true)];
  test.each<[string, TabRef[], TabAsk, string | null]>([
    ['a question asked anew: a new tab', open, {kind: 'new'}, null],
    ['Ask about this email, its tab open: that tab (the last opened of two)', open, {kind: 'email', id: 40}, 'd'],
    ['Ask about this email, none open: a new tab', open, {kind: 'email', id: 41}, null],
    ['New chat, an empty tab open: that one', open, {kind: 'blank'}, 'e'],
    ['New chat, none empty: a new tab', open.slice(0, 4), {kind: 'blank'}, null],
    ['New chat, the empty tab is Ask about this email\'s: a new tab', [tab('a', 1), tab('f', null, 40, true)], {kind: 'blank'}, null],
    ['no tabs at all', [], {kind: 'email', id: 40}, null],
  ])('%s', (_, tabs, ask, goes) => {
    expect(tabFor(tabs, ask)).toBe(goes);
  });
});

describe('the selected tab after one closes', () => {
  test.each<[string, string[], string, string | null, string | null]>([
    ['another closed: the same', ['a', 'b', 'c'], 'c', 'a', 'a'],
    ['the selected one closed: the one to its right', ['a', 'b', 'c'], 'b', 'b', 'c'],
    ['the last closed: the one to its left', ['a', 'b', 'c'], 'c', 'c', 'b'],
    ['the only one closed: none', ['a'], 'a', 'a', null],
    ['nothing selected: the neighbour', ['a', 'b'], 'a', null, 'b'],
  ])('%s', (_, order, closed, selected, after) => {
    expect(selectedAfterClose(order, closed, selected)).toBe(after);
  });
});

describe('the selected tab after the server\'s list changes', () => {
  test.each<[string, string[], string[], string | null, string | null, string | null]>([
    ['still open: the same', ['a', 'b'], ['a', 'b', 'c'], 'a', null, 'a'],
    ['closed elsewhere: the one to its right', ['a', 'b', 'c'], ['a', 'c'], 'b', null, 'c'],
    ['closed elsewhere, last: the one to its left', ['a', 'b', 'c'], ['a', 'b'], 'c', null, 'b'],
    ['its neighbours closed too: the next one still open', ['a', 'b', 'c', 'd'], ['a', 'x'], 'c', null, 'a'],
    ['every tab closed: none', ['a'], [], 'a', null, null],
    ['the first list, a remembered tab in it: that one', [], ['a', 'b', 'c'], null, 'b', 'b'],
    ['the first list, nothing remembered: the last', [], ['a', 'b', 'c'], null, null, 'c'],
    ['the remembered tab closed meanwhile: the last', [], ['a', 'c'], null, 'b', 'c'],
  ])('%s', (_, before, after, selected, remembered, now) => {
    expect(selectedAfterChange(before, after, selected, remembered)).toBe(now);
  });
});

describe('following the server\'s list', () => {
  const none = {opening: new Set<number>(), closing: new Set<number>()};
  test.each<[string, TabRef[], number[], {opening: number[]; closing: number[]}, (string | number | null)[], {opened: number[]; closed: number[]}]>([
    ['the server\'s order, this device\'s keys kept', [tab('a', 1), tab('b', 2)], [2, 1], {opening: [], closing: []}, ['b', 'a'], {opened: [], closed: []}],
    ['a tab opened elsewhere arrives (no key yet)', [tab('a', 1)], [1, 3], {opening: [], closing: []}, ['a', 3], {opened: [], closed: []}],
    ['a tab closed elsewhere goes', [tab('a', 1), tab('b', 2)], [1], {opening: [], closing: []}, ['a'], {opened: [], closed: []}],
    ['a new chat not yet answered stays, after the server\'s', [tab('n', null, null, true), tab('a', 1)], [1, 5], {opening: [], closing: []}, ['a', 5, 'n'], {opened: [], closed: []}],
    ['opened here, the list not saying yet: it stays', [tab('a', 1), tab('b', 2)], [1], {opening: [2], closing: []}, ['a', 'b'], {opened: [], closed: []}],
    ['opened here, the list says so: settled', [tab('a', 1), tab('b', 2)], [1, 2], {opening: [2], closing: []}, ['a', 'b'], {opened: [2], closed: []}],
    ['closed here, the list still has it: it stays out', [tab('a', 1)], [1, 2], {opening: [], closing: [2]}, ['a'], {opened: [], closed: []}],
    ['closed here, the list drops it: settled', [tab('a', 1)], [1], {opening: [], closing: [2]}, ['a'], {opened: [], closed: [2]}],
  ])('%s', (_, local, server, flight, tabs, settled) => {
    const result = followServer(local, server.map(conversation => ({conversation, email: null})), {opening: new Set(flight.opening), closing: new Set(flight.closing)});
    expect(result.tabs.map(one => one.key ?? one.conversation)).toEqual(tabs);
    expect({opened: result.opened, closed: result.closed}).toEqual(settled);
  });

  test('a tab from the list carries its email, and is never empty', () => {
    expect(followServer([], [{conversation: 7, email: 40}], none).tabs).toEqual([{key: null, conversation: 7, email: 40, empty: false}]);
  });
});
