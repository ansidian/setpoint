// Alfred and a mail conversation, under his answer. His proposal is a chip with the Inbox's own words
// and Apply: Apply does it as the Inbox does, the chip goes, the toast says what it did with Undo,
// and Undo puts the conversation back and the chip with it; each is told to the server as acted or
// not. Refused, the chip stays and says why. What he did himself is its line in the past: its words
// open the conversation, Undo sends his undo and then says Undone, a read change still on its way
// waits with no Undo, and one changed since says it can no longer be undone. A stopped answer's
// trail names what he did as its line does. A snooze's chip says until when and its toast says so as
// the Inbox's does, refused in the chip once that time has passed; a trash's chip moves it to Trash.
// His trash line waits while its commands do, its words opening nothing while it's in Trash, and a
// refused one shows the provider's words with Try again and Move back. The server is faked at fetch.
import type {AnswerMailActionOut, AnswerOut, CommandOut, ConversationUndo, MailProposalOut} from '@setpoint/shared';
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {AnswerCard} from '../../src/app/search/AnswerCard.tsx';
import type {Alfred} from '../../src/app/search/state.ts';
import {dismissToast} from '../../src/app/toast.ts';
import {ToastPill} from '../../src/app/ToastPill.tsx';

const BACK = 'Move ‘Lease renewal terms’ from Parkside back to the Inbox';
const MARKED = 'Marked ‘Lease renewal terms’ from Parkside done';
const UNDO: ConversationUndo = {emails: [{id: 4, done_at: '2026-10-06T12:00:00.000Z', opened_before_done: true, pinned_at: null, snoozed_until: null, returned_at: null, trash_due_at: null}], read: [], trashed: []};

const proposal = (fields: Partial<MailProposalOut> = {}): MailProposalOut => ({action: 'inbox', message_id: 4, subject: 'Lease renewal terms', from: 'Parkside', line: BACK, ...fields});
const mailAction = (fields: Partial<AnswerMailActionOut> = {}): AnswerMailActionOut => ({action_id: 1, kind: 'mail', action: 'done', message_id: 4, line: MARKED, undo: 'ready', commands: [], ...fields});

let turns = 300;
const turn = (fields: Partial<AnswerOut>): AnswerOut => ({
  conversation_id: 1, turn_id: ++turns, at: SEED_NOW, question: 'the Parkside email', answer: 'Done.', emphasis: [],
  sources: [], items: [], applications: [], searched: [], proposals: [], fixes: [], trail: [], stopped: false, ...fields,
});
const alfredWith = (answers: AnswerOut[]): Alfred => ({open: true, turns: answers, waiting: null, step: null, trail: [], error: null, failed: null, start: vi.fn(), ask: vi.fn(), close: vi.fn()});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});

let sent: {path: string; body: unknown}[] = [];
let stored = new Map<number, AnswerMailActionOut>();
let refuseChange = false;
let changedMeanwhile = false;
beforeEach(() => {
  sent = [];
  stored = new Map();
  refuseChange = false;
  changedMeanwhile = false;
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    const path = url.pathname.replace(/^\/api/, '');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') sent.push({path, body: init?.body ? JSON.parse(String(init.body)) : null});
    if (/^\/mail\/conversations\/\d+\/(done|read|pin|snooze|trash)$/.test(path)) {
      if (refuseChange) return json({error: {code: 'provider', message: 'Gmail refused it.'}}, 502);
      return json({commands: [], undo: UNDO});
    }
    if (path === '/mail/conversations/undo') return json({commands: [], undo: UNDO});
    if (path === '/alfred/acted') return new Response(null, {status: 204});
    const moved = /^\/commands\/(\d+)\/move-back$/.exec(path);
    if (moved) {
      for (const [key, one] of stored) stored.set(key, {...one, commands: one.commands.map(command => (command.id === Number(moved[1]) ? {...command, state: 'reverted' as const} : command))});
      return json(command({id: Number(moved[1]), state: 'reverted'}));
    }
    const id = /^\/alfred\/actions\/(\d+)/.exec(path);
    if (id) {
      const now = stored.get(Number(id[1]))!;
      if (!path.endsWith('/undo')) return json(now);
      if (changedMeanwhile) {
        stored.set(now.action_id, {...now, undo: 'changed'});
        return json({error: {code: 'not_undoable', message: 'It has changed since, so it can no longer be undone.'}}, 409);
      }
      const undone = {...now, undo: 'undone' as const};
      stored.set(now.action_id, undone);
      return json(undone);
    }
    return json({keys: {anthropic: true}});
  });
});
afterEach(() => {
  dismissToast();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function card(fields: Partial<AnswerOut>, onOpen = vi.fn()) {
  for (const one of fields.actions ?? []) if (one.kind === 'mail') stored.set(one.action_id, one);
  const answer = turn(fields);
  await render(
    <div className="app" style={{position: 'relative', width: 900, height: 700}}>
      <div style={{width: 560}}><AnswerCard alfred={alfredWith([answer])} scoped={false} openId={null} accounts={new Map()} now={Date.parse(SEED_NOW)} timeZone={SEED_TIME_ZONE} onOpen={onOpen} /></div>
      <ToastPill />
    </div>,
  );
  return {turnId: answer.turn_id, onOpen};
}

const chip = () => page.getByRole('region', {name: 'Proposal: back to the Inbox'});
const line = (name: string) => page.getByRole('group', {name});

test('his proposal is a chip with his line and Apply; nothing is sent until Apply', async () => {
  await card({mail: [proposal()]});
  await expect.element(chip().getByText(BACK)).toBeVisible();
  await expect.element(chip().getByRole('button', {name: 'Apply'})).toBeVisible();
  expect(sent).toEqual([]);
});

test('Apply moves it as the Inbox does, the chip goes and the toast says so; Undo puts it back and the chip with it, each told to the server', async () => {
  const {turnId} = await card({mail: [proposal()]});
  await userEvent.click(chip().getByRole('button', {name: 'Apply'}));
  await expect.element(page.getByText('Back in the Inbox')).toBeVisible();
  await expect.poll(() => chip().query()).toBeNull();
  await expect.poll(() => sent).toEqual([
    {path: '/mail/conversations/4/done', body: {done: false}},
    {path: '/alfred/acted', body: {turn_id: turnId, index: 0, mail: true, acted: true}},
  ]);

  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.element(chip()).toBeVisible();
  await expect.poll(() => sent.slice(2)).toEqual([
    {path: '/mail/conversations/undo', body: UNDO},
    {path: '/alfred/acted', body: {turn_id: turnId, index: 0, mail: true, acted: false}},
  ]);
});

test('one applied already shows no chip', async () => {
  await card({mail: [proposal({acted: true}), proposal({action: 'pin', line: 'Pin ‘Lease renewal terms’ from Parkside'})]});
  await expect.element(page.getByRole('region', {name: 'Proposal: pin'})).toBeVisible();
  expect(chip().query()).toBeNull();
});

test('Apply refused: the chip stays and says why, and nothing is told as acted', async () => {
  refuseChange = true;
  await card({mail: [proposal()]});
  await userEvent.click(chip().getByRole('button', {name: 'Apply'}));
  await expect.element(chip().getByText('Failed to move back to the Inbox, Gmail refused it')).toBeVisible();
  await expect.element(chip().getByRole('button', {name: 'Apply'})).toBeEnabled();
  expect(sent.map(one => one.path)).not.toContain('/alfred/acted');
});

test('what he did is its line in the past: its words open the conversation, and Undo sends his undo and then says Undone', async () => {
  const {onOpen} = await card({actions: [mailAction()]});
  await userEvent.click(line(MARKED).getByRole('button', {name: MARKED}));
  expect(onOpen).toHaveBeenCalledWith(4);
  await userEvent.click(line(MARKED).getByRole('button', {name: 'Undo'}));
  await expect.element(line(MARKED).getByText('Undone')).toBeVisible();
  expect(line(MARKED).getByRole('button', {name: 'Undo'}).query()).toBeNull();
  expect(sent.map(one => one.path)).toEqual(['/alfred/actions/1/undo']);
});

test('a read change still on its way waits with no Undo; one changed since says it can no longer be undone', async () => {
  const UNREAD = 'Marked ‘Lease renewal terms’ from Parkside unread';
  await card({actions: [mailAction({action: 'unread', line: UNREAD, undo: 'waiting'}), mailAction({action_id: 2, undo: 'changed'})]});
  await expect.element(line(UNREAD).getByLabelText('Saving')).toBeVisible();
  expect(line(UNREAD).getByRole('button', {name: 'Undo'}).query()).toBeNull();
  await expect.element(line(MARKED).getByText('Can no longer be undone')).toBeVisible();
  expect(line(MARKED).getByRole('button', {name: 'Undo'}).query()).toBeNull();
});

test('an Undo refused because it changed meanwhile says why, and the line then says it can no longer be undone', async () => {
  changedMeanwhile = true;
  await card({actions: [mailAction()]});
  await userEvent.click(line(MARKED).getByRole('button', {name: 'Undo'}));
  await expect.element(line(MARKED).getByRole('alert')).toHaveTextContent('It has changed since, so it can no longer be undone.');
  await expect.element(line(MARKED).getByText('Can no longer be undone')).toBeVisible();
});

test('a stopped answer\'s trail names what he did to the conversation as its line does', async () => {
  await card({actions: [mailAction()], stopped: true, answer: null, trail: [{tool: 'acted', kind: 'mail', action: 'done', line: MARKED}]});
  await expect.element(line(MARKED)).toBeVisible();
  expect([...document.querySelectorAll('.trail .done-step')].map(step => step.textContent)).toEqual([MARKED]);
});

const command = (fields: Partial<CommandOut> = {}): CommandOut => ({
  id: 70, target: 'message', target_id: 4, kind: 'trash', state: 'confirmed', provider: 'gmail', provider_message: null,
  retry: null, can_retry: false, can_move_back: false, previous: null, created_at: SEED_NOW, settled_at: null, ...fields,
});
// Mon Oct 12 at 9:00 AM, by the seed's zone.
const MONDAY = '2026-10-12T16:00:00.000Z';
const SNOOZE = 'Snooze ‘Lease renewal terms’ from Parkside until Mon at 9:00 AM';
const TRASH = 'Move ‘Lease renewal terms’ from Parkside to Trash';
const TRASHED = 'Moved ‘Lease renewal terms’ from Parkside to Trash';
const snoozeChip = () => page.getByRole('region', {name: 'Proposal: snooze'});
const trashChip = () => page.getByRole('region', {name: 'Proposal: move to Trash'});

test('a snooze\'s chip says until when; Apply snoozes it until then as the Inbox does, the toast saying until when, and Undo puts it back', async () => {
  vi.useFakeTimers({shouldAdvanceTime: true});
  vi.setSystemTime(SEED_NOW);
  const {turnId} = await card({mail: [proposal({action: 'snooze', until: MONDAY, line: SNOOZE})]});
  await expect.element(snoozeChip().getByText(SNOOZE)).toBeVisible();
  await userEvent.click(snoozeChip().getByRole('button', {name: 'Apply'}));
  await expect.element(page.getByText('Snoozed until Mon 9:00 AM')).toBeVisible();
  await expect.poll(() => snoozeChip().query()).toBeNull();
  await expect.poll(() => sent).toEqual([
    {path: '/mail/conversations/4/snooze', body: {until: MONDAY}},
    {path: '/alfred/acted', body: {turn_id: turnId, index: 0, mail: true, acted: true}},
  ]);
  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.element(snoozeChip()).toBeVisible();
  await expect.poll(() => sent.slice(2).map(one => one.path)).toEqual(['/mail/conversations/undo', '/alfred/acted']);
});

test('a snooze\'s chip once its time has passed: Apply is refused in the chip, and nothing is sent', async () => {
  vi.useFakeTimers({shouldAdvanceTime: true});
  vi.setSystemTime(Date.parse(MONDAY) + 60_000);
  await card({mail: [proposal({action: 'snooze', until: MONDAY, line: SNOOZE})]});
  await userEvent.click(snoozeChip().getByRole('button', {name: 'Apply'}));
  await expect.element(snoozeChip().getByText('Failed to snooze, that time has passed')).toBeVisible();
  expect(sent).toEqual([]);
});

test('a trash\'s chip: Apply moves it to Trash as the Inbox does, the toast says so, and Undo brings it back', async () => {
  await card({mail: [proposal({action: 'trash', line: TRASH})]});
  await expect.element(trashChip().getByText(TRASH)).toBeVisible();
  await userEvent.click(trashChip().getByRole('button', {name: 'Apply'}));
  await expect.element(page.getByText('Moved to Trash')).toBeVisible();
  await expect.poll(() => sent.map(one => one.path)).toEqual(['/mail/conversations/4/trash', '/alfred/acted']);
  await userEvent.click(page.getByRole('button', {name: 'Undo'}));
  await expect.element(trashChip()).toBeVisible();
});

test('his snooze is its line in the past, opening the conversation, with Undo', async () => {
  const SNOOZED = 'Snoozed ‘Lease renewal terms’ from Parkside until Mon at 9:00 AM';
  const {onOpen} = await card({actions: [mailAction({action: 'snooze', line: SNOOZED})]});
  await userEvent.click(line(SNOOZED).getByRole('button', {name: SNOOZED}));
  expect(onOpen).toHaveBeenCalledWith(4);
  await expect.element(line(SNOOZED).getByRole('button', {name: 'Undo'})).toBeVisible();
});

test('his trash waits with no Undo while its commands do; confirmed, it has Undo, and its words open nothing while it\'s in Trash', async () => {
  await card({actions: [
    mailAction({action: 'trash', line: TRASHED, undo: 'waiting', commands: [command({state: 'pending'})]}),
    mailAction({action_id: 2, action: 'trash', line: 'Moved ‘Rent receipt’ from Parkside to Trash', commands: [command({id: 71})]}),
  ]});
  await expect.element(line(TRASHED).getByLabelText('Saving')).toBeVisible();
  expect(line(TRASHED).getByRole('button', {name: 'Undo'}).query()).toBeNull();
  const confirmed = line('Moved ‘Rent receipt’ from Parkside to Trash');
  await expect.element(confirmed.getByRole('button', {name: 'Undo'})).toBeVisible();
  expect(confirmed.getByRole('button', {name: 'Moved ‘Rent receipt’ from Parkside to Trash'}).query()).toBeNull();
});

test('his trash refused by its provider shows its words with Try again and Move back; Move back says Moved back', async () => {
  await card({actions: [mailAction({action: 'trash', line: TRASHED, undo: 'waiting', commands: [command({state: 'failed', provider_message: 'Mailbox is locked', can_retry: true, can_move_back: true})]})]});
  await expect.element(line(TRASHED).getByRole('alert')).toHaveTextContent('Mailbox is locked.');
  await expect.element(line(TRASHED).getByRole('button', {name: 'Try again'})).toBeVisible();
  expect(line(TRASHED).getByRole('button', {name: 'Undo'}).query()).toBeNull();
  await userEvent.click(line(TRASHED).getByRole('button', {name: 'Move back'}));
  await expect.element(line(TRASHED).getByText('Moved back')).toBeVisible();
  expect(sent.map(one => one.path)).toEqual(['/commands/70/move-back']);
});
