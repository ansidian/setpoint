// The user's Home Assistant zone, as HA pushes it (POST /api/presence, `@setpoint/shared`'s
// presence.ts). One row: the zone as the list spells it, HA's zone list, when the latest push
// arrived and when the zone last changed. A push of the same zone, in any case, only refreshes the
// list and `as_of`. A change runs `onZoneChange` once it's stored.
import type {PresenceInput, PresenceOut} from '@setpoint/shared';
import {sameZone} from '@setpoint/shared';
import * as t from './db/schema.ts';
import {transaction} from './store.ts';
import type {Store} from './store.ts';

/**
 * Runs when the user's zone changes, after it's stored: `from` and `to` are zone names, null in none.
 * The first push counts as a change from none only when it names a zone. Nothing acts on it yet.
 */
export function onZoneChange(_store: Store, _from: string | null, _to: string | null): void {}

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
