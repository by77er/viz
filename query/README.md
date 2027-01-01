# Query

The read path as a service: a Worker that answers the Prometheus HTTP API for one
tenant from that tenant's Parquet files on R2 and the rows still held by its shards, and
the `Leaf` Durable Object it reads files through. Since 2026-11-19 it also answers Tempo's
and Loki's HTTP APIs over the tenant's span and log tables and shards, behind
`QUERY_SIGNALS` (off by default, on in production from #21, D91: "Traces and logs").

```
 client ─► query Worker ──plan──► engine (WASM)            which matchers, which time ranges; split or one place
 (Grafana,     │ ──plan x2──────► Ledger (the tenant's)    ONE version: live files (in precedence order) + watermarks
  the app)     │ ──scanRows─────► engine                   which files to skip, how much would be decoded
               │ ──tailRead─────► Shards                   rows above each stream's watermark, filtered and paged (D48)
   one place:  │ ──read (≤6)────► Leaf pool ──GET──► R2    whole objects, through the Cache API
               │ └ evaluate ────► engine                   PromQL over (lake files, tail batches)
   split:      │ ──evaluate ────► L split leaves           each owns a range of series keys, gets its part of the tail
               │                   ├─tailRead (its key range)► Shards: the rest of a tail too large for the coordinator
               │                   └─extract (≤6 files)──► reader leaves ──GET──► R2: the part's rows, as one batch
               │                   └ gather + evaluate ──► partial aggregates
               └─ merge ────────► engine                   partials merged, the rest of the query finished
```

| File | Contents |
|---|---|
| `src/index.ts` | The Worker: routing, authentication, CORS, envelopes, cost headers |
| `src/params.ts` | Prometheus parameter parsing: timestamps, durations, `match[]`, form bodies |
| `src/coordinator.ts` | Plan, one ledger version, pruning, leaf fan-out, tail reads with the fence, evaluation; split execution (`runSplit`); the cardinality report |
| `src/leaf.ts` | `Leaf`: a stateless Durable Object that reads up to six objects from R2, extracts one part's rows from them (a reader), evaluates one part of a split query (a split leaf), summarises one part's series for the cardinality report, lists one part's series for a label call (`meta`), and reads the rest of a tail too large for its coordinator in its key range |
| `src/tail.ts` | Tail reads (D48, D54): the filter a read sends (`tailFilter`), pages under a byte budget (`readPages`, resumable), one budget over several shards' reads (`readShared`), the cut of a tail by split key in JavaScript (`cutByKey`; `cutById` for `series_id`), and a part's own reads of the rest to the end the coordinator fixed (`readRests`) |
| `src/config.ts` | Bindings, per-tenant limits (`limits:<tenant>` in KV) and their defaults; `QUERY_SIGNALS` |
| `src/sigroutes.ts`, `src/sigparams.ts` | Tempo's and Loki's paths, parameters and defaults (traces and logs, behind `QUERY_SIGNALS`) |
| `src/signals.ts` | Traces and logs: one ledger version of the span or log tables, file plans from the index fragments, files through the leaves, the signal's shard tails, the engine |
| `src/shards.ts` | Which signal a shard holds (by name), the header check of every tail batch, the shard signal filter coded against (off until it lands), and `LOG_METADATA_VALUE_BYTES`, the longest metadata value of a log record that a tail read decodes (the evidence of a release floor, D116) |
| `CLEANROOM.md` | The documentation the Tempo and Loki endpoints were written from |
| `test/signals.test.ts`, `test/signals-load.ts` | Traces and logs: every endpoint against the engines' in-memory answers over three seeds, pruning on and off, tenancy, caps, signals in tails, the seam, the flag, one byte budget over a signal's shards; D81: bloom filters on and off, `trace_index` in waves (every search and metrics case a file a wave), the waves' trigger and refusals, `split`, trace by ID as protobuf read back by edge's decoder, trace by ID over units this release wrote (35 tests) |
| `test/signals.e2e.test.ts` | Traces and logs end to end: the corpus's OTLP and Loki push requests through edge, the shards, the real flush and the ledger, then every case against the in-memory answers, with and without the shards' signal filter (2 tests) |
| `test/completeness.test.ts` | Traces whole within the margin (review M-1): the review's case and six neighbours through edge, four flush units and a tail; pruning on and off; against "every span" |
| `test/memory.test.ts` | Memory bounded by bytes held (review M-2): the review's fat resource, fat attributes and fat lines through the Worker, the tenant's `maxDecodedBytes` |
| `test/sigcompat.test.ts` | Loki's timestamps, Loki's plain-text errors, Tempo's `/api/echo` (review m-4) |
| `test/signals.bench.ts` | The trace and log measurements (`npm run measure -- test/signals.bench.ts`) |
| `tools/gen-signal-fixtures.sh`, `tools/pack-requests.mjs` | The trace and log fixtures (git-ignored; run before the tests): per seed the corpus's batches, flushed files and cases, and its requests with the cases for the end-to-end test |
| `wrangler.jsonc` | The production shape (not deployed to production; deployed twice as a staged copy, `deploy/README.md`) |
| `test/stack.ts`, `test/wrangler.jsonc` | One script for tests: edge + Shard + Ledger + Flush + query + Leaf |
| `src/meta.ts` | The label endpoints over leaves: the engine's order (code points; label sets pair by pair) and the exact union of listings (`Listing`) |
| `test/*.test.ts` | 163 tests in workerd, 19 files |
| `test/meta.test.ts` | The label endpoints over leaves (the one-place bytes at the three moments, by themselves, with the tail read by the parts, the cap over parts and waves, code-point order, a missing file) and `limit` |
| `test/meta.bench.ts` | Their counterfactual, local: 190,000 series over an hour and a 68 MiB tail (`npm run measure -- test/meta.bench.ts`) |
| `test/tail.test.ts` | Tail reads filtered and paged: the same answers from shards of this release and the previous one, pages followed to the end, refusals on any page, a tail over the cap split with each part reading the rest, release skew of shards and leaves, `tailFilter` and `cutById` against the shard's own filter |
| `test/review-d54.test.ts` | The findings of the review of D54, D56 and D59 (`design/reviews/d54-d56-d59.md`), each a test that failed on the reviewed tree: release skew under D59 (old reader, old split leaf), one end for every part, one budget over the shards, the JavaScript cut against the engine's, a rolled-back shard, the re-split, the bound on parts that read the rest, label calls' query-wide limits, a page that does not advance |
| `test/tail.bench.ts` | The counterfactual of that work, local: 100,000 series with 21 and 68 MiB unflushed, previous-release shards against this release (`npm run measure -- test/tail.bench.ts`) |
| `test/pruning.test.ts` | Series-level pruning and the series-only read through the whole path (25,000 series, a samples file of eight row groups) |
| `test/pruning.bench.ts` | The counterfactual of that work, local: five query shapes at 10,000 and 100,000 series, run in this tree and in a copy of the tree as of 2026-11-18 (`npm run measure -- test/pruning.bench.ts`) |
| `test/measure.bench.ts` | The local measurement of split execution (`npm run measure`) |
| `test/cardinality.bench.ts` | The local measurement of high cardinality: 10,000 and 100,000 series (`npm run measure -- test/cardinality.bench.ts`) |
| `CARDINALITY.md` | How viz handles high-cardinality metrics, what they cost at 10k, 100k and 1M series, and what is left |
| `test/fixtures/` | The workload two tenants write, the query table, and the expected results |
| `tools/gen-fixtures.mjs` | Regenerates the fixtures (expected results come from a native reference tool) |
| `tools/mutants.mjs` | The mutation check |

```
(cd ../engine/wasm && ./build.sh)         # the write path's module (flush needs it; owned by engine/wasm)
(cd ../engine/wasm-query && ./build.sh)   # the read path's module
npm install
tools/gen-signal-fixtures.sh               # the trace and log fixtures (test/fixtures/signals/, git-ignored; builds a native example)
npx vitest run --maxWorkers=2              # 163 tests in workerd, 19 files, 2 to 6 minutes on a loaded machine (`npm test` uses every core)
npx tsc --noEmit                           # clean
npm run measure                            # both local measurements (split execution about 2 minutes, cardinality about 3)
node tools/mutants.mjs                     # the mutation check, on a scratch copy of the tree (never edits this one)
node tools/gen-fixtures.mjs                # only when the workload or the query table changes
```

## What a client can do

Point Grafana (a Prometheus data source), the app's API client, or `curl` at the Worker
with an API key that has the `read` scope, as `Authorization: Bearer viz_…` or as the
password of Basic auth.

| Endpoint | Methods | Notes |
|---|---|---|
| `/api/v1/query` | GET, POST | `query`, `time` (default: now), `timeout`, `limit` |
| `/api/v1/query_range` | GET, POST | `query`, `start`, `end`, `step`, `timeout`, `limit` |
| `/api/v1/labels` | GET, POST | `match[]` (repeatable), `start`, `end`, `limit` |
| `/api/v1/label/<name>/values` | GET | `match[]`, `start`, `end`, `limit`; the name is URL-decoded |
| `/api/v1/series` | GET, POST | `match[]` (at least one), `start`, `end`, `limit` |
| `/api/v1/metadata` | GET | always `{}`: no metric metadata is stored. Present because the app's client calls it |
| `/api/v1/status/buildinfo` | GET | minimal: `version` is `0.1.0-viz`, the other fields empty |
| `/api/v1/status/tsdb` | GET | Prometheus' cardinality statistics, over a window of the tenant's data (default the last day; `start`, `end` or `range`, viz extensions), `limit` items per list (default 10, at most 10,000). "Cardinality report" below |
| `/api/v1/plan` | GET, POST | what a query would read, how it would run and whether a limit refuses it, without running it ("What a plan says"): the parameters of `query_range` or of `query`; answers `execution` (`single`, `split`, `none`), `splitReason`, `leaves`, `ledgerVersion`, `filesListed`, `filesSkipped`, `filesToRead`, `bytesToRead`, `scanSamples`, `seriesEstimate`, `refusal` (or null), `warnings` and `limitsChecked`. One ledger read and the series files of the range, fetched through leaves as a query's files are (leaf calls and R2 reads); no sample is read and no shard is asked. With `lang=traceql` or `lang=logql` (default `promql`), the plan of a trace or log query, from the ledger read alone ("The plan of a trace or log query"). Asked for by the MCP server's `query` and `validate_query` |
| `/api/v1/status/cardinality` | GET | viz's report: `range` (default `1d`) before `end` (default now), `lookback` (default the range), `limit`: top metrics with the labels behind their cardinality, top label names and pairs, series created in the range |
| `/healthz` | GET, HEAD | no key: the Worker's release and the bindings it found and lacks (`contracts/health.ts`), 503 when one it needs is missing. The gateway asks it and does not forward it |

- **Parameters as Prometheus parses them.** Times are Unix seconds (`1795003200`,
  `1795003200.123`, `1.7950032e9`) or RFC 3339 with fraction and offset. `step` and
  `timeout` are a number of seconds (`15`, `0.5`) or a Prometheus duration (`15s`,
  `1m30s`, `1h`, `500ms`; units in descending order, as Prometheus requires). POST bodies
  are `application/x-www-form-urlencoded`, merged with the URL's parameters. Decimal
  seconds become milliseconds on the digits, with no float multiplication.
- **The envelope.** `{"status":"success","data":…}` (with `"warnings":[…]` after `data` when
  there are some) or `{"status":"error","errorType":…,"error":…}`. The `data` of a query is
  the engine's JSON text, passed through unparsed: sample values never become JavaScript numbers.
- **`limit`** (since 2026-11-19), as the Prometheus HTTP API documentation states it (read
  2026-11-19 at prometheus.io/docs/prometheus/latest/querying/api/: "limit=<number>: Maximum
  number of returned series. Optional. 0 means disabled." on all five endpoints; for queries
  "Doesn't affect scalars or strings but truncates the number of series for matrices and
  vectors") and as Prometheus' `web/api/v1/api.go` applies it (read the same day; Apache-2.0):
  the first `limit` items of the sorted list (series of a query as the engine ordered them),
  and the warning `results truncated due to limit` when some were cut. Parsed as Prometheus'
  `parseLimitParam`: absent or empty is 0, a negative one is 400 `invalid parameter "limit":
  limit must be non-negative`, anything not an integer is 400 too. A query result is cut in
  its JSON text, between series, never parsed. The cap on series listed
  (`maxMetadataSeries`) binds before the limit (Prometheus has none; a smaller listing kept
  in the engine is not built).

| `errorType` | HTTP | When |
|---|---|---|
| `bad_data` | 400 | parse errors, bad parameters, `end` before `start`, a step of zero, more than 11,000 steps, a `match[]` that is not a selective series selector |
| `unauthorized` | 401 | no key, a malformed, unknown, wrong or disabled key (with `WWW-Authenticate`) |
| `forbidden` | 403 | a valid key without the `read` scope |
| `execution` | 422 | PromQL evaluation errors with Prometheus' wording, and every limit |
| `unsupported` | 422 | valid PromQL the engine does not implement. Not a Prometheus error type |
| `internal` | 500 | a corrupt file or batch |
| `unavailable` | 503 | the seam could not be closed (below), a data file is missing, a leaf failed twice, the ledger kept changing, the isolate is over its byte budget, a limits or pool-map record is invalid |
| `timeout` | 503 | the tenant's time limit, or a lower `timeout` parameter |
| `not_found`, `method_not_allowed` | 404, 405 | |

- **What the query cost** (design §6.5), as response headers on every answer, errors
  included, and exposed to browsers through `Access-Control-Expose-Headers`:

| Header | Meaning |
|---|---|
| `X-Viz-Files-Read`, `X-Viz-Bytes-Read` | data files handed to the engine, and their bytes |
| `X-Viz-Files-Listed`, `X-Viz-Files-Skipped` | files the ledger listed for the time range, and those skipped from their index fragments |
| `X-Viz-Scan-Samples` | upper bound on the lake samples the engine decodes, from the row groups' row counts |
| `X-Viz-Series-Estimate` | series the query loads (summed over selectors), estimated from the series files before any fetch; sizes a split |
| `X-Viz-Shards-Asked`, `X-Viz-Shard-Calls` | shards asked for their tail, and calls made to them |
| `X-Viz-Tail-Batches`, `X-Viz-Tail-Bytes` | what the shards returned: to the coordinator, plus what split parts read themselves |
| `X-Viz-Tail-Mode` | how the tails were read (D48): `filtered` (every shard applied the read's filter and paged), `unfiltered` (a shard of the previous release answered with its whole tail), with `+leaves` when the tail did not fit the coordinator and each split part read the rest of it in its own key range |
| `X-Viz-Samples-Loaded`, `X-Viz-Series-Loaded` | what the engine loaded, after de-duplication, summed over selectors |
| `X-Viz-Engine-Ms` | wall time inside the engine |
| `X-Viz-Cache-Hits`, `X-Viz-R2-Gets` | reads answered by the Cache API, and reads that went to R2 |
| `X-Viz-Leaves-Used`, `X-Viz-Leaf-Calls`, `X-Viz-Leaf-Rounds` | leaf objects used, calls to them, rounds |
| `X-Viz-Plan-Attempts` | ledger reads: 1, plus one per refusal by a shard, missing file or version mismatch |
| `X-Viz-Ledger-Version` | the ledger version the answer reflects |
| `X-Viz-Wasm-Memory-Bytes` | the engine instance's linear memory after the query |
| `X-Viz-Execution` | `single` (one place) or `split` (over leaves) |
| `X-Viz-Split-Reason` | why a query was evaluated in one place (`… does not decompose`, `a selector outside any aggregation`, `the query fits in one place`, …) |
| `X-Viz-Split-Leaves` | parts the series were split into (one split leaf each) |
| `X-Viz-Reader-Calls` | calls split leaves made to readers (one per group of at most six files, per leaf) |
| `X-Viz-Rpc-Bytes` | bytes of a split query that crossed RPC: extracts, tail parts, leaf answers |
| `X-Viz-Leaf-Peak-Wasm-Bytes`, `X-Viz-Leaf-Max-Samples` | the largest engine memory a split leaf reported, and the most samples one held |
| `X-Viz-Leaf-Reruns` | split leaves run again after stopping at their share of the budget |
| `X-Viz-Series-Reads` | how a split's readers read the series files (ABI 5): `id-range` (each part its `series_id` range), `name-time` (by name and time: the key leaves out a label series carry), `id-range,name-time` (a part saw a series whose key is not its id, so the split ran again by name and time) |
| `X-Viz-Pruning` | how the files were chosen: `fragments` (name and time, byte ranges from the index fragments), `series` (matchers resolved against the series files first: only row groups holding a selected series were read), `series-only` (a label endpoint: series files and the tail, no sample file) |

## What is implemented

### Authentication and tenancy

`authenticate` is imported from `../edge/src/auth.ts` (not copied) and called with the
`read` scope. The tenant is the `tenant` of the key's record and nothing else. No header,
path segment, parameter or body field is read for it; there is no way for a request to
name a tenant. Every ledger, shard and file read is addressed by that tenant: the ledger
object is `idFromName(tenant)`, `tailRead` takes the tenant, and file keys come only from
that tenant's ledger.

**CORS.** `CORS_ORIGINS` is a comma-separated allow-list. A request whose `Origin` is on
it gets that origin echoed, with `Vary: Origin`; any other origin gets no CORS headers.
`*` is never sent (and is ignored if it is put on the list), and
`Access-Control-Allow-Credentials` is never sent: the API is authenticated by a bearer
key, not by cookies. A preflight (`OPTIONS`) is answered from the list without a key.

**Every answer** (errors, preflights and `/healthz` too, on the Prometheus, Loki and Tempo routes) carries
`Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. A form body is read from the stream up to 1 MiB
(`readCapped`, `contracts/body.ts`); a longer one is refused there with 400 and the rest is not read.

### Planning

1. The engine's `plan` gives the fetch ranges (matchers and inclusive millisecond ranges:
   range windows, the lookback, `offset`, `@`, subquery grids). A query with no selector
   (`1 + 1`) reads nothing and wakes nothing.
2. **One ledger version.** `ledger.plan` is called for `metric_series` and then for
   `metric_samples`, over the hull of the ranges. If the two answers differ in `version`
   or `ledgerIncarnation`, both are read again (at most 5 times, then 503). The series
   plan is read first: with a flush in between, an unchecked mix would pair new sample
   files and new watermarks with old series files and drop every newly flushed sample
   without any error (mutant 6 shows it).
3. **Pruning.** The engine's `scanRows` (in `engine/query/src/prune.rs`, exposed through
   `engine/wasm-query`) reads each file's index fragment. A file is skipped when no row
   group overlaps a fetch range in time and, where the range has an equality matcher on
   `__name__`, no row group's `[min_name, max_name]` contains the name. Nothing else
   prunes; a fragment that does not parse keeps its file.
3a. **Byte ranges** (2026-11-19, `contracts/TABLES.md` "Reading part of a file"). The same
   fragments give, per file, the row groups of the ranges' metrics and times and where the
   footer is (`filePlan`): a file is read as the footer and those row groups, joined when less
   than 64 KiB apart, or whole when they would cover half of it or its fragment predates the
   footer's location. A one-metric file of a one-metric tenant is read whole as before.
3b. **Series-level pruning** (CARDINALITY.md item 2, D41). When the numbers from the fragments
   say the query does not fit one place (`maxScanSamples`, or for a query that decomposes
   `splitAboveSamples`/`splitAboveSeries`, `maxFetchBytes`, `maxFiles`) and a read selects by
   more than the metric's name, the series files are read first (one round) and the engine
   resolves the matchers against them (`samplePlan`): sample files are then read only in the
   row groups whose key range holds a selected series, the scan bound counts only those, and
   the series estimate is exact. The decision (one place, split, refused) is taken again with
   these numbers. One place then evaluates with the engine's **carrier** batch of the selected
   series instead of the series files, unless their label sets pass 8 MiB: then it reads the series files
   (D138). The series files count against what the isolate holds while they are gone through, and are let go
   before the leaves of a split work. `/api/v1/plan` resolves every query that these numbers do not
   refuse already ("What a plan says").
4. **The scan bound.** The same call returns, per file, the rows of the row groups the
   reads touch. Summed over the reads evaluation will make (one per selector), that is an
   upper bound on the lake samples the engine decodes, known before anything is fetched.
   It is checked against `maxScanSamples`. The reason is in "Limits".
5. **File order.** Sample files go to the engine lowest precedence first (a later file
   wins on a duplicate `(series, timestamp)`), in the order of the **precedence the ledger
   assigns** (`contracts/ledger.ts` `LiveFile`, design D22): `plan` lists files in
   ascending precedence, and `inPrecedenceOrder` re-states that order from the
   `precedence` field (a stable sort that leaves a correct plan untouched). Split
   execution hands the readers the files in the same order and ranks their extracts by it.
   (This replaces `byPrecedence`, which derived an order from the keys: key order is
   text order, where `…-10-12-…` sorts before `…-2-9-…`, and a sample rewritten in a
   stream's 11th flush lost to its 2nd. That wrong answer, found by a test here, is what
   made the ledger assign precedence.)

### What a plan says

`/api/v1/plan` says what a query would read and whether a limit refuses it, without reading a sample or
asking a shard. Its reads of series files are leaf calls and R2 reads like a query's (`X-Viz-Leaf-Calls`, `X-Viz-R2-Gets`).

- The query is parsed and planned as it would be to run it: one that does not parse (`bad_data`) or uses
  what the engine lacks (`unsupported`) is refused with the same status and words.
- One ledger read gives the files. Unless their numbers already refuse the query, the series files of the
  range are read (the row groups planned, at most `maxFetchBytes`) and the matchers resolved against them:
  `seriesEstimate` is then the query's own series, summed over its selectors as `max_series` counts them,
  not every series that shares a row group with them.
- `refusal` is the error the query would get, or null: from the bounds on files, bytes and
  rows before anything is fetched, then `max_series` and `max_step_points`, then
  `max_samples` when even the least number of samples is over it (engine `foresee`; for a split query the
  limits of all its leaves together). The series counted are at most too many: one with samples before and after
  the range in one file and none in it is counted, and the query does not load it. In one place the words are the query's too; a split
  that passes `max_step_points` may be refused by one of its leaves first, and then names that leaf's limit.
- `warnings` names the limits it may pass, where only evaluating it tells: samples between two bounds, the
  points of the answer (of a range vector too: staleness markers are read and are no points of it), and label sets
  that the most leaves there may be do not hold (`max_label_bytes`, below). When the series files are more than a plan reads, a warning says that the series
  are an estimate and which limits were not compared.
- `limitsChecked` lists the limits that were compared; `max_label_bytes` only for a split whose matchers were resolved (by name alone, what the label sets take is not known). Any other can still refuse the query, and it speaks for
  the files only: rows not flushed yet come on top.

### Fetching through leaves

- A pool of `Leaf` objects per cell, named `leaf/<cell>/<n>`, `LEAF_POOL_SIZE` of them
  (default 32; the tests use 8).
- The coordinator packs the files into **rounds**: at most one call per leaf per round,
  at most **six reads** and 24 MiB per call. A file starts at the leaf chosen by a hash
  of the query id and its key, and moves to the next leaf with room; when no leaf has
  room a new round starts. So 192 files are one round on 32 leaves, and concurrent
  queries start on different leaves.
- A leaf issues its reads in parallel and returns `Uint8Array`s. It refuses a call with
  more than six reads or more than 24 MiB with an explicit status.
- **The 32 MiB RPC limit.** The coordinator knows every file's size from the ledger. A
  file above 16 MiB is cut into range reads of at most 16 MiB (`{ key, offset, length }`),
  spread like any other read and put back together in order; a call's total stays under
  24 MiB. A read that returns a different number of bytes than the ledger recorded fails
  the query. The tests run the whole path with the cut-off lowered to 700 bytes.
- **Row-group reads.** A planned file is read as its byte ranges (`ReadItem` with `offset`
  and `length`, each a read of its own, cached under the key plus the range) and handed to
  the engine as a sparse file container (`sparseFile` of the binding). A range above 16 MiB is
  cut like a whole object.
- **Leaves hold no state**: no storage, no fields, no alarm. A leaf that fails is retried
  once on the next leaf of the pool; a second failure fails the query with 503.
- **A missing object** (the ledger lists it, R2 does not have it) is never left out: the
  ledger is read again (a plan older than a deletion), and after three such refusals the
  query fails with 503.

### The file cache

A leaf looks in the Workers Cache API before R2 and stores what it read there, with
`Cache-Control: max-age=FILE_CACHE_TTL_S` (default 3600 s), so that erased data ages out
(design §6.3). The cache key is the whole object key. That is safe because the key is
content-hashed (`hash8` of the bytes) and objects are written once, and it holds the
tenant, so one tenant's entry cannot answer for another's. A range read is cached under
the key plus its range. Hits are counted in `X-Viz-Cache-Hits`. Results are not cached.

### The tail, and the fence

The pool map is resolved by `poolMap` of `../edge/src/route.ts`, exactly as ingest does.
Asked are every slot the tenant may write to, and every shard the ledger has a watermark
for (so a stream on a shard that left the map is still read). Shard calls go straight
from the coordinator, in parallel with the leaves, strictly after the ledger was read.

| The ledger says | The shard answers | The coordinator |
|---|---|---|
| watermark `(incarnation, seq)` | `ok` | uses the rows above `seq` |
| watermark | `stale_watermark` (it has discarded above `seq`: a flush was recorded since the plan) | reads the ledger again and starts over |
| watermark | `incarnation_mismatch`, the shard's is newer | reads the ledger again; if it still has the older incarnation, the shard's stream is one the ledger never registered and is read from sequence 0 |
| watermark | `incarnation_mismatch`, the shard's is older | refusal: reads the ledger again; fails after the bound |
| no watermark for this shard | (asked with incarnation 0) `ok` with nothing: no stream | nothing to read |
| no watermark | `incarnation_mismatch` with the stream's incarnation | reads that stream from sequence 0; a `stale_watermark` there (a flush was recorded and discarded in between) sends it back to the ledger |

Each shard, and each missing file, may send a query back to the ledger **three times**;
the fourth refusal fails the query with 503 `unavailable`. Files fetched by an earlier
attempt are kept for the next. There is no path on which a refused shard contributes
"nothing" to an answer. When a missing file fails a query, plan after plan has listed a file that is not
in R2: that is logged with its key, once for each isolate (`file.missing`; D113, `contracts/say.ts`).

#### Filtered and paged (D48, D54; since 2026-11-19)

Every `tailRead` passes `TailReadOptions` (`src/tail.ts`, the shard's `shard/src/tail.ts`):

- **The filter** (`tailFilter`) is a superset of every row the read's ranges select: the hull of
  their times; the `__name__` values when every range pins one with `=`; the `=` matchers on
  other labels that every range has (`""` is "absent" on both sides). Queries and the label
  endpoints send it (a tail row lists its series only if it lies in the window, so the time
  filter is exact for them). **The cardinality report sends no filter**: it counts a tail
  series by the span of its rows in each batch, which a time filter would change at the
  window's edges; it is paged only.
- **Pages under one byte budget for all the shards** (review of D54, M-2). Each page asks for
  at most what is left of the read's budget (one place: `maxFetchBytes` minus the files; split
  execution, the label endpoints and the report: `maxFetchBytes`), and pages are followed to the
  end. A kept batch that does not fit comes back from the shard as `page_limit`; the read stops
  there (`complete: false`), and the query is refused with `max_fetch_bytes: … is at least N
  bytes` or, when it can be, split (below). The budget is shared (`readShared`): the shards are
  read in parallel, each under an equal share of it; then, one at a time in name order, each read
  that stopped at its share goes on (from the page that stopped) with what the others left. The
  reads never hold more than the budget together (before, each had the whole budget: the
  coordinator held 1.7 to 1.9 times its cap, R-3), and whether they fit does not depend on which
  shard answered first. A page that does not advance the read (the cursor it was given), or one
  asked for past the query's deadline, is refused (503) instead of asked for again (m-7).
- **Refusals on any page** are handled as on the first: `stale_watermark` and
  `incarnation_mismatch` send the query back to the ledger and the pages read so far are
  dropped. `invalid`, `unsupported_version`, `schema_too_new`, a page of another version, an
  `ok` without batches, a shard that stops paging in the middle of a read, and any status
  this release does not know are a retryable 503 at once.
- **A shard of the previous release** ignores the options and answers with its whole tail,
  unfiltered, without `page` (contracts/COMPATIBILITY.md §3.3, callee first). It is used as
  before (`X-Viz-Tail-Mode: unfiltered`): the engine applies every matcher and range anyway.
  Shards of both releases side by side give the same answers (`tail.test.ts`).
- **The cut is by split key, in JavaScript** (`cutByKey`, review M-2). Whatever the tail's
  size, the coordinator cuts what it read by part with no engine call: bytes copied; the key of a
  series is its `series_id`, or, when it carries a label the split key leaves out, the FNV-1a
  hash of its other labels in their stored order, as the engine's `SplitKey::key` computes it
  (tested against the engine's `splitTails` over random batches and seven `without` sets). Each
  read lets its batches go as they are cut, so the split path holds the tail once. Rows outside
  the query's ranges stay in (the shard's filter is a superset); the leaf's gathering drops them,
  as it does for every batch. (Before: a tail that fit was cut in the engine, which held 6.2
  times it in coordinator WASM, "Measurements".) The leaves cut their rests the same way.
- **A tail too large for the coordinator.** When the budget stops a read and the query
  decomposes over a split key the shards can cut (the `series_id`, which is the key of every
  series that carries none of the key's `without` labels, and `without` is at most
  `__type__`/`__unit__`, as for any `rate` under `sum` that pins the name), it is split
  (from one place too) and the parts read the rest themselves. **The coordinator fixes each
  shard's end first** (review M-1): from the read's first page, or, when that page did not fit,
  from the shard (`Shard.describe`: the stream's last sequence number; a stream of another
  incarnation, or one that discarded above the read's watermark, re-plans the query). Each part
  gets, per shard, its cut and where the rest starts (after the last batch the coordinator read)
  and ends (the fixed end; a leaf refuses a rest without one), reads it with the filter and its
  `keyRange` (`splitKeyRange`), under `maxFetchBytes` of its own shared by the shards, cuts all
  of it by its split key, and checks that nothing belongs to another part. So every part answers
  the same moment of each shard (before, with the first page over the cap, parts read to the
  shard's end and one scrape could be half in the answer: R-1). A batch past the end is not kept,
  is not counted against the part's budget (a `page_limit` on one ends the read: m-1), and ends
  the read. A series that carries `__type__` or `__unit__` (its key is not its id) makes a part
  see a row of another part: the query is refused (422, `max_fetch_bytes`, naming the reason),
  never answered without it. Leaves are sized from the lake and from the tail as estimated from
  the pages read (`tailEstimate`: the batches after the one that did not fit, at the bytes kept per
  batch examined; m-3), with each part's share under half its byte cap; **a part over its cap
  makes the split run again once** with `k` times as many parts (`k` at least 2, so the new key
  ranges nest in the old and the coordinator's cut is cut again), within `maxLeaves`, the pool and
  `maxTailReadParts`, else 422. **At most `maxTailReadParts` (16) parts read rests**: each such
  read scans the shard's tail for the tenant, on the object that acknowledges writes (M-3,
  "Measurements"); past it the query is refused with 422 `max_tail_read_parts`. The cardinality
  report does the same over its parts (ranges of `series_id`, so nothing to check), as do the
  label endpoints over leaves.
- **A leaf of the previous release** ignores `tailParts` and would answer without the rest of
  the tail: the coordinator requires the part's `tail` statistics in the answer and refuses
  one without them (503, retryable).

### Evaluation and limits

The coordinator evaluates in one call to the WASM engine over (series files, sample
files, tail batches), with the tenant's limits passed in.

Limits come from `limits:<tenant>` in KV (a JSON object; any field), over `QUERY_LIMITS`
(a deployment-wide JSON object), over the defaults. A record that is not valid JSON, or
has a limit that is not a non-negative integer, **refuses the query with 503**: guessing
could loosen a limit. Unknown fields are ignored. Records are cached for 30 s per isolate.

| Limit | Default | Error when exceeded |
|---|---:|---|
| `maxSamples` | 2,000,000 | 422 `query exceeded limit max_samples: N samples loaded, the limit is M` |
| `maxSeries` | 20,000 | 422 `… max_series: N series loaded, …`, and what loads fewer: another label matcher, a shorter time range, a recording rule |
| `maxOutputPoints` | 500,000 | 422 `… max_output_points: N points in the result, …` |
| `maxStepPoints` | 1,000,000 | 422 `… max_step_points: N step points (series x steps) for one selector, …` |
| `maxQueryBytes` | 16,384 | 422 `… max_query_bytes: N bytes of query text, …`. For PromQL, LogQL and TraceQL; the last two are never allowed more than 16,384 |
| `maxDepth` | 100 | 422 `… max_depth: N levels of nesting (brackets and operators), …` |
| `maxSteps` | 11,000 | 400 `exceeded maximum resolution of M points per timeseries. Try decreasing the query resolution (?step=XX)` |
| `maxFetchBytes` | 16 MiB | 422 `query exceeded limit max_fetch_bytes: … is N bytes, the limit is M. Narrow the time range, or select fewer metrics by name.` |
| `maxScanSamples` | 3,000,000 | 422 `query exceeded limit max_scan_samples: the data files in range hold N samples the query would decode, the limit is M. Narrow the time range, or select fewer metrics by name.` |
| `maxFiles` | 2,000 | 422 `query exceeded limit max_files: N data files to read, the limit is M. Narrow the time range.` |
| `timeoutMs` | 30,000 | 503 `timeout`. A `timeout` parameter can lower it, not raise it |
| `splitAboveSamples` | 1,500,000 | (not an error) a query that decomposes is split above this scan bound |
| `splitAboveSeries` | 15,000 | (not an error) a query that decomposes is split above this series estimate (three quarters of `maxSeries`) |
| `maxQuerySamples`, `maxQuerySeries` | 64,000,000, 640,000 | a split query, over all leaves: 422 `… max_samples: [at least] N samples loaded, the limit is M …` (`M` is `min(this, leaves x maxSamples)`). With ten ordinary labels a series the bound on label sets (`max_label_bytes`, below) comes first, from about 475,000 series on (computed) |
| `maxQueryScanSamples` | 100,000,000 | a split query: 422 `query exceeded limit max_query_scan_samples: …` |
| `maxQueryFetchBytes`, `maxQueryFiles` | 512 MiB, 20,000 | a split query: 422 `… max_query_fetch_bytes …`, `… max_query_files …` |
| `maxLeaves` | 32 | (not an error) the most parts a query is split into |
| `MAX_PART_LABEL_BYTES` (a constant, `src/leaf.ts`) | 8 MiB | `execution`, `max_label_bytes`: the label sets of one part of a split, their text and 40 bytes a label, after the query was cut into as many parts as it may be. The message names the ways out: another label matcher, fewer series in one query, fewer or shorter labels |
| `maxCardinalitySeries`, `maxCardinalityPairs` | 1,000,000, 400,000 | the cardinality report: 422 `cardinality report exceeded limit max_series` / `max_pairs`. The pair cap was 2,000,000 until 2026-11-19: the coordinator's merge holds about 130 bytes of WASM memory per pair or triple (CARDINALITY.md) |
| `cardinalitySplitAboveSeries` | 50,000 | (not an error) the cardinality report is counted over leaves above this many series in its series files |
| `maxMetadataSeries` | 200,000 | the label endpoints: 422 `… max_series: N series listed, …`. They read series files only (no sample is loaded), so `maxSamples`, `maxSeries` and `maxScanSamples` do not bind them; `maxFiles` does, and `maxFetchBytes` decides one place or over leaves (each part's waves under half of it; since 2026-11-19). Over leaves `N` is the parts' distinct series added up (one place stops counting at the cap plus one) |

**Why the byte cap is 16 MiB and why there is a scan cap.** A cap near 64 MiB of Parquet
was considered first. Measured here, that is not safe, for two reasons.

- The isolate holds the fetched bytes **twice** while the engine runs: the buffers that
  arrived from the leaves, and their copy inside WASM linear memory.
- Parquet holds a sample in 2.5 to 4 bytes (in the measurement below, series files
  included: 1.15 MiB for 480,000 samples scraped every 15 s, 10.6 MiB for 2,880,000
  scraped every 60 s), and the engine holds a decoded sample in 16. The engine's own
  `max_samples` fires only **after** a
  selector's samples are in memory (`engine/query/README.md`, "Known risks"). So a byte
  cap alone lets a query expand five-fold or more before it is refused: measured below,
  a 24-hour query that is refused by `max_samples` still decoded 2.89 M samples from
  10.6 MiB of files and peaked at **76.7 MiB** of WASM memory on its way to the refusal.

`maxScanSamples` bounds the decode from the ledger's row counts, before anything is
fetched: 3,000,000 samples are 46 MiB. With `maxFetchBytes` at 16 MiB the worst case is
32 MiB of bytes plus 46 MiB of samples while loading, or 32 + 31 (`maxSamples`) + 23 (the
step grid at `maxStepPoints`) = 86 MiB while evaluating. The scan cap sits above
`maxSamples` because the bound counts whole row groups, of which a query may need a part.

`maxFetchBytes` is checked twice: against the files' sizes from the ledger before any
file or shard is read, and again once the tail's size is known.

**The isolate's budget.** Queries in flight in one isolate may hold 48 MiB of data files
between them. A query that would take the total past that while others are running is
refused with 503 before it fetches anything; a query alone always runs. After a query
that grew WASM memory past 48 MiB the engine instance is dropped, so the memory can be
reclaimed.

### Split execution

A query that decomposes (`engine/query` README, "Split execution": every selector inside an
aggregation such as `sum`, `avg`, `count`, `min`, `max`, `group`, `stddev`, `stdvar`,
`topk`, `bottomk`, `count_values` over a series-local argument) is **split over leaves by
series** when one place is not enough: its scan bound is above `splitAboveSamples`
(1,500,000, three quarters of `maxSamples`), or its files are over `maxFetchBytes` or
`maxFiles`. Otherwise it runs in one place, which is cheaper (every part of a split reads
every file). A query that does not decompose always runs in one place under the
one-place limits. `X-Viz-Execution` and `X-Viz-Split-Reason` say which and why.

1. **Leaves.** `L = max(ceil((scan bound + tail bytes / 20) / (0.75 x maxSamples)), ceil(series estimate / (0.75 x maxSeries)))`
   (D31; the series term and `splitAboveSeries` are new on 2026-11-19: without them a query
   over 100,000 series with few samples each was refused, CARDINALITY.md), at least
   2, at most `maxLeaves` (32) and the pool. When the matchers were resolved, or the tail does not fit the coordinator, also `ceil(label bytes / 4 MiB)`
   ("What a part holds" below). Part `j` owns series keys in
   `[j·2^64/L, (j+1)·2^64/L)` (the key is the `series_id` unless the query can change
   labels); every sample of a series reaches one leaf.
2. **The tail** is read by the coordinator with the usual fence (refusals re-read the
   ledger), filtered and paged under `maxFetchBytes` (D48), cut by part in JavaScript
   (`cutByKey`, the engine's key), and each part goes to its leaf. So every series' lake rows and tail rows
   meet in one leaf (I17: a `rate` window that straddles them sees one stream). Only the tail
   is held at the coordinator. When it does not fit there, each part reads the rest of it in
   its own key range ("The tail, and the fence", "Filtered and paged").
3. **Split leaves** (`Leaf.evaluate`, `leaf/<cell>/<n>` objects chosen from the query id)
   call **readers** (`Leaf.extract`, other objects of the same pool) for every group of at
   most six files (sample files in precedence order, each with its series file, and their
   index fragments), all at once. A reader reads its files (Cache API, then R2; at most six
   reads in flight) and returns its part's rows as one batch. Since 2026-11-19 it reads the
   series files by name and time and, of each sample file, only the row groups of its part's
   `series_id` range with the footer (`partPlan`), and extracts; only if the extract reports a
   series of its part outside that range (a "stray": its key leaves out a label it carries)
   does it ask the engine what the part's series need (`samplePlan` with the part) and read
   what was not covered, in a second round, before extracting again. **Since ABI 5 the
   series files too are read by the part's id range** when the coordinator asks
   (`seriesByPart`: the key is the id of every series without `__type__`/`__unit__`, D59). A
   part then cannot see a series of its own whose id lies elsewhere; but that series is seen
   by the part its id is in, whose reader counts it as **foreign** (in its id range, key
   elsewhere). If any part reports a foreign series, **or cannot say** (a reader that answers
   without the count, or a split leaf whose statistics lack it: the previous release, during a
   deploy; review B-1), the coordinator drops the answers and runs the split again with the
   series files read by name and time (`X-Viz-Series-Reads: id-range,name-time`). Taking a
   missing count as 0 answered 200 without the series (reproduced). It pays where a
   series file has several row groups (more than 100,000 series of a metric per shard per
   unit): measured natively at 1,000,000 series over 32 parts, the series-file bytes the parts
   read fell from 640.7 to 82.5 MiB and their CPU from 36.4 to 9.9 s, identical extracts; at
   100,000 series (one row group a file) nothing changed ("Measurements"). When the split key leaves out a label other than
   `__type__`/`__unit__` (a relabelled or unpinned name, which most series carry, so the
   part's series are spread over every id), the sample files wait for the series files
   instead. A request without fragments (a coordinator of an earlier release) reads whole
   files, as before. The leaf gathers extracts as they arrive (each ranked by its group's position)
   and its tail batches, then evaluates the query's aggregations into partials.
4. **The coordinator** merges the answers (`mergeJson`) and finishes the query. Limits are
   replayed on the summed counts in the order one place checks them.

**Budgets.** The query may load `min(maxQuerySamples, L x maxSamples)` samples and
`min(maxQuerySeries, L x maxSeries)` series; each leaf gets a share, and the shares add up
to the query's budget (so no leaf may hold more than one isolate's `maxSamples`). A leaf
stops **while gathering** as soon as it holds more than its share (what it holds is a
lower bound of what it would load), or at a `select` over its share, and says so. Then:
if the leaves' counts already prove the query over its budget, it is refused (422
`query exceeded limit max_samples: at least N samples loaded, the limit is M (over L
leaves)`); otherwise a leaf the uneven spread pushed over its share is run again once with
what the others left (`X-Viz-Leaf-Reruns`), and if it stops again the query is refused.
When no leaf stopped, a query over its budget gets one place's exact message.

**Failures.** A reader or a split leaf that throws is retried once on the next object of
the pool; a second failure fails the query (503). A file a reader cannot find sends the
query back to the ledger, as for one place, three times at most. A leaf's answer is used
once whatever happened to a retried call.

**Cost.** Each file is read once per part (from the Cache API after the first) and its
`series_id` column decoded once per part; a part's samples are decoded by its own readers
only. Extracts cross RPC at 20 bytes a row (`X-Viz-Rpc-Bytes`). See "Measurements".


### What a part holds

A leaf holds the label sets of its part: decoded, and once more as they are written for the leaf that gathers them. So a
split is sized by them too (D138). They are counted as their text and 40 bytes a label (engine `split::label_bytes`).

- **The size.** When the matchers were resolved, their bytes are known (`ReadPlan.labelBytes`) and the query is cut into parts of at
  most 4 MiB each, as far as `maxLeaves` and the pool allow. A query that selects by the metric's name alone is not resolved: it starts
  with the parts its samples and series ask for.
- **The bound.** A reader, and the leaf that gathers from several readers and the tail, refuse a part whose label sets pass
  8 MiB (`max_label_bytes`). Past the bound they count on and keep nothing, so the refusal says how much the part has. The
  coordinator then cuts the query into as many parts as that asks for, at least twice as many, twice at most; when there are no
  more parts to have, the query is refused with 422 and the way out. Computed: 32 parts hold 256 MiB so counted, which is about 475,000 series with ten
  ordinary labels (565 bytes counted for each) and about 170,000 with 23 labels of 680 bytes of text. For such series this bound comes before `maxQuerySeries`.
- **A tail that does not fit the coordinator.** Every part then reads the rest of it from the shards, and all runs of a query together may use
  `maxTailReadParts` (16) parts, so there is seldom room to cut again. The first split is therefore sized by the label sets of what was
  read of the tail (the average of a series seen, times the series), as far as those 16 parts go. A part that is refused all the same, with no room left, is
  refused naming both limits, and the way out that needs no other query: ask again once the tail is flushed, within minutes.
- **How the bound was chosen.** By measuring what a leaf's engine holds, reading a part from six files and gathering it, for a few long labels and for
  many short ones: it follows the bytes counted here more closely than the number of series. A part of very many series with short labels is bounded by `maxSeries` and
  `maxSamples` instead. Measured here in Node; on a stage a leaf with a 32nd of 123,000 series with 23 labels held 53 MiB at most ("How it was verified").
- **What it costs.** A refused run has read its files, and may be followed by two more. Their leaf calls, reads and bytes are in the answer's `X-Viz-*` figures. A part that found a
  file missing, or whose leaf failed for good, is in `X-Viz-Leaf-Calls` only.
- **Releases.** A refused part is a `refused` answer with one more field, so a coordinator of an earlier release answers 503 with the reason.

### Cardinality report

`/api/v1/status/tsdb` and `/api/v1/status/cardinality`: one ledger version of the tenant's
`metric_series` files over `[start − lookback, end]` (pruned by time) and every shard's
tail, with the same fence as a query, read by the tenant of the key and nothing else.
Counted in one place, or over leaves (each owning a range of `series_id`s and reading
every series file) when the series files are over `maxFetchBytes`. No sample is read.

- **Counting is exact, with caps** (`maxCardinalitySeries` 1,000,000 series seen;
  `maxCardinalityPairs` 400,000 label pairs plus (metric, label, value) triples; D32).
  Counted over leaves when the series files hold more than `cardinalitySplitAboveSeries`
  (50,000) series by `seriesEstimate`, or are over `maxFetchBytes`; the whole tail goes to
  every leaf. Above a
  cap the report is refused with 422 `cardinality report exceeded limit max_series: …`;
  below them the error is zero. Over leaves each part has the whole cap.
- **`/status/tsdb`** answers Prometheus' `TSDBStatus` shape, in its field order, checked
  against the Prometheus HTTP API documentation (read 2026-11-18): `headStats`
  (`numSeries`: series in the window; `numLabelPairs`: distinct pairs, a field of
  Prometheus' struct that the documentation's example omits; **`chunkCount` is `null`**:
  viz has no chunks; `minTime`/`maxTime`: first and last sample seen in the window,
  `null` when there is none), `seriesCountByMetricName`, `labelValueCountByLabelName`,
  `memoryInBytesByLabelName` (the documented definition: the lengths of a label's
  distinct values added up; viz's real memory use is not that), and
  `seriesCountByLabelValuePair` (`"name=value"`), each largest first, ties by name. These
  describe the window, not a head block.
- **`/status/cardinality`** adds `seriesCreated` (series whose first sample seen, reading
  from `start − lookback`, is in the range: churn), per metric its series, created series
  and its labels by distinct values (the labels that make its cardinality), label names
  with values and bytes, label pairs, and created series by metric.
- "In the window" is decided from a series file's first and last sample per file: a
  series that has samples in a file on both sides of the window but none inside counts as
  in it (at most one file's span at each edge: ten minutes for flush files).

### Label endpoints over leaves (since 2026-11-19, D56)

`/labels`, `/label/<name>/values` and `/series` read series files and the tail only (above).
When the series files the window needs pass `maxFetchBytes`, or the tail does not fit the
coordinator (D54), they are counted over `L` leaves, as the cardinality report is: part `j`
lists the series whose `series_id` is in its key range (engine `metaPart`), reading its row
groups of every series file (`partPlan`; a file of under 100,000 series is one row group, read
whole by every part) **in waves of at most half of `maxFetchBytes`**, each wave a call to the
engine, and its part of the tail (what the coordinator read, cut by id, and the rest read in
its key range). The engine returns the ids of the series each call listed, so a series in many
files counts once; the part refuses past `maxMetadataSeries`. The coordinator merges the parts'
lists in the engine's order (code points, which is UTF-8 byte order; label sets pair by pair)
and adds their counts per `match[]` set against `maxMetadataSeries`: the answer is
byte-identical to one place (`meta.test.ts`). `L` is the series in the files over
`cardinalitySplitAboveSeries` (50,000), at least 2, more if the tail needs it. A part's file it
cannot read sends the call back to the ledger; a leaf of the previous release (no `meta` call)
fails the call (503, the RPC throws twice).

### Release skew (contracts/COMPATIBILITY.md)

- **Every shard status is handled by name.** `tailRead` answers `ok`, `stale_watermark`
  and `incarnation_mismatch` are handled as before, on any page; `page_limit` is the byte
  cap; `schema_too_new`, `invalid`, `unsupported_version`, any status this release does not
  know, a page of another version and an `ok` without batches are a retryable 503
  (`unavailable`, `Retry-After: 1`), never an empty tail and never a stream to re-read
  (`fence.test.ts`, "release skew", and `tail.test.ts`, through a test hook that replaces the
  shard's answer).
- **Shards of the previous release** (no `TailReadOptions`) answer with their whole tail and
  are read as before; tested with every shard, one shard, and a shard rolled back between the
  coordinator's read and a part's (`tail.test.ts`, `tailHooks.previousRelease`). In the last
  case the part applies the shard's own filter (`filterBatch`, key range included) to the whole
  answer, so only its rows count against its budget (before: the whole unfiltered rest counted,
  and the query got a non-retryable 422, review m-2).
- **Readers and split leaves of the previous release under D59** (`seriesByPart`, ABI 5): they
  read the series files by name and time and report no `foreign` count. That silence is
  "unknown", and the split runs again by name and time (review B-1; `review-d54.test.ts`, both
  skews: an old reader of the part a stray's id is in, and an old split leaf there).
- **`Shard.describe`** is now called by the query path (to fix a shard's end when the first page
  did not fit, review M-1); it is a method of both releases of the shard.
- **Leaves of the previous release** do not read the rest of a tail they are given
  (`tailParts`, new): the coordinator refuses an answer without the part's tail statistics
  (503). `tailParts` is sent only when a tail does not fit the coordinator.
  A ledger that throws `schema_too_new` is a 503 with `Retry-After: 5`.
- **Leaves keep no storage** (no SQLite, no alarm), so they have no schema to open through
  `contracts/schema.ts`.
- **An engine that does not load is a 500**, not a retryable 503: the binding throws
  `EngineLoadError` (instantiation failed, or the module's ABI is not the binding's), the
  Worker answers `internal`, and a split leaf whose engine does not load fails its query
  with 500 too (`http.test.ts`).
- Not done: the coordinator–leaf RPC arguments (`EvaluateRequest`, `ExtractRequest`, the
  cardinality request) carry no `v` field. The leaves' answers are versioned by their
  magic (`VZL1`, `VZC1`, `VZB1`) and the module by its ABI number, but an answer with an
  unknown magic is reported as `internal` (500), not as a retryable refusal. During a
  gradual deployment a coordinator of one release can call a leaf of the other; both are
  in the same script, so this needs a `v` on the requests and an `unsupported_version`
  answer before either format changes.

## Traces and logs (2026-11-19, behind `QUERY_SIGNALS`)

Tempo's and Loki's HTTP APIs over a tenant's `spans`, `trace_index` and `logs` files
(`contracts/TRACES.md`, `contracts/LOGS.md`) and the tails of its `{pool}/traces/{slot}` and
`{pool}/logs/{slot}` shards (D57). **Off by default**: `QUERY_SIGNALS` (`traces`, `logs`, or
both) turns the paths on; without it they are 404 as before. The write side (D63) and the
gateway's routes (stage 3) are built. Written from the APIs' documentation only (`CLEANROOM.md`).

**The adversarial review of this work rejected it as first written**
(`design/reviews/signals-end-to-end.md`, D62 "Reject as written"): a found trace's spans outside
the window were never read (M-1), and the caps bounded rows and compressed bytes, not memory
(M-2); also m-3 (the tail is read whole) and m-4 (Loki and Grafana compatibility). All four are
dealt with below, each with the review's inputs as tests ("Completeness", "Memory", "The tail",
"Grafana"); D62 is rewritten. **`QUERY_SIGNALS` may not be turned on yet**: see "What remains
before the flag".

### Realistic volume (D81, 2026-11-28)

S10 found every trace query refused at about 690,000 spans in an hour. What changed (D81; contract
first: `contracts/TRACES.md` "Index fragments" `bf`, `contracts/engine.ts`, ABI 9):

- **Trace by ID reads by membership** (`probed` in `src/signals.ts`). For `trace_index` and then
  for `spans`, the row groups the fragments choose list their `trace_id` bloom filters (`bloom`,
  from the fragments' `bf`); they are fetched alone (one range each, through the leaf pool), the
  engine's `tqProbe` drops the groups whose filter rules the id out, and only the rest are fetched
  with the footer. The filters' bytes count against `maxFetchBytes`, their files against
  `maxFiles`, both checked before they are fetched. A file whose fragment names no filter (all
  files written before D81) is read as before. Cost headers `X-Viz-Bloom-Files`,
  `X-Viz-Bloom-Bytes` (also in `X-Viz-Bytes-Read`), `X-Viz-Bloom-Skipped` (groups ruled out).
- **Search and whole-trace metrics hold only the spans inside the found traces' pieces**: the
  `ranges` of `tqExtent` go to the span call (`SignalBudget.ranges`), which passes over every other
  span before decoding it. The answer is the same (tests below); `maxSpans` counts what is held.
- **The row caps are checked before a fetch on the rows certain to be held** (`Round.certain`,
  from `SignalFilePlan.certain`): row groups wholly inside the range (logs: and holding only
  streams a selector admits). The engine counts the rest. So S10's blocks C and D (sent together,
  hours apart, one row group) no longer refuse each other's queries before a fetch, and a TraceQL
  rate over 10 s is not refused for the 235,913 rows of the row groups around it.

**Measured here** (`engine/wasm-query`, `cargo test --release d81_measure -- --ignored
--nocapture`; native release build, not WASM; 66 flush units of 10,500 synthetic single-span
traces, one hour at 700,000 spans an hour, 24 B of `spans` and 36 B of `trace_index` per span;
three rounds alternating without and with the filters, same ids):

| Trace by ID over the hour | Bytes fetched | Spans files read | Engine time (native) |
|---|---|---|---|
| Without the filters (ABI 8's plan) | 41,719,840 (refused: over 16 MiB) | 66 | 3,598 / 3,915 / 3,649 ms |
| With them | 3,427,699 / 2,796,293 / 2,796,265 (2,164,932 of filters: 16,401 B per unit and table) | 2 / 1 / 1 | 106 / 67 / 56 ms |

Ceilings that follow (modelled from those bytes and S10's): hinted trace by ID up to about 2 M
single-span traces an hour (the filters of the hint and both margins); a hintless one over about
14 hours of uncompacted units at 700,000 an hour, more once compacted.

**Searches read `trace_index` in waves** (D81 5., ABI 10; `src/signals.ts` `extentInWaves`): when a
search's or whole-trace metrics query's `trace_index` round does not fit `maxFetchBytes` or
`maxFiles` at once (`readsInWaves`), the engine keeps the extent passes as a session and the Worker
hands each pass the row groups its time range needs (pass 1 the window and after, pass 2 before
the window only when an id waits after it, pass 3 the bound only when a trace was found), in waves
under `maxFetchBytes` with the tail and `maxFiles`, each fetched, handed over and let go; a file
larger than a wave goes over a few row groups at a time with its footer (`split`;
`SignalFilePlan.groups`/`.foot`). Every pass together is bounded by `maxQueryFetchBytes` and
`maxQueryFiles` before a fetch (every hand-over's footer counted, review of D81 m-4); the session
reserves from the isolate's budget what it holds, growing as each wave reports its peak (review M-2). `X-Viz-Index-Waves` counts the waves. The `trace_index` files are let go once
the extent is known (read at once too), so the span round counts only the span files and the tail.
Measured here (`cargo test --release d81_measure_search -- --ignored --nocapture`; native, bytes
exact): a one-minute search over 4 h of single-span traces at 700,000 an hour, window ending now:
51.5 MB of `trace_index` (refused at once), in waves 0.76 MB for pass 1 and 51.5 MB in 4 waves for
pass 3, 1.0 MB held, 0.7 s, 11,684 traces, the same answer; 30 min ago: 13.3 + 51.1 + 64.1 MB in 9
waves, 23.2 MB held (350,194 ids after the window); 2 h ago: refused by `maxDecodedBytes` as at once.

**On Cloudflare (S17, `spikes/s17-signals-volume/README.md`, 877,400 single-span traces in five
minutes, compacted as they arrived):** trace by ID 200 in 0.5–1.3 s, 1.89 MB read of which 431,538
bytes of filters, 89 row groups ruled out (S10: refused). A 2 s or 10 s search read `trace_index` in
5 waves (62.2 MB over the passes) and was **refused by the span round**: the found traces' pieces lie
in 22.5–29.7 MB of compacted `spans` files (row groups cut by service, few prune by time). With
`maxFetchBytes` 32 MiB for the tenant both answered (6.6–9.8 s, WASM 75 MB). Logs: block C answers
beside block D. Grafana 12.3: trace by ID (with protobuf, below), search, metrics and Loki render.

**The span round in waves** (D81 7., ABI 11; `spansInWaves` in `src/signals.ts`): when the span
files of the found traces' pieces do not fit `maxFetchBytes` with the tail (or `maxFiles`), a search
or whole-trace metrics query hands them to an engine span session a wave at a time (a compacted file
a few row groups at a time with its footer; a `spans` plan now names `groups` and `foot`), the tail
last at the end; the answer is the at-once call's. Bounded before a fetch by `maxQueryFetchBytes` and
`maxQueryFiles`; `maxSpans` and `maxDecodedBytes` bound what the session holds. `X-Viz-Span-Waves`
counts the waves. Sessions between waves (both kinds) are protected: the coordinator resets its
engine only when no live request holds one, a lost session is 503 `Retry-After: 1`, and limits above
the isolate's 48 MiB are refused 422 on the span and log paths (review of D81 M-1, M-2, r2 N-3).
Every reservation and session belongs to its request's lease (`Lease` in `coordinator.ts`), which
ends with the request (answered, timed out, the client gone) and at the latest a second after its
deadline, so a cancelled request leaves nothing held (r2 N-1). Past 64 open sessions a query is
refused 503 "busy; retry"; the binding and the engine refuse a 65th of a kind (`SessionsFull`) and
never drop a live one (r2 N-2). A wave part larger than the room left is cut again at it (r2 N-3). Bloom reads are joined past 120 a table
(`coalesceReads`; `X-Viz-Bloom-Unprobed` counts tables left unprobed). Tempo tag names and unfiltered
tag values hold a set id a span (ABI 12).

**S17 rerun at the default limits (2026-12-05, 828,200 single-span traces):** 2 s and 10 s searches
**200** in 5.2–9.5 s (6 `trace_index` waves, 2 span waves, 88–100 MB, WASM 50.8–69.9 MiB), the same
traces as at once under a raised cap; trace by ID 200 in 0.34–1.3 s (71 groups ruled out, 1.83 MB);
Tempo tags and tag values over rich spans 200. Still refused: the last hour (`max_decoded_bytes`)
and span-local `rate()` over 10 s (17.7 MB of span files, not read in waves).

**Trace by ID as protobuf** (D81 6., `src/otlpproto.ts`): with `Accept: application/protobuf` the
answer is protobuf (v1: field 1 repeating OTLP `ResourceSpans`; v2: that message in field 1),
encoded from the engine's JSON; without it, JSON as before. Grafana 12.3's Tempo data source asks
this way (S17, observed black-box) and could not read JSON. Clean-room: `CLEANROOM.md`.

Tests (workerd, `test/signals.test.ts` "trace by ID by membership (D81)"): over all three seeds,
every trace-by-ID case answers as the in-memory engine with the filters on and off; on fixtures
written by this release the filters are read and rule out units and fewer bytes are read; on
fixtures written before D81 (copied from the main tree's, `bf` absent) no filter is read and the
bytes are the same. The full suites ran on both fixture sets (below, "Verification of D81").
"Trace by ID over units this release wrote" flushes six units through the real writer, their
times and id ranges overlapping, so only the filters can tell them apart: with the filters one
`trace_index` file and one `spans` file are read, without them all twelve, and the answer is the
same; a `maxFetchBytes` below the filters themselves is refused before anything is fetched.

### Verification of D81 (2026-12-04 and 05, measured here)

Run from a worktree whose `node_modules` link to the main checkout's, every run with a module
cache of its own (`--fsModuleCachePath`), at most two workers, one heavy job at a time.

| Suite | Command | Result |
|---|---|---|
| query | `npx tsc --noEmit` | clean |
| query | `npx vitest run --maxWorkers=2 --fsModuleCachePath <own dir>` | 211 of 211, 22 files (2026-12-05 08:28, after the round-2 review's fixes; 202 of 202 at 06:30 after the first review's fixes, ABI 12 and the merge of main with D82; 189 of 189 at 02:10 before them) |
| query on fixtures written before D81 | `signals.test.ts`, `signals.e2e.test.ts`, `sigcompat.test.ts`, `review-r2.test.ts` with `test/fixtures/signals/` replaced by main's (no `bf`), in a scratch copy | 71 of 71 with `review-d81-r2.test.ts` (2026-12-05 07:40, after the round-2 fixes); 62 of 62 at 05:04 (every test of the branch head then, the waves' and the review's included); 33 of 33 on 2026-12-04 |
| engine/wasm-query | `cargo test -j 2 --release --lib` | 40 passed, 2 ignored (the two `d81_measure` runs), 2026-12-05 07:25 after the round-2 fixes (38 at 06:10 with ABI 12); `r2_n4_…` peaks at 36,295,096 bytes against 41.9 MB |
| engine/storage | `cargo test -j 2 --release --test otel --test sigmerge` | 19 and 10 passed (2026-11-28, unchanged since) |
| engine/traceql, engine/logql | not rerun: unchanged against `main` (`git diff origin/main -- engine/traceql engine/logql engine/query engine/wasm` is empty) | as main's |

**Mutants** (each applied to a copy of the component in the scratch area, never in the tree; the
suite named run against it; restored by deleting the copy):

| Mutant | Where | Caught by |
|---|---|---|
| R1 a filter not held says no; R2 a filter that does not parse says no; R3 a group without `bf` is dropped | `traces.rs` probe | `d81_a_filter_that_is_not_named_not_read_or_does_not_parse_keeps_its_row_group` |
| R4 the probe checks another id | probe | `d81_trace_by_id_answers_the_same_from_the_probed_row_groups`, `…keeps_every_row_group_that_holds_the_id…` |
| R5 ranges ignored by span calls | span calls | `d81_a_search_cut_to_its_traces_ranges_answers_the_same_and_holds_only_their_neighbourhood` |
| R6 certain counts groups overlapping the range | `certain` | `d81_certain_rows_are_the_row_groups_wholly_inside_the_range` |
| R7, R8 certain log groups need not admit every stream / lie inside the range | `certain` | `d81_certain_log_rows_need_the_range_and_every_stream_of_the_group` |
| R9, R9b the `spans` / `trace_index` writer names another column's filter; R10 `trace_index` written without one | `engine/storage` `spans.rs` | `spans_flush_and_read_back` |
| W1 pass 1 keeps no id after the window; W2 pass 2 may be left out; W7 the newest session dropped first; W8 going back allowed; W9 an error keeps the session | `Extent` | `d81_an_extent_session_refuses_a_pass_left_out_or_taken_back_and_ends_on_an_error` (W1 also the waves test) |
| W3 the end does not ask for pass 3 | `Extent::finish` | survived the first run; caught after the session test gained "pass 1 only, traces found, then end" |
| W4 straddlers not found; W5 counts leave them out | `Extent` | `d81_extent_waves_find_a_trace_that_straddles_the_window_across_waves` |
| W6 the tail skips the later passes | `Extent` | `extents_count_only_what_lies_inside_the_bound_and_find_a_trace_whose_pieces_straddle_the_window` |
| W10 a `trace_index` plan names no row groups | `do_tq_file_plan` | `d81_extent_in_waves_answers_as_the_extent_of_every_file_at_once` |
| W11 a plan names every row group, chosen or not | `do_tq_file_plan` | survived twice; caught by `d81_a_trace_index_plan_names_only_its_chosen_row_groups_and_the_footer`, written for it |
| T1 pass 2 never runs | `extentInWaves` | "one file a wave", "flush units apart in time", the tail test |
| T2 pass 3 reads from the window only; T3 pass 1 the window only; T4 a wave ignores the byte cap | `extentInWaves` | "flush units apart in time" (survived until that test existed) |
| T5 the session's reservation never released | `extentInWaves` | `max_files`, "one file a wave", "flush units apart in time", the tail test |
| T6 no total bound over the passes | `extentInWaves` | "the passes together are bounded by max_query_fetch_bytes and max_query_files" |
| T7 a file larger than a wave not refused | `extentInWaves` | "one trace_index row group with its footer larger than max_fetch_bytes" |
| T8 waves only when a test asks; T10 trace by ID in waves too | `readsInWaves` | the trigger test (T8 also "flush units apart in time" and the row-group refusal) |
| T9 the tail takes the whole budget | `extentInWaves` | survived; caught by "in waves, the tail may take only what the largest trace_index hand-over leaves", written for it |
| S1 a file larger than a wave goes whole; S2 a hand-over leaves out the footer | `split` | "a file larger than a wave is handed over a few row groups at a time" |
| **S3 the least hand-over is the whole file** | `extentInWaves` `least` | **survives**: it only refuses more (a file whose row groups would fit is refused whole). No test world makes a `trace_index` file of several row groups with no tail (the writer's row groups are larger than a test's unit, compaction does not run here, and the seeds' tails are larger than their index); S17 is where such files occur |
| B1 the span name in another field; B4 protobuf never answered | `otlpproto.ts`, `index.ts` | "v1 and v2: read back by edge's decoder", "values at their defaults" |
| B2 v2 not wrapped | `otlpproto.ts` | survived; caught by the v2 cases added to the read-back test, and the defaults test |
| B3 a zero int left out | `otlpproto.ts` | survived; caught by "values at their defaults", written for it |
| P1 bloom bytes not checked before they are fetched | `probed` | "max_fetch_bytes under the bloom filters themselves" (over units this release wrote; on the seeds the `trace_index` filters fit the old test's cap, so it failed on the unmutated source and was moved) |
| P2 the `trace_index` probe ignored; P5 the `spans` probe ignored | `traceRounds` | survived on the seeds (each table's probe alone still read fewer bytes than none, which is all the seeds' test asked); caught by "reads only the unit that holds the trace, from both tables", written for them |
| P3 certain rows are every row | `Round.certain` | `max_spans and max_log_rows` (rerun by the D81 review with a fresh cache: caught) |
| P4 a search not cut to the ranges | `traceSearch` | `review-r2.test.ts` "R2-M3 … one long trace" (422 `max_spans` at 450 instead of 200), found by the D81 review (m-1). This table first called P4 a survivor, from a run against `signals.test.ts` alone and a wrong argument: the ranges are the found traces' pieces, not their units, so a unit's other traces outside them are passed over |

The TypeScript mutants above are from a final run against `signals.test.ts` alone (35 tests; all but
P3), which is how P4 was wrongly reported as a survivor; the review's fixes' mutants (below) ran
against every query suite. Each ran one mutant at a time, each with a fresh module cache of its own and the machine
lock taken for that run alone. Earlier runs, which shaped the tests ("survived; caught by … written
for it"), shared one module cache across mutants, which can serve a previous mutant's code, and
once ran with a test failing on the unmutated source; they are not counted. The Rust mutants are
rebuilt by cargo for each mutant (no such cache).

**Review of D81: fixes (2026-12-05).** Mutants of the fixes, ABI 11 and ABI 12, each applied to a
scratch copy of the tree, run against **every query suite** (TypeScript: 21 files, 201 or 202 tests)
or the crate's lib tests (Rust), one at a time, each with a fresh module cache and the machine lock
for that run alone, restored after:

| Mutant | Where | Caught by |
|---|---|---|
| R1 the reset ignores open sessions | `index.ts` | "another request ending … during a wave" (both rounds) |
| R2 a lost session is a 500 | `index.ts` | "a session lost all the same … 503, Retry-After" |
| R3 a wave's room ignores what the session holds | `spansInWaves` | "a wave that cannot fit beside what its own session holds … 422" |
| R4 the session reserves `maxDecodedBytes` up front | `extentInWaves` | "the reviewer's reproductions" (M-2) |
| R5 unservable limits not refused | `config.ts` | "limits no isolate can serve are refused when they are read" (and a split test) |
| R6 the span round never in waves | `traceRounds` | `max_files`, the span-waves tests, "a session lost" |
| R7 span waves handed over newest first | `spansInWaves` | survived every suite (no test world re-sent a span across flush units); caught by "a span re-sent in a later flush unit wins across waves", written for it |
| **R8 a span part larger than the room goes anyway** | `spansInWaves` pre-check | **survives**: `waves()` refuses the same part 422 (`sessionTooBig`) as it comes, so only the message and whether earlier waves were fetched differ; a test at `maxFetchBytes` below the largest span file still answered (the span round's sparse parts are smaller than files), and no test world makes one row group with its footer larger than the cap |
| R9 bloom reads never capped; R10 the largest gaps joined first | `probed`, `coalesceReads` | "past the cap on bloom range reads …" and the `coalesceReads` unit test |
| **R11 the pre-fetch total counts a split file's footer once** | `extentInWaves` | **survives**: the running total checked as waves go still refuses, after some waves; no test world writes a `trace_index` file split into parts (m-2) |
| R12 `q=0` still asks for protobuf; R13 no `Vary: Accept` | `otlpproto.ts`, `index.ts` | "JSON without the header, and with another Accept" |
| X1 (Rust) a wave's span files added newest first | `do_tq_spans_add` | `review_d81_search_and_metrics_with_span_files_in_waves_answer_as_at_once` |
| X2 (Rust) bloom ranges never joined | `do_tq_file_plan` | `review_d81_bloom_ranges_less_than_the_gap_apart_are_joined_and_still_probe` |
| X3 (Rust) tag sets: the first copy of a span wins | `latest_sets` | survived (the seeded worlds' names are the same either way); caught by `abi12_a_span_re_sent_with_other_names_counts_only_its_latest_copy`, written for it |
| X4 (Rust) a span not let go as it is reduced | `latest_sets` | `abi12_tag_names_and_values_over_rich_spans_answer_where_the_spans_do_not_fit` |
| X6 (Rust) a superseded copy's set counts | `latest_sets` | `abi12_a_span_re_sent_with_other_names_counts_only_its_latest_copy` |
| **X5 (Rust) a distinct set not charged** | `latest_sets` | survived here; **not harmless** (round-2 review, N-4: the charge is the only bound on what distinct sets hold, 63.0 MB against 41.9 MB over 1,000 spans of 60 KB values); caught by `r2_n4_distinct_tag_value_sets_are_bounded_by_their_charge`, written for it (below) |
| **X7 (Rust) items kept while their set is still charged** | `latest_sets` | **survives**: it only over-charges, so it refuses earlier and never holds more (the round-2 reviewer agrees). The double hold the charges exist to bound (the first version cloned the sets) was caught by `r2_m2`'s peak checks |

**Review of D81, round 2: fixes (2026-12-05).** The same way: each mutant on a scratch copy of the
tree, against every query suite (22 files, 210 or 211 tests) or the crate's lib tests, one at a
time, a fresh module cache and the machine lock for that run alone, restored after.

| Mutant | Where | Caught by |
|---|---|---|
| N1a the request's end does not end its lease | `api()` | R2-P6 inverted ("a search answered 503 by the timeout …") |
| N1b ending a lease does not free its sessions | `Lease.end` | R2-P6, R2-P7, the lease test, R2-P3 at 65 |
| N1c a lease never expires | `Lease.live` | the lease test, R2-P3 at 65 |
| N1d no listener on the request's abort signal | `api()` | R2-P7 inverted (nothing held 0.2 s after the abort, at a 30 s timeout) and the lease test |
| **N1e a handler goes on after its lease ended** | `checkDeadline` | **survives**: in workerd a handler whose request ended never resumes, and a lease that expires has passed its deadline, which `checkDeadline` already refuses; kept as a guard for a runtime that resumes one |
| **N1f the reset gate counts the binding's sessions** | `api()` | **survives, equivalent**: ending a lease frees its sessions, so the binding's count and the live count agree |
| N2a no coordinator cap on sessions | `openSession` | R2-P3 at 65 (the 65th is then refused by the binding, with another message) |
| N2b `SessionsFull` answered 500 | `api()` | survived the first run (the coordinator's cap answers first); caught by "a query whose engine instance is full of sessions it did not open …", written for it |
| N2c the binding does not refuse a 65th span session | `js/index.ts` | the binding test ("a 65th session of a kind in one instance is refused …") |
| N3a unservable limits refused on every path | `api()` | R2-P5 inverted, and a split-execution test whose tenant raises `maxFetchBytes` |
| N3b a part larger than the room is never cut again | `waves()` | the re-cut unit test |
| N3c a part cut by `split` loses its groups | `split` | the re-cut unit test |
| **N3d the span round's running total left out** | `spansInWaves` | **survives**: only a part cut again reads a footer the pre-fetch total did not count, and no test world holds enough between waves to cut one; the same gap as R11 (m-2) |
| X5 (Rust) a distinct tag value set not charged | `latest_sets` | `r2_n4_distinct_tag_value_sets_are_bounded_by_their_charge` |
| X8, X9 (Rust) a 65th extent or span session drops the oldest | `do_tq_extent_new`, `do_tq_spans_new` | `r2_n2_a_65th_session_is_refused_and_no_live_one_is_dropped` (and, for X8, the extent-session test) |

**Measurements**: `cargo test --release d81_measure -- --ignored --nocapture` in
`engine/wasm-query` (trace by ID over an hour, search extent in waves); results above.

### What remains before the flag

0. ~~**D81 on Cloudflare**~~: S17 ran (2026-12-04), then again at the default limits after the
   review of D81 (2026-12-05; above and `spikes/s17-signals-volume/README.md`): short searches, trace
   by ID and tags answer at single-span volume. Open: span-local TraceQL metrics over busy minutes
   (`rate()` over 10 s: 17.7 MB of span files, read at once); a search over the last hour
   (`max_decoded_bytes`); tag values with a filter over rich spans; a re-review of the fixes and of
   ABI 11 and 12. The owner decides whether the flag may go on with those ceilings.

   **Under write pressure (S19, 2026-12-05, measured on Cloudflare, `spikes/s19-signals-on/README.md`).**
   2,409 searches of the newest seconds of a tenant written at 22,500–30,800 spans/s: none refused for
   the ledger not catching up (503 after three refusals: 0); 21 planned, 13 of them re-planned
   (`X-Viz-Plan-Attempts` 2–11), 4 timed out at 30 s re-planning; the rest refused 422 before planning,
   `max_fetch_bytes` (the unflushed span batches overlapping the window over 16 MiB) or
   `max_query_fetch_bytes` (`trace_index` over the window ± `traceMarginMs` over 512 MiB, at about 60
   bytes a span over the passes: about 9 M spans in the 4 h around the window, modelled). D91 states
   these ceilings for the owner and plans the flag in the release after S19's fixes.

1. ~~A narrow re-check of R2-M1 to R2-M4(a)~~: done 2026-11-26, D62 approved
   (`design/reviews/signals-end-to-end-r3.md`: 0 blockers, 0 majors, 4 minors, all corrections to
   D62's stated ceilings, made there under "Corrections from the narrow re-check").
2. **A Cloudflare trial of this build** (S10, below, ran on the ABI 7 build; nothing of ABI 8 ran
   on Cloudflare): the margin's `trace_index` reads
   (a search over a tenant with S span shards and uncompacted recent hours, at `traceMarginMs`
   0, 1 and 2 hours: files read, bytes, wall time, and the extent call's time at 10 to 70 traces a
   second), and the peak memory of every call type in a real 128 MB isolate
   (`X-Viz-Wasm-Memory-Bytes` against "Memory" below, the review's inputs and the per-call table).
3. ~~**A Grafana run**~~: done on S17 (Grafana 12.3.0 against viz-s17-gateway): health, trace by ID
   (after protobuf was added), TraceQL search, TraceQL metrics, Loki `query_range`, labels, label
   values and series, each the same as the gateway's own answer.
4. ~~The contract~~: done. `contracts/engine.ts` has `SignalBudget` (ABI 7) and, changed before the
   code this time (R2-m2), its widening for ABI 8.
5. **The tail's limit** ("The tail") is now only a backlog of more than `maxFetchBytes` inside one
   query's range (D72); it refuses, it never misanswers.

**Spike S10 ran on Cloudflare (2026-11-19, the ABI 7 build; `spikes/s10-signals-trial/README.md`).**
The memory budget held (isolate at most 70.8 MiB; fat shapes refused at 40 to 45 MiB). At realistic
volume, about 690,000 spans in five minutes, every trace query was refused by `maxFetchBytes` or
`maxSpans`, trace by ID included, and a margin of 0 did not help. D62 "What volume this serves"
states the ceiling (trace by ID about 240,000 spans in the trace's hour on ABI 7, narrower on ABI 8
by time only, modelled; searches about 620,000 spans in the window plus four hours) and the
follow-up design (bloom filters for trace by ID, `trace_index` read in waves, smaller row groups);
none of it is built. With these ceilings the flag can serve tenants below them, refused with a 422
above; whether that is enough to turn it on is the owner's decision, after the re-check and a rerun
of S10's realistic block on ABI 8.

The re-reviewer's verdict says the flag must not go on merely because the trial and the Grafana
run pass: neither exercises R2-M1 or R2-M2. With them fixed and tested (below), the order is 1,
then 2 and 3.

### The re-review (R2) and the review of D72's query side (2026-11-19)

`design/reviews/signals-end-to-end-r2.md`: approve with changes, 0 blockers, 4 majors, 5 minors;
`design/reviews/d72-shard-bounds.md`: m-2 and m-3 against this Worker's half of D72. Dispositions
(D62, rewritten a second time, has the decisions; "Memory", "Completeness" and "The tail" below
the details). Numbers are **measured here**, Node 22 through the binding with the reviewer's own
scripts (copied to this work's scratch area, the planner mirror updated: `qe/r3/`), and workerd
through the Worker (`test/review-r2.test.ts`); peaks are WASM memory of a fresh engine instance.
Nothing ran on Cloudflare.

| Finding | Disposition | Before → after |
|---|---|---|
| **R2-M1** label calls without a budget | **Fixed.** `lqLabels` takes the budget (contract first); the engine charges each label text read from a file (released after it), keeps only what the call lists (names for `/labels`, values for `/label/<n>/values`, label sets for `/series`), each charged when first kept, and charges the answer's exact length four times before writing it. Past it 422, never a cut list: Loki's HTTP API reference (read 2026-11-19, **verified**) lists no `limit` for these calls. | `/series`, 100 and 300 fat streams: 200 at **113.3 / 399.1 MiB** → 422 at **33.8 / 36.1 MiB** (workerd: 113.3 MiB, 200 → 29.7 MiB, 422); `/labels` of the 300: 200 at 16.6 MiB; one label's 300 values: 200 at 25.6 MiB |
| **R2-M2** derived structures charged after | **Fixed.** TraceQL (`viz_traceql::metrics::Meter`, `Limits::max_bytes`): a group's key, accumulator and output series (one per quantile) charged when the group is made; a histogram's output series (every point) when the group first sees the bucket; buckets and exact-sum partials as they grow; arithmetic's series; the answer's exact length (`json_len`) before it is written. Tag names and values charged as the sets grow, answers written by length first. LogQL (`viz_logql::Meter`, `Options::max_bytes`): each label set its pipeline makes, samples, points, an estimate for the vector operations; a log query's entries and label sets released when its `limit` cuts them. | histogram 8 × 60 × 11,000: **513.7 → 2.9 MiB** (422 before and after; now before the series exist); 100 quantiles: **869.8 → 2.9 MiB**; `rate() by` 60 groups: **65 → 11.9 MiB** (422 at the answer); tag values 500 × 60 KB: **107.7 → 35.6 MiB**; LogQL `label_format`: **200 at 221.4 MiB → 422 at 33.9 MiB** |
| **R2-M2** the README's "at most the budget plus what was fetched" | **Corrected** ("Memory"): the peak is the budget, plus what the call was handed, plus a constant measured under 12 MiB, per call type. | |
| **R2-M3a** the extent pass held every trace of the bound | **Fixed.** Passes over the pieces' id and time columns: the window's traces and the ids after the window are held, then the traces straddling the window, then their hull, hours and ranges. | one-minute search, 12 traces/s, margin 2 h: **422 → 721 traces at 7.4 MiB**; ceiling measured: 72 traces/s answered (42.6 MiB, 5.7 MiB of `trace_index` handed in); a window ending at the data's end holds no margin ids (2.1 to 5.5 MiB). At 6 traces/s the extent call took 464 ms and 15.1 MiB before, 414 ms and 4.6 MiB after |
| **R2-M3b** one long trace stretched the span read to the hull | **Fixed.** `tqExtent` returns the ranges the found traces' pieces cover; `spans` row groups are chosen by them (`tqFilePlan` `ranges`). A long trace costs the flush units over its far pieces' minutes. | 5 spans/s, a child 1 h 50 min out: **39,002 rows, 15 files, 422 → 9,002 rows, 5 files, 200**; workerd at a tenth of the scale with `maxSpans` 1,800: 422 → 200 |
| **R2-M3** refusals advising what cannot help | **Fixed.** A search over `maxSpans` whose window's own files fit says the margin is what does not fit and what would help; the extent call's refusal while it holds the ids after the window names `traceMarginMs` and a window ending nearer now. | |
| **R2-M3** the margin's cost in D62 | **Stated** in D62 "Cost of it" and DESIGN §6.4: the ceilings above, the passes' CPU, a unit per far piece; the 2-hour margin is kept (D62 "Why"). | |
| **R2-M4(a)** trace by ID refused above 18,000 spans a row group | **Fixed.** The engine passes over other traces' spans before decoding them (only the trace's are held and counted); the planner checks trace by ID by bytes, not by the rows of other traces. | 20,000-span unit: **422 before fetch → 200 at 3.4 MiB** (workerd: 422 → 200, 20,000 spans read, one held) |
| **R2-M4(b)** hintless trace by ID reads every uncompacted `trace_index` file | **Stated, not fixed** (D62 "Cost of it", modelled): 2,000 files after about 14 days uncompacted at one span shard; compacted, one ≤ 2 MiB row group a day, so `maxFetchBytes` refuses above about 2.7 spans/s past about 8 days of retention. The refusal says to send `start` and `end`. A newest-first read that stops at the trace was not built: it changes "without a hint, the whole trace" into "within the margin of its newest piece" (a D62 change for its owner to choose). | |
| **R2-m1** retention edge | **Stated** in D62 "Cost of it": a trace found only through an expired day's fragments is not found; span-local metrics and tags still see its spans. Expiring `trace_index` by `max_end`'s day is the janitor's and the ledger's, not done. | |
| **R2-m2** contract after code | **Fixed this time**: `contracts/engine.ts` was changed and type-checked in every importing component before any code (snapshotted alone in `514828c`); patch `qe/01-contract.patch`. | |
| **R2-m3** cap derivation on search only | **Measured** per call type ("Memory", the per-call table). Two findings from it were fixed: tags and tag values held 2.5 KiB a span against 1.7 charged (now 0.2 KiB less held, and 256 bytes more charged per span kept as a record); a log query over rows with per-line structured metadata held a label set per line to the end (now let go when `limit` cuts its entries). | |
| **R2-m4** `/api/echo` 404 at the gateway | **Open, not this component** ("Needed changes elsewhere", 5). | |
| **R2-m5** refusal texts | **Fixed** for every span and log refusal: each names what was being held or read and what would help, never "select fewer metrics by name" or "narrow the time range" where it cannot help (hintless trace by ID: send `start`/`end`; the margin: as above; trace by ID's own size: "cannot be answered in one place"). | |
| **D72 m-3** `minTs > maxTs` | **Fixed.** An empty range (a Loki `query_range` with `start == end`) reads no tail. | workerd test: 200 (503 on every retry with the range sent) |
| **D72 m-2** skipping changed span-local answers | **Fixed by option (a)**: tags, tag values and span-local metrics are cut to their window before de-duplication, as trace queries are cut to their bound (D62 3.). | workerd test: the same answers whether the later copy's batch is skipped or read; it failed on the code before (tags `[]`) |

### Endpoints

| Endpoint | Supports | Not supported (answered `unsupported`, 422, or as noted) |
|---|---|---|
| `GET /api/traces/<id>`, `/api/v2/traces/<id>` | ids of up to 32 hex digits (shorter ones left-padded, Tempo's 64-bit ids); `start`/`end` (seconds) narrow the `trace_index` read to the hint and the margin ("Completeness"); v1 `{"batches":[…]}`, v2 `{"trace":{"batches":[…]}}`; with `Accept: application/protobuf` (D81 6., since 2026-12-04) the same trace as protobuf; 404 when not found | `q`, `keep_hierarchy`, `match_depth`, `ancestor_depth`, `span_pruning*` (other than `span_pruning=false`); the LLM format |
| `GET /api/search` | `q` (TraceQL; default `{ }`), `limit` (20), `spss` (3), `start`/`end` (seconds; default the last hour) | `tags`, `minDuration`, `maxDuration` (tag-based search) |
| `GET /api/search/tags`, `/api/v2/search/tags` | `scope` (`resource`, `span`, `intrinsic`, `event`, `link`, `instrumentation`), `start`/`end`, `limit` per scope | `maxStaleValues` (ignored), `q` on v2 tags (ignored) |
| `GET /api/search/tag/<tag>/values`, `/api/v2/search/tag/<tag>/values` | v1: string values of a span or resource attribute; v2: TraceQL identifiers (`.k`, `span.k`, `resource.k`, `event.k`, `link.k`, `instrumentation.k`, `name`, `status`, `kind`, `statusMessage`) with types, and `q` (a filter that does not parse filters nothing, as Tempo documents) | other intrinsics as tags (400), `maxStaleValues` (ignored) |
| `GET /api/metrics/query_range`, `/api/metrics/query` | `q`, `start`/`end` (seconds, nanoseconds of 13 or more digits, or RFC 3339) or `since` (default 1 h), `step` (Go or Prometheus durations; default the range over 250 points), aligned as Tempo's frontend aligns it; `query_range` answers `samples`, `query` one `value` a series (since 2026-12-24; before, `samples` too, which a Tempo client reads as 0) | `exemplars` (ignored; none are returned) |
| `GET /api/echo` | `echo` (`text/plain`), as Tempo documents it; behind the key like every path, so a data source's test also checks its key (since 2026-11-19, review m-4) | |
| `GET|POST /loki/api/v1/query_range` | `query`, `start`/`end`/`since` (an integer of ten or fewer digits is seconds, a longer one nanoseconds, a float seconds, or RFC 3339; default the last hour), `step` (default as above), `limit` (100, at most 100,000), `direction` | `interval` |
| `GET|POST /loki/api/v1/query` | `query` (metric queries; a log query is 400 as in Loki), `time` (default now), `limit`, `direction` | |
| `GET|POST /loki/api/v1/labels`, `/loki/api/v1/label/<name>/values` | `start`/`end`/`since` (default 6 h), `query` (a stream selector) | |
| `GET|POST /loki/api/v1/series` | `match[]` (at least one; the union), `start`/`end`/`since` | |

Tempo bodies are Tempo's (no envelope) and its errors plain text. Loki's answers are
`{"status":"success","data":…}` and, since 2026-11-19, its errors are plain text with the status
("Grafana"). Every answer carries the cost headers, with two new ones: `X-Viz-Scan-Rows` (rows
of the row groups the fragments say the query reads) and `X-Viz-Rows-Decoded` (spans or log rows
the engine decoded, the tail's included, whether or not it held them). `X-Viz-Pruning` is
`fragments`, `hours` (trace by ID) or `off`.

### How a query runs

The same seam as for metrics (design §2): the ledger first, at one version for every table a
query needs; then files through the leaf pool (at most six reads per leaf call, `fetchFiles`) and
the shards' tails in parallel, strictly after the plan and above its watermarks
(`readTails`: a `stale_watermark` or a newer stream sends the query back to the ledger, three
times per shard at most, then 503; never an empty or partial tail). One place evaluates.

- **Logs.** The engine's `lqPlan` gives each selector's matchers and half-open range; one
  `plan(logs, hull)`; per file the row groups some selector reads, from the fragment's stream
  list (labels matched as LogQL matches them) and times (`lqFilePlan`: byte ranges with the
  footer, or the whole object when they would cover half of it); the engine drops, before it
  holds them, rows of streams no selector matches and rows outside every selector's range (both
  are parts of the row key, so de-duplication is unchanged). The per-file token filter
  (`contracts/LOGS.md` §6, D65: compaction writes it inside each logs file it merges) is not read
  here: it would skip row groups for line filters (`|= "x"`), which this read path does not
  push down yet. Not read on purpose for now; it is the next pruning step for logs, not a gap
  in correctness.
- **Search, and metrics that are not span-local** ("Completeness"). The bound is the window
  widened by `traceMarginMs` on each side. `plan(trace_index, bound)`; the row groups whose
  fragments overlap the bound; with the tail, the engine merges per trace every fragment and
  tail span inside the bound, finds the traces whose merged extent overlaps the window, and gives
  the hull of their extents cut to the bound and the ranges their pieces cover (`tqExtent`, in
  passes that hold the window's traces and the ids after it: R2-M3a); `plan(spans, hull)`, which
  must be at the same ledger version (else the query starts again); the span row groups whose
  starts overlap one of the ranges (R2-M3b); the engine call with the bound, which drops every
  span that starts outside it before de-duplication. A trace's summary (root, duration, per-service counts) is computed
  from its spans, as the engine's in-memory source computes it (`trace_index` counts are upper
  bounds, a span retried into two units counted twice; they are used only to plan).
- **Span-local metrics** (`{…} | rate() by (…)` without structural operators or trace-level
  intrinsics): `plan(spans, window)` only, and the engine keeps the spans that start in the
  window, cut BEFORE de-duplication (their window is their bound: review of D72, m-2; before, a
  later copy outside the window hid an earlier one inside it, so skipping a batch could change
  the answer).
- **Trace by ID.** `plan(trace_index, bound)`: all time without `start`/`end`, the hint widened
  by the margin with them; only the row groups whose `[min_tid, max_tid]` holds the id (from the
  fragment, before any read); the trace's fragments (and its tail spans) inside the bound give
  its extent, its `spans` hours and its ranges; `plan(spans, extent)` and of those files only the
  ones whose hour the fragments name (a flush writes one `spans` file per hour, so a file's hour
  is that of its `minTs`), their row groups by the ranges; no row check before the fetch (other
  traces' rows are read and passed over, never held: R2-M4a), the bytes are; the engine call with
  the bound, holding and counting only the trace's spans.
- **Tags and tag values**: `plan(spans, window)`, the spans that start in the window, cut before
  de-duplication (as span-local metrics).

### The plan of a trace or log query (D110, 2026-12-24)

`/api/v1/plan` with `lang=traceql` or `lang=logql` (the parameter `query`; `start`, `end`, `step`, or `time` for a LogQL
metric query at one time; times as Loki's API reads them; GET and POST) answers `SignalPlan` (`contracts/engine.ts`): what
the query returns (`traces`, `lines` or `numbers`), the files and bytes it would read, how many rows it is sure to hold, at
most would hold and may hold, and the refusal its limits would give. `signalPlan` (`src/signals.ts`) uses the engine's parser, the
file plans and the checks before fetching that the query itself uses, under the limits of the query's own signal (D85), and
stops there: one ledger call for each table (two for a search, asked again while the ledger changes between them), no
shard, no leaf and no R2 object.

- A log query, and a TraceQL metrics query that is span-local: the numbers are the query's own (without the tail), and the
  refusal is word for word the one it gets.
- A search, and metrics that need whole traces (`partial: true`): which span files they read depends on the traces they
  find. The numbers cover the trace index around the range (the margin included) and the span files of the range; what the
  traces have outside the range comes on top, so `rowsAtMost` is null. A refusal here is certain to be met; the query may
  meet the same limit earlier, in the unflushed spans, and then says it in the engine's words.
- No refusal is not a promise: the tail, the bytes the rows take decoded and a partial plan's other spans are known only
  when they are read.
- A query that does not parse is 400 with the place, as for the query. A signal the deployment does not answer
  (`QUERY_SIGNALS`) is 422 `unsupported`, and another `lang` 400.

Verified by `test/sigplan.test.ts` (29 tests; mutants 137 to 147): every query of two fixture tenants is planned and then run, and the files,
bytes and rows compared with the run's cost headers; every limit is lowered until the query is refused and the two refusals
compared. The whole suite with it on 2027-01-01, `main` as of #75: 275 of 275 in 28 files; `tsc` reports the two bench fixtures that are not
committed and nothing else.

### Which shard holds which signal

A plan's watermarks name every stream the ledger has registered, metric, span and log alike
(D57 registers the derived pools' streams too). A metric tail read sent to a span shard fails:
the shard's filter throws on a batch that is not signal 1 (shard/src/tail.ts), and a shard of
the previous release would hand span bytes to the metrics engine. **Before this change every
metrics query of a tenant with a span or log stream registered would have failed.** Now:

- every read asks only its signal's shards, by name (`src/shards.ts` `signalOfShard`:
  `…/traces/{slot}` spans, `…/logs/{slot}` log records, anything else metrics; the tenant's
  current metric slots are always metrics);
- **every batch a tail read returns is checked by its header**: a batch of another signal refuses
  the query with a retryable 503 naming the shard (`WrongSignal`), it is never read as the wrong
  signal and never dropped;
- span and log tails are read with paging and the signal only (no time or series fields: those
  select metric rows), under what the files leave of `maxFetchBytes`, **one budget over the
  signal's shards** (`readTails`, the same reads as for metrics since the review of D54 was
  ported here: before, each shard's read had the whole budget, so a tenant's S span or log shards
  could be held at S times it before the sum was checked). A read that stops at its share goes on
  in a second round from the page that stopped, with the signal's filter (its cursor is bound to
  that filter); every page is checked against the query's deadline, and a page that does not
  advance the read is refused (503). **Unlike a metrics read, a span or log read that does not
  fit learns no end from the shard** (no `describe` call, review M-1): the end is fixed only for
  the parts that read a rest, and a span or log tail is never handed to parts; it is refused at
  once (422, `max_fetch_bytes`);

- **the shard's own signal filter** (`TailFilter.signals`, D63, added to `shard/src/tail.ts` by the
  write side's engineer on 2026-11-19, while this was built) is sent with every read: `signals: [1]` for
  metrics, `[2]` or `[3]` for spans and logs (`src/shards.ts` `shardSignalFilter`; a test runs
  every endpoint without it, as before it existed). A shard of an earlier release ignores the
  field, which is why the name rule and the header check stay.

### Caps

Checked before anything is fetched, from the ledger's sizes and the fragments' row counts:
`maxFiles` (both rounds of a trace query together), `maxFetchBytes` (files; then files plus the
tail, as for metrics), and **`maxSpans` (18,000) / `maxLogRows` (30,000)** on the rows of the row
groups a query reads (for a search or whole-trace metrics query, its `spans` rows only: a
fragment is not a span, and the engine holds what it finds in `trace_index` under the byte
budget, 64 bytes an id; trace by ID: no rows, only files and bytes, since a row group holds
other traces' spans the engine never holds, R2-M4a). The engine checks the row caps again on the
rows it HOLDS, the tail's included (`max_spans`, `max_rows`: 422 naming the limit); a span outside
the query's bound (a span-local call's bound is its window), a span of another trace than trace
by ID's, or a log row no selector reads, is read and passed over and counts nothing (ABI 7 and 8;
before, every row decoded counted). **What bounds memory is `maxDecodedBytes` (32 MiB)**, charged
by the engine before each thing is made ("Memory"), for every call, the label calls included.
TraceQL: `maxTraceSeries` (10,000), `maxTracePoints` (11,000 per series); LogQL: `maxSeries`,
`maxSteps`; a metric query's series, buckets and points must also fit what the byte budget leaves.
Every refusal says what was being held and what would make the query fit (R2-m5). The isolate's byte budget applies as for metrics. A query over
a cap is refused (422); split execution is not built for traces and logs, so one isolate is the
bound (D62).

### Memory (review M-2)

**The finding** (reproduced here before the change, Node 22, the review's scripts with the
committed module `bfcda39f…`): the caps bounded rows and compressed bytes. A resource repeated on
every span, or a long line, costs almost nothing in a file (dictionary pages, snappy) and was
copied per row by the engine. 1,000 spans with a 180 KB resource (0.18 MiB of files) took
**176.1 MiB** of WASM memory, 2,000 took **348.9 MiB**, and 400 log lines of 200 KB (3.77 MiB of
files) **158.5 MiB** and a 19.1 MiB answer, all answered 200.

**The change** (`engine/wasm-query` ABI 7, `src/sigfiles.rs` `Mem` and `Resources`; D62):

- The engine counts the bytes each span or log call holds and refuses past the tenant's
  `maxDecodedBytes` (32 MiB): 422 `max_decoded_bytes`, an `execution` error naming the limit.
  A span is charged 512 bytes plus every string it keeps, with 56 bytes per attribute; a log row
  192 bytes plus its line and its metadata twice (as stored, and as LogQL sees it); a stream's
  labels once per file or batch; a metric series 48 bytes a point; an answer four times its
  length (the text and the result buffer in WASM, and the JavaScript string). The charges were
  set so that they are at or above what the measured memory grows by (below).
- A span's resource is held once per distinct resource of the call, from files and tail alike
  (`Resources`), and in the engine's form once more (`viz_traceql::Span.resource` is now a
  shared `Resource`), each charged once.
- Spans outside the query's bound and log rows no selector reads are dropped before they are
  held, and count against nothing (also "The tail").

**Measured after** (here; Node 22 through the binding, the review's scripts against this
module, and workerd through the whole Worker, `test/memory.test.ts`; load average 7 to 10):

| Input | Before | After (Node) | After (Worker) |
|---|---|---|---|
| 1,000 spans, 180 KB resource | 200, 176.1 MiB | 200, **4.8 MiB** | |
| 2,000 spans, 180 KB resource | 200, 348.9 MiB | 200, **6.0 MiB** | 200, **6.0 MiB** |
| 600 spans, each its own 60 KB attribute | (not run) | | 422 `max_decoded_bytes`, **39.4 MiB** (1.8 MB of files fetched) |
| 400 log lines of 200 KB | 200, 158.5 MiB + 19.1 MiB answer | 422, **38.7 MiB** | 422, **41.5 MiB** |
| 40 of those lines, `limit` 10 | | | 200, **17.8 MiB** |

~~So the isolate holds at most the budget plus what was fetched plus the engine's few MiB.~~ **That
claim was false** (re-review R2-M2, reproduced): the budget did not cover the label calls, nor
what an evaluation derives from its rows (a histogram's series, one series per quantile, tag-value
sets, LogQL label sets from `regexp` and `label_format`), nor answers until they were written, and
a few hundred rows grew WASM memory to 0.1 to 0.9 GB before the refusal. **What holds since ABI 8**
(below, "After the re-review"): every one of those is charged before it is made, so a call's peak
WASM memory is the budget, plus what it was handed (the files and the tail, once, and one file's
copy while it is opened), plus a constant measured under 12 MiB (the Parquet reader's pages, one
row or value before it is charged, the module). A query that does not fit is refused, never
answered from part of its rows.

**The caps, re-derived** (`src/config.ts`; the resource shape is TRAINING KNOWLEDGE of
auto-instrumented services on Kubernetes, not measured from a tenant): a generator of spans with
a resource of 37 attributes (about 3 KiB: service, SDK, process command line, host, container,
Kubernetes and cloud keys; 50 distinct, 10 services of 5 pods) and 12 to 14 span attributes
(HTTP, client, user agent, a SQL statement on a third), and of log lines of 150 to 400 bytes with
two metadata keys in 50 streams (`mem-signals.mjs` in this work's scratch area; one engine
instance per run, so the memory is that call's peak):

| Rows | Engine ms | Peak WASM, no budget | Charged |
|---|---:|---:|---:|
| 10,000 spans | 384 | 20.3 MiB | |
| 20,000 spans | 757 | 34.3 MiB | 34 MiB |
| 40,000 spans | 1,790 | 66.3 MiB | 67.5 MiB |
| 20,000 log rows | 448 | 29.3 MiB | |
| 60,000 log rows | 902 | 54.4 MiB | 48.5 MiB |

A realistic span grows memory by 1.64 KiB and is charged 1.72 KiB; a log row grows it by
0.64 KiB and is charged 0.83 KiB. 32 MiB holds about 19,000 such spans: `maxSpans` is
18,000 (was 40,000), so a realistic query meets the cheap refusal before anything is fetched;
`maxLogRows` is 30,000 (was 60,000), which leaves 8 MiB for an answer of 5,000 lines. The budget
is 32 MiB because the worst query then holds, in WASM, its inputs (`maxFetchBytes`, 16 MiB, and
one file's copy while it is opened) plus the budget plus about 5 MiB, and in the JavaScript heap
the fetched bytes and the answer: about 100 MiB with the module, against an isolate of 128 MB
(modelled; the trial of "What remains" measures it). Memory per span is mostly its own
attributes, kept whole: projection by the plan's columns would cut it, and is not built.

#### After the re-review (R2-M2, R2-m3; 2026-11-19, ABI 8)

The caps above were derived on search alone (R2-m3). Every call type at the caps, the same
realistic generator, the final module (`f29e583a…`): `qe/r3/mem-calls.mjs` in this work's scratch
area, Node 22 through the binding, one fresh engine instance per call; "charged" is the smallest
budget that answers (bisection to 1 %), "peak" the WASM memory answering under no limit. Measured
here, load average 3 to 6 (engine times are indicative only).

| Rows | Call | Engine ms | Handed in | Peak WASM | Charged |
|---|---|---:|---:|---:|---:|
| 18,000 spans | search `{ }` | 1,061 | 1.06 MiB | 32.7 MiB | 30.6 MiB |
| | search `{ status = error }` | 705 | | 32.7 | 30.6 |
| | `rate() by (resource.service.name)`, 1 h at 60 s | 627 | | 32.7 | 30.6 |
| | `histogram_over_time(duration) by (resource.service.name)`, 1 h at 60 s | 644 | | 32.7 | 30.6 |
| | `quantile_over_time(duration, .5, .9, .99) by (name)`, 1 h at 15 s | 650 | | 32.7 | **35.8** (refused at 32) |
| | trace by ID (12 spans) | 265 | | 7.3 | 0.3 |
| | tags v2 | 675 | | 36.4 | 34.8 |
| | tag values `span.url.path` | 701 | | 36.4 | 35.1 |
| | extent, 1 h window | 27 | 0.03 MiB | 1.8 | 0.1 |
| 30,000 log rows | `{namespace="shop-prod"}`, limit 100 | 290 | 1.2 MiB | 28.1 | 25.6 |
| | `… \| logfmt \| status="500"`, limit 1000 | 251 | | 28.1 | 28.3 |
| | `/series`, `/label/pod/values` | 14–26 | | 3.1 | 0.1 |

What the table changed: tags and tag values held 2.5 KiB a span against 1.7 charged (46.6 MiB
peak at 18,000 spans before; now the records are collected in place, 36.4 MiB, and each is
charged 256 bytes more); a log query over rows whose structured metadata differs per line (a
trace id) kept a label set per line to the end, uncounted (36.1 MiB peak, 46.3 MiB charged once
counted; now let go when the `limit` cuts their entries: 28.1 and 25.6). Every peak is within the
budget plus what was handed in plus 3.3 MiB. The two LogQL metric queries of the generator were
refused by `maxSeries` (10,000) then, a series per line, and are not in the table; a sum over lines
has a series a group now (D115, `test/logcharts.test.ts`). Natively, the
review's cases each peak within the budget plus 8 MiB beyond their request
(`engine/wasm-query/README.md`, "ABI 8").

### Completeness (review M-1)

**The finding** (reproduced here before the change, `search-hull.mjs`): a search read the
`trace_index` files of the window only, so the late child of trace `a` (root 09:00 to 09:05 in
one flush unit, child 11:00 in a later one; window 08:55 to 09:10) was never read: `durationMs`
300,000 where the engine over every span says 7,260,000, `{ trace:duration > 1h }` empty, and
`{ name = "root" } >> { name = "late-child" }` empty (the review's `span.name` queries match an
attribute called `name`, so they were empty either way).

**What Tempo guarantees** (its public documentation, read 2026-11-19; no Tempo source was read,
`engine/traceql/CLEANROOM.md`): trace by ID with `start` and `end` "includes traces for the
specified time range only … this can result in trace not being found or partial results"; for
search the API documentation makes no completeness statement (it "takes the first N results"
and "even identical searches differs due to things like machine load"), and the TraceQL
documentation defines `trace:duration` as "max(end) - min(start) time of the spans in the trace".

**The change** (D62): a margin, `traceMarginMs` (2 h by default, a tenant limit). A search, a
whole-trace metrics query and trace by ID with a hint read `trace_index` over the window widened
by the margin (the bound); the engine merges every fragment and tail span inside the bound per
trace, finds the traces whose merged extent overlaps the window and gives their hull cut to the
bound; the spans of the hull are read; and the engine drops every span that starts outside the
bound before de-duplication. Every trace the answer names is then evaluated over exactly its
spans that start inside the bound: all of them when it lies within the margin of the window,
wherever they were flushed, whether they are still in a tail, and with pruning on or off. A
trace longer than the margin is answered from its part inside the bound, the same part every
time. Trace by ID without a hint is bounded by all time. Why one round over the bound and not a
second round by trace id (the review's other option), and what it costs: D62. In short: a flush
unit's `trace_index` file is one row group whose random ids span the id space, so a second
round by id would read the same files; the margin costs `trace_index` over the window and twice
the margin, about 5 % of the span bytes per hour (measured here on the benchmark data: 180,576 of
3,569,847 bytes), so about a fifth of an hour's span bytes for a one-hour search at 2 h, and one
more file per flush unit (modelled: 24 S more R2 reads for S span shards over four hours,
uncompacted; not measured on Cloudflare).

**After** (the review's script mirrored on the new planner, `search-hull-after.mjs`): all six
queries, the review's four and the two with the `name` intrinsic, equal the engine over every
span with the 2-hour margin; with a 1-hour margin the four that depend on the child 1 h 50 min
after the window differ, as the bound says. In workerd, `test/completeness.test.ts` (below).

**The margin's cost (re-review R2-M3, 2026-11-19).** Two costs the first fix did not state, both
reproduced and fixed (D62 2., "Why" and "Cost of it"):
- *Every trace of the bound was held* (an extent of 192 bytes plus 32 an hour each), so a one-minute
  search was refused at about 10 traces a second whatever its window. `tqExtent` now reads the
  pieces' id and time columns in passes and holds only the window's traces and, while it looks
  for traces that straddle the window, the ids of those with a piece after it (64 bytes each).
  Measured (`qe/r3/extent-ceiling.mjs`, single-span traces, a one-minute window two hours before
  the data's end): 12, 24, 48 and 72 traces/s answer at 7.4, 12.8, 23.3 and 42.6 MiB of WASM
  (5.7 MiB of `trace_index` handed in at 72) and 0.5 to 1.6 s; the same window at the data's end
  holds no margin ids (2.4 to 5.5 MiB, 0.1 to 0.5 s). The charge reaches the budget at about 72
  traces/s (modelled beyond the 72 measured).
- *One long trace stretched the span read to the hull.* `tqExtent` now also returns the ranges its
  found traces' pieces cover, and `spans` row groups are chosen by them: a long trace costs the
  span files over its far pieces' minutes (one unit per span shard), not every unit between.
  The review's case: 39,002 rows in 15 files, refused, against 9,002 rows in 5 files, answered.
- *Refusals.* A search whose window's own files fit `maxSpans` but whose found traces' far pieces
  do not is refused with a text that says the margin is what does not fit (a shorter window helps
  only if it leaves those traces out; a smaller `traceMarginMs` reads less around them); the extent
  call's refusal while it holds the ids after the window says that a shorter window does not help
  and a window ending nearer now does.
The default margin stays 2 hours (D62 "Why" (g)). Completeness is unchanged: every answer of
`test/completeness.test.ts` and `search-hull2.mjs` is the same, pruning on and off.

### The tail (review m-3; D72)

Since D72 (2026-11-19) a span or log read sends the shards the range its engine call selects rows
in, each end floored to the millisecond (`readSignalTail`, the change `shard/README.md` "Needed
changes elsewhere" asked for, taken in here): a trace query its bound (the window widened by the
margin, never the window alone: a found trace's tail spans in the margin must come back), a
span-local call (tags, tag values, span-local metrics) its window, a log query its selectors'
hull, a label call its range. The shard skips span and log batches whose recorded time bounds lie
outside it and returns every other batch whole (`contracts/BATCH.md`, "Tail reads of spans and log
records by time"); a shard of the release before ignores the range and returns them all. Either
way the engine selects the same rows:
- trace queries drop spans outside their bound before de-duplication (D62);
- span-local calls drop spans outside their window before de-duplication (review of D72, m-2; before
  this change they de-duplicated first, so a later copy of a span outside the window hid an earlier
  one inside it only when its batch was read: tags `[]` from a shard of the release before against
  `["first.copy", "service.name"]` from the new one; `test/review-r2.test.ts` › m-2);
- an empty range reads no tail (review of D72, m-3: a Loki `query_range` with `start == end` gave
  `minTs > maxTs`, which the shard refuses `invalid`, and the query was 503 on every retry;
  `test/review-r2.test.ts` › m-3).

Tail rows outside the query cost no row of `maxSpans` or `maxLogRows` and no byte of the budget
(`test/signals.test.ts`, "the ones outside the query do not"; a search days before the data now
takes no tail byte at all). What is left, **a usability limit** (modelled, not measured on
Cloudflare): the tail inside a query's range counts against `maxFetchBytes` (16 MiB), so a backlog
of more than that inside one range (five hours of spans for a one-hour search, with the margin) is
refused 422 `max_fetch_bytes`. It refuses; it never answers in part. Measured by the shard's
engineer (D72, local workerd, an eight-hour tail): a one-hour span-local read 18.7 → 2.3 MB, a
search with the 2-hour margin 18.7 → 11.7 MB, logs 16.8 → 2.1 MB.

### `trace_index` counts (compaction's open item)

`trace_index` counts a span retried into two flush units twice (`compact/README.md`,
`engine/storage/README.md`; D68 kept them). **Decided: the counts are upper bounds, and the query
de-duplicates** by never answering from them: every summary is computed from the spans, which
are de-duplicated on `(trace_id, span_id)`. The counts are used only to plan, where an
over-count only makes a cap fire early. `test/completeness.test.ts` trace `g` (one span sent
into two units) answers `spanCount` 1.

### Grafana (review m-4)

Fixed from the public documentation (read 2026-11-19):
- **Loki times**: an integer of ten or fewer digits is seconds, a longer one nanoseconds. Loki's
  current API reference says "All epoch values will be interpreted as a Unix timestamp in
  nanoseconds"; its v2.8 reference (archive.grafana.com/docs/loki/v2.8.x/api/, "Timestamp
  formats") says "An integer with ten or fewer digits is interpreted as a Unix timestamp in
  seconds. More than ten digits are interpreted as a Unix timestamp in nanoseconds." The two
  differ only for the first ten seconds of 1970; the second is what a client that sends seconds
  means (before, such a client got a range in 1970).
- **Tempo's `/api/echo`**: "Returns status code 200 and body `echo` when the query frontend is up
  and ready to receive requests." It answers `echo`, behind the key like every path.

Changed on secondary evidence, labelled as such:
- **Loki errors are plain text** with the status code (they were the Prometheus envelope).
  Loki's API reference gives no error body; its troubleshooting page quotes parse errors as text
  ("parse error at line …"), community reports show a plain-text body, and Grafana's Loki client
  is reported to read a JSON `message` and else the body as text (secondary sources found by
  search; Grafana's source was not read). Plain text reads correctly either way.

Not done, TRAINING KNOWLEDGE only: Grafana's Tempo data source may call `/api/echo` on "Save &
test" and `/api/status/buildinfo` to choose features; Grafana's Loki data source tests with a
labels query. viz answers neither buildinfo path for these APIs (Prometheus' answers), and
reporting a Tempo or Loki version it is not could switch on features viz does not have.

Grafana 12.3.0 was run against a stage on S17 ("What remains before the flag", 3), and Grafana 13.4.1 in the platform review
of December 2026 (`design/reviews/platform-2026-12/query.md` lists every request of its that failed).

### Measurements before the review (measured here)

Kept for comparison: these ran before the changes above (the resource copied per span, no byte
budget, the window-only plan). Local workerd through the whole Worker (`test/signals.bench.ts`): ledger, leaves reading
miniflare's R2, the shard tail, the engine. Synthetic data of `engine/wasm-query/examples/
signal_bench.rs` (the generator of `engine/storage/examples/otel_bench.rs`: ~12 spans a trace
over one hour, 6 to 8 attributes; logfmt lines of 80 to 260 bytes in 50 streams), flushed in
units of 20,000 rows, the last batch of each signal left in the tail. Three runs per call, each
on a fresh engine instance (so the memory is that call's peak); caps raised for the tenant.
**Load average 2 to 3**, 4 shared cores, 2026-11-19 08:32 UTC. Not on Cloudflare.

| Data | Call | Wall ms (median of 3) | Engine ms | Read | Rows decoded | Peak WASM |
|---|---|---:|---:|---|---:|---:|
| 20,000 spans, 50,000 log rows | trace by ID (4 ids) | 237–264 | 224–232 | 3 files, 1.8 MiB + 0.2 MiB tail | 20,000 | 21.1 MiB |
| | LogQL `sum by (service_name) (count_over_time({service_name=~".+"} \| keep service_name [5m]))`, 1 h at 60 s | 402 | 386 | 3 files, 2.7 MiB + 0.4 MiB | 50,000 | 50.6 MiB |
| | LogQL `{service_name="app-3"} \|= "level=error"`, limit 100 | 196 | 183 | 3 files, 2.7 MiB + 0.4 MiB | 50,000 (4,000 kept) | 11.4 MiB |
| | TraceQL search `{ status = error }`, 1 h | 372 | 357 | 3 files, 1.8 MiB + 0.2 MiB | 20,000 | 32.0 MiB |
| 40,000 spans, 80,000 log rows | trace by ID (4 ids) | 478–518 | 446–494 | 6 files, 3.6 MiB + 0.3 MiB | 40,000 | 36.7 MiB |
| | LogQL metric query above | 596 | 571 | 4 files, 4.4 MiB + 0.4 MiB | 80,000 | 82.8 MiB |
| | LogQL log query above | 300 | 280 | 4 files, 4.4 MiB + 0.4 MiB | 80,000 | 14.9 MiB |
| | TraceQL search above | 784 | 753 | 6 files, 3.6 MiB + 0.3 MiB | 40,000 | 62.4 MiB |

What this says: the engine dominates (the files are a few MiB and few: miniflare's reads are
cheap, Cloudflare's cost about one round trip each, AGENTS.md). **Trace by ID costs the hour, not
the trace**: a flush unit of 20,000 spans is one row group, and the record-API reader decodes
every span of it to find one trace (12 µs a span here). Memory was about 1.5 KiB per span held
and 1 KiB per log row held (every attribute and the resource copied per span), which is what set
`maxSpans` and `maxLogRows` then; the review showed that this measured synthetic rows, not what a
row can cost ("Memory"). Two changes measured on the
way: holding each log row once, its stream's labels shared (106.4 to 82.8 MiB at 80,000 rows,
800 to 571 ms), and dropping rows no selector reads before holding them (82.8 to 14.9 MiB for the
one-stream query). Not measured: larger sizes through the Worker (a fixture module over about
12 MB does not reach the test runner: one message is at most 32 MiB), and anything on Cloudflare.

### Verification

**The re-review (R2) and the review of D72's query side**, on the final code (module SHA-256
`f29e583a…`, 4,530,674 bytes, 1,446,413 gzip -9), 2026-11-26:
- `npx tsc --noEmit` clean; `npx vitest run --maxWorkers=2`: **173 of 173** in 20 files (233 s).
- `test/review-r2.test.ts` (9 tests, new): the re-review's reproductions through edge, the real
  flush, the ledger and the Worker (R2-M1, R2-M2 histogram, tag values, LogQL `label_format`,
  R2-M3b with its refusal text, R2-M4a) and D72 review m-3 and m-2. **Run on the code before this
  change** (`query/` and `engine/wasm-query/js` at `514828c`, the ABI 7 module, everything else
  linked; `qe/before/`): 7 of 8 fail, with 113.3, 512.8, 105.1 and 221.3 MiB of WASM memory and
  the 422s of R2-M3b and R2-M4a; m-3 passes there (the code before sent no range: it guards the
  D72 change, and mutant 115 shows it has teeth). The ninth, the review of D72's n-1 (`page_limit`'s
  `last`, taken in from `shard/README.md` "Needed changes elsewhere" 2: a refusal gives the exact
  size when every later batch is skipped), fails on the code before it ("at least 333712 bytes")
  and passes after.
- Updated: `signals.test.ts` (the `early` case takes no tail byte; a new test reads the tail inside
  each query's bound with the filter on, off and from a shard that ignores the range),
  `engine.test.ts` (ABI 8), `memory.test.ts` and `signals.test.ts` (refusal texts).
  `completeness.test.ts` unchanged and passing.
- `engine/wasm-query`: `cargo test -j 2 --lib`, 22 of 22; `./build.sh`; `node tools/check.mjs`, every
  check passes. `engine/traceql`: `cargo test -j 2`, api 14, props 6, limits 6, regex 1,
  conformance 1, differential 1 ignored. `engine/logql`: `cargo test -j 2`, every suite passing
  (22, 9, 1, 5, 8, 10, 1; 2 ignored as before).
- `contracts/engine.ts` changed first: `npx tsc --noEmit` clean in app, anomaly, engine/wasm, compact,
  query, publisher, ruler, stack, shard, dashboard, flush and mcp before any code changed.
- The reviewer's scripts against the final module: `qe/after-final.txt` ("The re-review" table).

**The review's findings (2026-11-19)**, run on the final code (load average 7 to 10, 4 shared
cores):

- `test/completeness.test.ts` (4 tests): the review's trace and six neighbours, each piece in a
  flush unit of its own (four units through edge and the real `Flush`, one span left in the
  tail), window 08:55 to 09:10, margin 2 h: trace `a` lasts 7,260,000 ms with 2 spans; `c`,
  found by its child, starts at its root's 07:30; `d`, no piece in the window, is found and lasts
  75 minutes; `e`'s child beyond the margin is not in the answer; `f`'s child in the tail is;
  `g`, one span sent into two units, counts 1; `{ trace:duration > 1h }` is `a`, `c`, `d`, `f`;
  a structural query across units matches. Every answer (5 searches, 2 whole-trace metrics
  queries, 7 trace-by-ID calls) is identical with pruning off; with the margin past all the data
  and pruning off ("every span") only the four answers that involve `e` differ; pruning reads
  fewer files than not. Run on the code before this change (mutants 98 to 101 restore it in
  parts), it fails.
- `test/memory.test.ts` (3 tests): the review's inputs through the Worker ("Memory"), the
  tenant's `maxDecodedBytes` reaching the engine, Loki's error as text.
- `test/sigcompat.test.ts` (4 tests): Loki's timestamps, plain-text errors for Loki and Tempo
  and the envelope for Prometheus, `/api/echo` with and without a key and with the flag off.
- `test/signals.test.ts`: the 128 cases of each of the three seeds still equal the in-memory
  answers, pruning on and off (their traces lie within the margin of their windows, so the
  in-memory answers over every batch are unchanged); the engine-cap test now runs on a tenant
  whose data is all in the tail and checks that tail rows outside the query cost nothing.
- `engine/wasm-query`: `cargo test -j 2 --lib`, 9 of 9 (`src/sigtests.rs`); `./build.sh` and
  `node tools/check.mjs`, every check passes (module SHA-256 `b3761a9c0b7e52a5…`, 4,469,834
  bytes, 1,433,476 gzip -9).
  `engine/traceql`: `cargo test -j 2`, api 14, props 6, limits 6, regex_dialect 1, conformance 1
  (skips upstream), differential 1 ignored, as before; its probe and `engine/storage/readback`
  build.
- The whole suite: `npx vitest run --maxWorkers=2` and `npx tsc --noEmit`: see "How it was
  verified" for the run on the final code.

`test/signals.test.ts` (21 tests, in workerd) against fixtures from
`tools/gen-signal-fixtures.sh`: per seed (1, 2, 3), `edge/scripts/otel-corpus.mjs` makes OTLP and
Loki push requests and decodes them with edge's own decoders into `VZB1` batches (239 to 302
spans in 45 traces with retries, clamped ends, orphans and every attribute type; 859 to 976 log
rows over 4 hours across a day boundary); `examples/signal_fixtures.rs` flushes the first 70 % of
each signal's batches in three units with the stage-1 encoders and computes 128 cases' answers
with the engines' **in-memory** sources over every batch (no Parquet, none of the read path's
code; trace by ID, tags and labels written out by hand from the decoded rows). The test appends
every batch to the tenant's shards, puts each unit's files in R2 and admits them with
`ledger.addUnit`, so the tail is what lies above the units' watermark; another tenant's data
(the next seed) shares every shard. (Until the ledger listed the tables, D63, a test-only
transform applied the two ledger lines to the test bundle; it is gone.)

`test/signals.e2e.test.ts` (2 tests) runs the same seeds' corpora end to end, as the write side's
end-to-end run does (`stack/tools/signals_readback.mjs`, `otel-corpus.mjs --requests`): the 22
or 23 OTLP traces, OTLP logs and Loki push requests, as sent, through edge (shards sealing at
256 KiB); after the first 60 % every span and log shard is sealed and flushed by the real `Flush`
entrypoint (engine/wasm, ABI 3) into the files the ledger lists (seed 1: 13 `spans`, 8
`trace_index`, 16 `logs` files; seed 3: 8, 4, 16), the rest stays tail; then all 128 cases equal
the in-memory engines' answers (1,394 and 947 file reads, 350 and 315 tail batches over the
cases), again with no signal filter sent and the shards answering unfiltered as the previous
release does (every other case), and with pruning off (every third).

- every endpoint, 128 cases a seed, both tenants: the answer equals the in-memory one (Tempo
  bodies byte for byte without their `metrics`, which count what was inspected; Loki bodies byte
  for byte, `stats` included; trace JSON, tags and labels as JSON values);
- pruning off (every file whole, every span hour, the span hull all time): the same answers, with
  files skipped when on; trace by ID reads less than half the bytes with its hours;
- tenancy: `X-Scope-OrgID`, `X-Viz-Tenant`, `tenant=` and `orgId=` naming the other tenant change
  nothing; 401 and 403;
- caps: `max_fetch_bytes`, `max_files`, `max_spans` and `max_log_rows` refused before any R2 read;
  `max_spans` and `max_rows` by the engine when only the tail takes a query over;
- signals in tails: a metrics query of a tenant whose ledger names span and log streams answers
  exactly; a span batch in a metrics read, a span batch in a log read and a log batch in a span
  read are each 503; the signal field on; shards of the previous release (unpaged);
- the seam: a shard that refuses a read sends the query back to the ledger and the next attempt
  answers exactly; one that keeps refusing is 503;
- the flag: without `QUERY_SIGNALS` every Tempo and Loki path is 404;
- the signal filter: every endpoint, and metrics queries, without `signals` (as before D63) and
  through shards answering unfiltered;
- one byte budget over a signal's shards (the review of D54, ported; seed 1 with each signal's
  tail spread over its two shards): every fourth case equals the in-memory answer; at the tail's
  size each of six endpoints answers exactly, one read going on in the second round; one byte
  under it, and at 0.45 of it, 422 with never more bytes received from the shards than the cap;
  shards of the previous release (whole answers) that fit one by one but not together, 422; a
  shard whose pages do not advance, 503 in under 10 calls. Run on the development branch's code
  before the port, the first and third fail (a search with the cap one byte under its 94,520-byte
  tail received more than the cap: each shard's read had all of it; the read asked for the same
  page until the test's valve), the second passes (it guards the new code).

Run 2026-11-19 on the final code (09:25 to 09:27 UTC, load average 5 to 7): the whole suite
**132 of 132** in 15 files (101 s); `npx tsc --noEmit` clean; `node
../engine/wasm-query/tools/check.mjs` passes (module SHA-256 `bfcda39f…`). Also in this change, at
the coordinator's request: `split.test.ts` "a data file missing from R2…" reads whole files
(`leafHooks.wholeReads`), so a byte range cached by an earlier test cannot answer for the deleted
object (it failed on PR #5's CI depending on test order); `meta.test.ts` and `fence.test.ts`, the
other tests that delete an object, use worlds whose keys nothing has read before and needed no
change. **The cause of the CI failures was elsewhere** (`[200, undefined, 1]`, the first plan
answered: main at 7f54b77, and #19 at 27f16ab, after #18). The test deleted the ledger's **first**
sample file, whichever world it got, and that file is not always one the query reads. The world's id
comes from the clock and decides which shard each sender lands in. When all four of tenant a's
senders of `http_requests_total` land in shard 1, shard 0's sample file can hold no row group the
query's ranges can touch: its fragment rules it out, the coordinator skips it (`Files-Skipped`), and
deleting it changes nothing. The answer is then 200 on the first plan, and it is the complete one
(equal to the reference). That happens for roughly one world in 40 (estimated: 6 % of ids put the
four senders in shard 1, measured over 19,850 ids, and 3 of the 8 such worlds built here had the
first file unread). The product was not wrong. #18 blamed a split answered 503 whose other parts run
on and refill the Cache API, and gave the test a world of its own; that was a wrong diagnosis (an
earlier probe of two worlds had found both files read, and the pruning went unseen). The stray parts
are real (the test "a split answered 503 leaves its other parts running…" shows them and stays), but
they did not cause these failures. The test now runs in a pinned world (`unread15`) where the
ledger's first file is not read: "a file the query does not read can go…" deletes that file and
expects the complete answer on the first plan, and the missing-file test deletes a file the query
reads (the engine's `filesNeeded`, as the coordinator decides) and expects 503 after 4 plans.
Deleting the first file again (mutant T1 below) reproduces the CI failure every time. Also added (shard/README.md, "Needed changes
elsewhere", R2 item 2): `fence.test.ts` "registration before writes (D61)": spec F6(b) (shards in
mode `logged`; flushed and logged after the plan, then the shards lose their storage: the exact
answer, `Plan-Attempts` 2) and the F6 liveness trace (never flushed, storage lost: 200 without the
rows in two attempts, then one), both against the real coordinator. Since D111 the whole suite runs its
shards in mode `logged` by the Worker's variable, as production does (`test/wrangler.jsonc`), with each
tenant's streams registered through viz-ingest's `TenantStreams` before it writes (`test/world.ts`).

**Mutants (on a scratch tree, `node tools/mutants.mjs 74 75 76 77 78 79 80`)**: 7 of 7 killed,
after two findings ("Mutation check", rows 74 to 80). With the review of D54 ported, 74 to 76
were run again (the reads around them changed), 53, 86 and 96 name the new signal tests too, and
97 is new (a span or log read going on in the second round without its signal's filter):
"Mutation check", the port's run.

### Trace and log limits from control (D85, 2026-12-05)

**Implemented.** `limits:<tenant>` may carry four fields that control's limits settings write
(control's names, not query's): `trace_query_max_spans`, `trace_query_max_bytes`,
`log_query_max_rows` and `log_query_max_bytes`. For a query of Tempo's API they cap `maxSpans` and
both `maxQueryFetchBytes` and `maxFetchBytes`; for Loki's, `maxLogRows` and `maxFetchBytes` (a log
query reads in one place; `maxQueryFetchBytes` too, unused there). Each only **lowers** what the
query would have had (the defaults, `QUERY_LIMITS`, then the record's own camelCase fields):
`forSignal` in `src/config.ts` takes the minimum. PromQL queries never see them. A value that is not
a positive safe integer refuses the query with 503 and `Retry-After: 30`, as a bad camelCase field
does. Refusals are the existing ones (422 `max_spans`, `max_rows`, `max_fetch_bytes`,
`max_query_fetch_bytes`), whose number is then the tenant's.

**Not implemented.** Raising a tenant's limits through control (D85 (e): raising stays
`QUERY_LIMITS`, or a camelCase field written by hand, which control's next PUT of the limits
section replaces); an operator-only limit a tenant cannot undo: a lower camelCase field an operator
writes by hand for one tenant is erased by that tenant's next PUT of its limits, which raises it
back to the deployment's (review m-5; this predates D85, and the fix, a record or field only the
operator writes, is a contract change of its own); a per-signal timeout; query rate or concurrency; the longest query range; a
refusal message that names the control field rather than the query limit it lowered. Control's
metric fields (`query_max_series`, `query_max_samples`, `query_timeout_seconds`,
`query_max_range_days`, `query_concurrency`) still have no reader here.

**How it was verified** (local workerd, 2 workers, a fresh `--fsModuleCachePath` per run, the
signal fixtures of `tools/gen-signal-fixtures.sh` copied from an identical earlier build, checksums
compared): `npx vitest run` 23 files, 217 tests passed (212 before, plus `test/siglimits.test.ts`'s
5); `npx tsc --noEmit` clean. The test checks the mapping per signal, that a higher value or a
lower camelCase field or `QUERY_LIMITS` wins, that another tenant's record is not applied (also
from the cache), bad values (ConfigError), and through the Worker over two tenants sharing every
shard: a search refused 422 `max_spans` and a log query 422 `max_rows`, and both refused 422 by
16 bytes before the engine holds a row, while the tenant's other signal and the other tenant are
answered 200, and an unusable value answered 503.

**Mutants** (applied to a copy of the tree outside git, `test/siglimits.test.ts` run with a fresh module cache; 6 mutants, all killed):

| Mutant | Caught by |
|---|---|
| Q1: signal limits raise as well as lower | 1 failed; first: `test/siglimits.test.ts` "never raise a limit: above the deployment's (or the record's own field), the lower one holds" |
| Q2: signal not passed by the API | 1 failed; first: `test/siglimits.test.ts` "a tenant at its trace and log limits is refused 422 naming the limit; the other tenant on the same shards, and its own other signal, are answered" |
| Q3: unusable value ignored | 2 failed; first: `test/siglimits.test.ts` "a value that is not a positive integer is refused, never guessed" |
| Q4: trace fields applied to logs | 1 failed; first: `test/siglimits.test.ts` "lower the limits of their own signal only" |
| Q5: trace bytes cap only in waves | 2 failed; first: `test/siglimits.test.ts` "lower the limits of their own signal only" |
| Q6: limits cache shared by tenants | 3 failed; first: `test/siglimits.test.ts` "never raise a limit: above the deployment's (or the record's own field), the lower one holds" |

## Not implemented

- **Traces and logs, what is left** ("Traces and logs"; D62): the flag itself ("What remains
  before the flag": the re-review's narrow re-check, a Cloudflare trial, a Grafana run); split
  execution (a query over `maxSpans`, `maxLogRows`, `maxDecodedBytes`, `maxFetchBytes` or
  `maxFiles` is refused, never split or answered in part); traces longer than `traceMarginMs`
  answered whole (they are answered from their part inside the margin); the logs token filter
  (written by compaction, not read here); `/api/status/buildinfo` for Tempo and
  `/loki/api/v1/status/buildinfo` (not documented as needed by Grafana; training knowledge says
  Grafana's Tempo source may read the first); partial results with a cursor; newest-first day
  waves for trace by ID without a time hint (every day is planned at once, under the caps:
  D62 "Cost of it" states where that refuses, R2-M4(b)); expiring `trace_index` by the day of its
  fragments' last end (R2-m1; retention is the janitor's); page reads inside a unit (trace by ID decodes a row group its bloom filter may hold the id in,
  whole, holding only the trace's spans; D81 built the filters); **the span round of a search in
  waves** (D81 "What is not built" (e): `trace_index` is read in waves, the span files of the found
  traces' pieces still at once, under `maxFetchBytes`; S17 refused short searches at volume there);
  coalescing a file's bloom filters into one read (one range each now);
  projection by the TraceQL plan's columns (the tag calls hold whole records for their keys or
  values); an exact count of what LogQL's vector operations hold (they run on viz-promql and are
  charged by an estimate, D62 1.); tag-based search (`tags`, `minDuration`,
  `maxDuration`), Tempo's `q` and span pruning on trace by ID, protobuf for any path but trace by ID,
  exemplars, Loki's `interval`, live tail, volume, patterns and the index stats endpoints; the
  plan-only endpoint for these queries; cost headers specific to them beyond `X-Viz-Scan-Rows`
  and `X-Viz-Rows-Decoded`. The trace-by-ID protobuf is read back by edge's OTLP decoder in the tests
  (viz's own code, so not an independent reader); the independent checks are the D81 review's
  (`opentelemetry-proto`'s Python classes decoded 49 of 49 bodies equal to the JSON,
  `design/reviews/d81-signals-read.md`) and Grafana 12.3 rendering it on S17. S17 ran D81 on Cloudflare (above).

- **Split execution, what is left.** Queries that do not decompose (`quantile` or
  `absent` over raw series, binary operators between vectors below an aggregation,
  aggregations inside subqueries, a selector outside every aggregation) still run in one
  place and are bounded by one isolate. Partials travel in the engine's binary form, not
  Arrow IPC. Readers read every series file of under 100,000 series of a metric whole (one row
  group), so every part reads them ("Needed changes", 2); larger files are read by id range
  (ABI 5). A tail that fits the coordinator is cut by part there;
  the shards cut it by key only when it does not fit, and only for split keys that are the
  `series_id` (not for `without` labels series commonly carry, such as `__name__` or a
  `label_replace` target, nor when a series carries `__type__`/`__unit__`: refused).
  Leaf partials are not cached. Evaluation
  in time slices (which would split queries that do not decompose by series) is not built.
- **Range reads by row group** (the seam is described above).
- **Result caching, and caching leaf partials** (design §6.3). Only immutable files are
  cached.
- **A Container fallback** for plans that do not fit an isolate (split execution covers
  the ones that decompose).
- **Label-matcher access policies, OAuth and OIDC** (design §9): keys with the `read`
  scope see their whole tenant.
- **Revocation.** A deleted or disabled key keeps working for up to 50 s after KV has the change (edge's key
  cache and KV's own), a changed limits record for 30 s, a changed pool map for 30 s.
- **A real time limit on the engine.** The engine has no clock; the deadline is checked
  between phases and a timer races the I/O. A query inside the engine runs to its end,
  bounded by the sample, step-point and scan limits.
- **Prometheus features**: the `lookback_delta`, `stats` and `cost` parameters
  (and `max_series`, `max_samples_read`, `max_query_duration`), which are ignored,
  warnings and infos other than `limit`'s, exemplars, `/api/v1/metadata` content, `/targets`, `/rules`,
  `/alerts`, `/query_exemplars`, remote read, `DELETE` on series, native histograms.
  Everything `engine/promql/README.md` lists as not implemented returns `unsupported`
  (422) or `bad_data`, from `/api/v1/plan` too, so a monitor with such an expression is refused when it
  is saved.
- **Label endpoints, what is left.** Over leaves (since 2026-11-19, above) every part reads
  every series file of under 100,000 series whole (one row group), so `L` parts read the
  files `L` times (from the Cache API after the first); the listing is not cut by `limit` in
  the engine (the whole part is listed, then the first `limit` kept); a call over all time
  reads every series file of the tenant (no default window, as in Prometheus).
- **Statistics for the label endpoints**: `X-Viz-Samples-Loaded` and `-Series-Loaded`
  are 0 for them (they load no samples; the series listed are not reported).
- **Asked for by the app** (`app/README.md`, "Needed changes in query/"), not done here:
  `unsupported` messages that are noun phrases, not sentences; a top-level subquery in a range query is 422
  `execution` where Prometheus answers 400 `bad_data`; label endpoints with no default window
  (all time, as Prometheus; a default would be a decision); `/api/v1/metadata` is always `{}`
  (above). Done: a parse error says where it is (`1:8: parse error: unexpected identifier "job" in
  grouping opts, expected "("`), exactly 11,000 steps are answered, a timeout names its length and
  whose limit it is (`query timed out after 30 s (the tenant’s limit, timeoutMs)`), and answers vary
  on `Accept-Encoding` as well as `Origin` (the runtime compresses them).
- **Metric metadata** (type, unit, help; asked for by the MCP server): `/api/v1/metadata`
  answers `{}` because nothing stores it; the write path drops Remote Write metadata and
  OTLP descriptions. It needs a place to live first ("Needed changes", 9); the endpoint is
  then a lookup.
- **High cardinality, what is left** (CARDINALITY.md): a streaming merge for the cardinality
  report (item 4: not started in this work); sketches; series files of under 100,000 series of
  a metric are one row group, so every split part and every part of a label call reads them
  whole.
- **The tail, what is left** (D48, D54): the cardinality report reads the whole tail (paged, no
  filter: its counts depend on each batch's whole spans); regular-expression and `!=`
  matchers are not sent to the shards (exact values only); a tail read costs each shard a
  scan of its whole tail per call, and a split that reads the rest scans it once per part, up
  to `1 + maxTailReadParts` scans of a shard per query (`shard/` would need per-batch metadata
  to skip batches, and even that cannot skip by key range: every batch spans the key space);
  **what those scans do to a shard's append latency on Cloudflare is not measured** (the
  experiment: appends at a steady rate to one staged shard while split queries over a 20 to 50
  MiB tail run at 8 and 16 parts; review M-3); the end a part reads to is not passed to the shard
  (a `v` 2 filter field), so a part's shard still scans past it up to one page; the series a tail
  holds are estimated from the pages read (a lower bound); a split sized too small is split again
  only once.
- **The review of D54, D56 and D59, what is left** (`design/reviews/d54-d56-d59.md`,
  "Dispositions"): **m-6**: `maxMetadataSeries` refuses `/labels`, label values and `/series`
  before `limit` shortens them (Prometheus never refuses these for size and cuts at `limit`); a
  call with `limit=10` over 200,000 series is still 422 (D56 alternative (e): the engine would
  have to stop listing at `limit`, and `/series` needs a merge by label set first). **n-1**
  (also on `main`): `/labels` and label values accept a `match[]` whose matchers all match the
  empty string; Prometheus answers `bad_data`. **n-3**: `contracts/TABLES.md` says
  `metric_series` files are read "by name" only; D59 reads them by `series_id` range (a contract
  text change, for `contracts/` first). The cardinality report's parts read every series file
  whole and its `maxQueryFetchBytes` counts one copy (the label calls now count every part's,
  m-5; the report was left as it was, since counting `L` copies would refuse reports that answer
  today).
- **Production wiring.** `wrangler.jsonc` binds `SHARD` and `LEDGER` by `script_name` to
  Workers that are themselves still combined scripts. Not deployed to production. It did run
  on Cloudflare in two staged trials, `viz-trial-query` (2026-11-18) and `viz-trial2-query`
  (2026-11-19), deployed by `deploy/deploy.sh --stage` with its bindings to the other staged
  Workers and deleted afterwards; latencies and the cutover are in `deploy/README.md` ("Trial on
  Cloudflare", "Trial 2"). Neither trial ran the series-level pruning of 2026-11-19, and neither
  measured high cardinality. `wrangler deploy --dry-run`
  bundles (run with the Cloudflare credentials removed from its environment): 2,625.57 KiB
  to upload, 824.96 KiB gzip, of which 49 KB is JavaScript and the rest the WASM module.
- **Warm leaves.** Nothing keeps the pool warm; first use of a leaf costs a few hundred
  milliseconds on Cloudflare (spike S1).
- **Pinning near the bucket.** `placement: smart` is set in `wrangler.jsonc`; untested.
- **Metrics about itself** (query counts, latencies, refusals).
- Anything that depends on `contracts/LEDGER-LOG.md` (planned; the ledger's business).

## How it was verified

All measured here, locally (Linux x86-64, 4 cores shared with other builds, Node 22.23,
workerd through `@cloudflare/vitest-plugin` 1.8), on 2026-11-18 and 19. Nothing in this
section ran on Cloudflare (the Worker itself did, in two staged trials: `deploy/README.md`).

**Every answer held against `/openapi.json` (D124, 2027-01-01):** `test/world.ts` passes what each test gets through `docs/test/document.mjs`: a status, a media
type, a field or an accepted parameter that the document does not have fails the test. The suite, 245 of 245 in 27 files, with `main` at 2fc093e6. New: every path of the list answers each method as the document
says, and a POST takes its parameters from the body (`routes.test.ts`). Four mutants of the document, all named `D124`, on a copy whose unmutated files had passed: 4 of 4
killed. On a stage the same day, QRY-43 does the same with data of its own.

**Bodies up to their limit, and the two headers (2026-12-24, again 2026-12-31 after merging `main`):** the suite, 222 of 222 in 24
files. New: a form body that does not end is refused at the limit and let go (`params.test.ts`), and every route, its errors, a
preflight and `/healthz` say `no-store` and `nosniff` (`http.test.ts`); three of these tests fail on the source before. Mutants, on a copy:
`readCapped` comparing only at the end, and the headers left out: both killed. Not run on Cloudflare.

**The review of D138 (`design/reviews/d138-many-series.md`: approve with changes, no blocker, no major), 2026-12-31.** What became of each finding:

| Finding | Became |
|---|---|
| BQ-1: a query sent back to the ledger counted its own hold against itself | fixed: the hold is let go before the series files are reserved again; the review's test is in `pruning.test.ts` |
| BQ-2: a plan refused a range vector by a bound that staleness markers are in | fixed: a warning, "up to N points"; a test with markers in `engine/query/tests/staleness.rs` |
| BQ-3: every series of a test's segment had the same times | fixed: each has its own; the mutant that drops the times passed over is in `tools/mutants.py` and killed |
| BQ-4: four texts said more than is so | corrected here, in `DESIGN.md`, on the docs page and in `mcp/`; `validate_query` now passes a plan's warnings on (`may-pass-limit`) |
| BQ-5: a part's size by the bytes of its label sets, and a bound on them | both built: "What a part holds" above |
| BQ-6: a test's name | "reserves nothing": what is held for the files is let go, and that is what the test counts |
| BQ-7: "inside braces" missing from a parse error | back, as Prometheus says it |

Its second look (approve with changes, nothing above minor):

| Finding | Became |
|---|---|
| SL-1: with a tail that does not fit the coordinator, a split of eight or more parts was not cut again | the first split is sized by the label sets read of the tail, up to `maxTailReadParts`; past that the refusal names both limits and says to ask again once the tail is flushed |
| SL-2: ordinary series meet the bound below `maxQuerySeries` | said here, beside the limit and on the docs page |
| SL-3: four mutants that no test caught | the review's two tests and two more are in `pruning.test.ts`; the mutants are in `tools/mutants.mjs`, all killed |
| SL-4: the reads of refused runs were in no figure | they are now |
| `limitsChecked` did not list `max_label_bytes` | it does where the plan compares it |

With `main` (05659f62) merged: `npx vitest run --maxWorkers 2`: **239 of 239** in 25 files; `npx tsc --noEmit` names only the two
git-ignored fixtures of a benchmark. The twelve mutants of `tools/mutants.mjs` named D138 that came with it and with the review, on a scratch copy: 12 of 12 killed.

*On Cloudflare* (a stage of this branch with D112's, 2026-12-31, 20:10 to 20:18 UTC; one metric with 123,000 series of 23 labels, about 680 bytes a series, one sample each, 15 MiB of files;
each question put eight times from outside, so the times are with the way there):

| Question | The front held, MiB | A leaf, at most | Parts, leaf calls | Time, s |
|---|---:|---:|---|---|
| `count` or `sum by (le)` of all, by name and one more matcher; one step or nine | 63 | 53 | 32, 33 to 35 | 5.5 to 9.9 |
| `count` of all, by name alone | 2 | 52 | 8, refused, then 32; 40 or 41 | 6.1 to 10.5 |
| `sum by (job)` of every fifteenth series | 52 | - | in one place | 1.8 to 2.6 |
| one series | 44 | - | in one place | 1.3 to 2.4 |
| the plan of the first | - | - | 1 | 1.3 to 2.0 |

A query by name alone over this many series is run twice each time: the ledger knows how many series a file has, not how many bytes their label sets take, so the first split is by series,
and is refused.

**The repairs of D115's review (2027-01-01):** `npx vitest run --maxWorkers 2`: **243 of 243** in 26 files, with the module rebuilt (ABI 13)
and the signal fixtures made again (edge keeps the name of a log record's library, so older ones differ). `limits.test.ts` has the
length of a LogQL and a TraceQL text.

**What a plan says, and queries over many series (D138, 2026-12-31):** `npx vitest run --maxWorkers 2`: **231 of 231** in 25 files, with
the module rebuilt; `npx tsc --noEmit` names only two git-ignored fixtures of a benchmark. `plan.test.ts` sets each limit at and one under what the query
needs and compares the plan's refusal with the query's own; `pruning.test.ts` has a query whose label sets pass the carrier's bound
and is answered in one place and one over more series than one place takes. Mutants 35, 41, 42 (their text followed the code) and 43 (new: no series files read when the carrier was left out),
on a scratch copy: 4 of 4 killed. The answers of the engine module and of the one before were compared over random files, and its memory measured:
`../engine/query/README.md`. On Cloudflare: the table above.

**The review of spans and logs end to end, M-1, M-2, m-3, m-4 (2026-11-19, 13:19 to 13:21 UTC,
load average 2.7 to 6.0):** `npx vitest run --maxWorkers=2`: **163 tests, all passing** in 19
files (116 s); `npx tsc --noEmit`: clean; the module rebuilt (`b3761a9c…`) and
`../engine/wasm-query/tools/check.mjs` passing; `cargo test -j 2 --lib` in `engine/wasm-query`
9 of 9 and `cargo test -j 2` in `engine/traceql` as listed under "Traces and logs",
"Verification". The fixtures were not regenerated: the seeds' 128 cases each still equal their
in-memory answers. The mutants are under "Mutation check".

**The review's fixes ported onto the development branch, over D62 (2026-11-19; 11:42 to 11:49 UTC, load average 8.9 to 10.7):**
`npx vitest run --maxWorkers=2`, twice: **152 tests, all passing** in 16 files (213 s and 201 s; a run at 11:13, load 3.9 to 4.4, also passed all 152 in 133 s);
`npx tsc --noEmit`: clean. No engine code changed (`engine/wasm-query`'s module was not rebuilt,
so its `tools/check.mjs` was not rerun). Pull request #7's fix commit (`0fc110d`) was merged file
by file onto the branch's `query/` (three-way, base `657eef2`): `src/tail.ts`, `src/leaf.ts`,
`test/tail.test.ts`, `test/tail.bench.ts` and `test/review-d54.test.ts` as they are on #7;
`src/config.ts` and `test/limits.test.ts` with both lines of limits; `src/coordinator.ts`
rewritten where D62 had changed it: `readTails` runs `readShared` with the signal's filter in both
rounds, then the header check of every batch, then `learnEnd` for metrics reads only.
`test/signals.test.ts` gained three tests (one byte budget over a signal's shards; previous-release
shards; a page that does not advance), `test/signals-load.ts` a helper to append batches to any
shard. Run on a copy of the branch's code from before the port (`2eb7020`, local workerd), 15 of
the 17 tests of `review-d54.test.ts` failed, each on the fault it names, as on #7's reviewed tree
(R-1: 110 where 80; R-3: 92,128 bytes received under a cap of 47,390; `cutByKey`: absent; …), and
the two that guard new code passed; of the three new signal tests, two failed and one passed
("Traces and logs", "Verification").

**After the review of D54, D56 and D59, on pull request #7's tree (2026-11-19; 11:00 to 11:03
UTC, load average 3.3 to 4.6):** `npx vitest run --maxWorkers=2`, twice: **127 tests, all
passing** in 14 files (68 s and 71 s); `npx tsc --noEmit`: clean; `node ../engine/wasm-query/tools/check.mjs`: every check passes;
`engine/query` `cargo test -j 2` (target in a scratch directory, deleted after): 60 passed. No
engine code changed: `viz_query.wasm` is byte-identical to the reviewed tree's (SHA-256
`06529eb1…`). New: `test/review-d54.test.ts` (17 tests). Run on a copy of the reviewed tree
(10:19 to 10:46 UTC, load 7 to 11), its first 15 tests failed, each on the fault it names (R-1:
110 where 80 was the answer; R-2 and R-5: 422; R-3: 92,128 bytes over a cap of 47,390; R-6, both
skews: a 200 with another body; m-4: no first-run answer to compare; R-7 and the uneven part:
422; the estimate: 19,923,944 for 20,000; the bound and `maxFiles`: no refusal; the engine's cut
disabled: 503; `cutByKey`: absent); m-7's first form did not finish within 150 s there (the read
asked for the same page again and again) and now has a valve, after which it fails in 0.15 s. The
two tests added after the mutation run (whole answers over the shared budget; the cut by key
meeting the lake at the seam) guard this change's new code and pass on the reviewed tree too.
Changed: `tail.test.ts` (the `TailRead` fields), `limits.test.ts` (the new default).

**After the series files read by id range (2026-11-19, ABI 5; 07:27 to 07:28 UTC, load average
6.8 to 7.6):** `npx vitest run --maxWorkers=2`: **110 tests, all passing** in 13 files (91 s),
against `viz_query.wasm` rebuilt at ABI 5 (SHA-256 `c4d7080a…`, against `engine/storage` as it
was at 07:23, `src/*.rs` SHA-256 `66398f84…`: another engineer had changed it since 06:41);
`npx tsc --noEmit`: clean; `check.mjs` passes. Changed: `tail.test.ts`'s series whose key is not
its id now also checks the lake: over 2, 3 and 5 parts, and with one such series alone over 2 to
7 (the part its id is in answers from its first read), the split runs again by name and time
for some part count (`X-Viz-Series-Reads: id-range,name-time`) and every answer equals one
place's; without such a series the readers keep to their id ranges. `engine/query`
`tests/series_ranges.rs` (3, release profile): with no foreign series the id range of the
series files changes no extract (property, 48 cases, and 4,000 series in row groups of 500 over
8 parts, where the plans are ranges), and a `__type__` series is foreign to the part its id is
in, read either way, while read by id range some part lists fewer series. **What the query suite
cannot show:** a flush writes row groups of 100,000 rows, so no workerd world here has a series
file of several row groups, and readers there read every series file whole either way; the
missed series that the fallback guards against is shown in the engine test.

**After the label endpoints over leaves and `limit` (2026-11-19, ABI 4; 06:44 to 06:46 UTC,
load average 5.0 to 7.6):** `npx vitest run --maxWorkers=2`: **110 tests, all passing** in 13
files (101 s), against `viz_query.wasm` rebuilt from this tree (SHA-256 `2f181edc…`); `npx tsc
--noEmit`: clean; the mutation tool's unmutated run at 06:52 to 06:55 passed in full again.
`engine/query` `cargo test -j 2`: 57 passed; `node ../engine/wasm-query/tools/check.mjs`: every
check passes. New: `test/meta.test.ts` (9 tests): 12 label calls (Grafana's variable queries
among them) over 1, 2, 3 and 7 parts give the one-place bytes at the three moments (all tail,
lake and tail, all lake; 2 tenants, 216 comparisons); by themselves when the series files pass
`maxFetchBytes` (each part in several waves); the cap counts distinct series over parts and
waves (at the cap 200, one under it 422 naming `max_series`, one place and over 2 and 5 parts);
`limit` on the 12 calls (1, 2, all, all plus one, 0; one place and over 3 parts: the first items,
the warning exactly when cut) and on the 69 queries (matrices and vectors cut, more than 5 of
them, scalars and strings untouched), bad limits 400 with Prometheus' words; a query result cut
in its text whatever its strings hold (`limitResult`); a tail too large for the coordinator
(parts read the rest, the same bytes; a previous-release leaf 503); a series file missing from
R2 (back to the ledger, 503 after 4 reads, never a shorter list); values with characters above
U+FFFF and in U+E000 to U+FFFD sorted by code point as the engine sorts them, over leaves too,
and tenants apart. Changed: `engine.test.ts` (28 exports, ABI 4).

**After the filtered, paged tail (2026-11-19, D48/D54; 06:13 to 06:15 UTC, load average 8.9
to 10.5):** `npx vitest run --maxWorkers=2`: **101 tests, all passing** in 12 files (102 s);
`npx tsc --noEmit`: clean; the WASM modules unchanged (`viz_query.wasm` SHA-256 `0bea9229…`).
The mutation tool's own unmutated run at 06:22 to 06:24 passed in full as well. Before the
change, the same day at 05:37 (load 7.7 to 15): 86 of 86. New: `test/tail.test.ts` (15 tests):
the 69 queries, 6 label calls and 2 reports of both tenants give the reference (queries) and
identical bodies (all) whether the shards filter and page, answer as the previous release
(unfiltered, `tailHooks.previousRelease`), or one of each, and the filtered tail is never more
bytes than the whole one (smaller for more than 69 calls); pages followed to the end with each
shard examining one stored batch per call; `stale_watermark` on a later page re-plans once
(exact) and past the bound is 503, as is `incarnation_mismatch`; `invalid`,
`unsupported_version`, `schema_too_new`, a page of version 2 and an unpaged `ok` on a later page
are 503 at once on queries, labels and the report; a tail over the cap (the coordinator's cap
forced to 1 byte, half and a third of the tail, 2 tenants, the 69 queries and 30 aggregations
as range and instant, more than 60 of them through the parts) is refused naming
`max_fetch_bytes` ("at least") or answered byte-identically to one place with the same samples
and series loaded; a previous-release shard next to one of this release, and a shard rolled
back between the coordinator's read and a part's; a previous-release leaf (503); a part whose
rest page is refused (re-plan, then 503) or over its own cap (422); the report over leaves
reading their key ranges; a series carrying `__type__` (exact when the coordinator cuts, refused
when the shards would); and three unit properties: `tailFilter` keeps every row some range
selects (400 random trials through the shard's own `compileFilter`/`filterBatch`), `cutById`
gives each part the shard's key-range bytes exactly (300 random batches, 1 to 40 parts, and ids
written at every part's edges), `tailEstimate`. Changed for the filter (counts of tail batches
are now per metric and window, and depend on where the senders went): `http.test.ts`
(`Tail-Batches` at least 1, `Tail-Mode`), `invariance.test.ts` (at least 2 and 1 instead of 4
and 2), `limits.test.ts` (a tail read that stops at a batch it cannot tell is the last says
"at least").

**After series-level pruning and the series-only read (2026-11-19, ABI 3; 05:21 to 05:23
UTC, load average 10 to 12):** `npx vitest run --maxWorkers=2`: **86 tests, all passing** in
11 files (111 s), against `engine/wasm-query/js/viz_query.wasm` rebuilt from this tree (SHA-256
`0bea9229…`) and `engine/wasm/js/viz_engine.wasm` rebuilt from the new `engine/storage`;
`npx tsc --noEmit`: clean (after `readTail` was made to fail closed on `page_limit`, a status
the shard's in-progress paged tail added to its type). New: `test/pruning.test.ts` (4 tests over 25,000 series
whose samples file has eight row groups, one shard, the seal size raised so the unit is one
segment): a one-series query refused by the fragments' scan bound answers once resolved
(`X-Viz-Pruning: series`, series estimate 1, fewer bytes, the same body and samples loaded as
the unpruned answer); a selection over the id space gets an exact series estimate and splits
with the same body; split readers over 2 and 5 leaves give the one-place body for a full-metric
aggregate (reading less than every part reading every file, at 5 leaves) and for a relabelled
one whose split key leaves out `job` (the readers read what their series need after the series
files); the label calls read one series file and no sample file, ignore every sample and query
limit, are refused by `maxMetadataSeries` naming `max_series`, agree with `/series` and
`/labels`, and keep tenants apart. Changed: `engine.test.ts` (27 exports, ABI 3; the label
calls bound by series, not samples), `limits.test.ts` (`maxMetadataSeries` in the defaults; the
label endpoints refused by it), `http.test.ts` (the timeout names its limit; `Vary` includes
`Accept-Encoding`). The counterfactual (`test/pruning.bench.ts`, both ways) is in
CARDINALITY.md.

**After the series rule, `/api/v1/plan` and the cardinality limits (2026-11-19, 01:12 to
01:16 UTC, load average 11 to 13):** `npx vitest run --maxWorkers=2`: **82 tests, all
passing** in 10 files: the 78 below, plus in `split.test.ts` a query split by its series
estimate with leaves sized by series, `/api/v1/plan` against the real query's cost headers
(one place, split, a refusal, a query that does not decompose, one that reads nothing, a
bad query; no shard, leaf or R2 read), and unit tests of `seriesEstimate` and `leafCount`;
`cardinality.test.ts` also checks that the report splits by itself above
`cardinalitySplitAboveSeries` with the same bytes. `npx tsc --noEmit`: clean. Before these
changes, after a container restart, the same suite was run on the committed state
(commit 6488856, "state at container restart", 00:50 UTC): 78 passed, tsc clean.

**After split execution and the cardinality report (2026-11-19, about 01:00 UTC, load
average near 20):** `npx vitest run --maxWorkers=2`: **78 tests, all passing**, in 10 files
(102 s): the 62 earlier ones, 8 in `split.test.ts`, 5 in `cardinality.test.ts`, 2 release-
skew tests in `fence.test.ts` and 1 in `http.test.ts`. `npx tsc --noEmit`: clean.
`engine/query`: `cargo test`, 47 passed; a soak of its two split properties at 120 cases
each passed. `engine/promql`: 27 passed, 1 ignored. `node
../engine/wasm-query/tools/check.mjs`: 12 of 12. `node tools/gen-fixtures.mjs` was re-run
with the reference's new aggregations: `workload.json` is byte-identical, `expected.json`
changed only in the `stddev` query (16th and 17th significant digits, both tenants).
Two things in other components changed under these tests and were followed here: the
ledger now lists files by precedence (`leaves.test.ts`), and flush tells a shard
`recorded` only at the ledger's logged watermark, so `flushAll` in `test/world.ts` runs the
ledger's alarm and flushes again (without it no shard discarded, and four tests that need
an all-lake moment failed).

Before (2026-11-18): `npm test`: 62 tests, all passing, in 8 files, in five full runs that
day (39 to 45 s); `engine/query` 37 passed; `engine/promql` 26 passed, 1 ignored.

### The reference

`tools/gen-fixtures.mjs` writes `test/fixtures/workload.json`: for each of two tenants,
two Remote Write requests (33 series, 4,257 samples, 30 minutes at 15 s; counters with a reset, gauges, a
classic histogram in two jobs, a series that goes down, goes stale and comes back,
`+Inf`, `-Inf` and `NaN` values, one series with byte-identical labels in both tenants,
and names, labels and values that exist in one tenant only). The second request overlaps
the first by two minutes and **rewrites** `temperature` there with different values.

Expected results come from **a small native tool**, `engine/query/examples/reference.rs`:
it evaluates the query table with `viz-promql` over its in-memory source (`MemSource`),
holding every write in order with the last one winning. It touches no storage code, no
Parquet, no batch, no WASM and no HTTP. (Numbers reach it as decimal text: `serde_json`'s
default float parser can be one unit in the last place off for 17-digit values, which the
first run of the comparison caught as `115.46` against `115.46000000000001`.) It is the same PromQL
evaluator the Worker runs, so these tests check everything between HTTP and the evaluator
(fetching, the seam, storage, WASM, the envelope), not PromQL semantics; those are checked
against the upstream test corpus and the Prometheus Go engine in `engine/promql`.

The label endpoints' expected answers are computed in the test from the workload itself.

### The query table

69 queries: 9 selectors (`=`, `!=`, `=~`, `!~`, a regex on `__name__`, the rewritten and
the special-value series, a name that does not exist), 12 with `rate`, `irate`,
`increase`, `resets`, `changes`, `delta`, `deriv`, `predict_linear` and `*_over_time`,
7 aggregations (`sum`, `count by`, `avg without`, `topk`, `quantile`, `stddev`, over
NaN and infinities), 9 binary operators (scalar, ratio of aggregates, comparison, `bool`,
`group_left`, `and`, `or`, `unless`), 4 with `offset` and `@`, 2 subqueries,
3 on histograms (2 `histogram_quantile`), 8 functions and literals (`label_replace`,
`absent`, `time`, `vector`, `scalar`, another step, an odd start and step), 4 that must
fail (many-to-many, a parse error, a type error, `limitk`), and 11 instant queries
(vector, scalar, string, a top-level range vector, at an earlier time, at a moment when a
series is stale, an error). 64 succeed (2 of them with an empty result) and 5 fail, in
both tenants. Plus 10 label-endpoint calls per tenant.

### Results

| Property | Test | Result |
|---|---|---|
| **Invariance.** Every query and label call, both tenants, over HTTP, at three moments: (1) everything in shard tails, one sealed and unflushed segment and one unsealed; tenant a's streams registered before it wrote, as control does it (D111), so its ledger names them at sequence 0; tenant b's written in the registration mode production ran before, so its ledger knows no stream; (2) the first segment flushed: lake + tail, the tail overlapping the lake in time and rewriting samples that are in it; (3) everything flushed and discarded by the shards: all lake | `invariance.test.ts` | 79 calls x 2 tenants x 3 moments = **474 responses, every one equal to the reference** (parsed JSON; values are strings, so exact), error type, message and HTTP status included; and the response **bytes are identical** across the three moments |
| The same from the Cache API only | `invariance.test.ts` | identical; every file a cache hit, 0 R2 GETs |
| The same table with the lake in 15 flush units per shard (one per metric name, then slices of time; up to 60 files), read in rounds on a pool of 8 leaves, with pruning in force; and the first 15 queries with every file read in 700-byte ranges | `leaves.test.ts` | identical |
| **Tenant isolation.** Two tenants sharing both shard objects (asserted), the bucket, the leaves and the cache. 14 calls covering every endpoint, each tenant, at the three moments: the other tenant's metric name, label name, label value and owner never appear, and the tenant's own do | `isolation.test.ts` | no leak. The series with identical labels returns `120` to one tenant and `1120` to the other at every moment |
| Directed: 14 tenant-looking headers and 11 parameters, each set to the victim's exact name, on 6 endpoints, GET and POST, with the attacker's valid key | `isolation.test.ts` | 200, the attacker's own data |
| Fuzz: 400 requests mixing those headers and parameters, 9 path prefixes and 6 suffixes naming the victim, the victim's key id with the attacker's secret, two keys in one header, form bodies | `isolation.test.ts` | more than 300 reach the Worker and more than 100 are answered; none contains a mark of the victim; the control with the victim's key does |
| A tenant with no data on the same shards | `isolation.test.ts` | empty everywhere |
| **The fence.** Flush + discard between the plan and the tail read, with no watermark registered and with one | `fence.test.ts` | the query re-plans (`X-Viz-Plan-Attempts: 2`) and returns the exact result; also with the shards and the ledger evicted in the window |
| A flush between the two `plan` calls | `fence.test.ts` | both tables read again at one version; exact |
| A ledger that changes on every read | `fence.test.ts` | 503 after 5 reads, not an answer from mixed versions |
| A shard that has discarded past the ledger's watermark for good | `fence.test.ts` | **503 `unavailable` after 4 ledger reads on every query and label endpoint, no `data`**; the other tenant on the same shard object is unaffected; a query with no selector still answers |
| A shard whose stream is newer than the ledger knows; one that is older | `fence.test.ts` | read from sequence 0 after one re-plan, exact; 503 |
| A listed data file deleted from R2 | `fence.test.ts` | 503 after 4 ledger reads; exact again once the object is back |
| A leaf that fails once; leaves that keep failing; a call a leaf refuses | `fence.test.ts` | retried on the next leaf, exact; 503; 503 |
| Leaves evicted between queries and before calls; their storage | `fence.test.ts` | results unchanged; no key, no alarm |
| **Limits.** Each of the five counted engine limits at the limit and one below; depth; steps; the label endpoints; the other tenant keeps its own | `limits.test.ts` | exactly at the limit answers with identical bytes; one below is the documented error, with no `data` |
| `max_fetch_bytes` (lake + tail; lake alone), `max_scan_samples`, `max_files` | `limits.test.ts` | the documented messages; the last three refuse with 0 shard calls and 0 leaf calls, and the refusal still reports the files listed and the scan bound in its cost headers |
| The tenant's time limit; an untrustworthy limits record | `limits.test.ts` | 503 `timeout`, not raisable by the parameter; 503 `unavailable` for six kinds of bad record |
| **Concurrency.** 50 queries at once, two tenants, lake + tail | `concurrency.test.ts` | all 50 equal the reference |
| 50 at once while everything is sealed, flushed and discarded underneath | `concurrency.test.ts` | all 50 equal the reference; 35 of them re-planned in the last run (39 in an earlier one) |
| A burst over the isolate's byte budget | `concurrency.test.ts` | two run, two get a retryable 503 with nothing fetched; the budget is returned |
| **File order.** A sample written in a stream's 2nd flush and rewritten in its 11th and 12th | `leaves.test.ts` | the last write wins, although the ledger lists the 11th file before the 2nd (asserted) |
| **Pruning.** By name, by time, a regex (prunes nothing), a name outside every file, a name inside a file's range that it does not hold | `leaves.test.ts`, and `engine/query/tests/prune.rs` (a property over 106 queries) | skipped files never change a result; `Samples-Loaded` never exceeds `Scan-Samples` for lake-only data |
| Six reads per leaf call | `leaves.test.ts` | the packing never exceeds six reads or 24 MiB for 1 to 500 files on 1 to 32 leaves; observed calls of a query over every file (more than 24 files on 8 leaves) never exceed six and add up to the files read; the leaf refuses a seventh |
| The cache | `leaves.test.ts` | every cached body hashes to the `hash8` in its own key and has the ledger's size; `max-age` is the configured lifetime; a ttl of 0 neither reads nor fills it |
| **Prometheus compatibility.** The app's client (`app/src/api/client.ts`, unchanged, imported by the test) against the Worker: `queryRange`, `query` (vector, scalar, string, matrix, no time), `labels`, `labelValues` (also a name with a slash), `series`, `metadata`, `buildInfo`; errors as `PromApiError` | `http.test.ts` | every call parses; results equal the reference |
| Response shapes against the Prometheus HTTP API documentation: the keys of the envelope and of `data`, `matrix`/`vector`/`scalar`/`string`, samples as `[number, string]`, `+Inf`/`-Inf`/`NaN` spellings, label endpoints as arrays, `buildinfo`'s six fields | `http.test.ts` | as documented |
| Parameters: 5 spellings of a range x GET and POST, 4 of a step, 3 of an instant, URL + body merged, 21 kinds of bad request x methods, `timeout`, 404s, 405s with `Allow` | `http.test.ts` | as Prometheus answers |
| Authentication: 5 kinds of bad key and 2 keys without `read` on 7 endpoints; Basic auth; a read-only key cannot write | `http.test.ts` | 401 with `WWW-Authenticate`, 403, 200; the secret is never echoed |
| CORS: an allowed origin, 5 others, no origin, preflight, a refused request | `http.test.ts` | echoed only for the allow-list; never `*`; never credentials |
| The engine binding | `engine.test.ts` | see `engine/wasm-query/README.md` |
| **Split equals one place.** The 69 queries of the table and 32 aggregation-heavy queries (as range and instant: 64 more), tenant a at 1, 2, 7 and 32 leaves and tenant b at 7, at the three moments of the invariance test (all tail; lake + an overlapping tail that rewrites samples; all lake) | `split.test.ts` | **every response byte-identical to one place** (the table's also equal to the reference); split answers report the same samples and series loaded; at least 296 split answers per moment (the rest fall back and say why). 133 queries x 5 evaluations x 2 tenants x 3 moments, about 100 s |
| Fallback: 8 queries that do not decompose, with splitting forced | `split.test.ts` | evaluated in one place, `X-Viz-Split-Reason` names why, results equal the reference; a small query that decomposes stays in one place ("fits in one place") |
| Splitting by itself above `splitAboveSamples` | `split.test.ts` | split over 2 leaves, the same bytes; reader calls, RPC bytes and leaf memory reported |
| **Per-leaf budgets.** Shares of exactly the query's size (2 leaves; and 7 leaves, one at a time); one sample less; shares of 20 samples; a series budget of 1 | `split.test.ts` | the same bytes, with leaves run again (`X-Viz-Leaf-Reruns` > 0 at 7); 422 naming `max_samples` with no data; with tiny shares every leaf stops while gathering, holding far fewer samples than the query (`X-Viz-Leaf-Max-Samples`), 422 `… at least N samples loaded, the limit is 40 (over 2 leaves)`; 422 `max_series` |
| Failures: a reader that fails once, a split leaf that fails once, a split leaf that keeps failing | `split.test.ts` | retried: the same bytes and the same samples loaded (not counted twice), 4 leaf calls for 3 parts; 503 |
| A listed file missing from R2 and the cache, with splitting forced | `split.test.ts` | 503 after 4 ledger reads, no partial answer; the same query answers again once the object is back |
| Lake + overlapping tail at 1, 2, 7 leaves, explicitly (I17) | `split.test.ts` | equal to the reference; a `max` over the rewritten series equals one place |
| **File order follows the ledger's precedence.** Unit: `inPrecedenceOrder` and reader groups over files whose precedence order is not their key order; end to end: 11 flushes of one sample | `leaves.test.ts` | the engine (one place) and the readers (split over 2) receive the files in exactly `Plan.files` order, which is not key order; the latest write is read back |
| **Cardinality, known data.** 75 series in the window (5 that existed before it), 66 label pairs, lake + tail | `cardinality.test.ts` | `/status/tsdb` equal to the expected object, in Prometheus' field order; the same bytes over 2, 3 and 7 leaves; `limit` cuts every list (default 10); bad limits are 400 |
| Churn and per-metric label cardinality | `cardinality.test.ts` | 70 created (not the 5 seen 90 minutes before the window); without the look-back all 75 count as created; a window holding only an old series; per metric the labels by distinct values; the same over 4 leaves |
| Caps | `cardinality.test.ts` | at 76 series seen and 135 pairs + triples it answers; one below, 422 naming the cap |
| **Cardinality isolation.** Two tenants on the same shards, lake and tail; a parameter and headers naming the other tenant | `cardinality.test.ts` | the other tenant's metric, label and values never appear, one place and over leaves; a tenant with no data gets zeros and nulls |
| The lake alone after the shards discard | `cardinality.test.ts` | the same report |

**The independent client.** The app's API client (`app/src/api/client.ts`) used to be
the independent consumer; `app/` is not on `main`, so `http.test.ts` now uses
`test/client.ts`, a small Prometheus API client written from the API documentation (GET
with parameters, a bearer key, the `{status, data}` envelope, `PromApiError`). The tests
need nothing outside `query/` but the components they run (edge, shard, ledger, flush and
their test helpers).

The shapes were checked against the Prometheus HTTP API documentation
(`prometheus.io/docs/prometheus/latest/querying/api/`, read on 2026-11-18): the envelope
fields, 400 / 422 / 503, the parameters and methods of each endpoint, the four result
types, the label endpoints' arrays, and the six fields of `buildinfo` are asserted as that
page states them. The independent consumer is the app's client. **Grafana itself was not
run against the Worker**, and no response was compared with a running Prometheus.

### Mutation check

**The missing-file tests (2026-12-05, on a scratch copy of query, edge, shard, ledger, flush and
contracts; `-t` on the describe "a data file the ledger lists and R2 does not have", each run with
its own module cache; unmutated: 2 of 2 pass).** T1, the old victim (the ledger's first file):
kills the missing-file test with `[200, undefined, 1]`, the CI failure, every run. M1, a split leaf
that leaves a missing group out (`evaluate` ignores `missing`): killed, `[200, undefined, 1]`. M2,
the coordinator that does not send a part's `missing` back to the ledger: killed,
`[500, 'internal', 1]`. M4, a coordinator that prunes no file (`filesNeeded` all true): kills "a
file the query does not read can go…" (no file skipped; the answer is still 200, because the
readers' row-group plans skip the file too). Under #18 (still true): M3, readers that never look
in the Cache API, kills "a split answered 503 leaves its other parts running…" with
`[503, 4, 'split']`. Not run: a coordinator that waits for every part before answering (that test
holds the parts until the answer, so it would wait out its timeout).

**The re-review of D62 (R2) and the review of D72's query side (2026-11-26, on scratch copies).**

*Rust*, 20 mutants of `engine/wasm-query`, `engine/traceql` and `engine/logql`, on scratch copies of
those three crates (the other engine crates linked), `cargo test -j 2 --lib` against `src/sigtests.rs`
(the runner `qe/mut/rust-mutants.py` in this work's scratch area): **20 of 20 killed** on the final
code, the unmutated tests passing first; the shared tree's mutated files hashed the same before and
after. Five survived earlier runs and were killed by strengthening the cases, each because the case
was refused at an earlier stage than the one the mutant broke: the label answer's charge (300 fat
streams are refused at their label sets; a 60-stream case is refused only at its answer); the
tag-value set's charge (with one span per trace the spans are let go as the set grows, so the peak
did not depend on it; one trace of 500 spans does); the tag-name set's charge and the search
answer's charge-after (both cases were refused at their records; retuned so the stage under test
refuses). Writing the search case also found a gap: `viz_traceql::search` built its whole
response, with every echoed value copied, before anything was charged (60.3 MB peak); search
results are now charged per span as they are made (`search_with`). One run's baseline failed for a
reason of the runner's own (copies kept their source mtimes, so cargo reused a crate built for the
previous run's last mutant); fixed, and the whole set rerun.

| # | Mutant | Killed by (`sigtests.rs`) |
|---|---|---|
| 1 | R2-M1: the label sets `/series` keeps not charged | `r2_m1_…` |
| 2 | R2-M1: the label texts read from a file not charged | `r2_m1_…` |
| 3 | R2-M1: the label answer not charged before it is written | `r2_m1_…` (60 streams) |
| 4 | R2-M2: a TraceQL group's series not charged when made | `r2_m2_one_series_per_quantile…`, `a_trace_metric_query…` |
| 5 | R2-M2: a histogram bucket's output series not reserved | `r2_m2_histogram_series…` |
| 6 | R2-M2: quantiles do not multiply the reserved output | `r2_m2_one_series_per_quantile…` |
| 7 | R2-M2: a metric answer charged after it is written | `r2_m2_a_metric_answer…` |
| 8 | R2-M2: tag values not charged as the set grows | `r2_m2_tag_values…` |
| 9 | R2-M2: LogQL series label sets not charged | `r2_m2_label_sets_from_regexp…` |
| 10 | R2-M2: the budget does not reach LogQL's evaluation | `r2_m2_label_sets_from_regexp…` |
| 11 | R2-M3: the extent pass holds every trace of the bound | `r2_m3_the_extent_pass…`, `r2_m3_a_long_trace…` |
| 12 | R2-M3: spans planned by the hull (ranges ignored) | `r2_m3_a_long_trace…` |
| 13 | R2-M3: a log query keeps every label set to the end | `r2_m3_log_query_lets_go…` |
| 14 | R2-M4a: trace by ID counts other traces' spans | `r2_m4a_…` |
| 15 | D72 m-2: tag names de-duplicate over all time again | `d72_m2_…` |
| 16 | R2-M3: the ids after the window not charged | `r2_m3_the_extent_pass…` |
| 17 | R2-M2: tag names not charged as the set grows | `r2_m2_tag_names_search_answers…` |
| 18 | R2-M2: search results not charged as they are made | `r2_m2_tag_names_search_answers…` |
| 19 | R2-M2: a search answer charged after it is written | `r2_m2_tag_names_search_answers…` |
| 20 | R2-M2: the lines a log query keeps not charged | `r2_m2_tag_names_search_answers…` |

**Registration before writes, seen through a query (D61, D111; 2026-12-24, the two mutants of
`tools/mutants.mjs` named D61, scratch tree, the unmutated suite passing first):** **2 of 2 killed**, on a GitHub runner.

| # | Mutant (in `shard/src/shard.ts`) | Killed by |
|---|---|---|
| 1 | spec F6(b): the shards take a new stream's first write before it is registered, whatever `SHARD_REGISTRATION` says | `test/fence.test.ts`: "spec F6(b): flushed and logged after the plan, then the shards lose their storage…" and "spec F6 liveness: registered and logged, never flushed…" |
| 2 | spec F6 liveness: a read that names a stream the shard lost is refused without starting a new one | the same two |

*TypeScript*, mutants 111 to 117 of `tools/mutants.mjs` (`node tools/mutants.mjs 111 … 117`, scratch
tree, 2026-11-26): **7 of 7 killed**, the unmutated suite passing first, the shared tree's files
unchanged (`3065dd00fc9054f9`).

| # | Mutant | Killed by |
|---|---|---|
| 111 | R2-M1: the label calls get no budget | `review-r2` › R2-M1 (the tenant's 1 MiB reaches the call) |
| 112 | R2-M3: spans planned over the hull (ranges not passed) | `review-r2` › R2-M3b |
| 113 | R2-m5: a margin refusal advises narrowing the time range | `review-r2` › R2-M3b (the refusal text) |
| 114 | R2-M4a: trace by ID checked by its row groups' rows before the fetch | `review-r2` › R2-M4a |
| 115 | D72 m-3: an empty range sent to the shards | `review-r2` › m-3 |
| 116 | D72: a trace query sends its window, not its bound | `completeness` › every trace named is whole … |
| 117 | D72: a span or log read sends no range | `signals` › … the ones outside the query do not; … read inside each query's bound |

**The plan of a trace or log query (D110)**, mutants 137 to 147 of `tools/mutants.mjs` (2027-01-01, on a scratch tree, the shared tree's files unchanged: **11 of 11 killed**). 142 and 144 survived their first run, in December: a fixture without a trace near
the edge of a range, and one whose row groups all hold several streams, could not tell the difference. The tests that
kill them now were written for them.

| # | Mutant | Killed by (`sigplan.test.ts`) |
|---|---|---|
| 137 | the plan leaves out the refusal the query would get | 14 tests, "log lines: rows" first |
| 138 | planned under PromQL's limits, not its own signal's | the limits are those of the query's own signal (D85) |
| 139 | a query of a signal the deployment does not answer is planned | a deployment that does not answer a signal's queries does not plan them either |
| 140 | the plan of a search does not say that its numbers are partial | for every query of the fixtures …; no refusal is made up … |
| 141 | a search is planned without the spans of its range | a search: the spans of the range; whole-trace numbers: the spans of the range |
| 142 | the trace index is planned over the window, not the bound | a search reads the trace index around its range too, as far as a trace may reach |
| 143 | a log query is planned over the range of its first selector only | a query that reads two ranges is planned over both |
| 144 | a log plan calls every row it reads certain | rows that are sure to be held are told from those that may be |
| 145 | the plan gives the other signal's limit on rows | says how many rows one query may hold … |
| 146 | a text over the limit is planned, though the query would be refused | a text longer than a query may be is refused as the query is, before it is parsed |
| 147 | a failure of the engine is taken for a query of metrics | only a refusal of the text makes a TraceQL query one of metrics … |

**The review of spans and logs end to end, M-1, M-2, m-3, m-4 (2026-11-19, 12:41 to 13:14 UTC, load
average 3 to 10, on scratch trees; `node tools/mutants.mjs 98 … 110`): 13 of 13 killed**, the
unmutated suite passing first (in both runs, the second on the final code).

| # | Mutant | Killed by |
|---|---|---|
| 98 | M-1: the margin dropped (a trace query reads the window only, the code before the fix) | `completeness.test.ts`, 3 tests |
| 99 | M-1: `trace_index` planned over the window, not the bound | `completeness.test.ts`, 2 tests |
| 100 | M-1: the engine not told the bound | `completeness.test.ts` › every trace named is whole … (trace `h`) |
| 101 | M-1: trace by ID with a hint reads the hint only | `completeness.test.ts` › … "every span" |
| 102 | M-1: the engine keeps spans outside the bound (Rust) | `completeness.test.ts` › every trace named is whole … (trace `h`) |
| 103 | M-2: the tenant's `maxDecodedBytes` does not reach the engine | `memory.test.ts` › a 180 KB resource … |
| 104 | M-2: a resource held once per span again (Rust) | `memory.test.ts` › a 180 KB resource … |
| 105 | M-2: span rows not charged (Rust) | `memory.test.ts`, 2 tests |
| 106 | M-2: log rows not charged (Rust) | `memory.test.ts` › 400 log lines … |
| 107 | m-3: log rows counted against `max_rows` before the selectors drop them | `signals.test.ts` › … the ones outside the query do not |
| 108 | m-4: Loki integers of ten or fewer digits read as nanoseconds | `sigcompat.test.ts` |
| 109 | m-4: Loki errors in the Prometheus envelope | `sigcompat.test.ts`, `memory.test.ts` |
| 110 | m-4: `/api/echo` not routed | `sigcompat.test.ts` |

100 and 102 **survived the first run**: the corpus had no found trace with a span beyond the bound
inside a file the hull reads, so dropping the bound in the engine changed nothing. Trace `h` was
added (its child at 11:30 shares the hour file of `a`'s child at 11:00); both are killed since.
The first run also reported the shared tree's mutated files changed during it: that was this
work's own edits (the extents' byte budget, trace `h`), not a mutant.

**Rust mutants of `engine/wasm-query`**, on a scratch copy of `engine/` with `cargo test -j 2 --lib`
(the vitest mutants cannot see an efficiency-only or boundary property): **15 of 15 killed**, two
after a test was strengthened. Killed by `src/sigtests.rs`: fragments outside the bound counted;
tail spans outside the bound counted; the hull's end not cut to the bound; the hull's start not cut
(survived, then killed by a fragment that starts before the bound); spans outside the bound kept;
the budget one byte loose (`> max + 1`); the budget refusing at its limit (`>=`); answers charged
once; resources not interned; span attributes not charged; a LogQL metric query's series not
bounded by what is left (survived: the answer's charge refused it later; then killed by asserting
that the refusal comes before the series are made); a TraceQL metric query's series not bounded;
trace by ID's answer not charged; extents not charged; a log answer not charged.

**The review's fixes ported onto the development branch, over D62 (2026-11-19, 11:16 to 11:41
UTC, load average 4.8 to 10.6, on a scratch tree; `node tools/mutants.mjs 53 54 55 57 58 60 71
72 73 74 75 76 81 … 97`): 28 of 29 killed**, the unmutated suite passing first. Run: #7's
sixteen (renumbered 81 to 96 after D62's 74 to 80), the nine #7 re-anchored (53 to 55, 57, 58, 60,
71 to 73), D62's 74 to 76 (the reads around them changed), and **97, new**: a span or log read that
goes on in the second round of the shared budget without its signal's filter (its cursor is bound
to that filter), killed by `signals.test.ts` › the tail over two shards. 53, 86 and 96 are also
killed by the new signal tests (whole answers summed; one budget over a signal's shards; a page
that does not advance). **89 survives**, as on #7: the reads keeping their batches after the cut
changes memory, not answers. 77 to 80 (D62's pruning, cap, tenancy and the Rust result shape) were
not rerun: nothing they touch changed. The shared tree's mutated files hashed the same before and
after (`5e98babf10deff73`). **Not repaired here:** the anchors of 5, 15, 25, 26, 28, 36 and 37 do not
occur exactly once in the source (also so before the port, at `2eb7020`; 37 since D62 changed
`index.ts`'s failure path), so `node tools/mutants.mjs` with no arguments stops before running; run
it with mutant numbers.

**The review of D54, D56 and D59, on pull request #7's tree (2026-11-19, mutants 74 to 89 there,
81 to 96 here; 53 to 55, 57, 58, 60 and 71 to 73 re-anchored to the changed source, on a scratch
tree).** First run 10:27 to 10:46 UTC (load
average 9 to 11), the unmutated suite passing first: **23 of 25 killed**. 53 survived (with one
budget over the shards, paged reads can no longer pass it together, so the check only guards
whole answers from shards of the previous release, which no test covered) and 85 (78 on #7) survived (the
m-1 test's last batch was always kept by the part's filter, so the read ended on it and never met
the `page_limit` past the end). Both tests were strengthened (whole answers that fit one by one but
not together; a last batch of another metric), and a second run, 10:47 to 10:51 (load 3 to 9),
killed both. **89 (82 on #7) survives**: the coordinator's reads keep their batches after the cut (the tail
held twice) changes memory, not answers, and no test reads the coordinator's heap; it is measured
instead ("Measurements"). The first run reported it killed by `split.test.ts` "a data file missing
from R2 …", a test that depends on the Cache API's state and cannot see this mutant: a flaky kill,
not counted. The shared tree's mutated files hashed the same before and after both runs
(`44b91fdefb8dc47d`, `ce6a8fc30a44b79f`). **Not repaired there:** the anchors of mutants 5, 15,
21, 25, 26, 28 and 36 no longer occurred once in #7's source (earlier changes moved them).

**Series-level pruning and the series-only read (2026-11-19, mutants 44 to 46, on a scratch
tree, 04:51 to 05:10 UTC, load average 9 to 13): 3 of 3 killed**, the shared tree's files
unchanged: a split reader that never reads again what its id-range read did not cover (by
`pruning.test.ts`, the relabelled split; the mutant's first form did not type-check and was
rewritten), a range read put back one byte off (the one-series test), and the label endpoints
bounded by the query's `maxSeries` instead of `maxMetadataSeries` (the label-calls test). The
engine's and storage's mutants for this change are in their READMEs (10 of 10, 18 of 18).

**The filtered, paged tail (2026-11-19, mutants 47 to 60, on a scratch tree, 06:15 to 06:24 UTC,
load average 7 to 10): 14 of 14 killed**, the shared tree's mutated files unchanged
(`d080c6bd72b5248c` before and after; `61a5df516d3b6f5f` for the re-run of 56). Mutant 56's
first form did not type-check (INVALID) and was rewritten; the unmutated suite of the first
run had two invariance tests failing (a count of tail batches that depends on where the
senders went, since relaxed), which cannot kill a mutant and killed none; the re-run's
unmutated suite passed in full. Rows 47 to 60 of the table below.

**Split parts and the series files (2026-11-19, ABI 5, mutants 71 to 73, on a scratch tree,
07:35 to 07:38 UTC, load average 5.7 to 7.2): 3 of 3 killed**, the unmutated suite first passing
in full, the shared tree's files unchanged (`5b583386b7062e95` before and after). **Mutant 72
survived the first run** (07:28 to 07:32): every part that saw a foreign series in the test's
data also had strays of its own and answered from its second read, so a reader's first read
not reporting `foreign` went unseen; the test gained a case with one such series alone (the part
its id is in answers from its first read), and the re-run killed it. (A run at 07:32 was
invalid as a whole: `shard/src/shard.ts` was mid-edit by another engineer and no test file
compiled; nothing was counted from it.) Not added then: a reader that ignores `seriesByPart`,
which was thought no query-suite world could tell apart (every series file there is one row
group); the review of D54 showed one can (choose the part count so that the stray's key part lies
outside the file's `sid` bounds), and `review-d54.test.ts` now does (B-1, m-4). The engine's
mutant, `foreign` never counted, is killed by `tests/series_ranges.rs`.

**The label endpoints over leaves and `limit` (2026-11-19, mutants 61 to 70, on a scratch tree,
06:52 to 06:58 UTC, load average 7.7 to 9.3): 10 of 10 killed**, the unmutated suite first passing
in full, the shared tree's files unchanged (`c011da469efe0f4f` before and after). Two more in
Rust (`engine/query`, on a scratch copy): the part filter dropped for tail series, and for file
rows, each killed by both tests of `tests/meta_parts.rs`.

**Traces and logs (2026-11-19, mutants 74 to 80, on a scratch tree, 08:47 to 09:16 UTC, load
average 4 to 7): 7 of 7 killed in the end, after two findings; 76, 78, 79 and 80 re-run on the final code, 4 of 4.** (1) The first form of the hour
mutant (the hour computed one too high) **survived**: it made every file's hour unknown, and an
unknown hour is kept, so it pruned less instead of dropping a match; it was rewritten to keep a
file only if the fragments name the hour after its own (row 77), which is killed. (2) Row 74
**survived its first run**: the shard's own signal filter landed in the tree during the run, and
it skips span batches in a metrics read whose filter names metrics, so asking those shards did
nothing wrong; the test now also reads through shards of the previous release (unfiltered), where
only the name rule keeps the span shards out, and the re-run killed it. Row 75 was added for the
filter (asking for the wrong signal). One run was invalid as a whole: a type error appeared in
`flush/` (another engineer mid-edit) after the tool's baseline, and every mutant was reported
INVALID; the tool now counts only type errors in the directories it copies. The shared tree's
mutated files were unchanged by every run (the tool's hash before and after), except one run
during which another engineer changed `src/`-adjacent files it hashes (it reports that; it writes
only to the scratch tree).

`node tools/mutants.mjs` applies one change to the source, runs the whole suite,
restores the source, and prints the failing tests. It first confirms that every mutant
applies and runs the unmutated suite; a test that fails there (another component
mid-edit) cannot kill a mutant, and a mutant is invalid only if it adds a type error that
the unmutated sources do not have (the tool compares with a baseline since a ledger edit
left type errors in `ledger/` for a while). Vitest runs with two workers. Mutant 8 changes
Rust and rebuilds the WASM module before and after. **Since 2026-11-19 the tool never
writes to the shared tree**: it builds a scratch tree (`VIZ_MUTANTS_DIR`, default a new
temporary directory) with copies of `query/`, `engine/query` and `engine/wasm-query` and
symbolic links to everything else (other components, `query/node_modules`), applies the
mutants to the copies, runs the suite there, and at the end compares the shared tree's
copies of the mutated files with their state at the start. (Before, it edited `src/` in
place, and a CI snapshot taken during `engine/query`'s mutation run tested a mutant.)

Run 2026-11-18 for mutants 1 to 26 (before split execution; 10 since rewritten): **26 of 26
killed, none survived, none invalid**; the unmutated suite passed first; 6 min 54 s.
After the run every source was back (each mutant's text found exactly once again) and the
rebuilt module had the same SHA-256 as before the run.

| # | What the mutant breaks | Killed by (test file › test) |
|---:|---|---|
| 1 | **tenant from a header** (`X-Scope-OrgID` overrides the key's tenant) | isolation › fuzz (directed headers) |
| 2 | tenant from a `tenant` parameter | isolation › fuzz (directed parameters) |
| 3 | **the `read` scope is skipped** (any key that can write may query) | http › a key without the read scope is 403 on every endpoint |
| 4 | **the tail is skipped** (lake only) | invariance › 69 queries x 2 tenants identical in the three placements (and the cache test) |
| 5 | **`stale_watermark` is ignored** (treated as an empty tail) | fence › flush and discard between plan and tail read; the same with a watermark registered; a shard that discarded past the watermark for good |
| 6 | **series and sample files from different ledger versions** | fence › a flush between the two plan calls; a ledger that never stops changing |
| 7 | only the first slot of the pool map is asked for its tail | invariance › the three placements |
| 8 | **unsound name statistics** (Rust, `prune.rs`: `<` instead of `<=` against `max_name`; rebuilds the module) | invariance › the three placements; leaves › later flush wins, many files, skipping never changes a result (6 tests) |
| 9 | files pruned against the first fetch range only | leaves › many files; skipping by time and name |
| 10 | sample files read in the ledger's key order | leaves › a sample rewritten by a later flush wins |
| 11 | **more than six reads per leaf call** (the packer allows twelve) | leaves › packing property; many files in rounds; skipping (4 tests) |
| 12 | the leaf does not refuse a seventh read | leaves › refuses a seventh read; fence › a call a leaf refuses is 503 |
| 13 | **non-content cache key** (the `hash8` is dropped from the cache key) | leaves › caches by object key |
| 14 | cache key is the file name only (no tenant, no day) | leaves › caches by object key |
| 15 | **partial data**: a missing file is left out | fence › a data file the ledger lists but R2 does not have: 503 |
| 16 | **partial data on leaf failure**: a leaf that fails twice contributes nothing | fence › leaves that keep failing are 503 |
| 17 | **mis-parsed step**: a bare number is milliseconds | http › times and steps in every spelling, and 6 more |
| 18 | mis-parsed step: the `m` unit is milliseconds | http › times and steps in every spelling |
| 19 | times parsed as milliseconds, not seconds | http (11 tests) |
| 20 | the tenant's limits are not passed to the engine | limits › each engine limit |
| 21 | `max_fetch_bytes` not enforced | limits › max_fetch_bytes |
| 22 | `max_scan_samples` not enforced | limits › max_scan_samples and max_files |
| 23 | the isolate's byte budget not enforced | concurrency › a burst over the budget is a retryable 503 |
| 24 | CORS echoes any origin | http › CORS |
| 25 | the series files are not handed to the engine | invariance › the three placements |
| 26 | after the refusal bound the query answers from what it has | fence › discarded for good; a shard behind the ledger; a missing file (3 tests) |
| 27 | **split by file instead of by series** (each leaf reads some file groups and keeps every series in them) | split › the table + 64 at 1, 2, 7, 32 leaves; split by itself; budgets; reruns; … (7 tests) |
| 28 | **the tail evaluated apart from the lake** (each leaf gets another leaf's tail rows) | split › the same 7 tests |
| 29 | **a leaf's partial merged twice when a leaf was retried** | split › a reader or a split leaf that fails once is retried, nothing counted twice |
| 30 | **the per-leaf budget not enforced** | split › each leaf stops at its share; a leaf over its share is run again |
| 31 | **a query that does not decompose sent to the leaves anyway** | split › the table at 1, 2, 7, 32 leaves; the fallback test |
| 32 | reader groups of eight reads | leaves › files go to the readers in precedence order (groups of at most six); split › the table |
| 33 | **cardinality counts the tenant named by a `tenant` parameter** | cardinality › never counts another tenant's series |
| 34 | **churn counts series that existed before the range** (the look-back window is not read) | cardinality › churn; caps (2 tests) |
| 35 | a split query's result checked against one leaf's share instead of the query's budget | split › budgets; reruns (2 tests) |
| 36 | an unknown shard status falls through to the stream-mismatch path | fence › release skew: an unknown status or schema_too_new is a retryable 503 |
| 37 | an engine that does not load answered as a retryable 503 | http › an engine that does not load is a 500 |
| 38 | **a query over many series is not split by its series estimate** | split › a query is split by itself once its series estimate is above splitAboveSeries |
| 39 | **leaves are sized from samples alone** | split › leafCount (unit); the series-split test (3 leaves) |
| 40 | the series estimate counts one file per shard (size-cut segments of one span hold different series) | split › seriesEstimate (unit). Only the unit test catches it: the HTTP tests read the estimate from the answer's own header |
| 41 | the plan-only answer leaves out the refusal the query would get | split › /api/v1/plan says what a query would read |
| 42 | the plan-only endpoint reads the tail (wakes every shard) | split › /api/v1/plan (no shard call) |
| 43 | **the cardinality report ignores its series estimate** (one place whatever the series) | cardinality › the tsdb status of a known data set (splits by itself above cardinalitySplitAboveSeries) |
| 44–46 | series-level pruning and the series-only read (above) | pruning › … |
| 47 | **the tail filter sends a label one range pins as if every range did** | tail › the same answers from shards that filter…; keeps every row some range selects; sends only what every range pins |
| 48 | the tail filter sends metric names when only some ranges pin one | tail › keeps every row…; sends only what every range pins |
| 49 | the tail filter's time range is the first range's | tail › keeps every row…; sends only what every range pins |
| 50 | **a stale watermark on a later page ends the read with the pages so far** | tail › a refusal on a later page… |
| 51 | a shard that stops paging mid-read is taken as the rest of the tail | tail › a refusal on a later page… |
| 52 | **`page_limit` is taken as the end of the tail** | tail › a tail over the cap…; previous release next to this one; rolled back; leaf of the previous release; … (7 tests) |
| 53 | tails that fit one by one but not together are not refused | limits › max_fetch_bytes (before one budget); since: review-d54 › shards of the previous release (whole answers)…; signals › the same for spans and logs |
| 54 | **a part reads the rest without its key range** | tail › a tail over the cap…; previous release next to this one; rolled back (3 tests) |
| 55 | **a part does not check for rows of other parts** (a series whose key is not its id is lost) | tail › a series whose split key is not its id |
| 56 | **a split leaf of the previous release (ignoring the rest) is believed** | tail › a leaf of the previous release… |
| 57 | a part's rest starts at the end the coordinator saw, not after its last batch | tail › a tail over the cap… |
| 58 | a part's tail is not capped by `maxFetchBytes` | tail › a part whose shard refuses…; over a part's cap; the cardinality report… |
| 59 | **a shard that discarded above a part's watermark is an empty rest** | tail › a part whose shard refuses a page of the rest… |
| 60 | `cutById` ignores the low word of the id (edge ids in the wrong part) | tail › cutById puts ids at the very edges of every part… (only it: random ids never land on an edge) |
| 61 | **the cap over leaves takes the largest part, not the sum** | meta › the cap on series listed…; (`limit` on queries, after it) |
| 62 | **a part counts a series once per wave it is listed in** | meta › the cap…; `limit` (3 tests) |
| 63 | each part lists every series (the part is not passed to the engine) | meta › the cap…; `limit` (3 tests) |
| 64 | **names and values merged in UTF-16 order** | meta › names and values sort by code point… (only it) |
| 65 | the parts' series concatenated, not sorted | meta › every label call over 1, 2, 3 and 7 parts…; by itself… (7 tests) |
| 66 | series files over `maxFetchBytes` read in one place anyway | meta › by itself…; the cap… (3 tests) |
| 67 | **a series file a part cannot read is left out of its listing** | meta › a series file missing from R2… (only it) |
| 68 | a negative `limit` accepted | meta › `limit`… |
| 69 | a query result cut one series late | meta › `limit` on queries…; `limitResult` |
| 70 | a label list cut by `limit` carries no warning | meta › `limit`… |
| 71 | **a part that saw a foreign series is ignored** (no second run with whole series files) | tail › a series whose split key is not its id (lake) |
| 72 | a reader does not report the foreign series it saw (first read) | tail › the same (one such series alone) |
| 73 | a split leaf does not add up its readers' foreign series | tail › the same |
| 74 | **wrong signal from the tail**: metrics reads ask every shard the ledger names, span and log shards included | signals › a metrics query of a tenant whose ledger names span and log streams… (with unfiltered shards; see below) |
| 75 | **wrong signal from the tail**: every tail read asks the shards for signal 1, span and log reads included | signals › every seed; pruning on and off; … (9 tests) |
| 76 | **wrong signal from the tail**: a batch of another signal is read as the one asked for (no header check) | signals › a batch of another signal in a tail read is refused (503)… (only it) |
| 77 | **pruning drops a matching hour**: trace by ID keeps a span file only if its fragments name the hour after the file's | signals › every seed; pruning on and off; … (8 tests) |
| 78 | **a cap not enforced**: the rows the fragments say a span or log query decodes are not checked before fetching | signals › max_spans and max_log_rows from the fragments, before any fetch (only it) |
| 79 | **tenant from the query string** (Tempo search: `orgId`) | signals › the tenant comes from the key only… (only it) |
| 80 | **a result shape field renamed**: trace by ID answers `resourceSpans` for `batches` (Rust; rebuilds the module) | signals › every seed; pruning on and off; … (9 tests) |
| 81 | **B-1: a reader that answers without `foreign` leaves its split leaf's count known** | review-d54 › a reader of the previous release on the stray's id part |
| 82 | **B-1: the coordinator takes a part's missing `foreign` as 0** (the reviewed code) | review-d54 › the old reader; the old split leaf (2 tests) |
| 83 | **M-1: a part's rest is not bounded by the end the coordinator fixed** | review-d54 › an append between two parts' calls…; m-1 (2 tests) |
| 84 | M-1: the end of a read that stopped on its first page is not learned from the shard | review-d54 (6 tests: the rest path refuses without an end) |
| 85 | m-1: a batch past the end that does not fit a part's budget stops the read as over it | review-d54 › m-1 (second run, after the test gained a last batch of another metric) |
| 86 | **M-2: each shard's read gets the whole budget in the first round** | review-d54 › bytes received from the shards never pass the cap; signals › the tail over two shards… |
| 87 | **M-2: the coordinator cuts a tail that fits by `series_id` whatever the key leaves out** | review-d54 › a series whose key is not its id, in the lake and the tail (a rate across the seam) (only it) |
| 88 | M-2: the FNV hash of a series that carries a `without` label is taken over every label | review-d54 › the seam; `cutByKey` against the engine's `splitTails` |
| 89 | M-2: the reads keep their batches after the cut (the tail held twice) | **survived** (memory only; measured) |
| 90 | m-2: a leaf counts a rolled-back shard's whole answer against the part's budget | review-d54 › m-2 |
| 91 | m-3: the estimate ignores the batches after the one that did not fit | review-d54 › the estimate (unit) |
| 92 | m-3: a split sized too small is not split again | review-d54 › an uneven part is split again once |
| 93 | **M-3: the parts that read the rest are not bounded** | review-d54 › past maxTailReadParts… |
| 94 | m-5: a label call over more series files than `maxFiles` stays in one place | review-d54 › m-5 |
| 95 | m-5: a label call over leaves counts one copy of the series files | review-d54 › m-5 |
| 96 | m-7: a page that does not advance the read is asked for again | review-d54 › m-7; signals › a span or log shard whose pages do not advance… |
| 97 | **a span or log read going on in the second round of the shared budget sends the filter without its signal** (the shard refuses the cursor) | signals › the tail over two shards… (only it) |

Rows 53, 54, 55, 57, 58, 60, 71, 72 and 73 were re-anchored for this change (the same property,
the new text); in the second run's terms 53 is killed by review-d54 › whole answers that fit one by
one but not together (and, since the port, signals › shards of the previous release…), the others
by the tests named in their rows. Rows 81 to 96 were 74 to 89 on pull request #7; 84's anchor
gained D62's `signal !== 1`.

**Run 2026-11-19, 01:16 to 01:53 UTC, all 43 mutants on a scratch copy** (load average 7 to
21): **43 of 43 killed, none survived, none invalid**; the unmutated suite passed first in
the scratch tree; the shared tree's mutated files hashed the same before and after
(`907cf573dad4d5bd`), and the shared WASM module kept its SHA-256 (`2b3132a41bd9e0cf…`)
although mutant 8 rebuilt the copy's twice. New in this run: 38 to 43 (the series rule,
`/api/v1/plan`, the cardinality report's split). Rewritten for the code as it is now: 4 (the
tail is skipped in `readTail`, so for queries, split queries and the report at once), 21
and 22 (the checks moved into `refusalBeforeFetch`), 26 (its text occurred twice once split
execution and the report had their own refusal closures; it now names one-place `gather`'s).
Before the rewrite the tool refused to run 4 and 26 at all ("occurs 3 times").

Mutants 27 to 37 are new with split execution, the cardinality report and the
compatibility fixes; mutant 10 was rewritten for the precedence order (it now sorts by
key). **Run 2026-11-19 (mutants 10 and 27 to 37): 12 of 12 killed, none survived, none
invalid**; the unmutated suite was run first. The kinds of mutant asked for are rows 27 (by
file), 33 and 34 of this table, 29 (retry counted twice), 30 (budget), 31 (not
decomposable), 28 (tail apart from the lake), and, in `engine/query`'s table, 32 to 41
(`topk` k too small, `avg` as a mean of means, merge order, precedence, limit replay,
rounding).

The ten kinds of mutant the task names are rows 1, 4, 5, 6, 8, 11 and 12, 3, 13, 16 (and
15), 17 and 18. Fourteen mutants are caught by exactly one test (1 to 3, 10, 13 to 16, 18,
20 to 24). In particular the isolation fuzz is the only test that catches the two
tenant mutants, and the cache-key unit test the only one for the two cache-key mutants: a
behavioural cache test would need two objects whose keys differ only in their hash, which
the write path never produces.

### Measurements

#### After the review of D54, D56 and D59 (2026-11-19)

**Measured here, local workerd** (R2, shards and leaves in one process; an RPC is a copy in
memory), 10:52 to 10:54 UTC, load average 2.0 to 3.2 (the machine was quiet). Before = the
reviewed tree (a copy in a scratch directory), after = this tree, same bench file, same data.

**The coordinator's memory cutting a tail that fits** (review M-2; `npm run measure --
test/tail.bench.ts -t 'cut by part'`: the review's measurement at two sizes; one sender, three
scrapes; `sum(rv_big)` over 4 leaves one after another, three runs each, every body identical to
the one-place reference computed with the series limit raised):

| tail | path | before: coordinator WASM | after | leaf peak WASM, before → after | wall, before → after |
|---|---|---:|---:|---|---|
| 5.09 MiB, 20,000 series | fits: cut at the coordinator | 31.63 MiB (engine) | **1.63 MiB** (JavaScript) | 5.94 → 5.94 MiB | 146–196 → 123–150 ms |
| | over the cap (1 B): the parts read the rest | 1.63 MiB | 1.63 MiB | 9.63 → 5.94 MiB | 166–216 → 129–165 ms |
| 15.28 MiB, 60,000 series | fits | **98.06 MiB** (engine) | **1.63 MiB** | 13.50 → 13.50 MiB | 467–501 → 261–309 ms |
| | over the cap | 1.63 MiB | 1.63 MiB | **27.75 → 13.50 MiB** (the leaf's cut is JavaScript too) | 483–610 → 322–354 ms |

The review modelled 95 to 105 MiB for a tail just under 16 MiB; measured 98.06. The JavaScript
heap has no header: the workerd process's resident memory, sampled from outside every 0.2 s
(`/proc/<pid>/status`), peaked at 697 MiB over the reviewed run and 616 MiB over this one; in
the window of the 60,000-series split it rose 140 MiB before and 101 MiB after (the whole
process: shards, leaves and their engines). One copy of the tail is held while it is cut, plus
its cut (each batch is let go as it is cut).

**One budget over the shards** (review M-2, R-3; `review-d54.test.ts`): bytes the coordinator
received from two shards before refusing, with a cap of 47,390: **78,944 to 92,128 before**
(the reviewer's runs and ours), **46,032 after**; a part with a cap of 31,593: 52,624 before,
**26,320 after**.

**What one part's read of the rest costs a shard** (review M-3; `npm run measure --
test/tail.bench.ts -t 'shard scans'`: the 100,000-series datasets A and B, a part's key-range read
with the query's filter timed at the caller, three parts of 8 and of 32 on each shard):

| dataset | a shard's tail | one part of 8 | one part of 32 | scanned | rate |
|---|---|---|---|---|---|
| A, 21.17 MiB unflushed | 10.6 MiB | 18–30 ms (1 call) | 12–14 ms | the whole 10.6 MiB | 390–815 MiB/s |
| B, 68.1 MiB unflushed | 34.0–34.1 MiB | 60–69 ms (2 calls) | 45–65 ms | the whole 34 MiB | 530–720 MiB/s |

So a split whose tail does not fit costs each shard `1 + parts` such scans: at 32 parts on B,
33 scans, 1.5 to 2.3 s of the shard's thread for one query (the review modelled 1.8 to 2.8 s for
A's shape from the shard README's 55 to 86 ms); at the bound of 16, 17 scans, 0.8 to 1.2 s; each
call scans at most 32 MiB (about 30 to 35 ms here), and appends run between calls. This is the
basis of `maxTailReadParts` = 16: it admits B's 9 parts with room, halves the unbounded worst case,
and the bound's cost is a refusal only where the tail is over 16 MiB and the query needs more than
16 parts (which the code before this PR refused anyway). **Not measured:** what those scans do to
append latency and refusals on Cloudflare (**the experiment that settles it:** appends at a steady
rate to one staged shard while split queries over a 20 to 50 MiB tail run at 8 and 16 parts;
latency and D37 refusals from the analytics API).

#### Split parts and the series files (2026-11-19, ABI 5)

`engine/query/examples/series_ranges.rs` (`cargo run -j 2 --release --example series_ranges --
100000 1000000`). **Measured here, native** x86-64, one thread, 07:11 to 07:13 UTC at a load
average of 8.0 to 9.0: the workload of `examples/pruning.rs` (`x{job, namespace, pod}`, 60 s), the
full-metric `sum by (job)(rate(x[5m]))` over the parts the Worker would use, every part's extract
both ways on the same files, required identical.

| | series files | way | series-file GETs | series-file bytes (all parts) | sample-file bytes | CPU, all parts | peak heap |
|---|---|---|---:|---:|---:|---:|---:|
| 100,000 series, an hour, 7 parts | 7 files, 13.98 MiB, 1 row group each | by name and time | 49 | 97.8 MiB | 22.7 MiB | 2,457 ms | 321 MiB |
| | | by id range | 49 | 97.8 MiB | 22.7 MiB | 2,362 ms | 321 MiB |
| 1,000,000 series, one unit, 32 parts | 1 file, 20.02 MiB, 10 row groups | by name and time | 64 | **640.7 MiB** | 25.8 MiB | **36,366 ms** | 571 MiB |
| | | by id range | 60 | **82.5 MiB** | 25.8 MiB | **9,926 ms** | 521 MiB |

Identical rows both ways in both cases. It pays only where a series file has several row groups,
which is where splits are expensive; below 100,000 series of a metric per file it changes
nothing (the same reads). On Cloudflare the bytes are R2 or Cache API reads per part and the CPU
is the parts' readers (modelled: CPU x 1 to 8, CARDINALITY.md "Native and WASM"); **experiment
that settles it:** a split over a staged tenant with 1,000,000 series in one shard's unit.

#### The label endpoints over leaves (2026-11-19)

`npm run measure -- test/meta.bench.ts`. **Measured here, local workerd**, 07:04 to 07:07 UTC
(dataset C) and 07:00 to 07:02 (D), load average 8.3 to 11. **C**: 190,000 series of one
metric at 60 s for an hour, flushed in ten-minute units on 2 shards: 72 series files, 18.71 MiB
read by name and time (150,000 series made 14.8 MiB, under the cap: not used). **D**: the 68 MiB
tail of `tail.bench.ts`'s dataset B. Before = one place (the code before this change refused
every C call: 18.71 MiB is over `maxFetchBytes`; shown with the cap raised to 64 MiB, which is
that code's path); after = default limits. Three calls each, medians; bodies byte-identical
(asserted).

| C, 190,000 series, 1 h | before, cap 64 MiB (one place) | after (over 4 parts) |
|---|---|---|
| `/label/job/values?match[]=m` | 703 ms, coordinator WASM 61.2 MiB, 18.71 MiB read | 1,518 ms, coordinator WASM 0, **74.83 MiB read** (each part reads every file whole: one row group a file) |
| `/label/instance/values?match[]=m` (190,000 values, 3.6 MB) | 1,432 ms, 62.9 MiB | 3,734 ms, 0; 3.47 MiB of lists over RPC |
| the same with `limit=100` | 919 ms | 2,649 ms (the parts list everything, then 100 are kept) |
| `/labels?match[]=m` | 590 ms, 64.1 MiB | 1,604 ms, 0 |
| `/series?match[]=m{job="job-07"}` (9,500 series) | 707 ms, 32.3 MiB | 1,507 ms, 0 |

| D, 100,000 series, 68 MiB of tail, 15 min | before | after |
|---|---|---|
| `/label/job/values?match[]=m`, `/labels?match[]=m` | **503** (a shard's whole tail, 35.7 MB, cannot cross RPC) | 200 over 9 parts reading the rest of the tail in their key ranges (68.1 MiB in all, 22 shard calls), 2.4 to 2.8 s |

What it says: the calls that were refused answer, with no engine memory at the coordinator and
each part holding at most a wave of 8 MiB of files plus its part's lists. Locally they are 2 to
2.6 times slower than one place with its cap raised, because every part reads and decodes
the `series_id` column of every file (a file of under 100,000 series is one row group) and the
parts run in one process here. **Modelled for Cloudflare** (not measured): the parts run in
parallel on their own objects, each a wave of reads (one round trip, 55 to 203 ms, S1) per 8 MiB
and its engine time (about a quarter of one place's, x 1 to 8 for Cloudflare CPU); **experiment
that settles it:** C's calls on a staged deployment, one place with the cap raised against
four parts, cold and warm.

#### The filtered, paged tail (2026-11-19, D48/D54)

`npm run measure -- test/tail.bench.ts`. **Measured here, local workerd** (R2, shards and leaves
in one process, so times say how much work is done, not what Cloudflare takes), two complete
runs at 06:00 to 06:03 and 06:24 to 06:27 UTC, load average 7.6 to 9.3; split leaves one after
another. 100,000 series of one metric at 60 s, ten minutes flushed and seven minutes in two
shards' tails, through edge as Remote Write. **A**: the seven minutes in one request (labels
sent once, the shard's own case): 21.17 MiB of tail. **B**: one request a minute: 68.1 MiB.
Before = the shards answer as the previous release (whole, unfiltered: what the coordinator
received before this change) with `maxFetchBytes` raised to 64 MiB so that it answers at all
(that is the old coordinator's path: whole tail, cut by part in the engine); after = this
release, default limits. Three calls each, medians of the two runs; bodies byte-identical
wherever both answer (asserted).

| A, 21.17 MiB unflushed | before, default limits | before, cap 64 MiB | after, default limits |
|---|---|---|---|
| one series, `rate(m{instance}[5m])`, 15 min | **422** `max_fetch_bytes` | 200: 21.17 MiB of tail, 41 MiB coordinator WASM, 191–267 ms | 200: **1 batch, under 1 KiB** of tail, 13 MiB WASM, 149–297 ms |
| selective, `sum(rate(m{job="job-07"}[5m]))` | **422** | 200 in one place: 21.17 MiB, 42 MiB WASM, 294–382 ms | 200 in one place: **1.06 MiB**, 14.8 MiB WASM, 185–359 ms |
| full metric, `sum by (job)(rate(m[5m]))`, 8 leaves | **422** | 200: the coordinator cuts 21.17 MiB in the engine: **130.3–132.6 MiB of coordinator WASM**, 2.2–2.6 s | 200: the tail passes 16 MiB, cut by id (`cutById`): **2.0 MiB of coordinator WASM**, 2.4 s; same RPC (48 MiB) and leaf peak (25.8 MiB) |
| the same, leaves as sized | **422** | 200 over 7: 140.9 MiB coordinator WASM, 2.2–3.0 s | 200 over 7: 1.9 MiB, 2.3–2.9 s |
| `/label/job/values?match[]=m` | **422** | 200: 41 MiB WASM, 315–470 ms | **422** `max_fetch_bytes` (series files 1.64 MiB + tail 21.17 MiB; item 2) |
| `/series?match[]=m{instance}` | **422** | 200: 31.7 MiB WASM, 192–213 ms | 200: **under 1 KiB** of tail, 10.5 MiB WASM, 127–150 ms |
| `/status/tsdb` | **422** | 200 over 2 or 3 leaves, 629–866 ms | 200 over 3 leaves (the tail passes 16 MiB: cut by id), 723–770 ms |

| B, 68.1 MiB unflushed (34 MiB a shard) | before (any limits) | after, default limits |
|---|---|---|
| every call above | **503**: a shard's whole tail is 35.5–35.9 MB, over the 32 MiB an RPC answer may carry | |
| one series | | 200: 7 batches, under 1 KiB of tail, 4 shard calls, 210–234 ms |
| selective | | 200 in one place: 3.41 MiB of tail, 256–291 ms |
| full metric, 8 leaves | | 200: **the parts read the rest**: 68.10 MiB of tail in all (16 MiB of it read by the coordinator), 20 shard calls, 58 MiB of RPC, leaf peak 25.8 MiB, coordinator 2.0 MiB WASM, 3.6–3.8 s |
| full metric, leaves as sized | | 200 over **9** leaves (sized for 68 MiB at half of 16 MiB a part), 22 shard calls, 4.7–5.1 s |
| `/label/job/values` | | **422** `max_fetch_bytes`, "at least 32.3 MB" (item 2) |
| `/series` one instance | | 200, 245–276 ms |
| `/status/tsdb` | | 200 over 9 leaves reading their key ranges, 1.8–2.2 s |

What it says: the bytes a query takes from the shards follow its selectivity (21.17 MiB to under
1 KiB for one series; to 1.06 MiB for a twentieth of the series), so such queries no longer pay
for the whole tail against `maxFetchBytes`; a tail no single RPC can carry is read at all; and a
tail too large for the coordinator no longer refuses a query that splits. Times are within this
machine's noise of each other where both answer (the two runs disagree by up to a factor of
two for the same call); they are not the gain here. The coordinator's memory is: cutting a tail
by split key in the engine held 130 to 141 MiB of WASM for 21 MiB of 100,000 series. **Modelled
for Cloudflare** (not measured): the before path moves 21 MiB from two shards to the coordinator
and 21 MiB on to the leaves (0.2 to 1 s more than locally at the shard README's assumed RPC
bandwidth, training knowledge), and was refused anyway at the default cap; the after path moves
under 1 KiB for one series. **Experiment that settles it:** the same calls from a staged query
Worker against staged shards holding a 20 MB tail, cold and warm, with the shards' CPU from the
analytics API (each part's rest read is a scan of the shard's tail from where it starts).

#### With split execution (2026-11-19)

`npm run measure`, the same workload and query as below (`sum by (job)(rate(http_requests_total[5m]))`,
2,000 series, 24 h 5 min, flushed in ten-minute units on 2 shards, the last 10 minutes in
the tails), plus a third tenant with **5,000 series at 60 s for one day** (7.23 M samples),
the 7-day query scaled down by 7 because seven days through the local stack would not fit
the 1.5 GB this shared machine allows one process. **Local figures**, on 4 cores at a load
average near 20 (other engineers' builds): engine times were 1.2 to 2.9 times the
2026-11-18 run's for the same 1-hour query (96 and 234 ms against 81 to 145 ms).

Split leaves are run **one after another**, each from a fresh engine instance, so that each
memory figure is that leaf's own peak: locally every object shares one process, and eight
leaves at once held 1.6 GB of RSS together (sessions, readers' buffers, extracts in
flight), more than this machine allows; that first attempt was stopped. The figures below
are from a complete run at about 00:55 UTC (counts, memory, answers) and a second at about
01:10 (where the CPU goes; there the 24-hour 15 s query reached the default 30 s time
limit at 32.4 s with its leaves in series, though every leaf finished, so the bench now
gives its tenants 120 s).

| | 24 h, 15 s scrape, step 5 m | 24 h, 60 s scrape, step 5 m | 1 day of the 7-day query: 5,000 series, 60 s, step 30 m |
|---|---:|---:|---:|
| answer, default limits | **200** (was 422 `max_scan_samples`) | **200** (was 422 `max_samples` after decoding 76 MiB) | **200** |
| samples loaded / series | 11,560,000 / 2,000 | 2,890,000 / 2,000 | 7,225,000 / 5,000 |
| leaves (parts) | 8 | 2 (and 8, forced) | 5 |
| samples held per leaf | 1,051,960 to 1,907,400 | 1,361,190 and 1,528,810 | 1,199,350 to 1,748,450 |
| series per leaf (of 2,000 or 5,000) | 182 to 330 | 942 and 1,058 | 830 to 1,210 |
| **peak WASM memory per leaf** | **47.1 to 84.1 MiB** | 64.4 and 71.8 MiB (8 leaves: 13.7 to 23.5 MiB) | **53.6 to 77.4 MiB** |
| coordinator's WASM memory (merge) | 7.5 MiB | 3.8 MiB | 6.4 MiB |
| files listed / read (each by every leaf's readers) | 580 / 580 (27.8 MiB) | 580 / 580 (10.6 MiB) | 580 / 580 (26.0 MiB) |
| reader calls (97 file groups per leaf) | 776 | 194 | 485 |
| file reads (R2 + Cache API) | 4,640 (556 R2 GETs from R2 cold) | 1,160 | 2,900 |
| **bytes over RPC**: extracts to leaves | **234.9 MiB** | 70.1 MiB | 175.4 MiB |
| tail to leaves / answers to the coordinator | 0.96 MiB / under 1 MiB | 0.39 MiB / under 1 MiB | 0.97 MiB / under 1 MiB |
| local wall time, leaves in series, files from R2 / from the Cache API | 13.9 s / 13.9 s | 4.2 s | 18.9 s |
| per leaf (second run): its own engine (gather + evaluate) | 760 to 2,061 ms (median about 1,050) | | 582 to 1,400 ms |
| per leaf: its readers' engine time, sum (longest call) | 1,005 to 1,584 ms (37 to 240 ms) | | 1,632 to 2,967 ms (78 to 204 ms) |
| merge at the coordinator | 37 ms | 4 ms | 2 to 8 ms |
| response | 194,948 B | 172,808 B | 30,385 B |

- **Identical to one place at scale**: 24 hours at a 60 s scrape split over 2 leaves, over
  8 leaves, and evaluated in one place (with `maxSamples` raised to 3 M, peak 76.4 MiB)
  gave **byte-identical** responses. Every split result was also checked (20 jobs, every
  point within 15% of the expected rate) and is identical from R2 and from the cache.
- **Memory per leaf** is about 44 bytes a sample held: 20 in the gathering session (time,
  value, precedence), 16 in the copy `select` hands the evaluator (it could move instead),
  and the step grid. The leaf with the most series held 1.9 M samples (84 MiB), below its
  share (2 M) and 128 MB.
- **The spread of series over parts is uneven** (182 to 330 of an average 250): FNV-1a's
  high bits are not uniform for these label sets. A mixing step before taking the range
  would even it out but give up ranges of raw `series_id` (which row-group reads by key
  range want). Not changed; the budgets absorb it (a leaf over its share is re-run).
- **RPC carries 20 bytes a sample** (extracts as `VZB1`), about 8 times the Parquet bytes:
  235 MiB for the 24-hour query, in 776 messages of at most a few MiB.

**Production estimate (modelled), 24 hours at 15 s**, from these counts and the figures
measured on Cloudflare (spikes S1, S2, S4; DO call 10 to 70 ms; a round of up to six reads
55 to 203 ms; CPU twice local):

| step | arithmetic | ms |
|---|---|---:|
| ledger, 2 `plan` calls and 580 files | 2 x 10..70 + 580 x 0.025..0.04 | 35 to 163 |
| tail, 1 call deep | 10..70 | 10 to 70 |
| leaves: one DO call, then their 776 reader calls at once | 10..70 + **25 rounds** x 55..203 (776 calls / 32 objects: calls to one object share its six connections, `spikes/s34-object-calls/`) | 1,385 to 5,145 |
| CPU on the critical path | 2 x (slowest leaf's own engine 2,061 + readers: longest call 240 .. all 10,105 ms over 32 objects = 316 + merge 37) | 4,676 to 4,828 |
| **total, warm objects** | | **about 6.1 to 10.2 s** |

With the median leaf instead of the slowest (1,050 ms own) and this machine's load taken
out (the same run's 1-hour query was 2.4 times its quiet-machine engine time), the CPU part
is nearer 1.5 to 2.5 s. First use of a leaf object adds 250 to 700 ms (S1).

**7 days at 60 s, 5,000 series (extrapolated from the one-day run, not run):** 50.6 M
samples, 4,060 files (ten-minute flush units), 181 MiB. Leaves: `ceil(50.6 M / 1.5 M)` = 34,
capped at `maxLeaves` = **32 leaves of about 1.58 M samples**, so about **70 MiB per leaf**
(the one-day run held 1.75 M in 77.4 MiB; the step grid is smaller with 156 series a leaf).
It fits the limits (scan bound 50.4 M of `maxQueryScanSamples` 100 M; 4,060 files of
`maxQueryFiles` 20,000; 181 MiB of `maxQueryFetchBytes` 512 MiB). **But with ten-minute
flush files it is not fast:** every leaf reads every file, so 32 x 677 file groups = about
21,700 reader calls and 130,000 file reads; at 677 rounds of 55 to 203 ms that is
37 to 137 s of I/O, and the readers decode every file's `series_id` column 32 times
(about 32 x 7 x 11 s / 5 of local reader time spread over 32 objects: 15 s each, 31 s at
twice local). Over the 30 s time limit. Compacted day files (16 MB, a handful per day)
cut the groups to about 10 per leaf; row-group reads by key range ("Needed changes", 2)
would cut each leaf's reading and decoding to its own part. Measured on Cloudflare: none
of this.

#### Before split execution (2026-11-18)

`npm run measure` (`test/measure.bench.ts`), with the production leaf pool size of 32.
Two tenants each write 24 h 5 min of `http_requests_total` for 2,000 series (20 jobs x
100 instances; counters growing by a pseudo-random 0 to 9 per scrape) through the edge
Worker as real Remote Write requests, one per 10 minutes of data. After each request the
segment is sealed and flushed, so the lake holds 144 ten-minute flush units per tenant on
each of 2 shards; the last 10 minutes stay in the shards' tails ("partly flushed").
Tenant A is scraped every 15 s (11,562,000 samples), tenant B every 60 s (2,892,000).
The query is `sum by (job)(rate(http_requests_total[5m]))`. The engine instance is
dropped before each measured query, so the WASM memory figure is that query's peak.

**These are local figures.** R2, the Cache API and Durable Objects are simulated in one
process and answer in well under a millisecond. Wall times say how much work the Worker
and the engine do, not how long a query takes on Cloudflare.

Two runs on 2026-11-18, at about 22:05 and 22:20 UTC, with other engineers' test suites running on
the same four cores (the second run was the busier one: loading tenant A took 114 s
against 56 s). Counts are identical in both runs except "leaves used", which depends on
the random query id; times are given as first run / second run.

| | 1 h, 15 s scrape | 24 h, 15 s scrape | 24 h, 60 s scrape | 1 h, 60 s scrape |
|---|---:|---:|---:|---:|
| range, step | 1 h, 15 s (241 steps) | 24 h, 5 min | 24 h, 5 min (289 steps) | 1 h, 60 s |
| limits | default | default | `maxSamples` raised to 3,000,000 | default |
| answer | **200** | **422** `max_scan_samples` (11,520,000 > 3,000,000) | **200** | **200** |
| ledger reads (2 `plan` calls each) | 1 | 1 | 1 | 1 |
| files listed / skipped / read | 24 / 0 / 24 | 580 / 0 / **0** | 580 / 0 / 580 | 24 / 0 / 24 |
| bytes of files read | 1.15 MiB | 0 | 10.55 to 10.60 MiB | 0.43 MiB |
| leaves used / leaf calls / rounds | 16 to 19 / same / 1 | 0 / 0 / 0 | 32 / 99 to 100 / 4 | 14 to 19 / same / 1 |
| R2 GETs, files from R2 | 24 | 0 | 580 | (not run cold) |
| R2 GETs, files from the Cache API | 0 (24 cache hits) | | 0 (580 cache hits) | 0 (24 hits) |
| shards asked / shard calls | 2 / 2 | **0 / 0** | 2 / 2 | 2 / 2 |
| tail read | 2 batches, 0.96 MiB | none | 2 batches, 0.39 MiB | 2 batches, 0.39 MiB |
| scan bound (lake samples) / samples loaded | 480,000 / 520,000 of 2,000 series | 11,520,000 / 0 | 2,880,000 / 2,890,000 | 120,000 / 130,000 |
| engine time, first query in the isolate | 139 / 243 ms | | 255 / 340 ms | |
| engine time, engine code warm | 81 / 145 ms | | 219 / 280 ms | 33 / 26 ms |
| **peak WASM memory** | **21.5 to 21.6 MiB** | 0 | **76.4 to 76.7 MiB** | 7.7 MiB |
| local wall time, files from R2, first query | 348 / 948 ms | 12 / 25 ms | 1,897 / 2,946 ms | |
| local wall time, files from the Cache API | 138 / 336 ms | | 523 / 923 ms | 89 / 82 ms |
| response | 162,722 B | 239 B | 172,808 B | 37,312 B |

- **24 hours at a 15 s scrape does not run.** 11.5 M samples are 176 MiB decoded, more
  than an isolate has; the query is refused from the ledger's row counts before a single
  file or shard is read, and says what to do. (Now split over leaves and answered: above.)
- **24 hours at a 60 s scrape ran only with `maxSamples` raised** (now it is split) to 3,000,000; with the
  default limits it is refused by the engine's `max_samples` (2,890,000 > 2,000,000), but
  only after all 580 files were read and decoded: 76.4 MiB of WASM memory for a refusal
  ("Known risks", materialise then refuse).
- The scan bound counts lake rows only; the tail's 40,000 (15 s) or 10,000 (60 s) samples
  are on top. Every result was checked: 20 jobs, every point within 15% of the expected
  rate, identical bytes from R2 and from the cache.

**Production estimate (modelled, not measured).** From the operation counts above and
figures measured on Cloudflare in spikes S1, S2 and S4. The ledger is read first, in two
sequential calls; shards and leaves then run in parallel; leaf rounds are sequential;
then the engine. `npm run measure` prints the same arithmetic (`ESTIMATE` lines).

Arithmetic, with the engine CPU at twice the local engine time (the two runs give the
range). "Warm" means leaf objects already created; first use of a leaf object adds 250 to
700 ms (S1).

| | ledger: 2 `plan` calls x 10 to 70 ms + files x 25 to 40 µs | then, in parallel: shards (1 call deep, 10 to 70 ms) and leaf rounds x 55 to 203 ms | engine CPU, 2 x local | **total** |
|---|---:|---:|---:|---:|
| 1 h, 15 s scrape, engine code warm | 20 + 24 x 0.025 = **21** to 140 + 24 x 0.04 = **141** ms | 1 x 55 to 203 = **55 to 203** ms | 2 x 81 to 2 x 145 = **162 to 290** ms | **238 to 634 ms** |
| the same, first query in an isolate | 21 to 141 ms | 55 to 203 ms | 2 x 139 to 2 x 243 = 278 to 486 ms | **354 to 830 ms** |
| 24 h, 15 s scrape (refused) | 20 + 580 x 0.025 = **35** to 140 + 580 x 0.04 = **163** ms | nothing | nothing | **35 to 163 ms**, then 422 |
| 24 h, 60 s scrape, engine code warm | **35 to 163** ms | 4 x 55 to 203 = **220 to 812** ms | 2 x 219 to 2 x 280 = **438 to 560** ms | **693 to 1,535 ms** |
| the same, first query in an isolate | 35 to 163 ms | 220 to 812 ms | 2 x 255 to 2 x 340 = 510 to 680 ms | **765 to 1,655 ms** |

Where the inputs come from. A **leaf round** costs at least one Durable Object call plus
one R2 read (45 ms median, S1 section 3), and at most what S1 measured for a whole round
of six reads on each of 16 warm leaf objects (203 ms; 173 ms on 32 leaves): a leaf never
gets more than six reads per round, so a round is one wave of reads. A **Durable Object
call** alone was not measured; 10 to 70 ms is bounded above by S1 (twelve parallel calls
to warm objects that each waited 300 ms took 368 ms). The **ledger `plan`** adds 25 to
40 µs per file returned (S4). **Engine CPU** is twice the local wall time (S2). The model
also uses the platform facts these spikes established: six R2 reads in flight per request,
the coordinator itself reads no R2 (only leaves, each with its own six), and no R2 write
is on the query path (a write costs about 0.4 s, S4). In operations, the 24 h query from R2
costs 580 R2 GETs, 100 leaf calls, 2 shard calls and 2 ledger calls; from the Cache API,
no GETs and the same calls.

What the estimate leaves out: key, limits and pool-map lookups in KV on a cold isolate;
first use of a leaf object (250 to 700 ms extra in spike S1, per object, until the pool
is warm); contention when many queries share leaves; the cost of a Cache API read
(unmeasured; assumed below an R2 read); transfer of the bytes from leaf to coordinator
(1.2 to 11 MiB here, through RPC); response time to the client. The experiment that would settle it is
`design/VERIFICATION.md` S1 extended with this Worker: the same two queries on Cloudflare,
cold and warm.

## Needed changes elsewhere (traces and logs, 2026-11-19)

The write side of stage 2 landed while this was built (D63): the shard's tail filter takes
`signals` (the shape `query/` was coded against), the ledger lists `spans`, `trace_index` and
`logs` (`LedgerTable`, a `spans` key under its hour), and flush writes their units with
millisecond bounds, a span segment's `spans` and `trace_index` files in one unit. `query/` sends
`signals` with every tail read and plans the new tables directly (`test/signals.e2e.test.ts` runs
the whole path). What is left, for its owners:

1. **Done (stage 3, 2026-11-19; `deploy/README.md`, "Topology and routes").** The gateway routes
   these exactly as listed, by exact path with one segment per path parameter, `/api/v1/plan`
   included, and leaves every other `/loki/…` path 404; tested through the gateway in front of
   this Worker with `QUERY_SIGNALS` on and off (`stack/README.md`, "Through the gateway"). Was:
   **the gateway (`deploy/gateway/src/index.ts`)**: route to QUERY `/api/search`,
   `/api/search/…`, `/api/traces/…`, `/api/v2/traces/…`, `/api/v2/search/…`,
   `/api/metrics/query`, `/api/metrics/query_range`, `/loki/api/v1/query`,
   `/loki/api/v1/query_range`, `/loki/api/v1/labels`, `/loki/api/v1/label/…`,
   `/loki/api/v1/series` (and `/api/v1/plan`, which it does not route today); to INGEST
   `/v1/traces`, `/v1/logs`, `/loki/api/v1/push`. Every other `/loki/…` path stays 404.
2. **Done by `edge/` (stage 3, 2026-11-19; `contracts/BATCH.md` "Streams per signal" first).**
   Edge refuses a pool map whose pool ends in `/traces` or `/logs` with 503 for every signal, and
   this Worker, which reads pool maps through edge's `poolMap`, refuses that tenant's reads with
   503 as well (`stack/README.md`, "Through the gateway"). The comment on `signalOfShard` in
   `src/shards.ts` ("edge allows such a base pool today") is now stale; `src/` was not edited for
   this. Was: **`edge/` (or wherever pool names are checked): no base pool name ending in
   `/traces` or `/logs`**, while shards are told apart by name for shards of a release before D63, which
   ignore `signals` (`signalOfShard`). Such a pool would have its metric shards classified as span
   shards: their reads would be refused by the header check (503), never misread. Unneeded once
   every shard running answers `signals` (then `query/` chooses by the filter alone).
3. **`deploy/`**: `QUERY_SIGNALS` on `viz-query` after 1, and with `INGEST_SIGNALS` (D63: not in a
   deployment whose publisher does not read these tables yet). Still open: what remains before
   either flag is set in production is listed in `deploy/README.md` ("Needed changes in
   components", stage 3), and "What remains before the flag" above.
4. **Done by `shard/` (D72), and taken in here (2026-11-19).** The shard records each span and
   log batch's time bounds at append and skips batches outside a read's range; this Worker sends
   the range ("The tail"), with the two corrections the review of D72 asked for (m-2, m-3). Was:
   **`shard/` (review m-3)**: time bounds per span and log batch, kept at append.
5. **Done by `deploy/` (2026-11-26).** Was: **the gateway (`deploy/gateway/`, review m-4)**: route `GET /api/echo` to viz-query, exactly,
   like the other Tempo paths (this Worker answers it behind `QUERY_SIGNALS`).

## Needed changes in other components

Nothing outside `query/`, `engine/wasm-query/`, `engine/query` and `engine/promql` (an
additive, tested hook: `EvalHooks`) was edited. These are for their owners.

1. **Done by `ledger/` (was: "the order of files is text order").** The ledger now assigns
   every file a precedence and `plan` lists files in it (contracts/ledger.ts `LiveFile`,
   design D22). This Worker follows it (`inPrecedenceOrder`) and no longer derives an order
   from keys (`byPrecedence` is gone). Nothing left here.
2. **`engine/storage`: a sample budget inside `select`, row-group reads by key range, and a
   series-only read.**
   - A budget inside `select`, so that a selector is abandoned while rows are gathered and
     not after (today one selector's matching samples, one part's under split execution,
     are materialised before any limit can fire). With it, `maxScanSamples` could go, and
     a split leaf would stop inside a reader's `select` instead of after its extract.
   - `select` over a file given as footer plus the row groups a key range needs, and
     flush/compaction files whose row groups are cut by `series_id` within a metric (the
     sort order already is `metric_name, series_id`). Then a split part would read and
     decode only its key range of each file instead of every file whole (today each file
     is read and its `series_id` column decoded `L` times; "Measurements"). The split key
     is already a `series_id` range for every query whose argument cannot change labels.
   - A series-only read for the label endpoints and the cardinality report.
     `engine/query/src/catalog.rs` reads `metric_series` files as `contracts/TABLES.md`
     defines them in the meantime; a format change there must be made in both places.
3. **Done by `shard/` (D48) and used here since 2026-11-19 (D54).** Was: `tailRead` needs paging and a filter. Measured, this is the first wall at
   high cardinality** (CARDINALITY.md): ten minutes of 100,000 series at 60 s is 20.2 MB of
   tail, and every query, label call and cardinality report of that tenant was refused by
   `maxFetchBytes` until a flush. In steady state a tenant's tail is about its shards times
   up to one 4 MiB seal (modelled), so a tenant spread over more than four to eight shards
   cannot query at all. A tenant may hold up to 64 MiB in
   a shard (`tenantMaxBytes`), and one RPC message is limited to 32 MiB: a tail above
   that cannot be read at all (the query fails with 503). It needs a `maxBytes` and a
   continuation, and a time-range and series-key-range filter: split execution now cuts
   the tail by key range at the coordinator (`splitTails`), which a shard could do for
   each leaf directly. Today the whole tail is returned and counted against
   `maxFetchBytes` whatever the query's range.
4. **`shard/`: a way to read "the current stream from sequence 0"** without first asking
   for the incarnation. The coordinator calls `tailRead(tenant, 0, 0)` and uses the
   `incarnation_mismatch` answer to learn it, which costs a second call for every stream
   the ledger has not registered. (`describe` returns more than a reader should see.)
5. **`ledger/`: one `plan` call for both tables** (one version by construction, half the
   calls), accepting several ranges, and paged or index-free above a size (spike S4: a
   plan is 0.8 KB per file because each entry carries its index fragment). A 7-day split
   query lists about 4,000 files.
6. **`edge/`: move `auth.ts` and `poolMap` to a shared place.** The query Worker imports
   them from `../edge/src` as instructed; `route.ts` pulls `batch.ts` into the query
   bundle's dependency graph, and edge's in-memory caches (60 s for keys) become the
   query Worker's revocation delay without edge knowing it has a second user.
7. **`design/`**: the decisions listed below, and DESIGN §6.2 updated to what is built
   (leaves pull their rows from readers; partials are not Arrow IPC; exact aggregations).
8. **`engine/wasm`**, **`app/`**: none.

## Contract issues

Traces and logs (2026-11-19): `contracts/engine.ts` gained, in a change of its own, the TraceQL
and LogQL result shapes and the span and log operations of the engine (`SignalEngine`), additive.
`contracts/ledger.ts` was widened by the write side's engineer the same day (`Table` names
`spans`, `trace_index`, `logs`; `dataKeyPrefix`); `src/signals.ts` uses it. The tail read's
signal field is in `shard/src/tail.ts`, with the rest of the shard's RPC (item 5 below). Before that, for metrics,
`contracts/` was not edited.

1. **`contracts/engine.ts` has no place for the read path's needs**: errors with a type,
   limits, statistics, `plan`, the metadata calls, `parseSelectors`, `scanRows`. The list
   is in `engine/wasm-query/README.md`. `Engine` is now implemented by two modules.
2. **File precedence: resolved.** The contract now gives every live file a precedence
   and `Plan.files` comes in that order (contracts/ledger.ts, TABLES.md, D22); this Worker
   follows it. (It used to depart from "the later key wins" on purpose.)
3. **`contracts/TABLES.md`, object keys**: the read path now parses flush-file keys for
   the sequence range. Compaction keys have another shape (`L{level}-{span}-{inputs16}-
   {hash8}`), which is only described in `compact/`; `TABLES.md` gives one format.
4. **`ScanInput.tailBatches` "in sequence order"** is defined within one shard. This
   Worker concatenates shards in name order, each in sequence order. A series lives on
   one shard, so it matters only after a pool-map change.
5. **The tail read is not in `contracts/`.** Its size bound, filter and pages (D48) are
   defined in `shard/src/tail.ts` and `shard/src/shard.ts` (`TailReadOptions`, `TailPage`,
   `page_limit`, `splitKeyRange`), which this Worker imports (types, `splitKeyRange`, the
   constants, and since the review of D54 `compileFilter` and `filterBatch`, applied by a part
   to a rolled-back shard's whole answer; the tests use them as the oracle for `tailFilter` and
   `cutById`). The closest faithful thing was done: nothing is redefined here. It belongs in
   `contracts/` with the rest of the shard's RPC. A part's end is fixed with `Shard.describe`
   (`nextSeq − 1`), which the shard documents "for the ledger, for tests and for operators":
   `page_limit` carrying `through` would be the contract's way (D54 alternative (f)).
6. **`FileEntry.index` is "opaque to the ledger"** and now has a second reader besides
   the engine's `select`: the planner, through `scanRows`. It is still only read inside
   the engine.
7. **Design §6.1 says index objects are fetched separately**; the ledger returns them
   inline (spike S4 found the cost). The Worker uses them inline.
8. **`unsupported` and the 401/403 envelopes are not Prometheus'.** Prometheus has no
   `unsupported`, `unauthorized` or `forbidden` error type. The statuses are the
   standard ones; a client that switches on `errorType` sees three values it may not
   know.

9. **`contracts/engine.ts` has no split execution**: `splitPlan`, `extract`,
   `splitTails`, the gathering session, `mergeJson` and the cardinality calls are in
   `engine/wasm-query/js/index.ts` only.
10. **The cardinality report reads `metric_series` directly** (`engine/query`
    `catalog.rs`), as `contracts/TABLES.md` defines the table; storage has no
    series-only read.
12. **Closed 2026-11-19, contract first (review r2, R2-m2): ABI 8.** `contracts/engine.ts` was changed and
    type-checked in every component that imports it before any code: `SignalBudget`'s widened
    meaning, `lqLabels`' budget, `tqExtent`'s `ranges`, `tqFilePlan`'s `ranges`, and `maxSpans`
    counting rows held. All additive (optional). The binding's `QueryEngine` no longer redeclares
    the span and log operations.
11. **Closed 2026-11-19: `contracts/engine.ts` has `SignalBudget` and the budget argument** (the text below was applied as written). Was: **`SignalEngine` has no budget or bound** (2026-11-19, D62, the review's M-1 and M-2).
    `contracts/engine.ts` was being edited by another builder, so it was not changed here; the
    binding (`engine/wasm-query/js/index.ts`) adds an optional last argument, `SignalBudget`, to
    the span and log operations, and its `QueryEngine` declares them with it. The change the
    contract needs, in a commit of its own (additive: a caller of today's shape still works):

    ```ts
    /**
     * What a span or log call may hold, and (traces) which spans are its data (D62).
     * `maxBytes`: bytes of decoded rows, metric series and the answer the call may hold, as the
     * engine counts them (a resource once per distinct resource; an answer four times its
     * length); past it an `execution` error whose limit is `max_decoded_bytes`. Default: the
     * engine's (32 MiB). `bound`: a span whose start lies outside `[lo, hi]` (nanoseconds,
     * inclusive) is not part of the call's data and is dropped before de-duplication; `tqExtent`
     * counts only fragments that overlap it and tail spans that start in it, and cuts the hull
     * and hours to it. Default: all time.
     */
    export interface SignalBudget {
      maxBytes?: number
      bound?: { lo: bigint; hi: bigint }
    }
    ```

    and in `SignalEngine`, a last parameter `budget?: SignalBudget` on `tqExtent` (its `bound`
    only), `tqSearch`, `tqMetrics`, `tqTrace`, `tqTags`, `tqTagValues` (`maxBytes` only) and
    `lqQuery` (`maxBytes` only); and in the comment above `SignalEngine`, "`maxSpans`/`maxRows`
    bound the rows decoded" becomes "bound the rows held (a span outside `bound`, or a log row
    no selector reads, is not held); `budget.maxBytes` bounds their bytes". Then the
    redeclarations in `QueryEngine` go.

9. **The write path (`edge/`, `flush/`, `contracts/`): somewhere to keep metric metadata**
   (type, unit, help from Remote Write metadata and OTLP descriptions), for
   `/api/v1/metadata` and the MCP server's `describe_metric`.
10. **`engine/storage`, `compact/`: series-level pruning** (CARDINALITY.md, "What is left",
   2): row groups or pages by `series_id` range within a metric, so a selector on a few
   series of a high-cardinality metric reads only their rows, and a split part only its
   key range.

Written in `design/DECISIONS.md` on 2026-11-19: **D31** (split execution as built, with
leaves counted by samples and by series) and **D32** (read-side cardinality: exact counting
with caps sized to the isolate; no sketch yet). Not yet written there:

Decisions made here that belong in `design/DECISIONS.md` (not written there: `design/`
was out of bounds): a second WASM module for the read path; the fetch cap of 16 MiB and
the scan cap; leaves return bytes and the coordinator evaluates (for queries that do not
decompose); the cache key is the object key; 503 after three refusals per shard.
New with split execution, each with its alternative:
- **Aggregations are exact and order-independent everywhere** (one place included), so
  that a split result is byte-identical to one place; the alternative, shipping every
  series' values to the coordinator, is not compact, and keeping Neumaier sums cannot be
  exact under a different order. Would change if Prometheus-identical last bits matter
  more than split-invariance.
- **Split by series key, readers pull for leaves** (each part's leaf asks readers for its
  rows of every file group); alternatives: each leaf reading every file itself (six
  reads in flight per object: about 100 sequential waves for a day of flush files), or
  readers shuffling through the coordinator (all rows through one isolate). Would change
  with row-group reads by key range.
- **Split only above `splitAboveSamples`**: one place is cheaper below it.
- **The tail is cut by part at the coordinator** and sent to the owning leaf (exact for
  I17); the alternative, the coordinator evaluating the tail's contribution itself, is
  wrong for windows that straddle lake and tail.
- **Per-leaf budgets are shares of the query's, each at most one isolate's
  `maxSamples`**; a leaf over its share stops while gathering and is run again once with
  what the others left; refused when the counts prove the query over.
- **Cardinality counting is exact with caps**, not HyperLogLog: zero error below the
  caps, a refusal above.

## Known risks

- **A split answered 503 leaves its other parts running** (2026-12-05). When one part fails twice
  the coordinator answers at once; the other parts' leaves and their readers finish their work for
  nobody, reading R2 and filling the Cache API. Not a wrong answer (their results are dropped, and a
  cached copy is the bytes its content-hashed key names), but wasted reads under failure. A test
  that deletes an object of a world another test still reads could be answered from such a copy;
  that was first blamed for the missing-file test's CI failures, wrongly (see "Verification").
  Not cancelled; not measured on Cloudflare.

- **A request's lease is ended by its end, its abort signal or its deadline** (review of D81 r2,
  N-1). Shown in local workerd: a timeout and a client abort (with `enable_request_signal`) leave
  nothing held. Not shown: whether a client that leaves the **gateway** aborts the query Worker's
  request across the service binding; if it does not, that request's bytes and sessions are held
  until its deadline plus one second (30 s at the default `timeoutMs`), not for the isolate's life.
  The **leaf's** gathering sessions keep their own gate (`leaf.ts`, a count decremented in
  `finally`) and were not probed for the same exposure; a Durable Object's handler is expected to
  run on when its caller goes away (training knowledge), which would make it safe.
- **A query in many waves can keep losing the reservation race** (r2 N-5's observation): a
  reservation that does not fit beside others is refused at once with a retryable 503, which can
  come after waves were fetched; the retry repeats the whole query. Under steady load of smaller
  queries a long one may not get through (liveness, not a wrong answer). Not measured.

- **Traces and logs are tested against fixtures from one generator** (edge's corpus, three
  seeds, a few hundred spans and about a thousand log rows each), the review's inputs and a
  seven-trace completeness corpus; memory was measured on generated data whose resource shape is
  training knowledge. The byte budget's charges were set at or above the measured growth of WASM
  memory for those shapes; a shape whose overhead per string is larger (many tiny attributes,
  deep arrays inside "other" values, histogram metrics) could hold more than it is charged. The
  128 MB isolate model is modelled, not measured on Cloudflare.
- **The margin's reads are not measured on Cloudflare.** A trace query reads `trace_index` over
  its window and four more hours by default; for a tenant with many span shards and
  uncompacted recent hours that is tens of extra R2 reads (modelled). If it costs too much the
  default goes down (a tenant can set `traceMarginMs`, 0 being the window-only answer).
- **The engine's charge is an estimate, not an allocator count.** Every structure is charged before
  it is made, at or above the growth measured on the shapes tested (the native tests count the heap
  around each call; "Memory"), but one row is decoded before it is charged (up to edge's 256 KiB
  entry limit), a shape whose overhead per string is larger could hold more than it is charged,
  and LogQL's vector operations are charged by an estimate (their inputs' size once more per
  operation, twice for `label_replace`), not counted. The constant above the budget and the inputs
  was measured under 12 MiB in WASM; it is modelled for a real isolate until the trial.
- **The margin's ceilings** (measured here, not on Cloudflare): a one-minute search in a window
  that ended two hours or more ago is refused at about 72 traces a second (the ids after the
  window); a tenant whose long traces have pieces in many flush units of the margin reads those
  units, and is refused with a text that says so. The extent call decodes `trace_index`'s id and
  time columns up to three times (0.4 to 1.6 s here at 6 to 72 traces/s, Node; Cloudflare's CPU
  not measured).
- **Charges leave little room for answers at the caps.** At 18,000 realistic spans (30.6 MiB
  charged) an answer of more than about 0.7 MB (charged four times) is refused: a three-quantile
  query by span name over an hour at 15 s was charged 35.8 MiB and is refused at the default
  budget. Before, the same answer was charged after it was written, and refused too.
- **Shards are told apart by name** while shards of an earlier release (no signal filter) may
  answer: a metric pool named `…/traces` or `…/logs` would have its reads refused (never misread);
  since stage 3 edge refuses a pool map naming one, so such a pool is neither written nor read.
- **A trace longer than the margin** is answered from its spans that start within the margin
  of the window (D62): deterministic, the same with pruning on or off, but not the whole trace.
- **Tempo compatibility of trace by ID** rests on Tempo's documentation and Grafana's
  documented trace JSON (`batches`, base64 ids); no Tempo client was run against it.
- **A span or log tail held mostly by one of its signal's shards is read in two rounds** (one
  budget shared in equal parts first, review of D54 M-2): one more shard call per such read, one
  after another in the second round. Measured only in the test's world (two shards), not timed.
- **A part's rest is not checked by signal at the part.** The coordinator checks every batch it
  reads by its header (D62); a split part reads the rest of a metric shard's tail with a key range,
  and the shard's filter (or, for a shard rolled back since the coordinator's read, the part's
  copy of it, review m-2) keeps nothing of a span or log batch under a key range: such a batch
  would be passed over at a part, not refused. A metric-named shard never holds one (D57; edge
  refuses pools that would blur the names, D66); a header check of the parts' rests would cost
  nothing and is not built.

- **The series estimate is coarse.** It counts whole row groups of the series files, so for
  a small metric among large ones, or a selector that matches a few series of a large
  metric, it is high and the query is split more than it needs (measured: `sum(rate(m{instance="x"}[5m]))`
  over 100,000 series used 7 leaves and 98 reader calls, where the rule before used 5 and
  70). It is low when a shard's segments are shorter than one scrape interval; the query
  is then refused by the per-leaf budget as before. A re-split from the leaves' own counts
  is the fallback if that happens in production (D31, alternative (d)).
- **The series estimate costs CPU at the coordinator** quadratic in a shard's files in the
  worst case: measured here in Node (load average 19), 2 ms for 2,000 ten-minute files on
  one shard and 207 ms for 10,000 (only reachable near `maxQueryFiles`, 20,000). A window on
  the files' longest span makes it linear; not done after the mutation run.
- **The plan-only endpoint does not read the tail**, so its `leaves` can be lower than the
  query's (the tail's bytes count towards a split's samples) and it cannot say that the
  tail is over `maxFetchBytes`.

- **Split execution reads every file once per part.** With whole-file reads of
  ten-minute flush files, `L` parts mean `L` reads of each file (Cache API hits after the
  first) and `L` decodes of its `series_id` column. Reader calls to one leaf object share its
  six connections (measured on Cloudflare, `spikes/s34-object-calls/`), so they go one after
  another: 16 calls of six small reads each took 2.1 s where one takes 0.15 s. See "Measurements"
  and "Needed changes", 2.
- **Leaves share an engine instance per isolate** (`leafEngine`, separate from the
  coordinator's): a split leaf's gathering session lives in it, so it is never reset
  while a session is open, and a trap in one call (it drops the instance) fails every
  open session in that isolate, which their coordinators retry once.
- **One isolate evaluates a query that does not decompose.** Everything such a query reads is in the coordinator's memory
  twice. The limits keep one query within about 86 MiB in the worst case and the isolate
  budget keeps a burst from adding up, but those are arguments from two measurements,
  not a soak test, and an isolate over 128 MB can end other requests in it (spike S2).
- **Materialise, then refuse.** Below `maxScanSamples` a query can still decode up to
  3 M samples and then be refused by `maxSamples` (measured: 76.7 MiB, 580 files read
  for nothing). The fix is in `engine/storage` ("Needed changes", 2).
- **The scan bound is loose for large row groups.** It counts whole row groups. For
  ten-minute flush files it is tight; for a compacted day file, a one-hour query's bound
  is the day's rows for that metric, and the query may be refused although it would load
  a twenty-fourth of them. Range reads by row group and smaller row groups fix that; so
  compaction, as it is, can make queries fail that worked on uncompacted files.
- **Compacted files were never read by these tests.** The fixtures are flush files.
  `byPrecedence` puts compaction outputs before flush files, which is right when
  compaction only merges older files, and unverified here.
- **The tail at the coordinator.** A filtered tail is held there for one place and for a
  split, at most `maxFetchBytes` over all shards (one budget, since the review of D54), and cut by
  part in JavaScript, each batch let go as it is cut. The JavaScript heap this takes is not
  reported by any header (only the engine's WASM is); it is measured from outside the process in
  "Measurements". The isolate's byte budget (`ISOLATE_BUDGET_BYTES`) counts lake bytes only, so
  concurrent queries with large tails are not held back by it.
- **The parts' scans of a shard's tail** are bounded (`maxTailReadParts`) and timed locally, not
  on Cloudflare; the bound is a judgement from the local time per scan, not from a measured append
  latency (D54, "Would change if").
- **Local simulators.** R2, KV, the Cache API, Durable Object eviction and RPC limits
  are miniflare's. The six-connection limit is not simulated at all: the tests prove the
  coordinator never asks a leaf for more than six reads, not that six is what the
  platform allows. Whether a Cache API read inside a Durable Object spends from the
  same budget is unknown.
- **One script hides binding mistakes** (as in `stack/`): the production `script_name`
  bindings have never run.
- **A query that times out keeps working in the background.** The client gets 503
  `timeout` at the deadline, but the request's fetches and its engine call run on until
  the next deadline check (between ledger reads, leaf rounds and before evaluating),
  holding their share of the isolate's byte budget until then.
- **Test hooks are in the production module** (`hooks` in `coordinator.ts`): empty
  unless a test sets them, and reachable only by code inside the Worker.
- **The label endpoints over all time** read every file of the tenant, or are refused
  by the limits. Grafana sends `start` and `end`; a client that does not may get 422.
- **Injected failures print errors.** The fence tests make leaves fail on purpose; the
  runtime logs those exceptions while the tests pass.
- **Edge and the engines changed while this was built.** The last full run (62 passed,
  22:27 UTC) was against these sources, fingerprinted before and after it (the first 16
  hex digits of the SHA-256 of each tree's files concatenated in path order): `edge/src`
  `dde7320deef5980e`, `shard/src` `7a7fb509988cc335`, `ledger/src` `57a9e39060010934`,
  `flush/src` `e2054f5d15d581aa`, `engine/wasm/js` `58e4ed5622b05972`,
  `edge/test/helpers.ts` `5166bc3e078a7bf5`, `engine/wasm/test/vzb1.ts`
  `b2bb54353d668f33`, `app/src/api` `5f2442f7c1b97d4f`. The tests import the last three
  as helpers; a change to them can break this suite without a change here.