# Review of D85: per-tenant limits for traces and logs

- **Branch:** `origin/claude/cloudflare-observability-platform-ibaqya-limits` at `0da1b27`, compared with `origin/main`. There are 8 commits; the contracts commit (`d7ed1e6`) comes first.
- **Reviewer:** did not write the change and did not see the author's reasoning beyond what the repository records.
- **Date:** 2026-12-05.

## Verdict: approve with changes

I found no blocker:
- No request is acknowledged and then dropped.
- The shard never stores part of a request and then answers it 429.
- The code never counts one tenant's bytes against another's.
- The contract change is additive.

Four majors should be fixed before merge:
- **M-1:** unbounded memory in the shard.
- **M-2:** a request larger than the allowance is starved.
- **M-3:** an operator ceiling does not cap a tenant that has no limits record.
- **M-4:** three surviving mutants, two of them about tenant scope.

All file:line references are to `0da1b27`.

## What I ran (local workerd, measured here; nothing on Cloudflare)

I ran everything on a copy of the tree outside git, with each component's `node_modules` linked from `/home/user/viz`. Every vitest run had its own fresh `--fsModuleCachePath` and `--maxWorkers=2`, ran under `flock` on the machine lock, and ran with `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID`.

| Run | Result |
|---|---|
| `edge`: `npx vitest run` (all) | 16 files, **170 passed**. This matches the README. |
| `shard`: `npx vitest run` (all) | **155 passed, 15 failed.** All 15 failures are in `bounds.test.ts`, `bounds.edge.test.ts`, `signals.test.ts` and `tail.test.ts`, with `engine: module ABI 2, binding expects 4`. The engine wasm is build output and is not built for this tree here. Unrelated to D85, but I could not reproduce the README's 170. |
| `shard`: the 12 files that do not need the engine | 133 passed (this is the mutant baseline) |
| `control`: `test/siglimits.test.ts` | 4 passed |
| `query`: `test/siglimits.test.ts` | **Not run.** It needs `test/fixtures/signals/*` from `tools/gen-signal-fixtures.sh`, which means a Rust build. I reviewed query by reading the code only. |
| `npx tsc --noEmit` in shard, edge, control | all clean |
| Review probes R1 to R4 (scratch test files, deleted afterwards) | below |

## Findings

### M-1. The in-memory rate window of a tenant that stops being limited grows without bound

- **Where:**
  - `shard/src/shard.ts:1428-1437`: `commitGroup` pushes into any window that exists.
  - `shard/src/shard.ts:1013`: `rateRefusal` returns before `rateWindow`, the only place that prunes, when `bytesPerSecond` is absent.
  - Old entries are only ever dropped in `rateWindow` (`:994-1003`).
- **Scenario:**
  1. A tenant has a trace rate, so its window gets built on a span shard.
  2. The admin then PUTs the limits section without the rate (no ceiling). This is the normal way to lift a limit.
  3. Edge stops sending `bytesPerSecond`. Every stored batch of that tenant still appends `at` and `bytes` to the window, and nothing prunes it until the object is evicted. A busy shard is never idle long enough to be evicted.
  4. The same happens to appends from edge isolates of an older version during a gradual deployment.
- **Measured here (probe R1):** with a 100 ms window, one limited append followed by 3,010 unlimited appends and 300 ms idle left **3,011 entries** in the window (`head` 0).
- **Modelled:** about 12–18 B per batch (one double, one Smi, plus array slack). At 100 batches/s for one tenant on one shard that is about 100–155 MB a day, against the 128 MB isolate limit.
- **Effect:** the shard object is reset with an out-of-memory error. Every tenant on that shard has its in-flight appends failed (503), and its grants are lost. No data is lost, because nothing pending was acknowledged.
- **Contradicts:** UPGRADES' "nothing else breaks" for a rollback, and the README's "a window holds an entry per batch stored in it".
- **Fix:**
  - In `rateRefusal`, when `bytesPerSecond === undefined`, call `this.rates.delete(tenant)`.
  - Prune in `commitGroup` as well: advance `head` past entries older than `p.now - rateWindowMs`.
  - Add a test that reads the window's length through `runInDurableObject` after unlimited appends (R1 is one).

### M-2. A request whose bytes on one shard exceed the allowance is starved while the tenant keeps writing, even well under its rate

- **Where:** `shard/src/shard.ts:1020` (`used === 0 || used + bytes <= allowance`) and `:1021-1033` (Retry-After). The contract text is `contracts/BATCH.md:516`.
- **Why:** bytes over the allowance are admitted only into an *empty* window. A tenant with any other steady traffic on that shard never has an empty window. Each refusal also says to retry in about one window ("when the window empties"), which never comes.
- **Measured here (probe R4):** with a 300 ms window and a 300 B allowance, background appends ran at 60% of the rate (30 B every 50 ms). One 400 B append, retried after each Retry-After, was refused **15 times in 4 s and never admitted**. All 76 background appends were admitted.
- **Realistic case (modelled):**
  - Limit 1 MB/s, tenant spread over 16 slots: the share is 62.5 KB/s, an allowance of 625 KB per window.
  - A Loki push or OTLP export whose log streams or trace ids mostly hash to one slot puts more than 625 KB on that shard.
  - The request is refused for as long as the tenant's other senders keep writing. The sender drops it after its retry budget, while the tenant is under its limit. The cause would be hard to diagnose.
- **Fix:** allow an overdraft instead of requiring an empty window. Admit when `used < allowance`, even if `used + bytes` exceeds it. The excess ages out, and later appends are refused until it does, so the long-run rate is still bounded (by allowance plus one request per window). Then:
  - compute Retry-After from the same rule;
  - update BATCH.md;
  - add R4 as a test.

  Alternatively, keep the rule and have edge split per-shard request bytes below the allowance, but that cannot always be done.

### M-3. `LIMIT_CEILINGS` does not cap the ingest rate of a tenant that has no limits record, nor a value stored before the ceiling was lowered

- **Where:**
  - `control/src/ops-settings.ts:189-205`: the ceiling is applied, and the left-out rate filled in, only inside `validateLimits` on a PUT.
  - `edge/src/route.ts` `rateOf`: a missing record or field means not limited.
  - Control never publishes `limits:<tenant>` until the tenant PUTs the section (`DEFAULTS.limits` is never published).
- **Scenario:**
  1. The operator sets `LIMIT_CEILINGS={"trace_ingest_bytes_per_second":1000000}`, expecting every tenant to be capped. `design/DECISIONS.md:5492`, D85 (g), says "the operator sets one per tenant, **or a ceiling**".
  2. Every tenant that never PUT its limits ingests spans with no limit.
  3. A tenant that stored 10^9 before the ceiling was set or lowered keeps 10^9.
- **What is true:** the narrower claim at `DECISIONS.md:5462` and `control/README.md:253`, that "an admin key cannot lift a ceilinged rate by leaving it out", holds. An admin key cannot exceed the ceiling through a PUT.
- **Fix (either):**
  - Give edge the ceiling at read time, as a deployment variable such as `INGEST_RATE_CEILINGS` or by reusing `LIMIT_CEILINGS`. The effective rate becomes `min(record ?? ceiling, ceiling)`.
  - Or state plainly in D85 (g), control's README and DESIGN §9 that a ceiling applies only to values written after it, and add a migration that re-publishes every tenant's limits when the ceilings change.

### M-4. Three of my attacker mutants survive, two of them about tenant scope

AGENTS.md: "Tests must have teeth". Details are in the mutant table below.

| Mutant | What it shows |
|---|---|
| K2: the open group's waiting bytes counted for every tenant | Another tenant's pending appends make this tenant get 429. |
| K3: every tenant's grants counted (`this.grantedBytes`) | Same, through `reserve` grants. |
| K6: an append that would be refused for rate first reclaims recorded payloads | A rate refusal gives up a query's data. This is the D82 N-2 property that the README asserts ("so a rate refusal reclaims nothing (D82)") and nothing tests. |

- **K2 and K3 are not equivalent.** I wrote two tests (the code below) that pass on `0da1b27` and kill K2 and K3 respectively:
  - another tenant's 900 B waiting in the open group (or held by its grant) must not make tenant `a`, with 100 B stored, get 429 for 800 B;
  - K6 needs a test that records a segment old enough to reclaim, puts the tenant over its rate, and checks that the payload is still there and that `reclaimedBytes` is still 0.
- **Fix:** add these three tests to `shard/test/rate.test.ts` and list K2, K3 and K6 in the README.

```ts
it('another tenant waiting in the open group does not count', async () => {
  const s = fresh(); await s.configure({ rateWindowMs: 10_000, groupWindowMs: 50 })
  expect(await append(s, 'a', 'a0', 100, 100)).toMatchObject({ status: 'ok' })
  const [b, a] = await Promise.all([append(s, 'b', 'b1', 900, 100), append(s, 'a', 'a1', 800, 100)])
  expect(b).toMatchObject({ status: 'ok' }); expect(a).toMatchObject({ status: 'ok' })
})
it("another tenant's grant does not count", async () => {
  const s = fresh(); await s.configure({ rateWindowMs: 10_000 })
  expect(await append(s, 'a', 'a0', 100, 100)).toMatchObject({ status: 'ok' })
  expect(await s.reserve({ tenant: 'b', epoch: 1, batches: [{ fingerprint: 'x', bytes: 900 }, { fingerprint: 'y', bytes: 100 }], bytesPerSecond: 100 })).toMatchObject({ status: 'ok' })
  expect(await append(s, 'a', 'a1', 800, 100)).toMatchObject({ status: 'ok' })
})
```

### Minor

- **m-1. Retry-After ignores bytes that do not age out** (`shard/src/shard.ts:1021-1033`). The open group and the grants are counted in `used` but not in the "when it frees" walk. When the window is full mostly of grants or waiting appends, `retryAfterMs` is too early (R2: a grant of 1,000 B gave 10,000 ms, which is right by luck). For oversized bytes it promises "when the window empties" (see M-2).
- **m-2. Detached doc comments.**
  - `validRate` (`shard/src/shard.ts:222-223`) sits between `storedConfig`'s JSDoc and `storedConfig`.
  - `rateWindow` and `rateRefusal` (`:977-1037`) sit between `roomRefusal`'s long D82 JSDoc (`:956-976`) and `roomRefusal`.
  - Editors and readers now attach those comments to the wrong functions. Move the new code above the existing comments.
- **m-3. The rebuild reads the tenant's rows for the whole `fingerprintTtlMs`** (up to 15 minutes) to find 10 s of them. The query at `shard/src/shard.ts:987` uses `ORDER BY seq` on PK `(tenant, seq)` with a filter on `at`. `at` grows with `seq`, so read `ORDER BY seq DESC` and stop at the first row with `at <= now - span`. Modelled: at 100 batches/s that is about 90,000 rows read on the first append after an eviction, on the acknowledgement path. The README lists this as a risk and says it was not measured.
- **m-4. A self-inflicted outage is easy.** Control accepts a rate of 1 B/s (`control/src/ops-settings.ts:175-176`). With the share rounded up, each shard then admits one batch per 10 s window. This is acceptable as an explicit choice. Consider a floor (for example 1 KiB/s), or a warning in the PUT response when the share per shard is below `maxBatchBytes / 10 s`.
- **m-5. "Only lower" holds for every field and path, but a tenant can still undo an operator's hand-written query limits.**
  - Query takes the minimum for each mapped field (`query/src/config.ts` `forSignal`). This holds for every Tempo and Loki route (`sigroutes.ts`: search, tags, tag values, trace by id, metrics, echo, query_range, query, labels, series). Grafana's `limit` and `spss` parameters, and Loki's `limit`, cannot raise `maxSpans` or `maxLogRows` (they are checked separately, in `signals.ts:457,496,870` and the engine's `maxRows`). The tenant comes only from `authenticate` (`query/src/index.ts:430`), so `X-Scope-OrgID` is not read.
  - However, control's PUT replaces the whole record (`ops-settings.ts:396`). An operator's hand-written, lower camelCase field (for example `maxSpans` for an abusive tenant) is erased by the tenant's next PUT of the limits section, which raises the tenant back to the deployment's limits. This predates D85, but D85 now advertises the limits as operator-safe. The query README mentions it.
  - Fix: an operator-only record, or carry unknown camelCase fields over on PUT.
- **m-6. Evidence labels are honest with one gap.**
  - D85 says "nothing here was measured on Cloudflare". The $400–800 is marked modelled, and the Loki and Tempo comparison is marked training knowledge.
  - "S19: about 27,600 spans/s a tenant on two span shards" (`DECISIONS.md` D85 table) needs "measured on Cloudflare, S19, <window>".
  - The README's "tens to hundreds [entries] per tenant" is modelled and not marked as such.
  - The shard README's 170 passing tests could be reproduced here only in part (15 engine-dependent tests need an engine build).
- **m-7. A wider failure for an unreadable record.** A `limits:<tenant>` that is not a JSON object now refuses that tenant's traces and logs with 503, even for a signal with no rate. Before D85 such a record affected only metrics, which fell back to the default. Under "refuse rather than guess" this is the right direction, and control cannot write such a record, so it only happens through a hand edit. A KV read failure was already in the trace and log path through `pool:<tenant>`, so it adds no new dependency. No change needed; state it in edge's "Known risks".

## Answers to the brief's questions

1. **Ingest correctness under D77 and D82.**
   - *Acknowledged then dropped:* no. `commitGroup` answers only after the transaction, and a rate refusal returns before the group.
   - *Partly stored and then 429:* no. Edge answers 503 when `stored.any` is set (`edge/src/route.ts`, `appendAll`). A shard that loses or lets lapse a grant between `reserve` and the next append can still refuse for rate after the same request stored a batch. That gives 503, which is D77's accepted path, and the retry de-duplicates.
   - *Reserve and append disagreeing:* an append under a live grant is never checked again. Without a grant (lost, expired, or a probe) it is checked again, and a refusal there stores nothing for that batch.
   - *Order of checks:*
     - The rate check comes after the duplicate, twin, size and registration checks and before room (so the code reclaims nothing on a rate refusal, though that is untested: K6).
     - At `reserve`, duplicates are left out of the bytes.
     - A first append of a new tenant cannot be refused for rate (its `used` is 0), so a refusal never creates a stream.
   - *Exactness after eviction:* exact. R3: 20 × 50 B gave `sum` 1,000 before and after `evictDurableObject`. Rows keep `at` (equal to the cache's `p.now`) and `bytes` for `fingerprintTtlMs`. Replays and de-duplicated batches are not counted. With `fingerprintTtlMs` below the window (only the stack tests configure 0), the count can be low after an eviction but never high, as documented.
   - *Tenant scope:* every SQL statement and every in-memory sum filters by tenant. The tests do not prove the open-group and grant sums are scoped (M-4).
   - *Even share:* `ceil(limit / tenantSlots(signal map))`. It is recomputed after a stale-epoch refresh. A spread can only grow, so a change only tightens the share for a while.
   - *Acknowledgement path:* there are no new row writes. There is one SQLite read per tenant per instance (m-3) and O(group + grants) work per check.
2. **Availability.** A bad record gives 503 for that signal (m-7). Control cannot write a bad value, so an admin key or a typo cannot cause it; a typo can only set a low rate (m-4). An admin key cannot exceed a ceiling through a PUT, but the ceiling does not cover tenants without a record (M-3).
3. **Query limits only lower.** Yes, for every field and route (m-5). `X-Scope-OrgID` is ignored. Query's test was not run here (fixtures).
4. **Contract and rolling deploy.**
   - The change is additive. An old shard ignores `bytesPerSecond`, and an old edge never sends it, so it never receives `rate`.
   - Edge and Shard deploy in one script (`viz-edge`), so versions mix only during a gradual deployment (M-1 applies there).
   - `rateWindowMs` in the stored configuration is carried by older releases.
   - UPGRADES' row is accurate apart from M-1.
5. **Evidence labels.** Honest (m-6).
6. **Tests with teeth.** See the mutant table below and S4.

## Mutants (each on a fresh copy of the tree outside git, with a fresh module cache)

The shard mutants ran the 12 shard test files that do not need the engine (133 tests). K4 ran edge's full suite (170 tests).

| Id | Mutant | Result |
|---|---|---|
| K1 | Rebuild after eviction counts only rows whose payload is present (`AND payload IS NOT NULL`) | **Killed**: 1 failed, `rate.test.ts` "counts a batch whose payload is gone…" |
| K2 | Open-group bytes of every tenant counted for the tenant (scope crossed) | **Survived** (133/133). Killed by my test "another tenant waiting in the open group does not count". |
| K3 | Grants of every tenant counted (`this.grantedBytes`; scope crossed) | **Survived** (133/133). Killed by my test "another tenant's grant does not count". |
| K4 | Edge treats a shard's `rate` refusal as a stored duplicate and acknowledges the request | **Killed**: 3 failed, edge `rate.test.ts` "a tenant over its trace rate gets 429…" (and 2 others) |
| K5 | A grant's tenant is not checked in `takeGrant` (tenant B appends under A's grant, skipping its own rate) | **Killed**: 1 failed, `reserve.test.ts` "release gives the room back; a token of another tenant…" (no rate test catches it) |
| K6 | Rate checked after the room plan, and a rate refusal reclaims what the plan chose | **Survived** (133/133). The README's "a rate refusal reclaims nothing (D82)" is untested. |

**The author's S4** ("reads the window under a key nothing writes"):
- I reproduced it as `this.rates.get('\u0000none')` in `rateWindow`. It passed `rate.test.ts` and my window-length test.
- I agree it is **equivalent in answers and in memory**. Each check rebuilds the window from the rows, which are written in the same synchronous transaction. The tenant's entry is replaced on every call, so it never grows.
- It differs only in cost: a scan of the tenant's rows on every append and `reserve`. A counter of rebuilds in `stats()` would kill it, if that cost is worth guarding.

## Cleanup

The worktree `rv-d85`, the copy `cp/`, every mutant copy and every module cache directory were deleted after the runs. I committed nothing and deployed nothing.

## Dispositions

By the author, 2026-12-05, in the fix pass on `claude/cloudflare-observability-platform-ibaqya-limits`
(contracts first: the overdraft rule and the ceilings where read). Not reviewed again.

| Finding | Disposition |
|---|---|
| **M-1** a tenant's rate window grows without bound once edge stops sending `bytesPerSecond` | **Fixed.** A check without `bytesPerSecond` deletes the tenant's window, and `commitGroup` ages the window it pushes into (`ageOut`). Test: "holds no count for a tenant sent no rate, and keeps only the window of one that is" (window gone after 300 unlimited appends; under 20 live entries after 40 appends under one grant over 300+ ms with a 100 ms window). Mutants F1, F2. |
| **M-2** a request larger than the allowance is starved while the tenant keeps writing | **Fixed, contract first** (`contracts/BATCH.md`, own commit): refused only at or above the allowance, admitted below it whatever its size; a shard stores at most the allowance plus one request a window. Retry-After by the same rule. The reviewer's R4 is a test (a 400-byte request against a 300-byte allowance, background at 60 %): admitted. Mutant F3. |
| **M-3** `LIMIT_CEILINGS` does not cap a tenant without a record, nor a value stored before a lower ceiling | **Fixed by applying the ceiling where the rate is read.** One deployment-wide value in `shared_vars`, declared by control and `stack/` (the ingest Worker); edge's `ingestRate` returns `min(record, ceiling)`, the ceiling when either is absent. Chosen over republishing on a ceiling change: that needs a pass over every tenant's control object and a KV write each at a deploy, and leaves tenants without a record uncapped until written; this needs neither and holds from the moment the Worker runs with the value. D85 (g) says exactly this. Tests: edge (unit and through the Worker), control (edge's reader given the same value). Mutants G1 to G4. |
| **M-4** K2, K3, K6 survive | **Fixed.** The reviewer's two tests adopted (K2's with the other tenant's append sent 10 ms first, so it is waiting in the group), plus a test that a rate refusal (append and reserve) gives up no recorded payload. K2, K3 and K6 in the mutant list: all three killed. |
| m-1 Retry-After ignores waiting and granted bytes | **Fixed.** Waiting and granted bytes are taken as stored now: if they alone reach the allowance, one window; otherwise the walk over stored bytes starts from the count including them. Mutant F4. |
| m-2 detached doc comments | **Fixed.** `validRate` above `storedConfig`'s comment; `rateWindow`, `ageOut`, `rateRefusal` above `roomRefusal`'s D82 comment. |
| m-3 the rebuild reads 15 minutes of rows | **Fixed.** `ORDER BY seq DESC`, stopping at the first row outside the window. Mutant F5 (rows left newest first). After a backward clock step it can stop early and under-count (README, Known risks). |
| m-4 a rate of 1 B/s is accepted | **Fixed: the lowest rate is 1,024 B/s** (control). With the overdraft no rate is a full stop, but a few bytes a second, a typo for kilobytes, would hold a tenant to about one request a shard each 10 s; at 1 KiB/s a tenant on one slot may store 10 KiB a window, about one small export. Edge enforces whatever the record holds. Mutant C4. |
| m-5 a tenant's PUT erases operator query limits written by hand | **Not fixed; recorded** in control's and query's READMEs and D85's "Not done". It predates D85; control publishes from its own store and never sees a hand edit, so the fix is an operator-only record or field, a contract change of its own. |
| m-6 S19 evidence label | **Fixed.** D85's table: "measured on Cloudflare, stage `s19`, 2026-12-05 08:54–11:44 UTC", with the range (24,400–36,000 spans/s over eight rounds). The README's "tens to hundreds of entries" is marked modelled. |
| m-7 an unreadable record now refuses traces and logs | **No change** (as the review says); stated in edge's Known risks, with the matching case of an unusable `LIMIT_CEILINGS`. |
| Testing: shard baseline had 15 engine failures | The engine-dependent tests load `engine/wasm/js/viz_engine.wasm` (build output). Here it is `engine/wasm/build.sh`'s build of `engine/` at `46a61e6`, the branch's (D85 changes nothing there), sha256 `69e9ff30…58dc38`; stated in the shard README. |

Mutants after the fix pass (each on a copy of the tree outside git, with a fresh module cache): 24
run, 24 killed: the shard's 18 (F1 to F5 for the fix pass, the reviewer's K2, K3 and K6, and D85's
S1 to S13 rerun; F4 and F5 survived the first run and were killed after a test was added for each),
edge's G1 to G4, control's C1 (rerun) and C4. S4 was not rerun (equivalent, as above). The lists are
in the shard, edge and control READMEs.
