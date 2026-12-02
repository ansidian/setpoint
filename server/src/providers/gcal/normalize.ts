// Google events as items, and items as Google event bodies, keeping what Google says. All-day is a
// `date` start (Google's end date is already exclusive, as Setpoint's). A master is an event with
// `recurrence`. An exception names its `recurringEventId` and `originalStartTime`. A cancelled one
// is deleted, as is one the user declined. Rooms and equipment aren't attendees. An untitled event
// is "(No title)". Only `default` events can be changed here (birthdays, focus time and
// out-of-office are Google's own).
import {LEAVE_BUFFER_MAX} from '@setpoint/shared';
import {eventColourOf, EVENT_COLOUR_IDS} from '../../domain/colours.ts';
import {parseRule} from '../../domain/recurrence.ts';
import {addDays, localDay} from '../../domain/time.ts';
import type {ItemRow} from '../../commands/itemMirror.ts';
import type {EventTime, GoogleEvent} from './api.ts';

/** The columns an event fills, as the mirror stores it. */
export type EventColumns = Pick<ItemRow,
  'title' | 'allDay' | 'startsAt' | 'endsAt' | 'startDate' | 'endDate' | 'timeZone' | 'recurrence' | 'place' | 'address' | 'attendees' | 'reminders' | 'leaveReminder' | 'leaveBuffer' | 'etag' | 'expanded' | 'readOnly' | 'birthday' | 'colour' | 'sourceUrl' | 'transparency' | 'icalUid' | 'description'>;

/** An event's Time to Leave, as a private extended property only Setpoint reads ("on" or "off"). */
export const LEAVE_PROPERTY = 'setpointTimeToLeave';
/**
 * An event's own Time to Leave buffer beside it: whole minutes ("15"), or "settings" to follow
 * Settings'. Anything else, or none (every event before there was one), follows Settings'.
 */
export const LEAVE_BUFFER_PROPERTY = 'setpointLeaveBuffer';

export function leaveBufferOf(value: string | undefined): number | null {
  if (!value || !/^\d{1,3}$/.test(value)) return null;
  const minutes = Number(value);
  return minutes <= LEAVE_BUFFER_MAX ? minutes : null;
}

export const toInstant = (value: string) => new Date(value).toISOString();

/** An occurrence's original start as the mirror keys it: an instant in UTC, or a date. */
export function originalStartOf(time: EventTime | undefined): string | null {
  if (time?.dateTime) return toInstant(time.dateTime);
  return time?.date ?? null;
}

/**
 * "Smile Dental, 1420 Elm St" is a place and its address. Google keeps one location line: Places
 * writes "name, address", so the first part is the place unless it's
 * already the street address.
 */
export function splitLocation(location: string | undefined): {place: string | null; address: string | null} {
  const text = location?.trim();
  if (!text) return {place: null, address: null};
  const comma = text.indexOf(', ');
  if (/^\d/.test(text)) return {place: null, address: text};
  if (comma < 0) return {place: text, address: null};
  return {place: text.slice(0, comma), address: text.slice(comma + 2)};
}

/** "Smile Dental, 1420 Elm St, …". A street address picked as the place is written once. */
export function joinLocation(place: string | null, address: string | null): string {
  if (place && address && (address === place || address.startsWith(`${place}, `))) return address;
  return [place, address].filter(Boolean).join(', ');
}

/** The series' rule when this expander covers it alone. Otherwise Google's own expansion is used. */
export function recurrenceOf(lines: string[] | undefined, allDay: boolean): {recurrence: string | null; expanded: boolean} {
  if (!lines?.length) return {recurrence: null, expanded: false};
  const rules = lines.filter(line => line.startsWith('RRULE:'));
  const rule = rules[0] ?? null;
  // EXDATE, RDATE, several rules, an all-day series or a rule the expander doesn't cover: Google's
  // instances become rows (src/providers/gcal/sync.ts).
  const simple = rule !== null && rules.length === 1 && lines.length === 1 && !allDay && parseRule(rule, until => until.slice(0, 10)) !== null;
  return {recurrence: rule, expanded: !simple};
}

/** Reminders in minutes before: the event's own, or its calendar's defaults. */
export function remindersOf(event: GoogleEvent, calendarDefaults: number[]): number[] {
  if (!event.reminders || event.reminders.useDefault) return [...calendarDefaults];
  return (event.reminders.overrides ?? []).flatMap(reminder => (typeof reminder.minutes === 'number' ? [reminder.minutes] : [])).sort((a, b) => a - b);
}

/** Google's before-reminders with the row's own after-ones, which Google never holds. */
export function withOwnAfter(fromGoogle: number[], row: Pick<ItemRow, 'reminders'> | undefined): number[] {
  return [...fromGoogle.filter(minutes => minutes >= 0), ...(row?.reminders ?? []).filter(minutes => minutes < 0)];
}

/** An event the user declined is mirrored as cancelled, as Google hides declined events by default. */
export function declinedAsCancelled(event: GoogleEvent): GoogleEvent {
  return event.attendees?.some(person => person.self && person.responseStatus === 'declined') ? {...event, status: 'cancelled'} : event;
}

export function attendeesOf(event: GoogleEvent): string[] {
  return (event.attendees ?? []).filter(person => person.email && !person.resource && !person.self).map(person => person.displayName || person.email!);
}

/** A confirmed Google event as the mirror's columns. `calendarZone` when the event names none. */
export function eventColumns(event: GoogleEvent, calendarZone: string, calendarDefaults: number[]): EventColumns {
  const allDay = !event.start?.dateTime && Boolean(event.start?.date);
  const {place, address} = splitLocation(event.location);
  const {recurrence, expanded} = recurrenceOf(event.recurrence, allDay);
  const startDate = allDay ? event.start!.date! : null;
  return {
    title: event.summary?.trim() || '(No title)',
    allDay,
    startsAt: allDay ? null : toInstant(event.start!.dateTime!),
    endsAt: allDay ? null : toInstant(event.end?.dateTime ?? event.start!.dateTime!),
    startDate,
    // A zero-length all-day event still covers its day.
    endDate: allDay ? (event.end?.date && event.end.date > startDate! ? event.end.date : addDays(startDate!, 1)) : null,
    timeZone: event.start?.timeZone ?? calendarZone,
    recurrence, expanded, place, address,
    attendees: attendeesOf(event),
    reminders: remindersOf(event, calendarDefaults),
    leaveReminder: event.extendedProperties?.private?.[LEAVE_PROPERTY] === 'on',
    leaveBuffer: leaveBufferOf(event.extendedProperties?.private?.[LEAVE_BUFFER_PROPERTY]),
    etag: event.etag ?? null,
    readOnly: (event.eventType ?? 'default') !== 'default',
    birthday: event.eventType === 'birthday',
    colour: eventColourOf(event.colorId),
    sourceUrl: event.source?.url?.trim() || null,
    transparency: event.transparency === 'transparent' ? 'transparent' : 'opaque',
    icalUid: event.iCalUID ?? null,
    // As Google holds it, untrimmed, so what's shown is what a change would replace.
    description: event.description || null,
  };
}

/**
 * A cancelled occurrence of a series: kept as a cancelled exception so the series skips it. Google
 * sends only its original start. It takes that time (and the series' length) so the row is whole.
 */
export function cancelledOccurrence(originalStart: string, master: Pick<ItemRow, 'startsAt' | 'endsAt'> | null) {
  if (!originalStart.includes('T')) {
    return {allDay: true, startDate: originalStart, endDate: addDays(originalStart, 1), startsAt: null, endsAt: null};
  }
  const length = master?.startsAt && master.endsAt ? Date.parse(master.endsAt) - Date.parse(master.startsAt) : 0;
  return {allDay: false, startsAt: originalStart, endsAt: new Date(Date.parse(originalStart) + length).toISOString(), startDate: null, endDate: null};
}

/**
 * An item's when, as Google's start and end: an all-day date pair, or instants in the item's zone.
 * The other kind's fields go as null, because a patch merges start and end into what they were.
 * Otherwise an all-day event made timed would keep its date beside the new dateTime, which Google
 * refuses as "Invalid start time".
 */
export function eventTimes(item: Pick<ItemRow, 'allDay' | 'startsAt' | 'endsAt' | 'startDate' | 'endDate' | 'timeZone'>, fallbackZone: string): {start: EventTime; end: EventTime} {
  if (item.allDay) return {start: {date: item.startDate!, dateTime: null, timeZone: null}, end: {date: item.endDate!, dateTime: null, timeZone: null}};
  const timeZone = item.timeZone ?? fallbackZone;
  return {start: {date: null, dateTime: item.startsAt!, timeZone}, end: {date: null, dateTime: item.endsAt!, timeZone}};
}

/**
 * The event's colour as Google's colorId, or null to take the calendar's. Written only when the
 * colour itself changes (or on create). Several of Google's colours read as one swatch, so writing
 * it back on every change would turn Lavender into Grape.
 */
export const colorIdOf = (colour: ItemRow['colour']) => (colour && colour in EVENT_COLOUR_IDS ? EVENT_COLOUR_IDS[colour as keyof typeof EVENT_COLOUR_IDS] : null);

/**
 * A new event's description, as the user wrote it. On a change it goes only when it's what
 * changed (the caller's, as the colour is). Setpoint shows a description through a short list of
 * formats, so writing back what it read would strip an invite's own markup.
 */
export const descriptionOf = (row: Pick<ItemRow, 'description'>): Partial<GoogleEvent> => (row.description ? {description: row.description} : {});

/** The fields Setpoint writes: everything the editor changes, never what it doesn't know (conference links). The colour and the description are the caller's (colorIdOf, descriptionOf). */
export function eventBody(item: ItemRow, fallbackZone: string): Partial<GoogleEvent> {
  return {
    summary: item.title,
    location: joinLocation(item.place, item.address),
    ...eventTimes(item, fallbackZone),
    // Google has no reminder after the start. Only the before-ones go, and the after-ones stay Setpoint's.
    reminders: {useDefault: false, overrides: (item.reminders ?? []).filter(minutes => minutes >= 0).map(minutes => ({method: 'popup', minutes}))},
    // "off" and "settings" rather than nothing, because a patch merges private properties, so leaving
    // one out would keep what it was.
    extendedProperties: {private: {[LEAVE_PROPERTY]: item.leaveReminder ? 'on' : 'off', [LEAVE_BUFFER_PROPERTY]: item.leaveBuffer === null ? 'settings' : String(item.leaveBuffer)}},
  };
}

/** Replaces the RRULE line among a master's lines, keeping its EXDATE and RDATE lines. */
export function withRule(lines: string[] | undefined, rule: string): string[] {
  const others = (lines ?? []).filter(line => !line.startsWith('RRULE:'));
  return [...others, rule];
}

/**
 * Ends a series before an occurrence (This and following): UNTIL a second before a timed one, the
 * day before an all-day one, COUNT replaced.
 */
export function ruleEndingBefore(rule: string, originalStart: string): string {
  const parts = rule.replace(/^RRULE:/, '').split(';').filter(part => part && !/^(UNTIL|COUNT)=/.test(part));
  const until = originalStart.includes('T')
    ? new Date(Date.parse(originalStart) - 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
    : addDays(originalStart, -1).replace(/-/g, '');
  return `RRULE:${[...parts, `UNTIL=${until}`].join(';')}`;
}

/** Whether an occurrence is a series' first: instants by time, dates by day. */
export function isFirstOccurrence(masterStart: string, originalStart: string, zone: string): boolean {
  if (masterStart.includes('T') && originalStart.includes('T')) return Date.parse(masterStart) === Date.parse(originalStart);
  const day = (value: string) => (value.includes('T') ? localDay(value, zone) : value.slice(0, 10));
  return day(masterStart) === day(originalStart);
}
