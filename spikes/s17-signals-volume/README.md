# Spike S17: traces and logs at realistic volume, after D81

**Status (2026-12-05): run twice, measured on Cloudflare, deleted both times.** First run: stage `s17`
deployed on 2026-12-04 at 23:40 UTC, driven until 00:12, destroyed at 00:13–00:18 (results below).
**Second run** (the review of D81's fixes, "Rerun at default limits" below): a fresh stage `s17`
deployed at 04:22 UTC, redeployed at 04:53 with ABI 12, driven until 04:56, destroyed at 04:57–04:59.
After each, the account's inventory holds nothing named `viz-s17-`. (On 2026-11-28 the run was
planned and paused with nothing deployed; the plan below was written before anything was deployed,
as AGENTS.md asks.)

## What it measures

S10's findings that D81 answers, on Cloudflare (`spikes/s10-signals-trial/README.md`, "The margin",
"Where the read path stops", "What it means"):

1. Trace by ID, with and without a time hint, over a tenant holding about 700,000 single-span
   traces in one hour (S10's run 2 shape, distinct ids, `lcg32`): answered (200, the right trace)
   or refused, bytes and files read (`X-Viz-Bytes-Read`, `X-Viz-Bloom-Files`, `X-Viz-Bloom-Bytes`,
   `X-Viz-Bloom-Skipped`), latency from a client object, query Worker CPU from the tail.
2. The same at S10's realistic shape (12 spans a trace, s10-q) and fat shapes (s10-fat,
   s10-fatattr): answers and `X-Viz-Wasm-Memory-Bytes`, against S10's table.
3. Search over 2 s, 10 s, 1 min and the last hour at that volume: expected to be refused by
   `trace_index` over the margins for single-span traces (D81 does not change it; the refusal's
   bytes are the number to record), and answered at 12 spans a trace for short windows.
4. Logs: S10's blocks C (30,000 rows) and D (45,000), sent at the same moment with timestamps
   hours apart; `{namespace}` over block C's range (refused 422 `max_log_rows` before D81 by the
   pre-check; expected now: answered if C's rows in the window fit 30,000, else refused by the
   engine, never by D's rows), and `count_over_time` over C.
5. TraceQL `rate()` over 10 s at that volume (refused by `max_spans` for 235,913 rows in S10).
6. **Grafana** against the staged gateway (D62's condition for `QUERY_SIGNALS`): Grafana OSS run
   as a separate program in the scratch area (a release tarball fetched at test time, never
   committed; AGPL, so never in the tree), Tempo and Loki data sources provisioned with the stage
   tenant's read key in a 0600 file, pointed at `https://viz-s17-gateway.<account>.workers.dev`.
   Checked through Grafana's own API (`/api/ds/query`, `/api/datasources/uid/<uid>/health`): the
   data sources' health checks, a Tempo search, trace by ID from a search result (Grafana's default
   sends no time range: the hintless path), TraceQL metrics, Loki `query_range`, label names and
   values, `/series`. Each answer compared with the same call made directly to the gateway.

## Names, timers, worst case (stated before the deploy)

- From a detached worktree of this branch at the commit the report names, `deploy/deploy.sh
  --stage s17 --expires <now + 3 h>` with `VIZ_SKIP_NPM_CI=1 VIZ_WASM_PREBUILT=1` (both modules
  built from that commit with `CARGO_BUILD_JOBS=2`), `VIZ_STAGE_VARS` setting only viz-s17-ingest
  `INGEST_SIGNALS=traces,logs` and viz-s17-query `QUERY_SIGNALS=traces,logs`. Every resource named
  `viz-s17-…`, workers.dev only, no route, no custom domain; production untouched.
- S10's load Worker as `viz-s17-load-client` (`spikes/s10-signals-trial/driver.mjs load-up` with
  the stage name changed), `DEADLINE` the stage's expiry; no alarm, no cron.
- Inventory before and after with `spikes/s11-large-ledger/inventory.mjs` (read-only).
- **Worst case, modelled** (Workers Paid list prices as read for S10, ignoring allowances), S10's
  bound scaled by the larger load (two realistic runs of 700,000 spans, the query matrix above
  repeated 5 times, Grafana's calls): Worker requests 150,000 (US$0.05), CPU 8 M ms (0.16), DO
  requests 700,000 (0.11), DO duration 120,000 GB-s (1.50), SQLite rows 700,000 written and 70 M
  read (0.70, 0.07), R2 80,000 class A and 300,000 class B (0.36, 0.11), R2 storage 3 GB for 3 h
  (< 0.01), queues 90,000 (0.04), KV 0.30: **under US$3.50**. S10 cost US$0.064 against a
  US$2.50 bound.
- Afterwards: `driver.mjs load-down`; `resources.mjs destroy --stage s17` from the worktree; the
  inventory difference recorded here; cost for the window from the analytics API
  (`spikes/s10-signals-trial/analytics.mjs`), labelled "measured on Cloudflare" with its window;
  keys shredded; Grafana's directory deleted.

## Results (measured on Cloudflare, 2026-12-04 23:40 to 2026-12-05 00:18 UTC)

**What ran.** Stage `s17` from a detached worktree of this branch, three releases in the window,
the same data throughout (Durable Object and R2 state carried over): `7a5ddb5` (D81 with waves,
ABI 10, 23:40), `e28504b` (plus a `trace_index` file handed over by row groups, 23:58) and
`39e893a` (plus trace by ID as protobuf, 00:05). `deploy.sh --stage s17` with `VIZ_SKIP_NPM_CI=1
VIZ_WASM_PREBUILT=1 VIZ_WITHOUT_APP=1`, `VIZ_STAGE_EXPIRES_AT=2026-12-05T02:40:00Z`, `VIZ_STAGE_VARS`
setting only viz-s17-ingest `INGEST_SIGNALS=traces,logs` and viz-s17-query `QUERY_SIGNALS=traces,logs`,
and the five first migrations acknowledged (`VIZ_ACK_MIGRATIONS`); each deploy exit 0 in 70 to 88 s,
smoke healthy. Engines built here with `CARGO_BUILD_JOBS=2`: `viz_engine.wasm` (writer, unchanged
since 2f0bbe4) sha256 `cc66c82e4cca519b…`, `viz_query.wasm` `959c3f4c…` then `32b61be2…`. Tenants
`s17-load`, `s17-q`, `s17-fat`, `s17-fatattr`, `s17-load2` (bootstrapped; keys in 0600 files in the
scratch area, shredded at the end). S10's load Worker as `viz-s17-load-client` (`driver.mjs` with
`SPIKE_STAGE=s17`; its tenant names now follow the stage). Everything named `viz-s17-…`,
workers.dev only; production untouched.

**Load** (client objects inside Cloudflare):

| Window (UTC) | Tenant | What | Accepted |
|---|---|---|---|
| 23:42:43–23:42:48 | s17-q | S10's blocks: A 17,280 rich spans (12 a trace, 50 min ago), B 30,000 (8 h ago), C 30,000 log rows (45 min ago), D 45,000 (12 h ago), all sent at once | all |
| 23:42:50–23:43:42 | s17-fat, s17-fatattr | S10's fat shapes | all but 6 of 100 fat-log requests (429 after 20 attempts) |
| 23:43:42–23:48:29 | s17-load2 | OTLP traces, protobuf, every span a new single-span trace (`--uniq`), 3 runs of 4 clients × 12 requests of 8,200 | **877,400 spans** (36, 36, 35 of 48 requests; the rest 429, buffer full) |
| 23:49:39–23:51:38 | s17-load2 | OTLP logs and Loki, `--uniq` | 319,800 and 393,600 records |

So 877,400 single-span traces in five minutes: more than S10's run 2 (690,000) and more than the
"about 700,000 an hour" the plan named, in a shorter time.

**Trace by ID at volume** (s17-load2, a trace the client recorded): **200**, with and without a time
hint, 0.54–1.3 s (one cold call 5.1 s on the first release). It read the `trace_index` and `spans`
row groups' bloom filters (4 files, 431,538 bytes), ruled out **89 row groups** by them, and
fetched **1.89 MB** in all (2 files); 3,204 spans decoded, 6.1 MiB of WASM memory. S10: refused,
`spans` of the trace's hour 18.0 MB. Block A's 12-span trace: 200, 0.37–0.84 s, 260 KB.

**Search at volume** (s17-load2):

| Search | Release `7a5ddb5` (waves) | `e28504b`/`39e893a` (row groups) | With `maxFetchBytes` 32 MiB (KV `limits:s17-load2`, set 00:10, deleted 00:12) |
|---|---|---|---|
| `{ }` over 2 s | 422 at the tail: the largest `trace_index` file (16.7 MB, compacted) left no room | 422 `max_fetch_bytes`: **`trace_index` read in 5 waves (62.2 MB over the passes)**, then the span files of the found traces' ranges are **22.5 MB** | **200** in 6.6–8.1 s, 47.9 MB read (`trace_index` at once under that cap), 299,909 spans decoded, WASM 75 MB |
| filter over 10 s | as above | as above; span files **29.7 MB** | **200** in 9.5–9.8 s, 56.0 MB, 415,666 decoded |
| `{ }` over 1 min | — | 422, span files 29.7 MB | 422 `max_spans` (the window alone holds more than 18,000 spans) |
| `{ }` last hour | 422 | 422 `max_decoded_bytes`: the window's 877,400 traces' ids (56 MB) | not run |

So the waves did what they are for (the `trace_index` of the bound, three times 16 MiB and more,
read under the cap), and the next limit is the span round: compaction writes `spans` files of up to
16.7 MB whose row groups are cut by service, so the pieces of a few hundred single-span traces in a
2-second window touch most row groups of the hour (D62 follow-up 3; D81 "What is not built"). A
short search at this volume is answered once the span files can be read in waves too (or compaction
cuts them by time), not before. Pass by pass, a compacted `trace_index` file is read whole each pass
(its groups are sorted by trace id, so each overlaps any time range): 62 MB for 20 MB of index.

**Logs across blocks** (s17-q): `{namespace="shop-prod"}` over block C: **200** in 0.82–1.13 s (73,500
rows decoded, 3.6 MB). S10: 422 `max_log_rows` before any fetch, block D's rows counted. Block D
(45,000 rows): 422 `max_rows`, by the engine. `count_over_time` by job over C: 422
`max_decoded_bytes` ("more than 6,735 series of 26 steps"), by the engine; S10 refused it before
any fetch instead. Likely (not checked): the generator gives every row its own `trace_id` in
structured metadata, which makes a series per row before the `sum by (job)`. The line filter over C: 200. Labels, label values: 200.

**TraceQL `rate()`**: over 10 s, 422 `max_fetch_bytes` (span files in range 29.7 MB; S10: `max_spans`,
235,913 rows); over 1 h, 422 (62.6 MB). Span-local calls read the spans that start in the window,
and compacted span files do not prune by time (as above).

**Fat shapes**: as S10. Search over 1,000 and 2,000 spans with a 180 KB resource: 200, 3.2 and 4.2
MiB of WASM memory (S10: 4.8, 6.0). Loki `{job="a"}`, 400 lines of 200 KB: 422 `max_decoded_bytes`,
45.4 MiB. 600 spans with their own 60 KB attribute: 422 `max_decoded_bytes`, 40.4 MiB.

**Other observations.** Tempo tags and tag values over block A (17,280 rich spans): **422
`max_decoded_bytes`** (S10, on the build before ABI 8: 200). Not D81: the tag calls hold the spans
they read under ABI 8's byte charges; recorded as found. Isolate memory (analytics, every fetch
invocation of the stage, 23:39–00:12; the dataset names no script): at most **133.2 MB**, p99
96.5 MB; WASM memory at most 83.0 MB; the query Worker's own headers say 56 to 75 MB of WASM memory
for the volume searches (56.0 MB after the waves; 71.5 MB when one 16.7 MB file and the session were
held; 75.2 MB at 32 MiB) and 6.4 MB for trace by ID. One queue invocation (flush or compaction) ended `exceededResources` at 32.5 s of CPU,
as S10 saw for compaction (the write side's, D82).

## Grafana (D62's condition for `QUERY_SIGNALS`)

Grafana OSS **12.3.0** (`grafana-12.3.0.linux-amd64.tar.gz` from dl.grafana.com, sha256 `dd34d03f…`
as published beside it), run as a separate program from the scratch area (AGPL: never in the tree,
deleted after), on 127.0.0.1, data sources provisioned with the tenants' read keys from 0600 files
(`$__file{}`): Tempo and Loki for `s17-load2` and `s17-q`, pointed at viz-s17-gateway. Checked through
Grafana's own API (`/api/datasources/uid/<uid>/health`, `/api/ds/query`, the Loki resource paths) by
`grafana-check.mjs`, each answer beside the same call made directly to the gateway.

- **Health**: all four data sources "working" / "successfully connected".
- **Trace by ID: did not render at first**: "failed to convert tempo response to Otlp: proto: illegal
  wireType 6". Black-box (a local listener as a data source): Grafana 12.3.0 asks
  `GET /api/v2/traces/<id>?start=…&end=…` (the panel's time range: it is not hintless) with
  `Accept: application/protobuf`, and on 404 `GET /api/traces/<id>` the same way. viz answered JSON
  ("JSON is always answered", query/README.md). Fixed in `39e893a` (protobuf when asked; CLEANROOM.md).
  After it: **the single-span trace renders (1 row) and block A's trace renders with its 12 spans**,
  as the gateway's JSON has them.
- **TraceQL search**: block A `{ }`: **20 traces, the same ids as the gateway's answer**; a filter
  with no match: 0 and 0. At volume (2 s, 10 s, 1 min windows) Grafana shows the gateway's 422.
- **TraceQL metrics** `{ } | rate()`: one frame, as the gateway's one series.
- **Loki**: `query_range` over a 10 s window of s17-load2 and over block C: 100 rows each, as the
  gateway's 100 lines; labels, label values and `/series`: identical to the gateway's, both tenants.
  A range over more than 30,000 rows: Grafana shows the gateway's 422 text.

## Cost and deletion

**Deleted** 00:13:21–00:17:57 UTC: `driver.mjs load-down` (viz-s17-load-client and its namespace; "still
listed: false"), `resources.mjs destroy --stage s17`: seven Workers and their queue consumers, four
queues, `viz-s17-config`, `viz-s17-lake` (671 objects), six rate-limit ids freed; its leftover check
found nothing named `viz-s17-`. **Inventory after (00:18:04) against before (23:40:02): no difference**
in Workers (28), R2 buckets (7), KV namespaces (8), queues (4), Durable Object namespaces (28) or
custom domains (14). Keys and Grafana's directory (with its provisioned secrets) shredded or deleted;
the generated stage configs (which name the account's workers.dev subdomain) deleted with the
worktree, not in the repository.

**Cost** (analytics API, `analytics.mjs`, list prices as S10 read them, ignoring allowances; measured on
Cloudflare): 23:39–00:12, read 00:12:51: 2,638 Worker requests, 378.7 s of Worker CPU, 8,347 Durable
Object requests, 211.8 GB-s, SQLite 270,906 rows read and 17,626 written, R2 843 class A and 1,066
class B, 1,143 queue operations: **US$0.035**, against the stated worst case of US$3.50. Re-read at
00:33 for 23:39–00:20 (after the deletion, so without Worker invocations, which the dataset no longer
returns for deleted scripts, as S15 saw): 8,272 Durable Object requests, 221.7 GB-s, 271,233 rows read,
17,626 written, R2 845 and 1,077, US$0.0266; with the Workers' US$0.0084 read before, **about US$0.035
in all**. No bill was read.

## Rerun at default limits (2026-12-05 04:22–04:59 UTC, measured on Cloudflare)

**Why.** The first run refused 2 s and 10 s searches at the span round (22.5–29.7 MB of compacted
`spans` files against 16 MiB), and found Tempo tags refused over rich spans. The review of D81
(`design/reviews/d81-signals-read.md`) asked that short searches at volume answer **at the default
limits**. D81 7. reads the span round in waves (ABI 11); D81 10. lets tag calls hold a set a span
(ABI 12).

**Stated before the deploy** (04:22, `plan.txt` in the scratch area): worst case under US$3.50 (the
first run's bound, one heavy load set instead of two), expiry `2026-12-05T07:20:00Z`, everything
named `viz-s17-…`, workers.dev only, production untouched. The D82 builder's stage `s18` ran in the
same account at the same time and was not touched.

**What ran.** `deploy.sh --stage s17` from a detached worktree, the same environment as the first
run (`VIZ_SKIP_NPM_CI=1 VIZ_WASM_PREBUILT=1 VIZ_WITHOUT_APP=1`, the expiry above, `VIZ_STAGE_VARS`
setting only `INGEST_SIGNALS=traces,logs` and `QUERY_SIGNALS=traces,logs`, the five first migrations
acknowledged): **`7686ab8`** at 04:22 (ABI 11: span waves, the M-1 and M-2 fixes, the bloom cap;
`viz_query.wasm` sha256 `85e8a65e…`), then **`8cd97a7`** at 04:53 over the same data (ABI 12 and the
bloom reads joined past the cap; `54f47f36…`); `viz_engine.wasm` `cc66c82e…` both times; each exit 0,
smoke passed. Tenants `s17-q` and `s17-load2` bootstrapped (keys in 0600 files in the scratch area,
shredded at the end), S10's load Worker as `viz-s17-load-client`. No limits changed except for the
one comparison below.

**Load** (client objects inside Cloudflare): 04:23:57–04:24:02, s17-q, S10's blocks A (17,280 rich
spans, 12 a trace), C (30,000 log rows) and D (45,000) (block B was not sent: its client had no key);
04:24:08–04:28:49, s17-load2, OTLP traces, every span a new trace (`--uniq`), 3 runs of 4 clients × 12
requests of 8,200: **828,200 spans** accepted (32, 33 and 36 of 48 requests; the rest 429, buffer full).

**Results at the default limits** (`maxFetchBytes` 16 MiB, `maxDecodedBytes` 32 MiB, `maxSpans`
18,000; three calls each unless noted; `driver.mjs queries`):

| Query (s17-load2 unless noted) | First run | `7686ab8` (04:31) | `8cd97a7` (04:54) |
|---|---|---|---|
| `{ }` over **2 s** | 422 at the span round | **200** in 5.5–6.0 s: `trace_index` in 6 waves, span files in **2 waves**, 88.3 MB read, 232,308 spans decoded, WASM 53.4 MiB | **200** in 5.2–5.9 s, 90.6 MB, 6 index waves and the span files at once (0 span waves: they fit by then; not investigated why), WASM 50.8 MiB |
| filter over **10 s** | 422 at the span round | **200** in 7.0–9.4 s: 6 + **2 span waves**, 97.4 MB, 358,523 decoded | **200** in 7.8–9.5 s: 6 + 2 waves, 100.1 MB, WASM 66.7 MiB |
| `{ }` last hour | 422 | 422 `max_decoded_bytes` (the window's traces) | the same |
| trace by ID, with and without a hint | 200 | **422 `max_fetch_bytes`**: past 60 range reads one compacted `spans` file was not probed (`X-Viz-Bloom-Unprobed` 1), 19.2 MB to read | **200** in 0.34–1.3 s: 357,522 bytes of filters (3 files), **71 row groups ruled out**, 1.83 MB read, 6.0 MiB of WASM |
| TraceQL `rate()` over 10 s | 422 `max_fetch_bytes` | 422, span files 17.5 MB (span-local metrics are not read in waves) | the same, 17.7 MB |
| s17-q: Tempo tags, tag values `service.name` over block A | 422 `max_decoded_bytes` | 422 `max_decoded_bytes` | **200** both (1.1–1.5 s) |
| s17-q: search, trace by ID, TraceQL metrics over block A; Loki over block C | 200 | 200 | 200 |
| s17-q: Loki `count_over_time` by job over block C; block D | 422; 422 `max_log_rows` | the same | the same |

**Waves against at once (review of D81 m-2, 04:34–04:36).** The two searches with whole bodies, at
the default limits (6 `trace_index` waves, a compacted file handed over by row groups, then 2 span
waves) and again with `maxFetchBytes` 32 MiB for s17-load2 (KV `limits:s17-load2`, put 04:34:52,
deleted 04:36:01; `trace_index` and span files read at once, 49.9 and 40.8 MB): **the same 20 traces
and the same `inspectedTraces`/`inspectedSpans`** (7,926 and 1,794) both ways.

**Memory** (analytics, every invocation of the stage's scripts, 04:21–04:56; the dataset names no
script): fetch invocations at most **133.3 MB** of isolate memory (p99 93.0 MB), at most 74.7 MB of
WASM; the query Worker's own headers say 50.8 to 69.9 MB of WASM for the volume searches. Two queue
invocations (flush or compaction) ended `exceededResources` at 32 s of CPU, as before (the write
side's, D82).

**Cost** (analytics API, `analytics.mjs`, list prices as S10 read them, ignoring allowances; measured on
Cloudflare, 04:21–04:56, read 04:55:57): 1,402 Worker requests, 318.8 s of Worker CPU, 2,439 Durable
Object requests, 75.6 GB-s, SQLite 124,702 rows read and 6,043 written, R2 495 class A and 575 class B,
646 queue operations: **US$0.017**, against the stated worst case of US$3.50. Not re-read after the
deletion. No bill was read.

**Deleted** 04:57–04:59 UTC: `driver.mjs load-down` (viz-s17-load-client, "still listed: false"),
`resources.mjs destroy --stage s17`: seven Workers and their queue consumers, four queues,
`viz-s17-config`, `viz-s17-lake` (427 objects), six rate-limit ids freed; its leftover check found
nothing. **Inventory after (04:58:59) against before (04:22:17): nothing named `viz-s17-`**; the only
differences are the D82 builder's `viz-s18-…` resources (8 Workers, 1 bucket, 1 KV namespace, 4 queues,
9 Durable Object namespaces), deployed by that builder in the meantime and not touched here. Keys
shredded; the generated stage configs deleted with the worktree.

