// After-sorting rules: "When an email lands in Noise → mark read", or FYI (any kind, or one kind)
// → mark read, trash. They act after whatever sorted the email and never change its lane. They
// match by lane and kind only, never Attention, never protected mail or backfilled history, and
// only mail that arrived at or after `since` (when the rule was saved, edited or turned on).
// Their actions combine with each other's and a written rule's: read if any says so, trash at the
// earliest due time.
import type {Kind, Lane, RuleTrash} from '@setpoint/shared';

export interface AfterRule {
  id: number;
  lane: 'noise' | 'fyi';
  // FYI only. Null is any kind.
  kind: Kind | null;
  markRead: boolean;
  trash: RuleTrash;
  since: string;
}

/** An email as triage just settled it. */
export interface Landed {
  lane: Lane | null;
  kind: Kind | null;
  receivedAt: string;
  protected: boolean;
  backfill: boolean;
}

export interface Actions {
  markRead: boolean;
  trash: RuleTrash;
}

/** The after-sorting rules that act on an email once it has landed, in the order given. */
export function afterRulesFor<T extends AfterRule>(rules: readonly T[], email: Landed): T[] {
  if (email.protected || email.backfill || (email.lane !== 'noise' && email.lane !== 'fyi')) return [];
  const arrived = Date.parse(email.receivedAt);
  return rules.filter(rule => rule.lane === email.lane && (rule.kind === null || rule.kind === email.kind) && arrived >= Date.parse(rule.since));
}

// Earliest first: Now, then each delay, then Never.
const TRASH_ORDER: readonly RuleTrash[] = ['now', '15m', '1h', '1d', '1w', 'never'];

/** The earlier of two trashes (both from the same arrival). */
export const earlierTrash = (a: RuleTrash, b: RuleTrash): RuleTrash => (TRASH_ORDER.indexOf(a) <= TRASH_ORDER.indexOf(b) ? a : b);

/** Several rules' actions as one: read if any says so, the earliest trash. Null when there's nothing to do. */
export function combineActions(actions: readonly Actions[]): Actions | null {
  const combined = actions.reduce<Actions>((sum, one) => ({markRead: sum.markRead || one.markRead, trash: earlierTrash(sum.trash, one.trash)}), {markRead: false, trash: 'never'});
  return combined.markRead || combined.trash !== 'never' ? combined : null;
}
