// Check in on this (CheckInSheet.tsx). On the desktop a dialog: what it's on, a task's "Only if it's
// not done" switch saying what skips it (a repeating task by its occurrence's day) or an email's
// question, a note, and Ask again's times from 9:00 AM. A time sets it at once, said in a toast whose
// Undo deletes it; Pick a time's pickers, Esc back from them and Esc again to close. Opened from a
// right-click menu's row, at the pointer and from a button, under it, with no scrim, a press outside
// closing it, wholly on screen near the window's edge; with no anchor, centred over its scrim. On
// the phone, a bottom sheet. A task's and an email's menu row and a task's detail: Check in on this
// where it offers one, and its upcoming check-in instead where it has one, opening its editor. The
// server is faked at fetch.
import type {MouseEvent} from 'react';
import type {CheckInOut, CheckInsOut, ItemOut} from '@setpoint/shared';
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {clearCache, getCached, setCached} from '../../src/api/client.ts';
import {CHECK_INS_PATH} from '../../src/api/search.ts';
import '../../src/app/alfred/alfred.css';
import {CheckInSheetHost, checkInRow, closeCheckInSheet, checkInOnTask, emailCheckInRow, openCheckInSheet, under} from '../../src/app/alfred/CheckInSheet.tsx';
import '../../src/app/calendar/detail/detail.css';
import '../../src/app/palette/palette.css';
import {DetailContent} from '../../src/app/calendar/detail/DetailContent.tsx';
import {ContextMenu, openContextMenu} from '../../src/app/ContextMenu.tsx';
import {dismissToast} from '../../src/app/toast.ts';
import {ToastPill} from '../../src/app/ToastPill.tsx';

const NOW = Date.parse(SEED_NOW);
// Sat Oct 10, 9:00 AM in Los Angeles: In 3 days from the seed's Wed Oct 7.
const SATURDAY_9 = '2026-10-10T16:00:00.000Z';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});

function task(fields: Partial<ItemOut> = {}): ItemOut {
  return {
    key: '8', id: 8, calendar_id: 2, kind: 'task', title: 'Pay rent', time_zone: SEED_TIME_ZONE, recurring: false, recurrence: null, occurrence_start: null,
    place: null, address: null, attendees: [], reminders: [], leave_reminder: false, leave_buffer: null, project: 'Home', done: false, done_at: null, can_reopen: false, command: null,
    all_day: false, starts_at: null, ends_at: null, start_date: null, end_date: null, due_date: '2026-10-07', due_at: null,
    read_only: false, birthday: false, due_string: null, time_to_leave: null, push: null, colour: null, labels: [], repeat: null, link: null, transparency: 'opaque', description: null, subtasks: [], parent_id: null, ...fields,
  };
}

const RENT = {key: '8', id: 8, kind: 'task' as const, calendar_id: 2, title: 'Pay rent', date: '2026-10-07', start: null, all_day: false, occurrence_start: null};
const made = (fields: Partial<CheckInOut> = {}): CheckInOut => ({
  check_in_id: 12, title: 'Pay rent', what: 'Whether Pay rent is done', asked: 'Check in on this · In 3 days', asked_at: SEED_NOW, note: '',
  due_at: SATURDAY_9, status: 'upcoming', closed_as: null, ran_at: null, closed_at: null, finding: null, result: null, error: null,
  chat: null, run: null, sources: [], items: [RENT], runs: [], condition: [{item_id: 8, title: 'Pay rent', day: null, done: false}], held: false, mark_done: null, set_from: 'task', ...fields,
});

let sent: {method: string; path: string; body: unknown}[] = [];
beforeEach(() => {
  sent = [];
  clearCache();
  setCached(CHECK_INS_PATH, {ready: [], upcoming: [], earlier: []} satisfies CheckInsOut);
  vi.useFakeTimers({shouldAdvanceTime: true});
  vi.setSystemTime(NOW);
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    const path = url.pathname.replace(/^\/api/, '');
    const method = init?.method ?? 'GET';
    if (method === 'GET') return path === CHECK_INS_PATH ? json(getCached<CheckInsOut>(CHECK_INS_PATH)) : json(path.endsWith('/projects') ? [] : {});
    sent.push({method, path, body: init?.body ? JSON.parse(String(init.body)) : null});
    return method === 'DELETE' ? new Response(null, {status: 204}) : json(made({due_at: (JSON.parse(String(init!.body)) as {due_at: string}).due_at}), 201);
  });
});
afterEach(() => {
  closeCheckInSheet();
  vi.useRealTimers();
  dismissToast();
  clearCache();
  vi.restoreAllMocks();
});

const host = () => render(<><CheckInSheetHost /><ToastPill /></>);
const dialog = () => page.getByRole('dialog', {name: 'Check in on this'});
const times = () => [...document.querySelectorAll('.checkin-sheet [role="menuitem"]')].map(one => one.textContent);
const TIMES = ['TomorrowThu, Oct 8, 9:00 AM', 'In 3 daysSat, Oct 10, 9:00 AM', 'Next weekWed, Oct 14, 9:00 AM', 'Pick a time…'];
const toast = () => document.querySelector('.toast')?.textContent ?? '';

test('on a task: what it\'s on, "only if it\'s not done" on, saying what skips it, and Ask again\'s times from 9:00 AM', async () => {
  await host();
  checkInOnTask(task());
  await expect.element(dialog()).toBeVisible();
  await expect.element(dialog().getByText('Pay rent')).toBeVisible();
  await expect.element(page.getByRole('switch', {name: 'Only if it’s not done'})).toHaveAttribute('aria-checked', 'true');
  await expect.element(dialog().getByText('Skipped if Pay rent is done first')).toBeVisible();
  expect(times()).toEqual(TIMES);
});

test('with no anchor (as from ⌘K): centred over its scrim, a press on the scrim closing it', async () => {
  await host();
  checkInOnTask(task());
  await expect.element(dialog()).toBeVisible();
  const scrim = document.querySelector<HTMLElement>('.palette-scrim');
  expect(scrim).not.toBeNull();
  await userEvent.click(scrim!, {position: {x: 4, y: 4}});
  await expect.element(dialog()).not.toBeInTheDocument();
});

test('from a task\'s right-click menu near the window\'s bottom right: no scrim, wholly on screen, and a press outside closes it', async () => {
  await page.viewport(1280, 800);
  await render(
    <>
      <div className="row" style={{position: 'fixed', right: 4, bottom: 4, width: 120, height: 24}}
        onContextMenu={(event: MouseEvent<HTMLDivElement>) => openContextMenu(event, event.currentTarget, checkInRow(task()))}>Pay rent</div>
      <ContextMenu />
      <CheckInSheetHost />
    </>,
  );
  await userEvent.click(page.getByText('Pay rent'), {button: 'right', position: {x: 110, y: 20}});
  await page.getByRole('menuitem', {name: 'Check in on this'}).click();
  await expect.element(dialog()).toBeVisible();
  expect(document.querySelector('.palette-scrim')).toBeNull();
  const sheet = document.querySelector('.checkin-sheet')!.getBoundingClientRect();
  expect([sheet.left >= 0, sheet.top >= 0, sheet.right <= window.innerWidth, sheet.bottom <= window.innerHeight]).toEqual([true, true, true, true]);
  // Its times are in it, not cut by its edge.
  const last = page.getByRole('menuitem', {name: 'Pick a time…'}).element().getBoundingClientRect();
  expect(last.bottom <= sheet.bottom && last.right <= sheet.right).toBe(true);
  await userEvent.click(document.body, {position: {x: 20, y: 20}});
  await expect.element(dialog()).not.toBeInTheDocument();
});

test('from a button: under it, not over it; the button pressed again closes it', async () => {
  await page.viewport(1280, 800);
  await render(
    <>
      <button type="button" aria-label="Clock" style={{position: 'fixed', left: 40, top: 40, width: 28, height: 28}}
        onClick={event => checkInOnTask(task(), under(event.currentTarget))} />
      <CheckInSheetHost />
    </>,
  );
  const clock = page.getByRole('button', {name: 'Clock'});
  await clock.click();
  await expect.element(dialog()).toBeVisible();
  expect(document.querySelector('.palette-scrim')).toBeNull();
  expect(document.querySelector('.checkin-sheet')!.getBoundingClientRect().top >= clock.element().getBoundingClientRect().bottom).toBe(true);
  await clock.click();
  await expect.element(dialog()).not.toBeInTheDocument();
});

test('a repeating task: what skips it is its occurrence, by its day', async () => {
  await host();
  checkInOnTask(task({title: 'Water the plants', recurring: true, due_string: 'every wed'}));
  await expect.element(dialog().getByText('Skipped if Water the plants, Wednesday is done first')).toBeVisible();
});

test('a time sets it at once with the note, said in a toast; its task\'s row then opens it, and Undo deletes it', async () => {
  await host();
  checkInOnTask(task());
  await userEvent.fill(page.getByRole('textbox', {name: 'Note'}), '  Before the landlord asks ');
  await page.getByRole('menuitem', {name: /In 3 days/}).click();
  await expect.element(dialog()).not.toBeInTheDocument();
  await expect.poll(() => sent).toEqual([{method: 'POST', path: '/alfred/check-ins', body: {
    from: {kind: 'task', item_id: 8}, choice: 'days3', due_at: SATURDAY_9, note: 'Before the landlord asks', only_if_not_done: true,
  }}]);
  await expect.poll(toast).toContain('Checking in Sat 9:00 AM');
  await expect.poll(() => checkInRow(task()).map(row => row.label)).toEqual(['Check-in · Sat 9:00 AM']);
  await page.getByRole('button', {name: 'Undo'}).click();
  await expect.poll(() => sent.at(-1)).toEqual({method: 'DELETE', path: '/alfred/check-ins/12', body: null});
});

test('"only if it\'s not done" turned off: the line says so, and it\'s sent off', async () => {
  await host();
  checkInOnTask(task());
  await page.getByRole('switch', {name: 'Only if it’s not done'}).click();
  await expect.element(dialog().getByText('Checks whatever its state')).toBeVisible();
  await page.getByRole('menuitem', {name: /Tomorrow/}).click();
  await expect.poll(() => (sent[0]?.body as {only_if_not_done?: boolean} | undefined)?.only_if_not_done).toBe(false);
});

test('on an email: its question in place of the switch, sent on that email', async () => {
  await host();
  openCheckInSheet({kind: 'email', message_id: 31, subject: 'Lease renewal terms'});
  await expect.element(dialog().getByText('Lease renewal terms')).toBeVisible();
  await expect.element(dialog().getByText('Asks whether its thread has had a reply')).toBeVisible();
  expect(document.querySelector('.checkin-sheet [role="switch"]')).toBeNull();
  await page.getByRole('menuitem', {name: /Next week/}).click();
  await expect.poll(() => sent[0]?.body).toEqual({from: {kind: 'email', message_id: 31}, choice: 'week', due_at: '2026-10-14T16:00:00.000Z', note: ''});
});

test('Pick a time: the pickers with Save; Esc goes back to the times, and Esc again closes it, nothing sent', async () => {
  await host();
  checkInOnTask(task());
  await page.getByRole('menuitem', {name: 'Pick a time…'}).click();
  await expect.element(dialog().getByRole('button', {name: /Save/})).toBeVisible();
  await userEvent.keyboard('{Escape}');
  await expect.element(page.getByRole('menuitem', {name: 'Pick a time…'})).toBeVisible();
  await userEvent.keyboard('{Escape}');
  await expect.element(dialog()).not.toBeInTheDocument();
  expect(sent).toEqual([]);
});

test('the phone: a bottom sheet with the same times', async () => {
  await page.viewport(390, 844);
  await host();
  checkInOnTask(task());
  const sheet = page.getByRole('dialog', {name: 'Check in on this'});
  await expect.element(sheet).toBeVisible();
  await expect.element(sheet.getByText('Skipped if Pay rent is done first')).toBeVisible();
  expect([...document.querySelectorAll('.ph-bs .ph-bs-i')].map(one => one.textContent)).toEqual(TIMES);
});

test.each([
  ['an open task', task(), ['Check in on this']],
  ['a done task', task({done: true, done_at: SEED_NOW}), []],
  ['a read-only task', task({read_only: true}), []],
  ['a subtask', task({parent_id: 3}), []],
  ['an event', task({kind: 'event'}), []],
])('the menu row: %s', (_, item, rows) => {
  expect(checkInRow(item).map(row => row.label)).toEqual(rows);
});

test('an email\'s menu row: Check in on this, or its upcoming check-in, opening its editor', () => {
  const lease = {id: 31, subject: 'Lease renewal terms'};
  expect(emailCheckInRow(lease, '').label).toBe('Check in on this');
  const source = {message_id: 31, account_id: 1, subject: 'Lease renewal terms', organisation: null, from_name: 'Parkside', received_at: SEED_NOW, pinned: false};
  setCached(CHECK_INS_PATH, {ready: [], upcoming: [made({items: [], condition: [], sources: [source], set_from: 'email'})], earlier: []} satisfies CheckInsOut);
  const row = emailCheckInRow(lease, '');
  expect(row.label).toBe('Check-in · Sat 9:00 AM');
  row.run();
  expect(window.location.pathname).toBe('/alfred/check-ins/12');
  window.history.replaceState(null, '', '/');
});

test('a list row whose conversation has a check-in on an earlier email names it, opening its editor', () => {
  // The row stands for the conversation 29 → 31, placed by the reply 31; the check-in rests on 29.
  const lease = {id: 31, subject: 'Re: Lease renewal terms', thread: {count: 2, ids: [29, 31], people: []}};
  const source = {message_id: 29, account_id: 1, subject: 'Lease renewal terms', organisation: null, from_name: 'Parkside', received_at: SEED_NOW, pinned: false};
  setCached(CHECK_INS_PATH, {ready: [], upcoming: [made({items: [], condition: [], sources: [source], set_from: 'email'})], earlier: []} satisfies CheckInsOut);
  expect(emailCheckInRow({id: 31, subject: 'Re: Lease renewal terms'}, '').label).toBe('Check in on this');
  // In the reader the row has no thread: the open conversation's emails are given instead.
  expect(emailCheckInRow({id: 31, subject: 'Re: Lease renewal terms'}, '', [29, 31]).label).toBe('Check-in · Sat 9:00 AM');
  const row = emailCheckInRow(lease, '');
  expect(row.label).toBe('Check-in · Sat 9:00 AM');
  row.run();
  expect(window.location.pathname).toBe('/alfred/check-ins/12');
  window.history.replaceState(null, '', '/');
});

test('the detail of a task with an upcoming check-in: its line, and the clock lit, opening its editor', async () => {
  setCached(CHECK_INS_PATH, {ready: [], upcoming: [made()], earlier: []} satisfies CheckInsOut);
  await render(
    <div className="fd" role="dialog" aria-label="Pay rent" style={{position: 'relative'}}>
      <div className="card float"><div className="fd-body"><div className="fd-layer in">
        <DetailContent target={{item: task(), date: '2026-10-07', calendar: undefined}} timeZone={SEED_TIME_ZONE}
          actions={{complete: () => {}, clone: () => {}, copy: () => {}, remove: () => {}}} onClose={() => {}} onEdit={() => {}} />
      </div></div></div>
    </div>,
  );
  await expect.element(page.getByText('Checking in Sat 9:00 AM')).toBeVisible();
  const lit = page.getByRole('button', {name: 'Open check-in'});
  await expect.element(lit).toHaveAttribute('data-tip', 'Check-in · Sat 9:00 AM');
  expect(document.querySelector('[aria-label="Check in on this"]')).toBeNull();
  await lit.click();
  expect(window.location.pathname).toBe('/alfred/check-ins/12');
  window.history.replaceState(null, '', '/');
});
