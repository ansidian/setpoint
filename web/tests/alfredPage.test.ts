// Alfred's page's words and small rules (logic/alfredPage.ts), as
// tables: a run's moment, an Earlier row's day and how it closed, what the editor may save, how
// long chats are kept, what a check-in's card in Alfred's answer says, and which waiting result the
// band (and the phone's card) shows, with its count and its finding's parts, and where a search of
// the chats marks a row's text.
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import type {CheckInOut} from '@setpoint/shared';
import {bandCheckIn, chatWordRuns, checkInCardLine, checkInProblem, closedLine, conditionLine, emailCheckIn, findingParts, keptLine, pastDay, pastWhen, taskCheckIn} from '../src/logic/alfredPage.ts';
import {segments} from '../src/logic/search.ts';
import {instantAt} from '../src/logic/format.ts';

/** A wall-clock time in the seed's zone as an instant. */
const zoned = (date: string, time: string) => instantAt(date, Number(time.slice(0, 2)) * 60 + Number(time.slice(3)), SEED_TIME_ZONE);

const NOW = Date.parse(SEED_NOW);

describe('when a check-in ran', () => {
  test.each([
    ['today: the time', zoned('2026-10-07', '09:00'), '9:00 AM', 'Today'],
    ['yesterday', zoned('2026-10-06', '18:00'), 'Yesterday 6:00 PM', 'Yesterday'],
    ['this week: the weekday', zoned('2026-10-03', '09:00'), 'Sat 9:00 AM', 'Sat'],
    ['earlier: the date', zoned('2026-09-21', '08:30'), 'Sep 21, 8:30 AM', 'Sep 21'],
    ['another year: with it', zoned('2025-12-30', '08:30'), 'Dec 30, 2025, 8:30 AM', 'Dec 30, 2025'],
  ])('%s', (_, at, when, day) => {
    expect(pastWhen(at, NOW, SEED_TIME_ZONE)).toBe(when);
    expect(pastDay(at, NOW, SEED_TIME_ZONE)).toBe(day);
  });
});

describe('how an Earlier check-in closed', () => {
  test.each([
    ['closed quietly, with its finding', {closed_as: 'quiet', closed_at: zoned('2026-10-06', '18:00'), finding: 'Nothing new from Sam.'}, 'Closed quietly · Nothing new from Sam.'],
    ['closed quietly, no finding', {closed_as: 'quiet', closed_at: zoned('2026-10-06', '18:00'), finding: null}, 'Closed quietly'],
    ['Done, earlier in the week', {closed_as: 'done', closed_at: zoned('2026-10-03', '11:45'), finding: 'Your bill is ready.'}, 'Done Sat'],
    ['read today', {closed_as: 'read', closed_at: zoned('2026-10-07', '09:05'), finding: null}, 'Read today'],
    ['Done yesterday', {closed_as: 'done', closed_at: zoned('2026-10-06', '09:05'), finding: null}, 'Done yesterday'],
    ['skipped at its time, its task done', {closed_as: 'skipped', closed_at: zoned('2026-10-06', '09:00'), finding: null, condition: [{item_id: 7, title: 'Car Wash', day: null, done: true}]}, 'Skipped · Car Wash was done'],
  ] as const)('%s', (_, checkIn, line) => {
    expect(closedLine(checkIn, NOW, SEED_TIME_ZONE)).toBe(line);
  });
});

describe('the check-in editor\'s Save', () => {
  test.each([
    ['what and a time to come', 'Has Parkside replied?', zoned('2026-10-12', '09:00'), null],
    ['nothing to check', '  ', zoned('2026-10-12', '09:00'), 'Say what Alfred will check'],
    ['too long', 'x'.repeat(501), zoned('2026-10-12', '09:00'), 'At most 500 characters'],
    ['a time already past', 'Has Parkside replied?', zoned('2026-10-07', '09:00'), 'Pick a time still to come'],
    ['now itself', 'Has Parkside replied?', SEED_NOW, 'Pick a time still to come'],
  ])('%s', (_, what, dueAt, problem) => {
    expect(checkInProblem(what, dueAt, NOW)).toBe(problem);
  });
});

test.each([
  [1, 'Chats are kept until you delete them, and archived after a day untouched'],
  [7, 'Chats are kept until you delete them, and archived after 7 days untouched'],
  [30, 'Chats are kept until you delete them, and archived after 30 days untouched'],
  [null, 'Chats are kept until you delete them'],
])('the new chat pane\'s foot, archiving after %s', (days, line) => {
  expect(keptLine(days)).toBe(line);
});

const checkIn = (fields: Partial<CheckInOut> = {}): CheckInOut => ({
  check_in_id: 2, title: 'Parkside’s confirmation', what: 'Has Parkside confirmed?', asked: 'Remind me by Friday', asked_at: SEED_NOW, note: '',
  due_at: zoned('2026-10-09', '09:00'), status: 'upcoming', closed_as: null, ran_at: null, closed_at: null, finding: null, result: null, error: null,
  chat: null, run: null, sources: [], items: [], runs: [], condition: [], held: false, mark_done: null, set_from: null, ...fields,
});

const carWash = {item_id: 7, title: 'Car Wash', day: null, done: false};
const plants = {item_id: 8, title: 'Water the plants', day: '2026-10-09', done: false};

describe('what an "only if it\'s not done" check-in says of its condition', () => {
  test.each([
    ['an ordinary one: nothing', checkIn(), null],
    ['waiting: when it\'s skipped', checkIn({condition: [carWash]}), 'Skipped if Car Wash is done first'],
    ['a repeating task: by the day it was due when set', checkIn({condition: [plants]}), 'Skipped if Water the plants, Friday is done first'],
    ['due over a week off: by its date', checkIn({condition: [{...plants, day: '2026-10-21'}]}), 'Skipped if Water the plants, Oct 21 is done first'],
    ['due over a week ago: by its date', checkIn({condition: [{...plants, day: '2026-09-23'}]}), 'Skipped if Water the plants, Sep 23 is done first'],
    ['two tasks', checkIn({condition: [carWash, plants]}), 'Skipped if Car Wash and Water the plants, Friday are done first'],
    ['three tasks', checkIn({condition: [carWash, {...carWash, title: 'Pay rent'}, {...carWash, title: 'Call Mom'}]}), 'Skipped if Car Wash, Pay rent and Call Mom are done first'],
    ['on hold: its task done', checkIn({condition: [{...carWash, done: true}], held: true}), 'Car Wash is done'],
    ['on hold: both done', checkIn({condition: [{...carWash, done: true}, {...plants, done: true}], held: true}), 'Car Wash and Water the plants, Friday are done'],
    ['skipped at its time', checkIn({condition: [carWash], status: 'closed', closed_as: 'skipped'}), 'Car Wash was done'],
    ['ran: nothing more to say of it', checkIn({condition: [carWash], status: 'ready', ran_at: SEED_NOW}), null],
  ])('%s', (_, given, line) => {
    expect(conditionLine(given, NOW, SEED_TIME_ZONE)).toBe(line);
  });
});

describe('a task\'s upcoming check-in, as its detail and menu show it', () => {
  const task = {key: '7', id: 7, kind: 'task' as const, calendar_id: 1, title: 'Car Wash', date: null, start: null, all_day: false, occurrence_start: null};
  const friday = checkIn({check_in_id: 3, items: [task]});
  const monday = checkIn({check_in_id: 4, items: [task], due_at: zoned('2026-10-12', '09:00')});
  const skipped = checkIn({check_in_id: 5, condition: [carWash]});
  test.each([
    ['none', [], null],
    ['one resting on it', [friday], 3],
    ['one on another task', [checkIn({items: [{...task, id: 9}]})], null],
    ['one skipped once it\'s done', [skipped], 5],
    ['the soonest of two', [monday, friday], 3],
  ])('%s', (_, upcoming, id) => {
    expect(taskCheckIn(upcoming, 7)?.check_in_id ?? null).toBe(id);
  });
});

describe('a conversation\'s upcoming check-in, as its emails\' menus show it', () => {
  const source = (message_id: number) => ({message_id, account_id: 1, subject: 'Lease renewal terms', organisation: null, from_name: 'Parkside', received_at: SEED_NOW, pinned: false});
  const friday = checkIn({check_in_id: 3, items: [], condition: [], sources: [source(31)]});
  const monday = checkIn({check_in_id: 4, items: [], condition: [], sources: [source(31)], due_at: zoned('2026-10-12', '09:00')});
  const laterMonday = checkIn({check_in_id: 5, items: [], condition: [], sources: [source(33)], due_at: zoned('2026-10-12', '09:00')});
  // The conversation: email 31, then the reply 33.
  test.each([
    ['none', [], null],
    ['one on the later email', [laterMonday], 5],
    ['one on another conversation', [checkIn({items: [], condition: [], sources: [source(32)]})], null],
    ['one on an earlier email, found from a later one', [friday], 3],
    ['the soonest of two', [monday, friday], 3],
    ['the soonest of two on different emails', [laterMonday, friday], 3],
  ])('%s', (_, upcoming, id) => {
    expect(emailCheckIn(upcoming, [31, 33])?.check_in_id ?? null).toBe(id);
  });
});

describe('what a check-in\'s card in his answer says', () => {
  const due = zoned('2026-10-09', '09:00');
  test.each([
    ['waiting at the time he set', {check_in: checkIn()}, 'waiting', 'Waiting'],
    ['its time changed, here or in Check-ins', {check_in: checkIn({due_at: zoned('2026-10-09', '15:00')})}, 'changed', 'Time changed'],
    ['ran, waiting to be read', {check_in: checkIn({status: 'ready', ran_at: due, finding: 'No reply.'})}, 'ready', 'Ready to read'],
    ['couldn\'t run', {check_in: checkIn({status: 'ready', ran_at: due, error: 'No key.'})}, 'failed', 'Couldn’t check'],
    ['read or done: when it ran', {check_in: checkIn({status: 'closed', closed_as: 'read', ran_at: zoned('2026-10-06', '09:00')})}, 'closed', 'Ran Yesterday 9:00 AM'],
    ['closed quietly', {check_in: checkIn({status: 'closed', closed_as: 'quiet', ran_at: due})}, 'quiet', 'Closed quietly'],
    ['on hold: its task done', {check_in: checkIn({condition: [{...carWash, done: true}], held: true})}, 'held', 'Skipped'],
    ['skipped at its time', {check_in: checkIn({status: 'closed', closed_as: 'skipped', condition: [carWash]})}, 'skipped', 'Skipped'],
    ['its condition still open: waiting', {check_in: checkIn({condition: [carWash]})}, 'waiting', 'Waiting'],
    ['asked again: back in Upcoming after it ran', {check_in: checkIn({due_at: zoned('2026-10-12', '09:00'), ran_at: due, finding: 'No reply.'})}, 'again', 'Asking again'],
    ['cancelled before it ran', {check_in: null, gone: 'cancelled' as const}, 'cancelled', 'Cancelled'],
    ['deleted after it ran', {check_in: null, gone: 'deleted' as const}, 'deleted', 'Deleted from Check-ins'],
  ])('%s', (_, card, state, line) => {
    expect(checkInCardLine({due_at: due, gone: null, ...card}, NOW, SEED_TIME_ZONE)).toEqual({state, line});
  });
});

describe('which waiting result the band shows', () => {
  const ran = (id: number, at: string, run: number | null) => checkIn({check_in_id: id, status: 'ready', ran_at: zoned('2026-10-07', at), run: run === null ? null : {conversation_id: run, name: 'Check-in', archived: false}});
  test.each([
    ['none waiting: no band', [], null, null],
    ['one', [ran(1, '08:00', 11)], null, {id: 1, count: 1}],
    ['several: the oldest first, counting them all', [ran(3, '09:00', 13), ran(1, '08:00', 11), ran(2, '08:30', 12)], null, {id: 1, count: 3}],
    ['the same moment: the older check-in first', [ran(5, '08:00', 15), ran(4, '08:00', 14)], null, {id: 4, count: 2}],
    ['its run chat open on Alfred\'s page: the next, not counted', [ran(1, '08:00', 11), ran(2, '08:30', 12)], 11, {id: 2, count: 1}],
    ['the only one, its run chat open: no band', [ran(1, '08:00', 11)], 11, null],
    ['one that couldn\'t run has no chat: shown whatever is open', [ran(1, '08:00', null)], 11, {id: 1, count: 1}],
  ])('%s', (_, ready, open, shown) => {
    const band = bandCheckIn(ready, open);
    expect(band && {id: band.checkIn.check_in_id, count: band.count}).toEqual(shown);
  });
});

describe('a finding as the band shows it: its first sentence bold, then the rest', () => {
  test.each([
    ['the rest after the first sentence', {finding: 'Jordan hasn’t replied.', result: 'Jordan hasn’t replied. Your last email was Mon 11:14 AM.', error: null}, {lead: 'Jordan hasn’t replied.', rest: 'Your last email was Mon 11:14 AM.'}],
    ['one sentence', {finding: 'Jordan hasn’t replied.', result: 'Jordan hasn’t replied.', error: null}, {lead: 'Jordan hasn’t replied.', rest: ''}],
    ['its spaces closed up', {finding: 'No reply.', result: 'No reply.\n\n  Nothing new.', error: null}, {lead: 'No reply.', rest: 'Nothing new.'}],
    ['a run that couldn\'t go: why', {finding: null, result: null, error: 'Alfred needs an Anthropic key in Settings › AI.'}, {lead: 'Couldn’t check.', rest: 'Alfred needs an Anthropic key in Settings › AI.'}],
  ])('%s', (_, given, parts) => {
    expect(findingParts(given)).toEqual(parts);
  });
});

describe('where a search of the chats marks a row\'s text: every place each word falls', () => {
  const marked = (text: string, query: string) => segments(text, chatWordRuns(text, query)).filter(part => part.mark).map(part => part.text);
  test.each([
    ['one word, each time, any case', 'Lease renewal: sign the lease', 'LEASE', ['Lease', 'lease']],
    ['each of several words', 'Contoso Coffee order', 'contoso order', ['Contoso', 'order']],
    ['words side by side, one mark', 'Contoso Coffee order', 'coffee contoso', ['Contoso Coffee']],
    ['inside a longer word, as the server matches', 'Renters policy renews', 'renew', ['renew']],
    ['quotes around the words aside', 'Has Parkside confirmed?', '“parkside”', ['Parkside']],
    ['a word not there', 'Lease renewal', 'cabin', []],
    ['no words', 'Lease renewal', '   ', []],
  ])('%s', (_, text, query, marks) => {
    expect(marked(text, query)).toEqual(marks);
  });
});
