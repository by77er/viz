# Version 10 of the chart, part A (D118)

What a person can notice, against `main` (`5abba9e8`):

- **Figures that differ read differently.** Legends, readouts, tables, text forms and the figures the app writes beside a chart have three significant digits, with their points in line. Before, the largest
  series decided how much was left of the smallest: "< 1" for four services at 40 to 70 ms, "0.1" for both 0.125 s and 0.062 s.
- **The unit** is the one the middle one of the last values reads in; bytes, bytes a second, times and ratios are known to the chart. A limit of 2 GB stands on an axis in GiB where it belongs.
- **The legend** is as wide as its content, so a name and its figures are read together.
- **The words round the plot** are 12 px, clear of each other, whole where they fit; a range that begins and ends at round times has every one of them on its axis.
- **What is not a number is said**: "+Inf is not drawn", in the text form and in the legend.
- **For a screen reader** a legend row is named by the words it shows, the axes are one group nobody has to listen to, and the chart says when a result may be incomplete.
- **The line "Waiting for the query."** goes in the frame that draws the answer (D118c). It stayed for up to 300 ms over the new chart.

The chart has an interface now (`src/chart.js`, `src/chart.d.ts`): the application no longer rewrites what it drew.

## The images

`compare/`, each before and after, both themes, 1440 px with a mouse and 400 px with a finger:

| Begin with | It shows |
|---|---|
| `figures-*` | latency, a spike to 30 s, memory with a limit, one series: legend, axis, text form |
| `many-*` | 8, 36 and 200 series |
| `numbers-*` | whole numbers, values below zero, a ratio with infinite and missing values |
| `crosshair-*`, `filter-*` | the crosshair's figures, and a deploy marker under it; rows chosen in the legend |
| `grey-*`, `forced-*`, `spacing-*` | without colour; in forced colours; with a person's own letter and word spacing |

`app/`: Explore (four services, 36 and 200 series, latency, bytes, no unit, crosshair, a chosen row, Other opened, table, text, no result, an error, waiting), three dashboards and a firing monitor, before and after.

Made with `tools/draw.mjs` and `tools/app-shots.cjs`: the same data and steps for both builds. In the pictures of the application the clock runs, so a monitor's times are those of the run.

## Speed

The budget: 100 ms from the last byte of an answer to a panel that is still, at the 75th percentile. Measured here on 31 December and 1 January (UTC) with `../chart-speed/tools/ab.cjs`: Explore, 20 alternating runs a build, `main` at 5abba9e8 beside this
version, 4x CPU on the phone, nothing else running. Each figure is the 75th percentile (median, highest) in ms. These are all the sessions there were; their records are `data/desk*.json` and `data/phone*.json`.

| Session | 36 series: `main` | 36 series: this | 200 series: `main` | 200 series: this | Chart to table, 200 series: `main`, this |
|---|---|---|---|---|---|
| `desk1`, desktop, 22:18, calibration 241 ms | 53 (46, 64) | 49 (39, 82) | 63 (61, 94) | 52 (47, 59) | 48, 51 |
| `phone1`, phone, 22:26, 232 ms | 35 (34, 40) | 31 (30, 33) | 131 (126, 162) | 128 (126, 132) | 62, 64 |
| `desk2`, desktop, 23:16, 243 ms | 55 (48, 91) | 47 (45, 51) | 77 (73, 102) | **68** (63, 101) | 57, 61 |
| `phone2`, phone, 23:43, 239 ms | 37 (35, 40) | 32 (31, 39) | 131 (128, 133) | **43** (41, 49) | 65, 67 |
| `desk3`, desktop, 00:03, 233 ms | 44 (42, 56) | 39 (37, 44) | 69 (66, 77) | **59** (56, 66) | 53, 55 |
| `phone3`, phone, 00:22, 239 ms | 35 (33, 37) | 29 (28, 36) | 130 (126, 132) | **40** (39, 43) | 63, 62 |
| `desk4`, desktop, 01:51, 245 ms | 55 (47, 63) | 45 (43, 52) | 68 (66, 74) | **54** (51, 93) | 52, 53 |

- **The budget is met at 36 and at 200 series, on both**, by the session rule (two sessions on a row, at least 30 minutes apart, that agree: `../chart-speed/third-review.md`): `desk2` and `desk3`, `phone2` and `phone3`, and again `desk4`.
  `desk4` measured this build. `phone2`, `desk3` and `phone3` measured the one before the repairs of the design review, `desk2` the one before that, which lacks one selector in the style sheet that only matters while a page scrolls.
- `desk1` and `phone1` are of an earlier build (2d5e54aa) and decide nothing here. On that one the waiting line still outlived the answer: on the phone that is the difference between 128 and 43 ms. In `desk1` only 5 and 6 of the 20 runs at 36 series had the machine to themselves.
- **On a slower machine the desktop is at the limit.** This one is quicker than the one the earlier sessions were made on: its calibration reads 232 to 245 ms, theirs 321 to 469, and `main` reads 63 to 77 ms at 200 series where it read 118 to 121. In the same proportion this version
  would read 95 to 106 ms there on a desktop (modelled, not measured); on a phone it takes a third of `main`'s time.
- From chart to table takes what it took, 53 to 67 ms.

What the change did, step by step, was looked at with `tools/setdata.mjs` (one chart alone in a page, one result after another) and `../chart-speed/tools/profile.cjs --frames`. The second one found what the first could not: on a phone with 200 series the
chart was painted 41 ms after the last byte and the panel was still only 80 to 100 ms later, when the waiting line left.

`data/runner-pair-*.json` and `runner-profile-*.txt` are earlier, from 24 December on a GitHub runner, before any of the work on speed: they say that the interface and the new figures cost nothing beyond the noise there.

## The interface changed, the pictures did not

`c98a86f1` against the chart with its interface and nothing else (`040bd157` to `49a279ab`), by `../chart-speed/tools/identity.cjs` on a GitHub runner:

| Compared | Result | File |
|---|---|---|
| Explore, 130 states | identical: pixels, markup, names, text form, table | `data/identity-app.txt` |
| The system's previews and fixture | 16 states: the accessible names of legend rows differ in all of them, nothing else | `data/identity-system.txt` |
| Dashboards and monitors, 72 states | no picture differs; accessible names, and the monitors' text form, name the day of a range that ends on another day | `data/identity-pages.txt` |

## Checks

After the repairs of the design review, here, 2027-01-01:

- **The system's own.** `npm run check`: 895 of 895, no literal value, and the rendered audit of 31 previews without a finding. Its tests that need no page 228 of 228, those of the chart in a page 22 of 22.
- **The regression corpus**: the 8 new edits (F41 to F48) and the 4 older ones about the same lines (F29, F34, F35, F39) are caught, 12 of 12.

Before those repairs:

- **The whole corpus**, then 273 edits, on GitHub's runners: each of the 265 that must be caught is, and the 8 that must pass do. A first run over the whole (a1daba17) let three pass; the two tests and the style rule they showed wanting were repaired, and those edits with the others that
  need a page were run again (123bace0). All 281 edits still apply to the files as they are.
- **The audit of every page**, in full: no finding (123bace0).
- **The application's suites in Chromium** (b04e4ac2; afterwards two rules of the style sheet and one of the axis changed, so they run again with the pull request): app 159, dashboards 130, monitors 88, keys 135, layers 212, errors 14, prod 24, spacing 479 checks, none failed.

## Not done

- Part B of D118: a cursor shared by the charts of a page, a legend in one line, the height as an input, a sparkline, the many-series rule of D73, `setData` that keeps the place of a person's crosshair.
- No device, no Firefox or Safari and no screen reader was used. The budgets are measured in Chromium at 4x CPU.
- More than 200 series (F2) and the first paint of a whole dashboard (F3) have no session of their own.
