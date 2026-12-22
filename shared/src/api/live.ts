// The typed live events: one Server-Sent Events stream at GET /api/events. Each event names what
// changed, so the web refetches only that: the rows of those emails and the counts, the items in
// view, the sources' health, or News's stories. Commands ride on the event of what they change.
import type {LiveEventType, NewsSection} from '../enums.ts';
import type {JobsLiveEvent} from '../jobs/api.ts';

export type LiveEvent =
  // `drafts`: drafts that were started, saved, sent, failed or discarded (the Drafts row and count).
  // `conversations`: emails whose conversation's own summary was written or failed (the reader's head).
  | {type: 'mail'; messages: number[]; accounts: number[]; commands: number[]; drafts?: number[]; conversations?: number[]}
  // `sets`: calendar sets were made, changed or deleted (the Calendars menu's left column, and new items' defaults).
  | {type: 'items'; items: number[]; calendars: number[]; commands: number[]; sets?: boolean}
  | {type: 'health'; sources: number[]}
  // News: `stories` changed in place (their dot, sources or summary: the page updates those rows
  // without reordering). `sections` gained, lost or re-ranked stories (the page holds its order
  // behind the "3 new · 1 updated" pill). `sources` are News sources whose health changed (Settings ›
  // News only: News sources never ride on `health`, which is the accounts' and calendar's). One
  // naming nothing means sorting's state changed (down, back, or the first run done): GET
  // /api/news/status again.
  | {type: 'news'; stories: number[]; sections: NewsSection[]; sources: number[]}
  // Alfred: chats whose turns, name or archive changed, and check-ins that were set, changed, run or
  // closed (his page, its sidebar count, and an open chat's lines).
  | {type: 'alfred'; conversations: number[]; check_ins: number[]}
  // Jobs: a module that can be removed whole. Its event is in shared/src/jobs/.
  | JobsLiveEvent;

// Compile-time check that the union covers LIVE_EVENT_TYPES exactly.
export type LiveEventCheck = [LiveEvent['type']] extends [LiveEventType] ? ([LiveEventType] extends [LiveEvent['type']] ? true : never) : never;

/**
 * The stream's own events, besides LiveEvent's types (each sent as the SSE `event` name with the
 * LiveEvent as JSON `data`, and an `id` to resume from with Last-Event-ID):
 * - `ready` starts each connection, with the id to resume from.
 * - `resync` means refetch everything (a reconnect after more than the server kept, a restart, or
 *   another process's write).
 * - `ping` every 25 s shows an open tab the stream still works.
 */
export const STREAM_EVENTS = ['ready', 'resync', 'ping'] as const;

/** How long the web lets the stream be down before it says Offline: a blip under this shows nothing. */
export const OFFLINE_GRACE_MS = 2000;
export interface ReadyOut {
  last_id: string;
  // The web app's build being served, from its page (BUILD_META), so an open page can tell it's of
  // another release; null when the server has no built page.
  build: string | null;
}

/** The page's `<meta>` holding its build: a hash of the web app's files, empty in development (web/vite.config.ts). */
export const BUILD_META = 'setpoint-build';

/**
 * How long a lost stream waits before it's tried again: the web's own wait, and the `retry` each
 * connection sends the browser. Under the grace with room for the new stream to answer, so one lost
 * connection shows nothing.
 */
export const STREAM_RETRY_MS = 1000;
