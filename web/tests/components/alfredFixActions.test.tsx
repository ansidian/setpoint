// A Jobs fix Alfred applied himself, as a line under his answer: the fix's line in the past with
// Undo, which sends Alfred's undo and then says Undone; once a later change has ended it, the line says
// it can no longer be undone and offers no Undo; Undo refused because something changed meanwhile
// says why and the line reads itself again. A stopped answer's trail names the fix as its line does.
// The server is faked at fetch: the action as it stands and its undo.
import type {AnswerFixActionOut, AnswerOut} from '@setpoint/shared';
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {AnswerCard} from '../../src/app/search/AnswerCard.tsx';
import type {Alfred} from '../../src/app/search/state.ts';

const MERGED = 'Merged Woodgrove Bank · Developer into Woodgrove Bank · App Developer';
const SET = 'Set Fabrikam · Data Analyst to Offer';

const fix = (fields: Partial<AnswerFixActionOut>): AnswerFixActionOut => ({action_id: 1, kind: 'fix', line: MERGED, undo: 'ready', ...fields});

const turn = (fields: Partial<AnswerOut>): AnswerOut => ({
  conversation_id: 1, turn_id: 1, at: SEED_NOW, question: 'merge the two Woodgrove ones', answer: 'Merged the two Woodgrove applications.', emphasis: [],
  sources: [], items: [], applications: [], searched: [], proposals: [], fixes: [], trail: [], stopped: false, ...fields,
});

const alfredWith = (turns: AnswerOut[]): Alfred => ({
  open: true, turns, waiting: null, step: null, trail: [], error: null, failed: null, start: vi.fn(), ask: vi.fn(), close: vi.fn(),
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});

// The fixes as the server has them now, by id; an undo of one that changed meanwhile is refused.
let stored = new Map<number, AnswerFixActionOut>();
let changedMeanwhile = new Set<number>();
let sent: string[] = [];
beforeEach(() => {
  stored = new Map();
  changedMeanwhile = new Set();
  sent = [];
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.href);
    const path = url.pathname.replace(/^\/api/, '');
    if ((init?.method ?? 'GET') !== 'GET') sent.push(path);
    const id = /^\/alfred\/actions\/(\d+)/.exec(path);
    if (id) {
      const now = stored.get(Number(id[1]))!;
      if (!path.endsWith('/undo')) return json(now);
      if (changedMeanwhile.has(now.action_id)) {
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
afterEach(() => vi.restoreAllMocks());

async function card(actions: AnswerFixActionOut[], fields: Partial<AnswerOut> = {}) {
  for (const one of actions) stored.set(one.action_id, one);
  await render(
    <div className="app" style={{position: 'relative', width: 900, height: 700}}>
      <div style={{width: 560}}><AnswerCard alfred={alfredWith([turn({actions, ...fields})])} scoped={false} openId={null} accounts={new Map()} now={Date.parse(SEED_NOW)} timeZone={SEED_TIME_ZONE} onOpen={vi.fn()} /></div>
    </div>,
  );
}

const line = (name: string) => page.getByRole('group', {name});

test('an applied fix is its line in the past with Undo, and Undo sends Alfred\'s undo and then says Undone', async () => {
  await card([fix({}), fix({action_id: 2, line: SET})]);
  await expect.element(line(MERGED).getByRole('button', {name: 'Undo'})).toBeVisible();
  await userEvent.click(line(MERGED).getByRole('button', {name: 'Undo'}));
  await expect.element(line(MERGED).getByText('Undone')).toBeVisible();
  expect(line(MERGED).getByRole('button', {name: 'Undo'}).query()).toBeNull();
  expect(sent).toEqual(['/alfred/actions/1/undo']);
  // The other fix keeps its own.
  await expect.element(line(SET).getByRole('button', {name: 'Undo'})).toBeVisible();
});

test('once a later change has ended it, the line says it can no longer be undone and offers no Undo', async () => {
  await card([fix({undo: 'changed'})]);
  await expect.element(line(MERGED).getByText('Can no longer be undone')).toBeVisible();
  expect(line(MERGED).getByRole('button', {name: 'Undo'}).query()).toBeNull();
});

test('an Undo refused because it changed meanwhile says why, and the line then says it can no longer be undone', async () => {
  changedMeanwhile.add(1);
  await card([fix({})]);
  await userEvent.click(line(MERGED).getByRole('button', {name: 'Undo'}));
  await expect.element(line(MERGED).getByRole('alert')).toHaveTextContent('It has changed since, so it can no longer be undone.');
  await expect.element(line(MERGED).getByText('Can no longer be undone')).toBeVisible();
  expect(line(MERGED).getByRole('button', {name: 'Undo'}).query()).toBeNull();
});

test('a stopped answer\'s trail names the fix he applied as its line does', async () => {
  await card([fix({})], {stopped: true, answer: null, trail: [{tool: 'list_needs_you'}, {tool: 'acted', kind: 'fix', line: MERGED}]});
  await expect.element(page.getByText('Read Needs you')).toBeVisible();
  expect([...document.querySelectorAll('.trail .done-step')].map(step => step.textContent)).toEqual(['Read Needs you', MERGED]);
  await expect.element(line(MERGED)).toBeVisible();
});
