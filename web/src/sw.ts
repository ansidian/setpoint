// Setpoint's service worker, served as /sw.js with scope /. It handles only Web Push: no fetch, so
// every request goes to the network as before.
//
// The server sends Declarative Web Push ({web_push: 8030, notification: {title, body, navigate}}).
// iOS 18.4 and later shows those itself without waking this worker. `push` here is for browsers
// that don't (Chrome, Firefox, older Safari): it shows the same notification. A tap opens its
// `navigate` link in an open Setpoint window, or a new one.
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

worker.addEventListener('push', event => {
  let data: unknown = null;
  try {
    data = event.data?.json() ?? null;
  } catch {
    // Not JSON: shown as Setpoint's own, opening the app.
  }
  const message = declarative(data) ?? {title: 'Setpoint', body: '', navigate: '/'};
  event.waitUntil(worker.registration.showNotification(message.title, {body: message.body, lang: 'en', data: {navigate: message.navigate}}));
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
