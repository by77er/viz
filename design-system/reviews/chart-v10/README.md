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
| `crosshair-*`, `filter-*` | the crosshair's figures; rows chosen in the legend |
| `grey-*`, `forced-*`, `spacing-*` | without colour; in forced colours; with a person's own letter and word spacing |

`app/`: Explore (four services, 36 and 200 series, latency, bytes, no unit, crosshair, a chosen row, Other opened, table, text, no result, an error, waiting), three dashboards and a firing monitor, before and after.

Made with `tools/draw.mjs` and `tools/app-shots.cjs`: the same data and steps for both builds. In the pictures of the application the clock runs, so a monitor's times are those of the run.

## Speed

@@SPEED@@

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

@@CHECKS@@

## Not done

- Part B of D118: a cursor shared by the charts of a page, a legend in one line, the height as an input, a sparkline, the many-series rule of D73, `setData` that keeps the place of a person's crosshair.
- No device, no Firefox or Safari and no screen reader was used. The budgets are measured in Chromium at 4x CPU.
- More than 200 series (F2) and the first paint of a whole dashboard (F3) have no session of their own.
