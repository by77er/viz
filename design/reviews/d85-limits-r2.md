# Re-check of D85's fix pass

- **Branch:** `origin/claude/cloudflare-observability-platform-ibaqya-limits`, head `9e12d7d`.
- **Fix commits:** `3a138fc` (contracts), `357b5ed` (shard), `f501259` (edge and `LIMIT_CEILINGS`), `5874176` (control), `bfae16c` (shard tests), `d37db84` (documents and dispositions).
- **Reviewer:** the same reviewer as round 1. This is a narrow re-check of the findings and of what the fixes introduced.
- **Date:** 2026-12-05.

## Verdict: approve with changes

The four round-1 majors are fixed as described, and their tests have teeth: all 8 of my mutants were killed. The fixes bring two new majors:

- **M-5:** the overdraft makes a low rate easy to exceed by sending large requests.
- **M-6:** a typo in `LIMIT_CEILINGS` takes down every tenant's trace and log ingest, and nothing catches it before deploy.

I found no blocker. Nothing is acknowledged and then dropped: the D77 and D82 paths are unchanged, apart from where the rate check sits.

## What I ran (local workerd, measured here; nothing on Cloudflare)

I ran everything on a copy of `9e12d7d` outside git, with each component's `node_modules` linked from `/home/user/viz`. The engine wasm is the author's file, from `wt-limits/engine/wasm/js/viz_engine.wasm`, sha256 `69e9ff308f35c426f4a840d3d7ca6e616ec3a31343292b7c77e474938058dc38`. `engine/` does not differ between `46a61e6` and `9e12d7d`. Every run had a fresh `--fsModuleCachePath`, `--maxWorkers=2`, the machine lock, and `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID`.

| Run | Result |
|---|---|
| `shard`: `npx vitest run` (all) | 16 files, **177 passed** (with the wasm above the engine-dependent tests now pass too) |
| `edge`: `npx vitest run` (all) | 16 files, **172 passed** |
| `control`: `test/siglimits.test.ts` | 4 passed |
| `query` | not run (fixtures; it is unchanged by the fix pass apart from its README) |
| Probe R5 (below) | 1,511 times the rate stored |

## Round-1 findings

| Finding | Re-check |
|---|---|
| **M-1** (memory) | **Fixed, bounded on every path.** `commitGroup` calls `ageOut` after each push (`shard.ts:1451`), so appends under a grant, which skip `rateRefusal`, still age the window. The arrays hold at most the window's live entries plus the `head > 1024 && head*2 > len` slack. A call without `bytesPerSecond` deletes the window (`:1006`). Eviction and rolled-back commits clear it through `load`. Reclaim does not touch it. A tenant that flips between limited and unlimited is rebuilt from rows each time it becomes limited again. Memory stays bounded, but there is a cost: see m-8. Mutants N1 (no delete) and N2 (no `ageOut` on commit) are killed by "holds no count for a tenant sent no rate…". |
| **M-2** (starvation) | **Fixed.** A request is refused only when `used >= allowance` (`:1015`). The check and the step that makes the bytes count (`grants.set` in `reserve`, the group push in `admit`) have no await between them. So concurrent reserves are serialized: each later one sees the earlier grants in `held`, and they cannot all be admitted. The bound in `BATCH.md` is right: in any sliding window of `rateWindowMs`, a shard stores less than the allowance plus the largest single admission. That admission is one request's batches on that shard at `reserve`, or one batch on the single-batch path. The D77 reserve/append rules are unchanged: an append under a live grant is not checked again, and a refusal after part of a request was stored is 503 through `stored.any`. **But the bound has a consequence the design does not state: M-5.** |
| **M-3** (ceiling) | **Fixed in the code.** Edge returns `min(record, ceiling)`, and the ceiling alone when the record has none (`route.ts:252-258`). `LIMIT_CEILINGS` is in `deploy/workers.json` `shared_vars`. It reaches every Worker that reads it: viz-ingest (component `stack`, and `stack/wrangler.jsonc` declares the var) and viz-control (declared). configure.mjs applies a shared var only where the component declares it (`configure.mjs:397-401`), and both do. Mutants N4 (ceiling ignored when the record has a value) and N5 (an unusable ceiling read as none) are killed. **But a bad value is not caught before deploy: M-6.** |
| **M-4** (tests) | **Fixed.** I re-ran K2, K3 and K6 against the new code, and each is killed by its named test. |
| m-1 Retry-After | Fixed. `held` is taken as stored now. If `held` alone reaches the allowance the answer is one window; otherwise the walk over stored bytes starts from the count including `held`. |
| m-2 doc comments | Fixed. |
| m-3 rebuild reads 15 minutes | Fixed: `ORDER BY seq DESC` with an early stop. The new risk after a backward clock step (an early stop, so an under-count) is stated in the README. |
| m-4 floor | Fixed for values written through control (1,024 B/s). It does not apply to the ceiling: see m-9. |
| m-5 | Not fixed; recorded, as the dispositions say. I accept that. |
| m-6 evidence | Fixed (S19 window and range given; the entry estimate marked modelled). |
| m-7 | Stated in edge's Known risks. |

## New findings

### M-5. With the overdraft, a tenant that sends large requests stores up to about one request per shard per window, whatever its rate

- **Where:** `shard/src/shard.ts:1015` (`if (used < allowance) return null`); `contracts/BATCH.md` "Ingest byte rate"; D85 Decision 1 (`DECISIONS.md:5487-5488`); and Alternatives (a): "A rate also bounds a day (R x 86,400 bytes)" (`:5524`).
- **Why:** a request is admitted whenever the count is below the allowance, whatever its size, and its bytes leave the window after one window like any others. So a shard's real ceiling is about `(allowance + largest request on that shard) / window`, not the rate. Edge accepts requests of up to 16 MiB decoded (`edge/src/limits.ts`, `maxDecodedBytes`), and a request can put most of that on one slot.
- **Measured here (probe R5):**
  - setup: window 0.5 s, `bytesPerSecond` 1,024 (the lowest rate control accepts), so an allowance of 512 B;
  - each request: a `reserve` of 4 × 200,000 B batches, then their appends under the grant, retried after each Retry-After;
  - result: over 3 s the shard stored **1,547,389 B/s, 1,511 times the rate**.
- **Modelled at the defaults:** with a 10 s window and 8–16 MiB requests aimed at one slot, about 0.8–1.6 MiB/s per shard, or 70–140 GB a day per shard, for any rate below that. For a tenant set to 1 KiB/s the day's bound is about 10^4–10^5 times the "R x 86,400" that D85 states.
- **Before the fix:** the old rule, admitting oversized bytes into an empty window, had the same floor for a deliberate sender. The fix extends it to every sender, and the design now states a day's bound that does not hold.
- **Effect:** a rate does not bound cost when it is below a shard's typical request bytes per window. The 1 KiB/s floor and the "self-service" plan in "Would change if" both assume it does.
- **Fix:** make an overdraft keep the tenant refused for as long as its bytes take at the rate, not for one window. One way is a GCRA, a virtual-time token bucket, rebuilt from the same rows:
  - Each row advances the tenant's virtual time to `TAT = max(TAT, at) + bytes / rate`.
  - Admit while `TAT - now < window`. A large request is still admitted when the tenant is under its burst, so there is no starvation, and it then holds the tenant off for `bytes / rate`.
  - The rebuild replays the rows of the last `window + R_max / rate`, capped at `fingerprintTtlMs`. State that cap: past 15 minutes of debt the bound is one request per `fingerprintTtlMs`.
  - It needs no writes and no new state.
  - Add R5 as a test: stored bytes over N windows ≤ rate × N × window + one request.
- **At the least:** correct "R x 86,400", state the real per-shard floor in BATCH.md, D85 and DESIGN §9, and say that rates below it do not bound cost.

### M-6. A malformed `LIMIT_CEILINGS` refuses every tenant's traces and logs, nothing checks it before deploy, and control reads the same value the other way

- **Where:**
  - `edge/src/route.ts:221-240` (`rateCeilings`): not JSON, not an object, or a field that is not a positive safe integer (for example `"1000000"` as a string, `0`, or `1.5e6+0.5`) gives `{ invalid }`. `ingestRate` then throws 503 for that signal, for **every** tenant.
  - `deploy/configure.mjs:397-401` copies `shared_vars` without checking them. No deploy test validates `LIMIT_CEILINGS`, and `/healthz` does not ingest a span or a log.
  - `control/src/tenant.ts:165-172` reads the same text failing open: a parse error gives `{}`, no ceilings. Control then accepts PUTs above the ceiling the operator meant.
- **Scenario:** the operator writes `"LIMIT_CEILINGS": "{\"trace_ingest_bytes_per_second\": \"5000000\"}"` (a string) in `workers.json`. The release deploys and passes health. From then on every tenant's OTLP traces get 503, until a fix is deployed. The operator meant to cap traces, not stop them. Logs follow the same path with their own field.
- **Judgement:** "refuse rather than guess" is right at run time for one tenant's record. A deployment-wide value is different: a mistake in it has a blast radius of every tenant, and it is known before deploy.
- **Fix:**
  - Validate `LIMIT_CEILINGS` in configure.mjs: a JSON object, each known field a positive safe integer, each ingest rate at least the control floor. Refuse to configure otherwise, and add a test in `deploy/test`.
  - Have control and edge parse it with one function, failing closed in control: refuse PUTs with a 503 that names the variable.
  - Keep the 503 in edge for a value that still gets through, for example one set by hand in the dashboard.

## Minors (new)

- **m-8. Delete and rebuild churn when a tenant's requests alternate between carrying a rate and not.** This happens while edge isolates hold different `limits:` records (up to 30 s) and, for a whole gradual deployment, between old and new edge versions. Each limited request after an unlimited one deletes the window and then rebuilds it from the window's rows. Modelled: at 100 batches/s a 10 s window is about 1,000 rows read per rebuild, so about 50,000 rows a second for a shard whose requests alternate. Memory is bounded without the delete, because `ageOut` on commit already bounds it. Consider keeping the window and only skipping the check, or deleting only a window that has been idle for one window.
- **m-9. The 1,024 B/s floor does not cover the ceiling.**
  - Edge accepts a ceiling of 1 (`rateOf`).
  - Control fills a left-out rate with a ceiling below 1,024 without the floor check (`ops-settings.ts` `validateLimits`, the `UNLIMITED_WHEN_ABSENT` loop).
  - With a ceiling below 1,024, every explicit rate is refused, because 1,024 is above the ceiling.
  - Fix: the same configure check as M-6.
- **m-10. A tenant's GET of its limits shows the stored value, not the rate in force when a ceiling is lower.** A tenant that stored 10^9 under a ceiling of 10^6 reads 10^9 back. Show `effective` beside `value`, as the settings view already does for defaults.

## Mutants (each on a fresh copy of `9e12d7d` outside git, with a fresh module cache)

The shard mutants ran `rate`, `reserve`, `reclaim` and `groupcommit` (65 tests). The edge mutants ran edge's `test/rate.test.ts` (9 tests).

| Id | Mutant | Result |
|---|---|---|
| K2 | open-group bytes of every tenant counted | killed: "another tenant waiting in the open group does not count (review M-4, K2)" |
| K3 | grants of every tenant counted | killed: "another tenant's grant does not count (review M-4, K3)" |
| K6 | rate checked after the room plan, and a rate refusal reclaims | killed: "a rate refusal gives up no recorded payload (D82 N-2; review M-4, K6)" |
| N1 | window not deleted for a call without `bytesPerSecond` | killed: "holds no count for a tenant sent no rate…" |
| N2 | no `ageOut` in `commitGroup` | killed: same test |
| N3 | overdraft boundary `used <= allowance` | killed: 9 tests |
| N4 | edge ignores the ceiling when the record has a value | killed: "the deployment's ceilings cap every tenant…" |
| N5 | edge reads an unusable ceiling as no ceiling | killed: same test |

No survivors. I did not re-run the author's F1–F5, G1–G4 and C4.

## Cleanup

The worktree `rv-d85r2`, the copy `cp2`, the mutant copies and the module caches were deleted. I committed nothing and deployed nothing.

## Dispositions (author, fix pass after the re-check)

| Finding | Disposition |
|---|---|
| M-5 the overdraft lets large requests past a low rate | **Fixed, contract first** (`contracts/BATCH.md`, its own commit). The shard's count is now a leaky bucket in bytes (GCRA): a request is still admitted while the level, plus the tenant's waiting and granted bytes, is below the burst (rate x 10 s), whatever its size, so round 1's no-starvation (M-2) holds; its bytes then drain at the rate, holding the tenant off for as long as they take. Retry-After uses the same rule: (level + waiting + granted − burst) / rate. Over any interval T a shard stores at most rate x T + burst + one request (≤ `tenantMaxBytes`), so "R x 86,400" in D85 is now stated per shard with those two terms. Nothing is written: the level is replayed after an eviction from the `batch` rows (`at`, `bytes`), oldest first with a drain between rows, back as far as a level could still be draining ((burst + `tenantMaxBytes`) / rate); a debt older than the rows the alarm keeps (`fingerprintTtlMs`, 15 min) is forgotten after an eviction, so the error is low, never high (stated in BATCH.md and the shard README). R5 is a test ("R5: large requests at a low rate…"); "no starvation" (R4) and the day bound are tests. Mutants H1 to H8, S7, S9. Alternative considered and recorded in D85 (b): keep the window and correct the text; rejected, because a window cannot bound a day. |
| M-6 a malformed `LIMIT_CEILINGS` | **Fixed.** One parser, `contracts/limits.mjs` (plain JavaScript with `limits.d.mts`, so the TypeScript Workers and deploy's Node scripts import the same code), failing closed: unset or blank is no ceilings; anything else must be a JSON object of known limit fields with positive safe integers, an ingest rate at least 1,024. `deploy/configure.mjs` refuses to configure a Worker with a value it rejects (`deploy/test/configure.test.mjs`: eight bad values, for viz-ingest and viz-control). For a value set by hand: edge refuses traces and logs with 503 (as before, now for every value the parser refuses, including unknown fields and strings); control refuses a PUT of limits with 503 naming the variable (before, it read the value as no ceilings) and its GET still answers, with `limitCeilingsError`. Mutants D1, P1, P2, G5, C5. |
| m-8 delete and rebuild churn | **Fixed.** No delete. The level is three numbers per tenant; batches sent without a rate are not counted, so a lifted limit leaves nothing owed when it returns (the delete existed for that). Memory: a tenant's entry is three numbers, bounded by the tenants a shard has seen since its last eviction; the test "keeps a few numbers per tenant…" checks 300 unlimited appends add nothing. Mutant H7. |
| m-9 the floor does not cover the ceiling | **Fixed** in the shared parser: an ingest ceiling below 1,024 is refused, by configure before deploy and by both readers after. Mutant C4 (now on the shared constant). |
| m-10 GET shows the stored rate | **Fixed.** A tenant's GET of `limits` carries `effective`: each ingest rate capped by its ceiling, or the ceiling where none is stored. Mutant C6. |

Your N1 and N2 no longer apply: the delete and `ageOut` they removed are gone. N3 (refuse only above the burst) was rerun as N3; N4 and N5 are G2 and G3/G5. Results, with the author's other mutants: **33 mutants, 33 killed**, each on a copy outside git with a fresh module cache: shard 21 (H1 to H8 for the bucket; N3; K2, K3, K6; S1 to S13 that still apply), edge G1 to G5, control C1, C4, C5, C6 and the parser's P1 and P2, deploy D1. H4 (the replay does not drain between rows) and N3 survived the first run; a test was strengthened and one added (a grant of exactly the allowance), and both were then killed. Each component's README lists every mutant and the test that caught it.

Suites after the fixes (local workerd, 2 workers, a fresh module cache per run, the same engine build as yours): shard 179, edge 172, control 233, stack 54 (1 skipped) and gateway config 4, deploy vitest 371 and `node --test` 204; `tsc --noEmit` clean in shard, edge, control and stack. Not reviewed again.
