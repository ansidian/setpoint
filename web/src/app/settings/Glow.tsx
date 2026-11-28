// Settings › Appearance › Glow (desktop only): the switch, a small picture of the shell painted with
// the same layers as the frame, where a light is dragged to move it and its ring's knob to size it,
// a chip per light with Add, the chosen light's colour and brightness, and Grain.
import {useLayoutEffect, useRef, useState} from 'react';
import type {CSSProperties, PointerEvent as ReactPointerEvent} from 'react';
import {GLOW_HUES, GRAIN_SIZES, MAX_LIGHTS, addLight, changeLight, glowLayers, lightColour, removeLight} from '../../logic/glow.ts';
import type {Glow, GlowHue, GrainSize} from '../../logic/glow.ts';
import {Icon} from '../../ui/Icon.tsx';
import {Segmented} from '../../ui/Segmented.tsx';
import {GLOW_HUE_VALUES, setGlow, useGlow} from '../glow.ts';
import {Row, Section, Switch} from './parts.tsx';

const HUE_NAMES: Record<GlowHue, string> = {violet: 'Violet', warm: 'Warm', comf: 'Comf', cyan: 'Cyan', sun: 'Sun'};
const GRAIN_NAMES: Record<GrainSize, string> = {fine: 'Fine', medium: 'Medium', coarse: 'Coarse'};
/** The map's shape: the design target's. */
const ASPECT = 1677 / 1050;

/** A pointer's place as fractions of the map, kept inside it. */
function fraction(map: HTMLElement, event: {clientX: number; clientY: number}) {
  const box = map.getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)),
    y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)),
    ratio: box.height / box.width,
  };
}

export function GlowSection() {
  const glow = useGlow();
  const [picked, setPicked] = useState(0);
  const at = Math.min(picked, glow.lights.length - 1);
  const light = glow.lights[at]!;
  const change = (next: Glow) => setGlow(next);
  const hex = lightColour(light.colour, GLOW_HUE_VALUES);
  const custom = light.colour.startsWith('#');

  return (
    <Section label="Glow · this device">
      <div className="set-group">
        <Row title="Glow" sub="Lights on the frame around the cards">
          <Switch on={glow.on} label="Glow" onChange={on => change({...glow, on})} />
        </Row>
        {glow.on && (
          <div className="set-row glow-editor">
            <GlowMap glow={glow} picked={at} onPick={setPicked} onChange={change} />
            <div className="glow-chips" role="radiogroup" aria-label="Lights">
              {glow.lights.map((one, index) => (
                <button key={index} type="button" role="radio" aria-checked={index === at} className={index === at ? 'glow-chip on' : 'glow-chip'}
                  style={{'--c': lightColour(one.colour, GLOW_HUE_VALUES)} as CSSProperties} onClick={() => setPicked(index)}>
                  Light {index + 1}
                </button>
              ))}
              {glow.lights.length < MAX_LIGHTS && (
                <button type="button" className="glow-chip add" onClick={() => {
                  change(addLight(glow));
                  setPicked(glow.lights.length);
                }}><Icon name="add" size={14} />Add</button>
              )}
            </div>
            <div className="glow-field">
              <span className="t">Colour</span>
              <div className="swatches glow" role="radiogroup" aria-label={`Light ${at + 1}'s colour`}>
                {GLOW_HUES.map(hue => (
                  <button key={hue} type="button" role="radio" aria-checked={light.colour === hue} className={light.colour === hue ? 'sw on' : 'sw'}
                    style={{'--c': GLOW_HUE_VALUES[hue]} as CSSProperties} aria-label={HUE_NAMES[hue]} data-tip={HUE_NAMES[hue]}
                    onClick={() => change(changeLight(glow, at, {colour: hue}))} />
                ))}
                <label className={custom ? 'sw custom on' : 'sw custom'} style={{'--c': custom ? hex : 'conic-gradient(oklch(0.8 0.11 0), oklch(0.8 0.11 90), oklch(0.8 0.11 180), oklch(0.8 0.11 270), oklch(0.8 0.11 360))'} as CSSProperties} data-tip="Custom">
                  <input type="color" aria-label="Custom colour" value={toHex(hex)} onChange={event => change(changeLight(glow, at, {colour: event.target.value as `#${string}`}))} />
                </label>
              </div>
            </div>
            <div className="glow-field">
              <span className="t">Brightness</span>
              <input type="range" className="range" min={0} max={100} value={light.brightness} aria-label={`Light ${at + 1}'s brightness`}
                style={{'--fill': `${light.brightness}%`} as CSSProperties} onChange={event => change(changeLight(glow, at, {brightness: Number(event.target.value)}))} />
              <span className="val">{light.brightness}%</span>
            </div>
          </div>
        )}
      </div>
      <div className="set-group next">
        <div className="set-row glow-grain">
          <div className="glow-field">
            <span className="t">Grain</span>
            <input type="range" className="range" min={0} max={100} value={glow.grain.amount} aria-label="Grain"
              style={{'--fill': `${glow.grain.amount}%`} as CSSProperties} onChange={event => change({...glow, grain: {...glow.grain, amount: Number(event.target.value)}})} />
            <span className="val">{glow.grain.amount === 0 ? 'Off' : glow.grain.amount}</span>
          </div>
          <Segmented label="Grain size" role="radio" value={glow.grain.size} segments={GRAIN_SIZES.map(size => ({value: size, label: GRAIN_NAMES[size]}))}
            onChange={size => change({...glow, grain: {...glow.grain, size}})} />
        </div>
      </div>
    </Section>
  );
}

/** A colour the colour input takes: a hue's oklch read back as #rrggbb by the browser. */
function toHex(value: string): string {
  if (value.startsWith('#')) return value;
  const canvas = document.createElement('canvas').getContext('2d');
  if (!canvas) return '#a78bfa';
  canvas.fillStyle = value;
  const read = canvas.fillStyle;
  return read.startsWith('#') ? read : '#a78bfa';
}

function GlowMap({glow, picked, onPick, onChange}: {glow: Glow; picked: number; onPick: (index: number) => void; onChange: (glow: Glow) => void}) {
  const map = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(1 / ASPECT);
  useLayoutEffect(() => {
    const element = map.current;
    if (!element) return;
    const measure = () => {
      const box = element.getBoundingClientRect();
      if (box.width) setRatio(box.height / box.width);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const layers = glowLayers(glow, GLOW_HUE_VALUES, '100cqw');
  const paint = {
    backgroundColor: 'var(--frame)',
    backgroundImage: layers.map(layer => layer.image).join(', ') || undefined,
    backgroundSize: layers.map(layer => layer.size).join(', ') || undefined,
    backgroundRepeat: layers.map(layer => layer.repeat).join(', ') || undefined,
  } satisfies CSSProperties;

  const drag = (event: ReactPointerEvent<HTMLElement>, index: number, mode: 'move' | 'size') => {
    const element = map.current;
    if (!element || event.button !== 0) return;
    event.preventDefault();
    onPick(index);
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    let latest = glow;
    const move = (moved: PointerEvent) => {
      const at = fraction(element, moved);
      const light = latest.lights[index]!;
      latest = mode === 'move'
        ? changeLight(latest, index, {x: at.x, y: at.y})
        : changeLight(latest, index, {size: Math.hypot(at.x - light.x, (at.y - light.y) * at.ratio)});
      onChange(latest);
    };
    const end = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  };

  const light = glow.lights[picked]!;
  // The knob sits on the ring toward the map's middle, so it stays on the map wherever the light is.
  const angle = Math.atan2((0.5 - light.y) * ratio, 0.5 - light.x);
  const knob = {x: light.x + Math.cos(angle) * light.size, y: light.y + Math.sin(angle) * light.size / ratio};

  return (
    <div className="glow-map" ref={map}>
      <div className="glow-paint" style={paint} aria-hidden="true">
        <span className="gm-sb"><i /><i /><i /><i /><i /></span>
        <span className="gm-hd" />
        <span className="gm-list" />
        <span className="gm-reader" />
      </div>
      <span className="glow-ring" aria-hidden="true" style={{left: `${light.x * 100}%`, top: `${light.y * 100}%`, width: `${light.size * 200}%`}} />
      {glow.lights.map((one, index) => (
        <button key={index} type="button" className={index === picked ? 'glow-dot on' : 'glow-dot'} aria-label={`Move light ${index + 1}`}
          style={{left: `${one.x * 100}%`, top: `${one.y * 100}%`, '--c': lightColour(one.colour, GLOW_HUE_VALUES)} as CSSProperties}
          onPointerDown={event => drag(event, index, 'move')} onClick={() => onPick(index)} />
      ))}
      {glow.lights.length > 1 && (
        <button type="button" className="glow-remove" aria-label={`Remove light ${picked + 1}`} data-tip="Remove"
          style={{left: `${light.x * 100}%`, top: `${light.y * 100}%`}} onClick={() => onChange(removeLight(glow, picked))}>
          <Icon name="close" size={12} />
        </button>
      )}
      <button type="button" className="glow-knob" aria-label={`Size light ${picked + 1}`}
        style={{left: `${knob.x * 100}%`, top: `${knob.y * 100}%`}} onPointerDown={event => drag(event, picked, 'size')} />
    </div>
  );
}
