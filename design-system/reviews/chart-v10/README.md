# Version 10 of the chart (D118): evidence so far

Not ready for review. There are no composed before and after images here yet, no budget has been measured on the machine the
budgets are judged on, and nobody but the author has looked at the result.

## The interface changed, the pictures did not

`c98a86f1` against the chart with its interface (`040bd157` to `49a279ab`), by `../chart-speed/tools/identity.cjs` on a GitHub
runner:

| Compared | Result | File |
|---|---|---|
| Explore, 130 states | identical: pixels, markup, names, text form, table | `data/identity-app.txt` |
| The system's previews and fixture | 16 states: the accessible names of legend rows differ in all of them, nothing else | `data/identity-system.txt` |
| Dashboards and monitors, 72 states | no picture differs; accessible names, and the monitors' text form, name the day of a range that ends on another day | `data/identity-pages.txt` |

These say nothing about the commits after that, which change what a figure, an axis and the words round the plot look like.

## Speed

`data/runner-pair-*.json`: 20 pairs of `c98a86f1` ("before") and `347f442d` ("now") at 4x CPU, taken in turn on one GitHub runner.
A runner is about twice as fast as the machine the budgets are judged on, so these say what the change did and not whether a budget is
met. `python3 ../chart-speed/tools/pair.py data/runner-pair-phone.json 200 before now`:

| Series, layout | Last byte to paint, paired median | Chart to table, paired median |
|---|---|---|
| 36, desktop | +1 ms | +1 ms |
| 200, desktop | −2 ms | +2 ms |
| 36, phone | −2 ms | +1 ms |
| 200, phone | +2 ms, but the 75th percentile went from 78 to 89 ms | −3 ms |

No paired median is beyond the noise (±10 ms). "Body read to paint" was not taken in these runs. `data/runner-profile-*.txt` say where
the time goes in an unminified build of `347f442d`; no remedy for the 100 ms budget has been built.

## Tools

`tools/draw.mjs` draws the cases of `tools/cases.mjs` with any build of the system; `node ../../tools/shots.mjs compare` puts two sets
side by side. `tools/paths.mjs` compares four ways to write a line's path; it was run once, on a loaded machine, so its order of
magnitude is all it gives.
