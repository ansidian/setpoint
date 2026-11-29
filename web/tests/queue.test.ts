// The changes Setpoint keeps while offline and sends once it's back, as tables: which changes are
// kept, how two to the same thing fold together, what each answer does to the queue, and how the
// queue shows on an answer that doesn't have it yet.
import type {AllOut, InboxOut, ItemsOut, MailConversationOut, MessageRowOut, SnoozedOut} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {answerOutcome, completePath, foldChange, handedOver, queuedView, queueableChange, syncFailureLine} from '../src/logic/queue.ts';
import type {HandOver, Outcome, QueuedChange} from '../src/logic/queue.ts';

describe('which changes are kept while offline', () => {
  test.each<[string, string, unknown, Pick<QueuedChange, 'key' | 'target' | 'value'> | null]>([
    // Read and unread, on an email or its conversation: opening one reads it.
    ['POST', '/mail/conversations/12/open', undefined, {key: 'read:12', target: {kind: 'conversation', id: 12}, value: false}],
    ['POST', '/mail/conversations/12/open', {listed: true}, {key: 'read:12', target: {kind: 'conversation', id: 12}, value: false}],
    ['POST', '/mail/conversations/12/read', {unread: true}, {key: 'read:12', target: {kind: 'conversation', id: 12}, value: true}],
    ['POST', '/mail/conversations/12/read', {unread: false}, {key: 'read:12', target: {kind: 'conversation', id: 12}, value: false}],
    // Done.
    ['POST', '/mail/conversations/12/done', {done: true}, {key: 'done:12', target: {kind: 'conversation', id: 12}, value: true}],
    // Pin and unpin.
    ['POST', '/mail/conversations/12/pin', {pinned: true}, {key: 'pin:12', target: {kind: 'conversation', id: 12}, value: true}],
    ['POST', '/mail/conversations/12/pin', {pinned: false}, {key: 'pin:12', target: {kind: 'conversation', id: 12}, value: false}],
    // Snooze, with its time.
    ['POST', '/mail/conversations/12/snooze', {until: '2026-12-01T17:00:00.000Z'}, {key: 'snooze:12', target: {kind: 'conversation', id: 12}, value: '2026-12-01T17:00:00.000Z'}],
    // Unsnooze, the snooze's own change to none.
    ['POST', '/mail/conversations/12/unsnooze', undefined, {key: 'snooze:12', target: {kind: 'conversation', id: 12}, value: false}],
    // Task complete and uncomplete, a repeating one's occurrence included.
    ['POST', '/items/40/complete', {done: true, occurrence_date: null}, {key: 'complete:40', target: {kind: 'item', id: 40}, value: true}],
    ['POST', '/items/40/complete', {done: true, occurrence_date: '2026-11-29'}, {key: 'complete:40', target: {kind: 'item', id: 40}, value: true}],
    ['POST', '/items/40/complete', {done: false}, {key: 'complete:40', target: {kind: 'item', id: 40}, value: false}],
    // Everything else is refused at once, as before.
    ['POST', '/mail/conversations/12/done', {done: false}, null],
    ['POST', '/mail/conversations/12/trash', undefined, null],
    ['POST', '/mail/conversations/undo', {emails: [], read: [], trashed: []}, null],
    ['POST', '/mail/mark-all-read', {}, null],
    ['POST', '/mail/send', {}, null],
    ['POST', '/mail/drafts', {}, null],
    ['PATCH', '/mail/drafts/3', {}, null],
    ['POST', '/items', {kind: 'task'}, null],
    ['PATCH', '/items/40', {changes: {}}, null],
    ['POST', '/items/40/delete', {}, null],
    ['PUT', '/items/40/subtasks/order', {subtask_ids: []}, null],
    ['PATCH', '/settings', {}, null],
    ['POST', '/auth/sign-out', undefined, null],
    ['POST', '/mail/conversations/abc/done', {done: true}, null],
  ])('%s %s %j', (method, path, body, expected) => {
    const change = queueableChange(method, path, body);
    expect(change && {key: change.key, target: change.target, value: change.value}).toEqual(expected);
  });

  test('a kept change goes out as the same call', () => {
    expect(queueableChange('POST', '/items/40/complete', {done: true, occurrence_date: '2026-11-29'})).toMatchObject({method: 'POST', path: '/items/40/complete', body: {done: true, occurrence_date: '2026-11-29'}});
  });
});

const change = (seq: number, method: string, path: string, body?: unknown): QueuedChange => ({...queueableChange(method, path, body)!, seq});
const done = (seq: number, id: number) => change(seq, 'POST', `/mail/conversations/${id}/done`, {done: true});
const read = (seq: number, id: number, unread: boolean) => change(seq, 'POST', `/mail/conversations/${id}/read`, {unread});
const open = (seq: number, id: number) => change(seq, 'POST', `/mail/conversations/${id}/open`);
const pin = (seq: number, id: number, pinned: boolean) => change(seq, 'POST', `/mail/conversations/${id}/pin`, {pinned});
const snooze = (seq: number, id: number, until: string) => change(seq, 'POST', `/mail/conversations/${id}/snooze`, {until});
const unsnooze = (seq: number, id: number) => change(seq, 'POST', `/mail/conversations/${id}/unsnooze`);
const complete = (seq: number, id: number, doneTask: boolean, occurrence: string | null = null) => change(seq, 'POST', `/items/${id}/complete`, {done: doneTask, occurrence_date: occurrence});

describe('how a change folds into the queue', () => {
  test.each<[string, QueuedChange[], QueuedChange, number[]]>([
    ['the first change waits', [], done(1, 12), [1]],
    ['changes to different things keep their order', [done(1, 12), complete(2, 40, true)], read(3, 13, true), [1, 2, 3]],
    // The last of two to the same thing stands.
    ['read then unread is unread', [open(1, 12)], read(2, 12, true), [2]],
    ['unread then read is read', [read(1, 12, true)], read(2, 12, false), [2]],
    ['a snooze moved is the later time', [snooze(1, 12, '2026-12-01T17:00:00.000Z')], snooze(2, 12, '2026-12-02T17:00:00.000Z'), [2]],
    ['the same change twice is one', [pin(1, 12, true)], pin(2, 12, true), [2]],
    // A pair that cancels out goes, both of it.
    ['pin then unpin cancels', [pin(1, 12, true)], pin(2, 12, false), []],
    ['unpin then pin cancels', [pin(1, 12, false)], pin(2, 12, true), []],
    ['complete then uncomplete cancels', [complete(1, 40, true, '2026-11-29')], complete(2, 40, false), []],
    ['a cancelling pair leaves the others as they were', [done(1, 12), pin(2, 13, true), complete(3, 40, true)], pin(4, 13, false), [1, 3]],
    // The later change goes at the end, so the queue stays in the order they were last asked.
    ['the last to the same thing moves to the end', [read(1, 12, true), done(2, 13)], read(3, 12, false), [2, 3]],
  ])('%s', (_name, queue, next, expected) => {
    expect(foldChange(queue, next).map(one => one.seq)).toEqual(expected);
  });
});

describe('what an answer does to a change being sent', () => {
  test.each<[string, number, string, Outcome]>([
    ['taken: it goes, and the next is sent', 200, 'ok', {change: 'sent', then: 'next'}],
    ['no content: taken', 204, 'ok', {change: 'sent', then: 'next'}],
    // The session expired: the whole queue waits for the sign-in.
    ['401: kept, nothing more is sent', 401, 'unauthorized', {change: 'kept', then: 'stop'}],
    // Its last change still waits for the provider (read, then Done at once): it's asked again.
    ['409 command_pending: asked again', 409, 'command_pending', {change: 'kept', then: 'again'}],
    // The server has it already (a change sent before, its answer lost): as good as taken.
    ['409 unchanged: taken', 409, 'unchanged', {change: 'sent', then: 'next'}],
    // The thing has gone, or changed elsewhere: dropped, and the screen shows the server's.
    ['404: dropped', 404, 'not_found', {change: 'dropped', then: 'next'}],
    ['409: dropped', 409, 'conflict', {change: 'dropped', then: 'next'}],
    ['422: dropped', 422, 'invalid', {change: 'dropped', then: 'next'}],
    // Setpoint isn't answering: kept for the next time, in order.
    ['500: kept', 500, 'internal', {change: 'kept', then: 'stop'}],
    ['503: kept', 503, 'http_error', {change: 'kept', then: 'stop'}],
    ['no connection: kept', 0, 'unreachable', {change: 'kept', then: 'stop'}],
  ])('%s', (_name, status, code, expected) => {
    expect(answerOutcome(status, code)).toEqual(expected);
  });

  test.each<[{email: number; task: number}, string]>([
    [{email: 1, task: 0}, '1 change couldn’t sync, the email changed elsewhere'],
    [{email: 0, task: 1}, '1 change couldn’t sync, the task changed elsewhere'],
    [{email: 3, task: 0}, '3 changes couldn’t sync, the emails changed elsewhere'],
    [{email: 0, task: 2}, '2 changes couldn’t sync, the tasks changed elsewhere'],
    [{email: 1, task: 1}, '2 changes couldn’t sync, they changed elsewhere'],
  ])('the toast for %j dropped', (dropped, line) => {
    expect(syncFailureLine(dropped)).toBe(line);
  });
});

describe('where a task\'s Undo goes once its check was sent', () => {
  // A repeating task's completion is answered with the done occurrence it made, an item of its own,
  // and that occurrence's reopen with the task, the occurrence gone.
  test.each<[string, QueuedChange, unknown, HandOver | null]>([
    ['a repeating task\'s completion: its done occurrence', complete(1, 40, true, '2026-11-29'), {target: 'item', target_id: 77}, {id: 77, done: true}],
    ['a done occurrence\'s reopen: the task', complete(1, 77, false), {target: 'item', target_id: 40}, {id: 40, done: false}],
    ['a task that doesn\'t repeat: the task itself, nothing to note', complete(1, 40, true), {target: 'item', target_id: 40}, null],
    ['an email\'s change: nothing to note', done(1, 12), {commands: [], undo: {emails: [], read: [], trashed: []}}, null],
    ['no answer: nothing to note', complete(1, 40, true), undefined, null],
  ])('%s', (_name, sent, answer, expected) => {
    expect(handedOver(sent, answer)).toEqual(expected);
  });

  // The Undo of a check kept offline was made with the item's own id, before the server's item was
  // known: it goes to that item.
  const handed = new Map<number, HandOver>([[40, {id: 77, done: true}], [78, {id: 41, done: false}]]);
  test.each<[string, number, boolean, string]>([
    ['the Undo of a sent repeating completion reopens its done occurrence', 40, false, '/items/77/complete'],
    ['completing it again goes to the task', 40, true, '/items/40/complete'],
    ['the Undo of a sent occurrence\'s reopen completes the task', 78, true, '/items/41/complete'],
    ['reopening it again goes to the occurrence', 78, false, '/items/78/complete'],
    ['another task\'s reopen goes to that task', 42, false, '/items/42/complete'],
  ])('%s', (_name, id, doneTask, expected) => {
    expect(completePath(id, doneTask, handed)).toBe(expected);
  });
});

const row = (id: number, over: Partial<MessageRowOut> = {}) => ({id, thread: null, unread: false, done: false, pinned: false, account_id: 1, lane: 'attention', ...over}) as unknown as MessageRowOut;
const counts = {attention: 2, unread: 1, unread_fyi: 0, accounts: [{account_id: 1, unread: 1}]};
const inbox = (): InboxOut => ({
  account_id: null,
  groups: [{group: 'attention', count: 2, unread: 1, rows: [row(12, {unread: true}), row(13)]}],
  counts,
  next_change_at: null,
});

describe('how the queue shows on an answer that doesn\'t have it yet', () => {
  test('Done takes the row out of the Inbox', () => {
    const view = queuedView('/mail/inbox', inbox(), [done(1, 13)]) as InboxOut;
    expect(view.groups[0]!.rows.map(one => one.id)).toEqual([12]);
    expect(view.counts.attention).toBe(1);
  });

  test('read and unread change the dot and the counts', () => {
    const readView = queuedView('/mail/inbox', inbox(), [open(1, 12)]) as InboxOut;
    expect(readView.groups[0]!.rows[0]!.unread).toBe(false);
    expect(readView.counts.unread).toBe(0);
    const unreadView = queuedView('/mail/inbox?account_id=1', inbox(), [read(1, 13, true)]) as InboxOut;
    expect(unreadView.groups[0]!.rows[1]!.unread).toBe(true);
  });

  test('pin puts it on the shelf, snooze takes it out', () => {
    expect((queuedView('/mail/inbox', inbox(), [pin(1, 13, true)]) as InboxOut).groups.map(group => group.group)).toEqual(['pinned', 'attention']);
    expect((queuedView('/mail/inbox', inbox(), [snooze(1, 13, '2026-12-01T17:00:00.000Z')]) as InboxOut).groups[0]!.rows.map(one => one.id)).toEqual([12]);
  });

  test('unsnooze puts the row it kept back in its group by its time, its counts with it', () => {
    const back = {...unsnooze(1, 30), row: row(30, {unread: true, snoozed_until: '2026-12-01T17:00:00.000Z', received_at: '2026-11-29T10:00:00.000Z'})};
    const answer = inbox();
    answer.groups[0]!.rows = [row(12, {unread: true, received_at: '2026-11-29T12:00:00.000Z'}), row(13, {received_at: '2026-11-29T08:00:00.000Z'})];
    const view = queuedView('/mail/inbox', answer, [back]) as InboxOut;
    expect(view.groups[0]!.rows.map(one => [one.id, one.snoozed_until])).toEqual([[12, undefined], [30, undefined], [13, undefined]]);
    expect([view.groups[0]!.count, view.counts.attention, view.counts.unread]).toEqual([3, 3, 2]);
    // Without a row it kept, the Inbox is as answered until the server's has it.
    expect(queuedView('/mail/inbox', answer, [unsnooze(1, 30)])).toEqual(answer);
  });

  test('Snoozed loses an unsnoozed row, and a snooze puts its row in at its time, soonest first', () => {
    const snoozed: SnoozedOut = {rows: [row(12, {snoozed_until: '2026-12-01T09:00:00.000Z'}), row(13, {snoozed_until: '2026-12-02T09:00:00.000Z'})]};
    expect((queuedView('/mail/snoozed', snoozed, [unsnooze(1, 12)]) as SnoozedOut).rows.map(one => one.id)).toEqual([13]);
    const kept = {...snooze(1, 30, '2026-12-01T17:00:00.000Z'), row: row(30, {returned_at: '2026-11-28T09:00:00.000Z'})};
    const view = queuedView('/mail/snoozed', snoozed, [kept, snooze(2, 13, '2026-11-30T09:00:00.000Z')]) as SnoozedOut;
    expect(view.rows.map(one => [one.id, one.snoozed_until, one.returned_at])).toEqual([
      [13, '2026-11-30T09:00:00.000Z', undefined], [12, '2026-12-01T09:00:00.000Z', undefined], [30, '2026-12-01T17:00:00.000Z', undefined],
    ]);
  });

  test('a snooze and then an unsnooze of one email fold to the unsnooze', () => {
    expect(foldChange([snooze(1, 12, '2026-12-01T17:00:00.000Z')], unsnooze(2, 12)).map(one => [one.seq, one.value])).toEqual([[2, false]]);
  });

  test('a pin of an email only All has lands on the shelf, from the row it kept', () => {
    const pinned = {...pin(1, 30, true), row: row(30)};
    expect((queuedView('/mail/inbox', inbox(), [pinned]) as InboxOut).groups[0]!.rows.map(one => [one.id, one.pinned])).toEqual([[30, true]]);
  });

  test('shown again on an answer that has it already, nothing changes twice', () => {
    const once = queuedView('/mail/inbox', inbox(), [open(1, 12), done(2, 13)]);
    expect(queuedView('/mail/inbox', once, [open(1, 12), done(2, 13)])).toEqual(once);
  });

  test('All\'s rows and the conversation take the change', () => {
    const all: AllOut = {days: [{day: '2026-11-29', rows: [row(12), {...row(20), thread: {ids: [20, 21]}} as unknown as MessageRowOut]}] as unknown as AllOut['days'], next_before: null};
    const view = queuedView('/mail/all?limit=100', all, [done(1, 21), pin(2, 12, true)]) as AllOut;
    expect(view.days[0]!.rows.map(one => [one.id, one.done, one.pinned])).toEqual([[12, false, true], [20, true, false]]);
    const conversation = {row: row(20), emails: [{id: 20, unread: true}, {id: 21, unread: true}]} as unknown as MailConversationOut;
    const shown = queuedView('/mail/conversations/21', conversation, [open(1, 21)]) as MailConversationOut;
    expect([shown.row.unread, ...shown.emails.map(email => email.unread)]).toEqual([false, false, false]);
  });

  test('a task and a subtask show done', () => {
    const items = {from: '2026-11-29', to: '2026-11-30', items: [
      {id: 40, kind: 'task', done: false, subtasks: []},
      {id: 41, kind: 'task', done: false, subtasks: [{id: 42, done: false}]},
    ]} as unknown as ItemsOut;
    const view = queuedView('/items?from=2026-11-29&to=2026-11-30', items, [complete(1, 40, true), complete(2, 42, true)]) as ItemsOut;
    expect(view.items.map(item => [item.id, item.done, item.subtasks.map(one => one.done)])).toEqual([[40, true, []], [41, false, [true]]]);
  });

  test('a path the queue doesn\'t touch, or no queue, is as answered', () => {
    const settings = {theme: 'night'};
    expect(queuedView('/settings', settings, [done(1, 12)])).toBe(settings);
    const answer = inbox();
    expect(queuedView('/mail/inbox', answer, [])).toBe(answer);
  });
});
