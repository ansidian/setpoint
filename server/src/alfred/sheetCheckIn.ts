// Check in on this (POST /api/alfred/check-ins): a check-in set from a task or an email with no
// model call, resting on exactly that thing, so nothing is matched from a vague name and nothing
// waits. The tap is the user's own ask. It has no chat of its own until it runs, like any other,
// and is worded by domain/checkInSheet.ts.
//
// A task's rests on that task alone (its items), so Mark done reads it as one open task. It is "only
// if it's not done" unless turned off, named by the same rule as Alfred's (domain/checkInCondition.ts):
// a repeating task by its open occurrence, the one done after it was set counting. A task already
// done, a repeating task's done occurrence, or an event is refused. An email's rests on that email
// alone (its sources), so it has no condition and no Mark done, which reads a check-in with no
// emails: its run reads the thread and says whether it has had a reply.
import type {CheckInOut, checkInSheetInput} from '@setpoint/shared';
import type {z} from 'zod';
import {eq} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import {nameCondition} from '../domain/checkInCondition.ts';
import {sheetWords} from '../domain/checkInSheet.ts';
import {notFound, SetpointError} from '../errors.ts';
import {isoNow, noteLive, transaction} from '../store.ts';
import type {Store} from '../store.ts';
import {checkInsOut} from './chats.ts';
import {conditionItem, conditionSource} from './settingCheckIns.ts';

/** Sets a check-in from the sheet. Its input as checkInSheetInput parsed it. */
export function setCheckInFromSheet(store: Store, input: z.output<typeof checkInSheetInput>): CheckInOut {
  return transaction(store, () => {
    const now = isoNow(store);
    const base = {asked: '', askedAt: now, note: input.note, dueAt: input.due_at, createdAt: now, conversationId: null, setFrom: input.from.kind};
    let row: typeof t.alfredCheckIns.$inferInsert;
    if (input.from.kind === 'task') {
      const key = String(input.from.item_id);
      const item = conditionItem(store, key);
      if (!item) throw notFound('No such task.');
      // The same rule as Alfred's condition, whether or not it's kept: an open task only.
      const named = nameCondition([key], () => item);
      if ('refused' in named) throw new SetpointError('check_in_task', item.kind !== 'task' ? 'Only a task can be checked in on here.' : 'This task is already done.', 409);
      const task = named.tasks[0]!;
      const words = sheetWords({kind: 'task', title: task.title, day: task.day}, input.choice, input.due_at, store.timeZone);
      row = {...base, ...words, sourceIds: [], itemSources: [conditionSource(store, task.item_id)], condition: input.only_if_not_done ? [task] : []};
    } else {
      const email = store.db.select({id: t.messages.id, subject: t.messages.subject}).from(t.messages).where(eq(t.messages.id, input.from.message_id)).get();
      if (!email) throw notFound('No such email.');
      const words = sheetWords({kind: 'email', subject: email.subject}, input.choice, input.due_at, store.timeZone);
      row = {...base, ...words, sourceIds: [email.id], itemSources: [], condition: []};
    }
    const id = store.db.insert(t.alfredCheckIns).values(row).returning({id: t.alfredCheckIns.id}).get().id;
    noteLive(store, {type: 'alfred', conversations: [], check_ins: [id]});
    return checkInsOut(store, [store.db.select().from(t.alfredCheckIns).where(eq(t.alfredCheckIns.id, id)).get()!])[0]!;
  });
}
