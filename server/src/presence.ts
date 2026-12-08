// The user's Home Assistant zone, as HA pushes it (POST /api/presence, `@setpoint/shared`'s
// presence.ts). One row: the zone as the list spells it, HA's zone list, when the latest push
// arrived and when the zone last changed. A push of the same zone, in any case, only refreshes the
// list and `as_of`. A change runs `onZoneChange` once it's stored, which picks the zone's calendar set.
import type {PresenceInput, PresenceOut} from '@setpoint/shared';
import {sameZone} from '@setpoint/shared';
import {applyCalendarSet, calendarSets} from './calendarSets.ts';
import * as t from './db/schema.ts';
import {transaction} from './store.ts';
import type {Store} from './store.ts';

/**
 * Runs when the user's zone changes, after it's stored: `from` and `to` are zone names, null in none.
 * The first push counts as a change from none only when it names a zone. Entering a zone picks the
 * set that turns on there, as the menu would, over whatever was picked or ticked by hand; leaving
 * every zone, or entering one no set names, leaves what shows as it is. A set already lit changes
 * nothing, so no live event goes out.
 */
export function onZoneChange(store: Store, _from: string | null, to: string | null): void {
  if (to === null) return;
  const set = calendarSets(store).find(one => one.zone !== null && sameZone(one.zone, to));
  if (set) applyCalendarSet(store, set.id);
}

/** Stores a push and runs the zone-change hook when the zone moved. */
export function recordPresence(store: Store, input: PresenceInput): void {
  const now = store.now().toISOString();
  const zone = input.zone === null ? null : input.zones.find(one => sameZone(one.name, input.zone))!.name;
  const moved = transaction(store, () => {
    const before = store.db.select().from(t.presence).get();
    const from = before?.zone ?? null;
    const changed = !sameZone(from, zone);
    const changedAt = changed || !before ? now : before.changedAt;
    const row = {zone, zones: input.zones, asOf: now, changedAt};
    store.db.insert(t.presence).values({id: 1, ...row}).onConflictDoUpdate({target: t.presence.id, set: row}).run();
    return changed ? {from} : null;
  });
  if (moved) onZoneChange(store, moved.from, zone);
}

/** What the app reads: nulls and no zones before HA has sent anything. */
export function readPresence(store: Store): PresenceOut {
  const row = store.db.select().from(t.presence).get();
  if (!row) return {zone: null, zones: [], as_of: null, changed_at: null};
  return {zone: row.zone, zones: row.zones, as_of: row.asOf, changed_at: row.changedAt};
}
