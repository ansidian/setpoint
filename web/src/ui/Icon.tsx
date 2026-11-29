// Icons and the Todoist rings, drawn from the bundled paths in glyphs.ts in currentColor, and the mark.
// DESIGN.md's sizes: 18 in the sidebar and rows, 16 in buttons and tools, 14 in chips, 17 in facts.
import type {CSSProperties} from 'react';
import {ICON_VIEWBOX, ICONS, type IconName, OVERDUE_GLYPH, TASK_GLYPHS} from './glyphs.ts';

/**
 * An icon in currentColor. `alfred` draws it in Alfred's cool-to-violet ink (AlfredInk).
 * `className` and `style` add to its own (the editor's rows echoing the line's marks).
 */
export function Icon({name, size = 18, alfred = false, className, style}: {name: IconName; size?: number; alfred?: boolean; className?: string; style?: CSSProperties}) {
  return (
    <svg className={['icon', alfred && 'alfred', className].filter(Boolean).join(' ')} style={style} width={size} height={size} viewBox={ICON_VIEWBOX} fill="currentColor" aria-hidden="true">
      <path d={ICONS[name]} fill={alfred ? 'url(#alfred-ink)' : undefined} />
    </svg>
  );
}

/**
 * Alfred's one mark: auto_awesome in a gradient from `cool` to `violet`, two of Day stack's
 * own colours, bottom left to top right. Drawn once, out of sight, for every `alfred` icon to fill from.
 */
export function AlfredInk() {
  return (
    <svg width="0" height="0" aria-hidden="true" style={{position: 'absolute'}}>
      <defs>
        <linearGradient id="alfred-ink" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" style={{stopColor: 'var(--cool)'}} />
          <stop offset="1" style={{stopColor: 'var(--violet)'}} />
        </linearGradient>
      </defs>
    </svg>
  );
}

/** A Todoist task's glyph: the open ring, or the done disc in `good`. */
export function TaskGlyph({done, size = 13}: {done: boolean; size?: number}) {
  return (
    <svg className={done ? 'task-glyph done' : 'task-glyph'} width={size} height={size} viewBox={TASK_GLYPHS.viewBox} aria-hidden="true"
      dangerouslySetInnerHTML={{__html: done ? TASK_GLYPHS.done : TASK_GLYPHS.open}} />
  );
}

/**
 * The overdue-task icon, 20 px in `ink` with a 1.5 stroke: a task ring with a check, open where a
 * `caution` badge with an `onInk` exclamation mark sits. Drawn only as the overdue banner's titles
 * land where Today's lines aren't on screen.
 */
export function OverdueGlyph({size = 20}: {size?: number}) {
  return (
    <svg className="overdue-glyph" width={size} height={size} viewBox={OVERDUE_GLYPH.viewBox} fill="none" role="img" aria-label="Overdue task"
      dangerouslySetInnerHTML={{__html: OVERDUE_GLYPH.body}} />
  );
}

/** Day stack: three calendar chips, the middle one lifted, in the theme's own
 * `cool`, `caution` and `violet`, which stay put when an account or calendar is recoloured.
 * web/public/favicon.svg draws the same chips on a tile. `settle` lets each chip settle into
 * place once as it's drawn (All caught up). */
export function Mark({size = 18, settle = false}: {size?: number; settle?: boolean}) {
  return (
    <svg className={settle ? 'mark settle' : 'mark'} width={size} height={size} viewBox="0 0 22 22" aria-hidden="true">
      <g><rect x="2" y="2.6" width="13.5" height="4.6" rx="2.3" style={{fill: 'var(--cool)'}} /></g>
      <g><rect x="5.5" y="8.7" width="13.5" height="4.6" rx="2.3" style={{fill: 'var(--caution)'}} transform="rotate(-6 12.25 11)" /></g>
      <g><rect x="2" y="14.8" width="10" height="4.6" rx="2.3" style={{fill: 'var(--violet)'}} /></g>
    </svg>
  );
}

/** A change made offline that waits to be sent (api/queue.ts): `pending` in `ink3`, "Waiting to sync" in its tip. */
export function WaitingMark({size = 14}: {size?: number}) {
  return <span className="waiting" role="img" aria-label="Waiting to sync" data-tip="Waiting to sync"><Icon name="pending" size={size} /></span>;
}
