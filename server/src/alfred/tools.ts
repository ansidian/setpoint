// Alfred's tools, run for the model (the same queries and commands the UI uses).
// search_mail is the search field's own query (unlogged), sent mail included. get_email is the reader's record,
// each link as its domain, with the other emails of its thread (the reader's conversation), which it
// may then read and cite.
// list_items is the calendar's range read (an event's place and address as one location, the line
// Google keeps). search_calendar is Calendar's own search, with undated Todoist tasks too.
// propose_item builds the same proposal as Add to calendar / Add as task, from an email or from the
// user's words alone. propose_change prepares a change to an existing item for the editor's Save.
// Both take what the editor sets beyond the title, day, times and place: a description, reminders,
// a calendar or colour by name (naming.ts), Time to Leave, a repeat and an event's last day.
// read_attachment hands the model a PDF attached to an email it has seen, as a document. A module's
// registered tools (Jobs') run here too. None of them changes anything: a registered tool that
// proposes a fix (Jobs' propose_fix) only offers it, for the user's Apply.
//
// Each tool has one result shape as JSON. A failure is a short reason the model can act on (without
// provider bodies). Date ranges are checked and capped (92 days, 366 with a query). Email text is
// fenced as untrusted. A proposal (a new item or a change) needs no guard, since it changes nothing
// until the user applies it: the prompt alone tells him to propose only what the user asked for.
// Whether a propose call is proposed, asked for or done (Settings › Alfred), and how many a question
// may take, is ask.ts's: `proposalFor` builds what the call would make, and runTool proposes it.
import type {AnswerApplicationOut, AnswerItemOut, ItemKind, ItemOut, ProposalOut, RecurringScope} from '@setpoint/shared';
import {calendarSearchInput, LEAVE_BUFFER_MAX, RECURRING_SCOPES, REMINDER_LIMIT_MINUTES, searchInput} from '@setpoint/shared';
import {and, asc, eq} from 'drizzle-orm';
import {bodyOf} from '../db/bodies.ts';
import * as t from '../db/schema.ts';
import {forModels} from '../domain/searchBody.ts';
import {chipWords} from '../domain/searchChips.ts';
import {addDays, daysBetween, localDay, localTime} from '../domain/time.ts';
import {joinLocation} from '../providers/gcal/normalize.ts';
import {itemDetail, itemsInRange} from '../queries/items.ts';
import {conversationOf} from '../queries/thread.ts';
import {searchCalendar} from '../search/calendar.ts';
import {searchMail} from '../search/search.ts';
import {getSettings, placeOrSaved} from '../settings.ts';
import type {Store} from '../store.ts';
import {calendarNamed, colourNamed} from './naming.ts';
import {fenced} from './prompt.ts';
import {proposeChange, proposeFromMessage, proposeFromWords, REPEATS} from './proposals.ts';
import type {StoredFix} from '../db/schema.ts';
import {MAX_FIXES} from './registered.ts';
import type {AlfredRegistration} from './registered.ts';
import type {ChangeEdits, Extras, Repeat} from './proposals.ts';
import type {Invite} from './proposals.ts';

const SEARCH_PAGE = 10;
const CALENDAR_PAGE = 20;
const BODY_LIMIT = 20_000;
const MAX_RANGE_DAYS = 92;
const MAX_QUERY_RANGE_DAYS = 366;
/** The biggest PDF read_attachment reads (10 MB). */
export const MAX_PDF_BYTES = 10 * 1024 * 1024;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface ToolContext {
  store: Store;
  // Emails this conversation has seen (search results, emails read, the email it's about): what an
  // answer may cite and a proposal may come from.
  seen: Set<number>;
  // Emails read with get_email this question.
  read: number[];
  // What this question searched, as the field shows it ("Northwind · Rejection · Mar 2026").
  searched: string[];
  proposals: ProposalOut[];
  // The invite of an email a proposal is asked for, read before the tool runs (the tools
  // themselves don't wait on a provider). An email with none has null or no entry.
  invites?: Map<number, Invite | null>;
  // A PDF's bytes by attachment id, read before read_attachment runs, as the invites are. Null when
  // the provider couldn't give them.
  files?: Map<number, Uint8Array | null>;
  // The attachments read this question, each read once.
  documents?: Set<number>;
  // The events and tasks list_items and search_calendar gave this question, by key: what an answer may cite.
  items?: Map<string, AnswerItemOut>;
  // The registered tools on for this question (Jobs'), and the applications they gave, by id: what
  // an answer may cite.
  registered?: AlfredRegistration[];
  applications?: Map<number, AnswerApplicationOut>;
  // The fixes registered tools proposed this question, up to MAX_FIXES.
  fixes?: StoredFix[];
}

export interface ToolOutcome {
  output: string;
  error: boolean;
  // A PDF for the model, sent with the result (read_attachment's).
  document?: {data: string; title: string};
}

const ok = (value: unknown): ToolOutcome => ({output: JSON.stringify(value), error: false});
const fail = (reason: string): ToolOutcome => ({output: JSON.stringify({error: reason}), error: true});
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const integer = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : null);

function accountLabels(store: Store): Map<number, string> {
  return new Map(store.db.select({id: t.accounts.id, label: t.accounts.label}).from(t.accounts).all().map(row => [row.id, row.label]));
}

function searchTool(context: ToolContext, input: Record<string, unknown>): ToolOutcome {
  const query = text(input.query);
  if (!query) return fail('query is required: the words to search for.');
  const offset = Math.max(0, integer(input.offset) ?? 0);
  // Mail the user sent is searched too, so an earlier reply can be found.
  const out = searchMail(context.store, searchInput.parse({text: query, offset, limit: SEARCH_PAGE, sent: 'include'}), {log: false, matching: 'broad', byEmail: true});
  const searched = [...out.chips.map(chipWords), out.text].filter(Boolean).join(' · ');
  if (searched && !context.searched.includes(searched)) context.searched.push(searched);
  const accounts = accountLabels(context.store);
  const zone = context.store.timeZone;
  for (const result of out.results) context.seen.add(result.id);
  return ok({
    searched, total: out.total, next_offset: out.next_offset,
    results: out.results.map(result => ({
      message_id: result.id,
      date: localDay(result.received_at, zone),
      time: localTime(result.received_at, zone),
      account: accounts.get(result.account_id) ?? null,
      type: result.type,
      matched: result.reasons.map(reason => reason.label),
      email: fenced(result.id, [
        `From: ${result.from_name} <${result.from_address}>${result.organisation ? ` (${result.organisation})` : ''}`,
        ...(result.sent_only ? [`To: ${result.to ? result.to.map(one => (one.name ? `${one.name} <${one.address}>` : one.address)).join(', ') : 'unknown'}`] : []),
        `Subject: ${result.subject}`,
        result.excerpt,
      ].join('\n')),
    })),
  });
}

function emailTool(context: ToolContext, input: Record<string, unknown>): ToolOutcome {
  const messageId = integer(input.message_id);
  if (!messageId) return fail('message_id is required: use one from search_mail\'s results.');
  const row = context.store.db.select().from(t.messages).where(eq(t.messages.id, messageId)).get();
  if (!row || row.trashedAt) return fail(`No email with message_id ${messageId}; search again.`);
  context.seen.add(row.id);
  if (!context.read.includes(row.id)) context.read.push(row.id);
  const attachments = context.store.db.select({attachment_id: t.attachments.id, filename: t.attachments.filename, mime_type: t.attachments.mimeType, size_bytes: t.attachments.sizeBytes})
    .from(t.attachments).where(eq(t.attachments.messageId, row.id)).orderBy(asc(t.attachments.id)).all();
  const zone = context.store.timeZone;
  const thread = conversationOf(context.store, row);
  for (const other of thread) context.seen.add(other.id);
  const read = forModels(bodyOf(context.store.db, row.id).bodyText);
  const body = read.length > BODY_LIMIT ? `${read.slice(0, BODY_LIMIT)}\n[…the rest of this email was cut]` : read;
  return ok({
    message_id: row.id,
    account: accountLabels(context.store).get(row.accountId) ?? null,
    date: localDay(row.receivedAt, zone),
    time: localTime(row.receivedAt, zone),
    key_date: row.keyDate,
    attachments,
    email: fenced(row.id, [
      `From: ${row.fromName} <${row.fromAddress}>${row.organisation ? ` (${row.organisation})` : ''}`,
      `Subject: ${row.subject}`,
      '',
      body,
    ].join('\n')),
    // The thread's other emails, oldest first, the user's own replies marked sent. Their sender and
    // subject are fenced like a search result's.
    thread: thread.map(other => ({
      message_id: other.id, sent: other.sent, date: localDay(other.received_at, zone), time: localTime(other.received_at, zone),
      email: fenced(other.id, [`From: ${other.from_name} <${other.from_address}>`, `Subject: ${other.subject}`].join('\n')),
    })),
  });
}

function itemsTool(context: ToolContext, input: Record<string, unknown>): ToolOutcome {
  const from = text(input.from);
  const to = text(input.to);
  if (!DATE.test(from) || !DATE.test(to) || Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) return fail('from and to must be dates, YYYY-MM-DD.');
  if (to < from) return fail('to must be on or after from.');
  const query = text(input.query).toLowerCase();
  const limit = query ? MAX_QUERY_RANGE_DAYS : MAX_RANGE_DAYS;
  if (daysBetween(from, to) > limit) return fail(query ? `At most ${MAX_QUERY_RANGE_DAYS} days at a time.` : `At most ${MAX_RANGE_DAYS} days at a time without a query (with one, up to ${MAX_QUERY_RANGE_DAYS}).`);
  const calendars = calendarNames(context.store);
  const items = itemsInRange(context.store, from, addDays(to, 1)).items.filter(item => !query || item.title.toLowerCase().includes(query));
  return ok({total: items.length, items: items.map(item => citable(context, item, calendars))});
}

const calendarNames = (store: Store) => new Map(store.db.select({id: t.calendars.id, name: t.calendars.name}).from(t.calendars).all().map(row => [row.id, row.name]));

/** An item as an answer cites it (and his action's line opens it). */
export function answerItemOf(item: ItemOut, timeZone: string): AnswerItemOut {
  const date = item.starts_at ? localDay(item.starts_at, timeZone) : item.start_date ?? item.due_date;
  return {
    key: item.key, id: item.id, kind: item.kind, calendar_id: item.calendar_id, title: item.title, date,
    start: item.all_day ? null : item.starts_at ?? item.due_at, all_day: item.all_day, occurrence_start: item.occurrence_start,
  };
}

/** An item as the calendar tools give it to the model, kept by key for the answer to cite. */
function citable(context: ToolContext, item: ItemOut, calendars: Map<number, string>) {
  const zone = context.store.timeZone;
  const {date} = answerItemOf(item, zone);
  context.items?.set(item.key, answerItemOf(item, zone));
  return {
    key: item.key, id: item.id, kind: item.kind, title: item.title, calendar: calendars.get(item.calendar_id) ?? null,
    date, start: item.starts_at ? localTime(item.starts_at, zone) : item.due_at ? localTime(item.due_at, zone) : null,
    end: item.ends_at ? localTime(item.ends_at, zone) : null,
    all_day: item.all_day, location: joinLocation(item.place, item.address) || null, done: item.done,
    ...(item.recurring ? {recurring: true} : {}), ...(item.project ? {project: item.project} : {}),
  };
}

function searchCalendarTool(context: ToolContext, input: Record<string, unknown>): ToolOutcome {
  const query = text(input.query);
  if (!query) return fail('query is required: the words to search for.');
  const offset = Math.max(0, integer(input.offset) ?? 0);
  const out = searchCalendar(context.store, calendarSearchInput.parse({text: query.slice(0, 500), offset, limit: CALENDAR_PAGE}), {undated: true});
  const searched = [...out.chips.map(chip => chip.label), out.text].filter(Boolean).join(' · ');
  if (searched && !context.searched.includes(searched)) context.searched.push(searched);
  const calendars = calendarNames(context.store);
  const matched = (reasons: {key: string; value: string}[]) => reasons.map(reason => `${reason.key} ${reason.value}`);
  return ok({
    searched, total: out.total, next_offset: out.next_offset,
    results: out.results.map(result => ({...citable(context, result.item, calendars), upcoming: result.upcoming, matched: matched(result.reasons)})),
    // Todoist tasks with no date that match, on the first page only.
    undated: offset ? [] : out.undated.map(hit => ({...citable(context, hit.item, calendars), matched: matched(hit.reasons)})),
  });
}

const MAX_REMINDERS = 5;

/**
 * What a propose call sets beyond the title, day, times and place, checked and its names matched,
 * or why not. `accountId` keeps a changed event's calendar on its account. `timed` and `placed` say
 * whether the item will have a start and a place, which Time to Leave needs, and `leaves` whether a
 * changed event has Time to Leave already, which its own buffer needs.
 */
function extrasOf(context: ToolContext, input: Record<string, unknown>, kind: ItemKind, {accountId = null, timed, placed, date, leaves = false}: {accountId?: number | null; timed: boolean; placed: boolean; date: string | null; leaves?: boolean}): Extras | ToolOutcome {
  const extras: Extras = {};
  const event = kind === 'event';
  if (input.description !== undefined) {
    if (typeof input.description !== 'string') return fail('description must be text.');
    if (input.description.trim()) extras.description = input.description.slice(0, 5000);
  }
  if (input.reminders !== undefined) {
    const list = Array.isArray(input.reminders) ? input.reminders.map(integer) : null;
    if (!list || list.some(minutes => minutes === null || minutes > REMINDER_LIMIT_MINUTES)) return fail(`reminders must be whole minutes before, each 0 to ${REMINDER_LIMIT_MINUTES}.`);
    if (list.length > MAX_REMINDERS) return fail(`At most ${MAX_REMINDERS} reminders.`);
    extras.reminders = [...new Set(list as number[])];
  }
  if (input.leave_reminder !== undefined) {
    if (typeof input.leave_reminder !== 'boolean') return fail('leave_reminder must be true or false.');
    if (input.leave_reminder) {
      if (!event) return fail('Time to Leave is for events; a task has none.');
      if (!getSettings(context.store).time_to_leave.enabled) return fail('Time to Leave is off in Settings › Notifications; say so rather than proposing it.');
      if (!timed || !placed) return fail('Time to Leave needs a start time and a place.');
    }
    extras.leave_reminder = input.leave_reminder;
  }
  if (input.leave_buffer !== undefined) {
    if (!event) return fail('Time to Leave is for events; a task has none.');
    const minutes = input.leave_buffer === null ? null : integer(input.leave_buffer);
    if (input.leave_buffer !== null && (minutes === null || minutes < 0)) return fail(`leave_buffer must be whole minutes from 0 to ${LEAVE_BUFFER_MAX}, or null for Settings' buffer.`);
    if (minutes !== null && minutes > LEAVE_BUFFER_MAX) return fail(`A Time to Leave buffer is ${LEAVE_BUFFER_MAX} min at most; say so rather than proposing more.`);
    if (minutes !== null && !(extras.leave_reminder ?? leaves)) return fail('A Time to Leave buffer needs Time to Leave: give leave_reminder true too.');
    extras.leave_buffer = minutes;
  }
  if (input.calendar !== undefined && text(input.calendar)) {
    if (!event) return fail('A task goes to Todoist; calendar is for events.');
    const named = calendarNamed(context.store, text(input.calendar), accountId);
    if ('error' in named) return fail(named.error);
    extras.calendar_id = named.value;
  }
  if (input.colour !== undefined) {
    if (!event) return fail('A task has no colour of its own.');
    if (!text(input.colour) || /^(none|calendar)$/i.test(text(input.colour))) extras.colour = null;
    else {
      const named = colourNamed(text(input.colour));
      if ('error' in named) return fail(named.error);
      extras.colour = named.value;
    }
  }
  if (input.repeat !== undefined) {
    if (!(REPEATS as readonly unknown[]).includes(input.repeat)) return fail(`repeat must be one of ${REPEATS.join(', ')}.`);
    if (input.repeat !== 'none' && !date) return fail('A repeat starts on a day: give the date too.');
    extras.repeat = input.repeat as Repeat;
  }
  if (input.end_date !== undefined && text(input.end_date)) {
    const last = text(input.end_date);
    if (!event) return fail('end_date is for an event over several days.');
    if (!DATE.test(last) || Number.isNaN(Date.parse(last))) return fail('end_date must be YYYY-MM-DD.');
    if (!date || last < date) return fail('end_date is the last day, on or after date.');
    extras.end_date = last;
  }
  return extras;
}

const failed = (value: Extras | ToolOutcome): value is ToolOutcome => 'output' in value && 'error' in value;

function proposeTool(context: ToolContext, input: Record<string, unknown>): ProposalOut | ToolOutcome {
  // With no email, the proposal is the user's words alone.
  const messageId = input.message_id === undefined || input.message_id === null ? null : integer(input.message_id);
  if (messageId !== null && (!messageId || !context.seen.has(messageId))) return fail('message_id must be an email from this conversation\'s searches or reads; leave it out for a proposal from the user\'s words.');
  const kind = input.kind;
  if (kind !== 'event' && kind !== 'task') return fail('kind must be event or task.');
  const date = text(input.date);
  const start = text(input.start_time);
  const end = text(input.end_time);
  if (date && (!DATE.test(date) || Number.isNaN(Date.parse(date)))) return fail('date must be YYYY-MM-DD.');
  if ((start && !TIME.test(start)) || (end && !TIME.test(end))) return fail('Times must be 24-hour HH:MM.');
  if (end && !start) return fail('An end time needs a start time.');
  if (text(input.end_date) && start && !end) return fail('An event over several days with a start_time needs its end_time on end_date.');
  // A place that names a saved one is its address.
  const place = placeOrSaved(context.store, text(input.place));
  // From an email, its day, time and place may come from it; the extras are checked against what it gives.
  const fromEmail = messageId === null ? null : proposeFromMessage(context.store, messageId, kind as ItemKind, {
    ...(text(input.title) ? {title: text(input.title)} : {}),
    ...(date ? {date} : {}),
    ...(start ? {start, end: end || null} : {}),
    ...(place ? {place: place} : {}),
  }, context.invites?.get(messageId) ?? null);
  if (messageId === null && !text(input.title)) return fail('title is required for a proposal from the user\'s words.');
  const day = fromEmail ? fromEmail.item.start_date ?? fromEmail.item.due_date ?? (fromEmail.item.starts_at ? localDay(fromEmail.item.starts_at, context.store.timeZone) : null) : date || null;
  const extras = extrasOf(context, input, kind as ItemKind, {
    timed: fromEmail ? Boolean(fromEmail.item.starts_at) : Boolean(start), placed: fromEmail ? Boolean(fromEmail.item.place) : Boolean(place), date: day,
  });
  if (failed(extras)) return extras;
  const proposal = messageId === null
    ? proposeFromWords(context.store, kind as ItemKind, {title: text(input.title), date: date || null, start: start || null, end: start ? end || null : null, place: place || null}, extras)
    : proposeFromMessage(context.store, messageId, kind as ItemKind, {
      ...(text(input.title) ? {title: text(input.title)} : {}),
      ...(date ? {date} : {}),
      ...(start ? {start, end: end || null} : {}),
      ...(place ? {place: place} : {}),
    }, context.invites?.get(messageId) ?? null, extras);
  return proposal;
}

/**
 * The item a key names (a recurring event's occurrence by "id@start"), as the calendar shows it, or
 * null when there's no such item or occurrence.
 */
function itemByKey(store: Store, key: string): ItemOut | null {
  const match = /^(\d+)(?:@(.+))?$/.exec(key);
  if (!match) return null;
  if (!match[2]) {
    try {
      return itemDetail(store, Number(match[1]));
    } catch {
      return null;
    }
  }
  const start = Date.parse(match[2]);
  if (Number.isNaN(start)) return null;
  const day = localDay(new Date(start).toISOString(), store.timeZone);
  return itemsInRange(store, addDays(day, -1), addDays(day, 2)).items.find(item => item.key === key) ?? null;
}

/**
 * Whether an item is a whole series, named with no occurrence. An occurrence Google expands, or one
 * changed on its own, is a row of its own, with no `occurrence_start` either: its row says which.
 */
function isWholeSeries(store: Store, item: ItemOut): boolean {
  if (item.kind !== 'event' || !item.recurring || item.occurrence_start) return false;
  return store.db.select({series: t.items.recurringItemId}).from(t.items).where(eq(t.items.id, item.id)).get()?.series === null;
}

function proposeChangeTool(context: ToolContext, input: Record<string, unknown>): ProposalOut | ToolOutcome {
  const key = text(input.key);
  const item = key ? itemByKey(context.store, key) : null;
  if (!item) return fail('key must be an event or task\'s key from search_calendar or list_items (a recurring event\'s occurrence by its own key from list_items).');
  if (item.read_only) return fail(`${item.title} is one of Google's own kinds of event; it can't be changed here.`);
  const scope = input.scope === undefined ? 'this' : input.scope;
  if (!(RECURRING_SCOPES as readonly unknown[]).includes(scope)) return fail('scope must be this, following or all.');
  // Whatever the scope, a series changes from one of its occurrences: Save would be refused without it.
  if (isWholeSeries(context.store, item)) return fail(`To change ${item.title}, one of its events or the whole series, use an occurrence's own key from list_items, with the scope.`);
  const date = text(input.date);
  const start = text(input.start_time);
  const end = text(input.end_time);
  if (date && (!DATE.test(date) || Number.isNaN(Date.parse(date)))) return fail('date must be YYYY-MM-DD.');
  if ((start && !TIME.test(start)) || (end && !TIME.test(end))) return fail('Times must be 24-hour HH:MM.');
  const given = typeof input.place === 'string' ? placeOrSaved(context.store, input.place.trim()) || null : undefined;
  const place = given === undefined ? item.place : given;
  const accountId = context.store.db.select({accountId: t.calendars.accountId}).from(t.calendars).where(eq(t.calendars.id, item.calendar_id)).get()?.accountId ?? null;
  const day = date || (item.starts_at ? localDay(item.starts_at, context.store.timeZone) : item.start_date ?? item.due_date);
  const extras = extrasOf(context, input, item.kind, {accountId, timed: input.all_day === true ? false : Boolean(start || (!item.all_day && item.starts_at)), placed: Boolean(place || (given === undefined && item.address)), date: day, leaves: item.leave_reminder});
  if (failed(extras)) return extras;
  delete extras.end_date;
  const edits: ChangeEdits = {
    ...(text(input.title) ? {title: text(input.title)} : {}),
    ...(date ? {date} : {}), ...(start ? {start} : {}), ...(end ? {end} : {}),
    ...(input.all_day === true ? {all_day: true} : {}),
    ...(given !== undefined ? {place: given} : {}),
    ...extras,
  };
  if (!Object.keys(edits).length) return fail('Say what changes: title, date, start_time, end_time, all_day, place, description, reminders, leave_reminder, leave_buffer, calendar, colour or repeat.');
  let proposal: ProposalOut | null;
  try {
    proposal = proposeChange(context.store, item, edits, scope as RecurringScope);
  } catch (error) {
    return fail((error as Error).message);
  }
  if (!proposal) return fail(`That's how ${item.title} already is; nothing would change.`);
  return proposal;
}

/** An existing item as a proposal's `item` shows it: as it is now. */
function asProposed(item: ItemOut, timeZone: string): ProposalOut['item'] {
  return {
    kind: item.kind, calendar_id: item.calendar_id, title: item.title, all_day: item.all_day, starts_at: item.starts_at, ends_at: item.ends_at,
    start_date: item.start_date, end_date: item.end_date, due_date: item.due_date, due_at: item.due_at, time_zone: item.time_zone ?? timeZone, place: item.place, project: item.project,
  };
}

/**
 * complete_task: a task, as it is, to mark done (a repeating one by its open occurrence, its due
 * date). Refused for an event, a task already done or one Setpoint can only read, under any row:
 * a proposal of it would fail the same way.
 */
function completeTool(context: ToolContext, input: Record<string, unknown>): ProposalOut | ToolOutcome {
  const key = text(input.key);
  const item = key ? itemByKey(context.store, key) : null;
  if (!item) return fail('key must be a task\'s key from search_calendar or list_items.');
  if (item.kind !== 'task') return fail(`${item.title} is an event; only Todoist tasks are completed. Say so.`);
  if (item.done) return fail(`${item.title} is already done. Say so.`);
  if (item.read_only) return fail(`${item.title} is read-only in Setpoint, so it can't be completed here. Say so.`);
  if (item.recurring && !item.due_date) return fail(`${item.title} repeats but Todoist gave it no open day, so it's completed in Todoist. Say so.`);
  return {kind: 'task', message_id: null, item: asProposed(item, context.store.timeZone), from_email: [], conflict: null, close: {kind: 'complete', item, scope: 'this'}};
}

/**
 * delete_item: an event or task, as it is, to delete: a recurring event's occurrence alone (scope
 * this) unless the call says following or all. Refused for one Setpoint can only read or a done task.
 */
function deleteTool(context: ToolContext, input: Record<string, unknown>): ProposalOut | ToolOutcome {
  const key = text(input.key);
  const item = key ? itemByKey(context.store, key) : null;
  if (!item) return fail('key must be an event or task\'s key from search_calendar or list_items (a recurring event\'s occurrence by its own key from list_items).');
  if (item.read_only) return fail(`${item.title} is on a calendar Setpoint can only read (or is one of Google's own kinds of event), so it can't be deleted here. Say so.`);
  if (item.kind === 'task' && item.done) return fail(`${item.title} is already done; a done task isn't deleted here. Say so.`);
  const scope = input.scope === undefined ? 'this' : input.scope;
  if (!(RECURRING_SCOPES as readonly unknown[]).includes(scope)) return fail('scope must be this, following or all.');
  const series = item.kind === 'event' && item.recurring;
  if (scope !== 'all' && isWholeSeries(context.store, item)) return fail(`To delete one of ${item.title}'s events, or it and those after, use that occurrence's own key from list_items; or give scope all for the whole series.`);
  return {kind: item.kind, message_id: null, item: asProposed(item, context.store.timeZone), from_email: [], conflict: null, close: {kind: 'delete', item, scope: series ? scope as RecurringScope : 'all'}};
}

/** Whether a propose call failed: its reason, for the model. */
export const failedCall = (value: ProposalOut | ToolOutcome): value is ToolOutcome => 'output' in value;

/** The tools whose call is an action: proposed, asked for or done as its row in Settings › Alfred says. */
export const ACTION_TOOLS = ['propose_item', 'propose_change', 'complete_task', 'delete_item'] as const;
export type ActionTool = (typeof ACTION_TOOLS)[number];
export const isActionTool = (name: string): name is ActionTool => (ACTION_TOOLS as readonly string[]).includes(name);

/** What an action tool's call would do, as a proposal, or why it can't. Nothing is kept. */
export function proposalFor(context: ToolContext, name: ActionTool, input: Record<string, unknown> | null): ProposalOut | ToolOutcome {
  if (!input) return fail('The arguments weren\'t a JSON object.');
  switch (name) {
    case 'propose_item': return proposeTool(context, input);
    case 'propose_change': return proposeChangeTool(context, input);
    case 'complete_task': return completeTool(context, input);
    case 'delete_item': return deleteTool(context, input);
  }
}

/** The result a proposal kept for the user's Create or Save gives the model. */
export function proposedResult(proposal: ProposalOut, extra: Record<string, unknown> = {}): ToolOutcome {
  const {change, close} = proposal;
  if (close) return ok({ready: true, title: close.item.title, [close.kind]: true, ...(close.kind === 'delete' && close.item.kind === 'event' && close.item.recurring ? {scope: close.scope} : {}), ...extra});
  return ok(change
    ? {ready: true, title: change.item.title, changes: Object.keys(change.changes), scope: change.scope, conflict: proposal.conflict?.label ?? null, ...extra}
    : {ready: true, title: proposal.item.title, conflict: proposal.conflict?.label ?? null, ...extra});
}

/** Proposes it: a card in his answer for the user's Create or Save. */
function propose(context: ToolContext, built: ProposalOut | ToolOutcome): ToolOutcome {
  if (failedCall(built)) return built;
  context.proposals.push(built);
  return proposedResult(built);
}

const isPdf = (file: {filename: string; mimeType: string}) => file.mimeType.toLowerCase() === 'application/pdf' || /\.pdf$/i.test(file.filename);

/**
 * The attachment a read_attachment call asks for, when it's a PDF within the cap on an email this
 * conversation has seen: the one ask.ts reads the bytes of before the tool runs. Otherwise a reason.
 */
export function attachmentAsked(context: ToolContext, input: Record<string, unknown> | null): {messageId: number; id: number; filename: string} | {reason: string} {
  const messageId = integer(input?.message_id);
  const attachmentId = integer(input?.attachment_id);
  if (!messageId || !attachmentId) return {reason: 'message_id and attachment_id are required: use them from get_email\'s attachments.'};
  if (!context.seen.has(messageId)) return {reason: 'message_id must be an email from this conversation\'s searches or reads.'};
  const file = context.store.db.select({id: t.attachments.id, filename: t.attachments.filename, mimeType: t.attachments.mimeType, sizeBytes: t.attachments.sizeBytes})
    .from(t.attachments).where(and(eq(t.attachments.id, attachmentId), eq(t.attachments.messageId, messageId))).get();
  if (!file) return {reason: `That email has no attachment ${attachmentId}; use one from get_email's attachments.`};
  if (!isPdf(file)) return {reason: `${file.filename} isn't a PDF; only PDFs can be read.`};
  if (file.sizeBytes > MAX_PDF_BYTES) return {reason: `${file.filename} is over 10 MB, too big to read.`};
  return {messageId, id: file.id, filename: file.filename};
}

function readAttachmentTool(context: ToolContext, input: Record<string, unknown>): ToolOutcome {
  const asked = attachmentAsked(context, input);
  if ('reason' in asked) return fail(asked.reason);
  if (context.documents?.has(asked.id)) return fail(`${asked.filename} was already read for this question; it's above.`);
  const bytes = context.files?.get(asked.id) ?? null;
  if (!bytes) return fail(`The provider no longer has ${asked.filename}.`);
  if (bytes.byteLength > MAX_PDF_BYTES) return fail(`${asked.filename} is over 10 MB, too big to read.`);
  context.documents?.add(asked.id);
  return {...ok({message_id: asked.messageId, filename: asked.filename}), document: {data: Buffer.from(bytes).toString('base64'), title: asked.filename}};
}

/** Runs one of Alfred's tools (not `answer`, which ends the question). */
export function runTool(context: ToolContext, name: string, input: Record<string, unknown> | null): ToolOutcome {
  if (!input) return fail('The arguments weren\'t a JSON object.');
  switch (name) {
    case 'search_mail': return searchTool(context, input);
    case 'get_email': return emailTool(context, input);
    case 'read_attachment': return readAttachmentTool(context, input);
    case 'list_items': return itemsTool(context, input);
    case 'search_calendar': return searchCalendarTool(context, input);
    case 'propose_item': return propose(context, proposeTool(context, input));
    case 'propose_change': return propose(context, proposeChangeTool(context, input));
    case 'complete_task': return propose(context, completeTool(context, input));
    case 'delete_item': return propose(context, deleteTool(context, input));
    default: {
      const owner = context.registered?.find(one => one.tools.some(tool => tool.name === name));
      if (!owner) return fail(`There's no tool called ${name}.`);
      const fixes = context.fixes ?? (context.fixes = []);
      if (owner.proposing?.includes(name)) {
        if (fixes.length >= MAX_FIXES) return fail(`Only ${MAX_FIXES} fixes per answer; propose the rest when the user asks again.`);
      }
      const applications = context.applications ?? (context.applications = new Map());
      return owner.run({
        store: context.store, seen: context.seen, cite: application => applications.set(application.application_id, application),
        propose: fix => fixes.push({...fix, evidence_ids: [...new Set(fix.evidence_ids.filter(id => context.seen.has(id)))]}),
      }, name, input);
    }
  }
}
