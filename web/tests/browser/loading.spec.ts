// Loading in the browser (DESIGN.md › Motion). Each page shows its skeleton while its data is held at
// the server's door, never a false empty. A load that fails says so in place with Try again.
// Setpoint starting shows its mark. The reader and the story pane draw their heads from their rows at
// once. Search shows a skeleton, then its results. Every check holds the answer it's about, so "while
// it loads" is as long as the check needs. Then it releases the answer to see the rows replace the skeleton.
import assert from 'node:assert/strict';
import {after} from 'node:test';
import type {Page, Route} from 'playwright-core';
import {cleanUp, drawn, startSetpoint, test} from './harness.ts';

after(cleanUp);

/**
 * Holds every /api request whose path (and query) matches until the returned release is called.
 * Requests asked after it pass. Installed before the page asks.
 */
async function hold(page: Page, pattern: RegExp): Promise<() => Promise<void>> {
  const waiting: Route[] = [];
  let held = true;
  const matches = (url: URL) => url.pathname.startsWith('/api/') && pattern.test(url.pathname + url.search);
  await page.route(matches, route => {
    if (held) waiting.push(route);
    else void route.continue();
  });
  return async () => {
    held = false;
    await Promise.all(waiting.splice(0).map(route => route.continue().catch(() => {})));
  };
}

/** Goes to an address without waiting for its data (the harness's goto waits for it, which a held answer never gives). */
const visit = (page: Page, url: string) => page.mainFrame().goto(url).then(() => {});

/** Waits until a skeleton has come in after its delay. Its fade in is by eye. */
async function shown(page: Page, kind: string) {
  const found = page.locator(`[data-skeleton="${kind}"]`).first();
  await found.waitFor();
  return found;
}

test('the Inbox waits for both its answers: with the days\' held, its skeleton stays, never half a list', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    const release = await hold(page, /^\/api\/mail\/all/);
    const groups = page.waitForResponse(response => new URL(response.url()).pathname === '/api/mail/inbox');
    await visit(page, `${setpoint.base}/inbox`);
    await shown(page, 'all');
    // The Inbox's groups in and drawn.
    await drawn(page, await groups);
    assert.equal(await page.locator('.list .row, .list .gh').count(), 0);
    await release();
    await page.locator('.list .gh.day').first().waitFor();
    // The list's skeleton is gone (the sidebar's may still wait on its own answers).
    assert.equal(await page.locator('section.list [data-skeleton]').count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

// Settings' own answers: every page's (Settings loads them all as it opens).
const SETTINGS_PATHS = /^\/api\/(accounts|sources|calendars|todoist\/projects|settings|mail\/rules|mail\/trusted-domains|notifications\/status|secrets|ai|security|news\/sources)$/;
// What a page says only once it knows: each would be false of the seed while it loads.
const FALSE_EMPTIES = ['Not connected', 'Connect Todoist', 'Not set', 'No rules yet', 'None yet', '0 domains', 'Nothing in Attention', '—', 'No sources', 'No home set'];

test('Settings loading: each page draws its groups\' skeleton rows, never a default as a fact, until its answers come', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    const release = await hold(page, SETTINGS_PATHS);
    await visit(page, `${setpoint.base}/settings/calendar`);
    const main = page.locator('.settings .set-main');
    for (const name of ['Calendar', 'Tasks', 'Accounts', 'Notifications', 'Mail', 'News', 'AI', 'Security']) {
      await page.locator('.settings .set-nav').getByRole('button', {name, exact: true}).click();
      await main.locator('.set-title', {hasText: name}).waitFor();
      await shown(page, 'settings');
      const text = await main.innerText();
      for (const empty of FALSE_EMPTIES) assert.ok(!text.includes(empty), `${name} says "${empty}" while it loads`);
    }
    await release();
    await main.locator('.set-row', {hasText: 'Recovery'}).or(main.locator('.set-row', {hasText: 'left'})).first().waitFor();
    // Tasks' Todoist section once it knows Todoist is connected: its projects and default project.
    await page.locator('.settings .set-nav .nav', {hasText: 'Tasks'}).click();
    await main.locator('.set-row', {hasText: 'Default project'}).waitFor();
    // Connected is the sources' answer. The page's other answers (nothing is held now) are in and drawn too.
    await setpoint.idle();
    assert.equal(await page.locator('.settings [data-skeleton]').count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Settings opening loads every page\'s answers, so the next page shows at once', async () => {
  const setpoint = await startSetpoint({fixtures: ['mail-rules'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.list .row').first().waitFor();
    // The rules aren't among them: the Inbox has them already, for Add to rule.
    const asked = ['/api/mail/trusted-domains', '/api/mail/after-rules', '/api/security', '/api/ai', '/api/news/sources']
      .map(path => page.waitForResponse(response => new URL(response.url()).pathname === path));
    await page.keyboard.press('Meta+,');
    await page.locator('.settings .set-title', {hasText: 'Accounts'}).waitFor();
    await Promise.all(asked);
    // Mail's answers held from now on: what Settings loaded as it opened shows at once, with no skeleton.
    await hold(page, /^\/api\/mail\/(rules|after-rules|trusted-domains)$/);
    await page.locator('.settings .set-nav .nav', {hasText: 'Mail'}).click();
    await page.locator('.settings .rule').first().waitFor();
    await page.locator('.settings .dom').first().waitFor();
    await page.locator('.settings .set-empty', {hasText: 'Mark read or trash mail once it lands'}).waitFor();
    assert.equal(await page.locator('.settings [data-skeleton]').count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Calendar loading: the right pane draws skeletons, never "Nothing planned" or "No events", the grid no fake chips, and Calendars waits', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    // The month's items and the calendars held. The weather comes, so the pane's line waits only for the items.
    const release = await hold(page, /^\/api\/(items\?|calendars$)/);
    await visit(page, `${setpoint.base}/calendar`);
    await page.locator('.rpane .rp-date', {hasText: 'Wed, Oct 7'}).waitFor();
    await shown(page, 'agenda');
    assert.equal(await page.locator('.cal-filter > button').isDisabled(), true, 'Calendars waits for the calendars');
    const pane = await page.locator('.rpane').innerText();
    for (const empty of ['Nothing planned', 'No events', 'hidden']) assert.ok(!pane.includes(empty), `the pane says "${empty}" while it loads`);
    assert.equal(await page.locator('.rpane .ag-item').count(), 0);
    assert.equal(await page.locator('.cal-month :is(.ev, .tk)').count(), 0, 'no chip stands in for an event');

    await release();
    await page.locator('.rpane .ag-item', {hasText: 'Dentist'}).waitFor();
    await page.locator('.cal-filter > button:enabled').waitFor();
    // The one it held. The sidebar's others may still be waiting for their answers.
    assert.equal(await page.locator('[data-skeleton="agenda"]').count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

/** Answers every matching /api request with the server's 500 while `failing()` says so. The rest pass. */
async function failWhile(page: Page, pattern: RegExp, failing: () => boolean) {
  await page.route(url => url.pathname.startsWith('/api/') && pattern.test(url.pathname + url.search), route => (failing()
    ? route.fulfill({status: 500, json: {error: {code: 'internal', message: 'Something went wrong.'}}})
    : route.continue()));
}

test('a load that fails says so in place, and Try again loads it', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    let failing = true;
    await failWhile(page, /^\/api\/mail\/inbox$/, () => failing);
    await visit(page, `${setpoint.base}/inbox`);
    const line = page.locator('section.list .load-failed');
    await line.waitFor();
    assert.equal(await line.innerText(), 'Failed to load the Inbox, something went wrong\nTry again');
    assert.equal(await page.locator('[data-skeleton="all"]').count(), 0, 'no skeleton says it\'s still coming');
    failing = false;
    await line.getByRole('button', {name: 'Try again'}).click();
    await page.locator('.list .row').first().waitFor();
    assert.equal(await line.count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('the reader\'s body, Calendar\'s day, News and a Settings page each say in place when they couldn\'t load', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.list .row').first().waitFor();
    // Opening it would answer with the conversation too (POST …/open), so it fails as well.
    await failWhile(page, /^\/api\/(mail\/conversations\/\d+(\/open)?|items\?.*|news|ai)$/, () => true);
    await page.locator('.list .row', {hasText: 'Your recovery email was changed'}).click();
    await page.locator('.pane .load-failed', {hasText: 'Failed to load this conversation, something went wrong'}).waitFor();
    // Its head is drawn from its row all the same.
    await page.locator('.pane .rd-subj', {hasText: 'Your recovery email was changed'}).waitFor();

    await page.keyboard.press('2');
    await page.locator('.rpane .load-failed', {hasText: 'Failed to load this day, something went wrong'}).waitFor();
    assert.equal(await page.locator('[data-skeleton="agenda"]').count(), 0);

    await page.keyboard.press('3');
    await page.locator('.nw-list .load-failed', {hasText: 'Failed to load News, something went wrong'}).waitFor();

    await page.keyboard.press('Meta+,');
    await page.locator('.settings .set-nav').getByRole('button', {name: 'AI', exact: true}).click();
    await page.locator('.settings .load-failed', {hasText: 'Failed to load Settings › AI, something went wrong'}).waitFor();
    assert.equal(await page.locator('.settings [data-skeleton]').count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('the reader draws the email\'s head from its row at once, and only its body waits, a skeleton', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.list .row').first().waitFor();
    const release = await hold(page, /^\/api\/mail\/(messages|conversations)\/\d+(\/open)?$/);
    await page.locator('.list .row', {hasText: 'Your recovery email was changed'}).click();
    // At once, though the conversation itself is held: its account band, subject and actions.
    const head = page.locator('.pane .rd-head');
    await head.locator('.rd-subj', {hasText: 'Your recovery email was changed'}).waitFor();
    assert.equal(await page.locator('.pane .rd-acct .name').textContent(), 'Personal');
    assert.equal(await head.locator('.rd-acts .btn', {hasText: 'Ask about this email'}).count(), 1);
    await shown(page, 'body');
    assert.equal(await page.locator('.pane .mailtext').count(), 0);
    await release();
    await page.locator('.pane .facts-card').waitFor();
    assert.equal(await page.locator('.pane [data-skeleton]').count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('News loading: its list\'s skeleton, never "Nothing new", until the stories replace it', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    const release = await hold(page, /^\/api\/news$/);
    await visit(page, `${setpoint.base}/news`);
    await shown(page, 'news');
    assert.equal(await page.locator('.nw-list :is(.nw-lead, .nw-row, .nw-sec, .nw-empty)').count(), 0, 'no story, and no "Nothing new"');
    await release();
    await page.locator('.nw-lead').first().waitFor();
    // The list's own skeleton. The sidebar's may still be waiting for its answers.
    assert.equal(await page.locator('[data-skeleton="news"]').count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a story opens at once from its row: sections, headline and meta; its summary and sources a skeleton', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/news`);
    await page.locator('.nw-lead').first().waitFor();
    const release = await hold(page, /^\/api\/news\/stories\/\d+$/);
    const lead = page.locator('.nw-lead', {hasText: 'Brush fire near the 210'});
    const headline = await lead.locator('.hl').textContent();
    await lead.click();
    const pane = page.locator('section.pane:not(.idle)');
    await pane.locator('.rd-subj', {hasText: headline!}).waitFor();
    assert.deepEqual(await pane.locator('.st-secs .tag').allTextContents(), ['Local']);
    const meta = await pane.locator('.st-meta').textContent();
    await shown(page, 'story');
    assert.equal(await pane.locator('.st-sum').count(), 0);
    await release();
    await pane.locator('.st-sum').waitFor();
    await pane.locator('.src-row').first().waitFor();
    assert.equal(await pane.locator('[data-skeleton]').count(), 0);
    assert.equal(await pane.locator('.st-meta').textContent(), meta, 'the meta drawn from the row is the story\'s');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Setpoint starting shows its mark and clears what browsers used to keep; then the sidebar\'s Today is a skeleton until it comes', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    const releaseMe = await hold(page, /^\/api\/me$/);
    await page.addInitScript(() => {
      localStorage.setItem('setpoint.sidebar', '{"accounts":[{"label":"Personal"}]}');
      localStorage.setItem('setpoint.signedIn', '1');
    });
    await visit(page, `${setpoint.base}/inbox`);
    await page.locator('.boot.starting svg.mark').waitFor();
    assert.deepEqual(await page.evaluate(() => [localStorage.getItem('setpoint.sidebar'), localStorage.getItem('setpoint.signedIn')]), [null, null]);

    // Setpoint answers: Today waits as a skeleton.
    const release = await hold(page, /^\/api\/items\?.*$/);
    await releaseMe();
    await shown(page, 'today');
    await release();
    await page.locator('aside.sb .today-row.next').waitFor();
    // Today's items are in (nothing is held now).
    await setpoint.idle();
    assert.equal(await page.locator('aside.sb [data-skeleton]').count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a search on its way shows the results\' skeleton in the Inbox\'s place until they come', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.list .row').first().waitFor();
    const release = await hold(page, /^\/api\/search$/);
    const inbox = page.locator('section.list[aria-label="Inbox"]');
    await page.keyboard.press('/');
    await page.keyboard.type('northwind');
    // Once it's taken a moment: the results' skeleton.
    const sk = page.locator('[data-skeleton="search"]');
    await sk.waitFor();
    assert.equal(await inbox.count(), 0);
    await release();
    await page.locator('section.search-list .arow.result').first().waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});
