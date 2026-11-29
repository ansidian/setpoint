// A fake push service on 127.0.0.1: it holds a browser's side of each
// subscription (its P-256 key and auth secret), checks each message's VAPID signature, decrypts its
// aes128gcm body as the browser would (RFC 8291) and records it, or answers as a push service does
// when told to (410 gone, 429, 500). No test reaches a real push service.
import {createECDH, createPublicKey, hkdfSync, randomBytes, verify, createDecipheriv} from 'node:crypto';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import {onTestFinished} from 'vitest';
import {savePushSubscription} from '../src/notify/webPush.ts';
import type {Store} from '../src/store.ts';

export interface Pushed {
  path: string;
  ttl: string | null;
  urgency: string | null;
  topic: string | null;
  // The VAPID JWT's claims, once its signature checked against `k`.
  vapid: {aud: string; sub: string; exp: number; k: string};
  payload: unknown;
}

const b64 = (bytes: Buffer) => bytes.toString('base64url');
const hkdf = (ikm: Buffer, salt: Buffer, info: Buffer, length: number) => Buffer.from(hkdfSync('sha256', ikm, salt, info, length));

/** The VAPID header's claims, when `t` is an ES256 JWT that `k` signed; else throws. */
function checkVapid(header: string | undefined): Pushed['vapid'] {
  const match = /^vapid t=([^,\s]+),\s*k=([A-Za-z0-9_-]+)$/.exec(header ?? '');
  if (!match) throw new Error(`no VAPID authorization: ${header}`);
  const [, jwt, k] = match as unknown as [string, string, string];
  const [head, claims, signature] = jwt.split('.') as [string, string, string];
  const raw = Buffer.from(k, 'base64url');
  const key = createPublicKey({key: {kty: 'EC', crv: 'P-256', x: b64(raw.subarray(1, 33)), y: b64(raw.subarray(33, 65))}, format: 'jwk'});
  if (!verify('sha256', Buffer.from(`${head}.${claims}`), {key, dsaEncoding: 'ieee-p1363'}, Buffer.from(signature, 'base64url'))) throw new Error('VAPID signature doesn’t verify');
  return {...JSON.parse(Buffer.from(claims, 'base64url').toString()) as {aud: string; sub: string; exp: number}, k};
}

export async function fakePush() {
  const browser = createECDH('prime256v1');
  browser.generateKeys();
  const auth = randomBytes(16);
  const pushed: Pushed[] = [];
  // Statuses to answer with, by device, or for every device under '*'.
  const refusals = new Map<string, number>();
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk as Buffer));
    request.on('end', () => {
      const refuse = refusals.get((request.url ?? '').split('/').at(-1)!) ?? refusals.get('*');
      if (refuse) {
        response.writeHead(refuse).end(refuse === 410 ? 'push subscription has unsubscribed or expired.' : 'try again later');
        return;
      }
      try {
        const vapid = checkVapid(request.headers.authorization);
        if (request.headers['content-encoding'] !== 'aes128gcm') throw new Error('not aes128gcm');
        // salt (16) | record size (4) | key id length (1) | key id: the sender's public key | records
        const body = Buffer.concat(chunks);
        const salt = body.subarray(0, 16);
        const idLength = body[20]!;
        const sender = body.subarray(21, 21 + idLength);
        const ciphertext = body.subarray(21 + idLength);
        const shared = browser.computeSecret(sender);
        const ikm = hkdf(shared, auth, Buffer.concat([Buffer.from('WebPush: info\0'), browser.getPublicKey(), sender]), 32);
        const key = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
        const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
        const decipher = createDecipheriv('aes-128-gcm', key, nonce);
        decipher.setAuthTag(ciphertext.subarray(-16));
        const padded = Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]);
        // The last record ends with the delimiter 2, then any padding of zeros.
        const end = padded.lastIndexOf(2);
        pushed.push({
          path: request.url ?? '', ttl: request.headers.ttl as string ?? null, urgency: request.headers.urgency as string ?? null, topic: request.headers.topic as string ?? null,
          vapid, payload: JSON.parse(padded.subarray(0, end).toString()),
        });
        response.writeHead(201).end();
      } catch (error) {
        response.writeHead(400).end(error instanceof Error ? error.message : String(error));
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise<void>(resolve => {
    server.closeAllConnections();
    server.close(() => resolve());
  }));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    pushed,
    /** A browser's subscription at this push service, as Settings sends it. */
    subscription(device = 'iphone', label = 'iPhone · Safari') {
      return {endpoint: `${url}/push/${device}`, keys: {p256dh: b64(browser.getPublicKey()), auth: b64(auth)}, label};
    },
    // Answers every message to that device (or every device) with this until cleared.
    refuseWith(status: number, device = '*') {
      refusals.set(device, status);
    },
    accept() {
      refusals.clear();
    },
  };
}

/** What a device showed for one message: the Declarative Web Push notification. */
export interface Shown {
  title: string;
  body: string;
  navigate: string;
  lang: string;
  app_badge: number;
}

/** A fake push service with one device (an iPhone) subscribed in this store, and what it showed. */
export async function pushedDevice(store: Store) {
  const push = await fakePush();
  savePushSubscription(store, push.subscription());
  return {...push, shown: () => push.pushed.map(each => (each.payload as {notification: Shown}).notification)};
}
