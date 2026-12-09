## What changed and why

The owner saw that the empty Monitors and Dashboards pages were "slightly different". Every page and
state was measured at 1440 and 400 px (`design-system/reviews/page-spacing/README.md`). The first
round found the cause (the Monitors list's sub-line held a plain space, whose 4 px margin still
counted: its first run started 62 px under the title, Dashboards' 58) and a second fault of the same
kind (a monitor opened by address drew an 8 px head while it loaded). The independent design review
approved with changes (`review.md`: M1, m1, m2, m3, n1); this round applies all of them, and fixes the
top bar, which cut "Settings" at the edge at 400 px (reported from the demo stage; on main too).
Decision D92, extended.

- **Head lines say when they wait** (n1): a line with nothing to say is not rendered; one waiting for
  its words is rendered empty with `data-waiting`; `data-lines="2"` keeps two lines; never a space as
  a placeholder; the title is never blank (PageHeader).
- **The two lists are one layout** (M1, m2, m3): title and a two-line count-and-freshness sub-line
  (new on Dashboards), then a `vz-controls vz-filters` row of labelled filters under the head (Monitors'
  "Show" moved out of the head's actions; Dashboards' Tag drawn in every state, disabled until there are
  tags), then the list. Nothing moves when either loads, and their first run, nothing matched, error,
  waiting and populated states have the same regions at the same heights.
- **A monitor or a dashboard opened by address** (m1): "Monitor" / "Dashboard" as the title, waiting
  state line, two-line sub-line or intent, Refresh drawn; below 640 px a head with a sub-line puts its
  actions under it. Nothing moves at 1440 px; at 400 px a three-line sentence moves what is under the
  head 20 px (accepted, D92).
- **Top bar**: below 640 px it wraps into rows of its own height instead of scrolling.

| Measured (CSS px) | Main | After |
|---|---|---|
| Monitors list, loading → loaded: filter and list move | 44 (1440 and 400) | **0** (1440, 400, 400 coarse) |
| Dashboards list, loading → loaded at 400 coarse: list moves | 84 (review m2) | **0** |
| Head height, Monitors vs Dashboards list, populated (1440) | 78 vs 34 | **78 vs 78** |
| Where the list starts, nothing matched, Monitors vs Dashboards (1440, page y) | 224 vs 276 (the review's measure) | **320 vs 320**; equal in every state at 1440, 400, 400 coarse |
| A monitor by address, head loading → loaded (1440 · 400) | 8 → 112 · 8 → 176 | **112 → 112 · 156 → 176** |
| A dashboard by address, head loading → loaded (1440 · 400) | 58 → 78 · 102 → 142 | **78 → 78 · 122 → 142** |
| Top bar at 400 px: scrolls · Settings' right edge | 87 · 473 (cut) | **0 · 386** |

## How it was verified

| What | Command | Result |
|---|---|---|
| Token check | `node design-system/tools/check.mjs <the changed CSS, previews and pages>` | contrast and structure 873/873; rendered audit of 30 previews 0 failures; literal values 0 |
| App token check | `cd app && npm run check:tokens` | 759/759; literal values 0 in 100 files |
| Rendered audit | `cd design-system && node tools/audit.mjs` on Nav, PageHeader, Controls, the reference and the fixture | 0 findings on what changed; 1 on the fixture (`font` preload), a file not touched here |
| Design system tests | `cd design-system && npm test` | 199: 139 pass, 0 fail, 60 skipped (slow mutants, `VIZ_SLOW=1`) |
| App unit tests | `cd app && npx vitest run --maxWorkers=2 --fsModuleCachePath <dir>` | 33 files, 297 pass |
| Typecheck | `cd app && npx tsc --noEmit` | passes |
| End-to-end | `app.cjs`, `errors.cjs`, `dashboards.cjs`, `monitors.cjs`, `keys.cjs`, `prod.cjs` | all pass (159, 14, 129, 88, 135, 23 checks) |
| Layout as rendered | `cd app && npm run build && node e2e/spacing.cjs` | all passed, 62 page states; on main 77 failures |
| Its mutants | `VIZ_MUTANT_DIR=<scratch> node e2e/mutants-spacing.cjs` | 16 of 19 mutants killed and the control passes; 3 survive (M2, M13, M17; why, in the review's README) |

Not run: `contract.cjs`, `real.cjs`, the design system's `tools/mutants.mjs`. Not deployed anywhere.

**First release with the web app?** This branch has not been deployed to a stage. It changes no
serving code (`serve.json`, the gateway, headers); the owner decides whether a stage is needed.

- [ ] Deployed to a stage from this branch (`deploy/deploy.sh --stage <name>`), smoke test passed with the web app checked
- [ ] By-hand checks 6 to 10 made, and the entry committed in `deploy/records/app-stage-evidence.json`
- [ ] Stage deleted (`node deploy/resources.mjs destroy --stage <name>`)
- [ ] Or: the owner will dispatch the Deploy workflow with `app_without_stage_evidence` and a reason

## Design change?

**Who is looking, and what are they trying to do:** someone moving between the app's pages (often on
call, from Monitors to Dashboards and back) reads each from its title down; the title and the first
thing under it should stand in the same place on every page and in every state, and should not move
while the page loads.

**Before and after** (both themes, 1440 and 400 px, same mock, data and steps; committed in
47bc838 under `design-system/reviews/page-spacing/compare/`, `spacing-<state>-<width>-<theme>.png`):

| View | Images |
|---|---|
| Monitors list: loading, loaded, nothing matched, error, first run | `compare/spacing-monitors{-loading,,-empty,-error,-first-run}-…` |
| Dashboards list: the same five | `compare/spacing-dashboards{-loading,,-empty,-error,-first-run}-…` |
| A monitor and a dashboard opened by address, loading | `compare/spacing-monitor-loading-…`, `compare/spacing-dashboard-loading-…` |
| The top bar at 400 px (every page) | e.g. `compare/spacing-help-400-{light,dark}.png` |
| Every other page and state | `compare/spacing-<state>-…` |

Composed set, this branch (`compose/`, 1500 px and 400 px coarse, both themes): full screens
(Explore, a dashboard, a monitor, both lists), the command palette, empty, first-run, error and loading
states of both lists, a monitor and a dashboard loading by address, a 36-series table, sign-in. At 400
coarse: no sideways scroll, no hit area under 44 px; four palette commands below its list's scroll
reported covered, as on main.

**States covered:** loading · empty · first run · error · populated, on every page changed.

**New tokens or components, with reasons:** no new token. `vz-filters`, a modifier of `vz-controls`:
the row of a list page's filters needs a reserved height and a search basis that a plain controls row
does not have. Attributes `data-waiting` and `data-lines` on PageHeader's lines (n1).

**Speed:** no input path changed; input response, view change and first result paint not measured.
Layout shift, measured here (10 runs each, alternating, CPU 4x, `layout-shift.json`): Monitors list
0.0017 → 0 desktop, 0.0068 → 0 phone; Dashboards list 0 → 0, 0.0106 → 0; a monitor by address 0.0054
→ 0.0054, 0 → 0; a dashboard by address 0.0017 → 0.0016, 0.0021 → 0.0008. Budget 0.05.

**Design review verdict:** approve with changes (`design-system/reviews/page-spacing/review.md`); all
findings applied, with the response table in the review's README. The review said no second review is
needed once M1 is fixed; this round also changes the list layout (m3) and the top bar, which the
reviewer has not seen.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01RZ69u9Kp3btpZA6eGNXBKA
