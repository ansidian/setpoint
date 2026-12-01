// Find in a chat on Alfred's page (search/find.ts over AnswerCard.tsx's pane): ⌘F's scope names the
// chat and reads everything said in it, the name, the questions, the answers (a stopped turn's
// words too) and the cards' own words (its sources, a check-in's what), not their labels or buttons;
// Enter and ⇧Enter step through them, wrapping. A match in the sources behind Show all opens them,
// and Esc folds them back. His words are counted as he writes them, and a chat whose thread comes
// after find started is read once it's in. The same card elsewhere (the reader's own, in an email's
// scroller) isn't read. The page around it (its keys, Esc out of the chat, another chat opened) is
// alfredPage.test.tsx's.
import type {AccountOut, AnswerCheckInOut, AnswerOut, AnswerSourceOut} from '@setpoint/shared';
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {useRef} from 'react';
import type {ReactNode} from 'react';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {clearCache} from '../../src/api/client.ts';
import {AnswerCard} from '../../src/app/search/AnswerCard.tsx';
import {closeFind, setFindFocused, setFindTarget, useFindIn} from '../../src/app/search/find.ts';
import {SearchField, selectSearch} from '../../src/app/search/Search.tsx';
import type {Alfred} from '../../src/app/search/state.ts';

const NOW = Date.parse(SEED_NOW);
const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});

const source = (id: number, subject: string): AnswerSourceOut => ({message_id: id, account_id: 1, subject, organisation: null, from_name: 'Theo Walsh', received_at: SEED_NOW, pinned: false});
const CARD: AnswerCheckInOut = {turn_id: 3, index: 0, check_in_id: 2, what: 'Has Parkside sent the cabin keys?', due_at: '2026-10-12T16:00:00.000Z', check_in: null, gone: null};

const turn = (fields: Partial<AnswerOut>): AnswerOut => ({
  conversation_id: 7, turn_id: 1, at: SEED_NOW, question: '', answer: null, emphasis: [], sources: [], items: [], applications: [], searched: [], proposals: [], fixes: [], trail: [], stopped: false, ...fields,
});

// The cabin chat: its name, a question and answer resting on seven emails (the last two behind Show
// all, one of them holding the word), a stopped turn's words, and a check-in set up in it.
const TURNS: AnswerOut[] = [
  turn({question: 'Who brings the cabin key?', answer: 'Theo brings the cabin key.', sources: [1, 2, 3, 4, 5, 6].map(id => source(id, `Note ${id}`)).concat(source(7, 'Cabin map'))}),
  turn({turn_id: 2, question: 'And the cabin food?', answer: 'Ana packs the cabin food', stopped: true}),
  turn({turn_id: 3, question: 'Check Monday about the keys', answer: 'I’ll check Monday.', check_ins: [CARD]}),
];

const alfredWith = (turns: AnswerOut[], fields: Partial<Alfred> = {}): Alfred => ({
  open: true, turns, waiting: null, step: null, trail: [], error: null, failed: null, start: vi.fn(), ask: vi.fn(), close: vi.fn(), ...fields,
});

const ACCOUNTS = new Map<number, AccountOut>();

beforeEach(() => {
  vi.spyOn(window, 'fetch').mockImplementation(async input => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    if (url.pathname.endsWith('/check-ins/0')) return json(CARD);
    return json({keys: {anthropic: true}});
  });
  setFindTarget({id: 7, subject: 'Cabin weekend'});
});

afterEach(() => {
  closeFind();
  setFindTarget(null);
  setFindFocused(false);
  clearCache();
  vi.restoreAllMocks();
});

/** The page's header field and the chat's pane, which find runs over. */
function Pane({children}: {children: ReactNode}) {
  const pane = useRef<HTMLElement>(null);
  useFindIn(pane, '.chat-scroll');
  return (
    <>
      <header className="hd"><SearchField search={CHATS} findable label="Search chats" unnamed="this chat" onEnter={() => {}} /></header>
      <section ref={pane} className="pane alf-pane" style={{display: 'flex', flexDirection: 'column', height: 500}}>{children}</section>
    </>
  );
}

/** The chats' search under the field, holding no words. */
const CHATS = {chips: [], text: '', active: false, setText: vi.fn(), settle: () => Promise.resolve(null), removeChip: vi.fn(), clear: vi.fn()};

const chat = (alfred: Alfred) => (
  <AnswerCard alfred={alfred} scoped={false} openId={null} accounts={ACCOUNTS} now={NOW} timeZone={SEED_TIME_ZONE} onOpen={vi.fn()}
    pane={{head: <div className="rd-head"><h1 className="rd-subj" data-find="">Cabin weekend</h1></div>}} />
);

const count = () => document.querySelector('.search .find-count')?.textContent ?? null;
/** The current match: its words and the part of the chat holding it. */
const current = () => {
  const highlight = CSS.highlights.get('setpoint-find-current') as Iterable<Range> | undefined;
  const range = highlight ? [...highlight][0] : undefined;
  return range ? `${range.startContainer.parentElement?.closest('[data-find]')?.className}:${range.toString()}` : null;
};

test('⌘F names the chat and reads everything said in it, the cards\' words too, stepping with Enter and ⇧Enter, wrapping', async () => {
  await render(<Pane>{chat(alfredWith(TURNS))}</Pane>);
  await expect.element(page.getByText('Ana packs the cabin food')).toBeVisible();
  expect(selectSearch('email')).toBe(true);
  await expect.element(page.getByRole('textbox', {name: 'Search Cabin weekend'})).toHaveFocus();

  // The name, the first question and answer, the source behind Show all, then the stopped turn's.
  await userEvent.keyboard('cabin');
  await expect.poll(count).toBe('1 of 7');
  expect(current()).toBe('rd-subj:Cabin');
  await userEvent.keyboard('{Enter}');
  await expect.poll(current).toBe('q:cabin');
  await userEvent.keyboard('{Shift>}{Enter}{Enter}{/Shift}');
  await expect.poll(count).toBe('7 of 7');
  // The last: the check-in's what, in its card.
  expect(current()).toBe('chip-what:cabin');

  // A stopped turn's words count; its Stopped label and the Show all button don't.
  await userEvent.clear(page.getByRole('textbox', {name: 'Search Cabin weekend'}));
  await userEvent.keyboard('packs');
  await expect.poll(count).toBe('1 of 1');
  await userEvent.clear(page.getByRole('textbox', {name: 'Search Cabin weekend'}));
  await userEvent.keyboard('stopped');
  await expect.poll(count).toBe('No matches');
  await userEvent.clear(page.getByRole('textbox', {name: 'Search Cabin weekend'}));
  await userEvent.keyboard('show all');
  await expect.poll(count).toBe('No matches');
});

test('a match in the sources behind Show all opens them, and Esc folds them back', async () => {
  await render(<Pane>{chat(alfredWith(TURNS))}</Pane>);
  await expect.element(page.getByRole('button', {name: 'Show all 7'})).toBeVisible();
  selectSearch('email');
  await userEvent.keyboard('map');
  await expect.poll(count).toBe('1 of 1');
  await expect.element(page.getByRole('button', {name: 'Show fewer'})).toBeVisible();
  await expect.poll(current).toBe('grow ell:map');
  await userEvent.keyboard('{Escape}');
  await expect.element(page.getByRole('button', {name: 'Show all 7'})).toBeVisible();
  await expect.element(page.getByRole('textbox', {name: 'Search chats'})).not.toHaveFocus();

  // Shown by the user, they stay shown when find ends.
  await userEvent.click(page.getByRole('button', {name: 'Show all 7'}));
  selectSearch('email');
  await userEvent.keyboard('map{Escape}');
  await expect.element(page.getByRole('button', {name: 'Show fewer'})).toBeVisible();
});

test('his words are counted as he writes them, and a chat whose thread comes after find started is read once it\'s in', async () => {
  // Find starts before the chat's thread is in: the pane has no chat yet.
  const screen = await render(<Pane>{null}</Pane>);
  selectSearch('email');
  await userEvent.keyboard('cabin');
  await expect.poll(count).toBe('No matches');

  const asking = (words: string) => chat(alfredWith(TURNS.slice(0, 1), {waiting: 'Where is the cabin?', words}));
  await screen.rerender(<Pane>{asking('The')}</Pane>);
  // The name, the first turn's question and answer, the source behind Show all, and the question asked.
  await expect.poll(count).toBe('1 of 5');
  await screen.rerender(<Pane>{asking('The cabin is up the hill')}</Pane>);
  await expect.poll(count).toBe('1 of 6');
});

test('the same card elsewhere, the reader\'s own in an email\'s scroller, isn\'t read', async () => {
  await render(<div className="rd-scroll"><AnswerCard alfred={alfredWith(TURNS)} scoped openId={null} accounts={ACCOUNTS} now={NOW} timeZone={SEED_TIME_ZONE} onOpen={vi.fn()} /></div>);
  await expect.element(page.getByText('Theo brings the cabin key.')).toBeVisible();
  await expect.element(page.getByText('Has Parkside sent the cabin keys?')).toBeVisible();
  expect(document.querySelectorAll('[data-find], [data-find-hidden]').length).toBe(0);
});
