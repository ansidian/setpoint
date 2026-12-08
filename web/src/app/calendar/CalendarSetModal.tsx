// A calendar set's modal ("New calendar set", or "Edit calendar set"), over the open Calendars menu,
// which stays open behind it. Top to bottom: Name; Show, the menu's own rows (coloured checkboxes,
// Todoist with its projects), starting as the menu is ticked now; New items go to, a Calendar and a
// Task list picker offering only what Show ticks, each "As in Settings" until picked; and Turn on
// automatically at, Never or one of Home Assistant's zones. Delete (when editing) on the left,
// deleted at once with Undo in a toast; Cancel and Create (Save) on the right. Esc cancels, and
// saving goes back to the menu. The rules are the server's own (shared calendarSetProblem).
import type {CalendarOut, CalendarSetField, CalendarSetInput, CalendarSetOut, PresenceOut, ShownInput, TodoistProjectOut} from '@setpoint/shared';
import {calendarSetProblem, hiddenNow, sameZone, setHides, shownEntries, TODOIST_COLOURS} from '@setpoint/shared';
import {useEffect, useId, useMemo, useRef, useState} from 'react';
import type {CSSProperties, FormEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {ApiFailure, useResource} from '../../api/client.ts';
import {createCalendarSet, deleteCalendarSet, updateCalendarSet} from '../../api/items.ts';
import {PRESENCE_PATH} from '../../api/settings.ts';
import {calendarLabel} from '../../logic/calendar.ts';
import {useFocusReturn} from '../../ui/focusReturn.ts';
import {useAccounts} from '../accounts.ts';
import {calendarColourVar} from '../calendarColour.ts';
import {Select} from '../settings/parts.tsx';
import {showToast, toastFailure} from '../toast.ts';
import {CalendarName} from './Pickers.tsx';

/** Marks the modal, so a press in it keeps the Calendars menu open behind it. */
export const SET_MODAL = 'data-cal-set-modal';

const AS_IN_SETTINGS = 'As in Settings';

export function CalendarSetModal({set, sets, calendars, projects, onClose}: {
  set: CalendarSetOut | null; sets: readonly CalendarSetOut[]; calendars: readonly CalendarOut[]; projects: readonly TodoistProjectOut[] | undefined; onClose: () => void;
}) {
  const {list: accounts} = useAccounts();
  const {data: presence} = useResource<PresenceOut>(PRESENCE_PATH);
  const listed = useMemo(() => calendars.filter(calendar => calendar.listed), [calendars]);
  const entries = useMemo(() => shownEntries(listed, projects), [listed, projects]);
  const [name, setName] = useState(set?.name ?? '');
  // What it hides: an edit's own, a new one's what the menu hides now.
  const [hidden, setHidden] = useState<ShownInput>(() => (set ? {hidden_calendars: set.hidden_calendars, hidden_projects: set.hidden_projects} : hiddenNow(entries)));
  // A default no longer offered (its calendar since unlisted or read-only, its project renamed or
  // hidden) starts at As in Settings, where new items already go.
  const [calendarId, setCalendarId] = useState<number | null>(() => {
    const chosen = set?.calendar_id ?? null;
    return listed.some(one => one.id === chosen && one.provider === 'google' && one.writable && !hidden.hidden_calendars.includes(one.id)) ? chosen : null;
  });
  const [project, setProject] = useState<string | null>(() => {
    const chosen = set?.project ?? null;
    return (projects ?? []).some(one => one.name === chosen && !hidden.hidden_projects.includes(one.id)) ? chosen : null;
  });
  const [zone, setZone] = useState<string | null>(set?.zone ?? null);
  // A Create or Save tried: an empty name says so from then on.
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<{field: CalendarSetField; message: string} | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const titleId = useId();

  useFocusReturn();
  useEffect(() => field.current?.focus(), []);

  const others = sets.filter(one => one.id !== set?.id);
  const input = {name, ...hidden, calendar_id: calendarId, project, zone};
  const problem = refused ?? calendarSetProblem(input, {others, entries, projects: projects ?? []});
  const shown = problem && (problem.field !== 'name' || name.trim() !== '' || tried) ? problem : null;
  const error = (which: CalendarSetField) => (shown?.field === which ? <p className="csm-err" role="alert">{shown.message}</p> : null);

  const shows = (entry: {kind: 'calendar'; id: number} | {kind: 'project'; id: string}) => !setHides(hidden, entry);
  // A default no longer ticked in Show goes back to As in Settings.
  const tick = (next: ShownInput) => {
    setRefused(null);
    setHidden(next);
    if (calendarId !== null && next.hidden_calendars.includes(calendarId)) setCalendarId(null);
    if (project !== null) {
      const named = (projects ?? []).filter(one => one.name === project);
      if (named.every(one => next.hidden_projects.includes(one.id))) setProject(null);
    }
  };
  const toggle = (list: 'hidden_calendars' | 'hidden_projects', ids: readonly (number | string)[], show: boolean) => {
    const current = hidden[list] as (number | string)[];
    const kept = current.filter(id => !ids.includes(id));
    tick({...hidden, [list]: show ? kept : [...kept, ...ids]});
  };

  const google = listed.filter(calendar => calendar.provider === 'google' && calendar.writable && shows({kind: 'calendar', id: calendar.id}));
  // A name Todoist lists twice is one choice, in its first project's colour.
  const shownProjects = (projects ?? []).filter(one => shows({kind: 'project', id: one.id})).filter((one, at, all) => all.findIndex(other => other.name === one.name) === at);
  const todoistListed = listed.some(calendar => calendar.provider === 'todoist') && !!projects?.length;
  const zones = presence?.zones ?? [];
  const zoneGone = zone !== null && !zones.some(one => sameZone(one.name, zone));

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    setTried(true);
    if (problem || saving) return;
    const body: CalendarSetInput = {...input, name: name.trim()};
    setSaving(true);
    try {
      await (set ? updateCalendarSet(set.id, body) : createCalendarSet(body));
      onClose();
    } catch (failure) {
      setSaving(false);
      const at = failure instanceof ApiFailure ? (failure.details as {field?: CalendarSetField} | undefined)?.field : undefined;
      if (at && failure instanceof ApiFailure) setRefused({field: at, message: failure.message});
      else toastFailure(set ? `Failed to save ${set.name}` : 'Failed to make the calendar set')(failure);
    }
  };

  const remove = () => {
    if (!set) return;
    onClose();
    const {id: _id, ...kept} = set;
    void deleteCalendarSet(set.id).then(
      () => showToast(`Deleted ${set.name}`, {label: 'Undo', run: () => void createCalendarSet(kept).catch(toastFailure(`Failed to put back ${set.name}`))}),
      toastFailure(`Failed to delete ${set.name}`),
    );
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    // Nothing reaches the menu or the page underneath; Esc cancels.
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  const check = (on: boolean | 'mixed', colour: string, label: ReactNode, onClick: () => void, extra?: string) => (
    <button type="button" role="checkbox" className={['calrow', extra].filter(Boolean).join(' ')} aria-checked={on} aria-pressed={on === true} style={{'--c': colour} as CSSProperties} onClick={onClick}>
      <span className={on === true ? 'chk' : on === 'mixed' ? 'chk mixed' : 'chk off'} />
      <span className="grow ell">{label}</span>
    </button>
  );

  return createPortal(
    <div {...{[SET_MODAL]: ''}}>
      <div className="csm-scrim" onPointerDown={onClose} />
      <form className="cal-set-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onKeyDown} onSubmit={event => void submit(event)} noValidate>
        <h2 className="csm-title" id={titleId}>{set ? 'Edit calendar set' : 'New calendar set'}</h2>

        <div className="csm-field">
          <label className="csm-label" htmlFor={`${titleId}-name`}>Name</label>
          <input ref={field} id={`${titleId}-name`} className="fld" type="text" placeholder="Work" maxLength={80} value={name} autoComplete="off"
            onChange={event => {
              setRefused(null);
              setName(event.target.value);
            }} />
          {error('name')}
        </div>

        <div className="csm-field">
          <span className="csm-label" id={`${titleId}-show`}>Show</span>
          <div className="csm-show" role="group" aria-labelledby={`${titleId}-show`}>
            {listed.map(calendar => {
              if (calendar.provider === 'todoist' && projects?.length) {
                const on = projects.filter(one => shows({kind: 'project', id: one.id})).length;
                const state = on === projects.length ? true : on === 0 ? false : 'mixed';
                return (
                  <div key={calendar.id} role="group" aria-label="Todoist">
                    {check(state, 'var(--ink2)', 'Todoist', () => toggle('hidden_projects', projects.map(one => one.id), state === false))}
                    {projects.map(one => (
                      <span key={one.id}>{check(shows({kind: 'project', id: one.id}), one.colour ? TODOIST_COLOURS[one.colour] : 'var(--ink2)', one.name,
                        () => toggle('hidden_projects', [one.id], !shows({kind: 'project', id: one.id})), 'cal-project')}</span>
                    ))}
                  </div>
                );
              }
              const on = shows({kind: 'calendar', id: calendar.id});
              return <span key={calendar.id}>{check(on, calendarColourVar(calendar.colour, 'var(--ink2)'), <CalendarName label={calendarLabel(calendar, listed, accounts)} />,
                () => toggle('hidden_calendars', [calendar.id], !on))}</span>;
            })}
          </div>
          {error('show')}
        </div>

        <div className="csm-field">
          <span className="csm-label">New items go to</span>
          <div className="csm-pair">
            <div className="csm-pick">
              <span className="csm-sub">Calendar</span>
              <Select label="Calendar" align="left" value={calendarId ?? 0} onChange={value => {
                setRefused(null);
                setCalendarId(value || null);
              }}
                options={[{value: 0, label: AS_IN_SETTINGS}, ...google.map(calendar => ({value: calendar.id, label: calendar.name, colour: calendar.colour, detail: calendarLabel(calendar, google, accounts).account}))]} />
            </div>
            {todoistListed && (
              <div className="csm-pick">
                <span className="csm-sub">Task list</span>
                <Select label="Task list" align="left" value={project ?? ''} onChange={value => {
                  setRefused(null);
                  setProject(value || null);
                }}
                  options={[{value: '', label: AS_IN_SETTINGS}, ...shownProjects.map(one => ({value: one.name, label: one.name, dot: one.colour ? TODOIST_COLOURS[one.colour] : 'var(--ink3)'}))]} />
              </div>
            )}
          </div>
          {error('calendar')}
          {error('project')}
        </div>

        <div className="csm-field">
          <span className="csm-label">Turn on automatically at</span>
          <div className="csm-zone">
            <Select label="Turn on automatically at" align="left" value={zone ?? ''} onChange={value => {
              setRefused(null);
              setZone(value || null);
            }}
              options={[{value: '', label: 'Never'}, ...zones.map(one => ({value: one.name, label: one.name})), ...(zoneGone ? [{value: zone, label: `${zone} (no longer in Home Assistant)`}] : [])]} />
          </div>
          {!zones.length && !zoneGone && <p className="csm-note">Zones come from Home Assistant</p>}
          {error('zone')}
        </div>

        <div className="csm-foot">
          {set && <button type="button" className="btn quiet csm-delete" onClick={remove}>Delete</button>}
          <span className="grow" />
          <button type="button" className="btn quiet" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn" disabled={saving || !name.trim()}>{set ? 'Save' : 'Create'}</button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
