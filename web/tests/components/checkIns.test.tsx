// A check-in Alfred set up, and its result waiting to be read. The card in his answer: what he'll
// check and when, Change time with the editor's pickers (a time past refused, Save sending only the
// time), Cancel held for its Undo and deleted once the toast goes, and once it ran its finding with
// Open conversation and Done; cancelled, muted with nothing to press. The desktop's band: the
// oldest waiting counted among several, Done closing it and bringing the next, a run that couldn't
// go with Done alone, nothing while Check-ins loads. The phone's card in the pill's place, and kept
// out of sight under the reader, an item's detail, a chat open on Alfred's tab and his sheet, and on Settings. The server is faked at fetch.
import type {AnswerCheckInOut, AnswerOut, CheckInOut, CheckInsOut} from '@setpoint/shared';
import {SEED_NOW} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {clearCache, setCached} from '../../src/api/client.ts';
import {CHECK_INS_PATH} from '../../src/api/search.ts';
import {CheckInBand} from '../../src/app/alfred/CheckInBand.tsx';
import '../../src/app/alfred/alfred.css';
import {openAlfredSheet} from '../../src/app/router.ts';
import {AnswerCard} from '../../src/app/search/AnswerCard.tsx';
import {resetAlfred, startAlfred, syncTabs} from '../../src/app/search/alfred.ts';
import {PhoneAlfred} from '../../src/app/search/PhoneAlfred.tsx';
import type {Alfred} from '../../src/app/search/state.ts';
import {dismissToast} from '../../src/app/toast.ts';
import {ToastPill} from '../../src/app/ToastPill.tsx';
import type {Route} from '../../src/logic/route.ts';

const NOW = Date.parse(SEED_NOW);
const ZONE = 'America/Los_Angeles';
// Fri Oct 9, 9:00 AM in Los Angeles.
const FRIDAY_9 = '2026-10-09T16:00:00.000Z';
const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});

const checkIn = (fields: Partial<CheckInOut> = {}): CheckInOut => ({
  check_in_id: 2, title: 'Jordan’s reply', what: 'Has Jordan replied to the parking email?', asked: 'Remind me if Jordan hasn’t replied about parking by Friday',
  asked_at: '2026-10-05T18:20:00.000Z', note: 'Any reply from Jordan.', due_at: FRIDAY_9, status: 'upcoming', closed_as: null, ran_at: null, closed_at: null,
  finding: null, result: null, error: null, chat: {conversation_id: 3, name: 'Jordan · parking', archived: false}, run: null, sources: [], items: [], ...fields,
});
const ready = (id: number, ranAt: string, fields: Partial<CheckInOut> = {}) => checkIn({
  check_in_id: id, status: 'ready', ran_at: ranAt, finding: 'Jordan hasn’t replied.', result: 'Jordan hasn’t replied. Your last email was Mon 11:14 AM.',
  run: {conversation_id: 20 + id, name: 'Check-in · Jordan’s reply', archived: false}, ...fields,
});

/** The server: the card as it says it stands, Check-ins, and what was sent. */
let card: AnswerCheckInOut;
let checkIns: CheckInsOut;
let sent: {method: string; path: string; body: unknown}[] = [];
beforeEach(() => {
  card = {turn_id: 7, index: 0, check_in_id: 2, what: 'Has Jordan replied to the parking email?', due_at: FRIDAY_9, check_in: checkIn(), gone: null};
  checkIns = {ready: [], upcoming: [checkIn()], earlier: []};
  sent = [];
  clearCache();
  syncTabs({tabs: []});
  // The seed's clock (Wed Oct 7, 9:12 AM), running on with the real one.
  vi.useFakeTimers({shouldAdvanceTime: true});
  vi.setSystemTime(NOW);
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    const path = url.pathname.replace(/^\/api/, '');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      sent.push({method, path, body: init?.body ? JSON.parse(String(init.body)) : null});
      if (method === 'DELETE') card = {...card, check_in: null, gone: 'cancelled'};
      if (method === 'POST' && path.endsWith('/done')) checkIns = {...checkIns, ready: checkIns.ready.filter(one => `/alfred/check-ins/${one.check_in_id}/done` !== path)};
      return method === 'PATCH' ? json(checkIn({due_at: (JSON.parse(String(init!.body)) as {due_at: string}).due_at})) : new Response(null, {status: 204});
    }
    if (path === '/alfred/turns/7/check-ins/0') return json(card);
    if (path === '/alfred/check-ins') return json(checkIns);
    if (path === '/accounts') return json([]);
    if (path === '/alfred/tabs') return json({tabs: []});
    if (path === '/ai') return json({keys: {anthropic: true}, models: [], defaults: {}});
    return json({});
  });
});
afterEach(() => {
  vi.useRealTimers();
  resetAlfred();
  dismissToast();
  clearCache();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

const answerWith = (cards: AnswerCheckInOut[]): AnswerOut => ({
  conversation_id: 3, turn_id: 7, at: SEED_NOW, question: 'Remind me if Jordan hasn’t replied about parking by Friday', answer: 'I’ll check Fri at 9:00 AM whether Jordan has replied.', emphasis: [],
  sources: [], items: [], applications: [], searched: [], proposals: [], fixes: [], trail: [], stopped: false, check_ins: cards,
});
const alfredWith = (turns: AnswerOut[]): Alfred => ({open: true, turns, waiting: null, step: null, trail: [], error: null, failed: null, start: vi.fn(), ask: vi.fn(), close: vi.fn()});
const renderAnswer = () => render(<div style={{width: 640}}><AnswerCard alfred={alfredWith([answerWith([card])])} scoped={false} openId={null} accounts={new Map()} now={NOW} timeZone={ZONE} onOpen={() => {}} /><ToastPill /></div>);
/** What a locator's element says, read as it is now (none yet: nothing). */
const textOf = (locator: ReturnType<typeof page.getByRole>) => () => locator.query()?.textContent ?? '';
const theCard = () => page.getByRole('region', {name: 'Check-in', exact: true});

test('the card says what he\'ll check and when, with Change time and Cancel', async () => {
  await renderAnswer();
  await expect.poll(textOf(theCard())).toContain('· Waiting');
  await expect.element(theCard().getByText('Has Jordan replied to the parking email?')).toBeVisible();
  await expect.element(theCard().getByText('Fri 9:00 AM')).toBeVisible();
  await expect.element(theCard().getByRole('button', {name: 'Change time'})).toBeVisible();
  await expect.element(theCard().getByRole('button', {name: 'Cancel'})).toBeVisible();
});

test('Change time: the editor\'s day and time pickers, a time past refused, Save sending only the time', async () => {
  await renderAnswer();
  await userEvent.click(theCard().getByRole('button', {name: 'Change time'}));
  const day = theCard().getByLabelText('Day');
  const time = theCard().getByLabelText('Time');
  await userEvent.clear(day);
  await userEvent.type(day, 'today{Enter}');
  await userEvent.clear(time);
  await userEvent.type(time, '8a{Enter}');
  await expect.poll(textOf(theCard().getByRole('alert'))).toContain('Pick a time still to come');
  await expect.element(theCard().getByRole('button', {name: 'Save'})).toBeDisabled();
  await userEvent.clear(day);
  await userEvent.type(day, 'oct 9{Enter}');
  await userEvent.clear(time);
  await userEvent.type(time, '3p{Enter}');
  card = {...card, check_in: checkIn({due_at: '2026-10-09T22:00:00.000Z'})};
  await userEvent.click(theCard().getByRole('button', {name: 'Save'}));
  await expect.poll(() => sent).toEqual([{method: 'PATCH', path: '/alfred/check-ins/2', body: {due_at: '2026-10-09T22:00:00.000Z'}}]);
  await expect.poll(textOf(theCard())).toContain('Time changed');
  await expect.element(theCard().getByText('Fri 3:00 PM')).toBeVisible();
});

test('Cancel: cancelled at once and held for the toast\'s Undo; once the toast goes it\'s deleted, muted with nothing to press', async () => {
  await renderAnswer();
  await userEvent.click(theCard().getByRole('button', {name: 'Cancel'}));
  await expect.poll(textOf(theCard())).toContain('Cancelled');
  await expect.element(theCard().getByRole('button')).not.toBeInTheDocument();
  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.poll(textOf(theCard())).toContain('Waiting');
  expect(sent).toEqual([]);

  await userEvent.click(theCard().getByRole('button', {name: 'Cancel'}));
  await expect.element(page.getByText('Cancelled check-in')).toBeVisible();
  dismissToast();
  await expect.poll(() => sent).toEqual([{method: 'DELETE', path: '/alfred/check-ins/2', body: null}]);
  await expect.poll(textOf(theCard())).toContain('Cancelled');
  await expect.element(theCard().getByRole('button')).not.toBeInTheDocument();
});

test('once it ran: what he found, with Open conversation, which opens its chat, and Done', async () => {
  card = {...card, check_in: ready(2, '2026-10-09T16:00:00.000Z')};
  await renderAnswer();
  await expect.poll(textOf(theCard())).toContain('Ready to read');
  await expect.element(theCard().getByText('Jordan hasn’t replied.')).toBeVisible();
  await expect.element(theCard().getByRole('button', {name: 'Done'})).toBeVisible();
  await userEvent.click(theCard().getByRole('button', {name: 'Open conversation'}));
  expect(window.location.pathname).toBe('/alfred/22');
});

test('read: when it ran, and Open conversation alone', async () => {
  card = {...card, check_in: ready(2, '2026-10-06T16:00:00.000Z', {status: 'closed', closed_as: 'read'})};
  await renderAnswer();
  await expect.poll(textOf(theCard())).toContain('Ran Yesterday 9:00 AM');
  await expect.element(theCard().getByRole('button', {name: 'Open conversation'})).toBeVisible();
  await expect.element(theCard().getByRole('button', {name: 'Done'})).not.toBeInTheDocument();
});

const INBOX: Route = {page: 'inbox', open: null};

test('the band: the oldest of several, counted, with the user\'s words and when; Done closes it and brings the next', async () => {
  checkIns = {ready: [ready(3, '2026-10-07T16:05:00.000Z', {asked: 'Check on Sam tomorrow'}), ready(2, '2026-10-07T16:00:00.000Z')], upcoming: [], earlier: []};
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main"><CheckInBand route={INBOX} /></div>);
  const band = page.getByRole('region', {name: 'Check-in ready to read'});
  await expect.poll(textOf(band)).toContain('Check-in · 1 of 2 · “Remind me if Jordan hasn’t replied about parking by Friday” · Mon 11:20 AM');
  await expect.poll(textOf(band)).toContain('Jordan hasn’t replied. Your last email was Mon 11:14 AM.');
  await userEvent.click(band.getByRole('button', {name: 'Done'}));
  await expect.poll(() => sent).toEqual([{method: 'POST', path: '/alfred/check-ins/2/done', body: null}]);
  await expect.poll(textOf(band)).toContain('“Check on Sam tomorrow”');
  await expect.poll(textOf(band)).not.toContain('1 of');
});

test('the band: a run that couldn\'t go says why, with Done alone', async () => {
  checkIns = {ready: [checkIn({status: 'ready', ran_at: SEED_NOW, error: 'Alfred needs an Anthropic key in Settings › AI.'})], upcoming: [], earlier: []};
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main"><CheckInBand route={INBOX} /></div>);
  const band = page.getByRole('region', {name: 'Check-in ready to read'});
  await expect.poll(textOf(band)).toContain('Couldn’t check. Alfred needs an Anthropic key in Settings › AI.');
  await expect.element(band.getByRole('button', {name: 'Done'})).toBeVisible();
  await expect.element(band.getByRole('button', {name: 'Open conversation'})).not.toBeInTheDocument();
});

test('the band: Open conversation opens the run\'s chat', async () => {
  checkIns = {ready: [ready(2, SEED_NOW)], upcoming: [], earlier: []};
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main"><CheckInBand route={INBOX} /></div>);
  await userEvent.click(page.getByRole('button', {name: 'Open conversation'}));
  expect(window.location.pathname).toBe('/alfred/22');
});

test('the band: on Alfred\'s page with its run chat open, it isn\'t there', async () => {
  checkIns = {ready: [ready(2, SEED_NOW)], upcoming: [], earlier: []};
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main"><CheckInBand route={{page: 'alfred', section: 'chats', open: 22}} /></div>);
  await expect.element(page.getByRole('region', {name: 'Check-in ready to read'})).not.toBeInTheDocument();
});

test('the phone: the pill grows into the card, its actions side by side', async () => {
  await page.viewport(390, 844);
  checkIns = {ready: [ready(2, SEED_NOW)], upcoming: [], earlier: []};
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main" style={{position: 'relative', height: 844}}><PhoneAlfred route={INBOX} /></div>);
  const phoneCard = page.getByRole('region', {name: 'Check-in ready to read'});
  await expect.poll(textOf(phoneCard)).toContain('“Remind me if Jordan hasn’t replied about parking by Friday” · Mon 11:20 AM');
  await expect.element(phoneCard.getByRole('button', {name: 'Open conversation'})).toBeVisible();
  await expect.element(phoneCard.getByRole('button', {name: 'Done'})).toBeVisible();
  await expect.element(page.getByRole('button', {name: 'Ask Alfred'})).not.toBeInTheDocument();
  // The two buttons share the row, neither over the other.
  const [open, done] = [phoneCard.getByRole('button', {name: 'Open conversation'}).element().getBoundingClientRect(), phoneCard.getByRole('button', {name: 'Done'}).element().getBoundingClientRect()];
  expect(open.right).toBeLessThanOrEqual(done.left);
  expect(open.top).toBe(done.top);
});

test.each([
  ['the reader', {page: 'inbox', open: 40} as Route],
  ['a chat open on Alfred\'s tab', {page: 'alfred', section: 'chats', open: 5} as Route],
  ['an item\'s detail', {page: 'calendar', date: null, item: 1, at: null} as Route],
  ['Settings, as the pill keeps off its switches', {page: 'settings', section: null} as Route],
])('the phone: out of sight under %s', async (_, route) => {
  await page.viewport(390, 844);
  checkIns = {ready: [ready(2, SEED_NOW)], upcoming: [], earlier: []};
  // Check-ins known before it draws, so its absence is read once there's something it could show.
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main" style={{position: 'relative', height: 844}}><PhoneAlfred route={route} /></div>);
  await expect.element(page.getByRole('region', {name: 'Check-in ready to read'})).not.toBeInTheDocument();
});

test('the phone: Alfred\'s sheet open covers it; it\'s back once the sheet folds', async () => {
  await page.viewport(390, 844);
  checkIns = {ready: [ready(2, SEED_NOW)], upcoming: [], earlier: []};
  startAlfred({kind: 'page', context: {page: 'inbox'}});
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main" style={{position: 'relative', height: 844}}><PhoneAlfred route={INBOX} /></div>);
  const phoneCard = page.getByRole('region', {name: 'Check-in ready to read'});
  await expect.element(phoneCard).toBeVisible();
  openAlfredSheet();
  await expect.element(page.getByRole('textbox', {name: 'Ask a follow-up'})).toBeVisible();
  await expect.element(phoneCard).not.toBeInTheDocument();
});
