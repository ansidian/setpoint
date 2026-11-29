// Settings › Mail's After sorting form (Mail.tsx › AfterRuleForm): Add starting at Noise marking
// read, the kind only for FYI ("Any kind" first), what Add and Save send, a rule that does nothing
// refused in place, and Esc leaving it. The rows and the server's answer are settings.spec.ts's.
import type {AfterRuleOut} from '@setpoint/shared';
import {expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import '../../src/app/settings/settings.css';
import type {AfterRuleFields} from '../../src/app/settings/Mail.tsx';
import {AfterRuleForm} from '../../src/app/settings/Mail.tsx';

async function form(rule?: AfterRuleOut) {
  const save = vi.fn((_fields: AfterRuleFields) => Promise.resolve(true));
  const onDone = vi.fn();
  await render(<div className="settings"><div className="set-group"><AfterRuleForm rule={rule} save={save} onDone={onDone} /></div></div>);
  return {save, onDone};
}

const choose = async (menu: string, item: string) => {
  await page.getByRole('button', {name: menu, exact: true}).click();
  await page.getByRole('menuitemradio', {name: item, exact: true}).click();
};

test('Add starts at Noise, marking read, with no kind; Add sends just that, then closes', async () => {
  const {save, onDone} = await form();
  await expect.element(page.getByRole('button', {name: 'Lane'})).toHaveTextContent('Noise');
  await expect.element(page.getByRole('button', {name: 'Kind'})).not.toBeInTheDocument();
  await expect.element(page.getByRole('switch', {name: 'Mark read'})).toHaveAttribute('aria-checked', 'true');
  await expect.element(page.getByRole('radio', {name: 'Never'})).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', {name: 'Add', exact: true}).click();
  expect(save).toHaveBeenCalledWith({lane: 'noise', kind: null, mark_read: true, trash: 'never'});
  await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
});

test('FYI offers its kinds, Any kind first; one kind and a trash are sent, and Any kind sends none', async () => {
  const {save} = await form();
  await choose('Lane', 'FYI');
  await expect.element(page.getByRole('button', {name: 'Kind'})).toHaveTextContent('Any kind');
  await page.getByRole('button', {name: 'Kind'}).click();
  await expect.element(page.getByRole('menuitemradio').first()).toHaveTextContent('Any kind');
  await page.getByRole('menuitemradio', {name: 'Updates'}).click();
  await page.getByRole('switch', {name: 'Mark read'}).click();
  await page.getByRole('radio', {name: '1 week'}).click();
  await page.getByRole('button', {name: 'Add', exact: true}).click();
  expect(save).toHaveBeenLastCalledWith({lane: 'fyi', kind: 'updates', mark_read: false, trash: '1w'});
  await choose('Kind', 'Any kind');
  await page.getByRole('button', {name: 'Add', exact: true}).click();
  expect(save).toHaveBeenLastCalledWith({lane: 'fyi', kind: null, mark_read: false, trash: '1w'});
});

test('back to Noise drops the kind it had', async () => {
  const {save} = await form();
  await choose('Lane', 'FYI');
  await choose('Kind', 'Money');
  await choose('Lane', 'Noise');
  await expect.element(page.getByRole('button', {name: 'Kind'})).not.toBeInTheDocument();
  await page.getByRole('button', {name: 'Add', exact: true}).click();
  expect(save).toHaveBeenCalledWith({lane: 'noise', kind: null, mark_read: true, trash: 'never'});
});

test('a rule that does nothing says so and isn\'t sent', async () => {
  const {save, onDone} = await form();
  await page.getByRole('switch', {name: 'Mark read'}).click();
  await page.getByRole('button', {name: 'Add', exact: true}).click();
  await expect.element(page.getByRole('alert')).toHaveTextContent('Mark read, or pick when to trash.');
  expect(save).not.toHaveBeenCalled();
  expect(onDone).not.toHaveBeenCalled();
});

test('Edit opens filled in from the rule with Save; Esc leaves it as it was', async () => {
  const {save, onDone} = await form({id: 3, lane: 'fyi', kind: 'career', enabled: true, mark_read: false, trash: '1d', created_at: '2026-10-01T00:00:00Z', matches_this_month: 2});
  await expect.element(page.getByRole('button', {name: 'Lane'})).toHaveTextContent('FYI');
  await expect.element(page.getByRole('button', {name: 'Kind'})).toHaveTextContent('Career');
  await expect.element(page.getByRole('switch', {name: 'Mark read'})).toHaveAttribute('aria-checked', 'false');
  await expect.element(page.getByRole('radio', {name: '1 day'})).toHaveAttribute('aria-checked', 'true');
  await expect.element(page.getByRole('button', {name: 'Save'})).toBeInTheDocument();
  await userEvent.keyboard('{Escape}');
  expect(onDone).toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});
