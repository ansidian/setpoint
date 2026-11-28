// The frame's glow (Settings › Appearance): lights placed on the frame and a grain over it, kept per
// browser. These are its rules: what a stored glow reads as, what adding and removing a light does,
// and the CSS layers it paints, from the same function for the frame and Appearance's map.

/** The identity hues a light takes. The role colours (accent and cool, caution, alert, good) keep their one job. */
export const GLOW_HUES = ['violet', 'warm', 'comf', 'cyan', 'sun'] as const;
export type GlowHue = (typeof GLOW_HUES)[number];
/** A hue, or a custom colour as #rrggbb. */
export type GlowColour = GlowHue | `#${string}`;

export const GRAIN_SIZES = ['fine', 'medium', 'coarse'] as const;
export type GrainSize = (typeof GRAIN_SIZES)[number];

/** A light: its centre as fractions of the frame's width and height, its radius as a fraction of the width, brightness 0–100. */
export type Light = {x: number; y: number; size: number; brightness: number; colour: GlowColour};
export type Glow = {on: boolean; lights: Light[]; grain: {amount: number; size: GrainSize}};

export const MAX_LIGHTS = 4;
export const SIZE_RANGE = [0.05, 1.2] as const;

/** Switching Glow on starts with these: one over the sidebar, a fainter one in the far corner. */
export const DEFAULT_LIGHTS: readonly Light[] = [
  {x: 0.04, y: 0.06, size: 0.55, brightness: 80, colour: 'violet'},
  {x: 0.92, y: 1, size: 0.4, brightness: 47, colour: 'violet'},
];
export const DEFAULT_GLOW: Glow = {on: false, lights: [...DEFAULT_LIGHTS], grain: {amount: 0, size: 'fine'}};

/** Where an added light goes: the first of these not already taken by a light near it. */
const ADD_SPOTS = [[0.5, 0.5], [0.96, 0.06], [0.06, 0.94], [0.5, 0.02], [0.5, 0.98]] as const;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const isHex = (value: unknown): value is `#${string}` => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const num = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback;

function parseLight(raw: unknown): Light | null {
  if (!raw || typeof raw !== 'object') return null;
  const one = raw as Record<string, unknown>;
  const colour = (GLOW_HUES as readonly unknown[]).includes(one.colour) || isHex(one.colour) ? (one.colour as GlowColour) : 'violet';
  return {
    x: num(one.x, 0.5, 0, 1),
    y: num(one.y, 0.5, 0, 1),
    size: num(one.size, 0.4, ...SIZE_RANGE),
    brightness: Math.round(num(one.brightness, 50, 0, 100)),
    colour,
  };
}

/** A stored glow, kept to its ranges; anything unreadable is the default, a bad light dropped. */
export function parseGlow(stored: string | null): Glow {
  if (!stored) return DEFAULT_GLOW;
  let raw: unknown;
  try {
    raw = JSON.parse(stored);
  } catch {
    return DEFAULT_GLOW;
  }
  if (!raw || typeof raw !== 'object') return DEFAULT_GLOW;
  const glow = raw as Record<string, unknown>;
  const lights = Array.isArray(glow.lights) ? glow.lights.map(parseLight).filter(light => light !== null).slice(0, MAX_LIGHTS) : [];
  const grain = glow.grain && typeof glow.grain === 'object' ? glow.grain as Record<string, unknown> : {};
  return {
    on: glow.on === true,
    lights: lights.length ? lights : [...DEFAULT_LIGHTS],
    grain: {
      amount: Math.round(num(grain.amount, 0, 0, 100)),
      size: (GRAIN_SIZES as readonly unknown[]).includes(grain.size) ? grain.size as GrainSize : 'fine',
    },
  };
}

/** A light added at the first free spot, in Violet; none past the fourth. */
export function addLight(glow: Glow): Glow {
  if (glow.lights.length >= MAX_LIGHTS) return glow;
  const near = (x: number, y: number) => glow.lights.some(light => Math.hypot(light.x - x, light.y - y) < 0.15);
  const [x, y] = ADD_SPOTS.find(([sx, sy]) => !near(sx, sy)) ?? ADD_SPOTS[0];
  return {...glow, lights: [...glow.lights, {x, y, size: 0.35, brightness: 60, colour: 'violet'}]};
}

/** The light at `index` taken away; the last one stays, as Glow's switch is how there are none. */
export function removeLight(glow: Glow, index: number): Glow {
  if (glow.lights.length <= 1 || !glow.lights[index]) return glow;
  return {...glow, lights: glow.lights.filter((_, at) => at !== index)};
}

/** The light at `index` changed, kept to its ranges. */
export function changeLight(glow: Glow, index: number, change: Partial<Light>): Glow {
  const light = glow.lights[index];
  if (!light) return glow;
  const next = parseLight({...light, ...change}) ?? light;
  return {...glow, lights: glow.lights.map((one, at) => at === index ? next : one)};
}

/** Whether a glow paints anything: lights switched on, or grain. */
export const paints = (glow: Glow) => glow.on || glow.grain.amount > 0;

/** A light's colour as CSS: its hue's value from `hues`, or its own. */
export const lightColour = (colour: GlowColour, hues: Record<GlowHue, string>) => isHex(colour) ? colour : hues[colour as GlowHue];

/**
 * The background layers, top first: the grain tile, then a radial gradient per light. `width` is
 * the frame's width as a CSS length, which a light's radius is a fraction of; positions are
 * percentages, so they hold at any zoom. Each light's strength reaches 30% of its colour at full
 * brightness, as the frame is dark in both themes.
 */
export function glowLayers(glow: Glow, hues: Record<GlowHue, string>, width: string): {image: string; size: string; repeat: string}[] {
  const layers: {image: string; size: string; repeat: string}[] = [];
  if (glow.grain.amount > 0) layers.push({image: grainImage(glow.grain.amount, glow.grain.size), size: '220px 220px', repeat: 'repeat'});
  if (glow.on) {
    for (const light of glow.lights) {
      const alpha = (light.brightness / 100 * 30).toFixed(1);
      const colour = `color-mix(in srgb, ${lightColour(light.colour, hues)} ${alpha}%, transparent)`;
      const at = `${(light.x * 100).toFixed(2)}% ${(light.y * 100).toFixed(2)}%`;
      layers.push({image: `radial-gradient(circle calc(${width} * ${light.size.toFixed(3)}) at ${at}, ${colour}, transparent)`, size: '100% 100%', repeat: 'no-repeat'});
    }
  }
  return layers;
}

const GRAIN_FREQUENCY: Record<GrainSize, number> = {fine: 0.95, medium: 0.62, coarse: 0.38};

/**
 * The grain: a tile of light specks over the frame. On a near-black frame an overlay-blended grain
 * can only darken, so it would vanish without a light under it; specks drawn with their own alpha
 * show on bare frame too. The amount sets their strength, the size their frequency.
 */
export function grainImage(amount: number, size: GrainSize): string {
  const a = (amount / 100 * 0.5).toFixed(3);
  const offset = (-(amount / 100) * 0.2).toFixed(3);
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='220' height='220'><filter id='n' color-interpolation-filters='sRGB'><feTurbulence type='fractalNoise' baseFrequency='${GRAIN_FREQUENCY[size]}' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 ${a} 0 0 0 ${offset}'/></filter><rect width='100%' height='100%' filter='url(#n)'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
