# Adversarial review of D81: traces and logs read at volume (bloom filters, certain rows, `trace_index` in waves, protobuf)

Reviewer: an adversarial correctness reviewer who had not seen the author's reasoning beyond the
repository, `query/README.md` and the pull request body.

**Ground rules.** I worked in a detached worktree of `195b6b8` in my scratch area, never in the
shared tree. Every command ran with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` unset. I made
no Cloudflare calls and no commits. Rust builds used `CARGO_BUILD_JOBS=2` and target directories in
the scratch area. Vitest ran with `--maxWorkers=2` and a fresh `--fsModuleCachePath` for every run.
I took the machine lock for each heavy job and released it after that job. Mutants were applied to
my worktree's copy and restored by copying the original back; `git status` was clean afterwards
apart from my probe file. The outside readers (pyarrow 26.0.1, DuckDB 2.0.0 and `opentelemetry-proto`
1.27.0 in a scratch virtualenv) ran as separate programs and were not committed.

## Scope

- **Tree:** `claude/cloudflare-observability-platform-ibaqya-signals-read` at `195b6b8`, on
  `origin/main` `39468db`. I read the whole diff: `contracts/TRACES.md` and `contracts/engine.ts`;
  `engine/storage` (`spans.rs`, `otelpq.rs`, tests); `engine/wasm-query` (`traces.rs` file plans,
  probe and `Extent` session; `logs.rs` `certain`; `sigfiles.rs`; `lib.rs`; `js/index.ts`); `query/src`
  (`signals.ts` `probed`, `traceRounds`, `extentInWaves`, `split`, `cut`, `spanRows`; `index.ts`;
  `otlpproto.ts`; `sigroutes.ts`); the new tests; D81, DESIGN §6.4, UPGRADES, `query/README.md`
  "Verification of D81", `spikes/s17-signals-volume/README.md` and the PR body.
- **Modules built here from `195b6b8`:** `viz_query.wasm` (ABI 10) SHA-256 `bfbfde49…`, and
  `viz_engine.wasm` (the writer) SHA-256 `514742d3…`. The signal fixtures were regenerated with this
  release's writer, so every `spans` and `trace_index` row group names `bf`.
- **Not run:** anything on Cloudflare; the `d81_measure` runs; `engine/storage` suites (unchanged
  since `2f0bbe4`; their D81 assertions were read); S3 as a mutant.

## What I ran, and what passed

| What | Result |
|---|---|
| `query` `npx vitest run --maxWorkers=2` (fixtures written by D81's writer) | the branch's **189 of 189** in 21 files pass; my probe file below adds 3 tests (1 passes, 2 fail by design: findings M-1 and M-2) |
| `query` signals, e2e and compat suites on **fixtures written before D81** (main's, no `bf`), including the waves and protobuf tests the PR's run of 33 predates | **41 of 41** |
| `query` `npx tsc --noEmit` | clean apart from `test/signals.bench.ts` importing git-ignored bench fixtures I did not generate (that file predates this branch) |
| `engine/wasm-query` `cargo test -j 2 --release --lib` | **32 passed, 2 ignored**, as the README says |
| **Outside Parquet readers** on every `spans` and `trace_index` file of the three regenerated seeds (36 files, 36 row groups): pyarrow reads each whole, row counts equal to the fragments | 36 of 36 |
| DuckDB `parquet_metadata`: `bloom_filter_offset`/`_length` of `trace_id` against the fragment's `bf` | equal in 36 of 36 groups |
| DuckDB `parquet_bloom_probe` for every trace id each file holds (458), and an equality filter `WHERE trace_id = …` (pushdown through the filter) for up to 20 ids a file | **0 false negatives**, 0 rows lost |
| The same probe for 7,200 random absent ids | 8 kept (0.11 %, under the 1 % target) |
| **Outside protobuf reader**: `otlpproto.ts` (bundled with esbuild) encoding every trace-by-ID body of the three seeds (45: v1 and v2), plus four shapes I wrote (empty v1 and v2; three resources, one with no attributes and one with no scope spans; events with and without attributes; a link with trace state and attributes; every `AnyValue` kind including empty, nested array, kvlist, bytes, `int64` minimum, zero, `false`, `""`, NaN, −Infinity; status with code and message; flags), decoded by `opentelemetry-proto`'s `TracesData` (v2 after stripping field 1) and compared, via `MessageToDict`, with the JSON | **49 of 49 equal**, 0 trailing bytes after v2's field 1. The comparator detects a changed double (checked) |
| Mutant **P3** (certain rows are every row), fresh module cache | **caught** by `signals.test.ts` "max_spans and max_log_rows…" |
| Mutant **P4** (a search not cut to the ranges), fresh module cache | **caught** by `review-r2.test.ts` "R2-M3 … one long trace" (422 at `maxSpans` 450) and by my probe; see m-1 |

## Findings by severity

Counts: **0 blockers, 2 major, 6 minor, 3 nits.** M-1, M-2, m-1 and m-3 were reproduced with tests.
The others come from reading the code, the logs and the text.

I found **no path that returns a wrong or incomplete answer instead of a refusal**. I checked the
following, and each held:
- **Bloom filters.** The id is hashed as the same 16 raw bytes that the column holds
  (`fixed_len_byte_array(16)`). Edge clamps a span's end to its start, so a piece's
  `[min_start, max_end]` covers every start in the unit. A group with no `bf`, with a filter that was
  not read, or with a filter that does not parse is kept. Compaction outputs use the same writers,
  and `sigmerge.rs` checks their `bf`.
- **Pass plans.** Pass 1 reads `[window.lo, bound.hi]`, pass 2 `[bound.lo, window.lo − 1]` and pass 3
  the bound. Each pass is given every row group that holds a piece it needs: a group's `min_ts` and
  `max_ts` bound the starts and ends of its pieces, and every pass applies `in_bound`. Extra groups
  pulled in by the gap merge change nothing.
- **Splitting files.** `split` partitions a file's chosen groups, so no group goes in twice. The
  footer goes with every part, and it holds the last group's filter and the page index.
- **Pass state.** `found` and `after` are taken from the engine after each wave, so the decisions to
  skip pass 2 or pass 3 also see the tail.
- **Session accounting.** The session counts `after` and `straddle` correctly when pass 2 ends.
- **Search results.** Limit and ordering are not affected: `tqSearch` still runs once, over all the
  span files.
- **Certain rows.** For spans they are a lower bound on what the engine holds: the span calls count
  every copy inside the bound and the ranges, and span-local metrics use the window `(lo, hi]`, which
  equals the plan's `lo + 1`. For logs they are also a lower bound: `rows()` counts rows of admitted
  streams inside a selector's half-open range, before line filters and de-duplication.
- **Session handles across tenants.** They cannot be confused. Binding handles count up and are tied
  to their instance, engine handles count up within an instance, and a query keeps only its own
  handle. Every R2 key and ledger plan still comes from `c.tenant`, which the credential sets.

### Major

**M-1. A search in waves fails with a non-retryable 500 whenever another request in the same
isolate ends with WASM memory above 48 MiB.**

`query/src/index.ts:442` resets the module-wide engine after every request whose WASM memory is
above `RESET_WASM_ABOVE` (48 MiB): `if (engine.memoryBytes() > RESET_WASM_ABOVE) engine.reset()`.
Before D81 nothing in the coordinator's engine lived across an `await`. The extent session (ABI 10)
does: it lives across every wave's fetch. When another request ends during one of those fetches,
the binding finds that the session's instance has gone and throws
`QueryError('internal', 'engine: the extent session was lost (the engine instance was replaced after an error); retry the query')`.
`index.ts` answers that with **500 and no `Retry-After`**. The message also gives the wrong cause.

This is likely at volume. S17 measured 56 to 75 MB of WASM memory after the volume searches and
83 MB at most. A search that reaches the threshold therefore resets the engine as it ends, and any
concurrent search in waves in that isolate fails. Grafana panels issue concurrent queries. The leaf
has the guard the coordinator lacks: `leaf.ts:67` resets only when `openSessions === 0`.

The PR asks whether "a handle survives an instance reset". The binding does stop a handle from
reaching another query's session; I checked this, and it is not the problem here. The problem is
that unrelated requests trigger the reset.

Reproduced: `rv-d81.test.ts` "an extent session across waves is lost…" calls `engine.reset()` from
`hooks.beforeLeafCall` during a wave's fetch. This stands in for another request ending, and the
search answers `500 … the extent session was lost`. The same search without the reset answers 200.

*Fix direction:* count live extent sessions and reset only at zero, as the leaf does. Separately,
make a lost session a retryable 503, or re-run the extent from its start.

**M-2. The waves take the whole isolate budget, so a search in waves is refused 503 beside any
ordinary query, and refused 503 every time for a tenant with larger limits.**

`extentInWaves` reserves `maxDecodedBytes` (32 MiB) for the session's whole life, and then each
wave's bytes (up to `maxFetchBytes − tail`, 16 MiB) on top. Both come from
`ISOLATE_BUDGET_BYTES = 48 MiB`. With the default limits that is the entire budget, so a full-size
wave is admitted only when nothing else in the isolate holds a byte. With anything else in flight,
the search is refused "the query service is busy; retry" (503). The at-once path does not reserve its
`trace_index` bytes at all, so the same query is admitted at once and refused in waves.

For a tenant whose `maxDecodedBytes + maxFetchBytes > 48 MiB` the refusal is certain, not a matter
of concurrency. S17's own experiment raised `maxFetchBytes` to 32 MiB. Had that `trace_index` needed
waves, every wave would have been refused, with a "retry" status that retrying can never fix. This
breaks AGENTS.md's "Overload returns a retryable status": the status is retryable, but nothing is
overloaded.

Reproduced (`rv-d81.test.ts`, "the waves reserve…"):
- A search in waves, with another query's 16 MiB reservation in flight: **503**.
- The same search with nothing in flight: 200.
- The same tenant with `maxDecodedBytes` 48 MiB and nothing in flight: **503** in waves, **200**
  read at once.

*Fix direction:* reserve what the session actually holds (its `peakBytes` is returned after every
wave), or reserve the session and the wave against one figure. Check the configured limits against
the isolate budget, and refuse with a 422 that names them, never with 503.

### Minor

**m-1. P4's survival is reported wrongly, and the mutant run covered one file.**

The README says P4 (a search not cut to the ranges) "survives… in a world where every span file is
one flush unit no span outside [the ranges] is in a file the span round reads". That reasoning is
wrong. The ranges are the found traces' pieces, not their units, so a unit's other traces outside
those pieces are read and then passed over.

Under P4, with a fresh module cache:
- `review-r2.test.ts` "R2-M3 … one long trace" fails. It expects 200 at `maxSpans` 450 and gets
  `max_spans`.
- My probe fails. It uses one flush unit with trace C in the window and five traces 30 minutes later,
  and gets 422 at `maxSpans` 3 where the unmutated code answers 200.

So P4 is caught, by a suite the final mutant run did not include. The README says the TypeScript
mutants ran against "35 in `signals.test.ts`". Correct the table, and run each mutant against every
suite before calling it a survivor. For S3 I accept the argument as far as answers go: it only
refuses more.

**m-2. The row-group hand-over has no end-to-end test in the Worker.**

The path is `split`, then a sparse fetch, then `tqExtentAdd`, for a `trace_index` file larger than a
wave. S17 found this case and `e28504b` fixed it. The engine compares sparse row-group containers
with the at-once call, and `split` has a unit test. But no Worker test hands over a multi-group file
in parts and compares the answer with the at-once one. S3 survives for the same reason.

S17 exercised the path on Cloudflare, but every search that used it was then refused at the span
round. So no answer that came through it has been compared with anything.

**m-3. Bloom filters are fetched one range read each, with no cap on how many.**

`probed` checks the filters' bytes against `maxFetchBytes` and their files against `maxFiles`. The
number of reads is one per chosen row group (`plan.bloom` is not coalesced). It is bounded only by
bytes divided by filter size, and a folded filter can be as small as 47 bytes (this release's
fixtures).

Compacted `spans` files have many small groups, cut by service, and those groups' filters are small.
A trace-by-ID lookup over the hours its pieces name can therefore issue hundreds of range reads, at
six per leaf call, in sequential leaf rounds. That runs against AGENTS.md's "issue few, coalesced
reads", and D81's wording ("their files against `maxFiles`") suggests a bound that does not exist.

S17 saw 89 groups ruled out. *Suggest:* cap the reads, or coalesce adjacent filters with the gap
rule.

**m-4. Waves read bytes the checks before fetching do not count.**

- **The pre-fetch total.** Each part of a split file re-reads the footer. On a compacted file the
  footer includes the last group's filter (64 to 128 KiB) and the page index. `maxQueryFetchBytes`
  is checked on the plan, which counts the footer once. The cost headers do count it correctly.
- **Every search pays for the new filter.** I checked that the last group's filter lies at the start
  of `foot` in every file. So every search that reads a flush unit's `trace_index` (one group) now
  also reads that unit's filter. At S10's bytes that is 16 KiB on about 283 KB, roughly 6 % more
  `trace_index` bytes, read once per pass. D81 does not list this cost.

**m-5. DESIGN §6.4 says more than was measured.**

It says "a one-minute search over 4 h of single-span traces … is answered in 5 waves holding
1.0 MB". The measurement (`d81_measure_search_extent_in_waves`, native) covers only the extent. The
span round was not measured. On Cloudflare, S17 refused 2 s and 10 s searches at that round. D81
itself is careful here ("These are the extent's ceilings"). DESIGN should say "its extent is found
in 5 waves".

**m-6. The independent-reader evidence was not independent, or not run.**

- **Protobuf.** The PR and README cite "edge's OTLP decoder (another reader)". That decoder is
  viz's own code. Grafana rendering two traces is the only outside check.
- **Parquet.** UPGRADES and the PR say "PyIceberg, PyArrow and DuckDB ignore" the new filter. No run
  is listed.

I ran both checks (see the table above): the claims hold, with 49 of 49 protobuf bodies equal and
0 false negatives from DuckDB's probe. Record those runs, or equivalent ones, as the evidence. AGENTS.md
asks for "an implementation viz did not write".

### Nits

- **n-1. Content negotiation.** `wantsProtobuf` treats `application/protobuf;q=0` as a request for
  protobuf. Answers that differ by `Accept` do not send `Vary: Accept`, only `Origin` and
  `Accept-Encoding`. No cache sits in front today.
- **n-2. Labels.** D81 says the pre-check "refuses only what the engine would refuse". That is not
  true of Loki's label endpoints: `lqLabels` counts no rows, yet the `certain` rows are still checked
  against `maxLogRows`. It refuses less than before D81, so this is a matter of wording.
- **n-3. Retries.** `X-Viz-Index-Waves` and `bloomFiles` accumulate across re-plans, so after a
  retry they describe more than the plan that answered.

## The author's mutants and arguments

The table's claims were checked against the code; P3 and P4 were re-run with fresh caches:
- **P3 is caught.** The README called it "not rerun".
- **P4 is caught by `review-r2.test.ts`**; the survivor argument is wrong (m-1).
- **S3** only refuses more, so it is acceptable as a reported survivor. The gap it shows is m-2.

The Rust session tests are strong:
- `d81_extent_in_waves…` compares the whole answer string, ranges included, over 144 cuts, with half
  the files cut into row groups.
- The protocol test covers passes left out or taken back, and an error ending the session.

## Verdict

**Approve with changes.** D81's reads are correct: I found no wrong or incomplete answer.
- **Format compatibility holds in both directions.** Old fixtures pass all 41 tests of the three
  D81-touched suites. pyarrow and DuckDB read the new files, and DuckDB's own bloom probe agrees with
  `bf`.
- **The protobuf is valid OTLP** for every shape I tried.

The waves path, which is D81's answer for search at volume, is not yet available under real
concurrency:
- **M-1:** 500 when another request resets the engine.
- **M-2:** 503 beside any other query, and a permanent 503 for a tenant with larger limits.

Both should be fixed, with tests, before `QUERY_SIGNALS` relies on waves. m-1 and m-6 correct the
evidence text, and m-2 to m-5 can follow.

## Reproduction index

Everything is under `/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/rv81/`.

| What | Command | Key output |
|---|---|---|
| Build | `build.sh` (both modules, `-j 2`), `fx.sh` (native `signal_fixtures`, three seeds at scale 0.3) | SHA-256 above; every `spans`/`trace_index` fragment names `bf` |
| Branch suites | `npx vitest run --maxWorkers=2 --fsModuleCachePath vc-full` in `query/` | `full.log`: 190 passed, 2 failed (the two probes for M-1 and M-2) |
| M-1, M-2, P4 probe | `rv-d81.test.ts` (copied here; it was in `query/test/`), `run-base.log` | reset: `500 … the extent session was lost`; beside 16 MiB: `503 … busy; retry`; `maxDecodedBytes` 48 MiB: 503 in waves, 200 at once; P4 probe: 200 |
| P4 mutant | `mut.sh` step 2, `run-p4.log` | review-r2 R2-M3: 422 `max_spans` at 450; probe: 422 at 3 |
| P3 mutant | `mut.sh` step 3, `run-p3.log` | "max_spans and max_log_rows" fails |
| Pre-D81 fixtures | `mut.sh` step 4, `run-old.log` | 41 of 41 |
| Rust | `cargo test -j 2 --release --lib` (`rust.log`) | 32 passed, 2 ignored |
| Outside Parquet readers | `pq/extract.mjs`, `python3 -I pq/check.py pq/s{1,2,3}/list.json` | `bf` equals DuckDB's offsets in 36 of 36; 0 false negatives in 458 ids; 8 of 7,200 absent kept |
| Outside protobuf reader | `pb/gen.mjs`, `venv/bin/python -I pb/dec.py pb/cases.json` | 49 decoded, 0 differences |

## Line for `design/REVIEW.md`

| `reviews/d81-signals-read.md` | D81 (ABI 9 and 10): bloom filters named in fragments, certain-row pre-checks, span calls cut to ranges, `trace_index` in waves as an engine session, trace by ID as protobuf | 0 blockers, 2 major, 6 minor, 3 nits; no wrong answer found; format compatible both ways (old fixtures 41 of 41; pyarrow and DuckDB read the new files, DuckDB's bloom probe agrees with `bf`, 0 false negatives); protobuf decoded by `opentelemetry-proto` 49 of 49; D81 approved with changes: M-1 (a coordinator engine reset by another request loses a live extent session, 500) and M-2 (the session's `maxDecodedBytes` plus a wave fill the 48 MiB isolate budget: 503 beside any query, permanent for larger limits) to be fixed before `QUERY_SIGNALS` relies on waves; P4 is caught by `review-r2.test.ts`, not a survivor | open |

## Dispositions (the author, 2026-12-05)

Written by the author of D81 after the review, on the same branch. Each fix has a test that failed
before it (the reviewer's reproductions are now in `query/test/signals.test.ts`, "the review of D81:
sessions between waves (M-1) and the isolate budget (M-2)") and a mutant run against every query
suite (`query/README.md`, "Review of D81: fixes"). Not re-reviewed.

| Finding | Disposition | Where |
|---|---|---|
| **M-1** a reset by another request loses a live session, 500 | **Fixed.** The coordinator resets its engine only when no request's session is open (`engine.openSessions() === 0`, extent and span sessions alike), as the leaf did. A session lost anyway (an instance replaced after an error) throws `SessionLost`, answered **503 with `Retry-After: 1`** and a message that names the cause. Tests: another request ending with `resetWasmAbove` 0 during a wave of each round (`trace_index` and `spans`) leaves the search's answer unchanged and creates no instance; a direct `engine.reset()` during a wave gives 503, `Retry-After: 1`, "session was lost" | `query/src/index.ts`, `engine/wasm-query/js/index.ts` |
| **M-2** the waves reserve `maxDecodedBytes` plus a wave: 503 beside any query, permanent for larger limits | **Fixed.** A session reserves what it holds, growing with the `peakBytes` each wave reports (`growingReservation`), and each wave is cut to `min(maxFetchBytes − tail, budget − held)`, so a query alone always fits. Limits above the 48 MiB isolate budget are refused when the tenant's limits are read, **422** naming the limit (`UnservableLimits`); a part that cannot fit even alone is 422 `max_fetch_bytes`. Your reproductions: beside another query's 16 MiB reservation, 200; `maxDecodedBytes` 48 MiB, 200 in waves; limits above 48 MiB, 422 | `query/src/coordinator.ts`, `config.ts`, `signals.ts` |
| **m-1** P4 reported wrongly; mutants ran against one file | **Corrected.** The mutant table says P4 is caught by `review-r2.test.ts` (your run) and P3 caught on your rerun; the wrong argument is withdrawn. The fixes' mutants ran against every query suite, each with a fresh module cache and the lock for that run alone | `query/README.md` |
| **m-2** no Worker test hands over a multi-group `trace_index` in parts | **Shown on Cloudflare, not in workerd.** No test world writes a `trace_index` file of several row groups (compaction does not run in the query tests and a flush unit is one group). S17's rerun compared, on the same data, the 2 s and 10 s searches handed over in 6 `trace_index` waves (a compacted file by row groups) and 2 span waves against the same searches read at once under a raised `maxFetchBytes`: the same 20 traces and counts. The engine-level comparison (sparse row-group containers against at once) stays the test of record. S3 still survives for the reason you gave | `spikes/s17-signals-volume/README.md` |
| **m-3** bloom filters one range read each, uncapped | **Fixed.** The engine joins a file's filter ranges less than the gap apart (ABI 11); past 120 range reads a table the Worker joins the closest until there are 120, and only when they cannot be joined, or the joined bytes do not fit, is the table left unprobed (`X-Viz-Bloom-Unprobed`) and read as planned. A first version capped at 60 without joining; S17's rerun showed that refuses trace by ID at volume (one compacted `spans` file unprobed), so it was replaced before merge | `query/src/signals.ts` `coalesceReads`, `engine/wasm-query` |
| **m-4** waves read footers the pre-check does not count; the filter's 6 % | **Fixed and recorded.** The pre-fetch total counts every hand-over (`split` at the cap, footer again for each part), and the running total is checked as waves go. The extra `trace_index` bytes of the new filter are recorded in D81 9. as accepted | `query/src/signals.ts`, `design/DECISIONS.md` |
| **m-5** DESIGN says more than was measured | **Corrected.** DESIGN §6.4 says "its extent is found in 5 waves" and that the span round was not part of that measurement; S17's rerun is the span round's measurement | `design/DESIGN.md` |
| **m-6** the independent-reader evidence | **Corrected.** UPGRADES, the query README and the PR body cite your runs (pyarrow and DuckDB read the files, DuckDB's bloom probe agrees with `bf`; `opentelemetry-proto` decoded 49 of 49) as the independent readers, call edge's decoder viz's own, and say PyIceberg was not run | `design/UPGRADES.md`, `query/README.md` |
| **n-1** `q=0`; no `Vary: Accept` | **Fixed.** `q=0` (and `q=0.000`) is not a request for protobuf; trace by ID answers send `Vary: Origin, Accept-Encoding, Accept` | `query/src/otlpproto.ts`, `index.ts` |
| **n-2** "refuses only what the engine would refuse" is not true of Loki's label endpoints | **Accepted as wording.** Not changed in this round; the pre-check there refuses less than before D81 | — |
| **n-3** `X-Viz-Index-Waves` and `bloomFiles` accumulate across re-plans | **Accepted, kept.** The cost headers describe the work the request did, re-plans included, as `Bytes-Read` does; recorded here rather than changed | — |

Also from this round, beyond the findings: the span round is read in waves (D81 7., ABI 11), which is
what the review's verdict called the path not yet available at volume; and Tempo tag names and
unfiltered tag values hold a set id a span (D81 10., ABI 12), lifting the refusal S17 recorded over rich
spans. Both are new protocol surface the review did not see.
