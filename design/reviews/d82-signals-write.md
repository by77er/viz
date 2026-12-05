# Review: D82, the write side keeps up with trace ingest (recorded payloads give way to appends, flush in parallel and waiting for the log, compaction priced in CPU)

Reviewer: did not build D82 and was not given the builder's reasoning beyond the repository and the
pull-request text. Read-only on the shared tree except for this file: nothing else was edited,
committed, pushed or deployed. Every reproduction and every mutant ran in a detached worktree and a
copy of it in the scratch area; tests used at most 2 workers, under the machine lock, with a module
cache inside the worktree or the copy (`--fsModuleCachePath`; one directory per component, which for
three mutants was not enough: see "Mutants"). No Cloudflare call; Cloudflare credentials removed from
every command. Date: 2026-12-05.

## Scope and what was run

- **Commit read.** `405549e` on `claude/cloudflare-observability-platform-ibaqya-signals-write`
  (`git diff origin/main 405549e -- shard flush compact stack edge contracts`: no contract file
  changes).
- **Files read.** `design/DECISIONS.md` D82 (and D77, D30, D51, D61 for context); `design/DESIGN.md`
  §4.3, §5.2, §6.2; `design/UPGRADES.md` §5; `spec/README.md` F5, F7, F8, S8 and the "assumed, not
  fixed" list; `contracts/BATCH.md` ("What a refusal stored"), `contracts/LEDGER-LOG.md`;
  `shard/src/shard.ts` (`load`, `roomRefusal`/`roomCheck`, `reserve`, `admit`, `recorded`,
  `tailRead`/`tailPage`, `discardThrough`, `discardRecorded`, `alarm`, `arm`, `lowerThanLedger`);
  `flush/src/flush.ts`, `flush/src/consumer.ts`; `compact/src/compact.ts`, `compact/src/index.ts`;
  `stack/src/maintain.ts`; `query/src/coordinator.ts` (`snapshot`, `readTail`, `pageRefusal`,
  `MAX_REFUSALS`); `edge/src/early.ts`; the READMEs of `shard/`, `flush/`, `compact/`, `stack/`,
  `edge/`; `spikes/s18-signals-write/README.md`, `spikes/s10-signals-trial/README.md` ("Ingest",
  "Compaction"); the new tests (`shard/test/reclaim.test.ts`, `edge/test/atomic.test.ts` "D77 with
  D82", `flush/test/throughput.test.ts`, `compact/test/budget.test.ts`, `stack/test/budget.test.ts`).
- **Run here** (local workerd, measured here): see "Reproduction index" and "Mutants" at the end.

## Findings

Counts: **0 blockers, 3 majors, 7 minors, 2 nits.**

### M-1 (major): the reclaim removes the timing assumption the read side's liveness rests on (spec F5); under write pressure a query attempt is refused once per recorded segment, and a query is 503 after four

- **Where.** `shard/src/shard.ts` `roomRefusal` → `discardRecorded` → `discardThrough(tenant, s,
  s.recordedThrough)`; `query/src/coordinator.ts` `pageRefusal` (`stale_watermark` → re-plan) and
  `MAX_REFUSALS = 3` (the fourth refusal of one shard throws `unavailable`).
- **What changed.** Before D82 a recorded segment's payloads stayed `retainRecordedMs` (30 s), so a
  query attempt shorter than 30 s from its plan to its last tail page was never refused. That is not
  incidental: `spec/README.md` F5 names it ("A query attempt is refused once per discard unless it is
  shorter than `retainRecordedMs`"), the TLC run `fixed_timing_no_restart` proves "no attempt is ever
  refused" under it, and the spec lists "query attempt < `retainRecordedMs`" among the assumptions that
  are load-bearing. DESIGN §6.2 still says "Shards keep recorded segments for a short bounded time, and
  a refused split is retried on its own … so a busy shard cannot make a whole query loop". With D82 a
  tenant at its cap (or any tenant, through the shard-wide reclaim: M-2) keeps recorded payloads for
  **zero** seconds: the next append after each `recorded` discards them. And D82 makes `recorded` come
  sooner (the run now waits for the log and records its last segment itself, where before that came
  on a retry 5 s or more later). The fence then moves once per recorded segment, and every query that planned before a
  move and reads the tail after it is refused (`stale_watermark`, re-plan). D82 does not mention F5, and neither the spec nor
  DESIGN §6.2 was updated.
- **And it discards more than it needs.** `discardRecorded` discards **every** recorded segment of
  the tenant, not the oldest ones that would free the room. A query planned one segment back is refused
  even when giving up only the oldest segment would have admitted the append (reproduction R3: 100
  bytes needed, both recorded segments given up, a reader at watermark 2 refused with
  `discardedThrough: 4`). `shard/README.md` "Risks" names this ("simpler") but not its cost to queries.
- **Size, modelled, not measured.** If a shard at the cap records every `T` seconds and an attempt's
  plan-to-last-tail-page takes `w`, an attempt is refused with probability about `w/T` for that shard,
  and the query fails when that happens four times running. At S18's wide shape (28,800 spans/s on two
  span shards, at the cap; flush wall p50 2.8 s, queue lag 2.8–6.3 s) `T` is about 1–5 s. A short
  query (`w` 0.2–0.5 s) is refused on roughly 5–50% of attempts per shard and fails rarely; a split
  metrics query whose parts read the rest of the tail seconds after the plan (§6.2, `w` ≥ `T`) is
  refused on most attempts and fails often. These are ranges from the figures above, not a measurement: **S18 ran no query at all** ("reads of what was
  stored" are listed under "Not done"). The experiment that settles it: S18's wide shape with a
  closed-loop query client per signal, counting `stale_watermark` re-plans and 503s, on main and on
  this branch.
- **Smallest fix.** (1) Reclaim oldest first and only as far as needed: `discardThrough` already takes
  any recorded segment boundary; loop over the tenant's recorded segments in sequence order, discard
  through each, and re-check after each (at most 16 segments of 4 MiB per tenant). (2) Keep a floor:
  never reclaim a segment recorded less than `reclaimMinAgeMs` ago (a few seconds, at least the
  coordinator's p99 plan-to-last-tail-read), except to stay under the hard ceiling. A 3 s floor still
  allows 64 MiB / 3 s ≈ 21 MiB/s per shard, ten times S10's paced rate, so it does not bring S10's
  refusals back. (3) Update spec F5 (and the "assumed, not fixed" list) and DESIGN §6.2 with the new
  bound, and add a test: a reader planned one segment back survives a reclaim that needs one segment.

### M-2 (major): a refusal still gives up recorded payloads, other tenants' included; a tenant over its fair share that is refused anyway makes every other tenant's queries re-plan, and so does a probe from a tenant the shard does not know

- **Where.** `roomRefusal`: for a shard-scope refusal it runs `discardRecorded` on **every** stream,
  then re-judges, and returns the refusal if it still stands; what was discarded stays discarded. It
  runs the same way from `reserve` with `hold: false` (edge's probe before decoding, D77), which by its
  contract "answers the same question without holding anything" (`contracts/BATCH.md`).
- **Reproductions** (measured here; `shard/test/zz-review.test.ts`):
  - **R1.** `shardMaxBytes` 1000, tenant `a` holds 800 unrecorded bytes (its flush is behind: over its
    fair share of two). Three times: `b`, well inside its share, records one segment; `a` appends 300
    and is **refused** (`backpressure`, scope `shard`, nothing admitted); `b`'s reader planned before
    the record is answered **`stale_watermark`**. Three refusals of `b`'s query out of three rounds,
    all caused by a tenant that gained nothing; a fourth makes `b`'s query a 503 (`MAX_REFUSALS`).
    The builder's own test "for the shard's budget, what is left after giving up every tenant's
    recorded payloads is judged again" asserts this behaviour (`b`'s 300 given up, `a` refused).
  - **R2.** A `reserve` with `hold: false` from a tenant `z` the shard holds nothing of, for 2,000
    bytes on a 1,000-byte shard (refused by the hard ceiling whatever is given up): **refused, and
    `b`'s recorded payloads are discarded** (its reader gets `stale_watermark`).
- **Why it matters.** The noisy tenant (the one over its share, whose flush or ledger is behind) is
  exactly the one that keeps being refused, and each of its retries strips every other tenant's
  retention as soon as anything is recorded: one tenant's backlog becomes every tenant's query
  refusals. §4.3 promises "one tenant's ledger being slow never blocks another tenant in the same
  shard"; this does not block their writes but it does refuse their reads. Fair share under reclaim was
  not measured (S18 had one tenant; PR "What a reviewer should attack" 1 and 2).
- **Smallest fix.** Price the reclaim before discarding: `retainedBytes` per stream is in memory, so
  `roomCheck` can be evaluated with what a reclaim would free (the tenant's own, then everyone's) and
  the discard made **only if that turns the refusal into admission**, and then only as far as needed
  (M-1 (1)). A probe (`hold: false`) never discards: it answers with the priced result, and the real
  `reserve` or append that follows reclaims. Tests: R1 and R2 above, with `b`'s reader answered `ok`.

### M-3 (major): the case D82 cites as fixed, the closed-day compaction killed at 30 s, was not run, and the CPU model is priced on compressed bytes with measured merges up to 2.9× its price

- **Where.** `compact/src/compact.ts` `modelledCpuMs` (`CPU_MS_PER_MIB` × input bytes);
  `stack/src/maintain.ts` `MAINT_CPU_BUDGET_MS = 15_000`; `consumeMaintBatch`.
- **What the evidence says.** S10's kill was a **closed-day** run (`spikes/s10-signals-trial/README.md`:
  "when the 19th closed, the closed-day run was killed at the CPU limit … one more input would have
  failed it again"). S18 lived 30 minutes and ran only open-hour level-1 merges (its README, "Not done
  here"). The PR's first sentence says the change "fixes all three"; for this one the fix is
  unmeasured. S18 also measured actual CPU per MiB "mostly 335–420 ms (spans), with outliers at
  700–2,000 ms" against a price of 700: a single merge up to **2.9×** its price. DESIGN §5.2 says the
  model is "set above what Cloudflare measured"; for those merges it is below.
- **Why bytes is the wrong unit.** CPU follows rows, and rows per compressed byte grows as data is
  merged and sorted: a level-2 merge's inputs are all already-merged files, so it should sit at the
  expensive end of the per-MiB range, the end S18 did not exercise. The ledger knows each input's
  `rows` before the merge (`JobSummary.inputRows` is computed next to `modelledCpuMs`).
- **What it allows (modelled).** Two steps of 7–8 s modelled in one invocation at S18's worst observed
  ratio are about 40–45 s of CPU: killed. One step at 2.9× is about 23 s plus the run's unpriced work
  (expiry, purge, orphan sweep, plans). m-1 below doubles the budget on one more path. A kill is
  recoverable (the step is a `replace`, D30), but a single merge whose real CPU is over 30 s (3.75× an 8 s price)
  would be killed on every retry until dead-lettered, since the same job is chosen again every time.
- **Smallest fix.** Price by `max(bytes × CPU_MS_PER_MIB, rows × CPU_MS_PER_ROW)`, calibrated from
  S18's tail lines (which carry input bytes; add input rows to the log line), and set the invocation
  budget so that budget × the worst observed ratio stays under the limit (e.g. 10 s at 2.9×), or set
  `CPU_MS_PER_MIB` for spans and logs at the worst measured (2,000). Then run one closed-day compaction
  on a stage (the stage must live past a UTC midnight, or the test clock must close the day), and record
  its CPU against its price before claiming the S10 kill fixed.

### m-1 (minor): a maintenance run that throws after merging spends its CPU but not its budget; the next tenant of the batch gets the whole 15 s again

- **Where.** `consumeMaintBatch`: `budget = Math.max(0, budget - (outcome.report.compaction?.modelledCpuMs ?? 0))`
  runs only when `maintainTenant` returns. `compactTenant` throws if a step throws (an R2 PUT or the
  ledger's `replace` failing after the merge), and `maintainTenant` throws after compaction from
  `purgeTenant`, `sweepOrphans`, the ledger plans or `settleMarker`. The CPU was spent either way.
- **Reproduction R4** (`stack/test/zz-review.test.ts`, measured here): tenant `a`'s run throws, `b` is
  given `MAINT_CPU_BUDGET_MS` again (`[['a', 15000], ['b', 15000]]`). With `a` having merged 14 s
  modelled before throwing, the invocation is priced at 29 s: M-3's kill.
- **Smallest fix.** Count the price in `compactTenant` as each step starts (or keep a running total in
  the options object it shares with the caller), and deduct it in `consumeMaintBatch` in a `finally`.

### m-2 (minor): concurrent flush runs of one stream now meet `segment_incomplete` routinely

- **Where.** `flush/src/flush.ts` `writeSegment`: a segment listed as pending whose payloads are gone
  ends the run `error` (`segment_incomplete`), retried after 5 s or more. Before D82 that needed the
  segment to be recorded by another run **and** 30 s old; now a tenant at its cap discards it the
  moment another run records it, and the pipeline reads one segment ahead, so a duplicate run (a
  re-delivered message, the hourly sweep's re-enqueue, a follow-up) fails instead of finding it already
  admitted. Code path, not reproduced. Nothing is lost (the other run recorded it); it costs a retry, an
  error line and queue lag. **Fix:** when `readSegment` returns null or incomplete and the shard's
  `recordedThrough` now covers the segment, treat it as `already_admitted` and go on.

### m-3 (minor): "every R2 request of the invocation goes through one Limiter of six" is not what the code does, and the six-connection budget counts more than R2

- **Where.** `consumer.ts`: only `putFile` goes through `c.r2`. The dead-letter PUT
  (`writeDeadLetters`), `onFlushed` (`noteFlushed`: a KV read, a KV write and a Queue `send`, from up
  to three runs at once) do not. Cloudflare's list of what counts toward the six simultaneous
  connections includes KV and Queues as well as R2 (training knowledge, not verified here); Durable
  Object RPCs (`readSegment`, `addUnit`, `loggedWatermarks`, `recorded`) are not on that list as far as
  the reviewer knows. Excess connections queue rather than fail, so the cost is latency, not
  correctness. **Fix:** say "every R2 PUT of a run" in D82 and the flush README, or put the KV and
  queue calls of `onFlushed` under the same limiter.

### m-4 (minor): the log wait polls the tenant's ledger up to 13 times per run and holds one of three run slots for up to 3 s

- `flushTenant` polls `loggedWatermarks` every 250 ms for up to 3 s after the last unit. A tenant
  whose metrics pool has many shards flushed in one batch polls its one ledger from three runs at
  once (S18: 101 calls, p50 83 ms, for one tenant on two shards). When a ledger cannot log (R2 failing),
  every run of that tenant waits the full 3 s and then ends `awaiting_log` anyway, and a batch of
  many groups waits about 3 s per three groups more than before. Not measured with more than one tenant
  or a slow log. **Fix:** stop waiting when the logged watermark has not moved for two polls after an
  advance, or skip the wait when the run's first poll already shows the log more than one drain behind.

### m-5 (minor): the design text and the PR say more than was measured

- DESIGN §6.2 "Shards keep recorded segments for a short bounded time …" (M-1); DESIGN §5.2 "a model
  set above what Cloudflare measured" (M-3: S18's outliers are 2.9× above it); spec F5, S8 and the
  "assumed, not fixed" list still state the 30 s retention as the bound; the PR body's "fixes all
  three" (the closed-day run was not exercised); D82's "Measured on Cloudflare" was taken at `b34ca10`,
  before `ad25212` changed the reclaim (disclosed in the PR, not in D82). AGENTS.md "Keep the design text
  true". **Fix:** the edits named, and D82's "Would change if" should add "queries are refused under
  write pressure more than …" with the M-1 experiment.

### m-6 (minor): a flaky shard test

- The first run of the full shard suite in the review worktree (unmutated, a fresh module cache)
  failed one test in `test/reserve.test.ts` (`ok` expected, `backpressure` received; vitest reported
  the transformed line 906). The next three runs of the full suite passed (152 of 152, the reviewer's 3
  tests included), and one run of `reserve` and `reclaim` alone passed (29 of 29); more repeats were
  cut off by the machine lock. So: 1 failure in 4 full-suite runs, the failing test not identified by
  name. A flaky test in the reservation suite is the kind that is retried until green and then hides a
  real failure. **Fix:** run `test/reserve.test.ts` in a loop under load, find the timing it depends
  on (group window, grant TTL, `Date.now`) and pin it.

### m-7 (minor): three of the reviewer's mutants survive; properties with no test

- Mutants of the reviewer's own, on a copy of the worktree in the scratch area, each run with a fresh
  module cache (measured here):
  - **X1, the reclaim's fence not written to SQLite** (`UPDATE stream SET discarded_through` removed
    from `discardThrough`; memory still moves): **survived** the whole shard suite (152 of 152). After
    an eviction the fence is back where it was and a reader at the old watermark is answered `ok`
    with the discarded rows silently skipped (`tailPage` passes over null payloads): a hole. The
    statement is the alarm's, unchanged, but D82 moves it from a 30 s timer onto every refused append.
  - **X4, `compactTenant` charges only merges that ended `merged`** (a `conflict` or an `error` after
    the work is free): **survived** `compact/test/budget.test.ts` and `compact.test.ts` (24 of 24).
    S18 saw duplicate runs answered `conflict` after doing the whole merge.
  - **X5, a run does not settle its in-flight segment writes before a restart or its end**:
    **survived** `flush/test/flush.test.ts` and `throughput.test.ts` (31 of 31).
  - X2 (the reclaim discards sealed but unrecorded payloads), X13 (the reclaim does not lower
    `totalBytes`) and X6 (the log wait tells the shard the last segment's `seqHi` instead of the logged
    watermark): see "Mutants" below; their first run reused one module cache per component and
    loaded an earlier mutant's code.
- Properties with no test besides these: a refusal that gives up nothing (M-2: the suite asserts the
  opposite); the batch budget after a throw (m-1); a query through the coordinator across a reclaim
  (only the shard's own `tailRead` is tested).
- **Fix:** a test per survivor: evict after a reclaim and read at the old watermark (refused); a run
  whose second step answers `conflict` reports both prices; a run whose admission fails while a later
  segment's PUT is pending has no PUT in flight when it returns.

### n-1 (nit): the reclaim does not re-arm the alarm

- `discardThrough` from `roomRefusal` deletes the segments whose `recorded_at + retainRecordedMs`
  set the alarm, and nothing calls `arm()`; the alarm then fires once with nothing to discard (a billed
  alarm invocation). Harmless (the alarm re-arms itself and picks up the fingerprint deadline), but
  AGENTS.md asks for one alarm set to the earliest deadline.

### n-2 (nit): `Compact.compactTenant` (RPC) still runs eight unpriced steps

- `compact/src/index.ts` passes no `cpuBudgetMs`, so up to 8 × 8 s modelled in one call. Not bound by
  `stack/` or deploy (only `compact/wrangler.jsonc`), so not in production; the Workflow runs one step
  per `step.do` and is fine.

## What I attacked and found held

- **Nothing unlogged is given up.** `discardRecorded` discards through `recordedThrough` only, and
  `discardThrough` refuses `hi > recordedThrough`; `recordedThrough` is set only by `recorded()`, which
  flush calls with the ledger's **logged** watermark (`recordLogged` and the log wait both use
  `loggedWatermark`, filtered by incarnation). A ledger rebuild, a new ledger incarnation or a race
  with the alarm's discard cannot lower what was logged; the reclaim and the alarm share one function
  and are idempotent on each other (`hi <= discardedThrough` returns 0).
- **No query gets a hole.** The fence moves in the same synchronous block as the payloads go;
  `tailRead` checks `aboveSeq < discardedThrough` on every page and a cursor is bound to the read's
  watermark, so a read that started before a reclaim and continues after it is refused, never
  short. The coordinator re-plans from the ledger DO's committed watermarks, which are at or above
  what was recorded.
- **`retainedBytes` against storage.** Every path that changes `payload` or `recorded_through` was
  enumerated: `load` (rebuilt from SQLite), `recorded` (adds the newly recorded payload bytes),
  `discardThrough` (alarm and reclaim). `createStream`, `lowerThanLedger` and the lost-stream path of
  `tailRead` touch only streams that hold nothing; there is no tenant deletion path in the shard; the
  fingerprint purge deletes only rows whose payload is already null. The eviction test covers the
  rebuild.
- **D77.** The load check precedes the room check in `reserve` and `admit`, so a refusal for load
  gives up nothing; a refused `reserve` holds no grant; a reclaim stores nothing of the request; a
  grant's room is not reclaimable by others (grants are not payload). The edge two-shard test holds.
- **Flush ordering.** Admission stays in sequence order (`await writes[i]` before `report` for segment
  i), a later write's failure surfaces only at its own turn, and every write is settled before a
  restart or the end of the run. Units and watermarks are as before.
- **Compaction steps.** The price check comes after the plan and before any read or write (`budget`
  leaves the ledger and R2 untouched; tested). The step is otherwise unchanged (D30): a step killed
  mid-way leaves orphans for the sweep, never a listed file that is deleted.

## Not checked, and why

- Anything on Cloudflare (by the rules of this review): M-1's query refusal rate, M-2 with several
  tenants, M-3's closed-day merge, the queue invocations' isolate memory (149.6 MB reported in S18,
  above the documented 128 MB, unexplained; three runs each holding up to two 4 MiB segments add an
  estimated 30 MiB, modelled by the builder and not measured anywhere).
- Whether Durable Object RPCs count toward an invocation's six connections (m-3).
- A local measurement of CPU per MiB for a level-1 → level-2 merge against a level-0 → level-1 one
  (the lead behind M-3's "bytes is the wrong unit").
- The builder's 26 mutants were not re-run; the edge, ledger, query and deploy suites and the stack
  suite beyond two files were not run; `flush` and `compact` `test/signals.test.ts` did not load in
  the worktree (a `bench/node_modules` link missing) and were not run.
- Mutants X2, X13 and X6 (see "Mutants"): their valid rerun did not get the machine lock in time.

## Verdict

**Approve with changes.** Nothing D82 does can lose or hide an acknowledged row: the reclaim discards
only what the ledger has logged, the fence moves with it, and readers are refused rather than given a
hole. The flush changes keep admission in order and are idempotent as before. But D82 buys write
throughput with read availability and does not say so: M-1 removes the bound the spec's liveness
argument rests on and M-2 lets one tenant's refused retries strip every other tenant's retention, and
neither was measured (S18 ran no query and one tenant). Both have one small fix (price the reclaim,
oldest first, with a floor), which should land before this is built on. M-3 should at least keep the
"fixed" claim off the closed-day kill until a closed-day run is measured, and change the price to
something that tracks rows.

## Reproduction index

Worktree: `git worktree add --detach … 405549e`; `node_modules` linked from the shared checkout
(lockfiles identical); engines copied from main's prebuilt `viz_engine.wasm` and `viz_query.wasm`;
each vitest run with `--fsModuleCachePath` inside the worktree, `--maxWorkers=2`, under the machine
lock, credentials unset.

| Id | File, test | Result here |
|---|---|---|
| Baseline | shard full suite at `405549e` (with the reviewer's 3 tests) | 152 of 152 in three runs, one failure in a fourth (the first; m-6) |
| Baseline | `stack` `test/budget.test.ts` + the reviewer's test | 2 of 2 |
| Baseline | `flush` full suite | 61 of 61 in 7 files; `test/signals.test.ts` did not load (`../../bench/node_modules/hyparquet` is not linked in the worktree): not D82's, not run |
| Baseline | `compact` full suite | 31 of 31 in 4 files; `test/signals.test.ts` did not load, as above |
| R1 (M-2) | `shard/test/zz-review.test.ts` "a tenant over its fair share, refused anyway, makes another tenant's in-flight reader re-plan" | passes: 3 refusals of `b`'s reader in 3 rounds, `a` admitted nothing |
| R2 (M-2) | same file, "a probe (hold: false) from a tenant the shard does not know gives up every tenant's recorded payloads" | passes: probe refused, `b`'s reader `stale_watermark` |
| R3 (M-1) | same file, "a reclaim gives up ALL of a tenant's recorded segments even when the oldest one would do" | passes: 100 bytes needed, `discardedThrough` 4, reader at 2 refused |
| R4 (m-1) | `stack/test/zz-review.test.ts` | passes: `[['a', 15000], ['b', 15000]]` |

Not run: the edge, ledger, deploy and query suites, the stack suite beyond the files named, `tsc`.

## Mutants

On a copy of the worktree in the scratch area (`d82-review/mut`), never in the checkout; the file
restored after each. Unmutated files passed first (baseline above).

| Mutant | Run against | Result |
|---|---|---|
| X1 the reclaim's fence not written to SQLite (`discardThrough`) | shard full suite | **survived**, 152 of 152 (m-7) |
| X4 `compactTenant` charges only `merged` steps | `compact/test/budget.test.ts`, `compact.test.ts` | **survived**, 24 of 24 (m-7) |
| X5 in-flight segment writes not settled at the end of an attempt | `flush/test/flush.test.ts`, `throughput.test.ts` | **survived**, 31 of 31 (m-7) |
| X2 the reclaim discards through `sealedThrough` (unrecorded payloads) | shard full suite | **not settled**: "survived" in a run that reused X1's module cache |
| X13 the reclaim does not lower `totalBytes` | shard full suite | **not settled**, as X2 |
| X6 the log wait records the last segment's `seqHi`, not the logged watermark | flush, as R5 | **not settled**: reused X5's module cache |

X2, X13 and X6 were run second and later in one module-cache directory per component
(`--fsModuleCachePath <copy>/<component>/.vc`). By reading the code X13 cannot survive "for the
shard's budget, gives up any tenant's recorded payloads before refusing" (with `totalBytes` unchanged
the second check still refuses), and X2 cannot survive "unrecorded rows still count in full", so the
reviewer takes those runs to have loaded the first mutant's transformed `shard.ts` from the cache, not
the file on disk: **a module cache reused across edits of a file can serve the old file.** A rerun with
a cache directory per mutant was queued and did not get the machine lock within the review's time;
it was stopped. These three are reported as not settled, not as survivors. The builder reports a cache
of its own per mutant (`shard/README.md`, "Mutants of D82"), which is the right practice; AGENTS.md's
rule ("give every run used as evidence a module cache of its own") should say plainly that this means
per run, not per worktree.

## Summary row for design/REVIEW.md

| `reviews/d82-signals-write.md` | D82: recorded payloads give way to appends (reclaim), flush pipelines a stream and runs three streams at once under one R2 limit and waits for the log, compaction priced in modelled CPU (8 s a step, 15 s an invocation) | 0 blockers, 3 majors (M-1 the reclaim keeps recorded payloads zero seconds at the cap and gives up all of a tenant's at once, removing spec F5's "attempt < retainRecordedMs" bound: queries refused once per recorded segment and 503 after four, unmeasured since S18 ran no query; M-2 a refused append, reserve or probe still gives up every tenant's recorded payloads: a tenant over its share refused three times made another tenant's reader refused three times, and a probe from an unknown tenant did the same; M-3 the closed-day kill D82 cites as fixed was not run, and the model is priced on compressed bytes with merges measured at up to 2.9× its price), 7 minors (budget not deducted when a run throws after merging, reproduced; `segment_incomplete` on duplicate flush runs; the limiter covers R2 PUTs only; the log wait's polling and slot holding; design text and PR claim more than measured; a shard test failed once in four runs; 3 of the reviewer's mutants survive: the reclaim's fence not persisted (a hole after eviction), conflicts not charged to the CPU budget, in-flight writes not settled; 3 more not settled because a reused module cache served an earlier mutant's code), 2 nits. Held: nothing unlogged given up, no hole for a reader, `retainedBytes` kept and rebuilt on every path, D77's order of checks, flush admission order. Approve with changes | |

## Dispositions (the builder, 2026-12-05)

Every finding was worked in the order the review set. Commits on
`claude/cloudflare-observability-platform-ibaqya-signals-write` after `5ca10af`; every suite run with a
module cache of its own, at most 2 workers, without Cloudflare credentials; mutants on a copy of the
tree in the scratch area, each with a fresh module cache.

| Finding | Disposition |
|---|---|
| **M-2** | **Fixed** (`f1a1af3`). `Shard.roomRefusal` prices a reclaim from the in-memory `retainedBytes` before discarding anything: if giving up every retained byte would not admit the request, it is refused and nothing is given up; otherwise it discards exactly the first prefix of candidates that admits it. A probe (`reserve`, `hold: false`) answers with the priced result and never discards. Tests: R1 (a tenant over its fair share refused three times leaves another tenant's reader alone) and R2 (a probe gives up nothing, refused or admitted; the reserve after it reclaims), both failing against the code before (mutant M2a). The assertion that "a refusal after a reclaim leaves what was given up given up" is reversed. Mutants M2a (the code before) and M2b (a probe discards) killed. |
| **M-1** | **Fixed in the code, bound restated** (`f1a1af3`, docs). The reclaim takes the requester's own oldest segments first, then other tenants' oldest by `recorded_at`, only as far as admits the request, and never a segment recorded less than `reclaimMinAgeMs` (5 s, `ShardConfig`) ago. F5's 30 s bound is not restored under write pressure: spec F5, S8 and "Assumed, not fixed", DESIGN §4.3 and §6.2 and D82 now say what holds (an attempt shorter than 5 s at a shard under write pressure, 30 s at one that is not, is never refused; the coordinator re-plans and the fourth refusal of a shard is a 503) and that how often a longer one is refused is not measured. The model checker was not re-run: the change is to the constant in the assumption, and `fixed_timing_no_restart`'s `discard` and `retain` do not name it (spec/README.md F5). Tests: R3 (a reader one segment back survives a reclaim that needs one segment; fails against M1a, all at once), cross-tenant order, the floor at its default. Mutants M1a–M1d killed. **Not done:** the experiment (queries under write pressure on a stage), named in D82's "Would change if". |
| **M-3** | **Fixed, measured, claims narrowed** (`79ae880`, `e008a29`, S18's second run). A closed day was compacted on stage `s18` on 2026-12-05 (measured on Cloudflare, tail and analytics, 02:11–02:33 UTC): open-day merges up to 14.3 s an invocation and up to **1.22×** the bytes price (spans, 46–61 ms per thousand rows); the closed day's level-2 merges at most **7.4 s**, 0.51–0.68 of the price; 129 queue invocations, 0 errors, none killed; US$0.046; stage destroyed, inventory unchanged. The review's hypothesis that merged files are denser in rows did not hold (14,200 rows a MiB at both levels). The price is now the larger of bytes and rows (`CPU_MS_PER_KROW` spans 65, trace_index 12; logs and metrics not priced by rows, not measured); measured single merges come to 0.43–0.93 of it. The rows price itself has not run on Cloudflare. The "2.9×" outliers were the first run's log line leaving out conflicts' bytes (stack README); re-read, the first run's worst was 1.05. `MAINT_CPU_BUDGET_MS` stays 15 s. |
| **m-1** | **Fixed** (`f07ea26`). A merge is charged through `StepOptions.charge` as it starts; `consumeMaintBatch` deducts in a `finally`, so a run that throws after merging spends its budget. R4 (stack) fails against R4m, the code before. |
| **m-2** | **Fixed** (`fbd252d`). A run whose segment is gone because a concurrent run recorded it answers `already_admitted` (no `addUnit`), and only a segment gone unrecorded is `segment_incomplete`. Tests for both; mutants F2a, F2b. |
| **m-3** | **Fixed, with a reason for what is left out** (`fbd252d`). The consumer's KV, queue (`onFlushed`) and dead-letter calls go through the same `Limiter(6)` as the runs' PUTs. Durable Object calls (shard, ledger) do not: they are not on Cloudflare's list of what counts toward the six (a lead, not verified), and a run's are one at a time. DESIGN §4.3 and D82 say so. |
| **m-4** | **Fixed** (`fbd252d`). The log wait stops after `LOG_STALL_MS` (1.5 s) without the logged watermark moving, as well as at `logWaitMs`; a test (stall, waited 0.4–3 s); mutant F4. Polling every 250 ms is kept. |
| **m-5** | **Fixed** (docs). DESIGN §4.3, §5.2, §6.2, the spec, D82 (with an amendment note, the commit its first measurement was taken at, and "Would change if" with the M-1 experiment), UPGRADES §5, the design page and the pull request's body say what was measured and what was not. |
| **m-6** | **Fixed** (`e730e93`). The flaky test was "m-3: a grant lives reservationTtlMs from its last use": a 300 ms TTL with 200 ms waits left 100 ms for a timer and an RPC. Now a 1.5 s TTL with 0.9 s waits. Identified from the review's failure (`ok` expected, `backpressure` received) and the test's timing; not reproduced here before the fix.  Since: 18 of 18 in five runs (four alone, one in the whole suite), each with a fresh module cache, on the loaded shared machine. |
| **m-7** | **Fixed.** X1 killed by a test with `evictDurableObject` (a reader of what a reclaim gave up is refused after an eviction); X4 by a compaction run whose second merge ends `conflict` (charged to the run and through `charge`); X5 by a run whose admission fails while the next segment's PUT is in flight (every started PUT settled before it returns). X2, X6 and X13 re-run with a fresh module cache per mutant: X2 and X6 killed; X13 survived once more (since M-2's fix the reclaim admits on its price and does not judge the request again after discarding, so a total left too high shows only in later checks) and is killed by an assertion added for it (`bf7ba4a`). All mutants of this round (`swrite-mutants.py`): **20 of 20 killed**, X13 after its assertion: shard X1, X2, X13, M2a, M2b, M1a–M1d, N1; compact X4, P1, P2 (the rows price); stack R4m; flush X5, X6, F2a, F2b, F4. Tables with each killer in the shard, flush, compact and stack READMEs. Tests R1, R2 fail against M2a (the code before the review), R3 against M1a, R4 against R4m. |
| **n-1** | **Fixed** (`f1a1af3`). A `reserve` whose reclaim discarded re-arms the alarm (an append's commit already did); test; mutant N1. |
| **n-2** | **Fixed** (`e40e254`). The `Compact` RPC passes `cpuBudgetMs` 15 s. No test calls the RPC; `tsc` only. |

Suites at the head (2026-12-05, a fresh module cache each, 2 workers, under the machine lock; `tsc --noEmit` clean in every one): shard 156 of 156; flush 74 of 74 (its `signals.test.ts` loads); compact 43 of 43 (likewise); stack 52 passed and 1 skipped, its gateway suite 4 of 4; edge 163 of 163; ledger 120 of 120; query 176 of 176 (its git-ignored generated fixtures copied from the shared checkout); deploy 371 of 371 and `node --test` 203 of 203. Stage `s18` (the second run) was deleted at 02:39 UTC; nothing named `viz-s18-` is left.

**Left, not done:** queries under write pressure on a stage (M-1's experiment); the rows price on Cloudflare; the F5 TLC run (not re-run, by the reasoning above); a test of the `Compact` RPC's budget; a mutant bypassing the limiter for KV, queue and dead-letter calls (m-3).
