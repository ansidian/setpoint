// Home Assistant's zone push over the API: only HA's own token pushes (the session never stands in
// for it, and the token reads nothing back), a zone must be in the list, and `changed_at` moves only
// when the zone does, in any case.
import {presenceSchema, PRESENCE_ZONES_MAX, SEED_NOW, ZONE_NAME_MAX} from '@setpoint/shared';
import {describe, expect, test} from 'vitest';
import {issueHaToken, revokeHaToken} from '../src/auth/haToken.ts';
import {client, signedIn, world} from './helpers.ts';

const HOME = {name: 'Home', lat: 40.7128, lng: -74.006};
const OFFICE = {name: 'Office', lat: 40.7306, lng: -73.9866};
const ZONES = [HOME, OFFICE];

async function setup() {
  const w = world();
  const owner = await signedIn(w);
  const {token} = issueHaToken(w.store);
  const push = (body: unknown, authorization: string | null = `Bearer ${token}`, headers: Record<string, string> = {}) =>
    owner.send('POST', '/api/presence', {body, headers: {...(authorization ? {authorization} : {}), ...headers}});
  const read = async () => {
    const got = await owner.send('GET', '/api/presence');
    expect(got.status).toBe(200);
    return presenceSchema.parse(got.body);
  };
  return {w, owner, token, push, read};
}

describe('the token', () => {
  test('a push without it, or with a wrong one, is 401 and changes nothing', async () => {
    const {push, read} = await setup();
    for (const authorization of [null, 'Bearer sp_ha_wrong', 'Basic abc']) {
      const got = await push({zone: 'Office', zones: ZONES}, authorization);
      expect(got.status).toBe(401);
      expect(got.headers.get('www-authenticate')).toBe('Bearer realm="setpoint"');
    }
    expect(await read()).toEqual({zone: null, zones: [], as_of: null, changed_at: null});
  });

  test('the session cookie doesn\'t stand in for it (the owner\'s client carries the cookie on every push)', async () => {
    const {owner, push} = await setup();
    expect(owner.cookie).not.toBeNull();
    expect((await push({zone: 'Office', zones: ZONES}, null)).status).toBe(401);
  });

  test('a revoked token stops pushing', async () => {
    const {w, push} = await setup();
    revokeHaToken(w.store);
    expect((await push({zone: 'Office', zones: ZONES})).status).toBe(401);
  });

  test('a wrong token is 401 before a bad body is read', async () => {
    const {push} = await setup();
    expect((await push({zone: 'Nowhere', zones: []}, 'Bearer sp_ha_wrong')).status).toBe(401);
  });

  test('the token alone reads nothing back', async () => {
    const {w, token} = await setup();
    const ha = client(w);
    expect((await ha.send('GET', '/api/presence', {headers: {authorization: `Bearer ${token}`}})).status).toBe(401);
  });
});

describe('a push', () => {
  test('stores the zone as the list spells it, with the list and when it arrived', async () => {
    const {push, read} = await setup();
    expect((await push({zone: 'office', zones: ZONES})).status).toBe(204);
    expect(await read()).toEqual({zone: 'Office', zones: ZONES, as_of: SEED_NOW, changed_at: SEED_NOW});
  });

  test('the same zone again, in any case, refreshes as_of and the list and keeps changed_at', async () => {
    const {w, push, read} = await setup();
    await push({zone: 'Office', zones: ZONES});
    w.advance(60_000);
    const park = {name: 'Park', lat: 40.7829, lng: -73.9654};
    expect((await push({zone: 'OFFICE', zones: [...ZONES, park]})).status).toBe(204);
    const got = await read();
    expect(got).toMatchObject({zone: 'Office', changed_at: SEED_NOW, zones: [...ZONES, park]});
    expect(Date.parse(got.as_of!)).toBe(Date.parse(SEED_NOW) + 60_000);
  });

  test('a new zone moves changed_at', async () => {
    const {w, push, read} = await setup();
    await push({zone: 'Office', zones: ZONES});
    w.advance(60_000);
    await push({zone: 'Home', zones: ZONES});
    const got = await read();
    expect(got.zone).toBe('Home');
    expect(got.changed_at).toBe(got.as_of);
    expect(Date.parse(got.changed_at!)).toBe(Date.parse(SEED_NOW) + 60_000);
  });

  test('a null zone is stored as in none, and leaving a zone is a change', async () => {
    const {w, push, read} = await setup();
    await push({zone: 'Office', zones: ZONES});
    w.advance(60_000);
    expect((await push({zone: null, zones: ZONES})).status).toBe(204);
    const got = await read();
    expect(got.zone).toBeNull();
    expect(got.zones).toEqual(ZONES);
    expect(Date.parse(got.changed_at!)).toBe(Date.parse(SEED_NOW) + 60_000);
  });

  test('a zone missing from the list is refused and changes nothing', async () => {
    const {push, read} = await setup();
    await push({zone: 'Office', zones: ZONES});
    const got = await push({zone: 'Gym', zones: ZONES});
    expect(got.status).toBe(400);
    expect((await read()).zone).toBe('Office');
  });

  test('bad bodies are 400', async () => {
    const {push} = await setup();
    const many = Array.from({length: PRESENCE_ZONES_MAX + 1}, (_, index) => ({name: `Zone ${index}`, lat: 0, lng: 0}));
    const bodies: unknown[] = [
      {zone: 'Office'},
      {zone: 'Office', zones: ZONES, extra: true},
      {zone: null, zones: many},
      {zone: null, zones: [{name: 'x'.repeat(ZONE_NAME_MAX + 1), lat: 0, lng: 0}]},
      {zone: null, zones: [{name: 'Office', lat: 91, lng: 0}]},
      {zone: null, zones: [OFFICE, {...OFFICE, name: 'office'}]},
      {zone: '', zones: ZONES},
    ];
    for (const body of bodies) expect((await push(body)).status, JSON.stringify(body).slice(0, 80)).toBe(400);
    expect((await push('a string, not an object')).status).toBe(400);
  });
});
