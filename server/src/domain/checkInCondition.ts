// A check-in asked for "only if it's not done": the tasks its condition names, and whether they're
// done. Alfred names them by key when the user's words are conditional ("follow up if I haven't done
// the car wash"), apart from the other items the check-in rests on. While every named task is done
// it is on hold; at its time it is decided once (alfred/checkIns.ts).
//
// Done means: a one-off task ticked (here or in Todoist's apps); a repeating task, which is never
// done itself, with a done occurrence completed after the check-in was set. A repeating task has one
// open occurrence at a time, so any completion after that is the occurrence the check-in rests on
// (postponed, pulled earlier or ticked late) or a later one: it never follows the task on. A
// check-in asked again keeps the time it was set, so it still rests on that one occurrence. A
// deleted task is not done: the check-in runs and says it's gone.

/** A named task as the check-in keeps it: its title, and a repeating task's due day when it was set. */
export interface ConditionTask {
  item_id: number;
  title: string;
  day: string | null;
}

/** An item as naming reads it. */
export interface ConditionItem {
  id: number;
  kind: 'event' | 'task';
  title: string;
  doneAt: string | null;
  // Set on a repeating task's done occurrence row.
  recurringItemId: number | null;
  dueRecurring: boolean;
  dueDate: string | null;
}

/**
 * The condition's tasks from set_check_in's only_if_not_done, or why not, in words Alfred can act
 * on. Left out (undefined), there is none. `find` gives the item a key names, or null.
 */
export function nameCondition(given: unknown, find: (key: string) => ConditionItem | null): {tasks: ConditionTask[]} | {refused: string} {
  if (given === undefined || given === null) return {tasks: []};
  const keys = Array.isArray(given) ? [...new Set(given.filter((key): key is string => typeof key === 'string' && key.trim() !== '').map(key => key.trim()))] : [];
  if (!keys.length) {
    return {refused: 'only_if_not_done names no task. Give the key of the one open task the user\'s condition is about, or leave only_if_not_done out (the check-in then runs whatever the state), or ask them which task they mean.'};
  }
  const tasks: ConditionTask[] = [];
  for (const key of keys) {
    const item = find(key);
    if (!item) return {refused: `${key} isn't a task's key from search_calendar or list_items. Search for the task and give its key, or ask the user which task they mean.`};
    if (item.kind !== 'task') return {refused: `${item.title} is an event, and only a task can be done. Name the task the condition is about, or leave only_if_not_done out.`};
    if (item.recurringItemId !== null) {
      return {refused: `${item.title} (key ${key}) is a done occurrence of a repeating task. Name the repeating task by the key of its open occurrence.`};
    }
    if (item.doneAt !== null) {
      return {refused: `${item.title} is already done, so there is nothing to wait for. Set the check-in without only_if_not_done, or ask the user which task they mean.`};
    }
    tasks.push({item_id: item.id, title: item.title, day: item.dueRecurring ? item.dueDate : null});
  }
  return {tasks};
}

/** A named task as it stands now: the task (null once deleted), and when each of its done occurrences was completed. */
export interface ConditionState {
  task: Pick<ConditionItem, 'doneAt'> | null;
  occurrencesDoneAt: string[];
}

/** Whether a named task is done, for a check-in set at `setAt`. */
export function conditionTaskDone(state: ConditionState, setAt: string): boolean {
  if (!state.task) return false;
  if (state.task.doneAt !== null) return true;
  const set = Date.parse(setAt);
  return state.occurrencesDoneAt.some(at => Date.parse(at) > set);
}

/** Whether a check-in's condition holds it: it names tasks, and every one is done. */
export function conditionMet(states: ConditionState[], setAt: string): boolean {
  return states.length > 0 && states.every(state => conditionTaskDone(state, setAt));
}
