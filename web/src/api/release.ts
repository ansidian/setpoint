// The web app's release: this page's build (its `setpoint-build` meta), the build the server serves
// (the live stream's `ready`), and moving this page to it. app/ReleaseLine.tsx decides when.
import {BUILD_META} from '@setpoint/shared';
import {useSyncExternalStore} from 'react';
import type {TakeOver} from '../logic/release.ts';

/** How long moving to the new release may wait for its worker before the page reloads anyway. */
const TAKE_OVER_MS = 15_000;

let server: string | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function noteServerBuild(build: string | null) {
  if (build === server) return;
  server = build;
  listeners.forEach(listener => listener());
}

export const useServerBuild = () => useSyncExternalStore(subscribe, () => server);

/** This page's build, or null in development. */
export const pageBuild = () => document.querySelector<HTMLMetaElement>(`meta[name="${BUILD_META}"]`)?.content || null;

/** Answers once the worker has installed, or failed to. */
const settled = (worker: ServiceWorker) => new Promise<void>(resolve => {
  const look = () => {
    if (worker.state !== 'installing') resolve();
  };
  worker.addEventListener('statechange', look);
  look();
});

/** Fetches the new release's service worker and has it take over, so the next load is the new release's. */
async function takeOver() {
  const workers = navigator.serviceWorker;
  if (!workers?.controller) return;
  const registration = await workers.getRegistration('/');
  await registration?.update();
  if (registration?.installing) await settled(registration.installing);
  const waiting = registration?.waiting;
  // None: another tab has already moved.
  if (!waiting) return;
  const taken = new Promise(resolve => workers.addEventListener('controllerchange', resolve, {once: true}));
  waiting.postMessage({type: 'take-over'} satisfies TakeOver);
  await taken;
}

/** Loads the page again on the server's release. */
export async function loadRelease() {
  const enough = new Promise<void>(resolve => window.setTimeout(resolve, TAKE_OVER_MS));
  await Promise.race([takeOver().catch(() => {}), enough]);
  window.location.reload();
}
