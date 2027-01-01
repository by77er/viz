# Review of "the metadata of a resource and a scope, once for all their log records"

Reviewer: not the author. Branch `claude/cloudflare-observability-platform-ibaqya-sec-logs` at `01821183` against `main` (`842acdf2`), 2026-12-31. A short review, one round.
"Measured here" is this shared machine, Node 22, `edge/src` of both commits bundled unchanged. **Nothing was measured on Cloudflare.**

## Verdict: approve

What is stored is the same as on `main`, byte for byte, in everything I sent, and a record costs what it brings itself. No finding has to be repaired.

## What held

- **What is stored.** 24,000 random log requests of my own, half protobuf and half JSON, each a resource with one to three scopes and their records: 32,746 records stored, 22,234 requests with
  a refusal, 10,920 with both. Batches, counts, streams and routes are identical; 0 different. In 4,524 the reason of a refusal is another one (all for a record that breaks two rules, in the cases
  I read; `contracts/BATCH.md`, "Which reason", allows it). The lists were made to meet: names around `_`, names that begin another, names at the limit of 1,024, `__proto__` and
  `constructor`, first and last places, nested lists, empty values, values of two, three and four bytes a character at 8,192 bytes and just over, a NUL, 126 to 129 entries, sums around 65,536 bytes, and values over the limit
  replaced by the scope, by the record, or by neither.
- **Every other signal:** 5,409 random requests of metrics, Remote Write, traces, OTLP logs and Loki pushes: 0 different, 32 with another reason.
- **Work.** 13 shapes of many small items, in protobuf, two of them in JSON too: resource or scope metadata over the limit, a value over the limit, a record that passes the limit last,
  a scope that differs in one entry for every record, scopes without attributes, Loki entries and streams, data messages without points of alternating kinds. The work now follows what each item brings, or what is stored of it.
- **Ordinary requests:** not measured again; the author's table is in the README.
- `edge`: 225 of 225 tests on a copy, `tsc` clean. The author's 20 mutants were not run again.

## Mutants, on a copy, with all tests

| Mutant | Result |
|---|---|
| Z1: a value over the limit has no place among the written names | survived, and is **equivalent**: the place is found without it, and nothing is written there |
| Z2: a value of the resource or scope measured in characters | caught, `levels.test.ts` |
| Z3: a scope's entries written without its resource's | caught, `levels.test.ts` |
| Z4: a data message with one point is passed over too | caught, 12 tests |
| Z5: a resource's value over the limit or with a NUL is kept | caught, `levels.test.ts` |

## Note

**LG-1 (note, no change needed).** Z1 shows a few lines in `writeEntries` that do nothing: names with a value over the limit need not be put into `index`. Leaving them is harmless.

> **Left as it is** in #56. This review is published after the deployment (2026-12-31, 23:10 UTC).
