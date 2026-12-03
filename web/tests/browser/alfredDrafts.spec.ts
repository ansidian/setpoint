// Alfred's drafts against the fake Anthropic (fakeAlfred.ts), Help me write's body its `writer`:
// asked for a reply to Theo, he finds the thread and the draft waits in Drafts, its card in his answer.
// Open puts it in the composer with his words: on the desktop Drafts, the reply under its
// conversation and his window up on the chat, Back returning to his page; on the phone the
// composer's sheet, and Discard takes it out of Drafts at once, the toast's Undo bringing it back and the card
// following it. He never sends: nothing here presses Send.
import assert from 'node:assert/strict';
import {after} from 'node:test';
import type {DraftsOut} from '@setpoint/shared';
import type {Page} from 'playwright-core';
import {FAKE_ANTHROPIC_KEY, fakeAlfred} from './fakeAlfred.ts';
import type {AlfredTurn, Call} from './fakeAlfred.ts';
import {cleanUp, holdToast, startSetpoint, test, until} from './harness.ts';
import type {Setpoint} from './harness.ts';
import {box, inbox, saveDraft} from './phoneHelpers.ts';

after(cleanUp);

const QUESTION = 'Draft a reply to Theo asking about parking';
const BODY = 'Hi Theo,\n\nIs there parking near the cabin?\n\nThanks!';

/** The reply question: searches Theo, drafts a reply on his thread, then says it's in Drafts. */
function draftsAlfred({question, results}: AlfredTurn): Call {
  const asked = question.split('The user\'s question: ').at(-1)!.trim();
  const searched = results.find(result => 'searched' in result) as {results: {message_id: number}[]} | undefined;
  if (!searched) return {name: 'search_mail', input: {query: 'Theo'}};
  if (!results.some(result => 'ready' in result)) return {name: 'draft_email', input: {owner_instruction: asked, kind: 'reply', message_id: searched.results[0]!.message_id}};
  return {name: 'answer', input: {found: true, text: 'A reply to Theo is in Drafts for you to open, edit and send.', source_ids: [], name: 'Theo · parking'}};
}

async function withAlfred() {
  const fake = await fakeAlfred(draftsAlfred, {writer: () => ({name: 'write_draft', input: {text: BODY}})});
  const setpoint = await startSetpoint({env: {SETPOINT_DEV_AI_URL: fake.url}}).catch(async (error: unknown) => {
    await fake.close();
    throw error;
  });
  await setpoint.api('PUT', '/secrets/anthropic_api_key', {value: FAKE_ANTHROPIC_KEY});
  return {setpoint, stop: async () => {
    await setpoint.stop();
    await fake.close();
  }};
}

/** The drafts to Theo that Drafts lists. */
const theosDrafts = async (setpoint: Setpoint) => (await setpoint.api<DraftsOut>('GET', '/mail/drafts')).drafts.filter(row => row.to.some(one => one.address === 'theo.walsh@example.org'));
const card = (page: Page) => page.getByRole('region', {name: 'Draft reply'});

/** Discard on the card: out of Drafts at once, the card saying so; Undo brings it back under a new id, the card following it. */
async function discardAndUndo(page: Page, setpoint: Setpoint, press: 'click' | 'tap') {
  const [first] = await theosDrafts(setpoint);
  await card(page).getByRole('button', {name: 'Discard'})[press]();
  const toast = await holdToast(page);
  assert.equal(await toast.locator('.txt').textContent(), 'Draft discarded');
  await card(page).locator('.card-sub', {hasText: 'Deleted from Drafts'}).waitFor();
  assert.equal(await card(page).getByRole('button').count(), 0, 'nothing to press on a deleted draft');
  await until('it leaves Drafts', () => theosDrafts(setpoint), rows => rows.length === 0);
  await toast.locator('button', {hasText: 'Undo'})[press]();
  const [back] = await until('it\'s back in Drafts', () => theosDrafts(setpoint), rows => rows.length === 1);
  assert.notEqual(back!.id, first!.id);
  assert.equal(back!.snippet, first!.snippet);
  await card(page).locator('.card-sub', {hasText: 'In Drafts'}).waitFor();
  // The card follows the draft it now is, so Discard there goes to it.
  await until('the card names it', () => page.locator('.draft-prop').getAttribute('data-draft'), id => id === String(back!.id));
}

test('Alfred\'s draft: asked on his page, his reply waits in Drafts with its card; Open shows it on Drafts under its conversation, his window up on the chat, and Discard\'s Undo brings it back', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await setpoint.page({width: 1677, height: 1050});
    await page.goto(`${setpoint.base}/alfred`);
    await page.getByRole('button', {name: 'New chat'}).click();
    await page.getByLabel('Ask Alfred').fill(QUESTION);
    await page.keyboard.press('Enter');
    await card(page).waitFor();
    assert.equal(await card(page).locator('.chip-what').textContent(), 'To Theo Walsh');
    assert.equal(await card(page).locator('.chip-when').textContent(), 'Re: Cabin weekend in November');
    assert.equal(await card(page).locator('.draft-lines').textContent(), 'Hi Theo, Is there parking near the cabin? Thanks!');
    assert.equal(await card(page).locator('.card-sub').textContent(), '· In Drafts');
    assert.deepEqual(await card(page).getByRole('button').allTextContents(), ['Open', 'Discard']);
    const [draft] = await theosDrafts(setpoint);
    assert.equal(draft!.snippet, 'Hi Theo, Is there parking near the cabin? Thanks!');
    assert.equal(draft!.send_state, null, 'it waits, never sent');

    // Open: Drafts, the reply under its conversation with his words in it, his window up on the chat.
    await card(page).getByRole('button', {name: 'Open'}).click();
    const pane = page.getByRole('region', {name: 'Draft', exact: true});
    await pane.locator('.cv-foot .composer').getByRole('textbox', {name: 'Message'}).filter({hasText: 'Is there parking near the cabin?'}).waitFor();
    assert.equal(new URL(page.url()).pathname, `/drafts/${draft!.id}`);
    assert.equal(await pane.locator('.rd-subj').textContent(), 'Re: Cabin weekend in November');
    assert.ok(await pane.locator('.cv > [data-email]').count() > 1, 'the whole conversation above it');
    assert.equal(await page.locator('.cmp-window').count(), 0, 'no window');
    await page.getByRole('region', {name: 'Alfred\'s window'}).getByRole('region', {name: 'Draft reply'}).waitFor();
    // Back returns to his page.
    await page.goBack();
    await until('his page is back, his window gone', () => page.getByRole('region', {name: 'Alfred\'s window'}).count(), count => count === 0);
    await card(page).waitFor();

    await discardAndUndo(page, setpoint, 'click');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('phone Alfred\'s draft: asked from search, its card fits; Open shows it in the composer\'s sheet, and Discard\'s Undo brings it back', async () => {
  const {setpoint, stop} = await withAlfred();
  try {
    const page = await inbox(setpoint);
    await page.locator('.search input').tap();
    await page.keyboard.type(QUESTION);
    await page.locator('.search-list .result').first().waitFor();
    await page.locator('.search-list .ask').tap();
    await card(page).waitFor();
    const shown = await box(page, '.draft-prop');
    const width = page.viewportSize()!.width;
    assert.ok(shown.x + shown.width <= width, `the card (to ${shown.x + shown.width}) is inside the screen (${width})`);

    await card(page).getByRole('button', {name: 'Open'}).tap();
    const sheet = page.getByRole('dialog', {name: 'Reply'});
    await sheet.getByRole('textbox', {name: 'Message'}).filter({hasText: 'Is there parking near the cabin?'}).waitFor();
    await saveDraft(sheet);
    await until('the sheet closes', () => sheet.count(), count => count === 0);

    await discardAndUndo(page, setpoint, 'tap');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});
