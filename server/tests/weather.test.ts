// Weather as its own source against a fake Pirate Weather on 127.0.0.1, and calendar colours.
import {EVENT_COLOR_ID_COLOURS, EVENT_COLOUR_ORDER, GOOGLE_COLOURS, GOOGLE_COLOUR_NAMES, googleColourLabel} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import * as t from '../src/db/schema.ts';
import {CALENDAR_COLOR_IDS, calendarColourOf, EVENT_COLOR_IDS, eventColourOf, eventColoursOn, eventColourWrite, eventLabelsOf, foregroundFor, nearestGoogleColour, WRITTEN_BEFORE} from '../src/domain/colours.ts';
import {conditionOf, weatherAdapter} from '../src/providers/weather/index.ts';
import {weatherDays} from '../src/queries/items.ts';
import {sourceList} from '../src/queries/sources.ts';
import {writeSourceCredentials} from '../src/secrets/store.ts';
import {updateSettings} from '../src/settings.ts';
import {SyncEngine} from '../src/sync/engine.ts';
import {Adapters} from '../src/sync/registry.ts';
import {fakeServer, on} from './fakes/server.ts';
import {world} from './helpers.ts';

// Midnight Pacific on Oct 7, 8 and 9, as Dark Sky's day times.
const DAYS = [1791356400, 1791442800, 1791529200];

async function weatherWorld() {
  const w = world();
  const pirate = await fakeServer([
    on('GET', /^\/forecast\/([^/]+)\/([^/]+)$/, (_request, match) => {
      if (match[1] !== 'weather-key') return {status: 403, body: 'Forbidden'};
      return {status: 200, body: {
        timezone: 'America/Los_Angeles', latitude: 34.1016, longitude: -118.3267,
        daily: {data: [
          {time: DAYS[0], icon: 'clear-day', temperatureHigh: 78.4, temperatureLow: 60.6},
          {time: DAYS[1], icon: 'cloudy', temperatureHigh: 71.6, temperatureLow: 59.1},
          {time: DAYS[2], icon: 'rain', temperatureHigh: 64, temperatureLow: 55},
        ]},
      }};
    }),
  ]);
  const source = w.store.db.insert(t.sources).values({provider: 'weather', syncMode: 'poll', intervalSeconds: 1800, createdAt: w.store.now().toISOString()}).returning().get();
  const engine = new SyncEngine({store: w.store, adapters: new Adapters({weather: weatherAdapter({baseUrl: pirate.url})})});
  const run = async () => {
    await engine.tick();
    await engine.settled();
  };
  const health = () => sourceList(w.store).find(row => row.id === source.id)!.health;
  return {w, pirate, source, run, health, engine};
}

describe('weather', () => {
  test('day forecasts at Home, each on its own day', async () => {
    const {w, pirate, source, run, health} = await weatherWorld();
    writeSourceCredentials(w.store, source.id, {kind: 'api_key', key: 'weather-key'});
    updateSettings(w.store, {calendar: {home: {label: 'Home', address: '100 Example St', lat: 34.1016, lng: -118.3267}}});
    await run();
    expect(weatherDays(w.store, '2026-10-01', '2026-11-01', true)).toEqual([
      {date: '2026-10-07', condition: 'sun', high_f: 78, low_f: 61}, {date: '2026-10-08', condition: 'cloud', high_f: 72, low_f: 59}, {date: '2026-10-09', condition: 'rain', high_f: 64, low_f: 55},
    ]);
    expect(pirate.requests[0]!.path).toBe('/forecast/weather-key/34.1016%2C-118.3267');
    expect(pirate.requests[0]!.query.get('units')).toBe('us');
    expect(health().state).toBe('healthy');
  });

  test('a failed check fails, never passing old forecasts off as new, and never shows the key', async () => {
    const {w, pirate, source, run, health} = await weatherWorld();
    writeSourceCredentials(w.store, source.id, {kind: 'api_key', key: 'weather-key'});
    updateSettings(w.store, {calendar: {home: {label: 'Home', address: '100 Example St', lat: 34.1016, lng: -118.3267}}});
    pirate.fault({path: /forecast/, response: {status: 500, body: 'oops'}});
    await run();
    expect(health()).toMatchObject({state: 'failing', reason: 'Pirate Weather answered 500 Internal Server Error.'});
    expect(JSON.stringify(sourceList(w.store))).not.toContain('weather-key');
  });

  test('no key is needs reconnect; no Home is a failing check that says so; weather off checks nothing', async () => {
    const {w, pirate, source, run, health, engine} = await weatherWorld();
    updateSettings(w.store, {calendar: {home: {label: 'Home', address: '100 Example St', lat: 34.1016, lng: -118.3267}}});
    await run();
    expect(health()).toMatchObject({state: 'needs_reconnect', reason: 'Weather needs a Pirate Weather key.'});
    writeSourceCredentials(w.store, source.id, {kind: 'api_key', key: 'weather-key'});
    updateSettings(w.store, {calendar: {home: null}});
    // New credentials check at once (the API's PUT does the same).
    engine.checkNow(source.id);
    await run();
    expect(health()).toMatchObject({state: 'failing', reason: 'Set Home in Settings › Places for the forecast.'});
    updateSettings(w.store, {calendar: {weather: false}});
    w.advance(31 * 60_000);
    await run();
    expect(health().state).toBe('healthy');
    expect(pirate.requests).toHaveLength(0);
  });

  test.each([
    ['clear-day', 'sun'], ['clear-night', 'sun'], ['partly-cloudy-day', 'partly_cloudy'], ['partly-cloudy-night', 'partly_cloudy'], ['cloudy', 'cloud'],
    ['rain', 'rain'], ['snow', 'rain'], ['sleet', 'rain'], ['thunderstorm', 'rain'], ['something-new', 'cloud'],
  ])('%s is %s', (icon, condition) => {
    expect(conditionOf(icon)).toBe(condition);
  });
});

describe('a Google calendar\'s colour, the API\'s palette to the name Google\'s app shows', () => {
  // The two read on the real API: colorId 16 is the app's Blueberry, 21 its Radicchio.
  test.each([
    ['1', '#ac725e', 'cocoa'], ['2', '#d06b64', 'flamingo'], ['3', '#f83a22', 'tomato'], ['4', '#fa573c', 'tangerine'], ['5', '#ff7537', 'pumpkin'], ['6', '#ffad46', 'mango'],
    ['7', '#42d692', 'eucalyptus'], ['8', '#16a765', 'basil'], ['9', '#7bd148', 'pistachio'], ['10', '#b3dc6c', 'avocado'], ['11', '#fbe983', 'citron'], ['12', '#fad165', 'banana'],
    ['13', '#92e1c0', 'sage'], ['14', '#9fe1e7', 'peacock'], ['15', '#9fc6e7', 'cobalt'], ['16', '#4986e7', 'blueberry'], ['17', '#9a9cff', 'lavender'], ['18', '#b99aff', 'wisteria'],
    ['19', '#c2c2c2', 'graphite'], ['20', '#cabdbf', 'birch'], ['21', '#cca6ac', 'radicchio'], ['22', '#f691b2', 'cherry_blossom'], ['23', '#cd74e6', 'grape'], ['24', '#a47ae2', 'amethyst'],
  ])('colorId %s (%s) is %s', (colorId, hex, name) => {
    expect(calendarColourOf({colorId, backgroundColor: hex})).toEqual({colour: name, rewrite: false});
    expect(calendarColourOf({colorId, backgroundColor: hex.toUpperCase()})).toEqual({colour: name, rewrite: false});
  });
  // What Setpoint writes for a colour (the palette's hex) reads back as it, so a sync after a pick doesn't drift.
  test.each(GOOGLE_COLOUR_NAMES.map(name => [name]))('%s writes a colour that reads back as it', name => {
    expect(calendarColourOf({colorId: CALENDAR_COLOR_IDS[name].id, backgroundColor: CALENDAR_COLOR_IDS[name].hex})).toEqual({colour: name, rewrite: false});
  });
  // A colour of the user's own, set in Google's app, is kept as it is; Google files it under its nearest colorId.
  test.each([['16', '#2a7f62', '#2a7f62'], ['3', '#E0115F', '#e0115f']])('colorId %s with its own %s stays %s', (colorId, hex, kept) => {
    expect(calendarColourOf({colorId, backgroundColor: hex})).toEqual({colour: kept, rewrite: false});
  });
  test.each([[undefined, 'graphite'], ['16', 'blueberry'], ['99', 'graphite']])('no readable hex, colorId %s, is %s', (colorId, name) => {
    expect(calendarColourOf({colorId, backgroundColor: 'not a colour'}).colour).toBe(name);
  });
  // What earlier builds wrote (each identity swatch's Night token) is the nearest of Google's, written back once.
  test.each([
    ['#a3a4a8', 'graphite'], ['#8b8d92', 'graphite'], ['#71c9fa', 'peacock'], ['#f5ab77', 'mango'], ['#ff865b', 'pumpkin'], ['#73d4ac', 'eucalyptus'], ['#7cd591', 'basil'],
    ['#f7cd3a', 'citron'], ['#fd736d', 'flamingo'], ['#c8aefa', 'wisteria'], ['#74e9d6', 'eucalyptus'], ['#707277', 'graphite'], ['#7d7f84', 'graphite'], ['#57d4d4', 'eucalyptus'],
  ])('%s, written before, is %s and written back', (hex, name) => {
    expect(WRITTEN_BEFORE.has(hex)).toBe(true);
    expect(calendarColourOf({colorId: '1', backgroundColor: hex})).toEqual({colour: name, rewrite: true});
  });
  test('every one written before is listed', () => expect(WRITTEN_BEFORE.size).toBe(14));
  test.each([['#039be5', 'peacock'], ['#ad1457', 'radicchio'], ['#808080', 'graphite']])('the Google colour nearest %s is %s', (hex, name) => {
    expect(nearestGoogleColour(hex)).toBe(name);
  });
  test.each([['#9fe1e7', '#000000'], ['#fad165', '#000000'], ['#c2c2c2', '#000000'], ['#4986e7', '#000000'], ['#2a7f62', '#ffffff']])('text on %s is %s', (hex, foreground) => {
    expect(foregroundFor(hex)).toBe(foreground);
  });
  test.each([['cherry_blossom', 'Cherry Blossom'], ['tomato', 'Tomato']])('%s is called %s', (name, label) => {
    expect(googleColourLabel(name as never)).toBe(label);
  });
});

// Invented label ids. Each of Google's 24 as a calendar's labels, as a calendar it made has them.
const LABELS = GOOGLE_COLOUR_NAMES.map((name, index) => ({id: `label-${index}`, hex: GOOGLE_COLOURS[name] as string}));
const labelOf = (name: string) => LABELS[GOOGLE_COLOUR_NAMES.indexOf(name as never)]!.id;

describe('an event\'s own colour from Google: its label, else its colorId', () => {
  test.each([
    ['1', 'lavender'], ['2', 'sage'], ['3', 'grape'], ['4', 'flamingo'], ['5', 'banana'], ['6', 'tangerine'], ['7', 'peacock'], ['8', 'graphite'], ['9', 'blueberry'], ['10', 'basil'], ['11', 'tomato'],
    [null, null], ['', null], ['12', null],
  ])('colorId %s reads as %s', (colorId, colour) => {
    expect(eventColourOf({colorId}, null)).toEqual({colour, unknownLabel: false});
  });
  test.each([
    // label, colorId, the calendar's labels, colour, unknown label
    ['radicchio', null, 'all', 'radicchio', false],
    ['grape', '3', 'all', 'grape', false],
    ['custom', null, 'custom', '#123abc', false],
    ['missing', '3', 'all', 'grape', true],
    ['missing', null, 'all', null, true],
    ['missing', '3', 'unreadable', 'grape', false],
    [null, '11', 'all', 'tomato', false],
  ] as const)('label %s with colorId %s on %s labels reads as %s', (label, colorId, labels, colour, unknownLabel) => {
    const held = labels === 'unreadable' ? null : labels === 'custom' ? [{id: 'own', hex: '#123abc', name: 'Gym'}] : LABELS;
    const eventLabelId = label === null ? undefined : label === 'custom' ? 'own' : label === 'missing' ? 'not-held' : labelOf(label);
    expect(eventColourOf({colorId, eventLabelId}, held)).toEqual({colour, unknownLabel});
  });
  test('labels are kept as valid lowercased hexes with their names', () => {
    expect(eventLabelsOf([{id: 'a', backgroundColor: '#AD1457'}, {id: 'b', backgroundColor: 'red'}, {backgroundColor: '#000000'}, {id: 'c', backgroundColor: '#123abc', name: 'Gym'}]))
      .toEqual([{id: 'a', hex: '#ad1457'}, {id: 'c', hex: '#123abc', name: 'Gym'}]);
    expect(eventLabelsOf(undefined)).toEqual([]);
  });
});

describe('the colours an event on a calendar can take', () => {
  test('all 24 in Google\'s event menu order where the calendar has its labels', () => {
    expect(eventColoursOn(LABELS)).toEqual([...EVENT_COLOUR_ORDER]);
    expect(new Set(EVENT_COLOUR_ORDER)).toEqual(new Set(GOOGLE_COLOUR_NAMES));
  });
  test('a colour of the user\'s own after Google\'s, a colour on two labels once', () => {
    expect(eventColoursOn([{id: 'x', hex: '#123abc'}, {id: 'y', hex: GOOGLE_COLOURS.tomato}, {id: 'z', hex: GOOGLE_COLOURS.tomato, name: 'Urgent'}, {id: 'w', hex: GOOGLE_COLOURS.radicchio}]))
      .toEqual(['radicchio', 'tomato', '#123abc']);
  });
  test.each([['unreadable', null], ['none', []]] as [string, null | []][])('the eleven colorIds where the labels are %s', (_, labels) => {
    expect(eventColoursOn(labels)).toEqual([...EVENT_COLOR_ID_COLOURS]);
    expect(EVENT_COLOR_ID_COLOURS.toSorted()).toEqual(Object.keys(EVENT_COLOR_IDS).toSorted());
  });
});

describe('an event\'s colour to Google', () => {
  test.each(GOOGLE_COLOUR_NAMES.map(colour => [colour]))('%s goes as its label and reads back as it', colour => {
    const write = eventColourWrite(LABELS, colour)!;
    expect(write).toEqual({labelled: true, body: {eventLabelId: labelOf(colour)}});
    expect(eventColourOf({eventLabelId: labelOf(colour)}, LABELS).colour).toBe(colour);
  });
  test('none clears the label', () => {
    expect(eventColourWrite(LABELS, null)).toEqual({labelled: true, body: {eventLabelId: ''}});
  });
  test('an unnamed label first, as Google\'s own menu sets', () => {
    expect(eventColourWrite([{id: 'named', hex: GOOGLE_COLOURS.tomato, name: 'Urgent'}, {id: 'plain', hex: GOOGLE_COLOURS.tomato}], 'tomato')?.body).toEqual({eventLabelId: 'plain'});
    expect(eventColourWrite([{id: 'named', hex: GOOGLE_COLOURS.tomato, name: 'Urgent'}], 'tomato')?.body).toEqual({eventLabelId: 'named'});
  });
  test('a colour the calendar has no label for has no write', () => {
    expect(eventColourWrite(LABELS, '#123abc')).toBeNull();
  });
  test.each(EVENT_COLOR_ID_COLOURS.map(colour => [colour]))('%s goes as a colorId without labels, and reads back as it', colour => {
    const write = eventColourWrite(null, colour)!;
    expect(write.labelled).toBe(false);
    expect(eventColourOf(write.body as {colorId: string}, null).colour).toBe(colour);
  });
  test.each([['cocoa'], ['#123abc']])('%s has no colorId', colour => {
    expect(eventColourWrite(null, colour as never)).toBeNull();
  });
  test('none clears the colorId', () => {
    expect(eventColourWrite([], null)).toEqual({labelled: false, body: {colorId: null}});
  });
});
