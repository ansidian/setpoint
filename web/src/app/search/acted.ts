// Alfred's proposals created or saved here, by "turn:index", and telling the server so: a later
// proposal in the thread leaves them be, and his next question says they were made. The chip,
// its full card and the phone's editor sheet all record it once their Create or Save goes through.
//
// A new task's proposal set as a reminder instead (`remindInstead`) is acted on too, by the
// server, and the reminder it became shows in its place, here at once and from the thread once it's
// read back (its `reminder`).
import type {AnswerCheckInOut, ProposalReminderInput} from '@setpoint/shared';
import {useSyncExternalStore} from 'react';
import {refresh} from '../../api/client.ts';
import {alfredActed, CHECK_INS_PATH, proposalReminder} from '../../api/search.ts';

let acted: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const actedKey = (turnId: number, index: number) => `${turnId}:${index}`;

/**
 * Records a proposal as acted on. The item is made either way: a failure to record it only means a
 * later proposal in the thread may replace its (already folded) card, so it says nothing.
 */
export function markActed(turnId: number, index: number) {
  const key = actedKey(turnId, index);
  if (acted.has(key)) return;
  acted = new Set([...acted, key]);
  listeners.forEach(listener => listener());
  void alfredActed(turnId, index).catch(() => {});
}

export const useActed = () => useSyncExternalStore(subscribe, () => acted);

let reminded: ReadonlyMap<string, AnswerCheckInOut> = new Map();

/**
 * Sets the proposal as a reminder instead of creating it. Its place shows the reminder once the
 * server has it. A failure (a time that has passed meanwhile) throws, for the caller to say in its words.
 */
export async function remindInstead(turnId: number, index: number, input: ProposalReminderInput) {
  const card = await proposalReminder(turnId, index, input);
  const key = actedKey(turnId, index);
  reminded = new Map([...reminded, [key, card]]);
  acted = new Set([...acted, key]);
  listeners.forEach(listener => listener());
  void refresh(CHECK_INS_PATH);
}

/** The reminders proposals here became, by "turn:index", until the thread read back says so. */
export const useReminded = () => useSyncExternalStore(subscribe, () => reminded);
