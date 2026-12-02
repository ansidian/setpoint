// The one notification outlet. Reminders, Time to Leave, mail, a source that needs reconnecting, a
// check-in of Alfred's with something to say and Send test all go through notify(), which logs each
// one and delivers it by Web Push to every device Settings › Notifications set up. Nothing else
// sends (the lint keeps `web-push` here). Each notification's tap opens the exact email, item,
// Alfred chat or Settings page on the web.
import {deepLinkPath} from '@setpoint/shared';
import type {DeepLink, Lane, NotificationKind, NotificationOut, NotifyStatusOut} from '@setpoint/shared';
import {desc, eq} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import {mailCounts} from '../queries/mail.ts';
import {getSettings} from '../settings.ts';
import {isoNow} from '../store.ts';
import type {Store} from '../store.ts';
import {pushDevices, pushTopic, sendToDevices} from './webPush.ts';

export interface Notification {
  kind: NotificationKind;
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
  // The network. Tests pass a fake push service's.
  fetch?: typeof fetch;
}

// What's urgent and short-lived: a reminder or Time to Leave is no use an hour late.
const URGENT: NotificationKind[] = ['reconnect', 'time_to_leave'];
const SHORT_LIVED: NotificationKind[] = ['reminder', 'time_to_leave'];
const HOUR_S = 3600;

// Push's outcome: delivered, tried and failed (with why), or no device (or why it couldn't send).
type Outcome = {result: 'sent'} | {result: 'failed'; error: string} | {result: 'none'; why?: string};

type Row = typeof t.notifications.$inferSelect;
const present = (row: Row): NotificationOut => ({
  id: row.id, kind: row.kind, title: row.title, body: row.body, click: row.click, state: row.state, error: row.error, created_at: row.createdAt,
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
   * is tried again. It's skipped, and logged as skipped, when Settings turns its kind off
   * (Reminders and Time to Leave; Attention or FYI mail; Reconnect alerts; Alfred's check-ins; never
   * Send test), or when
   * no device is set up. It's sent when any device took it, and failed when every one failed.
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
    else if ((notification.kind === 'reminder' || notification.kind === 'time_to_leave') && !settings.reminders) [state, error] = ['skipped', 'Reminders and Time to Leave are off.'];
    else if (notification.kind === 'reconnect' && !settings.reconnect_alerts) [state, error] = ['skipped', 'Reconnect alerts are off.'];
    else if (notification.kind === 'check_in' && !settings.check_ins) [state, error] = ['skipped', 'Alfred’s check-ins are off.'];
    else {
      const push = await this.push(notification);
      if (push.result === 'sent') [state, error] = ['sent', null];
      else if (push.result === 'failed') [state, error] = ['failed', push.error];
      else [state, error] = ['skipped', push.why ?? 'No device is set up for push.'];
    }
    const values = {
      kind: notification.kind, title: notification.title, body: notification.body, click,
      dedupe: notification.dedupe ?? null, state, error, createdAt: isoNow(store),
    };
    const row = earlier
      ? store.db.update(t.notifications).set(values).where(eq(t.notifications.id, earlier.id)).returning().get()
      : store.db.insert(t.notifications).values(values).returning().get();
    return present(row!);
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
    return this.notify({kind: 'test', title: 'Setpoint', body: 'Notifications from Setpoint arrive here.', link: {to: 'settings', page: 'notifications'}});
  }

  /** "On for 2 devices · last sent 8:02 AM", or the last error. */
  status(): NotifyStatusOut {
    const last = this.store.db.select().from(t.notifications).orderBy(desc(t.notifications.id)).limit(20).all();
    const lastSent = last.find(row => row.state === 'sent');
    const lastTried = last.find(row => row.state !== 'skipped');
    return {
      last_sent_at: lastSent?.createdAt ?? null,
      last_error: lastTried?.state === 'failed' ? lastTried.error : null,
      devices: pushDevices(this.store),
    };
  }
}
