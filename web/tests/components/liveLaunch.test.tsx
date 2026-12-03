// A launch drawn from kept answers (api/live.ts): Setpoint didn't answer the launch's first ask, so
// the app is offline from the start and changes are refused. With the browser's network up, that
// may be one lost connection (a phone just woken), so the pill waits the 2 s grace as any drop
// does, and never shows if the stream comes up inside it. With the browser's network down, the
// pill shows at once. The stream is faked at `EventSource` and the network's state at `navigator`.
import {OFFLINE_GRACE_MS} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {render} from 'vitest-browser-react';
import {startLive, stopLive, useOfflineSince, writesRefused} from '../../src/api/live.ts';

class FakeStream extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static opened: FakeStream[] = [];
  readyState = FakeStream.CONNECTING;
  onerror: (() => void) | null = null;
  constructor() {
    super();
    FakeStream.opened.push(this);
  }
  close() {
    this.readyState = FakeStream.CLOSED;
  }
  ready() {
    this.readyState = FakeStream.OPEN;
    this.dispatchEvent(new MessageEvent('ready', {data: '{}', lastEventId: '1'}));
  }
}

const latest = () => FakeStream.opened[FakeStream.opened.length - 1]!;
const LAST_SEEN = Date.parse('2026-10-07T16:12:00Z');

function Probe() {
  const since = useOfflineSince();
  return <p data-pill={since === null ? 'none' : String(since)}>Setpoint</p>;
}
const pill = () => document.querySelector('[data-pill]')?.getAttribute('data-pill');

const network = (online: boolean) => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeStream);
  vi.spyOn(window, 'fetch').mockImplementation(async () => new Response('{}', {headers: {'Content-Type': 'application/json'}}));
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
});

afterEach(() => {
  stopLive();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  FakeStream.opened = [];
});

test('the browser\'s network up, a launch from kept answers refuses changes at once and shows no pill if the stream is up inside the grace', async () => {
  network(true);
  await render(<Probe />);
  startLive(() => {}, LAST_SEEN);
  expect(writesRefused()).toBe(true);
  await expect.poll(pill).toBe('none');
  vi.advanceTimersByTime(OFFLINE_GRACE_MS - 1);
  latest().ready();
  vi.advanceTimersByTime(OFFLINE_GRACE_MS);
  await expect.poll(writesRefused).toBe(false);
  expect(pill()).toBe('none');
});

test('still unreachable after the grace, the pill says when Setpoint last answered', async () => {
  network(true);
  await render(<Probe />);
  startLive(() => {}, LAST_SEEN);
  vi.advanceTimersByTime(OFFLINE_GRACE_MS);
  await expect.poll(pill).toBe(String(LAST_SEEN));
});

test('the browser\'s network down, the pill shows at once', async () => {
  network(false);
  await render(<Probe />);
  startLive(() => {}, LAST_SEEN);
  await expect.poll(pill).toBe(String(LAST_SEEN));
});
