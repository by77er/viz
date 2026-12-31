# Where everything stands

Written for whoever resumes this work. It lives on the development branch only and is deleted when the work
it lists is done; it is not for `main`. Newest section first; the older ones are history.

## State 2026-12-31, 23:25 UTC: resumed

The work paused by the owner on 24 December goes on since 31 December, 15:26 UTC, with at most four agents at a time.

**Merged and live today:** #40 to #48, #50 to #56. The security review of the platform is published (`design/reviews/platform-2026-12/security.md`); eleven of its twelve findings are repaired, and the
twelfth, how many requests a tenant may send, is the owner's decision (`open.md` there). 63 of the 184 findings of the platform review are repaired on `main`; each of the others is a marked test or a row of `open.md`.

**On the way, in the order they are to be merged.**

| Branch (`…-<name>`) | What | Where it stands |
|---|---|---|
| `slo` | SLO buckets counted once (D117a, MON-F2, the last blocker of the review) | reviewed twice, the last repairs are being finished; not pushed yet |
| `demo2` | the public demo with everything the app has now | the recording is made and checked; a design review rejected the pages, repairs are under way |
| `ops` | deploying and operating safely (D120) | repaired after its review; tried on the stage `dep` tonight |
| `consent` | the page where a person approves an MCP client (D107) | redrawn; the second design review is running; not pushed yet |
| `histograms` | OTLP histograms and exponential histograms (D108) | reviewed twice, repairs under way |
| `chart` | version 10 of the chart (D118) and its speed | speed sessions and a design review are left |

Then, one after another: the notifications' small findings, queries, storage maintenance, rules, the rest of ingest, the agents' tools for logs and traces, and the app's missing views (logs, traces, editing of dashboards and monitors).

**On Cloudflare.** Production, the public demo `viz-demo-frozen` (never destroy it), `viz-spike-s12-reload` (waits for a test on a phone), and the stage `dep` (S32), which refuses everything after 2027-01-01 08:52 UTC; to delete
it: `node deploy/resources.mjs destroy --stage dep`.

**How to resume in a new session.** The newest `work-<time>.tgz` in the private R2 bucket `viz-work-backup` holds, for each worktree, `head` (commit and branch), `commits.bundle` (what is on no remote
branch), `changes.patch` and `new-files.tar`; `notes/notes.tar` holds the notes: read `lead/STATE.md` first, then `BRIEF.md`, `TRIAGE.md` and `handover/`. Objects are deleted 60 days after they were written. Delete
the bucket when the work is done.

## State 2026-12-06 ~02:00 UTC: core functionality complete

- **Traces and logs are on in production** (#21, owner's go-ahead 2026-12-06; D91's ceilings
  accepted). The first deploy after the merge stopped at the checks: two of D89's retention-due
  tests assumed the sim's data falls on one UTC day, which fails between about 00:00 and 03:00 UTC
  (fixed in #26, reproduced and verified at 01:34 and 01:36 UTC). The deploy of #26 carried the
  switch: viz-ingest `INGEST_SIGNALS` and viz-query `QUERY_SIGNALS` = "traces,logs", every Worker
  at its floor, smoke passed. Checked by hand on production: one OTLP span posted to `/v1/traces`
  read back by `/api/traces/<id>`, one OTLP log record read back by Loki `query_range`.
- **Tenant `main` retention set** through control (version 1, KV published): metrics 30 days,
  traces 7, logs 30.
- Also merged: #25 (design page and README brought to main's state; design page republished).
- Open follow-ups as in the previous entry, plus: other suites using the sim's `daysBack` were not
  audited for the same hour dependence; configure a `SMOKE_KEY` so the deploy's smoke test writes
  and reads data.

## State 2026-12-05 ~17:00 UTC

- **Merged and deployed** (production healthy after each): #22 (D89 retention: owed maintenance
  sent from the alarm, stale retention record refused, nothing expired on give-up), #23 (D85
  per-tenant limits for traces and logs: leaky bucket per shard in bytes rebuilt from `batch.rate`,
  one fail-closed `LIMIT_CEILINGS` parser in contracts, query limits that only lower; four review
  rounds, last approve), #24 (D83/D84/D88 keys in Settings and a first key that can sign in; design
  review r6 approve; the phone full-job `settingsShell` row is recorded as not settled in
  `app/README.md`, author's sessions over budget, reviewer's under).
- **Waiting on the owner:** #21 turns `INGEST_SIGNALS`/`QUERY_SIGNALS` on for production (D91);
  merging it accepts D91's ceilings. Green and up to date with main at bb3eb03. After it deploys,
  set `main`'s retention (traces 7 days, logs 30) through control.
- **Open follow-ups:** keys m-r5-1 (column widths need length tokens), m-r6-1..3; D85 round-1 m-5
  (operator-only record), no stage measurement of the rate rebuild, Settings does not show the
  limit fields; B1 leftovers; optional logs/traces UI and monitor editing.
- Lesson: an orphaned `wrangler dev` from a finished review held port 18960 and hung every lock
  waiter for 45 minutes. Reviewers and builders must stop servers and check the port.

## State 2026-12-05 ~12:30 UTC

- Also merged and deployed: #18 (query split test race; a second cause remains, re-investigated on
  `…-query-flake2`), #19 (S19's fixes: D90 re-read shipped off, narrower watermark range, `FLUSH`
  bounded; D91 plan; nothing turned on). Production healthy after each.
- Open fix passes after adversarial reviews: keys (protocol r5 nits + phone speed, design re-review
  next), retention D89 (M-1 outbox blocked by a failed queue send, M-2 stale KV read), limits D85
  (M-1 unbounded window, M-2 large request starved, M-3 ceilings, M-4 cross-tenant mutants).
- Being prepared: the switch PR (`…-signals-switch`); the owner accepts D91's ceilings by merging it.
- Decision numbers: D83/D84/D88 keys, D85 limits, D89 retention, D90/D91 signals (main).

## State 2026-12-05 ~10:00 UTC

- **Merged and deployed:** #13 (D82 traces/logs write side), #14 (D81 read side), #15 (dashboards and
  monitors listed; its deploy failed on TS2307 because `app/mock` imported `ruler/src`), #16 (the mock
  carries its own copy of the ruler's humanize; CI builds the app from the deploy's export; deployed,
  production serves all five views), #17 (THIRD_PARTY rows and Prometheus licence/NOTICE for the
  ruler's humanize transcription). INGEST_SIGNALS and QUERY_SIGNALS are still off for `main`.
- **Keys** (`…-keys`): protocol review r4 approve-with-changes (N4-1..3, a hanging mutant); design
  review r4 reject on speed only (desktop firstPaint 108–140 ms vs 100). One fix pass running; then the PR.
- **Running:** switch-on readiness (`…-signals-on`, stage s19); retention and physical deletion
  (`…-retention`, stage s20); root cause of `query/test/split.test.ts` failing once on #15's deploy
  (`…-query-flake`). Each opens its own PR after review.
- **Queued:** D85 per-tenant limits (after the signals branch: both touch shard); switch signals on for
  `main`; B1 leftovers; optional logs/traces UI and monitor editing.

## Resumed 2026-12-04: finishing core functionality (owner: "finish the implementation in parallel; Opus 5.5")

Core = metrics, traces and logs ingested and queryable; dashboards and monitors listed; per-tenant
limits enforced; retention verified; keys manageable; operator-created tenants. Running now, each
builder on Opus 5.5:
1. dashboards and monitors round-4 fixes (dev branch `app/`), then a re-review and a PR listing them;
2. D82 traces/logs write side (`…-signals-write`): merge main, mutants, PR body;
3. D81 traces/logs read side (`…-signals-read`): merge main, search in waves, mutants, S17 stage, Grafana;
4. D83 keys in Settings and a first key that can sign in (`…-keys`, from main).
Queued after 2 and 3 merge: per-tenant limits enforced (D84), retention and physical deletion verified
on a stage, switching INGEST_SIGNALS/QUERY_SIGNALS on for `main`, B1 leftovers. Each protocol change
gets an adversarial review; each UI change an independent design review.

## Paused 2026-11-28 evening (owner out of budget)

- **Production** (`viz.bitcru.sh`, release 39468db): the API, ingest with D77, and the web UI (Explore,
  Help, Settings; dashboards and monitors served but unlisted, D78). Tenant `main` bootstrapped; its
  keys were handed to the owner (scratch `prod-keys/`: delete once the owner confirms they saved them).
  `vis.bitcru.sh` is an alias (D75). The zone's Web Analytics beacon is blocked by the app's CSP.
- **Merged today:** #9, #10 (viz.bitcru.sh), #11 (D77 ingest), #12 (the UI, on the owner's decision).
- **In progress (each paused with a "Paused" note):** round-4 fixes for dashboards and monitors on this
  branch (`app/README.md`), then a re-review and a one-line PR adding them to `RELEASED_VIEWS`;
  traces and logs read side (D81, branch `…-signals-read`, `spikes/s17-signals-volume/`) and write side
  (D82, branch `…-signals-write`, `spikes/s18-signals-write/`), each to get an adversarial review.
- **Decision numbers in use:** up to D80 on main; D81 and D82 reserved for the signals work. D80 needs
  the D-M3 colour rule amendment (in the round-4 fix report).
- **Open:** B1 (phone Chart→Table rows; F1 due 2026-12-31); design-system tool minors; Event Timing
  as the speed tool's definition of "shows"; metric-name catalog and metadata (suggested); tenantship
  deferred by the owner; rotate the Cloudflare token (owner).

## Waiting on the owner

1. ~~A stage deploy, or an override~~: the owner allowed stage deploys, standing (2026-11-28, in
   `AGENTS.md`). S13 ran and passed; pull request #9 merged (`375e9ba`) and deploys from `main`.
2. ~~The GitHub `production` environment~~: set up by the owner (2026-11-28).
3. **Rotate the Cloudflare API token** (printed in one agent's output on 2026-11-27). Not yet confirmed.
4. ~~Delete `viz-spike-s0-do-billing`~~: done 2026-11-28.
5. Optional: open the S12 page on a real phone (`spikes/s12-reload-on-a-phone/README.md`); it is the
   one thing that would reopen the waived design-system blocker. Then that Worker is deleted.
6. ~~Move to `viz.bitcru.sh`~~: done (D75, pull request #10, deployed 2026-11-28). Removing the `vis`
   alias waits for the owner's word.
7. People, teams and invite codes: explored (`design/proposals/accounts-and-teams.md`), then
   **deferred by the owner** (2026-11-28): "get the core system working first, then worry about
   tenantship". Core first: the UI live, ingest correctness and throughput, traces and logs queryable at
   real volume, compaction within its CPU, per-tenant limits enforced.

## What is deployed on Cloudflare

| Name | What | Until |
|---|---|---|
| production (`viz-gateway` and six more) | release 5255b39 (pull request #10, D75) since 2026-11-28 ~10:08 UTC at **`viz.bitcru.sh`**; `vis.bitcru.sh` kept as an alias (data paths served with Deprecation headers, everything else 308 to viz). The API only, OAuth with D70's rate limits. Host checks passed by hand after the deploy | |
| `viz-preview-app` (workers.dev) | spike S14: the web app's build (Explore, dashboards read-only, Help, Settings) on the app's **mock** API | answers 410 after 2026-12-04; delete when the gateway serves the app |
| `viz-spike-s12-reload` (workers.dev) | static pages for the phone test | until the owner has tested or declined |
| `viz-spike-s0-do-billing` | deleted 2026-11-28 | |

No stage exists. Nothing runs on a timer.

## Pull requests

- **#9** (`claude/cloudflare-observability-platform-ibaqya-release2`, head `f93806e`): OAuth rate limits,
  deploy safety, traces and logs behind a flag. CI green on that head. Not merged: items 1 and 2
  above. The session is no longer subscribed to its events; subscribe again on resuming.
- **The web UI: not opened yet.** It stacks on #9 and carries `app/`, `design-system/`, the D74 changes
  in `deploy/` and `.github/`, `design/` (which on this branch is #9's text plus what is new since:
  commit `7a4cdfe`), `dashboard/` as the app now imports `dashboard/src`, `spikes/s12` and `s14`,
  `THIRD_PARTY.md`. Its description must record the design system's waived blocker with its residual
  uncertainty (`design-system/reviews/system-v9/confirmation.md`, c8). When assembling, compare with
  `git diff --no-renames`, and take each directory from the green commit named below.

## Green states on this branch (each reported by its builder; commit names the evidence)

| What | Commit | Notes |
|---|---|---|
| design system v9 | `54f524c` | approved by a confirmation review; blocker B1 waived, not withdrawn; minors c1 to c8 open (`reviews/system-v9/confirmation.md`) |
| web app on v9 (Explore, Help, Settings, sign-in by key) | `cc50ea2` | **design review: reject** (`design-system/reviews/app-v9/review.md`, `58f459e`) |
| dashboards, read-only | `7469d5a` | not design-reviewed; two rows over the speed budget (`app/README.md`) |
| gateway serves the app (D74), with the review's dispositions | `3134cbc` | adversarial review `design/reviews/d74-gateway-app.md`; nothing deployed; the new workflow shape has not run on GitHub |
| design text | `7a4cdfe`, then `384e513`, `3134cbc` | `design/artifact/viz-design.html` is edited but the published page was not republished (do it after the merge) |

Commits titled "Work in progress" are snapshots and are not green.

## Resumed 2026-11-28

Three builders run under a shared lock for heavy jobs (`flock` on the scratch directory's
`machine.lock`), so browser timings do not overlap: the app's review fixes are being verified (mutants,
suites, images, response.md); B1 is being re-measured with a harness that no longer counts DevTools'
own copy of the body, and fixed with identical rendering (or a waiver request written); the monitors
view (list, one monitor, acknowledge, silence with undo) is built in a separate worktree and merged
afterwards as a patch. The owner's decisions above are still open.

## The UI pull request (2026-11-28, in progress)

- App state on this branch: review fixes verified (`f2f3509`), B1 chart speed applied (`a3ba07d`, waived
  at 37–200 series with conditions C1–C4 in `design-system/reviews/chart-speed/second-review.md`, lapses
  2026-12-31 unless the owner decides F1), monitors view merged (`67d9d73`). An integration builder is
  making the merged tree green and meeting C1–C4.
- `main` and this branch share no git history, so the UI branch
  (`claude/cloudflare-observability-platform-ibaqya-ui`, worktree in scratch) is assembled from main:
  app/ and design-system/ taken from this branch's green commit, deploy/ and design/ merged by hand (D74
  with D75; the app on vis.bitcru.sh), control/mcp/ruler/query/stack kept as main's.
- Then: one independent re-review of Explore, dashboards and monitors (and the waiting-line frame, C4);
  a stage run of the merged gateway (D74's stage-evidence rule); open the PR; merge on green; check
  `https://viz.bitcru.sh/`.

## In progress when paused

- **App fixes for the design review** (commit `aa120dc`, not green): B2, B3, M1, M2 and six minors are
  written and pass their new checks (tsc, 230 unit tests, token check and build pass). Not done: the 23
  mutants are written and not run, the before/after images are not remade (M3), `e2e/app.cjs` was not
  rerun whole, `errors` and `prod` not run, no speed measurement. State and the steps to resume:
  `design-system/reviews/app-v9/response.md`, "Paused 2026-11-27".
- **B1, results with many series paint late: not fixed.** Nothing was applied to the chart or the app.
  `design-system/reviews/chart-speed/` holds the profile, the measurements and unproven patches
  (`PR.md`, "Paused 2026-11-27"). The patch in hand moves desktop 200 series from 135 to 118 ms after the
  body is read (budget 100; measured here under load), and pixel identity is not proven (5 stray pixels
  unexplained). The builder's view of the real fix: fewer passes over the values (align each series to
  the grid as the body streams; typed arrays through the chart interface, which is a contract change),
  and even then the 200-series row is near the limit. About 70 ms of "from the last byte" at 200 series
  is DevTools' own copy of the body under the harness; whether that definition should count it is a
  decision for the owner. If the budget cannot be met at 200 series, the route the rubric allows is a
  waiver by a second reviewer, stated in the pull request.

## Next, in order

1. Finish the app fixes and B1; apply `chart-speed/app.patch` if there is one; run every app suite once.
2. One design re-review covering Explore and dashboards (images: `design-system/reviews/app-v9/compare/`,
   `design-system/reviews/app-dashboards/`), by a reviewer who did not write them. Only blockers and
   majors hold the pull request.
3. Open the UI pull request on top of #9; after the owner's decisions, stage, merge, check
   `https://vis.bitcru.sh/` and `/healthz`, republish the design page, delete `viz-preview-app`.
4. Then: a monitors and alerts view (the ruler's `/api/v1/monitors` API exists); `deploy/README.md`,
   "Needed changes in app/" (a failed chunk shown as "viz was updated", noticing a new build, versioned
   browser storage, Playwright in a lockfile); the design system's tool minors (the reload pass exits 0
   on zero reloads; `shots.mjs` still uses touch emulation; re-measure the desktop theme change, which
   sits at its 100 ms budget); dashboards' two over-budget rows and the eleven needs it lists for the
   design system.
5. Queued behind #9: the S10 follow-ups, turning on `QUERY_SIGNALS` (S10 on ABI 8, Grafana against a
   stage), the ledger cap to 64 MiB with a rollback floor, strict shard registration.

## Working rules learned this week (beyond `AGENTS.md`)

- Run every command of a builder or reviewer with the Cloudflare credentials removed
  (`env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID`), never read `/proc/*/environ`, and use dummy
  values in tests about secrets. Only an actual deploy holds the token.
- Never read a scroll position or size across a reload under Playwright's `hasTouch`
  (`design-system/reviews/system-v9/second-review.md`); count every layout-shift entry.
- Time-box builders (about two hours) and take each speed measurement once, alternating before and
  after; hours of repeated series on a shared machine produced little.
- `node --test test/` does not start on Node 22.23 in `deploy/`; use
  `node --test --test-concurrency=2 'test/*.test.mjs'`.
- CI runs on every push to `claude/**` branches.
