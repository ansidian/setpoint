// What Alfred's page's parts share: a chat's address, refreshing the lists after a change, and the
// chats whose delete waits for its toast to go (out of every list until Undo brings one back or the
// delete goes through).
import {useSyncExternalStore} from 'react';
import type {CheckInOut, CheckInsOut} from '@setpoint/shared';
import {refresh, updateCached} from '../../api/client.ts';
import {timeZone as zoneOf, serverNow} from '../../api/auth.ts';
import {CHECK_INS_PATH, chatsPath, checkInAgain, checkInDone, checkInMarkDone, checkInMarkDoneUndo} from '../../api/search.ts';
import {scheduledWhen} from '../../logic/snooze.ts';
import type {Route} from '../../logic/route.ts';
import {goTo, navigate} from '../router.ts';
import {showToast, toastFailure} from '../toast.ts';
import {windowConversation} from '../search/alfred.ts';

export type AlfredRoute = Extract<Route, {page: 'alfred'}>;

/** A chat's route on the page, Archived's own when it's archived. */
export const chatRoute = (conversationId: number, archived = false): AlfredRoute => ({page: 'alfred', section: 'chats', open: conversationId, ...(archived ? {archived: true} as const : {})});

/** Every chats list on screen again, after a change. */
export function refreshChats() {
  void refresh(chatsPath());
  void refresh(chatsPath({archived: true}));
}

let hidden: ReadonlySet<number> = new Set();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const set = (next: ReadonlySet<number>) => {
  hidden = next;
  listeners.forEach(listener => listener());
};

export const useHiddenChats = () => useSyncExternalStore(subscribe, () => hidden);
export const hideChat = (id: number) => set(new Set([...hidden, id]));
export function showChat(id: number) {
  const next = new Set(hidden);
  if (next.delete(id)) set(next);
}

/**
 * Alfred's way in (`5`, the sidebar's row, All chats from his window): the chat his window has selected, or
 * with none, the page's kept place.
 */
export function goToAlfred() {
  const open = windowConversation();
  if (open !== null) navigate(chatRoute(open));
  else goTo('alfred');
}

/** Done on a check-in whose result waits: it closes, into Earlier. */
export function markDone(checkIn: CheckInOut) {
  updateCached<CheckInsOut>(CHECK_INS_PATH, data => ({
    ...data, ready: data.ready.filter(one => one.check_in_id !== checkIn.check_in_id),
    earlier: [{...checkIn, status: 'closed', closed_as: 'done', closed_at: new Date().toISOString()}, ...data.earlier],
  }));
  checkInDone(checkIn.check_in_id).then(() => {
    void refresh(CHECK_INS_PATH);
    refreshChats();
  }, (failure: Error) => {
    void refresh(CHECK_INS_PATH);
    toastFailure('Failed to mark done')(failure);
  });
}

/**
 * Mark done on a finding about one open task: the task is completed in Todoist (a repeating one's
 * occurrence due now) and the check-in closes, at once, said as a tick in Calendar says it
 * ("Completed Pay rent"), with Undo reopening the task and putting the finding back to read. A
 * failure puts the check-in back and is said instead.
 */
export function markTaskDone(checkIn: CheckInOut) {
  const task = checkIn.mark_done;
  if (!task) return;
  updateCached<CheckInsOut>(CHECK_INS_PATH, data => ({
    ...data, ready: data.ready.filter(one => one.check_in_id !== checkIn.check_in_id),
    earlier: [{...checkIn, status: 'closed', closed_as: 'done', closed_at: new Date().toISOString(), mark_done: null}, ...data.earlier],
  }));
  const settled = () => {
    void refresh(CHECK_INS_PATH);
    refreshChats();
  };
  checkInMarkDone(checkIn.check_in_id).then(command => {
    settled();
    showToast(`Completed ${task.title}`, {
      label: 'Undo',
      run: () => void checkInMarkDoneUndo(checkIn.check_in_id, command.target_id).then(settled, (failure: Error) => {
        settled();
        toastFailure('Failed to reopen')(failure);
      }),
    });
  }, (failure: Error) => {
    settled();
    toastFailure('Failed to complete')(failure);
  });
}

/**
 * Ask again: the check-in leaves Ready to read (or Earlier) for Upcoming at once, to run again at
 * `at`, said in a toast. A failure puts the list back and is said instead, and rejects.
 */
export async function askAgainCheckIn(checkIn: CheckInOut, at: string) {
  const without = (list: CheckInOut[]) => list.filter(one => one.check_in_id !== checkIn.check_in_id);
  updateCached<CheckInsOut>(CHECK_INS_PATH, data => ({
    ready: without(data.ready), earlier: without(data.earlier),
    upcoming: [...without(data.upcoming), {...checkIn, status: 'upcoming' as const, due_at: at, closed_as: null, closed_at: null, error: null}].sort((a, b) => a.due_at.localeCompare(b.due_at)),
  }));
  try {
    await checkInAgain(checkIn.check_in_id, at);
  } finally {
    void refresh(CHECK_INS_PATH);
    refreshChats();
  }
  showToast(`Asking again ${scheduledWhen(at, serverNow(), zoneOf())}`);
}
