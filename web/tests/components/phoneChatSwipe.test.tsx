// A chat row's swipe on the phone's Chats (PhoneAlfredPage.tsx): swiped left it offers Archive, or
// Unarchive on an archived chat (in Archived, or found by a search), then Delete. A full swipe runs
// the first; Delete is a tap on its button. Each says so in a toast whose Undo puts it back, and the
// list stays where it is, no chat opened. The server is faked at fetch, driven by a finger's events.
import type {ChatRowOut} from '@setpoint/shared';
import {SEED_NOW} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {clearCache} from '../../src/api/client.ts';
import {PhoneAlfredPage} from '../../src/app/alfred/PhoneAlfredPage.tsx';
import type {AlfredRoute} from '../../src/app/alfred/chats.ts';
import '../../src/app/alfred/alfred.css';
import {navigate, useRoute} from '../../src/app/router.ts';
import {resetAlfred} from '../../src/app/search/alfred.ts';
import {dismissToast} from '../../src/app/toast.ts';
import {ToastPill} from '../../src/app/ToastPill.tsx';

const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});

// The fake server's chats: each by its id, archived or not.
let chats = new Map<number, boolean>();
let sent: {method: string; path: string}[] = [];

const rowOf = (id: number): ChatRowOut => ({
  conversation_id: id, name: `Chat ${id}`, touched_at: SEED_NOW, last_answer: `Answer ${id}.`, archived_at: chats.get(id) ? SEED_NOW : null,
  ready: false, waiting: null, match: null, tab: false, answering: false, paused: null,
});

beforeEach(async () => {
  await page.viewport(390, 844);
  chats = new Map([[5, false], [6, false], [8, true]]);
  sent = [];
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    const path = url.pathname.replace(/^\/api/, '');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      sent.push({method, path});
      const archiving = /^\/alfred\/conversations\/(\d+)\/(archive|unarchive)$/.exec(path);
      if (archiving) chats.set(Number(archiving[1]), archiving[2] === 'archive');
      const deleting = /^\/alfred\/conversations\/(\d+)$/.exec(path);
      if (deleting && method === 'DELETE') chats.delete(Number(deleting[1]));
      return new Response(null, {status: 204});
    }
    if (path === '/alfred/chats') {
      const ids = [...chats.keys()];
      const listed = url.searchParams.has('q') ? ids : ids.filter(id => chats.get(id) === url.searchParams.has('archived'));
      return json({chats: listed.map(rowOf), archived: ids.filter(id => chats.get(id)).length});
    }
    if (path === '/alfred/check-ins') return json({ready: [], upcoming: [], earlier: []});
    return json({});
  });
});
afterEach(() => {
  resetAlfred();
  dismissToast();
  clearCache();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

function Phone() {
  const route = useRoute();
  return (
    <>
      {route.page === 'alfred' && <PhoneAlfredPage route={route as AlfredRoute} />}
      <ToastPill />
    </>
  );
}

// Its name and age: while it rests open, its tray's buttons start its name.
const rowFor = (name: string) => page.getByRole('button', {name: new RegExp(`${name}( Archived)? Oct 7`)});

/** A finger on `name`'s row from x 340 to `to`, in steps, then lifted. */
function swipe(name: string, to: number) {
  const row = rowFor(name).element() as HTMLElement;
  const y = row.getBoundingClientRect().y + 20;
  const fire = (type: string, x: number) => row.dispatchEvent(new PointerEvent(type, {bubbles: true, isPrimary: true, pointerId: 5, pointerType: 'touch', button: 0, clientX: x, clientY: y}));
  fire('pointerdown', 340);
  for (const step of [0.1, 0.25, 0.5, 0.75, 1]) fire('pointermove', 340 + (to - 340) * step);
  fire('pointerup', to);
}

/** The buttons behind `name`'s row while it rests open, edge first. */
function trayOf(name: string) {
  const row = rowFor(name).element() as HTMLElement;
  return [...row.querySelectorAll('.sw-b')].map(button => button.textContent);
}

test.each([
  {what: 'a chat in Chats', at: '/alfred', search: '', name: 'Chat 5', tray: ['Archive', 'Delete'], toast: 'Archived',
    ran: {method: 'POST', path: '/alfred/conversations/5/archive'}, undone: {method: 'POST', path: '/alfred/conversations/5/unarchive'}, leaves: true},
  {what: 'an archived chat in Archived', at: '/alfred/archived', search: '', name: 'Chat 8', tray: ['Unarchive', 'Delete'], toast: 'Unarchived',
    ran: {method: 'POST', path: '/alfred/conversations/8/unarchive'}, undone: {method: 'POST', path: '/alfred/conversations/8/archive'}, leaves: true},
  {what: 'an archived chat a search found', at: '/alfred', search: 'chat', name: 'Chat 8', tray: ['Unarchive', 'Delete'], toast: 'Unarchived',
    ran: {method: 'POST', path: '/alfred/conversations/8/unarchive'}, undone: {method: 'POST', path: '/alfred/conversations/8/archive'}, leaves: false},
])('$what swipes for $tray.0 and Delete; a full swipe runs $tray.0, its Undo putting it back', async ({at, search, name, tray, toast, ran, undone, leaves}) => {
  navigate(at === '/alfred' ? {page: 'alfred', section: 'chats', open: null} : {page: 'alfred', section: 'chats', open: null, archived: true});
  await render(<Phone />);
  if (search) await userEvent.fill(page.getByRole('textbox', {name: 'Search chats'}), search);
  await expect.element(rowFor(name)).toBeVisible();
  if (search) await expect.element(rowFor('Chat 5')).toBeVisible();

  // Part way, it rests open on its buttons.
  swipe(name, 220);
  await expect.poll(() => trayOf(name)).toEqual(tray);
  // A tap elsewhere closes it, doing nothing else.
  await userEvent.click(page.getByRole('textbox', {name: 'Search chats'}));

  // All the way, its first runs.
  swipe(name, 40);
  await expect.element(page.getByRole('status').getByText(toast, {exact: true})).toBeVisible();
  expect(sent).toEqual([ran]);
  expect(window.location.pathname).toBe(at);
  if (leaves) await expect.element(rowFor(name)).not.toBeInTheDocument();
  else await expect.element(rowFor(name)).toBeVisible();

  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.poll(() => sent).toEqual([ran, undone]);
  await expect.element(rowFor(name)).toBeVisible();
  expect(window.location.pathname).toBe(at);
});

test.each([
  {what: 'a chat in Chats', at: '/alfred', name: 'Chat 6', id: 6},
  {what: 'an archived chat in Archived', at: '/alfred/archived', name: 'Chat 8', id: 8},
])('Delete on $what takes its row out at once and holds it for the toast\'s Undo; once the toast goes it\'s deleted', async ({at, name, id}) => {
  navigate(at === '/alfred' ? {page: 'alfred', section: 'chats', open: null} : {page: 'alfred', section: 'chats', open: null, archived: true});
  await render(<Phone />);
  await expect.element(rowFor(name)).toBeVisible();

  swipe(name, 220);
  await expect.poll(() => trayOf(name).at(-1)).toBe('Delete');
  await userEvent.click(rowFor(name).getByRole('button', {name: 'Delete'}));
  await expect.element(page.getByRole('status').getByText(`Deleted ${name}`)).toBeVisible();
  await expect.element(rowFor(name)).not.toBeInTheDocument();
  expect(window.location.pathname).toBe(at);

  // Undo: back in its place, nothing sent.
  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.element(rowFor(name)).toBeVisible();
  expect(sent).toEqual([]);

  // Again, and the toast goes: it's deleted.
  swipe(name, 220);
  await expect.poll(() => trayOf(name).at(-1)).toBe('Delete');
  await userEvent.click(rowFor(name).getByRole('button', {name: 'Delete'}));
  await expect.element(page.getByRole('status').getByText(`Deleted ${name}`)).toBeVisible();
  dismissToast();
  await expect.poll(() => sent).toEqual([{method: 'DELETE', path: `/alfred/conversations/${id}`}]);
  await expect.element(rowFor(name)).not.toBeInTheDocument();
});
