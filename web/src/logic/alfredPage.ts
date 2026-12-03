// Alfred's page's words and small rules, tested as tables: when a check-in ran or runs, how one
// closed, what its editor may save, and where a search's words fall in a chat's row.
import type {AnswerCheckInOut, CheckInConditionTaskOut, CheckInOut} from '@setpoint/shared';
import {clockTime, daysBetween, localDate} from './format.ts';
import type {Run} from './search.ts';

/**
 * Where a search of the chats marks a row's text: every place each of its words falls, any case, as
 * the server matches them (server/src/domain/alfredChats.ts › searchWords: inside a word too).
 */
export function chatWordRuns(text: string, query: string): Run[] {
  const words = query.toLowerCase().replace(/["“”]/g, ' ').split(/\s+/).filter(Boolean);
  const lower = text.toLowerCase();
  const runs: Run[] = [];
  for (const word of words) {
    for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + word.length)) runs.push({start: at, end: at + word.length});
  }
  return runs;
}

const onDay = (date: string, options: Intl.DateTimeFormatOptions) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {...options, timeZone: 'UTC'});

/**
 * A moment just past, as a run's line says it: "9:00 AM" today, "Yesterday 9:00 AM", "Fri 9:00 AM"
 * within the week, then "Oct 3, 9:00 AM" (with the year when it isn't this one).
 */
export function pastWhen(at: string, now: number, timeZone: string): string {
  const day = localDate(at, timeZone);
  const today = localDate(now, timeZone);
  const days = daysBetween(day, today);
  const time = clockTime(at, timeZone);
  if (days === 0) return time;
  if (days === 1) return `Yesterday ${time}`;
  if (days > 1 && days < 7) return `${onDay(day, {weekday: 'short'})} ${time}`;
  return `${onDay(day, day.slice(0, 4) === today.slice(0, 4) ? {month: 'short', day: 'numeric'} : {month: 'short', day: 'numeric', year: 'numeric'})}, ${time}`;
}

/** A day only, for Earlier's rows: "Today", "Yesterday", "Fri", "Oct 3". */
export function pastDay(at: string, now: number, timeZone: string): string {
  const day = localDate(at, timeZone);
  const today = localDate(now, timeZone);
  const days = daysBetween(day, today);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days > 1 && days < 7) return onDay(day, {weekday: 'short'});
  return onDay(day, day.slice(0, 4) === today.slice(0, 4) ? {month: 'short', day: 'numeric'} : {month: 'short', day: 'numeric', year: 'numeric'});
}

/**
 * The tasks an "only if it's not done" check-in names, as a phrase: "Car Wash", a repeating one by
 * the day it was due when set ("Water the plants, Friday" within a week either way, else "…, Oct 3"),
 * several joined ("Car Wash and Pay rent", "A, B and C").
 */
export function conditionTasks(condition: readonly Pick<CheckInConditionTaskOut, 'title' | 'day'>[], now: number, timeZone: string): string {
  const today = localDate(now, timeZone);
  const names = condition.map(task => {
    if (!task.day) return task.title;
    const days = Math.abs(daysBetween(today, task.day));
    return `${task.title}, ${onDay(task.day, days < 7 ? {weekday: 'long'} : task.day.slice(0, 4) === today.slice(0, 4) ? {month: 'short', day: 'numeric'} : {month: 'short', day: 'numeric', year: 'numeric'})}`;
  });
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '';
}

/** A reminder Alfred set: it rests on nothing, has no run and no chat to open, and shows its words. */
export const isReminder = (checkIn: Pick<CheckInOut, 'set_from'>) => checkIn.set_from === 'reminder';

/** One set with Check in on this, from a task or an email, with no chat. */
const fromSheet = (checkIn: Pick<CheckInOut, 'set_from'>) => checkIn.set_from === 'task' || checkIn.set_from === 'email';

/**
 * What the user asked for, as a check-in's band, card, editor and run chat say it: their words in
 * quotes (a reminder's too), or for one set with Check in on this the sheet's own words, unquoted
 * ("Check in on this · In 3 days").
 */
export const askedWords = (checkIn: Pick<CheckInOut, 'asked' | 'set_from'>) => (fromSheet(checkIn) ? checkIn.asked : `“${checkIn.asked}”`);

/**
 * The chat a check-in's row names: a result's the chat it ran in, the others' the chat they were set
 * up in (either, failing the other). One set with Check in on this has none until it runs: "Check in on this".
 * A reminder names its chat only while it's coming up: once it arrives, nothing on it leads to a chat.
 */
export function checkInChatName(checkIn: Pick<CheckInOut, 'status' | 'chat' | 'run' | 'set_from'>): string | null {
  if (isReminder(checkIn) && checkIn.status !== 'upcoming') return null;
  const ready = checkIn.status === 'ready';
  const name = ready ? checkIn.run?.name ?? checkIn.chat?.name : checkIn.chat?.name ?? checkIn.run?.name;
  return name ?? (fromSheet(checkIn) ? 'Check in on this' : null);
}

/**
 * A conversation's upcoming check-in, the soonest: one resting on any of its emails `messageIds`
 * (Check in on this's, or Alfred's citing it). Each email's menu shows it and opens it in place of
 * setting another, as a task's does, until it runs.
 */
export function emailCheckIn<T extends Pick<CheckInOut, 'due_at' | 'sources'>>(upcoming: readonly T[] | undefined, messageIds: readonly number[]): T | null {
  const on = (upcoming ?? []).filter(one => one.sources.some(source => messageIds.includes(source.message_id)));
  return on.sort((a, b) => a.due_at.localeCompare(b.due_at))[0] ?? null;
}

/**
 * A task's upcoming check-in, the soonest: one resting on it, or skipped once it's done. Its detail
 * and menu show it and open it in place of setting another.
 */
export function taskCheckIn<T extends Pick<CheckInOut, 'due_at' | 'items' | 'condition'>>(upcoming: readonly T[] | undefined, itemId: number): T | null {
  const on = (upcoming ?? []).filter(one => one.items.some(item => item.id === itemId) || one.condition.some(task => task.item_id === itemId));
  return on.sort((a, b) => a.due_at.localeCompare(b.due_at))[0] ?? null;
}

/**
 * What an "only if it's not done" check-in's card and row say of its condition, or null for an
 * ordinary one: "Skipped if Car Wash is done first" while it waits, "Car Wash is done" on hold,
 * "Car Wash was done" once skipped at its time.
 */
export function conditionLine(checkIn: Pick<CheckInOut, 'held' | 'status' | 'closed_as'> & {condition: readonly Pick<CheckInConditionTaskOut, 'title' | 'day'>[]}, now: number, timeZone: string): string | null {
  if (!checkIn.condition.length) return null;
  const tasks = conditionTasks(checkIn.condition, now, timeZone);
  const several = checkIn.condition.length > 1;
  if (checkIn.status === 'closed' && checkIn.closed_as === 'skipped') return `${tasks} ${several ? 'were' : 'was'} done`;
  if (checkIn.held) return `${tasks} ${several ? 'are' : 'is'} done`;
  if (checkIn.status !== 'upcoming') return null;
  return `Skipped if ${tasks} ${several ? 'are' : 'is'} done first`;
}

/** How an Earlier check-in closed: "Closed quietly · Nothing new from Sam.", "Done Oct 3", "Read today", "Skipped · Car Wash was done". */
export function closedLine(checkIn: Pick<CheckInOut, 'closed_as' | 'closed_at' | 'finding'> & {condition?: readonly Pick<CheckInConditionTaskOut, 'title' | 'day'>[]}, now: number, timeZone: string): string {
  const when = checkIn.closed_at ? pastDay(checkIn.closed_at, now, timeZone) : '';
  if (checkIn.closed_as === 'skipped') {
    const line = conditionLine({condition: checkIn.condition ?? [], held: false, status: 'closed', closed_as: 'skipped'}, now, timeZone);
    return line ? `Skipped · ${line}` : 'Skipped';
  }
  if (checkIn.closed_as === 'quiet') return checkIn.finding ? `Closed quietly · ${checkIn.finding}` : 'Closed quietly';
  const day = when === 'Today' || when === 'Yesterday' ? when.toLowerCase() : when;
  return `${checkIn.closed_as === 'read' ? 'Read' : 'Done'}${day ? ` ${day}` : ''}`;
}

/** The editor's Save: refused with its reason, or null when it can go. A time past runs it at once, so it's refused. */
export function checkInProblem(what: string, dueAt: string, now: number, reminder = false): string | null {
  if (!what.trim()) return reminder ? 'Say what to remind you of' : 'Say what Alfred will check';
  if (what.trim().length > 500) return 'At most 500 characters';
  if (Date.parse(dueAt) <= now) return 'Pick a time still to come';
  return null;
}

/** How long chats stay in Chats, as the new chat pane's foot says it (Settings › Alfred). */
export function keptLine(days: number | null): string {
  if (days === null) return 'Chats are kept until you delete them';
  return `Chats are kept until you delete them, and archived after ${days === 1 ? 'a day' : `${days} days`} untouched`;
}

/** Where a check-in Alfred set up stands, as his answer's card says it. */
export type CheckInCardState = 'waiting' | 'changed' | 'again' | 'held' | 'ready' | 'failed' | 'closed' | 'quiet' | 'skipped' | 'cancelled' | 'deleted';

/**
 * The card's state and the line after "Check-in": "Waiting", "Time changed" (moved here or in
 * Check-ins), "Asking again" (back in Upcoming by Ask again), "Skipped" (on hold, its tasks done,
 * or closed so at its time), "Ready to read", "Couldn’t check", "Ran Fri 9:00 AM", "Closed quietly", "Cancelled",
 * or "Deleted from Check-ins".
 */
export function checkInCardLine(card: Pick<AnswerCheckInOut, 'due_at' | 'check_in' | 'gone'>, now: number, timeZone: string): {state: CheckInCardState; line: string} {
  const checkIn = card.check_in;
  if (!checkIn) return card.gone === 'cancelled' ? {state: 'cancelled', line: 'Cancelled'} : {state: 'deleted', line: 'Deleted from Check-ins'};
  // "Only if it's not done", its tasks done: on hold until its time, then skipped.
  if (checkIn.status === 'upcoming' && checkIn.held) return {state: 'held', line: 'Skipped'};
  if (checkIn.closed_as === 'skipped') return {state: 'skipped', line: 'Skipped'};
  // Asked again, it's back in Upcoming with its last run behind it.
  if (checkIn.status === 'upcoming' && checkIn.ran_at) return {state: 'again', line: 'Asking again'};
  if (checkIn.status === 'upcoming') return checkIn.due_at === card.due_at ? {state: 'waiting', line: 'Waiting'} : {state: 'changed', line: 'Time changed'};
  if (checkIn.status === 'ready') return checkIn.error ? {state: 'failed', line: 'Couldn’t check'} : {state: 'ready', line: 'Ready to read'};
  if (checkIn.closed_as === 'quiet') return {state: 'quiet', line: 'Closed quietly'};
  return {state: 'closed', line: checkIn.ran_at ? `Ran ${pastWhen(checkIn.ran_at, now, timeZone)}` : 'Done'};
}

/**
 * The check-in result the band (and the phone's card) shows: the oldest still waiting to be read,
 * leaving out the one whose run chat is open on Alfred's page (opening it reads it), and how many
 * wait in all, that one included.
 */
export function bandCheckIn<T extends Pick<CheckInOut, 'check_in_id' | 'ran_at' | 'due_at' | 'run'>>(ready: T[], openChat: number | null): {checkIn: T; count: number} | null {
  const waiting = ready.filter(one => openChat === null || one.run?.conversation_id !== openChat)
    .sort((a, b) => (a.ran_at ?? a.due_at).localeCompare(b.ran_at ?? b.due_at) || a.check_in_id - b.check_in_id);
  return waiting[0] ? {checkIn: waiting[0], count: waiting.length} : null;
}

/** A run's answer as the band shows it: its first sentence (`finding`), bold, then the rest. A reminder's, its words. */
export function findingParts(checkIn: Pick<CheckInOut, 'finding' | 'result' | 'error'> & Partial<Pick<CheckInOut, 'what' | 'set_from'>>): {lead: string; rest: string} {
  if (checkIn.error) return {lead: 'Couldn’t check.', rest: checkIn.error};
  if (checkIn.set_from === 'reminder') return {lead: checkIn.what ?? '', rest: ''};
  const lead = checkIn.finding ?? '';
  const result = checkIn.result?.replace(/\s+/g, ' ').trim() ?? '';
  return {lead, rest: lead && result.startsWith(lead) ? result.slice(lead.length).trim() : ''};
}
