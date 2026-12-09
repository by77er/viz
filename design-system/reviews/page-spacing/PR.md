## What changed and why

The owner saw that the empty Monitors and Dashboards pages were "slightly different". Every page and
state was measured at 1440 and 400 px (`design-system/reviews/page-spacing/README.md`). The first
round found the cause (the Monitors list's sub-line held a plain space, whose 4 px margin still
counted: its first run started 62 px under the title, Dashboards' 58) and a second fault of the same
kind (a monitor opened by address drew an 8 px head while it loaded). The independent design review
approved with changes (`review.md`: M1, m1, m2, m3, n1); the next round applied all of them and fixed
the top bar, which cut "Settings" at the edge at 400 px (reported from the demo stage; on main too).
The second review approved with changes (`review-2.md`: majors N1, N2; minors N3, N4, N5; record the
98 px residual at 320 px); this round applies all of them and adds 360 and 320 px to the checks and
the images. Decision D92, extended.

- **Head lines say when they wait** (n1): a line with nothing to say is not rendered; one waiting for
  its words is rendered empty with `data-waiting`; `data-lines="2"` keeps two lines; never a space as
  a placeholder; the title is never blank (PageHeader).
- **The two lists are one layout** (M1, m2, m3; N2, N3, N4): title and a sub-line of two short
  sentences, the count and how fresh ("7 monitors, 2 firing." / "Evaluated 9 s ago."; "4 dashboards." /
  "Read just now."), each one line down to 320 px, so the two reserved lines are always filled; then a
  `vz-controls vz-filters` row of labelled filters under the head (Monitors' "Show" moved out of the
  head's actions; Dashboards' Tag drawn in every state, disabled until there are tags; a select half
  `overlay-min` wide, so the row is one row at 320 px), then the list. The count is said once: the
  caption says the order ("By name.") and how many match only under a filter. Nothing moves when either
  loads, and their first run, nothing matched, error, waiting and populated states have the same regions
  at the same heights and the same space from the last words to the filters, at 1440, 400, 360 and
  320 px.
- **A monitor or a dashboard opened by address** (m1, N1): "Monitor" / "Dashboard" as the title,
  waiting state line, two-line sub-line or intent; a dashboard's actions drawn (they do not depend on
  the data); **a monitor's row of actions reserved empty** (`vz-controls[data-waiting]`), because a
  Refresh drawn there stood where the green Acknowledge landed on phones. Below 640 px a head with a
  sub-line puts its actions under it. No control drawn while a page loads lies where a different one
  lands. Nothing moves at 1440 px; on phones a three-line sentence moves what is under the head 20 px,
  and a monitor at 320 px 98 px (state line +26, sub-line +20, actions on two rows +52), recorded in D92.
- **Top bar**: below 640 px two rows of its own height instead of a scrolling strip: the four sections
  on the first, never split; the name, the tenant and Settings on the second (N5).

| Measured (CSS px) | Main | After |
|---|---|---|
| Monitors list, loading → loaded: filter and list move | 44 (1440 and 400) | **0** (1440, 400, 400 coarse) |
| Dashboards list, loading → loaded at 400 coarse: list moves | 84 (review m2) | **0** |
| Head height, Monitors vs Dashboards list, populated (1440) | 78 vs 34 | **78 vs 78** |
| Where the list starts, nothing matched, Monitors vs Dashboards (1440, page y) | 224 vs 276 (the review's measure) | **320 vs 320**; equal in every state at 1440, 400, 400 coarse |
| Monitors list at 360 and 320 coarse, loading → loaded: filter moves | 0 (no sub-line); 20 in the first round (review N2) | **0** |
| From the head's last words to the filters, Monitors vs Dashboards (every width, populated) | – (no Dashboards sub-line); 25 vs 45 in the first round (N3) | **25 vs 25** |
| A monitor by address: a control drawn while loading under a different one when loaded (400c, 320c) | none drawn; Refresh under Acknowledge in the first round (N1) | **none** (`[taps]`, 16 loads) |
| A monitor by address, head loading → loaded (1440 · 400 · 320 coarse) | 8 → 112 · 8 → 176 · – | **112 → 112 · 156 → 176 · 156 → 254** |
| A dashboard by address, head loading → loaded (1440 · 400) | 58 → 78 · 102 → 142 | **78 → 78 · 122 → 142** |
| Top bar at 400 px: scrolls · Settings' right edge | 87 · 473 (cut) | **0 · 386** |
| Top bar at 320 px: the four sections on one row | no (Help cut at the edge) | **yes**, Explore 12 to Help 286 |

## How it was verified

| What | Command | Result |
|---|---|---|
| Token check | `node design-system/tools/check.mjs <the changed CSS, previews and pages>` | contrast and structure 873/873; rendered audit of 30 previews 0 failures; literal values 0 |
| App token check | `cd app && npm run check:tokens` | 759/759; literal values 0 in 100 files |
| Rendered audit | `cd design-system && node tools/audit.mjs` on Nav, PageHeader, Controls, the reference and the fixture | 0 findings on what changed; 1 on the fixture (`font` preload), a file not touched here |
| Design system tests | `cd design-system && npm test` | 199: 139 pass, 0 fail, 60 skipped (slow mutants, `VIZ_SLOW=1`) |
| App unit tests | `cd app && npx vitest run --maxWorkers=2 --fsModuleCachePath <dir>` | 33 files, 297 pass |
| Typecheck | `cd app && npx tsc --noEmit` | passes |
| End-to-end | `app.cjs`, `errors.cjs`, `dashboards.cjs`, `monitors.cjs`, `keys.cjs`, `prod.cjs` | all pass (159, 14, 129, 88, 135, 23 checks); `keys.cjs` failed one check once ("then Delete deletes it …") and passed on two reruns: a flake on a page this change does not touch |
| Layout as rendered | `cd app && npm run build && node e2e/spacing.cjs` | all passed, 97 page states (1440, 400; 400, 360, 320 with a finger) and 16 loads; on main 175 failures |
| Its mutants | `VIZ_MUTANT_DIR=<scratch> node e2e/mutants-spacing.cjs` | 22 of 24 mutants killed and the control passes (M20 to M24 for the second review's findings, each killed); 2 survive (M2, M17; why, in the review's README) |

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

**Before and after** (both themes; 1440 and 400 px for every state, and 360 and 320 px with a finger
for both lists, a monitor and a dashboard, and Help; same mock, data and steps; committed in
71c559b under `design-system/reviews/page-spacing/compare/`, `spacing-<state>-<width>-<theme>.png`,
152 images):

| View | Images |
|---|---|
| Monitors list: loading, loaded, nothing matched, error, first run | `compare/spacing-monitors{-loading,,-empty,-error,-first-run}-{1440,400,360-coarse,320-coarse}-…` |
| Dashboards list: the same five | `compare/spacing-dashboards{-loading,,-empty,-error,-first-run}-…` |
| A monitor and a dashboard opened by address, loading and loaded (N1, the 320 px residual) | `compare/spacing-monitor{-loading,}-…`, `compare/spacing-dashboard{-loading,}-…` |
| The top bar below 640 px (every page; N5) | e.g. `compare/spacing-help-{400,360-coarse,320-coarse}-{light,dark}.png` |
| Every other page and state | `compare/spacing-<state>-…` |

Composed set, this branch (`compose/`, 1500 px, 400 and 360 px coarse, both themes, 108 images): full
screens (Explore, a dashboard, a monitor, both lists), the command palette, empty, first-run, error and
loading states of both lists, a monitor and a dashboard loading by address, a 36-series table, sign-in.
At 400 and 360 coarse: no sideways scroll; the palette's hit-area pass reports "Sign out" 20 px (the
label inside a 44 px item) and four commands below its list's scroll covered, as on main (the palette
is not changed here).

**States covered:** loading · empty · first run · error · populated, on every page changed.

**New tokens or components, with reasons:** no new token. `vz-filters`, a modifier of `vz-controls`:
the row of a list page's filters needs a reserved height and a search basis that a plain controls row
does not have. Attributes `data-waiting` and `data-lines` on PageHeader's lines (n1), and `data-waiting`
on a `vz-controls` row: an empty row a control tall, for actions not known yet (N1).

**Speed:** no input path changed; input response, view change and first result paint not measured.
Layout shift, measured here (10 runs each, alternating, CPU 4x, `layout-shift.json`; re-run for the
second review with 320 x 800 added), p75 main → after: Monitors list 0.0017 → 0 desktop, 0.0068 → 0
phone, 0.0098 → 0.0002 at 320; Dashboards list 0 → 0, 0.0106 → 0, 0.0104 → 0; a monitor by address
0.0055 → 0.0055, 0 → 0, 0 → 0 (its 98 px at 320 px scores 0: only the waiting line is under the head,
and it is replaced); a dashboard by address 0.0017 → 0.0016, 0.0021 → 0.0008, 0.0028 → 0.0012.
Budget 0.05.

**Design review verdict:** reviewed twice by the same independent reviewer, who was not given the
author's reasoning. First round: approve with changes (`design-system/reviews/page-spacing/review.md`:
M1, m1, m2, m3, n1), all applied. Second round, on the result: approve with changes (`review-2.md`:
majors N1, N2; minors N3, N4, N5; record the 98 px at 320 px), all applied; the response tables, per
finding with images and measurements, are in the review's README. The reviewer said no third review is
needed once these are in and the images include 360 px; they do (`compare/*-360-coarse-*`,
`compare/*-320-coarse-*`, `compose/*-360-coarse-*`).

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01RZ69u9Kp3btpZA6eGNXBKA
