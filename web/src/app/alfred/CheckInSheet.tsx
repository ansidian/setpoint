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
//
// Opened from anywhere by openCheckInSheet. On the desktop it's a dialog over a light scrim, as ⌘K
// sits (↑ ↓ move between the times, Esc or a press on the scrim closes it, Esc in Pick goes back);
// on the phone, a bottom sheet.
import type {CheckInOut, CheckInSheetInput, CheckInsOut, ItemOut} from '@setpoint/shared';
import {useEffect, useRef, useState, useSyncExternalStore} from 'react';
import type {KeyboardEvent as ReactKeyboardEvent, ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {serverNow, timeZone as zoneOf} from '../../api/auth.ts';
import {CHECK_INS_PATH, deleteCheckIn, setCheckIn} from '../../api/search.ts';
import {getCached, refresh, updateCached, useResource} from '../../api/client.ts';
import {conditionLine, taskCheckIn} from '../../logic/alfredPage.ts';
import {askAgainOptions, askAgainPickStart} from '../../logic/askAgain.ts';
import type {AskAgainChoice} from '../../logic/askAgain.ts';
import {instantAt, localDate} from '../../logic/format.ts';
import {scheduledWhen, snoozeWhen} from '../../logic/snooze.ts';
import {Icon} from '../../ui/Icon.tsx';
import {useFocusReturn} from '../../ui/focusReturn.ts';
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

let open: CheckInTarget | null = null;
const listeners = new Set<() => void>();
const set = (target: CheckInTarget | null) => {
  open = target;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Opens Check in on this on a task or an email. */
export const openCheckInSheet = (target: CheckInTarget) => set(target);

/**
 * Whether a task offers Check in on this: an open one of the user's own, not a subtask (whose menu is
 * its checklist row's), with no change on its way. A done task has nothing to wait for.
 */
export const offersCheckIn = (item: Pick<ItemOut, 'kind' | 'done' | 'read_only' | 'command' | 'parent_id'>) =>
  item.kind === 'task' && !item.done && !item.read_only && item.command === null && item.parent_id === null;

/** Opens it on a task: a repeating one by the day its open occurrence is due. */
export const checkInOnTask = (item: Pick<ItemOut, 'id' | 'title' | 'recurring' | 'due_date'>) =>
  openCheckInSheet({kind: 'task', item_id: item.id, title: item.title, day: item.recurring ? item.due_date : null});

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

/** The sheet, mounted once in the app. */
export function CheckInSheetHost() {
  const target = useSyncExternalStore(subscribe, () => open);
  const phone = usePhone();
  if (!target) return null;
  return <CheckInSheet key={target.kind === 'task' ? `t${target.item_id}` : `e${target.message_id}`} target={target} phone={phone} onClose={() => set(null)} />;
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

function CheckInSheet({target, phone, onClose}: {target: CheckInTarget; phone: boolean; onClose: () => void}) {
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
  return <CheckInDialog head={head} picking={picking} setPicking={setPicking} options={options} base={base} now={now} zone={zone} go={go} onClose={onClose} />;
}

function CheckInDialog({head, picking, setPicking, options, base, now, zone, go, onClose}: {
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
  // Opened, and back from Pick, the first time takes the focus.
  useEffect(() => {
    if (!picking) dialog.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [picking]);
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
      <div className="palette-scrim" onPointerDown={onClose} />
      <div ref={dialog} className="pop checkin-sheet" role="dialog" aria-label="Check in on this" onKeyDown={onKeyDown}>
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
