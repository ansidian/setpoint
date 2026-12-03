// The pure rules of Alfred's page: when an untouched chat archives itself, what a chat is called
// before Alfred names it, how Check-ins groups its rows, and what a check-in's run starts from.

import type {CheckInSheetSource} from '@setpoint/shared';
import {sheetOpening} from './checkInSheet.ts';

const DAY_MS = 24 * 60 * 60_000;

/**
 * The moment before which an untouched chat is archived, for Settings › Alfred's "Archive chats
 * after" (days, or null for Never): none for Never.
 */
export function archiveCutoff(days: number | null, now: string): string | null {
  if (days === null) return null;
  return new Date(Date.parse(now) - days * DAY_MS).toISOString();
}

/** The longest name a chat keeps, Alfred's or the user's. */
export const NAME_MAX = 80;
const FALLBACK_MAX = 48;

/**
 * A chat's name as it's shown: Alfred's (or the user's), else its first question cut at a word to
 * fit, else "New chat" for one not asked anything yet.
 */
export function chatName(name: string | null, firstQuestion: string | null): string {
  const named = name?.trim();
  if (named) return named;
  const asked = firstQuestion?.replace(/\s+/g, ' ').trim();
  if (!asked) return 'New chat';
  if (asked.length <= FALLBACK_MAX) return asked;
  const cut = asked.slice(0, FALLBACK_MAX);
  const space = cut.lastIndexOf(' ');
  return `${(space > FALLBACK_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:–-]+$/, '')}…`;
}

/** The name Alfred gave in his first answer, tidied: one line, no quotes, cut to NAME_MAX. Null for none. */
export function givenName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const tidy = name.replace(/\s+/g, ' ').replace(/^["“'‘]+|["”'’.]+$/g, '').trim();
  return tidy ? tidy.slice(0, NAME_MAX).trim() : null;
}

/** A run chat's name: its check-in's ("Check-in · Jordan's reply"). */
export const runChatName = (title: string) => `Check-in · ${title}`;

/** The first sentence of an answer, for a check-in's row ("Jordan hasn't replied."). */
export function firstSentence(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  const end = line.search(/[.!?](\s|$)/);
  return end >= 0 ? line.slice(0, end + 1) : line;
}

export type CheckInGroup = 'ready' | 'upcoming' | 'earlier';

interface GroupedRow {
  status: 'upcoming' | 'ready' | 'closed';
  dueAt: string;
  ranAt: string | null;
  closedAt: string | null;
  id: number;
}

/** Check-ins' group for a row: Ready to read, Upcoming or Earlier. */
export function checkInGroup(row: Pick<GroupedRow, 'status'>): CheckInGroup {
  return row.status === 'ready' ? 'ready' : row.status === 'upcoming' ? 'upcoming' : 'earlier';
}

/**
 * Check-ins' three groups in their order: Ready to read newest run first, Upcoming soonest first,
 * Earlier most recently closed first. Ties go by id, the newer first.
 */
export function groupCheckIns<T extends GroupedRow>(rows: T[]): Record<CheckInGroup, T[]> {
  const groups: Record<CheckInGroup, T[]> = {ready: [], upcoming: [], earlier: []};
  for (const row of rows) groups[checkInGroup(row)].push(row);
  const by = (key: (row: T) => string, newest: boolean) => (a: T, b: T) => {
    const order = newest ? key(b).localeCompare(key(a)) : key(a).localeCompare(key(b));
    return order || b.id - a.id;
  };
  groups.ready.sort(by(row => row.ranAt ?? row.dueAt, true));
  groups.upcoming.sort(by(row => row.dueAt, false));
  groups.earlier.sort(by(row => row.closedAt ?? row.ranAt ?? row.dueAt, true));
  return groups;
}

/** What a check-in's run is told, with each email and item already put in a line. */
export interface RunContext {
  what: string;
  asked: string;
  // When the user said it, as "Mon Oct 5 11:20" in their zone.
  askedWhen: string;
  note: string;
  emails: string[];
  items: string[];
  // Set with Check in on this (from a task or an email), with no words of the user's: its own lead in
  // place of their words and Alfred's note, the note being the user's.
  sheet?: CheckInSheetSource | null;
  // "Only if it's not done": each task its condition names, put in a line with how it stands now
  // ("\"Car Wash\" is open", "... was deleted").
  condition?: string[];
  // Asked again: what was said in its chat before, oldest first, each turn's time put as askedWhen is.
  earlier?: RunEarlier[];
}

/** A turn of a run chat, as a run asked again is told it: a run's finding, or the user's follow-up. */
export interface RunEarlier {
  at: string;
  run: boolean;
  question: string;
  answer: string | null;
}

const said = (turn: RunEarlier) => (turn.run
  ? `- ${turn.at}, your check found: ${JSON.stringify(turn.answer ?? '')}`
  : `- ${turn.at}, the user asked: ${JSON.stringify(turn.question)}${turn.answer ? ` You answered: ${JSON.stringify(turn.answer)}` : ''}`);

/** Said in a run's system prompt, after Alfred's own: what a check-in's run is and how it ends. */
export const RUN_GUIDE = 'This conversation is a check-in the user asked you to make at this time. Its first message holds what they asked, what you said you would check, a note you saved on what matters, and the emails and items it rests on. Check it now with your tools: what has changed since is what matters, so search for anything newer. Then call answer once, leading with what you found ("Jordan hasn\'t replied." or "Jordan replied Wednesday: parking is in Lot C."). When there\'s nothing the user needs to read (what they were waiting for already came, and they would have seen it), set quiet true: the check-in closes quietly. Give no choices: this check asks the user nothing.';

/**
 * A check-in run's first message: its saved context alone, so the chat it came from isn't read again.
 * Asked again, it also says what was said in its own chat: each run's finding and each follow-up,
 * as words, without the tool calls that found them.
 */
export function runOpening(context: RunContext): string {
  return [
    ...(context.sheet ? [...sheetOpening(context.sheet, context.askedWhen, context.note), `What it checks: ${context.what}`] : [
      `Check-in. The user asked, ${context.askedWhen}: ${JSON.stringify(context.asked)}`,
      `What you said you would check: ${context.what}`,
      `Your note on what matters: ${context.note}`,
    ]),
    context.emails.length ? `The emails it rests on (read them with get_email):\n${context.emails.map(line => `- ${line}`).join('\n')}` : 'It rests on no email.',
    ...(context.items.length ? [`The events and tasks it rests on:\n${context.items.map(line => `- ${line}`).join('\n')}`] : []),
    ...(context.condition?.length ? [`They asked for it only if this isn't done, and it isn't, so it runs:\n${context.condition.map(line => `- ${line}`).join('\n')}\nA task that was deleted is gone: say so.`] : []),
    ...(context.earlier?.length ? [
      `You have checked this before, in this chat. What was said in it, oldest first:\n${context.earlier.map(said).join('\n')}`,
      'The user asked you to check again now. Check afresh with your tools, as what you found before may have changed.',
    ] : []),
  ].join('\n\n');
}

/** A chat search's words: lower-cased, each at least one character, quotes dropped. */
export function searchWords(query: string): string[] {
  return query.toLowerCase().replace(/["“”]/g, ' ').split(/\s+/).filter(Boolean);
}

const AROUND = 36;

/**
 * Whether a chat's texts (what was said in it, then its name) hold every word, and if so the
 * run of text to show for it: around the first word's first place, in the first text that has it,
 * with the word's place in that run. Null when a word is missing.
 */
export function chatMatch(texts: string[], words: string[]): {text: string; start: number; end: number} | null {
  if (!words.length) return null;
  const whole = texts.join('\n').toLowerCase();
  if (!words.every(word => whole.includes(word))) return null;
  for (const text of texts) {
    const at = text.toLowerCase().indexOf(words[0]!);
    if (at < 0) continue;
    const line = text.replace(/\s+/g, ' ');
    const place = line.toLowerCase().indexOf(words[0]!);
    const from = place > AROUND ? line.lastIndexOf(' ', place - AROUND) + 1 : 0;
    const lead = from > 0 ? '…' : '';
    const shown = `${lead}${line.slice(from)}`;
    const start = place - from + lead.length;
    return {text: shown, start, end: start + words[0]!.length};
  }
  return null;
}
