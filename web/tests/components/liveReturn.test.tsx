// Coming back to Setpoint (api/live.ts): a page put in the background (the phone's home-screen app
// suspended, a tab left) may find its live stream dropped when it's shown again. It opens a fresh
// stream at once, not at the browser's next try, and the 2 s grace counts from the return, so the
// pill shows only if Setpoint still can't be reached then. The stream is faked at `EventSource`
// and the page's hiding at `document.visibilityState`, the browser's boundary.
import {STREAM_RETRY_MS} from '@setpoint/shared';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {render} from 'vitest-browser-react';
import {OFFLINE_GRACE_MS, startLive, stopLive, useOfflineSince, writesRefused} from '../../src/api/live.ts';

class FakeStream extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static opened: FakeStream[] = [];
  readyState = FakeStream.CONNECTING;
  onerror: (() => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    super();
    this.url = url;
    FakeStream.opened.push(this);
  }
  close() {
    this.readyState = FakeStream.CLOSED;
  }
  /** The server's `ready`: the stream is up. */
  ready() {
    this.readyState = FakeStream.OPEN;
    this.dispatchEvent(new MessageEvent('ready', {data: '{}', lastEventId: '1'}));
  }
  /** The connection lost: the browser will try again by itself, after the server's `retry`. */
  drop() {
    this.readyState = FakeStream.CONNECTING;
    this.onerror?.();
  }
}

const latest = () => FakeStream.opened[FakeStream.opened.length - 1]!;

function show(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', {value: state, configurable: true});
  document.dispatchEvent(new Event('visibilitychange'));
}

function Probe() {
  const since = useOfflineSince();
  return <p data-pill={since === null ? 'none' : 'offline'}>Setpoint</p>;
}
const pill = () => document.querySelector('[data-pill]')?.getAttribute('data-pill');

beforeEach(() => {
  vi.stubGlobal('EventSource', FakeStream);
  vi.spyOn(window, 'fetch').mockImplementation(async () => new Response('{}', {headers: {'Content-Type': 'application/json'}}));
  vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout']});
  startLive(() => {});
  latest().ready();
});

afterEach(() => {
  stopLive();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, 'visibilityState');
  FakeStream.opened = [];
});

test('shown again, the page opens a fresh stream at once, from the last event it had', () => {
  const first = latest();
  show('hidden');
  expect(FakeStream.opened).toHaveLength(1);
  show('visible');
  expect(FakeStream.opened).toHaveLength(2);
  expect(first.readyState).toBe(FakeStream.CLOSED);
  expect(latest().url).toBe('/api/events?last_event_id=1');
});

test('a stream dropped while the page was hidden shows no pill on the return, and none once the fresh stream is up', async () => {
  await render(<Probe />);
  show('hidden');
  latest().drop();
  // Hidden for ten minutes, however the browser ran its timers meanwhile.
  vi.advanceTimersByTime(600_000);
  show('visible');
  await expect.poll(pill).toBe('none');
  vi.advanceTimersByTime(OFFLINE_GRACE_MS - 1);
  latest().ready();
  vi.advanceTimersByTime(OFFLINE_GRACE_MS);
  await expect.poll(writesRefused).toBe(false);
  expect(pill()).toBe('none');
});

test('a fresh stream that fails before it\'s up is tried again by the page after 1 s, inside the grace, and shows no pill', async () => {
  await render(<Probe />);
  show('hidden');
  show('visible');
  const failed = latest();
  failed.drop();
  expect(FakeStream.opened).toHaveLength(2);
  vi.advanceTimersByTime(STREAM_RETRY_MS);
  expect(FakeStream.opened).toHaveLength(3);
  expect(failed.readyState).toBe(FakeStream.CLOSED);
  latest().ready();
  vi.advanceTimersByTime(OFFLINE_GRACE_MS);
  await expect.poll(writesRefused).toBe(false);
  expect(pill()).toBe('none');
});

test('still unreachable 2 s after the return, the pill shows', async () => {
  await render(<Probe />);
  show('hidden');
  latest().drop();
  vi.advanceTimersByTime(600_000);
  show('visible');
  latest().drop();
  vi.advanceTimersByTime(OFFLINE_GRACE_MS);
  await expect.poll(pill).toBe('offline');
});
