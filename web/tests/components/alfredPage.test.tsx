// Alfred's page's widgets: a chat open on the page is the same thread as the window's, the window
// stepping aside while the page shows and coming back on the chat last read there; a chat's row;
// the new chat pane (its field, the check-ins it lists, a missing key); and a check-in's editor (a
// time past refused, Save sending only what changed, Delete held for its Undo). The server is faked
// at fetch.
import type {AnswerOut, ChatRowOut, CheckInOut, ConversationOut} from '@setpoint/shared';
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {clearCache} from '../../src/api/client.ts';
import {AlfredDay} from '../../src/app/alfred/AlfredDay.tsx';
import {ChatRow, OpenChat} from '../../src/app/alfred/AlfredPage.tsx';
import {CheckInEditor} from '../../src/app/alfred/CheckInEditor.tsx';
import '../../src/app/alfred/alfred.css';
import {AlfredWindow} from '../../src/app/search/AlfredWindow.tsx';
import {alfredThread, resetAlfred, restoreAlfred, useAlfredPage} from '../../src/app/search/alfred.ts';
import {dismissToast} from '../../src/app/toast.ts';
import {ToastPill} from '../../src/app/ToastPill.tsx';

const NOW = Date.parse(SEED_NOW);
const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});

const turn = (question: string, answer: string): AnswerOut => ({
  conversation_id: 5, turn_id: 1, at: SEED_NOW, question, answer, emphasis: [], sources: [], items: [], applications: [], searched: [], proposals: [], fixes: [], trail: [], stopped: false,
});
const chat = (id: number, name: string, answer: string): ConversationOut => ({
  conversation_id: id, name, message_id: null, created_at: SEED_NOW, touched_at: SEED_NOW, archived_at: null, ended: false,
  turns: [{...turn(`About ${name}?`, answer), conversation_id: id, turn_id: id}], check_in: null, ran: [],
});
const checkIn = (fields: Partial<CheckInOut> = {}): CheckInOut => ({
  check_in_id: 2, title: 'Parkside’s confirmation', what: 'Has Parkside confirmed the signed renewal?', asked: 'Check Monday that Parkside has it',
  asked_at: '2026-10-06T21:20:00.000Z', note: 'Sign by Oct 31.', due_at: '2026-10-12T16:00:00.000Z', status: 'upcoming', closed_as: null, ran_at: null, closed_at: null,
  finding: null, error: null, chat: {conversation_id: 3, name: 'Lease renewal', archived: false}, run: null, sources: [], items: [], ...fields,
});

let sent: {method: string; path: string; body: unknown}[] = [];
let keys = true;
let checkIns: {ready: CheckInOut[]; upcoming: CheckInOut[]; earlier: CheckInOut[]} = {ready: [], upcoming: [], earlier: []};

beforeEach(() => {
  sent = [];
  keys = true;
  checkIns = {ready: [], upcoming: [], earlier: []};
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    const path = url.pathname.replace(/^\/api/, '');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      sent.push({method, path, body: init?.body ? JSON.parse(String(init.body)) : null});
      return path.startsWith('/alfred/check-ins/') && method === 'PATCH' ? json(checkIn()) : new Response(null, {status: 204});
    }
    const conversation = /^\/alfred\/conversations\/(\d+)$/.exec(path);
    if (conversation) return json(chat(Number(conversation[1]), `Chat ${conversation[1]}`, `Answer ${conversation[1]}.`));
    if (path === '/alfred/check-ins') return json(checkIns);
    if (path === '/settings') return json({alfred: {archive_after_days: 30}});
    if (path === '/accounts') return json([]);
    if (path === '/ai') return json({keys: {anthropic: keys}, models: [], defaults: {}});
    return json({});
  });
});
afterEach(() => {
  vi.useRealTimers();
  resetAlfred();
  dismissToast();
  clearCache();
  vi.restoreAllMocks();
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

test('the page claims the chats: the window steps aside while it shows, and comes back on the chat last read there', async () => {
  // The window has chat 5, read back after a reload.
  sessionStorage.setItem('alfred.thread', JSON.stringify({conversation: 5, origin: {kind: 'search'}}));
  const screen = await render(<Shell show={null} />);
  restoreAlfred();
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
  expect(JSON.parse(sessionStorage.getItem('alfred.thread')!)).toMatchObject({conversation: 6});
});

const row = (fields: Partial<ChatRowOut> = {}): ChatRowOut => ({
  conversation_id: 3, name: 'Lease renewal', touched_at: SEED_NOW, last_answer: 'By Oct 31, 2026.', archived_at: null, ready: false, waiting: null, match: null, ...fields,
});

test.each([
  ['its name and last answer', row(), {unread: false, text: ['Lease renewal', 'By Oct 31, 2026.']}],
  ['a result waiting to be read: unread', row({ready: true}), {unread: true, text: ['Lease renewal']}],
  ['a waiting check-in: its clock and time', row({waiting: '2026-10-12T16:00:00.000Z'}), {unread: false, text: ['Mon 9:00 AM']}],
  ['nothing found yet', row({last_answer: null}), {unread: false, text: ['Couldn’t find that in your mail or calendar']}],
  ['a search\'s match, its words bold, Archived tagged', row({archived_at: SEED_NOW, match: {text: 'Sign the lease by Oct 31', start: 9, end: 14}}), {unread: false, text: ['Archived', 'Sign the lease by Oct 31'], bold: 'lease'}],
])('a chat\'s row: %s', async (_, chatRow, {unread, text, bold}: {unread: boolean; text: string[]; bold?: string}) => {
  const open = vi.fn();
  await render(<div className="list alf-chats"><ChatRow chat={chatRow} open={false} now={NOW} timeZone={SEED_TIME_ZONE} searching={chatRow.match !== null} onOpen={open} /></div>);
  const element = document.querySelector('.alf-chat')!;
  expect(element.classList.contains('unread')).toBe(unread);
  for (const one of text) expect(element.textContent).toContain(one);
  if (bold) expect(element.querySelector('.l2 b')?.textContent).toBe(bold);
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
