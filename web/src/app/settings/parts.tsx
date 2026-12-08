// Settings' row pattern: a page's head, sections with their uppercase label,
// `sub` groups of rows 52 px or more, 34 × 20 switches, selects, steppers and small menus. Every
// page is built from these, the drawn ones (boards 17, 18a, 18b) and the rest alike.
import {cloneElement, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {CSSProperties, KeyboardEvent, ReactElement, ReactNode} from 'react';
import type {CalendarColour} from '@setpoint/shared';
import type {HealthKind} from '../../logic/health.ts';
import {Icon} from '../../ui/Icon.tsx';
import {typedDraft, typedStep} from '../../logic/settings.ts';
import {placeMenu} from '../../ui/popover.ts';
import {calendarDot} from '../calendarColour.ts';
import {ScrollThumb} from '../ScrollThumb.tsx';
import {Bar, LoadFailed, Sk, useLoadFailed} from '../states/Loading.tsx';
import type {Load} from '../states/Loading.tsx';
import {closeSettings} from './store.ts';

/**
 * A Settings page: its head, then its sections, or, when one of its `loads` failed with nothing to
 * show, why, with Try again. `note` follows the title ("62 applications", 39a).
 * `actions` sit at the head's end.
 */
export function Page({title, note, actions, loads = [], children}: {title: string; note?: ReactNode; actions?: ReactNode; loads?: Load[]; children: ReactNode}) {
  const failed = useLoadFailed(loads);
  return (
    <section className="set-main" aria-label={title}>
      <button className="ibtn set-x" type="button" aria-label="Close settings" onClick={closeSettings}><Icon name="close" /></button>
      <ScrollThumb />
      <div className="set-head">
        <h2 className="set-title">{title}</h2>
        {note && <span className="head-note after num">{note}</span>}
        {actions && <><span className="grow" />{actions}</>}
      </div>
      {failed ? <LoadFailed what={`Settings › ${title}`} loads={loads} /> : children}
    </section>
  );
}

export function Section({label, right, style, children}: {label?: ReactNode; right?: ReactNode; style?: CSSProperties; children: ReactNode}) {
  return (
    <div className="set-sec" style={style}>
      {label && <div className="set-label">{label}{right && <span className="r">{right}</span>}</div>}
      {children}
    </div>
  );
}

/** A row with a title, an optional second line, and its control at the end. */
export function Row({title, sub, kind, children}: {title: ReactNode; sub?: ReactNode; kind?: 'ctl' | 'one'; children?: ReactNode}) {
  return (
    <div className={kind ? `set-row ${kind}` : 'set-row'}>
      {sub === undefined ? <span className="t grow">{title}</span> : (
        <div className="lines grow"><span className="t">{title}</span><span className="s">{sub}</span></div>
      )}
      {children}
    </div>
  );
}

export function Switch({on, label, disabled, onChange}: {on: boolean; label: string; disabled?: boolean; onChange: (on: boolean) => void}) {
  return <button className={on ? 'switch on' : 'switch'} type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} />;
}

export interface SelectOption<T> {
  value: T;
  label: string;
  disabled?: boolean;
  colour?: CalendarColour | null;
  dot?: string;
  detail?: string | null;
}

/**
 * The board's select (a 30 px chip with a chevron): it opens the same small menu as a row's options,
 * its choices as items with a check on the current one, never the browser's own list. A choice with a
 * `colour` (a calendar's) or a `dot` (any CSS colour, such as a Todoist project's) leads with its dot,
 * as the editor's Calendar menu does, in the menu and on the chip while it's the one picked. `align`
 * is the menu's.
 */
export function Select<T extends string | number>({value, options, label, align, onChange}: {value: T; options: SelectOption<T>[]; label: string; align?: 'left' | 'right'; onChange: (value: T) => void}) {
  const picked = options.find(option => option.value === value);
  // An option's detail (a calendar's account, when its name appears twice) follows it in `ink3`.
  const detail = (option: {detail?: string | null}) => option.detail && <span className="ink3 detail">{option.detail}</span>;
  const dot = (option: SelectOption<T>) => (option.dot !== undefined ? <span className="dot sm" style={{'--c': option.dot} as CSSProperties} />
    : option.colour !== undefined ? <span className="dot sm" style={calendarDot(option.colour)} /> : null);
  const shown = picked ? <>{dot(picked)}{picked.label}{detail(picked)}</> : String(value);
  return (
    <Menu label={label} align={align} className="pick" button={(
      <button className="select" type="button" aria-label={label} aria-haspopup="menu"><span className="num">{shown}</span><Icon name="expand_more" size={16} /></button>
    )}>
      {close => options.map(option => (
        <button key={String(option.value)} className="menu-i" type="button" role="menuitemradio" aria-checked={option.value === value} disabled={option.disabled} onClick={() => {
          close();
          if (option.value !== value) onChange(option.value);
        }}>{dot(option)}{option.label}{detail(option)}{option.value === value && <Icon name="check" size={16} />}</button>
      ))}
    </Menu>
  );
}

/**
 * A number with − and + either side, `step` apart, and the number itself a field to type in. A
 * number typed past `min`…`max` becomes the limit as it's typed ("50" with 30 the most is 30), and
 * only digits and a leading minus are taken. Enter or leaving it sets it; Esc, or leaving it empty,
 * puts the value back. ↑ ↓ in the field step it. `unit` follows it
 * ("days", "min"), said for the value it's given.
 */
export function Stepper({value, min, max, step = 1, unit, label, onChange}: {
  value: number; min: number; max: number; step?: number; unit: (value: number) => string; label: string; onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  // After Enter, still in the field, the next number typed replaces the one it set: selected
  // again as it's drawn, until the value it set has come back.
  const reselect = useRef<number | null>(null);
  // A click into the field selects its number, as Tab does: the click's own mouseup would put the caret in.
  const clicked = useRef(false);
  useLayoutEffect(() => {
    if (reselect.current === null) return;
    if (document.activeElement === field.current) field.current?.select();
    if (reselect.current === value) reselect.current = null;
  });
  const set = (next: number) => {
    const kept = Math.min(max, Math.max(min, next));
    if (kept !== value) onChange(kept);
  };
  const commit = () => {
    const next = draft === null ? value : typedStep(draft, value, min, max);
    set(next);
    setDraft(null);
    return next;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') reselect.current = commit();
    else if (event.key === 'Escape' && draft !== null) {
      // Puts the value back, and Settings stays open.
      event.stopPropagation();
      setDraft(null);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      setDraft(null);
      set((draft === null ? value : typedStep(draft, value, min, max)) + (event.key === 'ArrowUp' ? step : -step));
    }
  };
  const shown = draft ?? String(value);
  return (
    <span className="stepper" role="group" aria-label={label}>
      <button className="ibtn sm" type="button" aria-label="Less" onClick={() => set(value - step)}><Icon name="remove" size={16} /></button>
      <label className="v num">
        <input ref={field} type="text" inputMode="numeric" aria-label={label} value={shown} style={{width: `${Math.max(1, shown.length)}ch`}}
          onChange={event => setDraft(typedDraft(event.target.value, shown, min, max))} onBlur={commit} onKeyDown={onKeyDown}
          onMouseDown={event => {
            clicked.current = document.activeElement !== event.currentTarget;
          }}
          onMouseUp={event => {
            if (clicked.current) event.preventDefault();
            clicked.current = false;
          }}
          onFocus={event => event.target.select()} />
        <span className="u">{unit(value)}</span>
      </label>
      <button className="ibtn sm" type="button" aria-label="More" onClick={() => set(value + step)}><Icon name="add" size={16} /></button>
    </span>
  );
}

/**
 * A small menu anchored to its button. It opens on a click, and closes on another, a click elsewhere
 * or Esc (which then goes no further, so Settings stays open, and hands focus back to the button).
 * Opened from the keyboard it focuses its checked item, or its first. ↑ ↓ move between items.
 */
export function Menu({button, label, align = 'right', className, children}: {button: ReactElement<{'aria-expanded'?: boolean; 'aria-haspopup'?: 'menu'}>; label: string; align?: 'left' | 'right'; className?: string; children: (close: () => void) => ReactNode}) {
  const [open, setOpen] = useState<false | 'pointer' | 'keys'>(false);
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => !anchor.current?.contains(event.target as Node) && setOpen(false);
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  useEffect(() => {
    if (open !== 'keys') return;
    const all = menuItems(anchor.current);
    (all.find(item => item.getAttribute('aria-checked') === 'true') ?? all[0])?.focus();
  }, [open]);
  // Closing from inside the menu (a pick, Esc) hands focus back to the button, not to the page. It finds
  // the menu from focus, not the anchor ref, since `children(close)` runs during render.
  const close = () => {
    const menu = document.activeElement?.closest('[role="menu"]');
    setOpen(false);
    menu?.parentElement?.querySelector<HTMLElement>(':scope > span > button')?.focus();
  };
  return (
    <span className="anchor" ref={anchor} onKeyDown={event => {
      if (!open) return;
      if (event.key === 'Escape') {
        event.stopPropagation();
        close();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const all = menuItems(anchor.current);
        const at = all.indexOf(document.activeElement as HTMLElement);
        const step = event.key === 'ArrowDown' ? 1 : -1;
        all[at < 0 ? (step > 0 ? 0 : all.length - 1) : (at + step + all.length) % all.length]?.focus();
      }
    }}>
      {/* The button, already named, says whether its menu is open (axe's aria-allowed-attr). */}
      <span onClick={event => setOpen(open ? false : event.detail === 0 ? 'keys' : 'pointer')} role="presentation">{cloneElement(button, {'aria-expanded': !!open, 'aria-haspopup': 'menu'})}</span>
      {open && <div ref={placeMenu} className={['pop menu', align === 'left' && 'left', className].filter(Boolean).join(' ')} role="menu" aria-label={label}>{children(close)}</div>}
    </span>
  );
}

const menuItems = (anchor: HTMLElement | null) => [...anchor?.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]:enabled') ?? []];

/** An inline form's Esc (Add rule, Connect iCloud, …): it cancels the form, as Rename's does, and goes no further, so Settings stays open. */
export const escapeCancels = (cancel: () => void) => (event: KeyboardEvent) => {
  if (event.key !== 'Escape') return;
  event.stopPropagation();
  cancel();
};

/**
 * How a source's row syncs ("Gmail · Push", "Every 15 min"). Its tip repeats its words, as the row's
 * name and line do, so it shows only while they're cut.
 */
export function Prov({text}: {text: string}) {
  return <span className="prov" data-tip={text} data-tip-quick>{text}</span>;
}

/**
 * What a source's state leads with: a 7 px
 * `good` dot when checked, `history` in `ink3` when checks stopped, `warning` in `caution` when
 * failing, `sync_problem` when it needs sign-in. The shared spinner while Check now runs.
 */
export function HealthGlyph({kind, checking = false}: {kind: HealthKind; checking?: boolean}) {
  if (checking) return <span className="spin hg"><Icon name="progress_activity" size={16} /></span>;
  switch (kind) {
    case 'healthy':
      return <span className="okdot hg" />;
    case 'stale':
      return <Icon name="history" size={16} className="hg stale" />;
    case 'failing':
      return <Icon name="warning" size={16} className="hg caution" />;
    case 'needs_reconnect':
      return <Icon name="sync_problem" size={16} className="hg caution" />;
    case null:
      return null;
  }
}

/**
 * A line under a section saying how a change went: its refusal, or what happened. A failure leads
 * with `error` in `alert`, and a test that worked with `check` in `good`.
 */
export function Line({text, tone}: {text: string | null; tone?: LineTone}) {
  if (!text) return null;
  return (
    <p className={tone ? `line ${tone}` : 'line'} role={tone === 'failed' || tone === 'caution' ? 'alert' : 'status'}>
      {tone === 'failed' && <Icon name="error" size={16} />}
      {tone === 'done' && <Icon name="check" size={16} />}
      {text}
    </p>
  );
}

export type LineTone = 'failed' | 'caution' | 'done';

/** A moment that shows for `ms`, then goes (a test sent, a field saved); `flash` starts it again. */
export function useFlash(ms: number): [boolean, () => void] {
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    if (at === null) return;
    const timer = window.setTimeout(() => setAt(null), ms);
    return () => window.clearTimeout(timer);
  }, [at, ms]);
  return [at !== null, () => setAt(Date.now())];
}

/** A change's state for its line: runs `send`, keeping its refusal's words; `done` words what happened. */
export function useAttempt() {
  const [line, setLine] = useState<{text: string; tone?: LineTone} | null>(null);
  const [busy, setBusy] = useState(false);
  async function attempt<T>(send: () => Promise<T>, done?: (value: T) => string | {text: string; tone: 'done' | 'caution'} | null): Promise<T | undefined> {
    setBusy(true);
    setLine(null);
    try {
      const value = await send();
      const said = done?.(value) ?? null;
      setLine(typeof said === 'string' ? {text: said} : said);
      return value;
    } catch (error) {
      setLine({text: error instanceof Error ? error.message : 'Something went wrong.', tone: 'failed'});
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return {line, busy, attempt, clear: () => setLine(null)};
}

const TITLES = [150, 186, 132, 210, 168, 120];
const TOPS = [110, 140, 96, 128, 150, 118];
const LINES = [230, 190, 214, 170, 250, 204];

/**
 * A group's rows while its answers load, in place of what the page would
 * otherwise say for nothing ("Not connected", "No rules yet"): `count` rows of `sub3` bars, a title
 * over its line (one line with `one`), and the control's place at the end. `tile` leads each with
 * the 30 px icon tile (Accounts, News).
 */
export function SkeletonRows({count, tile = false, one = false}: {count: number; tile?: boolean; one?: boolean}) {
  return (
    <Sk kind="settings" className="sk-set-group on-sub">
      {Array.from({length: count}, (_, index) => (
        <div className={one ? 'sk-set one' : 'sk-set'} key={index}>
          {tile && <span className="sk-tile" />}
          {one ? <><Bar w={TITLES[index % TITLES.length]!} /><Bar w={70} style={{opacity: 0.6}} /></> : (
            <span className="lines"><Bar w={TOPS[index % TOPS.length]!} /><Bar w={LINES[index % LINES.length]!} h={8} style={{opacity: 0.6}} /></span>
          )}
          <Bar w={84} h={8} style={{marginLeft: 'auto'}} />
        </div>
      ))}
    </Sk>
  );
}

/** A section whose label comes with its answer (News's sections) while it loads. */
export const SkeletonLabel = () => <Sk kind="settings-label" className="sk-label"><Bar w={44} h={8} /></Sk>;
