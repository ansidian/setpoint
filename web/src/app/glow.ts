// The frame's glow: the glow this browser keeps (localStorage), painted on the frame through the
// root's `--glow-*` variables, which styles.css lays under every frame surface on the desktop.
import {useSyncExternalStore} from 'react';
import {glowLayers, paints, parseGlow} from '../logic/glow.ts';
import type {Glow, GlowHue} from '../logic/glow.ts';
import {colour} from '../tokens.ts';

const KEY = 'setpoint.glow';
const listeners = new Set<() => void>();

/** The hues in Night's values: the frame is drawn as Night in both themes. */
export const GLOW_HUE_VALUES: Record<GlowHue, string> = {violet: colour.violet, warm: colour.warm, comf: colour.comf, cyan: colour.cyan, sun: colour.sun};

function stored(): Glow {
  try {
    return parseGlow(localStorage.getItem(KEY));
  } catch {
    return parseGlow(null);
  }
}

let glow: Glow = stored();
let root: HTMLElement | null = null;

function draw() {
  if (!root) return;
  if (!paints(glow)) {
    delete root.dataset.glow;
    for (const name of ['--glow-image', '--glow-size', '--glow-repeat']) root.style.removeProperty(name);
    return;
  }
  // The zoom scales the page's lengths but not the viewport's, so the frame's width is 100vw unzoomed.
  const layers = glowLayers(glow, GLOW_HUE_VALUES, '100vw / var(--zoom)');
  root.dataset.glow = '';
  root.style.setProperty('--glow-image', layers.map(layer => layer.image).join(', '));
  root.style.setProperty('--glow-size', layers.map(layer => layer.size).join(', '));
  root.style.setProperty('--glow-repeat', layers.map(layer => layer.repeat).join(', '));
}

/** Paints this browser's glow now and follows changes from then on. */
export function startGlow(element: HTMLElement) {
  root = element;
  draw();
  // Another tab changed it.
  window.addEventListener('storage', event => {
    if (event.key !== KEY) return;
    glow = stored();
    draw();
    listeners.forEach(listener => listener());
  });
}

export function setGlow(next: Glow) {
  glow = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Private windows may refuse; the glow still holds for this page.
  }
  draw();
  listeners.forEach(listener => listener());
}

export const useGlow = () => useSyncExternalStore(listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
}, () => glow);
