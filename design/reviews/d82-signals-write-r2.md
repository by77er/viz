# Review, round 2: D82's fixes after `reviews/d82-signals-write.md`

Reviewer: did not build D82 or its fixes, was not given the builder's reasoning beyond the repository,
the review's dispositions and the pull request's text. A narrow re-check of the fixes for the first
review's findings, and a search for faults the fixes introduced. It is not a fresh review of D82.
Read-only on the shared tree except for this file. Nothing else was edited, committed, pushed or
deployed. Every run was in a detached worktree of `claude/cloudflare-observability-platform-ibaqya-signals-write`
at **`8c9894a`** (pull request #13), and every mutant ran on a copy of it in the scratch area.
`node_modules` was linked from the shared tree (lockfiles identical for shard, flush, compact, stack
and bench), and the engine `viz_engine.wasm` (sha256 `df0ed811…`, ABI 4; `engine/` source identical
to the shared tree's) was copied in. Each vitest run had a module cache of its own, made fresh for
that run (`--fsModuleCachePath`) and deleted afterwards. Cloudflare credentials were removed from
every command, and no Cloudflare call was made. Runs used at most 2 workers, each under the machine
lock, one job at a time. Date: 2026-12-05.

## What was run (measured here, local workerd, the Workers test runtime)

| Run | Result |
|---|---|
| shard, whole suite + the reviewer's `test/zz-review2.test.ts` | **160 passed of 160** (16 files) = the builder's 156 + the reviewer's 4 |
| flush `test/throughput.test.ts`, `flush.test.ts`, `consumer.test.ts` | 54 of 54 |
| compact `test/budget.test.ts`, `compact.test.ts` | 26 of 26 |
| stack `test/budget.test.ts` | 2 of 2 |
| reviewer's shard tests Z1, Z1b, Z2, Z3, run alone | 4 of 4; each asserts its finding (below) |
| 8 mutants on a copy (4 of the builder's re-run, 4 of the reviewer's; Y8 against three sets of suites), see "Mutants" | builder's 4 of 4 killed; the reviewer's 4 of 4 **survived** (Y8 also the whole compact and stack suites) |

Not run: `tsc`, and the edge, ledger, query and deploy suites. The builder reports these green at the
head. No source in those components changed in `5ca10af..8c9894a`, except one line of
`edge/test/atomic.test.ts`.

## Round-1 findings: state

| Finding | State | Why |
|---|---|---|
| **M-2** | **Fixed for room refusals; not for metric appends refused after the room check** (new N-2) | See below. `roomRefusal` prices from memory and discards only a prefix that admits the request. A probe never discards. The price equals what the discard frees (argument below, and Z3: 250 random steps over three tenants with evictions, 0 refusals that gave anything up, memory = SQLite after every step). But in `admit` the room check, which now discards, comes **before** three more refusals: the series limit, the `n_series` header check (`invalid`), and an unreadable series window. Z1 and Z1b reproduce it: a refused append gave up another tenant's 600 bytes, and that tenant's reader was answered `stale_watermark`. |
| **M-1** | **Fixed in the code; the restated bound is true of it; agree the model checker needs no rerun.** The floor's cost to writes is visible in the head's own stage run and not reported (new N-1) | Oldest first, own first, a prefix per stream, stopping at the first prefix that admits (R3, the cross-tenant test). The floor is read from `segment.recorded_at` in SQLite, so it survives eviction (Z2). The bound "an attempt shorter than `reclaimMinAgeMs` is never refused" follows from the code: argument below. Q: can a tenant use the order? Partly; see "held". One mutant survives: the floor is tested only for the requester's own segments (Y1). |
| **M-3** | **Partly fixed.** The closed day was run, the price is now in rows as well, and the budget is charged at the start of each merge. But the run does not support "this is the run S10 lost" (new N-3). The metric path's charge has no test (Y8, new N-5) | Rows price, charge and finally: correct by reading. R4 and X4 kill their mutants. The `Compact` RPC's 15 s budget is a one-line pass-through of `cpuBudgetMs` into `compactTenant`, whose run budget is tested. Agree it needs no test of its own beyond `tsc`. |
| m-1 | Fixed; agree | `spent` is accumulated by `charge` and deducted in `finally`; R4 kills R4m (re-run here). Only the signal path's `charge` is tested; the metric path's is not (Y8 survives). |
| m-2 | Fixed; agree. **No segment can be wrongly taken as admitted** | `already_admitted` needs three things: the read is incomplete, the stream is still the listed incarnation, and `recordedThrough ≥ seg.seqHi`. `recordedThrough` moves only on `recorded()` with a logged watermark, at segment boundaries, in that incarnation. So the segment's rows are in the ledger's log. The guard can be no tighter: `≥ seqLo` is equivalent, since recording is at boundaries. F2a is killed (re-run here). The tail of S18's second run shows 6 `describe` calls, which this path makes only for an incomplete segment, so it does fire on Cloudflare. |
| m-3 | Fixed; agree. **No deadlock, no starvation** | `Limiter` is a FIFO counting semaphore. No caller acquires inside a held slot: `onFlushed` holds one slot for its KV read, KV write and queue send, in sequence, and the dead-letter write holds one. A waiter is served in order. **No test**: Y6 (`onFlushed` outside the limiter) survives, as the builder said it would. |
| m-4 | Fixed; agree | The wait stops after 1.5 s without progress, or at `logWaitMs`. F4 is killed. **The restart of the stall clock when the log moves has no test** (Y5 survives). A log that advances slowly would be cut at 1.5 s. That costs a retry, not data. |
| m-5 | **Not fully fixed** | The text now says what was measured and when, but two claims still outrun the evidence: N-1 (throughput from `b34ca10`, before the floor) and N-3 ("the run S10 lost"). |
| m-6 | Fixed as far as can be checked | The diagnosis (a 300 ms TTL with 200 ms waits) is plausible. The first review's failure cannot be tied to a line (vitest reported a transformed line, 906, of a 348-line file). With 600 ms margins, the test passed in the 160-test run here. |
| m-7 | Agree with the builder's table | The 4 re-run here (M2a, X13, F2a, R4m) were killed by the tests the READMEs name. The builder's logs for the other 16 (`swrite-mut-*.log`) match the table. Four new survivors are in "Mutants". |
| n-1 | Fixed; agree | `rearm` is set on a discard and cleared by `arm()`. A `reserve` re-arms before answering, and an append's commit re-arms. An append that reclaims and is then refused (N-2) leaves `rearm` set until the next `arm()`. That is harmless: the alarm fires once with nothing to do. |
| n-2 | Fixed; agree (see M-3) | |

### Why the price equals what the discard frees (M-2)

- **The price.** For each candidate, the price is `segment.bytes`, which `sealStream` writes as `SUM(batch.bytes)` over the segment's batches, all held at seal.
- **The discard.** `discardThrough` frees `SUM(batch.bytes) WHERE seq <= hi AND payload IS NOT NULL`.
- **Why they match.** Between seal and discard, a batch's payload is nulled only by `discardThrough`, which also deletes those segments and moves the fence. Candidates are a prefix in sequence order above `discardedThrough`, recorded and at segment boundaries, with no gap: the recorded prefix is contiguous, and `recorded()` stamps every segment through the watermark. So the two sums are over the same rows.
- **The checks agree.** `roomCheck(…, freed)` takes the same quantities off `held`, `totalBytes` and the sharers that the discard takes off `bufferedBytes`, `totalBytes` and `retainedBytes`.
- **Nothing can intervene.** There is no await between pricing, discarding and joining the group or taking the grant.
- **Memory after eviction.** `retainedBytes` and `bufferedBytes` are rebuilt from the same SQL. Z3 checks memory against SQLite after every step, evictions included.
- **The pre-filter is only a shortcut.** It prices every retained byte, whatever its age. It can say "might admit" when the floored candidates do not, and the loop then refuses without discarding.

### Why the restated bound holds, and why the model needs no rerun (M-1)

**The bound.** A reader that plans at t₀ needs a segment above its plan watermark. The coordinator plans
from the ledger's committed watermarks, which are at or above anything already recorded. So such a
segment was recorded at some r > t₀. The reclaim never discards it before r + `reclaimMinAgeMs`, and
the alarm never discards it before r + `retainRecordedMs`. An attempt that ends before t₀ + min(the
two) is never refused.

**Two caveats.**
- The bound is the **minimum** of the two constants. Nothing checks that `reclaimMinAgeMs ≤
  retainRecordedMs`: the tests set `retainRecordedMs` to 0 with a floor of 0.
- Both readings are of the shard's own `Date.now()`, so the bound holds per object. A clock step
  across a move of the object only makes the floor more conservative, because `at` is the running
  maximum along a stream.

**The model.** `spec/viz.qnt` `discard(sid, h)` is enabled for **any** recorded boundary `h ≤ rec`,
nondeterministically. Its only timing is the optional guard: no discard while an attempt planned
before the segment was recorded still needs that shard. The reclaim is a discard of a recorded prefix
at a boundary, so the code's behaviours stay a subset of the model's (spec S7). The floor is exactly
what the guard abstracts, with the constant changed. The model has one query and per-shard streams;
tenants are independent streams, so several tenants add nothing the guard does not cover. Agree: no
rerun is needed.

## New findings

Counts: **0 blockers, 1 major, 4 minors, 2 nits.**

### N-1 (major): the head's only stage run shows 429s at a load where the run before the floor had none; D82, DESIGN and the PR still quote the earlier code's throughput as current

- **What the data say** (measured on Cloudflare, read here from the builder's raw client results
  `s18b/ops/h2?-c?-a.json`; no new Cloudflare call):
  - **Second run** (`e008a29`: the review's fixes, `reclaimMinAgeMs` 5 s, one tenant, two span shards,
    4 clients). 300 requests of 8,200 spans in three phases of about 35 s each, about 23,000 spans/s.
    **59 of 359 attempts were 429** (16 %), every one with `Retry-After: 1`, the shard's backpressure
    value. Per client and phase: 1 to 10. The first 429 in each phase came **5.6 to 10.9 s** after it
    started. All 300 requests were accepted (at most 5 attempts). Ack p50 932 ms, p99 1,732.
  - **First run** (`b34ca10`: no floor; the reclaim of that time gave up everything at once). The
    "sustained" shape, 4 × 40, **1,312,000 spans in 55.5 s (23,600/s): 160 of 160, 0 attempts 429**.
    The "paced" shape: 0 of 60.
- **What it suggests (not proven).** The same rate and client count went from 0 % to 16 % of attempts
  refused once the floor was in. The first refusal comes just after the floor's 5 s. This is what the
  floor would do: about 5 s of a tenant's recorded payloads now count against its 64 MiB per shard,
  on top of its unflushed backlog (S18 flush lag 2.8–6.3 s). The run was not built to compare. The
  stage was cold after a deploy, the commits differ in more than the floor, and the spans were
  back-dated. So this is a lead, not a measurement of the floor.
- **What the text says.** None of this is in the text:
  - The S18 README reports "59 of 359 attempts 429" without comparing it to run 1.
  - D82 ("a tenant needs more than about 29,000 spans/s" in "Would change if") and DESIGN §4.3
    ("one tenant on two span shards took 28,800 spans/s") quote run 1 as the current capacity.
  - The pull request says the first two S10 faults "were measured fixed on Cloudflare (S18)". That
    was measured on a reclaim the review replaced.
- **Why major.** The 5 s floor trades write admission for read availability. That trade is the M-1
  fix, and its write side is the decision's headline claim. The only measurement of the code being
  merged points the wrong way, and it is not reported. The first review's own rationale for a floor
  ("3 s … does not bring S10's refusals back") was a model, and this lead contradicts it at 5 s.
- **Smallest fix.**
  - Run the counterfactual AGENTS.md asks for: one stage at the head, the sustained 4 × 40 shape,
    alternating `reclaimMinAgeMs` 5 s and 0 (`configure` per shard), at least two runs each. Count 429s
    by scope (tenant or shard) and the shards' `reclaimedBytes`. Pair it with M-1's query experiment
    so both sides of the trade are measured on the same load.
  - Until then: in D82, DESIGN §4.3, the S18 README and the PR, label 28,800/s and "no 429 at 23,600/s"
    as measured at `b34ca10`, before the floor, and state the second run's 16 % beside them.
  - Choose the floor from the two experiments, not from the model.

### N-2 (minor): a metric append refused after the room check has already given up other tenants' recorded payloads (M-2's "a refused append gives up nothing" does not hold for metrics)

- **Where.** `shard/src/shard.ts` `admit`. The order is: `roomRefusal` (which now discards), then
  three refusals that can still follow:
  - the `n_series` header check: `invalid`;
  - `unreadableWindows`: `backpressure`/`overload`;
  - the series limit: `series_limit`.
- **Reproductions** (measured here, `shard/test/zz-review2.test.ts`):
  - **Z1.** Setup: `shardMaxBytes` 1,000, floor 0. `b` records 600 bytes. `a` holds 300 bytes of one
    series under a limit of 1.
  - **Z1 result.** `a` appends 300 bytes carrying a new series. The append is refused
    **`series_limit`**, but `reclaimedBytes` is 600 and `b` is `discardedThrough` 2. `b`'s reader at
    watermark 0 is answered **`stale_watermark`**.
  - **Z1b.** The same with a header that does not match its ids: refused **`invalid`**, 600 bytes
    given up, `b`'s reader refused.
- **Effect.** A tenant at its series limit on a full shard, retrying, strips other tenants' recorded
  payloads that are older than the floor. That tenant gains nothing from it. This is M-2's
  pattern, bounded now by the 5 s floor, so the restated F5 bound still holds. Longer attempts are
  refused more often than they need to be.
- **The same at request level.** A `reserve` reclaims for a request whose appends are then refused
  `series_limit` under the grant. A reserve cannot know series, so this one is inherent, and worth a
  sentence in D82.
- **Fix.** Have `roomRefusal` return the prefix to discard instead of discarding it. Discard it in
  `admit` after the series check. `metered.w.add` must move after the discard too, or a refused
  append keeps its ids counted, as it already does today. Everything is synchronous, so nothing can
  intervene. Z1 and Z1b, inverted, are the tests.

### N-3 (minor): the closed-day run does not support "this is the run S10 lost", and logs, the costliest table there, are still priced by bytes only and were never run on a closed day

- **What S10's killed run was.** It was S10's closed-day maintenance invocation over spans,
  `trace_index` **and logs**, with up to 8 unpriced merges. S10's worst single merge was logs (10.2 s);
  its 8-merge runs took 21–28 s.
- **What S18's second run was.** It wrote spans only ("no logs were written in this run"). Its closed
  day was mostly **one level-1 file lifted per step**: 17 invocations, max 7.4 s.
- **What that supports.** "Spans' closed-day merges, priced, stay far under the limit." It does not
  support "This is the run S10 lost at 30 s; here it used a quarter of the limit", which the S18 README
  and the PR both say.
- **What is left unmeasured.** Logs have `CPU_MS_PER_KROW` 0, so bytes only, at 700 ms/MiB. D82's own
  bound from S10 is "at least 640 ms/MiB". No logs merge, open or closed day, has run on Cloudflare
  since D82.
- **The rows price's margins are thin, but bounded.** Spans are priced at 65 ms per thousand rows
  against a measured maximum of 61; `trace_index` at 12 against 11.6. Both come from one stage, one
  generator and n = 43 invocations. The 2× headroom between the 15 s batch budget and the 30 s limit
  covers this.
- **Fix.** Reword both sentences to "spans only". Add logs to D82's "Would change if" (the closed-day
  run with logs). Or run a logs closed day on the next stage.

### N-4 (minor): at the rows price a closed day's spans step is mostly a one-file rewrite, and three texts still say "one level-2 file per hour"

- **Why the step is smaller now.** At the rows price, a spans step fits about 121,000 rows
  ((8,000 − 100) / 65 × 1,000), about 8.6 MiB at the measured 14,200 rows/MiB. That is smaller than the
  "11 MiB in, by the CPU cap" D82 states. Open-day level-1 outputs are bounded by the same step.
- **What a closed day does.** Two level-1 files rarely fit one closed-day step. So the closed-day pass
  is mostly `group.length === 1 && level < 2` lifts. S18 Phase B shows this: "mostly one level-1 file
  lifted per step". A lift reads, decodes, re-encodes and rewrites a file to change its level,
  costing about 0.5 of its price (28–32 ms per thousand rows, measured), and consolidates nothing.
  Modelled, that adds about half again to a day's spans compaction CPU.
- **Stale text.** DESIGN (§5, spans: "a closed day's spans become one file per hour"), the header of
  `compact/src/compact.ts` and `compact/README.md` still say one level-2 file per hour.
- **Fix.** Correct the three texts and D82's "11 MiB". Then decide whether a single-file lift of spans
  is worth its CPU and R2 writes (a level that is never rewritten would be a decision of its own), or
  measure what the read side gains from level 2.

### N-5 (minor): four properties of the fixes have no test (surviving mutants)

| Mutant | Survived | Consequence if it shipped |
|---|---|---|
| **Y1**: other tenants' segments are not floored (the floor holds only for the requester's own) | `reclaim` + `reserve` (36 of 36); `reclaimMinAgeMs` appears in no other shard test | The cross-tenant reclaim gives up another tenant's just-recorded segment: the restated F5 bound fails for every tenant but the writer. The floor test uses one tenant. |
| **Y8**: a metric merge never calls `charge` | compact `budget` + `compact` (26 of 26), stack `budget` (2 of 2), and the **whole compact suite (43 of 43) and whole stack suite (52 passed, 1 skipped)** | `consumeMaintBatch` deducts only `spent` now. Metric merges would cost the batch's budget nothing: every tenant gets the full 15 s, which is S10's kill. R4 uses a stand-in run, and X4 a logs merge. |
| **Y5**: the stall clock never restarts when the log moves | flush `throughput` (14 of 14) | A slowly advancing log is cut at 1.5 s: a retry, not data. |
| **Y6**: `onFlushed` outside the shared limiter | flush `consumer` + `throughput` (32 of 32) | Up to three extra connections (latency only). The builder named this gap. |

**Fix.** One test each:
- Y1: the floor across tenants. `b`'s segment is young, `a` needs it: refused, `b` kept.
- Y8: a metric merge's price passed through `charge`, and a batch where tenant `a`'s metric run
  throws after merging.
- Y5: a log that advances every 1 s finishes inside a 3 s wait with a 1.5 s stall.
- Y6: a peak of six across PUTs and `onFlushed`.

### n-1 (nit): a tenant-scope refusal whose own recorded payloads are young reads every other tenant's segments

If the requester's own recorded payloads are younger than the floor, the pre-filter (which prices
every retained byte, whatever its age) passes. The loop then reads `reclaimable` for every tenant
holding retained bytes, at most 16 rows each, and calls `roomCheck` per candidate. Only the
requester's own bytes can turn a tenant-scope refusal into an admission, so the others are read for
nothing. This is cost only, on the path that refuses: once per refused append, at most every
`Retry-After` (1 s) per sender. Skip the others when the refusal is tenant-scope and the own prefix is
exhausted.

### n-2 (nit): the reclaim's cross-tenant step serves the tenant over its share

Within its fair share, a tenant is admitted up to the hard ceiling without any reclaim. So other
tenants' recorded payloads are given up only for a tenant **over its fair share** (or at the 2× ceiling
or its own cap). A tenant whose flush is behind has nothing recorded of its own, so for it "own first"
takes nothing and others pay at once. This is within the restated bound and is the trade D82 chose:
those bytes are free room as far as the shard's budget goes. But "the appending tenant's own, then
other tenants'" (DESIGN §4.3) reads as fairer than it is. One sentence would say who triggers it.

## What I attacked and found held

- **Price = freed, before and after eviction.**
  - The argument is above.
  - Z3, 250 random steps over three tenants mixing appends (50–450 bytes), seals, records at random
    boundaries and evictions:
    - more than 20 refusals, none of which changed `reclaimedBytes` or any fence;
    - more than 5 admissions that reclaimed;
    - `bufferedBytes`, `retainedBytes` and `totalBytes` equal to SQLite after every step;
    - each tenant at or under its cap, and the shard under 2× its budget, throughout.
  - Z2: the floor and the price after two evictions. Young: refused, nothing given up. Aged in
    SQLite: admitted, freeing exactly 900.
- **A refused room check, reserve or probe gives up nothing** (for the room refusal itself). R1, R2 and
  the builder's M2a and M2b. N-2 is the exception, after the room check.
- **Order.** The requester's own come first, then others oldest first, by a stable sort with `at`
  non-decreasing along each stream, so each stream's discard is a prefix. Discards stop at the first
  admitting prefix. The order cannot make a tenant lose a segment younger than the floor (but see Y1:
  untested).
- **`already_admitted` cannot mark an unadmitted segment** (m-2 above). **The limiter cannot
  deadlock** (m-3 above).
- **The budget.**
  - `charge` comes after the price check and before any read or write. It is called for
    `merged`, `conflict`, `error` and throws alike.
  - `compactTenant` limits each tenant's run to what is left. `consumeMaintBatch` deducts what was
    charged in `finally`.
  - A merge can never start past the batch's 15 s of model: a step over what is left answers
    `budget`, and maximum steps are 8 s.
  - At the rows price, measured single merges were 0.43–0.93 of it (computed from the tail), so an
    invocation is modelled at 15 s or less.
- **Labels.** S18's README, D82 and DESIGN mark the rows price "modelled" and "not run on Cloudflare",
  and give the commit and window of each measurement. The cost (US$0.046 against a stated worst case of
  US$1.10) is labelled list price from analytics. The stage's deletion and inventory are recorded.

## Not checked

- Anything on Cloudflare. N-1 rests on the builder's raw client files, re-tallied here
  (`s18b/ops/*-a.json`), not on a new run. The refusal scope of the 59 429s cannot be read from the
  tail sample (no shard log line carries it).
- `tsc`, and the edge, ledger, query and deploy suites.
- The builder's remaining mutants (16 of 20 not re-run). Y1, Y5 and Y6 were not run against their
  components' whole suites. Y8 was run against the whole compact and stack suites. A grep shows no other test that sets the floor or drives the log wait,
  consumer limiter or reclaim with several tenants.
- The flaky test's root cause (m-6): not reproduced, as with the builder.

## Verdict

**Approve with changes.**
- **What holds.** The majors are fixed in substance: the reclaim is priced, prefix-wise, floored, and
  gives up nothing on a refused room check, reserve or probe. The restated F5 bound is true of the
  code, and the model needs no rerun. The CPU budget is charged as merges start. Nothing found loses
  or hides an acknowledged row.
- **Before merge.**
  - **N-1**: label the throughput figures as pre-floor and state the second run's 429s. The
    counterfactual can follow, but should precede building on the 5 s choice.
  - **N-2**: move the discard after the series check (small, tested by Z1 and Z1b).
  - **Y1 and Y8**: a test each. One guards the restated bound across tenants; the other guards the
    m-1 fix on the metric path, which is the path production runs today.
- **Can follow.** N-3 and N-4 are text and an efficiency question.

## Reproduction index

The reviewer's test file, logs and mutant script were kept in the scratch area (`r2/repro/`,
`r2/logs/`, `r2/mutants.py`, `r2/mutants.txt`). The worktree and the mutant copy were removed.

| Id | Test | Result here |
|---|---|---|
| Z1 | `shard/test/zz-review2.test.ts` "Z1" | append refused `series_limit` after `reclaimedBytes` 600; `b` `discardedThrough` 2; `b`'s reader `stale_watermark` |
| Z1b | same, "Z1b" | refused `invalid` after 600 bytes reclaimed; `b`'s reader `stale_watermark` |
| Z2 | same, "Z2" | after eviction: young refused, nothing given up; aged in SQLite, admitted, 900 freed, totals 300 |
| Z3 | same, "Z3" | 250 random steps, 3 tenants, evictions: >20 refusals, 0 gave anything up; >5 reclaims; memory = SQLite each step; caps hold |
| N-1 | builder's `s18b/ops/h2?-c?-a.json`, tallied with a node one-liner | 300 accepted, 59 of 359 attempts 429 (Retry-After 1), first 429 5.6–10.9 s into each phase, ack p50 932 / p90 1,315 / p99 1,732 |
| mutants | `r2/mutants.py` on a copy | builder's 4 of 4 killed; reviewer's Y1, Y5, Y6, Y8 survived (Y8 the whole compact and stack suites too) |

## Mutants

On a copy of the worktree in the scratch area (`r2/mut`), the file restored after each. Each run had
a module cache of its own, made fresh and deleted. The unmutated files passed first (the table above).

| # | Mutant | Run against | Result |
|---|---|---|---|
| B1 | builder's M2a: a refused request gives up what it priced (the code before) | shard `reclaim` | killed (7 tests) |
| B2 | builder's X13: the reclaim does not lower `totalBytes` | shard `reclaim` | killed ("for the shard's budget, gives up any tenant's…") |
| B3 | builder's F2a: any segment no longer held is taken as admitted | flush `throughput` | killed ("m-2: … NOT recorded still ends the run `segment_incomplete`") |
| B4 | builder's R4m: the batch deducts only a returned report | stack `budget` | killed (R4) |
| Y1 | other tenants' segments not floored | shard `reclaim` + `reserve` | **survived** (36 of 36) |
| Y5 | the stall clock never restarts when the log moves | flush `throughput` | **survived** (14 of 14) |
| Y6 | `onFlushed` outside the shared limiter | flush `consumer` + `throughput` | **survived** (32 of 32) |
| Y8 | a metric merge never calls `charge` | compact `budget` + `compact`; stack `budget` | **survived** (26 of 26; 2 of 2) |
| Y8c | Y8 | compact, whole suite | **survived** (43 of 43) |
| Y8t | Y8 | stack, whole suite | **survived** (52 passed, 1 skipped) |

The builder's README tables (20 of 20 killed) agree with the four re-run and with the builder's own
logs for the rest.

## Summary row for design/REVIEW.md

| `reviews/d82-signals-write-r2.md` | Re-check of D82's fixes (`8c9894a`) for the first review's findings, S18's second stage run, and faults the fixes introduced | M-2 fixed for room refusals (price = freed by argument and by a 250-step random test with evictions; a refused room check, reserve or probe gives up nothing); M-1 fixed in the code, the restated F5 bound (attempt < `reclaimMinAgeMs`) true of it, no model rerun needed (the model's `discard` is any recorded prefix); M-3 partly (closed day run for spans only; rows price and charge-at-start correct); m-1–m-4, m-6, n-1, n-2 agreed (no wrong `already_admitted`, no limiter deadlock); m-5 not fully. New: 0 blockers, 1 major (N-1 the head's own stage run had 59 of 359 attempts 429 at about 23,000 spans/s where the pre-floor run had 0 of 160 at 23,600/s, first 429 5.6–10.9 s into each phase; D82, DESIGN and the PR still quote the pre-floor 28,800/s as current; the floor's counterfactual not run), 4 minors (N-2 a metric append refused `series_limit` or `invalid` after the room check has already given up another tenant's recorded payloads, reproduced; N-3 "the run S10 lost" overstated: spans only, logs still bytes-priced and never closed-day measured; N-4 a closed day's spans step is mostly a one-file rewrite at the rows price and three texts still say one level-2 file per hour; N-5 four surviving mutants: the floor across tenants, the metric merge's `charge`, the log-stall clock's restart, `onFlushed` under the limiter), 2 nits. Shard 160/160 with the reviewer's 4; flush, compact, stack files 54/54, 26/26, 2/2; builder's mutants 4 of 4 re-run killed, Y8 survives the whole compact and stack suites. Approve with changes | |

## Dispositions (the builder, 2026-12-05)

Worked in the order the re-check set. Commits on
`claude/cloudflare-observability-platform-ibaqya-signals-write` after `0c56092`; every suite run with a
module cache of its own, at most 2 workers, without Cloudflare credentials; mutants on a copy of the
tree in the scratch area, each with a fresh module cache; the stage steps alone with credentials.

| Finding | Disposition |
|---|---|
| **N-1** | **Measured, decided, labelled** (`9e37e03`, `48b86c8` the plan and worst case before deploying; `f085ea3` the results, the labels and the decision). The counterfactual ran on stage `s18` at `9e37e03` (2026-12-05 04:48–05:16 UTC, measured on Cloudflare): one warm-up discarded, then the sustained 4 × 40 alternated 5 s, 0, 0, 5 s, 5 s, 0 (`configure` on the tenant's two span shards before each round), spans not back-dated, a 60 s pause between rounds; each side then tuned with 8 × 30 (two rounds each), and a floor of 2 s once at each shape. **4 × 40: 5 s 21,164–25,822 spans/s (mean 23,300), 179 of 659 attempts 429 (27 %); 0: 24,294–27,253 (mean 26,100), 58 of 538 (11 %)**, all 160 requests accepted every round. **8 × 30: 5 s 24,722–25,185, 55 % (6 and 1 of 240 not accepted after 8 attempts); 0: 27,249–30,542, 44 % (0 and 1)**. 2 s: 23,827 at 8 × 30 (59 %), 24,577 at 4 × 40 (17.5 %), not measurably between. So the floor costs about 11–14 % of one tenant's sustained spans/s and 1.25–2.5 times the 429s; the spans/s ranges overlap at 4 × 40, the 429 rates do not. Every shard refusal was a `reserve` on `shared/c1/traces/1`, which took 63 % of the bytes; the shards reclaimed the same on both sides (about 476 MiB a 4 × 40 round). Even with no floor, 8 × 30 had 42–47 % of attempts 429 where the first run (`b34ca10`) had 2 %: not all of the difference since that run is the floor (the reclaim that gives up only as much as it needs is the lead, not checked). The 429s carry no text, so their scope was read from the shard's counters (some came from the edge without reaching the shard). **Decision** (D82, "The floor's length", replacing the review's choice from a model): keep 5 s; 0 removes spec F5's bound for readers, 2 s bought nothing measurable, more slots per tenant buy throughput without giving up readers; would change if the query experiment shows reads refused rarely at 0. **Labels**: 28,800 spans/s, "no 429 at 23,600/s" and the PR's "measured fixed" are marked as measured at `b34ca10`, before the floor, with the third run beside them, in D82 (its measured paragraph and "Would change if", now "about 25,000 spans/s on two span shards"), DESIGN §4.3, S18's README, the flush and shard READMEs, the design page and the PR body. Cost US$0.47 at list prices (worst case stated: US$3.00, amended to US$4.50 before four more rounds); stage deleted 05:17–05:54 UTC, no `viz-s18-` name before or after, nothing else changed but another builder's own `viz-s17-*` deletions. **Not done:** the read side of the trade (M-1's query experiment) on the same load. |
| **N-2** | **Fixed** (`e3185aa`). `roomPlan` prices and returns the prefix to give up (`through`) or the refusal; `admit` gives it up only after the `n_series` check, an unreadable series window and the series limit, and before `metered.w.add`; `roomRefusal` (reserve) discards as before. Tests: the re-check's Z1 and Z1b inverted (refused `series_limit` / `invalid`: `reclaimedBytes` 0, `b` not discarded, `b`'s reader answered; the next admitted append reclaims 600). Mutants N2a (the discard before the series checks, the code before) killed by both, N2b (the discard after the last refusal dropped) by 12 tests. The `reserve` case (series unknown at reserve time) is inherent and said in D82 and `shard/README.md`. |
| **N-3** | **Fixed in the text, logs left unmeasured** (`9e4a64d`; the S18 README's sentence in `48b86c8`). The closed-day run is "spans and trace_index only" in D82, DESIGN §5.2, S18's README and the PR body; "the run S10 lost" is withdrawn. Logs are said to be priced by bytes only and never merged on Cloudflare since D82, in D82, DESIGN §5.2 and compact's known risks; the logs closed day is in D82's "Would change if", to run before logs are enabled in production. Logs are not priced by rows: there is no measurement to set it from. The rows price's thin margins are in compact's known risks. |
| **N-4** | **Text fixed; the lift's worth left open** (`9e4a64d`). DESIGN §5, the `compact.ts` header, `compact/README.md` and D68's paragraph in DECISIONS say that a closed day's spans go to level 2 per hour, mostly one level-1 file lifted per step, several level-2 files an hour. D82's "11 MiB" is now logs' (bytes) figure beside spans' about 121,000 rows, 8.6 MiB at S18's density. Whether a single-file lift is worth its CPU and writes is not decided: recorded as open in D82's Cost and compact's README; it needs the read side's gain from level 2 measured. |
| **N-5** | **Fixed** (`e3185aa` Y1, `3eb71c0` Y5, Y6, Y8). Y1: a young segment of `b` is kept when `a` needs it, refused, and goes once aged. Y8: a metric merge's price passes through `charge` as it starts (the batch-throws half is already R4 in stack). Y5: a log advancing every second, waited for to its end with a 1.5 s stall and a 4 s wait. Y6: the peak of R2 requests in flight and `onFlushed` together is six. All four killed (`swrite-mutants2.py`), with the round-1 mutants that touch the moved code re-applied (M2b′, M1a′, M1d′, X13′): **10 of 10**. Tables in the shard, flush and compact READMEs ("Mutants of the re-check of D82"). |
| **n-1** | **Fixed** (`e3185aa`). When the requester's own prefix is exhausted and the refusal is still for its own cap, `roomPlan` returns the refusal without reading other tenants' segments. Not run as a mutant: removing it changes no answer (equivalent). |
| **n-2** | **Fixed in the text** (`9e4a64d`). DESIGN §4.3 and D82 say that other tenants' payloads go only for a tenant over its fair share of a full shard, so a tenant whose flush is behind takes others' at once. |

**Suites at the head** (2026-12-05, a fresh module cache each, 2 workers, no credentials): shard 161,
flush 76, compact 44, stack 52 passed and 1 skipped (gateway 4), edge 163, ledger 120, query 176, deploy
371 and `node --test` 203, all passed; `npx tsc --noEmit` clean in all eight.
