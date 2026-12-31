# Review of the branch that stores OTLP histograms and summaries (D108)

Reviewer: rev-hist, who did not write it. Branch `claude/cloudflare-observability-platform-ibaqya-histograms` at `d3ec0f37` against
`origin/main` (`c98a86f1`). Line numbers are those of `d3ec0f37`. Three commits came later (`6999d098`, `271f100b`, `8b1d322e`: a benchmark
script, the documentation page, the README); I read them, and they change none of the findings.

"Measured here" is this shared machine, Node 22, the `edge/src` of both commits bundled unchanged, with stand-in shards that keep the real
`SeriesWindow`. "Runner" is a GitHub runner. **Nothing was measured on Cloudflare.**

## Verdict: approve with changes

What viz stores of a histogram or a summary is right. I compared it with a real Prometheus 3.17.0, with what the Java agent and the .NET and Go
SDKs really send, and through a real Collector, and found one difference (HR-6). Tenant isolation, the stored formats and a rollback are not touched.

What must change before the merge is around it. Senders of gauges and sums do notice this change (HR-1, HR-2), and an ordinary large Collector batch
now needs several times the memory it did (HR-3, to be measured or removed). Three more findings can be used against a running viz and are only
named here: **P-1** (major, new in this branch; a tried fix is with the lead), **P-2** and **P-3** (major, on `main` today).

## Findings

### Major

**HR-1. One string that is not UTF-8, or one field of the wrong JSON type, in a histogram, a summary or an instrumentation scope now costs the whole
request, its gauges and sums included.**

*Reproduce* (measured here). A request with a gauge `g`, which `main` stores in every one of these cases with status 200:

| What else is in the request | `d3ec0f37` |
|---|---|
| a histogram with an attribute value of the bytes `61 ff 62` | 400 `malformed protobuf: invalid UTF-8 in string`, nothing stored |
| only the gauge; its scope has such a byte in its name or in an attribute | the same |
| only the gauge; its scope has an attribute nested 18 deep | 400 `attribute value nested too deeply` |
| JSON: a histogram with `explicitBounds: [1, null]`, `count: 2.5` or an object as `timeUnixNano` | 400 `malformed OTLP JSON: …` |
| JSON: only a gauge; its scope has a number as `name`, or an attribute whose value is a plain string | 400 `malformed OTLP JSON: …` |

It is not one sender's own loss. Collector 0.167.0, set up as `docs/pages/30-ingest.md` shows and answered by this decoder, passed on a scope name and an
attribute with such a byte and then logged "Exporting failed. Dropping data. … HTTP Status Code 400 … dropped_items: 408": the whole batch, with the gauges and
sums that `main` stores from the same body.

*Should:* `contracts/BATCH.md:239-241`: a point that does not fit "is refused on its own (`partial_success`), and the rest of the request is stored. So
histograms never cost a request its gauges and sums". The OTLP specification, "UTF-8 String Handling": decoders "SHOULD replace invalid UTF-8 sequences … with the Unicode
replacement character", and a Collector "MAY pass them through without inspection". Prometheus 3.17.0 answers 200 to
a bad byte in a histogram's attribute and in a scope's name and stores everything; viz's own traces and logs replace the bytes. README:1402 lists the strings
as a known risk, but not the JSON fields or the nesting, and the repair is small.

*Cause:* `main` skipped these parts unread; now they are read with a decoder that throws for the whole request. `edge/src/otlp.ts:607-611, 618`
(`string`, 632-637), 783-787, 835-839 (`keyValue`, 853-872; `anyValue`, 880). JSON: `bad` (986), from 1028, 1073-1083, 1126-1155, 1173.

*Fix:* U+FFFD for bad bytes; a scope attribute nested too deep refuses the histograms and summaries of that scope, not its gauges and sums, which do not
use it; a histogram or summary point with a field of the wrong type is counted as refused. The ingest branch (D116, point 4) does the first two for
what `main` reads and removes `checkUtf8`, which `otlp.ts:5` imports here: whichever is merged second must carry the rule into these new readers.
*Test:* the rows of the table; the gauge is stored each time.

> **Repaired.** What cannot be read of a histogram, a summary or a scope costs the points it belongs to; bytes that are not UTF-8 become U+FFFD (D108, item 10). What was left is HR-10 of the [second review](d108-histograms-2.md).

**HR-2. Gauges and sums of existing senders change: where two scopes send the same series, viz shows the other scope's value from the deploy on, and
refuses points that it stored until now.**

*Reproduce* (captures from a runner, decoded here):
- *Another value.* .NET SDK 1.22.0, a program with two meters that both have an UpDownCounter `active`, five exports: `main` shows 11 in each, `d3ec0f37`
  shows 3, and two points of every export are reported as refused. Of two points with one timestamp `main` keeps the last and the branch the first. So a
  chart falls from 11 to 3 at the deploy and is back at 11 after a rollback.
- *Points lost.* Two scopes at two times in one request, as in a Collector's batch that spans the update of a library in a service with a fixed
  `service.instance.id` or none: `queue` is 3 in `lib` 1.0 and 11 ten seconds later in `lib` 1.1. `main` stores both points, and so does Prometheus 3.17.0. The branch refuses the newer one.
- *"The first" is not the same one twice.* The Go SDK 1.48.0 sends the scopes of an export in random order. Three libraries with a counter `requests` of
  100, 200 and 300, twelve exports: stored are 300 200 100 100 100 100 100 100 100 300 300 100 (`main`: 200 100 300 300 300 300 300 300 300 200 200 300).
  Both are useless to `rate`; the rule does not repair this case, and for it the two above are paid.

*Should:* existing senders of gauges and sums notice nothing. That is D108's own reason to leave the scope out of their labels ("viz has stored those since
its first OTLP release"). To be fair to the rule: of two points with one timestamp Prometheus, as it is shipped, also keeps the first, without a word.

*Cause:* `edge/src/otlp.ts:359`, 369-382.

*Fix:* for gauges and sums store what `main` stores, and say it: OTLP lets `partial_success` carry a text with a count of 0 as a warning. I tried what
Collector 0.167.0 does with that: it logs "Partial success response" with the text and `dropped_data_points: 0`. It is the alternative that D108 does not
weigh; the list has only "Keeping one of two colliding points *without a word*", and no reason against it. Histograms and summaries keep the refusal:
nobody has any stored yet. If gauges keep it too, then only for a second point of the same series *and time*, with the last one kept. Then also correct
README:193 ("One scope is never written over another") and D108 (12) ("one scope no longer overwrites another … It works where the two are in one request,
which is how an SDK sends them"): both hold within one request only, and the Go SDK shows what that is worth.

> **Repaired** as proposed: both points are stored as before, and the answer has a count of 0 and a text that names the metric (D108, item 12).

**HR-3 (major until measured). A Collector's default batch, if a quarter of it is histograms, now needs several times the memory it did, for four to five
times as long.**

*Reproduce* (runner, Node 22): decode and `appendAll` of both commits, shards that answer after 40 ms, ArrayBuffers and heap after a collection, over the
idle process. 8,192 points, a quarter of them histograms (14 bounds, 4 attributes, 5 of the resource), 1.6 MiB of protobuf:

| Requests at once | `main` | `d3ec0f37` |
|---|---|---|
| 1 | under 10 MiB, for 0.10 s | 33 MiB, for 0.45 s |
| 4 | 18 MiB | **142 MiB** |
| 10 | 60 MiB, for 0.4 s | **374 MiB**, for 1.7 s |

With the resource of the Java agent: 26, 131 and 340 MiB (`main`: 4, 43, 120). Without histograms there is no difference (23 to 29 MiB for 4, about 70 for
10). The request becomes 18 batches of 16.7 MiB, where it was 2 of 2.0 MiB.

*Should:* an isolate has 128 MB, the code and what V8 holds included, and one that goes over loses all its requests, other tenants' too. By default a
Collector puts 8,192 points into a batch, without an upper bound, and has up to ten requests under way (its documentation at v0.167.0). How many of them meet in one isolate nobody knows:
README:471 and 1389 say that nothing was measured on Cloudflare or with requests in parallel. That was a small gap while such a request took hostile
input; now it is ordinary. D71 names this as a reason to decide again, "metrics with wide resources reach 16 MiB decoded"; it has come true (README:463: 8,200
histograms, 16.00 MiB), and D108 does not say so.

*Cause:* `edge/src/route.ts:467-475`: every batch of the request is built and hashed before the first append, and all are held until the last.

*Fix:* measure it on a stage before the merge: ten such requests at once, then the memory and `exceededMemory` from the analytics API. If it holds, this
becomes a line in the README. Or remove it: keep sizes and fingerprints for `reserve` and encode a batch when its turn comes, one for each shard at a time.

> **Repaired.** At most six batches of a request are in memory, and the points of a series are put together (D108, item 13): 9, 47 and 126 MiB for one, four and ten requests in the second review. Not measured on Cloudflare.

**P-1, P-2, P-3** (major) are described to the lead only.

> **Repaired** with D108, before the first release that stores histograms.

### Minor

**HR-4. At the active-series limit the answer calls points refused that were stored, when a series has points in two batches of a request; and
sometimes fewer are stored than on `main`.**
*Reproduce* (runner, a test beside those of `limit.test.ts`, with its stand-in shards): room for one series; the first batch has points of the new series A and B, the
second has B again ten seconds later. The shard refuses the first and names B, then takes the second. The answer says 0 stored and 3 refused; 1 is stored. Over
400 random requests of gauges, one to four export cycles in each (measured here): 90 wrong answers (154 points called refused and stored, never the other way
round), and 94 requests of which fewer points were stored than on `main`. On the whole the branch is far better there: 52,602 points stored against 43,423, and no
request sent back, where `main` sent back 100. With one cycle in a request: no wrong answer, never fewer.
*Should:* OTLP: `rejected_data_points` is "the number of … data points … it rejected"; `route.ts:549`: "a point whose series are all active is never refused".
*Cause:* `route.ts:393-396` goes on after a refusal, so a later batch can make a refused series active; 574-577 leaves it marked for good.
*Fix* (tried on a runner: `tsc` is clean, the 209 tests and the new one pass; no wrong answer in the 400 requests): remember the series of the batches that were
taken and remove their marks before the next round. A series that is active cannot be refused again, so the rounds still end. The existing test cannot see
this, because its `request()` (`limit.test.ts:199`) gives every point series of its own.

> **Repaired.** One batch is settled with a shard before the next is sent (D108, item 4), and random requests are counted exactly (`edge/test/limit.test.ts`).

**HR-5. "Whole or not at all" has no test for a request of more than 1,024 rows, which is 60 default histograms.**
*Reproduce:* mutant N1 below removes `g.set(this.rowPart)` (`batch.ts:428-430`), so the marks that keep a point together are lost when the row arrays grow.
All 209 tests pass. With it one of 400 histograms (7,200 rows) is cut in two by a batch (measured here); if one half is then refused, that is the wrong
quantile D108 (4) is about. N2 (the scopes of more than 256 series), N16 (JSON) and N18 survive as well.
*Fix:* in `histograms-model.test.ts` some requests of a few thousand rows and several hundred series, cut into small batches; one JSON histogram and one JSON
summary with 65,537 attribute values.

> **Repaired** with the tests proposed; N1, N2, N19 and N21 are mutants of `edge/scripts/mutants.mjs` now and are caught; N16 has a test. N3, N18 and N23 are about code that is gone.

**HR-6. Attributes whose names become the same label are joined in the order they arrive in; the specification, and Prometheus for a point, sort them first.**
*Reproduce:* a histogram point with the attributes `a_b=2`, `a.b=1`: viz stores `a_b="2;1"`, and `a_b="1;2"` when they come the other way round. Prometheus 3.17.0
stores `1;2` for both. viz does the same with the attributes of a scope (`otel_scope_a_b`), of which Prometheus keeps one.
*Should:* "Prometheus and OpenMetrics Compatibility": the values "MUST be concatenated together, separated by `;`, and ordered by the lexicographical
order of the original keys".
*Cause:* `join` (`otlp.ts:500`), used at 279 (scopes, new) and 473 (points). README:1418 has it as a known risk of the gauges and sums that are already stored.
Of histograms and summaries nothing is stored yet, so D108's own argument for `le="1.0"` applies: right now it costs nothing, later it splits series.
*Fix:* sort by the original key where two names collide, for histograms, summaries and scopes.

> **Repaired** for histograms, summaries, their scopes and resources. Gauges and sums stay as they are stored (`edge/README.md`, "Known risks").

**HR-7. At the active-series limit a histogram that can never fit keeps smaller ones out although there is room for them.**
*Reproduce* (measured here): a limit of 40 series, and in each export a histogram of 53 series before one of 17. Both are refused in each of four exports,
and the window has room for 36 more. *Cause:* a shard names what does not fit after the series before it (`shard/src/shard.ts:1369-1371`), and `edge` never asks
again about a series that was named. *Fix:* a sentence in the README's known risks is enough; it concerns tenants at their limit only.

> **Said** in `edge/README.md`, "Known risks", as proposed.

### Text and nits

- README:1397, "some 3,000 default histogram points" fit a request: that is for a resource of 5 attributes. With the Java agent's resource it is about 970 (runner).
  With batches of 500, as documented, nothing was refused with either.
- README:1156, "What did not change", leaves out that a sum or gauge without a name is refused now ("series without a `__name__` label"), where `main` stored one with a
  unit or a monotonic one as `_seconds` or `_total`. The refusal is right (`otlp.ts:320-322`).
- D108's alternatives give no reason against "Keeping one of two colliding points without a word" (see HR-2).
- `e2e/suites/histograms.e2e.mjs` cannot run here: its harness (`e2e/run.mjs`, `e2e/lib/`) is on the end-to-end branch, and only a commit message says so. Merge
  that branch first, or say it in the README of S31.
- `docs/pages/30-ingest.md`: Collector 0.167.0 warns that `otlphttp` and the `batch` processor are deprecated (`otlp_http`; batching in the exporter's queue). Both
  still work, and the page has the second way too. The first name was there before this branch.

> **Done:** the README has both figures and the refusal of a metric without a name, D108 the reason for the note, and the page the names that Collector 0.167.0 uses. The harness is on `main`.

## What I tried that held

- **Against Prometheus 3.17.0** (its OTLP receiver, `promote_all_resource_attributes` and `promote_scope_metadata` on), with bodies from an encoder of my own:
  17 forms of bounds, counts and sums, 7 summaries, attribute values of every type (arrays, maps, bytes, empty), a sender's own `le` and `quantile`, names and units.
  Equal sample by sample, apart from the differences that D108 announces and HR-6.
- **What SDKs really send** (captured on a runner): the Java agent 2.34.0 on a small HTTP service, 7 exports of 4 histogram points, 60 to 95 rows stored where `main`
  has 2 to 37; .NET SDK 1.22.0, 5 exports of 8 to 11 histogram points, 154 to 205 rows (`main` 34); Go SDK 1.48.0. Nothing is refused but the points of HR-2.
- **The JSON mapping**: `"NaN"` and `"Infinity"`, counts as strings and as numbers, enums by name, `null` for lists, scope, sum and counts.
- **Requests of gauges and sums**, random, against `main`, byte for byte: 4,985 of 5,000 give the same batches, counts and reasons; the other 15 differ by the
  rule of HR-2 and by nothing else. Of 10,000 damaged ones 9,119 are the same, 526 are refused by both with another text, 318 that `main` stored are now 400,
  because the scope is read now (HR-1); of the other 37, 30 are 400 instead of 413, 5 differ by HR-2 and 2 have a metric without a name. 6,000 Remote Write
  requests, half of them damaged: all the same.
- **CPU** (runner, median of 15, decoding, batches and hashes): 8,192 sums 31 ms on both commits, as JSON 39 and 40. With a quarter histograms 22 → 125 ms, 500
  histograms 21 ms (47 with the Java agent's resource).
- **The documentation**: the Collector accepts every setting shown and sends at most 500 points a request; the `transform` statement keeps both libraries' series.
- **Upgrade and rollback**, by reading: `edge` and `Shard` are one Worker script, and between an old and a new instance of either nothing changes: no field, status or
  stored format is new, and the change to `shard.ts` is a comment. A rollback refuses histograms again and leaves what is stored readable.
- **Isolation**, by reading: no new statement on tenant data; the tenant comes from the credential as before.
- **At the limit** every request got an answer, within the bound on the rounds.

## My mutants

23, none from the author's list, on a runner; in each of the six jobs the unmutated suite passed first. **15 killed, 8 survived.**

| | Mutant | Result |
|---|---|---|
| N1 | the marks of a point's rows are lost when the row arrays grow (`batch.ts:428-430`) | **survived**; wrong (HR-5) |
| N2 | the scopes of the first 256 series are forgotten when that array grows (`otlp.ts:376-380`) | **survived**; of 300 gauges that two scopes send, 256 are mixed again and 44 refused |
| N3 | `stored.answers` is kept when the pool map changes (`route.ts:525`) | **survived**; I could not show harm |
| N16 | a JSON histogram with too many attribute values is not refused (`otlp.ts:1112`) | **survived**; it is stored without the attribute that went over. For protobuf a test sees it |
| N18 | the rounds return to the first batch size after `too_large` (`route.ts:582`) | **survived**; only for a shard with a smaller cap |
| N19 | the stale flag is seen only when it is the only one (`distribution.ts:155`) | **survived**; no other flag is defined yet |
| N21 | counts past 2^64 do not wrap (`distribution.ts:187`) | **survived**; no sender has them |
| N23 | a full buffer after a refusal for the series limit is not reported (`route.ts:397`) | **survived**; probably the same behaviour |
| N4-N15, N17, N20, N22 | room not checked for samples, series or size; grants kept; refusals of an earlier round forgotten or counted twice; summaries alone not read; labels left replaced; arrays of a point not copied on growth; the schema URL of JSON not read | killed |

## What I did not check

- Anything on Cloudflare: memory of an isolate, requests in parallel, CPU as billed, how much a shard takes when each row has the 1 KB of labels of a Java agent.
- The Ruby, PHP, Rust and C++ SDKs; Grafana; the scripts and results of spike S31, whose stage had not run at `d3ec0f37`; the 8 composed images; the end-to-end suite,
  which I read and could not run.
- The author's own comparison with Prometheus, mutants and benchmarks: read, not repeated.
