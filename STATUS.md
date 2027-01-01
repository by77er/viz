# Where viz stands

What runs, what is switched off, what waits for a decision, what does not exist, and what is known to go wrong. Only what a user or
whoever runs viz would notice: the rest is in each component's README. A pull request that builds, repairs or switches on one of these
changes this page too. The names in brackets are findings of the [review of December 2026](design/reviews/platform-2026-12/README.md)
and entries of [the decisions](design/DECISIONS.md).

Each row was checked on 1 January 2027.

## Running in production

At [viz.bitcru.sh](https://viz.bitcru.sh), from `main`. Every push to `main` is deployed.

| What | Since |
|---|---|
| Metrics by Prometheus Remote Write and OTLP, read with PromQL, also from Grafana | 19 November 2026 |
| Monitors: thresholds, anomalies and objectives, with alerts to webhooks and Slack, and silences | 19 November 2026 |
| The tools for AI agents, over MCP with OAuth or a key | 19 November 2026 (logs and traces: 1 January 2027) |
| Iceberg tables of everything that is stored | 19 November 2026 |
| The web app: Explore and Settings | 28 November 2026 (dashboards, and monitors: 5 December) |
| Logs and traces by OTLP, logs by Loki's push API, read with LogQL and TraceQL | 5 December 2026 |
| The public documentation | 9 December 2026 |
| The demo at [demo.viz.bitcru.sh](https://demo.viz.bitcru.sh): a recording, which ends by itself on 31 March 2027 | 1 January 2027 |

**Nobody is told when one of these stops** (OPS-F2). [`/healthz`](https://viz.bitcru.sh/healthz) answers 503 while one of the Workers does not
answer, and nothing asks it. [deploy/RUNNING.md](deploy/RUNNING.md) says what to look at once a day, and what to do then.

## Built, and switched off

| What | Why | What turns it on |
|---|---|---|
| The part of a deploy's check that stores data and reads it back | Production has no key for it, so a release that stores nothing would pass (OPS-F1) | The secret `SMOKE_KEY` ([deploy/README.md](deploy/README.md)) |
| A tenant of more than about 16,000 files at once | A release before D47 could not read its ledger, and going back must stay possible | `LEDGER_STATE_MAX_BYTES` on viz-ingest |
| Ceilings on the limits that a tenant may set for itself | Nobody has set any | `LIMIT_CEILINGS` on viz-ingest and viz-control (D85) |
| All end-to-end suites on a copy of viz that GitHub puts up and takes down | It starts by hand, and has not been run there | "End to end" under the repository's Actions |
| A listing in the MCP Registry | Not yet: decided on 10 December 2026 | The owner (D98) |

## Waiting for a decision by the owner

| What | Until then |
|---|---|
| How many requests one tenant may make (SEC-F10) | No limit. What it may send is limited, in bytes of logs and traces a second and in active series |
| Whether a person stays signed in | The app knows a key until its tab is closed |
| When the old address, `vis.bitcru.sh`, goes (D75) | It takes and answers data, and sends people to the new one |
| Whether the demo is recorded again before it ends on 31 March 2027 (D97) | The documentation links to it |
| Whether a tenant may read its own Iceberg tables, and how (STO-F3) | Only whoever runs viz can |
| Whether an agent may propose a monitor | It can test one on past data, and a person makes it with the API |
| Whether two uses of one refresh token at the same moment are forgiven (MCP-F14) | The application has to be approved again |
| How much a shard keeps while files cannot be written (OPS-F3; D113, point 15) | 64 MiB: a minute of much logging |
| Whether viz keeps every line of its own logs about storing (D113) | One run in a hundred |
| Whom to ask for a tenant, and whom to tell about a fault | viz.bitcru.sh names nobody |
| Whether a pull request may be merged while "CI passed" is red | GitHub allows it |

## Not built

| What | What happens instead |
|---|---|
| Logs and traces in the app | Explore takes PromQL. Grafana, the HTTP APIs and agents read all three |
| Making or changing dashboards, monitors and most settings in the app | The API, or an agent for dashboards |
| Importing Grafana's dashboards | `dashboard/` reads their JSON, and no command, tool or page offers it |
| Accounts for people, with roles | Keys. A person has one, and what it may do is fixed when it is made |
| Alerts by email or telephone | Slack and webhooks. An email address is stored and not used |
| Fetching metrics from targets, and reading other stores | Programs send their data, or a Collector, Prometheus or Alloy does |
| An agent that looks into an alert by itself | An agent that a person starts can |
| Following logs live | Ask again |
| Exponential and native histograms, counters as deltas, exemplars | Refused and counted in the answer: cumulative counters and histograms with buckets are taken |
| The type, help and unit of a metric | `/api/v1/metadata` is empty |
| Coarser data for long ranges | A query over months reads every sample, and may be refused for its size |
| Notes on charts, and heatmaps as pictures | A heatmap is a table |
| Silences for something that does not fire yet | Silence it when it does |
| The pages of Grafana's Logs Drilldown that need log volume or patterns | Grafana's Explore |
| Backups, and bringing a tenant back | The files and the ledger's log stay on R2, and nothing restores from a copy |

## Known to go wrong

| What | When | Finding |
|---|---|---|
| A question about logs or traces is refused for its size | Over 30,000 lines or 18,000 spans: seconds of a busy service, hours of a quiet one | QRY-F2, OPS-F5 |
| A query of over 20,000 series is refused, and answered a little later | In the first seconds of a tenant's data | OPS-F14 |
| The documentation gives no numbers for what a query may ask | A query is refused, and the answer names the limit | QRY-F5 |
| Some of the trace tags that are offered have no values | In Grafana's search builder for traces | QRY-F9 |
| New logs are refused after about a minute, metrics after three, and nobody is told | When files cannot be written, because R2 or the queue does not answer | OPS-F3, STO-F5 |
| Storage needs a person, and there is no tool for the repair | After a batch or a file that cannot be read | STO-F4, STO-F6, STO-F10 |
| People are told that an alert is over, though it goes on | A monitor is changed while it fires | MON-F4 |
| An alert comes late, and nothing says so | Another group of the same tenant has many rules that run every few seconds | MON-F10 |
| A monitor looks as if it had not been checked for minutes | It is healthy and nobody asked about it | MON-F22 |
| An anomaly monitor says "resolved" of a fault that stays | After 2 to 16 minutes, with the detector it has by default | MON-F11 |
| No anomaly monitor of a group can be changed | One of them has the seasonal detector with its defaults | MON-F7 |
| A recorded series goes on for five minutes | After its source has ended | MON-F8 |
| An agent is told that healthy panels are outliers | On a dashboard with a heatmap, or a table of different units | MCP-F5 |
| A person is not told where to decide about what an agent proposed | Whenever an agent proposes a change: only the API has it | MCP-F6 |

The smaller ones are in the review's list of [what is open](design/reviews/platform-2026-12/open.md).
