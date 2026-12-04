// Looking again at a repeating Todoist task that moved on with no word why. Its done row comes only
// from Todoist's activity log, which can list a close a few seconds after the sync that saw the due
// move. So while a move is unexplained, the source syncs again 5 seconds after the look that found
// it, then 15, then 45. After the third look it's left to the regular poll and its overlap.

/** A repeating task's due seen moving to a later day: `from` the day it left, `to` where it landed. */
export interface RepeatMove {
  task: string;
  from: string;
  to: string;
  // Looks made since the one that found it.
  looks: number;
  // When the next look is due: a sync before it may settle the move but doesn't count as a look.
  due: string;
}

const DELAYS_MS = [5_000, 15_000, 45_000];

/** How long after a look with `looks` already made the next one runs, or null when there's none. */
export function lookAgainDelay(looks: number): number | null {
  return DELAYS_MS[looks] ?? null;
}

/**
 * After a look at `now`: moves it explained go, a move whose look was due counts it and is due
 * again after the next delay, or goes after its last. Returns the moves still waiting and when the
 * earliest is due (null for none).
 */
export function afterLook(moves: RepeatMove[], explained: (move: RepeatMove) => boolean, now: Date): {moves: RepeatMove[]; next: string | null} {
  const waiting: RepeatMove[] = [];
  for (const move of moves) {
    if (explained(move)) continue;
    if (Date.parse(move.due) > now.getTime()) {
      waiting.push(move);
      continue;
    }
    const looks = move.looks + 1;
    const delay = lookAgainDelay(looks);
    if (delay !== null) waiting.push({...move, looks, due: new Date(now.getTime() + delay).toISOString()});
  }
  const next = waiting.map(move => move.due).sort()[0] ?? null;
  return {moves: waiting, next};
}

/** A move found by a look at `now`: its first look again is due after the first delay. */
export const foundMove = (task: string, from: string, to: string, now: Date): RepeatMove =>
  ({task, from, to, looks: 0, due: new Date(now.getTime() + lookAgainDelay(0)!).toISOString()});
