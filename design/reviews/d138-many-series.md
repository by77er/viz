# Second look (734a30f2)

31 December 2026, the same reviewer, on copies of `734a30f2`; numbers measured here, nothing ran on Cloudflare.

**Verdict: approve with changes.** No blocker, no major. BQ-1 to BQ-7 are repaired. The new bound holds for the shapes of the first review, cutting again gave
the right answer in every run, and nothing stays reserved. It does refuse some queries that `main` answered (SL-1, SL-2): with a clear status, never a wrong
answer. Before the merge: SL-1's message and the two tests of SL-3. SL-2 is for the text; the rest can follow.

## The bound on label sets (BQ-5)

| Shape | One part, `main` before D138 | One part, now (WebAssembly memory) |
|---|---|---|
| 61,500 of the long label sets in 1/16, the part 123,000 series get at 32 parts; 1.5 KB as counted; two files | - | 3,895 series, 5.7 MiB of labels: 58 MiB |
| the same in 1/5 | 138 MiB | refused (18.2 MiB of labels), 53 MiB held |
| 30,000 series with one label of 2,000 bytes, 1/2 | 241 MiB | refused (31.0 MiB), 21 MiB held |
| the same in 1/15 | - | 1,915 series, 4.0 MiB: 27 MiB |

- **Right answers.** With a query refused twice and answered by the third run (2, 5, then 8 parts, files and tail together), the answer is byte for byte that of
  one place. Engine answers with the bound out of reach: no difference from `main` over four seeds.
- **Reservations.** A split holds none while its leaves work: 0 bytes at every leaf call, and 0 after an answer and after a leaf failing for good in the second or
  the third run (503). For a client that goes away I only read the code: the lease ends, and the next run stops at `checkDeadline`.

**SL-1 (minor, before the merge). With a tail that does not fit the coordinator, a split of eight or more parts is never cut again.** All runs together may use
`maxTailReadParts` (16) parts, so after a first run of 8 there is room for 8, which is no more than before, and the query is refused at once. A query by name
alone over some 105,000 series is there, and at 15,000 series a part, ordinary label sets of about 560 bytes (ten labels, 40 bytes counted for each) are at the bound.
`main` answered such a part in 58 MiB. *Run* with small numbers (2 parts, room for 3): 200 with the bound out of reach, 422 with it. The message says
"select fewer series" and names neither `max_tail_read_parts` nor the simplest way out, to retry once the tail is flushed; `query/README.md` ("no more parts to have")
and the docs page do not mention the case either. *Fix:* say both in the message and the README. Later: size a first split that reads rests from the label sets of the tail already read.

**SL-2 (minor, text). The bound is reached below `maxQuerySeries`.** 32 parts of 8 MiB are 256 MiB, or 419 bytes a series at the 640,000 series the limits allow.
With 565 bytes a series (ten ordinary labels) the query is refused from about 475,000 series on. `main` read such a part, 20,054 series with 10.8 MiB of
labels in three files, with 76 MiB, and this branch without the bound with 67: less than the 94 that the README gives for a part of 20,000 series with many samples. So this is a
choice and not a necessity. It is a defensible one, since a leaf shares its isolate; but the README's only example is 23 labels and 170,000 series. *Fix:* give the ordinary case
too, beside `maxQuerySeries`. A larger bound for the last run, when there are no more parts to have, would let these through.

**SL-3 (minor, tests). Four of my five mutants of the new code survive** (`pruning`, `split` and `review-d54` tests, each on a copy with a fresh module cache):

| Mutant | Result |
|---|---|
| the tail stays cut for the parts of the refused run | killed (two tests) |
| the room of the tail readers is not looked at | survived; killed by my SL1 |
| one more cut at most, not two | survived; killed by my SL2 |
| a rerun does not count the tail reads of the run before | survived, and my two tests do not catch it either |
| labels refused when a stopped leaf runs again go unnoticed | survived; it ends in another refusal, not in a wrong answer (read) |

The two tests are with the lead (`rev-bigqueries/second-look.test.txt`, for the end of D138's describe in `pruning.test.ts`); both pass on `734a30f2`.

**SL-4 (minor, open). A query can cost several times its reads, and the headers do not show it.** Each refused run has read its files in every part before the
coordinator hears of it; two such runs may come before the one that answers. The third is hardly worth it when it has only a few parts more (30, then 32). `runSplit` adds reader calls,
cache hits and R2 reads only for parts that answered `ok`, so `X-Viz-R2-Gets` and the others leave the refused runs out (`X-Viz-Leaf-Calls` has them). Resolved queries are cut
right the first time in the shapes tried; this is for queries by name alone.

## The other findings

- BQ-1: repaired, yes. My test is in `pruning.test.ts` and passes.
- BQ-2: yes. Three seeds with staleness markers: no false refusal; the plan warns "up to N points".
- BQ-3: yes, by reading: every series has its own times and the mutant is in the list. I did not run the Rust tests again.
- BQ-4: yes. The four texts are right now, and `validate_query` passes the warnings on (`may-pass-limit`).
- BQ-6: yes, by reading: "reserves nothing" is what the test counts.
- BQ-7: yes. "inside braces" is back; the shipped module says the same as `main`'s.

## Do the texts say what the code does?

D138, DESIGN, `query/README.md`, the docs pages, the plan and `validate_query` agree with the code, except for SL-1 and SL-2. One nit: a plan does warn of `max_label_bytes`, but
`limitsChecked` does not list it, so a reader of that list cannot tell "looked at, and fine" from "not known" (a query by name alone).

Run: `vitest` for `pruning`, `split` and `plan` on a copy (33 passed, two of them mine). Not run: the full suites, the Rust tests, anything on Cloudflare.

---

# Review: a query over very many series, the plan that foresees a limit, typing errors with a place (D138)

Reviewer: independent, did not write the change. Branch `…-sec-bigqueries` at `a3029212` against `origin/main` at `3cab092e`, 31 December 2026. All numbers
are measured here (Node 22 or local workerd, a shared machine) unless they say otherwise; nothing ran on Cloudflare.

## Verdict: approve with changes

No blocker and no major. No wrong answer was found, and memory is lower than `main`'s in every large shape measured. BQ-1 to BQ-4 are small and worth doing
before the merge. BQ-5, the part of a leaf, may ship as it is: it is no regression, and it ends in a refusal, not a wrong answer. It should be the next change.

## Findings

| | Severity | Where | Kind |
|---|---|---|---|
| BQ-1 | minor | `query/src/coordinator.ts:1220`, `:1299` | run, and `main` run beside it |
| BQ-2 | minor | `engine/query/src/foresee.rs:69` | run |
| BQ-3 | minor | `engine/query/tests/many_series.rs` (guards `catalog.rs`, `for_each_series_with`) | surviving mutant |
| BQ-4 | minor | `query/README.md:88`, `:235`; `design/DESIGN.md:787`; `docs/pages/40-query.md:39` | read, and run in part |
| BQ-5 | minor, open | `query/src/coordinator.ts:939` (`leafCount`), `engine/query/src/split.rs` (`extract`) | measured |
| BQ-6 | nit | `query/test/pruning.test.ts` | surviving mutant |
| BQ-7 | nit | `engine/promql/src/place.rs` (`lex`) | run |

**BQ-1. A query that goes back to the ledger counts its own hold against itself, and is told 503 "busy".** A query in one place reserves its files
(`release ??= reserveBytes(…)`, line 1299) and keeps that hold when it plans again (a flush, a merge or a deletion in between). The new
`reserveBytes(c, sumPlanned(seriesPlans))` at line 1220 then finds bytes in flight, its own, and refuses when both together pass the budget.
*Reproduced* in `pruning.test.ts`'s second world: `splitAboveSeries` one thousand under the series, a flush between plan and tail
(`hooks.afterPlan`), `hooks.isolateBudgetBytes` 1.2 times the query's `Bytes-Read`. The query, alone in the isolate, answers 503 "the query service is
busy; retry" on its second attempt; the same test on `main` answers 200. With the default limits the two holds are at most 16 + 16 of 48 MiB, so a query
alone does not meet it; a tenant whose `maxFetchBytes` is raised over 24 MiB can, and beside other queries it comes earlier than it should.
*Fix:* let the hold go before the series files are reserved again (`release?.(); release = undefined`), or reserve only what is above it. The test is with the lead (`rev-bigqueries/bq1.test.txt`).

**BQ-2. A plan refuses a range vector that the query answers, when its samples hold staleness markers.** For a top-level `m[40m]`, `foresee` compares
`least`, the stored samples, with `max_output_points`. The evaluator leaves staleness markers out of the answer. *Reproduced:* 3,800 samples, one in seven
a marker, 3,230 points in the answer; with `max_output_points` at 3,230 the plan refuses and the query answers. `least` is right for `max_samples`,
which counts markers. The ruler does not make a read whose plan is refused (`ruler/src/history.ts:327`).
*Fix:* a warning in place of the refusal. That also mends a contradiction: `refusal` is documented as coming from a limit in `limitsChecked`, and
`max_output_points` is never in that list. No test holds this arm: a mutant that refuses by the upper bound (`most > max`) survives.

**BQ-3. No test sees the times of a series read from the wrong row after a piece was passed over by name.** In `for_each_series_with`, a piece with no wanted
name sets `behind` for four columns. Without `lo.behind += k; hi.behind += k;` every test of `engine/query` run here passes, because all series of one file
have the same first and last sample. The code is right: random files with a time of their own for each series agree with `main` (below). The error it would
let in is a series counted or listed in the wrong window. *Fix:* give the series of `segments()` different times, and add the mutant to `tools/mutants.py`.

**BQ-4. Four sentences say more than is so.**
1. "No samples, shard or leaf" (`query/README.md:88`) and "touching no sample, shard or leaf" (`design/DESIGN.md:787`): the series files are fetched with
   `fetchFiles`, through the leaves. A plan now makes leaf calls and R2 reads. The first bullet a reader of costs needs is that one.
2. "`max_series` and `max_step_points` (known exactly)" (`query/README.md:236`): a series with samples before and after the range and none in it is counted.
   With samples a few minutes apart and an instant query, a plan said 23 series and the query loaded 22; with the limit at 22 the plan refuses and the query
   answers. `foresee.rs` and `QueryPlan` say so; the README and the public page do not. "At most, for sparse series" is enough.
3. "In the same words" (`query/README.md:235`): not for a split that passes `max_step_points`; the query then names `max_samples` of one leaf, as `plan.test.ts` itself expects.
4. `mcp/src/clients.ts:54` still says "before anything is fetched", and the type lacks `warnings` and `limitsChecked`, so `validate_query` cannot pass a warning on.

**BQ-5. A leaf's part is sized by series, not by the bytes of their labels** (named by the author; `engine/query/README.md`, "Many series" and the risks).
`extract` holds the part's label sets decoded twice and written twice. Measured with labels of 785 bytes a series, as JSON, 123,000 series in 15 files:

| Parts | Series in the part | Label text of the part | `extract`, WASM memory |
|---:|---:|---:|---:|
| 18 | 6,824 | 5.1 MiB | 80 MiB |
| 36 | 3,457 | 2.6 MiB | 58 MiB |

That is about 35 MiB, and 9 MiB for each MiB of label text. At the number of parts chosen today the README's 116 MiB leaves little of an isolate's 128 MB,
and the reader's files are held beside it. So the text must not be read as "such a query is now answered": the front now survives it; whether the leaves do is not known.
*May it ship?* Yes. `main` holds more at the same place for every shape tried, the part is read by the same code path as before, and a leaf that dies
is retried once and then answered 503. *The smallest bound* is in two pieces, and neither changes a contract outside the query Worker:
1. `resolve` adds up `labels_json.len()` of the series it selects (one number in `ReadPlan`), and `leafCount` takes it as a third need:
   `ceil(labelBytes / 6 MiB)`, about 90 MiB a part by the line above. 123,000 such series are then 16 parts, of 32 allowed.
2. A query by name alone is not resolved, so the front has no such number. `extract` should add up the label text of the part as it gathers it and refuse
   past a bound (say 8 MiB) with an `execution` error that names the way out, before it writes anything. A refusal costs nobody else's query.

If only one is done, do the second: it covers every query.

**BQ-6.** "…and holds nothing while the leaves work" checks the reservation, not the files: without `have.clear()` (line 1287) every test passes. Say "reserves nothing", or count what `have` holds.

**BQ-7.** `{job:x!=""}` was answered "unexpected character inside braces: ':'", as Prometheus words it, and is now "1:5: parse error: unexpected character: ':'". The place is right; the words lost the part that helps.

## What was tried and held

- **The same answers as `main`'s module.** Ten seeds of files of my own (`diff.mjs`): 7 metrics of 1 to 3,100 series each, sizes around 1,024 and 2,048, two to five
  segments and a tail, series left out of files, a time of its own for each, label values with quotes, newlines, non-ASCII and 3,000 bytes, labels missing, a label named like JSON text;
  matchers `=`, `!=`, `=~`, `!~`, against the empty string, `__name__` by regex and twice, no name; `offset`, `@`, subqueries, two selectors. 1,200 queries in one place,
  855 with the carrier, 1,147 plans, 1,147 counted plans, 1,147 plans of a part (four split keys; pairs given, missing and mixed), 1,147 extracts (compared byte for byte), 300 label and
  cardinality calls (of the cardinality parts only the size was compared): **no difference**. Two of the seeds ran on a module I built from the branch.
- **Past the carrier's 8 MiB** the plan is the same as `main`'s (30,000, 123,000 and 230,000 series; the last with more than one row group a file), and one place answers the same.
- **The plan against the query**, each limit at what the query reaches and one under it, 28 shapes of expression, dense and sparse data, no tail: `max_samples` was never refused
  wrongly, the upper bound was never too low, `max_series` was never too small. The exceptions are BQ-2 and BQ-4.2.
- **Memory, WASM after one call**, MiB: 123,000 series in 15 files resolved 63, planned 40, one place by name 42, which are the README's figures; 30,000 series resolved 48; 230,000 with short labels
  resolved 42, a part 33. All are below `main`'s. A tail of 20,000 series in no file is as on `main`: 58 evaluated, 82 cut into parts.
- **Time.** Medians of 20 runs, taken in turns with `main` in one process: 100 series alone or beside 3,000 others in each of 10 files, no difference (3.1 and 3.2 ms; 6.7 and 6.8 ms). Beside 120,000 others in one
  file 6.8 ms where `main` takes 16.5. A selection out of 80,000 series: 140 and 137 ms.
- **Typing errors.** 60,000 random slips (unclosed strings, backslashes at the end, emoji, NUL, newlines): no trap, none over 20 ms, no place outside the text, and nothing accepted
  that `main` refuses or the other way round, except what is now `unsupported` when planned. Queries of 16 kB: under 1 ms. The list of functions agrees with `eval_call`: none that is evaluated is refused.
- **A deploy and a rollback.** The ABI number is between the module and its binding, which are one bundle; `leaf.ts` and the messages between coordinator and leaf are unchanged, so a
  coordinator and a leaf of different releases speak as before. For the minutes of a deploy a leaf of the earlier release refuses a split of exactly 11,000 steps, as it does today. The ruler of either release reads the plan of the other.
- **Tenants.** No statement on tenant data changed; the plan reads the files of the snapshot of the credential's tenant.

## Mutants

On copies, after the unmutated tests had passed there. Engine: `many_series`, `pruning`, `limits`, `split` and the unit tests, 16 cases a property. Query: `pruning`, `plan`, `limits`.

| Mutant | |
|---|---|
| `prune.rs`: a series whose last sample is at the start of the read is left out | killed |
| `prune.rs`: a file with its series file gets marks only for series not seen before | killed |
| `prune.rs`: a row group that ends at the end of the read is not certain | killed |
| `prune.rs`: the run is not sorted | survived; no difference for files viz writes, which are sorted by name and id |
| `foresee.rs`: step points refused at the limit; samples refused by the upper bound; series not summed over selectors | 3 killed |
| `foresee.rs`: a range vector refused by the upper bound | **survived** (BQ-2) |
| `catalog.rs`: ids not passed over with the names | killed |
| `catalog.rs`: times not passed over with the names | **survived** (BQ-3) |
| `pq.rs`: only the last piece passed over is remembered; `select.rs`: labels not passed over | 2 killed |
| `coordinator.ts`: the hold is never let go; `maxQuerySeries` forgotten; nothing certain; a split judged as one place; series files read though the ledger refuses | 5 killed |
| `coordinator.ts`: the files stay held while the leaves work | **survived** (BQ-6) |

## Not checked

Cloudflare: memory, time and what happens to a leaf near its limit. The end-to-end suites. The suites of `ruler`, `mcp` and `docs`, and `tsc`. Several large queries at once in one
isolate (the engine's calls do not overlap, and the reservation was read, not loaded). Aggregation partials past what `split.test.ts` covers. The generated `docs/site.json`. The WebAssembly module in the worktree differs from my build of the same source in size
(4,644,708 and 4,646,500 bytes; the directory is part of the build); both gave the same answers.
