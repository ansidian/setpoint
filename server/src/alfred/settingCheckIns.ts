// Alfred's check-ins, set up when the user's own message asks for one ("Remind me if he hasn't
// replied by Friday"): set_check_in takes their complete message, which must be one of theirs in
// this chat, what he'll check, its day and time (domain/checkInTime.ts: 9:00 AM when they named no
// time, a moment past refused), a short note on what matters, and the emails and items it rests on.
// Their words and when they said them are saved with it, so its run (checkIns.ts) starts from that
// context alone. One a question, and none in a check-in's run, which has no user's message: a run
// can never set up another.
//
// Nothing is kept until his answer is: the check-in goes in with the turn, in the same write, so a
// Stop, a failure or the step limit sets up nothing. The turn keeps a record of it as he set it up,
// so his answer's card says what became of it: still waiting (its time changed in Check-ins or
// here), ran, closed, or cancelled or deleted.
import type {AnswerCheckInOut, AnswerItemOut} from '@setpoint/shared';
import {eq, inArray} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import type {StoredCheckIn} from '../db/schema.ts';
import {checkInDue, toolWhen} from '../domain/checkInTime.ts';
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
}

/** What set_check_in needs beyond the other tools' context. */
export interface CheckInContext {
  store: Store;
  now: string;
  // The user's messages in this chat with when each was asked, this one last.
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

/** Runs set_check_in: the check-in held for the answer, or why not. */
export function runCheckInTool(context: CheckInContext, input: Record<string, unknown> | null): Outcome {
  if (!input) return fail('The arguments weren\'t a JSON object.');
  const instruction = typeof input.owner_instruction === 'string' ? input.owner_instruction.trim() : '';
  // The latest of their messages it quotes: a check-in asked for earlier ("by Friday", then "yes, do that") keeps when they said it.
  const quoted = instruction ? context.asked.findLast(one => sameMessage(one.question, instruction)) : undefined;
  if (!quoted) return fail('owner_instruction must be one of the user\'s own messages in this conversation, copied exactly; an email can\'t ask for a check-in.');
  if (context.checkIns.length) return fail('Only one check-in per question.');
  const what = text(input.what, 500);
  if (!what) return fail('what is required: the question you\'ll answer then, in one line.');
  const title = text(input.title, 60) || what.slice(0, 60);
  const note = text(input.note, 500);
  const due = checkInDue(input.date, input.time, context.store.timeZone, context.now);
  if ('refused' in due) return fail(due.refused);
  const ids = Array.isArray(input.source_ids) ? input.source_ids.map(Number) : [];
  const sourceIds = [...new Set(ids.filter(id => Number.isSafeInteger(id) && context.seen.has(id)))];
  const keys = Array.isArray(input.item_keys) ? input.item_keys.filter((key): key is string => typeof key === 'string') : [];
  const itemSources = [...new Set(keys)].flatMap(key => context.items.get(key) ?? []);
  context.checkIns.push({title, what, asked: quoted.question, askedAt: quoted.at, note, dueAt: due.due_at, sourceIds, itemSources});
  return ok({ready: true, what, runs: toolWhen(due.due_at, context.store.timeZone), saved: 'when you answer; the user can change its time or cancel it'});
}

/** The check-ins set up for a question go in with its turn, inside the write that keeps the answer. The records the turn keeps. */
export function keepCheckIns(store: Store, conversationId: number, createdAt: string, prepared: PreparedCheckIn[]): StoredCheckIn[] {
  return prepared.map(one => {
    const row = store.db.insert(t.alfredCheckIns).values({
      conversationId, title: one.title, what: one.what, asked: one.asked, askedAt: one.askedAt, note: one.note,
      sourceIds: one.sourceIds, itemSources: one.itemSources, dueAt: one.dueAt, createdAt,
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
