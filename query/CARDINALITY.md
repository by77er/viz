# High cardinality on the read path

What a metric with many series costs viz to store, count and query; where each limit bites;
what changed because of it; and what is left. Written 2026-11-19 from measurements on this
machine. Every number says what kind it is:

- **measured here, native**: `engine/query/examples/cardinality.rs`, the engine's own
  functions compiled for x86-64 (release), one thread. Not WASM, not Cloudflare.
- **measured here, local stack**: `query/test/cardinality.bench.ts`, the whole read path
  (edge, shards, ledger, flush, the query Worker, leaves) in workerd on this machine, R2 and
  Durable Objects simulated in one process. I/O is nearly free, so times say how much work
  is done, not how long it takes on Cloudflare.
- **modelled**: arithmetic from the counts above and figures measured on Cloudflare in the
  spikes, printed as ranges, each with the experiment that would settle it.

The machine is shared (4 cores, other engineers' builds): load average 4 to 7 during the
native runs (00:52 to 00:56 UTC) and 8 to 12 during the stack runs (00:59 to 01:13 UTC).
Read the times as rough; the counts, bytes and memory figures are exact for the workload.

## Conclusions

1. **Up to about 10,000 series per metric, nothing bites.** An hour of `sum by (job)` over
   10,000 series runs in one place: 650,000 samples, 31 MiB of WASM memory, 115 to 400 ms
   of engine time locally. The cardinality report, label values and single-series queries
   answer in 25 to 145 ms of engine time.
2. **At 100,000 series, four limits bite, three of them before the query is even looked at:**
   - **The unflushed tail.** Every query read every shard's whole tail, and the tail
     counts against `maxFetchBytes` (16 MiB). Ten minutes of 100,000 series at 60 s is
     20.2 MB of tail, so **every query, label call and cardinality report of that tenant
     was refused** (422) until a flush, whatever its range or metric. In steady state the
     tail is about the tenant's shards times up to one 4 MiB seal each (modelled), so a
     tenant spread over more than four to eight shards is refused all the time.
     **Fixed for queries and the report by the filtered, paged tail (item 1, D48, D54):** a
     query takes from the shards only its metric and window (one series of 21.17 MiB of tail:
     under 1 KiB), and a split query or report whose tail does not fit the coordinator has
     each part read the rest in its key range (68 MiB of tail answered; before, a shard's
     35.9 MB answer could not even cross RPC). The label endpoints are still refused when
     the tail of their metric passes 16 MiB (item 3's "left").
   - **Single-series reads.** Files were pruned by metric name and time only. One series of
     a 100,000-series metric over an hour had a scan bound of 6.6 M samples (every row of
     the metric), above `maxScanSamples` (3 M): `rate(m{instance="x"}[5m])` was refused.
     **Fixed by series-level pruning (item 2, D41):** the matchers are resolved against the
     series files first and only the row groups holding the series are counted and read;
     the same query now answers in one place from 15 MiB of reads (13.4 MiB of them series
     files) instead of being refused (local stack, below).
   - **Label values and series lookups** (Grafana's variables) went through the same scan
     bound and were refused at 100,000 series over an hour. **Fixed by the series-only read
     (item 3):** they read series files and the tail only, bounded by `maxMetadataSeries`
     (200,000 series listed) and `maxFetchBytes`; at 100,000 series over an hour they answer
     from 13.4 MiB of series files. At about 120,000 series over an hour (one ten-minute unit
     of 1,000,000) the series files pass 16 MiB and they were refused again. **Counted over
     leaves since 2026-11-19 (item 3):** 190,000 series over an hour (18.71 MiB of series
     files) answer over 4 parts, byte-identical to one place, with nothing at the
     coordinator's engine (one place needed 61 to 64 MiB); `limit` is honoured.
   - **Aggregations were refused by `max_series`** because leaves were counted by samples
     only. **Fixed here (D31):** leaves are now counted by series too, from the series
     files, before any fetch. `sum by (job)` over 100,000 series now answers on 7 leaves
     (76 MiB peak per leaf); the counterfactual on the same data is below.
3. **At 1,000,000 series an aggregation over the whole metric is refused by design**
   (`maxQuerySeries` 640,000; 67 leaves would be needed at 15,000 series each), and what it
   would cost is dominated by reading: each of 32 parts decodes every row of every file
   (37 s of reader CPU natively for ten minutes of data). **The cardinality report was not
   protected by its caps:** natively its merge reached 288 MiB before the pair cap refused
   it, past a 128 MB isolate. **Fixed here (D32):** the pair cap is now 400,000 (about
   52 MiB at the merge, extrapolated from 25.9 MiB of WASM memory measured for 200,000) and the report is counted over leaves above
   50,000 series.
4. **Sketches**: the write path already uses them for admission (HyperLogLog and a Bloom
   filter, D21). The read path counts exactly, and that is the right default for a report
   people act on; the next step for wide windows is a streaming merge (exact, about 30 MiB
   instead of 280 MiB at a million unique values), and only after that HyperLogLog and
   heavy-hitter sketches, labelled approximate (D32).

## How viz handles cardinality, stage by stage

| Stage | What bounds cardinality | Kind |
|---|---|---|
| Ingest (edge) | at most 100,000 series and 500,000 samples per request | limit (edge) |
| Admission (shard) | the active-series limit: an even share per shard, exact up to 4,096 series per half-hour bucket, HyperLogLog (1.6 % standard error) and a Bloom filter above (D21) | sketch |
| Identity | `series_id` is a 64-bit hash of the labels; collisions are a probability (D19) | |
| Storage | `metric_series`: one row per series per file, 22 to 23 bytes a series (measured here, native); `metric_samples`: 3.7 to 3.8 bytes a sample; row groups of at most 100,000 rows sorted by (metric, `series_id`); index fragments with time and name ranges, each row group's first and last `series_id` and the footer's place (new, D41) | measured here |
| Planning | files and row groups pruned by time and `__name__` from the fragments, read as byte ranges; when that does not fit one place and a matcher selects by more than the name, matchers resolved against the series files first and only row groups holding a selected series read (new, D41); `maxScanSamples` 3 M (one place), `maxQueryScanSamples` 100 M (split); the series estimate from the series files, exact once resolved | limit |
| Tail | each shard keeps the read's metric names, window and pinned labels and pages its answer (D48); a split part reads the rest of a tail too large for the coordinator in its key range (new, D54) | filter |
| One place | `maxSeries` 20,000, `maxSamples` 2 M, `maxStepPoints` 1 M, `maxFetchBytes` 16 MiB (files and the tail the query's filter keeps) | limit |
| Split | leaves by samples and by series, at most 32; `maxQuerySeries` 640,000, `maxQuerySamples` 64 M | limit |
| Label endpoints | a series-only read of series files and tail series tables, "in the range" per file; `maxMetadataSeries` 200,000 series listed; over leaves (ranges of `series_id`, files in waves of half `maxFetchBytes`) when the series files or the tail pass `maxFetchBytes` (new); `limit` | limit |
| Cardinality report | exact, from series files and tail series tables; `maxCardinalitySeries` 1 M, `maxCardinalityPairs` 400,000 (was 2 M); over leaves above 50,000 series (new) | exact, capped |

## What it costs: 10,000, 100,000 and 1,000,000 series

Workload: `…_requests_total{job, instance}` (plus `code` natively), 20 jobs, one `instance`
per series, counters scraped every 60 s. Native: one ten-minute flush unit, series spread
over shards of 125,000. Local stack: 1 h 5 min through edge on 2 shards, flushed in
ten-minute units.

### Storage (measured here, native)

| | 10,000 | 100,000 | 1,000,000 |
|---|---:|---:|---:|
| sample files, one ten-minute unit | 0.36 MiB (3.82 B a sample) | 3.59 MiB (3.76 B) | 34.9 MiB (3.66 B) |
| series files, one unit | 0.21 MiB (22.1 B a series) | 2.19 MiB (23.0 B) | 22.0 MiB (23.0 B) |
| unflushed tail, ten minutes (local stack) | 1.92 MiB | 20.2 MB | about 200 MB (modelled: 20 B a sample) |

A series costs a `metric_series` row in **every** flush file it appears in: a day of
ten-minute units holds a 1,000,000-series metric's labels 144 times (3.2 GB a day before
compaction; modelled from the per-unit size).

### The cardinality report

| | 10,000 | 100,000 | 1,000,000 |
|---|---|---|---|
| native, one place, one unit | 14 ms, 3.6 MiB heap | 179 to 195 ms, 34.3 MiB | **refused** (`max_pairs`, 2 M then) after 3.1 s and 319 MiB; caps lifted 3.1 s, 369 MiB |
| native, merge at the coordinator | 8 parts: 15 ms, 2.7 MiB | 8 parts: 415 ms, 22.6 MiB; 32 parts: 780 ms, 21.7 MiB | 8 parts: 5.3 s, 288 MiB; 32 parts: 18.6 s, 280 MiB, then refused |
| native, per part (each reads every series file) | 8 parts: 3 ms | 8 parts: 49 ms; 32: 26 ms (680 ms all parts) | 8 parts: 553 ms, 58.5 MiB; 32: 319 ms, 40.9 MiB (7.5 s all parts) |
| local stack, an hour, one place | 66 to 144 ms engine, 6.8 to 8.6 MiB WASM | 658 ms engine, **51.9 MiB WASM** | not run (over the 1.5 GB a process may use here) |
| local stack, an hour, 8 leaves | coordinator 4.4 MiB | **coordinator 25.9 MiB** for about 200,000 pairs and triples | |
| modelled production, an hour | 0.1 to 0.4 s | 0.6 to 2.0 s | **refused** by `maxCardinalityPairs` (now 400,000) at the merge, after 20 leaves (50,000 series each) have read every series file of the hour: 2 to 16 s (about 2 s natively per part, x 1 to 8) |

What the table says: memory is set by distinct pairs and triples, not by samples; at the
coordinator about 130 bytes each in WASM (115 to 147 natively). The merge time grows with
the number of parts (it rebuilds its hash maps per part), which the streaming merge would
also fix. Over leaves the whole tail goes to every leaf (15.6 MiB of RPC for a 1.9 MiB tail
at 10,000 series over 8 leaves); cutting it by part as queries do is a small change, not made.

Modelled production: engine time x 2 (spike S2), plus a ledger read (2 x 10 to 70 ms plus
25 to 40 µs a file, S4), a tail read (10 to 70 ms) and, over leaves, one Durable Object call
(10 to 70 ms) and one round of file reads (55 to 203 ms, S1). **Experiment that settles it:**
the report over an hour of a 100,000-series tenant on Cloudflare, one place and over 8
leaves, cold and warm (`design/VERIFICATION.md` S1 extended with this Worker).

### `sum by (job)(rate(m[5m]))`

| | 10,000 | 100,000 | 1,000,000 |
|---|---|---|---|
| native, ten minutes, one place, default limits | 34 ms, 11.2 MiB | **refused** (`max_series`) after 319 ms and 86.8 MiB | refused after 6.4 s and 694 MiB |
| native, the same split | 2 parts: reader 26 ms, leaf 12 ms | 7 parts: readers 170 ms a call (1.07 s all), leaf 46 ms and 22.8 MiB, extracts 26 MiB; identical to one place | 32 parts: every leaf stopped at its series share (refused: `maxQuerySeries`); readers 701 ms a call, **37 s all**, extracts 262 MiB |
| the rule before (samples only) | one place | one place, refused | 7 leaves, refused |
| the rule now (samples and series) | one place | 7 leaves | 67 needed, capped at 32: refused |
| local stack, one hour, everything flushed | one place: 115 to 400 ms engine, 31 MiB | **7 leaves, 200**: 6.5 M samples, 80 files (29.9 MiB) read by every leaf's readers (98 calls), 179 MiB of extracts, 76 MiB peak per leaf | not run |
| local stack, one hour, ten minutes in the tails | one place, as above | **422 `max_fetch_bytes`**: the 20.2 MB tail | not run |
| modelled production, one hour | 0.3 to 1.0 s | 1 to 4.5 s (warm leaves) | refused in 0.1 to 0.3 s from the ledger and the leaves' first counts |

**The counterfactual** (local stack, 100,000 series, everything flushed): the same bench,
the same data generator, with `query/src` as at commit 6488856 ("state at container restart", before this work; 09f601d before the history rewrite of 2026-11-19) in a
scratch tree, run after the new code, both at a load average of 9 to 12.

| query | before (samples only) | now (samples and series) |
|---|---|---|
| `sum by (job)`, 1 h | 5 leaves; every leaf stopped at its share, run again, **refused** (`max_samples`: "one leaf's part holds more than one isolate may load … unevenly spread") after 24 to 26 s; 140 reader calls, 357 MiB of extracts | **7 leaves, 200**: 98 reader calls, 179 MiB of extracts, 76 MiB peak per leaf, 15 to 20 s locally with the leaves in series |
| `sum by (job)`, 10 min | 2 leaves, **refused** (`max_series`: at least 62,826 series loaded, the limit is 40,000) after 3.5 to 4.4 s | **7 leaves, 200**, 3.9 to 5.2 s locally |
| `sum(rate(m{instance="x"}[5m]))`, 1 h | 5 leaves, 70 reader calls | 7 leaves, **98 reader calls** (worse: the estimate counts the metric's series, not the matched one) |
| the other calls of the table | identical outcomes (the cardinality report took 852 ms one place, 52.0 MiB) | identical outcomes |

Where both answer (10,000 series, every query), the bodies are byte-identical. The new
rule is worse for selective aggregations over a high-cardinality metric: it splits them by
the metric's series although few match. Series-level pruning ("What is left", 2) removes
both costs.

Modelled production for 100,000 series: ledger 22 to 143 ms, tail 10 to 70 ms, one DO call
to each leaf, then each leaf's 14 reader calls at once: 1 to 4 rounds of 55 to 203 ms (1 if
calls to one object get their own six connections, 98 / 32 if they share; unmeasured), and
CPU on the critical path of 2 x (one leaf's own engine plus its longest reader call): 2 x
(0.3 to 1.0 s): a leaf's own evaluation about 0.3 s and its longest reader call about 0.1 s
natively for this hour, scaled to WASM by the local stack's ratio (0.6
to 2, see "Native and WASM"), so 1 to 4.5 s in all. **Experiment that settles it:** the same query on Cloudflare
with a 100,000-series tenant, warm and cold leaves, recording per-leaf CPU and whether one
object's reader calls queue behind six connections.

### One series of a high-cardinality metric, and the label endpoints

As measured before series-level pruning and the series-only read; what they do now is in
"Series-level pruning and the series-only read: before and after" below.

| | 10,000 | 100,000 | 1,000,000 |
|---|---|---|---|
| `rate(m{instance="x"}[5m])`, 1 h (local stack) | 200: 65 samples loaded, all 24 to 28 files (2.6 to 3.0 MiB) read, 24 to 72 ms engine | **422 `max_scan_samples`** (6.6 M > 3 M) | refused (modelled: 60 M) |
| `sum(rate(m{instance="x"}[5m]))`, 1 h | 200 in one place | 200 over 7 leaves: 80 files read 7 times (98 reader calls) for 65 samples | refused: scan bound 60 M is under `maxQueryScanSamples` but the series estimate asks for 67 leaves; 32 leaves would each decode every row |
| `/label/instance/values?match[]=m`, 1 h | 200: 107 to 113 ms engine, 20 to 22 MiB, 183 KB | **422 `max_scan_samples`** | refused |
| `/series?match[]=m{instance="x"}`, 1 h | 200 | **422 `max_scan_samples`** | refused |
| native, label values over one unit | 30 ms, 11 MiB | refused (`max_series`) after 301 ms and 87 MiB | refused after 5.1 s and 694 MiB |

Grafana's variable queries (`label_values(m, instance)`) therefore stop working somewhere
between 10,000 and 100,000 series per metric over an hour. The fix is a series-only read
(below), which costs what the cardinality report costs: about 0.66 s of engine time and
52 MiB for 100,000 series over an hour, locally.

### Native and WASM

The same 10,000-series, ten-minute aggregation took 31 to 34 ms natively and 49 to 135 ms
of engine time in the local stack (WASM in workerd, including the copy of the files into
linear memory); the hour took 115 to 400 ms against about 220 ms natively (the ten-minute
figure scaled by the samples loaded). So WASM in workerd ran at 0.6 to 4 times native here,
at load averages of 4 to 12: too noisy to be one number. The spikes measured engine CPU on
Cloudflare at about twice the local workerd time (S2), so modelled Cloudflare CPU is native
x 1 to 8. **Experiment that settles it:** `engine/query/examples/cardinality.rs`'s
calls through `engine/wasm-query` in a Worker on Cloudflare, one call per request.

## What changed in this work

- **Leaves counted by series as well as samples** (`splitAboveSeries` 15,000; `leafCount`,
  `seriesEstimate` in `src/coordinator.ts`; D31). The estimate is computed from the series
  files' row groups before anything is fetched and reported as `X-Viz-Series-Estimate`. It
  was 10,000 at 10,000 series and 100,002 at 100,000 (local stack).
- **`/api/v1/plan`**: what a query would read and how it would run, from one ledger read (and, since D138, the range's series files)
  (the MCP server's `validate_query` asked for it).
- **The cardinality report** is counted over leaves above `cardinalitySplitAboveSeries`
  (50,000) and its pair cap is 400,000 (was 2,000,000) (D32).

## Series-level pruning and the series-only read: before and after (items 2 and 3)

Built on 2026-11-19 (`contracts/TABLES.md` "The index fragment" and "Reading part of a
file", D41; `engine/storage`, `engine/query`, `engine/wasm-query` ABI 3, `query/`). The layout
was chosen from `engine/storage/examples/layout.rs` (D41: row groups and pages stay as they
were; the fragment gains series bounds and the footer's place). Two counterfactuals, each
run both ways on the same data and required to give identical answers.

**Native** (measured here, native, one thread; `engine/query/examples/pruning_before.rs`
built against a copy of the tree as of 2026-11-18, `examples/pruning.rs` against this one;
the Worker's plan as each release makes it, the reads it would issue (one GET per object or
byte range, an object above 16 MiB in pieces), and the engine's one-place work (median of 3);
every answer, computed with the limits lifted, byte-identical between the two). Workload
`x{job, namespace, pod}`, counters every 60 s, an hour plus lookback in seven ten-minute
units; 1,000,000 series scaled down to one unit (a four-minute window) to stay under 1.5 GB.
Before at a load average of 5 to 9 (04:03 to 04:06 UTC), after at 6 to 7 (04:11 to 04:14):

| 100,000 series | before: plan, GETs, bytes, engine CPU | after: plan, GETs, rounds, bytes, engine CPU |
|---|---|---|
| one series, `rate(x{pod}[5m])` | refused (`max_scan_samples`: 7,000,000); 14 GETs, 27.2 MiB; 96 ms if allowed | **one place**, series resolved, scan bound 700,000, series 1; 21 GETs, 2 rounds, **15.3 MiB** (14.0 of them series files); 138 ms |
| selective, `sum by (pod)(rate(x{namespace="ns-03"}[5m]))` | split over 7 leaves (estimate 100,000 series); 14 GETs, 27.2 MiB at one place | split over **5** leaves (exact: 5,005 series; scan bound unchanged, 7,000,000: the series are spread over every row group); 14 GETs, 2 rounds, 27.2 MiB |
| full metric, `sum by (job)(rate(x[5m]))` | split over 7 | split over 7: unchanged (nothing to resolve) |
| `/label/pod/values?match[]=x` | refused (`max_scan_samples`); would load 100,000 series (refused by `max_series` in one place after 536 ms) | **one place, series files only**: 7 GETs, **14.0 MiB**, 213 ms, 1.4 MB answer |
| `/series?match[]=x{pod}` | refused (`max_scan_samples`) | one place, series files only: 7 GETs, 14.0 MiB, 128 ms |

| split readers, 100,000 series | before | after |
|---|---|---|
| selective (7 parts before, 5 after) | every part reads every file whole: 98 GETs, 190 MiB, 1,310 ms CPU | each part: series files by name and time, its id range of each sample file: 105 GETs, **89.8 MiB**, 975 ms |
| full metric (7 parts) | 98 GETs, 190 MiB, 2,688 ms | 140 GETs, **120.5 MiB**, 2,252 ms |
| full metric, 1,000,000 series (32 parts, one unit) | 128 GETs, 1,222 MiB, 34.1 s | 127 GETs, 667 MiB, 34.4 s |

At 10,000 series nothing changes for queries (a ten-minute file is one row group, read whole
as before; same reads, same CPU within noise); the label calls read the series files only
(7 GETs and 1.4 MiB instead of 14 and 2.7; 15 ms instead of 42). At 1,000,000 series (one unit)
a one-series query is still refused (the series file of one unit, 20 MiB, is over
`maxFetchBytes`, so it cannot be resolved in one place), and so are the label calls.

**Local stack** (measured here, local stack: `test/pruning.bench.ts` in this tree and,
unchanged, in a copy of the tree as of 2026-11-18 with its own WASM modules; workerd, R2 and
Durable Objects simulated, so times say how much work, not what Cloudflare takes; every
answer's SHA-256 is printed and equal where both answer). 100,000 series, 1 h 5 min through
edge, flushed in ten-minute units on 2 shards, everything flushed; back to back at a load
average of 8 to 10 (04:23 to 04:28 UTC). The two trees' shard code differed (another
engineer's tail paging is in progress in `shard/`), and the same writes were flushed into 47
file pairs in this tree and 40 in the copy, so reads per file are the comparable figure.

| 100,000 series, an hour | before | after |
|---|---|---|
| one series | **422** `max_scan_samples` (6,600,000) | **200** in 1.6 s (0.6 s warm), one place: 54 reads, 15.1 MiB, scan bound 610,149, 26 MiB of coordinator WASM |
| selective | 200 over 7 leaves: 560 reads, 223 MiB, 9.9 s (7.6 s warm) | 200 over 5 leaves: 517 reads, **150 MiB**, 7.3 s (6.8 s warm); same answer |
| full metric | 200 over 7 leaves: 560 reads (7 a file), 223 MiB (2.8 MiB a file), 13.5 s (11.4 s warm) | 200 over 7 leaves: 658 reads (7 a file), 205 MiB (2.2 MiB a file), 16.5 s (11.9 s warm); same answer. **No faster**: the readers' engine time is the same within noise (in the same run, readers reading whole files took 16.1 s and 11.7 s); what is saved is bytes, and they are cache hits here |
| `/label/pod/values?match[]=x` | **422** `max_scan_samples` | **200** in 0.8 s (0.4 s warm): 47 reads, 13.4 MiB, 35 MiB of WASM |
| `/series?match[]=x{pod}` | **422** | **200** in 0.45 s (0.33 s warm) |

At 10,000 series (same run) every answer is identical and the queries read as before; the
label calls read 14 objects and 1.3 MiB instead of 28 and 3.2 MiB, 65 to 84 ms of engine time
instead of 249.

(Both counterfactuals ran before a last fix to the split extract's count of stray series, made
when it was given no sample file at all; no series of these workloads is a stray, so the
figures are unaffected.)

**What it costs.** A resolved query reads in two rounds (series files, then sample row
groups): one more round trip of 55 to 203 ms on Cloudflare (modelled from S1); and it parses
every label set of the metric in the window (138 ms natively for 100,000 series against 96
ms for the whole-file read that was refused). Every split part still reads every series file
whole, which is most of what a split reads now. A selection spread over the id space reads
every row group (D19). The fragment grows by about 50 bytes a row group in the ledger's 16 MiB
of state. **Experiment that settles the Cloudflare figures:** the one-series query and the
label values call over an hour of a 100,000-series tenant on a staged deployment, cold and
warm, recording reads, bytes and CPU from the analytics API.

## The tail, filtered and paged: before and after (item 1)

Built on 2026-11-19 (D48 on the shard's side; D54 here; `query/README.md`, "The tail, and the
fence"). **Measured here, local workerd**, `test/tail.bench.ts`, two runs at load average 7.6
to 9.3: 100,000 series at 60 s, ten minutes flushed, seven minutes unflushed in two shards.
Before = shards answering whole (the previous release; what the coordinator received before),
with `maxFetchBytes` raised to 64 MiB so it answers; after = this release, default limits.
Bodies byte-identical wherever both answer.

| | before, default limits | before, cap raised | after |
|---|---|---|---|
| 21.17 MiB of tail: one series, 15 min | 422 | 21.17 MiB of tail read, 41 MiB coordinator WASM | **under 1 KiB** read, 13 MiB WASM |
| a twentieth of the series (`job="job-07"`) | 422 | 21.17 MiB | **1.06 MiB** |
| `sum by (job)(rate(m[5m]))`, 8 leaves | 422 | **130–133 MiB of coordinator WASM** (the tail cut by part in the engine) | 2.0 MiB (cut by id in JavaScript; the same leaves, RPC and leaf memory) |
| `/series` of one instance | 422 | 21.17 MiB | under 1 KiB |
| `/label/job/values?match[]=m` | 422 | 200 | **422** (the metric's whole tail is 21 MiB: the label endpoints are not counted over leaves yet) |
| 68.1 MiB of tail (one request a minute), any call | **503**: a shard's answer (35.9 MB) is over the 32 MiB an RPC may carry | 503 | 200 for every call above but the label values; the full-metric split over 9 leaves reads 68.1 MiB, 16 of them at the coordinator and the rest in the parts' key ranges |

Times were within the machine's noise of each other where both answer (factor of two between
runs). **Modelled for Cloudflare:** what the before path moved over the network (21 MiB from
two shards, then again to the leaves) is gone for selective calls; each part's rest read costs
its shard a scan of the tail from where the rest starts (D48 "Cost of it"), `L` of them for a
split whose tail does not fit. **Experiment that settles it:** these calls from a staged query
Worker against staged shards with a 20 MB tail, with the shards' CPU from the analytics API.

## What is left, in order of what it unblocks

1. **The tail** (`shard/`): a filtered, paged `tailRead` (time range, metric names, series
   key range), so a query reads only the tail it needs and split leaves fetch their own key
   range. Until then a high-volume tenant is refused whenever its unflushed bytes pass
   16 MiB. **Status (2026-11-19): built on the shard's side** (D48; `shard/README.md`, "Tail
   reads filtered and paged"): on a 22 MB tail of 100,000 series, one series reads 248 bytes
   and a leaf of 8 reads 2.8 MB (measured here, workerd). **Used by `query/` since
   2026-11-19 (D54, above):** queries and label endpoints send their metric, window and
   pinned labels, every read pages under the byte cap, and a split query or cardinality
   report whose tail does not fit the coordinator has each part read the rest in its key
   range. Left: the label endpoints over leaves (item 3); the report reads its whole tail
   (its counts depend on whole batch spans); each part's rest read scans its shard's tail
   (per-batch metadata in `shard/` would skip batches); a tail whose series carry
   `__type__`/`__unit__` and that does not fit is refused; `!=` and regular expressions are
   not sent to the shards.
2. **Series-level pruning: built, in part (2026-11-19; above, D41).** Matchers are resolved
   against `metric_series` first and only the sample row groups (byte ranges, with the
   footer) whose `(metric, series_id)` range holds a match are read; split parts read their
   id range of each sample file. The layout is unchanged; the fragment gained the bounds
   (written by flush and by compaction). Single-series reads at 100,000 series answer. Left:
   the coordinator resolves only when the series files of the window fit `maxFetchBytes`
   (about 120,000 series over an hour); a selection spread over the id space reads every row
   group until the sort key clusters a label (D19); pages are skipped in memory, not fetched.
   **Split parts read their id range of the series files too since 2026-11-19 (ABI 5, D59)**,
   with a check that falls back to the series files read by name and time when a series' key
   is not its id: measured natively at 1,000,000 series over 32 parts, 640.7 MiB of series
   files read and 36.4 s of reader CPU became 82.5 MiB and 9.9 s, identical extracts; at
   100,000 series a series file is one row group and nothing changes (`query/README.md`,
   "Measurements").
3. **A series-only read for the label endpoints: built, in one place and over leaves
   (2026-11-19).** Label names, values and series come from series files and tail series
   tables, never samples; "in the range" is decided per file. Over leaves when the series files
   or the tail pass `maxFetchBytes`: each part lists its range of `series_id`s from its row
   groups of every file, in waves, counting distinct series exactly (`query/README.md`, "Label
   endpoints over leaves"); measured above 16 MiB at 190,000 series over an hour and with 68 MiB
   of tail (`query/README.md`, "Measurements"). `limit` as Prometheus documents it. Left: a
   series file of under 100,000 series is one row group, so every part reads every file
   whole (`L`-fold reads: 74.8 MiB for 18.7 MiB at 4 parts); `limit` does not shorten what the
   parts list.
4. **A streaming merge for the cardinality report**: parts send pairs sorted by (label,
   value); the coordinator merges them in one pass. Then the pair cap can rise to millions.
5. **Sketches, labelled approximate**, only for windows beyond the caps.

## Reproduce

```
cd engine/query && CARGO_TARGET_DIR=$PWD/target cargo run --release --example cardinality -- 10000 100000 1000000
cd query && npm run measure -- test/cardinality.bench.ts
# series-level pruning, both ways: the "before" example in a copy of the tree as of 2026-11-18
cd engine/query && cargo run -j 2 --release --example pruning_before -- OUT 10000 100000 1000000   # (in the copy)
cd engine/query && cargo run -j 2 --release --example pruning -- OUT 10000 100000 1000000          # compares with OUT
cd query && npm run measure -- test/pruning.bench.ts                                                 # here, then in the copy
```

The native run peaks at about 1.0 GB of RSS (1,000,000 series; one place with the limits
lifted is skipped above 200,000 series to stay under 1.5 GB). The stack run peaks at about
1.1 GB of workerd RSS and takes about 3 minutes.
