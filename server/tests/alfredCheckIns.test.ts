// A check-in's run on a held clock with the streaming fake, against an ephemeral database: not
// before its time, then in a new chat of its own from its saved context alone (Ready to read, linked
// both ways), closed quietly, a provider failure tried again, no key, a restart running it again
// once; and chats archiving themselves past Settings › Alfred's time.
import {and, eq} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {queueDueCheckIns} from '../src/alfred/checkIns.ts';
import * as t from '../src/db/schema.ts';
import {updateSettings} from '../src/settings.ts';
import {isoNow} from '../src/store.ts';
import {claimDueJobs, requeueRunningJobs} from '../src/sync/jobs.ts';
import {answer, chatRow, checkInRow, DAY, idOf, lastText, MINUTE, pageWorld, runDue, setUp} from './alfredWorld.ts';
import {ask} from './helpers.ts';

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
