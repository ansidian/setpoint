// Reading offline (api/offline.ts, sw.ts): after the Inbox, an HTML email and the Calendar have been
// seen, a cold launch with no network draws them from what this device kept, under the offline
// pill. An email never opened says "Not available offline". Signing out deletes what was kept, the
// worker's caches with it, so the next launch with no network has only the mark and the pill.
// Which answers are kept, how long, and the calendar's window are the tables' (offline.test.ts).
import assert from 'node:assert/strict';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after} from 'node:test';
import type {AllOut} from '@setpoint/shared';
import type {Page} from 'playwright-core';
import {cleanUp, pauseClock, startSetpoint, test, until} from './harness.ts';

after(cleanUp);

const workerState = (page: Page) => page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/'))?.active?.state ?? null);
const databases = (page: Page) => page.evaluate(async () => (await indexedDB.databases()).map(database => database.name));
const keptBodies = (page: Page) => page.evaluate(async () => (await caches.has('setpoint-bodies') ? (await (await caches.open('setpoint-bodies')).keys()).map(request => new URL(request.url).pathname) : []));
/** The answers kept for reading offline, by path. */
const keptAnswers = (page: Page) => page.evaluate(() => new Promise<string[]>(resolve => {
  const opening = indexedDB.open('setpoint-offline');
  opening.onerror = () => resolve([]);
  opening.onsuccess = () => {
    const keys = opening.result.transaction('answers').objectStore('answers').getAllKeys();
    keys.onsuccess = () => {
      opening.result.close();
      resolve(keys.result as string[]);
    };
  };
}));
const chips = (page: Page, date: string) => page.locator(`.cell[data-date="${date}"] :is(.ev, .tk)`).allTextContents();

/** The reader's frame page's text for email `id`, once its frame has drawn, or null. */
async function frameText(page: Page, id: number): Promise<string | null> {
  const element = await page.locator(`.cv-mail[data-email="${id}"] iframe.mailframe`).elementHandle();
  const frame = await element?.contentFrame();
  return frame ? frame.evaluate(() => document.body?.innerText ?? null).catch(() => null) : null;
}

test('offline, a cold launch draws the Inbox, an HTML email opened online and the Calendar as last seen, an email never opened says "Not available offline", and signing out keeps nothing', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    // An HTML email: the newest of Theo's cabin conversation.
    const all = await setpoint.api<AllOut>('GET', '/mail/all?limit=500');
    const rows = all.days.flatMap(day => day.rows);
    const cabin = rows.find(row => row.from_name === 'Theo Walsh')!;
    const email = cabin.thread!.ids.at(-1)!;
    const unopened = rows.find(row => row.from_name !== 'Theo Walsh')!.id;
    const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
    try {
      database.exec('PRAGMA busy_timeout = 5000');
      database.prepare('UPDATE message_bodies SET body_html = ? WHERE message_id = ?').run('<div dir="ltr">Bring the board games and a cooler.</div>', email);
    } finally {
      database.close();
    }

    const page = await setpoint.page('target', {worker: true});
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.list .row').first().waitFor();
    // The worker takes the page from its next launch, so the frame page goes through it.
    await until('the worker is active', () => workerState(page), state => state === 'activated');
    await page.reload();
    await page.locator('.list .row').first().waitFor();
    assert.equal(await page.evaluate(() => navigator.serviceWorker.controller !== null), true);

    // Online: the email opened, its frame kept, and the Calendar shown.
    await page.goto(`${setpoint.base}/inbox/${email}`);
    await until('the email\'s HTML', () => frameText(page, email), text => !!text?.includes('board games'));
    await until('its frame page is kept', () => keptBodies(page), kept => kept.includes(`/api/mail/messages/${email}/body`));
    await until('the email is kept', () => keptAnswers(page), kept => kept.includes(`/mail/conversations/${email}`));
    await page.goto(`${setpoint.base}/calendar`);
    await until('the Calendar', () => chips(page, '2026-10-07'), list => list.some(chip => chip.includes('Dentist')));

    // No network, cold: the email from the Inbox as last seen, its HTML, under the pill.
    await page.context().setOffline(true);
    await page.goto(`${setpoint.base}/inbox/${email}`);
    const pill = page.locator('.offline-pill');
    await until('the offline pill', () => pill.textContent(), text => !!text?.startsWith('Offline, as of '));
    assert.equal(await page.locator('.boot').count(), 0, 'the app, not the mark');
    assert.equal(await page.locator('.sign-in').count(), 0);
    await until('the email\'s HTML, offline', () => frameText(page, email), text => !!text?.includes('board games'));
    // Its measuring script runs in the kept copy, so it takes its height.
    await page.locator(`.cv-mail[data-email="${email}"] .mailframe-box:not(.measuring)`).waitFor();
    await page.locator('.list .row').first().waitFor();

    // An email never opened isn't kept.
    await page.goto(`${setpoint.base}/inbox/${unopened}`);
    await page.locator('.rd-body .view-empty.offline', {hasText: 'Not available offline'}).waitFor();

    // The Calendar, from the window.
    await page.goto(`${setpoint.base}/calendar`);
    await until('the Calendar, offline', () => chips(page, '2026-10-07'), list => list.some(chip => chip.includes('Dentist')));

    // Back online and signed out: nothing kept, so a launch with no network has only the mark and the pill.
    await page.context().setOffline(false);
    await until('back online', () => pill.count(), count => count === 0);
    await page.goto(`${setpoint.base}/settings/accounts`);
    await page.locator('.settings .set-nav .nav', {hasText: 'Sign out'}).click();
    await page.locator('.settings').getByRole('group', {name: 'Sign out of Setpoint?'}).getByRole('button', {name: /Sign out/}).click();
    await page.locator('.sign-in').waitFor();
    assert.deepEqual(await page.evaluate(() => caches.keys()), [], 'the worker\'s caches, the shell\'s too, are gone');
    await until('nothing kept', () => databases(page), names => !names.includes('setpoint-offline'));
    assert.deepEqual(await keptBodies(page), []);
    // Sign-out emptied the shell too: a launch online keeps it again.
    await page.reload();
    await page.locator('.sign-in').waitFor();
    await until('the shell is kept again', () => page.evaluate(() => caches.keys()), names => names.some(name => name.startsWith('setpoint-shell-')));
    await page.context().setOffline(true);
    await page.reload();
    await until('the mark and the pill', () => page.locator('.boot .offline-pill').textContent(), text => text === 'Can’t reach Setpoint, retryingRetry now');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a launch whose first ask is lost (a phone just woken) draws what\'s kept, asks again inside the grace and never shows the pill', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.addInitScript(() => {
      const seen: string[] = [];
      (window as unknown as {pills: string[]}).pills = seen;
      new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(node => {
        if (node instanceof HTMLElement && node.matches('.offline-pill')) seen.push(node.textContent ?? '');
      }))).observe(document, {childList: true, subtree: true});
    });
    // The page's clock is the check's: the second ask and the grace come when the check says.
    await page.clock.install();
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.list .row').first().waitFor();
    await until('the Inbox is kept', () => keptAnswers(page), kept => kept.some(key => key.startsWith('/mail/')));

    // The next launch: nothing reaches Setpoint, though the browser's network is up.
    let lost = true;
    await page.route(/\/api\/(me|events)/, route => (lost ? route.abort('connectionrefused') : route.continue()));
    await pauseClock(page);
    const asked = page.waitForRequest(request => request.url().endsWith('/api/me'));
    await page.goto(`${setpoint.base}/inbox`);
    await asked;
    await page.locator('.list .row').first().waitFor();
    assert.equal(await page.locator('.boot').count(), 0, 'the app, not the mark');

    // A second later it asks again, and Setpoint answers: the stream opens at once.
    lost = false;
    const answered = page.waitForResponse(response => response.url().endsWith('/api/me') && response.ok());
    const stream = page.waitForResponse(response => response.url().includes('/api/events') && response.ok());
    await page.clock.runFor(1000);
    await answered;
    await stream;
    await setpoint.idle();
    // Past the grace, no pill came and nothing dims.
    await page.clock.runFor(2500);
    await setpoint.idle();
    assert.deepEqual(await page.evaluate(() => (window as unknown as {pills: string[]}).pills), []);
    assert.equal(await page.locator('.main.offline').count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('an HTML email open as the connection drops keeps the page it loaded, rather than swapping to a kept copy', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const all = await setpoint.api<AllOut>('GET', '/mail/all?limit=500');
    const email = all.days.flatMap(day => day.rows).find(row => row.from_name === 'Theo Walsh')!.thread!.ids.at(-1)!;
    const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
    try {
      database.exec('PRAGMA busy_timeout = 5000');
      database.prepare('UPDATE message_bodies SET body_html = ? WHERE message_id = ?').run('<div dir="ltr">Bring the board games and a cooler.</div>', email);
    } finally {
      database.close();
    }
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox/${email}`);
    const frame = page.locator(`.cv-mail[data-email="${email}"] iframe.mailframe`);
    await until('the email\'s HTML', () => frameText(page, email), text => !!text?.includes('board games'));
    const handle = await frame.elementHandle();

    await page.context().setOffline(true);
    await until('the offline pill', () => page.locator('.offline-pill').textContent(), text => !!text?.startsWith('Offline, as of '));
    assert.equal(await frame.getAttribute('src'), `/api/mail/messages/${email}/body?images=hide`);
    assert.equal(await handle!.evaluate(element => element.isConnected), true, 'the same frame');
    assert.equal(await page.locator('.cv-mail .view-empty.offline').count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});
