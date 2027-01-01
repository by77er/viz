# Design review: chart, version 10 part A, and the waiting line

**Verdict: reject.** One blocker, no majors, five minors. The blocker is one line of the chart, the readout at phone width. Everything else is a clear gain over `main`. Once it is fixed and re-imaged, a second look at the phone crosshair images is enough; I would not repeat the rest.

Judged: `9a69500d` against `main` at 5abba9e8. Images first (1440 and 400 px, both themes), then a copy of each build, driven with Playwright in Chromium. I did not read D118 or the author's handover. Images named below are in `review-images/` unless a path is given.

## Findings

### B1. On a phone the readout cuts the figure, and what is left reads as another figure. Blocker
**Rows:** Feedback ("accurate"; blocker if inaccurate). The same cut also takes the unit (Words).
**Images:** `readout-wrong-figure-400.png`, `readout-cut-400.png` (`main` left, this version right; the application, 400 px, touch). It is also in the author's own pair, `app/app-explore-crosshair-400-light.png`: "248/".

Explore, step 30 s, one finger on the plot:

| Query | The value | `main` shows | This version shows |
|---|---|---|---|
| `sum by (service) (http_requests_total)` | 11.0G | 10,966M | **11.0** |
| `sum by (service) (increase(http_requests_total[5m]))` | 161,541 | 162k | **161,** |
| p95 latency, at the incident | 2,194 ms | 2.2 s | **2,19** and part of a 4, no unit |
| CPU by pod | 1.42 cores | 1.4 core | **1.42**, no unit |

"11.0" is wrong by a factor of a thousand million, and nothing shows that it was cut. In a chart drawn alone, 45,266/s reads "45" and 1,256 MiB/s reads "1,2". At 320 px no value is visible at all when the step is under a minute; there `main` fails in the same way.

`main` has the same weakness (it cuts "1.4 cores" and "1,001M B/s"), but this version makes it the normal case: the time now has seconds, the figures are longer, and the name gives way too late. All seven readouts I touched in the application with a 30 s step were cut, by 6 to 44 px. The legend below does show the right figure, but the readout is the line a person reads while the finger is on the plot. At 720 and 1440 px nothing is cut.

**Cause:** `cursor()` in `design-system/src/chart.js` measures the time, the words and the value in the `small` sans face, but the time and the value are drawn in the wider mono (`vz-qty`). The name also keeps a floor of `sp(12)` whatever is left.

**Instead:**
1. Measure each part in the face it is drawn in.
2. Never let the value and its unit shrink. Give way in this order: the word "nearest:", then the name (down to nothing: the ring on the line and the legend row still name it), then the seconds, which the legend head also has.
3. If that is not enough at 320 px, put the readout on its own reserved line under the buttons at phone width.
4. Add a page test that no value's right edge lies outside the readout, at 400 and 320 px, for "2,194 ms", "45,266/s", "1,256 MiB/s" and "11.0G". The checks, the tests and the quick audit all pass today with this fault in place.

### m1. Forced colours: a black bar stands alone at the right of the panel. Minor (Detail). Worse than `main`
**Image:** `forced-edge-1440.png`. The edge of the legend's scrolling wrapper becomes solid in forced colours. On `main` it touched the table; now the table is narrower, so the bar stands about 1,060 px away from it and looks like a divider or a scroll bar.
**Instead:** make the wrapper as wide as the table, or remove that edge in forced colours when nothing scrolls.

### m2. Wider figure columns push a label out of the legend. Minor (Detail). Worse than `main`
**Image:** `node-dropped-1440.png` (`main` above). On both dashboards at 1440 px "CPU by pod" lost `node`, while "Memory by pod" beside it still has it. The table is 632 px wide in a region of 682 px. With a person's own text spacing at 400 px, `service` goes too (`compare/spacing-light-400.png`). The full labels are in the row's title and its accessible name; a finger cannot reach the title.
**Instead:** use the free width before dropping a label. The columns are sized for Other's ranges ("0.436 to 1.13"), so Other's range could also be written with fewer digits.

### m3. Very small figures without a unit still read alike. Minor (Charts)
**Image:** `tiny-1440.png`. Values near 4e−9 that move by 10% either way give Last, Min and Max all as "0.000000004", under an axis that says "4e−9". The rule in Number is three significant digits, so that values that differ read differently. `main` was worse ("< 0.001").
**Instead:** below the axis's own exponent threshold, write the figures with an exponent too ("3.60e−9").

### m4. One extreme series spoils the other figures, and axis and legend use different letters. Minor (Consistency)
**Image:** `mixed-scale-1440.png`. With 1.5 beside 1e15 the axis says "1.0P", the legend "1,091,294,525M" and "0.00000164M". Rare, and `main` had "< 1M" for the small ones.
**Instead:** use the axis's letter in the figures, or write figures with an exponent when the spread is this large.

### m5. "+Inf" floats out of its column. Minor (Detail)
**Image:** `compare/numbers-light-1440.png`, last table. It is lined up as if it had a decimal point, so it stands left of every figure, and in Max it nearly touches the Min beside it ("0.413 +Inf").
**Instead:** right-align what is not a number to the column's edge, under the head.

## The reading test, "after" images alone

- **Which service is slowest, and by how much?** Answered at a glance at both widths: orders 795 ms, checkout 459, catalog 125, auth 62.4. On `main`, Explore gave "0.1" to both catalog and auth, so the question had no answer there.
- **The unit?** Yes: once on the axis, once in the head.
- **How many series are hidden?** Yes: "Other 28 series", "192 series", and the note.

## What holds

- **Figures.** Three digits, points in line, no zero that is not one, "99.94" and never "100". The memory limit is now a usable chart; on `main` it was a flat line under a cut "7,483,648".
- **Legend width.** Name and value are read together. This is the largest gain at 1440 px. The empty space to its right is honest and does not need filling.
- **Axis words.** Larger, clear of each other, and the round times are there. "0 / 1" for whole numbers is better than five ticks of fractions.
- **Odd values.** NaN, ±infinity, 0, negatives, a percentage, bytes with a limit and a range over midnight all draw, and the text form says what is not drawn. `main` threw an error on my set of these.
- **Text form.** A unit on each figure, the zone, and both dates over midnight.
- **Waiting line.** On desktop and phone: at 300 ms it is never shown; at 450, 480, 700 and 3,000 ms it goes in the same frame that shows the answer, and likewise for an error after 450 ms. Cancel comes at 2 s. Nothing moves (layout shift under 0.0001). At 450 ms the line is up for only 70 to 90 ms. I looked for a disturbing flash and do not count it as one: it is small muted text in an empty strip, and better than a false statement over a new chart.
- **Keyboard and names.** Arrows, Shift, Home, End, plus, minus and Escape work, with a visible ring, and the spoken line has whole values. Legend rows toggle by key.
- **Forced colours.** Swatches keep their colours; on `main` four of eight were invisible.
- **Greyscale, many series, 200% zoom.** Nothing lost against `main`; no sideways scroll at 720, 400 or 320 px.
- **Checks on my copy.** `check.mjs` passed; `npm test` 222 passed, 0 failed, 117 skipped (that command does not run the slow ones); `audit.mjs --quick` passed with no finding.

## Speed, from the records only

**The budget for painting a result (100 ms) is met at 36 and 200 series on both layouts.** I read the figures from `data/` and they agree with the README. 75th percentile, last byte to still panel, sessions 47 and 39 minutes apart, all 20 runs of each judged:

| | 36 series | 200 series | Chart to table, 200 |
|---|---|---|---|
| Desktop (`desk2`, `desk3`) | 47, 39 ms | 68, 59 ms | 61, 55 ms |
| Phone (`phone2`, `phone3`) | 32, 29 ms | 43, 40 ms | 67, 62 ms |

- **On the phone** the session rule is met to the letter.
- **On the desktop** `desk2` measured the build before the last style change, so the final build has one session, not two. The README says so. With at least 32 ms to spare I accept it; read strictly, one more desktop session is owed.
- **Not in these sessions:** the crosshair's response and typing. The rubric asks for every budget row the change touches, and this change rewrote the readout. Attach a before and after for the crosshair with the fix for B1. I give this no level, because I was asked to judge the records and not to measure.
- The README's own estimate for a slower machine (97 to 107 ms on a desktop at 200 series) is modelled. It decides nothing here, but the margin is this machine's.

## What I did not look at

- Firefox, Safari, a real phone, a real screen reader (I read names and the live region from the page).
- `npm run test:slow`, the full audit, the regression corpus and the application's own suites.
- The waiting line on dashboards, which uses the same hook; I watched Explore only.
- Dragging to zoom, and choosing rows by touch.
- The code, beyond what was needed to find the cause of B1.
- Of the 102 pairs I opened 23, covering every scene of `compare/` and most of `app/`, each in one theme and one or two widths. I did not open the service dashboard, 36 series, bytes, no unit, a chosen row or no result.
