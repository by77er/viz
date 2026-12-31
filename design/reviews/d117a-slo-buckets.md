# Review: SLO buckets that hold every event once (D117a, MON-F2)

By somebody who had not written the change, 31 December 2026, for the commit `5ed08d4a` against `a169d7f5`. The repairs were looked at again (`d117a-slo-buckets-2.md`): SLO-1 and SLO-2 needed more, and what stands under them says so. The text is the reviewer's; what became of each finding stands under it as "**Became:**". "[run]" was run here, in local workerd with viz's own query engine over raw samples, on a fake clock; "[read]" is from the code alone.
"Pure" means the ruler's own functions (`sloRequest`, `evalSlo`) called tick by tick; "object" means the `Ruler` Durable Object of the test harness. Line numbers are those of the head.

## Verdict: approve with changes

The counting itself is right: against buckets I worked out from the raw samples, and against Prometheus 3.8.0, it holds. The outage that MON-F2 describes now pages.
What needs fixing is around it: SLO-1 pages for a healthy service, SLO-2 can leave a rule blind, and SLO-3 leaves one of the three kinds of SLI with the old problem. All three are small. The rest can be fixed with them or recorded.

## Findings

### Major

**SLO-1. A `{ good, total }` SLO of a healthy service pages when the good counter arrives after the total and a tick falls between.** [run, pure and object]
One sample a minute, every request good, objective 0.999, the 1 h / 5 m alert at 14.4×. `total` is `d_count`, `good` is `d_bucket{le="0.5"}`; the total arrives 1 s after it was taken, the good 4 s, and the tick comes between. The page fires at all of the 20 ticks I ran:
"error budget burning at 16.7× over 1 hour and 200× over 5 minutes". Each tick corrects the bucket of the tick before and finds the next one all bad, so with a steady phase between scrape and tick it never ends.

| A sample every | Share of the good events that come late | Pages |
|---|---|---|
| 60 s | 100% | at every tick |
| 60 s | 80% or less | no |
| 120 s | 50% and more | at every second tick |
| 30 s | any | no (the release before does page there, with one source) |

Two different series of one scrape may well travel in different requests: Prometheus' remote write divides series over shards and cuts batches by size and time. A latency SLO from a histogram is the usual case of `{ good, total }`. With objective 0.99 one such minute is not enough. `{ bad, total }` errs to the harmless side.
*Cause:* `bucketsOf` (`slo.ts`) takes a missing or old good count as "all bad", and `judge` counts the newest bucket like any other, though `LATE_MS` says that it is not complete. At a sample a minute the whole minute comes with one sample; before this change that bucket was empty.
*Fix, tried in a copy:* for `good_total`, a flag must also hold for the windows that end one bucket earlier. No false page in any row of the table. It costs one interval of delay for this kind of SLI only. I did not run the author's tests on it.

**Became:** Repaired as proposed (`windowsBefore` in `ruler/src/slo.ts`): five cases of the table and the outage are tests in `ruler/test/slo-count.test.ts`; three of the five page on the source reviewed. One interval of delay for `{ good, total }`, said in D117, the contract and on the page. Mutants 422 and 423. The second look found that it paged still while reads were refused (S2-1): a bucket read only once is now left out.

**SLO-2. After two reads that the engine refused as over a limit, a rule reads only its own bucket until the object is rebuilt, and then samples that come a few seconds after their tick are never counted.** [run, pure and object]
Samples once a minute, each 3 s late. Ticks 2 and 3 are answered `query exceeded limit max_series`; all later ones are fine. Every request fails from minute 10 on:

| | The page |
|---|---|
| no refusal | fires at tick 12 and holds |
| two refusals | never in the 90 ticks; status `no_data`, for nine ticks even `ok` (SLO-4) |

`noteRefusal` counts `narrow` up and nothing counts it down; it is in memory only, so an eviction ends it, but an object that ticks every minute may not be evicted for long. The refusals need not have to do with the rule's buckets: `max_series`, `max_files` or `max_tail_read_parts` match `/exceeded limit/` too, and asking for fewer buckets does not help there. They need not follow each other either.
*Fix:* widen again after some answered reads. In a copy I took one off for every good answer, and the page came at tick 12; a slower way back would avoid asking in vain every other tick where the limit is real. And say in the status that late samples are not being counted.

**Became:** Repaired: a longer read is asked for again after 5 answers, and after 10, 20, 40 and then every 60 where it is refused again; then what was not read again meanwhile is read. The status says it while late samples are not counted, and all of it is stored, so an eviction changes nothing. That held only from the next answered evaluation on (S2-2), and each refusal cost a bucket (S2-3): the same tick now asks for less. With the reviewer's two refusals the page comes at tick 12. Mutants 424 to 428.

**SLO-3. An `{ error_ratio }` SLO still never fires when samples come about as seldom as buckets.** [run, pure] The SLI is `sum(rate(bad[$window])) / sum(rate(all[$window]))`, twenty minutes in which every request fails:

| A sample every | `{ bad, total }` | `{ error_ratio }` |
|---|---|---|
| 15 s, or 60 s exactly | pages | pages |
| 60 s, up to 5 s early or late, near the edge of a bucket | pages | never: `warming` throughout |
| 90 s, 120 s | pages | never: `warming` throughout |

A bucket without a sample is 0 / 0, so it is missing, and more than a tenth of them missing blinds every window. It is not `ok`, and it was no better before. But the contract and the users' page say that the counts hold "whatever the scrape interval", "however seldom samples arrive"; and the warning for other functions recommends `rate()` for that reason. Saving such a rule warns of nothing.
*Fix:* a warning when an `error_ratio` is saved, that it needs events in at least nine of ten buckets and that `{ bad, total }` does not; the same sentence in `contracts/rules.ts` and on the page. Judging it over fewer buckets would be a change of its own.

**Became:** Saving an `error_ratio` warns and names `{ bad, total }`; the contract, the page and the README say what it needs. How it is judged is unchanged. Mutant 429.

### Minor

**SLO-4. A silent SLO says `ok` again for the last ten buckets before its longest window is empty.** [run, pure and object] A counter that is sent once a minute and stops moving: `no_data` from the 5th minute, `ok` from the 51st to the 59th, `no_data` from then on (longest window 1 h; with 3 h: `ok` from 171 to 179).
With an hourly job and three days it is the last ten hours [read]. *Cause:* `silenceOf` returns null when fewer than `PAUSE_EVIDENCE` buckets with events are left in the window, and they fall out of it while the silence lasts. *Fix:* once silent, stay so until an event comes. The test "a counter that is still sent but stands still" ends too early to see it.

**Became:** Repaired: silent, a series stays so until an event is counted; the slot of its last event is stored with it (`silentAt`). Mutants 430 and 431.

**SLO-5. The one reading of history after the upgrade is given up after three failed ticks, for good.** [run, object] With the query service away for the first three ticks, a rule whose old buckets were empty (a sample a minute) stays `warming` for 48 minutes more, and pages for an outage that began 5 minutes after the service was back only when an hour's window has filled; the 3-day window takes most of three days.
In a group of 10 s three ticks are 30 s, and a release replaces the Workers one after another. For a new rule three attempts are a fair bound; here every rule is read at the same moment, during a deploy. *Fix:* for a rule that keeps its state, wait between attempts, or try for an hour.

**Became:** Repaired: a rule that keeps its state is tried nine times in about an hour, with pauses of 30 s to 15 minutes (`nextAttemptAt`). A new rule has three attempts as before. Mutants 432 and 433.

**SLO-6. "Up to five minutes apart" has no margin at five minutes.** [run, pure] Samples every 5 minutes, up to 30 s early or late: 2,000 of 3,400 events are counted, and in an outage the page comes and goes every five to nine minutes. The look-back is exactly five minutes, so every gap that is a little longer counts for nothing. *Fix:* a look-back somewhat longer than the interval that is promised, or "less than five minutes" in the contract, the page and the README.

**Became:** Said, not changed: the contract, the page and the README say "less than five minutes", and the README names an interval of two minutes as the way out. A longer look-back would cost every tick an eighth more and notice a dead source later (D117, alternatives).

**SLO-7. Samples that are always more than about two minutes late are never found.** [run, pure] Everything 125, 170, 200 or 290 s late: the rule is `no_data` through the outage. That is honest, and no worse than before. But the README says that late samples are looked for further back while they come later than two minutes; that holds only when some change shows within what a tick reads, as after a collector's pause. *Fix:* say so in "What counting cannot see", and name lateness in the `no_data` message: today it says that there are no events.

**Became:** Said: the README ("What counting cannot see"), the contract and the page. Every `no_data` message names how soon samples have to arrive.

### Nit

- **SLO-8.** The cost is given for a group of one minute ("8 times as many"). At 10 s a tick reads 13 buckets and five minutes before them: about 430 s of samples instead of 10, some 40 times as many [worked out, not measured]. That belongs beside the table.

  **Became:** The figure stands beside the table and in D117: 43 times, worked out, not measured.

## What held

- **The buckets** [run]. 16 random cases, each as a sum over four sources and by source, with `increase` and with `rate … offset 3m`: 9,380 buckets. Samples every 5 s to 7 minutes, buckets of 10 s to 5 minutes; sources that start late, end early, are away for 3, 8 or 20 minutes and come back; restarts; counters that move once in twenty samples; evaluation times off any round second.
  I computed what to expect from the raw samples alone. viz and Prometheus 3.8.0 gave the same number in every bucket. Both differ from mine in 4 buckets at a sample every 5 s, where a restart falls between two samples of one cell (0.2% of the events, as the README says), and in 4 at 5 minutes, where a gap a few seconds over five minutes still counts.
- **`{ bad, total }` through an outage** [run]: samples every 15, 60, 90 and 120 s, with jitter, and 30 or 100 s late: the page comes at the first or second tick after the failures are visible, and ends when the short window has recovered.
- **`total` late and `good` on time** [run]: no false page.
- **Healthy at 15 and 30 s** [run]: the change also takes away false pages that the split arrival of SLO-1 causes in the release before at a sample every 30 s.
- **The upgrade** [run, object]: history is read once and the page for a later outage comes at the tick it should. [read] The recount cannot be lost between the mark in the cursor and the warm-ups, because these are rows of their own; a state that a newer release wrote is left alone; a bundle from an older shard is recounted.
- **A source that dies while its page fires** [run, object]: the alert is resolved five minutes after its counters go and the status becomes `no_data`. It was so before, and the README says that `no_data` raises no alert by itself; D117's title ("keeps firing while the trouble lasts") promises more than this part does.
- **Statements on tenant data** in the changed code name the tenant [read]. A tick has no read without a bound: at most 61 buckets, and a query cut for its step points is planned and counted against the budget first.

## Mutants of my own

Thirteen, on a copy, after the unmutated tests had passed there (153 in the SLO, unit, wiring, golden, compatibility and history files). The author's own were not run again.

Killed, five: a look-back that is never longer than five minutes; the budget not corrected by a late sample; `reread` not stored; any error narrows the read; a rule with state waits for its warm-up.

Survived, eight:

| Mutant | |
|---|---|
| a bucket that a skipped tick left, filled in later, is not stored when it lies in the block before the current one (`evalSlo`, `blocks.fine.add`) | wants a test: after an eviction such buckets are missing again |
| the compliance window's buckets under ten minutes are read at another phase than the evaluation's (`sloWarmReads`) | wants a test at an evaluation time off a multiple of 15 s, with a window of a day |
| a read cut for its step points is not held against the budget (`fetched`) | wants a test: it is the bound on what a warm-up may cost |
| `offset 30`, a bare number, taken for milliseconds (`counterCall`) | wants a line in the table of expressions |
| the pause that the record begins with is ignored (`silenceOf`) | wants a case |
| the start of the record does not move when an earlier bucket is filled in (`firstTs`) | shows only in how much time the budget figure covers |
| `min_coverage` rounded down without the 1e-9 | matters for shares such as 0.29 of 100 buckets |
| `recountSlos` does not look whether the state is readable | `warmUp` looks again, so probably without effect [read] |

**Became:** each has a test now that fails with it: mutants 434 to 441 of `ruler/scripts/mutants.mjs`, in the order of the table. The last is visible after all: without the check the rule's record of its warm-up is overwritten.

## Not checked

Cloudflare itself: the time a tick takes with a range request, and the stage's results. The rollback to the release before, by a run. The deployed upgrade with many SLO rules in one object. `tsc`, the whole suite and the author's mutants 414 and 415 (**became:** both killed, see the README). Native histograms, stale markers and delta counters. Costs were read, not measured.
