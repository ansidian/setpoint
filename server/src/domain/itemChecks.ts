// What makes no sense in an item as a change would leave it, in the words it's refused in. The
// command layer hands in the item as it would be and what the change adds. Only what the change
// adds is judged, so an old event keeps the reminders it had.
// - a reminder whose moment has passed would never go off, so it's refused, naming that moment. A
//   series (All events, This and following) and a repeating task aren't judged: later occurrences
//   still remind.
// - a task's reminders need its date, its time as the change sets it is on that date in the owner's
//   zone, and it repeats by its Todoist repeat, never by a rule.
// - Time to Leave, as it's turned on, needs a timed event with a place or an address: Google keeps
//   a location that starts with a street number as its address alone.
import {clockTime, remindersOf, UNTIMED_TASK_ANCHOR} from './reminders.ts';
import {localDay} from './time.ts';

export interface ItemAsChanged {
  kind: 'event' | 'task';
  all_day: boolean;
  starts_at: string | null;
  start_date: string | null;
  due_date: string | null;
  due_at: string | null;
  reminders: number[];
  place: string | null;
  address: string | null;
  recurrence: string | null;
  // A change to a series, or to a repeating task.
  repeats: boolean;
}

export interface ItemChange {
  // Reminders the item didn't have before.
  added: number[];
  // Time to Leave turned on by this change.
  leaveOn: boolean;
  // The change sets a task's due day or time. One Todoist holds is left as it has it.
  dueChanged: boolean;
}

/** The words an item change is refused in, or null. */
export function itemProblem(item: ItemAsChanged, change: ItemChange, {now, taskTime, timeZone}: {now: string; taskTime: string | null; timeZone: string}): string | null {
  if (item.kind === 'task') {
    if (item.recurrence) return 'A task repeats by its Todoist repeat, not a rule.';
    if (change.dueChanged && item.due_date && item.due_at && localDay(item.due_at, timeZone) !== item.due_date) return 'A task\'s time is on its due date.';
    if (change.added.length && !item.due_date) return 'A reminder needs a due date.';
    if (change.leaveOn) return 'A task has no Time to Leave.';
  } else if (change.leaveOn && (item.all_day || !item.starts_at || !(item.place?.trim() || item.address?.trim()))) {
    return 'Time to Leave needs a start time and a place.';
  }
  if (item.repeats || !change.added.length) return null;
  const moments = remindersOf({...item, id: 0, title: '', done: false, reminders: change.added, project: null, occurrence_start: null}, {taskTime: taskTime ?? UNTIMED_TASK_ANCHOR, timeZone});
  const passed = moments.map(reminder => reminder.at).filter(at => Date.parse(at) < Date.parse(now)).sort()[0];
  if (!passed) return null;
  const sameDay = localDay(passed, timeZone) === localDay(now, timeZone);
  const day = new Intl.DateTimeFormat('en-US', {timeZone, weekday: 'short', month: 'short', day: 'numeric'}).format(new Date(passed));
  return `The reminder at ${sameDay ? '' : `${day}, `}${clockTime(passed, timeZone)} has already passed.`;
}
