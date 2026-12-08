// The sidebar's section on Calendar, over Today: the mini-month, with 26 px days, today a disc, the
// selected day `sub` or the week view's shown week, and ‹ › stepping. Showing and hiding calendars
// (setVisible, setProjectShown, showHidden) is the header's Calendars menu's (CalendarFilter.tsx) and the day pane's,
// and so is picking a calendar set (applySet), every checkbox at once.
import type {CalendarOut, CalendarSetOut, ItemsOut, ShownEntry, ShownInput, TodoistProjectOut} from '@setpoint/shared';
import {hiddenNow, shownBySet, shownEntries} from '@setpoint/shared';
import {useMemo} from 'react';
import type {CSSProperties} from 'react';
import {timeZone} from '../../api/auth.ts';
import {getCached, useResource} from '../../api/client.ts';
import {CALENDARS_PATH, monthItemsPath, setCalendarVisible, setProjectVisible, setShownAll, TODOIST_PROJECTS_PATH} from '../../api/items.ts';
import {addMonths, dayMarks, itemsByDay, monthOf} from '../../logic/calendar.ts';
import type {Shown} from '../../logic/calendar.ts';
import {weekStart} from '../../logic/week.ts';
import {localDate} from '../../logic/format.ts';
import type {Route} from '../../logic/route.ts';
import {motion} from '../../tokens.ts';
import {calendarColourVar} from '../calendarColour.ts';
import {useNow} from '../clock.ts';
import {showToast, toastFailure} from '../toast.ts';
import {navigate} from '../router.ts';
import {useRingColour} from './Chip.tsx';
import {MiniMonth} from './Pickers.tsx';
import type {MiniMark} from './Pickers.tsx';
import {fadeCalendar, fadeProject, revealDay, stepMini, useCalendarView} from './view.ts';

// Hides waiting out their items' fade, and shows' fades in, by calendar or project.
const hiding = new Map<string, number>();
const entered = new Map<string, number>();

interface Toggle {
  key: string;
  name: string;
  fade: (how: 'leaving' | 'entering' | null) => void;
  send: (visible: boolean) => Promise<void>;
}

const calendarToggle = (calendar: Pick<CalendarOut, 'id' | 'name'>): Toggle => ({
  key: `calendar:${calendar.id}`, name: calendar.name, fade: how => fadeCalendar(calendar.id, how), send: visible => setCalendarVisible(calendar.id, visible),
});
const projectToggle = (project: Pick<TodoistProjectOut, 'id' | 'name' | 'inbox'>): Toggle => ({
  key: `project:${project.id}`, name: project.name, fade: how => fadeProject(project, how), send: visible => setProjectVisible(project.id, visible),
});

/** Fades a calendar's or project's items in over 180 ms. */
function enter(one: Toggle) {
  window.clearTimeout(entered.get(one.key));
  one.fade('entering');
  entered.set(one.key, window.setTimeout(() => one.fade(null), motion.medium));
}

/**
 * Shows or hides calendars or projects so the page sees them go: hidden, their items fade out over
 * 120 ms before they're hidden here and at the server; shown, they fade back in over 180 ms.
 */
function setShown(toggles: Toggle[], visible: boolean, what: string): Promise<void> {
  const failed = toastFailure(`Failed to ${visible ? 'show' : 'hide'} ${what}`);
  toggles.forEach(one => {
    window.clearTimeout(hiding.get(one.key));
    hiding.delete(one.key);
  });
  if (visible) {
    toggles.forEach(enter);
    return Promise.all(toggles.map(one => one.send(true))).then(() => undefined, failed);
  }
  toggles.forEach(one => {
    window.clearTimeout(entered.get(one.key));
    one.fade('leaving');
  });
  return Promise.all(toggles.map(one => new Promise<void>(done => hiding.set(one.key, window.setTimeout(() => {
    hiding.delete(one.key);
    one.fade(null);
    void one.send(false).catch(failed).finally(done);
  }, motion.fast))))).then(() => undefined);
}

/** Shows or hides a calendar (the Calendars menu's checkbox, ⌘K). */
export const setVisible = (calendar: Pick<CalendarOut, 'id' | 'name'>, visible: boolean) => setShown([calendarToggle(calendar)], visible, calendar.name);

/** Shows or hides a Todoist project's tasks (its checkbox under the Calendars menu's Todoist row). */
export const setProjectShown = (project: Pick<TodoistProjectOut, 'id' | 'name' | 'inbox'>, visible: boolean) => setShown([projectToggle(project)], visible, project.name);

/** The Todoist row's own checkbox, and ⌘K's Show or Hide Todoist: every project at once. */
export function setTodoistShown(projects: readonly TodoistProjectOut[], visible: boolean): Promise<void> {
  const changing = projects.filter(project => project.visible !== visible);
  if (!changing.length) return Promise.resolve();
  return setShown(changing.map(projectToggle), visible, 'Todoist');
}

/**
 * Show all, from the Calendars menu or a day whose items are only hidden: turns every hidden
 * calendar and project back on, and Undo in the toast turns the same ones off again. A calendar
 * not listed stays out, and so do Todoist's projects while Todoist isn't listed.
 */
export function showHidden(calendars: readonly CalendarOut[], projects: readonly TodoistProjectOut[] | undefined) {
  const hiddenCalendars = calendars.filter(calendar => calendar.listed && !calendar.visible);
  const todoistListed = calendars.some(calendar => calendar.provider === 'todoist' && calendar.listed);
  const hiddenProjects = todoistListed ? (projects ?? []).filter(project => !project.visible) : [];
  const toggles = [...hiddenCalendars.map(calendarToggle), ...hiddenProjects.map(projectToggle)];
  if (!toggles.length) return;
  const what = toggles.length === 1 ? toggles[0]!.name
    : !hiddenProjects.length ? `${toggles.length} calendars`
      : !hiddenCalendars.length ? `${toggles.length} projects`
        : `${toggles.length} calendars and projects`;
  const show = (visible: boolean) => Promise.all(toggles.map(one => one.send(visible)));
  showToast(`Showed ${what}`, {label: 'Undo', run: () => void show(false).catch(toastFailure(`Failed to hide ${what}`))});
  toggles.forEach(enter);
  void show(true).catch(toastFailure(`Failed to show ${what}`));
}

/**
 * Sets every checkbox at once to `target` (a calendar set picked, or its pick undone), so the page
 * sees them go: what leaves fades out over 120 ms first, then all of it is set here and at the
 * server in one change, and what comes back fades in.
 */
function setAll(calendars: readonly CalendarOut[], projects: readonly TodoistProjectOut[] | undefined, target: ShownEntry[], how: {setId: number} | {hidden: ShownInput}, what: string): Promise<void> {
  const now = new Map(shownEntries(calendars, projects).map(entry => [`${entry.kind}:${entry.id}`, entry.visible]));
  const toggleOf = (entry: ShownEntry): Toggle => (entry.kind === 'calendar'
    ? calendarToggle(calendars.find(one => one.id === entry.id)!)
    : projectToggle(projects!.find(one => one.id === entry.id)!));
  const changing = target.filter(entry => now.get(`${entry.kind}:${entry.id}`) !== entry.visible);
  const leaving = changing.filter(entry => !entry.visible).map(toggleOf);
  const entering = changing.filter(entry => entry.visible).map(toggleOf);
  [...leaving, ...entering].forEach(one => {
    window.clearTimeout(hiding.get(one.key));
    hiding.delete(one.key);
  });
  leaving.forEach(one => {
    window.clearTimeout(entered.get(one.key));
    one.fade('leaving');
  });
  const send = () => {
    leaving.forEach(one => one.fade(null));
    entering.forEach(enter);
    return setShownAll(target, how).catch(toastFailure(`Failed to show ${what}`));
  };
  if (!leaving.length) return send();
  return new Promise<void>(done => {
    const key = 'set';
    hiding.set(key, window.setTimeout(() => {
      hiding.delete(key);
      void send().finally(done);
    }, motion.fast));
  });
}

/**
 * Picks a calendar set from the Calendars menu: every checkbox ticked or not to match it, and a
 * toast whose Undo puts back the ticks there were. The phone's sets menu switches without one
 * (`quiet`).
 */
export function applySet(set: CalendarSetOut, calendars: readonly CalendarOut[], projects: readonly TodoistProjectOut[] | undefined, {quiet = false}: {quiet?: boolean} = {}) {
  const entries = shownEntries(calendars, projects);
  const before = hiddenNow(entries);
  const undo = () => {
    const now = getCached<CalendarOut[]>(CALENDARS_PATH) ?? calendars;
    const nowProjects = getCached<TodoistProjectOut[]>(TODOIST_PROJECTS_PATH) ?? projects;
    void setAll(now, nowProjects, shownBySet(before, shownEntries(now, nowProjects)), {hidden: before}, set.name);
  };
  if (!quiet) showToast(`Showing ${set.name}`, {label: 'Undo', run: undo});
  return setAll(calendars, projects, shownBySet(set, entries), {setId: set.id}, set.name);
}

/** What Calendar shows, for the shown rule (logic/calendar.ts › itemShown): every calendar, and Todoist's projects. */
export function useShown(): {calendars: CalendarOut[] | undefined; projects: TodoistProjectOut[] | undefined} {
  const {data: calendars} = useResource<CalendarOut[]>(CALENDARS_PATH);
  const {data: projects} = useResource<TodoistProjectOut[]>(TODOIST_PROJECTS_PATH);
  return useMemo(() => ({calendars, projects}), [calendars, projects]);
}

/** Whether the calendars and projects have each come, or failed to (all then shows), for a list judged once. */
export function useShownSettled(): boolean {
  const calendars = useResource<CalendarOut[]>(CALENDARS_PATH);
  const projects = useResource<TodoistProjectOut[]>(TODOIST_PROJECTS_PATH);
  return !!(calendars.data || calendars.error) && !!(projects.data || projects.error);
}

const NO_ITEMS: ItemsOut['items'] = [];

/**
 * The mini month's marks by day: the shown month's and the days of the months either side it
 * shows, from the calendars shown on the grid. An event takes its colour (its own, else its
 * calendar's), a task its project's; a birthday's cake is always red.
 */
function useMiniMarks(month: string, shownBy: Shown): Map<string, MiniMark[]> {
  const {calendars} = shownBy;
  const before = useResource<ItemsOut>(monthItemsPath(addMonths(month, -1))).data;
  const shown = useResource<ItemsOut>(monthItemsPath(month)).data;
  const after = useResource<ItemsOut>(monthItemsPath(addMonths(month, 1))).data;
  const ring = useRingColour();
  const zone = timeZone();
  const byDay = useMemo(() => itemsByDay([before, shown, after].flatMap(one => one?.items ?? NO_ITEMS), shownBy, zone), [before, shown, after, shownBy, zone]);
  const colours = new Map(calendars?.map(calendar => [calendar.id, calendar.colour]));
  const marks = new Map<string, MiniMark[]>();
  for (const [date, list] of byDay) {
    marks.set(date, dayMarks(list).map(({item, mark}) => ({
      key: item.key, mark,
      style: mark === 'task' ? ring(item.project) : mark === 'birthday' ? undefined : {'--c': calendarColourVar(item.colour ?? colours.get(item.calendar_id), 'var(--cool)')} as CSSProperties,
    })));
  }
  return marks;
}

export function CalendarSidebar({route}: {route: Extract<Route, {page: 'calendar'}>}) {
  const now = useNow();
  const today = localDate(now, timeZone());
  const view = useCalendarView();
  const month = view.mini ?? monthOf(route.date ?? today);
  const selected = view.selected ?? route.date ?? today;
  const marks = useMiniMarks(month, useShown());

  const pick = (date: string) => {
    navigate({page: 'calendar', date, item: null, at: null});
    revealDay(date);
  };

  return (
    <div className="sb-sec">
      <MiniMonth headClass="sb-label" month={month} today={today} value={selected} week={route.view === 'week' ? view.week ?? weekStart(selected) : null} marks={marks} onMonth={stepMini} onPick={pick} />
    </div>
  );
}
