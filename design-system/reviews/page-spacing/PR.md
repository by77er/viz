## What changed and why

The owner saw that the empty Monitors and Dashboards pages were "slightly different". Measured on
every page and state at 1440 and 400 px (`design-system/reviews/page-spacing/README.md`): the
Monitors list's sub-line held a plain space when it had nothing to say. A space draws a 0 px line
whose 4 px margin (`space-1`) still counts, so the Monitors list's first run, error and first wait
started **62 px** under the title, the Dashboards list's **58 px**. A monitor opened by its address
had the same fault in its waiting head: title, state line and sub-line each held a space, so the head
was **8 px** tall and grew to 112 px (176 at 400 px) when the monitor arrived. Everything else was
already the same on every page: the gutter (24 px, 16 below 640 px, both sides), the title's height
under the navigation, and `space-6` between the head and every region.

The fix is one rule in the design system, not a patch per page (D92):

- `design-system/src/components.css`, PageHeader: every line of `vz-page-head` is at least one line
  tall (`min-height: 1lh`), so a line waiting for its words keeps its place; a state line or
  sub-line with no text at all is not drawn (`:empty`), margin included. No new token or component.
- `app/src/monitors/MonitorsListPage.tsx`: the sub-line is left empty when there is nothing to say.
  The monitor page needs no change: its waiting lines now keep their place by the rule.
- `app/e2e/spacing.cjs` (in `npm run e2e`): the layout rule as rendered on 23 page states at both
  widths; `app/e2e/mutants-spacing.cjs`: its mutants; `app/e2e/spacing-shots.cjs`: the images.
- Docs: PageHeader's README, the system's Layout rules, `app/README.md` ("Page spacing"),
  `design/DECISIONS.md` D92.

Behaviour and words are unchanged.

| State (title → first region, px) | 1440 before | 1440 after | 400 before | 400 after |
|---|---|---|---|---|
| Monitors, first run | 62 | **58** | 62 | **58** |
| Dashboards, first run | 58 | 58 | 58 | 58 |
| Monitors, error | 62 | **58** | 106 | **102** |
| Monitors, waiting | 62 | **58** | 106 | **102** |
| Dashboards, waiting | 58 | 58 | 58 | 58 |
| A dashboard that cannot be read | 58 | 58 | 58 | 58 |
| A monitor that cannot be read | 58 | 58 | 58 | 58 |
| A monitor opened by its address, waiting (head height) | 8 | **92** | 8 | **92** |
| A monitor, drawn (head height) | 112 | 112 | 176 | 176 |

(At 400 px the Monitors list's filter drops under its title, `space-3` below, so its error and waiting
states start lower than Dashboards' there, as PageHeader's wrap rule says.) The full audit of every
page is in the review's README.

## How it was verified

| What | Command | Result |
|---|---|---|
| Token check | `node design-system/tools/check.mjs design-system/src/components.css app/src/monitors/MonitorsListPage.tsx app/src/app.css` | passes: contrast and structure 873/873, rendered audit of 30 previews 0 failures, literal values 0 |
| App token check | `cd app && npm run check:tokens` | passes: 759/759, literal values 0 in 100 files |
| Design system tests | `cd design-system && npm test` | 199 tests: 139 pass, 0 fail, 60 skipped (the slow mutants, `VIZ_SLOW=1`, not run) |
| App unit tests | `cd app && npx vitest run --maxWorkers=2 --fsModuleCachePath <dir>` | 33 files, 297 tests pass |
| Typecheck | `cd app && npx tsc --noEmit` | passes |
| Layout as rendered | `cd app && npm run build && node e2e/spacing.cjs` | all passed (46 page states); **11 failures on the build before** |
| Its mutants | `VIZ_MUTANT_DIR=<scratch> node e2e/mutants-spacing.cjs` | 7 of 7 as expected: the control passes; M1 (the space back in the sub-line), M2 (no `:empty` rule), M3 (no `min-height`), M4 (wrong narrow gutter), M5 (a page's own margin), M6 (regions `space-8` apart) each caught |

Not run: `app.cjs`, `errors.cjs`, `dashboards.cjs`, `monitors.cjs`, `keys.cjs`, `prod.cjs`,
`contract.cjs`, `real.cjs`, the design system's `tools/audit.mjs` and `tools/mutants.mjs`. Not
deployed anywhere.

**First release with the web app?** This branch has not been deployed to a stage. It changes no
serving code (`serve.json`, the gateway, headers); whether a stage is needed before this merges
depends on what production serves at merge time, and the owner decides.

- [ ] Deployed to a stage from this branch (`deploy/deploy.sh --stage <name>`), smoke test passed with the web app checked
- [ ] By-hand checks 6 to 10 made, and the entry committed in `deploy/records/app-stage-evidence.json`
- [ ] Stage deleted (`node deploy/resources.mjs destroy --stage <name>`)
- [ ] Or: the owner will dispatch the Deploy workflow with `app_without_stage_evidence` and a reason

## Design change?

**Who is looking, and what are they trying to do:** someone moving between the app's pages (often
on call, from Monitors to Dashboards and back) reads each from its title down; the title and the
first thing under it should stand in the same place on every page and in every state.

**Before and after** (both themes, 1440 and 400 px, same mock, data and steps; images committed in
6940d34 under `design-system/reviews/page-spacing/compare/`, one file per state, width and theme,
`spacing-<state>-<width>-<theme>.png`):

| View | Before / after |
|---|---|
| Monitors, first run (changed) | `compare/spacing-monitors-first-run-{1440,400}-{light,dark}.png` |
| Monitors, error (changed) | `compare/spacing-monitors-error-{1440,400}-{light,dark}.png` |
| Monitors, waiting (changed) | `compare/spacing-monitors-loading-{1440,400}-{light,dark}.png` |
| A monitor opened by its address, waiting (changed) | `compare/spacing-monitor-loading-{1440,400}-{light,dark}.png` |
| Dashboards, first run, error, waiting, nothing matched, the list | `compare/spacing-dashboards{,-first-run,-error,-loading,-empty}-…` (unchanged, to compare with Monitors) |
| Every other page and state (Explore start, result, empty, error; a dashboard, waiting, missing; Monitors list and nothing matched; a monitor, missing; Settings; Help; sign-in) | `compare/spacing-<state>-…` (unchanged) |

Composed set, build after (`design-system/reviews/page-spacing/compose/`, 1500 px and 400 px with a
coarse pointer, both themes): full screens (`full-explore`, `full-dashboard`, `full-monitor`), a
dialog (`dialog-command-palette`), empty (`empty-monitors`, `empty-dashboards`), first run
(`first-run-monitors`, `first-run-dashboards`), error (`error-monitors`, `error-dashboards`), a long
table (`long-table-36`), `sign-in`. At 400 px coarse: no sideways scroll, no hit area under 44 px; in
the palette four commands below its list's scroll are reported covered at their centre, as on main.

**States covered:** loading · empty · first run · error · populated, on every page; partial and focus
are not touched by this change and not pictured.

**New tokens or components, with reasons:** none. The rule uses `1lh` (allowed by the literal lint).

**Speed** (input response, view change, first result paint; before and after, and how measured):
nothing touches interaction (no handler or input path changed), so those rows were not measured.
Layout shift, the budget the change can move, measured here on the application with the mock,
before and after alternating, 10 runs each, CPU 4x, every entry counted (`layout-shift.cjs`,
`layout-shift.json`; 4 cores, load median 3.4 to 3.5 desktop and 1.4 to 1.5 phone, at most 4.9):
the Monitors list 0.0017 → 0.0018 (desktop p75), 0.0068 → 0.0075 (phone p75); a monitor by its
address 0.0054 → 0.0054 (desktop), 0 → 0 (phone). Budget 0.05.

**Token check** (`node design-system/tools/check.mjs <paths>`): passes, above.

**Found and not changed** (for the reviewer): the Dashboards list's search is a row under its head
while the Monitors list's filter is in its head, so their "nothing matched" states start at 134 and
82 px under the title at 1440 px; a dashboard's facts line is a region of its own where a monitor's
is its head's sub-line; sign-in has no page head; a loading monitor shows 92 px of reserved, empty
head. The design system's reference has not been republished.

**Design review verdict:** not yet reviewed; to be commissioned from the images above, the running
view and the design system.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01RZ69u9Kp3btpZA6eGNXBKA
