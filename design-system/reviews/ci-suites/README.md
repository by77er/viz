# Design review: what the browser suites led to (D109)

Three small repairs, found when the browser suites first ran in CI: a waiting figure has the height it will have, a panel whose
query failed keeps its height, and with a finger "Actions…" in a folded row can be tapped. No new token, component or view.

Reviewed by somebody who did not write the change, on 24 December 2026 at `09604d5b`. The figures were measured on GitHub's
runners, on the app's mock API.

## Verdict: approve

**What was judged.** `app/src/dashboards/PanelView.tsx`: a figure waits with its words at their length, and the place of "Text
form" is kept beside a failure too. `design-system/src/components.css`: the cells of a folded row no longer keep the layer of a
sticky cell. The third repair, `HeldBody` in Explore, changes no picture: in WebKit the page stays where it was scrolled to when
the chart becomes a table.

**Images** (`compare/`, each "before (main)" beside "after", same data, state and viewport; a mouse at 1440 px, a finger at
400 px): `figures-waiting`, `figures-answered`, `failed` and `table-row-actions`, each at 1440 and 400 px, light and dark. The
blue frames in the last are the areas that take a tap.

| Measured | Before | After |
|---|---|---|
| A figure's panel changes its height when the answer comes (100 figures: two dashboards, 3 h and 24 h, ten widths from 320 to 1440 px) | 100 of 100: 50 by 19 px, 42 by 1 px, 8 by 32 px; the four under each other at 400 px over 24 h: 76 px | 0 of 100 |
| "Actions…" in a folded row, with a finger, at 320, 400 and 768 px | 5 of 5 lie under the row's link: a tap opens the link | none covered; 15 areas, none under 44 px |
| The same table at 1440 px | 22 areas, none covered | the same picture |
| A chart's panel, waiting and then failed (1440 px; 400 px) | 391.5 then 359.5 px; 544.5 then 492.5 px | the same height |

Against the rubric (`design-system/project/review.md`): *Touch* had a blocker, two controls on one spot, and has none. *Narrow and
zoom*, layout shift, is better in every state measured. *States*: waiting, answered and failed are right in both themes. *Tokens*:
no literal value (`check.mjs`, 890 of 890). An answered figure is the same picture before and after, so colour, type and words are
untouched.

No finding above a nit:

1. **An empty line** of 32 px, 52 px with a finger, stands between "Run this panel again" and "Open in Explore" (`failed-*`). A
   little loose, for a sound reason: a chart's panel stays as tall failed as it was waiting. It may stay.
2. **A figure past its threshold** still grows by 18 px at 390 to 480 px wide, because the shorter "Within its thresholds" is what
   is kept free. About 0.02 of layout shift; the limit is 0.05.
3. **`app/README.md` said too much**: no table of the app has a row link and another control in one row, so the covered "Actions…"
   was wrong in the design system's own Table and nobody met it in viz; and a failed panel is as tall as it waited where it holds
   a chart, not a figure or a table. Corrected in the same commit as these images.

**Not pictured:** the folded row at 320 and 768 px and a figure past its threshold (both measured); Firefox and WebKit; a real
finger.

**Open, and older than this change:** in WebKit a dashboard that is scrolled to its end while it loads jumps up by up to 430 px
when the answers come (`pod_capacity`, 1790 to 1360 at 400 px; much the same before). The remedy is to hold a panel's body the way
Explore's is held.
