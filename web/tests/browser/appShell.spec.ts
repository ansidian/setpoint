// The service worker's app shell (src/sw.ts): after one launch Setpoint opens with no network,
// drawing its frame and the offline state. Signing out leaves none of its caches behind, and the
// next launch keeps the shell again.
import assert from 'node:assert/strict';
import {after} from 'node:test';
import type {Page} from 'playwright-core';
import {cleanUp, startSetpoint, test, until} from './harness.ts';

after(cleanUp);

const workerState = (page: Page) => page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/'))?.active?.state ?? null);
const cacheNames = (page: Page) => page.evaluate(() => caches.keys());

test('after one launch, Setpoint opens with no network to its frame and the offline pill, and signing out deletes the worker\'s caches until the next launch', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target', {worker: true});
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.list .row').first().waitFor();
    // Installed, so the shell is kept.
    await until('the worker is active', () => workerState(page), state => state === 'activated');
    assert.equal((await cacheNames(page)).filter(name => name.startsWith('setpoint-shell-')).length, 1);

    // No network: the page comes from the worker, and /api/me can't be reached.
    await page.context().setOffline(true);
    await page.reload();
    const pill = page.locator('.boot .offline-pill');
    await pill.waitFor();
    assert.equal(await pill.textContent(), 'Can’t reach Setpoint, retryingRetry now');
    await page.locator('.boot svg.mark').waitFor();
    assert.equal(await page.evaluate(() => navigator.serviceWorker.controller !== null), true, 'the worker drew it');
    assert.equal(await page.locator('.sign-in').count(), 0);

    // Back online, the app; signing out, the sign-in card and no caches.
    await page.context().setOffline(false);
    await page.locator('.list .row').first().waitFor();
    await page.goto(`${setpoint.base}/settings/accounts`);
    await page.locator('.settings .set-nav .nav', {hasText: 'Sign out'}).click();
    await page.locator('.settings').getByRole('group', {name: 'Sign out of Setpoint?'}).getByRole('button', {name: /Sign out/}).click();
    await page.locator('.sign-in').waitFor();
    assert.deepEqual(await cacheNames(page), []);
    // The next launch fills the shell again, for the launch after it.
    await page.reload();
    await page.locator('.sign-in').waitFor();
    await until('the shell is kept again', () => cacheNames(page), names => names.length === 1 && names[0]!.startsWith('setpoint-shell-'));
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});
