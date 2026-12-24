// The iCloud adapter: IMAP with an app-specific password over one pooled connection per account,
// polled every 2 minutes. With `onChange`, a second session per account sits in IDLE on INBOX after
// a poll, and new mail or a message gone from INBOX (EXISTS, EXPUNGE) wakes a sync at once; read
// state is left to the poll, so Setpoint's own STOREs don't echo back. A watcher that closes or
// fails is dropped, and the next poll starts another. It covers the \Seen flag both ways, Trash with Undo, and the 365-day
// backfill.
//
// Each poll (sync) selects INBOX and
// - fetches what arrived since the stored UID. The cursor is UIDVALIDITY and the last UID seen. A
//   new UIDVALIDITY means every UID changed, so the backfill starts again and matches emails by
//   Message-ID.
// - reads every INBOX message's flags. Read elsewhere shows here. A message gone from INBOX left it
//   (moved to Archive or Deleted Messages in Apple Mail) unless Setpoint trashed it.
// - takes the next step of the backfill, then of the header pass (src/sync/headers.ts): To, Cc,
//   Reply-To and the reply headers for mail held from before they were kept, by BODY.PEEK[HEADER].
//
// Then it selects the mailbox flagged \Sent ("Sent Messages") and does the same for mail the user
// sent: what was filed since its own stored UID, its own 365-day backfill, and presence (a sent
// email gone from the mailbox is trashed). A sent copy's id is "sent:uidValidity:uid", so it never
// collides with an INBOX id, which stays "uidValidity:uid". Mail to yourself has two copies with
// one Message-ID: the row is the inbox copy's, marked sent. A sent copy seen first is a sent-only
// row until the inbox copy arrives and takes it over, for triage. Trash and Undo on a sent-only row
// move its copy between the sent mailbox and Deleted Messages.
//
// Sending goes over SMTP (smtp.mail.me.com:587, STARTTLS, the same app password), then the copy
// with its Bcc line is APPENDed to the sent mailbox, unless one with its Message-ID is there
// already. Whether iCloud files a copy of SMTP mail itself is not known yet, so the append is a
// setting (`appendSent`) that defaults to appending. A copy appended is the Sent row's id at once;
// without APPENDUID, or without the append, the row waits under a placeholder id
// ("sent:pending:<Message-ID>") until the sent mailbox's next poll matches it by Message-ID.
import {createHash} from 'node:crypto';
import {and, eq, inArray} from 'drizzle-orm';
import {ImapFlow} from 'imapflow';
import {createTransport} from 'nodemailer';
import type {FetchMessageObject} from 'imapflow';
import * as t from '../../db/schema.ts';
import type {AdapterContext, AttachmentBytes, CommandRow, OutgoingMail, SentMail, SentQuery, SourceAdapter, SyncResult} from '../../sync/adapter.ts';
import {BACKFILL_SCOPE, readBackfill, readCursor, SENT_BACKFILL_SCOPE, startBackfill, writeBackfill, writeCursor} from '../../sync/cursors.ts';
import {ProviderError} from '../../sync/errors.ts';
import {enqueueJob} from '../../sync/jobs.ts';
import {applyProviderStates, knownProviderIds, upsertMessages} from '../../sync/mailMirror.ts';
import type {FetchedMessage, MessageHeaders, ProviderState} from '../../sync/mailMirror.ts';
import {headerPassStep} from '../../sync/headers.ts';
import type {HeaderRow} from '../../sync/headers.ts';
import {attachmentFromSource, fetchedMessage, parseHeaderBlock} from '../mime.ts';

export interface ImapEndpoint {
  host: string;
  port: number;
  // TLS from the start (iCloud's 993). Plain only for the test server on 127.0.0.1.
  secure: boolean;
}

export const ICLOUD_IMAP: ImapEndpoint = {host: 'imap.mail.me.com', port: 993, secure: true};

export interface SmtpEndpoint {
  host: string;
  port: number;
  // STARTTLS required (iCloud's 587). Off only for the test server on 127.0.0.1.
  requireTLS: boolean;
}

export const ICLOUD_SMTP: SmtpEndpoint = {host: 'smtp.mail.me.com', port: 587, requireTLS: true};

export interface ICloudAdapterOptions {
  endpoint?: ImapEndpoint;
  // Close a pooled connection after 10 minutes unused.
  idleMs?: number;
  // Give up on a connect after 15 seconds.
  connectTimeoutMs?: number;
  // Backfill: messages fetched per step.
  backfillChunk?: number;
  // The header pass: rows per step.
  headerChunk?: number;
  smtp?: SmtpEndpoint;
  // APPEND each sent email to the sent mailbox (true), or leave the copy to iCloud (false).
  appendSent?: boolean;
  // Watch INBOX by IDLE and call this when mail arrives or leaves. Without it, polls only.
  onChange?: (sourceId: number) => void;
}

const DAY_MS = 24 * 60 * 60_000;
const INBOX = 'INBOX';
const SEEN = '\\Seen';

interface Cursor {
  uidValidity: string;
  lastUid: number;
}

const providerId = (uidValidity: string | bigint, uid: number) => `${uidValidity}:${uid}`;
const uidOf = (id: string, uidValidity: string) => (id.startsWith(`${uidValidity}:`) ? Number(id.slice(uidValidity.length + 1)) : null);
// A copy in the sent mailbox: its INBOX-form id behind a prefix.
const SENT_PREFIX = 'sent:';
const isSentCopy = (id: string) => id.startsWith(SENT_PREFIX);
// The sent mailbox's own cursor beside the engine's (INBOX's).
const SENT_CURSOR_SCOPE = 'sent';

/**
 * An IMAP refusal as a ProviderError. A refused login is needs-reconnect (the app password was
 * revoked or mistyped). Server trouble and dropped connections are transient. Anything else the
 * server said no to is permanent, in its own words.
 */
export function imapError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  const e = error as {authenticationFailed?: boolean; serverResponseCode?: string; responseText?: string; response?: string; code?: string; message?: string};
  const said = e.responseText || e.response || e.message || 'iCloud closed the connection.';
  if (e.authenticationFailed || e.serverResponseCode === 'AUTHENTICATIONFAILED' || e.serverResponseCode === 'AUTHORIZATIONFAILED') {
    return new ProviderError('auth', `iCloud refused the app password: ${said.replace(/^\[[A-Z]+\]\s*/, '')}`);
  }
  if (['UNAVAILABLE', 'INUSE', 'SERVERBUG', 'LIMIT', 'OVERQUOTA'].includes(e.serverResponseCode ?? '')) return new ProviderError('transient', `iCloud: ${said}`);
  if (e.code && /^(E[A-Z]+|NoConnection|ClosedAfterConnect.*|ProtocolError|Timeout.*)$/.test(e.code)) return new ProviderError('transient', `iCloud: ${said}`);
  if ((e as {responseStatus?: string}).responseStatus === 'NO' || (e as {responseStatus?: string}).responseStatus === 'BAD') return new ProviderError('permanent', `iCloud: ${said}`);
  return new ProviderError('transient', `iCloud: ${said}`);
}

/** A fault of Setpoint's own thrown while it used the mailbox: its database's, or its code's. */
const isOwnFault = (error: unknown) => error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError || error instanceof SyntaxError
  || (error instanceof Error && String((error as NodeJS.ErrnoException).code ?? '').startsWith('SQLITE_'));

/**
 * An SMTP refusal as a ProviderError, in iCloud's words. A refused login is needs-reconnect. A 4xx
 * reply and a dropped connection are transient, a 5xx permanent ("550 5.1.1 … Recipient address
 * rejected").
 */
export function smtpError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  const e = error as {code?: string; responseCode?: number; response?: string; message?: string};
  const said = (e.response || e.message || 'iCloud closed the connection.').trim();
  if (e.code === 'EAUTH') return new ProviderError('auth', `iCloud refused the app password: ${said}`);
  if (typeof e.responseCode === 'number') return new ProviderError(e.responseCode >= 500 ? 'permanent' : 'transient', `iCloud: ${said}`);
  return new ProviderError('transient', `iCloud: ${said}`);
}

interface Pooled {
  key: string;
  client: Promise<ImapFlow>;
  lastUsed: number;
}

interface Watcher {
  key: string;
  client: ImapFlow;
  // The source's last successful poll: a watcher whose source stopped polling closes.
  lastPolled: number;
}

const credentialKey = (username: string, password: string) => createHash('sha256').update(`${username}\0${password}`).digest('hex');

/**
 * One persistent connection per source. Concurrent callers share the connect in flight. A dead or
 * failed connection is evicted so the next call connects afresh. Idle ones close.
 */
class ImapPool {
  private readonly entries = new Map<number, Pooled>();
  private readonly watchers = new Map<number, Watcher>();
  private readonly options: Required<Pick<ICloudAdapterOptions, 'endpoint' | 'idleMs' | 'connectTimeoutMs'>>;
  private readonly sweeper: NodeJS.Timeout;

  constructor(options: Required<Pick<ICloudAdapterOptions, 'endpoint' | 'idleMs' | 'connectTimeoutMs'>>) {
    this.options = options;
    this.sweeper = setInterval(() => this.closeIdle(), 60_000);
    this.sweeper.unref();
  }

  newClient(username: string, password: string): ImapFlow {
    const {endpoint, connectTimeoutMs} = this.options;
    return new ImapFlow({
      host: endpoint.host, port: endpoint.port, secure: endpoint.secure, auth: {user: username, pass: password}, logger: false,
      connectionTimeout: connectTimeoutMs, greetingTimeout: connectTimeoutMs, socketTimeout: 5 * 60_000, disableAutoIdle: true,
      ...(endpoint.secure ? {} : {doSTARTTLS: false}),
    });
  }

  async get(sourceId: number, username: string, password: string): Promise<ImapFlow> {
    // Keyed by the credentials too, so a reconnect with a new app password never reuses the old session.
    const key = credentialKey(username, password);
    const existing = this.entries.get(sourceId);
    if (existing && existing.key === key) {
      try {
        const client = await existing.client;
        if (client.usable) {
          existing.lastUsed = Date.now();
          return client;
        }
      } catch {
        // Its connect failed. It was evicted, and a fresh one follows.
      }
    }
    if (existing) this.evict(sourceId, existing);
    // Claim the slot before awaiting, so a second caller shares this connect.
    const entry: Pooled = {key, lastUsed: Date.now(), client: Promise.resolve(null as unknown as ImapFlow)};
    entry.client = (async () => {
      const client = this.newClient(username, password);
      client.on('error', () => this.evict(sourceId, entry));
      client.on('close', () => this.evict(sourceId, entry));
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          client.connect(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new ProviderError('transient', 'iCloud didn\'t answer in time.')), this.options.connectTimeoutMs);
          }),
        ]);
        return client;
      } catch (error) {
        this.evict(sourceId, entry);
        client.close();
        throw error;
      } finally {
        clearTimeout(timer);
      }
    })();
    this.entries.set(sourceId, entry);
    return entry.client;
  }

  private evict(sourceId: number, entry: Pooled) {
    if (this.entries.get(sourceId) === entry) this.entries.delete(sourceId);
  }

  /** Whether a source's session is pooled. One iCloud closes leaves the pool as its client sees it go. */
  holds(sourceId: number): boolean {
    return this.entries.has(sourceId);
  }

  /** Drops a source's connection (after an error that may have left it in an unknown state). */
  drop(sourceId: number) {
    const entry = this.entries.get(sourceId);
    if (!entry) return;
    this.entries.delete(sourceId);
    entry.client.then(client => client.close(), () => {});
  }

  /**
   * Keeps a session in IDLE on INBOX for the source, calling `onChange` on EXISTS or EXPUNGE. Called
   * after each successful poll: it starts one if none runs for these credentials.
   */
  watch(sourceId: number, username: string, password: string, onChange: (sourceId: number) => void) {
    const key = credentialKey(username, password);
    const existing = this.watchers.get(sourceId);
    if (existing?.key === key) {
      existing.lastPolled = Date.now();
      return;
    }
    if (existing) this.unwatch(sourceId, existing);
    const watcher: Watcher = {key, client: this.newClient(username, password), lastPolled: Date.now()};
    this.watchers.set(sourceId, watcher);
    const {client} = watcher;
    client.on('exists', () => onChange(sourceId));
    client.on('expunge', () => onChange(sourceId));
    client.on('error', () => this.unwatch(sourceId, watcher));
    client.on('close', () => this.unwatch(sourceId, watcher));
    void (async () => {
      try {
        await client.connect();
        await client.mailboxOpen(INBOX);
        // imapflow ends an IDLE with a NOOP at each socket timeout (5 minutes): IDLE again. A refused
        // IDLE answers false rather than throwing, and ends the watcher.
        while (client.usable && this.watchers.get(sourceId) === watcher) if ((await client.idle()) === false) break;
      } catch {
        // Dropped; the next poll starts another.
      }
      this.unwatch(sourceId, watcher);
    })();
  }

  private unwatch(sourceId: number, watcher: Watcher) {
    if (this.watchers.get(sourceId) !== watcher) return;
    this.watchers.delete(sourceId);
    watcher.client.close();
  }

  private closeIdle() {
    const now = Date.now();
    for (const [sourceId, watcher] of this.watchers) if (now - watcher.lastPolled > this.options.idleMs) this.unwatch(sourceId, watcher);
    for (const [sourceId, entry] of this.entries) {
      if (now - entry.lastUsed > this.options.idleMs) {
        this.entries.delete(sourceId);
        entry.client.then(client => client.logout().catch(() => client.close()), () => {});
      }
    }
  }

  async closeAll() {
    clearInterval(this.sweeper);
    for (const [sourceId, watcher] of this.watchers) this.unwatch(sourceId, watcher);
    const entries = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(entries.map(entry => entry.client.then(client => client.logout().catch(() => client.close()), () => {})));
  }
}

export class ICloudAdapter implements SourceAdapter {
  private readonly pool: ImapPool;
  private readonly backfillChunk: number;
  private readonly headerChunk: number;
  private readonly smtp: SmtpEndpoint;
  private readonly appendSent: boolean;
  private readonly connectTimeoutMs: number;
  private readonly locks = new Map<number, Promise<unknown>>();
  private readonly onChange: ((sourceId: number) => void) | undefined;

  constructor(options: ICloudAdapterOptions = {}) {
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
    this.pool = new ImapPool({endpoint: options.endpoint ?? ICLOUD_IMAP, idleMs: options.idleMs ?? 10 * 60_000, connectTimeoutMs: this.connectTimeoutMs});
    this.backfillChunk = options.backfillChunk ?? 50;
    this.headerChunk = options.headerChunk ?? 200;
    this.smtp = options.smtp ?? ICLOUD_SMTP;
    this.appendSent = options.appendSent ?? true;
    this.onChange = options.onChange;
  }

  /** Connect iCloud: logs in once with the app password, outside the pool. Throws the refusal. */
  async verify(username: string, password: string): Promise<void> {
    const client = this.pool.newClient(username, password);
    try {
      await client.connect();
      await client.logout();
    } catch (error) {
      client.close();
      throw imapError(error);
    }
  }

  /** Whether a session for the source is pooled, for a test to wait until iCloud's close has reached it. */
  pooled(sourceId: number): boolean {
    return this.pool.holds(sourceId);
  }

  async close() {
    await this.pool.closeAll();
  }

  /** The source's pooled connection, used under one mailbox lock. An aborted check closes it. */
  private async withMailbox<T>(context: AdapterContext, mailbox: string, work: (client: ImapFlow) => Promise<T>): Promise<T> {
    const credentials = context.credentials();
    if (!credentials || credentials.kind !== 'app_password') throw new ProviderError('auth', 'iCloud has no app password; reconnect it in Settings › Accounts.');
    let client: ImapFlow;
    try {
      client = await this.pool.get(context.source.id, credentials.username, credentials.password);
    } catch (error) {
      throw imapError(error);
    }
    const abort = () => this.pool.drop(context.source.id);
    context.signal.addEventListener('abort', abort, {once: true});
    try {
      const lock = await client.getMailboxLock(mailbox);
      try {
        return await work(client);
      } finally {
        lock.release();
      }
    } catch (error) {
      const own = isOwnFault(error);
      const failure = own ? error : imapError(error);
      if (own || (failure as ProviderError).kind === 'transient') this.pool.drop(context.source.id);
      throw failure;
    } finally {
      context.signal.removeEventListener('abort', abort);
    }
  }

  private async locked<T>(context: AdapterContext, work: () => Promise<T>): Promise<T> {
    const id = context.source.id;
    const run = (this.locks.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    this.locks.set(id, run);
    try {
      return await run;
    } finally {
      if (this.locks.get(id) === run) this.locks.delete(id);
    }
  }

  async sync(context: AdapterContext, cursor: string | null): Promise<SyncResult> {
    return this.locked(context, () => this.poll(context, cursor));
  }

  async sweep(context: AdapterContext): Promise<void> {
    await this.locked(context, async () => {
      const result = await this.poll(context, readCursor(context.store, context.source.id));
      if (result.cursor) writeCursor(context.store, context.source.id, result.cursor);
    });
  }

  private accountId(context: AdapterContext): number {
    if (context.source.accountId === null) throw new ProviderError('permanent', 'This iCloud source has no account.');
    return context.source.accountId;
  }

  private async poll(context: AdapterContext, raw: string | null): Promise<SyncResult> {
    const {result, sent} = await this.pollInbox(context, raw);
    if (sent) await this.withMailbox(context, sent, client => this.pollSent(context, client, sent));
    const credentials = context.credentials();
    if (this.onChange && credentials?.kind === 'app_password') this.pool.watch(context.source.id, credentials.username, credentials.password, this.onChange);
    return result;
  }

  private async pollInbox(context: AdapterContext, raw: string | null): Promise<{result: SyncResult; sent: string | null}> {
    const {store} = context;
    const accountId = this.accountId(context);
    return this.withMailbox(context, INBOX, async client => {
      // Selected again on purpose, because the pooled session's view of UIDVALIDITY and UIDNEXT is
      // from its last SELECT, which may be hours old.
      const mailbox = await client.mailboxOpen(INBOX);
      if (!mailbox) throw new ProviderError('transient', 'iCloud didn\'t open the inbox.');
      const uidValidity = String(mailbox.uidValidity);
      let cursor = raw ? JSON.parse(raw) as Cursor : null;
      if (!cursor || cursor.uidValidity !== uidValidity) {
        // First run, or every UID changed: backfill the window again, newest first.
        const since = new Date(store.now().getTime() - 365 * DAY_MS);
        const uids = await search(client, {since});
        const pending = uids.filter(uid => uid < mailbox.uidNext).sort((a, b) => b - a);
        startBackfill(store, context.source.id, pending.length, {uidValidity, pending});
        cursor = {uidValidity, lastUid: mailbox.uidNext - 1};
      }

      // New mail since the last UID seen ("n:*" always names the last message, so filter).
      const arrived = (await search(client, {uid: `${cursor.lastUid + 1}:*`})).filter(uid => uid > cursor!.lastUid);
      if (arrived.length) {
        upsertMessages(store, accountId, await fetchSources(client, arrived, uidValidity, store.now()), {matchByRfc822Id: true, threadsByHeaders: true});
        cursor = {uidValidity, lastUid: Math.max(cursor.lastUid, ...arrived)};
      }

      // Read state and presence for everything in INBOX.
      const present = new Map<string, ProviderState>();
      // An empty INBOX has no "1:*" to fetch (some servers answer BAD).
      if (mailbox.exists > 0) {
        for await (const message of client.fetch('1:*', {uid: true, flags: true}, {uid: true})) {
          present.set(providerId(uidValidity, message.uid), {unread: !message.flags?.has(SEEN), trashed: false, archived: false});
        }
      }
      // Sent-only rows were never in INBOX: their presence is the sent mailbox's.
      const recorded = store.db.select({providerId: t.messages.providerId, trashRef: t.messages.trashRef, unread: t.messages.unread})
        .from(t.messages).where(and(eq(t.messages.accountId, accountId), eq(t.messages.received, true))).all();
      const states = new Map(present);
      for (const row of recorded) {
        if (present.has(row.providerId)) continue;
        // Gone from INBOX: in Trash if Setpoint put it there, otherwise moved away in Apple Mail.
        states.set(row.providerId, {unread: row.unread, trashed: row.trashRef !== null, archived: row.trashRef === null});
      }
      applyProviderStates(store, accountId, states);

      await this.backfillStep(context, client, uidValidity, INBOX_COPIES);
      await headerPassStep(store, {id: context.source.id, accountId}, this.headerChunk, rows => readHeaders(client, rows, uidValidity));
      return {result: {cursor: JSON.stringify(cursor)}, sent: await sentMailbox(client)};
    });
  }

  /** The sent mailbox, selected: new sent mail, presence, and a step of its backfill. */
  private async pollSent(context: AdapterContext, client: ImapFlow, path: string) {
    const {store} = context;
    const accountId = this.accountId(context);
    const mailbox = await client.mailboxOpen(path);
    if (!mailbox) throw new ProviderError('transient', `iCloud didn't open ${path}.`);
    const uidValidity = String(mailbox.uidValidity);
    const raw = readCursor(store, context.source.id, SENT_CURSOR_SCOPE);
    let cursor = raw ? JSON.parse(raw) as Cursor : null;
    if (!cursor || cursor.uidValidity !== uidValidity || !readBackfill(store, context.source.id, SENT_BACKFILL_SCOPE)) {
      const since = new Date(store.now().getTime() - 365 * DAY_MS);
      const pending = (await search(client, {since})).filter(uid => uid < mailbox.uidNext).sort((a, b) => b - a);
      startBackfill(store, context.source.id, pending.length, {uidValidity, pending}, SENT_BACKFILL_SCOPE);
      cursor = {uidValidity, lastUid: mailbox.uidNext - 1};
    }

    const arrived = (await search(client, {uid: `${cursor.lastUid + 1}:*`})).filter(uid => uid > cursor!.lastUid);
    if (arrived.length) {
      upsertMessages(store, accountId, await fetchSources(client, arrived, uidValidity, store.now(), SENT_COPIES), {matchByRfc822Id: true, sentCopy: true, threadsByHeaders: true});
      cursor = {uidValidity, lastUid: Math.max(cursor.lastUid, ...arrived)};
    }

    // Presence: a sent-only row of this UIDVALIDITY gone from the mailbox was deleted (or moved) in
    // Apple Mail, so it leaves Sent as trashed mail does. One back again is untrashed.
    const present = new Set(mailbox.exists > 0 ? await search(client, {all: true}) : []);
    const prefix = `${SENT_PREFIX}${uidValidity}:`;
    const states = new Map<string, ProviderState>();
    for (const row of store.db.select({providerId: t.messages.providerId}).from(t.messages)
      .where(and(eq(t.messages.accountId, accountId), eq(t.messages.received, false))).all()) {
      if (!row.providerId.startsWith(prefix)) continue;
      states.set(row.providerId, {unread: false, trashed: !present.has(Number(row.providerId.slice(prefix.length))), archived: false});
    }
    applyProviderStates(store, accountId, states);

    await this.backfillStep(context, client, uidValidity, SENT_COPIES);
    writeCursor(store, context.source.id, JSON.stringify(cursor), SENT_CURSOR_SCOPE);
  }

  private async backfillStep(context: AdapterContext, client: ImapFlow, uidValidity: string, copies: Copies) {
    const {store} = context;
    const state = readBackfill<{uidValidity: string; pending: number[]}>(store, context.source.id, copies.scope);
    if (!state || state.done || !state.cursor || state.cursor.uidValidity !== uidValidity) return;
    const chunk = state.cursor.pending.slice(0, this.backfillChunk);
    const rest = state.cursor.pending.slice(this.backfillChunk);
    const accountId = this.accountId(context);
    const id = (uid: number) => copies.prefix + providerId(uidValidity, uid);
    const known = knownProviderIds(store, accountId, chunk.map(id));
    const wanted = chunk.filter(uid => !known.has(id(uid)));
    if (wanted.length) {
      upsertMessages(store, accountId, await fetchSources(client, wanted, uidValidity, store.now(), copies), {backfill: true, matchByRfc822Id: true, sentCopy: copies.sent, threadsByHeaders: true});
    }
    const done = rest.length === 0;
    const fetched = state.fetched + chunk.length;
    writeBackfill(store, context.source.id, {
      ...state, fetched, done, cursor: {uidValidity, pending: rest}, finishedAt: done ? store.now().toISOString() : null,
    }, copies.scope);
    if (!done) enqueueJob(store, {kind: 'sync', key: `${copies.key}:${context.source.id}:${fetched}`, sourceId: context.source.id});
  }

  /** An attachment: the message's source (UID FETCH BODY[]) again, and the part the sync's parse named. */
  async attachment(context: AdapterContext, message: {providerId: string}, attachmentId: string): Promise<AttachmentBytes | null> {
    const source = await this.source(context, message);
    return source ? attachmentFromSource(source, attachmentId) : null;
  }

  /** The message's source (UID FETCH BODY[]) again, from INBOX or, for a sent copy, the sent mailbox. */
  async source(context: AdapterContext, message: {providerId: string}): Promise<Buffer | null> {
    const sent = isSentCopy(message.providerId);
    const mailbox = sent ? await this.withMailbox(context, INBOX, client => sentMailbox(client)) : INBOX;
    if (!mailbox) return null;
    const id = sent ? message.providerId.slice(SENT_PREFIX.length) : message.providerId;
    return this.withMailbox(context, mailbox, async client => {
      const uid = uidOf(id, String(client.mailbox && client.mailbox.uidValidity));
      if (uid === null) return null;
      let source: Buffer | undefined;
      for await (const fetched of client.fetch(String(uid), {uid: true, source: true}, {uid: true})) source = fetched.source;
      return source ?? null;
    });
  }

  /**
   * Sends over SMTP, the envelope naming every recipient and the delivered copy no Bcc line, then
   * files the copy in the sent mailbox. A failed append doesn't undo a send iCloud accepted: the
   * row waits for the sent mailbox's poll instead.
   */
  async send(context: AdapterContext, mail: OutgoingMail): Promise<SentMail> {
    const credentials = context.credentials();
    if (!credentials || credentials.kind !== 'app_password') throw new ProviderError('auth', 'iCloud has no app password; reconnect it in Settings › Accounts.');
    const transport = createTransport({
      host: this.smtp.host, port: this.smtp.port, secure: false, requireTLS: this.smtp.requireTLS, ignoreTLS: !this.smtp.requireTLS,
      auth: {user: credentials.username, pass: credentials.password},
      connectionTimeout: this.connectTimeoutMs, greetingTimeout: this.connectTimeoutMs, socketTimeout: 60_000,
    });
    try {
      await transport.sendMail({envelope: {from: mail.sender, to: mail.recipients}, raw: mail.delivered});
    } catch (error) {
      throw smtpError(error);
    } finally {
      transport.close();
    }
    const pending: SentMail = {providerId: `${SENT_PREFIX}pending:${mail.rfc822Id}`, threadId: null};
    if (!this.appendSent) return pending;
    try {
      return await this.fileSent(context, mail) ?? pending;
    } catch {
      return pending;
    }
  }

  /** APPENDs the copy to the sent mailbox unless one with its Message-ID is there. Its id, when iCloud says. */
  private async fileSent(context: AdapterContext, mail: OutgoingMail): Promise<SentMail | null> {
    const path = await this.withMailbox(context, INBOX, client => sentMailbox(client));
    if (!path) return null;
    return this.withMailbox(context, path, async client => {
      const uidValidity = String(client.mailbox && client.mailbox.uidValidity);
      const there = (await search(client, {header: {'message-id': mail.rfc822Id}})).at(-1);
      if (there !== undefined) return {providerId: SENT_PREFIX + providerId(uidValidity, there), threadId: null};
      const appended = await client.append(path, mail.raw, [SEEN], context.store.now());
      if (!appended || !appended.uid) return null;
      return {providerId: SENT_PREFIX + providerId(appended.uidValidity ?? uidValidity, appended.uid), threadId: null};
    });
  }

  /** The sent mailbox's copy with this Message-ID. iCloud's copy may come late, so "none" is never certain. */
  async findSent(context: AdapterContext, {rfc822Id}: SentQuery): Promise<{sent: SentMail | null; certain: boolean}> {
    const path = await this.withMailbox(context, INBOX, client => sentMailbox(client));
    if (!path) return {sent: null, certain: false};
    return this.withMailbox(context, path, async client => {
      const uidValidity = String(client.mailbox && client.mailbox.uidValidity);
      const uid = (await search(client, {header: {'message-id': rfc822Id}})).at(-1);
      return {sent: uid === undefined ? null : {providerId: SENT_PREFIX + providerId(uidValidity, uid), threadId: null}, certain: false};
    });
  }

  async execute(context: AdapterContext, command: CommandRow): Promise<void> {
    const {store} = context;
    const rows = command.kind === 'mark_all_read'
      ? store.db.select().from(t.messages).where(inArray(t.messages.id, (command.payload.message_ids ?? []) as number[])).all()
      : store.db.select().from(t.messages).where(eq(t.messages.id, command.targetId)).all();
    if (!rows.length) throw new ProviderError('permanent', 'That email is no longer in Setpoint.');

    if (command.kind === 'untrash') return this.untrash(context, rows[0]!);
    // A sent-only email's copy is in the sent mailbox, under its id without the prefix.
    const sent = rows.every(row => isSentCopy(row.providerId));
    const mailbox = sent ? await this.withMailbox(context, INBOX, client => sentMailbox(client)) : INBOX;
    if (!mailbox) throw new ProviderError('permanent', 'iCloud no longer has a sent mailbox.');
    await this.withMailbox(context, mailbox, async client => {
      const uidValidity = String(client.mailbox && client.mailbox.uidValidity);
      const uids = rows.map(row => uidOf(sent ? row.providerId.slice(SENT_PREFIX.length) : row.providerId, uidValidity)).filter((uid): uid is number => uid !== null);
      if (!uids.length) throw new ProviderError('permanent', 'That email has moved in iCloud since Setpoint last looked; it will catch up at the next check.');
      const range = uids.join(',');
      switch (command.kind) {
        case 'open':
        case 'mark_read':
        case 'mark_all_read':
          return expect(await client.messageFlagsAdd(range, [SEEN], {uid: true}), 'mark it read');
        case 'mark_unread':
          return expect(await client.messageFlagsRemove(range, [SEEN], {uid: true}), 'mark it unread');
        case 'trash': {
          // A written rule's Trash with Mark read: seen first, as the user's Mark read does.
          if (command.payload.mark_read === true) expect(await client.messageFlagsAdd(range, [SEEN], {uid: true}), 'mark it read');
          const trash = await trashMailbox(client);
          const moved = await client.messageMove(range, trash, {uid: true});
          if (!moved) throw new ProviderError('permanent', `iCloud couldn't move it to ${trash}.`);
          const trashUid = moved.uidMap?.get(uids[0]!);
          store.db.update(t.messages).set({trashRef: trashUid && moved.uidValidity ? providerId(moved.uidValidity, trashUid) : `${trash}:?`})
            .where(eq(t.messages.id, rows[0]!.id)).run();
          return;
        }
        default:
          throw new ProviderError('permanent', `iCloud can't carry out ${command.kind}.`);
      }
    });
  }

  /**
   * Undo: back from Trash to INBOX, found by the UID Trash gave it, or else by its Message-ID. A
   * sent-only email goes back to the sent mailbox, its id keeping the sent prefix.
   */
  private async untrash(context: AdapterContext, row: typeof t.messages.$inferSelect) {
    const {store} = context;
    const sent = isSentCopy(row.providerId);
    const [pool, home] = await this.withMailbox(context, INBOX, async client => [await trashMailbox(client), sent ? await sentMailbox(client) : INBOX] as const);
    if (!home) throw new ProviderError('permanent', 'iCloud no longer has a sent mailbox.');
    await this.withMailbox(context, pool, async client => {
      const trashValidity = String(client.mailbox && client.mailbox.uidValidity);
      let uid = row.trashRef ? uidOf(row.trashRef, trashValidity) : null;
      if (uid === null && row.rfc822Id) uid = (await search(client, {header: {'message-id': row.rfc822Id}})).at(-1) ?? null;
      if (uid === null) throw new ProviderError('permanent', 'iCloud no longer has it in Deleted Messages.');
      const moved = await client.messageMove(String(uid), home, {uid: true});
      if (!moved) throw new ProviderError('permanent', sent ? 'iCloud couldn\'t move it back to Sent.' : 'iCloud couldn\'t move it back to the inbox.');
      const homeUid = moved.uidMap?.get(uid);
      // Its new UID there. Without UIDPLUS the next poll finds it by Message-ID.
      store.db.update(t.messages).set({trashRef: null, ...(homeUid && moved.uidValidity ? {providerId: (sent ? SENT_PREFIX : '') + providerId(moved.uidValidity, homeUid)} : {})})
        .where(eq(t.messages.id, row.id)).run();
    });
  }
}

function expect(result: boolean, what: string) {
  if (!result) throw new ProviderError('permanent', `iCloud couldn't ${what}.`);
}

async function search(client: ImapFlow, query: Parameters<ImapFlow['search']>[0]): Promise<number[]> {
  const result = await client.search(query, {uid: true});
  // A failed SEARCH isn't an empty inbox.
  if (result === false) throw new ProviderError('transient', 'iCloud\'s search failed.');
  return Array.isArray(result) ? result : [];
}

/** The mailbox iCloud flags as \Sent ("Sent Messages"), or null when the account has none. */
async function sentMailbox(client: ImapFlow): Promise<string | null> {
  const folders = await client.list();
  return folders.find(folder => folder.specialUse === '\\Sent')?.path
    ?? folders.find(folder => /^(sent messages|sent)$/i.test(folder.path))?.path
    ?? null;
}

/** The mailbox iCloud flags as \Trash ("Deleted Messages"), not always "Trash". */
async function trashMailbox(client: ImapFlow): Promise<string> {
  const folders = await client.list();
  return folders.find(folder => folder.specialUse === '\\Trash')?.path
    ?? folders.find(folder => /^(deleted messages|trash)$/i.test(folder.path))?.path
    ?? 'Deleted Messages';
}

/**
 * The header pass's rows by UID FETCH BODY.PEEK[HEADER] (leaving \Seen alone), those still in INBOX
 * under this UIDVALIDITY. A row from an older UIDVALIDITY, or moved out of INBOX, is left out.
 */
async function readHeaders(client: ImapFlow, rows: HeaderRow[], uidValidity: string): Promise<Map<number, MessageHeaders>> {
  const byUid = new Map<number, number>();
  for (const row of rows) {
    const uid = uidOf(row.providerId, uidValidity);
    if (uid !== null) byUid.set(uid, row.id);
  }
  const found = new Map<number, MessageHeaders>();
  if (!byUid.size) return found;
  const blocks: {uid: number; headers: Buffer}[] = [];
  for await (const message of client.fetch([...byUid.keys()].join(','), {uid: true, headers: true}, {uid: true})) {
    if (message.headers) blocks.push({uid: message.uid, headers: message.headers});
  }
  for (const block of blocks) {
    const id = byUid.get(block.uid);
    if (id !== undefined) found.set(id, await parseHeaderBlock(block.headers));
  }
  return found;
}

/** Which mailbox's copies a fetch reads: INBOX's, or the sent mailbox's, with their ids, backfill and job keys. */
interface Copies {
  prefix: string;
  sent: boolean;
  scope: string;
  key: string;
}
const INBOX_COPIES: Copies = {prefix: '', sent: false, scope: BACKFILL_SCOPE, key: 'backfill'};
const SENT_COPIES: Copies = {prefix: SENT_PREFIX, sent: true, scope: SENT_BACKFILL_SCOPE, key: 'sent'};

/** Whole messages by UID, parsed for the record. A sent copy is sent and, as far as it knows, not received. */
async function fetchSources(client: ImapFlow, uids: number[], uidValidity: string, now: Date, copies: Copies = INBOX_COPIES): Promise<FetchedMessage[]> {
  const fetched: FetchMessageObject[] = [];
  for await (const message of client.fetch(uids.join(','), {uid: true, flags: true, internalDate: true, source: true}, {uid: true})) fetched.push(message);
  const out: FetchedMessage[] = [];
  for (const message of fetched) {
    if (!message.source) continue;
    const internal = message.internalDate ? new Date(message.internalDate) : null;
    out.push(await fetchedMessage('icloud', message.source, {
      providerId: copies.prefix + providerId(uidValidity, message.uid), receivedAt: internal && Number.isFinite(internal.getTime()) ? internal.toISOString() : null,
      unread: !message.flags?.has(SEEN), trashed: false, archived: false, ...(copies.sent ? {sent: true, received: false} : {}),
    }, now));
  }
  return out;
}

