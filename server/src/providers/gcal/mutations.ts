// Calendar changes carried out at Google. The command layer has already changed the mirror
// (src/commands/itemMirror.ts). This makes the same change at Google, scope by scope, and records
// the ids Google assigned. Its rules:
// - A create carries an id Setpoint chose, so a retry after a timeout finds it instead of making a
//   second event (409 "already exists" → read it back).
// - Writes send If-Match with the etag Setpoint last saw, so Google refuses a change made elsewhere
//   since in its own words rather than overwriting it.
// - "This and following" at the first occurrence is "All events".
// - Deleting one occurrence cancels it. Deleting an event Google has already deleted is done.
// - Google's own kinds of event (birthdays…) are never written.
// A split creates the new series first with a chosen id, then trims the old one, so a retry can't
// lose half. The trim keeps EXDATE lines, and the new
// series takes the EXDATEs and RDATEs from its start on, and an EXDATE for each day deleted on its
// own (at Google a cancelled occurrence of the old one). "All events" shifts the series by the moved occurrence's
// change instead of moving its start to that occurrence, its EXDATEs and RDATEs with it
// and an EXDATE for each day deleted on its own. Times are written in the event's own zone.
// "Does not repeat" removes occurrences, so the one that stays is made safe first (makeSingle, endSeriesBefore).
import {createHash} from 'node:crypto';
import {colourShade, googleColourLabel, isGoogleColour} from '@setpoint/shared';
import type {CalendarColour, GoogleColour, ItemChanges, RecurringScope} from '@setpoint/shared';
import {eq} from 'drizzle-orm';
import type {CommandRow, Previous} from '../../commands/index.ts';
import type {ItemDeletion, ItemRow} from '../../commands/itemMirror.ts';
import * as t from '../../db/schema.ts';
import {daysBetween, localDay} from '../../domain/time.ts';
import {calendarWritable} from '../../domain/calendarAccess.ts';
import {CALENDAR_COLOR_IDS, eventColourWrite, foregroundFor} from '../../domain/colours.ts';
import type {Store} from '../../store.ts';
import {ProviderError} from '../../sync/errors.ts';
import {isAlreadyThere, isNotFound} from './api.ts';
import type {EventPatch, GoogleCalendarApi, GoogleEvent} from './api.ts';
import {deletedLine, descriptionOf, eventBody, isFirstOccurrence, joinLocation, linesEndingBefore, linesFrom, linesMoved, originalStartOf, toInstant, withoutDatesFrom, withRule} from './normalize.ts';
import {claimProviderId} from '../../commands/itemMirror.ts';
import {importOf} from '../../calendar/icsImport.ts';
import {wakeSync} from '../../sync/jobs.ts';
import type {IcsImportEvent} from '@setpoint/shared';
import {eventTimes} from './normalize.ts';
import {readLabels, settleSeries} from './sync.ts';

/** A Google event id Setpoint chooses (base32hex, `[0-9a-v]{5,1024}`), the same on every retry. */
export const chosenEventId = (command: CommandRow, itemId: number, attempt = 0) => `sp${createHash('sha256').update(`setpoint:${command.id}:${itemId}${attempt ? `:${attempt}` : ''}`).digest('hex').slice(0, 30)}`;

const itemRow = (store: Store, id: number) => store.db.select().from(t.items).where(eq(t.items.id, id)).get() ?? null;
const calendarOf = (store: Store, row: ItemRow) => store.db.select().from(t.calendars).where(eq(t.calendars.id, row.calendarId)).get()!;

// Google's own kinds of event, and calendars the user can only read. A command sent before the
// role came, or by an older client, fails in place in Setpoint's words rather than Google's 403.
function refuseReadOnly(store: Store, row: ItemRow) {
  if (row.readOnly) throw new ProviderError('permanent', 'Google Calendar doesn\'t let this kind of event be changed here.');
  if (!calendarWritable(calendarOf(store, row).accessRole)) throw new ProviderError('permanent', 'This calendar is read-only.');
}

type CalendarRow = typeof t.calendars.$inferSelect;
interface ColourWrite {
  labelled: boolean;
  body: Partial<GoogleEvent>;
}
const NO_COLOUR: ColourWrite = {labelled: false, body: {}};

/**
 * An event's colour as Google takes it on this calendar: its event label (eventLabelVersion=1), or
 * its colorId where the labels can't be read (domain/colours.ts eventColourWrite). A colour the
 * calendar has no label for asks Google for its labels again, once, then fails in Setpoint's words.
 * `lenient` sends nothing instead, for a colour carried along by a move rather than picked.
 */
async function colourOf(store: Store, api: GoogleCalendarApi, calendar: CalendarRow, colour: CalendarColour | null, {lenient = false} = {}): Promise<ColourWrite> {
  let write = eventColourWrite(calendar.eventLabels, colour);
  if (!write) write = eventColourWrite((await readLabels(store, api, calendar)).labels, colour);
  if (write) return write;
  if (lenient) return NO_COLOUR;
  const words = colour && isGoogleColour(colour) ? googleColourLabel(colour) : `the colour ${colour ? colourShade(colour) : ''}`.trim();
  throw new ProviderError('permanent', `${calendar.name} has no ${words} in Google Calendar.`);
}

/** Inserts with Setpoint's id. A retry that finds it already there takes Google's copy. */
async function insertOnce(api: GoogleCalendarApi, calendarId: string, id: string, body: Partial<GoogleEvent>, labelled = false): Promise<GoogleEvent> {
  try {
    return await api.insertEvent(calendarId, {id, ...body}, labelled);
  } catch (error) {
    if (!isAlreadyThere(error)) throw error;
    return api.getEvent(calendarId, id);
  }
}

/**
 * events.move to `to`, once. It isn't idempotent, so a retry whose first try moved the event but
 * lost Google's answer finds it gone from `from` (404) and takes it from `to` instead.
 * If-Match carries the etag Setpoint last saw.
 */
async function moveOnce(api: GoogleCalendarApi, from: string, to: string, row: ItemRow): Promise<GoogleEvent> {
  try {
    return await api.moveEvent(from, row.providerId, to, row.etag);
  } catch (error) {
    if (!isNotFound(error) && !isAlreadyThere(error)) throw error;
    let there: GoogleEvent;
    try {
      there = await api.getEvent(to, row.providerId);
    } catch (lookup) {
      if (isNotFound(lookup)) throw error;
      throw lookup;
    }
    if (there.status === 'cancelled') throw error;
    return there;
  }
}

/** The Google instance of a series' occurrence (Google's ids are opaque: asked for, not built). */
async function instanceOf(api: GoogleCalendarApi, calendarId: string, master: ItemRow, originalStart: string): Promise<GoogleEvent> {
  const {items: [instance]} = await api.instances(calendarId, master.providerId, {originalStart});
  if (!instance) throw new ProviderError('permanent', 'Google Calendar has no such occurrence of this event. (404 Not Found)', {status: 404});
  return instance;
}

export async function executeEventCommand(store: Store, api: GoogleCalendarApi, command: CommandRow, sourceId?: number) {
  // An .ics event, new to its calendar or already in it, goes by events.import.
  const imported = importOf(command);
  if (imported) return importOne(store, api, command, imported.event, sourceId);
  switch (command.kind) {
    case 'item_create':
      return create(store, api, command);
    case 'item_update':
      return update(store, api, command);
    case 'item_delete':
      return remove(store, api, command);
    case 'calendar_colour':
      return setColour(store, api, command);
    default:
      throw new ProviderError('permanent', `Google Calendar can't ${command.kind.replace('item_', '')} an event.`);
  }
}

/**
 * The calendar's colour on the user's calendar list: Google's own palette hex for it, which Google
 * files under its colorId, so the next sync reads it back as the same colour.
 */
async function setColour(store: Store, api: GoogleCalendarApi, command: CommandRow) {
  const calendar = store.db.select().from(t.calendars).where(eq(t.calendars.id, command.targetId)).get();
  if (!calendar) throw new ProviderError('permanent', 'This calendar is no longer in Google Calendar.');
  const {id, hex} = CALENDAR_COLOR_IDS[command.payload.colour as GoogleColour];
  try {
    await api.patchCalendarListEntry(calendar.providerId, {colorId: id, backgroundColor: hex, foregroundColor: foregroundFor(hex)});
  } catch (error) {
    // A consent without calendar-list write (an older consent) refuses only this
    // optional write. It fails the colour in place, not the account (no needs reconnect).
    if (error instanceof ProviderError && error.kind === 'auth' && error.status === 403) {
      // Google's words, then what to do, then the status, as the provider's messages end.
      const words = error.message.replace(/\s*\(\d{3}[^()]*\)$/, '');
      throw new ProviderError('permanent', `${words} Reconnect this Google account in Settings › Accounts to allow colour changes. (403 Forbidden)`, {status: 403});
    }
    throw error;
  }
}

async function create(store: Store, api: GoogleCalendarApi, command: CommandRow) {
  const row = itemRow(store, command.targetId);
  if (!row) return;
  refuseReadOnly(store, row);
  const calendar = calendarOf(store, row);
  const id = row.providerId.startsWith('local-') ? chosenEventId(command, row.id) : row.providerId;
  // The id goes on the row first, so a sync that sees the new event meanwhile finds this row.
  claimProviderId(store, row.id, id);
  const colour = row.colour ? await colourOf(store, api, calendar, row.colour) : NO_COLOUR;
  const event = await insertOnce(api, calendar.providerId, id, {...eventBody(row, store.timeZone), ...descriptionOf(row), ...colour.body, ...(row.recurrence ? {recurrence: [row.recurrence]} : {})}, colour.labelled);
  claimProviderId(store, row.id, event.id, event.etag ?? null);
}

/** Whether Google already has what a change would send: every field of it, none for one sent empty. */
function holds(there: unknown, sent: unknown, key = ''): boolean {
  const none = (value: unknown) => value === undefined || value === null || value === '';
  if (none(sent)) return none(there);
  if (key === 'dateTime') return typeof there === 'string' && Date.parse(there) === Date.parse(sent as string);
  if (Array.isArray(sent)) return Array.isArray(there) && there.length === sent.length && sent.every(one => there.some(other => holds(other, one)));
  if (typeof sent === 'object') return typeof there === 'object' && there !== null && Object.entries(sent as object).every(([name, value]) => holds((there as Record<string, unknown>)[name], value, name));
  return there === sent;
}

interface UpdatePayload {
  item_id: number;
  changes: ItemChanges;
  scope: RecurringScope;
  occurrence_start: string | null;
  // The calendar an event moves from (the mirror already shows it in its new one).
  from_calendar_id?: number;
}

async function update(store: Store, api: GoogleCalendarApi, command: CommandRow) {
  const payload = command.payload as unknown as UpdatePayload;
  const target = itemRow(store, command.targetId);
  if (!target) return;
  refuseReadOnly(store, target);
  // A move: the mirror already shows it in the calendar it goes to, so the one it leaves is asked too.
  const leaving = payload.from_calendar_id === undefined ? undefined : store.db.select().from(t.calendars).where(eq(t.calendars.id, payload.from_calendar_id)).get();
  if (leaving && !calendarWritable(leaving.accessRole)) throw new ProviderError('permanent', 'This calendar is read-only.');
  const calendar = calendarOf(store, target);
  const calendarId = calendar.providerId;
  // The new series This and following made. All events makes only occurrences, of a series Google expands.
  const split = ((command.previous as Previous | null)?.created ?? []).map(id => itemRow(store, id)).find(row => row?.recurringItemId === null) ?? null;
  // The occurrence the change started from: named, or the exception it was made on.
  const occurrenceStart = payload.occurrence_start ?? itemRow(store, payload.item_id)?.originalStart ?? null;
  // The colour goes to Google only when it's what changed, as Google's labels are its own to keep,
  // and after a move, as labels are each calendar's own.
  const moving = payload.from_calendar_id !== undefined && payload.from_calendar_id !== target.calendarId;
  const colour = payload.changes.colour !== undefined ? await colourOf(store, api, calendar, payload.changes.colour)
    : moving && target.colour ? await colourOf(store, api, calendar, target.colour, {lenient: true}) : NO_COLOUR;
  // The description too goes only when it's what changed. null deletes it at Google.
  const description = payload.changes.description !== undefined ? {description: target.description ?? null} : {};

  // One occurrence on its own: the target is the exception the mirror made (or already had).
  if (target.recurringItemId !== null) {
    let id = target.providerId;
    let etag = target.etag;
    if (id.startsWith('local-')) {
      const master = itemRow(store, target.recurringItemId)!;
      const instance = await instanceOf(api, calendarId, master, target.originalStart!);
      [id, etag] = [instance.id, instance.etag ?? null];
      claimProviderId(store, target.id, id);
    }
    const event = await api.patchEvent(calendarId, id, {...eventBody(target, store.timeZone), ...colour.body, ...description}, etag, colour.labelled);
    claimProviderId(store, target.id, event.id, event.etag ?? null);
    return;
  }

  const before = ((command.previous as Previous | null)?.items ?? []).find(row => row.id === target.id);
  const ending = payload.changes.recurrence === null && before && (before.recurrence || before.expanded) ? before : null;
  if (ending && split && occurrenceStart) return endSeriesBefore(store, api, command, target, split, occurrenceStart);

  // The series' occurrences deleted on their own, as the mirror held them before the change, so a
  // retry has the same ones.
  const deleted = ((command.previous as Previous | null)?.items ?? []).filter(row => row.recurringItemId === target.id && row.cancelled).map(row => row.originalStart!).sort();

  // A single event, or a whole series ("All events", or "This and following" from its first).
  if (!target.recurrence || !occurrenceStart || !split) {
    let etag = target.etag;
    if (moving) {
      // To another calendar first (events.move), then the rest of the change there.
      const from = store.db.select().from(t.calendars).where(eq(t.calendars.id, payload.from_calendar_id!)).get()!;
      const moved = await moveOnce(api, from.providerId, calendarId, target);
      claimProviderId(store, target.id, moved.id, moved.etag ?? null);
      etag = moved.etag ?? null;
      if (Object.keys(payload.changes).every(key => key === 'calendar_id') && !Object.keys(colour.body).length) {
        if (target.expanded) await settleSeries(store, api, calendar, moved, command);
        return;
      }
    }
    const body: Partial<GoogleEvent> = {...eventBody(target, store.timeZone), ...colour.body, ...description};
    if (ending) {
      // The occurrence that stays can have been changed on its own, so the series takes what it had.
      const own = target.colour !== ending.colour && payload.changes.colour === undefined && !moving ? await colourOf(store, api, calendar, target.colour, {lenient: true}) : colour;
      return makeSingle(store, api, calendarId, target, etag, {
        ...body, ...own.body, ...(target.description !== ending.description ? {description: target.description ?? null} : {}),
        ...(target.transparency !== ending.transparency ? {transparency: target.transparency} : {}), recurrence: null,
      }, own.labelled, command);
    }
    if (target.recurrence) {
      // Keep the series' other lines (EXDATE, RDATE, a second rule), moved with it from the start
      // Google holds now, and put the mirror's rule in place of its RRULE.
      const current = await api.getEvent(calendarId, target.providerId);
      const zone = target.timeZone ?? store.timeZone;
      body.recurrence = current.start?.dateTime && target.startsAt
        ? linesMoved(current.recurrence, {startsAt: toInstant(current.start.dateTime), zone: current.start.timeZone ?? zone}, {rule: target.recurrence, startsAt: target.startsAt, zone}, deleted)
        : withRule(current.recurrence, target.recurrence);
      // A first try Google took, its answer lost, moved the etag on. It's done already.
      if (current.etag !== etag && holds(current, body)) {
        claimProviderId(store, target.id, current.id, current.etag ?? null);
        if (target.expanded) await settleSeries(store, api, calendar, current, command);
        return;
      }
    }
    const event = await api.patchEvent(calendarId, target.providerId, body, etag, colour.labelled);
    claimProviderId(store, target.id, event.id, event.etag ?? null);
    if (target.expanded) await settleSeries(store, api, calendar, event, command);
    return;
  }

  // This and following: the mirror ended the series before the occurrence and made a new one from
  // it. At Google, the trim goes first (If-Match, so a series changed elsewhere is refused before
  // anything else), then the new series with Setpoint's id. A retry skips a trim already made and
  // finds the new series already there.
  const series = split;
  const current = await api.getEvent(calendarId, target.providerId);
  const lines = current.recurrence ?? [target.recurrence];
  const trimmed = linesEndingBefore(lines, occurrenceStart);
  let old = current;
  if (trimmed.some((line, at) => line !== lines[at])) {
    old = await api.patchEvent(calendarId, target.providerId, {recurrence: trimmed}, target.etag ?? current.etag);
    claimProviderId(store, target.id, old.id, old.etag ?? null);
  }
  const newId = series.providerId.startsWith('local-') ? chosenEventId(command, series.id) : series.providerId;
  claimProviderId(store, series.id, newId);
  // The new series goes in its own calendar: another one when it moves there from this occurrence on.
  const home = calendarOf(store, series);
  const zone = target.timeZone ?? store.timeZone;
  const seriesColour = series.colour ? await colourOf(store, api, home, series.colour, {lenient: home.id !== calendar.id}) : NO_COLOUR;
  const daysOff = series.allDay ? [] : deletedLine(deleted, zone);
  const recurrence = [series.recurrence!, ...linesFrom([...lines, ...daysOff], occurrenceStart, series.startsAt!, zone, series.recurrence!),
    ...(series.allDay ? deletedLine(deleted, zone, daysBetween(localDay(occurrenceStart, zone), series.startDate!)) : [])];
  const inserted = await insertOnce(api, home.providerId, newId, {...eventBody(series, store.timeZone), ...descriptionOf(series), ...seriesColour.body, recurrence}, seriesColour.labelled);
  claimProviderId(store, series.id, inserted.id, inserted.etag ?? null);
  // The extra dates (RDATE) the new series took leave the old one last, so a retry still finds them.
  const kept = withoutDatesFrom(trimmed, occurrenceStart, zone);
  if (kept.join() !== trimmed.join()) {
    old = await api.patchEvent(calendarId, target.providerId, {recurrence: kept}, old.etag);
    claimProviderId(store, target.id, old.id, old.etag ?? null);
  }
  // The new series has its own occurrence on the days of those changed on their own. Google's
  // instances leave these out of a series it expands. One drawn by its rule would show both.
  if (!target.expanded) await removeLeftovers(store, api, calendarId, {id: old.id, iCalUID: old.iCalUID ?? current.iCalUID}, occurrenceStart, command);
  if (target.expanded) await settleSeries(store, api, calendar, old, command);
  if (target.expanded || series.expanded) await settleSeries(store, api, home, inserted, command);
}

/**
 * "Does not repeat" for All events: the series becomes the one event that stays, in one write, so
 * there's no moment without it, and it keeps its id, guests and call link. Google documents null as
 * deleting a field, but not what a series without its rule does. So its answer is checked, and a
 * series still repeating is put back rather than left starting at the wrong occurrence.
 */
async function makeSingle(store: Store, api: GoogleCalendarApi, calendarId: string, target: ItemRow, etag: string | null, body: EventPatch, labelled: boolean, command: CommandRow) {
  const current = await api.getEvent(calendarId, target.providerId);
  let event = current;
  // A first try Google took, its answer lost, moved the etag on. Only what it left is still to do.
  if (current.etag === etag || !holds(current, body)) {
    event = await api.patchEvent(calendarId, target.providerId, body, etag, labelled);
    if (event.recurrence?.length) {
      const cleared = {date: null, dateTime: null, timeZone: null};
      const was = Object.fromEntries(Object.keys(body).map(key => [key, current[key as keyof GoogleEvent] ?? null])) as EventPatch;
      const back = await api.patchEvent(calendarId, target.providerId, {...was, start: {...cleared, ...current.start}, end: {...cleared, ...current.end}}, event.etag, labelled);
      claimProviderId(store, target.id, back.id, back.etag ?? null);
      throw new ProviderError('permanent', 'Google Calendar kept this event repeating, so it was put back as it was.');
    }
  }
  claimProviderId(store, target.id, event.id, event.etag ?? null);
  await removeLeftovers(store, api, calendarId, {id: event.id, iCalUID: event.iCalUID ?? current.iCalUID}, null, command);
}

/**
 * "Does not repeat" for This and following: the event that stays goes in first, with an id Setpoint
 * chose, then the series ends before it. A series changed elsewhere is refused before anything is
 * made. If Google refuses to end it, the new event is taken out again, so Move back leaves nothing extra.
 */
async function endSeriesBefore(store: Store, api: GoogleCalendarApi, command: CommandRow, target: ItemRow, single: ItemRow, occurrenceStart: string) {
  const calendar = calendarOf(store, target);
  const home = calendarOf(store, single);
  const current = await api.getEvent(calendar.providerId, target.providerId);
  const lines = current.recurrence ?? [];
  const ended = withoutDatesFrom(linesEndingBefore(lines, occurrenceStart), occurrenceStart, target.timeZone ?? store.timeZone);
  const done = ended.join() === lines.join();
  // No longer a series there, or deleted: changed elsewhere too.
  if (!lines.length || current.status === 'cancelled' || (!done && target.etag && current.etag !== target.etag)) throw new ProviderError('permanent', 'Precondition Failed (412 Precondition Failed)', {status: 412});

  const colour = single.colour ? await colourOf(store, api, home, single.colour, {lenient: true}) : NO_COLOUR;
  const body = {...eventBody(single, store.timeZone), ...descriptionOf(single), ...colour.body, ...(single.transparency === 'transparent' ? {transparency: single.transparency} : {})};
  const inserted = await insertLive(store, api, home.providerId, command, single.id, body, colour.labelled);
  let old = current;
  if (!done) {
    try {
      old = await api.patchEvent(calendar.providerId, target.providerId, {recurrence: ended}, current.etag);
    } catch (error) {
      await takeBack(api, calendar.providerId, target.providerId, current.etag, home.providerId, inserted.id, error);
      throw error;
    }
  }
  claimProviderId(store, target.id, old.id, old.etag ?? null);
  await removeLeftovers(store, api, calendar.providerId, {id: old.id, iCalUID: old.iCalUID ?? current.iCalUID}, occurrenceStart, command);
  if (target.expanded) await settleSeries(store, api, calendar, old, command);
}

/** Inserts an event once, as insertOnce does. Google keeps a deleted event's id, so one taken back by an earlier try gets the next. */
async function insertLive(store: Store, api: GoogleCalendarApi, calendarId: string, command: CommandRow, itemId: number, body: Partial<GoogleEvent>, labelled: boolean): Promise<GoogleEvent> {
  for (let attempt = 0; ; attempt += 1) {
    const id = chosenEventId(command, itemId, attempt);
    // The id goes on the row first, so a sync that sees the new event meanwhile finds this row.
    claimProviderId(store, itemId, id);
    const event = await insertOnce(api, calendarId, id, body, labelled);
    if (event.status === 'cancelled') continue;
    claimProviderId(store, itemId, event.id, event.etag ?? null);
    return event;
  }
}

/**
 * Takes the new event out again when the series wasn't ended. Only when Google answered (with no
 * answer it may still end it) and still has the series as it was. Left in at worst, never lost.
 */
async function takeBack(api: GoogleCalendarApi, calendarId: string, seriesId: string, etag: string | undefined, home: string, eventId: string, refusal: unknown) {
  if (!(refusal instanceof ProviderError) || refusal.status === null) return;
  try {
    // A 412 is a series changed elsewhere, which this didn't end either.
    if (refusal.status !== 412 && (await api.getEvent(calendarId, seriesId)).etag !== etag) return;
    await api.deleteEvent(home, eventId);
  } catch (error) {
    console.error(`Taking back event ${eventId}`, error);
  }
}

/**
 * The occurrences changed on their own from a start on (null for every one) that Google still has
 * after their series ended. Google doesn't say whether it drops them, and one left behind would show
 * as an event. By now the change itself is made, so one Google refuses to delete doesn't fail it: the
 * next sync shows it. A fault that passes is tried again with the change.
 */
async function removeLeftovers(store: Store, api: GoogleCalendarApi, calendarId: string, series: {id: string; iCalUID?: string}, from: string | null, command: CommandRow) {
  try {
    for (const event of await api.exceptions(calendarId, series)) {
      const start = originalStartOf(event.originalStartTime);
      if (from !== null && (start === null || start < from)) continue;
      try {
        await api.deleteEvent(calendarId, event.id, event.etag);
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    }
  } catch (error) {
    if (!(error instanceof ProviderError) || error.kind !== 'permanent') throw error;
    console.error(`Removing what's left of series ${series.id}`, error);
    if (command.sourceId !== null) wakeSync(store, command.sourceId);
  }
}

async function remove(store: Store, api: GoogleCalendarApi, command: CommandRow) {
  const payload = command.payload as unknown as ItemDeletion;
  const row = itemRow(store, payload.item_id);
  if (!row) return;
  refuseReadOnly(store, row);
  const calendar = calendarOf(store, row);
  const calendarId = calendar.providerId;
  const gone = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (error) {
      // Already deleted at Google (404, or 410 "Resource has been deleted"): the delete is done.
      if (!isNotFound(error)) throw error;
    }
  };

  // An exception: this one alone is cancelled. With following or all, its series is.
  if (row.recurringItemId !== null) {
    if (payload.scope === 'this') return cancelInstance(api, calendarId, row.providerId, row.etag);
    const master = itemRow(store, row.recurringItemId);
    if (!master) return;
    return removeSeries(store, api, calendar, master, payload.scope, row.originalStart, command);
  }
  if (!row.recurrence && !row.expanded) return gone(api.deleteEvent(calendarId, row.providerId, row.etag));
  return removeSeries(store, api, calendar, row, payload.scope, payload.occurrence_start, command);
}

/**
 * Cancels one occurrence at Google. One already gone, or already cancelled (a first try whose answer
 * was lost moved its etag on, so the retry is refused with a 412), is done.
 */
async function cancelInstance(api: GoogleCalendarApi, calendarId: string, id: string, etag: string | null | undefined) {
  try {
    await api.patchEvent(calendarId, id, {status: 'cancelled'}, etag);
  } catch (error) {
    if (isNotFound(error)) return;
    if (!(error instanceof ProviderError && error.status === 412)) throw error;
    if ((await api.getEvent(calendarId, id)).status !== 'cancelled') throw error;
  }
}

async function removeSeries(store: Store, api: GoogleCalendarApi, calendar: CalendarRow, master: ItemRow, scope: RecurringScope, occurrenceStart: string | null, command: CommandRow) {
  const calendarId = calendar.providerId;
  const first = !occurrenceStart || isFirstOccurrence(master.startsAt ?? master.startDate!, occurrenceStart, master.timeZone ?? store.timeZone);
  if (scope === 'all' || (scope === 'following' && first)) {
    try {
      await api.deleteEvent(calendarId, master.providerId, master.etag);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    return;
  }
  if (scope === 'this') {
    const instance = await instanceOf(api, calendarId, master, occurrenceStart!);
    // Cancelled already, by a first try whose answer was lost or by someone in Google.
    if (instance.status !== 'cancelled') await cancelInstance(api, calendarId, instance.id, instance.etag);
    return;
  }
  const current = await api.getEvent(calendarId, master.providerId);
  // Its extra dates (RDATE) from then on go too.
  const recurrence = withoutDatesFrom(linesEndingBefore(current.recurrence ?? [master.recurrence!], occurrenceStart!), occurrenceStart!, master.timeZone ?? store.timeZone);
  const patched = await api.patchEvent(calendarId, master.providerId, {recurrence}, master.etag ?? current.etag);
  // Setpoint's own write moved the etag on: keep it, or the next change would look stale.
  claimProviderId(store, master.id, patched.id, patched.etag ?? null);
  // Its later days are gone by the time the delete is confirmed, as after a split.
  if (master.expanded) await settleSeries(store, api, calendar, patched, command);
  else await removeLeftovers(store, api, calendarId, {id: patched.id, iCalUID: patched.iCalUID ?? current.iCalUID}, occurrenceStart, command);
}


/**
 * One .ics event by Google's events.import, keyed on its iCalUID, so a calendar that holds it
 * already has it updated rather than a second made, and no invitation is sent. It carries the
 * description, `source.url`, free/busy and the file's own reminders (never the calendar's
 * default). Then it imports each changed occurrence, as the series' iCalUID with the start it
 * replaces. A retry imports the same again, which Google takes as the same event. The sync after it
 * brings Google's expansion of the series and its changes into the mirror.
 */
async function importOne(store: Store, api: GoogleCalendarApi, command: CommandRow, event: IcsImportEvent, sourceId: number | undefined) {
  const row = itemRow(store, command.targetId);
  if (!row) return;
  refuseReadOnly(store, row);
  const calendar = calendarOf(store, row);
  const calendarId = calendar.providerId;
  const zone = event.time_zone ?? store.timeZone;
  const shared = (fields: Pick<IcsImportEvent, 'title' | 'description' | 'url' | 'transparency' | 'reminders'>) => ({
    iCalUID: event.ical_uid, sequence: event.sequence,
    // No title stays none (Google's "(No title)"), not the mirror's words for it.
    summary: fields.title || undefined,
    ...(fields.description ? {description: fields.description} : {}),
    ...(fields.url ? {source: {url: fields.url, title: fields.title || fields.url}} : {}),
    transparency: fields.transparency,
    reminders: {useDefault: false, overrides: fields.reminders.map(minutes => ({method: 'popup', minutes}))},
  });
  const colour = row.colour ? await colourOf(store, api, calendar, row.colour) : NO_COLOUR;
  const body = {...eventBody(row, store.timeZone), ...shared(event), ...colour.body, ...(event.recurrence.length ? {recurrence: event.recurrence} : {})};
  const master = await api.importEvent(calendarId, body, colour.labelled);
  claimProviderId(store, row.id, master.id, master.etag ?? null);
  for (const change of event.changes) {
    const times = eventTimes({allDay: change.all_day, startsAt: change.starts_at, endsAt: change.ends_at, startDate: change.start_date, endDate: change.end_date, timeZone: change.time_zone ?? zone}, zone);
    await api.importEvent(calendarId, {
      ...shared(change), ...times, location: joinLocation(change.place, change.address),
      originalStartTime: change.original_start_at ? {dateTime: change.original_start_at, timeZone: zone} : {date: change.original_start_date!},
    });
  }
  if (sourceId !== undefined && (event.recurrence.length || event.changes.length)) wakeSync(store, sourceId);
}
