// Ask again: when a check-in runs again, picked from Tomorrow, In 3 days and Next week, each with
// its moment in `ink3` (logic/askAgain.ts: from today, at the hour it last ran), then Pick a time,
// which turns the choices into Change time's own day and time pickers with Save and Cancel. On the
// desktop it's a button and its menu, like Snooze's (↑ ↓ move, Esc or a press outside closes it,
// Esc in Pick goes back to the choices); on the phone the button opens a bottom sheet of the same
// choices. A pick hands the moment on (`onPick`), which the button's owner sends. Built to be shared
// by whatever sets a check-in's time again.
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {KeyboardEvent as ReactKeyboardEvent, SyntheticEvent} from 'react';
import {serverNow, timeZone as zoneOf} from '../../api/auth.ts';
import {checkInProblem} from '../../logic/alfredPage.ts';
import {askAgainOptions, askAgainPickStart, pickFirstDay, pickTime, pickTimes, readPickDay, readPickTimeOn} from '../../logic/askAgain.ts';
import {dayTitle} from '../../logic/calendar.ts';
import {clockLabel} from '../../logic/compose.ts';
import {instantAt, localDate, minutesOf} from '../../logic/format.ts';
import {inputTime, readInputTime} from '../../logic/nativeWhen.ts';
import {Icon} from '../../ui/Icon.tsx';
import {placeMenu} from '../../ui/popover.ts';
import {DateField, NativeField, TimeField} from '../calendar/Pickers.tsx';
import {BottomSheet, SheetChoice} from '../phone/BottomSheet.tsx';
import {toastFailure} from '../toast.ts';

const keep = (event: SyntheticEvent) => event.stopPropagation();

/**
 * Change time's fields: the Check-ins editor's day and time pickers, with Save and Cancel (Esc).
 * They offer only moments still to come (logic/askAgain.ts): the month greys out the days gone by,
 * the list holds today's times still ahead, a typed day or time gone by goes back, and a day picked
 * whose time has passed takes its first time still ahead. Save on the moment it started at only
 * leaves, unless `always`. On the `phone` they're iOS's own pickers, as the editor's (NativeField):
 * the day's offers none gone by, and a time gone by says so and holds Save back.
 */
export function CheckInTimeFields({dueAt, now, timeZone: zone, save, onDone, always = false, phone = false}: {
  dueAt: string;
  now: number;
  timeZone: string;
  save: (at: string) => Promise<void>;
  onDone: () => void;
  always?: boolean;
  phone?: boolean;
}) {
  const [date, setDate] = useState(() => localDate(dueAt, zone));
  const [minutes, setMinutes] = useState(() => minutesOf(dueAt, zone));
  const firstDay = pickFirstDay(now, zone);
  const pickDay = (day: string) => {
    setDate(day);
    setMinutes(pickTime(day, minutes, now, zone));
  };
  const [saving, setSaving] = useState(false);
  const at = instantAt(date, minutes, zone);
  const problem = checkInProblem('-', at, now);
  const changed = always || at !== dueAt;
  const today = localDate(now, zone);
  const go = () => {
    if (problem || saving) return;
    if (!changed) return onDone();
    setSaving(true);
    save(at).then(onDone, (failure: Error) => {
      setSaving(false);
      toastFailure('Failed to save')(failure);
    });
  };
  // Esc leaves it as it was (the pickers' own Esc closes them first).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape') return;
      event.preventDefault();
      onDone();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onDone]);
  return (
    <>
      <div className="prow checkin-when">
        {phone ? (
          <>
            <NativeField type="date" className="pick-date" label="Day" value={date} shown={dayTitle(date)} min={firstDay} onValue={pickDay} />
            <NativeField type="time" className="pick-time num" label="Time" value={inputTime(minutes)} shown={clockLabel(minutes)}
              onValue={value => {
                const picked = readInputTime(value);
                if (picked !== null) setMinutes(picked);
              }} />
          </>
        ) : (
          <>
            <DateField className="pick-date" label="Day" value={date} shown={dayTitle(date)} today={today} min={firstDay} read={text => readPickDay(text, now, zone)} onValue={pickDay} />
            <TimeField className="pick-time num" label="Time" value={minutes} choices={pickTimes(date, now, zone)} read={text => readPickTimeOn(date, text, minutes, now, zone)} onValue={setMinutes} />
          </>
        )}
      </div>
      {problem && changed && <span className="field-note alert" role="alert">{problem}</span>}
      <div className="chip-acts">
        <button type="button" className="btn" disabled={Boolean(problem) || saving} onClick={go}>Save</button>
        <button type="button" className="btn quiet" onClick={onDone}>Cancel</button>
      </div>
    </>
  );
}

/** Ask again's button, and its menu (desktop) or sheet (phone). `dueAt` is when it last ran. `small` on a list's row. */
export function AskAgain({dueAt, phone = false, small = false, onPick}: {dueAt: string; phone?: boolean; small?: boolean; onPick: (at: string) => Promise<void>}) {
  const [open, setOpen] = useState(false);
  const button = (
    <button className={small ? 'btn out sm' : 'btn out'} type="button" aria-haspopup={phone ? 'dialog' : 'menu'} aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon name="schedule" size={16} />Ask again
    </button>
  );
  if (phone) {
    return (
      <>
        {button}
        {open && <AskAgainSheet dueAt={dueAt} onPick={onPick} onClose={() => setOpen(false)} />}
      </>
    );
  }
  return (
    <span className="menu-anchor ask-again" onClick={keep} onMouseDown={keep}>
      {button}
      {open && <AskAgainMenu dueAt={dueAt} onPick={onPick} onClose={() => setOpen(false)} />}
    </span>
  );
}

function AskAgainMenu({dueAt, onPick, onClose}: {dueAt: string; onPick: (at: string) => Promise<void>; onClose: () => void}) {
  const zone = zoneOf();
  const [now] = useState(serverNow);
  const [picking, setPicking] = useState(false);
  const menu = useRef<HTMLDivElement | null>(null);
  const latest = useRef(onClose);
  useLayoutEffect(() => {
    latest.current = onClose;
  });
  // Listening from the moment it's on screen, so nothing that closes it can come first.
  useLayoutEffect(() => {
    const away = (event: PointerEvent) => !menu.current?.parentElement?.contains(event.target as Node) && latest.current();
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, []);
  // Opened, and back from Pick, the first choice takes the focus.
  useEffect(() => {
    if (!picking) menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [picking]);
  const onKeyDown = (event: ReactKeyboardEvent) => {
    event.stopPropagation();
    // Esc goes back from Pick (a picker's own list, open, takes it first), else closes the menu.
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      if (picking) setPicking(false);
      else onClose();
      return;
    }
    if (picking) return;
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const items = [...menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };
  const ref = (element: HTMLDivElement | null) => {
    menu.current = element;
    placeMenu(element);
  };
  const pick = (at: string) => {
    onClose();
    void onPick(at).catch(toastFailure('Failed to ask again'));
  };
  if (picking) {
    return (
      // Its own element (`key`), so it's placed again as it opens: it's wider than the choices, and
      // drawn into their element it kept their place and could run out past the left.
      <div key="pick" ref={ref} className="pop ask-again-pick" role="dialog" aria-label="Ask again at" onKeyDown={onKeyDown}>
        <div className="ask-again-title">Ask again at</div>
        <CheckInTimeFields dueAt={askAgainPickStart(dueAt, now, zone)} now={now} timeZone={zone} always save={at => onPick(at).then(onClose)} onDone={() => setPicking(false)} />
      </div>
    );
  }
  return (
    <div key="choices" ref={ref} className="pop menu snooze-list" role="menu" aria-label="Ask again" onKeyDown={onKeyDown}>
      {askAgainOptions(dueAt, now, zone).map(option => (
        <button key={option.choice} type="button" role="menuitem" className="menu-i" onClick={() => pick(option.at)}>
          <span className="grow">{option.label}</span>
          <span className="ink3 num">{option.when}</span>
        </button>
      ))}
      <button type="button" role="menuitem" className="menu-i" onClick={() => setPicking(true)}>
        <span className="grow">Pick a time…</span>
      </button>
    </div>
  );
}

function AskAgainSheet({dueAt, onPick, onClose}: {dueAt: string; onPick: (at: string) => Promise<void>; onClose: () => void}) {
  const zone = zoneOf();
  const [now] = useState(serverNow);
  const [picking, setPicking] = useState(false);
  if (picking) {
    return (
      <BottomSheet title="Ask again at" onClose={onClose}>
        <div className="ask-again-pick ph">
          <CheckInTimeFields dueAt={askAgainPickStart(dueAt, now, zone)} now={now} timeZone={zone} always phone save={onPick} onDone={onClose} />
        </div>
      </BottomSheet>
    );
  }
  return (
    <BottomSheet title="Ask again" onClose={onClose}>
      {askAgainOptions(dueAt, now, zone).map(option => (
        <SheetChoice key={option.choice} icon="schedule" label={option.label} detail={option.when}
          onChoose={() => void onPick(option.at).catch(toastFailure('Failed to ask again'))} />
      ))}
      {/* Not a choice: it keeps the sheet up, as its pickers. */}
      <button className="ph-bs-i" type="button" onClick={() => setPicking(true)}>
        <Icon name="calendar_month" /><span className="ell">Pick a time…</span>
      </button>
    </BottomSheet>
  );
}
