// Whether Setpoint will send a push for an item, and which: its reminders and Time to Leave, as the
// scheduler sends them (reminders/scheduler.ts) and Settings lets them through (notify/index.ts).
// Settings' Reminders switch gates both kinds. Time to Leave also needs its own switch, Home and
// the places key. It doesn't wait for a route estimate.
import type {ItemPushOut} from '@setpoint/shared';
import {remindersOf} from './reminders.ts';
import type {ReminderItem} from './reminders.ts';
import {leavesFor} from './timeToLeave.ts';

export interface PushSettings {
  // Settings › Notifications › Reminders.
  reminders: boolean;
  // Time to Leave is on, and Home and the places key are set.
  timeToLeave: boolean;
  taskTime: string | null;
  timeZone: string;
}

export type PushItem = ReminderItem & {leave_reminder: boolean; read_only: boolean};

/** The pushes that will come for an item (`location` its place joined with its address), or null for none. */
export function pushOf(item: PushItem, location: string, settings: PushSettings): ItemPushOut | null {
  if (!settings.reminders) return null;
  const reminders = remindersOf(item, settings).map(({at, minutes}) => ({at, minutes}));
  const leave = settings.timeToLeave && leavesFor(item, location);
  return reminders.length || leave ? {reminders, time_to_leave: leave} : null;
}
