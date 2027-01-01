# Design review, third look: the public demo as a recording

The text is the reviewer's. The line "Disposition" under each new finding was added by whoever repaired it, and is not the reviewer's judgement. The images named without a folder are in `review-3-images/`.

Head 4b22b141. Limited to the five findings of the second look, to what the merge with the new chart changed, and to one walk on a phone. Committed images first, then the page running locally from a copy of the built demo: 1440 x 900, and 400 x 800 with touch. The author's dispositions were read after judging.

## Verdict: approve

No blockers and no majors. N1 to N5 are repaired. Three new minors; **none must be repaired before the release**.

## The five findings

| Finding | Judgement | What was seen |
|---|---|---|
| N1 countdown in a live region (blocker) | repaired | Every live region on the page was watched through a whole wait, on a monitor and in Explore, phone and desktop (four pages). The waiting words were put in once and never changed; the seconds ran outside, `aria-hidden`. |
| N2 the page moves when the chart returns (major) | repaired | "Alerts" stood at 1317 px before and after on the phone, and at 919 px on the desktop. Layout shift was 0 on all four pages. `monitor-recovers-400.png`, `explore-waits-400.png`, `explore-waits-and-recovers.png` |
| N3 floating second line (minor) | repaired | The lines of an explanation are 20 px apart, and every link keeps its 44 px. The second line hangs under its explanation, not under the link's name; it reads as one item. `note-links-400.png` |
| N4 long windows at 24 h (minor) | repaired | Service drilldown, payments: 32.8% over an hour, 32.6% over a day. Baskets that become orders: 3.05% and 3.01%. What is left is the last point, up to a minute earlier on a coarser step. |
| N5 empty text form while waiting (minor) | repaired | "The chart as text" says "Not answered yet: the query is asked again by itself, as the line above says." Left open, it filled when the chart came. Explore's Table and Text show the waiting state. `text-form-waits-400.png` |

## The questions asked

**157 and 158 for `/`: not a finding.** The two are never on one screen, each has its own range, and the day's chart ends at 21:30 on its own axis. With 1 h pressed on the orders page it says 158 too, as the overview does at its own 3 h. A stranger would have to remember one to see it, and nobody would act on it. The pair that differs visibly, orders waiting to be charged (257 over a day, 276 over an hour), explains itself beside the figure. Do not add words for 157.

**The new chart on the demo's pages: good.** Figures have three significant digits and line up on the decimal point; zero is "0". The text forms say the same numbers as the legends. A tap puts the crosshair on the sample; the time and value stand under the chart, and the legend changes to "At 19:55:00". Nothing covers the lines, the page height does not change, a finger drawn sideways moves the crosshair, and one drawn up scrolls the page. `crosshair-400.png`

**Explore's head, "31 Dec 2026 20:31 to 21:31 · every 15 s · as recorded": clear.** It matches the "Read as" line and the notice. Over a day it gives both dates. It fits one line at 400 px.

**The walk on a phone: it holds, in both themes.** The first screen says what the shop's trouble is and that it is a recording. Runbook and Service drilldown opened in place; Back returned to the same scroll position each time, also after two steps from a monitor. Explore's start page offers five queries; the one tried drew its chart, and Back returned to the list. Help begins with the demo. No sideways scroll on any page, no errors in the console, no extra tabs.

## New findings, all minor, all can follow

- **P1. Help says that a text note is not drawn** (Words). `help-400.png`, under "Dashboards": "A panel of a kind this app does not draw yet (a heatmap, a text note) is shown as its text form". The first panel of the demo is a drawn text note. Take "a text note" out of the sentence.
  **Disposition:** Fixed: the sentence names the heatmap alone, on every deployment, because it was untrue on all of them. Images: `compare/help-*`.
- **P2. One latency in two units on one page** (Consistency, no figure is wrong). `compare/overview-1440-light.png`: "Checkout p99" reads 4.92 s, while Routes has 4,925 ms and "p99 latency by service" uses ms as well. The same page on `main` does this too. Use seconds in all three; the drilldown and the monitor already do.
  **Disposition:** Left. The panels all say seconds; the app chooses the unit of each from its own values, a stat from one and a table or a chart from its smallest. That is so on every dashboard, so it belongs to the work on the app's main screens, where it is written down.
- **P3. "UTC." stands alone on a line at 400 px** (Detail). `note-links-400.png`, the "Read as" line, on every page with a range. It was noted in the second look. "(recording's end)" without "the" may be enough; measure it.
  **Disposition:** Left. "(recording's end)" frees about 22 px and the line lacks 19, for "3 h"; with "24 h" or "15 min" it breaks again.

## What held

- The notice carries the year and takes two lines at 400 px.
- A reader in another time zone gets one zone throughout: on a phone set to New York, the notice in Help, the range, the monitor and its history all read UTC-5.
- The figures of the main path agree: 32.1% on the overview and on the monitor; 0.507 req/s timeouts on the overview, the runbook and the drilldown.

## What was not looked at

- Each size was paired with one theme for the wait (phone light and desktop dark on the monitor, the reverse in Explore).
- No real screen reader: N1 is judged by the changes inside live regions. None announces that the chart has come; this was not compared with `main`.
- Chromium only, and no real phone. Speed was not measured, and `check.mjs` was not run again on this head.
- The Infrastructure dashboard beyond its images and first lines; the ended page beyond its image; the three changes that reach the app without a recording, judged in the second look.
- The deployed demo: everything here ran locally.
