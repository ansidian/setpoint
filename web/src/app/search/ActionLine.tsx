// Something Alfred did himself in an answer (Settings › Alfred let him create, change, complete or
// delete an event or task), as one line under it: what he did, in the past ("Created ‘Dentist’ Tue at
// 3:00 PM"), with
// its change's state as the calendar shows one. Pending, the spinner; confirmed, Undo; refused, the
// provider's words with Try again and the calendar's own Move back for its kind (a create's Discard, a
// delete's Keep it), saying so once pressed. Undo works for as long as it can: a create is
// deleted, a change changed back, a completed task reopened. A delete has none and says nothing of
// it: he asked first. Once the item has changed since, the line says it can no longer
// be undone, and a repeating item's change says it can't be undone here. Undone, it says so, its own
// change pending or refused as any is. The line reads itself
// again as its command settles (an `items` live event naming commands refreshes it). While its item
// is still there (a completed task is, a deleted one isn't), its glyph and words open it, as a cited
// item's row does (`onOpen`).
//
// A change to a mail conversation he made (Done, read, pin) leads with the Inbox's own glyph for it,
// and its words open the conversation, as a cited email's row does (`onOpenEmail`). It's done once
// written; a read or unread waits for its provider (the spinner) before Undo shows. Undo puts back
// what he changed while the conversation is as he left it; then the line says it can no longer be
// undone. A `mail` live event refreshes it, as a later change ends it. A trash shows its commands as
// a calendar change does: the spinner while pending, the provider's words with Try again and Move back
// once refused (for every email it refused), Moved back once moved back; Undo, once they're all in
// Trash, brings them back by commands of its own, which the line then shows the same way. While the
// conversation is in Trash its words don't open it.
//
// A Jobs fix he applied leads with Jobs' glyph and has no change to settle: it's done once written.
// Its Undo is Jobs' own, offered while nothing has changed what it would put back; then the line
// says it can no longer be undone. A `jobs` live event refreshes it, as a later change ends it.
import type {AnswerActionOut, AnswerFixActionOut, AnswerItemActionOut, AnswerItemOut, AnswerMailActionOut} from '@setpoint/shared';
import {useState} from 'react';
import {refresh, setCached, useResource} from '../../api/client.ts';
import {moveBack, retryChange} from '../../api/items.ts';
import {BACK} from '../calendar/FailedCard.tsx';
import {actionPath, undoAlfredAction} from '../../api/search.ts';
import {refusalWords} from '../../logic/providerWords.ts';
import {MAIL_GLYPHS} from '../../logic/search.ts';
import {Icon} from '../../ui/Icon.tsx';

export const CAN_NO_LONGER_UNDO = 'Can no longer be undone';
export const CANT_UNDO_REPEATING = 'Can’t be undone here';

export function ActionLine({action, turn, open = false, onOpen, onOpenEmail}: {
  action: AnswerActionOut;
  turn: number;
  open?: boolean;
  onOpen?: (item: AnswerItemOut) => void;
  onOpenEmail?: (id: number) => void;
}) {
  if (action.kind === 'fix') return <FixLine action={action} />;
  if (action.kind === 'mail') return <MailLine action={action} onOpenEmail={onOpenEmail} />;
  return <ItemLine action={action} turn={turn} open={open} onOpen={onOpen} />;
}

/** A change to a mail conversation he made: its line with the Inbox's glyph, and Undo while it can work. */
function MailLine({action: given, onOpenEmail}: {action: AnswerMailActionOut; onOpenEmail?: (id: number) => void}) {
  const path = actionPath(given.action_id);
  const {data} = useResource<AnswerActionOut>(path);
  const action = data?.kind === 'mail' ? data : given;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const undo = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      setCached(path, await undoAlfredAction(action.action_id));
    } catch (error) {
      // Refused once it can no longer work: the line reads itself again to say so.
      setFailed((error as Error).message);
      await refresh(path);
    }
    setBusy(false);
  };
  // A trash's commands (its Undo's once sent): any refused shows its provider's words.
  const commands = action.commands ?? [];
  const refusedOnes = commands.filter(command => command.state === 'failed');
  const reverted = commands.some(command => command.state === 'reverted');
  const settling = commands.some(command => command.state === 'pending');
  const pending = busy || settling || (action.undo === 'waiting' && !refusedOnes.length);
  const refused = refusedOnes.length ? refusalWords(refusedOnes[0]!.provider, refusedOnes[0]!.provider_message, action.undo === 'undone' ? 'It wasn’t undone.' : 'It wasn’t done.') : null;
  const note = reverted ? 'Moved back' : action.undo === 'changed' ? CAN_NO_LONGER_UNDO : action.undo === 'undone' && !settling && !refusedOnes.length ? 'Undone' : null;
  const each = async (run: (id: number) => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      for (const command of refusedOnes) await run(command.id);
    } catch (error) {
      setFailed((error as Error).message);
    }
    await refresh(path);
    setBusy(false);
  };
  // In Trash, there's nothing to open.
  const opens = onOpenEmail && (action.action !== 'trash' || action.undo === 'undone' || reverted);
  const words = (
    <>
      <Icon name={MAIL_GLYPHS[action.action]} size={16} className="act-g" />
      <span className="act-t grow">{action.line}</span>
    </>
  );
  return (
    <div className={['act', pending && 'pending', action.undo === 'undone' && 'undone'].filter(Boolean).join(' ')} role="group" aria-label={action.line} data-action={action.action_id}>
      <div className="act-row">
        {opens ? <button type="button" className="act-open" onClick={() => onOpenEmail(action.message_id)}>{words}</button> : words}
        {pending && <span className="spin" aria-label="Saving"><Icon name="progress_activity" size={16} /></span>}
        {note && <span className="act-s">{note}</span>}
        {action.undo === 'ready' && !busy && <button type="button" className="btn quiet sm" onClick={() => void undo()}>Undo</button>}
      </div>
      {refused && (
        <div className="act-fail">
          <span className="failed-line" role="alert"><Icon name="error" size={16} />{refused}</span>
          <span className="act-acts">
            <button type="button" className="btn sm" disabled={busy} onClick={() => void each(retryChange)}><Icon name="refresh" size={16} />Try again</button>
            <button type="button" className="btn out sm" disabled={busy} onClick={() => void each(moveBack)}><Icon name="undo" size={16} />Move back</button>
          </span>
        </div>
      )}
      {failed && <span className="failed-line" role="alert"><Icon name="error" size={16} />{failed}</span>}
    </div>
  );
}

/** A fix he applied: its line with Jobs' glyph, and Undo while it can work. */
function FixLine({action: given}: {action: AnswerFixActionOut}) {
  const path = actionPath(given.action_id);
  const {data} = useResource<AnswerActionOut>(path);
  const action = data?.kind === 'fix' ? data : given;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const undo = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      setCached(path, await undoAlfredAction(action.action_id));
    } catch (error) {
      // Refused once it can no longer work: the line reads itself again to say so.
      setFailed((error as Error).message);
      await refresh(path);
    }
    setBusy(false);
  };
  const note = action.undo === 'changed' ? CAN_NO_LONGER_UNDO : action.undo === 'undone' ? 'Undone' : null;
  return (
    <div className={['act', busy && 'pending', action.undo === 'undone' && 'undone'].filter(Boolean).join(' ')} role="group" aria-label={action.line} data-action={action.action_id}>
      <div className="act-row">
        <Icon name="work" size={16} className="act-g" />
        <span className="act-t grow">{action.line}</span>
        {busy && <span className="spin" aria-label="Saving"><Icon name="progress_activity" size={16} /></span>}
        {note && <span className="act-s">{note}</span>}
        {action.undo === 'ready' && !busy && <button type="button" className="btn quiet sm" onClick={() => void undo()}>Undo</button>}
      </div>
      {failed && <span className="failed-line" role="alert"><Icon name="error" size={16} />{failed}</span>}
    </div>
  );
}

/** A refused change's Move back, once pressed, in the words of its button: a create discarded, a delete kept. */
const MOVED_BACK: Record<string, string> = {item_update: 'Moved back', item_create: 'Discarded', item_delete: 'Kept', item_complete: 'Undone', item_reopen: 'Undone'};

/** An event or task he created, changed, completed or deleted. */
function ItemLine({action: given, turn, open, onOpen}: {action: AnswerItemActionOut; turn: number; open: boolean; onOpen?: (item: AnswerItemOut) => void}) {
  const path = actionPath(given.action_id);
  const {data} = useResource<AnswerActionOut>(path);
  const action = data && data.kind !== 'fix' && data.kind !== 'mail' ? data : given;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const {command, undo_command: undoCommand} = action;
  const attempt = async (run: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      const out = await run();
      if (out && typeof out === 'object' && 'action_id' in out) setCached(path, out as AnswerActionOut);
      else await refresh(path);
    } catch (error) {
      setFailed((error as Error).message);
    }
    setBusy(false);
  };
  // The change on screen now: Undo's own once sent, else his.
  const shown = undoCommand ?? command;
  const pending = shown.state === 'pending' || busy;
  const refused = shown.state === 'failed' ? refusalWords(shown.provider, shown.provider_message, undoCommand ? 'It wasn’t undone.' : 'It wasn’t done.') : null;
  const note = shown.state === 'reverted' ? MOVED_BACK[shown.kind] ?? 'Moved back' : action.undo === 'changed' ? CAN_NO_LONGER_UNDO : action.undo === 'repeating' ? CANT_UNDO_REPEATING
    : action.undo === 'undone' && shown.state === 'confirmed' ? 'Undone' : null;
  return (
    <div className={['act', pending && 'pending', action.undo === 'undone' && 'undone'].filter(Boolean).join(' ')} role="group" aria-label={action.line} data-action={action.action_id}>
      <div className="act-row">
        {action.item && onOpen ? (
          <button type="button" className={open ? 'act-open open' : 'act-open'} data-turn={turn} data-key={action.item.key} aria-expanded={open} onClick={() => onOpen(action.item!)}>
            <Icon name={action.item_kind === 'task' ? 'task_alt' : 'event'} size={16} className="act-g" />
            <span className="act-t grow">{action.line}</span>
          </button>
        ) : (
          <>
            <Icon name={action.item_kind === 'task' ? 'task_alt' : 'event'} size={16} className="act-g" />
            <span className="act-t grow">{action.line}</span>
          </>
        )}
        {pending && <span className="spin" aria-label="Saving"><Icon name="progress_activity" size={16} /></span>}
        {note && <span className="act-s">{note}</span>}
        {action.undo === 'ready' && !busy && <button type="button" className="btn quiet sm" onClick={() => void attempt(() => undoAlfredAction(action.action_id))}>Undo</button>}
      </div>
      {refused && (
        <div className="act-fail">
          <span className="failed-line" role="alert"><Icon name="error" size={16} />{refused}</span>
          <span className="act-acts">
            <button type="button" className="btn sm" disabled={busy} onClick={() => void attempt(() => retryChange(shown.id))}><Icon name="refresh" size={16} />Try again</button>
            <button type="button" className="btn out sm" disabled={busy} onClick={() => void attempt(() => moveBack(shown.id))}><Icon name="undo" size={16} />{BACK[shown.kind] ?? 'Move back'}</button>
          </span>
        </div>
      )}
      {failed && <span className="failed-line" role="alert"><Icon name="error" size={16} />{failed}</span>}
    </div>
  );
}
