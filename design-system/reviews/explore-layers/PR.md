## What changed and why

The owner asked to inspect Explore's suggestions and make sure their depth (z) is right. They were
not right. Every suggestion list was cut to the editor's one line, and so was the function details
panel and the lint tooltip. That held for metric names, label names, label values and functions, in
both themes, at 1440 and 400 px. The cut came from the query well's `overflow: hidden`, and the
controls below the editor (the range presets, the From field) were drawn where the list should have
been. Nobody could see a suggestion. The z-index was not the cause: the editor's tooltips were
placed inside a box that clips.

- **Design system: one layer scale.**
  - Seven `layer` tokens in `tokens.json`: raised 1, sticky 2, progress 3, notice 10, popover 20,
    overlay 30, skip 40. They are generated as `--layer-*` and documented in `project/README.md`,
    "Layers".
  - The eleven literal `z-index` values in `components.css` are replaced with these tokens.
  - `check.mjs` now fails any `z-index` that is not a layer token, in CSS, in style attributes and
    in script style objects. It also fails the tokens unless they rise in the stacking order.
  - It also fails a `var(--layer-…)` that names no layer token (round 3).
  - Eight corpus mutants (L1–L8) and one harmless edit (H5).
- **App: the editor's tooltips are placed in the body and fixed to the window, on `layer-popover`.**
  - `tooltips({ parent: document.body, position: 'fixed' })`.
  - The tooltip box no longer clips its details.
  - Round 2 fixes the three findings the first round left:
    - With a coarse pointer, rows are `control-touch` (44 px) high and six are shown. Fine rows are
      unchanged.
    - At 400 px the details stand under the whole list (over it when the list opens above the
      editor), and cover no option.
    - The list is anchored on the well's box (`getCoords`), so it opens 8 px clear of the well
      and its focus ring instead of 8–12 px over it.
  - Round 3 answers the design review: the error's tooltip is anchored on the well and capped to
    its width (M1); every tooltip is placed in the visual viewport less the page gutter, and again
    when the visual viewport changes (m1, m4); in a short window the list gives up rows so its
    details keep room (m2); the check rejects an unknown layer name (n1); the waiting line no
    longer lets the table's caption show through beside it.
- **Merged with `main` at `60dc3ac`** (page spacing, #29): it adds no `z-index`, and the before
  images are now `main` at that commit.
- **Decision D96** in `design/DECISIONS.md` covers the alternatives (removing the well's clip, the
  top layer, literals, tokens without a check) and what would change it.

The findings table, root cause, checks, mutants and speed are in
`design-system/reviews/explore-layers/README.md`.

## How it was verified

All commands were run with `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID`. Nothing on
Cloudflare was touched.

- `node app/e2e/layers.cjs` (new) samples each overlay's box with `elementFromPoint` and walks its
  clip chain. It covers 22 situations, in both themes, at 1440 fine and 400 coarse. **`main`
  (`60dc3ac`): 102 passed, 110 failed** (every tooltip situation, plus the checks of rounds 2 and 3).
  **This branch, merged with it: 212 passed, 0 failed.**
- `node design-system/tools/check.mjs <changed paths>`, with the rendered audit:
  - 887/887 checks pass;
  - 0 rendered failures;
  - 0 literals in the changed design and app paths (130 files, also after the merge). `design-system/tools/`
    is tooling and holds 88 literals: `main` has 83, and the 5 new ones are planted on purpose by corpus
    mutants L6–L8.
- `npm run check:tokens` (app): 0 literals in 100 files.
- `npx tsc --noEmit` (app): passes.
- app `npm test` (`--maxWorkers=2`, a fresh `--fsModuleCachePath`): 33 files, 297 tests pass.
- design-system `npm test` (the corpus): 148 pass, 0 fail, 60 skipped (browser-only, `VIZ_SLOW=1`).
- Mutants on copies outside the tree (`app/e2e/mutants-layers.cjs`). The table is in the review
  README:
  - all sixteen are caught, run again after the merge. Round 3 added five: the error's tooltip anchored on the line, its width cap removed, CodeMirror's default room, the list not shortened, and the layout viewport for the room. Round 2 added three: touch rows dropped, the details placed by CodeMirror's default, and the list anchored on the line again. The first round's eight are dropping the tooltip's layer, reverting to `position: 'absolute'`, fixed but left in the editor, the box clipping its details, swapping popover with overlay, swapping popover with notice, a literal on the menu, and a literal in the editor theme;
  - `tooltip-fixed-in-editor` survived the first run, until the e2e made the well itself a container;
    `error-wide` survived its first run, until the e2e checked that the error's tooltip covers no
    control (uncapped, it covered Copy link at 400 px).

**Not tested:** a real screen reader reading the list from its new place in the DOM. The ARIA
wiring is by id. The e2e checks it in the DOM: the editor keeps focus, `aria-controls` names
the listbox, and `aria-activedescendant` names its selected option. Physical devices were not tested either: the
coarse runs use Chromium's touch emulation.

**Durable Object migration?** No.

**First release with the web app?** Not applicable to this change; the deploy rules are unchanged.

## Design change?

**Who is looking, and what are they trying to do:** someone writing a PromQL query in Explore. They
want to pick a metric, a label, a value or a function from the suggestions, read a function's
details, and see why a query is marked as an error.

**Before and after** (both themes, 1440 and 400 px, same data and state;
`design-system/reviews/explore-layers/compare/`, at this branch's images-and-docs commit):

| View | Before / after |
|---|---|
| Metric names, chart below | `compare/list-metric-{light,dark}-{1440,400}.png` |
| Label names | `compare/list-label-…` |
| Label values | `compare/list-value-…` |
| Functions and details | `compare/list-function-…` |
| Lint tooltip | `compare/tooltip-lint-…` |
| Result as a table | `compare/list-table-…` |
| Page scrolled | `compare/list-scrolled-…` |
| Editor near the bottom | `compare/list-bottom-…` |
| Chart hovered | `compare/list-chart-hover-…` |
| Floating notice | `compare/list-notice-…` |
| Command palette | `compare/list-palette-…` |
| Scrim over the list | `compare/list-scrim-…` |
| A window ending 30 px under the well (round 3) | `compare/list-cramped-…` |
| A phone keyboard open: visual viewport 450 px (round 3, 400 only) | `compare/list-keyboard-{light,dark}-400.png` |
| The list moved over the table's sticky column and head (round 3) | `compare/list-over-sticky-…` |
| Silence menu, key menu, scrim pairs, progress, skip link | `compare/menu-silence-…`, `menu-key-…`, `pairs-scrim-…`, `progress-table-…`, `skip-link-…` |

Composed set (after only; 1500 fine and 400 coarse, both themes; `compose/`): full Explore with the
list and details, the list over an empty result, the lint tooltip over an error, the list over a
long scrolled table, the palette dialog, and a menu over a table.

**States covered:** loading (the panel's progress line under the list) · empty (the list over an
empty result) · error (the lint tooltip) · partial: not applicable · focus (the editor keeps focus;
the skip link).

**New tokens or components, with reasons:** seven `layer` tokens. Before, the stacking order was a
set of literal values nobody checked, and the sticky column shared a value with the raised parts.
No new components.

**Speed** (typing with the list open; before and after, alternating; how it was measured is in the
review README):

Measured here (shared 4-core machine, Chromium headless shell, 4x CPU, 20 runs per build alternating, all judged), round 3, on the build merged with `main` at `60dc3ac` against that `main`:

| Layout | Build | Typing p75 | Median | Worst | Keys over 50 ms (of 280) | List open, median |
|---|---|---|---|---|---|---|
| 1440 x 900, fine | `main` | 28.1 ms | 24.5 ms | 41.0 ms | 0 | 395 ms |
| 1440 x 900, fine | after | 28.9 ms | 25.5 ms | 49.1 ms | 0 | 396 ms |
| 400 x 800, coarse | `main` | 26.2 ms | 22.7 ms | 42.0 ms | 0 | 383 ms |
| 400 x 800, coarse | after | 27.3 ms | 23.1 ms | 42.3 ms | 0 | 383 ms |

The 50 ms typing budget holds for every key in both builds; the differences are within the spread between sessions. List open runs from the first key to the list painted and includes the fetch from the mock, so it is a comparison, not a budget figure. Rounds 1 and 2 are in the review README, "Speed". View change and first paint were not touched and not measured.

**Token check** (`node design-system/tools/check.mjs <paths>`): passes (above).

**Design review verdict:** **approve with changes** (`design-system/reviews/explore-layers/review.md`,
an independent reviewer who did not write the change). The third round answers every finding:

| Finding | Response |
|---|---|
| M1 (major): the lint tooltip covers the well, and Run query at 400 coarse | Fixed: anchored on the well like the list, clear of its ring, no wider than the well. e2e: Run query's touch hit area has 0 of 25 points on the tooltip, and the tooltip lies over no control and not over the well. Mutants `error-on-line`, `error-wide` caught. |
| m1: lists and tooltips meet the window edge at 400 | Fixed: `tooltipSpace` is the visual viewport less the page gutter; the list is no wider. e2e "inside the window less the page gutter". Mutant `room-is-window` caught. |
| m2: details off-screen when the list fills a phone's room above the well | Fixed: the list gives up rows so the details keep room; the details go wherever they fit. e2e `cramped`. Mutant `list-not-shortened` caught. |
| m3: no image of the list over a sticky column | Unreachable in the real layout (gap from the list and details to the table: 167 px at 1440, 407 px at 200 % zoom, 481 px at 400); the scripted placement is imaged (`list-over-sticky`). |
| m4: a phone keyboard can hide the list | Fixed: the room follows `window.visualViewport`, re-placed on its resize. Checked with a stubbed visual viewport (Playwright cannot open a real keyboard); not on a real phone. Mutant `layout-viewport` caught. |
| n1: the check accepts a layer that does not exist | Fixed in `lint.mjs`; corpus mutants L7 (CSS) and L8 (script) caught. |
| "4 of 4 sWaiting for the query." (out of scope) | Fixed: the waiting line starts at 0 when the chart is parked. |
| Speed not attached | Attached: the review README, "Response to review". |

The full table with evidence is in the review README, "Response to review". The round-3 changes have
not been re-reviewed.

**Known, not fixed:**

- m4 is checked by emulation only (a stubbed `visualViewport`), not with a real phone's keyboard.
- `design/artifact/viz-design.html` and the published reference are not updated.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01RZ69u9Kp3btpZA6eGNXBKA
