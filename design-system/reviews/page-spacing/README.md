# Page spacing (2026-12-09)

The owner: "Make sure the element spacing is consistent across all pages. I noticed the empty
monitor and dashboards pages are slightly different."

**Who is looking, and what are they trying to do.** Someone moving between the app's pages (often
an on-call engineer going from Monitors to Dashboards and back) reads each page from its title
down; the title and the first thing under it should stand in the same place on every page and in
every state, so a difference in position means a difference in content, never an accident.

**Reviewed** twice, by the same independent reviewer. First round: approve with changes (`review.md`:
one major, M1; minors m1, m2, m3; nit n1), all applied, together with one item reported from the demo
stage (at 400 px the top bar cut "Settings" at the edge). Second round: approve with changes
(`review-2.md`: majors N1, N2; minors N3, N4, N5; record the 98 px residual at 320 px), all applied
below; the reviewer said no third review is needed once they are in and the images include 360 px.

## Response to the second review

Images (committed in 71c559b) are the same two sets as below, now with 360 and 320 px with a finger
(`compare/spacing-<state>-<360|320>-coarse-<theme>.png`, for both lists in every state, a monitor and
a dashboard loading and loaded, and Help) and 360 px with a finger in the composed set
(`compose/spacing-<name>-360-coarse-<theme>.png`). Every figure is measured here (Chromium, the mock),
in CSS px, page y; `app/e2e/spacing.cjs` holds them as checks.

| Finding | Change | Evidence |
|---|---|---|
| **N1** (major): while a monitor opened by address loads on a phone, Refresh stands where the green Acknowledge lands | The row of actions is **reserved empty** while the monitor is asked for: `vz-controls[data-waiting]` (new rule: a control tall, holds nothing) where the first round drew Refresh. The reviewer's first fix (the final row, disabled) cannot be drawn before the monitor is read: a quiet monitor has only Refresh, a firing one Acknowledge, Silence… and Refresh, an acknowledged one Unacknowledge, so some button would still land on another; the second (Refresh last in the row) moves Silence… onto where Refresh stood at 1440 px, where the row is right-aligned. PageHeader README (wrap rule), Controls README, D92. New check **`[taps]`**: on four loads (both lists, a monitor and a dashboard by address), each answer held 2.5 s, every control's box while loading is compared with every *other* control's box once loaded, at 1440, 400, 360 and 320 px (the last three with a finger); a box drawn while loading may only land on itself | A monitor by address, loading: no control in the head at any width (`[taps]`: "loading: none; no overlap" at 1440, 400c, 360c, 320c); main drew none either but had no head at all; the first round failed it (Refresh at y 339–371 under Acknowledge at 359–391, 400 px, as the reviewer measured; mutant M20 restores it and `[taps]` fails twice, e.g. "refresh (loading) under acknowledge" at 400c). Both lists and a dashboard: their loading controls (filters; Panels, Text, Refresh) land on themselves at all four widths. Head shape kept: loading 215–371, loaded 215–391 at 400c (the 20 px is the sub-line, below). `compare/spacing-monitor-loading-{400,360-coarse,320-coarse}-*` against `compare/spacing-monitor-{400,360-coarse,320-coarse}-*`; `compose/spacing-loading-monitor-{400,360}-coarse-*` |
| **N2** (major): at 360 and 320 px the Monitors sub-line takes three lines, and the filter and list move down 20 px when it arrives | The sub-line is two short sentences with a line break: the count ("7 monitors, 2 firing." or "…, none firing.") and how fresh ("Evaluated 9 s ago."), each one line down to 320 px. The per-state counts ("1 without data, 1 cannot be evaluated, 1 pending, 2 not firing") left the sub-line: the table says each monitor's state, and the "Needs attention" caption says how many need it. 360 and 320 px with a finger added to `spacing.cjs` (17 states: both lists in every state, a monitor and a dashboard loading and loaded, Help) and to the images | Loading → loaded, Monitors list: head 215–293, filters 317–381, list from 405, **at 400c, 360c and 320c alike, 0 px of movement** (the reviewer measured 317 → 337 at 360 and 320); Dashboards the same figures, so both lists start their filters at 317 at every phone width. At 1440: 142–220, 244–296, 320, both lists, loading and loaded. Mutant M21 (a sub-line long enough to wrap at 320) fails `[same]` at 320c. `compare/spacing-monitors-{360,320}-coarse-*`, `compare/spacing-monitors-loading-{360,320}-coarse-*` |
| **N3**: a one-line sub-line leaves an empty reserved line: 45 px from the Dashboards sub-line's words to its filters, 24 on Monitors | Both sub-lines fill their two reserved lines in every state where they have words (the line break above), so nothing collapses and nothing is empty. New check in `[same]`: the space from the last words of the head (the sub-line, or the title when there is none) to the filters is the same on both lists in each state, and the same in every state with a sub-line | From the last words to the filters: **25 and 25 px** (populated), **25 and 25** (nothing matched), 24 and 24 (error, no sub-line), on Monitors and Dashboards, at 1440, 400, 400c, 360c and 320c (the 1 px is the line box's half-leading; the first round: 45 against 25, as the reviewer measured). Mutant M22 (Dashboards' line break taken out) fails `[same]` 15 times. `compare/spacing-dashboards-1440-*` and `compare/spacing-monitors-1440-*`, `compare/spacing-dashboards-empty-*` |
| **N4**: Dashboards says its count up to three times | Said once, in the sub-line. The caption says the order ("By name.") and, only when a filter narrows the list, how many match ("2 of 4 dashboards match, by name."); nothing matched no longer adds "There are 4 dashboards in all." The same on Monitors: the "All" caption is "Attention first.", the "Needs attention" one keeps "5 of 7 monitors need attention, firing first." (a filter narrowing the list), and its nothing-matched text dropped "There are N monitors in all." Words rules: one sentence each, the count as a quantity, no repetition | `e2e/dashboards.cjs` (caption "By name.", the sub-line "4 dashboards. Read …", no "in all" when nothing matched) and `e2e/monitors.cjs` (the sub-line "7 monitors, 2 firing. Evaluated …") pass. `compare/spacing-dashboards-1440-*`, `compare/spacing-dashboards-empty-*` |
| **N5**: the top bar's wrap splits the main links at 320 px (Help on the tenant's row) | Below 640 px the bar is **two fixed rows**: the four sections on the first, never split; the name, the tenant and Settings on the second, the tenant and Settings at its right (`order` and a full-width break, below that width only; the name is not focusable, so focus follows the rows). The reviewer's first option, an "Account" menu for the tenant and Settings, was weighed and not taken (Settings two taps away, the tenant hidden, and the name, four sections and a button still do not fit 320 px on one row); recorded in D92. `[nav]` now also fails if the sections are not on one row, or if below 640 px the tenant and Settings share it | At 400c, 360c and 320c: Explore 12–69, Dashboards 77–167, Monitors 175–240, Help 248–286 on the first row (48 px tall); the name at 16–43, the tenant 254–313 and Settings 325–386 on the second at 400. On every page alike. Mutant M23 (the order rule removed) fails `[nav]` 17 times. `compare/spacing-help-{400,360-coarse,320-coarse}-*`, every `compose/*-{400,360}-coarse-*` |
| **The 320 px residual**: a monitor opened by address moves what is under its head 98 px at 320 px | Recorded in D92 with its parts, not removed: the state line ("Firing since 18:47 (31 min)") takes two lines, +26; the sub-line three, +20; the actions (Acknowledge, Silence…, Refresh) two rows where one is reserved, +52. Reserving three lines and two rows would put an empty band under every head at 1440 px and under a quiet monitor's single Refresh. `[steady]` allows this growth only at 320c and prints it; at 1440 it requires 0 px | Head 215–371 loading, 215–469 loaded at 320c; 215–391 at 400c and 360c (+20); 142–254 at 1440 (0). Layout shift of that load, measured at 320 x 800 with touch: **0** (10 runs, before and after; Speed), because only the waiting line is under the head and it is replaced, not moved. `compare/spacing-monitor-loading-320-coarse-*` against `compare/spacing-monitor-320-coarse-*` |

## Response to the first review

Images (committed in 47bc838 for the first review, regenerated in 71c559b) are `compare/spacing-<state>-<width>-<theme>.png` (before = main, after = this branch, side by
side) and `compose/spacing-<name>-<1500|400-coarse>-<theme>.png` (this branch). Every figure is
measured here (Chromium, the mock), in CSS px; `app/e2e/spacing.cjs` holds them as checks.

| Finding | Change | Evidence |
|---|---|---|
| **M1** (major): the Monitors list drops its sub-line while it loads, so the filter and the list jump 44 px when the data arrives | The sub-line is rendered while the list is first asked for, empty and marked `data-waiting`, two lines tall (`data-lines="2"`, as when loaded). Not rendered only in a first run and an error. New check `[steady]`: on both lists the head, the filters row and the list start at the same heights loading and loaded, at 1440, 400 and 400 px with a finger | Loading and loaded: head 142–220, filters 244–296, list from 320 at 1440; 166–244, 268–320, 344 at 400; 166–244, 268–332, 356 at 400 coarse (0 px of movement; main moved 44). Layout shift of the list's load 0.0017 → **0** (desktop), 0.0068 → **0** (phone). `compare/spacing-monitors-loading-*` against `compare/spacing-monitors-*`; `compose/spacing-loading-monitors-*`, `compose/spacing-full-monitors-*` |
| **m1**: a monitor or dashboard opened by address shows a blank head while it loads, still too short | The title is "Monitor" / "Dashboard" until the name is known (as the not-found pages say); the state line waits (`data-waiting`); the sub-line (a monitor's notifications, a dashboard's intent) keeps two lines; the monitor's Refresh is drawn while it loads. New PageHeader rule: below 640 px a head whose title block holds a state or sub-line puts its actions **under** it, so Refresh does not change sides when the words arrive. Dashboard loading re-imaged from a direct load | At 1440: head 112 loading and loaded (monitor), 78 and 78 (dashboard): **0 px** of movement (main: +104 and +20). At 400: **+20 px**, only the sentence taking three lines where two are kept (main: +168 and +40); accepted and said so (D92); `[steady]` allows exactly that growth at 400 px and none at 1440. Layout shift of a dashboard by address 0.0021 → 0.0008 (phone), 0.0017 → 0.0016 (desktop); a monitor's unchanged (0.0054 desktop, 0 phone). `compare/spacing-monitor-loading-*`, `compare/spacing-dashboard-loading-*`; `compose/spacing-loading-monitor-*`, `compose/spacing-loading-dashboard-*` |
| **m2**: the Dashboards list's controls row grows at 400 px when Tag appears | The Tag select is drawn in every state but the first run, disabled with "Any tag" until there are tags to choose from (and offering the address's tag if it has one). The search field's basis is `overlay-min` in a filters row, so Search and Tag share one row at 400 px with either pointer | Filters row 52 px at 1440 and 400 (64 with a finger) in waiting, error, nothing matched and populated alike. `compare/spacing-dashboards-loading-400-*` against `compare/spacing-dashboards-400-*`, `compare/spacing-dashboards-error-*`; `compose/spacing-loading-dashboards-400-coarse-*` |
| **m3**: the two lists differ in structure | Decided and recorded by extending D92: the filters of a list page are a `vz-controls vz-filters` row **under the head** on both lists (Monitors' "Show" control moved out of the head's actions and given a visible label); the Dashboards list gets the count-and-freshness sub-line ("4 dashboards. Read just now."). New check `[same]`: first run, nothing matched, error, waiting and populated have the same regions at the same heights on both lists | At 1440: head 142–220 (34 tall in first run and error), filters 244–296, list from 320, on both, in every state; same at 400 and 400 coarse (table above). `compare/spacing-monitors-empty-*` beside `compare/spacing-dashboards-empty-*`, and likewise `-error`, `-loading`, `-first-run`, and the lists; `compose/spacing-empty-*`, `compose/spacing-error-*`, `compose/spacing-first-run-*` |
| **n1**: whether a head line takes room depends on a space against an empty string | Explicit markup: a line with nothing to say is not rendered; a line waiting for its words is rendered empty with `data-waiting` (one line), `data-lines="2"` keeps two; an unmarked empty line takes no room (`:empty:not([data-waiting])`); never a space or no-break space as a placeholder; the title is never blank. Written in PageHeader's README and shown in its preview (a waiting head). `[lines]` now fails a drawn line with no words that is not marked waiting, a blank title, and a line shorter than the lines it reserves | No `' '` or no-break space is left in any head line (`grep` of `app/src`). `project/components/PageHeader/preview.html` |
| **Demo stage**: at 400 px the top bar cuts off "Settings" | Below 640 px the bar wraps into rows of its own height (48 px) instead of scrolling: the sections on the first row, the tenant and Settings at the right of the second. Links are 48 px tall there, above the 44 px touch target. Nav README and the system's Layout rules rewritten (the scrolling strip of the v5 review, m8, is replaced below 640 px). New check `[nav]`: every item of the bar whole inside the window and the bar not scrolling, at 1440, 400 and 400 coarse, and every link a 44 px target with a finger | Main at 400: the bar scrolls 87 px; Settings at 412–473 and the tenant at 340–400 in a 398 px bar. After: Settings 325–386, the tenant 254–313, nothing scrolls, at 400, 360 and 320 px (at 320 Help moves to the second row). Every page at 400 px, e.g. `compare/spacing-help-400-*`, `compare/spacing-dashboards-400-*`; every `compose/*-400-coarse-*` |

## What was measured

Every page and state, rendered (Chromium headless, the app's mock, light theme; boxes are layout
and do not depend on the theme), at 1440 and 400 px: `measure.cjs` writes the boxes,
`measurements.json` holds them for both builds. All figures are **measured here** in CSS px.

**The root cause of the list pages' difference.** The Monitors list's sub-line
(`vz-page-sub`, "7 monitors: 2 firing, …") held a plain space (`' '`) when it had nothing to say: no
monitors yet, an error, the first wait. A space draws a line of **0 px**, but the line's `space-1`
margin (**4 px**) still counted, so the head was 38 px tall instead of the title's 34, and the first
run started **62 px** under the title's top on Monitors against **58 px** on Dashboards, at both
widths (at 1440 px: Monitors' "No monitors yet" at y 204, Dashboards' "No dashboards yet" at y 200).
The same 4 px moved the Monitors error and waiting states. Measuring every page found one more case
of the same kind: **a monitor opened by its address drew a head 8 px tall while it loaded** (its
title, state line and sub-line each held a plain space, so none was drawn and only the state line's
`space-2` margin was left), where a dashboard's head keeps its two lines with a no-break space. The
monitor's head then grew from 8 to 112 px (176 at 400 px) when it arrived.

## The audit

Title → first region is the distance from the title's top to the top of the first region under the
head. Main → after, changed values in bold (where the first round differed from both, it is shown in
the middle). Every page with a head has its title 94 px under the navigation at 1440 px and 118 px at
400 px (under the mock's banner), before and after; the navigation itself is 48 px tall at 1440 px and
**97 px** at 400 px after (two rows and its hairline; 48 on main). Regions are `space-6` (24 px) apart
on every page; no page scrolls sideways. `measurements.json` holds every box for main (`before`),
the first round (`round1`), the answer to the first review (`review1`) and the answer to the second
(`after`). Re-measured after the second review: no figure in this table changed (its changes are in
words, in the order of the top bar's items, in what a monitor's loading actions row holds (nothing,
at the same height) and below 400 px, which `spacing.cjs` measures).

| Page and state | Regions under the head (after) | Head height, main → after (1440 · 400) | Title → first region, main → after (1440 · 400) |
|---|---|---|---|
| explore-start | vz-stack, vz-start | 34 · 34 | 58 · 58 |
| explore | vz-stack, vz-panel | 34 · 34 | 58 · 58 |
| explore-empty | vz-stack, vz-panel | 34 · 34 | 58 · 58 |
| explore-error | vz-stack, vz-panel | 34 · 34 | 58 · 58 |
| dashboards | vz-filters row, vz-panel-body | 34 → **78** · 34 → **78** | 58 → **102** · 58 → **102** |
| dashboards-empty | vz-filters row, vz-panel-body | 34 → **78** · 34 → **78** | 58 → **102** · 58 → **102** |
| dashboards-first-run | vz-panel-body | 34 · 34 | 58 · 58 |
| dashboards-error | vz-filters row, vz-panel-body | 34 · 34 | 58 · 58 |
| dashboards-loading | vz-filters row, vz-panel-body | 34 → **78** · 34 → **78** | 58 → **102** · 58 → **102** |
| dashboard | vz-secondary, vz-stack, vz-dashboard | 78 · 142 | 102 · 166 |
| dashboard-missing | vz-empty | 34 · 34 | 58 · 58 |
| monitors | vz-filters row, vz-panel-body | 78 · 122 → **78** | 102 · 146 → **102** |
| monitors-attention | vz-filters row, vz-panel-body | 78 · 122 → **78** | 102 · 146 → **102** |
| monitors-empty | vz-filters row, vz-panel-body | 58 → **78** · 102 → **78** | 82 → **102** · 126 → **102** |
| monitors-first-run | vz-panel-body | 38 → **34** · 38 → **34** | 62 → **58** · 62 → **58** |
| monitors-error | vz-filters row, vz-panel-body | 38 → **34** · 82 → 78 → **34** | 62 → **58** · 106 → 102 → **58** |
| monitors-loading | vz-filters row, vz-panel-body | 38 → 34 → **78** · 82 → **78** | 62 → 58 → **102** · 106 → **102** |
| monitor | vz-split, vz-sections | 112 · 176 | 136 · 200 |
| monitor-loading | vz-panel-body | 8 → 92 → **112** · 8 → 92 → **156** | 32 → 116 → **136** · 32 → 116 → **180** |
| monitor-missing | vz-empty | 34 · 34 | 58 · 58 |
| dashboard-loading | vz-panel-body | 58 → **78** · 102 → **122** | 82 → **102** · 126 → **146** |
| settings | vz-sections | 34 · 34 | 58 · 58 |
| help | vz-sections | 34 · 34 | 58 · 58 |
| sign-in | (no head: a `vz-start` with its own `h1`) | – · – | – · – |

At 400 px a head whose title block holds a state or sub-line puts its actions under it (a monitor's
actions, a dashboard's Panels/Text and Refresh), `space-3` below, which is why those heads are taller
at 400 px. The list pages have no actions in their head any more: their filters are a row under it.

## What changed

Design system (`src/components.css`, then `tools/build.mjs`; no new token, no new component class
beyond the `vz-filters` modifier of `vz-controls`):

- **PageHeader**: `.vz-page-head :is(.vz-page-state, .vz-page-sub):empty:not([data-waiting])` is not
  drawn; `[data-waiting]` keeps one line (`min-height: 1lh`); `[data-lines="2"]` keeps two. Below
  640 px a title block holding a state or sub-line takes the head's whole width, so the actions go
  under it. Replaces the first round's "every line `min-height: 1lh`, `:empty` not drawn".
- **Controls**: `vz-controls vz-filters`, a list page's row of filters under the head: aligned to the
  bottom, a labelled control tall at either pointer (label line + `space-1` + `control-md`, or
  `control-touch` with a finger); a search field first in it takes what the row leaves, up to
  `overlay-min`, and a select in it is half `overlay-min` wide whatever its options, so the row is one
  row down to 320 px (second review). `vz-controls[data-waiting]`: a row whose controls are not known
  yet, a control tall and empty (second review, N1).
- **Nav**: below 640 px two rows of the bar's height instead of a scrolling strip: the sections on the
  first, the name, the tenant and Settings on the second (second review, N5; the first round wrapped
  where items fell).
- Docs: `project/components/PageHeader/README.md` (lines that wait; list pages; the narrow wrap),
  `PageHeader/preview.html` (a list head with its filters row; a waiting head), `Controls/README.md`,
  `Nav/README.md`, `project/README.md` (Layout; the scrolling strips; the coarse pointer).

App:

- `src/monitors/MonitorsListPage.tsx`: the sub-line waits while the list is first asked for, keeps two
  lines, and is not rendered in a first run or an error; it is two short sentences, the count and how
  fresh (second review, N2); the "Show" filter is a labelled field in a filters row under the head
  (its accessible name was "Which monitors"); the count is said once (N4).
- `src/dashboards/DashboardsListPage.tsx`: a count-and-freshness sub-line as on Monitors, two short
  sentences (N3); the caption says "By name." unless a filter narrows the list (N4); the filters row
  is `vz-filters`; the Tag select is drawn in every state but the first run, disabled until there
  are tags.
- `src/monitors/MonitorPage.tsx`, `src/dashboards/DashboardsPage.tsx`: "Monitor" / "Dashboard" as the
  title while loading; waiting lines marked `data-waiting`; the sub-line or intent keeps two lines;
  the monitor's row of actions reserved empty while it loads (second review, N1; the first round drew
  Refresh there).
- Tests: `e2e/spacing.cjs` (new checks `[steady]`, `[nav]`, the list pairs in `[same]`, the explicit
  `[lines]`, and 400 px with a coarse pointer for the list, monitor and dashboard states; second
  review: `[taps]`, the space from the head's last words to the filters in `[same]`, the sections' row
  in `[nav]`, and 360 and 320 px with a coarse pointer), `e2e/mutants-spacing.cjs` (24 mutants and a
  control), `e2e/spacing-shots.cjs` (a dashboard loading from a direct load; loading and populated
  lists and pages opened by address in the composed set; 360 and 320 px with a finger; a page opened
  by address after a history push, not a reload, so touch emulation holds), `e2e/monitors.cjs` and
  `e2e/dashboards.cjs` (the new sub-lines and captions).
- Docs: `app/README.md` ("Page spacing"), `design/DECISIONS.md` D92 (extended, not renumbered).

**Presence test.** The Dashboards sub-line answers "how many, and how fresh", which every page states
(PageHeader) and which Monitors already said; the table caption says how the rows are sorted, and how
many match only when a filter narrows them, so each list says its count once (N4). The Monitors
sub-line dropped the per-state counts: the table says each monitor's state, and the "Needs attention"
caption how many need it.
The reserved lines of a page opened by address answer nothing yet, but say where the answer will
stand; the title "Monitor" or "Dashboard" says what is loading. The Tag select, disabled while there
is nothing to choose, says the list can be narrowed by tag. **Reading order** on a list page: title,
count and freshness, filters, the list.

## Checks and tests

Every row was run again on the final tree after the second review; the results below are that run's.

| What | Command | Result |
|---|---|---|
| Token check | `node design-system/tools/check.mjs design-system/src/components.css design-system/project/components/{Nav,PageHeader}/preview.html app/src/monitors/{MonitorPage,MonitorsListPage}.tsx app/src/dashboards/{DashboardsPage,DashboardsListPage}.tsx` | contrast and structure 873/873, rendered audit of 30 previews 0 failures, literal values 0 in 7 files |
| App token check | `cd app && npm run check:tokens` | 759/759, literal values 0 in 100 files |
| Rendered audit (system) | `node tools/audit.mjs dist/preview/Nav.html dist/preview/PageHeader.html dist/preview/Controls.html dist/reference.html dist/fixture/index.html` (14 configurations, 320 to 1500 px, coarse, 200%) | 0 findings on the previews and the reference; 1 on the fixture (`font`: it does not preload the sans face), in a file this change does not touch |
| Design system tests | `cd design-system && npm test` | 199 tests, 139 pass, 0 fail (60 skipped: the slow mutants, `VIZ_SLOW=1`, not run) |
| App unit tests | `cd app && npx vitest run --maxWorkers=2 --fsModuleCachePath <fresh dir>` | 33 files, 297 tests pass |
| Typecheck | `cd app && npx tsc --noEmit` | passes |
| End-to-end suites | `app.cjs`, `errors.cjs`, `dashboards.cjs`, `monitors.cjs`, `keys.cjs`, `prod.cjs` (ports 19200/19201, 19250) | 159/159, 14/14, 129/129, 88/88, 135/135, 23/23. `keys.cjs` failed one check on its first run ("then Delete deletes it … and the page says so", 134/135) and passed 135/135 on two reruns; this change does not touch the keys page, so it is reported as a flake, not fixed |
| The layout rule, as rendered | `cd app && npm run build && node e2e/spacing.cjs` | all passed, 97 page states (23 at 1440 and 400 px, 17 also at 400, 360 and 320 px with a finger) and 16 loads read before and after their data arrives; on main: **175 failures** (25 `[lines]`, 74 `[nav]`, 45 `[same]`, 15 `[steady]`, 16 `[taps]`: main marks no line as waiting, so `[taps]` cannot tell its loading state) |
| Its mutants | `VIZ_MUTANT_DIR=<scratch> node e2e/mutants-spacing.cjs` | 22 of 24 mutants killed and the control passes; 2 survive (M2, M17, below) |

`e2e/spacing.cjs` checks, for every page and state: **gutter** (content, title and every region at
`space-6`, `space-4` below 640 px, both sides; nothing scrolls sideways); **regions** (`space-6`
apart); **lines** (the title has words; a state or sub-line has words or is marked waiting, and is as
many lines tall as it reserves, or not drawn); **nav** (every top-bar item whole in the window, the
bar not scrolling, links 44 px with a finger, the four sections on one row and, below 640 px, the tenant
and Settings on another); **taps** (on four loads, no control's box while loading lies on a
*different* control's box once loaded); **steady** (both lists: same regions at the same heights
loading and loaded; a monitor and a dashboard by address: nothing moves at 1440 px, and on phones
only what a sentence takes beyond its two reserved lines, plus, at 320 px only, a monitor's actions
taking a second row); **same** (the title at one height on every page; the two lists' first run,
nothing matched, error, waiting and populated with the same regions at the same heights, and the
same space from the head's last words to the filters; a monitor's and a dashboard's "cannot be read"
at the same height).

### Mutants

Each applied to a fresh copy of `app/` and `design-system/` outside the tree, built there and
measured by the copy's `e2e/spacing.cjs`.

| Id | Mutant | Result | Caught by |
|---|---|---|---|
| M0 | control: a comment changed | passes, as expected | – |
| M1 | the Monitors list writes a space into its sub-line when it has nothing to say (the bug the owner saw) | killed, 12 failures | **lines** **same** |
| M2 | an empty head line that is not marked waiting is drawn (the :empty:not([data-waiting]) rule removed) | **survived** (again in the second round) | no page renders an empty line that is not marked waiting, so the rule that hides one is a safety net the visited pages never reach (a space written into a line, M1, is caught by **lines** without it) |
| M3 | a head line waiting for its words collapses (the [data-waiting] min-height rule removed) | killed, 6 failures | **lines** **steady** |
| M4 | the narrow gutter keeps space-6 at the sides | killed, 39 failures | **gutter** |
| M5 | one page writes a margin of its own above a region | killed, 30 failures | **regions** **same** |
| M6 | regions space-8 apart instead of space-6, on every page alike | killed, 60 failures | **regions** |
| M7 | review M1: the Monitors list draws no sub-line while it loads (as before the review) | killed, 6 failures | **same** **steady** |
| M8 | review M1/m1: data-lines="2" reserves nothing beyond one line | killed, 33 failures | **lines** **same** **steady** |
| M9 | review m1/n1: a monitor opened by address has a blank title while it loads (a no-break space) | killed, 3 failures | **lines** |
| M10 | review m1: the monitor page reserves no row for its actions while it loads (re-run in the second round on the empty row) | killed, 4 failures | **steady** |
| M11 | review m1: below breakpoint-narrow a head with a sub-line lets its actions sit beside it (the narrow head rule removed) | killed, 2 failures | **steady** |
| M12 | review m1: a dashboard opened by address keeps one line for its intent while it loads | killed, 1 failure | **steady** |
| M13 | review m2: the Tag select is drawn only once there are tags to choose from | killed, 2 failures (survived the first round's checks) | **taps** (second round: Search, drawn alone while loading, lies under Tag once it appears; the first of the two at 360 px) |
| M14 | review m2/m3: the search field keeps its own width (size 28), so Search and Tag take two rows at 400 px (re-run in the second round on the new search rule) | killed, 16 failures | **same** |
| M15 | review m3: the Monitors list hides its filters in an error (the Dashboards list keeps them) | killed, 3 failures | **same** |
| M16 | review m3: the Dashboards list has no count and freshness line | killed, 9 failures | **same** **steady** |
| M17 | review m3: the filters row reserves no height of its own (its min-height removed) | **survived** (again in the second round) | at the fine pointer both lists' filters are labelled controls of one height, so the row's own minimum is not what holds them equal there; with a finger it is (M19) |
| M18 | the top bar scrolls at 400 px again (its wrap below breakpoint-narrow removed; from the demo stage) | killed, 39 failures | **nav** |
| M19 | review m3: with a finger the filters row reserves no control-touch height of its own (its coarse min-height removed) | killed, 4 failures | **same** |
| M20 | second review N1: while a monitor loads its row of actions holds Refresh (as in the first round) | killed, 2 failures | **taps** |
| M21 | second review N2: the Monitors count line is longer than 320 px holds ("7 monitors in this tenant, of which 2 firing.") | killed, 1 failure | **same** (at 320 px with a finger) |
| M22 | second review N3: the Dashboards sub-line is one line ("4 dashboards. Read just now."), its second reserved line empty | killed, 15 failures | **same** |
| M23 | second review N5: below 640 px the top bar keeps the order of its markup (the name, the sections, the tenant and Settings wrap where they fall) | killed, 17 failures | **nav** |
| M24 | second review, at 320 px: a select in a filters row is as wide as its longest option | killed, 1 failure | **taps** (Search, drawn while loading, lies under Tag once the options arrive) |

22 of 24 mutants killed and the control passes; 2 survive (M2, M17, above). M0 to M18 ran in one pass; `[steady]` was tightened while it ran (at
1440 px a page opened by address may not move at all: M12 had survived the looser check, which only
allowed growth beyond a line's reservation), so M0, M12 and M13 were run again on the final check, and
M19 was added after M17 survived. After the second review, M20 to M24 were added and run with M0, M10
and M14 (re-aimed at the new markup and CSS): 8 of 8 as expected. The three survivors were then run
again on the final checks with the control: M13 is now killed by `[taps]`; M2 and M17 survive, for the
reasons in their rows. A tighter check can only add failures, so the earlier kills stand. Each run of
a mutant took about 5 minutes.

## Speed

Nothing here changes an input path or a handler (the filters call the same functions from another
place), so input response, view change and first result paint were not measured. The budget the
change moves is layout shift: the four loads it changes, before (main) and after alternating run by
run, 10 runs each, CPU 4x, every entry counted, each answer held 600 ms so the waiting line shows
(`layout-shift.cjs`, `layout-shift.json`; **measured here**, the app on the mock; 4 cores, load
median 1.2 to 1.4, at most 2.7; layout shift is judged at any load). Re-run for the second review
with a third layout, 320 x 800 with touch, where a monitor's head grows 98 px:

| Layout | Load | Main p75 / worst | After p75 / worst | Budget |
|---|---|---|---|---|
| Desktop 1440 x 900, mouse | the Monitors list | 0.0017 / 0.0017 | **0 / 0** | 0.05 |
| Desktop | the Dashboards list | 0 / 0 | 0 / 0 | 0.05 |
| Desktop | a monitor by address | 0.0055 / 0.0055 | 0.0055 / 0.0055 | 0.05 |
| Desktop | a dashboard by address | 0.0017 / 0.0017 | 0.0016 / 0.0016 | 0.05 |
| Phone 400 x 800, touch | the Monitors list | 0.0068 / 0.0068 | **0 / 0.0002** | 0.05 |
| Phone | the Dashboards list | 0.0106 / 0.0106 | **0 / 0** | 0.05 |
| Phone | a monitor by address | 0 / 0 | 0 / 0 | 0.05 |
| Phone | a dashboard by address | 0.0021 / 0.0021 | **0.0008 / 0.0008** | 0.05 |
| Phone 320 x 800, touch | the Monitors list | 0.0098 / 0.0098 | **0.0002 / 0.0002** | 0.05 |
| Phone 320 | the Dashboards list | 0.0104 / 0.0104 | **0 / 0** | 0.05 |
| Phone 320 | a monitor by address | 0 / 0 | 0 / 0 | 0.05 |
| Phone 320 | a dashboard by address | 0.0028 / 0.0028 | **0.0012 / 0.0012** | 0.05 |

The browser scores only content that was drawn and moved, so the 20 px a three-line sentence adds on
phones, and the 98 px a monitor's head grows at 320 px, score 0: under the head only the waiting
line is drawn, and it is replaced, not moved. The Monitors list's 0.0002 (one run in ten at 400 px,
p75 at 320 px) was not traced to an element; it is not the head, the filters or the list's start,
which `[steady]` holds at 0 px at both widths, and it is a 250th of the budget. The positions themselves are what `spacing.cjs`
holds (Response to the second review).

## Images

Light and dark, the same mock, data and steps for both builds (`app/e2e/spacing-shots.cjs`; each
image is the window, 1440 x 900, or 1000 px tall at the narrow widths):

- `compare/spacing-<state>-<width>-<theme>.png` (152): before (main) and after side by side, all 23
  states at 1440 and 400 px, and 15 of them at 360 and 320 px with a finger (`-360-coarse`,
  `-320-coarse`: both lists in every state, a monitor and a dashboard loading and loaded, Help).
  Changed: every list state (sub-line, filters row), `monitor-loading` and `dashboard-loading`, and
  below 640 px every page (the top bar on two rows).
- `compose/spacing-<name>-<1500|400-coarse|360-coarse>-<theme>.png` (108), this branch only: full
  screens (Explore, a dashboard, a monitor, both lists), a dialog (the command palette over the Monitors
  list), empty, first-run, error and loading states of both lists, a monitor and a dashboard loading by
  address, a long table (36 series), sign-in. A page opened by address is reached by a history push
  from Help, not a reload, because a reload drops Playwright's touch emulation. At 400 and 360 px coarse
  with hit areas measured: no sideways scroll; in the palette the hit-area pass reports "Sign out"
  20 px tall and four commands below its list's scroll covered at their centre. Both are the palette,
  which this change does not touch, and read the same on main (the 20 px is the label inside a 44 px
  `menuitem`); they show now because the touch emulation is kept.

## Found and not changed

- **A dashboard's facts line** ("Revision 14, changed … 12 panels, all answered") is a region of its
  own, 24 px under the head, where a monitor's equivalent is its head's sub-line.
- **At 400, 360 and 320 px a monitor's sub-line and a dashboard's intent take three lines** where two
  are kept, so what is under the head moves 20 px when they arrive (m1, accepted in D92: reserving
  three would leave an empty line under every two-line sentence at 1440 px).
- **Sign-in has no page head**: its `h1` is FirstRun's section title, at the gutter.
- **No guard in the design system's own audit** for head lines or the list layout; the guard is the
  app's `e2e/spacing.cjs`. The flow screens (`flows/`) were not audited.
- **At 320 px a monitor opened by address** moves what is under its head 98 px when it arrives (its
  state line and its actions also take a second row; D92). The layout shift it scores is in Speed.
- **The palette's hit-area findings** at 400 and 360 px coarse (Images), as on main.
- **The top bar's items move 2 to 4 px sideways between pages** because the current section is bold and
  wider (second review, N5, a nit; so on main too).
- The reference has not been republished.
