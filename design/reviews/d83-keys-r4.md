# Review, round 4: D88 and the fixes after `reviews/d83-keys-r3.md`

Reviewer: the author of rounds 1 to 3. I did not build D88 or the fixes. This round re-checks N3-1 to
N3-4 and attacks D88. It is not a fresh review of the whole change.

**What I read.** Branch `claude/cloudflare-observability-platform-ibaqya-keys` at **`6feb769`**:
- contract: `09eecc0`;
- control: `bfbbb8a`;
- bootstrap: `8cc652c`;
- the app: `a23ac7b`;
- the design text: `0948626` (D88, and D84's floor);
- the author's dispositions at the end of `d83-keys-r3.md`.

**Rules kept.**
- Read-only on the shared tree, except for this file.
- Every run was in a scratch copy: `rv-d83/tree4`, or `mut4` and `mut5` for mutants. Each was a
  `git archive 6feb769`, with `node_modules` linked from the main checkout and identical lockfiles.
- Every vitest run had a fresh module cache (`vcache-r4*`).
- The Cloudflare credentials were removed and there was no Cloudflare call.
- At most 2 workers, under the machine lock.
- No server was left running.

Date: 2026-12-05.

## What was run (measured here, local workerd)

| Run | Result |
|---|---|
| control `test/keys.test.ts`, `test/openapi.test.ts` | **19 of 19** |
| deploy `node --test` owner, bootstrap and the reviewer's `zz-rv3.test.mjs` | **39 of 39** |
| app `src/keys/model.test.ts`, `src/api/keys.test.ts` | **18 of 18** |
| the reviewer's `gateway/test/rv-r4.test.ts` (W2 rerun; M1, M2, R1, L1) against control's real Tenant, with the Tenant's `kv` swapped for one that fails once | outcomes below |
| the reviewer's `control/test/zz-hang.test.ts`, on the original code and on the hanging mutant | passes in 3 s on the code. On the mutant it **fails cleanly** with `TestTimeoutError` at 5 s; the whole run ends in 8 s. |
| 27 reviewer mutants of `owner.mjs`, `bootstrap.mjs`, `keyfile.mjs` (round 3's 25 rewritten for the new `closeKeyFd`, plus 2 new) | **26 killed**, 1 equivalent (`fchmod`). Round 3's two survivors (N3-4) are now killed. |

## Round-3 findings: state

| Finding | State | Why |
|---|---|---|
| **N3-1** (a far expiry blocks KV publishing) | **Fixed** | W2 rerun: `2099` and 3651 days get `422`. A pre-cap key with a 2099 expiry (set with SQL) disables and enables with `kv: "published"`. Its KV `expiration` is `2147483647` (clamped). A later delete is `published`, the leaked key's record is gone, and the outbox is empty. |
| N3-2 (a floor tenant is not told) | Fixed; agree with keeping the floor | `noStandingAdminWords` names the last admin key to expire and when. |
| N3-3 (path trusted after the open) | Fixed | R4 rerun: "…was moved, removed or replaced while bootstrap ran, so the first key is printed below instead". The log no longer names the path. R3b: both keys are printed, and the other process's file is left alone. Mutants "path not checked after the write" and "namesFd always true" are killed. |
| N3-4 (two `keyfile.mjs` lines untested) | Fixed | Both mutants are killed by the new N3-4 tests. |

## D88, attacked

| Question | Answer | Evidence |
|---|---|---|
| Can a refusal be misread as transient, so the queue blocks again? | Not for any refusal known today. After the cap and the clamp, no write control makes reaches a known KV limit: key ≤ 512 bytes, value small, `expiration` ≤ 2^31−1. An unknown refusal is retried, as before D88, and D88 says so. | W2 rerun; D88 "Other fields checked" agrees with the code |
| Can a transient failure be misread as a refusal, dropping a needed write? | **Only if it arrives as a `TypeError`, a `RangeError`, or with a message containing 400, 413 or 414 as a separate word.** Local workerd raises KV I/O failures as `Error: KV <method> failed: <status> …` and its I/O-context failures as `Error`. Its KV `TypeError`s are argument checks (strings in the workerd binary), so the classification is plausible here. Production's binding is not measured. If a transient failure does arrive as a `TypeError`, the result is severe: **N4-1**. | M1, M2 |
| Can a set-aside drop a revocation, or leave a key working? | A key record that is set aside becomes a delete (fail closed), and a delete is never set aside. L1: when the put **and** the delete are refused, the drain stops with `pending`, writes one audit row, and the delete lands on the alarm. But the tenant's revocation **generation** record (`revocation:<tenant>`) is a put, and it *is* set aside (R1). Nothing reads it today (grep), so this is wording only: N4-3. | L1, R1 |
| Is the clamp safe? | Yes, it fails closed: the record ends at 2038-01-19, earlier than the key. But the cap is relative to now. From **2028-01-22** a 3650-day expiry passes 2^31 s, so the API will accept expiries that KV cannot hold. Such a key silently stops working, on the data path and in control's own API (both authenticate through KV), while its row still shows it valid: N4-2. | arithmetic; `create` and `publishKey` |
| Does the hanging mutant count as detected? | **Not as it stands.** See "The hanging mutant". | `zz-hang.test.ts` |

## New findings

Counts: **0 blockers, 0 majors, 2 minors, 1 nit.**

### N4-1 (minor): if a transient KV failure arrives as a `TypeError`, the only admin key's new secret is never published, nothing republishes it, and the tenant is locked out when the overlap ends — **reproduced with an injected fault (M1)**

- **What happens (M1).** A `TypeError('Network connection lost.')` is injected once, on the put of the
  owner key's new-secret record, during a rotation with a 3600 s overlap.
  - The rotation answers `kv: "refused"`.
  - The audit log records "record removed instead".
  - KV is restored and the alarm runs. The new secret still gets `401` and the old one `200`.
  - At the end of the overlap: old `401`, new `401`, bootstrap `409`. No admin, no way back.
- **The same fault as an `Error`** (M2) is retried and lands: `pending`, then `200`.
- **Nothing republishes a set-aside key record.** The alarm only drains, and the record comes back
  only if that key is published again.
- **The app reads neither `kv` value.** After such a rotation, N-6's retry would tell the person to
  "wait a minute", which never helps.
- **Why minor, not major.** The trigger needs a transient fault raised as a `TypeError`. Local
  workerd's strings argue against that, but production is unmeasured. D88's "What remains" names the
  classification as training knowledge, not the consequence.
- **Smallest fix.**
  1. Check KV's limits before the put (`expiration` within [now+60 s, 2^31−1], key ≤ 512 bytes,
     value ≤ 25 MiB). Set aside only what fails that check, and retry anything KV throws. Today the
     check would never fail, so the set-aside path becomes deterministic and testable rather than a
     guess at error classes.
  2. In the app, treat `kv: "refused"` on a rotate or create as "the new secret will not work: rotate
     again", not as a delay.

### N4-2 (minor): the 3650-day cap stops fitting KV's limit on 2028-01-22, after which accepted expiries are clamped silently

- **The facts.**
  - The code comment says 3650 days "keeps well inside that for the life of this code", and D88's
    cap reasoning rests on it.
  - 2^31 s minus 3650 days is 2028-01-22T03:14:07Z.
  - From then on, `create` accepts expiries past 2038-01-19. `publishKey` clamps them, and the key
    stops authenticating in 2038 while the API lists it as valid.
- **Smallest fix.** Cap at `min(now + 3650 d, 2^31 s − 7 d)`, so a rotation's overlap still fits, and
  say why in the 422. Alternatively, correct the comment and D88 to name the date.

### Nits

- **N4-3.** D88 says "A delete is never set aside, whatever it throws: a revocation must land", and
  the comment in `drainOnce` says "revocations among them". The record named `revocation:<tenant>` is
  a put, and a refused one is removed (R1: KV keeps generation 1 after a disable that bumped it to 2).
  Nothing reads it today. Either say "a key's deletion" or never set aside `revocation:` rows.

## The hanging mutant

The mutant "a refused delete set aside" (drop `row.value === null ||`) turns a delete that keeps
throwing into an endless drain: the key row is rewritten as the same delete, and each pass writes
another `kv.refused` audit row.

The author's test hangs rather than fails because its fake KV returns an already-rejected promise. The
loop then never leaves the microtask queue, and vitest's timers cannot fire. A real binding answers
after I/O. In production the same bug would be an endless loop of KV deletes and audit rows, ended only
when the runtime kills the object. That is a real hazard, so this mutant must be caught by a failing
test, not by an operator noticing a stuck run.

- **Measured.** My `zz-hang.test.ts` rejects after a 1 ms timer, as a binding would, under
  `{ timeout: 5000 }`. It passes on the code in 3 s. On the mutant it fails with `TestTimeoutError` at
  5 s, and the run ends in 8 s.
- **Judgement: not detected as recorded.** "No result within 600 s, then 120 s", ended by hand, is not
  a kill. AGENTS.md says a run with no result is never treated as a result.
- **Disposition.** Add that test, or one like it, to `control/test/keys.test.ts`. Better still, bound
  the drain itself so that no edit can loop it: for example, set a row aside at most once per drain,
  and return `false` when a set-aside row fails again. Then record the mutant as killed. Separately,
  the mutation harness should treat a per-mutant timeout as "killed (timeout)" and say so, as
  mutation tools do.

## Not checked

- The author's control, deploy and app mutants, the full suites and the e2e: not rerun.
- The app's floor warning in a browser.
- Anything on Cloudflare: which error class production KV raises on a transient failure (N4-1), and
  whether production refuses the same expirations.

## Verdict

**Approve with changes.**
- N3-1 is fixed. The cap and the clamp close the known way in, and setting aside keeps one bad row
  from stopping revocations.
- N3-2 to N3-4 are fixed, and each is now killed by a test.
- No blocker or major is open.
- Before merge:
  - add a bounded test for the hanging mutant;
  - make N4-1's classification a limit check before the put, and have the app honour `kv: "refused"`;
  - fix N4-2's cap or its text.

  All are small.

## Reproduction index

Scratch: `/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/rv-d83/`.

| Id | Where | Result here |
|---|---|---|
| W2 rerun | `tree4/deploy/gateway/test/rv-r4.test.ts` | `422`, `422`; pre-cap key `published` and `published`, KV expiration `2147483647`; delete `published`, record gone, outbox 0 |
| M1 | same | `TypeError` on the new secret's put: `refused`, new `401`, old `200`; after the overlap `401`, `401`, bootstrap `409` |
| M2 | same | the same fault as an `Error`: `pending`, then `200` |
| R1 | same | refused `revocation:` put: "set aside", outbox 0, KV still at generation 1 |
| L1 | same | put and delete both refused: `refused`, 1 audit row, no loop; the delete lands on the alarm |
| hang | `mut4/control/test/zz-hang.test.ts` (copy in `zz-hang.test.ts`) | code: pass, 3 s. Mutant: `TestTimeoutError`, 5 s. |
| R3b, R4 | `tree4/deploy/test/zz-rv3.test.mjs` | both keys printed; the log never names a path that moved |
| mutants | `owner-mutants4.mjs`, `owner-mutants4b.mjs` on `mut5/` | 26 killed, 1 equivalent |

## Summary row for design/REVIEW.md

| `reviews/d83-keys-r4.md` | Re-check of N3-1 to N3-4 and an attack on D88 (`6feb769`) | N3-1 fixed (`expiresAt` capped at 3650 days, so 2099 gets 422; a pre-cap key is clamped to KV's 2^31−1 and publishes; a later delete reaches KV; W2 rerun); N3-2 to N3-4 fixed, with round 3's two surviving mutants now killed. D88 attacked: no known refusal can block the queue again; a set-aside never leaves a key record live (L1). New: 0 blockers, 0 majors, 2 minors (N4-1: if a transient KV failure arrives as a TypeError, the only admin key's new secret is set aside, never republished, and the tenant locks out when the overlap ends; reproduced with an injected fault; fix: check KV's limits before the put and retry anything KV throws, and have the app honour `kv: "refused"`. N4-2: the 3650-day cap passes 2^31 s from 2028-01-22, after which expiries are clamped silently), 1 nit (the `revocation:` record is a put and can be set aside, contrary to D88's wording; nothing reads it). The hanging mutant is not a kill as recorded; a test whose fake KV rejects after a timer, with a 5 s timeout, fails it cleanly in 5 s. control 19/19, deploy 39/39, app 18/18; reviewer mutants 26 killed, 1 equivalent. Approve with changes | |
