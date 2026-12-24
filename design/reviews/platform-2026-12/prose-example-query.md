# Worked example: `query/README.md` at the target

An example for the review beside it (`prose.md`), not a change: `query/` is untouched. It rewrites the third
longest README of the repository to the proposed form.

| | Now | Rewritten |
|---|---:|---:|
| `query/README.md` | 2,861 lines, 42,545 words | 236 lines, 2,852 words |
| `query/READ-PATH.md` | | 228 lines, 2,613 words |
| `query/SIGNALS.md` | | 157 lines, 1,760 words |
| `query/CARDINALITY.md` | 362 lines | not rewritten here; its budget is 250 |
| `evidence/query/README-until-2026-12.md` | | the old file, moved whole |

It was written from the code at c98a86f, not by shortening the old text: every limit, status, header and file name was
read in the source, and what the old text says was kept only where the code agrees. Numbers that nobody can check in the
code (times on Cloudflare, memory) are the old file's, with the kind of each number kept.

Four parts follow: the three files, each under a line that names it, and a table that says where every section of the old
README went. Links between the files work once they are in `query/`.


<!-- ======================================================================= -->

**File: `query/README.md`**

<!-- ======================================================================= -->

# Query

The read path. A Worker that answers questions about one tenant's data over three HTTP APIs:
Prometheus' for metrics, Tempo's for traces and Loki's for logs. It reads the tenant's Parquet files
on R2 and the rows its shards have not flushed yet, and gives one answer over both. All three APIs
are on in production.

```
 client ─► query Worker ─plan───► engine (WASM)      which series, which times; one place or split
               │ ─plan───────────► Ledger             the live files and each shard's watermark, at ONE version
               │ ─scanRows───────► engine             which files to skip, how much would be decoded
               │ ─tailRead───────► Shards             the rows above each watermark, filtered, in pages
  one place:   │ ─read───────────► Leaf pool ──► R2   at most six reads a leaf, through the Cache API
               │ └ evaluate ─────► engine             the query, over files and tail
  split:       │ ─evaluate───────► split leaves       each owns a range of series and gets its part of the tail
               │                     ├ extract ─────► other leaves ──► R2: its rows, at most six files a call
               │                     └ evaluate ────► partial results
               └─ merge ─────────► engine             one answer from the partial results
```

Words used here: the **lake** is the Parquet files; the **tail** is the rows a shard has
acknowledged and not yet put in the lake; a shard's **watermark** is the last sequence number the
ledger knows to be in the lake; a **leaf** is a Durable Object without state that reads files for a
query. The others are in the glossary of `design/DESIGN.md`.

## Run and test

Needs Node and Rust with the `wasm32-unknown-unknown` target. No account and no key.

```
(cd ../engine/wasm && ./build.sh)          # the write path's engine: the tests flush through it
(cd ../engine/wasm-query && ./build.sh)    # the read path's engine
npm install && (cd ../edge && npm install) # the fixtures are written with edge's packages
tools/gen-signal-fixtures.sh               # span and log fixtures (git-ignored; builds a native example)
npx vitest run --maxWorkers=2              # everything, 2 to 6 minutes
npx vitest run test/fence.test.ts          # one suite
npx tsc --noEmit
```

The tests run in the Workers runtime with edge, the shard, the ledger and flush in the same script
(`test/stack.ts`), so a test writes through the real write path before it reads. Some make a leaf or
a shard fail on purpose: the exceptions they print are expected.

- `node ../app/real/stack.mjs start`, then `seed`, runs the whole platform locally with data in it
  (`app/README.md`); no account is used.
- `npm run measure` runs the local benchmarks; `npm run measure -- test/tail.bench.ts` runs one.
- `node tools/mutants.mjs` breaks this Worker on purpose, one change at a time in a scratch copy,
  and expects a test to fail for each. Run it when you change what a rule below protects.
- `node tools/gen-fixtures.mjs` is needed only when the workload or the table of queries changes.

## How it works

A query does these things in this order. The order is what makes the answer complete.

1. **Who is asking.** The API key names the tenant. Nothing else in the request can.
2. **What it reads.** The engine lists the series selectors and their time ranges. `1 + 1` reads
   nothing.
3. **One version of the ledger.** The Worker asks for the tenant's live files and watermarks. A
   query that needs two tables asks twice and starts again if the version moved between the answers.
   Only then does it touch a file or a shard.
4. **What it can skip.** Each file's index (row groups with their names, times and series ids) comes
   with the ledger's answer. Files and row groups that cannot matter are not read.
5. **Whether it fits.** Limits on files, bytes and rows are checked from those numbers, before
   anything is fetched.
6. **Reading.** Files come through the leaf pool and tails from the shards, in parallel. A shard
   that has moved on since step 3 refuses, and the query goes back to step 3.
7. **Evaluating.** The engine runs the query over files and tail together, in this Worker, or a
   large query that can be cut is **split**: up to 32 leaves each evaluate a range of the series,
   and the Worker merges what they return.
8. **Answering**, with what it cost in `X-Viz-…` headers, errors included.

A query that cannot be answered completely is refused. There is no path that returns part of an
answer: a missing file, a shard that refuses or a leaf that fails twice is a 503, and a query over a
limit is a 422 that says what would help.

More, each with what it assumes and what it costs:

- [READ-PATH.md](READ-PATH.md): planning, the leaf pool, the tail and its fence, split execution,
  memory.
- [SIGNALS.md](SIGNALS.md): traces and logs, which need a margin around the window and their own
  caps.
- [CARDINALITY.md](CARDINALITY.md): metrics with 10,000 to 1,000,000 series.

## The API

Send an API key that has the `read` scope as `Authorization: Bearer viz_…`, or as the password of
Basic authentication. Grafana can read it with its Prometheus, Tempo and Loki data sources; the last
two have been run against it (Grafana 12.3), the first has not.

| Path | What it answers |
|---|---|
| `/api/v1/query`, `/api/v1/query_range` | PromQL, now or over a range |
| `/api/v1/labels`, `/api/v1/label/<name>/values`, `/api/v1/series` | names, values and series; with no `start` and `end`, over all time |
| `/api/v1/status/tsdb`, `/api/v1/status/cardinality` | which metrics and labels have the most series: Prometheus' shape, and viz's own with churn |
| `/api/v1/plan` | what a PromQL query would read, whether it would be split, and the refusal it would get. It reads the ledger only, so the tail is not counted |
| `/api/v1/status/buildinfo`, `/api/v1/metadata` | fixed answers; metadata is always `{}` |
| `/api/traces/…`, `/api/search…`, `/api/metrics/…`, `/api/echo`, and `/api/v2/` for traces and tags | Tempo's API ([SIGNALS.md](SIGNALS.md)) |
| `/loki/api/v1/…` | Loki's API ([SIGNALS.md](SIGNALS.md)) |
| `/healthz` | no key needed |

Parameters follow the API they belong to: for Prometheus' paths, times are Unix seconds or RFC 3339,
durations are seconds or `1m30s`, and a POST form is merged with the URL. `limit` cuts the sorted
list and adds a warning. Sample values are never turned into JavaScript numbers, so none loses
precision.

| Status | `errorType` | When | `Retry-After` |
|---|---|---|---|
| 400 | `bad_data` | parse errors, bad parameters, more than 11,000 steps | |
| 401, 403 | `unauthorized`, `forbidden` | no valid key; a key without `read` | |
| 422 | `execution` | the query fails as PromQL defines, or is over a limit | |
| 422 | `unsupported` | valid, and not implemented by the engine | |
| 500 | `internal` | a corrupt file or batch, or an engine that does not load | |
| 503 | `unavailable` | the answer would not be complete, or this isolate is full: retry | 1 s; 5 s when a component's storage is newer than this release; 30 s when the tenant's limits record is invalid |
| 503 | `timeout` | the tenant's time limit, or the `timeout` parameter, which can only lower it | |

Prometheus' paths answer errors in Prometheus' envelope; Tempo's and Loki's answer plain text.
`unsupported`, `unauthorized` and `forbidden` are viz's own types: Prometheus has no such
`errorType`.

**Settings** (`wrangler.jsonc`): `QUERY_SIGNALS` (`traces`, `logs` or both: which of those paths
answer; without it they are 404), `QUERY_LIMITS` (below), `LEAF_POOL_SIZE` (32), `FILE_CACHE_TTL_S`
(3600), `CORS_ORIGINS` (the browser origins allowed: a listed origin is echoed, never `*` and never
with credentials; a preflight needs no key), `CELL`, `DEFAULT_POOL`.

## Limits

A tenant's limits are the defaults (`DEFAULT_LIMITS` in `src/config.ts`), overlaid by
`QUERY_LIMITS`, overlaid by `limits:<tenant>` in KV. The four trace and log fields that control's
settings page writes (`trace_query_max_spans`, `trace_query_max_bytes`, `log_query_max_rows`,
`log_query_max_bytes`) can only lower them. A record with an invalid value refuses the query rather
than guess. Records are cached for 30 seconds.

| What is bounded | One place | Split over leaves |
|---|---|---|
| time | 30 s (`timeoutMs`) | the same |
| files; bytes read, tail included | 2,000; 16 MiB (`maxFiles`, `maxFetchBytes`) | 20,000; 512 MiB (`maxQueryFiles`, `maxQueryFetchBytes`) |
| samples the files may hold | 3,000,000 (`maxScanSamples`) | 100,000,000 (`maxQueryScanSamples`) |
| samples loaded; series loaded | 2,000,000; 20,000 (`maxSamples`, `maxSeries`) | that per leaf, up to 64,000,000 and 640,000 (`maxQuerySamples`, `maxQuerySeries`) |
| points in the answer; series × steps of one selector | 500,000; 1,000,000 (`maxOutputPoints`, `maxStepPoints`) | 500,000; 1,000,000 per leaf |
| query text; nesting; steps | 16 KiB; 100; 11,000 (`maxQueryBytes`, `maxDepth`, `maxSteps`) | the same |
| series listed by the label endpoints | 200,000 (`maxMetadataSeries`) | the same |
| series and label pairs counted by the cardinality report | 1,000,000 and 400,000 (`maxCardinalitySeries`, `maxCardinalityPairs`) | the same |
| spans, log rows or decoded bytes held | 18,000; 30,000; 32 MiB (`maxSpans`, `maxLogRows`, `maxDecodedBytes`) | traces and logs are never split |

A query that can be split is split above 1,500,000 samples (`splitAboveSamples`), 15,000 series
(`splitAboveSeries`), or what one place may read. Why the numbers are these:
[READ-PATH.md](READ-PATH.md), "Memory".

## Where things are

| Place | What it holds |
|---|---|
| `src/index.ts` | routes, the key check, CORS, errors, the `X-Viz-…` headers (`COST_HEADERS`) |
| `src/params.ts` | Prometheus' parameters |
| `src/config.ts` | settings and limits |
| `src/coordinator.ts` | a metrics query from plan to answer: `snapshot`, `fetchFiles`, `readTails`, `gather`, `runSplit`; the cardinality report. Its `hooks` are for tests and empty in production |
| `src/leaf.ts` | the `Leaf` object: read files, extract one part's rows, evaluate one part |
| `src/tail.ts` | reading tails: the filter, the pages, the shared byte budget, the cut by series |
| `src/meta.ts` | the label endpoints when they are counted over leaves |
| `src/signals.ts` | a trace or log query from plan to answer |
| `src/sigroutes.ts`, `src/sigparams.ts`, `src/otlpproto.ts` | Tempo's and Loki's routes, parameters, and a trace as protobuf |
| `src/shards.ts` | which signal a shard holds, and the check that a tail read got only that signal |
| `../engine/wasm-query/` | the engine and its binding: PromQL, TraceQL and LogQL over files and tails |
| `test/*.test.ts` | one file per property; the names below say which |
| `test/review-*.test.ts` | reproductions of defects that reviews found |
| `CLEANROOM.md` | the public documentation the Tempo and Loki endpoints were written from |

## Rules you must not break

| Rule | What goes wrong otherwise | Test |
|---|---|---|
| The tenant comes from the API key and from nothing else | one tenant reads another's data | `isolation` |
| Read the ledger first, every table at one version, then files and tails | rows flushed in between vanish without an error | `fence` |
| A shard that refuses, a missing file, an unknown status: re-plan, then 503; never "no rows" | an incomplete answer looks complete | `fence`, `tail` |
| Files go to the engine in the ledger's precedence order | an old value overwrites a new one | `leaves` |
| The answer is the same wherever the rows are: tail, lake or both; one place or split; pruned or not | flushing or load changes a graph | `invariance`, `split`, `pruning` |
| At most six reads and 24 MiB a leaf call | reads queue behind each other; an answer over 32 MiB cannot be sent | `leaves` |
| Every tail batch's signal is checked by its header | span bytes read as metrics | `signals` |
| Memory for spans and logs is charged before it is used | one query takes the isolate, and other requests with it | `memory` |
| What a request holds (bytes, engine sessions) ends with the request, however it ends | an isolate that refuses every query until it is replaced | `review-d81-r2` |
| Tempo and Loki: work from public documentation only | the licence (`AGENTS.md`, "Licensing") | |

## Not built

| What | What happens instead | Who notices |
|---|---|---|
| Splitting trace and log queries | over a cap they are refused (422) | user |
| Splitting `quantile` and `absent` over raw series, operators between vectors below an aggregation, and aggregations inside subqueries | they run in one place, under its limits; there is no larger machine to send them to | user |
| Keys that see only some labels; OAuth tokens on this API | a key with `read` sees its whole tenant | operator |
| Where a query's syntax is wrong | the message names no line or column | user |
| Metric metadata (type, unit, help) | `/api/v1/metadata` is `{}`: the write path does not keep it | user |
| Loki's `interval`, live tail, volume, patterns, index stats; Tempo's tag-based search and exemplars | 422, 404, or the parameter is ignored ([SIGNALS.md](SIGNALS.md)) | user |
| Prometheus' exemplars, native histograms, remote read, `/targets`, `/rules` (the ruler has that one), `lookback_delta`, `stats` | 404, 422, or the parameter is ignored | user |
| Control's metric limits (`query_max_series`, `query_max_samples`, `query_timeout_seconds`, `query_max_range_days`, `query_concurrency`) | stored and shown by control, read by nothing here | user, operator |
| A limit an operator can set that a tenant cannot replace | control's next save of the limits section overwrites it | operator |
| Caching results | only files are cached; the same query costs the same again | operator |
| Counts and latencies of its own queries | only the headers of each answer | operator |
| Skipping log row groups by the token filter that compaction writes | a line filter reads every row group of its streams and time | user |
| A version field on calls between the Worker and its leaves | needed before their format changes; today both are one script | developer |

## Known problems

| What goes wrong | When | Who notices |
|---|---|---|
| A search of the last hour, or `rate()` over spans for ten seconds, is refused | hundreds of thousands of spans in five minutes (measured on Cloudflare, S17) | user |
| A search of the newest seconds is refused | 22,500 spans a second or more: the unflushed batches pass 16 MiB (measured on Cloudflare, S19) | user |
| Trace by ID without `start` and `end` can be refused | long retention of files not yet compacted (modelled) | user |
| `/labels`, label values and `/series` refuse above 200,000 series even with a small `limit` | the cap is applied before `limit` | user |
| `/labels` and label values accept `match[]={}`; Prometheus answers 400 | always | user |
| A range query of exactly 11,001 points is refused, and a subquery at the top of a range query is a 422; Prometheus answers the first and gives 400 for the second | always | user |
| An hour of a compacted day can be split, or refused, although it needs a 24th of the rows | row groups are cut by series, not by time, so the whole day counts (reasoned from the layout, not measured) | user |
| Up to 3,000,000 samples can be decoded and then refused | a selector over `maxSamples` in files under `maxScanSamples` | operator |
| Split queries over a large tail scan each shard's tail up to 17 times, on the object that acknowledges writes | the effect on write latency is not measured on Cloudflare | operator |
| A query that times out, or a split that failed, leaves its other calls running | until their next deadline check; the engine has no clock, so a call inside it runs to its end | operator |
| A deleted key still reads for up to 60 seconds, a changed limit for 30 | caches in each isolate | operator |
| No test here reads a compacted file through this Worker | spans were, on Cloudflare (S17) | developer |

## Evidence

How fast it is: a query over unflushed rows took 223 ms at the median and 477 ms at the 99th
percentile (measured on Cloudflare, 2026-11-18, 200 queries one after another); trace by ID 0.34 to
1.3 s and short searches 5.2 to 9.5 s among 828,200 traces written in five minutes (measured on
Cloudflare, 2026-12-05). Everything else about time is local or modelled and says so where it is
stated.

The metric tests compare 69 queries for two tenants with a native reference
(`../engine/query/examples/reference.rs`), with the rows in the tail, half in the lake and all in
the lake. They check everything between HTTP and the evaluator; PromQL itself is checked in
`engine/promql`.

- `evidence/query/`: every verification run, measurement and disposition so far, by date.
- Spikes on Cloudflare: `spikes/s1-fanout-r2` (why leaves), `s10-signals-trial`,
  `s17-signals-volume` and `s19-signals-on` (traces and logs at volume).
- Decisions: D17 leaves, D22 precedence, D31 split, D32 cardinality, D41 series pruning, D54 the
  tail, D62 completeness and memory of traces and logs, D81 trace by ID and waves, D85 signal
  limits, D91 switching traces and logs on.


<!-- ======================================================================= -->

**File: `query/READ-PATH.md`**

<!-- ======================================================================= -->

# How a metrics query is read

For someone changing `src/coordinator.ts`, `src/leaf.ts`, `src/tail.ts` or `src/meta.ts`. The order
of the steps is in [README.md](README.md), "How it works"; this page says why each is done as it is
and what it costs. Traces and logs reuse the ledger, leaf and tail parts; what differs is in
[SIGNALS.md](SIGNALS.md).

## Planning

**One version.** `snapshot` asks the ledger for `metric_series`, then for `metric_samples`, over the
times the query reads. If `version` or `ledgerIncarnation` differ it asks for both again, five times
at most, then answers 503. The series files are asked for first because of what a flush between the
two would do: new sample files and watermarks read with old series files would drop every newly
flushed sample, with no error.

**What to skip.** The ledger returns each file's index fragment with it (`contracts/TABLES.md`). A
file is skipped when none of its row groups overlaps the times, or, when the query pins the metric's
name with `=`, when none can hold that name. A fragment that does not parse keeps its file.

**What to read of a file.** From the fragment the engine's `filePlan` names the row groups the query
needs and where the footer is. Ranges closer than 64 KiB are joined; a file whose ranges would cover
half of it is read whole, and so is one whose fragment does not say where the footer is.

**When that is still too much.** If the numbers say one place cannot run the query, and it selects
by more than the metric's name, the series files are read first and the engine resolves the matchers
against them (`samplePlan`). Only row groups that hold a selected series are then read, and the
estimates become exact. The choice between one place, split and refused is taken again with them.

**The scan bound.** The sum of the row counts of those row groups is the most samples the engine can
decode. It is checked before anything is fetched because the engine's own limit (`maxSamples`) fires
only when a selector's samples are already in memory: a file holds a sample in 2.5 to 4 bytes,
memory in 16 (measured here), so a limit on bytes alone lets a query grow fivefold before it is
refused.

**The order of files.** A sample written twice is won by the later file. The ledger gives every file
a precedence and lists them in that order; `inPrecedenceOrder` keeps to it, in one place and in a
split. Object keys do not sort that way (`…-10-…` comes before `…-2-…`), so an order derived from
keys gives wrong answers.

## The leaf pool

One request may have six reads in flight, and a Worker behind a service binding spends its caller's
six; a Durable Object has six of its own (measured on Cloudflare, `spikes/s1-fanout-r2`). So files
are read by a pool of `Leaf` objects, `leaf/<cell>/<n>`, 32 by default.

- `assign` packs the reads into rounds: one call a leaf a round, at most six reads and 24 MiB a
  call. A read starts at a leaf chosen by a hash of the query and the key, so concurrent queries
  spread.
- An answer over 32 MiB cannot cross an RPC, so a read above 16 MiB is cut into ranges.
- A read that returns another number of bytes than the ledger recorded fails the query.
- A leaf keeps nothing between calls. One that fails is retried once on the next leaf; twice is a
  503. Its first use costs a few hundred milliseconds (measured on Cloudflare), and nothing keeps
  the pool warm.
- The local runtime does not enforce the limit of six. The tests prove that no call asks for more,
  not that six is what the platform allows.
- An object the ledger lists and R2 does not have means the plan is older than a deletion: the
  ledger is asked again, three times at most, then 503.

**The file cache.** A leaf looks in the Cache API before R2 and stores what it read for
`FILE_CACHE_TTL_S` (an hour, so that erased data ages out). The key is the object's whole key, plus
the range. That is safe because keys carry a hash of the content, are written once, and name the
tenant. `placement: smart` asks Cloudflare to run the Worker near the bucket; its effect has not
been measured.

## The tail and its fence

The shards to ask are every slot the tenant's pool map names, and every shard the ledger has a
watermark for, so a shard that left the map is still read. They are asked only after the ledger has
answered, for the rows above its watermark.

| The ledger has | The shard answers | The query |
|---|---|---|
| a watermark | `ok` | uses the rows |
| a watermark | `stale_watermark`: a flush was recorded since the plan and rows were discarded | asks the ledger again and starts over |
| a watermark | `incarnation_mismatch`, the shard's stream is newer | asks the ledger again; if it still has the old one, reads the new stream from sequence 0 |
| a watermark | `incarnation_mismatch`, the shard's stream is older | asks the ledger again; refuses if it stays so |
| none | `ok` with nothing | nothing to read |
| none | `incarnation_mismatch` with a stream | reads that stream from sequence 0 |

Each shard, and each missing file, may send a query back three times; the fourth time is a 503.
Files already fetched are kept for the next attempt. Any other status (`invalid`,
`unsupported_version`, `schema_too_new`, one this release does not know, an `ok` without batches) is
a 503 at once.

**Only what is needed crosses.** Each read carries a filter that keeps at least every row the query
selects (`tailFilter`): its times, its metric names, and the `=` matchers that all its selectors
share. Regular expressions and `!=` are not sent. The engine applies every matcher again, so a
filter that keeps too much is harmless.

**One budget for all shards.** The tail may take what the files leave of `maxFetchBytes`, or all of
it in a split. `readShared` gives each shard an equal share, then lets those that need more use what
the others left, in name order, so whether a query fits does not depend on which shard answered
first. A page that does not advance the read is refused rather than asked for again.

**A tail that does not fit here.** A query that can be split by series is split, and each part reads
the rest of the tail itself, in its own range of series (`readRests`). The coordinator first fixes
the last sequence number to read on each shard, so that every part answers for the same moment. At
most 16 parts read rests (`maxTailReadParts`), because each read scans the shard's whole tail for
the tenant, on the object that acknowledges writes. A part whose tail is over its cap makes the
split run again once with more parts. Shards can cut only by series id, so a query whose split key
is something else is refused instead. The rest that a part reads is not checked for its signal: a
metric shard holds nothing else, and a batch of spans there would be passed over, not refused.

## Split execution

A query can be split when every selector is inside `sum`, `avg`, `count`, `min`, `max`, `group`,
`stddev`, `stdvar`, `topk`, `bottomk` or `count_values`, over an argument that works on one series
at a time. `X-Viz-Split-Reason` says why one was not.

**How many parts.** Enough that each holds three quarters of what one place may:

```
L = max( ceil((scan bound + tail bytes / 20) / (0.75 × maxSamples)),
         ceil( series estimate               / (0.75 × maxSeries )) )      from 2 to min(maxLeaves, pool)
```

Part `j` owns the series whose key is in `[j·2^64/L, (j+1)·2^64/L)`. All rows of a series reach one
part, from files and tail alike, so a `rate` window that spans both sees one stream. A split is not
free (every part reads its row groups of every file), so a query that fits one place runs there. The
series estimate counts whole row groups, so a few series of a large metric can be split more than
they need (7 parts where 5 would do, measured here). Working it out takes 0.2 s for 10,000 files
(measured here), and is only that slow near `maxQueryFiles`.

**Readers.** A split leaf asks other leaves to read and extract its rows, six files a call. A reader
fetches the row groups of its part's range of series ids and returns the rows as one batch.

**When the key is not the series id.** The key leaves out a label that the query removes, such as
`__name__`. A series that carries such a label has a key that differs from its id, and could be
missed. Two counts catch it: a reader that finds a series of its part outside its range reads what
was not covered (a *stray*); a reader that finds, in its range, a series that belongs to another
part reports it (*foreign*). If any part reports a foreign series, **or does not say**, the split
runs again with the series files chosen by name and time. Reading a missing count as zero gave a 200
without the series.

**Budgets.** The query may load `min(maxQuerySamples, L × maxSamples)`, shared over the parts. A
part stops as soon as it holds more than its share. If the counts prove the query over budget it is
refused; otherwise that part runs again once with what the others left.

**Results are the same as in one place**, to the last bit: aggregation sums are exact and do not
depend on order. A reader or a split leaf that fails is retried once on another leaf; twice is a
503.

**Cost.** Each file is read once per part, from the cache after the first. For 24 hours of 2,000
series at 15 s (11.6 million samples): 8 parts, 776 reader calls, 235 MiB of extracts between
leaves, 47 to 84 MiB of WASM memory a leaf (measured here), and 4.8 to 10.2 s on Cloudflare
(modelled; a day-long query on a stage would settle it). The range is wide because it is not known
whether calls to one leaf share its six reads. A series file with fewer than 100,000 series of a
metric is one row group, which every part reads whole.

## Memory

An isolate has 128 MB. In one place a query holds the fetched bytes twice (as they arrived, and
copied into the engine) and the decoded samples at 16 bytes each:

```
while loading    2 × 16 MiB + 3,000,000 samples (46 MiB)                               = 78 MiB
while evaluating 2 × 16 MiB + 2,000,000 samples (31 MiB) + the grid of steps (23 MiB)  = 86 MiB
```

That is why `maxFetchBytes` is 16 MiB and `maxScanSamples` 3,000,000. The largest seen was 76.7 MiB
(measured here). `maxScanSamples` is above `maxSamples` because the bound counts whole row groups.
These are sums over two measured queries, not a soak test.

Queries in flight in one isolate may hold 48 MiB of files between them. One that would pass that
while others run gets a 503 before it fetches; a query alone always runs. WASM memory never shrinks,
so an engine that has grown past 48 MiB is dropped once no live request has a session in it. The
bytes of tails are not in that budget.

What a request holds, bytes and engine sessions, belongs to its `Lease`. The lease ends when the
request is answered, is aborted, or is a second past its deadline. Whether a client that leaves the
gateway aborts the request here is not known; if not, the deadline ends it. All leaves in an isolate
share one engine: a crash in one call fails every split that has a session there, and their
coordinators retry once.

## Label endpoints and the cardinality report

Both read series files and tails, never samples.

- **Label endpoints** answer from one place, or over leaves by ranges of series id when the series
  files pass `maxFetchBytes` or the tail does not fit. Each part lists its series in waves of half
  of `maxFetchBytes` and returns their ids, so a series in many files counts once. The merged answer
  equals one place's, byte for byte.
- **The cardinality report** counts exactly up to its caps and refuses above them. It runs over
  leaves above 50,000 series (`cardinalitySplitAboveSeries`). It asks for whole tails, because it
  counts a series by the span of its rows in each batch. A series with samples on both sides of the
  window in one file, and none inside, counts as in it. Its byte limit counts each file once,
  although every part reads them all. In `/api/v1/status/tsdb`, `chunkCount` is `null`: viz has no
  chunks.

## While a release is rolling out

Old and new versions of the Worker, the leaves and the shards answer each other for a while
(`contracts/COMPATIBILITY.md`). A shard of the previous release ignores the filter and returns its
whole tail; that is used as it is. A leaf of the previous release that does not say it read its part
of the tail, or does not count foreign series, is not trusted: the first is a 503, the second runs
the split again. An engine that does not load is a 500, because a retry cannot help. Leaf answers
carry a version in their first bytes; the calls to them do not.

## What the headers say

`COST_HEADERS` in `src/index.ts` is the list. All are on every answer, errors included.

| Headers (`X-Viz-…`) | Meaning |
|---|---|
| `Ledger-Version`, `Plan-Attempts` | the version the answer reflects; ledger reads, 1 unless something sent the query back |
| `Files-Listed`, `-Skipped`, `-Read`, `Bytes-Read` | what the ledger listed, what the fragments ruled out, what the engine got |
| `Scan-Samples`, `Series-Estimate`; `Samples-Loaded`, `Series-Loaded` | the bounds before reading; what was loaded (0 for the label endpoints) |
| `Shards-Asked`, `Shard-Calls`, `Tail-Batches`, `Tail-Bytes` | the tail reads |
| `Tail-Mode` | `filtered`; `unfiltered` when a shard is of the previous release; `+leaves` when parts read the rest |
| `Cache-Hits`, `R2-Gets`, `Leaf-Calls`, `Leaves-Used`, `Leaf-Rounds` | the file reads |
| `Engine-Ms`, `Wasm-Memory-Bytes` | time in this Worker's engine and its memory afterwards |
| `Execution`, `Split-Reason`, `Split-Leaves`, `Leaf-Reruns` | `single` or `split`, why not split, how many parts, how many ran twice |
| `Reader-Calls`, `Rpc-Bytes`, `Leaf-Peak-Wasm-Bytes`, `Leaf-Max-Samples` | what a split cost |
| `Pruning` | `fragments`, `series` (matchers resolved first), `series-only` (label endpoints), `hours` (trace by ID), `off` |
| `Series-Reads` | `id-range`, `name-time`, or both when a split ran again for a foreign series |
| `Scan-Rows`, `Rows-Decoded`, `Bloom-Files`, `Bloom-Bytes`, `Bloom-Skipped`, `Bloom-Unprobed`, `Index-Waves`, `Span-Waves` | traces and logs ([SIGNALS.md](SIGNALS.md)) |

## Tried or considered, and not used

- **Every leaf reads every file itself**: about 100 rounds of six reads for a day of flush files.
- **Splitting always**: slower for queries that fit one place.
- **A sketch (HyperLogLog) for cardinality**: exact counts fit up to a million series (D32).
- **Cutting the tail in the engine**: held 98 MiB for a 15.3 MiB tail, against 1.6 MiB in JavaScript
  (measured here).
- **Shards filter by regular expression**: the shard compares exact bytes only, and what it keeps
  too much of is bounded by the metric's name.
- **Splitting by time instead of by series** would cover the queries that cannot be split now. Not
  built.


<!-- ======================================================================= -->

**File: `query/SIGNALS.md`**

<!-- ======================================================================= -->

# Traces and logs

For someone changing `src/signals.ts`, `src/sigroutes.ts`, `src/sigparams.ts` or `src/otlpproto.ts`.
The Worker answers Tempo's and Loki's HTTP APIs from the tables `spans`, `trace_index` and `logs`
(`contracts/TRACES.md`, `contracts/LOGS.md`) and the tails of the tenant's `{pool}/traces` and
`{pool}/logs` shards. `QUERY_SIGNALS` switches each API on; without it its paths are 404.

These endpoints were written from public documentation only. Read `CLEANROOM.md` before changing
one, and never open Tempo's or Loki's source.

## What is answered

Times without a unit follow each product. Tempo's are seconds; its metrics endpoints also take
nanoseconds (13 digits or more) and RFC 3339. For Loki an integer of ten or fewer digits is seconds,
a longer one nanoseconds, and a fraction or RFC 3339 is accepted too.

| Endpoint | Supports | Does not |
|---|---|---|
| `GET /api/traces/<id>`, `/api/v2/traces/<id>` | ids of up to 32 hex digits; `start` and `end` as a hint; JSON, or protobuf with `Accept: application/protobuf`, which is what Grafana asks for | `q`, `keep_hierarchy`, `match_depth`, `ancestor_depth`, `span_pruning` |
| `GET /api/search` | `q` (TraceQL, default `{ }`), `limit` (20), `spss` (3), `start`, `end` (default the last hour) | tag-based search: `tags`, `minDuration`, `maxDuration` |
| `GET /api/search/tags`, `/api/v2/search/tags` | `scope`, `start`, `end`, `limit` a scope | `maxStaleValues`, and `q` on v2: ignored |
| `GET /api/search/tag/<tag>/values`, `/api/v2/…` | v1: string values; v2: typed values, with a filter `q` (one that does not parse filters nothing, as Tempo documents) | intrinsics other than `name`, `status`, `kind` and `statusMessage`: 400 |
| `GET /api/metrics/query_range`, `/api/metrics/query` | TraceQL metrics; `start` and `end`, or `since` (1 h); `step` (default a 250th of the range), aligned as Tempo aligns it | `exemplars`: ignored |
| `GET /api/echo` | `echo`, with a valid key, so a data source's test checks the key too | |
| `GET`, `POST /loki/api/v1/query_range` | `query`, `start`, `end`, `since` (1 h), `step`, `limit` (100, at most 100,000), `direction` | `interval` |
| `GET`, `POST /loki/api/v1/query` | metric queries; a log query is 400, as in Loki | |
| `GET`, `POST /loki/api/v1/labels`, `/label/<name>/values`, `/series` | a time range (labels default to 6 h), a stream selector | |

What is not supported is a 422 `unsupported` unless the table says otherwise. Every other `/loki/…`
path answers 404. No Tempo or Loki version is reported: Grafana may switch on features by it that
viz does not have.

Tempo's answers have no envelope and Loki's have Loki's. Errors are plain text for both. Loki's
documentation gives no error body; plain text is what community reports show (secondary sources).

## How each query runs

The ledger comes first, with one version for all the tables a query needs; then files through the
leaf pool and tails in parallel; then one engine call in this Worker. Refusals work as in
[READ-PATH.md](READ-PATH.md).

- **A log query** reads the row groups whose fragment lists a stream it selects and whose times
  overlap.
- **A search**, and a metrics query that looks at whole traces:
  1. `trace_index` over the window widened by the margin (below), with the tail. The engine finds
     the traces that overlap the window and where in time their pieces lie (`tqExtent`).
  2. `spans`, only the row groups those pieces lie in, at the same ledger version.
  3. The engine drops spans that start outside the widened window, then duplicates, then evaluates.
- **A metrics query over single spans** (`{…} | rate() by (…)`), **tags and tag values** read the
  spans that start in the window, and drop the others before they drop duplicates. In the other
  order an older copy inside the window could be hidden by a newer one outside it.
- **A trace by its id** reads `trace_index`, then `spans`, as a search does, but skips row groups
  whose id range or bloom filter rules the id out. The filters are fetched first and count against
  `maxFetchBytes`. Past 120 reads of filters in a table, neighbours are joined; a table that still
  has too many is not filtered (`X-Viz-Bloom-Unprobed`).

**In waves.** When a search's files do not fit `maxFetchBytes` or `maxFiles` at once, the Worker
hands them to an engine session a few row groups at a time, first the index and then the spans, and
lets each go. The answer is the same. `X-Viz-Index-Waves` and `X-Viz-Span-Waves` count them. All
waves together are bounded by `maxQueryFetchBytes` and `maxQueryFiles`. A query that finds 64
sessions open, or no room beside other queries for the next wave, gets a 503 and starts over on
retry. Under steady load a long search may therefore not get through (not measured).

**Counts in `trace_index` are upper bounds.** A span sent twice, into two flushes, is counted twice
there. So answers are computed from spans, which are de-duplicated by trace and span id; the counts
only help planning.

**Which shards.** A plan's watermarks name shards of every signal. Each read asks only its own
(`signalOfShard`, by the shard's name), tells the shard which signal and which times it wants, and
checks the header of every batch that comes back. (The shard skips batches outside those times and
returns the others whole.) A batch of another signal is a 503. Name, request and check are all
needed while a shard of an older release may ignore the request.

## A trace is answered whole within a margin

A trace can start before the window or end after it. A search therefore reads `traceMarginMs`, two
hours by default, before and after its window. Every trace it names is evaluated over all of its
spans that start within that range, wherever they were flushed and whether or not files are skipped.
A trace that runs longer than the margin is answered from the part inside it, the same part every
time. The same holds for a trace by ID with a hint; without one, all time is read. At the end of
retention, a trace whose index rows have expired is not found, although its remaining spans still
count in tags and in metrics over single spans.

The margin costs reads of `trace_index`, about a fifth of the bytes of an hour's spans for a
one-hour search (measured here). Tempo documents no such guarantee, and says a trace by ID with a
time range may be partial.

## Memory

A span or a log line can be hundreds of kilobytes and still cost almost nothing in a file, so limits
on rows and file bytes do not bound memory. Before this was counted, 2,000 spans that shared a 180
KB resource took 349 MiB (measured here).

The engine therefore charges every structure **before it makes it** and refuses past
`maxDecodedBytes` (32 MiB):

| What | Charged |
|---|---|
| a span | 512 bytes, its strings, 56 bytes an attribute |
| a resource | once, however many spans share it |
| a log row | 192 bytes, its line, its metadata twice; a stream's labels once a file |
| a point of a metric series | 48 bytes |
| an answer | four times its length |

A call's peak is that budget, plus the files and tail it was handed, plus less than 12 MiB (measured
here). A change that adds a structure to the engine must charge it first; `engine/wasm-query` has
the tests that count the heap. The charge is an estimate, set at or above the growth measured on the
shapes tested: a row is decoded before it is charged, and LogQL's operations between vectors are
charged by a rule of thumb. Spans are held with all their attributes, although most queries need a
few.

| Cap | Default | Checked |
|---|---|---|
| `maxSpans`, `maxLogRows` | 18,000; 30,000 | before fetching, on rows certain to be held; again on what is held |
| `maxDecodedBytes` | 32 MiB | as each thing is made |
| `maxFiles`, `maxFetchBytes` | 2,000; 16 MiB, tail included | before fetching |
| `maxTraceSeries`, `maxTracePoints` | 10,000; 11,000 a series | TraceQL metrics |

18,000 is what 32 MiB holds of spans with a 3 KiB resource and a dozen attributes; the shape is an
assumption about typical services, not taken from a tenant. `maxFetchBytes` or `maxDecodedBytes` set
above 48 MiB is refused for traces and logs (422), because no isolate could serve it. Traces and
logs are never split over leaves. At 18,000 spans the budget leaves room for an answer of about 0.7
MB: three quantiles by span name over an hour at 15 s is refused.

A refusal names what was being read or held, and what would make the query fit. Do not add one that
advises something that cannot help, such as a shorter window when the margin is what does not fit.

## At volume

Measured on Cloudflare with 828,200 traces of one span written in five minutes (S17, 2026-12-05):

| Query | Result |
|---|---|
| trace by ID | 200 in 0.34 to 1.3 s, 1.8 MB read |
| search over 2 s or 10 s | 200 in 5.2 to 9.5 s, 88 to 100 MB read in waves |
| tags and tag values | 200 |
| search over the last hour | 422, `max_decoded_bytes` |
| `rate()` over 10 s | 422: 17.7 MB of span files, which this kind of query does not read in waves |

While a tenant writes 22,500 to 30,800 spans a second, searches of the newest seconds are refused:
the unflushed batches pass 16 MiB, or `trace_index` over the widened window passes 512 MiB (S19,
2026-12-05). A one-minute search that ended two hours ago is refused from about 72 traces a second,
because the engine must remember every trace that came after the window (measured here).

Grafana 12.3 was run against a stage for trace by ID, TraceQL search and metrics, and Loki range
queries, labels and series (S17). A trace's protobuf was also decoded by OpenTelemetry's own Python
classes and equalled the JSON.

## How it is tested

`tools/gen-signal-fixtures.sh` makes a corpus from three seeds, writes it with this repository's
encoders and records the answer of the engine's in-memory source for each query. `signals.test.ts`
compares every endpoint with those answers, with files skipped and not, with bloom filters used and
not, and with everything read in waves. `signals.e2e.test.ts` sends the same corpus through edge,
the shards and flush first. `completeness.test.ts`, `memory.test.ts` and `sigcompat.test.ts` hold
the three sections above. The fixtures are one generator's idea of spans and logs; real shapes may
cost more memory than they are charged.


<!-- ======================================================================= -->

**Where everything went**

<!-- ======================================================================= -->

Lines are those of `query/README.md` at c98a86f. "Evidence" is `evidence/query/README-until-2026-12.md`: the
old file, moved whole and unedited, so nothing is lost even where this table is wrong.

| Old heading | Lines | Where it is now |
|---|---:|---|
| Query (introduction, picture, file table, commands) | 1–71 | README: the picture, a table of 14 places instead of 34, the commands. Counts of tests: nowhere, the runner prints them |
| What a client can do | 72–154 | README "The API"; the table of headers: READ-PATH "What the headers say", with the 8 it lacked |
| Authentication and tenancy | 157–171 | README: step 1, the first rule, `CORS_ORIGINS` |
| Planning | 172–216 | READ-PATH "Planning". The order that was derived from keys, and why it was wrong: one sentence; its story: evidence |
| Fetching through leaves; The file cache | 217–251 | READ-PATH "The leaf pool" |
| The tail, and the fence | 252–344 | READ-PATH "The tail and its fence", the table kept. What it was before each review: evidence |
| Evaluation and limits | 345–406 | README "Limits"; the reasons for the numbers: READ-PATH "Memory" |
| Split execution | 407–480 | READ-PATH "Split execution" |
| Cardinality report; Label endpoints over leaves | 481–531 | READ-PATH, one section |
| Release skew | 532–570 | READ-PATH "While a release is rolling out" |
| Traces and logs (introduction) | 571–586 | SIGNALS. "Off by default" and "may not be turned on yet": false, dropped |
| Realistic volume | 587–685 | SIGNALS "In waves" and "At volume"; measurements: evidence |
| Verification of D81 | 686–792 | evidence; the mutants belong in `tools/mutants.mjs` |
| What remains before the flag | 793–842 | the flag is on. Its open ceilings: README "Known problems" and SIGNALS "At volume" |
| The re-review and the review of D72's query side | 843–871 | evidence. What they changed is described as the code is now |
| Endpoints | 872–893 | SIGNALS "What is answered" |
| How a query runs; Which shard holds which signal | 894–970 | SIGNALS "How each query runs" |
| Caps; Memory; After the re-review | 971–1096 | SIGNALS "Memory"; the tables of measurements: evidence |
| Completeness | 1097–1158 | SIGNALS "A trace is answered whole within a margin" |
| The tail (spans and logs) | 1159–1187 | SIGNALS "Which shards" |
| `trace_index` counts | 1188–1196 | SIGNALS, one paragraph |
| Grafana | 1197–1232 | SIGNALS "What is answered". "No Grafana data source has been pointed at viz": false since S17, dropped |
| Measurements before the review; Verification | 1233–1410 | evidence |
| Trace and log limits from control | 1411–1454 | README "Limits"; what it does not do: README "Not built" |
| Not implemented | 1455–1576 | README "Not built" and "Known problems". Five entries were built already: the flag, the spans of a search in waves, joined reads of bloom filters, reads by row group, the production wiring |
| How it was verified; Results | 1577–1738, 1775–1837 | evidence; the properties they prove: README "Rules you must not break" |
| The reference; The query table | 1739–1774 | README "Evidence", two sentences; the table itself is `test/fixtures/` |
| Mutation check | 1838–2179 | the list: `tools/mutants.mjs`; the runs and the survivors' reasons: evidence |
| Measurements | 2180–2510 | the few numbers that explain a choice are kept beside it; the rest: evidence |
| Needed changes elsewhere (traces and logs) | 2511–2550 | four of five were done; the fifth, setting `QUERY_SIGNALS`, too. Dropped |
| Needed changes in other components | 2551–2602 | done: 1, 3, most of 2. Open, each to become a row in the README of the component that would do it: a sample budget inside `select` (`engine/storage`); one `plan` call for two tables (`ledger`); reading a shard's current stream without asking twice (`shard`); `auth.ts` and `poolMap` in a shared place (`edge`) |
| Contract issues | 2603–2720 | settled: 2, 3, 11, 12, and the second 10. Open, for `contracts/README.md`: the engine's split, plan and cardinality calls, and the shard's tail read, are defined outside `contracts/`; "in sequence order" is defined within one shard only. Metric metadata: README "Not built". `unsupported` and the 401 and 403 types: README "The API" |
| Known risks | 2721–2861 | README "Known problems", READ-PATH, SIGNALS, each beside what it is about. Dropped as no longer true: no Tempo client was run; the production bindings have never run; the margin's reads were never measured on Cloudflare; `byPrecedence`; the source fingerprints of 2026-11-19 |

**Statements in the old file that are false today, checked against the code:** "`QUERY_SIGNALS` … off by
default … may not be turned on yet" (`query/wrangler.jsonc` sets `traces,logs`); "163 tests … 19 files" (218 in 23,
CI on c98a86f); `src/shards.ts` "off until it lands"; `wrangler.jsonc` "not deployed to production"; "No Grafana data
source has been pointed at viz" and "no Tempo client was run against it" (S17 ran Grafana 12.3); "the production
`script_name` bindings have never run"; `Vary: Origin` (it is `Origin, Accept-Encoding`); `byPrecedence` (removed);
and the five entries above.

**Left out on purpose, true, and only in the evidence:** every test count and timing of a run; who found what
and in which round; what the code did before; the scratch-area scripts (`mem-signals.mjs`, `qe/r3/*`), which no
reader can open.
