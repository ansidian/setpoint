// The mark that Setpoint will send a push for an item, a reminder or Time to Leave: a 5 px dot at
// the right end of its chip or line, in its text colour, quieter. On a chip the title shortens
// before the dot does, and the dot is left out where there's no room for both (calendar.css's
// `.pushed`). The detail has the bell instead. Each shows only while a push is still to come, and
// goes on screen at the moment the last one does.
import type {ItemOut, ItemPushOut} from '@setpoint/shared';
import {useEffect, useState} from 'react';
import type {ReactNode} from 'react';
import {serverNow} from '../../api/auth.ts';
import {nextPushGoes, pushAhead} from '../../logic/reminders.ts';

// A timer can't wait longer than this (setTimeout's limit is about 24 days), so a later push waits in steps.
const LONGEST_WAIT_MS = 24 * 60 * 60_000;

/** Now, moving on at the moment the next push still to come goes, and as the page is shown again. */
export function usePushNow(push: ItemPushOut | null): number {
  const [now, setNow] = useState(serverNow);
  const next = nextPushGoes(pushAhead(push, now));
  // A timer doesn't come round while the device sleeps or the page is hidden, so the page's return catches up.
  useEffect(() => {
    if (next === null) return;
    const shown = () => {
      if (document.visibilityState === 'visible') setNow(serverNow());
    };
    document.addEventListener('visibilitychange', shown);
    return () => document.removeEventListener('visibilitychange', shown);
  }, [next]);
  useEffect(() => {
    if (next === null) return;
    const wait = next - serverNow();
    // At the moment, now is at least it, so a timer that fires a little early still drops it.
    const timer = wait > LONGEST_WAIT_MS
      ? window.setTimeout(() => setNow(serverNow()), LONGEST_WAIT_MS)
      : window.setTimeout(() => setNow(Math.max(serverNow(), next)), Math.max(0, wait));
    return () => window.clearTimeout(timer);
  }, [next, now]);
  return now;
}

/** The pushes still to come for an item, kept current as each goes. */
export function usePushAhead(push: ItemPushOut | null): ItemPushOut | null {
  return pushAhead(push, usePushNow(push));
}

/** The dot alone, for a line whose title has room of its own. */
export function PushDot({item}: {item: Pick<ItemOut, 'push'>}) {
  return usePushAhead(item.push) ? <span className="push-dot" aria-hidden="true" /> : null;
}

/** A chip's title with the dot after it, on one line. Without a push to come, the title as it is. */
export function Pushed({item, className, children}: {item: Pick<ItemOut, 'push'>; className?: string; children: ReactNode}) {
  if (!usePushAhead(item.push)) return className ? <span className={className}>{children}</span> : <>{children}</>;
  return (
    <span className={`pushed${className ? ` ${className}` : ''}`}>
      <span className="pushed-tx">{children}</span>
      <span className="push-dot" aria-hidden="true" />
    </span>
  );
}
