// Signing in. Setpoint asks GET /api/me once at start. With a session it shows the app, else the
// sign-in card. The first time, the card claims Setpoint with the CLI's setup token. After that it
// signs in with the password or a passkey. When Setpoint can't be reached at all (a deploy, a
// restart: no connection, or the proxy's 5xx), it says so and asks again until it answers (Root).
// Any 401 later swaps the app for the card and keeps the address. /api/me also gives the owner's
// time zone and the server's clock, so the app's "now" is the server's. The dev server runs that
// clock from the seed's moment.
//
// Offline (api/offline.ts): /api/me is kept with the clock's offset. A launch that can't reach
// Setpoint, with a kept /api/me, draws the app from kept answers under the offline pill
// (`keptLaunch`), and keeps asking until Setpoint answers. A 401 then shows the sign-in card, as
// ever. Leaving for the sign-in card, by signing out or a 401, deletes what was kept. A 401 keeps the
// changes made offline that wait to be sent (api/queue.ts), which go once Setpoint answers a sign-in;
// signing out discards them.
import type {AuthStatusOut, ItemsOut, MeOut, RecoveryCodesOut, SignInOut, WeatherDayOut} from '@setpoint/shared';
import {useSyncExternalStore} from 'react';
import {localDate} from '../logic/format.ts';
import {clearCache, getJson, OFFLINE_REFUSAL, onUnauthorized, refresh, refreshAll, refuseWrites, sendJson, setOfflineClock, unreachable} from './client.ts';
import {askToPersist, calendarWindowPaths, dropAnswers, dropKept, keepCalendarWindow, keepMe, keptMe, lastKept, pruneKept, startKeeping} from './offline.ts';
import {endPush, resyncPush} from './push.ts';
import {CHECK_INS_PATH} from './search.ts';
import {discardQueue, flushQueue} from './queue.ts';

export type AuthState = 'checking' | 'in' | 'out' | 'unreachable';

let state: AuthState = 'checking';
let me: MeOut | null = null;
// The server's clock minus the browser's, from /api/me.
let offset = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const changed = () => listeners.forEach(listener => listener());

// Signing out, which discards everything itself.
let signingOut = false;

// Drawn from kept answers since this moment (when Setpoint last answered), until it answers again.
let fromKept: number | null = null;

function set(next: AuthState) {
  if (state === next) return;
  state = next;
  changed();
  // Each launch and sign-in tells the server this device's push subscription again.
  if (next === 'in' && fromKept === null) void resyncPush().catch(() => {});
  // The sign-in card: nothing this session read stays on the device. Signing out has deleted it all already.
  if (next === 'out' && !signingOut) void dropAnswers();
}

export const useAuth = () => useSyncExternalStore(subscribe, () => state);

/** Since when the app has been drawn from kept answers, or null once Setpoint has answered. */
export const keptLaunchSince = () => fromKept;
export const useKeptLaunch = () => useSyncExternalStore(subscribe, keptLaunchSince);

// A refusal asks /me whether the session is still there, and shows the sign-in card if it isn't. (A
// change in Settings › Security replaces the session and refuses what left under the old one.)
onUnauthorized(async () => {
  await checkSession();
  return state === 'in';
});

function learn(answer: MeOut) {
  me = answer;
  offset = Date.parse(answer.now) - Date.now();
  changed();
}

/** The owner's time zone (local days, clock times). */
export const timeZone = () => me?.time_zone ?? 'America/Los_Angeles';

/** Now, by the server's clock. */
export const serverNow = () => Date.now() + offset;

setOfflineClock({now: serverNow, timeZone});

// The calendar window was last kept at this moment (the browser's clock): at most once a minute,
// but always as the page goes to the background, so a change just made is in it.
let windowKept = -Infinity;
const WINDOW_EVERY_MS = 60_000;

/**
 * Keeps the calendar's window for reading offline: on each online launch, when the live stream
 * comes back, and as the page goes to the background (the phone put down, or into airplane mode).
 */
export async function keepCalendar(now = false): Promise<void> {
  if (state !== 'in' || fromKept !== null || (!now && Date.now() - windowKept < WINDOW_EVERY_MS)) return;
  windowKept = Date.now();
  const paths = calendarWindowPaths(localDate(serverNow(), timeZone()));
  try {
    const [items, weather] = await Promise.all([getJson<ItemsOut>(paths.items), getJson<WeatherDayOut[]>(paths.weather).catch(() => [])]);
    if (state === 'in') keepCalendarWindow(items, weather, serverNow());
  } catch {
    windowKept = -Infinity;
  }
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') void keepCalendar(true);
});

/** Setpoint answered /api/me: kept answers start again from here, pruned. */
function online(answer: MeOut) {
  learn(answer);
  startKeeping();
  keepMe(answer, offset, serverNow());
  void pruneKept(serverNow());
  askToPersist();
  // Changes made offline go now.
  void flushQueue();
}

/** Setpoint can't be reached at launch: the app from kept answers, if this device kept a session's. */
async function launchFromKept(): Promise<boolean> {
  const kept = await keptMe();
  if (!kept || state === 'in') return false;
  me = kept.me;
  offset = kept.offset;
  fromKept = await lastKept() ?? kept.at;
  // Refused before anything draws: the reader opening an email marks it read as it mounts, before
  // the live stream (Root) says it's offline.
  refuseWrites(OFFLINE_REFUSAL);
  changed();
  return true;
}

let checking: Promise<void> | null = null;

/** How long the launch waits for Check-ins before drawing anyway. */
const FRAME_WAIT_MS = 400;

/**
 * At launch, Check-ins before the app draws: a result waiting to be read is a band in the frame
 * above every page's cards, so known first it's there from the first paint rather than pushing the
 * page down under the pointer. One slower than FRAME_WAIT_MS folds in when it comes.
 */
async function frameKnown() {
  await Promise.race([refresh(CHECK_INS_PATH).catch(() => {}), new Promise(resolve => window.setTimeout(resolve, FRAME_WAIT_MS))]);
}

/**
 * Asks whether this browser is signed in. A 401 (or any refusal) shows the sign-in card. Setpoint
 * not answering is no sign-out. At launch the boot screen's pill shows until an answer comes. While
 * signed in, the app stays, under the live stream's offline pill. One ask at a time.
 */
export function checkSession(): Promise<void> {
  checking ??= (async () => {
    try {
      online(await getJson<MeOut>('/me', {quiet401: true}));
      const wasKept = fromKept !== null;
      fromKept = null;
      if (wasKept) {
        changed();
        refreshAll();
        void resyncPush().catch(() => {});
      }
      if (state !== 'in') await frameKnown();
      set('in');
      void keepCalendar();
    } catch (error) {
      if (!unreachable(error)) {
        fromKept = null;
        set('out');
      } else if (state !== 'in') {
        set(await launchFromKept() ? 'in' : 'unreachable');
      }
    } finally {
      checking = null;
    }
  })();
  return checking;
}

export const authStatus = () => getJson<AuthStatusOut>('/auth/status');

/** The card's line for a refusal: the server's own sentence, or that it can't be reached. */
export const failureLine = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong.');

async function enter() {
  online(await getJson<MeOut>('/me'));
  refreshAll();
  set('in');
  void keepCalendar();
}

/** The first sign-in: the setup token and a new password. Returns the recovery codes, shown once. */
export async function claim(setupToken: string, password: string): Promise<string[]> {
  const answer = await sendJson<RecoveryCodesOut>('POST', '/auth/claim', {setup_token: setupToken, password}, {quiet401: true});
  return answer.recovery_codes;
}

/**
 * Signs in with a recovery code when the password is lost: a new password replaces it, passkeys are
 * removed, and the codes are made again. Returns the new codes, shown once as the claim's are.
 */
export async function recover(recoveryCode: string, newPassword: string): Promise<string[]> {
  const answer = await sendJson<RecoveryCodesOut>('POST', '/auth/recover', {recovery_code: recoveryCode, new_password: newPassword}, {quiet401: true});
  return answer.recovery_codes;
}

/** After the claim's (or a recovery's) codes have been seen. */
export const continueIn = () => enter();

/** Signs in with the password; false when this Setpoint also needs a passkey (signInWithPasskey next). */
export async function signIn(password: string): Promise<boolean> {
  const answer = await sendJson<SignInOut>('POST', '/auth/sign-in', {password}, {quiet401: true});
  if (!answer.signed_in) return false;
  await enter();
  return true;
}

/**
 * Signs in with a passkey: alone, or after the password where Setpoint asks for both (the server
 * remembers the password step). The browser's own WebAuthn JSON forms carry the ceremony.
 */
export async function signInWithPasskey(): Promise<void> {
  const options = await sendJson<PublicKeyCredentialRequestOptionsJSON>('POST', '/auth/passkey/options', undefined, {quiet401: true});
  const credential = await navigator.credentials.get({publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options)}) as PublicKeyCredential | null;
  if (!credential) throw new Error('No passkey was used.');
  await sendJson('POST', '/auth/passkey/verify', {response: credential.toJSON()}, {quiet401: true});
  await enter();
}

/**
 * Empties the service worker's caches (sw.ts). Clear-Site-Data's "cache" isn't relied on for
 * them, and its "storage" would also remove the worker and this device's notifications.
 */
async function dropWorkerCaches(): Promise<void> {
  if (!('caches' in window)) return;
  try {
    await Promise.all((await caches.keys()).map(name => caches.delete(name)));
  } catch {
    // A browser that refuses storage here has none to clear.
  }
}

/**
 * Signs out, then asks the browser to clear what it kept (the email bodies) without waiting: a
 * browser can take seconds over that answer, and the sign-in card shows meanwhile.
 */
export async function signOut() {
  // This device stops getting notifications with it.
  const endpoint = await endPush();
  await sendJson('POST', '/auth/sign-out', endpoint ? {push_endpoint: endpoint} : undefined);
  discardQueue();
  clearCache();
  await Promise.all([dropWorkerCaches(), dropKept()]);
  signingOut = true;
  set('out');
  signingOut = false;
  void sendJson('POST', '/auth/clear-cache', undefined, {quiet401: true, keepalive: true}).catch(() => {});
}
