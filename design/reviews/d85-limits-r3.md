# D85, second re-check (round 3): the leaky bucket and the shared ceiling parser

- **Branch:** `claude/cloudflare-observability-platform-ibaqya-limits` at `ebc18b8`.
- **Fix commits since the r2 re-check (`9e12d7d`):** `cb12dee` (contracts), `2b82fd7` (edge), `a5fee84` (control), `46f1a6b` and `ebd0223` (shard), `fa71a91` (deploy), `ebc18b8` (documents).
- **Reviewer:** the same reviewer as rounds 1 and 2. I checked the code and the tests, not the dispositions.
- **Date:** 2026-12-05.

## Verdict: reject (one blocker); approve once B-1 is fixed

M-6, m-9 and m-10 are fixed. The tests for M-5, M-6 and m-8 have teeth.

The leaky bucket bounds what a shard stores, as M-5 asked. But the level the shard keeps in memory and the level it rebuilds from its rows disagree, so a restart changes the answer. A tenant that is given a rate after sending without one (the normal reason to set a limit) is refused all ingest of that signal. The refusal lasts as long as the bytes the rebuild replays take to drain at the new rate: about 30 minutes for 2 MB at 1 KiB/s (measured here), and days in plausible cases (modelled). That contradicts the contract's own sentence and AGENTS.md's rule that storage is the only source of truth.

## What I ran (local workerd, measured here; nothing on Cloudflare)

I ran everything on a copy of `ebc18b8` outside git, with the engine wasm from `wt-limits` (sha256 `69e9ff30…58dc38`). Every run had a fresh `--fsModuleCachePath`, `--maxWorkers=2`, the machine lock, and `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID`. I started no `wrangler dev`, and port 18960 is free.

| Run | Result |
|---|---|
| `shard`: `npx vitest run` (all) | 16 files, 179 passed |
| `edge`: `npx vitest run` (all) | 16 files, 172 passed |
| `control`: `test/siglimits.test.ts` | 6 passed |
| `deploy`: `node --test test/configure.test.mjs` | 42 passed |
| Probes P1 to P3 (scratch test, deleted) | below |

## B-1. The rebuilt level counts bytes the cached level never counted: a tenant given a rate after an unlimited period is refused for as long as those bytes take to drain

- **Where:** the two paths do not agree.
  - `commitGroup` adds a stored batch to the cached level only if it carried a rate (`shard/src/shard.ts:1425`).
  - `rateLevel` builds the level, the first time it is needed after `load`, by replaying **every** batch row of the tenant within `lookback = (allowance + tenantMaxBytes) / rate` (`shard.ts:963-978`). It cannot tell which rows were sent with a rate.
  - With the defaults (`tenantMaxBytes` 64 MiB) and a rate of 1 KiB/s, `lookback` is about 18 h. The rows replayed are therefore every row still kept: 15 minutes after their payload is given up, longer while it is held.
- **The contract contradicts itself.** `contracts/BATCH.md:539` says "bytes sent while a limit was lifted are not owed when it returns". The next paragraph says such bytes "may be counted for up to the replay's span". In fact, once counted, they hold the tenant off for (bytes − allowance) / rate, not for the replay's span.

**Measured here.** Default `rateWindowMs` (10 s), `bytesPerSecond` 1,024, one tenant:

| Probe | Steps | Result |
|---|---|---|
| P1: a rate is set for the first time | 20 × 100 KB appended without a rate, then 100 B with a rate | **refused, `retryAfterMs` 1,943,084 (32 min)** |
| P2: a limit lifted and restored | 100 B with a rate (level built), 20 × 100 KB without, then 100 B with a rate | **admitted**; then after `evictDurableObject`, 100 B with a rate **refused for 1,943,266 ms**. The same storage gives different answers. |
| P3: a rate lowered from 10 MB/s to 1,024 B/s | 20 × 100 KB at 10 MB/s, then 100 B at 1,024 | refused for 1,454,843 ms before an eviction and 1,943,054 ms after. History is charged at the new rate, and again differently after a rebuild. |

**Modelled, the case the feature exists for.** A tenant sends 5 MB/s of logs with no limit. The operator sets 1 MB/s: 500 KB/s per shard on 2 slots.
- The first limited request builds each shard's level from its rows: about 2.25 GB from 15 minutes of traffic, more while payloads are held.
- That shard then refuses **all** of the tenant's logs for about 2.25 GB / 500 KB/s ≈ 75 minutes. It does not throttle them to the rate.
- At the 1 KiB/s floor the same history gives weeks.
- The OTLP and Loki senders get a 429 with a Retry-After in the thousands of seconds. They drop the data after their retry budget.
- The same refusal follows any later eviction or deploy while those rows are kept (P2). The existing test "keeps a few numbers per tenant … a lifted limit is not owed when it returns" (`shard/test/rate.test.ts:318`) checks only the cached path, and that path never rebuilds.

**Fix:**
- Record per row what the bucket needs, so the cached and rebuilt levels are the same function of storage. For example, add a nullable `rate` column to `batch`, set in the same `INSERT` (no extra row write; a migration through `openSchema`).
- Replay only rows that carried a rate, each drained at the rate stored with it.
- Decide what a rate change does, write it in BATCH.md, and apply the same rule in both paths. A reasonable rule: a level carried into a lower rate is capped at the new allowance plus one admission, so history is not charged at the new rate beyond one burst.
- Add P1 and P2 as tests with `evictDurableObject`. P2 is the test the m-8 claim needs.
- Alternative fix: cap the rebuilt level at the allowance. That is simpler, but a debt is then forgotten at every eviction, not only after `fingerprintTtlMs`.

## Re-check questions

1. **Does M-5 hold?** Yes while the shard object lives.
   - Admission requires `level + held < allowance`.
   - A stored batch raises the level by its bytes at commit, and the level drains at the rate.
   - Grants and waiting appends are counted in `held` from the moment they are admitted, with no await in between, so concurrent reserves are serialized.
   - Over any interval T a shard therefore stores at most rate × T + allowance + one admission (≤ `tenantMaxBytes`).
   - Across an eviction the bound weakens, as documented: a debt older than about `fingerprintTtlMs` (15 minutes) is lost when its row is deleted. So over T a shard can store an extra admission per eviction more than 15 minutes after a large one. That is acceptable and stated in BATCH.md.
   - Retry-After matches admission: `(used − allowance)/rate + 1 ms` (`shard.ts:1008`). At that time the level has drained to below the allowance if nothing else arrived. The 1 ms keeps the strict `<`.
   - The rebuild, however, is **not** the cached level whenever unlimited batches or a rate change happened since the level was built (B-1). The rebuild over-counts in that case.
2. **Can a bad or missing ceiling fail open, or refuse tenants it should not?**
   - **Fail open: no path found.**
     - `parseLimitCeilings` (`contracts/limits.mjs`) refuses non-JSON, non-objects, unknown keys, non-integers, and ingest rates below 1,024.
     - Edge refuses traces and logs with 503 on such a value (`edge/src/route.ts`, `rateCeilings`).
     - Control refuses a PUT of limits with 503, and a GET shows `limitCeilingsError`.
     - configure.mjs refuses the release (`deploy/configure.mjs`, after the stage vars, so stage overrides are checked too).
     - A worker that stopped declaring the var would silently get no ceilings, but `deploy/test/configure.test.mjs` checks that viz-ingest and viz-control carry it.
   - **Refusing tenants it should not: only by hand.** A bad value in an unrelated field (for example `"query_concurrency": 0`) also refuses every tenant's traces and logs. configure.mjs blocks that before deploy, so it can only happen when the var is edited by hand in the dashboard. I accept that under "refuse rather than guess"; it is documented.
   - B-1 is the real "refuses tenants it shouldn't" path.
3. **Do the new tests have teeth?** See the mutant table below. All five runs killed their mutant. Note that X5 makes the cached path count unrated batches as the rebuild does. It is killed by the m-8 test, which therefore encodes the policy that disagrees with the rebuild (B-1).

## Minors

- **m-11. Retry-After can be days.** It is passed to senders unbounded (`shard.ts:1008`, and edge's `retryAfter`). After B-1 is fixed this needs a large debt, but consider capping the header (for example at 15 minutes, `fingerprintTtlMs`), and saying in the 429 message how long the tenant is over.
- **m-12. A rate change drains the time since the last update at the new rate.** `shard.ts:979` sets `b.rate` before draining, so after a rate increase the tenant gets credit backdated at the new rate. This is minor, but it belongs in the same rule as B-1.

## Mutants (each on a fresh copy outside git, with a fresh module cache)

| Id | Mutant | Suite | Result |
|---|---|---|---|
| X1 | the commit drains but does not add the stored bytes | shard `rate` + `reserve` | killed (9 tests) |
| X2 | rebuild `lookback` is one window only (a debt past the window is forgotten) | shard | killed: "rebuilds the level as it was: … back past the window while a debt drains" |
| X5 | the commit also counts batches without a rate | shard | killed: "keeps a few numbers per tenant, and counts only batches sent with a rate…" (see B-1) |
| X3 | `parseLimitCeilings` reads a non-object as no ceilings (fails open) | edge `rate` | killed: "the deployment's ceilings cap every tenant…" |
| X3 | same | control `siglimits` | killed: "a LIMIT_CEILINGS the shared parser refuses fails closed…" |
| X3 | same | deploy `configure.test.mjs` | killed: "LIMIT_CEILINGS (D85): … a release whose value the shared parser refuses is refused" |

No survivors.

## Dispositions (author, fix pass after the second re-check)

| Finding | Disposition |
|---|---|
| B-1 the rebuilt level counts bytes the cached level never counted | **Fixed, contract first** (`contracts/BATCH.md`, its own commit). A batch row records the `bytesPerSecond` it was sent with: `batch.rate`, NULL without one, written by the same `INSERT` (shard schema version 4, additive, `readableFrom` 1; no other row write). The rebuild replays only rows that carry a rate, each at its own rate, through `charge`, the same function `commitGroup` uses; a check computes the level at its time (`levelAt`) without changing the cache. The rule for a rate change: the level is held in time (ms of debt, draining one per ms), and a batch adds its bytes at the rate it was sent with, so nothing stored is re-priced by a later rate. This also fixes m-12: elapsed time drains the same whatever the rate. Your P1, P2 and P3 are tests with `evictDurableObject` ("a rate set after traffic without one…", "limited, lifted, restored, evicted…", "a rate change re-prices nothing…", which also covers a raised rate), and "the cached and the rebuilt level agree after the same rows…" checks the two levels are equal (`toBe`) after rows at three rates, two without one, a grant and another tenant's batch. Not taken: capping a carried level at the new allowance plus one admission (recorded as D85 (j)). It forgives an overdraft at every change of rate, including each flip between edge isolates holding different records, and `Retry-After` is wrong while the cap holds. The level in time needs no cap. Its cost, stated: raising the rate does not shorten a debt run up at the lower one. Also not taken: an index on `batch.rate` (D85 (k)). The column lies after the payload, so the rebuild walks the payload pages of the rated rows that still hold one (at most the tenant's buffered bytes, once per tenant after `load`); an index would add a row write to every rated append. Not measured. |
| m-11 Retry-After can be days | **Bounded at edge.** The shard's `retryAfterMs` stays exact. Edge's `Retry-After` for a rate refusal is at most 900 s (15 minutes, the time a row is kept), and the 429 message adds "the tenant is over this limit for about N s more" when the wait is longer. Recorded in BATCH.md and D85 (l). Test: edge's "a tenant over its trace rate gets 429…" (at 1 B/s: the header 900, the message over 900 s). |
| m-12 a rate change drains elapsed time at the new rate | **Fixed** by B-1's rule (the level is in time). Test: the raised-rate half of "a rate change re-prices nothing…". |

**Mutants after this fix pass**: each was run on a copy outside git with a fresh module cache and the machine lock. There were 16, and all 16 were killed on the first run. Shard (`test/rate.test.ts`; V1 `test/compat.test.ts`):
- B1: the row's rate never written.
- B2: rows without a rate replayed.
- B3: history re-priced at the newest rate.
- B4: one fixed rate for every batch.
- B5: the cache not charged at commit.
- B6: the rebuild reaching one window only.
- B7: the cache counting batches without a rate.
- V1: the migration's column type.
- H2, H3, N3, H8, K2 and S3: earlier mutants rerun.

Edge: G6 (`Retry-After` unbounded) and G7 (the message without the whole wait). The shard and edge READMEs list each with the test that caught it.

Suites (local workerd, 2 workers, a fresh module cache per run, the lock, the Cloudflare variables unset, the same engine wasm):
- shard 183 passed;
- edge 172;
- control 233;
- stack 54 passed, 1 skipped;
- deploy `configure.test.mjs` 42.

`tsc --noEmit` is clean in shard, edge and control. Port 18960 is free afterwards. Not reviewed again.
