// A draft Alfred wrote, in his answer: who it's to, the subject, the first lines and the account it
// goes from, then Open and Discard while it waits in Drafts. Edited, it says so and keeps both;
// scheduled, Open only; sending, neither; failed, both; sent or deleted, muted with nothing to
// press. A card a later answer rewrote shows only there. It reads the draft as Drafts has it now, so
// what the server says replaces what the answer said. Open on a reply goes to Drafts, where it opens
// under its conversation; on a new email it opens a window. Discard deletes it at once, and the
// toast's Undo starts it again, the card following the draft it now is. The server is faked at fetch.
import type {AccountOut, AnswerDraftOut, AnswerOut, DraftOut} from '@setpoint/shared';
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {clearCache} from '../../src/api/client.ts';
import {closeComposerAt, openComposers} from '../../src/app/compose/composer.ts';
import {AnswerCard} from '../../src/app/search/AnswerCard.tsx';
import type {Alfred} from '../../src/app/search/state.ts';
import {ToastPill} from '../../src/app/ToastPill.tsx';
import {dismissToast} from '../../src/app/toast.ts';

const NOW = Date.parse(SEED_NOW);
const ACCOUNTS = new Map([[2, {id: 2, label: 'Personal', colour: 'cool', address: 'user@example.com', provider: 'gmail', position: 0} as AccountOut]]);
const THEO = {name: 'Theo Walsh', address: 'theo.walsh@example.org'};
const paragraph = (text: string) => ({type: 'paragraph' as const, runs: [{text, marks: [], href: null}]});

const DRAFT: AnswerDraftOut = {
  turn_id: 7, index: 0, draft_id: 40, kind: 'reply', message_id: 55, account_id: 2, to: [THEO], subject: 'Re: Cabin weekend in November',
  lines: 'Hi Theo, Is there parking near the cabin? Thanks!', state: 'ready', send_at: null, scheduled: false,
};
const answerWith = (drafts: AnswerDraftOut[]): AnswerOut => ({
  conversation_id: 1, turn_id: 7, at: SEED_NOW, question: 'Draft a reply to Theo asking about parking', answer: 'A reply to Theo is in Drafts.', emphasis: [],
  sources: [], items: [], applications: [], searched: [], proposals: [], fixes: [], trail: [], stopped: false, drafts,
});
const alfredWith = (turns: AnswerOut[]): Alfred => ({open: true, turns, waiting: null, step: null, trail: [], error: null, failed: null, start: vi.fn(), ask: vi.fn(), close: vi.fn()});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
const DRAFT_OUT: DraftOut = {
  id: 40, kind: 'reply', message_id: 55, from: {account_id: 2, address: 'user@example.com'}, to: [THEO], cc: [], bcc: [], subject: DRAFT.subject,
  body: [paragraph('Hi Theo,'), paragraph('Is there parking near the cabin?')], quote: null, removed_attachments: [], files: [], write: null, created_at: SEED_NOW, updated_at: SEED_NOW, send: null,
};

const NEW_DRAFT: AnswerDraftOut = {...DRAFT, index: 0, draft_id: 42, kind: 'new', message_id: null, subject: 'Cabin weekend plans'};
const NEW_OUT: DraftOut = {...DRAFT_OUT, id: 42, kind: 'new', message_id: null, subject: 'Cabin weekend plans'};

/** The server: the card as it says it stands (`now`), the draft, and what was sent. */
let now: AnswerDraftOut = DRAFT;
let sent: {method: string; path: string; body: unknown}[] = [];
beforeEach(() => {
  now = DRAFT;
  sent = [];
  clearCache();
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    const path = url.pathname.replace(/^\/api/, '');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') sent.push({method, path, body: init?.body ? JSON.parse(String(init.body)) : null});
    if (method === 'DELETE') {
      now = {...now, state: 'deleted'};
      return new Response(null, {status: 204});
    }
    if (method === 'POST' && path === '/mail/drafts') return json({...DRAFT_OUT, id: 41, body: []});
    if (method === 'PATCH') return json({id: 41, updated_at: SEED_NOW});
    if (method === 'POST' && path.endsWith('/restored')) {
      now = {...DRAFT, draft_id: 41};
      return json(now);
    }
    if (path === '/alfred/turns/7/drafts/0') return json(now);
    if (path === '/mail/drafts/40') return json(DRAFT_OUT);
    if (path === '/mail/drafts/42') return json(NEW_OUT);
    if (path.endsWith('/ai')) return json({keys: {anthropic: true}});
    return json([]);
  });
});
afterEach(() => {
  for (const one of openComposers()) closeComposerAt(one.key);
  window.history.replaceState(null, '', '/');
  dismissToast();
  vi.restoreAllMocks();
});

const shown = (drafts: AnswerDraftOut[] = [DRAFT]) => render(<div style={{width: 560}}>
  <AnswerCard alfred={alfredWith([answerWith(drafts)])} scoped={false} openId={null} accounts={ACCOUNTS} now={NOW} timeZone={SEED_TIME_ZONE} onOpen={vi.fn()} />
  <ToastPill />
</div>);
const theCard = () => page.getByRole('region', {name: 'Draft reply'});
const buttons = () => [...document.querySelectorAll('.draft-prop .chip-acts button')].map(button => button.textContent);

test('waiting in Drafts: who it\'s to, the subject, its first lines and its account, with Open and Discard', async () => {
  await shown();
  await expect.element(theCard()).toBeVisible();
  await expect.element(theCard().getByText('To Theo Walsh')).toBeVisible();
  await expect.element(theCard().getByText('Re: Cabin weekend in November')).toBeVisible();
  await expect.element(theCard().getByText('Hi Theo, Is there parking near the cabin? Thanks!')).toBeVisible();
  await expect.element(theCard().getByText('· In Drafts')).toBeVisible();
  await expect.element(theCard().getByText('Personal')).toBeVisible();
  expect(buttons()).toEqual(['Open', 'Discard']);
});

test.each([
  ['edited by the user', {state: 'edited', lines: 'My own words.'}, '· Edited by you', ['Open', 'Discard']],
  ['sending', {state: 'sending'}, '· Sending', []],
  ['held by Send', {state: 'held', send_at: new Date(NOW + 3000).toISOString()}, '· Sending', []],
  ['held by Send, its moment further ahead than a stale clock allows', {state: 'held', send_at: new Date(NOW + 16_000).toISOString()}, '· Sending', []],
  ['scheduled', {state: 'held', send_at: '2026-10-08T16:00:00.000Z', scheduled: true}, '· Scheduled for tomorrow 9:00 AM', ['Open']],
  ['scheduled, at the provider', {state: 'sending', send_at: '2026-10-08T16:00:00.000Z', scheduled: true}, '· Sending', []],
  ['failed to send', {state: 'failed'}, '· Didn’t send', ['Open', 'Discard']],
  ['sent', {state: 'sent'}, '· Sent', []],
  ['deleted', {state: 'deleted'}, '· Deleted from Drafts', []],
] as const)('%s, as the server has it now', async (_, change, line, actions) => {
  now = {...DRAFT, ...change};
  await shown();
  await expect.element(theCard().getByText(line)).toBeVisible();
  expect(buttons()).toEqual(actions);
  if (change.state === 'sent' || change.state === 'deleted') expect(document.querySelector('.draft-prop')!.classList.contains('gone')).toBe(true);
});

test('Open on a reply goes to Drafts with it open, and opens no window', async () => {
  await shown();
  await userEvent.click(theCard().getByRole('button', {name: 'Open'}));
  await expect.poll(() => window.location.pathname).toBe('/drafts/40');
  expect(openComposers().filter(one => one.floating)).toEqual([]);
});

test('Open on a new email opens it in a window, the page as it was', async () => {
  now = NEW_DRAFT;
  const before = window.location.pathname;
  await shown([NEW_DRAFT]);
  await userEvent.click(page.getByRole('region', {name: 'Draft email'}).getByRole('button', {name: 'Open'}));
  await expect.poll(() => openComposers().map(one => [one.draftId, one.floating])).toEqual([[42, true]]);
  expect(window.location.pathname).toBe(before);
});

test('a card a later answer rewrote shows only there', async () => {
  now = {...DRAFT, replaced: true};
  await shown([{...DRAFT, replaced: true}]);
  await expect.element(page.getByText('A reply to Theo is in Drafts.')).toBeVisible();
  expect(document.querySelector('.draft-prop')).toBeNull();
});

test('Discard deletes it at once, and Undo starts it again, the card following the draft it now is', async () => {
  await shown();
  await expect.element(theCard()).toBeVisible();
  document.documentElement.setAttribute('data-hold-toast', '');
  await userEvent.click(theCard().getByRole('button', {name: 'Discard'}));
  await expect.element(theCard().getByText('· Deleted from Drafts')).toBeVisible();
  expect(buttons()).toEqual([]);
  await expect.poll(() => sent.filter(one => one.method === 'DELETE').map(one => one.path)).toEqual(['/mail/drafts/40']);
  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.poll(() => sent.find(one => one.path.endsWith('/restored'))?.body).toEqual({draft_id: 41});
  expect(sent.find(one => one.method === 'PATCH')?.body).toMatchObject({body: DRAFT_OUT.body, to: [THEO], subject: DRAFT.subject});
  await expect.element(theCard().getByText('· In Drafts')).toBeVisible();
  expect(buttons()).toEqual(['Open', 'Discard']);
});
