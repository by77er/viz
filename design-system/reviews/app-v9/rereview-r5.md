# Design re-review, round 5: dashboards and monitors

Reviewed 2026-12-05, about 04:20 to 05:30 UTC, by an independent reviewer: an agent session that did
not write the app, the design system or any of the PR files, and was not given the author's
reasoning. Findings were formed from the rubric, the running view, the author's images and my own
images and timings; the author's dispositions (`reviews/app-dashboards/PR.md` and
`reviews/app-monitors/PR.md`, "Fourth design review") were read after the findings were formed
(section "The author's claims against what I found"). The measurements and decisions in
`app/README.md`, "The fourth design review: fixes", were read first, as the brief asked, because two
of them are put to me for a ruling.

- **What was reviewed.** `app/` at `4b9b926` (no `src/` change since `f95d06e`), exported with
  `git archive` into my scratch area, built there (`npm run build`), served by `vite preview` over the
  development mock (ports 8950 and 8951, 127.0.0.1). The shared tree was not touched except for this
  file and `rereview-r5-images/`.
- **Scope.** Part 2 (dashboards) and part 3 (monitors): the state of the round-4 findings (D-B3,
  D-M3, M-B1, M-B2, n-d1 to n-d4, n-o1 to n-o6), the D-B3 measure, the D80 colour amendment, and what
  is new. Explore, Help, Settings and the palette are out of scope.
- **Ground truth.** `project/review.md` (rubric), `project/README.md` ("Responsiveness and
  feedback", "Every form factor", "Words"), `project/method.md`, `tokens.json`; `tools/speed.mjs` (its
  definitions of "the response arrives" and "end of the frame"); the session rule (SR) of
  `reviews/chart-speed/third-review.md` §4; `rereview-r4.md`; the dataviz rules the brief names
  (colour follows the entity, never its rank; categorical hues assigned in a fixed order, never
  cycled; anti-pattern "recolor-on-filter": "a reader who learned 'Acme is blue' is now misled").
- **How.** Playwright (`chromium.launch()`, headless shell), one browser job at a time under the
  shared machine lock, Cloudflare credentials removed from every command, no Cloudflare call, no
  commit. 1500 px with a fine pointer, 1500 px with touch (coarse pointer), 400 px with touch and
  `isMobile` (coarse pointer checked by `matchMedia` in every probe), both themes; 1440, 1280, 1024,
  640, 400 and 320 px and 200% zoom (750 CSS px at scale 2) for the silence menu; keyboard through the
  silence menu. Hit areas with `e2e/lib.cjs`'s `hitAreas` (point by point round each control's
  centre). Timings with the author's harness and a scratch copy of it that records more of what
  Element Timing reports (below).
- Images I cite are mine, in `rereview-r5-images/` (17 PNG files), unless an author's file is named.

## Verdicts

| Part | Verdict | Why, in one line |
|---|---|---|
| **Dashboards** | **Approve with changes** (one major, D-M4; listed in the navigation once its fix is agreed and made, no further review needed) | D-B3 resolved under the measure I rule for (`jumpPaint`): phone met in all five sessions, desktop met by SR. D-M3 resolved: a panel's eight largest are coloured on first draw. But the dashboard's colour map is built in the order the panels' answers arrive, so the same pod on the same dashboard and data takes different colours in different loads (new **D-M4**, Many series: major) |
| **Monitors** | **Approve** | M-B2 resolved at every width from 320 to 1500 px and at 200% zoom; M-B1 resolved (author 66 and 57, mine 60, against 100). No blocker, no major; minors below |

Approval of dashboards depends on my ruling for `jumpPaint` (next section). Had I ruled for
`jumpGap`, dashboards would be **rejected** on D-B3 at the phone layout (five of five sessions over,
101 to 127; pooled 111 by the author's three); what would meet it is given below.

## Ruling: which measure decides D-B3 (asked of me)

**Ruling: `jumpPaint`, the paint of the jumped-to chart as Element Timing reports it, decides the
row. `jumpGap` is reported beside it and is not a pass or fail of this row.**

Why:

1. **The row names the paint.** Read as round 4 read it, D-B3's row is "a panel that comes into view
   answered is painted within 100 ms of coming into view" (budget row "Receives a result: Paint it").
   Element Timing's `renderTime` is the time the frame containing the element was presented: the
   moment a person sees it. `tools/speed.mjs` says of its own proxy that the posted task "runs after
   its style, layout and paint": the posted task is a stand-in for the paint, valid when nothing else
   is queued. Here something is: other panels' answers, each drawing a chart off screen (40 to 90 ms
   at 4x). Those tasks run after the frame that shows the panel; the person already sees it. Each of
   those answers is judged by its own "receives a result" row, from its own arrival.
2. **It is the definition round 4 accepted.** Round 4 took Event Timing's next paint for "show" on
   the press rows, on the condition that the state was in the page before the frame, checked per run.
   Element Timing reports the same kind of time (a presentation time) for the same reason.
3. **The condition holds, and I checked it rather than take it.** The author's `jumpPaint` is the
   *first* Element Timing entry of the chart's text after the jump. That would flatter the row if the
   legend painted a frame before the plot, or if some text had painted before the jump. My scratch copy
   of the harness (`measure-rv5.cjs`: the plot's labels marked apart from the legend cells, and the
   first, last and plot-only entries kept) shows, in 80 of 80 runs (two sessions, both layouts): every entry of the chart (40 text
   elements on the desktop, 18 or 19 on the phone; 13 and 9 or 10 of them the plot's labels) has the same
   `renderTime`, so first = last = plot; no entry precedes the jump; the chart was drawn in the jump's
   task in every run (`jumpDeferred` 0 in every session), and no other answered chart was in view without a plot
   (`jumpInView` 0). The frame Element Timing reports is the frame that shows the whole chart. In some
   runs it is up to 19 ms *later* than `jumpGap` (the author's S2 to S4: `jumpGap − jumpPaint` from
   −19 to +180 ms): the presentation follows the main thread's part of the frame, which is what a paint
   time should do.
4. **Conditions, as in round 4.** (a) Valid only while the chart is drawn whole before the jump's
   frame; the harness should keep the check that every entry shares one time and none precedes the
   jump (my copy does; the author's does not yet). (b) The system's owner should adopt a paint-time
   end point in `tools/speed.mjs`, or say no; round 4's request for Event Timing is still open
   (nothing in `design/` or `project/` records an answer). (c) The time `jumpGap` adds is real main-
   thread work after the frame. An input in that window waits for it. That is the INP row (200 ms),
   which nobody has measured for a tap during a dashboard's load. `jumpGap`'s worst run is 215 ms,
   phone (author S2): that is the follow-up, not this row.

**The row by `jumpPaint`, under SR.** p75 ms (runs over 100 of 20).

| Layout | S2 (author) | S3 (author) | S4 (author) | R1 (mine, 04:33) | R2 (mine, 05:09) | By SR |
|---|---|---|---|---|---|---|
| desktop | 59 (4) | 72 (5) | **110** (6) | 61 (2) | 70 (5) | **Met**: S2 and S3 agree, which decides it (SR 3); S4 is reported and does not reopen it. Both of mine agree with S2 and S3. Pooled S2 to S4, 97 (my count, `ceil(0.75 n) − 1`; the author prints 99) |
| phone | 52 (0) | 69 (3) | 47 (0) | 31 (0) | 53 (0) | **Met** in every session |

The desktop row is bimodal (author's sessions: 13 to 16 runs at 37 to 72 ms, then 4 to 7 at 97 to
148 ms; mine the same shape), and its 75th percentile falls at the seam. It is met, by the rule; it
is not comfortably met. A real device can put it either side.

**If `jumpGap` were the measure** (it is not): desktop S2 104, S3 100, S4 98, R1 94, R2 109 (S2 and S3
disagree, S4 third, pooled 102: not met); phone S2 106, S3 111, S4 108, R1 101, R2 127: **not met** in
any session. What would meet it is not a faster frame but a
quieter queue behind it: draw a chart that is near but not in view at a priority below rendering and
input (after the next frame, one chart per task, for instance `scheduler.postTask` with background
priority, or a yield before each such draw), so the frame's own posted task, and any tap, run before
the off-screen draws; or make each draw cheaper (the chart's C1) or read bodies off the main thread
(`api/matrixWorker.ts`). Then measure `jumpGap` again by SR, and a tap's INP during the load.

**Not asked, raised by the author ("What is left"): from `responseEnd`, an on-screen panel paints
about 250 ms after its last byte on the desktop** (`paintWorstOnNet` 266 in S3 and S4; the round-3
build 274 and 250). I do not rule on this one, and say why the two questions differ. "Paint" names one
event, and `speed.mjs`'s posted task is by its own description a proxy for it, so a more direct
measure of the same event can stand in. "It arrives" has two readings: the browser has the bytes
(`responseEnd`), or the page has read them; `speed.mjs` chose the second (the time a copy of the body
is read on the page's main thread, its `response` measure), and every review has judged this row that
way. Changing the start point changes what every view's row means. It is the system owner's decision,
and it should be made: by `responseEnd` the dashboards' desktop on-screen row fails, in this build and
in the round-3 build alike, and would reopen a blocker. `speed.mjs` has no case in which several
answers arrive together, so the system's fixture cannot see this queueing at all.

## The D80 colour amendment (asked of me)

**Verdict: accept the rule's two parts; reject it as written, on its order. Amend it so the
dashboard's map is given in a fixed order (D-M4).**

What it gets right:
- **A panel's eight largest are coloured on first draw** (by the chart's own rank). This is the
  system's Chart consequence ("on first load the eight largest are coloured, by size") and the
  rubric's "Were the coloured series the largest when they took their colours?". Seen: "Memory by
  pod" colours its eight largest (coloured maxima 417 to 850 MiB; Other 274 to 365), no note says a
  series in Other is larger, and "Colour the eight largest" is not offered (`D-M4-pods-normal-order-
  1500-light.png`; author `08-dashboard-*`). D-M3 is resolved.
- **Colour follows the entity where it can.** Six of the eight pods coloured in both CPU and Memory
  keep one colour across the two panels; the four services keep theirs across Requests, Errors and p95
  latency. Within a panel a hue is never used twice, and after first draw the chart's own rules hold
  (no survivor repainted).

Where it fails the dataviz rules:
- **"Hues are assigned in a fixed order."** The dashboard's map is written by whichever panel of a
  group draws first, and since round 4 a panel draws when its answer arrives. So the slot an identity
  takes is set by network order. Measured (D-M4): the same dashboard, data and range, in two fresh
  tabs, one with the CPU panel's answer held 2.5 s: orders-3e6b8-w4ypj is slot 1 (blue) in one and
  slot 4 (purple) in the other; checkout-6b7f9-x2k4p slot 2 and slot 8; seven of the eight CPU pods
  change colour. Within one tab it is stable (session storage); across tabs, reloads in a new tab, and
  people, it is not. That is the anti-pattern the rule exists for: a reader who learned "w4ypj is
  blue" on one screen is misled on another.
- **"Colour follows the entity, never its rank": two slots per panel name two pods on one page.** When
  all eight slots of a group are owned (12 pods, 8 slots), a series without a slot takes "the lowest
  free" one, whose owner is in the same panel's Other. So on "Services overview", side by side, the
  dashed brown line is checkout-6b7f9-c5jtn in CPU and catalog-9c4d2-7hwlr in Memory, and the dashed
  purple line auth-5f8a1-q9xgc and orders-3e6b8-g8czt. This is the price of colouring each panel's
  eight largest with only eight hues, and I accept it: the alternative (a hue never reused for another
  identity) puts a panel's largest series in Other, which is D-M3. But it should be said where it
  happens (minor n-d5 below).

Amendment text I would accept (for the owner; the author drafts): "… A dashboard gives slots to
identities in the panels' page order, not in the order their answers arrive: a panel's first draw
uses only the slots that panels above it of the same group have given, … " together with one of the
implementations under D-M4. The "would change if" column should add: "a dashboard whose slot
assignment cannot be made independent of answer order without delaying a panel's first paint".

## State of each round-4 finding

### Dashboards

| Finding | State | What I saw (running view at `4b9b926`) | Image |
|---|---|---|---|
| D-B3 a panel jumped to during the load is empty for 200 to 460 ms | **Resolved** (by `jumpPaint`, ruled above) | Desktop p75 59 to 110 by session, mine 61 and 70; phone 47 to 69, mine 31 and 53; three to four times quicker than round 3 in every pair. The jumped-to chart is drawn in the task its answer arrives (every run of both my sessions) and painted whole in the jump's frame. No screenshot can show the gap; the runs are in my scratch records and summarised here | (timings) |
| D-M3 a panel's largest series can start in Other | **Resolved** | "Memory by pod" colours its eight largest on first draw, in normal and reversed answer order; no note, no "Colour the eight largest" | `D-M4-pods-normal-order-1500-light.png`, `D-M4-pods-cpu-answer-late-1500-light.png` |
| n-d1 meta mid-head | **Resolved** | "every 30 s · updated just now" ends at each panel's right edge, the stats and every panel at 400 px | `D-full-top-1500-light.png`, `D-full-top-400-coarse-dark.png` |
| n-d2 heatmap words | **Half** (as the author says) | "12 buckets" fixed; "5ms", "/s" left | author `13-dashboard-text-*` |
| n-d3 text words differ | **Resolved** | Pod capacity's text: "Revision 1, changed 2 Nov 08:01 by Lee.", the page's words | author `13-dashboard-text-light-1440.png` |
| n-d4 note one line low | **Not fixed** (left) | | |
| d2, d4 (round 3) | Not fixed (the system's) | | |

### Monitors

| Finding | State | What I saw | Image |
|---|---|---|---|
| M-B2 silence menu past the right edge | **Resolved** | Menu right edge / window: 1389/1500, 1329/1440, 1169/1280, 913/1024, 529/640, 639/750 at 200% zoom, 221/320; `data-align="end"` each time, its right edge 4 px inside the button's; at 400 px fine pointer it opens left-aligned and fits (146 to 358); coarse pointer under 640 px the sheet. Page scroll width equals the window at every width with the menu open. Both themes. Keyboard: Enter opens it with focus on the chosen "1 h", Tab moves through "4 h" and "Silence for 1 h", Escape closes it and returns focus to "Silence…", ring visible throughout | `M-B2-menu-1500-light.png`, `-1500-dark.png`, `-zoom200-light.png`, `-320-fine-light.png`; author `05-silence-menu-*` |
| M-B1 chart paint after its answer, desktop | **Resolved** | `firstPaintNet` (from the answer's last byte, stricter than round 4's measure): author S3 66, S4 57 (two sessions agree: met by SR); mine 60 (median 56, worst 102; 1 of 20 over; load 1.61 to 2.30). Phone 87, 67 | (timings) |
| n-o1 "while someone has it" when silenced | **Resolved** | "no repeats while it is silenced (until 05:32)" | `M-silenced-undo-1500-light.png` |
| n-o2 actions move when a notice appears | **Not fixed** (left) | Seen again: Acknowledge, Silence… and Refresh move from the head's right to under the state line | `M-ack-refused-1500-light.png` |
| n-o3 done state takes a row at 400 px | **Not fixed** (left) | "Silence…" moves from (142, 310) to (16, 354) when Acknowledge is pressed | `M-acknowledged-400-coarse-dark.png` |
| n-o4 "Nothing changed" twice | **Resolved** | "… nothing was changed (unavailable with HTTP 503). It is still not acknowledged." | `M-ack-refused-1500-light.png` |
| n-o5 "Changed: Last changed by"; "Went > 2%" | **Resolved** | "By key:lee, 2 Dec 04:32"; "Went above 2% (8.3%). Pending for 5 min." | author `03-monitor-firing-light-1440.png` |
| n-o6 marker label at 200% zoom | **Not fixed** (the chart's) | | |
| o4, o8 (round 3) | Not fixed (the system's Notice; the mock) | o8: "Firing since 03:47" while the value has read 0.4% for 35 minutes | `M-firing-1500-dark.png` |

No earlier finding regressed.

## New findings

### Blockers

None.

### Majors

**D-M4. The same series takes different colours in different loads of the same dashboard: the
dashboard's colour map is assigned in the order the panels' answers arrive.**
- Rubric: Many series ("does every series on screen keep its colour"; "does the same narrowing give
  the same colours as a query edit and as a dashboard filter": colour is meant to be a function of
  what is shown, not of how it got there): major (no colour names the wrong series within a screen; the
  legend is right). Dataviz: categorical hues "in fixed order"; anti-pattern "recolor-on-filter".
- What a person sees: two on-call engineers open "Services overview" for the same range. On one
  screen orders-3e6b8-w4ypj, the pod whose CPU spikes, is the blue solid line; on the other it is the
  purple solid line, and the blue line is orders-3e6b8-n1sfh. "The blue pod" means two different pods.
  The same happens to one person who opens the dashboard in a new tab.
- Step: fresh context, `/dashboards?id=services_overview` with the fixed range; read the chart maps
  (`vz-series8:dashboard:services_overview:*`) once every panel has drawn. Twice as loaded: identical.
  Once with the CPU panel's `query_range` held 2.5 s (Playwright `route`), so Memory draws first:
  CPU's slots w4ypj 1→4, x2k4p 2→8, d6nfb 3→2, t2vbm 4→6, c5jtn 5→3, n1sfh 6→1, m8qvz 8→5 (q9xgc
  stays 7); Memory's change likewise. The service and route panels kept their slots in that run:
  their answers were not reordered.
- Where: any dashboard with two panels of the same label group whose answers can arrive in either
  order (on a real network, any). The map has been seeded at a panel's first draw since D-M2 (round 3,
  `colours.seed` called from the panel's render at `3bed27a` too); round 4's drawing of every near
  chart on arrival ties it to answer order directly.
- Images: `D-M4-pods-normal-order-1500-light.png`, `D-M4-pods-cpu-answer-late-1500-light.png`.
- Smallest change (the author picks one, and the amendment's text says which):
  (a) **page order for the map, not draw order**: hold a panel's first draw (its place stays
  reserved) until every panel above it of the same group has answered or failed, so the map is always
  written in page order. This can hold a panel's first paint behind an earlier panel's answer, so
  measure "receives a result" after it; or
  (b) **re-seed what nobody has seen**: a panel lower on the page that answers first and is off screen
  is drawn with provisional slots, and re-seeded in page order once the panels above it of the same
  group have answered, before it is first painted on screen (a chart no one has seen may change colour
  without breaking "a series on screen keeps its colour"). Only panels that were on screen together
  before the earlier answer came keep an order-dependent map; say so in the amendment.
  Either way add a check to `dashboards.cjs` that loads the dashboard twice with the answers in
  opposite orders and requires the same slots, and run it against a mutant that seeds in draw order.

### Minors

| # | Rubric row | What a person sees | Where | Image | Smallest change |
|---|---|---|---|---|---|
| n-d5 | Many series / Charts | On one page, the dashed brown line is checkout-6b7f9-c5jtn in "CPU by pod" and catalog-9c4d2-7hwlr in "Memory by pod" beside it; the dashed purple line is auth-5f8a1-q9xgc in one and orders-3e6b8-g8czt in the other. Nothing says that a colour names a different pod here than in the panel next to it; a reader matching lines across the Pods row by colour (the point of D-M2) is wrong for two of eight | Pods row of "Services overview", both themes and widths | `D-M4-pods-normal-order-1500-light.png`, `D-pods-1500-dark.png` | The legend note under the panel: "2 colours here name other pods than elsewhere on this dashboard" (or mark the two legend rows); or prefer, for a series without a slot, a free slot whose owner is in no panel of the dashboard at all, before one whose owner is in this panel's Other |
| n-o7 | Speed (press row, 50 ms) / Feedback | The monitors list adds a long task on purpose: once idle, a hidden chart is drawn and removed (about 50 ms at 4x CPU, 12 ms without). A press that lands in it waits for it. The 75th percentile of the list's press shows no cost (author: paired 0 and −8), but a press measured inside that task has not been timed | monitors list, within about 2 s of it drawing | (code: `src/charts/warm.ts`) | Time a press that lands in the warm-up (start the press from the idle callback); if its input delay passes 50 ms, split the warm-up or start it only after the first pointer movement |
| n-o8 | Touch (an overlay, not two targets) | With a coarse pointer at 700, 1024 and 1500 px, the open silence menu lies 2 px into the hit area of "Acknowledge" (118 x 42) and of "Silence…" (84 x 42): a tap 5 px under Acknowledge with the menu open lands on the menu and does nothing. Before M-B2's fix the menu opened to the right and did not reach Acknowledge. An open menu covers what is under it by design (it covers the runbook link too), so this is not the Touch row's blocker; it is the Menu's gap being smaller than a coarse control's hit extension | monitor page, coarse pointer above 640 px, menu open (probed at 700, 1024, 1500) | `M-menu-over-acknowledge-1500-coarse-light.png` | For the system's Menu: open the menu at least the hit extension (6 px) below the opener with a coarse pointer |

Not findings, for the author and the owner:
- The images are not composed before and after pairs (AGENTS.md "Design changes" 3 asks for them
  under `reviews/<change>/compare/`); the round-3 images are in git at `8dd30dc`. I compared by eye
  where the author points (`08`, `13`; `03`, `05`, `06`, `08`). That is a gap in the pull request's
  materials, as in round 4, not in the views.
- `notifyManager.setScheduler(queueMicrotask)` changes when React Query notifies for every view, not
  only monitors. The e2e suites pass on it; I did not look for an effect in Explore.
- The `[D-B3]` check needed its idle callbacks held to have teeth (the author's first mutant survived
  and was then caught). Reported, not hidden; I agree with the fix.

## Timings (measured here)

My sessions: one build (`4b9b926`, no anchor: these give absolute figures, no paired differences),
20 runs, 4x CPU, Fast 4G, 4 cores, the 1-minute load with every run; no sample above 4.

| Session | When (UTC) | Rows | Load | Calibration |
|---|---|---|---|---|
| R1 jump desktop / phone | 04:33 to 04:37 | `jumpPaint`, `jumpGap` | 1.05 to 1.90 | 312, 314 ms |
| R1 monitors desktop | 04:43 to 04:45 | `firstPaintNet`, `viewChange` | 1.61 to 2.30 | 394 ms |
| R2 jump desktop / phone | 05:09 to 05:16 (waited 30 min after R1; then for the lock) | `jumpPaint`, `jumpGap` | 1.46 to 2.65 | 299, 342 ms |

| Row (limit) | Layout | R1 p75 (median, worst; over 100) | R2 | Author |
|---|---|---|---|---|
| D-B3 `jumpPaint` (100) | desktop | 61 (46, 149; 2) | 70 (48, 122; 5) | S2 59, S3 72, S4 110 |
| | phone | 31 (28, 78; 0) | 53 (29, 82; 0) | 52, 69, 47 |
| D-B3 `jumpGap` (not the measure; reported) | desktop | 94 (81, 158; 4) | 109 (92, 146; 7) | 104, 100, 98 |
| | phone | 101 (88, 154; 6) | 127 (104, 166; 12) | 106, 111, 108 |
| Monitors chart, `firstPaintNet` (100) | desktop | 60 (56, 102; 1) | | S3 66, S4 57 |
| Monitors opens, `viewChange` (100) | desktop | 64 (64, 88; 0) | | 72, 56 |

## The author's claims against what I found

Read after the findings above were formed.

| Claim | Holds? |
|---|---|
| D-B3: "nothing a person sees changes" by the three parts | Yes for what is drawn (identity 28 of 28 is the author's; I did not rerun it). The order of drawing does change, and with it the dashboard's colours: D-M4 |
| D-B3: by the paint, phone met in all three, desktop in two of three, pooled 99 | Yes (my pooled count is 97 by `ceil(0.75 n) − 1`). My sessions agree |
| D-B3: `jumpPaint` is "the frame itself" | Yes, checked: first = last = plot entry in every run; none before the jump |
| D-M3 fixed by the lead's rule | Yes for what D-M3 named. The rule's order is D-M4 |
| M-B2 fixed | Yes, every width and zoom, both themes, keyboard. One side effect at coarse pointer (n-o8) |
| M-B1 met (66, 57) | Yes; mine 60 |
| n-o1, n-o4, n-o5, n-d1, n-d3 fixed; n-d2 half; n-d4, n-o2, n-o3, n-o6 left | Yes, as stated |
| "Which definition decides is the re-reviewer's" | Ruled above: `jumpPaint`, with conditions |

## What I checked

- Composed screens, both themes: "Services overview" in full at 1500 px fine and coarse and 400 px
  coarse (top, Pods row, Detail), "Pod capacity" (heatmap, note, error and empty panels), a dashboard
  that does not exist, the dashboards list's error and first run; the monitors list, a firing monitor,
  Acknowledge, Silence for 1 h with Undo and the undo, a refused Acknowledge (503), the monitors
  list's error, an empty tenant, a monitor that cannot be evaluated. 200% zoom for a dashboard (three
  scroll positions) and a monitor: no sideways scroll.
- Hit areas, coarse pointer: dashboards at 400 px (two scroll positions) and 1500 px, the monitors list
  and a monitor at 400 px and 1500 px: none under 44 px, none covered, except with the silence menu
  open (n-o8). One "Min" sort button read 43 x 45 at 1500 px once; probed pixel by pixel at the
  window's centre it is 44 x 44, so it is not reported (Explore's reads 43 wide the same way; out of
  scope, and at the probe's 1 px resolution).
- Keyboard through the silence menu (above). Not re-checked: the rest of the tab order (round 4).

## What I did not check

- A device, Safari, Firefox, a screen reader by ear; reduced motion (round 4 checked it; nothing in
  this change moves).
- `npm test`, `tsc`, the e2e suites and the mutants (the author's; not rerun). Identity of the drawn
  charts (the author's).
- The `paintWorstOnNet` row in my own session; the dashboards' other speed rows (unchanged code paths
  and the author's S3, S4 agree with round 4); `viewChange` at the phone layout for monitors.
- A dashboard taller than ten screens (none on the mock).
- An input during a dashboard's load (the INP the `jumpGap` time would show up in).

## Housekeeping

- Written in the repository: this file and `rereview-r5-images/` (17 PNG files, 824 KB). I made no
  commit and no push, and no Cloudflare call. While I worked, another agent's snapshot committed my
  draft of this file and the images as `274cd73` ("Work in progress: fifth design re-review … (draft)");
  the file on disk is the final text, and differs from that commit.
- My scratch copy (`git archive` of `4b9b926`), its build, the scratch harness copy and the records
  are in my scratch area. Every mock and preview I started was stopped by the scripts that started
  them; every browser job and the build ran under the machine lock, one at a time.
