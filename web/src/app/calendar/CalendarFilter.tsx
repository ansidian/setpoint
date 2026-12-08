// The header's Calendars button, after Month | Week, and its menu: which listed calendars the grid
// and the day pane show. The menu is two columns split by a hairline: the calendar sets on the
// left, in the order made, then + Calendar Set, and the checkboxes on the right. A set is lit while
// what shows matches it exactly; one click ticks the right column to match it and closes the menu, with
// no toast.
// Its pencil (on hover or focus) and + Calendar Set open the set's modal over the open menu
// (CalendarSetModal.tsx). ↑ ↓ move through the left column, then the right. Each row is a 14 px checkbox in its calendar's colour, Todoist's too with
// no mark of its own, its name `ink3` while it's off, and a name listed twice carries its account
// after it. Todoist's row has a chevron at its end that opens its projects under it, indented, each
// with a checkbox in its Todoist colour; this browser remembers it open or closed. Todoist's own
// checkbox is ticked while every project shows, a dash while some do, and empty while none do: a
// click hides them all, or from empty shows them all. A calendar's or project's items fade out or
// in as it's toggled (setVisible, setProjectShown), and the menu stays open for the next. Show all
// ends the menu while any is off. While one is off the button becomes a pill, `visibility_off`
// over "1 hidden" ("All hidden"), counting projects as calendars, its tooltip naming what's hidden,
// so a filtered view never passes for the whole one. ↑ ↓ move, → opens Todoist's projects and ←
// closes them, Esc or a press outside closes it. A calendar switched off in Settings › Calendar
// isn't listed at all, nor are Todoist's projects while Todoist isn't.
import type {CalendarOut, CalendarSetOut, TodoistProjectOut} from '@setpoint/shared';
import {litSet} from '@setpoint/shared';
import {TODOIST_COLOURS} from '@setpoint/shared';
import {useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';
import type {CSSProperties, KeyboardEvent as ReactKeyboardEvent} from 'react';
import {calendarLabel} from '../../logic/calendar.ts';
import {Icon} from '../../ui/Icon.tsx';
import {placeMenu} from '../../ui/popover.ts';
import {useAccounts} from '../accounts.ts';
import {calendarColourVar} from '../calendarColour.ts';
import {applySet, setProjectShown, setTodoistShown, setVisible, showHidden} from './CalendarSidebar.tsx';
import {useCalendarSets} from './sets.ts';
import {CalendarSetModal, SET_MODAL} from './CalendarSetModal.tsx';
import {CalendarName} from './Pickers.tsx';

/**
 * What the menu filters by, each with its name and whether it shows: every listed calendar, with
 * Todoist's projects in Todoist's place once they've come.
 */
export function filterEntries(calendars: readonly Pick<CalendarOut, 'provider' | 'name' | 'visible'>[], projects: readonly Pick<TodoistProjectOut, 'name' | 'visible'>[] | undefined): {name: string; visible: boolean}[] {
  return calendars.flatMap(calendar => (calendar.provider === 'todoist' && projects?.length
    ? projects.map(project => ({name: project.name, visible: project.visible}))
    : [{name: calendar.name, visible: calendar.visible}]));
}

/** Todoist's row's checkbox: ticked while every project shows, a dash while some do, empty while none do. */
export function todoistChecked(projects: readonly Pick<TodoistProjectOut, 'visible'>[]): boolean | 'mixed' {
  const shown = projects.filter(project => project.visible).length;
  return shown === projects.length ? true : shown === 0 ? false : 'mixed';
}

/** What the button's tooltip says: "Calendars", or what's hidden ("Personal hidden", "2 hidden"). */
export function filterTip(entries: Pick<CalendarOut, 'name' | 'visible'>[]): string {
  const hidden = entries.filter(entry => !entry.visible);
  if (!hidden.length) return 'Calendars';
  if (hidden.length === entries.length) return 'Calendars · every calendar hidden';
  return `Calendars · ${hidden.length === 1 ? hidden[0]!.name : hidden.length} hidden`;
}

/** The pill's words while a calendar or project is off: "1 hidden", "All hidden". */
export function hiddenLabel(entries: Pick<CalendarOut, 'visible'>[]): string | null {
  const hidden = entries.filter(entry => !entry.visible).length;
  if (!hidden) return null;
  return hidden === entries.length ? 'All hidden' : `${hidden} hidden`;
}

// Todoist's projects open or closed under its row, kept by this browser as Month | Week is.
const PROJECTS_KEY = 'setpoint.calendarProjectsOpen';
let projectsOpen = (() => {
  try {
    return localStorage.getItem(PROJECTS_KEY) === 'open';
  } catch {
    return false;
  }
})();
const openListeners = new Set<() => void>();
function setProjectsOpen(open: boolean) {
  if (open === projectsOpen) return;
  projectsOpen = open;
  try {
    localStorage.setItem(PROJECTS_KEY, open ? 'open' : 'closed');
  } catch {
    // Private windows may refuse; it still holds for this page.
  }
  openListeners.forEach(listener => listener());
}
const subscribeOpen = (listener: () => void) => {
  openListeners.add(listener);
  return () => openListeners.delete(listener);
};

export function CalendarFilter({calendars: allCalendars, projects}: {calendars: CalendarOut[] | undefined; projects: TodoistProjectOut[] | undefined}) {
  const [open, setOpen] = useState(false);
  // The set the modal over the menu is making ('new') or editing.
  const [editing, setEditing] = useState<CalendarSetOut | 'new' | null>(null);
  const sets = useCalendarSets();
  const calendars = allCalendars?.filter(calendar => calendar.listed);
  const entries = calendars ? filterEntries(calendars, projects) : null;
  const hidden = entries ? hiddenLabel(entries) : null;
  const tip = entries ? filterTip(entries) : 'Calendars';
  return (
    <span className="menu-anchor cal-filter">
      <button className={hidden ? 'btn ghost sm cal-filtered' : 'ibtn'} type="button" aria-label={tip} aria-haspopup="menu" aria-expanded={open}
        data-tip={open ? undefined : tip} disabled={!calendars} onClick={() => setOpen(!open)}>
        <Icon name={hidden ? 'visibility_off' : 'layers'} size={hidden ? 16 : undefined} />
        {hidden && <span className="num">{hidden}</span>}
      </button>
      {open && calendars && <Menu calendars={calendars} projects={projects} sets={sets} onEdit={setEditing} onClose={() => {
        setOpen(false);
        setEditing(null);
      }} />}
      {open && calendars && editing && <CalendarSetModal set={editing === 'new' ? null : editing} sets={sets ?? []} calendars={calendars} projects={projects} onClose={() => setEditing(null)} />}
    </span>
  );
}

function Menu({calendars, projects, sets, onEdit, onClose}: {
  calendars: CalendarOut[]; projects: TodoistProjectOut[] | undefined; sets: CalendarSetOut[] | undefined; onEdit: (set: CalendarSetOut | 'new') => void; onClose: () => void;
}) {
  const {list: accounts} = useAccounts();
  const expanded = useSyncExternalStore(subscribeOpen, () => projectsOpen);
  const menu = useRef<HTMLDivElement | null>(null);
  const latest = useRef(onClose);
  useLayoutEffect(() => {
    latest.current = onClose;
  });
  // Listening from the moment it's on screen, so nothing that closes it can come first.
  useLayoutEffect(() => {
    // A press in the set's modal, over the menu, keeps it open.
    const away = (event: PointerEvent) => !menu.current?.parentElement?.contains(event.target as Node) && !(event.target as Element).closest?.(`[${SET_MODAL}]`) && latest.current();
    document.addEventListener('pointerdown', away);
    menu.current?.querySelector<HTMLElement>('[role="menuitemcheckbox"]')?.focus();
    return () => document.removeEventListener('pointerdown', away);
  }, []);
  const hasProjects = !!projects?.length;
  const focusTodoist = () => menu.current?.querySelector<HTMLElement>('[data-todoist-row]')?.focus();
  const onKeyDown = (event: ReactKeyboardEvent) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    const target = event.target as HTMLElement;
    if (hasProjects && event.key === 'ArrowRight' && target.closest('[data-todoist]')) {
      event.preventDefault();
      setProjectsOpen(true);
      return;
    }
    if (hasProjects && event.key === 'ArrowLeft' && (target.closest('[data-todoist]') || target.closest('[data-project]'))) {
      event.preventDefault();
      setProjectsOpen(false);
      focusTodoist();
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
  const anyHidden = filterEntries(calendars, projects).some(entry => !entry.visible);
  const lit = litSet(sets, calendars, projects);
  const row = (calendar: CalendarOut) => {
    const checked = calendar.provider === 'todoist' && hasProjects ? todoistChecked(projects!) : calendar.visible;
    return (
      <button key={calendar.id} type="button" role="menuitemcheckbox" className="calrow" aria-checked={checked} aria-pressed={checked}
        data-todoist-row={calendar.provider === 'todoist' || undefined}
        style={{'--c': calendarColourVar(calendar.colour, 'var(--ink2)')} as CSSProperties}
        onClick={() => void (calendar.provider === 'todoist' && hasProjects ? setTodoistShown(projects!, checked === false) : setVisible(calendar, !calendar.visible))}>
        <span className={checked === true ? 'chk' : checked === 'mixed' ? 'chk mixed' : 'chk off'} />
        <span className="grow ell"><CalendarName label={calendarLabel(calendar, calendars, accounts)} /></span>
      </button>
    );
  };
  return (
    <div ref={ref} className="pop menu cal-filter-menu" role="menu" aria-label="Calendars" onKeyDown={onKeyDown}>
      <div className="cal-sets" role="group" aria-label="Calendar sets">
        {sets?.map(set => (
          <div key={set.id} className="cal-set">
            <button type="button" role="menuitemradio" className="menu-i cal-set-pick" aria-checked={set === lit} onClick={() => {
              void applySet(set, calendars, projects);
              onClose();
            }}>
              <span className="grow ell">{set.name}</span>
            </button>
            <button type="button" className="cal-set-edit" aria-label={`Edit ${set.name}`} data-tip="Edit" onClick={() => onEdit(set)}>
              <Icon name="edit" size={16} />
            </button>
          </div>
        ))}
        <button type="button" role="menuitem" className="menu-i cal-set-new" onClick={() => onEdit('new')}>
          <Icon name="add" size={16} />
          <span className="grow">Calendar Set</span>
        </button>
      </div>
      <div className="cal-shows">
      {calendars.map(calendar => (calendar.provider !== 'todoist' || !hasProjects ? row(calendar) : (
        <div key={calendar.id} className="cal-todoist" data-todoist>
          {row(calendar)}
          <button type="button" role="menuitem" className="cal-expand" aria-expanded={expanded} aria-label={expanded ? 'Hide Todoist projects' : 'Show Todoist projects'}
            data-tip={expanded ? 'Hide projects' : 'Projects'} onClick={() => setProjectsOpen(!expanded)}>
            <Icon name={expanded ? 'expand_less' : 'expand_more'} size={16} />
          </button>
          {expanded && (
            <div role="group" aria-label="Todoist projects">
              {projects!.map(project => (
                <button key={project.id} type="button" role="menuitemcheckbox" className="calrow cal-project" aria-checked={project.visible} aria-pressed={project.visible} data-project
                  style={{'--c': project.colour ? TODOIST_COLOURS[project.colour] : 'var(--ink2)'} as CSSProperties}
                  onClick={() => void setProjectShown(project, !project.visible)}>
                  <span className={project.visible ? 'chk' : 'chk off'} />
                  <span className="grow ell">{project.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )))}
      {anyHidden && (
        <>
          <div className="menu-sep" />
          <button type="button" role="menuitem" className="menu-i" onClick={() => showHidden(calendars, projects)}>
            <Icon name="visibility" size={16} />
            <span className="grow">Show all</span>
          </button>
        </>
      )}
      </div>
    </div>
  );
}
