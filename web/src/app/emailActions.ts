// An email's actions, one list for ⌘K's This email (board 20), the reader's More (its proposals on
// Security and Noise mail) and the right-click menu on its row, so they can't drift. ⌘K's order:
// Done H (Attention mail not yet Done), Trash E, Pin or Unpin P (none on a snoozed email), Snooze S (which opens the
// reader's snooze menu; the right-click menu's has Tomorrow, Next weekday and Pick, and Unsnooze on a snoozed email), Open in Gmail O (Gmail's mail), Reply R,
// Reply all A and Forward F (on the desktop; Reply all only in ⌘K, when the email has others to reply to),
// Add to calendar, Add as task, Check in on this, Ask about this email (the menu's only: ⌘K's Ask Alfred row asks about
// the open email), Unsubscribe (where the open email has its
// sender's unsubscribe page), Add to rule… (a list of its own), Mark unread ⇧U. They come in four
// groups, with a hairline between, the same in ⌘K and the menu: Done to Open in Gmail, the replies,
// the make actions, then Unsubscribe, Add to rule… and the read state. The menu leads
// with Open ↵ and offers Mark read on an unread row in Mark unread's place. It ends with its Copy
// items: the sender's address and a code row's code, whose copy reads the email. Sent mail has Open,
// Trash, Open in Gmail, Reply, Forward and the make actions only: no Done, Pin, rules or read state.
import type {ItemKind, MessageRowOut, RuleOut} from '@setpoint/shared';
import {setRuleMatch} from '../api/settings.ts';
import {readerActions} from '../logic/reader.ts';
import {selectionOffers} from '../logic/selection.ts';
import {snoozeOptions} from '../logic/snooze.ts';
import {joinLine, ruleDestination, ruleLine, rulesToAddTo, ruleSender, withSender} from '../logic/settings.ts';
import type {RuleSender} from '../logic/settings.ts';
import {emailCheckInRow} from './alfred/CheckInSheet.tsx';
import {copyText} from './ContextMenu.tsx';
import type {MenuAction} from './ContextMenu.tsx';
import {openRuleDraft, openSettings} from './settings/store.ts';
import {openSnooze, pickAction} from './SnoozeMenu.tsx';
import {showToast, toastFailure} from './toast.ts';

export interface EmailHandlers {
  done: () => void;
  trash: () => void;
  pin: () => void;
  openInGmail: () => void;
  propose: (kind: ItemKind) => void;
  ask: () => void;
  markUnread: () => void;
  // The menu's own: Open, Mark read on an unread row, and what a copied code does.
  open?: () => void;
  markRead?: () => void;
  codeCopied?: () => void;
  // The composer's, on the desktop only: Reply, and Reply all when the email has others.
  reply?: () => void;
  replyAll?: () => void;
  forward?: () => void;
  // The menu's Snooze: its times (snoozeItems), and on a snoozed email its new times and Unsnooze.
  snoozeTimes?: MenuAction[];
  // ⌘K's Snooze, where the reader has a snooze menu: it opens that menu. Its key named only where S works.
  snoozeMenu?: boolean;
  snoozeKey?: boolean;
  // The reader's, when the open email has its sender's unsubscribe page: it opens that page.
  unsubscribe?: () => void;
  // The reader's: the open conversation's emails, as an email there has no thread on its row.
  conversation?: readonly number[];
}

/**
 * Snooze's times for a right-click menu: Tomorrow and Next weekday, each with its moment, Pick a date
 * and time (its panel in the menu's place), and Unsnooze last on a snoozed email.
 */
export function snoozeItems(now: number, taskTime: string | null, zone: string, pick: (until: number) => void, unsnooze?: () => void): MenuAction[] {
  return [
    ...snoozeOptions(now, taskTime, zone).flatMap((option): MenuAction[] => (option.until === null ? [] : [{
      id: `snooze-${option.choice}`, label: option.when ? `${option.label} · ${option.when}` : option.label, icon: 'snooze', run: () => pick(option.until!),
    }])),
    pickAction(pick),
    ...(unsnooze ? [{id: 'unsnooze', group: 'end', label: 'Unsnooze', icon: 'snooze', run: unsnooze} satisfies MenuAction] : []),
  ];
}

/** ⌘K's Snooze: it opens that snooze menu, once the palette has gone. S where the key works. */
const snoozeCommand = (target: 'reader' | 'selection', key: boolean): MenuAction => ({
  id: 'snooze', group: 'act', label: 'Snooze', icon: 'snooze', ...(key ? {hint: 'S'} : {}), run: () => void openSnooze(target),
});

/** Reply R and Reply all A, where the composer is. */
const replies = (on: EmailHandlers): MenuAction[] => [
  ...(on.reply ? [{id: 'reply', group: 'reply', label: 'Reply', icon: 'reply', hint: 'R', run: on.reply} satisfies MenuAction] : []),
  ...(on.replyAll ? [{id: 'reply-all', group: 'reply', label: 'Reply all', icon: 'reply_all', hint: 'A', run: on.replyAll} satisfies MenuAction] : []),
  ...(on.forward ? [{id: 'forward', group: 'reply', label: 'Forward', icon: 'forward', hint: 'F', run: on.forward} satisfies MenuAction] : []),
];

// ⌘K has its own Ask Alfred row, which on an open email asks about it, so it doesn't list this too.
const askAction = (on: EmailHandlers, menu: boolean): MenuAction[] =>
  (menu ? [{id: 'ask', group: 'make', label: 'Ask about this email', icon: 'auto_awesome', keywords: 'alfred', run: on.ask}] : []);

// Check in on this: a check-in on the email, set with no model call, or the one its conversation has,
// opening it (alfred/CheckInSheet.tsx).
const checkInAction = (row: MessageRowOut, on: EmailHandlers): MenuAction => emailCheckInRow(row, 'alfred remind follow up reply check-in', on.conversation);

/**
 * `gmail`: whether its account is Gmail's (false hides Open in Gmail, as null does until it's known).
 * `rules`: Settings › Mail's, for Add to rule (none offered to join until they're in).
 * `sent`: the email is shown as sent mail (in Sent, or sent-only mail anywhere).
 */
export function emailActions(row: MessageRowOut, gmail: boolean | null, on: EmailHandlers, where: 'menu' | 'palette', rules: RuleOut[] | undefined,
  sent = row.sent_only === true): MenuAction[] {
  const menu = where === 'menu';
  if (sent) {
    return [
      ...(menu && on.open ? [{id: 'open', group: 'open', label: 'Open', icon: 'mail', hint: '↵', run: on.open} satisfies MenuAction] : []),
      {id: 'trash', group: 'act', label: 'Trash', icon: 'delete', hint: 'E', danger: menu, run: on.trash},
      ...(gmail ? [{id: 'gmail', group: 'act', label: 'Open in Gmail', icon: 'open_in_new', hint: 'O', run: on.openInGmail} satisfies MenuAction] : []),
      ...replies(on),
      {id: 'event', group: 'make', label: 'Add to calendar', icon: 'event', run: () => on.propose('event')},
      {id: 'task', group: 'make', label: 'Add as task', icon: 'task_alt', run: () => on.propose('task')},
      checkInAction(row, on),
      ...askAction(on, menu),
    ];
  }
  const unread = menu && row.unread && on.markRead;
  return [
    ...(menu && on.open ? [{id: 'open', group: 'open', label: 'Open', icon: 'mail', hint: '↵', run: on.open} satisfies MenuAction] : []),
    ...(readerActions(row).done ? [{id: 'done', group: 'act', label: 'Done', icon: 'check', hint: 'H', run: on.done} satisfies MenuAction] : []),
    {id: 'trash', group: 'act', label: 'Trash', icon: 'delete', hint: 'E', danger: menu, run: on.trash},
    // A snoozed email has no Pin. Its Snooze changes its time, or ends it.
    ...(row.snoozed_until ? [] : [{id: 'pin', group: 'act', label: row.pinned ? 'Unpin' : 'Pin', icon: row.pinned ? 'keep_off' : 'keep', hint: 'P', run: on.pin} satisfies MenuAction]),
    ...(menu && on.snoozeTimes ? [{id: 'snooze', group: 'act', label: 'Snooze', icon: 'snooze', run: () => {}, items: on.snoozeTimes} satisfies MenuAction] : []),
    ...(!menu && on.snoozeMenu ? [snoozeCommand('reader', on.snoozeKey === true)] : []),
    ...(gmail ? [{id: 'gmail', group: 'act', label: 'Open in Gmail', icon: 'open_in_new', hint: 'O', run: on.openInGmail} satisfies MenuAction] : []),
    ...replies(on),
    {id: 'event', group: 'make', label: 'Add to calendar', icon: 'event', run: () => on.propose('event')},
    {id: 'task', group: 'make', label: 'Add as task', icon: 'task_alt', run: () => on.propose('task')},
    checkInAction(row, on),
    ...askAction(on, menu),
    ...(on.unsubscribe ? [{id: 'unsubscribe', group: 'tidy', label: 'Unsubscribe', icon: 'unsubscribe', run: on.unsubscribe} satisfies MenuAction] : []),
    ...ruleActions(row, rules),
    unread
      ? {id: 'read', group: 'tidy', label: 'Mark read', icon: 'mark_email_read', run: on.markRead!}
      : {id: 'unread', group: 'tidy', label: 'Mark unread', icon: 'mark_email_unread', hint: '⇧U', run: on.markUnread},
    ...(menu ? [
      {id: 'copy-address', group: 'copy', label: 'Copy sender address', icon: 'alternate_email', run: () => copyText(row.from_address)} satisfies MenuAction,
      ...(row.code ? [{id: 'copy-code', group: 'copy', label: 'Copy code', icon: 'content_copy', run: () => copyText(row.code!.value, row.code!.value, on.codeCopied)} satisfies MenuAction] : []),
    ] : []),
  ];
}

/** Reply, Reply all and Forward on a selection: one composer window per email. */
export interface AnswerHandlers {
  reply: () => void;
  replyAll: () => void;
  forward: () => void;
}

export interface SelectionHandlers extends AnswerHandlers {
  done: () => void;
  trash: () => void;
  pin: () => void;
  snooze: (until: number) => void;
  // The menu's Snooze: its times (snoozeItems), for every selected email.
  snoozeTimes?: MenuAction[];
  markRead: () => void;
  markUnread: () => void;
  clear: () => void;
}

/** Reply R, Reply all A and Forward F on a selection, when it offers them (2 to 5 emails). */
export const selectionAnswers = (rows: MessageRowOut[], on: AnswerHandlers): MenuAction[] => (selectionOffers(rows).answer ? [
  {id: 'reply', group: 'reply', label: 'Reply', icon: 'reply', hint: 'R', run: on.reply},
  {id: 'reply-all', group: 'reply', label: 'Reply all', icon: 'reply_all', hint: 'A', run: on.replyAll},
  {id: 'forward', group: 'reply', label: 'Forward', icon: 'forward', hint: 'F', run: on.forward},
] : []);

/**
 * A selection's actions, for its right-click menu and ⌘K, as its pane's tools: Done H
 * for the emails that can be ("Done 2" when not all of them), Trash E, Pin or Unpin P, Snooze when every
 * one can be snoozed (⌘K's S opens its snooze menu, the right-click menu's holds its times), Reply R,
 * Reply all A and Forward F on 2 to 5 emails, Mark read or Mark unread ⇧U, Clear selection. Nothing
 * that's one email's only.
 */
export function selectionActions(rows: MessageRowOut[], on: SelectionHandlers, where: 'menu' | 'palette'): MenuAction[] {
  const offer = selectionOffers(rows);
  return [
    ...(offer.done ? [{id: 'done', group: 'act', label: offer.done === rows.length ? 'Done' : `Done ${offer.done}`, icon: 'check', hint: 'H', run: on.done} satisfies MenuAction] : []),
    {id: 'trash', group: 'act', label: 'Trash', icon: 'delete', hint: 'E', danger: where === 'menu', run: on.trash},
    {id: 'pin', group: 'act', label: offer.pin ? 'Pin' : 'Unpin', icon: offer.pin ? 'keep' : 'keep_off', hint: 'P', run: on.pin},
    ...(!offer.snooze ? [] : where === 'palette' ? [snoozeCommand('selection', true)]
      : on.snoozeTimes ? [{id: 'snooze', group: 'act', label: 'Snooze', icon: 'snooze', run: () => {}, items: on.snoozeTimes} satisfies MenuAction] : []),
    ...selectionAnswers(rows, on),
    offer.read
      ? {id: 'read', group: 'read', label: 'Mark read', icon: 'mark_email_read', run: on.markRead}
      : {id: 'unread', group: 'read', label: 'Mark unread', icon: 'mark_email_unread', hint: '⇧U', run: on.markUnread},
    {id: 'clear', group: 'clear', label: 'Clear selection', icon: 'close', hint: 'Esc', run: on.clear},
  ];
}

/**
 * Add to rule…: a list in its place, in the menu and ⌘K alike. New rule from the sender opens
 * Settings › Mail's Add rule filled in with it and where the email is now. Then come the written
 * rules the sender can join (rulesToAddTo: sender-only ones, those sending where the email is now
 * first, at most 5), which it then matches too, each destination first on one line with its whole
 * rule line as its tip. All rules… opens Settings › Mail. The email itself stays where it is,
 * because a rule sorts new mail.
 */
function ruleActions(row: MessageRowOut, rules: RuleOut[] | undefined): MenuAction[] {
  const sender = ruleSender(row.from_address);
  if (!sender) return [];
  const destination = ruleDestination(row.lane, row.kind);
  const fresh: MenuAction = {
    id: 'rule-new', group: 'rule-new', label: `New rule from ${sender.text}…`, icon: 'add',
    run: () => openRuleDraft({from: sender.text, destination}),
  };
  const joins = rulesToAddTo(rules, sender, destination).map((rule): MenuAction => ({
    id: `rule-${rule.id}`, group: 'rule', label: joinLine(rule), tip: ruleLine(rule), icon: 'rule', run: () => addToRule(rule, sender),
  }));
  const all: MenuAction = {id: 'rule-all', group: 'rule-all', label: 'All rules…', icon: 'settings', run: () => openSettings('mail')};
  return [{id: 'rule', group: 'tidy', label: 'Add to rule…', icon: 'rule', run: () => {}, items: [fresh, ...joins, all]}];
}

function addToRule(rule: RuleOut, sender: RuleSender) {
  const undo = () => void setRuleMatch(rule.id, rule.match).catch(toastFailure('Failed to undo'));
  void setRuleMatch(rule.id, withSender(rule.match, sender))
    .then(() => showToast(`Added ${sender.text} to the rule`, {label: 'Undo', run: undo}), toastFailure('Failed to add to the rule'));
}
