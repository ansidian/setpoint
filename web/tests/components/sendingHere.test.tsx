// A plain Send in this tab, before the server's next answer: the drafts list and the conversation are
// held at what they were before Send (a plain draft row, the conversation's Draft line), yet the
// sidebar's Drafts count leaves the email out and the conversation's foot offers neither the Draft
// line nor a Reply. Undo brings both back. The server's own answers (an email being sent listed but
// not drawn, the conversation's `sending`) are sidebar.test.tsx's and the server's. The server is
// faked at `fetch`.
import type {AccountOut, ConversationMessageOut, DraftOut, DraftRowOut, FromOut, MailConversationOut} from '@setpoint/shared';
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {clearCache} from '../../src/api/client.ts';
import {ConversationStack} from '../../src/app/ConversationStack.tsx';
import {ComposerRoot} from '../../src/app/compose/Composer.tsx';
import {closeComposerAt, openComposers, openDraft, useOpenComposer} from '../../src/app/compose/composer.ts';
import {Sidebar} from '../../src/app/Sidebar.tsx';
import {ToastPill} from '../../src/app/ToastPill.tsx';
import {dismissToast} from '../../src/app/toast.ts';

const NOW = Date.parse(SEED_NOW);
const EMAIL = 3;
const DRAFT = 9;
const SAM = {name: 'Sam Lee', address: 'sam.lee@example.com'};
const paragraph = (text: string) => ({type: 'paragraph' as const, runs: [{text, marks: [], href: null}]});

const email: ConversationMessageOut = {
  id: EMAIL, account_id: 2, thread_id: 't1', from_name: 'Sam Lee', from_address: SAM.address, organisation: null, via: null,
  subject: 'Dinner Friday?', summary: null, received_at: '2026-10-05T19:40:00Z', unread: false,
  lane: 'fyi', kind: 'people', type: null, protected: false, pinned: false, done: false, fact: null, code: null, trash_due_at: null,
  attachment_count: 0, command: null, body_text: 'Dinner Friday? Blue Door at 7?', body_html: null, key_date: null, security: null, attachments: [],
  remote_content: {domain: 'example.com', trust_domain: 'example.com', sender_authenticated: null, trusted: false, load: false, reason: 'unknown'},
  open_url: null, to: [], cc: [], reply_to: [], expanded: true, excerpt: 'Dinner Friday?', quoted_history: false,
};
// The conversation as the server had it before Send: its reply is a draft.
const CONVERSATION: MailConversationOut = {
  account_id: 2, thread_id: 't1', subject: 'Dinner Friday?', opened_id: EMAIL, row: email, emails: [email],
  draft: {id: DRAFT, message_id: EMAIL}, sending: false, summary: null,
};
const DRAFT_OUT: DraftOut = {
  id: DRAFT, kind: 'reply', message_id: EMAIL, from: {account_id: 2, address: 'user@example.com'}, to: [SAM], cc: [], bcc: [],
  subject: 'Re: Dinner Friday?', body: [paragraph('Friday works.')], quote: null, removed_attachments: [], files: [], write: null,
  created_at: SEED_NOW, updated_at: SEED_NOW, send: null,
};
// The drafts list, held at its answer from before Send: a plain draft row.
const ROW: DraftRowOut = {
  id: DRAFT, kind: 'reply', message_id: EMAIL, account_id: 2, to: [SAM], subject: DRAFT_OUT.subject, snippet: 'Friday works.',
  updated_at: SEED_NOW, send_state: null, send_at: null, scheduled: false,
};
const FROM: FromOut = {accounts: [{account_id: 2, addresses: [{address: 'user@example.com', name: null, primary: true}]}], default_account_id: 2};
const ACCOUNTS = [{id: 2, label: 'Personal', colour: 'cool', address: 'user@example.com', provider: 'gmail', position: 0} as AccountOut];

const sent: string[] = [];
beforeEach(async () => {
  // The full sidebar, not the rail it folds to under 1600 px.
  await page.viewport(1700, 900);
  clearCache();
  sent.length = 0;
  const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}}));
  vi.spyOn(window, 'fetch').mockImplementation((input, init) => {
    const url = new URL(String(input), location.href);
    const path = url.pathname.replace(/^\/api/, '');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') sent.push(`${method} ${path}`);
    if (path === `/mail/drafts/${DRAFT}/send`) return json({...DRAFT_OUT, send: {state: 'held', send_at: SEED_NOW, scheduled: false, error: null}});
    if (path === `/mail/drafts/${DRAFT}/undo`) return json(DRAFT_OUT);
    if (path === `/mail/drafts/${DRAFT}` && method === 'PATCH') return json({id: DRAFT, updated_at: SEED_NOW});
    if (path === `/mail/drafts/${DRAFT}`) return json(DRAFT_OUT);
    if (path === '/mail/drafts') return json({drafts: [ROW], count: 1});
    if (path === '/mail/from') return json(FROM);
    if (path === '/accounts') return json(ACCOUNTS);
    if (path === `/mail/messages/${EMAIL}`) return json(email);
    if (path === '/mail/counts') return json({attention: 0, unread: 0, unread_fyi: 0, accounts: []});
    if (path === '/mail/snoozed') return json({rows: []});
    return json({error: {code: 'not_found', message: 'No such thing.'}}, 404);
  });
});
afterEach(() => {
  for (const one of openComposers()) closeComposerAt(one.key);
  document.documentElement.removeAttribute('data-hold-toast');
  dismissToast();
  vi.restoreAllMocks();
});

/** The sidebar, and the conversation with its composer docked at its foot, as the Inbox has them. */
function Page() {
  const composer = useOpenComposer();
  return (
    <div style={{display: 'flex', height: 880, width: 1680}}>
      <Sidebar route={{page: 'inbox', open: EMAIL}} />
      <div className="pane" style={{width: 680}}>
        <ConversationStack conversation={CONVERSATION} accounts={new Map()} now={NOW} timeZone={SEED_TIME_ZONE} marks={[]} from={FROM} composer={composer} onCard={vi.fn()} />
      </div>
      <ComposerRoot />
      <ToastPill />
    </div>
  );
}

const drafts = () => page.getByRole('link').filter({hasText: 'Drafts'});
const foot = () => document.querySelector('.cv-foot');

test('Send: the Drafts count and the conversation\'s foot leave the email out at once, though the server\'s answers still have it as a draft; Undo brings them back', async () => {
  await render(<Page />);
  await expect.element(drafts()).toHaveTextContent('Drafts1');
  // Its composer at the conversation's foot.
  openDraft(DRAFT);
  await expect.element(page.getByRole('button', {name: 'Send ⌘↵'})).toBeVisible();
  // The toast's time held, so Undo stays offered.
  document.documentElement.setAttribute('data-hold-toast', '');
  await userEvent.click(page.getByRole('button', {name: 'Send ⌘↵'}));
  await expect.poll(() => sent).toContain(`POST /mail/drafts/${DRAFT}/send`);
  await expect.poll(() => document.querySelector('.composer')).toBeNull();
  // The drafts list and the conversation are as they were: this tab knows it sent it.
  await expect.poll(() => drafts().elements().length).toBe(0);
  expect(foot()).toBeNull();
  expect(document.querySelector('.cv-draft, .cv-reply')).toBeNull();

  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.poll(() => sent).toContain(`POST /mail/drafts/${DRAFT}/undo`);
  await expect.element(page.getByRole('textbox', {name: 'Message'})).toBeVisible();
  expect(foot()?.querySelector('.composer')).not.toBeNull();
  await expect.element(drafts()).toHaveTextContent('Drafts1');
});
