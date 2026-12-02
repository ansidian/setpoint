// The phone's toast (ToastPill.tsx below 640 px) at 375 × 812. A line naming a long item stays inside
// the screen, its title giving way, and its Undo stays whole and uncovered. A finger swipes it away as
// the desktop's pointer does, and a tap on Undo stays a tap. Its look is by eye.
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {page} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import {ToastPill} from '../../src/app/ToastPill.tsx';
import {dismissToast, showToast} from '../../src/app/toast.ts';

const toast = page.getByRole('status');

beforeEach(async () => {
  await page.viewport(375, 812);
  // The main area the app draws it over: the screen's width, the toast placed in it.
  await render(<div style={{position: 'relative', width: '100vw', height: '100vh'}}><ToastPill /></div>);
});

afterEach(() => dismissToast());

/** Whether a box lies wholly inside the screen. */
const onScreen = (box: DOMRect) => box.left >= 0 && box.top >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight;

test.each([
  ['a long title', 'Created Sign the lease renewal at the Parkside Apartments leasing office before the end of the month'],
  ['a long word', 'Saved Supercalifragilisticexpialidocious-and-then-some-more-letters-than-fit'],
])('with %s it fits the screen, and its Undo is whole and uncovered', async (_, line) => {
  showToast(line, {label: 'Undo', run: () => {}});
  const undo = page.getByRole('button', {name: 'Undo'});
  await expect.element(undo).toBeVisible();
  expect(onScreen(toast.element().getBoundingClientRect())).toBe(true);
  const box = undo.element().getBoundingClientRect();
  expect(onScreen(box)).toBe(true);
  // Undo's corners and middle are its own, not the line's or anything over it.
  const inset = 2;
  const points: [number, number][] = [[box.left + inset, box.top + inset], [box.right - inset, box.bottom - inset], [box.left + box.width / 2, box.top + box.height / 2]];
  for (const [x, y] of points) {
    expect(undo.element().contains(document.elementFromPoint(x, y))).toBe(true);
  }
});

test.each([
  ['a long reason', 'Failed to save Sign the lease renewal at the Parkside Apartments, Todoist is down (503) as of 7:26 PM'],
  ['a long word', 'Failed to save Supercalifragilisticexpialidocious-and-then-some-more-letters-than-fit'],
])('a failure with %s wraps inside the screen', async (_, line) => {
  showToast(line, null, 'failed');
  await expect.element(toast).toBeVisible();
  expect(onScreen(toast.element().getBoundingClientRect())).toBe(true);
});

/**
 * A finger on `from` (the pill, or its Undo), carried `by` px across and lifted, then the click a
 * lift ends in, which a swipe's own handling takes.
 */
function swipe(by: number, from: Element = toast.element()) {
  const {x, y, width, height} = from.getBoundingClientRect();
  const at = {clientX: x + width / 2, clientY: y + height / 2, pointerId: 2, pointerType: 'touch', isPrimary: true, button: 0, bubbles: true};
  from.dispatchEvent(new PointerEvent('pointerdown', at));
  if (by) document.dispatchEvent(new PointerEvent('pointermove', {...at, clientX: at.clientX + by}));
  document.dispatchEvent(new PointerEvent('pointerup', {...at, clientX: at.clientX + by}));
  from.dispatchEvent(new MouseEvent('click', at));
}

test('a finger swiped either way past its distance takes it away, its Undo unrun; swiped short it stays', async () => {
  const run = vi.fn();
  for (const by of [150, -150]) {
    showToast('Completed Car Wash', {label: 'Undo', run}, 'done');
    await expect.element(toast).toBeVisible();
    swipe(by);
    await expect.element(toast).not.toBeInTheDocument();
  }
  showToast('Completed Car Wash', {label: 'Undo', run}, 'done');
  await expect.element(toast).toBeVisible();
  swipe(30);
  await expect.element(toast).not.toHaveClass('leaving');
  expect(run).not.toHaveBeenCalled();
});

test('a tap on its Undo, the finger still, runs it once', async () => {
  const run = vi.fn();
  showToast('Completed Car Wash', {label: 'Undo', run}, 'done');
  const undo = page.getByRole('button', {name: 'Undo'});
  await expect.element(undo).toBeVisible();
  swipe(0, undo.element());
  expect(run).toHaveBeenCalledOnce();
  await expect.element(toast).not.toBeInTheDocument();
});
