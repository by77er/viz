# Second look: the repairs of SLO buckets counted once (D117a)

By the reader of the first look (`d117a-slo-buckets.md`), 31 December 2026, for `5ed08d4a..a2e48e9b`: the repairs only. The text is the reviewer's; what became of each finding stands under it as "**Became:**". "[run]" was run here, in local workerd with viz's own query engine and a fake clock ("pure": the ruler's functions tick by tick; "object": the `Ruler` Durable Object of the test harness). "[read]" is from the code alone. Nothing ran on Cloudflare.

## Verdict: approve with changes

The repairs do what they say in every case that I reported. One major remains where two of them meet: after two refused reads, a healthy `{ good, total }` service pages again (S2-1). It needs a refusal first, so it is rarer than SLO-1, but with a limit that stays it does not end. Three minors, two notes on the text.

## What became of the first round

| Finding | Now |
|---|---|
| SLO-1 false page of `{ good, total }` | Repaired [run]: no page in any of the 12 rows of my table, nor in the object. Not while reads are narrowed: S2-1 |
| SLO-2 blind after two refusals | Repaired [run]: the page comes at tick 12, as without refusals. The state is lost if the object is evicted right after a refusal: S2-2 |
| SLO-3 `error_ratio` | Warned of and written down, as proposed [read; its test passes] |
| SLO-4 `ok` before the window is empty | Repaired [run]: `no_data` without a break for 240 ticks, with windows of 1 h and 3 h |
| SLO-5 history given up after three ticks | Repaired [run, object]: away for three ticks, read at the fourth |
| SLO-6, 7, 8 | Written down. The sentences agree with what I measured |

The 59 tests of `slo-count.test.ts` pass here.

## New findings

### Major

**S2-1. After two refused reads, a healthy `{ good, total }` SLO whose good count comes after the total pages.** [run, pure and object]
The total arrives 1 s after its time, the good count 4 s, the tick falls between; every request is good; objective 0.999, 1 h / 5 m at 14.4×.

| Reads refused | A sample every 15, 30 or 60 s |
|---|---|
| none, or one | no page |
| ticks 2 and 3, then none | pages at ticks 8 to 11 ("burning at 25.9× over 1 hour and 250× over 5 minutes" at 15 s) |
| every read of more than one bucket | 169 of 180 ticks page; objective 0.99: 141 to 164 |
| every read of more than three buckets | no page |

*Cause:* with `narrow` 2 a tick reads its own bucket only. The bucket before is then never read again, so what the total showed without its good count stays "all bad", and the windows that end one bucket earlier hold it too. The condition of SLO-1's repair relies on the second reading.
This is wider than SLO-1 was: it also happens with a sample every 15 s.

*A smaller way to the same:* with `narrow` 1 a tick reads the usual two buckets before its own. If two or more ticks before it failed or were skipped, the last bucket that was evaluated lies further back and stays as it was first seen. In a copy where `{ good, total }` never goes below the usual buckets, this still paged at ticks 4 to 6 with a sample a minute, and with a limit that stays every evaluation failed. So that change alone is not the repair.

*Fix, not tried:* for `good_total`, a bucket that was read only at its own tick is provisional. When the next evaluation does not read it again, make it missing (NaN) until a longer read fills it. A rule that can read only its own bucket is then `warming` and says why, instead of paging. A test: the two refusals of the existing test, with `send` of the test for good counts.

**Became:** repaired as proposed (`takeOut` in `ruler/src/slo.ts`), in the budget too, and for every reason a bucket is not read again. It is looked for again by the next read that can reach it. The reviewer's table and skipped evaluations with the usual buckets are tests; an outage pages one evaluation after `{ bad, total }`. Mutants 442 to 446; 445 was killed only by a stronger test written after the change was merged.

### Minor

**S2-2. A refusal is forgotten when the object is evicted before the next evaluation that succeeds.** [run, pure and object]
`noteRefusal` changes the state in memory, but a failed evaluation writes no row. With a limit that only the own bucket passes and an eviction after every tick, all 30 evaluations failed (`err`, status `unknown`), through an outage; without evictions the rule works and pages. At one minute an object is seldom evicted between ticks. In a group of five minutes, alone in its object, I expect it to be the rule [not measured]. The README and the disposition of SLO-2 say that all of it is stored and an eviction changes nothing; that holds only after the next good evaluation. An eviction in the middle of widening is right [run].
*Fix:* write the head row on a refusal. Or ask again within the same tick for less, which would also remove S2-3.

**Became:** repaired: a refused read is replaced by a shorter one in the same tick, so there is an answered evaluation, and its rows say how much the rule reads. Evicted after every tick, all evaluations are answered and the outage pages (a test). A rule whose own bucket alone is refused stores nothing; there is nothing to lose but a request. Mutant 447.

**S2-3. Asking for more again costs a bucket each time, and in a slow group that ends a page during an outage.** [run, object]
Group of five minutes, the same limit, everything fails from minute 10 on: the page fires at ticks 3 to 6, the try at tick 7 is refused, and from 8 to 11 the rule is `warming` and its alert inactive; it fires again at 12. The refused ticks 0, 1 and 7 are missing for good, and an hour has only twelve buckets, of which ten are needed. "A limit that stays costs one evaluation in sixty" is true at the end of the way; at its beginning it is three of the first eight.
At one minute the page held.

**Became:** repaired by the same: a try costs a request, not a bucket, and the page of the reviewer's case fires without a break (a test). Mutants 447 and 448.

**S2-4. What a refused long read was for is given up, and only the code says so.** [run, pure]
Samples up to 110 s late, random refusals, evictions and skipped ticks, 24 runs of 260 ticks against a run without any of that: the last hour is the same in all 24, and nothing was ever counted twice. But of the five compliance buckets I summed, events are missing in 9 runs: 114 of 33,302 in one with 3% of reads refused, 7,000 to 15,000 with 30% refused, and also in 2 of 6 runs with 10% refused and 10% skipped. The README says the rule asks "for what it had not read again meanwhile"; it should add: at most 60 buckets back, and not what a refused read was for. The budget figure can be off for the whole compliance window.

**Became:** said in the README and in D117: at most 60 buckets back, not what a refused read was for, and the budget figure can be off.

### Notes on the text

- README, part 21: "at an interval of 10 s that is ten seconds". For the default page it takes more: at 10 s, a good count 30 s behind did not page, 58 s did. The sentence is on the safe side.
- The contract says a `{ good, total }` alert "must also hold without the newest bucket". True, but for S2-1: add that this supposes that the bucket before has been read again, or repair S2-1.

**Became:** both sentences say it now; the second holds because S2-1 is repaired.

## Four questions the author had asked

**1. The rule for `{ good, total }`.** A real outage still pages. Buckets fed directly, all requests failing for 20 minutes from tick 0, each alert alone:

| Alert | `{ bad, total }` fires, last | `{ good, total }` fires, last |
|---|---|---|
| 1 h / 5 m, 14.4× | 0, 23 | 1, 23 |
| 6 h / 30 m, 6× | 2, 48 | 3, 48 |
| 1 d / 2 h, 3× | 4, 138 | 5, 138 |
| 3 d / 6 h, 1× | 4, 378 | 5, 378 |

One interval later, and it ends at the same tick; without gaps. At three times the threshold both fire at the same tick. Evictions every 97 ticks change nothing.
In 24,000 random ticks (missing buckets, groups of 1, 2 and 5 minutes), a `{ good, total }` alert fired exactly when a `{ bad, total }` one did at this tick and the one before, but for 13 ticks at one minute, never more than two in a row. They come from the longest window, which is one bucket short in the earlier look.
The good counter stands still, stops being sent, or was never there: pages at the first tick after the failures show plus one, warm or cold (a cold rule waits for its windows, as before). A gap of three minutes in the samples changes nothing at a sample every 15 or 60 s; at 120 s the gap passes the five minutes of look-back and the page pauses for four ticks.
A healthy service can still page in two ways: S2-1, and a good count far behind its total (at 10 s: 58 s; at one and five minutes: not up to 100 s).

**2. The way back after refusals.** Nothing is counted twice. Events can be left out for good: S2-4. State after an eviction: right in the middle, lost directly after a refusal (S2-2). A limit that stays: 6 of 100 evaluations fail at one minute.

**3. Silence and history.** I found no way in which a rule stays `no_data` once events are counted: with events after 90 or 100 silent minutes, on time or 90 s late, and evictions every seven ticks, `ok` came at the tick that counted them. One event after a silence gives `ok` for an hour (the longest window), which is as described. History: nine attempts in an hour, 30 s to 15 min apart, also across an eviction (the author's tests, which pass here). `nextAttemptAt` is part of the stored warm-up and so moves with a group [read]. After the ninth failure nothing asks again; the rule goes on with its own ticks, and its longest window is right when it has filled. No way found to ask too often.

**4. The texts.** D117, the contract, the page and the messages say what the code does, except S2-2 (README and disposition), S2-3 and S2-4 (README). "Not covered" in D117 should name S2-1 if it is not repaired.

