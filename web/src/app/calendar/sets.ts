// The calendar sets (shared/src/api/calendarSets.ts), and the one lit now, for the Calendars menu and
// for new items' defaults: while a set is lit, a new event takes its calendar and a new task its
// project, before Settings' (shared setCalendar and setProject).
import type {CalendarOut, CalendarSetOut, TodoistProjectOut} from '@setpoint/shared';
import {litSet} from '@setpoint/shared';
import {useMemo} from 'react';
import {useResource} from '../../api/client.ts';
import {CALENDAR_SETS_PATH, CALENDARS_PATH, TODOIST_PROJECTS_PATH} from '../../api/items.ts';

/** The calendar sets, in the order made. */
export const useCalendarSets = () => useResource<CalendarSetOut[]>(CALENDAR_SETS_PATH).data;

/** The calendar set lit now: the first that what shows matches exactly, or null. */
export function useLitSet(): CalendarSetOut | null {
  const sets = useCalendarSets();
  const {data: calendars} = useResource<CalendarOut[]>(CALENDARS_PATH);
  const {data: projects} = useResource<TodoistProjectOut[]>(TODOIST_PROJECTS_PATH);
  return useMemo(() => litSet(sets, calendars, projects), [sets, calendars, projects]);
}
