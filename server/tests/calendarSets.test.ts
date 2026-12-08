// Calendar sets over the API: kept in the order made, refused by the modal's own rules with the
// field each is about, picked in one change that sets every checkbox at once (and put back the same
// way), while one is lit, where new tasks and Alfred's proposals go, and the set Home Assistant's
// zone picks.
import type {CalendarOut, CalendarSetOut, ShownOut, TodoistProjectOut} from '@setpoint/shared';
import {eq} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {calendarFor, proposeFromWords} from '../src/alfred/proposals.ts';
import {issueHaToken} from '../src/auth/haToken.ts';
import {litSetNow} from '../src/calendarSets.ts';
import * as t from '../src/db/schema.ts';
import {updateSettings} from '../src/settings.ts';
import {liveEvents, signedIn, world} from './helpers.ts';

async function setup() {
  const w = world({seed: true});
  const owner = await signedIn(w);
  const calendars = (await owner.send('GET', '/api/calendars')).body as CalendarOut[];
  const projects = (await owner.send('GET', '/api/todoist/projects')).body as TodoistProjectOut[];
  const google = calendars.filter(one => one.provider === 'google' && one.listed && one.writable);
  const todoist = calendars.find(one => one.provider === 'todoist')!;
  const make = (body: Record<string, unknown>) => owner.send('POST', '/api/calendar-sets', {body: {hidden_calendars: [], hidden_projects: [], calendar_id: null, project: null, zone: null, ...body}});
  const shown = async () => ({
    calendars: ((await owner.send('GET', '/api/calendars')).body as CalendarOut[]).map(one => [one.id, one.visible]),
    projects: ((await owner.send('GET', '/api/todoist/projects')).body as TodoistProjectOut[]).map(one => [one.id, one.visible]),
  });
  return {w, owner, calendars, projects, google, todoist, make, shown};
}

describe('keeping sets', () => {
  test('made in order, edited whole, deleted, and put back in its place by its Undo', async () => {
    const {owner, google, make} = await setup();
    const work = (await make({name: 'Work', hidden_calendars: [google[1]!.id]})).body as CalendarSetOut;
    const home = (await make({name: ' Home ', zone: 'Home'})).body as CalendarSetOut;
    expect(home).toMatchObject({name: 'Home', zone: 'Home'});
    const list = async () => ((await owner.send('GET', '/api/calendar-sets')).body as CalendarSetOut[]).map(one => one.name);
    expect(await list()).toEqual(['Work', 'Home']);

    const edited = await owner.send('PATCH', `/api/calendar-sets/${work.id}`, {body: {name: 'Office', hidden_calendars: [], hidden_projects: [], calendar_id: google[0]!.id, project: null, zone: null}});
    expect(edited.body).toMatchObject({name: 'Office', calendar_id: google[0]!.id, position: work.position});

    expect((await owner.send('DELETE', `/api/calendar-sets/${work.id}`)).status).toBe(204);
    expect(await list()).toEqual(['Home']);
    expect((await owner.send('DELETE', `/api/calendar-sets/${work.id}`)).status).toBe(404);
    // Undo sends it back with its position.
    expect((await make({name: 'Office', position: work.position})).status).toBe(201);
    expect(await list()).toEqual(['Office', 'Home']);
  });

  test.each([
    ['a taken name, in any case', (_s: Awaited<ReturnType<typeof setup>>) => ({name: 'WORK'}), 'name', 'WORK is already a calendar set'],
    ['nothing shown', (s: Awaited<ReturnType<typeof setup>>) => ({name: 'Gym', hidden_calendars: s.calendars.filter(one => one.listed).map(one => one.id), hidden_projects: s.projects.map(one => one.id)}), 'show', 'Show at least one'],
    ['a zone another set turns on at', (_s: Awaited<ReturnType<typeof setup>>) => ({name: 'Gym', zone: 'office'}), 'zone', 'Work already turns on at office'],
    ['a hidden calendar as the default', (s: Awaited<ReturnType<typeof setup>>) => ({name: 'Gym', hidden_calendars: [s.google[0]!.id], calendar_id: s.google[0]!.id}), 'calendar', 'New events go to a calendar it shows'],
  ])('refused: %s', async (_name, body, field, message) => {
    const s = await setup();
    await s.make({name: 'Work', zone: 'Office'});
    const got = await s.make(body(s));
    expect(got.status).toBe(400);
    expect(got.body).toMatchObject({error: {message, details: {field}}});
  });

  test('an edit may keep its own name and zone', async () => {
    const {owner, make} = await setup();
    const work = (await make({name: 'Work', zone: 'Office'})).body as CalendarSetOut;
    const got = await owner.send('PATCH', `/api/calendar-sets/${work.id}`, {body: {name: 'work', hidden_calendars: [], hidden_projects: [], calendar_id: null, project: null, zone: 'Office'}});
    expect(got.status).toBe(200);
  });
});

describe('picking a set', () => {
  test('sets every checkbox at once, leaves a calendar not listed alone, and keeps Todoist\'s own calendar on; PUT puts back what was', async () => {
    const {w, owner, google, projects, todoist, make, shown} = await setup();
    // A calendar switched off in Settings, hidden: picking a set leaves it so.
    const unlisted = google.at(-1)!;
    await owner.send('PATCH', `/api/calendars/${unlisted.id}`, {body: {listed: false, visible: false}});
    w.store.db.update(t.calendars).set({visible: false}).where(eq(t.calendars.id, todoist.id)).run();
    const before = await shown();

    const work = (await make({name: 'Work', hidden_calendars: [google[0]!.id], hidden_projects: [projects[0]!.id]})).body as CalendarSetOut;
    const got = await owner.send('POST', `/api/calendar-sets/${work.id}/apply`);
    expect(got.status).toBe(200);
    const answer = got.body as ShownOut;
    const visible = new Map(answer.calendars.map(one => [one.id, one.visible]));
    expect(visible.get(google[0]!.id)).toBe(false);
    expect(google.slice(1, -1).every(one => visible.get(one.id))).toBe(true);
    expect(visible.get(unlisted.id)).toBe(false);
    expect(visible.get(todoist.id)).toBe(true);
    expect(answer.projects.map(one => one.visible)).toEqual(projects.map((_, at) => at !== 0));
    expect(litSetNow(w.store)?.name).toBe('Work');

    // A tweak: no set lit.
    await owner.send('PATCH', `/api/calendars/${google[0]!.id}`, {body: {visible: true}});
    expect(litSetNow(w.store)).toBeNull();

    // Put back, all at once.
    const hiddenBefore = {
      hidden_calendars: before.calendars.filter(([id, on]) => !on && id !== unlisted.id && id !== todoist.id).map(([id]) => id),
      hidden_projects: before.projects.filter(([, on]) => !on).map(([id]) => id),
    };
    expect((await owner.send('PUT', '/api/calendars/shown', {body: hiddenBefore})).status).toBe(200);
    const after = await shown();
    expect(after.projects).toEqual(before.projects);
    expect(after.calendars.filter(([id]) => id !== todoist.id)).toEqual(before.calendars.filter(([id]) => id !== todoist.id));
    expect((await owner.send('POST', '/api/calendar-sets/999/apply')).status).toBe(404);
  });
});

describe('while a set is lit, new items go where it says', () => {
  test('a task with no project takes the lit set\'s, then Settings\', and none lit takes Settings\'', async () => {
    const {w, owner, projects, todoist, make} = await setup();
    const [first, second] = projects.filter(one => !one.inbox);
    updateSettings(w.store, {todoist: {default_project: first!.name}});
    const work = (await make({name: 'Work', project: second!.name})).body as CalendarSetOut;
    const task = async (title: string) => {
      const got = await owner.send('POST', '/api/items', {body: {kind: 'task', calendar_id: todoist.id, title, all_day: false, starts_at: null, ends_at: null, start_date: null, end_date: null, due_date: null, due_at: null, recurrence: null, place: null, attendees: [], project: null, labels: [], repeat: null, description: null}});
      expect(got.status).toBeLessThan(300);
      return w.store.db.select().from(t.items).all().find(row => row.title === title)!.project;
    };
    await owner.send('POST', `/api/calendar-sets/${work.id}/apply`);
    expect(await task('With the set lit')).toBe(second!.name);
    await owner.send('PATCH', `/api/todoist/projects/${second!.id}`, {body: {visible: false}});
    expect(litSetNow(w.store)).toBeNull();
    expect(await task('With none lit')).toBe(first!.name);
  });

  test('Alfred\'s proposals: where similar items live first, then the lit set\'s, then Settings\' or the first shown', async () => {
    const {w, owner, google, projects, make} = await setup();
    const unlikely = 'Qwzx flurb';
    const before = calendarFor(w.store, unlikely);
    const target = google.find(one => one.id !== before)!;
    const project = projects.find(one => !one.inbox)!;
    updateSettings(w.store, {todoist: {default_project: null}});
    // It hides the calendar Alfred would take otherwise, so it isn't lit until picked.
    const work = (await make({name: 'Work', hidden_calendars: [before!], calendar_id: target.id, project: project.name})).body as CalendarSetOut;
    expect(litSetNow(w.store)).toBeNull();
    expect(calendarFor(w.store, unlikely)).toBe(before);
    expect(proposeFromWords(w.store, 'task', {title: unlikely, date: null, start: null, end: null, place: null}).item.project).toBeNull();
    await owner.send('POST', `/api/calendar-sets/${work.id}/apply`);
    expect(litSetNow(w.store)?.name).toBe('Work');
    expect(calendarFor(w.store, unlikely)).toBe(target.id);
    expect(proposeFromWords(w.store, 'task', {title: unlikely, date: null, start: null, end: null, place: null}).item.project).toBe(project.name);
  });
});

describe('a zone change picks its set', () => {
  const ZONES = [{name: 'Home', lat: 40.7128, lng: -74.006}, {name: 'Office', lat: 40.7306, lng: -73.9866}, {name: 'Gym', lat: 40.7411, lng: -73.9897}];

  async function zoned() {
    const s = await setup();
    const {token} = issueHaToken(s.w.store);
    const push = async (zone: string | null) => {
      const got = await s.owner.send('POST', '/api/presence', {body: {zone, zones: ZONES}, headers: {authorization: `Bearer ${token}`}});
      expect(got.status).toBe(204);
    };
    // Work turns on at the office (spelled as the list once was), Home at home; the gym has none.
    await s.make({name: 'Work', hidden_calendars: [s.google[0]!.id], zone: 'office'});
    await s.make({name: 'Home', hidden_projects: [s.projects[0]!.id], zone: 'Home'});
    const lit = () => litSetNow(s.w.store)?.name ?? null;
    const sent = () => liveEvents(s.w).filter(event => event.type === 'items' && event.calendars.length > 0).length;
    return {...s, push, lit, sent};
  }

  test('entering a zone applies its set, as the menu would, with the live event an open page refreshes on', async () => {
    const {push, lit, sent} = await zoned();
    expect(lit()).toBeNull();
    await push('Office');
    expect(lit()).toBe('Work');
    expect(sent()).toBe(1);
    await push('Home');
    expect(lit()).toBe('Home');
    expect(sent()).toBe(2);
  });

  test.each([
    ['leaving every zone', null],
    ['entering a zone no set turns on at', 'Gym'],
    ['the same zone again, in another case', 'OFFICE'],
  ])('%s changes nothing', async (_name, zone) => {
    const {push, lit, sent, shown} = await zoned();
    await push('Office');
    const before = await shown();
    await push(zone);
    expect(await shown()).toEqual(before);
    expect(lit()).toBe('Work');
    expect(sent()).toBe(1);
  });

  test('a set already lit sends nothing', async () => {
    const {owner, w, push, lit, sent} = await zoned();
    const work = (await owner.send('GET', '/api/calendar-sets')).body as CalendarSetOut[];
    await owner.send('POST', `/api/calendar-sets/${work.find(one => one.name === 'Work')!.id}/apply`);
    const events = liveEvents(w).length;
    await push('Office');
    expect(lit()).toBe('Work');
    expect(sent()).toBe(1);
    expect(liveEvents(w).length).toBe(events);
  });

  test('a hand tweak holds through a repeat push, and the next real change replaces it', async () => {
    const {owner, google, push, lit, shown} = await zoned();
    await push('Office');
    await owner.send('PATCH', `/api/calendars/${google[0]!.id}`, {body: {visible: true}});
    expect(lit()).toBeNull();
    const tweaked = await shown();
    await push('office');
    expect(await shown()).toEqual(tweaked);
    // Out of every zone, then back: a real change, so Work comes back over the tweak.
    await push(null);
    expect(await shown()).toEqual(tweaked);
    await push('Office');
    expect(lit()).toBe('Work');
  });
});
