// The phone as a home screen app: Share on an attachment where the share sheet takes files
// (Attachments.tsx), and the Add to Home Screen tip in a Safari tab (HomeScreenTip.tsx). Safari's
// `navigator.standalone` and the share sheet are faked on the navigator; the server's bytes at `fetch`.
// Their look is by eye.
import type {AttachmentOut} from '@setpoint/shared';
import {afterEach, expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {Attachments} from '../../src/app/Attachments.tsx';
import {HomeScreenTip} from '../../src/app/HomeScreenTip.tsx';
import {ToastPill} from '../../src/app/ToastPill.tsx';
import {dismissToast} from '../../src/app/toast.ts';

const PDF: AttachmentOut = {id: 7, filename: 'Lease.pdf', mime_type: 'application/pdf', size_bytes: 1200, previewable: true};
const ZIP: AttachmentOut = {id: 8, filename: 'Photos.zip', mime_type: 'application/zip', size_bytes: 9000, previewable: false};

/** Sets a navigator property for the test; afterEach takes it away. */
const faked: string[] = [];
function fake(name: string, value: unknown) {
  Object.defineProperty(navigator, name, {value, configurable: true, writable: true});
  faked.push(name);
}

afterEach(async () => {
  for (const name of faked.splice(0)) delete (navigator as unknown as Record<string, unknown>)[name];
  vi.restoreAllMocks();
  dismissToast();
  localStorage.clear();
  await page.viewport(1280, 800);
});

const shareSheet = (answer: () => Promise<void>) => {
  const share = vi.fn((_: ShareData) => answer());
  fake('share', share);
  return share;
};

test.each([
  ['the phone, where files can be shared', 375, true, ['Share', 'Share']],
  ['the phone, where they can\'t', 375, false, ['Download', 'Download']],
  ['the desktop, where they can', 1280, true, ['Download', 'Download']],
])('on %s, each card offers Share or Download as it should', async (_, width, canShare, offered) => {
  await page.viewport(width, 812);
  fake('canShare', (data: ShareData) => canShare && Boolean(data.files?.length));
  const screen = await render(<Attachments messageId={3} files={[PDF, ZIP]} />);
  const saves = [...document.querySelectorAll('.attach')].map(card => card.querySelector('.dl')?.textContent);
  expect(saves).toEqual(offered);
  await screen.unmount();
});

test('Share fetches the file and hands it to the share sheet under its name; a cancelled sheet says nothing', async () => {
  await page.viewport(375, 812);
  fake('canShare', () => true);
  const fetched = vi.spyOn(window, 'fetch').mockImplementation(() => Promise.resolve(new Response('%PDF', {headers: {'Content-Type': 'application/pdf'}})));
  const share = shareSheet(() => Promise.reject(new DOMException('Share canceled', 'AbortError')));
  const screen = await render(<><Attachments messageId={3} files={[PDF]} /><ToastPill /></>);
  await userEvent.click(page.getByRole('button', {name: 'Share'}));
  await expect.poll(() => share.mock.calls.length).toBe(1);
  expect(fetched).toHaveBeenCalledWith('/api/mail/messages/3/attachments/7');
  const [file] = share.mock.calls[0]![0].files!;
  expect([file!.name, file!.type, await file!.text()]).toEqual(['Lease.pdf', 'application/pdf', '%PDF']);
  // The sheet's refusal has settled; nothing came of it.
  await share.mock.results[0]!.value.catch(() => {});
  expect(document.querySelector('.toast')).toBeNull();
  await screen.unmount();
});

test('a sheet iOS refuses after the fetch says to tap Share again, and the second tap shares without fetching again', async () => {
  await page.viewport(375, 812);
  fake('canShare', () => true);
  const fetched = vi.spyOn(window, 'fetch').mockImplementation(() => Promise.resolve(new Response('%PDF', {headers: {'Content-Type': 'application/pdf'}})));
  // A file of its own, so the last test's kept file isn't this one.
  const file = {...PDF, id: 9};
  let refuse = true;
  const share = shareSheet(() => (refuse ? Promise.reject(new DOMException('No activation', 'NotAllowedError')) : Promise.resolve()));
  const screen = await render(<><Attachments messageId={3} files={[file]} /><ToastPill /></>);
  await userEvent.click(page.getByRole('button', {name: 'Share'}));
  await expect.element(page.getByRole('status')).toHaveTextContent('Failed to share Lease.pdf, tap Share again');
  refuse = false;
  await userEvent.click(page.getByRole('button', {name: 'Share'}));
  await expect.poll(() => share.mock.calls.length).toBe(2);
  expect(fetched).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test.each([
  ['in a Safari tab on the phone', 375, false, true],
  ['in the installed app', 375, true, false],
  ['in another browser on the phone', 375, undefined, false],
  ['in a Safari tab on the desktop', 1280, false, false],
])('the Home Screen tip shows or not %s', async (_, width, standalone, shows) => {
  await page.viewport(width, 812);
  if (standalone !== undefined) fake('standalone', standalone);
  const screen = await render(<HomeScreenTip />);
  expect(document.querySelector('.home-tip') !== null).toBe(shows);
  await screen.unmount();
});

test('tapping the tip shows the steps, and Got it hides it for good on this device', async () => {
  await page.viewport(375, 812);
  fake('standalone', false);
  const first = await render(<HomeScreenTip />);
  await userEvent.click(page.getByRole('button', {name: 'Add Setpoint to your Home Screen'}));
  await expect.element(page.getByText('In Safari, tap Share, then Add to Home Screen. Setpoint then opens as an app.')).toBeVisible();
  await userEvent.click(page.getByRole('button', {name: 'Got it'}));
  expect(document.querySelector('.home-tip')).toBeNull();
  await first.unmount();
  const again = await render(<HomeScreenTip />);
  expect(document.querySelector('.home-tip')).toBeNull();
  await again.unmount();
});

test('its × hides it for good too', async () => {
  await page.viewport(375, 812);
  fake('standalone', false);
  const first = await render(<HomeScreenTip />);
  await userEvent.click(page.getByRole('button', {name: 'Dismiss'}));
  expect(document.querySelector('.home-tip')).toBeNull();
  await first.unmount();
  const again = await render(<HomeScreenTip />);
  expect(document.querySelector('.home-tip')).toBeNull();
  await again.unmount();
});
