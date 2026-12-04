// ⌘K in the browser, its commands: the open email's (Done, Add to calendar's proposal, Mark
// unread, Check in on this and then its check-in) in the right-click menu's four groups, Add to rule…'s list with Esc going back, a wrapping
// label kept inside its row, Go to, Appearance with the current theme ticked, typing finding the commands that only
// have a key, the keyboard cursor, and Esc giving focus back.
import assert from 'node:assert/strict';
import {after} from 'node:test';
import type {AllOut, CheckInsOut, MailCountsOut, MessageOut} from '@setpoint/shared';
import type {Page} from 'playwright-core';
import {cleanUp, rested, startSetpoint, test, until} from './harness.ts';

after(cleanUp);

// The commands, not the Ask Alfred row above them once something is typed (its own checks are alfredAnywhere's and search.spec's).
const items = (page: Page) => page.locator('.palette .item:not(.ask)').allTextContents();
const current = (page: Page) => page.locator('.palette .item.cur').textContent();

async function openNorthwind(page: Page, base: string) {
  await page.goto(`${base}/inbox`);
  await page.locator('.today-row').first().waitFor();
  await page.locator('.list .row:has(b[data-tip^="Interview availability"])').click();
  await page.locator('.rd-subj', {hasText: 'Interview availability for Software Engineer I'}).waitFor();
}

test('⌘K\'s Snooze opens the reader\'s snooze menu once the palette has gone, Tomorrow focused', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openNorthwind(page, setpoint.base);
    await page.keyboard.press('Meta+k');
    await page.locator('.palette').waitFor();
    await page.keyboard.type('snooze');
    await until('Snooze first', () => current(page), text => text === 'SnoozeS');
    await page.keyboard.press('Enter');
    await page.locator('.palette').waitFor({state: 'detached'});
    await page.locator('.rd-tools .snooze-list').waitFor();
    await until('Tomorrow focused', () => page.evaluate(() => document.activeElement?.textContent ?? ''), text => text.startsWith('Tomorrow'));
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('⌘K on an email opened from Snoozed offers Snooze with S, which opens its snooze menu there', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    const all = await setpoint.api<AllOut>('GET', '/mail/all?limit=500');
    const email = all.days.flatMap(day => day.rows).find(one => one.subject.startsWith('Final exam schedule'))!;
    await setpoint.api('POST', `/mail/messages/${email.id}/snooze`, {until: '2026-10-12T16:00:00.000Z'});
    await page.goto(`${setpoint.base}/snoozed/${email.id}`);
    await page.locator('.rd-subj', {hasText: 'Final exam schedule'}).waitFor();
    await page.keyboard.press('Meta+k');
    await page.locator('.palette').waitFor();
    const offered = await items(page);
    assert.ok(offered.includes('SnoozeS'), `Snooze S in ${offered.join()}`);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('⌘K\'s Check in on this on the open email: centred, and once a time sets it, ⌘K names that check-in, as the email\'s menu does', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openNorthwind(page, setpoint.base);
    await page.keyboard.press('Meta+k');
    await page.locator('.palette').waitFor();
    await page.keyboard.type('check in on this');
    await until('Check in on this first', () => current(page), text => text === 'Check in on this');
    await page.keyboard.press('Enter');
    await page.locator('.checkin-sheet').waitFor();
    // With no anchor it keeps its scrim.
    await page.locator('.palette-scrim').waitFor();
    await page.locator('.checkin-sheet [role="menuitem"]', {hasText: 'Tomorrow'}).click();
    await page.locator('.checkin-sheet').waitFor({state: 'detached'});
    await until('set', async () => (await setpoint.api<CheckInsOut>('GET', '/alfred/check-ins')).upcoming.some(one => one.set_from === 'email' && one.what.includes('Interview availability')), set => set);
    // ⌘K takes its rows as it opens, and the page takes in the server's answer a moment after the
    // server holds it, so each read opens ⌘K afresh.
    const reopened = async () => {
      await page.keyboard.press('Meta+k');
      await page.locator('.palette').waitFor();
      const offered = await items(page);
      await page.keyboard.press('Escape');
      await page.locator('.palette').waitFor({state: 'detached'});
      return offered;
    };
    await until('its check-in named', reopened, offered => offered.includes('Check-in · Tomorrow 9:00 AM') && !offered.includes('Check in on this'));
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('the open email\'s commands: Done, Add to calendar and Mark unread, and Esc gives focus back', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openNorthwind(page, setpoint.base);
    const id = Number(new URL(page.url()).pathname.split('/').at(-1));

    // Esc closes it, and focus is where it was.
    await page.locator('.rd-tools .tool', {hasText: 'Trash'}).focus();
    await page.keyboard.press('Meta+k');
    await page.locator('.palette input').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'INPUT');
    await page.keyboard.press('Escape');
    await page.locator('.palette').waitFor({state: 'detached'});
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'TrashE');
    assert.equal(await page.locator('.pane:not(.idle)').count(), 1, 'Esc closed only the palette');

    // Add to calendar opens the proposal card, as the reader's button does.
    await page.keyboard.press('Meta+k');
    await page.keyboard.type('add to cal');
    assert.deepEqual(await items(page), ['Add to calendar']);
    await page.keyboard.press('Enter');
    await page.locator('.prop').waitFor();

    // Mark unread: the email is unread again, and the reader closes.
    await page.keyboard.press('Meta+k');
    await page.keyboard.type('unread');
    await page.keyboard.press('Enter');
    await page.locator('.pane:not(.idle)').waitFor({state: 'detached'});
    await until('unread again', () => setpoint.api<MessageOut>('GET', `/mail/messages/${id}`), message => message.unread);

    // Done, with the cursor moved down and back.
    await page.locator('.list .row:has(b[data-tip^="Interview availability"])').click();
    await page.locator('.rd-subj', {hasText: 'Interview availability'}).waitFor();
    await page.keyboard.press('Meta+k');
    await page.keyboard.press('ArrowDown');
    assert.equal(await current(page), 'TrashE');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await until('Done', () => setpoint.api<MailCountsOut>('GET', '/mail/counts'), counts => counts.attention === 2);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

// A list's rows with "---" where a hairline parts two groups.
const grouped = (page: Page, rows: string) => page.locator(rows).evaluateAll(nodes => nodes
  .map(node => (node.classList.contains('menu-sep') ? '---' : node.textContent!)));

test('This email\'s rows come in four groups, as the right-click menu\'s do; Add to rule… lists New rule and the ranked rules, each with its whole rule line as its tip, and Esc goes back', async () => {
  const setpoint = await startSetpoint({fixtures: ['mail-rules'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openNorthwind(page, setpoint.base);
    await page.keyboard.press('Meta+k');
    const email = '.palette [role="group"][aria-label="This email"] > :is(.item, .menu-sep)';
    await page.locator(email).first().waitFor();
    assert.deepEqual(await grouped(page, email), [
      'DoneH', 'TrashE', 'PinP', 'SnoozeS', 'Open in GmailO', '---', 'ReplyR', 'ForwardF', '---', 'Add to calendar', 'Add as task', 'Check in on this', '---', 'Add to rule…', 'Mark unread⇧U',
    ]);

    // Add to rule…: its list in This email's place. Rules sending to Attention first (none here:
    // university.edu's asks for words in the subject), then the rest in their order.
    await page.locator('.palette .item', {hasText: 'Add to rule…'}).click();
    await page.locator('.palette .cmdk-label', {hasText: 'Add to rule'}).waitFor();
    assert.deepEqual(await grouped(page, '.palette [role="group"] > :is(.item, .menu-sep)'), [
      'New rule from northwind.example…', '---', 'FYI · Money — woodgrovebank.example', 'Noise — news.fabrikam.com', '---', 'All rules…',
    ]);
    // Each has its whole rule line as its tip.
    const rule = page.locator('.palette .item', {hasText: 'woodgrovebank.example'});
    assert.equal(await rule.getAttribute('data-tip'), 'From woodgrovebank.example → FYI · Money');
    // Esc goes back, the cursor on Add to rule…, and closes from there.
    await page.keyboard.press('Escape');
    await page.locator('.palette .cmdk-label', {hasText: 'This email'}).waitFor();
    assert.equal(await current(page), 'Add to rule…');
    await page.keyboard.press('Escape');
    await page.locator('.palette').waitFor({state: 'detached'});
    assert.equal(await page.locator('.pane:not(.idle)').count(), 1, 'the email still open');

    // A lane's name finds no rule: the rules are Add to rule…'s.
    await page.keyboard.press('Meta+k');
    await page.keyboard.type('money');
    await page.locator('.palette .item.ask').waitFor();
    assert.deepEqual((await items(page)).filter(text => text.includes('woodgrovebank')), []);
    await page.keyboard.press('Escape');

    // The right-click menu on its row: the same groups, with Open first and Copy last of their own.
    await page.locator('.list .row:has(b[data-tip^="Interview availability"])').click({button: 'right'});
    const menu = '.ctx-menu > :is(.menu-i, .menu-sep)';
    await page.locator(menu).first().waitFor();
    assert.deepEqual(await grouped(page, menu), [
      'Open↵', '---', 'DoneH', 'TrashE', 'PinP', 'Snooze', 'Open in GmailO', '---', 'ReplyR', 'ForwardF', '---', 'Add to calendar', 'Add as task', 'Check in on this', 'Ask about this email',
      '---', 'Add to rule…', 'Mark unread⇧U', '---', 'Copy sender address',
    ]);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a label that wraps stays inside its row, clear of the next', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openNorthwind(page, setpoint.base);
    await page.keyboard.press('Meta+k');
    await page.locator('.palette .item').first().waitFor();
    // A narrow palette, so This email's longer labels wrap.
    await page.evaluate(() => document.querySelector<HTMLElement>('.palette')!.style.setProperty('--palette', '150px'));
    const rows = await rested(() => page.locator('.palette [role="group"][aria-label="This email"] .item').evaluateAll(nodes => nodes.map(node => {
      const row = node.getBoundingClientRect();
      const words = [...node.querySelectorAll(':scope > span:not(.kbd)')].map(span => span.getBoundingClientRect());
      return {label: node.textContent, top: row.top, bottom: row.bottom, wraps: words.some(box => box.height > 24),
        inside: words.every(box => box.top >= row.top && box.bottom <= row.bottom)};
    })));
    assert.ok(rows.some(row => row.wraps), 'a label wraps');
    for (const [index, row] of rows.entries()) {
      assert.ok(row.inside, `${row.label} inside its row`);
      const next = rows[index + 1];
      if (next) assert.ok(next.top >= row.bottom, `${row.label} clear of ${next.label}`);
    }
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Go to, Appearance, and typing finds the commands that only have a key', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.list .row').first().waitFor();
    await page.keyboard.press('Meta+k');
    // No email open: Go to and Appearance only.
    assert.deepEqual(await page.locator('.palette .cmdk-label').allTextContents(), ['Go to', 'Appearance']);
    await page.keyboard.type('new');
    // Settings › News is found by its name too.
    // The Inbox's Go to next unread too, by its keyword, its key U.
    assert.deepEqual(await items(page), ['News3', 'Go to next unreadU', 'New messageC', 'New eventC', 'New taskD', 'Settings › News']);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/calendar\/new\?kind=task/);
    await page.locator('.editor').waitFor();

    // Light, then Night, each ticked once chosen.
    await page.keyboard.press('Meta+k');
    await page.keyboard.type('light');
    await page.keyboard.press('Enter');
    await until('Light', () => page.evaluate(() => document.documentElement.dataset.theme), theme => theme === 'light');
    await page.keyboard.press('Meta+k');
    assert.equal(await page.locator('.palette .item:not(.ask)', {hasText: 'Light'}).locator('.tick').count(), 1);
    await page.keyboard.type('dark');
    assert.deepEqual(await items(page), ['Night']);
    await page.keyboard.press('Enter');
    await until('Night', () => page.evaluate(() => document.documentElement.dataset.theme), theme => theme === 'night');
    assert.equal(await page.evaluate(() => localStorage.getItem('setpoint.theme')), 'night');

    // Go to Inbox, then Settings.
    await page.keyboard.press('Meta+k');
    await page.keyboard.type('inbox');
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/inbox$/);
    await page.keyboard.press('Meta+k');
    await page.keyboard.type('settings');
    await page.keyboard.press('Enter');
    await page.locator('.settings').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.settings').waitFor({state: 'detached'});

    // Mark all as read and Sign out are found by typing.
    await page.keyboard.press('Meta+k');
    await page.keyboard.type('mark all');
    assert.deepEqual(await items(page), ['Mark all as read⇧I']);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('sign');
    assert.deepEqual(await items(page), ['Sign out']);
    await page.keyboard.press('Enter');
    await page.locator('.settings').getByRole('group', {name: 'Sign out of Setpoint?'}).getByRole('button', {name: /Sign out/}).click();
    await page.locator('.sign-in').waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('⌘K goes to Drafts, and New message on Calendar opens a new message with the caret in To', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.list .row').first().waitFor();
    await page.keyboard.press('Meta+k');
    await page.keyboard.type('drafts');
    assert.deepEqual(await items(page), ['Drafts']);
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/drafts$/);

    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.cal-month .cell').first().waitFor();
    await page.keyboard.press('Meta+k');
    await page.keyboard.type('new message');
    assert.deepEqual(await items(page), ['New messageC']);
    await page.keyboard.press('Enter');
    await page.locator('.cmp-window .composer').waitFor();
    assert.equal(await page.locator('.cmp-window .cmp-title-text').textContent(), 'New message');
    await until('the caret is in To', () => page.evaluate(() => document.activeElement?.getAttribute('aria-label')), label => label === 'To');
    assert.match(page.url(), /\/calendar$/, 'it opens over Calendar');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('typing what a Settings section holds finds it: "rules" opens Mail, "push" Notifications, "keys" AI, "projects" and "buffer" Calendar', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.list .row').first().waitFor();
    for (const [typed, section] of [['rules', 'Mail'], ['push', 'Notifications'], ['keys', 'AI'], ['passkeys', 'Security'], ['projects', 'Calendar'], ['buffer', 'Calendar']] as const) {
      await page.keyboard.press('Meta+k');
      await page.keyboard.type(typed);
      assert.deepEqual(await items(page), [`Settings › ${section}`], typed);
      await page.keyboard.press('Enter');
      await page.locator('.settings .set-title', {hasText: section}).waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.settings').waitFor({state: 'detached'});
    }
    // With nothing found, asking Alfred is the only row, and has the cursor.
    await page.keyboard.press('Meta+k');
    await page.keyboard.type('zebra');
    await page.locator('.palette .item.ask.cur', {hasText: 'Ask Alfred · zebra'}).waitFor();
    assert.deepEqual(await items(page), []);
    assert.equal(await page.locator('.palette .none').count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Sign out from ⌘K opens Settings asking at its foot, and the Enter that asked doesn\'t answer; Esc cancels it, Settings staying, Enter signs out', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/inbox`);
    await page.locator('.list .row').first().waitFor();
    await page.keyboard.press('Meta+k');
    await page.keyboard.type('sign out');
    await page.keyboard.press('Enter');
    const ask = page.locator('.settings').getByRole('group', {name: 'Sign out of Setpoint?'});
    await ask.waitFor();
    // Nothing happens to wait for: asking signs nothing out.
    await page.waitForTimeout(300);
    await setpoint.idle();
    assert.equal(await page.locator('.sign-in').count(), 0, 'still signed in');
    // Esc cancels it, and Settings stays open with Sign out back in its place.
    await page.keyboard.press('Escape');
    await ask.waitFor({state: 'detached'});
    await page.locator('.settings .set-nav .nav.foot', {hasText: 'Sign out'}).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.settings').waitFor({state: 'detached'});
    // Asked again, Enter answers it.
    await page.keyboard.press('Meta+k');
    await page.keyboard.type('sign out');
    await page.keyboard.press('Enter');
    await ask.waitFor();
    await page.keyboard.press('Enter');
    await page.locator('.sign-in').waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});
