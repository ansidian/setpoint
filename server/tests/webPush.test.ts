// Web Push, notify()'s delivery to devices beside ntfy, against a fake push service on 127.0.0.1:
// the VAPID signature and the Declarative Web Push body it decrypts to, TTL, Urgency and Topic, the
// app badge (the Unread count, a whole number from 0), a gone subscription removed, the outcomes with several devices and with ntfy, Settings' switches,
// and the API: the key, the devices, and sign-out forgetting the device signing out.
import {describe, expect, test} from 'vitest';
import * as t from '../src/db/schema.ts';
import {Notifier} from '../src/notify/index.ts';
import {declarativePayload, PUSH_MAX_BYTES, pushTopic, savePushSubscription} from '../src/notify/webPush.ts';
import {mailCounts} from '../src/queries/mail.ts';
import {updateSettings} from '../src/settings.ts';
import {fakeNtfy} from './fakeNtfy.ts';
import {fakePush} from './fakePush.ts';
import {signedIn, world} from './helpers.ts';

const PUBLIC = 'https://setpoint.example.com';

async function setUp({publicUrl = PUBLIC as string | null} = {}) {
  const w = world({seed: true});
  const push = await fakePush();
  savePushSubscription(w.store, push.subscription());
  return {w, push, notifier: new Notifier(w.store, {publicUrl})};
}

const dentist = {kind: 'reminder' as const, topic: 'reminders' as const, title: 'Dentist', body: '2:30 PM · Smile Dental', link: {to: 'item' as const, id: 2, occurrence_start: '2026-10-07T21:30:00.000Z'}};

describe('Web Push', () => {
  test('a reminder reaches each device, signed by Setpoint\'s VAPID key, as Declarative Web Push opening the item', async () => {
    const {w, push, notifier} = await setUp();
    savePushSubscription(w.store, push.subscription('mac', 'Mac · Chrome'));
    const sent = await notifier.notify(dentist);
    expect(sent).toMatchObject({state: 'sent', error: null});
    const key = w.store.db.select().from(t.pushKeys).get()!.publicKey;
    expect(push.pushed.map(message => message.path)).toEqual(['/push/iphone', '/push/mac']);
    expect(push.pushed[0]).toMatchObject({
      vapid: {aud: push.url, sub: PUBLIC, k: key},
      payload: {web_push: 8030, notification: {title: 'Dentist', body: '2:30 PM · Smile Dental', navigate: `${PUBLIC}/calendar/item/2?at=2026-10-07T21%3A30%3A00.000Z`, lang: 'en'}},
    });
    expect(push.pushed[0]!.vapid.exp * 1000).toBeGreaterThan(Date.now());
  });

  test('TTL, Urgency and Topic follow the kind: an hour for reminders and Time to Leave, high for reconnect and Time to Leave', async () => {
    const {push, notifier} = await setUp();
    await notifier.notify({...dentist, dedupe: 'reminder:2@2026-10-07T21:30:00.000Z'});
    await notifier.notify({kind: 'time_to_leave', topic: 'reminders', title: 'Leave by 2:05 PM', body: 'Smile Dental'});
    await notifier.notify({kind: 'reconnect', topic: 'reminders', title: 'Business needs sign-in', body: 'Reconnect it.', dedupe: 'reconnect:1:x'});
    await notifier.sendTest();
    expect(push.pushed.map(message => [message.ttl, message.urgency, message.topic])).toEqual([
      ['3600', 'normal', pushTopic('reminder:2@2026-10-07T21:30:00.000Z')],
      ['3600', 'high', null],
      ['86400', 'high', pushTopic('reconnect:1:x')],
      ['86400', 'normal', null],
    ]);
    expect(pushTopic('reminder:2@2026-10-07T21:30:00.000Z')).toMatch(/^[A-Za-z0-9_-]{1,32}$/);
  });

  test('without a link, a tap opens Setpoint; an email opens that email', async () => {
    const {w, push, notifier} = await setUp();
    updateSettings(w.store, {notifications: {attention_mail: true}});
    await notifier.notify({kind: 'reconnect', topic: 'reminders', title: 'Business needs sign-in', body: 'Reconnect it.'});
    await notifier.notify({kind: 'mail', topic: 'mail', title: 'Google', body: 'Your recovery email was changed', link: {to: 'message', id: 2}});
    expect(push.pushed.map(message => (message.payload as {notification: {navigate: string}}).notification.navigate)).toEqual([`${PUBLIC}/`, `${PUBLIC}/inbox/2`]);
  });

  test('a long body is trimmed first, so the message fits a push service\'s limit', () => {
    const long = declarativePayload({title: 'Long', body: 'é'.repeat(4000), navigate: `${PUBLIC}/inbox/2`, badge: 0});
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(PUSH_MAX_BYTES);
    expect(JSON.parse(long)).toMatchObject({notification: {title: 'Long', body: expect.stringMatching(/^é+…$/)}});
    expect(JSON.parse(declarativePayload({title: 'Short', body: 'As it is', navigate: `${PUBLIC}/`, badge: 0}))).toMatchObject({notification: {title: 'Short', body: 'As it is'}});
  });

  test('410 removes that device\'s subscription; with no device left, nothing is sent and the log says why', async () => {
    const {w, push, notifier} = await setUp();
    push.refuseWith(410);
    expect(await notifier.notify(dentist)).toMatchObject({state: 'failed', error: 'iPhone · Safari is no longer subscribed'});
    expect(w.store.db.select().from(t.pushSubscriptions).all()).toEqual([]);
    expect(await notifier.notify(dentist)).toMatchObject({state: 'skipped', error: 'No device is set up for push.'});
  });

  test('a device that fails doesn\'t fail the notification while another took it; all failing does, each said', async () => {
    const {w, push, notifier} = await setUp();
    savePushSubscription(w.store, push.subscription('mac', 'Mac · Chrome'));
    push.refuseWith(500, 'mac');
    expect(await notifier.notify(dentist)).toMatchObject({state: 'sent'});
    push.refuseWith(429, 'iphone');
    const alert = {kind: 'reconnect' as const, topic: 'reminders' as const, title: 'Business needs sign-in', body: 'Reconnect it.', dedupe: 'reconnect:1:x'};
    const failed = await notifier.notify(alert);
    expect(failed.state).toBe('failed');
    expect(failed.error).toMatch(/^iPhone · Safari: 127\.0\.0\.1:\d+ answered 429, try again later; Mac · Chrome: 127\.0\.0\.1:\d+ answered 500, try again later$/);
    expect(w.store.db.select().from(t.pushSubscriptions).all()).toHaveLength(2);
    // The log's retry: tried again, and sent.
    push.accept();
    expect(await notifier.notify(alert)).toMatchObject({state: 'sent', error: null});
  });

  test('ntfy keeps sending beside push; either one taking it is sent', async () => {
    const {w, push, notifier} = await setUp();
    const ntfy = await fakeNtfy();
    updateSettings(w.store, {notifications: {ntfy_server: ntfy.url}});
    expect(await notifier.notify(dentist)).toMatchObject({state: 'sent', error: null});
    expect([push.pushed.length, ntfy.published.length]).toEqual([1, 1]);
    ntfy.refuseWith(403, 'forbidden');
    expect(await notifier.notify(dentist)).toMatchObject({state: 'sent', error: 'ntfy answered 403, forbidden'});
    expect(push.pushed).toHaveLength(2);
  });

  test('Settings\' switches still keep push quiet, Send test aside', async () => {
    const {w, push, notifier} = await setUp();
    updateSettings(w.store, {notifications: {reminders: false}});
    expect(await notifier.notify(dentist)).toMatchObject({state: 'skipped', error: 'setpoint-reminders is off.'});
    expect(await notifier.notify({kind: 'mail', topic: 'mail', title: 'Google', body: 'Changed', link: {to: 'message', id: 2}})).toMatchObject({state: 'skipped', error: 'Attention mail notifications are off.'});
    expect(await notifier.sendTest()).toMatchObject({state: 'sent'});
    expect(push.pushed.map(message => (message.payload as {notification: {title: string}}).notification.title)).toEqual(['Setpoint']);
  });

  test('without a public URL, push is skipped and says so, even when ntfy alone sends', async () => {
    const {w, push, notifier} = await setUp({publicUrl: null});
    expect(await notifier.sendTest()).toMatchObject({state: 'skipped', error: 'Push needs Setpoint\'s public URL (SETPOINT_PUBLIC_URL).'});
    const ntfy = await fakeNtfy();
    updateSettings(w.store, {notifications: {ntfy_server: ntfy.url}});
    expect(await notifier.sendTest()).toMatchObject({state: 'sent', error: 'Push needs Setpoint\'s public URL (SETPOINT_PUBLIC_URL).'});
    expect([push.pushed.length, ntfy.published.length]).toEqual([0, 1]);
  });

  test('every push carries the Unread count as the app badge, at the top and in the notification, 0 once all is read', async () => {
    const {w, push, notifier} = await setUp();
    const unread = mailCounts(w.store).unread;
    expect(unread).toBeGreaterThan(0);
    await notifier.sendTest();
    w.store.db.update(t.messages).set({unread: false}).run();
    expect(mailCounts(w.store).unread).toBe(0);
    await notifier.notify(dentist);
    expect(push.pushed.map(message => message.payload)).toMatchObject([
      {app_badge: unread, notification: {app_badge: unread}},
      {app_badge: 0, notification: {app_badge: 0}},
    ]);
  });

  test.each([
    [12, 12],
    [0, 0],
    [-3, 0],
    [2.7, 2],
    [Number.NaN, 0],
  ])('a badge of %s is sent as %s, as the declarative parser takes only a whole number from 0', (badge, sent) => {
    const payload = JSON.parse(declarativePayload({title: 'Setpoint', body: '', navigate: `${PUBLIC}/`, badge})) as {app_badge: number; notification: {app_badge: number}};
    expect([payload.app_badge, payload.notification.app_badge]).toEqual([sent, sent]);
  });

  test('an http public URL signs with a mailto subject, which push services accept', async () => {
    const {push, notifier} = await setUp({publicUrl: 'http://localhost:7460'});
    await notifier.sendTest();
    expect(push.pushed[0]!.vapid.sub).toMatch(/^mailto:/);
  });
});

describe('the push API', () => {
  test('the key stays the same and isn\'t a Settings secret; devices are added, seen again and removed', async () => {
    const {w, push, notifier} = await setUp();
    w.store.db.delete(t.pushSubscriptions).run();
    const c = await signedIn(w, {notifier});
    const key = (await c.send('GET', '/api/notify/push/key')).body.public_key;
    expect(key).toMatch(/^[A-Za-z0-9_-]{87}$/);
    expect((await c.send('GET', '/api/notify/push/key')).body.public_key).toBe(key);
    expect(((await c.send('GET', '/api/secrets')).body as {name: string}[]).map(secret => secret.name)).not.toContain('push_keys');

    const https = {...push.subscription(), endpoint: 'https://push.example.net/send/iphone'};
    const added = await c.send('POST', '/api/notify/push/subscriptions', {body: https});
    expect(added).toMatchObject({status: 200, body: {label: 'iPhone · Safari', endpoint: https.endpoint}});
    const again = await c.send('POST', '/api/notify/push/subscriptions', {body: {...https, label: 'iPhone · Setpoint'}});
    expect(again.body).toMatchObject({id: added.body.id, label: 'iPhone · Setpoint'});
    expect((await c.send('GET', '/api/notifications/status')).body.devices).toEqual([again.body]);

    expect((await c.send('POST', '/api/notify/push/subscriptions', {body: push.subscription()})).status).toBe(400);
    expect((await c.send('DELETE', `/api/notify/push/subscriptions/${added.body.id}`)).status).toBe(204);
    expect((await c.send('GET', '/api/notifications/status')).body.devices).toEqual([]);
  });

  test('signing out forgets the device signing out, and only it', async () => {
    const {w, push, notifier} = await setUp();
    const c = await signedIn(w, {notifier});
    const phone = {...push.subscription(), endpoint: 'https://push.example.net/send/iphone'};
    await c.send('POST', '/api/notify/push/subscriptions', {body: phone});
    expect((await c.send('POST', '/api/auth/sign-out', {body: {push_endpoint: phone.endpoint}})).status).toBe(204);
    expect(w.store.db.select().from(t.pushSubscriptions).all().map(row => row.label)).toEqual(['iPhone · Safari']);
    expect(w.store.db.select().from(t.pushSubscriptions).all().map(row => row.endpoint)).toEqual([push.subscription().endpoint]);
    // A sign-out with no body still signs out.
    const again = await signedIn(world(), {notifier});
    expect((await again.send('POST', '/api/auth/sign-out')).status).toBe(204);
  });

  test('the push routes need a session', async () => {
    const {w, notifier} = await setUp();
    const c = await signedIn(w, {notifier});
    await c.send('POST', '/api/auth/sign-out');
    expect((await c.send('GET', '/api/notify/push/key')).status).toBe(401);
  });
});
