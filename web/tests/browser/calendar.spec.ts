// The Calendar in the browser: a busy Saturday's "+3" popover opening and closing (the busy-saturday
// fixture), paging through months, a calendar toggled off and on from the header's Calendars menu,
// calendar sets made and picked there, and picked by Home Assistant's zone,
// selecting a day and an item, the mini-month, the Today block's links landing on the right day, and
// an event over several days drawn as one bar per week row and listed in the day's pane on each of its days.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after} from 'node:test';
import type {CalendarOut, CalendarSetOut, ItemsOut, TodoistProjectOut} from '@setpoint/shared';
import type {Page} from 'playwright-core';
import {monthTopRow} from '../../src/logic/calendar.ts';
import {layout} from '../../src/tokens.ts';
import {cleanUp, holdToast, pauseClock, rested, startSetpoint, test, until} from './harness.ts';
import type {Setpoint} from './harness.ts';

after(cleanUp);

const text = (page: Page, selector: string) => page.locator(selector).first().textContent();
/** A calendar's row in the header's Calendars menu, which a click on the button opens and its rows keep open. */
const calendarRow = (page: Page, name: string) => page.getByRole('menu', {name: 'Calendars'}).getByRole('menuitemcheckbox', {name});
async function toggle(page: Page, name: string) {
  if (!(await page.getByRole('menu', {name: 'Calendars'}).isVisible())) await page.locator('.cal-filter > button').click();
  await calendarRow(page, name).click();
}
const chips = (page: Page, date: string) => page.locator(`.cell[data-date="${date}"] :is(.ev, .tk)`).allTextContents();

test('a busy Saturday folds its rest into a popover, which stays open while its items are used and closes when you\'re done with it', async () => {
  const setpoint = await startSetpoint({fixtures: ['busy-saturday']});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar/2026-10-17`);
    const more = page.locator('.cell[data-date="2026-10-17"] .more');
    await more.waitFor();
    await more.click();
    const popover = page.getByRole('dialog', {name: 'Sat, Oct 17'});
    await popover.waitFor();
    assert.deepEqual(await popover.locator(':is(.ev, .tk)').allTextContents(),
      ['9 AMFarmers market', '11 AMHaircut', '12:30 PMLunch with Jo', '2 PMVolunteer shift', '5 PMCall Mom', '8 PMMovie night', 'Grocery run', 'Laundry']);
    assert.equal(await text(page, '.rp-date'), 'Sat, Oct 17');
    await page.locator('.ag-item', {hasText: 'Movie night'}).waitFor();

    await page.keyboard.press('Escape');
    await until('the popover closes', () => popover.count(), count => count === 0);
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    // A click elsewhere closes it too, and an item in it can be selected.
    await more.click();
    await popover.waitFor();
    await page.locator('.hd-title').click();
    await until('a click elsewhere closes it', () => popover.count(), count => count === 0);
    // Its items, their card and the pane keep it open.
    await more.click();
    await popover.locator('.ev', {hasText: 'Movie night'}).click();
    await page.getByRole('dialog', {name: 'Movie night'}).waitFor();
    assert.match(new URL(page.url()).pathname, /^\/calendar\/item\/\d+$/);
    assert.equal(await text(page, '.ag-item.sel .title'), 'Movie night');
    await page.getByRole('dialog', {name: 'Movie night'}).locator('.fd-body').click({position: {x: 4, y: 4}});
    await popover.locator('.ev', {hasText: 'Haircut'}).click();
    await page.getByRole('dialog', {name: 'Haircut'}).waitFor();
    await page.locator('.ag-item', {hasText: 'Lunch with Jo'}).click();
    await page.getByRole('dialog', {name: 'Lunch with Jo'}).waitFor();
    await setpoint.idle();
    assert.equal(await popover.count(), 1, 'still open');
    // E on one of its items keeps it. Esc closes the card first, then the popover.
    await page.keyboard.press('e');
    await page.locator('.editor').waitFor();
    await setpoint.idle();
    assert.equal(await popover.count(), 1, 'still open beside the editor');
    await page.keyboard.press('Escape');
    await page.locator('.editor').waitFor({state: 'detached'});
    await popover.locator('.ev', {hasText: 'Haircut'}).click();
    await page.getByRole('dialog', {name: 'Haircut'}).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', {name: 'Haircut'}).waitFor({state: 'detached'});
    assert.equal(await popover.count(), 1, 'the card went first');
    await page.keyboard.press('Escape');
    await until('then the popover', () => popover.count(), count => count === 0);
    // A click on another day closes it, and so does C.
    await more.click();
    await popover.waitFor();
    await page.locator('.cell[data-date="2026-10-14"]').click({position: {x: 70, y: 150}});
    await until('another day closes it', () => popover.count(), count => count === 0);
    await more.click();
    await popover.waitFor();
    await page.keyboard.press('c');
    await until('C closes it', () => popover.count(), count => count === 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

// Which month a scroll shows, and which rows it draws, are monthAtScroll's and rowsInView's, tables in
// calendar.test.ts. The wheel's scrolls went with them.
test('← → P N and ‹ › page through months, the header, tab title and mini-month reading each; T comes back to today', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.ev').first().waitFor();
    await page.keyboard.press('n');
    await until('N pages to November', () => text(page, '.hd-title'), title => title === 'November 2026');
    await until('the tab title too', () => page.title(), title => title === 'November 2026 · Calendar');
    await until('November\'s days are in the month', () => page.locator('.cell[data-date="2026-11-12"]').getAttribute('class'), cls => !!cls && !cls.includes('out'));
    assert.match((await page.locator('.cell[data-date="2026-10-31"]').getAttribute('class'))!, /\bout\b/);
    assert.equal(await text(page, '.mini-head .name'), 'November 2026');
    // November's items load as it comes into view (Gym on Mon Nov 9).
    await until('November\'s items', () => chips(page, '2026-11-09'), list => list.includes('7 AMGym'));

    await page.keyboard.press('n');
    await until('N pages to December', () => text(page, '.hd-title'), title => title === 'December 2026');
    await page.keyboard.press('ArrowRight');
    await until('→ pages to January', () => text(page, '.hd-title'), title => title === 'January 2027');
    await page.keyboard.press('p');
    await page.keyboard.press('ArrowLeft');
    await until('P and ← page back to November', () => text(page, '.hd-title'), title => title === 'November 2026');
    await page.locator('.hd').getByRole('button', {name: 'Previous month'}).click();
    await until('‹ pages to October', () => text(page, '.hd-title'), title => title === 'October 2026');
    await page.locator('.hd').getByRole('button', {name: 'Next month'}).click();
    await page.locator('.hd').getByRole('button', {name: 'Next month'}).click();
    await until('› › to December', () => text(page, '.hd-title'), title => title === 'December 2026');
    await page.keyboard.press('t');
    await until('T: back to October', () => text(page, '.hd-title'), title => title === 'October 2026');
    assert.equal(await page.locator('.cell[data-date="2026-10-07"] .dn.today').count(), 1);
    assert.equal(await text(page, '.mini-head .name'), 'October 2026');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a calendar toggled off leaves the grid and the agenda, and comes back on', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar/2026-10-09`);
    // Its own row (Dinner with Sam's says it overlaps Study group).
    await page.locator('.ag-item', {hasText: 'Study group'}).first().waitFor();
    await page.locator('.cal-filter > button').click();
    const personal = calendarRow(page, 'Personal');
    assert.equal(await personal.getAttribute('aria-checked'), 'true');
    await personal.click();
    await until('Personal leaves the grid', () => chips(page, '2026-10-09'), list => list.join() === '6:30 PMStudy group');
    assert.equal(await page.locator('.ag-item', {hasText: 'Dinner with Sam'}).count(), 0, 'and the agenda');
    await until('the toggle is kept', () => setpoint.api<CalendarOut[]>('GET', '/calendars'), list => list.find(calendar => calendar.name === 'Personal')?.visible === false);
    // Todoist's toggle takes the tasks: it hides every project.
    await toggle(page, 'Todoist');
    await until('tasks leave Wed Oct 7', () => chips(page, '2026-10-07'), list => list.length === 0);
    // A reload before the server has it would drop it.
    await until('Todoist\'s toggle is kept', () => setpoint.api<TodoistProjectOut[]>('GET', '/todoist/projects'), list => list.every(project => !project.visible));
    await page.reload();
    await page.locator('.ag-item', {hasText: 'Study group'}).waitFor();
    assert.deepEqual(await chips(page, '2026-10-09'), ['6:30 PMStudy group'], 'still off after a reload');
    await toggle(page, 'Personal');
    await toggle(page, 'Todoist');
    await until('back on', () => chips(page, '2026-10-09'), list => list.join() === '7 AMGym,6:30 PMStudy group,7 PMDinner with Sam');
    await until('Todoist\'s tasks back on Wed Oct 7', () => chips(page, '2026-10-07'), list => list.join() === '7 AMGym,2:30 PMDentist,CS 101 lab report1/4,Pay rent');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a Todoist project hidden from the Calendars menu leaves Month and Week, stays hidden after a reload, and the phone\'s agenda follows', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar/2026-10-07`);
    await until('Wed Oct 7 with both tasks', () => chips(page, '2026-10-07'), list => list.join() === '7 AMGym,2:30 PMDentist,CS 101 lab report1/4,Pay rent');
    await page.locator('.cal-filter > button').click();
    await page.getByRole('menu', {name: 'Calendars'}).getByRole('menuitem', {name: 'Show Todoist projects'}).click();
    const home = calendarRow(page, 'Home');
    await home.click();
    // Pay rent is Home's; the lab report is School's.
    await until('Pay rent leaves the month', () => chips(page, '2026-10-07'), list => list.join() === '7 AMGym,2:30 PMDentist,CS 101 lab report1/4');
    await until('kept at the server', () => setpoint.api<TodoistProjectOut[]>('GET', '/todoist/projects'), list => list.find(project => project.name === 'Home')?.visible === false);
    await page.reload();
    await page.locator('.ag-item', {hasText: 'Dentist'}).waitFor();
    assert.deepEqual(await chips(page, '2026-10-07'), ['7 AMGym', '2:30 PMDentist', 'CS 101 lab report1/4'], 'still hidden after a reload');
    await page.goto(`${setpoint.base}/calendar/2026-10-07?view=week`);
    await page.locator('.wk-all .tk', {hasText: 'CS 101 lab report'}).waitFor();
    assert.equal(await page.locator('.wk-all .tk', {hasText: 'Pay rent'}).count(), 0, 'and the week');

    const phone = await setpoint.page('iphone');
    await phone.goto(`${setpoint.base}/calendar`);
    await phone.locator('.ph-agenda .pitem', {hasText: 'CS 101 lab report'}).waitFor();
    assert.equal(await phone.locator('.ph-agenda .pitem', {hasText: 'Pay rent'}).count(), 0, 'the phone\'s agenda leaves it out too');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a calendar set made from what shows, then another picked: what shows follows, and a new event takes the lit set\'s calendar', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar/2026-10-09`);
    await until('Fri Oct 9 with Dinner with Sam', () => chips(page, '2026-10-09'), list => list.includes('7 PMDinner with Sam'));
    await toggle(page, 'Personal');
    await until('Personal leaves the grid', () => chips(page, '2026-10-09'), list => list.join() === '6:30 PMStudy group');
    const menu = page.getByRole('menu', {name: 'Calendars'});
    const setRow = (name: string) => menu.getByRole('group', {name: 'Calendar sets'}).getByRole('menuitemradio', {name});

    // Made from what shows: a name, and Jobs for new events.
    await menu.getByRole('menuitem', {name: 'Calendar Set'}).click();
    const dialog = page.getByRole('dialog', {name: 'New calendar set'});
    await dialog.getByRole('textbox', {name: 'Name'}).fill('Work');
    await dialog.getByRole('button', {name: 'Calendar', exact: true}).click();
    await dialog.getByRole('menuitemradio', {name: 'Jobs'}).click();
    await dialog.getByRole('button', {name: 'Create'}).click();
    await dialog.waitFor({state: 'detached'});
    await until('Work lit in the open menu', () => setRow('Work').getAttribute('aria-checked'), checked => checked === 'true');
    const calendars = await setpoint.api<CalendarOut[]>('GET', '/calendars');
    const id = (name: string) => calendars.find(calendar => calendar.name === name)!.id;
    const sets = await setpoint.api<CalendarSetOut[]>('GET', '/calendar-sets');
    assert.deepEqual(sets.map(set => [set.name, set.hidden_calendars, set.hidden_projects, set.calendar_id]), [['Work', [id('Personal')], [], id('Jobs')]]);

    // Another, made elsewhere, comes into the menu: it hides Todoist's Home project.
    const projects = await setpoint.api<TodoistProjectOut[]>('GET', '/todoist/projects');
    await setpoint.api('POST', '/calendar-sets', {name: 'Home', hidden_calendars: [], hidden_projects: [projects.find(project => project.name === 'Home')!.id], calendar_id: null, project: null, zone: null});
    await setRow('Home').click();
    await until('Dinner with Sam back', () => chips(page, '2026-10-09'), list => list.includes('7 PMDinner with Sam'));
    await until('kept at the server', () => setpoint.api<CalendarOut[]>('GET', '/calendars'), list => list.find(calendar => calendar.name === 'Personal')?.visible === true);

    // While Work is lit, a new event goes to Jobs, not the first shown calendar (Classes).
    await page.locator('.cal-filter > button').click();
    await setRow('Work').click();
    await menu.waitFor({state: 'detached'});
    await page.keyboard.press('c');
    await until('the new event in Jobs', () => page.locator('.editor').getByRole('button', {name: 'Calendar'}).textContent(), line => line?.includes('Jobs') ?? false);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a zone Home Assistant pushes while the page is open lights its set in the open menu, and what shows follows', async () => {
  const setpoint = await startSetpoint();
  try {
    // Home Assistant's token, as `ha-token` would issue it (only its hash is kept).
    const token = 'sp_ha_browser-check';
    const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
    try {
      database.exec('PRAGMA busy_timeout = 5000');
      database.prepare('INSERT INTO ha_token (id, hash, created_at) VALUES (1, ?, ?)').run(createHash('sha256').update(token).digest('hex'), new Date().toISOString());
    } finally {
      database.close();
    }
    const calendars = await setpoint.api<CalendarOut[]>('GET', '/calendars');
    await setpoint.api('POST', '/calendar-sets', {name: 'Work', hidden_calendars: [calendars.find(calendar => calendar.name === 'Personal')!.id], hidden_projects: [], calendar_id: null, project: null, zone: 'Office'});

    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar/2026-10-09`);
    await until('Fri Oct 9 with Dinner with Sam', () => chips(page, '2026-10-09'), list => list.includes('7 PMDinner with Sam'));
    await page.locator('.cal-filter > button').click();
    const workRow = page.getByRole('menu', {name: 'Calendars'}).getByRole('group', {name: 'Calendar sets'}).getByRole('menuitemradio', {name: 'Work'});
    assert.equal(await workRow.getAttribute('aria-checked'), 'false');

    const zones = [{name: 'Home', lat: 40.7128, lng: -74.006}, {name: 'Office', lat: 40.7306, lng: -73.9866}];
    const response = await fetch(`${setpoint.base}/api/presence`, {method: 'POST', headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'}, body: JSON.stringify({zone: 'office', zones})});
    assert.equal(response.status, 204);
    await until('Work lit in the open menu', () => workRow.getAttribute('aria-checked'), checked => checked === 'true');
    await until('Personal unticked', () => calendarRow(page, 'Personal').getAttribute('aria-checked'), checked => checked === 'false');
    await until('Personal leaves the grid', () => chips(page, '2026-10-09'), list => !list.includes('7 PMDinner with Sam'));
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a calendar toggled off and straight back on stays on, on screen and at the server, however late the off arrives', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar/2026-10-09`);
    await page.locator('.ag-item', {hasText: 'Study group'}).first().waitFor();
    // Personal's off is held on its way to the server, as a request on a slow connection can be.
    let release = () => {};
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    let holding = false;
    await page.route('**/api/calendars/1', async route => {
      if ((route.request().postDataJSON() as {visible?: boolean}).visible === false) {
        holding = true;
        await held;
      }
      await route.continue();
    });
    await page.locator('.cal-filter > button').click();
    const personal = calendarRow(page, 'Personal');
    await personal.click();
    await until('the off on its way', async () => holding, on => on);
    await personal.click();
    await until('back on screen', () => chips(page, '2026-10-09'), list => list.join() === '7 AMGym,6:30 PMStudy group,7 PMDinner with Sam');
    release();
    await setpoint.idle();
    await until('on at the server', () => setpoint.api<CalendarOut[]>('GET', '/calendars'), list => list.find(calendar => calendar.name === 'Personal')?.visible === true);
    await setpoint.idle();
    assert.equal(await personal.getAttribute('aria-checked'), 'true', 'and on screen');
    assert.deepEqual(await chips(page, '2026-10-09'), ['7 AMGym', '6:30 PMStudy group', '7 PMDinner with Sam']);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Leave by is due 15 minutes before leaving, in the pane and the card, and goes once the event starts', async () => {
  // Dentist at 2:30 PM, leave by 2:07 PM (the time-to-leave fixture). The server's clock holds at
  // 9:12 AM and the page's is the check's, moved on to 2:10 PM and then 2:45 PM.
  const setpoint = await startSetpoint({fixtures: ['time-to-leave'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.clock.install();
    await page.goto(`${setpoint.base}/calendar`);
    const row = page.locator('.ag-item', {hasText: 'Dentist'});
    const leave = row.locator('.leave');
    await leave.waitFor();
    await page.locator('.cell[data-date="2026-10-07"] .ev', {hasText: 'Dentist'}).click();
    const fact = page.locator('.fd .fact.leave');
    await fact.waitFor();
    // Stopped within 9:12 AM, so the minutes read below are the check's, not the machine's.
    await pauseClock(page);
    // 9:12 AM: not due yet.
    assert.equal(await leave.getAttribute('class'), 'leave');
    assert.equal(await leave.textContent(), 'Leave by 2:07 PM · 18 min');

    // 2:10 PM: three minutes past leaving, twenty before Dentist: the line is due.
    await page.clock.fastForward((4 * 60 + 58) * 60_000);
    await until('the now-line at 2:10 PM', () => page.locator('.nowline .t').textContent(), time => time === '2:10 PM');
    await until('Leave by due', () => leave.getAttribute('class'), names => names === 'leave due');
    assert.equal(await leave.textContent(), 'Leave by 2:07 PM · 18 min', 'the same words');

    // 2:45 PM: Dentist is under way, and Leave by is gone from both.
    await page.clock.fastForward(35 * 60_000);
    await until('the now-line at 2:45 PM, riding Dentist', () => page.locator('.nowride .t').textContent(), time => time === '2:45 PM');
    await until('Leave by gone from the pane', () => leave.count(), count => count === 0);
    await until('and from the card', () => fact.count(), count => count === 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a day whose items are only hidden says how many and offers Show all, with Undo; the header says how many are hidden, and the sidebar\'s Today keeps them', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.ag-item', {hasText: 'Dentist'}).waitFor();
    const empty = page.locator('.rpane .ag-empty');
    const pill = page.locator('.hd .cal-filter .cal-filtered');
    const names = (await setpoint.api<CalendarOut[]>('GET', '/calendars')).map(calendar => calendar.name);
    assert.deepEqual(names, ['Personal', 'Classes', 'Jobs', 'Holidays in United States', 'Todoist']);
    assert.equal(await pill.count(), 0);
    // Some calendars off: the day still has what's shown, and the header says one is hidden.
    await toggle(page, 'Personal');
    await until('Gym and Dentist leave the pane', () => page.locator('.rpane .ag-item').allTextContents(), rows => rows.length === 2);
    assert.equal(await empty.count(), 0);
    await until('the header says one is hidden', () => pill.textContent(), line => line === '1 hidden');
    // The sidebar's Today is the whole day, whatever the grid hides.
    await page.locator('.sb .today .today-row', {hasText: 'Dentist'}).waitFor();
    // Every calendar off: Wed Oct 7's Gym, Dentist and two tasks are hidden, not gone, and the header says the view is filtered.
    for (const name of names.slice(1)) await toggle(page, name);
    await page.keyboard.press('Escape');
    await until('the pane says what\'s hidden', () => empty.textContent(), line => line === '4 hidden · Show all');
    await until('the header says all are', () => pill.textContent(), line => line === 'All hidden');
    assert.equal(await page.locator('.hd-title').textContent(), 'October 2026');
    // The grid stays quiet: Wed Oct 7's cell has nothing in it.
    assert.deepEqual(await chips(page, '2026-10-07'), []);

    // Show all turns every calendar back on, and Undo in the toast turns them off again.
    await empty.getByRole('button', {name: 'Show all'}).click();
    await until('Wed Oct 7 shows all four again', () => chips(page, '2026-10-07'), list => list.join() === '7 AMGym,2:30 PMDentist,CS 101 lab report1/4,Pay rent');
    await until('the header unfiltered', () => pill.count(), count => count === 0);
    const toast = page.locator('.toast');
    // Four calendars, and Todoist's three projects in its place.
    await until('the toast', () => toast.textContent(), line => line?.startsWith('Showed 7 calendars and projects') ?? false);
    // Held, so its Undo waits while the check reads the server.
    await holdToast(page);
    await until('kept', () => setpoint.api<CalendarOut[]>('GET', '/calendars'), list => list.every(calendar => calendar.visible));
    await until('the projects kept', () => setpoint.api<TodoistProjectOut[]>('GET', '/todoist/projects'), list => list.every(project => project.visible));
    await toast.getByRole('button', {name: 'Undo'}).click();
    await until('Undo hides them again', () => empty.textContent(), line => line === '4 hidden · Show all');
    await until('and the header says so', () => pill.textContent(), line => line === 'All hidden');
    await until('kept hidden', () => setpoint.api<CalendarOut[]>('GET', '/calendars'), list => list.every(calendar => calendar.provider === 'todoist' || !calendar.visible));
    await until('the projects kept hidden', () => setpoint.api<TodoistProjectOut[]>('GET', '/todoist/projects'), list => list.every(project => !project.visible));
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('selecting a day updates the right pane; an item turns solid; Esc lets it go', async () => {
  // The server's clock holds at the seed's 9:12 AM, so a slow start can't move the minute read.
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.ag-item', {hasText: 'Dentist'}).waitFor();
    assert.equal(await page.locator('.nowline .t').textContent(), '9:12 AM');
    assert.equal(await page.locator('.ag-item', {hasText: 'Dentist'}).locator('.in').textContent(), 'in 5h');

    await page.locator('.cell[data-date="2026-10-08"]').click({position: {x: 100, y: 150}});
    await until('the pane shows Thu, Oct 8', () => text(page, '.rp-date'), title => title === 'Thu, Oct 8');
    assert.equal(new URL(page.url()).pathname, '/calendar/2026-10-08');
    // Its counts stand in until the forecast is in.
    await until('Thu, Oct 8\'s forecast', () => text(page, '.rp-sub'), line => line === 'Cloudy · 72° / 59°');
    assert.deepEqual(await page.locator('.ag-day').allTextContents(), ['Events', 'Tasks · due tomorrow']);
    assert.equal(await page.locator('.nowline').count(), 0, 'the now-line is today\'s');
    assert.equal(await page.locator('.cell.sel').getAttribute('data-date'), '2026-10-08');

    const dinner = page.locator('.cell[data-date="2026-10-09"] .ev', {hasText: 'Dinner with Sam'});
    await dinner.click();
    await until('Dinner with Sam turns solid', () => dinner.getAttribute('class'), cls => !!cls?.split(' ').includes('sel'));
    assert.equal(await text(page, '.rp-date'), 'Fri, Oct 9');
    assert.equal(await text(page, '.ag-item.sel .title'), 'Dinner with Sam');
    assert.match(new URL(page.url()).pathname, /^\/calendar\/item\/\d+$/);
    assert.equal(await page.locator('.ev.sel').count(), 1);

    // A recurring occurrence is selected alone.
    await page.locator('.cell[data-date="2026-10-12"] .ev', {hasText: 'Gym'}).click();
    await until('Mon Oct 12\'s Gym', () => text(page, '.rp-date'), title => title === 'Mon, Oct 12');
    // It turns solid 60 ms into the floating detail's glide.
    await until('only Mon Oct 12\'s Gym is solid', () => page.locator('.ev.sel').count(), count => count === 1);
    assert.equal(await page.locator('.cell[data-date="2026-10-12"] .ev.sel').count(), 1);
    assert.match(new URL(page.url()).search, /^\?at=/);

    await page.keyboard.press('Escape');
    await until('Esc lets the item go', () => page.locator('.ev.sel').count(), count => count === 0);
    assert.equal(new URL(page.url()).pathname, '/calendar/2026-10-12');

    // The mini-month picks a day. ‹ › step only the mini-month.
    await page.locator('.mini button[aria-label="2026-10-20"]').click();
    await until('Tue, Oct 20', () => text(page, '.rp-date'), title => title === 'Tue, Oct 20');
    assert.equal(await page.locator('.mini .vis').textContent(), '20');
    await page.locator('.mini-head').getByRole('button', {name: 'Next month'}).click();
    await until('the mini-month on November', () => text(page, '.mini-head .name'), name => name === 'November 2026');
    assert.equal(await text(page, '.hd-title'), 'October 2026');
    await page.locator('.mini button[aria-label="2026-11-18"]').click();
    await until('Wed, Nov 18 in view', () => text(page, '.hd-title'), title => title === 'November 2026');
    assert.equal(await text(page, '.rp-date'), 'Wed, Nov 18');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

/** All-day events made through the API on Personal (first day, end day exclusive), once the provider has them. */
async function allDayEvents(setpoint: Setpoint, events: [title: string, first: string, end: string][]) {
  const personal = (await setpoint.api<CalendarOut[]>('GET', '/calendars')).find(calendar => calendar.name === 'Personal')!;
  for (const [title, first, end] of events) await setpoint.api('POST', '/items', {kind: 'event', calendar_id: personal.id, title, all_day: true, start_date: first, end_date: end});
  await until('the provider has them', async () => (await setpoint.api<ItemsOut>('GET', '/items?from=2026-10-01&to=2026-11-01')).items,
    items => events.every(([title]) => items.some(item => item.title === title && !item.command)), 8000);
}

test('an event across a week boundary is one bar in each row, kept out of the cells, and a click on either piece selects it whole', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    await allDayEvents(setpoint, [['Design conference', '2026-10-09', '2026-10-13']]);
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar/2026-10-07`);
    const piece = (week: string) => page.locator(`.mbars[data-week="${week}"] .ev`, {hasText: 'Design conference'});
    await piece('2026-10-04').waitFor();
    await piece('2026-10-11').waitFor();
    assert.equal(await page.locator('.mbars .ev', {hasText: 'Design conference'}).count(), 2);
    assert.equal(await page.locator('.cell .ev', {hasText: 'Design conference'}).count(), 0);
    // Each piece names the day it starts on: Friday, then the next row's Sunday.
    assert.deepEqual(await page.locator('.mpiece', {hasText: 'Design conference'}).evaluateAll(list => list.map(one => (one as HTMLElement).dataset.date)), ['2026-10-09', '2026-10-11']);

    await piece('2026-10-11').click();
    await page.getByRole('dialog', {name: 'Design conference'}).waitFor();
    await until('both pieces turn solid', () => page.locator('.mbars .ev.sel', {hasText: 'Design conference'}).count(), count => count === 2);
    await page.keyboard.press('Escape');
    await until('Esc lets it go', () => page.locator('.ev.sel').count(), count => count === 0);
    await piece('2026-10-04').click();
    await page.getByRole('dialog', {name: 'Design conference'}).waitFor();
    assert.equal(await text(page, '.rp-date'), 'Fri, Oct 9');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a trip\'s Saturday lists it in the day\'s pane, and a click on it there stays on Saturday', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const personal = (await setpoint.api<CalendarOut[]>('GET', '/calendars')).find(calendar => calendar.name === 'Personal')!;
    await setpoint.api('POST', '/items', {kind: 'event', calendar_id: personal.id, title: 'Cabin weekend', starts_at: '2026-10-10T01:00:00.000Z', ends_at: '2026-10-12T17:00:00.000Z'});
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar/2026-10-07`);
    await page.locator('.mini button[aria-label="2026-10-10"]').click();
    const row = page.locator('.rpane .ag-item', {hasText: 'Cabin weekend'});
    await row.waitFor();
    assert.equal(await text(page, '.rp-date'), 'Sat, Oct 10');
    assert.equal(await row.locator('.when').textContent(), 'All day');
    assert.equal(await row.locator('.line').first().textContent(), 'Day 2 of 4 · Fri 6 PM – Mon 10 AM · Personal');
    await row.click();
    await page.getByRole('dialog', {name: 'Cabin weekend'}).waitFor();
    assert.equal(await text(page, '.rp-date'), 'Sat, Oct 10');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a crowded day cuts a bar in a high lane short, and its "+N" popover lists the bar with the rest', async () => {
  const setpoint = await startSetpoint({fixtures: ['busy-saturday'], clock: 'frozen'});
  try {
    // Five bars over the whole week take lanes 0 to 4, so Fall break takes the sixth, which a crowded Saturday folds.
    await allDayEvents(setpoint, [...['A', 'B', 'C', 'D', 'E'].map(letter => [`Leave ${letter}`, '2026-10-11', '2026-10-18'] as [string, string, string]), ['Fall break', '2026-10-13', '2026-10-18']]);
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar/2026-10-17`);
    const more = page.locator('.cell[data-date="2026-10-17"] .more');
    await more.waitFor();
    assert.equal(await page.locator('.mpiece', {hasText: 'Fall break'}).count(), 0);
    await more.click();
    const popover = page.getByRole('dialog', {name: 'Sat, Oct 17'});
    await popover.waitFor();
    assert.deepEqual((await popover.locator(':is(.ev, .tk)').allTextContents()).slice(0, 7), ['Leave A', 'Leave B', 'Leave C', 'Leave D', 'Leave E', 'Fall break', '9 AMFarmers market']);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('the Today block\'s card opens its item on Calendar, and an item\'s link lands on its day', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.today-row', {hasText: 'Dentist'}).click();
    await page.locator('.today-card').getByRole('button', {name: 'Open in Calendar'}).click();
    await until('Dentist selected on Wed, Oct 7', () => page.locator('.ev.sel').textContent(), title => title === '2:30 PMDentist');
    assert.equal(await text(page, '.rp-date'), 'Wed, Oct 7');
    await page.keyboard.press('1');
    await page.locator('.today-row', {hasText: 'Renew car registration'}).click();
    await page.locator('.today-card').getByRole('button', {name: 'Open in Calendar'}).click();
    await until('Thu, Oct 8', () => text(page, '.rp-date'), title => title === 'Thu, Oct 8');
    // A deep link to an item far from today scrolls the grid there.
    const items = await setpoint.api<{items: {id: number; title: string}[]}>('GET', '/items?from=2026-10-15&to=2026-10-16');
    const fair = items.items.find(item => item.title === 'Career fair')!;
    await page.goto(`${setpoint.base}/calendar/item/${fair.id}`);
    await until('the Career fair selected', () => page.locator('.ev.sel').textContent(), title => title === '10 AMCareer fair');
    // The grid selects it before the right pane has followed to its day.
    await until('the right pane on Thu, Oct 15', () => text(page, '.rp-date'), title => title === 'Thu, Oct 15');
    assert.equal(await text(page, '.ag-item.sel .line'), '10:00 AM – 2:00 PM · Jobs');
    assert.equal(await text(page, '.ag-item.sel .place'), 'University Student Union');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a task made with a new project loads the calendar\'s Todoist projects again once Todoist has made it', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.ag-item', {hasText: 'Dentist'}).waitFor();
    // As the editor's New project sends it. The confirmed create's live event names the task's
    // calendar, and that loads the projects again, with Garden.
    const todoist = (await setpoint.api<CalendarOut[]>('GET', '/calendars')).find(calendar => calendar.provider === 'todoist')!;
    const projects = page.waitForResponse(async response => response.url().endsWith('/api/todoist/projects')
      && (await response.json() as {name: string}[]).some(project => project.name === 'Garden'), {timeout: 8000});
    await setpoint.api('POST', '/items', {kind: 'task', title: 'Rake leaves', calendar_id: todoist.id, due_date: '2026-10-09', project: 'Garden', create_project: true});
    await projects;
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

// Where a month sits in the scroller. It is rounded, because at a fractional zoom it lands on the nearest device pixel.
const monthTop = (month: string) => monthTopRow(month) * layout.monthRow;
const scrollTop = (page: Page) => page.locator('.cal-scroll').evaluate(element => Math.round(element.scrollTop));

// The glide's path between months is by eye, and where it sets out from is glideStart's table in
// calendar.test.ts.
test('paging lands on the month it went to, N N N chaining on to January; Month from Week lands at once', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.ev').first().waitFor();
    assert.equal(await scrollTop(page), monthTop('2026-10'));
    // N N N mid-glide goes on from where it's going: January.
    await page.keyboard.press('n');
    await page.keyboard.press('n');
    await page.keyboard.press('n');
    await until('N N N land on January', () => scrollTop(page), value => value === monthTop('2027-01'));
    await page.keyboard.press('t');
    await until('T lands on October 2026', () => scrollTop(page), value => value === monthTop('2026-10'));
    // A jump stays instant: Week, then Month again, lands on the selected day's month in one frame.
    await page.keyboard.press('w');
    await page.locator('.cal-week').waitFor();
    await page.keyboard.press('m');
    await page.locator('.cal-month').waitFor();
    assert.equal(await scrollTop(page), monthTop('2026-10'), 'Month from Week lands at once');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Tab and Shift-Tab step Month | Week from anywhere; in the editor Tab is its own', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.cal-month').waitFor();
    // One step each way turns stepping on. The wrap is components/segmented.test.tsx's.
    await page.keyboard.press('Tab');
    await page.locator('.cal-week').waitFor();
    await page.keyboard.press('Shift+Tab');
    await page.locator('.cal-month').waitFor();
    // A new event: Tab moves on from the line to the editor's next field, and the grid stays Month.
    await page.keyboard.press('c');
    const line = page.getByRole('textbox', {name: 'Describe the event'});
    await until('the line focused', () => line.evaluate(element => element === document.activeElement), focused => focused);
    await page.keyboard.press('Tab');
    await until('focus moved on in the editor', () => page.evaluate(() => [document.activeElement?.closest('.editor') !== null, document.activeElement?.getAttribute('aria-label')]),
      ([inEditor, label]) => inEditor === true && label !== 'Describe the event');
    assert.equal(await page.locator('.hd .seg .on').textContent(), 'Month');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a day\'s + makes an event on that day, and an empty day\'s ghost rows, New event C and New task D, open the editor on it', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.ev').first().waitFor();
    // Thursday the 15th under the pointer offers its +, which makes an event on that day, selecting it.
    const cell = page.locator('.cell[data-date="2026-10-15"]');
    await cell.hover({position: {x: 70, y: 150}});
    await cell.locator('.dadd').click();
    await page.locator('.editor').waitFor();
    await until('Thu, Oct 15 is selected', () => cell.getAttribute('class'), classes => !!classes?.split(' ').includes('sel'));
    assert.equal(await page.getByLabel('Date', {exact: true}).inputValue(), 'Thu, Oct 15');
    await page.keyboard.press('Escape');
    await page.locator('.editor').waitFor({state: 'detached'});
    // An empty day: two ghost rows in the pane. New task opens the editor on that day.
    await page.locator('.cell[data-date="2026-10-24"]').click({position: {x: 100, y: 150}});
    const ghosts = page.locator('.rpane .ag-ghost');
    await until('Sat, Oct 24\'s ghost rows', () => ghosts.allTextContents(), rows => rows.join() === 'New eventC,New taskD');
    await ghosts.nth(1).click();
    await page.getByRole('form', {name: 'New task'}).waitFor();
    assert.equal(await page.getByLabel('Due date', {exact: true}).inputValue(), 'Sat, Oct 24');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a 1st\'s label stays on one line in a narrow day, clear of its +, its weather and the first item', async () => {
  const setpoint = await startSetpoint();
  try {
    // A hot Thu, Oct 1, which has a lecture: the seed's forecasts start on the 7th.
    const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
    try {
      database.exec('PRAGMA busy_timeout = 5000');
      database.prepare('INSERT INTO weather_days (date, condition, high_f, low_f, fetched_at) VALUES (?, ?, ?, ?, ?)').run('2026-10-01', 'rain', 102, 78, '2026-10-01T16:00:00.000Z');
    } finally {
      database.close();
    }
    // The narrowest days beside the pane, with room for the icon alone, then days with room for the temperatures too.
    for (const {width, temperatures} of [{width: 1100, temperatures: false}, {width: 1920, temperatures: true}]) {
      const page = await setpoint.page({width, height: 1000});
      await page.goto(`${setpoint.base}/calendar`);
      const cell = page.locator('.cell[data-date="2026-10-01"]');
      await cell.locator('.wx .icon').waitFor();
      await cell.locator('.ev').first().waitFor();
      assert.equal(await cell.locator('.temps').isVisible(), temperatures, `the high and low at ${width}`);
      const {lines, covering} = await rested(() => cell.evaluate(element => {
        const label = element.querySelector('.dn')!;
        const words = document.createRange();
        words.selectNodeContents(label);
        const at = label.getBoundingClientRect();
        // What isn't drawn has an empty box, which covers nothing.
        const covering = ['.dadd', '.temps', '.wx .icon', '.ev'].filter(selector => {
          const box = element.querySelector(selector)!.getBoundingClientRect();
          return box.width > 0 && box.left < at.right && box.right > at.left && box.top < at.bottom && box.bottom > at.top;
        });
        return {lines: new Set([...words.getClientRects()].map(rect => rect.top)).size, covering};
      }));
      assert.equal(lines, 1, `"Oct 1" is on one line at ${width}`);
      assert.deepEqual(covering, [], `nothing lies over "Oct 1" at ${width}`);
    }
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a calendar search lights its matches, every occurrence of a series, and leaves the rest unmatched; Esc brings the grid back', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.ev').first().waitFor();
    const dentist = page.locator('.cell[data-date="2026-10-07"] .ev', {hasText: 'Dentist'});
    const gym = page.locator('.cell[data-date="2026-10-07"] .ev', {hasText: 'Gym'});
    await page.keyboard.press('Meta+f');
    await page.keyboard.type('dentist');
    await page.locator('.cal-search .cs-result', {hasText: 'Dentist'}).first().waitFor();
    await until('Gym unmatched', () => gym.getAttribute('class'), classes => !!classes?.split(' ').includes('unmatched'));
    // Matched, it stays as drawn: its reminder's push mark and nothing else.
    assert.equal(await dentist.getAttribute('class'), 'ev pushing');
    // A series: every Gym matches.
    await page.keyboard.press('Meta+a');
    await page.keyboard.type('gym');
    await page.locator('.cal-search .cs-result', {hasText: 'Gym'}).first().waitFor();
    await until('every Gym matches', () => page.locator('.cal-grid .ev.unmatched', {hasText: 'Gym'}).count(), count => count === 0);
    assert.ok(await page.locator('.cal-grid .ev', {hasText: 'Gym'}).count() > 3);
    await until('Dentist unmatched', () => dentist.getAttribute('class'), classes => !!classes?.split(' ').includes('unmatched'));
    await page.keyboard.press('Escape');
    await until('nothing unmatched', () => page.locator('.cal-grid .unmatched').count(), count => count === 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('the selected day\'s USPS Informed Delivery in the rail, with "+N", its viewer stepping and stopping at the ends, L opening it and looping through it; none on a Sunday, "No mail today" on a Monday', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    // Sat, Oct 3: eight pieces, more than the rail fits.
    await page.goto(`${setpoint.base}/calendar/2026-10-03`);
    const section = page.getByRole('region', {name: 'USPS Informed Delivery'});
    await section.getByText('8 pieces').waitFor();
    const more = section.getByRole('button', {name: /more mailpieces$/});
    await more.waitFor();
    const tiles = section.getByRole('button', {name: /^Mailpiece \d of 8$/});
    const shown = await tiles.count();
    assert.equal(await more.getAttribute('aria-label'), `${8 - shown} more mailpieces`, 'the thumbnails and "+N" hold all eight');

    // "+N" opens the viewer at the first piece it holds. The arrows stop at the last.
    await more.click();
    const viewer = page.getByRole('dialog', {name: 'USPS Informed Delivery, Sat, Oct 3'});
    await viewer.getByText(`${shown + 1} of 8`).waitFor();
    for (let at = shown + 1; at < 8; at += 1) await page.keyboard.press('ArrowRight');
    await viewer.getByText('8 of 8').waitFor();
    assert.equal(await viewer.getByRole('button', {name: 'Next mailpiece'}).isDisabled(), true);
    await page.keyboard.press('ArrowRight');
    await viewer.getByText('8 of 8').waitFor();
    await viewer.getByRole('button', {name: 'Previous mailpiece'}).click();
    await viewer.getByText('7 of 8').waitFor();
    await page.keyboard.press('Escape');
    await viewer.waitFor({state: 'detached'});

    // A thumbnail opens at itself; a click outside closes.
    await tiles.first().click();
    await viewer.getByText('1 of 8').waitFor();
    assert.equal(await viewer.getByRole('button', {name: 'Previous mailpiece'}).isDisabled(), true);
    await page.mouse.click(10, 10);
    await viewer.waitFor({state: 'detached'});

    // L opens the day's mail at its first scan. Its hint is in the header.
    await section.locator('.rp-mail-head .kbd', {hasText: 'L'}).waitFor();
    await page.keyboard.press('l');
    await viewer.getByText('1 of 8').waitFor();
    // L again steps on, and from the last loops to the first.
    await page.keyboard.press('l');
    await viewer.getByText('2 of 8').waitFor();
    for (let at = 2; at < 8; at += 1) await page.keyboard.press('l');
    await viewer.getByText('8 of 8').waitFor();
    await page.keyboard.press('l');
    await viewer.getByText('1 of 8').waitFor();
    await page.keyboard.press('Escape');
    await viewer.waitFor({state: 'detached'});

    // Mon, Oct 5: the digest said nothing is coming, so L opens nothing. Sun, Oct 4: no digest, no section.
    await page.goto(`${setpoint.base}/calendar/2026-10-05`);
    const none = page.getByRole('region', {name: 'USPS Informed Delivery'});
    await none.getByText('No mail today').waitFor();
    assert.equal(await none.locator('.kbd').count(), 0, 'no hint with nothing to open');
    await page.keyboard.press('l');
    await setpoint.idle();
    assert.equal(await page.getByRole('dialog', {name: /^USPS Informed Delivery/}).count(), 0);
    await page.goto(`${setpoint.base}/calendar/2026-10-04`);
    await page.locator('.ag-ghost', {hasText: 'New event'}).waitFor();
    await setpoint.idle();
    assert.equal(await page.getByRole('region', {name: 'USPS Informed Delivery'}).count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});
