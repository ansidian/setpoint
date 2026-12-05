// Alfred's page: his chats, kept until deleted, and his check-ins.
//
//   GET    /api/alfred/chats                      ChatsOut (Chats: newest first, with Archived's count)
//   GET    /api/alfred/chats?archived=1           ChatsOut (Archived)
//   GET    /api/alfred/chats?q=parking            ChatsOut (every chat with the words in it, Archived too)
//   PATCH  /api/alfred/conversations/:id          ChatPatchInput     204 (renamed)
//   POST   /api/alfred/conversations/:id/archive                     204
//   POST   /api/alfred/conversations/:id/unarchive                   204 (back in Chats, touched now)
//   POST   /api/alfred/conversations/:id/read                        204 (a run chat opened: its result is read)
//   DELETE /api/alfred/conversations/:id                             204 (gone for good; Undo holds it back)
//   GET    /api/alfred/tabs                       TabsOut (the chats open as tabs, in the order opened)
//   POST   /api/alfred/tabs                       TabInput           204 (a chat opened as a tab, at the end)
//   DELETE /api/alfred/tabs/:conversation_id                         204 (its tab closed; the chat stays)
//   GET    /api/alfred/check-ins                  CheckInsOut (Ready to read, Upcoming, Earlier)
//   POST   /api/alfred/check-ins                  CheckInSheetInput  CheckInOut (Check in on this: one set from a task or an email, no model)
//   PATCH  /api/alfred/check-ins/:id              CheckInPatchInput  CheckInOut (what and when, while upcoming)
//   POST   /api/alfred/check-ins/:id/done                            204 (Done)
//   POST   /api/alfred/check-ins/:id/again        CheckInAgainInput  CheckInOut (one that ran, back in Upcoming to run again)
//   POST   /api/alfred/check-ins/:id/mark-done                       CommandOut (its one open task completed, and it closes as Done)
//   POST   /api/alfred/check-ins/:id/mark-done/undo  MarkDoneUndoInput CommandOut (the task reopened, and its finding back to read)
//   DELETE /api/alfred/check-ins/:id                                 204
//   GET    /api/alfred/permissions                AlfredPermissionsOut (Settings › Alfred's rows, in sections)
//
// The chat itself is GET /api/alfred/conversations/:id (api/search.ts), and a follow-up POST
// /api/alfred/ask with its id. Changes ride on the `alfred` live event.
import {z} from 'zod';
import {CHECK_IN_SHEET_CHOICES} from '../enums.ts';
import type {CheckInClosing, CheckInSheetSource, CheckInStatus} from '../enums.ts';
import {instant} from './common.ts';
import type {AnswerItemOut, AnswerSourceOut} from './search.ts';
import type {AlfredPermissionState} from '../settings.ts';

/**
 * A row of Settings › Alfred › Permissions: one thing he can do. Its state is the setting's
 * `alfred.permissions[id]`, or `default` while that names none. `states` are what it may be set to.
 */
export interface AlfredPermissionRowOut {
  id: string;
  name: string;
  description: string;
  default: AlfredPermissionState;
  states: AlfredPermissionState[];
}

/** Settings › Alfred › Permissions: its sections in order, a module's only while it's on. */
export interface AlfredPermissionsOut {
  sections: {name: string; rows: AlfredPermissionRowOut[]}[];
}

/** Where a run of words matched in a chat search: UTF-16 offsets into `text`, end exclusive. */
export interface ChatMatchOut {
  text: string;
  start: number;
  end: number;
}

/** A row of Chats. */
export interface ChatRowOut {
  conversation_id: number;
  name: string;
  // When it was last asked, archived or unarchived.
  touched_at: string;
  // The start of its last answer, or null (none yet, or it couldn't find it).
  last_answer: string | null;
  archived_at: string | null;
  // A check-in's result here waits to be read.
  ready: boolean;
  // When the next check-in set up here runs, or null.
  waiting: string | null;
  // In a search's results: what it matched, around the words.
  match: ChatMatchOut | null;
  // Open as a tab in Alfred's window.
  tab: boolean;
  // A question waits here from its first pause until its turn ends (`answering`), and while he
  // waits for the user's Allow or Deny, what he wants to do ("Search your mail for “lease renewal”").
  answering: boolean;
  paused: string | null;
}

export interface ChatsOut {
  chats: ChatRowOut[];
  // How many chats are archived (the fold row under Chats).
  archived: number;
}

/**
 * A chat open as a tab in Alfred's window, the same on every device. A new chat becomes one once its
 * first answer is kept; before that it's a tab on the device that asked it only.
 */
export interface TabOut {
  conversation_id: number;
  name: string;
  // The email it's about (Ask about this email, or asked with one open), or null.
  message_id: number | null;
  // How many turns it has: more than a device holds, and that device reads it again.
  turns: number;
  // The question it waits on from its first pause until its turn ends, and the pause waiting: a
  // device showing other ones reads it again.
  asking: string | null;
  pause_id: number | null;
}

export interface TabsOut {
  tabs: TabOut[];
}

/** A chat opened as a tab (one already open stays where it is). */
export const tabInput = z.strictObject({conversation_id: z.int().positive()});
export type TabInput = z.infer<typeof tabInput>;

/** A chat's name changed by the user. */
export const chatPatchInput = z.strictObject({name: z.string().trim().min(1, 'A chat needs a name').max(80, 'A chat’s name is at most 80 characters')});
export type ChatPatchInput = z.infer<typeof chatPatchInput>;

/** A chat a check-in links to, by its id and name. */
export interface ChatLinkOut {
  conversation_id: number;
  name: string;
  archived: boolean;
}

/** A check-in, as Check-ins and its editor show it. */
export interface CheckInOut {
  check_in_id: number;
  // Its run chat's name after "Check-in · ".
  title: string;
  // What Alfred will check.
  what: string;
  // The user's words, and when they said them.
  asked: string;
  asked_at: string;
  note: string;
  due_at: string;
  status: CheckInStatus;
  closed_as: CheckInClosing | null;
  ran_at: string | null;
  closed_at: string | null;
  // The run's answer, its first sentence.
  finding: string | null;
  // The latest run's whole answer (its first sentence is `finding`), or null before it ran.
  result: string | null;
  // Each run's turn in its run chat, oldest first: more than one once asked again.
  runs: CheckInRunOut[];
  // Why it couldn't run, when it couldn't.
  error: string | null;
  // The chat it was set up in, and the chat it ran in.
  chat: ChatLinkOut | null;
  run: ChatLinkOut | null;
  sources: AnswerSourceOut[];
  items: AnswerItemOut[];
  // "Only if it's not done": the tasks its condition names, each as it stands now; none for an ordinary one.
  condition: CheckInConditionTaskOut[];
  // Upcoming with every task its condition names done: on hold, skipped unless one is unticked before its time.
  held: boolean;
  // Waiting to be read and resting on one task that is still open: Mark done completes it. Null otherwise.
  mark_done: CheckInMarkDoneOut | null;
  // Set with Check in on this, from a task or an email, with no chat: `asked` is then the sheet's
  // words ("Check in on this · In 3 days") and `note` the user's own. 'reminder' for a reminder
  // Alfred set (their words in `asked`, what to remind them of in `what`), which never runs: Ready
  // to read at its time, with no chat. Null for any other one Alfred set.
  set_from: CheckInSheetSource | null;
}

/** The task Mark done completes: a repeating one's occurrence by the day it's due now, as a tick in Calendar does. */
export interface CheckInMarkDoneOut {
  item_id: number;
  title: string;
  occurrence_date: string | null;
}

/** Mark done's Undo: the item its completion left (the task, or a repeating task's done occurrence), reopened. */
export const markDoneUndoInput = z.strictObject({item_id: z.int().positive()});
export type MarkDoneUndoInput = z.infer<typeof markDoneUndoInput>;

/** A task a check-in's condition names: a repeating one by the day it was due when the check-in was set. */
export interface CheckInConditionTaskOut {
  item_id: number;
  title: string;
  day: string | null;
  done: boolean;
}

export interface CheckInsOut {
  ready: CheckInOut[];
  upcoming: CheckInOut[];
  earlier: CheckInOut[];
}

/** A run's turn in its check-in's run chat, and when it ran. */
export interface CheckInRunOut {
  turn_id: number;
  ran_at: string;
}

/** Ask again: when the check-in that ran runs again. A time already past runs it at once. */
export const checkInAgainInput = z.strictObject({due_at: instant});
export type CheckInAgainInput = z.infer<typeof checkInAgainInput>;

/**
 * Check in on this: a check-in set from a task or an email, with no model call, resting on exactly
 * that thing. A task's is "only if it's not done" unless turned off; an email's asks whether its
 * thread has had a reply. `choice` names the time in its words; `due_at` is that moment.
 */
export const checkInSheetInput = z.strictObject({
  from: z.discriminatedUnion('kind', [
    z.strictObject({kind: z.literal('task'), item_id: z.int().positive()}),
    z.strictObject({kind: z.literal('email'), message_id: z.int().positive()}),
  ]),
  choice: z.enum(CHECK_IN_SHEET_CHOICES),
  due_at: instant,
  note: z.string().trim().max(500, 'At most 500 characters').default(''),
  only_if_not_done: z.boolean().default(true),
});
export type CheckInSheetInput = z.input<typeof checkInSheetInput>;

/** An upcoming check-in's what and when, changed in its editor. A time already past runs it at once. */
export const checkInPatchInput = z.strictObject({
  what: z.string().trim().min(1, 'Say what Alfred will check').max(500, 'At most 500 characters').optional(),
  due_at: instant.optional(),
});
export type CheckInPatchInput = z.infer<typeof checkInPatchInput>;

/** In a chat a check-in was set up in: where it ran, after which turn, and the chat it ran in. */
export interface CheckInRanOut {
  check_in_id: number;
  ran_at: string;
  // The turn it ran after (null: before the first).
  after_turn_id: number | null;
  run: ChatLinkOut;
}
