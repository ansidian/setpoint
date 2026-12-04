// The sidebar's Drafts and Scheduled rows (app/Sidebar.tsx), from the drafts list as the server
// gives it: an email being sent (a plain Send, held or at the provider) counts on neither, one that
// failed is a draft again, and Send later's is Scheduled's until it has gone. The server's mark
// decides which a hold is, never the clock.
import {SEED_NOW, SEND_HOLD_MS} from '@setpoint/shared';
import type {DraftRowOut, DraftsOut} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {clearCache} from '../../src/api/client.ts';
import {Sidebar} from '../../src/app/Sidebar.tsx';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
const soon = new Date(Date.parse(SEED_NOW) + SEND_HOLD_MS).toISOString();
const tomorrow = new Date(Date.parse(SEED_NOW) + 24 * 60 * 60_000).toISOString();

const row = (id: number, fields: Partial<DraftRowOut> = {}): DraftRowOut => ({
  id, kind: 'new', message_id: null, account_id: 2, to: [{name: 'Sam Lee', address: 'sam@example.org'}], subject: `Draft ${id}`,
  snippet: 'Words.', updated_at: SEED_NOW, send_state: null, send_at: null, scheduled: false, ...fields,
});

let drafts: DraftRowOut[] = [];
beforeEach(async () => {
  // The full sidebar, not the rail it folds to under 1600 px.
  await page.viewport(1700, 900);
  clearCache();
  vi.spyOn(window, 'fetch').mockImplementation(async input => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    const path = url.pathname.replace(/^\/api/, '');
    if (path === '/mail/drafts') return json({drafts, count: drafts.length} satisfies DraftsOut);
    if (path === '/mail/counts') return json({attention: 0, unread: 0, unread_fyi: 0, accounts: []});
    if (path === '/mail/snoozed') return json({rows: []});
    return json({}, 404);
  });
});
afterEach(() => vi.restoreAllMocks());

const nav = (name: string) => page.getByRole('link').filter({hasText: name});

/** The sidebar drawn on these drafts, once it has them: the row named `ready` is up. */
async function shown(list: DraftRowOut[], ready: string) {
  drafts = list;
  await render(<div style={{width: 240, height: 800, display: 'flex'}}><Sidebar route={{page: 'inbox', open: null}} /></div>);
  await expect.element(nav(ready)).toBeVisible();
}

test.each<[string, DraftRowOut['send_state'], string | null]>([
  ['held for Send\'s six seconds', 'held', soon],
  ['at the provider', 'sending', null],
])('a plain Send %s: no Scheduled row, and Drafts counts only the drafts', async (_, state, at) => {
  await shown([row(1), row(2, {send_state: state, send_at: at})], 'Drafts');
  await expect.element(nav('Drafts')).toHaveTextContent('Drafts1');
  expect(nav('Scheduled').elements()).toEqual([]);
});

test('a send that failed is a draft again: Drafts counts it', async () => {
  await shown([row(1, {send_state: 'failed'})], 'Drafts');
  await expect.element(nav('Drafts')).toHaveTextContent('Drafts1');
  expect(nav('Scheduled').elements()).toEqual([]);
});

test.each<[string, DraftRowOut['send_state'], string]>([
  ['held until tomorrow', 'held', tomorrow],
  ['held in its last six seconds', 'held', soon],
  ['at the provider', 'sending', soon],
])('Send later %s: Scheduled 1, and no Drafts count for it', async (_, state, at) => {
  await shown([row(1, {send_state: state, send_at: at, scheduled: true})], 'Scheduled');
  await expect.element(nav('Scheduled')).toHaveTextContent('Scheduled1');
  expect(nav('Drafts').elements()).toEqual([]);
});

