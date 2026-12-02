// Setpoint's JSON API, with a small shared cache. A view shows what it last fetched at once and
// refreshes behind it: on mount, on focus and when a live event names it (live.ts). A write's
// answer, or its at-once effect (opening an email drops the counts), goes into the cache straight
// away. While Setpoint is offline a few changes are kept and sent once it's back (api/queue.ts), and
// every answer shows them meanwhile. A 401 means the session is gone, and the sign-in card takes over (auth.ts), unless this
// browser has replaced the session meanwhile. This folder is the only place that talks to the
// server (the lint enforces it).
import type {ApiError} from '@setpoint/shared';
import {useEffect, useSyncExternalStore} from 'react';
import {keepAnswer, keptAnswer} from './offline.ts';

export class ApiFailure extends Error {
  // 0 when the server couldn't be reached.
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let unauthorized: () => Promise<boolean> = async () => false;

/** What a 401 does: auth.ts asks whether this browser is still signed in, and shows the sign-in card if it isn't. */
export function onUnauthorized(handler: () => Promise<boolean>) {
  unauthorized = handler;
}

// Why changes are refused for now (offline: live.ts), or null. Read, Done, pin, snooze and a task's
// check are kept instead and sent once Setpoint is back (api/queue.ts); every other change is refused.
let refusal: string | null = null;
/** Why changes are refused while offline. */
export const OFFLINE_REFUSAL = 'Setpoint is offline: changes wait until it’s back.';
export function refuseWrites(reason: string | null) {
  refusal = reason;
}

// The clock and zone kept answers are stamped and read by: the server's, from /api/me (auth.ts).
let offlineClock = {now: () => Date.now(), timeZone: () => 'America/Los_Angeles'};
export function setOfflineClock(clock: typeof offlineClock) {
  offlineClock = clock;
}

/** The queue's part (api/queue.ts): keeping a change, and showing what's kept on an answer. */
interface Queue {
  // The answer to show for a change it keeps, or null when it isn't one it keeps. `offline`: changes are refused now.
  keep: (method: string, path: string, body: unknown, offline: boolean) => Promise<unknown> | null;
  view: (path: string, data: unknown) => unknown;
  // Whether the queue shows on the path's answers.
  touches: (path: string) => boolean;
}
let queue: Queue = {keep: () => null, view: (_path, data) => data, touches: () => false};
export function attachQueue(part: Queue) {
  queue = part;
}

/** Setpoint itself didn't answer: no connection, or the proxy in front of it answering 5xx while it restarts. */
export const unreachable = (error: unknown) => error instanceof ApiFailure && (error.code === 'unreachable' || error.status >= 500);

/**
 * Shows the kept answer for `path` (api/offline.ts) when nothing is shown yet: Setpoint can't be
 * reached, so what was last seen stands in until it answers. True when there was one.
 */
async function fillFromKept(path: string, current: Entry): Promise<boolean> {
  if (current.data !== undefined) return false;
  const kept = await keptAnswer(path, offlineClock.timeZone());
  if (kept === undefined || current.data !== undefined) return false;
  current.raw = kept;
  current.data = queue.view(path, kept);
  current.text = JSON.stringify(current.data);
  current.error = undefined;
  return true;
}

/**
 * Offline, what the queue touches shows as last answered with the queue on it, so a change taken
 * back out of the queue (its Undo, a pair that cancelled) shows as it was. True when it did.
 */
function againFromRaw(path: string, current: Entry): boolean {
  if (current.raw === undefined || !queue.touches(path)) return false;
  const data = queue.view(path, current.raw);
  const text = JSON.stringify(data);
  if (text !== current.text) {
    current.data = data;
    current.text = text;
  }
  current.error = undefined;
  return true;
}

/** Shows the queue again on everything on screen it touches, as last answered: the queue has changed, or been read at launch. */
export function viewAgain() {
  for (const [path, current] of cache) {
    if (current.raw === undefined || !queue.touches(path) || current.loading) continue;
    const data = queue.view(path, current.raw);
    const text = JSON.stringify(data);
    if (text === current.text) continue;
    current.data = data;
    current.text = text;
    current.snapshot = {data, error: current.error};
  }
  notify();
}

// Writes made since a load began can't be in its answer, so a load only stands if none came after.
let writes = 0;

interface RequestOptions {
  quiet401?: boolean;
  keepalive?: boolean;
  // An answer no longer wanted: its fetch stops, and it fails as an unreachable server does.
  signal?: AbortSignal;
}

async function request<T>(method: string, path: string, body?: unknown, {quiet401 = false, keepalive = false, signal}: RequestOptions = {}, again = false): Promise<T> {
  let response: Response;
  let json: unknown;
  try {
    response = await fetch(`/api${path}`, {
      method,
      // A file (an .ics) goes as its own bytes, in its own type.
      headers: {Accept: 'application/json', ...(body === undefined ? {} : {'Content-Type': body instanceof Blob ? body.type || 'application/octet-stream' : 'application/json'})},
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
      // A change sent as the page goes away (a delete still waiting out its Undo) outlives it.
      keepalive,
      signal,
    });
    json = response.status === 204 ? undefined : await response.json().catch(() => undefined);
  } catch {
    throw new ApiFailure(0, 'unreachable', 'Can’t reach Setpoint');
  }
  // A change in Settings › Security ends every session and answers with a new one. A request that
  // left under the old one and reached the server after the change is refused, though this browser
  // is still signed in. Then it's asked once more, under the new one.
  if (response.status === 401 && !quiet401 && !again && await unauthorized()) return request<T>(method, path, body, {quiet401, keepalive, signal}, true);
  if (!response.ok) {
    const error = (json as ApiError | undefined)?.error;
    throw new ApiFailure(response.status, error?.code ?? 'http_error', error?.message ?? response.statusText, error?.details);
  }
  return json as T;
}

export const getJson = <T>(path: string, options?: {quiet401?: boolean}) => request<T>('GET', path, undefined, options);

export async function sendJson<T>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown, options?: RequestOptions): Promise<T> {
  // One the queue keeps, offline or behind changes still waiting, answers at once and goes later.
  const kept = queue.keep(method, path, body, refusal !== null);
  if (kept) return kept as Promise<T>;
  if (refusal) throw new ApiFailure(0, 'offline', refusal);
  return sendNow<T>(method, path, body, options);
}

/**
 * POSTs `body` and hears the server-sent events it answers with, each event's JSON in turn, until
 * the stream ends. Refused before it streams, it fails as a JSON request does (offline, a 401 asked
 * again once under a new session, the server's code and words).
 */
export async function streamJson<E>(path: string, body: unknown, onEvent: (event: E) => void, again = false): Promise<void> {
  if (refusal) throw new ApiFailure(0, 'offline', refusal);
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {method: 'POST', headers: {Accept: 'text/event-stream', 'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  } catch {
    throw new ApiFailure(0, 'unreachable', 'Can’t reach Setpoint');
  }
  if (response.status === 401 && !again && await unauthorized()) return streamJson(path, body, onEvent, true);
  if (!response.ok || !response.body) {
    const error = ((await response.json().catch(() => undefined)) as ApiError | undefined)?.error;
    throw new ApiFailure(response.status, error?.code ?? 'http_error', error?.message ?? response.statusText, error?.details);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    let read: ReadableStreamReadResult<string>;
    try {
      read = await reader.read();
    } catch {
      throw new ApiFailure(0, 'unreachable', 'Lost Setpoint while it answered');
    }
    if (read.value) buffer += read.value;
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const data = buffer.slice(0, end).split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, '')).join('\n');
      buffer = buffer.slice(end + 2);
      if (data) onEvent(JSON.parse(data) as E);
    }
    if (read.done) return;
  }
}

/** Sends a change now, offline or not: the queue's, as it sends what it kept. */
export async function sendNow<T>(method: string, path: string, body?: unknown, options?: RequestOptions): Promise<T> {
  writes += 1;
  try {
    return await request<T>(method, path, body, options);
  } finally {
    writes += 1;
  }
}

interface Entry {
  data?: unknown;
  error?: Error;
  loading?: Promise<void>;
  // A load queued behind the one in flight, for a change made after that one began.
  again?: Promise<void>;
  // Bumped by setCached, so a load that began earlier doesn't overwrite what a write showed.
  version: number;
  // The last answer's JSON, so an answer the same as it draws nothing again. A write clears it.
  text?: string;
  // The last answer as the server gave it (or as it was kept), before the queue shows on it.
  raw?: unknown;
  snapshot: {data?: unknown; error?: Error};
}

const cache = new Map<string, Entry>();
const listeners = new Set<() => void>();
const mounted = new Map<string, number>();
const notify = () => listeners.forEach(listener => listener());

function entry(path: string): Entry {
  let found = cache.get(path);
  if (!found) {
    found = {snapshot: {}, version: 0};
    cache.set(path, found);
  }
  return found;
}

/** Loads `path`; a load already in flight that began before a later write loads once more after it. */
export function refresh(path: string): Promise<void> {
  const current = entry(path);
  if (current.loading) {
    current.again ??= current.loading.then(() => {
      current.again = undefined;
      return refresh(path);
    });
    return current.again;
  }
  const version = current.version;
  const writesAtStart = writes;
  const heldAtStart = isHeld(path);
  // An answer the same as the last keeps what's shown as it is, so nothing that shows it draws again.
  let same = false;
  // Already offline: the kept answer shows at once, rather than after a fetch that may hang a while.
  if (refusal && current.data === undefined) {
    void fillFromKept(path, current).then(filled => {
      if (!filled) return;
      current.snapshot = {data: current.data};
      notify();
    });
  }
  current.loading = getJson<unknown>(path).then(
    answer => {
      if (current.version !== version) return;
      // An answer asked or given while a change to it is on its way may be from before that change.
      // What's shown stays, and the hold's end loads it again.
      if ((heldAtStart || isHeld(path)) && current.data !== undefined) {
        if (!isHeld(path)) queueMicrotask(() => void refresh(path));
        return;
      }
      // A write went out meanwhile, so this answer may be from before it: load again.
      if (writes !== writesAtStart) queueMicrotask(() => void refresh(path));
      // What's on screen is kept for reading offline, as of now, as the server answered. A prefetch
      // isn't: it was never seen.
      if (mounted.has(path)) keepAnswer(path, answer, offlineClock.now());
      // Changes still waiting to be sent show on it.
      current.raw = answer;
      const data = queue.view(path, answer);
      const text = JSON.stringify(data);
      same = text === current.text && current.error === undefined;
      if (same) return;
      current.data = data;
      current.text = text;
      current.error = undefined;
    },
    async (error: Error) => {
      // No connection, or a 5xx while the live stream is down too (a restart). A 5xx with the stream
      // up is Setpoint answering that something went wrong, and says so.
      const offline = error instanceof ApiFailure && (error.code === 'unreachable' || (refusal !== null && unreachable(error)));
      if (offline && refusal !== null && againFromRaw(path, current)) return;
      if (offline && await fillFromKept(path, current)) return;
      current.error = error;
    },
  ).finally(() => {
    current.loading = undefined;
    if (same) return;
    current.snapshot = {data: current.data, error: current.error};
    notify();
  });
  return current.loading;
}

// Paths whose answers wait while a change to them is on its way (the pin's lists and email),
// by prefix, each with how many holds it has.
const holds = new Map<string, number>();
const isHeld = (path: string) => [...holds.keys()].some(prefix => path === prefix || path.startsWith(`${prefix}?`) || path.startsWith(`${prefix}/`));

/**
 * Holds the answers of the paths under `prefixes` until the returned release. An answer that lands
 * or was asked meanwhile doesn't replace what's shown. The release loads the ones on screen again.
 * It is for a run of changes whose at-once effect a refresh between them would undo (a pin, then an
 * unpin before it's answered).
 */
export function holdLoads(prefixes: string[]): () => void {
  for (const prefix of prefixes) holds.set(prefix, (holds.get(prefix) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const prefix of prefixes) {
      const left = (holds.get(prefix) ?? 1) - 1;
      if (left > 0) holds.set(prefix, left);
      else holds.delete(prefix);
    }
    for (const prefix of prefixes) for (const path of cachedPaths(prefix)) if (!isHeld(path)) refreshIfShown(path);
  };
}

/**
 * Loads `path` ahead of the view that shows it (Settings' pages, as Settings opens). It loads only a
 * path that has no answer and isn't on its way, so it never asks twice.
 */
export function prefetch(path: string) {
  const found = cache.get(path);
  if (found && (found.loading || found.data !== undefined)) return;
  void refresh(path);
}

/** The resources on screen. */
export const mountedPaths = () => [...mounted.keys()];

// A resource that leaves the screen keeps its last answer, so going back to it (an email read
// earlier, a story, a job) shows it at once while it refreshes, as it does when it mounts. Past this
// many, the one longest off screen is forgotten. Oldest first.
export const KEPT_OFF_SCREEN = 60;
const offScreen = new Set<string>();

function forget(path: string) {
  cache.delete(path);
  offScreen.delete(path);
}

/** Refreshes a resource on screen. One off screen, which a change has made wrong, is forgotten, so it loads fresh when it shows. */
export function refreshIfShown(path: string) {
  if (mounted.has(path)) void refresh(path);
  else forget(path);
}

/**
 * Refreshes everything on screen (focus, a resync, signing in again). What's off screen keeps its
 * answer, which may be from before. It refreshes when it shows again.
 */
export function refreshAll() {
  for (const path of mounted.keys()) void refresh(path);
}

/** Forgets every answer, after signing out. */
export function clearCache() {
  cache.clear();
  offScreen.clear();
  notify();
}

/** What `path` last answered, or what a write put there. */
export const getCached = <T>(path: string) => cache.get(path)?.data as T | undefined;

/** The load of `path` on its way, if one is. It resolves once its answer is in the cache. */
export const loadingOf = (path: string): Promise<void> | undefined => cache.get(path)?.loading;

/** Shows a write's answer or at-once effect now. */
export function setCached(path: string, data: unknown) {
  const current = entry(path);
  current.version += 1;
  current.data = data;
  current.text = undefined;
  current.error = undefined;
  current.snapshot = {data};
  notify();
}

/**
 * Shows a write's answer that is `path`'s own answer, as a load would give it (an email's opening).
 * On screen, it's kept for reading offline as a load's is: the load it overtakes is dropped unkept.
 */
export function setAnswered(path: string, answer: unknown) {
  if (mounted.has(path)) keepAnswer(path, answer, offlineClock.now());
  setCached(path, answer);
}

/** Changes what `path` shows now, if it has loaded. */
export function updateCached<T>(path: string, change: (data: T) => T) {
  const data = getCached<T>(path);
  if (data !== undefined) setCached(path, change(data));
}

/** Every loaded path that starts with `prefix`. */
export const cachedPaths = (prefix: string) => [...cache.keys()].filter(path => path === prefix || path.startsWith(`${prefix}?`) || path.startsWith(`${prefix}/`));

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function mountResource(path: string): () => void {
  const shown = mounted.has(path);
  mounted.set(path, (mounted.get(path) ?? 0) + 1);
  offScreen.delete(path);
  if (!shown) void refresh(path);
  return () => {
    const count = (mounted.get(path) ?? 1) - 1;
    if (count) return void mounted.set(path, count);
    mounted.delete(path);
    offScreen.add(path);
    for (const oldest of offScreen) {
      if (offScreen.size <= KEPT_OFF_SCREEN) break;
      forget(oldest);
    }
  };
}

const EMPTY = {};

/** The latest answer for `path` (undefined until the first), refreshed while it's on screen. */
export function useResource<T>(path: string | null): {data: T | undefined; error: Error | undefined} {
  const read = () => (path ? entry(path).snapshot : EMPTY);
  const snapshot = useSyncExternalStore(subscribe, read, read);
  useEffect(() => (path ? mountResource(path) : undefined), [path]);
  return snapshot as {data: T | undefined; error: Error | undefined};
}

// useResources' last answer per list of paths, so it hands React the same array until one changes.
const lists = new Map<string, {snapshots: Entry['snapshot'][]; data: unknown[]}>();

/** The latest answers for several paths at once (All's pages), each refreshed while on screen. */
export function useResources<T>(paths: string[]): (T | undefined)[] {
  const key = paths.join('\n');
  const read = () => {
    const snapshots = paths.map(path => entry(path).snapshot);
    const last = lists.get(key);
    if (last && last.snapshots.every((snapshot, index) => snapshot === snapshots[index])) return last.data;
    const data = snapshots.map(snapshot => snapshot.data);
    lists.set(key, {snapshots, data});
    return data;
  };
  const data = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    const unmount = key ? key.split('\n').map(mountResource) : [];
    return () => {
      // Let go once the next list is mounted, so a path in both stays on screen, its answer kept: a
      // longer list (the phone's agenda loading on) never drops what it already shows.
      queueMicrotask(() => unmount.forEach(done => done()));
      lists.delete(key);
    };
  }, [key]);
  return data as (T | undefined)[];
}

if (typeof window !== 'undefined') window.addEventListener('focus', refreshAll);

/**
 * The server refuses with `command_pending` a command on an email or an item while its last one
 * still waits for the provider (opening it, then Trash at once, or Undo while Trash or Complete is
 * on its way). A delete is refused only while that change's request is in flight. The command is
 * sent again once that one settles, for up to ten seconds.
 */
export async function afterPending<T>(send: () => Promise<T>, waitMs = 10_000): Promise<T> {
  const ends = Date.now() + waitMs;
  for (;;) {
    try {
      return await send();
    } catch (error) {
      if (!(error instanceof ApiFailure && error.code === 'command_pending') || Date.now() > ends) throw error;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
}
