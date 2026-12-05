// The questions a chat waits on at a pause, so a reload, the phone or the user's other screen shows
// them: from a question's first pause (a tool whose row in Settings › Alfred is Ask) until its turn
// ends, its chat carries the question, its trail so far and the pause waiting (ConversationOut's
// `answering`, the chat's row and its tab). Each pause raised or ended rides on the `alfred` event.
// A question with no pause shows only where it was asked, as before.
//
// A new chat is kept from its first pause, not its first answer (ask.ts): a chat the turn fails in
// before it has an answer is removed, and one a restart left with no answer is removed when
// Setpoint starts, since the answer it paused went with the restart.
//
// Held in memory, as the answer in flight is: a restart drops it with the answer.
import type {AnsweringOut, AskPauseOut, AskStep} from '@setpoint/shared';
import {and, eq, inArray, isNotNull, notInArray} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import {noteLive} from '../store.ts';
import type {Store} from '../store.ts';

const answeringBy = new WeakMap<Store, Map<number, AnsweringOut>>();

function answeringIn(store: Store): Map<number, AnsweringOut> {
  let answering = answeringBy.get(store);
  if (!answering) answeringBy.set(store, (answering = new Map()));
  return answering;
}

const changed = (store: Store, conversationId: number) => noteLive(store, {type: 'alfred', conversations: [conversationId], check_ins: []});

/** The question a chat waits on, from its first pause until its turn ends; else null. */
export const answeringOf = (store: Store, conversationId: number): AnsweringOut | null => answeringIn(store).get(conversationId) ?? null;

/** A pause raised in a chat: its question shows there, the pause waiting. */
export function pauseShown(store: Store, conversationId: number, question: {askId: string; question: string; trail: AskStep[]}, pause: AskPauseOut) {
  answeringIn(store).set(conversationId, {ask_id: question.askId, question: question.question, trail: [...question.trail], pause});
  changed(store, conversationId);
}

/** The pause ended, however it ended: the question shows on, with no pause waiting. */
export function pauseEnded(store: Store, conversationId: number, askId: string) {
  const one = answeringIn(store).get(conversationId);
  if (one?.ask_id !== askId) return;
  answeringIn(store).set(conversationId, {...one, pause: null});
  changed(store, conversationId);
}

/** A step he took after a pause: the question's trail as other screens read it. */
export function trailTaken(store: Store, conversationId: number, askId: string, trail: AskStep[]) {
  const one = answeringIn(store).get(conversationId);
  if (one?.ask_id === askId) answeringIn(store).set(conversationId, {...one, trail: [...trail]});
}

/** The turn ended (kept, stopped or failed): the chat no longer waits on it. */
export function answeringEnded(store: Store, conversationId: number, askId: string) {
  if (answeringIn(store).get(conversationId)?.ask_id !== askId) return;
  answeringIn(store).delete(conversationId);
  changed(store, conversationId);
}

/** On start: the chats kept at a pause whose answer a restart lost, with nothing said in them, are removed. */
export function dropUnanswered(store: Store) {
  const paused = store.db.selectDistinct({id: t.alfredPauses.conversationId}).from(t.alfredPauses).where(isNotNull(t.alfredPauses.conversationId)).all().map(row => row.id!);
  if (!paused.length) return;
  const said = store.db.selectDistinct({id: t.alfredTurns.conversationId}).from(t.alfredTurns).where(inArray(t.alfredTurns.conversationId, paused)).all().map(row => row.id);
  store.db.delete(t.alfredConversations).where(and(inArray(t.alfredConversations.id, paused), said.length ? notInArray(t.alfredConversations.id, said) : undefined)).run();
}

/** A chat kept at its first pause that the turn failed in before it had an answer: removed. */
export function dropIfUnanswered(store: Store, conversationId: number) {
  const said = store.db.select({id: t.alfredTurns.id}).from(t.alfredTurns).where(eq(t.alfredTurns.conversationId, conversationId)).get();
  if (said) return;
  store.db.delete(t.alfredConversations).where(eq(t.alfredConversations.id, conversationId)).run();
  changed(store, conversationId);
}
