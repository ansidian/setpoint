// A new task's proposal set as a reminder instead of created (POST
// /api/alfred/turns/:id/proposals/:index/reminder): the user's own choice on Alfred's proposal, so
// nothing asks Alfred. Only a new task from the user's words with a day and no repeat offers it (a
// change, an event, a task from an email, one with no day or a repeat don't), and only while it
// hasn't been acted on or replaced. The reminder's words are the title as it stands (edited in the
// card), at its time, or 9:00 AM on its day with no time; a moment already past is refused.
//
// It's a check-in that rests on nothing, marked as a reminder (settingCheckIns.ts), set in the chat
// the proposal is in, on the user's question that turn. The turn keeps it among its check-ins, and
// the proposal is acted on with `reminder` naming it, so the answer shows it in the proposal's place
// and Alfred's next question is told a reminder was set and no task was made (ask.ts).
import type {AnswerCheckInOut, ProposalOut, ProposalReminderInput} from '@setpoint/shared';
import {eq} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import {DEFAULT_CHECK_IN_TIME} from '../domain/checkInTime.ts';
import {zonedInstant} from '../domain/time.ts';
import {conflict, notFound} from '../errors.ts';
import {isoNow, noteLive, transaction} from '../store.ts';
import type {Store} from '../store.ts';
import {presentCheckIns} from './settingCheckIns.ts';

/** Whether a proposal offers being set as a reminder: a new task from the user's words, with a day and no repeat, still standing. */
export function offersReminder(proposal: ProposalOut): boolean {
  return proposal.kind === 'task' && proposal.message_id === null && !proposal.change && proposal.item.due_date !== null
    && !proposal.item.repeat && !proposal.acted && !proposal.replaced;
}

export function setProposalReminder(store: Store, turnId: number, index: number, input: ProposalReminderInput): AnswerCheckInOut {
  return transaction(store, () => {
    const turn = store.db.select().from(t.alfredTurns).where(eq(t.alfredTurns.id, turnId)).get();
    const proposal = turn?.proposals[index];
    if (!turn || !proposal) throw notFound('No such proposal.');
    if (!offersReminder(proposal)) throw conflict('reminder_not_offered', 'Only a new task with a day can be set as a reminder.');
    const now = isoNow(store);
    const dueAt = input.due_at ?? zonedInstant(input.due_date, DEFAULT_CHECK_IN_TIME, store.timeZone);
    if (Date.parse(dueAt) <= Date.parse(now)) throw conflict('reminder_passed', 'That time has already passed.');
    const what = input.title;
    const id = store.db.insert(t.alfredCheckIns).values({
      conversationId: turn.conversationId, title: what.slice(0, 60), what, asked: turn.question, askedAt: turn.at, note: '',
      sourceIds: [], itemSources: [], condition: [], dueAt, createdAt: now, setFrom: 'reminder',
    }).returning({id: t.alfredCheckIns.id}).get().id;
    const checkIns = [...turn.checkIns, {check_in_id: id, what, due_at: dueAt}];
    const at = checkIns.length - 1;
    const proposals = turn.proposals.map((one, place) => (place === index ? {...one, acted: true, reminder: at} : one));
    store.db.update(t.alfredTurns).set({checkIns, proposals}).where(eq(t.alfredTurns.id, turnId)).run();
    noteLive(store, {type: 'alfred', conversations: [turn.conversationId], check_ins: [id]});
    return presentCheckIns(store, turnId, checkIns).at(-1)!;
  });
}
