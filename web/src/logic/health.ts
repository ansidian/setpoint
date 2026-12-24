// Health and states, as the lines and words they show. Healthy shows nothing. Needs reconnect is a
// bar at the top of the Inbox. Stale is a muted line, and failing is the same line in `caution` with
// the provider's reason. Triage down notes the Unsorted group. Settings › Accounts says each
// source's state on its row, and the calendar's right pane has its own sources' lines.
import type {AccountOut, HealthOut, SourceOut, TriageStatusOut} from '@setpoint/shared';
import {clockTime, readerTime} from './format.ts';
import {troubleLine, troubleWords, withCode, withDetail} from './providerWords.ts';
import {mergeSources} from './settings.ts';

const DAY = 24 * 60 * 60 * 1000;

/** "9:14 PM" within the last day (as boards 17 and 19a write yesterday evening), else "Oct 5, 9:14 PM". */
export function asOf(at: string, now: number, timeZone: string): string {
  return now - Date.parse(at) < DAY ? clockTime(at, timeZone) : readerTime(at, now, timeZone);
}

/** "Business", "Business and Work", "Business, Work and Jobs". */
export function listOf(names: string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** The Inbox's needs-reconnect bar: "Business needs sign-in", or null. */
export function reconnectLine(accounts: Pick<AccountOut, 'label' | 'health'>[]): string | null {
  const names = accounts.filter(account => account.health.state === 'needs_reconnect').map(account => account.label);
  if (!names.length) return null;
  return `${listOf(names)} ${names.length === 1 ? 'needs' : 'need'} sign-in`;
}

/**
 * Where the needs-reconnect bar's Reconnect goes. For the one Gmail account needing it, it goes
 * straight to Google's sign-in, as its row in Settings › Accounts does. For iCloud's app password,
 * or several accounts, it goes to Settings › Accounts.
 */
export function reconnectTarget(accounts: Pick<AccountOut, 'id' | 'provider' | 'health'>[]): {gmail: number} | 'settings' {
  const needing = accounts.filter(account => account.health.state === 'needs_reconnect');
  return needing.length === 1 && needing[0]!.provider === 'gmail' ? {gmail: needing[0]!.id} : 'settings';
}

export interface HealthLine {
  state: 'stale' | 'failing';
  text: string;
  // The line's tooltip, with the provider's code when it gave one, or the raw error behind a fault
  // of Setpoint's own.
  tip: string;
}

// A failing source's words: "Todoist is down (scheduled maintenance)", or the reason's own sentence,
// naming the source when it doesn't already, as an account's often doesn't: "Couldn't reach Gmail for Work".
function failingLead(name: string, reason: string): string {
  const line = troubleLine(name, reason);
  return troubleWords(reason) !== null || line.toLowerCase().includes(name.toLowerCase()) ? line : `${line} for ${name}`;
}

/**
 * A sentence, never a list: "Todoist is down (scheduled maintenance) as of 7:26 PM" (failing),
 * "Personal as of 9:14 PM" (stale), nothing for healthy.
 */
export function healthLine(name: string, health: HealthOut, now: number, timeZone: string): HealthLine | null {
  if (health.state !== 'stale' && health.state !== 'failing') return null;
  const since = health.as_of ? ` as of ${asOf(health.as_of, now, timeZone)}` : '';
  const lead = health.state === 'failing' && health.reason ? failingLead(name, health.reason) : health.as_of ? name : `${name} not checked yet`;
  const text = `${lead}${since}`;
  return {state: health.state, text, tip: health.state === 'failing' ? withDetail(withCode(text, health.reason), health.detail) : text};
}

/**
 * A page's line for one source: its words, keyed by the name it gives (stable while the words
 * change), with the source Check now checks and its health, to see the check land.
 */
export interface SourceLine extends HealthLine {
  key: string;
  source: number | null;
  health: HealthOut;
}

/** The Inbox's stale and failing lines, one per mail account, in the accounts' order. */
export function inboxHealthLines(accounts: Pick<AccountOut, 'label' | 'health' | 'source_id'>[], now: number, timeZone: string): SourceLine[] {
  return accounts.flatMap(account => {
    const line = healthLine(account.label, account.health, now, timeZone);
    return line ? [{...line, key: account.label, source: account.source_id, health: account.health}] : [];
  });
}

// The calendar's sources, in the order their lines show, by the names Settings › Accounts gives them.
const CALENDAR_SOURCES = [['google_calendar', 'Google Calendar'], ['todoist', 'Todoist'], ['weather', 'Weather']] as const;

/**
 * The calendar's right pane lines ("Todoist as of 8:40 AM"), stale or failing,
 * for Google Calendar (its accounts' sources as one, the worst, as Settings › Accounts shows it),
 * Todoist and Weather.
 */
export function calendarHealthLines(sources: SourceOut[], now: number, timeZone: string): SourceLine[] {
  return CALENDAR_SOURCES.flatMap(([provider, name]) => {
    const source = mergeSources(sources.filter(one => one.provider === provider));
    const line = source && healthLine(name, source.health, now, timeZone);
    // Google Calendar's accounts show as one, the worst. Check now checks that one.
    return source && line ? [{...line, key: name, source: source.id, health: source.health}] : [];
  });
}

/** The Unsorted group's note: "Triage is down, as of 9:09 AM", or null while triage works. */
export function triageNote(triage: Pick<TriageStatusOut, 'state' | 'as_of'> | undefined, now: number, timeZone: string): string | null {
  if (!triage || triage.state !== 'down') return null;
  return triage.as_of ? `Triage is down, as of ${asOf(triage.as_of, now, timeZone)}` : 'Triage is down';
}

/**
 * Which glyph a Settings row's state leads with: a `good` dot when checked, `history` when checks
 * stopped, `warning` when failing, `sync_problem` when it needs sign-in. Nothing before a first
 * check.
 */
export type HealthKind = HealthOut['state'] | null;

/** The state Settings › Accounts writes on a source's row. */
export interface SourceState {
  tone: 'muted' | 'caution';
  text: string;
  reconnect: boolean;
  kind: HealthKind;
}

/**
 * A Settings row's failing words, which its name already leads: "Down (scheduled maintenance) since
 * 6:02 AM", or the reason's own sentence ("Todoist didn't answer in time").
 */
export function failingWords(reason: string | null, since: string | null | undefined): string {
  const words = reason ? troubleWords(reason) : 'is failing';
  if (words === null) return troubleLine(null, reason!);
  const said = words.replace(/^is /, '');
  return `${said.charAt(0).toUpperCase()}${said.slice(1)}${since ? ` ${since}` : ''}`;
}

export function sourceState(health: HealthOut, now: number, timeZone: string): SourceState {
  switch (health.state) {
    case 'needs_reconnect':
      return {tone: 'caution', text: 'Needs sign-in', reconnect: true, kind: 'needs_reconnect'};
    case 'stale':
      return {tone: 'muted', text: health.as_of ? `Checks stopped, as of ${asOf(health.as_of, now, timeZone)}` : 'Checks stopped', reconnect: false, kind: 'stale'};
    case 'failing':
      return {tone: 'caution', text: failingWords(health.reason, null), reconnect: false, kind: 'failing'};
    case 'healthy':
      return health.last_check_at
        ? {tone: 'muted', text: `Checked ${asOf(health.last_check_at, now, timeZone)}`, reconnect: false, kind: 'healthy'}
        : {tone: 'muted', text: 'Not checked yet', reconnect: false, kind: null};
  }
}

/** How often, as Settings words it: "5 min", "hour", "2 hours". */
export const every = (seconds: number) => (seconds === 3600 ? 'hour' : seconds % 3600 === 0 ? `${seconds / 3600} hours` : `${Math.round(seconds / 60)} min`);
const monthDay = (at: string, timeZone: string) => new Date(at).toLocaleDateString('en-US', {timeZone, month: 'short', day: 'numeric'});

/**
 * How a source syncs (board 17): "Gmail · Push", "iCloud · IMAP every 2 min", "Push · watch renews
 * Oct 9", "Polling every 5 min", "Every 30 min".
 */
export function syncLine(source: Pick<SourceOut, 'provider' | 'sync'>, timeZone: string): string {
  const {mode, interval_seconds: interval, push_renews_at: renews} = source.sync;
  switch (source.provider) {
    case 'gmail':
      return mode === 'push' ? 'Gmail · Push' : `Gmail · every ${every(interval)}`;
    case 'icloud':
      return `iCloud · IMAP every ${every(interval)}`;
    case 'google_calendar':
      return mode === 'push' ? (renews ? `Push · watch renews ${monthDay(renews, timeZone)}` : 'Push') : `Polling every ${every(interval)}`;
    case 'todoist':
      return `Polling every ${every(interval)}`;
    case 'weather':
      return `Every ${every(interval)}`;
  }
}
