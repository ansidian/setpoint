// Web Push, notify()'s delivery to the user's devices beside ntfy: one Declarative Web Push message
// per subscription, carrying the app badge, VAPID-signed and aes128gcm-encrypted by `web-push`,
// sent through notify()'s own fetch (so tests reach a fake push service, never Apple's or Google's).
// The key pair is made on first use and kept in the database; it isn't a secret the user sets.
import {createHash} from 'node:crypto';
import type {PushDeviceOut, PushSubscriptionInput} from '@setpoint/shared';
import {asc, eq} from 'drizzle-orm';
import webPush from 'web-push';
import * as t from '../db/schema.ts';
import {SetpointError} from '../errors.ts';
import {decryptSecret, encryptSecret} from '../secrets/crypto.ts';
import {isoNow} from '../store.ts';
import type {Store} from '../store.ts';

export const PUSH_TIMEOUT_MS = 10_000;
// Push services take about 4 KB of encrypted payload; the message's JSON stays under this.
export const PUSH_MAX_BYTES = 3900;
const KEY_CONTEXT = {table: 'push_keys', field: 'private_key', recordId: '1'};

type Subscription = typeof t.pushSubscriptions.$inferSelect;

export interface PushMessage {
  title: string;
  body: string;
  // An absolute link on Setpoint's public URL, opened by a tap.
  navigate: string;
  // Seconds the push service keeps it for a device that's offline.
  ttl: number;
  urgency: 'high' | 'normal';
  // Replaces an undelivered message with the same topic.
  topic?: string;
  // The app icon's number: the Inbox's unread count when it's sent.
  badge: number;
}

/** The VAPID pair, made and kept on first use. */
export function pushKeys(store: Store): {publicKey: string; privateKey: string} {
  if (!store.keyring) throw new SetpointError('no_key', 'Setpoint has no encryption key; set SETPOINT_KEY_FILE.', 503);
  const row = store.db.select().from(t.pushKeys).where(eq(t.pushKeys.id, 1)).get();
  if (row) return {publicKey: row.publicKey, privateKey: decryptSecret(store.keyring, row.privateKey, KEY_CONTEXT)};
  const made = webPush.generateVAPIDKeys();
  store.db.insert(t.pushKeys).values({id: 1, publicKey: made.publicKey, privateKey: encryptSecret(store.keyring, made.privateKey, KEY_CONTEXT), createdAt: isoNow(store)})
    .onConflictDoNothing().run();
  return pushKeys(store);
}

const present = (row: Subscription): PushDeviceOut => ({id: row.id, label: row.label, endpoint: row.endpoint, created_at: row.createdAt, last_seen_at: row.lastSeenAt});

export function pushDevices(store: Store): PushDeviceOut[] {
  return store.db.select().from(t.pushSubscriptions).orderBy(asc(t.pushSubscriptions.id)).all().map(present);
}

/** Adds a device, or for one already known takes its new keys and label and marks it seen now. */
export function savePushSubscription(store: Store, input: PushSubscriptionInput): PushDeviceOut {
  const now = isoNow(store);
  const values = {endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth, label: input.label, lastSeenAt: now};
  const row = store.db.insert(t.pushSubscriptions).values({...values, createdAt: now})
    .onConflictDoUpdate({target: t.pushSubscriptions.endpoint, set: values}).returning().get();
  return present(row!);
}

export function removePushSubscription(store: Store, id: number): void {
  store.db.delete(t.pushSubscriptions).where(eq(t.pushSubscriptions.id, id)).run();
}

export function removePushEndpoint(store: Store, endpoint: string): void {
  store.db.delete(t.pushSubscriptions).where(eq(t.pushSubscriptions.endpoint, endpoint)).run();
}

/** A dedupe key as a push Topic: 32 URL-safe characters at most. */
export function pushTopic(dedupe: string): string {
  return createHash('sha256').update(dedupe).digest('base64url').slice(0, 32);
}

/** A badge the declarative parser takes: a whole number from 0, as it refuses the message otherwise. */
const wholeBadge = (badge: number) => Number.isFinite(badge) ? Math.max(0, Math.floor(badge)) : 0;

/**
 * The Declarative Web Push JSON, its body (then its title) trimmed to fit the payload limit. The
 * badge goes both at the top and in the notification, as sources differ on which iOS reads.
 */
export function declarativePayload(message: Pick<PushMessage, 'title' | 'body' | 'navigate' | 'badge'>): string {
  const app_badge = wholeBadge(message.badge);
  const encode = (title: string, body: string) => JSON.stringify({web_push: 8030, notification: {title, body, navigate: message.navigate, lang: 'en', app_badge}, app_badge});
  const over = (title: string, body: string) => Buffer.byteLength(encode(title, body)) - PUSH_MAX_BYTES;
  // Drops characters from the end until that many bytes (and the ellipsis's) are gone, and adds the
  // ellipsis. JSON's escapes can still leave it over, so it's checked again.
  const trim = (text: string, bytes: number) => {
    const chars = [...text];
    let dropped = 0;
    while (chars.length > 0 && dropped < bytes + Buffer.byteLength('…')) dropped += Buffer.byteLength(chars.pop()!);
    return `${chars.join('').trimEnd()}…`;
  };
  let {title, body} = message;
  while (over(title, body) > 0 && body.length > 1) body = trim(body, over(title, body));
  while (over(title, body) > 0 && title.length > 1) title = trim(title, over(title, body));
  return encode(title, body);
}

/** The VAPID subject: Setpoint's public URL when it's https, which push services want. */
function subject(publicUrl: string): string {
  return publicUrl.startsWith('https:') ? publicUrl : 'mailto:setpoint@setpoint.invalid';
}

export type PushOutcome = {device: PushDeviceOut; result: 'sent' | 'gone' | 'failed'; error?: string};

/**
 * Sends one message to every device. 201 is sent; 404 or 410 means the subscription is gone, and
 * it's removed; anything else (429, 5xx, no answer) failed for that device.
 */
export async function sendToDevices(store: Store, fetcher: typeof fetch, publicUrl: string, message: PushMessage): Promise<PushOutcome[]> {
  const rows = store.db.select().from(t.pushSubscriptions).orderBy(asc(t.pushSubscriptions.id)).all();
  if (rows.length === 0) return [];
  const keys = pushKeys(store);
  const payload = declarativePayload(message);
  return Promise.all(rows.map(async (row): Promise<PushOutcome> => {
    const device = present(row);
    const host = hostOf(row.endpoint);
    const details = webPush.generateRequestDetails({endpoint: row.endpoint, keys: {p256dh: row.p256dh, auth: row.auth}}, payload, {
      TTL: message.ttl, urgency: message.urgency, ...(message.topic ? {topic: message.topic} : {}), contentEncoding: 'aes128gcm',
      vapidDetails: {subject: subject(publicUrl), publicKey: keys.publicKey, privateKey: keys.privateKey},
    });
    let response: Response;
    try {
      response = await fetcher(details.endpoint, {
        method: details.method, headers: details.headers as Record<string, string>, body: details.body ? new Uint8Array(details.body) : null,
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
      });
    } catch (error) {
      const late = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      return {device, result: 'failed', error: late ? `${host} didn’t answer in time` : `Can’t reach ${host}`};
    }
    const text = (await response.text().catch(() => '')).trim();
    if (response.status === 404 || response.status === 410) {
      removePushSubscription(store, row.id);
      return {device, result: 'gone'};
    }
    if (!response.ok) return {device, result: 'failed', error: `${host} answered ${response.status}${text ? `, ${text.slice(0, 200)}` : ''}`};
    return {device, result: 'sent'};
  }));
}

function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return endpoint;
  }
}
