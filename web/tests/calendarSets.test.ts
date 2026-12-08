// Calendar sets' pure rules as tables (shared/src/api/calendarSets.ts): which set is lit, what
// picking one ticks, the modal's rules, and the order new items' defaults are taken in.
import type {CalendarSetOut, ShownCalendarIn, ShownProjectIn} from '@setpoint/shared';
import {calendarSetProblem, hiddenNow, litSet, setCalendar, setProject, shownBySet, shownEntries} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';

const cal = (id: number, visible = true, fields: Partial<ShownCalendarIn> = {}): ShownCalendarIn => ({id, provider: 'google', listed: true, visible, ...fields});
const todoist = (visible = true, listed = true): ShownCalendarIn => ({id: 9, provider: 'todoist', listed, visible});
const project = (id: string, visible = true): ShownProjectIn => ({id, visible});
const set = (id: number, hiddenCalendars: number[], hiddenProjects: string[] = [], fields: Partial<CalendarSetOut> = {}): CalendarSetOut => ({
  id, name: `Set ${id}`, hidden_calendars: hiddenCalendars, hidden_projects: hiddenProjects, calendar_id: null, project: null, zone: null, position: id, ...fields,
});

describe('the menu\'s checkboxes', () => {
  test.each([
    ['listed calendars, in order', [cal(1), cal(2, false)], undefined, [{kind: 'calendar', id: 1, visible: true}, {kind: 'calendar', id: 2, visible: false}]],
    ['a calendar not listed is none', [cal(1), cal(2, true, {listed: false})], undefined, [{kind: 'calendar', id: 1, visible: true}]],
    ['Todoist\'s projects stand in for its calendar', [cal(1), todoist()], [project('p1'), project('p2', false)],
      [{kind: 'calendar', id: 1, visible: true}, {kind: 'project', id: 'p1', visible: true}, {kind: 'project', id: 'p2', visible: false}]],
    ['Todoist with no projects yet is its calendar', [todoist(false)], [], [{kind: 'calendar', id: 9, visible: false}]],
    ['Todoist not listed: neither it nor its projects', [cal(1), todoist(true, false)], [project('p1')], [{kind: 'calendar', id: 1, visible: true}]],
  ])('%s', (_name, calendars, projects, entries) => {
    expect(shownEntries(calendars, projects)).toEqual(entries);
  });
});

describe('the set lit', () => {
  const work = set(1, [2], ['p2']);
  const home = set(2, [1]);
  test.each([
    ['what shows matches it exactly', [cal(1), cal(2, false), todoist()], [project('p1'), project('p2', false)], work],
    ['a tweak: one more shown', [cal(1), cal(2), todoist()], [project('p1'), project('p2', false)], null],
    ['a tweak: a project shown', [cal(1), cal(2, false), todoist()], [project('p1'), project('p2')], null],
    ['another set matches', [cal(1, false), cal(2), todoist()], [project('p1'), project('p2')], home],
    ['a calendar not listed doesn\'t count, whatever its checkbox', [cal(1), cal(2, false), cal(3, false, {listed: false}), todoist()], [project('p1'), project('p2', false)], work],
    ['a calendar added later shows in the set, and shown it still matches', [cal(1), cal(2, false), cal(4), todoist()], [project('p1'), project('p2', false)], work],
    ['a calendar added later hidden: no match', [cal(1), cal(2, false), cal(4, false), todoist()], [project('p1'), project('p2', false)], null],
    ['a project added later shows in the set', [cal(1), cal(2, false), todoist()], [project('p1'), project('p2', false), project('p3')], work],
    ['an id a set names that\'s gone doesn\'t count', [cal(1), todoist()], [project('p1')], set(3, [7], ['gone'])],
    ['before the calendars come, none', undefined, undefined, null],
  ])('%s', (_name, calendars, projects, lit) => {
    const sets = lit && lit.id === 3 ? [lit] : [work, home];
    expect(litSet(sets, calendars, projects)).toEqual(lit);
  });

  test('two sets that match alike: the first made is lit', () => {
    const first = set(1, [2]);
    const twin = set(2, [2]);
    expect(litSet([first, twin], [cal(1), cal(2, false)], undefined)).toBe(first);
  });

  test('with no sets, none', () => {
    expect(litSet([], [cal(1)], undefined)).toBeNull();
  });
});

describe('picking a set', () => {
  test('ticks every checkbox unless the set hides it, and what shows then matches it', () => {
    const calendars = [cal(1, false), cal(2), todoist()];
    const projects = [project('p1', false), project('p2')];
    const work = set(1, [2], ['p2']);
    const ticked = shownBySet(work, shownEntries(calendars, projects));
    expect(ticked).toEqual([{kind: 'calendar', id: 1, visible: true}, {kind: 'calendar', id: 2, visible: false}, {kind: 'project', id: 'p1', visible: true}, {kind: 'project', id: 'p2', visible: false}]);
    expect(hiddenNow(ticked)).toEqual({hidden_calendars: [2], hidden_projects: ['p2']});
  });

  test('its Undo puts back the ticks there were', () => {
    const entries = shownEntries([cal(1, false), cal(2)], [project('p1')]);
    const before = hiddenNow(entries);
    expect(shownBySet(before, entries)).toEqual(entries);
  });
});

describe('the modal\'s rules', () => {
  const entries = shownEntries([cal(1), cal(2), todoist()], [project('p1'), project('p2')]);
  const projects = [{id: 'p1', name: 'Home'}, {id: 'p2', name: 'School'}];
  const others = [{name: 'Work', zone: 'Office'}];
  const input = {name: 'Gym', hidden_calendars: [] as number[], hidden_projects: [] as string[], calendar_id: null, project: null, zone: null};
  test.each([
    ['all well', {}, null],
    ['no name', {name: '  '}, {field: 'name', message: 'Please enter a name for the Calendar Set.'}],
    ['a name taken, in any case', {name: 'work'}, {field: 'name', message: 'work is already a calendar set'}],
    ['nothing shown', {hidden_calendars: [1, 2], hidden_projects: ['p1', 'p2']}, {field: 'show', message: 'Show at least one'}],
    ['one project is enough', {hidden_calendars: [1, 2], hidden_projects: ['p1']}, null],
    ['a calendar it hides as the default', {hidden_calendars: [1], calendar_id: 1}, {field: 'calendar', message: 'New events go to a calendar it shows'}],
    ['a calendar it shows as the default', {calendar_id: 2}, null],
    ['a project it hides as the default', {hidden_projects: ['p2'], project: 'School'}, {field: 'project', message: 'New tasks go to a project it shows'}],
    ['a zone another set turns on at, in any case', {zone: 'office'}, {field: 'zone', message: 'Work already turns on at office'}],
    ['a zone of its own', {zone: 'Gym'}, null],
  ])('%s', (_name, change, problem) => {
    expect(calendarSetProblem({...input, ...change}, {others, entries, projects})).toEqual(problem);
  });
});

describe('new items\' defaults: the lit set, then Settings, then the fallback', () => {
  const writable = [{id: 1}, {id: 2}];
  test.each([
    ['no set lit: the fallback', null, 1],
    ['a lit set with As in Settings: the fallback', {calendar_id: null}, 1],
    ['a lit set\'s calendar', {calendar_id: 2}, 2],
    ['a lit set\'s calendar no longer writable or gone: the fallback', {calendar_id: 5}, 1],
  ])('calendar: %s', (_name, lit, calendar) => {
    expect(setCalendar(lit, writable, 1)).toBe(calendar);
  });

  const projects = [{name: 'Inbox', inbox: true}, {name: 'Home', inbox: false}, {name: 'School', inbox: false}];
  test.each([
    ['no set lit, Settings\' default', null, 'Home', 'Home'],
    ['no set lit, no default: the Inbox', null, null, 'Inbox'],
    ['a lit set\'s project first', {project: 'School'}, 'Home', 'School'],
    ['a lit set with As in Settings: Settings\'', {project: null}, 'Home', 'Home'],
    ['a lit set\'s project renamed or gone: Settings\'', {project: 'Garden'}, 'Home', 'Home'],
    ['Settings\' gone too: the Inbox', {project: 'Garden'}, 'Gone', 'Inbox'],
  ])('project: %s', (_name, lit, settings, chosen) => {
    expect(setProject(lit, projects, settings)).toBe(chosen);
  });

  test('project: no projects yet, none', () => {
    expect(setProject({project: 'Home'}, [], 'Home')).toBeNull();
  });
});
