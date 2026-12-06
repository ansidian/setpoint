// Alfred changing a mail conversation (mark_conversation): Done or back to the Inbox, read or unread,
// pinned or unpinned, snoozed or trashed, as Settings › Alfred's five Mail rows say, over the seed with the model faked
// at the HTTP boundary and the clock held. Deny (the default) proposes a chip; Ask pauses with the
// chip's words and a denial falls back to it; Always allow does it after the intent check, which sees
// the row's kind and never the conversation's subject or sender. Done, it changes the conversation as
// the Inbox does, shows as his line with Undo, which puts back only what he changed while it's as he
// left it. An email this chat hasn't seen, or a conversation with nothing to change, is refused.
import type {AnswerMailActionOut, AnswerOut, AskPauseOut, MailAction} from '@setpoint/shared';
import {DEFAULT_SETTINGS} from '@setpoint/shared';
import {eq} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {MAX_ACTIONS} from '../src/alfred/acting.ts';
import {askAlfred} from '../src/alfred/ask.ts';
import {intentInput, INTENT_KINDS} from '../src/alfred/intent.ts';
import {mailTool, permitsOf} from '../src/alfred/permissions.ts';
import {alfredSystem, alfredTools} from '../src/alfred/prompt.ts';
import {confirmCommand, failCommand} from '../src/commands/index.ts';
import * as t from '../src/db/schema.ts';
import {updateSettings} from '../src/settings.ts';
import type {FakeAnswer, FakeRequest} from './fakeModels.ts';
import {answer, idOf, pageWorld} from './alfredWorld.ts';

type PageWorld = Awaited<ReturnType<typeof pageWorld>>;
type Row = typeof t.messages.$inferSelect;
type Rows = Record<string, 'allow' | 'ask' | 'deny'>;
let asks = 0;

type Block = {type: string; content?: string};
/** The tool results this request's last message carries, parsed. */
const results = (request: FakeRequest) => {
  const content = (request.body.messages as {content: string | Block[]}[]).at(-1)!.content;
  return (typeof content === 'string' ? [] : content).filter(block => block.type === 'tool_result')
    .map(block => JSON.parse(String(block.content)) as Record<string, unknown>).filter(result => !('shown' in result));
};

/** Alfred: he makes the calls given, then answers. */
const calling = (...calls: {name: string; input: unknown}[]) => (request: FakeRequest): FakeAnswer => (results(request).length ? answer({text: 'Done.', name: 'Lease'}) : {calls});
const mark = (messageId: number, action: MailAction) => ({name: 'mark_conversation', input: {message_id: messageId, action}});

/** Parkside's renewal, the conversation every check changes, set to a known state first. */
function lease(world: PageWorld, fields: Partial<Row> = {}): number {
  const id = idOf(world.w, 'Lease renewal terms');
  world.w.store.db.update(t.messages).set({lane: 'attention', doneAt: null, openedBeforeDone: null, unread: false, pinnedAt: null, snoozedUntil: null, trashDueAt: null, ...fields}).where(eq(t.messages.id, id)).run();
  return id;
}
const email = (world: PageWorld, id: number) => world.w.store.db.select().from(t.messages).where(eq(t.messages.id, id)).get()!;
const actionRows = (world: PageWorld) => world.w.store.db.select().from(t.alfredActions).all();

/** The rows given, set; a question about the lease email (so the chat has seen it), its pauses heard. */
function asking(world: PageWorld, rows: Rows, model: (request: FakeRequest) => FakeAnswer, input: {question?: string; message_id?: number | null} = {}) {
  updateSettings(world.w.store, {alfred: {permissions: rows}});
  world.fake.answer(model);
  asks += 1;
  const askId = `ask-mail-${String(asks).padStart(4, '0')}`;
  const pauses: AskPauseOut[] = [];
  const waiters: ((pause: AskPauseOut) => void)[] = [];
  const about = input.message_id === null ? {} : {message_id: input.message_id ?? idOf(world.w, 'Lease renewal terms')};
  const answered: Promise<AnswerOut> = askAlfred(world.w.store, {question: input.question ?? 'mark this done', ...about, ask_id: askId}, {endpoints: world.fake.endpoints, timeoutMs: 2000}, {
    paused: pause => {
      pauses.push(pause);
      waiters.shift()?.(pause);
    },
  });
  let answeredPauses = 0;
  const paused = () => (pauses.length > answeredPauses ? Promise.resolve(pauses[answeredPauses]!) : new Promise<AskPauseOut>(resolve => waiters.push(resolve)));
  const reply = async (allow: boolean) => {
    const pause = await paused();
    answeredPauses += 1;
    return world.c.send('POST', `/api/alfred/asks/${askId}/pause`, {body: {pause_id: pause.pause_id, allow}});
  };
  return {answered, paused, reply};
}

// Each action: the row it's under, the state it starts from, what it leaves, and its lines.
const ACTIONS: [MailAction, string, Partial<Row>, (row: Row) => boolean, string, string][] = [
  ['done', 'mark_done', {}, row => row.doneAt !== null, 'Mark ‘Lease renewal terms’ from Parkside Apartments done', 'Marked ‘Lease renewal terms’ from Parkside Apartments done'],
  ['inbox', 'mark_done', {doneAt: '2026-10-01T10:00:00.000Z', openedBeforeDone: true}, row => row.doneAt === null, 'Move ‘Lease renewal terms’ from Parkside Apartments back to the Inbox', 'Moved ‘Lease renewal terms’ from Parkside Apartments back to the Inbox'],
  ['read', 'mark_read', {unread: true}, row => !row.unread, 'Mark ‘Lease renewal terms’ from Parkside Apartments read', 'Marked ‘Lease renewal terms’ from Parkside Apartments read'],
  ['unread', 'mark_read', {}, row => row.unread, 'Mark ‘Lease renewal terms’ from Parkside Apartments unread', 'Marked ‘Lease renewal terms’ from Parkside Apartments unread'],
  ['pin', 'pin', {}, row => row.pinnedAt !== null, 'Pin ‘Lease renewal terms’ from Parkside Apartments', 'Pinned ‘Lease renewal terms’ from Parkside Apartments'],
  ['unpin', 'pin', {pinnedAt: '2026-09-30T18:02:00.000Z'}, row => row.pinnedAt === null, 'Unpin ‘Lease renewal terms’ from Parkside Apartments', 'Unpinned ‘Lease renewal terms’ from Parkside Apartments'],
];

describe('the rows', () => {
  test('Mark done, Mark read or unread and Pin join Mail, Deny at first, with all three states; each pair goes by its row', async () => {
    const {c} = await pageWorld();
    const out = (await c.send('GET', '/api/alfred/permissions')).body;
    expect(out.sections[0].rows.slice(2).map((row: {id: string; name: string; default: string; states: string[]}) => [row.id, row.name, row.default, row.states])).toEqual([
      ['mark_done', 'Mark done', 'deny', ['allow', 'ask', 'deny']], ['mark_read', 'Mark read or unread', 'deny', ['allow', 'ask', 'deny']], ['pin', 'Pin', 'deny', ['allow', 'ask', 'deny']],
      ['snooze', 'Snooze', 'deny', ['allow', 'ask', 'deny']], ['trash', 'Trash', 'deny', ['allow', 'ask', 'deny']],
    ]);
    const permits = permitsOf({...DEFAULT_SETTINGS, alfred: {...DEFAULT_SETTINGS.alfred, permissions: {mark_done: 'allow', mark_read: 'ask'}}});
    expect(['done', 'inbox', 'read', 'unread', 'pin', 'unpin'].map(action => permits.acting.get(mailTool(action as MailAction))?.mode)).toEqual(['act', 'act', 'ask', 'ask', 'propose', 'propose']);
  });

  test('the prompt says a call may be done only while a row lets him; a check-in\'s run has no such tool', () => {
    const rows = (permissions: Rows) => permitsOf({...DEFAULT_SETTINGS, alfred: {...DEFAULT_SETTINGS.alfred, permissions}});
    expect(alfredSystem('2026-10-07', 'America/Los_Angeles', [], [], null, rows({}))).toContain('It only proposes it, for the user to press Apply');
    expect(alfredSystem('2026-10-07', 'America/Los_Angeles', [], [], null, rows({pin: 'ask'}))).toContain('Say it was done only when the result says done');
    expect(alfredSystem('2026-10-07', 'America/Los_Angeles', [], [], 'Run guide.', rows({pin: 'allow'}))).not.toContain('mark_conversation');
    expect(alfredTools([], true, rows({pin: 'allow'})).map(tool => tool.name)).not.toContain('mark_conversation');
  });

  test('the intent check\'s kinds are fixed words, one per row, naming no conversation', () => {
    for (const tool of ['mark_conversation.done', 'mark_conversation.read', 'mark_conversation.pin']) expect(INTENT_KINDS[tool]).toMatch(/^conversations in the user's mail/);
    expect(intentInput(['mark it done'], INTENT_KINDS['mark_conversation.done']!, 1)).toBe([
      'The user\'s latest messages in this chat, oldest first:', '<user_message>\nmark it done\n</user_message>',
      'What the assistant wants to make: conversations in the user\'s mail marked done (out of their Inbox), or moved back to their Inbox. How many: 1.',
    ].join('\n\n'));
  });
});

describe.each(ACTIONS)('%s', (action, rowId, from, left, asked, done) => {
  test('Deny (the default): a chip with his line, and nothing changes or is recorded', async () => {
    const world = await pageWorld();
    const id = lease(world, from);
    const before = email(world, id);
    const out = await asking(world, {}, calling(mark(id, action))).answered;
    expect(out.mail).toEqual([{action, message_id: id, subject: 'Lease renewal terms', from: 'Parkside Apartments', line: asked}]);
    expect(out.actions).toEqual([]);
    expect(out.trail).toEqual([{tool: 'mark_conversation', action}]);
    expect(results(world.fake.requests[1]!)).toEqual([{ready: true, proposed: asked}]);
    expect(email(world, id)).toEqual(before);
    expect(actionRows(world)).toEqual([]);
    expect(world.fake.intents).toEqual([]);
  });

  test('Always allow: the intent check first, with the row\'s kind and no subject or sender; asked, done as the Inbox does, with his line and Undo, which puts it back', async () => {
    const world = await pageWorld();
    const id = lease(world, from);
    const before = email(world, id);
    const out = await asking(world, {[rowId]: 'allow'}, calling(mark(id, action))).answered;
    expect(world.fake.intents).toHaveLength(1);
    const checked = JSON.stringify(world.fake.intents[0]!.body.messages);
    expect(checked).toContain(INTENT_KINDS[mailTool(action)]!);
    expect(checked).not.toContain('Lease renewal');
    expect(checked).not.toContain('Parkside');
    expect(left(email(world, id))).toBe(true);
    expect(out.mail).toEqual([]);
    const line = out.actions![0] as AnswerMailActionOut;
    // A read or unread waits for its provider before Undo shows.
    const reading = action === 'read' || action === 'unread';
    expect(line).toEqual({action_id: expect.any(Number), kind: 'mail', action, message_id: id, line: done, undo: reading ? 'waiting' : 'ready', commands: []});
    expect(out.trail).toEqual([{tool: 'acted', kind: 'mail', action, line: done}]);
    expect(results(world.fake.requests[1]!)).toEqual([{done: true, did: done, note: expect.stringContaining('It\'s done')}]);
    if (reading) {
      for (const command of world.w.store.db.select().from(t.commands).all()) confirmCommand(world.w.store, command.id);
      expect((await world.c.send('GET', `/api/alfred/actions/${line.action_id}`)).body.undo).toBe('ready');
    }
    const undone = await world.c.send('POST', `/api/alfred/actions/${line.action_id}/undo`);
    expect(undone.status).toBe(200);
    expect(undone.body.undo).toBe('undone');
    const after = email(world, id);
    expect({done: after.doneAt, unread: after.unread, pinned: after.pinnedAt}).toEqual({done: before.doneAt, unread: before.unread, pinned: before.pinnedAt});
    expect((await world.c.send('POST', `/api/alfred/actions/${line.action_id}/undo`)).status).toBe(409);
  });

  test('Ask: he pauses with the chip\'s words; Allow does it, Deny falls back to the chip', async () => {
    const world = await pageWorld();
    const id = lease(world, from);
    const allowing = asking(world, {[rowId]: 'ask'}, calling(mark(id, action)));
    expect((await allowing.paused()).line).toBe(asked);
    expect(left(email(world, id))).toBe(false);
    await allowing.reply(true);
    const allowed = await allowing.answered;
    expect(left(email(world, id))).toBe(true);
    expect(allowed.actions).toMatchObject([{kind: 'mail', action, line: done}]);
    expect(world.fake.intents).toEqual([]);

    const other = await pageWorld();
    const again = lease(other, from);
    const denying = asking(other, {[rowId]: 'ask'}, calling(mark(again, action)));
    await denying.reply(false);
    const denied = await denying.answered;
    expect(left(email(other, again))).toBe(false);
    expect(denied.actions).toEqual([]);
    expect(denied.mail).toMatchObject([{action, line: asked}]);
    expect(results(other.fake.requests[1]!)).toEqual([{ready: true, proposed: asked, note: expect.stringContaining('The user denied doing it directly')}]);
  });
});

test('Always allow, but the intent check can\'t confirm the user asked: it drops to Ask, its pause in the chip\'s words', async () => {
  const world = await pageWorld();
  const id = lease(world);
  world.fake.intent(() => ({tool: {verdict: 'not_asked'}}));
  const asked = asking(world, {pin: 'allow'}, calling(mark(id, 'pin')), {question: 'what does this say?'});
  expect((await asked.paused()).line).toBe('Pin ‘Lease renewal terms’ from Parkside Apartments');
  expect(email(world, id).pinnedAt).toBeNull();
  await asked.reply(false);
  expect((await asked.answered).mail).toMatchObject([{action: 'pin'}]);
  expect(email(world, id).pinnedAt).toBeNull();
});

describe('refused, under any row', () => {
  test('an email this chat hasn\'t seen: nothing changes', async () => {
    const world = await pageWorld();
    const id = lease(world);
    const out = await asking(world, {mark_done: 'allow'}, calling(mark(id, 'done')), {message_id: null, question: 'mark the lease email done'}).answered;
    expect(results(world.fake.requests[1]!)).toEqual([{error: expect.stringContaining('find the email first')}]);
    expect(email(world, id).doneAt).toBeNull();
    expect(out.actions).toEqual([]);
    expect(out.mail).toEqual([]);
  });

  test.each<[MailAction, Partial<Row>, string]>([
    ['done', {doneAt: '2026-10-01T10:00:00.000Z', openedBeforeDone: true}, 'already done'],
    ['done', {lane: 'fyi'}, 'Only a conversation in the Inbox\'s Attention'],
    ['inbox', {}, 'isn\'t done'],
    ['read', {}, 'already read'],
    ['unread', {unread: true}, 'already unread'],
    ['pin', {pinnedAt: '2026-09-30T18:02:00.000Z'}, 'already pinned'],
    ['pin', {snoozedUntil: '2026-10-20T16:00:00.000Z'}, 'snoozed'],
    ['unpin', {}, 'isn\'t pinned'],
  ])('%s from %o: nothing to change, so it isn\'t proposed or done', async (action, from, why) => {
    const world = await pageWorld();
    const id = lease(world, from);
    const out = await asking(world, {}, calling(mark(id, action))).answered;
    expect(results(world.fake.requests[1]!)).toEqual([{error: expect.stringContaining(why)}]);
    expect(out.mail).toEqual([]);
  });
});

describe('Undo', () => {
  test('puts back only what he changed: a pin made since stays when his Done is undone', async () => {
    const world = await pageWorld();
    const id = lease(world);
    const out = await asking(world, {mark_done: 'allow'}, calling(mark(id, 'done'))).answered;
    world.w.store.db.update(t.messages).set({pinnedAt: '2026-10-07T18:00:00.000Z'}).where(eq(t.messages.id, id)).run();
    expect((await world.c.send('POST', `/api/alfred/actions/${out.actions![0]!.action_id}/undo`)).status).toBe(200);
    expect(email(world, id)).toMatchObject({doneAt: null, pinnedAt: '2026-10-07T18:00:00.000Z'});
  });

  test('can no longer work once the conversation changed what he set: the line says so and Undo is refused', async () => {
    const world = await pageWorld();
    const id = lease(world);
    const out = await asking(world, {pin: 'allow'}, calling(mark(id, 'pin'))).answered;
    await world.c.send('POST', `/api/mail/conversations/${id}/pin`, {body: {pinned: false}});
    const actionId = out.actions![0]!.action_id;
    expect((await world.c.send('GET', `/api/alfred/actions/${actionId}`)).body.undo).toBe('changed');
    expect((await world.c.send('POST', `/api/alfred/actions/${actionId}/undo`)).status).toBe(409);
  });

  test('the next question tells him what the user undid, once', async () => {
    const world = await pageWorld();
    const id = lease(world);
    const first = await asking(world, {mark_done: 'allow'}, calling(mark(id, 'done'))).answered;
    await world.c.send('POST', `/api/alfred/actions/${first.actions![0]!.action_id}/undo`);
    world.fake.answer(() => answer({text: 'Noted.'}));
    await askAlfred(world.w.store, {question: 'thanks', conversation_id: first.conversation_id}, {endpoints: world.fake.endpoints, timeoutMs: 2000});
    expect(JSON.stringify(world.fake.requests.at(-1)!.body.messages)).toContain('The user pressed Undo on what you did: marked ‘Lease renewal terms’ from Parkside Apartments done.');
  });
});

describe('a chip applied', () => {
  test('POST /api/alfred/acted with mail: the next question says it was applied, and undone, that it was undone', async () => {
    const world = await pageWorld();
    const id = lease(world);
    const first = await asking(world, {}, calling(mark(id, 'pin'))).answered;
    expect((await world.c.send('POST', '/api/alfred/acted', {body: {turn_id: first.turn_id, index: 0, mail: true}})).status).toBe(204);
    world.fake.answer(() => answer({text: 'Noted.'}));
    const second = await askAlfred(world.w.store, {question: 'thanks', conversation_id: first.conversation_id}, {endpoints: world.fake.endpoints, timeoutMs: 2000});
    expect(second.turn_id).toBeGreaterThan(first.turn_id);
    expect(JSON.stringify(world.fake.requests.at(-1)!.body.messages)).toContain('The user applied your proposal: Pinned ‘Lease renewal terms’ from Parkside Apartments.');
    await world.c.send('POST', '/api/alfred/acted', {body: {turn_id: first.turn_id, index: 0, mail: true, acted: false}});
    await askAlfred(world.w.store, {question: 'and now?', conversation_id: first.conversation_id}, {endpoints: world.fake.endpoints, timeoutMs: 2000});
    expect(JSON.stringify(world.fake.requests.at(-1)!.body.messages)).toContain('The user undid it after applying your proposal');
  });
});

test(`mail proposals count in the ${MAX_ACTIONS} a question: past them a call is refused`, async () => {
  const world = await pageWorld();
  const id = lease(world);
  const calls = Array.from({length: MAX_ACTIONS + 1}, () => mark(id, 'pin'));
  const out = await asking(world, {}, calling(...calls)).answered;
  expect(out.mail).toHaveLength(MAX_ACTIONS);
  expect(results(world.fake.requests[1]!).at(-1)).toEqual({error: expect.stringContaining(`That's ${MAX_ACTIONS} for this question`)});
});

// Snooze and Trash, a row each. The seed's clock is Wed Oct 7 2026, 9:12 AM in Los Angeles, and its
// task time 9:00 AM, which a snooze with no time named takes.
const snoozing = (messageId: number, date: string, time?: string) => ({name: 'mark_conversation', input: {message_id: messageId, action: 'snooze', date, ...(time ? {time} : {})}});
const MONDAY = '2026-10-12T16:00:00.000Z';
const SNOOZE = 'Snooze ‘Lease renewal terms’ from Parkside Apartments until Mon at 9:00 AM';
const SNOOZED = 'Snoozed ‘Lease renewal terms’ from Parkside Apartments until Mon at 9:00 AM';
const TRASH = 'Move ‘Lease renewal terms’ from Parkside Apartments to Trash';
const TRASHED = 'Moved ‘Lease renewal terms’ from Parkside Apartments to Trash';
/** Every email of the lease's conversation, the user's own included. */
const thread = (world: PageWorld, id: number) => {
  const row = email(world, id);
  return world.w.store.db.select().from(t.messages).where(eq(t.messages.threadId, row.threadId)).all().filter(one => one.accountId === row.accountId);
};
const commandsOf = (world: PageWorld) => world.w.store.db.select().from(t.commands).all();

describe('snooze', () => {
  test('Deny: a chip saying until when, at the task time when no time is named; nothing changes', async () => {
    const world = await pageWorld();
    const id = lease(world);
    const out = await asking(world, {}, calling(snoozing(id, '2026-10-12')), {question: 'snooze this till monday'}).answered;
    expect(out.mail).toEqual([{action: 'snooze', message_id: id, subject: 'Lease renewal terms', from: 'Parkside Apartments', until: MONDAY, line: SNOOZE}]);
    expect(email(world, id).snoozedUntil).toBeNull();
    expect(actionRows(world)).toEqual([]);
  });

  test('a time named is kept, and the line says it', async () => {
    const world = await pageWorld();
    const id = lease(world);
    const out = await asking(world, {}, calling(snoozing(id, '2026-10-08', '18:00'))).answered;
    expect(out.mail).toMatchObject([{until: '2026-10-09T01:00:00.000Z', line: 'Snooze ‘Lease renewal terms’ from Parkside Apartments until Thu at 6:00 PM'}]);
  });

  test('Always allow: the intent check with the row\'s kind alone (no time, subject or sender), then snoozed as the Inbox does, with Undo that ends it', async () => {
    const world = await pageWorld();
    const id = lease(world);
    const out = await asking(world, {snooze: 'allow'}, calling(snoozing(id, '2026-10-12'))).answered;
    const checked = JSON.stringify(world.fake.intents[0]!.body.messages);
    expect(checked).toContain(INTENT_KINDS['mark_conversation.snooze']!);
    for (const word of ['Lease renewal', 'Parkside', 'Mon', '2026-10-12']) expect(checked).not.toContain(word);
    expect(email(world, id).snoozedUntil).toBe(MONDAY);
    expect(out.actions).toEqual([{action_id: expect.any(Number), kind: 'mail', action: 'snooze', message_id: id, line: SNOOZED, undo: 'ready', commands: []}]);
    expect(out.trail).toEqual([{tool: 'acted', kind: 'mail', action: 'snooze', line: SNOOZED}]);
    const undone = await world.c.send('POST', `/api/alfred/actions/${out.actions![0]!.action_id}/undo`);
    expect(undone.body.undo).toBe('undone');
    expect(email(world, id).snoozedUntil).toBeNull();
  });

  test('Ask: he pauses with the chip\'s words; Allow snoozes it, Deny falls back to the chip', async () => {
    const world = await pageWorld();
    const id = lease(world);
    const allowing = asking(world, {snooze: 'ask'}, calling(snoozing(id, '2026-10-12')));
    expect((await allowing.paused()).line).toBe(SNOOZE);
    await allowing.reply(true);
    expect((await allowing.answered).actions).toMatchObject([{action: 'snooze', line: SNOOZED}]);
    expect(email(world, id).snoozedUntil).toBe(MONDAY);

    const other = await pageWorld();
    const again = lease(other);
    const denying = asking(other, {snooze: 'ask'}, calling(snoozing(again, '2026-10-12')));
    await denying.reply(false);
    expect((await denying.answered).mail).toMatchObject([{action: 'snooze', until: MONDAY, line: SNOOZE}]);
    expect(email(other, again).snoozedUntil).toBeNull();
  });

  test('a time already past is refused, proposed or done', async () => {
    const world = await pageWorld();
    const id = lease(world);
    const out = await asking(world, {snooze: 'allow'}, calling(snoozing(id, '2026-10-07', '08:00'))).answered;
    expect(results(world.fake.requests[1]!)).toEqual([{error: expect.stringContaining('has already passed')}]);
    expect(out.mail).toEqual([]);
    expect(out.actions).toEqual([]);
    expect(email(world, id).snoozedUntil).toBeNull();
  });

  test('a pause that outlasts the time: allowed after it, it isn\'t done', async () => {
    const world = await pageWorld();
    const id = lease(world);
    // Asked at 9:12 AM to snooze until 9:14 AM; allowed at 9:15, inside the pause's wait.
    const allowing = asking(world, {snooze: 'ask'}, calling(snoozing(id, '2026-10-07', '09:14')));
    await allowing.paused();
    world.w.at('2026-10-07T16:15:00.000Z');
    await allowing.reply(true);
    const out = await allowing.answered;
    expect(results(world.fake.requests[1]!)).toEqual([{error: expect.stringContaining('That time has passed')}]);
    expect(out.actions).toEqual([]);
    expect(email(world, id).snoozedUntil).toBeNull();
  });

  test('already snoozed until then: nothing to change. Snoozed until another time, it moves', async () => {
    const world = await pageWorld();
    const id = lease(world, {snoozedUntil: MONDAY});
    await asking(world, {}, calling(snoozing(id, '2026-10-12'))).answered;
    expect(results(world.fake.requests[1]!)).toEqual([{error: expect.stringContaining('already snoozed until then')}]);
    const out = await asking(world, {}, calling(snoozing(id, '2026-10-13'))).answered;
    expect(out.mail).toMatchObject([{until: '2026-10-13T16:00:00.000Z'}]);
  });

  test('Undo puts back a snooze it moved, and can no longer once it came back', async () => {
    const world = await pageWorld();
    const id = lease(world, {snoozedUntil: MONDAY});
    const out = await asking(world, {snooze: 'allow'}, calling(snoozing(id, '2026-10-09'))).answered;
    const actionId = out.actions![0]!.action_id;
    expect((await world.c.send('POST', `/api/alfred/actions/${actionId}/undo`)).status).toBe(200);
    expect(email(world, id).snoozedUntil).toBe(MONDAY);

    const second = await asking(world, {snooze: 'allow'}, calling(snoozing(id, '2026-10-09'))).answered;
    await world.c.send('POST', `/api/mail/conversations/${id}/unsnooze`);
    const later = second.actions![0]!.action_id;
    expect((await world.c.send('GET', `/api/alfred/actions/${later}`)).body.undo).toBe('changed');
    expect((await world.c.send('POST', `/api/alfred/actions/${later}/undo`)).status).toBe(409);
  });
});

describe('trash', () => {
  test('Deny: a chip, and nothing is trashed', async () => {
    const world = await pageWorld();
    const id = lease(world);
    const out = await asking(world, {}, calling(mark(id, 'trash')), {question: 'trash this'}).answered;
    expect(out.mail).toEqual([{action: 'trash', message_id: id, subject: 'Lease renewal terms', from: 'Parkside Apartments', line: TRASH}]);
    expect(thread(world, id).every(one => one.trashedAt === null)).toBe(true);
    expect(commandsOf(world)).toEqual([]);
  });

  test('Always allow: the intent check, then every email of the conversation to Trash at its provider; the line shows the commands pending, then Undo once confirmed, which brings them back', async () => {
    const world = await pageWorld();
    const id = lease(world);
    const emails = thread(world, id).length;
    const out = await asking(world, {trash: 'allow'}, calling(mark(id, 'trash'))).answered;
    const checked = JSON.stringify(world.fake.intents[0]!.body.messages);
    expect(checked).toContain(INTENT_KINDS['mark_conversation.trash']!);
    expect(checked).not.toContain('Lease renewal');
    expect(thread(world, id).every(one => one.trashedAt !== null)).toBe(true);
    const line = out.actions![0] as AnswerMailActionOut;
    expect(line).toMatchObject({kind: 'mail', action: 'trash', line: TRASHED, undo: 'waiting'});
    expect(line.commands.map(command => [command.kind, command.state])).toEqual(Array.from({length: emails}, () => ['trash', 'pending']));
    expect((await world.c.send('POST', `/api/alfred/actions/${line.action_id}/undo`)).status).toBe(409);
    for (const command of commandsOf(world)) confirmCommand(world.w.store, command.id);
    expect((await world.c.send('GET', `/api/alfred/actions/${line.action_id}`)).body).toMatchObject({undo: 'ready', commands: Array.from({length: emails}, () => ({state: 'confirmed'}))});

    const undone = (await world.c.send('POST', `/api/alfred/actions/${line.action_id}/undo`)).body as AnswerMailActionOut;
    expect(undone.undo).toBe('undone');
    // Its own commands now, out of Trash.
    expect(undone.commands.map(command => [command.kind, command.state])).toEqual(Array.from({length: emails}, () => ['untrash', 'pending']));
    expect(thread(world, id).every(one => one.trashedAt === null)).toBe(true);
  });

  test('refused by the provider: the line shows its words and has no Undo; Move back brings the conversation back and the line says so', async () => {
    const world = await pageWorld();
    const id = lease(world);
    const out = await asking(world, {trash: 'allow'}, calling(mark(id, 'trash'))).answered;
    const actionId = out.actions![0]!.action_id;
    const [first, ...rest] = commandsOf(world);
    failCommand(world.w.store, first!.id, 'Requested entity was not found. (404 Not Found)');
    for (const command of rest) confirmCommand(world.w.store, command.id);
    const line = (await world.c.send('GET', `/api/alfred/actions/${actionId}`)).body as AnswerMailActionOut;
    expect(line.undo).toBe('waiting');
    expect(line.commands.find(command => command.state === 'failed')).toMatchObject({provider_message: 'Requested entity was not found. (404 Not Found)', can_retry: true, can_move_back: true});
    expect((await world.c.send('POST', `/api/alfred/actions/${actionId}/undo`)).status).toBe(409);
    expect((await world.c.send('POST', `/api/commands/${first!.id}/move-back`)).status).toBe(200);
    const moved = (await world.c.send('GET', `/api/alfred/actions/${actionId}`)).body as AnswerMailActionOut;
    expect(moved.commands.some(command => command.state === 'reverted')).toBe(true);
    expect(moved.undo).toBe('changed');
  });

  test('Ask: he pauses with the chip\'s words; Allow trashes it, Deny falls back to the chip', async () => {
    const world = await pageWorld();
    const id = lease(world);
    const allowing = asking(world, {trash: 'ask'}, calling(mark(id, 'trash')));
    expect((await allowing.paused()).line).toBe(TRASH);
    expect(email(world, id).trashedAt).toBeNull();
    await allowing.reply(true);
    expect((await allowing.answered).actions).toMatchObject([{action: 'trash', line: TRASHED}]);
    expect(email(world, id).trashedAt).not.toBeNull();

    const other = await pageWorld();
    const again = lease(other);
    const denying = asking(other, {trash: 'ask'}, calling(mark(again, 'trash')));
    await denying.reply(false);
    expect((await denying.answered).mail).toMatchObject([{action: 'trash', line: TRASH}]);
    expect(email(other, again).trashedAt).toBeNull();
  });
});
