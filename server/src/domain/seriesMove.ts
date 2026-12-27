// Where moving a timed series takes what goes with it: its days off, its extra days and the end a
// split gave it. The lines sent to Google (src/providers/gcal/normalize.ts) and the rows shown
// meanwhile (src/commands/seriesRows.ts) both go by this, so they agree.
// Everything moves by the clock on the wall. A day off goes where its own occurrence goes, and a
// day the series has both before and after keeps what it had, as its row does. So with Wednesdays moved
// to Thursday, a Friday off stays, and a Wednesday off doesn't take Thursday's own event away.
import {occurrenceDates, parseRule} from './recurrence.ts';
import {addDays, daysBetween, localDay, localTime, zonedInstant} from './time.ts';

/** A timed series: its rule, its first start and the zone it repeats in. */
export interface TimedSeries {
  rule: string;
  startsAt: string;
  zone: string;
}

export interface SeriesMove {
  // Whether the series starts at another moment, or in another zone.
  moved: boolean;
  /** The days from an occurrence's own day to where it goes. */
  days: number;
  /** The same for a day off. */
  daysOff(date: string): number;
  /** A moment in the series, `days` on and as much later or earlier by the clock as the series. */
  instant(at: string, days: number): string;
}

const wall = (date: string, time: string) => Date.parse(`${date}T${time}:00.000Z`);

/** Whether a rule has an occurrence on a day, wherever it ends. Null when the expander doesn't cover it. */
function dayTest({rule, startsAt, zone}: TimedSeries): ((date: string) => boolean) | null {
  const parsed = parseRule(rule, until => localDay(until, zone));
  if (!parsed) return null;
  const endless = {...parsed, count: null, untilDate: null, untilAt: null};
  const start = localDay(startsAt, zone);
  return date => occurrenceDates(endless, start, date, addDays(date, 1)).length > 0;
}

/**
 * Whether a series has an occurrence starting then. One deleted on its own counts as a day off only
 * while it does: Google can still hold a deletion from before the series last moved, at its old start.
 */
export function occursAt({rule, startsAt, zone}: TimedSeries, at: string): boolean {
  const day = localDay(at, zone);
  if (Date.parse(zonedInstant(day, localTime(startsAt, zone), zone)) !== Date.parse(at)) return false;
  const parsed = parseRule(rule, until => localDay(until, zone));
  // A rule the expander doesn't cover: its time is all there is to go by.
  if (!parsed) return true;
  return occurrenceDates(parsed, localDay(startsAt, zone), day, addDays(day, 1)).length > 0 && (!parsed.untilAt || Date.parse(at) <= Date.parse(parsed.untilAt));
}

export function seriesMove(before: TimedSeries, after: TimedSeries): SeriesMove {
  const [oldTime, newTime] = [localTime(before.startsAt, before.zone), localTime(after.startsAt, after.zone)];
  const days = daysBetween(localDay(before.startsAt, before.zone), localDay(after.startsAt, after.zone));
  const later = wall('1970-01-01', newTime) - wall('1970-01-01', oldTime);
  const [had, has] = [dayTest(before), dayTest(after)];
  return {
    moved: Date.parse(before.startsAt) !== Date.parse(after.startsAt) || before.zone !== after.zone,
    days,
    // A rule the expander doesn't cover ("the second Tuesday") names its days itself, so they stay.
    daysOff: date => (!days || !had || !has || has(date) || had(addDays(date, days)) ? 0 : days),
    instant(at, by) {
      const date = localDay(at, before.zone);
      // An occurrence's own time is the series', which a clock change can have pushed on that day.
      if (Date.parse(zonedInstant(date, oldTime, before.zone)) === Date.parse(at)) return zonedInstant(addDays(date, by), newTime, after.zone);
      const to = new Date(wall(addDays(date, by), localTime(at, before.zone)) + later).toISOString();
      return zonedInstant(to.slice(0, 10), to.slice(11, 16), after.zone);
    },
  };
}

/**
 * A rule's UNTIL after a move. One set by an occurrence, a second before the one This and following
 * split at or on the last one, goes with it, so the move neither brings a day back nor drops the last.
 * Any other is the last day the user picked, and stays.
 */
export function untilMoved(rule: string, before: TimedSeries, after: TimedSeries): string {
  const [text, y, m, d, hh, mm, ss] = /UNTIL=(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/.exec(rule) ?? [];
  const move = seriesMove(before, after);
  const had = dayTest({...before, rule});
  if (!text || !move.moved || !had) return rule;
  const until = Date.parse(`${y}-${m}-${d}T${hh}:${mm}:${ss}.000Z`);
  for (const gap of [1000, 0]) {
    const at = new Date(until + gap).toISOString();
    const day = localDay(at, before.zone);
    if (!had(day) || Date.parse(zonedInstant(day, localTime(before.startsAt, before.zone), before.zone)) !== until + gap) continue;
    const to = Date.parse(move.instant(at, move.daysOff(day)));
    // Only when it's now on the other side of the UNTIL.
    if ((to <= until) === (gap === 0)) return rule;
    // Nor when that would leave out a day before it that the series still has.
    const has = dayTest(after);
    for (let date = localDay(to, after.zone); date < day; date = addDays(date, 1)) if (had(date) && has?.(date)) return rule;
    return rule.replace(text, `UNTIL=${new Date(to - gap).toISOString().replace(/[-:]|\.\d{3}/g, '')}`);
  }
  return rule;
}
