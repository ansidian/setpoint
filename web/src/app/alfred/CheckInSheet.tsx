// Check in on this: a check-in set from a task or an email with no model call, Setpoint resting it
// on exactly that thing (server alfred/sheetCheckIn.ts). It names what it's on, then a task's "Only
// if it's not done" switch (on, the line saying what skips it: "Skipped if Pay rent is done first",
// a repeating task by its occurrence's day) or an email's question (whether its thread has had a
// reply), an optional note, and Ask again's own times: Tomorrow, In 3 days and Next week at 9:00 AM
// (a new check-in's hour, as Alfred's with no time named), then Pick a time, its day and time
// pickers. A time sets it at once, said in a toast whose Undo deletes it.
//
// A task with an upcoming check-in says so instead: its detail's clock lit, with a line "Checking in
// Sat 9:00 AM", and its menu's row "Check-in · Sat 9:00 AM", either opening that check-in's editor.
// An email with one says so the same way in its menu's and ⌘K's row.
//
// Opened from anywhere by openCheckInSheet. On the desktop it's a popup placed by how it was opened:
// from a right-click menu's row, where that menu was, at the pointer, as the menu itself is placed
// (logic/contextMenu.ts › placeMenuAt); from a button (the task detail's clock), under that button
// (placeUnder). Near an edge it opens the other way or moves in, staying wholly on screen, and grows
// from its anchor's corner. Anchored it has no scrim: a press outside it, a scroll or the window
// resizing closes it, as the right-click menu. With no anchor (from ⌘K) it's centred over a light
// scrim, as ⌘K sits, a press on the scrim closing it. Either way ↑ ↓ move between the times, Esc
// closes it and Esc in Pick goes back. On the phone, a bottom sheet.
import type {CheckInOut, CheckInSheetInput, CheckInsOut, ItemOut, MessageRowOut} from '@setpoint/shared';
import {useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';
import type {KeyboardEvent as ReactKeyboardEvent, ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {serverNow, timeZone as zoneOf} from '../../api/auth.ts';
import {CHECK_INS_PATH, deleteCheckIn, setCheckIn} from '../../api/search.ts';
import {getCached, refresh, updateCached, useResource} from '../../api/client.ts';
import {conditionLine, emailCheckIn, taskCheckIn} from '../../logic/alfredPage.ts';
import {askAgainOptions, askAgainPickStart} from '../../logic/askAgain.ts';
import type {AskAgainChoice} from '../../logic/askAgain.ts';
import {placeMenuAt, placeUnder} from '../../logic/contextMenu.ts';
import type {MenuPlace} from '../../logic/contextMenu.ts';
import {conversationIds} from '../../logic/conversation.ts';
import {instantAt, localDate} from '../../logic/format.ts';
import {scheduledWhen, snoozeWhen} from '../../logic/snooze.ts';
import {Icon} from '../../ui/Icon.tsx';
import {useFocusReturn} from '../../ui/focusReturn.ts';
import {pickedFrom, zoom} from '../ContextMenu.tsx';
import type {MenuAction} from '../ContextMenu.tsx';
import {BottomSheet, SheetChoice} from '../phone/BottomSheet.tsx';
import {navigate} from '../router.ts';
import {usePhone} from '../Phone.tsx';
import {Switch} from '../settings/parts.tsx';
import {showToast, toastFailure} from '../toast.ts';
import {CheckInTimeFields} from './AskAgain.tsx';

/** What the sheet is on: an open task (a repeating one by the day its open occurrence is due), or an email. */
export type CheckInTarget =
  | {kind: 'task'; item_id: number; title: string; day: string | null}
  | {kind: 'email'; message_id: number; subject: string};

// A new check-in's hour when none is picked: 9:00 AM, as Alfred's (server domain/checkInTime.ts).
const DEFAULT_MINUTES = 9 * 60;

/**
 * Where it opens from, in the page's pixels: a right-click menu's point, or a button (its box, and the
 * button itself, whose press then doesn't count as one outside).
 */
export type CheckInAnchor = {x: number; y: number} | {under: {left: number; right: number; top: number; bottom: number}; opener: Element};

/** A button as an anchor: its box as it is now, in the page's pixels. */
export const under = (button: Element): CheckInAnchor => {
  const box = button.getBoundingClientRect();
  const z = zoom();
  return {under: {left: box.left / z, right: box.right / z, top: box.top / z, bottom: box.bottom / z}, opener: button};
};

interface Open {
  target: CheckInTarget;
  anchor: CheckInAnchor | null;
  n: number;
}

let open: Open | null = null;
let opened = 0;
const listeners = new Set<() => void>();
const set = (next: Open | null) => {
  open = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Closes it, wherever it was opened. */
export const closeCheckInSheet = () => set(null);

/**
 * Opens Check in on this on a task or an email, from `anchor`, else from the right-click menu whose
 * row opened it, else centred. Its button pressed again while it's open from there closes it.
 */
export const openCheckInSheet = (target: CheckInTarget, anchor: CheckInAnchor | null = pickedFrom()) => {
  if (open && anchor && 'opener' in anchor && open.anchor && 'opener' in open.anchor && open.anchor.opener === anchor.opener) return set(null);
  set({target, anchor, n: ++opened});
};

/**
 * Whether a task offers Check in on this: an open one of the user's own, not a subtask (whose menu is
 * its checklist row's), with no change on its way. A done task has nothing to wait for.
 */
export const offersCheckIn = (item: Pick<ItemOut, 'kind' | 'done' | 'read_only' | 'command' | 'parent_id'>) =>
  item.kind === 'task' && !item.done && !item.read_only && item.command === null && item.parent_id === null;

/** Opens it on a task: a repeating one by the day its open occurrence is due. */
export const checkInOnTask = (item: Pick<ItemOut, 'id' | 'title' | 'recurring' | 'due_date'>, anchor?: CheckInAnchor) =>
  openCheckInSheet({kind: 'task', item_id: item.id, title: item.title, day: item.recurring ? item.due_date : null}, anchor);

/** A task's upcoming check-in, from the check-ins Setpoint has loaded. */
export const useTaskCheckIn = (item: Pick<ItemOut, 'id' | 'kind'>) => {
  const {data} = useResource<CheckInsOut>(item.kind === 'task' ? CHECK_INS_PATH : null);
  return item.kind === 'task' ? taskCheckIn(data?.upcoming, item.id) : null;
};

/** Opens a check-in's editor in Alfred › Check-ins. */
export const openCheckIn = (checkIn: Pick<CheckInOut, 'check_in_id'>) => navigate({page: 'alfred', section: 'check-ins', open: checkIn.check_in_id});

/** When a task's check-in is due, as its detail and row say it: "Sat 9:00 AM", "Tomorrow 9:00 AM". */
export const checkInWhen = (checkIn: Pick<CheckInOut, 'due_at'>) => snoozeWhen(checkIn.due_at, serverNow(), zoneOf());

/** Its detail's line, as the toast said it: "Checking in Sat 9:00 AM", "Checking in tomorrow 9:00 AM". */
export const checkingIn = (checkIn: Pick<CheckInOut, 'due_at'>) => `Checking in ${scheduledWhen(checkIn.due_at, serverNow(), zoneOf())}`;

/** A task's right-click row: its upcoming check-in, opening it, or Check in on this where it offers one. */
export function checkInRow(item: ItemOut): MenuAction[] {
  const existing = item.kind === 'task' ? taskCheckIn(getCached<CheckInsOut>(CHECK_INS_PATH)?.upcoming, item.id) : null;
  if (existing) return [{id: 'check-in', label: `Check-in · ${checkInWhen(existing)}`, icon: 'schedule', run: () => openCheckIn(existing)}];
  return offersCheckIn(item) ? [{id: 'check-in', label: 'Check in on this', icon: 'schedule', run: () => checkInOnTask(item)}] : [];
}

/**
 * An email's right-click and ⌘K row: its conversation's upcoming check-in, opening it, or Check in on
 * this, set on the email itself. `keywords` are the words ⌘K finds either by; `conversation` the
 * conversation's emails, the row's thread's unless the reader names them.
 */
export function emailCheckInRow(row: Pick<MessageRowOut, 'id' | 'subject' | 'thread'>, keywords: string, conversation = conversationIds(row)): MenuAction {
  const existing = emailCheckIn(getCached<CheckInsOut>(CHECK_INS_PATH)?.upcoming, conversation);
  if (existing) return {id: 'check-in', group: 'make', label: `Check-in · ${checkInWhen(existing)}`, icon: 'schedule', keywords, run: () => openCheckIn(existing)};
  return {id: 'check-in', group: 'make', label: 'Check in on this', icon: 'schedule', keywords, run: () => openCheckInSheet({kind: 'email', message_id: row.id, subject: row.subject})};
}

/** The sheet, mounted once in the app. */
export function CheckInSheetHost() {
  const shown = useSyncExternalStore(subscribe, () => open);
  const phone = usePhone();
  if (!shown) return null;
  return <CheckInSheet key={shown.n} target={shown.target} anchor={shown.anchor} phone={phone} onClose={closeCheckInSheet} />;
}

/** Sets the check-in at once, said in a toast whose Undo deletes it (once it's there, if it's on its way). */
function send(input: CheckInSheetInput) {
  const setting = setCheckIn(input).then(made => {
    updateCached<CheckInsOut>(CHECK_INS_PATH, data => ({...data, upcoming: [...data.upcoming, made].sort((a, b) => a.due_at.localeCompare(b.due_at))}));
    void refresh(CHECK_INS_PATH);
    return made;
  });
  setting.catch(toastFailure('Failed to check in'));
  showToast(`Checking in ${scheduledWhen(input.due_at, serverNow(), zoneOf())}`, {label: 'Undo', run: () => {
    // One that failed to set has nothing to undo.
    void setting.then(made => {
      updateCached<CheckInsOut>(CHECK_INS_PATH, data => ({...data, upcoming: data.upcoming.filter(one => one.check_in_id !== made.check_in_id)}));
      return deleteCheckIn(made.check_in_id).then(() => void refresh(CHECK_INS_PATH), (failure: Error) => {
        void refresh(CHECK_INS_PATH);
        toastFailure('Failed to undo')(failure);
      });
    }, () => undefined);
  }});
}

function CheckInSheet({target, anchor, phone, onClose}: {target: CheckInTarget; anchor: CheckInAnchor | null; phone: boolean; onClose: () => void}) {
  const zone = zoneOf();
  const [now] = useState(serverNow);
  const [note, setNote] = useState('');
  const [onlyIfNotDone, setOnlyIfNotDone] = useState(true);
  const [picking, setPicking] = useState(false);
  // Ask again's times, counted from a check-in due at 9:00 AM.
  const base = instantAt(localDate(now, zone), DEFAULT_MINUTES, zone);
  const options = askAgainOptions(base, now, zone);
  const from: CheckInSheetInput['from'] = target.kind === 'task' ? {kind: 'task', item_id: target.item_id} : {kind: 'email', message_id: target.message_id};
  const go = (choice: AskAgainChoice | 'pick', at: string) => {
    onClose();
    send({from, choice, due_at: at, note: note.trim(), ...(target.kind === 'task' ? {only_if_not_done: onlyIfNotDone} : {})});
  };
  const skippedIf = target.kind === 'task' ? conditionLine({condition: [{title: target.title, day: target.day}], held: false, status: 'upcoming', closed_as: null}, now, zone) : null;

  const head = (
    <div className="checkin-sheet-head">
      <div className="checkin-sheet-on">
        <Icon name={target.kind === 'task' ? 'task_alt' : 'mail'} size={16} />
        <span className="grow ell">{target.kind === 'task' ? target.title : target.subject || '(no subject)'}</span>
      </div>
      {target.kind === 'task' ? (
        <label className="checkin-sheet-if">
          <span className="lines grow">
            <span className="t">Only if it’s not done</span>
            <span className="s">{onlyIfNotDone ? skippedIf : 'Checks whatever its state'}</span>
          </span>
          <Switch on={onlyIfNotDone} label="Only if it’s not done" onChange={setOnlyIfNotDone} />
        </label>
      ) : (
        <div className="checkin-sheet-if"><span className="s">Asks whether its thread has had a reply</span></div>
      )}
      <input className="field checkin-sheet-note" type="text" value={note} maxLength={500} placeholder="Note (optional)" aria-label="Note"
        onChange={event => setNote(event.target.value)} />
    </div>
  );

  if (phone) {
    if (picking) {
      return (
        <BottomSheet title="Check in at" onClose={onClose}>
          <div className="ask-again-pick ph">
            <CheckInTimeFields dueAt={askAgainPickStart(base, now, zone)} now={now} timeZone={zone} always phone save={async at => go('pick', at)} onDone={onClose} />
          </div>
        </BottomSheet>
      );
    }
    return (
      <BottomSheet title="Check in on this" onClose={onClose}>
        <div className="checkin-sheet ph">{head}</div>
        {options.map(option => <SheetChoice key={option.choice} icon="schedule" label={option.label} detail={option.when} onChoose={() => go(option.choice, option.at)} />)}
        {/* Not a choice: it keeps the sheet up, as its pickers. */}
        <button className="ph-bs-i" type="button" onClick={() => setPicking(true)}>
          <Icon name="calendar_month" /><span className="ell">Pick a time…</span>
        </button>
      </BottomSheet>
    );
  }
  return <CheckInDialog anchor={anchor} head={head} picking={picking} setPicking={setPicking} options={options} base={base} now={now} zone={zone} go={go} onClose={onClose} />;
}

function CheckInDialog({anchor, head, picking, setPicking, options, base, now, zone, go, onClose}: {
  anchor: CheckInAnchor | null;
  head: ReactNode;
  picking: boolean;
  setPicking: (picking: boolean) => void;
  options: ReturnType<typeof askAgainOptions>;
  base: string;
  now: number;
  zone: string;
  go: (choice: AskAgainChoice | 'pick', at: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  useFocusReturn();
  // Anchored: placed once measured, before it's drawn, and again whenever its height changes (Pick,
  // a line rewrapping) from the same anchor. The side it first opened to stays its entrance's corner.
  const [place, setPlace] = useState<MenuPlace | null>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!anchor || !element) return;
    const measure = () => {
      const z = zoom();
      const size = {width: element.offsetWidth, height: element.offsetHeight};
      const viewport = {width: window.innerWidth / z, height: window.innerHeight / z};
      const next = 'under' in anchor ? placeUnder(anchor.under, size, viewport) : placeMenuAt(anchor, size, viewport);
      setPlace(was => was ? {...next, right: was.right, up: was.up} : next);
    };
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(element);
    return () => sizes.disconnect();
  }, [anchor]);
  // Anchored, a press outside it (but on its button, which toggles it), a scroll outside it or the
  // window resizing closes it, as the right-click menu: it belongs to where it was opened.
  useEffect(() => {
    if (!anchor) return;
    const opener = 'opener' in anchor ? anchor.opener : null;
    const press = (event: PointerEvent) => {
      const at = event.target as Node;
      if (!dialog.current?.contains(at) && !opener?.contains(at)) onClose();
    };
    const away = (event: Event) => {
      if (event.type === 'scroll' && dialog.current?.contains(event.target as Node)) return;
      onClose();
    };
    document.addEventListener('pointerdown', press);
    window.addEventListener('scroll', away, true);
    window.addEventListener('resize', away);
    return () => {
      document.removeEventListener('pointerdown', press);
      window.removeEventListener('scroll', away, true);
      window.removeEventListener('resize', away);
    };
  }, [anchor, onClose]);
  // Once it shows (a hidden element can't take focus), and back from Pick, the first time takes the focus.
  const shown = !anchor || place !== null;
  useEffect(() => {
    if (shown && !picking) dialog.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [picking, shown]);
  const onKeyDown = (event: ReactKeyboardEvent) => {
    event.stopPropagation();
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      if (picking) setPicking(false);
      else onClose();
      return;
    }
    if (picking || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    const items = [...dialog.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };
  return createPortal(
    <>
      {!anchor && <div className="palette-scrim" onPointerDown={onClose} />}
      <div ref={dialog} className={anchor ? 'pop checkin-sheet at' : 'pop checkin-sheet'} role="dialog" aria-label="Check in on this" onKeyDown={onKeyDown}
        data-right={place?.right ? '' : undefined} data-up={place?.up ? '' : undefined}
        style={anchor ? place ? {left: place.left, top: place.top} : {visibility: 'hidden'} : undefined}>
        <div className="ask-again-title">Check in on this</div>
        {head}
        <div className="menu-sep" role="separator" />
        {picking ? (
          <div className="checkin-sheet-pick">
            <CheckInTimeFields dueAt={askAgainPickStart(base, now, zone)} now={now} timeZone={zone} always save={async at => go('pick', at)} onDone={() => setPicking(false)} />
          </div>
        ) : (
          <div className="checkin-sheet-times" role="menu" aria-label="When">
            {options.map(option => (
              <button key={option.choice} type="button" role="menuitem" className="menu-i" onClick={() => go(option.choice, option.at)}>
                <span className="grow">{option.label}</span>
                <span className="ink3 num">{option.when}</span>
              </button>
            ))}
            <button type="button" role="menuitem" className="menu-i" onClick={() => setPicking(true)}>
              <span className="grow">Pick a time…</span>
            </button>
          </div>
        )}
      </div>
    </>,
    document.body,
  );
}
