// A page older than the server (logic/release.ts): Setpoint was released while it was open. In the
// background for a minute with nothing underway, it reloads itself. In use, a lasting line says
// Setpoint updated, with Reload, so nothing changes under the user's hands: on the desktop a row
// at the sidebar's foot (ReleaseRow), over nothing, and on the phone a pill at the top.
import {useEffect, useState, useSyncExternalStore} from 'react';
import {useDown} from '../api/live.ts';
import {loadRelease, pageBuild, useServerBuild} from '../api/release.ts';
import {releaseMove} from '../logic/release.ts';
import {Icon} from '../ui/Icon.tsx';
import {useComposers} from './compose/composer.ts';
import {usePhone} from './Phone.tsx';
import {useToast} from './toast.ts';

/** How long a page is in the background before it reloads: past a glance at another tab, and a change still on its way. */
const HIDDEN_MS = 60_000;
/** The build this tab last reloaded itself for. */
const TRIED = 'setpoint.releaseTried';

const onVisibility = (listener: () => void) => {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
};

const tried = () => {
  try {
    return sessionStorage.getItem(TRIED);
  } catch {
    return null;
  }
};

/** Something on screen a reload would lose: a dialog, the event editor, or words typed in a field. */
const openOnScreen = () => document.querySelector('[role="dialog"], .editor') !== null
  || [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type="checkbox"], [type="radio"]), textarea')].some(field => field.value !== '')
  || [...document.querySelectorAll('[contenteditable="true"]')].some(field => field.textContent !== '');

/** Whether the page is older than the server, and its Reload. */
function useStale() {
  const server = useServerBuild();
  const offline = useDown();
  const [loading, setLoading] = useState(false);
  const own = pageBuild();
  const stale = releaseMove({own, server, offline, hidden: false, underway: false, tried: null}) !== 'none';
  const reload = () => {
    setLoading(true);
    void loadRelease();
  };
  return {own, server, offline, stale, loading, reload};
}

/** The sidebar's row, above Settings; on the rail its glyph alone, named by its tooltip. */
export function ReleaseRow({rail = false}: {rail?: boolean}) {
  const {stale, loading, reload} = useStale();
  if (!stale) return null;
  return (
    <div className="release-row" role="status">
      <button className="nav" type="button" aria-label="Setpoint updated, reload" data-tip={rail ? 'Setpoint updated · Reload' : undefined} disabled={loading} onClick={reload}>
        <Icon name="info" />
        <span className="grow">Setpoint updated</span>
        {!rail && <span className="act">Reload</span>}
      </button>
    </div>
  );
}

/** Drawn once, by App: moves a page left in the background, and is the phone's line. */
export function ReleaseLine() {
  const {own, server, offline, stale, loading, reload} = useStale();
  const phone = usePhone();
  const hidden = useSyncExternalStore(onVisibility, () => document.visibilityState === 'hidden');
  const composing = useComposers().length > 0;
  const toasting = useToast() !== null;

  useEffect(() => {
    if (!hidden) return;
    const timer = window.setInterval(() => {
      const underway = composing || toasting || openOnScreen();
      if (releaseMove({own, server, offline, hidden, underway, tried: tried()}) !== 'reload') return;
      try {
        sessionStorage.setItem(TRIED, server!);
      } catch {
        // Without its note it could reload again and again: the line offers instead.
        return;
      }
      void loadRelease();
    }, HIDDEN_MS);
    return () => window.clearInterval(timer);
  }, [own, server, offline, hidden, composing, toasting]);

  if (!stale || !phone) return null;
  return (
    <div className="toast ph release-line" role="status">
      <span className="tone"><Icon name="info" size={16} /></span>
      <span className="txt">Setpoint updated</span>
      <button className="btn ghost sm" type="button" disabled={loading} onClick={reload}>Reload</button>
    </div>
  );
}
