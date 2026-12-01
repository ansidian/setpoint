// What Alfred's page's parts share: a chat's address, refreshing the lists after a change, and the
// chats whose delete waits for its toast to go (out of every list until Undo brings one back or the
// delete goes through).
import {useSyncExternalStore} from 'react';
import {refresh} from '../../api/client.ts';
import {chatsPath} from '../../api/search.ts';
import type {Route} from '../../logic/route.ts';
import {goTo, navigate} from '../router.ts';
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
