// The server serves the production build from the same origin. In development Vite proxies /api
// (the live stream included) to the server on 127.0.0.1:7430 (SETPOINT_PORT). It keeps the
// browser's Host, so the session cookie and the server's own-page check see Vite's origin.
// A worktree's Vite in front of setpoint-dev's API (`npm run try` from a worktree) sets
// SETPOINT_PAGE_ORIGIN to setpoint-dev's page. Then it passes a change sent from this Vite's own page
// on as from that page, so the shared API takes it. A change from anywhere else still isn't.
// `npm run try -- --lan` also sets SETPOINT_LAN: Vite listens on the LAN, and a change from its own
// page at a LAN address (the Origin naming the same host the request came to) passes on as from
// SETPOINT_PAGE_ORIGIN. Vite's host check refuses unknown host names, so a rebound name can't pose
// as the page.
// Fonts and glyphs are bundled: nothing loads from the network at runtime.
// The service worker (src/sw.ts) is /sw.js, unhashed and at the root so its scope is the whole app,
// one classic script: built as its own entry, and in development bundled from the source by
// esbuild. The build prepends the app shell it keeps (`self.SETPOINT_SHELL`): every file of the
// build and of public/, and a version from their content, so any change makes a new worker. The page
// carries the same version (`setpoint-build`), so an open one can tell when the server has moved to
// another. In development there's neither, and nothing is cached.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import {build as bundle} from 'esbuild';
import {defineConfig} from 'vite';
import type {Plugin, ProxyOptions} from 'vite';

const pageOrigin = process.env.SETPOINT_PAGE_ORIGIN;
const lan = process.env.SETPOINT_LAN === '1';

/** Passes a request from this Vite's own page on as from `origin`. */
function asPage(origin: string): ProxyOptions['configure'] {
  return proxy => proxy.on('proxyReq', (request, incoming) => {
    const sent = incoming.headers.origin;
    const own = incoming.headers.host;
    if (!sent || !own || !URL.canParse(sent)) return;
    const from = new URL(sent);
    const loopback = from.hostname === 'localhost' || from.hostname === '127.0.0.1';
    if ((loopback || lan) && from.host === own) request.setHeader('origin', origin);
  });
}

/** /sw.js in development: src/sw.ts bundled as is, with no shell. */
function serviceWorker(): Plugin {
  return {
    name: 'setpoint-service-worker',
    configureServer(server) {
      server.middlewares.use('/sw.js', (_request, response, next) => {
        bundle({entryPoints: [path.join(server.config.root, 'src/sw.ts')], bundle: true, write: false, format: 'iife', target: 'es2022'}).then(result => {
          response.setHeader('Content-Type', 'text/javascript');
          response.setHeader('Cache-Control', 'no-cache');
          response.end(result.outputFiles[0]?.text ?? '');
        }, next);
      });
    },
  };
}

/** The built sw.js with the app shell before it: the build's files and public/'s, and their version. */
function appShell(): Plugin {
  let publicDir = '';
  return {
    name: 'setpoint-app-shell',
    apply: 'build',
    // After Vite's own, which emits index.html.
    enforce: 'post',
    configResolved(config) {
      publicDir = config.publicDir;
    },
    generateBundle(_options, output) {
      const files = new Map<string, string | Uint8Array>();
      for (const [name, item] of Object.entries(output)) {
        if (name === 'sw.js' || name.endsWith('.map')) continue;
        files.set(`/${name}`, item.type === 'chunk' ? item.code : item.source);
      }
      if (publicDir && fs.existsSync(publicDir)) {
        for (const name of fs.readdirSync(publicDir, {recursive: true, encoding: 'utf8'})) {
          const file = path.join(publicDir, name);
          if (fs.statSync(file).isFile()) files.set(`/${name.split(path.sep).join('/')}`, fs.readFileSync(file));
        }
      }
      const list = [...files.keys()].sort();
      const hash = crypto.createHash('sha256');
      for (const name of list) hash.update(name).update('\0').update(files.get(name)!).update('\0');
      const version = hash.digest('hex').slice(0, 16);
      const worker = output['sw.js'];
      if (worker?.type !== 'chunk') throw new Error('The build has no sw.js.');
      // A classic script can't import: code it shares with the page would be split out, and it would never install.
      if (worker.imports.length) throw new Error(`sw.js shares code with the page (${worker.imports.join(', ')}).`);
      worker.code = `self.SETPOINT_SHELL = ${JSON.stringify({version, files: list})};\n${worker.code}`;
      // The page carries it too, hashed with its place still empty.
      const index = output['index.html'];
      const empty = '<meta name="setpoint-build" content="" />';
      if (index?.type !== 'asset' || !String(index.source).includes(empty)) throw new Error('index.html has no place for the build.');
      index.source = String(index.source).replace(empty, `<meta name="setpoint-build" content="${version}" />`);
    },
  };
}

export default defineConfig({
  plugins: [react(), serviceWorker(), appShell()],
  server: {
    cors: false,
    proxy: {'/api': {target: `http://127.0.0.1:${process.env.SETPOINT_PORT ?? 7430}`, changeOrigin: false, ...(pageOrigin ? {configure: asPage(pageOrigin)} : {})}},
  },
  build: {
    outDir: 'dist', emptyOutDir: true, target: 'es2022',
    rollupOptions: {
      input: {index: 'index.html', sw: 'src/sw.ts'},
      output: {entryFileNames: chunk => chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'},
    },
  },
});
