// The shell in the browser: signing in (claiming with a setup token, then the password, or a
// recovery code), the account filter, the page keys, the tab title, the Today block, the overdue
// banner's arrival, the sidebar folding to its rail and its next-up slot, and live updates from a
// change made elsewhere.
import assert from 'node:assert/strict';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after} from 'node:test';
import type {ItemsOut, MailCountsOut, MessageOut} from '@setpoint/shared';
import {cleanUp, drawn, holdToast, rested, startSetpoint, test, until} from './harness.ts';

after(cleanUp);

test('the sign-in card claims Setpoint with the setup token, then signs in with the password', async () => {
  const setpoint = await startSetpoint({claim: false});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox/5`);
    await page.getByLabel('Setup token').fill(setpoint.setupToken);
    await page.getByLabel('New password').fill('short');
    await page.getByRole('button', {name: 'Claim Setpoint'}).click();
    await page.locator('.sign-in-line.failed', {hasText: 'At least 12 characters'}).waitFor();
    await page.getByLabel('New password').fill('a long enough password');
    await page.getByRole('button', {name: 'Claim Setpoint'}).click();
    // The recovery codes, once. Then the app, at the address it was asked for.
    await page.locator('.recovery').waitFor();
    assert.equal((await page.locator('.recovery').textContent())!.trim().split('\n').length, 8);
    await page.getByRole('button', {name: 'Continue'}).click();
    await page.locator('.rd-subj', {hasText: 'Interview availability'}).waitFor();

    // Signed out (another tab, or the session ending): the card asks for the password.
    await page.evaluate(() => fetch('/api/auth/sign-out', {method: 'POST'}));
    await page.reload();
    await page.getByLabel('Password').fill('not the password');
    await page.keyboard.press('Enter');
    await page.locator('.sign-in-line.failed', {hasText: 'Wrong password'}).waitFor();
    await page.getByLabel('Password').fill('a long enough password');
    await page.keyboard.press('Enter');
    await page.locator('.list .row').first().waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a recovery code signs in when the password is lost: a new password, then new codes, shown once', async () => {
  const setpoint = await startSetpoint({claim: false});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox`);
    await page.getByLabel('Setup token').fill(setpoint.setupToken);
    await page.getByLabel('New password').fill('a long enough password');
    await page.getByRole('button', {name: 'Claim Setpoint'}).click();
    const codes = (await page.locator('.recovery').textContent())!.trim().split('\n');
    await page.getByRole('button', {name: 'Continue'}).click();
    await page.locator('.list .row').first().waitFor();

    await page.evaluate(() => fetch('/api/auth/sign-out', {method: 'POST'}));
    await page.reload();
    await page.getByRole('button', {name: 'Use a recovery code'}).click();
    await page.getByLabel('Recovery code').fill('not-a-code');
    await page.getByLabel('New password').fill('another long password');
    await page.getByRole('button', {name: 'Sign in'}).click();
    await page.locator('.sign-in-line.failed', {hasText: 'Recovery failed'}).waitFor();
    await page.getByLabel('Recovery code').fill(codes[0]!);
    await page.getByRole('button', {name: 'Sign in'}).click();
    await page.locator('.recovery').waitFor();
    const fresh = (await page.locator('.recovery').textContent())!.trim().split('\n');
    assert.equal(fresh.length, 8);
    assert.ok(!fresh.includes(codes[1]!), 'the old codes are replaced');
    await page.getByRole('button', {name: 'Continue'}).click();
    await page.locator('.list .row').first().waitFor();

    // The new password is the password now. Back returns to it from the code.
    await page.evaluate(() => fetch('/api/auth/sign-out', {method: 'POST'}));
    await page.reload();
    await page.getByRole('button', {name: 'Use a recovery code'}).click();
    await page.getByRole('button', {name: 'Use the password'}).click();
    await page.getByLabel('Password').fill('another long password');
    await page.keyboard.press('Enter');
    await page.locator('.list .row').first().waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('the account filter\'s old address is the plain Inbox; 1 and 2 go to Inbox and Calendar; the tab title follows', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    // No account filter: ?account=4 lands on every account's Inbox, its address the Inbox's,
    // with no account rows under Inbox in the sidebar.
    await page.goto(`${setpoint.base}/inbox?account=4`);
    await page.locator('.list .row').first().waitFor();
    assert.equal(new URL(page.url()).search, '');
    assert.equal(await page.locator('.hd-title').textContent(), 'Inbox');
    const ids = await page.locator('.list .row[data-id]').evaluateAll(rows => rows.map(row => Number((row as HTMLElement).dataset.id)));
    const shown = await Promise.all(ids.map(id => setpoint.api<MessageOut>('GET', `/mail/messages/${id}`)));
    assert.ok(new Set(shown.map(message => message.account_id)).size > 1, 'every account\'s mail');
    assert.equal(await page.locator('.sb .nav.on').textContent(), 'Inbox19');
    assert.equal(await page.title(), '(19) Inbox');
    await page.keyboard.press('2');
    await page.locator('.hd-title', {hasText: 'October 2026'}).waitFor();
    assert.equal(await page.title(), 'October 2026 · Calendar');
    await page.keyboard.press('1');
    await page.locator('.list .row').first().waitFor();
    assert.equal(new URL(page.url()).pathname, '/inbox');
    // The Today block's lines open their card over the page, not Calendar.
    await page.locator('.today-row', {hasText: 'Dentist'}).click();
    await page.locator('.today-card', {hasText: 'Dentist'}).waitFor();
    assert.equal(new URL(page.url()).pathname, '/inbox');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('the Today block names its tasks, tomorrow\'s under their own label, and a line opens its card over the open email; E edits it on Calendar, not Trash', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.list .row:has(b[data-tip^="Interview availability"])').click();
    await page.locator('.rd-subj', {hasText: 'Interview availability'}).waitFor();
    const lines = page.locator('.sb .today-row');
    await until('the Today block', () => lines.allTextContents(), texts => texts.length === 6);
    assert.deepEqual(await lines.allTextContents(), ['Dentist2:30 PM · in 5h', 'CS 101 lab report1/4', 'Pay rent', 'Coffee with Jo10:00 AM', 'CS 101 lecture6:00 PM', 'Renew car registration']);
    // Tomorrow's event and task sit under a label of their own.
    assert.deepEqual(await page.locator('.sb .today .sb-label').allTextContents(), ['Today', 'Tomorrow']);

    // The card opens over the open email, which stays behind it.
    await lines.filter({hasText: 'Renew car registration'}).click();
    const card = page.locator('.today-card');
    await card.locator('.fd-title', {hasText: 'Renew car registration'}).waitFor();
    assert.equal(new URL(page.url()).pathname.startsWith('/inbox/'), true);
    // Another line moves the same card. Esc closes it and leaves the email open.
    await lines.filter({hasText: 'Dentist'}).click();
    await card.locator('.fd-title', {hasText: 'Dentist'}).waitFor();
    await page.keyboard.press('Escape');
    await until('the card closed', () => card.count(), count => count === 0);
    assert.equal(await page.locator('.rd-subj').count(), 1);

    // A ring completes its task in place, with Undo.
    await lines.filter({hasText: 'Pay rent'}).getByRole('button', {name: 'Complete Pay rent'}).click();
    await page.locator('.toast', {hasText: 'Completed Pay rent'}).waitFor();
    await until('Pay rent gone', () => lines.allTextContents(), texts => !texts.includes('Pay rent'));
    await page.locator('.toast button', {hasText: 'Undo'}).click();
    await until('Pay rent back', () => lines.allTextContents(), texts => texts.includes('Pay rent'));

    // E on the card edits its item on Calendar. The open email isn't trashed.
    await lines.filter({hasText: 'Renew car registration'}).click();
    await card.waitFor();
    await page.keyboard.press('e');
    await page.locator('.editor[aria-label="Edit task"]').waitFor();
    assert.equal(await page.locator('.editor').getByLabel('Title', {exact: true}).inputValue(), 'Renew car registration');
    assert.match(new URL(page.url()).pathname, /^\/calendar\/item\/\d+$/);
    // Whatever E sent answered before the server is read.
    await setpoint.idle();
    const counts = await setpoint.api<MailCountsOut>('GET', '/mail/counts');
    assert.equal(counts.attention, 3);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a double-click on a Today task\'s ring completes only it, and Undo brings it back where it was', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox`);
    const lines = page.locator('.sb .today-row');
    await until('the Today block', () => lines.allTextContents(), texts => texts.length === 6);
    await lines.filter({hasText: 'Pay rent'}).getByRole('button', {name: 'Complete Pay rent'}).dblclick();
    await lines.filter({hasText: 'Pay rent'}).waitFor({state: 'detached'});
    await page.locator('.toast', {hasText: 'Completed Pay rent'}).waitFor();
    // The second click completed nothing more.
    await setpoint.idle();
    const tasks = async () => (await setpoint.api<ItemsOut>('GET', '/items?from=2026-10-07&to=2026-10-09')).items.filter(item => item.kind === 'task');
    await until('the completion lands', tasks, list => list.every(task => !task.command));
    assert.deepEqual((await tasks()).map(task => [task.title, task.done]).sort(), [['CS 101 lab report', false], ['Pay rent', true], ['Renew car registration', false]]);
    assert.deepEqual(await lines.allTextContents(), ['Dentist2:30 PM · in 5h', 'CS 101 lab report1/4', 'Coffee with Jo10:00 AM', 'CS 101 lecture6:00 PM', 'Renew car registration']);

    // Undo brings it back where it was.
    await page.mouse.move(800, 600);
    await page.locator('.toast button', {hasText: 'Undo'}).click();
    await lines.filter({hasText: 'Pay rent'}).waitFor();
    assert.deepEqual(await lines.allTextContents(), ['Dentist2:30 PM · in 5h', 'CS 101 lab report1/4', 'Pay rent', 'Coffee with Jo10:00 AM', 'CS 101 lecture6:00 PM', 'Renew car registration']);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a repeating task completed from Today has Undo, which puts it back open on its day', async () => {
  const setpoint = await startSetpoint();
  try {
    const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
    try {
      database.exec('PRAGMA busy_timeout = 5000');
      database.prepare('UPDATE items SET due_recurring = 1, due_string = ? WHERE title = ?').run('every month', 'Pay rent');
    } finally {
      database.close();
    }
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox`);
    const lines = page.locator('.sb .today-row');
    await until('the Today block', () => lines.allTextContents(), texts => texts.includes('Pay rent'));
    await lines.filter({hasText: 'Pay rent'}).getByRole('button', {name: 'Complete Pay rent'}).click();
    const toast = await holdToast(page);
    await toast.filter({hasText: 'Completed Pay rent'}).waitFor();
    await lines.filter({hasText: 'Pay rent'}).waitFor({state: 'detached'});
    await setpoint.idle();
    const payRent = async () => (await setpoint.api<ItemsOut>('GET', '/items?from=2026-10-07&to=2026-10-08')).items.filter(item => item.title === 'Pay rent');
    await until('the completion lands', payRent, list => list.every(task => !task.command));
    assert.deepEqual((await payRent()).map(task => [task.done, task.can_reopen]), [[true, true]]);

    await toast.getByRole('button', {name: 'Undo'}).click();
    await lines.filter({hasText: 'Pay rent'}).waitFor();
    await setpoint.idle();
    await until('the reopen lands', payRent, list => list.every(task => !task.command));
    assert.deepEqual((await payRent()).map(task => [task.done, task.due_date, task.repeat]), [[false, '2026-10-07', 'every month']]);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a load with overdue tasks opens on their banner over the Inbox; a click sends it, a page change in the app doesn\'t bring it back, nor a reload within 5 minutes, and one after does', async () => {
  // Three overdue tasks: one due at 8:00 AM today, before the seed's 9:12 AM, one from Monday and one
  // from Sunday, and Sep 24's left out, past the 3 days looked back. The seed itself has none, so no
  // other check meets the banner.
  const setpoint = await startSetpoint({fixtures: ['overdue-tasks']});
  try {
    const page = await setpoint.page('target');
    await page.clock.install();
    const loaded = () => page.waitForResponse(response => response.url().includes('/api/items?from=2026-10-04&to=2026-10-08'));
    const first = loaded();
    await page.goto(`${setpoint.base}/inbox`);
    const answer = await first;
    await drawn(page, answer);
    const banner = page.getByRole('dialog', {name: 'Overdue tasks'});
    await banner.waitFor();
    assert.equal(await banner.locator('.overdue-title').textContent(), '3 tasks');
    assert.deepEqual(await banner.locator('.overdue-list li').allTextContents(),
      ['Call the landlord about the heater8:00 AM', 'Submit the parking permit formMon', 'Renew the library cardSun']);

    // Once it has entered, it takes the click.
    await page.locator('.overdue[data-state="in"]').waitFor();
    await banner.click();
    await page.locator('.overdue[data-state="in"]').waitFor({state: 'detached'});
    // The click opened nothing under it: the Inbox has no email open.
    assert.equal(new URL(page.url()).pathname, '/inbox');
    // The sidebar keeps the earlier days' under Overdue, above Today, each over its day; today's is Today's.
    const sidebar = () => page.locator('.sb .today').locator('.sb-label, .today-row').evaluateAll(lines => lines.map(line => (line.classList.contains('sb-label')
      ? `# ${line.textContent}` : `${line.querySelector('.title')?.textContent ?? ''}|${line.querySelector('.when')?.textContent ?? ''}`)));
    assert.deepEqual((await sidebar()).slice(0, 5), ['# Overdue', 'Submit the parking permit form|Mon', 'Renew the library card|Sun', '# Today', 'Call the landlord about the heater|8:00 AM']);

    // A page change inside the app is no arrival: Calendar opens with no banner.
    await page.locator('.overdue').waitFor({state: 'detached'});
    await page.keyboard.press('2');
    await page.waitForURL(url => url.pathname.startsWith('/calendar'));
    await setpoint.idle();
    assert.equal(await page.locator('.overdue').count(), 0);

    // A reload within 5 minutes of it leaving brings nothing. (The first answer is read before it,
    // as a navigation drops its body.)
    const {items} = await answer.json() as {items: {id: number; kind: string; due_at: string | null; due_date: string | null}[]};
    const again = loaded();
    await page.reload();
    await drawn(page, await again);
    await setpoint.idle();
    assert.equal(await page.locator('.overdue').count(), 0);

    // The old record of tasks shown, as the last release left it, isn't read: a reload 5 minutes on
    // brings the banner back with all three, and the record is gone.
    await page.clock.fastForward(5 * 60_000);
    const old = items.filter(item => item.kind === 'task').map(item => `${item.id}@${item.due_at ?? item.due_date}`);
    await page.evaluate(keys => localStorage.setItem('setpoint.overdueShown', JSON.stringify(keys)), old);
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.overdue[data-state="in"]').waitFor();
    assert.equal(await banner.locator('.overdue-title').textContent(), '3 tasks');
    assert.equal(await page.evaluate(() => localStorage.getItem('setpoint.overdueShown')), null);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('below 1600 px the sidebar starts as the rail with its next-up slot; [, its edge and ⌘K open and fold it, kept on reload; the pointer resting on it brings it out over the page', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    // A MacBook's window, where the 1.075 zoom applies.
    const page = await setpoint.page({width: 1591, height: 900});
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.list .row').first().waitFor();
    const rail = page.locator('.sb.rail');
    const name = page.locator('.sb .sb-name');
    await rail.waitFor();
    assert.equal(await name.count(), 0);

    // The next-up slot opens its item's card.
    const slot = page.locator('.sb .next-up .today-row');
    const tip = (await slot.getAttribute('data-tip'))!;
    await slot.click();
    const card = page.locator('.today-card');
    await card.waitFor();
    assert.equal(await card.getAttribute('aria-label'), tip.split(' · ')[0]);
    const sidebar = (await rested(() => rail.boundingBox()))!;
    await page.keyboard.press('Escape');
    await until('the card closes', () => card.count(), count => count === 0);

    // [ opens it, kept on reload. Its edge folds it, kept too.
    await page.keyboard.press('`');
    await name.waitFor();
    assert.equal(await page.locator('.sb .next-up').count(), 0);
    await page.reload();
    await name.waitFor();
    await page.locator('.sb-edge').click();
    await rail.waitFor();
    await page.reload();
    await rail.waitFor();
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('setpoint.sidebarRail')!)[`${screen.width}x${screen.height}`]), 'rail');

    // ⌘K offers it.
    await page.keyboard.press('Meta+k');
    await page.locator('.palette .item', {hasText: 'Open the sidebar'}).waitFor();
    await page.keyboard.press('Escape');

    // Resting on the rail brings the whole sidebar out over the page. Off it, it folds back.
    const main = (await rested(() => page.locator('.main').boundingBox()))!;
    await page.mouse.move(sidebar.x + sidebar.width / 2, sidebar.y + sidebar.height - 120);
    await page.locator('.sb.peek').waitFor();
    await name.waitFor();
    await page.mouse.move(main.x + main.width / 2, main.y + main.height / 2);
    await rail.waitFor();

    // At 1600 it starts open. Under 1100 it's always the rail, with no edge, and [ changes nothing kept.
    await page.evaluate(() => localStorage.removeItem('setpoint.sidebarRail'));
    await page.setViewportSize({width: 1600, height: 900});
    await page.reload();
    await name.waitFor();
    await page.setViewportSize({width: 1000, height: 900});
    await rail.waitFor();
    assert.equal(await page.locator('.sb-edge').count(), 0);
    await page.keyboard.press('`');
    await setpoint.idle();
    assert.deepEqual([await rail.count(), await page.evaluate(() => localStorage.getItem('setpoint.sidebarRail'))], [1, null]);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('live updates: an email read elsewhere loses its dot and leaves the counts without a reload, staying in its day', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.row', {hasText: 'New sign-in'}).waitFor();
    const inbox = await setpoint.api<{groups: {rows: {id: number; subject: string}[]}[]}>('GET', '/mail/inbox');
    const signIn = inbox.groups.flatMap(group => group.rows).find(item => item.subject === 'Security alert')!;
    // Read in another client (Gmail's app would arrive the same way, through sync).
    await setpoint.api('POST', `/mail/messages/${signIn.id}/read`, {unread: false});
    await until('the sidebar follows', () => page.locator('.nav:has-text("Inbox") .ubadge').textContent(), text => text === '18');
    assert.equal((await setpoint.api<MailCountsOut>('GET', '/mail/counts')).unread, 18);
    // It stays in its day, read, then and after leaving the Inbox.
    const signInRow = page.locator('.row[data-key^="all:"]', {hasText: 'New sign-in'});
    await until('the dot goes', () => signInRow.getAttribute('class'), classes => !classes!.split(' ').includes('unread'));
    await page.keyboard.press('2');
    await page.waitForURL(/\/calendar/);
    await page.keyboard.press('1');
    await until('still in its day, read', () => signInRow.getAttribute('class'), classes => !classes!.split(' ').includes('unread'));
    // Done elsewhere drops Attention's count. The title counts unread.
    const google = inbox.groups.flatMap(group => group.rows).find(item => item.subject.startsWith('Your recovery email'))!;
    await setpoint.api('POST', `/mail/messages/${google.id}/done`, {done: true});
    await until('Attention\'s count drops', () => page.locator('.hd .ib-views .n').textContent(), text => text === '2');
    const unread = (await setpoint.api<MailCountsOut>('GET', '/mail/counts')).unread;
    await until('the title counts unread', () => page.title(), title => title === `(${unread}) Inbox`);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});
