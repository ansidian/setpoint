// The glow on a check-in waiting to be read (CheckInBand.tsx): two lights in Alfred's gradient
// resting on the card's top-right and bottom-left corners. These are its rules: when it plays, and
// the border's lights as stroke dashes for the card's real size.

/** How many dashes a light is drawn from, its brightness at the corner, and the ease of its fade along the edge. */
const LAYERS = 56;
const PEAK = 0.94;
const CURVE = 1.6;
/** How far the lights travel before resting, in laps of the border. */
const TRAVEL = 0.5;

/**
 * The border as one clockwise path from the top left (an SVG rect's own), drawn as `LAYERS` faint
 * dashes of shrinking length laid over each other. Each dash repeats every half lap, so one stroke
 * draws both lights. Their brightness climbs toward the corner in steps too small to see, the
 * lengths on an eased curve. A light is brightest at its corner, with `tail` px fading back
 * (anticlockwise) and `head` px past it. `offset` is each dash's place at rest; `travel` is how far
 * back along the path the lights start, unlit.
 */
export function cornerGlow(width: number, height: number, radius: number, tail: number, head: number) {
  // The rect is inset half a pixel so a hairline sits on the card's edge.
  const w = Math.max(0, width - 1);
  const h = Math.max(0, height - 1);
  const r = Math.max(0, Math.min(radius - 0.5, w / 2, h / 2));
  const lap = 2 * (w - 2 * r) + 2 * (h - 2 * r) + 2 * Math.PI * r;
  const half = lap / 2;
  // From the path's start to the middle of the top-right corner's arc.
  const corner = w - 2 * r + (Math.PI * r) / 4;
  const alpha = 1 - Math.pow(1 - PEAK, 1 / LAYERS);
  const layers = Array.from({length: LAYERS}, (_, i) => {
    const lit = (1 - Math.pow(1 - alpha, i)) / PEAK;
    const part = 1 - Math.pow(lit, 1 / CURVE);
    const length = Math.max(0.5, Math.min((tail + head) * part, half - 1));
    return {dash: `${length.toFixed(2)} ${Math.max(0, half - length).toFixed(2)}`, offset: -(corner - tail * part)};
  });
  return {width: w, height: h, radius: r, alpha, travel: TRAVEL * lap, layers};
}

/** The lights' travel, on the app's curve. */
export const GLOW_MS = 1400;

/**
 * How a check-in's glow shows as its band or card is drawn, from when this device first showed it
 * (`started`, null before) to `now`: it plays the first time (the launch, one arriving, the next
 * coming up), drawn again mid-play it carries on from `into` ms in, and after that it rests lit, as
 * a page change draws the band or card again. One that couldn't run has none.
 */
export function glowFor(failed: boolean, started: number | null, now: number): {play: false} | {play: true; into: number} | null {
  if (failed) return null;
  if (started === null) return {play: true, into: 0};
  const into = now - started;
  return into < GLOW_MS ? {play: true, into: Math.max(0, into)} : {play: false};
}
