// The app icon's number (app/appBadge.ts): signed in, it's the mail counts' Unread from their first
// answer and every change after, cleared at 0; signing out clears it. A browser without the Badging
// API, or one that refuses it, shows nothing and nothing breaks. The server is faked at `fetch`, and
// the Badging API at `navigator`, the browser's boundary.
import type {MailCountsOut} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {render} from 'vitest-browser-react';
import {clearCache, setCached} from '../../src/api/client.ts';
import {COUNTS_PATH} from '../../src/api/mail.ts';
import {useAppBadge} from '../../src/app/appBadge.ts';

type Auth = Parameters<typeof useAppBadge>[0];

function Probe({auth}: {auth: Auth}) {
  useAppBadge(auth);
  return <p>Setpoint</p>;
}

const counts = (unread: number): MailCountsOut => ({attention: 0, unread, unread_fyi: 0, accounts: []});

let calls: (number | 'clear')[] = [];
const restore: (() => void)[] = [];

/** Puts `value` on `navigator` for this test. */
function onNavigator(name: string, value: unknown) {
  const own = Object.getOwnPropertyDescriptor(navigator, name);
  Object.defineProperty(navigator, name, {value, configurable: true, writable: true});
  restore.push(() => own ? Object.defineProperty(navigator, name, own) : Reflect.deleteProperty(navigator, name));
}

function badging({refuse = false} = {}) {
  onNavigator('setAppBadge', async (count: number) => {
    calls.push(count);
    if (refuse) throw new DOMException('Not allowed', 'NotAllowedError');
  });
  onNavigator('clearAppBadge', async () => {
    calls.push('clear');
  });
}

beforeEach(() => {
  vi.spyOn(window, 'fetch').mockImplementation(async () => new Response(JSON.stringify(counts(3)), {headers: {'Content-Type': 'application/json'}}));
});

afterEach(() => {
  vi.restoreAllMocks();
  clearCache();
  restore.splice(0).reverse().forEach(undo => undo());
  calls = [];
});

test('signed in, the icon shows the Unread from the counts\' answer and follows each change, clearing at 0', async () => {
  badging();
  await render(<Probe auth="in" />);
  await expect.poll(() => calls).toEqual([3]);
  setCached(COUNTS_PATH, counts(5));
  await expect.poll(() => calls).toEqual([3, 5]);
  setCached(COUNTS_PATH, counts(0));
  await expect.poll(() => calls).toEqual([3, 5, 'clear']);
});

test('coming back to Setpoint sets the icon again, as a push may have changed it while the count here stayed', async () => {
  badging();
  await render(<Probe auth="in" />);
  await expect.poll(() => calls).toEqual([3]);
  document.dispatchEvent(new Event('visibilitychange'));
  await expect.poll(() => calls).toEqual([3, 3]);
});

test('signing out clears the icon, and signed out nothing loads the counts', async () => {
  badging();
  const shown = await render(<Probe auth="in" />);
  await expect.poll(() => calls).toEqual([3]);
  await shown.rerender(<Probe auth="out" />);
  await expect.poll(() => calls).toEqual([3, 'clear']);
  const loads = vi.mocked(window.fetch).mock.calls.length;
  setCached(COUNTS_PATH, counts(7));
  await shown.rerender(<Probe auth="out" />);
  expect(vi.mocked(window.fetch).mock.calls.length).toBe(loads);
  expect(calls).toEqual([3, 'clear']);
});

test('a browser that refuses the badge, or has no Badging API, still shows the app', async () => {
  badging({refuse: true});
  const refused = await render(<Probe auth="in" />);
  await expect.poll(() => calls).toEqual([3]);
  await expect.element(refused.getByText('Setpoint')).toBeVisible();
  await refused.unmount();
  restore.splice(0).reverse().forEach(undo => undo());
  onNavigator('setAppBadge', undefined);
  onNavigator('clearAppBadge', undefined);
  clearCache();
  const without = await render(<Probe auth="in" />);
  await expect.element(without.getByText('Setpoint')).toBeVisible();
});
