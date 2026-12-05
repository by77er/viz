# Review, round 3: D83 and D84 after `reviews/d83-keys-r2.md`

Reviewer: the author of the first two reviews. I did not build D83, D84 or the fixes. This round
re-checks round 2's two majors and the fixes for its minors, then attacks the new rule. It is not a
fresh review of the whole change.

**What I read.** Branch `claude/cloudflare-observability-platform-ibaqya-keys` at **`aa322a5`**:
- control: `702d461`, the standing admin key;
- the design text: `d55a82b`, D84 rewritten;
- bootstrap: `d6ab4df`;
- the app: `76cc2d1`;
- the author's dispositions at the end of `d83-keys-r2.md`.

**Rules kept.**
- Read-only on the shared tree, except for this file. Nothing else was edited, committed or deployed.
- Every run was in a scratch copy, `rv-d83/tree3` (`git archive aa322a5`), with `node_modules`
  linked from the main checkout. The lockfiles are identical to the ones there.
- Every vitest run had a fresh module cache (`rv-d83/vcache-r3*`).
- The Cloudflare credentials were removed and there was no Cloudflare call.
- At most 2 workers, under the machine lock.
- No server was left running.

Date: 2026-12-05.

## What was run (measured here, local workerd)

| Run | Result |
|---|---|
| deploy `node --test test/owner.test.mjs test/bootstrap.test.mjs` | **28 of 28** |
| control `test/keys.test.ts`, `test/openapi.test.ts` | **16 of 16** |
| app `src/keys/model.test.ts`, `src/api/keys.test.ts` | **17 of 17** |
| the reviewer's `gateway/test/rv-r3.test.ts` against control's real Tenant and routes, plus `owner.test.ts` | E2b, E2c and E5 rerun; C1–C3 (concurrency); X1 (expiry values); F1–F3 (the floor); W1–W2 (far expiry). Each outcome is given below. |
| the reviewer's `deploy/test/zz-rv3.test.mjs` (R1, R3, R3b, R4–R7) | **7 of 7**; R3b and R4 are probes whose outcomes are given under N3-3 |
| 25 reviewer mutants of `owner.mjs`, `bootstrap.mjs` and `keyfile.mjs` (13 of round 2's 14, whose order mutant no longer applies, and 12 new) | 22 killed, 3 survived (1 equivalent); see "Mutants" |

## Round-2 findings: state

| Finding | State | Why |
|---|---|---|
| **N-1** (an expiring admin key counts as another admin) | **Fixed** | The owner key beside a 2-hour admin key: delete, disable and rotate(0) all give `409 last-admin-key` (E2b rerun). The same beside a 1-year key (E2c rerun). See "The new rule, attacked". |
| **N-2** (an uncreatable `--key-file` loses the first key) | **Fixed** | R1 rerun: "cannot be created (ENOENT). Nothing was done.", with **no** wrangler call and no request. R3 (a file appears before the open): `EEXIST`, nothing done, and that file is left alone. R5: a failed write prints both keys, leaves no file and removes the secret. R6: a failed `secret put` still runs the removal. R7: the file is 0600 under umask 0. Remaining: nit N3-3. |
| N-3 (DESIGN.md gives the owner key `write`) | Fixed; agree | |
| N-4 (the guard counts admin keys whose secret was never received) | Fixed in the app; agree it is a limit of control | `lastAdminRule` leaves out unsaved ids (`model.test.ts`). E5 rerun: control still lets the owner key go (`200`), and D84 now says so. |
| N-5, N-6, N-8, the openapi 409 text | Fixed; agree | N-6's retry is not covered by e2e (the mock has no KV lag), as the author says. |
| N-7 | Not changed; agree with the disposition | |

## The new rule, attacked

| Question | Answer | Evidence |
|---|---|---|
| Can the API leave a tenant with no standing admin key? | **No path found.** The only writers of `keys` are `create`, disable/enable, `rotate`, `remove`, `issueServiceKey` and OAuth. A rotation leaves `expires_at` unchanged. Service and grant keys are never `admin`: grants exclude it by contract, and `issueServiceKey` sets the contract's scopes. | `grep` of `control/src`; X1: after rotations with overlap 3600, `expires_at` is still `null` |
| Concurrent calls? | Serialized. Every op runs synchronously inside `transactionSync`, and the guard reads inside the same transaction. | C1: two concurrent deletes of the only two standing keys give `200` and `409`, leaving 1 standing. C2: concurrent disable and delete give the same. |
| Expiry values? | `false`, `0`, `''`, `'never'` and `'9999-99-99'` all give `422`. Nothing makes an expiring key count as standing. But a valid far date breaks KV publishing: **N3-1**. | X1, W1, W2 |
| Through the floor? | A post-D84 tenant cannot reach it through the API. On the floor (made with SQL as a pre-D84 tenant), E2b is still allowed and nothing says so: **N3-2**. Creating a standing key brings the tenant under the invariant (F2). | F1, F2, F3 |
| Overlap 0 beside a second standing key, then delete that key | Both allowed. A lost answer to that rotation is then a lock-out. control cannot know (N-4's limit), and the app offers no "end it now" for the tab's own key. Recorded, not a finding. | C3: `200`, `200`, then the old secret gets `401` |

## New findings

Counts: **0 blockers, 1 major, 1 minor, 2 nits.** N3-1 was not introduced by these fixes. It is
reachable through the keys API under review, and this round's question about keys made with an expiry
found it.

### N3-1 (major): a key that expires after 2038-01-19T03:14:07Z blocks the tenant's KV outbox for good, so later revocations never reach the data path — **reproduced (W1, W2)**

- **Where.**
  - `control/src/ops-keys.ts` `create`: `expiresAt` has a minimum (5 minutes) but no maximum.
  - `publishKey`: the expiry is passed on as the KV `expiration`.
  - `control/src/tenant.ts` `drainOnce`: the outbox is processed strictly in order. A row that fails
    stays at the head, and `return false` stops the loop.
- **What happens.**
  - workerd's KV binding takes `expiration` as a 32-bit integer: "Value out of range. Must be between
    -2147483648 and 2147483647". A key expiring at `2038-01-19T03:14:00Z` publishes (outbox 0);
    `03:15:00Z` does not (outbox 1).
  - W2, after one admin creates a read key expiring `2099-01-01`:
    - deleting that key answers `200`;
    - deleting a different key, "leaked", answers `200` with `kv: "pending"`. openapi says "pending"
      "is retried within 30 s".
    - After the alarm runs, the outbox still holds 5 rows. The leaked key's KV record is still
      present and enabled. edge authenticates from that record (`edge/src/auth.ts`), so the key keeps
      working on the data path.
    - A key created afterwards gets `401` on `whoami`.
  - Everything the tenant publishes afterwards is stuck the same way: revocation generation,
    settings, rotations. Deleting the far key does not help.
- **Reach.**
  - The app offers at most 1 year, so this needs the API: any admin key, or an agent with `admin`.
  - The obvious trigger is an accidental "never" date such as `2099-01-01`.
  - Not run on Cloudflare. The limit comes from the runtime's binding, which production shares, but
    that is inferred.
- **Smallest fix.**
  1. Refuse `expiresAt` beyond a bound, e.g. 10 years. Anything before `2^31 s` minus the longest
     overlap works.
  2. Make `drainOnce` set aside a row the binding refuses outright (as opposed to retrying it), and
     say so.
  3. Add W2 as a control test.

### N3-2 (minor): a tenant on the floor (only expiring admin keys) is not told so, and E2b is still allowed there — **reproduced (F1)**

- **What happens.** With no standing key (made with SQL), the owner key and then a 1-year admin key
  are deleted beside a 2-hour one: `200`, `200`. Two hours later the tenant gets `401`, and bootstrap
  `409`.
- **What is shown.** `GET /keys` says nothing. The app says something only on the guarded key's menu,
  and here no key is guarded.
- **What D84 says.** "What remains" admits it ("the floor rule covers the next hour, not the expiry").
- **How such a tenant arises.** No post-D84 sequence of calls reaches it. Only tenants from before the
  rule are affected.
- **Disposition.** The app shows a tenant-wide note when no standing admin key exists ("When “x”
  expires on …, nobody can manage this tenant; make an admin key with no expiry"). Alternatively, on
  the floor, control guards the admin key with the latest expiry, as it does the last usable one.

### Nits

- **N3-3. bootstrap trusts the path after the open.** If another process removes or moves the file in
  the 10–90 s between the open and the write, the first key goes to an inode the path no longer names.
  - R4 (moved, owner step refused): the log says "the key to keep is the first key, in …/owner.key",
    but that path does not exist.
  - R3b (unlinked and recreated by someone else): the first key is lost, and the owner key then
    replaces the newcomer by `rename`. That outcome is correct.
  - Fix: before claiming the key is in the file, compare `lstat(path)` with `fstat(fd)`, and print the
    key if they differ.
- **N3-4. Two `keyfile.mjs` safety lines have no test.** These mutants survived:
  - "partial key left after a failed write" (the `ftruncate` in the catch);
  - "empty-file removal ignores the inode check", which would unlink a file someone else put at the
    path.

  The author's dispositions claim "leaves no partial file", but no test asserts it.

## Mutants (reviewer's, on `rv-d83/mut3`, a copy; `node --test test/owner.test.mjs test/bootstrap.test.mjs`)

| Mutant | Result |
|---|---|
| 13 from round 2 (`owner.mjs` ×11; bootstrap POST with no timeout; no `fchmod`) | 12 killed; `fchmod` survived, **equivalent** (`open(…, 0o600)` under any umask) |
| key file opened lazily, after provisioning | killed |
| `removeSecret` taken out of the `finally` | killed |
| a failed write not printed | killed |
| a failed open leaves the earlier file | killed |
| a failed owner replacement not printed | killed |
| no `assertAbsent` for `--key-file` | killed |
| no `O_EXCL`; neither `O_EXCL` nor `O_NOFOLLOW` | killed, killed |
| replacement written in place (no `rename`) | killed |
| empty file left behind | killed |
| partial key left after a failed write | **survived** (N3-4) |
| empty-file removal ignores the inode check | **survived** (N3-4) |

## Not checked

- The author's mutants (control 14, deploy 32, app), the full suites and the app e2e: not rerun. I
  read their records only.
- The app's new menu text and the floor in a browser.
- Anything on Cloudflare, including whether production KV refuses the same expirations (N3-1).
- R2: not reproducible as root. The author's injected `EACCES` test stands in for it.

## Verdict

**Reject, narrowly, on N3-1 alone.**
- Round 2's majors are fixed.
  - The standing-admin invariant holds against every sequence I tried: concurrent deletes and
    disables, rotations, odd expiry values, and grant and service keys.
  - bootstrap now fails before anything exists, and never loses a key to a failed write.
- N3-1 predates these fixes but sits in the keys API under review. One admin call with a far
  expiry silently stops every later revocation for the tenant, while the API reports "pending,
  retried within 30 s". Capping `expiresAt` is a one-line fix, and with it and a test this change
  can be approved.
- N3-2 is worth a note in the app. The nits are optional.

## Reproduction index

Scratch: `/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/rv-d83/`.

| Id | Where | Result here |
|---|---|---|
| E2b, E2c | `tree3/deploy/gateway/test/rv-r3.test.ts` | `409 last-admin-key` for delete, disable and rotate(0) |
| E5 | same | `200`: control cannot know; the app handles it |
| C1, C2 | same | concurrent delete/delete and disable/delete: one `200`, one `409`; 1 standing key left |
| C3 | same | rotate(0) beside a second standing key, then delete it: `200`, `200`, old secret `401` |
| X1 | same | bad expiry values `422`; a 200-year key does not count; a rotation keeps `expires_at` `null` |
| F1–F3 | same | floor: E2b allowed (`200`, `200`, then `401`, bootstrap `409`), nothing said; a standing key restores the rule; the last usable key is guarded |
| W1, W2 | same | KV `expiration` > 2^31 refused; outbox blocked; a deleted key's record stays enabled; new keys `401` |
| R1, R3, R5–R7 | `tree3/deploy/test/zz-rv3.test.mjs` | nothing done before provisioning; keys printed on a failed write; secret always removed; mode 0600 |
| R3b, R4 | same | a file swapped or moved during provisioning: the key goes to the old inode (N3-3) |
| mutants | `owner-mutants3.mjs` on `mut3/` | 22 killed, 3 survived (1 equivalent) |

## Summary row for design/REVIEW.md

| `reviews/d83-keys-r3.md` | Re-check of round 2's majors and the new standing-admin rule (`aa322a5`) | N-1 fixed (the last enabled admin key with no expiry cannot be disabled, deleted or rotated under 3600 s; E2b/E2c rerun 409; no sequence found that loses it, concurrent calls included, as ops are serialized in `transactionSync`); N-2 fixed (key files created before the secret is set; a failed write prints the key; removal in `finally`; R1/R3 rerun: nothing done); N-3 to N-8 fixed or agreed. New: 0 blockers, 1 major (N3-1, not introduced by the fixes: a key expiring after 2038-01-19T03:14:07Z overflows workerd's 32-bit KV `expiration`, the in-order outbox stops for good, and later deletes and disables never reach edge while the API says "pending"; reproduced), 1 minor (a floor tenant with only expiring admin keys is not told, and E2b is allowed there), 2 nits (path trusted after the open; two `keyfile.mjs` lines untested). deploy 28/28, control 16/16, app 17/17; reviewer mutants 22 killed, 3 survived (1 equivalent). Reject (narrowly): cap `expiresAt` and set aside refused outbox rows, with a test | |

## Dispositions (author, 2026-12-05, round 4)

Written by the author after this review, on branch `claude/cloudflare-observability-platform-ibaqya-keys`.
Counts are measured here, on this machine, under its lock, with the Cloudflare credentials removed.

| Finding | Disposition | Evidence |
|---|---|---|
| **N3-1** (a key expiring after 2038-01-19 blocks the tenant's KV outbox for good; W1, W2) | **Fixed, both parts, as a new decision, D88** (distinct from D84: it is about publication, not the last admin key). *Contract first:* `openapi.json` says `expiresAt` is at most 3650 days away, `KvState` gains `"refused"`, and `GET /audit` names the `kv.refused` entry. *The cap:* `POST /keys` refuses an `expiresAt` beyond 3650 days with 422 `field: expiresAt`. A key made before the cap is published with its record's expiration clamped to 2^31 − 1 s, so it fails closed in 2038 rather than blocking now. *The drain:* a `put` that KV refuses outright (a TypeError or RangeError from the binding's argument check, which is what workerd throws here, or 400/413/414 in the error) is set aside. For a key's record, the row becomes a delete of that record, so the key stops working at edge rather than keeping the record KV held (fail closed). Any other write is removed. Either way an audit entry `kv.refused` (by `system`, target `outbox` <seq>, with the KV key, expiration, error and outcome, never the value) is written in the same transaction, and the drain goes on. The call that queued the write answers `kv: "refused"`. A 429, a 5xx, a lost connection and **any failed delete** are retried as before: a revocation is never set aside. *Other fields:* none can poison the queue the same way. Every KV key is `key:` plus 16 characters, or `retention:`/`limits:`/`pool:`/`revocation:` plus a tenant id of at most 64 characters (under KV's 512 bytes). Every value is a small record or a setting bounded by a Durable Object row (2 MB, under KV's 25 MiB). A rotation's overlap is at most 7 days, and a grant's key lasts the grant (both far under 2038). | control `keys.test.ts`: "an expiry beyond 3650 days is refused…" (2099 and 3651 days give 422; 3649 days publishes; a pre-cap key with a 2099 expiry, set by SQL, disables and enables with `kv: "published"` and works at edge); **"W2: a write KV refuses outright is set aside…"** (your W2 with real workerd KV: a refused key record and a refused setting at the head of the outbox; deleting "leaked" answers `kv: "published"`, its record is gone and edge answers 401; the refused key's record is removed and it gets 401 too; the outbox is empty; two `kv.refused` entries; a key made afterwards works); "a write KV refuses in the call itself…" (`kv: "refused"`; a 503, a 429 and "Network connection lost." stay queued as "pending" and publish on the alarm; a delete that throws is retried, never set aside). Control mutants: 8 of 9 killed; the ninth ("a refused delete set aside") makes the drain loop for ever on the same row, so the run hangs (no result in 600 s, then in 120 s; the file takes 3 s otherwise): detected, not a clean kill. The "TypeError not counted" mutant is killed by W2, which shows that workerd's refusal is a TypeError. Not run on Cloudflare: which errors production KV raises for a refused write is training knowledge; one that does not match is retried as before. |
| **N3-2** (a tenant on the floor is not told; E2b allowed there) | **Fixed in the app; the hour floor kept, recorded in D84.** When no enabled admin key without an expiry exists (excluding keys whose secret this page knows it never received), Settings shows a note above the list, and the text form says it too: "Every admin key of this tenant expires. Once the only admin key, “owner”, expires (…), nobody will be able to manage it. Make an admin key with no expiry now; the tenant then keeps one." With several admin keys, it names the one that lasts longest. *The floor:* kept as it is. Only pre-D84 tenants can be on it. Guarding the latest-expiring admin key (your alternative) would change control for exactly the tenants that cannot be counted without reading production, and it still ends at that key's expiry. The one action that fixes the state for good is what the note asks for. D84 records this and what would change it (a production tenant found on the floor that does not act). | `model.test.ts` ("a tenant with no admin key without an expiry is warned…"); e2e `floor` (the mock's new `expire=` hook makes the owner key expire in 30 days: the note, the owner key still guarded by the hour rule, the text form, axe); app mutants `floor-silent`, `floor-counts-disabled` |
| **N3-3** (bootstrap trusts the path after the open; R4, R3b) | **Fixed.** After writing a key through the open file, `deliver` checks that the path still names that file (`namesFd`: `lstat(path)` against `fstat(fd)`, by inode and device). If it does not, the key is printed, with a log line: "<path> was moved, removed or replaced while bootstrap ran, so the first key is printed below instead." The owner key is then printed too, and not renamed over whatever is at the path now. | `bootstrap.test.mjs`: "N3-3 (R4)" (moved: both keys printed in order, no log names the path as holding a key, nothing made at the old path); "N3-3 (R3b)" (unlinked and recreated by someone else: both printed, that file left as it was). Deploy mutants "a key said to be in a path that no longer names its file", "namesFd compares nothing". |
| **N3-4** (two `keyfile.mjs` lines untested) | **Fixed: tests for both.** `writeKeyFd` takes the write function as a parameter (default `fs.writeSync`). A test makes it write five bytes and then fail with `ENOSPC`, and asserts that the file, which held an earlier key, is empty. `closeKeyFd` now uses `namesFd`. A test asserts that an empty file is removed while its path names it, that a file someone else put at the path is left (and so is the moved one), and that a removed path is no error. | `bootstrap.test.mjs`: the two "N3-4" tests. Your two survivors, re-applied as deploy mutants "partial key left after a failed write (N3-4)" and "empty-file removal ignores the inode check (N3-4)": both killed. |

**Suites (round 4, measured here):**
- control `vitest` 233 of 233 (3 new), `tsc` clean;
- deploy gateway `vitest` 374 of 374, `node --test test/*.test.mjs` 235 of 235 (4 new), `tsc` clean;
- app unit 270 of 270, `tsc` clean, `check.mjs` 759 of 759 with 0 literals, build passes;
- app e2e `keys.cjs` 123 of 123 (`floor` new; R3-B1's focus checks in `create`).
- Not rerun: the app's other e2e suites and `contract.cjs` (nothing they cover changed).

**Mutants:** control D88 8 of 9 killed and 1 hang (above); deploy bootstrap 36 of 36 (4 new, 2 restated); app 6 of 6 (4 new, 2 beside the changes). The suites and every mutant run were each under the machine lock, with a fresh module cache per vitest run, on copies outside the tree.

**Not done:** anything on Cloudflare, so whether production KV refuses the same expirations, and with which error, is still inferred (D88 "What remains"). The `04-last-admin-*` images still show "once they had".
