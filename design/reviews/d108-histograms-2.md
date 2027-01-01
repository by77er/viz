# Second review of the branch that stores OTLP histograms and summaries (D108): the repairs

Reviewer: not the author, and not told the reasons. Branch `claude/cloudflare-observability-platform-ibaqya-histograms` at `65954fae` against `origin/main`
(`05659f62`), 2026-12-31. Line numbers are those of `65954fae`.

"Measured here" is this shared machine, Node 22, the `edge/src` of both commits bundled unchanged, with stand-in shards that keep the real `SeriesWindow`.
**Nothing was measured on Cloudflare.**

## Verdict: approve with changes

The repairs of the first review do what they say: I found no wrong value, no split histogram and no wrong count in some 5,500 random requests at the limits. One thing has to be
repaired before the merge: the branch says that what a request holds is bounded whatever its shape, and for one shape that is not so (**P-4**, major, described to the lead only;
on `main` for gauges and sums, new here for histograms and summaries). A small fix is tried and passes all tests. The other findings are minor.

## What became of the findings

| | Now |
|---|---|
| HR-1 | **Repaired.** The gauge beside a bad string, a wrong JSON type or a deep value is stored. A rest: HR-10 |
| HR-2 | **Repaired.** Both points are stored, the later one is read, the answer has a count of 0 and a text that names the metric |
| HR-3 | **Repaired as far as it can be seen here.** The same 8,192 points, a quarter histograms, live ArrayBuffers while the shards answer: 9 MiB for one request, 47 for four, 126 for ten (33, 142 and 374 MiB in the first review, whose figures include the heap). Ten at once are still about a whole isolate, and the README says that the six-batch rule was not measured on Cloudflare |
| HR-4 | **Repaired.** See "What held" |
| HR-5 | **Repaired.** Its mutants N1, N2 and N16 are killed now (X5, X4, X9 below) |
| HR-6 | **Repaired** for histograms, summaries, their scopes and resources; gauges and sums stay as they were, and a test holds that (X6) |
| HR-7 | **Recorded** in the README's known risks, as proposed |
| P-1, P-2 | **Repaired** in what I tried |
| P-3 | **Repaired but for a rest**, P-6 |

## New findings

### Major

**P-4** (fix before the merge) and **P-5** (on `main` today and unchanged by the branch, so not a reason to hold it) are described to the lead only. `edge/README.md:426` ("bounded whatever its
body's shape") and the model below it are not true until both are repaired.

> **Both repaired** in #54 (D140).

### Minor

**HR-9. An ordinary request that repeats the same histograms can lose some of them to `maxLabelBytes`, while its size, its series and its batches are far below their limits.**
*Reproduce* (measured here): 512 histograms (14 bounds, 4 attributes) in 16 exports, 8,192 points, 3.2 MiB, with a resource of the Java agent's kind (17 attributes): 1,958 of 8,192 points are refused as "did not
fit the limits of one request". The series table is 8.4 of 16 MiB, the batches 10.4 of 48 MiB, the labels read 128 of 128. With 17 Kubernetes and cloud attributes more, 311 of 4,096 points (256 histograms, 16 exports), and
4,407 of 8,192 (32 exports). With the resource of 5 attributes nothing is refused (61 MiB read). Gauges are far from it: 48,000 points with the largest resource read 83 MiB.
*Should:* `docs/pages/90-changelog.md:20` says that an ordinary request "is far below both"; D108 gives only the figure for the small resource. The refusal itself is right, names the setting, and does not happen
with the documented batches of 500; it takes a sender that catches up without a cap.
*Fix:* say it in the README beside "A large batch loses histograms" and in D108, and weaken the changelog. Or read a histogram's labels once for all its series, since only the name and `le` differ.

> **Said** in `edge/README.md` ("Known risks"), D108 and the documentation's changelog. The labels are not read once for all series of a histogram: a series' hash runs over its labels in the order of their names, and `__name__` and `le` have others before and after them, so nearly all of it would be read again.

**HR-10. Some JSON fields of the wrong type still cost the request its gauges, or are taken without a word.**
*Reproduce* (measured here): beside a gauge, `"histogram": 5`, `"histogram": {"dataPoints": {}}`, `"summary": {"dataPoints": "x"}` or `"exponentialHistogram": []` answers 400 and stores nothing. A histogram point with `"flags": "1"` (a string,
which the JSON mapping of protobuf allows for a uint32) or `"flags": "x"` is stored with its values, and not as stale or refused.
*Should:* `contracts/BATCH.md:247`: such a field "refuses the point, or the points of the metric". `main` answers 400 to the first four too, so no sender loses by the branch.
*Cause:* `decodeOtlpJson` reads the data message and its list outside `faultOf`; `otlp.ts:1206`. *Fix:* either the sentence (a data message or a list that is not one is 400) or the code; for `flags`, a decimal string is its number.

> **Repaired:** `contracts/BATCH.md` says that a data message or a list that is not one is 400 for the request, since there is no point to count. `flags` as a decimal string is its number, and anything else refuses the point.

**HR-11. Three promises have no test.** By mutants of mine that all 243 tests let through:
- X12: when a shard's map is newer and the request is sent again, what the *first* attempt was refused is reported. At the series limit the answer would then say that everything was stored. The code is right (`route.ts:561`); a test
  with a stale epoch and a limit in one request would hold it.
- X11: the comparisons made to sort a label set are left out of `labelBytes`, which `contracts/BATCH.md` promises to count.
- X14: the refusal's text says how many series are active "on the fullest" shard; with the count of whichever shard answered last nothing fails.

> **Repaired:** a test for each in `edge/test/limit.test.ts` and `request-cost.test.ts`, and the mutants W13, K26 and W14.

**P-6** (a rest of P-3) is described to the lead only. What can be said here: D108 (13) has "about half a second of CPU (modelled)" for a request at `maxLabelBytes`; measured here it is 0.7 to 3.1 s.

> **Repaired:** UTF-8 is checked faster since #54, the name of a metric counts too, and D108 and `edge/README.md` have what was measured.

### Nits

- `contracts/BATCH.md:70`, "each series in its arrival order still": not for a bucket series that several points share because they differ only in an attribute of their own named `le`. Points with `le` = 1, 2, 1 at one time are written 1, 1, 2, so the
  second is read and not the third (measured here). One sentence is enough.
- "At most six of its batches are in memory at once": while the fingerprints are made it can be seven, six kept and the one being hashed (`route.ts`, `identify`; by reading).
- `batch.ts:638`, `series.length = pointSeries`, does nothing any more: only `make` uses the table, and there a batch ends with its rows (X1 survives for that reason).
- `test/admission.test.ts` has tests that run out of their 5 s when the machine is loaded, and leave what they injected behind for the next ones (seen twice here, with the load at about 5). `scripts/mutants.mjs` knows a run in which every failure
  ran out of time, but counts one with such followers as killed.

> **Done:** the sentence is in `contracts/BATCH.md`, "seven" in D108 and `edge/README.md`, the line is gone, a test that runs out of time leaves nothing behind, and `scripts/mutants.mjs` takes no failure after one in the same file as a result.

## What I tried that held

- **The answer at the series limit, and a full buffer.** 5,500 random requests of gauges and histograms over small batches, with other senders taking room between the sends, and with little buffer in a quarter of them: 2,745 of the runs met the
  limit. Every count was exact, every histogram stored whole, nothing was stored where the answer says so, and each refused request was taken when sent again. At most 13 appends for one request.
- **413 after a part was stored:** possible in `appendAll` alone when a shard's cap is smaller than `edge`'s, but the real `reserve` answers `too_large` before anything is appended (`shard.ts`; by reading).
- **Can a healthy body be taken for damaged?** Not in what I tried: no scope, an empty one, a field twice, `dropped_attributes_count`, unknown fields of every wire type, a scope in two messages, a length with a needless byte, an empty
  value, a negative integer and a value nested 40 deep are stored by both commits. Refused now, and stored by `main`, are only a field that runs past its message and a group (wire type 3) inside a scope: no encoder of
  proto3 writes either. The five bodies that a real Collector 0.167.0 sent in the first review are read without a refusal. So 400 for the 21 damaged bodies is right.
- **Costly shapes that are bounded:** 90,000 resources; 1,900 services with names of 8,000 bytes; a million empty scopes; three million empty histogram points; a million metrics without points; 60,000 scopes under a resource of 1,000 attributes;
  400,000 exemplars on one point: at most 0.8 s and 58 MiB, in each case close to `main` or, where `main` skipped the part, under 0.5 s.
- **Spans and logs:** 60,000 repeated or distinct attributes, values that escape to six times their size, wide resources by turns: the same answers as `main` and memory of the same order.
- **Batches:** four exports of 8,192 gauges with a Kubernetes resource are 12.7 MiB of batches, where `main` makes 49.1. A body of wide series: 14 MiB of live ArrayBuffers instead of 55.

## My mutants

14, not from the author's list, on a copy whose unmutated suite had passed (243 tests), each with a module cache of its own. **10 killed, 4 survived.** X14 seemed killed at first,
by a test that ran out of time, and in a second run by three tests of which one ran out of time and pulled the others down; in a third run all 243 passed.

| | Mutant | Result |
|---|---|---|
| X1 | the series of a point that is cut off stay in the batch's table | **survived**; the line has no effect any more |
| X2 | the points of a series put together by their first series, not by the count | killed |
| X3 | what is compared in vain counts entries and not bytes | killed |
| X4 | which metric a series is of is forgotten when that table grows (N2) | killed |
| X5 | the marks of a point's rows are lost when the rows grow (N1) | killed |
| X6 | colliding attributes of a resource sorted for gauges as well | killed |
| X7 | bad UTF-8 in a gauge is replaced and not 400 | killed |
| X8 | JSON: a value nested too deep in a histogram accepted | killed |
| X9 | JSON: a histogram point with too many values stored (N16) | killed |
| X10 | the limit lowered after the first refusal already | killed |
| X11 | the comparisons of the label sort not counted | **survived** (HR-11) |
| X12 | what the attempt before a re-route was refused is reported | **survived** (HR-11) |
| X13 | an append that throws counts as nothing stored | killed |
| X14 | the count of the last shard reported, not of the fullest | **survived** (HR-11) |

## What I did not check

- Anything on Cloudflare: memory, CPU as billed, ten requests at once with the six-batch rule.
- A Prometheus server, Vector, Telegraf and the SDKs themselves: read or reasoned about only as far as the wire format goes. The author's own mutants, benchmarks, differential run and workerd memory table: read, not repeated.
- The spike's scripts, the end-to-end suites, Grafana and the composed images. Upgrade and rollback only by reading: no stored format, field or status is new.
