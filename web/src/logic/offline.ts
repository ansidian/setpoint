// What Setpoint keeps on the device for reading offline (api/offline.ts keeps it):
// - `frame`: what the app needs to draw, and the Inbox as last loaded (its groups, All's first page
//   of days, the counts, the day's pane). /api/me is kept apart, by auth.ts.
// - `email`: emails and conversations opened, for 14 days from the last time they were opened.
// - `calendar`: calendar and tasks from 7 days before today to 28 days after, kept as one answer
//   for that window and its weather. A range the Calendar, the Today block or the agenda asks for
//   offline is answered from the window, so tomorrow's ranges still find today's copy.
// Nothing else: no search, Jobs, News, Sent or further pages.
import type {ItemOut, ItemsOut, WeatherDayOut} from '@setpoint/shared';
import {addDays, instantAt, localDate, readerTime} from './format.ts';

export type KeptKind = 'frame' | 'email' | 'calendar';

/** How long an opened email stays after it was last opened. */
export const EMAIL_DAYS = 14;
const DAY = 86_400_000;

const FRAME = new Set(['/settings', '/accounts', '/calendars', '/todoist/projects', '/mail/inbox', '/mail/counts', '/mail/day']);
const EMAIL = /^\/mail\/(?:conversations|messages)\/\d+$/;
const RANGE = /^\/(?:items|weather)\?/;

/** Which kind of kept answer `path` is, or null when it isn't kept. */
export function keptKind(path: string): KeptKind | null {
  if (FRAME.has(path)) return 'frame';
  // All's first page only: its later pages aren't kept.
  if (path.startsWith('/mail/all?')) return new URLSearchParams(path.slice('/mail/all?'.length)).has('before') ? null : 'frame';
  if (EMAIL.test(path)) return 'email';
  if (RANGE.test(path) && rangeOf(path)) return 'calendar';
  return null;
}

/** Whether a kept answer of `kind`, kept at `at`, stays at a launch at `now`. The window is replaced, not aged. */
export function keptStays(kind: KeptKind, at: number, now: number): boolean {
  return kind !== 'email' || now - at <= EMAIL_DAYS * DAY;
}

/** The calendar's window around `today`, `to` exclusive: 7 days before it to 28 days after. */
export const calendarWindow = (today: string) => ({from: addDays(today, -7), to: addDays(today, 29)});

/** The range an /items or /weather path asks for, or null. */
export function rangeOf(path: string): {from: string; to: string} | null {
  const query = new URLSearchParams(path.slice(path.indexOf('?') + 1));
  const from = query.get('from');
  const to = query.get('to');
  return path.includes('?') && from && to ? {from, to} : null;
}

const overlaps = (window: {from: string; to: string}, from: string, to: string) => from < window.to && to > window.from;

/**
 * The window's items in from–to, as GET /api/items would answer that range (server's itemsInRange):
 * a task by its due day, an all-day event by its days, a timed one by its time. Null when the range
 * is wholly outside the window, so it isn't drawn as empty days.
 */
export function itemsWithin(window: ItemsOut, from: string, to: string, timeZone: string): ItemsOut | null {
  if (!overlaps(window, from, to)) return null;
  const fromAt = Date.parse(instantAt(from, 0, timeZone));
  const toAt = Date.parse(instantAt(to, 0, timeZone));
  const inside = (item: ItemOut) => {
    if (item.kind === 'task') return item.due_date !== null && item.due_date >= from && item.due_date < to;
    if (item.all_day) return item.start_date! < to && item.end_date! > from;
    return Date.parse(item.starts_at!) < toAt && Date.parse(item.ends_at!) > fromAt;
  };
  return {from, to, items: window.items.filter(inside)};
}

/** The window's weather in from–to, or null when the range is wholly outside it. */
export function weatherWithin(window: {from: string; to: string; days: WeatherDayOut[]}, from: string, to: string): WeatherDayOut[] | null {
  if (!overlaps(window, from, to)) return null;
  return window.days.filter(day => day.date >= from && day.date < to);
}

/** When the offline pill says Setpoint was last reached: the time today, with the date before on another day. */
export const offlineSinceText = (since: number, now: number, timeZone: string) => readerTime(new Date(since).toISOString(), now, timeZone);

/** Today in `timeZone` at `now`. */
export const todayAt = (now: number, timeZone: string) => localDate(now, timeZone);
