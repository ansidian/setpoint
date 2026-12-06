// Alfred's proposal to change a mail conversation (Settings › Alfred has its row on Deny, or the user
// denied doing it directly): a chip with the Inbox's own glyph for the action, his line naming the
// conversation by its subject and sender ("Mark ‘Lease renewal’ from Jordan done"), and Apply. Apply
// does it as the Inbox's own action does (api/mail.ts: the lists change at once, and it waits offline
// as theirs do), then the chip folds away and the usual toast says what it did, with Undo, which puts
// the conversation back and the chip with it. A refusal stays in the chip with its words. Applied and
// undone are recorded (`onActed`), so the next question says so, and wherever the chat shows, an
// applied one is gone and an undone one back (`done`). Nothing happens until the user presses Apply.
// A snooze's chip says until when, and its toast does as the Inbox's ("Snoozed until Mon 9:00 AM");
// once that time has passed, Apply is refused in the chip. A trash's toast is the Inbox's "Moved to
// Trash", its Undo bringing the conversation back out of Trash.
import type {MailProposalOut} from '@setpoint/shared';
import {useRef, useState} from 'react';
import {serverNow, timeZone} from '../../api/auth.ts';
import {markRead, markUnread, setDone, setPinned, snooze, trashMessage, undoChange, undoPin, undoRead} from '../../api/mail.ts';
import {failureText} from '../../logic/providerWords.ts';
import {MAIL_GLYPHS, MAIL_TOAST_WORDS} from '../../logic/search.ts';
import {snoozedLine} from '../../logic/snooze.ts';
import {Icon} from '../../ui/Icon.tsx';
import {foldAway} from '../fold.ts';
import {dismissToast, failureLine, showToast, toastFailure} from '../toast.ts';

/** Does the action as the Inbox does, answering what puts it back. */
async function apply(proposal: MailProposalOut): Promise<() => Promise<unknown>> {
  const id = proposal.message_id;
  switch (proposal.action) {
    case 'done': case 'inbox': {
      const changed = await setDone(id, proposal.action === 'done');
      return () => undoChange(id, changed.undo);
    }
    case 'read': {
      const changed = await markRead(id);
      return () => undoRead(id, changed.undo);
    }
    case 'unread': {
      const changed = await markUnread(id);
      return () => undoChange(id, changed.undo);
    }
    case 'pin': case 'unpin': {
      const pinned = await setPinned(id, proposal.action === 'pin');
      return () => undoPin(id, pinned);
    }
    case 'snooze': {
      const changed = await snooze(id, Date.parse(proposal.until!));
      return () => undoChange(id, changed.undo);
    }
    case 'trash': {
      const changed = await trashMessage(id);
      return () => undoChange(id, changed.undo);
    }
  }
}

export function MailChip({proposal, phone = false, done = false, onActed}: {
  proposal: MailProposalOut;
  phone?: boolean;
  done?: boolean;
  onActed?: (acted: boolean) => void;
}) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [applied, setApplied] = useState(done);
  // Applied or undone elsewhere (another screen, the chat read again), it follows.
  const [heard, setHeard] = useState(done);
  if (done !== heard) {
    setHeard(done);
    setApplied(done);
  }
  const host = useRef<HTMLElement>(null);
  const words = MAIL_TOAST_WORDS[proposal.action];
  if (applied) return null;

  async function press() {
    if (pending) return;
    setFailed(null);
    // A snooze whose time has passed isn't sent: it would come straight back.
    if (proposal.until && Date.parse(proposal.until) <= serverNow()) {
      setFailed(failureText(words.failed, 'That time has passed'));
      return;
    }
    setPending(true);
    let back: (() => Promise<unknown>) | null = null;
    try {
      back = await apply(proposal);
    } catch (error) {
      setFailed(failureLine(words.failed, error));
    }
    setPending(false);
    if (!back) return;
    const undo = back;
    foldAway(host.current);
    setApplied(true);
    onActed?.(true);
    const toast = showToast(proposal.until ? snoozedLine(proposal.until, serverNow(), timeZone()) : words.done, {label: 'Undo', run: () => {
      dismissToast(toast);
      void undo().then(() => {
        setApplied(false);
        onActed?.(false);
      }, toastFailure('Failed to undo'));
    }});
  }

  return (
    <section ref={host} className={`prop in-answer chip-prop mail-prop${phone ? ' ph-prop' : ''}${pending ? ' pending' : ''}`} aria-label={`Proposal: ${words.chip}`}>
      <div className="card-h">
        <Icon name={MAIL_GLYPHS[proposal.action]} size={16} />
        <span className="card-title">Proposal</span>
        <span className="card-sub">· mail</span>
      </div>
      <div className="card-b">
        <div className="chip-what">{proposal.line}</div>
        {failed && <div className="failed-line"><Icon name="error" size={16} />{failed}</div>}
        <div className="chip-acts">
          <button type="button" className="btn" disabled={pending} onClick={() => void press()}>
            {pending && <span className="spin"><Icon name="progress_activity" size={16} /></span>}Apply
          </button>
        </div>
      </div>
    </section>
  );
}
