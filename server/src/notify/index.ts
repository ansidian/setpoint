// The one notification outlet. Reminders, Time to Leave, a source that needs reconnecting and Send
// test all go through notify(), which logs each one and delivers it by Web Push to every device
// Settings › Notifications set up, and by ntfy. Nothing else knows about ntfy (the lint enforces
// it). Topics come from Settings › Notifications (`setpoint-reminders`, `setpoint-mail`). Each
// notification's click opens the exact email, item or Settings page on the web.
import {deepLinkPath} from '@setpoint/shared';
import type {DeepLink, Lane, NotificationKind, NotificationOut, NotifyStatusOut, NotifyTopic} from '@setpoint/shared';
import {desc, eq} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import {mailCounts} from '../queries/mail.ts';
import {readSecret} from '../secrets/store.ts';
import {getSettings} from '../settings.ts';
import {isoNow} from '../store.ts';
import type {Store} from '../store.ts';
import {publishToNtfy} from './ntfy.ts';
import {pushDevices, pushTopic, sendToDevices} from './webPush.ts';

export interface Notification {
  kind: NotificationKind;
  topic: NotifyTopic;
  title: string;
  body: string;
  link?: DeepLink;
  // Mail's lane, for its switch (Attention mail or FYI mail). Attention when left out.
  lane?: Exclude<Lane, 'noise'>;
  // Sends at most once per key ("reconnect:3:2026-10-07T…", "reminder:12@…").
  dedupe?: string;
}

export interface NotifierOptions {
  // Setpoint's own origin, for click links. Without it, a notification has none.
  publicUrl: string | null;
  // The network. Tests pass a fake ntfy's.
  fetch?: typeof fetch;
}

const TAGS: Record<NotificationKind, string[]> = {
  reminder: ['calendar'], time_to_leave: ['car'], reconnect: ['warning'], mail: ['email'], test: ['white_check_mark'],
};
// What's urgent and short-lived: a reminder or Time to Leave is no use an hour late.
const URGENT: NotificationKind[] = ['reconnect', 'time_to_leave'];
const SHORT_LIVED: NotificationKind[] = ['reminder', 'time_to_leave'];
const HOUR_S = 3600;

// One channel's outcome: delivered, tried and failed (with why), or not set up.
type Outcome = {result: 'sent'} | {result: 'failed'; error: string} | {result: 'none'; why?: string};

type Row = typeof t.notifications.$inferSelect;
const present = (row: Row): NotificationOut => ({
  id: row.id, kind: row.kind, topic: row.topic, title: row.title, body: row.body, click: row.click, state: row.state, error: row.error, created_at: row.createdAt,
});

export class Notifier {
  private readonly store: Store;
  private readonly options: NotifierOptions;
  private readonly fetcher: typeof fetch;

  constructor(store: Store, options: NotifierOptions) {
    this.store = store;
    this.options = options;
    this.fetcher = options.fetch ?? fetch;
  }

  /**
   * Logs and sends one notification. A dedupe key already sent is not sent again. One that failed
   * is tried again. It's skipped, and logged as skipped, when Settings turns that kind off (the
   * reminders topic, except Send test; Attention or FYI mail; reconnect alerts), or when neither a
   * device nor ntfy is set up. It's sent when any channel took it, and failed when every one tried
   * failed. Its error says each channel that didn't send, even when another did.
   */
  async notify(notification: Notification): Promise<NotificationOut> {
    const {store} = this;
    const earlier = notification.dedupe ? store.db.select().from(t.notifications).where(eq(t.notifications.dedupe, notification.dedupe)).get() : undefined;
    if (earlier && earlier.state !== 'failed') return present(earlier);
    const settings = getSettings(store).notifications;
    const click = this.click(notification.link);
    let state: Row['state'];
    let error: string | null;
    if (notification.kind === 'mail' && notification.lane === 'fyi' && !settings.fyi_mail) [state, error] = ['skipped', 'FYI mail notifications are off.'];
    else if (notification.kind === 'mail' && notification.lane !== 'fyi' && !settings.attention_mail) [state, error] = ['skipped', 'Attention mail notifications are off.'];
    else if (notification.topic === 'reminders' && notification.kind !== 'test' && !settings.reminders) [state, error] = ['skipped', `${settings.topics.reminders} is off.`];
    else if (notification.kind === 'reconnect' && !settings.reconnect_alerts) [state, error] = ['skipped', 'Reconnect alerts are off.'];
    else {
      const [push, ntfy] = await Promise.all([this.push(notification), this.ntfy(notification, click)]);
      const failures = [push, ntfy].flatMap(outcome => outcome.result === 'failed' ? [outcome.error] : []);
      // Why a channel with somewhere to send didn't (push without the public URL), said even when
      // the other one took it.
      const notes = [...failures, ...push.result === 'none' && push.why ? [push.why] : []];
      if (push.result === 'sent' || ntfy.result === 'sent') [state, error] = ['sent', notes.join('; ') || null];
      else if (failures.length > 0) [state, error] = ['failed', notes.join('; ')];
      else [state, error] = ['skipped', notes[0] ?? 'No device is set up for push.'];
    }
    const values = {
      kind: notification.kind, topic: notification.topic, title: notification.title, body: notification.body, click,
      dedupe: notification.dedupe ?? null, state, error, createdAt: isoNow(store),
    };
    const row = earlier
      ? store.db.update(t.notifications).set(values).where(eq(t.notifications.id, earlier.id)).returning().get()
      : store.db.insert(t.notifications).values(values).returning().get();
    return present(row!);
  }

  /** ntfy, when a server is set. */
  private async ntfy(notification: Notification, click: string | null): Promise<Outcome> {
    const settings = getSettings(this.store).notifications;
    if (!settings.ntfy_server) return {result: 'none'};
    try {
      await publishToNtfy(this.fetcher, settings.ntfy_server, readSecret(this.store, 'ntfy_token'), {
        topic: settings.topics[notification.topic], title: notification.title, message: notification.body, click,
        tags: TAGS[notification.kind], priority: URGENT.includes(notification.kind) ? 4 : 3,
      });
      return {result: 'sent'};
    } catch (caught) {
      return {result: 'failed', error: caught instanceof Error ? caught.message : String(caught)};
    }
  }

  /**
   * Web Push to every device, sent when one took it. A tap opens the notification's link, or
   * Setpoint's root without one, so push needs the public URL. Each carries the app badge.
   */
  private async push(notification: Notification): Promise<Outcome> {
    const {publicUrl} = this.options;
    if (pushDevices(this.store).length === 0) return {result: 'none'};
    if (!publicUrl) return {result: 'none', why: 'Push needs Setpoint\'s public URL (SETPOINT_PUBLIC_URL).'};
    const outcomes = await sendToDevices(this.store, this.fetcher, publicUrl, {
      title: notification.title, body: notification.body,
      navigate: this.click(notification.link) ?? new URL('/', publicUrl).href,
      ttl: SHORT_LIVED.includes(notification.kind) ? HOUR_S : 24 * HOUR_S,
      urgency: URGENT.includes(notification.kind) ? 'high' : 'normal',
      ...(notification.dedupe ? {topic: pushTopic(notification.dedupe)} : {}),
      // The sidebar's Unread, counted as it's sent; 0 clears the icon's number.
      badge: mailCounts(this.store).unread,
    });
    if (outcomes.some(outcome => outcome.result === 'sent')) return {result: 'sent'};
    const errors = outcomes.map(outcome => outcome.result === 'gone' ? `${outcome.device.label} is no longer subscribed` : `${outcome.device.label}: ${outcome.error}`);
    return {result: 'failed', error: errors.join('; ')};
  }

  /** The web's link on the public URL, or none without one. */
  private click(link: DeepLink | undefined): string | null {
    if (!link) return null;
    return this.options.publicUrl ? new URL(deepLinkPath(link), this.options.publicUrl).href : null;
  }

  /** Settings › Notifications' Send test. */
  sendTest(): Promise<NotificationOut> {
    return this.notify({kind: 'test', topic: 'reminders', title: 'Setpoint', body: 'Notifications from Setpoint arrive here.', link: {to: 'settings', page: 'notifications'}});
  }

  /** "Connected · last sent 8:02 AM", or the last error. */
  status(): NotifyStatusOut {
    const settings = getSettings(this.store).notifications;
    const last = this.store.db.select().from(t.notifications).orderBy(desc(t.notifications.id)).limit(20).all();
    const lastSent = last.find(row => row.state === 'sent');
    const lastTried = last.find(row => row.state !== 'skipped');
    return {
      configured: settings.ntfy_server !== null,
      last_sent_at: lastSent?.createdAt ?? null,
      last_error: lastTried?.state === 'failed' ? lastTried.error : null,
      devices: pushDevices(this.store),
    };
  }
}
