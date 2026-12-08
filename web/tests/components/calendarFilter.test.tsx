// The header's Calendars menu with Todoist's projects: the Todoist row's chevron opens them under it,
// its checkbox is ticked, a dash or empty as all, some or none show, and a click on it hides them all
// or, from empty, shows them all. The pill counts hidden projects as it does calendars, and its
// tooltip names them.
import type {CalendarOut, TodoistProjectOut} from '@setpoint/shared';
import {EVENT_COLOR_ID_COLOURS} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import '../../src/app/calendar/calendar.css';
import {clearCache, useResource} from '../../src/api/client.ts';
import {CALENDARS_PATH, TODOIST_PROJECTS_PATH} from '../../src/api/items.ts';
import {CalendarFilter} from '../../src/app/calendar/CalendarFilter.tsx';

const CALENDARS: CalendarOut[] = [
  {id: 1, provider: 'google', account_id: 2, name: 'Personal', colour: 'blueberry', position: 0, visible: true, listed: true, writable: true, event_colours: [...EVENT_COLOR_ID_COLOURS], command: null},
  {id: 4, provider: 'todoist', account_id: null, name: 'Todoist', colour: null, position: 1, visible: true, listed: true, writable: true, event_colours: [], command: null},
];
const project = (id: string, name: string, fields: Partial<TodoistProjectOut> = {}): TodoistProjectOut =>
  ({id, name, inbox: name === 'Inbox', colour: 'teal', visible: true, command: null, ...fields});

let projects: TodoistProjectOut[] = [];
const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});
beforeEach(() => {
  clearCache();
  try {
    localStorage.removeItem('setpoint.calendarProjectsOpen');
  } catch {
    // Nothing kept.
  }
  projects = [project('p1', 'Inbox'), project('p2', 'School'), project('p3', 'Home')];
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    if (url.pathname.endsWith(CALENDARS_PATH)) return json(CALENDARS);
    const id = /\/todoist\/projects\/([^/]+)$/.exec(url.pathname)?.[1];
    if (id && init?.method === 'PATCH') {
      const {visible} = JSON.parse(String(init.body)) as {visible: boolean};
      projects = projects.map(one => (one.id === id ? {...one, visible} : one));
      return json(projects.find(one => one.id === id));
    }
    if (url.pathname.endsWith(TODOIST_PROJECTS_PATH)) return json(projects);
    return json([]);
  });
});
afterEach(() => vi.restoreAllMocks());

function Filter() {
  const {data: calendars} = useResource<CalendarOut[]>(CALENDARS_PATH);
  const {data: shown} = useResource<TodoistProjectOut[]>(TODOIST_PROJECTS_PATH);
  // The page's header is the menu's containing block, as on Calendar: it hangs under it.
  return <div className="hd" style={{position: 'relative'}}><CalendarFilter calendars={calendars} projects={shown} /></div>;
}

const button = () => page.getByRole('button', {name: /^Calendars/});
const todoist = () => page.getByRole('menuitemcheckbox', {name: 'Todoist'});
const row = (name: string) => page.getByRole('menuitemcheckbox', {name, exact: true});

async function openMenu() {
  await render(<Filter />);
  await expect.element(button()).toBeEnabled();
  await button().click();
  await expect.element(todoist()).toBeVisible();
}

test('the chevron opens Todoist\'s projects under its row, and closes them', async () => {
  await openMenu();
  expect(row('Home').elements()).toHaveLength(0);
  await page.getByRole('menuitem', {name: 'Show Todoist projects'}).click();
  await expect.element(page.getByRole('group', {name: 'Todoist projects'})).toBeVisible();
  for (const name of ['Inbox', 'School', 'Home']) await expect.element(row(name)).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('menuitem', {name: 'Hide Todoist projects'}).click();
  await expect.element(page.getByRole('group', {name: 'Todoist projects'})).not.toBeInTheDocument();
});

test('→ on the Todoist row opens its projects, and ← from a project closes them onto the row', async () => {
  await openMenu();
  (todoist().element() as HTMLElement).focus();
  await userEvent.keyboard('{ArrowRight}');
  await expect.element(row('Home')).toBeVisible();
  (row('Home').element() as HTMLElement).focus();
  await userEvent.keyboard('{ArrowLeft}');
  await expect.element(page.getByRole('group', {name: 'Todoist projects'})).not.toBeInTheDocument();
  expect(document.activeElement).toBe(todoist().element());
});

test('a project hidden: Todoist\'s checkbox is a dash, and the pill counts it and names it', async () => {
  await openMenu();
  await page.getByRole('menuitem', {name: 'Show Todoist projects'}).click();
  await row('Home').click();
  await expect.element(row('Home')).toHaveAttribute('aria-checked', 'false');
  await expect.element(todoist()).toHaveAttribute('aria-checked', 'mixed');
  await expect.element(button()).toHaveTextContent('1 hidden');
  await expect.element(button()).toHaveAccessibleName('Calendars · Home hidden');
  await row('School').click();
  await expect.element(button()).toHaveTextContent('2 hidden');
  await expect.element(button()).toHaveAccessibleName('Calendars · 2 hidden');
});

test('Todoist\'s checkbox hides every project while ticked or a dash, and shows every one while empty', async () => {
  projects = projects.map(one => (one.name === 'Home' ? {...one, visible: false} : one));
  await openMenu();
  await expect.element(todoist()).toHaveAttribute('aria-checked', 'mixed');
  await todoist().click();
  await expect.element(todoist()).toHaveAttribute('aria-checked', 'false');
  await expect.poll(() => projects.map(one => one.visible)).toEqual([false, false, false]);
  await expect.element(button()).toHaveTextContent('3 hidden');
  await todoist().click();
  await expect.element(todoist()).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => projects.map(one => one.visible)).toEqual([true, true, true]);
  await expect.element(button()).toHaveAccessibleName('Calendars');
});

test('every calendar and project hidden: the pill says All hidden', async () => {
  projects = projects.map(one => ({...one, visible: false}));
  CALENDARS[0]!.visible = false;
  try {
    await render(<Filter />);
    await expect.element(button()).toHaveTextContent('All hidden');
    await expect.element(button()).toHaveAccessibleName('Calendars · every calendar hidden');
  } finally {
    CALENDARS[0]!.visible = true;
  }
});

