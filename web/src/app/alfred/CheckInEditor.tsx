// An upcoming check-in's editor, the calendar editor's shell in the right pane (on the phone, its
// full-screen sheet with Save in the top bar): what Alfred will check, its day and time (the
// editor's own day and time pickers), the task it's skipped for when asked "only if it's not done",
// its chat, and the user's words with when they said them. A reminder's says what to remind them of.
// Save (⌘Enter) keeps the change; Cancel (Esc) or × leaves it. Delete takes it off at once, its
// toast's Undo bringing it back (it's deleted once the toast goes).
import type {CheckInOut, CheckInsOut} from '@setpoint/shared';
import {useEffect, useRef, useState} from 'react';
import type {FormEvent} from 'react';
import {timeZone as zoneOf} from '../../api/auth.ts';
import {refresh, updateCached} from '../../api/client.ts';
import {CHECK_INS_PATH, changeCheckIn, deleteCheckIn} from '../../api/search.ts';
import {askedWords, checkInProblem, conditionLine, isReminder, pastWhen} from '../../logic/alfredPage.ts';
import {dayTitle} from '../../logic/calendar.ts';
import {clockLabel, parseClock, parseDay, timeChoices} from '../../logic/compose.ts';
import {instantAt, localDate, minutesOf} from '../../logic/format.ts';
import {inputTime, readInputTime} from '../../logic/nativeWhen.ts';
import {Icon} from '../../ui/Icon.tsx';
import {DateField, NativeField, TimeField} from '../calendar/Pickers.tsx';
import {useNow} from '../clock.ts';
import {Sheet} from '../phone/Sheet.tsx';
import {navigate} from '../router.ts';
import {showToast, toastFailure} from '../toast.ts';
import {chatRoute, refreshChats} from './chats.ts';
import '../calendar/editor.css';

/**
 * Delete with Undo: it leaves the list at once, and goes once the toast does. Alfred's answer's
 * card cancels with it too, saying so (`words`), and hears of the Undo and of the delete.
 */
export function removeCheckIn(checkIn: CheckInOut, {words = 'Deleted check-in', onUndo, onGone}: {words?: string; onUndo?: () => void; onGone?: () => void} = {}) {
  const before = structuredClone(checkIn);
  let undone = false;
  updateCached<CheckInsOut>(CHECK_INS_PATH, data => ({...data, upcoming: data.upcoming.filter(one => one.check_in_id !== checkIn.check_in_id)}));
  showToast(words, {label: 'Undo', run: () => {
    undone = true;
    updateCached<CheckInsOut>(CHECK_INS_PATH, data => ({...data, upcoming: [...data.upcoming, before].sort((a, b) => a.due_at.localeCompare(b.due_at))}));
    onUndo?.();
  }}, null, () => {
    if (undone) return;
    deleteCheckIn(checkIn.check_in_id).then(() => {
      void refresh(CHECK_INS_PATH);
      refreshChats();
      onGone?.();
    }, (failure: Error) => {
      void refresh(CHECK_INS_PATH);
      onUndo?.();
      toastFailure('Failed to delete')(failure);
    });
  });
}

export function CheckInEditor({checkIn, sheet = false, onClose}: {checkIn: CheckInOut; sheet?: boolean; onClose: () => void}) {
  const zone = zoneOf();
  const now = useNow();
  const [what, setWhat] = useState(checkIn.what);
  const [date, setDate] = useState(() => localDate(checkIn.due_at, zone));
  const [minutes, setMinutes] = useState(() => minutesOf(checkIn.due_at, zone));
  const [saving, setSaving] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const dueAt = instantAt(date, minutes, zone);
  const reminder = isReminder(checkIn);
  const problem = checkInProblem(what, dueAt, now, reminder);
  const changed = what.trim() !== checkIn.what || dueAt !== checkIn.due_at;
  const today = localDate(now, zone);
  // "Only if it's not done": the task it names, or that it's done and it's skipped.
  const condition = conditionLine(checkIn, now, zone);

  const save = () => {
    if (problem || saving) return;
    if (!changed) return onClose();
    setSaving(true);
    changeCheckIn(checkIn.check_in_id, {...(what.trim() !== checkIn.what ? {what: what.trim()} : {}), ...(dueAt !== checkIn.due_at ? {due_at: dueAt} : {})}).then(() => {
      void refresh(CHECK_INS_PATH);
      refreshChats();
      showToast('Saved check-in');
      onClose();
    }, (failure: Error) => {
      setSaving(false);
      toastFailure('Failed to save')(failure);
    });
  };
  const remove = () => {
    removeCheckIn(checkIn);
    onClose();
  };

  // ⌘Enter saves, Esc leaves it as it was (the pickers' own Esc closes them first).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        save();
      } else if (event.key === 'Escape' && !sheet) {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const fields = (
    <div className="ed-scroll">
      <div className="eg alf-eg">
        <span />
        <span className="flabel">{reminder ? 'What to remind you of' : 'What Alfred will check'}</span>
        <Icon name="auto_awesome" size={17} alfred />
        <label className="field area">
          <textarea aria-label={reminder ? 'What to remind you of' : 'What Alfred will check'} rows={3} value={what} maxLength={500} onChange={event => setWhat(event.target.value)} />
        </label>
      </div>
      <div className="eg">
        <Icon name="schedule" size={17} className="g-when" />
        {/* On the phone, iOS's own pickers, as the calendar editor's. */}
        <div className="prow">
          {sheet ? (
            <>
              <NativeField type="date" className="date" label="Day" value={date} shown={dayTitle(date)} onValue={setDate} />
              <NativeField type="time" className="time num" label="Time" value={inputTime(minutes)} shown={clockLabel(minutes)}
                onValue={value => {
                  const picked = readInputTime(value);
                  if (picked !== null) setMinutes(picked);
                }} />
            </>
          ) : (
            <>
              <DateField className="date" label="Day" value={date} shown={dayTitle(date)} today={today} read={text => parseDay(text, today)} onValue={setDate} />
              <TimeField className="time num" label="Time" value={minutes} choices={timeChoices()} read={text => parseClock(text, minutes)} onValue={setMinutes} />
            </>
          )}
        </div>
        {problem && changed && <><span /><span className="field-note alert" role="alert">{problem}</span></>}
      </div>
      {condition && (
        <div className="eg">
          <Icon name="task_alt" size={17} />
          <span className="alf-asked">{checkIn.held ? `Skipped · ${condition}` : condition}</span>
        </div>
      )}
      {(checkIn.chat ?? checkIn.run) && (
        <div className="eg">
          <Icon name="forum" size={17} />
          <button type="button" className="field alf-chat-link" onClick={() => {
            const chat = checkIn.chat ?? checkIn.run!;
            navigate(chatRoute(chat.conversation_id, chat.archived));
          }}><span className="grow ell">{(checkIn.chat ?? checkIn.run)!.name}</span><Icon name="chevron_right" size={16} /></button>
        </div>
      )}
      <div className="eg">
        <Icon name="person" size={17} />
        <span className="alf-asked">{askedWords(checkIn)} <span className="ink3">· {pastWhen(checkIn.asked_at, now, zone)}</span></span>
      </div>
      {/* One set with Check in on this: the user's own note, when they wrote one. */}
      {(checkIn.set_from === 'task' || checkIn.set_from === 'email') && checkIn.note && (
        <div className="eg">
          <Icon name="edit_note" size={17} />
          <span className="alf-asked">{checkIn.note}</span>
        </div>
      )}
    </div>
  );

  if (sheet) {
    return (
      <Sheet title={reminder ? 'Reminder' : 'Check-in'} onClose={onClose} action={{label: 'Save', onClick: save, disabled: Boolean(problem) || saving}}>
        <form className="editor ph-editor alf-editor" onSubmit={(event: FormEvent) => event.preventDefault()}>
          {fields}
          <div className="ed-foot"><button type="button" className="btn quiet danger" onClick={remove}><Icon name="delete" size={16} />Delete check-in</button></div>
        </form>
      </Sheet>
    );
  }
  return (
    <form ref={form} className="rpane editor alf-editor" aria-label="Check-in" onSubmit={(event: FormEvent) => {
      event.preventDefault();
      save();
    }}>
      <div className="ed-head">
        <span className="grow ed-title">{reminder ? 'Reminder' : 'Check-in'}</span>
        <button type="button" className="ibtn" aria-label="Delete check-in" data-hint="e" data-tip="Delete · E" onClick={remove}><Icon name="delete" /></button>
        <button type="button" className="ibtn" aria-label="Close editor" data-tip="Close · Esc" onClick={onClose}><Icon name="close" /></button>
      </div>
      {fields}
      <div className="ed-foot">
        <button type="submit" className="btn" disabled={Boolean(problem) || saving}>Save<span className="kbd">⌘Enter</span></button>
        <button type="button" className="btn quiet" onClick={onClose}>Cancel<span className="kbd">Esc</span></button>
      </div>
    </form>
  );
}
