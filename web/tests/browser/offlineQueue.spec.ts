// Changes kept offline (api/queue.ts): with no network, Mark read and a task's completion show at
// once with the waiting mark, the unread count with them, and once Setpoint is back they reach the
// server in order and the mark goes. A kept change the server refuses (404) is dropped, with one
// toast saying so; one answered 401 stays kept through the sign-in card and goes once signed in
// again. A kept change's Undo takes it back out, and a cold launch with no network shows what's kept.
// Unsnooze offline takes the email out of Snoozed and back into the Inbox at once, with the mark,
// and its Undo puts it back.
// A repeating task completed offline, its Undo pressed once the completion was sent, reopens the
// done occurrence the server made, and a done occurrence reopened offline, its Undo pressed once the
// reopen was sent, completes the task again.
// Which changes are kept, how they fold, and what each answer does are the tables' (queue.test.ts).
import assert from 'node:assert/strict';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after} from 'node:test';
import type {InboxOut, ItemsOut, MessageOut} from '@setpoint/shared';
import type {Locator, Page} from 'playwright-core';
import {cleanUp, holdToast, PASSWORD, pauseClock, point, rested, startSetpoint, test, until} from './harness.ts';

after(cleanUp);

const northwind = (page: Page) => page.locator('.list .row:has(b[data-tip^="Interview availability"])').first();
const pill = (page: Page) => page.locator('.offline-pill');
// The Inbox's tab title leads with the unread count: "(3) Inbox".
const unreadInTitle = async (page: Page) => Number((await page.title()).match(/^\((\d+)\)/)?.[1] ?? 0);
const kept = (page: Page, store: string) => page.evaluate(name => new Promise<number>(resolve => {
  const request = indexedDB.open('setpoint-offline');
  request.onsuccess = () => {
    const count = request.result.transaction(name).objectStore(name).count();
    count.onsuccess = () => {
      resolve(count.result);
      request.result.close();
    };
  };
}), store);

async function rightClick(page: Page, target: Locator, label: string) {
  await target.click({button: 'right'});
  await page.locator('.ctx-menu').waitFor();
  await page.locator('.ctx-menu .menu-i', {hasText: label}).first().click();
}

async function offline(page: Page) {
  await page.context().setOffline(true);
  await until('the offline pill', () => pill(page).count(), count => count === 1);
}

async function online(page: Page) {
  await page.context().setOffline(false);
  await until('back online', () => pill(page).count(), count => count === 0);
}

test('offline, Mark read and a task\'s completion show at once with the waiting mark and reach the server in order once it\'s back; one refused is dropped with the toast, one answered 401 stays kept', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    const sent: string[] = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (request.method() === 'POST' && /^\/api\/(mail\/conversations|items)\//.test(url.pathname)) sent.push(url.pathname.replace('/api', ''));
    });
    await page.goto(`${setpoint.base}/inbox`);
    const row = northwind(page);
    await row.waitFor();
    const id = Number(await row.getAttribute('data-id'));
    const email = () => setpoint.api<MessageOut>('GET', `/mail/messages/${id}`);
    const rent = async () => (await setpoint.api<ItemsOut>('GET', '/items?from=2026-10-07&to=2026-10-08')).items.find(item => item.title === 'Pay rent')!;
    assert.equal((await email()).unread, true);
    const unread = await until('the unread count', () => unreadInTitle(page), count => count > 0);

    // Offline: Mark read, then Pay rent completed. Both show at once, each with the mark.
    await offline(page);
    await rightClick(page, row, 'Mark read');
    await until('read at once', () => row.getAttribute('class'), classes => !classes!.split(' ').includes('unread'));
    await row.locator('.waiting[aria-label="Waiting to sync"]').waitFor();
    await until('one fewer unread', () => unreadInTitle(page), count => count === unread - 1);
    // A refresh that can't reach Setpoint (focus) keeps the change shown, the count with it.
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    await setpoint.idle();
    assert.equal(await rested(() => unreadInTitle(page)), unread - 1);
    assert.equal(await row.locator('.waiting').count(), 1);
    await page.getByRole('link', {name: /^Calendar/}).first().click();
    await page.locator('.cell[data-date="2026-10-07"]').click({position: {x: 70, y: 150}});
    const pane = page.locator('.rpane');
    await pane.getByRole('button', {name: 'Complete Pay rent'}).click();
    await pane.getByRole('button', {name: 'Reopen Pay rent'}).waitFor();
    await pane.locator('a:has-text("Pay rent") .waiting').first().waitFor();
    await setpoint.idle();
    assert.deepEqual(sent, [], 'nothing went while offline');
    assert.equal((await email()).unread, true, 'the server doesn\'t have the read yet');
    assert.equal((await rent()).done, false, 'nor the completion');

    // Back: both go, in the order they were made, and the marks go.
    await online(page);
    await until('the completion lands', rent, task => task.done);
    await until('the read lands', email, found => !found.unread);
    assert.equal(sent.length, 2, `sent once each: ${JSON.stringify(sent)}`);
    assert.equal(sent[0], `/mail/conversations/${id}/read`);
    assert.match(sent[1]!, /^\/items\/\d+\/complete$/);
    await until('the task\'s mark goes', () => pane.locator('.waiting').count(), count => count === 0);

    // A kept change the server refuses (the email gone or changed elsewhere): dropped, with the toast,
    // and the row shows the server's.
    await page.getByRole('link', {name: /^Inbox/}).first().click();
    await row.waitFor();
    await offline(page);
    await page.route(`**/api/mail/conversations/${id}/pin`, route => route.fulfill({status: 404, contentType: 'application/json', body: JSON.stringify({error: {code: 'not_found', message: 'Not found'}})}));
    await rightClick(page, row, 'Pin');
    await page.locator(`.list .row.shelf[data-id="${id}"] .waiting`).waitFor();
    await online(page);
    const toast = await holdToast(page);
    await until('the toast', () => page.locator('.toast:not(.leaving)', {hasText: '1 change couldn’t sync, the email changed elsewhere'}).count(), count => count === 1);
    await until('off the shelf, as the server has it', () => page.locator(`.list .row.shelf[data-id="${id}"]`).count(), count => count === 0);
    assert.equal(await page.locator('.list .waiting').count(), 0);
    assert.equal(((await setpoint.api<InboxOut>('GET', '/mail/inbox')).groups.find(group => group.group === 'pinned')?.rows ?? []).some(one => one.id === id), false);
    await page.unroute(`**/api/mail/conversations/${id}/pin`);
    await toast.evaluate(() => document.documentElement.removeAttribute('data-hold-toast'));

    // One answered 401, the session gone: the sign-in card, what was read deleted, the queue kept;
    // signed in again, it goes.
    await offline(page);
    await rightClick(page, row, 'Mark unread');
    await row.locator('.waiting').waitFor();
    const gone = (route: {fulfill: (answer: {status: number; contentType: string; body: string}) => Promise<void>}) =>
      route.fulfill({status: 401, contentType: 'application/json', body: JSON.stringify({error: {code: 'unauthorized', message: 'Sign in again'}})});
    await page.route(`**/api/mail/conversations/${id}/read`, gone);
    await page.route('**/api/me', gone);
    await online(page);
    await page.locator('.sign-in').waitFor();
    await until('what was read is deleted', () => kept(page, 'answers'), count => count === 0);
    assert.equal(await kept(page, 'changes'), 1, 'the change stays kept');
    await setpoint.idle();
    assert.equal((await email()).unread, false, 'the server never had it');
    await page.unroute(`**/api/mail/conversations/${id}/read`);
    await page.unroute('**/api/me');
    await page.locator('.sign-in input[type="password"]').fill(PASSWORD);
    await page.keyboard.press('Enter');
    await until('sent once signed in', email, found => found.unread);
    await northwind(page).waitFor();
    await until('its mark goes', () => page.locator('.list .waiting').count(), count => count === 0);
    assert.equal(await kept(page, 'changes'), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

const workerState = (page: Page) => page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/'))?.active?.state ?? null);

test('offline, a kept change\'s Undo takes it back out; a cold launch with no network shows what\'s kept, with its mark, and it goes once Setpoint is back', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target', {worker: true});
    await page.goto(`${setpoint.base}/inbox`);
    await northwind(page).waitFor();
    // The worker takes the page from its next launch, so a launch with no network has the app.
    await until('the worker is active', () => workerState(page), state => state === 'activated');
    await page.reload();
    const row = northwind(page);
    await row.waitFor();
    const id = Number(await row.getAttribute('data-id'));
    const pinned = async () => ((await setpoint.api<InboxOut>('GET', '/mail/inbox')).groups.find(group => group.group === 'pinned')?.rows ?? []).some(one => one.id === id);
    const shelved = page.locator(`.list .row.shelf[data-id="${id}"]`);

    // Offline, Mark read, then its Undo: unread again, nothing kept.
    await offline(page);
    await rightClick(page, row, 'Mark read');
    await row.locator('.waiting').waitFor();
    const toast = await holdToast(page);
    await toast.locator('button', {hasText: 'Undo'}).click();
    await until('unread again', () => row.getAttribute('class'), classes => classes!.split(' ').includes('unread'));
    await until('no mark', () => page.locator('.list .waiting').count(), count => count === 0);
    assert.equal(await kept(page, 'changes'), 0);
    await page.evaluate(() => document.documentElement.removeAttribute('data-hold-toast'));

    // Pinned and kept, then a cold launch, still with no network: on the shelf, with the mark.
    await rightClick(page, northwind(page), 'Pin');
    await shelved.locator('.waiting').waitFor();
    await page.reload();
    await until('the offline pill', () => pill(page).count(), count => count === 1);
    await shelved.locator('.waiting').waitFor();
    assert.equal(await pinned(), false, 'the server doesn\'t have it yet');

    // Back: it goes, and the mark with it.
    await online(page);
    await until('the pin lands', pinned, has => has);
    await until('its mark goes', () => page.locator('.list .waiting').count(), count => count === 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a repeating task completed offline, its Undo pressed once the completion was sent, reopens the done occurrence the server made', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
    try {
      database.exec('PRAGMA busy_timeout = 5000');
      database.prepare('UPDATE items SET due_recurring = 1, due_string = ? WHERE title = ?').run('every month', 'Pay rent');
    } finally {
      database.close();
    }
    const page = await setpoint.page('target');
    const rents = async () => (await setpoint.api<ItemsOut>('GET', '/items?from=2026-10-07&to=2026-10-08')).items.filter(item => item.title === 'Pay rent');
    const [rent] = await rents();
    assert.equal(rent!.recurring, true);
    await page.clock.install();
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.cell[data-date="2026-10-07"]').click({position: {x: 70, y: 150}});
    const pane = page.locator('.rpane');
    await pane.getByRole('button', {name: 'Complete Pay rent'}).waitFor();

    // Offline, completed: the toast's Undo is held while the completion goes once Setpoint is back.
    // Stopped, so the completion's moment still plays when Undo is pressed.
    await offline(page);
    await pauseClock(page);
    await pane.getByRole('button', {name: 'Complete Pay rent'}).click();
    const toast = await holdToast(page);
    await until('the toast', () => toast.textContent(), text => text!.includes('Completed Pay rent'));
    await online(page);
    const [occurrence] = await until('the done occurrence', rents, list => list.length === 1 && list[0]!.done);
    assert.notEqual(occurrence!.id, rent!.id, 'the done occurrence is an item of its own');
    await until('the completion settles', rents, list => !list[0]!.command);

    // Its Undo reopens that occurrence: the task is open on its day again.
    await toast.locator('button', {hasText: 'Undo'}).click();
    await until('the task is back', rents, list => list.length === 1 && list[0]!.id === rent!.id && !list[0]!.done);
    await pane.getByRole('button', {name: 'Complete Pay rent'}).waitFor();
    await setpoint.idle();
    assert.equal(await page.locator('.toast', {hasText: 'Failed'}).count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a repeating task\'s done occurrence reopened offline, its Undo pressed once the reopen was sent, completes the task again', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
    try {
      database.exec('PRAGMA busy_timeout = 5000');
      database.prepare('UPDATE items SET due_recurring = 1, due_string = ? WHERE title = ?').run('every month', 'Pay rent');
    } finally {
      database.close();
    }
    const page = await setpoint.page('target');
    const rents = async () => (await setpoint.api<ItemsOut>('GET', '/items?from=2026-10-07&to=2026-10-08')).items.filter(item => item.title === 'Pay rent');
    const [rent] = await rents();
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.cell[data-date="2026-10-07"]').click({position: {x: 70, y: 150}});
    const pane = page.locator('.rpane');
    await pane.getByRole('button', {name: 'Complete Pay rent'}).click();
    await until('the done occurrence', rents, list => list.length === 1 && list[0]!.done && list[0]!.id !== rent!.id && !list[0]!.command);

    // Offline, the done occurrence reopened: the toast's Undo is held while the reopen goes once Setpoint is back.
    await offline(page);
    await pane.getByRole('button', {name: 'Reopen Pay rent'}).click();
    const toast = await holdToast(page);
    await until('the toast', () => toast.textContent(), text => text!.includes('Reopened Pay rent'));
    await online(page);
    await until('the task is open again', rents, list => list.length === 1 && list[0]!.id === rent!.id && !list[0]!.done && !list[0]!.command);

    // Its Undo completes the task again: the occurrence it reopened is gone.
    await toast.locator('button', {hasText: 'Undo'}).click();
    await until('done again', rents, list => list.length === 1 && list[0]!.done && list[0]!.id !== rent!.id);
    await setpoint.idle();
    assert.equal(await page.locator('.toast', {hasText: 'Failed'}).count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('offline, Unsnooze takes the email out of Snoozed and back into the Inbox at once with the waiting mark, its Undo puts it back, and it reaches the server once it\'s back', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    const sent: string[] = [];
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/unsnooze')) sent.push(request.url());
    });
    await page.goto(`${setpoint.base}/inbox`);
    const id = Number(await northwind(page).getAttribute('data-id'));
    await setpoint.api('POST', `/mail/conversations/${id}/snooze`, {until: '2026-10-09T16:00:00.000Z'});
    await until('out of the Inbox', () => northwind(page).count(), count => count === 0);
    await page.getByRole('link', {name: /^Snoozed/}).first().click();
    const snoozedRow = page.locator(`.list .row[data-id="${id}"]`);
    await snoozedRow.waitFor();
    const snoozed = async () => (await setpoint.api<{rows: {id: number}[]}>('GET', '/mail/snoozed')).rows.map(row => row.id);
    const unsnooze = async () => {
      // The row's own Unsnooze shows on the row under the pointer.
      await point(snoozedRow);
      await snoozedRow.locator('.unpin', {hasText: 'Unsnooze'}).click();
      await until('out of Snoozed', () => snoozedRow.count(), count => count === 0);
    };

    // Offline, unsnoozed and then undone: it's back in Snoozed, still out of the Inbox, and nothing goes.
    await offline(page);
    await unsnooze();
    const toast = await holdToast(page);
    await until('the toast', () => toast.textContent(), text => text!.includes('Back in the Inbox'));
    await toast.locator('button', {hasText: 'Undo'}).click();
    await snoozedRow.waitFor();
    await page.getByRole('link', {name: /^Inbox/}).first().click();
    await page.locator('.list .row').first().waitFor();
    await setpoint.idle();
    assert.equal(await northwind(page).count(), 0);

    // Unsnoozed again: back in the Inbox at once, with the mark.
    await page.getByRole('link', {name: /^Snoozed/}).first().click();
    await snoozedRow.waitFor();
    await unsnooze();
    await page.getByRole('link', {name: /^Inbox/}).first().click();
    await northwind(page).locator('.waiting[aria-label="Waiting to sync"]').waitFor();
    await setpoint.idle();
    assert.deepEqual(await snoozed(), [id], 'the server doesn\'t have it yet');

    await online(page);
    await until('the unsnooze lands', snoozed, ids => ids.length === 0);
    await until('the mark goes', () => northwind(page).locator('.waiting').count(), count => count === 0);
    assert.equal(await northwind(page).count(), 1);
    assert.equal(sent.length, 1, 'only the unsnooze that stood is sent');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});
