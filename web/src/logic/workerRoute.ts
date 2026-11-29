// Where the service worker (src/sw.ts) sends each request, first match winning:
// - `worker`: the reader's email frame page (/api/mail/messages/12/body) goes through the worker's
//   fetch handler, which passes it to the network. A sandboxed frame's navigation never reaches the
//   worker, so its offline copy is the page's own (api/offline.ts).
// - `network`: the rest of /api (the live stream, sign-in, Clear-Site-Data answers), the health
//   check, the worker's own script, other origins and anything but GET, untouched.
// - `shell`: the built app from the worker's cache, and every other page Setpoint's index.html,
//   so a cold launch draws the frame at once. A file it doesn't hold comes from the network.
// Where the browser has static routing (`addRoutes`), WORKER_ROUTES says the first two to it, so
// /api never waits on the worker starting.

export type WorkerRoute = 'network' | 'worker' | 'shell';

export interface WorkerRequest {
  pathname: string;
  method: string;
  sameOrigin: boolean;
}

const BODY = /^\/api\/mail\/messages\/[^/]+\/body$/;

export function workerRoute({pathname, method, sameOrigin}: WorkerRequest): WorkerRoute {
  if (!sameOrigin || method !== 'GET') return 'network';
  if (BODY.test(pathname)) return 'worker';
  if (pathname === '/api' || pathname.startsWith('/api/')) return 'network';
  if (pathname === '/health' || pathname === '/sw.js') return 'network';
  return 'shell';
}

/** The same rule for static routing, in its order: the frame page to the worker, the rest of /api to the network. */
export const WORKER_ROUTES = [
  {condition: {urlPattern: '/api/mail/messages/*/body'}, source: 'fetch-event'},
  {condition: {urlPattern: '/api/*'}, source: 'network'},
] as const;
