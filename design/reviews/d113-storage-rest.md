# Review: storage when something goes wrong (D113, points 9 and 11 to 15)

Base `f07439bb` (also `origin/main` today), head `31062866`. Reviewed 2027-01-01 on a copy; no Cloudflare. What became of each finding stands under it (**Repaired**), written by the
author of the change, with the commit and the test. All on the same day.

## Verdict: approve with changes

No blocker. One major (M-1: what "cannot be read" means), to fix before merging. The minors are small; m-1 to m-4 are worth doing now.
Upgrade and rollback against main's own code held, and no healthy batch was lost in any interleaving I tried; M-1 is the one way I found to lose one.

## Findings

### M-1 (major): an engine that fails makes healthy batches "unreadable", and `setAside` then replaces them

`readable` takes **any** exception for "this batch cannot be read". The engine's binding itself tells the two apart: it throws `EngineError` for
what the engine refuses, and everything else means the instance is broken and is thrown away.

- **Reproduced** with an engine whose `encodeSegment` throws `RangeError`; the failure is injected:
  1. It fails throughout, two healthy batches: the flush answers `unreadable_segment`, `unreadable: [1,2]`. Before, this was an exception that was retried. The line now names healthy batches to the person who is to set them aside.
  2. It fails **once**: `setAside` on a healthy batch answers `ok`, the shard holds the empty batch, and 0 of 3 acknowledged rows are read.
- **Should**: "It refuses a batch that the engine reads" (D113 point 14); `{ status: 'readable' }`: "nothing was changed".
- **Cause**: `flush/src/aside.ts:19-24` (bare `catch`); used at `:57` and at `flush/src/flush.ts:319`.
- **Reach**: no route calls `setAside` yet, and the bytes stay in R2, though nothing puts them back. The wrong `unreadable` list is live with the merge.
- **Fix**: only `EngineError` means unreadable; let anything else through (the flush is then `exception`, as before, and `setAside` rejects with nothing changed). That loses nothing in what I measured: of 12,000
  randomly damaged batches (4,000 a signal) the engine refused 10,110 with `EngineError`, read 1,890, and never threw anything else. Test both cases above.

**Repaired** in `54e53ea0`: `readable` lets everything but an `EngineError` through, and so the flush is `exception` and retried, and `setAside` rejects.
Test: `flush/test/aside.test.ts`, "an engine that fails has said nothing of a batch", with an engine that fails once and one that fails throughout; it
also does not count as having read a damaged one. Two mutants.

### m-1 (minor): a removal that main left waiting in a quiet table still waits for good

Main clears the `expire:<table>` deadline when a table has two snapshots. Nothing in the new release sets it again until that table's next commit.
- **Reproduced**: two commits, the `expire:` rows deleted (the state main leaves), eviction, then the clock moved two days and the alarm run, eight times: still 2 snapshots, no deadline.
- **Should**: D113 point 13 and the note "Repaired" on STO-F1, "in a quiet table too". It holds for commits made by the new release, so a retention shortened after the merge is not affected.
- **Cause**: `publisher/src/publisher.ts:810-815` is the only place that sets the deadline, and migration 8 (`publisher/src/schema.ts:160`) does not.
- **Fix**: let migration 8 make `expire:<table>` due for each table that has a version. `expire` already corrects the deadline when there is nothing to drop.

**Repaired** in `0c8eab62`, as proposed; the publisher also sets its alarm when it opens storage that migration 8 was applied to, since a quiet one has none.
Tests: `publisher/test/compat.test.ts`, "what release 7 left in a quiet cell" (storage at version 7, no deadline, no alarm, and evictions) and "migration 8 makes the expiry of
each committed table due". Left open and said in D113: a cell that is rolled back and brought forward again is past the migration.

### m-2 (minor): after the first line, nothing in the log says whose retention record cannot be read

- **Reproduced**: three more maintenance runs and crons. The cron's line has `"retentionUnreadable":1`, the tenant's own line says `"outcome":"done"` at level `log`, and no line joins the two. The cron's
  exception says "1 problem(s), as the log says", which the log does not. Main named the tenant in both, every hour.
  A tenant whose marker already has `retention` when the release arrives gets no `starts` line at all. With 1 invocation in 100 kept, the one line is mostly lost. The same goes for `unreadable` markers (`unsupported`).
- **Cause**: `stack/src/index.ts:167-170, 183`; `counts` in `stack/src/maintain.ts` leaves out `expired.refused`.
- **Fix**: put the tenants (the first ten, say) in the cron's line; they are names viz gives. Say in the `maintenance` line that retention was refused.

**Repaired** in `8da01dc1`: the cron's line has `retentionOf` and `markersOf`, the first ten of each, and the `maintenance` line has `retention: "unreadable"` at level
`error`. Tests: `stack/test/say.test.ts`, "whatever fails" and "the cron names whose retention record and whose marker cannot be read".

### m-3 (minor): `retention.unreadable` says `over` while the record is still unreadable

- **Reproduced**: a run with an unreadable record, then one that names a revision and gives up (`retentionGiveUp`), then an ordinary one: `starts`, `over` (with all five tables in `kept`), `starts`.
- **Cause**: `expireTenant` returns `stale` without `refused` (`janitor/src/janitor.ts:242-245`), so the marker loses `retention`, and `mergeAndMark` takes that for the end.
- **Fix**: a run with `staleRetention` keeps the marker's `retention` and says nothing.

**Repaired** in `8da01dc1`, as proposed. Test: `stack/test/say.test.ts`, "whatever fails", a run that names a revision and gives up between two others.

### m-4 (minor): `setAside` declares rows lost that are in files

- **Reproduced**: a segment admitted by the ledger and not logged yet (`awaitingLog`), then its batch damaged: `setAside` answers `ok`, and the line says 3 rows are lost. All 3 are read from files afterwards. Nothing is lost; the statement is false, and it is the only record of the loss.
- **Should**: "It refuses ... one whose rows are in files" (D113 point 14).
- **Cause**: the shard knows only `recordedThrough` (`shard/src/shard.ts:1734, 1752`), and `setAside` does not ask the ledger.
- **Fix**: compare with the ledger's committed watermark of that incarnation first, or say in the contract that the ledger may have the rows.

**Repaired** in `54e53ea0`: `setAside` asks the ledger for its committed watermark before it writes anything, and answers `not_held`. If the ledger does not answer it
rejects, and nothing was changed; if the ledger is at a later incarnation of the stream it answers `incarnation_mismatch`. `contracts/BATCH.md` says so. Test: `flush/test/aside.test.ts`,
"what the ledger has is not lost". Left open and said in `flush/README.md`: a batch that goes bad within the run that has just read it.

### m-5 (minor): not every line of viz-ingest goes through `say`

`stack/README.md`, "What it logs": "viz-ingest and viz-publisher print one JSON object a line ... Every line goes through `say`". `edge/src/index.ts:343` runs in viz-ingest and prints `e.stack`, text included, for
each request that fails unforeseen: no JSON, no bound, no rule about what it quotes. It is main's line, unchanged. By reading; I did not look for a request that gets a tenant's words into it. Fix: `say('edge.failed', fault(e))`, or say in the README that edge is left out.

**Repaired** in `fd6375c4`: the line is `edge.failed`, with `fault` and no text. Test: `edge/test/failures.test.ts`, "the key-value store does not answer".

### m-6 (minor): promises that no test holds

These mutants survived the whole suite of the component named (see below): a unit without files always says `empty` (a7), no encoder counts as unreadable (a6), the checks after the awaited digest (a1, a2, a3),
the segment's own bytes and rows (a5), a malformed **checkpoint** reported in the parser's words (c1), a dead letter's tenant that is no tenant id (c3), a field name from `Object.prototype` (b1). The two that matter: **a7**, since with it an
engine that returns no files for real rows would have them admitted as nothing and given up; and **c1**, since the parser's words can quote a tenant's label.

**Repaired** in `54e53ea0`, `0c8eab62` and `8da01dc1`: each of the nine has a test and a mutant in its component's harness. a1, a2, a3: "the shard looks again once it has the digest"; a5: "stops its stream
until it is set aside"; a6: "an engine that fails"; a7: "an engine that makes no file of a batch with rows" (all `flush/test/aside.test.ts`). b1: `stack/test/flushopts.test.ts`. c1:
`publisher/test/said.test.ts`, "a checkpoint that is broken off". c3: `stack/test/say.test.ts`, a message whose tenant is no tenant id.

### Nits

- n-1: one error can leave numbers a tenant sent: `fault` takes any 4 to 6 digits in brackets at the end of any exception's text for R2's code (`contracts/say.ts:62`): `... is not valid (48213)` gives `"code":48213`. Take it only from texts of R2's form.
- n-2: `deploy/lib/r2-batch.mjs`: an `<Error>` without a `<Key>` becomes the key `''`, and a single `DELETE .../objects/` is sent for it. Fail the call instead.
- n-3: the same file decodes entities twice: a key that holds `&lt;` literally, answered as `a&#38;lt;b`, is retried as `a<b`. No key of viz looks like that.
- n-4: when a batch was deleted but its answer was lost, its keys are deleted again one by one; if Cloudflare answers 404 for a missing object (suspicion, not checked), `destroy` stops with an error. Running it again goes on. Accept 404 there.
- n-5: a ledger setting that is refused stops every tenant's ledger, and viz-ingest's `/healthz` does not name it, as viz-publisher's now does for its prefix. By reading (`stack/src/index.ts:176`).

**Repaired** in `5b018283` and `8da01dc1`, n-1 in `5cc3bde0`. n-1: only texts of R2's own form, a method and a colon first (`stack/test/say.test.ts`). n-2, n-3 and n-4, as
proposed (`deploy/test/r2-batch.test.mjs`). n-5: `/healthz` names every setting that stops the ledgers, the flushes or maintenance (`stack/test/flushopts.test.ts`).

## The ten questions: what held

1. **Setting aside.** Three calls at once: one `ok`, two `changed`, one line, one object. Another tenant or another shard: `incarnation_mismatch`. After an eviction and after the flush: `already`. Two flushes beside a `setAside`: all rows but those set aside, and the shard's counts equal
   those after a restart. Every batch of a metrics stream set aside, in two segments: flushed, and the stream goes on. viz-query's engine reads the empty batches of logs and spans as nothing (log query, log labels, trace search). The bytes are in R2 before the shard changes. The key is under the tenant's id. Nobody can call it from
   outside: it is an export, with no route and no RPC of a Worker. Tenant deletion is not built, so nothing deletes the object with the tenant; whoever builds it has to know this prefix.
2. **Two releases.** Main's flush against the new shard and ledger: `invalid_unit`, retried, and the new flush finishes. Main's ledger on storage at version 4: same plan, registers and drains, and the new one goes on after it. Main's ledger rebuilds from a log with an `empty` unit and `lost`. The publisher publishes past an `empty` unit; main's checks
   of a change are the same code. No rollback floor is needed: what an older release does not take is stuck, not lost.
3. **Settings.** Production's are `LEDGER_STATE_MAX_BYTES` `"16777216"` and the two generated prefixes; all are accepted. The ledger stores no limit of its own, so one tenant cannot be stopped by an old value. The publisher does not check what `configure` stored earlier, and ignores a stored `minSnapshots`.
4. **Lines.** I read every `PlainError`, `LogFault` and `text`: keys, versions, counts. Repeats are bounded by the retry (one a minute), also where two texts alternate. Rows of `trouble`: a few a ledger, one a tenant and job in the publisher.
5. **Snapshots.** The newest, and each for the window after it was replaced; times grow even if the clock goes back (`max(now, last + 1)`, by reading). One expiry, then no deadline: it ends.
6. **Lost streams.** A retried registration says nothing, a lower incarnation is refused and says nothing, each replaced one has one line and one `lost`.
7. **Cost** (by reading, not measured). A healthy tenant: one or two indexed reads of `trouble` for a unit, a drain or a publish, no more rows written, no KV, one line a run and one a merge; at most one more metadata commit for a table after its last one.
8. **Deleting a stage.** Only buckets whose names are the stage's; `destroy` needs `--stage`. Half refused, cut off, `&`, `<`, control characters: handled. Neither the token nor the secret made of it is in a message or on a command line.
10. **Words.** Clear, and honest about what is not done, but for m-1, m-2 and m-5.

## Mutants (question 9)

On a copy. First unmutated: flush 95 of 95, publisher 157 of 157, and the named files of ledger (38) and stack (12) passed. 19 mutants: 9 killed, 10 survived. "Whole" means the whole suite of that component was run.

| Mutant | Result |
|---|---|
| a1 shard: incarnation not looked at again after the digest | survived, flush whole (the comparison of the payload covers most of it) |
| a2 shard: recorded-through not looked at again after the digest | survived, flush whole |
| a3 shard: the payload replaced need not be the one hashed | survived, flush whole |
| a4 shard: the object's total keeps the bytes | killed, `aside.test.ts` |
| a5 shard: the segment keeps its bytes and rows | survived, flush whole |
| a6 aside: no encoder counts as unreadable | survived, flush whole |
| a7 flush: no files always means `empty` | survived, flush whole |
| b1 settings: `in` instead of `Object.hasOwn` | survived, publisher whole and two files of stack |
| b2 publisher's health without `checkSettings` | killed, `smoke.test.ts` |
| b3 `FLUSH.pipeline` up to 5 | killed, `flushopts.test.ts` |
| c1 publisher: a malformed checkpoint in the parser's words | survived, publisher whole |
| c2 ledger: full is over at 100 % | killed, `said.test.ts` |
| c3 dead letter: the tenant is not checked | survived, flush whole and two files of stack |
| c4 flush line prints `why` | killed, `flushopts` and `say` |
| d1 two snapshots set no deadline | killed, `publisher.test.ts` |
| d2 the deadline of the oldest snapshot | killed, `said` and `triggers` |
| d3 `>=` at the deadline | survived three files of publisher; differs only in the very millisecond |
| e1 a new incarnation inherits `through` | killed, `said.test.ts` |
| e2 a replay does not restore `through` | killed, `said.test.ts` |

## Not checked

- Anything on Cloudflare: R2's `DeleteObjects` with an API token, the 404 of n-4.
- DuckDB, PyIceberg and Spark on an old snapshot; the claim that files of ordinary labels are byte-identical to main's (no Rust build; I only read the change); the Loki label bytes beyond reading.
- Main's publisher, query and janitor were compared by reading, not run. Whole suites of ledger, stack, shard, compact, janitor, query and edge were not run.
- Whether the runtime itself logs the text of an exception that leaves a Durable Object or a Worker.

