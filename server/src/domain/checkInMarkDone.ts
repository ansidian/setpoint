// Mark done on a check-in's finding: the one task it rests on, when that task is still open. It
// covers "I did it, I just never ticked it", with no model: Setpoint knows the task.
//
// It reads everything the check-in rests on: its emails and its items (a condition's tasks are
// among the items, so it shows whether or not the check-in was asked for "only if it's not done").
// It rests on one task when it has no emails and every item is that task: the task itself or a done
// occurrence of it (Alfred sometimes gives last month's done occurrence as context). An event, a
// second task, an email, or an item since deleted means no Mark done.
//
// Still open means: a one-off task not ticked; a repeating task (never done itself) with no
// occurrence completed since the check-in was set, the rule its condition uses
// (domain/checkInCondition.ts), so a tick in Todoist doesn't leave Mark done completing the next
// occurrence. A repeating task completes the occurrence due now, as ticking it in Calendar does.
import {conditionTaskDone} from './checkInCondition.ts';

/** An item as Mark done reads it, as it stands now. */
export interface MarkDoneItem {
  id: number;
  kind: 'event' | 'task';
  title: string;
  cancelled: boolean;
  doneAt: string | null;
  // Set on a repeating task's done occurrence row.
  recurringItemId: number | null;
  dueRecurring: boolean;
  dueDate: string | null;
}

/** The task Mark done completes: a repeating one's occurrence by the day it's due. */
export interface MarkDoneTask {
  item_id: number;
  title: string;
  occurrence_date: string | null;
}

/**
 * The one open task a check-in rests on, or null. `find` gives an item as it stands now (null once
 * deleted); `occurrencesDoneAt` when each of a repeating task's done occurrences was completed.
 */
export function markDoneTask(
  checkIn: {sourceCount: number; itemIds: number[]; createdAt: string},
  find: (id: number) => MarkDoneItem | null,
  occurrencesDoneAt: (taskId: number) => string[],
): MarkDoneTask | null {
  if (checkIn.sourceCount > 0 || !checkIn.itemIds.length) return null;
  const tasks = new Set<number>();
  for (const id of checkIn.itemIds) {
    const item = find(id);
    if (!item || item.cancelled || item.kind !== 'task') return null;
    tasks.add(item.recurringItemId ?? item.id);
  }
  if (tasks.size !== 1) return null;
  const task = find([...tasks][0]!);
  if (!task || task.cancelled || task.kind !== 'task' || task.recurringItemId !== null) return null;
  if (task.dueRecurring && !task.dueDate) return null;
  if (conditionTaskDone({task, occurrencesDoneAt: occurrencesDoneAt(task.id)}, checkIn.createdAt)) return null;
  return {item_id: task.id, title: task.title, occurrence_date: task.dueRecurring ? task.dueDate : null};
}
