# viz web app

The viz frontend: an **Explore** view for metrics, **Dashboards, read-only** (the list, and
one dashboard at a time) and **Monitors, the on-call slice** (the list, one monitor, acknowledge
and silence with undo), with sign-in by API key, served as static files by the gateway at
`viz.bitcru.sh/` (D74, D75; on `vis.bitcru.sh` its pages are a 308 to viz) and calling the API on
the same origin (`/api/v1/query_range`, `/query`, `/labels`, `/label/<name>/values`, `/series`,
`/metadata`, `/status/buildinfo`, and control's `/api/v1/control/whoami`,
`/api/v1/control/dashboards` and `/api/v1/control/dashboards/<id>`).

> **This version lists Explore, Dashboards, Monitors, Help and Settings** ("Released in this
> version", next). The first release listed Explore, Help and Settings and kept dashboards and
> monitors built and unlisted (the owner's decision of 2026-11-28, D78); the fifth design
> re-review (2026-12-05) approved monitors and approved dashboards with changes on one major,
> D-M4, fixed here ("The fifth design review"), and this release lists them. The sections after
> "Released in this version" describe each slice as it was built and checked; where they say "the
> one working view" or count tests, they count the state they describe.
>
> **The backend used for development and most tests is a mock** (`mock/`): synthetic data and
> a subset of PromQL. It is not the viz query backend, and the UI shows a banner whenever it
> is connected to it. The app also runs against the **real viz API**, served locally by
> `wrangler dev --local` (`real/`): `e2e/real.cjs` runs the app on it, sign-in included, and
> `e2e/contract.cjs` sends the same requests to it and to the mock and compares the answers
> ("Mock and real API").

## Released in this version

**Listed (in the navigation, the command palette and Help):** Explore, Dashboards, Monitors,
Help, Settings, and sign-in by API key. Dashboards and monitors were built and unlisted in the
first release (D78) and are listed since their fifth design re-review
(`../design-system/reviews/app-v9/rereview-r5.md`, 2026-12-05: monitors **approved**; dashboards
**approved with changes** on one major, D-M4, "listed in the navigation once its fix is agreed and
made, no further review needed"; the fix is under "The fifth design review").

**The switch** is `src/shell/released.ts`, `RELEASED_VIEWS`: the shell's navigation, the
palette's "Go to" commands and Help's sections list exactly the views in it, now all five
(`src/shell/released.test.ts`; `e2e/app.cjs`, the Tab order and "released views"; the list
sections of `e2e/dashboards.cjs` and `e2e/monitors.cjs`). `serve.json`, the gateway, `_headers` and
the document's headers are not touched by the switch, so the serving fingerprint the stage vouched
for (`../deploy/records/app-stage-evidence.json`, `90565874…`) holds (recomputed on this branch).

**Design review state.** Round 3 (`rereview.md`): Explore, Help, Settings and the palette are
**rejected on one speed row only**; everything a person sees there is at approve level (every
earlier blocker and major the reviewer could judge fixed, nothing regressed, three new minors
n1 to n3). The waiting line's one-frame change is **approved** in that review, from its records;
the exact-frame images made afterwards for the third review's C4
(`../design-system/reviews/chart-speed/waiting-line/`) have not been judged by a reviewer.
Dashboards and monitors were **rejected** in round 3 and in round 4; round 5 approved monitors and
approved dashboards with changes (above).

### Known issues: speed rows not met

All measured here (this shared 4-core machine, Chromium headless shell, CPU 4x, Fast 4G, the
development mock); none on a device or on Cloudflare. 75th percentiles; budget 100 ms.

| Row | Figures | Source | State |
|---|---|---|---|
| Explore, "Show 50 more of 200" (table) | **102 ms** desktop, **105 ms** phone (20 runs each, one session) | `../design-system/reviews/app-v9/response.md`; judged a blocker in `rereview.md`, E-B1 | Not met. A second, alternating session would settle a row this close; if it holds, paint the first screen of the 50 rows first |
| Explore, 36 and 200 series: painted after the last byte, and Chart → Table, desktop and phone (B1) | Painted: 36 series 39 and 47 ms desktop, 29 and 32 phone; 200 series **59 and 68** desktop, **40 and 43** phone. Chart → Table at 200: 55 and 61 desktop, 62 and 67 phone (two sessions of 20 runs each, `main` beside them) | `../design-system/reviews/chart-v10/README.md`, "Speed" | **Met since version 10 of the chart (D118c)**, by the session rule. Before it: 86 to 153 ms; the waiver for 37 to 200 series (`chart-speed/second-review.md`) never took effect and lapsed on 2026-12-31 |
| Dashboards | round 3's misses (slowest panel 144 to 197 ms after its answer; range change 127 to 165 ms) are met since round 4 (`paintWorstOn` 57 to 65, `rangeBusy` 48); a panel jumped to during the load painted by `jumpPaint` 59 to 110 ms desktop, 31 to 69 phone, met by the session rule (round 5's ruling); from the browser's last byte (`paintWorstOnNet`, desktop) about 250 to 260 ms in this build and the round-3 one alike | `rereview-r4.md`, `rereview-r5.md`; "The fourth design review", "The fifth design review" below | Met, but for the `responseEnd` reading, which no reviewer has ruled on (an open owner decision: whether "after it arrives" means the browser's last byte) |
| Settings, phone, the press to the title (on `main`, before keys) | `main` (`c404c13`) pooled over two jobs a session: 103.0, 88.2 and 86.6 ms in three sessions (round 6). `main` (`861bd22`): 111.0, 97.2, 104.0 in three more (round 7, M1 to M3; **102.0** pooled over 120 runs, 33 over 100), then 96.0, 92.4, 100.8 (F1 to F3; 96.5 pooled) | "Speed (keys)", rounds 6 and 7, the counterfactuals | Missed in four of this author's nine sessions (not in the reviewer's two r6 sessions, 86.4 and 79.6); a finding for the design system's speed work |
| Settings, phone, the press to the title, with keys (the full keys job, final build `53de647` / `bab26b7`) | This author: **107.0**, **106.4**, 91.1 (F1 to F3; 104.2 pooled). The reviewer (r6): 82.5, 86.6. All five pooled: 95.3. Shell-only jobs of the same build beside `main`: 90.1 against 96.5 pooled (F1 to F3) and 87.4 against 83.5 (the reviewer's S1, S2) | "Speed (keys)", round 7 | **Not settled.** The author's F1 and F2 agree on a miss; the reviewer's two sessions agree on met; the reviewer approved on theirs. Why the full job read higher than the shell-only jobs in F1 and F2 is not explained (G3, crossing the served copy and the mode, did not reproduce it) |
| Monitors | round 3's misses are met since round 4 (`viewChange` 56 to 72 desktop, pooled 82 phone; `firstPaintNet` 66 and 57); **a press on the list that lands in the chart warm-up** (once per document, about 40 ms at 4x, within 2 s of the list drawing) waits 44 to 97 ms (desktop) and 69 to 111 ms (phone) of input delay | `rereview-r5.md`, n-o7; "The fifth design review" below | **Not met when a press lands in the warm-up**; recorded, the choice is the owner's |

The design rule (AGENTS.md, "Design changes", 5 and 7) is that a change merges on an approve
verdict. This version merges on the owner's decision instead, with these rows open; it is not an
approval, and none of the reviews above is read as one.

## Design system

The app is on the viz design system, version 9 (`../design-system`), and takes its look and
its chart from it:

- `src/main.tsx` imports `design-system/dist/viz.css` (tokens, components, the two
  self-hosted fonts; Vite copies the WOFF2 files into the build and `vite.config.ts` adds the
  preload link for the sans file). `index.html` puts `class="vz"` on the root.
- **The chart is the system's own** (`design-system/dist/viz-chart.mjs`, the module its build
  makes of `design-system/src/chart.js`, with its types), not a chart of the app's. `src/charts/`
  hands it a result in the device's time zone, tells it of an error and hears from it the range a
  person zoomed to; it draws nothing and changes nothing the chart wrote. So the Chart rules hold by construction: the
  colour map ("what a person sees wins"), one Other band and one legend row past eight
  series, "Colour the eight largest" offered only when it would change a colour (D73), direct
  labels in a gutter, the readout in the foot, zoom by button, the legend as a table of
  toggles, the text form, and the height the chart reserves for itself. uPlot is gone.
- `design-system/dist/viz-press.js` is loaded with it: a press is painted from `pointerdown`,
  for a finger as for a mouse.
- `src/app.css` is 40 lines of what the system leaves to an application (the query well
  around an editor, the parked chart, the command palette's dialog, a reserved place).
  Every value is a token: `npm run check:tokens`
  (`node ../design-system/tools/check.mjs --no-render src index.html`) must pass, and does.
- `design-system/dist/` is generated and not committed. `npm run dev` and `npm run build`
  first run `scripts/ensure-design-system.mjs`, which generates it only when a file the app
  takes from it is missing or older than its source, so a build of the app does not rewrite
  the design system's files under someone else's work. `npm run design-system` generates it
  unconditionally.

What an application needs of the system and does not have yet is in "Needed changes in the design
system".

## Run

```sh
npm install

# development: two terminals
npm run mock          # mock API on http://127.0.0.1:8821 (needs no key)
npm run dev           # the app on http://127.0.0.1:8820, /api proxied to the mock

# a mock that needs a key, as viz does (then sign in with the key)
npx tsx mock/server.ts --port 8841 --require-token viz_devKey00000000000_devSecret
VIZ_API_TARGET=http://127.0.0.1:8841 npx vite --port 8840

npm run build         # design system if needed, tsc --noEmit, vite build  -> dist/
npm test              # vitest unit tests (two workers at most)
npx tsc --noEmit      # typecheck
npm run check:tokens  # no literal colours, lengths, durations or opacity in src/ and index.html
npm run e2e           # e2e/app.cjs, errors.cjs, dashboards.cjs, monitors.cjs, keys.cjs, connect.cjs, prod.cjs, spacing.cjs (Playwright + axe); needs `npm run build`
node e2e/monitors.cjs                       # the monitors views alone (VIZ_ONLY=list,states,monitor,ack,silence,failure,noack,superseded,key,touch)
node e2e/measure-monitors.cjs [--phone]     # the speed budgets on the monitors views (20 runs)
VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants-monitors.cjs            # the monitors views' mutants, on a copy outside the tree
node e2e/monitors-shots.cjs                 # the design-review images of the monitors views
node e2e/keys.cjs                           # Settings, Keys alone (VIZ_ONLY=list,keyboard,create,validate,disable,failed,rotate,delete,refused,noadmin,error,waiting,empty,touch,dark,own)
node e2e/measure-keys.cjs [--phone]         # Settings with 50 keys opened, and a create's press to its secret (20 runs)
VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants-keys.cjs                # Keys' mutants, on a copy outside the tree
node e2e/keys-shots.cjs [out] [before app]  # the design-review images of Keys
npx tsx mock/server.ts --port 8841 --require-token viz_devKey00000000000_devSecret --admin-token viz_devOwner000000000_ownerSecret   # a mock whose owner key manages keys
node e2e/connect.cjs [states|behaviour|waits|guard|facts]             # the approval page alone (VIZ_ONLY=<state,…> with states)
node e2e/connect-flow.cjs                   # connecting an MCP client whole, on the real control plane (npm run e2e:connect; needs npm ci in ../control, ../mcp and ../query)
node real/connect/stack.mjs                 # the same stack to click through by hand, on http://127.0.0.1:8861
node e2e/measure-connect.cjs [--phone]      # the approval page's speed (20 runs)
VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants-connect.cjs             # its mutants, on a copy outside the tree
node e2e/connect-shots.cjs [out] [--before <dir>]                     # its design-review images
node e2e/dashboards.cjs                     # the dashboards views alone (VIZ_ONLY=list,states,dashboard,panels,variables,requests,key,narrow)
node e2e/measure-dashboards.cjs [--phone]   # the speed budgets on the dashboards views (20 runs)
node e2e/measure-dashboards.cjs [--phone] --compare <app dir of the build before>   # before and after, alternating run by run, with paired differences (also measure-monitors.cjs)
SET=rereview VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants-dashboards.cjs            # the mutants of the third review's fixes
VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants-dashboards.cjs          # the dashboards views' mutants, on a copy outside the tree
node e2e/dashboards-shots.cjs               # the design-review images of the dashboards views
node e2e/spacing.cjs                        # the page layout rule on every page and state at 1440 and 400 px ("Page spacing")
VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants-spacing.cjs            # its mutants, on copies outside the tree
node e2e/spacing-shots.cjs <before app> <after app> <work dir> <review dir>   # the page-spacing review's images
VIZ_SLOW=1 node e2e/app.cjs                 # also the 10 s and 60 s rows of the waiting table
node e2e/prod.cjs                           # the build served as the gateway is to serve it, under the policy
SET=review2 VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants.cjs   # the mutants of the second review's fixes
node e2e/measure-review2.cjs                # one 20-run timing of the two paths those fixes touch
npm run measure -- --series 4,36,200        # the speed budgets on the built app (--phone; --ui v4 --root <dir> for the app before v9)
node e2e/summarise.cjs --before v9-before --after v9-after            # before/after tables from e2e/measurements
VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants.cjs                     # this change's mutants, on a copy outside the tree
node e2e/layers.cjs                         # overlays: the editor's suggestions everywhere they open, and the layers in pairs (VIZ_ONLY=metric,label,value,function,rows,lint,table,scrolled,follow,bottom,cramped,keyboard,chart,contained,palette,notice,scrim,progress,skip,monitor,pairs,keys; VIZ_DIST, VIZ_THEMES, VIZ_LAYOUTS, VIZ_JSON, VIZ_SHOTS)
VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants-layers.cjs              # the layers change's mutants, on a copy outside the tree
node e2e/measure-layers.cjs <before dist> <after dist> [--phone]       # typing with the suggestions open, and the list's opening, before and after, alternating (20 runs)
node e2e/layers-shots.cjs <before dist> <after dist> <work dir> ../design-system/reviews/explore-layers   # its design-review images

# the real viz API, locally (no Cloudflare account is used; see "The real viz API, locally")
node real/stack.mjs start && node real/stack.mjs seed
node e2e/contract.cjs                       # the same requests to the real API and to the mock, compared
node e2e/real.cjs                           # the app on the real API, sign-in included (needs `npm run build`)
node real/stack.mjs stop
```

The end-to-end scripts take Playwright from `NODE_PATH`: the machine's global one, or the pinned one of
`../deploy/ci/browsers`. They start the mock and `vite preview` (or their own static server) themselves and
stop them afterwards. A pull request that changes what they read runs them all in CI, in Chromium; a weekly
run has them in Firefox and WebKit and at other times (`deploy/README.md`, "CI"). To run one as CI does:

```sh
npm ci --ignore-scripts --prefix deploy/ci/browsers && node deploy/ci/browsers.mjs install    # once, from the repository's root
node deploy/ci/browsers.mjs run monitors          # builds the app first; `list` names the jobs
```

| Variable | What it does |
|---|---|
| `VIZ_E2E_NOW` | the time the suite, the mock and every page believe it is when the run starts: an instant (`2027-01-01T00:04:00Z`) or an offset (`+9h`). Unset: the machine's. A test that takes today for granted fails at some of these; one that expects a date of the fixtures asks `dated` for the app's way to write it then (the year is left out this year only). Not for `real.cjs` and `contract.cjs`: the local stack's clock cannot be set (`e2e/clock.cjs`) |
| `VIZ_E2E_BROWSER` | `firefox` or `webkit`; unset, `chromium`. The images and the measurements are Chromium's alone |
| `VIZ_E2E_TIMES=0` | upper limits on how long something took are printed and not judged: for a machine that is not the reference one |
| `VIZ_E2E_OUT=<dir>` | an image of every open page at each failed check |

`e2e/app.cjs` and `e2e/errors.cjs` use ports 8820 and 8821 unless `VIZ_E2E_APP_PORT` and
`VIZ_E2E_MOCK_PORT` are set (plus app port + 20 and mock port + 10 for a mock that requires a
key); `e2e/prod.cjs` uses `VIZ_PROD_PORT` (18940) and the two after it.

Mock options: `--port`, `--require-token <t>` (a key that reads metrics only), `--readless-token <t>`
(a key that is valid but lacks the read scope), `--dashboards-token <t>` (a key with `read` and
`dashboards:read`), `--monitors-token <t>` (`read` and `monitors:read`), `--oncall-token <t>`
(`read`, `monitors:read` and `monitors:ack`), `--admin-token <t>` (the owner key of D83: `admin`, `read`,
`dashboards:read`, `monitors:read`, `monitors:ack`; it may manage keys, `mock/keys.ts`), `GET /__mock/keys?…` (the key
routes' test hooks: `seed=<n>`, `reset=1`, `fail=gateway|busy&op=list|write&count=<n>`, `disable=<name>`, `drop=<name>`, `delay=<ms>`), `GET /__mock/monitors?…` (the monitors API's test
hooks, "Monitors"), `VIZ_MOCK_LOG=1` (logs requests), `GET /__mock/inflight[?reset=1]` (how many
API requests the mock is answering now, and the most at once), and artificial latency to
exercise the waiting states:

| Switch | Effect |
|---|---|
| `--delay <ms>` or `VIZ_MOCK_DELAY=<ms>` | every response waits this long |
| `?delay=<ms>` on a request | that response waits this long |
| `GET /__mock/delay?ms=<ms>` | from now on, `query` and `query_range` responses wait this long; `0` turns it off |

### Design-review images

```sh
node e2e/v9-shots.cjs <before app dir with dist/> <after app dir with dist/> <work dir> ../design-system/reviews/<change>/compare
```

runs one `design-system/tools/shots.mjs` scenario per build (every state in the script, both
themes, 1440 and 400 px, the same mock and the same steps), composes the pairs with
`shots.mjs compare`, and stores them with a palette that holds every token colour exactly.
A state names how the same act is done in each build where they differ; a state one build
cannot reach has no "before".

## Stack

Vite 8.3 · React 19.3 · TypeScript 7.0 · TanStack Router 1.170 and Query 5.108 ·
the viz design system 9 (its stylesheet, its chart, its press script) · CodeMirror 6 ·
vitest 5 · fast-check 4 · axe-core 4.14.

- **PromQL editor package:** `@prometheus-io/codemirror-promql` 0.316.0 (the official
  Prometheus package). Autocomplete goes through an adapter (`src/editor/promClient.ts`) onto
  the app's own API client, so it carries the key.
- **Not used, deliberately, to keep the bundle small:** shadcn/Base UI, cmdk, TanStack
  Table/Virtual, any chart library. The command palette is a native `<dialog>`; tables are
  hand-written on the system's classes.

## Layout

| Path | What |
|---|---|
| `src/api/` | Typed Prometheus client: AbortSignal, error envelope, bearer key, `Retry-After`, the `X-Viz-*` cost; `whoami` |
| `src/api/matrix.ts` | The range-query body read into Float64Arrays as it arrives (`JSON.parse` is the fallback) |
| `src/api/matrixWorker.ts` | The same in a dedicated worker; built and tested, not used by the app |
| `src/api/errors.ts` | What a failure means for the person: its kind, the advice, whether and when to ask again |
| `src/charts/systemChart.ts` | The design system's chart, its types, and its press script, imported |
| `src/charts/spec.ts` | A result as the chart takes it (its own arrays, in a unit the chart knows), and the chart's words for figures that are read without it |
| `src/charts/Chart.tsx` | The React element around the chart: a new result, an error, the range a person zoomed to, and the chart taken away with the element |
| `src/editor/` | CodeMirror PromQL editor (a lazy-loaded chunk) |
| `src/explore/` | Explore: the page, the time range and step fields, the table, the text and JSON forms, the waiting logic |
| `src/dashboards/` | Dashboards, read-only: the list, one dashboard, its panels; `model.ts` (between the `viz.dashboard/v1` model in `../dashboard/src` and the views), `scheduler.ts` (what is sent, cancelled and delivered), `store.ts` (each panel's state), `textForm.ts` (the structured digest as sentences and tables), `Note.tsx` (a text note's Markdown as text), `colours.ts` (one colour per series identity across a dashboard) |
| `src/api/limiter.ts` | At most six requests in flight: the one limiter every request of the page goes through |
| `src/shell/session.tsx`, `SignIn.tsx` | Sign-in: the key, where it is kept, who gets in |
| `src/shell/` | Navigation, command palette, Settings and Help pages, theme |
| `src/lib/timeInput.ts` | Times and durations as typed and read ("18 Nov 09:16", "now - 6 h", "1 h 30 min"), in a zone |
| `src/lib/` | Step selection, URL state, series alignment and names, what a result says about itself, the focus keeper |
| `src/theme-init.js` | The stored theme applied before first paint; built as a file of its own |
| `serve.json` | What a server must do with `dist/`: document paths, asset prefix, headers. The statement `deploy/` is asked to implement |
| `scripts/ensure-design-system.mjs` | Generates `design-system/dist` when it is missing or stale |
| `mock/` | Mock backend: synthetic data, PromQL subset, the real API's HTTP surface, control's `whoami`; fails on request as the real API fails |
| `mock/dashboards.ts` | Four `viz.dashboard/v1` dashboards over the mock's series, and control's dashboard read routes; the same specs are what `real/seed.ts` creates in the real control plane |
| `real/` | The real viz API on one machine: `wrangler dev --local` of gateway, write path, query Worker and control plane; the seed |
| `e2e/app.cjs` | End-to-end checks of the app on v9: flows, colour, B1, the waiting table, the chart, keyboard, touch, zoom, time zone, layout shift, sign-in, axe |
| `e2e/errors.cjs` | What a person sees when the API refuses, is busy or stops a query, and when the key stops working mid-session |
| `e2e/dashboards.cjs` | The dashboards views end to end: the list and its states, a dashboard, panel kinds and failures, variables, what is sent and cancelled, the key, the phone layout, the second theme |
| `e2e/measure-dashboards.cjs` | The speed budgets on the dashboards views, desktop or phone |
| `e2e/mutants-dashboards.cjs` | The dashboards views' safety properties broken one at a time, on a copy outside the tree |
| `e2e/dashboards-shots.cjs` | The images for design review of the dashboards views |
| `src/monitors/`, `src/api/monitors.ts` | Monitors, the on-call slice (a chunk of its own): the list, one monitor, the two actions; `model.ts` (order, state words, history sentences, text forms, the undo window, `ReadGuard`); the ruler's monitors API client |
| `mock/monitors.ts` | The ruler's monitors routes over seven monitors, with acknowledge, silence and undo kept in memory, and test hooks (`/__mock/monitors`) |
| `e2e/monitors.cjs`, `measure-monitors.cjs`, `mutants-monitors.cjs`, `monitors-shots.cjs` | The monitors views end to end; their speed; their mutants on a copy; their review images |
| `e2e/prod.cjs` | The build served by `serve.json`'s rules, with the app driven under the content security policy |
| `e2e/contract.cjs` | The contract test: the same requests to the real API and to the mock, compared: 60 to the query API and 37 to control's dashboard read routes |
| `e2e/real.cjs` | The app on the real API: sign-in against control, the same reading of the same data as on the mock, refusals |
| `e2e/measure.cjs`, `summarise.cjs` | The speed budgets, desktop or phone, for 4, 36 and 200 series, on either build; tables with the load of every column |
| `e2e/mutants.cjs` | Breaks one property at a time, on a copy outside the tree, and records which check catches it |
| `e2e/v9-shots.cjs` | Before/after images for design review |
| `e2e/spacing.cjs`, `mutants-spacing.cjs`, `spacing-shots.cjs` | The page layout rule as rendered on every page and state (gutter, regions `space-6` apart, head lines, loads that do not move, the same heights across pages and between the two lists); its mutants on a copy; the page-spacing review's images |
| `e2e/measure-review2.cjs` | One timing of "Show 50 more" and "Copy link" at both layouts (the second review's fixes) |
| `src/lib/scrollKeeper.ts` | A reload lands where the page was scrolled to |
| `src/lib/recording.ts`, `clock.ts`, `src/shell/Recording*.tsx`, `scripts/recording-mutants.mjs` | A recording, the public demo (D97): whether this is one, the app's "now", what it says and how it refuses; its mutants on a copy |
| `src/keys/`, `src/api/keys.ts` | Settings, Keys (a chunk of its own): the list and its dialogs; `model.ts` (scopes in words, this tab's key, the last admin key, states, the text form); control's key routes |
| `mock/keys.ts` | control's key routes over keys kept in memory (the mock's own keys and those made through it), with test hooks (`/__mock/keys`) |
| `e2e/keys.cjs`, `measure-keys.cjs`, `mutants-keys.cjs`, `keys-shots.cjs` | Keys end to end; their speed; their mutants on a copy; their review images |
| `src/connect/` | The approval page (`/connect`; a chunk of its own, outside the shell): `ConnectPage.tsx`; `model.ts` (its rules, pure); `api.ts` (all it sends) |
| `real/connect/` | The real gateway, control plane and agent surface on one origin with the build, for the approval page's flow; the query service, the ruler and the web beyond viz are fakes |
| `e2e/connect.cjs`, `connect-states.cjs`, `connect-flow.cjs`, `connect-client.cjs`, `measure-connect.cjs`, `mutants-connect.cjs`, `connect-shots.cjs` | The approval page state by state; the whole flow with the official MCP client, and that client; its speed; its mutants on a copy; its review images |
| `e2e/layers.cjs`, `measure-layers.cjs`, `mutants-layers.cjs`, `layers-shots.cjs` | Overlays (D96): the editor's suggestions and every layer pair, checked by `elementFromPoint` and the clip chain; typing with the list open; their mutants on a copy; their review images |

## The views that exist

| Address | What it is |
|---|---|
| `/` | goes to `/explore` |
| `/dashboards` | **Dashboards**, read-only: the tenant's dashboards (name, intent, tags, owner, last change and by whom), searched and filtered by tag; empty, first-run, waiting, error and no-permission states |
| `/dashboards?id=<id>` | **One dashboard**, read-only: title and intent, the time range, its variables as controls, its panels as the spec lays them out; `from`, `to` and `var.<name>` in the address. The same document path as the list: a dashboard is never named in the path |
| `/explore` | **Explore**: a PromQL query over a time range, its result as a chart, a table, the chart's text form or the API's JSON; the start state before any query; empty, waiting, cancelled and error states. Without an accepted key the **sign-in form** stands here, at this address |
| `/monitors` | **Monitors**: every monitor with its state, "firing since", value, threshold, owner, receiver; "Needs attention" (default), "Silenced", "All"; empty, first-run, waiting, error and no-permission states |
| `/monitors?id=<id>` | **One monitor**: state line, who was told, Acknowledge / Unacknowledge, Silence… with Undo for the API's 60 s window; its query with the threshold over a range around now; its alerts, definition and history; `from` and `to` in the address |
| `/help` | what Explore does, the keyboard, which commands the palette has on which page, API keys, and the button that opens the command palette |
| `/settings` | whose key this is, Sign out, the theme, the API's address and version; for a key with the admin scope, the tenant's **keys**: list, make, disable and enable, rotate, delete ("Keys in Settings") |
| `/connect?…` | **The approval page**: an application asks to connect to viz, and a person allows it or declines ("The approval page"). Outside the shell; opened by `/oauth/authorize` |
| (anywhere) | the command palette (`Ctrl/Cmd+K`); the keys' dialogs are the app's only other dialogs |

There is no logs or traces view and no editing of dashboards or monitors ("Not implemented"). The gateway serves seven document paths (`serve.json`): `/`, `/explore`,
`/dashboards`, `/monitors`, `/help`, `/settings`, `/connect`.
In this version `/dashboards` and `/monitors` are unlisted: they open at their address, but the
navigation, the palette and Help do not name them ("Released in this version").

## The approval page (`/connect`, D107)

An MCP client (Claude Code, an editor, a web page) connects to viz by opening `/oauth/authorize` in the person's browser. Control
answers a browser with a page that opens `/connect` with the same query, and this page asks the person. The decision, its
alternatives and the threat model are D107 in `../design/DECISIONS.md`; the images, the reading order and the presence table are in
`../design-system/reviews/mcp-approval-page/`; the contract with control is `../contracts/oauth.ts`.

### What exists (the approval page)

- **Its own chunk and its own entry** (`src/connect/start.tsx`), outside the router and the shell: the router would write the
  application's request back in its own form, and the navigation around a route is a way out of a page that asks one question. It loads
  no session, no query client and nothing of the tenant's.
- **The title says what is asked**, and names the tenant once a key is signed in with; the rule stands under it and says who gets access: a program
  on this device, or whoever runs the site that is named. The bar holds viz's name and the tenant, and no link.
- **Who asks, and where the access goes** (`Facts` in `ConnectPage.tsx`): the application's name in quotation marks, as what it calls itself (a long
  one is cut at 40 signs until the person asks for the rest), where its description was published and what that is worth, an old copy
  said to be one, the address that gets the access.
  All of it is control's answer to the request (`api.ts`, `readRequest`); nothing in the address is ever shown.
- **What for**: each scope in words, by what it reaches, ticked but for `dashboards:apply`, which says what it means and whether the tenant allows
  it now; what the key does not hold cannot be ticked and says why.
- **Sign-in, when the tab has no key**: the key goes to `whoami` and to a dry run of the approval, in the `Authorization` header, and
  stays in this page's memory. The page shows the tenant and the key it belongs to before anything can be approved. A tab that is signed in to viz is not asked
  again, and approving signs nobody in.
- **An earlier connection.** When the key approved this application before, a box beside the key says when and offers to end that connection
  with this approval. It is not ticked: another device may use it, and only the person knows. `quietFor` in `model.ts` says how long
  it has been quiet, to the hour, which is as closely as control knows.
- **Approve** sends the request's handle, what is ticked and the earlier connections to end, then opens the address control answers with, after comparing it with the
  one that was shown. **Decline** opens the link control made for it when a program on this device waits there. A website is told only by a press of
  its own ("Tell <host>"), since that opens it. Each replaces this page in the tab's history.
- **A limit of the tenant** is said before the press, in words for a person (`limitWords`), and Approve waits: until "Check again" finds room, or an
  earlier connection is ticked whose end makes some.
- **What it waits for** is said after 400 ms, by a line with the time that runs over the row above the two answers, so nothing moves: "Checking your key.", with Decline as the way out,
  and "Approving.". An approval that was sent cannot be taken back, so Decline cannot be pressed then, and the line under the buttons says that closing the page may not stop it.
  From 2 s the person can stop waiting: the request is given up, and the page says that it may have gone through and that Approve is safe to repeat. After 60 s it stops by itself.
- **Which press counts** (`PressGuard` in `model.ts`), on every button and box, the scopes' too: not one that began within half a second of the button or the window
  appearing, not a key held since before, not the second of a double click on the control before, and none before the name and the return address have been on screen. A press that does not count says so.
- **Everything that ends it** is the same page with a title, a mark for how bad it is, what happened, what to do and at most one button: approved, declined,
  approved before, too old, the nine refusals of `/oauth/authorize`, no answer, an answer for another address,
  opened by itself, viz being updated. The page's words for a refusal are its own (`REFUSED` in `model.ts`); control's sentence comes last, to pass on to
  whoever makes the application. "Try again" waits as long as control asks (`Retry-After`).
- **Hosts and addresses** are shown exactly as control sent them. A host that fits a line is never broken, and a longer one only after a dot
  (`hostParts`): the end of a broken host reads as another host.
- `serve.json` lists `/connect` in `documents` and in `keepsOpener`: it is served without `Cross-Origin-Opener-Policy`, because
  an application that is itself a web page opens it in a window and waits for that window. Every other header is the other documents'.

### Not implemented (the approval page)

- A list of the applications that are connected, with a way to end one: `GET /api/v1/control/oauth/grants` and its revoke exist, and
  have no view. The page says that an admin can end a connection sooner; but for the earlier ones it offers to end itself, that is an API
  call today (`docs/pages/20-mcp.md`). A tenant without room is told so, and the page
  can make room only by ending this application's earlier connections.
- One set of words for the scopes: Settings has its own for the keys it makes (`src/keys/`), which name the scopes by their ids too.
- Signing in with anything but a key. The page holds no secret of its own to protect, so it will take whatever viz signs people in with.
- Choosing among tenants: a key belongs to one tenant, and that is the one that is connected.
- The mock (`mock/`) does not answer `/oauth/authorize`: under `npm run dev` the page says that the request could not be read. Use
  `node real/connect/stack.mjs`.

### Verification (the approval page)

2027-01-01, with `main` at #59 merged: `npx tsc --noEmit` clean; 367 of 367 unit tests, those of `src/connect` among them; `e2e/connect.cjs` 955 of 955 (on a GitHub runner); `e2e/connect-flow.cjs` 52 of 52;
`node ../design-system/tools/check.mjs src/connect` 781 of 781. With `main` at #56: `e2e/errors.cjs` 16 of 16; `e2e/prod.cjs` 32 of 32. Both suites of the page are jobs of CI (`../deploy/ci/browsers.mjs`: `approval page`, `approval flow`), in
Chromium. On a stage on Cloudflare: `../spikes/s24-consent-page/`.

| Suite | What it holds |
|---|---|
| `src/connect/model.test.ts` | the rules without the page: what each answer of control comes to, half an answer refused, which scopes may be ticked, which address may be opened, the time left, which press counts |
| `e2e/connect.cjs states` | 51 states, each at 1440 px and at 400 px by touch in both themes, at 720 px (a 1440 px window at 200 % zoom) and at 320 px by touch: axe, no sideways scroll, every control 44 px by touch and not covered, one blue button at most, one `h1`, only the system's colours, the page layout rule (its gutter, regions `space-6` apart, nothing indented), nothing sent to the application without a press |
| `e2e/connect.cjs waits` | what the page says while a key is checked and while an approval is on its way, frame by frame: nothing before 400 ms, nothing that moves, the line gone in the frame that shows the answer; what can be pressed meanwhile and what stopping leads to; that every number in a sentence is a quantity; a tenant of 64 characters on a phone |
| `e2e/connect.cjs behaviour guard facts` | what is sent and what is not (no key with the question, in storage, in an attribute or in the address), a double click, the address that is opened, an earlier connection that ends only when the person ticks it, a lost answer, an old page, Back, a page of another site as opener and as frame, the keyboard, what does not move while it waits; the presses that do not count |
| `e2e/connect-flow.cjs` | the whole flow with the official MCP SDK client against the real gateway, control plane and agent surface on one origin (`real/connect/`): connected and reading telemetry, fewer scopes, a published description, a decline, a key that holds less, wrong keys, a signed-in tab, a lost answer, two tabs, an application that signs in again and ends its earlier connections, five refusals, a hostile name, a web page as the client, another site's requests and frames, no JavaScript. It also compares the answers the drawn states use with control's own |

### Mutants of the approval page

`VIZ_MUTANT_DIR=<scratch> node e2e/mutants-connect.cjs [--part=1/5]`, on a copy whose unmutated checks passed first. 2027-01-01, with `main` at #59 merged, in five parts on GitHub's runners: **85 of 85 killed**. Nine of them are new since the
second security review (what may be said once an approval was sent). One written the same day survived at first and was replaced: that the waiting line goes with the answer is held twice in the page, so removing one of the two changed nothing; the
one in its place lets two waits run together.
They break, one at a time: where the key may
be, which address is opened and when anything is sent, which press counts, what the page shows and says, what is approved and ended, and how it is served.
`--check` (CI runs it) finds an edit whose text has moved. `framed` takes the headers against framing away, and survived: the test's page came from an invented host, and Chromium keeps
such a page from framing this machine by itself. The page around the frame is now served from this machine, beside one that may be framed.

### Speed (the approval page)

Measured here on 2027-01-01 with `node e2e/measure-connect.cjs [--phone] --runs 25` in a quiet slot: every budget is met at both widths. 75th percentiles at 400 px: who is asking 67 ms after control's answer, a box 40 ms,
Sign in busy 50 ms, Approve busy 40 ms (budget 100 each), the slowest press 48 ms (200), layout shift 0.0023 (0.05). The whole table, and what else ran meanwhile: `../design-system/reviews/mcp-approval-page/README.md`, "Speed".

### Known risks (the approval page)

- What the page cannot prevent is listed in D107 ("What stays"): above all, a person who approves a stranger's request that names an
  https address of the stranger's. The page says who gets the answer and that anyone can send such a link; it cannot know who
  started the request.
- Tried in Chromium only (Playwright's, headless), with touch emulation for the phone. Not on a real phone, nor in Safari or Firefox, nor with a
  screen reader: names, roles, announcements and focus were checked in the accessibility tree and by axe.
- `IntersectionObserver` decides whether the facts have been on screen. A browser that covers the page with something of its own (a translation bar)
  still counts them as seen.
- Its suites run against a local `workerd` with the headers of `serve.json`. What a stage on Cloudflare showed, with a published
  description of a real client and over a real network, is in `../spikes/s24-consent-page/`.

## A recording: the public demo (D97)

The public demo (`demo/frozen/`) serves this app, unchanged, over answers recorded at one instant. The app
behaves as a recording's when the document it starts from says so: a `meta` element `viz-recording`
holding the descriptor of `contracts/public.ts`. **Without that element nothing here applies**: the app
makes the same requests, draws the same pages and says the same words as if this section did not exist.
The gateway never writes the element.

Four things did change on every deployment, on purpose, after the design reviews of the demo
(`design-system/reviews/public-demo-on-main/`, `review-1.md` and, for the last, `review-3.md`):

1. A monitor's page says "This query fails, so the monitor cannot be checked" only when the query
   is refused for what it says (400, 422), and not for an answer that has nothing to do with the ruler
   (`src/monitors/ChartFailure.tsx`; APP-F20 of the platform review).
2. A list in a note whose every item begins with a link is drawn as the system's list of links (`vz-links`): 44 px
   each for a finger (`src/dashboards/Note.tsx`).
3. A link in a note, and a monitor's runbook, that leads to a page of this app opens in the same tab, and a note may
   write it as a path (`/monitors`). Everything else opens a new tab, which has no key: other sites as before, and what else this
   origin serves, such as the documentation (`src/shell/AppLink.tsx`, whose list of pages a test holds to the router's).
4. Help no longer says that a text note is not drawn (`src/shell/HelpPage.tsx`): it has been since the third design review of
   dashboards.

### What is implemented (recording)

- **What it is** (`src/lib/recording.ts`): the descriptor is read from the document once, before anything
  is drawn, and nothing is asked for. A descriptor that cannot be read counts as none. The page it names
  for `/` is taken only when it is a path of this app.
- **The clock** (`src/lib/clock.ts`): `now()` is the recording's instant, and `Date.now()` on every other
  deployment. Every range that ends "now" and every age goes through it. Code that shows data uses `now()`;
  code that measures how long something took uses the real clock.
- **Who is in** (`src/shell/session.tsx`): every tab, as the recording's tenant, with the scopes to read
  and no others. `whoami` is not asked, and a key the tab held is forgotten. So no page offers signing in or
  out, acknowledging or silencing. Whether somebody had acknowledged an alert is a fact of the incident and stays: "Not
  acknowledged", "Nobody yet", and at the head of the page "Acknowledged by ana at" the time.
- **What it says** (`src/shell/RecordingBanner.tsx`): "A made-up shop in a payments outage, recorded 31 Dec
  21:31 UTC. Not live, read-only." under the bar on every page, in the reader's zone: two lines at 400 px. The first phrase is
  the recording's (`notice`), the rest is the app's. Help opens with "This demo" and leaves out
  keys and actions; Settings shows when it was recorded and until when it is shown, in place of the key.
- **Time ranges**: "Show later" stops at the instant, "Show earlier" where the metrics begin, and no preset
  is longer than the recording. A link may still ask for more: the range is drawn with what there is, and
  its line says from when to when the recording goes. A date is said with its year when the reader's year is another
  one, or when it is more than half a year from the instant (`src/lib/timeInput.ts`). The head of a result
  says the day of the recording's last hours too, because today is the reader's. Nothing refreshes, and there is no Refresh.
- **Where to begin** (`src/explore/ExplorePage.tsx`): before the first query, Explore lists the queries the
  recording offers, as it lists the mock's. A live deployment's data is not known to the app, so it lists none.
- **Refusals** (`src/shell/RecordingRefusal.tsx`): `not_recorded`, `read_only` and `recording_ended` are an
  empty state with a way back ("Not in this recording"), never a fault, and never asked again.
- **The limit for each address** (`src/shell/Limited.tsx`, `src/dashboards/store.ts`, `LoadSummary.tsx`): a query it
  refuses is not a failure. The page says what the limit is and in how many seconds it asks again, and asks by itself: a
  dashboard once for all its panels (as text too) and for a variable's values, a monitor's page for its chart, Explore for its
  result. On any other deployment a 429 is a failed read: what was on screen stays, and it is read again after the wait it names.
  A screen reader is told once, with about how long the wait is; the running seconds are for the eye. The waiting state stands at the
  chart's height, so nothing moves when the chart comes, and the text form says that it waits.

A new view works in the demo when it takes the time from `now()`, shows `RecordingRefusal` for an error
whose kind is `recording`, and has its requests recorded (`demo/README.md`, "Add a view's answers").

### Not implemented (recording)

- The app cannot tell which queries were recorded: it asks, and the recording refuses.
- One recording for each deployment. There is no choosing between instants.

### Verification (recording)

Main is c98a86f1, the commit this was built on. Both trees were run the same way on GitHub's runners (Ubuntu
24.04, 4 cores, Chromium of Playwright 1.63), on 2026-12-24, each with its own production build.

**A page that is not a recording is main's page**, but for the four things above. What follows was measured before they
were made, and holds for everything else; the mock's notes, monitors and refusals show none of the three (its suites count the
same on both), so each has tests of its own (`Note.test.ts`, `ChartFailure.test.ts`).

- *The same pages.* Main's build and this one were served behind one address over the same mock, at the same
  instant, and 25 pages (sign-in, every view, an empty, a wrong and an outdated query, a dashboard and a monitor
  that do not exist, each dashboard and four monitors) were opened in each, at 1440 and 400 px, light and
  dark: **all 100 have the same pixels, the same words and the same requests**. A pair that differed was taken again,
  twice at most, because the mock's own clock may pass a minute between two loads and because a rounded
  corner's pixel is now and then one step off; a real difference stays. It found two: a sentence that a
  recording leaves out had become a text node of its own, on Help and in Explore's empty state, and moved the
  letters beside it by a fraction of a pixel. Both are one string again.
- *The same suites.*

  | Suite | main | this change |
  |---|---|---|
  | `npm test` | 297 of 297 | 317 of 317 (20 new) |
  | `e2e/app.cjs` | 158 of 159 | 158 of 159 |
  | `e2e/errors.cjs` | 14 of 14 | 14 of 14 |
  | `e2e/dashboards.cjs` | 125 of 129 | 125 of 129 |
  | `e2e/monitors.cjs` | 87 of 88 | 88 of 88, 88 and 87 (three runs) |
  | `e2e/keys.cjs` | 135 of 135 | 135 of 135 |
  | `e2e/prod.cjs` | 22 of 23 | 22 of 23 |
  | `e2e/spacing.cjs` | 479 of 479 | 479 of 479 |
  | `e2e/layers.cjs` | 212 of 212 | 212 of 212 |

  The checks that fail are the same on both, with the same words. `app.cjs` expects Help's sections without
  "Documentation", and `prod.cjs` the document without its links to the documentation: both are main's since the
  public docs. In `dashboards.cjs` three expect a 43 px column that is 44 px wide on that runner, and one a
  reload without a shift; all four pass on the machine this was written on (129 of 129, main). In `monitors.cjs` the
  check that a monitor's page shows the list's values "at once" failed in main's one run there and in one of this
  change's three; on the machine this was written on, main passes it (88 of 88). `layers.cjs` needs
  `VIZ_E2E_MOCK_PORT` set apart from `VIZ_E2E_APP_PORT`: on neighbouring ports it takes one of its own twice.

- *The same speed.* The app's own scripts on one runner (4x CPU, Fast 4G, 20 runs a side, main's build and this one
  in turn, load below 2 on 4 cores): `measure-dashboards.cjs` and `measure-monitors.cjs` with `--compare`, and
  `measure.cjs` in batches of five. 75th percentiles in milliseconds, desktop and phone:

  | What | Budget | main | this change |
  |---|---|---|---|
  | a dashboard opened from the list: its page shown | 100 | 51, 66 | 51, 65 |
  | the slowest panel on screen, from its answer | 100 | 59, 27 | 69, 29 |
  | a new range pressed: every panel marked as waiting | 100 | 32, 40 | 32, 40 |
  | a monitor opened from the list: its page shown | 100 | 56, 72 | 64, 72 |
  | Explore: "Run query" pressed, 36 series | 50 | 10, 11 | 9, 12 |
  | Explore: the result drawn, 36 series | 100 | 43, 33 | 41, 34 |
  | Explore: the slowest interaction, 36 series | 200 | 48, 48 | 48, 56 |
  | layout shift, a new range on a dashboard | 0.05 | 0.009, 0 | 0.009, 0 |

  Paired run by run, the slowest panel's median difference is -2 ms. Interactions are read in steps of 8 ms, and three of
  them are one step higher here; the monitor page's own timing of the same press differs by 2 ms. What misses its
  budget on main misses it here too: a dashboard's slowest panel on screen, counted from the answer's last byte (205 ms
  on main, 195 here, on desktop). Every row is in `e2e/measurements/d97-*.compare.md`.

- *After the first three changes, and with the chart as a module (D118)*, on 2027-01-01, on the machine this was written on, against main at
  c8cff613: **the same 100 pages have the same pixels, words and requests, all 100**. `npm test` 326 of 326, and with
  `deploy/ci/browsers.mjs run` `app` 159 of 159, `dashboards` 130 of 130, `monitors` 88 of 88, `errors` 14 of 14, `prod` 24 of 24,
  `spacing` 479 of 479, `layers` 212 of 212, `keys` 135 of 135. The speed was not measured again. With main at #62 merged and the
  words of Help changed, the same day: `npx tsc --noEmit` clean, `npm test` 397 of 397.

**A recording.** `src/lib/recording.test.ts`, `src/shell/recording.test.ts`, `src/router.test.ts` and `src/dashboards/store.test.ts` hold
the rules above; `demo/frozen/e2e/tour.mjs` opens every page of the demo in a browser (`demo/README.md`).
`scripts/recording-mutants.mjs` breaks the rules one at a time on a copy, after the unmutated suite has passed there:
**67 of 67 are caught**. Four are ways in which a page that is no recording would change.

| What is broken | Mutants | Caught by |
|---|---|---|
| a live page: a 429 asked again by itself; a date far away with its year; any error read as a refusal; `/` opening elsewhere | 4 | `store.test.ts`, `shell/recording.test.ts`, `router.test.ts` |
| the clock: "now" is the browser's; nothing is a recording | 2 | `lib/recording.test.ts`, `store.test.ts` |
| the descriptor: no examples, or half ones; a page to open that is not this app's; an instant that is not one; not read-only; metrics that begin after the instant | 6 | `lib/recording.test.ts` |
| landing, session, who is in: Explore, empty; a key that was held is kept; nothing shown until `whoami`; may acknowledge | 4 | `router.test.ts`, `shell/recording.test.ts` |
| the notice: without its instant, or without "Not live"; the instant broken over two lines; an alert | 4 | `shell/recording.test.ts` |
| refusals: read as faults, in the API's words, with a critical mark, guessing why, without the count, in two forms of words | 8 | `shell/recording.test.ts` |
| ages and facts: "updated just now", "… ago", "all answered" | 3 | `shell/recording.test.ts` |
| time ranges: "(now)", 7 d, past either end, a range before the recording | 9 | `shell/recording.test.ts` |
| dates: another year than the reader's, or far from the instant, without the year; the recording's last hours without their day | 3 | `shell/recording.test.ts` |
| the limit for each address: never asked again, too soon, or after the page has moved on; taken for a busy API or a failed chart; said in every panel, as a small line, with a mark, or without when; the running seconds announced | 12 | `store.test.ts`, `shell/recording.test.ts`, `ChartFailure.test.ts` |
| a monitor: "cannot be checked" for any refusal, or for a range too long; that nobody has it, or who has it, unsaid | 4 | `ChartFailure.test.ts`, `MonitorPage.test.ts` |
| a note: a list of links as prose; one link that makes a list of sentences a list of links; the words after a link not one block | 3 | `Note.test.ts` |
| links: a page of the app in a new tab; another site's address, `//elsewhere`, something else of this origin, or what only begins like a page, in the same one | 5 | `Note.test.ts` |

Not done: the browser suites do not know recordings (no mock serves one); the tour takes their place.

### Known risks (recording)

- No test here opens a document that says it is a recording: the app's name for the element and the descriptor's fields are the
  contract's (`contracts/public.ts`), and the demo's tests read what its Worker serves with the app's own reader.
- A view that reads `Date.now()` where it should read `now()` shows ages of weeks on the demo. The unit
  tests hold the views that exist; the demo's tour looks for such words on every page.

## Layers: the editor's suggestions and every overlay (D96)

The Explore editor's suggestions (metric names, label names, label values, functions), a
function's details beside them and the tooltip of a syntax error were cut to the editor's one line
on `main`: CodeMirror placed them inside the editor, and the query well clips what overflows it.
The design system's layer scale and this fix are D96. The measurements, images and findings are in
`design-system/reviews/explore-layers/`.

### What is implemented (layers)

- `src/editor/PromqlEditor.tsx`: the editor's tooltips are placed in the document's body and fixed
  to the window (`tooltips({ parent: document.body, position: 'fixed' })`). They sit on
  `z-index: var(--layer-popover)`, and the tooltip box no longer clips, so the details stand whole
  beside the list. CodeMirror moves the list with the editor as the page scrolls. When the window
  has no room below, the list opens above the editor.
- The list opens 8 px clear of the well, below it or above it. Its tooltip view's `getCoords`
  anchors it on the well's box, plus the well's focus ring and `space-1`, instead of on the line
  inside the well.
- With a coarse pointer, suggestion rows are `control-touch` high, and six are shown.
- Where a suggestion's details do not fit beside the list, `placeDetails` puts them under the
  whole list, or over it when the list opened above the editor. They cover no option and not the
  query, and they scroll within the room the window leaves.
- Round 3 (the design review's findings):
  - The error's tooltip is anchored on the well like the list: it opens above or below the well,
    clear of its ring, from its left edge, and is no wider than the well, so Run query beside it
    stays free (M1).
  - CodeMirror's room for the tooltips (`tooltipSpace`, `tooltipRoom`) is the visual viewport less
    the page gutter, and the list is no wider than that room. The tooltips are placed again when
    the visual viewport changes, as when a phone's keyboard opens (m1, m4).
  - In a window too short for the list and its details on one side of the well, the list gives up
    rows so the details keep room (`fitToRoom`); `placeDetails` puts them past the list or past
    the well, wherever they fit whole, else on the side with more room (m2).
- Every `z-index` in the app comes from the design system's layer tokens, through its stylesheet
  and the editor theme. `npm run check:tokens` fails any other value, including a `zIndex` in a
  style object, and a layer token that does not exist.

### Not implemented (layers)

- The visual viewport is emulated in the e2e (a stub `window.visualViewport` shrunk to 450 px, as
  a keyboard would), not tested with a real phone's keyboard.
- No screen reader has been run against the list in its new place. Its `role`, `aria-controls` and
  `aria-activedescendant` are by id. The e2e checks them in the DOM, and checks that focus stays
  in the editor; it does not run a screen reader.

### Verification (layers)

- `node e2e/layers.cjs` checks each overlay in both themes, at 1440 px with a fine pointer and at
  400 px with a coarse pointer and touch. For every overlay it asks `elementFromPoint` what is
  topmost over a grid of points across the overlay's box, and walks the containing-block chain for
  boxes that clip it. It checks these situations:
  - the four kinds of suggestion list, and the function details;
  - the details covering no option and not the query, rows `control-touch` high with a coarse
    pointer (and the `row` token with a fine one), and the list opening clear of the well and its
    focus ring, below it and above it;
  - focus staying in the editor, and its `aria-controls` and `aria-activedescendant` naming the
    list and its selected option;
  - the lint tooltip, clear of the well, inside the room, and Run query still tappable under it
    (no point of its hit area on the tooltip);
  - every list and tooltip inside the window less the page gutter;
  - a window ending 30 px under the well, and a keyboard open (a shrunk visual viewport), with the
    details drawn, at least a line tall, covering no option and not the query;
  - a chart, and a table with its sticky first column and head, below the editor;
  - the page scrolled, and the list following the editor while the page scrolls;
  - the editor near the bottom of the window;
  - a hovered chart;
  - the page, or the well itself, made a container;
  - the command palette, a floating notice, and a scrim;
  - a panel's progress line, and the skip link;
  - the Silence menu, and a key's Actions menu;
  - the layers in pairs.

  Results (round 3, after merging `main` at `60dc3ac`): on that `main`'s build, 102 passed and 110 failed (every tooltip situation, in both themes and both layouts, and the checks added in rounds 2 and 3). On this branch's build, 212 passed and 0 failed.
- The design-system check, the app token check, `npx tsc --noEmit`, `npm test` and the
  design-system corpus: see the review README, "Checks".

### Mutants (layers)

`VIZ_MUTANT_DIR=<scratch> node e2e/mutants-layers.cjs` applies each mutant to a copy of `app/` and
`design-system/` outside the tree. Sibling directories are linked into the copy, read-only. Each
mutant is then checked by the design-system check, the token check, a build and the e2e on that
build.

All sixteen are caught. The table, and the one that survived a first run until the e2e gained the case that kills it, are in `design-system/reviews/explore-layers/README.md`, "Mutants":

- `tooltip-layer-dropped`, `tooltip-absolute`, `tooltip-fixed-in-editor` and `tooltip-clips-details` are caught by the e2e.
- `swap-popover-overlay`, `swap-popover-notice` and `literal-menu` are caught by both checks and by the e2e.
- `literal-editor` is caught by the token check and by the e2e.
- Round 2: `coarse-rows-dropped`, `details-over-options` and `list-on-line` are caught by the e2e.
- Round 3: `error-on-line`, `error-wide`, `room-is-window`, `list-not-shortened` and `layout-viewport` are caught by the e2e. `error-wide` survived its first run: with the error's tooltip above or below the well, Run query (level with the well) is never under it, whatever its width. The e2e then gained a check that the tooltip lies over no control at all, and the uncapped tooltip was caught over Copy link at 400 px.

### Speed (layers)

Measured here: the table, with how it was taken, is in `design-system/reviews/explore-layers/README.md`, "Speed". Typing with the list open, at the 75th percentile of keydown to the next frame (4x CPU, 20 runs alternating, measured here on a shared machine with load 2.5–4.4): 1440 fine, 32.9 ms before and 33.8 ms after; 400 coarse, 31.9 ms before and 31.5 ms after. The budget is at most 50 ms: the 75th percentile meets it in both builds. Some keys miss it in both builds at the same rate (13 and 10 of 252 at 1440; 5 of 252 and 6 of 266 at 400), so this change does not affect it either way. Round 2, measured again on the final build: p75 28.4 ms before and 28.9 ms after at 1440 (11 judged runs each, because of load); 28.0 ms and 28.3 ms at 400 (19 judged runs each). Round 3, on the build merged with `main` at `60dc3ac`, against that `main` (20 judged runs each): p75 28.1 ms before and 28.9 ms after at 1440, 26.2 ms and 27.3 ms at 400, no key over 50 ms in either build; the list's opening (first key to the list painted, including the fetch from the mock) has a median of 395 and 396 ms at 1440, 383 and 383 ms at 400. View change and first paint were not touched and not measured.

### Known risks (layers)

- The list is a child of `body`, not of the editor. CSS that targets it through `.cm-editor`
  (for example `.cm-editor .cm-tooltip`) no longer reaches it: the editor's theme reaches it
  through the theme class that CodeMirror puts on the tooltip container.
- A `transform`, `filter` or `container-type` on `body` or `html` would make that element the
  containing block of the fixed list. The e2e's container cases cover the page and the well, not
  `body`.

## Page spacing (2026-12-09)

The owner saw that the empty Monitors and Dashboards pages were "slightly different". Every page
and state was measured as rendered (Chromium, the mock, 1440 and 400 px); the full table and the
images are in `../design-system/reviews/page-spacing/`.

**What was different.** The Monitors list's sub-line held a plain space when it had nothing to say
(no monitors yet, an error, the first wait). A space draws a line of no height, but the line's
`space-1` margin still counted, so the first run, the error and the waiting region started 4 px
lower under the title than on Dashboards (62 against 58 px at both widths). A monitor opened by its
address drew a head 8 px tall while it loaded (title, state line and sub-line each held a plain space,
so none was drawn), where a dashboard's head kept its two lines with a no-break space. Every other
measure was already the same on every page: the gutter (24 px, 16 px below 640 px, both sides), the
title 94 px under the navigation at 1440 px (118 px at 400, under the mock's banner), and 24 px between
the head and each region.

**What is implemented** (first round, then the design review's findings, `review.md`: approve with
changes). In the design system's PageHeader (`src/components.css`): a state line or sub-line with
nothing to say is not rendered (an unmarked empty one takes no room, its margin included); one
waiting for its words is rendered empty with `data-waiting` and keeps one line; `data-lines="2"`
keeps two. The title is never blank. Below 640 px a head whose title block holds a state or sub-line
puts its actions under it. A list page's filters are a `vz-controls vz-filters` row under the head,
a labelled control tall at either pointer. In the app:

- **Monitors list** (`src/monitors/MonitorsListPage.tsx`): the sub-line is two short lines, the count
  ("7 monitors, 2 firing.") and how fresh ("Evaluated 9 s ago."), each one line down to 320 px; it
  waits while the list is first asked for and is not rendered in a first run or an error. The "Show"
  filter (needs attention, silenced, all) moved out of the head's actions into the filters row,
  labelled. The caption on "All" says the order only ("Attention first.").
- **Dashboards list** (`src/dashboards/DashboardsListPage.tsx`): a sub-line as on Monitors ("4
  dashboards." / "Read 12 s ago."); the caption says "By name." unless a filter narrows the list, and
  "nothing matched" no longer repeats the count. The Tag select is drawn in every state but the first
  run, disabled until there are tags to choose from.
- **A monitor or a dashboard opened by address** (`MonitorPage.tsx`, `DashboardsPage.tsx`): the title is
  "Monitor" or "Dashboard" until the name is known; the state line waits; the sub-line (a monitor's
  notifications, a dashboard's intent) keeps two lines; a monitor's row of actions is reserved empty
  while it loads (a Refresh drawn there stood where Acknowledge landed at 400 and 320 px).

- **The top bar** (reported from the demo stage, on main too): at 400 px it cut "Settings" at the edge
  (the tenant and Settings lay at 340–473 px in a 398 px scrolling strip). Below 640 px it is now two
  rows of its own height: the four sections on the first, never split; the name, the tenant and
  Settings on the second (design system, Nav). Every page's title is 48 px lower below 640 px.

So the two lists' first run, nothing matched, error, wait and populated states have the same
regions at the same heights, and neither list moves when it loads, at 1440, 400, 360 and 320 px. A
monitor or a dashboard opened by address moves nothing when it arrives at 1440 px; on phones its
sub-line or intent takes three lines where two are kept, and what is under the head moves 20 px
(measured); a monitor at 320 px moves 98 px (its state line and its actions also take a second
row). No control drawn while a page loads lies where a different one lands. Decision D92 (extended
twice: the review and the second review).

**Not implemented.** A dashboard's facts line ("Revision …, 12 panels, all answered") is a region of
its own, where a monitor's equivalent is its head's sub-line. Reserving a third line at 400 px for a
sentence of free length (above). No guard for head lines in the design system's own audit
(`tools/audit.mjs`); the guard is the app's.

**How it was verified.**

```sh
node e2e/spacing.cjs                                   # 23 page states at 1440 and 400 px, 17 also at 400, 360 and 320 px with a finger: gutter, regions, head lines, top bar, steady loads, taps, same heights; needs `npm run build`
VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants-spacing.cjs   # its mutants, each on a copy outside the tree
node e2e/spacing-shots.cjs <before app> <after app> <work dir> ../design-system/reviews/page-spacing   # before/after and composed images
```

`e2e/spacing.cjs` passes on this build (97 page states, and 16 loads read before and after their
data arrives) and fails on the build before.
Its mutants, the other end-to-end suites and the unit tests are listed with their results in
`../design-system/reviews/page-spacing/README.md`.

**Known risks.** `spacing.cjs` checks the pages and states it visits, not a page added later. The
Monitors filter's accessible name changed from "Which monitors" to "Show" (its visible label).

## Reading again, and saying how old things are (D122)

Who it is for: somebody on call, and a screen on a wall. What is read how often, and what it costs, is in `design/DECISIONS.md` D122.

### What exists (reading again)

- **When something is read again** is decided in one place, `src/lib/readAgain.ts` (`untilRead`, a pure function; `useReadAgain` calls it). A page
  that shows one thing uses `src/shared/useRead.ts`, which also says how old the thing is and whether somebody waits for it. A dashboard's
  panels are read by `DashboardStore.again` (`src/dashboards/store.ts`), which keeps each panel's last answer.
- **Not while somebody scrolls.** `src/dashboards/later.ts` draws the panels' newer answers one at a time, when the page is idle, not within
  150 ms of a scroll and not in a panel somebody reads (`Later`). The reading waits in the same way (`Rest`): a read that is due begins in a
  pause, and its requests and answers have their turns. One that was sent waits 20 s at most. A monitor's chart is held back the same way (`src/shared/held.ts`).
- **Whether viz can be reached** is known once for the page (`src/lib/connection.ts`; every request reports to it). The banner is the shell's.
  What is told of a loss lags behind it (`told`): nothing in the first second, the banner for two at least, then that it is over.
  When the loss ends first, the banner says "viz answers again." for the rest of its time. `noNetwork` is what the last try found.
  `src/shared/earlier.ts` knows whether the page has anything from before, which the banner speaks of.
- **How old it is, and why it could not be read**: `src/shared/Freshness.tsx` ("Not updated for 2 min: viz is busy"; `saidAbove`, whether the
  banner gives the reason; `StaysBecause`, for what time does not repair; the notice over a page whose subject is
  gone or whose key no longer works) and `src/shared/Failure.tsx` (what failed, in a reader's words, then the API's).
- **An answer to an earlier question** stays while there is none to the present one: `isKept` in `src/dashboards/store.ts`, `previous` of
  `useRead`, `kept` in `src/explore/ExplorePage.tsx`. A refusal takes its place; no answer does not.
- **Nothing past the last reading**: `stateWords(…, seenAt)`, `tellingWords(…, seenAt)`, `alertState` and `withoutEnded` in `src/monitors/model.ts`; the chart's `readAt` in
  `src/monitors/MonitorPage.tsx`; `heldAt` of the time fields.
- **The clock.** `src/lib/deviceClock.ts` learns how far the device is from viz, and `now()` of `src/lib/clock.ts` includes it, as does `readerNow()`,
  by which a chart knows today's times, which need no date. Nothing else in `src/` may ask `Date.now()` for a time that is shown or sent; only a
  recording, whose own clock stands still, asks it what day it is for the reader. The mock sends a `Date` only after `/__mock/clock?on=1`, because
  the suites move a page's clock and not the mock's.
- **A query typed and not run** is kept for a reload of its tab (`src/explore/draft.ts`), written when the page goes and not with each key.

### Not implemented (reading again)

- Explore's result is not read again by itself.
- A dashboard's panels are all read, also those nobody has scrolled to (D122, alternative (d)).
- Several values of a dashboard's variable are shown as chosen, and cannot be chosen.

### Verification (reading again)

All of this ran on GitHub's runners on 1 January 2027 against the mock, or the local stack where it says so, unless it says "here".

| Suite | Result |
|---|---|
| Unit tests, `tsc`, tokens | 509 of 509 (here, three runs); no type error; 781 of 781, no literal value |
| `e2e/monitors.cjs`, `dashboards.cjs`, `keys.cjs`, `app.cjs` (Chromium) | 161, 168, 140 and 184, all pass |
| `e2e/layers.cjs`; `errors.cjs`, `prod.cjs` and `spacing.cjs` | 212; 14, 32 and 479, all pass |
| `e2e/connect.cjs` and `connect-flow.cjs` (the consent page) | 955 and 52, all pass |
| The design system's checks and its quick audit | 895 and 180, all pass |
| `e2e/contract.cjs` and `real.cjs`, on the local stack | 174 and 31, all pass |
| `docs`; `deploy` with its gateway, and `e2e`'s `findings.test.mjs` (both here) | 51; 505 and 439, and 1, all pass |

Firefox and WebKit were not run for this change; the run of every Monday has them. Not run again after the repairs of the design review: the consent
page, the design system's checks, the tests of `docs` and `findings.test.mjs`. After its second look the unit tests, `tsc`, tokens, `monitors`, `dashboards`, `app`, `errors`,
`prod`, `spacing`, the local stack, `deploy` and its gateway ran again; `keys`, `layers` and the budgets below did not.

**The checks fail without the change.** The four suites were run over the `src/` of `main` (92ef60f9): 104 checks fail there (monitors 44,
dashboards 28, app 19, keys 13). Thirteen parts of the suites ended early there, at something that `main` does not have, so the checks after that
point were not seen to fail; those of APP-F9, APP-F14 and APP-F15 are among them, and have a mutant each. The checks of a
read that is due while somebody scrolls, and of the head that keeps its place at 400 px, were written later and were not run there. Of the new checks these pass on
`main` too: APP-F12 (repaired there before this change), axe's, and those that hold the change back (a range that has ended is not read again;
on a device whose clock is right nothing is said).

After the design review the parts of its repairs were run over the app as the reviewer had it (80ba5e79): 40 checks fail there. Three of those
added then pass there too, and hold what was right: names of 60 characters in the list, at 320 and 400 px, and Explore's query that runs by itself
when the connection is back.

After the second look its 8 new checks were run over the app as that had it (540a0eeb): 7 fail there. The eighth, one alert and one polite sentence after
an outage of viz, holds what was right.

**Mutants**, each on a copy, run once after the last change to what it breaks:

| List | Mutants | First run | Now |
|---|---|---|---|
| `mutants-monitors.cjs` | 43 | 40 killed | 43 killed |
| `mutants-dashboards.cjs` (`SET=d122`, `SET=told`) and one of its `reload` mutants | 28 | 26 killed | 28 killed |
| `mutants-keys.cjs` | 7 | 7 killed | 7 killed |
| `mutants.cjs`: the findings, and older ones whose text changed | 28 | 25 killed | 28 killed |
| `scripts/recording-mutants.mjs`: the five of a recording's refusal, whose words changed | 5 | 5 killed | 5 killed |

After the design review the 20 new ones ran, and 19 older ones whose text or words had changed: 39, all killed now. After its second look the 7 new ones ran, and 6 older ones beside them: all killed.
Three came with the review of the pull request, and are killed by the unit tests: the time of a dashboard's figures, a time limit beside what else a request was asked with, and the day a chart takes for today.

What survived its first run, and why:
- **"chart-of-a-deleted"**: the check moved the page's clock while the chart's answer was on its way, which ended it as one without an answer. It waits for it now.
- **"failed-write-shown"**, killed at first; rewritten after the review because its text had changed, it no longer reached the screen. It does now.
- **"you-unknown"** and **"below-as-above"**: none of the checks it was given to asked. `src/monitors/model.test.ts` and the section `key` do.
- **"a query viz refuses as it is written is asked again for ever"**: the mutant changed nothing that could be seen; it was written anew.
- **"a failed panel does not keep the place of its text form"**: it was checked in a section that has no failed panel.
- **"a second press while the query runs sends it again"**: its section stopped before it got there, at a check that depended on a race.
- **"what was asked before the clock was set is not asked again"** (APP-F21): the page had always learnt the time before its first query. The check
  takes the time out of the other answers now.
- **"a typed query outlives the sign-out"** (APP-F26): leaving Explore removed it before the sign-out did. The check puts one there.

**The budgets** (4x CPU, Fast 4G; 75th percentiles in ms, `main` → now, after the repairs; 15 to 20 runs each on a GitHub runner, not the reference machine, so the
difference is what counts):

| | 1440 px | 400 px, touch |
|---|---|---|
| Dashboard: press on its name to its page (limit 100) | 65 → 67 | 79 → 82 |
| Press on another range to the panels that wait (100) | 51 → 60 | 62 → 69 |
| Its slowest panel on or off screen, after its answer | 62 → 69 | 74 → 75 |
| Monitor: press on its name to its page (100) | 48 → 48 | 64 → 64 |
| Its chart, after the answer (100) | 39 → 41 | 37 → 39 |
| Acknowledge, to the pressed frame (50) | 24 → 23 | 39 → 39 |
| Layout shift on a monitor's page (0.05) | 0.006 → 0.005 | 0 → 0.006 |
| Explore: Run query, to the pressed frame (50) | 9 → 10 | 13 → 19 |
| The same press, to the button that says it is busy | 24 → 46 | 36 → 63 |
| Chart to table (100) | 29 → 30 | 41 → 42 |
| Longest interaction in Explore (200) | 48 → 48 | 48 → 56 |

Explore's Run query says 22 to 27 ms later that it is busy: the one cost of this change that is more than a frame. An earlier measurement
found a shift of 0.129 on a monitor's page at 400 px, in every run: the list does not know whether a notification arrived, so the head said
less until the monitor's own answer, and was a line shorter. It keeps that room now.

**While somebody scrolls** (`node e2e/measure-reading.cjs --compare <main's app>`): a dashboard of 20 panels that is read again every 10 s, scrolled for
24 s, 5 runs each in turns, medians, on a GitHub runner and not the reference machine. The browser reported no task over 50 ms, but for one of 96 ms in one run at 1440 px, with stops.

| Frames dropped (range) | `main`, which reads nothing again | First version | As it is |
|---|---|---|---|
| 1440 px, without a stop | 0 | 0 | 0 |
| 1440 px, stops of 400 ms every 1.5 s | 0 | 0 | 0 |
| 400 px, CPU four times slower, without a stop | 0 | 26 (22 to 33), a frame of 100 ms | 0 |
| The same, with stops | 0 | 14 (13 to 20), a frame of 83 ms | 0 |

The first version held back only the drawing. Its requests and answers, 66 in 24 s, fell between the frames. Now they wait for a pause: without a
stop nothing was read in the 24 s, and with stops 44 queries were. One thing was tried and did not help: a limit of 20 s for the
start of a read as well. It spent frames on answers that could not be drawn before the scroll ended.

### Known risks (reading again)

- A dashboard that scrolls itself without ever pausing is not read again while it does; its ages say so. A pause of 150 ms is enough.
- The price of a wall is modelled from the price of one question on a small tenant (D122).
- An answer from a cache in front of viz that hides its age (no `Age` header) would set the app's clock wrong. Nothing in front of viz keeps the
  answers it learns from: they are POSTs or `no-store`.

## Keys in Settings

Settings manages the tenant's API keys for a key with the `admin` scope, on control's key routes
(`../control/README.md`, "Keys (screen 8)"). It is a chunk of its own (`src/keys/`), loaded when
Settings opens; `serve.json` is unchanged (no new document path), so the serving fingerprint the stage
vouched for holds (below). Design review: rejected on 2026-12-04
(`../design-system/reviews/app-keys/review.md`), and rejected narrowly in round 2
(`review-r2.md`: B2 still open for a middle row, and the new R2-M1). Both were fixed in round 3,
which the third design review rejected narrowly on R3-B1 (focus lost after "Keep it",
`review-r3.md`); that is fixed in round 4 without new images, and **the round-4 re-review is not yet
done**. The security review of D83 rejected it three times (`../design/reviews/d83-keys.md`,
`d83-keys-r2.md`: N-1 and N-2; `d83-keys-r3.md`: N3-1, a control fault, D88); each has its
dispositions at its end. The images and what they show are in
`../design-system/reviews/app-keys/PR.md`.

The person: whoever administers a tenant, often the person who just deployed it (D83: the key
bootstrap hands over is the owner key, which signs in and holds `admin`). The question: which keys
exist, what can each do, which are in use, and how do I make, retire or replace one safely.

### What exists

- **Who may.** The section follows `whoami`'s scopes. With `admin` it lists the keys. Without, it says
  which key the tab is signed in with and what it can do, that managing keys needs a key with the
  admin scope, and offers "Sign out and use an admin key"; it asks nothing of the key routes. If
  control then refuses the list (403: the key's scopes changed since sign-in), the refusal is shown in
  control's words. Until `whoami` answers, the section says so and lists nothing.
- **The list**, in control's order (oldest first, every page followed). Each row shows:
  - the name ("(this tab)" for the key the tab is signed in with, found by its public part; "(an
    agent)" for an agent's key);
  - what it can do, in words ("Read your metrics; Send data"): those of `contracts/oauth.ts` where an application can have the scope too;
  - the public part `viz_<keyId>`;
  - created when and by whom;
  - **last data use**: a column only once control reports it for some key (control's `usage`): an age, or "Unknown",
    never "Never". Until then the caption says once that last use is not recorded;
  - state, as a `vz-status`: Enabled, Enabled until …, "The old secret works until …", Disabled,
    Expired …, "The last admin key", and ". Its secret was not confirmed saved" (below);
  - "Actions…".

  It is a folding table (`data-fold="wide"`): when folded, each label-value pair is spaced and the
  actions take a line at touch height. A text form sits under it (the same facts, with scope names).
  The caption counts keys ("1 key" for one).
- **The row menu** is a popover in the top layer, so the table's scroll box neither cuts it nor
  scrolls for it. It sits under its button, or flips above it when there is no room below. With a
  coarse pointer at 639 px or narrower, it is the system's sheet, left-aligned and naming its key.
  An expired key has no Rotate…, and its menu says why.
- **A daily key.** While this tab holds the only enabled key that can read, the section says so and
  offers "Make a daily key": New key… with read, dashboards, monitors and acknowledge, without admin.
  Its secret dialog offers "Done, and use it in this tab" (review d83-keys m-9).
- **New key…** (the page's one blue button): name, the scopes as checkboxes in plain words with each
  scope's name and meaning, who holds it (a person or a program; an agent), and expiry (never, 30 or
  90 days, or 1 year, with the time it stops). The action row stays in view at the dialog's bottom.
  An empty name or no scope is said at its field, and nothing is sent. Control's refusals are said at
  the field in control's words. If the answer is lost, the list is read again: the key was made (and
  its row says its secret never reached the page) or it was not.
- **The secret shown once** (the system's Secret, in a native modal dialog):
  - masked as `viz_••••` and its last four characters; Reveal / Hide; Copy key ("Copied"; if the
    browser refuses, "Reveal and select it");
  - the warning, and "I have saved the key"; Done stays disabled until it is ticked;
  - "Delete this key…" for a key just made: quiet, first in the action row, away from Done, and
    confirmed in place ("Delete “ingest-eu”?", Keep it focused, a red Delete); one press sends
    nothing (design review r2, R2-M1). "Keep it", or Escape while asking, closes the question and
    puts focus back on "Delete this key…" (design review r3, R3-B1).
- **A tenant whose admin keys all expire** (only one from before D84) is told so above the list,
  with the admin key that lasts longest and when it expires, and asked to make an admin key with no
  expiry; the text form says it too (review d83-keys-r3, N3-2). It is a `vz-banner` with a warn mark,
  not a `vz-notice`: in the design system `vz-notice` is the failure notice, for an action that
  failed, at the control that started it (`design-system/src/components.css`), and a standing
  condition of the page is said in a banner (`design-system/project/README.md`, as for "Offline or
  stalled"). The `kv: "refused"` alert in the secret dialog stays a `vz-notice`: it is the failure of
  the action just taken. Round 4 reused the notice (design review r4, m-r4-2); round 5 moved it.
  The mark sits beside the note's first line at every width (m-r4-1).
- **The screen and the text form agree while a new admin key is unsaved** (design review r4,
  m-r4-3): `listText` takes this tab's unsaved keys, as the rows do, so an admin key whose secret
  was not confirmed saved counts in neither, and the warning and "the last admin key" read the same
  in both.
- **A key control could not publish for the data path** (`kv: "refused"`, D88): said truthfully,
  never as done or as "wait", in the person's terms (design review r5, m-r5-2): the key "was made,
  but it cannot be used: viz could not pass it on to the services that check keys", what to do, and
  whom to tell if it happens again (whoever runs viz for them: its operator, or their administrator,
  with the time); the audit log's name for it, `kv.refused`, comes last, for the person told.
  - **After a create** (design review r5, M5-1) the dialog asks nothing about saving the key: no
    key, Reveal, Copy, "only time shown" or tick. Its title says the key cannot be used; **Delete
    “name”** (red, last) is its main action and deletes at one press, since the key cannot be used;
    **Close**, or Escape, needs no tick. However it is closed, the row then says, as a failure,
    "Made by this tab at …" and the same words, with **Delete…** (focused), which opens the delete
    dialog. Its secret keeps the "not confirmed saved" mark, so the key does not count as another
    admin, and a reload still says something on the row. Navigation is not blocked: there is no
    secret to lose.
  - **After a rotation** the secret dialog says, as an alert, that the new secret cannot be used and
    to rotate again before the old secret ends; the own-key "after Done it uses the new secret" is
    not said and the tab keeps its old secret. After Done the row says it as a failure.
  - **An enable** whose record was refused is said under the row as a failure, with Disable offered.
  A `kv: "pending"` is unchanged: the row works once KV takes it.

  The dialog cannot be lost by accident (review d83-keys M-1, design review M2):
  - Escape is refused at the key. Any close the browser makes without a key (a back gesture) is
    undone, and the dialog is shown again, still modal.
  - In-app navigation (Back included) is refused, and the dialog says why, with focus on the tick.
  - A reload or tab close is asked about first (`beforeunload`).
  - If left anyway, the row says "Its secret was not confirmed saved". What the tab keeps for that
    is the key's id, in `sessionStorage`, never the secret.

  The secret is held in that dialog's state only: never in storage, an address, a request other than
  the one control answered, or a log, and gone from the page when the dialog closes.
- **Disable / Enable**, in place from the row's menu. Nothing changes on screen before control has
  answered. Done: a `vz-done` note under the row says what is now true, by this tab and when, with
  the opposite action as its undo, focused. Disabling this tab's own key asks first, then signs the
  tab out.
- **What a failed write says** (review d83-keys m-1, design review M5 and M7). After any failure the
  list is read again, and the note under the row says what is true:
  - **Refused** (4xx): control's words, "Nothing was changed.", Try again.
  - **Answer lost** (a network error, a timeout, the gateway's 502 or any 5xx): "The keys service
    did not answer." or "The answer was lost: …", then what the reread shows *and when it was read*
    ("The list read again at 15:00 shows …"): done, still as it was, or (with no list) not known, with
    "Ask again". "Nothing was changed" is never said of a write that may have committed, since it may
    still land after the reread (review d83-keys-r2, N-5).
  - **Key gone**: if the key has disappeared, that is said above the list.
- **Rotate…**: how long to keep the old secret working (1 h, 24 h, 7 days, or "No: end it now"),
  defaulting to 24 h, with until when both secrets work. That time is capped at the key's own expiry,
  and a minute's cache is mentioned.
  - **No "end it now" for the last admin key or this tab's key** (D84). Where it is offered and
    chosen, the button reads "Rotate and end the old secret", in red.
  - **This tab's own key**: Done switches the tab to the new secret, asking again on a refusal for up
    to 10 s (a new secret can take a moment to reach every location; N-6), and only then clears the
    key's unsaved mark; if it still fails, it says so as a delay, and the old secret keeps working
    for the overlap.
  - **A disabled key**: the dialog says its new secret works once it is enabled.
  - Done says the rotation under the row.
- **Delete…**: what the key can do and its last data use, then a field labelled with the key's name
  to type (no placeholder). "Delete key" (red) is disabled until the field holds the exact name; Enter
  does nothing until then; what is sent as `confirmName` is what was typed. Deleting this tab's key
  signs the tab out. Afterwards the deletion is said above the list, and focus goes to the next row's
  "Actions…".
- **The last admin key** (D84, as control's rule: the tenant's last enabled admin key with no expiry;
  in a tenant without one, its last usable admin key unless another lasts the hour):
  - its state says "The last admin key", and its menu offers Rotate… only, with why Disable and
    Delete are not offered, before any press;
  - the admin keys that do not count are named there: those that expire (with when), and those this
    tab knows never delivered their secret or were not confirmed saved (review d83-keys-r2, N-4: the
    page is stricter than control here);
  - after a `last-admin-key` refusal the dialog offers Cancel alone (design review r2, m-r2-3);
  - if control refuses (409 `last-admin-key`, the page's list out of date), the dialog says so in
    control's words, and the list is read again behind it.
- **Waiting**: nothing under 400 ms. Then "Asking the API for this tenant's keys." and the measured
  seconds; Cancel from 2 s; asking stops at 60 s. Stopped, it says nothing was changed and offers
  "Ask again". **Error**: the API's words and "Ask again"; a 401 says the key is no longer accepted.
- **Keyboard**: every action works without a pointer (New key…, each field, the scopes, the row menu
  with arrows, Home, End and Escape back to its button, every dialog button). Focus goes to the
  outcome: the undo after Disable or Enable, the next row after a delete, and the row's "Actions…"
  after a dialog. **Coarse pointer**: every control is 44 px, measured with each one scrolled into
  view.

### Not implemented (keys)

- Renaming a key, or changing its scopes or expiry (control has no route for it: a new key is made).
- Usage: control reports `lastUsedAt` and `samples24h` only once the data path calls
  `Tenant.recordUsage`, which nothing calls yet, and says so with `usage: null` (D139). On a real tenant there is no
  such column, and the caption says why; the mock with many keys reports some.
- A separate admin-only sign-in, so that the owner key need never sit in a tab (review d83-keys m-9):
  only the daily-key offer exists.
- A status mark for "ended". Expired reuses the unknown dash, and Disabled the silenced bars; the reuse
  is recorded in the design system README.
- Searching or filtering the list; sorting other than control's order. OAuth grants' keys are listed
  as keys (rotate and delete go through the grant, and control says so when asked).
- Not run against a deployed viz, Safari or Firefox, a screen reader by ear, or real touch hardware.

### Verification (keys)

Round 7, after merging `origin/main` (`861bd22`), design review r5, the Settings load-path fix
(`53de647`) and merging `origin/main` again (`5bf8146`, D85, into `bab26b7`) (2026-12-05 UTC, same
machine and rules, each job under the machine lock with a fresh module cache):

| Command | Result |
|---|---|
| `npm test` (vitest, 2 workers, own module cache) | on the merged head `c2bb5c0`: 33 files, **297** tests pass (main's tests with the keys'); after the r5 fixes: **297** pass (the kv-refused words test now also requires the person's terms and whom to tell); after `53de647`: 297; on `bab26b7`: 297 |
| `npx tsc --noEmit` | passes, on the merged head, after the r5 fixes, after `53de647` and on `bab26b7` |
| `node ../design-system/tools/check.mjs` on `KeysSection.tsx`, `model.ts`, `keys.css` (and `SettingsPage.tsx` after `53de647`) | `contrast and structure: 759/759 checks pass`, `literal values: 0 in 4 file(s)`; after `53de647`, 0 in 5 |
| `npm run build` | passes |
| `node e2e/keys.cjs` | **135 of 135** (the section `kvrefused` rewritten for M5-1: nothing asks to save a key that cannot be used; Delete is the last, red action; Close is enabled with no tick; after Close and after Escape the row says it cannot be used, with Delete… focused, which opens the delete dialog; Delete removes the key at one press; the words name no internal part and say whom to tell) |
| `node e2e/keys-shots.cjs`, `VIZ_ONLY=28-kv-refused,28b-kv-refused-row` | 8 images: `28-kv-refused` re-taken, `28b-kv-refused-row` new; encoded with `encode-review-images.py --flat` |
| `node e2e/app.cjs` | **159 of 159** after `53de647` (Settings changed) |
| other e2e suites | **not rerun in round 7**: the changes are inside the secret dialog, a row note of Keys and the Settings page's load of the keys chunk; `bab26b7`'s merge of `5bf8146` changed nothing in `app/` |

Round 6, after the round-5 speed misses and review d83-keys-r5 (2026-12-05 UTC, same machine and rules;
the final build, `308a65d`):

| Command | Result |
|---|---|
| `npm test` (vitest, 2 workers, own module cache) | 28 files, **273** tests pass (new: `rowsInWindow`, the first frame's row count, at a phone, a desktop, a region above the window and one starting at its top) |
| `npx tsc --noEmit` | passes |
| `node ../design-system/tools/check.mjs` on `KeysSection.tsx`, `model.ts`, `keys.css`, `SettingsPage.tsx` | `contrast and structure: 759/759 checks pass`, `literal values: 0 in 5 file(s)` |
| `npm run build` | passes |
| `node e2e/keys.cjs` | **130 of 130**, before and after the Settings change (new: the section `firstframe`, 50 keys: the first frame holds the count the table states, at least the rows the window shows and at most eight, with the page unscrolled; one row on a 400 x 800 phone, five at 1440 x 900) |
| `node e2e/app.cjs` | **159 of 159** (rerun: `SettingsPage.tsx` changed) |
| `node e2e/keys-shots.cjs`, `VIZ_ONLY=28-kv-refused` | 4 images re-taken (the notice's mark beside its first line) |
| other e2e suites | **not rerun in round 6**: nothing they cover changed |

Round 5, after both fourth reviews (2026-12-05 UTC, same machine and rules):

| Command | Result |
|---|---|
| `npm test` (vitest, 2 workers, own module cache) | 28 files, **272** tests pass (new: `kvRefusedWords`; the text form counts unsaved keys) |
| `npx tsc --noEmit` | passes |
| `node ../design-system/tools/check.mjs` on `KeysSection.tsx`, `model.ts`, `keys.css` | `contrast and structure: 759/759 checks pass`, `literal values: 0 in 4 file(s)` |
| `npm run build` | passes |
| `node e2e/keys.cjs` | **127 of 127** (new: the section `kvrefused`: a create whose record control refused says so in the secret dialog and offers no sign-in; an enable refused so is said as a failure under the row) |
| `node e2e/keys-shots.cjs`, `VIZ_ONLY=04-last-admin,27-floor,28-kv-refused` | 12 images: `04-last-admin` re-taken, `27-floor` and `28-kv-refused` new |
| other e2e suites | **not rerun in round 5**: nothing they cover changed |

Round 4, after both third reviews (2026-12-05 UTC, same machine and rules):

| Command | Result |
|---|---|
| `npm test` (vitest, 2 workers, own module cache) | 28 files, **270** tests pass |
| `npx tsc --noEmit` | passes |
| `node ../design-system/tools/check.mjs` on `KeysSection.tsx`, `model.ts`, `keys.css` | `contrast and structure: 759/759 checks pass`, `literal values: 0 in 4 file(s)` |
| `npm run build` | passes |
| `node e2e/keys.cjs` | **123 of 123** (new: after "Keep it" and after Escape while asking, focus is on "Delete this key…"; the section `floor`, a tenant whose admin keys all expire: the note, the guarded owner key, the text form, axe; no note while a standing admin key exists) |
| `monitors.cjs`, `app.cjs`, `errors.cjs`, `dashboards.cjs`, `prod.cjs`, `contract.cjs`, `real.cjs` | **not rerun in round 4**: nothing they cover changed; round 3's and round 2's results stand below |

Round 3, after both second reviews (2026-12-05 UTC, same machine and rules):

| Command | Result |
|---|---|
| `npm test` (vitest, 2 workers, own module cache) | 28 files, **269** tests pass |
| `npx tsc --noEmit` | passes |
| `node ../design-system/tools/check.mjs app/src/keys` | `contrast and structure: 759/759 checks pass`, `literal values: 0 in 5 file(s)` |
| `npm run build` | passes |
| `node e2e/keys.cjs` | **114 of 114** (new: deleting rows 4, 2 and 3 with focus sampled for a second; the secret dialog's delete confirmed in place; an unsaved admin key not counted; Cancel alone after a lasting refusal; the texts as of a time) |
| `node e2e/monitors.cjs`, from a scratch copy with the dated check widened to any month (this branch does not have the dev branch's fix; its `monitors.cjs` has diverged too far to run here) | **69 of 70**. The date check passes. The failure is "the two markers … and the firing span": the chart dropped "since 06:42" from "Firing" where it met the "Above" marker, which depends on the hour of the run. Monitors are untouched here. |
| `app.cjs`, `errors.cjs`, `dashboards.cjs`, `prod.cjs`, `contract.cjs`, `real.cjs` | **not rerun in round 3**: nothing they cover changed except the mock's key ids in fixed mode, which only the images use; round 2's results stand below |

Round 2, after both reviews, all on 2026-12-05 UTC, on this branch, in this shared machine's scratch
worktree (4 cores). Every suite, the contract and real-stack runs, the mutants and the speed runs ran
under the machine lock, one job at a time, each vitest run with a module cache of its own.

| Command | Result |
|---|---|
| `npm test` (vitest, 2 workers, own module cache) | 28 files, 268 tests pass (run again after the last source change) |
| `npx tsc --noEmit` | passes |
| `node ../design-system/tools/check.mjs` on the changed files | `contrast and structure: 759/759 checks pass`, `literal values: 0` |
| `npm run build` | passes |
| `node e2e/keys.cjs` | **105 of 105** (sections list, menus, escape and leave, keyboard, create, secret, validate, disable, failed, lost, rotate, delete, refused, ownoff, owndel, noadmin, error, waiting, empty, daily, touch, dark, own; axe on seven states) |
| `node e2e/app.cjs`, `errors.cjs`, `dashboards.cjs`, `prod.cjs` | 159 of 159, 14 of 14, 107 of 107, 23 of 23 |
| `node e2e/monitors.cjs` (04:14 UTC, outside the midnight window of round 1) | **69 of 70**. The one failure expects a change made three days ago to read "… Nov …" (`/^changed by key:lee at \d+ Nov/`); on 5 December it reads "2 Dec". It is a date in the test, failing on any build after 1 December. This branch does not touch the monitors views, their mock or their test. |
| `node e2e/contract.cjs` (real stack: `real/stack.mjs start` and `seed`) | **157 of 157**, of which **41 to control's key routes** (5 new for D84; 152 of 152 in round 1) |
| `node e2e/real.cjs` | **31 of 31**. The owner key's row is checked in words, with "Not reported" for last data use, since control reports none yet. |

The real stack read the engines' WebAssembly built in the main checkout on 2026-11-28
(`engine/wasm*/js/*.wasm` are build output, copied here, not rebuilt); the key routes do not use them.

### Mutants of the keys change

`VIZ_LOCK=<machine lock> VIZ_MUTANT_DIR=<scratch> node e2e/mutants-keys.cjs [name …]` runs on a copy
outside the tree. It takes the lock for each build and each check and releases it between them, and
gives every unit run a module cache of its own. The record is `e2e/measurements/mutants-keys.txt`.

Round 7 (2026-12-05, design review r5): **9 of 9 killed**, on a fresh copy of the tree with the r5
fixes, each build and check under the machine lock, each unit run with its own module cache. Two
are new; four had patterns that no longer matched the code and were re-anchored. Two of those four,
`own-rotation-keeps-old` and `focus-lost-after-toggle`, had stopped matching in round 5 (the
`kv: "refused"` changes rewrote their lines). Neither was in round 5's or round 6's runs, so no
result was recorded for them on the code they no longer matched; they are killed again here.

| Mutant | Property | Result |
|---|---|---|
| `kv-refused-create-asks-save`, new | A create whose record was refused asks nothing about saving; Delete is its main action; Close needs no tick (r5, M5-1) | **killed** by e2e:kvrefused |
| `kv-refused-create-row-silent`, new | However that dialog is closed, the row says the key cannot be used, with Delete… (r5, M5-1) | **killed** by e2e:kvrefused |
| `kv-refused-unsaid`, re-anchored on the new dialog's words | The refused create is said not to work (N4-1) | **killed** by e2e:kvrefused |
| `kv-refused-enable-said-done` | A refused enable is not said done (N4-1) | **killed** by e2e:kvrefused |
| `secret-in-url`, re-anchored on the normal Done | The secret never in a URL | **killed** by e2e:create |
| `back-not-blocked`, re-anchored on `holdsSecret` | Back and reload do not lose a secret | **killed** by e2e:leave |
| `own-rotation-keeps-old`, re-anchored | Rotating this tab's key switches the tab to the new secret | **killed** by e2e:own |
| `focus-lost-after-toggle`, re-anchored | Focus moves to the outcome of Disable or Enable | **killed** by e2e:keyboard |
| `secret-delete-one-press` | The normal dialog's "Delete this key…" is still confirmed in place (its delete code is now shared with the refused dialog's one-press Delete) | **killed** by e2e:create |

Every other mutant's pattern was checked to apply exactly once to the new code (45 of 45).

Round 6 (2026-12-05): **5 of 5 killed**, on a fresh copy of the final build, each build and check under the machine
lock, each unit run with its own module cache: the 2 new mutants for the first frame's count, and 3
whose code this round touched.

| Mutant | Property | Result |
|---|---|---|
| `first-rows-ignore-window` | The first frame holds only the rows the window shows (round 6) | **killed** by e2e:firstframe (the phone's first frame held 8) |
| `first-rows-folded-as-wide` | A folded row is counted at its folded least height | **killed** by unit `model.test.ts` |
| `rest-rows-never-drawn` | The rows past the first frame are drawn in the next one | **killed** by e2e:list |
| `kv-refused-unsaid` | A new key `kv: "refused"` is said not to work (its notice changed in round 6) | **killed** by e2e:kvrefused |
| `floor-silent` | A tenant whose admin keys all expire is warned (its mark rule is shared with the notice) | **killed** by e2e:floor |

Round 5 (2026-12-05, after the fourth reviews): **4 of 4 killed**, on a fresh copy, each check under
the machine lock: 3 new, and `floor-silent` again, since the note became a banner.

| Mutant | Property | Result |
|---|---|---|
| `kv-refused-unsaid` | A new key whose record control could not publish (`kv: "refused"`, D88) is said not to work in the secret dialog (review d83-keys-r4, N4-1) | **killed** by e2e:kvrefused |
| `kv-refused-enable-said-done` | An enable whose record control could not publish is not said done (N4-1) | **killed** by e2e:kvrefused |
| `rest-rows-never-drawn` | The rows past the first frame are drawn in the next one, so the final list is whole (design review r4, R4-B1) | **killed** by e2e:list |
| `floor-silent` | A tenant whose admin keys all expire is warned (r3 N3-2) | **killed** by e2e:floor |

Round 4 (2026-12-05, after the third reviews): **6 of 6 killed**, on a fresh copy, each check under
the machine lock: the 4 new mutants and 2 whose code sits beside this round's changes
(`secret-delete-one-press`, `last-admin-offered`, both killed again as before).

| Mutant | Property | Result |
|---|---|---|
| `secret-keep-loses-focus` | After Keep it, focus is back on "Delete this key…" (design r3 R3-B1) | **killed** by e2e:create |
| `secret-escape-not-keep` | Escape while asking is Keep it (design r3 R3-B1) | **killed** by e2e:create |
| `floor-silent` | A tenant whose admin keys all expire is warned (r3 N3-2) | **killed** by e2e:floor |
| `floor-counts-disabled` | A disabled admin key without an expiry does not silence the warning (r3 N3-2) | **killed** by unit:src/keys/model.test.ts |

Round 3 (2026-12-05, after the second reviews): **13 of 13 killed**, on fresh copies, each check
under the machine lock. These are the 7 new mutants for this round's fixes, and the 6 whose pattern
or checked words changed. The other 21 of round 2's mutants were not rerun: the code they break did
not change, and the checks that killed them only gained checks.

| Mutant | Property | Result |
|---|---|---|
| `refused-said-done` | A refused write is said refused, not done | **killed** by e2e:failed |
| `lost-said-unchanged` | "Nothing was changed" never said when the write may have committed | **killed** by unit:src/api/keys.test.ts, e2e:lost |
| `no-reread-after-failure` | A failed write reads the list again, so the row and the note agree | **killed** by e2e:failed,refused |
| `refusal-not-in-control-words` | A refused write said in control's words | **killed** by e2e:refused |
| `last-admin-offered` | The last admin key cannot be removed, said before the press | **killed** by unit:src/keys/model.test.ts, e2e:list |
| `focus-lost-after-delete` | Focus moves to a neighbouring row after a delete | **killed** by e2e:delete,keyboard |
| `unkeyed-row-pairs` | Focus survives deleting a middle row (rows keyed per key, design r2 B2) | **killed** by e2e:delete |
| `secret-delete-one-press` | "Delete this key" in the secret dialog is confirmed in place (design r2 R2-M1) | **killed** by e2e:create |
| `expiring-admin-counts` | An admin key that expires never stands in for the last one with no expiry (N-1) | **killed** by unit:src/keys/model.test.ts |
| `unsaved-admin-counts` | An admin key whose secret never reached the page does not count (N-4) | **killed** by unit:src/keys/model.test.ts, e2e:lost |
| `unsaved-not-passed` | The page passes its unsaved keys to the rule (N-4) | **killed** by e2e:lost |
| `refusal-retry-offered` | A refusal a retry would repeat offers Cancel alone (design r2 m-r2-3) | **killed** by e2e:refused |
| `reread-said-certain` | A list read again is said as of its time, not as certain (N-5) | **killed** by e2e:failed |

Round 2 (2026-12-05): **27 of 27 killed**, each on the current code. Before the round-2 test fixes, the first runs left two alive (`refused-said-done`, `no-reread-after-failure`), as described below.

| Mutant | Property | Result |
|---|---|---|
| `secret-in-storage` | The secret never in storage | **killed** by e2e:create: [secret] after Done the key is nowhere in the page: not in the DOM, storage, the address, history or any request |
| `secret-in-url` | The secret never in a URL | **killed** by e2e:create: [secret] after Done the key is nowhere in the page: not in the DOM, storage, the address, history or any request |
| `secret-left-in-dom` | The secret gone from the DOM after the dialog closes | **killed** by e2e:create: [secret] after Done the key is nowhere in the page: not in the DOM, storage, the address, history or any request |
| `secret-unmasked` | The secret opens masked | **killed** by unit:src/keys/model.test.ts, e2e:create: [secret] the key opens masked: "viz_", four dots, its last four characters |
| `secret-not-reopened` | The secret dialog survives a second Escape | **killed** by e2e:escape: [secret] closed by the browser without a key (a back gesture): opened again, still modal |
| `escape-not-refused-at-key` | Escape is refused at the key, so the browser never closes the dialog | **killed** by e2e:escape: [secret] Escape twice: the dialog is still open, and what the app holds agrees |
| `secret-escape-closes` | The secret dialog survives Escape | **killed** by e2e:escape: [secret] Escape twice: the dialog is still open, and what the app holds agrees |
| `back-not-blocked` | Back and reload do not lose the secret | **killed** by e2e:leave: [secret] Back with the secret on screen: blocked, the dialog stays, and it says why and what to do |
| `unsaved-not-kept` | A reload leaves the row saying its secret was not confirmed saved | **killed** by e2e:leave: [secret] a reload is asked about first; afterwards the row says its secret was not confirmed saved |
| `own-rotation-keeps-old` | Rotating this tab's key switches the tab to the new secret (m-7) | **killed** by e2e:own: [own] after Done the tab holds the new secret and stays signed in; Settings lists the keys with it |
| `own-delete-stays-signed-in` | Deleting this tab's own key signs the tab out (m-7) | **killed** by e2e:owndel: [own] deleting this tab's own key signs the tab out (left) and forgets the key |
| `own-disable-stays-signed-in` | Disabling this tab's own key signs the tab out (m-7) | **killed** by e2e:ownoff: [own] disabling this tab's own key signs the tab out (refused) and forgets the key |
| `delete-unguarded` | A delete never sent without the typed name | **killed** by e2e:delete: [confirm] Delete key is disabled until the name is typed; the field has no placeholder |
| `delete-sends-own-name` | A delete never sent without the typed name (control's check made moot) | **killed** by e2e:delete: [confirm] Delete key is disabled until the name is typed; the field has no placeholder |
| `manage-without-admin` | No write sent without admin | **killed** by e2e:noadmin: [admin] without admin: which key, what it can do, and that managing keys needs admin |
| `admin-not-read` | No write sent without admin | **killed** by unit:src/keys/model.test.ts, e2e:noadmin: [admin] without admin: which key, what it can do, and that managing keys needs admin |
| `refused-said-done` | A refused write is said refused, not done | **killed** (survived its first run; see below) by e2e:failed: [failed] a disable refused (409): under its row, in control's words, "Nothing was changed.", the row still enabled, Try again |
| `lost-said-unchanged` | "Nothing was changed" never said when the write may have committed | **killed** by unit:src/api/keys.test.ts, e2e:lost: [lost] a disable done but unanswered: never "nothing was changed"; the list read again shows it done |
| `no-reread-after-failure` | A failed write reads the list again, so the row and the note agree | **killed** (survived its first run; see below) by e2e:failed,refused: e2e:failed,refused failed (ator('[data-testid=keys-notice]') to be visible[22m |
| `refusal-not-in-control-words` | A refused write said in control's words | **killed** by e2e:refused: [failed] control refuses the last admin key: its words in the dialog, nothing changed |
| `last-admin-offered` | The last admin key cannot be removed, said before the press | **killed** by unit:src/keys/model.test.ts, e2e:list: the owner key is said to be the last admin key, in its row |
| `brief-admin-counts` | An admin key ending within the hour does not count (D84) | **killed** by unit:src/keys/model.test.ts: unit src/keys/model.test.ts |
| `last-admin-end-now` | No "end it now" for the last admin key or this tab's key (D84) | **killed** by unit:src/keys/model.test.ts, e2e:rotate,own: [last admin] rotating the last admin key: no "end it now", and the dialog says why |
| `default-end-now` | A rotation defaults to a day of overlap (D84) | **killed** by unit:src/keys/model.test.ts, e2e:rotate: [rotate] Rotate opens on "For 24 h", never on "end it now" (design review M3) |
| `used-never` | Last data use never says "Never" | **killed** by unit:src/keys/model.test.ts, e2e:list: [used] once it is recorded: an age where there is one, "Unknown" where not, never "Never" (design review B1) |
| `focus-lost-after-toggle` | Focus moves to the outcome of Disable or Enable | **killed** by e2e:keyboard: [focus] Disable by keyboard: focus on the row's "Enable", in the note that says what is now true |
| `focus-lost-after-delete` | Focus moves to a neighbouring row after a delete | **killed** by e2e:delete,keyboard: [focus] the row is gone, the page says so, and focus is on the row before it (it was the last) (design review B2) |

Two mutants survived their first run:
- **`refused-said-done`**: no check made control refuse an in-place disable with a 4xx. The `failed`
  section used the gateway's 502, which is the lost-answer path. The mock gained `fail=refused` (a 409),
  and `failed` now checks that the refusal is said under the row, in control's words, with "Nothing
  was changed.", the row unchanged, and Try again.
- **`no-reread-after-failure`**: its check named the `refused` section, whose reread comes from the
  dialog. The in-place reread is checked by `failed` (a key deleted elsewhere), which kills it.

`secret-escape-closes` first ran without the keydown refusal in its edits, and was killed only by the
"closed by the browser" check; it now removes all three guards, and `escape-not-refused-at-key`
removes the keydown refusal alone. Both are killed by "Escape twice". Runs: 2026-12-05, in three
batches on fresh copies outside the tree, each check under the machine lock with its own vitest cache.

### Speed (keys)

**Round 7** (2026-12-05, 14:06 to 16:33 UTC, measured here, on this shared 4-core machine; 4x CPU,
Fast 4G, 20 runs a job, each job alone under the machine lock). After merging `origin/main` (`861bd22`)
into this branch, the phone's Settings shell was compared, `main` against the merged head, by the same
method as round 6. Each side was built from a scratch `git archive` the same way and measured by the
same harness (`measure-keys.cjs --phone --shell-only`). The jobs alternated, and neither side was tuned.

**The round-6 figure (95.8 against 93.9) was taken on the branch's pre-merge base and no longer
stands.**

The table gives pooled p75, median and runs over 100 ms per session, 40 runs a side. The diagnostic
builds are the merged head changed in `SettingsPage.tsx` only.

| Session | `main` | merged head (`c2bb5c0`) | keys section removed | keys chunk fetched, section not rendered | section rendered after the paint, chunk not fetched before | final (`53de647`) |
|---|---|---|---|---|---|---|
| M1, 14:06 to 14:08 | 111.0, 90.7, 13 | 106.3, 90.3, 13 | – | – | – | – |
| M2, 14:40 to 14:42 | 97.2, 82.0, 9 | **117.8, 103.1, 22** | – | – | – | – |
| M3, 15:12 to 15:14 | 104.0, 87.5, 11 | **115.5, 97.0, 18** | 104.3, 89.5, 12 | – | – | – |
| Diagnosis, 15:15 to 15:18 | 93.4, 79.0, 6 | 103.0, 89.3, 13 | – | **113.9, 89.6, 13** | 85.9, 76.1, 6 | – |
| F1, 15:21 to 15:22 | 96.0, 85.1, 9 | – | – | – | – | 80.7, 75.2, 2 |
| F2, 15:55 to 15:56 | 92.4, 79.7, 7 | – | – | – | – | 96.4, 82.5, 9 |
| F3, 16:29 to 16:30 | 100.8, 80.2, 11 | – | – | – | – | 89.9, 79.4, 7 |
| F1 to F3 pooled (120 runs a side) | 96.5, 81.2, 27 | – | – | – | – | **90.1, 78.9, 18** |

- **On the merged head the branch was slower than `main` again.**
  - Pooled over M1 to M3: 114.6 against 102.0 at p75; 95.2 against 85.4 at the median; 53 and 33 of
    120 runs over 100.
  - By job pair, the branch's median ranged from 1.4 ms quicker to 25.7 ms slower. M1 alone had the
    two sides level.
  - Both sides missed the budget in M1 and M3.
- **The cause was the keys, specifically the chunk fetch.**
  - The build with the keys section removed was level with `main` (M3), so the cost was still the
    keys.
  - The diagnosis split what the branch adds. Fetching the chunk from the page's effect, without
    rendering the section, was as slow as the branch. Rendering the section after the paint, with
    nothing fetched before, was level with `main` or quicker.
  - After a press, React runs that effect before the paint, so the fetch cost the shell's frame.
    Round 6's fix had kept it.
- **The fix** (`53de647`) leaves the fetch to the lazy section, which renders after the first paint.
  - After the fix the final branch is level with `main` or quicker: 90.1 against 96.5, pooled over F1
    to F3.
  - By job pair, the final branch's median was 11.8 ms quicker to 7.6 ms slower (F1 −7.8 and −11.8;
    F2 +1.3 and +7.6; F3 +4.5 and −9.2).
  - The reviewer's two sessions on `bab26b7` (same app) agree: 87.4 against 83.5 pooled, +4.1 ms at
    the paired median. See "The reviewer's sessions" below.
- `main` itself missed in M1, M3 and F3 (111.0, 104.0, 100.8). The phone's Settings shell is near
  100 ms on `main`, as round 6 found. That is a finding for the design system's speed work.

**Every row, final build (`53de647`; `bab26b7` has the same app)**, p75 (median, worst) in ms, by the
harness's own percentiles:

| Row | Budget | F1 (15:18 to 15:21) | F2 (15:53 to 15:55) | F3 (16:27 to 16:29) | By SR, F1 to F3 |
|---|---|---|---|---|---|
| Desktop `settingsShell` | 100 | 63.7 (56.6, 93.9) | 83.9 (61.1, 99.9) | 66.9 (60.2, 99.7) | met |
| Desktop `firstPaint` (5 rows first) | 100 | 58.3 (48.6, 113.9) | 67.3 (56.9, 99.5) | 64.5 (56.1, 86.1) | met, but reads low (below) |
| Desktop `createBusy` / `secretPaint` / `inp` | 100 / 100 / 200 | 35.1 / 7.0 / 144 | 37.8 / 7.4 / 144 | 39.5 / 6.7 / 128 | met (`secretPaint` reads low, below) |
| Phone `settingsShell`, the full job | 100 | **107.0** (88.2, 131.9) | **106.4** (87.4, 148.4) | 91.1 (84.3, 114.6) | **not met** in this author's sessions (F1 and F2 agree); met in the reviewer's two; not settled (below) |
| Phone `settingsShell`, the session's three final-build jobs (60 runs) | 100 | 89.1 (78.5), 11 over 100 | **103.9** (84.4), 17 over | 90.1 (79.8), 8 over | 94.3 pooled over 180 runs (context) |
| Phone `firstPaint` (1 row first) | 100 | 65.0 (53.6, 107.1) | 64.8 (45.5, 104.8) | 67.2 (48.6, 95.9) | met, but reads low (below) |
| Phone `createBusy` / `secretPaint` | 100 / 100 | 47.7 / 10.5 | 44.3 / 9.4 | 48.1 (worst 565.6) / 8.6 | met |
| Phone `inp` | 200 | 184 | 176 | **216** (152, 568) | met by F1 and F2; F3's miss reported |

**Session conditions.** Calibration was 369 and 464 ms in F1, 374 and 382 ms in F2, and 510 and
357 ms in F3, desktop then phone. Loads were 1.06 to 1.67 in F1, 0.12 to 0.86 in F2 and 0.02 to 1.06
in F3. Load and calibration are context only.

**Three of these readings are open, and none is hidden.**

- **The phone's Settings shell is not called met.** The two readings, and the two measurers, disagree:
  - **The full job.** F1 and F2, 35 minutes apart, both missed (107.0 and 106.4). By the session rule
    that decides it as not met in this author's sessions. F3 met it (91.1). Pooled over F1 to F3 it is
    104.2, with 18 of 60 runs over 100.
  - **The reviewer's full jobs.** They met it in both of the reviewer's sessions (82.5 and 86.6).
  - **All five full jobs pooled.** Over 100 runs it is 95.3.
  - **Pooling each session's three final-build jobs** (the full job and both shell-only jobs), it
    reads 89.1, 103.9 and 90.1, and 94.3 over 180 runs.
  - The reviewer approved on their sessions. This README records both readings and does not settle
    the row.
- **The full job read higher than the same session's shell-only jobs of the same build in F1 and F2,
  by 26 and 10 ms at p75 against their pooled figure. This is not explained.**
  - The two modes are identical up to the shell mark. Each loads `/help`, applies the throttles,
    taps Settings and stamps the frame that shows the title. They differ only after the mark.
  - They also differed in which copy was served: the tree's `app/` for the full job, a scratch copy
    for the shell-only jobs. The two copies hold the same `dist/` byte for byte (`diff -r`), the same
    config and the same `node_modules`.
  - They differed in position too: the phone full job always ran right after the desktop job.
  - **G3** (16:30 to 16:33) crossed the copy and the mode, alternated:

    | G3 job | p75 | median |
    |---|---|---|
    | Full job on the scratch copy | 94.0 and 92.6 | 79.8 pooled |
    | Shell-only job on the tree | 87.7 and 80.8 | 79.1 pooled |

    The modes differ by 6 ms at p75 and 1 ms at the median, much less than F1's or F2's gap. F3
    likewise had its full job at 91.1 against shell-only jobs of 92.9 and 84.0.
  - So in this measurement neither the copy nor the mode accounts for F1's and F2's 107. What is left
    is the job's position after the desktop job, or chance; neither was tested further.
  - `main` cannot run the full job: it has no keys list for the run to wait for. So the gap cannot be
    compared with a `main` full-to-shell gap.
- **Phone `inp` missed in F3 (216).** F1 and F2 met it (184 and 176), as did both of the reviewer's
  sessions (176 and 152). Pooled over F1 to F3 it is 184, and over all five sessions 176. In F3,
  6 of 20 runs were over 200, one of them a 568 ms stall in which `createBusy` also took 565.6 ms.
- **`secretPaint` and `firstPaint` read low: the reference point shifted, which is not a gain**
  (agreed with the reviewer, design review r6, m-r6-3).
  - The harness stamps a keys answer as arrived when its own `res.clone().text()` resolves.
  - After the merge of `main` that stamp comes later than before. Against the browser's
    `responseEnd` it comes 20 to 27 ms later for the list and 42 to 55 ms later for the create, where
    `09cf542` gave 6 to 11 ms. The likely cause is `main`'s query scheduler (`queueMicrotask`), which
    the reviewer inferred but did not profile.
  - The reviewer measured from `responseEnd`. On `bab26b7`, `secretPaint` is 62.1 and 57.7 (desktop)
    and 52.0 and 57.8 (phone), against 57.5, 52.2, 55.4 and 57.7 on `09cf542`. That is unchanged
    within the spread.
  - `firstPaint` from `responseEnd` is 73.1 and 88.0 (desktop) and 67.7 and 82.8 (phone): met, and
    these are the figures to quote. The harness's 58 to 67 above are 15 to 20 ms low.
  - `createShown` (the press on Create key to the secret on screen) is unchanged: 260.0 to 287.8 at p75 in F1 to F3,
    and 257 to 264 in the reviewer's sessions.
  - The harness should take arrival from Resource Timing before the next speed claim (m-r6-3, open).
- A side note on the logs: the round-7 session scripts printed `exit $?` after a `$(date)`, so their
  "exit 0" reports the date's status, not the job's. Every result file from M1 to F3 was checked to
  hold its 20 runs, and G3's script records the job's own status.

**The reviewer's sessions** (design review r6, measured here by the reviewer on `bab26b7`, with their
own `git archive` builds of `bab26b7` and `main` `5bf8146`; S1 15:30 to 15:34, S2 16:03 to 16:07 UTC).
Every row was met in both:

| Row | S1 | S2 |
|---|---|---|
| Desktop `settingsShell` / `firstPaint` / `inp` | 63.6 / 53.4 / 136 | 71.5 / 65.8 / 144 |
| Phone `settingsShell` (full job) / `firstPaint` / `inp` | 82.5 / 58.6 / 176 | 86.6 / 47.1 / 152 |
| Phone shell-only, `main` against `bab26b7` (40 runs a side) | 86.4 against 85.0 | 79.6 against 88.0 |

`createBusy` was 31.5 to 47.5 ms in both sessions, and `secretPaint` and `firstPaint` read low, as
above. The raw files are in the reviewer's scratch copy, `keys-rev-r6-1796484605/`, and are not
committed.

**Round 6** (2026-12-05, 11:19 to 12:59 UTC). Two changes to the build, then three sessions on the final
build (the third for the phone, as the session rule asks when two disagree) (`308a65d`, the same bundle hash before each job), every row, each job under the machine lock
alone, 20 runs per job, 4x CPU, Fast 4G.

1. **The list's first frame holds the rows the window shows** (`rowsInWindow`, `src/keys/model.ts`):
   as many as fit between the keys region's top and the window's bottom, counted at a row's least
   height (32 px wide, 96 px folded), at least one, at most eight. On an 800 px phone the keys start
   below the window, so the first frame holds one row; at 1440 x 900 it holds five. The rest follow
   in the next frame; the final list is unchanged (e2e `firstframe`, `list`). `measure-keys.cjs` reads
   the count from the table (`data-first-rows`) instead of assuming eight.
2. **The keys section renders after Settings' first paint** (`SettingsPage.tsx`), found by the
   counterfactual below.

**The Settings shell on the phone, main against this branch (counterfactual).** `origin/main`
(`c404c13`, 91 commits ahead of this branch's base `39468db`) and this branch were each built from a scratch `git archive` the same way, and measured
by the same harness (`measure-keys.cjs --phone --shell-only`: the press on Settings to the frame
with its title; 20 runs a job), alternated in one window, neither side tuned. p75 (median), ms:

| Session | main | branch before the fix (`e74d8e5`) | branch, keys section removed | branch, keys a frame later (first try) | final branch (`308a65d`) |
|---|---|---|---|---|---|
| A, 11:24 to 11:27 | 82.9 (69.2), 91.9 (76.2) | 95.9 (79.6), 106.9 (89.2) | – | – | – |
| Diagnosis, 11:39 to 11:43 | 75.0 (68.2), 87.6 (75.8) | 83.7 (77.7), 98.4 (92.9) | 79.1 (71.3), 86.8 (78.0) | 117.2 (98.2), 112.7 (92.5) | – |
| Check, 11:44 to 11:46 (load 1.9 to 2.75) | 114.0 (93.7) | 105.5 (86.5) | – | – | 111.3 (90.5) |
| S1, 11:50 to 11:55 | 89.6 (75.3), 105.3 (100.5) | 115.9 (93.9), 111.7 (88.3) | – | – | 96.6 (85.3), 110.8 (90.1) |
| S2, 12:28 to 12:35 | 85.1 (74.4), 89.1 (84.0) | 116.2 (105.6), 101.5 (86.6) | – | – | 95.5 (84.9), 93.9 (87.6) |
| S3, 12:57 to 12:59 | 85.0 (76.4), 86.6 (80.0) | – | – | – | 85.5 (76.7), 80.8 (75.5) |

Each session's two jobs a side pooled (40 runs; p75, median, runs over 100):

| Session | main | branch before the fix | final branch |
|---|---|---|---|
| A | 89.9, 73.9, 2 | 98.6, 86.1, 10 | – |
| S1 | **103.0**, 89.1, 14 | 114.1, 93.8, 16 | **106.0**, 89.8, 11 |
| S2 | 88.2, 81.0, 5 | 111.0, 96.0, 17 | 95.5, 86.5, 9 |
| S3 | 86.6, 77.3, 6 | – | 83.2, 76.8, 4 |
| S1 to S3 (120 runs a side; 80 before the fix) | 93.9, 80.3, 25 | 113.9, 94.6, 33 | 95.8, 83.0, 24 |

- **Before the fix the branch was slower than main** in every job pair of A and the diagnosis (by
  8.7 to 15.0 ms at p75), and again in S1 and S2 (pooled by 11.1 and 22.8 ms), while the branch
  without its keys section was within a few ms of main. The branch's only other changes on that path
  are a comment (`ErrorBoundary.tsx`) and a type field (`session.tsx`); main's 91 newer commits are the
  same on both sides of the keys-removed check.
  So the cost was the keys section: `SettingsPage` rendered the lazy section, which suspended, in
  the page's own render. **The fix** renders it from a task queued by the first frame callback, after
  that frame's paint, and fetches its chunk at once. The first try set the flag in the frame callback
  itself, which runs before the paint, and was slower (117.2 and 112.7); it was not kept.
- **After the fix the branch is level with main** within the spread of either side's own jobs: pooled
  over S1 to S3, 95.8 against 93.9 at p75 (83.0 against 80.3 at the median; 24 and 25 of 120 runs over
  100). Per session the final branch was 3.0 and 7.3 ms behind main (S1, S2) and 3.4 ms ahead (S3);
  main's own two jobs differ by up to 15.7 ms (S1). No further cause was looked for.
- **Main misses the budget too**: pooled 103.0 in S1 (one job 105.3), 114.0 in the check at a load
  over 2, and 25 of its 120 runs over 100 in S1 to S3. The phone's Settings shell is near 100 ms on
  main itself; that is pre-existing, a finding for the design system's speed work, not for this change.
- Load and calibration are context (SR); the check row ran at a load of 1.9 to 2.75 from other work
  on the machine and is shown, not used.

**Every row, final build** (p75, median and worst, ms):

| Row | Budget | S1 (11:47 to 11:50) | S2 (12:25 to 12:28) | S3, phone (12:56) | By SR |
|---|---|---|---|---|---|
| Desktop `settingsShell` | 100 | 91.0 (74.0, 124.3) | 66.0 (61.4, 118.2) | – | met |
| Desktop `firstPaint` (five rows in the first frame) | 100 | 74.8 (70.2, 101.6) | 72.4 (66.8, 121.4) | – | met |
| Desktop `createBusy` / `secretPaint` / `inp` | 100 / 100 / 200 | 37.1 / 52.7 / 136 | 32.2 / 45.5 / 120 | – | met |
| Phone `settingsShell` | 100 | **106.3** (91.1, 120.0) | 81.1 (73.3, 104.5) | 86.8 (83.0, 124.5) | **met, pooled 91.5** (60 runs, 12 over 100) |
| Phone `firstPaint` (one row in the first frame) | 100 | 70.0 (60.6, 115.6) | 63.9 (56.8, 88.7) | 62.4 (58.0, 97.9) | met |
| Phone `createBusy` / `secretPaint` / `inp` | 100 / 100 / 200 | 42.5 / 57.8 / 184 | 40.7 / 44.5 / 144 | 43.5 / 46.8 / 176 | met |
| `listPaint` (context) | – | desktop 160.7, phone 204.7 | desktop 163.9, phone 173.6 | phone 164.9 | context |

Calibration 347 and 338 ms (S1), 340 and 320 (S2), 361 (S3); loads 1.34 to 1.79 (S1), 1.56 to 2.3
(S2), 1.6 to 1.99 (S3). S1 and S2 disagreed on the phone's `settingsShell`, so S3 ran 31 minutes
after S2 and the three are pooled (SR). Session A, on the build before the shell fix (`e74d8e5`,
11:19 to 11:22), read: desktop `settingsShell` 79.1, `firstPaint` 74.5; phone `settingsShell` 100.6,
`firstPaint` 56.5; every other row met. `e2e/measurements/keys-*.json` hold S2; every session's files
are in the round's scratch record only.

**Every row is met by the session rule on the final build.** The phone's `settingsShell` is met
pooled, with a margin of 8.5 ms, and one session of three missed; main misses it as often.

**Round 5** (after the fourth reviews, 2026-12-05): the first frame of the list now draws 8 rows at
every width (it drew 20 on desktop), the rest in the next frame (design review r4, R4-B1). Then, by
the session rule (`chart-speed/third-review.md`, SR), sessions on that one build (the same bundle,
checked by its hash before each), each job under the machine lock alone, 20 runs per layout,
`node e2e/measure-keys.cjs [--phone] --runs 20`: session 1 at 09:43 to 09:46 UTC, session 2 at
10:23 to 10:28 (37 minutes after session 1 ended), and, because sessions 1 and 2 disagreed on the
phone's `firstPaint`, a phone-only session 3 at 10:58 to 11:00 UTC (30 minutes after session 2 ended), pooled with them (SR). Values are the
75th percentile (median, worst), in ms, measured here:

| Row | Budget | Session 1 | Session 2 | Session 3 | By SR |
|---|---|---|---|---|---|
| Desktop `settingsShell` | 100 | 73.8 (66.2, 92.9) | 84.8 (66.5, 103.7) | – | met |
| **Desktop `firstPaint`** (R4-B1) | 100 | **86.2** (67.6, 112.1) | **81.6** (68.4, 95.1) | – | **met** |
| Desktop `createBusy` / `secretPaint` / `inp` | 100 / 100 / 200 | 36.9 / 44.4 / 112 | 32.0 / 43.4 / 112 | – | met |
| **Phone `settingsShell`** | 100 | **101.4** (82.8, 131.9) | **110.8** (84.9, 139.9) | 112.1 (86.5, 130.3); pooled 60 runs: 110.8 | **not met**: both sessions over |
| Phone `firstPaint` | 100 | 75.9 (69.7, 118.6) | **109.0** (87.7, 153.2) | 107.5 (85.2, 140.9); pooled 60 runs: **102.1** (75.6, 153.2) | **not met**: pooled over 100 |
| Phone `createBusy` / `secretPaint` / `inp` | 100 / 100 / 200 | 47.1 / 52.9 / 184 | 53.0 / 61.2 / 200 | 50.6 / 59.6 / **208** (pooled `inp` 200) | met |
| `listPaint` (context) | – | desktop 160.3, phone 164.2 | desktop 162.5, phone 221.5 | phone 250.8 | context |

Calibration 332 and 321 ms (session 1), 334 and 328 ms (session 2), 346 ms (session 3); the 1-minute
load stayed under the 4 cores (session 1: 1.12 to 1.51; session 2: desktop 0.95 to 1.09, phone 1.43
to 2.08; session 3: 0.99 to 1.50). By SR, load and calibration are context and excuse no row.

- **R4-B1 is met**: desktop `firstPaint` is at or under 100 ms in both sessions.
- **Phone `settingsShell` is not met** in either session, by 1.4 and 10.8 ms at the 75th percentile.
  It is the press on "Settings" to the frame with the page's title, before the keys chunk or the
  list. A probe of 10 runs (session 1's build) put the press-to-click at 0 ms, the click to the title
  in the document at 55.8 ms median (63.4 p75), and the document to the frame at 22.2 ms (24.1).
  A CPU profile was mostly the browser's own time ("(program)"); the app's JavaScript self time was
  small. No fix was found in this round, and the build was not changed after session 1, so that both
  sessions measure one build. It is not a regression of this change: round 4's counterfactual measured
  round 2's build at 111.1 ms on this row. **Open.** No spinner or skeleton was added.
- The phone's `firstPaint` is **not met** by SR either: session 1 met it (75.9) and session 2 did not (109.0), so a third
  session was run and the three pooled: 102.1 ms at the 75th percentile, over by 2.1. The phone
  already drew 8 rows in its first frame in rounds 2 to 4, so this round's change did not touch it;
  round 4 measured it at 89.1 (author) and 85.9 (reviewer). `listDom` tracks it within a few ms, so
  the time is React's render and commit of 8 folded rows on a 4x-slowed CPU. Fewer rows (as many as
  a 400 px window shows, about 4) is the next step; not done in this round's time box, since it
  would change the build again. **Open.** Session 3 also put the phone's `inp` at 208 (sessions 1
  and 2: 184 and 200, met; pooled 200, met). The measurement files hold session 2 (desktop) and
  session 3 (phone); sessions 1 to 3 are kept in the scratch record, not in the tree.

**Round 4** (after the third reviews, 2026-12-05 08:40 to 09:00 UTC): every row run again once on
this round's build, desktop and phone, 20 runs each, as the design review's m-r3-2 asked. The machine
was slower than in round 2: its calibration task took 387 and 342 ms against 302 ms (round 2,
desktop), although the 1-minute load stayed low (desktop 0.27 to 0.75, phone 0.63 to 0.87). Two
rows were **not met** at the 75th percentile. To tell the code from the machine, round 2's build
(`bc90905`, from a scratch `git archive`, same script) was measured right after, under the same
conditions (counterfactual). Values are the 75th percentile (median, worst), in ms:

| Row | Budget | Desktop, round 4 | Desktop, round-2 build now | Phone, round 4 | Phone, round-2 build now |
|---|---|---|---|---|---|
| `settingsShell` | 100 | 74.5 (65.6, 97.7) met | 93.1 (75.5, 116.7) met | **102.8** (86.1, 140.0) **not met** | **111.1** (83.8, 129.5) not met |
| `firstPaint` | 100 | **108.4** (91.9, 172.2) **not met** | **137.1** (103.1, 184.1) not met | 89.1 (69.2, 150.9) met | **105.1** (82.3, 149.3) not met |
| `listPaint` | context | 191.1 | 230.6 | 173.5 | 229.6 |
| `createBusy` | 100 | 29.9 met | 38.7 met | 44.5 met | 47.4 met |
| `secretPaint` | 100 | 44.2 met | 49.6 met | 67.4 met | 62.2 met |
| `inp` | 200 | 104 met | 128 met | 144 met | **208** not met |

Round 4's build is as fast as round 2's or faster on every budget row but the phone's `secretPaint`,
so rounds 3 and 4 did not slow the keys view: the misses are the machine's state at the time. They are
still misses, measured here, and the round-2 table below met them only on a faster machine state. The
desktop `firstPaint` was the thinnest margin (82.4 in round 2). **Open:** fewer rows in the desktop
first frame (as was done for the phone in round 2), or a rerun on a quiet machine to settle whether
the budget is met. Not done in this round's time-box. The measurement files hold round 4's runs.

Round 2:

Measured here: this shared 4-core machine, Chromium headless shell, 4x CPU slowdown, Fast 4G
(165 ms), the built app on the mock with 52 keys, `node e2e/measure-keys.cjs [--phone] --runs 20`.
Round 2 (after both reviews, 2026-12-05) re-measured every row, because the rows, the menu and the
dialogs all changed. The 1-minute load at each run's start and end is in
`e2e/measurements/keys-desktop.json` and `keys-phone.json`. It stayed under the 4 cores
(desktop 1.25 to 1.50; phone 0.86 to 1.20), so every row is judged. Values are the 75th percentile
(median, worst), in ms:

| Row | Budget | Desktop 1440 | Phone 400, touch | State |
|---|---|---|---|---|
| Settings pressed in the navigation -> its page drawn (`settingsShell`) | 100 | 58.8 (55.7, 85.4) | 83.6 (75.2, 107.1) | met |
| The list's answer arrived -> its first screen of rows drawn (`firstPaint`) | 100 | 82.4 (74.4, 100.7) | 72.7 (66.7, 93.8) | met (desktop with 20 rows; phone with 8, after the fix below) |
| The list's answer arrived -> all 52 rows drawn (`listPaint`, the next frame) | context | 140.7 (124.7, 177.3) | 162.8 (145.2, 188.5) | context |
| Settings pressed -> all rows drawn (`settingsList`: the chunk, one round trip) | context | 660.3 (649.5, 696.9) | 703.3 (678.0, 731.9) | context |
| Create key pressed -> busy (`createBusy`) | 100 | 27.6 (25.4, 43.9) | 39.8 (36.0, 46.3) | met |
| Create key pressed -> the secret shown (`createShown`: one round trip) | context | 241.2 (233.4, 244.8) | 252.7 (248.0, 260.1) | context |
| The create's answer arrived -> the secret drawn (`secretPaint`) | 100 | 34.6 (32.1, 44.0) | 40.4 (36.8, 47.9) | met |
| Interaction to next paint, worst per run (`inp`) | 200 | 88 (88, 112) | 136 (128, 232) | met |

**Tuning, including what did not help enough.**
- **Round 1.** The first build drew every row's menu, hidden, and set the clock in an effect (a second
  render): 52 rows painted 124 to 126 ms after their answer (desktop, two runs). Writing a menu only
  while it is open, and taking the clock from the answer's time, gave 97 to 111 ms (three runs). The
  first 20 rows were then drawn in the answer's first frame and the rest in the next.
- **Round 2, first measurement.** The rows now carry scopes in words, last data use, the note rows,
  and a popover menu. Desktop met every budget (above). On the phone, `firstPaint` was **not met**:
  104.7 (85.9, 141.2) at the 75th percentile, against 94.5 in round 1. The first eleven runs had loads
  of 0.89 to 0.96, so the machine was not the cause. The other phone rows met their budgets:
  `settingsShell` 82.2, `createBusy` 40.2, `secretPaint` 41.8, `inp` 136 (that run is kept in the
  scratch record, not in the tree).
- **Round 2, the fix.** Twenty folded rows (each about 170 px tall at 400 px) are four screens, not
  one. The first frame now holds 8 rows when the window is narrower than 1200 px, where the table
  folds, and 20 otherwise. The desktop rows are unchanged by this, and were not measured again. The
  first measurement after the fix still read 159.7 ms: `measure-keys.cjs` marked the first screen at 20
  rows, so on the phone it waited for the second frame. The script now waits for the app's own count
  (8 under 1200 px). The phone column above is the run after both changes; every row is met.

### The serving fingerprint

`servingFingerprint` (`deploy/lib/app.mjs`) of this branch, as `deploy/test/app.test.mjs` computes it
(the gateway's code, the assets configuration, `serve.json`'s headers and document headers, wrangler's
version): `90565874546a75b90dedb05457525cc82faaec6e94765fa280dd3d8c9d228f05`, the value recorded for
stage s16 in `../deploy/records/app-stage-evidence.json`. `app/serve.json` and `deploy/gateway/src`
are unchanged (D83 was built so that the gateway would not change), so that evidence stays valid.

### Mock and real: the key routes

`e2e/contract.cjs`, `keyCases`: the owner key and a read-only key on each side (the stack's own keys
differ from the mock's, so a list is compared by its shape and by the owner key's row); 41 requests:
the list, a page of one, `limit=0`, a cursor never issued, a key without admin (403), no key (401), a
tenant in the query and in the body (400), PUT (405), a key nobody has (404); create, and create
refused for a taken name, an unknown scope, no scopes, no name, 81 characters, a reserved name, an
expiry in the past, an unknown kind, an unknown field, a form body (415), broken JSON, a key without
admin; one key, disable, enable, rotate with an overlap under 60 s, over 7 days, of 1 h and none;
rotate the last admin key with no overlap and with 3599 s, make an admin key that expires in 30
minutes and rotate the last admin key again with 60 s (all 409: it does not count, D84), delete it;
disable and delete of the last admin key (409); delete with the name mistyped and with none (422);
delete; the deleted key (404). Rotating an expired key (409 `key-expired`) is not among them: control
refuses an expiry under 5 minutes, so the real stack cannot have one in a contract run; control's own
test sets one in SQL, and the mock's is checked by e2e `rotate`. Statuses, `Content-Type`, `WWW-Authenticate`, `Allow`, `Retry-After`,
`Cache-Control` and the bodies, whole for problems and for key views but for what each side mints (ids,
the public part, the secret, times), are equal on all 36. Found on the way: the owner key's
`createdBy` (the mock's own keys were made "by viz"; bootstrap's owner key is made by the first admin
key) and the problem `type` of control's other routes (`vis.bitcru.sh` in the mock, `viz.bitcru.sh` in
control since D75, which failed twelve dashboards cases); both fixed in the mock.

### Known risks (keys)

- **The phone's Settings shell has a thin margin** (design review r5, m-r5-3; measured here).
  - On `09cf542` the reviewer's two sessions met it pooled (89.6 and 95.5), with the branch 6.9 and
    9.0 ms above `main` at the median in alternated jobs.
  - After the first merge of `main`, round 7 found the branch slower again (114.6 against 102.0
    pooled) and removed the cause, the chunk fetched before the paint (`53de647`).
  - After the fix the shell-only jobs are level with `main` or quicker: 90.1 against 96.5 pooled over
    F1 to F3. The reviewer's r6 sessions on `bab26b7` read 87.4 against 83.5 (+4.1 ms at the paired
    median).
  - But the full keys job missed in two of this author's three sessions (107.0, 106.4, then 91.1).
    The reviewer's full jobs met in both of theirs (82.5, 86.6). The row is not settled; see "Speed
    (keys)", round 7.
  - `main` itself is near 100 ms and misses in some sessions (four of this author's nine since round 6).
  - Any change on the Settings path should be measured against `main` the same way.
- **Open: the column heads shift sideways by a few pixels when the rest of the rows arrive** (design
  review r5, m-r5-1; kept open by review r6). The first frame holds only the rows the window shows,
  and the table's columns are fit to its content, so they re-fit when the other rows are drawn: a
  layout-shift entry of 0.0025 after a navigation (input excludes it) and 0.0016 per reload at
  1440 px. **The fix is to give the columns fixed widths and add the length tokens they need** to
  `tokens.json`, in the same pull request as the change (AGENTS.md, "Design changes", rule 8). Round 7
  recorded this as blocked on the tokens; review r6 did not accept that, since a needed token is
  added, not avoided. Not fixed in this pull request; it does not block the merge.
- **Open follow-ups from design review r6** (none blocks the merge; the UI is not changed for them in
  this pull request):
  - **m-r6-1** (words). On a key whose create KV refused, the row's state says "Enabled … Its secret
    was not confirmed saved: rotate it to get a new one", while the failure note under it says the key
    "cannot be used … Delete it and make another". Rotate is the wrong advice for a key whose secret
    was never shown. Fix: while the tab knows the key is refused, drop the "not confirmed saved" clause
    from that row's state and point to the note. The note also says "made" twice ("Made by this tab
    at hh:mm. “name” was made, but …").
  - **m-r6-2** (detail). At 400 px that note wraps to about nine lines and its mark is centred on
    them, about 81 px below the first line. The dialog's notice and the floor banner put the mark on
    the first line (m-r4-1); the note should match.
  - **m-r6-3** (the harness). `measure-keys.cjs` stamps a keys answer as arrived when its own
    `res.clone().text()` resolves. Since the merge of `main` (`5bf8146`'s query scheduler, inferred, not
    profiled) that stamp comes 20 to 55 ms after the browser's `responseEnd`, so `firstPaint` and
    `secretPaint` read low. Fix: take arrival from Resource Timing `responseEnd` (or CDP
    `Network.loadingFinished`) before the next speed claim. "Speed (keys)", round 7, gives the
    reviewer's `responseEnd` figures.
- An admin key lives in a browser tab (`sessionStorage`, the tab's life, D79). The owner key (D83)
  can read metrics and manage keys. The daily-key offer makes a narrower key and switches the tab to
  it, so the owner key can then be kept offline; nothing makes anyone do so.
- A secret left on screen can still be lost by closing the browser after its question is answered, or
  by the browser being killed. The row then says its secret was not confirmed saved (in that tab only:
  the mark is the tab's `sessionStorage`); rotate or delete the key.
- A tenant whose admin keys nobody holds has no way back from the app or control (D84 makes that
  harder to reach; `deploy/README.md`, "Known risks").
- The secret is in the page's memory while its dialog is open, and in the clipboard if copied; the
  page cannot clear a clipboard.
- Revocation reaches edge within about a minute (control/README.md, "How long a revoked key keeps
  working"); the delete dialog says "up to a minute".
- The unsaved marks that keep an admin key from counting as another admin (N-4) live in one tab. Another
  tab, another person, or this tab after it closes counts that key as control does.
- Two rotations of one key within the first one's overlap shorten the first new secret to the second's
  overlap (review d83-keys-r2, N-7, not changed); the row's note names only this tab's rotation.
- Switching the tab to its own rotated key asks again for 10 s on a refusal; a longer lag is said as a
  delay, and is not measured (the mock has no KV lag).

## The third design review: dashboards and monitors (2026-11-28)

The fourth review's fixes (D-B3, M-B2, M-B1, D-M3 and minors) are in "The fourth design review:
fixes", at the end of this file; where they change what is said here, that section says so.

The re-review (`../design-system/reviews/app-v9/rereview.md`, parts 2 and 3) rejected the
dashboards and monitors views: two speed blockers (D-B2, M-B1), one agent-content blocker
(D-B1), four majors (D-M1, D-M2, M-M1, M-M2) and seventeen minors (d1 to d9, o1 to o8). This
section is what was changed, the check that fails without each change and the mutant that showed
it, the speed before and after, and what is left. The dispositions for the reviewer are in
`../design-system/reviews/app-dashboards/PR.md` and `../design-system/reviews/app-monitors/PR.md`
("Third design review"). **Not edited, because another builder is changing them for B1:**
`src/charts/`, `src/explore/`, `design-system/project/components/Chart/`; what the fixes need of
the chart is under "Needed from the chart (third review)".

### What was changed

| Finding | Fix | Where | Check that fails without it |
|---|---|---|---|
| **D-B1** a dashboard an agent wrote read as a person's | While the dashboard's current revision is an agent's (control's `lastChangedBy.kind` is `agent`: no person has saved over it), every word of the spec is marked where it is read, by the system's rule for agent text (README, Words; Claim). **The pattern:** the page head's title and intent are inside the agent's rule (`vz-agent`, the `stroke` rule in `ink-muted` that nothing else uses), headed by Claim's provenance line (`vz-claim-by`): "Agent's dashboard, written by incident-agent" and `vz-status` "Not verified" with the unknown dash. Each panel title takes the rule (`vz-panel-title vz-agent`); each explanation takes it and reads "Agent: … Not verified." (the shorter-text form, as Banner and Timeline use it); a stat's thresholds are a line of their own, "Agent's thresholds: above 2% (warning) and above 5% (critical). Not verified.", ruled; a text note an agent wrote is ruled with Claim's provenance line "Agent's note" and "Not verified"; the list's Intent cell reads "Agent: … Not verified." inside the rule; the text forms say "Agent:" and "Not verified" on the same sentences. The status words ("Within its thresholds") stay the app's: they are measured; what they are measured against is said to be the agent's. Nothing can be confirmed here (the app writes nothing): a person's next revision lifts the marking | `DashboardsPage.tsx`, `DashboardsListPage.tsx` (`agentOf`, `AgentBy`), `PanelView.tsx`, `textForm.ts` | `dashboards.cjs` `[agent]` (5 checks: the list cell, the head, titles and explanations, the thresholds, and none of it on a person's dashboard) |
| **D-M1** the heatmap, the text note and the dashboard's Text were the model's raw Markdown digest | The model's **structured** digest (`digestPanel`, `../dashboard/src/digest.ts`: per series its value, last, lowest, highest, trend, gaps, state) is written by the app as people-facing text; the Markdown (`renderDigest`) is used for one thing, "Copy the digest for an agent", which says that is what it copies. A heatmap shows its buckets as the system's table ("At most" with each bound in its own unit, then Last, Lowest, Highest with the unit once in the head; shortest first; no outlier notes, no capitals). A text note's Markdown is rendered (`Note.tsx`: headings, paragraphs, lists, strong words as weight, code, links; never HTML). Each panel's "Text form" is sentences (`vz-text-form`) in the page's units and time format, **every** series (36 for the route panel), with the description, the thresholds and the table's rows. The dashboard's Text is every panel's text form in page order, under its title, wrapped at the measure, with "Revision 1, changed by Dana." and the page's range words; no `pre`, no sideways scroll at 400 px | `textForm.ts` (new), `Note.tsx` (new), `PanelView.tsx` (`NotDrawn`, `Sentences`), `DashboardsPage.tsx` (`DashboardText`) | `dashboards.cjs` `[text]` (6 checks); `Note.test.ts` |
| **D-M2** one service had a different colour in each panel | A dashboard-wide colour map by series identity (`colours.ts`): the label set without `__name__`, in groups of the same label names; the first time a panel is drawn in the tab, each series takes the slot its identity has on the dashboard, a new identity the group's next free slot (largest first), the rest Other. The panel's chart is handed that map before it first draws, and keeps its own rules from then on. **A proposal for the system's owner** (decision below) | `colours.ts` (new), `PanelView.tsx` (`ChartBody` seeds it) | `dashboards.cjs` `[colour]`; `colours.test.ts` (4 tests, against the chart's own `assignSeries`) |
| **D-B2** the slowest of twelve panels painted 144 to 197 ms after its answer; all panels waiting 127 to 165 ms after the press | Profiled first ("Speed (third review)"). Three changes, nothing a person sees changes (the third, the document's first number format made when the page is idle, is shared with M-B1): (1) a chart is drawn in the task its answer arrives only when its panel is on screen; the others when the page is idle, one per idle period, those within a screen of the window first, and any panel at once when it comes on screen; until then it is its reserved place (`vz-chart` with the reserved height it draws), so the last chart on screen of a burst of six answers no longer waits for the charts nobody can see; (2) the press on a range or a variable marks every panel waiting with "Showing …, the previous range" in its own task (`DashboardStore.expect`), and in a task after that frame is drawn the requests are sent (from the range pressed) and then the address changes; the page's own load for the new address is the same load and sends nothing again (`loadKey`) | `PanelView.tsx` (`DeferredChart`, `usePlace`, `whenIdle`), `store.ts` (`expect`, `load`'s key), `DashboardsPage.tsx` (`askFor`, `afterFrame`), `src/main.tsx` (the first number format) | `dashboards.cjs` `[speed]` (2 checks: an off-screen chart is not drawn in the task its answer arrives, and lands at its reserved height; the press's own task marks all twelve panels) |
| **M-B1** opening a monitor 117 / 146 ms; its chart painted 143 / 122 ms after its answer | Profiled first. The press on a monitor in the list shows its page from the list's row in the press's own task (`MonitorsPage`'s `opening`), the same element the address then names, so nothing is asked or drawn twice; the chart's section is memoised and its spec depends on the condition's values, not the condition object that every read made anew (each read drew the chart again); the document's first number format, 63 ms of the chart's paint in the profile, is made when the page is first idle (`src/main.tsx`) | `MonitorsPage.tsx`, `MonitorsListPage.tsx`, `MonitorPage.tsx` (`MonitorChart`), `src/main.tsx` | `monitors.cjs` `[speed]` (the press's own task shows the monitor's name and state line, the list gone); the timings ("Speed (third review)"). The chart's memoisation is held by no check (it changes no picture) |
| **M-M1** a late Undo showed an ISO time and advised an action the app lacks | Said once, in the app's words and times: "Undo had closed at 10:26, so the silence stays until 11:25. Ending a silence early is not in this app yet. (The API answered undo_expired, HTTP 410.)"; the help line about the window is not said again under it | `MonitorPage.tsx` | `monitors.cjs` `[undo] Undo after the API's window…` |
| **M-M2** a monitor's value, threshold and axis had no unit | `monitorUnit` (`src/monitors/model.ts`): the condition's unit; else the unit its message template formats `$value` in (`humanizePercentage` a share, `humanizeDuration` seconds, `humanize1024` bytes); else a share when the query divides part of one metric by all of it; else Explore's "Automatic" guess (`inferUnit`). The list's Value and Threshold, the page's alerts, threshold, history, text form, the chart's axis, legend and threshold label all use it: "8.4%", "> 2% for 5 min", "> 2% threshold" | `model.ts` (`monitorUnit`, `isShare`, `unitValue`, `valueWords`, `thresholdWords`), `MonitorPage.tsx`, `MonitorsListPage.tsx` | `monitors.cjs` `[unit]` and the list and page checks; `model.test.ts` |

Minors:

| # | Disposition | Check |
|---|---|---|
| d1 | Fixed: a stat's thresholds are a line under its figures, from the spec, in its unit: "Thresholds: above 2% (warning) and above 5% (critical)." (a threshold's own `label` when the spec gives one) | `[d1]` |
| d2 | **Follow-up.** The figures of a row of stats sit at different heights when explanations differ in length. The fix is a row-wide alignment (a subgrid, or the explanation under the figure); it changes the Panel's anatomy, so it is the system's (Panel) | none |
| d3 | Fixed: "Showing 18 Nov 09:30 to 12:30, the previous range"; the reserved meta holds the same words at their length, so the head does not move | `[d3]` |
| d4 | **Follow-up, the system's:** `vz-details > summary` sets `display: inline-flex`, which hides the disclosure marker. App CSS must not restyle a component | none |
| d5 | Fixed: the app's sentence no longer repeats "Nothing was changed" after the API's (dashboards list, monitors list and monitor error) | `[d5]`, `the list cannot be read…` |
| d6 | Fixed: the first run is a sentence | `[d6]` |
| d7 | Fixed: one sentence, "Nothing matched this panel's query from 18 Nov 09:30 to 12:30."; what nothing means is the panel's own explanation above it | `a query that matches nothing…` |
| d8 | Fixed: "Show 4 more" / "Show the first 8" under a table the spec cuts; the caption counts what is shown; 44 px with a finger | `[d8]`, the 400 and 1500 px touch checks |
| d9 | Fixed: no placeholder | `[d9]` |
| o1 | Fixed: "> 2% for 5 min" (list, text form); on the page "> 2%" beside "For 5 min" | the list and page checks |
| o2 | Fixed: "Message, as sent at 09:47" (the template filled with the value it fired at, `renderMessage`) and "Message template" (the template); a template the app cannot fill is labelled a template. **Replaced after pull request #15's review**: the app's filling was not what the ruler sent; the row is now the ruler's own rendering ("Pull request #15 review: the message row", at the end) | the page check, `model.test.ts` |
| o3 | Fixed: "Cannot be evaluated" has the unknown dash (Status), not the critical square | `[o3]` |
| o4 | **Follow-up, the system's (Notice):** the mark centred on a long notice, and "Dismiss" beside or under the text by its length | none |
| o5 | Fixed: "Last changed by key:lee at 25 Nov 10:25", "Created by …", alerts "Nobody yet"; the API's words as a sentence (a capital, a full stop) where they stand alone | the page and list-error checks |
| o6 | Fixed: the query wraps (`is-prose`); nothing is behind a sideways scroll | `[o6]` |
| o7 | Fixed: the first run is a sentence | `[o7]` |
| o8 | Fixed in the mock: an alert's value is its query's at the last evaluation, from the mock's own series; the state is still fixed at start (below) | `[o8]` |

### Decisions (third review), for `design/DECISIONS.md` and the system's owner

| Decision | Alternatives | Why | Would change if |
|---|---|---|---|
| **Proposal to the design system's owner (D73's colour assignment): a dashboard owns one colour map by series identity**, and each panel's view map starts from it. Identity is the label set without `__name__`; series compete for the eight slots only within a group of the same label names (a service, a pod, a route); the eight colours plus Other and "what a person sees wins" are unchanged inside each panel | Per panel, as the Chart README has it ("A view owns a map"); one map for the whole page whatever the labels (pods and services would share eight slots); a fixed colour per value by hash (two series of one panel could collide) | A person reads a dashboard "panel by panel" and carries "blue is catalog" from one panel to the next; colour must follow the entity. Within the rules: a panel still colours its eight largest at load unless the dashboard already gave a slot to the identity, and "Colour the eight largest" stays a per-panel choice | The owner decides a stored map per panel (the README's "A dashboard panel stores its map with the panel") is how this is meant to be solved; or panels of one dashboard should not share colours |
| The dashboard map gives slots in the order panels are **drawn** in the tab (largest first in each), kept for the tab's session | Order by the dashboard's reading order; by name | Deterministic orders need every panel's data first, which would hold the first panel's paint | A stored map exists (the system's rule) |
| An agent's dashboard is marked while its last change is an agent's | Mark by revision history (who wrote each field) | The API gives the last changer only; a person's save is the confirmation the system's rule asks for | Control records who wrote each part, or adds a "verified by" |
| Charts off screen wait for their place to near the viewport, or for idle time | Draw every answer at once (before); draw off-screen ones in a worker | Invisible: their height is reserved; a worker cannot draw the system's chart | The chart draws in under a few ms a panel |

### Needed from the chart and the design system (third review)

| # | What | Why | Meanwhile |
|---|---|---|---|
| C2 | The rule for D-M2 in Chart, "Series colour", if the owner takes the proposal | | the app's decision above |
| C3 | d2: a row of panels whose figures and plots share a baseline (Panel) | | not done |
| C4 | d4: `vz-details > summary` shows its disclosure marker | | not done |
| C5 | o4: Notice's mark on the first line's x-height; its actions' place | | not done |
| C6 | A pattern for "an agent wrote this page" on a page that is not a claim (the head's provenance line); this change uses Claim's `vz-claim-by` inside `vz-agent` | the reviewer's "note for a second reader" | as described |
| C8 | **Drawing off screen later** (D-B2) is the app's: the chart has no "draw when near" of its own, and `content-visibility` defers its paint, not its build | | `PanelView.tsx`, `DeferredChart` |

### Speed (third review): D-B2 and M-B1

**Profiled first, measured here.** One opening of "Services overview" (and its range change) and
one opening of "Checkout 5xx ratio", each at 4x CPU slowdown and Fast 4G on an unminified build of
the commit before (`6c76fc4`), with the browser's sampling profiler (200 µs), in a worktree of that
commit in the scratch area (the chart in it is the committed one, not the chart being changed by
another builder). What it showed:

- **Dashboards.** The system's chart drew each of the six charts of a load in the task that
  received its answer, about 48 ms each at 4x (290 ms of `draw` over twelve draws, load and range
  change). Answers arrive six at a time, so the last chart on screen of a burst waited for every
  chart before it, those far below the window included: that is the slowest panel's 144 to
  197 ms. The **first** `Intl.NumberFormat` the document made, by the chart's `numberFormat`,
  cost about 50 ms by itself (the browser loads its number data once). On a change of range,
  nothing was marked waiting until the router had changed the address and the page had resolved
  the spec again (`resolve`, which hashes it): the panels' waiting state came a frame or more
  after the press.
- **Monitors.** Of the chart's paint (126 ms inclusive), 63 ms was that same first
  `Intl.NumberFormat` (the chart's `numberFormat` → `abs`, self time); every read of the monitor
  (its own answer, then every 30 s) drew the chart again, because the chart's spec depended on
  the monitor's condition object, new with each read; opening a monitor from the list was one
  long task of about 80 ms after the router's navigation.
- Not the cost: reading the bodies (`readRangeMatrix`, about 9 ms an answer), the model's digests
  for stats and tables, the layout of tables.

**What was changed, and nothing a person sees changes by it:**

1. A chart is drawn in the task its answer arrives only when its panel is on screen; the others
   when the page is idle (`requestIdleCallback`, one chart per idle period), those within a screen
   of the window first, and any panel at once when it comes on screen. Until then the panel holds
   its reserved place (`vz-chart` with the reserved height it draws). A panel is observed from its
   first render, so the answer of a panel on screen is drawn in its own task. (A first version drew
   everything within a screen at once; its first runs still had the last chart on screen of a burst
   wait for two charts below the window, so it was changed before the session that is reported.)
2. The press on a range or a variable marks every panel waiting, with "Showing …, the previous
   range", in its own task (`DashboardStore.expect`); in a task after that frame the requests are
   sent, from the range pressed, and then the address changes; the page's own load for the new
   address is the same load and sends nothing again (`loadKey`), and panels already marked are not
   set again. Marking them in the press's task with the router's change in the same task did not
   move the frame (first runs: 95 to 157 ms, stopped); deferring the router's change alone moved
   the requests late (first runs: `rangeSend` 64 to 127 ms, stopped). Both were changed before the
   reported session.
3. The first number format is made when the page is first idle (`src/main.tsx`), not by the first
   chart. The chart keeps the formats it has made, and the app writes its figures with the chart's.
4. A press on a monitor in the list shows its page from the list's row in the press's own task
   (`MonitorsPage`'s `opening`), the same element the address then names, and the router's change
   of address runs in a task after that frame; the chart's section is memoised and its spec
   depends on the condition's values, not its object.
5. Registering a page's commands no longer re-renders the pages and the shell (`useCommandsControl`):
   it did, inside the press's task, on every view change of the app.

Tried and kept: all five, after the variants named in 1 and 2 and session A below. Tried and not
kept: drawing every chart within a screen at once (1); the router's change in the press's task
(2, 4). Not tried: drawing a chart in a worker (the
chart is the system's and draws into the page), and a smaller margin than one screen.

**How it was measured.** `e2e/measure-dashboards.cjs` and `e2e/measure-monitors.cjs` with
`--compare <the build before>`: the commit before and this change, built in two worktrees of the
same commit (the same design system, chart and mock), served side by side on one mock, the runs
**alternating** before, after, before, … (20 of each, a fresh tab each), at 4x CPU and Fast 4G,
desktop (1440 x 900, mouse) and phone (400 x 800, touch emulation, coarse pointer checked every
run). Every run records `uptime` and the 1-minute load. A panel counts as painted in the frame
that shows what it draws (a chart once its plot is in the page), so a chart that waits off screen
is timed to when it is drawn, not to its answer; "on screen" is the panel in the viewport when its
answer arrived. `rangeBusy` is the frame that shows every panel waiting: when they were marked in
the press's own task (before any frame began after it), it is the press's next paint as Event
Timing reports it; otherwise, as before, a task queued from the animation callback of the frame
after the task that marked them (`rangeBusyTask`, printed too: for this build it reads late,
because that task waits behind the requests' task the page queues after the same frame). Paired difference: after minus before, run pair by run pair. Load rule as the
system's README has it; the session rule of `design-system/reviews/chart-speed/third-review.md`
for rows within 10% of their limit (a second session). Figures in ms, the 75th percentile, then
the median and the worst run. All "measured here".

**What is met, by the session rule (the final build, sessions X and Y; the 75th percentile):**

| Row (limit) | Dashboards desktop | Dashboards phone | Monitors desktop | Monitors phone |
|---|---|---|---|---|
| Opens the view: shell painted (100) | 63, 75: met (before 78, 85) | 96, 91: met, both within 10% (before 103, 89) | 72, 64: met (before 80, 80) | 80, 180: **sessions disagree**; a third (Z, a corrected harness) reads 80; pooled, 104: **not met by the rule's letter** (before 112, 148, 128) |
| A panel on screen / the chart painted after its answer (100) | 73, 62: met (before 44, 66) | 48, 40: met (before 37, 38) | 80, 74: met (before 125, 120) | 76, 96: met, Y within 10% (before 128, 150) |
| Range pressed: every panel waiting (100) | 48, 64: met (before 120, 136) | 72, 72: met (before 144, 152) | | |
| Range pressed: first request sent (100) | 61, 69: met (before 51, 49) | 83, 83: met (before 70, 74) | | |
| Layout shift (0.05) | 0.0016 (before 0.0032) | 0.0000 | 0.0028, 0.0021 (before 0.0000) | 0.0000 |

Read with care:

- **The slowest of all twelve panels, off screen included, is slower by design**: 394 to 502 ms
  after its answer in the final build (before: 71 to 155 in these sessions), because a chart off
  screen is drawn when the page is idle. Nobody sees those panels until they are drawn; the row a
  person sees is "a panel on screen". If the reviewer reads the budget row as every panel of the
  page, this change does not meet it, and the row before it did not either.
- **The build before already met the on-screen row on the desktop in these sessions** (44 to 83):
  the 144 to 197 ms the review quoted were measured on 2026-11-27, before the chart's speed change
  was merged. The deferral's paired effect on the on-screen row is mixed: -28 (session 1), +7 (X),
  -12 (Y) on the desktop; -15, +6, -7 on the phone.
- **"Opens the view" for the monitors is measured differently from the review's figures**: as the
  press's next paint when the page is drawn in the press's task, which the build before also did
  (its router's navigation ran in microtasks of the press's task). By the old definition, the
  build before reads 103 (desktop) and 150 (phone) in session X, because that definition's task
  waits behind the monitor body's render the page queues after the frame. Both definitions are
  printed (`viewChange`, `viewChangeTask`).
- The first request of a new range leaves 8 to 15 ms later than before (paired), still under 100:
  it now follows the frame that shows the panels waiting.
- A layout shift of 0.0021 to 0.0028 on opening a monitor at the desktop (limit 0.05), new with
  this change and not found; the reserved "Message, as sent" row took it from 0.0028 to 0.0021.

**Session X (15:17 to 15:32 UTC), the final build but one change**: the monitor page's "Message, as sent" row reserved from the first frame (a layout change made after X found a shift of 0.0028 on the desktop; no timing path changes). Session Y is the final build. Dashboards, desktop:

| What | before p75 (median, worst) | after p75 (median, worst) | paired difference, after - before: median (p25 to p75), n |
|---|---|---|---|
| viewChange | 78 (62, 105) | 63 (58, 77) | -6 (-16 to 3), 20 |
| viewInp | 72 (56, 96) | 64 (56, 72) | 0 (-8 to 0), 20 |
| firstPaint | 32 (18, 51) | 37 (31, 73) | 3 (-14 to 23), 20 |
| paintWorstOn | 44 (39, 194) | 73 (45, 178) | 7 (-21 to 26), 20 |
| paintWorst | 71 (60, 194) | 394 (354, 438) | 291 (238 to 333), 20 |
| paintWorstOff | 66 (57, 120) | 394 (354, 438) | 309 (268 to 343), 20 |
| rangeSend | 51 (46, 66) | 61 (52, 82) | 10 (3 to 17), 20 |
| rangeBusy | 120 (112, 160) | 48 (48, 64) | -64 (-72 to -56), 20 |
| rangeBusyTask | 116 (109, 158) | 107 (89, 122) | -14 (-28 to 2), 20 |
| rangeInp | 120 (112, 160) | 48 (48, 64) | -64 (-72 to -56), 20 |
| rangePaintWorstOn | 50 (40, 69) | 51 (39, 94) | -1 (-29 to 19), 20 |
| rangePaintWorst | 69 (50, 134) | 59 (47, 122) | -3 (-28 to 12), 20 |
| clsView.all | 0.0032 (0.0032, 0.0032) | 0.0016 (0.0014, 0.0016) | -0.0018 (-0.0018 to -0.0015), 20 |
| clsRange.all | 0.0001 (0.0001, 0.0008) | 0.0001 (0.0001, 0.0074) | 0.0000 (0.0000 to 0.0000), 20 |

load 0.90 to 2.77 (median 1.61), 0 of 80 samples above 4; 2026-11-28T15:17:01.007Z to 2026-11-28T15:21:52.123Z; calibration 314 ms

Dashboards, phone:

| What | before p75 (median, worst) | after p75 (median, worst) | paired difference, after - before: median (p25 to p75), n |
|---|---|---|---|
| viewChange | 103 (80, 133) | 96 (79, 121) | -2 (-20 to 2), 20 |
| viewInp | 104 (72, 128) | 96 (80, 112) | 0 (-16 to 8), 20 |
| firstPaint | 37 (23, 64) | 48 (33, 91) | 6 (-16 to 25), 20 |
| paintWorstOn | 37 (23, 64) | 48 (33, 91) | 6 (-16 to 25), 20 |
| paintWorst | 122 (70, 191) | 427 (370, 646) | 282 (217 to 342), 20 |
| paintWorstOff | 122 (70, 191) | 427 (370, 646) | 282 (217 to 342), 20 |
| rangeSend | 70 (61, 90) | 83 (71, 123) | 8 (5 to 17), 20 |
| rangeBusy | 144 (120, 184) | 72 (56, 96) | -64 (-80 to -56), 20 |
| rangeBusyTask | 144 (123, 188) | 120 (109, 183) | -16 (-35 to -4), 20 |
| rangeInp | 144 (120, 184) | 72 (56, 96) | -64 (-80 to -56), 20 |
| rangePaintWorstOn | 34 (26, 42) | 31 (24, 49) | -7 (-17 to 14), 20 |
| rangePaintWorst | 57 (51, 85) | 78 (56, 122) | 4 (-8 to 16), 20 |
| clsView.all | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000 to 0.0000), 20 |
| clsRange.all | 0.0001 (0.0001, 0.0001) | 0.0001 (0.0001, 0.0001) | 0.0000 (0.0000 to 0.0000), 20 |

load 0.91 to 1.65 (median 1.18), 0 of 80 samples above 4; 2026-11-28T15:24:46.078Z to 2026-11-28T15:29:36.241Z; calibration 330 ms

Monitors, desktop:

| What | before p75 (median, worst) | after p75 (median, worst) | paired difference, after - before: median (p25 to p75), n |
|---|---|---|---|
| viewChange | 80 (72, 96) | 72 (64, 88) | -8 (-24 to 0), 20 |
| viewChangeTask | 103 (99, 133) | 152 (141, 167) | 46 (31 to 51), 20 |
| viewInp | 80 (72, 96) | 72 (64, 88) | -8 (-24 to 0), 20 |
| firstPaint | 125 (118, 156) | 80 (71, 129) | -44 (-52 to -38), 20 |
| ackPressed | 35 (31, 50) | 32 (25, 43) | -5 (-10 to -1), 20 |
| ackInp | 32 (24, 40) | 32 (24, 40) | 0 (-8 to 0), 20 |
| cls | 0.0000 (0.0000, 0.0000) | 0.0028 (0.0028, 0.0028) | 0.0028 (0.0028 to 0.0028), 20 |

monitors, desktop; load 0.84 to 1.48 (median 1.18), 0 of 80 samples above 4; 2026-11-28T15:22:00.674Z to 2026-11-28T15:24:39.987Z; calibration 324 ms; void 0

Monitors, phone:

| What | before p75 (median, worst) | after p75 (median, worst) | paired difference, after - before: median (p25 to p75), n |
|---|---|---|---|
| viewChange | 112 (88, 242) | 80 (72, 189) | -16 (-64 to -8), 20 |
| viewChangeTask | 150 (144, 242) | 153 (146, 189) | 9 (-16 to 35), 20 |
| viewInp | 96 (88, 144) | 80 (72, 96) | -16 (-32 to -8), 20 |
| firstPaint | 128 (116, 149) | 76 (69, 135) | -48 (-54 to -32), 20 |
| ackPressed | 52 (42, 74) | 46 (40, 75) | -4 (-10 to 6), 20 |
| ackInp | 48 (40, 56) | 40 (40, 72) | 0 (0 to 8), 20 |
| cls | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000 to 0.0000), 20 |

monitors, phone; load 0.88 to 1.50 (median 1.16), 0 of 80 samples above 4; 2026-11-28T15:29:44.880Z to 2026-11-28T15:32:25.342Z; calibration 309 ms; void 0

**Session Y (15:48 to 16:04 UTC), the final build**, 31 minutes after X (the session rule).
Dashboards, desktop:

| What | before p75 (median, worst) | after p75 (median, worst) | paired difference, after - before: median (p25 to p75), n |
|---|---|---|---|
| viewChange | 85 (67, 132) | 75 (63, 90) | -5 (-28 to 7), 20 |
| viewInp | 80 (64, 128) | 72 (64, 88) | -8 (-24 to 0), 20 |
| firstPaint | 39 (13, 57) | 38 (31, 76) | 4 (-11 to 23), 20 |
| paintWorstOn | 66 (43, 165) | 62 (42, 76) | -12 (-32 to 6), 20 |
| paintWorst | 152 (100, 216) | 449 (372, 557) | 295 (229 to 327), 20 |
| paintWorstOff | 149 (95, 216) | 449 (372, 557) | 302 (229 to 327), 20 |
| rangeSend | 49 (44, 80) | 69 (59, 99) | 15 (6 to 27), 20 |
| rangeBusy | 136 (112, 208) | 64 (56, 88) | -64 (-96 to -48), 20 |
| rangeBusyTask | 131 (109, 204) | 110 (99, 152) | -12 (-52 to 6), 20 |
| rangeInp | 136 (112, 208) | 64 (56, 88) | -64 (-96 to -48), 20 |
| rangePaintWorstOn | 54 (48, 72) | 55 (43, 113) | -8 (-29 to 16), 20 |
| rangePaintWorst | 94 (69, 149) | 82 (56, 113) | -21 (-39 to 11), 20 |
| clsView.all | 0.0032 (0.0032, 0.0032) | 0.0016 (0.0014, 0.0016) | -0.0018 (-0.0018 to -0.0015), 20 |
| clsRange.all | 0.0001 (0.0001, 0.0007) | 0.0073 (0.0001, 0.0089) | 0.0000 (0.0000 to 0.0068), 20 |

load 0.35 to 1.41 (median 1.15), 0 of 80 samples above 4; 2026-11-28T15:48:27.873Z to 2026-11-28T15:53:24.547Z; calibration 344 ms

Dashboards, phone:

| What | before p75 (median, worst) | after p75 (median, worst) | paired difference, after - before: median (p25 to p75), n |
|---|---|---|---|
| viewChange | 89 (76, 141) | 91 (78, 137) | 1 (-5 to 16), 20 |
| viewInp | 80 (72, 128) | 88 (72, 128) | 0 (-8 to 8), 20 |
| firstPaint | 38 (35, 60) | 40 (30, 55) | -7 (-18 to 6), 20 |
| paintWorstOn | 38 (35, 60) | 40 (30, 55) | -7 (-18 to 6), 20 |
| paintWorst | 103 (63, 164) | 425 (361, 480) | 285 (240 to 333), 20 |
| paintWorstOff | 103 (63, 164) | 425 (361, 480) | 285 (240 to 333), 20 |
| rangeSend | 74 (61, 95) | 83 (70, 109) | 8 (-13 to 20), 20 |
| rangeBusy | 152 (120, 200) | 72 (56, 88) | -72 (-88 to -56), 20 |
| rangeBusyTask | 157 (123, 208) | 127 (107, 176) | -16 (-35 to -9), 20 |
| rangeInp | 152 (120, 200) | 72 (56, 88) | -72 (-88 to -56), 20 |
| rangePaintWorstOn | 30 (23, 52) | 28 (24, 48) | 1 (-17 to 12), 20 |
| rangePaintWorst | 61 (52, 128) | 73 (48, 147) | 1 (-11 to 22), 20 |
| clsView.all | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000 to 0.0000), 20 |
| clsRange.all | 0.0001 (0.0001, 0.0001) | 0.0001 (0.0001, 0.0001) | 0.0000 (0.0000 to 0.0000), 20 |

load 1.07 to 2.22 (median 1.74), 0 of 80 samples above 4; 2026-11-28T15:56:17.517Z to 2026-11-28T16:01:08.471Z; calibration 303 ms

Monitors, desktop:

| What | before p75 (median, worst) | after p75 (median, worst) | paired difference, after - before: median (p25 to p75), n |
|---|---|---|---|
| viewChange | 80 (72, 96) | 64 (64, 72) | -8 (-24 to -8), 20 |
| viewChangeTask | 104 (96, 124) | 144 (141, 167) | 43 (25 to 52), 20 |
| viewInp | 80 (72, 96) | 64 (64, 72) | -8 (-24 to -8), 20 |
| firstPaint | 120 (116, 142) | 74 (69, 104) | -50 (-57 to -35), 20 |
| ackPressed | 33 (28, 47) | 29 (27, 34) | -2 (-8 to 1), 20 |
| ackInp | 24 (24, 32) | 24 (24, 32) | 0 (-8 to 0), 20 |
| cls | 0.0000 (0.0000, 0.0000) | 0.0021 (0.0021, 0.0021) | 0.0021 (0.0021 to 0.0021), 20 |

monitors, desktop; load 0.99 to 1.38 (median 1.10), 0 of 80 samples above 4; 2026-11-28T15:53:33.385Z to 2026-11-28T15:56:11.768Z; calibration 325 ms; void 0

Monitors, phone:

| What | before p75 (median, worst) | after p75 (median, worst) | paired difference, after - before: median (p25 to p75), n |
|---|---|---|---|
| viewChange | 148 (96, 244) | 180 (104, 252) | 0 (-48 to 90), 20 |
| viewChangeTask | 168 (147, 244) | 212 (186, 252) | 42 (5 to 64), 20 |
| viewInp | 112 (96, 152) | 104 (96, 136) | 0 (-32 to 16), 20 |
| firstPaint | 150 (127, 206) | 96 (82, 135) | -49 (-77 to -27), 20 |
| ackPressed | 67 (62, 70) | 52 (43, 61) | -14 (-21 to -3), 20 |
| ackInp | 56 (48, 56) | 48 (40, 56) | -8 (-16 to 0), 20 |
| cls | 0.0000 (0.0000, 0.0002) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000 to 0.0000), 20 |

monitors, phone; load 1.03 to 1.53 (median 1.18), 0 of 80 samples above 4; 2026-11-28T16:01:17.518Z to 2026-11-28T16:04:02.466Z; calibration 324 ms; void 0

**Session Z (16:31 to 16:34 UTC), monitors on the phone only, the final build, the third session
the rule asks for when two disagree.** Before it, the harness was corrected: with a finger the
click comes a frame after the pointer's release, so in session Y 9 of 20 "after" runs and 7 of 20
"before" runs were read by the late definition (`viewInPress` false), which is what made Y's 180;
the frames that count are now those since the click. In Z all 20 "after" runs are read as the
press's next paint.

| What | before p75 (median, worst) | after p75 (median, worst) | paired difference, after - before: median (p25 to p75), n |
|---|---|---|---|
| viewChange | 128 (96, 168) | 80 (72, 120) | -24 (-32 to -16), 20 |
| viewChangeTask | 202 (150, 255) | 172 (158, 239) | 7 (-12 to 21), 20 |
| viewInp | 128 (96, 168) | 80 (72, 120) | -24 (-32 to -16), 20 |
| firstPaint | 170 (134, 221) | 83 (75, 117) | -56 (-103 to -38), 20 |
| ackPressed | 47 (44, 64) | 51 (45, 63) | 5 (-2 to 7), 20 |
| ackInp | 40 (40, 48) | 48 (40, 56) | 8 (0 to 8), 20 |
| cls | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0002) | 0.0000 (0.0000 to 0.0000), 20 |

monitors, phone; load 0.00 to 1.53 (median 1.02), 0 of 80 samples above 4; 2026-11-28T16:31:47.748Z to 2026-11-28T16:34:33.387Z; calibration 392 ms; void 0

**Pooled X, Y and Z (60 runs a build), as the rule decides:** `viewChange` 104 after, 144 before:
**not met by the rule's letter**, with Y's runs read by the late definition in the pool. The
definition-independent `viewInp` (the press's next paint as the browser reports it) pools to 96
after and 112 before. With the corrected harness alone (Z), 80. This row is left for the reviewer
to rule on, with all three sessions in `e2e/measurements/rereview3/`.



**Session 1 (14:47 to 15:03 UTC), an earlier build**: the dashboards without the commands change
below; the monitors with the press shown in its own task but the router's change in the same task.
Dashboards, desktop:

| What | before p75 (median, worst) | after p75 (median, worst) | paired difference, after - before: median (p25 to p75), n |
|---|---|---|---|
| viewChange | 76 (62, 97) | 83 (72, 99) | 7 (-8 to 17), 20 |
| viewInp | 72 (64, 88) | 80 (64, 96) | 8 (-8 to 8), 20 |
| firstPaint | 43 (26, 65) | 37 (28, 83) | -8 (-20 to 11), 20 |
| paintWorstOn | 83 (62, 234) | 55 (35, 158) | -28 (-60 to -5), 20 |
| paintWorst | 155 (95, 234) | 412 (358, 538) | 279 (199 to 313), 20 |
| paintWorstOff | 126 (69, 165) | 412 (358, 538) | 280 (247 to 325), 20 |
| rangeSend | 51 (45, 87) | 67 (54, 103) | 11 (-1 to 22), 20 |
| rangeBusy | 120 (112, 224) | 64 (48, 80) | -64 (-80 to -56), 20 |
| rangeBusyTask | 118 (113, 218) | 105 (94, 156) | -17 (-37 to 3), 20 |
| rangeInp | 120 (112, 224) | 64 (48, 80) | -64 (-80 to -56), 20 |
| rangePaintWorstOn | 55 (46, 94) | 56 (43, 93) | -2 (-29 to 12), 20 |
| rangePaintWorst | 94 (55, 197) | 81 (57, 152) | -1 (-33 to 24), 20 |
| clsView.all | 0.0032 (0.0032, 0.0032) | 0.0016 (0.0014, 0.0017) | -0.0018 (-0.0018 to -0.0015), 20 |
| clsRange.all | 0.0004 (0.0001, 0.0007) | 0.0001 (0.0001, 0.0080) | 0.0000 (0.0000 to 0.0000), 20 |

load 1.00 to 1.72 (median 1.24), 0 of 80 samples above 4; 2026-11-28T14:47:26.579Z to 2026-11-28T14:52:22.819Z; calibration 345 ms

Dashboards, phone:

| What | before p75 (median, worst) | after p75 (median, worst) | paired difference, after - before: median (p25 to p75), n |
|---|---|---|---|
| viewChange | 91 (83, 158) | 99 (83, 124) | 4 (-12 to 6), 20 |
| viewInp | 88 (80, 144) | 96 (80, 112) | 8 (-8 to 8), 20 |
| firstPaint | 48 (33, 84) | 36 (18, 58) | -15 (-34 to 17), 20 |
| paintWorstOn | 48 (33, 84) | 36 (18, 58) | -15 (-34 to 17), 20 |
| paintWorst | 97 (86, 134) | 502 (410, 608) | 331 (247 to 438), 20 |
| paintWorstOff | 97 (86, 134) | 502 (410, 608) | 331 (247 to 438), 20 |
| rangeSend | 68 (62, 85) | 84 (78, 114) | 14 (7 to 25), 20 |
| rangeBusy | 136 (128, 160) | 72 (56, 88) | -64 (-88 to -48), 20 |
| rangeBusyTask | 140 (131, 164) | 127 (115, 182) | -10 (-26 to 0), 20 |
| rangeInp | 136 (128, 160) | 72 (56, 88) | -64 (-88 to -48), 20 |
| rangePaintWorstOn | 33 (15, 65) | 33 (26, 58) | 4 (-13 to 17), 20 |
| rangePaintWorst | 74 (53, 118) | 84 (58, 119) | 10 (0 to 18), 20 |
| clsView.all | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000 to 0.0000), 20 |
| clsRange.all | 0.0000 (0.0000, 0.0001) | 0.0000 (0.0000, 0.0001) | 0.0000 (0.0000 to 0.0000), 20 |

load 0.92 to 1.27 (median 1.03), 0 of 80 samples above 4; 2026-11-28T14:55:16.782Z to 2026-11-28T15:00:08.603Z; calibration 326 ms

Monitors, desktop (`viewChange` by the old definition only, a task after the frame):

| What | before p75 (median, worst) | after p75 (median, worst) | paired difference, after - before: median (p25 to p75), n |
|---|---|---|---|
| viewChange | 111 (103, 168) | 123 (107, 156) | 3 (-15 to 25), 20 |
| viewInp | 80 (72, 128) | 104 (88, 160) | 0 (0 to 32), 20 |
| firstPaint | 136 (120, 175) | 91 (68, 133) | -49 (-72 to -38), 20 |
| ackPressed | 30 (29, 41) | 37 (28, 50) | -1 (-4 to 9), 20 |
| ackInp | 24 (24, 32) | 32 (24, 40) | 0 (-8 to 8), 20 |
| cls | 0.0000 (0.0000, 0.0000) | 0.0028 (0.0028, 0.0028) | 0.0028 (0.0028 to 0.0028), 20 |

monitors, desktop; load 0.91 to 1.28 (median 1.10), 0 of 80 samples above 4; 2026-11-28T14:52:31.621Z to 2026-11-28T14:55:11.025Z; calibration 330 ms; void 0

Monitors, phone:

| What | before p75 (median, worst) | after p75 (median, worst) | paired difference, after - before: median (p25 to p75), n |
|---|---|---|---|
| viewChange | 151 (138, 215) | 152 (140, 200) | -3 (-22 to 32), 20 |
| viewInp | 104 (96, 136) | 112 (104, 160) | 0 (-8 to 24), 20 |
| firstPaint | 164 (149, 207) | 88 (79, 125) | -71 (-104 to -43), 20 |
| ackPressed | 52 (50, 62) | 54 (47, 70) | -3 (-9 to 7), 20 |
| ackInp | 48 (40, 56) | 48 (40, 56) | 0 (-8 to 0), 20 |
| cls | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0002) | 0.0000 (0.0000 to 0.0000), 20 |

monitors, phone; load 0.90 to 1.18 (median 0.98), 0 of 80 samples above 4; 2026-11-28T15:00:17.266Z to 2026-11-28T15:03:01.298Z; calibration 387 ms; void 0

**Session A (15:03 to 15:09 UTC), monitors only, the router's change after the frame, before the
commands change:** `viewChange` by the old definition read 189 (desktop) and 181 (phone), worse
than before, while the press's own next paint (`viewInp`) read 96 and 88. That is how the
definition was found to read late: the task it queues from the frame's animation callback waited
behind the router's task the page now queued from the same callback. Records in
`e2e/measurements/rereview3/` (`mon-*-sA`). After it, **the commands change**: registering a
page's commands changed the commands context, which re-rendered every page that registers
commands and the shell, inside the press's task; pages and the shell now take a context that never
changes (`useCommandsControl`, `src/shell/commands.tsx`), and only the palette follows the list.

### Mutants (third review)

On copies in the session's scratch area (`<scratch>/dm-fix/mut-dash`, `<scratch>/dm-fix/mut-mon`),
never in the shared tree: `SET=rereview VIZ_MUTANT_DIR=<scratch>/dm-fix/mut-dash node
e2e/mutants-dashboards.cjs` and `OUT=mutants-monitors-rereview.txt VIZ_MUTANT_DIR=<scratch>/dm-fix/mut-mon
node e2e/mutants-monitors.cjs <the ten names>`, run from a worktree of `6c76fc4` holding this
change. Records: `e2e/measurements/mutants-dashboards-rereview.txt`,
`e2e/measurements/mutants-monitors-rereview.txt`.

**Dashboards: 19 of 19 killed** (`SET=rereview`, 15:09 to 15:12 UTC), each by the check named, with
one exception reported: the first version of "the dashboard's text form is a well that scrolls
sideways" did not build (its replacement left a `</div>` closing a `<pre>`), so the build failure
killed it, not a check; it was rewritten (the same element made a sideways-scrolling well) and run
again alone (record `mutants-dashboards-rereview-2.txt`, below). "A table's cut rows have no Show
more" is caught by the suite stopping at the press on the missing button (a 30 s timeout), not by
a named check.

| Finding | Mutant (on the copy) | Caught by |
|---|---|---|
| D-B1 | the dashboard's provenance line is not shown | `[agent] a dashboard an agent wrote says so where it is read…` |
| D-B1 | the head of an agent's dashboard has no rule | the same |
| D-B1 | a panel's explanation an agent wrote reads as a person's | `[agent] every panel title and explanation an agent wrote…` |
| D-B1 | a panel title an agent wrote has no rule | the same |
| D-B1 | the thresholds behind a status are not said to be the agent's | `[agent] the thresholds behind a stat's status…` |
| D-B1 | the list's Intent cell shows an agent's intent unmarked | `[agent] the intent an agent wrote is marked in its cell…` |
| D-B1 | a person's dashboard is marked as an agent's | `[agent] a dashboard a person changed last carries no agent marking` (and others) |
| D-M1 | a panel's text form leaves series out (the model's top five) | `[text] a panel of 36 series has all 36 in its text form…` |
| D-M1 | the text form's figures lose their unit | `[text] every panel has its text form…` |
| D-M1 | the dashboard's text form is a well that scrolls sideways | first version: the build (not a check); second version: see below |
| D-M1 | a heatmap is shown as a list of series, not its buckets | `[text] a heatmap's data is the system's table…` |
| D-M1 | a note's strong words are printed with their asterisks | `[text] a text note is its Markdown as text…` |
| D-M2 | the dashboard's map is not handed to the chart | unit (`colours.test.ts`, 3 tests) and `[colour]` |
| D-M2 | a series' identity keeps its metric name | unit and `[colour]` |
| D-B2 | a chart off screen is drawn in the task its answer arrives | `[speed] a chart on screen is drawn in the task its answer arrives; a chart off screen is not…` |
| D-B2 | the press on a range leaves the panels as they were until the address changes | `[speed] the press on a range marks every panel waiting…` |
| d1 | a stat's thresholds are not named | `[d1]` |
| d3 | the stale head says "the previous range" without which | `[d3]` |
| d8 | a table's cut rows have no "Show more" | the suite stops at the press (30 s), not a named check |

**Monitors: 10 of 11 killed in the first run (15:12 to 15:14 UTC); the survivor is reported.**

| Finding | Mutant | Caught by |
|---|---|---|
| M-M2 | the chart is drawn without the query's unit | `[unit]` and `[o8]` |
| M-M2 | values without the unit | unit (`model.test.ts`) and the list's row check |
| M-M2 | a share is not read from the query | unit |
| M-M1 | a late Undo in the API's words (the old notice) | `[undo] Undo after the API's window…` |
| o1 | the threshold as the ruler wrote it | unit and the list's row check |
| o2 | a template shown as the message | the page's "what it watches" check |
| o3 | "Cannot be evaluated" with the critical mark | `[o3]` |
| o5 | the API's words not made a sentence | the list-error check |
| o6 | the query in a narrow well that scrolls | `[o6]` (and axe: a scrollable region not focusable) |
| o8 | the mock's value fixed at start | `[o8]` |
| M-B1 | the press does not show the monitor before the router (the Link navigates as before) | **survived the first run**: the check read only that the page was there in the press's task, which the router's own navigation, all in microtasks of the same task, also gave. The check was made to read that the address has not yet changed in that task, and the mutant run again (below) |

Run again (15:36 to 15:39 UTC, in the final-suites job, from the shared tree):
`mutants-monitors-rereview-2.txt`, **open-after-route: killed** by `[speed] a press on a monitor in
the list shows its name and state line in the press's own task, and the router's change of address
comes after that frame`; `mutants-dashboards-rereview-2.txt`, **the dashboard's text form is a well
that scrolls sideways: killed** by `[text] at 400 px the dashboard's text form wraps…`.

Not held by any check, and said so: the chart's section memoised in a monitor (M-B1; no picture
changes), the document's first number format made when idle (M-B1, D-B2), the commands context
(timing only). They are held by the timings above.

### Verification (third review)

**The tree reported green: the shared tree as it was from 15:25:05 UTC** (the last source change,
`src/monitors/MonitorPage.tsx`; nothing under `app/src`, `app/mock`, `app/e2e` but measurement
records and this README changed after it), checked once each between 15:32 and 15:39 UTC, every
browser job under the machine's lock, Cloudflare credentials removed, ports moved off the defaults
(`VIZ_E2E_APP_PORT=19720 VIZ_E2E_MOCK_PORT=19721 VIZ_PROD_PORT=19760`). The design system's
`dist/` in the shared tree was current by `scripts/ensure-design-system.mjs` (it may hold the chart
builder's uncommitted work; the speed sessions and the images used the committed chart, in
worktrees).

| Check | Result |
|---|---|
| `npm test` | 260 tests in 28 files pass (new: `colours.test.ts` 4, run against the chart's own `assignSeries`; `Note.test.ts` 2; `model.test.ts` in monitors 2 more) |
| `npx tsc --noEmit` | passes |
| `npm run check:tokens` | passes: 0 literal values in 86 files |
| `npm run build` | passes; the shell is 185.3 kB gzip as Vite counts it (was 180.1 at `6c76fc4`, same count) |
| `node e2e/app.cjs` | 156 of 156 |
| `node e2e/errors.cjs` | 14 of 14 |
| `node e2e/prod.cjs` | 23 of 23 |
| `node e2e/dashboards.cjs` | 122 of 122 (16 checks new or rewritten for this change: `[agent]` 5, `[text]` 6, `[colour]`, `[speed]` 2, `[d1]`, `[d3]`, `[d5]`, `[d6]`, `[d8]`, `[d9]`) |
| `node e2e/monitors.cjs` | 75 of 75 (new: `[speed]`, `[unit]`, `[o3]`, `[o6]`, `[o7]`, `[o8]`; rewritten: the list and page rows, the late Undo, the list error) |
| mutants | dashboards 19 of 19 (+ the rewritten one, 1 of 1); monitors 10 of 11, then the survivor 1 of 1 after its check was made to read the address (above) |
| `e2e/contract.cjs`, `e2e/real.cjs` | not run: no Cloudflare and no real stack in this task; `real.cjs` was edited (the deferred chart and the not-drawn panel's text) and not run |

Not run: Safari, Firefox, a real phone, 200% zoom, a screen reader by ear.


### Known risks and what is left (third review)

- **A chart far off screen is drawn when the page is idle or when its place comes within a screen
  of the window.** A jump further than that before the page has been idle (the End key, a link to
  a panel) can show the reserved place for a frame before its chart: not measured. On the
  measured runs every chart was drawn within about a second of its answer.
- **The slots go to identities in the order panels are drawn in the tab**, so two tabs can give one
  service different colours (each tab is consistent across its panels); a stored map is the
  system's answer.
- **A share is read from the query's shape** (part of one metric over all of it): a query divided
  by another metric with the same name in both halves of another sense would be shown in %. The
  condition's own unit, when the API gives one, always wins.
- **The monitor pressed in the list is shown before the address names it**; if the router refused
  the navigation, the page would show the monitor while the address is the list's until the next
  navigation (not seen; the router does not refuse this route).
- A reload of "Pod capacity" scrolled to its last panel at 400 px shifted by 0.0074 to 0.037 in the
  e2e runs here (limit 0.05; the check passes); not compared with the build before.
- Seen in the remade images and not changed (found after the suites were run on the final tree):
  in a text form, a sentence an agent wrote has both the list's bullet and the agent's rule
  (`09-dashboard-variables`); and in a panel a quarter of the page wide, the head's meta now
  takes a second line, because the place it keeps for "Showing 18 Nov 09:30 to 12:30, the
  previous range" (d3) is longer than the old words. Both are the same in every panel of a row,
  so nothing moves; both are for the next round.
- Left for others: d2, d4, o4 (the system's Panel, `vz-details`, Notice); a
  mock that evaluates its rules (o8's second half); agent claims that a person can confirm (the app
  writes nothing).


## The second design review: fixes (2026-11-27)

The independent review of the app on v9 (`../design-system/reviews/app-v9/review.md`) rejected
it: three blockers, three majors, thirteen minors. This section is what was changed for it, how
each fix is held, and what is left. The finding-by-finding disposition for the re-review is
`../design-system/reviews/app-v9/response.md`, "The second review". **B1 (a result with many
series is painted late) is not fixed here**: the design system's chart was changed for it by
another builder (`../design-system/reviews/chart-speed/`, now applied), and nothing in this
section claims it. Its state is under "Known issues and risks".

### What was changed

| Finding | Cause | Fix | Where |
|---|---|---|---|
| **B2** "Show 50 more of 200" took a tap on 34.5 px of its 44 | The row of controls stood straight under the table (`vz-table-wrap`, a positioned box that scrolls): the upper 9.5 px of the small button's hit area lay over the table's last row, which took the tap | What follows the table (the shared labels, the button) is a `vz-stack` with it: `space-4` clear of the last row, with either pointer. No new component, no app CSS | `src/explore/ResultTable.tsx` |
| **B3** a reload landed at the top | Two causes. (1) The browser restores a scroll position while the document loads, and at `load` this page is one window tall: the app draws after its script has run and the API has said whose key the tab holds. (2) The router scrolls the window to the top when its first page has rendered (`@tanstack/router-core`, `scroll-restoration.js`: `scroll.n` starts true and the `onRendered` handler is installed whether or not `scrollRestoration` is set); `resetScroll: false` on the app's own navigations does not reach the first render. `content-visibility` and the reserved heights were not a cause: the reserved layout is to the pixel, which is what makes the fix land exactly | `src/lib/scrollKeeper.ts`: the position is written to the tab's `sessionStorage` at `pagehide` and when the page is hidden; after a reload (or a return through the history to the same address) it is put back in the first frame in which the page is tall enough to hold it (a `ResizeObserver`, which runs after layout and before paint), and held for 1 s against the router's reset. The person's first input (wheel, touch, pointer, key) ends it at once. A link opened afresh starts at the top | `src/lib/scrollKeeper.ts`, `src/main.tsx` |
| **M1** the palette opened only with Ctrl/Cmd K, and "Copy a link to this view" had no control | The command was registered with no control on the page; Help did not say which commands the palette has where | Explore's page head has **Copy link** (the system's small button, in the head's actions; it says "Copied" or "Could not copy" as the two Copy buttons do), which copies the address with the form now shown. The palette's command presses that button. Help says the palette lists the commands of the page it is opened on and that every command is also a control. The palette stays a keyboard shortcut: no "Commands" button was added to Explore, because with Copy link every command it lists is a control on the page (checked by listing them, below) | `src/explore/ExplorePage.tsx`, `CopyButton.tsx`, `src/shell/HelpPage.tsx` |
| **M2** the text form and the chart's name left out the day and a warning | The chart writes a range inside one day as clock times and knows nothing of the API's warnings; the head added both, the name and the text form did not | The day the head states is put before the range in the chart's accessible name and in the text form's first line (also when zoomed, and under "The latest query failed"); when the API sent a warning the name ends "The result may be incomplete." and the text form has the head's own sentence as its second line. The copied text carries both | `src/explore/ExplorePage.tsx`; the words are the chart's own since D118 |
| **M3** five designed states were not in the images | They were checked and not pictured | `e2e/v9-shots.cjs` pictures them: `partial-answer`, `waiting-10s-alternative`, `stopped-at-60s`, `busy-asking-again`, `api-unreachable`, and `sign-in-api-unreachable`; and `touch-table-200-show-more` (B2's control, measured and outlined) | `e2e/v9-shots.cjs` |
| m1 the empty result's head read "18 Nov, · every 15 s" | The range in the head is written by the chart, and an empty result has none | The page writes the range where no chart does (`rangeWords`: the chart's form, and both days when they differ) | `src/lib/timeInput.ts`, `ExplorePage.tsx` |
| m2 the Step field's placeholder "30 s" beside "now 15 s" | An example that read as the value | No placeholder; the help line says the step in use | `src/explore/TimeRangeField.tsx` |
| m3 Tab stopped on the palette's list | A scroller is a tab stop of the browser's making | `tabIndex={-1}` on the list | `src/shell/CommandPalette.tsx` |
| m4 "Copy a link" said nothing; the palette's placeholder named a command some pages lack | The command copied without a word and swallowed a refusal | The command presses the page's Copy link button, which takes the focus and says what happened; the field has no placeholder | `ExplorePage.tsx`, `CommandPalette.tsx` |
| m10 a checkbox labelled with a statement | | "Show the key" | `src/shell/SignIn.tsx` |
| m12 an unreachable API raised no banner and nothing asked again | The banner hung on the build-information probe alone, asked once in five minutes | A query that gets no answer asks the probe again at once: if that fails too the banner is shown and the probe is asked every 10 s (as before); when it answers after having failed, the query that failed for want of it is asked again by itself. A query that fails alone while the probe answers is not repeated | `ExplorePage.tsx` |

### How each fix is held

New checks: section `review2` of `e2e/app.cjs` (20 checks as run on 2026-11-28 at 10:32, one m12 check added that day: M1, M2, m1 to m4, m10, m12),
section `reload` (7 checks: B3), one check and three more states in section `touch` (B2), and
in `e2e/dashboards.cjs` section `reload` (3 checks) and the hit-area measure at 1500 px with a
finger on each dashboard (3 checks). Unit: `src/lib/scrollKeeper.test.ts`, and cases in
`timeInput.test.ts` and `charts/spec.test.ts`.

- **B2**: at 400, 320 and 1500 px with a coarse pointer, on the table of 200 series, a tap
  16 px above the button's centre and one 16 px below each show the next 50 rows; and the
  page's hit-area measure (`lib.cjs` `hitAreas`: what the page says is at each point) passes
  with that table among its states. The same measure ran over the dashboards views: at 400 px
  it was already there and passes; **at 1500 px with a finger it found one control under 44
  px on every dashboard that has a chart: the legend's "Min" sort head, 43 px wide.** That is
  the design system's chart, the same 1 px the review recorded under B2 ("Same row, the
  design system's component"); the app does not draw it. The check says so in its name and
  counts them, and fails on anything else. It is a follow-up for the system's owner.
- **B3**: four pages (Explore's chart of 36 series, the table of 200, Explore signed in with
  a key on the API that needs one, Help), each loaded in a page of its own, scrolled until an
  anchor is 120 px under the top, reloaded, read 1.5 s after it has drawn: the same scroll
  position, the anchor within 1 px, layout shift under 0.05 with every entry counted. At
  1500 px and 400 px with a fine pointer, and at 400 px with a coarse pointer made coarse in
  Blink (`--blink-settings`, `isMobile`, no `hasTouch`), with the guard that the pointer is
  coarse before and after (`lib.cjs`, `COARSE_IN_BLINK`, `reloadLandings`; as
  `design-system/tools/audit.mjs` does). The same for two dashboards (the last panel and one
  in the middle of `services_overview`, the last of `pod_capacity`) and the list. Also: an
  address opened afresh starts at the top in a tab that remembers a position; the reloaded
  page is in place before its answer arrives (the mock answering 1.5 s late); a wheel turned
  meanwhile is not undone. And (added 2026-11-28, when the mutant that places the position
  once and does not hold it survived every other check): on Help and on the chart, a scroll
  to the top that no input made, 150 ms after the reloaded page is in place, is undone. That
  is what the router's reset does when its first page renders after the page is already
  tall; on this machine it comes first, so only a reset made by the check shows the hold.
  The wheel check now waits up to 1.2 s for the wheel's scroll instead of reading it at
  300 ms: in one whole run of 2026-11-28 the scroll had not been applied at 300 ms (600, then
  250 when read later), which is the page's main thread being late, not the keeper.
- **M1**: the palette is opened on Explore and every command it lists (19) is matched to a
  control that is on the page and visible; a command with no control fails the check. Copy
  link copies the address with the form shown and says "Copied"; the palette's command leaves
  the focus on that button, which says "Copied". Its hit area is measured with every other
  control's in section `touch`.
- **M2**: the head, the name and the text form's first line all say "18 Nov 09:30 to 12:30";
  zoomed in, the day stays before the new range, once; with a warning from the mock
  (`/__mock/warn`) the banner's sentence is the text form's second line, once, the name ends
  with the warning, the copied text has both, and the next whole answer removes them.

### Mutants of these fixes

`SET=review2 VIZ_MUTANT_DIR=<scratch dir> node e2e/mutants.cjs`: each mutant undoes one fix on a
copy of the app in the session's scratch area (never in the tree), builds it and runs the
checks named. Run 2026-11-28, 08:10 to 10:52 UTC, one mutant at a time with `ONLY=<its name>`
(a small driver in the scratch area, so that the machine lock was held per mutant and other
builders' runs could take turns), then the rest in one hold of the lock. The result file,
assembled from those runs in the harness's own format: `e2e/measurements/mutants-review2.txt`.

**24 mutants** (the 23 written at the pause and one added: the dashboards hit-area check that
passes over the system's "Min" head must still fail on anything else). **First run: 23
killed, 1 survived. Answered: 24 of 24 killed** on the final checks.

| Mutant | Caught by |
|---|---|
| B2: no stack under the table | `touch`: the tap 16 px above and below the centre; the hit-area measure (189 areas) |
| B3: nothing puts a reload back | `reload` at all three layouts, and `dashboards.cjs` `reload` (8 checks) |
| B3: put back once and not held | **survived at first** (by `reload` and `dash:reload`, in the 08:00 probe). On this machine the router's reset comes before the keeper's first placement, so nothing ever undid the position the hold protects. Answered by a new check: a scroll to the top that no input made, 150 ms after landing, is undone (Help, the chart). Killed by it alone, twice (08:10, and in the whole run) |
| B3: a link opened afresh is restored | unit `scrollKeeper.test.ts` (2 cases) |
| B3: not ended by the person's own scrolling | `reload`: the wheel during the wait |
| B3: waits for the answer, not the reserved layout | `reload` at the three layouts |
| M1: no Copy link button | `review2`: every palette command matched to a control |
| M1: the address bar's link, not the form shown | `review2`: Copy link; the palette's command (2) |
| M1: Help says nothing of where commands are | `review2`: Help's sentence |
| m4: the command copies without a word | `review2`, m4's check. At first it was killed only by the run stopping (a 30 s wait for "Copied" that threw); the wait now ends after 5 s and the check fails by name ("said" is in its detail). Run again: killed by the check |
| m4: the placeholder "last 24 h" | `review2` |
| M2: the day left out | unit, and `review2` (6 checks) |
| M2: the day put before the range on every draw | unit ("once"); in `review2` the run stopped on a 30 s `waitForSelector` (which step was not looked into) |
| M2: the text form says nothing of a warning | `review2` (2) |
| M2: the name says nothing of a warning | unit; `review2` |
| M2: a warning kept into the next whole answer | `review2`, **by the run stopping** on a 30 s `waitForSelector` (which step was not looked into): caught, but not by a named check |
| m1, m2, m3, m10 | `review2`, one named check each |
| m12: no banner | `review2`, **by the run stopping** on a 5 s `waitForSelector` (the banner's, by its timeout) |
| m12: nothing asks the query again | `review2`, **by the run stopping** on a 5 s `waitForSelector` (by its timeout, the error state's going) |
| m12: a query that fails alone is asked again | **survived at first**: the two m12 checks cut the API whole, so the connection check also failed and the guard was never needed. Answered by a new check: the page opened with only the query's address cut and the check answered 1 s late; the query must be asked once and not again in 4 s, with no banner (it was asked once). Killed by it (10:51) |
| dashboards: a panel's links out of `vz-links` | `dashboards.cjs` `narrow`: the 1500 px check that passes over "Min" (and the 400 px check), on all three dashboards |

Three kills are by a wait that throws rather than by a named check (m12 twice, M2's kept
warning): each mutant is caught, but the report names the step that stopped, not the property.
Not changed here.

### Images

(The "after" halves were made again from the merged build at 11:30 to 11:50 UTC, the "before"
halves kept: `../design-system/reviews/app-v9/response.md`, "Images". What follows is the 08:14 run.)

`../design-system/reviews/app-v9/compare/` was made again on 2026-11-28, 08:14 to 08:45 UTC,
from the final build (`dist/` built 07:50 UTC from the source as it is now; no source file of
the app changed after it), by

```sh
node e2e/v9-shots.cjs <before app dir> . <work dir> ../design-system/reviews/app-v9/compare
```

(a whole run: no `VIZ_SHOTS_KEEP_BEFORE`, every state pictured for both builds). **Before** is
commit `5db517f` built again in the scratch area against this tree's `design-system/dist`
(v9; no commit has changed `design-system/src` or `tokens.json` since 26 Nov 07:00) with this
tree's `node_modules` plus `uplot` 1.6.32, which the app no longer depends on, fetched with
the integrity its lockfile records. Its `dist/assets` came out byte for byte under the same
hashed names as the build the 26 Nov pairs were made from. Its own `prebuild` (which writes
`design-system/dist`) was not run.

- **196 pairs**, both themes, 1440 and 400 px (single-width states as in the table above
  them in `response.md`), the same mock, data and steps for both builds. 26 more than on
  26 Nov: the five states of the review's M3 (`partial-answer`, `waiting-10s-alternative`,
  `stopped-at-60s`, `busy-asking-again`, `api-unreachable`; 4 each), `sign-in-api-unreachable`
  (4) and `touch-table-200-show-more` (B2's control at 400 px with a coarse pointer, every
  hit area outlined and measured; 2). No state of 26 Nov was dropped.
- **"New view: nothing to compare"** (the build before cannot reach the state):
  `time-range-not-read`, `signed-out`, `sign-in-api-unreachable` (12 images). Every other
  pair, the five M3 states included, has a picture of the build before.
- Stored as `v9-shots.cjs` stores them: a 256-colour palette that holds every token colour
  exactly (the algorithm of `e2e/encode-review-images.py`, which the script runs itself; the
  `.py` file was **not** run on the review directory, whose non-`--flat` mode deletes a pair
  with no `before/` single beside it, and this directory keeps none). Then recompressed
  losslessly with oxipng (level 6, `pyoxipng` in a scratch virtualenv), every file checked
  pixel for pixel against the encoded one before it replaced it: 16,285,129 to 15,351,182
  bytes (**14.6 MiB**; `du -sh` prints 15M). The 26 Nov directory was 14 MB for 170 pairs.
- `shots.mjs measure` on the after build, 400 px and 320 px with a coarse pointer: sideways
  overflow 0 px; one hit area under 44 px in each measured image, the query editor's inner
  box (240.3 x 22.8 px), which is its box and not what a finger gets (the well around it is
  44 px; the first review's B2 and this review's "author's claims" say the same); "Show 50
  more of 200" is no longer reported (before: 148.8 x 42.5 px in the same state).
- Looked at: `stopped-at-60s-1440-light` and `partial-answer-1440-dark` (both right). The
  other 194 were not looked at one by one.

### Speed of the two paths touched

**Measured here**, 2026-11-28 09:10 to 09:19 UTC, `node e2e/measure-review2.cjs` once, under
the machine lock (another builder's speed runs took turns with it; none ran at the same time
as it): Chromium headless, CPU slowed 4x, Fast 4G, the built app on the mock, a fresh context
per run, 20 runs at each layout (1440 x 900 with a mouse; 400 x 800 with touch, a coarse
pointer and device scale 2). From the input's own timestamp to the end of the frame in which
the result is on screen. The 1-minute load (what `uptime` prints) was read at the start of
every run and is in `e2e/measurements/review2-touched-paths.json` with each time; 4 cores;
calibration 420 ms. After the build only: the fixes did not change the code of either path
but for one wrapper's class (B2) and a new button (M1), so there is no "before" run.

| Path | Budget | Desktop: p75 (median, worst) | Phone: p75 (median, worst) | Within? |
|---|---|---|---|---|
| "Show 50 more" under the table of 200 series, to 100 rows painted | 100 ms (a local change) | **102** (77, 117) | **105** (93, 192) | **no**, by 2 and 5 ms at p75 |
| "Copy link" in Explore's head, to "Copied" painted | 100 ms | 46 (43, 62) | 59 (56, 78) | yes |

Load at run start: desktop median 2.0 (1.4 to 2.2), phone 1.6 (1.4 to 2.0); every run judged
(at or below the core count). **"Show 50 more" is over its budget at both layouts** by a
margin smaller than the spread between runs (desktop 51 to 117 ms); it renders 50 more rows
of the system's table in one React commit. It was not measured before the fixes and was not
tuned here: a follow-up (below). Not measured: the reload's landing time (B3 is held by
position and shift checks, not by a time budget), the banner of m12.

### Follow-ups left (the review's ids)

| Id | What | Why not now |
|---|---|---|
| **B1** | A result with many series is painted late | Settled by version 10 of the chart (D118c, `../design-system/reviews/chart-v10/`): inside the budget at 36 and 200 series |
| B2, second part | The legend's "Min" sort head is 43 px wide at 1500 px with a coarse pointer | The design system's chart. Now also counted by `e2e/dashboards.cjs` at 1500 px |
| m6 | After a failure, Table, Text and JSON show the message alone; the Unit select follows the failed query there | More than a few lines: the previous table kept under the message, one rule for the select |
| m7 | At 320 px the legend drops the label that tells rows apart; the kept place of "Query the chart's range" leaves an empty band; the tenant's name breaks | The legend is the design system's chart. The kept place: dropping it below `breakpoint-narrow` trades the band for a row that appears and moves the page when the chart is zoomed; not decided here |
| m8 | Other cannot be closed until every member is listed | The design system's chart |
| m9 | The address does not carry the colour map | The system's algorithm and a question for its owner; more than a few lines in the app |
| m11 | A range across midnight reads "18:49 to 00:49" in the head | The chart writes that range. Where the page writes it (a result with no series) both days are now said (`rangeWords`) |
| m13 | Fields are 15 px with a coarse pointer; iOS zooms a focused field under 16 px | Needs a device; then the system's decision |
| (speed) | "Show 50 more" to 100 rows painted: p75 102 ms desktop, 105 ms phone, against 100 ms ("Speed of the two paths touched") | Found by this verification; not tuned. Rendering fewer rows per press, or the rows in two commits with the first 50 at once, are the candidates; each needs its own before and after |

Known limits of the B3 fix: a position past the end of the reloaded page is not restored (a
table lengthened by "Show 50 more", Other opened in the legend: neither is in the address, so
the reloaded page is shorter); a scrollbar dragged within the 1 s the position is held is
pulled back once (a drag gives the page no input event in every browser; `mousedown` is not
among the events that end it); the position is kept per tab and per path, one at a time.
Known limit of m12: the banner is inserted above the page as before, so the page moves down
by its height when the API stops answering.

## Monitors, the on-call slice

Added 2026-11-28. **Not reviewed for design** (the images for the reviewer are in
`../design-system/reviews/app-monitors/`, with `PR.md` saying what each shows) and **not
deployed**. The question the views answer: *someone on call, often on a phone at night, has
been notified: which monitor is firing, since when, is anyone on it, what does its query look
like against its threshold; then they take it (acknowledge) or stop its notifications for a
while (silence), with a way back*.

### What exists

**The list, `/monitors`.** From the ruler's `GET /api/v1/monitors?filter=…` (`monitors:read`):

- Every monitor with its state as the system's `vz-status` (mark and words, never colour
  alone): "Firing since 09:07", "No data, firing since 08:59", "Cannot be evaluated",
  "Pending since 09:26. Fires at 09:36 if it holds", "Not firing". Somebody's acknowledgement or
  silence takes the neutral mark and the row says both facts ("Silenced until 10:42, firing
  since 08:37"; "Acknowledged, firing since 09:07"), so the red marks are exactly the ones nobody
  has. Then the value and the threshold in the query's unit (`8.4%`, `> 2% for 5 min`; "The third
  design review", M-M2 and o1), the owner and who it notifies
  ("checkout-oncall (Slack #checkout-oncall)"). The table folds below 1200 px (`data-fold=wide`):
  name and state stay columns.
- **Filters** "Needs attention" (the default, left out of the address), "Silenced", "All": the
  API's `filter`, `?filter=` in the address. **Attention first** within each: firing nobody has,
  firing somebody has, no data, cannot be evaluated, pending, warming, unknown, ok; then the
  oldest first. The head counts every state from the API's `counts` and says when the ruler
  last evaluated; the caption says how many of how many and in what order. A text form under
  the table carries the same facts.
- **States.** *Waiting*: nothing for 400 ms but a busy region, then "Asking the API for the
  monitors." with the seconds (unmeasured work: no bar, no skeleton). *Empty* for a filter
  ("Nothing needs attention", "No monitor is silenced", with the total and "Show every
  monitor"); *first run* (no monitors at all: what a monitor is, and that this app cannot make
  one). *Error*: the API's words, its code and status, "Ask again". *No permission* (403): the
  ruler's words ("API key lacks the monitors:read scope"), the key's scopes, the scope needed,
  "Sign in with another key".
- **Not in the list's answer, so not in the list:** when a monitor's definition last changed
  (the API carries it only in each monitor's history; the monitor's page says it).

**One monitor, `/monitors?id=<id>`.** From `GET /api/v1/monitors/{id}`; the name and state are
shown from the list's answer, if this tab has one, before the monitor's own arrives:

- **Head**: the name; the state line (`vz-page-state`) with the state's mark, "Firing since 09:07
  (2 h 9 min)" (one time per event, the API's `firingSince`); the sub-line "Not acknowledged.
  Notified checkout-oncall (Slack #checkout-oncall) at 09:07; repeats at 13:07. Read 4 s ago.";
  the actions (below) and Refresh. The page is read again every 30 s with no waiting state.
- **The query, with its threshold**: the monitor's `query` (or its `expr`) over a range around
  now, the last 3 h unless the address has `from` and `to`, with Explore's controls
  (`RangeControls`, `TimeRangeField`), drawn by the design system's chart through
  `src/charts/` with the **threshold as a labelled dashed line** ("> 0.02 threshold"), markers
  "Above 09:00" and "Fired 09:07" and the firing span (`ChartSpec.threshold`, `spans`, `markers`).
  The query as text, the chart's text form, "Open in Explore" (the query and
  the range). A query the API refuses is the API's words in the chart's place; no series is an
  empty state that says so.
- **Alerts**: labels, state with since (and "silenced until"), value, acknowledged by whom and
  when.
- **What it watches**: message, description, runbook (a standalone link), threshold as
  written, for, what no data does, receiver, owner, interval and last evaluation, the ruler's
  last error, and the definition's last change from the history ("Last changed by key:lee at 25 Nov
  09:30").
- **History, newest first**: the API's merged transitions and notifications as a
  `vz-timeline`, one sentence each ("Fired at 0.0412.", "Notified checkout-oncall in
  #checkout-oncall.", "Acknowledged by you. Repeats stop until it resolves.", "Silence undone
  by you, as if it was never made."); the API's `dropped` count is said when not 0.
- **Text form**: the head's facts (with the action's "Acknowledged by you at …"), the
  definition, every alert and the history, as sentences.

**The two actions** (both `monitors:ack`), on every firing alert of the monitor:

- **Acknowledge** (green) → `POST …/acknowledge` with `{}`; replaced in place by `vz-done`
  "Acknowledged by you at 09:31" with **Unacknowledge** (`…/unacknowledge`), focus moved to it.
  The state line keeps its words and takes the acknowledged mark. The first acknowledgement
  stands (the API's rule): an existing one keeps who took it.
- **"Silence…"** (a default button) opens the system's cautionary menu: 15 min, 1 h, 4 h; a note
  ("Notifications stop until 10:31. The monitor keeps evaluating and stays listed…"); the
  yellow "Silence for 1 h". `POST …/silence {duration}`; replaced by "Silenced by you until
  10:31" with **Undo**, focused, offered **only while the API's undo window is open** (the
  answer's `undoUntil`, judged on the API's clock as estimated from the last read's `nowMs`),
  with a line "Undo is open until 09:32 (52 s left)". Undo sends **that call's token**
  (`POST /monitors/silences/undo`). When the window closes Undo goes and the page says when it
  closed and that ending a silence early is not in this app. Undo pressed after the API's own
  window (its clock ahead of the estimate) is the API's **410** in its words ("the undo window
  closed at …; expire the silence instead (undo_expired with HTTP 410). The undo window had
  closed, so the silence stays until 10:31.").
- **Each write confirms in place** with who and when from the answer, then the monitor is read
  again (and the lists are marked stale); a read that started before the write is not painted
  (`ReadGuard`, `src/monitors/model.ts`). **A refused write changes nothing on screen**: the
  button stays, with a `vz-notice` under it in the API's words, "Try again" (not for 403 or
  410) and "Dismiss".
- **Without `monitors:ack`** (the key's scopes from `whoami`), Acknowledge and Silence… are
  `aria-disabled` and a line says why ("This key cannot acknowledge or silence: it lacks the
  monitors:ack scope (it has read, monitors:read)."); a press sends nothing and opens nothing,
  and the command palette does not offer them. When the API has not said what the key may do
  (no `whoami`), the controls are offered and a 403 is shown in the API's words, after which
  they are disabled with those words.
- **A monitor with no firing alert** (pending, ok, error) has nothing to act on: the page says
  so instead of showing the buttons (the API acts on firing alerts only).
- `dryRun` is sent nowhere.

**Shell**: "Monitors" in the navigation (after Dashboards), "Go to Monitors" in the command
palette, the page's commands (acknowledge, silence for 1 h, read again, the list), a Help
section. `serve.json` lists a sixth document, `/monitors`.

### Not implemented (monitors)

- **No creating or editing monitors** (`POST`/`PUT`/`DELETE /monitors`), **no rule groups**
  (`/monitors/groups`), **no rule files**, **no notifier configuration**
  (`/monitors/notifier`), **no backtests** (`/monitors/backtest`, `/monitors/{id}/backtest`),
  no anomaly detector guide, and no anomaly or SLO details on a monitor's page (their
  `anomaly`/`slo` blocks are not read; their state and threshold text are).
- **Acting on one alert** (`fingerprint`): cut for time. Acknowledge, unacknowledge and silence
  act on every firing alert of the monitor; the alerts table shows each alert's state.
- **Ending a silence early** (`DELETE /monitors/silences/{id}`, "End silence"), the list of
  silences, a silence comment, a duration other than 15 min, 1 h or 4 h, "until resolved".
- The list has no search, no sorting by column, no paging (the API has none either).
- **The real ruler was not run or compared.** `app/real/` does not include it (below); the mock
  is held to `ruler/openapi.json` instead.
- Not run against a deployed viz, Safari or Firefox, real touch hardware, a screen reader by
  ear, or at 200% zoom.

### The mock and the real ruler

`mock/monitors.ts` answers the ruler's monitors routes as `ruler/src/http.ts`,
`ruler/src/monitors.ts`, `ruler/src/notifier.ts` and `ruler/openapi.json` describe them (route
table, then key, then handler; viz's error body; the monitor view's fields; the merged history;
acknowledge's "first stands"; silence's 1 s to 30 d, one silence per firing alert with exact
matchers; the 60 s undo window, 404 for an unknown token, 410 `undo_expired`; `dryRun`), over
seven monitors on the mock's series: **Checkout 5xx ratio** firing (on the checkout 500s the mock
raises in every third hour's incident window; its alert starts at the latest window), **Checkout
p95 latency** pending, **Ingest batches stalled** no data (alerting), **Payments errors** in error
(a query the engine refuses), **Catalog p99 latency** firing, acknowledged and silenced by
another key, and two not firing. An alert's value is its query's at the last evaluation, read
from the mock's own series (o8 of the third review); what it was when it fired stays in the
history. **Alert states are fixed when the mock starts: nothing is
evaluated**, so a "firing since" can be hours old while the chart shows the incident over.
Acknowledge, unacknowledge, silence and undo change the mock's state and its history. Keys:
without `--require-token` the mock's key has `monitors:read` and `monitors:ack`;
`--monitors-token <t>` is a key with `read` and `monitors:read` only; `--oncall-token <t>` has
both monitors scopes. Test hooks: `GET /__mock/monitors?advance=<ms>` (the mock's clock),
`fail=<route>&status=<n>[&count=<n>]`, `delay=<ms>[&route=<route>]` (the server waits that long),
`empty=1`, `reset=1`.

**The real ruler in `real/` was judged not feasible in the time box and not attempted.** Its
`wrangler.test.jsonc` binds subclasses from `test/harness.ts` (fake query and ingest services,
crash points); the production `wrangler.jsonc` needs `RULER`, `NOTIFIER`, `RULER_INDEX` Durable
Objects, edge's `CONFIG` key store, `QUERY` (viz-query, with a service key from control's
`Tenant`), `SINK`/`INGEST` service bindings and control's `TENANT` by `script_name`: a fifth
Worker in the stack with a control-issued service key, and a seeded monitor that evaluates
against the real query Worker. Instead `mock/monitors.test.ts` validates **every mock answer of
its tests against `ruler/openapi.json`** (a JSON Schema validator for what the file uses, with
its own teeth test), and checks the semantics above. `e2e/contract.cjs` was not extended.

### Verification (monitors)

Run on 2026-11-28 between 08:46 and 11:00 UTC in a separate worktree of `c4a154b`, Node
22.23, Chromium (Playwright's headless shell), on the shared 4-core machine, every browser,
build, test and measurement under the machine's lock; ports moved off the defaults
(`VIZ_E2E_APP_PORT=19520 VIZ_E2E_MOCK_PORT=19521`, `VIZ_PROD_PORT=19560`; mutants 19620/19621).

| Check | Result |
|---|---|
| `npm test` | 249 tests in 24 files pass. New: `mock/monitors.test.ts` 8 (every mock answer of its tests validated against `ruler/openapi.json`, and the ruler's semantics), `src/api/monitors.test.ts` 3, `src/monitors/model.test.ts` 8; `src/shell/session.test.ts` now expects the no-key mock's key to have `monitors:read` and `monitors:ack` |
| `npx tsc --noEmit` | passes |
| `npm run check:tokens` | passes: 0 literal values in 79 files; contrast and structure 759 of 759 |
| `npm run build` | passes. The shell is 177.9 kB compressed (gzip 9, as `e2e/prod.cjs` counts it; the limit is 200 kB): 2.2 kB more than before (175.7). The monitors views are their own chunk, `MonitorsPage-*.js`, 12.9 kB compressed |
| `node e2e/monitors.cjs` (new) | **69 of 69** checks pass, in ten sections: the list, its states, a monitor, acknowledge, silence and undo, a write that fails, a key without `monitors:ack`, superseded reads, the key, the phone; axe (WCAG 2.2 AA, best practice) finds no serious or critical violation on the list, no permission, a firing monitor, a monitor at 400 px with a coarse pointer, and both views in the dark theme |
| `node e2e/app.cjs` | 154 of 154 (two expectations changed: the tab order and the palette-to-control map now pass "Monitors") |
| `node e2e/errors.cjs` | 14 of 14 |
| `node e2e/prod.cjs` | 23 of 23 (one more: `/monitors` loads its chunk under the content security policy, and a key without `monitors:read` is told so in the ruler's words; `/monitors/`, `/monitors/mon_…` and `/monitor` are the JSON 404, where `/monitors` was before) |
| `node e2e/dashboards.cjs` | 106 of 106 (one expectation changed: the navigation now has Monitors after Dashboards) |
| `node e2e/contract.cjs`, `node e2e/real.cjs` | not run: the real stack has no ruler (above), and nothing they check changed |
| `cd ../deploy && npx vitest run --maxWorkers=2` | 256 of 256 in 4 files, with the changed `serve.json` (`deploy/` was not edited) |
| `cd ../deploy && node --test --test-concurrency=2 'test/*.test.mjs'` | 189 of 189 |

`app.cjs`, `errors.cjs` and `dashboards.cjs` ran on the build of 10:27, before the last source
change (the monitors client's `cache: 'no-store'`, which those suites do not reach); `monitors.cjs`,
`prod.cjs`, the unit suite and the last mutants ran on the final source (built 10:58).

Found and fixed on the way: the phone layout shifted by 0.23 while a monitor opened (below);
the text forms were wells in a closed disclosure that a finger could land on (now written when
opened); the chart drops the "Fired" marker's word where it collides with "Above" (the chart's
rule; the check now reads the firing span's words); **two reads of the same monitor were
serialised by the browser's HTTP cache** (a second request for a URL waits for the first), so a
superseded read could never be seen to arrive late: the monitors client now sends every request
with `cache: 'no-store'`.

Not run: the suites against a deployed viz or the real ruler; Safari and Firefox; a real phone;
200% zoom.

### Mutants of the monitors change

`VIZ_MUTANT_DIR=<scratch>/mon-mutants node e2e/mutants-monitors.cjs` copies the app to the
scratch area (siblings linked), breaks one property at a time there, runs the checks the mutant
names (unit files; sections of `e2e/monitors.cjs` on a build of the copy) and restores the file.
Nothing is edited in the shared tree. The record is `e2e/measurements/mutants-monitors.txt`
(three runs: all eleven, then the three whose checks were changed, then the two after the cache
change). **11 of 11 killed in the end.** Two were not killed by e2e at first, and are reported: `colour-alone` survived run 1 (the check read `textContent`, which hidden words still have), and `superseded-painted` was killed by the unit test only until the cache change (run 3).

| Property | Mutant | Caught by |
|---|---|---|
| The key never in a URL | the client appends `?key=` to every monitors request | unit (`the key goes in the Authorization header… and in no URL or body`) and e2e (`[key]`) |
| An action without `monitors:ack` is never sent | `act` no longer checks the scope | e2e (`[scope] pressing them sends nothing`) |
| | `mayAct` says yes to every key | unit and e2e (`[scope] … say why … before any press`) |
| Undo only inside its window | `undoOpen` ignores the time | unit and e2e (`[undo] Undo is offered inside its 60 s and not after`) |
| Undo with the token from that call | Undo sends another token | e2e (`[undo] Undo sends the token of that call`: the page then waits for "Silence…" in vain) |
| A failed write leaves the screen unchanged | a refused acknowledge or silence still shows it done | e2e (`[failed]`, both) |
| State never by colour alone | the status words are hidden, only the mark is drawn | e2e (`[colour]`) after the check was made to read the rendered text (`innerText`): **it survived the first run**, which read `textContent` |
| Superseded reads not painted | `ReadGuard` lets every answer be painted | unit (`a read that started before a write…`); e2e (`[superseded]`) since `cache: 'no-store'`; before it the browser made the late read wait for the one after the write, and the e2e check passed with this mutant (runs 1 and 2) |
| 44 px targets take the tap | the actions' group clips its children's hit areas | e2e (`[touch]`: the 44 px measure, and the tap 20 px under Acknowledge's centre) |
| `dryRun` nowhere | acknowledge sends `{dryRun: true}` | unit and e2e (`Acknowledge sends one POST … (no fingerprint, no dryRun)`) |
| `/monitors` is a document | `serve.json` drops it | unit (`lists every route of the router as a document`) |

Not counted, as equivalent: removing the guard's bump when a write *starts* (the bump when the
write is answered supersedes every read in flight by itself; a read during a failed write may be
painted, since nothing changed).

### Speed (monitors)

**Measured here**, by `e2e/measure-monitors.cjs`: the built app on the mock, 4x CPU slowdown
and Fast 4G (165 ms latency) as `e2e/measure-dashboards.cjs` sets them, 20 runs a layout, the
75th percentile with the median and the worst run in brackets; milliseconds, layout shift as a
score. One run is a fresh tab on a reset mock: the list is loaded, "Checkout 5xx ratio" is
opened from it, and when its chart and history are drawn Acknowledge is pressed. The phone is
400 x 800 with touch emulation; nothing is read across a reload or another change of document
(`design-system/reviews/system-v9/confirmation.md`), every run checks that the pointer is
coarse (20 of 20 were), and layout shift counts **every** entry. Each run records the 1-minute
load (`os.loadavg()`, as `uptime` prints it). The two final runs were taken before the
`cache: 'no-store'` change (it changes how a read is sent, not what is drawn).

| What | Limit | desktop, first build | phone, first build | desktop, final | phone, final |
|---|---|---|---|---|---|
| List → monitor: its page (name, state line, actions, waiting region) painted (`viewChange`) | 100 ms | 164 (135, 206) | 180 (151, 248) | **117** (100, 177) | **146** (134, 208) |
| That press, Interaction to Next Paint (`viewInp`) | 200 ms | 160 (136, 208) | 160 (144, 224) | 88 (72, 144) | 112 (88, 128) |
| The chart: query body arrived → painted (`firstPaint`) | 100 ms | 159 (135, 285) | 160 (132, 235) | **143** (120, 194) | **122** (115, 171) |
| Acknowledge pressed → busy painted (`ackPressed`) | 100 ms | 49 (45, 60) | 53 (47, 72) | 37 (32, 51) | 54 (48, 72) |
| That press, Interaction to Next Paint (`ackInp`) | 200 ms | 40 (40, 48) | 48 (40, 56) | 32 (24, 40) | 48 (40, 64) |
| Context: Acknowledge pressed → "Acknowledged by you at …" painted (one round trip) (`ackShown`) | | 229 (226, 251) | 250 (241, 263) | 223 (218, 229) | 248 (239, 259) |
| Context: Acknowledge pressed → the re-read painted (two round trips) (`ackReread`) | | 436 (417, 468) | 440 (431, 480) | 415 (407, 443) | 437 (424, 461) |
| Layout shift from the press on the list until the monitor has drawn, every entry (`cls.all`) | 0.05 | 0.0042 (0.0042) | **0.2262** (0.2264) | 0.0000 (0.0000) | 0.0000 (0.0000) |
| 1-minute load (min to max, median); samples above 4 | | 0.41 to 0.90 (0.74); 0 of 40 | 0.83 to 1.06 (0.96); 0 of 40 | 1.17 to 1.53 (1.37); 0 of 40 | 1.04 to 1.31 (1.14); 0 of 40 |
| Judged by the load rule; when (UTC); calibration | | yes; 09:50; 324 ms | yes; 09:51; 335 ms | yes; 10:23; 316 ms | yes; 10:22; 334 ms |

**One fix was made between the runs**, for the phone's layout shift of 0.23 (a requirement at
any load): at 400 px the second column (what it watches) lies under the first, and the history
arriving with the monitor's answer, the chart drawing its legend row and the sub-line growing by
"Read … ago" pushed it down. The history now lies under both columns, the chart reserves one
legend row before its data, the sub-line states the age of the list's answer until the
monitor's own arrives, and the page paints its head first and the sections in the next frame.

**Met** (every run judged): a press on Acknowledge paints its busy state in 37 to 54 ms and its
Interaction to Next Paint is 32 to 48 ms; opening a monitor is 88 to 112 ms of Interaction to
Next Paint (limit 200); layout shift is 0.0000 at both layouts.

**Open, over the limit:**

1. **Opening a monitor from the list paints its page 117 ms (desktop) and 146 ms (phone) after
   the press** (limit 100; medians 100 and 134). Painting the head alone first took 47 and 34 ms
   off; what remains is the router's navigation, the list's table leaving and the head's first
   render, not profiled. Dashboards' same row is 77 to 108.
2. **The chart is painted 143 ms (desktop) and 122 ms (phone) after its body arrives** (limit
   100). The system's chart builds its model, SVG and legend in the task that receives the
   answer, as on a dashboard (whose first panel takes 40 to 48 ms, for smaller charts); here the
   chart is as wide as the page's main column, with a threshold, a span and markers, and the
   monitor's own answer may be painted in the same frames. Not profiled; no fix was tried.

The acknowledgement itself is one round trip (223 to 250 ms at 165 ms latency): the page shows
"Acknowledged by you at …" when the API has said so, never before (no optimistic change: a write
someone else will see). Not measured: the silence and undo paths (the same shape as
acknowledge), the list's filter change, a range change on the chart, the first load of
`/monitors?id=…` as a document (it loads the chunk), and anything behind the gateway or on a
real phone.

### Known risks (monitors)

- **The undo window is judged on an estimate of the API's clock** (the last read's `nowMs`
  against this tab's clock). A tab whose clock jumps, or an API whose clock moves between the
  read and the silence, can offer Undo a little after the API's window (the 410 is then
  shown, in the API's words) or withdraw it a little early.
- **Permission is judged from `whoami`'s scopes for the actions** (the dashboards decision was
  the API's 403 for reads). A key whose scopes changed since sign-in is told by the API's 403,
  in its words, on the first press.
- The page reads the monitor and its chart again every 30 s while somebody can see it (two requests, D122).
- **The shell grew by 2.2 kB to 177.9 kB of 200 kB** (the client's `json`, the route, the nav
  and Help); the views are a chunk of 12.9 kB compressed, loaded on the first visit to `/monitors`.
- The mock's alert states are fixed at start (above); the mock's history and receivers are
  invented.

### Needed from deploy/ (monitors)

Written before `deploy/` served the app; it now does (D74, "How deploy/ serves the app" below).

- `serve.json` lists a sixth document, `/monitors`; a monitor is `/monitors?id=<id>` (the query
  string must reach the document), and `/monitors/<anything>` stays the JSON 404 (as
  `e2e/prod.cjs` checks).
- The gateway already routes `/api/v1/monitors` and everything under it to the ruler
  (`deploy/gateway/src/index.ts`, `MONITORS_ROOT`, read here, not run): the views need nothing
  more of it. The app was not run behind it.
- The views add no inline script and load nothing from another origin; the policy is unchanged.

### Needed from the design system (monitors)

Nothing under `design-system/` was edited (except the review images) and no rule was added to
`src/app.css`.

| # | What the views needed | What the app does meanwhile |
|---|---|---|
| N1 | **A done state that expires**: the undo of a silence is open for 60 s; `vz-done` has no way to say how long its Undo lasts or that it has gone | A `vz-help` line under the actions: "Undo is open until 09:32 (52 s left)", then "The undo window closed at 09:32…" |
| N2 | **A disabled action that explains itself**: `aria-disabled` is styled; nothing says where its reason goes | `aria-describedby` to a `vz-help` line under the actions row |
| N3 | **"End silence"** is the system's opposite of Silence; the API's undo is a different act (as if never made) within 60 s | "Undo" while the window is open; ending early is not offered |
| N4 | **A state line for "no data, firing"**: the five shapes have none for no data; the unknown dash means "nobody looked" | The critical square when its alert is firing (the API notifies), the warn diamond while pending, and the words "No data" |
| N6 | **Where a page's actions' failure notice goes when the actions are in the page head** | `vz-notice-group` around the head's actions |

### Decisions in the monitors change

Entered in `design/DECISIONS.md` as part of D80.

## Dashboards, read-only

Added 2026-11-27. **Not reviewed for design** (the images for the reviewer are in
`../design-system/reviews/app-dashboards/`, with `PR.md` saying what each shows) and **not
deployed**. The question the views answer: *someone on call wants to open their service's
dashboard and read, panel by panel, whether it is healthy over a time range*.

### What exists

**The list, `/dashboards`.** From control's `GET /api/v1/control/dashboards` (`limit=200`):

- A table of the tenant's dashboards: name (the link, which fills its cell), intent, tags,
  owner ("nobody" when there is none), and when it last changed and by whom, an agent marked
  as one ("18 Nov 13:20 by incident-agent (agent)"). Below 1200 px of table width it folds
  (`data-fold="wide"`): the name and "Changed" stay as columns, the rest become labelled
  lines under the name, and the whole row is the name's target.
- The caption says what is under it: "4 dashboards, by name" (every dashboard is here, so the
  app orders them by name), "1 of 4 dashboards match, by name" for a search, and "200 of 431
  dashboards, the first by id. Search to narrow the list." when the answer is one page of more
  (the API's order then; paging is not built).
- **Search** (the API's `q`: name, id, intent, owner, tags) is asked 250 ms after the last
  keystroke and kept in the address; **Tag** is a select of the tags of every dashboard. The
  previous rows stay while a search is being answered, the caption saying so.
- **States.** *Waiting*: nothing new for 400 ms but a busy region, then a line "Asking the
  API for the dashboards." with the seconds (unmeasured work: no bar, no skeleton, no
  spinner). *Empty* (a search that matches nothing): what was asked, how many dashboards there
  are in all, "Show every dashboard". *First run* (no dashboards at all): what a dashboard is,
  and, truthfully, that this app cannot make one yet and what can. *Error*: the API's own
  words, its status, "Ask again". *No permission* (403 `missing-scope`): control's refusal,
  the scopes the key has, the scope it needs, that Explore still works, "Sign in with another
  key". The app asks the API rather than judge from the stored identity, which may be old.

**One dashboard, `/dashboards?id=<id>`.** From `GET /api/v1/control/dashboards/<id>`:

- The spec is given to the model's `validate` (`../dashboard/src`); a spec it refuses is not
  drawn at all, and the page shows the model's first three errors with their pointers. Its
  `resolve` expands fragments and writes the variables' values into the queries (with its own
  escaping); the page resolves again, locally, when the range or a variable changes.
- Head: the title, the intent, "Revision 1, changed 24 Nov 16:12 by Dana.", and a measured
  count: "12 panels, 7 answered so far." / "all answered." / "5 answered and 1 not.". The name
  and intent are shown from the list's answer, if this tab has one, before the dashboard's own
  arrives. Actions: Panels | Text (every panel's text form as sentences, in page order, and "Copy
  the digest for an agent" for the model's digest: "The third design review", D-M1), and Refresh
  (busy while panels are being asked; a second press is ignored). No blue button: nothing here
  is the view's one action.
- **Time range**: the spec's own (`time.from`, `time.to`) unless the address has `from` and
  `to`; Explore's controls unchanged (`RangeControls`, `TimeRangeField`: presets, earlier,
  later, two typed times read back with their zone).
- **Variables** as controls beside the range, values in the address as `var.<name>`: an
  `enum` (or `interval`) of up to six choices is a segmented control, a longer one a select; a
  `query` variable is a select whose values are asked of the API in the window on screen
  (`label_values(<selector>, <label>)` and `label_values(<label>)` only: any other expression
  gets a help line saying its values cannot be listed, and the value in use stays). "All" is
  offered where the model allows it. A `text` variable is shown, not editable.
- **Panels** in the spec's layout: a row is a section with its heading, a fragment instance
  continues as its own rows, an explicit grid is one section in reading order. Widths are the
  design system's grid (twelve columns from 1200 px of dashboard width, six from 640, one
  below): a span is rounded to the 3, 4, 6 or 12 the grid has.
  - `timeseries`: the design system's chart through `src/charts/` (`toSpec`, `Chart`), in the
    panel's declared unit; several queries share one chart, each series also named by its
    query (a fixed legend such as "p95", else the query id).
  - `stat`: `vz-stat` per series (four at most, the rest counted and in the text form): the
    model's reduced value in the chart's number format, and a context line that starts with
    what the figure covers ("Last value of 18 Nov 09:30 to 12:30.") and, with thresholds, the
    state as a status mark and words; the figure stays `ink`.
  - `table`: one row per label set, one column per query (the model's reduced values), the
    unit once in each column head, sorted and cut as the spec says, the caption saying both
    ("8 of 12 rows, highest Requests first").
  - **Every other kind of the model's catalog (`heatmap`, `text`)**: the title, a sentence
    ("This panel is a heatmap, a kind this app does not draw yet. This is its text form.") and
    its data as the system shows data: a heatmap's buckets as a table (bound, last, lowest,
    highest), a text note's Markdown as text (D-M1 of the third review). It is never drawn as
    another kind.
  - Every drawn panel has "Text form" (a disclosure: the block the model's `renderDigest`
    writes for that panel, computed when opened) and, per query, "Open in Explore" with the
    resolved query and the dashboard's range.
  - What a panel says about its data (queries, step, age, range, figures, text) comes from
    the answer that is drawn, which carries its own resolution and window. While a new range
    or value waits, the previous answer stays, the head says "Showing 18 Nov 09:30 to 12:30, the
    previous range" (d3; before, "Showing the previous range"
    (in a place that both wordings share, so nothing moves), and after 400 ms a line says
    "Waiting for the query." with the seconds, and from 2 s offers Cancel for that panel.
  - **A panel's failure is that panel's**: the API's message, its error type and status, what
    it means, and "Run this panel again" where asking again can change the answer (not for a
    query viz does not run, or one the model could not write). A query that matches nothing is
    an empty state with the range, not an error. The 60 s stop of the waiting table ends each
    panel still waiting, and says so. The place of "Text form" is kept beside a failure, empty, as it is
    before the first answer, so what is under the panel does not move when the failure comes.
- **Requests.** Every panel query goes through `PromClient` (`queryRangeMatrix`; `query` for
  a query marked `instant`), one window and one step for the whole dashboard (the automatic
  step of a chart 600 px wide). **At most six requests are in flight, in total**: the API
  client has one limiter of six for everything the page sends (`src/api/limiter.ts`, from the
  request leaving until its body is read), and the dashboard's own loader has another of six,
  which keeps the order. A change of range or of a variable, and leaving the view, abort what
  is in flight and never send what was waiting; an answer or failure of an earlier load is
  dropped by its generation, also when its request ignored the abort (`scheduler.ts`).

### Not implemented (dashboards)

- **No editing, no proposals, no revisions UI.** Nothing is written to control; a dashboard's
  earlier revisions, its proposals and "who may apply" are not shown. The list has no "New
  dashboard", no delete or restore, no owner change.
- **No paging of the list** past the first 200, no sorting by column, no "Mine" filter, and no
  state column (control's `state` is `null` until something computes it).
- **Variables**: one value or all, never several at once (`multi`); `text` variables cannot be
  typed; a `query` variable that is not `label_values(…)` cannot be listed.
- **Panel options are not honoured**: `stack`, `style` (area, bars), `yScale`, `yMin`/`yMax`,
  `maxSeries`, `legend` on a timeseries; `sparkline` and `decimals` on a stat. **Thresholds
  are not drawn on charts** (a stat states its threshold state; a table does not). A query's
  `legend` template does not name chart series: the chart names them by the labels that
  differ, as in Explore.
- **`heatmap` and `text` panels are not drawn** (a heatmap's buckets are a table; a text note's
  Markdown is rendered as text since the third review; its headings, paragraphs, lists, strong
  words, code and links only).
- **TraceQL and LogQL queries are not run** (the panel says so).
- **The waiting table's 10 s row** (a cheaper alternative) is not offered on a dashboard, and
  **a busy answer (503, 429) is not retried within seconds** for a panel as Explore retries it: the
  panel is read again with the next read of the dashboard, and offers "Try again" until then.
- A chart's zoom stays inside its panel: there is no "apply this range to the dashboard", and
  no shared crosshair between panels.
- Not run against a deployed viz, Safari or Firefox, real touch hardware, a screen reader by
  ear, or at 200% zoom.

### Verification (dashboards)

Run on 2026-11-27 between 01:48 and 02:05 UTC on the final source (last source change
01:48:33, `src/dashboards/PanelView.tsx`; built 01:48:37), Node 22.23, Chromium (Playwright's
headless shell), on a machine of 4 cores and 16 GB shared with other builders; one browser job
of this work at a time, two test workers at most. Ports were moved off the defaults
(`VIZ_E2E_APP_PORT=18720 VIZ_E2E_MOCK_PORT=18721`, `VIZ_REAL_PORT=18851`) because another
session's servers held them.

| Check | Result |
|---|---|
| `npm test` | 224 tests in 20 files pass (56 new, in five new files: `mock/dashboards.test.ts` 8, `src/dashboards/` model 23, scheduler 15, store 8, `src/api/limiter.test.ts` 2) |
| `npx tsc --noEmit` | passes (`allowImportingTsExtensions` was added: the dashboard model imports its own files as `.ts`) |
| `npm run check:tokens` | passes: 0 literal values in 69 files; contrast and structure 759 of 759 |
| `npm run build` | passes. The shell is 175.7 kB compressed (gzip 9, as `e2e/prod.cjs` counts it; the limit is 200 kB): 29.7 kB more than before this change (146.0), the dashboard model and the views. 24 kB are left |
| `node e2e/dashboards.cjs` (new) | **100 of 100** checks pass, in eight sections: the list, its states, a dashboard, panel kinds and failures, variables, requests, the key, the phone layout and the second theme; axe (WCAG 2.2 AA and best practice) finds no serious or critical violation on the list, the first run, no permission, a twelve-panel dashboard, a dashboard with failed, empty and undrawn panels, and both in the dark theme |
| `node e2e/app.cjs` | 130 of 130 (one expectation changed: the tab order now passes "Dashboards" in the navigation) |
| `node e2e/errors.cjs` | 14 of 14 |
| `node e2e/prod.cjs` | 21 of 21 (two more than before: `/dashboards` is served as a document, and under the content security policy the list and a twelve-panel dashboard work; `/dashboards/`, `/dashboards/services_overview`, `/dashboard` and `/monitors` are the JSON 404). Its mock key now has `read` and `dashboards:read` |
| `node e2e/contract.cjs` | **116 of 116**: the 82 checks of the query API as before, and 34 new ones on control's dashboard read routes (33 requests sent to the real control plane and to the mock, bodies compared whole except who created a dashboard and when; and the second page by each side's own cursor). No difference was found, so the mock was not changed by it |
| `node e2e/real.cjs` | 25 of 25 (9 new): on the real API (control, query, the write path, `wrangler dev --local`) the key with `read` only is refused dashboards in control's words; the list is the mock's list; each of the four dashboards reads the same on the real API as on the mock, panel by panel (state, figures, table, legend, text); the query viz does not run fails its panel only (422 `unsupported`); a query variable's values come from the real label-values endpoint |
| `real/seed.ts` | the real control plane accepted the mock's four specs (`POST /api/v1/control/dashboards`, 201 each, no lint warning): control's own validation is an implementation of the check the mock's unit test makes |
| `e2e/mutants-dashboards.cjs` | 23 of 23 killed, on a copy in the scratch area (below) |
| `cd ../deploy && npx vitest run --maxWorkers=2` | 255 of 255 in 4 files, with the changed `serve.json` (`deploy/` was not edited by this change) |
| `cd ../deploy && node --test --test-concurrency=2 'test/*.test.mjs'` | 189 of 189 (`deploy`'s own `test:scripts`). `node --test test/`, as the task wrote it, does not start on Node 22.23 ("Cannot find module …/deploy/test": a directory is read as a module there); that is not a failure of a test. A first run at 01:56 had one failure, `app/serve.json is read as the specification…`, expecting `app.needs` to be `['design-system']` and finding `['design-system', 'dashboard/src']`: `deploy/workers.json` and `deploy/test/app.test.mjs` were being changed by `deploy/`'s own builder during that run (both written at 01:56:01, to export `dashboard/src` for this app's build); the rerun at 01:57 is the 189 |

Not run: the suites against a deployed viz; Safari and Firefox; a real phone; 200% zoom.

### Mutants of the dashboards change

`VIZ_MUTANT_DIR=<scratch>/app-dash/mutants node e2e/mutants-dashboards.cjs` copies the app to
the scratch area, breaks one property at a time there, runs the checks the mutant names (the
whole unit suite; sections of `e2e/dashboards.cjs` on a build of the copy; `e2e/prod.cjs`) and
restores the file. Nothing is edited in the shared tree. The record is
`e2e/measurements/mutants-dashboards.txt` (01:32 UTC, on the source as it was then; the two
later source changes are a series' name and a reserved line, in neither a mutant's text).
**23 of 23 killed, none survived.** Where two kinds of check are named, each caught it alone.

| Property | Mutant | Caught by |
|---|---|---|
| The key | It is sent in the address of the dashboards list (`?key=`) | unit (`the key goes in the Authorization header of every request and in no URL or body`) and e2e (`the key is in no address…`) |
| | It is sent in the address of a dashboard | unit and e2e, the same two |
| | The dashboard page keeps the client, key included, in `sessionStorage` | e2e (`the key is kept where it was before this change and nowhere else…`) |
| | "Open in Explore" carries the key in its address | e2e, the same check (it finds the key in the page: the link's address) |
| Six in flight | The limiter starts every request at once | unit (10 tests) and e2e (the server's count of requests it is answering: 6 at most) |
| | The limit is twelve | unit (7) |
| | A place that frees lets one too many start | unit (6) |
| | The client sends past the page's limiter | unit (`ten requests from two clients: six are sent…`). The dashboard's own limiter still holds its six, so no e2e check can see this one |
| | The dashboard has no limiter of its own | unit (the store's own count). The client's limiter still holds the page's six: no e2e check can see this one either |
| Superseded | An answer for an earlier range is delivered to the panel | unit (8, among them a request that ignores its abort and answers after the new one) and e2e |
| | A new range does not cancel the requests of the one before | unit (5) and e2e (`changing the range again cancels the requests of the range before…`) |
| | Leaving the dashboard does not cancel its requests | unit and e2e (`leaving the dashboard aborts its requests in flight…`) |
| | While a new range waits, the old answer is shown as if current | unit and e2e (`…says "Showing the previous range"…`) |
| | "The last hour" is dropped from a dashboard's address (it would then mean the dashboard's own range) | unit and e2e |
| Isolated | One panel's failure cancels the whole load | unit (6) and e2e (the suite stops at a 30 s wait: the other panels never settle) |
| | One panel's failure takes the page down | e2e (stops at the same wait) |
| | A failed panel shows nothing | e2e (`one panel's query is refused: that panel shows the API's message…`) |
| | A failure is recorded on every panel | unit and e2e |
| Kind | Every kind counts as drawn (a heatmap gets an empty body) | unit and e2e |
| | A heatmap is drawn as a line chart | e2e (`a heatmap is not drawn as anything else: no plot, no figure, no table…`) |
| | A spec is drawn without the model's validation | unit and e2e (stops: the page never says the spec is invalid) |
| | A panel that is not drawn does not say so | e2e (two checks) |
| Served | `/dashboards` is not in `serve.json` | unit (`lists every route of the router as a document`) and `e2e/prod.cjs` |
| Reload (D109, 2026-12-24: 2 of 2 killed) | A failed panel does not keep the place of its text form, so what is under it moves up when the failure comes | e2e (`[reload]`: the layout shift of a reload at 400 px) |
| | A figure waits one line tall, whatever its words take | e2e (`[reload]`: the same, over two days) |

What the run showed about the checks themselves: three mutants were first caught by
`e2e/dashboards.cjs` *stopping* on an element that was not there, not by a named check; the
checks were made to fail by name and those three run again alone (the note at the end of the
record). Four e2e catches are still a 30 s timeout, not a sentence. Two halves of one
condition are equivalent and were not counted as mutants: the loader drops an outcome when its
generation is old **or** its load was aborted, and a superseded load is always both (removing
either half alone changes nothing; removing both is the first "Superseded" mutant). No mutant
breaks the model's escaping of a variable's value: that is `../dashboard/`'s own property and
its own mutants; here one e2e check sends a hostile value through the address and reads the
query that was sent.

### Speed (dashboards)

**Measured here**, by `e2e/measure-dashboards.cjs`: the built app on the mock, 4x CPU slowdown
and Fast 4G (165 ms latency) as `e2e/measure.cjs` sets them, 20 runs a layout, the 75th
percentile with the median and the worst run in brackets; milliseconds, layout shift as a
score. One run is a fresh tab: the list is loaded, "Services overview" (12 panels, 14 queries,
its own range: the last 3 h) is opened from it, and when it has drawn "1 h" is pressed. The
phone layout is 400 x 800 with touch emulation; nothing is read across a reload or another
change of document (`design-system/reviews/system-v9/confirmation.md`), every run checks that
the pointer is coarse, and layout shift is given with **every** entry counted, those the
browser marks as following input included. The figures are the application's, not the
system's fixture page.

| What | Limit | desktop, before the fix | desktop, after the fix | desktop, final build | phone, after the fix | phone, final build |
|---|---|---|---|---|---|---|
| Opens a dashboard from the list: the page with its name, intent and waiting region is painted (`viewChange`) | 100 ms | 91 (77, 106) | 77 (69, 113) | 87 (73, 174) | 98 (87, 164) | 108 (95, 145) |
| That press, as the browser reports it (Interaction to Next Paint) (`viewInp`) | 200 ms | 88 (72, 104) | 72 (64, 104) | 88 (72, 160) | 96 (80, 152) | 112 (88, 144) |
| The first panel answered: its body arrived to painted (`firstPaint`) | 100 ms | 48 (33, 73) | 40 (34, 160) | 44 (30, 74) | 41 (31, 137) | 38 (32, 64) |
| The slowest of the twelve panels on that load: body arrived to painted (`paintWorst`) | 100 ms | 197 (145, 263) | 180 (144, 336) | 168 (100, 326) | 144 (72, 202) | 156 (76, 266) |
| Presses "1 h": the first request of the new range is sent (`rangeSend`) | 100 ms | 66 (49, 91) | 54 (47, 70) | 62 (54, 104) | 72 (63, 118) | 71 (62, 103) |
| Presses "1 h": the frame in which all twelve panels are marked waiting and say "Showing the previous range" (`rangeBusy`) | 100 ms | 148 (122, 172) | 127 (122, 191) | 165 (132, 453) | 159 (134, 237) | 155 (130, 260) |
| That press, as the browser reports it (`rangeInp`) | 200 ms | 160 (128, 184) | 144 (128, 200) | 168 (136, 448) | 160 (136, 232) | 152 (128, 256) |
| The slowest of the twelve panels of the new range: body arrived to painted (`rangePaintWorst`) | 100 ms | 107 (77, 189) | 72 (45, 93) | 83 (68, 131) | 85 (62, 113) | 72 (53, 96) |
| Layout shift from the press on the list until the dashboard has drawn, every entry counted (worst run) (`clsView.all`) | 0.05 | 0.0095 (0.0095) | 0.0095 (0.0095) | 0.0032 (0.0032) | 0.0000 (0.0000) | 0.0000 (0.0000) |
| Layout shift from the press on "1 h" until every panel has drawn, every entry counted (worst run) (`clsRange.all`) | 0.05 | 0.2836 (0.2864) | 0.0008 (0.0010) | 0.0009 (0.0011) | 0.0010 (0.0010) | 0.0011 (0.0011) |
| Context, no budget: press to the panels standing in their places (the spec has arrived: one round trip at 165 ms latency) (`panelsShown`) |  | 425 (396, 461) | 403 (378, 514) | 400 (380, 494) | 423 (407, 550) | 425 (396, 528) |
| Context: press to the first answered panel painted (`firstVisible`) |  | 651 (620, 697) | 624 (587, 731) | 628 (590, 749) | 636 (613, 804) | 642 (630, 778) |
| Context: press to all twelve panels painted (`allPainted`) |  | 1497 (1398, 1620) | 1423 (1315, 1739) | 1448 (1300, 1813) | 1302 (1264, 1569) | 1349 (1287, 1647) |
| Context: press on "1 h" to all twelve painted (`rangeAllPainted`) |  | 882 (835, 1122) | 830 (803, 917) | 841 (819, 1373) | 832 (793, 939) | 834 (781, 1196) |
| 1-minute load at the samples (median); samples above 4 | | 1.12 to 3.33 (1.85); 0 of 20 | 1.66 to 3.24 (2.32); 0 of 20 | 1.96 to 4.05 (3.42); 2 of 20 | 1.00 to 2.09 (1.83); 0 of 20 | 3.71 to 6.01 (4.82); 20 of 20 |
| Judged by the load rule | | yes | yes | yes | yes | **no: timing rows not judged** |
| When (UTC), calibration task | | 01:12, 344 ms | 01:17, 334 ms | 02:02, 332 ms | 01:24, 336 ms | 02:04, 442 ms |
| Runs void; the page stayed where it was scrolled on the range change | | 0; 20 of 20 | 0; 20 of 20 | 0; 20 of 20 | 0; 20 of 20 | 0; 20 of 20 |

Five runs, and why. The desktop layout was measured once (01:10), which found two rows over
their limit and a layout shift of 0.28 on a range change when every entry is counted; **one
fix was made** (the head's meta keeps one place for both of its wordings, need D7) and
both layouts were measured after it (01:14 and 01:21). Two small changes followed (an
unlabelled series is named by the dashboard's word for its query; the "Text form" line keeps
its place before the first answer), so both layouts were measured once more on the final
build (01:59 and 02:02). The machine was not quiet: another session's `e2e/measure.cjs` ran
during the whole of "desktop, after the fix" and from 13 s into "phone, after the fix" (I
waited for it to end before each run, 13 minutes the first time, and it was started again
after my check), and `deploy/`'s tests ran during the final runs. **The final phone run was
taken at a load of 3.7 to 6.0 and its timing rows are not judged**; its layout shift is.

**Met** (in every judged run): opening a dashboard paints its page within 100 ms (77 to 98;
the worst single runs are 106 to 174); the first panel is painted 40 to 48 ms after its body
arrives; the first request of a new range leaves 54 to 72 ms after the press; Interaction to
Next Paint is 72 to 96 ms for opening and 144 to 168 ms for the range (limit 200; single runs
reached 232 on the phone, and 448 once on the desktop at a load of 3.4 to 3.6); layout shift is
0.01 at most on opening and 0.001 on a range change after the fix, with every entry counted,
at both layouts; the page stays where it was scrolled on a range change in 100 of 100 runs.

**Open, over the limit:**

1. **The slowest panel of twelve is painted 144 to 197 ms after its body arrives** (limit
   100; the median panel takes 5 to 7 ms). Six answers arrive together (six are in flight)
   and each chart is built by the design system's chart script in the task that receives it
   (its model, its SVG, its legend table), so the last of a burst waits for the others: the
   slow ones are always charts (`errors_by_service`, `latency_by_service`). No fix was tried.
   The candidate is not to build a chart that is off screen in the same task as those on
   screen (build it when the page is idle or when it nears the viewport); it changes what an
   off-screen panel's head may say about a chart not yet redrawn, which is a design decision,
   and it needs the harness to time the drawing separately. After the range change the same
   row is 72 to 107 (met in three of four judged runs).
2. **The frame in which all twelve panels say they are waiting comes 127 to 165 ms after the
   press** (limit 100, if that frame is what "show the region's waiting state" means; the
   request itself leaves in time, and the pressed segment is painted by the system's press
   script at `pointerdown`). The fix that was tried, keeping the head's height, took the
   relayout of every panel out of that frame (148 to 127 on the desktop in the next run; 165
   in the final one, at a higher load) and did not bring it under the limit. What remains is
   the router's navigation, the model's `resolve` (which hashes the spec for its revision on
   every call) and twelve panels rendering again; none was profiled.

Not measured: the list's search (a round trip), a change of variable, the "Panels | Text"
switch, the first load of `/dashboards?id=…` as a document, and anything on a real phone or
behind the gateway.

### Known risks (dashboards)

- **Over HTTP/1.1, six slow queries hold every connection the browser gives the origin.**
  Seen while capturing the review images on `vite preview` with a 20 s artificial delay: a
  dashboard opened as a new document waited 19 s for a font (the preview server makes the
  browser revalidate it) behind its own six queries. Behind the gateway (HTTP/2, assets
  served `immutable`) connections are not the limit and nothing is revalidated; it was not
  tried there. A limit of five, or the mono font preloaded as the sans is, would remove it
  locally.
- **The shell grew by 29.7 kB to 175.7 kB of 200 kB.** The dashboard model is in the entry
  chunk (so that opening a dashboard from the list costs no chunk load); the next view of this
  size does not fit, and one of them will have to be a lazy chunk.
- **A page of twelve panels is long** (3,335 px at 1440 px, 8,173 px at 400 px for "Services
  overview"): every chart carries the system's legend table (need D9).
- **The app now imports `../dashboard/src`**, so a build of the app needs that directory
  beside it ("Needed from deploy/ (dashboards)").
- **One step for every panel** (30 s over 3 h): a stat's "last value" is the last 30 s step's,
  and a table reduces 361 points a series where one instant query would do.
- The mock's "changed by" and "changed at" are fixed values; on the real stack every
  dashboard was changed by the key that seeded it. `state` is always `null` on both.
- The phone layout's timing on the final build is not judged (above).

### Needed from deploy/ (dashboards)

`deploy/` was not edited.

- **`serve.json` lists a fifth document, `/dashboards`.** Nothing else in it changed. The
  gateway's tests pass with it (above); `deploy/README.md` asks that `serve.json` and
  `deploy/` change together (its item 6), and this is that change's other half.
- **A dashboard is `/dashboards?id=<id>`: the query string must reach the document**
  unchanged (it does in `e2e/prod.cjs`'s server, which follows `serve.json`), and
  `/dashboards/<anything>` stays the JSON 404.
- **The app's build needs `dashboard/src`** next to `app/` and `design-system/` (it is
  imported by relative path, with no build step of its own). `deploy/`'s builder had already
  added it to `deploy/workers.json` (`app.needs`) in their working tree when this was written.
  Since D139 it needs two files of `contracts/` as well (`dry-run.ts`, `time.ts`): the mock reads a request with them.
- The policy is unchanged: the dashboards views add no inline script and load nothing from
  another origin; they do set style attributes (a reserved table's row count), which the
  policy's existing allowance for inline styles covers.

### Needed from the design system (dashboards)

Nothing under `design-system/` was edited. Where the views needed something the system does
not have, the closest existing thing is used and the rule that fills the gap is in
`src/app.css` (five rules, token values only) or in `src/dashboards/PanelView.tsx`.

| # | What the views needed | What the app does meanwhile |
|---|---|---|
| D1 | **The tenant in the navigation folds.** `span.vz-nav-end` is not `flex: none; white-space: nowrap` as the links are; with a fifth item ("Dashboards") a tenant name wrapped onto two lines at 400 px instead of the strip scrolling | One rule in `app.css` gives the span what the links have |
| D2 | **Grid spans other than 3, 4, 6 and 12.** The dashboard model gives a span in twelfths (1 to 12) and a grid item any width; `vz-grid` has `data-span` 3, 4 and 12 and a default of 6 | A span is rounded to the nearest the grid has (`gridSpan`): 5 to 8 are 6, 9 and more are 12 |
| D3 | **A panel's foot**: where a panel's own text form and its links go. Panel has a head, a description and a body; Chart has a text form of its own (sentences in `vz-text-form`), and nothing says where a link out of a panel stands | Under the body: `vz-details` "Text form", then `vz-links`. With a coarse pointer both are 44 px tall and do not overlap (measured, `e2e/dashboards.cjs`) |
| D4 | **A digest as text.** The model's digest is preformatted (a markdown table); `vz-text-form` styles a list of sentences | It is a `pre` in `vz-query` (the code well, which scrolls sideways); a text note's digest wraps (`.vz-query.is-prose`) |
| D5 | **A panel of a kind that is not drawn**: no pattern for "this exists and is not shown as a picture" | A `vz-secondary` sentence, then the digest. No mark: it is not an error |
| D6 | **Reserving a stat's and a table's height before their data.** "Before its data arrives a panel reserves its body's final height (… a table from its row count)", with no class or property for either | A hidden `vz-stat` with a figure and a context line; `.panel-rows` (`min-height` from `--strip`, `--row` and a `--rows` property) |
| D7 | **"Showing the previous query" in a narrow panel.** The note makes the meta longer; in a three-column panel it wraps and the head grows, so every panel under it moves when a wait begins and again when it ends (measured: a layout shift of 0.28 on a range change, counted with the entries the browser marks as following input) | Both wordings of the meta lie in one grid cell sized by the longer (`.meta-hold`); the note replaces the step and age instead of joining them, and the previous range is its `title` and its text for a screen reader. Measured after: 0.001 |
| D8 | **Thresholds on a chart from an application.** The chart can draw markers and thresholds in the system's previews; nothing documents how an application hands it one | Not drawn ("Not implemented") |
| D9 | **A compact legend.** Every chart has the legend as a table of toggles; six charts, four stats and two tables make a page 3,335 px tall at 1440 px, much of it legends. The model has `legend: list | table | hidden` | The legend is always the system's table |
| D10 | **A dashboard's controls**: no pattern for a range and variables together | `RangeControls`, then a `vz-grid` of fields: the range (six columns) and each variable (three) |
| D11 | **`tools/shots.mjs` captures with `fullPage`**, and `.vz-chart` is `content-visibility: auto`: on a page taller than a few screens the charts far from the viewport are not painted in the capture | `e2e/dashboards-shots.cjs` makes the viewport as tall as the page before it captures |

### Decisions in the dashboards change

Entered in `design/DECISIONS.md` as part of D80.

## What is implemented

**Sign-in**
- A viz API key, typed into a form that stands in Explore's place, at Explore's address, until
  a key is accepted: a shared link opens what it names once the reader has signed in.
- The key is checked with control's `GET /api/v1/control/whoami` (which any valid key may
  ask). A key the API refuses (401) is said at the field; a valid key without the `read`
  scope is refused with its tenant and scopes named (the query API checks `read` literally;
  `admin` is not `read`); an API that does not answer is said as that, and nothing is stored.
- **Where the key lives:** in the page's memory and in `sessionStorage` (`viz.key`), beside
  what the API said the key is (`viz.identity`: tenant, key name, kind, scopes; no secret).
  A reload stays signed in; closing the tab forgets; another tab is not signed in. It is never
  in `localStorage`, a cookie, a URL, a query key or a log line, and it is sent only as an
  `Authorization` header to the origin the page came from. The field has no `name` and the
  form's method is POST, so the key cannot reach an address even if the script fails; the
  policy's `form-action 'none'` then blocks the post as well.
- A tab that holds a key starts signed in and sends its query at once, while the API is asked
  again who the key is; a refusal then removes the key and shows the form, which says "The
  API no longer accepts this tab's key". A tab without a key asks first, because the
  development mock needs none. If the API does not answer, a tab with a key carries on (each
  query says whether the key is accepted) and a tab without one gets the form and "Ask the
  API again".
- A query answered 401 or 403 in the middle of a session says what happened to the key, and
  its button, "Sign in again", forgets the key and shows the form.
- The token the app before this one kept in `localStorage` (`viz.settings`) is removed on
  start and never sent.
- Settings (a page, `/settings`): whose key this is (tenant, key name with its public part
  `viz_<keyId>_…`, kind, scopes), Sign out, the theme, the API's address and version. The
  navigation shows the tenant as text.

**Explore**
- The page is the system's: navigation, page head, a stack of controls, one panel. The query
  editor sits in the system's query well beside Run query, the view's one blue button; under
  it the ranges one press away ("Last 15 min, 1 h, 6 h, 24 h, 7 d" as one segmented control),
  Show earlier and Show later; then the time range, the step and the unit as labelled fields.
- Query editor: one ink (the system does not colour tokens by type), errors underlined in
  `status-critical`, autocomplete of metric names, label names and label values from the API,
  bounded by the page's time range; it scrolls sideways instead of wrapping; `Ctrl/Cmd+Enter`
  runs. The editor owns the text being typed: the page reads it when the query is run, so a
  keystroke renders no React component. With a coarse pointer the well is 44 px tall with
  body-size text, which the editor inherits.
- Time range: two typed fields, From and To, in the system's forms ("18 Nov 09:16", "09:16"
  for today, "now", "now - 6 h"; also ISO dates), with a help line that echoes what was read,
  its length and the zone, once ("Read as 18 Nov 09:30 to 12:30, 3 h, UTC+1."). A field that
  cannot be read keeps the range, is marked, and says what it takes. No browser date picker.
  Times are in the device's zone. The step is typed as a duration in any form ("30 s",
  "1 min", "5m") and echoed in the system's; empty is automatic, and the help line says what
  that is now.
- URL state: `q`, `from`, `to`, `step`, `unit`, `view` as flat search params (defaults
  omitted), in the forms they always had (`now-6h`, an epoch in milliseconds, `1m`), so old
  links stay good. Credentials are never in the URL.
- Run query: while a query runs the button is `aria-busy`, keeps its pressed fill and ignores
  further presses. Waiting follows the system's table: nothing new under 400 ms; then an
  unmeasured `vz-progress` line ("Waiting for the query." and the running time) until the frame
  that draws the answer (D118c); Cancel from 2 s, wired to the request's `AbortSignal`; from 10 s "Still waiting for
  the query." and the cheaper range as a control; at 60 s the request is stopped and the line
  says so, with Retry. **The line lies over the strip of words every form of the result starts
  with** (a chart's strip above its plot, right of the value axis; a table's caption): nothing
  is reserved for it and nothing moves. The mock reports nothing measurable, so there is never
  a bar.
- **The panel describes the data on screen** (`src/lib/describe.ts`): its title is "Query
  result" with the result's query (heard by a screen reader, and used by the chart for its
  accessible name and its text form), a line under the head shows that query, and the meta
  states the range that is drawn, its step and its age ("18 Nov 09:30 to 12:30 · every 15 s ·
  updated 12 s ago"; "just now" under 5 s). While the result is not the answer to the current
  request (a query waits, was cancelled, stopped at 60 s or failed, or the range changed) the
  meta starts with "Showing the previous query" (or "time range"). The head and the query
  line keep their place while nothing is drawn, so nothing moves when a result lands.
- **Chart: the system's** (Chart component). At most eight series in colour, in the system's
  slots (1 to 4 solid, 5 to 8 dashed), given by size as series first appear and kept while a
  series stays on screen; the rest are one Other band and one legend row that opens 20 at a
  time and lets up to three members be picked out in ink; "Colour the eight largest" is
  offered only when one of the eight largest is not coloured (D73). Direct labels in a gutter
  at the right, each joined to its own line, or none (and none below 640 px). The unit once
  on the axis and once in the legend's head; ticks and figures bare, figures with three
  significant digits and their decimal points in line; the unit is the one the typical value
  reads in (D118b). Gaps drawn as gaps. The readout is one line
  under the plot (time, the nearest series, the highest), by pointer, touch drag or arrow
  keys; a legend row is a toggle for every pointer, and the legend is one tab stop with arrow
  keys. Zoom in and Zoom out, a drag across the plot, plus and minus zoom **within the
  result**; while the chart is zoomed, "Query the chart's range" (beside Show later, its
  place kept) asks the API for that range itself and puts it in the address. The colour map
  is kept for the tab's session, so a reload reproduces the colours.
- The chart reserves its height: it sets its legend's rows and note lines on itself whenever
  it draws, and the app remembers them for the tab (`viz.chart.reserve:explore`), so the next
  load reserves the same height before its data arrives.
- An error after a result was drawn is the chart's error state: the message lies over the
  plot at its height, the legend keeps the previous figures, inert, with hollow swatches, the
  head says "Showing the previous query", and the text form says first that the latest query
  failed. An error with nothing drawn takes the plot's place and states no age.
- Forms of the result, one segmented control in the panel head: chart; table (the latest
  value of each series, one column per label that tells the series apart, the value in the
  chart's unit and number format, sortable, opening highest value first; the caption says how
  many rows of how many and in what order; 50 rows, then "Show 50 more"); text (the chart's
  own text form: the same model as the plot, the legend and the readout, with the step said
  as it is); JSON (the API's answer, with its size and the time it took). The chart stays laid
  out and drawn while another form is shown. The URL's `view` follows 300 ms after the last
  switch (on `pagehide` at once). **The page stays where it was scrolled to** when the address
  follows a change of form, range, step or unit (the router's default for a navigation is the
  top of the page, which on a phone, where the forms are below the first screen, threw the
  reader back to the top 300 ms after every change of form: found by the speed runs, fixed,
  checked at 400 px).
- The table's rows (names, the latest value and its time for every series) are prepared in
  idle time after a result has been painted, so that neither the result's first paint nor the
  change to the table pays for them; a table asked for before that is prepared at once
  ("Speed", the table's rows).
- States: before any query, the system's first-run block (what will appear, two steps, and on
  the mock five example links); empty ("No series matched", what was asked and between which
  times, "Show the last 24 h"); error; a warning the API sent with a result as a banner.
- The error state says who answered and what to do (`src/api/errors.ts`), as before: the
  API's own error type and status only for its own envelope; advice by kind (the key; a step
  too small for the range, with "Use the automatic step"; each limit by name; PromQL viz does
  not run; the time limit; a busy API with its tries); a parse error with "Go to character N".
- A busy answer (429, 502, 503 other than the time limit) is asked again after its
  `Retry-After`, else after 1, 2 and 4 s, at most three times and never past the 60 s stop;
  the waiting line says so over the previous result.
- The range-query body is read as it arrives into Float64Arrays (`src/api/matrix.ts`), exact
  for every number (property-tested against `JSON.parse`); the chart is handed plain arrays
  with `null` gaps, which is what it takes.
- The `X-Viz-*` cost headers are kept with each result (`cost`); nothing shows them yet.

**Shell**
- `vz-nav`: the name, Explore, Help, then the tenant and Settings at the right. A skip link.
  Light and dark follow the system setting; the choice (System, Light, Dark, on the Settings
  page or in the command palette) sets `data-theme` on the root, is stored in localStorage,
  and is applied before first paint by a script file of its own.
- Command palette (`Ctrl/Cmd+K`, or the button on the Help page): the system's menu with a
  labelled field above it, in a native dialog with the scrim.
- Help page: what Explore does, the keyboard, API keys.
- While the API cannot be reached, one banner at the top says so, what is on screen stays,
  and the page asks again every 10 s by itself.
- A page in which something throws (a component, or the chart's script on a result it cannot
  draw) shows "This page stopped working", the message and "Load the page again"; the
  navigation stays and another page works.
- Focus never falls to the document when the control that had it goes away
  (`src/lib/focusKeeper.ts`): Cancel hands it to Retry, a removed button to the control named
  in its `data-focus-after`, the sign-in form to Run query.

**The build**
- `npm run build` writes `dist/`: `index.html`, `favicon.svg`, and `assets/` holding, each
  with a content hash in its name, the shell script, the editor chunk, the stylesheet, the
  theme script and the two fonts. `index.html` has no inline script and no inline style and
  asks for nothing from another origin.

## What is mocked

`mock/` serves the Prometheus API from data that is a pure function of (series, time):

- 328 series: `http_requests_total{service,route,status}` (36),
  `http_request_duration_seconds_{bucket,sum,count}` (48 + 8, 12 `le` buckets),
  `pod_cpu_usage_cores` and `pod_memory_working_set_bytes` by pod (12 each), `up` (12), and
  the 200 `viz_synthetic_series` gauges of the speed harness's 200-series case.
- 15 s scrape grid, data from 2026-01-01 UTC. Counters are exact prefix sums of a 24 h
  increment table, so they are monotonic and repeat daily. The histogram count equals the sum
  of the request counters.
- Built-in events: `checkout` degrades for 12 minutes from minute 40 of every third hour; pod
  `checkout-6b7f9-x2k4p` has no samples for 12 minutes from minute 50 of every even hour (a
  real gap); rare one-sample CPU spikes.
- PromQL subset: selectors with `= != =~ !~` and `offset`; `rate`, `irate`, `increase`,
  `delta`, `{avg,min,max,sum,count,last}_over_time`; `sum avg min max count topk bottomk
  quantile` with `by`/`without`; `histogram_quantile`; `abs ceil floor round clamp_min
  clamp_max time vector scalar`; arithmetic and comparison operators, `bool`, one-to-one
  `on`/`ignoring`. `rate`/`increase` use Prometheus' extrapolation; 5 minute lookback;
  11,000-point limit, counted as the real engine counts it.
- Not in the mock: subqueries, `and/or/unless`, `group_left/right`, `@`, native histograms,
  most other functions. These return a 422 `unsupported` error that says so (as the real API
  answers PromQL it does not run); a function that does not exist is 400 `bad_data`. The
  editor's linter knows full PromQL, so it will accept queries the mock rejects.
- Its HTTP surface is the real API's, checked request by request by `e2e/contract.cjs`
  ("Mock and real API"): methods and statuses per endpoint, error types and wording (with
  the line and column of a query that does not parse), `WWW-Authenticate`, the `X-Viz-*` cost headers (most are 0:
  the mock reads no files), CORS, gzip with `Vary: Origin, Accept-Encoding`, sorted label sets, label endpoints bounded by `start`
  and `end`, the query-size and nesting limits, times and steps in whole milliseconds, and,
  with `--require-token` / `--readless-token`, the 401 and 403 answers. Values agree with
  the real API's for the same data to 1e-9 relative (the seed writes the mock's own data).
- It fails on request as the real API (or what is in front of it) fails, for the error
  states: `GET /__mock/fail?kind=<k>&count=<n>` makes the next n query requests answer
  `busy` (503 `unavailable` "the query service is busy; retry", `Retry-After: 1`),
  `storage` (the same with "a storage component did not answer"), `config` (an unreadable
  limits record: 503, `Retry-After: 30`), `gateway` (deploy/gateway's 502), `timeout` (503
  `timeout`), `ratelimit` (a 429 with `Retry-After: 10` and no envelope: not the viz API) or
  `platform` (a 503 HTML page with no `Retry-After`: what the platform sends when a Worker
  fails; training knowledge, not verified). `/__mock/warn` adds `warnings` to the next
  answers, which the viz API never sends. A delay longer than the query's time limit (30 s,
  or a `timeout` parameter) is answered 503 `timeout`, as the real API does.
- control's dashboard read routes (`mock/dashboards.ts`): `GET /api/v1/control/dashboards`
  (`q`, `tag`, `owner`, `deleted`, `limit`, `cursor`) and `GET /api/v1/control/dashboards/<id>`
  (`view=spec|outline|resolved` with `var.<name>`, `revision`), with control's statuses,
  problem bodies and wording (401, 403 `missing-scope`, 404, 400 `bad-view`, `bad-limit`,
  `tenant-not-accepted`) and the `ETag`. Four dashboards over the mock's series: **Services
  overview** (twelve panels: four stats, six charts, two tables), **Service: rate, errors,
  duration** (a `query` variable and an `enum`), **Pod capacity** (an explicit grid with a
  heatmap and a text note, a query viz does not run, a query that matches nothing) and
  **Checkout path** (one fragment used twice). Validation, resolution and the revision hash
  are the model's own (`../dashboard/src`). **Not in the mock:** every write (answered 405;
  the real API takes them), revisions and proposals; each dashboard has one revision, and who
  changed it and when are fixed values. `real/seed.ts` creates the same four specs in the real
  control plane, and `e2e/contract.cjs` compares the answers.
- control's `GET /api/v1/control/whoami`, which sign-in asks: the identity
  (`{ tenant: "viz-mock", subject, kind, name, scopes, mayApply }`, and the mock's own
  `mock: true`) for any valid key whatever its scopes, or control's problem body with 401
  (`application/problem+json`, `WWW-Authenticate: Bearer realm="viz"`). Without
  `--require-token` the mock needs no key and answers for a key of its own, so the app opens
  without sign-in in development (that key has `read` and `dashboards:read`). With
  `--require-token` the key has `read` only, as the real stack's `app-read` key; with
  `--dashboards-token` a second key has `read` and `dashboards:read`; with `--readless-token`
  that key is told who it is and has the `write` scope only. The shapes are the real control's, seen on the local stack
  (`e2e/real.cjs` signs in against it).

## The real viz API, locally

The app runs against the real API: the write path, the query Worker and the control plane,
put behind `deploy/gateway` in one script (`real/worker.ts`, `real/wrangler.jsonc`) and served
by `wrangler dev --local`. Nothing is deployed and nothing reaches Cloudflare: the Cloudflare
credentials are removed from wrangler's environment and every binding is local.

```sh
node real/stack.mjs start     # wrangler dev --local on 127.0.0.1:8851; provisions tenant viz-app-e2e through the
                              # gateway's one-time bootstrap (control's Tenant.provision) and creates the keys
                              # app-read [read], app-write [write] and app-dash [read, dashboards:read]
node real/stack.mjs seed      # real/seed.ts: 13 Remote Write requests (snappy protobuf, through edge), 472,360
                              # samples: every series of the mock, sample for sample, 08:00 to 14:00 UTC on
                              # 2026-11-18 (counters, a classic histogram, gauges with a 12-minute gap, `up`,
                              # and the 200 `viz_synthetic_series` gauges); then the mock's four
                              # dashboards, created through control's POST /api/v1/control/dashboards
VIZ_API_TARGET=http://127.0.0.1:8851 npx vite preview   # the app on it; sign in with the read key (real/.wrangler/keys.json)
node real/stack.mjs stop
```

Everything it writes is under `real/.wrangler/` (git-ignored): the local Durable Object, R2,
KV and queue state, the log, and `keys.json` (mode 0600). Keys are never printed. The seeded day is
fixed and this stack's clock is the machine's, so two settings differ from a new tenant's in production:
`INGEST_LIMITS` lets edge accept any timestamp (the day is older than edge's one-hour acceptance
window), as `query/test/wrangler.jsonc` does; and the seed sets the tenant's retention to ten years,
the longest control allows, because maintenance deletes a day older than the default 30. The queues
are real (local): segments are sealed and flushed to Parquet, so queries read lake files and
shard tails. **`wrangler dev` reloads when the source of the components changes**, so the
"real API" is the working tree of `query/`, `edge/`, `control/` and the rest as they are at
that moment, other engineers' edits in progress included (two appeared while this change was
being checked: a new cost header, and a gateway `/healthz` that also asks the ruler and MCP
backends, which this local stack does not include; `real/stack.mjs` and `e2e/lib.cjs` now
count the stack as up when ingest, query and control answer).

## Mock and real API

Found by sending the same requests to both (`e2e/contract.cjs`: 60 requests, 82 checks; the
real answers are kept in `e2e/measurements/contract-real.json`) and by running the app on
both (`e2e/real.cjs`). "Mock" is the mock as it was before the change that found the
difference. The first column says which pass found it: 1 and 2 are the two changes of 2026-11-19, 3
is the move to design system v9 (2026-11-26).

| Pass | Where | Real API | Mock (before) | Done |
|---|---|---|---|---|
| 1 | Authentication | every `/api/v1/` path needs a key with the `read` scope: no key 401 `unauthorized` "missing API key", a wrong one 401 "invalid API key", both with `WWW-Authenticate: Bearer realm="viz"`; a key without `read` 403 `forbidden` "API key lacks the read scope" | no key needed; `--require-token` gave 401 "missing or invalid bearer token" with no challenge, and no 403 | app: the error state says what to do with the key and its button opens Settings (it said "Change the query"); mock: the same answers in `--require-token` mode, plus `--readless-token` for 403 |
| 2 | Authentication, as a person reads it | a missing key and an unknown key are both 401 | (same) | app: a 401 with no key in Settings now says "No API key is set" (it said the API "did not accept the API key"), and the shell's banner tells the three cases apart (it said "rejected the credentials" for all of them, a missing key and a key without the read scope included) |
| 1 | Busy | 503 `unavailable` with `Retry-After: 1` (a storage component, a leaf), `Retry-After: 30` (an unreadable limits record); the gateway answers 502 `unavailable` with `Retry-After: 1` when the Worker throws | never | app: retries a busy answer after its `Retry-After` (else 1, 2, 4 s), at most three times and never past the 60 s stop; the waiting line says what happened and when it asks again; the error state after the last try says how many tries over how long |
| 2 | Busy, the isolate's byte budget | "the query service is busy; retry" now carries `Retry-After: 1`: `query/src/index.ts` sends it with every `unavailable` since 2026-11-19 | no `Retry-After`, as the real API answered when the mock was written | mock: `Retry-After: 1`; the no-`Retry-After` path (the app's own 1, 2, 4 s) is now exercised by `kind=platform`, a 503 page with no envelope, which is the only busy answer without one the app can meet |
| 1 | Rate limit | never 429 (not in `query/`); a rate limit in front of it (Cloudflare) would send one, with `Retry-After` and no envelope | never | app: 429 is "busy", retried after `Retry-After`, the line says "limiting requests"; mock: `kind=ratelimit` (marked as not the viz API) |
| 1 | Time limit | 30 s (`timeoutMs`), lowered by `timeout`: 503 `timeout` "query timed out", no `Retry-After` | no limit | app: not retried; the advice names the time limit; mock: the same 503 at 30 s or at `timeout`; `stall=1` delays as a stalled connection (the app's own 60 s stop) |
| 1 | Query limits | 422 `execution` "query exceeded limit max_query_bytes …", "… max_depth …" and the other limits | a 25 KB query was a 500 "Maximum call stack size exceeded"; no depth limit | mock: both limits, same words |
| 2 | Query limits, as a person reads them | each limit names itself (`max_query_bytes`, `max_depth`, `max_output_points`, `max_samples`, …) | (same) | app: the advice depends on the limit; it told a person whose query text was over 16 KiB to "narrow the time range or select fewer series" |
| 2 | Too many points | 400 `bad_data` "exceeded maximum resolution of 11000 points per timeseries" when ⌊(end − start) / step⌋ > 11,000 (`engine/query` `check_range`): exactly 11,000 steps, 11,001 points, are answered, as in Prometheus (since D138; refused before) | counted on the unrounded seconds | mock: counted as the real engine counts; app: the advice is about the step ("The step is too small for this time range …") and the button clears it ("Use the automatic step"); it said "Change the query" and offered "Run the query again", which is refused again |
| 2 | Times and steps | start and end rounded to the millisecond on the digits (the fourth decimal rounds half up), RFC 3339 cut after the millisecond, the step floored to a whole millisecond (0.4 ms is a step of 0: 400), evaluation on a grid of whole milliseconds (`1794994200.1`) | float seconds: a 0.1 s step from `1794994200.0000002` (what the app sent then) answered `1794994200.0000002`, `1794994200.1000001`, …, five points where the API gives six; a 0.4 ms step was accepted; a 0.9817 s step over 3 h was refused (the API rounds it to 982 ms: 10,998 points) | mock: the real parsing and grid; app: the window is computed in whole milliseconds, and a sample is on the grid when within 5 µs of a grid time (a tolerance of 1e-6 *steps* put the API's answers to steps of a few milliseconds off the grid, where a missing step is not drawn as a gap; at a 0.1 s step the window computed in fractional seconds was what moved the grid) |
| 1 | PromQL it does not run | 422 `unsupported` ("limitk / limit_ratio aggregations") | 400 `bad_data` "… is not supported by the viz mock backend" | app: advice "viz does not run this part of PromQL yet"; mock: 422 `unsupported` for valid PromQL it lacks, 400 for a function that does not exist |
| 1 | Parse errors | `1:48: parse error: unclosed left parenthesis (opened at 1:18)` (since D138; without a position before) | `invalid parameter "query": 1:48: parse error: …` | app: "Go to character N" goes to the API's position, and asks the editor's own parser when a message has none; mock: the real API's form and words |
| 1 | Parameter errors | `invalid parameter "step": zero or negative …`, `invalid parameter "end": end timestamp must not be before start time`, `invalid parameter "query": the query is empty` | other words | mock: the real words |
| 1 | Methods, paths, body | `query`, `query_range`, `labels`, `series` take GET and POST; `label/<n>/values`, `metadata`, `status/buildinfo` GET only (405 with `Allow`); unknown paths 404; only form bodies (a JSON body is 400) | any GET or POST; other errors | mock: the same table |
| 1 | Label endpoints | bounded by `start` and `end`; without them, all time, which reads every data file of the tenant | ignored `start` and `end` | app: every autocomplete lookup sends the page's window, widened to whole hours; mock: honours them |
| 1 | Label sets | label names sorted in every label set; series listed in label order | insertion order | mock: sorted |
| 1 | `metadata`, `buildinfo` | `{}`; `version`, `revision`, `branch`, `buildUser`, `buildDate`, `goVersion` | metadata for every metric; three fields | mock: `{}` and the six fields, plus `mock: true` (the banner) |
| 1, 2 | Cost | `X-Viz-*` headers on every answer after authentication, exposed through CORS: 28, then 29 (`X-Viz-Series-Estimate`, added to `query/src` while this change was checked, uncommitted then) | none, then 28 | app: the client keeps them with each result, shown nowhere yet; mock: the same 29 names, most 0 |
| 1 | CORS | the request's origin echoed when on the allow-list, `Vary: Origin`, cost headers exposed; never `*` | `*` | mock: the same |
| 1, 2 | Compression | gzip when the client accepts it, with `Vary: Origin` only (under `wrangler dev`) | none; then gzip with `Vary: Origin, Accept-Encoding` | mock: gzip, `Vary: Origin` as the real API sends it |
| 1 | `warnings`, `infos` | never sent: a part of an answer is refused (503), never returned as partial | never | app: the warnings banner says the result may be incomplete before the API's words; `infos` are read (not shown); mock: `/__mock/warn` |
| 1 | Values, timestamps | for the same data, equal to 1e-14 relative; times to the millisecond | equal | the contract compares values for 22 requests |
| 3 | Who the key is | `GET /api/v1/control/whoami` (control, through the gateway): 200 `{ tenant, subject, kind, name, scopes, mayApply }` for any valid key whatever its scopes; 401 `application/problem+json` for a key that is missing, malformed, unknown, disabled or expired | not served (404) | app: sign-in asks it; mock: the same route and answers, plus its own `mock: true`. Checked on the real stack by `e2e/real.cjs`, not by the contract test (it compares the query API) |
| 3 | Cost | 34 `X-Viz-*` headers: five more since 2026-11-19 (`X-Viz-Pruning`, `X-Viz-Tail-Mode`, `X-Viz-Series-Reads`, `X-Viz-Scan-Rows`, `X-Viz-Rows-Decoded`) | 29 | mock: the same 34 names |
| 3 | Compression | `Vary: Origin, Accept-Encoding` on every answer (item 8 of "Needed changes in query/", since done there) | `Vary: Origin` | mock: the same |
| 3 | Time limit, the words | `query timed out after 0.001 s (the timeout parameter)`: the limit is now said (item 4, since done) | `query timed out` | reported by the contract test as a difference of wording, not failed; the mock's words were left |
| 4 | Dashboards, the read routes (pass 4 is the dashboards change, 2026-11-27) | control's `GET /api/v1/control/dashboards` and `/dashboards/<id>`: the list (`items`, `total`, `next`), `q`, `tag`, `owner`, `deleted`, `limit`, the cursor; `view=spec|outline|resolved` with `var.<name>`; `revision`; the `ETag`; 400 `bad-limit`, `bad-view`, `tenant-not-accepted`; 404 `not-found` for a dashboard and for a revision; 401 `unauthenticated`; 403 `missing-scope` with the scopes needed and held | not served (404) | mock: `mock/dashboards.ts`, written from control's source and README and then compared: 33 requests, bodies whole (but who created a dashboard and when), and a second page by each side's cursor. **No difference found** |
| 4 | Dashboards, who may read | a key needs `dashboards:read` (or `dashboards:write`, `dashboards:apply`, `admin`); `read` alone is 403 | the mock's keys had `read` or `write` only | mock: `--dashboards-token` (a key with `read` and `dashboards:read`); without `--require-token` its own key has both. real: `real/stack.mjs` makes `app-dash` with both; `app-read` stays `read` only and is the no-permission case on both sides |
| 4 | Dashboards, PromQL the API does not run, in a panel | `limitk(3, …)`: 422 `unsupported` "limitk / limit_ratio aggregations" | 422 `unsupported` "aggregation "limitk" (not implemented by the viz mock backend)" | a difference of wording, reported and left: the panel shows the API's own words under the same kind of error on both |

## Needed changes in query/

`query/` was not edited. The list is from 2026-11-19; two items have been done there since
and are struck through; the others were not checked again. Each item is a request to the real stack (`real/stack.mjs`, tenant
`viz-app-e2e`, a key with the `read` scope as `Authorization: Bearer …`, window
`start=1794994200&end=1795005000` unless said) and its answer (`e2e/measurements/contract-real.json`
holds every answer of the last contract run). Prometheus' behaviour is training knowledge
from its source and documentation, not checked against a running Prometheus.

1. **Parse errors carried no position.** Repaired in `query/` (D138): `query=sum by (service) (rate(http_requests_total[5m])`
   answers `400 bad_data "1:48: parse error: unclosed left parenthesis (opened at 1:18)"`, and `query=foo bar` names the
   token that does not fit. The app goes to the character the API names.
2. **One step fewer than Prometheus allows.** Repaired in `query/` (D138): `query=1&step=1&end=start+11000` (11,000 steps,
   11,001 points) is answered, and refused is what has more steps, as in Prometheus.
3. **`unsupported` messages are fragments.** `query=limitk(1, up)` answers
   `422 unsupported "limitk / limit_ratio aggregations"`: no verb. Wanted: a sentence, e.g.
   "limitk and limit_ratio are not supported by viz".
4. ~~A timeout does not say the limit.~~ **Done in `query/` since** (seen 2026-11-26: "query timed
   out after 0.001 s (the timeout parameter)"). As it was written: `query=viz_synthetic_series&step=15&timeout=1ms`
   answers `503 timeout "query timed out"`; after the tenant's 30 s limit a person sees the
   same words and cannot tell a limit from a stall. Wanted: "query timed out after 30 s (the
   tenant's limit)".
5. **A top-level subquery in a range query is 422, not 400.** `query=up[5m:1m]&step=15`
   answers `422 execution "range vector is only allowed as a function argument or at the top
   level of an instant query"`; Prometheus answers 400 `bad_data` ("invalid expression type
   "range vector" for range query, must be Scalar or instant Vector"). A client switching on
   the status sees an evaluation failure for a query that never ran.
6. **The label endpoints without a window.** `GET /api/v1/labels` with no `start` and `end`
   took 553 ms and 151 ms here, against 187 ms and 74 ms with the e2e window (measured here,
   local, 4 small files, load average 11 on 4 cores); on a real tenant it reads every file of
   the tenant or is refused by the limits (`query/README.md`, "Cheap label endpoints"). The
   app always sends a window; Grafana's metric browser with no range will not. Wanted: a
   default window (the last day, say), documented. These answers also report
   `X-Viz-Samples-Loaded: 0` (known in `query/README.md`).
7. **`/api/v1/metadata` is always `{}`.** The editor completes metric names without type or
   help text on the real API. Known in `query/README.md`; listed because the app runs on it.
8. ~~Compressed answers do not vary on `Accept-Encoding`.~~ **Done since**: every answer of the
   local stack carries `Vary: Origin, Accept-Encoding` (2026-11-26). As it was written: Under `wrangler dev` every answer
   is gzip with `Vary: Origin` only. A shared cache keyed by `Vary` could hand gzip to a
   client that did not ask for it. Probably workerd's automatic compression rather than
   `query/` (not checked on Cloudflare, where the edge compresses); listed so that the
   deployed answer is checked.
9. **Nothing is said about a partial answer, because there is none.** Not a change: the app's
   warnings banner is worded for Prometheus-compatible stores that answer in part; the viz
   API refuses instead (503), which the app handles as busy.

Also seen, outside `query/` (read in the source, not run): control publishes `limits:<tenant>`
with snake-case fields (`query_max_series`, `query_timeout_seconds`, …; `control/src/ops-settings.ts`),
while the query Worker reads camel-case fields (`maxSeries`, `timeoutMs`) from the same key
and ignores unknown ones (`query/src/config.ts`), so query limits set through control never
reach queries.

An earlier draft of this list (in the session before this one) said the isolate-budget
refusal "the query service is busy" has no `Retry-After`. That was true when written and is
no longer: `query/` now sends `Retry-After: 1` with it, and the item was dropped.

## How deploy/ serves the app (D74, D75)

This section was written as a request to `deploy/` before it served the app; `deploy/` now does
(D74, merged with D75's hostnames: `deploy/README.md`, "The web app (D74)" and "The app on
vis.bitcru.sh"). The gateway serves the build at **`viz.bitcru.sh`**; on `vis.bitcru.sh` every
document is a 308 to viz (the build's hashed files are answered on both, by Cloudflare's asset layer).
`serve.json` lists **seven documents**: `/`, `/explore`, `/dashboards`, `/monitors`, `/help`, `/settings`
(a dashboard is `/dashboards?id=<id>`, a monitor `/monitors?id=<id>`) and `/connect`, which is served without
`Cross-Origin-Opener-Policy` (`keepsOpener`; "The approval page"). The build also needs
`dashboard/src` and `contracts/` beside `app/`. `e2e/prod.cjs` serves `dist/` by the same rules from a small static
server and drives the app under them, and `src/shell/serve.test.ts` fails if the router gains a route
the list lacks. The rules as first specified follow, kept as the statement `serve.json` encodes.

**What is served.** The output of `npm run build` in `app/` (`app/dist/`): `index.html`,
`favicon.svg`, and `assets/` (six files today, each with a content hash in its name:
`index-*.js`, `PromqlEditor-*.js`, `index-*.css`, `theme-*.js`, two `.woff2`; 1.1 MB on
disk). Building needs `design-system/dist`, which `npm run build` generates if it is
missing. Nothing in `dist/` is a secret or names a tenant.

**Paths.** `GET` and `HEAD` only. Every other path, and every other method on these paths,
stays exactly as the gateway answers it today (its JSON 404, or a backend).

| Path | Answer |
|---|---|
| `/`, `/explore`, `/help`, `/settings` (exactly; a query string is the app's) | 200, `dist/index.html`, the document headers below |
| `/assets/<file>` for a file that exists in `dist/assets/` | 200, that file, the asset headers below |
| `/assets/<anything else>` | the gateway's JSON 404. **Never `index.html`**: a script URL from an older deploy must fail as a 404, not parse as HTML |
| `/favicon.svg` | 200, that file, the file headers below |
| everything else (`/explore/`, `/index.html`, `/dashboards`, …) | unchanged: the gateway's JSON 404 |

The API's paths are decided first, as now (`routeOf`): no document or asset path overlaps
one (`/api/…`, `/v1/…`, `/loki/…`, `/mcp`, `/oauth/…`, `/.well-known/…`, `/healthz`), and
none may be added under `/assets/` or at the four document paths. The list of documents is
`serve.json`'s `documents`; when the app gains a page, that list gains a path and the gateway
needs it too (the unit test fails until `serve.json` has it).

**Headers on the document** (`index.html`, at each of the four paths):

```
Content-Type: text/html; charset=utf-8
Cache-Control: no-cache
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: no-referrer
Cross-Origin-Opener-Policy: same-origin
```

- `no-cache` with a validator (an `ETag`): the document is revalidated on every load, so a
  deploy is picked up by the next navigation, and a 304 costs one round trip.
- The policy, by directive: scripts only from this origin, and **no inline script** (the
  build has none: the theme script is a file); styles from this origin **and inline**, because
  the query editor (CodeMirror) writes its styles as `<style>` elements and the design
  system's chart writes its legend's column widths as `style` attributes, and neither can
  carry a nonce from a static file; images (the icon), fonts and requests (`fetch` to
  `/api/…`) from this origin only; no `<base>`; no form may post anywhere (the sign-in form
  is handled by script; this stops the key leaving if the script fails); no framing.
  `e2e/prod.cjs` runs the app under this exact string with no violation, and under the same
  string without `'unsafe-inline'` it reports violations, so the check can fail.
- `Referrer-Policy: no-referrer`: the address holds the query, which is a tenant's own.
- `Strict-Transport-Security`: the gateway adds it to every answer of the canonical host (`deploy/README.md`,
  "Schemes"), so `serve.json` does not name it.

**Headers on `/assets/*`:** `Cache-Control: public, max-age=31536000, immutable`,
`X-Content-Type-Options: nosniff`, and the type by extension: `.js` `text/javascript;
charset=utf-8`, `.css` `text/css; charset=utf-8`, `.woff2` `font/woff2`. A file's name changes
when its content does, so it is kept for good. **On `/favicon.svg`:** `Cache-Control: public,
max-age=86400`, `Content-Type: image/svg+xml`, `nosniff`. Compressed (Brotli or gzip) by
whatever serves them, except the fonts, which already are.

**The API, as the app uses it** (nothing to change; stated so that it stays so): same origin,
so no CORS; the key as `Authorization: Bearer …` on every `/api/v1/…` request, and nowhere
else; no cookie is set or read; `GET /api/v1/control/whoami` must reach control and answer
200 with `{ tenant, subject, kind, name, scopes }` or 401, without a redirect; the `X-Viz-*`
headers are read from the response. The approval page also asks `GET /oauth/authorize`, without a key. A 401 carries `WWW-Authenticate: Bearer`, which opens no
browser prompt.

**Releases.** The document and the assets must go out together: `index.html` names the
hashed files of its own build. With `Cache-Control: no-cache` on the document, a browser
holding an old document asks again and gets the new one; a tab that is open across a deploy
keeps working from files it has already loaded, but its editor chunk (`PromqlEditor-*.js`,
fetched when Explore first shows the editor) is requested by its old name, so the old assets
should stay reachable for a while after a deploy, or that tab's editor does not load until it
is reloaded (the query is then shown as text in the well, and Run query still works). Keeping
the previous release's `assets/` files answers this; how is `deploy/`'s choice.

**How, on Cloudflare** (training knowledge, not verified here: no Cloudflare call was made).
A Worker's static assets (`assets: { directory, binding }` in its wrangler configuration) can
be bound as `env.ASSETS` and fetched from the Worker's own `fetch`, with the Worker run first
for every request, so that `routeOf` still decides; the asset server's own handling of
missing paths and of `index.html` must not be what answers (no single-page fallback for
unknown paths; the headers above are the Worker's to set, since the asset server chooses its
own `Cache-Control`). `deploy/` owns whether that is how it is done.

**What a smoke test can ask of a deployed app** (as `e2e/prod.cjs` asks locally): the four
document paths answer 200 with the policy; an asset named in `index.html` answers 200 and
`immutable`; `/assets/nope.js` is a JSON 404; `GET /api/v1/control/whoami` without a key is
401 and with a read key names the tenant.

### What `deploy/README.md` asks of the app ("Needed changes in app/", eight items)

Written by the gateway's builder; read on 2026-11-27. **None was started.** The state of each
on this tree:

| # | Asked | State |
|---|---|---|
| 1 | A chunk that fails to load is "viz was updated", with a reload offered once | **Done where the app loads code.** The editor's file: the query stays readable, Run query works, and the page says what happened with a button that loads it again. A page's file: the page's place says so, with the same button. Nothing reloads by itself, so there is no loop to guard against |
| 2 | Notice a new build by the document's `ETag` before a chunk is missing | **Not done** |
| 3 | The entry script can be the 404: the first script reloads once | **Not done.** `theme-*.js` only applies the theme |
| 4 | Tolerate the API of the release before (a new route is optional for one release) | **Partly, by construction.** The only route newer than the query API that the app calls is control's `whoami`: a 404 from it is "this API has no sign-in" (a tab with a key carries on unchecked; a tab without one is told the key could not be checked), and `/status/buildinfo` is optional. Nothing states it as a rule for routes to come |
| 5 | Version what the app stores in the browser, and ignore what it does not know | **Not done as versions.** What is stored (`viz.key`, `viz.identity`, `viz.chart.reserve:<view>` and the chart's `vz-series8:<view>` in `sessionStorage`; `viz.theme` in `localStorage`) is read defensively (a value of the wrong shape is ignored) and carries no version; the earlier app's `viz.settings` is removed on start. The address's parameters are unchanged from the earlier app |
| 6 | `serve.json` is read strictly: change it and `deploy/` together | **Holds today.** `serve.json` has been unchanged since early in this change (one change then: the policy's `style-src 'self' 'unsafe-inline'` in place of `style-src 'self'; style-src-attr 'unsafe-inline'`, because the editor adds `<style>` elements); `e2e/prod.cjs` fails if the build writes a file `serve.json` does not cover; the build writes no source map |
| 7 | The document must fit a variable (about 3.6 kB) | **Holds today**: `dist/index.html` is 921 bytes, with no inline script or style. Nothing in the build enforces the limit |
| 8 | The browser the suites need is in no `package.json` | **Done on 2026-12-24 (D109).** `deploy/ci/browsers/package-lock.json` pins Playwright, and CI runs every suite in it. Until then `e2e/` used the Playwright installed on one machine, and CI ran none of them |

## Needed changes in the design system

The app uses the closest existing thing in each case; every workaround is listed here so that it can
be deleted when the system covers it. The numbers are the ones other sections name; 1 to 5 and 14 are
gone from the list, because the chart has a zone, words for its step and day, room for no unit, names
for its rows, callbacks, an error's element and an end of its own (D118).

| # | What an application needs | What the app does meanwhile |
|---|---|---|
| 6 | **No rule for more samples than pixel columns.** The chart draws every sample. The app's automatic step asks for at most one per column, but a typed step can ask for 11,000 a series | Nothing: they are drawn, slowly ("Speed", the typed step of 1 s: 10,801 samples a series). The app before reduced each column to its minimum and maximum, which the Chart rules do not describe |
| 7 | **`.vz-panel-body:has(> .vz-chart) > .vz-progress`** starts the waiting line right of the axis only when the chart is the body's own child; a chart inside any wrapper loses it, and so does a body that holds a table while the chart is parked | One rule in `app.css` does the same by the form shown (`.vz-panel-body[data-view="chart"]`) |
| 8 | **A parked chart**: an application that keeps the chart drawn while another form is shown (the text form is written by the chart; coming back is a style change) has no class for it; `hidden` stops the chart drawing | `.is-parked` in `app.css` (absolute, no height, not seen), with `inert` |
| 9 | **`text-body-size` is 15 px.** The system gives inputs and the query well body-size text with a coarse pointer "because smaller text makes mobile browsers zoom the page on focus"; the threshold in iOS Safari is 16 px (training knowledge, not checked on a device), so 15 px would still zoom | Nothing: the app follows the system (B2 below is "fixed as the system specifies") |
| 10 | **The chart writes `style` attributes** (`<col style="width:…">`), so a page's content security policy must allow inline styles for it (CodeMirror needs the same for its `<style>` elements) | The policy allows inline styles; scripts stay strict |
| 11 | **A shared link carrying the colour map** (Chart, "Series colour", 2) needs a way to read the map from the chart and give it one | Not done: the same link opened in a fresh tab colours by size afresh |
| 12 | **Segmented: arrow keys within the group** (the first review's m7, its second half). The legend is one tab stop in v9; a segmented control is still one stop per segment | Nothing: each segment is a tab stop, as in the system's own pages |
| 13 | **A sign-in pattern.** The system has Secret (a key shown once) and FirstRun, and no screen that asks for a credential | The form is composed from FirstRun (`vz-start`: what is missing, one sentence), Field, a `vz-check` and Notice |
| 15 | **The chart's cost on a result of Explore's size.** The fixture's charts have 61 samples a series; Explore's automatic step asks for one per pixel column (721 at 1440 px). After the last byte the chart's model (a copy of every series, its figures, the Other band over every folded series) and its SVG and legend are most of the script the app runs, and the browser then parses, styles, lays out and paints them: response to paint is slower than with the app's canvas chart was ("Speed") | The app prepares its table's rows in idle time after the result is painted, and passes over the values for the unit only for bytes per second. Nothing in the chart |

## Decisions

The app's own choices are D79 in `design/DECISIONS.md`; the dashboards' and monitors' are D80; the
release with dashboards and monitors unlisted is D78; the chart's typed input is D76; how the gateway
serves the build is D74 (with D75 for the hostnames).

## Not implemented

- **Everything outside metrics Explore, read-only dashboards and the on-call slice of
  monitors: logs, traces, the agent surface, every change to a dashboard, and creating or
  editing monitors** (what those views leave out is under "Not implemented (dashboards)" and
  "Not implemented (monitors)"). The design system's flow screens for
  monitors, investigations, proposed changes and keys (`../design-system/flows/`) are not built.
- **Parts of deployment.** The gateway serves the build (D74; see "How deploy/ serves the app"). The
  eight things `deploy/README.md` asks of the app are done in part; their state is listed
  under "How deploy/ serves the app".
- **Speed is not measured on the final build** except at the desktop layout for 36 and 200
  series in one tuning run; the phone layout of the final build is unmeasured ("Speed").
- **Sign-in by a person.** There is only the API key; control has no user identity yet. Keys are
  managed in Settings with an admin key ("Keys in Settings", and what it leaves out there).
- Explore's result is not read again by itself. No query history, multiple queries per view, exemplars, thresholds, markers
  or annotations (the chart can draw the last three; nothing feeds them).
- The table is derived from the range result (the last sample of each series), not from an
  instant query. Scalar and string instant results have no rendering; `/api/v1/query` is in
  the client and no view uses it.
- A shared link does not carry the colour map (need 11): the same link in a fresh tab
  colours by size afresh.
- More samples than pixel columns are drawn as they are (need 6); the app before reduced each
  column to its minimum and maximum, and said so in a caption.
- The legend's full label set for a row is its title and its accessible name; on a touch
  screen it is not shown as such. Every label is on screen somewhere: the ones that differ in
  the row (or as columns of the table), the shared ones in the legend's note.
- Neither the legend nor the table is virtualised; both are capped (the legend: eight rows,
  Other, and its members 20 at a time; the table: 50 rows at a time).
- The range-query body is read on the main thread; the worker reader
  (`src/api/matrixWorker.ts`) is built, tested and not used. No Arrow transport, no
  coarse-then-refine loading.
- The `X-Viz-*` cost of a query is kept and shown nowhere, and the app does not ask
  `/api/v1/plan` what a query would cost before running it.
- Not run against: a deployed (Cloudflare) viz; Grafana-style clients; Safari itself (the suites run in
  Playwright's WebKit and Firefox builds since D109: "In Firefox and WebKit"); real touch hardware; a screen reader
  by ear; 200% zoom beyond the one image.

## Verification

### In Firefox and WebKit (2026-12-24, D109)

The suites run in the builds of Firefox (155) and WebKit (26.6) that Playwright 1.63.0 brings, as they do in Chromium
(153): `VIZ_E2E_BROWSER=firefox node e2e/app.cjs`, or as CI does it,
`node deploy/ci/browsers.mjs run app --engine webkit` from the repository's root. GitHub runs them so every Monday, and
nothing there can stop a merge (`deploy/README.md`, "In a browser").

**What a person notices of this change**, in any browser unless it says otherwise:

- A dashboard's chart whose query fails stays as tall as it was while it waited, and a figure waits as tall as the words
  under it will stand, so what is below them no longer moves when the answer comes. (A figure or a table whose query fails
  still changes its height: a figure from 342 to 323 px at 1440 px wide.)
- Nobody has met the third repair in the app yet: with a finger, "Actions…" in a row that a narrow screen has folded opens its
  menu again. Since the design system's layers became tokens a tap on it opened the row instead (320 to 768 px); no table
  here has both a row's link and another control in one row.
- In WebKit, Explore stays where it was scrolled to when the chart becomes a table, and when the first answer comes
  (`src/lib/HeldBody.tsx`). WebKit lays the page out in the middle of such a change, with the old form gone and the new one
  still without a height, and moved a page that was scrolled beyond that shorter end up: on a phone from 484 px to 212.
  Two checks of `e2e/app.cjs` found it. With the panel's height held only from the change on, the second still failed (a page
  wheeled to 250 px was left at 120): the height has to be laid out before the old form goes.
- In WebKit a dashboard has that defect still: a page scrolled to its end while the panels wait goes up when their answers come,
  by 196 to 461 px in the four cases measured (Playwright's WebKit, 1440 and 400 px wide), and the panel one was reading is
  then outside the window. `src/dashboards/PanelView.tsx` exchanges a panel's contents without `HeldBody`. With it every panel
  would be laid out twice more when its answer comes, up to twenty of them at once; that has to be measured against the budgets
  first (CI-15 in `design/reviews/d109-ci-suites.md`).

**Speed of that repair**, which adds a layout to each change of form (`tools/speed.mjs` of the design system, before and
after in turns on one GitHub runner, 20 runs each, Chromium, medians in ms; not the reference machine, so the difference
is what counts):

| | Desktop, 4 series | Desktop, 200 | Phone, 4 series | Phone, 200 |
|---|---|---|---|---|
| Chart to table (limit 100) | 26 → 28 | 49 → 49 | 42 → 44 | 65 → 75 |
| Table to text (100) | 16 → 18 | 20 → 22 | 38 → 38 | 40 → 38 |
| Text to chart (100) | 18 → 21 | 19 → 20 | 37 → 37 | 37 → 36 |
| Response to paint (100) | 34 → 33 | 68 → 72 | 30 → 31 | 129 → 128 |
| Press on "Run query" to the pressed frame (50) | 9 → 9 | 9 → 9 | 16 → 19 | 16 → 18 |
| Layout shift while a query runs (0.05) | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 |

The one value over its limit, 200 series painted on the phone layout, is over it on that runner without the repair too.

| Checks made, all passed (runs 51505873297 and, for Chromium's `layers.cjs`, 51505876841 on GitHub) | Chromium | Firefox | WebKit |
|---|---|---|---|
| `app.cjs` | 159 | 156 | 156 |
| `dashboards.cjs` | 130 | 129 | 129 |
| `monitors.cjs` | 88 | 88 | 88 |
| `keys.cjs` | 135 | 135 | 135 |
| `layers.cjs` | 212 | 212 | 212 |
| `errors.cjs` | 14 | 14 | 14 |
| `prod.cjs` | 24 | 24 | 24 |
| `spacing.cjs` | 479 | 479 | 479 |

**What differs, and where the suites allow for it:**

- *Not made outside Chromium*, and printed as SKIP with the reason: a finger dragged across the plot (only Chromium can be
  sent one), and the reload that must land where the page was scrolled to, with a coarse pointer (Firefox and WebKit have no
  switch for one; with a fine pointer they make it).
- *Firefox* takes taps on 43.5 to 44 px of a small button's 44 px, depending on where the button lies between two pixels:
  it snaps the far edge of an area that a transform centres to a whole pixel. The check lets half a pixel pass there and
  nowhere else (`hitAreas` in `e2e/lib.cjs`).
- *WebKit* reports a request that a navigation cut off as an uncaught error of the page. For the suites' own two servers
  that is left out; any other uncaught error still fails the suite.
- *WebKit* has no idle callbacks. The app draws a chart that is far off screen after a timeout there, as it always did where
  there are none.

**Not implemented, not tested:** Safari itself, on a Mac or an iPhone (this is its engine as built for Linux); a finger's
drag in Firefox and WebKit; any speed in them: the budgets are Chromium's.

### The release switch, with the legend change (2026-11-28 evening)

`src/shell/released.ts` and its three readers (navigation, palette, Help), on `design-system/` as at the
development branch's 853913f (the chart legend's redraw change), on the UI branch. Every command held
the shared machine lock, with the Cloudflare credentials removed; vitest with a module cache of its own.

| Check | Result |
|---|---|
| `npm test` | 252 tests in 26 files pass |
| `npx tsc --noEmit` | passes |
| `npm run check:tokens` | 759/759; 0 literal values in 82 files |
| `npm run build`; `node ../deploy/ci/app-build.mjs dist` | pass |
| `node e2e/app.cjs` | 159 of 159 (three "released views" checks new; the Tab order without Dashboards and Monitors) |
| `node e2e/errors.cjs` | 14 of 14 |
| `node e2e/prod.cjs` | 23 of 23 |
| `node e2e/dashboards.cjs` | 107 of 107 (the list section checks the view is unlisted and opens it at its address) |
| `node e2e/monitors.cjs` | 70 of 70 at 16:14 UTC (the list section checks the view is unlisted and opens it at its address). **Two earlier runs, at 16:06 and 16:08 UTC, read 69 of 70**, and so did a run with the chart from before the legend change at 16:10: "the two markers … and the firing span" found the span's label cut to "Firing", not "Firing since 15:47". The mock's incident fires at minute 47 of every third hour (`mock/monitors.ts`, `lastIncidentStart`), so for about the first 25 minutes after it the span is too narrow for its label and the chart shortens it. The check depends on the time of day; it is not this change's, and it is not fixed here (Known issues) |

The deploy tooling's `servingFingerprint` on the branch with the switch: `90565874546a…`, equal to the
S16 entry in `../deploy/records/app-stage-evidence.json` (the switch is in `src/`, which the fingerprint
does not cover, and `serve.json` is unchanged). No mutant run was made for the switch: it is not a safety
property, and each of the e2e checks above fails if a view is listed.

### The merged tree (2026-11-28 afternoon)

The fixes for the second review, the chart speed change (`../design-system/reviews/chart-speed/app.patch`)
and the monitors view, merged (commit `67d9d73`; `src/` unchanged since). Every command held the shared
machine lock, with the Cloudflare credentials removed from its environment; `dist/` built at 11:05 UTC.

| Check | Result |
|---|---|
| `npm test` | 252 tests in 26 files pass |
| `npx tsc --noEmit` | passes |
| `npm run check:tokens` | 759/759; 0 literal values in 81 files |
| `npm run build` | passes |
| `node e2e/app.cjs` | 156 of 156 |
| `node e2e/errors.cjs` | 14 of 14 |
| `node e2e/prod.cjs` | 23 of 23 |
| `node e2e/dashboards.cjs` | 106 of 106 |
| `node e2e/monitors.cjs` | 69 of 69 |
| `node e2e/real.cjs` | 25 of 25 |
| `node e2e/contract.cjs` | 116 of 116 (two error messages differ in wording; reported, not failures); it rewrote `e2e/measurements/contract-real.json` |

All green at 12:02 UTC, each on its first run; nothing was changed to make a suite pass and no
expectation changed. The parser change (series placed on the grid as the body is read) goes through
the error and partial-answer paths in `errors.cjs` and `app.cjs`, and the real API's answers through
`real.cjs` and `contract.cjs`. Speed of the merged tree: `../design-system/reviews/chart-speed/PR.md`,
"C2" (it is not slower than the chart speed change alone: paired +2 ms at 36 series, desktop).

### The fixes for the second design review (2026-11-28)

Node 22.23, Chromium (Playwright's headless shell), on the shared machine of 4 cores and
16 GB; every browser run, build and test run of this work held the machine lock while it ran
(one job at a time on the machine). The app's source (`src/`, `mock/`, `index.html`,
configuration) was not changed in this verification; `dist/` was built from it at 07:50 UTC
and is what the end-to-end suites, the images and the speed runs used. What changed are
checks: `e2e/app.cjs` (four edits, below) and `e2e/mutants.cjs` (one mutant added).
**The tree state reported green is the one at 10:53 UTC** (the last whole `e2e/app.cjs`
run, after the last edit to any file it or the build reads).

| Check | Result |
|---|---|
| `npm test` | 230 tests in 21 files pass (07:50 and 10:05) |
| `npx tsc --noEmit` | passes (07:50, 10:05) |
| `npm run check:tokens` | passes: contrast and structure 759/759, 0 literal values in 71 files (07:50, 10:05) |
| `npm run build` | passes (07:50); the main script 554.6 kB, 178.7 kB compressed |
| `node e2e/app.cjs`, whole | 156 of 156 (10:53, after the last edit; 153 of 154 in the first whole run at 07:52, the failure being the wheel check's timing, below) |
| `node e2e/errors.cjs` | 14 of 14 (07:55) |
| `node e2e/prod.cjs` | 21 of 21 (07:55) |
| `node e2e/dashboards.cjs`, whole | 106 of 106 (07:57), the amended hit-area check included: "Min" heads 43 px wide counted 6, 1 and 4 on the three dashboards, nothing else under 44 px |
| Mutants, `SET=review2` | 24: first run 23 killed, 1 survived; answered; 24 of 24 killed ("Mutants of these fixes") |
| Images | 196 pairs remade from this build ("Images") |
| Speed, the two touched paths | measured here, 20 runs a layout ("Speed of the two paths touched"); "Show 50 more" over budget by 2 and 5 ms at p75 |
| `e2e/real.cjs`, `e2e/contract.cjs` | **not run** in this round (no source on the API path changed) |

**Changes to checks, and why.** (1) The B3 wheel check waited a fixed 300 ms for the wheel's
scroll and failed once in the first whole run (07:52: 600 at 300 ms, 250 afterwards); it now
waits up to 1.2 s for it. It passed in isolation twice before the change. Not an expectation
that a fix changes: a timing assumption. (2) New B3 check: the position is held against a
reset no input made (answers a survivor). (3) The m4 check's wait for "Copied" no longer
throws; the check reads what the button says (so the mutant fails it by name). (4) New m12
check: a query that fails alone is not asked again (answers a survivor). No expectation was
changed because a fix changed it on purpose in this round; the one M2 changed was updated at
the pause (27 Nov) and passed in every run here.

Two other sessions' snapshot commits ("Work in progress: parallel component build", 08:02
and later) took in-progress states of `e2e/app.cjs` and the remade images while this work
ran; those commits are not green states of `app/` and were not made by this work.

### The move to design system v9 (2026-11-26 and 27; the state the second review saw)

Run on 2026-11-26 and 27 (UTC), Node 22.23, Chromium (Playwright's headless shell), on a
machine of 4 cores and 16 GB shared with other builders. Every suite in this table was run on
the final source and build (after the last source change, 2026-11-27 00:13 UTC), one browser
of this work at a time; `e2e/contract.cjs` compares the mock with the real API and does not
load the app, and was not run again after 22:36.

| Check | Result |
|---|---|
| `npm test` | 168 tests in 15 files pass (two workers at most) |
| `npx tsc --noEmit` | passes |
| `npm run build` | passes: `dist/` is `index.html`, `favicon.svg` and six hashed files under `assets/` |
| `node ../design-system/tools/check.mjs --no-render src index.html` (`npm run check:tokens`) | **passes**: contrast and structure 759/759, 0 literal values in 58 files. Before this change it failed on four values in `src/app.css` |
| `node e2e/app.cjs` | 130 of 130 checks pass |
| `VIZ_SLOW=1 node e2e/app.cjs` | 132 of 132: the same, and the cheaper range offered as a control at 10 s and the stop at 60 s |
| `node e2e/errors.cjs` | 14 of 14 checks pass |
| `node e2e/prod.cjs` | 19 of 19 checks pass: the build's shape, every path and header of `serve.json`, the app driven under the content security policy with no violation, and the same flow under the policy without `'unsafe-inline'` for styles reporting violations (so the check can fail) |
| `node e2e/real.cjs` | 15 of 15 checks pass on the real API under `wrangler dev --local` (the working tree of `query/`, `edge/`, `control/` and the gateway at 2026-11-27 00:18 UTC; the stack starts empty, so it was started and seeded first): sign-in against control's `whoami` with a read key, a write-only key and a key control never made; the same legend, unit, axis, note and text form for the same data from the real API and from the mock (4 series, a gap, 36 series); a parse error, a step too small, an empty result, PromQL viz does not run |
| `node e2e/contract.cjs` | 82 of 82 checks pass, after the mock was brought up to the real API (five more cost headers, `Vary: Origin, Accept-Encoding`; it failed 59 of 82 before that); one difference of wording reported, not failed (the time limit's message) |
| axe-core 4.14 | 0 serious or critical violations in 17 runs (`e2e/app.cjs`: chart with 36 series, table, text form, error, start, help and the command palette in both themes; the chart at 400 px with touch; sign-in; Settings). One was found and fixed on the way: the legend rows' accessible names (need 4) |
| `e2e/mutants.cjs` | 60 mutants, each applied to a copy in the scratch area. First run (58): 53 killed, 5 survived; every survivor answered (four with a stronger check; one was not a violation and was replaced); two added for the two late changes; both parts run again whole on the final source: 60 of 60 killed (below) |
| Images | 170 before/after pairs in `../design-system/reviews/app-v9/compare/` (14 MB): every view and state, both themes, 1440 and 400 px, the same mock, data and steps; `shots.mjs` measured no sideways overflow, no text under 11 px and no hit area under 44 px at 400 and 320 px with a coarse pointer. **Made at 20:37 to 20:45 UTC on 26 Nov and not made again after the later source changes** ("Known issues and risks") |

**What the checks of the earlier suites became.** `e2e/run.cjs` (54 checks), `e2e/design.cjs`
(52) and `e2e/fixes.cjs` (37) drove the app's own chart, legend, time picker and Settings
dialog, which are gone; they were removed, and `e2e/app.cjs` (130 checks) checks the same
properties on what replaced them:

| Property | Before | Now (`e2e/app.cjs`) |
|---|---|---|
| Flows: a link opens the chart; the four forms; reload keeps the form; empty, error, start | `run.cjs` | section `flow` (18 checks, with a page in which something throws, and the table after a second and a third query) |
| One blue button; no computed colour outside the tokens, every state, both themes | `design.cjs` | section `colour`: 14 states a theme, SVG paint included |
| B1: old data keeps its own labels (waiting, cancelled, after an error, 60 s stop) | `fixes.cjs` | section `b1` (9 checks); the 60 s stop under `VIZ_SLOW=1` |
| The waiting table: 150 ms, 800 ms, gone in the frame that draws the answer (one at 480 ms; D118c), Cancel at 2 s and its abort, a second press ignored | `design.cjs` | section `waiting` (9 checks), timed in the page from the press |
| M2: colours in palette order, kept by survivors and by a reload, never more than eight, one Other | `fixes.cjs`, on the app's own assignment | section `chart`: the system's algorithm as rendered, and D73 (offered only when it would change a colour; pressed; withdrawn) |
| M1, M5, M7: labels, names, units | `fixes.cjs` | section `chart` (12 checks) |
| Keyboard: reading order, the ring at every stop, focus never on the body | `design.cjs` (27 stops) | section `keyboard`: 28 stops; the plot and the legend are one stop each, with their arrow keys |
| B3: typing renders no React component | `fixes.cjs` | section `keyboard` |
| Touch: 44 px hit areas with no overlap; tap toggles; zoom by button | `design.cjs`, `fixes.cjs`, from computed boxes | section `touch`: hit areas found by asking the page what is at each point (as `shots.mjs` does), ten states; a held finger's pressed fill on four controls |
| No sideways scroll at 400 px; no text under 11 px | `design.cjs` | section `touch`, at 400 and 320 px, six pages |
| Reduced motion | `design.cjs` | section `axe` |
| Autocomplete debounce and abort | `fixes.cjs` and unit | unit only (`promClient.test.ts`); autocomplete appearing under the policy in `e2e/prod.cjs` |
| The URL's form after a quick round trip and Back | `fixes.cjs` | **not carried over** (the code is unchanged; `flow` checks that the address follows the form and a reload opens it) |
| Focus after 27 interactions | `fixes.cjs` | **partly**: Cancel to Retry, sign-in to Run query, the error's button to the editor, and the keyboard walk; the long walk of interactions was not rewritten |

New in this change: sign-in (section `signin`, 15 checks), the time fields and the step
(`keyboard`), zoom and "Query the chart's range" (`zoom`), the time zone (`zone`), layout
shift on a first visit at both layouts and on a reload with the reserved height, and the
scroll position kept through a change of form at 400 px (`shift`), the page under the
content security policy (`e2e/prod.cjs`).

**One check depended on the clock and failed once.** "m4" read the echo of "the last 6 h" with
a pattern for a range inside one day; run at 00:14 UTC the echo was "26 Nov 18:14 to 27 Nov
00:14 (now), 6 h, UTC", which is right, and the check failed. The pattern now takes both
forms and any month. No other check reads today's date.

Unit tests added: `src/lib/timeInput.test.ts` (times and durations as typed and read, in six
zones, with two properties: what a field shows is read back as the same instant; a relative
time is read back as itself), `src/charts/spec.test.ts` (a result as the chart takes it; the
table's figures by the design system's own rules), `src/shell/session.test.ts` (who gets in; what a typed key comes to;
`whoami` through the client against the mock), `src/shell/serve.test.ts` (the gateway's list
against the router; the policy), `src/explore/ResultTable.test.ts` (the order the caption
states). Removed with the code they tested: `assign.test.ts`, `digest.test.ts`,
`downsample.test.ts`, `units.test.ts`, and the colour and formatting cases of `lib.test.ts`
(the design system tests colour assignment and number formats as properties of its own).

### Touch emulation and layout shift: what the phone figures are

Two properties of the browser's emulation, found by the design system's v9 confirmation
review (`../design-system/reviews/system-v9/confirmation.md`), decide what a phone figure
means. Both were checked against every script here after the review said so.

1. **A touch context loses its coarse pointer on the outgoing document during a reload.**
   Nothing here reads a size, a scroll position or a pointer-dependent style across a
   navigation or reload under touch emulation:
   - `e2e/app.cjs`, section `touch`: one touch context; each of the ten states is a document
     reached by `goto` and measured after it loaded; no reload. Every measurement now reads
     `(pointer: coarse)` in the same call as its figures, and a state measured with a fine
     pointer fails the check (hit areas, the query well, the two narrow widths; the phone run
     of axe has a check of its own).
   - `e2e/app.cjs`, section `shift`: the phone first visit is a fresh touch context and one
     `goto`. **The reload half of that section (the chart's height reserved from the last
     result, to the pixel) runs at the desktop layout with a fine pointer only: it is not
     checked at the phone layout**, because a reload is exactly what the emulation gets wrong.
     The audit's pointer (`../design-system/tools/audit.mjs`: its own browser with the
     blink-settings switch, `isMobile`, no `hasTouch`) would be the way to check it; that was
     not done.
   - `e2e/measure.cjs --phone`: a fresh context and one `goto` a run; no reload. From the
     retake on, a run whose page does not match `(pointer: coarse)` throws; the main run's
     phone runs had no such guard (same context options, same single `goto`).
   - `e2e/v9-shots.cjs`: the states pictured with a coarse pointer (`touch`, `touch-table`,
     `touch-hit-areas`, `touch-320`) have no reload in their steps; the states that reload
     (the waiting states, the "before" build's key) are pictured with a fine pointer.
2. **Layout-shift entries are marked `hadRecentInput` for about the first 460 ms after a
   load under `isMobile`, with no input given.** A sum of unmarked entries can therefore
   read 0 while the page moved. Where the harness gave no input, every entry is counted:
   - `e2e/app.cjs`, section `shift`, sums every entry (it summed unmarked entries until this
     was reported), at the desktop layout and now on a phone first visit.
   - `e2e/measure.cjs`: "Layout shift, first load" is every entry (no input precedes it).
     "Layout shift, query run" follows a press, so marked entries there may be the press's
     own; both sums are printed, and the one to judge the phone layout on is "every entry".

### Mutants of this change

`VIZ_MUTANT_DIR=<scratch> node e2e/mutants.cjs`: one property broken at a time **in a copy of
the app in the session's scratch area** (the script refuses a directory inside the
repository), the checks named for it run there, the copy restored. Results:
`e2e/measurements/mutants-v9-unit.txt` and `mutants-v9-e2e.txt`.

60 mutants: 26 that only unit tests are asked to catch, 34 that need the built app in a
browser (sections of `e2e/app.cjs`, or `e2e/prod.cjs`). **First run (58 mutants): 53 killed, 5
survived** (24 of 26, and 29 of 32). Each survivor was answered, two mutants were added for
the two late changes (the scroll position kept; the table prepared in idle time), and both
parts were run again whole on the final source (2026-11-27, 00:18 to 00:26 UTC): **60 of 60
killed.**

- "time: 24:30 is read as a time" survived: the tests fed `25:00`, not `24:00`. Now `24:00`,
  `24:30`, `09:60` and `09:16:60` are refused.
- "chart: bytes per second in decimal steps" survived: the tested values were far from a
  step. Now 1000 B/s stays B/s, 1024 B/s is KiB/s, and a million is 977 KiB/s.
- "the waiting line is not held for 300 ms" survived: with an answer after 800 ms the line
  stays 400 ms whatever the minimum is. A check with an answer after 480 ms was added, where
  only the minimum keeps the line (this was a check of the old suite that had not been
  carried over).
- "the palette's field has no visible label" survived: the check took a hairline-sized,
  clipped box for visible. The label's box must now be more than 8 px each way.
- "a second blue button (Sign out)" survived because it broke nothing: one blue button on a
  page is what the system allows. It was replaced by a real violation, a second blue button
  in Explore, which is killed.

Not covered by a mutant: the layout itself (it is pictured, and measured for overflow, hit
areas and layout shift); the gateway's part (it is not built); the chart's own rules (the
design system tests them as properties and runs its own mutants).


| Mutant | Checks run | Result | Caught by |
|---|---|---|---|
| session: a 401 for a tab with no key is reported as a refused key | unit | killed | unit: “a 401 is the sign-in form: "no key" without one, "refused" with one” |
| session: when the API does not answer, a tab without a key is let in | unit | killed | unit: “when the API does not answer, a tab with a key carries on and a tab without one is asked for one” |
| session: an API without a control plane (404) shows the sign-in form | unit | killed | unit: “an API with no control plane (404) has nothing to sign in to” |
| sign-in: a key without the read scope is accepted | unit | killed | unit: “a valid key without the read scope is refused at the field, with its scopes, and never stored” |
| sign-in: the admin scope counts as read | unit | killed | unit: “a valid key without the read scope is refused at the field, with its scopes, and never stored” |
| sign-in: a refused key is reported as "could not be checked" | unit | killed | unit: “a key the API refuses is a problem with the key; an API that does not answer is not” |
| sign-in: the key's whole text is shown as its label | unit | killed | unit: “shows a key by its public part only” |
| whoami: the key is sent in the address | unit | killed | unit: “asks /api/v1/control/whoami with the key in the Authorization header and nowhere else” |
| whoami: any 200 is trusted as an identity | unit | killed | unit: “an answer that is not an identity is refused, not trusted” |
| mock whoami: a key without the read scope is not told who it is | unit | killed | unit: “a key without the read scope is still told who it is” |
| time: "now - 6 h" loses its unit (hours read as minutes) | unit | killed | unit: “reads every form people type”; “reads the system's forms” and 1 more |
| time: a day without a year is always this year | unit | killed | unit: “takes a day without a year as this year, or last year when this year's is more than a day ahead” |
| time: a field shows a day without its year even when it is not this year's | unit | killed | unit: “shows a spec in a form it reads back”; “property: what a field shows is read back as the same instant, in any zone” |
| time: a clock time is read in UTC whatever the zone | unit | killed | unit: “reads a clock time in the zone it is given, not the machine's”; “property: what a field shows is read back as the same instant, in any zone” |
| time: 24:30 is read as a time | unit | killed | unit: “refuses what is not a time” |
| time: 31 Feb is read as a day | unit | killed | unit: “refuses what is not a time” |
| time: the zone is not stated | unit | killed | unit: “says the day once, the length, and the zone once” |
| time: a preset is chosen only when spelt the same ("24 h" is not "1 d") | unit | killed | unit: “a preset stays chosen however its length is spelt” |
| chart: times are not moved to the zone | unit | killed | unit: “times are milliseconds, moved by the zone's offset so that the chart's UTC clock reads local time” |
| chart: a ratio is drawn as a fraction under a % sign | unit | killed | unit: “hands the chart a unit it knows, and scales what it does not”; “values are multiplied into the chart's unit” and 1 more |
| chart: bytes per second in decimal steps | unit | killed | unit: “hands the chart a unit it knows, and scales what it does not” |
| table: figures in the raw unit, not the chart's | unit | killed | unit: “bytes: one binary unit from the largest value”; “seconds are moved to the unit the largest value reads in” |
| the table's caption says "highest value first" whatever the order | unit | killed | unit: “highest value first is the order it opens in; a series with no value comes last either way” |
| the table puts series with no value first | unit | killed | unit: “highest value first is the order it opens in; a series with no value comes last either way” |
| serve.json: /settings is not a document (a reload there would be a 404) | unit | killed | unit: “lists every route of the router as a document” |
| serve.json: the policy allows inline scripts | unit | killed | unit: “the policy allows scripts, styles, fonts and requests from the page's own origin only, and no inline script” |
| sign-in: the key is kept in localStorage | signin | killed | e2e: “the key is kept in sessionStorage only: not in localStorage, a cookie, the address or the page” |
| sign-in: the key field has a name and the form is a GET | signin | killed | e2e: “the key field is masked and has no name, and the form posts: a key cannot reach an address even without script” |
| sign-in: the token an earlier version left in localStorage stays | signin | killed | e2e: “a token an earlier version of the app left in localStorage is removed on start, and never sent” |
| sign-in: Explore is shown without a key | signin | killed | e2e: “the run stopped (page.waitForSelector: Timeout 30000ms exceeded.)” |
| sign-in: a refused key stays in the tab | signin | killed | e2e: “a key the API no longer accepts is removed from the tab, and the form says so” |
| sign-in: Sign out leaves the key in the tab | signin | killed | e2e: “the run stopped (page.waitForFunction: Timeout 30000ms exceeded.)” |
| time: the chart reads UTC in every zone (no shift) | zone | killed | e2e: “in New York the axis, the head, the fields and the text form all read local time, and the zone is stated once” |
| chart: a gap is 0, not a break in the line | unit, chart | killed | unit: “a gap, NaN and an infinity are null: the chart breaks the line there”; “missing samples are drawn as a gap: the line is broken, not joined” |
| chart: a series with no labels has no name | unit, chart | killed | unit: “a series with no labels is named by the query it is the value of”; “a series with no labels is named by the query it is the value of, and its row has an accessible name” |
| text form: the step stays "every 0.25 min, instant" | unit, flow | killed | unit: “a step is said as it is, not as a fraction of a minute, and a range query has no aggregate”; “a result with no unit leaves no empty place for one” and 2 more |
| chart: a result with no unit keeps "Last, " | chart | killed | e2e: “a result with no unit leaves no empty place for one: "Last", the chart's name and the text form read whole” |
| legend: a row is named by its label set only, not the words it shows | unit, axe | killed | unit: “a legend row is named by the words it shows, then its full label set”; “axe (chart, 36 series, light): no serious/critical violations” and 1 more |
| B1: the panel names the query that is waiting, not the one drawn | b1 | killed | e2e: “B1 waiting: the unit, the legend head, the chart's name, the query line, the unit select and the text form still describ”; “B1 cancelled: the labels and the note stay; the line says the previous result is shown” |
| B1: the head does not say "Showing the previous query" | unit, b1 | killed | unit: “says plainly when the result is not the answer to the current request”; “B1 waiting: the head says "Showing the previous query", then the range and age of what is drawn” and 2 more |
| B1: after an error nothing of the result that was drawn is kept | b1 | killed | e2e: “the run stopped (page.waitForSelector: Timeout 30000ms exceeded.)” |
| B1: the chart is not told of the error (the plot stays as if current) | b1 | killed | e2e: “the run stopped (page.waitForSelector: Timeout 30000ms exceeded.)” |
| nothing reserved for the query line: the chart moves when a result lands | shift | killed | e2e: “a first visit to a result shifts nothing (layout shift under 0.005, every entry counted; the budget is 0.05)” |
| the chart's height is not remembered for the next load | shift | killed | e2e: “a reload reserves the chart's height from its last result before the data arrives, to the pixel, and shows the waiting l” |
| "Query the chart's range" is always offered | zoom | killed | e2e: “"Query the chart's range" is offered only while the chart is zoomed, in a place kept for it, so nothing moves” |
| a zoom on the chart is not noticed | zoom | killed | e2e: “"Query the chart's range" is offered only while the chart is zoomed, in a place kept for it, so nothing moves” |
| the waiting line is shown after 100 ms | waiting | killed | e2e: “a 150 ms wait shows no waiting line; Run query is busy meanwhile”; “an 800 ms wait shows the line only after 400 ms” and 1 more |
| the waiting line stays for a frame over the answer (since D118c; before it, "is not held for 300 ms") | waiting | killed | e2e: “an answer that comes 80 ms after the line appeared takes the line away in the frame that draws it” |
| a second press while the query runs sends it again | waiting | killed | e2e: “a second press while the query runs is ignored: one request was sent” |
| Cancel does not abort the request | waiting | killed | e2e: “Cancel is offered from 2 s and aborts the request” |
| B2: the editor keeps its own type size in the touch-height well | touch | killed | e2e: “B2: with a coarse pointer the query well is 44 px tall with body-size text, as the system sets a text input” |
| a literal colour in the app's CSS | colour | killed | e2e: “light: no computed colour outside the tokens, in every state (text, fills, borders, outlines, SVG paint, shadows)” |
| a second blue button in Explore (Show earlier) | colour | killed | e2e: “light: at most one blue button in every view (14 states)”; “dark: at most one blue button in every view (14 states)” |
| no focus ring on the query editor | keyboard | killed | e2e: “keyboard: the ring is drawn at every stop, and focus never falls to the document” |
| the palette's field has no visible label | keyboard | killed | e2e: “m10: the command palette's field has a visible label, and takes the focus” |
| a page in which something throws is left empty | flow | killed | e2e: “the run stopped (page.waitForSelector: Timeout 30000ms exceeded.)” |
| an empty page box stands while the API is asked who the key is (the banner then moves it) | shift | killed | e2e: “a first visit to a result shifts nothing (layout shift under 0.005, every entry counted; the budget is 0.05)”; “phone layout (400 px, coarse pointer): a first visit shifts nothing, every entry counted” |
| the address is written with the router's default: the page goes to the top after a change of form | shift | killed | e2e: “phone layout: a change of form or of unit leaves the page where it was scrolled to, also once the address has followed” |
| the table prepared for an earlier result is shown for a later one | flow | killed | e2e: “table: after another query it shows that query's series, whether the table was asked for before or after the result came” |
| the theme is applied by an inline script | prod | killed | prod: “index.html has no inline script and no inline style”; “under the policy: no content security policy violation, no console error, no uncaught error” |

### Speed

**There is no complete before-and-after run of the final build.** Two source changes came out
of the speed work itself (the page no longer jumps to the top after a change of form; the
table's rows are prepared in idle time), and the run that was to measure the build with both
was not started: the work was stopped first. What follows says for each table which build it
measured. Every figure is **measured here** (Chromium on this machine, emulated CPU and
network); nothing was measured on Cloudflare or on a device.

**How it was taken** (`e2e/measure.cjs`, tables by `e2e/summarise.cjs`): Chromium headless,
CPU slowed 4x, Fast 4G (165 ms latency), a fresh context per run, the development mock on
localhost; desktop 1440 x 900 with a fine pointer, phone 400 x 800 with touch, a coarse
pointer and device scale 2. "Before" is the app at commit `5db517f` built against the v9
stylesheet; "after" is this change; the same mock, data and window. Before and after
alternate in batches of five runs. A cell is the 75th percentile, then (median, maximum).
The machine's load is read at the start of every run and printed under each table; a row is
judged only when most of its runs had a load at or below the core count (4). The machine was
shared throughout: other builders' browsers and test runs were on it in every window below.

| Runs | When (UTC) | Build measured as "after" | Files | Use |
|---|---|---|---|---|
| A | 26 Nov, 21:52 to 22:10 | before four later changes (first-load shift, error boundary, the table at the change of form) | `v9a-*` | the record only |
| B, desktop | 26 Nov, 22:37 to 23:35 | **the final build but for the two changes above**; neither can act in a desktop run except on "Chart to table" and "Response to paint" (below) | `v9b-*` | the desktop tables below |
| B, phone | the same | the same, **with the jump to the top** | `v9jump-*` | **not judged** (below) |
| Table tuning | 26 Nov, 23:52 to 27 Nov, 00:13 | three variants; "in idle time" **is the final build** | `tune-table-*` | the only timings of the final build: desktop, 36 and 200 series |

**Overlapped windows.** Run A and run B both overlapped other builders' browser runs. In run
B, 23:11 to 23:20 UTC shared the machine with another browser job (a reload audit): that is
the third phone batch (before at 4, 36 and 200 series; after at 4 and 36, and the batch that
died at 200), and possibly the last desktop "after" runs of the third batch at 200 series.
The tuning runs had a load of about 2 to 3 at the median (a gateway builder's test and
mutant runs; the figure is under each table), higher than runs A and B (1.2 to 1.9). No row was taken again on a quiet machine.

#### What the phone runs found: the page jumped to the top

Two phone "after" batches of run B died, and a third in a repeat of 54 runs: a tap on Table
(once on Text) never showed the table. The harness was made to say why (what the touch
became, where the page was scrolled to, what stood at the point): 49 ms after the tap was
aimed the page had scrolled from 435 px to 0, and the tap landed on the From field. The
cause was the app: the address follows a change of form 300 ms later, and the router's
default for a navigation is the top of the page. On a phone the forms of the result are
below the first screen, so **every change of form threw the reader to the top**; the harness
usually aimed its next tap before or after that moment and so passed. Fixed
(`resetScroll: false` on the address writes of Explore), checked at 400 px (section `shift`)
and by a mutant. The "before" build makes the same call, but its form control was on the
first screen, so it did not show there; it was not checked further.

Because the phone "after" runs of run B were scrolled back to the top between their steps,
they are **not judged**, and the phone layout of the final build is **not measured**. For
the record, with that defect and partly in the overlapped window (20, 15 and 10 "after" runs
at 4, 36 and 200 series; `v9jump-*`):

##### 4 series (sum by (service) (rate(http_requests_total[5m]))), phone

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 22 (16, 24) | 21 (18, 33) | yes |
| Click on Run query to the busy state painted | 100 ms | 66 (54, 86) | 46 (45, 69) | yes |
| Typing: keydown to the next frame, 75th percentile of the 60 keys of a run | 50 ms | 30 (28, 31) | 26 (25, 28) | yes |
| Typing: the slowest key of a run (not a budget figure) |  | 48 (44, 60) | 39 (36, 53) |  |
| Typing: keys over 50 ms, of 60 |  | 0 (0, 1) | 0 (0, 1) |  |
| Crosshair: pointer move to the next frame | 50 ms | 44 (42, 52) | 44 (44, 49) | yes |
| Chart to table | 100 ms | 60 (56, 93) | 68 (63, 103) | yes |
| Table to text | 100 ms | 64 (50, 84) | 51 (47, 60) | yes |
| Text to chart | 100 ms | 53 (50, 71) | 51 (48, 70) | yes |
| Legend row chosen: release to the chosen row painted | 100 ms | 109 (100, 141) | 54 (51, 60) | yes |
| Open the time picker (a menu; the app on v9 has none in this view) | 100 ms | 77 (73, 105) | not measured |  |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 39 (33, 52) | 39 (35, 61) | yes |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 49 (42, 77) | 49 (40, 69) | yes |
| Release of Run query to the result painted, network included (not a budget figure) |  | 530 (521, 552) | 531 (522, 547) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 96 (88, 128) | 72 (64, 104) | yes |
| Worst interaction, Event Timing, the whole run | 200 ms | 96 (88, 128) | 72 (64, 104) | yes |
| Layout shift, first load (every entry: no input is given) | 0.05 | 0.0031 (0.0031, 0.0031) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (entries not marked as following input) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (every entry, those marked as following the press included) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 20 runs, load at run start median 1.4 (1.1 to 2.2) on 4 cores, 20 of 20 runs judged, calibration 333 ms (median of 4 batches)
- After: 20 runs, load at run start median 1.4 (1.1 to 2.2) on 4 cores, 20 of 20 runs judged, calibration 339 ms (median of 4 batches)

##### 36 series (sum by (service, route, status) (rate(http_requests_total[5m]))), phone

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 19 (17, 24) | 19 (19, 22) | yes |
| Click on Run query to the busy state painted | 100 ms | 57 (53, 85) | 52 (48, 66) | yes |
| Typing: keydown to the next frame, 75th percentile of the 60 keys of a run | 50 ms | 32 (29, 34) | 28 (26, 32) | yes |
| Typing: the slowest key of a run (not a budget figure) |  | 56 (45, 123) | 45 (43, 50) |  |
| Typing: keys over 50 ms, of 60 |  | 1 (0, 2) | 0 (0, 0) |  |
| Crosshair: pointer move to the next frame | 50 ms | 61 (59, 67) | 49 (48, 52) | yes |
| Chart to table | 100 ms | 91 (83, 121) | 104 (92, 121) | **no**, 104 ms |
| Table to text | 100 ms | 68 (60, 93) | 52 (49, 60) | yes |
| Text to chart | 100 ms | 54 (50, 71) | 52 (50, 61) | yes |
| Legend row chosen: release to the chosen row painted | 100 ms | 120 (109, 172) | 65 (59, 95) | yes |
| Open the time picker (a menu; the app on v9 has none in this view) | 100 ms | 85 (76, 110) | not measured |  |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 57 (51, 86) | 86 (65, 98) | yes |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 73 (65, 148) | 101 (83, 116) | **no**, 101 ms |
| Release of Run query to the result painted, network included (not a budget figure) |  | 600 (589, 662) | 625 (612, 645) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 112 (104, 160) | 104 (96, 120) | yes |
| Worst interaction, Event Timing, the whole run | 200 ms | 112 (104, 160) | 104 (96, 120) | yes |
| Layout shift, first load (every entry: no input is given) | 0.05 | 0.0031 (0.0031, 0.0031) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (entries not marked as following input) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (every entry, those marked as following the press included) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 20 runs, load at run start median 1.4 (1.0 to 2.2) on 4 cores, 20 of 20 runs judged, calibration 333 ms (median of 4 batches)
- After: 15 runs, load at run start median 1.6 (1.1 to 2.3) on 4 cores, 15 of 15 runs judged, calibration 342 ms (median of 3 batches)

##### 200 series (viz_synthetic_series), phone

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 20 (17, 24) | 20 (18, 20) | yes |
| Click on Run query to the busy state painted | 100 ms | 71 (58, 83) | 53 (47, 70) | yes |
| Typing: keydown to the next frame, 75th percentile of the 60 keys of a run | 50 ms | 29 (29, 32) | 26 (25, 27) | yes |
| Typing: the slowest key of a run (not a budget figure) |  | 52 (43, 73) | 53 (42, 54) |  |
| Typing: keys over 50 ms, of 60 |  | 1 (0, 2) | 1 (0, 1) |  |
| Crosshair: pointer move to the next frame | 50 ms | 59 (49, 63) | 50 (46, 52) | yes |
| Chart to table | 100 ms | 100 (88, 134) | 114 (109, 142) | **no**, 114 ms |
| Table to text | 100 ms | 70 (65, 85) | 51 (48, 60) | yes |
| Text to chart | 100 ms | 60 (53, 74) | 49 (43, 51) | yes |
| Legend row chosen: release to the chosen row painted | 100 ms | 105 (100, 130) | 67 (60, 94) | yes |
| Open the time picker (a menu; the app on v9 has none in this view) | 100 ms | 78 (76, 100) | not measured |  |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 79 (72, 108) | 94 (86, 109) | yes |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 137 (124, 186) | 153 (132, 170) | **no**, 153 ms |
| Release of Run query to the result painted, network included (not a budget figure) |  | 1092 (1070, 1169) | 1112 (1095, 1141) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 112 (104, 128) | 112 (112, 144) | yes |
| Worst interaction, Event Timing, the whole run | 200 ms | 112 (104, 128) | 112 (112, 144) | yes |
| Layout shift, first load (every entry: no input is given) | 0.05 | 0.0016 (0.0016, 0.0016) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (entries not marked as following input) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (every entry, those marked as following the press included) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 20 runs, load at run start median 1.5 (1.1 to 2.4) on 4 cores, 20 of 20 runs judged, calibration 333 ms (median of 4 batches)
- After: 10 runs, load at run start median 1.1 (0.8 to 1.7) on 4 cores, 10 of 10 runs judged, calibration 332 ms (median of 2 batches)

#### Desktop (run B)

At 1440 x 900 every target of a run is on the first screen (Run query at 200 px, the form
control at 408 px, the first legend row at 741 px; measured), so a desktop run never scrolls
and the jump could not act in it. The table's rows were prepared at the change to the table
in this build; the final build prepares them in idle time (next section), which moves
"Chart to table" and "Response to paint" and nothing else.

##### 4 series (sum by (service) (rate(http_requests_total[5m]))), desktop

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 15 (11, 31) | 15 (13, 18) | yes |
| Click on Run query to the busy state painted | 100 ms | 39 (30, 60) | 36 (30, 48) | yes |
| Typing: keydown to the next frame, 75th percentile of the 60 keys of a run | 50 ms | 24 (22, 27) | 22 (21, 26) | yes |
| Typing: the slowest key of a run (not a budget figure) |  | 41 (39, 70) | 49 (37, 68) |  |
| Typing: keys over 50 ms, of 60 |  | 0 (0, 1) | 0 (0, 1) |  |
| Crosshair: pointer move to the next frame | 50 ms | 25 (24, 27) | 27 (27, 29) | yes |
| Chart to table | 100 ms | 37 (31, 45) | 48 (41, 63) | yes |
| Table to text | 100 ms | 30 (27, 38) | 28 (25, 33) | yes |
| Text to chart | 100 ms | 30 (26, 37) | 29 (25, 36) | yes |
| Legend row chosen: release to the chosen row painted | 100 ms | 67 (63, 92) | 38 (35, 55) | yes |
| Open the time picker (a menu; the app on v9 has none in this view) | 100 ms | 53 (43, 82) | not measured |  |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 49 (42, 62) | 48 (42, 79) | yes |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 63 (50, 79) | 55 (49, 95) | yes |
| Release of Run query to the result painted, network included (not a budget figure) |  | 528 (518, 555) | 524 (518, 551) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 64 (56, 80) | 56 (48, 64) | yes |
| Worst interaction, Event Timing, the whole run | 200 ms | 72 (64, 80) | 72 (64, 72) | yes |
| Layout shift, first load (every entry: no input is given) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (entries not marked as following input) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (every entry, those marked as following the press included) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 20 runs, load at run start median 1.2 (1.0 to 2.7) on 4 cores, 20 of 20 runs judged, calibration 340 ms (median of 4 batches)
- After: 20 runs, load at run start median 1.5 (1.2 to 2.8) on 4 cores, 20 of 20 runs judged, calibration 337 ms (median of 4 batches)

##### 36 series (sum by (service, route, status) (rate(http_requests_total[5m]))), desktop

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 13 (11, 17) | 14 (12, 20) | yes |
| Click on Run query to the busy state painted | 100 ms | 32 (29, 53) | 32 (31, 43) | yes |
| Typing: keydown to the next frame, 75th percentile of the 60 keys of a run | 50 ms | 25 (24, 27) | 23 (21, 31) | yes |
| Typing: the slowest key of a run (not a budget figure) |  | 45 (38, 115) | 40 (37, 135) |  |
| Typing: keys over 50 ms, of 60 |  | 0 (0, 1) | 0 (0, 2) |  |
| Crosshair: pointer move to the next frame | 50 ms | 29 (28, 30) | 30 (29, 34) | yes |
| Chart to table | 100 ms | 63 (52, 93) | 97 (69, 143) | yes |
| Table to text | 100 ms | 37 (32, 45) | 32 (27, 38) | yes |
| Text to chart | 100 ms | 32 (30, 47) | 30 (26, 45) | yes |
| Legend row chosen: release to the chosen row painted | 100 ms | 78 (74, 105) | 42 (31, 56) | yes |
| Open the time picker (a menu; the app on v9 has none in this view) | 100 ms | 53 (49, 79) | not measured |  |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 68 (59, 89) | 85 (79, 97) | yes |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 96 (85, 114) | 111 (102, 127) | **no**, 111 ms |
| Release of Run query to the result painted, network included (not a budget figure) |  | 659 (652, 680) | 683 (677, 724) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 88 (80, 112) | 96 (72, 144) | yes |
| Worst interaction, Event Timing, the whole run | 200 ms | 96 (80, 112) | 104 (80, 144) | yes |
| Layout shift, first load (every entry: no input is given) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (entries not marked as following input) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (every entry, those marked as following the press included) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 20 runs, load at run start median 1.4 (0.8 to 3.1) on 4 cores, 20 of 20 runs judged, calibration 340 ms (median of 4 batches)
- After: 20 runs, load at run start median 1.5 (1.2 to 2.2) on 4 cores, 20 of 20 runs judged, calibration 337 ms (median of 4 batches)

##### 200 series (viz_synthetic_series), desktop

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 13 (11, 16) | 13 (12, 35) | yes |
| Click on Run query to the busy state painted | 100 ms | 34 (28, 46) | 31 (26, 56) | yes |
| Typing: keydown to the next frame, 75th percentile of the 60 keys of a run | 50 ms | 24 (23, 29) | 23 (21, 27) | yes |
| Typing: the slowest key of a run (not a budget figure) |  | 48 (38, 53) | 43 (39, 99) |  |
| Typing: keys over 50 ms, of 60 |  | 0 (0, 1) | 0 (0, 1) |  |
| Crosshair: pointer move to the next frame | 50 ms | 29 (28, 30) | 30 (29, 31) | yes |
| Chart to table | 100 ms | 86 (65, 120) | 101 (90, 144) | **no**, 101 ms |
| Table to text | 100 ms | 43 (35, 57) | 28 (25, 39) | yes |
| Text to chart | 100 ms | 31 (29, 46) | 30 (27, 45) | yes |
| Legend row chosen: release to the chosen row painted | 100 ms | 75 (70, 91) | 46 (36, 52) | yes |
| Open the time picker (a menu; the app on v9 has none in this view) | 100 ms | 63 (52, 79) | not measured |  |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 86 (82, 120) | 154 (145, 204) | **no**, 154 ms |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 177 (170, 243) | 262 (237, 315) | **no**, 262 ms |
| Release of Run query to the result painted, network included (not a budget figure) |  | 1721 (1698, 1767) | 1813 (1769, 1968) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 88 (80, 120) | 104 (88, 144) | yes |
| Worst interaction, Event Timing, the whole run | 200 ms | 88 (80, 120) | 104 (96, 144) | yes |
| Layout shift, first load (every entry: no input is given) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (entries not marked as following input) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (every entry, those marked as following the press included) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 20 runs, load at run start median 1.6 (1.0 to 2.3) on 4 cores, 20 of 20 runs judged, calibration 340 ms (median of 4 batches)
- After: 20 runs, load at run start median 1.3 (1.1 to 1.7) on 4 cores, 20 of 20 runs judged, calibration 337 ms (median of 4 batches)

#### When the table's rows are prepared (the final build is the third column)

Run A prepared the rows with every result; a profile showed 10 ms of the result's first
paint going to them at 200 series (4x CPU), so they were moved to the change to the table,
and run B then showed "Chart to table" slower by 10 to 30 ms and over 100 ms at 200 series.
Three variants of the same build were then measured alternating, four rounds of five runs,
desktop, typing and crosshair left out: with every result; at the change to the table; in
idle time after the result is painted (`requestIdleCallback`, at once if the table is asked
for first). Not tried: scheduling the idle work after the frame that paints the result (an
idle callback can run before that frame).

##### 36 series (sum by (service, route, status) (rate(http_requests_total[5m]))), desktop

| What | Budget | With every result | At the change to the table | In idle time (chosen) | Within budget (In idle time (chosen))? |
|---|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 18 (12, 27) | 15 (11, 21) | 15 (11, 23) | yes |
| Click on Run query to the busy state painted | 100 ms | 34 (30, 49) | 38 (29, 56) | 32 (29, 60) | yes |
| Chart to table | 100 ms | 63 (59, 97) | 79 (70, 103) | 62 (58, 99) | yes |
| Table to text | 100 ms | 34 (27, 38) | 28 (25, 36) | 28 (24, 38) | yes |
| Text to chart | 100 ms | 32 (26, 52) | 32 (28, 42) | 35 (29, 47) | yes |
| Legend row chosen: release to the chosen row painted | 100 ms | 39 (33, 65) | 33 (30, 67) | 41 (33, 51) | yes |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 107 (89, 124) | 85 (77, 133) | 83 (80, 120) | yes |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 137 (117, 157) | 115 (100, 167) | 119 (102, 168) | **no**, 119 ms |
| Release of Run query to the result painted, network included (not a budget figure) |  | 705 (690, 729) | 692 (669, 718) | 685 (681, 743) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 72 (64, 96) | 80 (72, 112) | 72 (64, 104) | yes |
| Layout shift, first load (every entry: no input is given) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (entries not marked as following input) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (every entry, those marked as following the press included) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- With every result: 20 runs, load at run start median 2.5 (1.5 to 3.7) on 4 cores, 20 of 20 runs judged, calibration 338 ms (median of 4 batches)
- At the change to the table: 20 runs, load at run start median 2.3 (1.3 to 3.1) on 4 cores, 20 of 20 runs judged, calibration 334 ms (median of 4 batches)
- In idle time (chosen): 20 runs, load at run start median 2.1 (1.3 to 2.7) on 4 cores, 20 of 20 runs judged, calibration 342 ms (median of 4 batches)

##### 200 series (viz_synthetic_series), desktop

| What | Budget | With every result | At the change to the table | In idle time (chosen) | Within budget (In idle time (chosen))? |
|---|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 12 (11, 17) | 13 (11, 32) | 14 (12, 23) | yes |
| Click on Run query to the busy state painted | 100 ms | 36 (27, 51) | 29 (24, 45) | 32 (28, 43) | yes |
| Chart to table | 100 ms | 85 (69, 111) | 88 (83, 112) | 69 (65, 89) | yes |
| Table to text | 100 ms | 34 (28, 49) | 28 (26, 55) | 29 (24, 41) | yes |
| Text to chart | 100 ms | 33 (30, 46) | 33 (30, 41) | 30 (26, 35) | yes |
| Legend row chosen: release to the chosen row painted | 100 ms | 39 (33, 59) | 37 (30, 48) | 38 (31, 61) | yes |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 157 (150, 182) | 136 (127, 199) | 150 (135, 221) | **no**, 150 ms |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 245 (237, 285) | 231 (210, 285) | 244 (222, 316) | **no**, 244 ms |
| Release of Run query to the result painted, network included (not a budget figure) |  | 1813 (1781, 1902) | 1792 (1749, 1954) | 1788 (1753, 1955) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 88 (72, 112) | 88 (88, 112) | 72 (72, 88) | yes |
| Layout shift, first load (every entry: no input is given) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (entries not marked as following input) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (every entry, those marked as following the press included) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- With every result: 20 runs, load at run start median 2.6 (1.4 to 4.0) on 4 cores, 20 of 20 runs judged, calibration 338 ms (median of 4 batches)
- At the change to the table: 20 runs, load at run start median 2.4 (1.3 to 4.3) on 4 cores, 19 of 20 runs judged, calibration 334 ms (median of 4 batches)
- In idle time (chosen): 20 runs, load at run start median 2.3 (1.5 to 3.5) on 4 cores, 20 of 20 runs judged, calibration 342 ms (median of 4 batches)

Idle time has the first variant's "Chart to table" (62 and 69 ms against 79 and 88) and the
second's "Response to paint" at 36 series (83 against 107); at 200 series the three do not
separate on "Response to paint" (150, 136 and 157 ms; the medians 134, 127 and 150). It was
chosen. These columns have no "before" beside them: run B's "before" (63 and 86 ms for
"Chart to table", 68 and 86 ms and 96 and 177 ms for the two "Response to paint" rows) was
taken two hours earlier at a lower load.

#### What is met and what is not

- **Met at the desktop layout** (run B, all 20 runs of every cell judged): press 13 to 15 ms,
  the busy state 31 to 36 ms, typing 22 to 23 ms a key, the crosshair 27 to 30 ms, table to
  text and text to chart 28 to 32 ms, a legend row 38 to 46 ms (67 to 78 before), the worst
  interaction 72 to 104 ms, layout shift 0 on a first load and on a query run with every
  entry counted.
- **Not met: a result's first paint with many series.** From the last byte, 36 series: 111
  ms in run B (before: 96) and 119 ms on the final build (tuning run); 200 series: 262 ms
  (before: 177) and 244 ms. After the harness's own copy of the body resolved: 85 and 83 ms
  at 36 series (within), 154 and 150 ms at 200 (before: 86). The regression at 200 series is
  the cost of the design system's SVG chart on a result of this size ("Needed changes in
  the design system", 15): a profile at 4x CPU put about 34 ms in the chart's model, 23 ms
  in drawing, 17 ms in aligning the series and 15 ms in garbage collection after the body
  had arrived, and about 130 ms of reading the body while it downloads.
- **Thin margins, not taken again:** "Chart to table" at the desktop layout was 97 ms (36
  series) and 101 ms (200 series) in run B and 62 and 69 ms on the final build, in one
  series of 20 runs each at a load above 2; "Response to paint" from the last byte at
  36 series is within 20 ms of the limit on both sides of it.
- **Not measured on the final build:** the phone layout, all of it (in run B, with the
  jump: the crosshair 44 to 50 ms against a limit of 50; "Chart to table" 104 and 114 ms at
  36 and 200 series against 91 and 100 before; a legend row 54 to 67 ms against 105 to 120
  before); the desktop layout at 4 series; typing and the crosshair (the two changes do not
  touch them).
- **Layout shift on a phone.** A first load gives no input, and every entry is counted: 0 in
  every "after" run of run B (20, 15 and 10 runs), 0.0031 and 0.0016 before; `e2e/app.cjs`
  now checks a phone first visit the same way (0). A query run follows a press: both sums
  were 0 in run B.

#### A typed step (run B's build, five runs each: an indication, not a judgment)

One second over three hours is 10,801 samples a series, more than the chart has pixel
columns (four series):

##### 4 series (sum by (service) (rate(http_requests_total[5m]))), desktop

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 17 (13, 21) | 12 (11, 12) | yes |
| Click on Run query to the busy state painted | 100 ms | 46 (33, 50) | 45 (38, 49) | yes |
| Chart to table | 100 ms | 37 (37, 44) | 51 (49, 52) | yes |
| Table to text | 100 ms | 25 (24, 28) | 24 (23, 31) | yes |
| Text to chart | 100 ms | 36 (28, 40) | 32 (31, 40) | yes |
| Legend row chosen: release to the chosen row painted | 100 ms | 97 (86, 114) | 127 (125, 169) | **no**, 127 ms |
| Open the time picker (a menu; the app on v9 has none in this view) | 100 ms | 67 (55, 78) | not measured |  |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 80 (80, 80) | 147 (143, 147) | **no**, 147 ms |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 147 (141, 162) | 242 (234, 253) | **no**, 242 ms |
| Release of Run query to the result painted, network included (not a budget figure) |  | 1169 (1140, 1211) | 1246 (1220, 1366) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 104 (104, 104) | 192 (152, 200) | yes |
| Layout shift, first load (every entry: no input is given) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (entries not marked as following input) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (every entry, those marked as following the press included) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 5 runs, load at run start median 2.5 (2.4 to 2.7) on 4 cores, 5 of 5 runs judged, calibration 341 ms (median of 1 batch)
- After: 5 runs, load at run start median 2.7 (2.6 to 2.8) on 4 cores, 5 of 5 runs judged, calibration 337 ms (median of 1 batch)

One minute is 181 samples a series (36 series), a quarter of what the automatic step asks
for at this width:

##### 36 series (sum by (service, route, status) (rate(http_requests_total[5m]))), desktop

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 13 (13, 14) | 14 (13, 14) | yes |
| Click on Run query to the busy state painted | 100 ms | 40 (39, 71) | 33 (27, 37) | yes |
| Chart to table | 100 ms | 87 (66, 117) | 82 (69, 99) | yes |
| Table to text | 100 ms | 50 (43, 61) | 33 (27, 36) | yes |
| Text to chart | 100 ms | 34 (32, 35) | 32 (32, 35) | yes |
| Legend row chosen: release to the chosen row painted | 100 ms | 76 (72, 121) | 35 (32, 51) | yes |
| Open the time picker (a menu; the app on v9 has none in this view) | 100 ms | 56 (55, 76) | not measured |  |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 40 (32, 41) | 61 (56, 79) | yes |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 70 (62, 81) | 69 (66, 94) | yes |
| Release of Run query to the result painted, network included (not a budget figure) |  | 566 (551, 587) | 547 (545, 563) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 112 (104, 120) | 88 (72, 104) | yes |
| Layout shift, first load (every entry: no input is given) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (entries not marked as following input) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run (every entry, those marked as following the press included) | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 5 runs, load at run start median 2.5 (2.4 to 3.0) on 4 cores, 5 of 5 runs judged, calibration 397 ms (median of 1 batch)
- After: 5 runs, load at run start median 2.4 (2.0 to 2.8) on 4 cores, 5 of 5 runs judged, calibration 338 ms (median of 1 batch)


### Bundle (built assets)

Before is the app at commit `5db517f`, after is this change, both built against the same
design-system files (gzip level 9, as `e2e/measure.cjs` computes it).

| File | Before raw | Before gzip | After raw | After gzip |
|---|---|---|---|---|
| `index-*.js` and `theme-*.js` (app, React, router, query, the chart): the shell | 476.0 kB | 156.6 kB | 456.5 kB | 146.0 kB |
| `PromqlEditor-*.js` (CodeMirror + PromQL, lazy) | 449.7 kB | 142.2 kB | 449.7 kB | 142.2 kB |
| `index-*.css` | 64.2 kB | 11.5 kB | 57.9 kB | 10.4 kB |
| `index.html` | 1.4 kB | 0.8 kB | 0.9 kB | 0.5 kB |
| Fonts (WOFF2, already compressed) | 128.8 kB | | 128.8 kB | |

The shell's script is 146.0 kB compressed (the limit is 200 kB): 10.6 kB less than before, uPlot and the app's own chart, legend, colour and number code having gone and the system's chart having come.

## Known issues and risks

- **`e2e/monitors.cjs` fails one check for about 25 minutes after each mock incident fires** (minute
  47 of every third hour UTC: 00:47, 03:47, …): "the two markers … and the firing span" expects the
  span's label "Firing since hh:mm", and the chart shortens it to "Firing" while the span is narrow.
  Seen 2026-11-28 at 16:06, 16:08 and 16:10 UTC (the last with the chart from before the legend change)
  and passing at 16:14 with the same code. The check should accept the shortened label, or the mock
  should place the incident at a fixed distance from now.
- **Released with speed rows open, on the owner's decision (2026-11-28), not on an approval.** The
  rows and their state are in "Released in this version", "Known issues: speed rows not met"; the
  points below that predate it keep their own dates. Dashboards and monitors are unlisted.
- **Run behind the gateway on a stage, once.** Stage `s16` (`../spikes/s16-app-stage/`, measured
  on Cloudflare on 2026-11-28) served this app's build with the gateway's serving code as it is
  here: the smoke test and four of the five by-hand checks passed; the rollback to a version
  without the app (check 8, second half) was not made. Before that, that the gateway serves it
  rightly rested on `serve.json` and on `e2e/prod.cjs`'s own static server.
- **The images.** The pairs under `../design-system/reviews/app-v9/compare/` were made again
  from the merged build on 2026-11-28 11:30 to 11:50 UTC (196 pairs; the "before" halves kept from
  08:14; `response.md`, "Images"), and `../design-system/reviews/app-dashboards/` at 11:18 UTC; the
  monitors images were checked against the merged build and not remade (they differ only where the
  page follows the clock). Few were looked at one by one. With "Monitors" in the navigation, the strip
  scrolls with Help and Settings partly out of view at 320 px.
- **More than 200 series, and the first paint of a whole dashboard, have no measured session** (F2 and F3 of
  `../design-system/reviews/chart-speed/second-review.md`); nor has a real phone (R4). At 36 and 200 series Explore
  paints a result inside the budget (D118c; "Known issues: speed rows not met" has the figures), measured here (CPU 4x,
  Fast 4G, the mock).
- **Speed, as it was measured for version 9.** The figures of "Speed" are older than version 10 of the chart: 119 ms at 36
  series and 244 ms at 200 on the desktop, from the last byte. The phone layout of that build was not measured, and its
  last two source changes (the scroll position kept, the table prepared in idle time) were measured only by the desktop
  tuning run, on a busy machine. Thin margins were not taken again.
- **The key.** `sessionStorage` can be read by any script on the origin; the policy allows
  scripts from the origin only and the build has no inline script, which is what stands
  between a key and an injected script. A tab that holds a key starts signed in: after a key
  is disabled, a reload shows Explore and sends one query with the dead key before the form
  appears (the query is refused by the API; nothing of the tenant's is shown). If control
  does not answer, a tab without a key cannot sign in even while the query path is up.
- **The policy allows inline styles** (the editor and the chart need them); scripts are
  strict. A stricter policy needs a change in both dependencies (README, decisions, 3).
- **A deploy while a tab is open**: the editor chunk is fetched by its old name when Explore
  first shows the editor; if the old asset is gone, that tab shows the query as plain text in
  the well until it is reloaded ("Needed changes in deploy/", Releases).
- **More samples than pixel columns** (a typed step) are drawn as they are: with a step of 1 s over three hours (10,801 samples a series, four series) a result took 242 ms from the last byte to paint (147 ms before) and choosing a legend row 127 ms (97 ms before), in five runs each on the build before the last two changes (need 6).
- **`text-body-size` is 15 px**: on iOS Safari a focused field under 16 px is understood to
  zoom the page (training knowledge, not checked on a device). The app follows the system.
- A shared link does not carry the colour map; the same link in a fresh tab colours by size
  afresh, so two tabs with different histories can colour the same address differently.
- The range-query parser (`src/api/matrix.ts`, about 600 lines) is specialised: a body it
  misreads would draw wrong numbers without an error. It is property-tested against
  `JSON.parse` on 1,000 random bodies cut anywhere and gives up its fast path on anything it
  does not expect.
- "The real API" in `e2e/real.cjs` and `e2e/contract.cjs` is the working tree of `query/`,
  `edge/`, `control/` and the gateway under `wrangler dev --local` at the moment of the run,
  other builders' edits in progress included. It is not a deployed viz.
- Unit inference is a naming heuristic and can be wrong (ratios fall back to plain numbers);
  the Unit field overrides it.
- With a typed step the query can exceed 11,000 points; the API's refusal is shown, with
  "Use the automatic step".
- Relative ranges re-resolve "now" when the page's width crosses a 100 px bucket, which
  refetches on resize.
- The favicon is an SVG file and cannot read the tokens; it repeats the two `ink` values.
- The page jumped to the top after every change of form on a phone until late in this change
  (fixed, checked, a mutant). It was found by a speed run dying, not by a check or a review:
  other positions that matter (a long table, a reload) have no check of their own beyond the
  layout-shift ones.
- The URL's `view` follows 300 ms after the last change of form. A Back press inside those
  300 ms keeps the form on screen and writes it into the entry Back went to.
- `e2e/measurements/` still holds the earlier changes' files (`fixes-*`, `rapi-*`, `cand-*`,
  `tune-*`, `fingerprint-*`, `mutants*.txt`): their tables are under "Earlier changes".
- Not tested: Safari itself ("In Firefox and WebKit" says what its engine does), real touch hardware, a screen
  reader by ear, enlarged text as distinct from zoom, a deployed viz, a clock change inside the window.

## Earlier changes: their verification and speed (2026-11-19, before v9)

Kept as it was written, for the decisions it carries (the streaming parser, the retry rules,
the mock's contract). **It describes the app before the move to design system v9**: the
suites `e2e/run.cjs`, `e2e/design.cjs` and `e2e/fixes.cjs`, the uPlot chart, the legend, the
time picker and the Settings dialog it names no longer exist (what replaced each check is in
"Verification" above), and its mutants broke code that is gone; `e2e/errors.cjs`,
`e2e/contract.cjs`, `src/api/` and the mock are as it says, with the differences this change
made stated above. No figure here was judged: every run started above the core count.


Run on 2026-11-19, Node 22.23, on a machine shared with other builders (load average 9 to
26 on 4 cores), the real stack under `wrangler dev --local` on port 8851. The four mock suites
ran last at 03:24 to 03:28 UTC, and the unit tests, typecheck and build at 03:30 to 03:32,
on the final source.
Two edits came after the 01:43 run of the two real-API suites: the grid's point count in
`src/lib/series.ts` (found by the mutation run, below) and the stack's readiness check in
`e2e/lib.cjs` and `real/stack.mjs`; their re-run could not be counted (the table says why).

| Check | Result |
|---|---|
| `npm test` | 160 tests in 14 files pass (two workers) |
| `npx tsc --noEmit` | passes |
| `npm run build` | passes (its prebuild regenerates `design-system/dist` and `bundle.css`; nothing in `design-system/` changed) |
| `node ../design-system/tools/check.mjs src` | **fails**: contrast and structure 552/552, but 4 literal values, all in `src/app.css` (lines 6, 23, 90, 122: an ignore without a reason, `100vh`, `100vw`, `90%`). `app.css` is unchanged since 2026-11-18 20:03; the check's rules were tightened since (`design-system/tools/check.mjs`, 2026-11-19). This change may not edit `app.css`; the four are left for the system migration (Known issues) |
| `node e2e/run.cjs` | 54 of 54 checks pass |
| `node e2e/design.cjs` | 52 of 52 checks pass |
| `node e2e/fixes.cjs` | 37 of 37 checks pass, including the 60 s stop |
| `node e2e/errors.cjs` | 15 of 15 checks pass |
| `node e2e/contract.cjs` | 82 of 82 checks pass (01:43 UTC): 59 requests to both, compared, 22 of them value by value, and the limits-record refusal (one wording difference, reported, not failed: the mock's "aggregation "limitk" (not implemented …)" against the real "limitk / limit_ratio aggregations"). The answers file is that run's. **Re-run at 03:27 on the final source: not counted**: the real API answered 500 `internal` "the query engine could not be loaded" to every query, because `engine/wasm-query/js/index.ts` (changed 03:24) expects module ABI 3 and `viz_query.wasm` (00:50) is ABI 2, another engineer's change in progress; 9 of 60 checks passed, and it also found a 30th cost header in the working tree of `query/` |
| `node e2e/real.cjs` | 28 of 28 checks pass on the real API (01:44 UTC; one page error is expected and checked for: the PromQL linter's stack overflow on a 5,000-term query). The 03:28 re-run stopped at its first page for the same engine mismatch |
| axe-core 4.14 | 0 serious or critical violations in 16 runs (5 in `run.cjs`, 8 in `design.cjs`, 3 in `fixes.cjs`) |
| `MUTANTS=real node e2e/mutants.cjs` | first run 23 of 25 killed; the 2 survivors answered with tests (one found a bug, fixed) and re-run with a new mutant: 26 of 26 killed (table below) |
| `MUTANTS=fixes node e2e/mutants.cjs`, `node e2e/mutants.cjs` | not re-run in this change; their results below are from the changes that wrote them |

Changed checks in this change (none deleted): `e2e/errors.cjs` tests the 1, 2, 4 s retries
with the `platform` failure (the real API's busy refusal now carries `Retry-After: 1`, which
gained its own check), and checks that an answer that is not the API's is not called the
API's; the 401 checks expect "No API key is set" without a key and gained an unknown-key
case. `e2e/real.cjs` expects the step advice and "Use the automatic step" for too many points
(and that the button runs the query with the automatic step), the query-text advice for a
16 KiB query, the banner's three wordings, and gained a 100 ms step and a `max_samples`
refusal. `e2e/fixes.cjs`'s focus walk reaches "Run the query again" through `limitk(1, up)`
(PromQL the mock does not run) and "Use the automatic step" through too many points; both
hand focus to Run query. `e2e/contract.cjs` gained eight requests on times and steps.

Unit tests added in this change: the error kinds, advice and answer line for every answer of
the real API and the platform's 503 (`errors.test.ts`); the window in whole milliseconds,
with a property over random windows and steps (`lib.test.ts`); a sub-second step kept on the
grid with its gap (`series.test.ts`); the mock's millisecond grid, its resolution count and
its time and step parsing against the real stack's answers (`mock/promql.test.ts`).

From the review fixes, one existing check changed: `e2e/design.cjs` expected the segmented control's pressed fill to
be the `rule` token. While this work ran, the system added a `pressed` token and moved
`:active` to it, so the check now expects `pressed` when the system defines one and `rule`
before. No check was deleted.

Unit tests cover what they did before (downsampling, step selection, URL round-trip, digest,
API client, the mock's PromQL), the typed-array parser (`matrix.test.ts`: properties against
`JSON.parse` over bodies cut anywhere, the fast path for the bodies APIs send, the fallback),
and for the review fixes: what a result says about itself
(`describe.test.ts`), series names with three properties over random label sets
(`naming.test.ts`), the colour assignment with two properties (`assign.test.ts`), value and
unit apart and where a column's unit goes (`units.test.ts`), `alignMatrix` property-tested
equal to its previous implementation (`series.test.ts`), autocomplete debounce and abort
(`promClient.test.ts`), and tap toggling, zoom, focus fallbacks, the focus keeper's filter
and the wording of ages, steps and presets (`interaction.test.ts`).

`e2e/fixes.cjs` (37 checks) covers B1 while waiting, cancelled, after an error, waiting after
an error and stopped at 60 s; focus after 27 interactions (never the body); typing renders no
React component and autocomplete is debounced; the URL's form after a quick round trip and
Back; colours in palette order, kept by survivors of a filter and by a reload, never more
than eight, one Other row; names, full names on focus, tap and in the text view; units once
per head; tap toggling, the touch hint and the zoom buttons on an emulated phone; and axe in
three of those states.

`e2e/run.cjs` is the earlier suite with its selectors updated. Three checks changed meaning,
none was deleted:
- "PromQL syntax highlighting is applied" is now "the query is one ink": the system's query
  well does not colour tokens by type.
- "24 h resolves to a 1 m step at 1440 px" is now 2 m: with the system's 24 px gutters the
  panel is 1392 px wide, one 100 px bucket lower than before.
- The table and JSON checks select them through the segmented control (`view=`), not tabs.
It also gained a check that the ninth series and beyond fold into Other.

`e2e/design.cjs` checks, in every state of the view (chart, table, text, JSON, time picker,
command palette, settings, 36 series, empty, error, start, help) and in both themes where
colour is involved: one blue button; no computed colour outside the values in `tokens.json`
(every rendered element and its `::before`, `::after`, `::placeholder`: text, background,
border, outline, decoration, caret, SVG paint, shadow and gradient colours); the pressed fill;
busy and the ignored second press; the progress line at 150, 450, 800 and 3000 ms of mock
latency; Cancel aborting the request; the age counting; the main flow by keyboard alone in
reading order with the ring at each of 27 stops; with an emulated touch device, 44 px hit
areas with no overlap; no sideways page scroll at 400 px; no text under 11 px; no transition
left under reduced motion.

axe ran on: main view light, main view dark, text view light, help dark, start state at
400 px (in `run.cjs`); table, time picker, command palette, settings, empty and error at
1440 px, chart and table at 400 px (in `design.cjs`). Two serious findings appeared while
restyling and were fixed: the query well and the editor inside it were both scroll regions
with nothing focusable by axe's rules.

### Mutants of the earlier changes

**This change** (`MUTANTS=real node e2e/mutants.cjs`, results in
`e2e/measurements/mutants-real.txt`): one property broken at a time in a copy of the app in
the session's scratch area (never in the checkout), the copy rebuilt, the unit tests and
`e2e/errors.cjs` run. First run: 25 mutants, **23 killed, 2 survived**. Both survivors were
answered with a test, and those two and one mutant added for the bug the second test found
were run again alone: **26 of 26 killed**.

| Mutant | Caught by |
|---|---|
| parser: a number is scaled by multiplying by a power of ten below 1 (inexact) | the parser's properties against `JSON.parse` and `Number`; the real API's and the mock's bodies; the alignment property |
| parser: digits past 2^53 are computed, not read by `Number()` | the parser's properties; `readNumber` against `Number` |
| parser: "+Inf" is read as NaN | the parser's properties and fixed bodies |
| parser: a sample cut in two by the network loses its first character | the property over bodies cut anywhere |
| parser: an escaped quote in a label value ends the metric object early | the parser's properties |
| parser: a time that is not a JSON number is accepted | **survived the first run**: no test fed a leading zero (`01`) through the compact path. Now killed by the check that `01`, `00`, `-01`, `0123`, `.5`, `5.`, `1.e3` and `-` are refused as `JSON.parse` refuses them, compact and spaced |
| parser: the body text the JSON form reads is the first piece only (the lazy join) | the property that the text is the body, cut anywhere |
| alignment: a gap is 0, not NaN | alignment and gap tests; `e2e/errors.cjs` page checks |
| alignment: the grid tolerance is a fraction of a step | **survived the first run**: the test used a 0.1 s step, which at this epoch stays within 1e-6 of a step (9.5e-7 at worst), so it could not tell. Now killed by the same test at 2 ms and 1 ms steps, which also found that the grid's point count used a 1e-9-of-a-step margin and could drop the last point of a millisecond step (fixed: the count uses the same 5 µs) |
| alignment: the grid's points are counted with 1e-9 of a step | the millisecond-step test (added with the fix above) |
| window: computed in fractional seconds | the window property (`lib.test.ts`) |
| chart: a NaN gap reaches the renderer as a value | the downsampling tests |
| statistics: a NaN gap counts as a value | the statistics tests |
| errors: the API's time limit (503 `timeout`) is retried as if busy | the kinds of every real answer; retry rules; `e2e/errors.cjs` (not retried) |
| errors: `Retry-After` is ignored | the delay tests; `e2e/errors.cjs` (asked again in 1 s, 10 s) |
| errors: retries ignore the 60 s stop | the retry rules |
| errors: the waiting line does not say the API is busy | `e2e/errors.cjs` |
| errors: a refused key is told to change the query | the advice tests; `e2e/errors.cjs` |
| errors: the button of a refused key runs the query again instead of opening Settings | `e2e/errors.cjs` |
| errors: `Retry-After` as an HTTP date is not read | `parseRetryAfter` tests |
| warnings: the banner does not say the result may be incomplete | `e2e/errors.cjs` |
| autocomplete: lookups are not bounded by the page's time range | the lookup-window test (`promClient.test.ts`) |
| errors: a step too small for the range is advised as a change to the query | the kinds and the step advice tests |
| errors: every limit is advised as "narrow the time range" | the limit advice test |
| errors: a 401 with no key set says the key was refused | the key advice test; `e2e/errors.cjs` (no key) |
| errors: an answer that is not the API's is reported as "the API answered" | `e2e/errors.cjs` (the platform's 503) |

The full "caught by" lists are in the results file. What the mutation run does not cover:
the mock's own changes, which the contract test checks against the real API instead: run
against the mock as it stood at the restart (commit `6488856`; HTTP only, the limits-record
case left out), it passes 27 of 80 checks and fails on `Vary`, the set of cost headers, the
timestamps of the fractional-start and 1.5 ms cases, and the status of the sub-millisecond
step, the 0.9817 s step and 11,000 steps; and the shell's banner wording (checked by
`e2e/real.cjs`, not by a mutant).

**The review fixes** (`MUTANTS=fixes node e2e/mutants.cjs`, results in
`e2e/measurements/mutants-fixes.txt`): one property broken at a time, the app rebuilt, the
unit tests and `e2e/fixes.cjs` (without its 60 s case) run. 15 of 15 killed:

| Mutant | Result | Caught by |
|---|---|---|
| B1: the unit comes from the pending query (the editor's text), not the result on screen | killed | 3 unit tests, e.g. “a result describes itself (B1) takes the unit from the result on screen, not fro”; 7 e2e checks, e.g. “B1 waiting: unit, legend, chart name, range and the unit select describe the res” |
| B1: the digest is titled with the pending query | killed | 2 unit tests, e.g. “a result describes itself (B1) titles the digest and names the chart with the re”; 2 e2e checks, e.g. “B1 waiting: the digest title, the table head and the JSON are the result's, not ” |
| B1: the chart is named after the pending query (in the page, past the derivation) | killed | 3 e2e checks, e.g. “B1 waiting: unit, legend, chart name, range and the unit select describe the res” |
| B1: the head does not say "Showing the previous query" | killed | 1 unit test, e.g. “a result describes itself (B1) says plainly when the result is not the answer to”; 3 e2e checks, e.g. “B1 waiting: unit, legend, chart name, range and the unit select describe the res” |
| B3: typing re-renders the page (the draft is page state again) | killed | 1 e2e check, e.g. “B3: typing 60 characters renders no React component (the page, the query row, th” |
| B3: the deferred URL update leaves its guard set after a quick round trip (Back is then ignored) | killed | 1 e2e check, e.g. “B3: the URL's view follows a change of form, and Back after a quick round trip s” |
| B3: the focus keeper reads layout after every DOM change | killed | 1 unit test, e.g. “focus after a control goes away (M3) looks only at changes that can take the foc” |
| M3: focus is left on the body after Cancel (the keeper moves nothing) | killed | 2 e2e checks, e.g. “M3: after Cancel by keyboard, focus is on Retry, with the ring” |
| M5: duplicate display names (shortening ignores collisions) | killed | 2 unit tests, e.g. “series names (M5) does not shorten when shortening would make two series look th” |
| M7: every cell repeats the unit | killed | 3 unit tests, e.g. “where the unit goes: once in the head, or on every value (M7) a column with one ”; 4 e2e checks, e.g. “B1 baseline: the request-rate result states its unit once in the head and in eac” |
| M2: a survivor is repainted (the previous assignment is ignored) | killed | 4 unit tests, e.g. “series assignment (M2) survivors keep their colour when a filter removes other s”; 1 e2e check, e.g. “M2: survivors keep their colour when a filter removes other series” |
| M2: a ninth coloured series | killed | 5 unit tests, e.g. “series assignment (M2) never colours more than eight series; the rest are ONE Ot”; 3 e2e checks, e.g. “M2: never more than eight coloured series, each on its own series token” |
| M2: every member of Other is its own legend row | killed | 2 e2e checks, e.g. “M2: never more than eight coloured series, each on its own series token” |
| M4: a tap on a legend row does nothing on touch | killed | 1 e2e check, e.g. “M4: on a coarse pointer a tap on a legend row toggles that series, with no modif” |
| M4: a tap isolates instead of toggling (a modifier is needed on touch) | killed | 1 unit test, e.g. “touch parity (M4) a tap toggles the series; a mouse needs a modifier”; 1 e2e check, e.g. “M4: on a coarse pointer a tap on a legend row toggles that series, with no modif” |

This run found two weaknesses, fixed and re-run: after Cancel with focus lost, the e2e run
stopped at its next step, so the 27-interaction focus check never ran; and the random-label
property did not find the duplicate names (a property over long values that differ only in
the middle now does). The focus keeper's layout mutant changes speed, not behaviour, and is
caught only by the unit test of its filter.

**The restyle** (`node e2e/mutants.cjs`), not re-run after the review fixes. Each line of
`e2e/measurements/mutants.txt` is one property broken in the source, the app rebuilt, and
`e2e/design.cjs` run:

| Mutant | Caught by |
|---|---|
| a second blue button (Save settings) | one blue button per view (light, dark) |
| a literal colour in `app.css` | no computed colour outside the token set (light, dark); axe contrast |
| the second press is not ignored | a second press while the query runs is ignored |
| progress shown after 100 ms | 150 ms wait: no progress line; 800 ms wait: appears after 400 ms |
| progress not held for 300 ms | 450 ms wait: a line that was shown is kept 300 ms |
| Cancel offered after 500 ms | 800 ms wait: no Cancel yet; 3 s wait: Cancel at 2 s |
| Cancel does not abort the request | Cancel aborts the request and says so |
| rows of controls 4 px apart | coarse pointer: no two hit areas overlap |
| no focus ring on the query editor | keyboard: the ring is drawn at every stop |
| toolbar fields do not shrink or wrap | 400 px: nothing scrolls the page sideways (light, dark) |
| the popover does not take focus | keyboard: the time picker takes focus and returns it |
| legend rows stay 32 px with a coarse pointer | coarse pointer: every control has a 44 px hit area |
| the toolbar does not wrap (`flex-wrap: nowrap`) | survived: the fields shrink and the group wraps inside itself, so nothing scrolls sideways and no property is broken |

One weakness found this way: the coarse-pointer version of the sideways-scroll check did not
fail on the "toolbar fields" mutant; the fine-pointer 400 px checks did. Why was not
investigated.

### Speed of this change (the real API, and the response path)

Measured here with `e2e/measure.cjs` (`node e2e/summarise.cjs` prints the tables): Chromium,
CPU throttled 4x, network shaped to DevTools' Fast 4G, a fresh context per run, the 75th
percentile of 20 runs (median, maximum), in alternating batches of five runs. Desktop is
1440 x 900 with a fine pointer; phone is 400 x 800 with touch, a coarse pointer and device
scale 2 (presses are touches, the crosshair a touch drag), as `design-system/tools/speed.mjs`
sets them. The page is Explore over the fixed three-hour window; the 36- and 200-series
bodies come from the mock over the shaped network, gzip-compressed as the real API sends them
(0.88 MB and 3.4 MB of JSON; 0.84 MB on the wire for 200 series). This is the application, not
the system's fixture page.

**Load.** The machine was shared with other builders throughout (mutation runs, model
checkers, Rust builds): the 1-minute load average at the start of every run is in the files
and under every table, and **no run was judged**: the load was above the 4 cores in every
one of the 380 runs, between 4.8 and 26.3. Every timing figure below is printed, not judged
(design-system README, "Load"); layout shift is judged. The calibration task (the loop of
`tools/speed.mjs`, timed in Node before each batch) took 294 to 894 ms over the 35 batches;
no idle figure could be taken here. On a quieter machine
every timing would be lower; the comparisons hold because the columns alternated in batches
and share the load.

**Two harness corrections** made before these runs. (1) "Response to paint, from the last
byte" now starts at the last byte also for a body read in a worker (the worker's own
Resource Timing, moved to the page's clock); the earlier partial files (`cand-*` at the
restart) had no such figure for the worker. (2) DevTools' CPU throttling does not throttle a
dedicated worker as it throttles the page: the same loop ran 3.5 to 4.4 times slower on the
page at 4x and 1.4 to 1.6 times slower in a worker (measured here, two rounds). Work moved
into a worker is therefore measured at roughly a third of its throttled cost, and candidate W
below cannot be compared fairly with the others.

#### Reading the body: four candidates

The same workload four ways, each built from the same source but for the one step, against
the same design-system snapshot, and each rendering exactly the same thing: before any time
was compared, `e2e/fingerprint.cjs` recorded for 4, 36 and 200 series the chart's pixels
(SHA-256 of the canvas), the legend with Other opened, every table row, the text digest and
the JSON form, and the four builds were identical in all fifteen (the JSON form shows its
first 60,000 characters; those were compared). The parsers also read each other's output:
`src/api/matrix.test.ts` checks the streaming parser against `JSON.parse` and `Number` on
1,000 random bodies cut into pieces anywhere, and `src/lib/series.test.ts` checks that both
align to what the previous implementation gave.

- **A**: the app before this change (commit `060d3bd`): `JSON.parse` of the whole body, then
  every sample a boxed number in `(number | null)[]` columns.
- **B**: this change, but the body read whole (`res.text()`) and `JSON.parse`d, then copied
  into Float64Arrays (`fromJson`).
- **C**: this change: the body read as it arrives into Float64Arrays (`src/api/matrix.ts`),
  on the main thread.
- **W**: C in a dedicated worker (`src/api/matrixWorker.ts`): the worker fetches and parses,
  the arrays come back by transfer and the text by copy. **Not comparable** (above): the
  worker is not throttled like the page.

Desktop, 20 runs each, typing and crosshair left out (they do not touch the body), in
alternating batches of five (A, B, C, W, A, …). Files `e2e/measurements/cand-{A,B,C,W}-{36,200}.json`;
they replace the partial files of the same names left at the container restart (at most 8
runs each, the earlier timing, no figure from the last byte for W).

#### 36 series (sum by (service, route, status) (rate(http_requests_total[5m]))), desktop

| What | Budget | A | B | W | C | Within budget (C)? |
|---|---|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 23 (19, 90) | 26 (16, 96) | 28 (22, 74) | 30 (20, 138) | within, not judged (load > cores) |
| Click on Run query to the busy state painted | 100 ms | 45 (35, 215) | 50 (44, 107) | 43 (37, 415) | 48 (43, 363) | within, not judged (load > cores) |
| Chart to table | 100 ms | 116 (73, 552) | 104 (78, 475) | 105 (61, 285) | 143 (80, 194) | over, not judged (load > cores) |
| Table to text | 100 ms | 90 (72, 255) | 54 (45, 128) | 55 (46, 310) | 61 (46, 173) | within, not judged (load > cores) |
| Text to chart | 100 ms | 46 (35, 136) | 54 (42, 178) | 41 (39, 58) | 43 (38, 157) | within, not judged (load > cores) |
| Open the time picker | 100 ms | 79 (68, 270) | 84 (66, 206) | 62 (58, 514) | 79 (61, 282) | within, not judged (load > cores) |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 261 (136, 330) | 170 (101, 270) | 195 (122, 282) | 138 (79, 266) | over, not judged (load > cores) |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 290 (176, 390) | 266 (173, 661) | 214 (128, 286) | 190 (135, 392) | over, not judged (load > cores) |
| Release of Run query to the result painted, network included (not a budget figure) |  | 1015 (868, 1738) | 1040 (924, 1700) | 1049 (886, 1513) | 1121 (780, 2199) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 144 (128, 464) | 112 (104, 448) | 176 (88, 472) | 152 (112, 336) | within, not judged (load > cores) |
| Layout shift, first load | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- A: 20 runs, load at run start median 18.1 (9.8 to 22.7) on 4 cores, 0 of 20 runs judged, calibration 723 ms (median of 4 batches)
- B: 20 runs, load at run start median 16.8 (10.1 to 22.1) on 4 cores, 0 of 20 runs judged, calibration 557 ms (median of 4 batches)
- W: 20 runs, load at run start median 17.6 (10.7 to 23.1) on 4 cores, 0 of 20 runs judged, calibration 773 ms (median of 4 batches)
- C: 20 runs, load at run start median 17.8 (12.0 to 26.3) on 4 cores, 0 of 20 runs judged, calibration 584 ms (median of 4 batches)

#### 200 series (viz_synthetic_series), desktop

| What | Budget | A | B | W | C | Within budget (C)? |
|---|---|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 37 (22, 137) | 34 (20, 79) | 29 (21, 64) | 35 (20, 78) | within, not judged (load > cores) |
| Click on Run query to the busy state painted | 100 ms | 59 (35, 416) | 49 (42, 196) | 58 (35, 132) | 46 (35, 121) | within, not judged (load > cores) |
| Chart to table | 100 ms | 118 (66, 227) | 109 (67, 338) | 91 (63, 406) | 80 (68, 211) | within, not judged (load > cores) |
| Table to text | 100 ms | 85 (69, 140) | 53 (44, 175) | 46 (40, 120) | 55 (46, 154) | within, not judged (load > cores) |
| Text to chart | 100 ms | 50 (42, 177) | 39 (33, 157) | 49 (39, 169) | 65 (38, 188) | within, not judged (load > cores) |
| Open the time picker | 100 ms | 69 (60, 158) | 74 (63, 364) | 80 (64, 277) | 96 (74, 506) | within, not judged (load > cores) |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 175 (142, 590) | 119 (92, 318) | 141 (106, 437) | 107 (79, 854) | over, not judged (load > cores) |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 426 (383, 1381) | 398 (357, 1191) | 190 (139, 607) | 240 (191, 1951) | over, not judged (load > cores) |
| Release of Run query to the result painted, network included (not a budget figure) |  | 3152 (2591, 5276) | 2884 (2348, 4479) | 2785 (2431, 3829) | 2819 (2257, 4531) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 152 (80, 408) | 176 (104, 360) | 120 (80, 392) | 136 (88, 576) | within, not judged (load > cores) |
| Layout shift, first load | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run | 0.05 | 0.0000 (0.0000, 0.0002) | 0.0000 (0.0000, 0.0002) | 0.0000 (0.0000, 0.0002) | 0.0000 (0.0000, 0.0002) | yes |

- A: 20 runs, load at run start median 18.0 (8.9 to 23.3) on 4 cores, 0 of 20 runs judged, calibration 723 ms (median of 4 batches)
- B: 20 runs, load at run start median 17.7 (12.1 to 22.8) on 4 cores, 0 of 20 runs judged, calibration 557 ms (median of 4 batches)
- W: 20 runs, load at run start median 18.9 (12.4 to 22.1) on 4 cores, 0 of 20 runs judged, calibration 773 ms (median of 4 batches)
- C: 20 runs, load at run start median 17.1 (11.4 to 25.4) on 4 cores, 0 of 20 runs judged, calibration 584 ms (median of 4 batches)

**What the candidates show** (all not judged, load 9 to 26): from the last byte to the
painted result, C took 190 ms at 36 series and 240 ms at 200 series at the 75th percentile,
against 290 and 426 ms for A and 266 and 398 ms for B; W's 214 and 190 ms are not comparable
(its parsing ran about three times too fast). B shows that typed arrays alone (A to B: 290 to
266, 426 to 398 ms) are not what helps at 200 series; reading the body while it downloads
(B to C) is. All three fair candidates are over the 100 ms budget at this load. C was kept.

**Tuning, each candidate on its own** (steps in order; "measured" says how):

- **C, the streaming parser** (the previous session's steps are as its code comments record
  them; their figures were not kept):
  1. The unit cut at the end of one piece is finished on a short junction string (the cut
     unit plus the next piece's first 1,024 characters), and the rest of the piece is read
     from the piece itself: reading through `pending + chunk` (a V8 cons string) was "about
     twice as slow" (code comment; no figure kept).
  2. The compact pair `[t,"v"]` is found with `indexOf` (native) before the general loop
     (code comment: "faster than a loop here"; no figure kept).
  3. The text digest is prepared when the browser is idle after a result arrives
     (`requestIdleCallback`), so the first switch to the text form only renders it (about
     15 ms at 4x for 200 series, code comment).
  4. This session: the body's text (3.4 MB for 200 series) is joined when the JSON form
     first reads it, not in `finish()`. Measured with the CPU profiler at 4x CPU and Fast 4G
     (two runs, load about 20): the join took 10 and 55 ms of main thread in the 100 ms after
     the last byte; in Node, unthrottled, one `finish()` took 12 ms. Then measured in the
     harness, C against C with this step (C2), 200 series, 10 runs each, alternating (load
     median 5.8 and 7.6, 4.8 to 12.7; not judged): from the last byte 218 (163, 292) ms
     against 213 (179, 224) ms; release to paint 2,057 against 1,867 ms. **No difference the
     harness can show at this load.** Kept: the profile shows the join gone from the response
     path, the rendered result is identical (fingerprints), and the join now happens only if
     the JSON form is opened. Files `e2e/measurements/tune-{C,C2}-200.json`.
  5. Considered, not adopted: aligning in place, i.e. using the parser's own Float64Array as
     the column when a series has every grid point and every value finite. In Node, warm, it
     took `alignSeries` for 200 series from 1.1 to 0.5 ms (median of 50); in the page it runs
     once per result and cold (17 to 40 ms at 4x in the profiles), so the saving there is
     unknown and below what this machine's noise lets the harness see, and it would share
     the result's arrays with the parser.
  6. Observed, not acted on: the parser costs more the smaller the pieces. In Node,
     unthrottled, 200 series: 44 ms in one piece, 58 ms in 64 KiB pieces, 76 ms in 4 KiB
     pieces (medians of 35, load about 13; minima 19, 23 and 26 ms). The browser hands the
     reader pieces of 4 to 130 KB (seen in the timeline below).
- **B, `JSON.parse` into typed arrays**: one indexed pass over the parsed pairs, the special
  values compared before `Number()`. Nothing else was tried: its cost is `JSON.parse` of the
  whole body after the last byte, which no loop around it can move.
- **W, the worker**: the arrays are transferred, not copied; the text is posted (a copy). Not
  tuned further, because its figures cannot be compared (above).
- **A** is the app before this change and was not changed.

**Where the time after the last byte goes** (C, 200 series, an instrumented copy of the
build, 4x CPU, Fast 4G, three runs, load about 20; times from the last byte): the body
arrives over about 0.85 s in 180 to 260 pieces and parsing keeps up with it (160 to 210 ms
of parsing in all, under 2 ms after the last byte); `finish()` 9 to 34 ms (the join, since
removed); then 70 to 80 ms in which the profiler sees mostly native work ("(program)") and
the query library's notification; then the render of the new result (aligning 10 to 40 ms,
names, statistics, colours, the chart's redraw) in one task of 70 to 100 ms; the next frame
comes 185 to 315 ms after the last byte. What the native work is was not found.

#### Before and after: desktop

Before is the app at commit `060d3bd` (the review fixes), after is this change; both built against the same
design-system snapshot, each rendering the three cases identically (`e2e/fingerprint.cjs`: `fingerprint-cand-A.json`,
`fingerprint-after.json`). 20 runs each, alternating batches of five, typing and crosshair included. Files
`e2e/measurements/rapi-{before,after}-{4,36,200}.json`.

#### 4 series (sum by (service) (rate(http_requests_total[5m]))), desktop

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 36 (22, 172) | 27 (19, 111) | within, not judged (load > cores) |
| Click on Run query to the busy state painted | 100 ms | 104 (42, 382) | 55 (44, 162) | within, not judged (load > cores) |
| Typing: keydown to the next frame, 75th percentile of the 60 keys of a run | 50 ms | 34 (30, 51) | 33 (30, 47) | within, not judged (load > cores) |
| Typing: the slowest key of a run (not a budget figure) |  | 142 (66, 278) | 148 (93, 235) |  |
| Typing: keys over 50 ms, of 60 |  | 8 (2, 16) | 5 (2, 14) |  |
| Crosshair: pointer move to the next frame | 50 ms | 29 (26, 62) | 27 (26, 54) | within, not judged (load > cores) |
| Chart to table | 100 ms | 81 (48, 201) | 53 (40, 172) | within, not judged (load > cores) |
| Table to text | 100 ms | 63 (39, 117) | 34 (30, 57) | within, not judged (load > cores) |
| Text to chart | 100 ms | 45 (38, 146) | 41 (37, 87) | within, not judged (load > cores) |
| Open the time picker | 100 ms | 94 (77, 253) | 68 (57, 286) | within, not judged (load > cores) |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 72 (51, 182) | 60 (41, 104) | within, not judged (load > cores) |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 87 (63, 243) | 73 (58, 190) | within, not judged (load > cores) |
| Release of Run query to the result painted, network included (not a budget figure) |  | 585 (536, 852) | 550 (526, 626) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 112 (88, 368) | 112 (64, 184) | within, not judged (load > cores) |
| Worst interaction, Event Timing, the whole run | 200 ms | 160 (112, 368) | 160 (112, 232) | within, not judged (load > cores) |
| Layout shift, first load | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 20 runs, load at run start median 14.7 (6.8 to 19.0) on 4 cores, 0 of 20 runs judged, calibration 602 ms (median of 4 batches)
- After: 20 runs, load at run start median 13.6 (10.1 to 16.0) on 4 cores, 0 of 20 runs judged, calibration 749 ms (median of 4 batches)

#### 36 series (sum by (service, route, status) (rate(http_requests_total[5m]))), desktop

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 33 (21, 118) | 30 (25, 57) | within, not judged (load > cores) |
| Click on Run query to the busy state painted | 100 ms | 50 (43, 212) | 51 (42, 202) | within, not judged (load > cores) |
| Typing: keydown to the next frame, 75th percentile of the 60 keys of a run | 50 ms | 33 (31, 50) | 33 (30, 41) | within, not judged (load > cores) |
| Typing: the slowest key of a run (not a budget figure) |  | 135 (112, 237) | 151 (104, 294) |  |
| Typing: keys over 50 ms, of 60 |  | 7 (5, 14) | 7 (4, 10) |  |
| Crosshair: pointer move to the next frame | 50 ms | 35 (31, 54) | 31 (29, 62) | within, not judged (load > cores) |
| Chart to table | 100 ms | 102 (55, 298) | 86 (63, 294) | within, not judged (load > cores) |
| Table to text | 100 ms | 93 (58, 161) | 51 (44, 205) | within, not judged (load > cores) |
| Text to chart | 100 ms | 43 (38, 164) | 51 (38, 250) | within, not judged (load > cores) |
| Open the time picker | 100 ms | 72 (64, 108) | 76 (65, 270) | within, not judged (load > cores) |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 206 (127, 272) | 155 (85, 298) | over, not judged (load > cores) |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 243 (183, 438) | 199 (140, 420) | over, not judged (load > cores) |
| Release of Run query to the result painted, network included (not a budget figure) |  | 1036 (779, 2577) | 852 (761, 1430) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 144 (72, 264) | 136 (88, 224) | within, not judged (load > cores) |
| Worst interaction, Event Timing, the whole run | 200 ms | 184 (144, 296) | 224 (144, 264) | over, not judged (load > cores) |
| Layout shift, first load | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 20 runs, load at run start median 15.6 (6.3 to 18.0) on 4 cores, 0 of 20 runs judged, calibration 602 ms (median of 4 batches)
- After: 20 runs, load at run start median 13.9 (10.9 to 18.2) on 4 cores, 0 of 20 runs judged, calibration 749 ms (median of 4 batches)

#### 200 series (viz_synthetic_series), desktop

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 30 (22, 67) | 22 (17, 138) | within, not judged (load > cores) |
| Click on Run query to the busy state painted | 100 ms | 63 (40, 170) | 49 (37, 184) | within, not judged (load > cores) |
| Typing: keydown to the next frame, 75th percentile of the 60 keys of a run | 50 ms | 35 (34, 44) | 33 (31, 36) | within, not judged (load > cores) |
| Typing: the slowest key of a run (not a budget figure) |  | 132 (101, 212) | 222 (94, 305) |  |
| Typing: keys over 50 ms, of 60 |  | 8 (4, 12) | 6 (3, 12) |  |
| Crosshair: pointer move to the next frame | 50 ms | 34 (29, 54) | 31 (29, 48) | within, not judged (load > cores) |
| Chart to table | 100 ms | 106 (68, 302) | 71 (66, 566) | within, not judged (load > cores) |
| Table to text | 100 ms | 75 (60, 301) | 60 (39, 210) | within, not judged (load > cores) |
| Text to chart | 100 ms | 43 (35, 64) | 44 (38, 208) | within, not judged (load > cores) |
| Open the time picker | 100 ms | 64 (55, 478) | 68 (59, 388) | within, not judged (load > cores) |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 155 (123, 495) | 105 (86, 276) | over, not judged (load > cores) |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 449 (378, 1332) | 233 (188, 353) | over, not judged (load > cores) |
| Release of Run query to the result painted, network included (not a budget figure) |  | 2637 (2377, 3329) | 2474 (2289, 5374) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 152 (80, 368) | 112 (72, 472) | within, not judged (load > cores) |
| Worst interaction, Event Timing, the whole run | 200 ms | 184 (160, 368) | 232 (152, 472) | over, not judged (load > cores) |
| Layout shift, first load | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |
| Layout shift, query run | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0002) | yes |

- Before: 20 runs, load at run start median 14.4 (8.0 to 16.8) on 4 cores, 0 of 20 runs judged, calibration 602 ms (median of 4 batches)
- After: 20 runs, load at run start median 14.0 (10.6 to 20.3) on 4 cores, 0 of 20 runs judged, calibration 749 ms (median of 4 batches)

#### Before and after: phone (400 x 800, touch)

The same builds and alternation, 36 and 200 series. Files
`e2e/measurements/rapi-{before,after}-phone-{36,200}.json`.

#### 36 series (sum by (service, route, status) (rate(http_requests_total[5m]))), phone

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 23 (20, 51) | 32 (23, 67) | within, not judged (load > cores) |
| Click on Run query to the busy state painted | 100 ms | 77 (61, 150) | 76 (62, 260) | within, not judged (load > cores) |
| Typing: keydown to the next frame, 75th percentile of the 60 keys of a run | 50 ms | 35 (33, 84) | 37 (31, 47) | within, not judged (load > cores) |
| Typing: the slowest key of a run (not a budget figure) |  | 146 (107, 246) | 167 (129, 319) |  |
| Typing: keys over 50 ms, of 60 |  | 5 (3, 30) | 8 (5, 13) |  |
| Crosshair: pointer move to the next frame | 50 ms | 62 (56, 117) | 59 (55, 73) | over, not judged (load > cores) |
| Chart to table | 100 ms | 89 (82, 164) | 91 (80, 221) | within, not judged (load > cores) |
| Table to text | 100 ms | 78 (75, 175) | 73 (62, 214) | within, not judged (load > cores) |
| Text to chart | 100 ms | 59 (55, 139) | 64 (53, 120) | within, not judged (load > cores) |
| Open the time picker | 100 ms | 94 (80, 176) | 92 (85, 180) | within, not judged (load > cores) |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 104 (71, 355) | 66 (53, 202) | within, not judged (load > cores) |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 141 (93, 389) | 87 (72, 341) | within, not judged (load > cores) |
| Release of Run query to the result painted, network included (not a budget figure) |  | 748 (642, 1036) | 663 (616, 816) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 136 (88, 160) | 136 (88, 216) | within, not judged (load > cores) |
| Worst interaction, Event Timing, the whole run | 200 ms | 160 (136, 240) | 192 (136, 320) | within, not judged (load > cores) |
| Layout shift, first load | 0.05 | 0.0032 (0.0031, 0.0033) | 0.0032 (0.0031, 0.0033) | yes |
| Layout shift, query run | 0.05 | 0.0000 (0.0000, 0.0000) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 20 runs, load at run start median 12.5 (10.1 to 15.2) on 4 cores, 0 of 20 runs judged, calibration 476 ms (median of 4 batches)
- After: 20 runs, load at run start median 12.5 (9.4 to 14.6) on 4 cores, 0 of 20 runs judged, calibration 443 ms (median of 4 batches)

#### 200 series (viz_synthetic_series), phone

| What | Budget | Before | After | Within budget (After)? |
|---|---|---|---|---|
| Press on Run query: pointerdown to the pressed frame | 50 ms | 25 (21, 88) | 29 (23, 138) | within, not judged (load > cores) |
| Click on Run query to the busy state painted | 100 ms | 79 (60, 115) | 84 (68, 270) | within, not judged (load > cores) |
| Typing: keydown to the next frame, 75th percentile of the 60 keys of a run | 50 ms | 34 (30, 78) | 37 (32, 41) | within, not judged (load > cores) |
| Typing: the slowest key of a run (not a budget figure) |  | 143 (80, 281) | 214 (113, 304) |  |
| Typing: keys over 50 ms, of 60 |  | 5 (2, 21) | 7 (3, 12) |  |
| Crosshair: pointer move to the next frame | 50 ms | 51 (46, 64) | 57 (54, 118) | over, not judged (load > cores) |
| Chart to table | 100 ms | 106 (89, 133) | 119 (90, 530) | over, not judged (load > cores) |
| Table to text | 100 ms | 86 (80, 175) | 71 (61, 140) | within, not judged (load > cores) |
| Text to chart | 100 ms | 59 (52, 123) | 79 (58, 125) | within, not judged (load > cores) |
| Open the time picker | 100 ms | 96 (84, 140) | 112 (89, 212) | over, not judged (load > cores) |
| Response to paint, after the harness's copy of the body resolved (or the worker's message) | 100 ms | 147 (119, 360) | 86 (77, 124) | within, not judged (load > cores) |
| Response to paint, from the last byte (includes reading and parsing the body) | 100 ms | 323 (246, 701) | 185 (123, 922) | over, not judged (load > cores) |
| Release of Run query to the result painted, network included (not a budget figure) |  | 1591 (1425, 4508) | 1445 (1297, 2180) |  |
| Worst interaction, Event Timing, before typing and crosshair | 200 ms | 112 (96, 168) | 144 (104, 512) | within, not judged (load > cores) |
| Worst interaction, Event Timing, the whole run | 200 ms | 144 (112, 272) | 200 (144, 512) | within, not judged (load > cores) |
| Layout shift, first load | 0.05 | 0.0016 (0.0016, 0.0016) | 0.0016 (0.0016, 0.0019) | yes |
| Layout shift, query run | 0.05 | 0.0000 (0.0000, 0.0003) | 0.0000 (0.0000, 0.0000) | yes |

- Before: 20 runs, load at run start median 11.7 (10.4 to 16.6) on 4 cores, 0 of 20 runs judged, calibration 476 ms (median of 4 batches)
- After: 20 runs, load at run start median 12.7 (9.6 to 14.2) on 4 cores, 0 of 20 runs judged, calibration 443 ms (median of 4 batches)

**What changed, and what is still missed** (every timing not judged: load 4.8 to 26.3 on 4 cores).

- **Response to paint, from the last byte** (the budget's "100 ms after it arrives"): desktop,
  36 series 243 → 199 ms, 200 series 449 → 233 ms; phone, 36 series 141 → 87 ms (inside the
  budget at the 75th percentile, not judged), 200 series 323 → 185 ms. **Still over the
  100 ms budget on desktop at both sizes and on the phone at 200 series.** Where the remaining time goes (the timeline above): about
  70 to 80 ms of native work and the query library's notification after `finish()`, then one
  task of 70 to 100 ms that aligns, names, colours and draws the new result. The next steps
  are not in this change: the result's preparation split from its first paint (draw the
  coloured series first, then the legend, statistics and colours of the rest, which is
  "coarse data first, refined in place" in the budget table), and the cause of the native
  work, which the profiler cannot attribute.
- **36 series, the boxed-sample garbage collection** the review fixes named: series values are
  Float64Arrays from the parser to every view (the chart converts only the series it draws), so
  no sample of the result is a boxed number. In the 200-series
  profiles (two runs) garbage collection after the last byte was 3 to 4 ms in a 25 ms slice;
  36 series was not profiled after the change, so whether its 10 to 55 ms pauses are gone is
  not shown, only that its figure fell from 243 to 199 ms and is still over the budget.
- **200 series, `JSON.parse` of 3.4 MB** (about 125 ms at 4x, after the last byte): gone from
  the response path. The body is parsed while it downloads (160 to 210 ms of parsing in all
  at 4x, under 2 ms of it after the last byte).
- **Chart to table, 200 series**: desktop 106 → 71 ms, within the budget; phone 106 → 119 ms,
  **over** (medians 89 → 90 ms: no change the runs can show). **Table to text, 200 series**:
  desktop 75 → 60 ms, phone 86 → 71 ms, within. Single runs still reach 566 ms (desktop) and
  530 ms (phone). The digest prepared in idle time (tuning step 3) is what changed for the
  text form; the 50-row table is still rendered on the switch, and making it cheaper (render
  it parked in idle time, as the chart is kept) is the next step for the phone.
- **On the phone at 200 series several local figures are higher after** (not judged): text
  to chart 59 → 79 ms, the time picker 96 → 112 ms (over), the worst interaction before
  typing 112 → 144 ms. One candidate cause, not tested: the digest prepared with
  `requestIdleCallback` (timeout 5 s) runs during the first switches the harness makes
  700 ms after the result. The 36-series phone figures did not move.
- **The crosshair on the phone** is over 50 ms before and after (36 series 62 → 59 ms, 200
  series 51 → 57 ms; a touch drag, pointer move to the next frame). Not addressed here.
- **Worst interaction over the whole run** (typing and crosshair included) is over 200 ms after
  at the 75th percentile on desktop (36 series 184 → 224 ms, 200 series 184 → 232 ms), with
  the medians unchanged (144 → 152, 168 → 160 ms), and at 200 ms on the phone at 200 series
  (144 → 200 ms); the slowest key of a run at 200 series is higher (desktop median 110 →
  161 ms, phone 143 → 214 ms at the 75th percentile). Typing itself is unchanged at the 75th percentile (33 to 35
  ms). Whether this is the load or the change was not found: the runs alternated, but the
  tail is where a shared machine shows most. Measure again on a quiet machine.
- Everything else is within its budget at the 75th percentile, as before, and layout shift
  is 0 on load and on a run at both layouts.

### Earlier measurements

The review fixes' before/after tables (4, 36 and 200 series, with typing; Chromium, 4x CPU,
Fast 4G, 1440 x 900, 20 runs, load 3.2 to 13.7) are in
`../design-system/reviews/app-restyle/fixes/FIXES.md` and in
`e2e/measurements/fixes-{before,after}-{4,36,200}.json` (`node e2e/summarise.cjs`). The
restyle's table (four series, no typing) is in `../design-system/reviews/app-restyle/PR.md`.
What the review fixes left, as they recorded it (this change's section above says what
became of it):

**Still missed after the review fixes, and why.** 36 series, response to paint (116 ms; 160 ms from the last byte),
not improved: about 30 ms of script at 4x to prepare and draw a new result, then a minor GC
of 10 to 55 ms because every sample is a boxed number, plus about 45 ms to read and parse the
body. 200 series, response to paint (156 ms; 489 ms from the last byte): `JSON.parse` of the
3.6 MB body alone is about 125 ms at 4x, before 144,000 samples are aligned. 200 series,
chart to table (135 ms) and table to text (108 ms): a 50-row table to render and lay out, and
the digest of 200 series computed the first time the text form is shown for a result. The
next steps are typed arrays through the chart interface, a worker or the Arrow transport, and
coarse data first. Typing meets the budget at the 75th percentile (33, 33, 41 ms) but not
key by key: 2, 2 and 9 keys of 60 per run are over 50 ms, all in CodeMirror's own work
(autocomplete list, measure cycle, syntax tree); no React component renders while typing.
The harness's typing figure before the fixes (40 to 47 ms) is lower than the review's 82 ms
because the harness waits for each key's frame before the next key and the review did not.

**What made the difference** (found with Chrome traces and the CPU profiler on an
unminified build): the focus keeper no longer forces a style and layout pass after every DOM
change; the router's URL update for a change of form runs 300 ms later instead of in the
task before the next frame; `alignMatrix` is one indexed pass (about 3x faster at 200
series, property-tested equal to the old one); `nameSeries` skips truncation lengths that cut
nothing; the digest and the JSON text are kept per result; the coarse-pointer media query is
one object. From earlier in this change: the draft lives in the editor, at most eight series
are drawn by default, the legend and table are capped, and the crosshair is drawn outside
React.

### Bundle of the earlier changes

Before is the app at commit `060d3bd`, after is this change, both built against the same
design-system snapshot (the sizes `e2e/measure.cjs` records in `rapi-{before,after}-4.json`).

| File | Before raw | Before gzip | After raw | After gzip |
|---|---|---|---|---|
| `index-*.js` (app, React, router, query, uPlot): the shell | 458.4 kB | 150.9 kB | 476.0 kB | 156.6 kB |
| `PromqlEditor-*.js` (CodeMirror + PromQL, lazy) | 448.9 kB | 141.9 kB | 449.7 kB | 142.2 kB |
| `index-*.css` | 51.6 kB | 9.8 kB | 51.6 kB | 9.8 kB |
| `index.html` | 1.4 kB | 0.8 kB | 1.4 kB | 0.8 kB |
| Fonts (WOFF2, already compressed) | 128.8 kB | | 128.8 kB | |

gzip level 9, as `e2e/measure.cjs` computes it. The shell's script grows by 5.7 kB
compressed (the parser, the error kinds and advice, the retries) to 156.6 kB, under the
200 kB limit. The worker reader is not in the build (nothing imports it but its type).

## The fourth design review: fixes (2026-11-28 and 2026-12-04/05)

The re-review (`../design-system/reviews/app-v9/rereview-r4.md`) rejected both views: dashboards on
one speed row (new **D-B3**: a panel scrolled into view while the dashboard loads stayed an empty
box for 200 to 460 ms), monitors on **M-B2** (the silence menu ran 29 px past the window's right
edge) and **M-B1** (the chart's paint after its answer, desktop, pooled 105 ms against 100). One
major (**D-M3**: with one colour map per dashboard, a panel's largest series could start in Other)
and ten minors. The work was started on 2026-11-28, paused for the owner's budget (the "Paused"
note this section replaces), and finished on 2026-12-04/05. Every timing here is **measured here**
(this machine, 4 cores, shared with other builders; 4x CPU slowdown and Fast 4G, the built app on
the mock), never on Cloudflare. The dispositions for the reviewer are in
`../design-system/reviews/app-dashboards/PR.md` and `../design-system/reviews/app-monitors/PR.md`
("Fourth design review").

**State (2026-12-05 04:25 UTC): verified, ready for the re-review, with D-B3 left to the reviewer.**
Every fix and check is in the tree. tsc, the unit tests, the token check, the build and the five
e2e suites pass; identity of the drawn charts is shown (28 of 28); the mutants ran (dashboards 12 of
13 killed, the survivor equivalent in effect; monitors 7 of 7); the images are remade; the speed
rows have two or three sessions each. **M-B1 is met** (monitors desktop `firstPaintNet` p75 66 and
57 ms against the anchor's 103 and 80, beyond noise in both sessions). **D-B3 depends on the
definition of "the frame"**: by the chart's paint (Element Timing) the phone is met in all three
sessions and the desktop in two of three (pooled 99 ms); by the harness's posted task (`jumpGap`)
the phone is over in all three (106 to 111) and the desktop pooled at 103. Every session is three
to four times quicker than round 3. Which measure decides is the re-reviewer's; the next lever if
`jumpGap` counts is under "What is left".

### What was changed

| Finding | Fix | Where | Check that fails without it |
|---|---|---|---|
| **D-B3** (blocker) a panel answered while off screen is an empty box when a jump brings it into view during the load | Profiled first (below). Three parts, nothing a person sees changes by any of them: (1) **a chart within ten screens of the window is drawn in the task its answer arrives** (where its panel is is read in that answer's render, not taken from an observer, which a jump in the same task has not reached); a chart further away waits in its reserved place and is drawn when it comes within ten screens (an IntersectionObserver with that margin, a task of its own, nearest first), when the page is idle, or in the frame that brings it into view (the page's scroll event, in that frame's rendering steps); (2) **a chart drawn more than a screen off screen is laid out in its answer's task** (`layOutNow`: reading the size of what is inside it makes the browser lay out the subtree it skips for `content-visibility: auto`, once; it stays skipped for restyles and paint), so the frame a jump causes has only to paint what it brings into view (that frame: 45 to 65 ms at 4x before, about 22 after, traced); (3) **an answer that arrives after a jump and before the jump's frame does not draw a chart that frame will not show** (`drawNow`: the page's scroll position differs from the one its last frame showed, and the chart is not in view at the new one): it is drawn in the task after that frame. A chart the frame will show is drawn into it as before | `src/dashboards/drawSoon.ts` (`NEAR`, `nearNow`, `drawNow`, `scrollOwed`, `layOutNow`, `drawSoon`), `src/dashboards/PanelView.tsx` (`DeferredChart`, `ChartBody`) | `dashboards.cjs` `[D-B3]` (a chart beyond ten screens, answered and waiting, is drawn in the frame a jump brings it into view) and both `[speed]` checks (beyond ten screens: not drawn in its answer's task, drawn later at its reserved height; within ten screens: drawn in its answer's task, every chart of "Services overview" at 1440 x 900); `drawSoon.test.ts` (4 tests: near is ten screens; `layOutNow` reads inside a chart more than a screen away and nothing of one near; `drawNow` while a scroll is owed) |
| **M-B2** (blocker) the silence menu runs past the window | `SilenceMenu` measures itself before the frame that shows it and again when the window changes (a zoom): right edges aligned (`data-align="end"`) when there is no room to the right, above (`data-flip`) when there is no room below and there is above (Menu, "Where it opens"). The sheet (coarse pointer, under 640 px) is unchanged | `src/monitors/MonitorPage.tsx` (`SilenceMenu`) | `monitors.cjs` `[menu]` at 640, 1024 and 1500 px and 200% zoom (750 CSS px at scale 2): no sideways scroll with the menu open, its right edge inside the window |
| **M-B1** (blocker) the chart's paint after its answer, desktop | Profiled first (below): the chart is the document's first, so the system's chart code runs cold in the task the answer arrives (45 to 56 ms of the 75 to 86 between the answer and the frame). (1) **Once the monitors list has drawn and the page is idle, one chart is drawn out of sight and removed in the same task** (`charts/warm.ts`: `visibility: hidden`, fixed over the window, inert, `aria-hidden`; its colour map removed from the tab's storage; once per document), so the monitor's chart is the chart code's second run. (2) From the paused work, kept: react-query notifies at the end of the task that resolved the answer (`notifyManager.setScheduler(queueMicrotask)`), not in a `setTimeout` task after it, which could fall after a frame | `src/charts/warm.ts` (new), `src/monitors/MonitorsListPage.tsx`, `src/main.tsx` | `monitors.cjs` `[warm]` (nothing left behind: no chart, no stored colour map, no focus); the speed rows (no check can hold a speed). Identity below |
| **D-M3** (major) a panel's largest series can start in Other | The lead's rule (an amendment to D80, text below): **a panel's eight largest series, by the chart's own rank, are coloured; a series keeps its dashboard-wide colour when that colour is free in the panel, else the next free one; nothing larger than a coloured series is in Other.** So the chart's note "N in Other are now larger than a coloured series" no longer arises on a first load; its words are the chart's and are not changed | `src/dashboards/colours.ts` (`seed`) | `colours.test.ts` (against the chart's own `assignSeries`: 2 new tests, 1 rewritten); `dashboards.cjs` `[D-M3]` (no panel's note says a series in Other is larger, Memory by pod included) |

Minors:

| # | Disposition | Check |
|---|---|---|
| n-d1 | Fixed: the meta's slot (`meta-hold`) keeps to the panel's right edge when it wraps under the title (`margin-left: auto`) | `[n-d1]` (new: every panel's meta ends at its head's right edge, the narrow stats included) |
| n-d2 | Half fixed: a heatmap's text form counts buckets ("12 buckets") and does not give the bounds' unit as the values'. **Left:** "5ms" and "2.5s" without a space, "/s" for req/s, and a quantity's unit wrapping alone at 400 px | `[n-d2]` |
| n-d3 | Fixed: the dashboard's text says "Revision 1, changed 2 Nov 08:01 by Lee." and an empty panel's text "No series matched. Nothing matched this panel's query from … to …", the page's words | `[n-d3]` |
| n-d4 | Left (the text note's reserved explanation line) | none |
| n-o1 | Fixed: "… no repeats while it is silenced (until 17:44)." | `[n-o1]` |
| n-o2 | Left (the actions move when a notice appears) | none |
| n-o3 | Left (the done state takes a row of its own at 400 px) | none |
| n-o4 | Fixed: "Nothing changed" is said once (only when the API's words have not said it) | `[n-o4]` (the refused-write check) |
| n-o5 | Fixed: "Changed: By key:lee, 25 Nov 16:37"; history "Went above 2% (8.4%)" | `[n-o5]` |
| n-o6 | Left (the chart's marker label at 200% zoom: the chart's) | none |

### Decisions (fourth review), for `design/DECISIONS.md`

**The D80 amendment (D-M3), for the owner to enter.** Text, as a row under "Dashboards, read-only",
saying that it amends D80 (2026-12-05):

> | **A dashboard keeps one colour map by series identity, and a panel's eight largest series are coloured on its first draw** (amends D80, 2026-12-05; the round-3 proposal, D-M2, gave the dashboard's colour first). A series' identity is its label set without `__name__`; series compete for slots only within a group of the same label names (a service, a pod, a route). When a panel is first drawn in a tab, its eight largest series by the chart's own rank (the highest value in the window) are coloured and the rest are Other, as Chart's "on first load the eight largest are coloured, by size". Among those eight, a series keeps the colour the dashboard's map gives its identity when no larger series of the same panel already holds that colour; otherwise it takes the next free colour (the lowest slot no series of the panel holds, preferring one the dashboard has given to no identity of the group, then one whose identity is not in the panel). An identity without a colour on the dashboard is given the one it took. From that first draw the panel's chart follows its own rules: a series on screen never changes colour, and "Colour the eight largest" changes that panel only | Per panel (Chart's "A view owns a map": one service had three colours on one page, D-M2); the dashboard's colour first, the rest after it (round 3: a panel's largest series could start in Other, and the chart's note then said they had become larger, D-M3); a fixed colour per value by hash (two series of one panel could collide) | Colour follows the entity from panel to panel wherever that does not hide a panel's largest series, and nothing a panel starts with contradicts the chart's own consequences | The chart takes a starting map as an input of its own (C1), or a dashboard stores its map with its panels (Chart, "A dashboard panel stores its map with the panel") |

Two more choices of this round, for the same entry or the next decision:

| Decision | Alternatives | Why | Would change if |
|---|---|---|---|
| Charts within ten screens of the window are drawn when their answer arrives; further ones wait, and a chart drawn far off screen is laid out at once | Draw off-screen charts when idle (round 3: a jump during the load found them empty, D-B3); draw each in the frame it enters (measured 250 to 400 ms: a jump to the end brings three or four into view, 20 to 45 ms each at 4x) | Measured: drawing them as they arrive no longer delays the panels on screen (the round-3 cause, the first number format, is gone), and a jump then needs only a frame | A dashboard far taller than ten screens; or the chart draws in a few ms |
| A chart drawn out of sight once, when the monitors list is idle, so the monitor's chart is the code's second run | Leave the first draw cold; a warm-up in the chart itself (the system's) | Measured: the first draw of the system's chart costs a third more than later ones at 4x; the app cannot change the chart | The chart warms itself, or its first draw is cheap |

### Speed (fourth review)

**Profiled first, measured here** (Chrome's sampling profiler and traces, 4x CPU and Fast 4G, an
unminified build of this work in the scratch area).

- **D-B3, the jump.** With every chart within ten screens drawn when it arrives, the jumped-to
  chart is drawn when the jump happens (it was answered in that task), and what remained was the
  jump's frame and the tasks around it. Traces of single runs: the frame that shows the jump
  took 45 to 65 ms (layout 24 to 33 ms of it: the browser laying out the three or four charts it
  had skipped while they were off screen); other panels' answers that arrived around the jump
  each drew a chart (40 to 60 ms at 4x, 75 to 90 on the phone layout) before or after that frame.
  Laid out in their answers' tasks, the frame took about 22 ms. On the phone, an answer between
  the jump and its frame still came first in 8 of 20 runs (session P below), which `drawNow` now
  puts after the frame when its chart is not in view.
- **M-B1.** Of 75 to 86 ms between the answer and the frame that shows the chart, the task the
  answer arrives in took 52 to 56 ms, of which the system's chart (`vzChart`) 45 to 50; the frame
  18 ms. The app's own work in that task is a few ms (its render, the spec). The chart is the
  document's first, so its code runs cold.
- Not the cost: reading bodies (`readRangeMatrix`, about 13 ms a panel, spread over the body's
  arrival), the digests.

**How it is measured.** `e2e/measure-dashboards.cjs` and `e2e/measure-monitors.cjs`, 20 runs per
build alternating with the anchor (the round-3 build the reviewer measured, `3bed27a`, built in the
scratch area), the 1-minute load with every run. New in the harness this round:

- `--jump` (the reviewer's method for D-B3): a fresh tab, the press on "Services overview" in the
  list, and, in the task its lowest chart ("Memory by pod") is answered, a jump to it
  (`scrollIntoView`, centred). `jumpGap`: the jump to a task posted from the animation callback of
  the frame after its plot is in the page (`tools/speed.mjs`'s definition of "the frame"; tasks
  already queued, here other panels' answers, run before it). **`jumpPaint`**: the jump to the
  paint of that chart's text (its legend cells and its plot's labels, marked `elementtiming` in the
  task that draws them), as Element Timing reports it: the frame itself. Both are printed; the
  row is decided below on each. `jumpGapWorst` counts only charts in view that were answered and
  not drawn at the jump (a chart answered later is a paint row, timed from its answer).
- `firstPaintNet` and `firstPaintRead` (monitors): the chart's frame timed from the answer's
  `responseEnd` (Resource Timing: the browser has its last byte) and from the page's own read of
  the body ending (its stream reader says done). The round-3 `firstPaint` (from the harness's read
  of a copy of the body) is printed but is not valid for this build: the page now draws in the
  task its own read ends, and the copy's read resolves after the draw (it reads 17 ms).
  **`firstPaintNet` decides M-B1**, as the paused work set it before any of these sessions.
- `firstPaintNet`, `paintWorstOnNet`, `rangePaintWorstOnNet` (dashboards): the same from
  `responseEnd`, beside the round-3 rows. See "What it found that was not asked" below.

**Sessions (measured here, 4 cores shared with other builders; 4x CPU, Fast 4G, the built app on the
mock).** Every session is 20 runs per build, alternating with the anchor (the round-3 build the
reviewer measured, `3bed27a`), the 1-minute load read with every run; no sample of any session was
above 4. The final build is `f95d06e`'s source (no `src/` change since). Files:
`e2e/measurements/rereview4/{S2,S3,S4,S5}-*` (and `superseded/P-*`, the build before `drawNow` and
the warm-up).

| Session | When (UTC, 2026-12-05) | Layouts | 1-minute load |
|---|---|---|---|
| P (superseded build) | 00:10 to 00:32 | all six | 0.79 to 2.31 |
| S2 | 02:00 to 02:07 | the two jump layouts | 1.09 to 2.28 |
| S3 | 02:31 to 03:00 | all six | 0.91 to 2.01 |
| S4 | 03:19 to 04:06 | all six | 0.90 to 2.15 |
| S5 | 04:07 to 04:14 | monitors, phone (a third for its row in dispute) | 0.81 to 1.96 |

p75 in ms (the anchor's in brackets); paired = this minus the anchor, median of the 20 pairs, and
how many of 20 were quicker. C1's rule: beyond noise when the paired median is outside ±10 ms and
at least 15 of 20 pairs are on its side.

**D-B3, the jump** (budget: painted within 100 ms of coming into view). Both definitions of "the
frame" are given; which one decides is the re-reviewer's.

| Row | S2 | S3 | S4 | Pooled S2 to S4 (60 runs) | Paired (S2 / S3 / S4) |
|---|---|---|---|---|---|
| desktop `jumpPaint` (Element Timing: the chart's paint) | 59 (338); 4 of 20 over 100 | 72 (296); 5 over | **110** (289); 6 over | 99 (310); 15 of 60 over | -264 / -233 / -194, 20 of 20 quicker each |
| desktop `jumpGap` (the harness's posted task after the frame) | **104** (326); 6 over | 100 (287); 5 over | 98 (275); 5 over | **103** (299); 16 over | -213 / -202 / -169, 20 of 20 each |
| phone `jumpPaint` | 52 (201); 0 over | 69 (236); 3 over | 47 (203); 0 over | 53 (214); 3 over | -149 / -164 / -136, 20 of 20 each |
| phone `jumpGap` | **106** (221); 11 over | **111** (246); 12 over | **108** (196); 7 over | **111** (232); 30 over | -94 / -122 / -84, 19 or 20 of 20 |
| `jumpAnsweredAfterPress` desktop / phone (no budget) | 1101 / 1046 | 1065 / 1184 | 1025 / 963 | | +92 / +109 / +64; +58 / +102 / +4 |

Read by the session rule: **by the paint, phone met** (all three sessions agree); **desktop met by
S2 and S3, which agree, not met by S4**, and pooled over the three at 99 ms, at the edge. **By the
posted task, phone not met in any session** (106 to 111) and desktop not met pooled (103; S3 and S4
at 100 and 98 met it, S2 at 104 did not). Every session is three to four times quicker than round 3
at the 75th percentile, every pair quicker. The posted task adds the answer tasks queued behind the
frame: other panels' answers drawing their charts (40 to 90 ms each at 4x). The jumped-to chart's
answer comes later after the press (`jumpAnsweredAfterPress`, +4 to +109 ms): the main thread draws
the charts answered before it.

**M-B1, the monitor's chart, and the other rows.**

| Row | S3 | S4 | Paired (S3 / S4), quicker of 20 | Budget |
|---|---|---|---|---|
| monitors desktop `firstPaintNet` (decides M-B1) | 66 (103) | 57 (80) | -38, 18 / -21, 19: beyond noise | 100: **met** in both |
| monitors desktop `firstPaintRead` | 55 (92) | 48 (68) | -36 / -20 | met |
| monitors phone `firstPaintNet` | 87 (105) | 67 (80) | -24 / -23 | met |
| monitors `viewChange` desktop | 72 (80) | 56 (56) | 0 / 0 | met |
| monitors `viewChange` phone | **104** (96) | 88 (80) | -8 / 0: noise | 100: S3 and S4 disagree; S5 80 (88), paired 0; pooled S3 to S5 82 (88), 7 of 60 over: **met** |
| dashboards desktop `viewChange` | 73 (69) | 69 (69) | 0 / -4 | met |
| dashboards desktop `paintWorstOn` | 57 (46) | 62 (52) | -11, 11 / +8, 9: noise | met |
| dashboards desktop `rangeBusy` / `rangePaintWorstOn` | 48 / 48 | 48 / 43 | S3 0 / -5; S4 0 / -14 | met |
| dashboards desktop `paintWorstOnNet` (from `responseEnd`) | 266 (274) | 266 (250) | -13 / +16: noise | see "What is left" |
| dashboards phone `viewChange` / `paintWorstOn` | 79 / 40 | 81 / 36 | S3 -3 / +9; S4 0 / +1 | met |
| dashboards phone `paintWorstOnNet` | 97 (78) | 85 (90) | +3 / +4: noise | met |

Session P (the superseded build, kept for the record): jump `jumpPaint` desktop 85, phone 105 (7 of
20 over, bimodal: an answer task before the frame); `drawNow` was written for those runs and the
phone's paint has had at most 3 of 20 over since. Monitors desktop `firstPaintNet` 63 (anchor 94).
A 10-pair trial of the warm-up against the P build: `firstPaintNet` paired -21 ms (p25 -36 to p75
-14), 10 of 10 quicker.


### Identity (nothing a person sees changes)

**Shown for the drawn charts** (2026-12-05 02:08 UTC, measured here; `tools/identity.cjs` in the
scratch area, under the machine lock). The final build (`f95d06e`'s source, built at 02:00) and the
paused 10-screen build (`v10`, before `layOutNow`, `drawNow` and the warm-up) served side by side on
one mock; the markup (`outerHTML`) of every `.vz-chart` once every panel had drawn, for the three
mock dashboards ("Services overview" 12 panels, "Pod capacity", "Service RED") and the first
monitor, at 1440 x 900 and 400 x 800 (touch), light theme:

    charts identical: 28, different: 0   (desktop 6 + 3 + 4 + 1, phone the same)

What this covers: what is drawn, after the load. What it does not: the order and timing of drawing
(which the changes alter on purpose, and the speed rows measure), the dark theme (not compared),
and pixels (the images below). That the warm-up's hidden chart leaves nothing behind is checked by
`[warm]` in `e2e/monitors.cjs`.

### Mutants (fourth review)

Run 2026-12-05 02:10 to 03:02 UTC on copies in the scratch area (never in place), one mutant per
run, each under the machine lock, each unit run with a vitest module cache of its own
(`--fsModuleCachePath`, a fresh directory per run: the copies link the tree's `node_modules`).
Results: `e2e/measurements/mutants-dashboards-r4.txt` and `mutants-monitors-r4.txt`.

**Dashboards (`e2e/mutants-dashboards.cjs`, SET=r4): 12 of 13 killed, 1 survived.**

| Mutant | Caught by |
|---|---|
| [D-B3] no draw in the frame's scroll steps (the scroll listener removed) | `[D-B3]` (after the fix below; **survived its first run**) |
| [D-B3] a near chart not drawn in its answer's render (`useState(false)`, round 3) | **survived**: equivalent in effect (below) |
| [D-B3] an answer between a jump and its frame draws a chart that frame does not show | `drawSoon.test.ts` |
| [D-B3] "near" is one screen, not ten | `drawSoon.test.ts` (2), `[speed]` |
| [D-B3] near but not in view is not drawn (only a chart in view drawn in its answer's task; new, d13) | `drawSoon.test.ts`, `[speed]` |
| [D-B3] a chart far off screen is not laid out in its answer's task | `drawSoon.test.ts` |
| [D-B3] every chart drawn is laid out at once | `drawSoon.test.ts` |
| [D-M3] the round-3 colour order | `colours.test.ts` (several); the e2e run stopped on a timeout |
| [D-M3] a series does not keep its dashboard colour | `colours.test.ts`, `[colour]`, `[D-M3]` |
| [n-d1] the meta stays where its title ends | `[n-d1]` |
| [n-d3] "changed by" without when | `[text]` |
| [n-d3] an empty panel's text says "in" a range | `[n-d3]` |
| [n-d2] a heatmap counts series in its bounds' unit | `[n-d2]` |

- **The first survivor gave the check teeth.** With the scroll listener removed, `[D-B3]` still
  passed: an idle period between the jump and its frame let `drawSoon`'s idle path draw the
  chart first. `e2e/dashboards.cjs` now holds the page's idle callbacks until the jump's frame
  has been read, so only the frame's scroll steps can draw it there; rerun, the mutant is killed,
  and the unmutated tree passes the whole suite (127 of 127, 03:12).
- **The second survivor is equivalent in effect and is reported, not removed.** With
  `useState(false)` the layout effect's `drawSoon` asks `drawNow` too, and draws a near chart with
  a synchronous second render in the same task, before the frame. What it was meant to test (a
  near chart drawn in its answer's task) is held by the new d13, which changes `drawNow` itself.

**Monitors (`e2e/mutants-monitors.cjs`, round 4): 7 of 7 killed.** `menu-never-end` and
`menu-measured-wrong` by `[menu]` (640, 1024, 1500 px and 200% zoom); `silenced-someone-has-it` by
`[n-o1]`; `nothing-changed-twice` by the refused-write check; `went-symbol` by `[n-o5]`;
`warm-chart-left` (the hidden chart not removed) and `warm-map-kept` (its colour map kept) by
`[warm]`.

### Images (fourth review)

**Remade** 2026-12-05 04:06 to 04:21 UTC (measured here, under the machine lock), with
`e2e/dashboards-shots.cjs` and `e2e/monitors-shots.cjs`, both themes, 1440 and 400 px, encoded with
`e2e/encode-review-images.py --flat`, replacing the round-3 images in
`../design-system/reviews/app-dashboards/` (60) and `app-monitors/` (52), `images.json` with them.
Against the round-3 images, by pixel: dashboards 28 changed, 32 the same; monitors 40 changed, 12
the same. Most monitors images change for the mock's clock alone (its times are relative to now).
What the fixes change, to look for: dashboards `08-dashboard` (each panel's meta at the head's right
edge, n-d1; "Memory by pod" colours its eight largest, D-M3), `09`, `10`, `11`, `15` (the meta),
`13-dashboard-text` (n-d2, n-d3); monitors `05-silence-menu` (the menu's right edge under the
button's at 1440, M-B2), `06-silenced-undo` (n-o1), `03-monitor-firing` (n-o5), `08-write-failed`
(n-o4). `12-dashboard-first-load` is taken 0.5 s into a slow load and its 400 px heights differ
between the themes by 60 px (6705 and 6765): what has arrived at that moment differs from run to
run. The images are not composed before/after pairs (the round-3 directories hold the after images
only, as before); the round-3 images are in git at `8dd30dc`.

### Verification (fourth review)

All measured here, under the machine lock (one job per hold), Cloudflare credentials removed.

| What | When (UTC, 2026-12-05) | Result |
|---|---|---|
| `npx tsc --noEmit` | 01:54 | exit 0 |
| `npm test` | 01:54 | 30 files, 267 tests passed |
| `npm run check:tokens` | 01:54 | exit 0 |
| `npx tsc --noEmit`, `npm test`, `npm run check:tokens` again | 04:24, at `5281759` (clean tree) | exit 0; 30 files, 267 tests; exit 0 |
| `npm run build` | 03:02 | built |
| `e2e/app.cjs` | 03:05 | 156 of 156 |
| `e2e/errors.cjs` | 03:07 | 14 of 14 |
| `e2e/prod.cjs` | 03:11 | 23 of 23 |
| `e2e/dashboards.cjs` | 03:12 | 127 of 127 (with the `[D-B3]` check's idle hold) |
| `e2e/monitors.cjs` | 03:16, then 03:19 | 81 of 82, then **82 of 82**: the one failure was the check of the last change's date, written in November with the month fixed (`\d+ Nov`); the mock's change is three days before now, which is 2 Dec on 5 Dec. The check now takes any month. Run outside 23:00 to 01:00 UTC |

No source file changed between these runs (`src/` as at `f95d06e`); the changes after 01:54 are to
`e2e/` checks and this README.

### What is left, and known risks (fourth review)

- **Not asked, found by the new `responseEnd` rows (dashboards, desktop):** from the moment the
  browser has an on-screen panel's last byte to the frame that shows it reads about 250 ms at the
  75th percentile, in the round-3 build as in this one (S3: anchor 274, this 266, paired -13; S4:
  250 and 266, paired +16; the row the reviewer judged, from the harness's read of a copy of the
  body, reads 57 and 62). The difference is time the answer waits for the page's main thread
  while other panels' charts are drawn (six answers arrive together); on the phone layout, with
  one panel on screen, it reads 78 to 97 in both builds. This is not a regression of this round; whether
  "after it arrives" means the browser or the page has the answer is the reviewer's and the
  system owner's to say (the same question as Event Timing for "shows"). If it is the browser, the
  dashboards' on-screen row is not met by either build, and the fix is off the main thread
  (reading bodies in a worker: `api/matrixWorker.ts` exists and nothing uses it) or fewer charts
  drawn per burst.
- **The jump rows have two definitions of "the frame".** `jumpPaint` (Element Timing) is the paint;
  `jumpGap` (the system's harness) adds whatever tasks were queued when that frame ended, here
  other panels' answers drawing their charts (40 to 90 ms each at 4x). Both are reported; which
  decides is for the reviewer, as for Event Timing in round 4.
- **Charts within ten screens are drawn as their answers arrive**, so on a dashboard taller than
  about ten screens the round-3 deferral still applies to the rest (drawn as they come near, when
  idle, or in the frame they enter), and its cost in that frame (one chart, 20 to 45 ms at 4x) is
  not measured here: no mock dashboard is that tall (the e2e check uses a 200 px window).
- **`layOutNow` relies on the browser laying out a skipped subtree when something inside it is
  measured and keeping that layout** (Blink does; the traces show the jump's layout fall from 24 to
  33 ms to about 1). In a browser that does not, it costs one forced layout per chart drawn far off
  screen and changes nothing else. Not measured in Safari or Firefox.
- **`drawNow` reads the window's scroll position** (the page scrolls the window). A dashboard put
  inside a scrolling container would not see its scrolls as owed, and would draw as before.
- **The warm-up chart** is drawn once per document when the monitors list is idle (up to 2 s after
  it has drawn): an idle task of about 50 ms at 4x CPU (about 12 ms without the slowdown). A press
  on the list during that task waits for it. Monitors `viewChange` (a press on the list) with the
  warm-up: desktop 72 and 56 ms, phone 104, 88 and 80 (S3 to S5; pooled 82), paired 0 or -8 against
  the anchor, which has no warm-up: no measurable cost at the 75th percentile, though a press that
  lands in the idle task would wait up to its 50 ms. Only the monitors list warms the chart; the
  dashboards list does not (its rows are met without it).
- **Drawing charts as their answers arrive delays the jumped-to chart's answer** by about 90 ms
  after the press (`jumpAnsweredAfterPress`, paired +64 to +109 desktop, +4 to +102 phone over S2 to
  S4): the main thread
  is busy drawing the charts answered before it. No budget names this row; it is reported.
- **If the re-reviewer decides on `jumpGap`** (the posted task after the jump's frame): it is over
  on the phone in every session, by the answer tasks queued behind the frame (other panels' charts,
  40 to 90 ms each at 4x). The levers: drawing each chart in less time (the chart's, C1), or
  reading bodies off the main thread (`api/matrixWorker.ts` exists and nothing uses it). Not tried,
  as the lead asked: only if both sessions show it over and a reviewer says it counts.
- **Left from this review:** n-d2 (units in the heatmap's bounds, "/s"), n-d4, n-o2, n-o3, n-o6
  (the chart's); d2, d4, o4 (the system's Panel, `vz-details`, Notice); o8's
  second half (a mock that evaluates its rules). `design/DESIGN.md` and `design/DECISIONS.md` are
  not edited here (this task edits `app/` and the two review directories only): the D80 amendment
  is above, for the owner to enter.

## The fifth design review: fixes (2026-12-05)

The re-review round 5 (`../design-system/reviews/app-v9/rereview-r5.md`) **approved monitors** and
**approved dashboards with changes** on one major, **D-M4**: the dashboard's colour map was built in
the order the panels' answers arrived, so the same pod took a different colour in different loads
of the same dashboard (the reviewer held "CPU by pod"'s answer 2.5 s: seven of its eight pods
changed colour). It ruled on D-B3: **`jumpPaint` (Element Timing) decides the row**, on condition
that the harness keeps checking that every text element of the jumped-to chart shares one paint
time and that none precedes the jump. It kept the D80 amendment's two rules and rejected its order.
Three minors were asked for (n-d5, n-o7, n-o8). Every timing here is **measured here** (this
machine, 4 cores, shared; 4x CPU and Fast 4G; the built app on the mock), never on Cloudflare.
Dispositions for the reviewer: `../design-system/reviews/app-dashboards/PR.md` and
`../design-system/reviews/app-monitors/PR.md` ("Fifth design review").

### What was changed

| Finding | Change | Where | Checks |
|---|---|---|---|
| **D-M4** (major) the colour map depends on answer order | **The dashboard gives colours in page order** (option (b) of the review, "re-seed what nobody has seen"). The page tells the map its timeseries panels in page order (`setOrder`); a panel's slots are worked out only from the panels above it. A panel that answers before every timeseries panel above it has answered (or failed, or matched nothing) is drawn at once, under a provisional view name (`<view>~p`) with provisional colours, so its first paint waits for nothing. When the panels above have all answered, it is coloured again in page order, in a task of its own: not drawn yet, it takes the final map; drawn but never on screen (an IntersectionObserver marks a provisional chart once it has been in view), its chart is drawn again under its own view name with the final map (one chart per task, never between a scroll and the frame that shows it); seen, it keeps what it showed. Slots are now given when a panel's answer arrives (its render), not when its chart is first drawn, so a far panel's slots are known before it draws. In the normal order nothing is drawn twice; in the reversed order one hidden chart is drawn twice | `src/dashboards/colours.ts` (`setOrder`, `ready`, `seed`, `finish`, `provisionalName`), `PanelView.tsx` (`viewName`, the seed in `PanelView`, `ChartBody` follows `nameOf`), `DashboardsPage.tsx` (the order) | `colours.test.ts` (4 new: the same colours whichever of two panels answers first; a drawn, unseen panel drawn again under its own view and its listener told once; a seen panel keeps its colours; a failed panel above holds nothing); `dashboards.cjs` **`[D-M4]`**: two fresh tabs, the second with "CPU by pod"'s answer held 2.5 s (so "Memory by pod" below it answers first, checked), every timeseries panel's legend slots identical |
| n-d5 a hue names different series in different panels | **The panel says so under its legend**: "2 colours here name other series elsewhere on this dashboard." (or "One colour here names …"), counted when the panel's colours are given (a coloured series whose slot the dashboard gave another identity, or whose identity has another slot there); recounted when a provisional panel is kept; kept in the tab with the map. Uses the system's `.vz-legend-note`. The note is in the panel's place before its chart is drawn too (reserved, deferred), so a waiting chart keeps the place it will take (the `[speed]` check caught a 26 px growth before this, `8336a32`) | `colours.ts` (`othersOf`), `PanelView.tsx` (`ColourNote`) | `dashboards.cjs` **`[n-d5]`** (Memory by pod says 2, matching the legend slots of CPU and Memory; CPU and the service panels say nothing); `colours.test.ts` (the count, and on a later load) |
| n-o8 the open menu lies 2 px into the hit areas beside it (coarse pointer) | **The system's Menu opens past a coarse control's hit area**: with a coarse pointer, `top` (or `bottom` when flipped) is the larger of 100% + space-1 and 50% + control-touch / 2, so the menu starts where the opener's 44 px reach ends (6 px below a 32 px button). The sheet below 640 px is unchanged | `design-system/src/components.css` (Menu placement) | `monitors.cjs` `[menu]` at 700, 1024 and 1500 px with touch: the menu overlaps neither Acknowledge's nor Silence…'s 44 px area; the token check (`check.mjs`: no literal values; 873 of 873 contrast and structure checks; the rendered audit, 0 failures) |
| n-o7 a press landing in the warm-up task is untimed | **Timed, and recorded** (below): it is over the press row when it collides | `e2e/measure-monitors.cjs --warm-press` | |
| The ruling's condition (a) | **The harness keeps the check**: each run marks the chart's plot labels apart from its legend cells and records the first, last and plot-only Element Timing entries and how many came before the jump; `jumpOneFrame` holds when all share one time, the plot's included, and none precedes the jump; the summary counts it per build, and a run that breaks it is printed `NOT ONE FRAME` | `e2e/measure-dashboards.cjs` (from the reviewer's `measure-rv5.cjs`) | 20 of 20 runs per build per layout, both sessions (below) |

### n-o7: a press that lands in the warm-up (measured here)

`e2e/measure-monitors.cjs --warm-press` holds the monitors list's warm-up (its idle callback), then
runs it in a task that first asks the harness to press the monitor's name (the press is sent while
the task runs) and then draws. 12 runs per layout, the D-M4 build, 06:00 to 06:12 UTC, load 1.3 to
1.6. In every run the press's pointerdown arrived inside the task.

| Layout | Warm-up task | Press input delay (Event Timing: processing start minus the press) | `viewChange` p75 (median, worst) |
|---|---|---|---|
| desktop | 32 to 70 ms (median 43) | 44 to 97 ms, median 59; 11 of 12 over 50 | 128 (104, 144) |
| phone | 36 to 65 ms (median 40) | 69 to 111 ms, median 77; 12 of 12 over 50 | 136 (112, 184) |

Without a collision the same press reads 56 to 72 ms (desktop) and 80 to 104 (phone) (fourth review,
S3 to S5). **So a press that lands in the warm-up misses the press row** (50 ms of input delay) and
the view change row (100 ms). One cheaper warm-up was tried, on a scratch copy: one series of 24
points instead of three of 120, the threshold, marker and span kept: the task fell only to 35 to 44
ms and the delay to 49 to 65 (12 runs, desktop): the cost is the chart code's first run, not the
points, so a smaller chart does not split it. **Not changed here; recorded.** The warm-up runs once
per document, within 2 s of the list drawing, for about 40 ms at 4x (about 12 ms without the
slowdown); the chance that a press lands in it is that window's share of the time a person takes to
press. The choices, for the reviewer or the owner: start the warm-up on the first pointer movement
(helps a mouse, not a finger, whose first event is the press); drop it (M-B1 was met by 66 and 57 ms
with it; the 10-pair trial put its gain at about 21 ms, so without it the row would read about 80 to
90, not measured); or keep it as it is.

### Speed (fifth review)

Two sessions by the session rule, of the rows D-M4 touches (the jump, and the dashboard's first
paint), 20 alternating pairs each: the anchor (`3bed27a`, the round-3 build, as in round 4) against a
frozen copy of this tree's build (the D-M4 build, with n-d5 and n-o8; built 05:52 UTC). Results:
`e2e/measurements/rereview5/{T1,T2}-*`. p75 ms, the anchor's in brackets.

| Row (budget) | T1 (05:59 to 06:27) | T2 (06:57 to 07:17) | Paired, this minus anchor (T1 / T2) | Read by the session rule |
|---|---|---|---|---|
| jump desktop `jumpPaint` (100; decides D-B3) | **80** (288) | **58** (293) | -214 / -216 | met: both sessions agree |
| jump phone `jumpPaint` (100) | **32** (200) | **46** (190) | -140 / -132 | met |
| jump `jumpOneFrame` (the ruling's condition) | 20 of 20 per layout, both builds | 20 of 20 per layout, both builds | | holds in every run |
| jump desktop / phone `jumpGap` (reported only) | 108 (271) / 104 (216) | 109 (278) / 108 (192) | -160 / -164; -85 / -85 | not the row (ruling) |
| jump `jumpAnsweredAfterPress` desktop / phone (no budget) | 1060 (902) / 1022 (975) | 1019 (913) / 1015 (972) | +140 / +84; +32 / +29 | reported |
| dashboards desktop `firstPaint` / `firstPaintNet` | 34 (36) / 74 (81) | 31 (35) / 70 (82) | -2 / -4; -6 / -6 | met |
| dashboards desktop `paintWorstOn` (100) | 65 (43) | 51 (61) | +16 / +4: noise | met |
| dashboards desktop `viewChange` / `rangeBusy` / `rangePaintWorstOn` | 70 / 48 / 47 | 63 / 48 / 46 | +4 / -2; 0 / 0; +4 / -1 | met |
| dashboards desktop `paintWorstOnNet` (from `responseEnd`) | 257 (259) | 245 (245) | -5 / -12 | as in round 4: the open owner question |
| dashboards phone `firstPaint` / `firstPaintNet` | 33 (34) / 80 (72) | 34 (37) / 74 (79) | -3 / -3; -5 / -6 | met |
| dashboards phone `viewChange` / `rangeBusy` / `rangePaintWorstOn` | 76 / 56 / 26 | 79 / 56 / 24 | -1 / 0; -8 / -8; +3 / +4 | met |

Load 0.72 to 2.01 over both sessions, never above the core count. **The rows D-M4 touches stay within
budget under the session rule**, and `jumpPaint` is met in both layouts by two sessions that agree.
T1 and T2 measured the build frozen at 05:52; the one change after it (the colour note's place kept
while a chart waits, `8336a32`, after the `[speed]` check caught a 26 px growth) only adds the note's
line to a waiting chart's reserved place, and was not measured in a session.

### Mutants (fifth review)

On copies in the scratch area, one mutant per run, each under the machine lock, each unit run with a
module cache of its own. Results: `e2e/measurements/mutants-dashboards-r5.txt`,
`mutants-monitors-r5.txt`. **5 of 5 killed.**

| Mutant | Caught by |
|---|---|
| [D-M4] every panel final when it answers (the order the answers arrive, round 4) | `colours.test.ts` (4), `[D-M4]` |
| [D-M4] a provisional chart drawn off screen and never seen keeps its provisional colours | `colours.test.ts` (2), `[D-M4]` |
| [n-d5] the note never shown (first run, 06:1x, on `{others > 0 && (`; run again at 07:25 on the final code, `if (others <= 0) return null`, after the note moved into `ColourNote`: killed by the same check) | `[n-d5]` |
| [n-d5] a seen provisional panel keeps the count it had before the panels above answered | `colours.test.ts` |
| [n-o8] the Menu at 100% + space-1 with a coarse pointer (in the built `dist/viz.css` of the copy; the mutant runner now copies the design system's `dist` instead of linking it) | `[menu]` at 700 and 1024 px |

### Verification (fifth review)

All measured here, each job under the machine lock, Cloudflare credentials removed, vitest with a
module cache of its own per run.

| What | When (UTC) | Result |
|---|---|---|
| `npx tsc --noEmit`, `npm test`, `npm run check:tokens` | 06:31, and 06:54 at `8336a32` | exit 0; 30 files, 271 tests; 0 literal values in 92 files |
| `npm run build` | 06:35, and 06:52 at `8336a32` | built |
| `e2e/app.cjs` | 06:35 | 156 of 156 |
| `e2e/errors.cjs` | 06:37 | 14 of 14 |
| `e2e/prod.cjs` | 06:43 | 23 of 23 |
| `e2e/dashboards.cjs` | 06:45, then 06:50 at `8336a32` | 128 of 129, then **129 of 129**: the `[speed]` check caught the colour note growing a waiting chart's place (fixed in `8336a32`) |
| `e2e/monitors.cjs` | 06:48 and 07:00, then 07:34 | 84 of 85 twice, then **85 of 85** (and 85 of 85 at 07:29 on the release branch, the same code): the failure was "the two markers … and the firing span" (`Firing since hh:mm`), with the span's label cut to "Firing": the mock fires its checkout incident at minute 40 of every third hour, and at 06:48 the span was six minutes wide, too narrow for its words. A check that depends on the time of day; no code of this round touches it |
| `design-system/tools/check.mjs` on `components.css` | 05:30 | 0 literal values; 873 of 873 contrast and structure checks; the rendered audit, 0 failures |

### What is left, and known risks (fifth review)

- **n-o7** (above): a press that lands in the monitors list's warm-up misses the press row. Recorded,
  not changed.
- **A panel seen before a panel above it answers keeps an order-dependent colouring** (by design:
  a series on screen never changes colour). On "Services overview" at 1440 x 900 the pods row is
  below the fold, so in the reversed order it is drawn unseen and drawn again; at 400 px a person
  who scrolls to the pods within the first second can see "Memory by pod" before "CPU by pod" has
  answered. The note (n-d5) then counts the colours that differ.
- **The monitors e2e check of the chart's markers depends on the time of day.** The mock fires its
  checkout incident at minute 40 of every third hour UTC (00:40, 03:40, 06:40 …) and the alert fires
  7 minutes later; for roughly the next half hour the firing span on the 3 h chart is too narrow for
  "Firing since hh:mm" and the chart keeps "Firing", so the check fails (06:48 and 07:00 here) and
  passes later in the window (85 of 85 at 07:29 and 07:34, the span then 42 and 47 minutes wide). Not this round's code.
  **No longer so since D109**: the check asks for the words that fit the span's age, and `VIZ_E2E_NOW` runs any suite at a
  chosen time (`deploy/README.md`, "How it was verified").
- **A panel waits for every timeseries panel above it, of any label group** (the review asked only
  for the same group). Stricter than needed: a pods panel below a slow services panel is drawn
  provisionally and coloured again, which the services' answer cannot change. Its cost is a redraw
  of an unseen chart, one per task.
- **The note counts at the panel's first colouring.** After "Colour the eight largest" in that
  panel, the note can be stale until the tab is closed.
- **`jumpAnsweredAfterPress`** (no budget): the jumped-to chart's answer reaches the page 140 ms
  (desktop) and 32 ms (phone) later than the anchor's, paired, in T1, and 84 and 29 ms in T2 (round 4: +64 to +109): the
  main thread draws the charts answered before it. Reported.
- Left from earlier rounds: n-d2 (half), n-d4, n-o2, n-o3, n-o6, d2, d4, o4, o8's second half;
  the open owner decisions (a paint-time end point in `tools/speed.mjs`; whether "after it
  arrives" means the browser's `responseEnd`).

## Pull request #15 review: the message row (2026-12-05)

The automated review of pull request #15 failed correctness on the monitor page: the row "Message,
as sent at HH:MM" was the template filled in by this app (`renderMessage`, with the app's own number
formats: "4.1%" where the ruler writes "4.12%", "400 ms" for "400ms", "90 s" for "1m 30s"), and its
labels were the first firing alert's, not those of the history entry its value came from.

### What is implemented

- **The ruler's own text.** The monitors API serves only the templates (`MonitorView.annotations`);
  the rendered annotations are on the ruler's Prometheus reads. The page asks
  `GET /api/v1/rules?type=alert&rule_group[]=<group>&rule_name[]=<name>` (`monitors:read`, an
  existing route, served through the gateway as the monitors API is; `getRenderedAlerts` in
  `src/api/monitors.ts`; `Monitor.group` is now read) once the monitor's history has a firing entry
  and its message is a template, and again with every refresh.
- **The row** (`messageRow` in `src/monitors/model.ts`) shows the `summary` annotation of the live
  alert whose labels are those of the latest firing entry, labelled **"Message, as the ruler
  rendered it at HH:MM"** (the rule's last evaluation). The ruler renders annotations again at
  every evaluation, as Prometheus does, so the text is what a notification sent now carries; it is
  not called "as sent", because nothing records the text of the first notification.
- **Without it** (the alert has resolved and is no longer listed, or the read failed), the template
  is filled in here with the entry's own value and labels and labelled **"Message, filled in here
  with the value at HH:MM"**; a template the app cannot fill says the message is not known. While
  the ruler is asked the row says "Asking the ruler for the message."; the row is there from the
  first frame, as before.
- **The mock** answers `GET /api/v1/rules` (`mock/monitors.ts` `rules`) in Prometheus' shape, with
  annotations filled in from each alert's labels and its value at the last evaluation, as the
  ruler's state machine does, by `mock/render.ts`: a copy of the ruler's rendering for the forms
  the mock uses, held to `../ruler/src/template.ts` by `../ruler/test/app-mock-render.test.ts`
  (identical text over fixed and 2000 seeded values). This replaces an import of the ruler's
  template code, which broke the production build on 2026-12-05: the deploy builds the app from an
  export of `app/` and `workers.json`'s `app.needs`, which holds no ruler sources. CI's `app` check
  now makes that export build (deploy/README.md, "CI").
- **Two of the review's minor notes**: `figure()` no longer slices the unit off a formatted string
  (`formatFor` returns the bare figure too). The render-time `seed` / `settle` in `PanelView` and a
  possible double load at a step boundary are left, with reasons, in
  `../design-system/reviews/app-dashboards/PR.md`.

### Not implemented

- **The message as sent.** Neither the ruler's history nor the notifier's log keeps the text a
  notification carried; showing it would need them to store it (a contract change), which this fix
  does not make.
- A firing alert whose labels changed between the history entry and now (a rule edit) has no match
  and is filled in here.

### Contract issues

- `ruler/openapi.json` documents the monitors API's `Error` body for a 401 or 403 on
  `/api/v1/rules`, while `ruler/src/http.ts` `errorResponse` answers its Prometheus routes in
  Prometheus' envelope (`{status: "error", errorType, error}`). The mock follows the code;
  `mock/monitors.test.ts` checks its 401 by the code, not against the file. Settled since D124: the
  file describes what the code answers.

### Verification

Measured here, on the release branch's tree with this fix, each job under the machine lock with
Cloudflare credentials removed, vitest with a module cache of its own:

| What | When (UTC) | Result |
|---|---|---|
| `npx tsc --noEmit` | 07:58 to 08:11, in that order | exit 0 |
| `npm test` | | 31 files, 276 tests (new: the row in `model.test.ts`, the read in `api/monitors.test.ts`, the mock's rules read in `mock/monitors.test.ts`) |
| `npm run check:tokens`; `npm run build` | | 0 literal values in 94 files; built |
| `e2e/monitors.cjs` | 08:11 | **88 of 88** (three new `[message]` checks: the row is the mock ruler's rendered summary for the fired entry's labels, word for word; the page asks only that rule; with the read refused, "filled in here") |
| `e2e/app.cjs`, `e2e/errors.cjs` | 08:14, 08:19 | 159 of 159; 14 of 14 |
| `e2e/prod.cjs`, `e2e/dashboards.cjs` | 08:34, 08:36 (prod's first run, at 08:26, was stopped by a time limit before it reported, and run again) | 23 of 23; 129 of 129 |

Mutants, on a copy in the scratch area (`e2e/measurements/mutants-monitors-message.txt`), **2 of 2
killed**: `message-client-rendered` (the row as the app's filling under the ruler's label) by
`model.test.ts` and e2e `[message]`; `message-first-alert` (the first alert with a summary, not the
fired entry's) by `model.test.ts`.

Images: the monitors set remade (`../design-system/reviews/app-monitors/`, 08:19 to 08:28 UTC), both
themes, 1440 and 400 px; the definition's first row reads "Message, as the ruler rendered it at
HH:MM". In the mock the checkout alert stays firing after its incident's 12 minutes, so the ruler's
rendering at the last evaluation can read a value under the threshold (0.4135% in `03`): that is
what the ruler would send now, which is the row's claim.
