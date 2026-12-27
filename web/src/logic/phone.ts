// The phone's own rules (board 21): the agenda, from the week before the day it opens on and on
// without an end, a week at a time, its empty days collapsed, today led by its Overdue group.
import type {ItemOut} from '@setpoint/shared';
import {dayTitle, eventDay, isAllDayBar, isPast, timeRange} from './calendar.ts';
import {addDays, clockTime, daysBetween, instantAt, localDate, monthName} from './format.ts';

/**
 * How the phone's reader changes. An email opened from the list slides in over it, and closing it
 * slides back. Going from one email to another, and the desktop's reader beside the list, don't slide.
 */
export function phoneSlide(phone: boolean, from: number | null, to: number | null): 'in' | 'back' | null {
  if (!phone) return null;
  if (from === null && to !== null) return 'in';
  if (from !== null && to === null) return 'back';
  return null;
}

/** How the phone's reader moves through the history (readerStep), and whether the list sits under the entry. */
export interface ReaderStep {
  how: 'push' | 'replace' | 'back';
  overList: boolean;
}

/**
 * How the phone's reader moves through the history, so the system's Back (Safari's edge swipe) is the
 * app's Back. An email opened from the list is pushed over it, and its Back goes back to the list
 * rather than pushing it again. Done or Trash moving on to the next email takes its place. A line of the
 * thread is pushed over the email it was opened from, whose Back is the history's. A list reached
 * otherwise (a deep link) is pushed; the desktop pushes as it did.
 */
export function readerStep(phone: boolean, from: number | null, to: number | null, moving: boolean, overList: boolean): ReaderStep {
  if (!phone) return {how: 'push', overList: false};
  if (to === null) return {how: overList ? 'back' : 'push', overList: false};
  if (from === null) return {how: 'push', overList: true};
  if (moving) return {how: 'replace', overList};
  return {how: 'push', overList: false};
}

/** The days phoneAgenda draws unless told: today and the next 7. */
export const AGENDA_DAYS = 8;

/** The agenda loads a week at a time. */
export const WEEK = 7;
/** Above the day it opens on, the week before it; older days are the month picker's. */
export const PAST_DAYS = 7;
/** The weeks loaded at first after the day it opens on. */
export const FIRST_WEEKS = 2;
/** Loading on its own stops after this many empty weeks in a row, for a Show later row. */
export const EMPTY_WEEKS = 4;

/**
 * The day the agenda opens on once it's showing from `anchor` with `weeks` loaded after it: it stays,
 * unless a link names a day outside what's loaded (the week before through the last week), which it
 * then opens on. While a search shows, nothing moves it.
 */
export function agendaAnchor(anchor: string, weeks: number, linked: string | null, searching = false): string {
  if (!linked || searching) return anchor;
  const from = addDays(anchor, -PAST_DAYS);
  const to = addDays(anchor, weeks * WEEK);
  return linked >= from && linked < to ? anchor : linked;
}

/** What's loaded, a range each (`to` exclusive): the week before `anchor`, then `weeks` weeks from it. */
export function agendaChunks(anchor: string, weeks: number): {from: string; to: string}[] {
  const chunks = [{from: addDays(anchor, -PAST_DAYS), to: anchor}];
  for (let week = 0; week < weeks; week += 1) chunks.push({from: addDays(anchor, week * WEEK), to: addDays(anchor, (week + 1) * WEEK)});
  return chunks;
}

/**
 * Whether nearing the end loads the next week by itself: not once the last `EMPTY_WEEKS` weeks
 * loaded (`counts`, each week's items from the day it opens on) were all empty, since empty days
 * fold into one line and the end would stay in sight. A Show later row loads on from there.
 */
export function loadsOn(counts: readonly number[]): boolean {
  return counts.length < EMPTY_WEEKS || counts.slice(-EMPTY_WEEKS).some(count => count > 0);
}

/** The header's month for the day in view: "October", with its year outside the current one, "January 2027". */
export function agendaMonth(date: string, today: string): string {
  const name = monthName(`${date.slice(0, 7)}-01`);
  return date.slice(0, 4) === today.slice(0, 4) ? name.replace(/ \d{4}$/, '') : name;
}

/**
 * How long a task has been overdue at `now`, by the larger unit: "25 min", "3 hr", "1 day", "12 days".
 * A timed task counts from its time, an untimed one from the end of its day.
 */
export function overdueFor(item: ItemOut, now: number, timeZone: string): string {
  const due = item.due_at ? Date.parse(item.due_at) : Date.parse(instantAt(item.due_date!, 1440, timeZone));
  const minutes = Math.max(1, Math.floor((now - due) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} hr`;
  const days = daysBetween(item.due_at ? localDate(item.due_at, timeZone) : item.due_date!, localDate(now, timeZone));
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}

/** When an overdue task's snooze would end, on its choice's right: "10:12 AM", or "Thu 9:00 AM" on another day, as mail's snooze menu. */
export function snoozeEnd(at: number, now: number, timeZone: string): string {
  const time = clockTime(at, timeZone);
  if (localDate(at, timeZone) === localDate(now, timeZone)) return time;
  return `${new Date(at).toLocaleDateString('en-US', {weekday: 'short', timeZone})} ${time}`;
}

export interface AgendaLine {
  item: ItemOut;
  // A timed event's start, "7:00 AM", its end in `until`; "All day", a timed task's "9:00 AM", or nothing for a task due on the day.
  // An event of 24 hours or more: its start alone, "All day" on its middle days, then "Until", its end in `until`.
  when: string;
  // A timed event's end, "8:00 AM", which the line stacks under its start. Null for the rest.
  until: string | null;
  // "Day 2 of 4", for an event covering more than one day.
  count: string | null;
  // Whether an event takes the whole day: all day, or a middle day of a longer one.
  whole: boolean;
  past: boolean;
}

export type AgendaSection =
  // `nowAt`: today's now-line, before lines[nowAt] (agendaNowAt). Null on other days.
  | {kind: 'day'; date: string; title: string; today: boolean; lines: AgendaLine[]; nowAt: number | null}
  | {kind: 'empty'; from: string; to: string; title: string; today: boolean};

/**
 * Where today's now-line goes among its lines (in itemsByDay's order, timed events and timed tasks
 * together by time): before the first open timed line still to come, an event not yet over or a
 * task due after `now`, else after the last of them. All-day events lead the day, untimed tasks
 * follow the timed lines and done tasks end it, so none places it, nor does a longer event's middle
 * day, which goes with the all-day events. A day without an open timed line has none.
 */
export function agendaNowAt(lines: AgendaLine[], now: number): number | null {
  const timed = ({item, whole}: AgendaLine) => (item.kind === 'task' ? !item.done && !!item.due_at : !whole && !!item.starts_at);
  const ahead = (line: AgendaLine) => (line.item.kind === 'task' ? Date.parse(line.item.due_at!) > now : !line.past);
  const indexes = lines.flatMap((line, index) => (timed(line) ? [index] : []));
  if (!indexes.length) return null;
  return indexes.find(index => ahead(lines[index]!)) ?? indexes.at(-1)! + 1;
}

/**
 * The agenda's `days` days from `start`: each day's items in the grid's order (`byDay` is
 * itemsByDay's), and each run of empty days as one line, "Sat, Oct 10 – Sun, Oct 11" (No events),
 * except that an empty day with a forecast (`forecast`, its dates) keeps its own line to show it.
 * Today leaves out the tasks in its Overdue group (`overdue`, their keys), which leads it instead.
 * Today and the day the agenda opens on (`opens`, a link's or the month picker's) keep their own lines.
 */
export function phoneAgenda(start: string, today: string, byDay: Map<string, ItemOut[]>, now: number, timeZone: string, forecast: ReadonlySet<string> = new Set(),
  {days = AGENDA_DAYS, overdue = new Set<string>(), opens = null}: {days?: number; overdue?: ReadonlySet<string>; opens?: string | null} = {}): AgendaSection[] {
  const sections: AgendaSection[] = [];
  for (let offset = 0; offset < days; offset += 1) {
    const date = addDays(start, offset);
    const items = (byDay.get(date) ?? []).filter(item => date !== today || !overdue.has(item.key));
    const title = date === today ? `Today · ${dayTitle(date)}` : dayTitle(date);
    if (items.length) {
      const lines = items.map(item => ({item, ...when(item, date, timeZone), past: isPast(item, now, timeZone)}));
      sections.push({kind: 'day', date, title, today: date === today, lines, nowAt: date === today ? agendaNowAt(lines, now) : null});
      continue;
    }
    const last = sections.at(-1);
    // Today stays on its own line, named as today, and so do the day it opens on (`opens`) and a day with a forecast.
    const own = (day: string) => day === today || day === opens || forecast.has(day);
    if (last?.kind === 'empty' && !own(last.from) && !own(date)) sections[sections.length - 1] = {...last, to: date, title: `${dayTitle(last.from)} – ${dayTitle(date)}`};
    else sections.push({kind: 'empty', from: date, to: date, title, today: date === today});
  }
  return sections;
}

/** A line's time on `date`: a timed event's start and end, each whole, else timeRange's one time or "All day". */
function when(item: ItemOut, date: string, timeZone: string): Pick<AgendaLine, 'when' | 'until' | 'count' | 'whole'> {
  if (item.kind === 'task') return {when: item.due_at ? clockTime(item.due_at, timeZone) : '', until: null, count: null, whole: false};
  const day = eventDay(item, date, timeZone);
  const count = day?.count ?? null;
  if (item.all_day || day?.whole) return {when: 'All day', until: null, count, whole: true};
  const range = timeRange(item, timeZone);
  if (!range.includes(' – ')) return {when: range, until: null, count, whole: false};
  const [start, end] = [clockTime(item.starts_at!, timeZone), clockTime(item.ends_at!, timeZone)];
  if (day?.ends) return {when: 'Until', until: end, count, whole: false};
  return {when: start, until: day && isAllDayBar(item) ? null : end, count, whole: false};
}

/** The home indicator's height on an iPhone held upright, and on its side. */
export const HOME_INDICATOR = 34;
export const HOME_INDICATOR_SIDEWAYS = 21;

/**
 * The bottom inset the home-screen app gives itself, or null to keep the browser's. iOS starts the
 * app's page under the status bar and runs it to the screen's bottom edge, under the home indicator,
 * yet reports no bottom inset. Upright, that shows as a page shorter than the screen by just a
 * notched status bar (more than a home-button phone's 20 pt bar, less than a status bar and a home
 * indicator together). On its side there is no status bar: the page is as tall as the screen is
 * wide, on a phone whose upright screen says it has a notch. `screen` is the upright screen's size.
 */
export function homeIndicatorInset(standalone: boolean, screen: {width: number; height: number}, page: {width: number; height: number}): number | null {
  if (!standalone) return null;
  const notched = screen.height / screen.width > 2;
  if (page.width > page.height) return notched && page.height === screen.width ? HOME_INDICATOR_SIDEWAYS : null;
  if (page.width !== screen.width) return null;
  const above = screen.height - page.height;
  return above >= 40 && above <= 70 ? HOME_INDICATOR : null;
}
