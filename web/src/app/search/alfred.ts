// Alfred's chats in this browser tab, one store for the whole app, so a chat outlives the page it
// was asked on. Every chat is kept on the server until the user deletes it (Alfred's page lists them).
// Here a chat is a thread by its own key.
//
// Alfred's window holds the chats open as tabs (logic/alfredTabs.ts has their rules). The server keeps
// which chats are open, so every device shows the same tabs, and a tab opened or closed on one reaches
// the others on the live feed (the tabs' list is under /alfred). Each device keeps its own selected
// tab (localStorage). A new chat is a tab on this device only until its first answer is kept: the
// question carries `tab`, so the server opens it as one then. Closing a tab keeps its chat; archiving
// or deleting the chat closes its tab.
//
// A question from Inbox search or ⌘K opens a new tab and selects it. New chat (+, the phone's menu
// and its Alfred button) opens an empty tab, or selects the one already open: there's one at most.
// Ask about this email goes to the tab already about that email, else opens one. A follow-up continues its own tab. Several tabs can be answering at once: a question in flight
// belongs to its tab, and switching tabs neither stops nor loses it. A tab whose answer lands while
// another is selected is marked until it's selected.
//
// Where the selected tab shows: inline, where it was asked, while that place is on screen and claims
// it (Inbox search while it's active, the reader on its email). Anywhere else on the desktop it's in
// Alfred's window (AlfredWindow.tsx), at the right of the composer windows' row. The phone has no
// windows: there the selected tab waits as a pill above the tab bar that opens it in a full-screen
// sheet (PhoneAlfred.tsx). The window's title folds it to its bar and back, as a composer window's
// does. It comes folded when its tabs arrive from the server rather than from a question asked here
// (at boot, or opened on another device), and unfolds for a question or a tab chosen here. While
// Alfred's page shows, the page claims every chat, so the window steps aside; leaving the page brings
// the window back on the chat last read there, opening it as a tab if it wasn't one. The window's ×
// puts it away on this device, its tabs left open (they're every device's): it stays away, a reload
// too (localStorage), until a tab is chosen here, by a question asked, Ask about this email, New
// chat, ⌘K, or leaving Alfred's page on a chat. Tabs arriving from the server and answers landing
// leave it away. The phone has no window, so its pill doesn't heed it.
//
// A question streams: each step of Alfred's trail and his answer's words come as he writes them.
// Stop stops it on the server, and the answer comes back as a stopped turn, kept with its trail and
// any words written. An answer to a tab since closed here is dropped (the server keeps it all the
// same). A tab's turns come from the server once, a skeleton holding their place, and again when the
// server's list says it has more (a follow-up asked on another device). An archived chat is
// read-only: its field is disabled, and a follow-up the server refuses as archived says so.
//
// A question that pauses for Allow or Deny (a row in Settings › Alfred set to Ask) shows in its chat
// wherever the chat is read, from the pause until its turn ends: after a reload, on the phone, on
// the user's other screen. A new chat is kept from its first pause, so its thread takes the chat's id
// then. A thread that didn't ask the question (`remote`) shows it as the server has it: the question,
// the trail so far and the pause, with Allow, Deny and Stop, read again on each `alfred` event; not
// his words, so the answer shows once it's kept. The first answer to a pause wins: one refused as
// already answered clears its line here and says how it ended.
import type {AnswerOut, AnsweringOut, AskContext, AskPauseOut, AskStep, ConversationOut, TabsOut} from '@setpoint/shared';
import {useEffect, useLayoutEffect, useSyncExternalStore} from 'react';
import {ApiFailure, getCached, useResource} from '../../api/client.ts';
import {alfredConversation, answerAlfredPause as sendPauseAnswer, askAlfred as sendQuestion, closeTab as sendClose, conversationPath, openTab as sendOpen, stopAlfred as sendStop, TABS_PATH} from '../../api/search.ts';
import type {ShownFix} from '../../api/search.ts';
import {followServer, selectedAfterChange, selectedAfterClose, tabFor} from '../../logic/alfredTabs.ts';
import type {TabAsk, TabRef} from '../../logic/alfredTabs.ts';
import {withStep} from '../../logic/search.ts';
import {showToast, toastFailure} from '../toast.ts';
import type {Alfred} from './state.ts';

const SELECTED_KEY = 'alfred.tab';
const HIDDEN_KEY = 'alfred.window.hidden';

/** Where a thread was asked: Inbox search, Ask about this email, or a page (⌘K, the phone's button, +, Alfred's page) with what was on screen. */
export type AlfredOrigin = {kind: 'search'} | {kind: 'email'; id: number} | {kind: 'page'; context: AskContext};

/** The email a thread is about: Ask about this email's, or the one open where ⌘K asked. */
export const scopedEmail = (origin: AlfredOrigin): number | null =>
  origin.kind === 'email' ? origin.id : origin.kind === 'page' ? origin.context.email_id ?? null : null;

export interface AlfredThread {
  key: string;
  origin: AlfredOrigin;
  turns: AnswerOut[];
  // The question on its way, the id the page gave it, and what Alfred is doing for it.
  waiting: string | null;
  asking: string | null;
  step: AskStep | null;
  // Every step Alfred has taken for the last question, kept after its answer so the card can fold them away.
  trail: AskStep[];
  // His answer's words so far, as he writes them; null before the first.
  words: string | null;
  // He waits for Allow or Deny (a row set to Ask), and whether one was pressed and is on its way.
  pause: AskPauseOut | null;
  pauseAnswering: boolean;
  // Stop was pressed: the question's answer comes back stopped.
  stopping: boolean;
  // The question on its way was asked elsewhere (another screen, or this one before a reload): it
  // shows as the server's chat has it, with no stream here.
  remote: boolean;
  // The server's words for the last question that failed, and that question, for the field again.
  error: string | null;
  failed: string | null;
  conversation: number | null;
  // Its name, as its read gave it (the tabs' list's comes first).
  name: string | null;
  // Being read from the server (a tab from the list, or a chat opened on Alfred's page).
  restoring: boolean;
  // Archived: read-only, the field disabled.
  archived: boolean;
  // An answer landed while another tab was selected.
  unseen: boolean;
}

/** A tab as the window and the phone's menu show it. */
export interface AlfredTab {
  key: string;
  name: string;
  answering: boolean;
  // He waits in it for Allow or Deny.
  paused: boolean;
  unseen: boolean;
  // Nothing asked in it yet: New chat's tab.
  empty: boolean;
  // Its chat, once the server has made one.
  conversation: number | null;
}

const threads = new Map<string, AlfredThread>();
// The tabs, in their order, and this device's selected one.
let order: string[] = [];
let selected: string | null = null;
// The server's names for the chats open as tabs.
let names = new Map<number, string>();
// Opens and closes on their way to the server.
const opening = new Set<number>();
const closing = new Set<number>();
// Whether the server's list has come yet.
let listed = false;
// The chat open on Alfred's page, and whether the page is on screen (it claims every chat).
let pageKey: string | null = null;
let pageShown = 0;
let nextKey = 1;
// The places on screen that show the selected tab inline, by what they show.
const claims = new Map<string, number>();
// Alfred's window folded to its title bar.
let minimized = false;
// Alfred's window put away by its × on this device.
let hidden = readHidden();
// What the hooks read, rebuilt on each change so they see the same value until the next.
let tabsView: AlfredTab[] = [];

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function notify() {
  const next = order.map(key => tabOf(threads.get(key)!));
  if (next.length !== tabsView.length || next.some((tab, index) => !sameTab(tab, tabsView[index]!))) tabsView = next;
  listeners.forEach(listener => listener());
}
const sameTab = (a: AlfredTab, b: AlfredTab) => a.key === b.key && a.name === b.name && a.answering === b.answering && a.paused === b.paused && a.unseen === b.unseen && a.empty === b.empty && a.conversation === b.conversation;

function tabOf(thread: AlfredThread): AlfredTab {
  const named = thread.conversation === null ? null : names.get(thread.conversation) ?? null;
  return {key: thread.key, name: named ?? thread.name ?? thread.turns[0]?.question ?? thread.waiting ?? 'New chat', answering: thread.waiting !== null, paused: thread.pause !== null, unseen: thread.unseen, empty: isEmpty(thread), conversation: thread.conversation};
}

/** The selected tab's thread, or null. */
const selectedThread = () => (selected === null ? null : threads.get(selected) ?? null);

function put(key: string, next: AlfredThread) {
  threads.set(key, next);
  notify();
}

/** Takes a thread out unless it's a tab or the page shows it. */
function dropUnlessShown(key: string | null) {
  if (key !== null && !order.includes(key) && key !== pageKey) threads.delete(key);
}

/** What a place shows inline: Inbox search's chats, or an email's. */
const claimKey = (origin: AlfredOrigin) => {
  if (origin.kind === 'search') return 'search';
  const email = scopedEmail(origin);
  return email === null ? null : `email:${email}`;
};
const claimed = () => {
  const open = selectedThread();
  if (!open) return false;
  const key = claimKey(open.origin);
  return pageShown > 0 || (key !== null && (claims.get(key) ?? 0) > 0);
};
const fresh = (key: string, origin: AlfredOrigin): AlfredThread => ({
  key, origin, turns: [], waiting: null, asking: null, step: null, trail: [], words: null, pause: null, pauseAnswering: false, stopping: false, remote: false, error: null, failed: null,
  conversation: null, name: null, restoring: false, archived: false, unseen: false,
});
const newKey = () => `chat-${nextKey++}`;
const refs = (): TabRef[] => order.map(key => {
  const thread = threads.get(key)!;
  return {key, conversation: thread.conversation, email: scopedEmail(thread.origin), empty: isEmpty(thread)};
});

/** Nothing asked in it yet, nor on its way. */
const isEmpty = (thread: AlfredThread) => thread.conversation === null && !thread.turns.length && thread.waiting === null && thread.error === null;

/** The selected tab's thread, or null. */
export const useAlfredThread = () => useSyncExternalStore(subscribe, selectedThread);
/** Whether a place on screen shows the selected tab (inline, or Alfred's page). */
export const useAlfredClaimed = () => useSyncExternalStore(subscribe, claimed);
const windowed = () => selectedThread() !== null && !claimed() && !hidden;
/** Whether the selected tab is in Alfred's window: there's one, no place shows it, and the window isn't put away. */
export const useAlfredWindowed = () => useSyncExternalStore(subscribe, windowed);
/** Whether the selected tab waits for the phone's pill: there's one and no place shows it (the phone has no × to put it away). */
export const useAlfredPilled = () => useSyncExternalStore(subscribe, () => selectedThread() !== null && !claimed());
export const alfredThread = selectedThread;
/** Whether the selected tab is in Alfred's window now, as the store has it. */
export const alfredWindowed = windowed;
/** Whether Alfred's window is folded to its title bar. */
export const useAlfredMinimized = () => useSyncExternalStore(subscribe, () => minimized);
/** A chat by its key, as it changes. */
export const useAlfredChat = (key: string | null) => useSyncExternalStore(subscribe, () => (key === null ? null : threads.get(key) ?? null));
/** The tabs, in their order. */
export const useAlfredTabs = () => useSyncExternalStore(subscribe, () => tabsView);
/** The selected tab's key. */
export const useSelectedTab = () => useSyncExternalStore(subscribe, () => selected);
/** Whether a chat is open as a tab here. */
export const isTabOpen = (conversation: number) => order.some(key => threads.get(key)?.conversation === conversation);

/** The window's ×: puts Alfred's window away on this device, its tabs left open, until a tab is chosen here. */
export function hideAlfredWindow() {
  setHidden(true);
  notify();
}

function setHidden(next: boolean) {
  if (hidden === next) return;
  hidden = next;
  try {
    if (hidden) localStorage.setItem(HIDDEN_KEY, '1');
    else localStorage.removeItem(HIDDEN_KEY);
  } catch {
    // Without storage it just comes back on a reload.
  }
}

function readHidden(): boolean {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

/** Folds Alfred's window to its title bar, or brings it back. */
export function toggleAlfredMinimized() {
  minimized = !minimized;
  notify();
}

/** While mounted with an origin, this place shows the selected tab inline when it's that origin's. */
export function useClaim(origin: AlfredOrigin | null) {
  const key = origin ? claimKey(origin) : null;
  useLayoutEffect(() => {
    if (key === null) return;
    claims.set(key, (claims.get(key) ?? 0) + 1);
    // Shown inline, it comes back to the window unfolded.
    if (claimed()) minimized = false;
    notify();
    return () => {
      const left = (claims.get(key) ?? 1) - 1;
      if (left) claims.set(key, left);
      else claims.delete(key);
      notify();
    };
  }, [key]);
}

/**
 * While Alfred's page is mounted: it claims every chat, so the window steps aside. Leaving it brings
 * the window back on the chat last read there (one asked nothing yet is dropped), unfolded, opening it
 * as a tab if it wasn't one.
 */
export function useAlfredPage() {
  useLayoutEffect(() => {
    pageShown += 1;
    notify();
    return () => {
      pageShown -= 1;
      const read = pageKey === null ? null : threads.get(pageKey) ?? null;
      const left = pageKey;
      pageKey = null;
      if (read && (read.turns.length || read.waiting !== null || read.restoring) && !read.archived) {
        const held = order.find(key => threads.get(key)?.conversation === read.conversation && read.conversation !== null);
        if (held !== undefined && held !== read.key) {
          threads.delete(read.key);
          choose(held);
        } else {
          if (!order.includes(read.key)) {
            order = [...order, read.key];
            if (read.conversation !== null) openOnServer(read.conversation);
          }
          choose(read.key);
        }
      } else {
        dropUnlessShown(left);
      }
      notify();
    };
  }, []);
}

// ---- The device's selected tab (localStorage) ----

function remember() {
  try {
    const conversation = selectedThread()?.conversation ?? null;
    if (conversation === null) localStorage.removeItem(SELECTED_KEY);
    else localStorage.setItem(SELECTED_KEY, String(conversation));
  } catch {
    // Without storage the selection just doesn't survive a reload.
  }
}

function remembered(): number | null {
  try {
    const saved = Number(localStorage.getItem(SELECTED_KEY));
    return Number.isSafeInteger(saved) && saved > 0 ? saved : null;
  } catch {
    return null;
  }
}

// ---- The server's list ----

/** A chat read from the server into its thread. Gone (404), it closes here; otherwise (offline) it waits. */
function load(key: string, conversation: number, onGone: () => void) {
  const loaded = (out: ConversationOut) => follow(key, conversation, out);
  // A chat read while a question waited is read afresh: the pause may be over.
  const cached = getCached<ConversationOut>(conversationPath(conversation));
  if (cached && !cached.answering && threads.get(key)?.restoring) return loaded(cached);
  alfredConversation(conversation).then(loaded, (failure: Error) => {
    if (!threads.get(key)) return;
    if (failure instanceof ApiFailure && failure.status === 404) onGone();
    else if (threads.get(key)?.restoring) put(key, {...threads.get(key)!, restoring: false, error: failure.message});
  });
}

/**
 * A chat as the server has it, into its thread: its turns, and the question it waits on that this
 * thread didn't ask. A question this thread is asking itself is left to its stream.
 */
function follow(key: string, conversation: number, out: ConversationOut) {
  const now = threads.get(key);
  if (!now || (now.asking !== null && !now.remote) || now.conversation !== conversation) return;
  const origin: AlfredOrigin = now.origin.kind === 'page' && !now.origin.context.email_id && out.message_id !== null ? {kind: 'email', id: out.message_id} : now.origin;
  put(key, {...now, origin, turns: out.turns, name: out.name, archived: out.archived_at !== null, restoring: false, ...askedElsewhere(now, out.answering)});
}

/** The thread's question on its way, as the server has it: what another screen asked, or nothing. */
function askedElsewhere(now: AlfredThread, answering: AnsweringOut | null): Partial<AlfredThread> {
  if (answering) {
    const same = now.remote && now.asking === answering.ask_id;
    return {
      remote: true, waiting: answering.question, asking: answering.ask_id, step: null, trail: answering.trail, words: null, pause: answering.pause,
      pauseAnswering: same && now.pause?.pause_id === answering.pause?.pause_id && now.pauseAnswering, stopping: same && now.stopping,
    };
  }
  return now.remote ? {remote: false, waiting: null, asking: null, step: null, trail: [], words: null, pause: null, pauseAnswering: false, stopping: false} : {};
}

/** A chat read on Alfred's page (its own read, again on each `alfred` event): every thread holding it follows. */
export function followChat(conversation: number, out: ConversationOut) {
  for (const one of [...threads.values()]) if (one.conversation === conversation && !one.restoring) follow(one.key, conversation, out);
}

/** Opens a chat as a tab on the server, the list keeping it until it says so. */
function openOnServer(conversation: number) {
  opening.add(conversation);
  closing.delete(conversation);
  sendOpen(conversation).catch((failure: Error) => {
    opening.delete(conversation);
    toastFailure('Failed to open the chat as a tab')(failure);
  });
}

/** Closes a chat's tab on the server, the list leaving it out until it says so. */
function closeOnServer(conversation: number) {
  closing.add(conversation);
  opening.delete(conversation);
  sendClose(conversation).catch((failure: Error) => {
    closing.delete(conversation);
    toastFailure('Failed to close the tab')(failure);
  });
}

/** The server's tabs (GET /alfred/tabs, again on each `alfred` event): this device's follow them. */
export function syncTabs(out: TabsOut) {
  const first = !listed;
  listed = true;
  // A new chat this device is asking, kept at its first pause: its thread takes the chat's id.
  for (const tab of out.tabs) {
    if (tab.asking === null) continue;
    const mine = [...threads.values()].find(one => one.conversation === null && !one.remote && one.asking === tab.asking);
    if (mine) threads.set(mine.key, {...mine, conversation: tab.conversation_id});
  }
  names = new Map(out.tabs.map(tab => [tab.conversation_id, tab.name]));
  const before = order;
  const result = followServer(refs(), out.tabs.map(tab => ({conversation: tab.conversation_id, email: tab.message_id})), {opening, closing});
  result.opened.forEach(id => opening.delete(id));
  result.closed.forEach(id => closing.delete(id));
  const listedTabs = new Map(out.tabs.map(tab => [tab.conversation_id, tab]));
  order = result.tabs.map(tab => {
    if (tab.key !== null) {
      // A follow-up asked on another device, or a question waiting there whose pause changed: read
      // again, unless a question of this one's is on its way.
      const thread = threads.get(tab.key)!;
      const there = tab.conversation === null ? undefined : listedTabs.get(tab.conversation);
      const moved = there !== undefined && ((there.turns > thread.turns.length) || there.asking !== (thread.remote ? thread.asking : null) || there.pause_id !== (thread.remote ? thread.pause?.pause_id ?? null : null));
      if (tab.conversation !== null && !thread.restoring && (thread.asking === null || thread.remote) && moved) {
        load(tab.key, tab.conversation, () => closeTabHere(tab.key!));
      }
      return tab.key;
    }
    // A chat this device holds already (Alfred's page's), or a new tab from the list.
    const conversation = tab.conversation!;
    const had = [...threads.values()].find(one => one.conversation === conversation);
    if (had) return had.key;
    const key = newKey();
    const origin: AlfredOrigin = tab.email !== null ? {kind: 'email', id: tab.email} : {kind: 'page', context: {page: 'alfred'}};
    threads.set(key, {...fresh(key, origin), conversation, restoring: true});
    load(key, conversation, () => closeTabHere(key));
    return key;
  });
  for (const key of before) dropUnlessShown(key);
  const savedKey = first ? order.find(key => threads.get(key)?.conversation === remembered()) ?? null : null;
  const was = selected;
  selected = selectedAfterChange(before, order, selected, savedKey);
  // Tabs that came from the list, not from a question asked here, come folded.
  if (!before.length && order.length) minimized = true;
  if (selected !== was) {
    const now = selectedThread();
    if (now?.unseen) threads.set(now.key, {...now, unseen: false});
    remember();
  }
  notify();
}

/** While the app is signed in: the server's tabs, read again on each `alfred` event. */
export function useServerTabs() {
  const {data, error} = useResource<TabsOut>(TABS_PATH);
  useEffect(() => {
    if (data) syncTabs(data);
  }, [data]);
  // Unreachable, this device goes on with its own tabs.
  useEffect(() => {
    if (error && !listed) {
      listed = true;
      notify();
    }
  }, [error]);
}

/** Whether the server's tabs have come (or can't): until then the phone shows neither its button nor its pill. */
export const useTabsListed = () => useSyncExternalStore(subscribe, () => listed);

/** A tab's chat gone from the server: it closes here. */
function closeTabHere(key: string) {
  const next = selectedAfterClose(order, key, selected);
  order = order.filter(one => one !== key);
  if (selected === key) selected = next;
  if (!order.length) minimized = false;
  if (pageKey !== key) threads.delete(key);
  remember();
  notify();
}

// ---- Tabs ----

/** Selects a tab: it's seen, the window comes back unfolded, and this device remembers it. */
function choose(key: string) {
  selected = key;
  minimized = false;
  setHidden(false);
  const thread = threads.get(key);
  if (thread?.unseen) threads.set(key, {...thread, unseen: false});
  remember();
}

/** Selects a tab by its key (a tab clicked, the phone's menu). */
export function selectTab(key: string) {
  if (!order.includes(key)) return;
  choose(key);
  notify();
}

/** Closes a tab (its ×, Esc, the phone's menu): its chat stays in Chats. */
export function closeTab(key: string) {
  const thread = threads.get(key);
  if (!thread || !order.includes(key)) return;
  if (thread.conversation !== null) closeOnServer(thread.conversation);
  closeTabHere(key);
}

/** Closes a chat's tab, when it's one here (Delete, whose Undo opens it again). Whether it was. */
export function closeChatTab(conversation: number): boolean {
  const key = order.find(one => threads.get(one)?.conversation === conversation);
  if (key === undefined) return false;
  closeTab(key);
  return true;
}

/** Opens a new tab at `origin` and selects it: empty, or with a first question. Its key. */
function openNew(origin: AlfredOrigin, question?: string): string {
  const key = newKey();
  threads.set(key, fresh(key, origin));
  order = [...order, key];
  choose(key);
  notify();
  if (question) send(key, question);
  return key;
}

/**
 * A question from somewhere in the app: Ask about this email goes to the tab about that email when
 * one is open (with no question it's just selected), and anything else opens a new tab. Its key.
 */
export function startAlfred(origin: AlfredOrigin, question?: string): string {
  const ask: TabAsk = origin.kind === 'email' ? {kind: 'email', id: origin.id} : question ? {kind: 'new'} : {kind: 'blank'};
  const held = tabFor(refs(), ask);
  if (held === null) return openNew(origin, question);
  choose(held);
  notify();
  if (question) send(held, question);
  return held;
}

/** New chat: the + on the tab bar, and the phone's menu. The empty tab, opened if there's none. */
export const newTab = () => startAlfred({kind: 'page', context: {page: 'alfred'}});

/**
 * Opens a chat as a tab: Undo of an archive that closed it, or a chat row's Open in Alfred's window,
 * which also selects it and brings the window back if it was put away. The thread this device holds
 * for the chat already (the page's) becomes the tab; otherwise it's read from the server.
 */
export function openAsTab(conversation: number, show = false) {
  if (isTabOpen(conversation)) return;
  const had = [...threads.values()].find(one => one.conversation === conversation);
  const key = had?.key ?? newKey();
  if (!had) threads.set(key, {...fresh(key, {kind: 'page', context: {page: 'alfred'}}), conversation, restoring: true});
  order = [...order, key];
  openOnServer(conversation);
  if (!had) load(key, conversation, () => closeTabHere(key));
  if (show) choose(key);
  notify();
}

/** Closes the selected tab: the inline card's × and Esc. */
export function closeAlfred() {
  if (selected !== null) closeTab(selected);
}

// ---- Alfred's page ----

/** The chat open on Alfred's page, as it changes. */
export const usePageChat = () => useSyncExternalStore(subscribe, () => (pageKey === null ? null : threads.get(pageKey) ?? null));

/** Opens a chat on Alfred's page: the thread already here for it (a tab's, say), or read from the server. Its key. */
export function openChat(conversation: number): string {
  const had = [...threads.values()].find(one => one.conversation === conversation);
  const before = pageKey;
  if (had) {
    pageKey = had.key;
    if (had.unseen) threads.set(had.key, {...had, unseen: false});
  } else {
    const key = newKey();
    pageKey = key;
    threads.set(key, {...fresh(key, {kind: 'page', context: {page: 'alfred'}}), conversation, restoring: true});
    load(key, conversation, () => {
      if (pageKey === key) pageKey = null;
      threads.delete(key);
      notify();
    });
  }
  if (before !== pageKey) dropUnlessShown(before);
  notify();
  return pageKey;
}

/** New chat on Alfred's page, by the key its place gives it: an empty one, its first question asked from the page. */
export function newChat(key: string = newKey()): string {
  const before = pageKey;
  if (!threads.has(key)) threads.set(key, fresh(key, {kind: 'page', context: {page: 'alfred'}}));
  pageKey = key;
  dropUnlessShown(before);
  notify();
  return key;
}

/** The page shows no chat. */
export function closePageChat() {
  const before = pageKey;
  pageKey = null;
  dropUnlessShown(before);
  notify();
}

/** A chat archived or unarchived from its tools: read-only or not, wherever it shows. Archived, its tab closes (the server closes it too). */
export function setChatArchived(conversation: number, archived: boolean) {
  for (const one of [...threads.values()]) {
    if (one.conversation !== conversation) continue;
    threads.set(one.key, {...one, archived});
    if (archived && order.includes(one.key)) {
      closing.add(conversation);
      closeTabHere(one.key);
    }
  }
  notify();
}

/** A chat deleted: it closes here, its tab too (the server closes it with the chat). */
export function dropChat(conversation: number) {
  for (const one of [...threads.values()]) {
    if (one.conversation !== conversation) continue;
    if (order.includes(one.key)) {
      closing.add(conversation);
      closeTabHere(one.key);
    }
    if (pageKey === one.key) pageKey = null;
    threads.delete(one.key);
  }
  notify();
}

// ---- Asking ----

function send(key: string, question: string, fix: ShownFix | null = null, choice = false) {
  const thread = threads.get(key);
  const asked = question.trim();
  if (!thread || !asked || thread.restoring || thread.archived || thread.waiting !== null) return;
  const askId = `ask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const {origin, conversation} = thread;
  // A new chat asked in a tab opens as a tab on the server with its first answer.
  const asTab = conversation === null && order.includes(key);
  put(key, {...thread, waiting: asked, asking: askId, step: null, trail: [], words: null, pause: null, pauseAnswering: false, stopping: false, remote: false, error: null, failed: null});
  // What's heard while it streams belongs to this question only, while its chat is still here.
  const current = () => {
    const open = threads.get(key);
    return open?.asking === askId ? open : null;
  };
  // A thread's first question carries what was on screen where it was asked.
  const context = conversation === null && origin.kind === 'page' ? origin.context : null;
  sendQuestion(asked, {conversation, message: scopedEmail(origin), context, fix, ask: askId, tab: asTab, choice}, {
    step: step => {
      const open = current();
      if (open) put(key, {...open, step, trail: withStep(open.trail, step)});
    },
    words: text => {
      const open = current();
      if (open) put(key, {...open, words: text});
    },
    paused: pause => {
      const open = current();
      // A new chat is kept at its first pause: the thread takes its id, so a reload finds it.
      if (open) put(key, {...open, pause, pauseAnswering: false, conversation: open.conversation ?? pause.conversation_id});
    },
    resumed: pauseId => {
      const open = current();
      if (open?.pause?.pause_id === pauseId) put(key, {...open, pause: null, pauseAnswering: false});
    },
  }).then(answer => {
    const open = current();
    const isTab = order.includes(key);
    if (conversation === null) {
      // The server opened it as a tab: one closed here meanwhile closes there too; one that became a
      // tab meanwhile (Alfred's page left mid-answer) opens there.
      if (asTab && !(open && isTab)) closeOnServer(answer.conversation_id);
      else if (!asTab && open && isTab) openOnServer(answer.conversation_id);
      else if (asTab) opening.add(answer.conversation_id);
    }
    if (!open) return;
    const unseen = isTab && selected !== key && pageKey !== key;
    put(key, {...open, conversation: answer.conversation_id, turns: [...open.turns, answer], waiting: null, asking: null, step: null, words: null, pause: null, pauseAnswering: false, stopping: false, unseen});
    if (selected === key) remember();
  }, (failure: Error) => {
    const open = current();
    if (!open) return;
    if (failure instanceof ApiFailure && failure.code === 'conversation_archived') {
      put(key, {...open, archived: true, waiting: null, asking: null, step: null, words: null, pause: null, pauseAnswering: false, stopping: false});
      showToast('This chat is archived; unarchive it to ask more');
      return;
    }
    put(key, {...open, error: failure.message, failed: asked, waiting: null, asking: null, step: null, words: null, pause: null, pauseAnswering: false, stopping: false});
  });
}

/** Stop: the question on its way in that chat (the selected tab's by default) stops where it is, and comes back as a stopped turn. */
export function stopAlfred(key: string | null = selected) {
  const thread = key === null ? null : threads.get(key);
  if (!thread?.asking || thread.stopping) return;
  const askId = thread.asking;
  put(thread.key, {...thread, stopping: true});
  sendStop(askId).catch((failure: Error) => {
    const open = threads.get(thread.key);
    if (open?.asking !== askId) return;
    put(open.key, {...open, stopping: false});
    showToast(`Failed to stop Alfred, ${failure.message}`);
  });
}

/**
 * Allow or Deny for the pause that chat's question waits at. The line goes when the server says
 * he resumed; a failure to send puts the buttons back.
 */
export function answerPause(key: string, allow: boolean, ticked?: number[]) {
  const thread = threads.get(key);
  if (!thread?.asking || !thread.pause || thread.pauseAnswering || thread.stopping) return;
  const askId = thread.asking;
  const pauseId = thread.pause.pause_id;
  put(key, {...thread, pauseAnswering: true});
  sendPauseAnswer(askId, pauseId, allow, ticked).catch((failure: Error) => {
    const open = threads.get(key);
    if (open?.pause?.pause_id !== pauseId) return;
    // Answered first elsewhere, or no longer waiting: its line goes, saying how it ended.
    if (failure instanceof ApiFailure && failure.code === 'pause_answered') {
      put(key, {...open, pause: null, pauseAnswering: false});
      showToast(failure.message);
      return;
    }
    put(key, {...open, pauseAnswering: false});
    showToast(`Failed to ${allow ? 'allow' : 'deny'} it, ${failure.message}`);
  });
}

/** A follow-up in the selected tab (or the chat named), with the fix on screen when one is. */
export const askAlfred = (question: string, fix: ShownFix | null = null, key: string | null = selected) => {
  if (key !== null) send(key, question, fix);
};

/**
 * The thread as the Answer card takes it. Null, it's closed. A tab's × closes its tab; a chat on
 * Alfred's page that isn't one has no × to close.
 */
export function alfredOf(open: AlfredThread | null): Alfred {
  const isTab = open !== null && order.includes(open.key);
  return {
    open: open !== null, loading: open?.restoring ?? false, turns: open?.turns ?? [], waiting: open?.waiting ?? null, step: open?.step ?? null, trail: open?.trail ?? [],
    words: open?.words ?? null, stopping: open?.stopping ?? false, readOnly: open?.archived ?? false,
    pause: open?.pause ?? null, pauseAnswering: open?.pauseAnswering ?? false,
    answerPause: (allow, ticked) => (open ? answerPause(open.key, allow, ticked) : undefined),
    error: open?.error ?? null, failed: open?.failed ?? null,
    start: question => (open ? send(open.key, question ?? '') : startAlfred({kind: 'search'}, question)),
    ask: (question, fix, choice) => (open ? send(open.key, question, fix ?? null, choice ?? false) : undefined),
    stop: () => stopAlfred(open?.key ?? null),
    close: () => (isTab ? closeTab(open.key) : closePageChat()),
  };
}

/** For component tests: no chats, no tabs, no claims, nothing remembered. */
export function resetAlfred() {
  threads.clear();
  order = [];
  selected = null;
  names = new Map();
  opening.clear();
  closing.clear();
  listed = false;
  pageKey = null;
  pageShown = 0;
  minimized = false;
  hidden = false;
  claims.clear();
  try {
    localStorage.removeItem(SELECTED_KEY);
    localStorage.removeItem(HIDDEN_KEY);
  } catch {
    // As above.
  }
  notify();
}
