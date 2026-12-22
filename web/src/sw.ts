// Setpoint's service worker, served as /sw.js with scope /. It keeps the app shell, so Setpoint
// opens at once and draws its frame offline, and it handles Web Push.
//
// The shell: a build prepends `self.SETPOINT_SHELL = {version, files}` (vite.config.ts), the built
// app's every file. Installing keeps them in a cache named by that version. Routes follow
// logic/workerRoute.ts: /api goes to the network (by static routing where the browser has it), and
// the app's files and pages come from the cache, every page being index.html. A new version
// installs and waits, so it takes over on the next fresh launch, once no window of the old one is
// left, and the old one's cache stays until then. A page moving to a new release (api/release.ts)
// asks it to take over sooner, or its reload would draw the old one again. Activating deletes
// the other versions' caches. Sign-out deletes them all (api/auth.ts); the next launch's page then
// fills the cache again. In development (Vite) there's no shell: it caches nothing, deletes what a
// built run left, and every request goes to the network as before.
//
// Push: the server sends Declarative Web Push ({web_push: 8030, notification: {title, body, navigate}}).
// iOS 18.4 and later shows those itself without waking this worker. `push` here is for browsers
// that don't (Chrome, Firefox, older Safari): it shows the same notification. A tap opens its
// `navigate` link in an open Setpoint window, or a new one. Each message carries `app_badge`, the
// Inbox's unread count: iOS sets the icon's number from it, and `push` here sets it too.
//
// It's bundled to one classic script (vite.config.ts). The web's tsconfig has the DOM library, not
// WebWorker's (the two conflict), so the worker's own types are declared here.
import type {TakeOver} from './logic/release.ts';
import {WORKER_ROUTES, workerRoute} from './logic/workerRoute.ts';

interface PushMessageLike {
  json(): unknown;
}
interface ExtendableEventLike extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface PushEventLike extends ExtendableEventLike {
  data: PushMessageLike | null;
}
interface WindowClientLike {
  url: string;
  focus(): Promise<WindowClientLike>;
  postMessage(message: unknown): void;
}
interface NotificationClickEventLike extends ExtendableEventLike {
  notification: Notification;
}
interface InstallEventLike extends ExtendableEventLike {
  addRoutes?(routes: readonly unknown[]): Promise<void>;
}
interface FetchEventLike extends ExtendableEventLike {
  request: Request;
  respondWith(response: Promise<Response>): void;
}
interface WorkerScope {
  SETPOINT_SHELL?: {version: string; files: string[]};
  location: Location;
  navigator: {setAppBadge?: (count: number) => Promise<void>; clearAppBadge?: () => Promise<void>};
  registration: ServiceWorkerRegistration;
  clients: {
    matchAll(options: {type: 'window'; includeUncontrolled: boolean}): Promise<WindowClientLike[]>;
    openWindow(url: string): Promise<WindowClientLike | null>;
  };
  addEventListener(type: 'install' | 'activate', listener: (event: InstallEventLike) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEventLike) => void): void;
  skipWaiting(): Promise<void>;
  addEventListener(type: 'message', listener: (event: ExtendableEventLike & {data: unknown}) => void): void;
  addEventListener(type: 'push', listener: (event: PushEventLike) => void): void;
  addEventListener(type: 'notificationclick', listener: (event: NotificationClickEventLike) => void): void;
}

const worker = self as unknown as WorkerScope;

// ---- The app shell ----

const SHELL_PREFIX = 'setpoint-shell-';
const shell = worker.SETPOINT_SHELL ?? null;
const shellName = shell ? SHELL_PREFIX + shell.version : null;
const INDEX = '/index.html';

/** Keeps the build's files in its cache: what installing does, and a page's launch after sign-out emptied it. */
async function fillShell(): Promise<void> {
  if (!shell || !shellName) return;
  const cache = await caches.open(shellName);
  // `reload` past the HTTP cache, so index.html and the icons are this version's.
  await cache.addAll(shell.files.map(file => new Request(file, {cache: 'reload'})));
}

worker.addEventListener('install', event => {
  event.waitUntil((async () => {
    // Where static routing isn't, or refuses these, the fetch handler routes the same.
    try {
      await event.addRoutes?.(WORKER_ROUTES);
    } catch {
      // The fetch handler has it.
    }
    await fillShell();
  })());
});

worker.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith(SHELL_PREFIX) && name !== shellName) await caches.delete(name);
  })());
});

worker.addEventListener('message', event => {
  if ((event.data as Partial<TakeOver> | null)?.type === 'take-over') event.waitUntil(worker.skipWaiting());
});

/** The page or file from this version's cache, else the network. A page whose cache is gone has it filled again meanwhile. */
async function fromShell(event: FetchEventLike, cacheName: string): Promise<Response> {
  const page = event.request.mode === 'navigate';
  // `match` with a name, not `open`: it never makes an empty cache sign-out would leave behind.
  const kept = await caches.match(page ? INDEX : event.request, {cacheName});
  if (kept) return kept;
  if (page) event.waitUntil(fillShell().catch(() => {}));
  // eslint-disable-next-line no-restricted-globals -- the page's own request, passed on as it was
  return fetch(event.request);
}

worker.addEventListener('fetch', event => {
  if (!shellName) return;
  const url = new URL(event.request.url);
  const route = workerRoute({pathname: url.pathname, method: event.request.method, sameOrigin: url.origin === worker.location.origin});
  // `worker` (the reader's frame page) goes to the network for now, like `network`.
  if (route !== 'shell') return;
  event.respondWith(fromShell(event, shellName));
});

// ---- Push ----

/** The declarative message's notification, or null when it isn't one. */
function declarative(data: unknown): {title: string; body: string; navigate: string} | null {
  if (typeof data !== 'object' || data === null) return null;
  const notification = (data as {notification?: unknown}).notification;
  if (typeof notification !== 'object' || notification === null) return null;
  const {title, body, navigate} = notification as Record<string, unknown>;
  if (typeof title !== 'string' || typeof navigate !== 'string') return null;
  return {title, body: typeof body === 'string' ? body : '', navigate};
}

/** The message's app badge, at the top or in its notification, or null without one. */
function appBadge(data: unknown): number | null {
  if (typeof data !== 'object' || data === null) return null;
  const top = (data as {app_badge?: unknown}).app_badge;
  const inside = ((data as {notification?: unknown}).notification as {app_badge?: unknown} | null | undefined)?.app_badge;
  const badge = typeof top === 'number' ? top : inside;
  return typeof badge === 'number' && Number.isInteger(badge) && badge >= 0 ? badge : null;
}

/** Sets the icon's number, or clears it at 0. A browser that refuses it still shows the notification. */
async function setBadge(badge: number | null): Promise<void> {
  if (badge === null) return;
  try {
    await (badge > 0 ? worker.navigator.setAppBadge?.(badge) : worker.navigator.clearAppBadge?.());
  } catch {
    // No number, and the notification shows all the same.
  }
}

worker.addEventListener('push', event => {
  let data: unknown = null;
  try {
    data = event.data?.json() ?? null;
  } catch {
    // Not JSON: shown as Setpoint's own, opening the app.
  }
  const message = declarative(data) ?? {title: 'Setpoint', body: '', navigate: '/'};
  event.waitUntil(Promise.all([
    setBadge(appBadge(data)),
    worker.registration.showNotification(message.title, {body: message.body, lang: 'en', data: {navigate: message.navigate}}),
  ]));
});

worker.addEventListener('notificationclick', event => {
  event.notification.close();
  const wanted = (event.notification.data as {navigate?: unknown} | null)?.navigate;
  const url = new URL(typeof wanted === 'string' ? wanted : '/', worker.location.origin);
  // Only Setpoint's own pages: a link elsewhere opens the app's root.
  const target = url.origin === worker.location.origin ? url.href : new URL('/', worker.location.origin).href;
  event.waitUntil((async () => {
    const open = await worker.clients.matchAll({type: 'window', includeUncontrolled: true});
    const client = open.find(each => new URL(each.url).origin === worker.location.origin);
    if (!client) {
      await worker.clients.openWindow(target);
      return;
    }
    // The page routes it itself (app/router.ts), without loading again.
    await client.focus();
    client.postMessage({type: 'navigate', url: target});
  })());
});
