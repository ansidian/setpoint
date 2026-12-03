// A check-in Alfred set up, in his answer, beside his draft's card and the proposal chip and from
// their pieces: what he'll check and when it runs, then Change time and Cancel. Change time puts the
// Check-ins editor's own day and time pickers in the card's when line, with Save and Cancel; Cancel
// takes it off at once, the toast's Undo bringing it back (it's deleted once the toast goes). It
// reads the check-in as it is now, refreshed on the `alfred` live event, so it says when its time
// was changed (here or in Check-ins), when it ran and what he found (Open conversation, Ask again and
// Done while that waits to be read, Open conversation and Ask again once read or closed quietly),
// when it's asking again (its new time, with Change time and
// Cancel), when it closed quietly, and when it was cancelled or deleted. One asked for "only if it's
// not done" names its task ("Skipped if Car Wash is done first"); while that's done it says Skipped
// ("Car Wash is done"), still with Change time and Cancel, and once skipped at its time, so. Once cancelled or deleted
// it's muted, with nothing to press.
import type {AnswerCheckInOut} from '@setpoint/shared';
import {useState} from 'react';
import {refresh, useResource} from '../../api/client.ts';
import {answerCheckInPath, CHECK_INS_PATH, changeCheckIn} from '../../api/search.ts';
import {checkInCardLine, conditionLine, isReminder} from '../../logic/alfredPage.ts';
import {fullTimestamp} from '../../logic/format.ts';
import {snoozeWhen} from '../../logic/snooze.ts';
import {Icon} from '../../ui/Icon.tsx';
import {AskAgain, CheckInTimeFields} from '../alfred/AskAgain.tsx';
import {askAgainCheckIn, chatRoute, markDone, refreshChats} from '../alfred/chats.ts';
import {removeCheckIn} from '../alfred/CheckInEditor.tsx';
import {navigate} from '../router.ts';
import {showToast} from '../toast.ts';
import {useFindMark} from './find.ts';

// A proposal set as a reminder instead (`reminder`) stays one once it's cancelled or deleted, when the check-in itself is gone.
export function CheckInCard({card: given, now, timeZone: zone, phone = false, reminder = false, onOpenChat}: {card: AnswerCheckInOut; now: number; timeZone: string; phone?: boolean; reminder?: boolean; onOpenChat?: () => void}) {
  const path = answerCheckInPath(given.turn_id, given.index);
  const {data} = useResource<AnswerCheckInOut>(path);
  const card = data ?? given;
  const mark = useFindMark();
  // Cancelled here, until the toast goes (Undo brings it back) and the server says so.
  const [cancelling, setCancelling] = useState(false);
  const [changing, setChanging] = useState(false);
  const shown = cancelling ? {state: 'cancelled' as const, line: 'Cancelled'} : checkInCardLine(card, now, zone);
  const checkIn = card.check_in;
  const upcoming = shown.state === 'waiting' || shown.state === 'changed' || shown.state === 'again' || shown.state === 'held';
  const gone = shown.state === 'cancelled' || shown.state === 'deleted';
  const condition = checkIn && !gone ? conditionLine(checkIn, now, zone) : null;
  const dueAt = checkIn?.due_at ?? card.due_at;
  const asReminder = reminder || (checkIn !== null && isReminder(checkIn));

  const cancel = () => {
    if (!checkIn) return;
    setCancelling(true);
    setChanging(false);
    removeCheckIn(checkIn, {
      words: asReminder ? 'Cancelled reminder' : 'Cancelled check-in',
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
        <Icon name={shown.state === 'held' || shown.state === 'skipped' ? 'task_alt' : shown.state === 'closed' || shown.state === 'quiet' ? 'check' : 'schedule'} size={16} />
        <span className="card-title">{asReminder ? 'Reminder' : 'Check-in'}</span>
        <span className="card-sub">· {shown.line}</span>
      </div>
      <div className="card-b">
        <div className="chip-what" data-find={mark}>{checkIn?.what ?? card.what}</div>
        {changing && checkIn && upcoming ? (
          <CheckInTimeFields dueAt={dueAt} now={now} timeZone={zone} phone={phone} onDone={() => setChanging(false)} save={async at => {
            await changeCheckIn(checkIn.check_in_id, {due_at: at});
            await Promise.all([refresh(path), refresh(CHECK_INS_PATH)]);
            refreshChats();
            showToast('Saved check-in');
          }} />
        ) : (
          <>
            {/* Once it ran, the header's "Ran …" says when. */}
            {(upcoming || gone) && <div className="chip-when num" data-tip={fullTimestamp(dueAt, zone)}>{snoozeWhen(dueAt, now, zone)}</div>}
            {condition && <div className="chip-meta"><div className="checkin-if">{condition}</div></div>}
            {checkIn && !asReminder && (shown.state === 'ready' || shown.state === 'closed' || shown.state === 'quiet' || shown.state === 'failed') && (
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
                {(shown.state === 'ready' || shown.state === 'closed' || shown.state === 'quiet') && <AskAgain dueAt={checkIn.due_at} phone={phone} onPick={at => askAgainCheckIn(checkIn, at, path)} />}
                {(shown.state === 'ready' || shown.state === 'failed') && <button type="button" className="btn out" onClick={() => markDone(checkIn)}><Icon name="check" size={16} />Done</button>}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
