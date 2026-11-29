// Web Push on this device: the service worker (/sw.js), the browser's subscription and the server's
// copy of it. Allow notifications subscribes (the tap is the gesture iOS asks for) and sends it; each
// launch sends it again, since iOS never says when it changes; Turn off and sign-out end it.
import type {PushDeviceOut, PushKeyOut, PushSubscriptionInput} from '@setpoint/shared';
import {useSyncExternalStore} from 'react';
import {deviceLabel, pushState} from '../logic/push.ts';
import type {PushPlace, PushState} from '../logic/push.ts';
import {getJson, refreshIfShown, sendJson} from './client.ts';
import {NOTIFY_STATUS_PATH} from './settings.ts';

export interface ThisDevice {
  state: PushState;
  label: string;
  // This device's subscription, to tell its row among the devices.
  endpoint: string | null;
}

const browser = () => ({userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints});
const hasPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

let device: ThisDevice = {state: hasPush() ? 'allow' : 'unsupported', label: deviceLabel(browser()), endpoint: null};
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Settings' row for this device. */
export const useThisDevice = () => useSyncExternalStore(subscribe, () => device);

// The worker as registered, never waiting on one that didn't (`ready` would wait for good).
const registration = async (): Promise<ServiceWorkerRegistration | undefined> => hasPush() ? navigator.serviceWorker.getRegistration('/') : undefined;

async function look(): Promise<PushSubscription | null> {
  const subscription = await (await registration())?.pushManager.getSubscription() ?? null;
  const place: PushPlace = {
    ...browser(), standalone: (navigator as {standalone?: boolean}).standalone === true, hasPush: hasPush(),
    permission: 'Notification' in window ? Notification.permission : null, subscribed: subscription !== null,
  };
  device = {state: pushState(place), label: deviceLabel(browser()), endpoint: subscription?.endpoint ?? null};
  listeners.forEach(listener => listener());
  return subscription;
}

const input = (subscription: PushSubscription): PushSubscriptionInput => {
  const json = subscription.toJSON() as {endpoint: string; keys: {p256dh: string; auth: string}};
  return {endpoint: json.endpoint, keys: json.keys, label: deviceLabel(browser())};
};

/** Registers the service worker, at start. A browser without one gets no push. */
export function startServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js', {scope: '/'}).catch(() => {});
  void look().catch(() => {});
}

/** Once signed in: sends this device's subscription again, so the server keeps it and its last seen. */
export async function resyncPush(): Promise<void> {
  const subscription = await look();
  if (subscription) await sendJson<PushDeviceOut>('POST', '/notify/push/subscriptions', input(subscription), {quiet401: true});
}

/** The VAPID key's bytes: every browser takes them, where not all take its base64url text. */
function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const text = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(text, char => char.charCodeAt(0));
}

/** The registration once its worker is active: `subscribe` refuses a worker still installing. */
async function active(registration: ServiceWorkerRegistration): Promise<ServiceWorkerRegistration> {
  const coming = registration.installing ?? registration.waiting;
  if (registration.active || !coming) return registration;
  await new Promise<void>(resolve => {
    const settled = () => {
      if (coming.state !== 'activated' && coming.state !== 'redundant') return;
      coming.removeEventListener('statechange', settled);
      resolve();
    };
    coming.addEventListener('statechange', settled);
    settled();
  });
  return registration;
}

/** Allow notifications: asks, subscribes and sends the subscription. */
export async function allowPush(): Promise<void> {
  if (!hasPush()) throw new Error('This browser can’t get notifications.');
  try {
    // Asked first, inside the tap: Safari wants the gesture for the permission itself.
    if (await Notification.requestPermission() !== 'granted') return;
    const worker = await active(await navigator.serviceWorker.getRegistration('/') ?? await navigator.serviceWorker.register('/sw.js', {scope: '/'}));
    const {public_key: key} = await getJson<PushKeyOut>('/notify/push/key');
    const subscription = await worker.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: keyBytes(key)});
    await sendJson<PushDeviceOut>('POST', '/notify/push/subscriptions', input(subscription));
  } finally {
    await look().catch(() => {});
    refreshIfShown(NOTIFY_STATUS_PATH);
  }
}

/** Removes a device. This device's own also ends its subscription here. */
export async function removeDevice(remove: PushDeviceOut): Promise<void> {
  try {
    if (remove.endpoint === device.endpoint) await (await (await registration())?.pushManager.getSubscription())?.unsubscribe();
    await sendJson<void>('DELETE', `/notify/push/subscriptions/${remove.id}`);
  } finally {
    await look().catch(() => {});
    refreshIfShown(NOTIFY_STATUS_PATH);
  }
}

/**
 * Sign-out's part: this device's endpoint, for the server to forget, after ending the subscription
 * here, so a later sign-in doesn't quietly bring it back.
 */
export async function endPush(): Promise<string | null> {
  try {
    const subscription = await (await registration())?.pushManager.getSubscription() ?? null;
    if (!subscription) return null;
    const {endpoint} = subscription;
    await subscription.unsubscribe().catch(() => false);
    void look().catch(() => {});
    return endpoint;
  } catch {
    return null;
  }
}
