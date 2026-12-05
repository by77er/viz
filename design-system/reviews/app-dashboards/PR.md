# app: dashboards, read-only (images for design review)

**Status: rejected by the re-review (`../app-v9/rereview.md`, part 2); fixed, awaiting a re-review.** The dispositions are at the end ("Third design review"). These are the composed images of the app's new dashboards views, for
an independent design reviewer. This file says what is shown and how it was made; it does not
judge it. What the views do, what they leave out, how they were tested and measured is in
`app/README.md`, "Dashboards, read-only".

## What the change is

Two views of the web app (`app/src/dashboards/`), both read-only:

- **`/dashboards`**: the tenant's dashboards: name, intent, tags, owner, last change and by
  whom, with a search and a tag filter.
- **`/dashboards?id=<id>`**: one dashboard: title and intent, the time range (Explore's own
  controls), its variables as controls, its panels in the spec's layout. `timeseries` panels
  are the design system's chart, `stat` panels `vz-stat`, `table` panels `vz-table`; a
  `heatmap` or `text` panel is shown as its title, a sentence saying this kind is not drawn
  yet, and the dashboard model's text digest. Every drawn panel has a "Text form" disclosure
  and an "Open in Explore" link.

"Dashboards" was added to the navigation and to the command palette. Nothing under
`design-system/` was changed; the views use the system's tokens and component classes
(`npm run check:tokens` passes: no literal colour, length, duration or opacity in `app/src`).
`app/src/app.css` gained five rules, each a layout rule with token values only; what the
views needed and the system lacks is listed in `app/README.md`, "Needed from the design
system (dashboards)".

## The person and the question

Someone on call wants to open their service's dashboard and read, panel by panel, whether it
is healthy over a time range. On the list they are looking for the dashboard by name or by
what it is for.

## The images

**Remade 2026-11-28 11:18 UTC from the merged build** (commit `67d9d73`: the app's fixes for the
second review, the chart speed change and the monitors view): the navigation now has "Monitors", which
is the only difference from the earlier set apart from times shown while waiting and the palette's
anti-aliased edges (compared pixel for pixel before replacing them).

`node app/e2e/dashboards-shots.cjs` wrote them from the built app on the development mock
(synthetic data; the yellow-marked banner at the top of every image says so and is the
app's, not part of this change). Each state is captured in both themes at 1440 px (mouse) and
at 400 px (touch emulation: coarse pointer), so each name below is four files:
`<name>-light-1440.png`, `<name>-dark-1440.png`, `<name>-light-400.png`, `<name>-dark-400.png`.
Every image is the whole page at device scale 1, stored with a 256-colour palette that holds
every token colour exactly (`app/e2e/encode-review-images.py --flat`; as captured the sixty
were 10.3 MB, stored 3.3 MB): flat colours and text are exact, the anti-aliased edges of
lines and letters are the nearest of the palette's colours. The dashboards are shown over a fixed range, 18 Nov 2026 09:30 to 12:30 UTC, so
two captures draw the same data; the 12-minute rise in checkout's errors and latency at
09:40 and the gap in one pod's CPU line at 10:50 are in the mock's data. `images.json` lists
every file with its size and the page height.

| Name | What is shown |
|---|---|
| `01-list` | The list: four dashboards, by name |
| `02-list-filtered` | The list searched for "capacity": one of four |
| `03-list-empty` | Empty: a search and tag that match no dashboard |
| `04-list-first-run` | First run: a tenant with no dashboards (the list's answer replaced by an empty one) |
| `05-list-error` | Error: the API answered 500 for the list (the answer replaced by control's 500 problem) |
| `06-list-waiting` | Loading: the list about 0.9 s into a slow answer. Nothing is shown before 0.4 s |
| `07-list-no-permission` | No permission: a key with the `read` scope and no dashboards scope |
| `08-dashboard` | A full dashboard, "Services overview": twelve panels (four stats, six charts of 4 to 36 series, two tables) |
| `09-dashboard-variables` | A dashboard with variables: Service (a query variable, a select) set to orders, Status (an enum, a segmented control) set to 500; the first chart's "Text form" open |
| `10-dashboard-panel-states` | Panel states on one dashboard ("Pod capacity", an explicit grid): a heatmap and a text note (kinds not drawn), a query the API refuses (the panel's error), a query that matches nothing (the panel's empty state), beside a chart of 12 series and a stat |
| `11-dashboard-waiting` | Waiting on a new range: "6 h" was pressed and the API is slow; about 2.6 s in, every panel keeps its previous answer, its head says "Showing the previous range", and the waiting line offers Cancel |
| `12-dashboard-first-load` | Waiting on a first load: "Services overview" opened from the list on a slow API, about 1.6 s in (its own range, the last 3 h): the panels' places are reserved and each says what it waits for |
| `13-dashboard-text` | The whole dashboard as text (the dashboard model's digest), with the panel that failed named as not in it |
| `14-dashboard-missing` | Error: an address with an id no dashboard has |
| `15-dashboard-fragments` | A dashboard made of one fragment used twice, each under its row's heading |

## What the images do not show

- Hover, pressed and focus states of the controls (they are the system's own classes, unchanged).
- 200% zoom, greyscale, and a real phone: 400 px is Chromium's touch emulation.
- The 60 s stop of a panel's wait, a cancelled panel, a panel after "Run this panel again", a
  spec the model refuses, and a variable whose values cannot be listed: these states exist
  and are checked by `app/e2e/dashboards.cjs` or the unit tests, and are not imaged.
- Before and after: these are new views, so there is no "before".
- At 400 px the navigation scrolls sideways (the system's rule for a strip); the images show
  its start.

## Third design review: dispositions (2026-11-28)

The re-review (`../app-v9/rereview.md`, part 2) rejected this view. Each finding, what was done,
and where the check that fails without it is. The author's account in full is `app/README.md`,
"The third design review"; this list does not judge the result. Images remade: see "Images of
the third review" below.

| Finding | Disposition |
|---|---|
| **D-B1** agent content unmarked | Fixed. While the dashboard's last change is an agent's, every word of its spec is marked where it is read, by Claim's pattern: the head's title and intent inside the agent's rule (`vz-agent`) under Claim's provenance line (`vz-claim-by`: "Agent's dashboard, written by incident-agent" and `vz-status` "Not verified", the unknown dash); each panel title ruled; each explanation ruled and reading "Agent: … Not verified."; a stat's thresholds on a ruled line "Agent's thresholds: … Not verified."; the list's Intent cell ruled with "Agent: … Not verified."; the text forms say the same. Nothing can be confirmed in a read-only app: a person's next revision lifts it. Images `01-list`, `09-dashboard-variables`. Checks `[agent]` in `app/e2e/dashboards.cjs` |
| **D-B2** panels painted late; waiting state late | Fixed in the code, measured: `app/README.md`, "Speed (third review)" (before and after alternating, paired differences, two sessions 31 min apart). Final build, 75th percentile, measured here: a panel on screen painted 62 to 73 ms after its answer (desktop), 40 to 48 (phone); every panel waiting 48 to 64 ms (desktop), 72 (phone) after the press on a range (before: 120 to 152). **Not met if the row means every panel of the page**: a chart off screen is now painted when the page is idle, 394 to 502 ms after its answer, unseen. A chart off screen waits in its reserved place (the height it draws) until its panel nears the viewport or the page is idle; the press on a range marks every panel waiting in its own task. Nothing a person sees changes. Checks `[speed]` |
| **D-M1** raw Markdown digest | Fixed. The heatmap's buckets are the system's table (bound with its unit; Last, Lowest, Highest with the unit in the head; no outlier notes, no capitals); the note's Markdown is text (strong words in weight); each panel's text form and the dashboard's Text are sentences in the page's units and dates, every series, wrapped at the measure; the model's digest is only "Copy the digest for an agent". Images `10-dashboard-panel-states`, `13-dashboard-text`, `09-dashboard-variables` (a text form open). Checks `[text]` |
| **D-M2** one service, three colours | Fixed as a proposal for the system's owner (`app/README.md`, decisions): one map per dashboard by series identity (labels without `__name__`, grouped by label names), handed to each panel's chart before its first draw. Image `08-dashboard`. Check `[colour]`, unit `colours.test.ts`. Needs C1 from the chart (an input for a starting map) |
| d1 thresholds unnamed | Fixed: "Thresholds: above 2% (warning) and above 5% (critical)." |
| d2 baselines in a row | Follow-up: the system's Panel (C3) |
| d3 which previous range | Fixed: "Showing 18 Nov, 09:30 to 12:30, the previous range". Image `11-dashboard-waiting` |
| d4 summary without marker | Follow-up: the system's `vz-details` (C4) |
| d5 "Nothing was changed" twice | Fixed. Image `05-list-error` |
| d6 first run as a list of one | Fixed. Image `04-list-first-run` |
| d7 two readings of an empty panel | Fixed: one sentence; the explanation above says what nothing means |
| d8 no way to see the cut rows | Fixed: "Show 4 more" |
| d9 placeholder | Fixed: none |

### Images of the third review

Remade 2026-11-28 15:12 UTC by `node app/e2e/dashboards-shots.cjs` from a build of this change in a worktree of
`6c76fc4` (the committed chart, not the chart another builder is changing), encoded with
`app/e2e/encode-review-images.py --flat`, and compared pixel for pixel with the images they
replace. Changed and replaced: `01-list`, `04-list-first-run`, `05-list-error`, `06-list-waiting` (its seconds only), `08-dashboard`, `09-dashboard-variables`, `10-dashboard-panel-states`, `11-dashboard-waiting`, `12-dashboard-first-load`, `13-dashboard-text`, `15-dashboard-fragments`. Identical: `02-list-filtered`, `03-list-empty`, `07-list-no-permission`, `14-dashboard-missing`. The table of states above still says
what each image shows; where a state's words changed, the dispositions say how. Not imaged: the
panels' text forms open (one is, in `09`), the colour map across panels other than in `08`.

## Fourth design review: dispositions (2026-12-05)

The re-review round 4 (`../app-v9/rereview-r4.md`, dashboards) rejected this view on one speed row.
Each finding and what was done; the author's account in full, with the sessions, the paired
differences and the load, is `app/README.md`, "The fourth design review". This list does not judge
the result: no one who wrote the change reviewed it.

| Finding | Disposition |
|---|---|
| **D-B3** a panel scrolled into view while the dashboard loads stays empty (blocker) | Fixed in the code, measured by the reviewer's method (`app/e2e/measure-dashboards.cjs --jump`: the moment the lowest chart is answered, a jump to it). Every chart within ten screens of the window is drawn when its answer arrives (so the chart jumped to is drawn when the jump happens); a chart drawn more than a screen off screen is laid out in its answer's task, so the jump's frame only paints; an answer that arrives between a jump and its frame draws a chart that frame will not show only after it. Charts further than ten screens wait in their reserved place and are drawn as they come near, when idle, or in the frame that brings them into view. Measured in three sessions of the final build (S2, S3, S4, 20 pairs each against the round-3 build), p75: **by the chart's paint (Element Timing), phone 52, 69, 47 ms (met in all three), desktop 59, 72, 110 (met in two; pooled 99)**; **by the harness's posted task (`jumpGap`), phone 106, 111, 108 (over in all three), desktop 104, 100, 98 (pooled 103)**. Every `jumpPaint` pair and all but two `jumpGap` pairs (of 60 each per layout) quicker than round 3, three to four times at p75. Which definition decides is the re-reviewer's; both definitions of "the frame" and the numbers are in `app/README.md`, "Speed (fourth review)". Checks `[D-B3]`, `[speed]` (2), `drawSoon.test.ts` |
| **D-M3** a panel's largest series can start in Other (major) | Fixed by the lead's rule, an amendment to D80 (text in `app/README.md`, "Decisions (fourth review)"): a panel's eight largest are coloured; each keeps its dashboard-wide colour when that colour is free in the panel, else the next free one; nothing larger than a coloured series is in Other. "Memory by pod" now colours its own eight largest; the chart's note about Other does not arise on a first load. Image `08-dashboard`. Checks `[D-M3]`, `colours.test.ts` |
| n-d1 the meta floats mid-head | Fixed: it keeps to the panel's right edge when it wraps. Images `08-dashboard` (the Health row), every panel at 400 px. Check `[n-d1]` |
| n-d2 heatmap words | Half fixed: the text form counts buckets ("12 buckets"), not "series in s". **Left:** "5ms"/"2.5s" without a space, "/s" for req/s, a unit wrapping alone at 400 px |
| n-d3 the text's words differ from the page's | Fixed: "Revision 1, changed 24 Nov 16:12 by Dana."; "No series matched. Nothing matched this panel's query from … to …". Image `13-dashboard-text` |
| n-d4 a text note's body starts a line low | Left |
| d2, d4 (round 3) | Still the system's follow-ups (Panel, `vz-details`) |

**Images remade (2026-12-05 04:06 UTC)**, both themes, 1440 and 400 px, replacing the round-3 ones
(those are in git at `8dd30dc`). To look at for this round: `08-dashboard` (n-d1, D-M3), `09`, `10`,
`11`, `15` (the meta at the head's right edge), `13-dashboard-text` (n-d2, n-d3). Speed, mutants,
identity and suites: `app/README.md`, "The fourth design review". This list does not judge the
result; the re-review does.

## Fifth design review: dispositions (2026-12-05)

The re-review round 5 (`../app-v9/rereview-r5.md`) approved this view with changes, on one major
(D-M4), and ruled that `jumpPaint` decides D-B3, on conditions. Each finding and what was done; the
author's account, with the sessions and the mutants, is `app/README.md`, "The fifth design review".
This list does not judge the result: no one who wrote the change reviewed it.

| Finding | Disposition |
|---|---|
| **D-M4** the colour map depends on the order the answers arrive (major) | Fixed by the review's option (b), "re-seed what nobody has seen": the dashboard gives slots in page order. A panel that answers before the panels above it is drawn at once with provisional colours and coloured again in page order once they have answered: not drawn, it takes the page-order map; drawn and never on screen, its chart is drawn again with it (one per task, never between a scroll and its frame); seen, it keeps what it showed. No panel's first draw waits. Evidence: `dashboards.cjs` `[D-M4]` loads the dashboard in two fresh tabs, the second with "CPU by pod" held 2.5 s (Memory answered first, checked), and requires identical legend slots in every timeseries panel: passes; unit tests in `colours.test.ts`; two mutants (seed in answer order; keep provisional colours on an unseen chart), both killed by both. The jump and first-paint rows after it are in `app/README.md` ("Speed (fifth review)"). Image `08-dashboard` (the normal order; the reversed order is compared by its slots in `[D-M4]`, not by image) |
| The D80 amendment | Rewritten to say page order, with the review's "would change if" added; entered in `design/DECISIONS.md` as an amendment to D80 (with the pull request that lists the views) |
| D-B3 ruling, condition (a) | The harness keeps the check: plot labels marked apart from legend cells, first, last and plot-only paint times and the count before the jump per run, `jumpOneFrame` counted per build: 20 of 20 in every layout and session, both builds |
| D-B3 ruling, conditions (b) and (c) | (b) is the system owner's (a paint-time end point in `tools/speed.mjs`), open; (c), INP for a tap during the load, not measured, left as the review says |
| n-d5 a hue names different series in different panels | Fixed by the review's first option: under the legend of a panel whose colours name other series on the dashboard, "2 colours here name other series elsewhere on this dashboard." "Memory by pod" says it (2, its slots 5 and 7, as the review found), CPU and the service panels do not. Check `[n-d5]`; two mutants killed. Image `08-dashboard` |
| n-d2 (half), n-d4 | Left, as in round 4 |
| d2, d4 (round 3) | Still the system's follow-ups |
| "Not findings": composed before/after pairs | Made for the pull request that lists the views: `../list-views/compare/` |
| "Not findings": `notifyManager.setScheduler(queueMicrotask)` for every view | Left as reviewed; the five e2e suites pass on it, Explore included. Not looked at further |

**Images remade (2026-12-05)**, both themes, 1440 and 400 px. To look at: `08-dashboard` (the pods
row: the same colours as in round 4's normal order, and the note under "Memory by pod"). This list
does not judge the result.

## Pull request #15 review: minor notes (2026-12-05)

| Note | Disposition |
|---|---|
| `figure()` gets the number back by slicing the unit off `formatFor`'s text | **Fixed.** `formatFor` returns the bare figure as well (`figure`), and the stat panel uses it; no slicing |
| `PanelView` calls `colours.seed` / `colours.settle` during render | **Left.** Moving them into a layout effect would run them after the chart (a child) has rendered with no slots yet: React renders children before the parent's layout effects. They are idempotent, so StrictMode and discarded renders are safe, as the review says. The conventional shape needs the chart to take its starting map as an input (C1, the system's) |
| A rare double dashboard load at a step boundary (`askFor` computes the window a frame before the page's effect does) | **Left, recorded.** By the review's reading (not reproduced here), every panel is then asked twice, about once in step ÷ frame delay presses. Closing it means handing the press's window to the page's own resolution of the address, which touches the D-B2 path measured in rounds 3 to 5; not done without a session |
