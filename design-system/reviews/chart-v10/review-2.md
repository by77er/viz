# Design review, second look: chart version 10 part A

**Verdict: approve.** The blocker is repaired, m1, m2 and m5 are done, and nothing serious came with the repair. Two new minors, both only at phone width; they may be follow-ups.

Judged: `fff4ad5e`, from an archive of the commit. I looked at the new images, then built the design system from that copy and drew my own cases again. Images named below are in `chart-v10-images/`, or in `design-system/reviews/chart-v10/` where a path is given.

## The findings of the first round

| Finding | State | Image |
|---|---|---|
| **B1** the readout cuts the figure | **Done** | `second-readout.png` (mine: 400 px left, 320 px right); `app/app-explore-crosshair-400-light.png` ("/product 248/s", before "248/") |
| **m1** a bar alone in forced colours | **Done**: no bar at 1440 or 400 px | `compare/forced-light-1440.png`, `compare/forced-dark-400.png` |
| **m2** `node` pushed out of the legend | **Done** for the case I showed: "CPU by pod" has pod, service and node again | `second-node-back-1440.png`, cut from `app/app-dashboard-overview-1440-light.png`. The service dashboard I was pointed to does not show this case |
| **m5** "+Inf" out of its column | **Done**: at the column's edge, under its head | `compare/numbers-light-1440.png` |
| m3, m4 | Open, recorded in `response.md`. I agree that they can wait | |

**How B1 was tried.** Figures of the size of the five in my table (11.0G, 161,541, 2,194 ms, 1.42 cores, 1,256 MiB/s), and 45,266/s, −45,266/s and 1,234 req/s. A step of 30 s, in a range inside one day and in one over midnight, at 400, 360, 320, 720 and 1440 px, and at 400 and 320 px with a person's own text spacing. Eight pointer places in each. **No figure and no unit was cut in any of them.** I used charts drawn alone, not the application; the application's own images agree.

At 320 px with a person's own text spacing, the longest figures are left out and the time alone stands there ("11:13:30"). That is right: nothing is better than half a figure, and the legend below has the value.

## New, from the repair

### n1. A deploy marker cut short reads as the series' name. Minor (Detail)
**Image:** `second-marker-400.png`. On a marker at 400 px the readout says "11:45:00 De…9c 2,158 ms". The value is checkout's; "De…9c" is what is left of "Deploy checkout 4f2a9c". The name has given way to the marker, and the cut marker stands where a name stands.
**Instead:** show the marker whole or not at all in the readout, and give the room to the series' name. The marker's words are above the plot.

### n2. Between 320 and 360 px the parts of the line come and go as the finger moves. Minor (Detail)
**Image:** `second-readout.png`, right column. At 320 px one value reads "11:45 2,158 ms", another "or…pj 1.40 cores" without the time, another "1,236 MiB/s" alone, as the length of the figure decides. Every one is true, and it follows the order I asked for.
**Instead:** choose the parts once for a chart, from its widest figure, so the line keeps one shape while someone reads.

## Speed

- **The desktop session I called owed is there.** `data/desk4.json`: all 20 runs of each judged; 45 ms at 36 series and 54 ms at 200 (`main` 55 and 68), 75th percentile. The budget of 100 ms is met.
- **The crosshair** is given in `response.md` as 29.7 ms against 28.6 on `main`, within the 50 ms budget. I found no record of it in `data/`, so I could not check it. Please commit it. It was taken on a desktop only; a phone has no figure.

## What I did not look at

The application itself (I ran only the design system), the test suites and mutants of this commit, the merge with `main` that was under way, and the images not named in the request, except the overview dashboard.
