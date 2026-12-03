// A check-in Alfred set up, and its result waiting to be read. The card in his answer: what he'll
// check and when, Change time with the editor's pickers offering only moments still to come (Save
// sending only the time), Cancel held for its Undo and deleted once the toast goes, once it ran its
// finding with Open conversation, Ask again and Done, once read Open conversation and Ask again, and
// asking again its new time with Change time and Cancel; cancelled, muted with nothing to press. The
// desktop's band: the oldest waiting counted among several, Done closing it and bringing the next,
// Ask again's choices sending the time at the hour it ran and bringing the next, Pick a time with
// the days gone by greyed out and Esc back to the choices, a run that couldn't go with Done alone,
// nothing while Check-ins loads. The phone's card in the pill's place, Open conversation on its own
// row over Ask again and Done, Ask again's choices in a sheet, and kept out of sight under the
// reader, an item's detail, a chat open on Alfred's tab and his sheet, and on Settings. The server
// is faked at fetch.
import type {AnswerCheckInOut, AnswerOut, CheckInOut, CheckInsOut} from '@setpoint/shared';
import {SEED_NOW} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {clearCache, setCached} from '../../src/api/client.ts';
import {CHECK_INS_PATH} from '../../src/api/search.ts';
import {AskAgain} from '../../src/app/alfred/AskAgain.tsx';
import {CheckInBand} from '../../src/app/alfred/CheckInBand.tsx';
import '../../src/app/alfred/alfred.css';
import {openAlfredSheet} from '../../src/app/router.ts';
import {AnswerCard} from '../../src/app/search/AnswerCard.tsx';
import {CheckInCard} from '../../src/app/search/CheckInCard.tsx';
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
  finding: null, result: null, error: null, chat: {conversation_id: 3, name: 'Jordan · parking', archived: false}, run: null, sources: [], items: [], runs: [], condition: [], held: false, mark_done: null, set_from: null, ...fields,
});
const ready = (id: number, ranAt: string, fields: Partial<CheckInOut> = {}) => checkIn({
  check_in_id: id, status: 'ready', ran_at: ranAt, finding: 'Jordan hasn’t replied.', result: 'Jordan hasn’t replied. Your last email was Mon 11:14 AM.',
  run: {conversation_id: 20 + id, name: 'Check-in · Jordan’s reply', archived: false}, ...fields,
});

// Pay rent, the one open task a finding rests on.
const MARK_RENT = {item_id: 8, title: 'Pay rent', occurrence_date: null};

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
      // Mark done: the task's completion, answered as its command; its Undo, the reopening.
      if (method === 'POST' && /\/mark-done(\/undo)?$/.test(path)) {
        const id = Number(path.split('/')[3]);
        const undo = path.endsWith('/undo');
        checkIns = {...checkIns, ready: undo ? [...checkIns.ready, ready(id, SEED_NOW, {mark_done: MARK_RENT})] : checkIns.ready.filter(one => one.check_in_id !== id)};
        return json({id: undo ? 41 : 40, target: 'item', target_id: undo ? 8 : 80, kind: undo ? 'item_reopen' : 'item_complete', state: 'pending', provider: 'todoist'});
      }
      if (method === 'POST' && path.endsWith('/done')) checkIns = {...checkIns, ready: checkIns.ready.filter(one => `/alfred/check-ins/${one.check_in_id}/done` !== path)};
      if (method === 'POST' && path.endsWith('/again')) {
        const id = Number(path.split('/')[3]);
        const asked = {...[...checkIns.ready, ...checkIns.earlier].find(one => one.check_in_id === id) ?? card.check_in!, status: 'upcoming' as const, due_at: (JSON.parse(String(init!.body)) as {due_at: string}).due_at};
        checkIns = {ready: checkIns.ready.filter(one => one.check_in_id !== id), upcoming: [...checkIns.upcoming, asked], earlier: checkIns.earlier.filter(one => one.check_in_id !== id)};
        if (card.check_in_id === id) card = {...card, check_in: asked};
        return json(asked);
      }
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

test('Change time: the editor\'s day and time pickers, offering only moments still to come, Save sending only the time', async () => {
  await renderAnswer();
  await userEvent.click(theCard().getByRole('button', {name: 'Change time'}));
  const day = theCard().getByLabelText('Day');
  const time = theCard().getByLabelText('Time');
  // Today, its 9:00 AM gone by: the day's first time still ahead. A time gone by typed goes back.
  await userEvent.clear(day);
  await userEvent.type(day, 'today{Enter}');
  await expect.element(time).toHaveValue('9:15 AM');
  await userEvent.clear(time);
  await userEvent.type(time, '8a{Enter}');
  await expect.element(time).toHaveValue('9:15 AM');
  await expect.element(theCard().getByRole('alert')).not.toBeInTheDocument();
  // Its list starts there; the month greys out the days gone by.
  await userEvent.click(time);
  await expect.poll(() => theCard().getByRole('option').all()[0]?.element().textContent).toBe('9:15 AM');
  await userEvent.click(day);
  await expect.element(theCard().getByRole('button', {name: '2026-10-06'})).toBeDisabled();
  await expect.element(theCard().getByRole('button', {name: '2026-10-07'})).toBeEnabled();
  await userEvent.keyboard('{Escape}');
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

const carWash = {item_id: 7, title: 'Car Wash', day: null, done: false};

test('"only if it\'s not done": the card names the task it\'s skipped for, still waiting', async () => {
  card = {...card, check_in: checkIn({condition: [carWash]})};
  await renderAnswer();
  await expect.poll(textOf(theCard())).toContain('· Waiting');
  await expect.element(theCard().getByText('Skipped if Car Wash is done first')).toBeVisible();
  await expect.element(theCard().getByRole('button', {name: 'Change time'})).toBeVisible();
});

test('on hold, its task done: Skipped, saying so, with Change time and Cancel still', async () => {
  card = {...card, check_in: checkIn({condition: [{...carWash, done: true}], held: true})};
  await renderAnswer();
  await expect.poll(textOf(theCard())).toContain('· Skipped');
  await expect.element(theCard().getByText('Car Wash is done')).toBeVisible();
  await expect.element(theCard().getByText('Fri 9:00 AM')).toBeVisible();
  await expect.element(theCard().getByRole('button', {name: 'Change time'})).toBeVisible();
  await expect.element(theCard().getByRole('button', {name: 'Cancel'})).toBeVisible();
});

test('skipped at its time: Skipped, its task was done, with nothing to press', async () => {
  card = {...card, check_in: checkIn({condition: [{...carWash, done: true}], status: 'closed', closed_as: 'skipped', closed_at: FRIDAY_9})};
  await renderAnswer();
  await expect.poll(textOf(theCard())).toContain('· Skipped');
  await expect.element(theCard().getByText('Car Wash was done')).toBeVisible();
  expect(theCard().getByRole('button').elements()).toEqual([]);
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

test('read: when it ran, with Open conversation and Ask again', async () => {
  card = {...card, check_in: ready(2, '2026-10-06T16:00:00.000Z', {status: 'closed', closed_as: 'read'})};
  await renderAnswer();
  await expect.poll(textOf(theCard())).toContain('Ran Yesterday 9:00 AM');
  await expect.element(theCard().getByRole('button', {name: 'Open conversation'})).toBeVisible();
  await expect.element(theCard().getByRole('button', {name: 'Ask again'})).toBeVisible();
  await expect.element(theCard().getByRole('button', {name: 'Done'})).not.toBeInTheDocument();
});

test('Ask again on the card: Tomorrow at the hour it ran, asking again at that time at once, with Change time and Cancel, sent once the toast goes', async () => {
  card = {...card, check_in: ready(2, '2026-10-07T16:00:00.000Z')};
  checkIns = {ready: [card.check_in!], upcoming: [], earlier: []};
  await renderAnswer();
  await userEvent.click(theCard().getByRole('button', {name: 'Ask again'}));
  await userEvent.click(page.getByRole('menuitem', {name: /^Tomorrow/}));
  await expect.poll(textOf(theCard())).toContain('Asking again');
  await expect.element(theCard().getByText('Tomorrow 9:00 AM')).toBeVisible();
  await expect.element(theCard().getByRole('button', {name: 'Change time'})).toBeVisible();
  await expect.element(theCard().getByRole('button', {name: 'Cancel'})).toBeVisible();
  await expect.element(page.getByText('Asking again tomorrow 9:00 AM')).toBeVisible();
  expect(sent).toEqual([]);
  dismissToast();
  await expect.poll(() => sent).toEqual([{method: 'POST', path: '/alfred/check-ins/2/again', body: {due_at: '2026-10-08T16:00:00.000Z'}}]);
  await expect.poll(textOf(theCard())).toContain('Asking again');
});

test('Ask again\'s Undo: the card is as it was, and nothing is sent', async () => {
  card = {...card, check_in: ready(2, '2026-10-07T16:00:00.000Z')};
  checkIns = {ready: [card.check_in!], upcoming: [], earlier: []};
  await renderAnswer();
  await userEvent.click(theCard().getByRole('button', {name: 'Ask again'}));
  await userEvent.click(page.getByRole('menuitem', {name: /^Tomorrow/}));
  await expect.poll(textOf(theCard())).toContain('Asking again');
  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.poll(textOf(theCard())).toContain('Ready to read');
  await expect.element(page.getByText('Asking again tomorrow 9:00 AM')).not.toBeInTheDocument();
  expect(sent).toEqual([]);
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

test('the band: Ask again\'s choices each at the hour it ran, from today; one sends its time and brings the next', async () => {
  checkIns = {ready: [ready(3, '2026-10-07T16:05:00.000Z', {asked: 'Check on Sam tomorrow'}), ready(2, '2026-10-07T16:00:00.000Z', {due_at: '2026-10-06T23:30:00.000Z'})], upcoming: [], earlier: []};
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main"><CheckInBand route={INBOX} /><ToastPill /></div>);
  const band = page.getByRole('region', {name: 'Check-in ready to read'});
  await userEvent.click(band.getByRole('button', {name: 'Ask again'}));
  const items = page.getByRole('menuitem');
  await expect.poll(() => items.all().map(item => item.element().textContent)).toEqual([
    'TomorrowThu, Oct 8, 4:30 PM', 'In 3 daysSat, Oct 10, 4:30 PM', 'Next weekWed, Oct 14, 4:30 PM', 'Pick a time…',
  ]);
  await userEvent.click(page.getByRole('menuitem', {name: /^In 3 days/}));
  await expect.poll(textOf(band)).toContain('“Check on Sam tomorrow”');
  await expect.element(page.getByText('Asking again Sat 4:30 PM')).toBeVisible();
  dismissToast();
  await expect.poll(() => sent).toEqual([{method: 'POST', path: '/alfred/check-ins/2/again', body: {due_at: '2026-10-10T23:30:00.000Z'}}]);
});

test('the band: Pick a time, the days gone by greyed out, Esc back to the choices; Save sends the time picked', async () => {
  checkIns = {ready: [ready(2, '2026-10-07T16:00:00.000Z')], upcoming: [], earlier: []};
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main"><CheckInBand route={INBOX} /><ToastPill /></div>);
  const band = page.getByRole('region', {name: 'Check-in ready to read'});
  await userEvent.click(band.getByRole('button', {name: 'Ask again'}));
  await userEvent.click(page.getByRole('menuitem', {name: 'Pick a time…'}));
  const panel = page.getByRole('dialog', {name: 'Ask again at'});
  await expect.element(panel.getByLabelText('Day')).toHaveValue('Thu, Oct 8');
  await expect.element(panel.getByLabelText('Time')).toHaveValue('9:00 AM');
  await userEvent.click(panel.getByLabelText('Day'));
  await expect.element(panel.getByRole('button', {name: '2026-10-06'})).toBeDisabled();
  await userEvent.keyboard('{Escape}');
  // Esc closes an open list first, then goes back to the choices.
  await userEvent.click(panel.getByLabelText('Time'));
  await expect.element(panel.getByRole('listbox')).toBeVisible();
  await userEvent.keyboard('{Escape}');
  await expect.element(panel.getByRole('listbox')).not.toBeInTheDocument();
  await userEvent.keyboard('{Escape}');
  await expect.element(page.getByRole('menuitem', {name: /^Tomorrow/})).toBeVisible();
  await userEvent.click(page.getByRole('menuitem', {name: 'Pick a time…'}));
  const time = page.getByRole('dialog', {name: 'Ask again at'}).getByLabelText('Time');
  await userEvent.clear(time);
  await userEvent.type(time, '2p{Enter}');
  await userEvent.click(page.getByRole('dialog', {name: 'Ask again at'}).getByRole('button', {name: 'Save'}));
  await expect.element(band).not.toBeInTheDocument();
  dismissToast();
  await expect.poll(() => sent).toEqual([{method: 'POST', path: '/alfred/check-ins/2/again', body: {due_at: '2026-10-08T21:00:00.000Z'}}]);
});

test('Ask again near the left of what clips it: Pick a time\'s wider panel moves in, so none of it is cut off', async () => {
  await render(<div data-testid="pane" style={{overflow: 'hidden', width: 600, height: 400, padding: 24}}><AskAgain dueAt="2026-10-07T16:00:00.000Z" onPick={async () => {}} /></div>);
  await userEvent.click(page.getByRole('button', {name: 'Ask again'}));
  await userEvent.click(page.getByRole('menuitem', {name: 'Pick a time…'}));
  const panel = page.getByRole('dialog', {name: 'Ask again at'});
  await expect.element(panel).toBeVisible();
  const pane = page.getByTestId('pane').element().getBoundingClientRect();
  await expect.poll(() => panel.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(pane.left);
  expect(panel.element().getBoundingClientRect().right).toBeLessThanOrEqual(pane.right);
});

test('the band: Mark done only on a finding resting on one open task; it sends Mark done, says so with Undo, and brings the next; Undo sends the item its completion left', async () => {
  checkIns = {ready: [ready(3, '2026-10-07T16:05:00.000Z', {asked: 'Check on Sam tomorrow'}), ready(2, '2026-10-07T16:00:00.000Z', {mark_done: MARK_RENT})], upcoming: [], earlier: []};
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main"><CheckInBand route={INBOX} /><ToastPill /></div>);
  const band = page.getByRole('region', {name: 'Check-in ready to read'});
  await expect.poll(() => band.getByRole('button').all().map(button => button.element().textContent)).toEqual(['Open conversation', 'Mark done', 'Ask again', 'Done']);
  await userEvent.click(band.getByRole('button', {name: 'Mark done'}));
  await expect.poll(() => sent).toEqual([{method: 'POST', path: '/alfred/check-ins/2/mark-done', body: null}]);
  await expect.element(page.getByText('Completed Pay rent')).toBeVisible();
  // The next has nothing it could mark done.
  await expect.poll(textOf(band)).toContain('“Check on Sam tomorrow”');
  await expect.element(band.getByRole('button', {name: 'Mark done'})).not.toBeInTheDocument();
  document.documentElement.setAttribute('data-hold-toast', '');
  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.poll(() => sent.at(-1)).toEqual({method: 'POST', path: '/alfred/check-ins/2/mark-done/undo', body: {item_id: 80}});
});

test('the band: a run that couldn\'t go says why, with Done alone', async () => {
  checkIns = {ready: [checkIn({status: 'ready', ran_at: SEED_NOW, error: 'Alfred needs an Anthropic key in Settings › AI.'})], upcoming: [], earlier: []};
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main"><CheckInBand route={INBOX} /></div>);
  const band = page.getByRole('region', {name: 'Check-in ready to read'});
  await expect.poll(textOf(band)).toContain('Couldn’t check. Alfred needs an Anthropic key in Settings › AI.');
  await expect.element(band.getByRole('button', {name: 'Done'})).toBeVisible();
  await expect.element(band.getByRole('button', {name: 'Open conversation'})).not.toBeInTheDocument();
  await expect.element(band.getByRole('button', {name: 'Ask again'})).not.toBeInTheDocument();
});

const reminder = () => checkIn({check_in_id: 6, title: 'Call the dentist', what: 'Call the dentist about the crown', asked: 'Just remind me at 4 to call the dentist, no task', status: 'ready', ran_at: SEED_NOW, set_from: 'reminder'});

test('the band: a reminder says Reminder, the user\'s words and its own, with Ask again and Done and no way to a chat', async () => {
  checkIns = {ready: [reminder()], upcoming: [], earlier: []};
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main"><CheckInBand route={INBOX} /></div>);
  const band = page.getByRole('region', {name: 'Check-in ready to read'});
  await expect.poll(textOf(band)).toContain('Reminder · “Just remind me at 4 to call the dentist, no task”');
  await expect.poll(textOf(band)).toContain('Call the dentist about the crown');
  await expect.poll(textOf(band)).not.toContain('Couldn’t');
  await expect.element(band.getByRole('button', {name: 'Ask again'})).toBeVisible();
  await expect.element(band.getByRole('button', {name: 'Done'})).toBeVisible();
  await expect.poll(() => band.getByRole('button').all().length).toBe(2);
});

test('the phone: a reminder\'s card has its words with Ask again and Done, and no Open conversation', async () => {
  await page.viewport(390, 844);
  checkIns = {ready: [reminder()], upcoming: [], earlier: []};
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main" style={{position: 'relative', height: 844}}><PhoneAlfred route={INBOX} /></div>);
  const phoneCard = page.getByRole('region', {name: 'Check-in ready to read'});
  await expect.poll(textOf(phoneCard)).toContain('Call the dentist about the crown');
  await expect.element(phoneCard.getByRole('button', {name: 'Ask again'})).toBeVisible();
  await expect.element(phoneCard.getByRole('button', {name: 'Done'})).toBeVisible();
  await expect.poll(() => phoneCard.getByRole('button').all().length).toBe(2);
});

test('the band: a re-run that couldn\'t go keeps Done alone, though its chat is there', async () => {
  checkIns = {ready: [ready(2, SEED_NOW, {error: 'Alfred needs an Anthropic key in Settings › AI.'})], upcoming: [], earlier: []};
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main"><CheckInBand route={INBOX} /></div>);
  const band = page.getByRole('region', {name: 'Check-in ready to read'});
  await expect.element(band.getByRole('button', {name: 'Done'})).toBeVisible();
  await expect.poll(() => band.getByRole('button').all().length).toBe(1);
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

test('the phone: with Mark done, Open conversation keeps its own row, Mark done and Ask again share the next, and Done takes the row under them', async () => {
  await page.viewport(390, 844);
  checkIns = {ready: [ready(2, SEED_NOW, {mark_done: MARK_RENT})], upcoming: [], earlier: []};
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main" style={{position: 'relative', height: 844}}><PhoneAlfred route={INBOX} /></div>);
  const phoneCard = page.getByRole('region', {name: 'Check-in ready to read'});
  await expect.element(phoneCard.getByRole('button', {name: 'Mark done'})).toBeVisible();
  const rect = (name: string) => phoneCard.getByRole('button', {name}).element().getBoundingClientRect();
  const [whole, open, mark, again, done] = [phoneCard.element().getBoundingClientRect(), rect('Open conversation'), rect('Mark done'), rect('Ask again'), rect('Done')];
  expect(open.bottom).toBeLessThanOrEqual(mark.top);
  expect(mark.top).toBe(again.top);
  expect(mark.right).toBeLessThanOrEqual(again.left);
  expect(again.bottom).toBeLessThanOrEqual(done.top);
  for (const button of [open, mark, again, done]) expect(button.left >= whole.left && button.right <= whole.right && button.bottom <= whole.bottom).toBe(true);
});

test('the phone: the pill grows into the card, Open conversation on its own row over Ask again and Done side by side', async () => {
  await page.viewport(390, 844);
  checkIns = {ready: [ready(2, SEED_NOW)], upcoming: [], earlier: []};
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main" style={{position: 'relative', height: 844}}><PhoneAlfred route={INBOX} /></div>);
  const phoneCard = page.getByRole('region', {name: 'Check-in ready to read'});
  await expect.poll(textOf(phoneCard)).toContain('“Remind me if Jordan hasn’t replied about parking by Friday” · Mon 11:20 AM');
  await expect.element(phoneCard.getByRole('button', {name: 'Open conversation'})).toBeVisible();
  await expect.element(phoneCard.getByRole('button', {name: 'Done'})).toBeVisible();
  await expect.element(page.getByRole('button', {name: 'Ask Alfred'})).not.toBeInTheDocument();
  // Ask again and Done share the row under Open conversation, all inside the card.
  const rect = (name: string) => phoneCard.getByRole('button', {name}).element().getBoundingClientRect();
  const [whole, open, again, done] = [phoneCard.element().getBoundingClientRect(), rect('Open conversation'), rect('Ask again'), rect('Done')];
  expect(open.bottom).toBeLessThanOrEqual(again.top);
  expect(again.right).toBeLessThanOrEqual(done.left);
  expect(again.top).toBe(done.top);
  for (const button of [open, again, done]) expect(button.left >= whole.left && button.right <= whole.right).toBe(true);
  // Its choices in a sheet; one sends its time.
  await userEvent.click(phoneCard.getByRole('button', {name: 'Ask again'}));
  await userEvent.click(page.getByRole('button', {name: /^Next week/}));
  await expect.element(phoneCard).not.toBeInTheDocument();
  dismissToast();
  await expect.poll(() => sent).toEqual([{method: 'POST', path: '/alfred/check-ins/2/again', body: {due_at: '2026-10-14T16:00:00.000Z'}}]);
});

test('the phone: Ask again\'s Pick a time is iOS\'s own day and time pickers, the days gone by not offered, a time gone by holding Save back', async () => {
  await page.viewport(390, 844);
  checkIns = {ready: [ready(2, SEED_NOW)], upcoming: [], earlier: []};
  setCached(CHECK_INS_PATH, checkIns);
  await render(<div className="main" style={{position: 'relative', height: 844}}><PhoneAlfred route={INBOX} /><ToastPill /></div>);
  await userEvent.click(page.getByRole('region', {name: 'Check-in ready to read'}).getByRole('button', {name: 'Ask again'}));
  await userEvent.click(page.getByRole('button', {name: 'Pick a time…'}));
  const sheet = page.getByRole('dialog', {name: 'Ask again at'});
  const day = sheet.getByLabelText('Day');
  const time = sheet.getByLabelText('Time');
  await expect.element(day).toHaveAttribute('type', 'date');
  await expect.element(day).toHaveAttribute('min', '2026-10-07');
  await expect.element(day).toHaveValue('2026-10-08');
  await expect.element(time).toHaveAttribute('type', 'time');
  await expect.element(time).toHaveValue('09:00');
  // Today at 8:00 AM, before the seed's 9:12.
  await userEvent.fill(day, '2026-10-07');
  await userEvent.fill(time, '08:00');
  await expect.element(sheet.getByRole('alert')).toHaveTextContent('Pick a time still to come');
  await expect.element(sheet.getByRole('button', {name: 'Save'})).toBeDisabled();
  await userEvent.fill(day, '2026-10-12');
  await userEvent.fill(time, '14:30');
  await expect.element(sheet.getByText('Mon, Oct 12')).toBeVisible();
  await expect.element(sheet.getByText('2:30 PM')).toBeVisible();
  await userEvent.click(sheet.getByRole('button', {name: 'Save'}));
  await expect.element(page.getByText('Asking again Mon 2:30 PM')).toBeVisible();
  dismissToast();
  await expect.poll(() => sent).toEqual([{method: 'POST', path: '/alfred/check-ins/2/again', body: {due_at: '2026-10-12T21:30:00.000Z'}}]);
});

test('the phone: Change time on the card is iOS\'s own day and time pickers; Save sends the time picked', async () => {
  await page.viewport(390, 844);
  await render(<div style={{width: 390}}><CheckInCard card={card} now={NOW} timeZone={ZONE} phone /><ToastPill /></div>);
  await userEvent.click(theCard().getByRole('button', {name: 'Change time'}));
  const day = theCard().getByLabelText('Day');
  const time = theCard().getByLabelText('Time');
  await expect.element(day).toHaveAttribute('type', 'date');
  await expect.element(day).toHaveValue('2026-10-09');
  await expect.element(time).toHaveAttribute('type', 'time');
  await expect.element(time).toHaveValue('09:00');
  await userEvent.fill(time, '15:00');
  card = {...card, check_in: checkIn({due_at: '2026-10-09T22:00:00.000Z'})};
  await userEvent.click(theCard().getByRole('button', {name: 'Save'}));
  await expect.poll(() => sent).toEqual([{method: 'PATCH', path: '/alfred/check-ins/2', body: {due_at: '2026-10-09T22:00:00.000Z'}}]);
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
