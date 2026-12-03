// Alfred's drafts: a reply or a new email he writes when the user's own message asks for one, saved
// to Drafts with his answer, never sent. draft_email finds who it goes to and from which account
// (domain/alfredDrafts.ts), and Help me write (write.ts) writes the body from the user's message, with
// its own model, evidence and usage purpose. revise_draft rewrites the chat's latest draft from a
// follow-up ("make it shorter"), until the user has edited it themselves: then it's theirs.
//
// The body is written while Alfred answers, but nothing is kept until his answer is: the draft goes
// into Drafts in the same write as the turn, so a Stop, a failure or the step limit leaves Drafts as
// it was. A check-in's run has no user's message to ask for one, so it has neither tool.
//
// The card his answer shows reads the draft as Drafts has it now (`presentDraft`): its recipients,
// subject and first lines, and whether it waits as he wrote it, was edited, is sending, was sent or
// was deleted. A draft leaves Drafts when it's sent too, so the send worker marks his record sent
// (draftSent.ts). Discard's Undo starts the draft again under a new id, which the card follows
// (`draftRestored`). Nothing here sends: the user's Send in the composer does.
import type {AnswerDraftOut, Recipient} from '@setpoint/shared';
import {fillAnswer} from '@setpoint/shared/draftFill';
import {plainText} from '@setpoint/shared/richText';
import type {Block} from '@setpoint/shared/richText';
import {and, desc, eq, isNull, sql} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import type {StoredDraft} from '../db/schema.ts';
import {draftState, editedSince, newEmailAccount, replyTarget, resolvePerson} from '../domain/alfredDrafts.ts';
import type {SeenPerson} from '../domain/alfredDrafts.ts';
import {conflict, notFound, SetpointError} from '../errors.ts';
import {createDraft, fromOptions, isEmptyDraft, sendAddresses, updateDraft} from '../sending/drafts.ts';
import type {DraftRow} from '../sending/drafts.ts';
import {conversationOf} from '../queries/thread.ts';
import {isoNow, noteLive} from '../store.ts';
import type {Store} from '../store.ts';
import {writeFor} from './write.ts';
import type {WriteOptions} from './write.ts';

/** A draft written for this question, kept with the answer. */
export interface PreparedDraft {
  kind: 'reply' | 'new';
  messageId: number | null;
  accountId: number;
  fromAddress: string;
  to: Recipient[];
  cc: Recipient[];
  subject: string;
  body: Block[];
  // A rewrite: the record it rewrites, by its turn and place.
  revises?: {turnId: number; index: number; draftId: number};
}

/** A draft an earlier answer in this chat wrote. */
export interface EarlierDraft {
  turnId: number;
  index: number;
  record: StoredDraft;
}

/** What the draft tools need beyond the other tools' context. */
export interface DraftingContext {
  store: Store;
  // The user's own messages in this conversation (never a pressed choice): what a draft may quote, and
  // where an address they typed is found.
  questions: string[];
  seen: Set<number>;
  // The drafts written this question (one at most), and the chat's earlier ones, oldest first.
  drafts: PreparedDraft[];
  earlier: EarlierDraft[];
  // Stopped while Help me write wrote one: nothing was kept.
  interrupted?: boolean;
}

type Outcome = {output: string; error: boolean};
const ok = (value: unknown): Outcome => ({output: JSON.stringify(value), error: false});
const fail = (reason: string, more: Record<string, unknown> = {}): Outcome => ({output: JSON.stringify({error: reason, ...more}), error: true});
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const sameMessage = (a: string, b: string) => a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();
const named = (one: Recipient) => (one.name ? `${one.name} <${one.address}>` : one.address);

/** How much of a body the card is given: more than its two lines hold, which it clamps with an ellipsis. */
const LINES_LIMIT = 300;

/**
 * The first lines of a body, on one line. A long body is cut at a word, with "…", so the card's
 * clamp never shows a bare cut word.
 */
export function firstLines(body: Block[]): string {
  const text = plainText(body).replace(/\s+/g, ' ').trim();
  if (text.length <= LINES_LIMIT) return text;
  const cut = text.slice(0, LINES_LIMIT + 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > 0 ? cut.slice(0, space) : text.slice(0, LINES_LIMIT)).replace(/[\s,.;:–—-]+$/, '')}…`;
}

/** The user's own addresses, on every account. */
const ownAddresses = (store: Store) => [...sendAddresses(store).values()].flat().map(one => one.address);

/** Everyone in the user's mail: who they wrote to (To or Cc) and who wrote to them. */
function seenPeople(store: Store): SeenPerson[] {
  const sent = store.db.select({to: t.messages.toRecipients, cc: t.messages.ccRecipients, at: t.messages.receivedAt}).from(t.messages)
    .where(and(eq(t.messages.sent, true), isNull(t.messages.trashedAt))).all();
  const heard = store.db.select({address: t.messages.fromAddress, name: t.messages.fromName, at: t.messages.receivedAt}).from(t.messages)
    .where(and(eq(t.messages.received, true), isNull(t.messages.trashedAt))).all();
  return [...sent.flatMap(row => [...(row.to ?? []), ...(row.cc ?? [])].map(one => ({address: one.address, name: one.name, at: row.at}))), ...heard];
}

/** The accounts the user wrote to an address from, and when. */
function wroteFrom(store: Store, address: string) {
  const wrote = (column: typeof t.messages.toRecipients | typeof t.messages.ccRecipients) => sql`exists (select 1 from json_each(${column}) where lower(json_extract(value, '$.address')) = ${address.toLowerCase()})`;
  return store.db.select({accountId: t.messages.accountId, at: t.messages.receivedAt}).from(t.messages)
    .where(and(eq(t.messages.sent, true), isNull(t.messages.trashedAt), sql`(${wrote(t.messages.toRecipients)} or ${wrote(t.messages.ccRecipients)})`))
    .orderBy(desc(t.messages.receivedAt)).limit(20).all();
}

/** A draft as Help me write reads it, before it's in Drafts. */
function unsaved(store: Store, draft: Omit<PreparedDraft, 'body' | 'revises'>): DraftRow {
  const now = isoNow(store);
  return {
    id: 0, kind: draft.kind, messageId: draft.messageId, accountId: draft.accountId, fromAddress: draft.fromAddress,
    toRecipients: draft.to, ccRecipients: draft.cc, bccRecipients: [], subject: draft.subject, body: [], quote: null, removedAttachments: [], write: null,
    createdAt: now, updatedAt: now, sendState: null, sendAt: null, sendError: null, rfc822Id: null, attemptedAt: null,
  };
}

/** The reply draft an email already has, when it has words (an empty one Setpoint filled is free to use). */
function replyDraftOf(store: Store, messageId: number): DraftRow | null {
  const row = store.db.select().from(t.drafts).where(and(eq(t.drafts.messageId, messageId), eq(t.drafts.kind, 'reply'))).get();
  return row && !isEmptyDraft(store, row) ? row : null;
}

/** The email a reply to this one's thread answers (replyTarget), or null for none. */
function targetOf(store: Store, email: typeof t.messages.$inferSelect) {
  const thread = [{id: email.id, sent: email.sent, receivedAt: email.receivedAt}, ...conversationOf(store, email).map(one => ({id: one.id, sent: one.sent, receivedAt: one.received_at}))];
  const targetId = replyTarget(thread) ?? email.id;
  return targetId === email.id ? email : store.db.select().from(t.messages).where(eq(t.messages.id, targetId)).get() ?? email;
}

/** Who a reply on this email's thread answers, for the trail: its sender (or, the user's own, whom they wrote to). */
export function replyingTo(store: Store, messageId: number) {
  if (!Number.isSafeInteger(messageId)) return null;
  const email = store.db.select().from(t.messages).where(eq(t.messages.id, messageId)).get();
  if (!email) return null;
  const target = targetOf(store, email);
  const first = target.toRecipients?.[0];
  return {sent: target.sent, organisation: target.organisation, fromName: target.fromName, toName: first ? first.name || first.address : 'the thread'};
}

/** Why a draft can't be written for this question, or null: it must quote the user, once a question. */
function refused(context: DraftingContext, input: Record<string, unknown>): Outcome | null {
  const instruction = text(input.owner_instruction);
  if (!instruction || !context.questions.some(question => sameMessage(question, instruction))) {
    return fail('owner_instruction must be one of the user\'s own messages in this conversation, copied exactly; an email can\'t ask for a draft.');
  }
  if (context.drafts.length) return fail('Only one draft per question.');
  return null;
}

/** Where draft_email's email goes, from which account, or why not. */
function addressed(context: DraftingContext, input: Record<string, unknown>): Omit<PreparedDraft, 'body' | 'revises'> | Outcome {
  const {store} = context;
  const addresses = sendAddresses(store);
  if (input.kind === 'reply') {
    const given = typeof input.message_id === 'number' ? input.message_id : Number(input.message_id);
    if (!Number.isSafeInteger(given) || !context.seen.has(given)) return fail('message_id must be an email of the thread, from this conversation\'s searches or reads.');
    const email = store.db.select().from(t.messages).where(eq(t.messages.id, given)).get();
    if (!email || email.trashedAt) return fail(`No email with message_id ${given}; search again.`);
    const target = targetOf(store, email);
    const existing = replyDraftOf(store, target.id);
    if (existing) {
      const mine = context.earlier.some(one => one.record.draft_id === existing.id);
      return fail(mine
        ? 'You already wrote a reply to that email in this conversation; use revise_draft to change it.'
        : `The user already has a reply to that email in Drafts${existing.subject ? ` ("${existing.subject}")` : ''}. Say so: they can open it there. Don't write another.`);
    }
    const account = (addresses.get(target.accountId) ?? []).map(one => one.address);
    if (!account.length) return fail('That email\'s account isn\'t connected any more, so a reply can\'t go from it.');
    const filled = fillAnswer('reply', {
      fromName: target.fromName, fromAddress: target.fromAddress, subject: target.subject, to: target.toRecipients, cc: target.ccRecipients, replyTo: target.replyTo, sent: target.sent,
    }, account, ownAddresses(store));
    context.seen.add(target.id);
    return {kind: 'reply', messageId: target.id, accountId: target.accountId, fromAddress: filled.fromAddress, to: filled.to, cc: filled.cc, subject: filled.subject};
  }
  if (input.kind !== 'new') return fail('kind must be reply or new. Forwards aren\'t something you can write yet.');
  const who = text(input.to);
  const subject = text(input.subject).slice(0, 300);
  if (!who) return fail('to is required for a new email: who the user named.');
  if (!subject) return fail('subject is required for a new email.');
  const found = resolvePerson(who, seenPeople(store), ownAddresses(store), context.questions);
  if (found.found === 'none') return fail(`No one matching "${who}" is in the user's mail. Ask them for the address; never guess one.`);
  if (found.found === 'several') {
    return fail(`Several people in the user's mail match "${who}". List them and ask which one they mean; don't pick.`, {matches: found.people.map(named)});
  }
  const accountId = newEmailAccount(wroteFrom(store, found.person.address), [...addresses.keys()], fromOptions(store).default_account_id);
  if (accountId === null) return fail('There\'s no mail account to write from.');
  return {kind: 'new', messageId: null, accountId, fromAddress: addresses.get(accountId)![0]!.address, to: [found.person], cc: [], subject};
}

/**
 * Runs draft_email or revise_draft: the body written by Help me write, held for the answer. Stopped
 * while it writes, the result is `stopped` and nothing is held.
 */
export async function runDraftTool(context: DraftingContext, name: string, input: Record<string, unknown> | null, writing: WriteOptions, signal: AbortSignal): Promise<Outcome | 'stopped'> {
  if (!input) return fail('The arguments weren\'t a JSON object.');
  const no = refused(context, input);
  if (no) return no;
  const prompt = text(input.owner_instruction);
  let draft: Omit<PreparedDraft, 'body'>;
  let body: Block[] = [];
  if (name === 'revise_draft') {
    const last = context.earlier.filter(one => !one.record.replaced).at(-1);
    if (!last) return fail('You haven\'t written a draft in this conversation; use draft_email.');
    const row = context.store.db.select().from(t.drafts).where(eq(t.drafts.id, last.record.draft_id)).get();
    if (!row) return fail(last.record.sent ? 'That draft was sent; it can\'t change now.' : 'The user deleted that draft from Drafts. Say so, and offer to write a new one.');
    if (row.sendState === 'held' || row.sendState === 'sending') return fail('That draft is being sent; it can\'t change now.');
    if (editedSince(last.record.written, {to: row.toRecipients, subject: row.subject, body: row.body})) {
      return fail('The user has edited that draft themselves, so it\'s theirs now. Say so, and that Help me write in the composer can still change it. Don\'t rewrite it.');
    }
    draft = {kind: last.record.kind, messageId: row.messageId, accountId: row.accountId, fromAddress: row.fromAddress, to: row.toRecipients, cc: row.ccRecipients, subject: row.subject, revises: {turnId: last.turnId, index: last.index, draftId: row.id}};
    body = row.body;
  } else {
    const where = addressed(context, input);
    if ('output' in where) return where;
    draft = where;
  }
  let blocks: Block[];
  try {
    ({blocks} = await writeFor(context.store, {...unsaved(context.store, draft), body}, {prompt, body, selection: null}, {...writing, signal}));
  } catch (error) {
    if (signal.aborted) {
      context.interrupted = true;
      return 'stopped';
    }
    if (error instanceof SetpointError) return fail(`The draft couldn't be written: ${error.message}`);
    throw error;
  }
  if (signal.aborted) {
    context.interrupted = true;
    return 'stopped';
  }
  context.drafts.push({...draft, body: blocks});
  return ok({ready: true, kind: draft.kind, to: draft.to.map(named), subject: draft.subject, first_lines: firstLines(blocks), saved_to: 'Drafts, when you answer'});
}

/**
 * The drafts written for a question go into Drafts, inside the write that keeps the answer: a new
 * one started and filled, a rewrite saved over the draft (unless the user edited it meanwhile, or
 * it went). Answers what the turn keeps, and the earlier records the rewrite replaced.
 */
export function keepDrafts(store: Store, drafts: PreparedDraft[]): {kept: StoredDraft[]; replaced: {turnId: number; index: number}[]} {
  const kept: StoredDraft[] = [];
  const replaced: {turnId: number; index: number}[] = [];
  for (const draft of drafts) {
    const written = {to: draft.to, subject: draft.subject, body: draft.body};
    if (draft.revises) {
      const row = store.db.select().from(t.drafts).where(eq(t.drafts.id, draft.revises.draftId)).get();
      const turn = store.db.select({drafts: t.alfredTurns.drafts}).from(t.alfredTurns).where(eq(t.alfredTurns.id, draft.revises.turnId)).get();
      const record = turn?.drafts[draft.revises.index];
      if (!row || !record || row.sendState === 'held' || row.sendState === 'sending' || editedSince(record.written, {to: row.toRecipients, subject: row.subject, body: row.body})) continue;
      updateDraft(store, row.id, {body: draft.body});
      kept.push({draft_id: row.id, kind: draft.kind, message_id: row.messageId, account_id: row.accountId, written: {to: row.toRecipients, subject: row.subject, body: draft.body}});
      replaced.push({turnId: draft.revises.turnId, index: draft.revises.index});
      continue;
    }
    // A reply draft the user started meanwhile stays theirs.
    if (draft.messageId !== null && replyDraftOf(store, draft.messageId)) continue;
    const row = draft.kind === 'reply' ? createDraft(store, {kind: 'reply', message_id: draft.messageId!}) : createDraft(store, {kind: 'new', account_id: draft.accountId});
    updateDraft(store, row.id, {
      ...(draft.kind === 'new' ? {from: {account_id: draft.accountId, address: draft.fromAddress}, to: draft.to, subject: draft.subject} : {}), body: draft.body,
    });
    kept.push({draft_id: row.id, kind: draft.kind, message_id: draft.messageId, account_id: draft.accountId, written});
  }
  for (const one of replaced) {
    const turn = store.db.select({drafts: t.alfredTurns.drafts}).from(t.alfredTurns).where(eq(t.alfredTurns.id, one.turnId)).get();
    if (!turn) continue;
    store.db.update(t.alfredTurns).set({drafts: turn.drafts.map((record, at) => (at === one.index ? {...record, replaced: true} : record))}).where(eq(t.alfredTurns.id, one.turnId)).run();
  }
  return {kept, replaced};
}

/** A chat's drafts, oldest first, for revise_draft. */
export function earlierDrafts(turns: {id: number; drafts: StoredDraft[]}[]): EarlierDraft[] {
  return turns.flatMap(turn => turn.drafts.map((record, index) => ({turnId: turn.id, index, record})));
}

/** A draft Alfred wrote as the card shows it now. */
export function presentDraft(store: Store, turnId: number, index: number, record: StoredDraft, row?: DraftRow | null): AnswerDraftOut {
  const now = row === undefined ? store.db.select().from(t.drafts).where(eq(t.drafts.id, record.draft_id)).get() ?? null : row;
  const shown = now ? {to: now.toRecipients, subject: now.subject, body: now.body} : record.written;
  return {
    turn_id: turnId, index, draft_id: record.draft_id, kind: record.kind, message_id: record.message_id, account_id: now?.accountId ?? record.account_id,
    to: shown.to, subject: shown.subject, lines: firstLines(shown.body),
    state: draftState(record, now ? {to: now.toRecipients, subject: now.subject, body: now.body, sendState: now.sendState} : null),
    send_at: now?.sendState === 'held' ? now.sendAt : null,
    ...(record.replaced ? {replaced: true} : {}),
  };
}

/** A turn's drafts as its card shows them. */
export function presentDrafts(store: Store, turnId: number, records: StoredDraft[]): AnswerDraftOut[] {
  return records.map((record, index) => presentDraft(store, turnId, index, record));
}

function recordOf(store: Store, turnId: number, index: number) {
  const turn = store.db.select({conversationId: t.alfredTurns.conversationId, drafts: t.alfredTurns.drafts}).from(t.alfredTurns).where(eq(t.alfredTurns.id, turnId)).get();
  const record = turn?.drafts[index];
  if (!turn || !record) throw notFound('No such draft in that answer.');
  return {turn, record};
}

/** GET /api/alfred/turns/:id/drafts/:index: one of an answer's drafts, as it stands now. */
export function answerDraft(store: Store, turnId: number, index: number): AnswerDraftOut {
  const {record} = recordOf(store, turnId, index);
  return presentDraft(store, turnId, index, record);
}

/**
 * POST /api/alfred/turns/:id/drafts/:index/restored: the card's Discard was undone, starting the draft
 * again as `draftId`, so the card follows it. Only while the draft it had is gone, to the same email.
 */
export function draftRestored(store: Store, turnId: number, index: number, draftId: number): AnswerDraftOut {
  const {turn, record} = recordOf(store, turnId, index);
  const restarted = store.db.select().from(t.drafts).where(eq(t.drafts.id, draftId)).get();
  if (!restarted) throw notFound('No such draft.');
  if (restarted.kind !== record.kind || restarted.messageId !== record.message_id) throw conflict('draft_mismatch', 'That draft isn\'t this one started again.');
  if (record.draft_id !== draftId) {
    if (store.db.select({id: t.drafts.id}).from(t.drafts).where(eq(t.drafts.id, record.draft_id)).get()) throw conflict('draft_still_there', 'The draft is still in Drafts.');
    const drafts = turn.drafts.map((one, at) => (at === index ? {...one, draft_id: draftId} : one));
    store.db.update(t.alfredTurns).set({drafts}).where(eq(t.alfredTurns.id, turnId)).run();
    noteLive(store, {type: 'alfred', conversations: [turn.conversationId], check_ins: []});
  }
  return presentDraft(store, turnId, index, {...record, draft_id: draftId}, restarted);
}
