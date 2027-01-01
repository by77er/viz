# Review of "the series of a point is found again by its own attributes"

Reviewer: not the author. Branch `claude/cloudflare-observability-platform-ibaqya-ingest-rest` at `4254ae30` against `main` (`83190574`), 2027-01-01. One round.
"Measured here" is this shared machine, Node 22, `edge/src` of both commits bundled unchanged. **Nothing was measured on Cloudflare.**

## Verdict: approve with changes

No point got another series than on `main`, in anything I sent. The changes are one wrong number in the public docs (SN-1) and three tests (SN-2); neither needs a change of the code.

## Findings

**SN-1 (minor): the changelog page still says 128 MiB.** `docs/pages/90-changelog.md:16`: "One ingest request has two more limits: 128 MiB of labels read for an OTLP metrics request", and so twice in
`docs/site.json` (the page and its Markdown). The limits table, `contracts/BATCH.md`, D108 point 13 and `limits.ts` say 32. `/openapi.json` gives no figure for this limit, so nothing is wrong there.
Repair: 32 MiB in the page, and generate `site.json` again. Seen by reading.

**SN-2 (minor): three mutants survive all tests, and two of them change what is stored.** The code is right in all three; nothing would say so if it stopped being.

| Mutant | What it would do | How I saw it |
|---|---|---|
| R2, `otlp.ts:584`: a histogram that is refused is remembered like a stored one (`if (node > 0)`) | the next equal point is stored under series of an earlier point | my generator: 1,310 of 12,000 comparisons differ |
| R7, `batch.ts`, `addSeries`: what stands before `le` is lost when the table grows between the first bucket and the second | a bucket with wrong labels | needs a first bucket that the request had and a second that it had not, where the table is full between them: 24 of 5,000 requests in a sweep of sizes |
| R8, `otlp.ts:514`: a refused point that is found again gets another reason | a wrong reason in the answer | 663 of 12,000 comparisons differ |

Repair: for R2 a histogram refused for its labels, twice, beside one that is stored; for R7 the sweep (two histograms of one metric and equal attributes, bounds `[1]` and `[1, 1000.123456789]`,
behind a label whose length goes from 1,500 to 4,000); for R8 a point with too many labels, twice. All three also survive the whole suite of `edge` (305 of 305 pass).

**SN-3 (minor): an ordinary shape can meet `maxLabelBytes` before `maxDecodedBytes`, just below the latter.** `contracts/BATCH.md` says "a request of ordinary points reads little more than its series table
holds and meets `maxDecodedBytes` first", and `limits.ts:78` "up to about 1.5 times". For points of few series it is 1.7 to 1.8 times, because the first series of a point is read twice (once for its size) and
the sum and the count whole. 4,200 summaries with only a sum and a count, a resource of 40 attributes (six of them Kubernetes labels that begin alike), in two exports: 15.8 MiB of series, 58.6 MiB read on
`main` and all stored; now 32.0 MiB read and 3,812 of 8,400 points refused. With 3,900 (14.7 MiB of series, 31.2 MiB read) all are stored. It is a narrow band, far beyond the documented 500 points a batch, and other shapes gain
much more (below), so I would change the two sentences and not the limit. Measured here.

**SN-4 (note): what becomes slower.** Points that are all new and have large labels of their own: 1,000 gauges with one value of 7,900 characters 36 to 51 ms (the part is hashed also when there is no room to remember it).
It is bounded by the size of the body. The README has the other case, ordinary gauges and sums, about a tenth. Measured here, best of three.

## What held

- **Which series a point gets.** 8,001 random requests of my own, each as protobuf and as JSON, compared with `main` four ways: looked for from the first point, from a random number of bytes on, by default, and with
  room for 3,000 bytes only. 64,008 comparisons, 2,381,486 rows, 412,606 refused points: rows, values, series ids, entries, batches, routes, counts, notes and reasons identical, **0 different**. The requests are
  made to meet: one to three resources, which come again in several exports, with keys twice; scopes with and without name, version, attributes and schema URL; attributes that become one label
  (`a.b`, `a-b`, `a_b`), or `job` and `instance`; points that differ only in where a name or a value ends; empty values, NUL, two and three bytes a character, 8,191 to 8,193 bytes, 120 to 130 labels; attributes in
  another order; eight sets of bounds; histograms with and without a sum; metrics called `g`, `g_sum`, `g_bucket`; stale points; small limits for samples, series, size and batch. In 14,988 the branch read fewer label bytes.
  60 larger requests, where the look starts by itself after 4 MiB: 0 different.
- **The generator sees such faults.** Six of them put into the bundle: the parent ignored, the metric, scope or resource before taken, the sum read like a bucket were all seen; the sixth is R1 below.
- **`Seen` alone.** 900,000 random lookups against an exact model, with parts of zero length, 0x00, 0xfe and 0xff: 321,996 found, 0 wrong. 52 pairs of parts with one hash and one length, by turns: 0 wrong.
- **The later buckets read from `le` on.** In the random requests above, attributes `le`, `l.e`, `l_e`, `le_`, `le.`, `Le`, `lea`, `l`, `ld`, `lf`, `quantile`, `quantild`, `Quantile` in the resource, the scope and the point, for histograms and
  summaries. Also where the first bucket was there before and the table grows at the second (5,000 requests): 0 different.
- **The hash in four parts.** 34,953 entries against FNV-1a 64 written with BigInt: texts of 1 to about 8,000 bytes, one to three bytes a character, and every byte 1 to 127 repeated 1 to 39 times: 0 different.
- **Cost.** 32 shapes measured before and after, best of three. Beside SN-4 the largest loss is a tenth (gauges that are all new under 118 labels, 130 to 144 ms); those that read many labels take half the time or less.
- **Ordinary senders.** 5, 17, 34 and 51 resource attributes; gauges, histograms with 14, 1 and no bounds, summaries with 0, 1 and 3 quantiles; 8,192 points, five exports of gauges, 16 exports of 512 histograms: none
  is refused more than on `main`. Two that lost points there are now stored whole: 512 histograms in 16 exports with 17 attributes (1,958 refused before) and with 34 (4,408). The author's 12 MiB for the first is right (12.4 here).
  Requests whose series exceed 16 MiB are refused as before, by `maxDecodedBytes`.
- `edge`: 305 of 305 tests on a copy, `tsc` clean.

## Mutants of mine, on a copy, with `request-cost` and `histograms-model`; the survivors again with all tests

| Mutant | Result |
|---|---|
| R1: no mark (0xfe) before the bounds | survived, and is **equivalent** as far as I can find: a bound's text always has a `.`, `+` or `-`, or is `NaN`, so it cannot pass for the end of a label |
| R2, R7, R8 | survived, SN-2 |
| R3: one term of the hash left out behind a text | caught, 5 tests |
| R4: the limit not asked between the series of a histogram | caught |
| R5: a name that is written again counts for nothing | caught, 2 tests |
| R6: the sender's own `le` not given back after a point | caught |
| R9: for a histogram the metric before is taken | caught |
| R10: room asked as if for one row | caught |

## Not looked at

The author's 61 mutants, `bench/differential.mjs` and the comparison with Prometheus were not run again; nor the suites of `shard`, `stack` and `docs`. No number of the README's workerd column was checked.

## What became of it

- **SN-1:** repaired. The changelog page says 32 MiB, and that ordinary requests read the labels of each series once.
- **SN-2:** each of the three has a test in `edge/test/request-cost.test.ts` and is a mutant in `edge/scripts/mutants.mjs` under its own number; the three are killed.
- **SN-3:** the two sentences are corrected, in `contracts/BATCH.md` and in `edge/src/limits.ts`. The limit stays.
- **SN-4:** `edge/README.md` names it beside the other case that became slower.
