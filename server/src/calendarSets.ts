// Calendar sets (`@setpoint/shared`'s calendarSets.ts): kept, checked with the modal's own rules,
// and picked. Picking one sets every checkbox at once (`applyShown`), so the phone and desktop never
// see half a set, and the set lit is worked out by the shared `litSet`, as the web does.
import type {CalendarSetInput, CalendarSetOut, ShownInput, ShownOut} from '@setpoint/shared';
import {calendarSetProblem, litSet, shownBySet, shownEntries} from '@setpoint/shared';
import {asc, eq, ne} from 'drizzle-orm';
import * as t from './db/schema.ts';
import {invalid, notFound} from './errors.ts';
import {calendarList, todoistProjects} from './queries/items.ts';
import {noteLive, transaction} from './store.ts';
import type {Store} from './store.ts';

type SetRow = typeof t.calendarSets.$inferSelect;

const present = (row: SetRow): CalendarSetOut => ({
  id: row.id, name: row.name, hidden_calendars: row.hiddenCalendars, hidden_projects: row.hiddenProjects,
  calendar_id: row.calendarId, project: row.project, zone: row.zone, position: row.position,
});

export function calendarSets(store: Store): CalendarSetOut[] {
  return store.db.select().from(t.calendarSets).orderBy(asc(t.calendarSets.position), asc(t.calendarSets.id)).all().map(present);
}

const rawCalendars = (store: Store) => store.db.select({id: t.calendars.id, provider: t.calendars.provider, listed: t.calendars.listed, visible: t.calendars.visible}).from(t.calendars).orderBy(asc(t.calendars.position)).all();
const rawProjects = (store: Store) => store.db.select({id: t.todoistProjects.providerId, name: t.todoistProjects.name, inbox: t.todoistProjects.inbox, visible: t.todoistProjects.visible})
  .from(t.todoistProjects).orderBy(asc(t.todoistProjects.position)).all();

/** The set lit now, for new items' defaults: the first that what shows matches exactly, or null. */
export function litSetNow(store: Store): CalendarSetOut | null {
  return litSet(calendarSets(store), rawCalendars(store), rawProjects(store));
}

/** Refuses a set the modal wouldn't save, with the field it's about. */
function check(store: Store, input: CalendarSetInput, id: number | null) {
  const others = store.db.select().from(t.calendarSets).where(id === null ? undefined : ne(t.calendarSets.id, id)).all();
  const projects = rawProjects(store);
  const problem = calendarSetProblem(input, {others, entries: shownEntries(rawCalendars(store), projects), projects});
  if (problem) throw invalid(problem.message, {field: problem.field});
  if (input.calendar_id !== null) {
    const calendar = calendarList(store).find(one => one.id === input.calendar_id);
    if (calendar?.provider !== 'google' || !calendar.writable) throw invalid('New events go to a Google calendar you can write to', {field: 'calendar'});
  }
}

const values = (input: CalendarSetInput) => ({
  name: input.name.trim(), hiddenCalendars: input.hidden_calendars, hiddenProjects: input.hidden_projects,
  calendarId: input.calendar_id, project: input.project, zone: input.zone,
});

// Sets ride on the items event: what's lit, and new items' defaults, follow them.
const noteSets = (store: Store) => noteLive(store, {type: 'items', items: [], calendars: [], commands: [], sets: true});

export function createCalendarSet(store: Store, input: CalendarSetInput): CalendarSetOut {
  const row = transaction(store, () => {
    check(store, input, null);
    const last = store.db.select({position: t.calendarSets.position}).from(t.calendarSets).orderBy(asc(t.calendarSets.position)).all().at(-1);
    const position = input.position ?? (last ? last.position + 1 : 0);
    return store.db.insert(t.calendarSets).values({...values(input), position}).returning().get();
  });
  noteSets(store);
  return present(row);
}

export function updateCalendarSet(store: Store, id: number, input: CalendarSetInput): CalendarSetOut {
  const row = transaction(store, () => {
    if (!store.db.select().from(t.calendarSets).where(eq(t.calendarSets.id, id)).get()) throw notFound('No such calendar set.');
    check(store, input, id);
    return store.db.update(t.calendarSets).set({...values(input), ...(input.position === undefined ? {} : {position: input.position})}).where(eq(t.calendarSets.id, id)).returning().get()!;
  });
  noteSets(store);
  return present(row);
}

export function deleteCalendarSet(store: Store, id: number): void {
  const gone = store.db.delete(t.calendarSets).where(eq(t.calendarSets.id, id)).returning().get();
  if (!gone) throw notFound('No such calendar set.');
  noteSets(store);
}

/**
 * Sets every checkbox at once: each listed calendar, and each of Todoist's projects, shown unless
 * `hidden` names it. A calendar not listed is left as it is. While Todoist's projects stand in for
 * it, Todoist's own calendar stays shown, as the projects say what shows.
 */
export function applyShown(store: Store, hidden: ShownInput): ShownOut {
  const changed = transaction(store, () => {
    const calendars = rawCalendars(store);
    const projects = rawProjects(store);
    const entries = shownBySet(hidden, shownEntries(calendars, projects));
    const touched: number[] = [];
    for (const entry of entries) {
      if (entry.kind === 'calendar') {
        if (calendars.find(one => one.id === entry.id)!.visible === entry.visible) continue;
        store.db.update(t.calendars).set({visible: entry.visible}).where(eq(t.calendars.id, entry.id)).run();
        touched.push(entry.id);
      } else if (projects.find(one => one.id === entry.id)!.visible !== entry.visible) {
        store.db.update(t.todoistProjects).set({visible: entry.visible}).where(eq(t.todoistProjects.providerId, entry.id)).run();
        const todoist = calendars.find(one => one.provider === 'todoist');
        if (todoist && !touched.includes(todoist.id)) touched.push(todoist.id);
      }
    }
    const todoist = calendars.find(one => one.provider === 'todoist' && one.listed);
    if (todoist && projects.length && !todoist.visible) {
      store.db.update(t.calendars).set({visible: true}).where(eq(t.calendars.id, todoist.id)).run();
      if (!touched.includes(todoist.id)) touched.push(todoist.id);
    }
    return touched;
  });
  if (changed.length) noteLive(store, {type: 'items', items: [], calendars: changed, commands: []});
  return {calendars: calendarList(store), projects: todoistProjects(store)};
}

/** Picks a set: every checkbox set to match it at once. */
export function applyCalendarSet(store: Store, id: number): ShownOut {
  const row = store.db.select().from(t.calendarSets).where(eq(t.calendarSets.id, id)).get();
  if (!row) throw notFound('No such calendar set.');
  return applyShown(store, {hidden_calendars: row.hiddenCalendars, hidden_projects: row.hiddenProjects});
}
