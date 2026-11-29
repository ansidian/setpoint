// What Setpoint keeps on the device for reading offline, as tables: which answers are kept, how
// long an opened email stays, the calendar's window, and how a range inside it is answered from it.
import type {ItemOut, ItemsOut, WeatherDayOut} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {calendarWindow, keptKind, keptStays, offlineSinceText, rangeOf, weatherWithin, itemsWithin} from '../src/logic/offline.ts';
import type {KeptKind} from '../src/logic/offline.ts';

const ZONE = 'America/Los_Angeles';
const DAY = 86_400_000;

describe('which answers are kept', () => {
  test.each<[string, KeptKind | null]>([
    // The frame.
    ['/settings', 'frame'],
    ['/accounts', 'frame'],
    ['/calendars', 'frame'],
    ['/todoist/projects', 'frame'],
    // The Inbox as last loaded: its groups, All's first page of days, the counts, the day's pane.
    ['/mail/inbox', 'frame'],
    ['/mail/all?limit=100', 'frame'],
    ['/mail/counts', 'frame'],
    ['/mail/day', 'frame'],
    // Emails and conversations opened.
    ['/mail/conversations/12', 'email'],
    ['/mail/messages/12', 'email'],
    // Calendar and tasks, from the window.
    ['/items?from=2026-11-01&to=2026-12-01', 'calendar'],
    ['/weather?from=2026-11-01&to=2026-12-01', 'calendar'],
    // Nothing else.
    ['/me', null],
    ['/mail/all?limit=100&before=2026-10-01T00%3A00%3A00Z', null],
    ['/mail/sent?limit=100', null],
    ['/mail/snoozed', null],
    ['/mail/drafts', null],
    ['/mail/messages/12/attachments/3', null],
    ['/mail/conversations/abc', null],
    ['/items/12', null],
    ['/items', null],
    ['/news/stories', null],
    ['/jobs', null],
    ['/search?q=hello', null],
  ])('%s is %s', (path, kind) => {
    expect(keptKind(path)).toBe(kind);
  });
});

describe('what stays at a launch', () => {
  const now = Date.parse('2026-11-29T18:00:00Z');
  test.each<[string, KeptKind, number, boolean]>([
    ['an email opened just now', 'email', now, true],
    ['an email opened 14 days ago', 'email', now - 14 * DAY, true],
    ['an email opened 14 days and a minute ago', 'email', now - 14 * DAY - 60_000, false],
    ['an email opened a month ago', 'email', now - 30 * DAY, false],
    ['the frame, however old', 'frame', now - 90 * DAY, true],
    ['the calendar window, however old', 'calendar', now - 90 * DAY, true],
  ])('%s: %s', (_, kind, at, stays) => {
    expect(keptStays(kind, at, now)).toBe(stays);
  });
});

describe('the calendar window', () => {
  test.each<[string, {from: string; to: string}]>([
    // 7 days before today to 28 days after, `to` exclusive.
    ['2026-11-29', {from: '2026-11-22', to: '2026-12-28'}],
    ['2026-12-31', {from: '2026-12-24', to: '2027-01-29'}],
  ])('on %s it is %j', (today, window) => {
    expect(calendarWindow(today)).toEqual(window);
  });
});

describe('a range from its path', () => {
  test.each<[string, {from: string; to: string} | null]>([
    ['/items?from=2026-11-01&to=2026-12-01', {from: '2026-11-01', to: '2026-12-01'}],
    ['/weather?from=2026-11-29&to=2026-11-30', {from: '2026-11-29', to: '2026-11-30'}],
    ['/items?from=2026-11-01', null],
    ['/items', null],
  ])('%s is %j', (path, range) => {
    expect(rangeOf(path)).toEqual(range);
  });
});

const item = (over: Partial<ItemOut>): ItemOut => ({
  id: 1, kind: 'event', title: 'x', all_day: false, starts_at: null, ends_at: null, start_date: null, end_date: null, due_date: null, due_at: null,
  ...over,
} as ItemOut);

describe('a range answered from the window', () => {
  const window: ItemsOut = {
    from: '2026-11-22',
    to: '2026-12-28',
    items: [
      item({id: 1, kind: 'task', due_date: '2026-11-29'}),
      item({id: 2, kind: 'task', due_date: '2026-11-30'}),
      item({id: 3, all_day: true, start_date: '2026-11-28', end_date: '2026-12-01'}),
      // 11 PM to 1 AM, Los Angeles, across midnight into the 30th.
      item({id: 4, starts_at: '2026-11-30T07:00:00Z', ends_at: '2026-11-30T09:00:00Z'}),
      item({id: 5, starts_at: '2026-11-29T17:00:00Z', ends_at: '2026-11-29T18:00:00Z'}),
      item({id: 6, starts_at: '2026-12-10T17:00:00Z', ends_at: '2026-12-10T18:00:00Z'}),
    ],
  };
  test.each<[string, string, string, number[] | null]>([
    ['a day', '2026-11-29', '2026-11-30', [1, 3, 4, 5]],
    ['the next day', '2026-11-30', '2026-12-01', [2, 3, 4]],
    ['a month', '2026-12-01', '2027-01-01', [6]],
    ['a month partly inside it', '2026-11-01', '2026-12-01', [1, 2, 3, 4, 5]],
    ['a range wholly before it', '2026-10-01', '2026-11-01', null],
    ['a range wholly after it', '2027-01-01', '2027-02-01', null],
  ])('%s, %s to %s', (_, from, to, ids) => {
    const answer = itemsWithin(window, from, to, ZONE);
    expect(answer && answer.items.map(one => one.id)).toEqual(ids);
    if (answer) expect([answer.from, answer.to]).toEqual([from, to]);
  });

  test('weather keeps the days inside the range', () => {
    const days: WeatherDayOut[] = [{date: '2026-11-29', condition: 'sun', high_f: 60, low_f: 40}, {date: '2026-11-30', condition: 'rain', high_f: 55, low_f: 45}];
    expect(weatherWithin({from: '2026-11-22', to: '2026-12-28', days}, '2026-11-30', '2026-12-07')?.map(day => day.date)).toEqual(['2026-11-30']);
    expect(weatherWithin({from: '2026-11-22', to: '2026-12-28', days}, '2027-01-01', '2027-01-08')).toBeNull();
  });
});

describe('the pill\'s moment', () => {
  const now = Date.parse('2026-11-29T18:00:00Z');
  test.each<[string, number, string]>([
    ['today', Date.parse('2026-11-29T17:41:00Z'), '9:41 AM'],
    ['an earlier day', Date.parse('2026-11-28T02:02:00Z'), 'Nov 27, 6:02 PM'],
  ])('%s', (_, since, text) => {
    expect(offlineSinceText(since, now, ZONE)).toBe(text);
  });
});
