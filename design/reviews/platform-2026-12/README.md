# Platform review, December 2026

Asked for by the owner on 2026-12-24: does the platform do what it says, end to end, and can its interface, its code and
its documents be read? What was reviewed is `main` at c98a86f, deployed as a stage on Cloudflare. Production was only
looked at, with plain GETs.

**What is still broken** is marked `todo` in [`e2e/suites`](../../../e2e/suites), as a test of the right behaviour with the finding's
number, or, where no such test can show it, listed in [open.md](open.md). The change that repairs a finding takes the mark or
the row away and says "Repaired" under the finding; `npm test` in `e2e/` holds the three to each other. Apart from that the reports below
describe the day of the review and are not rewritten. A finding that could have been used against a running viz is added when its
repair is out, with the repair's number (STO-F13, OPS-F19 and F20, CTL-F16 to F23, MCP-F22 to F26, defects 7 to 9 of the data path's code, and the security review).

## In short

**viz keeps its central promise.** Everything it said it had accepted came back exactly, compared one by one with what the
sender had: through lost answers, cut connections, rate limits, flushes, merges and late data. What it answers is right:
about 6,500 comparisons with Prometheus, Loki and Tempo found no wrong number, and alerts went through their states at the
same evaluations as in Prometheus. No tenant reached another's data, and nothing was written without a key.

**What is not good enough yet, in the order I would repair it:**

1. **Being told.** A message that a receiver refuses for a minute and a half is given up for four hours (MON-F1). An SLO
   monitor over data that arrives once a minute, which is the default of OpenTelemetry and common with Prometheus, says
   `ok` during a total outage (MON-F2). One slow receiver or one busy group makes everybody's alerts late (MON-F5, F10).
2. **Things that say one thing and do another.** A dry run that is not spelled exactly `true` is carried out, deletions
   included (CTL-F1, MON-F9). Six of thirteen limits can be set and do nothing (CTL-F4). "Rollups" can be kept for years, and
   there are none (STO-F2). A key replaced with the shortest overlap stops at once (CTL-F2).
3. **The first hour of a new user.** A program with a default OpenTelemetry SDK loses its request rate, error rate and
   latency without a word, because they are histograms (ING-F1). The first command of the guide ends in an error on a Mac,
   and three others are refused to the key that the guide has the reader make (DOC-F2, F1). The printed Prometheus file
   drops samples exactly when viz asks for them again (ING-F5).
4. **Logs and traces.** Written and stored as exactly as metrics, but answered only in small volumes (QRY-F2, F3), read as 0
   by Grafana in one kind of panel (QRY-F1), and unknown to the agents' tools (MCP-F2).
5. **viz shows, and does not let you make.** Dashboards, monitors, receivers and an agent's proposals need the API and JSON
   by hand (MCP-F6, and the design review).
6. **When storage needs a person,** nobody is told, there is no procedure and no tool that can be called (STO-F4, F5).
7. **Operating it.** A release that stores nothing passes every check of the deploy (OPS-F1), nobody is told when flushing or alerting
   stops (OPS-F2), and no page said how to put up a viz of one's own (OPS-F8, repaired).
8. **On call.** The web app says "Notified" when the delivery failed (APP-F1), keeps an old state of a monitor it can no longer read
   (APP-F5), and says nothing when the network goes (APP-F2).

## Area by area

A row is one thing a user can do, tried on the stage. "Not there": a user would expect it, and viz does not have it.

| Area | Rows | Work | With a caveat | Broken | Not there | Findings: blocker, major, minor |
|---|---|---|---|---|---|---|
| [Sending data](ingest.md) | 43 | 27 | 6 | 7 | 3 | 0, 4, 7 |
| [Asking for it](query.md) | 60 | 37 | 8 | 12 | 3 | 1, 5, 5 |
| [Storage](storage.md) | 38 | 24 | 7 | 2 | 5 | 0, 6, 7 |
| [Keys, dashboards, settings](control.md) | 79 | 60 | 8 | 9 | 2 | 0, 10, 13 |
| [The agents' tools](mcp.md) | 69 | 46 | 8 | 13 | 2 | 0, 9, 16 |
| [The public documentation](docs.md) | 59 | 29 | 10 | 19 | 0 | 0, 8, 10 |
| [Monitors and who is told](monitors.md) | 50 | 23 | 10 | 15 | 2 | 2, 12, 8 |
| [The web app](app.md) | 89 | 43 | 11 | 19 | 16 | 0, 5, 20 |
| [Deploying and operating a viz](ops.md) | 40 | 16 | 15 | 5 | 4 | 0, 8, 9 |
| [Security](security.md) | 45 | 31 | 5 | 8 | 1 | 0, 1, 11 |

The security review was published on 2026-12-31, when its repairs were in production.

## Can it be read?

- **The interface**: [design](../../../design-system/reviews/platform-2026-12/design.md) and
  [legibility](../../../design-system/reviews/platform-2026-12/readability.md). The parts are better than most of what is on the market
  and the states are truthful. The screens are not composed: on the first screen of a dashboard the data gets nothing, in Explore
  15% of it. Charts round until different values look alike.
- **The code**: [the data path](code-data-path.md), [the services and the app](code-services-and-app.md). Sound and careful, and
  expensive to take over: the same thing is written out in two to thirty places, and most defects sit where copies parted.
- **The repository's documents**: [prose.md](prose.md), with [a worked example](prose-example-query.md). Honest and well evidenced,
  485,000 words long, and not usable to look something up: a sample held 73 sentences that are false today.

## How far to trust this

- Each area was tried by somebody who did not build it, with real senders and readers beside viz where they exist, and
  written as tests that anybody can run again: [`e2e/README.md`](../../../e2e/README.md).
- The tests were tried too: their authors spoiled viz's answers one at a time and saw the right test fail. The numbers, and what
  was missed at first, are at the end of each report.
- One day, one machine, one region of Cloudflare, tenants with minutes to hours of data. Nothing here says how viz behaves after
  a year, at ten times the load, or on a real phone. Each report ends with what was not tested.
- The deployments, their cost and how they are taken down: the shared one in
  [`review-stage.md`](../../../spikes/s23-platform-review/review-stage.md), the operations' own in [S23](../../../spikes/s23-platform-review/README.md).
