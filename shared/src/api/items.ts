// Calendar items, calendars, weather and Places.
//
//   GET    /api/items?from=2026-10-01&to=2026-11-01   ItemsOut (occurrences expanded; `to` exclusive)
//   GET    /api/items/:id                              ItemOut (the item itself, not an occurrence)
//   POST   /api/items                  ItemCreateInput       CommandOut (`parent_id` makes a subtask)
//   PATCH  /api/items/:id              ItemUpdateInput       CommandOut
//   POST   /api/items/:id/delete       ItemScopeInput        CommandOut
//   POST   /api/items/:id/complete     ItemCompleteInput     CommandOut
//   PUT    /api/items/:id/subtasks/order SubtaskOrderInput   CommandOut (a task's subtasks, every one, in their new order)
//   GET    /api/calendars                                     CalendarOut[]
//   PATCH  /api/calendars/:id          CalendarUpdateInput   CalendarOut (a colour change is a command: `command` says how it went)
//   GET    /api/weather?from=&to=                             WeatherDayOut[]
//   GET    /api/places?query=&session_token=                  PlaceSuggestionOut[]
//   GET    /api/places/:place_id?session_token=               PlaceOut (Settings › Places' Home, with its coordinates)
//   GET    /api/todoist/projects                              TodoistProjectOut[]
//   PATCH  /api/todoist/projects/:id   TodoistProjectUpdateInput TodoistProjectOut (a colour, a command to Todoist; the Inbox's colour, and shown or hidden, Setpoint's own)
//   GET    /api/todoist/labels                                TodoistLabelOut[]
//   POST   /api/todoist/connect                               TodoistConnectOut: Todoist's consent page
//   GET    /api/ea/accounts/todoist/callback?code=&state=     Todoist's redirect back (no session; the state is)
//   POST   /api/calendar/push                                 Google Calendar's watch notifications (no session)
import {z} from 'zod';
import {CUSTOM_COLOUR, GOOGLE_COLOUR_NAMES, isGoogleColour, ITEM_KINDS, RECURRING_SCOPES} from '../enums.ts';
import type {CalendarColour, CalendarProvider, ItemKind, Transparency, WeatherCondition} from '../enums.ts';
import {id, instant, localDate, standalone} from './common.ts';
import type {CommandOut, ItemWhen} from './common.ts';

/** One of Google's colours by name, or a `#rrggbb` of the user's own. */
export const calendarColour = z.custom<CalendarColour>(value => typeof value === 'string' && (isGoogleColour(value) || CUSTOM_COLOUR.test(value)), 'That isn\'t one of Google\'s colours.');

/**
 * One item on the calendar, or one occurrence of a recurring one. `key` is unique in a range read
 * ("12" or "3@2026-10-07T14:00:00.000Z"). `occurrence_start` names the occurrence for a change with
 * a recurring scope.
 */
export interface ItemOut extends ItemWhen {
  key: string;
  id: number;
  calendar_id: number;
  kind: ItemKind;
  title: string;
  time_zone: string | null;
  recurring: boolean;
  // An event's rule. An occurrence of a series Google expands, an item of its own, has its series'.
  recurrence: string | null;
  occurrence_start: string | null;
  place: string | null;
  address: string | null;
  attendees: string[];
  // Minutes before the start.
  reminders: number[];
  // Time to Leave for this event, added among its notifications, never by default.
  leave_reminder: boolean;
  // Its own Time to Leave buffer in minutes, replacing Settings' for this event. Null follows Settings'.
  leave_buffer: number | null;
  // A task's Todoist project.
  project: string | null;
  done: boolean;
  done_at: string | null;
  // Whether a done task's check reopens it: a one-off task, or a repeating task's
  // latest done occurrence while it still repeats. False while open, and on an older occurrence.
  can_reopen: boolean;
  command: CommandOut | null;
  // Google's own kinds of event (birthdays, focus time, out of office): shown, never changed here.
  read_only: boolean;
  // One of Google's birthdays, drawn with a cake. False for everything else.
  birthday: boolean;
  // A Todoist task's due as Todoist words it ("every mon"). `recurring` is true for a repeating task.
  due_string: string | null;
  // "Leave by 2:05 PM · 18 min": from Home by live routes, with its own buffer or Settings', when the
  // event has Time to Leave (`leave_reminder`) and there is one.
  time_to_leave: TimeToLeaveOut | null;
  // The pushes Setpoint will send for it, by Settings as they stand: its reminders and Time to
  // Leave. Null when none will come. It doesn't wait for a route estimate.
  push: ItemPushOut | null;
  // An event's own colour: one of its calendar's event labels (Google's, or a hex of the user's
  // own). Null takes its calendar's.
  colour: CalendarColour | null;
  // A task's Todoist labels, by name. Events have none.
  labels: string[];
  // A repeating task's repeat in Todoist's words ("every mon"), without its time or start.
  repeat: string | null;
  // What Open opens: a web link in the place, else the event's own URL (Google's
  // source.url), else null. Tasks have none.
  link: string | null;
  // An event's free/busy, as Google names it: `transparent` is free, left out of the
  // editor's conflict preview. Tasks have none.
  transparency: Transparency | null;
  // The description as its provider wrote it: HTML on an event (Google's), Markdown on
  // a task (Todoist's). Null for none. Never drawn as raw HTML: web/src/logic/description reads it.
  description: string | null;
  // A Todoist task's subtasks, in Todoist's order, for its checklist. Each completes
  // and reopens by its own id (POST /api/items/:id/complete). None of it completes the task.
  subtasks: SubtaskOut[];
  // A subtask's task, by its id here, or null for a task of its own.
  parent_id: number | null;
}

export interface SubtaskOut {
  id: number;
  title: string;
  done: boolean;
  command: CommandOut | null;
  // Its task's id, and its own due and reminders, for the date after its title.
  parent_id: number;
  due_date: string | null;
  due_at: string | null;
  reminders: number[];
}

/** Time to Leave for one occurrence. */
/**
 * Each reminder that will go (minutes from the item's moment, and when), and Time to Leave with the
 * event's start, until which it counts. Each has its moment so the screen drops it once it's gone.
 */
export interface ItemPushOut {
  reminders: {at: string; minutes: number}[];
  time_to_leave: {until: string} | null;
}

export interface TimeToLeaveOut {
  leave_at: string;
  travel_minutes: number;
  // The buffer leave_at was worked out with: the event's own, or Settings' at the last route check.
  buffer_minutes: number;
  checked_at: string;
}

export const itemsRangeInput = z.strictObject({from: localDate, to: localDate}).refine(range => range.from < range.to, 'from must be before to');
export interface ItemsOut {
  from: string;
  to: string;
  items: ItemOut[];
}

const rrule = z.string().regex(/^RRULE:[A-Z0-9=;,:+-]+$/, 'An RFC 5545 rule such as RRULE:FREQ=WEEKLY;BYDAY=MO');
const when = {
  all_day: z.boolean(),
  starts_at: instant.nullable(),
  ends_at: instant.nullable(),
  start_date: localDate.nullable(),
  end_date: localDate.nullable(),
  due_date: localDate.nullable(),
  due_at: instant.nullable(),
};
/** How far from the item's moment a reminder can be, either side: 4 weeks. */
export const REMINDER_LIMIT_MINUTES = 40_320;
/** The longest Time to Leave buffer, an event's own as Settings' is: 2 hours. */
export const LEAVE_BUFFER_MAX = 120;
const REMINDER_LIMIT_WORDS = standalone('A reminder goes within 4 weeks either side.');
/** How long a title and a place can be, and the words each is refused in, here and in the editor. */
export const TITLE_LIMIT = 500;
export const PLACE_LIMIT = 300;
export const TITLE_LIMIT_WORDS = standalone(`Title is over the ${TITLE_LIMIT}-character limit.`);
export const PLACE_LIMIT_WORDS = standalone(`Place is over the ${PLACE_LIMIT}-character limit.`);

const editable = {
  calendar_id: id,
  title: z.string().trim().min(1).max(TITLE_LIMIT, TITLE_LIMIT_WORDS),
  ...when,
  time_zone: z.string().min(1).max(64).nullable(),
  recurrence: rrule.nullable(),
  place: z.string().max(PLACE_LIMIT, PLACE_LIMIT_WORDS).nullable(),
  address: z.string().max(500).nullable(),
  attendees: z.array(z.string().min(1).max(200)).max(100),
  // Minutes before the item's moment. A negative one is after it, 4 weeks either side.
  reminders: z.array(z.int().min(-REMINDER_LIMIT_MINUTES, REMINDER_LIMIT_WORDS).max(REMINDER_LIMIT_MINUTES, REMINDER_LIMIT_WORDS)).max(10, standalone('An item has 10 reminders at most.')),
  // An event's Time to Leave, sent while Settings › Notifications has it on. Tasks have none.
  leave_reminder: z.boolean(),
  // An event's own Time to Leave buffer, any whole minute up to 2 hours. Null follows Settings'.
  leave_buffer: z.int().min(0).max(LEAVE_BUFFER_MAX, standalone(`A Time to Leave buffer is ${LEAVE_BUFFER_MAX} min at most.`)).nullable(),
  project: z.string().min(1).max(200).nullable(),
  // An event's own colour, one its calendar offers (CalendarOut.event_colours). Null takes its
  // calendar's. Tasks have none.
  colour: calendarColour.nullable(),
  // A task's Todoist labels, by name (Todoist's own key for them). Events have none.
  labels: z.array(z.string().trim().min(1).max(60)).max(50, standalone('A task has 50 labels at most.')),
  // A task's repeat in Todoist's words ("every mon"), or null for none. Sent to Todoist with the
  // due day and time as one due string, so a date change never drops the repeat.
  repeat: z.string().trim().min(1).max(100).nullable(),
  // The description in its provider's own format (HTML for an event, Markdown for a task),
  // sent only when the user changed it. Null or an empty one clears it. Each provider keeps its own
  // limit and refuses in its own words.
  description: z.string().max(65_536).nullable().transform(text => text || null),
};

/** Whether the time fields fit the kind: a timed event, an all-day event, or a task's due day (or none). */
export function whenProblem(item: {kind: ItemKind} & Partial<ItemWhen>): string | null {
  if (item.kind === 'task') {
    if (!item.due_date && item.due_at) return 'A task\'s time needs a due date.';
    if (item.starts_at || item.start_date) return 'A task has a due date, not a start.';
    return null;
  }
  if (item.due_date || item.due_at) return 'An event has a start, not a due date.';
  if (item.all_day) {
    if (!item.start_date || !item.end_date) return 'An all-day event needs a start and end date.';
    if (item.end_date <= item.start_date) return 'An all-day event ends after it starts (the end date is exclusive).';
    return null;
  }
  if (!item.starts_at || !item.ends_at) return 'An event needs a start and an end.';
  if (Date.parse(item.ends_at) < Date.parse(item.starts_at)) return 'An event can\'t end before it starts.';
  return null;
}

export const itemCreateInput = z.strictObject({
  kind: z.enum(ITEM_KINDS),
  ...editable,
  all_day: when.all_day.default(false),
  starts_at: when.starts_at.default(null),
  ends_at: when.ends_at.default(null),
  start_date: when.start_date.default(null),
  end_date: when.end_date.default(null),
  due_date: when.due_date.default(null),
  due_at: when.due_at.default(null),
  time_zone: editable.time_zone.default(null),
  recurrence: editable.recurrence.default(null),
  place: editable.place.default(null),
  address: editable.address.default(null),
  attendees: editable.attendees.default([]),
  // Omitted: Settings › Notifications' default for events (None unless set).
  reminders: editable.reminders.optional(),
  // Never on unless asked for.
  leave_reminder: editable.leave_reminder.default(false),
  // Settings' unless given.
  leave_buffer: editable.leave_buffer.default(null),
  project: editable.project.default(null),
  // A task's project that Todoist doesn't have yet is made only when this says so: the user picked
  // "New project". Otherwise an unknown name goes to the default project.
  create_project: z.boolean().optional(),
  // A subtask of this task, added at the end of its checklist. It goes in the task's project.
  parent_id: id.optional(),
  colour: editable.colour.default(null),
  labels: editable.labels.default([]),
  repeat: editable.repeat.default(null),
  description: editable.description.default(null),
}).superRefine((item, context) => {
  const problem = whenProblem(item);
  if (problem) context.addIssue({code: 'custom', message: problem});
});
export type ItemCreateInput = z.infer<typeof itemCreateInput>;

/**
 * A change to an item. For an occurrence of a recurring event, `occurrence_start` names it and
 * `scope` says which occurrences change: This event (the default), This and following, or All.
 */
export const itemUpdateInput = z.strictObject({
  changes: z.strictObject(editable).partial().refine(changes => Object.keys(changes).length > 0, 'Nothing to change'),
  scope: z.enum(RECURRING_SCOPES).default('this'),
  occurrence_start: instant.nullable().default(null),
});
export type ItemUpdateInput = z.infer<typeof itemUpdateInput>;
export type ItemChanges = ItemUpdateInput['changes'];

export const itemScopeInput = z.strictObject({
  scope: z.enum(RECURRING_SCOPES).default('this'),
  occurrence_start: instant.nullable().default(null),
});
export type ItemScopeInput = z.infer<typeof itemScopeInput>;

/** Complete or reopen a task. A recurring task names its occurrence by its due date. */
export const itemCompleteInput = z.strictObject({done: z.boolean(), occurrence_date: localDate.nullable().default(null)});
export const subtaskOrderInput = z.strictObject({subtask_ids: z.array(id).min(1).max(500)});

/** Each Google calendar, and Todoist as one more toggle. */
export interface CalendarOut {
  id: number;
  provider: CalendarProvider;
  account_id: number | null;
  name: string;
  // Google's own colour, or the user's own hex set in Google. Null for Todoist, which shows its ring glyph.
  colour: CalendarColour | null;
  position: number;
  // The Calendar sidebar's checkbox, a quick filter over the listed calendars.
  visible: boolean;
  // Settings › Calendar's switch: false, the calendar is left out of Calendar entirely (its sidebar,
  // grid, agenda, pickers and search), whatever `visible` says.
  listed: boolean;
  // False for a calendar the user can only read (Google's accessRole reader or freeBusyReader,
  // as a subscribed holiday calendar is): its events are read-only and no picker offers it.
  writable: boolean;
  // The colours an event on it can take, in Google's event menu order: its event labels, or the
  // eleven colorIds where Google doesn't let Setpoint read them. Empty for Todoist.
  event_colours: CalendarColour[];
  // The colour change waiting for Google, or failed in place with its words. Null otherwise.
  command: CommandOut | null;
}
/** Show or hide a calendar, list it in Calendar or not (Setpoint's own settings), and pick a Google calendar's colour, written to Google. */
export const calendarUpdateInput = z.strictObject({visible: z.boolean().optional(), listed: z.boolean().optional(), colour: z.enum(GOOGLE_COLOUR_NAMES).optional()})
  .refine(input => input.visible !== undefined || input.listed !== undefined || input.colour !== undefined, 'Nothing to change.');
export type CalendarUpdateInput = z.infer<typeof calendarUpdateInput>;

export interface WeatherDayOut {
  date: string;
  condition: WeatherCondition;
  high_f: number;
  low_f: number;
}
export const weatherRangeInput = z.strictObject({from: localDate, to: localDate});

/** Places autocomplete, with Google's session token kept across one editing session. */
export const placesInput = z.strictObject({query: z.string().trim().min(1).max(200), session_token: z.string().min(8).max(64)});
export interface PlaceSuggestionOut {
  place_id: string;
  name: string;
  address: string;
}

/** One place with where it is, for Home (Time to Leave's routes and the forecast need its coordinates). */
export const placeInput = z.strictObject({session_token: z.string().min(8).max(64).optional()});
export interface PlaceOut extends PlaceSuggestionOut {
  lat: number;
  lng: number;
}

/**
 * Todoist's own project colours, by the names its API uses, with its hex values
 * (developer.todoist.com/api/v1 › Colors). A task's ring takes its project's.
 */
export const TODOIST_COLOURS = {
  berry_red: '#b8255f', red: '#dc4c3e', orange: '#c77100', yellow: '#b29104', olive_green: '#949c31',
  lime_green: '#65a33a', green: '#369307', mint_green: '#42a393', teal: '#148fad', sky_blue: '#319dc0',
  light_blue: '#6988a4', blue: '#4180ff', grape: '#692ec2', violet: '#ca3fee', lavender: '#a4698c',
  magenta: '#e05095', salmon: '#c9766f', charcoal: '#808080', grey: '#999999', taupe: '#8f7a69',
} as const;
export type TodoistColour = keyof typeof TODOIST_COLOURS;
export const TODOIST_COLOUR_NAMES = Object.keys(TODOIST_COLOURS) as [TodoistColour, ...TodoistColour[]];
export const isTodoistColour = (name: unknown): name is TodoistColour => typeof name === 'string' && Object.hasOwn(TODOIST_COLOURS, name);

/** A Todoist project, for a task's project picker (Settings › Todoist's default project too), with its colour. */
export interface TodoistProjectOut {
  id: string;
  name: string;
  inbox: boolean;
  // Todoist's, or the Inbox's as picked in Setpoint. Null when Todoist named one Setpoint doesn't know.
  colour: TodoistColour | null;
  // Calendars' Todoist row's checkbox for it: false, its tasks leave Calendar as a hidden calendar's
  // items do. Setpoint's own, never written to Todoist.
  visible: boolean;
  // The colour change waiting for Todoist, or failed in place with its words. Null otherwise.
  command: CommandOut | null;
}
/** Pick a project's colour, written to Todoist (the Inbox's is Setpoint's own), or show or hide its tasks in Calendar (Setpoint's own). */
export const todoistProjectUpdateInput = z.strictObject({colour: z.enum(TODOIST_COLOUR_NAMES).optional(), visible: z.boolean().optional()})
  .refine(input => input.colour !== undefined || input.visible !== undefined, 'Nothing to change.');
export type TodoistProjectUpdateInput = z.infer<typeof todoistProjectUpdateInput>;

/** A Todoist label, for a task's labels picker. */
export interface TodoistLabelOut {
  id: string;
  name: string;
}

/** Connect Todoist: the web app sends the browser to `url`. Todoist comes back to the callback. */
export interface TodoistConnectOut {
  url: string;
}
