// The visual net without baselines. It covers the main pages in Night, at the design target, 1100 and
// 820 wide and on the phone:
// - the Inbox with an email open, with its JD popover open, and with the Contoso Pharmaceuticals
//   match email's Applied before on its row and in the reader
// - the calendar's month and week, the editor, and News with a story open
// - Jobs with an application open, with a Needs you item's email open, and with its menus open
//   (Assign to…, and More with Merge with…'s submenu)
// - every Settings page, Jobs with its history pass running and the AI down, and Jobs off
// - the phone's Inbox, Sent, Drafts and Snoozed, its News with a story open, and its editor sheet
//   over the Agenda (Jobs isn't on the phone).
// Settings skips 1100, because its fixed modal draws there as at the target. Assign to…, More, the
// history pass and Jobs off stay at the target, because they don't change with width.
// On each, at rest: nothing scrolls sideways, no text is cut by an overflow: hidden box (an ellipsis
// is meant), nothing interactive is covered at its centre, no image is broken, every font loaded, no
// request failed and nothing went to the console. Then axe, per theme at the target width and on the
// phone, by rule and element. Each failure names the element, page, theme and width.
import assert from 'node:assert/strict';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {after} from 'node:test';
import AxeBuilder from '@axe-core/playwright';
import type {AllOut, InboxOut, JobsPageOut, NewsSectionOut} from '@setpoint/shared';
import type {Page} from 'playwright-core';
import {cleanUp, rested, SIZES, startSetpoint, test, until} from './harness.ts';
import type {Setpoint} from './harness.ts';
import {SETTINGS_PAGES} from '../../src/logic/route.ts';

after(cleanUp);

const THEMES = ['dark', 'light'] as const;
const NAMES = {dark: 'Night', light: 'Light'} as const;
const HEIGHT = SIZES.target.height;
const WIDTHS = [SIZES.target.width, 1100, 820];
const TARGET_ONLY = [SIZES.target.width];

interface Route {
  name: string;
  path: string;
  // What shows once it's there.
  shows: string;
  // What it opens once there, again at each width (a menu closes as the window resizes).
  open?: (page: Page) => Promise<void>;
  // Where it's read, when that isn't all of WIDTHS. The target comes first, where `visit` leaves it.
  widths?: number[];
  // What axe reads, when it's a sheet over a page that's swept on its own.
  within?: string;
}

/** Problems on the page as it rests, each naming its element. */
function sweepPage(): string[] {
  const found: string[] = [];
  const describe = (element: Element) => {
    const label = element.getAttribute('aria-label') ?? element.getAttribute('data-tip') ?? element.textContent?.trim().replace(/\s+/g, ' ').slice(0, 40) ?? '';
    const classes = [...element.classList].slice(0, 3).map(name => `.${name}`).join('');
    return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${classes}${label ? ` "${label}"` : ''}`;
  };
  const inert = (element: Element) => Boolean(element.closest('[inert]'));
  const all = [...document.querySelectorAll('body *')];

  // Nothing scrolls sideways: the document, and every box that scrolls.
  const root = document.scrollingElement!;
  if (root.scrollWidth > root.clientWidth + 1) found.push(`the page scrolls sideways (${root.scrollWidth} in ${root.clientWidth})`);
  for (const element of all) {
    const {overflowX} = getComputedStyle(element);
    if ((overflowX === 'auto' || overflowX === 'scroll') && element.scrollWidth > element.clientWidth + 1) {
      found.push(`${describe(element)} scrolls sideways (${element.scrollWidth} in ${element.clientWidth})`);
    }
  }

  // No text partly cut by a box that hides its overflow. An ellipsis is meant, and text wholly out of
  // its box (a fold shut, a clamped line) is put away rather than cut. Text a scrolling box holds is
  // scrolled to, so the walk out stops there.
  const clips = (element: Element) => {
    const style = getComputedStyle(element);
    return {x: /hidden|clip/.test(style.overflowX), y: /hidden|clip/.test(style.overflowY), scrolls: /auto|scroll/.test(style.overflowX + style.overflowY)};
  };
  // Glyph boxes overhang a tight line height by a pixel or two.
  const SLACK = 2;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const reported = new Set<Element>();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    const holder = node.parentElement!;
    if (inert(holder) || getComputedStyle(holder).visibility !== 'visible') continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    // What still shows of each line, as each box on the way out hides its part.
    let rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0).map(rect => ({left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom}));
    let cut = false;
    for (let box = holder as Element | null; box && box !== document.body && rects.length && !cut; box = box.parentElement) {
      const clip = clips(box);
      if (clip.scrolls) break;
      if (!clip.x && !clip.y) continue;
      const edge = box.getBoundingClientRect();
      const ellipsis = getComputedStyle(holder).textOverflow === 'ellipsis' || getComputedStyle(box).textOverflow === 'ellipsis';
      const shows = rects.filter(rect => Math.min(rect.right, edge.right) - Math.max(rect.left, edge.left) > 1 && Math.min(rect.bottom, edge.bottom) - Math.max(rect.top, edge.top) > SLACK);
      for (const rect of shows) {
        const cutX = clip.x && !ellipsis && (rect.right > edge.right + 1 || rect.left < edge.left - 1);
        const cutY = clip.y && (rect.bottom > edge.bottom + SLACK || rect.top < edge.top - SLACK);
        if (!cutX && !cutY) continue;
        cut = true;
        if (!reported.has(box)) found.push(`${describe(box)} cuts its text "${node.textContent.trim().slice(0, 40)}" ${cutX ? 'at the side' : 'at the top or bottom'}`);
        reported.add(box);
        break;
      }
      rects = shows.map(rect => clip.x ? {...rect, left: Math.max(rect.left, edge.left), right: Math.min(rect.right, edge.right)} : rect)
        .map(rect => clip.y ? {...rect, top: Math.max(rect.top, edge.top), bottom: Math.min(rect.bottom, edge.bottom)} : rect);
    }
  }

  // Nothing interactive is covered at the centre of what shows of it. Behind a modal only the modal
  // counts, and a pane lying over the page (the reader over the list from 640 to 1099 px),
  // many times the size of what it covers, or an open menu (Jobs's), covers it on purpose.
  const modal = document.querySelector('[aria-modal="true"]');
  const interactive = all.filter(element => element.matches('button, a[href], input, select, textarea, [role="button"], [role="tab"], [role^="menuitem"], [tabindex]:not([tabindex="-1"])'));
  const area = (rect: DOMRect) => rect.width * rect.height;
  for (const element of interactive) {
    if (inert(element) || (modal && !modal.contains(element)) || (element as HTMLButtonElement).disabled) continue;
    const style = getComputedStyle(element);
    if (style.visibility !== 'visible' || style.pointerEvents === 'none' || Number(style.opacity) === 0) continue;
    // What shows: its box inside the window and inside every box above it that clips.
    const own = element.getBoundingClientRect();
    let [left, top, right, bottom] = [Math.max(own.left, 0), Math.max(own.top, 0), Math.min(own.right, innerWidth), Math.min(own.bottom, innerHeight)];
    for (let box = element.parentElement; box && box !== document.body; box = box.parentElement) {
      if (getComputedStyle(box).overflow === 'visible') continue;
      const edge = box.getBoundingClientRect();
      [left, top, right, bottom] = [Math.max(left, edge.left), Math.max(top, edge.top), Math.min(right, edge.right), Math.min(bottom, edge.bottom)];
    }
    if (right - left < 2 || bottom - top < 2) continue;
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    if (!hit || element.contains(hit) || hit.contains(element) || (hit as HTMLLabelElement).control === element) continue;
    // An open menu or popover lies over the page on purpose, and so does the phone's check-in card
    // above the tab bar (the lists keep room to scroll clear of it: checkInBand.spec.ts).
    if (hit.closest('.pop') && !element.closest('.pop')) continue;
    if (hit.closest('.ci-card') && !element.closest('.ci-card')) continue;
    // A label's own input is covered by the label on purpose.
    if (element.matches('input') && hit.closest('label')?.contains(element)) continue;
    // The cover: the outermost box holding the hit that doesn't hold the element.
    let cover = hit;
    while (cover.parentElement && !cover.parentElement.contains(element)) cover = cover.parentElement;
    if (area(cover.getBoundingClientRect()) >= 4 * area(own)) continue;
    found.push(`${describe(element)} is covered by ${describe(hit)}`);
  }

  // No image broken.
  for (const image of document.images) {
    if (image.complete && image.currentSrc && image.naturalWidth === 0) found.push(`${describe(image)} is broken (${image.currentSrc})`);
  }

  // Every font loaded (sweepPage's caller loads them first).
  for (const face of document.fonts) if (face.status !== 'loaded') found.push(`the font ${face.family} ${face.weight} is ${face.status}`);
  return found;
}

/** Collects every failed request and console error on `page` until read, emptying as it reads. */
function listen(setpoint: Setpoint, page: Page): () => string[] {
  let heard: string[] = [];
  page.on('requestfailed', request => {
    const failure = request.failure()?.errorText ?? '';
    // A request the page left behind when it moved on (a navigation, an image scrolled away) isn't a failure.
    if (failure === 'net::ERR_ABORTED' || new URL(request.url()).pathname === '/api/events') return;
    heard.push(`${request.url()} failed: ${failure}`);
  });
  page.on('response', response => {
    if (response.status() >= 400) heard.push(`${response.url()} answered ${response.status()}`);
  });
  page.on('console', message => {
    if (message.type() === 'error') heard.push(`console: ${message.text()}`);
  });
  return () => {
    const read = [...heard, ...setpoint.pageErrors.splice(0)];
    heard = [];
    return read;
  };
}

async function routes(setpoint: Setpoint): Promise<Route[]> {
  const inbox = await setpoint.api<InboxOut>('GET', '/mail/inbox');
  const email = inbox.groups.flatMap(group => group.rows).find(row => row.subject.startsWith('Interview availability'))!.id;
  const {stories} = await setpoint.api<NewsSectionOut>('GET', '/news/sections/local');
  const story = stories.find(one => one.headline.startsWith('Brush fire near the 210'))!.id;
  const {rows} = await setpoint.api<JobsPageOut>('GET', '/jobs');
  const application = rows.find(row => row.company === 'Northwind Talent' && row.title === 'Software Engineer I')!.id;
  const all = await setpoint.api<AllOut>('GET', '/mail/all?limit=500');
  const match = all.days.flatMap(day => day.rows).find(row => row.subject === 'Associate Software Engineer @ Contoso Pharmaceuticals')!.id;
  // The seed's items have no email in mail's sample: one stands in, so Needs you's subject opens it.
  const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
  try {
    database.exec('PRAGMA busy_timeout = 5000');
    database.exec(`UPDATE jobs_needs_you SET message_id = ${email} WHERE kind = 'update_to_assign'`);
  } finally {
    database.close();
  }
  return [
    {name: 'the Inbox, an email open', path: `/inbox/${email}`, shows: '.rd-subj'},
    // Each open is run again after a resize, so it opens only what isn't open yet.
    {name: 'the Inbox, the JD popover open', path: `/inbox/${email}`, shows: '.rd-head .jb-chip', open: async page => {
      const chip = page.locator('.rd-head .jb-chip');
      if (await chip.getAttribute('aria-expanded') !== 'true') await chip.click();
      await page.getByRole('dialog', {name: 'Job description'}).waitFor();
    }},
    {name: 'the Inbox, Applied before on a row and in the reader', path: `/inbox/${match}`, shows: '.rd-head .jb-badge', open: async page => {
      const noise = page.locator('.list.all .nfold', {has: page.locator('.preview', {hasText: 'Indeed'})});
      if (await noise.evaluate(line => line.classList.contains('collapsed'))) await noise.click();
      await page.locator(`.list.all .row[data-id="${match}"] .jb-badge`).waitFor();
    }},
    {name: 'the calendar\'s month', path: '/calendar', shows: '.cal-month'},
    // Over the month: a calendar address that names no view takes the one last used.
    {name: 'the editor', path: '/calendar/new?kind=event', shows: '.editor'},
    {name: 'the calendar\'s week', path: '/calendar?view=week', shows: '.cal-week'},
    {name: 'News, a story open', path: `/news/story/${story}`, shows: '.pane .rd-subj'},
    {name: 'Jobs, an application open', path: `/jobs/${application}`, shows: '.jb-pane .jb-want'},
    {name: 'Jobs, Assign to… open', path: '/jobs', shows: '.jb-need', widths: TARGET_ONLY, open: async page => {
      await page.locator('.jb-need .btn.out', {hasText: 'Assign to…'}).click();
      await page.getByRole('menu', {name: 'Assign to'}).waitFor();
    }},
    {name: 'Jobs, an item\'s email open', path: '/jobs', shows: '.jb-need', open: async page => {
      const subject = page.locator('.jb-need button.what').first();
      if (await subject.getAttribute('aria-pressed') !== 'true') await subject.click();
      await page.locator('.jb-pane .rd-body').waitFor();
    }},
    {name: 'Jobs, More and Merge with… open', path: `/jobs/${application}`, shows: '.jb-pane .jb-want', widths: TARGET_ONLY, open: async page => {
      await page.locator('.jb-pane').getByRole('button', {name: 'More'}).click();
      await page.getByRole('menuitem', {name: 'Merge with…'}).hover();
      await page.getByRole('textbox', {name: 'Search applications'}).waitFor();
    }},
    ...SETTINGS_PAGES.map(name => ({name: `Settings › ${name}`, path: `/settings/${name}`, shows: '.settings .set-nav .nav.on', widths: [SIZES.target.width, 820]})),
    // Jobs's states, last, as they change the server: the pass's line, the AI down's line, then Jobs off.
    {name: 'Jobs, its history pass and the AI down', path: '/jobs', shows: '.jb-scroll .jb-tr', widths: TARGET_ONLY, open: async page => {
      const database = new DatabaseSync(path.join(setpoint.dataDir, 'setpoint.sqlite'));
      try {
        database.exec('PRAGMA busy_timeout = 5000');
        database.exec(`UPDATE jobs_history SET state = 'running', started_at = '2026-10-07T16:00:00.000Z', total = 330, read = NULL, finished_at = NULL;
          INSERT OR REPLACE INTO jobs_reader (id, last_success_at, last_failure_at, failing_since, last_error, last_error_kind)
            VALUES (1, NULL, '2026-10-07T16:10:00.000Z', '2026-10-07T15:52:00.000Z', 'Anthropic: Overloaded (529)', 'transient')`);
      } finally {
        database.close();
      }
      // A `jobs` event has the page ask again.
      await setpoint.api('POST', `/jobs/applications/${rows.find(row => row.company === 'Trey Research')!.id}/lookup`);
      await until('both lines', () => page.locator('.jb-col > .jb-state').count(), count => count === 2);
    }},
    {name: 'Jobs, off', path: '/jobs', shows: '.hd-title', widths: TARGET_ONLY, open: async page => {
      await setpoint.api('PATCH', '/jobs/settings', {enabled: false});
      await page.locator('.jb-empty').waitFor();
    }},
  ];
}

/** Goes to `route` and waits for it, Night first. */
async function visit(page: Page, base: string, route: Route) {
  await page.emulateMedia({colorScheme: 'dark'});
  await page.goto(`${base}${route.path}`);
  await page.locator(route.shows).first().waitFor();
  // The pointer out of the way, so no hover card covers anything.
  await page.mouse.move(0, 0);
  await route.open?.(page);
}

/** Sets Night or Light and waits for it to land. */
async function show(page: Page, theme: typeof THEMES[number]) {
  await page.emulateMedia({colorScheme: theme});
  await until(NAMES[theme], () => page.evaluate(() => document.documentElement.dataset.theme), value => value === (theme === 'dark' ? 'night' : 'light'));
}

/** Night at `width`, at rest, swept. Answers what it found, each line naming where. */
async function sweepAt(page: Page, setpoint: Setpoint, route: Route, width: number, heard: () => string[]): Promise<string[]> {
  if (page.viewportSize()!.width !== width) {
    await page.setViewportSize({width, height: page.viewportSize()!.height});
    if (route.open) await route.open(page);
  }
  await show(page, 'dark');
  const where = `${route.name}, ${NAMES.dark}, ${width} wide`;
  // Every face asked for, as the harness's goto does: one the page doesn't use yet is "unloaded" until then.
  await page.evaluate(() => Promise.all([...document.fonts].map(face => face.load().catch(() => {}))));
  // What the page asked for answered and drawn, so a late answer can't move it after the read, and one that failed is heard.
  await setpoint.idle();
  return [...await rested(() => page.evaluate(sweepPage)), ...heard()].map(problem => `${where}: ${problem}`);
}

// axe's own color-contrast floor, WCAG AA's 4.5. The mini-month's days outside its month are dim on purpose.
const CONTRAST_FLOOR = 4.5;
// The sidebar's puts its number in a span beside its marks.
const DIM_ON_PURPOSE = '.mini > .o, .mini > .o > .n';

/** axe's violations in `theme`, as rule and element. */
async function axe(page: Page, setpoint: Setpoint, route: Route, theme: typeof THEMES[number]): Promise<string[]> {
  await show(page, theme);
  // What the page asked for answered and drawn, so a late answer can't change it under axe.
  await setpoint.idle();
  const results = await rested(() => (route.within ? new AxeBuilder({page}).include(route.within) : new AxeBuilder({page})).analyze());
  const found: string[] = [];
  for (const violation of results.violations) {
    for (const node of violation.nodes) {
      const target = node.target.join(' ');
      if (violation.id === 'color-contrast') {
        const ratio = (node.any[0]?.data as {contrastRatio?: number} | undefined)?.contrastRatio ?? 0;
        if (ratio >= CONTRAST_FLOOR) continue;
        if (await page.locator(target).first().evaluate((element, dim) => element.matches(dim), DIM_ON_PURPOSE)) continue;
        found.push(`${route.name}, ${NAMES[theme]}: axe color-contrast ${ratio}:1 at ${target}`);
      } else {
        found.push(`${route.name}, ${NAMES[theme]}: axe ${violation.id} at ${target}`);
      }
    }
  }
  return found;
}

// axe in both themes comes before each route's layout reads, so those hear what Light asked for.
test('the main pages keep to their boxes in Night at their widths, and axe finds nothing in Night or Light', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page({width: SIZES.target.width, height: HEIGHT});
    const heard = listen(setpoint, page);
    const found: string[] = [];
    for (const route of await routes(setpoint)) {
      await page.setViewportSize({width: SIZES.target.width, height: HEIGHT});
      await visit(page, setpoint.base, route);
      for (const theme of THEMES) found.push(...await axe(page, setpoint, route, theme));
      for (const width of route.widths ?? WIDTHS) found.push(...await sweepAt(page, setpoint, route, width, heard));
    }
    assert.deepEqual(found, []);
  } finally {
    await setpoint.stop();
  }
});

test('the phone\'s Inbox, Sent, Drafts, Snoozed and News keep to their boxes in Night, and axe finds nothing in Night or Light', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    // A draft and a snoozed email, which the seed has none of.
    const subject = async (start: string) => (await setpoint.api<InboxOut>('GET', '/mail/inbox')).groups.flatMap(group => group.rows).find(row => row.subject.startsWith(start))!.id;
    const draft = await setpoint.api<{id: number}>('POST', '/mail/drafts', {kind: 'reply', message_id: await subject('Interview availability')});
    await setpoint.api('PATCH', `/mail/drafts/${draft.id}`, {body: [{type: 'paragraph', runs: [{text: 'Tuesday works.', marks: [], href: null}]}]});
    await setpoint.api('POST', `/mail/messages/${await subject('Final exam schedule')}/snooze`, {until: '2026-10-12T16:00:00.000Z'});
    const page = await setpoint.page('iphone');
    const heard = listen(setpoint, page);
    const {stories} = await setpoint.api<NewsSectionOut>('GET', '/news/sections/local');
    const story = stories.find(one => one.headline.startsWith('Brush fire near the 210'))!.id;
    const found: string[] = [];
    for (const route of [
      {name: 'the phone\'s Inbox', path: '/inbox', shows: '.list .row'},
      {name: 'the phone\'s Sent', path: '/sent', shows: '.list .row'},
      {name: 'the phone\'s Drafts', path: '/drafts', shows: '.drafts-list .row'},
      {name: 'the phone\'s Snoozed', path: '/snoozed', shows: '.snoozed-list .row'},
      {name: 'the phone\'s News', path: '/news', shows: '.nw-recap .nw-recap-row'},
      {name: 'the phone\'s News, a story open', path: `/news/story/${story}`, shows: '.pane .rd-subj'},
    ]) {
      await visit(page, setpoint.base, route);
      for (const theme of THEMES) found.push(...await axe(page, setpoint, route, theme));
      found.push(...await sweepAt(page, setpoint, route, SIZES.iphone.width, heard));
    }
    assert.deepEqual(found, []);
  } finally {
    await setpoint.stop();
  }
});

test('the phone\'s editor sheet keeps to its boxes in Night, and axe finds nothing in Night or Light', async () => {
  const setpoint = await startSetpoint({clock: 'frozen'});
  try {
    const page = await setpoint.page('iphone');
    const heard = listen(setpoint, page);
    const route: Route = {name: 'the phone\'s editor sheet', path: '/calendar', shows: '.ph-agenda .pitem', within: '.ph-sheet', open: async at => {
      await at.getByRole('button', {name: 'New event'}).tap();
      await at.locator('.ph-editor').waitFor();
    }};
    await visit(page, setpoint.base, route);
    const found: string[] = [];
    for (const theme of THEMES) found.push(...await axe(page, setpoint, route, theme));
    found.push(...await sweepAt(page, setpoint, route, SIZES.iphone.width, heard));
    assert.deepEqual(found, []);
  } finally {
    await setpoint.stop();
  }
});
