// Ask again's times, for a check-in's finding (and the later "Check in on this"): Tomorrow, In 3 days
// and Next week, each counted in days from today and at the hour the check-in last ran (its due
// time, read in the user's zone), so a check-in set for 9:00 AM keeps asking at 9:00 AM. Pick a time
// starts at Tomorrow's moment.
import {parseClock, parseDay, timeChoices} from './compose.ts';
import {addDays, clockTime, instantAt, localDate, minutesOf} from './format.ts';

export type AskAgainChoice = 'tomorrow' | 'days3' | 'week';

export interface AskAgainOption {
  choice: AskAgainChoice;
  label: string;
  // When it runs again, and that moment in words ("Thu, Oct 8, 9:00 AM").
  at: string;
  when: string;
}

const CHOICES: [AskAgainChoice, string, number][] = [['tomorrow', 'Tomorrow', 1], ['days3', 'In 3 days', 3], ['week', 'Next week', 7]];

const onDay = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC'});

/** The three choices at `now`, for a check-in due (last) at `dueAt`. */
export function askAgainOptions(dueAt: string, now: number, timeZone: string): AskAgainOption[] {
  const today = localDate(now, timeZone);
  const minutes = minutesOf(dueAt, timeZone);
  return CHOICES.map(([choice, label, days]) => {
    const date = addDays(today, days);
    const at = instantAt(date, minutes, timeZone);
    return {choice, label, at, when: `${onDay(date)}, ${clockTime(at, timeZone)}`};
  });
}

/** Where Pick a time's day and time start: Tomorrow's moment. */
export const askAgainPickStart = (dueAt: string, now: number, timeZone: string) => askAgainOptions(dueAt, now, timeZone)[0]!.at;

/**
 * What Pick a time (and Change time) can be set to at `now`: only moments still to come. Its first
 * day is today while any of the list's times (every 15 minutes) are left today, else tomorrow; a
 * day's times are the list's still to come; a time left behind by the day it's on moves to that
 * day's first; and a typed time is taken only when still to come.
 */
export function pickFirstDay(now: number, timeZone: string): string {
  const today = localDate(now, timeZone);
  return pickTimes(today, now, timeZone).length ? today : addDays(today, 1);
}

/** The list's times on `date` still to come at `now`. */
export const pickTimes = (date: string, now: number, timeZone: string) =>
  timeChoices().filter(choice => Date.parse(instantAt(date, choice.minutes, timeZone)) > now);

/** `minutes` on `date`, or that day's first time still to come when it's gone by. */
export function pickTime(date: string, minutes: number, now: number, timeZone: string): number {
  if (Date.parse(instantAt(date, minutes, timeZone)) > now) return minutes;
  return pickTimes(date, now, timeZone)[0]?.minutes ?? minutes;
}

/** A typed time on `date`: its minutes when it reads and is still to come, else null (the field goes back). */
export function readPickTimeOn(date: string, text: string, current: number, now: number, timeZone: string): number | null {
  const minutes = parseClock(text, current);
  if (minutes === null || minutes < 0 || minutes >= 1440) return null;
  return Date.parse(instantAt(date, minutes, timeZone)) > now ? minutes : null;
}

/** A typed day: when it reads and isn't before the first day, else null. */
export function readPickDay(text: string, now: number, timeZone: string): string | null {
  const day = parseDay(text, localDate(now, timeZone));
  return day !== null && day >= pickFirstDay(now, timeZone) ? day : null;
}
