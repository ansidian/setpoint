// Alfred asked from any page: ⌘K's Ask Alfred row and the phone's always-on button. Once something
// is typed, the Ask row sits above the first result with the cursor still on that result; Up (or the
// wrap from the bottom) reaches it, ⌘Enter asks from anywhere, and with nothing matching it's the
// only row and has the cursor. The question carries the page it was asked on, and each opens a new
// tab. On the phone, with no chat open the button is round and opens the sheet on an empty question
// field; with one, it's the pill, counting the chats when there's more than one. The sheet's title
// menu lists the open chats, with New chat (the one empty tab) and All chats, a × closing each. The
// server is faked at fetch, each answer at once.
import type {AnswerOut, AskContext} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {askStream} from './askStream.ts';
import {clearCache} from '../../src/api/client.ts';
import {Palette} from '../../src/app/palette/Palette.tsx';
import {useCommands} from '../../src/app/palette/commands.ts';
import {showSelectBar} from '../../src/app/phone/selectBar.tsx';
import {AlfredWindow} from '../../src/app/search/AlfredWindow.tsx';
import {PhoneAlfred} from '../../src/app/search/PhoneAlfred.tsx';
import {alfredThread, resetAlfred, startAlfred, syncTabs} from '../../src/app/search/alfred.ts';
import type {Route} from '../../src/logic/route.ts';

const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});

// Each question sent, with what it carried, and each tab opened or closed.
let asked: {question: string; context?: AskContext; tab?: boolean}[] = [];
let tabsSent: string[] = [];

const chatOf = (id: number) => ({
  conversation_id: id, name: `Chat ${id}`, message_id: null, created_at: '2026-10-07T16:00:00.000Z', touched_at: '2026-10-07T16:00:00.000Z', archived_at: null, ended: false,
  turns: [{conversation_id: id, turn_id: id, at: '2026-10-07T16:00:00.000Z', question: `About ${id}?`, answer: `Answer ${id}.`, emphasis: [], sources: [], items: [], applications: [], searched: [], proposals: [], fixes: [], trail: [], stopped: false}],
  check_in: null, ran: [],
});
const tabOf = (id: number) => ({conversation_id: id, name: `Chat ${id}`, message_id: null, turns: 1, asking: null, pause_id: null});

beforeEach(() => {
  asked = [];
  tabsSent = [];
  // The server's tabs: none open.
  syncTabs({tabs: []});
  window.history.replaceState(null, '', '/calendar');
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    if (url.pathname.endsWith('/alfred/ask')) {
      const body = JSON.parse(String(init?.body)) as {question: string; context?: AskContext; tab?: boolean};
      asked.push(body);
      return askStream({type: 'answer', answer: {conversation_id: 20 + asked.length, turn_id: asked.length, at: new Date().toISOString(), question: body.question, answer: 'Two lab reports this week.',
        emphasis: [], sources: [], items: [], applications: [], searched: [], proposals: [], fixes: [], trail: [], stopped: false} satisfies AnswerOut});
    }
    if (url.pathname.includes('/alfred/tabs')) {
      tabsSent.push(`${init?.method} ${url.pathname.replace(/^\/api/, '')}${init?.body ? ` ${String(init.body)}` : ''}`);
      return new Response(null, {status: 204});
    }
    const conversation = /\/alfred\/conversations\/(\d+)$/.exec(url.pathname);
    if (conversation) return json(chatOf(Number(conversation[1])));
    if (url.pathname.endsWith('/accounts')) return json([]);
    // No check-in waiting to be read, so the phone's pill and button show.
    if (url.pathname.endsWith('/alfred/check-ins')) return json({ready: [], upcoming: [], earlier: []});
    return json({keys: {anthropic: true}});
  });
});
afterEach(() => {
  showSelectBar(null);
  resetAlfred();
  clearCache();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

/** The Calendar's offer: its dates in view. */
function CalendarOffer() {
  useCommands(() => ({commands: [], dates: {from: '2026-10-04', to: '2026-10-10'}}));
  return null;
}

async function openPalette() {
  await render(<><CalendarOffer /><Palette /></>);
  await userEvent.keyboard('{Meta>}k{/Meta}');
  const palette = page.getByRole('dialog', {name: 'Command palette'});
  await expect.element(palette).toBeVisible();
  return palette;
}

const rows = () => [...document.querySelectorAll('.palette [role="option"]')].map(row => row.textContent);
const current = () => document.querySelector('.palette [role="option"][aria-selected="true"]')?.textContent;

test('⌘K: once something is typed the Ask row leads, the cursor on the first result; Up reaches it and Enter asks, with the page and its dates', async () => {
  await openPalette();
  expect(rows().some(row => row?.startsWith('Ask Alfred'))).toBe(false);
  await userEvent.keyboard('new');
  await expect.poll(rows).toContain('Ask Alfred · new⌘Enter');
  expect(rows()[0]).toBe('Ask Alfred · new⌘Enter');
  expect(current()).toBe(rows()[1]);
  // The wrap from the top goes to the last result, and back down to the Ask row.
  await userEvent.keyboard('{ArrowUp}');
  expect(current()).toBe(rows()[0]);
  await userEvent.keyboard('{ArrowUp}');
  expect(current()).toBe(rows().at(-1));
  await userEvent.keyboard('{ArrowDown}');
  expect(current()).toBe(rows()[0]);
  await userEvent.keyboard('{Enter}');
  await expect.poll(() => asked.length).toBe(1);
  expect(asked[0]).toMatchObject({question: 'new', context: {page: 'calendar', dates: {from: '2026-10-04', to: '2026-10-10'}}});
  expect(page.getByRole('dialog', {name: 'Command palette'}).query()).toBeNull();
  expect(alfredThread()?.origin).toEqual({kind: 'page', context: {page: 'calendar', dates: {from: '2026-10-04', to: '2026-10-10'}}});
});

test('⌘K: each question opens a new tab, selected, its first question asking the server to keep it as one', async () => {
  syncTabs({tabs: [tabOf(3)]});
  await render(<><CalendarOffer /><Palette /><div className="main" style={{position: 'relative', width: 1200, height: 800}}><AlfredWindow /></div></>);
  for (const question of ['first question', 'second question']) {
    await userEvent.keyboard('{Meta>}k{/Meta}');
    await expect.element(page.getByRole('dialog', {name: 'Command palette'})).toBeVisible();
    await userEvent.keyboard(`${question}{Meta>}{Enter}{/Meta}`);
    await expect.poll(() => asked.map(one => one.question).at(-1)).toBe(question);
  }
  const strip = page.getByRole('tablist', {name: 'Alfred\'s chats'});
  await expect.poll(() => [...strip.element().querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual(['Chat 3', 'first question', 'second question']);
  await expect.element(strip.getByRole('tab', {name: 'second question'})).toHaveAttribute('aria-selected', 'true');
  expect(asked.map(one => one.tab)).toEqual([true, true]);
});

test('⌘K: ⌘Enter asks from any row, and Enter on a result still runs it', async () => {
  await openPalette();
  await userEvent.keyboard('new');
  await userEvent.keyboard('{ArrowDown}{ArrowDown}');
  await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
  await expect.poll(() => asked.map(one => one.question)).toEqual(['new']);
});

test('⌘K: with nothing matching, the Ask row is the only row and has the cursor, so Enter asks', async () => {
  await openPalette();
  await userEvent.keyboard('when is my lease due');
  await expect.poll(rows).toEqual(['Ask Alfred · when is my lease due⌘Enter']);
  expect(current()).toBe(rows()[0]);
  expect(page.getByText('No command matches').query()).toBeNull();
  await userEvent.keyboard('{Enter}');
  await expect.poll(() => asked.map(one => one.question)).toEqual(['when is my lease due']);
});

const INBOX: Route = {page: 'inbox', open: null};

test('the phone: with no conversation, a round button that opens the sheet on an empty, focused field; asked, the question carries the page', async () => {
  await page.viewport(390, 844);
  await render(<div className="main" style={{position: 'relative', height: 844}}><PhoneAlfred route={INBOX} /></div>);
  await page.getByRole('button', {name: 'Ask Alfred'}).click();
  const field = page.getByRole('textbox', {name: 'Ask a follow-up'});
  await expect.element(field).toHaveFocus();
  await expect.element(field).toHaveAttribute('placeholder', 'Ask about your mail or calendar…');
  await userEvent.keyboard('rent{Enter}');
  await expect.element(page.getByText('Two lab reports this week.')).toBeVisible();
  expect(asked).toMatchObject([{question: 'rent', context: {page: 'inbox'}}]);
});

test('the phone: Back on a sheet nothing was asked in leaves no conversation, and the round button comes back', async () => {
  await page.viewport(390, 844);
  await render(<div className="main" style={{position: 'relative', height: 844}}><PhoneAlfred route={INBOX} /></div>);
  await page.getByRole('button', {name: 'Ask Alfred'}).click();
  await page.getByRole('button', {name: 'Inbox'}).click();
  expect(alfredThread()).toBeNull();
  await expect.element(page.getByRole('button', {name: 'Ask Alfred'})).toBeVisible();
});

test('the phone: with a chat open, the pill in the button\'s place, counting the chats when there\'s more than one', async () => {
  await page.viewport(390, 844);
  startAlfred({kind: 'page', context: {page: 'inbox'}}, 'rent');
  await render(<div className="main" style={{position: 'relative', height: 844}}><PhoneAlfred route={INBOX} /></div>);
  await expect.element(page.getByRole('button', {name: 'Open Alfred', exact: true})).toBeVisible();
  expect(page.getByRole('button', {name: 'Ask Alfred'}).query()).toBeNull();
  syncTabs({tabs: [tabOf(3), tabOf(4)]});
  await expect.element(page.getByRole('button', {name: 'Open Alfred, 3 chats open'})).toBeVisible();
});

test('the phone: until the server\'s tabs come, neither the button nor the pill shows', async () => {
  await page.viewport(390, 844);
  resetAlfred();
  await render(<div className="main" style={{position: 'relative', height: 844}}><PhoneAlfred route={INBOX} /></div>);
  expect(page.getByRole('button', {name: /Alfred/}).query()).toBeNull();
  syncTabs({tabs: [tabOf(3)]});
  await expect.element(page.getByRole('button', {name: 'Open Alfred'})).toBeVisible();
});

test('the phone\'s sheet: "Alfred ▾" lists the open chats, the selected one checked, New chat at the top and All chats; a chat\'s × closes its tab and the menu stays', async () => {
  await page.viewport(390, 844);
  syncTabs({tabs: [tabOf(3), tabOf(4), tabOf(5)]});
  await render(<div className="main" style={{position: 'relative', height: 844}}><PhoneAlfred route={INBOX} /></div>);
  await page.getByRole('button', {name: 'Open Alfred, 3 chats open'}).click();
  await expect.element(page.getByText('Answer 5.')).toBeVisible();
  await page.getByRole('button', {name: 'Alfred', exact: true}).click();
  const menu = page.getByRole('menu', {name: 'Alfred'});
  const rows = () => [...menu.element().querySelectorAll('[role^="menuitem"]')].map(row => `${row.textContent}${row.getAttribute('aria-checked') === 'true' ? ' ✓' : ''}`);
  expect(rows()).toEqual(['New chat', 'Chat 3', 'Chat 4', 'Chat 5 ✓', 'All chats']);

  // Closing the selected one: its neighbour is shown, and the menu stays open.
  await menu.getByRole('button', {name: 'Close Chat 5'}).click();
  expect(rows()).toEqual(['New chat', 'Chat 3', 'Chat 4 ✓', 'All chats']);
  expect(tabsSent).toEqual(['DELETE /alfred/tabs/5']);
  await menu.getByRole('menuitemradio', {name: 'Chat 3'}).click();
  await expect.element(page.getByText('Answer 3.')).toBeVisible();
  expect(page.getByRole('menu').query()).toBeNull();
});

test('the phone\'s sheet: New chat opens one empty tab, the field ready; again, it\'s the same one, never listed as a chat; Esc closes the menu before the sheet', async () => {
  await page.viewport(390, 844);
  syncTabs({tabs: [tabOf(3)]});
  await render(<div className="main" style={{position: 'relative', height: 844}}><PhoneAlfred route={INBOX} /></div>);
  await page.getByRole('button', {name: 'Open Alfred'}).click();
  for (let round = 0; round < 2; round += 1) {
    await page.getByRole('button', {name: 'Alfred', exact: true}).click();
    await page.getByRole('menuitem', {name: 'New chat'}).click();
    await expect.element(page.getByRole('textbox', {name: 'Ask a follow-up'})).toHaveAttribute('placeholder', 'Ask about your mail or calendar…');
  }
  await page.getByRole('button', {name: 'Alfred', exact: true}).click();
  const menu = page.getByRole('menu', {name: 'Alfred'});
  expect([...menu.element().querySelectorAll('[role^="menuitem"]')].map(row => row.textContent)).toEqual(['New chat', 'Chat 3', 'All chats']);
  await userEvent.keyboard('{Escape}');
  expect(page.getByRole('menu').query()).toBeNull();
  await expect.element(page.getByRole('dialog', {name: 'Alfred'})).toBeVisible();
});

// Where neither the round button nor the pill shows: while Select's bar has the tabs' place, and on Settings.
const NOOP = () => {};
const SELECT = {count: 1, done: true, pin: true, read: true, on: {done: NOOP, pin: NOOP, read: NOOP, trash: NOOP}};
test.for([
  {where: 'during Select', route: INBOX, select: true},
  {where: 'on Settings', route: {page: 'settings', section: 'notifications'} as Route, select: false},
])('the phone: neither the button nor the pill shows $where', async ({route, select}) => {
  await page.viewport(390, 844);
  if (select) showSelectBar(SELECT);
  await render(<div className="main" style={{position: 'relative', height: 844}}><PhoneAlfred route={route} /></div>);
  expect(page.getByRole('button', {name: 'Ask Alfred'}).query()).toBeNull();
  startAlfred({kind: 'page', context: {page: route.page}}, 'rent');
  await expect.poll(() => alfredThread()?.turns.length).toBe(1);
  expect(page.getByRole('button', {name: 'Open Alfred'}).query()).toBeNull();
});
