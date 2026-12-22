// A page open across a release (api/release.ts, sw.ts): the server moves to another build of the web
// app, the worker still keeping the old one. The page says Setpoint updated, a plain refresh
// still draws the old one, and Reload lands on the new one. A page left in the background moves by
// itself. When it does which is the table's (release.test.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {after} from 'node:test';
import type {Page} from 'playwright-core';
import {cleanUp, startSetpoint, test, until, WEB_DIST} from './harness.ts';

after(cleanUp);

const NEXT = 'feedfacefeedface';
const build = (page: Page) => page.evaluate(() => document.querySelector<HTMLMetaElement>('meta[name="setpoint-build"]')?.content ?? null);

/** Setpoint serving a copy of the built web app, and `release`, which moves the copy to another build. */
async function releasable() {
  const webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'setpoint-web-'));
  fs.cpSync(WEB_DIST, webDir, {recursive: true});
  const setpoint = await startSetpoint({env: {SETPOINT_WEB_DIR: webDir}});
  const first = /setpoint-build" content="([0-9a-f]+)"/.exec(fs.readFileSync(path.join(webDir, 'index.html'), 'utf8'))![1]!;
  return {
    setpoint, first,
    release() {
      for (const name of ['index.html', 'sw.js']) {
        const file = path.join(webDir, name);
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(first, NEXT));
      }
    },
    async stop() {
      await setpoint.stop();
      fs.rmSync(webDir, {recursive: true, force: true});
    },
  };
}

/** The Inbox, drawn by the worker from the build it keeps. */
async function openKept(page: Page, base: string) {
  await page.goto(`${base}/inbox`);
  await until('the worker is active', () => page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/'))?.active?.state ?? null), state => state === 'activated');
  await page.reload();
  assert.equal(await page.evaluate(() => navigator.serviceWorker.controller !== null), true);
}

/** The page put in the background or shown again; shown, it opens a fresh live stream. */
const show = (page: Page, state: 'hidden' | 'visible') => page.evaluate(value => {
  Object.defineProperty(document, 'visibilityState', {value, configurable: true});
  document.dispatchEvent(new Event('visibilitychange'));
}, state);

test('released while the page is open, it says Setpoint updated, also after a refresh drawn from the kept build, and Reload lands on the new one', async () => {
  const {setpoint, first, release, stop} = await releasable();
  try {
    const page = await setpoint.page('target', {worker: true});
    await openKept(page, setpoint.base);
    const line = page.locator('.release-line, .release-row');
    assert.equal(await line.count(), 0);

    release();
    await show(page, 'visible');
    await line.waitFor();
    assert.equal(await build(page), first);

    // The worker still answers with the build it keeps.
    await page.reload();
    assert.equal(await build(page), first);
    await line.waitFor();

    await line.getByRole('button').click();
    await until('the new build', () => build(page).catch(() => null), now => now === NEXT);
    await page.locator('.list .row').first().waitFor();
    assert.equal(await line.count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('released while the page is in the background, it moves to the new build by itself, but not with a draft open', async () => {
  const {setpoint, first, release, stop} = await releasable();
  try {
    const page = await setpoint.page('target', {worker: true});
    await page.clock.install();
    await openKept(page, setpoint.base);
    release();
    await show(page, 'visible');
    const line = page.locator('.release-line, .release-row');
    await line.waitFor();

    await page.keyboard.press('c');
    await page.locator('.composer').first().waitFor();
    await show(page, 'hidden');
    await page.clock.fastForward(61_000);
    assert.equal(await line.getByRole('button').isEnabled(), true, 'it still offers');
    assert.equal(await build(page), first);

    await show(page, 'visible');
    await page.keyboard.press('Escape');
    await until('the draft is closed', () => page.locator('.composer').count(), count => count === 0);
    // A toast from closing it runs out.
    await page.clock.fastForward(10_000);
    await until('no toast', () => page.locator('.toast').count(), count => count === 0);
    await show(page, 'hidden');
    await page.clock.fastForward(61_000);
    await until('the new build', () => build(page).catch(() => null), now => now === NEXT);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});
