# Design review: explore-layers (Explore suggestions, depth and placement)

Reviewer: independent; did not write the change; did not read the author's README/PR.md, D96, the app README's
"Layers" section or the commit messages. Judged from the diff (`design-system/src`, `tokens.json`, `app/src`), the
images in `design-system/reviews/explore-layers/{compare,compose}/`, the running build and `design-system/project/`
(README, tokens, method, review rubric).

## Verdict: approve with changes

No blockers. One major (the error tooltip) with a small, specific fix. The rest are minors and nits.

The main ask, that the suggestions sit at the right depth and are never clipped, is met. On `main` the list was cut to
the query well's single line. In every image and every state I drove, it is now whole and on top. It anchors clear of the
well's focus ring, flips above when there is no room, follows the page on scroll, and has 44 px rows with a coarse pointer.
The layer scale is ordered sensibly, is enforced by `check.mjs`, and replaces every literal `z-index`. The overlays that
were re-tokenised look the same as before.

## How it was checked

- Built app (`app/dist`, confirmed current with the source) served by `vite preview` on port 19500, mock API on 19501, run
  with `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID`. One Chromium at a time. Both servers were stopped afterwards.
- Playwright drove each of four contexts (light and dark; 1440 x 900 with a fine pointer; 400 x 800 with `hasTouch` and
  `isMobile`, where `(pointer: coarse)` was confirmed to match). The lists were metric (`http_req`), label
  (`http_requests_total{`), label value (`{route="`) and function (`rat`), plus the details for the 1st and 3rd option. Also:
  a long query with the cursor at its right end, the page scrolled with the list open, the window ending 30 px under the
  well, a short window, a resize while the list was open, the lint error (hovered, or tapped on the phone), Ctrl+K
  (palette) while the list was open, and the Table view with the well scrolled to the top.
- For each case I measured the rectangles of the list, the details, the lint tooltip, the well and Run query. I hit-tested
  a 7 x 7 grid of `elementFromPoint` over the list, the details and the tooltip: 0 points were covered in every case.
- `node design-system/tools/check.mjs --no-render app/src design-system/src/components.css`: 773/773 checks pass, 0 literal
  values.
- Scripts and screenshots are in `/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/rvx-layers/`
  (`drive.cjs`, `drive2.cjs`, `shots/`, `shots/results.json`).

### Answers to the six questions

1. **On top and unclipped?** Yes, in every measured state. The list is `position: fixed` in a `body > div`, at computed
   z-index 20. With the list moved by script over a table's sticky first cell (z 2), the hit-test returns the list
   (desktop, both themes). The two exceptions are the window edges (m1) and the details when the list has flipped above
   and fills the room (m2).
2. **Depth relative to the others?** Correct. Ctrl+K closes the list, and the palette and dialogs are native modals in the
   top layer, as the system says. The list goes over the top bar only when it flips above, and the top bar is not sticky,
   so that is right. Menus and the floating notice keep their order: notice 5→10, menu 6→20, scrim 10→30, skip 20→40.
   Sticky cells moved from 1 to 2, so they now sit above raised parts rather than tying with them, which is an improvement.
3. **Placement relative to the query box?** Good for the list. It opens 8 px clear of the well (ring 4 px + `space-1`),
   below or above. After a 240 px scroll it moved exactly with the well (well bottom 28, list top 36). After a resize it
   went back below. The error tooltip is not clear of the well (M1).
4. **Touch and details?** List rows measured 44 px with a coarse pointer (32 px with a fine one), and six rows show. On a
   phone the details open under the whole list (`cm-completionInfo-below`, list width, `space-1` gap) and cover neither an
   option nor the query. They do cover the From/To/Step fields, which is acceptable for something the person has open.
5. **Layer scale?** Sensible: seven ordered whole numbers, gaps where new layers might go, documented in README "Layers",
   with the order enforced by `check.mjs`. Token values only. One loophole in the check (n1).
6. **Anything else changed?** No visible change in `menu-key`, `menu-silence`, `pairs-scrim`, `progress-table` or
   `skip-link` (all eight images each). Removing `overflow: hidden` from `.cm-tooltip` does not let corners or row fills
   spill out in any image I looked at.

## Findings

### M1: major. The error tooltip sits over the query well's top edge and focus ring and, on a phone, over Run query's hit area

- **Rubric:** Touch ("44px hit area with no overlap"; with a coarse pointer it covers part of Run query) and Keyboard ("a
  visible ring throughout").
- **Images:** `compare/tooltip-lint-*-1440.png` and `-400.png` (after); `compose/error-explore-lint-light-400.png`;
  `rvx-layers/shots/lint-light-phone.png`.
- **Measured:**
  - 1440: the tooltip runs y 181–207 and the well y 200–232, so the tooltip covers 7 px of the well plus its whole 4 px
    ring above.
  - 400, coarse pointer: the tooltip runs x 50–400, y 210–236, and Run query y 230–262 (hit area larger still). At Run
    query's centre, `elementFromPoint` returns `.cm-diagnostic` for y 231–235. A tap at the button's top (y 235) landed on
    the tooltip: the query did not run and the tooltip stayed open.
  - The tooltip is also flush against the right edge of the window.
- **Why major and not a blocker:** it is a transient overlay the person opened by touching the error, and most of the
  button still responds. But the change makes this tooltip visible for the first time (on `main` it was clipped to
  nothing), and gives it the popover layer without giving it the clearance the list gets.
- **Fix:** anchor the lint/hover tooltip on the well, as `anchorOnWell` does for the list. Give the hover tooltip's view the
  same `getCoords`, so it opens above the well's ring with `space-1` clearance, or below it. Cap its width at the well's
  width, or at `overlay-min * 2` inside the window gutter (see m1), so it never reaches Run query. Re-image
  `tooltip-lint` at 1440 and 400 in both themes.

### m1: minor. Lists and tooltips meet the window edge with no gutter

- **Rubric:** Detail (spacing symmetry); README: page gutter `space-4` below 640 px.
- **Images:** `compose/long-table-list-dark-400.png` (the value list's right edge is at x = 400);
  `compare/list-function-light-400.png` (after: the list and details reach the right edge, with 20 px on the left and
  0 px on the right); `compare/list-bottom-light-400.png` (after: the list's top touches the window top);
  `shots/function-dark-phone.png`; `shots/bottom2-light-phone.png`.
- **Measured at 400 px:** label, value and function lists have `right = 400`. A flipped list has `top = 0`. At these edges
  the `radius-3` corners and `shadow-overlay` are cut off.
- **Fix:** pass `tooltips({ tooltipSpace })` a rectangle that is the window inset by the page gutter (`space-4`, or
  `space-6` above `breakpoint-narrow`), read from the tokens at runtime as `anchorOnWell` already does.

### m2: minor. On a phone the details disappear when the list opens above the well and fills the room

- **Rubric:** States (partial); "does the details panel cover nothing it shouldn't" (it covers nothing, but it is gone).
- **Pages:** Explore, 400 px with a coarse pointer, both themes. Window 420 px tall with the well in the middle, or the
  window ending 30 px under the well. `shots/short-dark-phone.png`, `shots/bottom2-light-phone.png`.
- **Measured:** list `cm-tooltip-above` at y 0–182 (or 0–216). Details `cm-completionInfo-above` at y −10 to −4: 6 px tall,
  off-screen, empty. The selected `rate` shows no description. Desktop is unaffected because the details go beside the list.
- **Fix:** in `placeDetails`, when `room` is under a couple of rows, put the details on the other side of the list or
  inside the list's box at its far edge, or shorten the list's `max-height` to leave them room. Image the case.

### m3: minor. The "table" and "long table" images do not show the list over a table or a sticky column

- **Rubric:** States/evidence ("images of each state the change touches"); AGENTS.md "Compose before judging".
- **Images:** `compare/list-table-*` look the same as `list-metric-*`: the list is over the time controls and the Table
  view is not on screen. In `compose/long-table-list-*`, the list ends about 250 px above the table.
- **Note:** in the real layout the list cannot reach the table at either width (measured: list bottom 304 vs table top 521
  at 1440; 332 vs 929 at 400). The only real overlap is with a short window or 200 % zoom. I checked depth over a sticky
  cell by moving the list there by script (the list wins). There is no image of it.
- **Fix:** add an image at 200 % zoom, or with a short window, where the list or details do lie over the table's sticky
  column. Otherwise say in the review input that the overlap is unreachable and was verified by script.

### m4: minor. A phone's on-screen keyboard can hide the list (risk, not measured)

- **Rubric:** Touch parity.
- **Page:** Explore at 400 px, real phone.
- **Detail:** the list is fixed to the layout viewport, and CodeMirror's default `tooltipSpace` is the layout window.
  Current mobile Chrome shrinks only the visual viewport when the keyboard opens. With the list measured down to y 548
  and the details to y 594 in an 800 px window, the lower rows and the details are likely to sit under a typical keyboard.
  Emulation cannot show this, and I did not test a device.
- **Fix:** base `tooltipSpace` on `visualViewport` when it exists (and re-measure on its `resize`). Check on one real
  phone, or record it as a known risk.

### n1: nit. The token check accepts a layer that does not exist

- **Rubric:** Tokens / System.
- **Detail:** `lint.mjs` accepts any `var(--layer-[a-z]+)`. A test file with `z-index: var(--layer-popup)` (CSS) and
  `zIndex: 'var(--layer-popup)'` (TS) passed `check.mjs --no-render` with "0 literal values". A misspelt layer quietly
  computes to `auto`, which is exactly the depth bug this change exists to prevent.
- **Fix:** match the name against the `layer` tokens in `tokens.json`, and add a mutant.

## Out of scope (pre-existing, same before and after)

- `compare/progress-table-*`: the waiting line over the table caption reads "4 of 4 sWaiting for the query." The caption
  shows through to the left of the progress line. It is the same on `main`, so it is not this change, but it is worth a
  ticket.
- The lint diagnostics are reached by hover (or by tapping the underline on a phone). Whether a person on a phone can find
  them is a Touch parity question for another change.

## Not assessed

- **Speed** (rubric Speed row): this change touches interaction (opening the list). I was not given the author's
  measurements and did not take any. The author must attach before and after timings for input response and list open at
  both layouts.
- I did not use a real phone, 200 % zoom, reduced motion, or the floating notice and `vz-scrim` in the app. The app uses
  native dialogs, and the notice and scrim appear only in the author's synthetic `list-notice` and `list-scrim` images,
  which show the list under the scrim and over the notice, as specified.
