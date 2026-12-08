// Settings' words and small rules (boards 17, 18a, 18b), tested as tables.
import type {HealthOut, HealthState, Kind, Lane, MessageType, PresenceOut, RuleMatch, RuleOut, RuleTrash, RuleWaiting, Settings, SettingsPatch, SourceOut} from '@setpoint/shared';
import type {ScopeChoice} from './scope.ts';
import type {IconName} from '../ui/glyphs.ts';
import type {SettingsPage} from './route.ts';
import {KINDS} from '@setpoint/shared';
import {asOf} from './health.ts';
import {splitProviderMessage} from './providerWords.ts';
import {repeats} from './tip.ts';

/** Settings' pages as its nav names them, each with its glyph. ⌘K's "Settings › Mail" carries the same. */
export const SETTINGS_NAV: Record<SettingsPage, {label: string; icon: IconName}> = {
  accounts: {label: 'Accounts', icon: 'alternate_email'},
  calendar: {label: 'Calendar', icon: 'calendar_month'},
  tasks: {label: 'Tasks', icon: 'task_alt'},
  places: {label: 'Places', icon: 'location_on'},
  notifications: {label: 'Notifications', icon: 'notifications'},
  mail: {label: 'Mail', icon: 'mail'},
  news: {label: 'News', icon: 'newspaper'},
  jobs: {label: 'Jobs', icon: 'work'},
  // In Alfred's ink (Settings.tsx), told apart from AI's plain one.
  alfred: {label: 'Alfred', icon: 'auto_awesome'},
  ai: {label: 'AI', icon: 'auto_awesome'},
  appearance: {label: 'Appearance', icon: 'contrast'},
  security: {label: 'Security', icon: 'lock'},
};

const WORST: HealthState[] = ['needs_reconnect', 'failing', 'stale', 'healthy'];

/**
 * Google Calendar as one row (board 17), though each Google account has its own source. The row
 * shows the worst state of them, last checked at the earliest check.
 */
export function mergeSources(sources: SourceOut[]): SourceOut | null {
  if (!sources.length) return null;
  const worst = [...sources].sort((a, b) => WORST.indexOf(a.health.state) - WORST.indexOf(b.health.state))[0]!;
  const earliest = (pick: (health: HealthOut) => string | null) => sources.map(source => pick(source.health)).filter((at): at is string => at !== null).sort()[0] ?? null;
  return {...worst, health: {...worst.health, last_check_at: earliest(health => health.last_check_at)}};
}


const TYPE_PLURALS: Record<MessageType, string> = {
  confirmation: 'confirmations', rejection: 'rejections', receipt: 'receipts', shipping: 'shipping updates', deadline: 'deadlines', reminder: 'reminders',
  verification_code: 'codes', alert: 'alerts', newsletter: 'newsletters', statement: 'statements',
};

const KIND_LABELS: Record<Kind, string> = {deliveries: 'Deliveries', money: 'Money', career: 'Career', security: 'Security', updates: 'Updates', people: 'People', other: 'Other'};

/** Where a rule sends mail: "Attention", "FYI · Money", "Noise". */
export function laneTag(lane: Lane, kind: Kind | null): string {
  if (lane === 'attention') return 'Attention';
  if (lane === 'noise') return 'Noise';
  return kind ? `FYI · ${KIND_LABELS[kind]}` : 'FYI';
}

/** A rule's words as runs, the matched values bold: "From **woodgrovebank.example** with “Registrar” in the subject". */
export function ruleWords(match: RuleMatch): {text: string; bold: boolean}[] {
  const runs: {text: string; bold: boolean}[] = [];
  const add = (text: string, bold = false) => runs.push({text, bold});
  const or = (values: string[]) => values.join(' or ');
  const senders = [...match.from_domains ?? [], ...match.from_addresses ?? []];
  if (senders.length) {
    add('From ');
    add(or(senders), true);
  }
  if (match.organisation) {
    add(runs.length ? ' · ' : '');
    add(match.type ? `${match.organisation} ${TYPE_PLURALS[match.type]}` : match.organisation, true);
  } else if (match.type) {
    add(runs.length ? ' · ' : '');
    add(TYPE_PLURALS[match.type].replace(/^./, letter => letter.toUpperCase()), true);
  }
  const quoted = (values: string[]) => values.map(text => `“${text}”`).join(' or ');
  // A field's "doesn't contain" follows its own words as "without “return”", or stands alone with
  // the field named when the rule has no words for that field.
  const without = (values: string[] | undefined, follows: boolean, alone: string) => {
    if (values) add(follows ? `, without ${quoted(values)}` : `${runs.length ? ', ' : ''}${alone.replace('%', quoted(values))}`);
  };
  if (match.from_name_includes) add(`${runs.length ? ' named ' : 'Named '}${quoted(match.from_name_includes)}`);
  without(match.from_name_excludes, Boolean(match.from_name_includes), runs.length ? 'not named %' : 'Not named %');
  if (match.subject_includes) add(`${runs.length ? ' with ' : 'With '}${quoted(match.subject_includes)} in the subject`);
  if (match.subject_regex) add(`${runs.length ? ' with ' : 'With '}a subject like /${match.subject_regex}/`);
  without(match.subject_excludes, Boolean(match.subject_includes || match.subject_regex), runs.length ? 'without % in the subject' : 'Without % in the subject');
  if (match.body_includes) add(`${runs.length ? ' mentioning ' : 'Mentioning '}${quoted(match.body_includes)}`);
  if (match.body_regex) add(`${runs.length ? ' with ' : 'With '}a body like /${match.body_regex}/`);
  without(match.body_excludes, Boolean(match.body_includes || match.body_regex), runs.length ? 'not mentioning %' : 'Not mentioning %');
  if (match.none_includes) add(`, not ${quoted(match.none_includes)}`);
  return runs.filter(run => run.text);
}

/** "2 this month", "None this month". */
/**
 * A source's state's tip, so the words cut at the narrow modal can still be read: its words, the
 * provider's in brackets unless they already say them, then the status code as metadata:
 * "Needs sign-in (token has been expired)", "Down (scheduled maintenance) since 6:02 AM · 503 Service Unavailable".
 */
export function stateTip(words: string, reason: string | null | undefined): string {
  if (!reason) return words;
  const {words: said, code} = splitProviderMessage(reason);
  const plain = said.replace(/\.$/, '');
  const lowered = `${plain.charAt(0).toLowerCase()}${plain.slice(1)}`;
  const told = !plain || repeats(words.toLowerCase(), plain.toLowerCase()) ? words : `${words} (${lowered})`;
  return code ? `${told} · ${code}` : told;
}

export const matchesThisMonth = (count: number) => (count ? `${count} this month` : 'None this month');

/** Written rules in their order, then learned ones, newest first (as GET /api/mail/rules answers). */
export const splitRules = (rules: RuleOut[]) => ({
  written: rules.filter(rule => rule.origin === 'written').sort((a, b) => a.position - b.position),
  learned: rules.filter(rule => rule.origin === 'learned').sort((a, b) => b.created_at.localeCompare(a.created_at)),
});

/** A list moved one place up or down: the new order, or the same when it's already at that end. */
export function moved<T>(list: T[], index: number, delta: 1 | -1): T[] {
  const to = index + delta;
  if (index < 0 || to < 0 || to >= list.length) return list;
  const next = [...list];
  [next[index], next[to]] = [next[to]!, next[index]!];
  return next;
}

/** A list with `id`'s item taken out and put back at `to` (its place among the others): a drag's live order. */
export function placed<T extends {id: number}>(list: T[], id: number, to: number): T[] {
  const item = list.find(one => one.id === id);
  if (!item) return list;
  const others = list.filter(one => one !== item);
  return [...others.slice(0, to), item, ...others.slice(to)];
}

/**
 * How far each row slides while the one at `from` is dragged to `to` (its place among the others),
 * by the rows' heights: the rows it passes make room, and it moves past them.
 */
export function shifts(heights: number[], from: number, to: number): number[] {
  const slides = heights.map(() => 0);
  const own = heights[from] ?? 0;
  for (let index = Math.min(from, to); index <= Math.max(from, to); index += 1) {
    if (index === from) continue;
    slides[index] = to > from ? -own : own;
    slides[from]! += to > from ? heights[index]! : -heights[index]!;
  }
  return slides;
}

/** Where a dragged row goes among the others: past each one whose middle is above the pointer. */
export const dropIndex = (middles: number[], y: number) => middles.filter(middle => middle < y).length;

/** "From woodgrovebank.example" in Add rule: a domain or an address. */
/** Add rule's filters: a field's words it contains, or doesn't ("Not"). */
export type RuleFilter = 'subject' | 'subjectNot' | 'name' | 'nameNot' | 'body' | 'bodyNot';
export type RuleWordsInput = Partial<Record<RuleFilter, string[]>>;

// Each filter's field in a rule's match.
const FILTER_KEYS = {subject: 'subject_includes', subjectNot: 'subject_excludes', name: 'from_name_includes', nameNot: 'from_name_excludes', body: 'body_includes', bodyNot: 'body_excludes'} as const;
const FILTER_ENTRIES = Object.entries(FILTER_KEYS) as [RuleFilter, (typeof FILTER_KEYS)[RuleFilter]][];

/** What the rule form's filters add to the sender's match: each one's phrases, blank ones left out. */
export function wordsMatch(input: RuleWordsInput): RuleMatch {
  const match: RuleMatch = {};
  for (const [field, key] of FILTER_ENTRIES) {
    const phrases = (input[field] ?? []).map(text => text.trim()).filter(Boolean);
    if (phrases.length) match[key] = phrases;
  }
  return match;
}

/** The server's limits on a rule: phrases in one field, and senders in one list (domains, addresses). */
export const RULE_PHRASES_MAX = 50;
export const RULE_SENDERS_MAX = 50;

/**
 * The rule form's senders as a match, each line a domain or an address and blank lines left out:
 * {} when every line is blank, null when one isn't a domain or an address.
 */
export function sendersMatch(texts: string[]): RuleMatch | null {
  const match: RuleMatch = {};
  for (const text of texts) {
    if (!text.trim()) continue;
    const one = senderMatch(text);
    if (!one) return null;
    if (one.from_domains) match.from_domains = [...match.from_domains ?? [], ...one.from_domains];
    if (one.from_addresses) match.from_addresses = [...match.from_addresses ?? [], ...one.from_addresses];
  }
  return match;
}

/**
 * A written rule as the rule form draws it, for Edit: its senders (one blank line for none), each
 * filter's phrases, and what the form can't draw (a pattern, words to find nowhere, organisation and
 * type), which a save puts back as it was.
 */
export interface RuleFormStart {
  from: string[];
  words: RuleWordsInput;
  fixed: RuleMatch;
}

export function ruleFormStart(match: RuleMatch): RuleFormStart {
  const {from_domains: domains = [], from_addresses: addresses = [], ...fixed} = match;
  const senders = [...domains, ...addresses];
  const words: RuleWordsInput = {};
  for (const [field, key] of FILTER_ENTRIES) {
    const phrases = match[key];
    if (!phrases?.length) continue;
    words[field] = phrases;
    delete fixed[key];
  }
  return {from: senders.length ? senders : [''], words, fixed};
}

/**
 * A rule's fixed parts as the form's lines name them: "Subject matches /…/", "“x” nowhere in the
 * email", "Woodgrove receipts".
 */
export function fixedLines(fixed: RuleMatch): string[] {
  const quoted = (values: string[]) => values.map(text => `“${text}”`).join(' or ');
  const lines: string[] = [];
  if (fixed.subject_regex) lines.push(`Subject matches /${fixed.subject_regex}/`);
  if (fixed.body_regex) lines.push(`Body matches /${fixed.body_regex}/`);
  if (fixed.none_includes) lines.push(`${quoted(fixed.none_includes)} nowhere in the email`);
  if (fixed.organisation || fixed.type) lines.push(ruleWords({organisation: fixed.organisation, type: fixed.type}).map(run => run.text).join('').replace(/^ · /, ''));
  return lines;
}

export function senderMatch(text: string): RuleMatch | null {
  const value = text.trim().toLowerCase();
  if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(value)) return {from_addresses: [value]};
  if (/^([a-z0-9-]+\.)+[a-z]{2,63}$/.test(value)) return {from_domains: [value]};
  return null;
}

// Mail hosts many people send from: a rule from one of them names the address, not everyone on it.
const SHARED_HOSTS = new Set(['gmail.com', 'googlemail.com', 'icloud.com', 'me.com', 'mac.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'aol.com', 'proton.me', 'protonmail.com']);

export interface RuleSender {
  // What Add to rule names it by: "northwind.example", or "sam@gmail.com".
  text: string;
  match: Pick<RuleMatch, 'from_domains' | 'from_addresses'>;
}

/** Add to rule's sender: the address's domain, or the address itself on a shared host. */
export function ruleSender(address: string): RuleSender | null {
  const value = address.trim().toLowerCase();
  const domain = value.split('@')[1] ?? '';
  const text = SHARED_HOSTS.has(domain) ? value : domain;
  const match = senderMatch(text);
  return match && {text, match};
}

const covers = (match: RuleMatch, sender: RuleSender) => {
  const [address] = sender.match.from_addresses ?? [];
  const domain = sender.match.from_domains?.[0] ?? address?.split('@')[1];
  return (address !== undefined && (match.from_addresses ?? []).includes(address))
    || (match.from_domains ?? []).some(one => domain === one || domain?.endsWith(`.${one}`));
};

// A rule's match keys that are its senders: a rule matching on these alone can take another.
const SENDER_KEYS = new Set<string>(['from_domains', 'from_addresses']);

/** How many rules Add to rule offers to join, before All rules…. */
export const RULES_OFFERED = 5;

/**
 * The rules Add to rule offers: written ones that are on and match on sender alone, leaving out
 * those that already take this sender. Those sending where the email is now (`destination`, as
 * ruleDestination words it) come first, then the rest, each in their order; at most 5.
 */
export function rulesToAddTo(rules: RuleOut[] | undefined, sender: RuleSender, destination: string): RuleOut[] {
  const open = splitRules(rules ?? []).written.filter(rule => rule.enabled && (rule.match.from_domains || rule.match.from_addresses)
    && Object.keys(rule.match).every(key => SENDER_KEYS.has(key)) && !covers(rule.match, sender));
  const here = (rule: RuleOut) => ruleDestination(rule.lane, rule.kind) === destination;
  return [...open.filter(here), ...open.filter(rule => !here(rule))].slice(0, RULES_OFFERED);
}

/** A rule to join as Add to rule lists it, destination first: "FYI · Updates — keepa.com, no-reply@email.claude.com". */
export const joinLine = (rule: Pick<RuleOut, 'match' | 'lane' | 'kind'>) =>
  `${laneTag(rule.lane, rule.kind)} — ${[...rule.match.from_domains ?? [], ...rule.match.from_addresses ?? []].join(', ')}`;

/** The rule's match with the sender among its senders (which are alternatives), the rest kept. */
export function withSender(match: RuleMatch, sender: RuleSender): RuleMatch {
  const next = {...match};
  if (sender.match.from_domains) next.from_domains = [...match.from_domains ?? [], ...sender.match.from_domains];
  if (sender.match.from_addresses) next.from_addresses = [...match.from_addresses ?? [], ...sender.match.from_addresses];
  return next;
}

/** A rule on one line, as Settings › Mail words it: "From woodgrovebank.example → FYI · Money". */
export const ruleLine = (rule: Pick<RuleOut, 'match' | 'lane' | 'kind'> & Partial<Pick<RuleOut, 'mark_read' | 'trash'>>) =>
  `${ruleWords(rule.match).map(run => run.text).join('')} → ${laneTag(rule.lane, rule.kind)}${ruleActionWords(rule)}`;

/** The rule form's Trash segments: "Never", "Now", "15 min", "1 hour", "1 day", "1 week". */
export const TRASH_LABELS: Record<RuleTrash, string> = {never: 'Never', now: 'Now', '15m': '15 min', '1h': '1 hour', '1d': '1 day', '1w': '1 week'};

/** What a written rule does after its lane tag: ", mark read, trash now", ", trash after 1 day", or nothing. */
export function ruleActionWords({mark_read = false, trash = 'never'}: Partial<Pick<RuleOut, 'mark_read' | 'trash'>>): string {
  const words = [
    ...(mark_read ? ['mark read'] : []),
    ...(trash === 'now' ? ['trash now'] : trash !== 'never' ? [`trash after ${TRASH_LABELS[trash]}`] : []),
  ];
  return words.map(word => `, ${word}`).join('');
}

/** An after-sorting rule's actions as its row says them: "Mark read", "Trash after 1 week", "Mark read, trash now". */
export function afterActionWords({mark_read, trash}: Pick<RuleOut, 'mark_read' | 'trash'>): string {
  const words = ruleActionWords({mark_read, trash}).slice(2);
  return words ? `${words[0]!.toUpperCase()}${words.slice(1)}` : '';
}

/** The FYI kinds the kind menu offers: "Any kind" first. */
export const AFTER_KINDS: {value: Kind | 'any'; label: string}[] = [{value: 'any', label: 'Any kind'}, ...KINDS.map(kind => ({value: kind, label: KIND_LABELS[kind]}))];

const emails = (count: number) => (count === 1 ? '1 email' : `${count} emails`);

/** Turn off's and Delete's prompt for a rule with trashes waiting: "3 emails are waiting to be trashed". */
export const waitingTitle = (count: number) => `${emails(count)} ${count === 1 ? 'is' : 'are'} waiting to be trashed`;

/** Its choices, Cancel them first (the default: a rule is usually turned off for catching the wrong mail). */
export const waitingChoices = (count: number): ScopeChoice<RuleWaiting>[] => [
  {scope: 'cancel', label: 'Cancel them', line: `${emails(count)} ${count === 1 ? 'stays' : 'stay'}`},
  {scope: 'run', label: 'Let them run', line: `${emails(count)} ${count === 1 ? 'goes' : 'go'} to the trash as planned`},
];

/** Add rule's Send to for an email in `lane` and `kind`: where it is now ("fyi:money"), FYI · Other before triage. */
export function ruleDestination(lane: Lane | null, kind: Kind | null): string {
  if (lane === 'attention' || lane === 'noise') return lane;
  return `fyi:${kind ?? 'other'}`;
}

/** Event reminder presets (Settings › Notifications), in minutes before. */
export const EVENT_REMINDERS = [0, 5, 10, 15, 30, 60, 120, 24 * 60];

export function minutesBefore(minutes: number): string {
  if (minutes === 0) return 'At the start';
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)} day${minutes === 24 * 60 ? '' : 's'} before`;
  if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? '' : 's'} before`;
  return `${minutes} min before`;
}

/** "9:00 AM on the due day", from a 24-hour "09:00". */
export function taskTime(clock: string): string {
  const [hours, minutes] = clock.split(':').map(Number) as [number, number];
  return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'} on the due day`;
}

export const TASK_TIMES = ['07:00', '08:00', '09:00', '10:00', '12:00', '17:00', '20:00'];

/** Code expiry's presets (Settings › Mail): "5 min", "1 hour". */
export const expiryLabel = (minutes: number) => (minutes === 60 ? '1 hour' : `${minutes} min`);

/** Trusted domains shown before Show all (Settings › Mail). */
export const DOMAINS_SHOWN = 11;

/**
 * Whether Trusted domains' label shows its count and Filter: once there are more domains than Show
 * all's 11, or while a filter is still applied, so it can be cleared.
 */
export const domainTools = (count: number, filter: string) => count > DOMAINS_SHOWN || filter.trim() !== '';

/** Whether Todoist is connected: its source has a token, or is the dev run's invented one. */
export const todoistConnected = (sources: SourceOut[]) => sources.some(source => source.provider === 'todoist' && (source.has_credentials || source.dev));

/**
 * What a provider's return to Settings says (Connect Gmail's callback: ?connected=<id> or
 * ?error=<code>; Todoist's, to Accounts: ?todoist=1 or 0), for a toast. Null for a plain link.
 */
export function connectNote(search: string): string | null {
  const query = new URLSearchParams(search);
  const connected = query.get('connected');
  const error = query.get('error');
  const todoist = query.get('todoist');
  if (todoist !== null) return todoist === '1' ? 'Todoist is connected' : 'Todoist couldn’t be connected, try again';
  if (error) return error === 'google_not_configured' ? 'Google sign-in isn’t set up on this Setpoint' : `Gmail couldn’t be connected, ${error.replace(/_/g, ' ')}`;
  if (connected !== null) return 'Gmail is connected';
  return null;
}

/** Whether connectNote's line says the connection failed, so the toast leads with the failure's glyph. */
export function connectFailed(search: string): boolean {
  const query = new URLSearchParams(search);
  return query.get('todoist') !== null ? query.get('todoist') !== '1' : query.has('error');
}

/** The settings with a change applied, as they show at once before the server answers: each section's fields over its own. */
export function withPatch(settings: Settings, patch: SettingsPatch): Settings {
  const next = {...settings} as Record<string, object>;
  for (const [section, fields] of Object.entries(patch)) if (fields) next[section] = {...next[section], ...fields};
  return next as Settings;
}

const tokens = (count: number) => (count >= 1_000_000 ? `${(count / 1_000_000).toFixed(1)}M` : count >= 1000 ? `${Math.round(count / 1000)}k` : String(count));

/** The month's AI spend, Triage, Alfred and News together, for Usage this month's label. */
export const monthTotal = (usage: Record<'triage' | 'search_terms' | 'search_reading' | 'alfred' | 'mail_drafts' | 'news', {cost_usd: number}>) => usage.triage.cost_usd + usage.search_terms.cost_usd + usage.search_reading.cost_usd + usage.alfred.cost_usd + usage.mail_drafts.cost_usd + usage.news.cost_usd;

/** Settings › AI's usage, naming what's counted: "1,204 calls · 2.4M tokens in · 48k out". */
export function usageLine(usage: {calls: number; input_tokens: number; output_tokens: number}): string {
  return `${usage.calls.toLocaleString('en-US')} ${usage.calls === 1 ? 'call' : 'calls'} · ${tokens(usage.input_tokens)} tokens in · ${tokens(usage.output_tokens)} out`;
}

/**
 * A stepper's field as it's typed in, so the limit shows at once: a whole number past `max` or
 * under `min` becomes it ("50" with 30 the most is "30", "0" with 1 the least is "1"). Empty and a
 * lone "-" stay, to type on from. Anything else isn't taken, leaving `before`.
 */
export function typedDraft(text: string, before: string, min: number, max: number): string {
  if (text === '' || text === '-') return text;
  if (!/^-?\d+$/.test(text)) return before;
  const typed = Number(text);
  return String(Math.min(max, Math.max(min, typed)));
}

/**
 * What a stepper's typed text sets: a whole number, kept to `min`…`max` ("50" with 30 the most is
 * 30, "-2" with 1 the least is 1). Text that isn't a number keeps `current`.
 */
export function typedStep(text: string, current: number, min: number, max: number): number {
  const trimmed = text.trim();
  const typed = trimmed === '' ? NaN : Number(trimmed);
  if (!Number.isFinite(typed)) return current;
  return Math.min(max, Math.max(min, Math.round(typed)));
}

/**
 * Settings › Places' line, the zone Home Assistant last pushed and when it was heard: "At Office ·
 * 5:02 PM, from Home Assistant", "In no zone · 5:02 PM", or "Not heard from Home Assistant yet".
 */
export function presenceLine(presence: Pick<PresenceOut, 'zone' | 'as_of'>, now: number, timeZone: string): string {
  if (!presence.as_of) return 'Not heard from Home Assistant yet';
  const when = asOf(presence.as_of, now, timeZone);
  return presence.zone === null ? `In no zone · ${when}` : `At ${presence.zone} · ${when}, from Home Assistant`;
}
