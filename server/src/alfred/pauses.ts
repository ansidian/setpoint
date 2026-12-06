// A pause in Alfred's answer: he called a tool whose row in Settings › Alfred is Ask, so the turn
// waits for the user's Allow or Deny (POST /api/alfred/asks/:id/pause) before the tool runs.
//
// The pause is stored as it's raised (alfred_pauses), with its deadline: his calls use the default
// 5-minute prompt cache, timed from the start of each model call, so an unanswered pause counts as
// denied 4 minutes 30 seconds after the start of the call that led to it, and he resumes while the
// cache is still warm. A timer armed to the deadline expires it, read against the store's clock
// (`expirePauses`, which the tests call after moving the clock). Stop during a pause ends it as
// stopped. When Setpoint starts, a pause still waiting past its deadline is expired, and one not yet
// past is expired at its deadline (`armPauses`): the answer it paused is gone with the restart.
//
// Several actions of one row in one model response pause once, with a list (`items`, each one's
// line): Allow does the items the user left ticked, and Allow with none ticked counts as Deny.
import type {AskPauseOut} from '@setpoint/shared';
import {and, eq, isNull} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import {invalid, notFound, SetpointError} from '../errors.ts';
import {isoNow} from '../store.ts';
import type {Store} from '../store.ts';

/** How long after the start of the model call that led to a pause it counts as denied: inside the 5-minute cache. */
export const PAUSE_WINDOW_MS = 270_000;

export type PauseOutcome = 'allowed' | 'denied' | 'expired' | 'stopped';

/** How a pause ended and, allowed with a list, the items left ticked (every one when the answer named none). */
export interface PauseVerdict {
  outcome: PauseOutcome;
  ticked: number[];
}

interface Waiting {
  askId: string | null;
  deadline: string;
  items: number;
  settle: (outcome: PauseOutcome, ticked?: number[]) => void;
}

const waitingBy = new WeakMap<Store, Map<number, Waiting>>();

function waitingOf(store: Store): Map<number, Waiting> {
  let waiting = waitingBy.get(store);
  if (!waiting) waitingBy.set(store, (waiting = new Map()));
  return waiting;
}

/**
 * Arms a timer to expire what's due at `deadline`, on the store's clock. A timer can fire a moment
 * early, so one that finds a pause with this deadline still waiting and not yet due arms again for
 * what's left; a held clock (the checks') only ever arms again.
 */
function armAt(store: Store, deadline: string) {
  const timer = setTimeout(() => {
    try {
      expirePauses(store);
      const waiting = [...waitingOf(store).values()].some(one => one.deadline === deadline)
        || store.db.select({id: t.alfredPauses.id}).from(t.alfredPauses).where(and(isNull(t.alfredPauses.outcome), eq(t.alfredPauses.deadline, deadline))).get() !== undefined;
      if (waiting) armAt(store, deadline);
    } catch (error) {
      console.error('Alfred\'s pauses', error);
    }
  }, Math.max(1, Date.parse(deadline) - store.now().getTime()));
  timer.unref();
  return timer;
}

/**
 * Raises a pause and waits for its outcome: the user's answer, its deadline, or Stop (`signal`).
 * One raised already past its deadline is expired at once.
 */
export function raisePause(store: Store, pause: {askId: string | null; conversationId: number | null; tool: string; line: string; items?: string[]; deadline: string}, signal: AbortSignal): {pause: AskPauseOut; outcome: Promise<PauseVerdict>} {
  const now = isoNow(store);
  const items = pause.items && pause.items.length > 1 ? pause.items : [];
  const id = store.db.insert(t.alfredPauses).values({
    askId: pause.askId, conversationId: pause.conversationId, tool: pause.tool, line: pause.line, items, createdAt: now, deadline: pause.deadline,
  }).returning({id: t.alfredPauses.id}).get().id;
  const out: AskPauseOut = {pause_id: id, line: pause.line, ...(items.length ? {items} : {}), deadline: pause.deadline, conversation_id: pause.conversationId};
  const all = items.map((_, index) => index);
  const outcome = new Promise<PauseVerdict>(resolve => {
    const waiting = waitingOf(store);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onStop = () => settle('stopped');
    function settle(given: PauseOutcome, picked: number[] = all) {
      if (!waiting.has(id)) return;
      waiting.delete(id);
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', onStop);
      // A list allowed with none of it ticked is denied.
      const ticked = given === 'allowed' ? [...new Set(picked)].filter(index => index < items.length).sort((a, b) => a - b) : [];
      const result = given === 'allowed' && items.length && !ticked.length ? 'denied' : given;
      store.db.update(t.alfredPauses).set({outcome: result, answeredAt: isoNow(store), ...(result === 'allowed' && items.length ? {ticked} : {})})
        .where(and(eq(t.alfredPauses.id, id), isNull(t.alfredPauses.outcome))).run();
      resolve({outcome: result, ticked: result === 'allowed' ? ticked : []});
    }
    waiting.set(id, {askId: pause.askId, deadline: pause.deadline, items: items.length, settle});
    if (signal.aborted) return settle('stopped');
    if (pause.deadline <= now) return settle('expired');
    signal.addEventListener('abort', onStop);
    timer = armAt(store, pause.deadline);
  });
  return {pause: out, outcome};
}

/**
 * POST /api/alfred/asks/:id/pause: Allow or Deny for the pause that question waits at. The first
 * answer wins, from whichever screen: one no longer waiting (answered, past its deadline, stopped,
 * or lost with a restart) is refused, saying how it ended. One of another question is not found.
 */
export function answerPause(store: Store, askId: string, pauseId: number, allow: boolean, ticked?: number[]) {
  const waiting = waitingOf(store).get(pauseId);
  if (waiting && waiting.askId === askId) {
    if (ticked?.some(index => index >= waiting.items)) throw invalid('That pause has no such item.');
    if (waiting.deadline > isoNow(store)) return waiting.settle(allow ? 'allowed' : 'denied', ticked);
    waiting.settle('expired');
  }
  const stored = store.db.select({askId: t.alfredPauses.askId, outcome: t.alfredPauses.outcome}).from(t.alfredPauses).where(eq(t.alfredPauses.id, pauseId)).get();
  if (!stored || stored.askId !== askId) throw notFound('No such pause.');
  throw new SetpointError('pause_answered', ENDED[stored.outcome ?? 'expired'], 409);
}

/** What a refused answer is told: how the pause ended. */
const ENDED: Record<PauseOutcome, string> = {
  allowed: 'It was already allowed',
  denied: 'It was already denied',
  expired: 'Its time ran out, so it counted as denied',
  stopped: 'The answer was stopped',
};

/** Expires every pause past its deadline: those waiting here, and any stored one a restart left waiting. */
export function expirePauses(store: Store) {
  const now = isoNow(store);
  for (const waiting of [...waitingOf(store).values()]) if (waiting.deadline <= now) waiting.settle('expired');
  const stale = store.db.select({id: t.alfredPauses.id, deadline: t.alfredPauses.deadline}).from(t.alfredPauses).where(isNull(t.alfredPauses.outcome)).all()
    .filter(row => row.deadline <= now && !waitingOf(store).has(row.id));
  for (const row of stale) store.db.update(t.alfredPauses).set({outcome: 'expired', answeredAt: now}).where(eq(t.alfredPauses.id, row.id)).run();
}

/** On start: pauses a restart left waiting are expired now if past their deadline, else at it. */
export function armPauses(store: Store) {
  expirePauses(store);
  for (const row of store.db.select({deadline: t.alfredPauses.deadline}).from(t.alfredPauses).where(isNull(t.alfredPauses.outcome)).all()) armAt(store, row.deadline);
}

/** Gives a new chat's pauses its id once its first answer is kept. */
export function pausesOfChat(store: Store, ids: number[], conversationId: number) {
  for (const id of ids) store.db.update(t.alfredPauses).set({conversationId}).where(and(eq(t.alfredPauses.id, id), isNull(t.alfredPauses.conversationId))).run();
}
