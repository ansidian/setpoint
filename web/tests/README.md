# How the checks work

The rules are in [AGENTS.md](../../AGENTS.md). This is how the machinery behind them works.

## npm test

Lint, typecheck, Vitest and the component tests (`components/*.test.tsx`, Vitest's browser mode in
a real Chromium with the app's stylesheets). It takes no lock and passes beside a browser run. Vitest runs one worker per performance core (vitest.config.ts), since one on an
efficiency core can miss a time limit. Component tests find by role, wait with `expect.element` or
`expect.poll`, use Vitest's clock for timed widgets, and reset module state (the toast); nothing in
`web/src/` is mocked.

No test reaches a model or any provider, whatever key `data/dev` holds: tests build their own
databases, and server/tests/loopbackOnly.ts refuses any fetch past 127.0.0.1. Model calls go to a
fake at the HTTP boundary (server/tests/fakeModels.ts).

`npm run test:watch` reruns the server and web tests on save, without lint, typecheck or the
browser-backed component and extension tests; `q` quits.

## Browser runs

- `npm run test:browser -- mail search` runs those spec files; `--only "board 17"` runs checks whose
  names start that way (not recorded for release:check).
- One shared lock (browser/lock.ts) across sessions: a run waits, saying whose, and gives up at 45
  minutes. A direct `node --test` takes the same lock.
- A file's checks run side by side in eight slots, so a check keeps nothing in module
  state another reads. A run ends with its time and slowest checks; past its budget, look there.
- Each check's server runs on its own copy of the seed in a temporary directory, never `data/dev`,
  so it never holds the dev key, and it's started with server/tests/loopbackOnly.ts, so its fetch
  reaches nothing past 127.0.0.1. A check that wants a model gives it the fake through
  `SETPOINT_DEV_AI_URL` (browser/fakeAlfred.ts).
- The server is a bundle made after the web build (browser/bundle.ts); native packages stay
  `external`. A direct `node --test` runs the source.
- Runs record no traces at first. A check that fails runs again with one (up to ten), kept under
  `test-results/browser/traces/`: `npx playwright-core show-trace <file>`. One that passes the
  second time still fails the run: it races. `SETPOINT_BROWSER_TRACE=1` records one the
  first time.

## Waiting in a check (harness.ts)

- Wait for what's read: `until`, a waiting locator, `point`; `goto` waits for first data and fonts.
- A fixed pause is only for a "nothing happened" check, says why on the line before, and is
  followed by `setpoint.idle()`. A bound under 5 s says why too; "at once"
  is proven by holding the server's answer (the lint asks).
- Timed windows are held: `holdToast`, `page.clock` with `pauseClock` and `runFor`, a held server
  answer, `SETPOINT_DEV_PROVIDER_HOLD` (a change in flight) or `SETPOINT_DEV_PROVIDER_DOWN` (a change
  answered 503, waiting to be tried again). A response waited for is read after `drawn`.
- One-shot reads of styles or boxes go through `rested`, as do helpers that call readers (the lint
  asks). A choice made from what's in sight or from timing is a pure rule with a table
  (`inSight`, `phoneSlide`, `nextAsk`).

## The visual net

- **Sweep** (browser/sweep.spec.ts, every browser run, ~40 s): main pages in Night at 1677, 1100,
  820 and phone. Fails on sideways scroll, clipped text, covered controls, broken images, missing
  fonts, failed requests, console errors; then axe in Night and Light at a 4.5:1 floor. A
  finding is fixed ("the sweep caught it") or decided and excluded by name.
- There are no page screenshots or board audit: the owner looks at the pages themself.
  The boards stay in design-export as the reference.

## release:check

Runs, cheapest and likeliest to fail first: npm test, the image build
(`git archive HEAD | docker build`), browser checks. Each step is skipped where it
already passed on what it reads in HEAD (passes.ts › INPUTS), so a docs-only commit is
ready in seconds, as is a boards-only one. `-- unit image` runs
just those steps.

## Dev data

- `npm run seed` loads the sample data into `data/dev/` (`SEED_NOW` in `@setpoint/shared` is its
  clock). With `data/news-snapshot/` present (server/src/dev/exportNews.ts), seed and try load real
  News from it; browser checks seed `--sample-news` and never see it.
- Search score (server/src/dev/scoreSearch.ts): runs `matchSearch` over
  `data/search-test/test.json`. `--migrate` scores the local prod snapshot at this checkout's
  migrations, `--terms`, `--reading-prompts` and `--readings` cover terms and model readings. All of it stays under `data/`, in the main checkout.
