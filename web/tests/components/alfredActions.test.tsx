// What Alfred did himself in an answer, one line each after his words and before any proposal: the
// line in the past with its change's state. Pending shows the spinner and no Undo; confirmed has
// Undo, which sends the undo and then says Undone; refused shows the provider's words with Try again
// and the calendar's Move back for its kind (a create's Discard), and moved back says so in its words. Once the item has changed since, the line says it can no
// longer be undone, and a repeating item's change says it can't be undone here. A failed answer
// keeps its lines and says it didn't finish. A delete's line has no Undo and opens nothing; a line
// whose item is still there (a completed task) opens its card. The server is faked at fetch: the action as it stands,
// its undo and the command's retry and move back.
import type {AnswerItemActionOut, AnswerOut, CommandOut, ItemOut, ProposalOut} from '@setpoint/shared';
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {AnswerCard} from '../../src/app/search/AnswerCard.tsx';
import type {Alfred} from '../../src/app/search/state.ts';

const NOW = Date.parse(SEED_NOW);

const command = (fields: Partial<CommandOut>): CommandOut => ({
  id: 60, target: 'item', target_id: 47, kind: 'item_create', state: 'confirmed', provider: 'google', provider_message: null, retry: null,
  can_retry: false, can_move_back: false, previous: null, created_at: SEED_NOW, settled_at: SEED_NOW, ...fields,
} as CommandOut);

const action = (fields: Partial<AnswerItemActionOut>): AnswerItemActionOut => ({
  action_id: 1, kind: 'create', item_kind: 'event', item_id: 47, line: 'Created ‘Dentist’ Tue at 3:00 PM',
  command: command({}), undo: 'ready', undo_command: null, item: null, ...fields,
});

const LUNCH: ProposalOut = {
  kind: 'event', message_id: null, from_email: [], conflict: null,
  item: {kind: 'event', calendar_id: 2, title: 'Lunch with Kim', all_day: false, starts_at: '2026-10-09T19:00:00.000Z', ends_at: '2026-10-09T20:00:00.000Z', start_date: null, end_date: null, due_date: null, due_at: null, time_zone: SEED_TIME_ZONE, place: null, project: null},
};

// A task he completed, still on its day.
const BANK: ItemOut = {
  key: '48', id: 48, calendar_id: 3, kind: 'task', title: 'Call the bank', time_zone: SEED_TIME_ZONE, recurring: false, recurrence: null, occurrence_start: null,
  place: null, address: null, attendees: [], reminders: [], leave_reminder: false, leave_buffer: null, project: 'Home', done: true, done_at: SEED_NOW, can_reopen: true, command: null,
  all_day: true, starts_at: null, ends_at: null, start_date: null, end_date: null, due_date: '2026-10-08', due_at: null,
  read_only: false, birthday: false, due_string: null, time_to_leave: null, push: null, colour: null, labels: [], repeat: null, link: null, transparency: null, description: null, subtasks: [], parent_id: null,
};

const turn = (fields: Partial<AnswerOut>): AnswerOut => ({
  conversation_id: 1, turn_id: 1, at: SEED_NOW, question: 'add dentist Tuesday at 3', answer: 'I added Dentist for Tuesday at 3:00 PM.', emphasis: [],
  sources: [], items: [], applications: [], searched: [], proposals: [], fixes: [], trail: [], stopped: false, ...fields,
});

const alfredWith = (turns: AnswerOut[]): Alfred => ({
  open: true, turns, waiting: null, step: null, trail: [], error: null, failed: null, start: vi.fn(), ask: vi.fn(), close: vi.fn(),
});

const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});

// The actions as the server has them now, by id; a POST changes them as the server would.
let stored = new Map<number, AnswerItemActionOut>();
let sent: {method: string; path: string}[] = [];
beforeEach(() => {
  stored = new Map();
  sent = [];
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    const path = url.pathname.replace(/^\/api/, '');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') sent.push({method, path});
    const id = /^\/alfred\/actions\/(\d+)/.exec(path);
    if (id) {
      const now = stored.get(Number(id[1]))!;
      if (path.endsWith('/undo')) {
        const undone = {...now, undo: 'undone' as const, undo_command: command({id: 61, kind: 'item_delete'})};
        stored.set(now.action_id, undone);
        return json(undone);
      }
      return json(now);
    }
    const settled = /^\/commands\/(\d+)\/(retry|move-back)$/.exec(path);
    if (settled) {
      const found = [...stored.values()].find(one => one.command.id === Number(settled[1]))!;
      const state: CommandOut['state'] = settled[2] === 'retry' ? 'confirmed' : 'reverted';
      stored.set(found.action_id, {...found, command: {...found.command, state, provider_message: null}, undo: state === 'confirmed' ? 'ready' : 'waiting'});
      return json(stored.get(found.action_id)!.command);
    }
    if (path === '/items') return json({from: url.searchParams.get('from'), to: url.searchParams.get('to'), items: url.searchParams.get('from') === BANK.due_date ? [BANK] : []});
    if (path.endsWith('/calendars') || path.endsWith('/todoist/projects')) return json([]);
    return json({keys: {anthropic: true}});
  });
});
afterEach(() => vi.restoreAllMocks());

async function card(actions: AnswerItemActionOut[], fields: Partial<AnswerOut> = {}) {
  for (const one of actions) stored.set(one.action_id, one);
  await render(
    <div className="app" style={{position: 'relative', width: 900, height: 700}}>
      <div style={{width: 560}}><AnswerCard alfred={alfredWith([turn({actions, ...fields})])} scoped={false} openId={null} accounts={new Map()} now={NOW} timeZone={SEED_TIME_ZONE} onOpen={vi.fn()} /></div>
    </div>,
  );
}

const line = (name: string) => page.getByRole('group', {name});

test('a confirmed action is a line in the past after his words with Undo, and Undo sends the undo and then says Undone', async () => {
  await card([action({}), action({action_id: 2, item_kind: 'task', item_id: 48, line: 'Created ‘Call the bank’ Thu', command: command({id: 62, target_id: 48})})]);
  await expect.element(line('Created ‘Dentist’ Tue at 3:00 PM')).toBeVisible();
  await expect.element(line('Created ‘Call the bank’ Thu').getByRole('button', {name: 'Undo'})).toBeVisible();

  await userEvent.click(line('Created ‘Dentist’ Tue at 3:00 PM').getByRole('button', {name: 'Undo'}));
  await expect.element(line('Created ‘Dentist’ Tue at 3:00 PM').getByText('Undone')).toBeVisible();
  expect(line('Created ‘Dentist’ Tue at 3:00 PM').getByRole('button', {name: 'Undo'}).query()).toBeNull();
  expect(sent).toEqual([{method: 'POST', path: '/alfred/actions/1/undo'}]);
  // The other line is untouched.
  await expect.element(line('Created ‘Call the bank’ Thu').getByRole('button', {name: 'Undo'})).toBeVisible();
});

test('a pending action shows it saving and offers no Undo yet', async () => {
  await card([action({command: command({state: 'pending', settled_at: null}), undo: 'waiting'})]);
  await expect.element(line('Created ‘Dentist’ Tue at 3:00 PM').getByLabelText('Saving')).toBeVisible();
  expect(line('Created ‘Dentist’ Tue at 3:00 PM').getByRole('button', {name: 'Undo'}).query()).toBeNull();
});

test('a refused change shows the provider\'s words with Try again and Move back; Try again sends the retry and Undo comes', async () => {
  const refused = action({kind: 'change', item_id: 3, line: 'Moved ‘Dinner with Sam’ to Sat at 7:00 PM', undo: 'waiting',
    command: command({id: 63, kind: 'item_update', target_id: 3, state: 'failed', provider_message: 'The requested event was modified by another client', can_retry: true, can_move_back: true})});
  await card([refused]);
  const moved = line('Moved ‘Dinner with Sam’ to Sat at 7:00 PM');
  await expect.element(moved.getByRole('alert')).toHaveTextContent('The requested event was modified by another client.');
  expect(moved.getByRole('button', {name: 'Undo'}).query()).toBeNull();
  await userEvent.click(moved.getByRole('button', {name: 'Try again'}));
  await expect.element(moved.getByRole('button', {name: 'Undo'})).toBeVisible();
  expect(moved.getByRole('alert').query()).toBeNull();
  expect(sent).toEqual([{method: 'POST', path: '/commands/63/retry'}]);
});

test('Move back on a refused change sends it and the line says Moved back', async () => {
  await card([action({kind: 'change', item_id: 3, line: 'Moved ‘Dinner with Sam’ to Sat at 7:00 PM', undo: 'waiting',
    command: command({id: 63, kind: 'item_update', target_id: 3, state: 'failed', provider_message: 'Nope', can_retry: true, can_move_back: true})})]);
  const moved = line('Moved ‘Dinner with Sam’ to Sat at 7:00 PM');
  await userEvent.click(moved.getByRole('button', {name: 'Move back'}));
  await expect.element(moved.getByText('Moved back')).toBeVisible();
  expect(moved.getByRole('button', {name: 'Try again'}).query()).toBeNull();
  expect(sent).toEqual([{method: 'POST', path: '/commands/63/move-back'}]);
});

test('a refused create offers Discard, not Move back, and once discarded says so', async () => {
  await card([action({undo: 'waiting', command: command({id: 65, state: 'failed', provider: 'todoist', provider_message: 'Insufficient permissions (403 Forbidden)', can_retry: true, can_move_back: true})})]);
  const created = line('Created ‘Dentist’ Tue at 3:00 PM');
  expect(created.getByRole('button', {name: 'Move back'}).query()).toBeNull();
  await userEvent.click(created.getByRole('button', {name: 'Discard'}));
  await expect.element(created.getByText('Discarded')).toBeVisible();
  expect(sent).toEqual([{method: 'POST', path: '/commands/65/move-back'}]);
});

test('an item changed since can no longer be undone, and a repeating one\'s change can\'t be undone here', async () => {
  await card([
    action({undo: 'changed'}),
    action({action_id: 2, kind: 'change', item_id: 7, line: 'Moved ‘Gym’ to Thu at 7:00 AM, this event only', undo: 'repeating', command: command({id: 64, kind: 'item_update', target_id: 7})}),
  ]);
  await expect.element(line('Created ‘Dentist’ Tue at 3:00 PM').getByText('Can no longer be undone')).toBeVisible();
  await expect.element(line('Moved ‘Gym’ to Thu at 7:00 AM, this event only').getByText('Can’t be undone here')).toBeVisible();
  expect(page.getByRole('button', {name: 'Undo'}).query()).toBeNull();
});

test('a failed answer keeps its lines with Undo and says it didn\'t finish', async () => {
  await card([action({})], {failed: true, answer: null});
  await expect.element(page.getByText('Didn’t finish')).toBeVisible();
  await expect.element(line('Created ‘Dentist’ Tue at 3:00 PM').getByRole('button', {name: 'Undo'})).toBeVisible();
});

test('the lines sit after his words and before a proposal', async () => {
  await card([action({})], {proposals: [LUNCH]});
  await expect.element(line('Created ‘Dentist’ Tue at 3:00 PM')).toBeVisible();
  const words = page.getByText('I added Dentist for Tuesday at 3:00 PM.').element();
  const acted = line('Created ‘Dentist’ Tue at 3:00 PM').element();
  const proposal = page.getByText('Lunch with Kim').element();
  expect(words.compareDocumentPosition(acted) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(acted.compareDocumentPosition(proposal) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('a delete\'s line has no Undo and opens nothing; a completed task\'s line opens its card', async () => {
  await card([
    action({kind: 'delete', item_id: 41, line: 'Deleted ‘Dinner with Sam’ Fri at 7:00 PM', undo: 'none', command: command({id: 65, kind: 'item_delete', target_id: 41})}),
    action({action_id: 2, kind: 'complete', item_kind: 'task', item_id: 48, line: 'Completed ‘Call the bank’', command: command({id: 66, kind: 'item_complete', target_id: 48}),
      item: {key: '48', id: 48, kind: 'task', calendar_id: 3, title: 'Call the bank', date: '2026-10-08', start: null, all_day: true, occurrence_start: null}}),
  ]);
  const deleted = line('Deleted ‘Dinner with Sam’ Fri at 7:00 PM');
  await expect.element(deleted).toBeVisible();
  expect(deleted.getByRole('button').query()).toBeNull();

  const completed = line('Completed ‘Call the bank’');
  await expect.element(completed.getByRole('button', {name: 'Undo'})).toBeVisible();
  await userEvent.click(completed.getByRole('button', {name: /Completed ‘Call the bank’/}));
  await expect.element(page.getByRole('dialog', {name: 'Call the bank'})).toBeVisible();
  await expect.element(completed.getByRole('button', {name: /Completed ‘Call the bank’/})).toHaveAttribute('aria-expanded', 'true');
  expect(sent).toEqual([]);
});
