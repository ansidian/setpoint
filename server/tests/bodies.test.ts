// Rebuilding the text of emails the old cap cut (src/triage/bodies.ts): what it lists, what applying
// writes, and which emails triage sorts again, with the model faked at the HTTP boundary.
import {eq} from 'drizzle-orm';
import {expect, test, vi} from 'vitest';
import {bodyOf} from '../src/db/bodies.ts';
import * as t from '../src/db/schema.ts';
import {textFromHtml} from '../src/providers/mime.ts';
import {setSecret} from '../src/secrets/store.ts';
import {isoNow} from '../src/store.ts';
import {upsertMessages} from '../src/sync/mailMirror.ts';
import type {FetchedMessage} from '../src/sync/mailMirror.ts';
import {rebuildBodies} from '../src/triage/bodies.ts';
import {createAfterRule} from '../src/triage/afterSorting.ts';
import {createRule} from '../src/triage/learning.ts';
import {FAKE_KEYS, fakeModels} from './fakeModels.ts';
import {triageWorld} from './triageWorld.ts';

vi.setConfig({testTimeout: 30_000});

type Fields = Partial<typeof t.messages.$inferInsert>;

const link = (at: number) => `https://click.tailspintoys.example/${at}/${'a1b2c3d4'.repeat(30)}`;
const items = Array.from({length: 120}, (_, at) => at + 1);
const HTML = `${items.map(at => `<p><a href="${link(at)}">Kite ${at}</a></p>`).join('')}<p>The last word. Unsubscribe</p>`;
/** Text as the old cap left it: 20,000 characters, links and all, and "…". */
const oldCut = (text: string) => `${text.slice(0, 20_000)}…`;
const CUT = oldCut(items.map(at => `Kite ${at} [${link(at)}]`).join('\n\n'));
const LONG = 'Kites for every wind. '.repeat(1000);
const OTHER: Fields = {lane: 'fyi', kind: 'other', type: 'newsletter', organisation: 'Tailspin Toys', summary: 'Kites', triageSource: 'cheap_model', triagedAt: '2026-10-01T16:00:00.000Z'};

async function setup({key = true} = {}) {
  const fake = await fakeModels();
  fake.answer(() => ({tool: {
    lane: 'noise', kind: null, organisation: 'Tailspin', via: null, type: 'newsletter', key_date: null, summary: 'Kites on sale', security: null, protected_class: null, confidence: 0.95,
  }}));
  const world = triageWorld(fake.endpoints);
  if (key) setSecret(world.store, 'anthropic_api_key', FAKE_KEYS.anthropic);
  const add = (fetched: Partial<FetchedMessage>, sorted: Fields = OTHER, backfill = false) => {
    const id = upsertMessages(world.store, world.accountId('Personal'), [world.fetched({
      fromName: 'Tailspin Toys', fromAddress: 'news@tailspintoys.example', subject: 'Kites are here', bodyText: CUT, bodyHtml: HTML, ...fetched,
    })], {backfill}).inserted[0]!;
    world.store.db.delete(t.jobs).where(eq(t.jobs.messageId, id)).run();
    world.store.db.update(t.messages).set({triageRuleId: null, ...sorted}).where(eq(t.messages.id, id)).run();
    return id;
  };
  const textOf = (id: number) => bodyOf(world.store.db, id).bodyText;
  return {fake, world, add, textOf};
}

test('lists each email the old cap cut, changing nothing and asking no model', async () => {
  const {fake, world, add, textOf} = await setup();
  const promo = add({});
  const money = add({subject: 'Your order'}, {...OTHER, kind: 'money'});
  const noHtml = add({subject: 'Too large', bodyHtml: null});
  add({subject: 'Short', bodyText: 'A short one…'});
  add({subject: 'Whole', bodyText: 'x'.repeat(20_001)});
  // Characters outside the basic plane count as they did when the cap cut them.
  const emoji = add({subject: 'Emoji', bodyText: oldCut(`🪁 ${CUT}`)});
  const before = [promo, money, noHtml, emoji].map(id => [world.message(id), textOf(id)]);

  const from = {fromName: 'Tailspin Toys', fromAddress: 'news@tailspintoys.example', lane: 'fyi'};
  expect(rebuildBodies(world.store, {apply: false})).toEqual([
    {id: promo, subject: 'Kites are here', ...from, kind: 'other', text: 'rebuild', sortAgain: true},
    {id: money, subject: 'Your order', ...from, kind: 'money', text: 'rebuild', sortAgain: false},
    {id: noHtml, subject: 'Too large', ...from, kind: 'other', text: 'cant_rebuild', sortAgain: false},
    {id: emoji, subject: 'Emoji', ...from, kind: 'other', text: 'rebuild', sortAgain: true},
  ]);
  expect([promo, money, noHtml, emoji].map(id => [world.message(id), textOf(id)])).toEqual(before);
  await world.drain();
  expect(fake.requests).toHaveLength(0);
});

test('applied, it rebuilds the text and triage sorts again only what sat in FYI · Other, whole; a second run finds nothing', async () => {
  const {fake, world, add, textOf} = await setup();
  const promo = add({});
  const money = add({subject: 'Your order'}, {...OTHER, kind: 'money'});
  const noHtml = add({subject: 'Too large', bodyHtml: null});
  const [moneyWas, noHtmlWas] = [world.message(money), world.message(noHtml)];
  rebuildBodies(world.store, {apply: true});
  await world.drain();

  for (const id of [promo, money]) {
    expect(textOf(id)).toContain(`Kite 120\n[${link(120)}]`);
    expect(textOf(id).endsWith('The last word. Unsubscribe')).toBe(true);
    // Search finds what was cut.
    expect(world.message(id).searchBody).toContain('The last word.');
  }
  expect(fake.requests).toHaveLength(1);
  expect(fake.requests[0]!.input).toContain('Kite 120\ntailspintoys\n\nThe last word. Unsubscribe');
  expect(world.message(promo)).toMatchObject({lane: 'noise', kind: null, organisation: 'Tailspin', summary: 'Kites on sale', triageSource: 'cheap_model'});
  expect(world.message(money)).toEqual({...moneyWas, searchBody: world.message(money).searchBody});
  expect([world.message(noHtml), textOf(noHtml)]).toEqual([noHtmlWas, CUT]);

  expect(rebuildBodies(world.store, {apply: true}).map(email => [email.id, email.text])).toEqual([[noHtml, 'cant_rebuild']]);
  await world.drain();
  expect(fake.requests).toHaveLength(1);
});

test('sorting again changes only triage\'s own fields: no rule marks it read or trashes it, and the day\'s count leaves it out', async () => {
  const {world, add} = await setup();
  world.at('2026-10-01T00:00:00.000Z');
  createRule(world.store, {match: {from_domains: ['fabrikam.example']}, lane: 'noise', kind: null, enabled: true, mark_read: true, trash: 'now'});
  createAfterRule(world.store, {lane: 'noise', kind: null, enabled: true, mark_read: true, trash: '1h'});
  world.at('2026-10-07T16:30:00.000Z');
  const state = {unread: true, doneAt: '2026-10-07T16:10:00.000Z', openedBeforeDone: false, pinnedAt: '2026-10-07T16:05:00.000Z', snoozedUntil: '2026-10-09T16:00:00.000Z'};
  const ruled = add({fromAddress: 'news@fabrikam.example'}, {...OTHER, ...state});
  const plain = add({}, {...OTHER, unread: true});
  rebuildBodies(world.store, {apply: true});
  await world.drain();
  expect(world.message(ruled)).toMatchObject({...state, lane: 'noise', triageSource: 'rule', trashedAt: null, trashDueAt: null, triagedAt: OTHER.triagedAt});
  expect(world.message(plain)).toMatchObject({lane: 'noise', unread: true, trashedAt: null, trashDueAt: null, triagedAt: OTHER.triagedAt});
  expect(world.store.db.select().from(t.commands).all().filter(row => [ruled, plain].includes(row.targetId))).toEqual([]);
  expect(world.store.db.select().from(t.afterRuleHits).all().filter(row => [ruled, plain].includes(row.messageId))).toEqual([]);
});

test('backfilled history is sorted again as history: no model, never Attention, and what the history model read stays', async () => {
  const {fake, world, add} = await setup();
  const read: Fields = {...OTHER, triageSource: 'history', extractedAt: '2026-10-02T16:00:00.000Z', keyDate: '2026-11-01', via: 'Greenhouse'};
  const promo = add({}, read, true);
  createRule(world.store, {match: {from_domains: ['fabrikam.example']}, lane: 'attention', kind: null, enabled: true, mark_read: false, trash: 'never'});
  const ruled = add({fromAddress: 'news@fabrikam.example'}, read, true);
  rebuildBodies(world.store, {apply: true});
  // Its "Unsubscribe" was past the cut.
  expect(world.message(promo)).toMatchObject({lane: 'noise', kind: null, triageSource: 'history', summary: 'Kites', organisation: 'Tailspin Toys', via: 'Greenhouse', keyDate: '2026-11-01', extractedAt: read.extractedAt});
  expect(world.message(ruled)).toMatchObject({lane: 'fyi', triageSource: 'rule', summary: 'Kites'});
  await world.drain();
  expect(fake.requests).toHaveLength(0);
});

test('text still past the cap is as it was: sorted again only when a rule\'s Noise had become FYI, and then once', async () => {
  const {fake, world, add, textOf} = await setup();
  const bodyHtml = `<p>${LONG}</p>`;
  const long = {bodyText: textFromHtml(bodyHtml), bodyHtml};
  expect(long.bodyText).toHaveLength(20_001);
  const model = add({...long, subject: 'Kites'});
  const ruled = add({...long, subject: 'Kites: 40% off'}, {...OTHER, triageSource: 'rule'});
  const states = () => rebuildBodies(world.store, {apply: false}).map(email => [email.id, email.text, email.sortAgain]);
  expect(states()).toEqual([[model, 'unchanged', false], [ruled, 'unchanged', true]]);
  rebuildBodies(world.store, {apply: true});
  await world.drain();
  expect(textOf(model)).toBe(long.bodyText);
  expect(world.message(model).lane).toBe('fyi');
  expect(world.message(ruled).lane).toBe('noise');
  expect(fake.requests).toHaveLength(1);
  expect(states()).toEqual([[model, 'unchanged', false], [ruled, 'unchanged', false]]);
});

test('HTML that says much less than the text (a list\'s footer beside it) isn\'t the text\'s source, so the text stays', async () => {
  const {world, add, textOf} = await setup();
  const id = add({bodyText: oldCut(LONG), bodyHtml: '<p>You get this as a member of the kite list.</p>'});
  expect(rebuildBodies(world.store, {apply: true})).toMatchObject([{id, text: 'cant_rebuild', sortAgain: false}]);
  expect(textOf(id)).toBe(oldCut(LONG));
});

test('with no model to sort them, applying is refused and nothing changes, so none is left Unsorted', async () => {
  const {world, add, textOf} = await setup({key: false});
  const id = add({});
  expect(rebuildBodies(world.store, {apply: false})).toMatchObject([{id, sortAgain: true}]);
  expect(() => rebuildBodies(world.store, {apply: true})).toThrow('add an Anthropic key');
  expect([world.message(id).lane, textOf(id)]).toEqual(['fyi', CUT]);
  expect(world.message(id).triagedAt! < isoNow(world.store)).toBe(true);
});
