// The floating detail in the browser: what the card says (Time to Leave is the time-to-leave
// fixture). Then the flows: open and close with Esc or the grid, another item shown in the same card,
// and Edit handing over to the right pane. Where the card lies and how it glides are placement.test.ts's and
// glide.test.ts's tables. The place on screen, the glide and the drag's landing are by eye. An event
// on a calendar the user can only read (the seed's holiday) changes nowhere, and no picker offers
// its calendar.
import assert from 'node:assert/strict';
import {after} from 'node:test';
import type {ItemsOut} from '@setpoint/shared';
import type {Locator, Page} from 'playwright-core';
import {cleanUp, startSetpoint, test, until} from './harness.ts';

after(cleanUp);

const card = (page: Page) => page.locator('.fd');
// A chip in its day's cell, or an all-day bar's piece starting that day.
const chip = (page: Page, date: string, title: string) => page.locator(`:is(.cell, .mpiece)[data-date="${date}"] .ev`, {hasText: title});

/** Clicks `item` with the card open: the same card shows it. */
async function showIn(page: Page, item: Locator, title: string) {
  await item.click();
  await page.getByRole('dialog', {name: title}).waitFor();
}

async function openDentist(page: Page) {
  await chip(page, '2026-10-07', 'Dentist').click();
  await page.getByRole('dialog', {name: 'Dentist'}).waitFor();
}

test('Dentist\'s card lists its place, Leave by, reminder and calendar; a recurring event\'s says it\'s a series', async () => {
  const setpoint = await startSetpoint({fixtures: ['time-to-leave']});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.ag-item', {hasText: 'Dentist'}).waitFor();
    await page.locator('.cell[data-date="2026-10-13"] .wx').waitFor();
    await openDentist(page);
    assert.equal(await page.getByRole('dialog', {name: 'Dentist'}).count(), 1);
    assert.deepEqual(await card(page).locator('.fd-layer.in .fact').allTextContents(),
      ['Smile Dental1420 Elm St', 'Leave by 2:07 PM · 18 min drive, 5 min early', '30 min before', 'Personal']);
    assert.equal(await card(page).locator('.fd-when').textContent(), 'Wed, Oct 7 · 2:30 – 3:30 PM');
    assert.equal(await page.locator('.ag-item.sel .leave').textContent(), 'Leave by 2:07 PM · 18 min');
    // A recurring event's card says it's a series, after the attendees, as the repeat field words it.
    await showIn(page, chip(page, '2026-10-07', 'Gym'), 'Gym');
    await until('Gym\'s facts', () => card(page).locator('.fd-layer.in .fact').allTextContents(), facts => facts.join() === 'Weekly on Mon, Wed, Fri,10 min before,Personal');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a click on Dinner with Sam shows it in the same card', async () => {
  const setpoint = await startSetpoint({fixtures: ['time-to-leave']});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.cell[data-date="2026-10-13"] .wx').waitFor();
    // From Thursday's lecture, whose card on its left leaves Friday clear (Dentist's would cover it).
    await showIn(page, chip(page, '2026-10-08', 'CS 101 lecture'), 'CS 101 lecture');
    const before = await card(page).elementHandle();
    await showIn(page, chip(page, '2026-10-09', 'Dinner with Sam'), 'Dinner with Sam');
    await until('Dinner with Sam turns solid', () => page.locator('.ev.sel').allTextContents(), list => list.join() === '7 PMDinner with Sam');
    assert.ok(await before!.evaluate(element => element.isConnected), 'the same card, never closed');
    await until('Dinner with Sam\'s facts', () => card(page).locator('.fd-layer.in .fact').allTextContents(),
      facts => facts.join() === 'Blue Door2118 Sunset Blvd,Leave by 6:24 PM · 21 min drive, 15 min early,Sam Lee,1 hour before,Personal');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Time to Leave\'s chip menu sets Dentist\'s own 15 min: the chip shows it and the card\'s Leave by keeps the buffer its leave time used until the next route check; an own 17 min shows ticked among the presets', async () => {
  const setpoint = await startSetpoint({fixtures: ['time-to-leave']});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.cell[data-date="2026-10-13"] .wx').waitFor();
    const editMenu = async () => {
      // E rather than the card's Edit, which may still be gliding in.
      await openDentist(page);
      await page.keyboard.press('e');
      await page.locator('.editor .qchip.ttl .qchip-open').click();
      const menu = page.getByRole('menu', {name: 'Time to Leave buffer'});
      await menu.waitFor();
      return menu;
    };
    const ticks = (menu: Locator) => menu.getByRole('menuitemradio').evaluateAll(items => items.map(item => `${item.textContent}${item.getAttribute('aria-checked') === 'true' ? ' ✓' : ''}`));
    // Following Settings: its buffer first, ticked.
    const menu = await editMenu();
    assert.deepEqual(await ticks(menu), ['Settings\' buffer (5 min) ✓', '0 min', '10 min', '15 min', '30 min', '45 min', '60 min']);
    await menu.getByRole('menuitemradio', {name: '15 min'}).click();
    await page.locator('.editor .qchip.ttl', {hasText: 'Time to Leave· 15 min'}).waitFor();
    await page.keyboard.press('Meta+Enter');
    await page.locator('.editor').waitFor({state: 'detached'});
    await setpoint.idle();
    const dentist = async () => (await setpoint.api<ItemsOut>('GET', '/items?from=2026-10-07&to=2026-10-08')).items.find(item => item.title === 'Dentist')!;
    await until('Dentist\'s own buffer confirmed', dentist, item => item.leave_buffer === 15 && item.command?.state !== 'pending', 8000);
    await page.keyboard.press('Escape');
    await openDentist(page);
    // The card says the buffer its leave time was worked out with, Settings' 5, until the next route check.
    await until('its card keeps the buffer its leave time used', () => card(page).locator('.fd-layer.in .fact.leave').textContent(), text => text === 'Leave by 2:07 PM · 18 min drive, 5 min early');
    // One Alfred set, 17 min, is ticked in its place between 15 and 30.
    await setpoint.api('PATCH', `/items/${(await dentist()).id}`, {changes: {leave_buffer: 17}});
    await setpoint.idle();
    await until('Dentist\'s 17 min confirmed', dentist, item => item.leave_buffer === 17 && item.command?.state !== 'pending', 8000);
    await page.reload();
    await page.locator('.cell[data-date="2026-10-13"] .wx').waitFor();
    assert.deepEqual(await ticks(await editMenu()), ['Settings\' buffer (5 min)', '0 min', '10 min', '15 min', '17 min ✓', '30 min', '45 min', '60 min']);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('selecting items already in view never scrolls the grid: Dentist, then Dinner with Sam, and October stays put', async () => {
  const setpoint = await startSetpoint({fixtures: ['time-to-leave']});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.ag-item', {hasText: 'Dentist'}).waitFor();
    await page.locator('.cell[data-date="2026-10-13"] .wx').waitFor();
    const scrollTop = () => page.locator('.cal-scroll').evaluate(element => element.scrollTop);
    const october = async (when: string) => {
      assert.equal(await page.locator('.hd-title').textContent(), 'October 2026', `the header ${when}`);
      assert.equal(await page.title(), 'October 2026 · Calendar', `the tab title ${when}`);
      assert.equal(await page.locator('.mini-head .name').textContent(), 'October 2026', `the mini-month ${when}`);
    };
    const before = await scrollTop();
    await october('at rest');
    await page.locator('.cal-scroll').evaluate(element => {
      const seen: number[] = [];
      (window as unknown as {gridScrolls: number[]}).gridScrolls = seen;
      element.addEventListener('scroll', () => seen.push(element.scrollTop));
    });

    await openDentist(page);
    assert.equal(await scrollTop(), before, 'Dentist was in view: the grid stays');
    await october('after Dentist');

    // Dentist's card covers Friday, so it's put away first.
    await page.keyboard.press('Escape');
    await card(page).waitFor({state: 'detached'});
    await chip(page, '2026-10-09', 'Dinner with Sam').click();
    await until('Dinner with Sam turns solid', () => page.locator('.ev.sel').allTextContents(), list => list.join() === '7 PMDinner with Sam');
    // Nothing happens to wait for: a scroll would have come with the click.
    await setpoint.idle();
    assert.equal(await scrollTop(), before, 'Dinner with Sam was in view: the grid stays');
    await october('after Dinner with Sam');
    assert.deepEqual(await page.evaluate(() => (window as unknown as {gridScrolls: number[]}).gridScrolls), [], 'the grid never scrolled');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a long description opened with More keeps the card, Edit included, inside the grid', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.setViewportSize({width: 1280, height: 720});
    await page.goto(`${setpoint.base}/calendar`);
    await chip(page, '2026-10-15', 'Career fair').click();
    await card(page).getByRole('button', {name: 'More'}).click();
    await card(page).getByRole('button', {name: 'Less'}).waitFor();
    // The card is placed again around the opened text.
    const edges = () => page.evaluate(() => {
      const grid = document.querySelector('.cal-month')!.getBoundingClientRect();
      const edit = [...document.querySelectorAll('.fd .card-acts button')].find(button => button.textContent?.startsWith('Edit'))!.getBoundingClientRect();
      const box = document.querySelector('.fd .card')!.getBoundingClientRect();
      return {top: Math.round(box.top - grid.top), bottom: Math.round(grid.bottom - box.bottom), edit: Math.round(grid.bottom - edit.bottom)};
    });
    await until('the opened card inside the grid', edges, at => at.top >= 0 && at.bottom >= 0 && at.edit >= 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Esc closes the card and lets the item go; so does a click on empty grid; × too', async () => {
  const setpoint = await startSetpoint({fixtures: ['time-to-leave']});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await openDentist(page);
    await page.keyboard.press('Escape');
    await until('Esc closes it', () => card(page).count(), count => count === 0);
    assert.equal(await page.locator('.ev.sel').count(), 0);
    assert.equal(new URL(page.url()).pathname, '/calendar/2026-10-07');

    await openDentist(page);
    await page.locator('.cell[data-date="2026-10-22"]').click({position: {x: 100, y: 150}});
    await until('a click on empty grid closes it', () => card(page).count(), count => count === 0);
    assert.equal(new URL(page.url()).pathname, '/calendar/2026-10-22');

    await openDentist(page);
    await card(page).getByRole('button', {name: 'Close'}).click();
    await until('× closes it', () => card(page).count(), count => count === 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Edit (E or the button) hands the item to the right pane, and Esc gives it back to the card', async () => {
  const setpoint = await startSetpoint({fixtures: ['time-to-leave']});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await openDentist(page);
    await page.keyboard.press('e');
    const editor = page.locator('.editor.handed');
    await editor.waitFor();
    assert.equal(await editor.getByLabel('Title', {exact: true}).inputValue(), 'Dentist');
    await until('the card has gone to the pane', () => card(page).count(), count => count === 0);
    assert.deepEqual(await page.locator('.ev.sel').allTextContents(), ['2:30 PMDentist'], 'the item stays selected');
    // Esc closes the editor, and the card comes back to the item.
    await page.keyboard.press('Escape');
    await until('the editor closes', () => editor.count(), count => count === 0);
    await page.getByRole('dialog', {name: 'Dentist'}).waitFor();
    // The button does the same.
    await card(page).getByRole('button', {name: /^Edit/}).click();
    await editor.waitFor();
    await until('the card has gone again', () => card(page).count(), count => count === 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('an item picked from the agenda opens its card, and so does a link to it once its chip is drawn', async () => {
  const setpoint = await startSetpoint({fixtures: ['time-to-leave']});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar/2026-10-09`);
    const row = page.locator('.ag-item', {hasText: 'Study group'}).first();
    await row.click();
    await page.getByRole('dialog', {name: 'Study group'}).waitFor();
    // A second click puts it away, the item still selected. The next opens it again.
    await row.click();
    await page.getByRole('dialog', {name: 'Study group'}).waitFor({state: 'detached'});
    assert.equal(await page.locator('.ag-item.sel', {hasText: 'Study group'}).count(), 1, 'still selected');
    // E still edits it, and Esc gives it back to its card.
    await page.keyboard.press('e');
    await page.locator('.editor').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', {name: 'Study group'}).waitFor();
    await row.click();
    await page.getByRole('dialog', {name: 'Study group'}).waitFor({state: 'detached'});
    await row.click();
    await page.getByRole('dialog', {name: 'Study group'}).waitFor();
    const items = await setpoint.api<{items: {id: number; title: string}[]}>('GET', '/items?from=2026-10-15&to=2026-10-16');
    const fair = items.items.find(item => item.title === 'Career fair')!;
    await page.goto(`${setpoint.base}/calendar/item/${fair.id}`);
    await page.getByRole('dialog', {name: 'Career fair'}).waitFor();
    assert.deepEqual(await page.locator('.ev.sel').allTextContents(), ['10 AMCareer fair']);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a place that is a link shows its host and Open; a link among words keeps them with Open; O opens it', async () => {
  const setpoint = await startSetpoint({fixtures: ['link-places']});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar/2026-10-15`);
    await page.evaluate(() => {
      (window as unknown as {opened: string[]}).opened = [];
      window.open = (url?: string | URL) => {
        (window as unknown as {opened: string[]}).opened.push(String(url));
        return null;
      };
    });
    // The agenda's line and the card's say the host.
    assert.equal(await page.locator('.ag-item', {hasText: 'Career fair'}).locator('.place').textContent(), 'careers.example.edu');
    await chip(page, '2026-10-15', 'Career fair').click();
    await card(page).waitFor();
    const fact = card(page).locator('.fd-layer.in .fact.link');
    assert.equal(await fact.locator('.fd-place').textContent(), 'careers.example.edu');
    assert.equal(await fact.locator('.fd-place').getAttribute('data-tip'), 'https://www.careers.example.edu/fair/fall-2026');
    const open = fact.getByRole('link', {name: 'Open'});
    assert.equal(await open.getAttribute('href'), 'https://www.careers.example.edu/fair/fall-2026');
    assert.equal(await open.getAttribute('target'), '_blank');
    await page.keyboard.press('o');
    await until('the link opened', () => page.evaluate(() => (window as unknown as {opened: string[]}).opened), opened => opened.length === 1);
    assert.deepEqual(await page.evaluate(() => (window as unknown as {opened: string[]}).opened), ['https://www.careers.example.edu/fair/fall-2026']);
    // Study group's room and link stay as written, with Open for the link.
    await page.goto(`${setpoint.base}/calendar/2026-10-09`);
    await chip(page, '2026-10-09', 'Study group').click();
    await card(page).waitFor();
    const words = card(page).locator('.fd-layer.in .fact.link');
    assert.match((await words.locator('.fd-place').textContent())!, /^Room 204 or https:\/\//);
    assert.equal(await words.getByRole('link', {name: 'Open'}).getAttribute('href'), 'https://meet.example.com/j/81234567890?pwd=Q2xhc3NSb29tTGlua0ZvclN0dWR5R3JvdXA');
    // A place with no link has no Open, and O does nothing there.
    await showIn(page, chip(page, '2026-10-09', 'Dinner with Sam'), 'Dinner with Sam');
    assert.equal(await card(page).locator('.fd-layer.in .fd-open').count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('the seed\'s Career fair has its own link (Google\'s source.url) on a line of its own, with Open to a new tab; O opens it', async () => {
  // The line's look, and a place's link winning over the event's own, are the component test's (components/detail.test.tsx).
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar/2026-10-15`);
    await page.evaluate(() => {
      (window as unknown as {opened: string[]}).opened = [];
      window.open = (url?: string | URL) => {
        (window as unknown as {opened: string[]}).opened.push(String(url));
        return null;
      };
    });
    await chip(page, '2026-10-15', 'Career fair').click();
    await card(page).waitFor();
    const line = card(page).locator('.fd-layer.in .fact.own');
    assert.equal(await line.locator('.fd-link').textContent(), 'careers.example.edu');
    assert.equal(await card(page).locator('.fd-layer.in .fd-place').textContent(), 'University Student Union');
    const open = line.getByRole('link', {name: 'Open'});
    assert.equal(await open.getAttribute('href'), 'https://careers.example.edu/fair/fall-2026');
    assert.equal(await open.getAttribute('target'), '_blank');
    await page.mouse.move(1000, 28);
    await page.keyboard.press('o');
    await until('the link opened', () => page.evaluate(() => (window as unknown as {opened: string[]}).opened), opened => opened.length === 1);
    assert.deepEqual(await page.evaluate(() => (window as unknown as {opened: string[]}).opened), ['https://careers.example.edu/fair/fall-2026']);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

// Two invented events, so the file opens the import's review (one would open the editor).
const TWO_EVENTS = `${['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example Events//Schedule Export//EN',
  'BEGIN:VEVENT', 'UID:one@events.example.com', 'DTSTAMP:20261001T120000Z', 'DTSTART:20261020T160000Z', 'DTEND:20261020T170000Z', 'SUMMARY:Planning', 'END:VEVENT',
  'BEGIN:VEVENT', 'UID:two@events.example.com', 'DTSTAMP:20261001T120000Z', 'DTSTART:20261021T160000Z', 'DTEND:20261021T170000Z', 'SUMMARY:Review', 'END:VEVENT',
  'END:VCALENDAR'].join('\r\n')}\r\n`;

test('the seed\'s Veterans Day, on a holiday calendar the user can only read: its menu and card say so and offer nothing that changes it, E does nothing, and neither the editor nor Into offers the calendar', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar/2026-11-11`);
    const holiday = chip(page, '2026-11-11', 'Veterans Day');
    await holiday.waitFor();
    // The right-click menu: only the reason, as a note (contextMenu.test.tsx has how one is drawn).
    await holiday.click({button: 'right'});
    const menu = page.locator('.ctx-menu');
    await menu.waitFor();
    assert.deepEqual(await menu.locator('.menu-i').evaluateAll(items => items.map(item => [item.textContent, item.classList.contains('note')])),
      [['This calendar is read-only', true]]);
    await page.keyboard.press('Escape');
    await menu.waitFor({state: 'detached'});

    // The card: its calendar's line says it's read-only and why, with no Edit or actions (detail.test.tsx has the rest).
    await holiday.click();
    const dialog = page.getByRole('dialog', {name: 'Veterans Day'});
    await dialog.waitFor();
    assert.equal(await dialog.getByText('Read-only · Holidays in United States').getAttribute('data-tip'), 'This calendar is read-only');
    assert.equal(await dialog.locator('.card-acts').count(), 0);
    await page.keyboard.press('e');
    // Nothing happens to wait for: E leaves the event alone.
    await page.waitForTimeout(250);
    await setpoint.idle();
    assert.equal(await page.locator('.editor').count(), 0);
    assert.equal(await dialog.count(), 1, 'the card stays');

    // The editor's Calendar menu lists only the calendars an event can go in.
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.ev').first().waitFor();
    await page.keyboard.press('c');
    await page.locator('.editor').getByRole('button', {name: 'Calendar'}).click();
    await page.locator('.editor').getByRole('menuitemradio').first().waitFor();
    assert.deepEqual(await page.locator('.editor').getByRole('menuitemradio').allTextContents(), ['Personal', 'Classes', 'Jobs']);

    // So does the import's Into.
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.ev').first().waitFor();
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', {name: 'Import .ics…'}).click();
    await (await chooser).setFiles({name: 'two.ics', mimeType: 'text/calendar', buffer: Buffer.from(TWO_EVENTS)});
    const pane = page.getByRole('region', {name: 'Import events'});
    await pane.getByRole('button', {name: 'Calendar'}).click();
    await page.getByRole('menuitemradio').first().waitFor();
    assert.deepEqual(await page.getByRole('menuitemradio').allTextContents(), ['Personal', 'Classes', 'Jobs']);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});
