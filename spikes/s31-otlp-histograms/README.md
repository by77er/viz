# S31: OTLP histograms, compared with Prometheus (2026-12-24)

**Status: done.** Compared on this machine and on Cloudflare, on two stages (2026-12-24 and 2027-01-01), the second with the code after the
reviews. **Both are deleted**, the second on 2027-01-01, 02:16 UTC.

## Question

`design/DECISIONS.md` D108 stores OTLP histograms and summaries as Prometheus' classic series. Is what viz
stores what Prometheus stores of the same requests, are the latency queries people write answered the same, and
what do senders see of the points viz refuses?

## Method

Real senders send once; `tee.mjs` hands each request, byte for byte, to viz and to two Prometheus servers with
the OTLP receiver switched on, and gives the sender viz's answer. Then every sample of every series is read back
from all three and compared (`compare.mjs`), with 15 queries for each histogram: quantiles of rates, averages,
shares under a bound, matchers on `le`. A difference makes the script exit with 1, and nothing to compare with 2.

| File | What it is |
|---|---|
| `service.cjs`, `package.json` | a Node service with nothing about telemetry in it, instrumented as OpenTelemetry's documentation says |
| `service.py` | the same idea in Python (Flask, requests), run by `opentelemetry-instrument` |
| `target.mjs` | a Prometheus target with a histogram and a summary, for the Collector to scrape |
| `collector.yaml` | a Collector that takes OTLP, scrapes two targets, makes delta cumulative and sends batches of 500 |
| `tee.mjs` | one request to several receivers; keeps the bodies and what each receiver answered |
| `compare.mjs` | every sample and 15 queries per histogram, viz against each Prometheus |
| `probe.mjs` | what each receiver makes of one unusual data point, and of instrumentation scopes |
| `post.mjs` | sends one body many times, to see on Cloudflare what decoding it costs |
| `grafana/` | the latency dashboard, a script that starts Grafana with one data source per store, and one that asks every panel's queries of each and takes pictures |

`edge/scripts/prometheus-otlp.mjs` does the same comparison with random requests and without a deployed viz.

**The two Prometheus servers.** 3.17.0, the current release (revision `09044a3c`), and a build of its main branch
(3.17.0-rc.0, revision `3633f928`, 2026-12-23) with `--enable-feature=otlp-openmetrics-float-labels`. The
second writes `le="1.0"` for pushed histograms, as viz does and as Prometheus does for scraped ones. The release
writes `le="1"`, so its label values are rewritten before they are compared. Both run with

```yaml
otlp:
  promote_all_resource_attributes: true
  ignore_resource_attributes: [service.name, service.namespace, service.instance.id]
  promote_scope_metadata: true
storage:
  tsdb:
    out_of_order_time_window: 2h
```

because viz puts every resource attribute on every series and the instrumentation scope on histograms and
summaries. It does not put the scope on gauges and sums, so there `compare.mjs` leaves the scope's labels out.

**Fetched for the runs, not committed:** Prometheus (Apache-2.0) and the OpenTelemetry Collector contrib 0.167.0
(Apache-2.0) from their GitHub releases, Grafana 13.4.1 (AGPL, run as a separate program), the SDKs from npm and
PyPI.

## How to run it

```sh
# 1. The receivers: two Prometheus servers as above on 39317 and 39318, and viz. The .hdr files hold
#    one line, `Authorization: Bearer <key>`, mode 0600.
npm ci
node tee.mjs 38961 out/ viz=$VIZ/v1/metrics,write.hdr \
  prom317=http://127.0.0.1:39317/api/v1/otlp/v1/metrics prommain=http://127.0.0.1:39318/api/v1/otlp/v1/metrics

# 2. The senders, straight to the tee.
export OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:38961 OTEL_METRICS_EXPORTER=otlp OTEL_TRACES_EXPORTER=none OTEL_LOGS_EXPORTER=none
export OTEL_METRIC_EXPORT_INTERVAL=5000
OTEL_SERVICE_NAME=shop RUN_MS=240000 node --require @opentelemetry/auto-instrumentations-node/register service.cjs
OTEL_SERVICE_NAME=shop-py RUN_SECONDS=240 OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf opentelemetry-instrument python service.py

#    Or through the Collector, which also scrapes target.mjs and a Prometheus.
node target.mjs 38981
OTLP_PORT=38971 TARGET=127.0.0.1:38981 PROMETHEUS=127.0.0.1:39317 TEE=http://127.0.0.1:38961 otelcol-contrib --config collector.yaml

# 3. The comparison, over the last five minutes.
node compare.mjs --minutes 5 --shortest prom317 viz=$VIZ/api/v1,read.hdr \
  prommain=http://127.0.0.1:39318/api/v1 prom317=http://127.0.0.1:39317/api/v1

# 4. One unusual point at a time. `default` is the release without `promote_scope_metadata`.
node probe.mjs viz=$VIZ,write.hdr,read.hdr prom317=http://127.0.0.1:39317 prommain=http://127.0.0.1:39318 default=http://127.0.0.1:39319
```

`grafana/start.sh` and `grafana/check.mjs` say how they are run at their top.

## Results on this machine (2026-12-24, viz as one local `wrangler dev`: gateway, ingest, query, control)

**The SDKs, straight to viz.** Node (auto-instrumentations 0.85.0) and Python (1.46.2, Flask and requests), five
minutes, cumulative histograms as they come out of the box:

| Compared with | Metric names | Series | Samples | Queries | Points | Different |
|---|---|---|---|---|---|---|
| Prometheus, main | 30 | 388 | 23,439 | 75 | 4,703 | 0 |
| Prometheus 3.17.0 | 30 | 388 | 23,439 | 75 | 4,703 | 0 |

Five histograms; two of the 75 queries have no result in any store. The largest relative difference between two answers
was 0, and all 141 requests were answered 200 with nothing refused. As a check of the check, the same comparison without
rewriting the release's `le`: 348 differences, exit code 1; and for a job that does not exist: exit code 2.

**Through the Collector** (0.167.0), three minutes: the Node service set to delta temporality and made
cumulative by the Collector's `delta_to_cumulative`, the Python service, and two scraped targets, one of them
Prometheus itself.

| Metric names | Series | Samples | Histograms | Queries | Points | Different |
|---|---|---|---|---|---|---|
| 367 | 1,232 | 45,960 | 29 | 435 | 11,673 | 0 in the samples and answers; 2 metric names |

The two names are counters: Prometheus' OTLP receiver takes the first `total` out of
`go_gc_cycles_total_gc_cycles_total` and `go_sync_mutex_wait_total_seconds_total`, and viz keeps the name the target
exposes. That is the mapping of sums, which this change does not touch. 21 of the queries have no result in any store.
All 153 requests were answered 200 with nothing refused.

**A restart.** The Python service run twice under one name and instance, with `OTEL_SEMCONV_STABILITY_OPT_IN=http` (then
its metric is `http_server_request_duration_seconds` with `http_route`, where the default is the older
`http_server_duration_milliseconds`): 155 series, 2,080 samples, 30 queries with 621 points, none different.
`resets()` of the count is 1 for each of its three server series in all three stores.

**When a target goes away** the Collector sends points without a recorded value, with bounds and without counts
or a sum. viz ended all series of the histogram. Both Prometheus servers ended the buckets and the count and went
on answering `shop_request_duration_seconds_sum` until it was five minutes old.

**Unusual points** (`probe.mjs`): the same series and values from all three for an ordinary histogram, bounds that
need an exponent, no sum, no buckets, a last bound of `+Inf`, a count that is not the sum of the buckets, counts over
2^53, an attribute named `le`, a summary, the unit `1`. They differ here:

| Point | viz | Both Prometheus servers (200, with nothing in the answer) |
|---|---|---|
| two counts for three bounds, `count` 6 | refused | `le="1"` 1, `le="2"` 3, `+Inf` 6: the last bound is missing |
| five counts for two bounds | refused | the first two buckets and `+Inf` |
| bounds 2, 1 | refused | `le="1"` 3, `le="2"` 1: a histogram that goes down |
| bounds 1, 1 | refused | one bucket, with the first count |
| one quantile twice | refused | the first value |
| delta, or no temporality | refused | nothing stored |
| exponential | refused | a native histogram |

**Instrumentation scopes** (the last cases of `probe.mjs`):

| Request | viz | Both servers, `promote_scope_metadata: true` | Prometheus' default |
|---|---|---|---|
| a histogram from `lib/a` (3 requests) and from `lib/b` (11) | two histograms | two histograms | one, with 3; nothing in the answer |
| the same with a gauge | one series, with 11, the last; a note in the answer that names the metric | two gauges | one, with 3; nothing in the answer |
| the labels of a histogram | name, version, schema URL and attributes of the scope | the same | none |
| the labels of a gauge or a sum | none | the same as a histogram's | none |
| a point with an attribute `otel.scope.name` of its own | the point's | the scope's | the point's |
| a scope without a name | labels for what else it has | none | none |
| a scope attribute `name`, `version` or `schema_url` | dropped, as the specification says | dropped | none |
| a scope attribute `a..b` | `otel_scope_a_b`, as every attribute in viz | `otel_scope_a__b`, as every attribute in Prometheus | none |

**What a sender sees of a refusal** (viz answers 200 with a `partial_success` that says how many points, why, and
what to change):

| Sender | Shows it |
|---|---|
| Collector 0.167.0 | a warning with viz's whole text |
| Node SDK (auto-instrumentations 0.85.0) | nothing; with `OTEL_LOG_LEVEL=warn`, "Received Partial Success response" and the text |
| Python SDK (1.46.2) | nothing: its exporter does not read the answer |

Two more things seen of the SDKs: the Python SDK attached an exemplar to 684 of 702 histogram points without being
asked, and the Node SDK ignores `OTEL_EXPORTER_OTLP_METRICS_DEFAULT_HISTOGRAM_AGGREGATION` (it kept sending explicit
buckets).

**Grafana** 13.4.1 with the four panels of `grafana/dashboard.json` (p50, p95 and p99; p95 by route; the heatmap; the
average and the share under 100 ms): viz and both Prometheus servers as data sources, 23 series and 1,380 points
each, no difference.

**Random requests** (`edge/scripts/prometheus-otlp.mjs`): 1,000 requests, 17,647 points, 95,288 samples, none different
from either server; and on a GitHub runner 6,000 requests, 117,202 points, 630,692 samples, none different from 3.17.0.

## The stage: plan, names and worst-case cost (written 2026-12-24 02:12 UTC, before it was deployed)

**What.** `deploy/deploy.sh --stage hist` from this branch: every Worker as `viz-hist-<component>` on the account's
workers subdomain, with the stage's own R2 bucket, KV namespace, queues and rate limit namespaces, all named
`viz-hist-…`. No custom domain, no route, no DNS. One tenant, `hist`, made by `deploy/bootstrap.mjs`. The Cloudflare
variables are given only to the deploy, bootstrap, analytics and destroy commands.

**What is checked.**

1. The deploy's smoke test.
2. Both SDK programs, five minutes, through the tee to the stage and to both Prometheus servers; `compare.mjs`.
3. The Collector as `docs/pages/30-ingest.md` configures it, and the same with its default batches, to see what a
   request too large for its histograms loses; `compare.mjs` on the first.
4. The Grafana dashboard against the stage.
5. `e2e/suites/histograms.e2e.mjs`, the limits test included, and the ingest suite next to it.
6. What decoding costs on Cloudflare: the CPU time of viz-hist-ingest for bodies of 1,000 and 8,200 histogram points,
   from Cloudflare's analytics.

**Worst-case cost** (modelled, Workers Paid list prices): under 20,000 requests, each at most four batches, so under
100,000 Durable Object requests and 200,000 rows written (US$0.35), 40 minutes of CPU (US$0.05), ten objects awake
for six hours (27,000 GB-s, US$0.34), under 20,000 R2 and queue operations (US$0.10): about US$1. **Stated as at most
US$2.** The ruler's alarms and the crons stop by themselves at the expiry.

**Expiry and deletion.** `VIZ_STAGE_EXPIRES_AT` is less than 24 hours after the deploy. The stage is removed with
`node deploy/resources.mjs destroy --stage hist` as soon as the checks are done, and the account is then listed for
anything named `viz-hist-`, which must be nothing.

## Results on Cloudflare (stage `viz-hist`, 2026-12-24, 03:43 to 04:57 UTC, branch commit `6999d098`)

Everything in this section was measured on Cloudflare, with the senders and both Prometheus servers on this machine.

| Senders | Compared with | Metric names | Series | Samples | Queries | Points | Different |
|---|---|---|---|---|---|---|---|
| both SDKs, straight to viz | Prometheus, main | 30 | 388 | 23,329 | 75 | 4,703 | 0 |
| | Prometheus 3.17.0 | 30 | 388 | 23,329 | 75 | 4,703 | 0 |
| through the Collector, batches of 500 | Prometheus, main | 30 | 388 | 14,203 | 75 | 2,971 | 0 |
| | Prometheus 3.17.0 | 30 | 388 | 14,203 | 75 | 2,971 | 0 |

Two of the 75 queries have no result in any store. The largest relative difference between two answers was 0. The first
comparison was made twice, the second time after more data had arrived, with the same result.

**Grafana** with the four panels: 23 series and 1,357 points from each store, no difference.

**End-to-end suites** against the stage: `histograms` 9 passed of 9, the limits test (`HIS-09`) included; `ingest` 35 passed, 0
failed, 6 known defects; `docs` 24 passed, 5 failed, 22 known defects (the stage had no web app, which four of them need; the
fifth, `DOC-28`, expected an address in every sample of the ingest page, also in the processor this change adds: the test is
repaired, and has not run against a stage since).

**Cost.** List price US$0.03 for 03:43 to 04:49 UTC (Cloudflare's analytics; the worst case stated was US$2).

**Deleted.** `node deploy/resources.mjs destroy --stage hist` ended 2026-12-24 04:57 UTC; the account then had no Worker, bucket,
namespace, queue, domain or Durable Object namespace named `viz-hist-`, and the stage's keys were deleted here.

## What changed after the stage

A review of the branch changed the code: a gauge or sum of a second scope is stored and noted instead of refused (the row in the
table above is from the tests, `edge/test/histograms.test.ts`), what cannot be read of a histogram costs its points only, one batch is
settled with a shard before the next at the active-series limit, and what a request may cost has bounds of its own (D108, items 4, 10, 12
and 13). None of that ran on this first stage; it ran on the second one, below. `edge/README.md` has what was measured here. A second review
changed the code once more (the name of a metric, the flags of a JSON point). The comparison of 1,000 random requests with Prometheus
3.17.0 was made again after it, here: 17,707 points, 93,740 samples, none different.

## The second stage, 2027-01-01

`viz-hist-*` again, without the web app, deployed 00:50 to 00:52 UTC from `14f9b3ed`, with an expiry of five hours and a worst case of US$2
stated first. `deploy/e2e.sh up --stage hist` made it, with two tenants. Everything in this section was measured on Cloudflare.

**End-to-end suites** `ingest`, `histograms`, `docs` and `ingest-senders` (Prometheus, the Collector, Alloy and Promtail as programs): 77 passed, 4
failed, 23 known defects, 1 skipped. The four are of `docs` and ask for the web app. The skipped one, the limits test (`HIS-09`), passed in a run of its own.
`DOC-39` passed although it was marked as a known defect: the page says what it asks, so the mark is gone.

**The documentation pages** were rewritten after a design review, and the stage was deployed again with them (01:33 UTC, `5bc67e24`): `docs` 32 passed, the same 4
failed, 17 known defects. `DOC-39b` and `DOC-39c` take the queries from the pages, send what an SDK sends by default, and get their answers. Two tests had to
follow the pages first: `DOC-29` (it looked for the label `level`) and the comparison of `DOC-03` (a `|` inside code in a table).

**Default Collector batches at once.** Each has 8,192 data points, a quarter of them histograms with the SDKs' default buckets: about 41,000 series, 1.6 MiB, 20 KiB
with gzip. Four rounds, each at a full minute, each batch of other senders, from one client outside Cloudflare:

| At once | Stored | Refused, to be sent again (503, "ingest buffer is full") | Any other answer | Client time, median of a round |
|---|---|---|---|---|
| 6 | 24 of 24 | 0 | 0 | 2.7 to 3.5 s |
| 10 | 28 of 40 | 12 | 0 | 2.6 to 3.1 s |

It was 28 of 40 before the review's changes as well.

**Memory of the requests' isolates.** The gateway and ingest held at most 71 MiB in any of those minutes (00:58 to 01:06 UTC, Cloudflare's analytics, the
largest of any invocation), with at most six batches of one request in memory. An isolate may have 128 MB.

**Cost.** List price US$0.04 for 00:50 to 01:38 UTC (Cloudflare's analytics; the worst case stated was US$2): 8,171 Worker requests with 231 s of CPU,
8,389 object requests with 57 GB-s, 118,572 rows read and 21,257 written, 860 and 1,254 operations of R2's two classes, 1,012 queue operations. R2 held at most 797 objects, 517 MB.

**Deleted.** `deploy/e2e.sh down --stage hist`, 02:10 to 02:16 UTC; the account's list of Workers, buckets, namespaces, queues, domains and Durable Object namespaces has no
`viz-hist-` left and is otherwise what it was before. The stage's keys were deleted here.
