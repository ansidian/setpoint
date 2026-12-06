// What Alfred may do, as Settings › Alfred › Permissions lists it: one row per capability, not per
// tool, in sections. His own rows are here; a registered module (Jobs) brings its own, in a section
// between Calendar and tasks and Alfred's, listed only while the module is on.
//
// A row set to Deny is off: its tools aren't given to the model, its part of the prompt is left
// out, and the prompt names it as turned off so he says so. A check-in's run honours it too. A row
// set to Ask keeps its tools and prompt: a call to one pauses his answer until the user allows or
// denies it (ask.ts). A check-in's run has nobody to ask, so there Ask counts as allowed. Help me
// write and the prefill aren't Alfred's chats and never read these.
//
// An action row (`action`: creating or changing events and tasks, a mail conversation's Done, read
// state, pin, snooze or trash, and later slices' actions) is
// another kind: its tools are always his, and its state says what a call does. Always allow, he does
// it himself; Ask, he pauses first and a denial falls back to a proposal; Deny, the default, he
// proposes it for the user to apply, as before these rows. A state not stored or not known is Deny:
// an action fails closed. A check-in's run never acts, whatever the row.
import {getSettings} from '../settings.ts';
import type {AlfredPermissionRowOut, AlfredPermissionsOut, AlfredPermissionState, MailAction, Settings} from '@setpoint/shared';
import {ALFRED_PERMISSION_STATES} from '@setpoint/shared';
import type {Store} from '../store.ts';
import type {AlfredRegistration} from './registered.ts';

/** The tool that changes a mail conversation; its actions split over five rows. */
export const MAIL_TOOL = 'mark_conversation';

/**
 * Each mail action's row, by the pair it's one of: done and back to the Inbox, read and unread, pin
 * and unpin; snooze and trash are a row each.
 */
const MAIL_ROWS: Record<MailAction, 'done' | 'read' | 'pin' | 'snooze' | 'trash'> = {
  done: 'done', inbox: 'done', read: 'read', unread: 'read', pin: 'pin', unpin: 'pin', snooze: 'snooze', trash: 'trash',
};

/**
 * The name a mail action goes by in the rows, the intent check and the counts: mark_conversation's,
 * with its row's pair ("mark_conversation.done" for done and back to the Inbox).
 */
export const mailTool = (action: MailAction) => `${MAIL_TOOL}.${MAIL_ROWS[action]}`;

export interface AlfredPermission {
  id: string;
  section: string;
  name: string;
  description: string;
  default: AlfredPermissionState;
  // The tools it covers. A mail row covers mark_conversation's actions of its own (mailTool): the
  // one tool has five rows.
  tools: string[];
  // The prompt's words for it when it's off: "searching and reading their mail". An action row is
  // never off: Deny proposes.
  off: string;
  // An action row: Deny proposes rather than turning its tools off.
  action?: boolean;
  // The states its menu offers, when not all three (delete: Ask and Deny).
  states?: AlfredPermissionState[];
}

/** Alfred's own rows. Their order is the page's; Mail and Calendar and tasks come before a module's, Alfred's after. */
export const ALFRED_PERMISSIONS: AlfredPermission[] = [
  {
    id: 'read_mail', section: 'Mail', name: 'Search and read mail', default: 'allow',
    description: 'Search your mail and read emails to answer. Without it he can answer very little',
    tools: ['search_mail', 'get_email'], off: 'searching and reading their mail',
  },
  {
    id: 'read_attachments', section: 'Mail', name: 'Read PDF attachments', default: 'allow',
    description: 'Read a PDF attached to an email, such as a statement or an agreement',
    tools: ['read_attachment'], off: 'reading PDF attachments',
  },
  {
    id: 'mark_done', section: 'Mail', name: 'Mark done', default: 'deny', action: true,
    description: 'Mark a conversation done, or move it back to the Inbox, when you ask. Undo puts it back',
    tools: [mailTool('done')], off: 'marking conversations done himself',
  },
  {
    id: 'mark_read', section: 'Mail', name: 'Mark read or unread', default: 'deny', action: true,
    description: 'Mark a conversation read or unread when you ask. Undo puts it back',
    tools: [mailTool('read')], off: 'marking conversations read or unread himself',
  },
  {
    id: 'pin', section: 'Mail', name: 'Pin', default: 'deny', action: true,
    description: 'Pin a conversation, or unpin it, when you ask. Undo puts it back',
    tools: [mailTool('pin')], off: 'pinning conversations himself',
  },
  {
    id: 'snooze', section: 'Mail', name: 'Snooze', default: 'deny', action: true,
    description: 'Snooze a conversation until the day and time you say. Undo brings it back',
    tools: [mailTool('snooze')], off: 'snoozing conversations himself',
  },
  {
    id: 'trash', section: 'Mail', name: 'Trash', default: 'deny', action: true,
    description: 'Move a conversation to Trash when you ask. Undo brings it back from Trash',
    tools: [mailTool('trash')], off: 'moving conversations to Trash himself',
  },
  {
    id: 'read_calendar', section: 'Calendar and tasks', name: 'Read the calendar and tasks', default: 'allow',
    description: 'Search and list your events and Todoist tasks',
    tools: ['list_items', 'search_calendar'], off: 'reading their calendar and tasks',
  },
  {
    id: 'create_items', section: 'Calendar and tasks', name: 'Create events and tasks', default: 'deny', action: true,
    description: 'Add an event to your calendar or a task to Todoist when you ask',
    tools: ['propose_item'], off: 'creating events and tasks himself',
  },
  {
    id: 'change_items', section: 'Calendar and tasks', name: 'Change events and tasks', default: 'deny', action: true,
    description: 'Move, rename or otherwise change an event or task when you ask. A repeating one always asks first',
    tools: ['propose_change'], off: 'changing events and tasks himself',
  },
  {
    id: 'complete_items', section: 'Calendar and tasks', name: 'Complete tasks', default: 'deny', action: true,
    description: 'Mark a Todoist task done when you ask. Undo reopens it',
    tools: ['complete_task'], off: 'completing tasks himself',
  },
  {
    // A delete can't be brought back once the provider has it, so it never goes above Ask.
    id: 'delete_items', section: 'Calendar and tasks', name: 'Delete events and tasks', default: 'deny', action: true, states: ['ask', 'deny'],
    description: 'Delete an event or task when you ask. Always asks first, since a delete can\'t be undone',
    tools: ['delete_item'], off: 'deleting events and tasks himself',
  },
  {
    id: 'write_drafts', section: 'Alfred', name: 'Write drafts', default: 'allow',
    description: 'Write a reply or a new email that waits in Drafts for you to send',
    tools: ['draft_email', 'revise_draft', 'write_body'], off: 'writing drafts',
  },
  {
    id: 'set_check_ins', section: 'Alfred', name: 'Set check-ins', default: 'allow',
    description: 'Check on something later when you ask, in a chat of its own',
    tools: ['set_check_in'], off: 'setting check-ins',
  },
];

/** Whether a row is on (Always allow or Ask): its stored state, else its default. */
export type Allowed = (id: string) => boolean;

/** What a call to an action row's tool does: propose it, ask first, or do it. */
export type ActionMode = 'propose' | 'ask' | 'act';

/**
 * What a question's prompt and tools follow: each row's test, the rows that are off, those set to
 * Ask, and what each action row's call does (by tool), propose unless its row says otherwise.
 */
export interface Permits {
  allowed: Allowed;
  off: AlfredPermission[];
  asking: AlfredPermission[];
  acting: Map<string, {mode: ActionMode; row: AlfredPermission}>;
}

/** Every reading row allowed and every action proposed: Alfred as before the rows. */
export const ALL_ALLOWED: Permits = {allowed: () => true, off: [], asking: [], acting: new Map()};

/** What a call to `tool` does: an action row's mode, else propose (an action fails closed). */
export const actionMode = (permits: Permits, tool: string): ActionMode => permits.acting.get(tool)?.mode ?? 'propose';

/** The action row a tool belongs to, or null for a tool no action row covers. */
export const actionRow = (permits: Permits, tool: string): AlfredPermission | null => permits.acting.get(tool)?.row ?? null;

const MODES: Record<AlfredPermissionState, ActionMode> = {allow: 'act', ask: 'ask', deny: 'propose'};

/** Every row a question has: his own, then the modules' on for it, in the page's order. */
export function permissionRows(registered: AlfredRegistration[] = []): AlfredPermission[] {
  const own = (sections: string[]) => ALFRED_PERMISSIONS.filter(row => sections.includes(row.section));
  return [...own(['Mail', 'Calendar and tasks']), ...registered.flatMap(one => one.permissions ?? []), ...own(['Alfred'])];
}

/** Each row's state: its stored one, else its default. */
export function stateBy(settings: Settings, registered: AlfredRegistration[] = []): (id: string) => AlfredPermissionState {
  const stored = settings.alfred.permissions;
  const rows = new Map(permissionRows(registered).map(row => [row.id, row]));
  return id => {
    const row = rows.get(id);
    const state = stored[id] ?? row?.default ?? 'allow';
    // A state its row doesn't offer counts as its default; an action row's as the nearest it
    // offers below it (a stored Always allow on delete asks), else Deny.
    if (!row?.states || row.states.includes(state)) return state;
    return row.action ? (state === 'allow' && row.states.includes('ask') ? 'ask' : 'deny') : row.default;
  };
}

/** A question's permits, from the settings and the registrations on for it. */
export function permitsOf(settings: Settings, registered: AlfredRegistration[] = []): Permits {
  const state = stateBy(settings, registered);
  const rows = permissionRows(registered);
  const reading = rows.filter(row => !row.action);
  const acting = new Map(rows.filter(row => row.action).flatMap(row => row.tools.map(tool => [tool, {mode: MODES[state(row.id)], row}] as const)));
  return {
    // An action row is never off: its tools stay, and Deny proposes.
    allowed: id => rows.find(row => row.id === id)?.action === true || state(id) !== 'deny',
    off: reading.filter(row => state(row.id) === 'deny'), asking: reading.filter(row => state(row.id) === 'ask'), acting,
  };
}

export const permitsNow = (store: Store, registered: AlfredRegistration[] = []) => permitsOf(getSettings(store), registered);

/** The tools a denied row covers: none while every row is allowed. */
export const deniedTools = (permits: Permits) => new Set(permits.off.flatMap(row => row.tools));

/**
 * The tools a call to which pauses for the user, each with its row. A draft is asked for as he
 * readies it (draft_email, revise_draft), never as he writes its body.
 */
export const askedTools = (permits: Permits) =>
  new Map(permits.asking.flatMap(row => row.tools.filter(tool => !UNASKED.has(tool)).map(tool => [tool, row] as const)));
const UNASKED = new Set(['write_body']);

/** GET /api/alfred/permissions: the page's sections, a module's only while it's on. */
export function permissionsOut(registered: AlfredRegistration[] = []): AlfredPermissionsOut {
  const sections: AlfredPermissionsOut['sections'] = [];
  for (const row of permissionRows(registered)) {
    const out: AlfredPermissionRowOut = {id: row.id, name: row.name, description: row.description, default: row.default, states: [...(row.states ?? ALFRED_PERMISSION_STATES)]};
    const section = sections.at(-1)?.name === row.section ? sections.at(-1)! : sections[sections.push({name: row.section, rows: []}) - 1]!;
    section.rows.push(out);
  }
  return {sections};
}
