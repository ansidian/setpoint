// notify(): Web Push to a fake push service, with tap links to the web, Send test, the log, "once"
// keys and Settings' switches by kind; and migration 0067, which took ntfy's settings and token away.
import {cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {NotificationKind} from '@setpoint/shared';
import Database from 'better-sqlite3';
import {drizzle} from 'drizzle-orm/better-sqlite3';
import {migrate} from 'drizzle-orm/better-sqlite3/migrator';
import {describe, expect, onTestFinished, test} from 'vitest';
import {searchBody} from '../src/domain/searchBody.ts';
import {Notifier} from '../src/notify/index.ts';
import {updateSettings} from '../src/settings.ts';
import {pushedDevice} from './fakePush.ts';
import {signedIn, world} from './helpers.ts';

const PUBLIC = 'https://setpoint.example.com';

async function setUp() {
  const w = world({seed: true});
  const push = await pushedDevice(w.store);
  return {w, push, notifier: new Notifier(w.store, {publicUrl: PUBLIC})};
}

describe('notify()', () => {
  test('a reminder reaches the device, its tap opening the exact item', async () => {
    const {push, notifier} = await setUp();
    const sent = await notifier.notify({kind: 'reminder', title: 'Dentist', body: '2:30 PM · Smile Dental', link: {to: 'item', id: 2, occurrence_start: '2026-10-07T21:30:00.000Z'}});
    expect(sent).toMatchObject({state: 'sent', error: null, click: `${PUBLIC}/calendar/item/2?at=2026-10-07T21%3A30%3A00.000Z`});
    expect(push.shown().map(({title, body, navigate}) => [title, body, navigate])).toEqual([['Dentist', '2:30 PM · Smile Dental', sent.click]]);
  });

  test('without a link, a tap opens Setpoint\'s root, and the log keeps no click', async () => {
    const {push, notifier} = await setUp();
    expect(await notifier.notify({kind: 'reminder', title: 'Gym', body: '7:00 AM'})).toMatchObject({state: 'sent', click: null});
    expect(push.shown().map(shown => shown.navigate)).toEqual([`${PUBLIC}/`]);
  });

  // Each switch covers its kinds and no other; Send test is never switched off.
  const kinds: [string, NotificationKind, 'attention' | 'fyi' | undefined, string][] = [
    ['reminders', 'reminder', undefined, 'Reminders and Time to Leave are off.'],
    ['reminders', 'time_to_leave', undefined, 'Reminders and Time to Leave are off.'],
    ['attention_mail', 'mail', 'attention', 'Attention mail notifications are off.'],
    ['attention_mail', 'mail', undefined, 'Attention mail notifications are off.'],
    ['fyi_mail', 'mail', 'fyi', 'FYI mail notifications are off.'],
    ['reconnect_alerts', 'reconnect', undefined, 'Reconnect alerts are off.'],
    ['check_ins', 'check_in', undefined, 'Alfred’s check-ins are off.'],
  ];
  test.each(kinds)('%s off keeps %s (%s) quiet, and only that', async (key, kind, lane, error) => {
    const {push, notifier, w} = await setUp();
    const all = {reminders: true, attention_mail: true, fyi_mail: true, reconnect_alerts: true, check_ins: true};
    updateSettings(w.store, {notifications: {...all, [key]: false}});
    expect(await notifier.notify({kind, ...lane ? {lane} : {}, title: 'Off', body: 'Not sent'})).toMatchObject({state: 'skipped', error});
    const others = kinds.filter(([other]) => other !== key);
    for (const [, otherKind, otherLane] of others) {
      expect(await notifier.notify({kind: otherKind, ...otherLane ? {lane: otherLane} : {}, title: 'On', body: 'Sent'})).toMatchObject({state: 'sent'});
    }
    expect(await notifier.sendTest()).toMatchObject({state: 'sent'});
    expect(push.shown().map(shown => shown.title)).toEqual([...others.map(() => 'On'), 'Setpoint']);
  });

  test('Attention and FYI mail start off, and reminders, reconnect alerts and Alfred\'s check-ins on', async () => {
    const {notifier} = await setUp();
    expect(await notifier.notify({kind: 'mail', title: 'Google', body: 'Changed'})).toMatchObject({state: 'skipped'});
    expect(await notifier.notify({kind: 'mail', lane: 'fyi', title: 'Contoso', body: 'Shipped'})).toMatchObject({state: 'skipped'});
    expect(await notifier.notify({kind: 'reminder', title: 'Gym', body: '7:00 AM'})).toMatchObject({state: 'sent'});
    expect(await notifier.notify({kind: 'reconnect', title: 'Personal needs sign-in', body: 'Reconnect it.'})).toMatchObject({state: 'sent'});
    expect(await notifier.notify({kind: 'check_in', title: 'Parkside’s confirmation', body: 'Nothing new.'})).toMatchObject({state: 'sent'});
  });

  test('a key sends once; a failure is logged with the push service\'s words and tried again next time', async () => {
    const {push, notifier} = await setUp();
    const alert = {kind: 'reconnect' as const, title: 'Business needs sign-in', body: 'Reconnect it.', dedupe: 'reconnect:1:x'};
    push.refuseWith(429);
    const host = new URL(push.url).host;
    expect(await notifier.notify(alert)).toMatchObject({state: 'failed', error: `iPhone · Safari: ${host} answered 429, try again later`});
    expect(notifier.status()).toMatchObject({last_sent_at: null, last_error: `iPhone · Safari: ${host} answered 429, try again later`});
    push.accept();
    expect(await notifier.notify(alert)).toMatchObject({state: 'sent'});
    expect(await notifier.notify(alert)).toMatchObject({state: 'sent'});
    expect(push.pushed).toHaveLength(1);
    expect(notifier.status()).toMatchObject({last_error: null});
  });

  test('with no device set up, nothing is sent and the log says why', async () => {
    const w = world();
    const notifier = new Notifier(w.store, {publicUrl: PUBLIC});
    expect(await notifier.sendTest()).toMatchObject({state: 'skipped', error: 'No device is set up for push.'});
    expect(notifier.status()).toEqual({last_sent_at: null, last_error: null, devices: []});
  });
});

describe('Send test', () => {
  test('POST /api/notifications/test reaches every device, opening Settings › Notifications', async () => {
    const {w, push, notifier} = await setUp();
    const c = await signedIn(w, {notifier});
    const response = await c.send('POST', '/api/notifications/test');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({kind: 'test', state: 'sent', click: `${PUBLIC}/settings/notifications`});
    expect(push.shown().map(shown => [shown.title, shown.navigate])).toEqual([['Setpoint', `${PUBLIC}/settings/notifications`]]);
    expect((await c.send('GET', '/api/notifications/status')).body).toMatchObject({last_sent_at: expect.any(String), last_error: null, devices: [{label: 'iPhone · Safari'}]});
  });
});

describe('tap links', () => {
  test('an email, an item, a day and a Settings page each open the web, at the public URL', async () => {
    const {w, push, notifier} = await setUp();
    updateSettings(w.store, {notifications: {attention_mail: true}});
    const clicks = [
      (await notifier.notify({kind: 'mail', title: 'Google', body: 'Your recovery email was changed', link: {to: 'message', id: 2}})).click,
      (await notifier.notify({kind: 'reminder', title: 'Dentist', body: '2:30 PM · Smile Dental', link: {to: 'item', id: 2, occurrence_start: '2026-10-07T21:30:00.000Z'}})).click,
      (await notifier.notify({kind: 'reminder', title: 'Pay rent', body: 'Due today', link: {to: 'day', date: '2026-10-07'}})).click,
      (await notifier.sendTest()).click,
    ];
    const web = [`${PUBLIC}/inbox/2`, `${PUBLIC}/calendar/item/2?at=2026-10-07T21%3A30%3A00.000Z`, `${PUBLIC}/calendar/2026-10-07`, `${PUBLIC}/settings/notifications`];
    expect(clicks).toEqual(web);
    expect(push.shown().map(shown => shown.navigate)).toEqual(web);
  });
});

// 0067 runs on a database migrated to 0066, which still held ntfy's server, topics and token.
describe('migration 0067', () => {
  const drizzleDir = fileURLToPath(new URL('../drizzle', import.meta.url));

  function before0067() {
    const dir = mkdtempSync(path.join(tmpdir(), 'setpoint-0067-'));
    onTestFinished(() => rmSync(dir, {recursive: true, force: true}));
    cpSync(drizzleDir, dir, {recursive: true});
    const journal = JSON.parse(readFileSync(path.join(dir, 'meta/_journal.json'), 'utf8')) as {entries: {tag: string}[]};
    journal.entries = journal.entries.filter(entry => entry.tag < '0067');
    writeFileSync(path.join(dir, 'meta/_journal.json'), JSON.stringify(journal));
    const sqlite = new Database(':memory:');
    onTestFinished(() => {
      sqlite.close();
    });
    sqlite.function('search_body_of', {deterministic: true}, body => searchBody(String(body)));
    migrate(drizzle(sqlite), {migrationsFolder: dir});
    return sqlite;
  }

  test('ntfy\'s token and settings go; the switches, the other secrets and the log stay', () => {
    const sqlite = before0067();
    const at = '2026-10-07T16:00:00.000Z';
    const stored = {ntfy_server: 'https://ntfy.example.net', topics: {reminders: 'setpoint-reminders', mail: 'setpoint-mail'}, reminders: false, attention_mail: true, fyi_mail: true, reconnect_alerts: false};
    sqlite.prepare('INSERT INTO settings (section, value, updated_at) VALUES (?, ?, ?), (?, ?, ?)').run('notifications', JSON.stringify(stored), at, 'mail', JSON.stringify({code_expiry_minutes: 30}), at);
    sqlite.prepare('INSERT INTO secrets (name, ciphertext, updated_at) VALUES (?, ?, ?), (?, ?, ?)').run('ntfy_token', 'sp2:token', at, 'anthropic_api_key', 'sp2:key', at);
    sqlite.prepare("INSERT INTO notifications (kind, topic, title, body, click, dedupe, state, error, created_at) VALUES ('reminder', 'reminders', 'Gym', '7:00 AM', NULL, 'reminder:1', 'sent', NULL, ?)").run(at);
    const sql = readFileSync(path.join(drizzleDir, '0067_drop_ntfy.sql'), 'utf8');
    for (const statement of sql.split('--> statement-breakpoint')) sqlite.exec(statement);
    const settings = Object.fromEntries((sqlite.prepare('SELECT section, value FROM settings').all() as {section: string; value: string}[]).map(row => [row.section, JSON.parse(row.value) as unknown]));
    expect(settings).toEqual({notifications: {reminders: false, attention_mail: true, fyi_mail: true, reconnect_alerts: false}, mail: {code_expiry_minutes: 30}});
    expect(sqlite.prepare('SELECT name FROM secrets').pluck().all()).toEqual(['anthropic_api_key']);
    expect(sqlite.prepare('SELECT kind, title, dedupe, state FROM notifications').all()).toEqual([{kind: 'reminder', title: 'Gym', dedupe: 'reminder:1', state: 'sent'}]);
    expect(() => sqlite.prepare("INSERT INTO secrets (name, ciphertext, updated_at) VALUES ('ntfy_token', 'x', ?)").run(at)).toThrow(/CHECK/);
  });
});
