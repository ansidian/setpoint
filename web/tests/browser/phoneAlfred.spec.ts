// Alfred at the iPhone size, against the fake Anthropic (fakeAlfred.ts): asked from mail search by
// its Ask Alfred row, his answer above the results and a follow-up under it. Away from search the
// conversation waits as a pill above the tab bar, which opens it in the full-screen sheet; Back folds
// it again and the pill's × closes its tab. His email rows open the phone's reader and his item rows the
// item's detail on the Agenda, whose Back (the system's too) comes back to the sheet. A reload brings
// the pill back, a chat idle for hours too: chats are kept.
// His proposal is a compact card that fits 375 px, whose Add opens the phone's editor sheet. His Jobs
// fixes show one at a time in the sheet, inside the screen, and Apply works there too. With mail
// set to Ask he pauses at 375 px, inline and in the sheet, the ask fitting; a reload brings it back.
// Ten creates asked for together are one pause in the sheet, each row and Allow and Deny fitting.
import assert from 'node:assert/strict';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after} from 'node:test';
import type {ItemsOut, JobsNavOut} from '@setpoint/shared';
import type {Locator, Page} from 'playwright-core';
import {ERRANDS_QUESTION, errandsAlfred, FAKE_ANTHROPIC_KEY, fakeAlfred, FIX_QUESTION, jobsAlfred, leaseAlfred} from './fakeAlfred.ts';
import type {AlfredTurn, Call} from './fakeAlfred.ts';
import {cleanUp, holdToast, noResultWaiting, rested, startSetpoint, test, until} from './harness.ts';
import {box, inbox} from './phoneHelpers.ts';

after(cleanUp);

const LEASE_QUESTION = 'When does my lease renewal need to be signed?';
const PROPOSE_QUESTION = 'Put signing the lease renewal on my calendar';
// Alfred's proposal, longer than a phone's line, at his own day and times (not the email's own reading).
const PROPOSED_TITLE = 'Sign the lease renewal at the Parkside Apartments leasing office';
const DENTIST_QUESTION = 'When is my dentist appointment?';

/**
 * Board 07's lease answers, and the dentist question: it lists the week's items named Dentist and
 * answers resting on the first, as an item the answer cites.
 */
function phoneAlfred(turn: AlfredTurn): Call | Call[] {
  if (turn.question === PROPOSE_QUESTION) return proposeAlfred(turn);
  if (turn.question.includes(ERRANDS_QUESTION)) return errandsAlfred(turn);
  if (turn.question.includes(FIX_QUESTION)) return jobsAlfred(turn);
  if (!/dentist/i.test(turn.question)) return leaseAlfred(turn);
  const listed = turn.results.find(result => Array.isArray(result.items)) as {items: {key: string}[]} | undefined;
  if (!listed) return {name: 'list_items', input: {from: '2026-10-07', to: '2026-10-15', query: 'Dentist'}};
  return {name: 'answer', input: {found: true, text: 'Today at 2:30 PM, at Smile Dental.', source_ids: [], item_keys: [listed.items[0]!.key], emphasis: ['2:30 PM']}};
}

/** The proposal question: searches the lease email, proposes its signing as an event, then answers. */
function proposeAlfred({results}: AlfredTurn): Call {
  const searched = results.find(result => 'searched' in result) as {results: {message_id: number; email: string}[]} | undefined;
  const lease = searched?.results.find(row => row.email.includes('Subject: Lease renewal terms'));
  if (!lease) return {name: 'search_mail', input: {query: 'lease renewal'}};
  if (!results.some(result => result.ready === true)) {
    return {name: 'propose_item', input: {message_id: lease.message_id, kind: 'event', title: PROPOSED_TITLE, date: '2026-10-29', start_time: '17:30', end_time: '18:30'}};
  }
  return {name: 'answer', input: {found: true, text: 'Here it is, the Thursday before it\'s due.', source_ids: [lease.message_id], emphasis: []}};
}

async function withAlfred(clock?: 'frozen') {
  const fake = await fakeAlfred(phoneAlfred);
  const setpoint = await startSetpoint({...(clock ? {clock} : {}), env: {SETPOINT_DEV_AI_URL: fake.url}}).catch(async (error: unknown) => {
    await fake.close();
    throw error;
  });
  await setpoint.api('PUT', '/secrets/anthropic_api_key', {value: FAKE_ANTHROPIC_KEY});
  // These checks are the pill's and the sheet's: no check-in result waits to take the pill's place.
  await noResultWaiting(setpoint);
  return {setpoint, stop: async () => {
    await setpoint.stop();
    await fake.close();
  }};
}

function asksOf(page: Page): {question: string; conversation_id?: number}[] {
  const asks: {question: string; conversation_id?: number}[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/alfred/ask') asks.push(JSON.parse(request.postData()!) as {question: string; conversation_id?: number});
  });
  return asks;
}

const pill = (page: Page) => page.locator('.alf-pill');
const sheet = (page: Page) => page.getByRole('dialog', {name: 'Alfred'});

/** Asks a question (the lease one) from search by its Ask Alfred row, and waits for the answer above the results. */
async function askFromSearch(page: Page, question = LEASE_QUESTION, answer = 'By Oct 31, 2026') {
  await page.locator('.search input').tap();
  await page.keyboard.type(question);
  await page.locator('.search-list .result').first().waitFor();
  await page.locator('.search-list .ask').tap();
  await page.locator('.search-list .answer .ans', {hasText: answer}).waitFor();
}

/**
 * The proposal card fits the screen: its day and times show whole, in no box narrower than they
 * are and inside the card, which is inside the screen. And no key hint shows on it.
 */
async function proposalFits(card: Locator, where: string) {
  const fit = await card.evaluate(element => {
    const shown = (one: Element) => one.getBoundingClientRect();
    // Whatever shows the day: its text, or a field's value.
    const day = [...element.querySelectorAll('*')].filter(one => (one instanceof HTMLInputElement ? one.value.includes('Oct 29')
      : [...one.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent!.includes('Oct 29'))));
    const cardBox = shown(element);
    return {
      days: day.length,
      clipped: day.filter(one => one.scrollWidth > one.clientWidth + 1 || shown(one).right > cardBox.right + 0.5 || shown(one).left < cardBox.left - 0.5).map(one => (one instanceof HTMLInputElement ? one.value : one.textContent)),
      right: cardBox.right,
      width: document.documentElement.clientWidth,
      hints: [...element.querySelectorAll('.kbd')].filter(one => (one as HTMLElement).offsetParent !== null).map(one => one.textContent),
    };
  });
  assert.ok(fit.days > 0, `${where}: the proposal names its day`);
  assert.deepEqual(fit.clipped, [], `${where}: the day shows whole`);
  assert.ok(fit.right <= fit.width, `${where}: the card (to ${fit.right}) is inside the screen (${fit.width})`);
  assert.deepEqual(fit.hints, [], `${where}: no key hints`);
}

test('phone Alfred: Ask Alfred in search answers in its place, a follow-up goes below, and a source opens in the reader with Back to Search', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await inbox(setpoint);
    const asks = asksOf(page);
    await askFromSearch(page);
    assert.equal(await page.locator('.search-list .ask').count(), 0, 'the Answer card stands in for Ask Alfred');
    // No keyboard rises on its own: the follow-up field waits for a tap.
    assert.notEqual(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Ask a follow-up');

    // A follow-up, below the first turn, in the same conversation.
    await page.locator('.search-list .answer input').tap();
    await page.keyboard.type('what\'s the new rent?');
    await page.keyboard.press('Enter');
    await until('the second answer', () => page.locator('.search-list .answer .ans').count(), count => count === 2);
    assert.equal(await page.locator('.search-list .answer .ans').nth(1).textContent(), '$2,140 a month, up from $2,060.');
    assert.equal(asks.length, 2);
    assert.ok(asks[1]!.conversation_id, 'the follow-up names its conversation');

    // A source opens in the phone's reader, which goes back to the search with the card.
    await page.locator('.search-list .answer .src', {hasText: 'Lease renewal terms'}).first().tap();
    await page.locator('.rd-subj', {hasText: 'Lease renewal terms'}).waitFor();
    assert.equal(await page.locator('.ph-back').textContent(), 'Search');
    await page.locator('.ph-back').tap();
    await until('back at the results', () => page.locator('.pane').count(), count => count === 0);
    await page.locator('.search-list .answer .ans', {hasText: '$2,140'}).waitFor();
    assert.equal(await pill(page).count(), 0, 'no pill while search shows him');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('phone Alfred: away from search he waits as a pill; it opens the sheet, Back folds it, an email row opens the reader, × closes him for good', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await inbox(setpoint);
    await askFromSearch(page);
    // Leaving search: the Inbox comes back with the pill above the tab bar, not the sheet.
    await page.locator('.search .search-clear').tap();
    await page.locator('.content > .list .gh').first().waitFor();
    await pill(page).waitFor();
    assert.equal(await sheet(page).count(), 0);
    const [shown, tabs] = [await box(page, '.alf-pill'), await box(page, '.ph-tabs')];
    assert.ok(shown.y + shown.height <= tabs.y, 'the pill is above the tab bar');

    // The pill opens the sheet over everything, the question shown, Back naming the page under it.
    await page.getByRole('button', {name: 'Open Alfred'}).tap();
    await sheet(page).locator('.ans', {hasText: 'By Oct 31, 2026'}).waitFor();
    assert.equal(await sheet(page).locator('.q').textContent(), LEASE_QUESTION);
    assert.equal(await sheet(page).locator('.ph-sheet-lead').textContent(), 'Inbox');
    assert.equal(await pill(page).count(), 0, 'the sheet stands in for the pill');
    // Back folds it to the pill.
    await sheet(page).locator('.ph-sheet-lead').tap();
    await until('the sheet folds', () => sheet(page).count(), count => count === 0);
    await pill(page).waitFor();

    // An email row opens the phone's reader over the sheet; the pill keeps out of the reader's way.
    // The system's Back (Safari's edge swipe) comes back to the sheet, and so does the reader's Back.
    await page.getByRole('button', {name: 'Open Alfred'}).tap();
    await sheet(page).locator('.src', {hasText: 'Lease renewal terms'}).tap();
    await page.locator('.rd-subj', {hasText: 'Lease renewal terms'}).waitFor();
    assert.equal(await sheet(page).count(), 0);
    assert.equal(await pill(page).count(), 0);
    assert.equal(await page.locator('.ph-back').textContent(), 'Alfred');
    await page.goBack();
    await sheet(page).locator('.ans', {hasText: 'By Oct 31, 2026'}).waitFor();
    assert.equal(await page.locator('.pane').count(), 0, 'the reader closed');
    await sheet(page).locator('.src', {hasText: 'Lease renewal terms'}).tap();
    await page.locator('.rd-subj', {hasText: 'Lease renewal terms'}).waitFor();
    await page.locator('.ph-back').tap();
    await sheet(page).locator('.ans', {hasText: 'By Oct 31, 2026'}).waitFor();
    // The sheet's Back then folds it over the Inbox.
    await sheet(page).locator('.ph-sheet-lead').tap();
    await until('the sheet folds', () => sheet(page).count(), count => count === 0);
    await pill(page).waitFor();
    assert.equal(await page.locator('.pane').count(), 0);

    // × closes its tab, and a reload doesn't bring it back.
    await page.getByRole('button', {name: 'Close this chat'}).tap();
    await until('the pill goes', () => pill(page).count(), count => count === 0);
    await page.reload();
    await page.locator('.list .row').first().waitFor();
    await setpoint.idle();
    assert.equal(await pill(page).count(), 0);

    // The round button opens the sheet on an empty question; the system's Back leaves no conversation.
    await page.getByRole('button', {name: 'Ask Alfred'}).tap();
    await sheet(page).getByLabel('Ask a follow-up').waitFor();
    await page.goBack();
    await until('the sheet folds', () => sheet(page).count(), count => count === 0);
    await page.getByRole('button', {name: 'Ask Alfred'}).waitFor();
    assert.equal(await pill(page).count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('phone Alfred on the Agenda: a reload keeps the pill with no question asked, a follow-up in the sheet continues him, his item row opens its detail; hours later a reload still brings him back', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await inbox(setpoint);
    const asks = asksOf(page);
    await askFromSearch(page);
    await page.locator('.ph-tab', {hasText: 'Agenda'}).tap();
    await page.locator('.ph-agenda .pitem').first().waitFor();
    await pill(page).waitFor();

    // A reload: the pill comes back, the thread read from the server, nothing asked.
    await page.reload();
    await page.locator('.ph-agenda .pitem').first().waitFor();
    await pill(page).waitFor();
    await setpoint.idle();
    assert.equal(asks.length, 1);

    // A follow-up in the sheet continues the conversation; his item row opens the item's detail.
    await page.getByRole('button', {name: 'Open Alfred'}).tap();
    await sheet(page).locator('.ans', {hasText: 'By Oct 31, 2026'}).waitFor();
    assert.equal(await sheet(page).locator('.ph-sheet-lead').textContent(), 'Agenda');
    await sheet(page).getByLabel('Ask a follow-up').tap();
    await page.keyboard.type(DENTIST_QUESTION);
    await page.keyboard.press('Enter');
    await sheet(page).locator('.ans', {hasText: 'Today at 2:30 PM'}).waitFor();
    assert.deepEqual(await sheet(page).locator('.q').allTextContents(), [LEASE_QUESTION, DENTIST_QUESTION]);
    assert.ok(asks[1]!.conversation_id, 'the follow-up names its conversation');
    await sheet(page).locator('.src.item', {hasText: 'Dentist'}).tap();
    await page.locator('.ph-detail .fd-title', {hasText: 'Dentist'}).waitFor();
    assert.equal(await sheet(page).count(), 0);
    assert.equal(await pill(page).count(), 0, 'the pill keeps out of the detail\'s way');
    assert.match(new URL(page.url()).pathname, /^\/calendar\/item\//);
    // The system's Back comes back to the sheet over the Agenda.
    await page.goBack();
    await sheet(page).locator('.ans', {hasText: 'Today at 2:30 PM'}).waitFor();
    assert.equal(await page.locator('.ph-detail').count(), 0);

    // Chats are kept: last touched five hours ago, as the server's clock now reads it, a reload still brings it back.
    const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
    database.prepare('UPDATE alfred_conversations SET touched_at = ?').run(new Date(Date.parse(String((database.prepare('SELECT max(touched_at) AS touched_at FROM alfred_conversations').get() as {touched_at: string}).touched_at)) - 5 * 60 * 60_000).toISOString());
    database.close();
    await page.reload();
    // The sheet's own entry was showing, so the sheet comes back over the Agenda, with the chat.
    await sheet(page).locator('.ans', {hasText: 'Today at 2:30 PM'}).waitFor();
    assert.notEqual(await page.evaluate(() => localStorage.getItem('alfred.tab')), null, 'this device keeps it selected');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

/** His ask fits the screen: its line inside its box, Allow and Deny whole beside it, the box inside the screen. */
async function askFits(asks: Locator, where: string) {
  const fit = await asks.evaluate(element => {
    const shown = (one: Element) => one.getBoundingClientRect();
    const box = shown(element);
    const line = shown(element.querySelector('.pause-line')!);
    const buttons = [...element.querySelectorAll('button')];
    return {
      line: line.right <= box.right + 0.5 && line.left >= box.left - 0.5,
      buttons: buttons.map(one => ({text: one.textContent, whole: one.scrollWidth <= one.clientWidth + 1 && shown(one).right <= box.right + 0.5 && shown(one).left >= line.right - 0.5})),
      right: box.right,
      width: document.documentElement.clientWidth,
    };
  });
  assert.ok(fit.line, `${where}: the line is inside its box`);
  assert.deepEqual(fit.buttons, [{text: 'Allow', whole: true}, {text: 'Deny', whole: true}], `${where}: Allow and Deny show whole beside the line`);
  assert.ok(fit.right <= fit.width, `${where}: the ask (to ${fit.right}) is inside the screen (${fit.width})`);
}

test('phone Alfred with Create events and tasks on Ask: ten asked for together are one pause in his sheet, every row and Allow and Deny under them inside 375 px; Deny proposes all ten', async () => {
  const {setpoint, stop} = await withAlfred('frozen');
  try {
    await setpoint.api('PATCH', '/settings', {alfred: {permissions: {create_items: 'ask'}}});
    const page = await inbox(setpoint);
    await page.getByRole('button', {name: 'Ask Alfred'}).tap();
    await sheet(page).getByLabel('Ask a follow-up').fill(ERRANDS_QUESTION);
    await sheet(page).getByLabel('Ask a follow-up').press('Enter');
    const asks = sheet(page).getByRole('group', {name: 'Alfred asks'});
    await asks.getByText('Create events and tasks').waitFor();
    assert.equal(await asks.getByRole('checkbox').count(), 10);
    const fits = await rested(() => asks.evaluate(group => {
      const width = document.documentElement.clientWidth;
      const card = group.getBoundingClientRect();
      const rows = [...group.querySelectorAll('[role="checkbox"]')].map(row => ({right: row.getBoundingClientRect().right, bottom: row.getBoundingClientRect().bottom, whole: row.scrollWidth <= row.clientWidth}));
      const buttons = [...group.querySelectorAll('.pause-acts button')].map(button => button.getBoundingClientRect());
      return {width, card: card.right, rows, buttons: buttons.map(at => ({top: at.top, right: at.right}))};
    }));
    assert.ok(fits.card <= fits.width, `the pause (to ${fits.card}) is inside the screen (${fits.width})`);
    for (const row of fits.rows) assert.ok(row.right <= fits.card && row.whole, 'each row is whole inside the pause');
    for (const button of fits.buttons) assert.ok(button.top >= fits.rows.at(-1)!.bottom && button.right <= fits.card, 'Allow and Deny sit under the list, inside it');

    await asks.getByRole('button', {name: 'Deny'}).tap();
    await sheet(page).locator('.ans', {hasText: 'Your errands are in.'}).waitFor();
    // His words come before the proposals under them: read once the last has come.
    const proposals = sheet(page).getByRole('region', {name: /^Proposal: /});
    await proposals.nth(9).waitFor();
    assert.equal(await proposals.count(), 10, 'all ten proposed');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('phone Alfred with mail set to Ask: he pauses at his search, the ask fitting 375 px; a reload brings it back in his sheet, and Allow there carries him on to his answer', async () => {
  // The clock is frozen, so the ask's deadline never comes.
  const {setpoint, stop} = await withAlfred('frozen');
  try {
    await setpoint.api('PATCH', '/settings', {alfred: {permissions: {read_mail: 'ask'}}});
    const page = await inbox(setpoint);
    await page.locator('.search input').tap();
    await page.keyboard.type(LEASE_QUESTION);
    await page.locator('.search-list .result').first().waitFor();
    await page.locator('.search-list .ask').tap();
    const inline = page.locator('.search-list').getByRole('group', {name: 'Alfred asks'});
    await inline.getByText('Search your mail for “lease renewal”').waitFor();
    await rested(() => askFits(inline, 'inline in search'));

    // A reload: the pill comes back, and his sheet opens on the ask, with Stop.
    await page.reload();
    await pill(page).waitFor();
    await page.getByRole('button', {name: 'Open Alfred'}).tap();
    const asks = sheet(page).getByRole('group', {name: 'Alfred asks'});
    await asks.getByText('Search your mail for “lease renewal”').waitFor();
    await sheet(page).getByRole('button', {name: 'Stop'}).waitFor();
    await rested(() => askFits(asks, 'in his sheet'));
    await asks.getByRole('button', {name: 'Allow'}).tap();
    // He reads the email he found, which asks again.
    await asks.getByText(/^Read .+’s email$/).waitFor();
    await asks.getByRole('button', {name: 'Allow'}).tap();
    await sheet(page).locator('.ans', {hasText: 'By Oct 31, 2026'}).waitFor();
    assert.equal(await asks.count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('phone Alfred\'s proposal: a chip that fits 375 px, inline and in his sheet; Edit opens the editor sheet on his draft, and Create makes it with Undo', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await inbox(setpoint);
    await page.setViewportSize({width: 375, height: 812});
    await askFromSearch(page, PROPOSE_QUESTION, 'the Thursday before');
    const inline = page.locator('.search-list .answer').locator('[aria-label="Proposal: add to calendar"]');
    await inline.waitFor();
    await rested(() => proposalFits(inline, 'inline in search'));

    // In his sheet too.
    await page.locator('.search .search-clear').tap();
    await page.getByRole('button', {name: 'Open Alfred'}).tap();
    const card = sheet(page).locator('[aria-label="Proposal: add to calendar"]');
    await card.waitFor();
    await rested(() => proposalFits(card, 'in his sheet'));
    assert.equal(await card.locator('.chip-what').textContent(), PROPOSED_TITLE);

    // Edit opens the editor sheet on his draft: his title, day and times.
    await card.getByRole('button', {name: 'Edit'}).tap();
    const editor = page.getByRole('dialog', {name: 'New event'});
    await editor.waitFor();
    assert.equal(await editor.getByLabel('Describe the event').inputValue(), PROPOSED_TITLE);
    assert.equal(await editor.getByLabel('Date', {exact: true}).inputValue(), '2026-10-29');
    assert.equal(await editor.getByLabel('Start', {exact: true}).inputValue(), '17:30');
    assert.equal(await editor.getByLabel('End', {exact: true}).inputValue(), '18:30');
    assert.equal(await editor.locator('.kbd:visible').count(), 0, 'no key hints in the sheet');

    // Create makes it, says so with Undo, and leaves his answer under it.
    await editor.getByRole('button', {name: 'Create'}).tap();
    await editor.waitFor({state: 'detached'});
    const toast = await holdToast(page);
    await toast.getByText(`Created ${PROPOSED_TITLE}`).waitFor();
    const made = async () => (await setpoint.api<ItemsOut>('GET', '/items?from=2026-10-29&to=2026-10-30')).items.filter(item => item.title === PROPOSED_TITLE);
    const [item] = await until('the event made', made, list => list.length === 1);
    assert.equal(item!.all_day, false);
    await sheet(page).locator('.ans', {hasText: 'the Thursday before'}).waitFor();
    // Undo deletes it again.
    await toast.getByRole('button', {name: 'Undo'}).tap();
    await until('the event undone', made, list => list.length === 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('phone Alfred: his Jobs fixes show one at a time in the sheet, inside the screen, and Apply runs there', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await inbox(setpoint);
    const waiting = async () => (await setpoint.api<JobsNavOut>('GET', '/jobs/nav')).needs_you;
    await page.getByRole('button', {name: 'Ask Alfred'}).tap();
    await sheet(page).getByLabel('Ask a follow-up').fill(FIX_QUESTION);
    await sheet(page).getByLabel('Ask a follow-up').press('Enter');
    const fix = sheet(page).getByRole('region', {name: 'Proposal: fix 1 of 2'});
    await fix.waitFor();
    const fits = await rested(() => fix.evaluate(element => ({right: element.getBoundingClientRect().right, width: document.documentElement.clientWidth})));
    assert.ok(fits.right <= fits.width, `the fix (to ${fits.right}) is inside the screen (${fits.width})`);
    await fix.getByRole('button', {name: 'Apply'}).tap();
    await sheet(page).getByRole('region', {name: 'Proposal: fix 2 of 2'}).waitFor();
    await until('Needs you after Apply', waiting, count => count === 2);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});
