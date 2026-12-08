// Settings in the browser, each page saving:
// - the modal itself (⌘,, Esc, not in the address bar, a link straight to a page, Reconnect)
// - Accounts (colour, rename, order, Connect Gmail's "not configured", Connect iCloud's form)
// - Mail (a rule, a rule edited in its row, Undo on a learned rule, an after-sorting rule, a domain,
//   code expiry)
// - Notifications (switches waiting for a device, push's state, Send test, defaults; Web Push devices,
//   and a tapped notification routed in the open window)
// - Calendar (a calendar hidden, Home, weather, and calendar colours written to Google, waiting,
//   refused, tried again and changed back)
// - Todoist (project colours, the same way, and the task rings that take them)
// - AI (a key set write-only, a model), Appearance, and Security's recovery codes.
// The passkey ceremony is in passkey.spec.ts.
// Settings › News (sources by section, read-only, no key row) and AI's News group (its models, the
// cap, this month and its usage), and the cap reached. Places' zone line from Home Assistant's push,
// on the desktop and the phone. Narrow windows are otherwise the sweep's.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after} from 'node:test';
import {GOOGLE_COLOUR_NAMES, googleColourLabel} from '@setpoint/shared';
import type {AccountOut, AfterRuleOut, AiOut, CalendarOut, MailConversationOut, MessageOut, NewsSourcesOut, NotifyStatusOut, RuleOut, SecretOut, Settings, TodoistProjectOut, TrustedDomainOut} from '@setpoint/shared';
import type {Locator, Page} from 'playwright-core';
import {FAKE_ANTHROPIC_KEY, fakeAlfred} from './fakeAlfred.ts';
import {choose, cleanUp, rested, startSetpoint, test, until} from './harness.ts';

after(cleanUp);

/** The Inbox under Settings, loaded, then Settings at `page` (from its address, as a link would). */
async function openAt(page: Page, base: string, settingsPage: string) {
  await page.goto(`${base}/settings/${settingsPage}`);
  await page.locator('.settings').waitFor();
  await page.waitForURL(/\/inbox$/);
  await page.locator('.list .row').first().waitFor();
  await page.locator('.today-row').first().waitFor();
}

const settled = <T,>(what: string, read: () => Promise<T>, check: (value: T) => boolean) => until(what, read, check, 5000);

/**
 * A file the dev provider waits on while it's there (SETPOINT_DEV_PROVIDER_HOLD). So a change stays
 * pending, its spinner up, for as long as the check reads it, rather than the provider's 600 ms.
 * Starts held.
 */
function providerHold() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setpoint-hold-'));
  const file = path.join(dir, 'hold');
  fs.writeFileSync(file, '');
  return {
    file,
    hold: () => fs.writeFileSync(file, ''),
    release: () => fs.rmSync(file, {force: true}),
    remove: () => fs.rmSync(dir, {recursive: true, force: true}),
  };
}

test('each source says its state: checked, stopped as of when, failing in the provider\'s words, needing sign-in; the failing rows are marked', async () => {
  const setpoint = await startSetpoint({fixtures: ['needs-reconnect', 'stale-personal', 'failing-work', 'checked', 'stale-todoist'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'accounts');
    const account = (label: string) => page.locator('.settings [data-account]', {hasText: label});
    await account('Personal').locator('.state').getByText('Checks stopped, as of 9:14 PM').waitFor();
    await account('Work').locator('.state').getByText('Down (backend error)').waitFor();
    // A failing row is marked, as a row needing sign-in is.
    assert.deepEqual(await page.locator('.settings .set-row.warn[data-account]').evaluateAll(rows => rows.map(row => row.textContent!.match(/^(Business|Work)/)?.[0])), ['Business', 'Work']);
    // Todoist's row in Sources, its connection's only place, and Settings › News with the seed's FOX 11 failing.
    await page.locator('.settings [data-source="todoist"] .state.stale').getByText('Checks stopped, as of 8:40 AM').waitFor();
    await page.locator('.settings .set-nav .nav', {hasText: 'News'}).click();
    await page.locator('.settings .news-src.warn', {hasText: 'FOX 11'}).waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Settings › News, after Calendar, its warning glyph while FOX 11 fails; sources by section, read-only', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'news');
    const fox = page.locator('.settings .news-src', {hasText: 'FOX 11'});
    await fox.waitFor();
    // The nav in its order (Jobs's page is jobsStates.spec.ts's).
    assert.deepEqual(await page.locator('.settings .set-nav .nav').allTextContents(), ['Accounts', 'Mail', 'Calendar', 'Tasks', 'Places', 'News', 'Jobs', 'Alfred', 'Notifications', 'AI', 'Appearance', 'Security', 'Sign out']);
    // ↑ ↓ walk the nav in its order, wrapping at the ends, all the way round to News.
    await page.locator('.settings .set-nav .nav.on').focus();
    for (const [key, next] of [...['Jobs', 'Alfred', 'Notifications', 'AI', 'Appearance', 'Security', 'Accounts', 'Mail', 'Calendar', 'Tasks', 'Places', 'News'].map(name => ['ArrowDown', name]), ['ArrowUp', 'Places'], ['ArrowDown', 'News']]) {
      await page.keyboard.press(key!);
      await page.locator('.settings .set-nav .nav.on', {hasText: new RegExp(`^${next}$`)}).waitFor();
    }
    assert.equal(await page.locator('.settings .set-nav .nav.on').textContent(), 'News');
    assert.equal(await page.locator('.settings .set-nav .nav', {hasText: 'News'}).locator('.warn').count(), 1, 'News carries the warning glyph');
    // The head's counts, then one group per section with its count, and no Keys group.
    const sources = await setpoint.api<NewsSourcesOut>('GET', '/news/sources');
    assert.equal(await page.locator('.settings .set-head .head-note').textContent(), `${sources.articles_today} articles today · ${sources.stories_on_page} stories`);
    assert.deepEqual(await page.locator('.settings .set-label').allTextContents(),
      sources.sections.map(({section, sources: list}) => `${{local: 'Local', tech: 'Tech', ai: 'AI', general: 'General'}[section]} ${list.length}`));
    // FOX 11 says it's failing, and why. The rest say when they were checked.
    assert.equal(await fox.locator('.state').textContent(), 'Refusing Setpoint since 6:02 AM');
    assert.equal(await fox.locator('.state').getAttribute('data-tip'), 'Refusing Setpoint since 6:02 AM · 404 Not Found', 'its words, then its code');
    const ktla = page.locator('.settings .news-src', {hasText: 'KTLA'});
    assert.deepEqual(await ktla.evaluate(element => [element.querySelector('.t')?.textContent, element.querySelector('.s')?.textContent, element.querySelector('.prov')?.textContent, element.querySelector('.state')?.textContent]),
      ['KTLA · Local news', 'Feed, summary only', 'Every 15 min', 'Checked 9:10 AM']);
    assert.equal(await page.locator('.settings .news-src', {hasText: 'National Weather Service'}).locator('.prov').textContent(), 'Every 5 min');
    assert.equal(await page.locator('.settings .set-main').locator('.switch, .handle, [draggable="true"]').count(), 0, 'read-only: no handles, no switches');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Settings › AI with News: its models, the monthly cap, this month on its meter, and the month\'s usage', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'ai');
    const amount = page.locator('.settings .amount');
    await amount.waitFor();
    assert.equal(await amount.textContent(), '$18.40 of $40');
    // Jobs's group follows News's (its own check is jobsStates.spec.ts's).
    assert.deepEqual(await page.locator('.settings .set-label').evaluateAll(labels => labels.map(label => label.firstChild!.textContent)), ['Keys', 'Mail', 'News', 'Jobs', 'Usage this month']);
    const news = page.locator('.settings .set-sec', {has: page.locator('.set-label', {hasText: /^News$/})});
    assert.deepEqual(await news.locator('.set-row .t').allTextContents(), ['Articles and grouping', 'Stories and ranking', 'Monthly cap', 'This month']);
    assert.deepEqual(await news.locator('.val').allTextContents(), ['Claude Haiku 5.5', 'Claude Sonnet 5.5']);
    assert.equal(await news.getByRole('button', {name: 'Monthly cap', exact: true}).textContent(), '$40');
    // How far the meter fills is capMeter's, a table in news.test.ts. Its width on screen is by eye.
    const meter = news.locator('.meter');

    // Usage this month: Triage, Search terms, Search reading, Alfred, Help me write (none in the seed), News and Jobs, News and Jobs in their parts.
    const usage = page.locator('.settings .set-sec', {has: page.locator('.set-label', {hasText: 'Usage this month'})});
    assert.deepEqual(await usage.locator('.set-row').evaluateAll(rows => rows.map(element => [element.querySelector('.t')?.textContent, element.querySelector('.s')?.textContent, element.querySelector('.cost')?.textContent])), [
      ['Triage', '1,214 calls · 2.4M tokens in · 49k out', '$2.10'],
      ['Search terms', '312 calls · 468k tokens in · 11k out', '$0.04'],
      ['Search reading', '48 calls · 60k tokens in · 2k out', '$0.01'],
      ['Alfred', '18 calls · 112k tokens in · 8k out', '$0.85'],
      ['Help me write', '0 calls · 0 tokens in · 0 out', '$0.00'],
      ['News', 'Articles $1.90 · grouping $1.20 · stories $13.10 · ranking $2.20', '$18.40'],
      ['Jobs', 'Emails $0.62 · finding JDs $2.71 · reading JDs $0.52 · no cap', '$3.85'],
    ]);
    // The month's total in the label.
    assert.equal(await usage.locator('.set-label .r').textContent(), '$25.25');

    // The cap is editable, and it saves through PATCH /api/settings. From 90%
    // of it the meter is near, before the cap is reached. Under that, it is plain again.
    await choose(page, 'Monthly cap', '$20');
    await amount.filter({hasText: '$18.40 of $20'}).waitFor();
    assert.match(await meter.getAttribute('class') ?? '', /\bnear\b/);
    await choose(page, 'Monthly cap', '$50');
    await settled('the cap saved', () => setpoint.api<Settings>('GET', '/settings'), value => value.news.monthly_cap_usd === 50);
    await amount.filter({hasText: '$18.40 of $50'}).waitFor();
    assert.equal(await meter.getAttribute('class'), 'meter');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('at the cap, This month says so; a higher cap takes it back', async () => {
  const setpoint = await startSetpoint({fixtures: ['news-capped'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'ai');
    const month = page.locator('.settings .set-row', {has: page.locator('.amount')});
    await month.locator('.amount', {hasText: '$40.40 of $40'}).waitFor();
    const line = month.locator('.s .caution');
    assert.equal(await line.textContent(), 'Cap reached, summaries use Claude Haiku 5.5 until Nov 1');
    await choose(page, 'Monthly cap', '$50');
    await month.locator('.amount', {hasText: '$40.40 of $50'}).waitFor();
    await line.waitFor({state: 'detached'});
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

// A long page keeping its title, × and a section's label in place as it scrolls is CSS, by eye.
test('the modal: ⌘, and the sidebar open it over the page, not in the address bar; Esc closes; the bar\'s Reconnect goes straight to Google for its one Gmail account', async () => {
  const setpoint = await startSetpoint({fixtures: ['needs-reconnect'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.ev').first().waitFor();
    await page.keyboard.press('Meta+,');
    await page.locator('.settings').waitFor();
    assert.equal(new URL(page.url()).pathname, '/calendar', 'the page under it keeps the address');
    // The current page is marked, with the keys in the nav, opened with ⌘, or after ↓.
    const current = page.locator('.settings .set-nav .nav.on');
    const currentFill = async () => current.evaluate(nav => [nav.textContent, document.activeElement === nav]);
    await until('Accounts marked, with the keys on it', currentFill, now => JSON.stringify(now) === JSON.stringify(['Accounts', true]));
    // ↓ in the nav changes page. Keys inside never reach the page (2 would go to Calendar, J would move a cursor).
    // ↓ from Accounts is Mail, the middle group's first.
    await page.keyboard.press('ArrowDown');
    await page.locator('.settings .set-title', {hasText: 'Mail'}).waitFor();
    await until('Mail marked, with the keys on it', currentFill, now => JSON.stringify(now) === JSON.stringify(['Mail', true]));
    await page.keyboard.press('1');
    assert.equal(new URL(page.url()).pathname, '/calendar');

    await page.keyboard.press('Escape');
    await page.locator('.settings').waitFor({state: 'detached'});
    // The scrim closes it too.
    await page.locator('.sb-foot .nav', {hasText: 'Settings'}).click();
    await page.locator('.settings').waitFor();
    await page.mouse.click(40, 500);
    await page.locator('.settings').waitFor({state: 'detached'});

    // Back from Google's consent with a refusal: Accounts opens, and the toast says so.
    await page.goto(`${setpoint.base}/settings/accounts?error=access_denied`);
    await page.locator('.settings .set-title', {hasText: 'Accounts'}).waitFor();
    await page.locator('.toast', {hasText: 'Gmail couldn’t be connected, access denied'}).waitFor();
    // The toast sits above Settings and its scrim, not under them.
    assert.equal(await rested(() => page.locator('.toast').evaluate(toast => {
      const box = toast.getBoundingClientRect();
      return toast.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    })), true);
    await page.keyboard.press('Escape');

    // The bar's Reconnect goes straight to Google's sign-in for the one Gmail account needing it, not
    // to Settings first. Google stands in as an address back here.
    await page.goto(`${setpoint.base}/inbox`);
    const business = (await setpoint.api<AccountOut[]>('GET', '/accounts')).find(account => account.label === 'Business')!;
    await page.route('**/api/accounts/gmail/authorize', route => route.fulfill({json: {url: `${setpoint.base}/inbox?consented`}}));
    const asked = page.waitForRequest(request => request.url().endsWith('/api/accounts/gmail/authorize'));
    await page.locator('.hbar.caution .act').click();
    assert.deepEqual((await asked).postDataJSON(), {account_id: business.id});
    await page.waitForURL(/\/inbox\?consented$/);
    await page.unroute('**/api/accounts/gmail/authorize');
    assert.equal(await page.locator('.settings').count(), 0, 'not Settings first');
    await page.locator('.sb-foot .nav', {hasText: 'Settings'}).click();
    await page.locator('.settings .set-title', {hasText: 'Accounts'}).waitFor();
    await page.keyboard.press('Meta+f');
    assert.equal(await page.evaluate(() => document.activeElement?.closest('.settings') !== null), true, '⌘F doesn\'t reach the Inbox\'s search');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Accounts: colour, rename and order save; Connect Gmail says Google isn\'t set up here; Connect iCloud asks for an app password', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'accounts');
    const accounts = () => setpoint.api<AccountOut[]>('GET', '/accounts');
    const business = page.locator('.settings [data-account]', {hasText: 'Business'});

    await business.locator('.sw').first().click();
    await page.locator('.settings .swatches .sw[aria-label="cyan"]').click();
    await settled('Business is cyan', accounts, list => list.find(account => account.label === 'Business')?.colour === 'cyan');

    await business.getByRole('button', {name: 'Business options'}).click();
    await page.getByRole('menuitem', {name: 'Rename'}).click();
    await page.locator('.settings input[name="label"]').fill('Studio');
    await page.keyboard.press('Enter');
    await settled('renamed', accounts, list => list.some(account => account.label === 'Studio'));

    // ↓ on Studio's handle moves it below Personal.
    await page.locator('.settings .handle[aria-label="Move Studio"]').focus();
    await page.keyboard.press('ArrowDown');
    await settled('reordered', accounts, list => list.sort((a, b) => a.position - b.position).map(account => account.label).slice(0, 2).join() === 'Personal,Studio');

    const authorize = page.waitForRequest(request => request.url().endsWith('/api/accounts/gmail/authorize') && request.method() === 'POST');
    await page.getByRole('button', {name: 'Connect Gmail'}).click();
    await authorize;
    await page.locator('.settings .line.failed', {hasText: 'Google sign-in isn\'t set up on this Setpoint'}).waitFor();

    await page.getByRole('button', {name: 'Connect iCloud'}).click();
    await page.locator('.settings input[name="password"]').waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Mail: a long list of trusted domains shows some and Show all, a rule added, a learned rule undone, a domain untrusted, the code expiry changed', async () => {
  const setpoint = await startSetpoint({fixtures: ['mail-rules'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'mail');
    await page.locator('.settings .dom', {hasText: 'Show all 78'}).waitFor();
    const rules = () => setpoint.api<RuleOut[]>('GET', '/mail/rules');

    await page.getByRole('button', {name: 'Add rule'}).click();
    await page.locator('.settings input[name="from"]').fill('alerts.contoso.example');
    // "and…" adds a filter, which then leaves the menu.
    await page.getByRole('button', {name: 'and…'}).click();
    await page.getByRole('menuitem', {name: 'Subject doesn’t contain'}).click();
    await page.getByRole('textbox', {name: 'Subject doesn’t contain'}).fill('digest');
    await page.getByRole('button', {name: 'and…'}).click();
    assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['Subject contains', 'Sender name contains', 'Sender name doesn’t contain', 'Body contains', 'Body doesn’t contain']);
    await page.keyboard.press('Escape');
    await choose(page, 'Send to', 'FYI · Security');
    // Its actions under Send to: Mark read's switch, and Trash's six presets.
    await page.getByRole('switch', {name: 'Mark read'}).click();
    assert.deepEqual(await page.getByRole('radiogroup', {name: 'Trash'}).getByRole('radio').allTextContents(), ['Never', 'Now', '15 min', '1 hour', '1 day', '1 week']);
    await page.getByRole('radio', {name: '1 day'}).click();
    await page.getByRole('button', {name: 'Add', exact: true}).click();
    await settled('the new rule', rules, list => list.some(rule => rule.match.from_domains?.[0] === 'alerts.contoso.example' && rule.match.subject_excludes?.[0] === 'digest' && rule.kind === 'security' && rule.mark_read && rule.trash === '1d'));
    await page.locator('.settings .rule', {hasText: 'FYI · Security, mark read, trash after 1 day'}).waitFor();
    // A rule's menu turns it off and back on.
    const added = page.locator('.settings .set-row', {hasText: 'alerts.contoso.example'});
    await added.getByRole('button', {name: 'Rule options'}).click();
    await page.getByRole('menuitem', {name: 'Turn off'}).click();
    await settled('the rule off', rules, list => list.some(rule => rule.match.from_domains?.[0] === 'alerts.contoso.example' && !rule.enabled));
    await added.locator('.when', {hasText: 'Off'}).waitFor();
    await added.getByRole('button', {name: 'Rule options'}).click();
    await page.getByRole('menuitem', {name: 'Turn on'}).click();
    await settled('the rule on', rules, list => list.some(rule => rule.match.from_domains?.[0] === 'alerts.contoso.example' && rule.enabled));

    await page.locator('.settings .set-row', {hasText: 'Northwind newsletters'}).getByRole('button', {name: 'Undo'}).click();
    await settled('Undo', rules, list => !list.some(rule => rule.match.organisation === 'Northwind'));

    await page.locator('.settings .mini-field input').fill('woodgrovebank');
    assert.deepEqual(await page.locator('.settings .dom').allTextContents(), ['woodgrovebank.example']);
    await page.getByRole('button', {name: 'Remove woodgrovebank.example'}).click();
    await settled('untrusted', () => setpoint.api<TrustedDomainOut[]>('GET', '/mail/trusted-domains'), list => list.length === 77);
    await page.locator('.settings .set-row', {hasText: 'No domain matches'}).waitFor();

    await page.getByRole('radio', {name: '30 min'}).click();
    await settled('code expiry', () => setpoint.api<Settings>('GET', '/settings'), settings => settings.mail.code_expiry_minutes === 30);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Mail: After sorting sits between Rules and Learned rules; a rule added, a second for its lane refused, one edited in its row, turned off and deleted, each at the server', async () => {
  const setpoint = await startSetpoint({fixtures: ['mail-rules'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'mail');
    const rules = () => setpoint.api<AfterRuleOut[]>('GET', '/mail/after-rules');
    await page.locator('.settings .set-row', {hasText: 'Northwind newsletters'}).waitFor();
    const labels = await page.locator('.settings .set-label').allTextContents();
    assert.deepEqual(labels.filter(label => /^(Rules|After sorting|Learned rules)/.test(label)).map(label => label.replace(/Add.*$/, '')), ['Rules', 'After sorting', 'Learned rules']);
    const section = page.locator('.settings .set-sec', {has: page.locator('.set-label', {hasText: 'After sorting'})});
    // The fixture's rule, its line whole, at the modal's narrowest too.
    const fixtureRule = section.locator('.rule', {hasText: 'FYI · Deliveries'}).filter({hasText: 'Mark read, trash after 1 week'});
    await fixtureRule.waitFor();
    const width = page.viewportSize()!;
    await page.setViewportSize({width: 820, height: width.height});
    assert.deepEqual(await fixtureRule.locator('.send, .ell').evaluateAll(parts => parts.filter(part => part.scrollWidth > part.clientWidth + 1).map(part => part.textContent)), []);
    await page.setViewportSize(width);

    await section.getByRole('button', {name: 'Add after-sorting rule'}).first().click();
    await section.locator('form').getByRole('button', {name: 'Add', exact: true}).click();
    const [noise] = await settled('Noise → Mark read', rules, list => list.length === 2 && list[0]!.lane === 'noise' && list[0]!.mark_read && list[0]!.trash === 'never');
    await section.locator('.rule', {hasText: 'Noise'}).filter({hasText: 'Mark read'}).waitFor();
    await section.locator(`[data-after-rule="${noise!.id}"] .when`, {hasText: 'None this month'}).waitFor();

    // One rule per lane and kind: the form says so and stays open.
    await section.getByRole('button', {name: 'Add after-sorting rule'}).first().click();
    await section.locator('form').getByRole('button', {name: 'Add', exact: true}).click();
    await section.getByRole('alert').filter({hasText: 'There’s already a rule for Noise.'}).waitFor();
    await section.locator('form').getByRole('button', {name: 'Cancel'}).click();

    // Edit turns the row into the form: FYI · Updates, trashed after a week.
    const row = section.locator(`[data-after-rule="${noise!.id}"]`);
    await row.getByRole('button', {name: 'Rule options'}).click();
    await page.getByRole('menuitem', {name: 'Edit'}).click();
    await choose(page, 'Lane', 'FYI');
    await choose(page, 'Kind', 'Updates');
    await section.getByRole('switch', {name: 'Mark read'}).click();
    await section.getByRole('radio', {name: '1 week'}).click();
    await section.getByRole('button', {name: 'Save'}).click();
    const edited = (list: AfterRuleOut[]) => list.find(one => one.id === noise!.id);
    await settled('FYI · Updates → Trash after 1 week', rules, list => edited(list)?.lane === 'fyi' && edited(list)?.kind === 'updates' && !edited(list)?.mark_read && edited(list)?.trash === '1w');
    await row.locator('.rule', {hasText: 'FYI · Updates'}).filter({hasText: 'Trash after 1 week'}).waitFor();

    await row.getByRole('button', {name: 'Rule options'}).click();
    await page.getByRole('menuitem', {name: 'Turn off'}).click();
    await settled('the rule off', rules, list => edited(list)?.enabled === false);
    await row.locator('.when', {hasText: 'Off'}).waitFor();
    await row.getByRole('button', {name: 'Rule options'}).click();
    await page.getByRole('menuitem', {name: 'Delete'}).click();
    await settled('the rule gone', rules, list => list.length === 1 && !edited(list));
    await row.waitFor({state: 'detached'});
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Mail: after "FYI → Mark read" is added, new mail the model sorts into FYI arrives read, and the rule counts it', async () => {
  const fake = await fakeAlfred(() => ({name: 'answer', input: {}}), {triage: {'Re: Cabin weekend in November': 'Wants a $50 cleaning deposit each'}});
  const setpoint = await startSetpoint({clock: 'frozen', fixtures: ['summary-rewrite'], env: {SETPOINT_DEV_AI_URL: fake.url}}).catch(async (error: unknown) => {
    await fake.close();
    throw error;
  });
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'mail');
    const section = page.locator('.settings .set-sec', {has: page.locator('.set-label', {hasText: 'After sorting'})});
    // None yet: the empty line's Add opens the form.
    await section.locator('.set-empty', {hasText: 'Mark read or trash mail once it lands in Noise or FYI'}).getByRole('button', {name: 'Add after-sorting rule'}).click();
    await choose(page, 'Lane', 'FYI');
    await section.locator('form').getByRole('button', {name: 'Add', exact: true}).click();
    const [rule] = await settled('FYI → Mark read', () => setpoint.api<AfterRuleOut[]>('GET', '/mail/after-rules'), list => list.length === 1);

    // Theo's email waits in Unsorted. It arrives as the rule is saved (the clock is frozen), and the key lets triage sort it.
    const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
    try {
      database.exec('PRAGMA busy_timeout = 5000');
      database.prepare('UPDATE messages SET received_at = ? WHERE provider_id = ?').run(rule!.created_at, 'fixture-cabin-rewrite');
    } finally {
      database.close();
    }
    await setpoint.api('PUT', '/secrets/anthropic_api_key', {value: FAKE_ANTHROPIC_KEY});
    const all = await setpoint.api<{days: {rows: MessageOut[]}[]}>('GET', '/mail/all?limit=500');
    const cabin = all.days.flatMap(day => day.rows).find(row => row.from_name === 'Theo Walsh')!;
    const newest = () => setpoint.api<MailConversationOut>('GET', `/mail/conversations/${cabin.id}`).then(conversation => conversation.emails.at(-1)!);
    const sorted = await settled('Theo\'s email sorted', newest, email => email.lane !== null);
    assert.deepEqual([sorted.subject, sorted.lane, sorted.unread], ['Re: Cabin weekend in November', 'fyi', false]);
    await settled('the rule\'s count', () => setpoint.api<AfterRuleOut[]>('GET', '/mail/after-rules'), list => list[0]?.matches_this_month === 1);
    await openAt(page, setpoint.base, 'mail');
    await section.locator('[data-after-rule] .when', {hasText: '1 this month'}).waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
    await fake.close();
  }
});

test('Mail: a written rule\'s Edit turns its row into the form, one form open at a time; Save reaches the server with an "or" phrase added, keeps what the form can\'t draw, and the row\'s line shows the change', async () => {
  const setpoint = await startSetpoint({fixtures: ['mail-rules'], clock: 'frozen'});
  try {
    const match = {from_domains: ['northwind.example', 'tailspintoys.example'], subject_includes: ['Your order', 'Shipment'], body_regex: 'tracking (number|#)'};
    const {id} = await setpoint.api<RuleOut>('POST', '/mail/rules', {match, lane: 'fyi', kind: 'deliveries'});
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'mail');
    const rules = () => setpoint.api<RuleOut[]>('GET', '/mail/rules');
    const row = page.locator(`.settings .set-row[data-rule="${id}"]`);
    const form = page.locator(`.settings form[data-editing="${id}"]`);
    const openEdit = async () => {
      await row.getByRole('button', {name: 'Rule options'}).click();
      await page.getByRole('menuitem', {name: 'Edit'}).click();
      await form.waitFor();
    };

    // Edit closes Add rule, and Add rule closes the Edit, which leaves the row as it was.
    await page.locator('.settings .set-label').getByRole('button', {name: 'Add rule'}).click();
    await page.getByRole('button', {name: 'Add', exact: true}).waitFor();
    await openEdit();
    await page.getByRole('button', {name: 'Add', exact: true}).waitFor({state: 'detached'});
    await row.waitFor({state: 'detached'});
    await page.locator('.settings .set-label').getByRole('button', {name: 'Add rule'}).click();
    await form.waitFor({state: 'detached'});
    await row.waitFor();
    await page.getByRole('button', {name: 'Cancel'}).click();

    // The form takes the row's place among the written rules.
    const order = () => page.locator('.settings .set-group').first().locator(':scope > *').evaluateAll(rows => rows.map(one => one.getAttribute('data-rule') ?? one.getAttribute('data-editing')));
    const before = await order();
    await openEdit();
    assert.deepEqual(await order(), before);
    await choose(page, 'Send to', 'FYI · Updates');
    await page.getByRole('radio', {name: '1 day'}).click();
    await form.getByRole('button', {name: 'Or subject contains'}).click();
    await form.getByRole('textbox', {name: 'Subject contains 3'}).fill('Delivered');
    await page.getByRole('button', {name: 'Save'}).click();
    await form.waitFor({state: 'detached'});
    await settled('the rule edited', rules, list => list.some(rule => rule.id === id && rule.kind === 'updates' && rule.trash === '1d'));
    assert.deepEqual((await rules()).find(rule => rule.id === id)!.match, {...match, subject_includes: ['Your order', 'Shipment', 'Delivered']});
    await row.locator('.rule', {hasText: 'with “Your order” or “Shipment” or “Delivered” in the subject'}).waitFor();
    await row.locator('.rule', {hasText: 'FYI · Updates, trash after 1 day'}).waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Turn off or Delete on a rule with trashes waiting asks, Cancel them first; Esc leaves the rule as it was, ↵ cancels them, Let them run keeps them', async () => {
  const setpoint = await startSetpoint({fixtures: ['mail-rules'], clock: 'frozen'});
  try {
    const rules = () => setpoint.api<RuleOut[]>('GET', '/mail/rules');
    const written = await rules();
    const idFrom = (domain: string) => written.find(rule => rule.match.from_domains?.[0] === domain)!.id;
    const bankId = idFrom('woodgrovebank.example');
    const fabrikamId = idFrom('news.fabrikam.com');
    // Three emails the bank's rule set to be trashed tomorrow, one the Fabrikam rule did.
    const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
    let ids: number[] = [];
    try {
      database.exec('PRAGMA busy_timeout = 5000');
      ids = database.prepare('SELECT id FROM messages WHERE trashed_at IS NULL AND pinned_at IS NULL AND protected = 0 ORDER BY id LIMIT 4').all().map(row => Number(row.id));
      const due = database.prepare('UPDATE messages SET triage_rule_id = ?, trash_due_at = ? WHERE id = ?');
      ids.forEach((id, index) => due.run(index < 3 ? bankId : fabrikamId, '2026-10-08T14:02:00.000Z', id));
    } finally {
      database.close();
    }
    const dueOf = async (id: number) => (await setpoint.api<MessageOut>('GET', `/mail/messages/${id}`)).trash_due_at;

    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'mail');
    const row = (domain: string) => page.locator('.settings .set-row', {hasText: domain});
    const ask = page.getByRole('dialog', {name: '3 emails are waiting to be trashed'});
    const choices = ask.getByRole('radiogroup', {name: 'What becomes of them'}).getByRole('radio');
    await row('woodgrovebank.example').getByRole('button', {name: 'Rule options'}).click();
    await page.getByRole('menuitem', {name: 'Turn off'}).click();
    await ask.waitFor();
    assert.deepEqual(await choices.allTextContents(), ['Cancel them3 emails stay', 'Let them run3 emails go to the trash as planned']);
    assert.equal(await ask.getByRole('radio', {checked: true}).textContent(), 'Cancel them3 emails stay');
    assert.deepEqual(await ask.getByRole('button').allTextContents(), ['Turn off↵', 'CancelEsc']);
    // Esc leaves the rule as it was, and Settings open.
    await page.keyboard.press('Escape');
    await ask.waitFor({state: 'detached'});
    await page.locator('.settings').waitFor();
    assert.deepEqual((await rules()).filter(rule => rule.id === bankId).map(rule => [rule.enabled, rule.trashes_waiting]), [[true, 3]]);
    // ↵ turns it off with Cancel them: the three emails stay.
    await row('woodgrovebank.example').getByRole('button', {name: 'Rule options'}).click();
    await page.getByRole('menuitem', {name: 'Turn off'}).click();
    await ask.waitFor();
    await page.keyboard.press('Enter');
    await settled('the rule off, nothing waiting', rules, list => list.some(rule => rule.id === bankId && !rule.enabled && rule.trashes_waiting === 0));
    assert.deepEqual(await Promise.all(ids.slice(0, 3).map(dueOf)), [null, null, null]);

    // Delete with Let them run: the rule goes, its one email keeps its due time.
    await row('news.fabrikam.com').getByRole('button', {name: 'Rule options'}).click();
    await page.getByRole('menuitem', {name: 'Delete'}).click();
    const one = page.getByRole('dialog', {name: '1 email is waiting to be trashed'});
    await one.getByRole('radio', {name: 'Let them run 1 email goes to the trash as planned'}).click();
    await one.getByRole('button', {name: 'Delete'}).click();
    await settled('the rule gone', rules, list => !list.some(rule => rule.id === fabrikamId));
    assert.equal(await dueOf(ids[3]!), '2026-10-08T14:02:00.000Z');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Esc in an inline form (Add rule, Connect iCloud, Change password, Add passkey) cancels the form first, as Rename does, and Settings stays open', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    const escCancels = async (field: string, form: string) => {
      await page.locator(`.settings input[name="${field}"]`).focus();
      await page.keyboard.press('Escape');
      await page.locator(`.settings ${form}`).waitFor({state: 'detached'});
      assert.ok(await page.locator('.settings').isVisible(), 'Settings stays open');
    };
    await openAt(page, setpoint.base, 'mail');
    await page.getByRole('button', {name: 'Add rule'}).first().click();
    await escCancels('from', 'input[name="from"]');

    await page.locator('.settings .set-nav .nav', {hasText: 'Accounts'}).click();
    await page.getByRole('button', {name: 'Connect iCloud'}).click();
    await escCancels('password', 'input[name="password"]');

    await page.locator('.settings .set-nav .nav', {hasText: 'Security'}).click();
    await page.getByRole('button', {name: 'Change', exact: true}).click();
    await escCancels('again', 'input[name="again"]');
    await page.getByRole('button', {name: 'Add passkey'}).first().click();
    await escCancels('label', 'input[name="label"]');

    // With no form open, Esc closes Settings.
    await page.locator('.settings .set-nav .nav.on').focus();
    await page.keyboard.press('Escape');
    await page.locator('.settings').waitFor({state: 'detached'});
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a domain the server won\'t untrust says so in the toast; Check now reads Checking… on its row, then the result, or why it couldn\'t', async () => {
  const setpoint = await startSetpoint({fixtures: ['mail-rules']});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'mail');
    const failing = {status: 502, json: {error: {code: 'provider_failed', message: 'Setpoint\'s database is busy.'}}};
    await page.route('**/api/mail/trusted-domains/**', route => route.fulfill(failing));
    await page.locator('.settings .mini-field input').fill('woodgrovebank');
    await page.getByRole('button', {name: 'Remove woodgrovebank.example'}).click();
    await page.locator('.toast', {hasText: 'Failed to remove, Setpoint\'s database is busy'}).waitFor();
    await page.unroute('**/api/mail/trusted-domains/**');

    await page.locator('.settings .set-nav .nav', {hasText: 'Accounts'}).click();
    const weather = page.locator('.settings [data-source="weather"]');
    await weather.waitFor();
    let release = () => {};
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    await page.route('**/api/sources/*/check', async route => {
      await held;
      await route.continue();
    });
    await weather.getByRole('button', {name: 'Weather options'}).click();
    await page.getByRole('menuitem', {name: 'Check now'}).click();
    await weather.locator('.state', {hasText: 'Checking…'}).waitFor();
    release();
    await until('the check lands', () => weather.locator('.state').textContent(), text => !text!.includes('Checking…'), 20_000);
    await page.unroute('**/api/sources/*/check');

    await page.route('**/api/sources/*/check', route => route.fulfill(failing));
    await weather.getByRole('button', {name: 'Weather options'}).click();
    await page.getByRole('menuitem', {name: 'Check now'}).click();
    await weather.locator('.state', {hasText: 'Failed to check, Setpoint\'s database is busy'}).waitFor();
    await page.unroute('**/api/sources/*/check');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('"No rules yet · Add rule" has Add rule as a button, reached by Tab, opening the form', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'mail');
    const empty = page.locator('.settings .set-row', {hasText: 'No rules yet'}).getByRole('button', {name: 'Add rule'});
    await page.locator('.settings .set-label').getByRole('button', {name: 'Add rule'}).focus();
    await page.keyboard.press('Tab');
    assert.equal(await empty.evaluate(button => document.activeElement === button), true, 'Tab reaches it');
    await page.keyboard.press('Enter');
    await page.locator('.settings input[name="from"]').waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Notifications: with no device the switches wait, off and saying what\'s missing, and there\'s no Send test; Time to Leave is on Calendar', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'notifications');
    const sent = page.locator('.settings .set-label', {hasText: 'Sent'});
    await sent.getByText('Not set up').waitFor();
    for (const name of ['Reminders and Time to Leave', 'Attention mail', 'FYI mail', 'Reconnect alerts', 'Alfred’s check-ins']) {
      const toggle = page.getByRole('switch', {name});
      assert.deepEqual([await toggle.isDisabled(), await toggle.getAttribute('aria-checked')], [true, 'false'], name);
      assert.equal(await page.locator('.settings .set-row', {has: toggle}).locator('.s').textContent(), 'Allow notifications on a device first', name);
    }
    assert.equal(await page.getByRole('button', {name: 'Send test'}).count(), 0);
    assert.deepEqual(await page.locator('.settings .set-label').allTextContents().then(labels => labels.map(label => label.split(/Not set up/)[0])), ['This device', 'Devices', 'Sent', 'Reminder defaults']);
    assert.equal(await page.getByRole('switch', {name: 'Time to Leave', exact: true}).count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Notifications: with devices, push\'s state heads what\'s sent, each switch saves, and so do the defaults', async () => {
  const setpoint = await startSetpoint({fixtures: ['push-devices'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'notifications');
    const settings = () => setpoint.api<Settings>('GET', '/settings');
    await page.locator('.settings .set-label', {hasText: 'Sent'}).getByText('On for 2 devices · last sent 8:02 AM').waitFor();
    // Reminders, Reconnect alerts and Alfred's check-ins start on, the mail lanes off; FYI mail has no second line.
    const states = await Promise.all(['Reminders and Time to Leave', 'Attention mail', 'FYI mail', 'Reconnect alerts', 'Alfred’s check-ins'].map(name => page.getByRole('switch', {name}).getAttribute('aria-checked')));
    assert.deepEqual(states, ['true', 'false', 'false', 'true', 'true']);
    assert.equal(await page.locator('.settings .set-row', {has: page.getByRole('switch', {name: 'Reconnect alerts'})}).locator('.s').textContent(), 'Once per source');
    assert.equal(await page.locator('.settings .set-row', {has: page.getByRole('switch', {name: 'FYI mail'})}).locator('.s').count(), 0);
    assert.equal(await page.locator('.settings .set-row', {has: page.getByRole('switch', {name: 'Alfred’s check-ins'})}).locator('.s').textContent(), 'When one has something to say');

    for (const name of ['Reminders and Time to Leave', 'Attention mail', 'FYI mail', 'Reconnect alerts', 'Alfred’s check-ins']) await page.getByRole('switch', {name}).click();
    await settled('switches', settings, value => value.notifications.attention_mail && value.notifications.fyi_mail && !value.notifications.reminders && !value.notifications.reconnect_alerts && !value.notifications.check_ins);

    await choose(page, 'Event reminders', '30 min before');
    await choose(page, 'Task reminders', '8:00 AM on the due day');
    await settled('defaults', settings, value => value.reminders.event_minutes_before === 30 && value.reminders.task_time === '08:00');
    // Each default offers None.
    await choose(page, 'Event reminders', 'None');
    await choose(page, 'Task reminders', 'None');
    await settled('reminder defaults at None', settings, value => value.reminders.event_minutes_before === null && value.reminders.task_time === null);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Notifications: Reminders off takes the push marks off the items behind Settings, and on brings them back', async () => {
  const setpoint = await startSetpoint({fixtures: ['push-devices'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'notifications');
    // Today's lines behind Settings: the Dentist's reminder marks it.
    const dentist = page.locator('.sb .today-row', {hasText: 'Dentist'});
    await dentist.locator('.push-dot').waitFor();
    await page.getByRole('switch', {name: 'Reminders and Time to Leave'}).click();
    await dentist.locator('.push-dot').waitFor({state: 'detached'});
    assert.equal(await page.locator('.sb .today-row .push-dot').count(), 0);
    await page.getByRole('switch', {name: 'Reminders and Time to Leave'}).click();
    await dentist.locator('.push-dot').waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Send test: it shows it\'s sending, one that couldn\'t go says why in words, and one that went says where', async () => {
  // These checks' Setpoint has no public URL, so push can't go, and says so.
  const setpoint = await startSetpoint({fixtures: ['push-devices'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'notifications');
    const button = page.getByRole('button', {name: 'Send test'});
    let release = () => {};
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    await page.route('**/api/notifications/test', async route => {
      await held;
      await route.continue();
    });
    await button.click();
    // While it sends, the shared spinner stands where its glyph was.
    await button.locator('.spin').waitFor();
    release();
    const line = page.locator('.settings .line');
    await line.filter({hasText: 'Failed to send, push needs Setpoint\'s public URL (SETPOINT_PUBLIC_URL)'}).waitFor();
    await page.unroute('**/api/notifications/test');

    // The server's answer for a test that went, as these checks can't reach a push service.
    await page.route('**/api/notifications/test', route => route.fulfill({json: {
      id: 99, kind: 'test', title: 'Setpoint', body: 'Notifications from Setpoint arrive here.', click: null, state: 'sent', error: null, created_at: '2026-10-07T16:12:00.000Z',
    }}));
    await button.click();
    await line.filter({hasText: 'Sent to 2 devices'}).waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

// The browser's push, as Chromium can't subscribe without its push service: this device is
// allowed and subscribed at an endpoint on push.invalid, which nothing sends to in these checks.
const SUBSCRIBED = 'https://push.invalid/browser-check';
function subscribedBrowser(endpoint: string) {
  const subscription = {
    endpoint, unsubscribe: async () => true,
    toJSON: () => ({endpoint, keys: {p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg'}}),
  };
  Object.defineProperty(Notification, 'permission', {get: () => 'granted'});
  navigator.serviceWorker.getRegistration = async () => ({pushManager: {getSubscription: async () => subscription}}) as unknown as ServiceWorkerRegistration;
}

test('Devices: a launch sends this device\'s subscription again, it shows On and as This device, and Turn off removes it; another device makes the switches work, and Remove takes it off', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const devices = async () => (await setpoint.api<NotifyStatusOut>('GET', '/notifications/status')).devices;
    const page = await setpoint.page('target');
    await page.addInitScript(subscribedBrowser, SUBSCRIBED);
    await openAt(page, setpoint.base, 'notifications');
    // Nothing was sent from the check: the launch sent the browser's subscription itself.
    await until('the launch sent the subscription', devices, list => list.length === 1);
    const here = page.locator('.settings .set-sec', {has: page.locator('.set-label', {hasText: 'This device'})});
    await here.locator('.s', {hasText: /^On$/}).waitFor();
    const listed = page.locator('.settings .set-sec', {has: page.locator('.set-label', {hasText: 'Devices'})});
    await listed.locator('.set-row', {hasText: 'This device · Last seen'}).waitFor();
    // A device is a way to send: the switches work, and Send test is there.
    assert.equal(await page.getByRole('switch', {name: 'Reminders and Time to Leave'}).isDisabled(), false);
    await page.getByRole('button', {name: 'Send test'}).waitFor();

    await here.getByRole('button', {name: 'Turn off'}).click();
    await until('turned off', devices, list => list.length === 0);
    await listed.getByText('None yet · each device that allows notifications gets them').waitFor();
    await until('the switches wait for a way to send', () => page.getByRole('switch', {name: 'Reminders and Time to Leave'}).isDisabled(), disabled => disabled);
    assert.equal(await page.getByRole('button', {name: 'Send test'}).count(), 0);

    // Another device, set up elsewhere: listed with its label, and Remove takes it off.
    await setpoint.api('POST', '/notify/push/subscriptions', {endpoint: 'https://push.invalid/phone', keys: {p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg'}, label: 'iPhone · Safari'});
    await page.goto(`${setpoint.base}/settings/notifications`);
    const phone = listed.locator('.set-row', {hasText: 'iPhone · Safari'});
    await phone.locator('.s', {hasText: /^Last seen /}).waitFor();
    await until('the switches work', () => page.getByRole('switch', {name: 'Reminders and Time to Leave'}).isDisabled(), disabled => !disabled);
    await phone.getByRole('button', {name: 'Remove'}).click();
    await listed.locator('.line', {hasText: 'Removed iPhone · Safari'}).waitFor();
    assert.deepEqual((await devices()).map(device => device.label), ['Mac · Chrome']);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

/**
 * A browser not asked yet, as Chromium can't subscribe without its push service: Allow asks, then
 * subscribes, the key it was given kept on `window.subscribedWith` (base64url) for the check.
 */
function askingBrowser(endpoint: string) {
  let permission: NotificationPermission = 'default';
  let subscription: unknown = null;
  Object.defineProperty(Notification, 'permission', {get: () => permission});
  Notification.requestPermission = async () => (permission = 'granted');
  const pushManager = {
    getSubscription: async () => subscription,
    subscribe: async (options: PushSubscriptionOptionsInit) => {
      const key = new Uint8Array(options.applicationServerKey as ArrayBuffer);
      (window as {subscribedWith?: string}).subscribedWith = btoa(String.fromCharCode(...key)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      subscription = {
        endpoint, unsubscribe: async () => true,
        toJSON: () => ({endpoint, keys: {p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg'}}),
      };
      return subscription;
    },
  };
  navigator.serviceWorker.getRegistration = async () => ({active: {}, pushManager}) as unknown as ServiceWorkerRegistration;
}

test('Allow notifications asks, subscribes with Setpoint\'s key and sends the subscription; the device then shows On', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.addInitScript(askingBrowser, SUBSCRIBED);
    await openAt(page, setpoint.base, 'notifications');
    const here = page.locator('.settings .set-sec', {has: page.locator('.set-label', {hasText: 'This device'})});
    await here.locator('.s', {hasText: /^Off$/}).waitFor();
    await here.getByRole('button', {name: 'Allow notifications'}).click();
    await here.locator('.s', {hasText: /^On$/}).waitFor();
    await here.getByRole('button', {name: 'Turn off'}).waitFor();
    const {public_key: key} = await setpoint.api<{public_key: string}>('GET', '/notify/push/key');
    assert.equal(await page.evaluate(() => (window as {subscribedWith?: string}).subscribedWith), key);
    const {devices} = await setpoint.api<NotifyStatusOut>('GET', '/notifications/status');
    assert.deepEqual(devices.map(device => device.endpoint), [SUBSCRIBED]);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a tapped notification opens its email in the window already open, without loading again', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/calendar`);
    await page.locator('.today-row').first().waitFor();
    const loaded = await page.evaluate(() => performance.timeOrigin);
    // What sw.ts posts to the window it focuses.
    await page.evaluate(base => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', {data: {type: 'navigate', url: `${base}/inbox/2`}})), setpoint.base);
    await page.waitForURL(/\/inbox\/2$/);
    await page.locator('.rd-subj').waitFor();
    assert.equal(await page.evaluate(() => performance.timeOrigin), loaded, 'the same page, not a new load');
    // A link elsewhere isn't followed.
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', {data: {type: 'navigate', url: 'https://elsewhere.example/inbox/3'}})));
    // Nothing should happen: the page is idle, and the address hasn't moved.
    await setpoint.idle();
    assert.match(page.url(), /\/inbox\/2$/);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Calendar, Tasks, Places and Appearance: each account\'s calendars under its address, one unlisted, Time to Leave pointing to Places for Home, Home set with its coordinates, a place added, a clash refused, renamed and removed, Time to Leave on with its buffer, weather off; on Tasks Todoist\'s projects under its switch, Todoist unlisted, its default project, how far back overdue looks, the banner\'s pause; Light; Todoist reconnects from Accounts', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'calendar');
    const settings = () => setpoint.api<Settings>('GET', '/settings');
    // Every group has its label. Home is Places', and Todoist is Tasks'.
    await page.getByRole('switch', {name: 'Show Classes'}).waitFor();
    assert.deepEqual(await page.locator('.settings .set-label').allTextContents(), ['Calendars', 'Time to Leave', 'Weather']);
    // Without Home, Time to Leave can't work: off and disabled, saying what's missing and where it's set.
    const leave = page.getByRole('switch', {name: 'Time to Leave'});
    const leaveRow = page.locator('.settings .set-row', {has: leave});
    assert.deepEqual([await leave.isDisabled(), await leave.getAttribute('aria-checked')], [true, 'false']);
    assert.equal(await leaveRow.locator('.s').textContent(), 'Set Home first');

    // One group: each account's address heads its calendars.
    const rows = (section: string) => page.locator('.settings .set-sec', {has: page.locator('.set-label', {hasText: section})}).locator('.set-group').first()
      .locator('.set-row').evaluateAll(list => list.map(row => `${row.classList.contains('nest') ? '  ' : ''}${row.querySelector('.t')?.textContent ?? ''}`));
    assert.deepEqual(await rows('Calendars'), ['user@example.com', '  Personal', '  Classes', '  Holidays in United States', 'user.jobs@example.com', '  Jobs']);

    await page.getByRole('switch', {name: 'Show Classes'}).click();
    await settled('Classes hidden', () => setpoint.api<CalendarOut[]>('GET', '/calendars'), list => list.find(calendar => calendar.name === 'Classes')?.listed === false);

    // Places: Home first, then Add place, then the Maps key last.
    await leaveRow.getByRole('button', {name: 'Set Home in Places'}).click();
    await page.locator('.settings .set-title', {hasText: 'Places'}).waitFor();
    assert.deepEqual(await page.locator('.settings .set-label').allTextContents(), ['Places', 'Google Maps']);
    await page.getByRole('button', {name: 'Set Home'}).click();
    await page.locator('.settings input[aria-label="Home"]').fill('blue door');
    await page.locator('.settings button.set-row', {hasText: 'Blue Door Bistro'}).click();
    const home = await settled('Home', settings, value => value.calendar.home !== null);
    assert.deepEqual(home.calendar.home, {label: 'Home', address: '845 Example St, Los Angeles', lat: 34.1478, lng: -118.1445});
    await page.locator('.settings .set-row', {hasText: '845 Example St, Los Angeles'}).waitFor();

    // A place added: its name, then a pick. "home" is Home's, so it's refused with a line.
    await page.getByRole('button', {name: 'Add place'}).click();
    await page.locator('.settings input[aria-label="Name"]').fill('home');
    await page.locator('.settings input[aria-label="Address"]').fill('blue door');
    await page.locator('.settings button.set-row', {hasText: 'Blue Door Coffee'}).click();
    await page.locator('.settings [role="alert"]', {hasText: 'Home is already a saved place'}).waitFor();
    await page.locator('.settings input[aria-label="Name"]').fill('Work');
    await page.locator('.settings button.set-row', {hasText: 'Blue Door Coffee'}).click();
    await settled('Work saved', settings, value => value.places.saved.length === 1);
    const work = page.locator('.settings [data-place="Work"]');
    await work.waitFor();
    // Edit renames it in place; Remove takes it off.
    await work.getByRole('button', {name: 'Edit'}).click();
    await page.locator('.settings input[aria-label="Name"]').fill('Office');
    await page.locator('.settings input[aria-label="Name"]').press('Enter');
    const kept = (await settings()).places.saved[0]!.address;
    const renamed = await settled('renamed', settings, value => value.places.saved[0]?.name === 'Office');
    assert.equal(renamed.places.saved[0]!.address, kept);
    await page.locator('.settings [data-place="Office"]').getByRole('button', {name: 'Remove'}).click();
    await settled('removed', settings, value => value.places.saved.length === 0);
    await page.locator('.settings [data-place]').first().waitFor({state: 'detached'});
    await page.locator('.settings .set-nav .nav', {hasText: 'Calendar'}).click();

    // With Home, Time to Leave says where it leaves from and shows on, as it's kept. It turns off and
    // back on, and the buffer steps by 5 min.
    await leaveRow.locator('.s', {hasText: /^Live routes from Home$/}).waitFor();
    assert.deepEqual([home.time_to_leave, await leave.isDisabled(), await leave.getAttribute('aria-checked')], [{enabled: true, buffer_minutes: 5}, false, 'true']);
    await leave.click();
    await settled('Time to Leave off', settings, value => !value.time_to_leave.enabled);
    await page.locator('.settings [role="switch"][aria-label="Time to Leave"][aria-checked="false"]').waitFor();
    await leave.click();
    await page.getByRole('group', {name: 'Buffer'}).getByRole('button', {name: 'More'}).click();
    await settled('Time to Leave on, buffer', settings, value => value.time_to_leave.enabled && value.time_to_leave.buffer_minutes === 10);
    await until('the buffer shown', () => page.getByRole('textbox', {name: 'Buffer'}).inputValue(), value => value === '10');

    await page.getByRole('switch', {name: 'Weather'}).click();
    await settled('weather off', settings, value => !value.calendar.weather);

    // Tasks: Todoist's switch heads its projects, then its default project, then Overdue.
    await page.locator('.settings .set-nav .nav', {hasText: 'Tasks'}).click();
    await page.getByRole('switch', {name: 'Show Todoist'}).waitFor();
    assert.deepEqual(await page.locator('.settings .set-label').allTextContents(), ['Todoist', 'Overdue']);
    assert.deepEqual((await rows('Todoist')).slice(0, 2), ['Todoist', '  Inbox']);
    await page.getByRole('switch', {name: 'Show Todoist'}).click();
    await settled('Todoist hidden', () => setpoint.api<CalendarOut[]>('GET', '/calendars'), list => list.find(calendar => calendar.provider === 'todoist')?.listed === false);
    await choose(page, 'Default project', 'School');
    await settled('default project', settings, value => value.todoist.default_project === 'School');
    // 3 days back by default; a number typed is set on Enter. The pause steps by 5 min.
    const days = page.getByRole('textbox', {name: 'Overdue for'});
    assert.equal(await days.inputValue(), '3');
    await days.click();
    await page.keyboard.type('14');
    await page.keyboard.press('Enter');
    await settled('overdue for 14 days', settings, value => value.overdue.days === 14);
    await page.getByRole('group', {name: 'Banner pause'}).getByRole('button', {name: 'More'}).click();
    await settled('a 10 min pause', settings, value => value.overdue.cooldown_minutes === 10);

    // Reconnect is in Todoist's row's menu on Accounts. The dev run has no Todoist app, so it says why under Sources.
    await page.locator('.settings .set-nav .nav', {hasText: 'Accounts'}).click();
    await page.getByRole('button', {name: 'Todoist options'}).click();
    await page.getByRole('menuitem', {name: 'Reconnect'}).click();
    await page.locator('.settings .line.failed').waitFor();

    await page.locator('.settings .set-nav .nav', {hasText: 'Appearance'}).click();
    await page.getByRole('radio', {name: /Light/}).click();
    await until('Light', () => page.evaluate(() => document.documentElement.dataset.theme), theme => theme === 'light');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Places\' line says the zone Home Assistant last pushed: not heard yet, at a zone and when, in no zone; on the phone too', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    // Home Assistant's token, as `ha-token` would issue it (only its hash is kept).
    const token = 'sp_ha_browser-check';
    const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
    try {
      database.exec('PRAGMA busy_timeout = 5000');
      database.prepare('INSERT INTO ha_token (id, hash, created_at) VALUES (1, ?, ?)').run(createHash('sha256').update(token).digest('hex'), new Date().toISOString());
    } finally {
      database.close();
    }
    const zones = [{name: 'Home', lat: 40.7128, lng: -74.006}, {name: 'Office', lat: 40.7306, lng: -73.9866}];
    const push = async (zone: string | null) => {
      const response = await fetch(`${setpoint.base}/api/presence`, {method: 'POST', headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'}, body: JSON.stringify({zone, zones})});
      assert.equal(response.status, 204);
    };
    const line = (page: Page) => page.locator('.settings [data-presence] .t');

    const page = await setpoint.page({width: 1280, height: 800});
    await openAt(page, setpoint.base, 'places');
    await line(page).getByText('Not heard from Home Assistant yet', {exact: true}).waitFor();
    // Above Places' own section.
    assert.equal(await page.locator('.settings .set-sec').first().locator('[data-presence]').count(), 1);

    // Settings isn't in the address bar, so each push is seen by opening Places again.
    await push('office');
    await openAt(page, setpoint.base, 'places');
    await line(page).getByText(/^At Office · \d{1,2}:\d\d [AP]M, from Home Assistant$/).waitFor();

    await push(null);
    await openAt(page, setpoint.base, 'places');
    await line(page).getByText(/^In no zone · \d{1,2}:\d\d [AP]M$/).waitFor();

    const phone = await setpoint.page('iphone');
    await phone.goto(`${setpoint.base}/settings/places`);
    await phone.locator('[data-presence] .t').getByText(/^In no zone · /).waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('a calendar\'s colour, picked from the swatches, waits for Google at .5 with its spinner; one Google refuses stays with its words until Try again or Change back', async () => {
  const provider = providerHold();
  const setpoint = await startSetpoint({clock: 'frozen', env: {SETPOINT_DEV_PROVIDER_HOLD: provider.file}});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'calendar');
    const calendars = () => setpoint.api<CalendarOut[]>('GET', '/calendars');
    const personal = page.locator('.settings [data-calendar]', {hasText: 'Personal'});

    await personal.getByRole('button', {name: 'Personal colour'}).click();
    // Google's 24, in its menu's order.
    assert.deepEqual(await page.locator('.settings .swatches .sw').evaluateAll(swatches => swatches.map(swatch => swatch.getAttribute('aria-label'))),
      GOOGLE_COLOUR_NAMES.map(googleColourLabel));
    await page.locator('.settings .swatches .sw[data-colour="grape"]').click();
    await personal.locator('.spin').waitFor({state: 'attached'});
    assert.ok(await personal.evaluate(row => row.classList.contains('pending')), 'Personal waits at .5');
    provider.release();
    await settled('Personal is Grape at Google', calendars, list => list.some(calendar => calendar.name === 'Personal' && calendar.colour === 'grape' && calendar.command === null));
    await personal.locator('.spin').waitFor({state: 'detached'});

    // Google refuses Banana (the dev provider's rule): failed in place, in Google's words.
    await personal.getByRole('button', {name: 'Personal colour'}).click();
    await page.locator('.settings .swatches .sw[data-colour="banana"]').click();
    const refusal = personal.locator('.s.failed', {hasText: 'Google Calendar is refusing Setpoint (the caller does not have permission).'});
    await refusal.waitFor();
    // Try again: pending once more, then refused again.
    provider.hold();
    await personal.getByRole('button', {name: 'Try again'}).click();
    await personal.locator('.spin').waitFor({state: 'attached'});
    provider.release();
    await refusal.waitFor();
    // Change back: Grape again, nothing waiting.
    await personal.getByRole('button', {name: 'Change back'}).click();
    await settled('back to Grape', calendars, list => list.some(calendar => calendar.name === 'Personal' && calendar.colour === 'grape' && calendar.command === null));
    await refusal.waitFor({state: 'detached'});
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
    provider.remove();
  }
});

test('a Todoist project\'s colour, picked from Todoist\'s 20, waits for Todoist at .5 with its spinner; one Todoist refuses stays with its words until Try again or Change back', async () => {
  const provider = providerHold();
  const setpoint = await startSetpoint({clock: 'frozen', env: {SETPOINT_DEV_PROVIDER_HOLD: provider.file}});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'tasks');
    const projects = () => setpoint.api<TodoistProjectOut[]>('GET', '/todoist/projects');
    const home = page.locator('.settings [data-project]', {hasText: 'Home'});
    assert.deepEqual(await page.locator('.settings [data-project] .t').allTextContents(), ['Inbox', 'School', 'Home']);

    await home.getByRole('button', {name: 'Home colour'}).click();
    assert.equal(await page.locator('.settings .swatches .sw').count(), 20);
    assert.equal(await page.locator('.settings .swatches .sw.on').getAttribute('aria-label'), 'Orange');
    await page.getByRole('button', {name: 'Teal', exact: true}).click();
    await home.locator('.spin').waitFor({state: 'attached'});
    assert.ok(await home.evaluate(row => row.classList.contains('pending')), 'Home waits at .5');
    provider.release();
    await settled('Home is teal at Todoist', projects, list => list.some(project => project.name === 'Home' && project.colour === 'teal' && project.command === null));
    await home.locator('.spin').waitFor({state: 'detached'});

    // Todoist refuses taupe (the dev provider's rule): failed in place, in Todoist's words.
    await home.getByRole('button', {name: 'Home colour'}).click();
    await page.getByRole('button', {name: 'Taupe', exact: true}).click();
    const refusal = home.locator('.s.failed', {hasText: 'Todoist is refusing Setpoint (insufficient permissions).'});
    await refusal.waitFor();
    provider.hold();
    await home.getByRole('button', {name: 'Try again'}).click();
    await home.locator('.spin').waitFor({state: 'attached'});
    provider.release();
    await refusal.waitFor();
    await home.getByRole('button', {name: 'Change back'}).click();
    await settled('back to teal', projects, list => list.some(project => project.name === 'Home' && project.colour === 'teal' && project.command === null));
    await refusal.waitFor({state: 'detached'});
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
    provider.remove();
  }
});

test('AI: a key set write-only and removed, and each model changed at will', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'ai');
    const secrets = () => setpoint.api<SecretOut[]>('GET', '/secrets');
    const anthropic = page.locator('.settings [data-secret="anthropic_api_key"]');
    await anthropic.getByRole('button', {name: 'Set key'}).click();
    await anthropic.locator('input').fill('sk-ant-fake-browser-check');
    await page.keyboard.press('Enter');
    await settled('the key is set', secrets, list => list.find(secret => secret.name === 'anthropic_api_key')?.set === true);
    await anthropic.locator('.s', {hasText: 'Claude models · Set'}).waitFor();
    assert.equal(await page.locator('.settings').evaluate(modal => modal.textContent?.includes('sk-ant-fake-browser-check')), false, 'the key never shows');
    // With a key and no fake model, a model call is refused before it leaves the check's server
    // (server/tests/loopbackOnly.ts), never sent to Anthropic.
    const asked = await page.evaluate(async () => (await fetch('/api/alfred/ask', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({question: 'Anything new?'}),
    })).text());
    assert.match(asked, /"type":"error".*A test tried to reach https:\/\/api\.anthropic\.com/, 'the call stays on the loopback');

    // The defaults with the Anthropic key: Sonnet, Opus, Haiku, Opus.
    const ai = await setpoint.api<AiOut>('GET', '/ai');
    // Default names its model, and every model on offer is Claude's and can be picked with the key.
    // The Triage model menu's choices, opened and closed again.
    const choices = async () => {
      await page.locator('.settings').getByRole('button', {name: 'Triage model', exact: true}).click();
      const menu = page.locator('.settings').getByRole('menu', {name: 'Triage model', exact: true});
      const all = await menu.getByRole('menuitemradio').evaluateAll(items => items.map(item => ({text: item.textContent, disabled: (item as HTMLButtonElement).disabled})));
      await page.keyboard.press('Escape');
      await menu.waitFor({state: 'detached'});
      return all;
    };
    await until('Default named', async () => (await choices())[0]?.text, text => text === 'Default (Claude Sonnet 5.5)');
    const offered = await choices();
    assert.ok(offered.every(choice => !choice.disabled && choice.text?.includes('Claude')), `only Claude's, none waiting for a key: ${offered.map(choice => choice.text).join(', ')}`);
    assert.equal(await page.locator('.settings [data-secret="openai_api_key"]').count(), 0, 'no OpenAI key row');
    assert.deepEqual([ai.triage.cheap?.model, ai.triage.strong?.model, ai.triage.history?.model, ai.alfred?.model], ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-opus-5-5']);
    for (const [label, model, setting] of [
      ['Triage model', 'Claude Haiku 5.5', 'triage_model'], ['Triage, when unsure model', 'Claude Sonnet 5.5', 'triage_strong_model'],
      ['History model', 'Claude Sonnet 4.6', 'history_model'],
    ] as const) {
      await choose(page, label, model);
      await settled(label, () => setpoint.api<Settings>('GET', '/settings'), value => value.ai[setting] !== null);
    }
    const changed = await setpoint.api<AiOut>('GET', '/ai');
    assert.deepEqual([changed.triage.cheap?.model, changed.triage.strong?.model, changed.triage.history?.model, changed.alfred?.model], ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-sonnet-4-6', 'claude-opus-5-5']);
    // Alfred's model is chosen on Settings › Alfred, not here.
    assert.equal(await page.locator('.settings').getByRole('button', {name: 'Alfred model', exact: true}).count(), 0);
    // With another model chosen, Default still names its own.
    assert.equal((await choices())[0]?.text, 'Default (Claude Sonnet 5.5)');
    await choose(page, 'Triage model', 0);
    await settled('back to the default', () => setpoint.api<Settings>('GET', '/settings'), value => value.ai.triage_model === null);

    await anthropic.getByRole('button', {name: 'Remove'}).click();
    await settled('removed', secrets, list => list.find(secret => secret.name === 'anthropic_api_key')?.set === false);
    // With no key, each model waits for it.
    await until('every model waits for the key', async () => (await choices()).slice(1), models => models.length > 0 && models.every(model => model.disabled && model.text?.endsWith(', no key')));
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Settings › Alfred: his model and how long chats stay before they archive; Settings › AI no longer has his model', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  const stop = () => setpoint.stop();
  await setpoint.api('PUT', '/secrets/anthropic_api_key', {value: FAKE_ANTHROPIC_KEY});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/settings/alfred`);
    const settings = page.locator('.settings');
    await settings.locator('.set-nav .nav.on', {hasText: 'Alfred'}).waitFor();
    await settings.getByRole('button', {name: 'Alfred model', exact: true}).waitFor();
    await choose(page, 'Alfred model', 'Claude Sonnet 5.5');
    await until('his model', () => setpoint.api<Settings>('GET', '/settings'), value => value.ai.alfred_model === 'claude-sonnet-5-5');

    const archive = settings.getByRole('radiogroup', {name: 'Archive chats after'});
    assert.equal(await archive.getByRole('radio', {checked: true}).textContent(), '30 days');
    await archive.getByRole('radio', {name: 'Never'}).click();
    await until('Never', () => setpoint.api<Settings>('GET', '/settings'), value => value.alfred.archive_after_days === null);
    await archive.getByRole('radio', {name: '7 days'}).click();
    await until('7 days', () => setpoint.api<Settings>('GET', '/settings'), value => value.alfred.archive_after_days === 7);

    await settings.locator('.set-nav .nav', {hasText: /^AI$/}).click();
    await settings.getByRole('button', {name: 'Triage model', exact: true}).waitFor();
    assert.equal(await settings.getByRole('button', {name: 'Alfred model', exact: true}).count(), 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await stop();
  }
});

test('Settings › Alfred › Permissions: his rows in sections, Jobs\' among them, each Always allow until changed; a row\'s Deny is kept, and its section reads Mixed', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await page.goto(`${setpoint.base}/settings/alfred`);
    const settings = page.locator('.settings');
    await settings.getByRole('button', {name: 'Every row in Mail', exact: true}).waitFor();
    const labels = await settings.locator('.set-label').evaluateAll(all => all.map(label => label.firstChild!.textContent));
    assert.deepEqual(labels, ['Model', 'Chats', 'Mail', 'Calendar and tasks', 'Jobs', 'Alfred']);
    const rows = ['Search and read mail', 'Read PDF attachments', 'Read the calendar and tasks', 'Read applications', 'Write drafts', 'Set check-ins'];
    for (const name of rows) assert.equal(await settings.getByRole('button', {name, exact: true}).textContent(), 'Always allow', name);

    await choose(page, 'Read PDF attachments', 'Deny');
    await until('PDFs denied', () => setpoint.api<Settings>('GET', '/settings'), value => value.alfred.permissions.read_attachments === 'deny');
    await settings.getByRole('button', {name: 'Every row in Mail', exact: true}).filter({hasText: 'Mixed'}).waitFor();
    assert.equal(await settings.getByRole('button', {name: 'Read PDF attachments', exact: true}).textContent(), 'Deny');

    // Kept: it reads the same on Settings › Alfred opened afresh (Settings opens over the Inbox, so
    // a reload would close it).
    await page.goto(`${setpoint.base}/settings/alfred`);
    await settings.getByRole('button', {name: 'Read PDF attachments', exact: true}).filter({hasText: 'Deny'}).waitFor();
    await choose(page, 'Every row in Mail', 'Always allow');
    // The section's Always allow reaches its rows that start at Deny too, kept as allowed.
    await until('Mail allowed again', () => setpoint.api<Settings>('GET', '/settings'), value => JSON.stringify(value.alfred.permissions) === JSON.stringify({mark_done: 'allow', mark_read: 'allow', pin: 'allow', snooze: 'allow', trash: 'allow'}));
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Security: with the password given in the last 10 minutes (the claim), new recovery codes are shown once', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'security');
    await page.locator('.settings .set-row', {hasText: '8 left'}).waitFor();
    assert.equal(await page.locator('.settings .set-label', {hasText: 'Confirm it'}).count(), 0, 'no password asked for: it was given at the claim');
    assert.equal(await page.locator('.settings .set-label', {hasText: 'iPhones'}).count(), 0, 'no paired devices');
    // Sign out is the nav's foot only.
    assert.equal(await page.locator('.settings').getByRole('button', {name: 'Sign out'}).count(), 1);
    // No passkeys is an empty line, as Mail's "No rules yet · Add rule" is, not a passkey named "None
    // yet". The recovery row is titled, its count its value.
    const none = page.locator('.settings .set-row', {hasText: 'Add passkey'});
    assert.equal(await none.locator('.set-empty').textContent(), 'None yet · Add passkey');
    const recovery = page.locator('.settings .set-row', {hasText: '8 left'});
    assert.deepEqual([await recovery.locator('.t').textContent(), await recovery.locator('.val').textContent()], ['Recovery codes', '8 left']);
    await none.getByRole('button', {name: 'Add passkey'}).click();
    await page.locator('.settings input[name="label"]').waitFor();
    await page.keyboard.press('Escape');
    await none.waitFor();
    await page.getByRole('button', {name: 'Make new codes'}).click();
    const codes = page.locator('.settings pre.codes');
    await codes.waitFor();
    assert.equal((await codes.textContent())!.trim().split('\n').length, 8);
    await page.locator('.settings .set-row', {hasText: '8 left'}).waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Security: a load that reaches the server just after a change there ended the session it was sent under is asked again under the new one, not taken as signed out', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'security');
    await page.locator('.settings .set-row', {hasText: '8 left'}).waitFor();
    // Settings' prefetch of every page's answers, 250 ms after it opens, answered first, so the load
    // held below is Mail's own and not the prefetch's.
    await until('the prefetch of the domains answered', () => page.evaluate(() => performance.getEntriesByType('resource').some(entry => entry.name.endsWith('/api/mail/trusted-domains'))), answered => answered);
    await setpoint.idle();
    // Mail's trusted domains' load is held until Make new codes has ended every session. Then it
    // reaches the server under the session the browser had when it asked, and the server refuses it,
    // as a slow connection can have it.
    const oldSession = `${setpoint.cookie!.name}=${setpoint.cookie!.value}`;
    let release = () => {};
    const changed = new Promise<void>(resolve => {
      release = resolve;
    });
    // Only once its page asks for it: Settings' early loads go through.
    let armed = false;
    let asked = 0;
    // Not the rules, which the Inbox under Settings has already, for Add to rule.
    await page.route('**/api/mail/trusted-domains', async route => {
      if (!armed) return route.continue();
      asked += 1;
      if (asked > 1) return route.continue();
      await changed;
      const response = await fetch(route.request().url(), {headers: {Cookie: oldSession, Origin: setpoint.base, Accept: 'application/json'}});
      await route.fulfill({status: response.status, contentType: 'application/json', body: await response.text()});
    });
    armed = true;
    await page.locator('.settings .set-nav .nav', {hasText: 'Mail'}).click();
    await until('the domains asked for', async () => asked, count => count >= 1);
    await page.locator('.settings .set-nav .nav', {hasText: 'Security'}).click();
    await page.getByRole('button', {name: 'Make new codes'}).click();
    await page.locator('.settings pre.codes').waitFor();
    release();
    await until('the domains asked again', async () => asked, count => count >= 2);
    await setpoint.idle();
    assert.equal(await page.locator('.sign-in').count(), 0, 'still signed in');
    assert.equal(await page.locator('.settings pre.codes').count(), 1, 'the new codes still shown');
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

/**
 * Whether a popover shows whole: inside the viewport, and each corner (inset past its radius) hits
 * the popover itself, so no ancestor's overflow clips it and nothing covers it.
 */
async function unclipped(menu: Locator): Promise<string[]> {
  return menu.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const problems: string[] = [];
    if (rect.top < 0 || rect.left < 0 || rect.bottom > innerHeight || rect.right > innerWidth) problems.push(`outside the viewport: ${JSON.stringify(rect)}`);
    const inset = 12;
    for (const [x, y] of [[rect.left + inset, rect.top + inset], [rect.right - inset, rect.top + inset], [rect.left + inset, rect.bottom - inset], [rect.right - inset, rect.bottom - inset]] as const) {
      const hit = document.elementFromPoint(x, y);
      if (!hit || !element.contains(hit)) problems.push(`(${Math.round(x)}, ${Math.round(y)}) hits ${hit ? hit.className || hit.tagName : 'nothing'}`);
    }
    return problems;
  });
}

test('live reordering: dragging Business down past Personal makes room as it passes; letting go saves the order; ↑ on the handle still moves it', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'accounts');
    const rows = page.locator('.settings [data-account]');
    await rows.nth(2).waitFor();
    // The rows top to bottom as they show (while dragged they slide, staying in place in the page).
    const labels = () => rows.evaluateAll(all => all.map(row => ({label: row.querySelector('.lines .t')!.textContent!, y: row.getBoundingClientRect().y}))
      .sort((a, b) => a.y - b.y).map(row => row.label));
    const [first, second, third] = await rested(() => labels());
    const box = async (index: number) => (await rested(() => rows.nth(index).boundingBox()))!;

    // Down from the first row's handle, past the second row's middle.
    const handle = (await rows.nth(0).locator('.handle').boundingBox())!;
    const target = await box(1);
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 20, {steps: 4});
    await page.mouse.move(handle.x + handle.width / 2, target.y + target.height * 0.75, {steps: 8});
    // Mid-drag: the second row moved up into the first place.
    await until('the rows make room', labels, order => order.slice(0, 3).join() === [second, first, third].join());
    assert.equal(await rows.nth(0).getAttribute('class').then(names => names!.includes('dragging')), true, `${first} is the one dragged`);
    const saved = () => setpoint.api<AccountOut[]>('GET', '/accounts').then(list => list.sort((a, b) => a.position - b.position).map(account => account.label));
    // Whatever the drag has sent answered before the server is read.
    await setpoint.idle();
    assert.deepEqual((await saved()).slice(0, 2), [first, second], 'nothing is saved mid-drag');
    await page.mouse.up();
    await until('the order saved', saved, order => order.slice(0, 3).join() === [second, first, third].join());

    // ↑ on the handle moves it back.
    await rows.nth(1).locator('.handle').focus();
    await page.keyboard.press('ArrowUp');
    await until('moved back', saved, order => order.slice(0, 2).join() === [first, second].join());
    await until('shown back', labels, order => order.slice(0, 2).join() === [first, second].join());
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('menus: Sources\' last row (Weather · Check now), the last account\'s and the last rule\'s open whole, not clipped by their group', async () => {
  const setpoint = await startSetpoint({fixtures: ['mail-rules'], clock: 'frozen'});
  try {
    const page = await setpoint.page('target');
    await openAt(page, setpoint.base, 'accounts');
    await page.locator('.settings [data-source="weather"]').waitFor();
    await page.getByRole('button', {name: 'Weather options'}).click();
    const weather = page.getByRole('menu', {name: 'Weather options'});
    await page.getByRole('menuitem', {name: 'Check now'}).waitFor();
    await until('Weather\'s menu whole', () => unclipped(weather), problems => problems.length === 0);
    await page.keyboard.press('Escape');

    const last = page.locator('.settings [data-account]').last();
    const label = (await last.locator('.lines .t').textContent())!;
    await last.getByRole('button', {name: `${label} options`}).click();
    await until(`${label}'s menu whole`, () => unclipped(page.getByRole('menu', {name: `${label} options`})), problems => problems.length === 0);
    await page.keyboard.press('Escape');

    await page.locator('.settings .set-nav .nav', {hasText: 'Mail'}).click();
    await page.locator('.settings .rule', {hasText: 'Proseware alerts'}).waitFor();
    await page.getByRole('button', {name: 'Rule options'}).last().click();
    await until('the last rule\'s menu whole', () => unclipped(page.getByRole('menu', {name: 'Rule options'})), problems => problems.length === 0);
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});

test('Todoist not connected says so on Accounts with Connect Todoist, which says why it can\'t here, and on Tasks with a way to Accounts', async () => {
  const setpoint = await startSetpoint({fixtures: ['todoist-off'], clock: 'frozen'});
  try {
    const page = await setpoint.page({width: 1280, height: 800});
    await openAt(page, setpoint.base, 'accounts');
    const row = page.locator('.settings [data-source="todoist"]');
    await row.getByText('Not connected').waitFor();
    // The dev run has no Todoist app, so Connect Todoist asks the server and says why under Sources.
    await row.getByRole('button', {name: 'Connect Todoist'}).click();
    await page.locator('.settings .line.failed').waitFor();
    // Its menu offers Connect Todoist, and no Reconnect while there's nothing to reconnect.
    await page.getByRole('button', {name: 'Todoist options'}).click();
    await page.getByRole('menuitem', {name: 'Connect Todoist'}).waitFor();
    assert.equal(await page.getByRole('menuitem', {name: 'Reconnect'}).count(), 0);
    await page.keyboard.press('Escape');

    // Tasks' Todoist section has no projects to show: it says so and leads to Accounts.
    await page.locator('.settings .set-nav .nav', {hasText: 'Tasks'}).click();
    const section = page.locator('.settings .set-sec').filter({has: page.locator('.set-label', {hasText: /^Todoist$/})});
    await section.getByText('Not connected').waitFor();
    await section.getByRole('button', {name: 'Connect in Accounts'}).click();
    await page.locator('.settings [data-source="todoist"]').getByRole('button', {name: 'Connect Todoist'}).waitFor();
    assert.deepEqual(setpoint.pageErrors, []);
  } finally {
    await setpoint.stop();
  }
});
