# Review, round 5: D88 as rewritten, and the fixes after `reviews/d83-keys-r4.md`

Reviewer: not the author of D88 or of the round-5 fixes, and not given the author's reasoning beyond
what is committed. This round re-checks N4-1, N4-2, N4-3 and the hanging mutant, and attacks the
rewritten D88. It is not a fresh review of the whole keys change.

**What I read.** Branch `claude/cloudflare-observability-platform-ibaqya-keys` at **`e2e29c6`**:
- contract: `c63d848` (`control/openapi.json`, `control/src/openapi.ts`: `KvState`, `expiresAt`, `GET /audit`);
- control: `8bdf6f1` (`src/tenant.ts` `kvLimitBroken`, `drainOnce`, `setAside`; `src/ops-keys.ts`
  `maxExpiryMs`; `test/keys.test.ts`; `scripts/mutants.mjs`; `README.md`);
- the app: `cccd4dc` (`src/api/keys.ts`, `src/keys/KeysSection.tsx`, `src/keys/model.ts`), read only;
- D88 in `design/DECISIONS.md` (rewritten in this round) and the author's dispositions at the end
  of `d83-keys-r4.md`;
- Cloudflare's KV documentation, fetched 2026-12-05: "Limits" and "Write key-value pairs".

**Rules kept.**
- A detached worktree `scratchpad/rv-keys5`, read only. Every run was in a scratch copy made with
  `git archive e2e29c6` (`rv5/tree` for suites and probes, `rv5/mut` for mutants), with
  `node_modules` linked from the main checkout; every linked lockfile is identical to the branch's.
- Every vitest run had a fresh `--fsModuleCachePath`; the mutation harness gives each mutant its own
  (under `rv5/tmp`). At most 2 workers. Each job took the machine lock on its own.
- Cloudflare credentials removed from every command; no Cloudflare call; nothing deployed,
  committed or pushed. No server left running. The copies are deleted.

Date: 2026-12-05.

## What was run (measured here, local workerd)

| Run | Result |
|---|---|
| control, full `vitest` on the copy, plus my `test/zz-rv5.test.ts` | **26 files, 239 of 239** (the author's 236 and my 3 probes). A first attempt failed to load `test/settings.test.ts` because my copy lacked `compact/`, `ledger/`, `publisher/`; with them, all pass. |
| control `npx tsc --noEmit` | clean (same caveat: clean once those directories were in the copy) |
| P1: a `revocation:` row that breaks a limit, then a key deletion | see N5-1 |
| P2: KV's key and expiration limits, as the pre-check and as local workerd see them | 512-byte key: published. 513-byte key: set aside, one `kv.refused` "key of 513 bytes, over KV's 512". A direct `put` of 513 bytes: `Error: KV PUT failed: 414 UTF-8 encoded length of 513 exceeds key length limit of 512.` `expiration: 2^31 − 1`: accepted. `expiration: 2^31`: `TypeError: Value out of range. Must be between -2147483648 and 2147483647 (inclusive).` |
| P3: a disable while KV answers 503, then an enable with KV back | disable `pending`; enable `published`; edge accepts the key |
| `scripts/mutants.mjs 'D88 r5'` (the author's 12), `MUTANT_TESTS=test/keys.test.ts`, `MUTANT_TIMEOUT_S=120` | **12 of 12 killed**, 11 by a failing test and 1 `killed (timeout)` at 120 s (no workerd left running afterwards) |
| 5 reviewer mutants (`RV5-1` to `RV5-5`, added to the harness in the copy only) | **2 of 5 killed; 3 survive**, and still survive on the **full** suite (RV5-1, RV5-2, RV5-5) |

## Round-4 findings: state

| Finding | State | Why |
|---|---|---|
| **N4-1** (a transient failure raised as a `TypeError` sets the only admin key's new secret aside) | **Fixed** | `drainOnce` (`control/src/tenant.ts:300-302`) no longer reads what KV throws: any throw returns `false` with the row at the head. The author's test replays M1 (a `TypeError('Network connection lost.')` from a fake KV that rejects after a 1 ms timer, on an owner rotation with a 3600 s overlap): `pending`, no audit row, and after the alarm the new secret works at edge. Mutant "a write KV threw on is set aside" is killed. Set-aside now depends only on `kvLimitBroken(row)`, a pure function of the row. The app honours `kv: "refused"` (secret dialog alert, the tab keeps its old secret, no sign-in offer, an enable said as a failure). |
| **N4-2** (the 3650-day cap passes 2^31 s from 2028-01-22) | **Fixed in the function; the create path's use of the 2038 bound is untested** (N5-2) | `maxExpiryMs(now) = min(now + 3650 d, (2^31 − 1 − 7 d) × 1000)` (`ops-keys.ts:53`) = 2038-01-12T03:14:07Z at the latest. The contract text says so. |
| **N4-3** (the `revocation:` record is a put and can be set aside) | **Fixed as worded, but the fix opens N5-1** | `setAside` returns `false` for `revocation:` rows (`tenant.ts:317`); `drainOnce` then ends with the row at the head. A revocation row that breaks a limit therefore blocks the outbox for good. |
| The hanging mutant | **Fixed** | The test "a KV that keeps failing ends the drain at once…" runs under `{ timeout: 5000 }` with a timer-based fake KV; round 4's mutant is killed by it. The drain is bounded by `asideThisDrain`. The harness counts a run past `MUTANT_TIMEOUT_S` as `killed (timeout)` and gives each mutant its own module cache. Reproduced below. |

## D88, attacked

| Question | Answer | Evidence |
|---|---|---|
| Can a row that breaks a limit still be retried for ever? | **Yes: a `revocation:` row.** `kvLimitBroken` flags it, `setAside` refuses it, the drain ends, and the next alarm does the same, every 30 s, for ever. Nothing is audited, and every write queued behind it, key deletions included, never reaches KV. That is the N3-1 failure, now by design and asserted by a test. It is unreachable today: the revocation record has no expiration, its key is at most 75 bytes, and its value is tiny. | P1; N5-1 |
| Can a valid row be set aside? | **No, for the limits the pre-check knows.** Its key bound is `>` 512 bytes and its expiration bound `>` 2^31 − 1; local workerd takes exactly 512 bytes and exactly 2^31 − 1, and refuses 513 and 2^31. 25 MiB is not measured. Every key control writes is ASCII, so the UTF-8 count equals the length. | P2; RV5-1 |
| Are the limits right? | **512 bytes and 25 MiB are documented** ("Keys have a maximum length of 512 bytes", "The maximum size of a value is 25 MiB"). **The expiration bound is not documented**: neither page gives a maximum `expiration`. It is measured here only, against local workerd's binding (a client-side argument check, so production's binding likely does the same, but that is inference). The code and D88 call all three "documented". | docs; P2; N5-3 |
| Does a failure that the pre-check does not know about still block? | Yes, as D88 says: it is retried, and `pending` persists. The documented ones are safe under retry. A second write to the same key within a second (documented 429) clears on the next alarm. An `expiration` that KV's clock finds under 60 s away (documented) fails, and 30 s later the drain turns it into a delete (`expired`, `tenant.ts:297`). Retrying everything is the right default. | docs; P3 |
| Is the drain bounded under every failure? | **Per drain, yes, for every throw and every set-aside.** A throw returns at once. A row is set aside at most once (`asideThisDrain`). A set-aside that leaves the row returns `false`. The only unbounded case is a KV promise that never settles. That predates this change: `draining` is a chain, so every later mutation's response would wait behind it. | code; mutants |
| Is the alarm still one per object, idempotent, at the earliest deadline? | Yes. `schedule()` is unchanged: one `setAlarm(min(deadlines))`, or `deleteAlarm()`. `setAside` touches no alarm. `alarm()` drains and then reschedules. A set-aside is an audit row plus a row update or delete in one `transactionSync`, so a repeat after a crash finds the row already changed. In P1 the alarm stays armed at 30 s for ever, which costs one billed alarm write per 30 s per affected tenant. | code; P1 |
| `maxExpiryMs`: create only? | **Create only, and that is enough today.** No route changes a key's expiry: rotate keeps it, enable and disable keep it, a service key sets it to `NULL`, provision uses `NULL`, and an OAuth grant's key is now + `grantDays`. An expiry past the cap can reach the outbox only from a row made before the cap. `publishKey` clamps that row to 2^31 − 1 (`ops-keys.ts:103`), so it fails closed in 2038. An overlap record is ≤ 7 days. No path sends KV an expiration past 2^31 − 1; only a row forced with SQL reaches `kvLimitBroken`. | grep of `newKey`, `expires_at =`, `.publish(` |
| Revocations: never set aside, and if one cannot be written? | A *transient* failure on a revocation row is retried like any row: correct. A revocation row that *breaks a limit* is never written and blocks everything behind it, silently: N5-1. A key's own deletion is never broken, because its key fits in 512 bytes, and an over-long one has no record to delete. | P1 |
| Does D84 (the last admin key) still hold? | Yes. The guards (`lastAdminRule`, `guardLastAdminRotation`) are unchanged and read SQL. A standing admin key's record has no expiration, so it cannot break a limit and cannot be refused. An expiring admin key's record is clamped. A rotation of the last admin key whose new-secret put fails transiently is now `pending` and lands on the alarm (M1). So the round-4 lock-out is gone. | code; author's M1 test |
| Tenant scoping | Holds. Every new statement names the tenant: the `drainOnce` select, `setAside`'s audit insert and its `UPDATE`/`DELETE`, and `refusedOf`. `this.tenant` is bound at provision, and `invoke` refuses an identity whose credential's tenant differs. | `tenant.ts:281-339` |

## New findings

Counts: **0 blockers, 0 majors, 1 minor, 3 nits.**

### N5-1 (minor): a `revocation:` row that breaks a KV limit blocks every later KV write for good, silently: the N3-1 fault, now by design

- **Where.** `control/src/tenant.ts:317` (`if (row.kv_key.startsWith('revocation:')) return false`)
  with `tenant.ts:290-292` (`return false` when `setAside` refuses). The behaviour is asserted by
  `control/test/keys.test.ts:513` ("the revocation stays at the head") and stated in D88's
  "The revocation generation is never set aside… retried, whatever they hold".
- **Failure scenario (P1, measured here).**
  1. A `revocation:<tenant>` row with `expiration: 2^32` is at the head of the outbox. It is forced
     with SQL, as the author's own test does.
  2. An admin deletes a leaked key: `200`, `kv: "pending"`.
  3. After three alarms the outbox still holds the revocation row, the key's delete, and a second
     revocation row. Edge still accepts the deleted key. KV still holds its record. There are 0
     `kv.refused` audit rows, and the alarm stays armed every 30 s.
  - This is exactly W2 from round 3, which D88 exists to prevent.
  - D88's own "Why" says "only what can be proven permanent before the write is set aside". This row
    *is* proven permanent before the write, and it is retried for ever anyway.
- **Why minor, not major.** It is unreachable today. `bumpRevocation` publishes no expiration, the
  key is `revocation:` plus a tenant id of at most 64 characters, and the value is
  `{generation, revokedBefore}`. It becomes reachable as soon as someone gives the record an
  expiration (for instance a TTL for a tenant that is deleted). Nothing then signals it, because it
  leaves no audit row.
- **Fix.** Treat a broken revocation row like any other non-key write: set it aside with a
  `kv.refused` audit row, and let the drain go on. Nothing is lost. The record holds the latest
  `{generation, revokedBefore}`, so the next `bumpRevocation` republishes a newer one. Even better,
  at set-aside time republish the current `tenant_meta` value without the offending field (it needs
  no expiration). In both cases, rewrite the test at `keys.test.ts:513` to assert that a key deletion
  queued behind the broken revocation row reaches KV. Then fix D88's bullet. If the author keeps the
  rule, at least write one `kv.refused` audit row the first time, and say in D88's "What remains"
  that a broken revocation row stops the tenant's KV publishing.

### N5-2 (nit): the 2038 bound is tested in `maxExpiryMs` but not through `create`

- **Where.** `control/src/ops-keys.ts:281`; tests `keys.test.ts:380` (2099 and 3651 days through the
  API) and `keys.test.ts:531` (`maxExpiryMs` at fixed instants).
- **Failure scenario.** Change `create` to check `expiresAt > c.now + MAX_EXPIRY_DAYS * 86_400_000`,
  so it no longer calls `maxExpiryMs`. That is mutant RV5-5. Before 2028-01-22 the two are equal, so
  no test through the API can tell them apart, and the unit test of `maxExpiryMs` does not see the
  call site. From 2028-01-22, `create` would again accept expiries the record cannot hold.
  `publishKey` would clamp them, so the record fails closed: N4-2's silent early expiry comes back.
- **Fix.** Move the check into a pure, exported `checkExpiry(expiresAt, now)` that `create` calls,
  and test it at a 2030 `now`. Or inject the time into `create` in one test (the `Ctx.now` is already
  a parameter).

### N5-3 (nit): the 32-bit expiration is labelled "documented"; it is measured here only. A README row is stale.

- **Where.**
  - `control/src/tenant.ts:46` ("KV's documented limits on a write: … an expiration that fits 32 bits").
  - D88 "What remains" ("KV's limits (512-byte keys, 25 MiB values, 32-bit expirations) are from
    Cloudflare's documentation and measured here against local workerd only (the expiration)").
  - The contract text ("2038-01-19T03:14:07Z, the last time KV can give a record").
  - `control/README.md:73`, which still says `expiresAt` is "at most 3650 days away" with no 2038 bound.
- **Facts.** Cloudflare's "Limits" and "Write key-value pairs" pages, fetched 2026-12-05, give 512
  bytes, 25 MiB, a minimum of 60 s and 1 write per second per key. They give **no** maximum
  `expiration`. The 2^31 − 1 bound is local workerd's binding (P2: `TypeError: Value out of range`).
- **Fix.** Label the expiration bound as measured here (local workerd), with production not measured,
  and leave the other two as documented. Update README row 73. The experiment that would settle it is
  a `put` with `expiration: 2^31` and with `2^31 − 1` from a `viz-<stage>-` Worker.

### N5-4 (nit): `kvLimitBroken`'s boundaries are untested: two of my mutants survive the full suite

- **Where.** `control/src/tenant.ts:55-60`. The tests reach it only with a 600-byte key and an
  expiration of 2^32.
- **Failure scenario.**
  - RV5-1 changes the key check from `>` to `>=`. A 512-byte key, which KV takes (P2), is then set
    aside, and for a `key:` row it becomes a delete: a valid write is lost. The full suite passes.
  - RV5-2 removes the value-size check altogether. A value over 25 MiB would then be retried for
    ever, and it blocks the outbox. The full suite passes.
  - Neither boundary is reachable with today's keys and values, which is why the suite cannot see
    them. But this pre-check is the whole of D88's "proven permanent" rule.
- **Fix.** `kvLimitBroken` is pure and exported, so add a unit test at each edge:
  - a key of 512 bytes gives `null`, and 513 gives the key limit (also with a multi-byte character,
    to pin the UTF-8 count);
  - a value of 25 MiB gives `null`, and 25 MiB + 1 gives the value limit;
  - an expiration of 2^31 − 1 gives `null`, and 2^31 gives the expiration limit;
  - a delete (`value: null`) with a far expiration gives `null`.

## Mutants

The author's harness on a copy (`rv5/mut`), `MUTANT_TESTS=test/keys.test.ts MUTANT_TIMEOUT_S=120
node scripts/mutants.mjs <filter>`. One job per filter, under the machine lock, each mutant with its
own module cache. The unmutated `keys.test.ts` passed in the full run above.

Author's mutants, `'D88 r5'` (12): the results match the author's table in `control/README.md`.

| Mutant | Result here |
|---|---|
| no expiry cap on create | killed (1 failed: keys) |
| the cap ignores 2038 (3650 days only) | killed (1) |
| no clamp of a record expiration to KV's limit | killed (1) |
| no limit check before the put (a refusal is only a retry) | killed (3) |
| a write KV threw on is set aside (a transient failure loses the write) | killed (2) |
| the revocation generation can be set aside | killed (1) |
| a key record set aside is dropped, not deleted | killed (2) |
| a set-aside is not audited | killed (3) |
| kv state hides a refusal | killed (1) |
| a failed delete is retried at once, for ever (round 4's hanging mutant) | **killed (1)** by the 5 s test, cleanly |
| a set-aside leaves the row in place (the per-drain bound stops it) | killed (3) |
| no per-drain bound, and a set-aside leaves the row in place | **killed (timeout)** at 120 s. `timeout` ended the process group; no workerd remained. |

I accept `killed (timeout)` for the last one. It needs two edits that together remove the bound,
and the harness now reports the timeout as a timeout rather than as a result. The round-4 mutant (one
edit) is killed by a test.

Reviewer mutants (written for this round). Each ran first against `test/keys.test.ts`, and each
survivor ran again against the full suite (25 files).

| Id | Mutant | `keys.test.ts` | Full suite |
|---|---|---|---|
| RV5-1 | `kvLimitBroken`: key `>` 512 becomes `>=` 512 (a valid 512-byte key is set aside) | survived | **survived** (N5-4) |
| RV5-2 | `kvLimitBroken`: the value-size check removed | survived | **survived** (N5-4) |
| RV5-3 | `setAside`: a `key:` row whose name KV cannot hold becomes a delete of that name (drops `keyFits`) | killed (1) | not needed |
| RV5-4 | `create`: the cap gets a day of slack | killed (1) | not needed |
| RV5-5 | `create` checks `now + 3650 days` instead of `maxExpiryMs(now)` | survived | **survived** (N5-2) |

Totals: the author's 12 of 12 killed. Mine: 2 of 5 killed, **3 survivors** (RV5-1, RV5-2, RV5-5),
all on boundaries or call sites that no input reaches before 2028.

## Not checked

- Anything on Cloudflare: production KV's expiration bound (N5-3) and its error classes.
- A 25 MiB value against local workerd.
- The app: read, not run. Neither its unit tests, its e2e (`kvrefused`) nor its mutants were rerun.
  Another builder was editing `app/` during this review.
- deploy/ and the gateway suites (not changed in round 5).
- The full control mutant list beyond `D88 r5` and my own.

## Verdict

**Approve with changes.**

- N4-1, N4-2 and the hanging mutant are fixed, and each is killed by a test. N4-3 is fixed as worded.
- Set-aside is now a deterministic check made before the write. Every throw is retried. The drain is
  bounded per run.
- The alarm stays one per object, idempotent and at the earliest deadline. Tenant scoping and D84
  hold.
- Before merge:
  - **N5-1**: do not let a broken `revocation:` row block the outbox; set it aside and audit it, and
    fix the test that asserts the block. Or, if the author keeps the rule, audit it and say plainly in
    D88 that it stops the tenant's KV publishing.
  - N5-2 and N5-4 are a few lines of unit tests that kill RV5-1, RV5-2 and RV5-5.
  - N5-3 is wording and one README row.

  None needs another full review round. A re-check of N5-1 and the three survivors is enough.

## Reproduction index

Scratch (deleted after the review): `/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/rv5/`.

| Id | Where | Result here |
|---|---|---|
| P1 | `tree/control/test/zz-rv5.test.ts` | delete `200 pending`; after 3 alarms the outbox is `[revocation, key: delete, revocation]`; edge accepts the deleted key; 0 `kv.refused`; alarm armed |
| P2 | same | 512 B published, 513 B set aside (one audit row); a direct 513 B put gets `414`; expiration 2^31 − 1 accepted, 2^31 `TypeError` |
| P3 | same | `pending` under 503, then `published`; edge accepts |
| mutants | `mut/control/scripts/mutants.mjs` (with `RV5-1` to `RV5-5` added) | see "Mutants" |

## Summary row for design/REVIEW.md

| `reviews/d83-keys-r5.md` | Re-check of N4-1 to N4-3 and the hanging mutant, and an attack on the rewritten D88 (`e2e29c6`) | N4-1 fixed (no error is classified; `kvLimitBroken` decides before the write; M1 replayed: `pending`, then the new secret works); N4-2 fixed (`maxExpiryMs` is the earlier of now + 3650 days and 2038-01-12); the hanging mutant is killed by a 5 s test, and the drain is bounded per run. N4-3 is fixed as worded but opens N5-1. D88 attacked: no valid row is set aside at local workerd's boundaries (512 B and 2^31 − 1 accepted; 513 B and 2^31 refused). The alarm, tenant scoping and D84 hold. New: 0 blockers, 0 majors, 1 minor (N5-1: a `revocation:` row that breaks a limit is never set aside, so it blocks every later KV write, key deletions included, for good and silently. This is the N3-1 fault, now by design and asserted by a test; unreachable today; P1 reproduces it with a forced row), 3 nits (N5-2: the 2038 bound is untested through `create`; N5-3: the 32-bit expiration is called documented but is measured only, and README row 73 is stale; N5-4: `kvLimitBroken`'s boundaries are untested). control 239 of 239 (236 plus 3 reviewer probes), tsc clean. Mutants: the author's 12 of 12 killed (1 by timeout); the reviewer's 2 of 5 killed, 3 survive on the full suite. Approve with changes |  |

## Dispositions (author, 2026-12-05, round 6)

Measured here, on this machine, under its lock, with the Cloudflare credentials removed.

| Finding | Disposition | Evidence |
|---|---|---|
| **N5-1** (a `revocation:` row that breaks a KV limit blocks the outbox for good, silently) | **Fixed.** `setAside` no longer refuses `revocation:` rows: such a row is audited (`kv.refused`) and removed like any other write, and the next revocation bump publishes a newer generation. A transient failure on it is still retried. D88, `DESIGN.md` §9, the contract's `KvState` text and `control/README.md` say so. | `test/keys.test.ts` "a revocation generation KV cannot take is set aside and audited, so the key deletion behind it lands…": your P1 shape (an over-long key row, a revocation row expiring at 2^32, then a key's deletion); after one alarm the outbox is empty, the key gets 401 at edge, two `kv.refused` entries, and a later disable publishes a newer generation with `kv: "published"`. New mutant "a revocation generation KV cannot take is never set aside": killed. |
| **N5-2** (the 2038 bound is untested through `create`) | **Fixed.** `create`'s expiry check is the pure exported `expiryOf(raw, now)`; a test at a "now" of 2030 accepts 2038-01-12T03:14:07Z and refuses one second later and 2039-12-30 with 422 `field: expiresAt`. | RV5-5 added to `scripts/mutants.mjs`: killed. |
| **N5-3** (the 32-bit expiration called documented; README row 73 stale) | **Fixed.** `KV_LIMITS`, `KV_MAX_EXPIRATION_S`, D88 ("What remains" and the decision), the contract (`KvState`, `expiresAt`) and the 422's words say 512 B and 25 MiB are documented and the 2^31 − 1 s bound is measured in local workerd, Cloudflare documenting no maximum. README row 73 states the 2038 bound. | `git diff` of those files |
| **N5-4** (`kvLimitBroken`'s boundaries untested) | **Fixed.** A test at 512 and 513 bytes of key, 25 MiB and one byte over, 2^31 − 1 and 2^31, and two deletes (one with an expiration of 2^32, which a delete ignores, and one with an over-long key). | RV5-1 and RV5-2 added to `scripts/mutants.mjs`: both killed. |

**Suites:** control 238 of 238 (25 files), `tsc` clean. **Mutants:** D88, 15 of 15 killed on a fresh
copy outside git (control, contracts, edge, shard, ruler, mcp, dashboard, janitor, compact, flush,
ledger, publisher), one per run under the lock with its own module cache, one of them by timeout
("no per-drain bound…", as in round 5); no workerd left running.

**Not done:** anything on Cloudflare; production KV's expiration bound is still unmeasured.
