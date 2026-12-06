// When a check-in Alfred sets up runs: the day and time the user's words give, read in their zone.
// Alfred gives the day ("by Friday" is that Friday) and the time only when they named one; with
// none it's 9:00 AM. A moment already past, or more than a year away, is refused in words he can
// say back to them. A time put relative to a task or event ("the evening before it's due") he
// works out from the item's date, which must be one the question looked up and have a date
// (countedFrom); "morning" is 9:00 AM, as with no time, and "evening" 6:00 PM. A snooze Alfred makes
// is worked out the same way (snoozeEnd), its time with none given the Inbox's own snooze time.
import {addDays, localDay, localTime, weekday, zonedInstant} from './time.ts';

/** The time of day a check-in runs when the user gave a day alone. */
export const DEFAULT_CHECK_IN_TIME = '09:00';
const LATEST_DAYS = 366;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Fri 2026-10-09 09:00", as the tool's results say a moment to Alfred. */
export function toolWhen(instant: string, timeZone: string): string {
  const day = localDay(instant, timeZone);
  return `${WEEKDAYS[weekday(day)]} ${day} ${localTime(instant, timeZone)}`;
}

export type CheckInDue = {due_at: string} | {refused: string};

/**
 * The instant a check-in is due: `date` (YYYY-MM-DD) at `time` (24-hour HH:MM, or none for 9:00 AM)
 * in `timeZone`. Refused when either doesn't parse, when that moment isn't after `now`, or when it's
 * more than a year away.
 */
export function checkInDue(date: unknown, time: unknown, timeZone: string, now: string): CheckInDue {
  const due = momentAhead(date, time, DEFAULT_CHECK_IN_TIME, '9:00 AM', timeZone, now, 'when to check instead');
  if ('refused' in due) return due;
  if (localDay(due.at, timeZone) > addDays(localDay(now, timeZone), LATEST_DAYS)) return {refused: 'That is more than a year away. Ask the user for a nearer day.'};
  return {due_at: due.at};
}

/**
 * When a snooze Alfred makes ends: `date` at `time`, or with no time at `defaultTime` (Settings' task
 * time, else 9:00 AM, as the Inbox's own snooze gives each day). Refused when either doesn't parse or
 * that moment isn't after `now`. No further limit: the Inbox's Pick has none.
 */
export function snoozeEnd(date: unknown, time: unknown, defaultTime: string | null, timeZone: string, now: string): {until: string} | {refused: string} {
  const fallback = defaultTime ?? DEFAULT_CHECK_IN_TIME;
  const [hours, minutes] = fallback.split(':').map(Number) as [number, number];
  const end = momentAhead(date, time, fallback, `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`, timeZone, now, 'until when instead');
  return 'refused' in end ? end : {until: end.at};
}

/** `date` at `time` (or `fallback`) in `timeZone`, refused when it doesn't parse or isn't after `now`. */
function momentAhead(date: unknown, time: unknown, fallback: string, fallbackWords: string, timeZone: string, now: string, askInstead: string): {at: string} | {refused: string} {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T12:00:00Z`)) || new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) !== date) {
    return {refused: 'date must be a day, YYYY-MM-DD.'};
  }
  const given = typeof time === 'string' && time.trim() ? time.trim() : null;
  if (given !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(given)) return {refused: `time must be a 24-hour HH:MM, or left out for ${fallbackWords}.`};
  const at = zonedInstant(date, given ?? fallback, timeZone);
  if (Date.parse(at) <= Date.parse(now)) {
    return {refused: `${toolWhen(at, timeZone)} has already passed: it's ${toolWhen(now, timeZone)} now. Tell the user, and ask ${askInstead}.`};
  }
  return {at};
}

/** A task or event as this question's calendar tools gave it, enough to count a time from. */
export interface CountedItem {
  kind: string;
  title: string;
  // Its day, or null for a task with no date.
  date: string | null;
  // Its start (an event's) or due time (a task's), null when it has only a day.
  start: string | null;
}

export type CountedFrom = {said: string} | {refused: string};

/**
 * The item a check-in's time counts from ("the evening before it's due", "an hour before the
 * meeting"), as the tool's result says it back, so Alfred sees the date he counted from: refused
 * when this question's search didn't give it (he hasn't looked it up) or when it has no date.
 */
export function countedFrom(key: string, item: CountedItem | undefined, timeZone: string): CountedFrom {
  if (!item) return {refused: `counts_from ${JSON.stringify(key)} isn't an event or task this question found: look it up with search_calendar or list_items first, and count from the date it gives.`};
  if (!item.date) return {refused: `${JSON.stringify(item.title)} has no date to count from. Tell the user, and ask when to check instead.`};
  const what = `${item.kind === 'task' ? 'task' : 'event'} ${JSON.stringify(item.title)}`;
  const day = `${WEEKDAYS[weekday(item.date)]} ${item.date}`;
  if (!item.start) return {said: `${what} ${item.kind === 'task' ? 'due' : 'on'} ${day}, with no time`};
  return {said: `${what} ${item.kind === 'task' ? 'due' : 'starts'} ${toolWhen(item.start, timeZone)}`};
}
