// The top. Until GET /api/me answers, it shows Setpoint's mark once the start takes a moment (Boot).
// Then it shows the app with live updates while the user is signed in, or the sign-in card. Either
// fades in after the mark. A 401 later swaps the app for the card and keeps the address. If Setpoint
// is unreachable at launch, it shows the app from what this device kept (api/offline.ts) under the
// offline pill, or with nothing kept, the mark and the pill. It asks again after a second (inside the
// pill's grace, for a launch whose first ask was lost), then every few seconds, and as soon as the
// network is back, until Setpoint answers. An answer after a launch from kept answers opens the
// live stream at once. Signing in, the card stays over the
// app for the 180 ms it takes to scale away while the app fades in. The app icon's number follows
// the Unread while signed in and clears on signing out (appBadge.ts).
import {STREAM_RETRY_MS} from '@setpoint/shared';
import {useEffect, useRef, useState} from 'react';
import {checkSession, keptLaunchSince, useAuth, useKeptLaunch} from '../api/auth.ts';
import {RECONNECT_MS, retryNow, startLive, stopLive} from '../api/live.ts';
import {motion, skeleton} from '../tokens.ts';
import {AlfredInk} from '../ui/Icon.tsx';
import {App} from './App.tsx';
import {useAppBadge} from './appBadge.ts';
import {SignIn} from './SignIn.tsx';
import {Boot} from './states/Loading.tsx';
import {Unreachable} from './states/States.tsx';

export function Root() {
  const auth = useAuth();
  const keptLaunch = useKeptLaunch();
  useAppBadge(auth);
  // From the card into the app: the card leaves over the app rather than vanishing.
  const [was, setWas] = useState(auth);
  const [leaving, setLeaving] = useState(false);
  if (was !== auth) {
    setWas(auth);
    setLeaving(was === 'out' && auth === 'in');
  }
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setLeaving(false), motion.medium);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  // Whether the start took long enough for the mark to show: what follows it then fades in.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (auth !== 'checking') return;
    const timer = window.setTimeout(() => setSlow(true), skeleton.delayMs);
    return () => window.clearTimeout(timer);
  }, [auth]);

  useEffect(() => {
    void checkSession();
  }, []);

  // The stream starts offline on a launch from kept answers.
  useEffect(() => {
    if (auth !== 'in') return;
    startLive(() => void checkSession(), keptLaunchSince());
    return stopLive;
  }, [auth]);

  const asking = auth === 'unreachable' || (auth === 'in' && keptLaunch !== null);
  useEffect(() => {
    if (!asking) return;
    const retry = () => void checkSession();
    const soon = window.setTimeout(retry, STREAM_RETRY_MS);
    const timer = window.setInterval(retry, RECONNECT_MS);
    window.addEventListener('online', retry);
    return () => {
      window.clearTimeout(soon);
      window.clearInterval(timer);
      window.removeEventListener('online', retry);
    };
  }, [asking]);

  // Setpoint answered after a launch from kept answers: the stream now, not at its next try.
  const wasKept = useRef(false);
  useEffect(() => {
    if (keptLaunch !== null) wasKept.current = true;
    else if (wasKept.current && auth === 'in') {
      wasKept.current = false;
      retryNow();
    }
  }, [keptLaunch, auth]);

  if (auth === 'checking') return <Boot />;
  if (auth === 'unreachable') return <Unreachable />;
  // The card keeps its place among the children while it leaves, so it's the same card, as typed.
  return (
    <>
      {auth === 'in' && <><AlfredInk /><App arrive={slow} /></>}
      {(auth !== 'in' || leaving) && <SignIn leaving={auth === 'in'} arrive={slow} />}
    </>
  );
}
