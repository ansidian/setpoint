// A draft Alfred wrote, in his answer: who it's to, its subject and first lines as a Drafts row
// shows them, the account it goes from, then Open (the composer, to edit and send: a reply's on
// Drafts under its conversation, a new message's in a window, composer.ts › openFromCard) and Discard (it
// goes at once, the toast's Undo bringing it back). It reads the draft as Drafts has it now, and
// every draft's change refreshes it (logic/live.ts), so it says when the user edited it, when it's
// sending or scheduled or failed, and when it was sent or deleted, here or on another device, and
// when the chat is read back later. A sent or deleted one is muted, with nothing to press. A draft a
// later answer rewrote shows only there. He never sends it: only the composer's Send does.
import type {AccountOut, AnswerDraftOut} from '@setpoint/shared';
import {useState} from 'react';
import {useResource} from '../../api/client.ts';
import {answerDraftPath, draftRestored} from '../../api/search.ts';
import {chipLabel} from '../../logic/composer.ts';
import {scheduledAt} from '../../logic/selection.ts';
import {scheduledWhen} from '../../logic/snooze.ts';
import {Icon} from '../../ui/Icon.tsx';
import {discardFromCard, openFromCard} from '../compose/composer.ts';
import {useFindMark} from './find.ts';
import {Account} from './Search.tsx';

/** The card's state line after "Draft", by where the draft stands. */
export function draftStateLine(draft: Pick<AnswerDraftOut, 'state' | 'send_at'>, now: number, zone: string): string {
  switch (draft.state) {
    case 'ready': return 'In Drafts';
    case 'edited': return 'Edited by you';
    case 'held': {
      const at = scheduledAt({send_state: 'held', send_at: draft.send_at}, now);
      return at ? `Scheduled for ${scheduledWhen(at, now, zone)}` : 'Sending';
    }
    case 'sending': return 'Sending';
    case 'failed': return 'Didn’t send';
    case 'sent': return 'Sent';
    case 'deleted': return 'Deleted from Drafts';
  }
}

/** "To Sam Lee", "To Sam Lee +2", or that it has no one yet. */
const toLine = (draft: AnswerDraftOut) => {
  const [first, ...rest] = draft.to;
  return first ? `To ${chipLabel(first)}${rest.length ? ` +${rest.length}` : ''}` : 'No recipients';
};

export function DraftCard({draft: given, accounts, now, timeZone: zone, phone = false}: {draft: AnswerDraftOut; accounts: Map<number, AccountOut>; now: number; timeZone: string; phone?: boolean}) {
  const {data} = useResource<AnswerDraftOut>(answerDraftPath(given.turn_id, given.index));
  const [discarding, setDiscarding] = useState(false);
  const draft = data ?? given;
  const mark = useFindMark();
  if (draft.replaced) return null;
  const scheduled = draft.state === 'held' && scheduledAt({send_state: 'held', send_at: draft.send_at}, now) !== null;
  const gone = draft.state === 'sent' || draft.state === 'deleted' || discarding;
  const opens = !gone && (draft.state === 'ready' || draft.state === 'edited' || draft.state === 'failed' || scheduled);
  const discards = !gone && (draft.state === 'ready' || draft.state === 'edited' || draft.state === 'failed');
  const line = discarding ? 'Deleted from Drafts' : draftStateLine(draft, now, zone);
  const account = accounts.get(draft.account_id);

  function discard() {
    // Deleted at once; the server's answer then says so too. Undo brings it back, the card following it.
    setDiscarding(true);
    void discardFromCard(draft.draft_id, back => {
      void draftRestored(draft.turn_id, draft.index, back.id).catch(() => {}).finally(() => setDiscarding(false));
    }).then(went => {
      if (!went) setDiscarding(false);
    });
  }

  return (
    <section className={['prop', 'in-answer', 'chip-prop', 'draft-prop', phone && 'ph-prop', gone && 'gone', draft.state].filter(Boolean).join(' ')}
      aria-label={draft.kind === 'reply' ? 'Draft reply' : 'Draft email'} data-draft={draft.draft_id}>
      <div className="card-h">
        <Icon name={draft.state === 'sent' ? 'send' : 'edit'} size={16} />
        <span className="card-title">{draft.kind === 'reply' ? 'Draft reply' : 'Draft email'}</span>
        <span className="card-sub">· {line}</span>
        <span className="grow" />
        {account && <span className="ac" data-tip={`From ${account.label}`}><Account account={account} /></span>}
      </div>
      <div className="card-b">
        <div className="chip-what ell" data-find={mark}>{toLine(draft)}</div>
        <div className="chip-when" data-find={mark}>{draft.subject.trim() || 'No subject'}</div>
        {draft.lines && <div className="chip-meta"><div className="draft-lines" data-find={mark}>{draft.lines}</div></div>}
        {(opens || discards) && (
          <div className="chip-acts">
            {opens && <button type="button" className="btn" onClick={() => openFromCard(draft.draft_id, draft.kind, scheduled)}>Open</button>}
            {discards && <button type="button" className="btn quiet" onClick={discard}>Discard</button>}
          </div>
        )}
      </div>
    </section>
  );
}
