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
  - Six corpus mutants (L1–L6) and one harmless edit (H5).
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
- **Decision D96** in `design/DECISIONS.md` covers the alternatives (removing the well's clip, the
  top layer, literals, tokens without a check) and what would change it.

The findings table, root cause, checks, mutants and speed are in
`design-system/reviews/explore-layers/README.md`.

## How it was verified

All commands were run with `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID`. Nothing on
Cloudflare was touched.

- `node app/e2e/layers.cjs` (new) samples each overlay's box with `elementFromPoint` and walks its
  clip chain. It covers 19 situations, in both themes, at 1440 fine and 400 coarse. **`main`: 82
  passed, 74 failed** (every tooltip situation, plus the round-2 checks). **This branch: 156 passed, 0
  failed.**
- `node design-system/tools/check.mjs <changed paths>`, with the rendered audit:
  - 887/887 checks pass;
  - 0 rendered failures;
  - 0 literals in the changed design and app paths (130 files). `design-system/tools/` is tooling and
    holds 86 literals: `main` has 83, and the 3 new ones are planted on purpose by corpus mutant L6.
- `npm run check:tokens` (app): 0 literals in 100 files.
- `npx tsc --noEmit` (app): passes.
- app `npm test` (`--maxWorkers=2`, a fresh `--fsModuleCachePath`): 33 files, 297 tests pass.
- design-system `npm test` (the corpus): 146 pass, 0 fail, 60 skipped (browser-only, `VIZ_SLOW=1`).
- Mutants on copies outside the tree (`app/e2e/mutants-layers.cjs`). The table is in the review
  README:
  - all eleven are caught. Round 2 added three: touch rows dropped, the details placed by CodeMirror's default, and the list anchored on the line again. The first round's eight are dropping the tooltip's layer, reverting to `position: 'absolute'`, fixed but left in the editor, the box clipping its details, swapping popover with overlay, swapping popover with notice, a literal on the menu, and a literal in the editor theme;
  - `tooltip-fixed-in-editor` survived the first run, until the e2e made the well itself a container.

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

Typing with the list open, at the 75th percentile of keydown to the next frame (4x CPU, 20 runs alternating, measured here on a shared machine with load 2.5–4.4): 1440 fine, 32.9 ms before and 33.8 ms after; 400 coarse, 31.9 ms before and 31.5 ms after. The budget is at most 50 ms: the 75th percentile meets it in both builds. Some keys miss it in both builds at the same rate (13 and 10 of 252 at 1440; 5 of 252 and 6 of 266 at 400), so this change does not affect it either way. Round 2, measured again on the final build: p75 28.4 ms before and 28.9 ms after at 1440 (11 judged runs each, because of load); 28.0 ms and 28.3 ms at 400 (19 judged runs each). View change and first paint were not touched and not measured.

**Token check** (`node design-system/tools/check.mjs <paths>`): passes (above).

**Design review verdict:** not yet reviewed. The reviewer must not have written this change. They
get the images, the running view and the design system, and the verdict goes here and under
`design-system/reviews/explore-layers/`.

**Known, not fixed:**

- The lint tooltip is anchored on the hovered text, as a hover is, not on the well.
- `design/artifact/viz-design.html` and the published reference are not updated.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01RZ69u9Kp3btpZA6eGNXBKA
