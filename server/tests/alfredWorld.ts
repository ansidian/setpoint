// Alfred's page's server checks' world: the sample with no chats yet, a key, Setpoint's routes and
// the check-ins' worker, the streaming fake, and a check-in set up or run by hand.
import {eq} from 'drizzle-orm';
import {CheckInWorker} from '../src/alfred/checkIns.ts';
import * as t from '../src/db/schema.ts';
import {Notifier} from '../src/notify/index.ts';
import {setSecret} from '../src/secrets/store.ts';
import {isoNow} from '../src/store.ts';
import {claimDueJobs} from '../src/sync/jobs.ts';
import {FAKE_KEYS, fakeModels} from './fakeModels.ts';
import type {FakeAnswer, FakeRequest} from './fakeModels.ts';
import {signedIn, world} from './helpers.ts';
import type {World} from './helpers.ts';

export const MINUTE = 60_000;
export const PUBLIC = 'https://setpoint.example.com';
export const DAY = 24 * 60 * MINUTE;

/** The sample's world with no chats yet, a key, and Setpoint's routes. */
export async function pageWorld() {
  const fake = await fakeModels();
  const w = world({seed: true});
  w.store.db.delete(t.alfredCheckIns).run();
  w.store.db.delete(t.alfredConversations).run();
  setSecret(w.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
  const options = {endpoints: fake.endpoints, timeoutMs: 2000};
  const c = await signedIn(w, {alfred: options});
  // Pushes go to whatever device a test sets up (none until then), tapping through to this origin.
  const notifier = new Notifier(w.store, {publicUrl: PUBLIC});
  return {w, c, fake, worker: new CheckInWorker({store: w.store, alfred: options, notifier})};
}

/** The answer tool's call, with the fields given. */
export const answer = (input: Record<string, unknown>): FakeAnswer => ({calls: [{name: 'answer', input: {found: true, source_ids: [], ...input}}]});
/** What a request's latest user message says. */
export const lastText = (request: FakeRequest) => {
  const last = (request.body.messages as {content: string | {type: string; text?: string}[]}[]).at(-1)!;
  return typeof last.content === 'string' ? last.content : last.content.filter(block => block.type === 'text').map(block => block.text).join('');
};
export const idOf = (w: World, subject: string) => w.store.db.select().from(t.messages).where(eq(t.messages.subject, subject)).get()!.id;
export const chatRow = (w: World, id: number) => w.store.db.select().from(t.alfredConversations).where(eq(t.alfredConversations.id, id)).get();
export const checkInRow = (w: World, id: number) => w.store.db.select().from(t.alfredCheckIns).where(eq(t.alfredCheckIns.id, id)).get()!;

/** A check-in set up in `conversationId`, due `inMs` from now. */
export function setUp(w: World, conversationId: number | null, inMs: number, fields: Partial<typeof t.alfredCheckIns.$inferInsert> = {}): number {
  const now = isoNow(w.store);
  return w.store.db.insert(t.alfredCheckIns).values({
    conversationId, title: 'Parkside’s confirmation', what: 'Has Parkside confirmed the signed renewal?', asked: 'Check Monday that Parkside has it',
    askedAt: now, note: 'The renewal must be signed by Oct 31.', sourceIds: [idOf(w, 'Lease renewal terms')], dueAt: new Date(Date.parse(now) + inMs).toISOString(), createdAt: now, ...fields,
  }).returning({id: t.alfredCheckIns.id}).get().id;
}

/** One engine round for check-ins: queue what's due, then run each claimed job. */
export async function runDue(w: World, worker: CheckInWorker) {
  worker.schedule();
  for (const job of claimDueJobs(w.store, new Set()).filter(one => one.kind === 'check_in')) await worker.run(job);
}

