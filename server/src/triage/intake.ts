// Where new mail meets triage: every new email is triaged once. The mail mirror hands over the
// emails it inserted. New mail gets a durable triage job on the engine (retried by the one policy
// while models are down, Unsorted meanwhile). The rules-only pass sorts backfilled history at once,
// so a year of history never waits in Unsorted or costs a model call. Unsorted mail is queued again
// every few minutes and whenever triage recovers or its keys change, so it's re-sorted once triage
// is back.
import {and, eq, inArray, isNull} from 'drizzle-orm';
import {bodyOf} from '../db/bodies.ts';
import * as t from '../db/schema.ts';
import {ruleActions} from '../commands/mail.ts';
import {afterRulesFor, combineActions, earlierTrash} from '../domain/afterSorting.ts';
import {enqueueJob} from '../sync/jobs.ts';
import {isoNow, noteLive, transaction} from '../store.ts';
import type {Store} from '../store.ts';
import {getSettings} from '../settings.ts';
import {triageHistory} from './pipeline.ts';
import type {Outcome, TriageEmail} from './pipeline.ts';
import {loadAfterRules, recordHits} from './afterSorting.ts';
import {loadRules} from './rules.ts';

type MessageRow = typeof t.messages.$inferSelect;

export const triageKey = (messageId: number) => `triage:${messageId}`;

/** The email as triage reads it. */
export function triageEmailOf(store: Store, message: MessageRow): TriageEmail {
  const account = store.db.select({label: t.accounts.label}).from(t.accounts).where(eq(t.accounts.id, message.accountId)).get();
  const {bodyText, bodyHtml} = bodyOf(store.db, message.id);
  return {
    fromName: message.fromName, fromAddress: message.fromAddress, subject: message.subject, snippet: message.snippet, bodyText,
    bodyHtml, receivedAt: message.receivedAt, accountLabel: account?.label ?? null,
  };
}

/**
 * Writes triage's decision to the record, once: only while the email is still Unsorted (a second
 * job for it, or a late answer, changes nothing). Returns whether it was written. The deciding
 * written rule's actions go with it, in the same transaction, on new mail that arrived since the
 * rule was saved and isn't protected, combined with the after-sorting rules' for where it landed
 * (src/domain/afterSorting.ts). New mail sorted with a code row, while
 * the code is still live, is due for the trash at its expiry. A rule's earlier delay wins.
 * If the email already has a change of its own waiting, the actions can't queue: the whole decision
 * is refused and the job retries.
 *
 * An Unsorted email that has `triagedAt` was sorted before and is being sorted again (bodies.ts).
 * Only triage's own fields change then: no rule acts on it, no code sets a trash, it keeps the time
 * it was first sorted, and history keeps what the history model read.
 */
export function applyOutcome(store: Store, messageId: number, outcome: Outcome): boolean {
  return transaction(store, () => {
    const {settled} = outcome;
    const was = store.db.select({triagedAt: t.messages.triagedAt, extractedAt: t.messages.extractedAt, organisation: t.messages.organisation, via: t.messages.via,
      type: t.messages.type, summary: t.messages.summary, keyDate: t.messages.keyDate}).from(t.messages).where(eq(t.messages.id, messageId)).get();
    const again = was !== undefined && was.triagedAt !== null;
    const updated = store.db.update(t.messages).set({
      lane: settled.lane, kind: settled.kind, type: settled.type, organisation: settled.organisation, via: settled.via,
      summary: settled.summary, keyDate: settled.keyDate, securityFacts: settled.securityFacts, protected: settled.protected,
      code: settled.code, codeExpiresAt: settled.codeExpiresAt,
      triageSource: outcome.source, triageRuleId: outcome.ruleId, triagedAt: was?.triagedAt ?? isoNow(store),
      ...(again && was.extractedAt ? {
        organisation: was.organisation, via: was.via, summary: was.summary, keyDate: was.keyDate,
        ...(settled.code || settled.protected ? {} : {type: was.type}),
      } : {}),
    }).where(and(eq(t.messages.id, messageId), isNull(t.messages.lane), eq(t.messages.received, true))).returning().get();
    if (!updated) return false;
    if (again) {
      noteLive(store, {type: 'mail', messages: [messageId], accounts: [updated.accountId], commands: []});
      return true;
    }
    // A protected email never has a code row. History and a code that expired before triage sorted
    // it (its row was never in the Inbox to be seen) are left as they were.
    if (updated.codeExpiresAt !== null && !updated.backfill && updated.codeExpiresAt > isoNow(store)) {
      store.db.update(t.messages).set({codeTrash: true, trashDueAt: updated.codeExpiresAt}).where(eq(t.messages.id, messageId)).run();
    }
    noteLive(store, {type: 'mail', messages: [messageId], accounts: [updated.accountId], commands: []});
    const {actions, ruleId} = outcome;
    const written = actions && ruleId !== null && !updated.protected && !updated.backfill && Date.parse(updated.receivedAt) >= Date.parse(actions.since) ? actions : null;
    // After-sorting rules act on where it landed, whatever sorted it.
    const after = afterRulesFor(loadAfterRules(store), updated);
    recordHits(store, messageId, after.map(rule => rule.id));
    const combined = combineActions([...written ? [written] : [], ...after]);
    if (combined) {
      const afterTrash = combineActions(after)?.trash ?? 'never';
      const writtenTrash = written?.trash ?? 'never';
      // The due time is theirs when it's earlier than the written rule's.
      const theirs = afterTrash !== writtenTrash && earlierTrash(afterTrash, writtenTrash) === afterTrash;
      ruleActions(store, messageId, written ? ruleId : null, combined, theirs);
    }
    return true;
  });
}

export function enqueueTriage(store: Store, messageIds: number[]) {
  for (const id of messageIds) enqueueJob(store, {kind: 'triage', key: triageKey(id), messageId: id});
}

/** The rules-only pass over backfilled history. */
export function sortHistory(store: Store, messageIds: number[]) {
  if (!messageIds.length) return;
  const context = {rules: loadRules(store), codeExpiryMinutes: getSettings(store).mail.code_expiry_minutes};
  transaction(store, () => {
    for (let at = 0; at < messageIds.length; at += 500) {
      const rows = store.db.select().from(t.messages).where(and(inArray(t.messages.id, messageIds.slice(at, at + 500)), isNull(t.messages.lane), eq(t.messages.received, true))).orderBy(t.messages.id).all();
      for (const row of rows) applyOutcome(store, row.id, triageHistory(context, triageEmailOf(store, row)));
    }
  });
}

/** The mail mirror's hand-over: emails it just inserted, new or from the backfill. */
export function triageIntake(store: Store, messageIds: number[], backfill: boolean) {
  if (backfill) sortHistory(store, messageIds);
  else enqueueTriage(store, messageIds);
}

/**
 * Unsorted mail, triaged again: history by the rules-only pass, new mail queued (a job already
 * queued or running for it stays as it is). Returns how many were queued or sorted. Mail the user
 * sent to others has no lane and never gets one.
 */
export function resortUnsorted(store: Store): {queued: number; sorted: number} {
  const rows = store.db.select({id: t.messages.id, backfill: t.messages.backfill}).from(t.messages).where(and(isNull(t.messages.lane), eq(t.messages.received, true))).orderBy(t.messages.id).all();
  const history = rows.filter(row => row.backfill).map(row => row.id);
  const fresh = rows.filter(row => !row.backfill).map(row => row.id);
  sortHistory(store, history);
  transaction(store, () => enqueueTriage(store, fresh));
  return {queued: fresh.length, sorted: history.length};
}

/** Triage is back: jobs waiting out a backoff run now. */
export function hurryTriage(store: Store) {
  store.db.update(t.jobs).set({runAt: isoNow(store)}).where(and(eq(t.jobs.kind, 'triage'), eq(t.jobs.state, 'queued'))).run();
}
