// Alfred's chats in this tab, one store for the whole app, so a chat outlives the page it was asked
// on. Every chat is kept on the server until the user deletes it (Alfred's page lists them). Here
// a chat is a thread by its own key: the one in Alfred's window (the window's chat), and the one
// open on Alfred's page. They're the same thread when it's the same conversation, so a question
// streaming in one shows in the other.
//
// The window's chat: a question from Inbox search, Ask about this email, or from any page (⌘K on the
// desktop, the phone's Alfred button), which carries what was on screen with its first question.
// A new question there replaces it in the window (the chat it held stays on Alfred's page). A
// follow-up continues it. Only × (or the card's Esc) closes it in the window; clearing the search
// doesn't.
//
// Where the window's chat shows: inline, where it was asked, while that place is on screen and
// claims it (Inbox search while it's active, the reader on that email). Anywhere else on the desktop
// it's in Alfred's window (AlfredWindow.tsx), at the right of the composer windows' row. The phone
// has no windows: there it waits as a pill above the tab bar that opens it in a full-screen sheet
// (PhoneAlfred.tsx). The window's title folds it to its bar and back, as a composer window's does;
// it opens unfolded each time it comes to the window. While Alfred's page shows, the page claims
// every chat, so the window steps aside; leaving the page brings the window back on the chat last
// read there.
//
// A question in flight lands in its own chat wherever the user has gone. It streams: each step of
// Alfred's trail and his answer's words come as he writes them. Stop stops it on the server, and the
// answer comes back as a stopped turn, kept with its trail and any words written; the question
// doesn't go back to the field. An answer to a chat since closed here is dropped (the server keeps
// it all the same).
//
// A reload: the tab keeps the window's chat's id and origin (sessionStorage), and boot reads it back
// from the server, with no model call. The card shows at once, a skeleton holding its place until
// the read lands. One the server no longer has closes quietly. An archived chat is read-only: its
// field is disabled, and a follow-up the server refuses as archived says so.
import {ASK_PAGES} from '@setpoint/shared';
import type {AnswerOut, AskContext, AskStep, ConversationOut} from '@setpoint/shared';
import {useLayoutEffect, useSyncExternalStore} from 'react';
import {ApiFailure, getCached} from '../../api/client.ts';
import {alfredConversation, askAlfred as sendQuestion, conversationPath, stopAlfred as sendStop} from '../../api/search.ts';
import type {ShownFix} from '../../api/search.ts';
import {withStep} from '../../logic/search.ts';
import {showToast} from '../toast.ts';
import type {Alfred} from './state.ts';

const STORAGE_KEY = 'alfred.thread';

/** Where a thread was asked: Inbox search, Ask about this email, or a page (⌘K, the phone's button, Alfred's page) with what was on screen. */
export type AlfredOrigin = {kind: 'search'} | {kind: 'email'; id: number} | {kind: 'page'; context: AskContext};

/** The email a thread is about: Ask about this email's, or the one open where ⌘K asked. */
export const scopedEmail = (origin: AlfredOrigin): number | null =>
  origin.kind === 'email' ? origin.id : origin.kind === 'page' ? origin.context.email_id ?? null : null;

export interface AlfredThread {
  // This tab's own key for it, kept once the server gives it a conversation.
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
  // Stop was pressed: the question's answer comes back stopped.
  stopping: boolean;
  // The server's words for the last question that failed, and that question, for the field again.
  error: string | null;
  failed: string | null;
  conversation: number | null;
  // Being read back from the server (a reload, or opened on Alfred's page).
  restoring: boolean;
  // Archived: read-only, the field disabled.
  archived: boolean;
}

const threads = new Map<string, AlfredThread>();
// The window's chat, and the chat open on Alfred's page.
let windowKey: string | null = null;
let pageKey: string | null = null;
// Alfred's page on screen: it claims every chat.
let pageShown = 0;
let nextKey = 1;
// The places on screen that show the window's chat inline, by origin.
const claims = new Map<string, number>();
// Alfred's window folded to its title bar.
let minimized = false;

const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The window's chat, or null. */
const windowThread = () => (windowKey === null ? null : threads.get(windowKey) ?? null);

/** Puts a thread in (or, with `next` null, takes it out of this tab: the server keeps it). */
function put(key: string, next: AlfredThread | null) {
  if (next) threads.set(key, next);
  else {
    threads.delete(key);
    if (windowKey === key) {
      windowKey = null;
      minimized = false;
    }
    if (pageKey === key) pageKey = null;
  }
  notify();
}

/** Takes a thread out unless the window or the page still shows it. */
function dropUnlessShown(key: string | null) {
  if (key !== null && key !== windowKey && key !== pageKey) threads.delete(key);
}

// A page's thread is never shown inline: it's in the window or the phone's sheet.
const originKey = (origin: AlfredOrigin) => (origin.kind === 'email' ? `email:${origin.id}` : origin.kind);
const claimed = () => {
  const open = windowThread();
  return open !== null && (pageShown > 0 || (claims.get(originKey(open.origin)) ?? 0) > 0);
};
const fresh = (key: string, origin: AlfredOrigin): AlfredThread => ({
  key, origin, turns: [], waiting: null, asking: null, step: null, trail: [], words: null, stopping: false, error: null, failed: null, conversation: null, restoring: false, archived: false,
});
const newKey = () => `chat-${nextKey++}`;

/** The window's chat, or null. */
export const useAlfredThread = () => useSyncExternalStore(subscribe, windowThread);
/** Whether a place on screen shows the window's chat (inline, or Alfred's page). */
export const useAlfredClaimed = () => useSyncExternalStore(subscribe, claimed);
/** Whether the window's chat is in Alfred's window: open, and no place shows it. */
export const useAlfredWindowed = () => useSyncExternalStore(subscribe, () => windowThread() !== null && !claimed());
export const alfredThread = windowThread;
/** Whether the window's chat is in Alfred's window now, as the store has it. */
export const alfredWindowed = () => windowThread() !== null && !claimed();
/** Whether Alfred's window is folded to its title bar. */
export const useAlfredMinimized = () => useSyncExternalStore(subscribe, () => minimized);
/** A chat by its key, as it changes. */
export const useAlfredChat = (key: string | null) => useSyncExternalStore(subscribe, () => (key === null ? null : threads.get(key) ?? null));
/** The conversation the window's chat is, for All chats and the page's way in. */
export const windowConversation = () => windowThread()?.conversation ?? null;

/** Folds Alfred's window to its title bar, or brings it back. */
export function toggleAlfredMinimized() {
  minimized = !minimized;
  notify();
}

/** While mounted with an origin, this place shows the window's chat inline when it's that origin's. */
export function useClaim(origin: AlfredOrigin | null) {
  const key = origin ? originKey(origin) : null;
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
 * the window back on the chat last read there (one asked nothing yet is dropped), unfolded.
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
      if (read && (read.turns.length || read.waiting !== null || read.restoring)) {
        const was = windowKey;
        windowKey = read.key;
        minimized = false;
        if (read.conversation !== null) remember(read.conversation, read.origin);
        dropUnlessShown(was);
      } else {
        dropUnlessShown(left);
      }
      notify();
    };
  }, []);
}

// ---- The tab's copy (sessionStorage) ----

function remember(conversation: number, origin: AlfredOrigin) {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({conversation, origin}));
  } catch {
    // Without storage the thread just doesn't survive a reload.
  }
}

function forget() {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // As above.
  }
}

function remembered(): {conversation: number; origin: AlfredOrigin} | null {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null');
    if (!saved || typeof saved !== 'object') return null;
    const {conversation, origin} = saved as {conversation?: unknown; origin?: {kind?: unknown; id?: unknown; context?: {page?: unknown; email_id?: unknown}}};
    if (!Number.isSafeInteger(conversation) || !origin) return null;
    if (origin.kind === 'search') return {conversation: conversation as number, origin: {kind: 'search'}};
    if (origin.kind === 'email' && Number.isSafeInteger(origin.id)) return {conversation: conversation as number, origin: {kind: 'email', id: origin.id as number}};
    // A page's: only its page and open email matter once asked (the scope, and Back's page).
    const context = origin.context;
    if (origin.kind === 'page' && context && (ASK_PAGES as readonly unknown[]).includes(context.page)) {
      const email = Number.isSafeInteger(context.email_id) ? {email_id: context.email_id as number} : {};
      return {conversation: conversation as number, origin: {kind: 'page', context: {page: context.page as AskContext['page'], ...email}}};
    }
    return null;
  } catch {
    return null;
  }
}

/** A chat read back from the server into its thread. Gone (404), it closes here; otherwise (offline) it waits. */
function load(key: string, conversation: number, onGone: () => void) {
  const loaded = (out: ConversationOut) => {
    const now = threads.get(key);
    if (!now?.restoring) return;
    put(key, {...now, turns: out.turns, conversation: out.conversation_id, archived: out.archived_at !== null, restoring: false});
  };
  const cached = getCached<ConversationOut>(conversationPath(conversation));
  if (cached) return loaded(cached);
  alfredConversation(conversation).then(loaded, (failure: Error) => {
    if (!threads.get(key)?.restoring) return;
    if (failure instanceof ApiFailure && failure.status === 404) onGone();
    else put(key, null);
  });
}

/** At boot: the window's chat the tab had open, read back from the server. Gone, it closes quietly. */
export function restoreAlfred() {
  const saved = remembered();
  if (!saved) return;
  const key = newKey();
  windowKey = key;
  put(key, {...fresh(key, saved.origin), conversation: saved.conversation, restoring: true});
  load(key, saved.conversation, () => {
    forget();
    put(key, null);
  });
}

// ---- Alfred's page ----

/** The chat open on Alfred's page, as it changes. */
export const usePageChat = () => useSyncExternalStore(subscribe, () => (pageKey === null ? null : threads.get(pageKey) ?? null));

/** Opens a chat on Alfred's page: the thread already here for it (the window's, say), or read from the server. Its key. */
export function openChat(conversation: number): string {
  const had = [...threads.values()].find(one => one.conversation === conversation);
  const before = pageKey;
  if (had) {
    pageKey = had.key;
  } else {
    const key = newKey();
    pageKey = key;
    threads.set(key, {...fresh(key, {kind: 'page', context: {page: 'alfred'}}), conversation, restoring: true});
    load(key, conversation, () => put(key, null));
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

/** A chat archived or unarchived from its tools: read-only or not, wherever it shows. */
export function setChatArchived(conversation: number, archived: boolean) {
  for (const one of threads.values()) if (one.conversation === conversation) put(one.key, {...one, archived});
}

/** A chat deleted: it closes here, the window's too. */
export function dropChat(conversation: number) {
  for (const one of [...threads.values()]) {
    if (one.conversation !== conversation) continue;
    if (one.key === windowKey) forget();
    put(one.key, null);
  }
}

// ---- Asking ----

function send(key: string, question: string, anew: boolean, fix: ShownFix | null = null) {
  const thread = threads.get(key);
  const asked = question.trim();
  if (!thread || !asked || thread.restoring || thread.archived || (thread.waiting !== null && !anew)) return;
  const askId = `ask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const {origin} = thread;
  const conversation = anew ? null : thread.conversation;
  put(key, {...thread, waiting: asked, asking: askId, step: null, trail: [], words: null, stopping: false, error: null, failed: null});
  // What's heard while it streams belongs to this question only, while its chat is still here.
  const current = () => {
    const open = threads.get(key);
    return open?.asking === askId ? open : null;
  };
  // A thread's first question carries what was on screen where it was asked.
  const context = conversation === null && origin.kind === 'page' ? origin.context : null;
  sendQuestion(asked, {conversation, message: scopedEmail(origin), context, fix, ask: askId}, {
    step: step => {
      const open = current();
      if (open) put(key, {...open, step, trail: withStep(open.trail, step)});
    },
    words: text => {
      const open = current();
      if (open) put(key, {...open, words: text});
    },
  }).then(answer => {
    const open = current();
    if (!open) return;
    if (key === windowKey) remember(answer.conversation_id, origin);
    put(key, {...open, conversation: answer.conversation_id, turns: [...open.turns, answer], waiting: null, asking: null, step: null, words: null, stopping: false});
  }, (failure: Error) => {
    const open = current();
    if (!open) return;
    if (failure instanceof ApiFailure && failure.code === 'conversation_archived') {
      put(key, {...open, archived: true, waiting: null, asking: null, step: null, words: null, stopping: false});
      showToast('This chat is archived; unarchive it to ask more');
      return;
    }
    put(key, {...open, error: failure.message, failed: asked, waiting: null, asking: null, step: null, words: null, stopping: false});
  });
}

/** Stop: the question on its way in that chat (the window's by default) stops where it is, and comes back as a stopped turn. */
export function stopAlfred(key: string | null = windowKey) {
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

/** Opens a chat in the window at `origin`, in place of the one it held: empty (Ask about this email, the phone's button), or with a first question. */
export function startAlfred(origin: AlfredOrigin, question?: string) {
  forget();
  minimized = false;
  const was = windowKey;
  const key = newKey();
  windowKey = key;
  threads.set(key, fresh(key, origin));
  dropUnlessShown(was);
  notify();
  if (question) send(key, question, true);
}

/** A follow-up in the window's chat (or the chat named), with the fix on screen when one is. */
export const askAlfred = (question: string, fix: ShownFix | null = null, key: string | null = windowKey) => {
  if (key !== null) send(key, question, false, fix);
};

/** Closes the window's chat: × or Esc. It stays on Alfred's page. */
export function closeAlfred() {
  if (windowKey === null) return;
  const key = windowKey;
  forget();
  windowKey = null;
  minimized = false;
  dropUnlessShown(key);
  notify();
}

/**
 * The thread as the Answer card takes it. Null, it's closed. `key` names a chat on Alfred's page,
 * whose first question starts it there rather than in the window, and which has no × to close.
 */
export function alfredOf(open: AlfredThread | null): Alfred {
  const onPage = open !== null && open.key !== windowKey;
  return {
    open: open !== null, loading: open?.restoring ?? false, turns: open?.turns ?? [], waiting: open?.waiting ?? null, step: open?.step ?? null, trail: open?.trail ?? [],
    words: open?.words ?? null, stopping: open?.stopping ?? false, readOnly: open?.archived ?? false,
    error: open?.error ?? null, failed: open?.failed ?? null,
    start: question => (onPage ? send(open.key, question ?? '', true) : startAlfred(open?.origin ?? {kind: 'search'}, question)),
    ask: (question, fix) => (open ? send(open.key, question, false, fix ?? null) : undefined),
    stop: () => stopAlfred(open?.key ?? null),
    close: onPage ? closePageChat : closeAlfred,
  };
}

/** For component tests: no chats, no claims, nothing remembered. */
export function resetAlfred() {
  threads.clear();
  windowKey = null;
  pageKey = null;
  pageShown = 0;
  minimized = false;
  claims.clear();
  forget();
  notify();
}
