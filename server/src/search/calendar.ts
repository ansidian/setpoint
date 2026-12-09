// Calendar search: POST /api/calendar/search reads the items and calendars, and
// src/domain/calendarSearch.ts finds and orders the hits. Not logged, because the search log is
// mail's (no search log for the calendar). Alfred's search takes Todoist tasks with no date too
// (`undated`, not subtasks, which live in their task's checklist): they come back in `undated`,
// apart from the results, which all have a day.
//
// The results are what the Calendars menu shows, as the grid draws it: a calendar unticked, or a
// task whose project is unticked (no project counts as the Inbox's; a project the list doesn't
// know shows), is left out and counted in `hidden`, and `hidden: true` lists only those. Which
// words match (every word, else any) is judged over shown and hidden together. Alfred's search
// (`undated`) searches every listed calendar and project. Calendars switched off in Settings ›
// Calendar are never searched or counted.
import type {CalendarHiddenIn, CalendarMatchReasonOut, CalendarSearchChip, CalendarSearchOut, calendarSearchInput, ItemOut} from '@setpoint/shared';
import type {z} from 'zod';
import * as t from '../db/schema.ts';
import {parseCalendarQuery, searchItems} from '../domain/calendarSearch.ts';
import {sameChip} from '../domain/searchChips.ts';
import {itemPresenter} from '../queries/items.ts';
import {isoNow} from '../store.ts';
import type {Store} from '../store.ts';

/** A task with no date that matched, as Alfred's search gives it. */
export interface UndatedHitOut {
  item: ItemOut;
  reasons: CalendarMatchReasonOut[];
}

export function searchCalendar(store: Store, input: z.output<typeof calendarSearchInput>): CalendarSearchOut;
export function searchCalendar(store: Store, input: z.output<typeof calendarSearchInput>, options: {undated: true}): CalendarSearchOut & {undated: UndatedHitOut[]};
export function searchCalendar(store: Store, input: z.output<typeof calendarSearchInput>, {undated = false}: {undated?: boolean} = {}): CalendarSearchOut & {undated?: UndatedHitOut[]} {
  const clock = {now: isoNow(store), timeZone: store.timeZone};
  // Calendars switched off in Settings › Calendar aren't searched or offered as a chip.
  const calendars = store.db.select().from(t.calendars).all().filter(calendar => calendar.listed);
  const parsed = parseCalendarQuery(input.text, calendars.map(calendar => calendar.name), clock);
  const chips: CalendarSearchChip[] = [];
  for (const chip of [...input.chips, ...parsed.chips]) if (!chips.some(existing => sameChip(existing, chip))) chips.push(chip);
  const listed = new Map(calendars.map(calendar => [calendar.id, calendar.name]));
  const rows = store.db.select().from(t.items).all().filter(row => row.kind !== 'task' || row.dueDate !== null || (undated && row.parentProviderId === null));
  const all = searchItems(rows, listed, chips, parsed.text, clock);
  // Where the menu hides a row, or null when it shows it. Alfred's search shows everything.
  const hiddenBy = undated ? () => null : hider(store, calendars);
  const dated = all.filter(hit => !hit.undated);
  const left = dated.filter(hit => hiddenBy(hit.row) !== null);
  const hits = input.hidden ? left : dated.filter(hit => hiddenBy(hit.row) === null);
  const present = itemPresenter(store);
  const page = hits.slice(input.offset, input.offset + input.limit);
  const next = input.offset + input.limit;
  return {
    ...(undated ? {undated: all.filter(hit => hit.undated).slice(0, input.limit).map(hit => ({item: present(hit.row), reasons: hit.reasons}))} : {}),
    chips, text: parsed.text, total: hits.length,
    results: page.map(hit => ({
      item: present(hit.row, hit.occurrence ?? undefined), date: hit.day, upcoming: hit.upcoming, rule: hit.rule,
      reasons: hit.reasons, highlights: hit.highlights,
    })),
    next_offset: next < hits.length ? next : null,
    hidden: left.length, hidden_in: hiddenIn(left.map(hit => hiddenBy(hit.row)!)),
  };
}

/**
 * Where the Calendars menu hides an item, or null when it shows it: its calendar unticked, else a
 * task's project unticked. A task with no project counts under the Inbox, and one whose project
 * the list doesn't know shows (web/src/logic/calendar.ts's itemShown).
 */
function hider(store: Store, calendars: {id: number; visible: boolean}[]): (row: {calendarId: number; kind: string; project: string | null}) => 'calendars' | 'projects' | null {
  const off = new Set(calendars.filter(calendar => !calendar.visible).map(calendar => calendar.id));
  const projects = store.db.select().from(t.todoistProjects).all();
  // A name two projects share shows while either is ticked.
  const ticked = new Map<string, boolean>();
  for (const project of projects) ticked.set(project.name, (ticked.get(project.name) ?? false) || project.visible);
  const inbox = projects.find(project => project.inbox)?.name ?? null;
  return row => {
    if (off.has(row.calendarId)) return 'calendars';
    if (row.kind !== 'task') return null;
    const project = row.project ?? inbox;
    return project !== null && ticked.get(project) === false ? 'projects' : null;
  };
}

/** Where the hidden matches are, for the line's tip. */
function hiddenIn(places: ('calendars' | 'projects')[]): CalendarHiddenIn | null {
  const calendars = places.includes('calendars');
  const projects = places.includes('projects');
  return calendars && projects ? 'both' : calendars ? 'calendars' : projects ? 'projects' : null;
}
