// The mark that Setpoint will send a push for an item (PushDot.tsx). A chip ends in its dot, after a
// title that shortens first and is never covered by it, and a chip too narrow for both leaves the dot
// out. The detail has the bell right after when, its tip saying what will come. With no push, neither.
import type {CalendarOut, ItemOut} from '@setpoint/shared';
import {SEED_TIME_ZONE} from '@setpoint/shared';
import {expect, test} from 'vitest';
import {page} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import '../../src/app/calendar/calendar.css';
import '../../src/app/calendar/detail/detail.css';
import {Chip} from '../../src/app/calendar/Chip.tsx';
import {DetailContent} from '../../src/app/calendar/detail/DetailContent.tsx';

const CALENDAR: CalendarOut = {id: 2, provider: 'google', account_id: 1, name: 'Personal', colour: 'cool', position: 0, visible: true, listed: true, writable: true, command: null};
const TODOIST: CalendarOut = {id: 4, provider: 'todoist', account_id: null, name: 'Todoist', colour: null, position: 4, visible: true, listed: true, writable: true, command: null};
const START = '2026-10-07T21:30:00.000Z';
const PUSH = {reminders: [{at: '2026-10-07T21:00:00.000Z', minutes: 30}], time_to_leave: true};

function item(fields: Partial<ItemOut> = {}): ItemOut {
  return {
    key: '2', id: 2, calendar_id: 2, kind: 'event', title: 'Dentist appointment at Smile Dental', time_zone: SEED_TIME_ZONE, recurring: false, recurrence: null, occurrence_start: null,
    place: 'Smile Dental', address: '1420 Elm St', attendees: [], reminders: [30], leave_reminder: true, project: null, done: false, done_at: null, can_reopen: false, command: null,
    all_day: false, starts_at: START, ends_at: '2026-10-07T22:30:00.000Z', start_date: null, end_date: null, due_date: null, due_at: null,
    read_only: false, birthday: false, due_string: null, time_to_leave: null, push: PUSH, colour: null, labels: [], repeat: null, link: null, transparency: 'opaque', description: null, subtasks: [], parent_id: null, ...fields,
  };
}

const task = (fields: Partial<ItemOut> = {}) => item({
  key: '7', id: 7, calendar_id: 4, kind: 'task', title: 'Renew the car registration online', place: null, address: null, reminders: [], leave_reminder: false, project: 'Home',
  all_day: true, starts_at: null, ends_at: null, due_date: '2026-10-07', transparency: null, push: {reminders: [{at: '2026-10-07T16:00:00.000Z', minutes: 0}], time_to_leave: false}, ...fields,
});

async function chip(shown: ItemOut, width: number) {
  await render(<div style={{width, display: 'flex', flexDirection: 'column'}}>
    <Chip item={shown} calendar={shown.kind === 'task' ? TODOIST : CALENDAR} selected={false} now={Date.parse('2026-10-07T16:00:00.000Z')} timeZone={SEED_TIME_ZONE} onSelect={() => {}} />
  </div>);
  await expect.poll(() => document.querySelector('.ev, .tk')?.textContent).toContain(shown.title);
  const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect() ?? null;
  return {chip: box('.ev, .tk')!, title: box('.pushed-tx'), dot: box('.push-dot'), pushed: box('.pushed')};
}

test.each([['an event', item()], ['a task', task()]])('%s that will push ends in its dot, after its title and inside the chip', async (_, shown) => {
  const {chip: box, title, dot} = await chip(shown, 160);
  expect(dot).not.toBeNull();
  // The title gives way to the dot: it ends before the dot starts, and the dot is on the chip's line.
  expect(title!.right).toBeLessThanOrEqual(dot!.left);
  expect(dot!.right).toBeLessThanOrEqual(box.right);
  expect(dot!.top).toBeGreaterThanOrEqual(box.top);
  expect(dot!.bottom).toBeLessThanOrEqual(box.bottom);
});

test.each([['an event', item()], ['a task', task()]])('%s too narrow for its title and the dot leaves the dot out', async (_, shown) => {
  const {pushed, dot} = await chip(shown, shown.kind === 'task' ? 44 : 60);
  // It wraps below the line the chip shows.
  expect(dot!.top).toBeGreaterThanOrEqual(pushed!.bottom);
});

test.each([['an event', item({push: null})], ['a task', task({push: null})]])('%s with no push has no dot', async (_, shown) => {
  await chip(shown, 160);
  expect(document.querySelector('.push-dot')).toBeNull();
});

async function detail(shown: ItemOut) {
  await render(
    <div className="fd" role="dialog" aria-label={shown.title} style={{position: 'relative'}}>
      <div className="card float"><div className="fd-body"><div className="fd-layer in">
        <DetailContent target={{item: shown, date: '2026-10-07', calendar: CALENDAR}} timeZone={SEED_TIME_ZONE} onClose={() => {}} onEdit={() => {}} />
      </div></div></div>
    </div>,
  );
  await expect.element(page.getByText('Wed, Oct 7', {exact: false})).toBeVisible();
}

test('the detail\'s bell comes right after when, its tip saying what will come', async () => {
  await detail(item());
  const bell = page.getByRole('img', {name: 'Reminder 30 min before · Time to Leave'});
  await expect.element(bell).toBeVisible();
  await expect.element(bell).toHaveAttribute('data-tip', 'Reminder 30 min before · Time to Leave');
  expect(document.querySelector('.fd-when')!.lastElementChild!.classList.contains('fd-push')).toBe(true);
});

test('with no push, the detail has no bell', async () => {
  await detail(item({push: null}));
  expect(document.querySelector('.fd-push')).toBeNull();
});
