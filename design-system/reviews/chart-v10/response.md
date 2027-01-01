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
| Speed: one more desktop session on the final build; the crosshair before and after | **Done.** `desk4`, a full session on this build: 54 ms at 200 series (`main` 68), 45 ms at 36 (`main` 55). The crosshair, from a move of the mouse to the end of the frame that shows it, at the 75th percentile of 30 moves a run and 8 runs a build, on a desktop at 36 series: 29.7 ms (`main` 28.6) |
