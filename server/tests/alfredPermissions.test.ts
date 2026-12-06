// Settings › Alfred › Permissions on the server, with the model faked at the HTTP boundary
// (tests/fakeModels.ts): the default settings give exactly today's tools and prompt; each row denied
// takes its tools and its part of the prompt out, and names it as off; a denied tool he calls anyway
// is refused unrun; a check-in's run honours Deny; Help me write's tools never change; and the page's
// rows come from GET /api/alfred/permissions.
import {DEFAULT_SETTINGS} from '@setpoint/shared';
import type {Settings} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {ALFRED_PERMISSIONS, permitsOf} from '../src/alfred/permissions.ts';
import {alfredSystem, alfredTools} from '../src/alfred/prompt.ts';
import {updateSettings} from '../src/settings.ts';
import {setSecret} from '../src/secrets/store.ts';
import type {FakeRequest} from './fakeModels.ts';
import {FAKE_KEYS, fakeModels} from './fakeModels.ts';
import {answer, pageWorld, runDue, setUp} from './alfredWorld.ts';
import {ask, signedIn, world} from './helpers.ts';

const TODAY = '2026-10-07';
const ZONE = 'America/Los_Angeles';
const names = (tools: {name: string}[]) => tools.map(tool => tool.name);
const denying = (...ids: string[]): Settings => ({...DEFAULT_SETTINGS, alfred: {...DEFAULT_SETTINGS.alfred, permissions: Object.fromEntries(ids.map(id => [id, 'deny']))}});
const toolsOf = (request: FakeRequest) => names(request.body.tools as {name: string}[]);

/** Today's tools, in order: his reads, the proposals, drafts, the check-in, then answer. */
const TODAYS_TOOLS = ['search_mail', 'get_email', 'read_attachment', 'list_items', 'search_calendar', 'propose_item', 'propose_change', 'complete_task', 'delete_item', 'mark_conversation', 'draft_email', 'revise_draft', 'write_body', 'set_check_in', 'answer'];

describe('the default settings', () => {
  test('give exactly today\'s tools and prompt, with no line naming anything off', () => {
    const permits = permitsOf(DEFAULT_SETTINGS);
    expect(permits.off).toEqual([]);
    expect(names(alfredTools([], false, permits))).toEqual(TODAYS_TOOLS);
    expect(alfredTools([], false, permits)).toEqual(alfredTools());
    expect(alfredTools([], true, permits)).toEqual(alfredTools([], true));
    expect(alfredSystem(TODAY, ZONE, [], [], null, permits)).toBe(alfredSystem(TODAY, ZONE));
    expect(alfredSystem(TODAY, ZONE)).not.toContain('Turned off in Settings');
  });
});

describe('a row denied', () => {
  // Each row, the words its part of the prompt starts with, and the words naming it as off.
  const rows: [id: string, part: string, off: string][] = [
    ['read_mail', 'Searching: search_mail', 'searching and reading their mail'],
    ['read_attachments', 'can be read with read_attachment', 'reading PDF attachments'],
    ['read_calendar', 'The calendar: search_calendar', 'reading their calendar and tasks'],
    ['write_drafts', 'Drafts: call draft_email', 'writing drafts'],
    ['set_check_ins', 'Check-ins: call set_check_in', 'setting check-ins'],
  ];
  test.each(rows)('%s: its tools and its part of the prompt go, every other row\'s stay, and the prompt names it as off', (id, part, off) => {
    const row = ALFRED_PERMISSIONS.find(one => one.id === id)!;
    const permits = permitsOf(denying(id));
    expect(permits.off.map(one => one.id)).toEqual([id]);
    expect(names(alfredTools([], false, permits))).toEqual(TODAYS_TOOLS.filter(name => !row.tools.includes(name)));
    const system = alfredSystem(TODAY, ZONE, [], [], null, permits);
    expect(alfredSystem(TODAY, ZONE)).toContain(part);
    expect(system).not.toContain(part);
    expect(system).toContain(`Turned off in Settings › Alfred now: ${off}.`);
  });

  test('every row denied leaves only the actions and answer, and names each as off', () => {
    const permits = permitsOf(denying(...ALFRED_PERMISSIONS.map(row => row.id)));
    expect(names(alfredTools([], false, permits))).toEqual(['propose_item', 'propose_change', 'complete_task', 'delete_item', 'mark_conversation', 'answer']);
    expect(alfredSystem(TODAY, ZONE, [], [], null, permits)).toContain('Turned off in Settings › Alfred now: searching and reading their mail, reading PDF attachments, reading their calendar and tasks, writing drafts and setting check-ins.');
  });

  test('a question offers the model none of its tools, and one he calls anyway is refused unrun', async () => {
    const {w, c, fake} = await pageWorld();
    updateSettings(w.store, {alfred: {permissions: {read_mail: 'deny'}}});
    fake.answer(request => (request.body.messages.length === 1
      ? {calls: [{name: 'search_mail', input: {query: 'parkside'}}]}
      : answer({text: 'Searching your mail is turned off in Settings › Alfred.', name: 'Lease'})));
    const out = await ask(c, {question: 'When must I sign the lease renewal?'});
    expect(out.status).toBe(200);
    const [first, second] = fake.requests;
    expect(toolsOf(first!)).not.toContain('search_mail');
    expect(toolsOf(first!)).not.toContain('get_email');
    expect(first!.system).toContain('Turned off in Settings › Alfred now: searching and reading their mail.');
    expect(JSON.stringify(second!.body.messages.at(-1))).toContain('search_mail is turned off in Settings › Alfred.');
    // Nothing ran, so no step shows.
    expect(out.body.trail).toEqual([]);
  });

  test('a check-in\'s run honours it too', async () => {
    const {w, fake, worker} = await pageWorld();
    updateSettings(w.store, {alfred: {permissions: {read_mail: 'deny', read_calendar: 'deny'}}});
    setUp(w, null, 0);
    fake.answer(() => answer({text: 'I can’t check: mail is turned off.'}));
    await runDue(w, worker);
    expect(fake.requests).toHaveLength(1);
    expect(toolsOf(fake.requests[0]!)).toEqual(['read_attachment', 'propose_item', 'propose_change', 'complete_task', 'delete_item', 'answer']);
  });
});

test('Help me write\'s tools are the same whatever the rows say', async () => {
  const fake = await fakeModels();
  const w = world({seed: true});
  setSecret(w.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
  updateSettings(w.store, {alfred: {permissions: Object.fromEntries(ALFRED_PERMISSIONS.map(row => [row.id, 'deny']))}});
  const api = await signedIn(w, {drafting: {endpoints: fake.endpoints, timeoutMs: 2000}});
  const draft = (await api.send('POST', '/api/mail/drafts', {body: {kind: 'reply', message_id: 55}})).body;
  fake.answer(() => ({calls: [{name: 'write_draft', input: {text: 'Hi Theo,\n\n4 PM works.\n'}}]}));
  expect((await api.send('POST', `/api/mail/drafts/${draft.id}/write`, {body: {prompt: 'say 4 works', body: []}})).status).toBe(200);
  expect(toolsOf(fake.requests[0]!)).toEqual(['search_mail', 'get_email', 'list_items', 'write_draft']);
  expect(fake.requests[0]!.system).not.toContain('Turned off');
});

test('GET /api/alfred/permissions: his own rows in Mail, Calendar and tasks, and Alfred, reading Always allow and acting Deny by default, with Always allow, Ask and Deny', async () => {
  const {c} = await pageWorld();
  const out = (await c.send('GET', '/api/alfred/permissions')).body;
  expect(out.sections.map((section: {name: string; rows: {name: string}[]}) => [section.name, section.rows.map(row => row.name)])).toEqual([
    ['Mail', ['Search and read mail', 'Read PDF attachments', 'Mark done', 'Mark read or unread', 'Pin', 'Snooze', 'Trash']],
    ['Calendar and tasks', ['Read the calendar and tasks', 'Create events and tasks', 'Change events and tasks', 'Complete tasks', 'Delete events and tasks']],
    ['Alfred', ['Write drafts', 'Set check-ins']],
  ]);
  expect(out.sections[0].rows[0]).toEqual({id: 'read_mail', name: 'Search and read mail', description: expect.stringContaining('Without it he can answer very little'), default: 'allow', states: ['allow', 'ask', 'deny']});
  expect(out.sections[1].rows.slice(1).map((row: {id: string; default: string; states: string[]}) => [row.id, row.default, row.states])).toEqual([
    ['create_items', 'deny', ['allow', 'ask', 'deny']], ['change_items', 'deny', ['allow', 'ask', 'deny']],
    // A delete can't be brought back: its row offers Ask and Deny only.
    ['complete_items', 'deny', ['allow', 'ask', 'deny']], ['delete_items', 'deny', ['ask', 'deny']],
  ]);
});

test('the setting takes Always allow, Ask and Deny, and refuses any other state', async () => {
  const {c} = await pageWorld();
  expect((await c.send('PATCH', '/api/settings', {body: {alfred: {permissions: {read_mail: 'sometimes'}}}})).status).toBe(400);
  expect((await c.send('PATCH', '/api/settings', {body: {alfred: {permissions: {read_mail: 'ask', read_calendar: 'deny'}}}})).body.alfred).toEqual({archive_after_days: 30, permissions: {read_mail: 'ask', read_calendar: 'deny'}});
});
