// Alfred's page's widgets: a chat open on the page is the same thread as the window's tab, the window
// stepping aside while the page shows and coming back on the chat last read there, opened as a tab;
// Archive closing a chat's tab and its Undo opening it again; a chat's row, with its open-tab ring;
// a search's words highlighted in a row's name and snippet; the new chat pane (its field, the
// check-ins it lists, a missing key); the page's keys (Esc out of an open chat once whatever is open
// over it has taken its own, the letters quiet while Change time is open, no caret on arriving, New
// chat's field ready);
// ⌘F on the page (the shell's key, App.tsx, as selectSearch takes it): Search chats with
// no chat open, the open chat with one and again Search chats, its field dimming the page around it, Esc ending find before
// it leaves the chat, another chat opened ending it, a rename followed; the window put away by its ×
// coming back as the page is left on a chat; and a check-in's editor (a time past refused, Save
// sending only what changed, Delete held for its Undo). The server is faked at fetch. What a chat's
// find reads is findInChat.test.tsx's.
import type {AnswerCheckInOut, AnswerOut, ChatRowOut, CheckInOut, ConversationOut} from '@setpoint/shared';
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {clearCache} from '../../src/api/client.ts';
import {AlfredDay} from '../../src/app/alfred/AlfredDay.tsx';
import {AlfredPage, ChatRow, OpenChat} from '../../src/app/alfred/AlfredPage.tsx';
import type {AlfredRoute} from '../../src/app/alfred/chats.ts';
import {currentRoute, navigate, useRoute} from '../../src/app/router.ts';
import {CheckInEditor} from '../../src/app/alfred/CheckInEditor.tsx';
import {PhoneAlfredPage} from '../../src/app/alfred/PhoneAlfredPage.tsx';
import '../../src/app/alfred/alfred.css';
import {AlfredWindow} from '../../src/app/search/AlfredWindow.tsx';
import {closeFind, dimScope, findState, setFindFocused} from '../../src/app/search/find.ts';
import {selectSearch} from '../../src/app/search/Search.tsx';
import {findableOpen, findScope} from '../../src/logic/find.ts';
import {alfredThread, resetAlfred, syncTabs, useAlfredPage} from '../../src/app/search/alfred.ts';
import {dismissToast} from '../../src/app/toast.ts';
import {ToastPill} from '../../src/app/ToastPill.tsx';

const NOW = Date.parse(SEED_NOW);
const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});

const turn = (question: string, answer: string): AnswerOut => ({
  conversation_id: 5, turn_id: 1, at: SEED_NOW, question, answer, emphasis: [], sources: [], items: [], applications: [], searched: [], proposals: [], fixes: [], trail: [], stopped: false,
});
const chat = (id: number, name: string, answer: string): ConversationOut => ({
  conversation_id: id, name, message_id: null, created_at: SEED_NOW, touched_at: SEED_NOW, archived_at: null, ended: false,
  turns: [{...turn(`About ${name}?`, answer), conversation_id: id, turn_id: id}], check_in: null, ran: [], answering: null,
});
const checkIn = (fields: Partial<CheckInOut> = {}): CheckInOut => ({
  check_in_id: 2, title: 'Parkside’s confirmation', what: 'Has Parkside confirmed the signed renewal?', asked: 'Check Monday that Parkside has it',
  asked_at: '2026-10-06T21:20:00.000Z', note: 'Sign by Oct 31.', due_at: '2026-10-12T16:00:00.000Z', status: 'upcoming', closed_as: null, ran_at: null, closed_at: null,
  finding: null, result: null, error: null, chat: {conversation_id: 3, name: 'Lease renewal', archived: false}, run: null, sources: [], items: [], runs: [], condition: [], held: false, mark_done: null, set_from: null, ...fields,
});

let sent: {method: string; path: string; body: unknown}[] = [];
// The chats archived on the fake server.
let archived = new Set<number>();
let keys = true;
let checkIns: {ready: CheckInOut[]; upcoming: CheckInOut[]; earlier: CheckInOut[]} = {ready: [], upcoming: [], earlier: []};
// The chat whose turn set up a check-in, its card with Change time.
let carded: number | null = null;
const cardOf = (id: number): AnswerCheckInOut => ({turn_id: id, index: 0, check_in_id: 2, what: 'Has Parkside confirmed the signed renewal?', due_at: '2026-10-12T16:00:00.000Z', check_in: checkIn(), gone: null});

beforeEach(() => {
  sent = [];
  archived = new Set();
  keys = true;
  checkIns = {ready: [], upcoming: [], earlier: []};
  carded = null;
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    const path = url.pathname.replace(/^\/api/, '');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      sent.push({method, path, body: init?.body ? JSON.parse(String(init.body)) : null});
      const archiving = /^\/alfred\/conversations\/(\d+)\/(archive|unarchive)$/.exec(path);
      if (archiving?.[2] === 'archive') archived.add(Number(archiving[1]));
      else if (archiving) archived.delete(Number(archiving[1]));
      return path.startsWith('/alfred/check-ins/') && method === 'PATCH' ? json(checkIn()) : new Response(null, {status: 204});
    }
    const conversation = /^\/alfred\/conversations\/(\d+)$/.exec(path);
    if (conversation) {
      const id = Number(conversation[1]);
      const read = chat(id, `Chat ${id}`, `Answer ${id}.`);
      if (id === carded) read.turns = read.turns.map(one => ({...one, check_ins: [cardOf(id)]}));
      return json({...read, archived_at: archived.has(id) ? SEED_NOW : null});
    }
    const card = /^\/alfred\/turns\/(\d+)\/check-ins\/0$/.exec(path);
    if (card) return json(cardOf(Number(card[1])));
    if (path === '/alfred/chats') return json({chats: [5, 6].map(id => row({conversation_id: id, name: `Chat ${id}`, last_answer: `Answer ${id}.`})), archived: 0});
    if (path === '/alfred/check-ins') return json(checkIns);
    if (path === '/settings') return json({alfred: {archive_after_days: 30}});
    if (path === '/accounts') return json([]);
    if (path === '/ai') return json({keys: {anthropic: keys}, models: [], defaults: {}});
    return json({});
  });
});
afterEach(() => {
  vi.useRealTimers();
  closeFind();
  setFindFocused(false);
  resetAlfred();
  dismissToast();
  clearCache();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

/** Alfred's page while mounted, showing one chat. */
function Page({id}: {id: number}) {
  useAlfredPage();
  return <section aria-label="Page" className="pane alf-pane"><OpenChat conversationId={id} /></section>;
}

function Shell({show}: {show: number | null}) {
  return (
    <div className="app" style={{position: 'relative', width: 1200, height: 800}}>
      <main className="main" style={{position: 'relative', height: 800}}>
        {show !== null && <Page id={show} />}
        <AlfredWindow />
        <ToastPill />
      </main>
    </div>
  );
}

const windowed = () => page.getByRole('region', {name: 'Alfred\'s window'});
const onPage = () => page.getByRole('region', {name: 'Page'});

const tabOf = (id: number) => ({conversation_id: id, name: `Chat ${id}`, message_id: null, turns: 1, asking: null, pause_id: null});

test('the page claims the chats: the window steps aside while it shows, and comes back on the chat last read there, opened as a tab', async () => {
  // The window has chat 5 as a tab, from the server's list (it comes folded).
  const screen = await render(<Shell show={null} />);
  syncTabs({tabs: [tabOf(5)]});
  await userEvent.click(windowed().getByRole('button', {name: 'Open the window'}));
  await expect.element(windowed().getByText('Answer 5.')).toBeVisible();

  // The page opens the same chat: one thread, shown there, not in the window.
  await screen.rerender(<Shell show={5} />);
  await expect.element(onPage().getByText('Answer 5.')).toBeVisible();
  await expect.element(windowed()).not.toBeInTheDocument();
  const thread = alfredThread();

  // Reading another chat there, then leaving: the window is back, on that chat.
  await screen.rerender(<Shell show={6} />);
  await expect.element(onPage().getByText('Answer 6.')).toBeVisible();
  expect(alfredThread()).toBe(thread);
  await screen.rerender(<Shell show={null} />);
  await expect.element(windowed().getByText('Answer 6.')).toBeVisible();
  expect(alfredThread()?.conversation).toBe(6);
  await expect.element(windowed().getByRole('tab', {name: 'Chat 6'})).toHaveAttribute('aria-selected', 'true');
  await expect.element(windowed().getByRole('tab', {name: 'Chat 5'})).toBeVisible();
  expect(sent).toEqual([{method: 'POST', path: '/alfred/tabs', body: {conversation_id: 6}}]);
  // This device remembers it as its selected tab.
  expect(localStorage.getItem('alfred.tab')).toBe('6');
});

test('archiving a chat closes its tab, and Undo opens it again', async () => {
  const screen = await render(<Shell show={null} />);
  syncTabs({tabs: [tabOf(5), tabOf(7)]});
  await screen.rerender(<Shell show={5} />);
  await expect.element(onPage().getByText('Answer 5.')).toBeVisible();
  await userEvent.click(onPage().getByRole('button', {name: 'Archive'}));
  await expect.element(page.getByText('Archived', {exact: true})).toBeVisible();
  await screen.rerender(<Shell show={null} />);
  await expect.element(windowed().getByRole('tab', {name: 'Chat 7'})).toBeVisible();
  await expect.element(windowed().getByRole('tab', {name: 'Chat 5'})).not.toBeInTheDocument();

  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.element(windowed().getByRole('tab', {name: 'Chat 5'})).toBeVisible();
  expect(sent).toEqual([
    {method: 'POST', path: '/alfred/conversations/5/archive', body: null},
    {method: 'POST', path: '/alfred/conversations/5/unarchive', body: null},
    {method: 'POST', path: '/alfred/tabs', body: {conversation_id: 5}},
  ]);
});

const row = (fields: Partial<ChatRowOut> = {}): ChatRowOut => ({
  conversation_id: 3, name: 'Lease renewal', touched_at: SEED_NOW, last_answer: 'By Oct 31, 2026.', archived_at: null, ready: false, waiting: null, match: null, tab: false, answering: false, paused: null, ...fields,
});

test.each([
  ['its name and last answer', row(), {unread: false, text: ['Lease renewal', 'By Oct 31, 2026.']}],
  ['a result waiting to be read: unread', row({ready: true}), {unread: true, text: ['Lease renewal']}],
  ['a waiting check-in: its clock and time', row({waiting: '2026-10-12T16:00:00.000Z'}), {unread: false, text: ['Mon 9:00 AM']}],
  ['nothing found yet', row({last_answer: null}), {unread: false, text: ['Couldn’t find that in your mail or calendar']}],
  ['Alfred waiting for the user\'s Allow or Deny: the hand, and what he wants in place of the last answer', row({answering: true, paused: 'Search your mail for “lease renewal”'}),
    {unread: false, text: ['Waiting for you', 'Search your mail for “lease renewal”'], absent: ['By Oct 31, 2026.']}],
  ['a new chat answering, nothing said yet', row({last_answer: null, answering: true}), {unread: false, text: ['Alfred is answering…'], absent: ['Waiting for you', 'Couldn’t find']}],
  ['open as a tab in Alfred\'s window: its ring', row({tab: true}), {unread: false, text: ['Lease renewal'], ring: true}],
  ['a search\'s match, every word highlighted in its name and snippet, Archived tagged', row({archived_at: SEED_NOW, match: {text: 'Sign the lease renewal by Oct 31, the lease says', start: 9, end: 14}}),
    {unread: false, text: ['Archived', 'Sign the lease renewal by Oct 31'], query: 'lease oct', marks: {name: ['Lease'], snippet: ['lease', 'Oct', 'lease']}}],
  ['a search\'s words side by side, one mark', row({match: {text: 'When do I sign the lease renewal?', start: 19, end: 24}}),
    {unread: false, text: ['Lease renewal'], query: 'renewal lease', marks: {name: ['Lease renewal'], snippet: ['lease renewal']}}],
])('a chat\'s row: %s', async (_, chatRow, {unread, text, absent = [], query = '', marks, ring = false}: {unread: boolean; text: string[]; absent?: string[]; query?: string; marks?: {name: string[]; snippet: string[]}; ring?: boolean}) => {
  const open = vi.fn();
  await render(<div className="list alf-chats"><ChatRow chat={chatRow} open={false} now={NOW} timeZone={SEED_TIME_ZONE} query={query} onOpen={open} /></div>);
  const element = document.querySelector('.alf-chat')!;
  expect(element.classList.contains('unread')).toBe(unread);
  for (const one of text) expect(element.textContent).toContain(one);
  for (const one of absent) expect(element.textContent).not.toContain(one);
  const marked = (part: string) => [...element.querySelectorAll(`${part} mark.hl`)].map(mark => mark.textContent);
  expect(marked('.l1 .from')).toEqual(marks?.name ?? []);
  expect(marked('.l2')).toEqual(marks?.snippet ?? []);
  expect(page.getByRole('img', {name: 'Open as a tab'}).query() !== null).toBe(ring);
  await userEvent.click(page.getByRole('button', {name: /Lease renewal/}));
  expect(open).toHaveBeenCalledOnce();
});

test('the new chat pane asks from its field, lists what\'s ready and coming up, and says when there\'s no key', async () => {
  checkIns = {
    ready: [checkIn({check_in_id: 1, status: 'ready', finding: 'Contoso Coffee hasn’t replied.', ran_at: SEED_NOW, run: {conversation_id: 2, name: 'Check-in · Contoso Coffee’s reply', archived: false}})],
    upcoming: [checkIn()],
    earlier: [],
  };
  const asked = vi.fn();
  const screen = await render(<div className="content" style={{height: 700}}><AlfredDay onAsk={asked} /></div>);
  await expect.element(page.getByRole('region', {name: 'Ready to read'}).getByText('Contoso Coffee hasn’t replied.')).toBeVisible();
  await expect.element(page.getByRole('region', {name: 'Coming up'}).getByText('Has Parkside confirmed the signed renewal?')).toBeVisible();
  await expect.element(page.getByText('Chats are kept until you delete them, and archived after 30 days untouched')).toBeVisible();
  await expect.element(page.getByRole('button', {name: 'Ask', exact: true})).toBeDisabled();
  await userEvent.type(page.getByLabelText('Ask Alfred'), 'When is dinner?{Enter}');
  expect(asked).toHaveBeenCalledWith('When is dinner?');
  await expect.element(page.getByLabelText('Ask Alfred')).toHaveValue('');
  await screen.unmount();

  keys = false;
  checkIns = {ready: [], upcoming: [], earlier: []};
  clearCache();
  await render(<div className="content" style={{height: 700}}><AlfredDay onAsk={asked} /></div>);
  await expect.element(page.getByText('No check-ins waiting')).toBeVisible();
  await expect.element(page.getByRole('button', {name: 'Something needs attention'})).toBeVisible();
});

test('the new chat pane leaves out a check-in on hold, its task done; with only that one, none are waiting', async () => {
  const held = checkIn({check_in_id: 4, what: 'Have you called the landlord?', condition: [{item_id: 16, title: 'Call the landlord', day: null, done: true}], held: true});
  checkIns = {ready: [], upcoming: [checkIn(), held], earlier: []};
  const screen = await render(<div className="content" style={{height: 700}}><AlfredDay onAsk={vi.fn()} /></div>);
  await expect.element(page.getByRole('region', {name: 'Coming up'}).getByText('Has Parkside confirmed the signed renewal?')).toBeVisible();
  expect(page.getByText('Have you called the landlord?').elements()).toEqual([]);
  await screen.unmount();

  checkIns = {ready: [], upcoming: [held], earlier: []};
  clearCache();
  await render(<div className="content" style={{height: 700}}><AlfredDay onAsk={vi.fn()} /></div>);
  await expect.element(page.getByText('No check-ins waiting')).toBeVisible();
});

test('the new chat pane: a Ready reminder\'s row shows its words, names no chat, and opens Check-ins', async () => {
  checkIns = {ready: [checkIn({check_in_id: 6, what: 'Call the dentist', status: 'ready', ran_at: SEED_NOW, set_from: 'reminder'})], upcoming: [], earlier: []};
  await render(<div className="content" style={{height: 700}}><AlfredDay onAsk={vi.fn()} /></div>);
  const row = page.getByRole('region', {name: 'Ready to read'}).getByRole('button', {name: /Call the dentist/});
  await expect.element(row).toBeVisible();
  expect(row.getByText('Lease renewal').elements()).toEqual([]);
  await userEvent.click(row);
  expect(window.location.pathname).toBe('/alfred/check-ins');
});

test('the editor refuses a time already past, and Save sends only what changed', async () => {
  // The seed's clock (Wed Oct 7, 9:12 AM), running on with the real one.
  vi.useFakeTimers({shouldAdvanceTime: true});
  vi.setSystemTime(NOW);
  const closed = vi.fn();
  await render(<div className="content" style={{height: 700}}><CheckInEditor checkIn={checkIn()} onClose={closed} /><ToastPill /></div>);
  await expect.element(page.getByLabelText('What Alfred will check')).toHaveValue('Has Parkside confirmed the signed renewal?');
  // Today at 8:00 AM, before the seed's 9:12.
  const day = page.getByLabelText('Day');
  const time = page.getByLabelText('Time');
  await userEvent.clear(day);
  await userEvent.type(day, 'today{Enter}');
  await userEvent.clear(time);
  await userEvent.type(time, '8a{Enter}');
  await expect.element(page.getByRole('alert')).toHaveTextContent('Pick a time still to come');
  await expect.element(page.getByRole('button', {name: /Save/})).toBeDisabled();
  await userEvent.clear(day);
  await userEvent.type(day, 'oct 12{Enter}');
  await userEvent.clear(time);
  await userEvent.type(time, '9a{Enter}');
  await userEvent.clear(page.getByLabelText('What Alfred will check'));
  await userEvent.type(page.getByLabelText('What Alfred will check'), 'Has Parkside replied?');
  await userEvent.click(page.getByRole('button', {name: /Save/}));
  await expect.poll(() => sent).toEqual([{method: 'PATCH', path: '/alfred/check-ins/2', body: {what: 'Has Parkside replied?'}}]);
  await expect.poll(() => closed.mock.calls.length).toBe(1);
});

test('Delete takes the check-in off at once and holds it for the toast\'s Undo; once the toast goes it\'s deleted', async () => {
  const closed = vi.fn();
  const screen = await render(<div className="content" style={{height: 700}}><CheckInEditor checkIn={checkIn()} onClose={closed} /><ToastPill /></div>);
  await userEvent.click(page.getByRole('button', {name: 'Delete check-in'}));
  expect(closed).toHaveBeenCalledOnce();
  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  expect(sent).toEqual([]);

  await screen.rerender(<div className="content" style={{height: 700}}><CheckInEditor key="again" checkIn={checkIn()} onClose={closed} /><ToastPill /></div>);
  await userEvent.click(page.getByRole('button', {name: 'Delete check-in'}));
  await expect.element(page.getByText('Deleted check-in')).toBeVisible();
  dismissToast();
  await expect.poll(() => sent).toEqual([{method: 'DELETE', path: '/alfred/check-ins/2', body: null}]);
});

/** Alfred's page as the app has it: on the route in the address bar, following navigate(). */
function Routed() {
  const route = useRoute();
  return route.page === 'alfred' ? <AlfredPage route={route as AlfredRoute} /> : null;
}

const pathname = () => window.location.pathname;

test('on the page, Esc with a chat open goes back to Alfred\'s day, once the field, the rename field or Change time open over it has taken its own', async () => {
  carded = 5;
  window.history.replaceState(null, '', '/alfred/5');
  await render(<Routed />);
  await expect.element(page.getByRole('region', {name: 'Chat'}).getByText('Answer 5.')).toBeVisible();

  // In the follow-up field, the first Esc leaves the field.
  const followUp = page.getByLabelText('Ask a follow-up');
  await userEvent.click(followUp);
  await userEvent.keyboard('{Escape}');
  await expect.element(followUp).not.toHaveFocus();
  expect(pathname()).toBe('/alfred/5');

  // Rename's field: Esc keeps the old name, and the chat stays open.
  await userEvent.click(page.getByRole('button', {name: 'Rename'}));
  await expect.element(page.getByLabelText('Chat name')).toBeVisible();
  await userEvent.keyboard('{Escape}');
  await expect.element(page.getByLabelText('Chat name')).not.toBeInTheDocument();
  expect(pathname()).toBe('/alfred/5');

  // Change time's editor: Esc puts it away, and the chat stays open.
  await userEvent.click(page.getByRole('button', {name: 'Change time'}));
  await expect.element(page.getByRole('button', {name: 'Save'})).toBeVisible();
  (document.activeElement as HTMLElement | null)?.blur();
  await userEvent.keyboard('{Escape}');
  await expect.element(page.getByRole('button', {name: 'Change time'})).toBeVisible();
  expect(pathname()).toBe('/alfred/5');

  // Nothing open over it: Esc leaves the chat for Alfred's day, the caret left alone.
  await userEvent.keyboard('{Escape}');
  await expect.poll(pathname).toBe('/alfred');
  await expect.element(page.getByLabelText('Ask Alfred')).toBeVisible();
  await expect.element(page.getByLabelText('Ask Alfred')).not.toHaveFocus();
});

test('on the page, the letters stay quiet while Change time is open over the chat, its buttons having the keys', async () => {
  carded = 5;
  window.history.replaceState(null, '', '/alfred/5');
  await render(<><Routed /><ToastPill /></>);
  await expect.element(page.getByRole('region', {name: 'Chat', exact: true}).getByText('Answer 5.')).toBeVisible();
  await userEvent.click(page.getByRole('button', {name: 'Change time'}));
  await expect.element(page.getByRole('button', {name: 'Save'})).toBeVisible();
  page.getByRole('button', {name: 'Cancel', exact: true}).element().focus();
  await userEvent.keyboard('ear');
  expect(pathname()).toBe('/alfred/5');
  await expect.element(page.getByLabelText('Chat name')).not.toBeInTheDocument();
  expect(page.getByText('Deleted Chat 5').query()).toBeNull();
  expect(sent).toEqual([]);
});

test('arriving on the page leaves the caret alone, and New chat gives its field the keys', async () => {
  window.history.replaceState(null, '', '/alfred');
  await render(<Routed />);
  await expect.element(page.getByLabelText('Ask Alfred')).toBeVisible();
  await expect.element(page.getByRole('button', {name: /Chat 6/})).toBeVisible();
  expect(document.activeElement).toBe(document.body);

  await userEvent.click(page.getByRole('button', {name: /Chat 5/}));
  await expect.element(page.getByRole('region', {name: 'Chat'}).getByText('Answer 5.')).toBeVisible();
  expect(document.activeElement).not.toBe(page.getByLabelText('Ask a follow-up').element());

  await userEvent.click(page.getByRole('button', {name: 'New chat'}));
  await expect.poll(pathname).toBe('/alfred');
  await expect.element(page.getByLabelText('Ask Alfred')).toHaveFocus();
});

test('the window put away by its × stays away while the page shows, and comes back as the page is left on a chat', async () => {
  const screen = await render(<Shell show={null} />);
  syncTabs({tabs: [tabOf(5)]});
  await userEvent.click(windowed().getByRole('button', {name: 'Open the window'}));
  await userEvent.click(windowed().getByRole('button', {name: 'Close the window'}));
  await expect.element(windowed()).not.toBeInTheDocument();
  await screen.rerender(<Shell show={6} />);
  await expect.element(onPage().getByText('Answer 6.')).toBeVisible();
  await screen.rerender(<Shell show={null} />);
  await expect.element(windowed().getByRole('tab', {name: 'Chat 6'})).toHaveAttribute('aria-selected', 'true');
  expect(localStorage.getItem('alfred.window.hidden')).toBeNull();
});

/** The shell's ⌘F on the page as it is (App.tsx). */
const press = () => {
  const here = currentRoute();
  return selectSearch(findScope(here.page, findableOpen(here), dimScope(findState())));
};
const findField = (name: string) => page.getByRole('textbox', {name});
const count = () => document.querySelector('.hd .search .find-count')?.textContent ?? null;
const selectedWords = () => {
  const input = document.querySelector<HTMLInputElement>('.hd .search input')!;
  return input.value.slice(input.selectionStart!, input.selectionEnd!);
};

test('⌘F with no chat open takes Search chats; with a chat open it searches that chat, its field dimming the page around it, and again in the field it switches to the chats and back, find staying open', async () => {
  window.history.replaceState(null, '', '/alfred');
  await render(<Routed />);
  await expect.element(page.getByRole('button', {name: /Chat 6/})).toBeVisible();
  expect(press()).toBe(true);
  await expect.element(findField('Search chats')).toHaveFocus();
  expect(dimScope(findState())).toBe('page');
  await userEvent.keyboard('{Escape}');

  await userEvent.click(page.getByRole('button', {name: /Chat 5/}));
  await expect.element(page.getByRole('region', {name: 'Chat'}).getByText('Answer 5.')).toBeVisible();
  expect(press()).toBe(true);
  await expect.element(findField('Search Chat 5')).toHaveFocus();
  expect(dimScope(findState())).toBe('email');
  await userEvent.keyboard('answer');
  await expect.poll(count).toBe('1 of 1');

  // Again in the field: the chats' search, find staying open under it.
  expect(press()).toBe(true);
  await expect.element(findField('Search chats')).toHaveFocus();
  expect(findState().open?.id).toBe(5);
  expect(dimScope(findState())).toBe('page');
  expect(count()).toBeNull();
  await userEvent.keyboard('chat');

  // And back: find's words, selected, with their count, then the chats' the same.
  expect(press()).toBe(true);
  await expect.element(findField('Search Chat 5')).toHaveFocus();
  expect(dimScope(findState())).toBe('email');
  expect(selectedWords()).toBe('answer');
  expect(count()).toBe('1 of 1');
  expect(press()).toBe(true);
  await expect.element(findField('Search chats')).toHaveFocus();
  expect(selectedWords()).toBe('chat');

  // Out of the field, it shows find again, and ⌘F goes to the chat.
  (document.activeElement as HTMLElement).blur();
  await expect.element(findField('Search Chat 5')).not.toHaveFocus();
  expect(press()).toBe(true);
  await expect.element(findField('Search Chat 5')).toHaveFocus();
  expect(dimScope(findState())).toBe('email');
});

test('with find open in a chat, Esc ends find first and the next leaves the chat; the follow-up field and the rename field take theirs', async () => {
  window.history.replaceState(null, '', '/alfred/5');
  await render(<Routed />);
  await expect.element(page.getByRole('region', {name: 'Chat'}).getByText('Answer 5.')).toBeVisible();

  // In its field, Esc ends find and leaves the field.
  press();
  await userEvent.keyboard('answer');
  await expect.poll(count).toBe('1 of 1');
  await userEvent.keyboard('{Escape}');
  expect(findState().open).toBeNull();
  await expect.element(findField('Search chats')).not.toHaveFocus();
  expect(pathname()).toBe('/alfred/5');

  // With the keys elsewhere, the follow-up field's Esc leaves the field, find staying open.
  press();
  await userEvent.keyboard('answer');
  await userEvent.click(page.getByLabelText('Ask a follow-up'));
  await userEvent.keyboard('{Escape}');
  await expect.element(page.getByLabelText('Ask a follow-up')).not.toHaveFocus();
  expect(count()).toBe('1 of 1');

  // The rename field's Esc keeps the old name, find staying open.
  await userEvent.click(page.getByRole('button', {name: 'Rename'}));
  await expect.element(page.getByLabelText('Chat name')).toHaveFocus();
  await userEvent.keyboard('{Escape}');
  await expect.element(page.getByLabelText('Chat name')).not.toBeInTheDocument();
  expect(count()).toBe('1 of 1');
  expect(pathname()).toBe('/alfred/5');

  // Then Esc ends find, and the next leaves the chat.
  await userEvent.keyboard('{Escape}');
  expect(findState().open).toBeNull();
  expect(pathname()).toBe('/alfred/5');
  await userEvent.keyboard('{Escape}');
  await expect.poll(pathname).toBe('/alfred');
});

test('another chat opened ends find in the last one, and a chat renamed while it\'s searched is named so', async () => {
  window.history.replaceState(null, '', '/alfred/5');
  await render(<Routed />);
  await expect.element(page.getByRole('region', {name: 'Chat'}).getByText('Answer 5.')).toBeVisible();
  press();
  await userEvent.keyboard('answer');
  await expect.poll(count).toBe('1 of 1');
  await userEvent.click(page.getByRole('button', {name: /Chat 6/}));
  await expect.element(page.getByRole('region', {name: 'Chat'}).getByText('Answer 6.')).toBeVisible();
  expect(findState().open).toBeNull();
  await expect.element(findField('Search chats')).toBeVisible();

  press();
  await expect.element(findField('Search Chat 6')).toHaveFocus();
  await userEvent.keyboard('answer');
  await userEvent.click(page.getByRole('button', {name: 'Rename'}));
  await userEvent.clear(page.getByLabelText('Chat name'));
  await userEvent.type(page.getByLabelText('Chat name'), 'Dinner plans{Enter}');
  await expect.element(findField('Search Dinner plans')).toBeVisible();
  expect(count()).toBe('1 of 1');
});

// The phone's, last: their viewport stays for the rest of the file.
test('the phone\'s editor: its day and time are iOS\'s own pickers, refusing a time already past; Save sends the time picked', async () => {
  vi.useFakeTimers({shouldAdvanceTime: true});
  vi.setSystemTime(NOW);
  await page.viewport(390, 844);
  const closed = vi.fn();
  await render(<CheckInEditor checkIn={checkIn()} sheet onClose={closed} />);
  const day = page.getByLabelText('Day');
  const time = page.getByLabelText('Time');
  await expect.element(day).toHaveAttribute('type', 'date');
  await expect.element(day).toHaveValue('2026-10-12');
  await expect.element(time).toHaveAttribute('type', 'time');
  await expect.element(time).toHaveValue('09:00');
  // Today at 8:00 AM, before the seed's 9:12.
  await userEvent.fill(day, '2026-10-07');
  await userEvent.fill(time, '08:00');
  await expect.element(page.getByRole('alert')).toHaveTextContent('Pick a time still to come');
  await expect.element(page.getByRole('button', {name: 'Save'})).toBeDisabled();
  await userEvent.fill(day, '2026-10-13');
  await userEvent.fill(time, '15:30');
  await expect.element(page.getByText('Tue, Oct 13')).toBeVisible();
  await expect.element(page.getByText('3:30 PM')).toBeVisible();
  await userEvent.click(page.getByRole('button', {name: 'Save'}));
  await expect.poll(() => sent).toEqual([{method: 'PATCH', path: '/alfred/check-ins/2', body: {due_at: '2026-10-13T22:30:00.000Z'}}]);
});

/** The phone's Alfred page on the route in the address bar, following navigate(). */
function PhoneRouted() {
  const route = useRoute();
  return route.page === 'alfred' ? <PhoneAlfredPage route={route as AlfredRoute} /> : null;
}

test('the phone: a chat opened from Check-ins has ‹ Check-ins, back to them; one opened from Chats keeps ‹ Chats', async () => {
  await page.viewport(390, 844);
  checkIns = {ready: [], upcoming: [], earlier: [checkIn({status: 'closed', closed_as: 'read', ran_at: SEED_NOW, closed_at: SEED_NOW, finding: 'Not yet.', run: {conversation_id: 7, name: 'Check-in · Parkside', archived: false}})]};
  navigate({page: 'alfred', section: 'check-ins', open: null});
  await render(<PhoneRouted />);
  await userEvent.click(page.getByRole('group', {name: 'Earlier'}).getByRole('button'));
  await expect.poll(() => window.location.pathname).toBe('/alfred/7');
  await userEvent.click(page.getByRole('dialog').getByRole('button', {name: 'Check-ins'}));
  await expect.poll(() => window.location.pathname).toBe('/alfred/check-ins');
  await expect.element(page.getByRole('region', {name: 'Check-ins'})).toBeVisible();

  navigate({page: 'alfred', section: 'chats', open: null});
  await userEvent.click(page.getByRole('button', {name: /^Chat 5/}));
  await expect.poll(() => window.location.pathname).toBe('/alfred/5');
  await userEvent.click(page.getByRole('dialog').getByRole('button', {name: 'Chats'}));
  await expect.poll(() => window.location.pathname).toBe('/alfred');
});
