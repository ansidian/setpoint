// What Alfred may do, as Settings › Alfred › Permissions lists it: one row per capability, not per
// tool, in sections. His own rows are here; a registered module (Jobs) brings its own, in a section
// between Calendar and tasks and Alfred's, listed only while the module is on.
//
// A row set to Deny is off: its tools aren't given to the model, its part of the prompt is left
// out, and the prompt names it as turned off so he says so. A check-in's run honours it too. A row
// set to Ask keeps its tools and prompt: a call to one pauses his answer until the user allows or
// denies it (ask.ts). A check-in's run has nobody to ask, so there Ask counts as allowed. Help me
// write and the prefill aren't Alfred's chats and never read these.
import {getSettings} from '../settings.ts';
import type {AlfredPermissionRowOut, AlfredPermissionsOut, AlfredPermissionState, Settings} from '@setpoint/shared';
import {ALFRED_PERMISSION_STATES} from '@setpoint/shared';
import type {Store} from '../store.ts';
import type {AlfredRegistration} from './registered.ts';

export interface AlfredPermission {
  id: string;
  section: string;
  name: string;
  description: string;
  default: AlfredPermissionState;
  // The tools it covers.
  tools: string[];
  // The prompt's words for it when it's off: "searching and reading their mail".
  off: string;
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
    id: 'read_calendar', section: 'Calendar and tasks', name: 'Read the calendar and tasks', default: 'allow',
    description: 'Search and list your events and Todoist tasks',
    tools: ['list_items', 'search_calendar'], off: 'reading their calendar and tasks',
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

/** What a question's prompt and tools follow: each row's test, the rows that are off, and those set to Ask. */
export interface Permits {
  allowed: Allowed;
  off: AlfredPermission[];
  asking: AlfredPermission[];
}

/** Every row allowed: today's Alfred. */
export const ALL_ALLOWED: Permits = {allowed: () => true, off: [], asking: []};

/** Every row a question has: his own, then the modules' on for it, in the page's order. */
export function permissionRows(registered: AlfredRegistration[] = []): AlfredPermission[] {
  const own = (sections: string[]) => ALFRED_PERMISSIONS.filter(row => sections.includes(row.section));
  return [...own(['Mail', 'Calendar and tasks']), ...registered.flatMap(one => one.permissions ?? []), ...own(['Alfred'])];
}

/** Each row's state: its stored one, else its default. */
export function stateBy(settings: Settings, registered: AlfredRegistration[] = []): (id: string) => AlfredPermissionState {
  const stored = settings.alfred.permissions;
  const defaults = new Map(permissionRows(registered).map(row => [row.id, row.default]));
  return id => stored[id] ?? defaults.get(id) ?? 'allow';
}

/** The settings' states as a test of each row: on unless denied. */
export function allowedBy(settings: Settings, registered: AlfredRegistration[] = []): Allowed {
  const state = stateBy(settings, registered);
  return id => state(id) !== 'deny';
}

/** A question's permits, from the settings and the registrations on for it. */
export function permitsOf(settings: Settings, registered: AlfredRegistration[] = []): Permits {
  const state = stateBy(settings, registered);
  const rows = permissionRows(registered);
  return {allowed: id => state(id) !== 'deny', off: rows.filter(row => state(row.id) === 'deny'), asking: rows.filter(row => state(row.id) === 'ask')};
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
    const out: AlfredPermissionRowOut = {id: row.id, name: row.name, description: row.description, default: row.default, states: [...ALFRED_PERMISSION_STATES]};
    const section = sections.at(-1)?.name === row.section ? sections.at(-1)! : sections[sections.push({name: row.section, rows: []}) - 1]!;
    section.rows.push(out);
  }
  return {sections};
}
