// The app icon's number: every unread conversation in the Inbox, the sidebar's Unread. Signed in,
// it follows the mail counts (their first answer, each live refetch and each change made here),
// and coming back to the page sets it again. 0 clears it, and so does signing out. Root holds it,
// so it runs on every page and layout. A push sets it too (sw.ts), which is how a closed phone
// app's icon changes. The Badging API shows nothing until notifications are allowed, and a browser
// without it, or refusing it, just shows no number.
import type {MailCountsOut} from '@setpoint/shared';
import {useEffect} from 'react';
import type {AuthState} from '../api/auth.ts';
import {useResource} from '../api/client.ts';
import {COUNTS_PATH} from '../api/mail.ts';

type Badging = {setAppBadge?: (count: number) => Promise<void>; clearAppBadge?: () => Promise<void>};

/** Shows `count` on the icon, or clears it at 0. */
export function showAppBadge(count: number) {
  const badging = navigator as Badging;
  try {
    const shown = count > 0 ? badging.setAppBadge?.(count) : badging.clearAppBadge?.();
    void shown?.catch(() => {});
  } catch {
    // A browser that throws rather than refusing: still no number, and nothing else changes.
  }
}

export function useAppBadge(auth: AuthState) {
  const {data: counts} = useResource<MailCountsOut>(auth === 'in' ? COUNTS_PATH : null);
  const unread = auth === 'in' ? counts?.unread : auth === 'out' ? 0 : undefined;
  useEffect(() => {
    if (unread === undefined) return;
    showAppBadge(unread);
    // A push sets the icon while the page is away, so coming back sets it again even when the
    // count here hasn't changed; a refetch that differs then sets it once more.
    const again = () => {
      if (document.visibilityState === 'visible') showAppBadge(unread);
    };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [unread]);
}
