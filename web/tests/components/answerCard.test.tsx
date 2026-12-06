// Alfred's Answer card with an answer that rests on an email and calendar items: the email's row
// opens it in the reading pane, and each item's row, after the emails, opens the floating detail's
// card for that item as the calendar has it now, the answer staying where it is. The card's Open in
// Calendar goes there (a task with no date has none, only Edit). An item no longer on its day says so. A job application's row opens it on Jobs
// (on the phone it shows but doesn't open). An answer that found nothing says it
// looked in the mail and the calendar. While Alfred works his words show as he writes them, and Stop
// takes the field's ↵; a stopped turn keeps its trail and words and says Stopped. Paused at a row set
// to Ask, a line says what he wants to do, with Allow and Deny; several of one row are one pause,
// a list each ticked that the user can untick before Allow. The server is
// faked at fetch: Settings › AI's keys, the calendars and the item's day.
import {EVENT_COLOR_ID_COLOURS} from '@setpoint/shared';
import type {AccountOut, AnswerOut, CalendarOut, ItemOut} from '@setpoint/shared';
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {AnswerCard, SettingsLink} from '../../src/app/search/AnswerCard.tsx';
import type {Alfred} from '../../src/app/search/state.ts';
import {dismissToast} from '../../src/app/toast.ts';
import {ToastPill} from '../../src/app/ToastPill.tsx';

const NOW = Date.parse(SEED_NOW);

const DINNER = {key: '41', id: 41, kind: 'event', calendar_id: 2, title: 'Dinner with Sam', date: '2026-10-09', start: '2026-10-10T02:00:00.000Z', all_day: false, occurrence_start: null} as const;
const GYM = {key: '7@2026-10-08T14:00:00.000Z', id: 7, kind: 'event', calendar_id: 2, title: 'Gym', date: '2026-10-08', start: '2026-10-08T14:00:00.000Z', all_day: false, occurrence_start: '2026-10-08T14:00:00.000Z'} as const;

const turn = (fields: Partial<AnswerOut>): AnswerOut => ({
  conversation_id: 1, turn_id: 1, at: SEED_NOW, question: 'When is dinner with Sam?', answer: 'Friday at 7:00 PM at Blue Door.', emphasis: [{start: 0, end: 6}],
  sources: [{message_id: 27, account_id: 1, subject: 'Dinner Friday?', organisation: null, from_name: 'Sam Lee', received_at: '2026-10-05T19:40:00Z', pinned: false}],
  items: [DINNER], applications: [], searched: [], proposals: [], fixes: [], trail: [], stopped: false, ...fields,
});

const alfredWith = (turns: AnswerOut[]): Alfred => ({
  open: true, turns, waiting: null, step: null, trail: [], error: null, failed: null, start: vi.fn(), ask: vi.fn(), close: vi.fn(),
});

const ACCOUNTS = new Map<number, AccountOut>([[1, {id: 1, label: 'Personal', provider: 'gmail', address: 'user@example.com'} as unknown as AccountOut]]);
const CALENDARS: CalendarOut[] = [{id: 2, provider: 'google', account_id: 1, name: 'Personal', colour: 'blueberry', position: 0, visible: true, listed: true, writable: true, event_colours: [...EVENT_COLOR_ID_COLOURS], command: null}];

const event = (fields: Partial<ItemOut>): ItemOut => ({
  key: '41', id: 41, calendar_id: 2, kind: 'event', title: 'Dinner with Sam', time_zone: SEED_TIME_ZONE, recurring: false, recurrence: null, occurrence_start: null,
  place: 'Blue Door', address: '2118 Sunset Blvd', attendees: [], reminders: [], leave_reminder: false, leave_buffer: null, project: null, done: false, done_at: null, can_reopen: false, command: null,
  all_day: false, starts_at: '2026-10-10T02:00:00.000Z', ends_at: '2026-10-10T04:00:00.000Z', start_date: null, end_date: null, due_date: null, due_at: null,
  read_only: false, birthday: false, due_string: null, time_to_leave: null, push: null, colour: null, labels: [], repeat: null, link: null, transparency: 'opaque', description: null, subtasks: [], parent_id: null, ...fields,
});

// Each day's items, by its date, as GET /api/items?from=…&to=… answers.
const DAYS: Record<string, ItemOut[]> = {
  '2026-10-09': [event({})],
  '2026-10-08': [event({key: GYM.key, id: 7, title: 'Gym', place: null, address: null, recurring: true, occurrence_start: GYM.start, starts_at: GYM.start, ends_at: '2026-10-08T15:00:00.000Z'})],
  '2026-10-07': [],
};

const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});

let was = '';
beforeEach(() => {
  was = `${window.location.pathname}${window.location.search}`;
  vi.spyOn(window, 'fetch').mockImplementation(async input => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    if (url.pathname.endsWith('/calendars')) return json(CALENDARS);
    if (url.pathname.endsWith('/todoist/projects')) return json([]);
    if (url.pathname.endsWith('/items/88')) return json(event({key: '88', id: 88, calendar_id: 3, kind: 'task', title: 'Learn piano', place: null, address: null, all_day: true, starts_at: null, ends_at: null, project: 'Home', transparency: null}));
    if (url.pathname.endsWith('/items')) return json({from: url.searchParams.get('from'), to: url.searchParams.get('to'), items: DAYS[url.searchParams.get('from')!] ?? []});
    return json({keys: {anthropic: true}});
  });
});
afterEach(() => {
  window.history.replaceState(null, '', was);
  dismissToast();
  vi.restoreAllMocks();
});

// The card in the shell (`.app`), where the floating detail's card is drawn, with the toast.
async function card(turns: AnswerOut[], onOpen = vi.fn(), alfred: Partial<Alfred> = {}) {
  await render(
    <div className="app" style={{position: 'relative', width: 900, height: 700}}>
      <div style={{width: 560}}><AnswerCard alfred={{...alfredWith(turns), ...alfred}} scoped={false} openId={null} accounts={ACCOUNTS} now={NOW} timeZone={SEED_TIME_ZONE} onOpen={onOpen} /></div>
      <ToastPill />
    </div>,
  );
  return onOpen;
}

const detail = (name: string) => page.getByRole('dialog', {name});

test('the item it rests on is a row after the email\'s, with its day and time; it opens the item\'s card and the answer stays', async () => {
  const onOpen = await card([turn({})]);
  await expect.element(page.getByRole('button', {name: /Dinner with Sam/})).toBeVisible();
  expect([...document.querySelectorAll('.srcs .src')].map(row => row.textContent)).toEqual(['Sam LeeDinner Friday?PersonalMon', 'Dinner with SamFri, Oct 9 · 7:00 PM']);
  await userEvent.click(page.getByRole('button', {name: /Dinner Friday\?/}));
  expect(onOpen).toHaveBeenCalledWith(27);

  await userEvent.click(page.getByRole('button', {name: /Dinner with Sam/}));
  await expect.element(detail('Dinner with Sam')).toBeVisible();
  await expect.element(detail('Dinner with Sam').getByText('Blue Door')).toBeVisible();
  await expect.element(page.getByRole('button', {name: /Dinner with Sam/})).toHaveAttribute('aria-expanded', 'true');
  expect(window.location.pathname).toBe(was.split('?')[0]);
  await expect.element(page.getByText('Friday at 7:00 PM at Blue Door.')).toBeVisible();

  // Esc closes the card, and a click on the row again opens it; Open in Calendar goes there.
  await userEvent.keyboard('{Escape}');
  await expect.element(detail('Dinner with Sam')).not.toBeInTheDocument();
  await userEvent.click(page.getByRole('button', {name: /Dinner with Sam/}));
  await userEvent.click(detail('Dinner with Sam').getByRole('button', {name: 'Open in Calendar'}));
  expect(window.location.pathname).toBe('/calendar/item/41');
});

test('a recurring event\'s card is its occurrence, and Open in Calendar opens that one; a task all day shows its day alone', async () => {
  await card([turn({sources: [], items: [
    GYM,
    {key: '12', id: 12, kind: 'task', calendar_id: 3, title: 'Pay rent', date: '2026-11-01', start: null, all_day: true, occurrence_start: null},
  ]})]);
  await expect.element(page.getByRole('button', {name: /Pay rent/})).toHaveTextContent('Pay rentSun, Nov 1');
  await userEvent.click(page.getByRole('button', {name: /Gym/}));
  await userEvent.click(detail('Gym').getByRole('button', {name: 'Open in Calendar'}));
  expect(`${window.location.pathname}${window.location.search}`).toBe(`/calendar/item/7?at=${encodeURIComponent(GYM.start)}`);
});

test('a task with no date says so, its card is read by its id, and it has Edit but no Open in Calendar, having no day', async () => {
  await card([turn({sources: [], items: [{key: '88', id: 88, kind: 'task', calendar_id: 3, title: 'Learn piano', date: null, start: null, all_day: true, occurrence_start: null}]})]);
  await expect.element(page.getByRole('button', {name: /Learn piano/})).toHaveTextContent('Learn pianoNo date');
  await userEvent.click(page.getByRole('button', {name: /Learn piano/}));
  await expect.element(detail('Learn piano').getByText('Home')).toBeVisible();
  expect(detail('Learn piano').getByRole('button', {name: 'Open in Calendar'}).query()).toBeNull();
  await userEvent.click(detail('Learn piano').getByRole('button', {name: /Edit/}));
  expect(window.location.pathname).toBe('/calendar/item/88/edit');
});

test('an item no longer on its day says so, and no card opens', async () => {
  await card([turn({sources: [], items: [{...DINNER, key: '99', id: 99, title: 'Old plan', date: '2026-10-07'}]})]);
  await userEvent.click(page.getByRole('button', {name: /Old plan/}));
  await expect.element(page.getByText('Old plan is no longer on your calendar')).toBeVisible();
  expect(document.querySelector('.fd.item-card')).toBeNull();
});

test('nothing found says it looked in the mail and the calendar', async () => {
  await card([turn({answer: null, emphasis: [], sources: [], items: [], searched: ['passport']})]);
  await expect.element(page.getByText('Couldn’t find that in your mail or calendar')).toBeVisible();
  expect(document.querySelector('.srcs')).toBeNull();
});

const SEARCHED = {tool: 'search_mail', query: 'dinner'} as const;
const READ = {tool: 'get_email', from: 'Sam Lee'} as const;

test('while Alfred works, Stop takes the field\'s ↵ and stops him; pressed, it waits for the stopped answer', async () => {
  const stop = vi.fn();
  await card([], vi.fn(), {waiting: 'When is dinner?', step: SEARCHED, trail: [SEARCHED], stop});
  const button = page.getByRole('button', {name: 'Stop'});
  await expect.element(button).toBeEnabled();
  expect(document.querySelector('.answer .field .kbd')).toBeNull();
  // The answer's place is held until his words come.
  expect(document.querySelector('.answer .sk-answer')).not.toBeNull();
  await userEvent.click(button);
  expect(stop).toHaveBeenCalledTimes(1);
});

test('Stop pressed: it can\'t be pressed again while the answer comes back', async () => {
  await card([], vi.fn(), {waiting: 'When is dinner?', step: SEARCHED, trail: [SEARCHED], stop: vi.fn(), stopping: true});
  await expect.element(page.getByRole('button', {name: 'Stop'})).toBeDisabled();
});

test('his words show as he writes them, in the answer\'s place, every step of the trail done', async () => {
  await card([], vi.fn(), {waiting: 'When is dinner?', step: READ, trail: [SEARCHED, READ], words: 'Friday at 7', stop: vi.fn()});
  await expect.element(page.getByText('Friday at 7')).toBeVisible();
  expect(document.querySelector('.answer .sk-answer')).toBeNull();
  expect([...document.querySelectorAll('.answer .done-step')].map(step => step.textContent)).toEqual(['Searched “dinner”', 'Read Sam Lee’s email']);
  expect(document.querySelector('.answer .waiting')).toBeNull();
});

test('paused at a row set to Ask: the line says what he wants to do, with Allow and Deny, every step done and Stop still there', async () => {
  const answerPause = vi.fn();
  await card([], vi.fn(), {waiting: 'When is dinner?', step: SEARCHED, trail: [SEARCHED], stop: vi.fn(), answerPause,
    pause: {pause_id: 4, line: 'Read Sam Lee’s email', deadline: '2026-10-07T17:04:30.000Z', conversation_id: null}});
  const asks = page.getByRole('group', {name: 'Alfred asks'});
  await expect.element(asks.getByText('Read Sam Lee’s email')).toBeVisible();
  expect([...document.querySelectorAll('.answer .done-step')].map(step => step.textContent)).toEqual(['Searched “dinner”']);
  expect(document.querySelector('.answer .waiting')).toBeNull();
  expect(document.querySelector('.answer .sk-answer')).toBeNull();
  await expect.element(page.getByRole('button', {name: 'Stop'})).toBeEnabled();
  await userEvent.click(asks.getByRole('button', {name: 'Allow'}));
  await userEvent.click(asks.getByRole('button', {name: 'Deny'}));
  expect(answerPause.mock.calls).toEqual([[true], [false]]);
});

test('on the phone (its sheet, 375 px), a long ask wraps and its Allow and Deny stay whole beside it, inside the card', async () => {
  const answerPause = vi.fn();
  const line = 'Search your mail for “Parkside Apartments property management lease renewal deadline notice”';
  await render(
    <div className="app" style={{position: 'relative', width: 375, height: 700}}>
      <AnswerCard alfred={{...alfredWith([]), waiting: 'When must I sign?', step: null, trail: [], stop: vi.fn(), answerPause, pause: {pause_id: 4, line, deadline: '2026-10-07T17:04:30.000Z', conversation_id: 3}}}
        scoped={false} openId={null} accounts={ACCOUNTS} now={NOW} timeZone={SEED_TIME_ZONE} sheet onOpen={vi.fn()} />
    </div>,
  );
  const asks = page.getByRole('group', {name: 'Alfred asks'});
  await expect.element(asks.getByText(line)).toBeVisible();
  const box = asks.element().getBoundingClientRect();
  const text = asks.getByText(line).element().getBoundingClientRect();
  expect(text.right).toBeLessThanOrEqual(box.right);
  for (const name of ['Allow', 'Deny']) {
    const button = asks.getByRole('button', {name}).element();
    const at = button.getBoundingClientRect();
    expect(at.left).toBeGreaterThanOrEqual(text.right);
    expect(at.right).toBeLessThanOrEqual(box.right);
    expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
  }
  expect(box.right).toBeLessThanOrEqual(375);
  await userEvent.click(asks.getByRole('button', {name: 'Deny'}));
  expect(answerPause.mock.calls).toEqual([[false]]);
});

const TEN = Array.from({length: 10}, (_, at) => `Create ‘Errand ${at + 1}’ Thu`);

test('several of one row: the row and how many, each one ticked; unticked ones are left out of Allow, and Allow is off with none ticked', async () => {
  const answerPause = vi.fn();
  await card([], vi.fn(), {waiting: 'Add my errands', step: null, trail: [], stop: vi.fn(), answerPause,
    pause: {pause_id: 5, line: 'Create events and tasks', items: TEN.slice(0, 3), deadline: '2026-10-07T17:04:30.000Z', conversation_id: null}});
  const asks = page.getByRole('group', {name: 'Alfred asks'});
  await expect.element(asks.getByText('Create events and tasks')).toBeVisible();
  await expect.element(asks.getByText('3', {exact: true})).toBeVisible();
  const ticks = asks.getByRole('checkbox');
  expect(ticks.elements().map(tick => [tick.textContent, tick.getAttribute('aria-checked')])).toEqual(TEN.slice(0, 3).map(one => [one, 'true']));
  await userEvent.click(asks.getByRole('checkbox', {name: TEN[1]}));
  await expect.element(asks.getByRole('checkbox', {name: TEN[1]})).not.toBeChecked();
  await expect.element(asks.getByText('2 of 3')).toBeVisible();
  await userEvent.click(asks.getByRole('button', {name: 'Allow'}));
  for (const one of [TEN[0]!, TEN[2]!]) await userEvent.click(asks.getByRole('checkbox', {name: one}));
  await expect.element(asks.getByRole('button', {name: 'Allow'})).toBeDisabled();
  await userEvent.click(asks.getByRole('button', {name: 'Deny'}));
  expect(answerPause.mock.calls).toEqual([[true, [0, 2]], [false]]);
});

test('on the phone (375 px), ten in the list each fit, whole and inside the card, with Allow and Deny under them', async () => {
  await render(
    <div className="app" style={{position: 'relative', width: 375, height: 700}}>
      <AnswerCard alfred={{...alfredWith([]), waiting: 'Add my errands', step: null, trail: [], stop: vi.fn(), answerPause: vi.fn(),
        pause: {pause_id: 5, line: 'Create events and tasks', items: [...TEN.slice(0, 9), 'Create ‘Email the landlord about the lease renewal and the parking permit’ Thu'], deadline: '2026-10-07T17:04:30.000Z', conversation_id: 3}}}
        scoped={false} openId={null} accounts={ACCOUNTS} now={NOW} timeZone={SEED_TIME_ZONE} sheet onOpen={vi.fn()} />
    </div>,
  );
  const asks = page.getByRole('group', {name: 'Alfred asks'});
  await expect.element(asks.getByRole('checkbox').nth(9)).toBeVisible();
  const box = asks.element().getBoundingClientRect();
  expect(box.right).toBeLessThanOrEqual(375);
  const rows = asks.getByRole('checkbox').elements();
  expect(rows).toHaveLength(10);
  for (const one of rows) {
    const at = one.getBoundingClientRect();
    expect(at.right).toBeLessThanOrEqual(box.right);
    expect(one.scrollWidth).toBeLessThanOrEqual(one.clientWidth);
  }
  const last = rows.at(-1)!.getBoundingClientRect();
  for (const name of ['Allow', 'Deny']) {
    const at = asks.getByRole('button', {name}).element().getBoundingClientRect();
    expect(at.top).toBeGreaterThanOrEqual(last.bottom);
    expect(at.right).toBeLessThanOrEqual(box.right);
  }
});

test('an Allow or Deny on its way, or Stop pressed, leaves neither to press again', async () => {
  const pause = {pause_id: 4, line: 'Search your mail for “dinner”', deadline: '2026-10-07T17:04:30.000Z', conversation_id: null};
  await card([], vi.fn(), {waiting: 'When is dinner?', step: null, trail: [], stop: vi.fn(), answerPause: vi.fn(), pause, pauseAnswering: true});
  await expect.element(page.getByRole('button', {name: 'Allow'})).toBeDisabled();
  await expect.element(page.getByRole('button', {name: 'Deny'})).toBeDisabled();
});

test('with nothing on its way the field has its ↵ and no Stop', async () => {
  await card([turn({})], vi.fn(), {stop: vi.fn()});
  await expect.element(page.getByText('Friday at 7:00 PM at Blue Door.')).toBeVisible();
  expect(page.getByRole('button', {name: 'Stop'}).query()).toBeNull();
  expect(document.querySelector('.answer .field .kbd')).not.toBeNull();
});

test('a stopped turn keeps its trail and the words written, and says Stopped; one stopped before any says only that', async () => {
  await card([
    turn({answer: 'Friday at 7', emphasis: [], sources: [], items: [], stopped: true, trail: [SEARCHED, READ]}),
    turn({turn_id: 2, question: 'And Saturday?', answer: null, emphasis: [], sources: [], items: [], stopped: true, trail: []}),
  ]);
  await expect.element(page.getByText('Friday at 7', {exact: true})).toBeVisible();
  expect([...document.querySelectorAll('.answer .done-step')].map(step => step.textContent)).toEqual(['Searched “dinner”', 'Read Sam Lee’s email']);
  expect([...document.querySelectorAll('.answer .stopped')].map(line => line.textContent)).toEqual(['Stopped', 'Stopped']);
  expect(page.getByText('Couldn’t find that in your mail or calendar').query()).toBeNull();
});

const WOODGROVE = {application_id: 32, company: 'Woodgrove Bank', title: 'Application Developer', status: 'Offer'};

test('a job application it rests on is a row after the items: its company and status, then its role; it opens the application on Jobs', async () => {
  await card([turn({sources: [], items: [], applications: [WOODGROVE]})]);
  const row = page.getByRole('button', {name: /Woodgrove Bank/});
  await expect.element(row).toHaveTextContent('Woodgrove Bank· OfferApplication Developer');
  await userEvent.click(row);
  expect(window.location.pathname).toBe('/jobs/32');
  // The answer stays.
  await expect.element(page.getByText('Friday at 7:00 PM at Blue Door.')).toBeVisible();
});

test('on the phone, which has no Jobs, an application\'s row shows but doesn\'t open', async () => {
  await page.viewport(390, 844);
  try {
    await card([turn({sources: [], items: [], applications: [WOODGROVE]})]);
    await expect.element(page.getByText('Application Developer')).toBeVisible();
    expect(page.getByRole('button', {name: /Woodgrove Bank/}).elements()).toEqual([]);
  } finally {
    await page.viewport(1280, 800);
  }
});

test('"Settings › AI" is a link to that page; on the phone, which sets the key only on the desktop, it says so and is no link', async () => {
  const words = 'Alfred needs an Anthropic key in Settings › AI.';
  const shown = await render(<p><SettingsLink text={words} /></p>);
  await expect.element(page.getByRole('button', {name: 'Settings › AI'})).toBeVisible();
  await shown.unmount();
  await page.viewport(375, 812);
  try {
    await render(<p><SettingsLink text={words} /></p>);
    await expect.element(page.getByText('Alfred needs an Anthropic key in Settings › AI on the desktop.')).toBeVisible();
    expect(page.getByRole('button').elements()).toEqual([]);
  } finally {
    await page.viewport(1280, 800);
  }
});
