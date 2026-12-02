// Check in on this: a check-in set from a task or an email with no model call, resting on exactly
// that thing. Setpoint words it itself, as Alfred would have: its chat's name (the task's title or
// the email's subject), what the run checks, and in the user's place the sheet's own words with
// the time they picked ("Check in on this · In 3 days"). A task's asks whether it is done (a
// repeating one's occurrence named by the day it is due now); an email's whether its thread has
// had a reply. The user's note, written or not, is theirs, and the run is told so.
import type {CheckInSheetChoice, CheckInSheetSource} from '@setpoint/shared';
import {localDay, localTime} from './time.ts';

/** What the sheet was opened on, as its words need it. */
export type SheetThing =
  | {kind: 'task'; title: string; day: string | null}
  | {kind: 'email'; subject: string};

export interface SheetWords {
  title: string;
  what: string;
  asked: string;
}

const CHOICES: Record<Exclude<CheckInSheetChoice, 'pick'>, string> = {tomorrow: 'Tomorrow', days3: 'In 3 days', week: 'Next week'};
const TITLE = 60;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Fri, Oct 9, 9:00 AM" in the user's zone, as the sheet's choices say a moment. */
export function sheetMoment(instant: string, timeZone: string): string {
  const day = localDay(instant, timeZone);
  const date = new Date(`${day}T12:00:00Z`);
  const [hours, minutes] = localTime(instant, timeZone).split(':').map(Number) as [number, number];
  const clock = `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
  return `${WEEKDAYS[date.getUTCDay()]}, ${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${clock}`;
}

/** A repeating task's occurrence by its day, "Fri, Oct 9". */
const onDay = (day: string) => {
  const date = new Date(`${day}T12:00:00Z`);
  return `${WEEKDAYS[date.getUTCDay()]}, ${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
};

/** The words a check-in set from the sheet keeps. */
export function sheetWords(thing: SheetThing, choice: CheckInSheetChoice, dueAt: string, timeZone: string): SheetWords {
  const when = choice === 'pick' ? sheetMoment(dueAt, timeZone) : CHOICES[choice];
  const asked = `Check in on this · ${when}`;
  if (thing.kind === 'task') {
    const named = thing.day ? `${thing.title} (${onDay(thing.day)})` : thing.title;
    return {title: thing.title.slice(0, TITLE), what: `Whether ${named} is done`, asked};
  }
  const subject = thing.subject.trim() || '(no subject)';
  return {title: subject.slice(0, TITLE), what: `Whether “${subject}” has had a reply`, asked};
}

/** Said in a run's first message, in place of the user's words, for one set from the sheet. */
export function sheetOpening(from: CheckInSheetSource, askedWhen: string, note: string): string[] {
  return [
    `Check-in. The user set this ${askedWhen} with Check in on this, on ${from === 'task' ? 'the task' : 'the email'} below, with no words of their own${note ? ' but their note' : ''}.`,
    from === 'task'
      ? 'Check whether the task is done. Done: nothing to read, so set quiet. Not done: say so, and what you see about it.'
      : 'Check whether its thread has had a reply since it was set: from the others to the user\'s last email, or from the user to theirs. Replied: nothing to read, so set quiet. Not yet: say who hasn\'t answered and since when.',
    ...(note ? [`Their note: ${note}`] : []),
  ];
}
