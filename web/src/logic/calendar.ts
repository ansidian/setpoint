// The month grid's and the day agenda's rules: weeks as rows that scroll through months, which
// items a day cell fits before "+N", the chips' times, past and dimmed items, the agenda's lines
// and the now-line, the mini-month, and where the "+N" popover hangs. Local days are `YYYY-MM-DD`
// in the owner's zone. Weeks start on Sunday.
import type {CalendarOut, ItemOut, SubtaskOut, TodoistProjectOut, WeatherCondition, WeatherDayOut} from '@setpoint/shared';
import {layout, monthPaging} from '../tokens.ts';
import {addDays, clockTime, daysBetween, localDate, minutesOf, startsIn, timeLeft} from './format.ts';
import {placeLink, placeName} from './place.ts';

// ---------- Weeks and months ----------

/** Week 0 starts on Sunday, Jan 4, 1970. Every week is a row of the grid. */
const EPOCH_SUNDAY = '1970-01-04';
/** The grid scrolls from the first week of 2000 to the end of 2099: "infinite" for a calendar. */
export const FIRST_WEEK = weekIndex('2000-01-02');
export const WEEK_COUNT = weekIndex('2100-01-03') - FIRST_WEEK;

/** Sunday 0 … Saturday 6. */
export const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** The week a day falls in, counted from the epoch's Sunday. */
export function weekIndex(date: string): number {
  return Math.floor(daysBetween(EPOCH_SUNDAY, date) / 7);
}

/** The day `day` (Sunday 0) of week `week`. */
export const dayOfWeek = (week: number, day: number) => addDays(EPOCH_SUNDAY, week * 7 + day);

/** "2026-10" for a day. */
export const monthOf = (date: string) => date.slice(0, 7);

/** The month `delta` months from `month` ("2026-10" + 1 → "2026-11"). */
export function addMonths(month: string, delta: number): string {
  const [year, number] = month.split('-').map(Number) as [number, number];
  const index = year * 12 + (number - 1) + delta;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;
}

export const firstOfMonth = (month: string) => `${month}-01`;

/** The grid row (counted from FIRST_WEEK) holding a month's first day: paging puts it at the top. */
export const monthTopRow = (month: string) => weekIndex(firstOfMonth(month)) - FIRST_WEEK;

/**
 * The month the grid is showing at a scroll position in a view `height` tall: the month most of the
 * row at the middle of the view falls in (its Wednesday's), never less than a row below the top. A
 * row or so of the month before showing at the top never flips it while the month's own rows fill
 * the view. Paging puts a month's 1st in the top row, and the rows under it are wholly that month.
 */
export function monthAtScroll(scrollTop: number, height: number, rowHeight: number = layout.monthRow): string {
  const row = Math.max(0, Math.floor((scrollTop + Math.max(height / 2, rowHeight)) / rowHeight));
  return monthOf(dayOfWeek(FIRST_WEEK + row, 3));
}

/**
 * Where paging's glide sets out from: where the grid is. When the month is more than `farRows`
 * away, it sets out `leadRows` short of it on the side it's coming from, so Today from a year away
 * still glides in from that side.
 */
export function glideStart(from: number, to: number, rowHeight: number = layout.monthRow): number {
  if (Math.abs(to - from) <= monthPaging.farRows * rowHeight) return from;
  return to - Math.sign(to - from) * monthPaging.leadRows * rowHeight;
}

/**
 * The tasks that play the done moment (app/calendar/done.ts): those that turned done since `before`, what
 * each key was last drawn as. One already done when first drawn, or reopened, plays nothing.
 */
export function playsDone(before: ReadonlyMap<string, boolean>, tasks: readonly {key: string; done: boolean}[]): string[] {
  return tasks.filter(task => task.done && before.get(task.key) === false).map(task => task.key);
}

/** The grid rows to draw for a viewport: the rows in view and `overscan` more on each side. */
export function rowsInView(scrollTop: number, height: number, rowHeight: number = layout.monthRow, overscan = 2): {first: number; last: number} {
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(WEEK_COUNT - 1, Math.ceil((scrollTop + height) / rowHeight) - 1 + overscan);
  return {first, last};
}

/** Whether a week's row, its top at `weekTop`, is wholly out of a viewport scrolled to `scrollTop`:
 * only then does showing a day in it move the grid. A week partly in view (the half-shown bottom
 * row) stays where it is. */
export function weekOutOfView(weekTop: number, scrollTop: number, height: number, rowHeight: number = layout.monthRow): boolean {
  return weekTop + rowHeight <= scrollTop || weekTop >= scrollTop + height;
}

/** The month's weeks, as rows of seven days: the mini-month (Sunday first). */
export function monthWeeks(month: string): string[][] {
  const first = weekIndex(firstOfMonth(month));
  const last = weekIndex(addDays(firstOfMonth(addMonths(month, 1)), -1));
  const weeks: string[][] = [];
  for (let week = first; week <= last; week += 1) weeks.push(Array.from({length: 7}, (_, day) => dayOfWeek(week, day)));
  return weeks;
}

export interface MiniDay {
  date: string;
  day: number;
  // Outside the month.
  out: boolean;
  today: boolean;
  // The selected day, unless it's today (today's disc says it), a range or a week is shown: a `sub3` disc.
  selected: boolean;
  // The week view's shown week, one band, and its first and last days.
  inWeek: boolean;
  weekStart: boolean;
  weekEnd: boolean;
  // In the range an event's Date picks, and its first and last days.
  inRange: boolean;
  rangeStart: boolean;
  rangeEnd: boolean;
}

/** The mini-month always draws six weeks, the next month's days after its own, so it never changes height. */
export const MINI_WEEKS = 6;

/**
 * The mini-month: today a disc, the selected day a `sub3` disc, no other marks. An event's Date
 * shows its `range` as a band instead. The week view marks its shown `week` as one band. Six weeks,
 * whatever the month.
 */
export function miniMonth(month: string, today: string, selected: string | null, range: {from: string; to: string} | null = null, week: string | null = null): MiniDay[][] {
  const inWeek = (date: string) => !range && week !== null && date >= week && daysBetween(week, date) < 7;
  const weeks = monthWeeks(month);
  while (weeks.length < MINI_WEEKS) weeks.push(weeks.at(-1)!.map(date => addDays(date, 7)));
  return weeks.map(days => days.map(date => ({
    date, day: Number(date.slice(8)), out: monthOf(date) !== month, today: date === today, selected: !range && week === null && date === selected && date !== today,
    inWeek: inWeek(date), weekStart: inWeek(date) && date === week, weekEnd: inWeek(date) && daysBetween(week!, date) === 6,
    inRange: !!range && date >= range.from && date <= range.to, rangeStart: date === range?.from, rangeEnd: date === range?.to,
  })));
}

/**
 * A day picked in an event's Date, as the first click or the next. The first starts it on that day
 * alone. The next ends it there, or, if it is before the first, starts it there and ends it on the
 * first.
 */
export function rangePick(phase: 'start' | 'end', from: string, day: string): {from: string; to: string; done: boolean} {
  if (phase === 'start') return {from: day, to: day, done: false};
  return day >= from ? {from, to: day, done: true} : {from: day, to: from, done: true};
}

// ---------- A day cell ----------

export interface DayHead {
  // "7", or the month's name on its 1st ("Oct 1", "Nov 1") at 500.
  label: string;
  monthStart: boolean;
}

export function dayHead(date: string): DayHead {
  const day = Number(date.slice(8));
  if (day !== 1) return {label: String(day), monthStart: false};
  return {label: new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone: 'UTC'}), monthStart: true};
}

/**
 * Where a day cell draws its month's boundary: its top edge when the day above is
 * in another month, its right edge when the day after is (never at Saturday's grid edge). Each
 * shared edge is drawn once, and stronger when either side is today's month. The vertical sits in
 * the earlier month's last day so that it meets both horizontals along a side, leaving no corner open.
 */
export function monthEdges(date: string, today: string): {top: boolean; right: boolean; now: boolean} {
  const month = monthOf(date);
  const current = monthOf(today);
  const above = monthOf(addDays(date, -7));
  const after = monthOf(addDays(date, 1));
  const top = above !== month;
  const right = weekday(date) < 6 && after !== month;
  const now = (top || right) && (month === current || (top && above === current) || (right && after === current));
  return {top, right, now};
}

/** A day cell's kind of tint: outside the shown month (`panel` 60%), the weekend (40%). */
export const isWeekend = (date: string) => weekday(date) % 6 === 0;

/**
 * A day cell's geometry (setpoint.css › .cell and .dhead): 6 px above and 4 below inside a 1 px
 * bottom line, 6 px left and 7 right, the 22 px day head, then 20 px chips and the 18 px "+N", each 3 px below the last.
 */
export const CELL = {padTop: 6, padBottom: 4, padLeft: 6, padRight: 7, border: 1, head: layout.dayHead, gap: 3, chip: layout.calendarChip, more: 18} as const;

/** The lines of chips a day cell holds when nothing folds (six in a 176 px row; folding, one fewer and "+N"). */
export function dayLines(rowHeight: number = layout.monthRow): number {
  return Math.floor((rowHeight - CELL.border - CELL.padTop - CELL.padBottom - CELL.head) / (CELL.gap + CELL.chip));
}

/** A line's top in a day cell: under the head, 3 px below the line before. */
export const lineTop = (line: number) => CELL.padTop + CELL.head + CELL.gap + line * (CELL.gap + CELL.chip);

/**
 * How many of a day's items its cell shows, and how many fold into "+N":
 * all of them when they fit, else as many as fit above the "+N" line.
 */
export function fitDay(count: number, rowHeight: number = layout.monthRow): {shown: number; more: number} {
  const room = rowHeight - CELL.border - CELL.padTop - CELL.padBottom - CELL.head;
  const row = CELL.gap + CELL.chip;
  if (count <= dayLines(rowHeight)) return {shown: count, more: 0};
  const shown = Math.max(0, Math.floor((room - CELL.gap - CELL.more) / row));
  return {shown, more: count - shown};
}

// ---------- Items on days ----------

/** Whether an event is drawn as a bar, in Week's all-day row and the month grid: all day, or 24 hours or more. */
export function isAllDayBar(item: ItemOut): boolean {
  if (item.kind === 'task') return false;
  if (item.all_day) return !!item.start_date && !!item.end_date;
  return !!item.starts_at && !!item.ends_at && Date.parse(item.ends_at) - Date.parse(item.starts_at) >= 86_400_000;
}

/** The days an event covers, its last inclusive: an all-day event's dates, a timed one's start and end days. */
export function barDays(item: ItemOut, timeZone: string): {first: string; last: string} {
  if (item.all_day) return {first: item.start_date!, last: addDays(item.end_date!, -1)};
  const first = localDate(item.starts_at!, timeZone);
  const end = localDate(item.ends_at!, timeZone);
  // Ending at midnight, it doesn't reach into that day.
  return {first, last: end > first && minutesOf(item.ends_at!, timeZone) === 0 ? addDays(end, -1) : end};
}

/** Which local days an item shows on. */
export type DayRule = (item: ItemOut, timeZone: string) => string[];

/** The month grid's rule for what isn't a bar, and an item's own day: a timed event its start's day, an all-day event each day, a task its due day. */
export function itemDays(item: ItemOut, timeZone: string): string[] {
  if (item.kind === 'task') return item.due_date ? [item.due_date] : [];
  if (item.all_day) {
    if (!item.start_date || !item.end_date) return [];
    const days: string[] = [];
    for (let date = item.start_date; date < item.end_date && days.length < 366; date = addDays(date, 1)) days.push(date);
    return days;
  }
  return item.starts_at ? [localDate(item.starts_at, timeZone)] : [];
}

function covered(item: ItemOut, timeZone: string): string[] {
  const {first, last} = barDays(item, timeZone);
  return Array.from({length: Math.min(366, daysBetween(first, last) + 1)}, (_, day) => addDays(first, day));
}

/** The Day pane's and the phone agenda's rule: a timed event on every day it touches, but not one it only reaches at midnight. */
export const listDays: DayRule = (item, timeZone) =>
  (item.kind !== 'task' && !item.all_day && item.starts_at && item.ends_at ? covered(item, timeZone) : itemDays(item, timeZone));

/** The mini month's rule, the days the month grid draws an item on: a timed event of 24 hours or more on each day of its bar. */
export const gridDays: DayRule = (item, timeZone) => (!item.all_day && isAllDayBar(item) ? covered(item, timeZone) : itemDays(item, timeZone));

/** One day of an event covering more than one. */
export interface EventDay {
  // "Day 2 of 4".
  count: string;
  // Whether it takes the whole day: an all-day event's, or a middle day of a timed one.
  whole: boolean;
  // Whether it began on an earlier day.
  continued: boolean;
  // The last day of a timed event of 24 hours or more, which says when it ends.
  ends: boolean;
}

/** Where `date` falls in an event covering more than one day. Null for one within a day, and for a task. */
export function eventDay(item: ItemOut, date: string, timeZone: string): EventDay | null {
  if (item.kind === 'task' || (item.all_day ? !item.start_date || !item.end_date : !item.starts_at || !item.ends_at)) return null;
  const {first, last} = barDays(item, timeZone);
  if (last <= first || date < first || date > last) return null;
  const long = !item.all_day && isAllDayBar(item);
  return {
    count: `Day ${daysBetween(first, date) + 1} of ${daysBetween(first, last) + 1}`,
    whole: item.all_day || (date > first && date < last), continued: date > first, ends: long && date === last,
  };
}

const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * Within a day: all-day events, then timed events and timed tasks together by time (an event first
 * at the same time), then untimed tasks, then done tasks in that same order. A task still playing
 * its done moment (`playing`) keeps its place until the moment ends. On the later days of a timed
 * event (`on`, the day being listed), a middle day goes with the all-day events and the last leads
 * the timed.
 */
function dayOrder(a: ItemOut, b: ItemOut, playing: ReadonlySet<string> = NO_KEYS, on: (item: ItemOut) => EventDay | null = () => null): number {
  const time = (item: ItemOut) => (item.kind === 'task' ? item.due_at : item.all_day ? null : item.starts_at);
  const sunk = (item: ItemOut) => (item.kind === 'task' && item.done && !playing.has(item.key) ? 1 : 0);
  const rank = (item: ItemOut) => (item.kind !== 'task' && (item.all_day || on(item)?.whole) ? 0 : time(item) ? 1 : 2);
  const at = (item: ItemOut) => (on(item)?.continued ? 0 : Date.parse(time(item) ?? '') || 0);
  const taskLast = (item: ItemOut) => (item.kind === 'task' ? 1 : 0);
  return sunk(a) - sunk(b) || rank(a) - rank(b) || at(a) - at(b) || taskLast(a) - taskLast(b) || a.title.localeCompare(b.title) || a.key.localeCompare(b.key);
}

/** Whether Calendar draws a calendar's items: listed in Settings › Calendar and checked in the sidebar. */
export const calendarShown = (calendar: Pick<CalendarOut, 'visible' | 'listed'>) => calendar.visible && calendar.listed;

export type ShownProject = Pick<TodoistProjectOut, 'name' | 'inbox' | 'visible'>;

/**
 * What Calendar shows: the calendars, and Todoist's projects, each checked or not in the Calendars
 * menu. Either may not have come yet, and then nothing of it is hidden.
 */
export interface Shown {
  calendars?: readonly CalendarOut[] | undefined;
  projects?: readonly ShownProject[] | undefined;
}

/**
 * The project names whose tasks are hidden. A task names its project, so a name Todoist lists
 * twice is hidden only while every project of that name is.
 */
export function hiddenProjects(projects: readonly ShownProject[] | undefined): Set<string> {
  const names = new Map<string, boolean>();
  for (const project of projects ?? []) names.set(project.name, (names.get(project.name) ?? false) || project.visible);
  return new Set([...names].filter(([, visible]) => !visible).map(([name]) => name));
}

/** The project a task counts under: its own, else Todoist's Inbox. */
export const taskProject = (project: string | null, projects: readonly ShownProject[] | undefined) =>
  project ?? projects?.find(one => one.inbox)?.name ?? null;

/**
 * Whether Calendar draws an item: its calendar shown, and a task's project checked. A task with no
 * project counts under the Inbox, and one whose project the list doesn't know shows.
 */
export function itemShown(shown: Shown | undefined): (item: Pick<ItemOut, 'kind' | 'calendar_id' | 'project'>) => boolean {
  const offCalendars = new Set((shown?.calendars ?? []).filter(calendar => !calendarShown(calendar)).map(calendar => calendar.id));
  const offProjects = hiddenProjects(shown?.projects);
  return item => {
    if (offCalendars.has(item.calendar_id)) return false;
    if (item.kind !== 'task' || !offProjects.size) return true;
    const project = taskProject(item.project, shown?.projects);
    return project === null || !offProjects.has(project);
  };
}

/**
 * Items by local day, as `rule` puts them there, in the grid's order, leaving out the calendars
 * toggled off or not listed and the Todoist projects toggled off. The tasks in `playing` are still
 * playing their done moment, so they don't sink yet.
 */
export function itemsByDay(items: ItemOut[], shown: Shown | undefined, timeZone: string, playing: ReadonlySet<string> = NO_KEYS, rule: DayRule = itemDays): Map<string, ItemOut[]> {
  const drawn = itemShown(shown);
  const days = new Map<string, ItemOut[]>();
  const seen = new Set<string>();
  for (const item of items) {
    if (!drawn(item) || seen.has(item.key)) continue;
    seen.add(item.key);
    for (const date of rule(item, timeZone)) {
      const list = days.get(date);
      if (list) list.push(item);
      else days.set(date, [item]);
    }
  }
  for (const [date, list] of days) list.sort((a, b) => dayOrder(a, b, playing, item => eventDay(item, date, timeZone)));
  return days;
}

/** The most marks a day shows under its number in the sidebar's mini month. */
export const MINI_MARKS = 4;

/**
 * A day's marks in the sidebar's mini month, from its items in the grid's order: its events first
 * (a birthday as a cake), then its tasks, open before done, for what's left of the four.
 */
export function dayMarks(items: readonly ItemOut[]): {item: ItemOut; mark: 'event' | 'birthday' | 'task'}[] {
  const events = items.filter(item => item.kind !== 'task');
  const tasks = items.filter(item => item.kind === 'task');
  return [...events, ...tasks].slice(0, MINI_MARKS).map(item => ({item, mark: item.kind === 'task' ? 'task' : item.birthday ? 'birthday' : 'event'}));
}

/**
 * A day's items with a dragged item's slot where it would land, in the grid's order:
 * the slot is `item` as it would be on that day, keyed `slot:`.
 */
export function withSlot(items: ItemOut[], item: ItemOut): ItemOut[] {
  return [...items.filter(one => one.key !== item.key), {...item, key: `slot:${item.key}`}].sort((a, b) => dayOrder(a, b));
}

/**
 * How many of the Day pane's items the calendars and projects toggled off hide, so an empty day can say
 * so rather than "No events". A calendar not listed doesn't count, its projects neither: Show all
 * doesn't bring them back.
 */
export function hiddenOn(day: string, items: ItemOut[], shown: Shown | undefined, timeZone: string): number {
  const listed = new Set((shown?.calendars ?? []).filter(calendar => calendar.listed).map(calendar => calendar.id));
  const drawn = itemShown(shown);
  const hidden = items.filter(item => listed.has(item.calendar_id) && !drawn(item));
  if (!hidden.length) return 0;
  return itemsByDay(hidden, undefined, timeZone, NO_KEYS, listDays).get(day)?.length ?? 0;
}

/** Whether an event is over (past items show at .55 on the grid). Tasks never are, done or not. */
export function isPast(item: ItemOut, now: number, timeZone: string): boolean {
  if (item.kind === 'task') return false;
  if (item.all_day) return !!item.end_date && item.end_date <= localDate(now, timeZone);
  return !!item.ends_at && Date.parse(item.ends_at) <= now;
}

/** A chip's time: "7 AM", "2:30 PM". All-day events have none. */
export function chipTime(item: ItemOut, timeZone: string): string | null {
  if (item.kind === 'task') return item.due_at ? clockTime(item.due_at, timeZone).replace(':00 ', ' ') : null;
  if (item.all_day || !item.starts_at) return null;
  return clockTime(item.starts_at, timeZone).replace(':00 ', ' ');
}

/** An event's span: "7:00 – 8:00 AM", "11:30 AM – 1:30 PM", "All day". */
export function timeRange(item: Pick<ItemOut, 'all_day' | 'starts_at' | 'ends_at'>, timeZone: string): string {
  if (item.all_day || !item.starts_at || !item.ends_at) return 'All day';
  const start = clockTime(item.starts_at, timeZone);
  // An event with no end ends as it starts, and says its start alone.
  if (Date.parse(item.ends_at) === Date.parse(item.starts_at)) return start;
  const end = clockTime(item.ends_at, timeZone);
  const [startTime, startHalf] = start.split(' ');
  const [, endHalf] = end.split(' ');
  return startHalf === endHalf && localDate(item.starts_at, timeZone) === localDate(item.ends_at, timeZone) ? `${startTime} – ${end}` : `${start} – ${end}`;
}

/**
 * A timed event's span over more than one day: "Fri 6 PM – Mon 10 AM", or, a week or more long, when
 * a weekday could be either, "Oct 9, 6 PM – Oct 19, 10 AM".
 */
export function daysRange(item: Pick<ItemOut, 'starts_at' | 'ends_at'>, timeZone: string): string {
  const [start, end] = [item.starts_at!, item.ends_at!];
  const far = daysBetween(localDate(start, timeZone), localDate(end, timeZone)) >= 7;
  const part = (at: string) => {
    const day = new Date(`${localDate(at, timeZone)}T12:00:00Z`).toLocaleDateString('en-US', far ? {month: 'short', day: 'numeric', timeZone: 'UTC'} : {weekday: 'short', timeZone: 'UTC'});
    return `${day}${far ? ',' : ''} ${clockTime(at, timeZone).replace(':00 ', ' ')}`;
  };
  return `${part(start)} – ${part(end)}`;
}

/**
 * A dated subtask's date after its title: its weekday within the coming week ("Fri"), its month
 * and day further off or past ("Nov 24"), and its time after either ("Fri 3:00 PM"). Null undated.
 */
export function subtaskDue(subtask: Pick<SubtaskOut, 'due_date' | 'due_at'>, today: string, timeZone: string): string | null {
  if (!subtask.due_date) return null;
  const ahead = daysBetween(today, subtask.due_date);
  const day = new Date(`${subtask.due_date}T12:00:00Z`).toLocaleDateString('en-US', ahead >= 0 && ahead < 7 ? {weekday: 'short', timeZone: 'UTC'} : {month: 'short', day: 'numeric', timeZone: 'UTC'});
  return subtask.due_at ? `${day} ${clockTime(subtask.due_at, timeZone)}` : day;
}

// ---------- The right pane ----------

/** "Wed, Oct 7". */
export const dayTitle = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC'});

const CONDITIONS: Record<WeatherCondition, {label: string; icon: 'sunny' | 'partly_cloudy_day' | 'cloud' | 'rainy'; tone: 'sun' | 'cloud' | 'rain'}> = {
  sun: {label: 'Sunny', icon: 'sunny', tone: 'sun'},
  partly_cloudy: {label: 'Partly cloudy', icon: 'partly_cloudy_day', tone: 'cloud'},
  cloud: {label: 'Cloudy', icon: 'cloud', tone: 'cloud'},
  rain: {label: 'Rain', icon: 'rainy', tone: 'rain'},
};

/** A forecast's icon and tone (sun `sunGlyph`, cloud `ink2`, rain `cool`), its high and low, and its line, "Sunny · 78° / 61°". */
export function weatherOf(day: WeatherDayOut) {
  const condition = CONDITIONS[day.condition];
  const [high, low] = [`${Math.round(day.high_f)}°`, `${Math.round(day.low_f)}°`];
  const temps = `${high} / ${low}`;
  return {icon: condition.icon, tone: condition.tone, temps, high, low, line: `${condition.label} · ${temps}`};
}

/** The day's line under its date when there's no forecast: "6 events · 2 tasks". */
export function dayCounts(items: ItemOut[]): string {
  const events = items.filter(item => item.kind === 'event').length;
  const tasks = items.length - events;
  const part = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
  if (!events && !tasks) return 'Nothing planned';
  return [events ? part(events, 'event') : null, tasks ? part(tasks, 'task') : null].filter(Boolean).join(', ');
}

/** "Tasks · due today", "Tasks · due tomorrow", "Tasks · due Sat". */
export function tasksHeading(date: string, today: string): string {
  const days = daysBetween(today, date);
  if (days === 0) return 'Tasks · due today';
  if (days === 1) return 'Tasks · due tomorrow';
  if (days === -1) return 'Tasks · due yesterday';
  return `Tasks · due ${new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {weekday: 'short', timeZone: 'UTC'})}`;
}

/** Where an event is, on its own line under the time's: the place's name or street, or a call's host. */
export interface AgendaPlace {
  text: string;
  // A link (a call): videocam and its host; otherwise location_on.
  video: boolean;
}

export interface AgendaEvent {
  item: ItemOut;
  // "7:00 AM", or "All day". The last day of an event of 24 hours or more, "Until 10:00 AM".
  when: string;
  // "7:00 – 8:00 AM · Personal": the time and always the calendar. Over more than one day, the day
  // first: "Day 2 of 4 · Fri 6 PM – Mon 10 AM · Personal".
  line: string;
  place: AgendaPlace | null;
  past: boolean;
  // Today's next event, lifted out of the list: "in 5h" before it starts,
  // and once under way `ongoing`, with what's left ("45m left") and how far in it is (0–1).
  next: boolean;
  startsIn: string | null;
  ongoing: boolean;
  left: string | null;
  progress: number | null;
}

export interface Agenda {
  events: AgendaEvent[];
  tasks: ItemOut[];
  // Where the now-line goes among the events (before events[index]): after what has ended, so an
  // event under way is the one at it, and carries it in its row. Null on other days.
  nowAt: number | null;
}

/** An event's place line: a link's host ("zoom.us"), else the place's name or the street of its address. */
export function agendaPlace(item: Pick<ItemOut, 'place' | 'address'>): AgendaPlace | null {
  const link = placeLink(item);
  if (link?.only) return {text: link.host, video: true};
  const name = placeName(item);
  return name ? {text: name, video: false} : null;
}

/**
 * The selected day's agenda. It has its events with their times and lines, and the now-line after
 * what has ended (today only), so one under way carries it. The next event today is lifted with
 * "in 5h" or, under way, "45m left". Then come its tasks in the grid's order, as `items` come
 * (itemsByDay): the timed ones by their time, the untimed after, the done ones last. A day an event
 * takes whole counts as an all-day event's: it is never the next event and never places the now-line.
 */
export function agenda(day: string, items: ItemOut[], calendars: CalendarOut[] | undefined, now: number, timeZone: string): Agenda {
  const names = new Map((calendars ?? []).map(calendar => [calendar.id, calendar.name]));
  const today = localDate(now, timeZone) === day;
  const events = items.filter(item => item.kind === 'event');
  const on = (item: ItemOut) => eventDay(item, day, timeZone);
  const timedAhead = (item: ItemOut) => !item.all_day && !on(item)?.whole && !!item.starts_at && !!item.ends_at && Date.parse(item.ends_at) > now;
  const next = today ? events.find(timedAhead) : undefined;
  const under = !!next && Date.parse(next.starts_at!) <= now;
  const ahead = events.findIndex(timedAhead);
  return {
    events: events.map(item => ({
      item,
      when: item.all_day || !item.starts_at || on(item)?.whole ? 'All day' : on(item)?.ends ? `Until ${clockTime(item.ends_at!, timeZone)}` : clockTime(item.starts_at, timeZone),
      line: [on(item)?.count, on(item) && !item.all_day ? daysRange(item, timeZone) : timeRange(item, timeZone), names.get(item.calendar_id)].filter(Boolean).join(' · '),
      place: agendaPlace(item),
      past: isPast(item, now, timeZone),
      next: item === next,
      startsIn: item === next && !under ? startsIn(item.starts_at!, now) : null,
      ongoing: item === next && under,
      left: item === next && under ? timeLeft(item.ends_at!, now) : null,
      progress: item === next && under ? (now - Date.parse(item.starts_at!)) / (Date.parse(item.ends_at!) - Date.parse(item.starts_at!)) : null,
    })),
    tasks: items.filter(item => item.kind === 'task'),
    nowAt: today ? (ahead < 0 ? events.length : ahead) : null,
  };
}

// ---------- The "+N" popover ----------

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The popover's distance from its "+N", and the least room it keeps from the grid's edges. */
export const POPOVER = {offset: 2, margin: 8} as const;

/**
 * Where the day's popover goes (board 11b): it hangs from the "+N", its left edge 2 px left of it
 * and 2 px below, over the cells underneath. With no room below it opens above. It stays inside
 * the grid.
 */
export function hangFrom(anchor: Rect, size: {width: number; height: number}, bounds: Rect): {left: number; top: number} {
  const maxLeft = bounds.left + bounds.width - POPOVER.margin - size.width;
  const left = Math.max(bounds.left + POPOVER.margin, Math.min(anchor.left - POPOVER.offset, maxLeft));
  const below = anchor.top + anchor.height + POPOVER.offset;
  const bottom = bounds.top + bounds.height - POPOVER.margin;
  let top = below;
  if (below + size.height > bottom) {
    const above = anchor.top - POPOVER.offset - size.height;
    top = above >= bounds.top + POPOVER.margin ? above : Math.max(bounds.top + POPOVER.margin, bottom - size.height);
  }
  return {left, top};
}

/** An item's key in the address: an occurrence of a recurring event is `id@start`. */
export const itemKey = (id: number, at: string | null) => (at ? `${id}@${at}` : String(id));

// ---------- Calendars by name ----------

/**
 * A calendar's name as a list shows it (the header's Calendars menu, Into, the editor's Calendar
 * menu). A name that appears more than once in `all` (one holiday calendar subscribed from two Google
 * accounts) carries its account's label, shown after it in `ink3`. A name that appears once doesn't.
 */
export function calendarLabel(calendar: Pick<CalendarOut, 'name' | 'account_id'>, all: Pick<CalendarOut, 'name'>[], accounts: {id: number; label: string}[]): {name: string; account: string | null} {
  const twice = all.filter(one => one.name === calendar.name).length > 1;
  const account = twice && calendar.account_id !== null ? accounts.find(one => one.id === calendar.account_id)?.label ?? null : null;
  return {name: calendar.name, account};
}

/**
 * Settings › Calendar's Google calendars by account: one group per account in Accounts' order, its
 * calendars in Google's order, then any whose account isn't known (account null). An account with
 * no calendars has no group. Todoist isn't here: it's the Todoist section's.
 */
export function calendarGroups<C extends Pick<CalendarOut, 'provider' | 'account_id' | 'position'>, A extends {id: number}>(calendars: C[], accounts: A[]): {account: A | null; calendars: C[]}[] {
  const google = [...calendars].sort((a, b) => a.position - b.position).filter(calendar => calendar.provider !== 'todoist');
  const known = new Set(accounts.map(account => account.id));
  return [
    ...accounts.map(account => ({account, calendars: google.filter(calendar => calendar.account_id === account.id)})),
    {account: null, calendars: google.filter(calendar => calendar.account_id === null || !known.has(calendar.account_id))},
  ].filter(group => group.calendars.length > 0);
}
