# What became of the review's findings

[review.md](review.md) judged `9a69500d` and rejected it for one blocker. The repairs are in the commit that adds this file.

| Finding | What was done |
|---|---|
| **B1** the readout cuts the figure on a phone | **Repaired**, as asked. Each part is measured in the face it is written in. The figure and its unit never give way; the word "nearest:" goes first, then the name, then of the time the seconds, the date and the rest (`readoutOf` in `src/chart.js`). No line of its own was needed: at 320 px "1,256 MiB/s" still stands whole, without the time, which the legend's head has. Tests: the order, and any text in any room (`chart-figures.test.mjs`); five figures with their units at 400 and 320 px, with seconds and with a date (`chart-page.test.mjs`). The rendered audit no longer takes a cut readout for one that is cut on purpose. Mutants F41 to F44 |
| **m1** a bar alone in forced colours | **Repaired.** A legend is never wider than its chart, so its wrapper has no edge that says there is more to see. Mutant F47 |
| **m2** a label pushed out of the legend | **Repaired** for the case shown: the legend counted 12 px that it did not need beside a name, and its edge 2 more. "CPU by pod" has its `node` again at 1440 px. With a person's own text spacing at 400 px `service` still gives way: there it does not fit. Mutant F46 |
| **m3** very small figures without a unit read alike | Open. It needs an exponent in a column of figures, and so a width for it; a typical value below 1e−7 without a unit has not been seen in a real result |
| **m4** one extreme series: the axis says P, the legend M | Open, with m3: both are the same question, what a scale does when its values are more than ten powers of ten apart |
| **m5** "+Inf" out of its column | **Repaired.** What is no number stands at the column's edge, under its head. Mutant F45 |
| Speed: one more desktop session on the final build; the crosshair before and after | **Done.** `desk4`, a full session on this build: 54 ms at 200 series (`main` 68), 45 ms at 36 (`main` 55). The crosshair, from a move of the mouse to the end of the frame that shows it: 29.7 ms at 36 series (`main` 28.6), the 75th percentile of eight runs a build, each run's figure the 75th percentile of its 30 moves (`data/crosshair-desk.json`). That record has 200 series too, 29.6 and 31.5 ms, but other work ran on the machine then: the session rule would count two of those eight runs. So it was measured again on GitHub's runners, twelve runs a build: on a phone 43.9 ms at 36 series and 43.2 at 200 (`main` 43.3 both times), on a desktop 25.1 and 24.6 (`main` 24.6 and 24.8) (`data/crosshair-runner.json`) |

## The second look

[review-2.md](review-2.md) judged `fff4ad5e` and **approves**. It has two new remarks, both about a phone:

| Finding | What was done |
|---|---|
| **n1** a deploy marker cut short stands where the series' name does ("De…9c 2,158 ms") | **Repaired**, as asked: a marker's words are whole in the readout or not there, and go before the name does. `compare/crosshair-*` has the case now ("p95 latency by service, a deploy under the crosshair"); there `main` shows the marker, cut, and no figure. Mutant F48 |
| **n2** at 320 to 360 px the time and the name come and go with the length of the figure | Open. Chosen once for a chart, from its widest figure, the parts would stay; but where the widest does not fit, every shorter one would have to go as well. To be decided with the cursor that several charts share (D118, part B) |
| the crosshair's 29.7 ms had no record | It is `data/crosshair-desk.json` |

The reviewer looked at neither n1's repair nor the merge with `main`.
