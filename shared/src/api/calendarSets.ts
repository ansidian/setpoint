// Calendar sets: named, saved choices of which calendars and Todoist projects Calendar shows, picked
// in one click from the Calendars menu's left column, with the calendar and project new items take
// while the set is lit, and the Home Assistant zone it turns on at.
//
//   GET    /api/calendar-sets                                  CalendarSetOut[], in the order made
//   POST   /api/calendar-sets            CalendarSetInput      CalendarSetOut (a deleted set's Undo sends its position back)
//   PATCH  /api/calendar-sets/:id        CalendarSetInput      CalendarSetOut (the whole set, as the modal saves it)
//   DELETE /api/calendar-sets/:id                              204
//   POST   /api/calendar-sets/:id/apply                        ShownOut: every checkbox set at once to match it
//   PUT    /api/calendars/shown          ShownInput            ShownOut: the checkboxes put back at once (a pick's Undo)
//
// A set stores what it hides, so a calendar or project added later shows in every set, as it shows
// today. A set is lit while what shows matches it exactly (`litSet`), and nothing changes a set but
// its modal: picking it, or ticking a checkbox afterwards, never does.
import {z} from 'zod';
import type {CalendarProvider} from '../enums.ts';
import type {CalendarOut, TodoistProjectOut} from './items.ts';
import {sameZone, ZONE_NAME_MAX} from './presence.ts';

export const CALENDAR_SET_NAME_MAX = 80;

export interface CalendarSetOut {
  id: number;
  name: string;
  // The calendars and Todoist projects (Todoist's ids) it hides.
  hidden_calendars: number[];
  hidden_projects: string[];
  // Where new items go while it's lit: a Google calendar's id, and a Todoist project's name, as
  // Settings' default project is. Null is "As in Settings".
  calendar_id: number | null;
  project: string | null;
  // The Home Assistant zone it turns on at, as the zone list spelled it when picked. Null is Never.
  zone: string | null;
  position: number;
}

export const calendarSetInput = z.strictObject({
  name: z.string().trim().min(1, 'Please enter a name for the Calendar Set.').max(CALENDAR_SET_NAME_MAX),
  hidden_calendars: z.array(z.int().positive()).max(500),
  hidden_projects: z.array(z.string().min(1).max(100)).max(1000),
  calendar_id: z.int().positive().nullable(),
  project: z.string().min(1).max(200).nullable(),
  zone: z.string().trim().min(1).max(ZONE_NAME_MAX).nullable(),
  // Only a deleted set's Undo sends one, to put it back in its place.
  position: z.int().min(0).optional(),
});
export type CalendarSetInput = z.infer<typeof calendarSetInput>;

/** What to hide, all at once: a set's pick undone. */
export const shownInput = z.strictObject({
  hidden_calendars: z.array(z.int().positive()).max(500),
  hidden_projects: z.array(z.string().min(1).max(100)).max(1000),
});
export type ShownInput = z.infer<typeof shownInput>;

/** Every calendar and Todoist project after a pick or its Undo, as GET /calendars and /todoist/projects list them. */
export interface ShownOut {
  calendars: CalendarOut[];
  projects: TodoistProjectOut[];
}

// --- The menu's checkboxes, as sets read and write them ---------------------------------------

export interface ShownCalendarIn {
  id: number;
  provider: CalendarProvider;
  listed: boolean;
  visible: boolean;
}
export interface ShownProjectIn {
  id: string;
  visible: boolean;
}

/** One of the menu's checkboxes: a listed calendar, or one of Todoist's projects in Todoist's place. */
export type ShownEntry = {kind: 'calendar'; id: number; visible: boolean} | {kind: 'project'; id: string; visible: boolean};

/**
 * The menu's checkboxes: every listed calendar, with Todoist's projects standing in for Todoist's
 * calendar once it has any. A calendar not listed (switched off in Settings › Calendar) isn't one,
 * nor are Todoist's projects while Todoist isn't listed.
 */
export function shownEntries(calendars: readonly ShownCalendarIn[], projects: readonly ShownProjectIn[] | undefined): ShownEntry[] {
  return calendars.filter(calendar => calendar.listed).flatMap((calendar): ShownEntry[] => (calendar.provider === 'todoist' && projects?.length
    ? projects.map(project => ({kind: 'project', id: project.id, visible: project.visible}))
    : [{kind: 'calendar', id: calendar.id, visible: calendar.visible}]));
}

type Hides = Pick<CalendarSetOut, 'hidden_calendars' | 'hidden_projects'>;

/** Whether a set hides a checkbox's calendar or project. */
export const setHides = (set: Hides, entry: Pick<ShownEntry, 'kind' | 'id'>) =>
  (entry.kind === 'calendar' ? set.hidden_calendars.includes(entry.id as number) : set.hidden_projects.includes(entry.id as string));

/** Whether what shows is exactly what a set shows: every checkbox ticked unless the set hides it. */
export function matchesSet(set: Hides, entries: readonly ShownEntry[]): boolean {
  return entries.every(entry => entry.visible === !setHides(set, entry));
}

/**
 * The set lit in the menu: the first, in the order made, that what shows matches exactly. None while
 * what shows matches no set. Ids a set names that no checkbox has any more (a calendar gone, or not
 * listed) don't count.
 */
export function litSet<S extends Hides>(sets: readonly S[] | undefined, calendars: readonly ShownCalendarIn[] | undefined, projects: readonly ShownProjectIn[] | undefined): S | null {
  if (!sets?.length || !calendars) return null;
  const entries = shownEntries(calendars, projects);
  return sets.find(set => matchesSet(set, entries)) ?? null;
}

/** What picking a set ticks: each checkbox, ticked unless the set hides it. */
export const shownBySet = (set: Hides, entries: readonly ShownEntry[]): ShownEntry[] =>
  entries.map(entry => ({...entry, visible: !setHides(set, entry)}));

/** What's hidden now, as a set would store it: a set's pick's Undo, and the modal's Show to start from. */
export function hiddenNow(entries: readonly ShownEntry[]): ShownInput {
  return {
    hidden_calendars: entries.flatMap(entry => (entry.kind === 'calendar' && !entry.visible ? [entry.id] : [])),
    hidden_projects: entries.flatMap(entry => (entry.kind === 'project' && !entry.visible ? [entry.id] : [])),
  };
}

// --- The modal's rules, the server's too ------------------------------------------------------

export type CalendarSetField = 'name' | 'show' | 'calendar' | 'project' | 'zone';

/**
 * What's wrong with a set as the modal would save it, by field, or null. `others` are the other
 * sets; `entries` the menu's checkboxes; `calendars` the Google calendars new events can go to
 * (writable), and `projects` Todoist's, by name.
 */
export function calendarSetProblem(
  input: Pick<CalendarSetInput, 'name' | 'hidden_calendars' | 'hidden_projects' | 'calendar_id' | 'project' | 'zone'>,
  context: {others: readonly Pick<CalendarSetOut, 'name' | 'zone'>[]; entries: readonly ShownEntry[]; projects: readonly {id: string; name: string}[]},
): {field: CalendarSetField; message: string} | null {
  const name = input.name.trim();
  if (!name) return {field: 'name', message: 'Please enter a name for the Calendar Set.'};
  if (context.others.some(other => other.name.toLowerCase() === name.toLowerCase())) return {field: 'name', message: `${name} is already a calendar set`};
  const shows = (entry: ShownEntry) => !setHides(input, entry);
  if (!context.entries.some(shows)) return {field: 'show', message: 'Show at least one'};
  if (input.calendar_id !== null && !context.entries.some(entry => entry.kind === 'calendar' && entry.id === input.calendar_id && shows(entry))) {
    return {field: 'calendar', message: 'New events go to a calendar it shows'};
  }
  if (input.project !== null) {
    const named = context.projects.filter(project => project.name === input.project);
    if (!named.some(project => context.entries.some(entry => entry.kind === 'project' && entry.id === project.id && shows(entry)))) {
      return {field: 'project', message: 'New tasks go to a project it shows'};
    }
  }
  const taken = input.zone === null ? undefined : context.others.find(other => sameZone(other.zone, input.zone));
  if (taken) return {field: 'zone', message: `${taken.name} already turns on at ${input.zone}`};
  return null;
}

// --- New items' defaults ----------------------------------------------------------------------

/**
 * The calendar a new event takes: the lit set's, while it's one the event can go to, else the
 * page's own fallback (the first shown Google calendar the user can write to).
 */
export function setCalendar(lit: Pick<CalendarSetOut, 'calendar_id'> | null, writable: readonly {id: number}[], fallback: number | null): number | null {
  const chosen = lit?.calendar_id ?? null;
  return chosen !== null && writable.some(calendar => calendar.id === chosen) ? chosen : fallback;
}

/**
 * The project a new task with none takes: the lit set's, then Settings' default project, then
 * Todoist's Inbox, each only while Todoist has a project of that name.
 */
export function setProject(lit: Pick<CalendarSetOut, 'project'> | null, projects: readonly {name: string; inbox: boolean}[], settingsProject: string | null): string | null {
  const named = (name: string | null | undefined) => (name ? projects.find(project => project.name === name)?.name : undefined);
  return named(lit?.project) ?? named(settingsProject) ?? projects.find(project => project.inbox)?.name ?? null;
}
