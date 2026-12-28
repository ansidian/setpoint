// The right-click menu. An email's row offers its actions. It moves the cursor there
// and opens nothing. Mark read reads it in place with Undo, its keys run its items, and Add as task
// opens the email with the card. ⌥ or an open popover leave the browser's own. On Calendar an event's
// menu selects it without the floating detail, and Colour's swatches take the menu's place. Empty
// grid offers New event here (at a week slot's time) and Paste here on the day clicked. News's rows,
// the sidebar and the Today block have theirs. Add to rule… lists New rule from the sender, the
// rules it can join and All rules… in the menu's place. A task whose change waits on its provider offers Delete,
// which takes that change's place. A repeating task's done occurrence offers neither Edit nor Delete,
// in its menu or by its keys.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after} from 'node:test';
import type {AllOut, CalendarOut, CommandOut, ItemsOut, MailCountsOut, MessageOut, RuleOut} from '@setpoint/shared';
import type {Locator, Page} from 'playwright-core';
import {cleanUp, holdToast, rested, startSetpoint, test, until, ZOOM} from './harness.ts';
import type {Setpoint} from './harness.ts';
import {UNDO_MS} from '../../src/app/toast.ts';

after(cleanUp);

const menu = (page: Page) => page.locator('.ctx-menu');
const items = (page: Page) => menu(page).locator('.menu-i').allTextContents();
const item = (page: Page, label: string) => menu(page).locator('.menu-i', {hasText: label});
const counts = (setpoint: Setpoint) => setpoint.api<MailCountsOut>('GET', '/mail/counts');
const northwind = (page: Page) => page.locator('.list .row:has(b[data-tip^="Interview availability"])').first();

/** Right-clicks `target` at `position` within it, and waits for the menu to open and take the keys. */
async function rightClick(target: Locator, position?: {x: number; y: number}) {
  await target.click({button: 'right', position});
  const page = target.page();
  await menu(page).waitFor();
  await until('the menu has the keys', () => page.evaluate(() => document.activeElement?.classList.contains('ctx-menu') ?? false), has => has);
}

async function openInbox(page: Page, base: string) {
  await page.goto(`${base}/inbox`);
  await northwind(page).waitFor();
}

test('an email\'s right-click: its actions, the cursor there, nothing opened or read', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openInbox(page, setpoint.base);
    const row = northwind(page);
    await rightClick(row, {x: 420, y: 12});
    assert.deepEqual(await items(page), [
      'Open↵', 'DoneH', 'TrashE', 'PinP', 'Snooze', 'Open in GmailO', 'ReplyR', 'ForwardF', 'Add to calendar', 'Add as task', 'Check in on this', 'Ask about this email', 'Add to rule…', 'Mark read', 'Copy sender address',
    ]);
    assert.equal(await menu(page).locator('.menu-i.cur').textContent(), 'Open↵', 'the cursor starts on the first item');
    assert.match((await row.getAttribute('class'))!, /\bcur\b/, 'the cursor moved to the row');
    // Whatever the right-click set off answered and drawn before what it shouldn't have done is read.
    await setpoint.idle();
    assert.match((await row.getAttribute('class'))!, /\bunread\b/, 'still unread');
    assert.equal(await page.locator('.pane:not(.idle)').count(), 0, 'nothing opened');

    // Esc closes it alone.
    await page.keyboard.press('Escape');
    await menu(page).waitFor({state: 'detached'});
    assert.match((await row.getAttribute('class'))!, /\bcur\b/, 'Esc closed only the menu');

    // A read row offers Mark unread in Mark read's place, and a code row offers Copy code.
    const code = page.locator('.list .row', {hasText: '482'}).first();
    await rightClick(code);
    assert.ok((await items(page)).includes('Copy code'));
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {origin: setpoint.base});
    await item(page, 'Copy code').click();
    await page.locator('.toast', {hasText: 'Copied 482913'}).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '482913');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Mark read\'s Undo on a conversation puts back only the emails that were unread', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const all = await setpoint.api<AllOut>('GET', '/mail/all?limit=500');
    const theo = all.days.flatMap(day => day.rows).find(row => row.from_name === 'Theo Walsh')!;
    const ids = theo.thread!.ids;
    // Two of Theo's emails unread, the rest of his read.
    const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
    try {
      database.exec('PRAGMA busy_timeout = 5000');
      database.prepare('UPDATE messages SET unread = 1 WHERE id IN (?, ?)').run(ids[0]!, ids[2]!);
    } finally {
      database.close();
    }
    const unread = async () => (await Promise.all(ids.map(id => setpoint.api<MessageOut>('GET', `/mail/messages/${id}`)))).filter(one => one.unread).map(one => one.id);
    const page = await setpoint.page('target');
    await openInbox(page, setpoint.base);
    // Found by its words: its one result, the conversation.
    await page.keyboard.press('Meta+f');
    await page.keyboard.type('board games');
    const result = page.locator('.search-list:not(.pending) .arow.result');
    await until('the one result', () => result.count(), count => count === 1);
    await rightClick(result);
    await item(page, 'Mark read').click();
    const toast = await holdToast(page);
    await until('read', unread, found => found.length === 0);
    await setpoint.idle();
    await toast.locator('button', {hasText: 'Undo'}).click();
    await until('the two back unread', unread, found => JSON.stringify(found) === JSON.stringify([ids[0], ids[2]]));
    await setpoint.idle();
    assert.deepEqual(await unread(), [ids[0], ids[2]], 'and no other');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('an email\'s menu: Mark read in place with Undo, P by its key, Add as task opens it with the card; ⌥ and a popover keep the browser\'s', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openInbox(page, setpoint.base);
    const row = northwind(page);
    const id = Number(await row.getAttribute('data-id'));
    const before = await counts(setpoint);

    // Mark read: read where it is, Attention keeping it, Attention's count as it was. Undo or ⌘Z takes it back.
    await rightClick(row);
    await item(page, 'Mark read').click();
    await page.locator('.toast', {hasText: 'Marked as read'}).waitFor();
    // Its Undo kept while the server is read.
    await holdToast(page);
    await until('read', () => setpoint.api<MessageOut>('GET', `/mail/messages/${id}`), message => !message.unread);
    await until('its class', () => row.getAttribute('class'), classes => !/\bunread\b/.test(classes!));
    await setpoint.idle();
    assert.ok(await row.isVisible(), 'it stays where it is, in Attention');
    const after = await until('the counts', () => counts(setpoint), counts => counts.unread === before.unread - 1);
    assert.equal(after.attention, before.attention, 'the pill doesn\'t move');
    await page.keyboard.press('Meta+z');
    await until('unread again', () => setpoint.api<MessageOut>('GET', `/mail/messages/${id}`), message => message.unread);

    // An item's key runs it: P pins.
    await rightClick(row);
    await page.keyboard.press('p');
    await menu(page).waitFor({state: 'detached'});
    await until('pinned', () => setpoint.api<MessageOut>('GET', `/mail/messages/${id}`), message => message.pinned);

    // ⌥ keeps the browser's menu.
    await row.click({button: 'right', modifiers: ['Alt']});
    // Nothing should open: a pause for it to have done so.
    await page.waitForTimeout(150);
    await setpoint.idle();
    assert.equal(await menu(page).count(), 0);

    // A right-click while the menu is open only closes it: on Google's row, above Northwind's, clear of the menu.
    await rightClick(row);
    await page.locator('.list .row', {hasText: 'Your recovery email was changed'}).first().click({button: 'right'});
    await menu(page).waitFor({state: 'detached'});
    // Nothing should open: a pause for it to have done so.
    await page.waitForTimeout(150);
    await setpoint.idle();
    assert.equal(await menu(page).count(), 0, 'it opened nothing');

    // Add as task opens the email with its proposal card.
    await rightClick(row);
    await item(page, 'Add as task').click();
    await page.waitForURL(`**/inbox/${id}`);
    await page.locator('.pane .card.prop').waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Add to rule…: New rule from the sender, the rules it can join and All rules…, in the menu\'s place; one joined with Undo, New rule opening Add rule filled in, the email staying where it is', async () => {
  const setpoint = await startSetpoint({fixtures: ['mail-rules'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openInbox(page, setpoint.base);
    const row = northwind(page);
    const id = Number(await row.getAttribute('data-id'));
    const rules = () => setpoint.api<RuleOut[]>('GET', '/mail/rules');
    const woodgrove = (list: RuleOut[]) => list.find(rule => rule.match.from_domains?.[0] === 'woodgrovebank.example')!;

    // Its list takes the menu's place, with the menu's keys: ↓ Enter joins the first rule.
    await rightClick(row);
    await item(page, 'Add to rule…').click();
    await until('the rules to join', () => items(page), list => list[0] === 'New rule from northwind.example…');
    assert.deepEqual(await items(page), [
      'New rule from northwind.example…', 'FYI · Money — woodgrovebank.example', 'Noise — news.fabrikam.com', 'All rules…',
    ], 'written rules matching on sender alone, destination first, in their order; no learned ones');
    assert.equal(await item(page, 'woodgrovebank.example').getAttribute('data-tip'), 'From woodgrovebank.example → FYI · Money');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await menu(page).waitFor({state: 'detached'});
    await page.locator('.toast', {hasText: 'Added northwind.example to the rule'}).waitFor();
    await until('joined', rules, list => woodgrove(list).match.from_domains?.join() === 'woodgrovebank.example,northwind.example');
    // A rule that takes the sender already isn't offered again.
    await rightClick(row);
    await item(page, 'Add to rule…').click();
    await until('the rules to join', () => items(page), list => list.length === 3 && !list.some(text => text.includes('woodgrovebank')));
    await page.keyboard.press('Escape');
    await menu(page).waitFor({state: 'detached'});
    await page.locator('.toast').getByRole('button', {name: 'Undo'}).click();
    await until('undone', rules, list => woodgrove(list).match.from_domains?.join() === 'woodgrovebank.example');

    // New rule from the sender: Settings › Mail's Add rule, filled in with it and the email's lane.
    await rightClick(row);
    await item(page, 'Add to rule…').click();
    await item(page, 'New rule from northwind.example…').click();
    const from = page.locator('.settings input[name="from"]');
    await until('Add rule filled in', () => from.inputValue(), value => value === 'northwind.example');
    assert.equal(await page.locator('.settings').getByRole('button', {name: 'Send to', exact: true}).textContent(), 'Attention');
    await page.locator('.settings').getByRole('button', {name: 'Add', exact: true}).click();
    await until('the new rule', rules, list => list.some(rule => rule.match.from_domains?.join() === 'northwind.example' && rule.lane === 'attention'));
    await page.locator('.settings .rule', {hasText: 'northwind.example'}).waitFor();
    assert.equal(await from.count(), 0, 'the form closed');
    // The email stays where it is: a rule sorts new mail.
    const message = await setpoint.api<MessageOut>('GET', `/mail/messages/${id}`);
    assert.equal(message.lane, 'attention');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('the sidebar and the Today block: Mark all as read on Inbox, an item\'s card actions on its line', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openInbox(page, setpoint.base);
    await rightClick(page.locator('aside.sb .nav', {hasText: 'Inbox'}));
    assert.deepEqual(await items(page), ['Mark all as read⇧I']);
    await page.keyboard.press('Escape');
    await menu(page).waitFor({state: 'detached'});
    await rightClick(page.locator('.today-row', {hasText: 'Pay rent'}));
    assert.deepEqual(await items(page), ['EditE', 'Complete', 'Check in on this', 'Open in Calendar', 'Delete']);
    await setpoint.idle();
    assert.equal(await page.locator('.fd.today-card').count(), 0, 'no card');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

const chip = (page: Page, date: string, title: string) => page.locator(`.cal-month .cell[data-date="${date}"] .ev`, {hasText: title});
const next = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const titlesOn = async (setpoint: Setpoint, date: string) => (await setpoint.api<ItemsOut>('GET', `/items?from=${date}&to=${next(date)}`)).items.map(one => one.title);

test('a calendar item\'s right-click selects it without the card; its colours in the menu, Copy and Paste here; a week slot\'s New event here', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    const dentist = chip(page, '2026-10-07', 'Dentist');
    await dentist.waitFor();
    await rightClick(dentist);
    assert.deepEqual(await items(page), ['EditE', 'Clone', 'Copy⌘C', 'DeleteDel']);
    await until('selected', () => dentist.getAttribute('class'), classes => /\bsel\b/.test(classes!));
    await setpoint.idle();
    assert.equal(await page.locator('.fd').count(), 0, 'no floating detail');

    // Its colours are in the menu itself, and one click colours it.
    await menu(page).locator('.menu-inline .fd-swatches').getByRole('radio', {name: 'Basil'}).click();
    await page.locator('.toast', {hasText: 'Changed the colour of Dentist'}).waitFor();
    await menu(page).waitFor({state: 'detached'});

    // Copy, then Paste here on another day: there, not on the selected day.
    await rightClick(dentist);
    await item(page, 'Copy').click();
    await page.locator('.toast', {hasText: 'Copied Dentist'}).waitFor();
    const empty = page.locator('.cal-month .cell[data-date="2026-10-14"]');
    const cell = (await rested(() => empty.boundingBox()))!;
    await rightClick(empty, {x: cell.width / 2, y: cell.height - 12});
    assert.deepEqual(await items(page), ['New event hereC', 'New task hereD', 'Paste here⌘V']);
    await item(page, 'Paste here').click();
    await page.locator('.toast', {hasText: 'Pasted Dentist on Wed, Oct 14'}).waitFor();
    await chip(page, '2026-10-14', 'Dentist').waitFor();
    await until('pasted there', () => titlesOn(setpoint, '2026-10-14'), titles => titles.includes('Dentist'));

    // On the week (Oct 14's, the day Paste here selected), empty hours offer New event here at the
    // step under the pointer, an hour long.
    await page.keyboard.press('w');
    const column = page.locator('.wk-col[data-date="2026-10-17"]');
    await page.locator('.wk-col[data-date="2026-10-14"] .wb', {hasText: 'Dentist'}).waitFor();
    const hours = (await rested(() => column.boundingBox()))!;
    await rightClick(column, {x: hours.width / 2, y: (11 * 44 + 6) * ZOOM});
    await item(page, 'New event here').click();
    await page.locator('.editor').waitFor();
    await until('the draft at 11', () => page.locator('.wk-col[data-date="2026-10-17"] .wb.ghost').textContent(), text => /11:00 AM – 12:00 PM/.test(text ?? ''));
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a task whose change waits on Todoist, down: its right-click offers only Delete, and the task stays gone', async () => {
  // While this file is there the dev provider answers every change with a 503, and the frozen clock
  // keeps the retry 30 s away, so the change waits, queued.
  const downDir = fs.mkdtempSync(path.join(os.tmpdir(), 'setpoint-down-'));
  const down = path.join(downDir, 'down');
  fs.writeFileSync(down, '');
  const setpoint = await startSetpoint({clock: 'frozen', env: {SETPOINT_DEV_PROVIDER_DOWN: down}});
  try {
    const day = await setpoint.api<ItemsOut>('GET', '/items?from=2026-10-07&to=2026-10-08');
    const rent = day.items.find(one => one.title === 'Pay rent')!;
    await setpoint.api('POST', `/items/${rent.id}/complete`, {done: true});
    await until('Todoist refused it, to try again', () => setpoint.api<ItemsOut>('GET', '/items?from=2026-10-07&to=2026-10-08'),
      now => now.items.find(one => one.id === rent.id)?.command?.retry != null);

    const page = await setpoint.page('target');
    await page.clock.install();
    await page.goto(`${setpoint.base}/calendar`);
    const task = page.locator('.cal-month .cell[data-date="2026-10-07"] .tk', {hasText: 'Pay rent'});
    await task.waitFor();
    await rightClick(task);
    assert.deepEqual(await menu(page).locator('.menu-i').evaluateAll(rows => rows.map(row => [row.textContent, (row as HTMLButtonElement).disabled])),
      [['Reopen', true], ['Edit', true], ['Clone', false], ['Copy⌘C', false], ['DeleteDel', false]]);

    const sent = page.waitForResponse(response => response.url().endsWith(`/api/items/${rent.id}/delete`));
    await item(page, 'Delete').click();
    await page.locator('.toast:not(.leaving)', {hasText: 'Deleted Pay rent'}).waitFor();
    await page.clock.runFor(UNDO_MS);
    const answer = await sent;
    assert.equal(answer.status(), 200);
    assert.equal((await answer.json() as CommandOut).kind, 'item_delete');
    // The complete gave way to the delete, which waits on Todoist in its turn, off the grid.
    assert.deepEqual((await setpoint.api<CommandOut[]>('GET', '/commands')).map(command => [command.kind, command.state]), [['item_delete', 'pending']]);
    await setpoint.idle();
    assert.equal(await task.count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
    fs.rmSync(downDir, {recursive: true, force: true});
  }
});

test('a repeating task\'s done occurrence stays as it was: no Edit or Delete in its menu, its card or by E and Delete', async () => {
  const setpoint = await startSetpoint();
  try {
    const todoist = (await setpoint.api<CalendarOut[]>('GET', '/calendars')).find(calendar => calendar.provider === 'todoist')!;
    const made = await setpoint.api<CommandOut>('POST', '/items', {kind: 'task', title: 'Stretch', calendar_id: todoist.id, due_date: '2026-10-07', repeat: 'every day'});
    await until('Todoist has it', () => setpoint.api<CommandOut[]>('GET', '/commands'), commands => !commands.some(command => command.id === made.id));
    const stretch = (await setpoint.api<ItemsOut>('GET', '/items?from=2026-10-07&to=2026-10-08')).items.find(one => one.title === 'Stretch')!;
    await setpoint.api('POST', `/items/${stretch.id}/complete`, {done: true, occurrence_date: '2026-10-07'});
    await until('done on its day', () => setpoint.api<ItemsOut>('GET', '/items?from=2026-10-07&to=2026-10-08'),
      day => day.items.some(one => one.title === 'Stretch' && one.done && one.recurring));

    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    const done = page.locator('.cal-month .cell[data-date="2026-10-07"] .tk', {hasText: 'Stretch'});
    await done.waitFor();
    await rightClick(done);
    assert.deepEqual(await items(page), ['Reopen', 'Clone', 'Copy⌘C']);
    await page.keyboard.press('Escape');
    await menu(page).waitFor({state: 'detached'});
    await done.click();
    const card = page.locator('.fd');
    await card.waitFor();
    assert.deepEqual(await card.locator('.card-acts button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label') ?? button.textContent)), ['Clone', 'Copy']);
    await page.keyboard.press('e');
    await page.keyboard.press('Delete');
    await setpoint.idle();
    assert.equal(await page.locator('.editor').count(), 0, 'no editor');
    assert.equal(await page.locator('.toast').count(), 0, 'nothing deleted');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a story\'s right-click: Open, Open at its outlet, Copy link, the cursor there and nothing opened', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/news`);
    const row = page.locator('.nw-list .nw-row').first();
    await row.waitFor();
    await rightClick(row);
    const offered = await items(page);
    assert.equal(offered.length, 3);
    assert.equal(offered[0], 'Open↵');
    assert.match(offered[1]!, /^Open at .+O$/);
    assert.equal(offered[2], 'Copy link');
    assert.match((await row.getAttribute('class'))!, /\bcur\b/);
    await setpoint.idle();
    assert.equal(await page.locator('.pane:not(.idle)').count(), 0, 'nothing opened');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {origin: setpoint.base});
    await item(page, 'Copy link').click();
    await page.locator('.toast', {hasText: 'link'}).waitFor();
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^https?:\/\//);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});
