// Alfred's page against the fake Anthropic (fakeAlfred.ts), on the seed's chats and check-ins:
// Chats listed and a chat continued there; archive and unarchive, a delete's Undo and search across
// Archived; the window stepping aside on the page and back on the chat last read, opened as a tab
// that Chats then marks, and `5` and All chats going back to the page as it was left, no chat opened for the window's tab and no caret placed; the window put
// away by its × staying away across a reload, its tab still open; the same tabs on two devices, ⌘K
// opening them and a close on one reaching the other; a check-in running at its time and showing in
// Ready to read; a seeded reminder in its editor and arriving with no run; "remind me to…" set as a
// reminder from his task proposal, in its place in the chat and under Upcoming, with no task; one asked "only if it's not done" naming its task, on hold once it's ticked and
// skipped at its time with no run; ⌘F and `/` on the page with the shell's keys and dim (⌘F searching the chats, or the
// open chat, Esc ending find before it leaves the chat, Check-ins leaving ⌘F to the browser); the
// row cursor's keys; the phone's Alfred tab, a chat row there swiping for Archive and Delete; and
// a row set to Ask pausing him at his search for Allow or Deny, the chat kept and marked in Chats
// from then, after a reload and on another screen, either one's Allow ending it on both; and with
// Create events and tasks on Always allow, "add dentist Tuesday at 3" put on the calendar by him,
// its line under his answer, and Undo taking it off; and with Complete tasks on Always allow, "mark
// pay rent done" completed by him, its line opening the task, and Undo reopening it; and with Mark
// done on Always allow, "mark the Northwind email done" taking it out of the Inbox, and Undo bringing it back;
// and with Trash on Ask, "move the Northwind email to Trash" pausing him with its line, Allow moving it
// to Trash at its provider, and Undo bringing it back out. And his window and a new message's,
// folded, ending left of Calendar's right pane so its editor's Create can be pressed.
// Settings › Alfred is settings.spec.ts's.
import assert from 'node:assert/strict';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after} from 'node:test';
import type {ChatsOut, CheckInsOut, ItemsOut, MailCountsOut} from '@setpoint/shared';
import {SEED_NOW} from '@setpoint/shared';
import type {Page} from 'playwright-core';
import {ERRANDS, ERRANDS_QUESTION, errandsAlfred, FAKE_ANTHROPIC_KEY, fakeAlfred} from './fakeAlfred.ts';
import type {AlfredTurn, Call} from './fakeAlfred.ts';
import {cleanUp, drawn, holdToast, noResultWaiting, rested, startSetpoint, test, until} from './harness.ts';
import {swipe} from './phoneHelpers.ts';

after(cleanUp);

const PLUMBER = 'remind me to call the plumber Tuesday at 3';
const DENTIST = 'when is my dentist appointment?';
const PARKSIDE = 'what has Parkside written?';
const ADD_DENTIST = 'add dentist Tuesday at 3';
const RENT_DONE = 'mark pay rent done';
const NORTHWIND_DONE = 'mark the Northwind email done';
const NORTHWIND_TRASH = 'move the Northwind email to Trash';
const NORTHWIND = 'Interview availability for Software Engineer I';
// The seeded Pay rent's key, read by the check that completes it.
let rentKey = '';
const DENTIST_CHOICES = ['Dentist · Tue Oct 13, 3:00 PM', 'Dentist cleaning · Thu Oct 15, 10:00 AM'];

/**
 * Parkside: a search of the mail, then what it found, or that the search was denied. Any question: an answer naming it; "remind me to…": a task proposal; the dentist: which of two
 * events, as choices; a check-in's run: what it found.
 */
function pageAlfred({question, results}: AlfredTurn): Call | Call[] {
  if (question.includes('Check-in. The user asked')) return {name: 'answer', input: {found: true, text: 'Parkside hasn’t confirmed it yet. Nothing new since Sep 30.', source_ids: []}};
  const asked = question.split('The user\'s question: ').at(-1)!.trim();
  if (asked === PLUMBER) {
    if (!results.some(result => 'ready' in result)) return {name: 'propose_item', input: {kind: 'task', title: 'Call the plumber', date: '2026-10-13', start_time: '15:00'}};
    return {name: 'answer', input: {found: true, text: 'I\'ve set up a task for you to review: Call the plumber, Tue Oct 13 at 3:00 PM.', source_ids: [], name: 'Plumber'}};
  }
  if (asked === PARKSIDE) {
    if (results.some(result => typeof result.error === 'string' && result.error.includes('denied'))) return {name: 'answer', input: {found: true, text: 'I didn’t search your mail, because you denied it.', source_ids: [], name: 'Parkside'}};
    if (results.some(result => 'searched' in result)) return {name: 'answer', input: {found: true, text: 'Parkside wrote about the lease renewal.', source_ids: [], name: 'Parkside'}};
    return {name: 'search_mail', input: {query: 'parkside'}};
  }
  if (asked === ADD_DENTIST) {
    if (!results.some(result => 'done' in result)) return {name: 'propose_item', input: {kind: 'event', title: 'Dentist', date: '2026-10-13', start_time: '15:00', end_time: '16:00'}};
    return {name: 'answer', input: {found: true, text: 'I added Dentist for Tue, Oct 13 at 3:00 PM.', source_ids: [], name: 'Dentist'}};
  }
  if (asked === ERRANDS_QUESTION) return errandsAlfred({question, results});
  if (asked === RENT_DONE) {
    if (!results.some(result => 'done' in result)) return {name: 'complete_task', input: {key: rentKey}};
    return {name: 'answer', input: {found: true, text: 'I marked Pay rent done.', source_ids: [], name: 'Rent'}};
  }
  if (asked === NORTHWIND_DONE) {
    if (results.some(result => 'done' in result)) return {name: 'answer', input: {found: true, text: 'I marked the Northwind email done.', source_ids: [], name: 'Northwind'}};
    const searched = results.find(result => 'searched' in result) as {results: {message_id: number; email: string}[]} | undefined;
    if (!searched) return {name: 'search_mail', input: {query: 'northwind'}};
    const found = searched.results.find(one => one.email.includes(`Subject: ${NORTHWIND}`))!;
    return {name: 'mark_conversation', input: {message_id: found.message_id, action: 'done'}};
  }
  if (asked === NORTHWIND_TRASH) {
    if (results.some(result => 'done' in result)) return {name: 'answer', input: {found: true, text: 'I moved the Northwind email to Trash.', source_ids: [], name: 'Northwind'}};
    const searched = results.find(result => 'searched' in result) as {results: {message_id: number; email: string}[]} | undefined;
    if (!searched) return {name: 'search_mail', input: {query: 'northwind'}};
    const found = searched.results.find(one => one.email.includes(`Subject: ${NORTHWIND}`))!;
    return {name: 'mark_conversation', input: {message_id: found.message_id, action: 'trash'}};
  }
  if (asked === DENTIST) return {name: 'answer', input: {found: true, text: 'You have two dentist visits coming up. Which one do you mean?', source_ids: [], choices: DENTIST_CHOICES, name: 'Dentist'}};
  return {name: 'answer', input: {found: true, text: `Noted: ${asked}`, source_ids: [], name: 'A new chat'}};
}

async function withAlfred(clock: 'seed' | 'frozen' = 'frozen') {
  // Check-in runs asked of this check's own fake: the file's checks run side by side.
  let runsAsked = 0;
  const fake = await fakeAlfred(turn => {
    if (turn.question.includes('Check-in. The user asked')) runsAsked += 1;
    return pageAlfred(turn);
  });
  const setpoint = await startSetpoint({clock, env: {SETPOINT_DEV_AI_URL: fake.url}}).catch(async (error: unknown) => {
    await fake.close();
    throw error;
  });
  await setpoint.api('PUT', '/secrets/anthropic_api_key', {value: FAKE_ANTHROPIC_KEY});
  return {setpoint, runsAsked: () => runsAsked, stop: async () => {
    await setpoint.stop();
    await fake.close();
  }};
}

const list = (page: Page) => page.locator('.list.alf-chats');
const row = (page: Page, name: string) => list(page).locator('.alf-chat', {has: page.locator('.l1 .from', {hasText: new RegExp(`^${name}$`)})});
const pane = (page: Page) => page.locator('.pane.alf-pane');
const alfredWindow = (page: Page) => page.getByRole('region', {name: 'Alfred\'s window'});

async function chatsPage(setpoint: Awaited<ReturnType<typeof withAlfred>>['setpoint'], width = 1677) {
  const page = await setpoint.page({width, height: 1050});
  await page.goto(`${setpoint.base}/alfred`);
  await list(page).locator('.alf-chat').first().waitFor();
  return page;
}

test('Alfred\'s page: the sidebar\'s Alfred with Chats and Check-ins, every chat newest first, one opened beside the list and continued there', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await chatsPage(setpoint);
    // The sidebar: Alfred after Jobs, Chats lit under him, Check-ins counting what's ready to read.
    assert.deepEqual(await page.locator('aside.sb .nav .grow').allTextContents(), ['Inbox', 'Sent', 'Calendar', 'News', 'Jobs', 'Alfred', 'Chats', 'Check-ins', 'Settings']);
    assert.equal(await page.locator('aside.sb .nav.on .grow').textContent(), 'Chats');
    assert.equal(await page.locator('aside.sb .nav.sub', {hasText: 'Check-ins'}).locator('.cnt').textContent(), '1');
    const chats = await setpoint.api<ChatsOut>('GET', '/alfred/chats');
    assert.deepEqual(await list(page).locator('.alf-chat .l1 .from').allTextContents(), chats.chats.map(chat => chat.name));
    // The result to read is unread; a waiting check-in shows its clock.
    assert.equal(await row(page, 'Check-in · Contoso Coffee’s reply').getAttribute('class'), 'arow alf-chat unread');
    assert.equal(await row(page, 'Lease renewal').locator('.alf-waiting').textContent(), 'Mon 9:00 AM');
    assert.equal(await list(page).locator('.alf-fold').textContent(), 'Archived 2');
    // With nothing open, the pane starts a new chat.
    await page.getByLabel('Ask Alfred').waitFor();

    await row(page, 'Lease renewal').click();
    await pane(page).locator('.rd-subj', {hasText: 'Lease renewal'}).waitFor();
    await pane(page).locator('.ans', {hasText: 'By Oct 31, 2026'}).waitFor();
    assert.equal(await row(page, 'Lease renewal').getAttribute('aria-current'), 'true');
    await pane(page).getByLabel('Ask a follow-up').fill('Has Parkside written since?');
    await page.keyboard.press('Enter');
    await pane(page).locator('.ans', {hasText: 'Noted: Has Parkside written since?'}).waitFor();
    // The chat continued, kept its name, and leads the list.
    await until('it leads the list', () => list(page).locator('.alf-chat .l1 .from').first().textContent(), name => name === 'Lease renewal');
    assert.equal(await pane(page).locator('.rd-subj').textContent(), 'Lease renewal');
    assert.equal(await alfredWindow(page).count(), 0, 'the page has the chat, not the window');

    // A new chat from the pane: asked, it's open as its own, named by Alfred.
    await page.getByRole('button', {name: 'New chat'}).click();
    await page.getByLabel('Ask Alfred').fill('Where is dinner on Friday?');
    await page.keyboard.press('Enter');
    await pane(page).locator('.ans', {hasText: 'Noted: Where is dinner on Friday?'}).waitFor();
    await until('open by its id', () => Promise.resolve(new URL(page.url()).pathname), pathname => /^\/alfred\/\d+$/.test(pathname));
    await row(page, 'A new chat').waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('Alfred\'s page with mail set to Ask: he pauses at his search with its line, Allow and Deny, and Stop still there; Allow runs it and he answers from it, Deny gives him the denial', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    await setpoint.api('PATCH', '/settings', {alfred: {permissions: {read_mail: 'ask'}}});
    const page = await chatsPage(setpoint);
    const asks = pane(page).getByRole('group', {name: 'Alfred asks'});
    const askIt = async () => {
      await page.getByRole('button', {name: 'New chat'}).click();
      await page.getByLabel('Ask Alfred').fill(PARKSIDE);
      await page.keyboard.press('Enter');
      // Held at the ask: the clock is frozen, so its deadline never comes.
      await asks.getByText('Search your mail for “parkside”').waitFor();
      await pane(page).getByRole('button', {name: 'Stop'}).waitFor();
    };

    await askIt();
    await asks.getByRole('button', {name: 'Allow'}).click();
    await pane(page).locator('.ans', {hasText: 'Parkside wrote about the lease renewal.'}).waitFor();
    assert.equal(await asks.count(), 0);

    await askIt();
    await asks.getByRole('button', {name: 'Deny'}).click();
    await pane(page).locator('.ans', {hasText: 'I didn’t search your mail, because you denied it.'}).waitFor();
    assert.equal(await asks.count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('Alfred\'s page with Create events and tasks on Always allow: "add dentist Tuesday at 3" puts it on the calendar, its line under his answer, and Undo takes it off', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    await setpoint.api('PATCH', '/settings', {alfred: {permissions: {create_items: 'allow'}}});
    const dentists = async () => (await setpoint.api<ItemsOut>('GET', '/items?from=2026-10-13&to=2026-10-14')).items
      .filter(item => item.title === 'Dentist' && item.starts_at === '2026-10-13T22:00:00.000Z').length;
    const before = await dentists();
    const page = await chatsPage(setpoint);
    await page.getByRole('button', {name: 'New chat'}).click();
    await page.getByLabel('Ask Alfred').fill(ADD_DENTIST);
    await page.keyboard.press('Enter');
    await pane(page).locator('.ans', {hasText: 'I added Dentist for Tue, Oct 13 at 3:00 PM.'}).waitFor();
    const done = pane(page).getByRole('group', {name: 'Created ‘Dentist’ Tue at 3:00 PM'});
    await done.getByRole('button', {name: 'Undo'}).waitFor();
    assert.equal(await dentists(), before + 1, 'he put it on the calendar, with no Create pressed');
    assert.equal(await pane(page).getByRole('button', {name: 'Create event'}).count(), 0, 'no proposal beside it');

    await done.getByRole('button', {name: 'Undo'}).click();
    await done.getByText('Undone').waitFor();
    await until('it left the calendar', dentists, count => count === before);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('Alfred\'s page with Complete tasks on Always allow: "mark pay rent done" completes it, its line opens the task, and Undo reopens it', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    await setpoint.api('PATCH', '/settings', {alfred: {permissions: {complete_items: 'allow'}}});
    const rent = async () => (await setpoint.api<ItemsOut>('GET', '/items?from=2026-10-07&to=2026-10-08')).items.find(item => item.title === 'Pay rent')!;
    rentKey = (await rent()).key;
    assert.equal((await rent()).done, false);
    const page = await chatsPage(setpoint);
    await page.getByRole('button', {name: 'New chat'}).click();
    await page.getByLabel('Ask Alfred').fill(RENT_DONE);
    await page.keyboard.press('Enter');
    await pane(page).locator('.ans', {hasText: 'I marked Pay rent done.'}).waitFor();
    const done = pane(page).getByRole('group', {name: 'Completed ‘Pay rent’'});
    await done.getByRole('button', {name: 'Undo'}).waitFor();
    assert.equal((await rent()).done, true, 'he completed it, with no Complete pressed');
    assert.equal(await pane(page).getByRole('button', {name: 'Complete', exact: true}).count(), 0, 'no proposal beside it');

    // Still there once done: its line opens the task's card.
    await done.getByRole('button', {name: /Completed ‘Pay rent’/}).click();
    await page.getByRole('dialog', {name: 'Pay rent'}).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', {name: 'Pay rent'}).waitFor({state: 'detached'});

    await done.getByRole('button', {name: 'Undo'}).click();
    await done.getByText('Undone').waitFor();
    await until('it was reopened', async () => (await rent()).done, isDone => !isDone);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('Alfred\'s page with Mark done on Always allow: "mark the Northwind email done" takes it out of the Inbox, its line under his answer, and Undo brings it back', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    await setpoint.api('PATCH', '/settings', {alfred: {permissions: {mark_done: 'allow'}}});
    const attention = async () => (await setpoint.api<MailCountsOut>('GET', '/mail/counts')).attention;
    const before = await attention();
    const page = await chatsPage(setpoint);
    await page.getByRole('button', {name: 'New chat'}).click();
    await page.getByLabel('Ask Alfred').fill(NORTHWIND_DONE);
    await page.keyboard.press('Enter');
    await pane(page).locator('.ans', {hasText: 'I marked the Northwind email done.'}).waitFor();
    const done = pane(page).getByRole('group', {name: new RegExp(`^Marked ‘${NORTHWIND}’ from .+ done$`)});
    await done.getByRole('button', {name: 'Undo'}).waitFor();
    assert.equal(await attention(), before - 1, 'he took it out of the Inbox, with no Apply pressed');
    assert.equal(await pane(page).getByRole('region', {name: /^Proposal: /}).count(), 0, 'no proposal beside it');

    await done.getByRole('button', {name: 'Undo'}).click();
    await done.getByText('Undone').waitFor();
    await until('it is back in the Inbox', attention, count => count === before);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('Alfred\'s page with Trash on Ask: "move the Northwind email to Trash" pauses him with its line; Allow moves it to Trash, its line under his answer, and Undo brings it back', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    await setpoint.api('PATCH', '/settings', {alfred: {permissions: {trash: 'ask'}}});
    const attention = async () => (await setpoint.api<MailCountsOut>('GET', '/mail/counts')).attention;
    const before = await attention();
    const page = await chatsPage(setpoint);
    await page.getByRole('button', {name: 'New chat'}).click();
    await page.getByLabel('Ask Alfred').fill(NORTHWIND_TRASH);
    await page.keyboard.press('Enter');
    // Held at the ask: the clock is frozen, so its deadline never comes.
    const asks = pane(page).getByRole('group', {name: 'Alfred asks'});
    await asks.getByText(new RegExp(`^Move ‘${NORTHWIND}’ from .+ to Trash$`)).waitFor();
    assert.equal(await attention(), before, 'nothing moved while he asks');

    await asks.getByRole('button', {name: 'Allow'}).click();
    await pane(page).locator('.ans', {hasText: 'I moved the Northwind email to Trash.'}).waitFor();
    const trashed = pane(page).getByRole('group', {name: new RegExp(`^Moved ‘${NORTHWIND}’ from .+ to Trash$`)});
    // Undo once its provider has the Trash.
    await trashed.getByRole('button', {name: 'Undo'}).waitFor();
    assert.equal(await attention(), before - 1, 'it left the Inbox for Trash');
    assert.equal(await pane(page).getByRole('region', {name: /^Proposal: /}).count(), 0, 'no proposal beside it');

    await trashed.getByRole('button', {name: 'Undo'}).click();
    await trashed.getByText('Undone').waitFor();
    await until('it is back in the Inbox', attention, count => count === before);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('Alfred\'s page with Create events and tasks on Ask: ten errands asked for together are one pause, a list each ticked; two unticked, Allow creates eight and proposes two', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    await setpoint.api('PATCH', '/settings', {alfred: {permissions: {create_items: 'ask'}}});
    const page = await chatsPage(setpoint);
    await page.getByRole('button', {name: 'New chat'}).click();
    await page.getByLabel('Ask Alfred').fill(ERRANDS_QUESTION);
    await page.keyboard.press('Enter');
    // Held at the ask: the clock is frozen, so its deadline never comes.
    const asks = pane(page).getByRole('group', {name: 'Alfred asks'});
    await asks.getByText('Create events and tasks').waitFor();
    assert.deepEqual(await asks.getByRole('checkbox').allTextContents(), ERRANDS.map(title => `Create ‘${title}’ Thu`));
    await asks.getByRole('checkbox', {name: 'Create ‘Errand 3’ Thu'}).click();
    await asks.getByRole('checkbox', {name: 'Create ‘Errand 7’ Thu'}).click();
    await asks.getByText('8 of 10').waitFor();

    await asks.getByRole('button', {name: 'Allow'}).click();
    await pane(page).locator('.ans', {hasText: 'Your errands are in.'}).waitFor();
    // His lines show with the answer they're under: read once the last has come.
    await pane(page).getByRole('group', {name: 'Created ‘Errand 10’ Thu'}).waitFor();
    const lines = await pane(page).locator('.act').evaluateAll(acts => acts.map(act => act.getAttribute('aria-label')));
    assert.deepEqual(lines, ERRANDS.filter(title => title !== 'Errand 3' && title !== 'Errand 7').map(title => `Created ‘${title}’ Thu`));
    assert.equal(await pane(page).getByRole('region', {name: /^Proposal: /}).count(), 2, 'the two left out are proposed');
    assert.equal(await asks.count(), 0, 'the pause is gone');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('Alfred\'s page with mail set to Ask: a new chat waiting at the ask is a chat from then, marked in Chats; a reload opens on it, another screen shows it too, and Allow there ends it on both with his answer', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    await setpoint.api('PATCH', '/settings', {alfred: {permissions: {read_mail: 'ask'}}});
    const page = await chatsPage(setpoint);
    const asks = (where: Page) => pane(where).getByRole('group', {name: 'Alfred asks'});
    await page.getByRole('button', {name: 'New chat'}).click();
    await page.getByLabel('Ask Alfred').fill(PARKSIDE);
    await page.keyboard.press('Enter');
    // Held at the ask: the clock is frozen, so its deadline never comes.
    await asks(page).getByText('Search your mail for “parkside”').waitFor();
    // A chat from its pause: the address is its own, and its row waits for the user.
    const address = await until('the chat\'s address', () => at(page), where => /^\/alfred\/\d+$/.test(where));
    const waiting = list(page).locator('.alf-chat', {hasText: 'Waiting for you'});
    await waiting.locator('.l2', {hasText: 'Search your mail for “parkside”'}).waitFor();
    assert.equal(await waiting.locator('.l1 .from').textContent(), PARKSIDE);

    // A reload opens on it, with Allow, Deny and Stop.
    await page.reload();
    await asks(page).getByText('Search your mail for “parkside”').waitFor();
    await pane(page).getByRole('button', {name: 'Stop'}).waitFor();
    await pane(page).locator('.q', {hasText: PARKSIDE}).waitFor();

    // Another screen shows it too; Allow there ends it here, and both show his answer.
    const other = await setpoint.page({width: 1677, height: 1050});
    await other.goto(`${setpoint.base}${address}`);
    await asks(other).getByText('Search your mail for “parkside”').waitFor();
    await asks(other).getByRole('button', {name: 'Allow'}).click();
    for (const one of [page, other]) {
      await pane(one).locator('.ans', {hasText: 'Parkside wrote about the lease renewal.'}).waitFor();
      assert.equal(await asks(one).count(), 0);
    }
    await row(page, 'Parkside').waitFor();
    assert.equal(await list(page).locator('.alf-asks').count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('Alfred\'s page: an answer asking which of two events offers them as buttons, there again after a reload; one pressed is sent as the next message and Alfred answers it', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await chatsPage(setpoint);
    await page.getByLabel('Ask Alfred').fill(DENTIST);
    await page.keyboard.press('Enter');
    const choices = pane(page).getByRole('group', {name: 'Choices'});
    await choices.waitFor();
    assert.deepEqual(await choices.getByRole('button').allTextContents(), DENTIST_CHOICES);
    await until('open by its id', () => Promise.resolve(new URL(page.url()).pathname), pathname => /^\/alfred\/\d+$/.test(pathname));
    const id = Number(new URL(page.url()).pathname.split('/').at(-1));

    // Until a reply, they're there again when the chat is read back.
    await page.reload();
    await pane(page).locator('.ans', {hasText: 'Which one do you mean?'}).waitFor();
    await choices.waitFor();

    await choices.getByRole('button', {name: DENTIST_CHOICES[0]}).click();
    await pane(page).locator('.q', {hasText: DENTIST_CHOICES[0]}).waitFor();
    await pane(page).locator('.ans', {hasText: `Noted: ${DENTIST_CHOICES[0]}`}).waitFor();
    assert.equal(await choices.count(), 0, 'the older answer shows only its text');
    const chat = await setpoint.api<{turns: {question: string; choices?: string[]; pressed?: boolean}[]}>('GET', `/alfred/conversations/${id}`);
    assert.deepEqual(chat.turns.map(turn => [turn.question, turn.choices, turn.pressed]), [[DENTIST, DENTIST_CHOICES, false], [DENTIST_CHOICES[0], [], true]]);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('Alfred\'s page: an archived chat is read-only until unarchived, Delete holds for its Undo, and search finds chats in Archived too', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await chatsPage(setpoint);
    await row(page, 'Dinner with Sam').click();
    await pane(page).locator('.rd-subj', {hasText: 'Dinner with Sam'}).waitFor();
    await pane(page).getByRole('button', {name: 'Archive'}).click();
    await pane(page).locator('.alf-archived', {hasText: 'read-only'}).waitFor();
    assert.equal(await pane(page).getByLabel('Ask a follow-up').isDisabled(), true);
    await until('it leaves Chats', () => row(page, 'Dinner with Sam').count(), count => count === 0);
    await list(page).locator('.alf-fold', {hasText: 'Archived 3'}).waitFor();
    // Unarchived, it's back in Chats and takes a follow-up.
    await pane(page).getByRole('button', {name: 'Unarchive'}).click();
    await row(page, 'Dinner with Sam').waitFor();
    await until('the field takes questions again', () => pane(page).getByLabel('Ask a follow-up').isDisabled(), disabled => !disabled);

    // Delete leaves the list at once; Undo keeps it, on the server too.
    const id = (await setpoint.api<ChatsOut>('GET', '/alfred/chats')).chats.find(chat => chat.name === 'Dinner with Sam')!.conversation_id;
    await pane(page).getByRole('button', {name: 'Delete'}).click();
    await until('it leaves the list', () => row(page, 'Dinner with Sam').count(), count => count === 0);
    const toast = await holdToast(page);
    await toast.getByText('Deleted Dinner with Sam').waitFor();
    await toast.getByRole('button', {name: 'Undo'}).click();
    await row(page, 'Dinner with Sam').waitFor();
    await setpoint.idle();
    assert.equal((await setpoint.api<{name: string}>('GET', `/alfred/conversations/${id}`)).name, 'Dinner with Sam');

    // Search: anything said, Archived included and tagged, the words highlighted.
    await page.getByLabel('Search chats').fill('renew');
    await row(page, 'Renters policy').waitFor();
    assert.equal(await row(page, 'Renters policy').locator('.tag').textContent(), 'Archived');
    assert.equal(await row(page, 'Renters policy').locator('.l2 mark.hl').first().textContent(), 'renew');
    assert.equal(await row(page, 'Dinner with Sam').count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

const focused = (page: Page) => page.evaluate(() => document.activeElement?.tagName ?? null);
const focusedField = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? null);
const dim = (page: Page) => page.evaluate(() => document.querySelector('.app')?.getAttribute('data-dim') ?? null);
const findCount = (page: Page) => page.evaluate(() => document.querySelector('.hd .search .find-count')?.textContent ?? null);
const currentMatch = (page: Page) => page.evaluate(() => [...(CSS.highlights.get('setpoint-find-current') as Iterable<Range> | undefined) ?? []][0]?.toString() ?? null);
const at = (page: Page) => page.evaluate(() => location.pathname);

test('Alfred\'s page with its keys: J and Enter open a chat, J and K then open the next and previous, Esc, then A on the pointed row; H marks a Ready check-in Done', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await chatsPage(setpoint);
    const names = await list(page).locator('.alf-chat .l1 .from').allTextContents();
    const cursorRow = () => page.evaluate(() => document.querySelector('.alf-chats .arow.cur .from')?.textContent ?? null);
    await page.keyboard.press('j');
    await page.keyboard.press('j');
    assert.equal(await cursorRow(), names[1]);
    await page.keyboard.press('Enter');
    await pane(page).locator('.rd-subj', {hasText: names[1]}).waitFor();
    // With it open, J opens the next chat and K the one before, the cursor on the open row.
    await page.keyboard.press('j');
    await pane(page).locator('.rd-subj', {hasText: names[2]}).waitFor();
    assert.equal(await cursorRow(), names[2]);
    await page.keyboard.press('k');
    await pane(page).locator('.rd-subj', {hasText: names[1]}).waitFor();
    assert.equal(await cursorRow(), names[1]);

    // Esc closes the chat; A on the row under the cursor archives it, said with Undo.
    await page.keyboard.press('Escape');
    await until('the chat closes', () => at(page), path => path === '/alfred');
    await row(page, 'Dinner with Sam').hover();
    await page.keyboard.press('a');
    await until('it leaves Chats', () => row(page, 'Dinner with Sam').count(), count => count === 0);
    await setpoint.idle();
    assert.ok((await setpoint.api<ChatsOut>('GET', '/alfred/chats?archived=1')).chats.some(chat => chat.name === 'Dinner with Sam'));

    // Check-ins: J to the Ready row, H marks it Done.
    await page.goto(`${setpoint.base}/alfred/check-ins`);
    await page.getByRole('group', {name: 'Ready to read'}).waitFor();
    await page.keyboard.press('j');
    await page.keyboard.press('h');
    await until('Ready to read empties', () => page.getByRole('group', {name: 'Ready to read'}).count(), count => count === 0);
    await setpoint.idle();
    assert.equal((await setpoint.api<CheckInsOut>('GET', '/alfred/check-ins')).ready.length, 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('Alfred\'s page with the shell\'s keys: ⌘F searches the chats, or the open chat with the dim around it; Esc ends find, then leaves the chat; `/` searches the chats; Check-ins leaves ⌘F to the browser', async () => {
  const setpoint = await startSetpoint();
  try {
    const page = await chatsPage(setpoint);
    await page.keyboard.press('Meta+f');
    await until('⌘F takes Search chats', () => focusedField(page), label => label === 'Search chats');
    assert.equal(await dim(page), 'page');
    await page.keyboard.press('Escape');
    assert.equal(await dim(page), null);

    await row(page, 'Lease renewal').click();
    await pane(page).locator('.ans', {hasText: 'By Oct 31, 2026'}).waitFor();
    const chat = await at(page);
    await page.keyboard.press('Meta+f');
    await until('⌘F searches the chat', () => focusedField(page), label => label === 'Search Lease renewal');
    assert.equal(await dim(page), 'email');
    await page.keyboard.type('lease');
    await until('the first of its matches marked', () => currentMatch(page), text => text === 'Lease');
    assert.match((await findCount(page))!, /^1 of \d+$/);
    await page.keyboard.press('Enter');
    await until('Enter steps', () => findCount(page), counted => counted?.startsWith('2 of ') ?? false);

    // Out of its field, the first Esc ends find, the chat staying open; the next leaves it.
    await pane(page).locator('.rd-subj').click();
    assert.equal(await dim(page), null);
    await page.keyboard.press('Escape');
    await until('find ends, its marks gone', async () => ({counted: await findCount(page), match: await currentMatch(page)}), ended => ended.counted === null && ended.match === null);
    assert.equal(await at(page), chat);
    await page.keyboard.press('Escape');
    await until('the chat is left', () => at(page), path => path === '/alfred');

    // `/` with a chat open searches the chats.
    await row(page, 'Lease renewal').click();
    await pane(page).locator('.ans', {hasText: 'By Oct 31, 2026'}).waitFor();
    await page.keyboard.press('/');
    await until('`/` takes Search chats', () => focusedField(page), label => label === 'Search chats');
    assert.equal(await dim(page), 'page');
    await page.keyboard.press('Escape');

    // Check-ins has no field: ⌘F is the browser's own.
    await page.goto(`${setpoint.base}/alfred/check-ins`);
    await page.locator('.alf-ci').first().waitFor();
    await page.evaluate(() => window.addEventListener('keydown', event => {
      document.body.dataset.findTaken = String(event.defaultPrevented);
    }, {once: true}));
    await page.keyboard.press('Meta+f');
    assert.equal(await page.evaluate(() => document.body.dataset.findTaken), 'false');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Alfred\'s window steps aside on the page and comes back on the chat last read there, opened as a tab that Chats marks; 5 and All chats go back to the page as it was left, with no chat opened for the window\'s tab; its × puts it away across a reload', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await chatsPage(setpoint);
    await row(page, 'CS 101 final').click();
    await pane(page).locator('.ans', {hasText: 'Thu, Dec 10 at 8:00 AM'}).waitFor();
    await page.keyboard.press('1');
    await page.locator('.list .row').first().waitFor();
    await alfredWindow(page).locator('.ans', {hasText: 'Thu, Dec 10 at 8:00 AM'}).waitFor();
    await alfredWindow(page).getByRole('tab', {name: 'CS 101 final', selected: true}).waitFor();

    // 5 goes back to the page as it was left, as the Inbox's key does: the chat left open there, and the window steps aside.
    await page.keyboard.press('5');
    await pane(page).locator('.rd-subj', {hasText: 'CS 101 final'}).waitFor();
    assert.equal(await alfredWindow(page).count(), 0);
    assert.equal(await focused(page), 'BODY', 'arriving by 5 places no caret');
    // Chats marks it open as a tab, and only it.
    await row(page, 'CS 101 final').getByRole('img', {name: 'Open as a tab'}).waitFor();
    assert.equal(await list(page).getByRole('img', {name: 'Open as a tab'}).count(), 1);
    // Left with no chat open, the page comes back with none, whatever tab the window has selected:
    // by All chats in the window's title, and by 5.
    await page.keyboard.press('Escape');
    await page.locator('.pane.idle .alf-day-mark').waitFor();
    for (const arrive of [() => alfredWindow(page).getByRole('button', {name: 'All chats'}).click(), () => page.keyboard.press('5')]) {
      await page.keyboard.press('1');
      await alfredWindow(page).getByRole('tab', {name: 'CS 101 final', selected: true}).waitFor();
      await arrive();
      await page.locator('.pane.idle .alf-day-mark').waitFor();
      assert.equal(await pane(page).locator('.rd-subj').count(), 0, 'no chat opened');
      assert.equal(await alfredWindow(page).count(), 0);
      assert.notEqual(await focused(page), 'INPUT', 'arriving places no caret');
    }

    // Its × puts it away on this device, a reload too; the tab stays open on the server.
    await page.keyboard.press('1');
    await alfredWindow(page).getByRole('button', {name: 'Close the window'}).click();
    assert.equal(await alfredWindow(page).count(), 0);
    const listed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/alfred/tabs');
    await page.reload();
    await drawn(page, await listed);
    await page.locator('.list .row').first().waitFor();
    assert.equal(await alfredWindow(page).count(), 0);
    assert.deepEqual((await setpoint.api<{tabs: {name: string}[]}>('GET', '/alfred/tabs')).tabs.map(tab => tab.name), ['CS 101 final']);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('the same tabs on two devices: ⌘K on the desktop opens a tab per question, the phone shows them, and a chat closed on the phone closes on the desktop', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    // The phone's pill shows the tabs: no check-in result waits to take its place.
    await noResultWaiting(setpoint);
    const desk = await setpoint.page({width: 1677, height: 1050});
    await desk.goto(`${setpoint.base}/calendar`);
    const phone = await setpoint.page('iphone');
    await phone.goto(`${setpoint.base}/inbox`);
    await phone.locator('.list .row').first().waitFor();
    await phone.getByRole('button', {name: 'Ask Alfred'}).waitFor();

    // Two questions from ⌘K: a tab each, the second selected.
    for (const question of ['When is the dentist?', 'Where is dinner on Friday?']) {
      await desk.keyboard.press('Meta+k');
      await desk.getByRole('dialog', {name: 'Command palette'}).waitFor();
      await desk.keyboard.type(question);
      await desk.locator('.palette .item.ask').waitFor();
      await desk.keyboard.press('Meta+Enter');
      await alfredWindow(desk).locator('.ans', {hasText: `Noted: ${question}`}).waitFor();
    }
    const deskTabs = alfredWindow(desk).getByRole('tab');
    await until('two tabs on the desktop', () => deskTabs.count(), count => count === 2);
    // Named by Alfred once the tabs' list comes again on the live feed (the question stands in until then).
    await alfredWindow(desk).getByRole('tab', {name: 'A new chat', selected: true}).waitFor();

    // The phone shows the same tabs, on the live feed: the pill counts them, the sheet's menu lists them.
    await phone.getByRole('button', {name: 'Open Alfred, 2 chats open'}).tap();
    const sheet = phone.getByRole('dialog', {name: 'Alfred'});
    await sheet.locator('.ans').first().waitFor();
    await sheet.getByRole('button', {name: 'Alfred', exact: true}).tap();
    const menu = phone.getByRole('menu', {name: 'Alfred'});
    assert.deepEqual(await menu.locator('[role^="menuitem"]').allTextContents(), ['New chat', 'A new chat', 'A new chat', 'All chats']);

    // Closed on the phone: gone from the desktop's window too, its chat kept.
    await menu.getByRole('button', {name: 'Close A new chat'}).first().tap();
    await until('one tab on the desktop', () => deskTabs.count(), count => count === 1);
    assert.equal((await setpoint.api<ChatsOut>('GET', '/alfred/chats')).chats.filter(chat => chat.name === 'A new chat').length, 2);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('a check-in runs at its time in a chat of its own, and shows in Ready to read; opening its chat reads it', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/alfred/check-ins`);
    const group = (name: string) => page.getByRole('group', {name});
    await group('Upcoming').locator('.alf-ci', {hasText: 'Has Parkside confirmed'}).waitFor();
    assert.equal(await group('Ready to read').locator('.alf-ci').count(), 1);
    assert.deepEqual(await page.locator('.alf-checkins .gh').allTextContents(), ['Ready to read1', 'Upcoming3', 'Earlier']);

    // Its time comes (the server's clock holds at the seed's moment).
    const parkside = (await setpoint.api<CheckInsOut>('GET', '/alfred/check-ins')).upcoming.find(one => one.what.startsWith('Has Parkside'))!;
    await setpoint.api('PATCH', `/alfred/check-ins/${parkside.check_in_id}`, {due_at: SEED_NOW});
    const ran = group('Ready to read').locator('.alf-ci', {hasText: 'Has Parkside confirmed'});
    await ran.waitFor({timeout: 10_000});
    assert.equal(await ran.locator('.finding').textContent(), 'Parkside hasn’t confirmed it yet.');
    assert.equal(await ran.locator('.chat').textContent(), 'Check-in · Parkside’s confirmation');
    await page.locator('aside.sb .nav.sub', {hasText: 'Check-ins'}).locator('.cnt', {hasText: '2'}).waitFor();

    await ran.getByRole('button', {name: 'Open conversation'}).click();
    const chat = page.locator('.pane.alf-pane');
    await chat.locator('.rd-subj', {hasText: 'Check-in · Parkside’s confirmation'}).waitFor();
    await chat.locator('.facts', {hasText: 'Check Monday that Parkside has my signed renewal'}).waitFor();
    await chat.locator('.alf-ran', {hasText: 'Ran'}).waitFor();
    await chat.getByRole('button', {name: 'From Lease renewal'}).waitFor();
    await until('read', async () => (await setpoint.api<CheckInsOut>('GET', '/alfred/check-ins')).earlier.some(one => one.check_in_id === parkside.check_in_id && one.closed_as === 'read'), done => done);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('a check-in asked "only if it\'s not done": its row names the task, its tick puts it on hold, and at its time it\'s skipped with no run', async () => {
  const {setpoint, runsAsked, stop} = await withAlfred();
  try {
    const parkside = (await setpoint.api<CheckInsOut>('GET', '/alfred/check-ins')).upcoming.find(one => one.what.startsWith('Has Parkside'))!;
    // As set_check_in keeps it, on the seed's open task.
    const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
    let task: number;
    try {
      database.exec('PRAGMA busy_timeout = 5000');
      task = (database.prepare('SELECT id FROM items WHERE title = ? AND recurring_item_id IS NULL').get('Renew car registration') as {id: number}).id;
      database.prepare('UPDATE alfred_check_ins SET condition = ? WHERE id = ?').run(JSON.stringify([{item_id: task, title: 'Renew car registration', day: null}]), parkside.check_in_id);
    } finally {
      database.close();
    }
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/alfred/check-ins`);
    const group = (name: string) => page.getByRole('group', {name});
    const upcoming = group('Upcoming').locator('.alf-ci', {hasText: 'Has Parkside confirmed'});
    await upcoming.locator('.how', {hasText: 'Skipped if Renew car registration is done first'}).waitFor();

    // Ticked, it's on hold at once (the tick's live event), still in Upcoming.
    await setpoint.api('POST', `/items/${task}/complete`, {done: true});
    await upcoming.locator('.how', {hasText: 'Skipped · Renew car registration is done'}).waitFor();

    // Its time comes with the task still done: skipped, with no run.
    await setpoint.api('PATCH', `/alfred/check-ins/${parkside.check_in_id}`, {due_at: SEED_NOW});
    await group('Earlier').locator('.alf-ci', {hasText: 'Has Parkside confirmed'}).locator('.how', {hasText: 'Skipped · Renew car registration was done'}).waitFor({timeout: 10_000});
    assert.equal(runsAsked(), 0);
    assert.equal(await group('Ready to read').locator('.alf-ci', {hasText: 'Has Parkside confirmed'}).count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('a seeded reminder: under Upcoming, opened in its editor with its words; at its time it\'s Ready to read with no run, and nothing leads to a chat', async () => {
  const {setpoint, runsAsked, stop} = await withAlfred();
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/alfred/check-ins`);
    const group = (name: string) => page.getByRole('group', {name});
    const upcoming = group('Upcoming').locator('.alf-ci', {hasText: 'Call the dentist about moving your cleaning'});
    await upcoming.click();
    const editor = page.getByRole('form', {name: 'Check-in'});
    await editor.locator('.ed-title', {hasText: 'Reminder'}).waitFor();
    assert.equal(await editor.getByRole('textbox', {name: 'What to remind you of'}).inputValue(), 'Call the dentist about moving your cleaning');
    await editor.locator('.alf-asked', {hasText: 'Just remind me on the 22nd at 4'}).waitFor();
    await page.getByRole('button', {name: 'Close editor'}).click();

    const reminder = (await setpoint.api<CheckInsOut>('GET', '/alfred/check-ins')).upcoming.find(one => one.set_from === 'reminder')!;
    await setpoint.api('PATCH', `/alfred/check-ins/${reminder.check_in_id}`, {due_at: SEED_NOW});
    const ready = group('Ready to read').locator('.alf-ci', {hasText: 'Call the dentist about moving your cleaning'});
    await ready.getByRole('button', {name: 'Ask again'}).waitFor({timeout: 10_000});
    await ready.getByRole('button', {name: 'Done'}).waitFor();
    assert.equal(await ready.getByRole('button', {name: 'Open conversation'}).count(), 0);
    assert.equal(await ready.locator('.chat').count(), 0);
    assert.equal(runsAsked(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('"remind me to…": his task proposal set as a reminder instead, shown in its place in the chat and after a reload, under Upcoming, with no task made', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await chatsPage(setpoint);
    await page.getByLabel('Ask Alfred').fill(PLUMBER);
    await page.keyboard.press('Enter');
    const chip = pane(page).getByRole('region', {name: 'Proposal: add as task'});
    await chip.getByRole('button', {name: 'Remind me instead'}).click();
    const reminder = pane(page).getByRole('region', {name: 'Check-in', exact: true});
    await reminder.locator('.card-title', {hasText: 'Reminder'}).waitFor();
    assert.equal(await reminder.locator('.chip-what').textContent(), 'Call the plumber');
    assert.equal(await reminder.locator('.chip-when').textContent(), 'Tue 3:00 PM');
    await reminder.getByRole('button', {name: 'Cancel'}).waitFor();
    assert.equal(await chip.count(), 0);

    // Read back, it's the same, in the proposal's place.
    await page.reload();
    await reminder.locator('.card-title', {hasText: 'Reminder'}).waitFor();
    assert.equal(await pane(page).getByRole('region', {name: /^Proposal/}).count(), 0);

    // Under Upcoming in Check-ins, in its chat; and no task.
    await page.goto(`${setpoint.base}/alfred/check-ins`);
    const upcoming = page.getByRole('group', {name: 'Upcoming'}).locator('.alf-ci', {hasText: 'Call the plumber'});
    await upcoming.locator('.chat', {hasText: 'Plumber'}).waitFor();
    const set = (await setpoint.api<CheckInsOut>('GET', '/alfred/check-ins')).upcoming.find(one => one.what === 'Call the plumber')!;
    assert.equal(set.set_from, 'reminder');
    const items = await setpoint.api<ItemsOut>('GET', '/items?from=2026-10-13&to=2026-10-14');
    assert.equal(items.items.filter(item => item.title === 'Call the plumber').length, 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('the phone\'s Alfred tab: its title menu switches Chats and Check-ins, a chat opens full screen with Back to Chats, and no pill shows', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await setpoint.page('iphone');
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.list .row').first().waitFor();
    assert.deepEqual(await page.locator('.ph-tab').allTextContents(), ['Inbox', 'Agenda', 'News', 'Alfred']);
    await page.locator('.ph-tab', {hasText: 'Alfred'}).tap();
    await list(page).locator('.alf-chat').first().waitFor();
    assert.equal(await page.locator('.ph-tab.on').textContent(), 'Alfred');
    assert.equal(await page.locator('.ph-title-btn').textContent(), 'Chats');
    assert.equal(await page.locator('.alf-fab, .alf-pill').count(), 0, 'his tab is his page');

    await row(page, 'Lease renewal').tap();
    const sheet = page.getByRole('dialog', {name: 'Lease renewal'});
    await sheet.locator('.ans', {hasText: 'By Oct 31, 2026'}).waitFor();
    assert.equal(await sheet.locator('.ph-sheet-lead').textContent(), 'Chats');
    await sheet.getByRole('button', {name: 'More'}).tap();
    assert.deepEqual(await sheet.getByRole('menuitem').allTextContents(), ['Rename', 'Archive', 'Delete']);
    await page.keyboard.press('Escape');
    await sheet.locator('.ph-sheet-lead').tap();
    await until('the sheet goes', () => sheet.count(), count => count === 0);

    await page.locator('.ph-title-btn').tap();
    await page.getByRole('menuitemradio', {name: 'Check-ins'}).tap();
    await page.getByRole('group', {name: 'Upcoming'}).waitFor();
    assert.equal(await page.locator('.ph-title-btn').textContent(), 'Check-ins');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('on the phone a chat row swipes left for Archive and Delete; all the way archives it, with Undo bringing it back', async () => {
  const setpoint = await startSetpoint();
  try {
    // No check-in result waiting: its card, above the tab bar, covers the list's foot.
    await noResultWaiting(setpoint);
    const page = await setpoint.page('iphone');
    await page.goto(`${setpoint.base}/alfred`);
    const lease = row(page, 'Lease renewal');
    await lease.waitFor();
    const archived = async () => (await setpoint.api<ChatsOut>('GET', '/alfred/chats?archived=1')).chats.some(chat => chat.name === 'Lease renewal');

    // Part way, it rests open on Archive (at the edge) and Delete, opening nothing.
    await swipe(lease, 300, 180);
    await lease.locator('.sw-b', {hasText: 'Archive'}).waitFor();
    assert.deepEqual(await lease.locator('.sw-b').allTextContents(), ['Archive', 'Delete']);
    assert.equal(new URL(page.url()).pathname, '/alfred');

    // All the way, as a finger does it (no click after): archived where the list is, with Undo.
    await swipe(lease, 340, 30, false);
    const toast = await holdToast(page);
    assert.equal(await toast.textContent(), 'ArchivedUndo');
    await until('archived', archived, value => value);
    await lease.waitFor({state: 'detached'});
    assert.equal(new URL(page.url()).pathname, '/alfred');
    await toast.locator('button', {hasText: 'Undo'}).tap();
    await until('back', archived, value => !value);
    await lease.waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('folded window bars on Calendar end left of its right pane, so the editor\'s Create and Cancel can be pressed; on Inbox the row still ends 16 px from the right edge', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await chatsPage(setpoint, 1440);
    await page.getByRole('button', {name: 'New chat'}).first().click();
    await page.getByLabel('Ask Alfred').fill('what is on today?');
    await page.keyboard.press('Enter');
    await pane(page).locator('.ans', {hasText: 'Noted: what is on today?'}).waitFor();
    // On Inbox: Alfred's window, folded to its bar, and a new message's window folded beside it.
    await page.locator('aside.sb .nav', {hasText: 'Inbox'}).click();
    await page.locator('.list .row').first().waitFor();
    await alfredWindow(page).getByRole('button', {name: 'Minimize the window'}).click();
    await alfredWindow(page).getByRole('button', {name: 'Open the window'}).waitFor();
    await page.keyboard.press('c');
    await page.locator('.cmp-window .composer').waitFor();
    await page.locator('.cmp-window').getByRole('button', {name: 'Minimize the window'}).click();
    await page.locator('.cmp-window.min').waitFor();
    // In CSS px: the root's zoom scales the screen's.
    const fromRight = () => page.evaluate(() => (document.querySelector('.main')!.getBoundingClientRect().right - document.querySelector('.alf-window')!.getBoundingClientRect().right) / Number(getComputedStyle(document.documentElement).zoom || 1));
    await until('on Inbox the bars end 16 px from the right edge', fromRight, gap => Math.round(gap) === 16);

    // Calendar's editor, a new event: its Create and Cancel are what's under the pointer, the bars left of the pane.
    await page.locator('aside.sb .nav', {hasText: 'Calendar'}).click();
    await page.keyboard.press('c');
    const form = page.getByRole('form', {name: 'New event'});
    await form.waitFor();
    const pressable = (name: string) => form.getByRole('button', {name}).evaluate(button => {
      const box = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    });
    const edges = () => page.evaluate(() => {
      const right = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().right;
      return {alfred: right('.alf-window'), draft: right('.cmp-window'), pane: document.querySelector('.cal-content > .rpane')!.getBoundingClientRect().left};
    });
    await until('the bars end left of the pane', edges, at => at.alfred < at.pane && at.draft < at.pane);
    assert.ok(await rested(() => pressable('Create event')), 'Create can be pressed');
    assert.ok(await rested(() => pressable('Cancel')), 'Cancel can be pressed');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});
