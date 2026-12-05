# Review, round 2: D81's fixes, ABI 11 and ABI 12, after `reviews/d81-signals-read.md`

Reviewer: the author of the first review. I did not build D81, its fixes, ABI 11 or ABI 12, and I was
not given the builder's reasoning beyond what the repository holds. This is a re-check of the first
review's findings and an adversarial review of the new protocol surface: the span session (ABI 11),
set ids for tag calls (ABI 12), the reset gate, growing reservations, the 503 and 422 statuses, and the
four surviving mutants. It is not a fresh review of the rest of D81.

How it was run:

- Read-only on the shared tree, except for this file. Nothing else was edited, committed, pushed or
  deployed.
- Every run was in a detached worktree of `claude/cloudflare-observability-platform-ibaqya-signals-read`
  at **`4efc8b4`** (PR #14, `main`'s D82 merged in).
- `node_modules` were linked from the shared tree.
- Every vitest run had a fresh module cache of its own (`--fsModuleCachePath`).
- Both engines were built from the worktree (`CARGO_BUILD_JOBS=2`, target directories in the scratch
  area): `viz_query.wasm` sha256 `f843d010…` (ABI 12) and `viz_engine.wasm` `147a5631…`. The fixtures of
  seeds 1 to 3 were generated from the same build.
- The one mutant was applied to the worktree's copy in the scratch area and restored afterwards.
- No Cloudflare credentials were present in any command, and no Cloudflare call was made.
- At most 2 test workers. Each heavy run took the machine lock for that run alone.
- Date: 2026-12-05.

## What was run (measured here, local workerd, the Workers test runtime)

| Run | Result |
|---|---|
| query suite (21 files) plus my two probe files | **the builder's 202 of 202 pass** (208 run, 204 passed): the 4 failures are my probes, whose logged answers are N-1 and N-2 below |
| `npx tsc --noEmit`, query | only the two missing git-ignored bench fixtures (`signals.bench.ts`), as in round 1 |
| `cargo test --release --lib`, `engine/wasm-query` | **38 passed, 2 ignored**, plus my probe (see N-4) |
| R2-P1: 8 concurrent searches, span waves, then `trace_index` waves | all 8 return 200 with the body of the search run alone. No session, reservation or engine session left afterwards |
| R2-P2: 6 concurrent searches in span waves at isolate budgets of 4, 16, 64 and 256 KiB | Only three outcomes occur. A 200 always carries the lone search's body. A 503 "busy" always has `Retry-After: 1`. A 422 appears only where the search alone also gets 422 (4 KiB: all 6 and the lone search) |
| R2-P3: 64 and 65 searches held between span waves in one isolate | 64: all 200, the same body. **65: 64 × 200 and one 500** (N-2) |
| R2-P5: a tenant with `maxFetchBytes` 64 MiB | PromQL `1` and `/api/v1/labels` return **422** (N-3) |
| R2-P6: a search answered 503 by the timeout race, (a) during its at-once span read and (b) between span waves | (a) the reservation is still held 5 s later. **(b) the session stays open and the reservation stays held 5 s later, and from then on no request's end resets the engine** (N-1) |
| R2-P7: the client aborts a search between span waves | **the session and the reservation are still held 6 s later** (N-1) |
| X5 on a copy, against `abi12`, `r2_m2_tag*` and my probe | the builder's tests pass. **My probe catches it** (N-4) |

Formats are unchanged since round 1. Nothing under `engine/storage` changed, the Parquet files and
fragments are written as before, and the protobuf encoder is unchanged: only the `Accept` parse in
`otlpproto.ts` changed. The round-1 independent-reader runs therefore still stand:

- pyarrow and DuckDB read the files, and DuckDB's own bloom probe agrees with `bf`;
- `opentelemetry-proto` decodes the protobuf bodies.

The read-side change, bloom ranges joined, was checked against the separate reads. The engine test
`review_d81_bloom_ranges_less_than_the_gap_apart_are_joined_and_still_probe` passes here: every filter
lies inside the joined read, and the probe answers the same. I also read `coalesceReads`: it joins only
within a file, the smallest gaps first, and the reads it produces still cover every filter. I did not
run a reader outside viz on the joined ranges.

## Round-1 findings: state

| Finding | State | Why |
|---|---|---|
| **M-1** | **Fixed as reported; the fix opens N-1** | A reset now waits for `engine.openSessions() === 0`, which counts sessions of both kinds in the current instance, the same as the leaf. A lost session is `SessionLost` → 503, `Retry-After: 1`. Both of the builder's tests, one per round, pass here. R2-P1 shows that concurrent sessions in both rounds end and are freed. A session is decremented on every path that **runs**: success, error, a lost session, `fetchRound` null, a 422 from `waves()`. A path that never runs is the problem: when a request ends before its handler does, the gate waits for ever (N-1). |
| **M-2** | **Fixed for both reproductions; caveats in N-3** | `growingReservation` follows `peakBytes`, and each wave is cut to `min(cap − tail, budget − held)`. Beside another query's 16 MiB, the result is 200. With `maxDecodedBytes` 48 MiB, it is 200 in waves (the builder's test passes here). Under concurrency (R2-P2), every outcome is honest: either the lone search's answer, or a 503 with `Retry-After`. Each `await` happens with the session's held bytes and the wave's bytes reserved. The unreserved part is one synchronous engine call's growth (at most `maxDecodedBytes` plus the wave copied in), and the tail. This is the same rule the at-once path already follows. **Two claims in D81 8. are not true as written** (N-3, N-5): "a query alone always fits", and "beside others it waits for room". |
| m-1 | Corrected; agree | |
| m-2 | Accepted as "shown on Cloudflare"; **still open as a test gap** | S17's comparison ran on `7686ab8` (before ABI 12 and `c72d330`). Neither of those touches the span or extent waves, so the comparison stands for them. No workerd world splits a `trace_index` file into parts, which is why R11 survives. |
| m-3 | Fixed; agree | Gap join in the engine. The Worker joins the smallest gaps down to 120 reads, and only when it cannot join does it leave the table unprobed (`X-Viz-Bloom-Unprobed`). Byte caps still hold for the unprobed read. The S17 rerun shows trace by ID at volume answering again. |
| m-4 | Fixed; agree, but the pre-check has no test | The running total is checked wave by wave. R11 survives because no test world has a split `trace_index` file. |
| m-5, m-6 | Corrected; agree | UPGRADES names the reviewer's runs as the independent readers and says PyIceberg was not run. |
| n-1 | Fixed; agree | `q=0`, `q=0.` and `q=0.000` refuse protobuf; `q=0.5` does not. `Vary: Origin, Accept-Encoding, Accept` is sent on trace-by-ID answers. |
| n-2, n-3 | Accepted; agree | |

### The new ABIs: what holds

- **Span-session order and de-duplication.** Waves are taken in `r2.files` order, and a split file's
  parts in row-group order. The tail goes in at End. `add_spans` runs over the same `Latest` with the
  same `each_span` cut (bound, ranges), so a later copy of a key replaces an earlier one exactly as in
  the at-once call. A trace split across waves is grouped only at End, and `limit`, `spss` and the
  metrics are applied there.
  - The engine test compares waves of 1 and of 4 with the at-once call over 8 seeds, 3 windows,
    with and without ranges, and 5 queries; it passes here.
  - R7 and X1 (newest first) are caught.
- **`maxSpans` across waves.** `budget.spans` lives in the session and counts every span taken,
  duplicates included, the same as the at-once call.
  - The Rust and workerd tests show the same refusal both ways.
  - `spanRows` (the certain-row pre-check) still runs before the waves branch, so a search over
    `maxSpans` is still refused before anything is fetched.
- **`maxQueryFetchBytes` and `maxQueryFiles` for span waves** are checked against the exact
  hand-overs before any fetch. `waves()` refuses a part rather than re-splitting it, so the pre-check
  and the actual reads cannot drift apart.
- **The set-id tag path (`latest_sets`)** answers as holding the spans would:
  - the latest copy decides (X3 and X6 are caught);
  - unfiltered values equal the values under `{ }`;
  - names equal the model of the latest copies.

  On memory:
  - Each span's record charge is released after `reduce`.
  - A replaced copy's `SPAN_SET_BYTES` is released.
  - Sets are released before `keep` charges what it keeps.
  - `EngineResources` interning in the values `reduce` charges each distinct resource once for the
    call (pointer keys are kept alive by `Resources`). That is an over-charge on rich resources,
    never an under-charge.
  - A set that only superseded copies used stays charged until the end. That is also an
    over-charge.

## New findings

Counts: **0 blockers, 1 major, 3 minors, 1 nit.**

### N-1 (major): a request that ends before its handler leaves its session open and its bytes reserved, for the isolate's life

**Where.** `query/src/index.ts` `api()` answers with `Promise.race([handler, timeout])`. The handler's
`finally` blocks in `spansInWaves` and `extentInWaves` are the only places that do the clean-up:

- `sessionsOpen--` and `held.release()`;
- the wave's `release()`;
- `tqSpansFree` / `tqExtentFree`.

**What happens.** When the request ends first, the request's context goes away and the handler's
pending `await` never resumes. Two cases do this:

- the deadline fires;
- the client goes away. Grafana cancelling in-flight queries when a dashboard's range or refresh
  changes is training knowledge, not checked here.

In both cases none of the clean-up runs.

**Reproduced here** (local workerd, not on Cloudflare; the slow read is a 2.5 s `beforeLeafCall` delay on the second span wave):

- **R2-P6 (b), `timeoutMs` 1 s.** The answer is 503 "query timed out". Five seconds later, sessions
  are `1/1` (`openWaveSessions` / `engine.openSessions()`) and the budget is not free. Then two
  requests end with `resetWasmAbove` 0, and `engine.instances()` stays at 1, so **no reset ever
  happens again in the isolate**.
- **R2-P7, client `AbortController` after 0.8 s.** The fetch throws `AbortError`. Six seconds later,
  sessions are `1/1` and the budget is not free.
- **Effect on later queries** (the leaked bytes count against everyone). After R2-P2 leaked one
  session, a search run alone at a 16 KiB budget answered **503 "busy; retry"**. The same search at
  the same budget answered 200 before the leak.

**What it costs.**

1. M-1's gate turns one cancelled search into a **permanent no-reset** for that coordinator isolate.
   The engine's WASM memory then never comes back below its high-water mark. S17 measured 50.8 to
   75 MB of WASM for single volume searches, and fetch invocations at up to 133.3 MB of isolate
   memory, though that dataset names no script.
2. The leaked engine session keeps its spans (up to `maxDecodedBytes`) in WASM until 64 later
   sessions evict it.
3. `inFlightBytes` keeps the session's held bytes plus the wave's, up to the whole 48 MiB.
   - Once that much is leaked, `reserveBytes` refuses every query in that isolate that reserves at
     all, PromQL included, with a 503 that no retry landing in that isolate can clear.
   - This is **modelled**: here it was shown only at small budgets.

**What predates D81.** The reservation half: R2-P6 (a) shows the at-once span read leaking its
reservation the same way, and the same `try`/`finally` pattern guards every other `reserveBytes`.
What is new in this round:

- the permanent reset block, from M-1's fix;
- the leaked engine session;
- the size of the leak: a growing reservation can be the whole budget, where before it was one
  query's fetch.

**Smallest fix.** Do not let request-scoped state depend on a `finally` that may never run:

- Give each reservation and each session a lease that ends at the request's deadline plus a margin.
- `openSessions()` counts only unexpired sessions, and the reset gate uses that count.
- Expired reservations stop counting, and the next call frees the engine handles of expired
  sessions.

Alternatively, keep the context alive until the handler settles (`ctx.waitUntil(handler)`) and make the
handler stop at its next `await` once the request has ended (an `AbortSignal` in `Context`). That covers
the timeout, but whether it covers a client abort depends on the runtime keeping `waitUntil` work after
a disconnect. Lease expiry covers both.

**Tests.** R2-P6 and R2-P7 as written here, inverted (nothing held after a short wait).

### N-2 (minor): the 65th concurrent session evicts the oldest; that query gets a 500 that blames the binding

**Where.** `traces.rs`: `MAX_EXTENTS` = 64 applies to each session map (span and extent).

**What happens.** A new session silently removes the oldest. That query's next `tqSpansAdd` gets
`Fail::Malformed("no span session …")`. The binding maps this to `QueryError('internal', 'engine:
malformed request (binding bug): …')`, and `api()` answers **500**. It is neither `SessionLost` nor
`Retry-After`, and nothing was wrong with the request or the binding.

**Reproduced (R2-P3):**

- 64 searches held at their first span wave: 64 × 200, the same body.
- 65 searches: **64 × 200 and one 500** "engine: malformed request (binding bug): no span session …".

**How reachable.** Reaching 65 needs 65 queries in waves at once in one coordinator isolate. Each
needs only its wave reserved while it waits, so waves of small files (span or `trace_index` rounds over
`maxFiles` many small flush units) do not need much budget. The cap is reachable without exceeding the
budget. Rare, but the status is wrong when it happens.

**Smallest fix.** One of:

- refuse the new session with a retryable status instead of evicting;
- have the binding map "no span/extent session" for a handle it still holds to `SessionLost`, giving
  503 and `Retry-After: 1`.

N-1's leaked sessions also fill these 64 slots, which makes this more likely.

### N-3 (minor): `checkServable` refuses every endpoint for limits only waves cannot serve, and still lets through limits that waves refuse mid-query

**(a) Too wide.** `tenantLimits` runs `checkServable` for every API path. A tenant with
`maxFetchBytes` above 48 MiB now gets **422 on PromQL and Loki too** (R2-P5: `/api/v1/query?query=1`
and `/api/v1/labels`, both 422 "the tenant's query limits cannot be served"). For PromQL,
`maxFetchBytes` is one place's cap: the coordinator splits a larger read across leaves, and a query
running alone was admitted.

Three of the component's own benchmarks set such limits:

- `tail.bench.ts` (64 MiB). This is the "BEFORE" side of a counterfactual, and its body comparison
  sits behind `if (before.status === 200 && after.status === 200)`, so it **now skips silently**
  instead of comparing.
- `meta.bench.ts` (64 MiB).
- `signals.bench.ts` (512 MiB, and `maxDecodedBytes` 1 GiB).

**(b) Too narrow.** Each limit is checked alone, but a query alone fits only when
`maxDecodedBytes + maxFetchBytes ≤ budget`. The defaults (32 + 16) sit exactly on that line.

- **The failure.** With `maxFetchBytes` 32 MiB, as S17's comparison set it, `split` cuts parts at
  `cap − tail`. Once the session holds more than `budget − part`, `waves()` refuses the next part
  **422 "the isolate's memory", after earlier waves were fetched**. Re-splitting that part at the
  smaller room (`split` already cuts by row group) would have fit.
- **What the probe showed.** Only the up-front form of this refusal: R2-P4 at budgets of 256 to
  8,192 bytes was 422 before any span wave. The world's held bytes are too small to show the
  mid-query form, which is argued from code.

**What it contradicts.**

- D81 8.: "a query alone always fits".
- The disposition: a part that cannot fit is "422 `max_fetch_bytes`". The message actually names the
  isolate's memory, and with nothing held it says "the engine holds 0 bytes … (maxDecodedBytes
  bounds what is held)".

**Smallest fix.**

- Check only what the signal paths need:
  - the sum, or `maxDecodedBytes` alone, for the waves;
  - refuse only on the trace and log paths, not every endpoint.
- In `waves()`, split a part at the room left before refusing it.
- Give the benches limits that are still served.

### N-4 (minor): survivor X5 is not harmless; it removes the bound that keeps distinct sets inside the budget

The README says X5 ("a distinct set not charged") and X7 survive because "they change only what is
charged, not what is held".

- **X7 (items kept while their set is still charged).** I agree: it only over-charges, so it refuses
  earlier and never holds more.
- **X5.** I disagree: the charge is the only bound on what the sets hold. With it gone, a scan over
  spans that each have a distinct value holds every set, uncharged, until the end.

**Probe** (my test in the scratch copy, `zz_rv81r2_distinct_sets_are_bounded_by_their_charge`): 1,000
spans, each with its own 60 KB value; unfiltered tag values for `span.blob` (3.8 MB of input files).

| Build | Refusal | Peak allocation |
|---|---|---|
| Code as built | 422 `max_decoded_bytes` | **36.3 MB**, under budget + slack (41.9 MB) |
| **X5** | 422 `max_decoded_bytes`, only at `keep` and the answer | **63.0 MB**: the assertion fails |

The builder's `r2_m2_tag_values_are_charged_as_the_set_grows` misses X5 because it has 500 such spans,
30 MB, which fits under the slack.

The same probe for tag names, with 60 KB keys, could not be built: the batch encoder refuses keys
that long. Add the probe, or raise the existing test to 1,000 spans.

### N-5 (nit): D81 8. and the dispositions describe the reservation loosely

- "Beside others it waits for room as before": it does not wait. `reserveBytes` and
  `growingReservation.to` refuse at once with 503 "busy; retry". That is honest, but it is not
  waiting.
- "A part that cannot fit even alone is refused 422 (`max_fetch_bytes`)": see N-3 for what the
  message actually says.
- A related observation, not a separate finding: the 503 from `growingReservation.to` can come after
  the waves were fetched and handed in. Its retry repeats the whole query. Under steady load, a query
  in many waves can keep losing that race to smaller queries (liveness, not honesty).

## Mutants and the four survivors

- **The builder's table** was not re-run in full. I checked one mutant: X5, on the scratch copy,
  against `abi12*`, `r2_m2_tag*` and my probe.

| # | Mutant | Builder | Here |
|---|---|---|---|
| R8 | span part larger than the room passes the pre-check | survives | **Agree harmless for answers**: `waves()` refuses the same part with the same status (422); only the message and the fetches before it differ |
| R11 | pre-fetch total counts a split file's footer once | survives | **Agree harmless for answers**: the running total refuses, after some waves; the cost is the waves fetched first. It survives because of m-2's gap |
| X5 | a distinct set not charged | survives | **Not harmless; killed by my probe** (N-4): 63.0 MB against 41.9 MB |
| X7 | items kept while their set is still charged | survives | **Agree harmless**: it only over-charges |

## Not checked

- Concurrency of span waves on Cloudflare. S17 drove one query at a time.
- Whether the 133.3 MB isolate peak S17 recorded was the query Worker's. The dataset names no script.
- A workerd world with a `trace_index` file in several row groups (m-2), which would kill R11.
- A reader outside viz on the joined bloom ranges.
- Span-local metrics at volume. S17 recorded them as refused at the fetch cap, and they are outside ABI 11.
- `X-Viz-Rows-Decoded` with and without waves. It differs by design: the Rust test skips the first 8
  bytes of the answer.
- The leaf's own session gate (`leaf.ts`). It has the same structure and likely the same exposure to
  N-1. Not probed.

## Verdict

**Approve with changes.**

- No wrong answer was found:
  - span and extent waves answer as reading at once, under concurrency and across splits;
  - tag calls holding set ids answer as holding the spans;
  - the 503s carry `Retry-After`;
  - the 422s are deterministic.
- **N-1 must be fixed, and tested with R2-P6 and R2-P7 inverted, before `QUERY_SIGNALS` relies on
  waves.** One cancelled Grafana query stops all further engine resets in that coordinator isolate,
  and its reservation stays held for the isolate's life.
- N-2 to N-4 are small. Fix them in the same round, or record them in the README's "Contract
  issues" and risks.
- N-5 is a wording fix in D81 8.

## Reproduction index

Copies of the probe files and logs are in the scratch area (`rv81r2-logs/repro/`, `rv81r2-logs/*.log`).
The worktree was removed.

| Id | Test | Result here |
|---|---|---|
| R2-P1 | `query/test/zz-rv81r2.test.ts` "R2-P1" | 8 concurrent, span waves and `trace_index` waves: all 200, the lone body; no leak |
| R2-P2 | same, "R2-P2" | 4 KiB: alone 422, 6 × 422. 16 KiB: alone 200; 5 × 503 (`Retry-After: 1`) and 1 timeout caused by the probe's own 20 s hold, which then leaked (N-1). 64 KiB: 5 × 200, 1 × 503. 256 KiB: 6 × 200 |
| R2-P3 | same, "R2-P3" (64, 65) | 64 × 200; 64 × 200 + **1 × 500** "malformed request (binding bug): no span session" |
| R2-P4 | same, "R2-P4" | 256 to 8,192 B: 422 before any span wave. 16 KiB: 503 alone after P2's leak (200 before it). 32 and 64 KiB: 200 in 4 span waves |
| R2-P5 | `zz-rv81r2b.test.ts` | `maxFetchBytes` 64 MiB: PromQL 422, `/api/v1/labels` 422 (200 before) |
| R2-P6 | `zz-rv81r2c.test.ts` | timeout at once: reservation held. Timeout between span waves: session `1/1` and reservation held 5 s later; no reset after two requests over the line |
| R2-P7 | `zz-rv81r2d.test.ts` | client abort between span waves: `AbortError`; session `1/1` and reservation held 6 s later |
| N-4 | `sigtests-probe.diff` (`zz_rv81r2_distinct_sets_are_bounded_by_their_charge`) | as built 36.3 MB, 422; X5 63.0 MB, fails |

## Summary row for design/REVIEW.md

| `reviews/d81-signals-read-r2.md` | Re-check of D81's fixes (`4efc8b4`) and review of ABI 11 (span session) and ABI 12 (tag set ids) | M-1 fixed as reported, but its gate opens N-1; M-2 fixed for both reproductions (200 beside 16 MiB and at `maxDecodedBytes` 48 MiB; concurrent waves answer as alone or 503 with `Retry-After`); m-1, m-3, m-4, m-5, m-6, n-1 fixed and agreed; m-2 accepted, still a test gap; n-2, n-3 agreed. No wrong answer: span waves, splits, `maxSpans` and tag set ids answer as at once. New: 0 blockers, 1 major (N-1: a search ended by the timeout race or a client abort between waves never runs its clean-up, so its session stays open, the coordinator never resets its engine again, and its reservation stays held, reproduced in workerd), 3 minors (N-2: the 65th concurrent session evicts one, a 500 "binding bug"; N-3: `checkServable` gives PromQL and Loki 422 at `maxFetchBytes` 64 MiB, which silently disables `tail.bench.ts`'s comparison, and does not check the sum, so a query alone can still be refused mid-query; N-4: survivor X5 is not harmless, killed by a 1,000 × 60 KB probe, 63.0 MB against 41.9 MB), 1 nit (D81 8. wording). Suite 202/202, Rust 38 + 2 ignored. Approve with changes: N-1 before `QUERY_SIGNALS` relies on waves | |
