// The Inbox's rules. The server sends the groups in order with their rows and counts
// (src/domain/inbox.ts there). The list (logic/all.ts) draws Attention and the shelf from them. This
// file holds what's common: each row's line, Undo's held rows, how the keyboard cursor moves, and
// the counts' at-once changes.
import {INBOX_GROUPS, markAllReadReads} from '@setpoint/shared';
import type {InboxGroup, InboxGroupOut, InboxOut, MailCountsOut, MessageRowOut, MessageType} from '@setpoint/shared';
import type {IconName} from '../ui/glyphs.ts';
import {holds} from './conversation.ts';
import {countdownChange} from './format.ts';

export const GROUP_LABELS: Record<InboxGroup, string> = {
  pinned: 'Pinned', attention: 'Attention', unsorted: 'Unsorted', security: 'Security', deliveries: 'Deliveries', money: 'Money',
  career: 'Career', people: 'People', updates: 'Updates', other: 'Other', noise: 'Noise',
};

/**
 * Each group's glyph, before its header's label and before All's kind word, so a lane reads at a
 * glance without its word. Shape alone, in the header's `ink3`. Only Attention's flag is `caution`,
 * as its count is.
 */
export const GROUP_GLYPHS: Record<InboxGroup, IconName> = {
  pinned: 'keep', attention: 'flag', unsorted: 'pending', security: 'lock', deliveries: 'local_shipping', money: 'payments',
  career: 'work', people: 'person', updates: 'notifications', other: 'mail', noise: 'campaign',
};

/**
 * An email Undo put back (Done, Trash) before the server's list has it again, and where it was, so it
 * shows there at once (nothing else holds a row).
 */
export interface HeldRow {
  group: InboxGroup;
  index: number;
  row: MessageRowOut;
}

/** The server's groups with Undo's held rows back in their places, in the order they came back. */
export const withHeld = (groups: InboxGroupOut[], held: HeldRow[]): InboxGroupOut[] => held.reduce(withOneHeld, groups);

function withOneHeld(groups: InboxGroupOut[], held: HeldRow): InboxGroupOut[] {
  const present = groups.find(group => group.group === held.group);
  if (present?.rows.some(row => row.id === held.row.id)) return groups;
  if (!present) {
    const order = INBOX_GROUPS.indexOf(held.group);
    const at = groups.findIndex(group => INBOX_GROUPS.indexOf(group.group) > order);
    const added: InboxGroupOut = {group: held.group, count: 1, unread: 0, rows: [held.row]};
    return at < 0 ? [...groups, added] : [...groups.slice(0, at), added, ...groups.slice(at)];
  }
  return groups.map(group => {
    if (group !== present) return group;
    const rows = [...group.rows];
    rows.splice(Math.min(held.index, rows.length), 0, held.row);
    return {...group, count: group.count + 1, rows};
  });
}

/**
 * Undo's held rows once the server's list changes: one the list has again is let go. The Pinned shelf
 * doesn't count as its place. Returns `held` itself when none is.
 */
export function letGo(held: HeldRow[], groups: InboxGroupOut[]): HeldRow[] {
  const listed = new Set(groups.filter(group => group.group !== 'pinned').flatMap(group => group.rows.map(row => row.id)));
  const next = held.filter(one => !listed.has(one.row.id));
  return next.length === held.length ? held : next;
}

/** The Inbox without the emails Trash is taking out, before the server's list leaves them out too. A group they leave empty goes. */
export function withoutEmails(groups: InboxGroupOut[], ids: ReadonlySet<number>): InboxGroupOut[] {
  if (!ids.size) return groups;
  return groups.flatMap(group => {
    const rows = group.rows.filter(row => !ids.has(row.id));
    if (rows.length === group.rows.length) return [group];
    if (!rows.length) return [];
    const gone = group.rows.filter(row => ids.has(row.id));
    return [{...group, rows, count: group.count - gone.length, unread: group.unread - gone.filter(row => row.unread).length}];
  });
}

/**
 * Where J and K stop: each row shown (the list's under the group 'all', the shelf's under 'pinned'),
 * and a folded Noise line (Enter opens it).
 */
export type Stop = {key: string; kind: 'row'; group: InboxGroup | 'all'; id: number} | {key: string; kind: 'noise'; date: string} | {key: string; kind: 'mentions'} | {key: string; kind: 'leftOut'};

/** All's stops: every row, newest first, by its id. */
export const allStops = (rows: MessageRowOut[]): Stop[] => rows.map(row => ({key: `all:${row.id}`, kind: 'row', group: 'all', id: row.id}));

export const MENTIONS_KEY = 'mentions';
export const LEFT_OUT_KEY = 'left-out';

/**
 * Search's stops: what's about the search, its fold, open or not, so Enter closes what it opened,
 * then the rows it opened. Then the same for the line of what a suggestion's chips left out.
 */
export const searchStops = ({about, more, mentions, leftOut}: {about: MessageRowOut[]; more: number; mentions: MessageRowOut[]; leftOut?: {more: number; rows: MessageRowOut[]}}): Stop[] => [
  ...allStops(about),
  ...(more > 0 ? [{key: MENTIONS_KEY, kind: 'mentions'} satisfies Stop] : []),
  ...allStops(mentions),
  ...(leftOut?.more ? [{key: LEFT_OUT_KEY, kind: 'leftOut'} satisfies Stop, ...allStops(leftOut.rows)] : []),
];

export const rowKey = (group: InboxGroup, id: number) => `${group}:${id}`;
export const groupKey = (group: InboxGroup) => `group:${group}`;

/** J (+1) and K (−1) from `current`. With no cursor yet, either starts at the top. Stays at the ends. */
export function moveCursor(stops: Stop[], current: string | null, delta: 1 | -1): string | null {
  if (!stops.length) return null;
  const at = current === null ? -1 : stops.findIndex(stop => stop.key === current);
  if (at < 0) return stops[0]!.key;
  return stops[Math.max(0, Math.min(stops.length - 1, at + delta))]!.key;
}

/**
 * The cursor once the list changed: where it was if still there, else the stop that took its place
 * (the next one that remains, or the one before at the end), else none.
 */
export function keepCursor(before: Stop[], after: Stop[], current: string | null): string | null {
  if (current === null) return null;
  const remaining = new Set(after.map(stop => stop.key));
  if (remaining.has(current)) return current;
  const at = before.findIndex(stop => stop.key === current);
  if (at < 0) return null;
  for (const stop of before.slice(at + 1)) if (remaining.has(stop.key)) return stop.key;
  for (const stop of before.slice(0, at).reverse()) if (remaining.has(stop.key)) return stop.key;
  return null;
}

/** The stop of an email, in the first group that shows it (the Pinned shelf, then its own). */
export function stopOf(stops: Stop[], id: number): Stop | null {
  return stops.find(stop => stop.kind === 'row' && stop.id === id) ?? null;
}

/** The email after (+1) or before (−1) `id` among the rows, for the reader's ↑ ↓. */
export function neighbour(stops: Stop[], id: number, delta: 1 | -1): number | null {
  const rows = stops.filter((stop): stop is Extract<Stop, {kind: 'row'}> => stop.kind === 'row');
  const at = rows.findIndex(stop => stop.id === id);
  if (at < 0) return null;
  return rows[at + delta]?.id ?? null;
}

/** Who a row is from: the organisation ("Northwind Talent"), else the sender's name. */
export const sender = (row: Pick<MessageRowOut, 'organisation' | 'from_name'>) => row.organisation ?? row.from_name;

/**
 * A one-line row's text: its lead, then " · " and the rest in `ink3`. The summary, when triage wrote
 * one, takes the subject's place, and the subject moves to the row's tooltip. Otherwise the
 * subject leads. A security row's lead is its decisive fact ("New sign-in · MacBook Pro · Los
 * Angeles"). A code row shows its code. The platform ("via Workday") ends the line, as the Attention
 * row has it after the sender.
 */
export interface RowLine {
  from: string;
  subject: string;
  summary: string | null;
  code: {value: string; expires_at: string} | null;
  title: string | null;
}

export function rowLine(row: MessageRowOut): RowLine {
  const from = sender(row);
  if (row.code) return {from, subject: row.subject, summary: null, code: row.code, title: null};
  if (row.fact) {
    const [what, ...rest] = row.fact.split(' · ');
    return {from, subject: what ?? row.fact, summary: rest.length ? rest.join(' · ') : null, code: null, title: null};
  }
  const via = row.via ? `via ${row.via}` : null;
  if (row.summary) return {from, subject: row.summary, summary: via, code: null, title: row.subject};
  return {from, subject: row.subject, summary: via, code: null, title: null};
}

/** The rows of email `id`'s conversation, wherever the Inbox shows it. */
function rowsOf(inbox: InboxOut, id: number): {group: InboxGroupOut; row: MessageRowOut}[] {
  return inbox.groups.flatMap(group => group.rows.filter(row => holds(row, id)).map(row => ({group, row})));
}

/** The counts with an email back in the Inbox (Unsnooze): in Attention's when it's there, and in the unread ones when it's unread. */
function countsBack(counts: MailCountsOut, row: MessageRowOut, attention: boolean): MailCountsOut {
  const unread = row.unread ? 1 : 0;
  return {
    attention: counts.attention + (attention ? 1 : 0),
    unread: counts.unread + unread,
    unread_fyi: counts.unread_fyi + (row.lane === 'fyi' ? unread : 0),
    accounts: counts.accounts.map(account => (account.account_id === row.account_id ? {...account, unread: account.unread + unread} : account)),
  };
}

function countsAfter(counts: MailCountsOut, row: MessageRowOut, change: {read: boolean; leavesAttention: boolean}): MailCountsOut {
  const read = change.read && row.unread;
  return {
    attention: counts.attention - (change.leavesAttention ? 1 : 0),
    unread: counts.unread - (read ? 1 : 0),
    unread_fyi: counts.unread_fyi - (read && row.lane === 'fyi' ? 1 : 0),
    accounts: counts.accounts.map(account => (read && account.account_id === row.account_id ? {...account, unread: account.unread - 1} : account)),
  };
}

/**
 * Opening an unread email reads it. The unread counts drop at once, its account's too. Attention's
 * count doesn't (it drops only on Done). The row stays where it is, read.
 */
export function countsAfterOpen(counts: MailCountsOut, row: MessageRowOut): MailCountsOut {
  return countsAfter(counts, row, {read: true, leavesAttention: false});
}

export function inboxAfterOpen(inbox: InboxOut, id: number): InboxOut {
  const found = rowsOf(inbox, id)[0];
  if (!found?.row.unread) return inbox;
  return {
    ...inbox,
    groups: inbox.groups.map(group => (group.rows.some(row => holds(row, id))
      ? {...group, unread: group.unread - 1, rows: group.rows.map(row => (holds(row, id) ? {...row, unread: false} : row))}
      : group)),
    counts: countsAfterOpen(inbox.counts, found.row),
  };
}

/**
 * Done takes an email out of the Inbox's lane groups (the Pinned shelf keeps a pinned one).
 * Attention's count drops if it was in Attention, and an unread one leaves the unread counts with it.
 */
export function countsAfterDone(counts: MailCountsOut, row: MessageRowOut, wasAttention: boolean): MailCountsOut {
  return countsAfter(counts, row, {read: true, leavesAttention: wasAttention});
}

export function inboxAfterDone(inbox: InboxOut, id: number): InboxOut {
  const found = rowsOf(inbox, id).find(({group}) => group.group !== 'pinned');
  if (!found) return inbox;
  const wasAttention = found.group.group === 'attention';
  const groups = inbox.groups.flatMap(group => {
    if (group.group === 'pinned' || !group.rows.some(row => holds(row, id))) return [group];
    const rows = group.rows.filter(row => !holds(row, id));
    return rows.length ? [{...group, count: group.count - 1, unread: group.unread - (found.row.unread ? 1 : 0), rows}] : [];
  });
  return {...inbox, groups, counts: countsAfterDone(inbox.counts, found.row, wasAttention)};
}

/**
 * Snooze takes an email out of the Inbox until it returns: out of every group, the Pinned shelf
 * too, and out of the counts, unread and Attention's, as the server leaves it out of them.
 */
export function inboxAfterSnooze(inbox: InboxOut, id: number): InboxOut {
  const found = rowsOf(inbox, id);
  if (!found.length) return inbox;
  const {row} = found[0]!;
  const wasAttention = found.some(({group}) => group.group === 'attention') && !row.done;
  return {...inbox, groups: withoutEmails(inbox.groups, new Set([row.id])), counts: countsAfter(inbox.counts, row, {read: true, leavesAttention: wasAttention})};
}

const FYI_GROUPS = {security: 'security', deliveries: 'deliveries', money: 'money', career: 'career', people: 'people', updates: 'updates', other: 'other'} as const;

/**
 * The group a row from outside the Inbox belongs to (the Pinned shelf aside), or null when it isn't
 * in the Inbox: the server's rule (src/domain/inbox.ts there › laneGroup). Done mail is out, as is
 * read FYI and Noise mail.
 */
export function inboxGroupOf(row: Pick<MessageRowOut, 'done' | 'lane' | 'kind' | 'unread'>): InboxGroup | null {
  if (row.done) return null;
  if (row.lane === null) return 'unsorted';
  if (row.lane === 'attention') return 'attention';
  if (!row.unread) return null;
  if (row.lane === 'noise') return 'noise';
  return FYI_GROUPS[row.kind ?? 'other'];
}

// A group's rows, newest first: a returned email by its return, as the server sorts them.
const sortAt = (row: MessageRowOut) => row.returned_at ?? row.received_at;

/**
 * Unsnooze puts an email back in the Inbox as it was: in its group by its time, on the Pinned shelf
 * too when it's pinned, and in the counts. One the Inbox already holds stays as it is, and one that
 * belongs to no group and isn't pinned stays out, as does one of another account than the Inbox shows.
 */
export function inboxAfterUnsnooze(inbox: InboxOut, from: MessageRowOut): InboxOut {
  if (rowsOf(inbox, from.id).length || (inbox.account_id !== null && inbox.account_id !== from.account_id)) return inbox;
  const {snoozed_until: _until, ...row} = from;
  const group = inboxGroupOf(row);
  if (!group && !row.pinned) return inbox;
  let groups = inbox.groups;
  if (group) {
    const present = groups.find(one => one.group === group);
    if (present) {
      groups = groups.map(one => {
        if (one !== present) return one;
        const at = one.rows.findIndex(other => sortAt(other) < sortAt(row));
        const rows = at < 0 ? [...one.rows, row] : [...one.rows.slice(0, at), row, ...one.rows.slice(at)];
        return {...one, count: one.count + 1, unread: one.unread + (row.unread ? 1 : 0), rows};
      });
    } else {
      const order = INBOX_GROUPS.indexOf(group);
      const at = groups.findIndex(one => INBOX_GROUPS.indexOf(one.group) > order);
      const added: InboxGroupOut = {group, count: 1, unread: row.unread ? 1 : 0, rows: [row]};
      groups = at < 0 ? [...groups, added] : [...groups.slice(0, at), added, ...groups.slice(at)];
    }
  }
  const back = {...inbox, groups, counts: countsBack(inbox.counts, row, group === 'attention')};
  return row.pinned ? inboxAfterPin(back, row.id, true, row) : back;
}

/**
 * Pin puts an email on the Pinned shelf, newest pin first, and leaves it in its group too (the
 * server's rule). Unpin takes it off the shelf. Shown at once, before the server answers. An email
 * the Inbox doesn't hold (pinned from All) comes from `from`, onto the shelf.
 */
export function inboxAfterPin(inbox: InboxOut, id: number, pinned: boolean, from: MessageRowOut | null = null): InboxOut {
  const outside = from ?? undefined;
  const found = rowsOf(inbox, id).find(({group}) => group.group !== 'pinned')?.row ?? rowsOf(inbox, id)[0]?.row ?? outside;
  if (!found) return inbox;
  const flagged = (rows: MessageRowOut[]) => rows.map(row => (holds(row, id) ? {...row, pinned} : row));
  const rest = inbox.groups.filter(group => group.group !== 'pinned').map(group => ({...group, rows: flagged(group.rows)}));
  const shelf = inbox.groups.find(group => group.group === 'pinned');
  const rows = (shelf?.rows ?? []).filter(row => !holds(row, id));
  if (pinned) rows.unshift({...found, pinned: true});
  if (!rows.length) return {...inbox, groups: rest};
  const pinnedGroup: InboxGroupOut = {group: 'pinned', count: rows.length, unread: rows.filter(row => row.unread).length, rows};
  return {...inbox, groups: [pinnedGroup, ...rest]};
}

/**
 * Whether a pin lands where it's seen: any of the places (the shelf's rows, or with no shelf yet the
 * first day's header, where it comes) shows more than a pixel inside the list's box. None to go by
 * counts as seen.
 */
export function inSight(places: {top: number; bottom: number}[], box: {top: number; bottom: number}): boolean {
  return !places.length || places.some(place => place.bottom > box.top + 1 && place.top < box.bottom - 1);
}

/** A Security row (a code, a sign-in alert): Mark all as read leaves it unread. */
const isSecurity = (row: MessageRowOut) => row.lane === 'fyi' && row.kind === 'security';

/**
 * Mark all as read: every unread email outside Attention and Security reads. FYI and Noise rows
 * leave, as read mail does. Unsorted and the Pinned shelf keep theirs, read. Attention is untouched.
 * The counts drop by each email that read.
 */
export function inboxAfterMarkAllRead(inbox: InboxOut): InboxOut {
  const reads = (row: MessageRowOut, group: InboxGroup) => row.unread && group !== 'attention' && !isSecurity(row);
  const read = new Map<number, MessageRowOut>();
  const groups = inbox.groups.flatMap(group => {
    if (group.group === 'attention') return [group];
    for (const row of group.rows) if (reads(row, group.group)) read.set(row.id, row);
    if (group.group === 'pinned' || group.group === 'unsorted') {
      const rows = group.rows.map(row => (reads(row, group.group) ? {...row, unread: false} : row));
      return [{...group, rows, unread: rows.filter(row => row.unread).length}];
    }
    const rows = group.rows.filter(row => !reads(row, group.group));
    return rows.length ? [{...group, rows, count: group.count - (group.rows.length - rows.length), unread: rows.filter(row => row.unread).length}] : [];
  });
  return {...inbox, groups, counts: [...read.values()].reduce((counts, row) => countsAfterOpen(counts, row), inbox.counts)};
}

/** Whether Mark all as read reads the email, by the rule the server picks them by. */
export const markAllReads = (row: MessageRowOut): boolean => markAllReadReads(row);

/**
 * The emails Mark all as read reads, each once, though the Pinned shelf shows it twice: the Inbox's
 * groups', and the days' `shown` (they keep read FYI mail, and Undo's unread is there first).
 * Its toast counts them, and Undo marks them unread again.
 */
export const markAllReadIds = (groups: InboxGroupOut[], shown: MessageRowOut[] = []): number[] =>
  [...new Set([...groups.flatMap(group => group.rows), ...shown].filter(row => markAllReads(row)).map(row => row.id))];

/** Mark unread (⌘K): its dot comes back where it shows, and it counts as unread again. */
export function inboxAfterUnread(inbox: InboxOut, id: number): InboxOut {
  const found = rowsOf(inbox, id)[0];
  if (!found || found.row.unread) return inbox;
  const row = found.row;
  const counts = inbox.counts;
  return {
    ...inbox,
    groups: inbox.groups.map(group => (group.rows.some(one => holds(one, id))
      ? {...group, unread: group.unread + 1, rows: group.rows.map(one => (holds(one, id) ? {...one, unread: true} : one))}
      : group)),
    counts: {
      ...counts, unread: counts.unread + 1, unread_fyi: counts.unread_fyi + (row.lane === 'fyi' ? 1 : 0),
      accounts: counts.accounts.map(one => (one.account_id === row.account_id ? {...one, unread: one.unread + 1} : one)),
    },
  };
}

/**
 * Whether a row shows its change waiting for the provider (.5 opacity). Opening an email reads it
 * by the way, so its mark-read waits quietly. A change the user asked for (Trash, Mark all as read,
 * Mark unread) shows until the provider confirms it.
 */
export const showsPending = (row: Pick<MessageRowOut, 'command'>) => row.command?.state === 'pending' && row.command.kind !== 'open';

/**
 * The email that opens after Done or Trash on the open one: the next email row in list order, the
 * one that takes its place. It skips group headers, collapsed groups and the same email shown again
 * (the Pinned shelf). None at the end: the reader closes.
 */
export function nextAfterLeaving(stops: Stop[], key: string | null, id: number): number | null {
  const rows = stops.filter((stop): stop is Extract<Stop, {kind: 'row'}> => stop.kind === 'row');
  let at = key === null ? -1 : rows.findIndex(stop => stop.key === key && stop.id === id);
  if (at < 0) at = rows.findIndex(stop => stop.id === id);
  if (at < 0) return null;
  return rows.slice(at + 1).find(stop => stop.id !== id)?.id ?? null;
}

/** Whether a code's row has expired: it leaves the Inbox then, before the server's next answer. */
export const codeExpired = (row: Pick<MessageRowOut, 'code'>, now: number) => row.code !== null && Date.parse(row.code.expires_at) <= now;

/**
 * The next moment a code row changes by itself, its countdown's words or its leaving at expiry, so
 * the list moves on then rather than on the app's next 15 s tick. Null with no code showing.
 */
export function nextCodeChange(rows: Pick<MessageRowOut, 'code'>[], now: number): number | null {
  const moments = rows.flatMap(row => {
    const at = row.code ? countdownChange(row.code.expires_at, now) : null;
    return at === null ? [] : [at];
  });
  return moments.length ? Math.min(...moments) : null;
}

/** The Inbox without code rows past their expiry. A group they leave empty goes too. */
export function withoutExpiredCodes(groups: InboxGroupOut[], now: number): InboxGroupOut[] {
  if (!groups.some(group => group.rows.some(row => codeExpired(row, now)))) return groups;
  return groups.flatMap(group => {
    const rows = group.rows.filter(row => !codeExpired(row, now));
    if (rows.length === group.rows.length) return [group];
    if (!rows.length) return [];
    return [{...group, rows, count: rows.length, unread: rows.filter(row => row.unread).length}];
  });
}

/**
 * A pattern prompt: mail of one organisation and type that the user keeps marking Done from the row
 * without opening. Triage offers these, and this is the shape the web expects.
 */
export interface PatternPrompt {
  id: number;
  organisation: string;
  type: MessageType | null;
  count: number;
  protected?: boolean;
}

const TYPE_PLURALS: Record<MessageType, string> = {
  confirmation: 'confirmations', rejection: 'rejections', receipt: 'receipts', shipping: 'shipping updates', deadline: 'deadlines',
  reminder: 'reminders', verification_code: 'codes', alert: 'alerts', newsletter: 'newsletters', statement: 'statements',
};

/** "You've cleared 4 Northwind newsletters without opening them. Send these to FYI from now on?" */
export const promptText = (prompt: PatternPrompt) =>
  `You've cleared ${prompt.count} ${prompt.organisation} ${prompt.type ? TYPE_PLURALS[prompt.type] : 'emails'} without opening them. Send these to FYI from now on?`;

/** The one prompt Attention shows: the first not answered here, never one about protected mail. */
export function visiblePrompt(prompts: PatternPrompt[] | undefined, answered: ReadonlySet<number>): PatternPrompt | null {
  return prompts?.find(prompt => !prompt.protected && !answered.has(prompt.id) && prompt.count > 0) ?? null;
}

// The 7 px dot, its 6 px gap and a pixel for the type's rounding.
const ACCOUNT_DOT = 14;
const ACCOUNT_LEAST = 76;
const ACCOUNT_MOST = 160;

/**
 * The rows' account column: the longest label (its width at 12 px) with its dot, so every row's
 * account lines up and none runs into the age. 76 px at least, 160 at most, a longer label cut.
 */
export function accountColumn(labelWidths: number[]): number {
  return Math.min(ACCOUNT_MOST, Math.max(ACCOUNT_LEAST, Math.ceil(Math.max(0, ...labelWidths) + ACCOUNT_DOT)));
}
