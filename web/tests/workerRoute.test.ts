// The service worker's routes as a table: which requests go straight to the network, which through
// the worker, and which come from the app shell it keeps.
import {describe, expect, test} from 'vitest';
import {workerRoute} from '../src/logic/workerRoute.ts';
import type {WorkerRoute} from '../src/logic/workerRoute.ts';

describe('the service worker\'s route', () => {
  test.each<[string, string, boolean, WorkerRoute]>([
    // The reader's frame page goes through the worker, for its offline copy.
    ['/api/mail/messages/12/body', 'GET', true, 'worker'],
    ['/api/mail/messages/abc/body', 'GET', true, 'worker'],
    // The rest of the API, straight to the network.
    ['/api/mail/messages/12', 'GET', true, 'network'],
    ['/api/mail/messages/12/body/extra', 'GET', true, 'network'],
    ['/api/mail/messages/12/attachments/3', 'GET', true, 'network'],
    ['/api/events', 'GET', true, 'network'],
    ['/api/me', 'GET', true, 'network'],
    ['/api/auth/clear-cache', 'POST', true, 'network'],
    ['/api/ea/accounts/gmail/callback', 'GET', true, 'network'],
    ['/api', 'GET', true, 'network'],
    ['/health', 'GET', true, 'network'],
    ['/sw.js', 'GET', true, 'network'],
    // Anything but GET, and other origins.
    ['/inbox', 'POST', true, 'network'],
    ['/assets/index-1a2b3c.js', 'GET', false, 'network'],
    // The app shell.
    ['/', 'GET', true, 'shell'],
    ['/index.html', 'GET', true, 'shell'],
    ['/inbox/12', 'GET', true, 'shell'],
    ['/calendar/2026-10-07', 'GET', true, 'shell'],
    ['/apiary', 'GET', true, 'shell'],
    ['/assets/index-1a2b3c.js', 'GET', true, 'shell'],
    ['/manifest.webmanifest', 'GET', true, 'shell'],
    ['/icon-192.png', 'GET', true, 'shell'],
  ])('%s %s (same origin %s) is %s', (pathname, method, sameOrigin, route) => {
    expect(workerRoute({pathname, method, sameOrigin})).toBe(route);
  });
});
