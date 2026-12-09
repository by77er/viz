# Design review: page-spacing

Reviewer: independent; did not write the change and did not read the author's reasoning (README, PR.md,
measurements.json, D92, commit messages, the app README's "Page spacing" section were not opened).

Inputs: the code diff (`design-system/src/components.css`, `app/src/monitors/MonitorsListPage.tsx`), the
design system (`project/README.md`, `tokens.json`, `method.md`, `review.md`), the compare and compose
images, and the built app served against the mock (vite preview on 18990, mock on 18992, both stopped
afterwards). The running view was measured with Playwright at 1440 x 900 (fine pointer) and 400 x 800
(coarse pointer, touch), both themes, for 19 page states, and each loading state was measured again after
its data arrived, with a layout-shift observer.

## Verdict: approve with changes

No blockers. One major (M1), which has a small, concrete fix. Once that fix is in, no second review is needed.

What the change gets right (measured in the running view):
- The head-to-first-region gap is `space-6` (24 px) on every page and state I measured, at both widths and in both themes.
- The title is at the same height on every page: 142 px at 1440 and 166 px at 400.
- Monitors and Dashboards first-run states now start their first block at the same height (200 px at 1440, 224 px at 400). Before the change Monitors was 4 px lower (`compare/spacing-monitors-first-run-1440-light.png` against `spacing-dashboards-first-run-...`). This is the difference the owner reported, and it is fixed.
- No sideways scroll on any page. Both themes look the same apart from colour. `check.mjs --no-render` on the two changed files: 0 literal values; 759/759 contrast and structure checks pass. The CSS uses only `1lh` (a listed exception) and existing classes.

## Findings

### M1 (major): The Monitors list drops its sub-line while it loads, so the filter and the list jump down when the data arrives
- **Rubric:** System (the PageHeader rule this change writes into `project/README.md`: "A head line waiting for its words keeps its line"; and Layout: "every region reserves its final size before its data arrives"). Also Consistency between the two kinds of page.
- **Evidence:**
  - `compare/spacing-monitors-loading-1440-light.png` against `compare/spacing-monitors-1440-light.png`.
  - Running view, Monitors list, loading then loaded:
    - At 1440, the "Needs attention / Silenced / All" control moves from top 144 to 188 px, and the first region from 200 to 244 px (+44 px).
    - At 400 (coarse), the control moves from 212 to 256 px and the first region from 268 to 312 px (+44 px).
  - Per the diff, the sub-line is set to `null` in loading, error and first run alike, so `:empty` hides it during the first wait.
  - The detail pages do the opposite while they load: the dashboard and monitor heads keep their lines with `&nbsp;` or a space.
  - So the change applies its own rule to the detail pages and not to the list the owner named. On every load, the control under a person's finger moves 44 px.
  - CLS stays under budget (0.0004 at 1440, 0.0028 at 400) only because the waiting line is replaced rather than moved. The visible jump of a control is still there.
- **Fix:**
  - In `MonitorsListPage.tsx`, render a space (or `&nbsp;`) in the sub-line while the first request is in flight, as the detail pages do. Leave it `null` only for first run and error, where there is nothing to say.
  - Then the control and the list are at their final heights during loading, at both widths.
  - Re-image `spacing-monitors-loading-*`, and add a loading-to-loaded "control does not move" assertion to `app/e2e/spacing.cjs`.

### m1 (minor): The reserved head on a monitor or dashboard page while it loads is blank and still too short
- **Rubric:** Detail (spacing); States (loading).
- **Evidence:**
  - `compare/spacing-monitor-loading-1440-light.png` and `compare/spacing-monitor-loading-400-light.png`: the head went from 8 px to about 92 px of empty space, with an `h1` holding only a space.
  - Running view, monitor page loaded by its address:
    - The reserved head ends at 234 px (1440) and 258 px (400). The loaded head ends at 254 px and 342 px.
    - So everything still moves down 20 px at 1440 and 84 px at 400. At 400 the sub-line wraps to three lines and the Acknowledge, Silence and Refresh row is not reserved.
  - Dashboard page loaded by its address: the title is `&nbsp;` and the head grows from 268 to 308 px at 400.
  - The compare image `spacing-dashboard-loading-*` shows the title already filled in, so it does not show the blank-head case a direct load produces.
- **Fix:**
  - While loading, set the title to "Monitor" or "Dashboard", as the missing states already do, or to the name if the person arrived from the list. That gives the page a real heading.
  - Either reserve the head's real final shape (the sub-line's usual two lines, and the action row below `breakpoint-narrow`) or accept the shift and say so.
  - Re-image the dashboard loading state from a direct load.

### m2 (minor): The Dashboards list's controls row grows when it loads at 400 px
- **Rubric:** Detail (spacing); the Layout rule on reserved size.
- **Evidence:**
  - Running view, Dashboards list at 400 (coarse): in loading and error only "Search" is drawn (controls row 224 to 288 px).
  - When the list arrives, "Tag" is added on its own row (224 to 372 px), and the first region moves from 312 to 396 px (+84 px).
  - Also visible in `compare/spacing-dashboards-loading-400-light.png` against `compare/spacing-dashboards-400-light.png`, and in `spacing-dashboards-error-*`, where Tag is missing.
  - This is the same kind of jump as M1, on the other list.
- **Fix:** Draw the Tag select in every state, disabled with "Any tag" until the tags are known, so the row has its final size from the first frame.

### m3 (minor, follow-up): The two lists still differ in structure, which the owner may still see as "slightly different"
- **Rubric:** Consistency (within a flow); System (components before new arrangements).
- **Evidence:**
  - `compare/spacing-monitors-empty-1440-light.png` against `compare/spacing-dashboards-empty-1440-light.png`.
  - Monitors puts its filter in the head: right-aligned at 1440, under the sub-line at 400. Dashboards puts its filters in a `vz-controls` row below the head.
  - Monitors has a count-and-freshness sub-line. Dashboards has none, and its count is in the table caption.
  - So the "nothing matched" states start at 224 px (Monitors) and 276 px (Dashboards) at 1440, and the error states at 200 and 276 px.
  - The Monitors filter also changes height by state (144, 168 or 188 px at 1440), because the head's actions follow the sub-line.
  - The gaps follow the rules; the arrangement does not match. This predates the change, but the owner compared exactly these two pages.
- **Fix:**
  - Decide one place for a list page's filters (head actions or a `vz-controls` row), and use it on both lists.
  - Decide whether the Dashboards list gets a sub-line ("4 dashboards. Read 12 s ago."), since the PageHeader rule says the sub-line says how fresh the page is.
  - Record the decision, then re-image.

### n1 (nit): Whether a head line takes room depends on an invisible difference in the markup
- **Rubric:** System.
- **Evidence:** In the diff, `.vz-page-head :is(.vz-page-state, .vz-page-sub):empty { display: none }`, together with `min-height: 1lh`. A line that holds `' '` keeps its room; a line that holds nothing collapses. The difference cannot be seen in JSX review, and a future author swapping `' '` for `null` (or the reverse) changes the layout silently.
- **Fix:** Make the intent explicit with a modifier, for example `vz-page-sub` plus `data-waiting` to keep the line, and hide the line by not rendering it. Or document the `' '` versus empty convention in the PageHeader component's own notes and preview.

## Not checked
- I did not run the speed budgets, 200% zoom or the greyscale hierarchy pass. The change does not touch interaction cost.
- I did not run the scrolled-reload layout-shift audit (`tools/audit.mjs`). The CLS figures above are from plain loads at both widths: all under 0.006.
- Explore, Settings, Help and Sign-in: sampled from the images and measured for title height and the head gap only. All match.
