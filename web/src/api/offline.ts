// What this device keeps for reading Setpoint offline (logic/offline.ts says what): one IndexedDB
// database of answers, each with the moment it was kept, by the server's clock. client.ts keeps an
// answer of a kept path that arrives while it's on screen, and serves the kept one when Setpoint
// can't be reached. The calendar is one answer for its window (keepCalendarWindow), which a range
// asked offline is answered from.
//
// The reader's frame pages are kept here too, in their own cache (BODY_CACHE), each stamped with when
// it was kept: the frame keeps the page it shows (keepBody), and offline it shows that copy from a
// blob: URL (keptBodyUrl). The service worker can't: a navigation into a sandboxed frame with no
// origin of its own never reaches it. The blob takes the app's policy, which lets the measuring
// script run by its hash, so the copy sizes itself as the page does. Its remote images don't load.
//
// An online launch prunes it: emails and frame pages opened more than 14 days ago. Signing out
// deletes it all (dropKept). A 401 deletes the answers and pages but keeps the changes waiting to be
// sent (dropAnswers), which go once the user signs in again. Until the next sign-in no answer is
// written, so a load that lands after sign-out can't bring mail back.
//
// The same database keeps those changes (api/queue.ts), in their own store, in order.
import type {ItemsOut, MeOut, WeatherDayOut} from '@setpoint/shared';
import type {QueuedChange} from '../logic/queue.ts';
import {calendarWindow, itemsWithin, keptKind, keptStays, rangeOf, weatherWithin} from '../logic/offline.ts';

const DATABASE = 'setpoint-offline';
const STORE = 'answers';
// The changes made offline, waiting to be sent, by their place in the queue.
const CHANGES = 'changes';
/** The reader's frame pages, kept. */
const BODY_CACHE = 'setpoint-bodies';
const KEPT_AT = 'X-Setpoint-Kept';

const ITEMS_WINDOW = 'window:/items';
const WEATHER_WINDOW = 'window:/weather';
const ME = '/me';

interface Record {
  path: string;
  data: unknown;
  // When it was kept, by the server's clock.
  at: number;
  // For /me: the server's clock minus the browser's then, so a launch from it keeps the server's time.
  offset?: number;
}

// Whether answers are kept now: from signing in to signing out.
let keeping = true;
let opening: Promise<IDBDatabase | null> | null = null;

const available = () => typeof indexedDB !== 'undefined';

function open(): Promise<IDBDatabase | null> {
  if (!available()) return Promise.resolve(null);
  opening ??= new Promise(resolve => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DATABASE, 2);
    } catch {
      return resolve(null);
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, {keyPath: 'path'});
      if (!db.objectStoreNames.contains(CHANGES)) db.createObjectStore(CHANGES, {keyPath: 'seq'});
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab signing out deletes it: let go, so its delete goes ahead.
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
  return opening;
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void, name = STORE): Promise<T | undefined> {
  const db = await open();
  if (!db) return undefined;
  return new Promise(resolve => {
    try {
      const transaction = db.transaction(name, mode);
      const request = work(transaction.objectStore(name));
      transaction.oncomplete = () => resolve(request ? request.result : undefined);
      transaction.onerror = () => resolve(undefined);
      transaction.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

const put = (record: Record) => (keeping ? run('readwrite', store => void store.put(record)) : Promise.resolve(undefined));
const read = (path: string) => run<Record | undefined>('readonly', store => store.get(path));
const readAll = () => run<Record[]>('readonly', store => store.getAll());

/** Keeps an answer of a kept path (the window's ranges are kept by keepCalendarWindow instead). */
export function keepAnswer(path: string, data: unknown, now: number): void {
  const kind = keptKind(path);
  if (kind === 'frame' || kind === 'email') void put({path, data, at: now});
}

/** Keeps /api/me, with the clock's offset, for a launch that can't reach Setpoint. */
export const keepMe = (me: MeOut, offset: number, now: number) => void put({path: ME, data: me, at: now, offset});

/** The kept /api/me, with its offset and when it was kept, or null. */
export async function keptMe(): Promise<{me: MeOut; offset: number; at: number} | null> {
  const record = await read(ME);
  return record ? {me: record.data as MeOut, offset: record.offset ?? 0, at: record.at} : null;
}

/** When Setpoint last answered something kept: what the offline pill says on a launch from kept answers. */
export async function lastKept(): Promise<number | null> {
  const records = await readAll() ?? [];
  return records.length ? Math.max(...records.map(record => record.at)) : null;
}

/** Keeps the calendar's window and its weather. */
export function keepCalendarWindow(items: ItemsOut, weather: WeatherDayOut[], now: number): void {
  void put({path: ITEMS_WINDOW, data: items, at: now});
  void put({path: WEATHER_WINDOW, data: {from: items.from, to: items.to, days: weather}, at: now});
}

/** The kept answer for `path`, from the window for a calendar range, or undefined. */
export async function keptAnswer(path: string, timeZone: string): Promise<unknown> {
  const kind = keptKind(path);
  if (!kind) return undefined;
  if (kind !== 'calendar') return (await read(path))?.data;
  const range = rangeOf(path)!;
  if (path.startsWith('/items?')) {
    const window = (await read(ITEMS_WINDOW))?.data as ItemsOut | undefined;
    return (window && itemsWithin(window, range.from, range.to, timeZone)) ?? undefined;
  }
  const window = (await read(WEATHER_WINDOW))?.data as {from: string; to: string; days: WeatherDayOut[]} | undefined;
  return (window && weatherWithin(window, range.from, range.to)) ?? undefined;
}

/** The window to keep for `today`: its /items and /weather paths. */
export function calendarWindowPaths(today: string) {
  const {from, to} = calendarWindow(today);
  return {items: `/items?from=${from}&to=${to}`, weather: `/weather?from=${from}&to=${to}`};
}

/** At an online launch: drops emails and frame pages opened more than 14 days ago. */
export async function pruneKept(now: number): Promise<void> {
  const records = await readAll();
  if (!records) return;
  const old = records.filter(record => keptKind(record.path) === 'email' && !keptStays('email', record.at, now));
  if (old.length) await run('readwrite', store => void old.forEach(record => store.delete(record.path)));
  if (!('caches' in globalThis)) return;
  try {
    // `has` first, so pruning never makes the cache it prunes.
    if (!await caches.has(BODY_CACHE)) return;
    const bodies = await caches.open(BODY_CACHE);
    for (const request of await bodies.keys()) {
      const at = Number((await bodies.match(request))?.headers.get(KEPT_AT));
      if (!keptStays('email', at || 0, now)) await bodies.delete(request);
    }
  } catch {
    // A browser that refuses storage here keeps none.
  }
}

/** Keeps the frame page at `src` (its query as the reader asked), as of `now`, for reading it offline. */
export async function keepBody(src: string, now: number): Promise<void> {
  if (!keeping || !('caches' in globalThis)) return;
  try {
    // The browser keeps the page a while (its Cache-Control), so this is usually the frame's own copy.
    const response = await fetch(src, {headers: {Accept: 'text/html'}});
    if (!response.ok || !keeping) return;
    const html = await response.text();
    const bodies = await caches.open(BODY_CACHE);
    if (!keeping) return;
    await bodies.put(src, new Response(html, {headers: {'Content-Type': 'text/html; charset=utf-8', [KEPT_AT]: String(now)}}));
  } catch {
    // Not kept: offline, it says it isn't available.
  }
}

/**
 * The kept frame page for `src` as a blob: URL for the frame, or null when there's none: the one asked
 * for, else the same email's in another form (images shown or not, folded or not). The caller revokes it.
 */
export async function keptBodyUrl(src: string): Promise<string | null> {
  if (!('caches' in globalThis)) return null;
  try {
    if (!await caches.has(BODY_CACHE)) return null;
    const kept = await caches.match(src, {cacheName: BODY_CACHE}) ?? await caches.match(src, {cacheName: BODY_CACHE, ignoreSearch: true});
    return kept ? URL.createObjectURL(new Blob([await kept.text()], {type: 'text/html'})) : null;
  } catch {
    return null;
  }
}

/** Signed in: answers are kept again. */
export function startKeeping() {
  keeping = true;
}

/** The changes waiting to be sent, in order. */
export async function keptChanges(): Promise<QueuedChange[]> {
  if (!await hasDatabase()) return [];
  const changes = await run<QueuedChange[]>('readonly', store => store.getAll(), CHANGES) ?? [];
  return changes.sort((a, b) => a.seq - b.seq);
}

/** Keeps the queue as it is now, in place of what was kept. Kept while signed in or after a 401, and gone with sign-out. */
export const keepChanges = (changes: QueuedChange[]) => run('readwrite', store => {
  store.clear();
  for (const change of changes) store.put(change);
}, CHANGES);

async function hasDatabase(): Promise<boolean> {
  if (!available()) return false;
  if (opening) return true;
  try {
    return typeof indexedDB.databases !== 'function' || (await indexedDB.databases()).some(database => database.name === DATABASE);
  } catch {
    return true;
  }
}

/** The session gone (a 401): deletes every kept answer and frame page, and keeps none until the next sign-in. The changes waiting stay. */
export async function dropAnswers(): Promise<void> {
  keeping = false;
  await Promise.all([
    // A device that kept nothing gets no database for it.
    hasDatabase().then(has => (has ? run('readwrite', store => void store.clear()) : undefined)),
    'caches' in globalThis ? caches.delete(BODY_CACHE).catch(() => false) : undefined,
  ]);
}

/** Signing out: deletes every kept answer, frame page and waiting change, and keeps none until the next sign-in. */
export async function dropKept(): Promise<void> {
  keeping = false;
  const db = await opening;
  db?.close();
  opening = null;
  await Promise.all([
    available() ? new Promise<void>(resolve => {
      try {
        const request = indexedDB.deleteDatabase(DATABASE);
        request.onsuccess = request.onerror = request.onblocked = () => resolve();
      } catch {
        resolve();
      }
    }) : undefined,
    'caches' in globalThis ? caches.delete(BODY_CACHE).catch(() => false) : undefined,
  ]);
}

/**
 * In the installed app, asks once per launch, silently, that this storage isn't evicted. The home
 * screen app has its own 7-day counter, so normal use keeps it either way.
 */
export function askToPersist(): void {
  const standalone = (navigator as {standalone?: boolean}).standalone === true;
  if (!standalone || !navigator.storage?.persist) return;
  void navigator.storage.persisted().then(already => (already ? true : navigator.storage.persist())).catch(() => {});
}
