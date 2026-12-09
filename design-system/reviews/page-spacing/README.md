# Page spacing (2026-12-09)

The owner: "Make sure the element spacing is consistent across all pages. I noticed the empty
monitor and dashboards pages are slightly different."

**Who is looking, and what are they trying to do.** Someone moving between the app's pages (often
an on-call engineer going from Monitors to Dashboards and back) reads each page from its title
down; the title and the first thing under it should stand in the same place on every page and in
every state, so a difference in position means a difference in content, never an accident.

Not yet reviewed. The reviewer gets `compare/`, `compose/`, the running view and the system.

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
head. Changed values in bold. Every page with a head has its title 94 px under the navigation at
1440 px and 118 px at 400 px (under the mock's banner), before and after; regions are `space-6`
(24 px) apart on every page; sections inside Help, Settings and a monitor are `space-8` (32 px) apart
(Section); Explore's and a dashboard's controls are a `vz-stack`, `space-4` (16 px) apart. No page
scrolls sideways.

| Page and state | Regions under the head | Gutter L/R (1440 · 400) | Head height, before → after (1440 · 400) | Title → first region, before → after (1440 · 400) | Region gaps |
|---|---|---|---|---|---|
| explore-start | vz-stack, vz-start | 24/24 · 16/16 | 34 · 34 | 58 · 58 | 24 |
| explore | vz-stack, vz-panel | 24/24 · 16/16 | 34 · 34 | 58 · 58 | 24 |
| explore-empty | vz-stack, vz-panel | 24/24 · 16/16 | 34 · 34 | 58 · 58 | 24 |
| explore-error | vz-stack, vz-panel | 24/24 · 16/16 | 34 · 34 | 58 · 58 | 24 |
| dashboards | vz-controls, vz-panel-body | 24/24 · 16/16 | 34 · 34 | 58 · 58 | 24 |
| dashboards-empty | vz-controls, vz-panel-body | 24/24 · 16/16 | 34 · 34 | 58 · 58 | 24 |
| dashboards-first-run | vz-panel-body | 24/24 · 16/16 | 34 · 34 | 58 · 58 | 24 |
| dashboards-error | vz-controls, vz-panel-body | 24/24 · 16/16 | 34 · 34 | 58 · 58 | 24 |
| dashboards-loading | vz-controls, vz-panel-body | 24/24 · 16/16 | 34 · 34 | 58 · 58 | 24 |
| dashboard | vz-secondary, vz-stack, vz-dashboard | 24/24 · 16/16 | 78 · 142 | 102 · 166 | 24 |
| dashboard-loading | vz-panel-body | 24/24 · 16/16 | 58 · 102 | 82 · 126 | 24 |
| dashboard-missing | vz-empty | 24/24 · 16/16 | 34 · 34 | 58 · 58 | 24 |
| monitors (all) | vz-panel-body | 24/24 · 16/16 | 78 · 122 | 102 · 146 | 24 |
| monitors (needs attention) | vz-panel-body | 24/24 · 16/16 | 78 · 122 | 102 · 146 | 24 |
| monitors-empty | vz-panel-body | 24/24 · 16/16 | 58 · 102 | 82 · 126 | 24 |
| monitors-first-run | vz-panel-body | 24/24 · 16/16 | 38 → **34** · 38 → **34** | 62 → **58** · 62 → **58** | 24 |
| monitors-error | vz-panel-body | 24/24 · 16/16 | 38 → **34** · 82 → **78** | 62 → **58** · 106 → **102** | 24 |
| monitors-loading | vz-panel-body | 24/24 · 16/16 | 38 → **34** · 82 → **78** | 62 → **58** · 106 → **102** | 24 |
| monitor | vz-split, vz-sections | 24/24 · 16/16 | 112 · 176 | 136 · 200 | 24 |
| monitor-loading (opened by its address) | vz-panel-body | 24/24 · 16/16 | 8 → **92** · 8 → **92** | 32 → **116** · 32 → **116** | 24 |
| monitor-missing | vz-empty | 24/24 · 16/16 | 34 · 34 | 58 · 58 | 24 |
| settings | vz-sections | 24/24 · 16/16 | 34 · 34 | 58 · 58 | 24 |
| help | vz-sections | 24/24 · 16/16 | 34 · 34 | 58 · 58 | 24 |
| sign-in | (no head: a `vz-start` with its own `h1`) | 24/24 · 16/16 | – | – | – |

At 400 px a page head with actions (Monitors' filter, a dashboard's Panels/Text and Refresh, a
monitor's actions) drops them under the title, `space-3` below, as PageHeader's wrap rule says; that
is why those heads are taller at 400 px.

## What changed

- **`src/components.css`, PageHeader**: every line of `vz-page-head` (title, state line, sub-line) is
  at least one line tall (`min-height: 1lh`), and a state line or sub-line with no text at all is not
  drawn (`:empty { display: none }`), its margin included. A line waiting for its words keeps its
  place; a line with nothing to say takes none. No new token and no new component: the rule uses
  `1lh`, which the literal lint allows.
- **`app/src/monitors/MonitorsListPage.tsx`**: the sub-line is left empty (no children) when there is
  nothing to say, instead of holding a space. The one change in the app's source. The monitor page
  is fixed by the rule alone (its waiting lines hold a space, which now keeps a line each).
- Docs: `project/components/PageHeader/README.md`, `project/README.md` (Layout), `app/README.md`
  ("Page spacing"), `design/DECISIONS.md` D92.
- Tests: `app/e2e/spacing.cjs` (in `npm run e2e`), `app/e2e/mutants-spacing.cjs`; images:
  `app/e2e/spacing-shots.cjs`.

Behaviour and words are unchanged. What a person sees changes only in the three Monitors list states
(the first region 4 px higher) and while a monitor opened by its address loads (its head keeps the
height of a title, a state line and a sub-line).

**Presence test** for what changed: the Monitors list's empty sub-line answered no question and took
4 px; it is gone. The reserved lines of a loading monitor answer nothing yet, but say where the
answer will stand: without them everything under the head moves 84 px further when the monitor arrives.
**Reading order** on a list page, unchanged: the title, then the first region (the first run, the
error or the table's caption), then its words.

## Checks and tests

| What | Command | Result |
|---|---|---|
| Token check | `node design-system/tools/check.mjs design-system/src/components.css app/src/monitors/MonitorsListPage.tsx app/src/app.css` | contrast and structure 873/873, rendered audit of 30 previews 0 failures, literal values 0 |
| App token check | `cd app && npm run check:tokens` | 759/759, literal values 0 in 100 files |
| Design system tests | `cd design-system && npm test` | 199 tests, 139 pass, 0 fail (the rest are the slow mutants, `VIZ_SLOW=1`, not run) |
| App unit tests | `cd app && npx vitest run --maxWorkers=2 --fsModuleCachePath <dir>` | 33 files, 297 tests pass |
| Typecheck | `cd app && npx tsc --noEmit` | passes |
| The layout rule, as rendered | `cd app && npm run build && node e2e/spacing.cjs` | all passed, 46 page states (23 x 2 widths); on the build before: **11 failures** |
| Its mutants | `VIZ_MUTANT_DIR=<scratch> node e2e/mutants-spacing.cjs` | 7 of 7 as expected (below) |

Not run: the other end-to-end scripts (`app.cjs`, `errors.cjs`, `dashboards.cjs`, `monitors.cjs`,
`keys.cjs`, `prod.cjs`), the design system's `tools/audit.mjs` and `tools/mutants.mjs`. Nothing they
cover changed except the head lines; `monitors.cjs` reads `monitors-sub`'s text only when the list
has monitors, which is unchanged.

`e2e/spacing.cjs` checks, for every page and state at 1440 and 400 px: **gutter** (content, title and
every region at `space-6`, `space-4` below 640 px, both sides; nothing scrolls sideways),
**regions** (`space-6` apart), **lines** (every head line drawn at least one line tall, or not at
all), **same** (the title at the same height on every page with a head; the two list pages' first
runs, Monitors' error and a dashboard's error under a one-line head, and a monitor's and a
dashboard's "cannot be read" errors at the same distance under the title).

### Mutants

Each applied to a fresh copy of `app/` and `design-system/` outside the tree, built there and
measured by the copy's `e2e/spacing.cjs`.

| Id | Mutant | Result | Caught by |
|---|---|---|---|
| M0 | control: a comment changed | passes, as expected | – |
| M1 | the Monitors list writes a space into its sub-line again (the bug the owner saw) | killed, 3 failures | **same**: first runs 82 against 58 px (the space now keeps a line) |
| M2 | the `:empty` rule removed | killed, 3 failures | **same**: 82 against 58 px |
| M3 | the `min-height: 1lh` rule removed | killed, 2 failures | **lines**: a loading monitor's title, state line and sub-line drawn 0 px |
| M4 | the narrow gutter keeps `space-6` at the sides | killed, 23 failures | **gutter** at 400 px |
| M5 | one page (Dashboards) writes a margin of its own above its region | killed, 12 failures | **regions** (gap 28), **same** |
| M6 | regions `space-8` apart on every page alike | killed, 44 failures | **regions** |

None survived. The test does not see a difference that is the same on every page (M6 is caught by
the token, not by a comparison), nor a page or state it does not visit.

## Speed

Nothing here touches interaction: no handler, no input path, no work on a press. The budget the
change can move is layout shift, so the two loads it changes were measured, before and after
alternating run by run, 10 runs each, CPU 4x, every layout-shift entry counted (`layout-shift.cjs`,
`layout-shift.json`; **measured here**, on the application with the mock, which answered its list or
monitor 600 ms late; 4 cores, load median 3.4 to 3.5 desktop, 1.4 to 1.5 phone, at most 4.9):

| Layout | Load | Before p75 / median / worst | After p75 / median / worst | Budget |
|---|---|---|---|---|
| Desktop 1440 x 900, mouse | the Monitors list | 0.0017 / 0.0017 / 0.0017 | 0.0018 / 0.0018 / 0.0018 | 0.05 |
| Desktop | a monitor by its address | 0.0054 / 0.0054 / 0.0054 | 0.0054 / 0.0054 / 0.0054 | 0.05 |
| Phone 400 x 800, touch | the Monitors list | 0.0068 / 0.0068 / 0.0070 | 0.0075 / 0.0075 / 0.0077 | 0.05 |
| Phone | a monitor by its address | 0 / 0 / 0 | 0 / 0 / 0 | 0.05 |

The list's shift grows a little: on its first load the sub-line now appears from nothing (24 px)
where before it grew from its margin (20 px). The monitor's shift does not change as scored, because
what moves is the waiting line, not content the browser scores; the head itself no longer grows by
104 px at 1440 px (84 px at 400) when the monitor arrives, 20 px (84 px) instead. The input, view
change and first-result rows were not measured: nothing on their path changed.

## Images

Light and dark, 1440 and 400 px, the same mock, data and steps for both builds
(`app/e2e/spacing-shots.cjs`; each image is the window, 1440 x 900 or 400 x 1000):

- `compare/spacing-<state>-<width>-<theme>.png`: before (main) and after side by side, for all 23
  states of the audit. The changed views are `monitors-first-run`, `monitors-error`,
  `monitors-loading` and `monitor-loading`; the rest are there to show nothing else moved and to
  compare pages with each other (`dashboards-first-run` beside `monitors-first-run`, and so on).
- `compose/spacing-<name>-1500-<theme>.png` and `-400-coarse-<theme>.png`, the build after only: full
  screens (Explore, a dashboard, a monitor), a dialog (the command palette over the Monitors list),
  empty, first-run and error states of both list pages, a long table (36 series), sign-in. The 400 px
  images have a coarse pointer, with hit areas measured: no sideways scroll, no hit area under 44 px;
  in the palette at 400 px four commands below the list's scroll ("Follow the system theme", "Use the
  dark theme", "Use the light theme", "Sign out") are reported covered at their centre, as they are
  on main (the palette is not changed here).

## Found and not changed

- **The Dashboards list's search is a row under the head; the Monitors list's filter is in the head.**
  Both follow the rule, but their "nothing matched" states start at different heights: 134 against
  82 px under the title at 1440 px, 198 against 126 at 400. It is a difference of structure (a
  labelled search field and tag select against a segmented control): moving the search into the head
  would align it to the title's last line and push the title down on that page only. Left for the
  reviewer and the owner.
- **A dashboard's facts line** ("Revision 14, changed … 12 panels, all answered") is a region of its
  own, 24 px under the head, where a monitor's equivalent ("Notified … Read 5 s ago") is its head's
  sub-line, 4 px under the title.
- **Sign-in has no page head**: its `h1` is FirstRun's section title, `heading` size, at the gutter.
- **A loading monitor now shows 92 px of reserved, empty head** above the waiting line (image
  `compare/spacing-monitor-loading-*`). It is where the name, state and sub-line will stand; a
  reviewer may prefer the dashboard page's way, which shows the name from the list when it has it.
- **No guard in the design system's own audit**: `tools/audit.mjs` does not check head lines; the
  guard is the app's `e2e/spacing.cjs`. The flow screens (`flows/`) were not audited.
- The reference has not been republished.
