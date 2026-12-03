// A check-in's run on a held clock with the streaming fake, against an ephemeral database: not
// before its time, then in a new chat of its own from its saved context alone (Ready to read, linked
// both ways), closed quietly, a provider failure tried again, no key, a restart running it again
// once; Ask again running it again in the same chat; and chats archiving themselves past Settings ›
// Alfred's time.
import {and, eq, isNull} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {queueDueCheckIns} from '../src/alfred/checkIns.ts';
import {confirmCommand} from '../src/commands/index.ts';
import * as t from '../src/db/schema.ts';
import {updateSettings} from '../src/settings.ts';
import {isoNow} from '../src/store.ts';
import {claimDueJobs, requeueRunningJobs} from '../src/sync/jobs.ts';
import {answer, chatRow, checkInRow, DAY, idOf, lastText, MINUTE, pageWorld, PUBLIC, runDue, setUp} from './alfredWorld.ts';
import {FAKE_KEYS} from './fakeModels.ts';
import {pushedDevice} from './fakePush.ts';
import {setSecret} from '../src/secrets/store.ts';
import {ask} from './helpers.ts';
import type {World} from './helpers.ts';

type Client = Awaited<ReturnType<typeof pageWorld>>['c'];

describe('a check-in runs at its time', () => {
  test('not before; at its time, in a new chat of its own from its saved context alone, Ready to read and linked both ways', async () => {
    const {w, c, fake, worker} = await pageWorld();
    fake.answer(() => answer({text: 'By Oct 31.', name: 'Lease renewal'}));
    const source = (await ask(c, {question: 'When must I sign the lease renewal?'})).body.conversation_id;
    const id = setUp(w, source, 10 * MINUTE);
    const lease = idOf(w, 'Lease renewal terms');

    await runDue(w, worker);
    expect(checkInRow(w, id).status).toBe('upcoming');
    w.advance(10 * MINUTE);
    fake.answer(() => answer({text: 'Parkside hasn’t confirmed it. Nothing new since Sep 30.', source_ids: [lease], name: 'Ignored'}));
    await runDue(w, worker);

    const ran = checkInRow(w, id);
    expect(ran).toMatchObject({status: 'ready', ranAt: isoNow(w.store), finding: 'Parkside hasn’t confirmed it.', error: null});
    const request = fake.requests.at(-1)!;
    // Its context alone: the source chat's question isn't in it.
    expect(lastText(request)).toContain('What you said you would check: Has Parkside confirmed the signed renewal?');
    expect(lastText(request)).toContain(`message_id ${lease}`);
    expect(JSON.stringify(request.body.messages)).not.toContain('When must I sign the lease renewal?');
    expect(request.system).toContain('This conversation is a check-in');
    expect(JSON.stringify(request.body.tools)).toContain('"quiet"');

    const runChat = (await c.send('GET', `/api/alfred/conversations/${ran.runConversationId}`)).body;
    // Named after the check-in, citing the saved email it was given.
    expect(runChat).toMatchObject({name: 'Check-in · Parkside’s confirmation', check_in: {check_in_id: id, chat: {conversation_id: source}}, turns: [{sources: [{message_id: lease}]}]});
    const sourceChat = (await c.send('GET', `/api/alfred/conversations/${source}`)).body;
    expect(sourceChat.ran).toEqual([{check_in_id: id, ran_at: ran.ranAt, after_turn_id: sourceChat.turns[0].turn_id, run: {conversation_id: ran.runConversationId, name: 'Check-in · Parkside’s confirmation', archived: false}}]);
    // Run once only.
    await runDue(w, worker);
    expect(fake.requests).toHaveLength(2);
  });

  test('nothing to read: it closes quietly, its chat kept', async () => {
    const {w, fake, worker} = await pageWorld();
    const id = setUp(w, null, 0);
    fake.answer(() => answer({text: 'Parkside confirmed it Wednesday.', quiet: true}));
    await runDue(w, worker);
    expect(checkInRow(w, id)).toMatchObject({status: 'closed', closedAs: 'quiet', finding: 'Parkside confirmed it Wednesday.'});
    expect(chatRow(w, checkInRow(w, id).runConversationId!)).toBeDefined();
  });

  test('a provider failure is tried again on the engine\'s policy; it then runs', async () => {
    const {w, fake, worker} = await pageWorld();
    const id = setUp(w, null, 0);
    fake.answer(() => 'overloaded');
    await runDue(w, worker);
    expect(checkInRow(w, id).status).toBe('upcoming');
    const job = w.store.db.select().from(t.jobs).where(and(eq(t.jobs.kind, 'check_in'), eq(t.jobs.key, `check_in:${id}`))).get()!;
    expect(job).toMatchObject({state: 'queued', lastError: 'Anthropic: Overloaded (529)'});
    // Not again until its delay passes.
    await runDue(w, worker);
    expect(fake.requests).toHaveLength(1);
    w.advance(30_000);
    fake.answer(() => answer({text: 'Nothing new.'}));
    await runDue(w, worker);
    expect(checkInRow(w, id)).toMatchObject({status: 'ready', finding: 'Nothing new.'});
  });

  test('with no key it can\'t be asked: Ready to read with why, and no chat', async () => {
    const {w, fake, worker} = await pageWorld();
    w.store.db.delete(t.secrets).run();
    const id = setUp(w, null, 0);
    await runDue(w, worker);
    expect(checkInRow(w, id)).toMatchObject({status: 'ready', runConversationId: null, error: 'Alfred needs an Anthropic key in Settings › AI.'});
    expect(fake.requests).toEqual([]);
  });

  test('a restart while one ran runs it again, once', async () => {
    const {w, fake, worker} = await pageWorld();
    const id = setUp(w, null, 0);
    queueDueCheckIns(w.store);
    // Claimed, then the server stopped before it finished.
    expect(claimDueJobs(w.store, new Set()).map(job => job.key)).toEqual([`check_in:${id}`]);
    requeueRunningJobs(w.store);
    fake.answer(() => answer({text: 'Nothing new.'}));
    await runDue(w, worker);
    await runDue(w, worker);
    expect(fake.requests).toHaveLength(1);
    expect(w.store.db.select().from(t.alfredConversations).all()).toHaveLength(1);
    expect(checkInRow(w, id).status).toBe('ready');
  });
});

describe('a check-in with something to say sends a push', () => {
  const log = (w: Awaited<ReturnType<typeof pageWorld>>['w']) => w.store.db.select().from(t.notifications).all();

  test('a finding pushes the check-in\'s name and its first sentence, at normal urgency kept a day, its tap opening the run\'s chat', async () => {
    const {w, fake, worker} = await pageWorld();
    const push = await pushedDevice(w.store);
    const id = setUp(w, null, 0);
    fake.answer(() => answer({text: 'Parkside hasn’t confirmed it. Nothing new since Sep 30.'}));
    await runDue(w, worker);
    const run = checkInRow(w, id).runConversationId!;
    expect(push.shown().map(({title, body, navigate}) => [title, body, navigate])).toEqual([['Parkside’s confirmation', 'Parkside hasn’t confirmed it.', `${PUBLIC}/alfred/${run}`]]);
    expect(push.pushed.map(({urgency, ttl}) => [urgency, ttl])).toEqual([['normal', String(24 * 3600)]]);
    expect(log(w)).toMatchObject([{kind: 'check_in', state: 'sent'}]);
  });

  test('a quiet close sends nothing', async () => {
    const {w, fake, worker} = await pageWorld();
    const push = await pushedDevice(w.store);
    setUp(w, null, 0);
    fake.answer(() => answer({text: 'Parkside confirmed it Wednesday.', quiet: true}));
    await runDue(w, worker);
    expect(push.pushed).toEqual([]);
    expect(log(w)).toEqual([]);
  });

  test('Alfred\'s check-ins off: skipped and logged so, and Reminders off doesn\'t silence it', async () => {
    const {w, fake, worker} = await pageWorld();
    const push = await pushedDevice(w.store);
    updateSettings(w.store, {notifications: {check_ins: false}});
    setUp(w, null, 0);
    fake.answer(() => answer({text: 'Nothing new.'}));
    await runDue(w, worker);
    expect(log(w)).toMatchObject([{kind: 'check_in', state: 'skipped', error: 'Alfred’s check-ins are off.'}]);

    updateSettings(w.store, {notifications: {check_ins: true, reminders: false}});
    setUp(w, null, 0);
    fake.answer(() => answer({text: 'Still nothing.'}));
    await runDue(w, worker);
    expect(push.shown().map(shown => shown.body)).toEqual(['Still nothing.']);
  });

  test('one that couldn\'t run is waiting to be read, so it pushes why, its tap opening Check-ins; a failure still being retried doesn\'t', async () => {
    const {w, fake, worker} = await pageWorld();
    const push = await pushedDevice(w.store);
    setUp(w, null, 0);
    fake.answer(() => 'overloaded');
    await runDue(w, worker);
    expect(push.pushed).toEqual([]);

    w.store.db.delete(t.secrets).run();
    w.advance(30_000);
    await runDue(w, worker);
    expect(push.shown().map(({title, body, navigate}) => [title, body, navigate])).toEqual([
      ['Parkside’s confirmation', 'Couldn’t check: Alfred needs an Anthropic key in Settings › AI.', `${PUBLIC}/alfred/check-ins`],
    ]);
  });

  test('a push that can\'t go leaves the finding as it was', async () => {
    const {w, fake, worker} = await pageWorld();
    const push = await pushedDevice(w.store);
    push.refuseWith(500);
    const id = setUp(w, null, 0);
    fake.answer(() => answer({text: 'Nothing new.'}));
    await runDue(w, worker);
    expect(checkInRow(w, id)).toMatchObject({status: 'ready', finding: 'Nothing new.', error: null});
    expect(log(w)).toMatchObject([{kind: 'check_in', state: 'failed'}]);
  });
});

describe('a reminder: a check-in that rests on nothing, marked so', () => {
  const later = (w: Awaited<ReturnType<typeof pageWorld>>['w'], ms: number) => new Date(w.store.now().getTime() + ms).toISOString();
  const reminder = (w: Awaited<ReturnType<typeof pageWorld>>['w'], conversationId: number | null, inMs: number) => setUp(w, conversationId, inMs, {
    title: 'Call the dentist', what: 'Call the dentist about the crown', asked: 'Just remind me to call the dentist at 4, no task', note: '', sourceIds: [], setFrom: 'reminder',
  });

  test('at its time it is Ready to read with its words and a push opening Check-ins, with no model call and no chat, even with no key', async () => {
    const {w, c, fake, worker} = await pageWorld();
    const push = await pushedDevice(w.store);
    w.store.db.delete(t.secrets).run();
    const id = reminder(w, null, 10 * MINUTE);
    await runDue(w, worker);
    expect(checkInRow(w, id).status).toBe('upcoming');
    w.advance(10 * MINUTE);
    await runDue(w, worker);

    expect(checkInRow(w, id)).toMatchObject({status: 'ready', ranAt: isoNow(w.store), runConversationId: null, error: null, closedAs: null});
    expect(fake.requests).toEqual([]);
    expect(w.store.db.select().from(t.alfredConversations).all()).toEqual([]);
    expect(push.shown().map(({title, body, navigate}) => [title, body, navigate])).toEqual([['Call the dentist', 'Call the dentist about the crown', `${PUBLIC}/alfred/check-ins`]]);
    const listed = (await c.send('GET', '/api/alfred/check-ins')).body;
    expect(listed.ready).toEqual([expect.objectContaining({check_in_id: id, set_from: 'reminder', what: 'Call the dentist about the crown', run: null, error: null, mark_done: null})]);
    // Once only.
    await runDue(w, worker);
    expect(push.pushed).toHaveLength(1);
  });

  test('Ask again sets it for later, and it arrives the same way', async () => {
    const {w, c, fake, worker} = await pageWorld();
    const push = await pushedDevice(w.store);
    const id = reminder(w, null, 0);
    await runDue(w, worker);
    const again = await c.send('POST', `/api/alfred/check-ins/${id}/again`, {body: {due_at: later(w, DAY)}});
    expect(again.body).toMatchObject({status: 'upcoming', due_at: later(w, DAY)});
    w.advance(DAY);
    await runDue(w, worker);
    expect(checkInRow(w, id)).toMatchObject({status: 'ready', ranAt: isoNow(w.store), runConversationId: null, error: null});
    expect(fake.requests).toEqual([]);
    expect(push.shown().map(shown => shown.body)).toEqual(['Call the dentist about the crown', 'Call the dentist about the crown']);
  });

  test('Done closes it as done', async () => {
    const {w, c, worker} = await pageWorld();
    const id = reminder(w, null, 0);
    await runDue(w, worker);
    expect((await c.send('POST', `/api/alfred/check-ins/${id}/done`)).status).toBeLessThan(300);
    expect(checkInRow(w, id)).toMatchObject({status: 'closed', closedAs: 'done'});
  });
});

describe('Ask again', () => {
  const later = (w: Awaited<ReturnType<typeof pageWorld>>['w'], ms: number) => new Date(w.store.now().getTime() + ms).toISOString();

  test('the same check-in goes back to Upcoming at that time and runs again in the same chat, told what was said there, and pushes again', async () => {
    const {w, c, fake, worker} = await pageWorld();
    const push = await pushedDevice(w.store);
    const id = setUp(w, null, 0);
    fake.answer(() => answer({text: 'Parkside hasn’t confirmed it. Nothing new since Sep 30.'}));
    await runDue(w, worker);
    const run = checkInRow(w, id).runConversationId!;
    fake.answer(() => answer({text: 'They usually reply within a week.'}));
    expect((await ask(c, {conversation_id: run, question: 'How long do they take?'})).status).toBe(200);

    const again = await c.send('POST', `/api/alfred/check-ins/${id}/again`, {body: {due_at: later(w, DAY)}});
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({check_in_id: id, status: 'upcoming', due_at: later(w, DAY), closed_as: null, error: null});
    const listed = (await c.send('GET', '/api/alfred/check-ins')).body;
    expect([listed.ready, listed.upcoming.map((one: {check_in_id: number}) => one.check_in_id), listed.earlier]).toEqual([[], [id], []]);
    // Its chat says it runs there again.
    expect((await c.send('GET', '/api/alfred/chats')).body.chats).toMatchObject([{conversation_id: run, waiting: later(w, DAY)}]);

    await runDue(w, worker);
    expect(fake.requests).toHaveLength(2);
    w.advance(DAY);
    fake.answer(() => answer({text: 'Still nothing from Parkside. It’s been two weeks.'}));
    await runDue(w, worker);

    const ran = checkInRow(w, id);
    expect(ran).toMatchObject({status: 'ready', runConversationId: run, ranAt: isoNow(w.store), finding: 'Still nothing from Parkside.'});
    expect(w.store.db.select().from(t.alfredConversations).all()).toHaveLength(1);
    // A fresh start from the saved context, told what was said in the chat before.
    const request = fake.requests.at(-1)!;
    expect(request.body.messages).toHaveLength(1);
    expect(lastText(request)).toContain('What you said you would check: Has Parkside confirmed the signed renewal?');
    expect(lastText(request)).toContain('your check found: "Parkside hasn’t confirmed it. Nothing new since Sep 30."');
    expect(lastText(request)).toContain('the user asked: "How long do they take?" You answered: "They usually reply within a week."');
    expect(request.system).toContain('This conversation is a check-in');

    const chat = (await c.send('GET', `/api/alfred/conversations/${run}`)).body;
    expect(chat.turns.map((turn: {answer: string}) => turn.answer)).toEqual([
      'Parkside hasn’t confirmed it. Nothing new since Sep 30.', 'They usually reply within a week.', 'Still nothing from Parkside. It’s been two weeks.',
    ]);
    expect(chat.check_in).toMatchObject({result: 'Still nothing from Parkside. It’s been two weeks.', runs: [
      {turn_id: chat.turns[0].turn_id, ran_at: expect.any(String)}, {turn_id: chat.turns[2].turn_id, ran_at: ran.ranAt},
    ]});
    expect(push.shown().map(shown => shown.body)).toEqual(['Parkside hasn’t confirmed it.', 'Still nothing from Parkside.']);
  });

  test('settled by then: it closes quietly and sends nothing', async () => {
    const {w, c, fake, worker} = await pageWorld();
    const push = await pushedDevice(w.store);
    const id = setUp(w, null, 0);
    fake.answer(() => answer({text: 'Parkside hasn’t confirmed it.'}));
    await runDue(w, worker);
    expect((await c.send('POST', `/api/alfred/check-ins/${id}/again`, {body: {due_at: later(w, 3 * DAY)}})).status).toBe(200);
    w.advance(3 * DAY);
    fake.answer(() => answer({text: 'Parkside confirmed it Wednesday.', quiet: true}));
    await runDue(w, worker);
    expect(checkInRow(w, id)).toMatchObject({status: 'closed', closedAs: 'quiet', finding: 'Parkside confirmed it Wednesday.'});
    expect(push.shown().map(shown => shown.body)).toEqual(['Parkside hasn’t confirmed it.']);
  });

  test('from Done too, and as often as asked; one still upcoming, or gone, is refused', async () => {
    const {w, c, fake, worker} = await pageWorld();
    const id = setUp(w, null, 0);
    for (const text of ['One.', 'Two.']) {
      fake.answer(() => answer({text}));
      await runDue(w, worker);
      expect((await c.send('POST', `/api/alfred/check-ins/${id}/done`)).status).toBe(204);
      expect((await c.send('POST', `/api/alfred/check-ins/${id}/again`, {body: {due_at: later(w, DAY)}})).status).toBe(200);
      w.advance(DAY);
    }
    expect(checkInRow(w, id).status).toBe('upcoming');
    expect((await c.send('POST', `/api/alfred/check-ins/${id}/again`, {body: {due_at: later(w, DAY)}})).status).toBe(409);
    expect((await c.send('POST', '/api/alfred/check-ins/9999/again', {body: {due_at: later(w, DAY)}})).status).toBe(404);
    expect((await c.send('POST', `/api/alfred/check-ins/${id}/again`, {body: {}})).status).toBe(400);
  });

  test('a re-run that can\'t run says why, its chat and earlier finding kept for the next Ask again', async () => {
    const {w, c, fake, worker} = await pageWorld();
    const id = setUp(w, null, 0);
    fake.answer(() => answer({text: 'Parkside hasn’t confirmed it.'}));
    await runDue(w, worker);
    const run = checkInRow(w, id).runConversationId!;
    await c.send('POST', `/api/alfred/check-ins/${id}/again`, {body: {due_at: later(w, DAY)}});
    w.store.db.delete(t.secrets).run();
    w.advance(DAY);
    await runDue(w, worker);
    expect(checkInRow(w, id)).toMatchObject({status: 'ready', runConversationId: run, error: 'Alfred needs an Anthropic key in Settings › AI.'});
    // Asked again once it can run, it goes on in the same chat, the error gone.
    setSecret(w.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
    await c.send('POST', `/api/alfred/check-ins/${id}/again`, {body: {due_at: later(w, DAY)}});
    w.advance(DAY);
    fake.answer(() => answer({text: 'Still nothing.'}));
    await runDue(w, worker);
    expect(checkInRow(w, id)).toMatchObject({status: 'ready', runConversationId: run, error: null, finding: 'Still nothing.'});
  });

  test('its run chat isn\'t archived while it waits, comes back if archived by hand, and one deleted makes way for a new chat', async () => {
    const {w, c, fake, worker} = await pageWorld();
    updateSettings(w.store, {alfred: {archive_after_days: 1}});
    const id = setUp(w, null, 0);
    fake.answer(() => answer({text: 'Nothing yet.'}));
    await runDue(w, worker);
    const run = checkInRow(w, id).runConversationId!;
    await c.send('POST', `/api/alfred/check-ins/${id}/again`, {body: {due_at: later(w, 3 * DAY)}});
    w.advance(2 * DAY);
    worker.schedule();
    expect(chatRow(w, run)!.archivedAt).toBeNull();
    expect((await c.send('POST', `/api/alfred/conversations/${run}/archive`)).status).toBe(204);
    w.advance(DAY);
    fake.answer(() => answer({text: 'Still nothing.'}));
    await runDue(w, worker);
    expect(checkInRow(w, id)).toMatchObject({status: 'ready', runConversationId: run});
    expect(chatRow(w, run)!.archivedAt).toBeNull();

    await c.send('POST', `/api/alfred/check-ins/${id}/again`, {body: {due_at: later(w, DAY)}});
    expect((await c.send('DELETE', `/api/alfred/conversations/${run}`)).status).toBe(204);
    w.advance(DAY);
    fake.answer(() => answer({text: 'Parkside replied.'}));
    await runDue(w, worker);
    const fresh = checkInRow(w, id);
    expect(fresh).toMatchObject({status: 'ready', finding: 'Parkside replied.'});
    expect(fresh.runConversationId).not.toBe(run);
    expect(fake.requests.at(-1)!.body.messages).toHaveLength(1);
    expect(lastText(fake.requests.at(-1)!)).not.toContain('check again');
    expect((await c.send('GET', `/api/alfred/conversations/${fresh.runConversationId}`)).body.check_in.runs).toHaveLength(1);
  });
});

describe('a check-in asked for "only if it\'s not done"', () => {
  const taskOf = (w: World, title: string) => w.store.db.select().from(t.items).where(and(eq(t.items.title, title), eq(t.items.kind, 'task'))).get()!;
  /** A weekly task due today (the seed's Wed Oct 7), as the Todoist sync keeps one. */
  const repeating = (w: World) => {
    const {id: _id, ...rent} = taskOf(w, 'Pay rent');
    return w.store.db.insert(t.items).values({...rent, providerId: 'water-plants', title: 'Water the plants', dueRecurring: true, dueString: 'every wed', doneAt: null}).returning().get();
  };
  const conditional = (w: World, task: {id: number; title: string; dueDate: string | null}, inMs: number, day: string | null = null) =>
    setUp(w, null, inMs, {condition: [{item_id: task.id, title: task.title, day}], itemSources: []});
  const tick = (c: Client, id: number, done: boolean) => c.send('POST', `/api/items/${id}/complete`, {body: {done}});
  const listed = async (c: Client) => (await c.send('GET', '/api/alfred/check-ins')).body;

  test('on hold while its task is done, ticked here or in Todoist; unticked before its time, back at its original time', async () => {
    const {w, c} = await pageWorld();
    const rent = taskOf(w, 'Pay rent');
    const id = conditional(w, rent, DAY);
    const due = checkInRow(w, id).dueAt;
    expect((await listed(c)).upcoming).toMatchObject([{check_in_id: id, held: false, condition: [{item_id: rent.id, title: 'Pay rent', day: null, done: false}]}]);

    expect((await tick(c, rent.id, true)).status).toBe(200);
    expect((await listed(c)).upcoming).toMatchObject([{check_in_id: id, held: true, condition: [{done: true}]}]);
    // Unticked in Todoist's apps, and ticked there again: as the sync applies them.
    w.advance(MINUTE);
    w.store.db.update(t.items).set({doneAt: null}).where(eq(t.items.id, rent.id)).run();
    expect((await listed(c)).upcoming).toMatchObject([{check_in_id: id, held: false, due_at: due}]);
    w.store.db.update(t.items).set({doneAt: isoNow(w.store)}).where(eq(t.items.id, rent.id)).run();
    expect((await listed(c)).upcoming).toMatchObject([{check_in_id: id, held: true}]);
  });

  test('at its time with its task done: closed as skipped, with no model run and no push; unticked after, it stays closed', async () => {
    const {w, c, fake, worker} = await pageWorld();
    const push = await pushedDevice(w.store);
    const rent = taskOf(w, 'Pay rent');
    const id = conditional(w, rent, 10 * MINUTE);
    await tick(c, rent.id, true);
    w.advance(10 * MINUTE);
    await runDue(w, worker);

    expect(checkInRow(w, id)).toMatchObject({status: 'closed', closedAs: 'skipped', closedAt: isoNow(w.store), ranAt: null, runConversationId: null, finding: null});
    expect(fake.requests).toHaveLength(0);
    expect(push.shown()).toEqual([]);
    expect((await listed(c)).earlier).toMatchObject([{check_in_id: id, closed_as: 'skipped', held: false}]);

    w.store.db.update(t.items).set({doneAt: null}).where(eq(t.items.id, rent.id)).run();
    w.advance(DAY);
    await runDue(w, worker);
    expect(checkInRow(w, id)).toMatchObject({status: 'closed', closedAs: 'skipped'});
    expect(fake.requests).toHaveLength(0);
  });

  test('at its time with its task open: it runs, told the condition and how the task stands', async () => {
    const {w, fake, worker} = await pageWorld();
    const rent = taskOf(w, 'Pay rent');
    const id = conditional(w, rent, 0);
    fake.answer(() => answer({text: 'You haven’t paid the rent yet.'}));
    await runDue(w, worker);
    expect(checkInRow(w, id)).toMatchObject({status: 'ready', finding: 'You haven’t paid the rent yet.'});
    expect(lastText(fake.requests[0]!)).toContain(`They asked for it only if this isn't done, and it isn't, so it runs:\n- task "Pay rent" (key ${rent.id}) is open`);
  });

  test('its task deleted: not done, so it runs, told the task is gone', async () => {
    const {w, c, fake, worker} = await pageWorld();
    const rent = taskOf(w, 'Pay rent');
    const id = conditional(w, rent, 0);
    // Deleted in Todoist: the sync removes it.
    w.store.db.delete(t.items).where(eq(t.items.id, rent.id)).run();
    expect((await listed(c)).upcoming).toMatchObject([{check_in_id: id, held: false, condition: [{done: false}]}]);
    fake.answer(() => answer({text: 'The rent task is gone from Todoist.'}));
    await runDue(w, worker);
    expect(checkInRow(w, id).status).toBe('ready');
    expect(lastText(fake.requests[0]!)).toContain(`- task "Pay rent" (key ${rent.id}) was deleted\nA task that was deleted is gone: say so.`);
  });

  test('a repeating task: its occurrence done after the check-in was set holds it; last week\'s doesn\'t; reopened, it\'s back', async () => {
    const {w, c} = await pageWorld();
    const plants = repeating(w);
    // Last week's, done before the check-in was set.
    const {id: _id, ...base} = plants;
    w.store.db.insert(t.items).values({...base, providerId: 'water-plants@2026-09-30', recurringItemId: plants.id, originalStart: '2026-09-30', dueDate: '2026-09-30', doneAt: '2026-09-30T18:00:00.000Z'}).run();
    const id = conditional(w, plants, DAY, plants.dueDate);
    expect((await listed(c)).upcoming).toMatchObject([{check_in_id: id, held: false, condition: [{title: 'Water the plants', day: '2026-10-07', done: false}]}]);

    w.advance(MINUTE);
    expect((await c.send('POST', `/api/items/${plants.id}/complete`, {body: {done: true, occurrence_date: '2026-10-07'}})).status).toBe(200);
    expect((await listed(c)).upcoming).toMatchObject([{check_in_id: id, held: true}]);
    // Undone in Todoist's app: its due moved back onto the day, which removes the done row.
    w.store.db.delete(t.items).where(and(eq(t.items.recurringItemId, plants.id), eq(t.items.originalStart, '2026-10-07'))).run();
    expect((await listed(c)).upcoming).toMatchObject([{check_in_id: id, held: false}]);
  });

  test('asked again after it ran, it still rests on the occurrence open when it was set: ticked before the Ask again, it\'s on hold and then skipped', async () => {
    const {w, c, fake, worker} = await pageWorld();
    const plants = repeating(w);
    const id = conditional(w, plants, 0, plants.dueDate);
    fake.answer(() => answer({text: 'The plants still need water.'}));
    await runDue(w, worker);
    expect(checkInRow(w, id).status).toBe('ready');

    w.advance(MINUTE);
    await c.send('POST', `/api/items/${plants.id}/complete`, {body: {done: true, occurrence_date: '2026-10-07'}});
    const again = await c.send('POST', `/api/alfred/check-ins/${id}/again`, {body: {due_at: new Date(w.store.now().getTime() + DAY).toISOString()}});
    expect(again.body).toMatchObject({status: 'upcoming', held: true});
    w.advance(DAY);
    await runDue(w, worker);
    expect(checkInRow(w, id)).toMatchObject({status: 'closed', closedAs: 'skipped'});
    expect(fake.requests).toHaveLength(1);
  });
});

describe('Mark done on a finding about one open task', () => {
  const taskOf = (w: World, title: string) => w.store.db.select().from(t.items).where(and(eq(t.items.title, title), eq(t.items.kind, 'task'))).get()!;
  const source = (row: typeof t.items.$inferSelect) => ({key: String(row.id), id: row.id, kind: row.kind, calendar_id: row.calendarId, title: row.title, date: row.dueDate, start: null, all_day: true, occurrence_start: null});
  /** A check-in that ran and waits to be read, resting on `items` alone. */
  const ready = (w: World, items: (typeof t.items.$inferSelect)[], fields: Partial<typeof t.alfredCheckIns.$inferInsert> = {}) =>
    setUp(w, null, -MINUTE, {status: 'ready', ranAt: isoNow(w.store), finding: 'You haven’t paid the rent yet.', sourceIds: [], itemSources: items.map(source), ...fields});
  const listed = async (c: Client) => (await c.send('GET', '/api/alfred/check-ins')).body;

  test('one open task: Mark done completes it and closes the check-in; Undo reopens it and puts the finding back, with no push', async () => {
    const {w, c} = await pageWorld();
    const push = await pushedDevice(w.store);
    const rent = taskOf(w, 'Pay rent');
    const id = ready(w, [rent]);
    expect((await listed(c)).ready).toMatchObject([{check_in_id: id, mark_done: {item_id: rent.id, title: 'Pay rent', occurrence_date: null}}]);

    const done = await c.send('POST', `/api/alfred/check-ins/${id}/mark-done`);
    expect(done.body).toMatchObject({kind: 'item_complete', target_id: rent.id, state: 'pending'});
    expect(taskOf(w, 'Pay rent').doneAt).toBe(isoNow(w.store));
    expect(checkInRow(w, id)).toMatchObject({status: 'closed', closedAs: 'done', closedAt: isoNow(w.store)});
    expect((await listed(c)).earlier).toMatchObject([{check_in_id: id, mark_done: null}]);

    // Undo while the completion is still on its way to Todoist waits for it, as a tick's Undo does.
    const undo = () => c.send('POST', `/api/alfred/check-ins/${id}/mark-done/undo`, {body: {item_id: done.body.target_id}});
    expect((await undo()).body.error.code).toBe('command_pending');
    expect(checkInRow(w, id).status).toBe('closed');
    confirmCommand(w.store, done.body.id);
    expect((await undo()).body).toMatchObject({kind: 'item_reopen', target_id: rent.id});
    expect(taskOf(w, 'Pay rent').doneAt).toBeNull();
    expect(checkInRow(w, id)).toMatchObject({status: 'ready', closedAs: null, closedAt: null, finding: 'You haven’t paid the rent yet.'});
    expect((await listed(c)).ready).toMatchObject([{check_in_id: id, mark_done: {item_id: rent.id}}]);
    expect(push.shown()).toEqual([]);
  });

  test('a repeating task: it completes the occurrence due now, and Undo reopens that occurrence', async () => {
    const {w, c} = await pageWorld();
    const {id: _id, ...rent} = taskOf(w, 'Pay rent');
    const plants = w.store.db.insert(t.items).values({...rent, providerId: 'water-plants', title: 'Water the plants', dueRecurring: true, dueString: 'every wed', doneAt: null}).returning().get();
    const id = ready(w, [plants], {condition: [{item_id: plants.id, title: plants.title, day: plants.dueDate}]});
    expect((await listed(c)).ready).toMatchObject([{check_in_id: id, mark_done: {item_id: plants.id, title: 'Water the plants', occurrence_date: '2026-10-07'}}]);

    const done = await c.send('POST', `/api/alfred/check-ins/${id}/mark-done`);
    const occurrence = w.store.db.select().from(t.items).where(eq(t.items.recurringItemId, plants.id)).get()!;
    expect(done.body).toMatchObject({kind: 'item_complete', target_id: occurrence.id});
    expect(occurrence).toMatchObject({originalStart: '2026-10-07', doneAt: isoNow(w.store)});
    expect(checkInRow(w, id).status).toBe('closed');

    confirmCommand(w.store, done.body.id);
    expect((await c.send('POST', `/api/alfred/check-ins/${id}/mark-done/undo`, {body: {item_id: occurrence.id}})).body).toMatchObject({kind: 'item_reopen', target_id: plants.id});
    expect(w.store.db.select().from(t.items).where(eq(t.items.recurringItemId, plants.id)).all()).toEqual([]);
    expect(checkInRow(w, id).status).toBe('ready');
  });

  test('not offered, and refused, for a task already done, two tasks, a task and an email, or a run that couldn\'t check', async () => {
    const {w, c} = await pageWorld();
    const rent = taskOf(w, 'Pay rent');
    const others = w.store.db.select().from(t.items).where(and(eq(t.items.kind, 'task'), isNull(t.items.recurringItemId))).all().filter(one => one.id !== rent.id && one.doneAt === null);
    const ids = [
      ready(w, [rent, others[0]!]),
      ready(w, [rent], {sourceIds: [idOf(w, 'Lease renewal terms')]}),
      ready(w, [rent], {error: 'The model was busy.', finding: null}),
    ];
    // Ticked meanwhile: the last one rests on a task that's now done.
    const ticked = ready(w, [others[1]!]);
    await c.send('POST', `/api/items/${others[1]!.id}/complete`, {body: {done: true}});
    const shown = (await listed(c)).ready as {check_in_id: number; mark_done: unknown}[];
    expect(shown.map(one => one.mark_done)).toEqual([null, null, null, null]);
    for (const one of [...ids, ticked]) {
      expect((await c.send('POST', `/api/alfred/check-ins/${one}/mark-done`)).status).toBe(409);
      expect(checkInRow(w, one).status).toBe('ready');
    }
    expect(taskOf(w, 'Pay rent').doneAt).toBeNull();
  });

  test('Undo is refused for a check-in that wasn\'t closed by Done, or a task it doesn\'t rest on', async () => {
    const {w, c} = await pageWorld();
    const rent = taskOf(w, 'Pay rent');
    const id = ready(w, [rent]);
    expect((await c.send('POST', `/api/alfred/check-ins/${id}/mark-done/undo`, {body: {item_id: rent.id}})).status).toBe(409);
    const done = await c.send('POST', `/api/alfred/check-ins/${id}/mark-done`);
    confirmCommand(w.store, done.body.id);
    const other = w.store.db.select().from(t.items).where(and(eq(t.items.kind, 'task'), isNull(t.items.recurringItemId))).all().find(one => one.id !== rent.id)!;
    expect((await c.send('POST', `/api/alfred/check-ins/${id}/mark-done/undo`, {body: {item_id: other.id}})).status).toBe(409);
    expect(checkInRow(w, id).status).toBe('closed');
  });
});

describe('chats archive themselves', () => {
  test('untouched past Settings › Alfred\'s time, except a run chat waiting to be read; Never archives none', async () => {
    const {w, c, fake, worker} = await pageWorld();
    fake.answer(() => answer({text: 'Friday.'}));
    const old = (await ask(c, {question: 'When is dinner?'})).body.conversation_id;
    const unread = (await ask(c, {question: 'Lunch?'})).body.conversation_id;
    setUp(w, old, -MINUTE, {status: 'ready', runConversationId: unread, ranAt: isoNow(w.store)});
    updateSettings(w.store, {alfred: {archive_after_days: 1}});

    w.advance(DAY - MINUTE);
    const fresh = (await ask(c, {question: 'Breakfast?'})).body.conversation_id;
    worker.schedule();
    expect(chatRow(w, old)!.archivedAt).toBeNull();
    w.advance(2 * MINUTE);
    worker.schedule();
    expect([chatRow(w, old)!.archivedAt, chatRow(w, unread)!.archivedAt, chatRow(w, fresh)!.archivedAt]).toEqual([isoNow(w.store), null, null]);

    updateSettings(w.store, {alfred: {archive_after_days: null}});
    w.advance(30 * DAY);
    worker.schedule();
    expect(chatRow(w, fresh)!.archivedAt).toBeNull();
  });
});
