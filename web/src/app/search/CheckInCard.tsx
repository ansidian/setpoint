// A check-in Alfred set up, in his answer, beside his draft's card and the proposal chip and from
// their pieces: what he'll check and when it runs, then Change time and Cancel. Change time puts the
// Check-ins editor's own day and time pickers in the card's when line, with Save and Cancel; Cancel
// takes it off at once, the toast's Undo bringing it back (it's deleted once the toast goes). It
// reads the check-in as it is now, refreshed on the `alfred` live event, so it says when its time
// was changed (here or in Check-ins), when it ran and what he found (Open conversation and Done
// while that waits to be read), when it closed quietly, and when it was cancelled or deleted. Once
// cancelled or deleted it's muted, with nothing to press.
import type {AnswerCheckInOut} from '@setpoint/shared';
import {useEffect, useState} from 'react';
import {refresh, useResource} from '../../api/client.ts';
import {answerCheckInPath, CHECK_INS_PATH, changeCheckIn} from '../../api/search.ts';
import {checkInCardLine, checkInProblem} from '../../logic/alfredPage.ts';
import {dayTitle} from '../../logic/calendar.ts';
import {parseClock, parseDay, timeChoices} from '../../logic/compose.ts';
import {fullTimestamp, instantAt, localDate, minutesOf} from '../../logic/format.ts';
import {snoozeWhen} from '../../logic/snooze.ts';
import {Icon} from '../../ui/Icon.tsx';
import {chatRoute, markDone, refreshChats} from '../alfred/chats.ts';
import {removeCheckIn} from '../alfred/CheckInEditor.tsx';
import {DateField, TimeField} from '../calendar/Pickers.tsx';
import {navigate} from '../router.ts';
import {showToast, toastFailure} from '../toast.ts';
import {useFindMark} from './find.ts';

export function CheckInCard({card: given, now, timeZone: zone, phone = false, onOpenChat}: {card: AnswerCheckInOut; now: number; timeZone: string; phone?: boolean; onOpenChat?: () => void}) {
  const path = answerCheckInPath(given.turn_id, given.index);
  const {data} = useResource<AnswerCheckInOut>(path);
  const card = data ?? given;
  const mark = useFindMark();
  // Cancelled here, until the toast goes (Undo brings it back) and the server says so.
  const [cancelling, setCancelling] = useState(false);
  const [changing, setChanging] = useState(false);
  const shown = cancelling ? {state: 'cancelled' as const, line: 'Cancelled'} : checkInCardLine(card, now, zone);
  const checkIn = card.check_in;
  const upcoming = shown.state === 'waiting' || shown.state === 'changed';
  const gone = shown.state === 'cancelled' || shown.state === 'deleted';
  const dueAt = checkIn?.due_at ?? card.due_at;

  const cancel = () => {
    if (!checkIn) return;
    setCancelling(true);
    setChanging(false);
    removeCheckIn(checkIn, {
      words: 'Cancelled check-in',
      onUndo: () => setCancelling(false),
      onGone: () => void refresh(path).finally(() => setCancelling(false)),
    });
  };
  const openRun = () => {
    if (!checkIn?.run) return;
    onOpenChat?.();
    navigate(chatRoute(checkIn.run.conversation_id, checkIn.run.archived));
  };

  return (
    <section className={['prop', 'in-answer', 'chip-prop', 'checkin-prop', phone && 'ph-prop', gone && 'gone', `ci-${shown.state}`].filter(Boolean).join(' ')}
      aria-label="Check-in" data-check-in={card.check_in_id}>
      <div className="card-h">
        <Icon name={shown.state === 'closed' || shown.state === 'quiet' ? 'check' : 'schedule'} size={16} />
        <span className="card-title">Check-in</span>
        <span className="card-sub">· {shown.line}</span>
      </div>
      <div className="card-b">
        <div className="chip-what" data-find={mark}>{checkIn?.what ?? card.what}</div>
        {changing && checkIn && upcoming ? (
          <ChangeTime dueAt={dueAt} now={now} timeZone={zone} onDone={() => setChanging(false)} save={async at => {
            await changeCheckIn(checkIn.check_in_id, {due_at: at});
            await Promise.all([refresh(path), refresh(CHECK_INS_PATH)]);
            refreshChats();
            showToast('Saved check-in');
          }} />
        ) : (
          <>
            {/* Once it ran, the header's "Ran …" says when. */}
            {(upcoming || gone) && <div className="chip-when num" data-tip={fullTimestamp(dueAt, zone)}>{snoozeWhen(dueAt, now, zone)}</div>}
            {checkIn && (shown.state === 'ready' || shown.state === 'closed' || shown.state === 'quiet' || shown.state === 'failed') && (
              <div className="chip-meta"><div className="checkin-finding" data-find={mark}>{checkIn.error ? `Couldn’t check: ${checkIn.error}` : checkIn.finding}</div></div>
            )}
            {upcoming && (
              <div className="chip-acts">
                <button type="button" className="btn" onClick={() => setChanging(true)}>Change time</button>
                <button type="button" className="btn quiet" onClick={cancel}>Cancel</button>
              </div>
            )}
            {checkIn && !upcoming && !gone && (checkIn.run || shown.state === 'ready' || shown.state === 'failed') && (
              <div className="chip-acts">
                {checkIn.run && <button type="button" className={shown.state === 'ready' ? 'btn' : 'btn quiet'} onClick={openRun}>Open conversation</button>}
                {(shown.state === 'ready' || shown.state === 'failed') && <button type="button" className="btn out" onClick={() => markDone(checkIn)}><Icon name="check" size={16} />Done</button>}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

/** Change time: the Check-ins editor's day and time pickers, with Save and Cancel (Esc). A time already past is refused. */
function ChangeTime({dueAt, now, timeZone: zone, save, onDone}: {dueAt: string; now: number; timeZone: string; save: (at: string) => Promise<void>; onDone: () => void}) {
  const [date, setDate] = useState(() => localDate(dueAt, zone));
  const [minutes, setMinutes] = useState(() => minutesOf(dueAt, zone));
  const [saving, setSaving] = useState(false);
  const at = instantAt(date, minutes, zone);
  const problem = checkInProblem('-', at, now);
  const changed = at !== dueAt;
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
  // Esc leaves it as it was (the pickers' own Esc closes them first); Enter saves.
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
        <DateField className="pick-date" label="Day" value={date} shown={dayTitle(date)} today={today} read={text => parseDay(text, today)} onValue={setDate} />
        <TimeField className="pick-time num" label="Time" value={minutes} choices={timeChoices()} read={text => parseClock(text, minutes)} onValue={setMinutes} />
      </div>
      {problem && changed && <span className="field-note alert" role="alert">{problem}</span>}
      <div className="chip-acts">
        <button type="button" className="btn" disabled={Boolean(problem) || saving} onClick={go}>Save</button>
        <button type="button" className="btn quiet" onClick={onDone}>Cancel</button>
      </div>
    </>
  );
}
