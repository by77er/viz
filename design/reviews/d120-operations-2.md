# Deploying and operating viz, D120: second look (56a6fe8d; the first was of 749f3cbf)

1 January 2027, the same independent reviewer, on copies. Nothing ran on Cloudflare; the stage was judged by its logs.
[run] = seen here by running it, [read] = from source or logs.

**Verdict: approve with changes.** OPS-1 to OPS-10 are repaired as their dispositions say. The merge undid nothing. One new major, OPS2-1, comes from the repair of
OPS-2; like OPS2-2 it needs a `SMOKE_KEY`, so neither endangers a deploy without one. Repair OPS2-1 and add the sentences of OPS2-2 before the key is set.

## Findings

**OPS2-1 (major, before `SMOKE_KEY` is set). Over a viz that refuses every key, the same broken release passes, exit 0, and replaces the last good release on record.**
- *[run]* `a` passed. A deploy of `b` was killed after four of five Workers, and `b`'s control answers every key 401. The same command again: `smoke.mjs before` says "the key in SMOKE_KEY does not work here",
  the plan still says "goes back to release a", the smoke test makes no check of the data and passes, and `release.mjs passed` writes `b` as the last good release (`data: not checked`). (The real `before`,
  `smoke`, `deploy` and `passed`, on the played account and the played viz.) There is a warning, but the run is green, and the record of `a` is gone: the next deploy that fails goes back to `b`.
- *[run]* The same when the key works again after the deploy and every metrics query then fails: nobody asks, exit 0.
- It is the defect this branch is for (OPS-F4), for the releases that break sign-in. Without the kill it does not happen: `before` then finds a key that works, and the 401 after the deploy counts.
- *Cause:* `askKey` takes a single 401 or 403 for a fault of the key, and `dataStep` then never asks again. What serves may be the reason, above all when it is a mix or never passed.
- *Fix:* (1) after the deploy ask `whoami` again, and make the checks if the key works by then. (2) If it is still refused, and what served before the deploy was not a release that passed
  (`rollback.from` is `last-good`), do not write the record, and end with exit 1, saying that either the key or both releases are at fault. Not a rollback: the key may really have expired.
  Where what served had passed, today's behaviour is right. A test for each.

> *Disposition:* **Repaired** (`deploy/smoke.mjs` `dataStep`, `deploy/deploy.sh`). `whoami` is asked again after the deploy, and the checks are made if the key works by then, or if the answer is anything but a refusal. If it is still refused and `rollback.from` is `last-good`, the deploy ends with exit 1, records nothing, puts nothing back, and says that either the key is at fault or both releases are. Where what served had passed, it passes with the warning as before. Tested at the seam between the two (the smoke test's answer and record; `deploy.sh` run whole with that record), not as one chain from a killed deploy.

**OPS2-2 (minor, before `SMOKE_KEY` is set). The repair that stayed is put back by the next deploy, also one that a push to `main` starts, and the summary does not say so.** (Question 2.)
- *[run]* `b` stays because `storage` had failed before it. The next deploy, of `c` or of `b` itself, while `storage` still fails: from `last-good`, exit 4, and all Workers go back to `a`, the release that `b` repaired. Its
  summary ends "fails only what had failed before this deploy", so the rollback gained nothing.
- So yes, a healthy release can still be put back for trouble that is not its own. Nobody has to decide it: the workflow runs on every push to `main`, where `no_automatic_rollback` cannot be given *[read]*.
- *Where it is said:* D120, and `RUNNING.md`, "the flush queue is stuck", step 4; step 6 only hints at it. *Where not:* the summary of the deploy that stayed (it says "not recorded as the last good one
  (deploy/RUNNING.md)"), the plan's line "it goes back to release a", the summary after such a rollback, the README's row "wait or repair, then deploy the same commit again" (deployed too early it undoes the repair), and "No rule is
  evaluated", where a repair needs up to a quarter of an hour and so always stays at first.
- *Fix:* in the note of the release that stays: "Until a deploy passes, the next one that fails, also one that a push to main starts, puts release X back. Merge nothing until <checks> work, or start the workflow by hand with
  no_automatic_rollback." The input's name also in the plan's line when what serves never passed, and after a rollback that ends with exit 4. One sentence each in the README's row and under "No rule is evaluated".
- A broken release does not stay without a word this way: exit 1, the checks named, the command to go back given *[run]*. The exception is OPS2-1.

> *Disposition:* **Repaired.** The release that stays says it in its note, with the checks that have to work first; it also does where `no_automatic_rollback` kept it. The plan says it where what serves has no record of passing, the summary says after a rollback with exit 4 that going back repaired nothing, and the README's row and "No rule is evaluated" have the sentence. Where no good release is on record nothing would be put back, and the note leaves it out. That a push to `main` cannot carry the input stays so, and is in D120.

**OPS2-3 (minor). The README of S32: four statements to put right** *[read]*
1. "12 minutes after the ruler was whole again": the faulty ruler was still being tested at 23:34:25, and the last smoke test ended at 23:45:03, so it was at most about 10 and a half minutes. 767 s is the time since the last *evaluation*.
   `RUNNING.md` ("13 minutes after the last time") has it right.
2. The 46 and 47 s of the six `/healthz` failures are the run's own limit of 45 s (`did not report healthy within 45 s`). `deploy.sh` waits 180 s. Say so, or a reader takes 47 s for what a deploy needs.
3. "What Cloudflare answers": the 404 with code 100146 for a version id that is none, and the field `script`, are in no output of this stage that I found. The same words stand in `design/reviews/d120-operations.md`.
   Keep the output, or say that it was not kept.
4. "The ledger tried once a minute and wrote the line each time": the kept tails show the line four times, 00:02:23, 00:03:23, 00:03:55 and 00:04:24; the last two came with other requests. A tail from 00:00:16 to 00:01:34, while the objects lay there, has none. Write
   "at least once a minute, as far as the tail showed it". For an operator: one minute without the line proves nothing.

> *Disposition:* **Repaired**, all four, in the README of S32. The output for code 100146 and the field `script` was looked for again and not found, and both places now say that it was not kept. `RUNNING.md` had the sentence about once a minute too, and says now what one minute without the line proves.

## What became of the findings

| Finding | Outcome |
|---|---|
| OPS2-1 (major) | repaired, with tests that fail on the source reviewed and mutants in `deploy/scripts/` ("OPS2-1") |
| OPS2-2 (minor) | repaired in all places named, with tests of what the tool prints ("OPS2-2") |
| OPS2-3 (minor) | repaired: four statements in `spikes/s32-operations/README.md`, one of them also in `RUNNING.md`, and the one that `d120-operations.md` had too |

## What held

**1. The repairs**
- *Every API call answered once by an error* [run], over a whole release, a mix and a release without a record (67, 76 and 67 calls). Every end is what had served, the last good release, or the new one with its record written and the
  smoke test still to come. The hole of OPS-1 is closed: the last reads now end in the third way. Call 12 is the read of the record: the deploy goes on as without one (D120), so over a mix there is no automatic rollback.
- *Every wrangler call failing once, before or after it took effect* [run], 90 runs: always one whole release or exactly what had served, and `failed.json` says which.
- *The rollback* [run]: each of its five wrangler calls failing once now ends with all Workers back (OPS-4). Reads are another matter: a refused API read before the first Worker goes back (36 of 48 calls) still stops the whole rollback, and it
  says so. `cf.mjs` repeats 429 and 5xx, so that takes a long outage. As before; no finding.
- *`--only viz-gateway`* [run]: the record names the mix and has `passed: null`; with all Workers named it is `a` with its time (OPS-3).
- OPS-5 and OPS-8 by their tests and mutants [run]. OPS-6 [run]: the workflow's step over a small repository finds the trailer with a mix and with the older release serving. OPS-7, OPS-9, OPS-10 [read], OPS-9 also by its mutant.
- *Suites* [run]: nine files of `deploy/test/` 214 of 214, gateway 431 of 431, `http.test.ts` of control 6 and of query 19. Eight mutants of the repairs, all caught.

**2.** With no good release on record, or when what served had passed, the exception works as described [run]. A page, host or docs failure beside it still rolls back [read, and its test run].

**3. The merge** [read, compared with 8fc9bc71]
- `deploy/workers.json` is main's but for its comment: query before control, the floor `registration-before-writes` and the app's `needs` are there.
- `control/src/index.ts` and `query/src/index.ts` differ from main only in the health route and its imports. `QUERY` is a wanted binding of control: without it 200, and it is named. viz-query now says 503 when it lacks a binding; main always said `ok`.
- The merge of #56 needed no hand.

**4. The stage's logs** carry the rest: the three deploys (83, 152, 298 s, the checks failed before, all seven Workers back), no 10007, all eighteen faults with verdict and seconds and the two run again, five smoke tests, the paused queue, the
foreign objects and the repair, the bootstraps, the counts of the three end-to-end runs, MON-40 (4 of 6 failed before, 0 of 6 after).

## Not looked at

The smoke test's checks, bootstrap's code, the rest of `RUNNING.md`, main's own changes, the end-to-end suites' content, `deploy/`'s other test files, the author's own mutant runs. The cost and the deletion of the stage, which the README does not have yet.
Nothing exploitable was found.
