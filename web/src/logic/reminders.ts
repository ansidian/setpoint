// Reminders as the editor and the detail word them. Each is minutes from the item's moment, a
// negative one after it, 4 weeks either side. The moment is a timed event's start, a timed task's
// due time, an all-day event's midnight, and a dated task's Settings' task time on its day
// (9:00 AM at None). A task with no date has none. A preset's offset keeps its words
// ("10 min before"). Any other reads as the moment it goes off, the offset quiet beside it
// ("Sun, Oct 25, 8:00 PM" · "1 day 18 hrs before").
//
// The line's reminders become offsets here, a moment counted in real minutes from the item's in its
// time zone. On a new item they replace Settings' default and sit beside what's ticked in the
// editor. On an edited item they add to its own. Taking the phrase out takes out only them.
import type {ItemOut, ItemPushOut} from '@setpoint/shared';
import {REMINDER_LIMIT_MINUTES} from '@setpoint/shared';
import {dayTitle} from './calendar.ts';
import {remindersLine} from './detail.ts';
import type {ReminderRead} from './compose.ts';
import {clockTime, instantAt, localDate} from './format.ts';

const MINUTE = 60_000;

/** The Add reminder menu's presets, in its order, before Custom…. */
export const REMINDER_PRESETS = [0, 5, 10, 15, 30, 60, 120, 1440];
/** As many as an item can have (the API's limit). */
export const REMINDER_MAX = 10;
/** What a dated task without a time counts from when Settings' task time is None. */
export const UNTIMED_TASK_TIME = '09:00';

const isPreset = (minutes: number) => REMINDER_PRESETS.includes(minutes);

/** Minutes after midnight a dated task without a time counts from: Settings' task time, or 9:00 AM. */
export function taskTimeMinutes(taskTime: string | null): number {
  const [hours, minutes] = (taskTime ?? UNTIMED_TASK_TIME).split(':').map(Number);
  return hours! * 60 + minutes!;
}

type Anchored = Pick<ItemOut, 'kind' | 'all_day' | 'starts_at' | 'start_date' | 'due_date' | 'due_at'>;

/** The instant (ms) an item's reminders count from, or null for a task with no date. */
export function reminderAnchor(item: Anchored, taskTime: string | null, timeZone: string): number | null {
  if (item.kind === 'task') {
    if (!item.due_date) return null;
    return Date.parse(item.due_at ?? instantAt(item.due_date, taskTimeMinutes(taskTime), timeZone));
  }
  if (item.all_day) return item.start_date ? Date.parse(instantAt(item.start_date, 0, timeZone)) : null;
  return item.starts_at ? Date.parse(item.starts_at) : null;
}

/** When a reminder goes off. */
export const reminderMoment = (anchor: number, minutes: number) => anchor - minutes * MINUTE;
/** A moment picked, as its offset from the anchor. */
export const offsetAt = (anchor: number, moment: number) => Math.round((anchor - moment) / MINUTE);

/** "1 day 18 hrs", "2 hrs", "1 hr 30 min", "45 min". */
function span(minutes: number): string {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  return [
    days ? `${days} ${days === 1 ? 'day' : 'days'}` : null,
    hours ? `${hours} ${hours === 1 ? 'hr' : 'hrs'}` : null,
    mins ? `${mins} min` : null,
  ].filter(Boolean).join(' ');
}

/** An offset in words: "1 day 18 hrs before", "2 hrs after", "At the start". */
export function relativeLine(minutes: number): string {
  if (minutes === 0) return 'At the start';
  return `${span(Math.abs(minutes))} ${minutes > 0 ? 'before' : 'after'}`;
}

/** Whether a reminder's moment has gone by, so it would never go off. */
export const hasPassed = (anchor: number, minutes: number, now: number) => reminderMoment(anchor, minutes) < now;

/** The reminders still to come for an item at `now`, so a copy or an import never brings one that would be refused. */
export function stillToCome(item: Anchored, reminders: number[], now: number, taskTime: string | null, timeZone: string): number[] {
  const anchor = reminderAnchor(item, taskTime, timeZone);
  return anchor === null ? reminders : reminders.filter(minutes => !hasPassed(anchor, minutes, now));
}

/** Why a moment picked can't be a reminder (gone by, or past 4 weeks either side), or null. */
export function customProblem(minutes: number, passed = false): string | null {
  if (passed) return 'That reminder\'s time has already passed.';
  if (Math.abs(minutes) <= REMINDER_LIMIT_MINUTES) return null;
  return `That's more than 4 weeks ${minutes > 0 ? 'before' : 'after'}: a reminder goes within 4 weeks either side.`;
}

/** One reminder's words: a preset's, or its moment with the offset quiet beside it. With no anchor, the offset. */
export function reminderWords(minutes: number, anchor: number | null, timeZone: string): {text: string; quiet: string | null; custom: boolean} {
  if (isPreset(minutes)) return {text: remindersLine([minutes])!, quiet: null, custom: false};
  if (anchor === null) return {text: relativeLine(minutes), quiet: null, custom: true};
  const moment = reminderMoment(anchor, minutes);
  return {text: `${dayTitle(localDate(moment, timeZone))}, ${clockTime(moment, timeZone)}`, quiet: relativeLine(minutes), custom: true};
}

/** The order reminders are shown in: the before-ones nearest the start first, then the after-ones the same. */
export function inOrder(reminders: number[]): number[] {
  const key = (minutes: number) => (minutes >= 0 ? minutes : REMINDER_LIMIT_MINUTES - minutes);
  return [...new Set(reminders)].sort((a, b) => key(a) - key(b));
}

/** The detail's lines: the presets in one ("At the start, 10 min, 1 hour before"), then each other one at its moment. */
export function reminderLines(reminders: number[], anchor: number | null, timeZone: string): {text: string; quiet: string | null}[] {
  const presets = remindersLine(reminders.filter(isPreset));
  const others = inOrder(reminders.filter(minutes => !isPreset(minutes))).map(minutes => {
    const {text, quiet} = reminderWords(minutes, anchor, timeZone);
    return {text, quiet};
  });
  return [...(presets ? [{text: presets, quiet: null}] : []), ...others];
}

/** The line's reminders as offsets from `anchor`, as typed. */
const readOffsets = (reads: ReminderRead[], anchor: number, timeZone: string) =>
  reads.map(read => ('minutes' in read ? read.minutes : offsetAt(anchor, Date.parse(instantAt(read.date, read.time, timeZone)))));

/**
 * The line's reminders as offsets from `anchor`, the same one once. Past 4 weeks they go, and with
 * no anchor all do. Given now, so do those gone by (`linePassed` says so under the line).
 */
export function lineOffsets(reads: ReminderRead[], anchor: number | null, timeZone: string, now: number | null = null): number[] {
  if (anchor === null) return [];
  return [...new Set(readOffsets(reads, anchor, timeZone).filter(minutes => customProblem(minutes, now !== null && hasPassed(anchor, minutes, now)) === null))];
}

/** Whether the line typed a reminder whose moment has gone by, which it leaves out. */
export const linePassed = (reads: ReminderRead[], anchor: number | null, timeZone: string, now: number | null) =>
  anchor !== null && now !== null && readOffsets(reads, anchor, timeZone).some(minutes => hasPassed(anchor, minutes, now));

/**
 * An item's reminders with the line's: what was picked (null, Settings' default) and the line's
 * beside it, 10 at most, what was picked first. With none from the line, what was picked.
 */
export function withLine(picked: number[] | null, line: number[]): number[] | null {
  if (!line.length) return picked;
  return inOrder([...new Set([...(picked ?? []), ...line])].slice(0, REMINDER_MAX));
}

/**
 * The Reminders row changed to `list` while the line set `line`: what's picked beside the line's (one
 * the item had stays its own). Taking out one the line set sets them all by hand, as `list`.
 */
export function rowReminders(list: number[], picked: number[] | null, line: number[]): {reminders: number[] | null; byHand: boolean} {
  if (line.some(minutes => !list.includes(minutes))) return {reminders: list, byHand: true};
  return {reminders: list.filter(minutes => !line.includes(minutes) || (picked ?? []).includes(minutes)), byHand: false};
}

/**
 * The pushes still to come at `now`, or null when none is: a reminder counts until its moment, Time to
 * Leave until the event starts.
 */
export function pushAhead(push: ItemPushOut | null, now: number): ItemPushOut | null {
  if (!push) return null;
  const reminders = push.reminders.filter(({at}) => Date.parse(at) > now);
  const leave = push.time_to_leave && Date.parse(push.time_to_leave.until) > now ? push.time_to_leave : null;
  return reminders.length || leave ? {reminders, time_to_leave: leave} : null;
}

/** The next moment a push still to come goes (ms), so the mark changes then, or null for none. */
export function nextPushGoes(push: ItemPushOut | null): number | null {
  if (!push) return null;
  const moments = [...push.reminders.map(({at}) => Date.parse(at)), ...(push.time_to_leave ? [Date.parse(push.time_to_leave.until)] : [])];
  return Math.min(...moments);
}

type Pushed = Pick<ItemOut, 'push' | 'kind' | 'all_day' | 'due_at' | 'start_date' | 'due_date'>;

/**
 * What the detail's bell says is still to come at `now`: "Reminder 30 min before · Time to Leave". A
 * timed item's reminders read as the detail's Reminders row words them. An all-day event's or an
 * untimed task's read as their moment ("Reminder at 9:00 AM", with the day when it isn't the item's).
 * Null for none.
 */
export function pushLine(item: Pushed, now: number, timeZone: string): string | null {
  const push = pushAhead(item.push, now);
  if (!push) return null;
  const parts: string[] = [];
  if (push.reminders.length) {
    const untimed = item.kind === 'task' ? !item.due_at : item.all_day;
    const day = item.kind === 'task' ? item.due_date : item.start_date;
    const first = push.reminders[0]!;
    const words = untimed
      ? [...push.reminders].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map(({at}) => {
        const date = localDate(at, timeZone);
        return date === day ? `at ${clockTime(at, timeZone)}` : `${dayTitle(date)}, ${clockTime(at, timeZone)}`;
      })
      : reminderLines(push.reminders.map(one => one.minutes), reminderMoment(Date.parse(first.at), -first.minutes), timeZone).map(line => line.text);
    const said = words.join(', ');
    parts.push(`${push.reminders.length > 1 ? 'Reminders' : 'Reminder'} ${said.startsWith('At ') ? `a${said.slice(1)}` : said}`);
  }
  if (push.time_to_leave) parts.push('Time to Leave');
  return parts.join(' · ');
}
