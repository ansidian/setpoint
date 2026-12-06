// How Alfred's lines say a day and a time: "Tue at 3:00 PM" within the coming week, else
// "Tue, Dec 15 at 3:00 PM". His lines for events and tasks (acting.ts) and for a snooze
// (mailActions.ts) say them alike.
import {daysBetween, localTime} from '../domain/time.ts';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A day as a line says it: its weekday within the coming week, else "Tue, Dec 15". */
export function dayWords(day: string, today: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  const ahead = daysBetween(today, day);
  return ahead >= 0 && ahead < 7 ? WEEKDAYS[date.getUTCDay()]! : `${WEEKDAYS[date.getUTCDay()]}, ${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
}

/** An instant's time of day in `timeZone`, as Setpoint writes one: "3:00 PM". */
export function clock(instant: string, timeZone: string): string {
  const [hours, minutes] = localTime(instant, timeZone).split(':').map(Number) as [number, number];
  return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
}
