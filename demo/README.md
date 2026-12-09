# demo: a live, synthetic viz stage

A fictional shop (`frontend`, `checkout`, `payments`, `inventory`, `database`) whose metrics, traces
and logs are made up deterministically and pushed into a viz stage every minute, with dashboards
and monitors seeded through the real APIs, and an incident on a schedule so the monitors go
pending, firing and resolved by themselves. The `demo` stage serves it, read-only and without a
key, to anyone with its URL (public read mode, D93), at `https://demo.viz.bitcru.sh` (D94).

Everything here is viz's own code (Apache-2.0). No third-party code, data or tests.

## What is implemented

| File | What it does |
|---|---|
| `src/rng.ts` | Seeded hashing (FNV-1a, a murmur finaliser), uniform and normal draws keyed by (seed, minute, route, …), ids that are never all zero. No state: any minute can be made alone, in any order. |
| `src/schedule.ts` | The incidents, in UTC (below), with their severity ramp. |
| `src/shop.ts` | The shop: services, two pods each, nine routes with their peak rates, status mix and latency (log-normal); a diurnal load (peak 17:00 UTC, trough at night, weekends at 75%); what each incident does to each route. |
| `src/metrics.ts` | 347 series in Prometheus Remote Write 1.0: `http_requests_total` and `http_request_duration_seconds` (histogram) per service, pod, route, method and status; `pod_cpu_usage_cores`, `pod_memory_working_set_bytes`, `up`; `checkout_orders_queue_depth`; `pg_connections_active`/`_max`, `pg_locks_waiting`, `pg_query_duration_seconds` (histogram); `inventory_stock_units`. Counters run from 00:00 UTC (a reset each midnight, as a restart would). Four samples a minute (at :00, :15, :30, :45). |
| `src/visits.ts` | Sampled visits (one in 40, plus up to 30 failing ones a minute) as traces: storefront → checkout → inventory (and its database call) → payments → the card provider, with the incident's errors and timeouts in them. |
| `src/otlp.ts` | OTLP/JSON for `/v1/traces` and `/v1/logs`: resource attributes (`service.name`, `service.namespace` = `shop`, `deployment.environment.name` = `demo`, `service.instance.id`, `k8s.pod.name`), access logs for each server span, error logs with their trace and span ids, slow-query warnings, background lines, and incident lines. |
| `src/prw.ts` | The Remote Write protobuf and Snappy (literal blocks only) encoders. |
| `src/push.ts` | Sends a time range: metrics to `/api/v1/write` (chunks of five minutes), spans and logs gzipped to `/v1/traces` and `/v1/logs`. |
| `src/feeder.ts` | `viz-demo-feeder`, a Worker on a one-minute cron that sends the previous whole minute. It stops by itself at `EXPIRES_AT`: a missing or unreadable deadline counts as passed, the minute it sends is the one that ended before `now` (so nothing timestamped at or after the deadline is ever sent), and every request checks the deadline again just before it goes. Its `fetch` handler answers 404 to everything. |
| `src/catalog.ts` | The dashboards and monitors the seed writes (below). |
| `scripts/demo.mjs` | The operator script: `keys`, `seed`, `backfill`, `feeder-up`, `feeder-down`, `verify` (header of the file). |
| `scripts/mutants.mjs` | Breaks the deadline, the minute sent, determinism and the schedule one at a time, on a copy of `demo/` outside the work tree, and reports which test caught each. |

### What the owner sees

Dashboards (viz.dashboard/v1, through control's dashboards API):

- **Shop overview** (`shop_overview`): request rate, error ratio, p99 latency and orders as stats;
  request rate and errors by service; the order queue; a routes table; a note on what the demo is.
- **Service drilldown** (`service_drilldown`): one service at a time (variable `service`, default
  `payments`): rate by route and status, latency quantiles, CPU and memory by pod.
- **Infrastructure** (`shop_infrastructure`): pods' CPU and memory, Postgres connections, locks
  and query latency, stock levels.

Monitors (through the ruler's monitors API, all evaluated every minute):

| Monitor | Fires when | Incident that trips it |
|---|---|---|
| Checkout error ratio above 5% | the checkout `POST /api/orders` 5xx ratio over 5 minutes > 0.05 for 2 minutes | payments |
| Payments p99 latency above 1 s | p99 of `payments` over 5 minutes > 1 s for 2 minutes | payments |
| Postgres connection pool above 85% | `max(pg_connections_active / pg_connections_max)` > 0.85 for 2 minutes | database |
| Order queue backing up | `max(checkout_orders_queue_depth)` > 100 for 1 minute | payments |
| Storefront 5xx anomaly | the robust z-score detector on the storefront's 5xx rate | payments |

Incident schedule (UTC, every day):

- **Payments: the card provider times out**, every hour from :20 to :32 (ramping in over the
  first minute and out over the last). Charges fail (up to 32%) after 3 s, checkout and the
  storefront's checkout return 5xx, the order queue grows about 27 a minute and drains over
  about 6 minutes after.
- **Database: lock contention**, every three hours from 01:45 to 01:55, then 04:45, 07:45, 10:45,
  13:45, 16:45, 19:45 and 22:45. Inventory gets up to ten times slower, the connection pool fills,
  locks wait, and Postgres logs `ShareLock` waits.

## What is not implemented

- **Older history.** Ingest accepts samples up to 60 minutes old (5 ahead), spans and log records
  up to 24 hours old (`edge/src/limits.ts`, `DEFAULT_LIMITS`). So the backfill gives the last 55
  minutes of metrics and the last 6 hours of spans and logs; longer charts fill as the feeder runs.
  A week of metric history would need a raised `acceptBackMs` for the stage, which was not done.
- **Missed minutes are not re-sent.** If a cron run fails, that minute stays empty (a gap on the
  charts). The feeder sends one minute per run and keeps no state.
- **No exemplars, no native histograms, no OTLP metrics**: metrics go in by Remote Write only.
- **Fixed shape.** One seed, one shop; nothing is configurable except the seed (`SEED`).
- **The feeder's walk from midnight.** Counters are computed from 00:00 UTC each time, so late in
  the day a run takes longer (about 190 ms of CPU for the minute at 17:25, measured here in Node).

## How it was verified

(Filled in below as the stage runs: commands and results, each number labelled as measured here,
measured on Cloudflare, or modelled.)

## Known risks

- The incident is periodic, and a monitor's `for` may make a short incident minute miss; the
  schedule is longer than every `for` plus the 5-minute rate windows.
- A Rate Limiting binding counts per Cloudflare location, not globally; the deployment-wide bound on
  public reads is the budget object (D93).
- The feeder runs as a cron Worker; Cloudflare may skip or delay a run, which leaves a gap.

## Worst-case cost, stated before anything was deployed

Modelled, at Workers Paid list rates (training knowledge: Workers $0.30 per million requests and
$0.02 per million CPU-ms; Durable Objects $0.15 per million requests, $12.50 per million GB-s,
$1.00 per million rows written, $0.001 per million rows read; R2 $4.50 per million class A and
$0.36 per million class B operations, $0.015 per GB-month; Queues $0.40 per million operations;
KV $0.50 per million reads), **with no included allowance**, for one week (the stage expires
2026-12-16T00:00:00Z, about 6.2 days after the first deploy; a full week is counted):

| Item | Upper bound for the week | Cost |
|---|---|---|
| Feeder: 10,080 cron runs, at most 400 ms CPU each | 10,080 requests, 4.0 M CPU-ms | $0.08 |
| Ingest: 3 requests a minute through gateway and ingest | 61,000 Worker requests | $0.02 |
| Ruler: 5 monitors a minute, each a query | 50,400 evaluations | (in the lines below) |
| Owner and visitors with a key: 2,000 page loads of 20 queries | 40,000 queries | (in the lines below) |
| All Worker requests, ×4 for internal hops | at most 1 M | $0.30 |
| CPU, all Workers | at most 40 M CPU-ms | $0.80 |
| Durable Object requests | at most 2 M | $0.30 |
| Durable Object duration (billed active time only, spike S0) | at most 200,000 GB-s | $2.50 |
| SQLite rows written / read | at most 2 M / 1,000 M | $2.00 + $1.00 |
| R2 class A / class B / storage | at most 100,000 / 2 M / 2 GB | $0.45 + $0.72 + $0.03 |
| Queues | at most 200,000 operations | $0.08 |
| KV reads | at most 300,000 | $0.15 |
| Custom domain (Workers Custom Domains are free), Rate Limiting binding | | $0 |

**Stated worst case before deploying: under US$8.50 for the week**, without public read mode;
expected (modelled) well under US$2. Public read mode is turned on only after the base cost is
measured on Cloudflare and a budget is chosen that keeps the whole week under US$10 (below).

## Public read mode: cost, stated before it was turned on

Written 2026-12-09 at 19:15 UTC, after the stage had run 30 minutes without the mode and before the
key secret that turns it on was put.

**Base, measured on Cloudflare** (`spikes/s10-signals-trial/analytics.mjs`, window 19:00–19:12 UTC,
feeder and ruler only, plus a few verification reads): 103 Worker requests, 7,934 CPU-ms, 1,519
Durable Object requests, 32 GB-s, 18,489 rows read, 1,043 rows written, R2 45 class A and 276 class B,
36 queue operations: **US$0.0022 at list rates** for 12 minutes, so about **US$1.85 a week**
(extrapolated). Counted at twice that, **US$3.70**, for what the window did not hold (the evening's
incidents, a database incident, a day's growth of the feeder's walk from midnight, compaction).

**One injected public read, modelled from measurements on this stage** (the heaviest reads the
engine accepts, tried with the reader key between 18:50 and 19:00 UTC: a 7-day range, a 7-day histogram, a regex
over every series, a subquery, a Loki range over 4 h, a Tempo search over 4 h): the engine refuses
what is too heavy in 0.4–2 s; the most CPU seen in viz-query was 834 ms (a refused Loki query), metric
queries at most 100 ms. Bounded at 1 s of CPU, 30 Durable Object requests, 2 GB-s, 100 R2 class B
reads and the rows they read: **at most US$0.0001 a request** (modelled).

**The mode's limits** (`deploy/README.md`, "Public read mode (D93)"): 60 a minute per client address
(per Cloudflare location), 300 a minute for the whole stage, and **50,000 in all** until it expires.
The lifetime total is what bounds the money: 50,000 × US$0.0001 = **US$5.00** at most, whatever the
number of clients or addresses.

| | Week, worst case |
|---|---|
| Base (measured, counted twice) | US$3.70 |
| Public reads (50,000 at the modelled worst) | US$5.00 |
| Custom domain, Rate Limiting binding, budget object storage | US$0 (Custom Domains are free; the budget object writes 2 rows a lease) |
| **Total** | **US$8.70, under US$10** |

Not bounded by the mode, and stated separately: requests that it **refuses** (429, 401 or 404 at the
gateway) still cost a Worker invocation, about US$0.30 per million plus under 1 ms of CPU each. That
is the floor of any public Worker, the same for this stage without the mode and for production; a
flood of 10 million refused requests in the week would add about US$3.20. Cloudflare's own DDoS
protection is in front of it. The kill switch (`wrangler secret delete VIZ_PUBLIC_READ_KEY --name
viz-demo-gateway`) ends the injected reads at once; it does not stop refused requests from arriving.
