// Google Calendar's colours between its API and Setpoint (DESIGN.md › Colour). The API names a
// colour by colorId and an older palette of hexes. Google's app draws each as a named shade, and
// Setpoint keeps that name (shared GOOGLE_COLOURS).
import {EVENT_COLOR_ID_COLOURS, EVENT_COLOUR_ORDER, GOOGLE_COLOURS, GOOGLE_COLOUR_NAMES} from '@setpoint/shared';
import type {CalendarColour, GoogleColour} from '@setpoint/shared';

const linear = (channel: number) => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/** A `#rrggbb` colour in OKLab: lightness and its two opponent axes. */
function oklab(hex: string): {l: number; a: number; b: number} | null {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!match) return null;
  const [r, g, b] = [match[1]!, match[2]!, match[3]!].map(part => linear(parseInt(part, 16))) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

/** Text on a colour in Google's app: black on a light one, white on a dark one. */
export const foregroundFor = (hex: string) => ((oklab(hex)?.l ?? 1) > 0.6 ? '#000000' : '#ffffff');

/**
 * Google's calendar colours by the API's colorId, with the hex `colors.get` gives each (its
 * calendar palette). Read on the real API: colorId 16 (#4986e7) is the app's Blueberry, 21
 * (#cca6ac) its Radicchio.
 */
export const CALENDAR_COLOR_IDS: Record<GoogleColour, {id: string; hex: string}> = {
  cocoa: {id: '1', hex: '#ac725e'}, flamingo: {id: '2', hex: '#d06b64'}, tomato: {id: '3', hex: '#f83a22'}, tangerine: {id: '4', hex: '#fa573c'},
  pumpkin: {id: '5', hex: '#ff7537'}, mango: {id: '6', hex: '#ffad46'}, eucalyptus: {id: '7', hex: '#42d692'}, basil: {id: '8', hex: '#16a765'},
  pistachio: {id: '9', hex: '#7bd148'}, avocado: {id: '10', hex: '#b3dc6c'}, citron: {id: '11', hex: '#fbe983'}, banana: {id: '12', hex: '#fad165'},
  sage: {id: '13', hex: '#92e1c0'}, peacock: {id: '14', hex: '#9fe1e7'}, cobalt: {id: '15', hex: '#9fc6e7'}, blueberry: {id: '16', hex: '#4986e7'},
  lavender: {id: '17', hex: '#9a9cff'}, wisteria: {id: '18', hex: '#b99aff'}, graphite: {id: '19', hex: '#c2c2c2'}, birch: {id: '20', hex: '#cabdbf'},
  radicchio: {id: '21', hex: '#cca6ac'}, cherry_blossom: {id: '22', hex: '#f691b2'}, grape: {id: '23', hex: '#cd74e6'}, amethyst: {id: '24', hex: '#a47ae2'},
};
const CALENDAR_BY_HEX = new Map(GOOGLE_COLOUR_NAMES.map(name => [CALENDAR_COLOR_IDS[name].hex, name]));

/**
 * What earlier builds wrote as a calendar's colour at Google: each identity swatch's Night token in
 * sRGB, and three written before those moved. Google's app draws them as colours of the user's own.
 * A calendar still carrying one reads as the nearest of Google's and is written back once.
 */
export const WRITTEN_BEFORE: ReadonlySet<string> = new Set([
  '#a3a4a8', '#8b8d92', '#71c9fa', '#f5ab77', '#ff865b', '#73d4ac', '#7cd591', '#f7cd3a', '#fd736d', '#c8aefa', '#74e9d6', '#707277', '#7d7f84', '#57d4d4',
]);

/** The Google colour nearest a hex by hue and chroma (lightness aside, as Setpoint sets it per theme). */
export function nearestGoogleColour(hex: string): GoogleColour {
  const colour = oklab(hex);
  if (!colour) return 'graphite';
  let best: GoogleColour = 'graphite';
  let bestDistance = Infinity;
  for (const name of GOOGLE_COLOUR_NAMES) {
    const shade = oklab(GOOGLE_COLOURS[name])!;
    const distance = Math.hypot(colour.a - shade.a, colour.b - shade.b);
    if (distance < bestDistance) [best, bestDistance] = [name, distance];
  }
  return best;
}

/**
 * A calendar list entry's colour. One of Google's palette hexes is that colour. One Setpoint wrote
 * before is the nearest of Google's, to be written back (`rewrite`). Any other hex is the user's
 * own, kept as it is.
 */
export function calendarColourOf(entry: {colorId?: string | null; backgroundColor?: string | null}): {colour: CalendarColour; rewrite: boolean} {
  const hex = entry.backgroundColor?.trim().toLowerCase() ?? '';
  const palette = CALENDAR_BY_HEX.get(hex);
  if (palette) return {colour: palette, rewrite: false};
  if (WRITTEN_BEFORE.has(hex)) return {colour: nearestGoogleColour(hex), rewrite: true};
  if (/^#[0-9a-f]{6}$/.test(hex)) return {colour: hex as CalendarColour, rewrite: false};
  const byId = GOOGLE_COLOUR_NAMES.find(name => CALENDAR_COLOR_IDS[name].id === entry.colorId);
  return {colour: byId ?? 'graphite', rewrite: false};
}

/** Google's event colours by the API's colorId (its event palette names them 1–11). */
export const EVENT_COLOR_IDS: Record<(typeof EVENT_COLOR_ID_COLOURS)[number], string> = {
  lavender: '1', sage: '2', grape: '3', flamingo: '4', banana: '5', tangerine: '6', peacock: '7', graphite: '8', blueberry: '9', basil: '10', tomato: '11',
};
const EVENT_BY_ID = new Map(Object.entries(EVENT_COLOR_IDS).map(([name, id]) => [id, name as GoogleColour]));
const GOOGLE_BY_SHADE = new Map<string, GoogleColour>(GOOGLE_COLOUR_NAMES.map(name => [GOOGLE_COLOURS[name], name]));

/**
 * One of a calendar's event labels (calendars.get's labelProperties.eventLabels): its id, the hex
 * Google draws it in (lowercased), and the name the calendar's owner gave it, if any.
 */
export interface EventLabel {
  id: string;
  hex: string;
  name?: string;
}

/**
 * A calendar's event labels, as Setpoint holds them. Null for one Google doesn't let Setpoint read
 * (a consent without calendar read, a calendar of someone else's), whose events take colorIds.
 */
export type EventLabels = EventLabel[] | null;

/** A label's colour: one of Google's when it's that shade, or the hex of the user's own. */
const labelColour = (label: EventLabel): CalendarColour => GOOGLE_BY_SHADE.get(label.hex) ?? (label.hex as CalendarColour);

/** Labels from calendars.get, kept as Setpoint holds them: valid hexes only, lowercased. */
export const eventLabelsOf = (read: {id?: string; backgroundColor?: string; name?: string}[] | undefined): EventLabel[] =>
  (read ?? []).flatMap(label => {
    const hex = label.backgroundColor?.trim().toLowerCase() ?? '';
    return label.id && /^#[0-9a-f]{6}$/.test(hex) ? [{id: label.id, hex, ...(label.name ? {name: label.name} : {})}] : [];
  });

/**
 * An event's own colour: its label's, else its colorId's, else none (it takes its calendar's).
 * `unknownLabel` says its label isn't among the calendar's as Setpoint holds them, so they're due a
 * fresh read.
 */
export function eventColourOf(event: {colorId?: string | null; eventLabelId?: string | null}, labels: EventLabels): {colour: CalendarColour | null; unknownLabel: boolean} {
  const byId = event.colorId ? EVENT_BY_ID.get(event.colorId) ?? null : null;
  if (!event.eventLabelId) return {colour: byId, unknownLabel: false};
  const label = labels?.find(one => one.id === event.eventLabelId);
  if (label) return {colour: labelColour(label), unknownLabel: false};
  return {colour: byId, unknownLabel: labels !== null};
}

const ORDER = new Map<string, number>(EVENT_COLOUR_ORDER.map((name, index) => [name, index]));

/**
 * The colours an event on a calendar can take, in Google's event menu order with the user's own
 * after: one per distinct colour among its labels, or the eleven colorIds where there are none to
 * read.
 */
export function eventColoursOn(labels: EventLabels): CalendarColour[] {
  if (!labels?.length) return [...EVENT_COLOR_ID_COLOURS];
  const colours = [...new Set(labels.map(labelColour))];
  return colours.sort((a, b) => (ORDER.get(a) ?? Infinity) - (ORDER.get(b) ?? Infinity) || a.localeCompare(b));
}

/**
 * How an event's colour goes to Google. With labels: the label of that colour (an unnamed one
 * first, as Google's own menu sets), or "" for none, under eventLabelVersion=1. Without: its colorId,
 * or null for none. Null when the calendar has no such colour.
 */
export function eventColourWrite(labels: EventLabels, colour: CalendarColour | null): {labelled: boolean; body: {eventLabelId: string} | {colorId: string | null}} | null {
  if (labels?.length) {
    if (colour === null) return {labelled: true, body: {eventLabelId: ''}};
    const matching = labels.filter(label => labelColour(label) === colour);
    const label = matching.find(one => !one.name) ?? matching[0];
    return label ? {labelled: true, body: {eventLabelId: label.id}} : null;
  }
  if (colour === null) return {labelled: false, body: {colorId: null}};
  return colour in EVENT_COLOR_IDS ? {labelled: false, body: {colorId: EVENT_COLOR_IDS[colour as keyof typeof EVENT_COLOR_IDS]}} : null;
}
