// Alfred's proposal chip in his answer: one from the user's words says what, when and where with no
// "from this email", and Create sends it as it stands. A change to an existing item leads with what
// it becomes, what it was struck under it, and which of a recurring event's events change; Save
// sends only the changed fields with its scope and occurrence. Edit opens the full card in its place
// with Alfred's changes filled in and marked, Cancel comes back to the chip, and the card's Save
// sends only what differs from the item, a new repeat never for This event. Nothing is sent before Create or Save, and either one
// going through tells the server the proposal was acted on. What Alfred set beyond the title, day,
// times and place shows on one line (a change's was-line struck), and in the full card marked as
// his. A new task with a day has Remind me instead, on the chip and its card: it sends only the
// reminder, with the title and time as they stand, and the reminder takes the chip's place; refused,
// the chip says why and stays. A proposal to complete a task or delete an event or task has no Edit:
// Complete or Delete sends it at once (a recurring event's delete with its scope and occurrence) and
// the chip goes. The server is faked at fetch: the calendars, the days' items, the
// commands and the reminder.
import {EVENT_COLOR_ID_COLOURS} from '@setpoint/shared';
import type {AnswerCheckInOut, AnswerOut, CalendarOut, ItemOut, ProposalOut} from '@setpoint/shared';
import {DEFAULT_SETTINGS, SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {AnswerCard} from '../../src/app/search/AnswerCard.tsx';
import type {Alfred} from '../../src/app/search/state.ts';

const NOW = Date.parse(SEED_NOW);
const CALENDARS: CalendarOut[] = [{id: 2, provider: 'google', account_id: 1, name: 'Personal', colour: 'blueberry', position: 0, visible: true, listed: true, writable: true, event_colours: [...EVENT_COLOR_ID_COLOURS], command: null}];

const GYM_START = '2026-10-09T14:00:00.000Z';
const gym: ItemOut = {
  key: `7@${GYM_START}`, id: 7, calendar_id: 2, kind: 'event', title: 'Gym', time_zone: SEED_TIME_ZONE, recurring: true, recurrence: 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR', occurrence_start: GYM_START,
  place: null, address: null, attendees: [], reminders: [], leave_reminder: false, leave_buffer: null, project: null, done: false, done_at: null, can_reopen: false, command: null,
  all_day: false, starts_at: GYM_START, ends_at: '2026-10-09T15:00:00.000Z', start_date: null, end_date: null, due_date: null, due_at: null,
  read_only: false, birthday: false, due_string: null, time_to_leave: null, push: null, colour: null, labels: [], repeat: null, link: null, transparency: 'opaque', description: null, subtasks: [], parent_id: null,
};
const MOVED = {starts_at: '2026-10-08T14:00:00.000Z', ends_at: '2026-10-08T15:00:00.000Z'};
const CHANGE: ProposalOut = {
  kind: 'event', message_id: null, from_email: [], conflict: {free: true, label: 'Free that morning'},
  item: {kind: 'event', calendar_id: 2, title: 'Gym', all_day: false, ...MOVED, start_date: null, end_date: null, due_date: null, due_at: null, time_zone: SEED_TIME_ZONE, place: null, project: null},
  change: {item: gym, changes: {all_day: false, start_date: null, end_date: null, ...MOVED}, scope: 'this'},
};
const DENTIST: ProposalOut = {
  kind: 'event', message_id: null, from_email: [], conflict: {free: true, label: 'Free that afternoon'},
  item: {kind: 'event', calendar_id: 2, title: 'Dentist', all_day: false, starts_at: '2026-10-13T22:00:00.000Z', ends_at: '2026-10-13T23:00:00.000Z', start_date: null, end_date: null, due_date: null, due_at: null, time_zone: SEED_TIME_ZONE, place: null, project: null},
};

// Each answer its own turn: what's acted on is kept by turn for the page's life, as in the app.
let turns = 100;
const answer = (proposal: ProposalOut, turnId = ++turns): AnswerOut => ({
  conversation_id: 1, turn_id: turnId, at: SEED_NOW, question: 'Move gym to Thursday', answer: 'Ready for you to review.', emphasis: [],
  sources: [], items: [], applications: [], searched: [], proposals: [proposal], fixes: [], trail: [], stopped: false,
});
const acted = (turnId = turns) => ({method: 'POST', path: '/alfred/acted', body: {turn_id: turnId, index: 0}});
const alfredWith = (turns: AnswerOut[]): Alfred => ({open: true, turns, waiting: null, step: null, trail: [], error: null, failed: null, start: vi.fn(), ask: vi.fn(), close: vi.fn()});
const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});
const confirmed = {id: 1, target: 'item', target_id: 7, kind: 'item_update', state: 'confirmed', provider: 'google', provider_message: null, retry: null, can_retry: false, can_move_back: false, previous: null, created_at: SEED_NOW, settled_at: SEED_NOW};

const PLUMBER: ProposalOut = {
  kind: 'task', message_id: null, from_email: [], conflict: null,
  item: {kind: 'task', calendar_id: 4, title: 'Call the plumber', all_day: true, starts_at: null, ends_at: null, start_date: null, end_date: null, due_date: '2026-10-13', due_at: '2026-10-13T22:00:00.000Z', time_zone: SEED_TIME_ZONE, place: null, project: null},
};
// The reminder as the server answers it: the words and time sent, waiting.
const reminderCard = (path: string, body: {title: string; due_at: string | null}): AnswerCheckInOut => {
  const [, turnId] = /turns\/(\d+)\//.exec(path)!;
  const due = body.due_at ?? '2026-10-13T16:00:00.000Z';
  return {
    turn_id: Number(turnId), index: 0, check_in_id: 40, what: body.title, due_at: due, gone: null,
    check_in: {
      check_in_id: 40, conversation_id: 1, conversation_name: 'Plumber', archived: false, title: body.title, what: body.title, asked: 'remind me to call the plumber Tuesday at 3', asked_at: SEED_NOW,
      note: '', due_at: due, status: 'upcoming', ran_at: null, finding: null, error: null, run: null, sources: [], items: [], condition: [], mark_done: null, set_from: 'reminder',
    } as unknown as AnswerCheckInOut['check_in'],
  };
};
let refuse = false;
let reminded: AnswerCheckInOut | null = null;

let sent: {method: string; path: string; body: unknown}[] = [];
beforeEach(() => {
  sent = [];
  refuse = false;
  reminded = null;
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      sent.push({method, path: url.pathname.replace(/^\/api/, ''), body: init?.body ? JSON.parse(String(init.body)) : null});
      if (url.pathname.endsWith('/reminder')) {
        if (refuse) return new Response(JSON.stringify({error: {code: 'reminder_passed', message: 'That time has already passed.'}}), {status: 409, headers: {'content-type': 'application/json'}});
        reminded = reminderCard(url.pathname, JSON.parse(String(init!.body)));
        return json(reminded);
      }
      if (url.pathname.endsWith('/alfred/acted')) return new Response(null, {status: 204});
      // A complete or delete is answered for the item it names.
      const named = /\/items\/(\d+)\/(complete|delete)$/.exec(url.pathname);
      return json(named ? {...confirmed, target_id: Number(named[1]), kind: named[2] === 'complete' ? 'item_complete' : 'item_delete'} : confirmed);
    }
    if (url.pathname.includes('/check-ins/') && reminded) return json(reminded);
    if (url.pathname.endsWith('/calendars')) return json(CALENDARS);
    if (url.pathname.endsWith('/items')) return json({from: url.searchParams.get('from'), to: url.searchParams.get('to'), items: url.searchParams.get('from') === '2026-10-09' ? [gym] : []});
    if (url.pathname.endsWith('/settings')) return json({...DEFAULT_SETTINGS, reminders: {event_minutes_before: null, task_time: null}, time_to_leave: {enabled: true, buffer_minutes: 5}, todoist: {default_project: null}});
    // Settings › AI's keys. Every other list (accounts) is empty.
    if (url.pathname.endsWith('/ai')) return json({keys: {anthropic: true}});
    return json([]);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const card = (list: AnswerOut[]) => <div style={{width: 560}}><AnswerCard alfred={alfredWith(list)} scoped={false} openId={null} accounts={new Map()} now={NOW} timeZone={SEED_TIME_ZONE} onOpen={vi.fn()} /></div>;
const show = (proposal: ProposalOut) => render(card([answer(proposal)]));

test('a proposal from the user\'s words says what, when and where, not from an email; Create sends it and the chip goes', async () => {
  await show(DENTIST);
  const chip = page.getByRole('region', {name: 'Proposal: add to calendar'});
  await expect.element(chip.getByText('Dentist')).toBeVisible();
  await expect.element(chip.getByText('Tue, Oct 13 · 3:00 – 4:00 PM')).toBeVisible();
  await expect.element(chip.getByText('Personal')).toBeVisible();
  expect(chip.element().textContent).not.toContain('from this email');
  expect(sent).toEqual([]);
  await chip.getByRole('button', {name: 'Create event'}).click();
  await expect.poll(() => sent).toEqual([{method: 'POST', path: '/items', body: expect.objectContaining({kind: 'event', calendar_id: 2, title: 'Dentist', starts_at: DENTIST.item.starts_at, ends_at: DENTIST.item.ends_at})}, acted()]);
  await expect.element(page.getByRole('region', {name: 'Proposal: add to calendar'})).not.toBeInTheDocument();
});

test('a change leads with what it becomes, what it was under it, and which events; Save sends only the changes', async () => {
  await show(CHANGE);
  const chip = page.getByRole('region', {name: 'Proposal: change event'});
  await expect.element(chip.getByText('Thu, Oct 8 · 7:00 – 8:00 AM')).toBeVisible();
  const was = chip.getByText('Fri, Oct 9 · 7:00 – 8:00 AM');
  await expect.element(was).toBeVisible();
  await expect.element(chip.getByText('This event only')).toBeVisible();
  expect(sent).toEqual([]);
  await chip.getByRole('button', {name: 'Save'}).click();
  await expect.poll(() => sent).toEqual([{method: 'PATCH', path: '/items/7', body: {changes: CHANGE.change!.changes, scope: 'this', occurrence_start: GYM_START}}, acted()]);
});

test('Edit opens the card with the change filled in and marked as Alfred\'s; Cancel comes back, and its Save sends only what differs', async () => {
  await show(CHANGE);
  await page.getByRole('region', {name: 'Proposal: change event'}).getByRole('button', {name: 'Edit'}).click();
  const card = page.getByRole('form', {name: 'Proposal: change event'});
  await expect.element(card.getByText('Was Fri, Oct 9 · 7:00 – 8:00 AM')).toBeVisible();
  await expect.element(card.getByRole('img', {name: 'Alfred\'s change'})).toBeVisible();
  await card.getByRole('button', {name: /^Cancel/}).click();
  await expect.element(page.getByRole('region', {name: 'Proposal: change event'})).toBeVisible();
  expect(sent).toEqual([]);

  await page.getByRole('region', {name: 'Proposal: change event'}).getByRole('button', {name: 'Edit'}).click();
  await page.getByRole('form', {name: 'Proposal: change event'}).getByRole('button', {name: /^Save/}).click();
  // A recurring event asks which of its events, Alfred's choice already picked.
  await page.getByRole('button', {name: /^Save/}).click();
  await expect.poll(() => sent).toEqual([{method: 'PATCH', path: '/items/7', body: {changes: {all_day: false, start_date: null, end_date: null, ...MOVED}, scope: 'this', occurrence_start: GYM_START}}, acted()]);
});

test('Alfred\'s change to one event, given a new repeat in the full card, is for This and following or All events', async () => {
  await show(CHANGE);
  await page.getByRole('region', {name: 'Proposal: change event'}).getByRole('button', {name: 'Edit'}).click();
  const card = page.getByRole('form', {name: 'Proposal: change event'});
  await card.getByRole('button', {name: 'Repeat'}).click();
  await page.getByRole('menuitemradio', {name: 'Daily'}).click();
  await card.getByRole('button', {name: /^Save/}).click();
  const which = page.getByRole('radiogroup', {name: 'Which events'});
  await expect.element(which.getByRole('radio', {name: /^This and following/})).toBeChecked();
  expect(which.getByRole('radio').elements()).toHaveLength(2);
  await page.getByRole('button', {name: /^Save/}).click();
  await expect.poll(() => sent).toEqual([{method: 'PATCH', path: '/items/7', body: {changes: {all_day: false, start_date: null, end_date: null, ...MOVED, recurrence: 'RRULE:FREQ=DAILY'}, scope: 'following', occurrence_start: GYM_START}}, acted()]);
});

const SET: ProposalOut = {
  ...DENTIST, alfred: ['repeat', 'reminders', 'leave_reminder', 'colour'],
  item: {...DENTIST.item, place: 'Bright Smile', reminders: [30], leave_reminder: true, leave_buffer: null, colour: 'tomato', recurrence: 'RRULE:FREQ=WEEKLY;BYDAY=TU'},
};

test('what Alfred set shows on one line under the place, and in the full card marked as his; Create sends it', async () => {
  await show(SET);
  const chip = page.getByRole('region', {name: 'Proposal: add to calendar'});
  await expect.element(chip.getByText('Weekly on Tuesday · 30 min before · Time to Leave')).toBeVisible();
  await chip.getByRole('button', {name: 'Edit'}).click();
  const full = page.getByRole('form', {name: 'Proposal: add to calendar'});
  await expect.element(full.getByRole('button', {name: 'Repeat'})).toHaveTextContent('Weekly on Tuesday');
  // His colour is the Colour button's, his mark on it.
  await expect.element(full.getByRole('button', {name: 'Colour', exact: true}).getByRole('img', {name: 'From Alfred'})).toBeVisible();
  await expect.element(full.getByText('Time to Leave')).toBeVisible();
  // Repeat, reminders and colour each carry his mark, and the foot says what it means.
  expect(full.getByRole('img', {name: 'From Alfred'}).elements()).toHaveLength(3);
  await expect.element(full.getByText('From Alfred', {exact: true})).toBeVisible();
  await full.getByRole('button', {name: /^Create event/}).click();
  await expect.poll(() => sent).toEqual([
    {method: 'POST', path: '/items', body: expect.objectContaining({reminders: [30], leave_reminder: true, leave_buffer: null, colour: 'tomato', recurrence: 'RRULE:FREQ=WEEKLY;BYDAY=TU'})}, acted(),
  ]);
});

test('a change of reminders says them as they become, and under it as they were', async () => {
  const change: ProposalOut = {...CHANGE, item: {...CHANGE.item, reminders: [60]}, change: {item: {...gym, reminders: [10]}, changes: {reminders: [60]}, scope: 'this'}};
  await show(change);
  const chip = page.getByRole('region', {name: 'Proposal: change event'});
  await expect.element(chip.getByText('1 hour before')).toBeVisible();
  const was = chip.getByText('10 min before');
  await expect.element(was).toBeVisible();
});

const reminderPost = (body: unknown, turnId = turns) => ({method: 'POST', path: `/alfred/turns/${turnId}/proposals/0/reminder`, body});

test('Remind me instead on a new task with a day: sends only the reminder, its title and time, and the reminder takes the chip\'s place', async () => {
  await show(PLUMBER);
  const chip = page.getByRole('region', {name: 'Proposal: add as task'});
  await expect.element(chip.getByRole('button', {name: 'Remind me instead'})).toBeVisible();
  expect(sent).toEqual([]);
  await chip.getByRole('button', {name: 'Remind me instead'}).click();
  // No task: nothing goes to /items, and nothing more is said to /acted (the server records it).
  await expect.poll(() => sent).toEqual([reminderPost({title: 'Call the plumber', due_date: '2026-10-13', due_at: '2026-10-13T22:00:00.000Z'})]);
  await expect.element(page.getByRole('region', {name: 'Proposal: add as task'})).not.toBeInTheDocument();
  const reminder = page.getByRole('region', {name: 'Check-in'});
  await expect.element(reminder.getByText('Reminder', {exact: true})).toBeVisible();
  await expect.element(reminder.getByText('Call the plumber')).toBeVisible();
  await expect.element(reminder.getByRole('button', {name: 'Cancel'})).toBeVisible();
});

test('Remind me instead from the full card sends the title and time as edited there', async () => {
  // The card reads the clock itself: the seed's, running on.
  vi.useFakeTimers({shouldAdvanceTime: true});
  vi.setSystemTime(NOW);
  await show(PLUMBER);
  await page.getByRole('region', {name: 'Proposal: add as task'}).getByRole('button', {name: 'Edit'}).click();
  const full = page.getByRole('form', {name: 'Proposal: add as task'});
  await userEvent.fill(full.getByLabelText('Describe the task'), 'Call the plumber about the leak');
  const time = full.getByLabelText('Start', {exact: true});
  await userEvent.clear(time);
  await userEvent.type(time, '5p{Enter}');
  await full.getByRole('button', {name: 'Remind me instead'}).click();
  await expect.poll(() => sent).toEqual([reminderPost({title: 'Call the plumber about the leak', due_date: '2026-10-13', due_at: '2026-10-14T00:00:00.000Z'})]);
  await expect.element(page.getByRole('region', {name: 'Check-in'}).getByText('Call the plumber about the leak')).toBeVisible();
});

test('a refusal stays in the chip with its words; a moment already past is greyed out and sends nothing', async () => {
  refuse = true;
  await show(PLUMBER);
  const chip = page.getByRole('region', {name: 'Proposal: add as task'});
  await chip.getByRole('button', {name: 'Remind me instead'}).click();
  await expect.element(chip.getByText('That time has already passed.')).toBeVisible();
  await expect.element(chip.getByText('Call the plumber')).toBeVisible();

  const today: ProposalOut = {...PLUMBER, item: {...PLUMBER.item, due_date: '2026-10-07', due_at: null}};
  await show(today);
  const past = page.getByRole('region', {name: 'Proposal: add as task'}).last().getByRole('button', {name: 'Remind me instead'});
  await expect.element(past).toHaveAttribute('aria-disabled', 'true');
  await expect.element(past).toHaveAttribute('data-tip', 'Already passed');
  sent = [];
  // Greyed out, it's no target for a pointer: pressed anyway, it sends nothing.
  past.element().dispatchEvent(new MouseEvent('click', {bubbles: true}));
  await expect.element(past).toBeVisible();
  expect(sent).toEqual([]);
});

test('no Remind me instead on an event, a change, a task from an email or one with no day', async () => {
  for (const proposal of [DENTIST, CHANGE, {...PLUMBER, message_id: 12, from_email: ['title' as const]}, {...PLUMBER, item: {...PLUMBER.item, due_date: null, due_at: null}}]) {
    const {unmount} = await show(proposal);
    await expect.element(page.getByRole('region', {name: /^Proposal/}).getByRole('button', {name: 'Edit'})).toBeVisible();
    expect(page.getByRole('button', {name: 'Remind me instead'}).elements()).toHaveLength(0);
    await unmount();
  }
});

const TASK: ItemOut = {...gym, key: '48', id: 48, kind: 'task', calendar_id: 4, title: 'Call the bank', recurring: false, recurrence: null, occurrence_start: null,
  all_day: true, starts_at: null, ends_at: null, due_date: '2026-10-08', due_at: null};
const COMPLETE: ProposalOut = {kind: 'task', message_id: null, from_email: [], conflict: null,
  item: {kind: 'task', calendar_id: 4, title: 'Call the bank', all_day: true, starts_at: null, ends_at: null, start_date: null, end_date: null, due_date: '2026-10-08', due_at: null, time_zone: SEED_TIME_ZONE, place: null, project: null},
  close: {kind: 'complete', item: TASK, scope: 'all'}};
const DELETE: ProposalOut = {...CHANGE, change: undefined, item: {...CHANGE.item, starts_at: GYM_START, ends_at: gym.ends_at}, close: {kind: 'delete', item: gym, scope: 'this'}};

test('a proposal to complete a task has Complete and no Edit; Complete sends it and the chip goes', async () => {
  await show(COMPLETE);
  const chip = page.getByRole('region', {name: 'Proposal: complete task'});
  await expect.element(chip.getByText('Call the bank')).toBeVisible();
  expect(chip.getByRole('button', {name: 'Edit'}).query()).toBeNull();
  expect(sent).toEqual([]);
  await chip.getByRole('button', {name: 'Complete'}).click();
  await expect.poll(() => sent).toEqual([{method: 'POST', path: '/items/48/complete', body: {done: true, occurrence_date: null}}, acted()]);
  await expect.element(page.getByRole('region', {name: 'Proposal: complete task'})).not.toBeInTheDocument();
});

test('a proposal to delete one event of a repeating series says which, and Delete sends its scope and occurrence', async () => {
  await show(DELETE);
  const chip = page.getByRole('region', {name: 'Proposal: delete event'});
  await expect.element(chip.getByText('This event only')).toBeVisible();
  expect(chip.getByRole('button', {name: 'Edit'}).query()).toBeNull();
  await chip.getByRole('button', {name: 'Delete'}).click();
  await expect.poll(() => sent).toEqual([{method: 'POST', path: '/items/7/delete', body: {scope: 'this', occurrence_start: GYM_START}}, acted()]);
  await expect.element(page.getByRole('region', {name: 'Proposal: delete event'})).not.toBeInTheDocument();
});
