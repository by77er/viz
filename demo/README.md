# demo: the demo shop, live and recorded

A fictional shop (`frontend`, `checkout`, `payments`, `inventory`, `database`) whose metrics, traces
and logs are made up deterministically, with dashboards and monitors seeded through the real APIs and
an incident on a schedule.

**The public demo is a recording** (D97): `viz-demo-frozen`, one Worker that serves the web app and a
read-only API answering as of one instant, T = 2026-12-09T20:28:00Z, eight minutes into a payments
incident with three monitors firing. It is at `https://demo.viz.bitcru.sh` (D94) until
2026-12-16T00:00:00Z, and answers 410 after (a page that says the demo has ended). It was recorded from the live `demo` stage, which ran
from 18:40 UTC to 21:33 UTC on 2026-12-09, was public read-only for part of that time (D93, not
adopted), and was then deleted (the second half of this file).

Everything here is viz's own code (Apache-2.0). No third-party code, data or tests.

## The public demo: a recording (D97)

### How to read it

Open the address: the app lands on **Shop overview** with the notice "A recording of the synthetic
demo shop as of 9 Dec 20:28 UTC." (in the reader's zone). Every page answers as of T: a range that
ends "now" ends at 20:28, Show later stops there, and nothing refreshes. **Explore** runs any PromQL
over the 24 hours before T with the real query engine; no preset is longer, Show earlier stops at
the start, and a range that reaches before it says so. **Monitors** shows the five monitors as the ruler had
them at T: Payments p99, Order queue and Checkout error ratio firing; the storefront anomaly and the
Postgres pool "not evaluated yet" (the ruler issue under Known risks, recorded as it was). There is no
sign-in and nothing can be changed. A request the recording holds no answer for says so: "Not in this
recording" (404 `not_recorded`), as an empty state with a way back, never a fault.

### What is implemented

| File | What it does |
|---|---|
| `frozen/src/worker.ts` | The Worker. Serves the app's build by `app/serve.json`'s rules (documents, hashed assets, files; spike S14's pattern) with `X-Robots-Tag: noindex`; sends `/api/*` and `/loki/*` to `api.ts`; limits the engine routes to 120 a minute per client address (a Rate Limiting binding); refuses to start if `FROZEN_AT` is not the recording's and the snapshot's instant, or `EXPIRES_AT` is not a time; 410 on every path from `EXPIRES_AT`: the API's as JSON, every other path as the ended page, whose font it serves only then. |
| `frozen/src/ended.ts` | The ended page (design review 2, B1): a minimal HTML document with a viewport meta, the system's sans at body size, and the ground and ink colours of both themes, its CSS generated from `design-system/project/tokens.json` when the Worker is built. |
| `frozen/src/api.ts` | The API as of T. `query`, `query_range`, `labels`, `series` and `label/<name>/values` go to the query engine (`engine/wasm-query`, the module viz-query runs) over the snapshot, with viz-query's own parameter parsing (`query/src/params.ts`) and limits; an instant query without `time` is evaluated at T. `/api/v1/public` is the descriptor (`contracts/public.ts`: `readOnly`, `frozenAt`, `heldFrom` (where the snapshot begins), `landing`, `expiresAt`, `notice`). Dashboards and rules are filtered as control and the ruler filter them (`q`, `tag`, `owner`; `type`, `rule_group[]`, `rule_name[]`). Every other read is answered from the recording by its canonical request (parameters sorted by name), or `not_recorded`; any write is `read_only` (405). |
| `frozen/scripts/snapshot.ts` | The snapshot: the 24 hours of the shop's 347 series up to T, made by `src/metrics.ts` with the feeder's seed and put through the path the stage's data took (Remote Write body → edge's `decodeRemoteWrite` and `Collector` → VZB1 batches → the storage engine's `encodeSegment`) into `metric_series` and `metric_samples` Parquet per UTC day, with `manifest.json` and the `files.ts` that imports them. |
| `frozen/scripts/frozen.mjs` | The operator script: `snapshot`, `recording` (assembles `recording/recording.json` from what was read off the stage; refuses a key-shaped string or a non-200 answer; names the seed key "demo seed" in monitor history, as control names it on dashboards), `assets` (the app's build and the ended page's font), `config --rate-id <n> [--domain]`, `rate-id`, `verify <url>` (24 checks with no key) and `destroy`. |
| `frozen/scripts/mutants.mjs` | Breaks the Worker's properties one at a time on a copy outside the work tree. |
| `frozen/recording/recording.json` | 38 answers read off the stage at T with its read-only key: the monitors (three lists, five monitors), rules, alerts, the three dashboards and their list, build information, Tempo searches over the hour before T and the 13 traces they list, Tempo tag names, and Loki labels, values and three queries. |
| `frozen/recording/live-queries.json` | 13 metric reads answered by the live stage after T (range and instant queries, label names and values, over windows the stage held), which the tests hold the snapshot's answers to, byte for byte. |
| `frozen/test/frozen.test.ts` | 20 tests in the Workers runtime (`@cloudflare/vitest-plugin`) against the real snapshot. |

### What is not implemented

- **Traces and logs answer only the requests recorded.** The app has no page for them; any other
  Tempo or Loki read is `not_recorded`.
- **24 hours of metrics.** A range before 2026-12-08T20:28Z is drawn empty. The app says so (the
  descriptor's `heldFrom`) and offers no preset longer than the recording, but a link may still
  ask for one (`from=now-7d`): it is drawn with one day of data and the note.
- **The monitors are as recorded**, including two in "not evaluated yet" (Known risks); their
  charts are drawn by the engine from the snapshot and agree with the recorded states.
- **No new recording without a stage.** Recording again needs a running stage of the release and its
  read-only key (How to record it again).

### What is deployed (from 2026-12-09, expires 2026-12-16T00:00:00Z)

Created on the account, measured on Cloudflare (the deploy's output and the API):

| Kind | Name |
|---|---|
| Worker | `viz-demo-frozen` (static assets: the app's 11 files and the ended page's font; deployed 20:57 UTC on workers.dev only, then 21:00 UTC with the domain, then 23:04 UTC with design review 2's fixes, version 9619fbda, then 00:13 UTC on 10 Dec with review 3's, version c2ffa410) |
| Hostname | `demo.viz.bitcru.sh`, a Workers Custom Domain of `viz-demo-frozen` (moved from `viz-demo-gateway` at 21:00 UTC, D94); its workers.dev address also answers |
| Rate Limiting id | 7075 (`viz-demo-frozen/QUERY_RATE`, 120 a minute per address, allocated by `frozen.mjs rate-id` from the 7000+ range) |
| Variables | `FROZEN_AT` = 2026-12-09T20:28:00Z, `EXPIRES_AT` = 2026-12-16T00:00:00Z |

No secret, Durable Object, R2 bucket, KV namespace, queue or cron. The upload is 8,306.68 KiB,
3,960.81 KiB compressed (8,282.71 and 3,954.18 KiB before review 2); the Worker starts in 1 ms
(wrangler's report).

The redeploy of 23:04 UTC was stated first at the same worst case (below: about US$0.15 an hour per
address flooding the engine, plus US$0.30 per million other requests) and changed nothing else on
the account: the 15 custom domains are identical before and after (hostname, service, id), and of
the account's Workers only `viz-demo-frozen`'s modification time changed (the API's lists, read
before and after).


### How it was verified

Every number says what kind it is: measured here (this machine), measured on Cloudflare, or modelled.

**Here** (2026-12-09, Cloudflare credentials removed, vitest with a fresh module cache per run, the
suites under the machine lock):

- `npm test` in `demo/`: the generator's 3 files, 28 tests, and the frozen Worker's 19 tests, pass;
  `npm run typecheck` passes (both projects). After design review 2 (23:00 UTC): the frozen Worker's
  suite, **20 of 20** (`npx vitest run --config frozen/vitest.config.ts`); typecheck passes. The
  generator was not changed and not rerun.
- **The snapshot answers as the stage did**: the 13 live reads in `live-queries.json` compared with
  the Worker's answers on `data`, byte for byte (test "gives the stage's own answers").
- **It fits the Worker's limits**: the upload is 8.28 MB, **3.95 MB compressed** (wrangler's dry
  run; the limit is 10 MB): the engine about 1.5 MB, the snapshot 3.4 MB raw (2.1 MB compressed).
  A dashboard's queries took **2 to 225 ms of CPU** each and the engine's memory peaked near **18 MB**
  (measured here, in Node; `limits.cpu_ms` is 1,000, and the engine is started afresh past 48 MiB).
- `frozen.mjs verify http://127.0.0.1:18960` against `wrangler dev --local`: **22 of 22** (24 checks
  since review 2).
- **The ended page** (`wrangler dev --local` with a past `EXPIRES_AT`): a document path answers 410
  `text/html` with the viewport meta, the system's sans at 15/24 px and both themes' colours; an API
  path answers 410 JSON; the font is served then and is 404 before (test "ends with a page a phone
  can read"; images `ended-*` in the review).
- The app in both themes at 1440 and 400 px on every page and state, against this Worker
  (`design-system/reviews/public-demo-frozen/`).

**On Cloudflare after design review 2** (2026-12-09, 23:05 UTC, with no key, from this machine):

- `frozen.mjs verify` on workers.dev and on `https://demo.viz.bitcru.sh`: **24 of 24** each (the 22
  below, `heldFrom` 24 h before T, and the ended font 404 before the end).
- **A browser tour at 400 px on both addresses** (Chromium, no key): the notice reads "A recording
  of the synthetic demo shop as of 9 Dec 20:28 UTC."; an unknown monitor reads "Not in this
  recording. This demo recorded five monitors; this link names another. See every monitor", and an
  unknown dashboard "This recording has three dashboards; this link names another."; Explore over
  7 d says "The recording holds 8 Dec 20:28 to 9 Dec 20:28; earlier is empty."; no page asks
  whoami; Settings has no Scopes; no "ago" or "(now)" anywhere. Console: on workers.dev, only the
  unknown monitor's and dashboard's own 404 (the browser logs any 404); on the hostname also the
  zone's Web Analytics (Known risks).
- The ended page cannot be seen on Cloudflare before 16 Dec; it is checked locally (above).

**On Cloudflare** (2026-12-09, with no key, from this machine):

- `frozen.mjs verify` on workers.dev (20:58 UTC) and on `https://demo.viz.bitcru.sh` (21:01 UTC):
  **22 of 22** each. They cover:
  - the descriptor with `frozenAt`;
  - the six documents;
  - an Explore query through the engine;
  - an instant query at T with the order queue backed up;
  - the three dashboards and each one;
  - a monitor firing;
  - the rules;
  - a trace search, a trace and logs, as recorded;
  - an unrecorded request (404 `not_recorded`);
  - a write (405 `read_only`);
  - whoami not recorded (no sign-in behind it);
  - no key-shaped string in any answer.

  The first run on the hostname, 40 s after the move, failed 5 checks while edges still answered
  from the gateway. Ten reads in a row then all came from the frozen Worker, and the rerun passed.
- **A browser tour of every page on both addresses** (Chromium, no key). It found:
  - the notice on every page;
  - Shop overview "10 panels, all answered", Service drilldown 8 and Infrastructure 9;
  - Explore drawn with 4 series;
  - the firing monitor;
  - "Not in this recording" for an unknown monitor;
  - no sign-in or sign-out anywhere;
  - no console error on workers.dev.

  On the hostname there is one console error per page: Cloudflare Web Analytics, which the zone
  injects and the app's CSP blocks (Known risks).
- **The key is never involved.**
  - A tab given a dummy key in `sessionStorage` loses it on the first load.
  - The only requests that carried it were that load's `whoami` and `buildinfo`, sent with the
    descriptor's read; none after.
  - No answer holds a key-shaped string.
- **Speed** (Chromium from this machine, 7 runs, fresh context each, measured on Cloudflare):
  - the landing's first panel answered: median 1,066 ms;
  - all 10 panels: 1,156 ms (warm reload: 894 ms);
  - an Explore chart: 555 ms.
- **TLS on `demo.viz.bitcru.sh`:** TLS 1.3, a Google Trust Services certificate (WE1, valid to
  2027-03-09), the hostname verified by curl.
- **The account's custom domains before and after the move:** 15 both times. Only
  `demo.viz.bitcru.sh` changed service (`viz-demo-gateway` to `viz-demo-frozen`); every other
  hostname's service and id is unchanged.

- **The first hour on Cloudflare** (measured on Cloudflare: `workersInvocationsAdaptive` for
  `viz-demo-frozen`, 2026-12-09 20:57 to 21:57 UTC, read at 22:03 with
  `spikes/s10-signals-trial/analytics.mjs --only workers`). Almost all of it is this work's own
  verification (verify twice, the browser tour, the speed runs, the CLS reloads):

  | Invocations | Errors | CPU | CPU per invocation | Wall time | Memory |
  |---|---|---|---|---|---|
  | 897 | 0 | 7.27 s | p50 0.7 ms, p90 21 ms, p99 98 ms, max 161 ms | p50 5 ms, p99 163 ms, max 340 ms | p99 25 MB (WASM 15 MB) |

  Cost at list rates, with no included allowance: **US$0.0004** (US$0.00027 for requests and
  US$0.00015 for CPU). No Durable Object, R2, KV or queue use, as the Worker has no binding. Static
  files that Cloudflare serves without invoking the Worker are not in this dataset; they are not
  billed. For 20:57 to 21:38 the dataset first labelled the rows `__unknown__` and later
  `viz-demo-frozen`. The filter is by script name either way.


### Mutants

On a copy of `demo/` (with the `contracts/`, `edge/src`, `engine/wasm-query`, `query/src`, `shard/src`,
`app/serve.json` and `design-system/project/tokens.json` it imports) outside the work tree, each run with
its own module cache, under the machine lock (2026-12-09, after design review 2, 23:08 UTC):
`node frozen/scripts/mutants.mjs` → **26 of 26 killed** (17 before review 2, nine added for it). After
review 3 (2026-12-10 00:05 UTC), with three more: **29 of 29 killed**.

| Mutant | Caught by (one of) |
|---|---|
| expiry: the API never ends | ends: after the expiry every path is 410 recording_ended |
| expiry: the instant of expiry still answers (> for >=) | ends: after the expiry every path is 410 recording_ended |
| expiry: the app's files are served after it | ends: after the expiry every path is 410 recording_ended |
| expiry: a deployment without a readable EXPIRES_AT runs for ever | refuses a configuration whose instant is not the recording's and the snapshot's |
| read-only: a write reaches the recorded answers | refuses every write as read_only (405), whatever the path |
| read-only: the engine routes take any method | refuses every write as read_only (405), whatever the path |
| truthful: an unrecorded read is a fault (500) | says "not in this recording" for a read it did not capture, as 404 not_recorded |
| truthful: an unrecorded read is an empty success | says "not in this recording" for a read it did not capture, as 404 not_recorded |
| frozen: an instant query with no time is evaluated now | evaluates an instant query with no time at the frozen instant |
| frozen: the descriptor drops the instant | says this is a recording of synthetic data, of when, from when, until when, and where to land |
| frozen: a build whose instants disagree is served | refuses a configuration whose instant is not the recording's and the snapshot's |
| recording: parameters are looked up in the order sent | answers a trace and its logs as recorded |
| recording: the rules filter ignores the type | filters the rules as the ruler does |
| recording: the dashboards filter ignores the tag | filters the dashboards as control does |
| cost: the engine routes are not limited | is limited per address on the engine routes only |
| truthful: the end is said as an ISO timestamp | ends with a page a phone can read: its width, the system sans at body size, the tokens in both themes (review 2 B1) |
| files: a document is served without the robots header | serves the documents by app/serve.json, and nothing else |
| ended: the page has no viewport, so a phone shrinks it (B1) | ends with a page a phone can read … |
| ended: the page is plain text (B1) | ends: after the expiry every path is 410 recording_ended |
| ended: a colour is typed by hand, not the token (B1) | ends with a page a phone can read … |
| ended: the dark theme gets the light colours (B1) | ends with a page a phone can read … |
| ended: the text is not at body size (B1) | ends with a page a phone can read … |
| ended: its font is not served after the end (B1) | ends with a page a phone can read … |
| ended: the API's paths get the page, not their JSON (B1) | ends: after the expiry every path is 410 recording_ended |
| descriptor: where the metrics begin is left out (M2) | says this is a recording of synthetic data, of when, from when, until when, and where to land |
| notice: the data is not said to be synthetic (n2) | says this is a recording of synthetic data, … |
| ended: the wide gutter is the narrow one (N3-3) | ends with a page a phone can read … |
| ended: the gutter does not narrow on a phone (N3-3) | ends with a page a phone can read … |
| ended: the sentence says "this demo" again, without "synthetic" (N3-2) | ends with a page a phone can read … |

The app's mutants for the recording mode are in `app/README.md` ("A recording: the public demo").

### Known risks

- **Two monitors read "not evaluated yet"** in the recording (the storefront anomaly and the Postgres
  pool). That is what the live ruler answered at T: it keeps each rule's health in memory only and
  answers `unknown` after a group's runtime is rebuilt (the live stage's Known risks, below). It is
  recorded faithfully, not fixed here.
- **Cost is per request, with no total bound.** A public Worker can be called by anyone; the
  rate limit bounds one address, not many (Worst-case cost). Deleting the Worker ends it at once.
- **The recorded answers belong to this release.** A later app that reads a different shape from
  control or the ruler would show errors here; the demo is re-recorded from a stage of that release.
- **The zone injects Cloudflare Web Analytics** on `demo.viz.bitcru.sh` (not on workers.dev). The
  app's Content Security Policy blocks it, which leaves one console error per page. It is a zone
  setting for `bitcru.sh`, outside `viz-`, so it was not changed.
- **The engine path runs a query engine on visitors' queries.** Its own limits apply (series,
  samples, 1 s of CPU); a query it refuses costs at most that.

### Worst-case cost, stated before it was deployed

Modelled, at Workers Paid list rates (training knowledge: US$0.30 per million requests, US$0.02 per
million CPU-ms), **with no included allowance**. The Worker has no other binding: no Durable Object,
R2, KV, queue, cron or secret, so it costs nothing while nobody calls it.

| | Bound | Cost |
|---|---|---|
| A static file, a recorded answer, the descriptor | a request and about 1 ms of CPU | US$0.0000003 |
| An engine query (Explore, a panel) | a request and at most 1,000 ms of CPU (`limits.cpu_ms`); 2 to 225 ms measured here | at most US$0.00002 |
| One visitor's tour (every page, a few Explore queries; about 150 requests, 10 s of CPU) | modelled | about US$0.0003 |
| One address flooding the engine: 120 queries a minute (the rate limit, per Cloudflare location) at the CPU cap | 7,200 an hour | **at most US$0.15 an hour per address and location** |
| One address flooding everything else (no limit) | requests at about 1 ms | US$0.30 per million |

**Stated worst case: about US$0.15 an hour for each address that floods the engine, plus US$0.30 per
million other requests; there is no ceiling across many addresses**, as for any public Worker
(Cloudflare's DDoS protection is in front of it). Expected for a week of visitors: well under US$1.
The rate limit is kept because an engine query can cost up to 66 times a plain request; without it
one address could spend about US$1.20 an hour. To stop it at once: `frozen.mjs destroy`.

### How to delete it

With the Cloudflare credentials, from `demo/`:

```
node frozen/scripts/frozen.mjs destroy
```

It deletes the custom domain `demo.viz.bitcru.sh` only if its service is `viz-demo-frozen` (so it
never takes another Worker's name), then the Worker. Then check: `GET
/accounts/<id>/workers/domains` lists no `demo.viz.bitcru.sh`, and `GET
/accounts/<id>/workers/scripts` no `viz-demo-frozen`. Its Rate Limiting namespace id is free once the
Worker is gone. Until it is deleted, it answers 410 on every path from 2026-12-16T00:00:00Z, at the
price of a request each.

### How to record it again

1. Deploy a stage of the release (`deploy/deploy.sh --stage demo`), seed it, backfill and run the
   feeder (`scripts/demo.mjs`), and wait until it holds the hours you want.
2. At the instant T, read every answer the app reads with the stage's read-only key
   (`frozen/recording/` says which: one `curl -H @<key file>` per request, into a state directory
   and a `rest/` directory with an `index.tsv` of `n, status, type, path`), and the metric reads to
   compare after T.
3. Set `FROZEN_AT` in `frozen/wrangler.jsonc`, then `frozen.mjs recording --state <dir> --rest
   <dir>`, `frozen.mjs snapshot`, `npm test`, and deploy as above.

## The live stage it was recorded from (2026-12-09, deleted)

What follows is the live stage: the generator and feeder (still the source of the snapshot), how it
was deployed, verified and measured, and its deletion.

### Live stage: what is implemented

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
| `scripts/demo.mjs` | The operator script: `keys`, `seed`, `backfill`, `feeder-up`, `feeder-down`, `verify`, `probe` (public read mode with no key: what must be refused is, and the key is in no answer) (header of the file). |
| `scripts/mutants.mjs` | Breaks the deadline, the minute sent, determinism and the schedule one at a time, on a copy of `demo/` outside the work tree, and reports which test caught each. |

#### What the owner sees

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

### Live stage: what is not implemented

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

### What was deployed (stage `demo`, 2026-12-09, deleted at 21:33 UTC the same day)

Created on the account, every name starting `viz-demo-`:

| Kind | Names |
|---|---|
| Workers | `viz-demo-gateway`, `-ingest`, `-query`, `-control`, `-ruler`, `-mcp`, `-publisher` (deploy/deploy.sh `--stage demo`), and `viz-demo-feeder` (this component, cron `* * * * *`, no route) |
| Durable Object classes | Publisher, Ledger, Shard, Tenant, Leaf, Notifier, RulerIndex, Ruler, and the gateway's PublicBudget |
| R2, KV, Queues | bucket `viz-demo-lake`; namespace `viz-demo-config`; `viz-demo-flush`, `viz-demo-maint` and their `-dlq` |
| Rate Limiting ids | 7006–7011 (viz-demo-control's OAuth limits), one for `viz-demo-gateway/PUBLIC_RATE` (in `deploy/resources.json` of the deploying checkout, not committed) |
| Hostname | `demo.viz.bitcru.sh`, a Workers Custom Domain of `viz-demo-gateway` (D94); its workers.dev address also answers |
| Secrets | `OAUTH_CLIENT_KEY` (viz-demo-control, generated by deploy), `VIZ_PUBLIC_READ_KEY` (viz-demo-gateway, the reader key), `INGEST_KEY` (viz-demo-feeder, the feeder key) |

Public read mode: tenant `demo`, 60 a minute per client address, 300 a minute for the stage,
50,000 in all, until 2026-12-16T00:00:00Z. Everything stops by itself then: the feeder sends nothing,
the ruler stops evaluating (`VIZ_STAGE_EXPIRES_AT`), and the gateway lends no key. The resources stay
(and cost only their storage, a few MB of R2) until they are deleted.

#### How to read it (while it ran)

Open the stage's address: the app opens on Explore with the note "Public demo · read only · data is
synthetic". Dashboards → Shop overview is the place to start; Monitors shows the five monitors. At
:20–:32 past every hour the payments incident runs: Payments p99 goes pending about 2 minutes in and
fires about 2 minutes later, the order queue and checkout's error ratio follow, and all resolve a few
minutes after :32. Every third hour from 01:45 (04:45, 07:45, …, 22:45 UTC) the database incident
trips the connection pool monitor. The owner signs in with the owner key (Settings → Sign in with a
key) to acknowledge or silence; reloading the page without a key goes back to the public view.

#### How it was deleted (2026-12-09, 21:27 to 21:33 UTC)

From the checkout that deployed it, with the Cloudflare credentials:

```
node --experimental-strip-types demo/scripts/demo.mjs feeder-down --state <keys dir>   # 21:27:01
node deploy/resources.mjs destroy --stage demo                                          # 21:28:31 to 21:32:56
```

Before either, `GET /accounts/<id>/workers/domains?hostname=demo.viz.bitcru.sh` answered
`viz-demo-frozen`, and `resources.mjs list --stage demo` showed no domain of the stage's own Workers,
so `destroy` could not detach the hostname the recording now serves (it detaches only a domain whose
service is one of the stage's Workers).

| Deleted | How |
|---|---|
| `viz-demo-feeder` and its `INGEST_KEY` secret, cron trigger | `feeder-down` |
| the queue consumers of `viz-demo-flush`, `-flush-dlq`, `-maint`, `-maint-dlq` (all `viz-demo-ingest`) | `destroy` |
| Workers `viz-demo-gateway`, `-mcp`, `-ruler`, `-query`, `-control`, `-ingest`, `-publisher`, with their Durable Object namespaces and data and their secrets (`OAUTH_CLIENT_KEY`, `VIZ_PUBLIC_READ_KEY`) | `destroy` |
| queues `viz-demo-flush`, `-flush-dlq`, `-maint`, `-maint-dlq` | `destroy` |
| KV namespace `viz-demo-config` | `destroy` |
| R2 bucket `viz-demo-lake` (569 objects) | `destroy` |
| the Rate Limiting ids of 7 bindings (7006–7011 and the gateway's `PUBLIC_RATE`) | `destroy`, in `deploy/resources.json` |

`destroy` ended with exit 1, as expected: its leftovers check lists everything named `viz-demo-…`,
and found `viz-demo-frozen` and its domain `demo.viz.bitcru.sh`, and nothing else. Checked again
afterwards through the API (21:33 UTC): of Workers scripts, R2 buckets, KV namespaces, queues,
Durable Object namespaces and Workers custom domains, the only names starting `viz-demo` are the
Worker `viz-demo-frozen` and the domain `demo.viz.bitcru.sh` → `viz-demo-frozen`. The deploying
checkout's `deploy/resources.json` holds no stage, KV namespace or Rate Limiting id any more (it is
again identical to the committed file). `https://demo.viz.bitcru.sh/` still answers 200 from the
recording.

### Live stage: how it was verified

Every number says what kind it is: *measured here* (this machine), *measured on Cloudflare* (the
`demo` stage, read from outside through the public API or from Cloudflare's analytics API), or
*modelled*.

**Here** (2026-12-09, measured here):

- `cd demo && npx vitest run --maxWorkers=2 --fsModuleCachePath <fresh dir>`: 3 files, 28 tests
  pass; `npx tsc --noEmit` passes.
- Mutants, on a copy of `demo/` (with the `dashboard/`, `ruler/`, `anomaly/` and `contracts/` sources
  it imports) outside the work tree, each run with its own module cache:
  `node scripts/mutants.mjs` → **11 of 11 killed**:

  | Mutant | Caught by (one of) |
  |---|---|
  | the feeder never expires | expired: at and after the deadline, and fails closed on a missing or unreadable one (4) |
  | the deadline itself is still live (`>` for `>=`) | the same (2) |
  | a missing `EXPIRES_AT` counts as no deadline | the same |
  | an `EXPIRES_AT` that does not parse counts as no deadline | the same |
  | a tick does not check the deadline | at or after the deadline a tick sends nothing at all (2) |
  | the minute sent is the running one, not the one that ended | before the deadline a tick sends the minute just ended (2) |
  | a slow tick that crosses the deadline keeps sending | a tick that crosses the deadline stops sending at it |
  | the generator ignores its seed | another seed gives other data |
  | a draw depends on the wall clock | the same seed and minute give the same samples, bytes included (2) |
  | the payments incident is a minute shorter | payments every hour 20–31, database every third hour … (2) |
  | the database incident runs every hour | the same (2) |

  A first run reported a twelfth mutant (removing a second check, "the minute that would end after
  the deadline is not sent") as surviving. It could not be killed: that minute ends at
  `floor(now)`, which is at or before `now`, and `now` is before the deadline once `expired()` has
  passed, so the check could never fire. It was removed, and the property it stood for is held by
  the mutant above that moves the minute.
- The public read mode's own tests and mutants (gateway: 23 of 23 killed; configure, release and
  resources refusals) are in `deploy/README.md`, "Public read mode (D93)".

**On Cloudflare** (stage `demo`, releases `demo-r1` promoted at 18:40, `demo-r2` at 19:16 and
`demo-r3` at 19:23 UTC, 2026-12-09):

- Bootstrap (`deploy/bootstrap.mjs --tenant demo --stage demo`), then `demo.mjs keys`: four keys of
  tenant `demo` (owner: admin and the read scopes; feeder: `write`; seed: `dashboards:apply`,
  `monitors:write`, `monitors:read`; reader: `read`, `dashboards:read`, `monitors:read`), each in a
  0600 file outside the repository, never printed.
- `demo.mjs backfill`: 11 Remote Write requests (204) and 359 OTLP requests (200), 153,735 items,
  5.4 MB, none refused. `demo.mjs seed`: 3 dashboards and 5 monitors created; run twice more, all 8
  "unchanged". `demo.mjs feeder-up --expires 2026-12-16T00:00:00Z`: the feeder's first runs were
  delayed by Cloudflare (minutes 18:45–18:52 missing); a second backfill filled them. A tail of the
  feeder (minute 18:53): metrics 204 (1,388 samples), traces 200 (117 spans), logs 200 (76 records),
  412 ms CPU, 1.7 s wall.
- The reader key's scopes, from `GET /api/v1/control/whoami` with it: exactly `read`,
  `dashboards:read`, `monitors:read`. That key is the one put as `VIZ_PUBLIC_READ_KEY` (from its file
  on wrangler's stdin, newline removed).
- Before the secret, with no key: `/api/v1/public` 404, `/api/v1/labels` 401. After it (once every
  location had the new version, about a minute): `/api/v1/public` 200
  `{"readOnly":true,"tenant":"demo","expiresAt":"2026-12-16T00:00:00.000Z",…}`, reads 200 with
  `x-viz-public: read`.
- `demo.mjs verify --anonymous` (no key): 15 metric names; request rate by service 4 series, 244
  points over the hour; checkout error ratio and payments p99 1 series each; the 3 dashboards resolve
  (10, 8 and 9 panels); 5 monitors listed; alerts 200; a TraceQL search `{ status = error }` over the
  last hour finds 5 traces, and one of them (`/api/traces/<id>`) has 9 spans across frontend,
  checkout, inventory and payments, 6 of them errors; Loki `query_range`
  `{service_name="payments"} |= "card provider"` 20 lines, each with its trace id. Over the last
  6 hours the same search is refused 422 (`max_spans`: more than 18,000 spans in the window), which is
  query's limit working; `verify` searches one hour.
- `demo.mjs probe` (no key), 28 requests: the 9 reads answer 200; every one of these is refused and
  is not lent the key (no `x-viz-public`): `POST /api/v1/write`, `/v1/traces`, `/v1/logs`,
  `/v1/metrics`, `/loki/api/v1/push`, `/mcp`, `GET /api/v1/agent/tools`, control's keys (list and
  create) and settings, dashboard create and delete, monitor create and backtest, `/api/v1/plan`, a
  JSON `POST /api/v1/query` (401 each); dashboard `PUT` 405; `POST /oauth/register` 400 (open by
  design, D44, and not lent the key); `POST /api/v1/bootstrap` 404. **No answer's body or headers held
  the key** (each compared with the key file, and with the shape of any viz key): 0 of 28.
- Limits, measured on Cloudflare: 200 anonymous requests 8 at a time at 19:19 got 198 × 200 and
  2 × 429 `Retry-After: 54` from the deployment's minute budget (300 a minute, spent with my 90
  sequential requests of the minute before and the leases of the isolates they reached). The per-client
  limit (60 a minute) was **not** seen to refuse from here: this machine's requests leave through a
  proxy whose address changes from request to request (9 addresses in 12 requests, read from
  `/cdn-cgi/trace`) and reached two Cloudflare locations, so no address made 60 requests in one
  location. It is tested against the real binding in the gateway's tests (miniflare), not on Cloudflare.
- Monitors through the payments incident of 19:20 (`ruler` monitors list, polled every 30 s with
  the reader key): Payments p99 pending by 19:22:14 and firing by 19:23:47;
  order queue and checkout error ratio pending by 19:24:48, order queue firing by 19:25:50, checkout
  by 19:26:51; all three ok again at 19:38:14 (the incident ended at 19:32; the 5-minute rate windows
  and `for` account for the rest). Postgres pool and the storefront anomaly stayed ok (the database
  incident is at :45 of every third hour; the anomaly detector did not fire on this incident). In
  between, every poll at about :00–:10 of a minute listed some monitors as `unknown` (Known risks).
  Times are when a 30 s poll first saw the state.
- The web app with no key, 1440 and 400 px, both themes (images not committed, in the scratch
  directory of the session that built this): Explore with the p99 by service over 3 hours (the 18:20
  and 19:20 incidents visible), the Shop overview dashboard (all 10 panels answered), the monitors
  list during the incident (payments firing, checkout and the order queue pending). Before and after
  images of the change to the app are in `design-system/reviews/public-demo/`.
- The hostname: before it was created, the account held no custom domain for `demo.viz.bitcru.sh`
  or `viz-demo.bitcru.sh` and public DNS (DNS over HTTPS) answered NXDOMAIN for both. After the first
  deploy: a Workers Custom Domain `demo.viz.bitcru.sh` → `viz-demo-gateway` with its own certificate;
  public DNS answers A and AAAA; `https://demo.viz.bitcru.sh/` answers 200 through a proxy that
  validates upstream certificates (it refused badssl.com's wrong-host, expired and self-signed hosts).
  Nothing else in the zone was created or changed; `viz.bitcru.sh` and `vis.bitcru.sh` were not
  touched.

### Live stage: known risks

- The incident is periodic, and a monitor's `for` may make a short incident minute miss; the
  schedule is longer than every `for` plus the 5-minute rate windows.
- A Rate Limiting binding counts per Cloudflare location, not globally; the deployment-wide bound on
  public reads is the budget object (D93).
- The feeder runs as a cron Worker; Cloudflare may skip or delay a run, which leaves a gap.
- **The lifetime total can run out before the week does.** A dashboard left open refreshes every
  30 s, about 20 to 40 reads a minute; leases count what they reserve (5 per isolate a minute), so
  one open tab can spend the 50,000 in about one to two days (modelled from the panel counts, not
  measured). After that every anonymous read gets 429 until the stage expires, and the app says
  "the public demo has answered all it may this minute; retry shortly", which is then not true.
  Raising `VIZ_PUBLIC_TOTAL` and redeploying raises the worst case by US$1 per 10,000.
- **The per-minute budget is shared by everyone.** 300 a minute is about ten open dashboards; past
  it panels show the 429 message until the next minute (seen on this stage while a burst of test
  requests spent the minute).
- **Monitors read "not evaluated yet" for part of every minute** (a viz-ruler issue this demo
  found, not fixed here): the ruler keeps each rule's health and last evaluation in memory only
  (`ruler/src/ruler.ts`, `newGroup`, also what `load()` builds in the constructor), so whenever a
  group's runtime is built again (after the object starts again, or a group is rebuilt) the monitors
  list says `unknown` for its monitors until their next evaluation; firing state, kept in SQLite, is
  not lost. Why it happens about once a minute on this stage was not established. Seen on
  Cloudflare from 19:11 UTC on, about half of all 30 s polls; AGENTS.md asks for in-memory state to be
  rebuilt from storage in the constructor.
- The newest minute of a chart dips: the feeder sends a minute after it ends, so the last minute of a
  `rate()` window is not there yet.

### Live stage: worst-case cost, stated before anything was deployed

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

### Public read mode: cost, stated before it was turned on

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

**After it was turned on** (measured on Cloudflare, analytics window 19:00–19:38 UTC, which holds
two deploys, the probe, the limit test with 290 anonymous requests, 24 screenshots and the 19:20
incident): 1,811 Worker requests, 39,363 CPU-ms, 6,337 Durable Object requests, 108 GB-s, 3,592
rows written, R2 142 class A and 793 class B: **US$0.0087 at list rates**, about US$0.014 an hour.
The budget object answered 212 grants, so at most 1,060 of the 50,000 were spent by 19:38
(a lease is at most 5); a grant took 119 ms of wall time at the median and 344 ms at p99, paid by
one request in five or fewer.
