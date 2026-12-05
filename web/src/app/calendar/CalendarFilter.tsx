// The header's Calendars button, after Month | Week, and its menu: which listed calendars the grid
// and the day pane show. Each row is a 14 px checkbox in its calendar's colour, Todoist's too with
// no mark of its own, its name `ink3` while it's off, and a name listed twice carries its account
// after it. A calendar's items fade out or in as it's toggled (setVisible), and the menu stays open
// for the next. Show all ends the menu while any is off. While one is off the button becomes a pill,
// `visibility_off` over "1 hidden" ("All hidden"), its tooltip naming what's hidden, so a filtered
// view never passes for the whole one. ↑ ↓ move, Esc or
// a press outside closes it. A calendar switched off in Settings › Calendar isn't listed at all.
import type {CalendarOut} from '@setpoint/shared';
import {useLayoutEffect, useRef, useState} from 'react';
import type {CSSProperties, KeyboardEvent as ReactKeyboardEvent} from 'react';
import {calendarLabel} from '../../logic/calendar.ts';
import {Icon} from '../../ui/Icon.tsx';
import {placeMenu} from '../../ui/popover.ts';
import {useAccounts} from '../accounts.ts';
import {calendarColourVar} from '../calendarColour.ts';
import {setVisible, showHidden} from './CalendarSidebar.tsx';
import {CalendarName} from './Pickers.tsx';

/** What the button's tooltip says: "Calendars", or what's hidden ("Personal hidden", "2 hidden"). */
export function filterTip(calendars: Pick<CalendarOut, 'name' | 'visible'>[]): string {
  const hidden = calendars.filter(calendar => !calendar.visible);
  if (!hidden.length) return 'Calendars';
  if (hidden.length === calendars.length) return 'Calendars · every calendar hidden';
  return `Calendars · ${hidden.length === 1 ? hidden[0]!.name : hidden.length} hidden`;
}

/** The pill's words while a calendar is off: "1 hidden", "All hidden". */
export function hiddenLabel(calendars: Pick<CalendarOut, 'visible'>[]): string | null {
  const hidden = calendars.filter(calendar => !calendar.visible).length;
  if (!hidden) return null;
  return hidden === calendars.length ? 'All hidden' : `${hidden} hidden`;
}

export function CalendarFilter({calendars: allCalendars}: {calendars: CalendarOut[] | undefined}) {
  const [open, setOpen] = useState(false);
  const calendars = allCalendars?.filter(calendar => calendar.listed);
  const hidden = calendars ? hiddenLabel(calendars) : null;
  const tip = calendars ? filterTip(calendars) : 'Calendars';
  return (
    <span className="menu-anchor cal-filter">
      <button className={hidden ? 'btn ghost sm cal-filtered' : 'ibtn'} type="button" aria-label={tip} aria-haspopup="menu" aria-expanded={open}
        data-tip={open ? undefined : tip} disabled={!calendars} onClick={() => setOpen(!open)}>
        <Icon name={hidden ? 'visibility_off' : 'layers'} size={hidden ? 16 : undefined} />
        {hidden && <span className="num">{hidden}</span>}
      </button>
      {open && calendars && <Menu calendars={calendars} onClose={() => setOpen(false)} />}
    </span>
  );
}

function Menu({calendars, onClose}: {calendars: CalendarOut[]; onClose: () => void}) {
  const {list: accounts} = useAccounts();
  const menu = useRef<HTMLDivElement | null>(null);
  const latest = useRef(onClose);
  useLayoutEffect(() => {
    latest.current = onClose;
  });
  // Listening from the moment it's on screen, so nothing that closes it can come first.
  useLayoutEffect(() => {
    const away = (event: PointerEvent) => !menu.current?.parentElement?.contains(event.target as Node) && latest.current();
    document.addEventListener('pointerdown', away);
    menu.current?.querySelector<HTMLElement>('[role="menuitemcheckbox"]')?.focus();
    return () => document.removeEventListener('pointerdown', away);
  }, []);
  const onKeyDown = (event: ReactKeyboardEvent) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const items = [...menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };
  const ref = (element: HTMLDivElement | null) => {
    menu.current = element;
    placeMenu(element);
  };
  const anyHidden = calendars.some(calendar => !calendar.visible);
  return (
    <div ref={ref} className="pop menu cal-filter-menu" role="menu" aria-label="Calendars" onKeyDown={onKeyDown}>
      {calendars.map(calendar => (
        <button key={calendar.id} type="button" role="menuitemcheckbox" className="calrow" aria-checked={calendar.visible} aria-pressed={calendar.visible}
          style={{'--c': calendarColourVar(calendar.colour, 'var(--ink2)')} as CSSProperties}
          onClick={() => void setVisible(calendar, !calendar.visible)}>
          <span className={calendar.visible ? 'chk' : 'chk off'} />
          <span className="grow ell"><CalendarName label={calendarLabel(calendar, calendars, accounts)} /></span>
        </button>
      ))}
      {anyHidden && (
        <>
          <div className="menu-sep" />
          <button type="button" role="menuitem" className="menu-i" onClick={() => showHidden(calendars)}>
            <Icon name="visibility" size={16} />
            <span className="grow">Show all</span>
          </button>
        </>
      )}
    </div>
  );
}
