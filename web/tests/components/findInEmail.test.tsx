// Find in email in the header's field (search/Search.tsx, search/find.ts) over a reader's scroller:
// ⌘F's scope names the email, counts its matches and steps through them with Enter and ⇧Enter,
// wrapping; Backspace never leaves the scope; Esc gives the field back to the mail search with its
// words. ⌘F again in the field switches between the two, each keeping its words. Over a conversation (ConversationStack.tsx), a match in a collapsed email or a folded
// quoted history opens it, and Esc folds back only what find opened. A newer email's folded quote,
// which repeats the emails above it, isn't searched until the user opens it. An HTML email's frame
// brings its match into view once its page answers, even when it was told to before its page had
// loaded, and new words' match is brought into view even when a frame still counting the last
// words' was current first. The app around it (the keys, the dim, the real frame, the phone) is findInEmail.spec.ts's.
import type {ConversationMessageOut, MailConversationOut} from '@setpoint/shared';
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {useRef} from 'react';
import type {ReactNode} from 'react';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {ConversationStack} from '../../src/app/ConversationStack.tsx';
import {MailFrame} from '../../src/app/MailFrame.tsx';
import {closeFind, dimScope, findState, setFindFocused, setFindTarget, useFindIn} from '../../src/app/search/find.ts';
import {FindOnlyField, SearchField, selectSearch} from '../../src/app/search/Search.tsx';
import {findScope} from '../../src/logic/find.ts';

const SUBJECT = 'Cabin weekend in November';

beforeEach(() => {
  vi.spyOn(window, 'fetch').mockImplementation(() => Promise.resolve(new Response('{}', {status: 200, headers: {'Content-Type': 'application/json'}})));
  setFindTarget({id: 1, subject: SUBJECT});
});

afterEach(() => {
  closeFind();
  setFindTarget(null);
  setFindFocused(false);
  vi.restoreAllMocks();
});

/** The mail search under the field, holding words of its own. */
const MAIL = {chips: [], text: 'northwind', active: true, setText: vi.fn(), settle: () => Promise.resolve(null), removeChip: vi.fn(), clear: vi.fn()};

function Reader({children, field = <SearchField search={MAIL} operators findable findOnFocus label="Search inbox" onEnter={() => {}} />}: {children: ReactNode; field?: ReactNode}) {
  const pane = useRef<HTMLElement>(null);
  useFindIn(pane);
  return (
    <>
      <header className="hd">{field}</header>
      <section ref={pane} className="pane"><div className="rd-scroll" style={{height: 400, overflow: 'auto'}}>{children}</div></section>
    </>
  );
}

/** The shell's ⌘F with the email open (App.tsx). */
const pressFind = (on: 'inbox' | 'snoozed' = 'inbox') => selectSearch(findScope(on, true, dimScope(findState())));
const field = () => document.querySelector<HTMLInputElement>('.search input')!;
const count = () => document.querySelector('.search .find-count')?.textContent ?? null;
const chips = () => [...document.querySelectorAll('.search .qchip')].map(chip => chip.textContent);
const selectedChips = () => document.querySelectorAll('.search .qchip.sel').length;
const selectedWords = () => field().value.slice(field().selectionStart!, field().selectionEnd!);
const marked = () => [...((CSS.highlights.get('setpoint-find') as Iterable<Range> | undefined) ?? [])].map(range => range.toString());
const current = () => {
  const highlight = CSS.highlights.get('setpoint-find-current') as Iterable<Range> | undefined;
  return highlight ? [...highlight].map(range => `${range.startContainer.parentElement?.closest('[data-find]')?.id}:${range.toString()}`) : [];
};

test('⌘F\'s scope names the email, counts its matches, steps with Enter and ⇧Enter wrapping, keeps its scope on Backspace, and Esc gives the field back to the mail search', async () => {
  await render(<Reader><p id="one" data-find="">Could you bring a <b>cool</b>er?</p><p id="two" data-find="">Games and a Cooler, done.</p></Reader>);
  expect(selectSearch('email')).toBe(true);
  await expect.element(page.getByRole('textbox', {name: `Search ${SUBJECT}`})).toHaveFocus();
  expect(field().placeholder).toBe(`Search ${SUBJECT}`);
  expect(field().value).toBe('');

  await userEvent.keyboard('cooler');
  await expect.poll(count).toBe('1 of 2');
  // A match split across the email's own markup is one match.
  expect(current()).toEqual(['one:cooler']);
  await userEvent.keyboard('{Enter}');
  await expect.poll(count).toBe('2 of 2');
  // The marks are painted on the frame after the count.
  await expect.poll(current).toEqual(['two:Cooler']);
  await userEvent.keyboard('{Enter}');
  await expect.poll(count).toBe('1 of 2');
  await userEvent.keyboard('{Shift>}{Enter}{/Shift}');
  await expect.poll(count).toBe('2 of 2');
  await expect.element(page.getByRole('textbox', {name: `Search ${SUBJECT}`})).toHaveFocus();

  await userEvent.keyboard('z');
  await expect.poll(count).toBe('No matches');
  expect(current()).toEqual([]);

  // Backspace only deletes letters: an empty field stays on the email.
  await userEvent.keyboard('{Backspace>8/}');
  expect(field().value).toBe('');
  await userEvent.keyboard('{Backspace}');
  expect(field().placeholder).toBe(`Search ${SUBJECT}`);
  expect(count()).toBeNull();

  await userEvent.keyboard('cooler{Escape}');
  await expect.poll(() => field().placeholder).toBe('Search inbox');
  expect(field().value).toBe('northwind');
  expect(MAIL.clear).not.toHaveBeenCalled();
  await expect.poll(current).toEqual([]);
  expect(document.activeElement).not.toBe(field());
});

test('find holds the field only while it has focus: out of it the mail search shows again with the email\'s match still marked, ⌘F brings find back, and a click on the field gives it to the mail search', async () => {
  const search = {...MAIL, chips: [{kind: 'organisation' as const, value: 'Northwind', label: 'Northwind'}], text: 'cabin'};
  await render(<Reader field={<SearchField search={search} operators findable findOnFocus label="Search inbox" onEnter={() => {}} />}><p id="one" data-find="">Could you bring a cooler?</p><p id="two" data-find="">Games and a cooler, done.</p></Reader>);
  selectSearch('email');
  await userEvent.keyboard('cooler');
  await expect.poll(count).toBe('1 of 2');
  await userEvent.keyboard('{Enter}');
  await expect.poll(count).toBe('2 of 2');

  // A click in the email: the field is the mail search's again, and the email keeps its marks.
  await userEvent.click(document.querySelector('#one')!);
  await expect.poll(() => field().placeholder).not.toBe(`Search ${SUBJECT}`);
  expect(field().value).toBe('cabin');
  expect(chips()).toEqual(['OrgNorthwind']);
  expect(count()).toBeNull();
  expect(marked()).toEqual(['cooler', 'cooler']);
  expect(current()).toEqual(['two:cooler']);

  // ⌘F: find's words are back, selected, with the count and the current match.
  selectSearch('email');
  await expect.element(page.getByRole('textbox', {name: `Search ${SUBJECT}`})).toHaveFocus();
  expect(field().value).toBe('cooler');
  expect(field().selectionStart).toBe(0);
  expect(field().selectionEnd).toBe(6);
  await expect.poll(count).toBe('2 of 2');
  expect(chips()).toEqual([]);

  // Out of the field again, then a click on it: the mail search has it, and find has ended.
  await userEvent.click(document.querySelector('#one')!);
  await expect.poll(count).toBeNull();
  await userEvent.click(field());
  await expect.element(page.getByRole('combobox', {name: 'Search inbox'})).toHaveFocus();
  expect(field().value).toBe('cabin');
  expect(chips()).toEqual(['OrgNorthwind']);
  await expect.poll(marked).toEqual([]);
  expect(current()).toEqual([]);
  expect(MAIL.clear).not.toHaveBeenCalled();
});

test('⌘F again in the field switches between the email and the mail search, each side\'s words selected and the email keeping its marks and its current match; from a click into the mail search, or out of the field, it goes to the email', async () => {
  const search = {...MAIL, chips: [{kind: 'organisation' as const, value: 'Northwind', label: 'Northwind'}], text: 'cabin'};
  await render(<Reader field={<SearchField search={search} operators findable findOnFocus label="Search inbox" onEnter={() => {}} />}><p id="one" data-find="">Could you bring a cooler?</p><p id="two" data-find="">Games and a cooler, done.</p></Reader>);
  const onEmail = () => expect.element(page.getByRole('textbox', {name: `Search ${SUBJECT}`})).toHaveFocus();
  const onMail = () => expect.element(page.getByRole('combobox', {name: 'Search inbox'})).toHaveFocus();
  // A click into the mail search: ⌘F goes to the email.
  await userEvent.click(field());
  await onMail();
  pressFind();
  await onEmail();
  await userEvent.keyboard('cooler');
  await expect.poll(count).toBe('1 of 2');
  await userEvent.keyboard('{Enter}');
  await expect.poll(count).toBe('2 of 2');

  pressFind();
  await onMail();
  expect(dimScope(findState())).toBe('page');
  expect([chips(), selectedChips(), selectedWords()]).toEqual([['OrgNorthwind'], 1, 'cabin']);
  expect(count()).toBeNull();
  expect(marked()).toEqual(['cooler', 'cooler']);
  expect(current()).toEqual(['two:cooler']);

  pressFind();
  await onEmail();
  expect(dimScope(findState())).toBe('email');
  expect([chips(), selectedWords(), count()]).toEqual([[], 'cooler', '2 of 2']);
  expect(current()).toEqual(['two:cooler']);

  // Out of the field from the mail search's side, ⌘F goes to the email again.
  pressFind();
  await onMail();
  await userEvent.click(document.querySelector('#one')!);
  await expect.poll(() => document.activeElement === field()).toBe(false);
  pressFind();
  await onEmail();
  expect([selectedWords(), count()]).toEqual(['cooler', '2 of 2']);

  // Esc on the mail search's side clears it and leaves the field, the email keeping its marks.
  pressFind();
  await onMail();
  await userEvent.keyboard('{Escape}');
  expect(document.activeElement).not.toBe(field());
  expect(MAIL.clear).toHaveBeenCalledOnce();
  expect(marked()).toEqual(['cooler', 'cooler']);
});

test('the window losing focus and coming back leaves the field on the side it was', async () => {
  await render(<Reader><p id="one" data-find="">Could you bring a cooler?</p></Reader>);
  pressFind();
  await userEvent.keyboard('cooler');
  await expect.poll(count).toBe('1 of 1');
  pressFind();
  await expect.element(page.getByRole('combobox', {name: 'Search inbox'})).toHaveFocus();
  const away = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  field().blur();
  away.mockRestore();
  field().focus();
  await expect.element(page.getByRole('combobox', {name: 'Search inbox'})).toHaveFocus();
  expect(dimScope(findState())).toBe('page');
  expect(marked()).toEqual(['cooler']);
});

test('a field that goes with its page while it has the keys leaves none behind: the next page\'s ⌘F is a first press', async () => {
  const screen = await render(<Reader><p id="one" data-find="">Could you bring a cooler?</p></Reader>);
  pressFind();
  await expect.element(page.getByRole('textbox', {name: `Search ${SUBJECT}`})).toHaveFocus();
  await screen.unmount();
  expect(dimScope(findState())).toBeNull();
});

test('Snoozed\'s field out of focus shows its label, empty, the match still marked, and a click goes back into find with its words', async () => {
  await render(<Reader field={<FindOnlyField />}><p id="one" data-find="">Could you bring a cooler?</p></Reader>);
  selectSearch('email');
  await expect.element(page.getByRole('textbox', {name: `Search ${SUBJECT}`})).toHaveFocus();
  await userEvent.keyboard('cooler');
  await expect.poll(count).toBe('1 of 1');

  await userEvent.click(document.querySelector('#one')!);
  await expect.poll(() => field().value).toBe('');
  expect(field().placeholder).toBe(`Search ${SUBJECT}`);
  expect(count()).toBeNull();
  expect(current()).toEqual(['one:cooler']);

  await userEvent.click(field());
  await expect.poll(() => field().value).toBe('cooler');
  await expect.poll(count).toBe('1 of 1');
  expect(field().selectionStart).toBe(0);
  expect(field().selectionEnd).toBe(6);

  // With no mail search to switch to, ⌘F again selects its words.
  await userEvent.keyboard('{End}');
  pressFind('snoozed');
  await expect.poll(selectedWords).toBe('cooler');
  expect(count()).toBe('1 of 1');
  await expect.element(page.getByRole('textbox', {name: `Search ${SUBJECT}`})).toHaveFocus();
});

const NOW = Date.parse(SEED_NOW);

const email = (id: number, body: string, expanded: boolean): ConversationMessageOut => ({
  id, account_id: 1, thread_id: 't1', from_name: 'Theo Walsh', from_address: 'theo.walsh@example.org', organisation: null, via: null,
  subject: SUBJECT, summary: null, received_at: new Date(NOW - (10 - id) * 3_600_000).toISOString(), unread: false,
  lane: 'fyi', kind: 'people', type: null, protected: false, pinned: false, done: false, fact: null, code: null, trash_due_at: null,
  attachment_count: 0, command: null, body_text: body, body_html: null, key_date: null, security: null, attachments: [],
  remote_content: {domain: 'example.org', trust_domain: 'example.org', sender_authenticated: null, trusted: false, load: false, reason: 'unknown'},
  open_url: null, to: [], cc: [], reply_to: [], expanded, excerpt: `First words of ${id}`, quoted_history: false,
});

test('a match in a folded quoted history or a collapsed email opens it, and Esc folds back only what find opened', async () => {
  const emails = [
    email(1, 'See you Friday.\n\nOn Mon, Sep 29, 2026, Ana wrote:\n> Bring the cooler?', true),
    email(2, 'I have a cooler.', false),
    email(3, 'Games and a cooler, done.', false),
    email(4, 'Leaving at 4 PM.', true),
  ];
  const conversation: MailConversationOut = {account_id: 1, thread_id: 't1', subject: SUBJECT, opened_id: 4, row: emails[3]!, emails, draft: null, sending: false, summary: null};
  await render(<Reader><ConversationStack conversation={conversation} accounts={new Map()} now={NOW} timeZone={SEED_TIME_ZONE} marks={[]} from={undefined} composer={null} onCard={vi.fn()} /></Reader>);
  const shape = () => [...document.querySelectorAll('.cv > [data-email]')].map(one => (one.classList.contains('cv-mail') ? 'E' : 'c')).join('');
  const history = () => document.querySelector('.cv-mail[data-email="1"] .quoted > button')?.getAttribute('aria-label');
  // The user opens email 3 themselves.
  await userEvent.click(page.getByRole('button', {name: /First words of 3/}));
  await expect.poll(shape).toBe('EcEE');

  selectSearch('email');
  await userEvent.keyboard('cooler');
  // The history's, email 2's and email 3's, in order: the first opens the history.
  await expect.poll(count).toBe('1 of 3');
  await expect.poll(history).toBe('Hide quoted text');
  // The current match is the history's own, now on screen.
  // It's painted on the frame after the history opens.
  const inHistory = () => [...((CSS.highlights.get('setpoint-find-current') as Iterable<Range> | undefined) ?? [])].map(range => !!range.startContainer.parentElement?.closest('.cv-mail[data-email="1"] .quoted'));
  await expect.poll(inHistory).toEqual([true]);
  await userEvent.keyboard('{Enter}');
  await expect.poll(count).toBe('2 of 3');
  await expect.poll(shape).toBe('EEEE');
  await expect.poll(() => document.querySelector('.cv-mail[data-email="2"] .mailtext')?.textContent).toBe('I have a cooler.');

  await userEvent.keyboard('{Escape}');
  await expect.poll(shape).toBe('EcEE');
  expect(history()).toBe('Show quoted text');
});

test('in a conversation find skips a newer email\'s folded quote, the oldest\'s still counting, and one the user opens counts', async () => {
  const quote = (fresh: string, quoted: string) => `${fresh}\n\nOn Mon, Sep 29, 2026, Ana wrote:\n> ${quoted}`;
  const emails = [
    email(1, quote('Bring the cooler?', 'Is there a cooler at the cabin?'), true),
    email(2, quote('Got it.', 'Bring the cooler?'), false),
    email(3, quote('Fine by me.', 'Bring the cooler?'), true),
    email(4, 'I have a cooler.', true),
  ];
  const conversation: MailConversationOut = {account_id: 1, thread_id: 't1', subject: SUBJECT, opened_id: 4, row: emails[3]!, emails, draft: null, sending: false, summary: null};
  await render(<Reader><ConversationStack conversation={conversation} accounts={new Map()} now={NOW} timeZone={SEED_TIME_ZONE} marks={[]} from={undefined} composer={null} onCard={vi.fn()} /></Reader>);
  selectSearch('email');
  await userEvent.keyboard('cooler');
  // Email 1's words and its quote, and email 4's: email 2's and 3's quotes repeat email 1.
  await expect.poll(count).toBe('1 of 3');
  // The user opens email 3's quote, and its words are on screen to count.
  await userEvent.click(document.querySelector<HTMLButtonElement>('.cv-mail[data-email="3"] .quoted > button')!);
  selectSearch('email');
  await expect.poll(count).toMatch(/ of 4$/);
});

test('a frame told to bring its match into view before its page has loaded brings it once the page answers', async () => {
  await render(<Reader><div style={{height: 2000}} /><MailFrame messageId={7} show={false} title={SUBJECT} /></Reader>);
  // The test plays the email's page: what the frame asks it, and what it answers.
  const frame = document.querySelector<HTMLIFrameElement>('iframe.mailframe')!;
  const {port1: page} = new MessageChannel();
  const asks: {words: string; current: number}[] = [];
  page.postMessage = (message: {setpointFind: {words: string; current: number}}) => {
    asks.push(message.setpointFind);
  };
  Object.defineProperty(frame, 'contentWindow', {get: () => page});
  const says = (data: unknown) => window.dispatchEvent(new MessageEvent('message', {data, source: page}));
  const asked = () => asks.at(-1) ?? null;
  const scroller = document.querySelector<HTMLElement>('.rd-scroll')!;

  selectSearch('email');
  await userEvent.keyboard('hammock');
  await expect.poll(asked).toEqual({words: 'hammock', current: -1});
  says({setpointFound: {words: 'hammock', current: -1, count: 1, top: null, bottom: null}});
  await expect.poll(count).toBe('1 of 1');
  // Find has told the frame its match is current, to be brought into view.
  await expect.poll(asked).toEqual({words: 'hammock', current: 0});
  const before = asks.length;
  // Only now does the page say its height, as one loading late does: the frame asks it again.
  says({setpointMailHeight: 600});
  await expect.poll(() => asks.length).toBeGreaterThan(before);
  const {words, current} = asked()!;
  says({setpointFound: {words, current, count: 1, ...(current >= 0 ? {top: 500, bottom: 520} : {top: null, bottom: null})}});
  await expect.poll(() => {
    const top = frame.getBoundingClientRect().top + 500;
    const pane = scroller.getBoundingClientRect();
    return top >= pane.top && top + 20 <= pane.bottom;
  }).toBe(true);
});

test('while an HTML email\'s history opens to its whole page, find holds the count it had until that page answers', async () => {
  // The test plays every frame's page: what each is asked, and what it answers.
  const pages = new Map<HTMLIFrameElement, {port: MessagePort; asks: {words: string; current: number}[]}>();
  const own = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow')!;
  Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {configurable: true, get(this: HTMLIFrameElement) {
    let one = pages.get(this);
    if (!one) {
      const {port1: port} = new MessageChannel();
      const asks: {words: string; current: number}[] = [];
      port.postMessage = (message: {setpointFind: {words: string; current: number}}) => {
        asks.push(message.setpointFind);
      };
      one = {port, asks};
      pages.set(this, one);
    }
    return one.port;
  }});
  try {
    const emails = [{...email(1, 'Passing this on for the weekend.', true), body_html: '<div>Passing this on for the weekend.</div>', quoted_history: true}];
    const conversation: MailConversationOut = {account_id: 1, thread_id: 't1', subject: SUBJECT, opened_id: 1, row: emails[0]!, emails, draft: null, sending: false, summary: null};
    await render(<Reader><ConversationStack conversation={conversation} accounts={new Map()} now={NOW} timeZone={SEED_TIME_ZONE} marks={[]} from={undefined} composer={null} onCard={vi.fn()} /></Reader>);
    const frame = (selector: string) => document.querySelector<HTMLIFrameElement>(selector);
    const asked = (element: HTMLIFrameElement | null) => (element && pages.get(element)?.asks.at(-1)) ?? null;
    const says = (element: HTMLIFrameElement, found: {words: string; current: number; count: number}) =>
      window.dispatchEvent(new MessageEvent('message', {data: {setpointFound: {...found, top: null, bottom: null}}, source: element.contentWindow}));

    selectSearch('email');
    await userEvent.keyboard('hammock');
    // The folded page shows no match; the whole page, counted unseen, holds one in the history.
    const folded = frame('iframe.mailframe')!;
    await expect.poll(() => asked(folded)).toEqual({words: 'hammock', current: -1});
    says(folded, {words: 'hammock', current: -1, count: 0});
    await expect.poll(() => asked(frame('iframe.mailframe-count'))).toEqual({words: 'hammock', current: -1});
    says(frame('iframe.mailframe-count')!, {words: 'hammock', current: -1, count: 1});
    // Find opens the history: the frame loads the whole page, which hasn't answered yet.
    await expect.poll(() => frame('iframe.mailframe')?.getAttribute('src')).toBe('/api/mail/messages/1/body?images=hide');
    // Its match stays the current one, asked of the loading page, and the count holds.
    await expect.poll(() => asked(frame('iframe.mailframe'))).toEqual({words: 'hammock', current: 0});
    expect(count()).toBe('1 of 1');
  } finally {
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', own);
  }
});

test('new words bring their match into view even when a frame still holding the last words\' count was current first', async () => {
  // The test plays every frame's page: what each is asked, and what it answers.
  const pages = new Map<HTMLIFrameElement, {port: MessagePort; asks: {words: string; current: number}[]}>();
  const own = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow')!;
  Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {configurable: true, get(this: HTMLIFrameElement) {
    let one = pages.get(this);
    if (!one) {
      const {port1: port} = new MessageChannel();
      const asks: {words: string; current: number}[] = [];
      port.postMessage = (message: {setpointFind: {words: string; current: number}}) => {
        asks.push(message.setpointFind);
      };
      one = {port, asks};
      pages.set(this, one);
    }
    return one.port;
  }});
  try {
    await render(<Reader><MailFrame messageId={7} show={false} title={SUBJECT} /><div style={{height: 1200}} /><MailFrame messageId={8} show={false} title={SUBJECT} /></Reader>);
    const [first, second] = [...document.querySelectorAll<HTMLIFrameElement>('iframe.mailframe')] as [HTMLIFrameElement, HTMLIFrameElement];
    const asked = (element: HTMLIFrameElement) => pages.get(element)?.asks.at(-1) ?? null;
    const says = (element: HTMLIFrameElement, data: unknown) => window.dispatchEvent(new MessageEvent('message', {data, source: element.contentWindow}));
    const found = (element: HTMLIFrameElement, words: string, current: number, count: number, top: number | null = null) =>
      says(element, {setpointFound: {words, current, count, top, bottom: top === null ? null : top + 20}});
    says(first, {setpointMailHeight: 300});
    says(second, {setpointMailHeight: 300});
    const scroller = document.querySelector<HTMLElement>('.rd-scroll')!;

    selectSearch('email');
    await userEvent.keyboard('cooler');
    await expect.poll(() => asked(first)).toEqual({words: 'cooler', current: -1});
    found(first, 'cooler', -1, 1);
    found(second, 'cooler', -1, 0);
    await expect.poll(() => asked(first)).toEqual({words: 'cooler', current: 0});
    found(first, 'cooler', 0, 1, 10);
    await expect.poll(count).toBe('1 of 1');

    // New words: the first frame still counts the last words' match, so it's current until it answers.
    await userEvent.keyboard('{Backspace>6/}hammock');
    await expect.poll(() => asked(first)).toEqual({words: 'hammock', current: 0});
    found(first, 'hammock', 0, 0);
    found(second, 'hammock', -1, 1);
    // The second frame holds the match: it's brought into view once its page says where it sits.
    await expect.poll(() => asked(second)).toEqual({words: 'hammock', current: 0});
    found(second, 'hammock', 0, 1, 100);
    await expect.poll(() => {
      const top = second.getBoundingClientRect().top + 100;
      const pane = scroller.getBoundingClientRect();
      return top >= pane.top && top + 20 <= pane.bottom;
    }).toBe(true);
  } finally {
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', own);
  }
});
