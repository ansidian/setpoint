// Google Calendar into the mirror: the calendar list, then each calendar's events from its sync
// token (or a full read), applied in one transaction per calendar. There's no orderBy (or no sync
// token comes back), and the token comes from the last page. A 410 means a full read. Deleted events
// come too (showDeleted). Google refuses holiday calendars' tokens straight away, so those are
// re-read whole at most once a day instead.
//
// It reads series and their exceptions (singleEvents off) rather than expanded instances, so
// the mirror holds one recurring item and expands it itself. A series it can't expand (EXDATE, an
// all-day series, an unusual rule) takes Google's instances as rows (`expanded`). Rows a pending or
// failed change holds are left alone.
import type {GoogleColour} from '@setpoint/shared';
import {and, eq} from 'drizzle-orm';
import {activeCommands, itemsHeldByCommands, seriesEnding} from '../../commands/index.ts';
import type {CommandRow} from '../../commands/index.ts';
import type {ItemRow} from '../../commands/itemMirror.ts';
import {writeCalendarColour} from '../../commands/items.ts';
import {changedAlone, INSTANCES_AHEAD_MS, INSTANCES_BACK_MS} from '../../commands/seriesRows.ts';
import * as t from '../../db/schema.ts';
import {calendarColourOf, eventColourOf, eventLabelsOf} from '../../domain/colours.ts';
import type {EventLabels} from '../../domain/colours.ts';
import {asProviderError} from '../../sync/errors.ts';
import {wakeSync} from '../../sync/jobs.ts';
import {isoNow, noteLive, transaction} from '../../store.ts';
import type {Store} from '../../store.ts';
import type {SourceRow} from '../../sync/adapter.ts';
import {isSyncTokenGone} from './api.ts';
import type {GoogleCalendarApi, GoogleCalendarEntry, GoogleEvent} from './api.ts';
import {cancelledOccurrence, declinedAsCancelled, eventColumns, originalStartOf, recurrenceOf, withOwnAfter} from './normalize.ts';

const DAY = 86_400_000;
// How far back a full read goes. Series reach further on their own.
export const FULL_SYNC_BACK_MS = 400 * DAY;
const HOLIDAY = /#holiday@group\.v\.calendar\.google\.com$/;
// A full read on the sweep this often, so the mirror's far edge moves on with time.
export const FULL_SYNC_EVERY_MS = DAY;

type CalendarRow = typeof t.calendars.$inferSelect;

/** Calendars the user shows in Google: selected, not hidden or deleted. */
export const listedCalendar = (entry: GoogleCalendarEntry) => entry.selected !== false && entry.hidden !== true && entry.deleted !== true;

/**
 * The calendar list into `calendars`: new ones added, names, colours and roles kept current, removed
 * ones dropped. A colour Setpoint wrote before (one of its old swatches) is written back once as
 * the nearest of Google's own.
 */
export function applyCalendarList(store: Store, source: SourceRow, entries: GoogleCalendarEntry[]): CalendarRow[] {
  const rewrites: [number, GoogleColour][] = [];
  const kept = applyEntries(store, source, entries, rewrites);
  for (const [calendarId, colour] of rewrites) writeCalendarColour(store, calendarId, colour);
  return rewrites.length ? kept.map(row => store.db.select().from(t.calendars).where(eq(t.calendars.id, row.id)).get()!) : kept;
}

function applyEntries(store: Store, source: SourceRow, entries: GoogleCalendarEntry[], rewrites: [number, GoogleColour][]): CalendarRow[] {
  const listed = entries.filter(listedCalendar).sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary)) || (a.summaryOverride ?? a.summary ?? '').localeCompare(b.summaryOverride ?? b.summary ?? ''));
  return transaction(store, () => {
    const existing = store.db.select().from(t.calendars).where(and(eq(t.calendars.provider, 'google'), eq(t.calendars.accountId, source.accountId!))).all();
    const base = store.db.select({id: t.calendars.id}).from(t.calendars).all().length;
    const touched: number[] = [];
    const kept: CalendarRow[] = [];
    const heldCalendars = new Set(activeCommands(store, 'calendar').map(row => row.targetId));
    listed.forEach((entry, index) => {
      // A rename of the user's own wins over the calendar's name.
      const name = entry.summaryOverride || entry.summary || entry.id;
      const found = existing.find(row => row.providerId === entry.id);
      // A colour change waiting for Google, or failed in place, keeps the colour picked.
      const held = found && heldCalendars.has(found.id);
      const read = calendarColourOf(entry);
      const colour = held ? found.colour : read.colour;
      // The user's role on it, which says whether its events can change (calendarWritable).
      const accessRole = entry.accessRole ?? null;
      if (found) {
        if (found.name !== name || found.colour !== colour || found.accessRole !== accessRole) touched.push(found.id);
        kept.push(store.db.update(t.calendars).set({name, colour, accessRole}).where(eq(t.calendars.id, found.id)).returning().get()!);
        if (!held && read.rewrite) rewrites.push([found.id, read.colour as GoogleColour]);
      } else {
        const row = store.db.insert(t.calendars).values({provider: 'google', providerId: entry.id, accountId: source.accountId, name, colour, accessRole, position: base + index}).returning().get();
        touched.push(row.id);
        kept.push(row);
        if (read.rewrite) rewrites.push([row.id, read.colour as GoogleColour]);
      }
    });
    const held = itemsHeldByCommands(store);
    for (const gone of existing.filter(row => !listed.some(entry => entry.id === row.providerId))) {
      const rows = store.db.select({id: t.items.id}).from(t.items).where(eq(t.items.calendarId, gone.id)).all();
      if (heldCalendars.has(gone.id) || rows.some(row => held.has(row.id))) continue;
      store.db.delete(t.items).where(eq(t.items.calendarId, gone.id)).run();
      store.db.delete(t.syncCursors).where(and(eq(t.syncCursors.sourceId, source.id), eq(t.syncCursors.scope, `cal:${gone.providerId}`))).run();
      store.db.delete(t.calendars).where(eq(t.calendars.id, gone.id)).run();
      touched.push(gone.id);
    }
    if (touched.length) noteLive(store, {type: 'items', items: [], calendars: touched, commands: []});
    return kept;
  });
}

function readCursor(store: Store, source: SourceRow, calendar: CalendarRow): string | null {
  return store.db.select().from(t.syncCursors).where(and(eq(t.syncCursors.sourceId, source.id), eq(t.syncCursors.scope, `cal:${calendar.providerId}`))).get()?.cursor ?? null;
}

function writeCursor(store: Store, source: SourceRow, calendar: CalendarRow, cursor: string) {
  const values = {sourceId: source.id, scope: `cal:${calendar.providerId}`, cursor, updatedAt: isoNow(store)};
  store.db.insert(t.syncCursors).values(values).onConflictDoUpdate({target: [t.syncCursors.sourceId, t.syncCursors.scope], set: {cursor, updatedAt: values.updatedAt}}).run();
}

/** A calendar's cursor: Google's sync token and when the last full read was. */
interface Cursor {
  token: string | null;
  fullAt: string | null;
}
const parseCursor = (text: string | null): Cursor => {
  if (!text) return {token: null, fullAt: null};
  try {
    return JSON.parse(text) as Cursor;
  } catch {
    return {token: null, fullAt: null};
  }
};

interface Fetched {
  full: boolean;
  items: GoogleEvent[];
  zone: string;
  defaults: number[];
  labels: EventLabels;
  // Google's instances of the series it expands, by series id (read afresh this time).
  instances: Map<string, GoogleEvent[]>;
  // Null when this wasn't the calendar's own read.
  cursor: Cursor | null;
}

const isMaster = (event: GoogleEvent) => !event.recurringEventId;

/**
 * Syncs one calendar: incrementally from its token, or a full read when there's none, it was
 * refused (410), a series changed under an expanded one, or a full read is due (`full`).
 */
export async function syncCalendar(store: Store, api: GoogleCalendarApi, source: SourceRow, calendar: CalendarRow, {full = false}: {full?: boolean} = {}): Promise<void> {
  const now = store.now();
  const cursor = parseCursor(readCursor(store, source, calendar));
  const holiday = HOLIDAY.test(calendar.providerId);
  if (holiday && cursor.fullAt && now.getTime() - Date.parse(cursor.fullAt) < DAY) return;
  const read = async (fullRead: boolean) => api.events(calendar.providerId, fullRead || !cursor.token
    ? {timeMin: new Date(now.getTime() - FULL_SYNC_BACK_MS).toISOString()}
    : {syncToken: cursor.token});
  let fullRead = full || holiday || !cursor.token;
  // The event labels, the colours its events take: asked for the first time, and on each full read.
  // New or changed ones make this a full read, so events already held take their colours.
  let labels = calendar.eventLabels;
  const asked = !calendar.labelsRead || fullRead;
  if (asked) {
    const fresh = await readLabels(store, api, calendar);
    if (fresh.changed) fullRead = true;
    labels = fresh.labels;
  }
  let page;
  try {
    page = await read(fullRead);
  } catch (error) {
    if (!isSyncTokenGone(error) || fullRead) throw error;
    fullRead = true;
    page = await read(true);
  }
  // An event in a label Setpoint doesn't hold: the calendar has a new one. Asked once a pass.
  if (!asked && page.items.some(event => eventColourOf(event, labels).unknownLabel)) {
    const fresh = await readLabels(store, api, calendar);
    labels = fresh.labels;
    if (fresh.changed && !fullRead) {
      fullRead = true;
      page = await read(true);
    }
  }
  const zone = page.timeZone ?? store.timeZone;
  page = {...page, items: page.items.map(declinedAsCancelled)};
  // Series Google expands: read their instances now, outside the transaction.
  const instances = new Map<string, GoogleEvent[]>();
  for (const event of page.items.filter(isMaster)) {
    if (event.status === 'cancelled' || !event.recurrence?.length) continue;
    const columns = eventColumns(event, zone, page.defaultReminders, labels);
    if (!columns.expanded) continue;
    instances.set(event.id, (await windowInstances(api, calendar, event.id, now)).items.map(declinedAsCancelled));
  }
  applyEvents(store, calendar, {
    full: fullRead, items: page.items, zone, defaults: page.defaultReminders, labels, instances,
    // Holiday calendars' tokens are refused at once, so the tokens are never kept and the calendars
    // are re-read daily.
    cursor: {token: holiday ? null : page.nextSyncToken, fullAt: fullRead ? now.toISOString() : cursor.fullAt},
  }, source);
}

const windowInstances = (api: GoogleCalendarApi, calendar: CalendarRow, eventId: string, now: Date) => api.instances(calendar.providerId, eventId, {
  timeMin: new Date(now.getTime() - INSTANCES_BACK_MS).toISOString(), timeMax: new Date(now.getTime() + INSTANCES_AHEAD_MS).toISOString(),
});

/**
 * A series Google expands, just changed there by `command`, with its instances, into the rows the
 * change holds. So its occurrences are Google's by the time the change is confirmed. A read that
 * fails leaves them as they are and has the calendar read whole next, as its token may be past the
 * change by then.
 */
export async function settleSeries(store: Store, api: GoogleCalendarApi, calendar: CalendarRow, event: GoogleEvent, command: CommandRow) {
  try {
    const {expanded} = recurrenceOf(event.recurrence, Boolean(event.start?.date));
    const read = expanded ? await windowInstances(api, calendar, event.id, store.now()) : null;
    applyEvents(store, calendar, {
      full: false, items: [declinedAsCancelled(event)], zone: read?.timeZone ?? store.timeZone, defaults: read?.defaultReminders ?? [], labels: calendar.eventLabels,
      instances: new Map(read ? [[event.id, read.items.map(declinedAsCancelled)]] : []), cursor: null,
    }, null, command.id);
  } catch (error) {
    console.error(`Reading series ${event.id} after its change`, error);
    if (command.sourceId === null) return;
    store.db.delete(t.syncCursors).where(and(eq(t.syncCursors.sourceId, command.sourceId), eq(t.syncCursors.scope, `cal:${calendar.providerId}`))).run();
    wakeSync(store, command.sourceId);
  }
}

/**
 * A calendar's event labels from Google, kept on its row. Google refusing them (a consent without
 * calendar read, someone else's calendar) leaves it with none, its events on colorIds, and the
 * account as it was. A rate limit or a lost answer keeps what was held, to ask again next time.
 */
export async function readLabels(store: Store, api: GoogleCalendarApi, calendar: CalendarRow): Promise<{labels: EventLabels; changed: boolean}> {
  let labels: EventLabels;
  try {
    labels = eventLabelsOf((await api.getCalendar(calendar.providerId)).labelProperties?.eventLabels);
  } catch (error) {
    const refusal = asProviderError(error);
    if (refusal.kind === 'transient' || refusal.kind === 'rate_limited' || refusal.status === 401) return {labels: calendar.eventLabels, changed: false};
    labels = null;
  }
  const changed = JSON.stringify(labels) !== JSON.stringify(calendar.eventLabels);
  store.db.update(t.calendars).set({eventLabels: labels, labelsRead: true}).where(eq(t.calendars.id, calendar.id)).run();
  if (changed) noteLive(store, {type: 'items', items: [], calendars: [calendar.id], commands: []});
  return {labels, changed};
}

/** Whether the sweep should read this calendar whole. */
export function fullReadDue(store: Store, source: SourceRow, calendar: CalendarRow): boolean {
  const cursor = parseCursor(readCursor(store, source, calendar));
  return !cursor.fullAt || store.now().getTime() - Date.parse(cursor.fullAt) >= FULL_SYNC_EVERY_MS;
}

function applyEvents(store: Store, calendar: CalendarRow, fetched: Fetched, source: SourceRow | null, settling?: number) {
  transaction(store, () => {
    const held = itemsHeldByCommands(store, settling);
    const ending = seriesEnding(store);
    const rows = store.db.select().from(t.items).where(eq(t.items.calendarId, calendar.id)).all();
    const byProviderId = new Map(rows.map(row => [row.providerId, row]));
    const seen = new Set<number>();
    const touched = new Set<number>();

    // An occurrence Setpoint changed or deleted itself has a row before Google's id for it is known:
    // the series and the start it replaces say it's the same one.
    const occurrenceRow = ({recurringItemId, originalStart}: Partial<ItemRow>) => (recurringItemId && originalStart
      ? store.db.select().from(t.items).where(and(eq(t.items.recurringItemId, recurringItemId), eq(t.items.originalStart, originalStart))).get()
      : undefined);
    const upsert = (providerId: string, values: Partial<ItemRow>): ItemRow | null => {
      const found = byProviderId.get(providerId) ?? occurrenceRow(values);
      if (found) {
        seen.add(found.id);
        if (held.has(found.id)) return found;
        // A sync from Google keeps Setpoint's after-reminders.
        const set = values.reminders ? {...values, reminders: withOwnAfter(values.reminders, found)} : values;
        const updated = store.db.update(t.items).set({...set, providerId}).where(eq(t.items.id, found.id)).returning().get()!;
        if (JSON.stringify({...found}) !== JSON.stringify({...updated})) touched.add(found.id);
        byProviderId.delete(found.providerId);
        byProviderId.set(providerId, updated);
        return updated;
      }
      const row = store.db.insert(t.items).values({calendarId: calendar.id, providerId, kind: 'event', title: '(No title)', ...values} as typeof t.items.$inferInsert).returning().get();
      seen.add(row.id);
      touched.add(row.id);
      byProviderId.set(providerId, row);
      return row;
    };
    const remove = (row: ItemRow) => {
      if (held.has(row.id)) return;
      store.db.delete(t.items).where(eq(t.items.id, row.id)).run();
      byProviderId.delete(row.providerId);
      touched.add(row.id);
    };

    const exception = (event: GoogleEvent) => {
      const master = byProviderId.get(event.recurringEventId!);
      const originalStart = originalStartOf(event.originalStartTime);
      const goesFrom = master && ending.get(master.id);
      if (goesFrom !== undefined && originalStart && originalStart >= goesFrom) return;
      if (!master || master.recurringItemId !== null || !originalStart || (!master.recurrence && !master.expanded)) {
        // An occurrence of a series this calendar doesn't hold (outside the read, deleted, or one event now):
        // shown as an event of its own while it isn't cancelled.
        if (event.status === 'cancelled' || !event.start) {
          const found = byProviderId.get(event.id);
          if (found) remove(found);
          return;
        }
        upsert(event.id, {...eventColumns(event, fetched.zone, fetched.defaults, fetched.labels), recurringItemId: null, originalStart: null, cancelled: false, recurrence: null, expanded: false});
        return;
      }
      // While a change to its series waits, the occurrences are as the change has them, ones it took away included.
      if (master.expanded && held.has(master.id)) return;
      if (event.status === 'cancelled') {
        upsert(event.id, {
          title: master.title, timeZone: master.timeZone, ...cancelledOccurrence(originalStart, master),
          recurringItemId: master.id, originalStart, cancelled: true, recurrence: null, expanded: false, etag: event.etag ?? null,
        });
        return;
      }
      upsert(event.id, {...eventColumns(event, fetched.zone, fetched.defaults, fetched.labels), recurrence: null, expanded: false, recurringItemId: master.id, originalStart, cancelled: false});
    };

    // Series Google expanded until now, as they were, by id.
    const collapsed = new Map<number, ItemRow>();
    // Series and single events first, so exceptions find their series.
    for (const event of fetched.items.filter(isMaster)) {
      if (event.status === 'cancelled') {
        const found = byProviderId.get(event.id);
        if (found) remove(found);
        continue;
      }
      if (!event.start) continue;
      const before = byProviderId.get(event.id);
      const row = upsert(event.id, {...eventColumns(event, fetched.zone, fetched.defaults, fetched.labels), recurringItemId: null, originalStart: null, cancelled: false});
      if (before?.expanded && row && !row.expanded) collapsed.set(row.id, before);
    }
    for (const event of fetched.items.filter(event => !isMaster(event))) exception(event);
    // Google's instances for the series it expands: each becomes (or stays) a row. Ones it no
    // longer has go.
    for (const [masterId, list] of fetched.instances) {
      const master = byProviderId.get(masterId);
      if (!master || held.has(master.id)) continue;
      const kept = new Set<string>();
      for (const instance of list) {
        exception({...instance, recurringEventId: masterId});
        kept.add(instance.id);
      }
      for (const row of [...byProviderId.values()].filter(row => row.recurringItemId === master.id && !kept.has(row.providerId))) remove(row);
    }
    // A series its rule covers again is drawn by it, so only its changed and deleted occurrences keep rows.
    if (collapsed.size) {
      for (const row of [...byProviderId.values()]) {
        const series = row.recurringItemId === null ? undefined : collapsed.get(row.recurringItemId);
        if (series && !row.cancelled && !seen.has(row.id) && !changedAlone(row, series)) remove(row);
      }
    }
    // A full read is the whole calendar: what it didn't mention is gone.
    if (fetched.full) for (const row of [...byProviderId.values()]) if (!seen.has(row.id)) remove(row);
    if (source && fetched.cursor) writeCursor(store, source, calendar, JSON.stringify(fetched.cursor));
    if (touched.size) noteLive(store, {type: 'items', items: [...touched].sort((a, b) => a - b), calendars: [calendar.id], commands: []});
  });
}

/** Every calendar of the account, in the list's order. */
export function accountCalendars(store: Store, source: SourceRow): CalendarRow[] {
  return store.db.select().from(t.calendars).where(and(eq(t.calendars.provider, 'google'), eq(t.calendars.accountId, source.accountId!))).all();
}
