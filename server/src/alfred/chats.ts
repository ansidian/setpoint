// Alfred's page: his chats, kept until the user deletes them, and his check-ins. A chat untouched
// for Settings › Alfred's time archives itself (archiveIdle, on the engine's tick: checkIns.ts);
// an archived chat is read-only until unarchived, which touches it again so it isn't archived again
// at once. A run chat still waiting to be read, or to run again, never archives itself. Delete removes a chat for good
// (the page's Undo holds it back first); the check-ins set up in it stay, as they need only their
// context, and one whose run chat goes is closed.
//
// The chats open as tabs in Alfred's window are kept here too, so every device shows the same tabs.
// A new chat asked from the window opens as one with its first answer (ask.ts); archiving or deleting
// a chat closes its tab, and closing a tab keeps the chat. Each change rides on the `alfred` event.
//
// A chat waiting on a question at a pause (answering.ts) carries it, its row is marked, and its tab
// says so, so every device shows it. A new chat kept at its first pause has said nothing yet: it's
// named by the question until its answer names it.
//
// Search finds chats by every word, in their name or anything asked or answered, Archived
// included, newest first, each with the run of text it matched.
import type {AnswerItemOut, ChatLinkOut, CheckInConditionTaskOut, ChatRowOut, ChatsOut, CheckInOut, CheckInPatchInput, CheckInRanOut, CheckInsOut, ConversationOut, TabsOut} from '@setpoint/shared';
import {and, asc, desc, eq, inArray, isNotNull, isNull, lt, notInArray, sql} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import {archiveCutoff, chatMatch, chatName, groupCheckIns, searchWords} from '../domain/alfredChats.ts';
import {conditionMet, conditionTaskDone} from '../domain/checkInCondition.ts';
import {markDoneTask} from '../domain/checkInMarkDone.ts';
import type {MarkDoneItem, MarkDoneTask} from '../domain/checkInMarkDone.ts';
import {completeItem} from '../commands/items.ts';
import type {CommandRow} from '../commands/index.ts';
import {notFound, SetpointError} from '../errors.ts';
import {getSettings} from '../settings.ts';
import {isoNow, noteLive, transaction} from '../store.ts';
import type {Store} from '../store.ts';
import {answerSources, ended, present} from './ask.ts';
import type {AlfredRegistration} from './registered.ts';
import {answeringOf} from './answering.ts';

type CheckInRow = typeof t.alfredCheckIns.$inferSelect;

/** Each chat's first question, for the name of one Alfred hasn't named. */
function firstQuestions(store: Store, ids: number[]): Map<number, string> {
  if (!ids.length) return new Map();
  const rows = store.db.select({conversationId: t.alfredTurns.conversationId, question: t.alfredTurns.question}).from(t.alfredTurns)
    .where(inArray(t.alfredTurns.id, store.db.select({id: sql<number>`min(${t.alfredTurns.id})`}).from(t.alfredTurns)
      .where(inArray(t.alfredTurns.conversationId, ids)).groupBy(t.alfredTurns.conversationId))).all();
  return new Map(rows.map(row => [row.conversationId, row.question]));
}

/** Chats as a check-in links them, by id. */
function links(store: Store, ids: (number | null)[]): Map<number, ChatLinkOut> {
  const wanted = [...new Set(ids.filter((id): id is number => id !== null))];
  if (!wanted.length) return new Map();
  const rows = store.db.select({id: t.alfredConversations.id, name: t.alfredConversations.name, archivedAt: t.alfredConversations.archivedAt})
    .from(t.alfredConversations).where(inArray(t.alfredConversations.id, wanted)).all();
  const asked = firstQuestions(store, rows.filter(row => !row.name).map(row => row.id));
  return new Map(rows.map(row => [row.id, {conversation_id: row.id, name: chatName(row.name, asked.get(row.id) ?? null), archived: row.archivedAt !== null}]));
}

/**
 * Each check-in's latest run's answer, by check-in id: its last run's turn, or, where its runs
 * weren't kept (the dev sample's), its run chat's first turn.
 */
function runAnswers(store: Store, rows: CheckInRow[]): Map<number, string> {
  const ran = rows.filter(row => row.runConversationId !== null);
  if (!ran.length) return new Map();
  const turns = new Map(store.db.select({id: t.alfredTurns.id, answer: t.alfredTurns.answer}).from(t.alfredTurns)
    .where(inArray(t.alfredTurns.id, ran.flatMap(row => row.runs.map(one => one.turn_id)))).all().map(turn => [turn.id, turn.answer]));
  const unkept = ran.filter(row => !row.runs.length).map(row => row.runConversationId!);
  const firsts = new Map(unkept.length
    ? store.db.select({conversationId: t.alfredTurns.conversationId, answer: t.alfredTurns.answer}).from(t.alfredTurns)
      .where(inArray(t.alfredTurns.id, store.db.select({id: sql<number>`min(${t.alfredTurns.id})`}).from(t.alfredTurns)
        .where(inArray(t.alfredTurns.conversationId, unkept)).groupBy(t.alfredTurns.conversationId))).all().map(turn => [turn.conversationId, turn.answer])
    : []);
  return new Map(ran.flatMap(row => {
    const answer = row.runs.length ? turns.get(row.runs.at(-1)!.turn_id) : firsts.get(row.runConversationId!);
    return answer ? [[row.id, answer] as const] : [];
  }));
}

/**
 * The tasks each check-in's condition names, as they stand now, and whether they hold it: one
 * upcoming with every named task done is on hold (domain/checkInCondition.ts).
 */
export function conditionStates(store: Store, rows: Pick<CheckInRow, 'id' | 'condition' | 'createdAt'>[]): Map<number, {tasks: CheckInConditionTaskOut[]; met: boolean}> {
  const ids = [...new Set(rows.flatMap(row => row.condition.map(task => task.item_id)))];
  const tasks = new Map(ids.length
    ? store.db.select({id: t.items.id, doneAt: t.items.doneAt}).from(t.items).where(inArray(t.items.id, ids)).all().map(row => [row.id, row])
    : []);
  const occurrences = new Map<number, string[]>();
  if (ids.length) {
    for (const row of store.db.select({taskId: t.items.recurringItemId, doneAt: t.items.doneAt}).from(t.items)
      .where(and(inArray(t.items.recurringItemId, ids), eq(t.items.kind, 'task'), isNotNull(t.items.doneAt))).all()) {
      occurrences.set(row.taskId!, [...occurrences.get(row.taskId!) ?? [], row.doneAt!]);
    }
  }
  return new Map(rows.map(row => {
    const states = row.condition.map(named => ({task: tasks.get(named.item_id) ?? null, occurrencesDoneAt: occurrences.get(named.item_id) ?? []}));
    return [row.id, {
      tasks: row.condition.map((named, index) => ({...named, done: conditionTaskDone(states[index]!, row.createdAt)})),
      met: conditionMet(states, row.createdAt),
    }];
  }));
}

/**
 * The one open task each check-in waiting to be read rests on, for Mark done (domain/checkInMarkDone.ts),
 * read as the items stand now. A run that couldn't check has none.
 */
function markDoneTasks(store: Store, rows: Pick<CheckInRow, 'id' | 'status' | 'error' | 'sourceIds' | 'itemSources' | 'createdAt'>[]): Map<number, MarkDoneTask> {
  const waiting = rows.filter(row => row.status === 'ready' && row.error === null && !row.sourceIds.length && row.itemSources.length);
  const given = [...new Set(waiting.flatMap(row => row.itemSources.map(item => item.id)))];
  if (!given.length) return new Map();
  const columns = {id: t.items.id, kind: t.items.kind, title: t.items.title, cancelled: t.items.cancelled, doneAt: t.items.doneAt, recurringItemId: t.items.recurringItemId, dueRecurring: t.items.dueRecurring, dueDate: t.items.dueDate};
  const items = new Map<number, MarkDoneItem>(store.db.select(columns).from(t.items).where(inArray(t.items.id, given)).all().map(row => [row.id, row]));
  // The tasks a done occurrence given belongs to, and each task's done occurrences.
  const series = [...new Set([...items.values()].flatMap(item => (item.recurringItemId === null ? [item.id] : [item.recurringItemId])))];
  for (const row of store.db.select(columns).from(t.items).where(inArray(t.items.id, series)).all()) items.set(row.id, row);
  const occurrences = new Map<number, string[]>();
  for (const row of store.db.select({taskId: t.items.recurringItemId, doneAt: t.items.doneAt}).from(t.items)
    .where(and(inArray(t.items.recurringItemId, series), eq(t.items.kind, 'task'), isNotNull(t.items.doneAt))).all()) {
    occurrences.set(row.taskId!, [...occurrences.get(row.taskId!) ?? [], row.doneAt!]);
  }
  return new Map(waiting.flatMap(row => {
    const task = markDoneTask({sourceCount: row.sourceIds.length, itemIds: row.itemSources.map(item => item.id), createdAt: row.createdAt}, id => items.get(id) ?? null, id => occurrences.get(id) ?? []);
    return task ? [[row.id, task] as const] : [];
  }));
}

export function checkInsOut(store: Store, rows: CheckInRow[]): CheckInOut[] {
  const chats = links(store, rows.flatMap(row => [row.conversationId, row.runConversationId]));
  const answers = runAnswers(store, rows);
  const conditions = conditionStates(store, rows);
  const tasks = markDoneTasks(store, rows);
  return rows.map(row => ({
    check_in_id: row.id, title: row.title, what: row.what, asked: row.asked, asked_at: row.askedAt, note: row.note, due_at: row.dueAt,
    status: row.status, closed_as: row.closedAs, ran_at: row.ranAt, closed_at: row.closedAt, finding: row.finding, error: row.error,
    result: row.runConversationId === null ? null : answers.get(row.id) ?? row.finding, runs: row.runs,
    chat: row.conversationId === null ? null : chats.get(row.conversationId) ?? null,
    run: row.runConversationId === null ? null : chats.get(row.runConversationId) ?? null,
    sources: answerSources(store, row.sourceIds), items: row.itemSources as AnswerItemOut[],
    condition: conditions.get(row.id)!.tasks, held: row.status === 'upcoming' && conditions.get(row.id)!.met,
    mark_done: tasks.get(row.id) ?? null, set_from: row.setFrom,
  }));
}

/** GET /api/alfred/conversations/:id: the chat so far, its name and archive, and its check-ins' links. */
export function conversation(store: Store, conversationId: number, registered: AlfredRegistration[] = []): ConversationOut {
  const row = store.db.select().from(t.alfredConversations).where(eq(t.alfredConversations.id, conversationId)).get();
  if (!row) throw notFound('No such conversation.');
  const turns = store.db.select().from(t.alfredTurns).where(eq(t.alfredTurns.conversationId, row.id)).orderBy(asc(t.alfredTurns.id)).all();
  const runOf = store.db.select().from(t.alfredCheckIns).where(eq(t.alfredCheckIns.runConversationId, row.id)).get();
  const ranHere = store.db.select().from(t.alfredCheckIns)
    .where(and(eq(t.alfredCheckIns.conversationId, row.id), isNotNull(t.alfredCheckIns.runConversationId), isNotNull(t.alfredCheckIns.ranAt)))
    .orderBy(asc(t.alfredCheckIns.ranAt)).all();
  const runChats = links(store, ranHere.map(one => one.runConversationId));
  const ran: CheckInRanOut[] = ranHere.flatMap(one => {
    const run = runChats.get(one.runConversationId!);
    if (!run) return [];
    const after = turns.filter(turn => turn.at <= one.ranAt!).at(-1);
    return [{check_in_id: one.id, ran_at: one.ranAt!, after_turn_id: after?.id ?? null, run}];
  });
  const answering = answeringOf(store, row.id);
  return {
    conversation_id: row.id, name: chatName(row.name, turns[0]?.question ?? answering?.question ?? null), message_id: row.messageId,
    created_at: row.createdAt, touched_at: row.touchedAt, archived_at: row.archivedAt, ended: ended(row),
    turns: turns.map(turn => present(store, row.id, turn, registered)),
    check_in: runOf ? checkInsOut(store, [runOf])[0]! : null,
    ran,
    answering,
  };
}

/** GET /api/alfred/chats: Chats (or Archived) newest first, or a search's matches across both. */
export function listChats(store: Store, {archived = false, q = ''}: {archived?: boolean; q?: string} = {}): ChatsOut {
  const words = searchWords(q);
  const searching = words.length > 0;
  const rows = store.db.select({id: t.alfredConversations.id, name: t.alfredConversations.name, touchedAt: t.alfredConversations.touchedAt, archivedAt: t.alfredConversations.archivedAt})
    .from(t.alfredConversations)
    .where(searching ? undefined : archived ? isNotNull(t.alfredConversations.archivedAt) : isNull(t.alfredConversations.archivedAt))
    .orderBy(desc(t.alfredConversations.touchedAt), desc(t.alfredConversations.id)).all();
  const ids = rows.map(row => row.id);
  const turns = ids.length
    ? store.db.select({conversationId: t.alfredTurns.conversationId, question: t.alfredTurns.question, answer: t.alfredTurns.answer}).from(t.alfredTurns)
      .where(inArray(t.alfredTurns.conversationId, ids)).orderBy(asc(t.alfredTurns.id)).all()
    : [];
  const byChat = new Map<number, typeof turns>();
  for (const turn of turns) byChat.set(turn.conversationId, [...(byChat.get(turn.conversationId) ?? []), turn]);
  const pending = ids.length
    ? store.db.select({id: t.alfredCheckIns.id, conversationId: t.alfredCheckIns.conversationId, runConversationId: t.alfredCheckIns.runConversationId, status: t.alfredCheckIns.status, dueAt: t.alfredCheckIns.dueAt, condition: t.alfredCheckIns.condition, createdAt: t.alfredCheckIns.createdAt})
      .from(t.alfredCheckIns).where(inArray(t.alfredCheckIns.status, ['upcoming', 'ready'])).all()
    : [];
  // One on hold (its tasks done) isn't coming up.
  const held = conditionStates(store, pending.filter(one => one.status === 'upcoming'));
  const checkIns = pending.filter(one => !held.get(one.id)?.met);
  const chats: ChatRowOut[] = rows.flatMap(row => {
    const said = byChat.get(row.id) ?? [];
    const answering = answeringOf(store, row.id);
    const name = chatName(row.name, said[0]?.question ?? answering?.question ?? null);
    // What was said shows first; the name only when nothing said has the words.
    const match = searching ? chatMatch([...said.flatMap(turn => [turn.answer ?? '', turn.question]), name], words) : null;
    if (searching && !match) return [];
    // A check-in coming up that was set up here, or that runs here again.
    const waiting = checkIns.filter(one => one.status === 'upcoming' && (one.conversationId === row.id || one.runConversationId === row.id)).map(one => one.dueAt).sort()[0] ?? null;
    return [{
      conversation_id: row.id, name, touched_at: row.touchedAt, last_answer: said.at(-1)?.answer ?? null, archived_at: row.archivedAt,
      ready: checkIns.some(one => one.status === 'ready' && one.runConversationId === row.id), waiting, match, tab: false,
      answering: answering !== null, paused: answering?.pause?.line ?? null,
    }];
  });
  const count = store.db.select({count: sql<number>`count(*)`}).from(t.alfredConversations).where(isNotNull(t.alfredConversations.archivedAt)).get()?.count ?? 0;
  const tabs = new Set(store.db.select({id: t.alfredTabs.conversationId}).from(t.alfredTabs).all().map(row => row.id));
  for (const chat of chats) chat.tab = tabs.has(chat.conversation_id);
  return {chats, archived: count};
}

function chatRow(store: Store, conversationId: number) {
  const row = store.db.select({id: t.alfredConversations.id, archivedAt: t.alfredConversations.archivedAt}).from(t.alfredConversations).where(eq(t.alfredConversations.id, conversationId)).get();
  if (!row) throw notFound('No such conversation.');
  return row;
}

const chatChanged = (store: Store, conversationId: number, checkIns: number[] = []) => noteLive(store, {type: 'alfred', conversations: [conversationId], check_ins: checkIns});

/** PATCH /api/alfred/conversations/:id: the user's own name for it. */
export function renameChat(store: Store, conversationId: number, name: string) {
  transaction(store, () => {
    chatRow(store, conversationId);
    store.db.update(t.alfredConversations).set({name}).where(eq(t.alfredConversations.id, conversationId)).run();
    chatChanged(store, conversationId);
  });
}

/** POST …/archive and …/unarchive. Archived, its tab closes. Unarchived, it's touched now, so it stays in Chats its full time. */
export function archiveChat(store: Store, conversationId: number, archived: boolean) {
  transaction(store, () => {
    const row = chatRow(store, conversationId);
    if ((row.archivedAt !== null) === archived) return;
    const now = isoNow(store);
    store.db.update(t.alfredConversations).set(archived ? {archivedAt: now} : {archivedAt: null, touchedAt: now}).where(eq(t.alfredConversations.id, conversationId)).run();
    if (archived) store.db.delete(t.alfredTabs).where(eq(t.alfredTabs.conversationId, conversationId)).run();
    chatChanged(store, conversationId);
  });
}

/** DELETE /api/alfred/conversations/:id: gone for good, its turns and its tab with it. A check-in it ran for closes. */
export function deleteChat(store: Store, conversationId: number) {
  transaction(store, () => {
    chatRow(store, conversationId);
    const ran = store.db.select({id: t.alfredCheckIns.id}).from(t.alfredCheckIns)
      .where(and(eq(t.alfredCheckIns.runConversationId, conversationId), eq(t.alfredCheckIns.status, 'ready'))).all().map(row => row.id);
    if (ran.length) store.db.update(t.alfredCheckIns).set({status: 'closed', closedAs: 'done', closedAt: isoNow(store)}).where(inArray(t.alfredCheckIns.id, ran)).run();
    store.db.delete(t.alfredConversations).where(eq(t.alfredConversations.id, conversationId)).run();
    chatChanged(store, conversationId, ran);
  });
}

/**
 * Archives every chat untouched past Settings › Alfred's time, except a run chat whose result waits
 * to be read, and closes their tabs. The ids archived.
 */
export function archiveIdle(store: Store): number[] {
  const cutoff = archiveCutoff(getSettings(store).alfred.archive_after_days, isoNow(store));
  if (!cutoff) return [];
  return transaction(store, () => {
    // Waiting to be read, or to run there again.
    const unread = store.db.select({id: t.alfredCheckIns.runConversationId}).from(t.alfredCheckIns)
      .where(and(inArray(t.alfredCheckIns.status, ['ready', 'upcoming']), isNotNull(t.alfredCheckIns.runConversationId))).all().map(row => row.id!);
    const idle = store.db.select({id: t.alfredConversations.id}).from(t.alfredConversations)
      .where(and(isNull(t.alfredConversations.archivedAt), lt(t.alfredConversations.touchedAt, cutoff), ...(unread.length ? [notInArray(t.alfredConversations.id, unread)] : []))).all().map(row => row.id);
    if (!idle.length) return [];
    store.db.update(t.alfredConversations).set({archivedAt: isoNow(store)}).where(inArray(t.alfredConversations.id, idle)).run();
    store.db.delete(t.alfredTabs).where(inArray(t.alfredTabs.conversationId, idle)).run();
    noteLive(store, {type: 'alfred', conversations: idle, check_ins: []});
    return idle;
  });
}

// ---- Tabs ----

/** GET /api/alfred/tabs: the chats open as tabs, in the order they were opened. */
export function listTabs(store: Store): TabsOut {
  const rows = store.db.select({id: t.alfredConversations.id, name: t.alfredConversations.name, messageId: t.alfredConversations.messageId})
    .from(t.alfredTabs).innerJoin(t.alfredConversations, eq(t.alfredConversations.id, t.alfredTabs.conversationId))
    .orderBy(asc(t.alfredTabs.id)).all();
  const ids = rows.map(row => row.id);
  const counts = new Map(ids.length
    ? store.db.select({id: t.alfredTurns.conversationId, count: sql<number>`count(*)`}).from(t.alfredTurns)
      .where(inArray(t.alfredTurns.conversationId, ids)).groupBy(t.alfredTurns.conversationId).all().map(row => [row.id, row.count])
    : []);
  const asked = firstQuestions(store, rows.filter(row => !row.name).map(row => row.id));
  return {
    tabs: rows.map(row => {
      const answering = answeringOf(store, row.id);
      return {
        conversation_id: row.id, name: chatName(row.name, asked.get(row.id) ?? answering?.question ?? null), message_id: row.messageId, turns: counts.get(row.id) ?? 0,
        asking: answering?.ask_id ?? null, pause_id: answering?.pause?.pause_id ?? null,
      };
    }),
  };
}

/** POST /api/alfred/tabs: a chat opened as a tab. An archived chat can't be: it's read-only until unarchived. */
export function openTab(store: Store, conversationId: number) {
  transaction(store, () => {
    const row = chatRow(store, conversationId);
    if (row.archivedAt) throw new SetpointError('conversation_archived', 'This chat is archived; unarchive it to open it as a tab.', 409);
    store.db.insert(t.alfredTabs).values({conversationId, openedAt: isoNow(store)}).onConflictDoNothing().run();
    chatChanged(store, conversationId);
  });
}

/** DELETE /api/alfred/tabs/:conversation_id: its tab closed, on every device. The chat stays in Chats. */
export function closeTab(store: Store, conversationId: number) {
  transaction(store, () => {
    const closed = store.db.delete(t.alfredTabs).where(eq(t.alfredTabs.conversationId, conversationId)).run();
    if (closed.changes) chatChanged(store, conversationId);
  });
}

// ---- Check-ins ----

/** GET /api/alfred/check-ins: Ready to read, Upcoming and Earlier. */
export function listCheckIns(store: Store): CheckInsOut {
  const groups = groupCheckIns(store.db.select().from(t.alfredCheckIns).all());
  return {ready: checkInsOut(store, groups.ready), upcoming: checkInsOut(store, groups.upcoming), earlier: checkInsOut(store, groups.earlier)};
}

function checkInRow(store: Store, id: number): CheckInRow {
  const row = store.db.select().from(t.alfredCheckIns).where(eq(t.alfredCheckIns.id, id)).get();
  if (!row) throw notFound('No such check-in.');
  return row;
}

const checkInChanged = (store: Store, row: Pick<CheckInRow, 'id' | 'conversationId' | 'runConversationId'>) =>
  noteLive(store, {type: 'alfred', conversations: [row.conversationId, row.runConversationId].filter((id): id is number => id !== null), check_ins: [row.id]});

/** PATCH /api/alfred/check-ins/:id: what Alfred will check and when, while it hasn't run. */
export function changeCheckIn(store: Store, id: number, patch: CheckInPatchInput): CheckInOut {
  return transaction(store, () => {
    const row = checkInRow(store, id);
    if (row.status !== 'upcoming') throw new SetpointError('check_in_ran', 'This check-in has already run.', 409);
    store.db.update(t.alfredCheckIns).set({...(patch.what ? {what: patch.what} : {}), ...(patch.due_at ? {dueAt: patch.due_at} : {})}).where(eq(t.alfredCheckIns.id, id)).run();
    checkInChanged(store, row);
    return checkInsOut(store, [checkInRow(store, id)])[0]!;
  });
}

/**
 * POST /api/alfred/check-ins/:id/again: one that ran (waiting to be read, or closed) goes back to
 * Upcoming at `dueAt`, the same check-in, to run again in its chat. Its last finding stays until then.
 */
export function askAgain(store: Store, id: number, dueAt: string): CheckInOut {
  return transaction(store, () => {
    const row = checkInRow(store, id);
    if (row.status === 'upcoming') throw new SetpointError('check_in_waiting', 'This check-in hasn’t run yet.', 409);
    store.db.update(t.alfredCheckIns).set({status: 'upcoming', dueAt, closedAs: null, closedAt: null, error: null}).where(eq(t.alfredCheckIns.id, id)).run();
    checkInChanged(store, row);
    return checkInsOut(store, [checkInRow(store, id)])[0]!;
  });
}

/** Closes a check-in whose result was waiting: Done, or its chat opened and read. One already closed stays as it closed. */
export function closeCheckIn(store: Store, id: number, as: 'done' | 'read') {
  transaction(store, () => {
    const row = checkInRow(store, id);
    if (row.status === 'closed') return;
    if (row.status === 'upcoming') throw new SetpointError('check_in_waiting', 'This check-in hasn’t run yet.', 409);
    store.db.update(t.alfredCheckIns).set({status: 'closed', closedAs: as, closedAt: isoNow(store)}).where(eq(t.alfredCheckIns.id, id)).run();
    checkInChanged(store, row);
  });
}

/**
 * POST /api/alfred/check-ins/:id/mark-done: the one open task a check-in waiting to be read rests on
 * is completed (a repeating one's occurrence due now), and the check-in closes as Done, together.
 * The completion is a command to Todoist like a tick in Calendar.
 */
export function markCheckInDone(store: Store, id: number): CommandRow {
  return transaction(store, () => {
    const row = checkInRow(store, id);
    if (row.status !== 'ready') throw new SetpointError('check_in_not_ready', 'This check-in has nothing waiting to be read.', 409);
    const task = markDoneTasks(store, [row]).get(id);
    if (!task) throw new SetpointError('check_in_no_task', 'This check-in doesn’t rest on one open task.', 409);
    const command = completeItem(store, task.item_id, true, task.occurrence_date);
    store.db.update(t.alfredCheckIns).set({status: 'closed', closedAs: 'done', closedAt: isoNow(store)}).where(eq(t.alfredCheckIns.id, id)).run();
    checkInChanged(store, row);
    return command;
  });
}

/**
 * POST /api/alfred/check-ins/:id/mark-done/undo: Mark done's Undo. The item its completion left (the
 * task, or a repeating task's done occurrence) reopens, and the check-in's finding waits to be read
 * again, as it was. Refused while that completion is still on its way to Todoist (`command_pending`,
 * which the app sends again once it settles), so neither half happens alone.
 */
export function undoMarkDone(store: Store, id: number, itemId: number): CommandRow {
  return transaction(store, () => {
    const row = checkInRow(store, id);
    if (row.status !== 'closed' || row.closedAs !== 'done' || row.ranAt === null) throw new SetpointError('check_in_not_done', 'This check-in wasn’t closed with Done.', 409);
    const item = store.db.select({id: t.items.id, recurringItemId: t.items.recurringItemId}).from(t.items).where(eq(t.items.id, itemId)).get();
    const restsOn = new Set(row.itemSources.map(one => one.id));
    if (!item || !(restsOn.has(item.id) || (item.recurringItemId !== null && restsOn.has(item.recurringItemId)))) {
      throw new SetpointError('check_in_other_task', 'This check-in doesn’t rest on that task.', 409);
    }
    const command = completeItem(store, itemId, false);
    store.db.update(t.alfredCheckIns).set({status: 'ready', closedAs: null, closedAt: null}).where(eq(t.alfredCheckIns.id, id)).run();
    checkInChanged(store, row);
    return command;
  });
}

/** POST /api/alfred/conversations/:id/read: a run chat opened, so its waiting result is read. */
export function readChat(store: Store, conversationId: number) {
  chatRow(store, conversationId);
  const ready = store.db.select({id: t.alfredCheckIns.id}).from(t.alfredCheckIns)
    .where(and(eq(t.alfredCheckIns.runConversationId, conversationId), eq(t.alfredCheckIns.status, 'ready'))).all();
  for (const row of ready) closeCheckIn(store, row.id, 'read');
}

/**
 * DELETE /api/alfred/check-ins/:id: gone, whatever it was. Its run chat stays a chat. The answer that
 * set it up keeps saying it was cancelled (before it ran) or deleted (after).
 */
export function deleteCheckIn(store: Store, id: number) {
  transaction(store, () => {
    const row = checkInRow(store, id);
    store.db.delete(t.alfredCheckIns).where(eq(t.alfredCheckIns.id, id)).run();
    if (row.conversationId !== null) {
      const turns = store.db.select({id: t.alfredTurns.id, checkIns: t.alfredTurns.checkIns}).from(t.alfredTurns)
        .where(and(eq(t.alfredTurns.conversationId, row.conversationId), sql`exists (select 1 from json_each(${t.alfredTurns.checkIns}) where json_extract(value, '$.check_in_id') = ${id})`)).all();
      const gone = row.status === 'upcoming' ? 'cancelled' : 'deleted';
      for (const turn of turns) {
        store.db.update(t.alfredTurns).set({checkIns: turn.checkIns.map(one => (one.check_in_id === id ? {...one, gone} : one))}).where(eq(t.alfredTurns.id, turn.id)).run();
      }
    }
    checkInChanged(store, row);
  });
}
