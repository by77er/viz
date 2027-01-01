# Review of query-rest (LogQL: a series for each group, D115)

Commit `a597d601` against `054bc593`. 2027-01-01, one round, by somebody who did not write it. All numbers were measured here.

## Verdict

**Approve with changes.** The grouping itself is right: I found no number that differs from `main` beyond the last digits of a sum.
One thing got worse than it is on `main` and must be repaired first (F1).

**What became of it** (written by the lead, on `9c6482e0` and the merge after it):

| Finding | Became |
|---|---|
| F1: the order of a sort is lost under whatever stands around it | repaired: the order holds through operators, `label_replace`, `topk` and `bottomk`. Loki 3.7.11 was asked 31 forms, and its answers are the tests |
| F2: a sum of unwrapped values is added plainly | kept, since it is Loki's answer, and said in the README, D115 and the pull request, with both rows of the table as a test |
| F3: the public page is not exact | repaired: it names the pairs, and where Loki counts lines that did not parse |
| F4: the refusal blames a parser where there is none | repaired: it says why there are so many series and what makes fewer of that query's |
| F5: seven mutants survive | a test for each of six; R8's code is gone, equal values of a sort go by label |
| F6, F7, F8 | repaired |
| F9: a regular expression is compiled four times | left for the next change of the log scan, which hands the parsed query on |

## Findings

### F1 (major): `sort` and `sort_desc` lose their order as soon as anything stands around them

- **Claim.** An instant answer is now put in the order of its labels unless the outermost thing of the query is the `sort`. `main` keeps the
  sorted order through an operator, and so does Loki 3.7.11.
- **Reproduce.** An instant query `sort(X) > 1`, where `X` is a `sum by (level)` with the values l0 = 3157.0, l2 = 3155.8, l9 = 3154.8:
  `main`'s WASM file answers l9, l2, l0 (ascending); the branch's answers l0, l2, l9 (by label, here the exact reverse).
- **What should happen.** I asked Loki 3.7.11, run as a separate program, with values 5, 1, 3, 9, 2. It keeps the order of the sort in
  `sort_desc(C) > 1`, `sort_desc(C) / 2`, `2 * sort(C)`, `sort(C) / on(p) C` and `label_replace(sort(C), …)`. `topk(3, sort(C))` comes
  largest first. Only `max by (p) (sort(C))` and a `topk` without a sort lose it or come by label.
- **Why it matters.** `sort_desc(sum by (route) (…)) > 10` is how one writes a "top" table. The README says "Loki's order too", and
  the change exists to match Loki.
- **Cause.** `engine/logql/src/eval.rs`, `metric_result`: `by_value` is `matches!(e, MetricExpr::Vector { op: Sort | SortDesc, .. })`, so it
  looks at the root only. No test has a `sort` below another operation in an instant query and compares the order with anything but itself:
  `merge` on and off go through the same `in_order`.
- **Fix.** Order by labels only when no `sort` stands on the path from the root through binary operations, `label_replace` and `topk`/`bottomk`;
  otherwise leave the evaluator's order, and order ties only. Add the forms above to `tests/feed.rs` with Loki's answers, and correct
  the README's sentence.

### F2 (minor): a sum of unwrapped values is added differently now, and the text says only rates are

- **Claim.** `main` adds the series with a compensated sum (`kahan_inc` in `engine/promql`); a merged group is added plainly
  (`aggregate` in `eval.rs`). So `sum(sum_over_time(… | unwrap v …))` changes too, not only rates, and where large values cancel it is not the last digit.
- **Reproduce.** three streams, one line each, instant `sum(sum_over_time({app="web"} | logfmt | unwrap v [10s]))`:

  | values | `main` | branch | Loki 3.7.11 (the same values as JSON) |
  |---|---|---|---|
  | 1e16, 1, -1e16 | 1 | 0 | 0 |
  | 0.1, 0.2, 0.3 | 0.6 | 0.6000000000000001 | 0.6000000000000001 |
- **What should happen.** The new answers are Loki's. That is a good
  reason, but nobody wrote it down. The README says "Adding first changes the last digit of some sums of rates", its table says "the numbers
  add up", D115 speaks of "unchanged", and the pull request reports differences only "in the last digit of a rate".
- **Cause of the blind spot.** The values in `tests/feed.rs` are quarters, so that every order of adding gives the same number; the comment says so.
- **Fix.** Either say it in the README, D115 and the pull request, with a test that has 0.1, 0.2 and 0.3 in three series; or add merged
  values with the compensated sum, which is then the better number but not Loki's.

### F3 (minor): the public page is not exact about which charts are grouped, and about Loki

- "Any other aggregation first makes a series of every distinct set of labels" (`docs/pages/40-query.md`) is not so for `sum` over
  `sum_over_time`, `min` over `min_over_time` and `max` over `max_over_time`, which D115 and the README name.
- "a `sum` over lines that did not parse counts them only when it names `__error__`", given as a difference from Loki, and D115's "Loki counts
  them": Loki 3.7.11 does so only for a `sum` without labels. `sum by (app)` and `sum without (st)` over such lines are 400 there too (I
  asked). The README has that right, but it says an `unwrap` is never counted so: Loki answers
  `sum by (__error__) (sum_over_time(… | json | unwrap st [1h]))` with a number for each error, where viz refuses. Say that it differs.
- **Fix.** Name the three pairs; write "a `sum` without labels".

### F4 (minor): the refusal blames a parser where there is none

`avg(count_over_time({job="a"}[1h]))` over lines with a trace id beside them is refused with "A parser (json, logfmt, regexp) makes a label of every
field …". The query has no parser; what lies beside the lines made the series, which is the very case of D115. It also advises `sum by` to
somebody whose `sum by (order)` was refused. **Fix.** "Every distinct set of labels is a series: what stands beside a line (a trace id)
and every field that a parser finds count." (`engine/wasm-query/src/logs.rs`, `fewer_series!`.)

### F5 (minor): half of my mutants were not caught by the tests of `engine/logql`

Table below. Worth a test each: metadata called `__error__` under a plain count (R1); a line that did not parse below `rate(… | unwrap …)` with
`sum by (__error__)` (R4); `| __error__=""` written before the parser, which must not count as asking (R10); an error where the range and the
aggregation above it both group (R14); and bytes that are given back (R5, R6), without which a query is refused too early.

### Nits

- **F6.** `logs.rs`: the macro was put between `lq_err` and its comment, so "A LogQL error as the binding types it" now describes the macro.
- **F7.** `feed.rs` names `logscan.rs` of `engine/wasm-query` as its caller. That file does not exist in this commit.
- **F8.** A stream whose own label is called `__error__`, with metadata beside its lines and no stage in the query, was refused on `main` and is
  counted now: the short way in `RangeAcc::row` looks for `__error__` among the metadata only. Nobody sends this; one more condition would make both
  ways agree. Of my 12,000 queries 11 are answered with `merge` and
  refused without it; those I looked at were all this.
- **F9.** A line filter's regular expression is now compiled once in the plan and three times in the query (`selectors`, `query_range`,
  `Pipeline::compile`); it was once. Read, not measured.

## What I tried that held

- **The same numbers.** A generator of my own, on both engines in one program: 1,500 sets of streams and 12,000 queries, range and instant.
  Values 0.1, -0.7, ±1e16, 1e308, NaN, ±Inf, -0, "abc" and empty; metadata that has the name of a stream label, or is empty; `app` as a stream label
  and a parsed field; `__error__` as metadata, as a stream label and as a JSON field; offsets of both signs; ranges shorter and longer than the step;
  nested aggregations; `drop`, `keep`, `label_format`, `line_format`, `regexp`. Against `main`: 6,309 answers the same, 42 differ by less than 1e-13 of
  the value, **none** by more, none has a series or a point more or less, none that `main` answers is refused. 304 that `main` refused are answered:
  those printed were lines between two windows, and F8. 5,233 errors are the same text, 77 name another line, and 35 another error first.
  About half of the queries fail on both sides, because the data has so many errors; that half compares little.
- **Memory.** 29,900 lines, each with two values of its own, or JSON with one, at the default limits (32 MiB, 20,000 series):
  the most held was 22.8 MiB natively; in WebAssembly the whole memory was 25.4 MiB, against 22.4 for `main`'s refusal of the same query.
  `sum by (order)` with a group a line is refused at 20,000 series or by the bytes, as it should be.
- **Time.** `sum(sum_over_time(… [1h]))` with 29,900 values at 11,000 steps, refused before: 0.21 s; `main` with `| keep v`: 0.34 s.
- **Errors.** `|~ "a" or "("` and `!~ "("` are `bad_data` with line and column. Loki: 400 for both.
- **Lines that did not parse.** 19 forms over the same three lines, put to viz and to Loki 3.7.11: 15 agree. Two are the known difference (a `sum`
  without labels), one is the `unwrap` of F3, and `| __error__=~".*"` is 400 in Loki and counts here, which follows from viz's own rule.

## What I only read

- **Split reads.** There are none for LogQL: `query/src/signals.ts` gives all files and the whole tail to one engine call, and the grouping runs
  after duplicates are removed. Nothing is joined afterwards, so no part can group differently.
- **Old and new side by side.** The engine lives inside viz-query; the ABI stays 13 and no message between Workers changes. The ruler and the MCP
  server do not ask LogQL questions. A rollback only brings the refusals back.
- **`Feed`.** Nothing in the service calls it. It shares `Lines` and `RangeAcc` with the normal path, so its code is not apart, but
  `skip` is false there and `settled` is never asked.
- **The step limit.** The engine now counts steps as the route in `sigroutes.ts` already did; the two agree.

## Mutants

My own, each on a copy of `engine/logql`, after its tests had passed there (`--lib`, `api`, `feed`, `semantics`, `limits`; not `props`, not
`conformance`, and not the tests of `engine/wasm-query` or `query/`). 7 of 14 were caught.

| # | change | result |
|---|---|---|
| R1 | the short way takes a row whose metadata is called `__error__` | **survived** |
| R2 | the short way ignores metadata that the grouping keeps | caught, `feed` |
| R3 | unparsed lines are counted under `without` | caught, `feed` |
| R4 | unparsed lines are counted although there is an `unwrap` | **survived** |
| R5 | samples turned into points are not given back to the meter | **survived** |
| R6 | a series' points are not given back at the end | **survived** |
| R7 | `min` merges over `max_over_time` | caught, `feed` |
| R8 | equal values under a `sort` stay as they were made | **survived** (perhaps no change: they may be made in that order) |
| R9 | a bad regular expression of `!~` is found only when it runs | caught, `feed` |
| R10 | a filter on `__error__` before the parser counts as asking | **survived** |
| R11 | `or` and `and` filters do not count as naming `__error__` | caught, `feed` |
| R12 | the series of one stream is used for the next | caught, `api` |
| R13 | values of one time are added in order of arrival | caught, `feed` |
| R14 | an error is passed over where the range and the aggregation above it both group | **survived** |

## Not checked

The end-to-end suites (they need a stage), the vitest suites (the author's run was not repeated), Grafana, anything on Cloudflare, and the claims about
PromQL and TraceQL names on the query page apart from `approx_topk`, which is refused by name.
