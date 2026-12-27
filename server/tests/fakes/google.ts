// A fake Google on 127.0.0.1: OAuth's token endpoint, Calendar v3 (calendar list and its colours,
// a calendar's event labels, events with sync tokens, instances, insert/patch/delete with etags, import by iCalUID, watch
// channels), Places (New) autocomplete and Routes. It answers in Google's shapes and with Google's errors: 401 for a token it didn't issue,
// invalid_grant for a revoked refresh token, 409 for an id that exists, 410 for a sync token it
// dropped or an event already deleted, 412 when If-Match doesn't match, 400 for a calendar that
// can't be watched. Recurring series are expanded with Setpoint's own rule reader, which is what
// the tests compare against anyway. An event's colorId and label stay in step as Google keeps them:
// a label of one of the eleven colorId colours sets that colorId, any other clears it, and a colorId
// written without eventLabelVersion=1 sets its colour's label.
import {GOOGLE_COLOURS} from '@setpoint/shared';
import {EVENT_COLOR_IDS} from '../../src/domain/colours.ts';
import {occurrenceDates, parseRule} from '../../src/domain/recurrence.ts';
import {localDay, localTime, zonedInstant} from '../../src/domain/time.ts';
import type {EventTime, GoogleCalendarEntry, GoogleEvent} from '../../src/providers/gcal/api.ts';
import {fakeServer, on} from './server.ts';
import type {FakeRequest, FakeResponse} from './server.ts';

const googleError = (code: number, message: string, reason: string, status?: string): FakeResponse => ({
  status: code, body: {error: {code, message, errors: [{domain: 'global', reason, message}], ...(status ? {status} : {})}},
});

/** Google's compact instance suffix: 20261007T140000Z, or 20261007 for a day. */
/**
 * A start or end as events.patch leaves it: merged field by field into what it was, a null clearing
 * its field.
 */
const patchedTime = (was: EventTime | undefined, change: EventTime | undefined): EventTime | undefined => {
  if (change === undefined) return was;
  return Object.fromEntries(Object.entries({...was, ...change}).filter(([, value]) => value !== null && value !== undefined)) as EventTime;
};

/** Google's refusal of a start or end that's both a date and a dateTime, or neither. */
const timeRefusal = (event: GoogleEvent): FakeResponse | null => {
  for (const [name, time] of [['start', event.start], ['end', event.end]] as const) {
    if (time && Boolean(time.date) === Boolean(time.dateTime)) return googleError(400, `Invalid ${name} time.`, 'invalid');
  }
  return null;
};

const compact = (originalStart: string) => (originalStart.includes('T') ? new Date(originalStart).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '') : originalStart.replace(/-/g, ''));

/** A few days either side of one occurrence (a date or an instant), so finding it doesn't expand a century. */
const around = (start: string): [string, string] => {
  const at = Date.parse(start.includes('T') ? start : `${start}T12:00:00Z`);
  return [new Date(at - 2 * 86_400_000).toISOString(), new Date(at + 2 * 86_400_000).toISOString()];
};

/** The occurrence a compact suffix names: 20261007T140000Z → 2026-10-07T14:00:00Z, 20261007 → 2026-10-07. */
const expandCompact = (suffix: string) => {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?$/.exec(suffix);
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  return hour ? `${year}-${month}-${day}T${hour}:${minute}:${second}Z` : `${year}-${month}-${day}`;
};

type Stored = GoogleEvent & {seq: number};

export interface FakeCalendarOptions {
  // Events per page, to take the adapter through pageToken.
  pageSize?: number;
}

export async function fakeGoogle({pageSize = 50}: FakeCalendarOptions = {}) {
  let seq = 0;
  let issued = 0;
  // Access tokens to the refresh token (the Google account) they were issued for.
  const accessTokens = new Map<string, string>();
  const refreshTokens = new Set<string>(['refresh-personal', 'refresh-work']);
  const calendars: (GoogleCalendarEntry & {timeZone: string})[] = [];
  // A calendar on only some accounts' lists, by refresh token. Every account lists the others.
  const listedFor = new Map<string, string[]>();
  const events = new Map<string, Map<string, Stored>>();
  // Sync tokens Google has dropped (a 410 next time).
  const droppedTokens = new Set<string>();
  const channels: {id: string; calendarId: string; address: string; token: string; resourceId: string; expiration: number}[] = [];
  const stopped: {id: string; resourceId: string}[] = [];
  // Every events.import body, as sent.
  const imports: {calendarId: string; body: GoogleEvent}[] = [];
  // Every events.patch body, as sent.
  const patches: GoogleEvent[] = [];
  // iCalUIDs events.import refuses, with Google's code and words.
  const importRefusals = new Map<string, {code: number; message: string}>();
  const placesKeys = new Set(['maps-key']);
  // `address`: what Place Details names, in full (the suggestion's second line otherwise);
  // `gone`: Place Details no longer finds it.
  let places: {placeId: string; main: string; secondary: string; address?: string; gone?: boolean; distanceMeters: number; radius: number; lat?: number; lng?: number}[] = [];
  let routes = new Map<string, {duration: string; distanceMeters: number}>();

  // Each calendar's event labels (calendars.get). A calendar has none until given some.
  const labelsFor = new Map<string, {id: string; backgroundColor: string; name?: string}[]>();
  // Google refuses calendars.get to a consent without calendar read.
  let calendarReadRefused = false;
  const colorIdHex = new Map(Object.entries(EVENT_COLOR_IDS).map(([name, id]) => [id, GOOGLE_COLOURS[name as keyof typeof GOOGLE_COLOURS] as string]));
  /** An event's colour fields (colorId, eventLabelId) after a write, as Google keeps them in step. */
  const coloured = (calendarId: string, request: FakeRequest, body: GoogleEvent, was: Partial<GoogleEvent>): Partial<GoogleEvent> | FakeResponse => {
    const labels = labelsFor.get(calendarId) ?? [];
    const kept = {...(was.colorId ? {colorId: was.colorId} : {}), ...(was.eventLabelId ? {eventLabelId: was.eventLabelId} : {})};
    if (request.query.get('eventLabelVersion') === '1') {
      if (body.eventLabelId === undefined) return kept;
      if (body.eventLabelId === '') return {};
      const label = labels.find(one => one.id === body.eventLabelId);
      if (!label) return googleError(400, 'Invalid event label.', 'invalid');
      const colorId = [...colorIdHex].find(([, hex]) => hex === label.backgroundColor)?.[0];
      return {eventLabelId: label.id, ...(colorId ? {colorId} : {})};
    }
    if (body.colorId === undefined) return kept;
    if (body.colorId === null) return {};
    const label = labels.find(one => one.backgroundColor === colorIdHex.get(body.colorId!));
    return {colorId: body.colorId, ...(label ? {eventLabelId: label.id} : {})};
  };
  const withoutColour = ({colorId: _colorId, eventLabelId: _label, ...rest}: GoogleEvent) => rest;
  const nextEtag = () => `"${(seq += 1)}"`;
  const calendarEvents = (id: string) => {
    let list = events.get(id);
    if (!list) events.set(id, (list = new Map()));
    return list;
  };
  const authorized = (request: FakeRequest) => accessTokens.has((request.headers.authorization ?? '').replace(/^Bearer /, ''));
  const unauthorized = () => googleError(401, 'Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential.', 'authError', 'UNAUTHENTICATED');
  const store = (calendarId: string, event: GoogleEvent, keepEtag = false): Stored => {
    const etag = keepEtag && event.etag ? event.etag : nextEtag();
    // An occurrence shares its series' iCalUID.
    const stored: Stored = {status: 'confirmed', eventType: 'default', iCalUID: `${event.recurringEventId ?? event.id}@google.com`, ...event, etag, seq: keepEtag ? (seq += 1) : seq, updated: new Date().toISOString()};
    calendarEvents(calendarId).set(event.id, stored);
    return stored;
  };
  const publicEvent = ({seq: _seq, ...event}: Stored): GoogleEvent => event;

  /** A series' occurrences (its exceptions in their place), within [timeMin, timeMax). */
  const instancesOf = (calendarId: string, master: Stored, timeMin: string, timeMax: string): GoogleEvent[] => {
    const zone = master.start?.timeZone ?? calendars.find(calendar => calendar.id === calendarId)!.timeZone;
    // With no rule, only its start and its extra dates.
    const rule = parseRule(master.recurrence!.find(line => line.startsWith('RRULE:')) ?? 'RRULE:FREQ=DAILY;COUNT=1', until => localDay(until, zone));
    if (!rule) return [];
    const allDay = Boolean(master.start?.date);
    const firstDay = allDay ? master.start!.date! : localDay(master.start!.dateTime!, zone);
    const exdates = new Set((master.recurrence ?? []).filter(line => line.startsWith('EXDATE')).flatMap(line => line.split(':')[1]!.split(',')));
    const length = allDay ? 0 : Date.parse(master.end!.dateTime!) - Date.parse(master.start!.dateTime!);
    const list: GoogleEvent[] = [];
    // Extra dates (RDATE) in the series' zone keep their own time.
    const extra = new Map(allDay ? [] : (master.recurrence ?? []).filter(line => line.startsWith('RDATE')).flatMap(line => line.split(':')[1]!.split(','))
      .map(date => [`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`, `${date.slice(9, 11)}:${date.slice(11, 13)}`]));
    const [from, to] = [localDay(timeMin, zone), localDay(timeMax, zone)];
    const dates = new Set([...occurrenceDates(rule, firstDay, from, to), ...[...extra.keys()].filter(date => date >= from && date < to)]);
    for (const date of [...dates].sort()) {
      const originalStart = allDay ? date : zonedInstant(date, extra.get(date) ?? localTime(master.start!.dateTime!, zone), zone);
      if (rule.untilAt && originalStart > rule.untilAt && !extra.has(date)) continue;
      // A date-only UNTIL on a timed series leaves its own day out.
      if (!allDay && !rule.untilAt && rule.untilDate && date >= rule.untilDate) continue;
      // An EXDATE in the series' zone or in UTC (an .ics import's).
      if (exdates.has(allDay ? date.replace(/-/g, '') : `${date.replace(/-/g, '')}T${localTime(master.start!.dateTime!, zone).replace(':', '')}00`) || exdates.has(compact(originalStart))) continue;
      const id = `${master.id}_${compact(originalStart)}`;
      const exception = calendarEvents(calendarId).get(id);
      if (exception) {
        list.push(publicEvent(exception));
        continue;
      }
      list.push({
        ...publicEvent(master), id, etag: `"${master.etag!.replace(/"/g, '')}-${compact(originalStart)}"`, recurrence: undefined, recurringEventId: master.id,
        originalStartTime: allDay ? {date} : {dateTime: originalStart, timeZone: zone},
        start: allDay ? {date} : {dateTime: originalStart, timeZone: zone},
        end: allDay ? master.end : {dateTime: new Date(Date.parse(originalStart) + length).toISOString(), timeZone: zone},
      });
    }
    return list;
  };

  /** The stored event, or an occurrence of a series made into an exception when first written. */
  const findOrMaterialise = (calendarId: string, id: string): Stored | null => {
    const found = calendarEvents(calendarId).get(id);
    if (found) return found;
    const [masterId, suffix] = id.split('_');
    const master = masterId ? calendarEvents(calendarId).get(masterId) : undefined;
    if (!master?.recurrence || !suffix) return null;
    const start = expandCompact(suffix);
    if (!start) return null;
    const occurrence = instancesOf(calendarId, master, ...around(start)).find(instance => instance.id === id);
    return occurrence ? store(calendarId, occurrence, true) : null;
  };

  const ifMatch = (request: FakeRequest, event: Stored): FakeResponse | null => {
    const wanted = request.headers['if-match'];
    return wanted && wanted !== event.etag ? googleError(412, 'Precondition Failed', 'conditionNotMet') : null;
  };

  const server = await fakeServer([
    on('POST', /^\/token$/, request => {
      const form = request.body as Record<string, string>;
      if (form.grant_type !== 'refresh_token' || !form.client_id || !form.client_secret) return {status: 400, body: {error: 'invalid_request'}};
      if (!refreshTokens.has(form.refresh_token!)) return {status: 400, body: {error: 'invalid_grant', error_description: 'Token has been expired or revoked.'}};
      const token = `access-${(issued += 1)}`;
      accessTokens.set(token, form.refresh_token!);
      return {status: 200, body: {access_token: token, expires_in: 3599, scope: 'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar.events', token_type: 'Bearer'}};
    }),
    on('GET', /^\/calendar\/v3\/users\/me\/calendarList$/, request => {
      if (!authorized(request)) return unauthorized();
      const account = accessTokens.get((request.headers.authorization ?? '').replace(/^Bearer /, ''))!;
      return {status: 200, body: {kind: 'calendar#calendarList', items: calendars.filter(entry => listedFor.get(entry.id)?.includes(account) ?? true)}};
    }),
    // calendarList.patch: the user's colour for a calendar. RGB only with colorRgbFormat=true,
    // and then both colours, as Google asks.
    on('PATCH', /^\/calendar\/v3\/users\/me\/calendarList\/([^/]+)$/, (request, match) => {
      if (!authorized(request)) return unauthorized();
      const entry = calendars.find(calendar => calendar.id === decodeURIComponent(match[1]!));
      if (!entry) return googleError(404, 'Not Found', 'notFound');
      const body = request.body as Partial<GoogleCalendarEntry>;
      const hex = /^#[0-9a-f]{6}$/i;
      if (body.backgroundColor !== undefined || body.foregroundColor !== undefined) {
        if (request.query.get('colorRgbFormat') !== 'true') return googleError(400, 'Invalid Value', 'invalid');
        if (!hex.test(body.backgroundColor ?? '') || !hex.test(body.foregroundColor ?? '')) return googleError(400, 'Invalid Value', 'invalid');
      }
      Object.assign(entry, body);
      return {status: 200, body: {kind: 'calendar#calendarListEntry', ...entry}};
    }),
    // calendars.get, for its event labels: refused (403) to a consent without calendar read.
    on('GET', /^\/calendar\/v3\/calendars\/([^/]+)$/, (request, match) => {
      if (!authorized(request)) return unauthorized();
      const calendarId = decodeURIComponent(match[1]!);
      if (!calendars.some(calendar => calendar.id === calendarId)) return googleError(404, 'Not Found', 'notFound');
      if (calendarReadRefused) return googleError(403, 'Request had insufficient authentication scopes.', 'insufficientPermissions', 'PERMISSION_DENIED');
      const labels = labelsFor.get(calendarId);
      return {status: 200, body: {kind: 'calendar#calendar', id: calendarId, ...(labels ? {labelProperties: {eventLabels: labels}} : {})}};
    }),
    on('GET', /^\/calendar\/v3\/calendars\/([^/]+)\/events$/, (request, match) => {
      if (!authorized(request)) return unauthorized();
      const calendarId = decodeURIComponent(match[1]!);
      const calendar = calendars.find(entry => entry.id === calendarId);
      if (!calendar) return googleError(404, 'Not Found', 'notFound');
      const syncToken = request.query.get('syncToken');
      if (syncToken && (droppedTokens.has(syncToken) || !/^sync-\d+$/.test(syncToken))) return googleError(410, 'Sync token is no longer valid, a full sync is required.', 'fullSyncRequired');
      const since = syncToken ? Number(syncToken.slice(5)) : -1;
      const timeMin = request.query.get('timeMin');
      const uid = request.query.get('iCalUID');
      const all = [...calendarEvents(calendarId).values()]
        .filter(event => !uid || event.iCalUID === uid)
        .filter(event => event.seq > since)
        .filter(event => syncToken || event.status !== 'cancelled' || event.recurringEventId)
        .filter(event => !timeMin || event.recurrence || !event.end?.dateTime || event.end.dateTime > timeMin)
        .sort((a, b) => a.seq - b.seq);
      const offset = Number(request.query.get('pageToken') ?? 0);
      const page = all.slice(offset, offset + pageSize);
      const more = offset + pageSize < all.length;
      return {status: 200, body: {
        kind: 'calendar#events', timeZone: calendar.timeZone, defaultReminders: calendar.defaultReminders ?? [], items: page.map(publicEvent),
        ...(more ? {nextPageToken: String(offset + pageSize)} : {nextSyncToken: `sync-${seq}`}),
      }};
    }),
    on('GET', /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)\/instances$/, (request, match) => {
      if (!authorized(request)) return unauthorized();
      const calendarId = decodeURIComponent(match[1]!);
      const master = calendarEvents(calendarId).get(decodeURIComponent(match[2]!));
      if (!master?.recurrence) return googleError(404, 'Not Found', 'notFound');
      const originalStart = request.query.get('originalStart');
      const [nearFrom, nearTo] = originalStart ? around(originalStart) : ['2000-01-01T00:00:00.000Z', '2100-01-01T00:00:00.000Z'];
      const list = instancesOf(calendarId, master, request.query.get('timeMin') ?? nearFrom, request.query.get('timeMax') ?? nearTo);
      const items = originalStart ? list.filter(instance => (instance.originalStartTime?.dateTime ? Date.parse(instance.originalStartTime.dateTime) === Date.parse(originalStart) : instance.originalStartTime?.date === originalStart)) : list;
      const calendar = calendars.find(entry => entry.id === calendarId);
      return {status: 200, body: {kind: 'calendar#events', items, timeZone: calendar?.timeZone, defaultReminders: calendar?.defaultReminders ?? []}};
    }),
    on('GET', /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/, (request, match) => {
      if (!authorized(request)) return unauthorized();
      const event = calendarEvents(decodeURIComponent(match[1]!)).get(decodeURIComponent(match[2]!));
      return event ? {status: 200, body: publicEvent(event)} : googleError(404, 'Not Found', 'notFound');
    }),
    on('POST', /^\/calendar\/v3\/calendars\/([^/]+)\/events$/, (request, match) => {
      if (!authorized(request)) return unauthorized();
      const calendarId = decodeURIComponent(match[1]!);
      const body = request.body as GoogleEvent;
      if (body.id && !/^[0-9a-v]{5,1024}$/.test(body.id)) return googleError(400, 'Invalid resource id value.', 'invalid');
      const id = body.id ?? `gen${(seq + 1).toString(32)}x`;
      if (calendarEvents(calendarId).has(id)) return googleError(409, 'The requested identifier already exists.', 'duplicate');
      const colour = coloured(calendarId, request, body, {});
      if ('status' in colour && typeof colour.status === 'number') return colour as FakeResponse;
      const inserted = {...withoutColour(body), ...colour, id, start: patchedTime(undefined, body.start), end: patchedTime(undefined, body.end)};
      const invalid = timeRefusal(inserted);
      if (invalid) return invalid;
      return {status: 200, body: publicEvent(store(calendarId, inserted))};
    }),
    // events.import: a private copy keyed on its iCalUID. One the calendar holds (deleted
    // ones too, taken back as Google does) is replaced in place, keeping its id. An exception is the
    // series' iCalUID with the start it replaces. No invitations, and only `default` events.
    on('POST', /^\/calendar\/v3\/calendars\/([^/]+)\/events\/import$/, (request, match) => {
      if (!authorized(request)) return unauthorized();
      const calendarId = decodeURIComponent(match[1]!);
      if (!calendars.some(calendar => calendar.id === calendarId)) return googleError(404, 'Not Found', 'notFound');
      const body = request.body as GoogleEvent;
      if (!body.iCalUID) return googleError(400, 'Missing iCalUID.', 'required');
      const refusal = importRefusals.get(body.iCalUID);
      if (refusal) return googleError(refusal.code, refusal.message, 'invalid');
      if (!body.start || !body.end) return googleError(400, `Missing ${body.start ? 'end' : 'start'} time.`, 'required');
      if (body.source?.url && !/^https?:\/\//.test(body.source.url)) return googleError(400, 'Invalid source URL.', 'invalid');
      const list = [...calendarEvents(calendarId).values()];
      const master = list.find(event => event.iCalUID === body.iCalUID && !event.recurringEventId);
      let id: string;
      let extra: Partial<GoogleEvent> = {};
      if (body.originalStartTime) {
        if (!master?.recurrence) return googleError(400, 'The recurring event of this exception is missing.', 'invalid');
        const originalStart = body.originalStartTime.dateTime ? new Date(body.originalStartTime.dateTime).toISOString() : body.originalStartTime.date!;
        id = `${master.id}_${compact(originalStart)}`;
        extra = {recurringEventId: master.id};
      } else {
        id = master?.id ?? `imp${(seq + 1).toString(32)}x`;
      }
      const colour = coloured(calendarId, request, body, {});
      if ('status' in colour && typeof colour.status === 'number') return colour as FakeResponse;
      const imported = {...withoutColour(body), ...colour, ...extra, id, status: 'confirmed' as const, start: patchedTime(undefined, body.start), end: patchedTime(undefined, body.end)};
      const invalid = timeRefusal(imported);
      if (invalid) return invalid;
      imports.push({calendarId, body});
      return {status: 200, body: publicEvent(store(calendarId, imported))};
    }),
    on('PATCH', /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/, (request, match) => {
      if (!authorized(request)) return unauthorized();
      const calendarId = decodeURIComponent(match[1]!);
      const event = findOrMaterialise(calendarId, decodeURIComponent(match[2]!));
      if (!event) return googleError(404, 'Not Found', 'notFound');
      const refused = ifMatch(request, event);
      if (refused) return refused;
      const body = request.body as GoogleEvent;
      patches.push(body);
      const colour = coloured(calendarId, request, body, publicEvent(event));
      if ('status' in colour && typeof colour.status === 'number') return colour as FakeResponse;
      const patched = {...withoutColour(publicEvent(event)), ...withoutColour(body), ...colour, start: patchedTime(event.start, body.start), end: patchedTime(event.end, body.end)};
      // A null deletes the field, as Google's patch semantics have it. A series whose rule goes this way
      // is one event, and its changed occurrences stay here, as Google doesn't say what becomes of them.
      if (patched.description === null) delete patched.description;
      if ((patched.recurrence as unknown) === null) delete patched.recurrence;
      const invalid = timeRefusal(patched);
      if (invalid) return invalid;
      return {status: 200, body: publicEvent(store(calendarId, patched))};
    }),
    on('DELETE', /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)$/, (request, match) => {
      if (!authorized(request)) return unauthorized();
      const calendarId = decodeURIComponent(match[1]!);
      const event = findOrMaterialise(calendarId, decodeURIComponent(match[2]!));
      if (!event) return googleError(404, 'Not Found', 'notFound');
      if (event.status === 'cancelled') return googleError(410, 'Resource has been deleted', 'deleted');
      const refused = ifMatch(request, event);
      if (refused) return refused;
      store(calendarId, {...publicEvent(event), status: 'cancelled'});
      return {status: 204};
    }),
    // events.move: a single event or a whole series (its exceptions with it), never one occurrence.
    on('POST', /^\/calendar\/v3\/calendars\/([^/]+)\/events\/([^/]+)\/move$/, (request, match) => {
      if (!authorized(request)) return unauthorized();
      const calendarId = decodeURIComponent(match[1]!);
      const id = decodeURIComponent(match[2]!);
      const destination = request.query.get('destination') ?? '';
      const event = calendarEvents(calendarId).get(id);
      if (!event || event.status === 'cancelled') return googleError(404, 'Not Found', 'notFound');
      if (event.recurringEventId) return googleError(400, 'Cannot change the organizer of an instance.', 'cannotChangeOrganizerOfInstance');
      if (!calendars.some(calendar => calendar.id === destination)) return googleError(404, 'Not Found', 'notFound');
      const there = calendarEvents(destination).get(id);
      if (there && there.status !== 'cancelled') return googleError(409, 'The requested identifier already exists.', 'duplicate');
      const refused = ifMatch(request, event);
      if (refused) return refused;
      for (const one of [...calendarEvents(calendarId).values()].filter(other => other.id === id || other.recurringEventId === id)) {
        store(destination, publicEvent(one));
        // The source calendar's sync sees it go.
        store(calendarId, {...publicEvent(one), status: 'cancelled'});
      }
      return {status: 200, body: publicEvent(calendarEvents(destination).get(id)!)};
    }),
    on('POST', /^\/calendar\/v3\/calendars\/([^/]+)\/events\/watch$/, (request, match) => {
      if (!authorized(request)) return unauthorized();
      const calendarId = decodeURIComponent(match[1]!);
      if (/#holiday@/.test(calendarId)) return googleError(400, 'Push notifications are not supported by this resource.', 'pushNotSupportedForRequestedResource');
      const body = request.body as {id: string; address: string; token: string; expiration: string};
      const channel = {id: body.id, calendarId, address: body.address, token: body.token, resourceId: `resource-${channels.length + 1}`, expiration: Number(body.expiration)};
      channels.push(channel);
      return {status: 200, body: {
        kind: 'api#channel', id: channel.id, resourceId: channel.resourceId, expiration: String(channel.expiration),
        resourceUri: `${server.url}/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events?alt=json`,
      }};
    }),
    on('POST', /^\/calendar\/v3\/channels\/stop$/, request => {
      if (!authorized(request)) return unauthorized();
      stopped.push(request.body as {id: string; resourceId: string});
      return {status: 204};
    }),
    on('POST', /^\/v1\/places:autocomplete$/, request => {
      if (!placesKeys.has(request.headers['x-goog-api-key'] as string)) return googleError(403, 'API key not valid. Please pass a valid API key.', 'API_KEY_INVALID', 'PERMISSION_DENIED');
      const body = request.body as {locationRestriction?: {circle: {radius: number}}};
      const radius = body.locationRestriction?.circle.radius ?? Infinity;
      // The list's order is Google's; like Google, at most five.
      return {status: 200, body: {suggestions: places.filter(place => place.radius <= radius).slice(0, 5).map(place => ({placePrediction: {
        placeId: place.placeId, text: {text: `${place.main}, ${place.secondary}`}, distanceMeters: place.distanceMeters,
        structuredFormat: {mainText: {text: place.main}, secondaryText: {text: place.secondary}},
      }}))}};
    }),
    on('GET', /^\/v1\/places\/([^/?]+)$/, (request, match) => {
      if (!placesKeys.has(request.headers['x-goog-api-key'] as string)) return googleError(403, 'API key not valid. Please pass a valid API key.', 'API_KEY_INVALID', 'PERMISSION_DENIED');
      const place = places.find(one => one.placeId === decodeURIComponent(match[1]!) && !one.gone);
      if (!place) return googleError(404, 'Requested entity was not found.', 'NOT_FOUND', 'NOT_FOUND');
      return {status: 200, body: {id: place.placeId, displayName: {text: place.main}, formattedAddress: place.address ?? place.secondary, location: {latitude: place.lat ?? 34, longitude: place.lng ?? -118}}};
    }),
    on('POST', /^\/directions\/v2:computeRoutes$/, request => {
      if (!placesKeys.has(request.headers['x-goog-api-key'] as string)) return googleError(403, 'API key not valid. Please pass a valid API key.', 'API_KEY_INVALID', 'PERMISSION_DENIED');
      const route = routes.get((request.body as {destination: {address: string}}).destination.address);
      return {status: 200, body: route ? {routes: [route]} : {}};
    }),
  ]);

  return {
    ...server,
    tokenUrl: `${server.url}/token`,
    calendarApi: `${server.url}/calendar/v3`,
    channels, stopped, imports,
    /** A calendar on every account's list, or only on those of `accounts` (refresh tokens). */
    addCalendar(entry: GoogleCalendarEntry & {timeZone?: string}, accounts?: string[]) {
      calendars.push({timeZone: 'America/Los_Angeles', accessRole: 'owner', ...entry});
      if (accounts) listedFor.set(entry.id, accounts);
    },
    /**
     * A calendar's event labels: Google's 24, as a calendar it made has them (invented ids
     * `<prefix>-<colour>`), or the ones given.
     */
    setLabels(calendarId: string, labels: 'google' | {id: string; backgroundColor: string; name?: string}[], prefix = 'label') {
      labelsFor.set(calendarId, labels === 'google' ? Object.entries(GOOGLE_COLOURS).map(([name, hex]) => ({id: `${prefix}-${name}`, backgroundColor: hex})) : labels);
    },
    /** Google refuses calendars.get, as it does a consent without calendar read (or allows it again). */
    refuseCalendarRead(refused = true) {
      calendarReadRefused = refused;
    },
    /** The user's calendar list entry, as Google holds it. */
    calendar(id: string): GoogleCalendarEntry | undefined {
      return calendars.find(calendar => calendar.id === id);
    },
    /** An event as someone changed it in Google (its own app, or another client). */
    put(calendarId: string, event: GoogleEvent) {
      return publicEvent(store(calendarId, event));
    },
    event(calendarId: string, id: string): GoogleEvent | undefined {
      const found = calendarEvents(calendarId).get(id);
      return found ? publicEvent(found) : undefined;
    },
    events(calendarId: string): GoogleEvent[] {
      return [...calendarEvents(calendarId).values()].map(publicEvent);
    },
    instances(calendarId: string, masterId: string, from: string, to: string) {
      return instancesOf(calendarId, calendarEvents(calendarId).get(masterId)!, from, to);
    },
    patches,
    /** events.import refuses this iCalUID in Google's words until told otherwise (null). */
    refuseImport(uid: string, refusal: {code: number; message: string} | null) {
      if (refusal) importRefusals.set(uid, refusal);
      else importRefusals.delete(uid);
    },
    /** The user revoked Setpoint's access in their Google account. */
    revoke() {
      refreshTokens.clear();
      accessTokens.clear();
    },
    /** Every sync token handed out so far stops working (410). */
    dropSyncTokens() {
      for (let at = 0; at <= seq; at += 1) droppedTokens.add(`sync-${at}`);
    },
    setPlaces(list: typeof places) {
      places = list;
    },
    setRoute(destination: string, duration: string, distanceMeters: number) {
      routes = new Map(routes).set(destination, {duration, distanceMeters});
    },
    /** Google's push notification for a channel, as headers. */
    notification(channel: {id: string; token: string; resourceId: string; calendarId: string}, state: 'sync' | 'exists', message: number) {
      return {
        'x-goog-channel-id': channel.id, 'x-goog-channel-token': channel.token, 'x-goog-resource-id': channel.resourceId,
        'x-goog-resource-uri': `${server.url}/calendar/v3/calendars/${encodeURIComponent(channel.calendarId)}/events?alt=json`,
        'x-goog-resource-state': state, 'x-goog-message-number': String(message),
      };
    },
  };
}

export type FakeGoogle = Awaited<ReturnType<typeof fakeGoogle>>;
