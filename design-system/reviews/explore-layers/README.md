# Explore: the suggestions' depth, and one layer scale (D96)

The owner asked to inspect Explore's suggestions and make sure their depth (z) is right. This
directory holds what was measured, the images before (`main`; since round 3, `main` at `60dc3ac`, which this branch has merged) and after, and the
composed set for the design review. It does not judge the change. The independent design review
(`review.md`) returned **approve with changes**; the third round below answers each finding.

## Response to review

The review is `review.md`, copied unchanged. Each finding, what was done, and the evidence. The
e2e results are from `app/e2e/layers.cjs` on this branch's build (**212 passed, 0 failed**) and on `main`'s
at `60dc3ac` (102 passed, 110 failed); the mutants are run on copies outside the tree.

| Finding | Response | Evidence |
|---|---|---|
| **M1** (major): the lint tooltip covers the well and its ring at 1440, and Run query at 400 coarse | **Fixed.** The error's tooltip is anchored on the well like the list (its view's `getCoords`), clear of the well's ring by `space-1`, starting at the well's left edge, and no wider than the well or the room. It opens above the well (below it when there is no room above). | e2e, both themes, both layouts: "Run query can still be pressed and the well is clear": 0 of 25 points of Run query's hit area (`control-touch` high with a coarse pointer) on the tooltip, the tooltip does not meet that hit area, nor the well plus its ring (1440: tooltip y 166–192, Run query 200–232; 400: tooltip y 221–265, x 16–281, Run query's hit area 273–317). "The error's tooltip lies over no control": no button, link, field or tab under it, with touch-sized hit areas. Mutants `error-on-line` (anchor removed) and `error-wide` (width cap removed) are caught; `error-wide` first survived, because a tooltip above or below the well never reaches Run query, which is level with the well, whatever its width. Uncapped, it reached Copy link above the well's right end at 400 px, so the e2e gained the "over no control" check, which catches it. Images: `compare/tooltip-lint-*`, `compose/error-explore-lint-*`. |
| **m1**: lists and tooltips meet the window edge at 400 px | **Fixed.** `tooltips({ tooltipSpace: tooltipRoom })`: the room is the visual viewport less the page gutter (`space-4` below `breakpoint-narrow`, `space-6` above), read from the tokens at run time. The list is no wider than that room. | e2e "stays inside the window less the page gutter", for the label-value list, the function list and its details, the error's tooltip, the flipped list, the short window and the keyboard case, at both widths. On `main`'s build it fails (the list ran to x = 400). Mutant `room-is-window` is caught. Images: `compare/list-value-*-400`, `list-function-*-400`, `list-bottom-*-400`. |
| **m2**: the details vanish when the list opens above and fills a phone's room | **Fixed.** Before CodeMirror measures, `fitToRoom` shortens the list when the larger side of the well cannot hold the list, `space-1` and at least two touch rows of details (or half that side, if less). `placeDetails` then puts the details past the list, or past the well, wherever they fit whole, else on the side with more room, scrolling. | e2e situation `cramped` (the window ends 30 px under the well, as the reviewer's case): the details are drawn, at least a line tall, inside the room, over no option and not over the query, at both widths and in both themes. Mutant `list-not-shortened` is caught (the details 6 px tall again). Images: `compare/list-cramped-*`, `list-keyboard-*`. |
| **m3**: no image of the list over a table's sticky column | **Answered both ways.** In the real layout the overlap cannot happen: the e2e measures the gap from the bottom of the function list and its details to the table's top, 167 px at 1440 x 900, 407 px at 720 x 450 (1440 at 200 % zoom), 481 px at 400 x 800. The table is off-screen below the list in the zoomed window, and the list follows the editor when the page scrolls, so the gap holds. The scripted case (the list moved over the sticky column and head) is now imaged. | `compare/list-over-sticky-*` (before: `main`'s list is clipped and does not show; after: the list over the sticky cells), and the INFO lines of `audit-after.log`. |
| **m4**: a phone's keyboard can hide the list | **Fixed, checked by emulation.** The room is `window.visualViewport` (offset, width, height) where it exists, and the tooltips are fitted and placed again on its `resize` and `scroll`. Playwright cannot open a real on-screen keyboard, so the e2e's `keyboard` situation installs a stub `visualViewport` before the page loads and shrinks it to 450 px, firing `resize`, as Chrome on Android does. | e2e at 400 coarse, both themes: the list (opened above the well, y 108–265) and the details (over it, y 62–104) inside the 450 px visual viewport less the gutter, and the details cover no option. Mutant `layout-viewport` (the room taken from the layout viewport) is caught. Image: `compare/list-keyboard-*-400`. **Not tested on a real phone.** |
| **n1**: the check accepts a layer that does not exist | **Fixed.** `lint.mjs` checks the name in `var(--layer-…)` against the layer tokens in `tokens.json`, in CSS and in script style objects. | Corpus mutants L7 (`z-index: var(--layer-popup)` in CSS) and L8 (`zIndex: 'var(--layer-popup)'` in a script) are caught: "layer-popup is not a layer token". Design-system `npm test`: 148 pass, 0 fail, 60 skipped. |
| Out of scope: "4 of 4 sWaiting for the query." on `progress-table` | **Fixed** (a one-line layout fix, not a layer). The design system starts the waiting line right of the value axis whenever a chart is in the panel body; in table view the chart is parked and draws no axis, so the table's caption showed through on the left. `app.css` starts the line at 0 when the chart is parked. | `compare/progress-table-*`: "Waiting for the query." alone. At 400 px the caption's second line still shows a sliver under the waiting strip, before and after: the strip's height, not a layer ("Not done here"). |
| Speed: not given the author's measurements | **Attached here** (and in "Speed" below). Measured again in round 3 on the final build, with the list's opening timed as well. | The table below. |

**Speed, round 3** (measured here, 23:31–23:35 UTC, on the build merged with `main` at `60dc3ac`, against that `main`; shared 4-core machine, Chromium headless shell,
4x CPU, 20 runs per build alternating, all 20 judged: load at or below the core count). Typing is
keydown to the end of the next frame, with the list open, over every key of every run. List open is
from the first key of `http_` to the end of the first frame in which the list shows an option
inside the window: it includes the 30 ms between typed keys, CodeMirror's typing delay and the fetch
from the local mock, so it is not a budget figure; it is the same path before and after.

| Layout | Build | Keys | Typing p75 | Median | Worst | Keys over 50 ms | List open, median | Worst |
|---|---|---|---|---|---|---|---|---|
| 1440 x 900, fine | `main` | 280 | 28.1 ms | 24.5 ms | 41.0 ms | 0 | 395 ms | 426 ms |
| 1440 x 900, fine | after | 280 | 28.9 ms | 25.5 ms | 49.1 ms | 0 | 396 ms | 424 ms |
| 400 x 800, coarse | `main` | 280 | 26.2 ms | 22.7 ms | 42.0 ms | 0 | 383 ms | 426 ms |
| 400 x 800, coarse | after | 280 | 27.3 ms | 23.1 ms | 42.3 ms | 0 | 383 ms | 413 ms |

The typing budget (at most 50 ms, `project/README.md`, "Presses, types") holds for every key of
every run in both builds (the worst, 49.1 ms after at 1440, is within it). The differences at p75
(0.8 and 1.1 ms) are within the spread between sessions: at 1440 each build's p75 moved by 1.4–1.7 ms
between the session before the merge and this one, an hour apart (`main` 26.7 then 28.1 ms, this
branch 27.2 then 28.9 ms). An earlier round-3 session, before the merge,
had one key of 280 over the budget after at 1440 (61 ms) and none before; rounds 1 and 2 had such keys
in both builds at the same rate. `main`'s list does the same work (it is
rendered and measured, then clipped), so the comparison isolates the placement, not the cost of a
visible list.

## How it was inspected

`app/e2e/layers.cjs` drives Explore on the mock with Playwright (Chromium headless shell, device
scale 1). It opens each overlay and samples a grid over its box: 6 x 6 points for the list, 4 x 4
for the details and the error tooltip, 5 x 5 for a menu. At each point it asks
`document.elementFromPoint` whether the overlay, or something inside it, is the topmost element. It
records what is under each point (`elementsFromPoint`), and walks the containing-block chain to
find every box that clips the overlay (`overflow` other than `visible`, paint containment). The
top layer and fixed positioning are taken into account. It also records how much of the box lies
outside the window, and the overlay's `z-index` and `position`.

Each situation runs in both themes, at 1440 x 900 with a fine pointer and at 400 x 800 with a
coarse pointer and touch. The same script runs on both builds:

```sh
VIZ_DIST=<main's dist> VIZ_JSON=before.json VIZ_SHOTS=<dir> node e2e/layers.cjs   # main (60dc3ac): 102 passed, 110 failed
VIZ_JSON=after.json VIZ_SHOTS=<dir> node e2e/layers.cjs                           # this branch: 212 passed, 0 failed
```

Ports: `VIZ_E2E_APP_PORT=18890 VIZ_E2E_MOCK_PORT=18892`, which keeps every port of the four
scripts within 18950–18959.

## Findings

Measured here (mock, Chromium), at both widths and in both themes unless the row says otherwise.
"Covered" means the topmost element at the sampled points was not the overlay.

| # | Situation | On `main` | After |
|---|---|---|---|
| 1 | Metric names (`http_req`), a chart below | **Cut off.** 36/36 points covered by the range presets (`15 min`), the From field and `vz-stack`. Clipped by `.query-well` (`overflow: hidden`): 128 px of the list's 136 cut. z 500, `absolute`, inside `.cm-editor`. | Whole, on top. z 20 (`layer-popover`), `fixed`, in `body`. |
| 2 | Label names (`http_requests_total{`) | **Cut off**, the same way (160 px cut) | Whole, on top |
| 3 | Label values (`service="`) | **Cut off.** At 400 px CodeMirror had also moved the list to y = −9765, which is how it hides a tooltip whose anchor it judges to be out of view. | Whole, on top |
| 4 | Functions (`rat`) | **Cut off** (248 px cut); covered by the From field, the panel and the page | Whole, on top |
| 5 | The selected function's details | **Cut off twice**: by the tooltip box's own `overflow: hidden` (the details stand beside the list, outside its box) and by the well. 16/16 points covered. | Whole, on top: beside the list at 1440, under the whole list at 400 (finding 19) |
| 6 | Lint tooltip (hover on the error in `rate(http_requests_total)`) | **Cut off**: 12/16 points covered by the page and the title, 19–32 px cut by the well | Whole, on top |
| 7 | Result as a table | **Cut off**, as row 1 | Whole, on top |
| 8 | The list placed over the table's sticky first column and head | **Covered** by `th.vz-label`, the sort button and the table caption. Clipped by the well. | Whole, on top of the sticky cells |
| 9 | Page scrolled (the well 12 px from the top) | **Cut off** | Whole, on top |
| 10 | List open while the page scrolls by 60 px | Moves with the editor (gap to the well −8 px before and after), but it is cut off | Moves with it, 8 px clear of the well before and after (finding 18); whole |
| 11 | Editor near the bottom of the window | Flips above (`cm-tooltip-above`), then **cut off**: covered by the banner, the page title and the page | Flips above; whole, on top |
| 12 | Chart hovered (crosshair and readout showing) | **Cut off** | Whole, on top of the chart's hover |
| 13 | The page made a container (`container-type: inline-size` on `.vz-page`, which holds fixed descendants) | **Cut off** | Whole. A fixed tooltip under a container is placed against it; with `body` as the tooltip's parent, no such box is in the chain. |
| 13b | The query well itself made a container | **Cut off** | Whole: the list's parent is `body`, so the well is not in its chain. A fixed list left inside the editor is clipped here (mutant `tooltip-fixed-in-editor`). |
| 14 | Floating notice overlapping the list | **Cut off** (covered by the notice and by the controls) | The list is over the notice (popover 20 > notice 10) |
| 15 | Command palette (native modal `dialog`) with the list open | Passed: the list closes on blur | Passed: closed; the palette is whole |
| 16 | A scrim and its dialog over the open list | Passed, but only because the list was already clipped. Its z 500 was above the scrim's 10. | Passed: the scrim (30) covers the list (20) at every point |
| 17 | Other overlays: the Silence menu (and a notice under it), a key's Actions menu over the keys table (top layer), a panel's progress line over a table, the skip link, and a menu over the sticky column, a notice under a menu, a scrim over a menu and over a notice | All passed. The values were literals: menu 6, notice 5, progress 2, the sticky column 1 (the same as the parts raised inside a component), scrim 10, skip 20. | All pass on the tokens: menu 20, notice 10, progress 3, sticky 2, scrim 30, skip 40 |
| 18 | The list overlaps the well's bottom edge | 8 px at 1440 fine, 12 px at 400 coarse: the list's top sat over the well's padding and its focus ring | **Fixed in round 2**: the list opens 8 px clear of the well (its 4 px ring plus `space-1`), below it and, when it flips, above it, at both widths |
| 19 | 400 px, coarse: the narrow details panel | (never visible) | Round 1: it covered the option below the selected one ("irate"), in CodeMirror's narrow layout. **Fixed in round 2**: it stands under the whole list (over it when the list opens above the editor), covering no option and not the query |
| 20 | 400 px, coarse: completion rows are 32 px (`row`) | (never visible) | Round 1: still 32 px. **Fixed in round 2**: 44 px (`control-touch`) with a coarse pointer, six rows shown (about the height of eight fine rows). Fine rows stay 32 px. |

The audit's full output is `layers.cjs`'s log. Every failure on `main` is a tooltip situation:
15 situations x 4 contexts = 60. The other 14 are round 2's checks of findings 18–20, which `main` fails too. Every overlay pair outside the editor already stacked correctly.

## Root cause

1. **The clip.** CodeMirror placed its tooltips inside the editor (`tooltips({ position:
   'absolute' })`). The query well round the editor has `overflow: hidden`, so that the well does
   not scroll while the editor inside it scrolls the query sideways. Any tooltip taller than the
   well's one line was cut to that line. No z-index could fix this, because a clip is not a matter
   of stacking order.
2. **The tooltip box clipped its own details.** The editor's theme set `.cm-tooltip { overflow:
   hidden }`, and the completion details are drawn beside the list (`left: 100%`), outside its box.
3. **No layer scale.** `components.css` held eleven literal `z-index` values. The table's sticky
   cell and the parts lifted inside a component shared one value, and the editor's tooltip took
   CodeMirror's own 500, which is above the scrim. Nothing checked any of it: the lint allowed any
   two-digit number.

## Fix

- **Tokens.** Seven `layer` tokens in `project/tokens.json`, generated as `--layer-*` custom
  properties by `build.mjs`. The scale and its rules are in `project/README.md`, "Layers":

  | Token | Value |
  |---|---|
  | `layer-raised` | 1 |
  | `layer-sticky` | 2 |
  | `layer-progress` | 3 |
  | `layer-notice` | 10 |
  | `layer-popover` | 20 |
  | `layer-overlay` | 30 |
  | `layer-skip` | 40 |

  The browser's top layer is above all of them.
- **Every literal replaced.** All eleven in `src/components.css` (and the generated
  `project/components/bundle.css`). The editor's theme now uses `zIndex: 'var(--layer-popover)'`.
- **The editor's tooltips are placed in the body and fixed to the window**
  (`tooltips({ parent: document.body, position: 'fixed' })`), and the tooltip box no longer clips.
  The choice is weighed in D96:
  - **Scroll.** CodeMirror re-measures on scroll, so the list follows the editor. The e2e checks
    that the gap to the well holds within 2 px after a 60 px scroll.
  - **Focus.** Focus stays in the editor, as before.
  - **Screen readers.** The list keeps `role="listbox"`, and the editor's `aria-controls` and
    `aria-activedescendant` point to it by id, which does not depend on where it sits in the DOM.
    The e2e checks this after moving down the list. No screen reader was run.
  - **Rejected alternatives.** The top layer would put the list over a `vz-scrim` and needs a
    full-window popover. Removing the well's clip is the spacing branch's layout, and would leave
    the list exposed to every future box round the editor.
- **Round 2, the three findings the first round left** (`app/src/editor/PromqlEditor.tsx`):
  - **Touch rows (20).** Under `@media (pointer: coarse)`, each row is `control-touch` high and
    the list's height is six rows plus its padding. That is about the height of the eight fine
    rows, so the list does not take more of a phone's window. Fine rows are unchanged.
  - **Details that cover nothing (19).** Autocompletion's `positionInfo` is `placeDetails`.
    - Where the details fit beside the list, they go there, level with the selected option, as
      CodeMirror places them.
    - Where they do not fit, they stand under the whole list: `top: calc(100% + var(--space-1))`,
      at least as wide as the list. When the list has opened above the editor, they stand over it
      instead, so they never cover the query.
    - Their height is capped to the room the window leaves, and they scroll within it.
    - Nothing is hidden, so nothing needs another way in.
  - **Clear of the well (18).**
    - A margin or a transform on the list was tried on paper and rejected. Either moves the box
      after CodeMirror has measured it, so CodeMirror's below-or-above choice and its fit to the
      window would be off by that amount.
    - The overlap was also not a token: 8 px fine and 12 px coarse, made of the well's padding
      (the spacing branch's CSS) and the gap between the code font's glyph box and its line box.
    - The list's own tooltip view is given `getCoords`, the documented hook for where a tooltip
      is anchored. The anchor keeps the cursor's left edge and grows to the well's box
      (`vz-query`), plus its focus ring (read from the well) and `space-1`, at both ends.
    - CodeMirror then makes its own choices against the well: below or above, the fit to the
      window, and following on scroll. The list opens 8 px clear, below or above, fine or
      coarse.
    - Horizontally nothing moves.
    - The completion package creates the view, so an update listener sets the hook. The listener
      runs before the measure CodeMirror schedules.
- **Round 3, the design review's findings** (`review.md`; each with its evidence in "Response to
  review"): the error's tooltip is anchored on the well and capped to its width (`anchorOnWell`,
  `fitToRoom`); `tooltipSpace` is `tooltipRoom`, the visual viewport less the page gutter, and a
  view plugin fits and places the tooltips again on the visual viewport's `resize` and `scroll`;
  in a short window the list gives up rows before CodeMirror measures it, so its details keep room;
  `lint.mjs` rejects a layer name that is not a token; `app.css` starts the waiting line at 0 while
  the chart is parked.
- **The check.**
  - `tools/lib/lint.mjs` fails any `z-index` that is not `var(--layer-…)` (or `auto` or a global
    keyword). This covers CSS, `style` attributes, CSS written by script, and `zIndex` or
    `'z-index'` in a script's style object.
  - `tools/check.mjs` fails the tokens unless each is a whole number above the one before it in
    the stacking order, and fails any layer token outside that order.
- **Decision:** `design/DECISIONS.md`, **D96**. D92–D94 are other branches', and D95 is left to the
  ruler branch.

## Checks

Commands run in this worktree, all with `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID`:

| Command | Result |
|---|---|
| `node design-system/tools/check.mjs design-system/src/components.css design-system/project design-system/tools design-system/README.md app/src/editor/PromqlEditor.tsx app/src/app.css app/README.md` (with the rendered audit; round 3, before the merge) | Rendered audit: 30 previews, 0 failures. Contrast and structure: 887/887. Literals: 88, all in `design-system/tools/`. That is tooling, not UI: `main` has 83 there, and the 5 new ones are the literals that corpus mutants L6–L8 plant on purpose (`zIndex: 500`, `z-index: 7`, `var(--layer-popup)`). |
| `node design-system/tools/check.mjs --no-render design-system/src/components.css design-system/project design-system/README.md app/src app/README.md` (the changed UI paths; after the merge) | 773/773; literal values: 0 in 130 files. The page-spacing change merged from `main` adds no `z-index`. |
| `npm run check:tokens` (app, after the merge) | 0 literals in 100 files |
| `npm test` (design-system: the mutant corpus, now 187 entries) | 208 tests: 148 pass, 0 fail, 60 skipped (the browser-only mutants, `VIZ_SLOW=1`). L1–L8 caught, H5 passes. |
| `npx tsc --noEmit` (app, after the merge) | passes |
| `npx vitest run --maxWorkers=2 --fsModuleCachePath <fresh dir>` (app `npm test`, under the machine lock, after the merge) | 33 files, 297 tests pass |
| `node e2e/layers.cjs` on `main`'s build (`60dc3ac`) | 102 passed, **110 failed** (every tooltip situation in both themes and layouts, and the checks of rounds 2 and 3) |
| `node e2e/layers.cjs` on this branch's build (after the merge) | **212 passed, 0 failed** |

## Mutants

Each mutant was applied to a copy of `app/` and `design-system/` outside the tree, under the
scratch area, by `app/e2e/mutants-layers.cjs`, and the copy was deleted afterwards. Every check
that can see the mutant was run on the copy: the design-system check, the app's token check, a build,
and `e2e/layers.cjs` on that build (light theme, both layouts, the sections named).

| Mutant | What was broken | Design-system check | App token check | `e2e/layers.cjs` on the copy's build | Caught |
|---|---|---|---|---|---|
| `tooltip-layer-dropped` | the editor's tooltips lose their layer (CodeMirror's own z-index 500 again) | passes | passes | fails 2: a scrim no longer covers the open suggestions (the list is on top at 16 points) | yes, e2e |
| `tooltip-absolute` | the tooltips placed inside the editor again (`position: 'absolute'`, as on `main`) | passes | passes | fails 12: every list, the details and the lint tooltip covered by the range controls, clipped by the query well | yes, e2e |
| `tooltip-fixed-in-editor` | the tooltips fixed but left inside the editor (no `parent`, CodeMirror's default) | passes | passes | fails 2: the query well made a container: the list is clipped by the well | yes, e2e (see below) |
| `tooltip-clips-details` | the tooltip box clips again (`overflow: 'hidden'`), cutting the details beside the list | passes | passes | fails 1: the function's details covered at 16/16 points | yes, e2e |
| `swap-popover-overlay` | `layer-popover` and `layer-overlay` swapped in `tokens.json` | fails (order) | fails (order) | fails 5: the list and a menu over the scrim | yes, all three |
| `swap-popover-notice` | `layer-popover` and `layer-notice` swapped in `tokens.json` | fails (order) | fails (order) | fails 5: a floating notice over the list and over menus | yes, all three |
| `literal-menu` | a literal `z-index: 6` back on the menu, as on `main` | fails (lint) | fails (lint) | fails 3: a floating notice over the menu | yes, all three |
| `literal-editor` | a literal `zIndex: 500` in the editor's theme | passes (it does not read the app) | fails (lint, style object) | fails 2: the list over a scrim | yes, token check and e2e |
| `coarse-rows-dropped` (round 2) | the rows keep the fine 32 px height with a coarse pointer | passes | passes | fails 1: at 400, rows 32 px, below `control-touch` 44 | yes, e2e |
| `details-over-options` (round 2) | `positionInfo` removed: CodeMirror's narrow placement again | passes | passes | fails 1: at 400, an option under the details (`cm-completionInfo-right-narrow`) | yes, e2e |
| `list-on-line` (round 2) | the anchor on the well never set: the list anchored on the line again | passes | passes | fails 4: the list's top 8 px over the well's bottom edge (1440); opened above, over its top edge | yes, e2e |
| `error-on-line` (round 3) | the error's tooltip anchored on the line again (CodeMirror's hover anchor) | passes | passes | fails 3: the tooltip over the well and its ring (1440: y 181–207 over the well's top) | yes, e2e |
| `error-wide` (round 3) | the error's tooltip no longer capped to the well's width | passes | passes | fails 1: at 400, the tooltip (x 16–366) over Copy link | yes, e2e (see below) |
| `room-is-window` (round 3) | `tooltipSpace` removed: CodeMirror's room is the whole window again | passes | passes | fails 3: at 400, the label-value list 16 px past the gutter at the right | yes, e2e |
| `list-not-shortened` (round 3) | the list keeps all its rows in a short window | passes | passes | fails 1: at 400, the details 6 px tall in a window ending under the well | yes, e2e |
| `layout-viewport` (round 3) | the room taken from the layout viewport, not the visual one | passes | passes | fails 2: with a keyboard open, the list 114 px past the visual viewport's bottom gutter | yes, e2e |

`tooltip-fixed-in-editor` **survived the first run**. A fixed tooltip left inside the editor escapes
the well's clip, because the well is not its containing block, and the e2e's container case had
only made the page a container, above the well. The e2e now also makes the well itself a container
(`container-type: inline-size`), as a layout change could. With the list placed in the body it
passes; with the list left in the editor it is clipped. On the rerun the mutant was caught. The
first run's output and the rerun's are kept outside the tree.

The first run of all eight also failed to build any copy, because the app imports
`../../dashboard/src`, and the runner then counted a copy that failed to build as caught. Both are
fixed: siblings are linked into the copy, and a copy that does not build stops the run. All eight
were then rerun.

**Round 2.** All eleven mutants were run again on the final code, under the machine lock, and all eleven were caught.

An earlier attempt in round 2 stopped at `list-on-line`. That mutant's first edit left the copy failing the type check, and the runner now stops rather than count a copy that does not build. The edit was changed so the copy builds, and every mutant was rerun.

**Round 3.** Five mutants were added for the review's findings. `error-wide` **survived its first
run**: the tooltip opens above or below the well, and Run query is level with the well, so no width
puts the tooltip over Run query. Uncapped, the tooltip reached Copy link above the well's right end
at 400 px. The e2e gained a check that the error's tooltip lies over no control (button, link,
field, tab, with touch-sized hit areas), and the rerun caught it. All sixteen were then run on the
code merged with `main` at `60dc3ac`, under the machine lock, and all sixteen were caught.

Run: `VIZ_MUTANT_DIR=<scratch> VIZ_E2E_APP_PORT=18890 VIZ_E2E_MOCK_PORT=18892 node app/e2e/mutants-layers.cjs`.

The design-system corpus (`tools/mutants-corpus.mjs`, run by `npm test`) adds these, each caught by
the check it names:

| Mutant | What it breaks | Caught by |
|---|---|---|
| L1 | a literal `z-index: 6` on the menu | lint, `z-index` |
| L2 | `calc(var(--layer-popover) + 1)` | lint, `z-index` |
| L3 | `var(--space-1)` as a z-index | lint, `z-index` |
| L4 | `layer-popover` and `layer-notice` swapped | tokens, order |
| L5 | an extra `layer-tooltip` outside the order | tokens, order |
| L6 | `{ zIndex: 500 }` and `setAttribute('style', 'z-index: 7')` in a preview's script | lint, `z-index` (script) |
| L7 (round 3) | `z-index: var(--layer-popup)`, a layer that does not exist, in CSS | lint, `z-index`: "layer-popup is not a layer token" |
| L8 (round 3) | `{ zIndex: 'var(--layer-popup)' }` in a preview's script | lint, `z-index` (script) |
| H5 | harmless: a new rule on `var(--layer-raised)` | passes, as it should |

## Speed

Measured here, on the shared 4-core machine, with Chromium headless shell. Not measured on a device
or on Cloudflare. The script is `node app/e2e/measure-layers.cjs <main's dist> app/dist --runs 20
[--phone]`, run under the machine lock.

**How it was measured.**

- The two builds alternate run by run, 20 runs each, and each run gets a fresh browser context.
- Each run opens Explore with a four-series chart and types `http_`, which opens the list. The CPU
  is then throttled 4x, and `requests_total` is typed one key at a time with the list open.
- Each key is timed from its `keydown`'s `timeStamp` to the end of the first frame after it (a
  `requestAnimationFrame`, then a message), the way `e2e/measure.cjs` times typing. The list was
  checked open after every key, in every run, in both builds.
- A run that started with the 1-minute load average above the core count is not judged. In round 1
  the load was 2.5–4.4 throughout, because other builders were working on the machine.

**Round 3**: the table is in "Response to review", above, with the list's opening timed as well.

**Round 2** (21:03–21:07 UTC, on the build with the touch rows, the details placement and the
anchor on the well; `main` measured again alongside it):

| Layout | Build | Judged runs | Keys | p75 | Median | Worst | Keys over 50 ms |
|---|---|---|---|---|---|---|---|
| 1440 x 900, fine | `main` | 11 | 154 | 28.4 ms | 24.2 ms | 53.4 ms | 1 |
| 1440 x 900, fine | after | 11 | 154 | 28.9 ms | 23.0 ms | 70.5 ms | 3 |
| 400 x 800, coarse | `main` | 19 | 266 | 28.0 ms | 24.6 ms | 88.5 ms | 1 |
| 400 x 800, coarse | after | 19 | 266 | 28.3 ms | 24.2 ms | 57.5 ms | 1 |

At 1440 only 11 of 20 runs per build were judged: other builders' jobs kept the load at 3.1–4.8.
The new anchor reads the well's box and style on each of CodeMirror's measures. That shows no cost
here: the differences are again under 1 ms at p75 and the median.

**Round 1** (20:31–20:34 UTC):

| Layout | Build | Judged runs | Keys | p75 | Median | Worst | Keys over 50 ms |
|---|---|---|---|---|---|---|---|
| 1440 x 900, fine | `main` | 18 | 252 | 32.9 ms | 27.2 ms | 68.9 ms | 13 |
| 1440 x 900, fine | after | 18 | 252 | 33.8 ms | 27.9 ms | 86.2 ms | 10 |
| 400 x 800, coarse | `main` | 18 | 252 | 31.9 ms | 26.8 ms | 78.9 ms | 5 |
| 400 x 800, coarse | after | 19 | 266 | 31.5 ms | 26.8 ms | 95.1 ms | 6 |

The budget (`project/README.md`, "Presses, types") is input delay plus processing of at most
50 ms. The time measured here is longer than that: it runs to the end of the next frame, so it
includes style, layout and paint.

- At the 75th percentile and the median, the budget holds in both builds at both layouts.
- It is **not met for every key in either build**: 2–5 % of keys are over 50 ms, at the same rate
  before and after. This change neither causes that nor fixes it. It is reported here and not
  hidden.
- The differences between the builds (under 1 ms at p75 and the median, and the worst key) are
  within run-to-run noise on a loaded machine.

`main`'s list did the same work: it was rendered and measured, then clipped. So this measurement
shows that the fixed placement costs nothing measurable. It does not show what typing costs with
a list that someone can see. View change and first result paint are not touched by this change
and were not measured.

## Images

- **`compare/`**: before (`main`) on the left, after on the right, for every situation the e2e
  checks. Both themes, 1440 px (fine pointer) and 400 px (coarse pointer), with the same mock,
  data and steps. 78 images, 3.2 MB, stored as palette PNGs that hold every token colour exactly
  (`app/e2e/encode-review-images.py --flat`).
  - `list-metric`, `list-label`, `list-value`, `list-function` (with its details), `list-table`,
    `list-scrolled`, `list-bottom`, `list-chart-hover`, `list-notice`, `list-palette`, `list-scrim`
  - round 3: `list-cramped` (the window ends 30 px under the well), `list-keyboard` (400 only: the
    visual viewport shrunk to 450 px), `list-over-sticky` (the list moved by script over the
    table's sticky column and head; on `main` it is clipped and does not show)
  - `tooltip-lint`
  - `menu-silence`, `menu-key`, `pairs-scrim`, `progress-table`, `skip-link`
- **`compose/`**: the composed screens the method asks for before judging, on the build after
  only. Both themes, 1500 px with a fine pointer and 400 px with a coarse one. 24 images, 0.9 MB.
  - `full-explore-list`: Explore with a chart, the list and the function details open
  - `empty-explore-list`: the list over an empty result
  - `error-explore-lint`: the lint tooltip over an error
  - `long-table-list`: the label-value list over a 36-row table, scrolled
  - `dialog-palette`: the command palette over Explore
  - `menu-over-table`: a key's Actions menu over the keys table

Made with `node app/e2e/layers-shots.cjs <main's dist> app/dist <work dir> design-system/reviews/explore-layers`.

## Not done here

- The independent review returned approve with changes (`review.md`). The third round's changes
  are for the reviewer to confirm; the author has not re-reviewed them.
- No real phone, so no real on-screen keyboard (m4 is checked by a stubbed `visualViewport`).
- `progress-table` at 400 px: the table's caption takes two lines there, and the waiting line covers
  only its strip (`strip` high), so a sliver of the caption's second line shows under it, before and
  after. The caption overlap of one line ("4 of 4 sWaiting") is fixed; the strip's height against a
  two-line caption is the Panel component's, not a layer, and is left for its own change.
- `design/artifact/viz-design.html` and the published design-system reference are not updated:
  the status changes at merge.
