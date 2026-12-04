// Alfred's drafts: a reply or a new email he writes when the user's own message asks for one, saved
// to Drafts with his answer, never sent. It takes two steps. draft_email finds who it goes to and from
// which account (domain/alfredDrafts.ts) and writes nothing: its result hands him what Help me write
// reads (write.ts: the email answered, the last few emails with that person) and its rules for the
// body. Then he writes the body himself with write_body, with the whole chat in front of him, so what
// it found is in the draft. He may write it once more to correct it before he answers; the last is
// kept. revise_draft readies the chat's latest draft for a follow-up ("make it shorter"), its body so
// far in the result, until the user has edited it themselves: then it's theirs. When the user asks for
// that draft again in the other form (the reply as a new email, or the reverse), draft_email with
// replaces_last writes the new one in its place: kept with the answer, the earlier one leaves Drafts
// and its card gives way, unless the user edited it meanwhile.
//
// Nothing is kept until his answer is: the draft goes into Drafts in the same write as the turn, so a
// Stop, a failure or the step limit leaves Drafts as it was, and a draft addressed but never written
// keeps nothing. A check-in's run has no user's message to ask for one, so it has none of the tools.
//
// The card his answer shows reads the draft as Drafts has it now (`presentDraft`): its recipients,
// subject and first lines, and whether it waits as he wrote it, was edited, is sending, was sent or
// was deleted. A draft leaves Drafts when it's sent too, so the send worker marks his record sent
// (draftSent.ts). Discard's Undo starts the draft again under a new id, which the card follows
// (`draftRestored`). Nothing here sends: the user's Send in the composer does.
import type {AnswerDraftOut, Recipient} from '@setpoint/shared';
import {fillAnswer} from '@setpoint/shared/draftFill';
import {plainText, writeMarkdown} from '@setpoint/shared/richText';
import type {Block} from '@setpoint/shared/richText';
import {and, desc, eq, isNull, sql} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import type {StoredDraft} from '../db/schema.ts';
import {draftState, editedSince, newEmailAccount, replyTarget, resolvePerson} from '../domain/alfredDrafts.ts';
import type {SeenPerson} from '../domain/alfredDrafts.ts';
import {conflict, notFound} from '../errors.ts';
import {createDraft, discardDraft, fromOptions, getDraftRow, isEmptyDraft, sendAddresses, updateDraft} from '../sending/drafts.ts';
import type {DraftRow} from '../sending/drafts.ts';
import {conversationOf} from '../queries/thread.ts';
import {isoNow, noteLive} from '../store.ts';
import type {Store} from '../store.ts';
import {blocksOf, DRAFT_RULES, draftEvidence} from './write.ts';

/** Where an earlier draft of the chat is: its answer, its place there, and its draft. */
interface DraftPlace {
  turnId: number;
  index: number;
  draftId: number;
}

/** A draft readied for this question, kept with the answer once its body is written. */
export interface PreparedDraft {
  kind: 'reply' | 'new';
  messageId: number | null;
  accountId: number;
  fromAddress: string;
  to: Recipient[];
  cc: Recipient[];
  subject: string;
  // Null until write_body gives it; how many times it was given.
  body: Block[] | null;
  writes: number;
  // A rewrite: the record it rewrites.
  revises?: DraftPlace;
  // A redo in the other form: the earlier draft it takes the place of.
  supersedes?: DraftPlace;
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
  // The draft readied this question (one at most), and the chat's earlier ones, oldest first.
  drafts: PreparedDraft[];
  earlier: EarlierDraft[];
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

type Addressed = Pick<PreparedDraft, 'kind' | 'messageId' | 'accountId' | 'fromAddress' | 'to' | 'cc' | 'subject'>;

/** A draft as the emails it reads are found for it, before it's in Drafts. */
function unsaved(store: Store, draft: Addressed): DraftRow {
  const now = isoNow(store);
  return {
    id: 0, kind: draft.kind, messageId: draft.messageId, accountId: draft.accountId, fromAddress: draft.fromAddress,
    toRecipients: draft.to, ccRecipients: draft.cc, bccRecipients: [], subject: draft.subject, body: [], quote: null, removedAttachments: [], write: null,
    createdAt: now, updatedAt: now, sendState: null, sendAt: null, scheduled: false, sendError: null, rfc822Id: null, attemptedAt: null,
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
function addressed(context: DraftingContext, input: Record<string, unknown>): Addressed | Outcome {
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

/** A draft as Drafts has it now, to tell whether the user changed it since he wrote it. */
function nowOf(store: Store, row: DraftRow) {
  const files = store.db.select({id: t.draftFiles.id}).from(t.draftFiles).where(eq(t.draftFiles.draftId, row.id)).all().length;
  return {to: row.toRecipients, cc: row.ccRecipients, subject: row.subject, body: row.body, files};
}

/** Why the chat's latest draft can't change now, or null with its row. */
function latestDraft(context: DraftingContext): {last: EarlierDraft; row: DraftRow} | {why: 'none' | 'sent' | 'deleted' | 'sending' | 'edited'} {
  const last = context.earlier.filter(one => !one.record.replaced).at(-1);
  if (!last) return {why: 'none'};
  const row = context.store.db.select().from(t.drafts).where(eq(t.drafts.id, last.record.draft_id)).get();
  if (!row) return {why: last.record.sent ? 'sent' : 'deleted'};
  if (row.sendState === 'held' || row.sendState === 'sending') return {why: 'sending'};
  if (editedSince(last.record.written, nowOf(context.store, row))) return {why: 'edited'};
  return {last, row};
}

const SEPARATE = 'You may write a separate draft instead (leave replaces_last out), and say the earlier one is still in Drafts.';

/** Why draft_email can't replace the chat's latest draft with one of `kind`, or the place of the one it replaces. */
function replacing(context: DraftingContext, kind: unknown): DraftPlace | Outcome {
  const latest = latestDraft(context);
  if ('why' in latest) {
    return fail({
      none: 'You haven\'t written a draft in this conversation to replace; leave replaces_last out.',
      sent: 'That draft was sent, so it can\'t be replaced. You may write a separate draft (leave replaces_last out), and say the earlier one went.',
      deleted: 'The user deleted that draft from Drafts, so there\'s nothing to replace: leave replaces_last out.',
      sending: `That draft is being sent, so it can't be replaced. ${SEPARATE}`,
      edited: `The user has edited that draft themselves, so it's theirs and stays. ${SEPARATE}`,
    }[latest.why]);
  }
  if (latest.last.record.kind === kind) return fail(`Your last draft is already ${kind === 'reply' ? 'a reply' : 'a new email'}; use revise_draft to change it.`);
  return {turnId: latest.last.turnId, index: latest.last.index, draftId: latest.row.id};
}

/**
 * What the body is written from, for the draft just readied: who it's from and to, the email it
 * answers, the last few emails with that person, and the rules. The emails join the chat's seen ones,
 * so the answer may cite them.
 */
function brief(context: DraftingContext, draft: Addressed, more: Record<string, unknown>, next: string) {
  const {store} = context;
  const row = unsaved(store, draft);
  const evidence = draftEvidence(store, row);
  if (draft.messageId !== null) context.seen.add(draft.messageId);
  for (const id of evidence.history_ids) context.seen.add(id);
  const from = sendAddresses(store).get(draft.accountId)?.find(one => one.address === draft.fromAddress);
  return {
    addressed: true, kind: draft.kind, from: from?.name ? `${from.name} <${draft.fromAddress}>` : draft.fromAddress, to: draft.to.map(named),
    ...(draft.cc.length ? {cc: draft.cc.map(named)} : {}), subject: draft.subject, ...more,
    ...(evidence.email ? {email: evidence.email} : {}),
    ...(evidence.to ? evidence.history.length ? {latest_with_them: evidence.history} : {latest_with_them: `There are no earlier emails with ${named(evidence.to)}.`} : {}),
    rules: ['Write the body as the user, in the first person, using what this conversation found as well as these emails.', ...DRAFT_RULES],
    next,
  };
}

const WRITE_NEXT = 'Now write the body with write_body. Nothing is in Drafts until you answer.';

/**
 * Runs draft_email or revise_draft: the draft readied for this question, its body not yet written.
 * Its result is what the body is written from.
 */
export function runDraftTool(context: DraftingContext, name: string, input: Record<string, unknown> | null): Outcome {
  if (!input) return fail('The arguments weren\'t a JSON object.');
  const no = refused(context, input);
  if (no) return no;
  if (name === 'revise_draft') {
    const latest = latestDraft(context);
    if ('why' in latest) {
      return fail({
        none: 'You haven\'t written a draft in this conversation; use draft_email.',
        sent: 'That draft was sent; it can\'t change now.',
        deleted: 'The user deleted that draft from Drafts. Say so, and offer to write a new one.',
        sending: 'That draft is being sent; it can\'t change now.',
        edited: 'The user has edited that draft themselves, so it\'s theirs now. Say so, and that Help me write in the composer can still change it. Don\'t rewrite it.',
      }[latest.why]);
    }
    const {last, row} = latest;
    const draft: PreparedDraft = {
      kind: last.record.kind, messageId: row.messageId, accountId: row.accountId, fromAddress: row.fromAddress, to: row.toRecipients, cc: row.ccRecipients, subject: row.subject,
      body: null, writes: 0, revises: {turnId: last.turnId, index: last.index, draftId: row.id},
    };
    context.drafts.push(draft);
    return ok(brief(context, draft, {body_so_far: writeMarkdown(row.body).trim()}, 'Now write the new body with write_body, keeping whatever of the body so far the ask doesn\'t change. Nothing changes in Drafts until you answer.'));
  }
  let supersedes: DraftPlace | undefined;
  if (input.replaces_last === true) {
    const place = replacing(context, input.kind);
    if ('output' in place) return place;
    supersedes = place;
  }
  const where = addressed(context, input);
  if ('output' in where) return where;
  const draft: PreparedDraft = {...where, body: null, writes: 0, ...(supersedes ? {supersedes} : {})};
  context.drafts.push(draft);
  return ok(brief(context, draft, supersedes ? {replaces: 'your last draft: once you answer, it leaves Drafts. Say you replaced it.'} : {}, WRITE_NEXT));
}

/** A body may be written twice for a question: the second corrects the first. */
const MAX_WRITES = 2;

/** Runs write_body: the readied draft's body, in Markdown, held for the answer. */
export function runWriteBody(context: DraftingContext, input: Record<string, unknown> | null): Outcome {
  const draft = context.drafts.at(-1);
  if (!draft) return fail('There\'s no draft to write: call draft_email (or revise_draft) first.');
  if (draft.writes >= MAX_WRITES) return fail('You\'ve written this body twice already; answer now. The last one is kept.');
  const blocks = typeof input?.text === 'string' ? blocksOf(input.text) : [];
  if (!blocks.length || !plainText(blocks).trim()) return fail('text is empty.');
  draft.body = blocks;
  draft.writes += 1;
  return ok({ready: true, kind: draft.kind, to: draft.to.map(named), subject: draft.subject, first_lines: firstLines(blocks), saved_to: 'Drafts, when you answer'});
}

/** Said when the answer comes while the draft readied for it has no body yet. Refused once. */
export const UNWRITTEN = 'You readied a draft but haven\'t written its body. Write it with write_body, or answer saying you didn\'t write it: nothing goes into Drafts without a body.';

/** Whether a draft was readied for this question and never written. */
export const unwritten = (context: DraftingContext | null) => context?.drafts.some(draft => draft.body === null) ?? false;

/** The earlier draft's row and record as they stand, while it's his as he wrote it: not edited, sending or gone. */
function stillHis(store: Store, place: DraftPlace) {
  const row = store.db.select().from(t.drafts).where(eq(t.drafts.id, place.draftId)).get();
  const turn = store.db.select({drafts: t.alfredTurns.drafts}).from(t.alfredTurns).where(eq(t.alfredTurns.id, place.turnId)).get();
  const record = turn?.drafts[place.index];
  if (!row || !record || row.sendState === 'held' || row.sendState === 'sending' || editedSince(record.written, nowOf(store, row))) return null;
  return row;
}

/**
 * The drafts written for a question go into Drafts, inside the write that keeps the answer: a new
 * one started and filled, a rewrite saved over the draft (unless the user edited it meanwhile, or
 * it went). A redo in the other form takes the earlier draft out of Drafts once it's kept, unless the
 * user edited it meanwhile. One readied but never written keeps nothing. Answers what the turn keeps,
 * and the earlier records the rewrite or redo replaced.
 */
export function keepDrafts(store: Store, drafts: PreparedDraft[]): {kept: StoredDraft[]; replaced: {turnId: number; index: number}[]} {
  const kept: StoredDraft[] = [];
  const replaced: {turnId: number; index: number}[] = [];
  for (const draft of drafts) {
    if (!draft.body) continue;
    if (draft.revises) {
      const row = stillHis(store, draft.revises);
      if (!row) continue;
      updateDraft(store, row.id, {body: draft.body});
      kept.push({draft_id: row.id, kind: draft.kind, message_id: row.messageId, account_id: row.accountId, written: {to: row.toRecipients, cc: row.ccRecipients, subject: row.subject, body: draft.body}});
      replaced.push({turnId: draft.revises.turnId, index: draft.revises.index});
      continue;
    }
    // A reply draft the user started meanwhile stays theirs.
    if (draft.messageId !== null && replyDraftOf(store, draft.messageId)) continue;
    const row = draft.kind === 'reply' ? createDraft(store, {kind: 'reply', message_id: draft.messageId!}) : createDraft(store, {kind: 'new', account_id: draft.accountId});
    updateDraft(store, row.id, {
      ...(draft.kind === 'new' ? {from: {account_id: draft.accountId, address: draft.fromAddress}, to: draft.to, subject: draft.subject} : {}), body: draft.body,
    });
    // Its Cc as Drafts has it (a reply's is filled from the email), so a Cc the user adds later counts as theirs.
    const written = {to: draft.to, cc: getDraftRow(store, row.id).ccRecipients, subject: draft.subject, body: draft.body};
    kept.push({draft_id: row.id, kind: draft.kind, message_id: draft.messageId, account_id: draft.accountId, written});
    // The earlier draft it was asked for in place of leaves Drafts, while it's still as he wrote it.
    const earlier = draft.supersedes && stillHis(store, draft.supersedes);
    if (earlier) {
      discardDraft(store, earlier.id);
      replaced.push({turnId: draft.supersedes!.turnId, index: draft.supersedes!.index});
    }
  }
  for (const one of replaced) {
    const turn = store.db.select({drafts: t.alfredTurns.drafts}).from(t.alfredTurns).where(eq(t.alfredTurns.id, one.turnId)).get();
    if (!turn) continue;
    store.db.update(t.alfredTurns).set({drafts: turn.drafts.map((record, at) => (at === one.index ? {...record, replaced: true} : record))}).where(eq(t.alfredTurns.id, one.turnId)).run();
  }
  return {kept, replaced};
}

/** A chat's drafts, oldest first, for revise_draft and a redo. */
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
    state: draftState(record, now ? {...nowOf(store, now), sendState: now.sendState} : null),
    send_at: now?.sendState === 'held' ? now.sendAt : null,
    scheduled: !!now?.scheduled && (now.sendState === 'held' || now.sendState === 'sending'),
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
