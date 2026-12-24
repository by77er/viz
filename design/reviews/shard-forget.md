# Review of the forget branch: which rows kept for retries are read, when their alarm comes, where a discard starts

Reviewer: rev-reg, who did not write it. Pull request #36, reviewed on 2026-12-24 at `44df2dda` and `2af0a74b`, on `main` at `c98a86f1`. Line numbers are those of
`2af0a74b`. Everything was run on this machine, in copies outside git; nothing was measured on Cloudflare.

**What became of the findings:** all four are repaired in `6baeb4b6`, which is part of #36. Its author's side ran the reviewer's two harnesses on it again: the simulation
passes 26 of 26, and the alarms over 30 minutes are 88 for 10 tenants and 388 for 60, the third column of F-1's table. F-2's two mutants are killed by tests of the shard's own.

## Verdict: approve

I found no way in which a row that must be kept is forgotten, in which one is never forgotten, or in which the alarm is late, missing or
in a loop. The rows are the right ones, and the change holds alone on `main`, with the release before on either side, and with the registration
branch merged. It can go to `main` first and alone.
Two minors, both small: the alarm count can fall by another factor of three to five with one changed line, and two mutants that break the change
pass its tests. Two nits.

## Findings

### Minor

**F-1. A shard still runs one alarm per tenant and minute; it could run about one per minute for all of them.**
*Reproduce.* Tenants that each send every 15 s, flushes recorded at once, 30 minutes counted after 30 of warming up, a clock of the test's own:

| Tenants in the shard | the release before | this change | a tenant's due rows go whenever the alarm runs |
|---|---|---|---|
| 10 | 1,201 alarms, 5.3 s in the handler | 301, 1.4 s | **88, 0.3 s** |
| 60 | 7,201, 51.5 s | 1,801, 14.0 s | **388, 2.8 s** |

An alarm walks all streams of the shard, so the time in it grows faster than the number of tenants. At the end the oldest row without a payload was
15.0 minutes old in all six runs. I did not run the simulation below on the third column's code; do that with the change.
*Cause:* the alarm for one tenant's group finds other tenants' rows that are due and leaves them, because it asks `forgetAt(oldest) <= now`
(`shard/src/shard.ts:2129`), the same time the alarm is set for (`:2039`).
*Fix (measured above):* keep `forgetAt` where the alarm is set, and in the alarm drop what is due: `oldest + this.cfg.fingerprintTtlMs <= now`. The
groups of all tenants then fall together. This is the change that `scripts/mutants.mjs` lists as the mutant "a row goes as soon as it is due (an
alarm a request)": it does not cost an alarm a request, because the alarm is still set for the group. The test "leaves a row that is due until its
group is…" would have to say it differently: no alarm is set before the group is due.

**F-2. Two mutants that break what the change is for pass every test of the shard's that touches it** (forget, rate, shard, reclaim, review,
trigger, groupcommit, reserve, bounds). My simulation catches both.

| Mutant | What it does |
|---|---|
| `forget` looks through `s.recordedThrough` instead of `s.discardedThrough` | a batch whose flush took longer than 15 minutes goes, payload and all, in the 30 s in which a query may still read it; `bufferedBytes` keeps counting it (run), and a tail read below it says nothing of the gap (by reading) |
| `discardThrough` sets `fingerprintsFrom` to the newest discard's time instead of keeping the older one (`Math.min` dropped) | every discard moves the deadline on: the rows of a tenant that fills a segment every few minutes are not forgotten until an eviction or a pause |

*Fix:* two tests. A batch stored long ago, sealed and recorded now: after an alarm its row and payload are there. And two discards five minutes
apart, then the alarm: the rows of the first go when they are due.

### Nits

- **F-3. A discard that fails half-way no longer heals.** `discardThrough` writes the mark, then clears the payloads (`:2063`, `:2064`). They are two
  statements of an alarm, not of a `transactionSync`, so when the second throws (storage full, out of memory) the first stays. Before, the next discard cleared
  everything through its mark. Now it starts above the leftover: the payload stays until its row is forgotten, and then its bytes stay
  counted in `bufferedBytes` until the instance goes (run: 1,000 bytes counted, none held; the release before: 0 and 0). Rare, and bounded by
  an eviction. The comment at `:2053` says "in the same transaction", and the new code relies on it, so make it true:
  `this.ctx.storage.transactionSync(() => { … })` around the three writes, the fields in memory after it.
- **F-4. Text.** The comment on `rateWindowMs` (`:131`) still says that the alarm keeps a row 15 minutes "after their payload is given up"; the README, BATCH.md
  and D85 now say, rightly, at least 15 minutes after it came.

## What I tried that held

**Random operations** (24 runs of 260 steps on this branch alone, and 24 on it merged with the registration branch; three tenants in one object, a clock of
the test's own): appends with and without a rate, repeats,
flushes, evictions, epochs, a TTL changed between 1, 5 and 15 minutes while rows wait, clock steps back of up to 6 minutes, small buffers that make
appends discard, and in every third run the release before and this one taking turns on the same storage. In every run:
- no row went before its `at` + TTL, and a repeat of a row still kept was answered `duplicate` with its own number;
- after each alarm the first row kept was not overdue;
- the bytes counted were the bytes held, and a row had no payload exactly when it was at or below `discardedThrough`;
- rows to forget always had an alarm, and no alarm set itself again and again;
- when the senders stopped, every row was forgotten and the object slept.

The points you asked for, one by one:
- *`discardedThrough` after an eviction, a rebuild, an epoch change:* it is in the `stream` row since the first schema, and the epoch does not enter. The deadline is
  recomputed from the rows (`MIN(at)` without a payload), so after a step back of the clock it can only be earlier than needed: one alarm more.
- *Several tenants with different settings:* the TTL belongs to the shard; only the rate differs by tenant, and the rate's level is rebuilt
  from rows that are kept as long as before or longer.
- *A TTL that is changed:* it holds from the next `arm()`, that is the next write, discard or alarm. A shorter one is not looked at before that, as before.
- *The alarm:* `forget` leaves a first row that is not due, so the next deadline is always more than a group away. It cannot loop.
- *A clock that goes back:* rows are kept longer, by the step, as the README says. After a step forward, rows go early by the step, as before.
- *The release before, and a rollback:* no format changes. Rows this release leaves are due at once for the older one, which drops them; it was
  also part of the simulation.
- *Together with the registration branch:* `git merge-tree` is clean with its newest commit (`72eac9c2`), and the merged shard contains this change
  unchanged. Both add their deadline to `arm()` and their step to the alarm, and neither reads the other's. On the merged tree the forget, rate,
  registration, compat and reclaim tests pass (89; run with `bf8a3faa`, whose source differs from `72eac9c2` in a comment; I skipped two of that
  commit's own tests, which failed for a reason of their own and are repaired since), and so do 24 runs of the simulation.

## My mutants (after a green unmutated run in the same copy)

| | Mutant | |
|---|---|---|
| FM1 | forgets through the recorded mark | **survives the author's tests** (F-2); killed by the simulation |
| FM2 | the deadline follows the newest discard | **survives the author's tests** (F-2); killed by the simulation |
| FM3 | after an eviction the deadline is the newest row's | killed, forget.test.ts |
| FM4 | when every row is due, none goes | killed, forget.test.ts |
| FM5 | no alarm for rows to forget | killed, forget.test.ts |
| FM6 | a discard leaves its first batch's payload | killed, forget.test.ts |
| FM7 | a row goes a group early | killed, forget.test.ts |

## Not checked

- Cloudflare: what an alarm and these statements cost there.
- The shard's tests that neither this change nor my mutants touch (pool, series, signals, tail, two of the bounds files) were not run by me; the
  author reports the whole suite green. The author's nine mutants were read, not run again. "Reads the same number of rows with 50 and 3,000 kept" is the
  author's test, which I ran and did not extend.
- That the alarm is never later than the first deadline. The simulation asks only that there is an alarm, and that no row is overdue after one. (A
  stronger check, tried in the last hour on the *registration* branch only, was itself wrong and stopped; it says nothing for or against this one.)
