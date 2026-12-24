// Health and states' words as tables: the reconnect bar, the stale and failing lines, triage's
// note, and Settings › Accounts' states and sync lines.
import type {HealthOut, SourceOut} from '@setpoint/shared';
import {SEED_NOW, SEED_TIME_ZONE} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {asOf, calendarHealthLines, healthLine, inboxHealthLines, listOf, reconnectLine, reconnectTarget, sourceState, syncLine, triageNote} from '../src/logic/health.ts';
import {withDetail} from '../src/logic/providerWords.ts';
import {stateTip} from '../src/logic/settings.ts';

const now = Date.parse(SEED_NOW);
const zone = SEED_TIME_ZONE;
const health = (fields: Partial<HealthOut>): HealthOut => ({state: 'healthy', as_of: null, reason: null, detail: null, last_check_at: null, ...fields});
const YESTERDAY_914 = '2026-10-07T04:14:00.000Z';
const TODAY_840 = '2026-10-07T15:40:00.000Z';

describe('health and states', () => {
  test.each([
    [TODAY_840, '8:40 AM'], [YESTERDAY_914, '9:14 PM'], ['2026-10-05T17:00:00.000Z', 'Oct 5, 10:00 AM'],
  ])('as of %s reads %s', (at, text) => expect(asOf(at, now, zone)).toBe(text));

  test.each([
    [[], ''], [['Business'], 'Business'], [['Business', 'Work'], 'Business and Work'], [['Business', 'Work', 'Jobs'], 'Business, Work and Jobs'],
  ])('%j as a list: %s', (names, text) => expect(listOf(names)).toBe(text));

  test.each([
    [[], null],
    [[{label: 'Business', health: health({state: 'needs_reconnect'})}, {label: 'Personal', health: health({state: 'stale'})}], 'Business needs sign-in'],
    [[{label: 'Business', health: health({state: 'needs_reconnect'})}, {label: 'Work', health: health({state: 'needs_reconnect'})}], 'Business and Work need sign-in'],
  ])('the reconnect bar for %j', (accounts, line) => expect(reconnectLine(accounts)).toBe(line));

  test.each([
    ['one Gmail account: straight to Google', [{id: 1, provider: 'gmail', health: health({state: 'needs_reconnect'})}, {id: 2, provider: 'gmail', health: health({state: 'stale'})}], {gmail: 1}],
    ['iCloud: its app password is in Settings', [{id: 5, provider: 'icloud', health: health({state: 'needs_reconnect'})}], 'settings'],
    ['two accounts: Settings, to pick', [{id: 1, provider: 'gmail', health: health({state: 'needs_reconnect'})}, {id: 3, provider: 'gmail', health: health({state: 'needs_reconnect'})}], 'settings'],
    ['none (the bar isn\'t shown)', [], 'settings'],
  ] as const)('the bar\'s Reconnect, %s', (_, accounts, target) => expect(reconnectTarget([...accounts])).toEqual(target));

  test.each([
    ['healthy', health({last_check_at: TODAY_840}), null],
    ['needs reconnect (its bar says so)', health({state: 'needs_reconnect'}), null],
    ['stale', health({state: 'stale', as_of: YESTERDAY_914}), {state: 'stale', text: 'Personal as of 9:14 PM', tip: 'Personal as of 9:14 PM'}],
    ['stale, never checked', health({state: 'stale'}), {state: 'stale', text: 'Personal not checked yet', tip: 'Personal not checked yet'}],
    ['failing, a status and a label', health({state: 'failing', as_of: TODAY_840, reason: 'Backend Error (503 Service Unavailable)'}),
      {state: 'failing', text: 'Personal is down (backend error) as of 8:40 AM', tip: 'Personal is down (backend error) as of 8:40 AM · 503 Service Unavailable'}],
    ['failing, a sentence of its own', health({state: 'failing', as_of: TODAY_840, reason: 'Couldn\'t reach Gmail (ENOTFOUND).'}),
      {state: 'failing', text: 'Couldn\'t reach Gmail for Personal as of 8:40 AM', tip: 'Couldn\'t reach Gmail for Personal as of 8:40 AM · ENOTFOUND'}],
    ['failing, a sentence that names it', health({state: 'failing', as_of: TODAY_840, reason: 'Personal\'s mailbox is full.'}),
      {state: 'failing', text: 'Personal\'s mailbox is full as of 8:40 AM', tip: 'Personal\'s mailbox is full as of 8:40 AM'}],
    ['failing on Setpoint\'s own fault', health({state: 'failing', as_of: TODAY_840, reason: 'Setpoint couldn\'t read Gmail.', detail: 'UNIQUE constraint failed: messages.id'}),
      {state: 'failing', text: 'Setpoint couldn\'t read Gmail for Personal as of 8:40 AM', tip: 'Setpoint couldn\'t read Gmail for Personal as of 8:40 AM · UNIQUE constraint failed: messages.id'}],
  ] as const)('the line for %s', (_, value, line) => expect(healthLine('Personal', value, now, zone)).toEqual(line));

  test('the Inbox lists each stale or failing account in order, keyed by its name, with the source Check now checks', () => {
    expect(inboxHealthLines([
      {label: 'Business', source_id: 1, health: health({state: 'needs_reconnect'})},
      {label: 'Personal', source_id: 2, health: health({state: 'stale', as_of: YESTERDAY_914})},
      {label: 'iCloud', source_id: 5, health: health({state: 'failing', as_of: TODAY_840, reason: 'IMAP said no.'})},
    ], now, zone).map(line => [line.key, line.source, line.text])).toEqual([['Personal', 2, 'Personal as of 9:14 PM'], ['iCloud', 5, 'IMAP said no for iCloud as of 8:40 AM']]);
  });

  // The calendar's right pane, its sources' lines in order; Google Calendar's accounts as one, the worst.
  const source = (id: number, provider: SourceOut['provider'], fields: Partial<HealthOut>): SourceOut => ({
    id, provider, account_id: null, name: provider, sync: {mode: 'poll', interval_seconds: 300, push_renews_at: null}, health: health(fields), has_credentials: true, dev: false,
  });
  test.each([
    ['every source healthy', [source(1, 'google_calendar', {}), source(2, 'todoist', {}), source(3, 'weather', {})], []],
    ['none at all', [], []],
    ['Todoist stale (board 19b)', [source(1, 'google_calendar', {}), source(2, 'todoist', {state: 'stale', as_of: TODAY_840}), source(3, 'weather', {})], ['stale Todoist as of 8:40 AM']],
    ['one Google account failing, the other healthy', [source(1, 'google_calendar', {}), source(4, 'google_calendar', {state: 'failing', as_of: TODAY_840, reason: 'Backend Error (503 Service Unavailable)'})],
      ['failing Google Calendar is down (backend error) as of 8:40 AM']],
    ['weather failing, Google Calendar stale, a mail source ignored', [
      source(3, 'weather', {state: 'failing', as_of: TODAY_840, reason: 'Pirate Weather answered 500 Internal Server Error.'}), source(1, 'google_calendar', {state: 'stale', as_of: YESTERDAY_914}),
      source(5, 'gmail', {state: 'stale', as_of: YESTERDAY_914}),
    ], ['stale Google Calendar as of 9:14 PM', 'failing Pirate Weather answered 500 Internal Server Error as of 8:40 AM']],
    ['Google Calendar needing sign-in has no line here (Settings and the Inbox say so)', [source(1, 'google_calendar', {state: 'needs_reconnect'})], []],
  ] as const)('the calendar\'s lines: %s', (_, sources, lines) => {
    expect(calendarHealthLines([...sources], now, zone).map(line => `${line.state} ${line.text}`)).toEqual(lines);
  });

  test('a calendar line is keyed by its source\'s name and checks that source; Google Calendar\'s worst account', () => {
    const lines = calendarHealthLines([source(1, 'google_calendar', {}), source(4, 'google_calendar', {state: 'stale', as_of: TODAY_840}), source(3, 'weather', {state: 'failing', as_of: TODAY_840})], now, zone);
    expect(lines.map(line => [line.key, line.source])).toEqual([['Google Calendar', 4], ['Weather', 3]]);
  });

  test('Setpoint\'s own fault with Google Calendar: the pane\'s line with the raw error in its tip, and the Settings row', () => {
    const failing = source(1, 'google_calendar', {state: 'failing', as_of: TODAY_840, reason: 'Setpoint couldn\'t read Google Calendar.', detail: 'UNIQUE constraint failed: items.original_start'});
    expect(calendarHealthLines([failing], now, zone)).toMatchObject([{
      text: 'Setpoint couldn\'t read Google Calendar as of 8:40 AM', tip: 'Setpoint couldn\'t read Google Calendar as of 8:40 AM · UNIQUE constraint failed: items.original_start',
    }]);
    const state = sourceState(failing.health, now, zone);
    expect(state).toMatchObject({tone: 'caution', text: 'Setpoint couldn\'t read Google Calendar'});
    expect(withDetail(stateTip(state.text, failing.health.reason), failing.health.detail)).toBe('Setpoint couldn\'t read Google Calendar · UNIQUE constraint failed: items.original_start');
  });

  test('Setpoint\'s own fault with the weather names it once', () => {
    expect(calendarHealthLines([source(3, 'weather', {state: 'failing', as_of: TODAY_840, reason: 'Setpoint couldn\'t read the weather.'})], now, zone)[0]!.text).toBe('Setpoint couldn\'t read the weather as of 8:40 AM');
  });

  test.each([
    [undefined, null],
    [{state: 'healthy', as_of: TODAY_840}, null],
    [{state: 'down', as_of: '2026-10-07T16:09:00.000Z'}, 'Triage is down, as of 9:09 AM'],
    [{state: 'down', as_of: null}, 'Triage is down'],
  ] as const)('triage %j notes %s', (triage, note) => expect(triageNote(triage, now, zone)).toBe(note));

  test.each([
    [health({state: 'healthy', last_check_at: '2026-10-07T16:11:00.000Z'}), {tone: 'muted', text: 'Checked 9:11 AM', reconnect: false, kind: 'healthy'}],
    [health({state: 'healthy'}), {tone: 'muted', text: 'Not checked yet', reconnect: false, kind: null}],
    [health({state: 'stale', as_of: YESTERDAY_914}), {tone: 'muted', text: 'Checks stopped, as of 9:14 PM', reconnect: false, kind: 'stale'}],
    [health({state: 'failing', reason: 'Backend Error (503 Service Unavailable)'}), {tone: 'caution', text: 'Down (backend error)', reconnect: false, kind: 'failing'}],
    [health({state: 'failing', reason: 'Gmail didn\'t answer in time.'}), {tone: 'caution', text: 'Gmail didn\'t answer in time', reconnect: false, kind: 'failing'}],
    [health({state: 'needs_reconnect', reason: 'invalid_grant'}), {tone: 'caution', text: 'Needs sign-in', reconnect: true, kind: 'needs_reconnect'}],
  ])('Settings › Accounts writes %j as %j', (value, state) => expect(sourceState(value, now, zone)).toEqual(state));

  test.each([
    ['gmail', 'push', 300, null, 'Gmail · Push'],
    ['icloud', 'poll', 120, null, 'iCloud · IMAP every 2 min'],
    ['google_calendar', 'push', 900, '2026-10-09T16:00:00.000Z', 'Push · watch renews Oct 9'],
    ['todoist', 'poll', 300, null, 'Polling every 5 min'],
    ['weather', 'poll', 1800, null, 'Every 30 min'],
    ['weather', 'poll', 3600, null, 'Every hour'],
  ] as const)('%s (%s every %i s) syncs: %s', (provider, mode, interval, renews, line) =>
    expect(syncLine({provider, sync: {mode, interval_seconds: interval, push_renews_at: renews}}, zone)).toBe(line));
});
