// What a page does when the server serves another build of the web app than its own: a release while
// it was open, or a launch from the old shell this device keeps (sw.ts). In the background with
// nothing underway it reloads itself, once per build, so a reload that doesn't land on the new one
// never repeats. In use, it offers. Offline, it leaves what's on screen alone.

export type ReleaseMove = 'none' | 'offer' | 'reload';

export interface ReleaseState {
  // The page's own build, or null in development.
  own: string | null;
  // The server's, as the live stream last said, or null when it names none.
  server: string | null;
  offline: boolean;
  hidden: boolean;
  // Something a reload would lose: a composer, a dialog, typed words, a toast with its Undo.
  underway: boolean;
  // The build this page last reloaded itself for.
  tried: string | null;
}

export function releaseMove({own, server, offline, hidden, underway, tried}: ReleaseState): ReleaseMove {
  if (own === null || server === null || own === server || offline) return 'none';
  return hidden && !underway && tried !== server ? 'reload' : 'offer';
}

/** What a page sends the waiting service worker to have it take over now (sw.ts). A type alone: the worker is one script and shares no code with the page. */
export interface TakeOver {
  type: 'take-over';
}
