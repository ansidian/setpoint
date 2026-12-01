// A check-in the user asks Alfred for, and its result said on every page, against the fake Anthropic
// (fakeAlfred.ts) on the seed (which has one result waiting: Contoso Coffee's) with the server's clock
// held. The desktop: asked on Alfred's page, its card in his answer; the band in the frame above the
// cards on every page from the first paint, covering and clipping nothing; one coming due counted on every open page and
// in the sidebar without a reload; Open conversation opening its chat; Done, on one device and gone
// on another. The phone: the card where the pill was, above the tab bar, the list's last row clear
// of it, Open conversation and Done.
import assert from 'node:assert/strict';
import {after} from 'node:test';
import type {CheckInsOut} from '@setpoint/shared';
import {SEED_NOW} from '@setpoint/shared';
import type {Locator, Page} from 'playwright-core';
import {FAKE_ANTHROPIC_KEY, fakeAlfred} from './fakeAlfred.ts';
import type {AlfredTurn, Call} from './fakeAlfred.ts';
import {cleanUp, rested, startSetpoint, test, until} from './harness.ts';

after(cleanUp);

const ASKED = 'Remind me if Parkside hasn’t confirmed the renewal by Friday';

/** Asked for a check-in, he sets one up for Friday and says so; a run reports; anything else is noted. */
function checkInAlfred({question, results}: AlfredTurn): Call {
  if (question.includes('Check-in. The user asked')) return {name: 'answer', input: {found: true, text: 'Parkside hasn’t confirmed it. Nothing new since Sep 30.', source_ids: []}};
  const asked = question.split('The user\'s question: ').at(-1)!.trim();
  if (asked === ASKED) {
    const set = results.find(result => 'ready' in result || 'error' in result);
    if (!set) return {name: 'set_check_in', input: {owner_instruction: ASKED, what: 'Has Parkside confirmed the signed renewal?', title: 'Parkside’s confirmation', date: '2026-10-09', note: 'Sign by Oct 31.'}};
    return {name: 'answer', input: {found: true, text: set.ready ? 'I’ll check Fri at 9:00 AM whether Parkside has confirmed it.' : String(set.error), source_ids: [], name: 'Parkside · renewal'}};
  }
  return {name: 'answer', input: {found: true, text: `Noted: ${asked}`, source_ids: [], name: 'A new chat'}};
}

async function withAlfred() {
  const fake = await fakeAlfred(checkInAlfred);
  const setpoint = await startSetpoint({clock: 'frozen', env: {SETPOINT_DEV_AI_URL: fake.url}}).catch(async (error: unknown) => {
    await fake.close();
    throw error;
  });
  await setpoint.api('PUT', '/secrets/anthropic_api_key', {value: FAKE_ANTHROPIC_KEY});
  return {setpoint, stop: async () => {
    await setpoint.stop();
    await fake.close();
  }};
}

const band = (page: Page) => page.getByRole('region', {name: 'Check-in ready to read'});
/** A box once nothing is moving (the band folds in). */
const box = (locator: Locator) => rested(async () => (await locator.boundingBox())!);

/** The band sits between the header and the cards, inside the frame, its buttons whole, over nothing. */
async function bandFits(page: Page, where: string) {
  const [header, shown, content] = [await box(page.locator('.main > .hd')), await box(band(page)), await box(page.locator('.main > .content'))];
  const main = await box(page.locator('.main'));
  assert.ok(shown.y >= header.y + header.height - 0.5, `${where}: the band starts under the header`);
  assert.ok(shown.y + shown.height <= content.y + 0.5, `${where}: the cards start under the band`);
  assert.ok(shown.x >= main.x && shown.x + shown.width <= main.x + main.width + 0.5, `${where}: the band is inside the frame`);
  for (const button of await band(page).getByRole('button').all()) {
    const b = await box(button);
    assert.ok(b.x >= shown.x && b.x + b.width <= shown.x + shown.width && b.y >= shown.y && b.y + b.height <= shown.y + shown.height, `${where}: ${await button.textContent()} is whole`);
  }
}

test('the desktop: asked for, a check-in\'s card in his answer; a result waiting is a band above the cards on every page, counted as one comes due, opened, then Done, gone on another device too', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await setpoint.page({width: 1677, height: 1050});
    await page.goto(`${setpoint.base}/inbox`);
    // Loaded with the launch, it's there as the page first shows, not pushing it down after.
    await page.locator('.list .row').first().waitFor();
    assert.equal(await band(page).count(), 1, 'the band is there from the first paint');
    const waiting = (await setpoint.api<CheckInsOut>('GET', '/alfred/check-ins')).ready[0]!;
    assert.match(await band(page).textContent() ?? '', new RegExp(`^Check-in · “${waiting.asked}” · `));
    await bandFits(page, 'Inbox');
    const count = page.locator('aside.sb .nav.sub', {hasText: 'Check-ins'}).locator('.cnt');
    assert.equal(await count.textContent(), '1');
    for (const [name, path] of [['Calendar', '/calendar'], ['News', '/news'], ['Jobs', '/jobs']]) {
      await page.goto(`${setpoint.base}${path}`);
      await band(page).waitFor();
      await page.locator('.main > .content > *').first().waitFor();
      await bandFits(page, name!);
    }

    // Asked on Alfred's page: set up with his answer, its card saying what he'll check and when.
    await page.goto(`${setpoint.base}/alfred/check-ins`);
    await page.locator('aside.sb .nav.sub', {hasText: 'Chats'}).click();
    await page.getByLabel('Ask Alfred').fill(ASKED);
    await page.keyboard.press('Enter');
    const card = page.locator('.pane.alf-pane').getByRole('region', {name: 'Check-in', exact: true});
    await card.locator('.card-sub', {hasText: 'Waiting'}).waitFor();
    assert.equal(await card.locator('.chip-what').textContent(), 'Has Parkside confirmed the signed renewal?');
    assert.equal(await card.locator('.chip-when').textContent(), 'Fri 9:00 AM');
    await bandFits(page, 'Alfred');

    // Another device, on News.
    const other = await setpoint.page({width: 1677, height: 1050});
    await other.goto(`${setpoint.base}/news`);
    await band(other).waitFor();

    // It comes due (the server's clock holds at the seed's moment): counted on both, and in the sidebar, without a reload.
    const parkside = (await setpoint.api<CheckInsOut>('GET', '/alfred/check-ins')).upcoming.find(one => one.asked === ASKED)!;
    await setpoint.api('PATCH', `/alfred/check-ins/${parkside.check_in_id}`, {due_at: SEED_NOW});
    await band(page).locator('.ci-n', {hasText: '1 of 2'}).waitFor({timeout: 10_000});
    await band(other).locator('.ci-n', {hasText: '1 of 2'}).waitFor({timeout: 10_000});
    await count.filter({hasText: '2'}).waitFor();
    await card.locator('.card-sub', {hasText: 'Ready to read'}).waitFor();

    // Open conversation on the oldest: its chat, which reads it; the band moves on to Parkside's.
    await band(page).getByRole('button', {name: 'Open conversation'}).click();
    await page.locator('.pane.alf-pane .rd-subj', {hasText: waiting.run!.name}).waitFor();
    await band(page).locator('.ci-l1', {hasText: ASKED}).waitFor();
    assert.equal(await band(page).locator('.ci-n').count(), 0);
    assert.equal(await band(page).locator('.ci-l2').textContent(), 'Parkside hasn’t confirmed it. Nothing new since Sep 30.');
    await band(other).locator('.ci-l1', {hasText: ASKED}).waitFor();

    // Done: gone here and on the other device, the cards back under the header, the sidebar's count gone.
    await band(page).getByRole('button', {name: 'Done'}).click();
    await until('the band goes', () => band(page).count(), shown => shown === 0);
    await until('and on the other device', () => band(other).count(), shown => shown === 0);
    await until('the count goes', () => count.count(), shown => shown === 0);
    const [header, content] = [await box(other.locator('.main > .hd')), await box(other.locator('.main > .content'))];
    assert.ok(content.y - (header.y + header.height) < 1, 'the cards are back under the header');
    assert.equal((await setpoint.api<CheckInsOut>('GET', '/alfred/check-ins')).ready.length, 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('the phone: a result waiting is the card where the pill was, above the tab bar and clear of the list\'s last row; Open conversation, then Done on the next', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    // Two waiting: the seed's, and Parkside's run now.
    // The answer streams as events, not JSON: once the stream has ended, it's set up.
    await setpoint.api('POST', '/alfred/ask', {question: ASKED}).catch(() => {});
    const parkside = (await setpoint.api<CheckInsOut>('GET', '/alfred/check-ins')).upcoming.find(one => one.asked === ASKED)!;
    await setpoint.api('PATCH', `/alfred/check-ins/${parkside.check_in_id}`, {due_at: SEED_NOW});
    await until('it ran', async () => (await setpoint.api<CheckInsOut>('GET', '/alfred/check-ins')).ready.length, ready => ready === 2, 10_000);

    const page = await setpoint.page('iphone');
    await page.goto(`${setpoint.base}/inbox`);
    const card = band(page);
    await card.waitFor();
    assert.equal(await card.locator('.ci-n').textContent(), '1 of 2');
    assert.equal(await page.locator('.alf-fab, .alf-pill').count(), 0, 'the pill grew into the card');
    const [shown, tabs] = [await box(card), await box(page.locator('.ph-tabs'))];
    assert.ok(shown.y + shown.height <= tabs.y + 0.5, 'above the tab bar');
    assert.ok(shown.x >= 11.5 && shown.x + shown.width <= 390 - 11.5, '12 px from the sides');
    // The time said stays whole on its line.
    const when = await box(card.locator('.ci-when'));
    assert.ok(when.height < 20, 'the time isn\'t broken across lines');
    // The list scrolls its last row clear of the card.
    const list = page.locator('.list').first();
    await list.evaluate(element => element.scrollTo({top: element.scrollHeight}));
    const last = await box(list.locator('.row').last());
    assert.ok(last.y + last.height <= shown.y + 0.5, 'the last row clears the card');
    // On the other tabs too.
    for (const tab of ['Agenda', 'News', 'Alfred']) {
      await page.locator('.ph-tab', {hasText: tab}).tap();
      await card.waitFor();
    }

    await card.getByRole('button', {name: 'Open conversation'}).tap();
    const chat = page.getByRole('dialog').filter({has: page.locator('.alf-ran')});
    await chat.waitFor();
    assert.equal(await card.count(), 0, 'not over a chat open full screen');
    await chat.locator('.ph-sheet-lead').tap();
    await card.waitFor();
    assert.equal(await card.locator('.ci-n').count(), 0);
    await card.getByRole('button', {name: 'Done'}).tap();
    await until('the card goes', () => card.count(), shown => shown === 0);
    assert.equal((await setpoint.api<CheckInsOut>('GET', '/alfred/check-ins')).ready.length, 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});
