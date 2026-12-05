// Colour's swatches (DetailContent.tsx ColourPanel): the calendar's own colour first, then the
// colours an event on it can take, as the server lists them (all 24 where Google shares its event
// labels, the eleven where it doesn't). An event in a colour its calendar no longer offers (moved
// there, or a label since deleted) shows that colour after them, ticked. A selection's take the
// colours it is given, nothing ticked.
import {EVENT_COLOR_ID_COLOURS, EVENT_COLOUR_ORDER, googleColourLabel} from '@setpoint/shared';
import type {CalendarColour, CalendarOut} from '@setpoint/shared';
import {expect, test, vi} from 'vitest';
import {page, userEvent} from 'vitest/browser';
import {render} from 'vitest-browser-react';
import '../../src/app/calendar/detail/detail.css';
import {ColourPanel} from '../../src/app/calendar/detail/DetailContent.tsx';

const calendar = (colours: CalendarColour[]): CalendarOut => ({id: 1, provider: 'google', account_id: 1, name: 'Personal', colour: 'blueberry', position: 0, visible: true, listed: true, writable: true, event_colours: colours, command: null});
const radios = () => [...document.querySelectorAll('.fd-swatches [role="radio"]')].map(radio => [radio.getAttribute('aria-label'), radio.getAttribute('aria-checked')]);

test.each([
  ['its event labels', [...EVENT_COLOUR_ORDER]],
  ['the eleven, without them', [...EVENT_COLOR_ID_COLOURS]],
] as [string, CalendarColour[]][])('a calendar offering %s: its own colour, then those', async (_, colours) => {
  const screen = await render(<ColourPanel item={{colour: null}} calendar={calendar(colours)} onPick={() => {}} />);
  expect(radios()).toEqual([['Personal\'s colour', 'true'], ...colours.map(colour => [googleColourLabel(colour as never), 'false'])]);
  await screen.unmount();
});

test('an event in a colour the calendar doesn\'t offer shows it after them, ticked; a pick sends the colour', async () => {
  const picked = vi.fn();
  const screen = await render(<ColourPanel item={{colour: '#1f6e8c'}} calendar={calendar(['tomato', 'basil'])} onPick={picked} />);
  expect(radios()).toEqual([['Personal\'s colour', 'false'], ['Tomato', 'false'], ['Basil', 'false'], ['Your colour', 'true']]);
  await userEvent.click(page.getByRole('radio', {name: 'Basil'}));
  expect(picked).toHaveBeenCalledWith('basil');
  await screen.unmount();
});

test('a selection\'s: the colours given, nothing ticked', async () => {
  const screen = await render(<ColourPanel item={null} calendar={undefined} colours={['tomato', 'cocoa']} onPick={() => {}} />);
  expect(radios()).toEqual([['Each one\'s calendar\'s colour', 'false'], ['Tomato', 'false'], ['Cocoa', 'false']]);
  await screen.unmount();
});
