// Web Push on this device as tables: the label a device is listed by, and what Settings ›
// Notifications says and offers for this device.
import {describe, expect, test} from 'vitest';
import {deviceLabel, pushState, pushStateText} from '../src/logic/push.ts';
import type {PushPlace, PushState} from '../src/logic/push.ts';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15';
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const MAC_FIREFOX = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15.7; rv:145.0) Gecko/20100101 Firefox/145.0';
const WINDOWS_EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/142.0.0.0 Mobile/15E148 Safari/604.1';

describe('a device\'s label', () => {
  test.each<[string, number, string]>([
    [IPHONE, 5, 'iPhone · Safari'],
    [IPHONE_CHROME, 5, 'iPhone · Chrome'],
    [IPAD_DESKTOP, 5, 'iPad · Safari'],
    [IPAD_DESKTOP, 0, 'Mac · Safari'],
    [MAC_CHROME, 0, 'Mac · Chrome'],
    [MAC_FIREFOX, 0, 'Mac · Firefox'],
    [WINDOWS_EDGE, 0, 'Windows · Edge'],
    [ANDROID, 5, 'Android · Chrome'],
    ['Mozilla/5.0', 0, 'Browser'],
  ])('%s with %i touch points is %s', (userAgent, maxTouchPoints, label) => {
    expect(deviceLabel({userAgent, maxTouchPoints})).toBe(label);
  });
});

describe('this device', () => {
  const place = (fields: Partial<PushPlace>): PushPlace => ({userAgent: MAC_CHROME, maxTouchPoints: 0, standalone: false, hasPush: true, permission: 'default', subscribed: false, ...fields});
  test.each<[string, Partial<PushPlace>, PushState, string]>([
    ['a desktop browser not asked yet', {}, 'allow', 'Off'],
    ['a desktop browser subscribed', {permission: 'granted', subscribed: true}, 'on', 'On'],
    ['a desktop browser allowed but not subscribed', {permission: 'granted'}, 'allow', 'Off'],
    ['a desktop browser that said no', {permission: 'denied'}, 'denied', 'Turned off in this browser’s site settings'],
    ['a browser with no push', {hasPush: false, permission: null}, 'unsupported', 'This browser can’t get notifications'],
    ['an iPhone\'s Safari tab', {userAgent: IPHONE, maxTouchPoints: 5, hasPush: false, permission: null}, 'install', 'Add Setpoint to your Home Screen to get notifications: Share › Add to Home Screen.'],
    ['an iPad\'s Safari tab, asking for desktop pages', {userAgent: IPAD_DESKTOP, maxTouchPoints: 5}, 'install', 'Add Setpoint to your Home Screen to get notifications: Share › Add to Home Screen.'],
    ['the installed iPhone app, not asked yet', {userAgent: IPHONE, maxTouchPoints: 5, standalone: true}, 'allow', 'Off'],
    ['the installed iPhone app, subscribed', {userAgent: IPHONE, maxTouchPoints: 5, standalone: true, permission: 'granted', subscribed: true}, 'on', 'On'],
    ['the installed iPhone app that said no', {userAgent: IPHONE, maxTouchPoints: 5, standalone: true, permission: 'denied'}, 'denied', 'Turned off in iOS Settings › Notifications › Setpoint'],
  ])('%s', (_, fields, state, text) => {
    const here = place(fields);
    expect(pushState(here)).toBe(state);
    expect(pushStateText(pushState(here), here)).toBe(text);
  });
});
