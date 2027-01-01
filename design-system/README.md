# viz design system, version 10

The ground truth for how viz looks and behaves. Design changes are reviewed against it. The version is `version` in `project/tokens.json`; this is version 10.

| Path | Contents |
|---|---|
| `project/tokens.json` | Every value: colours in both themes, type styles, spacing, radii, the one shadow, sizes (v7: `keep` a quarter of the row and `key-min` half, for folded lists), the one angle, the two breakpoints, the inline-number scale, the lines a log message shows before it is cut, the stacking order (`layer`, explore-layers). The single source. |
| `project/README.md` | The rules: colour, type, space and shape, layers, states, motion, words, iconography, layout. |
| `project/views.md` | The views: what stands on each from top to bottom, at what size, what leaves first when there is less room, which part holds which act, and the words. Build a view from it. |
| `project/method.md` | How to design a change: the question, the presence test, build order, hard rules. |
| `project/review.md` | The review process and rubric. |
| `src/components.css` | Component classes, written against tokens only. The source of `bundle.css`. |
| `src/chart.js`, `src/chart-demos.js` | The chart, an ES module and the one source of every form it is loaded in; and the demonstration charts (deterministic data, and the wiring of pages that hold one), which no application loads. |
| `src/parts.mjs`, `src/icons.svg`, `src/parts-demo.js` | The parts of a view as markup, once (the previews of these parts and the composed screens are written from them, so what `views.md` describes is what is drawn and audited); the fifteen icons and the mark; and what makes a preview answer a press, which no application loads. |
| `src/press.js` | The press state for every pointer: marks the pressed control `data-pressed` from `pointerdown`, the twin of every `:active` rule, because a browser applies `:active` to a finger only at the release. Built to `dist/viz-press.js`; every page loads it. |
| `project/components/` | `bundle.css` (generated) and, per component, guidelines and a live preview. |
| `project/fonts/` | The two typefaces as variable WOFF2, limited to the weights used (about 75 KB and 54 KB). |
| `reviews/` | Design reviews of the system itself and of changes, with their images. |
| `fixtures/` | The fixture dashboard the speed budgets are measured on: a JSON specification, a seeded data generator (3, 8, 36 and 200 series, a 7-day backtest, a 30-row table) and a page built from the system's components. |
| `tools/css.mjs` | The generation of the shipped CSS from the tokens and `src/components.css`, shared by `build.mjs` and `check.mjs`. |
| `tools/build.mjs` | Generates `project/components/bundle.css`, the script of `project/components/Chart/preview.html`, `dist/tokens.css`, `dist/viz.css`, `dist/viz-chart.mjs` (the chart as a module, for applications), `dist/viz-chart.js` (the chart and its demonstrations as one script, for pages), `dist/viz-press.js` and `dist/fonts/`. |
| `tools/previews.mjs` | Writes the previews of a view's parts from `src/parts.mjs`; part of the build. |
| `tools/first-screen.mjs`, `tools/lib/first-screen.mjs` | Counts what a screen shows before anybody scrolls: how much of it is data, where the answer starts, how many rows of controls stand above it. `tools/audit.mjs` fails a screen by the same counts. |
| `tools/chart-script.mjs` | The forms the chart is loaded in, made from `src/chart.js` and `src/chart-demos.js`; used by the build, the checks, the tests and the fixture. |
| `tools/check.mjs` | Tokens (contrast of every pairing in both themes; the series palette as a palette; Other apart in lightness from every slot; press against hover and chosen; disabled ink apart from muted; the scrim; micro the smallest size; the layer tokens in their stacking order), component CSS parsed with css-tree and checked as rules (`tools/lib/structure.mjs`: colour confined to toned buttons, status marks, series and focus; one shadow; presses never eased, each `:active` with its `[data-pressed]` twin; nothing revealed on hover; the presence of every fix the reviews asked for), a rendered audit of every preview in both themes as opened, pressed by pointer and by finger, at rest with legend rows chosen and hovered, plus every chart's reserved height against its drawn height (v9: every chart, not only those that set `--legend-rows`; in its markup before any script, once drawn, and after "Show 20 more of Other"; at 1200 px fine and 400 and 320 px coarse) and its `content-visibility`, and the literal lint (`tools/lib/lint.mjs`, css-tree and parse5): any design value written out, at any depth of a value, in CSS (nested rules and every at-rule's declarations included, names read unescaped), `<style>` (and its `media` attribute), `style` attributes in either quote, SVG presentation attributes, and CSS written by script (`style.x =`, `style['x'] =`, `cssText`, `setProperty`, `Object.assign(el.style, …)`, `el.animate(…)`, `setAttribute('style' or a presentation attribute, …)`, `matchMedia`); keyword widths, small capitals, a looping animation or a turning keyframe, a weight or curve put in a custom property of the stylesheet's own and read where it is used, `font-variation-settings`, a system token redefined anywhere below its theme, a `z-index` that is not one of the layer tokens, a misspelt layer included (in CSS, a style attribute, or a style object in script such as an editor theme's `zIndex`), and emoji anywhere; the main path never a link inside a sentence. Pass paths to lint other code; `--no-render` skips the audit. The lint catches spellings; what a fix does is guarded as rendered by `tools/audit.mjs`. |
| `tools/lib/` | `lint.mjs` (literal values, by parser) and `structure.mjs` (rules and presence checks, quick and static; each fix is also guarded as rendered by `tools/audit.mjs`), used by `check.mjs`. |
| `tools/mutants-corpus.mjs`, `tools/mutants.mjs` | The checks' regression corpus (340 edits; the head of the file says where each group comes from) and its runner. Each edit breaks one property and is applied to a copy outside the tree; the check it names must fail, with every literal it plants reported. The harmless ones must pass. Four kinds of run: `check` (`check.mjs`), `chart` (the chart's rules and words, no browser), `page` (what the chart does in a page, a browser) and `audit` (`audit.mjs`). |
| `tools/test/` | `npm test`: `chart-rules.test.mjs` (the Chart rules as properties over 400 random sequences, with narrowing a query and editing it back among the moves; 300 random narrowing sequences run twice, once as query edits and once as a dashboard filter, which must colour alike; the reviews' own sequences and each blocker example of the rubric's Many series row; "Colour the eight largest" offered exactly when one of the eight largest series on screen is not coloured), `chart-figures.test.mjs` (the chart's figures, units and axes: the readability review's table, and random figures, columns and axes), `chart-module.test.mjs` (what the chart exports against its types, its words and its zones), `chart-page.test.mjs` (what a page can ask of the chart and is told by it, in a browser) and `check.test.mjs` (the corpus). `VIZ_SLOW=1` adds what needs a browser. |
| `tools/audit.mjs` | The rendered page audit: every preview (`dist/preview/`), the reference, the fixture, the latest review's compositions and, reported apart, the flow screens, at 320 to 1500 px with a fine pointer, 320, 400 and 768 px with a coarse one and 200% zoom. First, that `dist/` is what the build makes of the tree (`stale`). Then: sideways overflow, heads and cells outside their table, something absolutely placed escaping a box that scrolls, folding tables that scroll, words cut by an edge, text below micro, links in sentences drawn as controls and standalone links under 44 px; **overlap** (every word hit-tested at its centre, where it is at that step of the scroll) and **key-width** (a folded key under `key-min`), at every configuration (v6 review, B1); **align** (a column of bare numbers whose figures or head do not end at the cell's right edge; v7 review, M2); **reserve** and **skip** (every chart, as the page opened: reserved height against drawn, and `content-visibility: auto`; v9), **font** (the sans face preloaded; v9). **Reload** (v9; the v8 review's B1): every page with a chart, at 1500 px fine and 400 px coarse, reloaded while scrolled to each chart (`--quick`: the middle one and the last) and jumped to each after load: a layout shift of 0.05 or more, or a chart that does not land where it was, fails; and each chart's reservation in the page as served, with no script run, against what it draws (`--reload-only`, `--no-reload`). In this pass only, the 400 px layout's pointer is made coarse in Blink by a command-line switch (`--blink-settings`, with `isMobile`), in a browser of its own, and not by touch emulation (`hasTouch`), which a document loses while a reload replaces it, so that the reload lands elsewhere at random (v9, second review; `project/README.md`, Responsiveness); **pointer** fails the pass if `(pointer: coarse)` does not match there. Every layout-shift entry counts in this pass, those the browser marks as following input included and reported apart, because the pass gives no input. **Guards**, each fix checked by what it does when rendered, in both themes, at both pointers (v7 review, M3): the focus ring on focus and with a mouse over it (its width, offset, the theme's focus, 3:1 on what is behind it, never cut by an ancestor's overflow or paint containment, and, drawn inside, a hairline clear of the ink of its words: v9), control borders at 3:1 as painted, every control's hit area measured at every coarse width, and what each control draws sampled for a neighbour's hit area reaching into it, a press by a real finger and by a real mouse (and never marking `body`), the table wrap positioned, dashed swatches (also hovered), emphasis (also hovered), picked members of Other told apart, a kept state that wraps, nothing that loops, no colour eased as computed (at rest and hovered) and no colour transition running in the frame a change of theme is drawn (v9), and, with reduced motion at both pointers, nothing that moves. **Token trace**: every colour, length, duration, weight and curve of every element inside `.vz`, read before and after every token is moved: a value that does not move was written out somewhere; and every token on every element is its theme's (a token redefined below its theme fails). On compositions at 1500 px: figures that disagree with their chart (`data-figure`) or each other (`data-same`), captions whose count or order the rows contradict, ages beyond a day. **On the composed screens of a view** (v10), as a person opens them (1440 by 900 with a mouse, 720 by 900, 400 by 800 with a finger, a wall at 1920 by 1080): **first-screen** (how much is data, where the answer starts, how many rows of controls stand above it) and **once** (an act or a sentence said twice); **still** (a screen that names the one it comes after, `data-after` on its `html`: no act of its head has moved, and no panel is shorter or more than a line taller, at seven widths from 320 to 1440 px); **running** (a figure that changes while it is read and whose digits differ in width, or a line that breaks with it); **covered** (with forced colours, letters cut by the ground the browser paints behind the next line). |
| `tools/reference.mjs` | Builds `dist/reference.html`: every component in both themes on one page (a component left out of its order is appended), and `dist/preview/<Component>.html`, each preview as a page on the shipped CSS. |
| `tools/shots.mjs` | Captures a view in both themes at 1440 and 400 px, composes before/after images, and runs a scenario file: hover, pressed and focus on a selector, waiting after N ms, a coarse pointer, 200% zoom, greyscale, with hit areas, overflow and smallest text measured, and controls covered at their centre, drawn boxes reached by a neighbour's hit area and links inside sentences reported. |
| `tools/speed.mjs` | The shared speed harness: N runs at 4x CPU and Fast 4G, at a desktop layout (`fixtures/speed.json`) and a phone layout with touch (`fixtures/speed-phone.json`, every press and tap by touch events); every budget row: a press (judged by the fill actually painted), typing, crosshair (pointer and touch drag), toggles, a menu, the theme, a view whose data is not loaded, a query sent with its waiting state, response to paint, layout shift (including loads scrolled to each chart; an entry the browser marks as following input is counted when the harness had given none yet, and what was counted that way is printed: v9, second review), the transitions still running when a theme change is drawn (none; judged at any load, v8) and the worst interaction; `--compare` runs before and after alternating in one session; the load is recorded with every sample, and a timing row is judged only when most of its samples were taken at a load at or below the core count. |

`project/` is laid out so it can be published unchanged as the browsable reference.

## Using it

```
npm install       # the two parsers check.mjs uses (css-tree, parse5), as dev dependencies; Playwright comes from NODE_PATH (the machine's, or deploy/ci/browsers')
npm run build     # dist/: tokens.css, viz.css, viz-chart.mjs, viz-chart.js, viz-press.js, fonts, reference.html, preview/*.html, fixture/; and the Chart preview's script
npm run check     # tokens, structure, rendered audit, literal lint on the component CSS and the scripts of src/
node tools/check.mjs --no-render project/components reviews/system-v10/compositions   # lint previews and compositions
node tools/first-screen.mjs   # what the composed screens show first, at 1440x900, 720x900 and 400x800 (--images <dir> draws them)
node tools/check.mjs ../app/src   # lint application code for literal values
npm test          # the chart rules as properties, and check.mjs against its corpus (VIZ_SLOW=1 for the browser mutants)
npm run audit     # every page at every width, zoom and pointer, then reloaded scrolled to each chart (--quick: five configurations; --reload-only)
node tools/mutants.mjs <scratch dir>   # the whole corpus as a table, on copies outside the tree
node tools/speed.mjs fixtures/speed-phone.json --compare <before>/dist/fixture/index.html   # the budgets, before and after alternating
node tools/shots.mjs scenario reviews/system-v9/shots.json <outDir>   # compositions, states, touch, zoom, a reload scrolled to a chart
```

Application code loads `dist/viz.css`, puts `class="vz"` on its root, and uses the token
custom properties (`var(--ink)`, `var(--space-4)`) and component classes (`vz-button`).
The theme follows the system setting; set `data-theme="light"` or `"dark"` on the root to
override it.

## Position

- **Neutral interface, true greys.** The neutrals have no hue, so the only colour on a
  screen is data, state, or something to press.
- **Four action colours at full strength**: blue, red, green, yellow, the same in both
  themes, for buttons only. State has its own colours and, more importantly, its own shapes.
- **One sans voice.** Schibsted Grotesk for interface and reading text: a grotesk with enough
  character to be recognisable (a serifed capital I, so I, l and 1 never blur) and enough
  restraint for dense tables. JetBrains Mono for data. Two families, each with one job. It was
  chosen by rendering the same dense screen in a serif and nine sans candidates and comparing.
- **Charts are part of the system**, not a panel around a library: series colour belongs to the entity for the life of the view, never to its rank; everything past eight series is one "Other"; slots alternate darker and lighter and 5 to 8 are dashed, so hue is never the only channel; the readout never covers the plot; and a finger can do what a pointer does (Chart).
- **Small radii, hairlines, one shadow.** Shape says what kind of thing something is:
  square tiles, 4px controls, 8px overlays.
- **Sentence case everywhere.** Labels differ from text by weight and ink, not by capitals
  or tracking.
- **Speed and honest feedback are part of the system**, with budgets, a waiting table and a
  harness that records the machine's load in the rules, and rows in the review rubric.

## What it deliberately leaves out

Gradients, glows, tinted backgrounds, coloured text, pill shapes, card boxes, icons as
decoration, emoji, capitalised eyebrows, centred layouts, and any second accent hue.

## Before/after images for a pull request

```
# on the base branch, with the app running
node tools/shots.mjs capture http://localhost:8820/explore reviews/<change>/before explore
# on the change
node tools/shots.mjs capture http://localhost:8820/explore reviews/<change>/after explore
node tools/shots.mjs compare reviews/<change>/before reviews/<change>/after reviews/<change>/compare
```

Commit `reviews/<change>/compare/` on the change's branch and reference each image in the
pull request description by commit, so it stays valid after merge:
`https://github.com/<owner>/<repo>/blob/<commit-sha>/design-system/reviews/<change>/compare/<file>.png?raw=true`.

## Review history

- `reviews/system-v1/review.md`: an independent review rejected the first sans version on
  four blockers (overflow at 400px, literal values in the component CSS, clipped touch
  targets, two contrast failures the check missed) and eight majors. All were applied.
- `reviews/system-v2/review.md`: rejected again on one remaining blocker (tab hit areas
  clipped by the scrolling strip) and three new majors (tabular figures widening
  punctuation, the sticky column's layering, a checkbox that resembled a status mark).
- `reviews/system-v3/review.md`: **approved**, no blockers or majors.
- `reviews/system-v4/review.md`: **rejected** v4 (the Chart component, touch and narrow rules,
  `pressed`, new components, the fixture and harness) on two blockers (series promoted into
  reserved slots after a filter round trip; the chart's reserved height wrong on phones) and
  six majors (hue-only series identity, an open chart specification, the main path inside a
  sentence, the harness, the rubric, missing pieces).
- `reviews/system-v5/review.md`: **rejected** v5 on two blockers (a filtered-out series still
  returned grey, and a query edited and edited back greyed everything; the Table patterns scrolled
  the page sideways at 400 px and 200% zoom) and seven majors (the text form, open chart rules, the
  harness, the rubric, `check.mjs` passing 30 of 32 mutants, two compositions' figures).
- `reviews/system-v6/response.md`: v6, every v5 finding mapped to its change and to the check,
  test, image or measurement that shows it.
- `reviews/system-v6/review.md`: **rejected** v6 on two blockers (a folded list squeezed its key
  until pod names were drawn over the CPU figures and monitor names wrapped to five lines; the Chart
  README and the rubric gave two verdicts on two colour sequences) and one major (`check.mjs`: 17 of
  20 new mutants survived, lint gaps and later rules that override a guarded fix).
- `reviews/system-v7/response.md`: v7, every v6 finding mapped to its change and to the test, audit
  or image that shows it; the project lead's colour decision ("what a person sees wins").
- `reviews/system-v7/review.md`: **rejected** v7 on three majors, no blockers (a narrowed query in
  Explore left the series on screen grey beside colours reserved for series not in the result, with no
  way to colour them; single-unit number columns left-aligned in the Table preview and the folded-list
  composition; 12 of 13 new mutants survived, because each rendered guard ran in one context and a token
  redefined locally passed every check).
- `reviews/system-v8/response.md`: v8, every v7 finding mapped to its change and to the test, audit or image that shows it.
- `reviews/system-v8/review.md`: **rejected** v8 on one blocker, no majors (charts skipped off screen reserved far less than they drew,
  so a page reloaded while scrolled to a chart moved, by up to 1.69, and landed elsewhere; no check read the charts that did not set
  `--legend-rows`) and three minors (four mutants surviving every check; the touch crosshair over 36 series at its budget with no margin;
  "Colour the eight largest" offered when it would change nothing).
- `reviews/system-v9/response.md`: v9, every v8 finding mapped to its change and to the test, audit, image or
  measurement that shows it; what did not work and what was not done; and, under "After the reviews", the waiver below and what it changed. Before and after images in `reviews/system-v9/compare/`,
  compositions in `reviews/system-v9/compositions/`, speed in `reviews/system-v9/speed/`, runs in `reviews/system-v9/evidence/`.
- `reviews/system-v9/review.md`: **rejected** v9 on one blocker, no majors (B1: at 400 px with a coarse pointer a reload often came
  back at the wrong scroll position, with no layout shift; 22 of 34 after a touch scroll to the end), with v8's findings fixed and the
  note that v9 can be approved once B1 is settled by a fix or a recorded waiver.
- `reviews/system-v9/second-review.md`: a second reviewer **waived B1**. The miss is made by the measuring tool: touch emulation
  (`hasTouch`) is dropped from the document a reload is replacing, its pointer turns fine, and the browser restores the scroll position
  of a shorter page; with the pointer coarse and no touch emulation, 0 of 204 reloads landed elsewhere. Nothing in the system's CSS,
  markup or scripts changed; the audit's reload pass did. No real phone was tested: what reopens B1 is in `response.md`.

- `reviews/system-v10/README.md`: v10, the parts of a view and the first screen (D119): what changed, how it was checked, and where
  each thing that today's app shows has gone (`where-it-went.md`). Composed screens in `reviews/system-v10/compositions/`.
- `reviews/system-v10/review.md`: **approved** part A, what changes on today's pages, and **rejected** part B, the composed screens, on
  seven majors (acts that move once they are pressed; a wall on which "nobody knows" looks like "all is well"; a title that contradicts the line
  under it; a chart without a title or a unit; a change that a screen reader is not told; a long tenant's name drawn over the bar; a button that looks like a row of a menu).
- `reviews/system-v10/review-2.md`: **approved with two changes** after the repairs (a tick at every choice with forced colours, a long word that
  ran out of its button at 320 px), and **approved** once these were made.
- `reviews/system-v10/response.md`: every finding of both mapped to its change and to the check, breakage or image that shows it.

## Not done yet

- Components are CSS classes with HTML previews; there is no React component package.
- The web app (`app/`) is built from version 9's parts and runs on version 10's CSS, which keeps every class of version 9. Its pages
  move to the new parts one by one (D125 to D130); until the last has moved both anatomies are in the CSS.
- The flow screens (`flows/`) are on v5 (`flows/REVISION.md`, "v5"). They do not load `viz-press.js` yet, so the audit's press guard
  reports every one of them (reported apart, as their own gap). Migration notes are in `reviews/system-v4/CHANGES.md` and
  `reviews/system-v5/response.md` to `reviews/system-v9/response.md` ("Migration": no class was renamed since v6).
- Type is in px: a person who sets a larger text in the browser gets it by zooming only.
- An outbound message (push, text, chat), stacked and bar charts and heatmaps are not specified; the
  Chart component says not to build them from it. A trace's spans (Waterfall) and log lines (Log) are
  their own components since v5.
- The budgets have been measured only on the system's own fixture page (a floor), on a shared
  machine. In v9's session every timing row was judged at both layouts and is within budget
  (`reviews/system-v9/response.md`, Speed). The phone's touch crosshair over 36 series is 44 ms at p75
  against 50 at a low load (v8: 51); the rest of its time is the plot's repaint and the legend's layout,
  and moving the crosshair to its own layer is not done. The phone layout's layout-shift rows read 0.0000 only
  while `tools/speed.mjs` left out the entries the browser marks as following input; with those counted where no input had been
  given, v9's fixture shifts 0.0188 when it opens scrolled to the backtest and 0.0015 on a plain load (budget 0.05; 5 runs, 26 Nov;
  what moves was not looked for). The application has not been measured against
  the fixture. Behaviour other than the chart and the press (the Waterfall's tree, the Log's tail) ships
  as preview script only (flows G25).
- **A reload on a real phone has not been tested.** The v9 review's B1 (a reload at 400 px with a coarse pointer coming back
  elsewhere) was waived by a second reviewer as the measuring tool's doing, on evidence from desktop Chromium with the pointer made
  coarse by a command-line switch, which stands in for a phone and is not one. B1 reopens if a real phone reproduces it (the test in
  `spikes/s12-reload-on-a-phone/README.md`), or if a reload lands elsewhere with the pointer coarse and no touch emulation, which is
  what the audit's reload pass now measures (`reviews/system-v9/response.md`, "After the reviews").
- `tools/shots.mjs`'s `reload` step still makes its coarse pointer by touch emulation and sums only unmarked layout-shift entries, so
  a coarse-pointer image of a reload can show the emulator's miss, and its printed shift can read 0.0000 for a shift in the first half
  second. It was not changed with the audit (another change was using it); the audit's reload pass is the check.
- Fonts cover Latin, extended Latin and (mono) Greek and Cyrillic only.
- Not checked: a screen reader by ear, Safari and Firefox (the table's scroll edge uses a scroll
  timeline, which Safari and Firefox may not draw; the table still scrolls), real touch hardware,
  enlarged text as distinct from zoom.
