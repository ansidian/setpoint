// Alfred applying Jobs fixes himself, over the seed, the model faked at the HTTP boundary: Fix
// applications in Settings › Alfred, Deny by default, proposing as before; Ask pausing with the fix's
// own line, a denial falling back to the proposal; Always allow meeting the intent check first and
// applying it, a "not asked" dropping to Ask. An applied fix does what Jobs' route does, for each of
// the nine; its line's Undo is Jobs' own, offered only while nothing has changed what it would put
// back (a later correction on its applications or Needs you items, an email come to one, a day gone),
// so of two fixes on one application only the later keeps it, and two on different applications
// both do. An application a fix touched isn't cited beside his line. Five fixes a question, applied
// and proposed counted. With Jobs off, nothing.
import {eq, isNull} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import type {AnswerFixActionOut, AnswerOut, AskPauseOut} from '@setpoint/shared';
import {askAlfred} from '../../alfred/ask.ts';
import {permitsOf} from '../../alfred/permissions.ts';
import {alfredSystem, alfredTools} from '../../alfred/prompt.ts';
import {runTool} from '../../alfred/tools.ts';
import type {ToolContext} from '../../alfred/tools.ts';
import * as t from '../../db/schema.ts';
import {setSecret} from '../../secrets/store.ts';
import {getSettings, updateSettings} from '../../settings.ts';
import {FAKE_KEYS, fakeModels} from '../../../tests/fakeModels.ts';
import type {FakeRequest} from '../../../tests/fakeModels.ts';
import {signedIn, world} from '../../../tests/helpers.ts';
import type {World} from '../../../tests/helpers.ts';
import {jobsAlfred} from '../alfred.ts';
import {jobsApi} from '../api.ts';
import {jobsDb} from '../db.ts';
import * as j from '../schema.ts';
import {KEEP_MS} from '../undo.ts';

const SORT = 'sort out my Needs you';
let asks = 0;

async function jobsWorld() {
  const fake = await fakeModels();
  const w = world({seed: true});
  setSecret(w.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
  const c = await signedIn(w, {alfred: {endpoints: fake.endpoints, timeoutMs: 2000, registered: [jobsAlfred]}, routes: [jobsApi(w.store)]});
  return {w, c, fake};
}
type JobsWorld = Awaited<ReturnType<typeof jobsWorld>>;

const appId = (w: World, company: string, title: string) => jobsDb(w.store.sqlite).select().from(j.jobsApplications).all().find(row => row.company === company && row.title === title)!.id;
const fabrikam = (w: World) => appId(w, 'Fabrikam', 'Data Analyst');
const setStatus = (id: number, status: string) => ({name: 'propose_fix', input: {action: 'set_status', application_id: id, status}});
const statusOf = (w: World, id: number) => jobsDb(w.store.sqlite).select().from(j.jobsApplications).where(eq(j.jobsApplications.id, id)).get()!.status;

type Block = {type: string; content?: string};
/** The tool results this request's last message carries, parsed. */
const results = (request: FakeRequest) => {
  const content = (request.body.messages as {content: string | Block[]}[]).at(-1)!.content;
  return (typeof content === 'string' ? [] : content).filter(block => block.type === 'tool_result').map(block => JSON.parse(String(block.content)) as Record<string, unknown>)
    .filter(result => !('shown' in result));
};

/** He makes the calls given, then answers. */
const calling = (...calls: {name: string; input: unknown}[]) => (request: FakeRequest) => (results(request).length
  ? {calls: [{name: 'answer', input: {found: true, text: 'Done.', source_ids: []}}]} : {calls});

/** The rows given, set; a question asked as the page asks it, its pauses heard. */
function asking(world: JobsWorld, rows: Record<string, 'allow' | 'ask' | 'deny'>, model: ReturnType<typeof calling>, question = SORT) {
  updateSettings(world.w.store, {alfred: {permissions: rows}});
  world.fake.answer(model);
  asks += 1;
  const askId = `ask-fixing-${String(asks).padStart(4, '0')}`;
  const pauses: AskPauseOut[] = [];
  const waiters: ((pause: AskPauseOut) => void)[] = [];
  const answered: Promise<AnswerOut> = askAlfred(world.w.store, {question, ask_id: askId}, {endpoints: world.fake.endpoints, timeoutMs: 2000, registered: [jobsAlfred]}, {
    paused: pause => {
      pauses.push(pause);
      waiters.shift()?.(pause);
    },
  });
  const paused = () => (pauses.length ? Promise.resolve(pauses[0]!) : new Promise<AskPauseOut>(resolve => waiters.push(resolve)));
  const reply = async (allow: boolean) => world.c.send('POST', `/api/alfred/asks/${askId}/pause`, {body: {pause_id: (await paused()).pause_id, allow}});
  return {answered, paused, reply};
}

const fixActions = (out: AnswerOut) => (out.actions ?? []) as AnswerFixActionOut[];
const read = async (world: JobsWorld, actionId: number) => (await world.c.send('GET', `/api/alfred/actions/${actionId}`)).body as AnswerFixActionOut;

/** Every Jobs row a correction may touch, for comparing two worlds or before and after. Undo's own table aside. */
function jobsRows(w: World) {
  const db = jobsDb(w.store.sqlite);
  return JSON.stringify({
    applications: db.select().from(j.jobsApplications).all(), events: db.select().from(j.jobsEvents).all(), postings: db.select().from(j.jobsPostings).all(),
    candidates: db.select().from(j.jobsJdCandidates).all(), handSet: db.select().from(j.jobsHandSet).all(), aliases: db.select().from(j.jobsAliases).all(),
    rejected: db.select().from(j.jobsRejectedPostings).all(), needsYou: db.select().from(j.jobsNeedsYou).all(), emailsRead: db.select().from(j.jobsEmailsRead).all(),
    blocked: db.select().from(j.jobsBlockedEmails).all(),
  });
}

describe('Fix applications in Settings › Alfred', () => {
  test('is the Jobs section\'s second row, Deny at first, offering all three', async () => {
    const {c} = await jobsWorld();
    const sections = (await c.send('GET', '/api/alfred/permissions')).body.sections as {name: string; rows: {id: string; name: string; default: string; states: string[]}[]}[];
    expect(sections.find(section => section.name === 'Jobs')!.rows.map(row => [row.id, row.name, row.default, row.states])).toEqual([
      ['read_jobs', 'Read applications', 'allow', ['allow', 'ask', 'deny']],
      ['fix_jobs', 'Fix applications', 'deny', ['allow', 'ask', 'deny']],
    ]);
  });

  test('Deny keeps the prompt and propose_fix as before the row; Ask or Always allow say a fix may be applied and the result says which; a run never applies', () => {
    const w = world({seed: true});
    const permits = (state: 'allow' | 'ask' | 'deny') => permitsOf({...getSettings(w.store), alfred: {...getSettings(w.store).alfred, permissions: {fix_jobs: state}}}, [jobsAlfred]);
    const system = (state: 'allow' | 'ask' | 'deny', guide: string | null = null) => alfredSystem('2026-10-07', 'America/Los_Angeles', [jobsAlfred], [], guide, permits(state));
    const fix = (state: 'allow' | 'ask' | 'deny', run = false) => alfredTools([jobsAlfred], run, permits(state)).find(tool => tool.name === 'propose_fix')?.description;
    expect(system('deny')).toContain(jobsAlfred.guide);
    expect(fix('deny')).toBe(jobsAlfred.tools.find(tool => tool.name === 'propose_fix')!.description);
    for (const state of ['allow', 'ask'] as const) {
      expect(system(state)).toContain(jobsAlfred.fixing!.guide);
      expect(system(state)).not.toContain('never say anything was changed');
      expect(fix(state)).toBe(jobsAlfred.fixing!.description);
    }
    expect(system('allow', 'Run guide.')).toContain(jobsAlfred.guide);
  });
});

describe('a fix', () => {
  test('Deny (the default): proposed as before, nothing applied, no intent check', async () => {
    const world = await jobsWorld();
    const id = fabrikam(world.w);
    const {answered} = asking(world, {}, calling(setStatus(id, 'offer')));
    const out = await answered;
    expect(out.fixes.map(one => one.line)).toEqual(['Set Fabrikam · Data Analyst to Offer']);
    expect(out.actions).toEqual([]);
    expect(out.trail).toEqual([{tool: 'propose_fix'}]);
    expect(statusOf(world.w, id)).not.toBe('offer');
    expect(world.fake.intents).toEqual([]);
  });

  test('Ask: he pauses with the fix\'s own line; Allow applies it, shown with Undo', async () => {
    const world = await jobsWorld();
    const id = fabrikam(world.w);
    const {answered, paused, reply} = asking(world, {fix_jobs: 'ask'}, calling(setStatus(id, 'offer')));
    expect((await paused()).line).toBe('Set Fabrikam · Data Analyst to Offer');
    expect(statusOf(world.w, id)).not.toBe('offer');
    await reply(true);
    const out = await answered;
    expect(statusOf(world.w, id)).toBe('offer');
    expect(out.fixes).toEqual([]);
    expect(out.actions).toEqual([{action_id: expect.any(Number), kind: 'fix', line: 'Set Fabrikam · Data Analyst to Offer', undo: 'ready'}]);
    expect(out.trail).toEqual([{tool: 'acted', kind: 'fix', line: 'Set Fabrikam · Data Analyst to Offer'}]);
    expect(results(world.fake.requests.at(-1)!)[0]).toMatchObject({done: true, did: 'Set Fabrikam · Data Analyst to Offer'});
  });

  test('Ask: a denial falls back to the proposal, one at a time with Apply, nothing applied', async () => {
    const world = await jobsWorld();
    const id = fabrikam(world.w);
    const {answered, reply} = asking(world, {fix_jobs: 'ask'}, calling(setStatus(id, 'offer')));
    await reply(false);
    const out = await answered;
    expect(out.actions).toEqual([]);
    expect(out.fixes.map(one => [one.line, one.apply])).toEqual([['Set Fabrikam · Data Analyst to Offer', {path: `/jobs/applications/${id}/status`, body: {status: 'offer'}}]]);
    expect(statusOf(world.w, id)).not.toBe('offer');
    expect(String(results(world.fake.requests.at(-1)!)[0]!.note)).toContain('The user denied applying it directly, so it\'s proposed instead');
  });

  test('Always allow: the intent check runs first with Jobs\' words and how many, never the fix\'s; asked, he applies it', async () => {
    const world = await jobsWorld();
    const id = fabrikam(world.w);
    const out = await asking(world, {fix_jobs: 'allow'}, calling(setStatus(id, 'offer'))).answered;
    expect(world.fake.intents).toHaveLength(1);
    const sent = JSON.stringify(world.fake.intents[0]!.body.messages);
    expect(sent).toContain('fixes to the user\'s own record of their job applications');
    expect(sent).toContain('How many: 1.');
    expect(sent).not.toContain('Fabrikam');
    expect(fixActions(out).map(one => [one.line, one.undo])).toEqual([['Set Fabrikam · Data Analyst to Offer', 'ready']]);
    expect(statusOf(world.w, id)).toBe('offer');
  });

  test('Always allow: a check that can\'t confirm drops to Ask, its line the fix\'s', async () => {
    const world = await jobsWorld();
    world.fake.intent(() => ({tool: {verdict: 'not_asked'}}));
    const id = fabrikam(world.w);
    const {answered, paused, reply} = asking(world, {fix_jobs: 'allow'}, calling(setStatus(id, 'offer')));
    expect((await paused()).line).toBe('Set Fabrikam · Data Analyst to Offer');
    await reply(true);
    expect(fixActions(await answered)).toHaveLength(1);
    expect(statusOf(world.w, id)).toBe('offer');
  });

  test('an application a fix he applied touched shows once, as his line, not among the answer\'s cited applications', async () => {
    const world = await jobsWorld();
    const id = fabrikam(world.w);
    const woodgrove = appId(world.w, 'Woodgrove Bank', 'Application Developer');
    world.fake.answer(request => {
      const said = results(request);
      if (!said.length) return {calls: [{name: 'search_jobs', input: {query: 'fabrikam'}}, {name: 'search_jobs', input: {query: 'woodgrove'}}]};
      if (!said.some(result => result.done)) return {calls: [setStatus(id, 'offer')]};
      return {calls: [{name: 'answer', input: {found: true, text: 'Set it to Offer.', source_ids: [], application_ids: [id, woodgrove]}}]};
    });
    updateSettings(world.w.store, {alfred: {permissions: {fix_jobs: 'allow'}}});
    const out = await askAlfred(world.w.store, {question: SORT}, {endpoints: world.fake.endpoints, timeoutMs: 2000, registered: [jobsAlfred]});
    expect(out.applications.map(one => one.application_id)).toEqual([woodgrove]);
    expect(fixActions(out).map(one => one.line)).toEqual(['Set Fabrikam · Data Analyst to Offer']);
  });

  test('five fixes a question, applied and proposed counted: the sixth is refused', async () => {
    const world = await jobsWorld();
    const ids = jobsDb(world.w.store.sqlite).select().from(j.jobsApplications).all().filter(row => row.status !== 'withdrawn').slice(0, 6).map(row => row.id);
    const out = await asking(world, {fix_jobs: 'allow'}, calling(...ids.map(id => setStatus(id, 'withdrawn')))).answered;
    expect(fixActions(out)).toHaveLength(5);
    expect(results(world.fake.requests.at(-1)!)[5]).toEqual({error: 'Only 5 fixes per answer; propose the rest when the user asks again.'});
    expect(statusOf(world.w, ids[5]!)).not.toBe('withdrawn');
  });

  test('with Jobs off, the row and the tool go', async () => {
    const world = await jobsWorld();
    jobsDb(world.w.store.sqlite).update(j.jobsSettings).set({enabled: false}).run();
    const sections = (await world.c.send('GET', '/api/alfred/permissions')).body.sections as {name: string}[];
    expect(sections.map(section => section.name)).not.toContain('Jobs');
    const out = await asking(world, {fix_jobs: 'allow'}, calling(setStatus(fabrikam(world.w), 'offer'))).answered;
    expect(out.actions).toEqual([]);
    expect(results(world.fake.requests.at(-1)!)[0]).toEqual({error: 'There\'s no tool called propose_fix.'});
  });
});

describe('an applied fix does what Jobs\' route does', () => {
  /** The seed's Needs you items linked to emails still in the mail, and the ids each action takes. */
  function inputs(w: World): Record<string, Record<string, unknown>> {
    const db = jobsDb(w.store.sqlite);
    const mail = w.store.db.select({id: t.messages.id}).from(t.messages).limit(2).all().map(row => row.id);
    const items = db.select().from(j.jobsNeedsYou).where(isNull(j.jobsNeedsYou.resolvedAt)).all().filter(item => !item.fromHistory);
    const item = (company: string) => items.find(one => one.company === company)!;
    db.update(j.jobsNeedsYou).set({messageId: mail[0]!}).where(eq(j.jobsNeedsYou.id, item('Humongous Insurance').id)).run();
    db.update(j.jobsNeedsYou).set({messageId: mail[1]!}).where(eq(j.jobsNeedsYou.id, item('Wide World Importers').id)).run();
    const claims = appId(w, 'Humongous Insurance', 'Software Engineer II, Claims');
    const java = appId(w, 'Humongous Insurance', 'Software Engineer II (Java)');
    const event = db.select().from(j.jobsEvents).where(eq(j.jobsEvents.applicationId, java)).get()!;
    const lucerne = item('Lucerne Publishing');
    const candidate = db.select().from(j.jobsJdCandidates).where(eq(j.jobsJdCandidates.applicationId, lucerne.applicationId!)).all()[0]!;
    return {
      merge: {action: 'merge', application_id: claims, other_application_id: java},
      assign: {action: 'assign', needs_you_id: item('Humongous Insurance').id, application_id: claims},
      track: {action: 'track', needs_you_id: item('Wide World Importers').id},
      not_a_job: {action: 'not_a_job', needs_you_id: item('Wide World Importers').id},
      move_event: {action: 'move_event', event_id: event.id, application_id: claims},
      not_about_this: {action: 'not_about_this', event_id: event.id},
      set_status: {action: 'set_status', application_id: fabrikam(w), status: 'offer'},
      pick_jd: {action: 'pick_jd', application_id: lucerne.applicationId, candidate_id: candidate.id},
      not_an_application: {action: 'not_an_application', application_id: fabrikam(w)},
    };
  }

  const context = (w: World): ToolContext => ({store: w.store, seen: new Set(), read: [], searched: [], proposals: [], registered: [jobsAlfred], applications: new Map(), fixes: []});

  test.each([
    ['merge', 'Merged '], ['assign', 'Assigned '], ['track', 'Tracked '], ['not_a_job', 'Set aside '], ['move_event', 'Moved '], ['not_about_this', 'Took '],
    ['set_status', 'Set '], ['pick_jd', 'Saved '], ['not_an_application', 'Hid '],
  ])('%s, its line then "%s…"', async (action, done) => {
    // One world applies it as Alfred does, the other through Jobs' route, from the same start.
    const alfred = world({seed: true});
    const asked = context(alfred);
    expect(runTool(asked, 'propose_fix', inputs(alfred)[action]!).error).toBe(false);
    const fix = asked.fixes![0]!;
    const route = world({seed: true});
    inputs(route);
    const c = await signedIn(route, {routes: [jobsApi(route.store)]});
    const kept = jobsAlfred.fixing!.apply(alfred.store, fix);
    expect((await c.send('POST', `/api${fix.apply.path}`, {body: fix.apply.body ?? undefined})).status).toBe(200);
    expect(jobsRows(alfred)).toBe(jobsRows(route));
    expect(jobsAlfred.fixing!.undoable(alfred.store, kept)).toBe('ready');
    // Its first words in the past, the rest as Jobs says it.
    expect(jobsAlfred.fixing!.done(fix)).toBe(`${done}${fix.line.split(' ').slice(done.trim().split(' ').length).join(' ')}`);
  });
});

describe('an applied fix\'s Undo', () => {
  /** Two fixes applied in one answer, under Always allow. */
  async function applied(world: JobsWorld, ...calls: {name: string; input: unknown}[]) {
    const out = await asking(world, {fix_jobs: 'allow'}, calling(...calls)).answered;
    return fixActions(out);
  }

  test('is Jobs\' own: everything back as it was, the line then undone, said once to the next question', async () => {
    const world = await jobsWorld();
    const claims = appId(world.w, 'Humongous Insurance', 'Software Engineer II, Claims');
    const java = appId(world.w, 'Humongous Insurance', 'Software Engineer II (Java)');
    const before = jobsRows(world.w);
    const [merge] = await applied(world, {name: 'propose_fix', input: {action: 'merge', application_id: claims, other_application_id: java}});
    expect(merge!.line).toBe('Merged Humongous Insurance · Software Engineer II (Java) into Humongous Insurance · Software Engineer II, Claims');
    expect(jobsRows(world.w)).not.toBe(before);
    const undone = await world.c.send('POST', `/api/alfred/actions/${merge!.action_id}/undo`);
    expect(undone.body).toEqual({...merge, undo: 'undone'});
    expect(jobsRows(world.w)).toBe(before);
    expect((await world.c.send('POST', `/api/alfred/actions/${merge!.action_id}/undo`)).body.error.code).toBe('not_undoable');
    const row = world.w.store.db.select().from(t.alfredActions).where(eq(t.alfredActions.id, merge!.action_id)).get()!;
    world.fake.answer(() => ({calls: [{name: 'answer', input: {found: true, text: 'Okay.', source_ids: []}}]}));
    await askAlfred(world.w.store, {question: 'thanks', conversation_id: row.conversationId}, {endpoints: world.fake.endpoints, timeoutMs: 2000, registered: [jobsAlfred]});
    expect(JSON.stringify(world.fake.requests.at(-1)!.body.messages.at(-1))).toContain('The user pressed Undo on what you did: merged Humongous Insurance');
  });

  test('two fixes on one application leave it on the later only; the later undone, the earlier has it back', async () => {
    const world = await jobsWorld();
    const id = fabrikam(world.w);
    const [first, second] = await applied(world, setStatus(id, 'offer'), setStatus(id, 'rejected'));
    expect([(await read(world, first!.action_id)).undo, (await read(world, second!.action_id)).undo]).toEqual(['changed', 'ready']);
    expect((await world.c.send('POST', `/api/alfred/actions/${first!.action_id}/undo`)).status).toBe(409);
    await world.c.send('POST', `/api/alfred/actions/${second!.action_id}/undo`);
    expect(statusOf(world.w, id)).toBe('offer');
    expect((await read(world, first!.action_id)).undo).toBe('ready');
  });

  test('two fixes on different applications each keep theirs', async () => {
    const world = await jobsWorld();
    const [first, second] = await applied(world, setStatus(fabrikam(world.w), 'offer'), setStatus(appId(world.w, 'Woodgrove Bank', 'Application Developer'), 'rejected'));
    expect([(await read(world, first!.action_id)).undo, (await read(world, second!.action_id)).undo]).toEqual(['ready', 'ready']);
  });

  test('ends with the user\'s own later correction on its application, an email come to it, or a day', async () => {
    const world = await jobsWorld();
    const id = fabrikam(world.w);
    const woodgrove = appId(world.w, 'Woodgrove Bank', 'Application Developer');
    const contoso = jobsDb(world.w.store.sqlite).select().from(j.jobsApplications).all().find(row => row.id !== id && row.id !== woodgrove && row.status !== 'withdrawn')!.id;
    const [mine, emailed, aged] = await applied(world, setStatus(id, 'offer'), setStatus(woodgrove, 'rejected'), setStatus(contoso, 'withdrawn'));
    // Jobs' own route, as its page sends it.
    await world.c.send('POST', `/api/jobs/applications/${id}/pin`, {body: {pinned: true}});
    expect((await read(world, mine!.action_id)).undo).toBe('changed');
    // An email the reader filed under it since.
    const event = jobsDb(world.w.store.sqlite).select().from(j.jobsEvents).where(eq(j.jobsEvents.applicationId, woodgrove)).get()!;
    const {id: _, ...copy} = event;
    jobsDb(world.w.store.sqlite).insert(j.jobsEvents).values({...copy, messageId: null}).run();
    expect((await read(world, emailed!.action_id)).undo).toBe('changed');
    expect((await read(world, aged!.action_id)).undo).toBe('ready');
    world.w.advance(KEEP_MS);
    expect((await read(world, aged!.action_id)).undo).toBe('changed');
    expect((await world.c.send('POST', `/api/alfred/actions/${aged!.action_id}/undo`)).body.error.message).toBe('It has changed since, so it can no longer be undone.');
  });
});
