// A Google calendar's or event's colour on screen (DESIGN.md › Colour): Google's own shade, or the
// user's own hex, at Google's hue and chroma, with its lightness clamped to the theme's band as
// Todoist's colours are (`--ringMin`–`--ringMax`), so text and tints in it stay readable.
import type {CSSProperties} from 'react';
import {colourShade, googleColourLabel, isGoogleColour} from '@setpoint/shared';
import type {CalendarColour} from '@setpoint/shared';

/** The colour as a `--c` value. Without one (the calendar list not in yet), `fallback`. */
export const calendarColourVar = (colour: CalendarColour | null | undefined, fallback = 'var(--ink3)') =>
  (colour ? `oklch(from ${colourShade(colour)} clamp(var(--ringMin), l, var(--ringMax)) c h)` : fallback);

/** The `--c` a dot or bar reads its colour from. */
export const calendarDot = (colour: CalendarColour | null | undefined) => ({'--c': calendarColourVar(colour)}) as CSSProperties;

/** A colour as words: Google's name, or "Your colour" for one of the user's own. */
export const colourWords = (colour: CalendarColour) => (isGoogleColour(colour) ? googleColourLabel(colour) : 'Your colour');
