// Alfred's check-ins, run on the sync engine as `check_in` jobs, with the server's other timed work.
// Each tick queues a job for every upcoming check-in whose time has come (the store's clock, so a
// test holds it), and once a minute archives the chats left untouched past Settings › Alfred's time
// (chats.ts › archiveIdle).
//
// A run is one Alfred question in a new chat of its own, named after the check-in ("Check-in ·
// Jordan's reply"), from the context saved when it was set up and nothing else: the source chat's
// transcript isn't read again. Its answer makes it Ready to read, or, when Alfred says there's
// nothing to read, closes it quietly. Asked again (chats.ts › askAgain), it runs again at the new
// time in that same chat, a new turn after what was said there: a fresh start from the saved context
// that is also told, as words, each earlier run's finding and each follow-up the user asked there.
// Its chat deleted meanwhile, it starts a new one. A provider failure is tried again on the engine's retry
// policy; one past its retries, or one that can't be asked at all (no key), is Ready to read with
// its error, and no chat. A restart while one runs runs it again (the engine requeues it).
//
// A reminder (set_from 'reminder', settingCheckIns.ts) rests on nothing and has nothing to check: at
// its time it is Ready to read with its words, with no model call and no chat, so it needs no key
// and never closes quietly. Asked again, it arrives the same way.
//
// One asked for "only if it's not done" is decided once at its time: every task its condition names
// done (domain/checkInCondition.ts), it closes as skipped, with no run and no push; otherwise it runs,
// told how each named task stands (a deleted one is gone, and he says so). A task unticked after
// that leaves it closed.
//
// Ready to read sends a push (Settings › Notifications' Alfred's check-ins): the check-in's name, and
// the finding's first sentence with a tap opening the run's chat, or "Couldn't check: …" (a
// reminder's own words) with one opening Check-ins. A quiet close, or a failure still to be tried again, sends nothing.
import {and, asc, eq, inArray, lte} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import {firstSentence, runChatName, runOpening} from '../domain/alfredChats.ts';
import {localDay, localTime} from '../domain/time.ts';
import {SetpointError} from '../errors.ts';
import type {Notification, Notifier} from '../notify/index.ts';
import {isoNow, noteLive, transaction} from '../store.ts';
import type {Store} from '../store.ts';
import type {JobWorker, SyncEngine} from '../sync/engine.ts';
import {ProviderError} from '../sync/errors.ts';
import {enqueueJob, failJob, finishJob, hasActiveJob} from '../sync/jobs.ts';
import type {Job} from '../sync/jobs.ts';
import {askRun} from './ask.ts';
import type {AlfredOptions} from './ask.ts';
import {archiveIdle, conditionStates} from './chats.ts';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ARCHIVE_EVERY_MS = 60_000;
const keyOf = (id: number) => `check_in:${id}`;

/** "Mon 2026-10-05 11:20", in the user's zone. */
function when(instant: string, timeZone: string): string {
  const day = localDay(instant, timeZone);
  return `${WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]} ${day} ${localTime(instant, timeZone)}`;
}

/** Queues each upcoming check-in whose time has come, once. The ids queued. */
export function queueDueCheckIns(store: Store): number[] {
  const due = store.db.select({id: t.alfredCheckIns.id}).from(t.alfredCheckIns)
    .where(and(eq(t.alfredCheckIns.status, 'upcoming'), lte(t.alfredCheckIns.dueAt, isoNow(store)))).all();
  return due.filter(({id}) => !hasActiveJob(store, keyOf(id)) && enqueueJob(store, {kind: 'check_in', key: keyOf(id)})).map(({id}) => id);
}

export class CheckInWorker implements JobWorker {
  readonly kind = 'check_in' as const;
  private readonly store: Store;
  private readonly alfred: AlfredOptions;
  // The engine, read when a run asks (it's built after this worker): a PDF's bytes and an invite come through it.
  private readonly engine: () => SyncEngine | null;
  private readonly notifier: Notifier | null;
  private archivedAt = Number.NEGATIVE_INFINITY;

  constructor({store, alfred = {}, engine = () => null, notifier = null}: {store: Store; alfred?: Omit<AlfredOptions, 'engine'>; engine?: () => SyncEngine | null; notifier?: Notifier | null}) {
    this.store = store;
    this.alfred = alfred;
    this.engine = engine;
    this.notifier = notifier;
  }

  schedule() {
    queueDueCheckIns(this.store);
    const now = this.store.now().getTime();
    if (now - this.archivedAt < ARCHIVE_EVERY_MS) return;
    this.archivedAt = now;
    archiveIdle(this.store);
  }

  async run(job: Job) {
    const {store} = this;
    const id = Number(job.key.slice('check_in:'.length));
    const row = store.db.select().from(t.alfredCheckIns).where(eq(t.alfredCheckIns.id, id)).get();
    // Deleted, changed to later, or already run.
    if (!row || row.status !== 'upcoming' || row.dueAt > isoNow(store)) return finishJob(store, job.id);
    // A reminder has nothing to check: Ready to read with its words, with no run, no chat and no key needed.
    if (row.setFrom === 'reminder') {
      const ranAt = isoNow(store);
      transaction(store, () => {
        store.db.update(t.alfredCheckIns).set({status: 'ready', ranAt, error: null}).where(eq(t.alfredCheckIns.id, id)).run();
        finishJob(store, job.id);
        noteLive(store, {type: 'alfred', conversations: row.conversationId ? [row.conversationId] : [], check_ins: [id]});
      });
      return this.push({kind: 'check_in', title: row.title, body: row.what, link: {to: 'check_ins'}, dedupe: `check_in:${id}:${ranAt}`});
    }
    // "Only if it's not done", decided once: every named task done closes it, skipped, with no run and no push.
    const condition = conditionStates(store, [row]).get(id)!;
    if (condition.met) {
      transaction(store, () => {
        const now = isoNow(store);
        store.db.update(t.alfredCheckIns).set({status: 'closed', closedAs: 'skipped', closedAt: now}).where(eq(t.alfredCheckIns.id, id)).run();
        finishJob(store, job.id);
        noteLive(store, {type: 'alfred', conversations: [row.conversationId, row.runConversationId].filter((one): one is number => one !== null), check_ins: [id]});
      });
      return;
    }
    const gone = new Set(row.condition.length
      ? store.db.select({id: t.items.id}).from(t.items).where(inArray(t.items.id, row.condition.map(task => task.item_id))).all().map(one => one.id)
      : []);
    const emails = row.sourceIds.length
      ? store.db.select().from(t.messages).where(inArray(t.messages.id, row.sourceIds)).all()
      : [];
    // Asked again: its chat, if still there, and what was said in it.
    const chat = row.runConversationId;
    const said = chat === null ? [] : store.db.select({id: t.alfredTurns.id, at: t.alfredTurns.at, question: t.alfredTurns.question, answer: t.alfredTurns.answer})
      .from(t.alfredTurns).where(eq(t.alfredTurns.conversationId, chat)).orderBy(asc(t.alfredTurns.id)).all();
    // A chat whose runs weren't kept (the dev sample's): its first turn was the run.
    const before = row.runs.length || !said[0] ? row.runs : [{turn_id: said[0].id, ran_at: row.ranAt ?? said[0].at}];
    const runTurns = new Set(before.map(one => one.turn_id));
    const opening = runOpening({
      what: row.what, asked: row.asked, askedWhen: when(row.askedAt, store.timeZone), note: row.note, sheet: row.setFrom,
      emails: emails.map(email => `message_id ${email.id}: ${email.sent ? 'You' : email.organisation ?? email.fromName}, ${JSON.stringify(email.subject)}, ${when(email.receivedAt, store.timeZone)}`),
      items: row.itemSources.map(item => `${item.kind} ${JSON.stringify(item.title)}${item.date ? ` on ${item.date}` : ''} (key ${item.key})`),
      condition: condition.tasks.map(task => `task ${JSON.stringify(task.title)}${task.day ? ` due ${task.day} when it was set` : ''} (key ${task.item_id}) ${!gone.has(task.item_id) ? 'was deleted' : task.done ? 'is done' : 'is open'}`),
      earlier: said.map(turn => ({at: when(turn.at, store.timeZone), run: runTurns.has(turn.id), question: turn.question, answer: turn.answer})),
    });
    // Set once the run is Ready to read, and sent after its write: a push that fails can't undo it.
    let ready: Notification | null = null;
    try {
      await askRun(store, row.what, {
        name: runChatName(row.title), opening, seen: row.sourceIds, chat: said.length ? chat : null,
        settle: (conversationId, turnId, answer) => {
          const ranAt = isoNow(store);
          const finding = answer.text ? firstSentence(answer.text) : 'Couldn’t find it in your mail or calendar.';
          const runs = [...(conversationId === chat ? before : []), {turn_id: turnId, ran_at: ranAt}];
          store.db.update(t.alfredCheckIns).set(answer.quiet
            ? {status: 'closed', closedAs: 'quiet', closedAt: ranAt, ranAt, runConversationId: conversationId, finding, error: null, runs}
            : {status: 'ready', ranAt, runConversationId: conversationId, finding, error: null, runs}).where(eq(t.alfredCheckIns.id, id)).run();
          if (!answer.quiet) ready = {kind: 'check_in', title: row.title, body: finding, link: {to: 'chat', id: conversationId}, dedupe: `check_in:${id}:${ranAt}`};
          finishJob(store, job.id);
          noteLive(store, {type: 'alfred', conversations: row.conversationId ? [row.conversationId] : [], check_ins: [id]});
        },
      }, {...this.alfred, engine: this.engine()});
    } catch (error) {
      // A provider's failure is tried again later; anything else, and one past its retries, says why.
      if (error instanceof SetpointError && error.code === 'alfred_failed' && failJob(store, job, new ProviderError('transient', error.message))) return;
      const message = error instanceof Error ? error.message : String(error);
      if (!(error instanceof SetpointError)) console.error('Check-in', error);
      const ranAt = isoNow(store);
      transaction(store, () => {
        store.db.update(t.alfredCheckIns).set({status: 'ready', ranAt, error: message}).where(eq(t.alfredCheckIns.id, id)).run();
        finishJob(store, job.id);
        noteLive(store, {type: 'alfred', conversations: [], check_ins: [id]});
      });
      ready = {kind: 'check_in', title: row.title, body: `Couldn’t check: ${message}`, link: {to: 'check_ins'}, dedupe: `check_in:${id}:${ranAt}`};
    }
    if (ready) await this.push(ready);
  }

  /** Sends a run's push. Logged by notify(); anything it throws is only logged, as the run stands. */
  private async push(notification: Notification) {
    try {
      await this.notifier?.notify(notification);
    } catch (error) {
      console.error('Check-in push', error);
    }
  }
}
