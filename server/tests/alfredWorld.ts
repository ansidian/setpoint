// Alfred's page's server checks' world: the sample with no chats yet, a key, Setpoint's routes, the
// streaming fake, and a check-in set up by hand.
import {eq} from 'drizzle-orm';
import * as t from '../src/db/schema.ts';
import {setSecret} from '../src/secrets/store.ts';
import {isoNow} from '../src/store.ts';
import {FAKE_KEYS, fakeModels} from './fakeModels.ts';
import type {FakeAnswer, FakeRequest} from './fakeModels.ts';
import {signedIn, world} from './helpers.ts';
import type {World} from './helpers.ts';

export const MINUTE = 60_000;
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
  return {w, c, fake};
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
