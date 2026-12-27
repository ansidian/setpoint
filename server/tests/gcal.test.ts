// The Google Calendar adapter against a fake Google on 127.0.0.1. It covers the mirror from the
// calendar list and sync tokens, then create, a recurring move with each scope, a 409 failed in place
// and deletes, then Google's errors (revoked consent, 410, 412, 429, timeouts).
import {EVENT_COLOR_ID_COLOURS, EVENT_COLOUR_ORDER, GOOGLE_COLOURS, itemCreateInput, itemScopeInput, itemUpdateInput} from '@setpoint/shared';
import {eq} from 'drizzle-orm';
import {describe, expect, test} from 'vitest';
import {ensureCalendarSources} from '../src/calendar/sources.ts';
import {moveBackCommand, retryCommand} from '../src/commands/index.ts';
import {createItem, deleteItem, setCalendarColour, updateItem} from '../src/commands/items.ts';
import * as t from '../src/db/schema.ts';
import {zoned} from '../src/dev/sample.ts';
import {calendarList, itemDetail} from '../src/queries/items.ts';
import {sourceList} from '../src/queries/sources.ts';
import {DEFAULT_SCHEDULES} from '../src/domain/sources.ts';
import {connectMailAccount} from '../src/sync/connect.ts';
import {readSourceCredentials} from '../src/secrets/store.ts';
import {joinLocation, linesEndingBefore, linesFrom, linesMoved, recurrenceOf, splitLocation, withRule} from '../src/providers/gcal/normalize.ts';
import {calendarWorld, connectPersonal, HOLIDAYS, PERSONAL} from './calendarWorld.ts';

const CLASSES = 'classes@group.calendar.google.com';
import {pushedDevice} from './fakePush.ts';
import {liveEvents, world} from './helpers.ts';

// A description as Google Calendar's own editor writes one (read from a real event, 2026-11-10):
// lines joined by <br> with no paragraphs, lists straight after a line, and an empty tag left behind.
const GOOGLE_DESCRIPTION = '<b>Bring</b> the signed form<br><i>Room 204</i><br><u>Arrive early</u><br><ol><li><i>Check in</i></li><li>Badge</li></ol><ul><li>Laptop</li></ul><br><a href="https://example.com/visit">https://example.com/visit</a><i></i>';

const conflict = {status: 409, body: {error: {code: 409, message: 'The requested event was modified by another client.', errors: [{domain: 'global', reason: 'conflict'}]}}};

describe('an event\'s location line', () => {
  test.each([
    ['a place and its address', 'Smile Dental', '1420 Elm St, Los Angeles, CA 90026, USA', 'Smile Dental, 1420 Elm St, Los Angeles, CA 90026, USA'],
    ['a place alone', 'University Student Union', null, 'University Student Union'],
    ['an address alone', null, '1420 Elm St, Los Angeles, CA 90026, USA', '1420 Elm St, Los Angeles, CA 90026, USA'],
    // A street address picked from Places is its own place: Google gets it once.
    ['a street picked as the place', '1420 Elm St', '1420 Elm St, Los Angeles, CA 90026, USA', '1420 Elm St, Los Angeles, CA 90026, USA'],
    ['nothing', null, null, ''],
  ])('%s', (_, place, address, line) => expect(joinLocation(place, address)).toBe(line));

  test('a street address reads back as the address in full', () => {
    expect(splitLocation(joinLocation('1420 Elm St', '1420 Elm St, Los Angeles, CA 90026, USA'))).toEqual({place: null, address: '1420 Elm St, Los Angeles, CA 90026, USA'});
  });
});

describe('a series\' lines', () => {
  // An UNTIL takes its start's value type (RFC 5545, 3.3.10). A date on a timed series is neither
  // here nor there, and Google leaves that day out, so the days are Google's to say.
  test.each([
    ['a plain rule', ['RRULE:FREQ=DAILY'], false, false],
    ['a timed UNTIL on a timed series', ['RRULE:FREQ=DAILY;UNTIL=20261211T075959Z'], false, false],
    ['a date-only UNTIL on a timed series', ['RRULE:FREQ=DAILY;UNTIL=20261211'], false, true],
    ['a date-only UNTIL on an all-day series', ['RRULE:FREQ=DAILY;UNTIL=20261211'], true, true],
    ['an EXDATE', ['RRULE:FREQ=DAILY', 'EXDATE:20261209T150000Z'], false, true],
  ])('%s: whether Google expands it', (_, lines, allDay, expanded) => expect(recurrenceOf(lines, allDay)).toEqual({recurrence: lines[0], expanded}));

  test.each([
    ['its EXDATE and RDATE stay', ['EXDATE:20261209T150000Z', 'RRULE:FREQ=DAILY', 'RDATE:20261220T150000Z'], ['EXDATE:20261209T150000Z', 'RRULE:FREQ=WEEKLY', 'RDATE:20261220T150000Z']],
    ['its second rule stays', ['RRULE:FREQ=DAILY', 'RRULE:FREQ=YEARLY'], ['RRULE:FREQ=WEEKLY', 'RRULE:FREQ=YEARLY']],
    ['none before', undefined, ['RRULE:FREQ=WEEKLY']],
  ])('a new rule: %s', (_, lines, after) => expect(withRule(lines, 'RRULE:FREQ=WEEKLY')).toEqual(after));

  test('ended before an occurrence: every rule still running then ends, and one already over stays', () => {
    expect(linesEndingBefore(['RRULE:FREQ=DAILY;COUNT=90', 'EXDATE:20261209T150000Z', 'RRULE:FREQ=YEARLY', 'RRULE:FREQ=WEEKLY;UNTIL=20261101T150000Z'], '2026-12-10T15:00:00.000Z')).toEqual([
      'RRULE:FREQ=DAILY;UNTIL=20261210T145959Z', 'EXDATE:20261209T150000Z', 'RRULE:FREQ=YEARLY;UNTIL=20261210T145959Z', 'RRULE:FREQ=WEEKLY;UNTIL=20261101T150000Z',
    ]);
  });

  const DEC_10 = '2026-12-10T15:00:00.000Z';
  test.each([
    ['its dates from then on', ['EXDATE;TZID=America/Los_Angeles:20261209T070000,20261210T070000,20261225T070000', 'RDATE:20261201T150000Z'], DEC_10, ['EXDATE;TZID=America/Los_Angeles:20261210T070000,20261225T070000']],
    ['dates in UTC', ['EXDATE:20261209T150000Z,20261225T150000Z'], DEC_10, ['EXDATE:20261225T150000Z']],
    ['dates alone', ['EXDATE;VALUE=DATE:20261209,20261225'], DEC_10, ['EXDATE;VALUE=DATE:20261225']],
    ['moved an hour later, its dates too', ['EXDATE;TZID=America/Los_Angeles:20261225T070000', 'EXDATE:20270401T140000Z'], '2026-12-10T16:00:00.000Z', ['EXDATE;TZID=America/Los_Angeles:20261225T080000', 'EXDATE:20270401T150000Z']],
    ['the rule it splits is the caller\'s; another stays, its count aside', ['RRULE:FREQ=DAILY', 'RRULE:FREQ=YEARLY;COUNT=3'], DEC_10, ['RRULE:FREQ=YEARLY']],
    ['moved to another weekday, only that day\'s days off', ['RRULE:FREQ=WEEKLY;BYDAY=MO,TH', 'EXDATE;TZID=America/Los_Angeles:20261214T070000,20261217T070000'], '2026-12-11T15:00:00.000Z', ['EXDATE;TZID=America/Los_Angeles:20261214T070000,20261218T070000'], 'RRULE:FREQ=WEEKLY;BYDAY=MO,FR'],
  ] as [string, string[], string, string[], string?][])('from an occurrence on: %s', (_, lines, newStart, after, rule) => expect(linesFrom(lines, DEC_10, newStart, 'America/Los_Angeles', rule)).toEqual(after));

  // All events: a weekday series at 9 AM from Mon, Sep 28, and what a move takes its lines to.
  const LA = 'America/Los_Angeles';
  const WEEKDAY = 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
  const from = (rule: string, date = '2026-09-28', time = '09:00', zone = LA) => ({rule, startsAt: zoned(date, time), zone});
  const local = (kind: string, ...dates: string[]) => `${kind};TZID=${LA}:${dates.join(',')}`;
  const [ten, eight] = [from(WEEKDAY, '2026-09-28', '10:00'), from(WEEKDAY, '2026-09-28', '08:00')];
  test.each([
    ['an hour later, in its zone', [local('EXDATE', '20261012T090000', '20261126T090000')], ten, [local('EXDATE', '20261012T100000', '20261126T100000')]],
    ['an hour later, in UTC on both sides of a clock change', ['EXDATE:20261012T160000Z,20261126T170000Z'], ten, ['EXDATE:20261012T170000Z,20261126T180000Z']],
    ['an hour later, a date alone', ['EXDATE;VALUE=DATE:20261012'], ten, ['EXDATE;VALUE=DATE:20261012']],
    ['an hour later, an extra day', [local('RDATE', '20261017T130000')], ten, [local('RDATE', '20261017T140000')]],
    ['an hour later, an extra day with its end', [`RDATE;VALUE=PERIOD;TZID=${LA}:20261017T130000/20261017T150000`], ten, [`RDATE;VALUE=PERIOD;TZID=${LA}:20261017T140000/20261017T160000`]],
    ['the same time in another zone, in the line\'s own', [local('EXDATE', '20261012T090000')], {...from(WEEKDAY, '2026-09-28', '06:00'), zone: 'America/New_York'}, [local('EXDATE', '20261012T060000')]],
    ['not moved, its rule alone changed', [local('EXDATE', '20261012T090000'), 'RDATE:20261017T160000Z'], from('RRULE:FREQ=WEEKLY;BYDAY=TU,TH'), [local('EXDATE', '20261012T090000'), 'RDATE:20261017T160000Z']],
    ['a second rule ended before an occurrence, moved earlier', ['RRULE:FREQ=DAILY;UNTIL=20261008T155959Z'], eight, ['RRULE:FREQ=DAILY;UNTIL=20261008T145959Z']],
  ])('moved whole: %s', (_, lines, after, moved) => expect(linesMoved([WEEKDAY, ...lines], from(WEEKDAY), after)).toEqual([after.rule, ...moved]));

  const EXTRA = local('RDATE', '20261017T130000');
  test.each([
    ['takes the new time', [], ['2026-10-20', '09:00'], ten, [local('EXDATE', '20261020T100000')]],
    ['once, when it\'s a day off already', [local('EXDATE', '20261020T090000')], ['2026-10-20', '09:00'], ten, [local('EXDATE', '20261020T100000')]],
    ['of an extra day, which moves', [EXTRA], ['2026-10-17', '13:00'], ten, [local('RDATE', '20261017T140000'), local('EXDATE', '20261017T140000')]],
    ['from before the series last moved, says nothing now', [], ['2026-10-20', '08:00'], ten, []],
    ['on a day the series doesn\'t have, says nothing', [], ['2026-10-18', '09:00'], ten, []],
    ['of a series that isn\'t moved, stays Google\'s own', [], ['2026-10-20', '09:00'], from(WEEKDAY), []],
  ] as [string, string[], [string, string], ReturnType<typeof from>, string[]][])('a day deleted on its own %s', (_, lines, [date, time], after, moved) => {
    expect(linesMoved([WEEKDAY, ...lines], from(WEEKDAY), after, [zoned(date, time)])).toEqual([WEEKDAY, ...moved]);
  });
});

describe('the mirror', () => {
  test('the calendar list and events: names, colours, series, reminders, places and attendees', async () => {
    const {w, run, titles, day, calendar, source} = await calendarWorld();
    await run();
    expect(w.store.db.select().from(t.calendars).all().map(row => [row.name, row.colour])).toEqual([['Personal', 'blueberry'], ['Holidays in United States', 'basil']]);
    expect(titles('2026-10-07')).toEqual(['Gym 7:00 AM']);
    expect(titles('2026-10-09')).toEqual(['Gym 7:00 AM', 'Dinner with Sam 7:00 PM']);
    expect(day('2026-10-09').find(item => item.title === 'Dinner with Sam')).toMatchObject({place: 'Blue Door', address: '2118 Sunset Blvd', attendees: ['Sam Lee'], reminders: [60], read_only: false});
    // useDefault takes the calendar's default reminders.
    expect(day('2026-10-07')[0]).toMatchObject({title: 'Gym', recurring: true, reminders: [10]});
    expect(day('2026-10-12').map(item => [item.title, item.all_day, item.calendar_id])).toEqual([['Columbus Day', true, calendar(HOLIDAYS).id], ['Gym', false, calendar(PERSONAL).id]]);
    expect(sourceList(w.store).find(row => row.id === source.id)!.health.state).toBe('healthy');
    expect(liveEvents(w).some(event => event.type === 'items' && event.items.length > 0)).toBe(true);
  });

  test('a change made in Google arrives on the next sync, and a deletion takes the event away', async () => {
    const {w, google, engine, run, titles, source} = await calendarWorld();
    await run();
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, start: {dateTime: zoned('2026-10-09', '19:30')}, end: {dateTime: zoned('2026-10-09', '21:30')}});
    google.put(PERSONAL, {...google.event(PERSONAL, 'gym_20261014T140000Z') ?? {
      id: 'gym_20261014T140000Z', recurringEventId: 'gym', originalStartTime: {dateTime: zoned('2026-10-14', '07:00')}, summary: 'Gym',
      start: {dateTime: zoned('2026-10-14', '07:00')}, end: {dateTime: zoned('2026-10-14', '08:00')},
    }, status: 'cancelled'});
    engine.pushed(source.id);
    await run();
    expect(titles('2026-10-09')).toEqual(['Gym 7:00 AM', 'Dinner with Sam 7:30 PM']);
    expect(titles('2026-10-14')).toEqual([]);
    // The incremental request carried the token, not a time range.
    const incremental = google.requests.filter(request => request.path.endsWith(`/calendars/${encodeURIComponent(PERSONAL)}/events`)).at(-1)!;
    expect(incremental.query.get('syncToken')).toMatch(/^sync-/);
    expect(incremental.query.get('timeMin')).toBeNull();
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, status: 'cancelled'});
    engine.pushed(source.id);
    await run();
    expect(titles('2026-10-09')).toEqual(['Gym 7:00 AM']);
    void w;
  });

  test('an event the user declined is left out, and one declined after it arrived leaves the calendar', async () => {
    const {google, engine, run, titles, source} = await calendarWorld();
    google.put(PERSONAL, {
      id: 'review', summary: 'Design review', start: {dateTime: zoned('2026-10-09', '10:00')}, end: {dateTime: zoned('2026-10-09', '11:00')},
      attendees: [{email: 'sam@example.org', displayName: 'Sam Lee'}, {email: PERSONAL, self: true, responseStatus: 'declined'}],
    });
    await run();
    expect(titles('2026-10-09')).toEqual(['Gym 7:00 AM', 'Dinner with Sam 7:00 PM']);
    const dinner = google.event(PERSONAL, 'dinner')!;
    google.put(PERSONAL, {...dinner, attendees: dinner.attendees!.map(person => person.self ? {...person, responseStatus: 'declined'} : person)});
    engine.pushed(source.id);
    await run();
    expect(titles('2026-10-09')).toEqual(['Gym 7:00 AM']);
  });

  test('a series with an EXDATE, which the expander can\'t draw alone, takes Google\'s instances', async () => {
    const {google, run, titles} = await calendarWorld();
    google.put(PERSONAL, {
      id: 'lecture', summary: 'CS 101 lecture', start: {dateTime: zoned('2026-08-25', '18:00'), timeZone: 'America/Los_Angeles'}, end: {dateTime: zoned('2026-08-25', '19:15'), timeZone: 'America/Los_Angeles'},
      recurrence: ['EXDATE;TZID=America/Los_Angeles:20261008T180000', 'RRULE:FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20261204T075959Z'],
    });
    await run();
    expect(titles('2026-10-06')).toEqual(['CS 101 lecture 6:00 PM']);
    expect(titles('2026-10-08')).toEqual([]);
    expect(titles('2026-10-13')).toEqual(['CS 101 lecture 6:00 PM']);
  });

  test('a sync token Google dropped (410) is replaced by a full read', async () => {
    const {google, engine, run, titles, source} = await calendarWorld();
    await run();
    google.dropSyncTokens();
    google.put(PERSONAL, {id: 'coffee', summary: 'Coffee', start: {dateTime: zoned('2026-10-08', '10:00')}, end: {dateTime: zoned('2026-10-08', '10:30')}});
    engine.pushed(source.id);
    await run();
    expect(titles('2026-10-08')).toEqual(['Coffee 10:00 AM']);
    const reads = google.requests.filter(request => request.path.endsWith(`/calendars/${encodeURIComponent(PERSONAL)}/events`)).slice(-2);
    expect(reads.map(request => [request.query.get('syncToken') !== null, request.query.get('timeMin') !== null])).toEqual([[true, false], [false, true]]);
  });

  test('an event\'s own URL (source.url) is kept and is its link, unless its location has one; a change here keeps it in Google', async () => {
    const {w, google, run, day, command} = await calendarWorld();
    google.put(PERSONAL, {id: 'talk', summary: 'Keynote', location: 'Hall B', source: {url: 'https://conf.example.org/talks/keynote', title: 'Fall conference'},
      start: {dateTime: zoned('2026-10-08', '09:00')}, end: {dateTime: zoned('2026-10-08', '10:00')}});
    google.put(PERSONAL, {id: 'call', summary: 'Interview', location: 'https://meet.example.com/j/1', source: {url: 'https://jobs.example.com/apply/1'},
      start: {dateTime: zoned('2026-10-08', '11:00')}, end: {dateTime: zoned('2026-10-08', '12:00')}});
    await run();
    const talk = day('2026-10-08').find(item => item.title === 'Keynote')!;
    expect(talk).toMatchObject({place: 'Hall B', link: 'https://conf.example.org/talks/keynote'});
    expect(day('2026-10-08').find(item => item.title === 'Interview')!.link).toBe('https://meet.example.com/j/1');
    expect(day('2026-10-09').find(item => item.title === 'Dinner with Sam')!.link).toBeNull();
    // Setpoint never writes source, so Google keeps it through a change made here.
    const changed = updateItem(w.store, talk.id, itemUpdateInput.parse({changes: {title: 'Opening keynote'}}));
    await run();
    expect(command(changed.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'talk')!.source?.url).toBe('https://conf.example.org/talks/keynote');
    w.advance(16 * 60_000);
    await run();
    expect(day('2026-10-08').find(item => item.title === 'Opening keynote')!.link).toBe('https://conf.example.org/talks/keynote');
  });

  test('an event\'s free/busy (transparency) is kept, busy when Google leaves it out; a change here keeps it in Google', async () => {
    const {w, google, run, day, command} = await calendarWorld();
    google.put(PERSONAL, {id: 'track-a', summary: 'Workshop A', transparency: 'transparent',
      start: {dateTime: zoned('2026-10-08', '09:00')}, end: {dateTime: zoned('2026-10-08', '10:00')}});
    google.put(PERSONAL, {id: 'standup', summary: 'Standup', transparency: 'opaque',
      start: {dateTime: zoned('2026-10-08', '09:30')}, end: {dateTime: zoned('2026-10-08', '10:00')}});
    await run();
    const workshop = day('2026-10-08').find(item => item.title === 'Workshop A')!;
    expect(workshop.transparency).toBe('transparent');
    expect(day('2026-10-08').find(item => item.title === 'Standup')!.transparency).toBe('opaque');
    expect(day('2026-10-09').find(item => item.title === 'Dinner with Sam')!.transparency).toBe('opaque');
    // Setpoint doesn't write transparency yet, so Google keeps it through a change made here.
    const changed = updateItem(w.store, workshop.id, itemUpdateInput.parse({changes: {title: 'Workshop A: tooling'}}));
    await run();
    expect(command(changed.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'track-a')!.transparency).toBe('transparent');
    // Marked busy at Google, it reads busy here on the next read.
    google.put(PERSONAL, {...google.event(PERSONAL, 'track-a')!, transparency: undefined});
    w.advance(16 * 60_000);
    await run();
    expect(day('2026-10-08').find(item => item.title === 'Workshop A: tooling')!.transparency).toBe('opaque');
  });

  test('an event\'s description is kept as Google wrote it, none is null, and a row from before it was read gets its own on the daily full read', async () => {
    const {w, google, run, item, day} = await calendarWorld();
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, description: GOOGLE_DESCRIPTION});
    await run();
    expect(day('2026-10-09').map(entry => [entry.title, entry.description])).toEqual([['Gym', null], ['Dinner with Sam', GOOGLE_DESCRIPTION]]);
    // As a row synced before descriptions were kept holds it: nothing changes in Google, so only a full read names the event again.
    w.store.db.update(t.items).set({description: null}).where(eq(t.items.id, item('dinner').id)).run();
    w.advance(16 * 60_000);
    await run();
    expect(item('dinner').description).toBeNull();
    w.advance(25 * 3600_000);
    await run();
    expect(item('dinner').description).toBe(GOOGLE_DESCRIPTION);
  });

  test('pages are followed to the last, which carries the sync token', async () => {
    const {google, run, titles} = await calendarWorld();
    for (let at = 0; at < 60; at += 1) google.put(PERSONAL, {id: `filler${at}`, summary: `Filler ${at}`, start: {dateTime: zoned('2026-11-02', '12:00')}, end: {dateTime: zoned('2026-11-02', '12:30')}});
    await run();
    expect(titles('2026-11-02')).toHaveLength(61);
    expect(google.requests.some(request => request.query.get('pageToken') === '50')).toBe(true);
  });

  test('a calendar on two accounts\' lists (Personal shared in, Holidays) syncs under each account, with its own items', async () => {
    const {w, google, run, account, source} = await calendarWorld();
    google.addCalendar({id: 'work@example.net', summary: 'Work', backgroundColor: '#9a9cff', primary: true}, ['refresh-work']);
    google.put('work@example.net', {id: 'standup', summary: 'Standup', start: {dateTime: zoned('2026-10-09', '09:00')}, end: {dateTime: zoned('2026-10-09', '09:15')}});
    const work = connectMailAccount(w.store, {
      provider: 'gmail', address: 'user@example.net', label: 'Work', colour: 'warm', icon: 'briefcase',
      credentials: {kind: 'oauth', refresh_token: 'refresh-work', access_token: null, expires_at: null, scope: null},
      syncMode: DEFAULT_SCHEDULES.gmail.mode, intervalSeconds: DEFAULT_SCHEDULES.gmail.intervalSeconds,
      alsoSources: [{provider: 'google_calendar', syncMode: DEFAULT_SCHEDULES.google_calendar.mode, intervalSeconds: DEFAULT_SCHEDULES.google_calendar.intervalSeconds}],
    });
    await run();
    const health = (id: number) => sourceList(w.store).find(row => row.id === id)!.health.state;
    expect([health(source.id), health(work.sourceIds[1]!)]).toEqual(['healthy', 'healthy']);
    // The two accounts sync at once, so either may insert first: order by account, then list position.
    const rows = w.store.db.select().from(t.calendars).orderBy(t.calendars.accountId, t.calendars.position).all();
    expect(rows.map(row => [row.accountId, row.providerId])).toEqual([
      [account.id, PERSONAL], [account.id, HOLIDAYS], [work.accountId, PERSONAL], [work.accountId, 'work@example.net'], [work.accountId, HOLIDAYS],
    ]);
    // Each account's copy holds its own rows of the shared calendar's events.
    const dinners = w.store.db.select().from(t.items).where(eq(t.items.providerId, 'dinner')).all();
    expect(dinners.map(row => row.calendarId).sort()).toEqual(rows.filter(row => row.providerId === PERSONAL).map(row => row.id).sort());
    expect(w.store.db.select().from(t.items).where(eq(t.items.providerId, 'columbus')).all()).toHaveLength(2);
    expect(w.store.db.select().from(t.items).where(eq(t.items.providerId, 'standup')).all().map(row => row.calendarId)).toEqual([rows[3]!.id]);
  });
});

describe('changes through the command layer', () => {
  test('create: pending, then confirmed with the id Setpoint chose; a retry after a lost answer finds it', async () => {
    const {w, google, run, calendar, command, titles} = await calendarWorld();
    await run();
    // Google makes the event, but its answer is lost (a 503 after the write).
    google.fault({method: 'POST', path: /\/events$/, response: {status: 503, body: {error: {code: 503, message: 'Backend Error', errors: [{reason: 'backendError'}]}}}});
    const created = createItem(w.store, itemCreateInput.parse({
      kind: 'event', calendar_id: calendar(PERSONAL).id, title: 'Coffee with Priya', place: 'Blue Bottle', address: '1 Ferry Building',
      starts_at: zoned('2026-10-08', '10:00'), ends_at: zoned('2026-10-08', '10:30'), reminders: [10],
    }));
    await run();
    // Transient: still pending, retried after 30 s.
    expect(command(created.id).state).toBe('pending');
    w.advance(30_000);
    await run();
    expect(command(created.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    const row = w.store.db.select().from(t.items).where(eq(t.items.id, created.targetId)).get()!;
    expect(row.providerId).toMatch(/^sp[0-9a-f]{30}$/);
    expect(google.event(PERSONAL, row.providerId)).toMatchObject({
      summary: 'Coffee with Priya', location: 'Blue Bottle, 1 Ferry Building', reminders: {useDefault: false, overrides: [{method: 'popup', minutes: 10}]},
      start: {dateTime: zoned('2026-10-08', '10:00'), timeZone: 'America/Los_Angeles'},
    });
    // The retry found it already there: one event, not two.
    expect(google.events(PERSONAL).filter(event => event.summary === 'Coffee with Priya')).toHaveLength(1);
    w.advance(16 * 60_000);
    await run();
    expect(titles('2026-10-08')).toEqual(['Coffee with Priya 10:00 AM']);
  });

  test('Google is written only the before-reminders; a sync keeps the after-ones and brings Google\'s before-ones', async () => {
    const {w, google, run, item, day, command} = await calendarWorld();
    await run();
    const changed = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {reminders: [-120, 30]}}));
    await run();
    expect(command(changed.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'dinner')!.reminders).toEqual({useDefault: false, overrides: [{method: 'popup', minutes: 30}]});
    const dinner = () => day('2026-10-09').find(entry => entry.title === 'Dinner with Sam')!;
    // A full read gives Google's 30 back and keeps the 2 hrs after.
    w.advance(25 * 3600_000);
    await run();
    expect(dinner().reminders).toEqual([30, -120]);
    // Changed in Google: its before-reminders arrive, the after-one stays.
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, reminders: {useDefault: false, overrides: [{method: 'popup', minutes: 15}, {method: 'popup', minutes: 1440}]}});
    w.advance(16 * 60_000);
    await run();
    expect(dinner().reminders).toEqual([15, 1440, -120]);
    // Back to the calendar's default: its 10, still with the after-one.
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, reminders: {useDefault: true}});
    w.advance(16 * 60_000);
    await run();
    expect(dinner().reminders).toEqual([10, -120]);
  });

  test('a recurring move, This event: Wednesday\'s Gym moves to Thursday at Google as an exception', async () => {
    const {w, google, run, item, titles, command} = await calendarWorld();
    await run();
    const moved = updateItem(w.store, item('gym').id, itemUpdateInput.parse({
      changes: {starts_at: zoned('2026-10-08', '07:00'), ends_at: zoned('2026-10-08', '08:00')}, scope: 'this', occurrence_start: zoned('2026-10-07', '07:00'),
    }));
    await run();
    expect(command(moved.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect(google.event(PERSONAL, 'gym_20261007T140000Z')).toMatchObject({recurringEventId: 'gym', start: {dateTime: zoned('2026-10-08', '07:00')}});
    expect(google.event(PERSONAL, 'gym')!.recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR']);
    // After a full read, the mirror says the same, with Google's ids.
    w.advance(25 * 3600_000);
    await run();
    expect(titles('2026-10-07')).toEqual([]);
    expect(titles('2026-10-08')).toEqual(['Gym 7:00 AM']);
    expect(titles('2026-10-14')).toEqual(['Gym 7:00 AM']);
    expect(w.store.db.select().from(t.items).where(eq(t.items.title, 'Gym')).all().map(row => row.providerId).sort()).toEqual(['gym', 'gym_20261007T140000Z']);
  });

  test('a recurring move, This and following: the series ends before Oct 7 and a new one runs Mon, Thu, Fri', async () => {
    const {w, google, run, item, titles, command} = await calendarWorld();
    await run();
    const moved = updateItem(w.store, item('gym').id, itemUpdateInput.parse({
      changes: {starts_at: zoned('2026-10-08', '07:00'), ends_at: zoned('2026-10-08', '08:00')}, scope: 'following', occurrence_start: zoned('2026-10-07', '07:00'),
    }));
    await run();
    expect(command(moved.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'gym')!.recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261007T135959Z']);
    const series = google.events(PERSONAL).filter(event => event.summary === 'Gym' && event.id !== 'gym');
    expect(series).toEqual([expect.objectContaining({recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,TH,FR'], start: {dateTime: zoned('2026-10-08', '07:00'), timeZone: 'America/Los_Angeles'}})]);
    w.advance(25 * 3600_000);
    await run();
    expect(titles('2026-10-05')).toEqual(['Gym 7:00 AM']);
    expect(titles('2026-10-07')).toEqual([]);
    expect(titles('2026-10-08')).toEqual(['Gym 7:00 AM']);
    expect(titles('2026-10-15')).toEqual(['Gym 7:00 AM']);
  });

  test('a recurring move, All events: the series shifts by the move (Wednesday → Thursday), past ones too', async () => {
    const {w, google, run, item, titles, command} = await calendarWorld();
    await run();
    const moved = updateItem(w.store, item('gym').id, itemUpdateInput.parse({
      changes: {starts_at: zoned('2026-10-08', '07:00'), ends_at: zoned('2026-10-08', '08:00')}, scope: 'all', occurrence_start: zoned('2026-10-07', '07:00'),
    }));
    await run();
    expect(command(moved.id).state).toBe('confirmed');
    // The series' start shifts by the change (Aug 31 + 1 day), not to the edited occurrence.
    expect(google.event(PERSONAL, 'gym')).toMatchObject({start: {dateTime: zoned('2026-09-01', '07:00'), timeZone: 'America/Los_Angeles'}, recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,TH,FR']});
    w.advance(25 * 3600_000);
    await run();
    expect(titles('2026-09-30')).toEqual([]);
    expect(titles('2026-10-01')).toEqual(['Gym 7:00 AM']);
    expect(titles('2026-10-08')).toEqual(['Gym 7:00 AM']);
  });

  test('a repeating all-day event, All events: its reminder comes off the series and every day of it; moving its days is refused', async () => {
    const {w, google, run, day, command} = await calendarWorld();
    google.put(PERSONAL, {
      id: 'anniversary', summary: 'Anniversary', start: {date: '2025-10-10'}, end: {date: '2025-10-11'},
      recurrence: ['RRULE:FREQ=YEARLY'], reminders: {useDefault: false, overrides: [{method: 'popup', minutes: 900}]},
    });
    await run();
    const anniversary = () => day('2026-10-10').find(entry => entry.title === 'Anniversary')!;
    expect(anniversary()).toMatchObject({all_day: true, recurring: true, reminders: [900]});
    const changed = updateItem(w.store, anniversary().id, itemUpdateInput.parse({changes: {reminders: []}, scope: 'all', occurrence_start: anniversary().occurrence_start}));
    expect(anniversary().reminders).toEqual([]);
    await run();
    expect(command(changed.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect(google.event(PERSONAL, 'anniversary')!.reminders).toEqual({useDefault: false, overrides: []});
    w.advance(25 * 3600_000);
    await run();
    expect(anniversary().reminders).toEqual([]);
    expect(() => updateItem(w.store, anniversary().id, itemUpdateInput.parse({
      changes: {start_date: '2026-10-11', end_date: '2026-10-12'}, scope: 'all', occurrence_start: anniversary().occurrence_start,
    }))).toThrow('Moving the days of a repeating all-day event isn\'t supported yet.');
  });

  // A weekday series with days off, which Google expands: its occurrences are rows of their own.
  const OFF = 'EXDATE;TZID=America/Los_Angeles:20261001T090000,20261012T090000,20261126T090000';
  const WEEKDAYS = 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
  const TUE_THU = 'RRULE:FREQ=WEEKLY;BYDAY=TU,TH';
  const shiftWorld = async (extra: string[] = []) => {
    const world = await calendarWorld();
    world.google.put(PERSONAL, {
      id: 'shift', summary: 'Shift', start: {dateTime: zoned('2026-09-28', '09:00'), timeZone: 'America/Los_Angeles'}, end: {dateTime: zoned('2026-09-28', '17:00'), timeZone: 'America/Los_Angeles'},
      recurrence: [OFF, WEEKDAYS, ...extra],
    });
    await world.run();
    const shift = (date: string) => world.day(date).find(entry => entry.title === 'Shift');
    return {...world, shift};
  };

  test('an occurrence of a series Google expands has its series\' rule, and is still one row on its day', async () => {
    const {w, google, run, shift, day} = await shiftWorld();
    expect(shift('2026-10-08')).toMatchObject({recurring: true, recurrence: WEEKDAYS, occurrence_start: null});
    expect(itemDetail(w.store, shift('2026-10-08')!.id).recurrence).toBe(WEEKDAYS);
    expect(day('2026-10-08').filter(entry => entry.title === 'Shift')).toHaveLength(1);
    expect(shift('2026-10-12')).toBeUndefined();
    google.put(PERSONAL, {id: 'bins', summary: 'Bins out', start: {date: '2026-10-05'}, end: {date: '2026-10-06'}, recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO']});
    w.advance(25 * 3600_000);
    await run();
    expect(day('2026-10-19').find(entry => entry.title === 'Bins out')).toMatchObject({all_day: true, recurring: true, recurrence: 'RRULE:FREQ=WEEKLY;BYDAY=MO'});
  });

  test('one occurrence of it changed alone: no rule is stored on it or sent', async () => {
    const {w, google, run, shift, command} = await shiftWorld();
    const id = shift('2026-10-08')!.id;
    const changed = updateItem(w.store, id, itemUpdateInput.parse({changes: {title: 'Shift (late)'}, scope: 'this'}));
    await run();
    expect(command(changed.id).state).toBe('confirmed');
    expect(google.patches.at(-1)).not.toHaveProperty('recurrence');
    expect(w.store.db.select().from(t.items).where(eq(t.items.id, id)).get()).toMatchObject({recurrence: null, expanded: false});
    expect(google.event(PERSONAL, 'shift')!.recurrence).toEqual([OFF, WEEKDAYS]);
    expect(itemDetail(w.store, id)).toMatchObject({title: 'Shift (late)', recurrence: WEEKDAYS});
  });

  test('its rule changed from an occurrence, All events: the series keeps its EXDATE and RDATE', async () => {
    const extra = 'RDATE;TZID=America/Los_Angeles:20261017T090000';
    const {w, google, run, shift, command} = await shiftWorld([extra]);
    const changed = updateItem(w.store, shift('2026-10-08')!.id, itemUpdateInput.parse({changes: {recurrence: TUE_THU}, scope: 'all'}));
    await run();
    expect(command(changed.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect(google.event(PERSONAL, 'shift')).toMatchObject({recurrence: [OFF, TUE_THU, extra], start: {dateTime: zoned('2026-09-28', '09:00')}});
  });

  test('its rule changed from an occurrence, This and following: each side keeps the days off and extra days that are its own, a lost answer or not', async () => {
    const {w, google, run, shift, command} = await shiftWorld(['RDATE;TZID=America/Los_Angeles:20261003T090000,20261017T090000']);
    google.fault({method: 'POST', path: /\/events$/, response: lostAnswer});
    const changed = updateItem(w.store, shift('2026-10-08')!.id, itemUpdateInput.parse({changes: {recurrence: TUE_THU}, scope: 'following'}));
    await run();
    expect(command(changed.id).state).toBe('pending');
    w.advance(30_000);
    await run();
    expect(command(changed.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect(google.event(PERSONAL, 'shift')!.recurrence).toEqual([OFF, `${WEEKDAYS};UNTIL=20261008T155959Z`, 'RDATE;TZID=America/Los_Angeles:20261003T090000']);
    const series = google.events(PERSONAL).filter(event => event.summary === 'Shift' && event.recurrence && event.id !== 'shift');
    expect(series.map(event => event.recurrence)).toEqual([[TUE_THU, 'EXDATE;TZID=America/Los_Angeles:20261012T090000,20261126T090000', 'RDATE;TZID=America/Los_Angeles:20261017T090000']]);
  });

  test.each([['the answer came', false], ['the answer was lost, and it was tried again', true]])('moved an hour later, All events: its days off stay off and its extra day moves (%s)', async (_, lost) => {
    const {w, google, run, shift, command} = await shiftWorld(['RDATE;TZID=America/Los_Angeles:20261017T090000']);
    if (lost) google.fault({method: 'PATCH', path: /\/events\/shift/, response: lostAnswer, done: true});
    const changed = updateItem(w.store, shift('2026-10-08')!.id, itemUpdateInput.parse({changes: {starts_at: zoned('2026-10-08', '10:00'), ends_at: zoned('2026-10-08', '18:00')}, scope: 'all'}));
    const expectShown = () => {
      for (const date of ['2026-10-01', '2026-10-12', '2026-11-26']) expect(shift(date)).toBeUndefined();
      for (const date of ['2026-10-08', '2026-10-17', '2026-11-25']) expect(shift(date)).toMatchObject({starts_at: zoned(date, '10:00'), ends_at: zoned(date, '18:00')});
    };
    expectShown();
    await run();
    expect(command(changed.id).state).toBe(lost ? 'pending' : 'confirmed');
    w.advance(30_000);
    await run();
    expect(command(changed.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect(google.event(PERSONAL, 'shift')).toMatchObject({
      start: {dateTime: zoned('2026-09-28', '10:00')},
      recurrence: ['EXDATE;TZID=America/Los_Angeles:20261001T100000,20261012T100000,20261126T100000', WEEKDAYS, 'RDATE;TZID=America/Los_Angeles:20261017T100000'],
    });
    w.advance(25 * 3600_000);
    await run();
    expectShown();
  });

  test('a repeating all-day event\'s rule can\'t be changed, and a change of its title alone still saves', async () => {
    const {w, google, run, day, command} = await calendarWorld();
    google.put(PERSONAL, {id: 'bins', summary: 'Bins out', start: {date: '2026-10-05'}, end: {date: '2026-10-06'}, recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO']});
    await run();
    const bins = day('2026-10-19').find(entry => entry.title === 'Bins out')!;
    expect(() => updateItem(w.store, bins.id, itemUpdateInput.parse({changes: {recurrence: 'RRULE:FREQ=DAILY'}, scope: 'all'}))).toThrow('Moving the days of a repeating all-day event isn\'t supported yet.');
    const changed = updateItem(w.store, bins.id, itemUpdateInput.parse({changes: {title: 'Bins and recycling'}, scope: 'all'}));
    await run();
    expect(command(changed.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect(google.event(PERSONAL, 'bins')!.recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO']);
  });

  test('a repeating event\'s rule changes as a series: one occurrence\'s is refused, and nothing is changed or sent', async () => {
    const {w, google, run, item, day, command} = await calendarWorld();
    // Sep 28 is a Monday; a day off has Google expand the shift.
    google.put(PERSONAL, {id: 'shift', summary: 'Shift', start: {dateTime: zoned('2026-09-28', '09:00'), timeZone: 'America/Los_Angeles'}, end: {dateTime: zoned('2026-09-28', '17:00'), timeZone: 'America/Los_Angeles'},
      recurrence: ['EXDATE;TZID=America/Los_Angeles:20261001T090000', WEEKDAYS]});
    w.advance(16 * 60_000);
    await run();
    const lone = updateItem(w.store, item('gym').id, itemUpdateInput.parse({changes: {title: 'Gym (legs)'}, scope: 'this', occurrence_start: zoned('2026-10-05', '07:00')}));
    await run();
    expect(command(lone.id).state).toBe('confirmed');
    const shown = (date: string, title: string) => day(date).find(entry => entry.title === title)!;
    const cases = [
      ['a plain series', shown('2026-10-09', 'Gym')],
      ['an occurrence changed on its own', shown('2026-10-05', 'Gym (legs)')],
      ['an occurrence of a series Google expands', shown('2026-10-08', 'Shift')],
    ] as const;
    const rows = () => w.store.db.select().from(t.items).all();
    const before = rows();
    for (const [name, one] of cases) {
      for (const recurrence of ['RRULE:FREQ=DAILY', null]) {
        expect(() => updateItem(w.store, one.id, itemUpdateInput.parse({changes: {title: 'Changed', recurrence}, scope: 'this', occurrence_start: one.occurrence_start ?? undefined})), `${name}, ${recurrence}`)
          .toThrow('Google Calendar changes how an event repeats only for the series: choose This and following or All events.');
      }
    }
    expect(rows()).toEqual(before);
    // One that doesn't repeat yet takes a rule, with nothing to choose.
    const dinner = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {recurrence: 'RRULE:FREQ=WEEKLY;BYDAY=FR'}}));
    expect(command(dinner.id).state).toBe('pending');
  });

  test('"every day until fri" on a timed event: made or changed, Friday is still there once Google has it', async () => {
    const {w, google, run, item, titles, command, calendar} = await calendarWorld();
    await run();
    const until = 'RRULE:FREQ=DAILY;UNTIL=20261016';
    const made = createItem(w.store, itemCreateInput.parse({
      kind: 'event', calendar_id: calendar(PERSONAL).id, title: 'Camp', all_day: false, starts_at: zoned('2026-10-13', '18:00'), ends_at: zoned('2026-10-13', '19:00'), time_zone: 'America/Los_Angeles', recurrence: until,
    }));
    const changed = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {recurrence: until}}));
    await run();
    expect([command(made.id).state, command(changed.id).state]).toEqual(['confirmed', 'confirmed']);
    const sent = google.events(PERSONAL).filter(event => ['Camp', 'Dinner with Sam'].includes(event.summary!)).map(event => event.recurrence);
    expect(sent).toEqual([['RRULE:FREQ=DAILY;UNTIL=20261017T065959Z'], ['RRULE:FREQ=DAILY;UNTIL=20261017T065959Z']]);
    w.advance(25 * 3600_000);
    await run();
    expect(titles('2026-10-16')).toEqual(['Gym 7:00 AM', 'Camp 6:00 PM', 'Dinner with Sam 7:00 PM']);
    expect(titles('2026-10-17')).toEqual([]);
  });

  test('a timed series that ends on a date alone shows the days Google gives it', async () => {
    const {google, run, titles} = await calendarWorld();
    google.put(PERSONAL, {
      id: 'camp', summary: 'Camp', start: {dateTime: zoned('2026-10-13', '18:00'), timeZone: 'America/Los_Angeles'}, end: {dateTime: zoned('2026-10-13', '19:00'), timeZone: 'America/Los_Angeles'},
      recurrence: ['RRULE:FREQ=DAILY;UNTIL=20261016'],
    });
    await run();
    expect(titles('2026-10-15')).toEqual(['Camp 6:00 PM']);
    expect(titles('2026-10-16')).toEqual(['Gym 7:00 AM']);
  });

  test('board 19b: a 409 fails in place with Google\'s words; Try again sends it again; Move back restores it', async () => {
    const {w, google, run, item, titles, command, day} = await calendarWorld();
    await run();
    google.fault({method: 'PATCH', path: /\/events\/dinner$/, response: conflict});
    const moved = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {starts_at: zoned('2026-10-10', '19:00'), ends_at: zoned('2026-10-10', '21:00')}}));
    await run();
    expect(command(moved.id)).toMatchObject({state: 'failed', providerMessage: 'The requested event was modified by another client. (409 Conflict)'});
    // In place: still on Saturday, with the failure, and a sync doesn't put it back.
    w.advance(16 * 60_000);
    await run();
    const failed = day('2026-10-10').find(entry => entry.title === 'Dinner with Sam')!;
    expect(failed.command).toMatchObject({state: 'failed', provider: 'google_calendar', can_retry: true, can_move_back: true, provider_message: 'The requested event was modified by another client. (409 Conflict)'});
    expect(google.event(PERSONAL, 'dinner')!.start!.dateTime).toBe(zoned('2026-10-09', '19:00'));
    // Try again: Google takes it this time.
    retryCommand(w.store, moved.id);
    await run();
    expect(command(moved.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'dinner')!.start).toEqual({dateTime: zoned('2026-10-10', '19:00'), timeZone: 'America/Los_Angeles'});
    // Another one fails, and Move back takes it back to where Google has it.
    google.fault({method: 'PATCH', path: /\/events\/dinner$/, response: conflict});
    const again = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {title: 'Dinner with Sam and Jo'}}));
    await run();
    expect(command(again.id).state).toBe('failed');
    moveBackCommand(w.store, again.id);
    expect(titles('2026-10-10')).toEqual(['Dinner with Sam 7:00 PM']);
  });

  test('all day to timed and back clears the other kind of time at Google, which a patch would otherwise merge in and refuse', async () => {
    const {w, google, run, command, day} = await calendarWorld();
    google.put(PERSONAL, {id: 'exilecon', summary: 'ExileCon 2026', start: {date: '2026-10-09'}, end: {date: '2026-10-11'}});
    await run();
    const exilecon = () => day('2026-10-09').find(entry => entry.title === 'ExileCon 2026')!;
    const timed = updateItem(w.store, exilecon().id, itemUpdateInput.parse({
      changes: {all_day: false, start_date: null, end_date: null, starts_at: zoned('2026-10-09', '12:30'), ends_at: zoned('2026-10-09', '15:00')},
    }));
    await run();
    expect(command(timed.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect(google.event(PERSONAL, 'exilecon')).toMatchObject({
      start: {dateTime: zoned('2026-10-09', '12:30'), timeZone: 'America/Los_Angeles'}, end: {dateTime: zoned('2026-10-09', '15:00'), timeZone: 'America/Los_Angeles'},
    });
    expect(google.event(PERSONAL, 'exilecon')!.start).not.toHaveProperty('date');
    const allDay = updateItem(w.store, exilecon().id, itemUpdateInput.parse({
      changes: {all_day: true, starts_at: null, ends_at: null, start_date: '2026-10-09', end_date: '2026-10-11'},
    }));
    await run();
    expect(command(allDay.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect(google.event(PERSONAL, 'exilecon')).toMatchObject({start: {date: '2026-10-09'}, end: {date: '2026-10-11'}});
    expect(google.event(PERSONAL, 'exilecon')!.start).not.toHaveProperty('dateTime');
    expect(google.event(PERSONAL, 'exilecon')!.start).not.toHaveProperty('timeZone');
  });

  test('an event changed in Google since Setpoint saw it is refused (412), not overwritten', async () => {
    const {w, google, run, item, command} = await calendarWorld();
    await run();
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, summary: 'Dinner with Sam (moved inside)'});
    const renamed = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {title: 'Dinner'}}));
    await run();
    expect(command(renamed.id)).toMatchObject({state: 'failed', providerMessage: 'Precondition Failed (412 Precondition Failed)'});
    expect(google.event(PERSONAL, 'dinner')!.summary).toBe('Dinner with Sam (moved inside)');
  });

  test('deleting: one occurrence is cancelled, following trims the series, all deletes it; already gone counts as done', async () => {
    const {w, google, run, item, titles, command} = await calendarWorld();
    await run();
    const one = deleteItem(w.store, item('gym').id, itemScopeInput.parse({scope: 'this', occurrence_start: zoned('2026-10-09', '07:00')}));
    await run();
    expect(command(one.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'gym_20261009T140000Z')).toMatchObject({status: 'cancelled'});
    expect(titles('2026-10-09')).toEqual(['Dinner with Sam 7:00 PM']);
    const following = deleteItem(w.store, item('gym').id, itemScopeInput.parse({scope: 'following', occurrence_start: zoned('2026-10-19', '07:00')}));
    await run();
    expect(command(following.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'gym')!.recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261019T135959Z']);
    expect(titles('2026-10-19')).toEqual([]);
    expect(titles('2026-10-16')).toEqual(['Gym 7:00 AM']);
    // Someone deleted Dinner in Google already: Setpoint's delete is done, not failed.
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, status: 'cancelled'});
    const dinner = deleteItem(w.store, item('dinner').id, itemScopeInput.parse({}));
    await run();
    expect(command(dinner.id).state).toBe('confirmed');
    const all = deleteItem(w.store, item('gym').id, itemScopeInput.parse({scope: 'all'}));
    await run();
    expect(command(all.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'gym')!.status).toBe('cancelled');
    expect(titles('2026-10-12')).toEqual(['Columbus Day']);
  });

  // The Gym series' own rows for single occurrences.
  const occurrences = (w: Awaited<ReturnType<typeof calendarWorld>>['w'], seriesId: number) =>
    w.store.db.select().from(t.items).where(eq(t.items.recurringItemId, seriesId)).all().sort((a, b) => a.originalStart!.localeCompare(b.originalStart!));

  test('one occurrence deleted: the next syncs match Google\'s cancelled instance to it, and later changes in Google still arrive', async () => {
    const {w, google, run, item, titles, command, source} = await calendarWorld();
    await run();
    const one = deleteItem(w.store, item('gym').id, itemScopeInput.parse({scope: 'this', occurrence_start: zoned('2026-10-09', '07:00')}));
    await run();
    expect(command(one.id).state).toBe('confirmed');
    google.put(PERSONAL, {id: 'lunch', summary: 'Lunch', start: {dateTime: zoned('2026-10-09', '12:00')}, end: {dateTime: zoned('2026-10-09', '13:00')}});
    w.advance(3600_000);
    await run();
    expect(sourceList(w.store).find(row => row.id === source.id)!.health).toMatchObject({state: 'healthy', reason: null});
    expect(occurrences(w, item('gym').id)).toMatchObject([{providerId: 'gym_20261009T140000Z', cancelled: true, etag: google.event(PERSONAL, 'gym_20261009T140000Z')!.etag}]);
    expect(titles('2026-10-09')).toEqual(['Lunch 12:00 PM', 'Dinner with Sam 7:00 PM']);
    // The daily full read too.
    w.advance(25 * 3600_000);
    await run();
    expect(sourceList(w.store).find(row => row.id === source.id)!.health.state).toBe('healthy');
    expect(occurrences(w, item('gym').id)).toHaveLength(1);
  });

  const lostAnswer = {status: 503, body: {error: {code: 503, message: 'Backend Error', errors: [{reason: 'backendError'}]}}};
  test.each([
    ['the first occurrence alone', '2026-08-31', 'gym_20260831T140000Z'],
    ['a later one', '2026-10-09', 'gym_20261009T140000Z'],
  ])('a delete whose answer was lost, %s: a sync brings the cancelled instance before the retry, which confirms it on that row', async (_, day, instanceId) => {
    const {w, google, run, item, command, source, engine} = await calendarWorld();
    await run();
    google.fault({method: 'PATCH', path: /\/events\/gym_/, response: lostAnswer});
    const one = deleteItem(w.store, item('gym').id, itemScopeInput.parse({scope: 'this', occurrence_start: zoned(day, '07:00')}));
    await run();
    expect(command(one.id).state).toBe('pending');
    // Google had cancelled it before its answer was lost, and its push starts a sync.
    google.put(PERSONAL, {id: instanceId, recurringEventId: 'gym', originalStartTime: {dateTime: zoned(day, '07:00')}, status: 'cancelled'});
    engine.pushed(source.id);
    await run();
    const [synced] = occurrences(w, item('gym').id);
    expect(synced).toMatchObject({providerId: instanceId, cancelled: true});
    w.advance(30_000);
    await run();
    expect(command(one.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect(occurrences(w, item('gym').id)).toEqual([synced]);
  });

  test('a delete whose answer was lost, of an occurrence already changed on its own: the retry finds it cancelled and is done', async () => {
    const {w, google, run, item, command} = await calendarWorld();
    google.put(PERSONAL, {
      id: 'gym_20261009T140000Z', recurringEventId: 'gym', summary: 'Gym', originalStartTime: {dateTime: zoned('2026-10-09', '07:00')},
      start: {dateTime: zoned('2026-10-09', '09:00')}, end: {dateTime: zoned('2026-10-09', '10:00')},
    });
    await run();
    google.fault({method: 'PATCH', path: /\/events\/gym_/, response: lostAnswer});
    const one = deleteItem(w.store, item('gym_20261009T140000Z').id, itemScopeInput.parse({scope: 'this'}));
    await run();
    expect(command(one.id).state).toBe('pending');
    google.put(PERSONAL, {...google.event(PERSONAL, 'gym_20261009T140000Z')!, status: 'cancelled'});
    w.advance(30_000);
    await run();
    expect(command(one.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    expect(occurrences(w, item('gym').id)).toMatchObject([{providerId: 'gym_20261009T140000Z', cancelled: true}]);
  });

  test('occurrences left on Setpoint\'s own ids all take Google\'s in one sync, deleted and changed alike', async () => {
    const {w, google, run, item, titles, source} = await calendarWorld();
    await run();
    const gym = item('gym');
    const {id: _id, ...base} = gym;
    // As an earlier build left them: two deleted here and one moved, none with Google's id, and the
    // source failing since.
    const own = (day: string, cancelled: boolean) => w.store.db.insert(t.items).values({
      ...base, providerId: `local-${day}`, recurrence: null, recurringItemId: gym.id, originalStart: zoned(day, '07:00'),
      startsAt: zoned(day, '07:00'), endsAt: zoned(day, '08:00'), cancelled,
    }).returning().get().id;
    const ids = [own('2026-10-07', true), own('2026-10-09', true), own('2026-10-12', false)];
    w.store.db.update(t.sources).set({lastErrorAt: w.store.now().toISOString(), lastSuccessAt: null, lastError: 'UNIQUE constraint failed: items.recurring_item_id, items.original_start'}).where(eq(t.sources.id, source.id)).run();
    const instance = (day: string, stamp: string) => ({id: `gym_${stamp}`, recurringEventId: 'gym', originalStartTime: {dateTime: zoned(day, '07:00')}});
    google.put(PERSONAL, {...instance('2026-10-07', '20261007T140000Z'), status: 'cancelled'});
    google.put(PERSONAL, {...instance('2026-10-09', '20261009T140000Z'), status: 'cancelled'});
    google.put(PERSONAL, {...instance('2026-10-12', '20261012T140000Z'), summary: 'Gym', start: {dateTime: zoned('2026-10-13', '09:00')}, end: {dateTime: zoned('2026-10-13', '10:00')}});
    w.advance(3600_000);
    await run();
    expect(sourceList(w.store).find(row => row.id === source.id)!.health.state).toBe('healthy');
    expect(occurrences(w, gym.id).map(row => [row.id, row.providerId, row.cancelled])).toEqual([
      [ids[0], 'gym_20261007T140000Z', true], [ids[1], 'gym_20261009T140000Z', true], [ids[2], 'gym_20261012T140000Z', false],
    ]);
    expect(titles('2026-10-07')).toEqual([]);
    expect(titles('2026-10-13')).toEqual(['Gym 9:00 AM']);
  });

  test('an occurrence a failed change holds keeps its place and its id when Google sends its own, through a full read too', async () => {
    const {w, google, run, item, titles, command, source} = await calendarWorld();
    await run();
    // Refused before Google's id for the occurrence was known.
    google.fault({method: 'GET', path: /\/events\/gym\/instances/, response: conflict});
    const moved = updateItem(w.store, item('gym').id, itemUpdateInput.parse({
      changes: {starts_at: zoned('2026-10-08', '07:00'), ends_at: zoned('2026-10-08', '08:00')}, scope: 'this', occurrence_start: zoned('2026-10-07', '07:00'),
    }));
    await run();
    expect(command(moved.id).state).toBe('failed');
    const [before] = occurrences(w, item('gym').id);
    expect(before!.providerId).toMatch(/^local-/);
    google.put(PERSONAL, {id: 'gym_20261007T140000Z', recurringEventId: 'gym', originalStartTime: {dateTime: zoned('2026-10-07', '07:00')}, status: 'cancelled'});
    for (const wait of [3600_000, 25 * 3600_000]) {
      w.advance(wait);
      await run();
      expect(sourceList(w.store).find(row => row.id === source.id)!.health.state).toBe('healthy');
      expect(occurrences(w, item('gym').id)).toEqual([before]);
      expect(titles('2026-10-08')).toEqual(['Gym 7:00 AM']);
    }
  });

  test('Google\'s own kinds of event are shown, never written', async () => {
    const {w, google, run, item} = await calendarWorld();
    google.put(PERSONAL, {id: 'birthday1', summary: 'Sam\'s birthday', eventType: 'birthday', start: {date: '2026-10-20'}, end: {date: '2026-10-21'}, recurrence: ['RRULE:FREQ=YEARLY']});
    await run();
    expect(item('birthday1').readOnly).toBe(true);
    expect(item('birthday1').birthday).toBe(true);
    expect(item('gym').birthday).toBe(false);
    expect(() => updateItem(w.store, item('birthday1').id, itemUpdateInput.parse({changes: {title: 'x'}}))).toThrow(/be changed here/);
  });

  test('a calendar without event labels: an event\'s own colour reads from Google\'s colorId and is written back only when it changes', async () => {
    const {w, google, run, item, calendar, command, day} = await calendarWorld();
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, colorId: '1'});
    await run();
    // Lavender (1). Gym has none, so it takes its calendar's.
    expect(day('2026-10-09').map(entry => [entry.title, entry.colour])).toEqual([['Gym', null], ['Dinner with Sam', 'lavender']]);
    expect(calendarList(w.store).find(row => row.name === 'Personal')!.event_colours).toEqual([...EVENT_COLOR_ID_COLOURS]);
    // Another change leaves Google's colour alone.
    const renamed = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {title: 'Dinner with Sam and Jo'}}));
    await run();
    expect(command(renamed.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'dinner')!.colorId).toBe('1');
    // Colour: Blueberry (9). None again clears it. Cocoa has no colorId, so it isn't offered.
    expect(() => updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {colour: 'cocoa'}}))).toThrow('Personal has no Cocoa in Google Calendar.');
    const coloured = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {colour: 'blueberry'}}));
    await run();
    expect(command(coloured.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'dinner')!.colorId).toBe('9');
    const cleared = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {colour: null}}));
    await run();
    expect(command(cleared.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'dinner')!.colorId).toBeUndefined();
    // One occurrence of a series alone, and a new event with a colour.
    const gym = updateItem(w.store, item('gym').id, itemUpdateInput.parse({changes: {colour: 'basil'}, scope: 'this', occurrence_start: zoned('2026-10-09', '07:00')}));
    await run();
    expect(command(gym.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'gym_20261009T140000Z')).toMatchObject({colorId: '10'});
    expect(google.event(PERSONAL, 'gym')!.colorId).toBeUndefined();
    const created = createItem(w.store, itemCreateInput.parse({
      kind: 'event', calendar_id: calendar(PERSONAL).id, title: 'Coffee', colour: 'banana', starts_at: zoned('2026-10-08', '10:00'), ends_at: zoned('2026-10-08', '10:30'),
    }));
    await run();
    const row = w.store.db.select().from(t.items).where(eq(t.items.id, created.targetId)).get()!;
    expect(google.event(PERSONAL, row.providerId)).toMatchObject({summary: 'Coffee', colorId: '5'});
    w.advance(25 * 3600_000);
    await run();
    expect(day('2026-10-09').map(entry => [entry.title, entry.colour])).toEqual([['Gym', 'basil'], ['Dinner with Sam and Jo', null]]);
    expect(day('2026-10-08').find(entry => entry.title === 'Coffee')!.colour).toBe('banana');
    // No event label was ever written: the query asked for none.
    expect(google.requests.some(request => request.query.get('eventLabelVersion') !== null)).toBe(false);
  });

  test('a calendar with event labels: all 24 colours, read from the label and written as it, a label new to Setpoint read again', async () => {
    const {w, google, run, item, calendar, command, day} = await calendarWorld();
    google.setLabels(PERSONAL, 'google');
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, eventLabelId: 'label-radicchio'});
    await run();
    expect(calendarList(w.store).find(row => row.name === 'Personal')!.event_colours).toEqual([...EVENT_COLOUR_ORDER]);
    // Radicchio has no colorId: the label alone says it.
    expect(day('2026-10-09').map(entry => [entry.title, entry.colour])).toEqual([['Gym', null], ['Dinner with Sam', 'radicchio']]);
    // A change of something else leaves the label alone.
    const renamed = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {title: 'Dinner with Sam and Jo'}}));
    await run();
    expect(command(renamed.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'dinner')).toMatchObject({eventLabelId: 'label-radicchio'});
    // Cocoa goes as its label (eventLabelVersion=1). Tomato, one of the eleven, takes its colorId too, as Google keeps them.
    for (const [colour, colorId] of [['cocoa', undefined], ['tomato', '11']] as const) {
      const picked = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {colour}}));
      await run();
      expect(command(picked.id).state).toBe('confirmed');
      expect(google.requests.filter(request => request.method === 'PATCH').at(-1)!.query.get('eventLabelVersion')).toBe('1');
      expect(google.event(PERSONAL, 'dinner')).toMatchObject({eventLabelId: `label-${colour}`});
      expect(google.event(PERSONAL, 'dinner')!.colorId).toBe(colorId);
    }
    const cleared = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {colour: null}}));
    await run();
    expect(command(cleared.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'dinner')!.eventLabelId).toBeUndefined();
    // A new event in Amethyst, and a colour of the user's own the calendar has no label for, refused.
    const created = createItem(w.store, itemCreateInput.parse({
      kind: 'event', calendar_id: calendar(PERSONAL).id, title: 'Coffee', colour: 'amethyst', starts_at: zoned('2026-10-08', '10:00'), ends_at: zoned('2026-10-08', '10:30'),
    }));
    await run();
    const row = w.store.db.select().from(t.items).where(eq(t.items.id, created.targetId)).get()!;
    expect(google.event(PERSONAL, row.providerId)).toMatchObject({summary: 'Coffee', eventLabelId: 'label-amethyst'});
    expect(() => updateItem(w.store, item('gym').id, itemUpdateInput.parse({changes: {colour: '#1f6e8c'}}))).toThrow('Personal has no colour #1f6e8c in Google Calendar.');
    // The owner adds a label of their own in Google's app and uses it: the next sync reads the labels
    // again, and it's offered.
    google.setLabels(PERSONAL, [...['radicchio', 'tomato'].map(name => ({id: `label-${name}`, backgroundColor: GOOGLE_COLOURS[name as 'tomato']})), {id: 'label-gym', backgroundColor: '#1f6e8c', name: 'Gym'}]);
    google.put(PERSONAL, {...google.event(PERSONAL, 'gym')!, eventLabelId: 'label-gym'});
    w.advance(16 * 60_000);
    await run();
    expect(item('gym').colour).toBe('#1f6e8c');
    expect(calendarList(w.store).find(row => row.name === 'Personal')!.event_colours).toEqual(['radicchio', 'tomato', '#1f6e8c']);
  });

  test('a consent without calendar read: Google refuses the labels, events take colorIds, and the account stays healthy', async () => {
    const {w, google, run, item, command, source} = await calendarWorld();
    google.setLabels(PERSONAL, 'google');
    google.refuseCalendarRead();
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, colorId: '3', eventLabelId: 'label-grape'});
    await run();
    expect(item('dinner').colour).toBe('grape');
    expect(calendarList(w.store).find(row => row.name === 'Personal')!.event_colours).toEqual([...EVENT_COLOR_ID_COLOURS]);
    expect(sourceList(w.store).find(row => row.id === source.id)!.health.state).toBe('healthy');
    const picked = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {colour: 'sage'}}));
    await run();
    expect(command(picked.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'dinner')).toMatchObject({colorId: '2'});
    // Asked once, not on every sync after.
    const asked = () => google.requests.filter(request => request.method === 'GET' && request.path.endsWith(`/calendars/${encodeURIComponent(PERSONAL)}`)).length;
    const before = asked();
    w.advance(16 * 60_000);
    await run();
    expect(asked()).toBe(before);
  });

  test('a description is written to Google only when it changes, as given; null clears it; a new event carries its own', async () => {
    const {w, google, run, item, calendar, command, day} = await calendarWorld();
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, description: GOOGLE_DESCRIPTION});
    await run();
    // Another change leaves Google's description as it is.
    const renamed = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {title: 'Dinner with Sam and Jo'}}));
    await run();
    expect(command(renamed.id).state).toBe('confirmed');
    expect(google.patches.at(-1)).not.toHaveProperty('description');
    expect(google.event(PERSONAL, 'dinner')!.description).toBe(GOOGLE_DESCRIPTION);
    // A change goes as given, and shows at once.
    const changed = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {description: '<b>Table for three</b><br>Ask for the patio'}}));
    expect(day('2026-10-09').find(entry => entry.id === item('dinner').id)!.description).toBe('<b>Table for three</b><br>Ask for the patio');
    await run();
    expect(command(changed.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'dinner')!.description).toBe('<b>Table for three</b><br>Ask for the patio');
    // Cleared: null deletes the field at Google (its patch semantics), and an empty one is none too.
    const cleared = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {description: null}}));
    await run();
    expect(command(cleared.id).state).toBe('confirmed');
    expect(google.patches.at(-1)).toMatchObject({description: null});
    expect(google.event(PERSONAL, 'dinner')).not.toHaveProperty('description');
    const emptied = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {description: ''}}));
    expect(item('dinner').description).toBeNull();
    await run();
    expect(command(emptied.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'dinner')).not.toHaveProperty('description');
    const created = createItem(w.store, itemCreateInput.parse({
      kind: 'event', calendar_id: calendar(PERSONAL).id, title: 'Coffee', description: '<i>Bring the notes</i>', starts_at: zoned('2026-10-08', '10:00'), ends_at: zoned('2026-10-08', '10:30'),
    }));
    await run();
    const row = w.store.db.select().from(t.items).where(eq(t.items.id, created.targetId)).get()!;
    expect(google.event(PERSONAL, row.providerId)).toMatchObject({summary: 'Coffee', description: '<i>Bring the notes</i>'});
    w.advance(25 * 3600_000);
    await run();
    expect(day('2026-10-08').find(entry => entry.title === 'Coffee')!.description).toBe('<i>Bring the notes</i>');
    expect(day('2026-10-09').find(entry => entry.title === 'Dinner with Sam and Jo')!.description).toBeNull();
  });

  test('a series\' description goes with its occurrences: one changed alone is written on that occurrence, and the new series of This and following carries the series\' own', async () => {
    const {w, google, run, item, command} = await calendarWorld();
    google.put(PERSONAL, {...google.event(PERSONAL, 'gym')!, description: 'Locker <b>114</b>'});
    await run();
    const one = updateItem(w.store, item('gym').id, itemUpdateInput.parse({changes: {description: 'Pool day'}, scope: 'this', occurrence_start: zoned('2026-10-09', '07:00')}));
    await run();
    expect(command(one.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'gym_20261009T140000Z')).toMatchObject({description: 'Pool day'});
    expect(google.event(PERSONAL, 'gym')!.description).toBe('Locker <b>114</b>');
    const moved = updateItem(w.store, item('gym').id, itemUpdateInput.parse({
      changes: {starts_at: zoned('2026-10-15', '07:00'), ends_at: zoned('2026-10-15', '08:00')}, scope: 'following', occurrence_start: zoned('2026-10-14', '07:00'),
    }));
    await run();
    expect(command(moved.id).state).toBe('confirmed');
    const series = google.events(PERSONAL).filter(event => event.summary === 'Gym' && event.recurrence && event.id !== 'gym');
    expect(series).toEqual([expect.objectContaining({description: 'Locker <b>114</b>'})]);
  });

  test('a description change Google refuses is kept in place through a sync, as any held change is; Move back restores Google\'s', async () => {
    const {w, google, run, item, command} = await calendarWorld();
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, description: GOOGLE_DESCRIPTION});
    await run();
    google.fault({method: 'PATCH', path: /\/events\/dinner$/, response: conflict});
    const changed = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {description: 'Ask for the patio'}}));
    await run();
    expect(command(changed.id).state).toBe('failed');
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, description: 'Changed in Google'});
    w.advance(25 * 3600_000);
    await run();
    expect(item('dinner').description).toBe('Ask for the patio');
    moveBackCommand(w.store, changed.id);
    expect(item('dinner').description).toBe(GOOGLE_DESCRIPTION);
    w.advance(25 * 3600_000);
    await run();
    expect(item('dinner').description).toBe('Changed in Google');
  });

  test('an event\'s Time to Leave reads from its private property, is written with every change, and is off for a new event', async () => {
    const {w, google, run, item, calendar, command} = await calendarWorld();
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, extendedProperties: {private: {setpointTimeToLeave: 'on'}}});
    await run();
    expect([item('dinner').leaveReminder, item('gym').leaveReminder]).toEqual([true, false]);
    // Taken off: "off", since Google's patch would keep a property left out.
    const off = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {leave_reminder: false}}));
    await run();
    expect(command(off.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'dinner')!.extendedProperties).toEqual({private: {setpointTimeToLeave: 'off', setpointLeaveBuffer: 'settings'}});
    expect(item('dinner').leaveReminder).toBe(false);
    // One occurrence of a series alone.
    const gym = updateItem(w.store, item('gym').id, itemUpdateInput.parse({changes: {leave_reminder: true, place: 'Iron Works Gym'}, scope: 'this', occurrence_start: zoned('2026-10-09', '07:00')}));
    await run();
    expect(command(gym.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'gym_20261009T140000Z')!.extendedProperties).toEqual({private: {setpointTimeToLeave: 'on', setpointLeaveBuffer: 'settings'}});
    expect(google.event(PERSONAL, 'gym')!.extendedProperties).toBeUndefined();
    // A new event has none unless asked for.
    const created = createItem(w.store, itemCreateInput.parse({
      kind: 'event', calendar_id: calendar(PERSONAL).id, title: 'Coffee', place: 'Blue Door', starts_at: zoned('2026-10-08', '10:00'), ends_at: zoned('2026-10-08', '10:30'),
    }));
    await run();
    const row = w.store.db.select().from(t.items).where(eq(t.items.id, created.targetId)).get()!;
    expect([row.leaveReminder, google.event(PERSONAL, row.providerId)!.extendedProperties]).toEqual([false, {private: {setpointTimeToLeave: 'off', setpointLeaveBuffer: 'settings'}}]);
    // … and one asked for is created with it.
    const asked = createItem(w.store, itemCreateInput.parse({
      kind: 'event', calendar_id: calendar(PERSONAL).id, title: 'Lunch', place: 'Blue Door', leave_reminder: true, starts_at: zoned('2026-10-08', '12:00'), ends_at: zoned('2026-10-08', '13:00'),
    }));
    await run();
    const lunch = w.store.db.select().from(t.items).where(eq(t.items.id, asked.targetId)).get()!;
    expect([lunch.leaveReminder, google.event(PERSONAL, lunch.providerId)!.extendedProperties]).toEqual([true, {private: {setpointTimeToLeave: 'on', setpointLeaveBuffer: 'settings'}}]);
  });

  test('an event\'s own Time to Leave buffer round-trips through a second private property, an exception keeps its own, and an event without it follows Settings', async () => {
    const {w, google, run, item, command} = await calendarWorld();
    // Only Time to Leave's property, as every event had before: it follows Settings.
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, extendedProperties: {private: {setpointTimeToLeave: 'on'}}});
    await run();
    expect([item('dinner').leaveReminder, item('dinner').leaveBuffer]).toEqual([true, null]);
    // Its own, as Google keeps it; one that isn't a whole minute from 0 to 120 follows Settings.
    for (const [kept, read] of [['15', 15], ['0', 0], ['120', 120], ['settings', null], ['150', null], ['-5', null], ['12.5', null], ['soon', null]] as const) {
      google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, extendedProperties: {private: {setpointTimeToLeave: 'on', setpointLeaveBuffer: kept}}});
      w.advance(25 * 3600_000);
      await run();
      expect([kept, item('dinner').leaveBuffer]).toEqual([kept, read]);
    }
    // Set here: written beside Time to Leave's, and back to Settings' as "settings", since Google's patch would keep one left out.
    const own = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {leave_buffer: 17}}));
    expect(item('dinner').leaveBuffer).toBe(17);
    await run();
    expect(command(own.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'dinner')!.extendedProperties).toEqual({private: {setpointTimeToLeave: 'on', setpointLeaveBuffer: '17'}});
    const back = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {leave_buffer: null}}));
    await run();
    expect(command(back.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'dinner')!.extendedProperties).toEqual({private: {setpointTimeToLeave: 'on', setpointLeaveBuffer: 'settings'}});
    expect(item('dinner').leaveBuffer).toBeNull();
    // One occurrence of a series with its own; the series keeps none, and a sync reads the exception's back.
    const gym = updateItem(w.store, item('gym').id, itemUpdateInput.parse({changes: {leave_reminder: true, leave_buffer: 30, place: 'Iron Works Gym'}, scope: 'this', occurrence_start: zoned('2026-10-09', '07:00')}));
    await run();
    expect(command(gym.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'gym_20261009T140000Z')!.extendedProperties).toEqual({private: {setpointTimeToLeave: 'on', setpointLeaveBuffer: '30'}});
    expect(google.event(PERSONAL, 'gym')!.extendedProperties).toBeUndefined();
    w.advance(25 * 3600_000);
    await run();
    expect([item('gym_20261009T140000Z').leaveBuffer, item('gym').leaveBuffer]).toEqual([30, null]);
    // Past 2 hours is refused before it's sent.
    expect(itemUpdateInput.safeParse({changes: {leave_buffer: 121}}).success).toBe(false);
  });

  test('a move to another calendar: events.move with the etag, then the rest of the change there; the mirror follows', async () => {
    const {w, google, run, item, calendar, command, day, titles} = await calendarWorld();
    google.addCalendar({id: CLASSES, summary: 'Classes', backgroundColor: '#9fe1e7'});
    await run();
    const etag = item('dinner').etag;
    const moved = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {calendar_id: calendar(CLASSES).id, title: 'Dinner with Sam and Jo'}}));
    // At once, pending, in its new calendar.
    expect(day('2026-10-09').find(entry => entry.title === 'Dinner with Sam and Jo')).toMatchObject({calendar_id: calendar(CLASSES).id, command: {state: 'pending'}});
    await run();
    expect(command(moved.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    const move = google.requests.find(request => request.path.endsWith('/events/dinner/move'))!;
    expect([move.method, move.query.get('destination'), move.headers['if-match']]).toEqual(['POST', CLASSES, etag]);
    expect(google.event(CLASSES, 'dinner')).toMatchObject({summary: 'Dinner with Sam and Jo', status: 'confirmed'});
    expect(google.event(PERSONAL, 'dinner')!.status).toBe('cancelled');
    // After a full read of both calendars, one Dinner, in Classes.
    w.advance(25 * 3600_000);
    await run();
    expect(titles('2026-10-09')).toEqual(['Gym 7:00 AM', 'Dinner with Sam and Jo 7:00 PM']);
    expect(day('2026-10-09').find(entry => entry.title === 'Dinner with Sam and Jo')!.calendar_id).toBe(calendar(CLASSES).id);
  });

  test('a move takes an event\'s colour to the other calendar\'s own label, as labels are each calendar\'s; one it has no label for is left to Google', async () => {
    const {w, google, run, item, calendar, command} = await calendarWorld();
    google.addCalendar({id: CLASSES, summary: 'Classes', backgroundColor: '#9fe1e7'});
    google.setLabels(PERSONAL, [...Object.entries(GOOGLE_COLOURS).map(([name, hex]) => ({id: `personal-${name}`, backgroundColor: hex})), {id: 'personal-own', backgroundColor: '#1f6e8c'}]);
    google.setLabels(CLASSES, 'google', 'classes');
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, eventLabelId: 'personal-cocoa'});
    google.put(PERSONAL, {id: 'lunch', summary: 'Lunch', start: {dateTime: zoned('2026-10-08', '12:00')}, end: {dateTime: zoned('2026-10-08', '13:00')}, eventLabelId: 'personal-own'});
    await run();
    expect([item('dinner').colour, item('lunch').colour]).toEqual(['cocoa', '#1f6e8c']);
    const moved = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {calendar_id: calendar(CLASSES).id}}));
    await run();
    expect(command(moved.id).state).toBe('confirmed');
    expect(google.event(CLASSES, 'dinner')).toMatchObject({eventLabelId: 'classes-cocoa'});
    const lunch = updateItem(w.store, item('lunch').id, itemUpdateInput.parse({changes: {calendar_id: calendar(CLASSES).id}}));
    await run();
    expect(command(lunch.id).state).toBe('confirmed');
    expect(google.event(CLASSES, 'lunch')).toMatchObject({eventLabelId: 'personal-own'});
    expect(google.requests.filter(request => request.method === 'PATCH' && request.path.endsWith('/events/lunch'))).toEqual([]);
  });

  test('a move whose answer was lost: the retry finds the event already in the other calendar, and moves nothing twice', async () => {
    const {w, google, run, item, calendar, command} = await calendarWorld();
    google.addCalendar({id: CLASSES, summary: 'Classes', backgroundColor: '#9fe1e7'});
    await run();
    google.fault({method: 'POST', path: /\/events\/dinner\/move/, response: {status: 503, body: {error: {code: 503, message: 'Backend Error', errors: [{reason: 'backendError'}]}}}});
    const moved = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {calendar_id: calendar(CLASSES).id}}));
    await run();
    expect(command(moved.id).state).toBe('pending');
    // Google had moved it before its answer was lost.
    const dinner = google.event(PERSONAL, 'dinner')!;
    google.put(CLASSES, dinner);
    google.put(PERSONAL, {...dinner, status: 'cancelled'});
    w.advance(30_000);
    await run();
    expect(command(moved.id)).toMatchObject({state: 'confirmed', providerMessage: null});
    const calls = google.requests.filter(request => request.path.includes('/events/dinner')).map(request => `${request.method} ${decodeURIComponent(request.path.replace(/^\/calendar\/v3\/calendars\//, ''))}`);
    expect(calls).toEqual([`POST ${PERSONAL}/events/dinner/move`, `POST ${PERSONAL}/events/dinner/move`, `GET ${CLASSES}/events/dinner`]);
    expect(google.events(CLASSES).filter(event => event.summary === 'Dinner with Sam')).toHaveLength(1);
    expect(item('dinner')).toBeUndefined();
    expect(w.store.db.select().from(t.items).where(eq(t.items.providerId, 'dinner')).get()).toMatchObject({calendarId: calendar(CLASSES).id, etag: google.event(CLASSES, 'dinner')!.etag});
  });

  test('a move refused with 412 (changed elsewhere) or 409 fails in place in Google\'s words; Move back and Try again', async () => {
    const {w, google, run, item, calendar, command, day} = await calendarWorld();
    google.addCalendar({id: CLASSES, summary: 'Classes', backgroundColor: '#9fe1e7'});
    await run();
    const dinnerId = item('dinner').id;
    google.put(PERSONAL, {...google.event(PERSONAL, 'dinner')!, summary: 'Dinner with Sam (moved inside)'});
    const stale = updateItem(w.store, dinnerId, itemUpdateInput.parse({changes: {calendar_id: calendar(CLASSES).id}}));
    await run();
    expect(command(stale.id)).toMatchObject({state: 'failed', providerMessage: 'Precondition Failed (412 Precondition Failed)'});
    expect(google.event(PERSONAL, 'dinner')!.status).toBe('confirmed');
    expect(google.event(CLASSES, 'dinner')).toBeUndefined();
    // In place: shown in Classes, failed, until Move back.
    expect(day('2026-10-09').find(entry => entry.id === dinnerId)).toMatchObject({calendar_id: calendar(CLASSES).id, command: {state: 'failed', can_move_back: true}});
    moveBackCommand(w.store, stale.id);
    expect(day('2026-10-09').find(entry => entry.id === dinnerId)!.calendar_id).toBe(calendar(PERSONAL).id);
    // Setpoint catches up with the change made elsewhere, then a 409 fails the next move. Try again takes it.
    w.advance(16 * 60_000);
    await run();
    google.fault({method: 'POST', path: /\/events\/dinner\/move/, response: conflict});
    const again = updateItem(w.store, dinnerId, itemUpdateInput.parse({changes: {calendar_id: calendar(CLASSES).id}}));
    await run();
    expect(command(again.id)).toMatchObject({state: 'failed', providerMessage: 'The requested event was modified by another client. (409 Conflict)'});
    retryCommand(w.store, again.id);
    await run();
    expect(command(again.id).state).toBe('confirmed');
    expect(google.event(CLASSES, 'dinner')).toMatchObject({summary: 'Dinner with Sam (moved inside)', status: 'confirmed'});
  });

  test('a repeating event moves as a series: All events moves it whole, This and following starts a new one there, one occurrence is refused', async () => {
    const {w, google, run, item, calendar, command, titles, day} = await calendarWorld();
    google.addCalendar({id: CLASSES, summary: 'Classes', backgroundColor: '#9fe1e7'});
    await run();
    const classes = calendar(CLASSES).id;
    // Google refuses to move one occurrence (cannotChangeOrganizerOfInstance), so Setpoint does before asking.
    expect(() => updateItem(w.store, item('gym').id, itemUpdateInput.parse({changes: {calendar_id: classes}, scope: 'this', occurrence_start: zoned('2026-10-09', '07:00')}))).toThrow(/only as a series/);
    // This and following from Fri, Oct 9: the series ends before it in Personal and goes on in Classes.
    const following = updateItem(w.store, item('gym').id, itemUpdateInput.parse({changes: {calendar_id: classes}, scope: 'following', occurrence_start: zoned('2026-10-09', '07:00')}));
    await run();
    expect(command(following.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'gym')!.recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261009T135959Z']);
    expect(google.events(CLASSES).filter(event => event.summary === 'Gym')).toEqual([expect.objectContaining({recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR'], start: {dateTime: zoned('2026-10-09', '07:00'), timeZone: 'America/Los_Angeles'}})]);
    w.advance(25 * 3600_000);
    await run();
    expect(day('2026-10-07').map(entry => [entry.title, entry.calendar_id])).toEqual([['Gym', calendar(PERSONAL).id]]);
    expect(day('2026-10-12').map(entry => [entry.title, entry.calendar_id])).toEqual([['Columbus Day', calendar(HOLIDAYS).id], ['Gym', classes]]);
    // All events: the Personal part, with an occurrence changed on its own, moves whole.
    const lone = updateItem(w.store, item('gym').id, itemUpdateInput.parse({changes: {title: 'Gym (legs)'}, scope: 'this', occurrence_start: zoned('2026-10-05', '07:00')}));
    await run();
    expect(command(lone.id).state).toBe('confirmed');
    const all = updateItem(w.store, item('gym').id, itemUpdateInput.parse({changes: {calendar_id: classes}, scope: 'all', occurrence_start: zoned('2026-10-07', '07:00')}));
    expect(day('2026-10-05').map(entry => [entry.title, entry.calendar_id])).toEqual([['Gym (legs)', classes]]);
    await run();
    expect(command(all.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'gym')!.status).toBe('cancelled');
    expect(google.event(CLASSES, 'gym')).toMatchObject({status: 'confirmed', recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261009T135959Z']});
    w.advance(25 * 3600_000);
    await run();
    expect(titles('2026-10-05')).toEqual(['Gym (legs) 7:00 AM']);
    expect(day('2026-10-07').map(entry => [entry.title, entry.calendar_id])).toEqual([['Gym', classes]]);
  });
});

describe('a calendar\'s colour, written to Google', () => {
  const forbidden = {status: 403, body: {error: {code: 403, message: 'The caller does not have permission', errors: [{domain: 'global', reason: 'forbidden'}]}}};

  test('picked in Settings: shown at once, pending until Google confirms, written as its colorId and palette hex, and read back as the same colour', async () => {
    const {w, google, run, calendar, command} = await calendarWorld();
    await run();
    expect(calendar(PERSONAL).colour).toBe('blueberry');
    const picked = setCalendarColour(w.store, calendar(PERSONAL).id, 'grape');
    expect(calendar(PERSONAL).colour).toBe('grape');
    expect(calendarList(w.store).find(entry => entry.name === 'Personal')!.command).toMatchObject({state: 'pending', kind: 'calendar_colour', target: 'calendar'});
    expect(() => setCalendarColour(w.store, calendar(PERSONAL).id, 'basil')).toThrow(/still waiting/);
    await run();
    expect(command(picked.id).state).toBe('confirmed');
    const patch = google.requests.find(request => request.method === 'PATCH' && request.path.endsWith(`/users/me/calendarList/${encodeURIComponent(PERSONAL)}`))!;
    expect(patch.query.get('colorRgbFormat')).toBe('true');
    expect(patch.body).toEqual({colorId: '23', backgroundColor: '#cd74e6', foregroundColor: '#000000'});
    // The next sync reads Google's colour back: still Grape, nothing pending, nothing more written.
    w.advance(16 * 60_000);
    await run();
    expect(calendarList(w.store).find(entry => entry.name === 'Personal')).toMatchObject({colour: 'grape', command: null});
    expect(google.requests.filter(request => request.method === 'PATCH')).toHaveLength(1);
    // A colour changed in Google's own app arrives with the next sync: one of its palette, then one of the user's own.
    Object.assign(google.calendar(PERSONAL)!, {colorId: '8', backgroundColor: '#16a765'});
    w.advance(16 * 60_000);
    await run();
    expect(calendar(PERSONAL).colour).toBe('basil');
    Object.assign(google.calendar(PERSONAL)!, {colorId: '16', backgroundColor: '#2A7F62'});
    w.advance(16 * 60_000);
    await run();
    expect(calendar(PERSONAL).colour).toBe('#2a7f62');
    expect(google.requests.filter(request => request.method === 'PATCH')).toHaveLength(1);
  });

  test('a colour an earlier build wrote is read as the nearest of Google\'s and written back to Google once', async () => {
    const {w, google, run, calendar} = await calendarWorld();
    Object.assign(google.calendar(PERSONAL)!, {colorId: '12', backgroundColor: '#f5ab77'});
    await run();
    expect(calendar(PERSONAL).colour).toBe('mango');
    await run();
    expect(google.calendar(PERSONAL)).toMatchObject({colorId: '6', backgroundColor: '#ffad46'});
    w.advance(16 * 60_000);
    await run();
    expect(calendarList(w.store).find(entry => entry.name === 'Personal')).toMatchObject({colour: 'mango', command: null});
    expect(google.requests.filter(request => request.method === 'PATCH')).toHaveLength(1);
  });

  test('refused by Google: failed in place with Google\'s words, kept through a sync; Move back restores it, Try again sends it again', async () => {
    const {w, google, run, calendar, command} = await calendarWorld();
    await run();
    google.fault({method: 'PATCH', path: /\/users\/me\/calendarList\//, response: forbidden});
    const picked = setCalendarColour(w.store, calendar(PERSONAL).id, 'mango');
    await run();
    expect(command(picked.id)).toMatchObject({state: 'failed', providerMessage: 'The caller does not have permission (403 Forbidden)'});
    w.advance(16 * 60_000);
    await run();
    expect(calendarList(w.store).find(entry => entry.name === 'Personal')).toMatchObject({
      colour: 'mango', command: {state: 'failed', provider: 'google_calendar', can_retry: true, can_move_back: true, provider_message: 'The caller does not have permission (403 Forbidden)'},
    });
    expect(google.calendar(PERSONAL)!.backgroundColor).toBe('#4986e7');
    moveBackCommand(w.store, picked.id);
    expect(calendarList(w.store).find(entry => entry.name === 'Personal')).toMatchObject({colour: 'blueberry', command: null});
    // Again, refused once more, then Try again: Google takes it.
    google.fault({method: 'PATCH', path: /\/users\/me\/calendarList\//, response: forbidden});
    const again = setCalendarColour(w.store, calendar(PERSONAL).id, 'mango');
    await run();
    expect(command(again.id).state).toBe('failed');
    retryCommand(w.store, again.id);
    await run();
    expect(command(again.id).state).toBe('confirmed');
    expect(google.calendar(PERSONAL)!.backgroundColor).toBe('#ffad46');
  });

  test('a consent without calendar-list write (an older consent\'s tokens) fails only the colour, in place, saying to reconnect; the account stays healthy and events still write', async () => {
    const {w, google, run, calendar, command, item, source, gmail} = await calendarWorld();
    const push = await pushedDevice(w.store);
    await run();
    const scope = {status: 403, body: {error: {code: 403, message: 'Request had insufficient authentication scopes.', errors: [{domain: 'global', reason: 'insufficientPermissions'}], status: 'PERMISSION_DENIED'}}};
    google.fault({method: 'PATCH', path: /\/users\/me\/calendarList\//, response: scope});
    const picked = setCalendarColour(w.store, calendar(PERSONAL).id, 'grape');
    await run();
    const words = 'Request had insufficient authentication scopes. Reconnect this Google account in Settings › Accounts to allow colour changes. (403 Forbidden)';
    expect(command(picked.id)).toMatchObject({state: 'failed', providerMessage: words});
    expect(calendarList(w.store).find(entry => entry.name === 'Personal')).toMatchObject({colour: 'grape', command: {state: 'failed', can_retry: true, can_move_back: true}});
    const health = (id: number) => sourceList(w.store).find(row => row.id === id)!.health.state;
    expect([health(source.id), health(gmail.id)]).toEqual(['healthy', 'healthy']);
    expect(push.pushed).toEqual([]);
    // An event write on the same account still goes through.
    const renamed = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {title: 'Dinner at Blue Door'}}));
    await run();
    expect(command(renamed.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'dinner')!.summary).toBe('Dinner at Blue Door');
    // Change back restores the colour. After a reconnect, Try again would send it again.
    moveBackCommand(w.store, picked.id);
    expect(calendar(PERSONAL).colour).toBe('blueberry');
  });
});

describe('Google\'s errors', () => {
  test('a revoked consent is needs reconnect (once, by push) until Gmail is reconnected', async () => {
    const {w, google, run, source, account} = await calendarWorld();
    const push = await pushedDevice(w.store);
    await run();
    google.revoke();
    w.advance(16 * 60_000);
    await run();
    const health = () => sourceList(w.store).find(row => row.id === source.id)!.health;
    expect(health()).toMatchObject({state: 'needs_reconnect', reason: 'Google refused Setpoint\'s access: Token has been expired or revoked. (invalid_grant) (400 Bad Request)'});
    expect(push.shown().map(shown => [shown.title, shown.navigate])).toEqual([['Personal needs sign-in', 'https://setpoint.example.com/settings/accounts']]);
    w.advance(60 * 60_000);
    await run();
    expect(push.pushed).toHaveLength(1);
    // Reconnecting Gmail reconnects Calendar: one consent, written to both.
    connectPersonal(w.store, account.id);
    expect(health().state).not.toBe('needs_reconnect');
  });

  test('429 waits for Retry-After; a hung Google is a timeout, retried', async () => {
    const {w, google, run, item, command, restart} = await calendarWorld();
    await run();
    google.fault({method: 'PATCH', path: /\/events\/dinner$/, response: {status: 429, headers: {'retry-after': '120'}, body: {error: {code: 429, message: 'Rate Limit Exceeded', errors: [{reason: 'rateLimitExceeded'}]}}}});
    const renamed = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {title: 'Dinner at Blue Door'}}));
    await run();
    expect(command(renamed.id).state).toBe('pending');
    const job = () => w.store.db.select().from(t.jobs).where(eq(t.jobs.commandId, renamed.id)).get()!;
    expect(Date.parse(job().runAt) - w.store.now().getTime()).toBe(120_000);
    w.advance(120_000);
    // A short timeout for the hung PATCH only: the full sync and the retry take what they take.
    restart(null, 300);
    google.fault({method: 'PATCH', path: /\/events\/dinner$/, response: 'hang'});
    await run();
    expect(command(renamed.id).state).toBe('pending');
    expect(job().lastError).toMatch(/didn't answer in time/);
    restart(null);
    w.advance(60_000);
    await run();
    expect(command(renamed.id).state).toBe('confirmed');
    expect(google.event(PERSONAL, 'dinner')!.summary).toBe('Dinner at Blue Door');
  });

  test('403 rate limits wait; 403 forbidden is the provider\'s refusal', async () => {
    const {w, google, run, item, command} = await calendarWorld();
    await run();
    google.fault({method: 'PATCH', path: /\/events\/dinner$/, response: {status: 403, body: {error: {code: 403, message: 'Rate Limit Exceeded', errors: [{reason: 'userRateLimitExceeded'}]}}}});
    const renamed = updateItem(w.store, item('dinner').id, itemUpdateInput.parse({changes: {title: 'Dinner'}}));
    await run();
    expect(command(renamed.id).state).toBe('pending');
    w.advance(30_000);
    google.fault({method: 'PATCH', path: /\/events\/dinner$/, response: {status: 403, body: {error: {code: 403, message: 'You need to have writer access to this calendar.', errors: [{reason: 'requiredAccessLevel'}]}}}});
    await run();
    expect(command(renamed.id)).toMatchObject({state: 'failed', providerMessage: 'You need to have writer access to this calendar. (403 Forbidden)'});
  });
});

describe('sources', () => {
  test('Connect Gmail gives a Google account exactly one Calendar source (one consent), reconnecting keeps it, and there\'s one weather source', async () => {
    const {w, account, gmail, source} = await calendarWorld();
    expect(ensureCalendarSources(w.store)).toHaveLength(1);
    expect(connectPersonal(w.store, account.id)).toMatchObject({accountId: account.id, sourceIds: [gmail.id, source.id], created: false});
    expect(connectPersonal(w.store)).toMatchObject({accountId: account.id, sourceIds: [gmail.id, source.id], created: false});
    expect(ensureCalendarSources(w.store)).toEqual([]);
    expect(w.store.db.select().from(t.sources).all().map(row => [row.provider, row.accountId, row.syncMode, row.intervalSeconds])).toEqual([
      ['gmail', account.id, 'push', 300], ['google_calendar', account.id, 'push', 900], ['weather', null, 'poll', 1800],
    ]);
    // Both hold the consent, so Calendar refreshes its own tokens.
    expect([readSourceCredentials(w.store, gmail.id), readSourceCredentials(w.store, source.id)].map(credentials => credentials?.kind === 'oauth' && credentials.refresh_token)).toEqual(['refresh-personal', 'refresh-personal']);
  });

  test('the seed\'s dev sources stay the only ones', () => {
    const w = world({seed: true});
    expect(ensureCalendarSources(w.store)).toEqual([]);
  });
});
