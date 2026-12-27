// The month grid's and the day agenda's rules as tables: weeks and months,
// scrolling, which items fit before "+N", chip times and spans, past items, the agenda with its
// now-line, the mini-month, and where the "+N" popover hangs.
import {EVENT_COLOR_ID_COLOURS} from '@setpoint/shared';
import type {CalendarOut, ItemOut} from '@setpoint/shared';
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {
  addMonths, agenda, calendarGroups, calendarLabel, chipTime, daysRange, dayCounts, dayHead, dayMarks, dayOfWeek, dayTitle, fitDay, FIRST_WEEK, glideStart, gridDays, hangFrom, withSlot, hiddenOn, isPast, monthEdges, isWeekend, itemDays, itemKey,
  itemShown, itemsByDay, listDays, miniMonth, monthAtScroll, monthTopRow, monthWeeks, playsDone, rangePick, rowsInView, subtaskDue, tasksHeading, timeRange, weatherOf, weekday, weekIndex, weekOutOfView,
} from '../src/logic/calendar.ts';

const now = Date.parse(SEED_NOW);
const zone = SEED_TIME_ZONE;
const ROW = 176;

let nextId = 1;
function item(fields: Partial<ItemOut>): ItemOut {
  const id = nextId++;
  return {
    key: String(id), id, calendar_id: 1, kind: 'event', title: 'Item', time_zone: zone, recurring: false, recurrence: null, occurrence_start: null,
    place: null, address: null, attendees: [], reminders: [], leave_reminder: false, leave_buffer: null, project: null, done: false, done_at: null, can_reopen: false, command: null,
    all_day: false, starts_at: null, ends_at: null, start_date: null, end_date: null, due_date: null, due_at: null, read_only: false, birthday: false, due_string: null, time_to_leave: null, push: null, colour: null, labels: [], repeat: null, link: null, transparency: 'opaque', description: null, subtasks: [], parent_id: null, ...fields,
  };
}
// Pacific daylight time in October: 7 AM is 14:00Z.
const at = (date: string, time: string) => new Date(Date.parse(`${date}T${time}:00-07:00`)).toISOString();
const event = (title: string, date: string, start: string, end: string, fields: Partial<ItemOut> = {}) => item({title, starts_at: at(date, start), ends_at: at(date, end), ...fields});
const task = (title: string, due: string, fields: Partial<ItemOut> = {}) => item({kind: 'task', title, all_day: true, due_date: due, calendar_id: 4, ...fields});
/** A timed event from one day into another. */
const span = (title: string, from: [string, string], to: [string, string], fields: Partial<ItemOut> = {}) => item({title, starts_at: at(...from), ends_at: at(...to), ...fields});

const calendars: CalendarOut[] = [
  {id: 1, provider: 'google', account_id: 2, name: 'Personal', colour: 'blueberry', position: 0, visible: true, listed: true, writable: true, event_colours: [...EVENT_COLOR_ID_COLOURS], command: null},
  {id: 2, provider: 'google', account_id: 2, name: 'Classes', colour: 'peacock', position: 1, visible: true, listed: true, writable: true, event_colours: [...EVENT_COLOR_ID_COLOURS], command: null},
  {id: 4, provider: 'todoist', account_id: null, name: 'Todoist', colour: null, position: 3, visible: true, listed: true, writable: true, event_colours: [], command: null},
];

describe('the mini month\'s marks', () => {
  const day = '2026-10-07';
  const holiday = item({title: 'Holiday', all_day: true, start_date: day, end_date: '2026-10-08'});
  const birthday = item({title: 'Sam', all_day: true, start_date: day, end_date: '2026-10-08', birthday: true, read_only: true});
  const gym = event('Gym', day, '07:00', '08:00');
  const lunch = event('Lunch', day, '12:00', '13:00');
  const dinner = event('Dinner', day, '19:00', '20:00');
  const early = task('Early', day, {due_at: at(day, '06:00')});
  const rent = task('Rent', day);
  const done = task('Done', day, {done: true});
  test.each([
    ['nothing', [], []],
    ['events, a birthday as a cake', [gym, birthday, holiday], ['Holiday event', 'Sam birthday', 'Gym event']],
    ['tasks after the events, even one earlier in the day, the done ones last', [early, gym, done, rent], ['Gym event', 'Early task', 'Rent task', 'Done task']],
    ['events take the four first', [early, rent, gym, lunch, dinner, holiday], ['Holiday event', 'Gym event', 'Lunch event', 'Dinner event']],
    ['what the events leave goes to tasks', [rent, done, early, gym, dinner, lunch], ['Gym event', 'Lunch event', 'Dinner event', 'Early task']],
  ])('%s', (_, items, marks) => {
    const list = itemsByDay(items, {calendars}, zone).get(day) ?? [];
    expect(dayMarks(list).map(one => `${one.item.title} ${one.mark}`)).toEqual(marks);
  });
});

describe('weeks and months', () => {
  test.each([
    ['2026-10-04', 0], ['2026-10-05', 1], ['2026-10-07', 3], ['2026-10-10', 6], ['2026-10-11', 0], ['2026-11-01', 0],
  ])('%s is weekday %i (Sunday 0)', (date, day) => expect(weekday(date)).toBe(day));

  test('a week index and its days agree', () => {
    const week = weekIndex('2026-10-07');
    expect([dayOfWeek(week, 0), dayOfWeek(week, 6)]).toEqual(['2026-10-04', '2026-10-10']);
    expect(weekIndex('2026-10-04')).toBe(week);
    expect(weekIndex('2026-10-03')).toBe(week - 1);
  });

  test.each([
    ['2026-10', 1, '2026-11'], ['2026-12', 1, '2027-01'], ['2026-01', -1, '2025-12'], ['2026-10', -10, '2025-12'], ['2026-10', 0, '2026-10'],
  ])('%s %+i → %s', (month, delta, expected) => expect(addMonths(month, delta)).toBe(expected));

  test.each([
    ['October 2026: Sep 27 – Oct 31, five rows', '2026-10', 5, '2026-09-27', '2026-10-31'],
    ['August 2026 starts on a Saturday: six rows', '2026-08', 6, '2026-07-26', '2026-09-05'],
    ['November 2026 starts on a Sunday: no days before it', '2026-11', 5, '2026-11-01', '2026-12-05'],
    ['February 2015 fills four rows exactly', '2015-02', 4, '2015-02-01', '2015-02-28'],
  ])('%s', (_name, month, rows, first, last) => {
    const weeks = monthWeeks(month);
    expect([weeks.length, weeks[0]![0], weeks.at(-1)![6]]).toEqual([rows, first, last]);
  });
});

describe('scrolling through months', () => {
  const top = (month: string) => monthTopRow(month) * ROW;
  // The target's grid is 964 px: five rows and a part. Its middle is 482 px down.
  const GRID = 964;
  test.each([
    ['paged to October: the row of Oct 1 at the top', top('2026-10'), GRID, '2026-10'],
    ['paged to November: Nov 1 – 7 at the top reads November', top('2026-11'), GRID, '2026-11'],
    ['a row further: still November', top('2026-11') + ROW, GRID, '2026-11'],
    ['October nudged up 242 px: Sep 20 – 26 and a sliver above at the top, October\'s rows fill the rest', top('2026-10') - 242, GRID, '2026-10'],
    ['October nudged up a whole row: Sep 20 – 26 at the top', top('2026-10') - ROW, GRID, '2026-10'],
    ['Oct 4 – 10 at the middle: October', top('2026-10') + ROW - GRID / 2, GRID, '2026-10'],
    ['a pixel more and Sep 27 – Oct 3 is at the middle: September (it\'s mostly September)', top('2026-10') + ROW - GRID / 2 - 1, GRID, '2026-09'],
    ['scrolling down, Oct 25 – 31 at the middle is October', top('2026-11') - GRID / 2 - 1, GRID, '2026-10'],
    ['Nov 1 – 7 reaches the middle: November', top('2026-11') - GRID / 2, GRID, '2026-11'],
    ['a grid under two rows tall paged to October still reads it: a row down, not Sep 27 – Oct 3', top('2026-10'), 300, '2026-10'],
    ['the very top', 0, GRID, '2000-01'],
  ])('%s', (_name, scrollTop, height, month) => expect(monthAtScroll(scrollTop, height, ROW)).toBe(month));

  test('the top row of a month holds its 1st', () => {
    expect(dayOfWeek(FIRST_WEEK + monthTopRow('2026-10'), 4)).toBe('2026-10-01');
    expect(dayOfWeek(FIRST_WEEK + monthTopRow('2026-11'), 0)).toBe('2026-11-01');
  });

  test.each([
    ['the target\'s grid (964 px) at October: five rows and a part, two more each side', top('2026-10'), 964, [monthTopRow('2026-10') - 2, monthTopRow('2026-10') + 7]],
    ['at the very top nothing before row 0', 0, 964, [0, 7]],
    ['mid-row', top('2026-10') + 100, 964, [monthTopRow('2026-10') - 2, monthTopRow('2026-10') + 8]],
  ])('%s', (_name, scrollTop, height, [first, last]) => expect(rowsInView(scrollTop, height, ROW)).toEqual({first, last}));
});

describe('whether showing a day moves the grid', () => {
  // The grid scrolled to row 10, 600 px tall: rows 10 to 12 whole, then row 13's top 72 px.
  const at = 10 * ROW;
  test.each([
    ['a week in view stays', 11 * ROW, false],
    ['the half-shown bottom row stays', 13 * ROW, false],
    ['the row cut off above stays', 9 * ROW + 1, false],
    ['the row just past the bottom moves it', at + 600, true],
    ['the row just above the top moves it', 9 * ROW, true],
    ['a week months away moves it', 40 * ROW, true],
  ] as const)('%s', (_name, weekTop, moves) => expect(weekOutOfView(weekTop, at, 600, ROW)).toBe(moves));
});

describe('paging glides', () => {
  const top = (month: string) => monthTopRow(month) * ROW;
  test.each([
    ['N from October: from where the grid is', top('2026-10'), top('2026-11'), top('2026-10')],
    ['P from October, up', top('2026-10'), top('2026-09'), top('2026-10')],
    ['exactly ten rows down still glides the whole way', top('2026-10'), top('2026-10') + 10 * ROW, top('2026-10')],
    ['eleven rows down jumps to five rows short, above it', top('2026-10'), top('2026-10') + 11 * ROW, top('2026-10') + 6 * ROW],
    ['Today from a year ahead: five rows below October, so it comes down from there', top('2027-10'), top('2026-10'), top('2026-10') + 5 * ROW],
    ['Today from a year back: five rows above October', top('2025-10'), top('2026-10'), top('2026-10') - 5 * ROW],
    ['nowhere to go', top('2026-10'), top('2026-10'), top('2026-10')],
  ])('%s', (_name, from, to, start) => expect(glideStart(from, to, ROW)).toBe(start));
});

describe('a day cell', () => {
  test.each([
    ['2026-10-07', '7', false], ['2026-10-01', 'Oct 1', true],
  ])('%s heads as %s', (date, label, monthStart) => expect(dayHead(date)).toEqual({label, monthStart}));

  test.each([['2026-10-10', true], ['2026-10-11', true], ['2026-10-09', false], ['2026-10-12', false]])('%s weekend: %s', (date, weekend) => expect(isWeekend(date)).toBe(weekend));

  test.each([
    ['six fit a 176 px row exactly', 6, 176, {shown: 6, more: 0}],
    ['seven: five and "+2"', 7, 176, {shown: 5, more: 2}],
    ['a shorter row fits fewer', 4, 120, {shown: 2, more: 2}],
  ])('%s', (_name, count, row, expected) => expect(fitDay(count, row)).toEqual(expected));
});

describe('items on days', () => {
  test('a timed event its start\'s day, an all-day event each day, a task its due day', () => {
    expect(itemDays(event('Late show', '2026-10-09', '23:00', '23:59'), zone)).toEqual(['2026-10-09']);
    expect(itemDays(item({all_day: true, start_date: '2026-10-09', end_date: '2026-10-12'}), zone)).toEqual(['2026-10-09', '2026-10-10', '2026-10-11']);
    expect(itemDays(task('Pay rent', '2026-10-07'), zone)).toEqual(['2026-10-07']);
  });

  // The lists' days, and the mini month's, which follow the month grid's bars (24 hours or more).
  test.each<[string, ItemOut, string[], string[]]>([
    ['10 PM – 2 AM', span('Red-eye', ['2026-10-09', '22:00'], ['2026-10-10', '02:00']), ['09', '10'], ['09']],
    ['23 hours, 1 PM – 12 PM', span('Shift', ['2026-10-09', '13:00'], ['2026-10-10', '12:00']), ['09', '10'], ['09']],
    ['24 hours, 9 AM – 9 AM', span('On call', ['2026-10-09', '09:00'], ['2026-10-10', '09:00']), ['09', '10'], ['09', '10']],
    ['Fri 6 PM – Mon 10 AM', span('Trip', ['2026-10-09', '18:00'], ['2026-10-12', '10:00']), ['09', '10', '11', '12'], ['09', '10', '11', '12']],
    ['a trip ending at midnight', span('Trip', ['2026-10-09', '18:00'], ['2026-10-12', '00:00']), ['09', '10', '11'], ['09', '10', '11']],
    ['11 PM – 12 AM, ending at midnight', span('Late show', ['2026-10-09', '23:00'], ['2026-10-10', '00:00']), ['09'], ['09']],
    ['no length, at midnight', span('Reset', ['2026-10-09', '00:00'], ['2026-10-09', '00:00']), ['09'], ['09']],
    ['three days, all day', item({all_day: true, start_date: '2026-10-09', end_date: '2026-10-12'}), ['09', '10', '11'], ['09', '10', '11']],
    ['a task', task('Pay rent', '2026-10-09'), ['09'], ['09']],
  ])('%s: the days a list and the mini month show it on', (_name, one, list, grid) => {
    const days = (dates: string[]) => dates.map(date => date.slice(8));
    expect([days(listDays(one, zone)), days(gridDays(one, zone))]).toEqual([list, grid]);
  });

  test('a longer event\'s first day goes by its start, its middle day with the all-day events, its last and an overnight\'s second first among the timed', () => {
    const items = [
      span('Trip', ['2026-10-09', '18:00'], ['2026-10-11', '10:00']), span('Red-eye', ['2026-10-10', '22:00'], ['2026-10-11', '02:00']),
      item({title: 'Fair', all_day: true, start_date: '2026-10-10', end_date: '2026-10-11'}),
      event('Dinner', '2026-10-09', '19:00', '21:00'),
      ...['2026-10-09', '2026-10-10', '2026-10-11'].flatMap(date => [event('Midnight run', date, '00:00', '00:30'), task('Rent', date)]),
    ];
    const byDay = itemsByDay(items, {calendars}, zone, undefined, listDays);
    expect(['2026-10-09', '2026-10-10', '2026-10-11'].map(date => byDay.get(date)!.map(one => one.title))).toEqual([
      ['Midnight run', 'Trip', 'Dinner', 'Rent'], ['Fair', 'Trip', 'Midnight run', 'Red-eye', 'Rent'], ['Red-eye', 'Trip', 'Midnight run', 'Rent'],
    ]);
  });

  test('within a day: all-day events, then events by time, then tasks; calendars toggled off are left out', () => {
    const items = [
      task('Pay rent', '2026-10-07'), task('CS 101 lab report', '2026-10-07'),
      event('Dentist', '2026-10-07', '14:30', '15:30'), event('Gym', '2026-10-07', '07:00', '08:00'),
      item({title: 'Fall break', all_day: true, start_date: '2026-10-07', end_date: '2026-10-08'}),
      event('Lecture', '2026-10-07', '18:00', '19:15', {calendar_id: 2}),
    ];
    const titles = (cals: CalendarOut[]) => itemsByDay(items, {calendars: cals}, zone).get('2026-10-07')!.map(one => one.title);
    expect(titles(calendars)).toEqual(['Fall break', 'Gym', 'Dentist', 'Lecture', 'CS 101 lab report', 'Pay rent']);
    expect(titles(calendars.map(cal => (cal.name === 'Personal' || cal.name === 'Todoist' ? {...cal, visible: false} : cal)))).toEqual(['Lecture']);
    // Switched off in Settings › Calendar, its items go whatever its checkbox says.
    expect(titles(calendars.map(cal => (cal.name === 'Classes' ? {...cal, listed: false} : cal)))).toEqual(['Fall break', 'Gym', 'Dentist', 'CS 101 lab report', 'Pay rent']);
  });

  // What the calendars toggled off hide on a day. An empty day can then say so rather than "No events".
  test.each<[string, string[], string, number]>([
    ['every calendar on', [], '2026-10-07', 0],
    ['Personal and Todoist off: Gym, Dentist and two tasks', ['Personal', 'Todoist'], '2026-10-07', 4],
    ['every calendar off', ['Personal', 'Classes', 'Todoist'], '2026-10-07', 5],
    ['Classes off: the lecture alone', ['Classes'], '2026-10-07', 1],
    ['an all-day event hidden on each of its days', ['Personal'], '2026-10-09', 1],
    ['a timed event hidden on the day it runs into', ['Personal'], '2026-10-12', 1],
    ['a day with nothing on it', ['Personal', 'Classes', 'Todoist'], '2026-10-20', 0],
    ['Classes not listed: Show all wouldn\'t bring it back, so it doesn\'t count', ['-Classes'], '2026-10-07', 0],
  ])('hidden: %s', (_name, off, date, count) => {
    const items = [
      task('Pay rent', '2026-10-07'), task('CS 101 lab report', '2026-10-07'),
      event('Dentist', '2026-10-07', '14:30', '15:30'), event('Gym', '2026-10-07', '07:00', '08:00'),
      event('Lecture', '2026-10-07', '18:00', '19:15', {calendar_id: 2}),
      item({title: 'Fall break', all_day: true, start_date: '2026-10-08', end_date: '2026-10-10'}),
      span('Red-eye', ['2026-10-11', '22:00'], ['2026-10-12', '02:00']),
    ];
    // Loaded twice (two months' ranges), Gym still counts once.
    const loaded = [...items, {...items[3]!}];
    expect(hiddenOn(date, loaded, {calendars: calendars.map(cal => (off.includes(`-${cal.name}`) ? {...cal, visible: false, listed: false} : off.includes(cal.name) ? {...cal, visible: false} : cal))}, zone)).toBe(count);
  });

  // Whether Calendar draws an item, by its calendar and, for a task, its Todoist project.
  const projects = [
    {name: 'Inbox', inbox: true, visible: true}, {name: 'Home', inbox: false, visible: true},
    {name: 'School', inbox: false, visible: true}, {name: 'Errands', inbox: false, visible: true}, {name: 'Errands', inbox: false, visible: true},
  ];
  test.each<[string, {calendars?: string[]; projects?: string[]; loaded?: false}, Partial<ItemOut>, boolean]>([
    ['everything on', {}, {kind: 'task', calendar_id: 4, project: 'Home'}, true],
    ['its calendar off', {calendars: ['Todoist']}, {kind: 'task', calendar_id: 4, project: 'Home'}, false],
    ['an event of a calendar off', {calendars: ['Personal']}, {calendar_id: 1}, false],
    ['its project off', {projects: ['Home']}, {kind: 'task', calendar_id: 4, project: 'Home'}, false],
    ['another project off', {projects: ['School']}, {kind: 'task', calendar_id: 4, project: 'Home'}, true],
    ['no project, the Inbox off', {projects: ['Inbox']}, {kind: 'task', calendar_id: 4, project: null}, false],
    ['no project, the Inbox on', {projects: ['Home']}, {kind: 'task', calendar_id: 4, project: null}, true],
    ['a project the list doesn\'t know', {projects: ['Home', 'Inbox']}, {kind: 'task', calendar_id: 4, project: 'Someday'}, true],
    ['an event is never a project\'s', {projects: ['Inbox']}, {calendar_id: 1, project: null}, true],
    ['a name listed twice, one of them off', {projects: ['Errands#0']}, {kind: 'task', calendar_id: 4, project: 'Errands'}, true],
    ['a name listed twice, both off', {projects: ['Errands#0', 'Errands#1']}, {kind: 'task', calendar_id: 4, project: 'Errands'}, false],
    ['the projects not come yet', {loaded: false}, {kind: 'task', calendar_id: 4, project: 'Home'}, true],
  ])('shown: %s', (_name, off, fields, shown) => {
    const offCalendars = calendars.map(cal => (off.calendars?.includes(cal.name) ? {...cal, visible: false} : cal));
    let errands = 0;
    const offProjects = projects.map(project => {
      const name = project.name === 'Errands' ? `Errands#${errands++}` : project.name;
      return off.projects?.includes(name) ? {...project, visible: false} : project;
    });
    expect(itemShown({calendars: offCalendars, projects: off.loaded === false ? undefined : offProjects})(item(fields))).toBe(shown);
  });

  // What hidden projects hide on a day, counted with the calendars', so an empty day says so.
  test.each<[string, string[], boolean, number]>([
    ['Home off: rent', ['Home'], true, 1],
    ['the Inbox off: the task with no project', ['Inbox'], true, 1],
    ['Home and the Inbox off, Personal off too: both tasks and Gym', ['Home', 'Inbox', 'Personal'], true, 3],
    ['Todoist not listed: its projects don\'t count', ['Home', 'Inbox'], false, 0],
  ])('hidden by project: %s', (_name, off, todoistListed, count) => {
    const items = [
      task('Pay rent', '2026-10-07', {project: 'Home'}), task('Call mum', '2026-10-07'),
      event('Gym', '2026-10-07', '07:00', '08:00'),
    ];
    const shown = {
      calendars: calendars.map(cal => (off.includes(cal.name) ? {...cal, visible: false} : cal.provider === 'todoist' && !todoistListed ? {...cal, listed: false} : cal)),
      projects: projects.map(project => (off.includes(project.name) ? {...project, visible: false} : project)),
    };
    expect(hiddenOn('2026-10-07', items, shown, zone)).toBe(count);
  });

  test('within a day, timed tasks go among the timed events by time, an event first at the same time; untimed tasks last', () => {
    const items = [
      task('Give medicine', '2026-10-07', {due_at: at('2026-10-07', '20:00')}),
      task('Heat water', '2026-10-07'),
      task('Put rice on', '2026-10-07', {due_at: at('2026-10-07', '16:00')}),
      task('Medicine at lunch', '2026-10-07', {due_at: at('2026-10-07', '08:00')}),
      event('Gym', '2026-10-07', '08:00', '09:00'),
      event('Dentist', '2026-10-07', '14:30', '15:30'),
      item({title: 'Fall break', all_day: true, start_date: '2026-10-07', end_date: '2026-10-08'}),
    ];
    expect(itemsByDay(items, {calendars}, zone).get('2026-10-07')!.map(one => one.title))
      .toEqual(['Fall break', 'Gym', 'Medicine at lunch', 'Dentist', 'Put rice on', 'Give medicine', 'Heat water']);
  });

  test.each<[string, Set<string>, string[]]>([
    ['done tasks go last, in the same order among themselves', new Set(), ['Fall break', 'Gym', 'Dentist', 'Heat water', 'Medicine at lunch', 'Give medicine', 'Pay rent']],
    ['one still playing its done moment keeps its place', new Set(['Give medicine']), ['Fall break', 'Gym', 'Dentist', 'Give medicine', 'Heat water', 'Medicine at lunch', 'Pay rent']],
  ])('within a day, %s', (_name, playing, order) => {
    const items = [
      task('Give medicine', '2026-10-07', {due_at: at('2026-10-07', '20:00'), done: true}),
      task('Heat water', '2026-10-07'),
      task('Pay rent', '2026-10-07', {done: true}),
      task('Medicine at lunch', '2026-10-07', {due_at: at('2026-10-07', '08:00'), done: true}),
      event('Gym', '2026-10-07', '08:00', '09:00'),
      event('Dentist', '2026-10-07', '14:30', '15:30'),
      item({title: 'Fall break', all_day: true, start_date: '2026-10-07', end_date: '2026-10-08'}),
    ];
    const keys = new Set(items.filter(one => playing.has(one.title)).map(one => one.key));
    expect(itemsByDay(items, {calendars}, zone, keys).get('2026-10-07')!.map(one => one.title)).toEqual(order);
  });

  test('an item loaded twice (two months\' ranges) shows once', () => {
    const gym = event('Gym', '2026-10-07', '07:00', '08:00');
    expect(itemsByDay([gym, {...gym}], {calendars}, zone).get('2026-10-07')).toHaveLength(1);
  });

  test.each([
    ['Gym this morning has ended', event('Gym', '2026-10-07', '07:00', '08:00'), true],
    ['an event under way isn\'t past', event('Standup', '2026-10-07', '09:00', '09:30'), false],
    ['Dentist this afternoon', event('Dentist', '2026-10-07', '14:30', '15:30'), false],
    ['yesterday\'s all-day event', item({all_day: true, start_date: '2026-10-06', end_date: '2026-10-07'}), true],
    ['today\'s all-day event', item({all_day: true, start_date: '2026-10-07', end_date: '2026-10-08'}), false],
    ['tasks are never past, done or overdue', task('Return library books', '2026-10-05', {done: true}), false],
  ])('%s: %s', (_name, one, past) => expect(isPast(one, now, zone)).toBe(past));

  test.each([
    ['on the hour', event('Gym', '2026-10-07', '07:00', '08:00'), '7 AM', '7:00 – 8:00 AM'],
    ['with minutes', event('Dentist', '2026-10-07', '14:30', '15:30'), '2:30 PM', '2:30 – 3:30 PM'],
    ['noon', event('Lunch with Jo', '2026-10-17', '12:30', '13:30'), '12:30 PM', '12:30 – 1:30 PM'],
    ['across noon', event('Career fair', '2026-10-15', '10:00', '14:00'), '10 AM', '10:00 AM – 2:00 PM'],
    ['all day', item({all_day: true, start_date: '2026-10-07', end_date: '2026-10-08'}), null, 'All day'],
    ['no end, its start alone', event('Call Mom', '2026-10-07', '15:00', '15:00'), '3 PM', '3:00 PM'],
  ])('%s: chip %s, span %s', (_name, one, chip, span) => {
    expect(chipTime(one, zone)).toBe(chip);
    expect(timeRange(one, zone)).toBe(span);
  });

  test.each([
    ['a timed task on the hour', task('Call the landlord', '2026-10-07', {all_day: false, due_at: at('2026-10-07', '08:00')}), '8 AM'],
    ['a timed task with minutes', task('Pay rent', '2026-10-07', {all_day: false, due_at: at('2026-10-07', '14:30')}), '2:30 PM'],
    ['an untimed task', task('Renew the library card', '2026-10-07'), null],
  ])('%s: chip %s', (_name, one, chip) => expect(chipTime(one, zone)).toBe(chip));
});

describe('the right pane', () => {
  const gym = event('Gym', '2026-10-07', '07:00', '08:00', {recurring: true});
  const dentist = event('Dentist', '2026-10-07', '14:30', '15:30', {place: 'Smile Dental'});
  const tasks = [task('CS 101 lab report', '2026-10-07', {project: 'School'}), task('Pay rent', '2026-10-07', {project: 'Home'})];

  test('board 11, Wed Oct 7 at 9:12 AM: Gym past, the now-line, Dentist in 5h, two tasks', () => {
    const day = agenda('2026-10-07', [gym, dentist, ...tasks], calendars, now, zone);
    expect(day.events.map(one => [one.when, one.item.title, one.line, one.place, one.past, one.startsIn])).toEqual([
      ['7:00 AM', 'Gym', '7:00 – 8:00 AM · Personal', null, true, null],
      // The line always names the calendar; the place has its own line.
      ['2:30 PM', 'Dentist', '2:30 – 3:30 PM · Personal', {text: 'Smile Dental', video: false}, false, 'in 5h'],
    ]);
    expect(day.nowAt).toBe(1);
    expect(day.tasks.map(one => one.title)).toEqual(['CS 101 lab report', 'Pay rent']);
  });

  // The Tasks section in the grid's order: by time, the untimed after, the done ones last.
  test('the tasks in time order, the untimed after, the done ones last', () => {
    const timed = (title: string, time: string, fields: Partial<ItemOut> = {}) => task(title, '2026-10-07', {all_day: false, due_at: at('2026-10-07', time), ...fields});
    const items = [...tasks, timed('Submit timesheet', '17:00'), timed('Call the bank', '08:00', {done: true}), timed('Pick up prescription', '12:00')];
    const day = agenda('2026-10-07', itemsByDay(items, {calendars}, zone).get('2026-10-07')!, calendars, now, zone);
    expect(day.tasks.map(one => one.title)).toEqual(['Pick up prescription', 'Submit timesheet', 'CS 101 lab report', 'Pay rent', 'Call the bank']);
  });

  test('an event at a street address: its calendar in the line, its street on the place\'s', () => {
    const lunch = event('Lunch', '2026-10-07', '12:00', '13:00', {address: '1420 Elm St, Los Angeles, CA 90026'});
    expect(agenda('2026-10-07', [lunch], calendars, now, zone).events.map(one => [one.line, one.place])).toEqual([['12:00 – 1:00 PM · Personal', {text: '1420 Elm St', video: false}]]);
  });

  // A place that's a link is a call: videocam and its host.
  test.each([
    ['a Zoom link', 'https://zoom.us/j/81234567890?pwd=abc', {text: 'zoom.us', video: true}],
    ['a Meet link', 'https://meet.google.com/abc-defg-hij', {text: 'meet.google.com', video: true}],
    ['a link typed without its scheme', 'www.example.com/standup', {text: 'example.com', video: true}],
    ['a place named with a dot in it', 'St. Mary\'s Hall', {text: 'St. Mary\'s Hall', video: false}],
  ])('%s', (_name, place, shown) => {
    expect(agenda('2026-10-07', [event('Standup', '2026-10-07', '10:00', '10:15', {place})], calendars, now, zone).events[0]!.place).toEqual(shown);
  });

  // The next event is lifted: "in 1h" before it, and under way it sits
  // under the now-line with what's left and how far in it is.
  test.each([
    ['before anything: the now-line first, Gym next', Date.parse(at('2026-10-07', '06:00')), 0, ['Gym', 'in 1h', false, null, null]],
    ['during Gym: the now-line before it, Gym under way with 30m left, halfway', Date.parse(at('2026-10-07', '07:30')), 0, ['Gym', null, true, '30m left', 0.5]],
    ['Gym\'s last seconds: still 1m left', Date.parse(at('2026-10-07', '07:59')) + 30_000, 0, ['Gym', null, true, '1m left', 59.5 / 60]],
    ['between them: after Gym, Dentist next', Date.parse(at('2026-10-07', '09:12')), 1, ['Dentist', 'in 5h', false, null, null]],
    ['during Dentist at 2:45 PM: under the line, 45m left', Date.parse(at('2026-10-07', '14:45')), 1, ['Dentist', null, true, '45m left', 0.25]],
    ['after everything: last, and no next', Date.parse(at('2026-10-07', '18:00')), 2, null],
  ])('%s', (_name, when, nowAt, next) => {
    const day = agenda('2026-10-07', [gym, dentist], calendars, when, zone);
    expect(day.nowAt).toBe(nowAt);
    const lifted = day.events.filter(one => one.next);
    expect(lifted.length <= 1 && lifted[0] ? [lifted[0].item.title, lifted[0].startsIn, lifted[0].ongoing, lifted[0].left, lifted[0].progress] : null).toEqual(next);
  });

  test('an event under way since before an earlier-starting one ended: the line sits before the first not over', () => {
    const fair = event('Career fair', '2026-10-07', '08:00', '12:00');
    const call = event('Call', '2026-10-07', '09:00', '09:30');
    const day = agenda('2026-10-07', [fair, call], calendars, Date.parse(at('2026-10-07', '10:00')), zone);
    expect([day.nowAt, day.events.map(one => [one.item.title, one.ongoing, one.left])]).toEqual([0, [['Career fair', true, '2h left'], ['Call', false, null]]]);
  });

  // Each day's time column and line.
  const overDays = (one: ItemOut) => listDays(one, zone).map(date => {
    const [row] = agenda(date, [one], calendars, now, zone).events;
    return `${row!.when} | ${row!.line}`;
  });
  test.each<[string, ItemOut, string[]]>([
    ['10 PM – 2 AM', span('Red-eye', ['2026-10-13', '22:00'], ['2026-10-14', '02:00']), ['10:00 PM | Day 1 of 2 · Tue 10 PM – Wed 2 AM · Personal', '10:00 PM | Day 2 of 2 · Tue 10 PM – Wed 2 AM · Personal']],
    ['24 hours', span('On call', ['2026-10-13', '09:00'], ['2026-10-14', '09:00']), ['9:00 AM | Day 1 of 2 · Tue 9 AM – Wed 9 AM · Personal', 'Until 9:00 AM | Day 2 of 2 · Tue 9 AM – Wed 9 AM · Personal']],
    ['Fri 6 PM – Mon 10:30 AM', span('Trip', ['2026-10-09', '18:00'], ['2026-10-12', '10:30']), [
      '6:00 PM | Day 1 of 4 · Fri 6 PM – Mon 10:30 AM · Personal', 'All day | Day 2 of 4 · Fri 6 PM – Mon 10:30 AM · Personal',
      'All day | Day 3 of 4 · Fri 6 PM – Mon 10:30 AM · Personal', 'Until 10:30 AM | Day 4 of 4 · Fri 6 PM – Mon 10:30 AM · Personal',
    ]],
    ['ending at midnight: one day, no count', span('Concert', ['2026-10-15', '20:00'], ['2026-10-16', '00:00']), ['8:00 PM | 8:00 PM – 12:00 AM · Personal']],
    ['two days, all day', item({all_day: true, start_date: '2026-10-16', end_date: '2026-10-18'}), ['All day | Day 1 of 2 · All day · Personal', 'All day | Day 2 of 2 · All day · Personal']],
    ['one day, all day: no count', item({all_day: true, start_date: '2026-10-16', end_date: '2026-10-17'}), ['All day | All day · Personal']],
  ])('over its days: %s', (_name, one, rows) => expect(overDays(one)).toEqual(rows));

  test('a week or more long, the line names dates, not weekdays', () => {
    expect(daysRange(span('Trip', ['2026-10-09', '18:00'], ['2026-10-15', '10:00']), zone)).toBe('Fri 6 PM – Thu 10 AM');
    expect(daysRange(span('Trip', ['2026-10-09', '18:00'], ['2026-10-16', '10:00']), zone)).toBe('Oct 9, 6 PM – Oct 16, 10 AM');
  });

  // Today is Oct 7: what the event carried on from before does to the now-line and the next event, beside Gym and Dentist.
  test.each<[string, ItemOut, string, number, [string, string | null] | null]>([
    ['a trip\'s middle day is an all-day event\'s: after Gym, Dentist next', span('Trip', ['2026-10-06', '18:00'], ['2026-10-08', '10:00']), '09:12', 2, ['Dentist', null]],
    ['an overnight under way leads, with what\'s left', span('Red-eye', ['2026-10-06', '22:00'], ['2026-10-07', '02:00']), '01:15', 0, ['Red-eye', '45m left']],
    ['once it ends, the line goes after it', span('Red-eye', ['2026-10-06', '22:00'], ['2026-10-07', '02:00']), '02:30', 1, ['Gym', null]],
    ['a trip\'s last day, under way', span('Trip', ['2026-10-05', '18:00'], ['2026-10-07', '10:00']), '06:00', 0, ['Trip', '4h left']],
  ])('carried on into today: %s', (_name, one, time, nowAt, next) => {
    const items = itemsByDay([gym, dentist, one], undefined, zone, undefined, listDays).get('2026-10-07')!;
    const day = agenda('2026-10-07', items, calendars, Date.parse(at('2026-10-07', time)), zone);
    const lifted = day.events.find(row => row.next);
    expect([day.nowAt, lifted ? [lifted.item.title, lifted.left] : null]).toEqual([nowAt, next]);
  });

  test('another day: no now-line, no "in"', () => {
    const day = agenda('2026-10-17', [event('Farmers market', '2026-10-17', '09:00', '10:30')], calendars, now, zone);
    expect([day.nowAt, day.events[0]!.startsIn, day.events[0]!.line]).toEqual([null, null, '9:00 – 10:30 AM · Personal']);
  });

  test.each([
    ['2026-10-07', 'Tasks · due today'], ['2026-10-08', 'Tasks · due tomorrow'], ['2026-10-06', 'Tasks · due yesterday'], ['2026-10-17', 'Tasks · due Sat'],
  ])('%s: %s', (date, heading) => expect(tasksHeading(date, '2026-10-07')).toBe(heading));

  test.each([
    ['board 11b', [...Array(6)].map(() => event('E', '2026-10-17', '09:00', '10:00')).concat(tasks), '6 events, 2 tasks'],
    ['one of each', [gym, tasks[0]!], '1 event, 1 task'],
    ['only tasks', tasks, '2 tasks'],
    ['nothing', [], 'Nothing planned'],
  ])('%s: %s', (_name, items, line) => expect(dayCounts(items)).toBe(line));

  test.each([
    [{date: '2026-10-13', condition: 'rain', high_f: 64.4, low_f: 55}, 'rainy', 'rain', 'Rain · 64° / 55°'],
  ] as const)('%o', (day, icon, tone, line) => {
    const temps = line.split(' · ')[1]!;
    // The high and the low apart, so the grid can lead with the high.
    expect(weatherOf(day)).toEqual({icon, tone, temps, high: temps.split(' / ')[0], low: temps.split(' / ')[1], line});
  });

  test('dates and keys', () => {
    expect([dayTitle('2026-10-07'), dayTitle('2026-10-17')]).toEqual(['Wed, Oct 7', 'Sat, Oct 17']);
    expect([itemKey(3, null), itemKey(1, '2026-10-07T14:00:00.000Z')]).toEqual(['3', '1@2026-10-07T14:00:00.000Z']);
  });
});

describe('month boundaries', () => {
  // October 2026 starts on a Thursday and ends on a Saturday; today is Oct 7.
  test.each([
    ['Oct 1, the first: top, its left drawn by Sep 30', '2026-10-01', {top: true, right: false, now: true}],
    ['Sep 30, the last: right, beside today\'s month', '2026-09-30', {top: false, right: true, now: true}],
    ['Oct 3, first row: top only', '2026-10-03', {top: true, right: false, now: true}],
    ['Oct 4, under Sep 27: top', '2026-10-04', {top: true, right: false, now: true}],
    ['Oct 8, under Oct 1: none', '2026-10-08', {top: false, right: false, now: false}],
    ['Sep 27, Sunday edge: none in its own row', '2026-09-27', {top: false, right: false, now: false}],
    ['Oct 31, the last on a Saturday: no right at the grid edge', '2026-10-31', {top: false, right: false, now: false}],
    ['Nov 1, Sunday under Oct 25: top', '2026-11-01', {top: true, right: false, now: true}],
    ['Nov 2, Monday under Oct 26: top', '2026-11-02', {top: true, right: false, now: true}],
    ['Nov 30, between two other months: faint right', '2026-11-30', {top: false, right: true, now: false}],
    ['Dec 1, between two other months: faint top', '2026-12-01', {top: true, right: false, now: false}],
  ])('%s', (_name, date, edges) => expect(monthEdges(date, '2026-10-07')).toEqual(edges));
});

describe('the mini-month', () => {
  const marks = (month: string, today: string, selected: string | null) => miniMonth(month, today, selected).flat()
    .filter(day => day.out || day.today || day.selected).map(day => `${day.day}${day.out ? ' out' : ''}${day.today ? ' today' : ''}${day.selected ? ' selected' : ''}`);

  test('board 11: today a disc, Sep 27–30 outside, the selected day (today) unmarked, and November\'s first week after, so six weeks', () => {
    expect(marks('2026-10', '2026-10-07', '2026-10-07')).toEqual(['27 out', '28 out', '29 out', '30 out', '7 today', '1 out', '2 out', '3 out', '4 out', '5 out', '6 out', '7 out']);
    expect(miniMonth('2026-10', '2026-10-07', null).length).toBe(6);
  });

  // Never 5 rows one month and 6 the next.
  test.each([['2026-10', 5], ['2027-01', 6], ['2026-02', 4]])('%s: its %d weeks, drawn as six', (month, own) => {
    expect(monthWeeks(month).length).toBe(own);
    expect(miniMonth(month, '2026-10-07', null).length).toBe(6);
  });

  test('board 11b: Sat 17 selected', () => {
    expect(marks('2026-10', '2026-10-07', '2026-10-17')).toContain('17 selected');
  });

  test('a range is a band from its first day to its last, the selection left unmarked', () => {
    const band = miniMonth('2026-10', '2026-10-07', '2026-10-13', {from: '2026-10-13', to: '2026-10-17'}).flat()
      .filter(day => day.inRange).map(day => `${day.day}${day.rangeStart ? ' first' : ''}${day.rangeEnd ? ' last' : ''}${day.selected ? ' selected' : ''}`);
    expect(band).toEqual(['13 first', '14', '15', '16', '17 last']);
  });

  test('board 16: the week view marks its shown week as one band, today keeping its disc, and no single day', () => {
    const week = miniMonth('2026-10', '2026-10-07', '2026-10-09', null, '2026-10-04').flat().filter(day => day.inWeek || day.selected || day.today)
      .map(day => `${day.day}${day.today ? ' today' : ''}${day.weekStart ? ' first' : ''}${day.weekEnd ? ' last' : ''}${day.selected ? ' selected' : ''}`);
    expect(week).toEqual(['4 first', '5', '6', '7 today', '8', '9', '10 last']);
  });

  test('stepped to November: today and the selection elsewhere leave no mark; December\'s first two weeks fill its six', () => {
    expect(marks('2026-11', '2026-10-07', '2026-10-17')).toEqual(['1 out', '2 out', '3 out', '4 out', '5 out', '6 out', '7 out', '8 out', '9 out', '10 out', '11 out', '12 out']);
  });
});

describe('a dragged item\'s slot', () => {
  const gym = event('Gym', '2026-10-08', '07:00', '08:00');
  const lecture = event('CS 101 lecture', '2026-10-08', '18:00', '19:30');
  const rent = task('Pay rent', '2026-10-08');
  test.each([
    ['a morning event goes first', event('Dentist', '2026-10-08', '06:30', '07:30'), ['slot:Dentist', 'Gym', 'CS 101 lecture', 'Pay rent']],
    ['an afternoon one between', event('Dentist', '2026-10-08', '14:30', '15:30'), ['Gym', 'slot:Dentist', 'CS 101 lecture', 'Pay rent']],
    ['a task after the events, by title', task('Call Mom', '2026-10-08'), ['Gym', 'CS 101 lecture', 'slot:Call Mom', 'Pay rent']],
    ['an all-day event before everything', item({title: 'Fair', all_day: true, start_date: '2026-10-08', end_date: '2026-10-09'}), ['slot:Fair', 'Gym', 'CS 101 lecture', 'Pay rent']],
  ])('%s', (_name, moved, order) => {
    expect(withSlot([gym, lecture, rent], moved).map(one => (one.key.startsWith('slot:') ? `slot:${one.title}` : one.title))).toEqual(order);
  });
  test('moved within its own day, its old place goes', () => {
    expect(withSlot([gym, lecture], {...lecture, starts_at: gym.starts_at}).map(one => one.key.startsWith('slot:'))).toEqual([true, false]);
  });
});

describe('the "+N" popover', () => {
  const grid = {left: 0, top: 0, width: 1029, height: 994};
  test.each([
    ['board 11b: under Sat 17\'s "+3", 2 px left and below', {left: 741, top: 528, width: 135, height: 18}, 280, {left: 739, top: 548}],
    ['near the right edge it stays inside', {left: 888, top: 528, width: 135, height: 18}, 280, {left: 1029 - 8 - 280, top: 548}],
    ['near the bottom it opens above', {left: 300, top: 880, width: 135, height: 18}, 280, {left: 298, top: 880 - 2 - 280}],
    ['no room either way: as low as fits', {left: 300, top: 200, width: 135, height: 18}, 800, {left: 298, top: 994 - 8 - 800}],
  ])('%s', (_name, anchor, height, expected) => expect(hangFrom(anchor, {width: 280, height}, grid)).toEqual(expected));
});

describe('picking an event\'s days in one month', () => {
  test.each([
    ['the first click starts it, one day', 'start', '2026-10-08', '2026-10-13', {from: '2026-10-13', to: '2026-10-13', done: false}],
    ['the next, on or after it, ends it', 'end', '2026-10-13', '2026-10-23', {from: '2026-10-13', to: '2026-10-23', done: true}],
    ['the same day again: one day', 'end', '2026-10-13', '2026-10-13', {from: '2026-10-13', to: '2026-10-13', done: true}],
    ['a day before the first starts it there and ends it on the first', 'end', '2026-10-13', '2026-10-06', {from: '2026-10-06', to: '2026-10-13', done: true}],
  ] as const)('%s', (_, phase, from, day, picked) => expect(rangePick(phase, from, day)).toEqual(picked));
});

describe('the done moment: a task ticked off where it\'s drawn plays it, nothing else does', () => {
  const was = (entries: [string, boolean][]) => new Map(entries);
  test.each([
    ['ticked off', was([['a', false]]), [{key: 'a', done: true}], ['a']],
    ['reopened', was([['a', true]]), [{key: 'a', done: false}], []],
    ['already done when first drawn', was([]), [{key: 'a', done: true}], []],
    ['unchanged', was([['a', true], ['b', false]]), [{key: 'a', done: true}, {key: 'b', done: false}], []],
    ['two at once, one of them reopened', was([['a', false], ['b', false], ['c', true]]), [{key: 'a', done: true}, {key: 'b', done: true}, {key: 'c', done: false}], ['a', 'b']],
  ])('%s', (_name, before, tasks, played) => expect(playsDone(before, tasks)).toEqual(played));
});

describe('a calendar\'s name in a list', () => {
  const accounts = [{id: 1, label: 'Personal'}, {id: 2, label: 'Jobs'}];
  const cal = (name: string, account_id: number | null) => ({name, account_id});
  const holidays = cal('Holidays in United States', 2);
  test.each([
    ['a name that appears once stays as it is', holidays, [cal('Personal', 1), holidays], {name: 'Holidays in United States', account: null}],
    ['a name that appears twice carries its account', holidays, [cal('Holidays in United States', 1), holidays], {name: 'Holidays in United States', account: 'Jobs'}],
    ['and so does the other', cal('Holidays in United States', 1), [cal('Holidays in United States', 1), holidays], {name: 'Holidays in United States', account: 'Personal'}],
    ['only the same name counts, case and all', holidays, [cal('holidays in united states', 1), holidays], {name: 'Holidays in United States', account: null}],
    ['one without an account (Todoist\'s) carries none', cal('Todoist', null), [cal('Todoist', null), cal('Todoist', 1)], {name: 'Todoist', account: null}],
    ['an account not loaded yet shows none', cal('Work', 9), [cal('Work', 9), cal('Work', 1)], {name: 'Work', account: null}],
  ])('%s', (_, calendar, all, label) => expect(calendarLabel(calendar, all, accounts)).toEqual(label));
});

describe('Settings › Calendar\'s calendars under their accounts', () => {
  const accounts = [{id: 2, position: 0}, {id: 1, position: 1}];
  const cal = (name: string, account_id: number | null, position: number, provider: 'google' | 'todoist' = 'google') => ({name, account_id, position, provider});
  // Each group as its account's id ('other' for none) and its calendars' names.
  const shape = (calendars: ReturnType<typeof cal>[]) => calendarGroups(calendars, accounts).map(group => [group.account?.id ?? 'other', group.calendars.map(one => one.name)]);
  test.each([
    ['accounts in Accounts\' order, calendars in Google\'s', [cal('Work', 1, 3), cal('Personal', 1, 1), cal('Jobs', 2, 2)], [[2, ['Jobs']], [1, ['Personal', 'Work']]]],
    ['Todoist is left out: it\'s the Todoist section\'s', [cal('Todoist', null, 0, 'todoist'), cal('Jobs', 2, 1)], [[2, ['Jobs']]]],
    ['an account with no calendars has no group', [cal('Personal', 1, 1)], [[1, ['Personal']]]],
    ['a calendar whose account is gone goes last, under Other', [cal('Old', 9, 0), cal('Personal', 1, 1)], [[1, ['Personal']], ['other', ['Old']]]],
    ['nothing to list, no groups', [], []],
  ])('%s', (_, calendars, groups) => expect(shape(calendars)).toEqual(groups));
});

describe('a dated subtask\'s date in its checklist row', () => {
  test.each([
    // Its weekday within the coming week, today's included; its month and day further off or past.
    ['2026-10-07', null, 'Wed'],
    ['2026-10-09', null, 'Fri'],
    ['2026-10-13', null, 'Tue'],
    ['2026-10-14', null, 'Oct 14'],
    ['2026-10-06', null, 'Oct 6'],
    ['2026-10-09', '2026-10-09T22:00:00.000Z', 'Fri 3:00 PM'],
    ['2026-11-24', '2026-11-24T17:30:00.000Z', 'Nov 24 9:30 AM'],
    [null, null, null],
  ])('%s %s → %s', (due_date, due_at, shown) => {
    expect(subtaskDue({due_date, due_at}, '2026-10-07', zone)).toBe(shown);
  });
});
