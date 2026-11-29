// After-sorting rules over the record (src/domain/afterSorting.ts has the rules): Settings › Mail's
// After sorting section, and the rules triage loads as it writes an email's lane
// (src/triage/intake.ts applyOutcome).
import {KINDS} from '@setpoint/shared';
import type {AfterRuleInput, AfterRuleOut, AfterRuleUpdateInput, Kind} from '@setpoint/shared';
import {and, count, eq, gte, inArray} from 'drizzle-orm';
import * as t from '../db/schema.ts';
import type {AfterRule} from '../domain/afterSorting.ts';
import {localDay, zonedInstant} from '../domain/time.ts';
import {conflict, invalid, notFound} from '../errors.ts';
import {isoNow, transaction} from '../store.ts';
import type {Store} from '../store.ts';

type Row = typeof t.afterRules.$inferSelect;

/** Every enabled after-sorting rule, as triage applies them. */
export function loadAfterRules(store: Store): AfterRule[] {
  return store.db.select().from(t.afterRules).where(eq(t.afterRules.enabled, true)).orderBy(t.afterRules.id).all()
    .map(row => ({id: row.id, lane: row.lane, kind: row.kind, markRead: row.markRead, trash: row.trash, since: row.changedAt}));
}

/** That the rules acted on an email, for their "N this month". */
export function recordHits(store: Store, messageId: number, ruleIds: number[]) {
  if (ruleIds.length) store.db.insert(t.afterRuleHits).values(ruleIds.map(ruleId => ({ruleId, messageId}))).onConflictDoNothing().run();
}

function monthStart(store: Store): string {
  const today = localDay(isoNow(store), store.timeZone);
  return zonedInstant(`${today.slice(0, 7)}-01`, '00:00', store.timeZone);
}

// Noise, then FYI any kind, then each FYI kind in the kinds' order.
const place = (row: Pick<Row, 'lane' | 'kind'>) => (row.lane === 'noise' ? -2 : row.kind === null ? -1 : KINDS.indexOf(row.kind));

function present(store: Store, rows: Row[]): AfterRuleOut[] {
  const ids = rows.map(row => row.id);
  const hits = new Map(ids.length
    ? store.db.select({id: t.afterRuleHits.ruleId, n: count()}).from(t.afterRuleHits).innerJoin(t.messages, eq(t.messages.id, t.afterRuleHits.messageId))
      .where(and(inArray(t.afterRuleHits.ruleId, ids), gte(t.messages.receivedAt, monthStart(store)))).groupBy(t.afterRuleHits.ruleId).all().map(row => [row.id, row.n])
    : []);
  return [...rows].sort((a, b) => place(a) - place(b)).map(row => ({
    id: row.id, lane: row.lane, kind: row.kind, enabled: row.enabled, mark_read: row.markRead, trash: row.trash, created_at: row.createdAt,
    matches_this_month: hits.get(row.id) ?? 0,
  }));
}

const laneName = (lane: 'noise' | 'fyi', kind: Kind | null) => (lane === 'noise' ? 'Noise' : kind ? `FYI · ${kind[0]!.toUpperCase()}${kind.slice(1)}` : 'FYI');

/** Refuses a second rule for the same lane and kind. */
function refuseTaken(store: Store, lane: 'noise' | 'fyi', kind: Kind | null, except?: number) {
  const taken = store.db.select({id: t.afterRules.id, kind: t.afterRules.kind}).from(t.afterRules).where(eq(t.afterRules.lane, lane)).all()
    .some(row => row.kind === kind && row.id !== except);
  if (taken) throw conflict('taken', `There’s already a rule for ${laneName(lane, kind)}.`);
}

export function listAfterRules(store: Store): AfterRuleOut[] {
  return present(store, store.db.select().from(t.afterRules).all());
}

/** A new after-sorting rule. It acts on mail arriving from now on. */
export function createAfterRule(store: Store, input: AfterRuleInput): AfterRuleOut {
  return transaction(store, () => {
    const kind = input.lane === 'noise' ? null : input.kind;
    refuseTaken(store, input.lane, kind);
    const now = isoNow(store);
    const row = store.db.insert(t.afterRules).values({
      lane: input.lane, kind, enabled: input.enabled, markRead: input.mark_read, trash: input.trash, changedAt: now, createdAt: now,
    }).returning().get()!;
    return present(store, [row])[0]!;
  });
}

/**
 * An edit, or turning it off or on. Its actions apply to mail arriving from then on. Turning it off
 * leaves the trashes it set waiting: they go as planned.
 */
export function updateAfterRule(store: Store, id: number, changes: AfterRuleUpdateInput): AfterRuleOut {
  return transaction(store, () => {
    const row = store.db.select().from(t.afterRules).where(eq(t.afterRules.id, id)).get();
    if (!row) throw notFound('No such rule.');
    if (changes.lane === 'noise' && changes.kind) throw invalid('Noise has no kind.');
    const lane = changes.lane ?? row.lane;
    const kind = lane === 'noise' ? null : changes.kind !== undefined ? changes.kind : row.kind;
    const markRead = changes.mark_read ?? row.markRead;
    const trash = changes.trash ?? row.trash;
    if (!markRead && trash === 'never') throw invalid('A rule needs something to do.');
    if (lane !== row.lane || kind !== row.kind) refuseTaken(store, lane, kind, id);
    const updated = store.db.update(t.afterRules).set({
      lane, kind, markRead, trash, ...(changes.enabled !== undefined ? {enabled: changes.enabled} : {}), changedAt: isoNow(store),
    }).where(eq(t.afterRules.id, id)).returning().get()!;
    return present(store, [updated])[0]!;
  });
}

/** Deletes it. The trashes it set waiting still go when due. */
export function deleteAfterRule(store: Store, id: number) {
  const deleted = store.db.delete(t.afterRules).where(eq(t.afterRules.id, id)).returning({id: t.afterRules.id}).get();
  if (!deleted) throw notFound('No such rule.');
}
