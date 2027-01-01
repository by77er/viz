# Design review, second look: the public demo as a recording

Head 3f711a0d. Limited to the ten findings of the first review (3c951544) and to what their repairs made new. The committed images first, then the page running locally: 1440 x 900, and 400 x 800 with touch in both themes. The author's dispositions were read after the findings were judged.

The text is the reviewer's. The line "Disposition" under each new finding was added by whoever repaired it, and is not the reviewer's judgement. Images named here under `states/` are those of 3f711a0d; the ones in this folder now show the repairs.

Changed after this review: what its section on the three changes says of links. Of the app's own origin only the app's pages open in the tab; everything else opens a new tab, which has no key.

## Verdict: reject

All ten findings are repaired, M3 with a small remainder (N4). The new waiting state has one blocker under the rubric (N1) and one major (N2). Both are in one small component and where it is placed. A third look needs only those two.

## The ten findings

| Finding | Judgement | What was seen |
|---|---|---|
| B1 monitor over the limit | repaired | The false ruler sentence is gone. "Waiting to ask again ... Asked again in 59 s" counts down and the chart came back by itself after 59 s. A range pressed while waiting gives the same state. Explore shows it too. But see N1 and N2. |
| B2 links on a phone | repaired | 44 px high each, no overlap, both themes. See N3 for items of two lines. |
| M1 first phone screen | repaired | "A made-up shop in a payments outage, recorded 31 Dec 2026 21:31 UTC. Not live, read-only." Two lines at 400 px in both themes, with the year. |
| M2 new tabs | repaired | By tap, mouse and Enter the links open in place, in one tab. Back returns to the overview, on the phone to the place left. Ctrl and click still opens a tab. "Open the runbook" opens in place when the page has the public address (tried with that address answered by the local copy), and a new tab from a copy elsewhere, as the recorded address is a whole one. |
| M3 one figure, several values | repaired, small remainder | "Orders a minute" is 62 on the overview, the runbook and "Orders and stock". With 24 h, timeouts read 0.49 and checkouts failing 32%. Waiting orders explain their difference. Remainder: N4. |
| m1 acknowledged | repaired | "Not acknowledged" and "Nobody yet" are back; "Acknowledged by payments on call at 21:27" stands in the head. |
| m2 year | repaired | "2 Jan" reads back as "2 Jan 2026", before a recording that starts "30 Dec 2026 20:31". |
| m3 unknown address | repaired | A styled page with a link to the demo. |
| m4 end page | repaired | Links to viz and its documentation (image only). |
| m5 wording | repaired | One form for both. |

## New, from the repairs

### N1. Blocker: the countdown is inside a live region, so it changes what is announced every second

- **Row:** Screen reader (live regions announce only real changes).
- **Where:** `LimitedState` in `app/src/shell/Limited.tsx`, on a monitor and in Explore. The element has `role="status"` and contains "Asked again in 58 s".
- **Seen:** the region's text changed 58 times in one wait. A status region is read as a whole by default, so a screen reader may repeat the full message each second for a minute. This was measured in the markup, not heard in a screen reader.
- **Do instead:** keep `role="status"` on the words that do not change, and put the running seconds outside it or under `aria-hidden`, as the "Waiting for the query" line on the same page does. Give the announced words the wait once, for example "Asked again in about a minute". The dashboard's line is not a live region and is not affected.

**Disposition:** Fixed. The status region holds the API's words and about how long the wait is, once ("Asked again in about a minute"); the running seconds stand under it, outside the region and `aria-hidden`. The tour reads the region through a whole wait: one text, while the seconds run.

### N2. Major: the monitor page moves by 300 px by itself when the chart comes back

- **Row:** States (the waiting state does not hold the chart's place). The system says that every region reserves its final size before its data arrives.
- **Where:** `review-2-images/monitor-recovers-400.png`, `states/monitor-limited-*.png`.
- **Seen:** with the waiting line on screen, "Alerts" went from 264 to 567 px on the phone and from 317 to 539 px on the desktop, without a press. Layout shift was 0.27 and 0.09; the budget for a loading page is 0.05. Scrolled down to History, nothing moved in Chromium, which holds the place by itself; another browser may not.
- **Before:** the page never recovered, so it never moved. This is new.
- **Do instead:** draw the waiting state at the chart's reserved height, as a refused dashboard panel does.

**Disposition:** Fixed. The waiting state stands in the chart's own place, at the height the chart draws there. Measured here in Chromium, phone and desktop, from the wait to the chart: "Alerts" moved 0 px, layout shift 0. In Explore the head of the result kept another height on a phone (0.02 layout shift); it holds the recording's own words now: 0. The tour checks both. Images: `states/monitor-limited-*`.

### Minors

- **N3. On a phone, the second line of a link's explanation floats** (Detail). `review-2-images/note-links-400.png`: "the provider." stands 32 px below its own first line and 32 px above the next link, so it reads as an item of its own. Set the explanation in its own block at the normal line height, or shorten the two long ones to one line.
  **Disposition:** Fixed in the system (`design-system/src/components.css`, the Controls page and its preview): the explanation is one block beside its link, its lines 20 px apart; the name stays on one line, and the link keeps its 44 px. The tour checks both. Images: `compare/overview-400-*`.
- **N4. Some figures still use the long window at 24 h** (Consistency). On "Service drilldown" with 24 h pressed, the error ratio is 18.1%, against 33% at its default hour. "Baskets that become orders" ends at 3.5% over a day and 3.1% over an hour, beside an "Orders a minute" that says it uses 5 minutes. The default views of the main path agree, so this is minor now.
  **Disposition:** Fixed. Every rate, share and percentile of the five dashboards is over 5 minutes at any range, unless its title says "last hour"; a test holds them to it. The error ratio of payments is 33% at the end of an hour and of a day.
- **N5. "The chart as text" opens to nothing while the query waits** (Text form). The dashboard's text form says that it waits; this one can too.
  **Disposition:** Fixed. "The chart as text" of a monitor says that the query is asked again by itself. Explore's text view shows the waiting state itself.

## The three changes that reach the app without a recording

Judged from the code and the recording; no live deployment was run.

- **The ruler sentence** now stands only beside a query refused for what it says (400 or 422). Right: a busy API or a lost connection says nothing about the monitor.
- **A note's list as `vz-links`**, when every item begins with a link. Right, and it keeps lists such as the runbook's steps as prose with bullets. N3 applies there too.
- **Links of the app's own origin open in the tab.** Right: it matches the top bar, and a modified click still opens a tab. Other origins open a new tab as before, still without saying so; that is `main`'s.

## The year

The reader's clock is now in 2027. The notice, the range line, the facts line, the empty states, Help and Settings all write 2026 for the recorded dates. At 400 px the range line now wraps, leaving "UTC." alone on a second line; nothing is lost. The committed images were taken without the year, so they differ from what a visitor sees from today; take them again with the next round.

## Not looked at

The public address, a real screen reader, other browsers than Chromium, speed budgets, 200% zoom, the end page while running, a live deployment, and a dashboard's variable over the limit (code only).
