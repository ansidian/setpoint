// Live updates: one Server-Sent Events stream, GET /api/events, while the user is signed in
// (shared/src/api/live.ts). Each event names what changed, and the app refetches only what it
// shows of that (logic/live.ts). `resync` refetches everything on screen. After a lost
// connection the page reconnects after a second with the last id. A stream that's refused (the
// server down, or the session gone) reconnects after a few seconds and asks whether it's still
// signed in.
//
// While the stream is down, Setpoint is offline. Read, Done, pin, snooze and a task's check are kept
// and sent once it's back (api/queue.ts); every other change is refused at once (client.ts). If the stream is still down after a 2 s grace, the pill says since when and the page
// dims but stays readable. The grace means a laptop waking or a Wi-Fi handoff never cries wolf.
// Retry now reconnects at once, and so does the page being shown again.
//
// A launch drawn from kept answers (auth.ts, api/offline.ts) is offline from the start, and its pill
// says when Setpoint last answered: at once with the browser's network down, else after the grace,
// which a launch whose first ask was lost (a phone just woken) gets back inside (Root asks again).
import {LIVE_EVENT_TYPES, OFFLINE_GRACE_MS, STREAM_RETRY_MS} from '@setpoint/shared';
import type {LiveEvent, ReadyOut} from '@setpoint/shared';
import {useSyncExternalStore} from 'react';
import {pathsForEvent} from '../logic/live.ts';
import {keepCalendar, serverNow} from './auth.ts';
import {mountedPaths, OFFLINE_REFUSAL, refresh, refreshAll, refuseWrites} from './client.ts';
import {flushQueue} from './queue.ts';
import {noteServerBuild} from './release.ts';

/** How long a refused stream, or a launch that found Setpoint unreachable (Root), waits to try again. */
export const RECONNECT_MS = 5000;

let source: EventSource | null = null;
let lastId: string | null = null;
let timer: number | undefined;
let onRefused: () => void = () => {};

/** How long the stream may be down before the page says so (the contract's, which the server's retry stays under). */
export {OFFLINE_GRACE_MS};

/** Down since this moment (the server's clock), or null while the stream is up. Changes are refused meanwhile. */
let downSince: number | null = null;
/** The same moment once the grace has passed and the page says so, or null. */
let offlineSince: number | null = null;
let grace: number | undefined;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach(listener => listener());

/** The grace from now: still down at its end, the page says so. A hidden page's starts when it's shown. */
function startGrace() {
  window.clearTimeout(grace);
  if (document.visibilityState === 'hidden') return;
  grace = window.setTimeout(() => {
    offlineSince = downSince;
    tell();
  }, OFFLINE_GRACE_MS);
}

function setOffline(offline: boolean) {
  if (offline === (downSince !== null)) return;
  downSince = offline ? serverNow() : null;
  refuseWrites(offline ? OFFLINE_REFUSAL : null);
  window.clearTimeout(grace);
  if (offline) startGrace();
  else offlineSince = null;
  tell();
  // Back: whatever changed meanwhile shows, and the changes kept meanwhile go.
  if (!offline) {
    refreshAll();
    void flushQueue();
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Offline since this moment, once it's lasted the grace: the pill and the dim show it. */
export const useOfflineSince = () => useSyncExternalStore(subscribe, () => offlineSince);

/** Whether changes are refused now. They are from the moment the stream drops, before the pill shows. */
export const writesRefused = () => downSince !== null;
export const useDown = () => useSyncExternalStore(subscribe, writesRefused);

function connect() {
  timer = undefined;
  const stream = new EventSource(lastId ? `/api/events?last_event_id=${encodeURIComponent(lastId)}` : '/api/events');
  source = stream;
  const note = (event: MessageEvent) => {
    if (event.lastEventId) lastId = event.lastEventId;
  };
  stream.addEventListener('ready', event => {
    note(event);
    // Before what's on screen is read again, so a page older than the server says so first.
    noteServerBuild((JSON.parse(event.data as string) as Partial<ReadyOut>).build ?? null);
    setOffline(false);
    void keepCalendar();
  });
  for (const type of LIVE_EVENT_TYPES) {
    stream.addEventListener(type, event => {
      note(event);
      let live: LiveEvent;
      try {
        live = JSON.parse(event.data as string) as LiveEvent;
      } catch {
        return;
      }
      for (const path of pathsForEvent(live, mountedPaths())) void refresh(path);
    });
  }
  stream.addEventListener('resync', event => {
    note(event);
    refreshAll();
  });
  stream.onerror = () => {
    if (source !== stream) return;
    setOffline(true);
    // Turned away (the server down behind its proxy, or the session gone), or the connection lost.
    // A lost one the page tries again itself: the browser's own next try waits the server's `retry`
    // only on a stream that had been up, and longer on a fresh one.
    const refused = stream.readyState === EventSource.CLOSED;
    stream.close();
    source = null;
    if (refused) onRefused();
    timer = window.setTimeout(connect, refused ? RECONNECT_MS : STREAM_RETRY_MS);
  };
}

/**
 * Opens the stream. `refused` runs when it's turned away, to check the session. `offlineFrom`: the
 * app is drawn from kept answers, last seen at that moment, so it's offline until the stream is up.
 */
export function startLive(refused: () => void, offlineFrom: number | null = null) {
  onRefused = refused;
  if (offlineFrom !== null && downSince === null) {
    downSince = offlineFrom;
    refuseWrites(OFFLINE_REFUSAL);
    // The browser's network up, the launch's ask may be one lost connection (a phone just woken):
    // the grace, as for any drop. Down, the pill at once.
    if (navigator.onLine) startGrace();
    else offlineSince = offlineFrom;
    tell();
  }
  if (source || timer !== undefined) return;
  connect();
}

/** Closes the stream (signed out). Signing in again resumes from the last id. */
export function stopLive() {
  window.clearTimeout(timer);
  timer = undefined;
  source?.close();
  source = null;
  setOffline(false);
}

/** The offline pill's Retry now: a fresh connection now, rather than at the browser's next try. */
export function retryNow() {
  window.clearTimeout(timer);
  timer = undefined;
  source?.close();
  connect();
}

// The browser losing its network drops the stream at once (an open stream would otherwise hang until
// TCP gives up), and getting it back reconnects without waiting for the next try.
window.addEventListener('offline', () => {
  if (!source && timer === undefined) return;
  setOffline(true);
  retryNow();
});
window.addEventListener('online', () => {
  if (source || timer !== undefined) retryNow();
});

// A page shown again (the home-screen app reopened after hours suspended, a tab come back to) opens
// a fresh stream at once: its old one may have dropped meanwhile, and the browser's own next try
// comes later than the grace. The grace doesn't run while the page is hidden, where a suspended
// page's timer would come due the moment it wakes, and counts again from the return.
document.addEventListener('visibilitychange', () => {
  if (!source && timer === undefined) return;
  if (document.visibilityState === 'hidden') {
    window.clearTimeout(grace);
    return;
  }
  if (downSince !== null && offlineSince === null) startGrace();
  retryNow();
});
