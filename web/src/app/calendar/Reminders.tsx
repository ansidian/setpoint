// The editor's Reminders row: a chip for each, and Add reminder's menu of presets with Custom… last.
// A preset's chip shows its words ("10 min before"). Any other shows the moment it goes off, with
// the offset quiet beside it. Custom… opens a date and a time under the row. The moment picked is
// kept as its offset from the item's moment, so it moves with the item. Past 4 weeks either side
// it's refused, saying why. A custom chip reopens it at its moment. On the phone the date and time are
// iOS's own pickers. A task with no date has no
// Add reminder, and says reminders need one. A reminder whose moment has gone by would never go off:
// its preset is greyed out ("Already passed") and Custom… refuses it, saying why. A repeating item
// isn't judged, since its later occurrences still remind.
import {useEffect, useRef, useState} from 'react';
import type {KeyboardEvent as ReactKeyboardEvent, ReactNode} from 'react';
import {dayTitle} from '../../logic/calendar.ts';
import {clockLabel, parseClock, parseDay, timeChoices} from '../../logic/compose.ts';
import {localDate, instantAt, minutesOf} from '../../logic/format.ts';
import {inputTime, readInputTime} from '../../logic/nativeWhen.ts';
import {customProblem, hasPassed, inOrder, offsetAt, relativeLine, REMINDER_MAX, REMINDER_PRESETS, reminderMoment, reminderWords} from '../../logic/reminders.ts';
import {Icon} from '../../ui/Icon.tsx';
import {useNow} from '../clock.ts';
import {DateField, NativeField, TimeField} from './Pickers.tsx';

export interface RemindersRowProps {
  reminders: number[];
  // The instant (ms) they count from, or null for a task with no date.
  anchor: number | null;
  // What Custom… counts from, said for a task without a time ("Counts from 9:00 AM").
  countsFrom: string | null;
  timeZone: string;
  today: string;
  menuOpen: boolean;
  menuRef: (menu: HTMLElement | null) => void;
  onMenu: (open: boolean) => void;
  onChange: (reminders: number[]) => void;
  // Time to Leave's chip and its menu item, an event's.
  chips?: ReactNode;
  // The glyph's class: the line's reminder tint when the line set some.
  glyph?: string;
  menuItems?: ReactNode;
  // The phone's: Custom…'s day and time are iOS's own pickers (NativeField).
  native?: boolean;
  // A repeating item: its later occurrences still remind, so a moment gone by isn't judged.
  repeats?: boolean;
}

/** The moment being picked, and the reminder it replaces (null for a new one). */
interface Picking {
  replaces: number | null;
  date: string;
  minutes: number;
}

export function RemindersRow({reminders, anchor, countsFrom, timeZone, today, menuOpen, menuRef, onMenu, onChange, chips, menuItems, glyph, native = false, repeats = false}: RemindersRowProps) {
  const now = useNow();
  const passed = (minutes: number) => !repeats && anchor !== null && hasPassed(anchor, minutes, now);
  const [picking, setPicking] = useState<Picking | null>(null);
  const dateField = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  // Closed, focus goes back to Add reminder (or the editor, with no room for more), so ⌘Enter and Esc keep working.
  const close = () => {
    (addButton.current ?? dateField.current?.closest<HTMLElement>('form'))?.focus();
    setPicking(null);
  };
  const openAt = (replaces: number | null) => {
    if (anchor === null) return;
    const moment = reminderMoment(anchor, replaces ?? 0);
    setPicking({replaces, date: localDate(moment, timeZone), minutes: minutesOf(moment, timeZone)});
  };
  // Opened, the date takes focus, so Esc and typing go to the picker. iOS's own pickers wait for a tap.
  const opened = picking !== null;
  useEffect(() => {
    if (opened && !native) dateField.current?.querySelector('input')?.focus();
  }, [opened, native]);

  const offset = picking && anchor !== null ? offsetAt(anchor, Date.parse(instantAt(picking.date, picking.minutes, timeZone))) : null;
  // One it already had, kept as it was, isn't judged.
  const problem = offset === null ? null : customProblem(offset, offset !== picking?.replaces && passed(offset));
  const commit = () => {
    if (!picking || offset === null || problem) return;
    onChange(inOrder([...reminders.filter(one => one !== picking.replaces), offset]));
    close();
  };
  const onKeyDown = (event: ReactKeyboardEvent) => {
    // The fields' own lists take Esc first. Then it closes the picker, not the editor.
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.defaultPrevented && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      commit();
    }
  };

  return (
    <>
      <Icon name="notifications" size={17} className={glyph} />
      <div className="prow reminders">
        {inOrder(reminders).map(minutes => {
          const words = reminderWords(minutes, anchor, timeZone);
          return (
            <span key={minutes} className={`qchip${words.custom ? ' custom' : ''}`}>
              {words.custom && anchor !== null ? (
                <button type="button" className="qchip-open num" aria-label={`Change reminder ${words.text}, ${words.quiet}`} onClick={() => openAt(minutes)}>
                  {words.text}<span className="ink3">{words.quiet}</span>
                </button>
              ) : <span className="num">{words.text}</span>}
              <button type="button" className="x" aria-label="Remove reminder" onClick={() => {
                if (picking?.replaces === minutes) setPicking(null);
                onChange(reminders.filter(one => one !== minutes));
              }}><Icon name="close" size={14} /></button>
            </span>
          );
        })}
        {chips}
        {anchor === null && <span className="ink3 none">Reminders need a date</span>}
        {/* A task with no date has no moment to count from, so none can be added. */}
        {anchor !== null && reminders.length < REMINDER_MAX && (
          <span className="menu-host">
            <button ref={addButton} type="button" className="ibtn sm" aria-label="Add reminder" aria-expanded={menuOpen} onClick={() => onMenu(!menuOpen)}><Icon name="add" size={16} /></button>
            {menuOpen && (
              <div ref={menuRef} className="pop menu" role="menu">
                {REMINDER_PRESETS.filter(minutes => !reminders.includes(minutes)).map(minutes => (
                  <button key={minutes} type="button" role="menuitem" className="menu-i" aria-disabled={passed(minutes) || undefined} data-tip={passed(minutes) ? 'Already passed' : undefined} onClick={() => {
                    if (passed(minutes)) return;
                    onChange(inOrder([...reminders, minutes]));
                    onMenu(false);
                  }}>{reminderWords(minutes, anchor, timeZone).text}</button>
                ))}
                {menuItems}
                {anchor !== null && (
                  <button type="button" role="menuitem" className="menu-i" onClick={() => {
                    openAt(null);
                    onMenu(false);
                  }}>Custom…{countsFrom && <span className="ink3">{countsFrom}</span>}</button>
                )}
              </div>
            )}
          </span>
        )}
      </div>
      {picking && (
        <>
          <span />
          <div className="prow custom-reminder" role="group" aria-label="Custom reminder" onKeyDown={onKeyDown}>
            <div ref={dateField} className="custom-date">
              {native
                ? <NativeField type="date" className="date" label="Reminder date" value={picking.date} shown={dayTitle(picking.date)} onValue={date => setPicking({...picking, date})} />
                : <DateField className="date" label="Reminder date" value={picking.date} shown={dayTitle(picking.date)} today={today}
                  read={text => parseDay(text, today)} onValue={date => setPicking({...picking, date})} />}
            </div>
            {native
              ? <NativeField type="time" className="time num" label="Reminder time" value={inputTime(picking.minutes)} shown={clockLabel(picking.minutes)}
                onValue={value => {
                  const minutes = readInputTime(value);
                  if (minutes !== null) setPicking({...picking, minutes});
                }} />
              : <TimeField className="time num" label="Reminder time" value={picking.minutes} choices={timeChoices()}
                read={text => parseClock(text, picking.minutes)} onValue={minutes => setPicking({...picking, minutes})} />}
            <button type="button" className="btn sm" disabled={!!problem} onClick={commit}>{picking.replaces === null ? 'Add' : 'Done'}</button>
            {native
              ? <button type="button" className="btn quiet sm" aria-label="Cancel custom reminder" onClick={close}>Cancel</button>
              : <button type="button" className="ibtn sm" aria-label="Cancel custom reminder" data-tip="Cancel · Esc" onClick={close}><Icon name="close" size={16} /></button>}
          </div>
          <span />
          {/* How far the moment is from the item's, and what that counts from. Or why it can't be. */}
          <span className={`field-note num${problem ? ' alert' : ' ink3'}`} role={problem ? 'alert' : undefined}>
            {problem ?? [offset !== null ? relativeLine(offset) : null, countsFrom].filter(Boolean).join(' · ')}
          </span>
        </>
      )}
    </>
  );
}
