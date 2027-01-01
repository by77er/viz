# Review of the third part of "the other findings of ingest" (D116)

Reviewer: not the author. Branch `claude/cloudflare-observability-platform-ibaqya-ingest-rest3` at `45a00300` against `main` (`0e668352`), 2027-01-01. One round.
"Measured here" is this shared machine, Node 22, `edge/src` of both commits bundled unchanged, and the engines as the branch built them. **Nothing was measured on Cloudflare.**

## Verdict: approve with changes

Nothing that I sent was lost, stored wrongly or counted wrongly, and I found no order of releases, no rollback and no setting in which the release tool lets a long value reach a reader that refuses it, but for the
risk it already names (L-5). What is left is text, and tests for five lines that can be broken without a test failing. L-1 and L-2 are sentences for what a sender sees, and belong in this change.

## Findings

**L-1 (minor, text): the counts of events and links can refuse a whole request, and the decision says they refuse nothing.** D116 says "It refuses no span", the README "refuses no span for it". `contracts/BATCH.md`
says it "never refuses a span" and, four lines on, "counts towards what one request may decode into", without saying what follows: 413, nothing of the request stored, and a Collector drops it.
A count of 1 takes about 65 bytes more in the row than in the request. Measured here, protobuf: 13,200 spans with four events each, every event with a count of 3, 7.9 MiB: `main` stores all
(13.0 MiB decoded), the branch answers 413. With 12,500 both store them. `contracts/LOGS.md` §1 says exactly this for log records since the review before; the same sentence is wanted in BATCH.md and D116.
The rule itself is right: to leave the counts out when a request is nearly full would make what is stored depend on the order in it.
**Repaired**: `contracts/BATCH.md`, D116 and `edge/README.md` say that such a request is refused whole with 413, and what a count takes.

**L-2 (minor, text): more units change than `1/s`.** `edge/src/otlp.ts:121` takes the `1` away in front of every `/`. Run on both commits, with the gauge `x`:

| Unit | `main` | Branch |
|---|---|---|
| `1/s` | `x_1_per_second` | `x_per_second` |
| `1/min` | `x_1_per_minute` | `x_per_minute` |
| `1/{request}`, `1/` | `x_1` | `x` |
| `1{r}/s` | `x_1_per_second` | `x_per_second` |

That is the better rule, and as far as I know Prometheus' own (not run against it here). But the changelog, D116 and the README name `1/s` only, and somebody whose panel lost `…_1_per_minute` will look for it there.
Say "a unit that begins with `1/`". (`11/s` and `m/s` stay as they were.)
**Repaired**: D116, `edge/README.md` and the review that the finding came from say so, as the changelog does. Prometheus 3.17.0 run beside it writes no 1 for `1/s`, ` 1 / s `, `1/h`, `1/min` and `1/{x}`.
`test/otlp.test.ts` has the units `1/min`, `1/{request}`, `1/`, `1 /s` and `11/s`.

**L-3 (minor, tests): five changes to the source that no test notices** (the whole suite of `edge`, 330 tests, passes with each). The code is right in all five; my own runs show it.
- M1, `spans.ts:288`: only events are looked at before the second try. A span that is over 256 KiB only by the count of a *link* would be refused. The test has such a span with events alone.
- M2, `spans.ts:87`: entries counted in place of distinct names. An event with a repeated name and 128 entries would lose its count.
- M6, `logs.ts:641`, `...last.filter(isNew)` without the filter: a record with an attribute `scope_dropped_attributes_count` of its own, under a scope with such a count, and without room for the scope's name, would get the
  name twice. That breaks the batch's rule of unique names, which the engine refuses the **whole batch** for, so this one deserves its test most.
- M8, `logs.ts:185`, `had.length < max`: values of one name that meet when the first is exactly as long as the limit. The second would be dropped and the record stored as if whole, where it is refused now.
- M12, `otlp.ts:121`, `/^1/` in place of `/^1$/`: `11/s` would become `_1_per_second`.

**Repaired**: a test for each, and for M11: a span that is too large by the counts of its links, 128 entries under 127 names, a record that has the scope's count itself, values that meet when the first is 8,192 bytes long,
and the units above. All six are in `edge/scripts/mutants.mjs` and killed.

**L-4 (nit): `contracts/TRACES.md` does not know the new attribute.** Who reads the files finds `events.attrs` and the links described there, as the OTLP attributes, and now meets one that the sender did not send. One line with a link to BATCH.md is enough.
**Repaired** so.

**L-5 (note, known): the release tool sees the switch only in the versions that Cloudflare keeps.** With the setting last on in a version older than the 100 kept, a release or a rollback below the floor is let through (run).
That is the risk from D69 in `deploy/README.md`, no worse here: batches with long values are in the shards for minutes. It is longer for what lies in the dead letters, which the rule's own text mentions.
**Left as it is**: known, and written down in `deploy/README.md`.

**Open by the repository's own rule, not by me:** `design-system/reviews/ingest-long-values/README.md` says that it waits for its design review. I did not judge the pictures.
**Done since**: `design-system/reviews/ingest-long-values/review.md`, approve with changes, which are made.

## What I tried that held

- **Everything else is as on `main`.** 21,600 random requests (metrics, spans and logs over OTLP in protobuf and JSON, Remote Write, Loki's push in both forms; names and values around every limit, damaged attributes): the same
  rows, routes, series ids, batch bytes and reasons, all of them.
- **Counts of events and links**, against an own model (the span with the attribute written out, decoded by `main`): 840 requests with 1,114 stored spans, protobuf and JSON, no difference. Among them events and links with 127, 128
  and 129 names, with the name taken, and with names repeated; 171 spans at the edge of 256 KiB are stored without the counts. Counts up to 4,294,967,295; in JSON also text, fractions, negative numbers, `null` and too large ones.
- **Long values with the setting on**, against an own model of a record's metadata: 69,604 requests, all four forms, limits from 8,192 to 65,535, values of one to four bytes a character around every limit, NUL bytes, names that meet, 126 entries in
  the resource, and in 36,000 of them all five fields beside the attributes: no difference in what is stored or how many are refused. With the setting off, they are among the 21,600 above.
- **From the sender to the answer**: 2,564 records, 852 with a value over 8,192 bytes, through `edge`, flush, a merge and a log query: from the shard's batches, from the files, from both, and from the merged file, each value as sent (200 comparisons).
- **What an engine from before does**: of 120 segments it refused exactly the 114 with a long value. It merged the files with long values to a file with the same answer, so files need no floor, as the contract says.
  (That engine is `main` at c98a86f1, older than what serves now.)
- **The rule `log-metadata-values`**, 16 cases against its functions with the file as it is: refused when either reader that serves is not stamped, when only viz-ingest is released, when two versions serve, when the value is a JSON number or
  8,192, when the setting is a secret, when an older viz-query or viz-ingest is released or rolled back to, alone, after the setting was on and off again. Allowed: both readers stamped, and back to a stamped release. A blank value passes the
  tool, and `edge` answers 503 to logs and stores none, so nothing wrong is written.
  In the release that only brings the readers, any order of promotion is safe, because nothing writes such a value.
- **Memory of the engine** (WASM linear memory, measured here, one run each; rows of 65,000 bytes of metadata, in one value or in eight):

| Rows | Engine | Flush of a segment of 4 MiB, peak MiB | Largest merge: files, MiB in, peak MiB |
|---|---|---|---|
| random text, eight values | c98a86f1 | 20.0 | 4, 14.9, **70.3** |
| random text, eight values | branch | 18.9 | 4, 14.9, **74.4** |
| random text, one value | branch | 22.6 | 4, 14.9, **70.3** |
| one trace, its first bytes different, one value | branch | 15.1 | 8, 7.5, **51.9** |
| the same trace in every row, two merges deep | branch | 9.1 | 8, 2.2, **14.6** |

  One long value needs no more than eight short ones did. A log query over the merged file stays at 73 MiB or less, and is refused by its budget (422, `max_decoded_bytes`) where the rows do not fit 32 MiB.
- **Texts**: the limits, the setting, the two releases and the floor in BATCH.md, LOGS.md, D116 and the READMEs agree with the code; the refusal names the limit that is in force; the page of limits follows the product's own setting.

## Mutants of mine, on a copy whose unmutated tests had passed (330 of 330, `tsc` clean)

The whole suite of `edge` for each, with a fresh module cache. M7 changes no result, only how it is come by; it is not counted as a gap.

| Mutant | |
|---|---|
| M1 a span over 256 KiB by the count of a link is not tried without it | **lives** |
| M2 entries counted in place of distinct names | **lives** |
| M3 127 names are as many as 128 | killed |
| M4 a link's count over 2^31 is negative | killed |
| M5 bytes of a record's own values counted as characters | killed |
| M6 the scope's count is added though the record has the name | **lives** |
| M7 a level is written out up to 128 KiB, not 64 | lives, same results |
| M8 a value joined to one that is exactly as long as the limit is dropped | **lives** |
| M9 an empty setting is refused | killed |
| M10 a setting with a fraction or an exponent is taken | killed |
| M11 `1 /s` with a blank is not `1/s` | lives (nit) |
| M12 a `1` is taken away in front of anything | **lives** |
| M13 an event name keeps the limit of 8,192 bytes | killed |

## Not looked at

Anything on Cloudflare; the Rust tests and the suites of flush, compact, query, stack, deploy and docs (not run again; the author's results are in the READMEs); merges of rows that also have lines near 256 KiB; PyArrow and DuckDB over files
with long values; `scripts/senders/trial.mjs` and its table; Prometheus beside the decoder for units; the pictures; the `control` and `ingest` end-to-end suites.
