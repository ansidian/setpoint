// Alfred's tabs in their store (search/alfred.ts) and his window's title bar: the selected tab inline
// where it was asked while that place is on screen, in Alfred's window otherwise, the same turns
// either way. A new question opens a new tab; several answer at once, each question belonging to
// its tab, and one landing while another is selected is marked. The bar's tabs select, close (×,
// a middle click, Esc), move with the keys, and + is New chat, one empty tab at most, Alfred's day in
// short with its field ready; folded, the tabs have no ×. The window's own × puts it away on this
// device, its tabs left open, until a tab is chosen here. The server's list brings tabs in (folded,
// a skeleton while each is read) and takes them away, and a tab whose chat grew elsewhere is read
// again. An answer to a tab since closed is dropped here (the server keeps
// it, and its tab closes there too). An archived chat is read-only. A tab's right-click menu has
// Close, Open on Alfred's page, Rename, Archive and Delete, with no keys, folded or not and while it
// answers; a tab with no chat yet has Close only. A question waiting at a pause on another screen
// (or before a reload) shows in its tab as the server has it, and a new chat asked here takes its id
// at its pause, so the list's tab for it is the same one. The server is faked at fetch,
// each answer held until the check lets it go.
import type {AnswerOut, AnsweringOut, ConversationOut, TabOut} from '@setpoint/shared';
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {heldAsk} from './askStream.ts';
import {clearCache} from '../../src/api/client.ts';
import {ContextMenu, closeContextMenu} from '../../src/app/ContextMenu.tsx';
import {AlfredWindow} from '../../src/app/search/AlfredWindow.tsx';
import {AnswerCard} from '../../src/app/search/AnswerCard.tsx';
import {alfredOf, alfredThread, closeAlfred, newTab, resetAlfred, selectTab, startAlfred, syncTabs, useAlfredThread, useClaim} from '../../src/app/search/alfred.ts';
import {dismissToast} from '../../src/app/toast.ts';
import {ToastPill} from '../../src/app/ToastPill.tsx';
import type {AlfredOrigin} from '../../src/app/search/alfred.ts';

const SEARCH: AlfredOrigin = {kind: 'search'};

const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});

// Each question sent, and its answer (or the server's refusal), held until the check lets it go.
// `stream` opens its stream, for events the check sends before the answer.
let asked: {question: string; conversation: number | null; tab: boolean; choice: boolean; ask: string; stream: () => ReturnType<typeof heldAsk>; answer: (text: string, fields?: Partial<AnswerOut>) => void; refuse: (code: string) => void}[] = [];
// Each ask id Stop was pressed for, and each tab opened or closed on the server.
let stops: string[] = [];
let tabsSent: string[] = [];
// What else the page asked the server to change.
let sent: string[] = [];
// An Allow or Deny the server refuses as already answered.
let pauseRefusal: string | null = null;
let turnIds = 0;
// Each chat's read, held until the check answers it.
let reads = new Map<number, (status: number, body: unknown) => void>();

beforeEach(() => {
  asked = [];
  stops = [];
  tabsSent = [];
  sent = [];
  pauseRefusal = null;
  reads = new Map();
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    if (url.pathname.endsWith('/alfred/ask')) {
      const body = JSON.parse(String(init?.body)) as {question: string; conversation_id?: number; ask_id: string; tab?: boolean; choice?: boolean};
      return new Promise<Response>(resolve => {
        let held: ReturnType<typeof heldAsk> | null = null;
        const stream = () => {
          if (!held) {
            held = heldAsk();
            resolve(held.response);
          }
          return held;
        };
        asked.push({
          question: body.question, conversation: body.conversation_id ?? null, tab: body.tab ?? false, choice: body.choice ?? false, ask: body.ask_id, stream,
          answer: (text, fields = {}) => {
            const open = stream();
            open.send({type: 'answer', answer: {conversation_id: body.conversation_id ?? 5, turn_id: ++turnIds, at: new Date().toISOString(), question: body.question, answer: text, emphasis: [], sources: [], items: [], applications: [], searched: [], proposals: [], fixes: [], trail: [], stopped: false, ...fields} satisfies AnswerOut});
            open.end();
          },
          refuse: code => resolve(new Response(JSON.stringify({error: {code, message: 'This chat is archived; unarchive it to ask more.'}}), {status: 409, headers: {'content-type': 'application/json'}})),
        });
      });
    }
    const stopped = /\/alfred\/asks\/([^/]+)\/stop$/.exec(url.pathname);
    if (stopped) {
      stops.push(stopped[1]!);
      return new Response(null, {status: 204});
    }
    if (url.pathname.includes('/alfred/tabs')) {
      tabsSent.push(`${init?.method} ${url.pathname.replace(/^\/api/, '')}${init?.body ? ` ${String(init.body)}` : ''}`);
      return new Response(null, {status: 204});
    }
    if (pauseRefusal && url.pathname.endsWith('/pause')) {
      sent.push(`${init?.method} ${url.pathname.replace(/^\/api/, '')} ${String(init?.body)}`);
      return new Response(JSON.stringify({error: {code: 'pause_answered', message: pauseRefusal}}), {status: 409, headers: {'content-type': 'application/json'}});
    }
    if (init?.method && init.method !== 'GET') {
      sent.push(`${init.method} ${url.pathname.replace(/^\/api/, '')}`);
      return new Response(null, {status: 204});
    }
    const conversation = /\/alfred\/conversations\/(\d+)$/.exec(url.pathname);
    if (conversation) return new Promise<Response>(resolve => {
      reads.set(Number(conversation[1]), (status, body) => resolve(new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}})));
    });
    if (url.pathname.endsWith('/accounts')) return json([]);
    if (url.pathname.endsWith('/alfred/check-ins')) return json({ready: [], upcoming: [], earlier: []});
    return json({keys: {anthropic: true}});
  });
});
afterEach(() => {
  vi.useRealTimers();
  closeContextMenu();
  resetAlfred();
  dismissToast();
  clearCache();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

/** Where a tab from search shows inline: it claims the selected tab while it's mounted. */
function Place() {
  const thread = useAlfredThread();
  useClaim(SEARCH);
  return (
    <section aria-label="Search">
      {thread?.origin.kind === 'search' && <AnswerCard alfred={alfredOf(thread)} scoped={false} openId={null} accounts={new Map()} now={Date.parse(SEED_NOW)} timeZone={SEED_TIME_ZONE} onOpen={() => {}} />}
    </section>
  );
}

function Shell({place}: {place: boolean}) {
  return (
    <div className="app" style={{position: 'relative', width: 1200, height: 800}}>
      <main className="main" style={{position: 'relative', height: 800}}>
        {place && <Place />}
        <AlfredWindow />
        <ToastPill />
        <ContextMenu />
      </main>
    </div>
  );
}

const inline = () => page.getByRole('region', {name: 'Search'}).getByLabelText('Alfred\'s answer');
const windowed = () => page.getByRole('region', {name: 'Alfred\'s window'});
const card = () => windowed().getByLabelText('Alfred\'s answer');
const strip = () => windowed().getByRole('tablist', {name: 'Alfred\'s chats'});
const tabNames = () => [...document.querySelectorAll('.alf-window [role="tab"]')].map(tab => `${tab.textContent}${tab.getAttribute('aria-selected') === 'true' ? ' *' : ''}`);

const chatOf = (id: number, turns: AnswerOut[], archived = false, answering: AnsweringOut | null = null): ConversationOut => ({
  conversation_id: id, name: `Chat ${id}`, message_id: null, created_at: SEED_NOW, touched_at: SEED_NOW, archived_at: archived ? SEED_NOW : null, ended: false, turns, check_in: null, ran: [], answering,
});
const turnOf = (id: number, question: string, answer: string, turn = id): AnswerOut => ({
  conversation_id: id, turn_id: turn, at: SEED_NOW, question, answer, emphasis: [], sources: [], items: [], applications: [], searched: [], proposals: [], fixes: [], trail: [], stopped: false,
});
const tabOf = (id: number, turns = 1): TabOut => ({conversation_id: id, name: `Chat ${id}`, message_id: null, turns, asking: null, pause_id: null});
/** Chat `id`'s read answered with one turn. */
const answerRead = async (id: number, turns = [turnOf(id, `About ${id}?`, `Answer ${id}.`)]) => {
  await expect.poll(() => reads.has(id)).toBe(true);
  reads.get(id)!(200, chatOf(id, turns));
  reads.delete(id);
};

test('a tab asked inline moves to the window when its place goes, with the same turns, and back when it returns', async () => {
  const screen = await render(<Shell place />);
  startAlfred(SEARCH, 'When is dinner?');
  await expect.poll(() => asked.length).toBe(1);
  asked[0]!.answer('Friday at 7.');
  await expect.element(inline().getByText('Friday at 7.')).toBeVisible();
  await expect.element(windowed()).not.toBeInTheDocument();

  await screen.rerender(<Shell place={false} />);
  await expect.element(windowed().getByText('Friday at 7.')).toBeVisible();
  // A follow-up there continues the conversation.
  await userEvent.type(windowed().getByLabelText('Ask a follow-up'), 'Where?{Enter}');
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[1]).toMatchObject({question: 'Where?', conversation: 5});
  asked[1]!.answer('Blue Door.');
  await expect.element(windowed().getByText('Blue Door.')).toBeVisible();

  await screen.rerender(<Shell place />);
  await expect.element(inline().getByText('Blue Door.')).toBeVisible();
  await expect.element(inline().getByText('Friday at 7.')).toBeVisible();
  await expect.element(windowed()).not.toBeInTheDocument();
});

test('a question streams in: each step and his words as they come; Stop stops it by its ask id, and the stopped answer is a turn, the question not back in the field', async () => {
  await render(<Shell place />);
  startAlfred(SEARCH, 'When is dinner?');
  await expect.poll(() => asked.length).toBe(1);
  const stream = asked[0]!.stream();
  stream.send({type: 'step', step: {tool: 'search_mail', query: 'dinner'}});
  await expect.element(inline().getByText('Searching “dinner”…')).toBeVisible();
  stream.send({type: 'words', text: 'Friday'});
  await expect.element(inline().getByText('Friday', {exact: true})).toBeVisible();
  stream.send({type: 'words', text: 'Friday at 7'});
  await expect.element(inline().getByText('Friday at 7', {exact: true})).toBeVisible();
  await expect.element(inline().getByText('Searched “dinner”')).toBeVisible();

  await userEvent.click(inline().getByRole('button', {name: 'Stop'}));
  await expect.poll(() => stops).toEqual([asked[0]!.ask]);
  await expect.element(inline().getByRole('button', {name: 'Stop'})).toBeDisabled();
  asked[0]!.answer('Friday at 7', {stopped: true, trail: [{tool: 'search_mail', query: 'dinner'}]});
  await expect.element(inline().getByText('Stopped')).toBeVisible();
  await expect.element(inline().getByText('Friday at 7', {exact: true})).toBeVisible();
  expect(alfredThread()?.turns.map(turn => turn.stopped)).toEqual([true]);
  await expect.element(inline().getByLabelText('Ask a follow-up')).toHaveValue('');
  expect(inline().getByRole('button', {name: 'Stop'}).query()).toBeNull();
});

test('each new question opens a tab of its own, its first question asking the server to keep it as one; two answer at once, switching neither stops nor loses either, and one landing unselected is marked', async () => {
  await render(<Shell place={false} />);
  startAlfred(SEARCH, 'When is dinner?');
  startAlfred(SEARCH, 'And lunch?');
  await expect.poll(() => asked.length).toBe(2);
  expect(asked.map(one => [one.question, one.conversation, one.tab])).toEqual([['When is dinner?', null, true], ['And lunch?', null, true]]);
  await expect.poll(tabNames).toEqual(['When is dinner?', 'And lunch? *']);
  // Both answering: each tab's mark twinkles.
  expect(document.querySelectorAll('.alf-window .alf-tab-asking')).toHaveLength(2);

  // The first one's words arrive while the second is selected; switching shows them, and back.
  asked[0]!.stream().send({type: 'words', text: 'Friday'});
  await userEvent.click(strip().getByRole('tab', {name: 'When is dinner?'}));
  await expect.element(windowed().getByText('Friday', {exact: true})).toBeVisible();
  await userEvent.click(strip().getByRole('tab', {name: 'And lunch?'}));
  expect(stops).toEqual([]);
  asked[1]!.answer('Noon.', {conversation_id: 6});
  await expect.element(windowed().getByText('Noon.')).toBeVisible();

  // The first lands while the second is selected: marked until it's chosen.
  asked[0]!.answer('Friday at 7.', {conversation_id: 7});
  await expect.element(strip().getByRole('img', {name: 'New answer'})).toBeVisible();
  await userEvent.click(strip().getByRole('tab', {name: /When is dinner/}));
  await expect.element(windowed().getByText('Friday at 7.')).toBeVisible();
  expect(strip().getByRole('img', {name: 'New answer'}).query()).toBeNull();
});

test('the title bar: a tab\'s × closes it on the server and selects its neighbour; a middle click too; ← → Home End move between them; Esc closes the selected one', async () => {
  syncTabs({tabs: [tabOf(3), tabOf(4), tabOf(5), tabOf(6)]});
  await render(<Shell place={false} />);
  await userEvent.click(windowed().getByRole('button', {name: 'Open the window'}));
  await expect.poll(tabNames).toEqual(['Chat 3', 'Chat 4', 'Chat 5', 'Chat 6 *']);
  await answerRead(6);

  await userEvent.click(strip().getByRole('tab', {name: 'Chat 4'}));
  await userEvent.click(strip().getByRole('button', {name: 'Close Chat 4'}));
  await expect.poll(tabNames).toEqual(['Chat 3', 'Chat 5 *', 'Chat 6']);
  await userEvent.click(strip().getByRole('tab', {name: 'Chat 3'}), {button: 'middle'} as never);
  await expect.poll(tabNames).toEqual(['Chat 5 *', 'Chat 6']);
  expect(tabsSent).toEqual(['DELETE /alfred/tabs/4', 'DELETE /alfred/tabs/3']);

  strip().getByRole('tab', {name: 'Chat 5'}).element().focus();
  await userEvent.keyboard('{ArrowRight}');
  await expect.poll(tabNames).toEqual(['Chat 5', 'Chat 6 *']);
  await expect.element(strip().getByRole('tab', {name: 'Chat 6'})).toHaveFocus();
  await userEvent.keyboard('{Home}');
  await expect.poll(tabNames).toEqual(['Chat 5 *', 'Chat 6']);
  await userEvent.keyboard('{End}{ArrowLeft}');
  await expect.poll(tabNames).toEqual(['Chat 5 *', 'Chat 6']);

  await userEvent.keyboard('{Escape}');
  await expect.poll(tabNames).toEqual(['Chat 6 *']);
  expect(tabsSent.at(-1)).toBe('DELETE /alfred/tabs/5');
});

test('+ is New chat: an empty tab, Alfred\'s day with its field ready; pressed again it\'s the same tab, so there\'s one empty tab at most', async () => {
  syncTabs({tabs: [tabOf(3)]});
  await render(<Shell place={false} />);
  await userEvent.click(windowed().getByRole('button', {name: 'Open the window'}));
  await userEvent.click(windowed().getByRole('button', {name: 'New chat'}));
  await expect.poll(tabNames).toEqual(['Chat 3', 'New chat *']);
  await expect.element(windowed().getByLabelText('Ask Alfred')).toHaveFocus();
  await expect.element(windowed().getByText('No check-ins waiting')).toBeVisible();
  await userEvent.click(strip().getByRole('tab', {name: 'Chat 3'}));
  await userEvent.click(windowed().getByRole('button', {name: 'New chat'}));
  await expect.poll(tabNames).toEqual(['Chat 3', 'New chat *']);
  // Asked, it's a chat like the others, and + opens another.
  await userEvent.type(windowed().getByLabelText('Ask Alfred'), 'Lunch?{Enter}');
  await expect.poll(() => asked.length).toBe(1);
  await userEvent.click(windowed().getByRole('button', {name: 'New chat'}));
  await expect.poll(tabNames).toEqual(['Chat 3', 'Lunch?', 'New chat *']);
  // Esc in its empty field closes the empty tab, as Esc in the window does.
  await userEvent.keyboard('{Escape}');
  await expect.poll(tabNames).toEqual(['Chat 3', 'Lunch? *']);
});

test('the window\'s × puts it away on this device, its tabs left open; tabs arriving leave it away, and choosing a tab here brings it back', async () => {
  syncTabs({tabs: [tabOf(3)]});
  await render(<Shell place={false} />);
  await userEvent.click(windowed().getByRole('button', {name: 'Open the window'}));
  await userEvent.click(windowed().getByRole('button', {name: 'Close the window'}));
  await expect.element(windowed()).not.toBeInTheDocument();
  expect(tabsSent).toEqual([]);
  expect(localStorage.getItem('alfred.window.hidden')).toBe('1');
  // A tab opened on another device leaves it away.
  syncTabs({tabs: [tabOf(3), tabOf(4)]});
  await expect.element(windowed()).not.toBeInTheDocument();

  // A question asked here brings it back, unfolded, on the question's tab.
  startAlfred(SEARCH, 'Where?');
  await expect.element(card().getByText('Where?', {exact: true})).toBeVisible();
  expect(localStorage.getItem('alfred.window.hidden')).toBeNull();
  await expect.poll(tabNames).toEqual(['Chat 3', 'Chat 4', 'Where? *']);

  // New chat and a tab chosen do too.
  const first = document.querySelector<HTMLElement>('.alf-tab-name[data-key]')!.dataset.key!;
  for (const choose of [() => newTab(), () => selectTab(first)]) {
    await userEvent.click(windowed().getByRole('button', {name: 'Close the window'}));
    await expect.element(windowed()).not.toBeInTheDocument();
    choose();
    await expect.element(windowed()).toBeVisible();
  }
});

test('the window\'s title folds it to its bar and back; tabs from the server come folded, and a question asked here unfolds it', async () => {
  syncTabs({tabs: [tabOf(3)]});
  await render(<Shell place={false} />);
  await expect.element(windowed().getByRole('button', {name: 'Open the window'})).toHaveAttribute('aria-expanded', 'false');
  await expect.element(strip().getByRole('tab', {name: 'Chat 3'})).toBeVisible();
  // Folded, the tabs have no × to hit when reaching to open it.
  expect(strip().getByRole('button', {name: 'Close Chat 3'}).query()).toBeNull();
  await answerRead(3);
  await expect.element(windowed().getByText('Answer 3.')).not.toBeVisible();
  await userEvent.click(windowed().getByRole('button', {name: 'Open the window'}));
  await expect.element(windowed().getByText('Answer 3.')).toBeVisible();
  await userEvent.click(windowed().getByRole('button', {name: 'Minimize the window'}));
  await expect.element(windowed().getByLabelText('Ask a follow-up')).not.toBeVisible();

  startAlfred(SEARCH, 'Where?');
  await expect.element(card().getByText('Where?', {exact: true})).toBeVisible();
  await expect.element(windowed().getByRole('button', {name: 'Minimize the window'})).toHaveAttribute('aria-expanded', 'true');
});

test('the server\'s list: a tab shows a skeleton until its chat is read; one closed elsewhere goes, the selection moving to its neighbour; one that grew elsewhere is read again', async () => {
  localStorage.setItem('alfred.tab', '4');
  syncTabs({tabs: [tabOf(3), tabOf(4), tabOf(5)]});
  await render(<Shell place={false} />);
  // This device's remembered tab is selected.
  await expect.poll(tabNames).toEqual(['Chat 3', 'Chat 4 *', 'Chat 5']);
  await userEvent.click(windowed().getByRole('button', {name: 'Open the window'}));
  expect(windowed().element().querySelector('[data-skeleton="thread"]')).not.toBeNull();
  await answerRead(4);
  await expect.element(windowed().getByText('Answer 4.')).toBeVisible();
  expect(windowed().element().querySelector('[data-skeleton="thread"]')).toBeNull();

  // A follow-up asked on another device: the list counts two turns, so it's read again.
  syncTabs({tabs: [tabOf(3), tabOf(4, 2), tabOf(5)]});
  await answerRead(4, [turnOf(4, 'About 4?', 'Answer 4.'), turnOf(4, 'And then?', 'Then this.', 40)]);
  await expect.element(windowed().getByText('Then this.')).toBeVisible();

  // Closed on another device: it goes here, and its neighbour to the right is selected.
  syncTabs({tabs: [tabOf(3), tabOf(5)]});
  await expect.poll(tabNames).toEqual(['Chat 3', 'Chat 5 *']);
  expect(localStorage.getItem('alfred.tab')).toBe('5');
});

const PAUSE = {pause_id: 7, line: 'Search your mail for “lease renewal”', deadline: '2026-10-07T17:04:30.000Z', conversation_id: 4};
const WAITING: AnsweringOut = {ask_id: 'ask-elsewhere-01', question: 'When must I sign?', trail: [{tool: 'search_calendar', query: 'lease'}], pause: PAUSE};
/** Chat 4's read answered with its turn and `answering`. */
const answerWaiting = async (answering: AnsweringOut | null, turns = [turnOf(4, 'About 4?', 'Answer 4.')]) => {
  await expect.poll(() => reads.has(4)).toBe(true);
  reads.get(4)!(200, chatOf(4, turns, false, answering));
  reads.delete(4);
};

test('a question waiting on another screen: its tab shows the hand, folded too; read, the question, trail and pause with Allow, Deny and Stop by its ask id; the list saying it moved on, it\'s read again, and the answer lands as the chat has it', async () => {
  syncTabs({tabs: [{...tabOf(4), asking: WAITING.ask_id, pause_id: PAUSE.pause_id}]});
  await render(<Shell place={false} />);
  await answerWaiting(WAITING);
  await expect.element(windowed().getByRole('img', {name: 'Waiting for you'})).toBeVisible();
  await userEvent.click(windowed().getByRole('button', {name: 'Open the window'}));
  const asks = card().getByRole('group', {name: 'Alfred asks'});
  await expect.element(asks.getByText('Search your mail for “lease renewal”')).toBeVisible();
  await expect.element(card().getByText('When must I sign?')).toBeVisible();
  await expect.element(card().getByText('Searched your calendar for “lease”')).toBeVisible();
  await userEvent.click(asks.getByRole('button', {name: 'Allow'}));
  await expect.poll(() => sent).toEqual([`POST /alfred/asks/${WAITING.ask_id}/pause`]);
  await expect.element(asks.getByRole('button', {name: 'Deny'})).toBeDisabled();

  // Answered: the list says no pause waits, so it's read again, and he carries on.
  syncTabs({tabs: [{...tabOf(4), asking: WAITING.ask_id, pause_id: null}]});
  await answerWaiting({...WAITING, pause: null});
  await expect.element(card().getByRole('group', {name: 'Alfred asks'})).not.toBeInTheDocument();
  await expect.element(windowed().getByRole('img', {name: 'Waiting for you'})).not.toBeInTheDocument();
  await userEvent.click(card().getByRole('button', {name: 'Stop'}));
  await expect.poll(() => stops).toEqual([WAITING.ask_id]);

  // The turn ends: read again, its answer as the chat has it.
  syncTabs({tabs: [{...tabOf(4, 2), asking: null, pause_id: null}]});
  await answerWaiting(null, [turnOf(4, 'About 4?', 'Answer 4.'), {...turnOf(4, 'When must I sign?', 'By Oct 31.', 41), stopped: true}]);
  await expect.element(card().getByText('By Oct 31.')).toBeVisible();
  expect(card().getByRole('button', {name: 'Stop'}).query()).toBeNull();
});

test('an Allow refused as already answered elsewhere clears the line and says how it ended', async () => {
  pauseRefusal = 'It was already denied';
  syncTabs({tabs: [{...tabOf(4), asking: WAITING.ask_id, pause_id: PAUSE.pause_id}]});
  await render(<Shell place={false} />);
  await answerWaiting(WAITING);
  await userEvent.click(windowed().getByRole('button', {name: 'Open the window'}));
  await userEvent.click(card().getByRole('group', {name: 'Alfred asks'}).getByRole('button', {name: 'Allow'}));
  await expect.element(page.getByText('It was already denied')).toBeVisible();
  await expect.element(card().getByRole('group', {name: 'Alfred asks'})).not.toBeInTheDocument();
});

test('a new chat asked here takes its id at its pause, and the list\'s tab for it is the same tab, not a second', async () => {
  await render(<Shell place={false} />);
  newTab();
  await userEvent.type(windowed().getByLabelText('Ask Alfred'), 'When must I sign?{Enter}');
  await expect.poll(() => asked.length).toBe(1);
  // The list may come before the pause's own event.
  syncTabs({tabs: [{...tabOf(9, 0), name: 'When must I sign?', asking: asked[0]!.ask, pause_id: 3}]});
  asked[0]!.stream().send({type: 'paused', pause: {...PAUSE, pause_id: 3, conversation_id: 9}});
  await expect.element(card().getByRole('group', {name: 'Alfred asks'})).toBeVisible();
  expect(tabNames()).toEqual(['When must I sign? *']);
  expect(alfredThread()?.conversation).toBe(9);
  expect(reads.has(9)).toBe(false);
});

test('a question in flight when its place goes lands in the window', async () => {
  const screen = await render(<Shell place />);
  startAlfred(SEARCH, 'When is dinner?');
  await expect.poll(() => asked.length).toBe(1);
  await screen.rerender(<Shell place={false} />);
  await expect.element(card().getByText('When is dinner?', {exact: true})).toBeVisible();
  asked[0]!.answer('Friday at 7.');
  await expect.element(windowed().getByText('Friday at 7.')).toBeVisible();
});

test('an answer arriving after its tab closed is dropped here, and the tab the server opened for it closes there too', async () => {
  await render(<Shell place={false} />);
  startAlfred(SEARCH, 'When is dinner?');
  await expect.element(card().getByText('When is dinner?', {exact: true})).toBeVisible();
  await expect.poll(() => asked.length).toBe(1);
  await userEvent.click(strip().getByRole('button', {name: 'Close When is dinner?'}));
  await expect.element(windowed()).not.toBeInTheDocument();
  startAlfred(SEARCH, 'Lunch?');
  asked[0]!.answer('Friday at 7.', {conversation_id: 9});
  await expect.poll(() => tabsSent).toEqual(['DELETE /alfred/tabs/9']);
  await expect.poll(() => asked.length).toBe(2);
  asked[1]!.answer('Noon.', {conversation_id: 10});
  await expect.element(windowed().getByText('Noon.')).toBeVisible();
  expect(windowed().element().textContent).not.toContain('Friday at 7.');
  await expect.poll(tabNames).toEqual(['Lunch? *']);
});

test('a tab asked where its place is already on screen never shows in the window, not even for a frame', async () => {
  await render(<Shell place />);
  let seen = false;
  const watch = new MutationObserver(() => {
    seen ||= document.querySelector('.alf-window') !== null;
  });
  watch.observe(document.body, {childList: true, subtree: true});
  startAlfred(SEARCH, 'When is dinner?');
  await expect.poll(() => asked.length).toBe(1);
  asked[0]!.answer('Friday at 7.');
  await expect.element(inline().getByText('Friday at 7.')).toBeVisible();
  watch.disconnect();
  expect(seen).toBe(false);
});

test('Ask about this email goes to that email\'s tab when one is open, else opens one', async () => {
  syncTabs({tabs: [tabOf(3), {...tabOf(4), message_id: 40}]});
  await render(<Shell place={false} />);
  startAlfred({kind: 'email', id: 40});
  await expect.poll(tabNames).toEqual(['Chat 3', 'Chat 4 *']);
  startAlfred({kind: 'email', id: 41});
  await expect.poll(tabNames).toEqual(['Chat 3', 'Chat 4', 'New chat *']);
  closeAlfred();
  await expect.poll(tabNames).toEqual(['Chat 3', 'Chat 4 *']);
});

test('a follow-up the server refuses as archived leaves the chat read-only, its field disabled, with a toast', async () => {
  await render(<Shell place={false} />);
  startAlfred(SEARCH, 'When is dinner?');
  await expect.poll(() => asked.length).toBe(1);
  asked[0]!.answer('Friday at 7.');
  await userEvent.type(windowed().getByLabelText('Ask a follow-up'), 'Where?{Enter}');
  await expect.poll(() => asked.length).toBe(2);
  asked[1]!.refuse('conversation_archived');
  await expect.element(page.getByText('This chat is archived; unarchive it to ask more')).toBeVisible();
  await expect.element(windowed().getByLabelText('Ask a follow-up')).toBeDisabled();
  await expect.element(windowed().getByText('Friday at 7.')).toBeVisible();
  expect(alfredThread()?.archived).toBe(true);
});

test('a tab whose chat the server no longer has closes quietly once its read says so', async () => {
  syncTabs({tabs: [tabOf(3), tabOf(4)]});
  await render(<Shell place={false} />);
  await expect.poll(() => reads.has(4)).toBe(true);
  reads.get(4)!(404, {error: {code: 'not_found', message: 'No such conversation.'}});
  await expect.poll(tabNames).toEqual(['Chat 3 *']);
});

const menuItems = () => [...document.querySelectorAll('.ctx-menu .menu-i')].map(item => [item.querySelector('.ell')?.textContent, item.querySelector('.kbd')?.textContent ?? null]);
/** Right-clicks a tab and picks an item of its menu. */
async function fromMenu(tab: string, item: string) {
  await userEvent.click(strip().getByRole('tab', {name: tab}), {button: 'right'});
  await userEvent.click(page.getByRole('menuitem', {name: item}));
}

test('a tab\'s menu, folded too: Close, Open on Alfred\'s page, Rename, Archive and Delete, with no keys; each does what its own button does, Archive and Delete closing the tab at once and their Undo opening it again', async () => {
  syncTabs({tabs: [tabOf(3), tabOf(4), tabOf(5), tabOf(6)]});
  await render(<Shell place={false} />);
  // Folded, as tabs from the server come.
  await expect.element(windowed().getByRole('button', {name: 'Open the window'})).toHaveAttribute('aria-expanded', 'false');
  await userEvent.click(strip().getByRole('tab', {name: 'Chat 3'}), {button: 'right'});
  await expect.element(page.getByRole('menu')).toBeVisible();
  expect(menuItems()).toEqual([['Close', null], ['Open on Alfred’s page', null], ['Rename', null], ['Archive', null], ['Delete', null]]);
  // The right-click neither unfolds the window nor selects the tab.
  await expect.element(windowed().getByRole('button', {name: 'Open the window'})).toBeVisible();
  await expect.poll(tabNames).toEqual(['Chat 3', 'Chat 4', 'Chat 5', 'Chat 6 *']);
  await userEvent.click(page.getByRole('menuitem', {name: 'Close'}));
  await expect.poll(tabNames).toEqual(['Chat 4', 'Chat 5', 'Chat 6 *']);
  expect(tabsSent).toEqual(['DELETE /alfred/tabs/3']);

  await fromMenu('Chat 4', 'Open on Alfred’s page');
  expect(window.location.pathname).toBe('/alfred/4');
  await fromMenu('Chat 5', 'Rename');
  expect(window.location.pathname).toBe('/alfred/5');

  await fromMenu('Chat 5', 'Archive');
  await expect.element(page.getByText('Archived', {exact: true})).toBeVisible();
  await expect.poll(tabNames).toEqual(['Chat 4', 'Chat 6 *']);
  expect(sent).toEqual(['POST /alfred/conversations/5/archive']);
  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.poll(tabNames).toEqual(['Chat 4', 'Chat 6 *', 'Chat 5']);
  expect(sent).toEqual(['POST /alfred/conversations/5/archive', 'POST /alfred/conversations/5/unarchive']);

  tabsSent = [];
  await fromMenu('Chat 4', 'Delete');
  await expect.element(page.getByText('Deleted Chat 4')).toBeVisible();
  await expect.poll(tabNames).toEqual(['Chat 6 *', 'Chat 5']);
  expect(tabsSent).toEqual(['DELETE /alfred/tabs/4']);
  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.poll(tabNames).toEqual(['Chat 6 *', 'Chat 5', 'Chat 4']);
  expect(tabsSent).toEqual(['DELETE /alfred/tabs/4', 'POST /alfred/tabs {"conversation_id":4}']);
  expect(sent).toEqual(['POST /alfred/conversations/5/archive', 'POST /alfred/conversations/5/unarchive']);
});

test('a tab with no chat yet has Close only: New chat\'s empty tab, and one whose first question is on its way; once answered, and while a follow-up answers, the whole menu', async () => {
  await render(<Shell place={false} />);
  newTab();
  await expect.poll(tabNames).toEqual(['New chat *']);
  await userEvent.click(strip().getByRole('tab', {name: 'New chat'}), {button: 'right'});
  expect(menuItems()).toEqual([['Close', null]]);
  await userEvent.click(page.getByRole('menuitem', {name: 'Close'}));
  await expect.element(windowed()).not.toBeInTheDocument();

  startAlfred(SEARCH, 'When is dinner?');
  await expect.poll(() => asked.length).toBe(1);
  await userEvent.click(strip().getByRole('tab', {name: 'When is dinner?'}), {button: 'right'});
  expect(menuItems()).toEqual([['Close', null]]);
  await userEvent.keyboard('{Escape}');
  await expect.element(page.getByRole('menu')).not.toBeInTheDocument();
  // Esc closed only the menu.
  await expect.poll(tabNames).toEqual(['When is dinner? *']);

  asked[0]!.answer('Friday at 7.', {conversation_id: 9});
  await expect.element(windowed().getByText('Friday at 7.')).toBeVisible();
  await userEvent.type(windowed().getByLabelText('Ask a follow-up'), 'Where?{Enter}');
  await expect.poll(() => asked.length).toBe(2);
  await userEvent.click(strip().getByRole('tab', {name: 'When is dinner?'}), {button: 'right'});
  expect(menuItems().map(([label]) => label)).toEqual(['Close', 'Open on Alfred’s page', 'Rename', 'Archive', 'Delete']);
});

const choices = () => inline().getByRole('group', {name: 'Choices'});
const CHOICES = ['Dentist · Tue 3:00 PM', 'Cleaning · Thu 10:00 AM'];

test('a press sends the choice\'s words as the next message, said to be pressed, and the buttons go as he starts answering', async () => {
  await render(<Shell place />);
  startAlfred(SEARCH, 'When is my dentist appointment?');
  await expect.poll(() => asked.length).toBe(1);
  asked[0]!.answer('Two coming up. Which one?', {choices: CHOICES});
  await expect.element(choices()).toBeVisible();
  await userEvent.click(choices().getByRole('button', {name: CHOICES[0]}));
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[1]).toMatchObject({question: CHOICES[0], conversation: 5, choice: true});
  // It shows as the user's message, and the buttons are gone while he answers.
  await expect.element(inline().getByText(CHOICES[0]!, {exact: true})).toBeVisible();
  expect(choices().query()).toBeNull();
  asked[1]!.answer('With Dr. Lee.');
  await expect.element(inline().getByText('With Dr. Lee.')).toBeVisible();
  // The older answer shows only its text.
  expect(choices().query()).toBeNull();
});

test('typing a reply instead removes them too, sent as typed', async () => {
  await render(<Shell place />);
  startAlfred(SEARCH, 'When is my dentist appointment?');
  await expect.poll(() => asked.length).toBe(1);
  asked[0]!.answer('Two coming up. Which one?', {choices: CHOICES});
  await expect.element(choices()).toBeVisible();
  await userEvent.type(inline().getByLabelText('Ask a follow-up'), 'the Tuesday one{Enter}');
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[1]).toMatchObject({question: 'the Tuesday one', choice: false});
  expect(choices().query()).toBeNull();
  asked[1]!.answer('With Dr. Lee.');
  await expect.element(inline().getByText('With Dr. Lee.')).toBeVisible();
  expect(choices().query()).toBeNull();
});

test('they\'re ordinary buttons for the keyboard: Tab reaches one and Enter presses it', async () => {
  await render(<Shell place />);
  startAlfred(SEARCH, 'When is my dentist appointment?');
  await expect.poll(() => asked.length).toBe(1);
  asked[0]!.answer('Two coming up. Which one?', {choices: CHOICES});
  await expect.element(choices()).toBeVisible();
  (choices().getByRole('button', {name: CHOICES[1]}).element() as HTMLElement).focus();
  await userEvent.keyboard('{Enter}');
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[1]).toMatchObject({question: CHOICES[1], choice: true});
});
