// Setpoint's service worker, served as /sw.js with scope /. It handles only Web Push: no fetch, so
// every request goes to the network as before.
//
// The server sends Declarative Web Push ({web_push: 8030, notification: {title, body, navigate}}).
// iOS 18.4 and later shows those itself without waking this worker. `push` here is for browsers
// that don't (Chrome, Firefox, older Safari): it shows the same notification. A tap opens its
// `navigate` link in an open Setpoint window, or a new one. Each message carries `app_badge`, the
// Inbox's unread count: iOS sets the icon's number from it, and `push` here sets it too.
//
// It's a classic script with no imports. The web's tsconfig has the DOM library, not WebWorker's
// (the two conflict), so the worker's own types are declared here.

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
interface WorkerScope {
  location: Location;
  navigator: {setAppBadge?: (count: number) => Promise<void>; clearAppBadge?: () => Promise<void>};
  registration: ServiceWorkerRegistration;
  clients: {
    matchAll(options: {type: 'window'; includeUncontrolled: boolean}): Promise<WindowClientLike[]>;
    openWindow(url: string): Promise<WindowClientLike | null>;
  };
  addEventListener(type: 'push', listener: (event: PushEventLike) => void): void;
  addEventListener(type: 'notificationclick', listener: (event: NotificationClickEventLike) => void): void;
}

const worker = self as unknown as WorkerScope;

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
