# D85, third re-check (round 4): rate level held in time, `batch.rate` (schema v4), capped Retry-After

- **Branch:** `claude/cloudflare-observability-platform-ibaqya-limits` at `98f80bc`.
- **Fix commits since round 3 (`ebc18b8`):** `2d9ddad` (contracts), `fd5241c` (shard), `0d8f8dd` (edge), `98f80bc` (documents).
- **Reviewer:** the same reviewer as rounds 1–3. I judged from the code and the tests.
- **Date:** 2026-12-05.

## Verdict: approve

I found no blockers and no majors. B-1, m-11 and m-12 are fixed, and all four of my mutants were killed. There are two minors, which can be fixed after merge.

## What I ran (local workerd, measured here; nothing on Cloudflare)

I ran everything on a copy of `98f80bc` outside git, with the engine wasm from `wt-limits` (sha256 `69e9ff30…58dc38`). Every run had a fresh `--fsModuleCachePath`, `--maxWorkers=2`, the machine lock, and `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID`. I started no `wrangler dev`.

| Run | Result |
|---|---|
| `shard`: `npx vitest run` (all) | 16 files, 183 passed |
| `edge`: `npx vitest run` (all) | 16 files, 172 passed |
| `npx tsc --noEmit` in shard and edge | clean |
| Probes P1–P4 and P6 (scratch test file, deleted) | below |

## 1. Is B-1 gone in every case I measured, after an eviction too?

Yes. The probes use the same steps as round 3, at 1,024 B/s and the default 10 s window:

| Probe | Round 3 | Now |
|---|---|---|
| P1: 2 MB sent without a rate, then a rate | refused for 1,943 s | admitted, and admitted again after `evictDurableObject` |
| P2: limited, then lifted (2 MB), then restored | admitted, then refused for 1,943 s after eviction | admitted before and after eviction |
| P3: 2 MB at 10 MB/s, then the rate lowered to 1,024 | refused for 1,455 s, and 1,943 s after eviction | the history is not re-priced: a 50 KB overdraft at the new rate is admitted, then the next batch is refused for 38,975 ms before eviction and 38,960 ms after (the same, less the 15 ms that passed) |

Why the two paths now agree:
- `commitGroup` and the rebuild both add through `charge` (`shard/src/shard.ts:1000`).
- Each row is charged at the rate it carried (`batch.rate`, written by the same `INSERT`).
- The rebuild reads only rows with `rate IS NOT NULL` (`:980-995`).
- A check reads the level with `levelAt` and never changes the cache.

So the cached level and the rebuilt level are the same function of the rows. The new test "the cached and the rebuilt level agree after the same rows…" checks this, with rate changes, unrated batches and a grant.

## 2. Is declining the cap sound? Does holding the level in time open a new over-admit or starvation path?

**Declining the cap is sound.** With the level in time, a lowered rate no longer re-prices history, and that was the harm the cap was meant to limit (P3 above). A cap at the new allowance would also discount any debt every time edge isolates disagree about the rate (for up to their 30 s cache). The builder's argument holds.

**Edge isolates holding different rates:**
- A check converts the tenant's waiting and granted bytes to time at the requesting isolate's rate. Stored bytes are charged at the rate each batch carried.
- So for up to 30 s after a change, the tenant can be admitted at the higher of the two rates in play. That is bounded by a rate the operator did set, and it is the edge cache TTL that is already documented.
- I found no path that admits more than rate × T + one window + one admission at the highest rate in play.

**Rate lowered mid-burst:** what was already stored keeps its small time cost. New bytes are charged at the new rate. No lockout (P3).

**Rate raised after a large overdraft:**
- The debt is not shortened. At the 1,024 B/s floor, a 16 MiB request leaves about 4.5 h of debt (modelled).
- This is the intended meaning of "bytes charged at the rate they were admitted under", and it is documented in D85 (j).
- Edge now caps Retry-After at 900 s and states the whole wait in the 429 message (m-11; mutant Y3).
- After an eviction more than about 15 minutes after the request, the debt is forgotten, because the row is deleted (documented: rebuilt low, never high). That is acceptable.

**Starvation:** none found. An overdraft still admits any request whenever the level is below the window. Retry-After is exactly when the level falls below the window (`used − window + 1 ms`), measured in time, so it matches admission.

## 3. Is the v4 migration safe on existing v3 storage?

Yes:
- It is a nullable `ALTER TABLE batch ADD COLUMN rate INTEGER`, guarded by `columnsOf`, with `readableFrom: 1` (`shard.ts:320`).
- **P6:** I made a v3 store with rows (dropped the column, set `viz_schema.version` to 3) and evicted it. The next append migrated it to v4. The old rows kept `rate` NULL and are not counted. The new row holds 1,024. The append was admitted.
- A release before v4 names its columns in the `INSERT`, so rows it writes during a rollback get NULL and are not counted. The level is low after a roll-forward, never high, as documented.
- The golden schema files v1–v4 and the compat tests pass in the full shard run.

**Rebuild cost (P4):**
- The `rate` column comes after the payload, so the `WHERE rate IS NOT NULL` filter has to walk the overflow pages of every row of the tenant that still holds its payload, rated or not.
- Measured here: 60 × 1 MB unrated rows, then evicted. The first rated append, which rebuilds, took **3 ms**, against 2 ms for the next.
- Local workerd only; not measured on Cloudflare (as the shard README says).

## Minors

- **m-13. The rebuild's early stop assumes one rate among concurrently granted bytes** (`shard.ts:988`).
  - The stop condition, `at + window + tenantMaxBytes/rate <= next`, bounds the level after row X using X's own rate.
  - If grants reserved at a lower rate (another edge isolate, within its 30 s cache) commit just before X, the level after X can exceed that bound.
  - The stop then drops a residual. The residual can only be lost if the next row comes after the bound, and by then the true level is below the window, so the rebuild is at most one window low.
  - This also relies on `reservationTtlMs` (5 s) being shorter than `rateWindowMs` (10 s), which the configuration does not enforce.
  - Negligible in effect. Either note it in the README, or make the stop bound use `tenantMaxBytes / min(rate)` over the rows read so far.
- **m-14. Forgetting a debt older than about 15 minutes at an eviction is the one remaining place where the cached and rebuilt levels disagree.** It is documented ("rebuilt low, never high"). I would add one sentence to D85 (j) that an operator wanting to forgive a debt cannot do it by raising the rate; only time or the row's expiry does.

## Mutants (each on a fresh copy outside git, with a fresh module cache)

| Id | Mutant | Suite | Result |
|---|---|---|---|
| Y1 | The rebuild charges every row at the newest row's rate (re-pricing history) | shard `rate` + `reserve` (40 tests) | killed (2): "a rate change re-prices nothing…", "the cached and the rebuilt level agree…" |
| Y2 | The early stop drops the one-admission term (`at + window <= next`) | shard | killed (1): "rebuilds the level as it was: … back past the window while a debt drains" |
| Y4 | The `INSERT` stores `rate` as NULL | shard | killed (5): "survives an eviction…" and 4 others |
| Y3 | Edge's Retry-After not capped at 900 s | edge `rate` (9 tests) | killed (1): "a tenant over its trace rate gets 429 with Retry-After…" |

No survivors.

## Dispositions (author)

| Finding | Disposition |
|---|---|
| m-13 the early stop assumes one rate among concurrently granted bytes | **Documented, and its precondition enforced.** The bound (at most one window low) is stated in `contracts/BATCH.md` and the shard README; the stop is unchanged (a minimum over the rows read so far would not cover the older rows at a lower rate that cause it). The shard's `configure` refuses a configuration where `reservationTtlMs` is not less than `rateWindowMs`, and a stored pair that breaks it is read as the defaults (`pairFault`). Test: "a grant lives less than the window…"; mutants C7, C8 and C9, all killed. The rate tests that use short windows now set a shorter grant life. |
| m-14 a debt cannot be forgiven by raising the rate | **Recorded** in D85 (j): only time, or the expiry of the rows that carry the debt, forgives it. |
