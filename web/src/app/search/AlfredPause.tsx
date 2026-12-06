// Alfred waiting mid-answer for Allow or Deny (a row in Settings › Alfred set to Ask): Ask's hand in
// `caution`, what he wants to do, and the two buttons. Several actions of one row in one response
// are one pause: the row's name with how many, a list of what he'd do, each ticked, and Allow and
// Deny under it. The user can untick any before Allow; Allow does the ticked ones and is off with
// none ticked. The ticks are this screen's own: whichever screen answers first, its ticks count.
import type {AskPauseOut} from '@setpoint/shared';
import {useState} from 'react';
import {Icon} from '../../ui/Icon.tsx';

export function AlfredPause({pause, busy, onAnswer, find}: {
  pause: AskPauseOut;
  busy: boolean;
  onAnswer: (allow: boolean, ticked?: number[]) => void;
  // The find bar's mark, for the words it finds.
  find?: string;
}) {
  const items = pause.items ?? [];
  const [unticked, setUnticked] = useState<ReadonlySet<number>>(new Set());
  const buttons = (
    <span className="pause-acts">
      <button type="button" className="btn sm" disabled={busy || (items.length > 0 && unticked.size === items.length)}
        onClick={() => onAnswer(true, items.length ? items.flatMap((_, index) => (unticked.has(index) ? [] : [index])) : undefined)}>Allow</button>
      <button type="button" className="btn quiet sm" disabled={busy} onClick={() => onAnswer(false)}>Deny</button>
    </span>
  );
  if (!items.length) {
    return (
      <div className="pause" role="group" aria-label="Alfred asks">
        <Icon name="back_hand" size={16} className="pause-g" />
        <span className="pause-line grow" data-find={find}>{pause.line}</span>
        {buttons}
      </div>
    );
  }
  const ticked = items.length - unticked.size;
  const toggle = (index: number) => setUnticked(now => {
    const next = new Set(now);
    if (!next.delete(index)) next.add(index);
    return next;
  });
  return (
    <div className="pause listed" role="group" aria-label="Alfred asks">
      <div className="pause-head">
        <Icon name="back_hand" size={16} className="pause-g" />
        <span className="pause-line grow" data-find={find}>{pause.line}</span>
        <span className="pause-count">{ticked === items.length ? items.length : `${ticked} of ${items.length}`}</span>
      </div>
      <ul className="pause-items">
        {items.map((line, index) => (
          <li key={index}>
            <button type="button" className={unticked.has(index) ? 'pause-item' : 'pause-item on'} role="checkbox" aria-checked={!unticked.has(index)} disabled={busy} onClick={() => toggle(index)}>
              <Icon name={unticked.has(index) ? 'radio_button_unchecked' : 'check_circle-fill'} size={18} className="pause-tick" />
              <span className="grow" data-find={find}>{line}</span>
            </button>
          </li>
        ))}
      </ul>
      {buttons}
    </div>
  );
}
