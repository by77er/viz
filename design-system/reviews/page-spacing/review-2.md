# Design review: page-spacing, second round

Reviewer: the same independent reviewer as round 1. I did not open the folder's README.md, PR.md, review.md, measurements, D92 or the commit-message rationale.

Inputs:
- The diff: `git diff origin/main -- design-system/src app/src` (5 files).
- The regenerated `compare/` and `compose/` images.
- The design system.
- The running view: `app/dist` served by vite preview on port 19400 against the mock on 19402. Both are stopped.
- I first confirmed that `dist` matches the current sources. A scratch rebuild produced byte-identical CSS and the same set of files.

What I measured, with Playwright:
- 19 page states at 1440 px (fine pointer) and at 400, 360 and 320 px (coarse pointer, touch), in the light theme.
- The dark theme at 400, 360 and 320 px for the Monitors pages and the Dashboards list, plus the dark compare images at 1440 and 400 px.
- Every loading state again after its data arrived, with a layout-shift observer.
- Token check (`check.mjs --no-render`) on the 5 changed files: 0 literal values; 759/759 contrast and structure checks pass.

## Verdict: approve with changes

There are no blockers and two majors (N1, N2). Each has a small, concrete fix. Once both are in, no third review is needed, as long as the images are regenerated with 360 px added.

## Round-1 findings

| Round 1 | Status | Evidence (running view, light and dark) |
|---|---|---|
| M1: the Monitors filter and list jump down when the data arrives | **Resolved at 1440 and 400; not at 360 or 320** (see N2) | Filter row top while loading and after: 244 → 244 px at 1440, 317 → 317 px at 400. At 360 and 320 it goes 317 → 337 px. |
| m1: blank, too-short head while a monitor or dashboard loads | **Resolved** | The title reads "Monitor" or "Dashboard" while loading, and the sub-line keeps two lines. The 20 px residual is judged below. A new hazard came with the added Refresh button (N1). |
| m2: the Dashboards Tag select appears late and pushes the page down | **Resolved** | Tag is drawn, disabled, from the first frame. Filter row: 317 → 317 px at 400; at 320, 317–465 px in both loading and loaded. |
| m3: the two lists are built differently | **Resolved** | Both lists now have a sub-line and a labelled filter row under the head. Matching states start at the same height on both lists at 1440, 400 and 360 px (except when the Monitors sub-line wraps to 3 lines at 360, N2). First run: 200 px at 1440, 273 px at 400. Error: filters at 200 px at 1440, 273 px at 400. Empty and loaded: filters at 244 px at 1440, 317 px at 400. At 320 the Dashboards row stacks Search over Tag (148 px against 64 px), which is expected for two fields against one. |
| n1: whether a head line takes room depends on an invisible difference | **Resolved** | `data-waiting` and `data-lines="2"` now state the intent in the markup, and `:empty` collapses only lines that are not marked as waiting. |

## New findings

### N1 (major): While a monitor loads on a phone, Refresh sits where Acknowledge lands
- **Rubric:**
  - States (loading, busy).
  - The design system's controls rule: toned buttons are kept apart "so a slip never reaches a destructive or cautionary action". This is the same hazard arriving in time instead of in space.
  - Touch (no overlap) applies across the moment the data arrives.
- **Evidence:**
  - `compare/spacing-monitor-loading-400-light.png` and `compose/spacing-loading-monitor-400-coarse-*`.
  - Running view, monitor opened by address, 400 px coarse:
    - While loading, Refresh is at y 339–371, x 16–91.
    - When the monitor arrives, the green Acknowledge button appears at y 359–391, x 16–134, and Refresh moves to x 233.
  - At 320 px: Refresh is at y 339–371 while loading, then Acknowledge at y 385–417 and Refresh on a third row at y 437–469.
  - A tap meant for Refresh as the data lands acknowledges the alert, an action other people see.
  - At 1440 there is no problem: Refresh stays at x 1341–1416 throughout.
- **Fix:**
  - While loading, draw the action row the monitor will have, with its buttons in their final places and disabled (Acknowledge, Silence…, Refresh), so nothing new appears under a finger.
  - Or keep only Refresh, but in its final place (last in the row). Then nothing toned takes a place a person was about to press.
  - Re-image the monitor loading state at 400 px.

### N2 (major): M1 comes back at 360 and 320 px. The Monitors sub-line wraps to 3 lines, and the filter and list move down 20 px
- **Rubric:**
  - System: the PageHeader rule "keeps its final shape", and Layout's "every region reserves its final size before its data arrives".
  - Consistency between the two lists.
- **Evidence:**
  - Running view, Monitors list, loading then loaded: the filter row moves from 317 to 337 px at 360 and at 320, light and dark.
  - Loaded at 360, the Monitors filters are at 337 px and the Dashboards filters at 317 px. Both lists start at the same place at 400 but not at 360, one of the most common phone widths.
  - CLS stays at 0.0024, so the budget is met. The control still moves.
  - Not imaged: the image set stops at 400 px.
- **Fix (either):**
  - Shorten the sub-line so it fits two lines down to 320 px. For example: "7 monitors, 5 need attention. Evaluated 9 s ago." The per-state counts already appear in the caption and the table.
  - Or reserve 3 lines below `breakpoint-narrow`.
  - Add 360 px to the `e2e/spacing.cjs` widths and to the images.

### N3 (minor): The reserved second line leaves an empty gap under a one-line sub-line
- **Rubric:** Detail (spacing symmetry; method.md: "Empty space is the same on both sides of a boundary unless the difference means something").
- **Evidence:**
  - `compare/spacing-dashboards-1440-light.png`, `compare/spacing-dashboards-empty-400-dark.png` and `compare/spacing-monitors-empty-1440-light.png` (after side).
  - The text ends 45 px above the filter row (Dashboards: text bottom 199 px, filters 244 px at 1440). The page's rhythm is 24 px, and the loaded Monitors list has 25 px (text bottom 219 px).
  - So the two lists look "slightly different" again in the gap under the head, which is the kind of difference the owner reported.
- **Fix:**
  - Make each list's sub-line fill its two lines.
  - Or reserve two lines only while the line is waiting (`data-waiting`), and let a loaded one-line sub-line collapse to one line. That costs a one-time 20 px shift only when the count shrinks to one line, which is rare.
  - Or align the reserved space to the bottom, so the empty line sits between the title and the sub-line rather than above the filters. That keeps the rows fixed and the gap to the filters at 24 px.

### N4 (minor): Dashboards states its count up to three times
- **Rubric:** Purpose (presence test, question 2). Minor, because the sub-line still has an answer of its own: how fresh the list is.
- **Evidence:**
  - `compare/spacing-dashboards-1440-light.png`: the sub-line says "4 dashboards. Read just now." and the caption says "4 dashboards, by name."
  - `compare/spacing-dashboards-empty-400-dark.png`: the empty-state text also says "There are 4 dashboards in all."
- **Fix:** Keep the count in the sub-line, and make the caption "By name." when it is not filtered (keep "2 of 4 dashboards, by name" when filtered). Or make the sub-line "Read just now." only.

### N5 (minor): The top bar's wrap at 400, 360 and 320 px reads as navigation, but it costs a row and splits the main links at 320
- **Rubric:** Narrow and zoom (passes: no sideways scroll, every item whole, rows 48 px so every hit area is at least 44 px); Hierarchy; Detail.
- **Evidence:**
  - `compare/spacing-*-400-*` (after side) and the running view, light and dark.
  - The current page is clear in both themes: bold weight and full ink.
  - The bar wraps at the same point on every page at each width (measured on all 19 states), so nothing changes rows between pages. Items move 2–4 px sideways between pages because the current item is bold and wider. That is a nit, and it was already so on main.
  - Costs:
    - The bar is 97 px tall instead of 48 px. At 400 and 360 the second row holds only "viz-mock" and "Settings" at the right, so about 6% of an 800 px screen is an almost empty row.
    - At 320 "Help" drops to the start of row 2, away from the other main links, so it reads as part of the account group.
- **Fix (in order of preference):**
  1. Below `breakpoint-narrow`, keep the main links on row 1 and put the tenant and Settings behind one control-touch "Account" or tenant button (a `vz-menu`). The bar then stays one row.
  2. Or keep the wrap but force the account group onto its own row (`flex-basis: 100%` on `vz-nav-end` below narrow), so the main links never split.
- Fine to do as a follow-up. It does not block.

## The accepted residual: content moves 20 px at 400 px when a monitor or dashboard opened by address loads

- **Dashboard: acceptable.**
  - The head grows from 337 to 357 px at 400, 360 and 320 px because the intent wraps to 3 lines.
  - Panels, Text and Refresh move 20 px, but they are the same buttons.
  - CLS is 0.0008 to 0.0013, and the only thing below the head is the waiting line, which is replaced.
  - I would accept it as recorded.
- **Monitor: acceptable at 400 px only once N1 is fixed.**
  - At 400 and 360 the head grows from 371 to 391 px (20 px). The cost is not the shift but what appears in the moved row (N1).
  - At 320 the residual is not 20 px but 98 px (head 371 → 469): the state line wraps to two lines and the action row to two rows.
  - Record the 320 px figure next to the 400 px one. With N1's fix (the action row drawn in its final form), most of that becomes the state line's single wrap.

## Not checked
- Speed budgets, 200% zoom, the greyscale reading order, and `tools/audit.mjs`'s reload-while-scrolled pass.
- 360 and 320 px are not in the image set; my judgement there comes from the running view.
- I did not re-check the dialog and long-table compositions beyond the compose images.
