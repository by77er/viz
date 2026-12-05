# Spike S17: traces and logs at realistic volume, after D81

**Status (2026-12-05): run, measured on Cloudflare, deleted.** Stage `s17` was deployed on
2026-12-04 at 23:40 UTC, driven until 00:12, and destroyed at 00:13–00:18; the account's inventory
after equals the one before. Results below. (On 2026-11-28 the run was planned and paused with
nothing deployed; the plan below was written before anything was deployed, as AGENTS.md asks.)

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
