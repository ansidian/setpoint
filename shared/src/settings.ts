// Setpoint's settings, typed, each with its default.
// API fields are snake_case, as everywhere in the API. The server keeps one row per section and
// fills anything missing from these defaults, so a new setting needs no migration. Secrets (AI keys, the Places key) aren't settings: they
// are write-only (see SECRET_NAMES). Appearance is per browser, so it isn't here either.
import {z} from 'zod';
import {savedPlacesSchema} from './places.ts';

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'A 24-hour time such as 09:00');

/** How long a verification code's row stays in the Inbox after the email arrives (Settings › Mail). */
export const CODE_EXPIRY_PRESETS = [5, 10, 15, 30, 60] as const;

/** Settings › Alfred › Archive chats after: a chat untouched this many days archives itself. Null is Never. */
export const ARCHIVE_AFTER_CHOICES = [1, 7, 30, null] as const;

/**
 * Settings › Alfred › Permissions: what a row may be set to. Always allow; Ask (he pauses mid-answer
 * until the user allows or denies); or Deny (off: he hasn't the tool and says so).
 */
export const ALFRED_PERMISSION_STATES = ['allow', 'ask', 'deny'] as const;
export type AlfredPermissionState = (typeof ALFRED_PERMISSION_STATES)[number];

/** The longest Settings › Tasks › Overdue allows: how many days back, and the banner's pause in minutes. */
export const OVERDUE_MAX_DAYS = 30;
export const OVERDUE_MAX_COOLDOWN = 120;

/** Home, for Time to Leave's routes and the forecast: the first saved place (Settings › Places). */
export const homeSchema = z.strictObject({
  label: z.string().min(1).max(80),
  address: z.string().min(1).max(300),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
export type Home = z.infer<typeof homeSchema>;

export const settingsSchema = z.strictObject({
  mail: z.strictObject({
    code_expiry_minutes: z.number().int().refine(value => (CODE_EXPIRY_PRESETS as readonly number[]).includes(value), 'One of 5, 10, 15, 30 or 60 minutes'),
  }),
  reminders: z.strictObject({
    // Events: minutes before the start. Tasks: a time on the due day. Null is None.
    event_minutes_before: z.number().int().min(0).max(7 * 24 * 60).nullable(),
    task_time: clock.nullable(),
  }),
  time_to_leave: z.strictObject({
    enabled: z.boolean(),
    buffer_minutes: z.number().int().min(0).max(120),
  }),
  notifications: z.strictObject({
    // What Web Push sends, by kind. Reminders and Time to Leave.
    reminders: z.boolean(),
    // Attention mail stays quiet until what lands in Attention is trusted.
    attention_mail: z.boolean(),
    // FYI mail, off until turned on.
    fyi_mail: z.boolean(),
    // One notification per source that needs reconnecting.
    reconnect_alerts: z.boolean(),
    // A check-in of Alfred's with something to say (Ready to read). Its own switch, apart from Reminders.
    check_ins: z.boolean(),
  }),
  calendar: z.strictObject({
    weather: z.boolean(),
    home: homeSchema.nullable(),
  }),
  // The saved places after Home (Settings › Places), shown by name.
  places: z.strictObject({
    saved: savedPlacesSchema,
  }),
  todoist: z.strictObject({
    // A project's name, where a task with none goes. Null is Todoist's Inbox.
    default_project: z.string().min(1).nullable(),
  }),
  // Settings › Tasks › Overdue: how many days back the banner, the sidebar and the phone look for
  // overdue tasks, and how long arrivals stay quiet after the banner was last on screen.
  overdue: z.strictObject({
    days: z.number().int().min(1).max(OVERDUE_MAX_DAYS),
    cooldown_minutes: z.number().int().min(0).max(OVERDUE_MAX_COOLDOWN),
  }),
  ai: z.strictObject({
    // A Claude family by name, chosen in Settings › AI. Null is the default. Read them through
    // `modelFor` (models.ts), which also takes a version saved before families were.
    triage_model: z.string().min(1).nullable(),
    triage_strong_model: z.string().min(1).nullable(),
    alfred_model: z.string().min(1).nullable(),
    // The one-time read of backfilled history.
    history_model: z.string().min(1).nullable(),
  }),
  // Settings › Alfred: how long a chat stays in Chats untouched before it archives itself (days), or
  // null for never. Alfred's model is `ai.alfred_model`, chosen on the same page.
  // `permissions` maps a capability's id (his own, or one a module registers, such as Jobs') to its
  // state. A row it doesn't name has its own default, so the map holds only what the user changed,
  // and a module's ids stay while the module is off.
  alfred: z.strictObject({
    archive_after_days: z.union([z.literal(1), z.literal(7), z.literal(30), z.null()]),
    permissions: z.record(z.string().regex(/^[a-z][a-z_]*$/).max(40), z.enum(ALFRED_PERMISSION_STATES)),
  }),
  // News's monthly cap in US dollars (shown in Settings › AI's News group): past it, story
  // summaries use Haiku for the rest of the month.
  news: z.strictObject({
    monthly_cap_usd: z.number().min(0).max(1000),
  }),
});
export type Settings = z.infer<typeof settingsSchema>;
export type SettingsSection = keyof Settings;
export const SETTINGS_SECTIONS = Object.keys(settingsSchema.shape) as SettingsSection[];

export const DEFAULT_SETTINGS: Settings = {
  mail: {code_expiry_minutes: 15},
  reminders: {event_minutes_before: null, task_time: null},
  time_to_leave: {enabled: true, buffer_minutes: 5},
  notifications: {
    reminders: true,
    attention_mail: false,
    fyi_mail: false,
    reconnect_alerts: true,
    check_ins: true,
  },
  calendar: {weather: true, home: null},
  places: {saved: []},
  todoist: {default_project: null},
  overdue: {days: 3, cooldown_minutes: 5},
  ai: {triage_model: null, triage_strong_model: null, alfred_model: null, history_model: null},
  alfred: {archive_after_days: 30, permissions: {}},
  news: {monthly_cap_usd: 40},
};

/** PATCH /api/settings: any sections, each with any of its fields. */
const shape = settingsSchema.shape;
export const settingsPatchInput = z.strictObject({
  mail: shape.mail.partial().optional(),
  reminders: shape.reminders.partial().optional(),
  time_to_leave: shape.time_to_leave.partial().optional(),
  notifications: shape.notifications.partial().optional(),
  calendar: shape.calendar.partial().optional(),
  places: shape.places.partial().optional(),
  todoist: shape.todoist.partial().optional(),
  overdue: shape.overdue.partial().optional(),
  ai: shape.ai.partial().optional(),
  alfred: shape.alfred.partial().optional(),
  news: shape.news.partial().optional(),
});
export type SettingsPatch = z.infer<typeof settingsPatchInput>;
