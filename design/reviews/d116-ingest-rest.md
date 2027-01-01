# Review of "the other findings of ingest" (D116)

Reviewer: not the author. Branch `claude/cloudflare-observability-platform-ibaqya-ingest-rest2` at `bf8bb4d9` against `main` (`054bc593`), 2027-01-01. One round.
"Measured here" is this shared machine, Node 22, `edge/src` of both commits bundled unchanged. **Nothing was measured on Cloudflare.**

## Verdict: approve with changes

No record, span or point was lost, doubled or counted wrongly in what I sent, but for the whole-request case of IR-2. IR-1 is one line and turns a suite red, so it belongs before the merge. The rest is text and two small gaps.

## Findings

**IR-1 (major, one line): the `control` end-to-end suite still sends a push without streams and expects it to be accepted.** `e2e/lib/control.mjs:59` asks the Loki API with `{"streams": []}`, as "one cheap request to
each API" that a good key answers with 2xx. The branch answers it 400 (`no streams in the push`). `e2e/suites/control.e2e.mjs:61` and `:194` wait for 200 or 204 from every one of these, so both tests will fail, the second only
after its 120 s. The pull request ran `ingest`, `ingest-senders` and the page's tests of `docs`, not `control`. Seen: the decoder run with that body on both commits; the suite itself was read, not run.
Repair: send a stream without entries, `{"streams":[{"stream":{"a":"b"},"values":[]}]}`, which is still taken and stores nothing.

**IR-2 (minor, and the text now): what stands beside the attributes can refuse a whole request.** `contracts/LOGS.md:101` says "They never cost a record", and so do D116 and the README. They are kept within the limits of the *row*
only. They also count towards the 16 MiB one request may decode into (`logs.ts`, `charge`), and past that the answer is 413, nothing is stored, and a Collector drops the request. Measured here:
8,192 records with a scope name of 43 characters and a version, 1,900 bytes of line and resource each: 15.4 MiB and all stored on `main`, 413 on the branch; with 1,850 both store it. 150,000 records of one character under the
scope `io.opentelemetry.logs` 1.0: 9.2 MiB stored, now 413. For ordinary libraries the band is the last 3 to 5% below the limit; for very short records or long scope names it is wide.
Repair: say it in the contract, in D116 and under "What somebody can notice". To leave the entries out once the request is nearly full would keep the promise, but make what is stored depend on the order in the request; I would not.

**IR-3 (minor): a JSON stream with `"values": null` is still acknowledged and lost.** `logs.ts` looks for `s.values === undefined` only; `null` becomes an empty list and the answer is 204. `"streams": null` is refused.
The contract says that a stream without `values` is refused. Repair: `s.values == null`. Measured here.

**IR-4 (minor): no test holds the limit of 128 names for a pushed entry whose names are collected one by one.** Mutant Q3 (`putOwn`, `<=` made `<`) stores an entry with 129 metadata names without the last of them, answers 204, and all
320 tests pass. The code is right: 129 names are refused. Repair: one Loki entry with exactly 129 names, in protobuf and JSON.

**IR-5 (note): two things the text could say.** (a) Values that differ only in bytes that are not UTF-8 (`a\xff`, `a\xfe`) are now one label value, so their points are one series; with equal times one of them is kept, though all are
answered as stored. Inherent in the choice, and only for damaged data, but D116 does not name it. (b) A push whose streams have neither `job` nor `instance` was one batch, and one call to one shard. Spread over two shards it is two batches,
each with a reservation first, so four calls (`route.ts`, `attempt`). D116 names the batches, not the reservations. Read, not measured.

**IR-6 (nit).** `route.ts:515`, "Senders repeat few routing keys", is no longer so for pushed streams: each has its own. With the two slots of production this costs little. `e2e/suites/security.e2e.mjs:82` lists the ingest paths that need `write`
without `/api/v1/push`.

**Open by the repository's own rule, not by me:** `AGENTS.md`, "Design changes" 5 and 7, want the verdict of a design reviewer before the merge, and the pull request says it is open. I did not judge the pictures.

## What I tried that held

- **What a log record has beside its attributes.** 8,000 requests of my own (protobuf and JSON), with the metadata of each stored record compared with what `main` stores plus what a model of mine, written from `contracts/LOGS.md`, adds:
  25,210 entries added, 4,824 left out for want of room, 5,112 records refused, the same ones as on `main`; **0 different**. With attributes of the same names at every level and in every spelling, 100 to 128 entries, metadata up to and just over
  64 KiB, NUL, and values at and over 8,192 bytes.
- **Nothing else changed.** 13,500 random requests of every signal: metrics, Remote Write, spans and OTLP logs without scope name, version or event name are stored byte for byte as on `main`. Of Loki pushes, with the new
  route taken back in a copy, only those differ that `main` refused an entry of for a metadata name.
- **Nesting.** 780 requests: 13 to 400 deep, lists, maps and both by turns, in resource, scope, point, histogram point, span, event, link, record and body, both encodings. Exactly what lies under a value more than 16 deep is refused, 16 deep is stored,
  and stored and refused always add up to what was sent.
- **Bytes that are not UTF-8** in OTLP metrics: the same series from protobuf and JSON, in a value, a key, a metric's name, a name of nothing else, and a character cut short. A key or a name gets `_` or loses the byte, as for any other character that is not
  allowed there. Remote Write refuses the one series, as before.
- **Partial answers.** A stream without `values` counts as one entry however many `entries` it has, as the contract says; a push of several batches reserves room on every shard before it appends.
- **`/api/v1/push`.** Gateway (both hosts), edge, OpenAPI, `docs/pages`, `deploy/README.md`, the stack's test. It shares the body key of a refusal with `/api/v1/write`, which is right: it is the same request. `contracts/site.json` names no ingest path; the
  smoke test tries `/api/v1/write` only, and one table in the gateway routes both.
- **Streams with neither label: deploy and rollback.** Nothing stores or reads the routing key; readers ask every shard of the tenant; a push stored on both sides of the change is one row by `(stream_id, ts, line, metadata)`. Each shard has its
  fixed part of the tenant's limits, so their sum does not change. By reading.
- **A log request sent again across the deploy** is stored twice exactly where the text says: metadata is part of the key. By reading.
- `edge`: 320 of 320 on a copy, `tsc` clean.

## Mutants of mine, on a copy, with `logs` and `levels`

| Mutant | Result |
|---|---|
| Q1: the scope's name put over an attribute of the resource with that name | caught, 3 tests |
| Q2: a record without room takes all of the scope's entries all the same | caught, 2 |
| Q3: the 129th metadata name of a pushed entry dropped in silence | **survived**, also with all 320 tests (IR-4) |
| Q4: a negative or broken count in JSON is stored | caught |
| Q5: a metadata name over its limit is stored | caught, 4 |
| Q6: a record's metadata not in order | caught, 6 |
| Q7: an empty metadata value is stored | caught, 2 |
| Q8: a mended name without the `_` before a digit, or an empty one | caught, 2 |

## Not looked at

The design of the pages and their pictures; the configuration files for Alloy, Promtail and the Collector (read, not started); the author's 45 mutants, `differential.mjs` and the other readers; the suites of `stack`, `docs`, `deploy` and `e2e`; ordinary
bodies' decode time.

## What became of it

- **IR-1:** repaired: the suite sends a stream without entries. Nothing else in `e2e`, `deploy`, `stack`, `app`, `mcp` or `docs` sends a push without streams.
- **IR-2:** said in `contracts/LOGS.md` §1, in D116, in `edge/README.md` and in the pull request. The entries are not left out near the limit, for the reviewer's reason.
- **IR-3:** repaired, with a test and a mutant.
- **IR-4:** a test with exactly 128 and 129 names, in protobuf and JSON; Q3 is a mutant in `edge/scripts/mutants.mjs` now and is killed.
- **IR-5:** both are in D116.
- **IR-6:** the comment says it; `/api/v1/push` is among the paths of `security.e2e.mjs` that need `write`.
- **The design review** is in `design-system/reviews/send-data/review.md`.
