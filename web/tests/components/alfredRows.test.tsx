// Alfred's page's lists as the other lists are: the row cursor on Chats, Archived and Check-ins (J
// and K, the pointer, Enter opening the row, Esc with nothing open taking it away, landing on the
// row below when its row leaves; on Chats, Archived and a search's results, J and K with a listed
// chat open opening the next and previous chat), the keys on the open chat or else the row under the cursor (E, A
// and R on a chat, quiet on an archived one's R and while a field has the keys; H on a Ready
// check-in, E on an Upcoming one, quiet in its editor), each key's hint in its button's tip, the
// right-click menus by row kind, a menu taking its own keys, and an action on a row that isn't the
// open chat leaving the open chat as it is (Delete and its Undo; with no chat open, chatActions'
// Delete and its Undo stay on the page). A chat row's Open in Alfred's window opens it as a tab, its
// ring at once, and isn't offered on a row that's a tab or archived. Delete closing a chat's tab is
// alfredThread.test.tsx's, from the tab's menu. The server is faked at fetch.
import type {ChatRowOut, CheckInOut, ConversationOut} from '@setpoint/shared';
import {SEED_NOW} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {clearCache} from '../../src/api/client.ts';
import {AlfredPage, chatActions} from '../../src/app/alfred/AlfredPage.tsx';
import type {AlfredRoute} from '../../src/app/alfred/chats.ts';
import '../../src/app/alfred/alfred.css';
import {ContextMenu, closeContextMenu} from '../../src/app/ContextMenu.tsx';
import {navigate, useRoute} from '../../src/app/router.ts';
import {isTabOpen, resetAlfred} from '../../src/app/search/alfred.ts';
import {closeFind} from '../../src/app/search/find.ts';
import {dismissToast} from '../../src/app/toast.ts';
import {ToastPill} from '../../src/app/ToastPill.tsx';

const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});

const row = (id: number, archived = false): ChatRowOut => ({
  conversation_id: id, name: `Chat ${id}`, touched_at: SEED_NOW, last_answer: `Answer ${id}.`, archived_at: archived ? SEED_NOW : null, ready: false, waiting: null, match: null, tab: tabbed.has(id), answering: false, paused: null,
});
const chat = (id: number): ConversationOut => ({
  conversation_id: id, name: `Chat ${id}`, message_id: null, created_at: SEED_NOW, touched_at: SEED_NOW, archived_at: archivedIds.has(id) ? SEED_NOW : null, ended: false,
  turns: [{conversation_id: id, turn_id: id, at: SEED_NOW, question: `About chat ${id}?`, answer: `Answer ${id}.`, emphasis: [], sources: [], items: [], applications: [], searched: [], proposals: [], fixes: [], trail: [], stopped: false}],
  check_in: null, ran: [], answering: null,
});
const checkIn = (id: number, fields: Partial<CheckInOut>): CheckInOut => ({
  check_in_id: id, title: `Check-in ${id}`, what: `Check ${id}?`, asked: `Check ${id} later`, asked_at: '2026-10-06T21:20:00.000Z', note: 'Sign by Oct 31.', due_at: '2026-10-12T16:00:00.000Z',
  status: 'upcoming', closed_as: null, ran_at: null, closed_at: null, finding: null, result: null, error: null, chat: {conversation_id: 3, name: 'Lease renewal', archived: false},
  run: null, sources: [], items: [], runs: [], condition: [], held: false, mark_done: null, set_from: null, ...fields,
});
const ready = () => checkIn(1, {status: 'ready', ran_at: '2026-10-07T16:00:00.000Z', finding: 'Nothing yet.', run: {conversation_id: 9, name: 'Check-in · run', archived: false}});
const earlier = () => checkIn(5, {status: 'closed', closed_as: 'done', closed_at: '2026-10-05T16:00:00.000Z', run: {conversation_id: 10, name: 'Check-in · earlier', archived: false}});

let sent: {method: string; path: string}[] = [];
// The fake server's chats and check-ins, changed as the page asks.
let listed: number[] = [];
let archivedIds = new Set<number>();
// The chats the server's list says are open as tabs.
let tabbed = new Set<number>();
let checkIns: {ready: CheckInOut[]; upcoming: CheckInOut[]; earlier: CheckInOut[]} = {ready: [], upcoming: [], earlier: []};

beforeEach(() => {
  sent = [];
  listed = [5, 6, 7];
  archivedIds = new Set([8]);
  tabbed = new Set();
  checkIns = {ready: [ready()], upcoming: [checkIn(2, {}), checkIn(4, {what: 'Check 4?', chat: null})], earlier: [earlier()]};
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    const path = url.pathname.replace(/^\/api/, '');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      sent.push({method, path});
      const archiving = /^\/alfred\/conversations\/(\d+)\/(archive|unarchive)$/.exec(path);
      if (archiving?.[2] === 'archive') archivedIds.add(Number(archiving[1]));
      else if (archiving) archivedIds.delete(Number(archiving[1]));
      const deleting = /^\/alfred\/conversations\/(\d+)$/.exec(path);
      if (deleting && method === 'DELETE') listed = listed.filter(id => id !== Number(deleting[1]));
      const done = /^\/alfred\/check-ins\/(\d+)\/done$/.exec(path);
      if (done) checkIns = {...checkIns, ready: [], earlier: [{...ready(), status: 'closed', closed_as: 'done'}, ...checkIns.earlier]};
      return new Response(null, {status: 204});
    }
    const conversation = /^\/alfred\/conversations\/(\d+)$/.exec(path);
    if (conversation) return json(chat(Number(conversation[1])));
    if (path === '/alfred/chats') {
      const archived = url.searchParams.get('archived') === '1';
      // A search finds chats by their name's words, Archived's too.
      const q = url.searchParams.get('q');
      if (q) return json({chats: [...listed.filter(id => !archivedIds.has(id)), ...archivedIds].filter(id => `Chat ${id}`.includes(q)).map(id => row(id, archivedIds.has(id))), archived: 0});
      const ids = archived ? [...archivedIds] : listed.filter(id => !archivedIds.has(id));
      return json({chats: ids.map(id => row(id, archived)), archived: archived ? 0 : archivedIds.size});
    }
    if (path === '/alfred/check-ins') return json(checkIns);
    if (path === '/settings') return json({alfred: {archive_after_days: 30}});
    if (path === '/accounts') return json([]);
    if (path === '/ai') return json({keys: {anthropic: true}, models: [], defaults: {}});
    return json({});
  });
});
afterEach(() => {
  closeContextMenu();
  closeFind();
  resetAlfred();
  dismissToast();
  clearCache();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

/** Alfred's page as the app has it, on the address bar's route, with the menu and the toast. */
function Routed() {
  const route = useRoute();
  return (
    <>
      {route.page === 'alfred' && <AlfredPage route={route as AlfredRoute} />}
      <ToastPill />
      <ContextMenu />
    </>
  );
}

const pathname = () => window.location.pathname;
/** The open chat's pane. */
const pane = () => page.getByRole('region', {name: 'Chat', exact: true});
const chatRow = (id: number) => page.getByRole('region', {name: /Chats|Archived/}).getByRole('button', {name: new RegExp(`^Chat ${id}\\b`)});
/** The row under the cursor, by its name. */
const cursor = () => document.querySelector('.alf-chats .arow.cur .from')?.textContent ?? null;
const checkInCursor = () => document.querySelector('.alf-ci.cur .what')?.textContent ?? null;
const menuItems = () => [...document.querySelectorAll('.ctx-menu .menu-i')].map(item => [item.querySelector('.ell')?.textContent, item.querySelector('.kbd')?.textContent ?? null]);

async function onChats(path = '/alfred') {
  window.history.replaceState(null, '', path);
  await render(<Routed />);
  await expect.element(chatRow(path.startsWith('/alfred/archived') ? 8 : 5)).toBeVisible();
}

test('Chats\' cursor: J and K move it, the pointer takes it, Enter opens its chat; with a chat open K and J open the previous and next chat, the cursor on it, quiet at the list\'s end; Esc closes the chat, then takes the cursor away', async () => {
  await onChats();
  expect(cursor()).toBeNull();
  await userEvent.keyboard('j');
  expect(cursor()).toBe('Chat 5');
  await userEvent.keyboard('jjj');
  expect(cursor()).toBe('Chat 7');
  await userEvent.keyboard('k');
  expect(cursor()).toBe('Chat 6');
  // With none open, J and K open nothing.
  expect(pathname()).toBe('/alfred');
  await userEvent.hover(chatRow(7));
  expect(cursor()).toBe('Chat 7');
  await userEvent.keyboard('{Enter}');
  await expect.poll(pathname).toBe('/alfred/7');

  await expect.element(pane().getByText('Answer 7.')).toBeVisible();
  await userEvent.keyboard('k');
  await expect.poll(pathname).toBe('/alfred/6');
  await expect.element(pane().getByText('Answer 6.')).toBeVisible();
  expect(cursor()).toBe('Chat 6');
  await userEvent.keyboard('k');
  await expect.poll(pathname).toBe('/alfred/5');
  expect(cursor()).toBe('Chat 5');
  // The list's first chat: K does nothing.
  await userEvent.keyboard('k');
  expect(pathname()).toBe('/alfred/5');
  expect(cursor()).toBe('Chat 5');
  await userEvent.keyboard('jj');
  await expect.poll(pathname).toBe('/alfred/7');
  await userEvent.keyboard('k');
  await expect.poll(pathname).toBe('/alfred/6');
  await userEvent.keyboard('j');
  await expect.poll(pathname).toBe('/alfred/7');
  await expect.element(pane().getByText('Answer 7.')).toBeVisible();
  expect(cursor()).toBe('Chat 7');
  // The list's last chat: J does nothing.
  await userEvent.keyboard('j');
  expect(pathname()).toBe('/alfred/7');
  expect(cursor()).toBe('Chat 7');
  await userEvent.keyboard('{Escape}');
  await expect.poll(pathname).toBe('/alfred');
  expect(cursor()).toBe('Chat 7');
  await userEvent.keyboard('{Escape}');
  expect(cursor()).toBeNull();
});

test('after a click on a row, J opens the chat after the clicked one and Enter the row under the cursor; on Check-ins J moves only the cursor', async () => {
  await onChats();
  await userEvent.click(chatRow(5));
  await expect.poll(pathname).toBe('/alfred/5');
  await userEvent.keyboard('j');
  await expect.poll(pathname).toBe('/alfred/6');
  expect(cursor()).toBe('Chat 6');
  await userEvent.hover(chatRow(5));
  await userEvent.keyboard('{Enter}');
  await expect.poll(pathname).toBe('/alfred/5');

  navigate({page: 'alfred', section: 'check-ins', open: null});
  await userEvent.click(checkInRow('Check 2?'));
  await expect.poll(pathname).toBe('/alfred/check-ins/2');
  await userEvent.keyboard('j');
  expect(checkInCursor()).toBe('Check 4?');
  await userEvent.keyboard('{Enter}');
  await expect.poll(pathname).toBe('/alfred/check-ins/4');
});

test('a key on the row under the cursor, with no chat open: A archives it, E deletes it, the cursor landing on the row below; R opens it with its name as a field', async () => {
  await onChats();
  await userEvent.keyboard('jj');
  await userEvent.keyboard('a');
  await expect.element(page.getByText('Archived', {exact: true})).toBeVisible();
  await expect.element(chatRow(6)).not.toBeInTheDocument();
  expect(cursor()).toBe('Chat 7');
  expect(sent).toEqual([{method: 'POST', path: '/alfred/conversations/6/archive'}]);
  expect(pathname()).toBe('/alfred');
  dismissToast();

  await userEvent.keyboard('k');
  expect(cursor()).toBe('Chat 5');
  await userEvent.keyboard('e');
  await expect.element(page.getByText('Deleted Chat 5')).toBeVisible();
  await expect.element(chatRow(5)).not.toBeInTheDocument();
  expect(cursor()).toBe('Chat 7');
  expect(pathname()).toBe('/alfred');
  dismissToast();
  await expect.poll(() => sent.at(-1)).toEqual({method: 'DELETE', path: '/alfred/conversations/5'});

  await userEvent.keyboard('r');
  await expect.poll(pathname).toBe('/alfred/7');
  await expect.element(page.getByLabelText('Chat name')).toHaveValue('Chat 7');
  await expect.element(page.getByLabelText('Chat name')).toHaveFocus();
  // Typing in it, the letters are the name's.
  await userEvent.keyboard('{Control>}a{/Control}{Meta>}a{/Meta}Lease');
  await expect.element(page.getByLabelText('Chat name')).toHaveValue('Lease');
  expect(sent.filter(one => one.method === 'DELETE')).toHaveLength(1);
});

test('a key with a chat open acts on it, not on the row under the cursor: E goes back to the list and Undo to the chat; A archives it; R makes its name a field', async () => {
  await onChats('/alfred/5');
  await expect.element(pane().getByText('Answer 5.')).toBeVisible();
  await userEvent.hover(chatRow(6));
  expect(cursor()).toBe('Chat 6');

  // Each key's hint is its button's tip.
  const tools = pane();
  await expect.element(tools.getByRole('button', {name: 'Rename'})).toHaveAttribute('data-tip', 'Rename · R');
  await expect.element(tools.getByRole('button', {name: 'Archive'})).toHaveAttribute('data-tip', 'Archive · A');
  await expect.element(tools.getByRole('button', {name: 'Delete'})).toHaveAttribute('data-tip', 'Delete · E');

  await userEvent.keyboard('r');
  await expect.element(page.getByLabelText('Chat name')).toHaveValue('Chat 5');
  await userEvent.keyboard('{Escape}');
  await expect.element(page.getByLabelText('Chat name')).not.toBeInTheDocument();

  await userEvent.keyboard('e');
  await expect.element(page.getByText('Deleted Chat 5')).toBeVisible();
  await expect.poll(pathname).toBe('/alfred');
  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.poll(pathname).toBe('/alfred/5');
  await expect.element(chatRow(5)).toBeVisible();

  await expect.element(pane().getByText('Answer 5.')).toBeVisible();
  await userEvent.keyboard('a');
  await expect.element(page.getByText('Archived', {exact: true})).toBeVisible();
  expect(sent).toEqual([{method: 'POST', path: '/alfred/conversations/5/archive'}]);
});

test('a chat row\'s menu: Open, Rename, Archive and Delete with their keys; its E with another chat open deletes the row\'s chat and leaves the open one open, on Delete and on its Undo', async () => {
  await onChats('/alfred/5');
  await expect.element(pane().getByText('Answer 5.')).toBeVisible();
  await userEvent.click(chatRow(6), {button: 'right'});
  await expect.element(page.getByRole('menu')).toBeVisible();
  expect(menuItems()).toEqual([['Open', '↵'], ['Open in Alfred’s window', null], ['Rename', 'R'], ['Archive', 'A'], ['Delete', 'E']]);
  expect(cursor()).toBe('Chat 6');

  // The menu takes E: a bare E would delete the open chat.
  await userEvent.keyboard('e');
  await expect.element(page.getByText('Deleted Chat 6')).toBeVisible();
  await expect.element(chatRow(6)).not.toBeInTheDocument();
  expect(pathname()).toBe('/alfred/5');
  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.element(chatRow(6)).toBeVisible();
  expect(pathname()).toBe('/alfred/5');
  expect(sent).toEqual([]);

  // Rename from a row opens its chat with its name as a field.
  await userEvent.click(chatRow(7), {button: 'right'});
  await userEvent.click(page.getByRole('menuitem', {name: /Rename/}));
  await expect.poll(pathname).toBe('/alfred/7');
  await expect.element(page.getByLabelText('Chat name')).toHaveValue('Chat 7');
});

test('J and K step the open chat in Archived and in a search\'s results, by the route its row opens; with the open chat not among the results they move only the cursor', async () => {
  archivedIds = new Set([8, 9]);
  await onChats('/alfred/archived/8');
  await expect.element(pane().getByText('Answer 8.')).toBeVisible();
  await userEvent.keyboard('j');
  await expect.poll(pathname).toBe('/alfred/archived/9');
  expect(cursor()).toBe('Chat 9');
  await userEvent.keyboard('k');
  await expect.poll(pathname).toBe('/alfred/archived/8');

  // A search finding every chat: from Chat 7 to Chat 8, archived, opened as its found row opens it.
  navigate({page: 'alfred', section: 'chats', open: 7});
  await expect.element(pane().getByText('Answer 7.')).toBeVisible();
  await userEvent.click(page.getByLabelText('Search chats'));
  await userEvent.keyboard('Chat');
  await expect.element(page.getByRole('region', {name: 'Chats found'}).getByRole('button', {name: /^Chat 9\b/})).toBeVisible();
  (document.activeElement as HTMLElement | null)?.blur();
  await userEvent.keyboard('j');
  await expect.poll(pathname).toBe('/alfred/archived/8');
  expect(cursor()).toBe('Chat 8');

  // A search hiding the open chat: J only moves the cursor.
  await userEvent.click(page.getByLabelText('Search chats'));
  await userEvent.keyboard('{Control>}a{/Control}{Meta>}a{/Meta}6');
  await expect.element(page.getByRole('region', {name: 'Chats found'}).getByRole('button', {name: /^Chat 8\b/})).not.toBeInTheDocument();
  (document.activeElement as HTMLElement | null)?.blur();
  await userEvent.keyboard('j');
  expect(cursor()).toBe('Chat 6');
  expect(pathname()).toBe('/alfred/archived/8');
});

/** Whether a row has the ring of a chat open as a tab. */
const ring = (id: number) => document.querySelector(`.alf-chats .arow[data-id="${id}"] .alf-tab-ring[aria-label="Open as a tab"]`) !== null;

test('Open in Alfred\'s window opens the row\'s chat as a tab, its ring at once, and the page stays as it is; a row that\'s a tab doesn\'t offer it', async () => {
  tabbed = new Set([7]);
  await onChats('/alfred/5');
  await expect.poll(() => ring(7)).toBe(true);
  expect(ring(6)).toBe(false);
  await userEvent.click(chatRow(6), {button: 'right'});
  await userEvent.click(page.getByRole('menuitem', {name: 'Open in Alfred’s window'}));
  await expect.poll(() => ring(6)).toBe(true);
  expect(isTabOpen(6)).toBe(true);
  expect(sent).toEqual([{method: 'POST', path: '/alfred/tabs'}]);
  expect(pathname()).toBe('/alfred/5');

  // Now a tab, it isn't offered; nor on the row the server's list has as one.
  for (const id of [6, 7]) {
    await userEvent.click(chatRow(id), {button: 'right'});
    await expect.element(page.getByRole('menu')).toBeVisible();
    expect(menuItems()).toEqual([['Open', '↵'], ['Rename', 'R'], ['Archive', 'A'], ['Delete', 'E']]);
    await userEvent.keyboard('{Escape}');
  }

  // The chat open on the page becomes a tab too.
  await userEvent.click(chatRow(5), {button: 'right'});
  await userEvent.click(page.getByRole('menuitem', {name: 'Open in Alfred’s window'}));
  await expect.poll(() => ring(5)).toBe(true);
  expect(isTabOpen(5)).toBe(true);
});

test('an archived chat\'s row: its menu has Open, Unarchive and Delete; R on it does nothing, A unarchives it', async () => {
  await onChats('/alfred/archived');
  await userEvent.click(chatRow(8), {button: 'right'});
  await expect.element(page.getByRole('menu')).toBeVisible();
  expect(menuItems()).toEqual([['Open', '↵'], ['Unarchive', 'A'], ['Delete', 'E']]);
  await userEvent.keyboard('{Escape}');
  await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
  expect(cursor()).toBe('Chat 8');

  await userEvent.keyboard('r');
  expect(pathname()).toBe('/alfred/archived');
  await userEvent.keyboard('a');
  await expect.element(page.getByText('Unarchived', {exact: true})).toBeVisible();
  expect(sent).toEqual([{method: 'POST', path: '/alfred/conversations/8/unarchive'}]);
});

test('the keys stay quiet while a field has them: J in Search chats is a letter, E in the follow-up field too', async () => {
  await onChats();
  await userEvent.click(page.getByLabelText('Search chats'));
  await userEvent.keyboard('j');
  await expect.element(page.getByLabelText('Search chats')).toHaveValue('j');
  expect(cursor()).toBeNull();
  await userEvent.keyboard('{Backspace}');
  (document.activeElement as HTMLElement | null)?.blur();

  navigate({page: 'alfred', section: 'chats', open: 5});
  await expect.element(pane().getByText('Answer 5.')).toBeVisible();
  await userEvent.click(page.getByLabelText('Ask a follow-up'));
  await userEvent.keyboard('je');
  await expect.element(page.getByLabelText('Ask a follow-up')).toHaveValue('je');
  expect(cursor()).toBeNull();
  expect(sent).toEqual([]);
  expect(pathname()).toBe('/alfred/5');
});

async function onCheckIns() {
  window.history.replaceState(null, '', '/alfred/check-ins');
  await render(<Routed />);
  await expect.element(page.getByText('Check 1?')).toBeVisible();
}
const checkInRow = (what: string) => page.getByRole('region', {name: 'Check-ins'}).getByRole('button', {name: new RegExp(`^${what.replace('?', '\\?')}`)});

test.each([
  ['a Ready row', 'Check 1?', [['Open conversation', '↵'], ['Done', 'H']]],
  ['an Upcoming row', 'Check 2?', [['Edit', '↵'], ['Open its chat', null], ['Delete', 'E']]],
  ['an Upcoming row with no chat', 'Check 4?', [['Edit', '↵'], ['Delete', 'E']]],
  ['an Earlier row', 'Check 5?', [['Open conversation', '↵']]],
])('a check-in\'s menu, on %s', async (_, what, items) => {
  await onCheckIns();
  await userEvent.click(checkInRow(what), {button: 'right'});
  await expect.element(page.getByRole('menu')).toBeVisible();
  expect(menuItems()).toEqual(items);
  expect(checkInCursor()).toBe(what);
});

test('Check-ins\' cursor and keys: H marks a Ready row Done, the cursor landing on the next row; Enter opens an Upcoming one\'s editor, where the keys are quiet; E deletes it and its editor closes; Esc takes the cursor away', async () => {
  await onCheckIns();
  await userEvent.keyboard('j');
  expect(checkInCursor()).toBe('Check 1?');
  // Under the cursor, its buttons carry their keys.
  await expect.element(page.getByRole('button', {name: 'Done'})).toHaveAttribute('data-hint', 'h');
  await expect.element(page.getByRole('button', {name: 'Done'})).toHaveAttribute('data-tip', 'Done · H');
  await expect.element(page.getByRole('button', {name: 'Open conversation'})).toHaveAttribute('data-tip', 'Open conversation · ↵');
  await userEvent.keyboard('h');
  await expect.poll(() => sent).toEqual([{method: 'POST', path: '/alfred/check-ins/1/done'}]);
  await expect.element(page.getByRole('group', {name: 'Ready to read'})).not.toBeInTheDocument();
  expect(checkInCursor()).toBe('Check 2?');

  await userEvent.keyboard('{Enter}');
  await expect.poll(pathname).toBe('/alfred/check-ins/2');
  const editor = page.getByRole('form', {name: 'Check-in'});
  await expect.element(editor).toBeVisible();
  await expect.element(editor.getByRole('button', {name: 'Delete check-in'})).toHaveAttribute('data-tip', 'Delete · E');
  // In its field, E is a letter; on its buttons, the keys are its own.
  await userEvent.click(editor.getByLabelText('What Alfred will check'));
  await userEvent.keyboard('e');
  await expect.element(editor.getByLabelText('What Alfred will check')).toHaveValue('Check 2?e');
  (document.activeElement as HTMLElement | null)?.blur();

  // Out of it, E deletes the open one: the editor closes, and Undo brings it back.
  await userEvent.keyboard('e');
  await expect.element(page.getByText('Deleted check-in')).toBeVisible();
  await expect.poll(pathname).toBe('/alfred/check-ins');
  await expect.element(checkInRow('Check 2?')).not.toBeInTheDocument();
  expect(checkInCursor()).toBe('Check 4?');
  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.element(checkInRow('Check 2?')).toBeVisible();

  await userEvent.keyboard('{Escape}');
  expect(checkInCursor()).toBeNull();

  // E on the Upcoming row under the cursor, none open: it goes, held for its Undo.
  await userEvent.hover(checkInRow('Check 4?'));
  await userEvent.keyboard('e');
  await expect.element(checkInRow('Check 4?')).not.toBeInTheDocument();
  expect(pathname()).toBe('/alfred/check-ins');
  dismissToast();
  await expect.poll(() => sent).toEqual([{method: 'POST', path: '/alfred/check-ins/1/done'}, {method: 'DELETE', path: '/alfred/check-ins/4'}]);
});

test('Check-ins\' Enter: a Ready row opens its conversation, an Earlier one the chat it ran in; Delete from an Upcoming row\'s menu leaves another open editor open', async () => {
  await onCheckIns();
  await userEvent.keyboard('j{Enter}');
  await expect.poll(pathname).toBe('/alfred/9');

  navigate({page: 'alfred', section: 'check-ins', open: null});
  await userEvent.hover(checkInRow('Check 5?'));
  await userEvent.keyboard('{Enter}');
  await expect.poll(pathname).toBe('/alfred/10');

  navigate({page: 'alfred', section: 'check-ins', open: 2});
  await expect.element(page.getByRole('form', {name: 'Check-in'})).toBeVisible();
  await userEvent.click(checkInRow('Check 4?'), {button: 'right'});
  await userEvent.click(page.getByRole('menuitem', {name: /Delete/}));
  await expect.element(checkInRow('Check 4?')).not.toBeInTheDocument();
  expect(pathname()).toBe('/alfred/check-ins/2');
  await expect.element(page.getByRole('form', {name: 'Check-in'})).toBeVisible();
});

test('chatActions\' Delete on a chat with none open, and its Undo, stay on the page', async () => {
  window.history.replaceState(null, '', '/alfred');
  await render(<ToastPill />);
  chatActions(5, 'Chat 5', false).remove();
  await expect.element(page.getByText('Deleted Chat 5')).toBeVisible();
  expect(pathname()).toBe('/alfred');
  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  expect(pathname()).toBe('/alfred');
  expect(sent).toEqual([]);
});

test('a Ready reminder\'s row: its words, Reminder, Ask again and Done, and no way to a chat: no chat named, no Open conversation, and ↵ and a click open nothing', async () => {
  const reminder = checkIn(3, {what: 'Call the dentist', set_from: 'reminder', status: 'ready', ran_at: '2026-10-07T16:00:00.000Z'});
  checkIns = {ready: [reminder], upcoming: [], earlier: []};
  window.history.replaceState(null, '', '/alfred/check-ins');
  await render(<Routed />);
  const row = checkInRow('Call the dentist');
  await expect.element(row).toBeVisible();
  await expect.element(row.getByText('Reminder', {exact: true})).toBeVisible();
  await expect.element(row.getByRole('button', {name: 'Ask again'})).toBeVisible();
  await expect.element(row.getByRole('button', {name: 'Done'})).toBeVisible();
  expect(row.getByRole('button', {name: 'Open conversation'}).elements()).toEqual([]);
  expect(row.getByText('Lease renewal').elements()).toEqual([]);
  await userEvent.click(row.getByText('Call the dentist'));
  await userEvent.keyboard('{Enter}');
  expect(pathname()).toBe('/alfred/check-ins');
  await userEvent.click(row, {button: 'right'});
  expect(menuItems()).toEqual([['Done', 'H']]);
});
