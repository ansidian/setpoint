// The calendar's resources (shared/src/api/items.ts has the routes): items and weather by month,
// one item, the calendars with their toggles, and changes to items. A toggle shows at once. It is
// Setpoint's own setting, not a provider change, so it needs no command. A calendar's colour is
// written to Google, so it is a command.
import type {CalendarOut, CalendarSetInput, CalendarSetOut, CommandOut, ShownEntry, ShownInput, ShownOut, GoogleColour, ItemChanges, ItemCreateInput, ItemKind, PlaceSuggestionOut, ProposalOut, RecurringScope, TodoistColour, TodoistProjectOut} from '@setpoint/shared';
import {addMonths, firstOfMonth} from '../logic/calendar.ts';
import {afterPending, cachedPaths, getJson, refresh, refreshIfShown, sendJson, updateCached} from './client.ts';
import {taskCompletePath} from './queue.ts';

export const itemsPath = (from: string, to: string) => `/items?from=${from}&to=${to}`;
export const itemPath = (id: number) => `/items/${id}`;
export const CALENDARS_PATH = '/calendars';
export const weatherPath = (from: string, to: string) => `/weather?from=${from}&to=${to}`;

/** A month's items ("2026-10" → Oct 1 to Nov 1), so months scrolled past stay cached. */
export const monthItemsPath = (month: string) => itemsPath(firstOfMonth(month), firstOfMonth(addMonths(month, 1)));
export const monthWeatherPath = (month: string) => weatherPath(firstOfMonth(month), firstOfMonth(addMonths(month, 1)));

// Each calendar's and project's latest toggle on its way. A toggle sent while the one before is
// still on its way (off, then straight back on, or Show all, then its Undo) could reach the server
// first and be undone by it. So it's sent once that one is answered. Only the latest's answer
// shows, so an earlier one's doesn't put back what it changed.
const toggles = new Map<string, Promise<unknown>>();

/** Sends a toggle after the one before it on `key`, and shows its answer unless a later one is on its way. */
async function toggle<T>(key: string, path: string, send: () => Promise<T>, answer: (value: T) => void): Promise<void> {
  const sending = (toggles.get(key) ?? Promise.resolve()).catch(() => undefined).then(send);
  toggles.set(key, sending);
  try {
    const value = await sending;
    if (toggles.get(key) !== sending) return;
    toggles.delete(key);
    answer(value);
  } catch (error) {
    if (toggles.get(key) === sending) toggles.delete(key);
    refreshIfShown(path);
    throw error;
  }
}

/**
 * Sends one change to many calendars and projects at once (a calendar set's pick, or its Undo),
 * after each one's toggle before it, and shows its answer for those no later toggle has taken.
 */
async function toggleAll<T>(keys: string[], paths: string[], send: () => Promise<T>, answer: (value: T, mine: (key: string) => boolean) => void): Promise<void> {
  const sending = Promise.all(keys.map(key => (toggles.get(key) ?? Promise.resolve()).catch(() => undefined))).then(send);
  keys.forEach(key => toggles.set(key, sending));
  const mine = (key: string) => toggles.get(key) === sending;
  try {
    const value = await sending;
    answer(value, mine);
    keys.filter(mine).forEach(key => toggles.delete(key));
  } catch (error) {
    keys.filter(mine).forEach(key => toggles.delete(key));
    paths.forEach(refreshIfShown);
    throw error;
  }
}

/**
 * Sets every checkbox of the Calendars menu at once, as `shown` says, shown at once here: a
 * calendar set picked (`setId`), or its pick undone (`hidden`). While Todoist's projects stand in
 * for it, Todoist's own calendar shows, as the server keeps it.
 */
export async function setShownAll(shown: readonly ShownEntry[], how: {setId: number} | {hidden: ShownInput}): Promise<void> {
  const calendars = new Map(shown.flatMap(entry => (entry.kind === 'calendar' ? [[entry.id, entry.visible] as const] : [])));
  const projects = new Map(shown.flatMap(entry => (entry.kind === 'project' ? [[entry.id, entry.visible] as const] : [])));
  updateCached<CalendarOut[]>(CALENDARS_PATH, list => list.map(one => (calendars.has(one.id) ? {...one, visible: calendars.get(one.id)!}
    : one.provider === 'todoist' && one.listed && projects.size ? {...one, visible: true} : one)));
  updateCached<TodoistProjectOut[]>(TODOIST_PROJECTS_PATH, list => list.map(one => (projects.has(one.id) ? {...one, visible: projects.get(one.id)!} : one)));
  const keys = [...[...calendars.keys()].map(id => `calendar:${id}`), ...[...projects.keys()].map(id => `project:${id}`)];
  await toggleAll(keys, [CALENDARS_PATH, TODOIST_PROJECTS_PATH],
    () => ('setId' in how ? sendJson<ShownOut>('POST', `${CALENDAR_SETS_PATH}/${how.setId}/apply`) : sendJson<ShownOut>('PUT', '/calendars/shown', how.hidden)),
    (answer, mine) => {
      const answered = new Map(answer.calendars.map(one => [one.id, one]));
      updateCached<CalendarOut[]>(CALENDARS_PATH, list => list.map(one => (answered.has(one.id) && (!calendars.has(one.id) || mine(`calendar:${one.id}`)) ? answered.get(one.id)! : one)));
      const answeredProjects = new Map(answer.projects.map(one => [one.id, one]));
      updateCached<TodoistProjectOut[]>(TODOIST_PROJECTS_PATH, list => list.map(one => (answeredProjects.has(one.id) && mine(`project:${one.id}`) ? answeredProjects.get(one.id)! : one)));
    });
}

// ---- Calendar sets (shared/src/api/calendarSets.ts) ----

export const CALENDAR_SETS_PATH = '/calendar-sets';

/** Makes a calendar set, or puts a deleted one back in its place (its Undo sends `position`). */
export async function createCalendarSet(input: CalendarSetInput): Promise<CalendarSetOut> {
  const made = await sendJson<CalendarSetOut>('POST', CALENDAR_SETS_PATH, input);
  updateCached<CalendarSetOut[]>(CALENDAR_SETS_PATH, list => [...list.filter(one => one.id !== made.id), made].sort((a, b) => a.position - b.position || a.id - b.id));
  return made;
}

export async function updateCalendarSet(id: number, input: CalendarSetInput): Promise<CalendarSetOut> {
  const saved = await sendJson<CalendarSetOut>('PATCH', `${CALENDAR_SETS_PATH}/${id}`, input);
  updateCached<CalendarSetOut[]>(CALENDAR_SETS_PATH, list => list.map(one => (one.id === id ? saved : one)));
  return saved;
}

/** Deletes a calendar set, gone from the menu at once. */
export async function deleteCalendarSet(id: number): Promise<void> {
  updateCached<CalendarSetOut[]>(CALENDAR_SETS_PATH, list => list.filter(one => one.id !== id));
  try {
    await sendJson('DELETE', `${CALENDAR_SETS_PATH}/${id}`);
  } catch (error) {
    refreshIfShown(CALENDAR_SETS_PATH);
    throw error;
  }
}

/** Shows a calendar or hides it on the grid and in the agenda (the sidebar's checkbox). */
export function setCalendarVisible(id: number, visible: boolean): Promise<void> {
  return setCalendarShown(id, {visible});
}

/** Lists a calendar in Calendar or leaves it out entirely (Settings › Calendar's switch). */
export function setCalendarListed(id: number, listed: boolean): Promise<void> {
  return setCalendarShown(id, {listed});
}

async function setCalendarShown(id: number, shown: {visible: boolean} | {listed: boolean}): Promise<void> {
  updateCached<CalendarOut[]>(CALENDARS_PATH, list => list.map(calendar => (calendar.id === id ? {...calendar, ...shown} : calendar)));
  await toggle(`calendar:${id}`, CALENDARS_PATH, () => sendJson<CalendarOut>('PATCH', `/calendars/${id}`, shown),
    calendar => updateCached<CalendarOut[]>(CALENDARS_PATH, list => list.map(one => (one.id === id ? calendar : one))));
}

/**
 * A Google calendar's colour, a change to Google through the command layer. It shows at once. The
 * calendar answers with the command pending, and live events bring Google's answer.
 */
export async function setCalendarColour(id: number, colour: GoogleColour): Promise<void> {
  updateCached<CalendarOut[]>(CALENDARS_PATH, list => list.map(one => (one.id === id ? {...one, colour} : one)));
  try {
    const calendar = await sendJson<CalendarOut>('PATCH', `/calendars/${id}`, {colour});
    updateCached<CalendarOut[]>(CALENDARS_PATH, list => list.map(one => (one.id === id ? calendar : one)));
  } catch (error) {
    refreshIfShown(CALENDARS_PATH);
    throw error;
  }
}

/** A failed colour's Try again, or its Change back (Move back: the colour it had). */
export async function settleCalendarColour(commandId: number, how: 'retry' | 'move-back'): Promise<void> {
  await sendJson<CommandOut>('POST', `/commands/${commandId}/${how}`);
  refreshIfShown(CALENDARS_PATH);
}

// ---------- Changes, through the command layer ----------
// Each change answers with its command at once (pending). The grid then refetches its months, so
// the item shows where the change put it: at .5 until the provider confirms, or failed in place.
// Live events bring the confirmation or the failure.

export const SETTINGS_PATH = '/settings';
export const TODOIST_PROJECTS_PATH = '/todoist/projects';
export const TODOIST_LABELS_PATH = '/todoist/labels';

/** A Todoist project's colour, written to Todoist as a calendar's is to Google. The Inbox's is Setpoint's own. */
export async function setProjectColour(id: string, colour: TodoistColour): Promise<void> {
  updateCached<TodoistProjectOut[]>(TODOIST_PROJECTS_PATH, list => list.map(one => (one.id === id ? {...one, colour} : one)));
  try {
    const project = await sendJson<TodoistProjectOut>('PATCH', `/todoist/projects/${encodeURIComponent(id)}`, {colour});
    updateCached<TodoistProjectOut[]>(TODOIST_PROJECTS_PATH, list => list.map(one => (one.id === id ? project : one)));
  } catch (error) {
    refreshIfShown(TODOIST_PROJECTS_PATH);
    throw error;
  }
}

/** Shows a Todoist project's tasks in Calendar or hides them (the Calendars menu's checkbox): Setpoint's own. */
export async function setProjectVisible(id: string, visible: boolean): Promise<void> {
  updateCached<TodoistProjectOut[]>(TODOIST_PROJECTS_PATH, list => list.map(one => (one.id === id ? {...one, visible} : one)));
  await toggle(`project:${id}`, TODOIST_PROJECTS_PATH, () => sendJson<TodoistProjectOut>('PATCH', `/todoist/projects/${encodeURIComponent(id)}`, {visible}),
    project => updateCached<TodoistProjectOut[]>(TODOIST_PROJECTS_PATH, list => list.map(one => (one.id === id ? project : one))));
}

/** A failed project colour's Try again, or its Change back. */
export async function settleProjectColour(commandId: number, how: 'retry' | 'move-back'): Promise<void> {
  await sendJson<CommandOut>('POST', `/commands/${commandId}/${how}`);
  refreshIfShown(TODOIST_PROJECTS_PATH);
}

/** Every month of items loaded, again. */
export const refreshItems = () => Promise.all(cachedPaths('/items').map(path => refresh(path)));

async function change<T>(send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } finally {
    await refreshItems();
  }
}

const SETTLE_POLL_MS = 400;
const SETTLE_WAIT_MS = 60_000;

/**
 * A command until its provider settles it, as it last stood (still pending if the provider takes
 * over a minute). It is for a change with nothing on the grid to fail in place (an email's Add as
 * task, a task created with no date).
 */
export async function untilSettled(command: CommandOut): Promise<CommandOut> {
  const ends = Date.now() + SETTLE_WAIT_MS;
  // shortcut: polls the command, as live events only name item ranges; follow `items` events if they come to name commands' paths.
  while (command.state === 'pending' && Date.now() < ends) {
    await new Promise(resolve => setTimeout(resolve, SETTLE_POLL_MS));
    command = await getJson<CommandOut>(`/commands/${command.id}`);
  }
  return command;
}

/** Creates items one after another (Paste, Clone), each its own command. */
export const createItems = (inputs: ItemCreateInput[]) => change(async () => {
  const commands: CommandOut[] = [];
  for (const input of inputs) commands.push(await sendJson<CommandOut>('POST', '/items', input));
  return commands;
});

// Subtasks added in a row go one after another, so they land in the order typed.
let subtasksAdded: Promise<unknown> = Promise.resolve();

/** A new subtask (`parent_id`) at the end of its task's checklist: added there, or cloned. */
export function createSubtask(input: Partial<ItemCreateInput> & Pick<ItemCreateInput, 'kind' | 'calendar_id' | 'title'> & {parent_id: number}): Promise<CommandOut> {
  // The server takes the next once Todoist has the one before (`command_pending` meanwhile).
  const sent = subtasksAdded.catch(() => undefined).then(() => change(() => afterPending(() => sendJson<CommandOut>('POST', '/items', input))));
  subtasksAdded = sent;
  return sent;
}

/**
 * An email's proposal created from its card. It waits there, at .5, until the provider settles it.
 * A failure stays in the card with the provider's words.
 */
export const createSettled = (input: ItemCreateInput) => change(async () => untilSettled(await sendJson<CommandOut>('POST', '/items', input)));

/** A move, resize or edit. Undo right after waits for the change before it to reach the provider. */
export const updateItem = (id: number, input: {changes: ItemChanges; scope?: RecurringScope; occurrence_start?: string | null}) =>
  change(() => afterPending(() => sendJson<CommandOut>('PATCH', `/items/${id}`, input)));

/** An edit, waited on until its provider settles it: Alfred's change saved from his card, which has nothing on the grid to fail in place. */
export const updateSettled = (id: number, input: {changes: ItemChanges; scope?: RecurringScope; occurrence_start?: string | null}) =>
  change(() => afterPending(async () => untilSettled(await sendJson<CommandOut>('PATCH', `/items/${id}`, input))));

/** A delete. The server cancels a change still waiting on the item and deletes instead; one already on its way to the provider is waited for. */
export const deleteItem = (id: number, input: {scope?: RecurringScope; occurrence_start?: string | null} = {}, {keepalive = false} = {}) =>
  change(() => afterPending(() => sendJson<CommandOut>('POST', `/items/${id}/delete`, input, {keepalive})));

/** Complete or Reopen. Undo right after waits for the Complete before it to reach Todoist. */
export const completeItem = (id: number, done: boolean, occurrenceDate: string | null = null, sent?: (command: CommandOut) => void) =>
  change(() => afterPending(() => sendJson<CommandOut>('POST', taskCompletePath(id, done), {done, occurrence_date: occurrenceDate})).then(command => {
    // Told of the answer before the lists are read again, so a caller knows the change's item before it's drawn.
    sent?.(command);
    return command;
  }));

/** Alfred's proposed complete or delete, pressed on his card: waited on until its provider settles it, as his card has nothing on the grid to fail in place. */
export const closeSettled = (id: number, close: {kind: 'complete' | 'delete'; scope: RecurringScope; occurrence_start: string | null; due_date: string | null; recurring: boolean}) =>
  change(() => afterPending(async () => untilSettled(await (close.kind === 'complete'
    ? sendJson<CommandOut>('POST', taskCompletePath(id, true), {done: true, occurrence_date: close.recurring ? close.due_date : null})
    : sendJson<CommandOut>('POST', `/items/${id}/delete`, {scope: close.scope, occurrence_start: close.occurrence_start})))));

/** A task's subtasks in a new order, every one named. */
export const reorderSubtasks = (id: number, subtaskIds: number[]) =>
  change(() => afterPending(() => sendJson<CommandOut>('PUT', `/items/${id}/subtasks/order`, {subtask_ids: subtaskIds})));

/** The failed card's Try again and Move back. */
export const retryChange = (commandId: number) => change(() => sendJson<CommandOut>('POST', `/commands/${commandId}/retry`));
export const moveBack = (commandId: number) => change(() => sendJson<CommandOut>('POST', `/commands/${commandId}/move-back`));

/** Places suggestions for the editor's place, with one session token per editing session. */
export const placeSuggestions = (query: string, sessionToken: string) =>
  getJson<PlaceSuggestionOut[]>(`/places?query=${encodeURIComponent(query)}&session_token=${encodeURIComponent(sessionToken)}`);

/** An email's proposal, for the editor opened from the proposal card's More options. */
export const proposalFrom = (messageId: number, kind: ItemKind) => sendJson<ProposalOut>('POST', '/proposals/from-message', {message_id: messageId, kind});
