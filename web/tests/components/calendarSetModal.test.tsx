// A calendar set's modal: its fields in order, Show starting as the menu is ticked, the New items
// pickers offering only what Show ticks (and going back to As in Settings when theirs is unticked),
// and its refusals: an empty name, a taken name, nothing shown, a zone another set has, and a zone
// Home Assistant no longer lists.
import type {CalendarOut, CalendarSetOut, PresenceOut, TodoistProjectOut} from '@setpoint/shared';
import {EVENT_COLOR_ID_COLOURS} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import '../../src/app/calendar/calendar.css';
import '../../src/app/settings/settings.css';
import {clearCache} from '../../src/api/client.ts';
import {CalendarSetModal} from '../../src/app/calendar/CalendarSetModal.tsx';

const calendar = (id: number, name: string, fields: Partial<CalendarOut> = {}): CalendarOut => ({
  id, provider: 'google', account_id: 2, name, colour: 'blueberry', position: id, visible: true, listed: true, writable: true, event_colours: [...EVENT_COLOR_ID_COLOURS], command: null, ...fields,
});
const CALENDARS = [
  calendar(1, 'Personal'), calendar(2, 'Classes', {visible: false}), calendar(3, 'Holidays', {writable: false}), calendar(5, 'Old', {listed: false}),
  calendar(4, 'Todoist', {provider: 'todoist', account_id: null, colour: null, event_colours: []}),
];
const project = (id: string, name: string, fields: Partial<TodoistProjectOut> = {}): TodoistProjectOut => ({id, name, inbox: name === 'Inbox', colour: 'teal', visible: true, command: null, ...fields});
const PROJECTS = [project('p1', 'Inbox'), project('p2', 'School'), project('p3', 'Home', {visible: false})];
const WORK: CalendarSetOut = {id: 7, name: 'Work', hidden_calendars: [], hidden_projects: [], calendar_id: null, project: null, zone: 'Office', position: 0};

let presence: PresenceOut;
let sent: {method: string; path: string; body: unknown}[];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
beforeEach(() => {
  clearCache();
  sent = [];
  presence = {zone: 'Home', zones: [{name: 'Home', lat: 1, lng: 1}, {name: 'Office', lat: 2, lng: 2}], as_of: '2026-10-07T16:00:00.000Z', changed_at: '2026-10-07T16:00:00.000Z'};
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    if (init?.method && init.method !== 'GET') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      sent.push({method: init.method, path: url.pathname, body});
      return json({id: 8, position: 1, ...body}, 201);
    }
    if (url.pathname.endsWith('/presence')) return json(presence);
    return json([]);
  });
});
afterEach(() => vi.restoreAllMocks());

async function open(set: CalendarSetOut | null = null, sets: CalendarSetOut[] = [WORK]) {
  const onClose = vi.fn();
  await render(<CalendarSetModal set={set} sets={sets} calendars={CALENDARS} projects={PROJECTS} onClose={onClose} />);
  await expect.element(page.getByRole('dialog')).toBeVisible();
  return onClose;
}

const box = (name: string) => page.getByRole('checkbox', {name, exact: true});
const create = () => page.getByRole('button', {name: 'Create'});
const alert = () => page.getByRole('alert');
async function pick(select: string, choice: string) {
  await page.getByRole('button', {name: select, exact: true}).click();
  await page.getByRole('menuitemradio', {name: choice}).click();
}
const choices = async (select: string) => {
  await page.getByRole('button', {name: select, exact: true}).click();
  const names = page.getByRole('menuitemradio').elements().map(one => one.textContent);
  await userEvent.keyboard('{Escape}');
  return names;
};

test('its fields in order, Show starting as the menu is ticked: listed calendars only, Todoist with its projects', async () => {
  await open();
  await expect.element(page.getByRole('dialog', {name: 'New calendar set'})).toBeVisible();
  expect([...document.querySelectorAll('.csm-label')].map(one => one.textContent)).toEqual(['Name', 'Show', 'New items go to', 'Turn on automatically at']);
  expect([...document.querySelectorAll('.csm-sub')].map(one => one.textContent)).toEqual(['Calendar', 'Task list']);
  await expect.element(page.getByRole('textbox', {name: 'Name'})).toHaveAttribute('placeholder', 'Work');
  expect(page.getByRole('checkbox').elements().map(one => [one.textContent, one.getAttribute('aria-checked')])).toEqual([
    ['Personal', 'true'], ['Classes', 'false'], ['Holidays', 'true'], ['Todoist', 'mixed'], ['Inbox', 'true'], ['School', 'true'], ['Home', 'false'],
  ]);
  await expect.element(page.getByRole('button', {name: 'Calendar', exact: true})).toHaveTextContent('As in Settings');
  await expect.element(page.getByRole('button', {name: 'Task list', exact: true})).toHaveTextContent('As in Settings');
});

test('the pickers offer only what Show ticks, and one unticked goes back to As in Settings', async () => {
  await open();
  // Holidays can't be written to; Classes isn't shown.
  expect(await choices('Calendar')).toEqual(['As in Settings', 'Personal']);
  expect(await choices('Task list')).toEqual(['As in Settings', 'Inbox', 'School']);
  await box('Classes').click();
  expect(await choices('Calendar')).toEqual(['As in Settings', 'Personal', 'Classes']);

  await pick('Calendar', 'Classes');
  await pick('Task list', 'School');
  await box('Classes').click();
  await box('School').click();
  await expect.element(page.getByRole('button', {name: 'Calendar', exact: true})).toHaveTextContent('As in Settings');
  await expect.element(page.getByRole('button', {name: 'Task list', exact: true})).toHaveTextContent('As in Settings');
});

test('Create sends what it hides, its defaults and its zone, and closes', async () => {
  const onClose = await open();
  await page.getByRole('textbox', {name: 'Name'}).fill(' Errands ');
  await pick('Calendar', 'Personal');
  await pick('Task list', 'School');
  await pick('Turn on automatically at', 'Home');
  await create().click();
  await expect.poll(() => onClose.mock.calls.length).toBe(1);
  expect(sent).toEqual([{method: 'POST', path: '/api/calendar-sets', body: {name: 'Errands', hidden_calendars: [2], hidden_projects: ['p3'], calendar_id: 1, project: 'School', zone: 'Home'}}]);
});

test('an empty name: Create is off until one is typed', async () => {
  await open();
  await expect.element(create()).toBeDisabled();
  await page.getByRole('textbox', {name: 'Name'}).fill('   ');
  await expect.element(create()).toBeDisabled();
  await page.getByRole('textbox', {name: 'Name'}).fill('Errands');
  await expect.element(create()).toBeEnabled();
});

test('a taken name, in any case, says so and isn\'t sent', async () => {
  await open();
  await page.getByRole('textbox', {name: 'Name'}).fill('work');
  await expect.element(alert()).toHaveTextContent('work is already a calendar set');
  await create().click();
  expect(sent).toEqual([]);
});

test('editing a set keeps its own name and zone', async () => {
  await open(WORK);
  await expect.element(page.getByRole('dialog', {name: 'Edit calendar set'})).toBeVisible();
  await expect.element(page.getByRole('button', {name: 'Turn on automatically at', exact: true})).toHaveTextContent('Office');
  expect(alert().elements()).toHaveLength(0);
  await expect.element(page.getByRole('button', {name: 'Delete'})).toBeVisible();
  await expect.element(page.getByRole('button', {name: 'Save'})).toBeEnabled();
});

test('nothing shown says Show at least one', async () => {
  await open();
  await page.getByRole('textbox', {name: 'Name'}).fill('Errands');
  for (const name of ['Personal', 'Holidays']) await box(name).click();
  await box('Todoist').click();
  await expect.element(box('Todoist')).toHaveAttribute('aria-checked', 'false');
  await expect.element(alert()).toHaveTextContent('Show at least one');
  await box('School').click();
  expect(alert().elements()).toHaveLength(0);
});

test('a zone another set turns on at says so', async () => {
  await open();
  await page.getByRole('textbox', {name: 'Name'}).fill('Errands');
  expect(await choices('Turn on automatically at')).toEqual(['Never', 'Home', 'Office']);
  await pick('Turn on automatically at', 'Office');
  await expect.element(alert()).toHaveTextContent('Work already turns on at Office');
});

test('a zone Home Assistant no longer lists says so; before any zones, only Never', async () => {
  await open({...WORK, zone: 'Gym'});
  await expect.element(page.getByRole('button', {name: 'Turn on automatically at', exact: true})).toHaveTextContent('Gym (no longer in Home Assistant)');
  expect(document.querySelector('.csm-note')).toBeNull();
});

test('before Home Assistant has sent zones: only Never, and where zones come from', async () => {
  presence = {zone: null, zones: [], as_of: null, changed_at: null};
  await open();
  await expect.element(page.getByText('Zones come from Home Assistant')).toBeVisible();
  expect(await choices('Turn on automatically at')).toEqual(['Never']);
});

test('a default no longer offered (a read-only calendar, a renamed project) starts at As in Settings, and Save isn\'t blocked', async () => {
  await open({...WORK, calendar_id: 3, project: 'Chores'});
  await expect.element(page.getByRole('button', {name: 'Calendar', exact: true})).toHaveTextContent('As in Settings');
  await expect.element(page.getByRole('button', {name: 'Task list', exact: true})).toHaveTextContent('As in Settings');
  expect(alert().elements()).toHaveLength(0);
  await expect.element(page.getByRole('button', {name: 'Save'})).toBeEnabled();
});
