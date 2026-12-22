// The line over a page older than the server (app/ReleaseLine.tsx): the live stream's `ready` names
// the server's build, and a page of another says so until it's reloaded. The stream is faked at
// `EventSource`, the browser's boundary.
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {render} from 'vitest-browser-react';
import {startLive, stopLive} from '../../src/api/live.ts';
import {ReleaseRow} from '../../src/app/ReleaseLine.tsx';

class FakeStream extends EventTarget {
  static readonly CLOSED = 2;
  static opened: FakeStream[] = [];
  readyState = 1;
  onerror: (() => void) | null = null;
  constructor() {
    super();
    FakeStream.opened.push(this);
  }
  close() {
    this.readyState = FakeStream.CLOSED;
  }
  ready(build: string | null) {
    this.dispatchEvent(new MessageEvent('ready', {data: JSON.stringify({last_id: '1', build}), lastEventId: '1'}));
  }
}

const meta = document.createElement('meta');
meta.name = 'setpoint-build';

beforeEach(() => {
  meta.content = 'aaaa';
  document.head.append(meta);
  vi.stubGlobal('EventSource', FakeStream);
  vi.spyOn(window, 'fetch').mockImplementation(async () => new Response('{}', {headers: {'Content-Type': 'application/json'}}));
  startLive(() => {});
});

afterEach(() => {
  stopLive();
  meta.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  FakeStream.opened = [];
});

test('the server on another build, the page says so with Reload, and not once they match', async () => {
  const screen = await render(<ReleaseRow />);
  const line = screen.getByRole('status');
  FakeStream.opened[0]!.ready('aaaa');
  await expect.element(line).not.toBeInTheDocument();
  FakeStream.opened[0]!.ready('bbbb');
  await expect.element(line).toHaveTextContent('Setpoint updatedReload');
  await expect.element(screen.getByRole('button', {name: 'Setpoint updated, reload'})).toBeEnabled();
  // Rolled back to this page's build.
  FakeStream.opened[0]!.ready('aaaa');
  await expect.element(line).not.toBeInTheDocument();
});

test('a page with no build of its own (Vite) never says so', async () => {
  meta.content = '';
  const screen = await render(<><p>Setpoint</p><ReleaseRow /></>);
  FakeStream.opened[0]!.ready('bbbb');
  await expect.element(screen.getByText('Setpoint', {exact: true})).toBeInTheDocument();
  expect(screen.getByRole('status').query()).toBeNull();
});
