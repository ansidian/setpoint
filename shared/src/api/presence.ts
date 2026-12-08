// Which Home Assistant zone the user is in, pushed by Home Assistant with the same bearer token that
// reads GET /api/status/ha (status.ts):
//
//   POST /api/presence     Authorization: Bearer <token>     PresenceInput → 204, or 401, or 400
//   GET  /api/presence     the owner's session               PresenceOut
//
// HA's automation pushes on every change of the phone's zone, with HA's whole zone list each time:
//
//   {"zone": "Office", "zones": [{"name": "Home", "lat": 40.7128, "lng": -74.006}, {"name": "Office", "lat": 40.7306, "lng": -73.9866}]}
//
// `zone` is the zone's friendly name, or null when the phone is in none (HA's `not_home`). Names are
// compared in any case, and a `zone` missing from `zones` is refused. The zones' centre points are
// fixed places: Setpoint never takes or keeps the phone's own coordinates. A push of the zone it
// already has only refreshes `as_of` and the list; `changed_at` moves only when the zone changes.
import {z} from 'zod';
import {instant} from './common.ts';

/** HA's zones a push can carry, and how long a zone's name can be. */
export const PRESENCE_ZONES_MAX = 100;
export const ZONE_NAME_MAX = 80;

const zoneName = z.string().trim().min(1).max(ZONE_NAME_MAX);

export const zoneSchema = z.strictObject({
  name: zoneName,
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
export type Zone = z.infer<typeof zoneSchema>;

/** Two names are one zone in any case. */
export const sameZone = (a: string | null, b: string | null) => (a === null || b === null ? a === b : a.toLowerCase() === b.toLowerCase());

export const presenceInput = z.strictObject({
  zone: zoneName.nullable(),
  zones: z.array(zoneSchema).max(PRESENCE_ZONES_MAX),
}).superRefine((input, context) => {
  const seen = new Set<string>();
  for (const zone of input.zones) {
    const key = zone.name.toLowerCase();
    if (seen.has(key)) context.addIssue({code: 'custom', path: ['zones'], message: `${zone.name} is in the list twice.`});
    seen.add(key);
  }
  if (input.zone !== null && !input.zones.some(one => sameZone(one.name, input.zone))) {
    context.addIssue({code: 'custom', path: ['zone'], message: `${input.zone} isn't in the zone list.`});
  }
});
export type PresenceInput = z.infer<typeof presenceInput>;

export const presenceSchema = z.strictObject({
  // The zone as the list spells it, or null in none (or before HA has sent anything).
  zone: z.string().nullable(),
  zones: z.array(zoneSchema),
  // When the latest push arrived, and when the zone last changed; null before the first push.
  as_of: instant.nullable(),
  changed_at: instant.nullable(),
});
export type PresenceOut = z.infer<typeof presenceSchema>;
