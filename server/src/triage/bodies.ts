// Rebuilding the text of emails cut when their links still counted toward the cap: 20,000 characters,
// links and all. A mailing is mostly tracking links, so what was lost was often most of what it said,
// and a cut body can't be Noise on a model's word, so many landed in FYI · Other. This lists every
// email the old cap cut and, with apply, rebuilds its text from its stored HTML, then has the ones in
// FYI · Other sorted again.
//
// - They're sorted as any Unsorted email is: backfilled history at once by the rules-only pass, the
//   rest by triage's durable jobs on the server. `triagedAt` stays, which is how applyOutcome knows
//   to change triage's own fields and nothing else (intake.ts).
// - One whose rebuilt text is what it has (it's past the cap by its own words) would be sorted as it
//   was, so it's left. The exception is a rule's Noise that became FYI because the body was cut.
// - Text is rebuilt only from HTML that says as much. A text body can have HTML beside it that isn't
//   the same email (a list's footer), and the record doesn't keep which it was.
import {eq, sql} from 'drizzle-orm';
import type {Kind, Lane} from '@setpoint/shared';
import {bodyOf, writeBody} from '../db/bodies.ts';
import * as t from '../db/schema.ts';
import {searchBody, textLength} from '../domain/searchBody.ts';
import {conflict} from '../errors.ts';
import {BODY_TEXT_MAX_CHARS, textFromHtml} from '../providers/mime.ts';
import {transaction} from '../store.ts';
import type {Store} from '../store.ts';
import {enqueueTriage, sortHistory} from './intake.ts';
import {aiKeys} from './models.ts';

export interface CutEmail {
  id: number;
  subject: string;
  fromName: string;
  fromAddress: string;
  lane: Lane | null;
  kind: Kind | null;
  // unchanged: its HTML gives the text it has. cant_rebuild: no HTML was kept, or it says much less.
  text: 'rebuild' | 'unchanged' | 'cant_rebuild';
  sortAgain: boolean;
}

type MessageRow = typeof t.messages.$inferSelect;

/** The old cap's cut: 20,000 characters and "…". */
const wasCut = (text: string) => text.length === BODY_TEXT_MAX_CHARS + 1 && text.endsWith('…');

/** A rule's Noise that a cut body turned into FYI · Other: no built-in rule gives that lane and kind itself. */
function ruleSaidNoise(store: Store, row: MessageRow): boolean {
  if (row.backfill || (row.triageSource !== 'rule' && row.triageSource !== 'learned_rule')) return false;
  if (row.triageRuleId === null) return true;
  return store.db.select({lane: t.triageRules.lane}).from(t.triageRules).where(eq(t.triageRules.id, row.triageRuleId)).get()?.lane === 'noise';
}

/** What rebuilding one email would do, and its new text. Null when the old cap didn't cut it. */
function planFor(store: Store, id: number): {email: CutEmail; row: MessageRow; bodyText: string; bodyHtml: string | null} | null {
  const row = store.db.select().from(t.messages).where(eq(t.messages.id, id)).get();
  const {bodyText, bodyHtml} = bodyOf(store.db, id);
  if (!row || !wasCut(bodyText)) return null;
  const rebuilt = bodyHtml ? textFromHtml(bodyHtml) : '';
  const text = !rebuilt || textLength(rebuilt) < textLength(bodyText) / 2 ? 'cant_rebuild' : rebuilt === bodyText ? 'unchanged' : 'rebuild';
  const sortAgain = row.lane === 'fyi' && row.kind === 'other' && (text === 'rebuild' || (text === 'unchanged' && ruleSaidNoise(store, row)));
  return {
    email: {id, subject: row.subject, fromName: row.fromName, fromAddress: row.fromAddress, lane: row.lane, kind: row.kind, text, sortAgain},
    row, bodyText: text === 'rebuild' ? rebuilt : bodyText, bodyHtml,
  };
}

/** The emails the old cap cut, oldest record first. With `apply`, their text is rebuilt and those in FYI · Other are sorted again. */
export function rebuildBodies(store: Store, {apply}: {apply: boolean}): CutEmail[] {
  // SQLite counts an emoji as one character where the cap counted two, so the length is checked here.
  const ids = store.db.select({id: t.messageBodies.messageId}).from(t.messageBodies)
    .where(sql`substr(${t.messageBodies.bodyText}, -1) = '…'`).orderBy(t.messageBodies.messageId).all().map(row => row.id);
  const plans = ids.flatMap(id => planFor(store, id) ?? []);
  if (!apply) return plans.map(plan => plan.email);
  if (!aiKeys(store).anthropic && plans.some(plan => plan.email.sortAgain && !plan.row.backfill)) {
    throw conflict('no_ai_key', 'Nothing changed: triage has no model to sort these emails again. First add an Anthropic key in Settings › AI.');
  }
  return ids.flatMap(id => transaction(store, () => {
    // Read again, as the server may have changed it since.
    const plan = planFor(store, id);
    if (!plan) return [];
    const {email, row, bodyText, bodyHtml} = plan;
    if (email.text === 'rebuild') {
      writeBody(store.db, id, {bodyText, bodyHtml});
      store.db.update(t.messages).set({searchBody: searchBody(bodyText)}).where(eq(t.messages.id, id)).run();
    }
    if (email.sortAgain) {
      store.db.update(t.messages).set({lane: null, kind: null}).where(eq(t.messages.id, id)).run();
      if (row.backfill) sortHistory(store, [id]);
      else enqueueTriage(store, [id]);
    }
    return [email];
  }));
}
