// Alfred's check-ins, set up when the user's own message asks for one ("Remind me if he hasn't
// replied by Friday"): set_check_in takes their complete message, which must be one of theirs in
// this chat since its run starts from those words (not as a guard: in a chat that has read mail, the
// intent check in intent.ts confirms they asked), what he'll check, its day and time (domain/checkInTime.ts: 9:00 AM when they named no
// time, a moment past refused), a short note on what matters, and the emails and items it rests on.
// Their words and when they said them are saved with it, so its run (checkIns.ts) starts from that
// context alone. One a question, and none in a check-in's run, which has no user's message: a run
// can never set up another.
//
// When the user's words are conditional ("follow up if I haven't done the car wash"), he names the
// task the condition is about in only_if_not_done, by key, apart from the other items it rests on:
// a key that isn't an open task (an event, a done task, a repeating task's done occurrence) or none
// at all is refused, in words he can act on (domain/checkInCondition.ts). The named tasks join the
// items it rests on, so its run reads them.
//
// A time from a phrase about a task or event ("the evening before it's due", "an hour before the
// meeting") is worked out by him from the item's date and given as a fixed day and time, with the
// item's key in counts_from: a key this question's search didn't give (he hasn't looked it up) or a
// task with no date is refused, and the result says back the date he counted from. The item joins
// the ones it rests on. Nothing ties the time to the item: if it moves, the check-in stays.
//
// Marked as a reminder (the user asked outright for only a reminder, no task), it rests on nothing:
// `what` is what to remind them of, and the emails, items and condition given are dropped. At its
// time it is Ready to read with those words, with no run (checkIns.ts). Resting on nothing isn't
// enough to make one: unmarked, it is a check-in that runs.
//
// Nothing is kept until his answer is: the check-in goes in with the turn, in the same write, so a
// Stop, a failure or the step limit sets up nothing. The turn keeps a record of it as he set it up,
// so his answer's card says what became of it: still waiting (its time changed in Check-ins or
// here), ran, closed, or cancelled or deleted.
import type {AnswerCheckInOut, AnswerItemOut} from '@setpoint/shared';
import {eq, inArray} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import type {StoredCheckIn} from '../db/schema.ts';
import {nameCondition} from '../domain/checkInCondition.ts';
import type {ConditionItem, ConditionTask} from '../domain/checkInCondition.ts';
import {checkInDue, countedFrom, toolWhen} from '../domain/checkInTime.ts';
import {notFound} from '../errors.ts';
import type {Store} from '../store.ts';
import {checkInsOut} from './chats.ts';

/** A check-in set up for this question, kept with the answer. */
export interface PreparedCheckIn {
  title: string;
  what: string;
  asked: string;
  askedAt: string;
  note: string;
  dueAt: string;
  sourceIds: number[];
  itemSources: AnswerItemOut[];
  condition: ConditionTask[];
  reminder: boolean;
}

/** What set_check_in needs beyond the other tools' context. */
export interface CheckInContext {
  store: Store;
  now: string;
  // The user's own messages in this chat with when each was asked, this one last: never a pressed choice.
  asked: {question: string; at: string}[];
  seen: Set<number>;
  // The events and tasks list_items and search_calendar gave this question, by key.
  items: Map<string, AnswerItemOut>;
  checkIns: PreparedCheckIn[];
}

type Outcome = {output: string; error: boolean};
const ok = (value: unknown): Outcome => ({output: JSON.stringify(value), error: false});
const fail = (reason: string): Outcome => ({output: JSON.stringify({error: reason}), error: true});
const text = (value: unknown, limit: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : '');
const sameMessage = (a: string, b: string) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

/** The item a condition's key names, a task's key being its id. */
export function conditionItem(store: Store, key: string): ConditionItem | null {
  if (!/^\d+$/.test(key)) {
    // A recurring event's occurrence ("id@start") is still an event.
    const series = /^(\d+)@/.exec(key);
    const row = series ? store.db.select({kind: t.items.kind, title: t.items.title}).from(t.items).where(eq(t.items.id, Number(series[1]))).get() : undefined;
    return row ? {id: Number(series![1]), kind: row.kind, title: row.title, doneAt: null, recurringItemId: null, dueRecurring: false, dueDate: null} : null;
  }
  const row = store.db.select({id: t.items.id, kind: t.items.kind, title: t.items.title, doneAt: t.items.doneAt, recurringItemId: t.items.recurringItemId, dueRecurring: t.items.dueRecurring, dueDate: t.items.dueDate, cancelled: t.items.cancelled})
    .from(t.items).where(eq(t.items.id, Number(key))).get();
  return row && !row.cancelled ? row : null;
}

/** A named task as the items a check-in rests on list it, when this question's search didn't give it. */
export function conditionSource(store: Store, id: number): AnswerItemOut {
  const row = store.db.select().from(t.items).where(eq(t.items.id, id)).get()!;
  return {
    key: String(row.id), id: row.id, kind: row.kind, calendar_id: row.calendarId, title: row.title, date: row.dueDate,
    start: row.allDay ? null : row.dueAt, all_day: row.allDay, occurrence_start: null,
  };
}

/** Runs set_check_in: the check-in held for the answer, or why not. */
export function runCheckInTool(context: CheckInContext, input: Record<string, unknown> | null): Outcome {
  if (!input) return fail('The arguments weren\'t a JSON object.');
  const instruction = typeof input.owner_instruction === 'string' ? input.owner_instruction.trim() : '';
  // The latest of their messages it quotes: a check-in asked for earlier ("by Friday", then "yes, do that") keeps when they said it.
  const quoted = instruction ? context.asked.findLast(one => sameMessage(one.question, instruction)) : undefined;
  if (!quoted) return fail('owner_instruction must be one of the user\'s own messages in this conversation, copied exactly: the check-in starts from their words.');
  if (context.checkIns.length) return fail('Only one check-in per question.');
  const what = text(input.what, 500);
  if (!what) return fail('what is required: the question you\'ll answer then, in one line.');
  const title = text(input.title, 60) || what.slice(0, 60);
  const note = text(input.note, 500);
  // A time from a phrase about a task or event: the item it counts from must be one this question found, with a date.
  const countsKey = typeof input.counts_from === 'string' && input.counts_from.trim() ? input.counts_from.trim() : null;
  const counted = countsKey === null ? null : countedFrom(countsKey, context.items.get(countsKey), context.store.timeZone);
  if (counted && 'refused' in counted) return fail(counted.refused);
  const due = checkInDue(input.date, input.time, context.store.timeZone, context.now);
  if ('refused' in due) return fail(due.refused);
  const reminder = input.reminder === true;
  if (reminder) {
    context.checkIns.push({title, what, asked: quoted.question, askedAt: quoted.at, note, dueAt: due.due_at, sourceIds: [], itemSources: [], condition: [], reminder});
    return ok({ready: true, reminder: true, what, runs: toolWhen(due.due_at, context.store.timeZone), ...(counted ? {counted_from: counted.said} : {}), saved: 'when you answer; the user can change its words or time, or cancel it'});
  }
  const ids = Array.isArray(input.source_ids) ? input.source_ids.map(Number) : [];
  const sourceIds = [...new Set(ids.filter(id => Number.isSafeInteger(id) && context.seen.has(id)))];
  const keys = Array.isArray(input.item_keys) ? input.item_keys.filter((key): key is string => typeof key === 'string') : [];
  // The item it counts from is one it rests on, so its run sees the date it was counted from.
  const itemSources = [...new Set([...keys, ...(countsKey === null ? [] : [countsKey])])].flatMap(key => context.items.get(key) ?? []);
  const named = nameCondition(input.only_if_not_done, key => conditionItem(context.store, key));
  if ('refused' in named) return fail(named.refused);
  for (const task of named.tasks) {
    if (!itemSources.some(item => item.id === task.item_id)) itemSources.push(context.items.get(String(task.item_id)) ?? conditionSource(context.store, task.item_id));
  }
  context.checkIns.push({title, what, asked: quoted.question, askedAt: quoted.at, note, dueAt: due.due_at, sourceIds, itemSources, condition: named.tasks, reminder});
  return ok({
    ready: true, what, runs: toolWhen(due.due_at, context.store.timeZone), ...(counted ? {counted_from: counted.said} : {}),
    ...(named.tasks.length ? {skipped_if_done: named.tasks.map(task => (task.day ? `${task.title} (due ${task.day})` : task.title))} : {}),
    saved: 'when you answer; the user can change its time or cancel it',
  });
}

/** The check-ins set up for a question go in with its turn, inside the write that keeps the answer. The records the turn keeps. */
export function keepCheckIns(store: Store, conversationId: number, createdAt: string, prepared: PreparedCheckIn[]): StoredCheckIn[] {
  return prepared.map(one => {
    const row = store.db.insert(t.alfredCheckIns).values({
      conversationId, title: one.title, what: one.what, asked: one.asked, askedAt: one.askedAt, note: one.note,
      sourceIds: one.sourceIds, itemSources: one.itemSources, condition: one.condition, dueAt: one.dueAt, createdAt, setFrom: one.reminder ? 'reminder' : null,
    }).returning({id: t.alfredCheckIns.id}).get();
    return {check_in_id: row.id, what: one.what, due_at: one.dueAt};
  });
}

/** A turn's check-ins as their cards show them now. */
export function presentCheckIns(store: Store, turnId: number, records: StoredCheckIn[]): AnswerCheckInOut[] {
  if (!records.length) return [];
  const rows = store.db.select().from(t.alfredCheckIns).where(inArray(t.alfredCheckIns.id, records.map(one => one.check_in_id))).all();
  const now = new Map(checkInsOut(store, rows).map(one => [one.check_in_id, one]));
  return records.map((record, index) => {
    const checkIn = now.get(record.check_in_id) ?? null;
    return {
      turn_id: turnId, index, check_in_id: record.check_in_id, what: record.what, due_at: record.due_at, check_in: checkIn,
      gone: checkIn ? null : record.gone ?? 'deleted',
    };
  });
}

/** GET /api/alfred/turns/:id/check-ins/:index: one of an answer's check-ins, as it stands now. */
export function answerCheckIn(store: Store, turnId: number, index: number): AnswerCheckInOut {
  const turn = store.db.select({checkIns: t.alfredTurns.checkIns}).from(t.alfredTurns).where(eq(t.alfredTurns.id, turnId)).get();
  const record = turn?.checkIns[index];
  if (!turn || !record) throw notFound('No such check-in in that answer.');
  return presentCheckIns(store, turnId, [record]).map(one => ({...one, index}))[0]!;
}
