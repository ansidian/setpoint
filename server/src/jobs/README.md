# Jobs (after News)

Jobs tracks the user's job applications from the mail they send, keeping each JD as it was. It's a module
that can be removed whole: everything lives in three folders, its tables are `jobs_` with
their own migrations, and the rest of the app reaches it only through the wiring points below. Mail
never imports Jobs; Jobs reads mail through [`mail.ts`](mail.ts), its one read-only window.

## The folders

- `server/src/jobs/` (this one): its tables ([`schema.ts`](schema.ts)), migrations ([`drizzle/`](drizzle),
  with their own table, `jobs_migrations`, run by [`db.ts`](db.ts)), pure rules ([`rules.ts`](rules.ts)),
  reads ([`queries.ts`](queries.ts)), routes ([`api.ts`](api.ts)), the seed ([`seed.ts`](seed.ts)), the
  drop migration ([`drop.sql`](drop.sql)) and its tests ([`tests/`](tests)). Reading mail:
  the worker and one email's read ([`reader.ts`](reader.ts)), its state and health
  ([`readerState.ts`](readerState.ts)), Haiku's prompt ([`prompt.ts`](prompt.ts)) and models and
  ledger ([`models.ts`](models.ts)). The JD lookup: its run and what it keeps
  ([`lookup.ts`](lookup.ts)), its pure rules ([`lookupRules.ts`](lookupRules.ts)), the platforms'
  APIs and posting pages ([`web.ts`](web.ts)), markdown cleaning ([`markdown.ts`](markdown.ts)) and
  its prompts ([`jdPrompt.ts`](jdPrompt.ts)). The history pass: starting, resuming and
  ending it ([`history.ts`](history.ts)), its state and progress ([`historyState.ts`](historyState.ts)),
  Settings › Jobs's turning on and off ([`settings.ts`](settings.ts)) and From history's Dismiss all
  ([`needsYou.ts`](needsYou.ts)); the reader reads it. Needs you's answers (the rest of
  [`needsYou.ts`](needsYou.ts)), the corrections ([`corrections.ts`](corrections.ts)), their Undo
  ([`undo.ts`](undo.ts)) and the guards that make every correction stick ([`stick.ts`](stick.ts)).
- `shared/src/jobs/`: its enums, API schemas and types, and the `jobs` live event (the contract
  needs a third folder, since `web/` can't import server code).
- `web/src/app/jobs/`: the page ([`JobsPage.tsx`](../../../web/src/app/jobs/JobsPage.tsx)), its table, Needs you
  and its answers, Per week, the status filter, the detail and its full posting, the shell's item
  and `4` ([`Nav.tsx`](../../../web/src/app/jobs/Nav.tsx)), its calls through `web/src/api/client.ts`
  ([`api.ts`](../../../web/src/app/jobs/api.ts)), what it writes ([`words.ts`](../../../web/src/app/jobs/words.ts))
  and its styles ([`jobs.css`](../../../web/src/app/jobs/jobs.css)); the menus ([`Menu.tsx`](../../../web/src/app/jobs/Menu.tsx),
  what they hold in [`menus.ts`](../../../web/src/app/jobs/menus.ts)), the candidate picker, the field in place, the area that takes a pasted posting
  ([`PastePosting.tsx`](../../../web/src/app/jobs/PastePosting.tsx)), and the toast with Undo ([`act.ts`](../../../web/src/app/jobs/act.ts)); the fillers of mail's slots, the JD chip with its
  popover and Applied before ([`InMail.tsx`](../../../web/src/app/jobs/InMail.tsx)); the states, the history pass's
  and the AI down's lines and Jobs off ([`States.tsx`](../../../web/src/app/jobs/States.tsx)), and Settings › Jobs with
  Settings › AI's Jobs group ([`JobsSettings.tsx`](../../../web/src/app/jobs/JobsSettings.tsx)). The shell imports only
  [`index.ts`](../../../web/src/app/jobs/index.ts).

- `extension/`: Setpoint on job boards, the Chromium extension that asks `POST /api/jobs/check`
  with Jobs's token ([its README](../../../extension/README.md)). It reaches Jobs only over HTTP and
  imports only `@setpoint/shared`, so it isn't one of the lint's folders, but it goes with Jobs.

Its tables point at mail by message id and account id only, as plain integers with no foreign key,
and nothing in mail's tables points back.

## The wiring points

Every line outside the three folders that knows Jobs exists. The lint rule (below) lets only the
files marked *imports* import the folders.

| File | What the line does |
| --- | --- |
| `shared/src/index.ts`, the last line (*imports*) | `export * from './jobs/index.ts'`: the contract reaches `@setpoint/shared` |
| `shared/src/api/live.ts`, the `JobsLiveEvent` import and the union's last member (*imports*) | the `jobs` live event is one of `LiveEvent`'s |
| `shared/src/enums.ts`, `LIVE_EVENT_TYPES` | `'jobs'` is a live event type |
| `server/src/live/feed.ts`, `merge` | two `jobs` events in one transaction merge into one, the later history progress kept |
| `server/src/server.ts`, the `./jobs/index.ts` import (*imports*) | brings in `migrateJobs` and `jobsApi` |
| `server/src/cli.ts`, the `./jobs/index.ts` and `./providers/ai/index.ts` imports (*imports*), `jobs-reread`, `jobs-repair-facts` and `jobs-repair-postings` and their lines in `USAGE` | reading again what was read before Jobs read HTML, the salaries and locations a reading cut, and taking away the application pages saved as JDs; the `./providers/ai/index.ts` import, the commands' `await` and `async` on `main` can stay, and `eslint.config.js`'s `JOBS_WIRING` line goes with it |
| `server/src/server.ts`, after `openDatabase` | `migrateJobs(sqlite)`: Jobs's tables, after the app's migrations |
| `server/src/server.ts`, `createApp`'s `routes` | `routes: [jobsApi(store)]`: Jobs's routes under /api, behind the session |
| `server/src/server.ts`, `createApp`'s `tokenRoutes` | `tokenRoutes: [jobsTokenApi(store)]`: the browser extension's POST /api/jobs/check, before the session, with Jobs's own token ([`token.ts`](token.ts)) |
| `server/src/server.ts`, `createApp`'s `alfred.registered` | `registered: [jobsAlfred]`: Jobs's tools for Alfred ([`alfred.ts`](alfred.ts)), reads and `propose_fix`, offered only while Jobs is on and its Read applications row in Settings › Alfred allows; its Fix applications row says whether a fix is proposed or applied by Alfred himself (`fixing`), through the functions Jobs's routes call, with Jobs's Undo |
| `server/src/alfred/registered.ts`, `AlfredOptions.registered` in `ask.ts`, `alfredSystem`'s and `alfredTools`' `registered` in `prompt.ts`, and `runTool`'s registered tools in `tools.ts` | the generic hook the line above uses: a module's tools, the words the prompt adds for them, the source kind they cite, and its `proposing` tools' fixes (`MAX_FIXES` an answer, the fix on screen named in a follow-up), and its `permissions`, its rows in Settings › Alfred (listed by `permissions.ts` while it's on; denied, the registration is left out of the question), and its `fixing`, how Alfred applies its fixes himself and says whether their Undo still works; with none registered, Alfred's prompt and tools are mail and calendar alone; it names no module, so it can stay |
| `shared/src/api/search.ts`, `AnswerApplicationOut`, `AnswerOut.applications`, `AskStep`'s `search_jobs`, `get_application`, `list_needs_you`, `jobs_for_emails` and `propose_fix`, and `askContextSchema`'s `application_id` | an answer's applications, Alfred's steps while he reads them, and the application open on Jobs; they import nothing, and with Jobs removed answers carry none |
| `server/src/db/schema.ts`, `alfred_turns.application_sources`, and `server/drizzle/0059_alfred_application_sources.sql` | each answer's applications, kept with it; with Jobs removed it stays empty, so it can stay |
| `server/src/alfred/ask.ts`, `contextLine`'s job application line | names the application open on Jobs in a thread's first question; it imports nothing |
| `shared/src/api/search.ts`, `FixProposalOut`, `AnswerOut.fixes`, `askInput`'s `fix` and `alfredActedInput`'s `fix` and `acted`; `server/src/db/schema.ts`, `alfred_turns.fixes`, and `server/drizzle/0060_alfred_fixes.sql`; `web/src/app/search/FixSteps.tsx`, its styles in `search.css`, and `applyFix`, `undoFix` and `alfredFixActed` in `web/src/api/search.ts` | a registered module's fixes in an answer, one at a time, each applied through the route it names (Jobs' corrections and Needs you's answers) with its toast and Undo; they name no module, and with Jobs removed answers carry none, so they can stay |
| `web/src/app/search/AnswerCard.tsx`, `ApplicationRow` and `.src.app` in `search.css`, and the `search_jobs` and `get_application` lines of `web/src/logic/search.ts` | an answer's application rows (company · status, then the role), opening `/jobs/12` (on the phone they show but don't open), and the trail's lines; they import nothing, and with no applications draw nothing |
| `server/src/cli.ts`, `jobs-token` and its lines in `USAGE` | issuing, rotating and revoking the extension's token |
| `package.json`, `extension:build`, the `typecheck` script's `tsc -p extension/tsconfig.json` and `@types/chrome` | building the extension and typechecking it |
| `vitest.config.ts`, the `extension/vitest.config.ts` project | the extension's tests in `npm test` |
| `eslint.config.js`, the extension's two blocks | its globals: Chromium's and the extension APIs' for `src/` and `tests/`, Node's for its build and config |
| `server/src/server.ts`, `jobsReader` and TriageWorker's `onSorted` | Jobs's reading worker, nudged each time triage sorts an email |
| `server/src/server.ts`, the engine's `workers` | `jobsReader` runs its `jobs_read` jobs on the sync engine: the reading, each JD lookup and each pasted posting's reading |
| `server/src/server.ts`, `jobsReader`'s `web` | `jobsWeb()`, the platforms' real APIs and posting hosts and GovernmentJobs' site, given only in production |
| `server/src/triage/worker.ts`, the `onSorted` option | the generic hook the line above uses: told after each email is sorted; it names no module, so it can stay |
| `server/src/db/schema.ts`, `JOB_KINDS`, and `server/drizzle/0021_jobs_reading.sql` | `'jobs_read'` is a kind of engine job (the migration rebuilds `jobs` for its CHECK) |
| `shared/src/enums.ts`, `AI_PURPOSES`, and the same migration | Jobs's three parts of the AI usage ledger: `jobs_emails`, `jobs_finding_jds` and `jobs_reading_jds` |
| `server/src/providers/ai/index.ts`, `ModelRequest.webSearch` | the generic hook Jobs's search uses: Claude's web search beside a call's tool, a paused turn resumed, searches counted; it names no module, so it can stay |
| `server/src/domain/aiCost.ts`, `webSearches` | web searches priced in the ledger at $10 per 1,000; generic, so it can stay |
| `server/src/api/app.ts`, `routes` in `AppOptions` and its mount after News's | the generic hook the line above uses; it names no module, so it can stay |
| `server/src/dev/sample.ts`, the `../jobs/index.ts` import (*imports*) | brings in `seedJobs` |
| `server/src/dev/sample.ts`, the end of `seedSampleData` | `seedJobs({sqlite, db, usage})`: Jobs's sample for `npm run seed`, `npm run try`, the browser checks and the tests' seeded worlds, with its AI usage this month where mail's sample has its own |
| `server/src/dev/sample.ts`, the last of `SAMPLE_EMAILS` | the Indeed match email Jobs's sample reads (mail's own data; it can stay) |
| `web/src/logic/live.ts`, `pathsForEvent`'s `jobs` case | a `jobs` event refreshes what's mounted under `/jobs`: the page, the shell's item (`/jobs/nav`), an open application and a search; and the line of a fix Alfred applied (`/alfred/actions/12`), whose Undo a later change ends |
| `shared/src/api/search.ts`, `AnswerFixActionOut` and `AskStep`'s `acted` fix; `server/src/db/schema.ts`, `alfred_actions`' `fix` kind and `undone_at`, and `server/drizzle/0088_alfred_action_fixes.sql`; `actFix` and the fixes in `server/src/alfred/acting.ts`; `FixLine` in `web/src/app/search/ActionLine.tsx` and the `acted` fix's glyph in `web/src/logic/search.ts` | a registered module's fix Alfred applied himself, as a line under his answer with the module's Undo; they name no module, and with Jobs removed no answer has one, so they can stay |
| `web/src/logic/route.ts`, the `jobs` route | `/jobs` and `/jobs/12` (an application open) in the address bar, `/jobs/12/posting` (Full posting from mail), `?q=` (Applied before's search) and `/jobs/from-history` (Settings › Jobs's Show); it names no module, so it imports nothing |
| `web/src/app/App.tsx`, the `./jobs/index.ts` import (*imports*) | `JobsPage` for the `jobs` route (the phone's goes to the Inbox), `goToJobs` for `4` (while it's on) and `jobsMailSlots` |
| `web/src/app/App.tsx`, `fillMailSlots(jobsMailSlots)` and the `./slots.tsx` import | Jobs fills mail's slots ([`InMail.tsx`](../../../web/src/app/jobs/InMail.tsx)): the reader's JD chip, and Applied before on the reader and the rows |
| `web/src/app/slots.tsx` | the generic slots the line above fills: a hook the Inbox's list calls with its rows, and the reader head's component; unfilled, both draw nothing; it names no module, so it can stay |
| `web/src/app/AllList.tsx`, `useRowSlot` and `{afterSubject(row)}` | each row draws the slot after its subject; it imports only `slots.tsx`, so it can stay |
| `web/src/app/Reader.tsx`, `<ReaderSlot>` before the actions | the reader's head draws the slot under the sender's line; it imports only `slots.tsx`, so it can stay |
| `web/src/app/Sidebar.tsx`, the `./jobs/index.ts` import and `<JobsNavItem>` after News (*imports*) | the sidebar's Jobs item with its Needs you count, and in the compact tier the rail's slot with its neutral badge |
| `web/src/app/palette/Palette.tsx`, the `../jobs/index.ts` import and `...jobsCommands()` in Go to (*imports*) | ⌘K's "Jobs 4", while Jobs is on (search stays out of ⌘K) |
| `web/src/app/palette/Palette.tsx`, the `jobs` line of `SETTINGS_SECTIONS` | ⌘K's "Settings › Jobs" |
| `web/src/app/settings/Settings.tsx`, the `../jobs/index.ts` import, `jobs: JobsSettingsPage` in `PAGES` and `...JOBS_SETTINGS_PATHS` (*imports*) | Settings › Jobs, loaded with the other pages as Settings opens |
| `web/src/app/settings/Ai.tsx`, the `../jobs/index.ts` import, `<JobsAiGroup>`, `<JobsUsageRow>` and `useJobsSpend()` in Usage this month's total (*imports*) | Settings › AI's Jobs group after News's, and Jobs's row in Usage this month, its total in the label's |
| `web/src/app/settings/parts.tsx`, `Page`'s `note` | the generic hook Settings › Jobs's "62 applications" uses; it names no module, so it can stay |
| `web/src/logic/route.ts`, `'jobs'` in `SETTINGS_PAGES` | Settings › Jobs between News and AI, and /settings/jobs |
| `web/src/logic/settings.ts`, `SETTINGS_NAV`'s `jobs` | Settings' nav item, Jobs with `work` |
| `web/tests/components/jobs.test.tsx` (*imports*) | the component tests of Per week, the status filter and the full posting, the menus, candidate picker and title field, the JD chip, popover and Applied before, the words, the Pinned shelf's order, and the extension's chip saying an application's standing as mail does (removed with the module) |
| `web/tests/browser/jobsMail.spec.ts` | the browser checks of the slots against the seed; with Jobs removed it goes, as `jobs.spec.ts` does; it imports nothing from the folders |
| `web/tests/browser/jobsStates.spec.ts` | the browser checks of the states, Settings › Jobs and Settings › AI's Jobs group in Night and Light; it goes with Jobs, and imports nothing from the folders |
| Jobs's lines in `web/tests/browser/settings.spec.ts` (30a's nav, 30b's Jobs group, its usage row and the total with it, $25.20 for $21.35), `sweep.spec.ts` (the states and Jobs off, with their `node:path` and `node:sqlite` imports) and `web/tests/shell.test.ts` (`/jobs/from-history`) | they import nothing from the folders; with Jobs removed, the boards' Jobs patches go too |
| `web/tests/browser/jobs.spec.ts`, and Jobs's lines in `sweep.spec.ts`, `news.spec.ts`, `palette.spec.ts`, `compact.spec.ts` and `web/tests/shell.test.ts` | the browser checks and the sweep's Jobs route; the shell's lists that now name Jobs; they import nothing from the folders |
| `server/vitest.config.ts`, `include` | runs `src/jobs/tests/` |
| `eslint.config.js`, `ROOT`, `JOBS_FOLDERS`, `JOBS_WIRING`, `moduleBoundary` and its block, and the `node:path` and `node:url` imports only they use | the lint rule |

`web/src/api/live.ts` listens for every type in `LIVE_EVENT_TYPES`, so it needs no line of its own.

The slots on the reader and the row are in the table: with Jobs removed, `fillMailSlots` goes with
App.tsx's import, and the slots draw nothing.

The hook is triage's, not storing's: Jobs reads an email only once triage has typed it, so being
told when one is stored would tell it nothing it could act on. A missed nudge costs nothing: the
worker looks for what waits every five minutes, and after a restart.

The `onSorted`, `JOB_KINDS` and `AI_PURPOSES` lines don't import Jobs, so they aren't in `JOBS_WIRING`:
the lint rule still refuses an import of Jobs from triage.

## Reading mail

- **What:** emails triage has sorted in the accounts Jobs lists (every email in Jobs, only Career
  elsewhere), received since Jobs was last turned on (`jobs_settings.enabled_at`), not in
  `jobs_emails_read`. Oldest first, one at a time, and an email triage hasn't sorted yet holds back
  the ones after it for up to a day, so a confirmation is read before its update.
- **How:** [`reader.ts`](reader.ts)'s `JobsReader` runs the one `jobs_read` job on the sync engine,
  queued by a nudge from triage's `onSorted` or by its five-minute rescan. Each email is read once by
  Haiku 5.5 ([`prompt.ts`](prompt.ts)), written to the ledger as `jobs_emails`, and what it read is
  kept in `jobs_emails_read`; [`rules.ts`](rules.ts)'s `planEmail` decides what it makes.
- **The AI down:** the job fails by the one retry policy and the emails wait; `GET /api/jobs` carries
  `reading` (how many wait, and since when it's down), and a `jobs` event naming nothing goes out when
  that changes. A missing key waits for Settings › AI, and the rescan tries again.
- **The JD lookup's seam:** a confirmation makes its application with `jd_lookup = 'looking'` and `jd_lookup_at`
  set: its lookup is due. The ledger's `jobs_finding_jds` and `jobs_reading_jds` are the lookup's.
- **The history pass's feed:** the history pass reads the older mail oldest first through the same `readEmail` and
  rules, with `fromHistory`. Each is read once whichever reads it first.

## The JD lookup

- **When:** a confirmation the reader reads leaves its application at `jd_lookup = 'looking'`. After each
  reading run and on the five-minute rescan, `queueDueLookups` queues a lookup for each one still
  open; one closed before its lookup started goes back to `none`. Look it up
  (`POST /api/jobs/applications/:id/lookup`, any application, open or closed), Track this and
  the history pass call `requestLookup(store, id)`, which marks it `looking` at once, answers its
  waiting JD to confirm and queues the job; a saved JD answers `saved` (409 on the route) and is
  never replaced.
- **How it runs:** each lookup is a `jobs_read` job keyed `jobs_jd:<application>` on Jobs's own
  worker, so no new engine kind and no main migration; one that fails waits out its own backoff by the
  one retry policy. Six failures end the job; the rescan queues it again an hour later
  (`LOOKUP_COOL_OFF_MS`), so it stays `looking` and is never "No JD found". Without a web (any
  non-production run) lookups aren't queued, and one requested by hand finishes doing nothing.
- **Where, in order:** the emails' posting links (a platform's posting, Indeed's view-job link, a
  careers page; never a link about the account or the email, or an application's own page, by a
  whole path segment such as `candidates` or `apply`, unless a platform's posting id is in it, since
  that's read by its id), then Greenhouse, Lever and Ashby's public APIs by board name, or
  GovernmentJobs' search in their place, then Sonnet 5.5 with web search only when those cleanly
  missed, on the platform the application names first, then the employer's careers site, then job
  boards. Haiku checks what a link or a platform found, and
  a page that isn't a posting is `no`, whatever company and role it names, as is one saying the
  posting has closed with no description of the job; Sonnet's search judges its own. Confident is
  saved with Haiku's reading; unsure offers up to three candidates as a JD to confirm; nothing is
  `not_found`.
- **GovernmentJobs:** it has no public API and an email names no agency, so an
  application through it (the platform triage named, or a sender at a governmentjobs or neogov
  domain) reads the site's own search for its title: `/jobs?keyword=<title>`, page 1, ten results
  across every employer (web.ts `governmentJobsSearch`). Results are kept only for the application's
  employer (lookupRules.ts `sameEmployer`, stricter than `sameCompany`: a city and the county of its
  name are two employers), ranked by title, and up to three are read as ordinary pages, whose
  JSON-LD gives their date and text, then checked by Haiku with source `platform` and site
  `GovernmentJobs`. One `match` is saved; maybes wait in Needs you. A title with no result (a closed
  posting), markup Jobs doesn't recognise, a 404 or a 403 is a miss and search runs; a 5xx, a 429 or
  the network is a failure to retry.
- **What the search offers is opened:** a sole `match` that reads is saved with no check.
  Otherwise each candidate is opened (web.ts `openLink`): one that's gone (a 404, a 410, a platform
  saying it isn't there) is dropped; one Jobs can't read (a 403, a non-HTML answer, a page drawn by
  script) stays, since the user can open it in a browser, marked `jobs_jd_candidates.unreadable` for
  the picker to say so, and so does one whose page failed (the network, a 5xx, a 429, a
  timeout), unmarked, which doesn't fail the lookup; and those that read go to Haiku
  in one call, whose `no` drops one and whose `maybe` or `match` leaves it a maybe. Haiku never
  saves a candidate. A failed check fails the lookup, like any model call, and its retry searches
  again.
- **While it runs** the row's `jd` is `{state: 'looking', looked_at: <when it began>}`; its end comes as
  a `jobs` event naming the application (and any Needs you item).
- **Stopped:** `POST /api/jobs/applications/:id/lookup/stop` (`stopLookup`), the detail's
  Paste the posting while it's looked up, ends it at once as `not_found` with `jd_lookup_stopped_at`
  set (`jd.stopped`, "Lookup stopped"), letting go of a pick being read; any later lookup or answer
  clears it. The running job watches the `jobs` events for its application and, once it's no longer
  `looking` (stopped, pasted, Undo), aborts its model and web calls and finishes, never retried.

## The history pass

- **When:** turning Jobs on (`PATCH /api/jobs/settings {enabled: true}`, [`settings.ts`](settings.ts))
  sets `enabled_at` and starts it ([`history.ts`](history.ts) `startHistory`): what the accounts it
  lists hold from before then that Jobs hasn't read, the Jobs account in full and Career elsewhere.
  Its `total` is fixed then; mail arriving meanwhile is the live reader's. Off stops it (and the live
  reader) where it is; on again, or other accounts while on, start a new pass over what's still
  unread from before `enabled_at` (mail that came while Jobs was off among it). One with nothing to
  read leaves the last pass's record, so a second turn-on reads nothing.
- **How it runs:** one `jobs_read` job keyed `jobs_history` on Jobs's worker, reading oldest first
  through `readEmail` with `fromHistory` (reader.ts `readHistoryEmails`), checking before each email
  that Jobs is still on and the pass the same. What it has read is jobs_emails_read itself, so a
  restart goes on from the next email and nothing is read or charged twice. The AI down fails the
  job by the one retry policy and the pass is `waiting`; the rescan (and triage's nudge) queues it
  again while it runs.
- **Unsorted mail** in its window is waited for: triage sorts it again once it's back, and only its
  kind says whether a Career-only account's email is one to read. Backfilled mail is sorted as it
  lands (rules only), so it never waits; the Jobs account's is read whatever kind the rules gave it.
  In a Career-only account backfilled mail is read when it's Career, or typed a confirmation or
  rejection (by triage's extraction, or the rules until it runs), or sent from a hiring platform's
  mail domain (mail.ts `HIRING_PLATFORM_SENDERS`), since the rules make few emails Career and the
  extraction never changes the kind. Live mail there stays Career only. An email the provider refuses
  outright (a 400) is passed over, the pass ends without it, and a later pass tries it again.
- **JDs:** the applications it makes start at `jd_lookup = 'none'`, so no lookup runs while a later
  email may still close them. At its end (`finishHistory`) the open ones never looked up become
  `looking` with `jd_lookup_from_history`, and the worker queues them (`queueDueLookups`); closed ones
  stay `none`. An unsure lookup they end in is a JD to confirm in From history; Look it up by hand
  clears the flag, so its candidates are today's.
- **Progress** (`historyState.ts` `historyStatus`): `{state, read, total, started_at, finished_at}` as
  `history` on `GET /api/jobs` and `GET /api/jobs/settings`, and on every `jobs` event the pass sends
  (each email it reads, its start and end, the AI going down). While it runs, `read` counts
  jobs_emails_read rows read since it started for mail from before its cutoff; once done it's kept.
  `state` is `waiting` while it runs and the reader is down.
- **From history:** `POST /api/jobs/from-history/dismiss` resolves every waiting From history item
  as `dismissed`, the same as ignoring each ([`needsYou.ts`](needsYou.ts)), and answers their ids;
  `POST /api/jobs/from-history/undo {needs_you: [ids]}` brings back those still dismissed.

## Search

- **What:** `GET /api/jobs/search?q=…` ([`search.ts`](search.ts), run over the store by `queries.ts`
  `jobsSearch`): company or role first, then an application whose JD's text alone matched, with the
  line it matched. Jobs's own: mail's search and ⌘K never see it.
- **Company or role** ranks best first, then newest: the query's words start the company's name in
  order, the last perhaps unfinished ("wide world", "humon"); they start words of the company; of the
  role; of the two together. Case and punctuation never count, as companies match elsewhere.
- **In a JD:** each query word starts a word of the saved posting's text; the line is quoted from the
  first word's match, up to six words back (stopping at a clause's start) and eleven on (stopping at a
  sentence's end), with an ellipsis at each end. Newest first.
- **The shell's item:** `GET /api/jobs/nav` answers whether Jobs is on and today's Needs you count,
  for the sidebar, the rail, ⌘K's Go to and `4` on every page; it's under `/jobs`, so the `jobs`
  event refreshes it.
- **The empty pane's recent movement**: `GET /api/jobs/movement` ([`queries.ts`](queries.ts)
  `jobsMovement`) answers each application's latest status change, newest first, the last eight: an email
  that set a status it didn't have or a status set by hand (from what its emails had set). Turning
  Ghosted isn't a move: it's the clock, not news. With the accounts Jobs reads and its earliest email, for the pane's quiet
  line. It's under `/jobs`, so the `jobs` event refreshes it.

## Alfred

- **What:** [`alfred.ts`](alfred.ts) registers four read tools and `propose_fix` with Alfred, from
  `server.ts`, offered only while Jobs is on (read on each question). With Jobs off, Alfred's prompt
  and tools are as if Jobs weren't there.
- **`search_jobs`:** Search's matching, with the posting's summary, must-haves, nice-to-haves, salary,
  location and workplace added to its text, then filtered by status (Ghosted as its own) and by words
  in an in-process application's step. With no words, it lists what the filters match. Up to 25.
- **`get_application`:** an application's detail: the posting (its text capped at 12,000 characters),
  the timeline (each email still in the mail by its `message_id`, which Alfred may then read and cite),
  the open Needs you items at its company, and the applications to it before.
- **`list_needs_you`:** Needs you as the page lists it (From history only when asked), each item's
  id, kind, reason, email and `message_id`, an update to assign's applications at its company and a
  JD to confirm's candidates. Up to 40.
- **`jobs_for_emails`:** `jobsInMail` for emails the conversation has seen: the application each
  belongs to, or null.
- **`propose_fix`:** offers one of Needs you's answers or a correction (merge, assign, track, not a
  job, move, not about this, status, pick a JD, not an application) for the user to apply. It changes
  nothing. The model gives the action and ids; the line ("Merge Litware · QA Engineer (Platform) into
  Litware · QA Engineer"), the route, the toast's words and Undo (`/jobs/undo/{undo}`) are Jobs' own,
  checked as the route would check them. Alfred refuses it past five an answer; it needs no other
  guard, since it changes nothing until the user applies it. The page shows the fixes one at a time and Apply posts the route.
- **Citing:** every application the tools gave can be one of the answer's sources: `{application_id,
  company, title, status}`, the status the word the row shows. Posting text and the lines taken from
  emails are fenced as `<job_content>`, untrusted.

## Needs you's answers and the corrections

- **The routes** (each answers `JobsChangeOut`, `{undo, application}`): a candidate picked
  (`POST /applications/:id/jd/pick`), None of these (`…/jd/none`) or the posting pasted
  (`…/jd/paste`); Assign to…, Track this and Not
  about a job (`POST /needs-you/:id/assign|track|not-a-job`); the title or company
  (`PATCH /applications/:id`), Set status and Let emails decide (`POST …/status`, `{status: null}`),
  Merge with… (`…/merge`), Not this posting, Not an application (`POST …/not-this-posting|not-an-application`)
  and Delete (`DELETE /applications/:id`); an event's Move to… and Not about this
  (`POST /events/:id/move|not-about-this`). `POST /undo/:token` is the toast's Undo. Look up the JD
  again is the lookup's `…/lookup`. All under /api/jobs.
- **Undo** ([`undo.ts`](undo.ts)): before it writes, a correction keeps every row it may touch (its
  applications with their events, JD, candidates, hand-set fields, aliases and turned-down postings,
  the Needs you items, the emails' read records and blocks) in `jobs_undo`, and says what it made.
  Undo puts those rows back with their ids and takes away what it made, so a merge, a delete or a block
  comes back whole. A snapshot is kept a day.
- **Every correction sticks** ([`stick.ts`](stick.ts), the one place the reader, the rules, the
  history pass and the lookup ask): a field set by hand (`jobs_hand_set`) is never written again, but
  for one exception, an email that sets a status (`emailSetsStatus`, used only by the reader's
  event and by an email the user brings to an application); a merge, a move, an assignment and an
  edited title or company leave the application answering to the company and role they brought
  (`jobs_aliases`, rules.ts `Alias`), so a later email finds it; Not an application blocks its emails
  and its company and role (`jobs_blocked_emails`), and Delete blocks nothing; a posting
  turned down by None of these or Not this posting (`jobs_rejected_postings`) is never saved or
  offered again, and a lookup writes only while its application is still `looking` (`stillLooking`),
  so Undo or a correction made while it ran wins. Emails are read once, so a history re-run never
  replays one the user moved, assigned or took off.
- **A pick** (lookup.ts `requestPick`) marks the candidate and queues the application's lookup job,
  which reads that one link and saves it with Haiku's reading and no check; the other candidates stay
  for Not this posting. Without a web (a dev run) it stays `looking`, as any lookup does. One it
  can't read ends `not_found` with the pick as its link, and Look it up then turns that link
  down before it clears the candidates, so that search can't offer it again.
- **The posting pasted** (`POST …/jd/paste`, corrections.ts `pastePosting`): trimmed, refused
  under `MIN_POSTING_CHARS` once cleaned or over `MAX_PASTED_CHARS` (a message for the page, never
  cut, unlike a page's 60,000), or with a JD saved (409). Otherwise it's the JD at once: markdown from
  `plainToMarkdown`, the pick's link or null, an empty reading, source `pasted`. A `jobs_read` job
  keyed `jobs_pasted:<posting>` then has Haiku fill the reading (lookup.ts `readPasted`) on the one
  retry policy, with no web needed, on the ledger as `jobs_reading_jds`, and sends the `jobs` event
  as it lands. It writes only the reading, and nothing once the posting has gone (Undo, Not this
  posting), and a reading that fails for good leaves the JD saved without it. By the posting's id,
  a second paste after Undo has its own job and a merge carries it along.
- **Track this** makes the application from the email: Applied on its date, First seen, In process
  (Offer for an offer), and requests its lookup.
- **A merge, a move or Not about this** settles the status from the emails again (rules.ts
  `statusFromEvents`) unless the user set it; an email brought in that sets a status later than one
  set by hand takes over, as it would have on arrival.

## Jobs in mail

- **What:** `GET /api/jobs/mail?messages=1,2,3` ([`queries.ts`](queries.ts) `jobsInMail`) answers what mail's
  slots draw for a page of rows, or the email the reader has open, in one request (up to 500 ids):
  for each email with something, the application it belongs to (its event's, for the reader's JD
  chip), and Applied before. Emails with nothing are left out, and everything is while Jobs is off.
  It only reads, so the Inbox's counts never change.
- **Applied before** (rules.ts `appliedBefore`): only on an email Jobs read as a job board's
  match ("<title> @ <company>", `jobs_emails_read.event = 'match'` with its company). Its company
  matches applications as an email's does: loosely (`sameCompany`) and by the companies corrections
  gave them (stick.ts `knownApplications`' aliases). The badge names the most recent; `query` is the
  search that shows them all on Jobs (the words their companies share, else the newest's company).
- **The slots** ([`web/src/app/slots.tsx`](../../../web/src/app/slots.tsx)): mail's list calls `useRowSlot(rows)` with
  every row it holds and draws what it answers after each subject; the reader's head draws
  `<ReaderSlot row>` under the sender's line. App.tsx fills both with `jobsMailSlots`
  ([`InMail.tsx`](../../../web/src/app/jobs/InMail.tsx)) before the first draw. The list's rows are asked
  about in one request, then one for each set it adds (a page, a day's Noise opened, new mail), never
  one per row; the reader asks for its one email. Being under `/jobs`, a `jobs` event refreshes both.
  Neither draws on the phone or while Jobs is off, and nothing is asked then.
- **Leaving for Jobs:** the JD chip's popover goes to `/jobs/12` (Open in Jobs) or `/jobs/12/posting`
  (Full posting), the application arriving with its pane simply there; Applied before goes to
  `/jobs?q=<query>`, searched. The page drops what the address carried once it's arrived.
- **The seed** keeps the Indeed match email as the reader would have read it (its event, company and
  role), so its badge shows (board 37c).

## States and Settings

- **The page's lines** ([`States.tsx`](../../../web/src/app/jobs/States.tsx), 38a, 38b): `GET /api/jobs`'s `history`
  draws the pass's line while it's `running` or `waiting`, and its
  check and "Read 330 emails" once it's `done`; `reading` draws the AI down's line, worded by its `cause`
  (`unreachable`, `rate_limited`, `refused`, `no_key`; [`readerState.ts`](readerState.ts)), counting what waits
  for the reader and what a held pass has left. Both fold in and out as mail's health lines do, by
  `jobs` events.
- **Off** (38c): the page's one line, with Turn on opening Settings › Jobs, its switch focused. `4` opens it;
  the sidebar, the rail and ⌘K's Go to leave Jobs out.
- **Settings › Jobs** (39a): `GET`/`PATCH /api/jobs/settings`. Reads is a select on each account,
  sending the whole list; Show goes to `/jobs/from-history`, From history unfolded.
- **Settings › AI's Jobs group** (39b): `GET /api/jobs/ai` ([`models.ts`](models.ts) `jobsAi`): the three models,
  whether there's a key, and this month's ledger for `jobs_emails`, `jobs_finding_jds` and `jobs_reading_jds`
  in total and in parts. The seed's usage ([`seed.ts`](seed.ts) `JOBS_USAGE`) is $3.85, loaded with mail's
  sample usage (`npm run seed`, `npm run try` and the browser checks; the tests' worlds start empty).

## The lint rule

`module-boundary/jobs` in [`eslint.config.js`](../../../eslint.config.js) refuses an import of
`server/src/jobs/`, `web/src/app/jobs/` or `shared/src/jobs/` from any file outside them except the
files marked *imports* above (`JOBS_WIRING`). Relative imports are resolved, so a longer way round is
refused too. [`tests/boundary.test.ts`](tests/boundary.test.ts) proves it with the repository's own
config.

## Migrations

From `server/`, after changing [`schema.ts`](schema.ts):

```
npx drizzle-kit generate --config src/jobs/drizzle.config.ts --name <what changed>
```

## Removal

1. Delete `server/src/jobs/`, `web/src/app/jobs/`, `shared/src/jobs/` and `extension/`.
2. Delete the wiring lines above (the generic `routes` hook in `app.ts`, triage's generic `onSorted`
   option and the Indeed email may stay), and `'jobs'` from `LIVE_EVENT_TYPES`. `'jobs_read'` in
   `JOB_KINDS` and the `jobs_*` purposes in `AI_PURPOSES` may stay too, as the AirNow key's name does:
   dropping them rebuilds `jobs` and `ai_usage` for their CHECKs, and the ledger keeps Jobs's past
   rows. A queued `jobs_read` job with no worker is finished by the engine as one with nothing to run.
3. On each database Jobs ran on, apply `drop.sql` (keep a copy before deleting the folder): it drops
   every `jobs_` table and `jobs_migrations`, and leaves mail untouched
   ([`tests/drop.test.ts`](tests/drop.test.ts) proves it on a database holding both).
4. `npm test`.
