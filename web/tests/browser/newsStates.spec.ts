// News's states and search against fixtures (server/src/dev/fixtures/newsStates.ts), which reach no
// model or feed: Unsorted with the AI down and Show headlines, a stale section and a section with
// nothing new, the first run, and Search news over the archive. Offline is states.spec.ts's, as on
// every page.
import assert from 'node:assert/strict';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after} from 'node:test';
import type {NewsSectionOut} from '@setpoint/shared';
import type {Page} from 'playwright-core';
import {cleanUp, startSetpoint, test, until} from './harness.ts';
import type {Setpoint} from './harness.ts';

after(cleanUp);

const row = (page: Page, headline: string) => page.locator('.nw-list [data-story]', {hasText: headline}).first();

/** Changes the server's database as sorting would. */
function sql(setpoint: Setpoint, statements: string) {
  const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
  try {
    database.exec('PRAGMA busy_timeout = 5000');
    database.exec(statements);
  } finally {
    database.close();
  }
}

/** A story's id by its headline, as the server has it. */
async function storyId(setpoint: Setpoint, headline: string): Promise<number> {
  for (const section of ['local', 'tech', 'ai', 'general']) {
    const found = (await setpoint.api<NewsSectionOut>('GET', `/news/sections/${section}`)).stories.find(story => story.headline === headline);
    if (found) return found.id;
  }
  throw new Error(`No story "${headline}".`);
}

test('Unsorted with the AI down, AI stale, and nothing new in Tech; Show headlines lists what waits', async () => {
  const setpoint = await startSetpoint({fixtures: ['news-ai-down', 'news-stale-ai', 'news-quiet-tech'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/news`);
    const unsorted = page.locator('.nw-state.failing');
    await unsorted.waitFor();
    await row(page, 'Brush fire near the 210').waitFor();
    assert.equal(await unsorted.textContent(), '12 articles not sorted yet, Anthropic unreachable since 8:52 AM, retryingShow headlines');
    // And folded under one chip leading the empty pane's foot, with the stale section, shown under the pointer.
    const chip = page.locator('.pane.idle .pane-foot .pt-chip');
    assert.equal(await chip.textContent(), '2');
    assert.equal(await page.locator('.pt-card').count(), 0, 'folded');
    await chip.hover();
    const card = page.locator('.pane.idle .pt-card');
    await card.waitFor();
    assert.deepEqual(await card.locator('.pt-line').allTextContents(), ['12 articles not sorted yet, Anthropic unreachable since 8:52 AM, retrying', 'AI as of 7:02 AM']);
    await page.locator('.hd-title').hover();
    await until('folded again', () => card.count(), count => count === 0);

    // AI's muted line under its header, its stories still there.
    const aiLine = page.locator('.nw-sec', {hasText: 'AI'}).locator('xpath=following-sibling::*[1]');
    assert.equal(await aiLine.textContent(), 'AI as of 7:02 AM');
    await row(page, 'Anthropic releases Claude Haiku 5.5').waitFor();
    assert.equal(await page.locator('.nw-line').count(), 1, 'only the stale section has a line');

    // Tech: one line, no rows, no Upcoming.
    const tech = page.locator('.nw-sec', {hasText: 'Tech'}).locator('xpath=following-sibling::*[1]');
    assert.equal(await tech.textContent(), 'Nothing new in Tech since Mon');
    assert.equal(await page.locator('.nw-up').count(), 0);

    // Show headlines: the raw headlines with their links, newest first, at the top of the list.
    await unsorted.getByRole('button', {name: 'Show headlines'}).click();
    const raw = page.locator('.nw-raw');
    await until('the twelve headlines', () => raw.count(), count => count === 12);
    assert.equal(await page.locator('.nw-sec').first().textContent(), 'Unsorted12');
    assert.equal(await raw.first().textContent(), 'Crews contain a brush fire near the 210 at 40%Local·KTLA·3m');
    assert.equal(await raw.first().getAttribute('href'), 'https://ktla.example/news/crews-contain-a-brush-fire-near-the-210-at-40');
    assert.equal(await raw.first().getAttribute('target'), '_blank');
    await unsorted.getByRole('button', {name: 'Hide headlines'}).click();
    await raw.first().waitFor({state: 'detached'});
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('the Unsorted line goes once sorting is back, at the next `news` event; its count follows', async () => {
  const setpoint = await startSetpoint({fixtures: ['news-ai-down'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/news`);
    const unsorted = page.locator('.nw-state.failing');
    await unsorted.waitFor();
    // Four of them sorted, then a `news` event (seeing a story the user saw on Monday sends one).
    const council = await storyId(setpoint, 'Council approves a 120-unit housing project on a former parking lot');
    sql(setpoint, `UPDATE news_articles SET sorted_at = '2026-10-07T16:12:00.000Z' WHERE id IN (SELECT id FROM news_articles WHERE source_id IN (SELECT id FROM news_sources WHERE key LIKE 'fixture:%') ORDER BY id LIMIT 4)`);
    await setpoint.api('POST', '/news/seen', {story_ids: [council]});
    await until('the count follows', () => unsorted.locator('.grow').textContent(), text => text?.startsWith('8 articles not sorted yet') ?? false);
    // Sorting back: the line goes.
    sql(setpoint, 'UPDATE news_sorting SET failing_since = NULL, last_success_at = \'2026-10-07T16:12:00.000Z\'');
    await setpoint.api('POST', '/news/seen', {story_ids: [council]});
    await unsorted.waitFor({state: 'detached'});
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('the first run, sorting the last 48 hours; no recap; nothing sorted in AI yet; everything new', async () => {
  const setpoint = await startSetpoint({fixtures: ['news-first-run'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/news`);
    const line = page.locator('.nw-state.muted');
    await line.waitFor();
    await row(page, 'Brush fire near the 210').waitFor();
    assert.equal(await line.textContent(), 'Sorting the last 48 hours · 186 of 312 articles, showing what’s sorted so far');
    await page.locator('.pane.idle .nd-fresh').waitFor();
    assert.equal(await page.locator('.nd-recap').count(), 0, 'no recap');
    assert.equal(await page.locator('.nw-state.failing').count(), 0, 'articles waiting while sorting runs are no Unsorted line');
    const ai = page.locator('.nw-sec', {hasText: 'AI'}).locator('xpath=following-sibling::*[1]');
    assert.deepEqual(await ai.evaluate(element => [element.className, element.textContent]), ['nw-empty', 'Nothing sorted in AI yet']);
    assert.equal(await page.locator('.nw-list [data-story]:not(.new)').count(), 0, 'everything starts new');
    // A section's own list says the same.
    await page.locator('.hd .seg button', {hasText: 'AI'}).click();
    await page.locator('.nw-empty', {hasText: 'Nothing sorted in AI yet'}).waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Search news: the stories found replace the list, the archive too; one opens in the pane; Esc closes it, then clears the search', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/news`);
    await row(page, 'Brush fire near the 210').waitFor();
    await page.keyboard.press('Meta+f');
    await page.keyboard.type('warehouse');
    const results = page.locator('section.nw-list[aria-label="Stories found"]');
    await results.locator('.bar.muted', {hasText: '1 result'}).waitFor();
    // Mail's search header: Search, no segmented control, the field with its Esc hint.
    assert.equal(await page.locator('.hd-title').textContent(), 'Search');
    assert.equal(await page.locator('.hd .seg').count(), 0);
    await page.locator('.hd .search .kbd', {hasText: 'Esc'}).waitFor();
    assert.equal(await results.locator('.bar.muted').textContent(), '1 result·newest first');
    assert.equal(await page.locator('.nw-sec, .nw-pill').count(), 0, 'the list and its headers are replaced');
    const found = results.locator('[data-story]');
    assert.equal(await found.count(), 1);
    assert.deepEqual(await found.first().locator('.side .nw-meta').allTextContents(), ['General·ABC News +7', 'Updated 7:10 AM']);

    // A story that left the page is found too (the archive), and opens in the pane.
    await page.locator('.hd .search input').fill('tornado');
    await until('the tornado story', () => found.first().textContent(), text => text?.startsWith('Tornado outbreak across Oklahoma and Kansas') ?? false);
    await found.first().click();
    await page.locator('.pane .rd-subj', {hasText: 'Tornado outbreak across Oklahoma and Kansas'}).waitFor();
    assert.match(await found.first().getAttribute('class') ?? '', /\bopen\b/);
    // Esc closes the pane, then clears the search, and the list is back.
    await page.keyboard.press('Escape');
    await until('the pane closes', () => page.locator('section.pane:not(.idle)').count(), count => count === 0);
    assert.equal(await page.locator('.hd-title').textContent(), 'Search');
    await page.keyboard.press('Escape');
    await page.locator('.hd-title', {hasText: 'News'}).waitFor();
    await row(page, 'Brush fire near the 210').waitFor();
    assert.equal(await page.locator('.hd .search input').inputValue(), '');

    // No results: the words, removable.
    await page.keyboard.press('Meta+f');
    await page.keyboard.type('zeppelin');
    await page.locator('.no-results', {hasText: 'No stories match'}).waitFor();
    assert.equal(await page.locator('.no-results').textContent(), 'No stories matchzeppelin');
    await page.getByRole('button', {name: 'Remove zeppelin'}).click();
    await row(page, 'Brush fire near the 210').waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});
