# Ingest: everything a sender can do

Review of 2026-12-24, `main` at c98a86f, on the review stage. The promises checked are those of
[Send data](../../../docs/pages/30-ingest.md), [Getting started](../../../docs/pages/10-getting-started.md), the ingest
rows of [Errors and limits](../../../docs/pages/70-errors-and-limits.md), the ingest paths of `/openapi.json` and
`edge/README.md`.

## Verdict

What viz accepts it stores exactly, and the next query finds it: 373,000 samples, 17,000 spans and 8,800 log entries
that Prometheus, the OpenTelemetry Collector, Grafana Alloy and Promtail sent were compared one by one with what the
sender had, through lost answers, cut connections and rate limits, and none was missing, doubled or changed. What it
does not accept is the problem for a new user: a program with a default OpenTelemetry SDK loses its request rate, error
rate and latency without a word from the SDK (ING-F1), and a log record with a long stack trace is refused whole
(ING-F3). A Prometheus configured as the page shows also loses data at the moment it matters, when viz says it is full
and asks to be sent the samples again (ING-F5).

## Matrix

Ids are the tests: `ingest` ING-01 to 80, `ingest-tenant` ING-05 to 08 and 90 to 92, `ingest-senders` ING-95 to 99.
"By hand" means there is no test, and says what was run.

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| ING-01 | Send with a `write` key on all five paths, as a bearer token or as the password of Basic auth | works | test |
| ING-02 | Rely on a missing, wrong or `read`-only key being refused (401 with a challenge, 403) and nothing stored | works | test |
| ING-03 | Copy the commands of Getting started and Send data | works | test: runs the commands of the served pages |
| ING-04 | Use every path the page lists | **broken** | ING-F2: `/api/v1/push` is 404 |
| ING-05 | Disable a key, enable it again | works | test; by hand 58 s each way (the page says 60 s) |
| ING-06 | Give a key an end date | works, with a caveat | test; it is accepted for up to a minute after its end |
| ING-07 | Rotate a key with an overlap and lose nothing | works | test with 120 s; by hand two rotations under a push every 50 ms: none of 1,046 refused |
| ING-08 | Rotate with the shortest overlap the page allows, 60 s | **broken** | ING-F4 |
| ING-10 | Remote Write: any 64-bit float, to the bit (NaN, both infinities, -0, 5e-324) | works | test |
| ING-11, 12 | Any UTF-8 label name and value, 128 labels, a 1 KiB name, an 8 KiB value; in any order | works | test |
| ING-13 | Send late (up to 1 h), early (up to 5 min) and out of order | works | test. After an outage of more than an hour a sender's older samples are refused, as documented |
| ING-14 | Have a target that goes away end its series | works | test; with a real Prometheus viz followed 2 s behind |
| ING-15 | Be told which series of a request were refused, why and how many | works | test: exact counts for eight kinds of bad series |
| ING-16 | Send exemplars, metadata, native histograms | not implemented | documented. Exemplars and metadata are ignored without a word, native histograms counted |
| ING-17 | Be told what to change for Remote Write 2.0, another encoding, a broken body | works | test |
| ING-18, 19 | Send a request twice, or again after a cut connection, and have it counted once; correct a stored value | works | test; by hand also with seven minutes between the two, for samples, spans and logs |
| ING-20 | Find OTLP metrics under the names Prometheus gives them | works, with a caveat | test. Checked against Prometheus's own OTLP receiver: 56 of 64 names equal. The other 8 are unusual, and there viz follows the OpenTelemetry specification: `kafka.consumer.bytes_consumed_total` in `By` is `…_bytes_consumed_bytes_total` here, `…_bytes_consumed_total` there |
| ING-21 | Find the resource as `job`, `instance` and labels | works, with a caveat | test. Two libraries that report one metric with the same attributes overwrite each other (ING-F7) |
| ING-22 | Send OTLP as protobuf or JSON, gzipped or not | works | test |
| ING-23, 24 | Be told what was not stored | works | test: `partial_success` with exact counts |
| ING-25 | Send the histograms every SDK sends | not implemented | ING-F1; documented |
| ING-26 | Have one bad string cost one point, not the request | **broken** | ING-F8 |
| ING-30 | Get a span back as it was: all attribute types, events, links, status, trace state, flags, dropped counts, nanoseconds | works | test, both encodings |
| ING-31, 32 | Be told about each bad span; send spans at the documented limits | works | test: 15 kinds of refusal, exact counts |
| ING-33, 44, 52 | Send spans, log records or pushes twice and have them once | works | test |
| ING-40 | Get a log record back as it was: body of any type, severity, trace and span id, attributes, nanoseconds | works, with a caveat | test. The scope's name and version are dropped (ING-F7) |
| ING-41 | Be told about each bad record; send records at the limits | works | test |
| ING-42 | Log an exception with its stack trace | **broken** over 8 KiB | ING-F3 |
| ING-43 | Filter logs by the library they came from | not implemented | ING-F7; only the contract says so |
| ING-50 | Push to the Loki API as JSON, gzipped JSON or snappy protobuf, with structured metadata | works | test: the three give the same entries |
| ING-51, 53 | Be told what a push got wrong | works | test |
| ING-54 | Have a push without streams refused | **broken** | ING-F9 |
| ING-55 | Use any name for structured metadata | **broken** for names with a dot | ING-F10 |
| ING-60, 61 | Get errors in the form an OTLP client reads, 405 with `Allow`, 404 with the right paths | works | test |
| ING-70, 71 | Rely on the documented sizes and counts, to the byte | works, with a caveat | test: 8 MiB as sent and decompressed, 100,000 series, 200,000 records, 1,048,576 tokens. 500,000 samples need more than 8 MiB, so the size stops them first |
| ING-80 | Read at once what was acknowledged | works | test, and "Speed" below |
| ING-90 | Limit the tenant's active series; keep the series it has | works | test; applied after 32 s there, after 63 s by hand |
| ING-91, 92 | Limit log and trace bytes a second: 429 with `Retry-After`, nothing stored, accepted after the wait, metrics untouched | works, with a caveat | test. One service gets half of the limit (ING-F6) |
| ING-95 | Send from Prometheus 3.17.0 | works | test; by hand 5 min, 1,524 series, 86,985 samples: none missing, extra or changed |
| ING-96 | Send from the OpenTelemetry Collector 0.167.0 | works | test; by hand 4 min: 4,801 samples, 5,515 spans, 1,623 records equal |
| ING-97 | Send from Grafana Alloy 1.23.0 | works | test; by hand 3.5 min: 73,345 samples, 4,790 spans, 1,236 records, 1,220 lines equal. The page has no `loki.write` for Alloy (DOC-F9) |
| ING-98 | Send from Promtail 3.6.24 | works | test; by hand 1,220 lines equal, blank, 20 KB and not UTF-8 included |
| ING-99 | Have Prometheus wait when viz is full | **broken** as documented | ING-F5; with `retry_on_http_429: true` nothing is lost |
| by hand | Have Alloy ride out faults: 12 answers 429, 7 answers 503, 8 lost answers, 8 cut connections | works | 70,849 samples, 2,997 spans, 599 records, 915 lines: all there, once |
| by hand | Have Alloy ride out viz's own log and trace rate limits (two minutes over them, then lifted) | works | 118,642 samples, 4,070 spans, 1,050 records, 915 lines: all there, once |
| by hand | Run a Node or Python program with the SDK's defaults and three `OTEL_` variables | works, with a caveat | all 4,217 spans and 1,025 records arrived (counted, not compared one by one), and every metric except the histograms (ING-F1) |
| by hand | Send OTLP over gRPC | not implemented | documented. What a user sees is `PERMISSION_DENIED … http2 header with status: 403`, from Cloudflare before viz, which reads like a bad key |

## Speed

Measured on Cloudflare from one machine outside it (answered in Chicago), 2026-12-24 01:20 to 01:24 UTC, on a shared
and busy client. Two requests a second for each signal, ten in all, for 150 s; no request failed.

| One request | Acknowledged after, p50 | p90 | p99 | slowest of 300 |
|---|---|---|---|---|
| Remote Write, 500 samples | 82 ms | 96 ms | 185 ms | 237 ms |
| OTLP metrics, 200 points | 68 ms | 82 ms | 131 ms | 187 ms |
| OTLP traces, 100 spans | 92 ms | 107 ms | 155 ms | 204 ms |
| OTLP logs, 100 records | 81 ms | 98 ms | 151 ms | 232 ms |
| Loki push, 100 entries | 79 ms | 88 ms | 123 ms | 206 ms |
| For comparison, a 401, which stores nothing | 36 ms | 47 ms | 99 ms | 99 ms (of 60) |

An item is readable as soon as it is acknowledged: the first query sent after the answer found it 40 times out of 40
for each of Remote Write (instant query), traces (by id, and by TraceQL search), OTLP logs and Loki push (LogQL). That
query took 110 to 240 ms at the median, 334 to 508 ms at the slowest.

## Findings

By severity. The ids are fixed because tests and other reviews name them.

### ING-F1 (major): a program with a default OpenTelemetry SDK loses its request rate, error rate and latency, and is not told

- **Reproduce.** ING-25, or any program with an SDK. By hand: a Node program with
  `@opentelemetry/auto-instrumentations-node` 0.85.0 and only `OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT` and
  `OTEL_EXPORTER_OTLP_HEADERS` set, for three minutes.
- **What happens.** Of its 22 metrics viz keeps 18 and refuses the 4 histograms: `http.server.request.duration`,
  `http.client.request.duration`, `v8js.gc.duration` and the program's own checkout duration. The first two are the
  only HTTP metrics the SDK has. Their count is the request rate, their status label the error rate. What is kept of
  the SDK's own metrics is the event loop and the heap. The Python SDK is the same: it kept the program's counter,
  up-down counter and gauge, and lost its one histogram.
- **What the user sees.** Nothing. viz answers 200 with `rejected 11: 11 histograms are not supported`, and neither
  the Node nor the Python SDK prints a partial success. The Collector and Alloy log a warning.
- **Who says otherwise.** Nobody: the page says histograms are not stored yet. It is major because this is the first
  thing most new users send, and nothing on their side says why the graph is empty.
- **Cause.** `edge/src/otlp.ts:392` and `:627`. **Fix, large**, and being built. Until then the page should say which
  metrics are lost, not only "histograms": the names above, and that the SDK will not say so.
- **Repaired** (D108): histograms with explicit buckets and summaries are stored as `_bucket`, `_sum` and `_count`.

### ING-F5 (major): Prometheus, configured as the page shows, drops what viz answers with 429

Data is lost, which the scale calls a blocker. It is ranked major because it takes a full buffer, which I have not seen
happen. DOC-F8 is the same finding from the documentation's side.

- **Reproduce.** ING-99. By hand: the page's `remote_write`, Prometheus 3.17.0, and a proxy that answers three pushes
  with 429 and `Retry-After: 5`: 2,232 samples lost, three scrapes of 744 series. The log says `non-recoverable error …
  429 Too Many Requests`. The same run with `queue_config: { retry_on_http_429: true }` lost nothing. Three answers 503
  with `Retry-After`, three lost answers and three cut connections lost nothing with the page's file either.
- **What should happen.** The page: "429 … Nothing was stored. Retry the whole request after `Retry-After`". Prometheus
  does so only if `retry_on_http_429` is set, which is false by default (its configuration reference). Alloy retries
  by default.
- **When.** For metrics viz sends 429 only when a shard holds 64 MiB of a tenant's batches that are not yet flushed.
  That is rare, and it is what happens when flushing stops: the hour when a sender should keep its data and wait.
- **Known.** D37 answers *overload* with 503 because "Prometheus does not retry 429 by default … not checked here", and
  leaves the full buffer at 429. It is now checked.
- **Fix, small.** Answer a full buffer with 503 on `/api/v1/write` (`edge/src/index.ts:305`): the Remote Write
  specification says that senders MUST retry a 5xx and MAY retry a 429. Nothing changes for OTLP and Loki, whose
  clients retry a 429. Or add the `queue_config` line to the page, which helps only those who read it. ING-99 passes
  with either.
- **Repaired in #44** (D116): a full buffer is answered 503 on every ingest path, and the printed file sets `retry_on_http_429` as well.


### ING-F3 (major): a log record with one attribute over 8 KiB is refused whole, where the page allows 64 KiB

- **Reproduce.** ING-42: a record with an `exception.stacktrace` of 20 KB.
- **What should happen.** `30-ingest.md:93`: "Attributes of OTLP traces and logs", one attribute value: 64 KiB. Loki 3.7.11,
  sent the same record, stores it.
- **What happens.** `partial_success`: `1 structured metadata value over 8,192 bytes or with a NUL byte`. The body, the
  severity and the trace id are lost with the attribute, for the records most worth having: the SDKs put the stack
  trace of a logged exception in exactly this attribute, and one of a Java program with a few causes is longer than 8
  KiB. The SDK does not say that anything was refused (see ING-F1).
- **Cause.** `edge/src/logs.ts:49`; the page's table comes from the limits of traces (`edge/src/otel.ts:30`).
- **Fix, medium.** Allow one value the 64 KiB that a record's metadata may have in all. The batch has room for it (a
  16-bit length); the 8,192 bytes stand in `contracts/BATCH.md` (column `metadata`), `contracts/LOGS.md` §1, the edge and
  `engine/storage/src/otel.rs:624`. **Or small:** cut the value and mark it as cut, since losing the end of a stack trace
  is better than losing the record. In either case correct the table.
- **Repaired** (D116, in two releases): #69 made every reader take a value of up to 65,535 bytes, and the release after it
  stores them (`INGEST_LOG_VALUE_BYTES` on viz-ingest). The table has a row for a label's value and one for a metadata entry's.

### ING-F2 (major): the page and viz itself name `/api/v1/push` for metrics, and it answers 404

- **Reproduce.** ING-04; `POST /api/v1/push` with a valid request and key: `404 not found`.
- **Who says otherwise.** The table of paths on Send data, and the list of ingest paths in the gateway's own 404. The
  OpenAPI file says "Not served … use /api/v1/write".
- **Why it matters.** It is the path of Mimir and Cortex, so someone moving from them will pick it. Senders do not
  retry a 404: the data is dropped.
- **Cause.** `deploy/gateway/src/index.ts:107` and `:194` route and list it; `docs/lib/generate.mjs:230` prints what the
  gateway lists. **Fix, small.** Serve it: it is Remote Write under another name. Or take it out of both lists.
- **Repaired** (D116): edge serves it as `/api/v1/write`, and `/openapi.json` says so.

### ING-F4 (minor, with loss of data): `overlapSeconds: 60`, the documented minimum, is no overlap

- **Reproduce.** ING-08. The old secret is refused 0.1 s after the rotation. With 61, 63 and 120 it worked until the end.
- **What should happen.** `60-keys-and-scopes.md`: "`overlapSeconds` (60 to 604,800) keeps the old secret working that long,
  so a sender can switch without a gap".
- **What happens to a sender.** A machine that saw the key in the last minute remembers it, so a busy sender gets a 401
  now and then rather than always: 7, 3, 3 and 0 pushes of about 520 in the 20 s after four rotations. A 401 is not
  retried, so those batches are lost.
- **Cause.** `control/src/tenant.ts:319`: KV cannot hold a record for less than 60 s, so a key with less than 61 s to go
  has its record deleted at once. **Fix, small.** Refuse an overlap under 120 s, and say 120 on the page.
- **Repaired in #48** (D114), so that 60 s is an overlap: see CTL-F2. ING-08 passes on a stage (2026-12-31).

### ING-F8 (minor): one bad value refuses a whole OTLP request

- **Reproduce.** ING-26: two metrics, one with a byte that is not UTF-8 in an attribute. 400 `malformed protobuf: invalid
  UTF-8 in string`, and the good metric is lost with it. The Collector and the SDKs do not retry a 400.
- **What should happen.** The OTLP specification: decoders "SHOULD replace invalid UTF-8 sequences … with the Unicode
  replacement character". viz does that for traces and logs. Remote Write refuses only the one series.
- **The same with nesting.** An attribute 17 levels deep refuses the whole request in all three signals (`attribute value
  nested too deeply`), where every other limit costs one item.
- **Cause.** `edge/src/pb.ts:127` (fatal) against `edge/src/otel.ts:34` (lossy); `edge/src/otlp.ts:482`, `:703` and
  `edge/src/otel.ts:106`, `:308`. **Fix, small.**
- **Repaired** (D116): the bytes become U+FFFD in metrics too, and a value nested too deep costs its own item in every signal.

### ING-F9 (minor): a Loki push without `streams` is acknowledged and stored nowhere

- **Reproduce.** ING-54: `{}`, or `{"stream": […]}` with the `s` forgotten. viz answers 204. Loki 3.7.11 answers 422 `at least
  one valid stream is required for ingestion`.
- **What should happen.** `70-errors-and-limits.md`: "viz never acknowledges a write it then drops". Someone who writes the
  JSON by hand, as the page invites, gets a success and no logs.
- **Cause.** `edge/src/logs.ts:949`. **Fix, small:** 400 `no streams in the push`. The old `labels`/`entries` form of Loki's
  JSON is also acknowledged and dropped, by both.
- **Repaired** (D116): 400 `no streams in the push`. A JSON stream without `values`, as in the old form, is refused and counted.

### ING-F10 (minor): a dot in a structured metadata name refuses the log line

- **Reproduce.** ING-55: `{"trace.id": "abc"}` as metadata: 400, and the line is lost. Loki stores it as `trace_id`, and viz
  does the same with the attributes of OTLP logs.
- **Cause.** `edge/src/logs.ts:71`, `:298`. **Fix, small:** make the name legal the way the OTLP path does.
- **Repaired** (D116): the name is made legal as an OTLP attribute's is.

### ING-F7 (minor): the instrumentation scope is dropped without a word

- **Logs** (ING-43): the scope's name and version, the event name and the dropped counts are not stored. Loki keeps
  `scope_name` and `scope_version`: it is how one tells the lines of one library from another's. Only
  `contracts/LOGS.md:86` says so. The scope's *attributes* are kept.
- **Metrics** (by hand): two scopes in one export with the same metric and attributes, 3 and 11, are stored as one series
  with the value 11, and `partial_success` is empty. Prometheus's own receiver also keeps one (3) by default, and has
  `promote_scope_metadata` for it. The specification asks for `otel_scope_name` as a label. It matters more once
  histograms are stored: a Node program that uses both `http` and `fetch` sends `http.client.request.duration` from two
  scopes, and the two stay apart only because one of them adds `url.scheme`.
- **Spans** keep the scope. The dropped count of an event and a link, and a link's flags, are lost.
- **Fix, medium** for metrics (it changes every series), **small** for logs. At least say it on the page.
- **Done for logs** (D116): the scope's name and version, the event name and the counts are structured metadata. Histograms and
  summaries have the scope in their labels (D108); of gauges and sums the sender is told. The dropped count of an event or a link is its
  attribute `otel.dropped_attributes_count`. Left: a link's flags.

### ING-F6 (minor): one service can use half of a tenant's log or trace rate, and nothing in the settings says so

- **Reproduce.** `log_ingest_bytes_per_second: 20000`, then three times that offered for 70 s. With one `job`, 9,243 bytes
  of lines a second are accepted; with sixteen, 18,366 (the last 40 s of each). By hand, and not a test, because D21 and
  D85 decided it.
- **Why.** The limit is divided evenly over the tenant's shards (two here), and one service's logs go to one shard. The
  429 says so ("1024 on each of its 2 log shards"); the settings page says "Log bytes a second". The active-series
  limit is divided in the same way.
- **Also.** A limit cannot be taken away again: `PUT` with `{"value": {}}` is 422 `At least one limit is required`, where
  the page says "a field left out returns to its default". The way out is to set another field to its default.
- **Fix, small.** Two sentences on the page, and accept an empty value.
- **Repaired** (D116): "Send data" says that each limit is divided over the shards, and what that means for one service. An empty value
  is taken (DOC-34).

### ING-F11 (minor): what the pages leave out for someone who sends from a program

`docs.md` has the findings about the pages (DOC-F7, F9, F17). Seen from the sender's side these are missing:

- **SDKs.** No page says how to point an SDK at viz, though that is most users' first sender. It takes three variables:
  `OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_HEADERS`. An SDK that uses gRPC by default (the
  Python distribution does) also needs `OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf`; without it the program reports a 403
  that looks like a bad key.
- **Limits that are enforced and not listed:** for logs, 128 structured metadata entries *including* the attributes of the
  resource and the scope, 64 KiB of them, a severity text of 1 KiB; besides those in DOC-F7.
- **The Collector's `otlphttp`** is a deprecated alias of `otlp_http` in 0.167.0, which logs a warning.
- **Repaired** (D116): the variables of an SDK, the limits of a span and of a log record, and `otlp_http`.

### ING-F12 (nit): small disagreements

- The table of paths calls each of `/v1/traces`, `/v1/logs` and `/loki/api/v1/push` "traces or logs".
- The OpenAPI file gives every ingest path the same nine statuses: a 204 for OTLP, a 200 for Loki push.
- `contracts/BATCH.md`, "Active series", says 429 for Remote Write; the code and the page say 400.
- `1/s` becomes `_1_per_second`; Prometheus writes `_per_second`.
- Numbers from 1e21 up and below 1e-6 come back written out in full (`0.0000001`, where Prometheus writes `1e-07`). It is
  the same number.
- **Repaired** (D116): the table of paths, the statuses in the OpenAPI file, `contracts/BATCH.md` and `1/s` with every other unit that begins with `1/`. The numbers stay as they are.

## Not tested

- **viz's own 429 for metrics.** It needs 64 MiB of unflushed batches on one shard of the shared stage. ING-F5 used a proxy
  that sends the same status and header.
- **An outage longer than the hour that metrics are accepted late.** Only that a sample 61 minutes old is refused.
- **Production**, higher rates than ten requests a second, senders in other parts of the world, and SDKs other than Node's
  and Python's.
- **gRPC against the production host.** The 403 was seen on workers.dev.
- Tenant isolation and attacks, and what queries mean, belong to other reviews.

## What I ran

Everything on 2026-12-24 between 00:25 and 02:22 UTC, against the review stage, with one tenant. About 1.3 million
samples, 150,000 spans and 200,000 log entries, estimated from what was sent. No resources of its own, so no cost
apart from the shared stage's; that was not read from Cloudflare.

- **Senders.** Prometheus 3.17.0 and node_exporter 1.11.1 (released binaries); OpenTelemetry Collector 0.167.0, Grafana Alloy
  1.23.0 and Promtail 3.6.24 (built from their released modules with only the components used); `@opentelemetry/sdk-node`
  0.303.0 with auto-instrumentations 0.85.0 on Node 22; `opentelemetry-sdk` 1.46.2 for Python. The configuration was the
  page's snippet with the key file changed.
- **References.** The same data went to a second Prometheus 3.17.0 (Remote Write and its OTLP receiver), to Loki 3.7.11 and to
  the Collector's file exporter; what viz holds was compared with those, field by field. All of these programs were run
  only; nothing of them is in the repository.
- **Suites.** `ingest` (41 tests, 45 s), `ingest-senders` (5 tests, 70 s) and `ingest-tenant` (7 tests, 9 minutes) each
  passed twice in a row, apart from the nine known defects:

  ```sh
  node e2e/run.mjs --url <origin> --keys <dir> --only ingest
  VIZ_E2E_SENDERS=<dir of programs> node e2e/run.mjs --url <origin> --keys <dir> --only ingest-senders
  VIZ_E2E_TENANT_LIMITS=1 node e2e/run.mjs --url <origin> --keys <dir> --only ingest-tenant
  ```

- **Can the tests of the known defects pass?** Yes, with an answer that is right. Sent to Prometheus 3.17.0 in place of viz,
  ING-25 and 26 pass; sent to Loki 3.7.11, so do ING-42, 43, 54 and 55. ING-99 passes with either fix of ING-F5, ING-04 when
  `/api/v1/push` is sent to `/api/v1/write`, ING-08 with an overlap of 61 s.
- **Do they notice a defect?** The `ingest` suite was run once with each of 30 simulated defects, made by changing viz's
  answers on their way to the test. All are caught:

  | Simulated defect | Caught by |
  |---|---|
  | A NaN read back as 0; `-0` as 0 | ING-10 |
  | 32-bit floats | ING-10, 22 |
  | Milliseconds cut off | ING-10, 12, 13, 14, 18, 22 |
  | A label value cut at 1 KiB | ING-11 |
  | `job` lost | ING-03, 21 |
  | A log line's nanoseconds; its severity; its metadata lost | ING-40, 44, 50; ING-40; ING-40, 50 |
  | Log lines trimmed | none at first; ING-40 and 50 now have lines with spaces around them, and catch it |
  | Log lines doubled | ING-03, 40, 41, 44, 50, 51, 52, 80 |
  | A span's events; links; status message; scope; nanoseconds; big integers lost | ING-30 |
  | Spans doubled | ING-30, 31, 33 |
  | `partial_success` left empty | ING-23, 24, 31, 41 |
  | A count of refusals off by one | ING-13, 15, 16, 51 |
  | Refusals answered as success | ING-13, 15, 16, 17, 51, 53, 60 |
  | 413 answered as 400 | ING-70, 71 |
  | 403 as 401; no challenge; any key accepted | ING-02 |
  | No `Allow`; no `Accept-Encoding`; no count of written samples; no message in an error | ING-61; ING-17; ING-13, 15 to 18; ING-60 |
  | Every seventh write acknowledged and thrown away | ING-02, 14, 15, 17, 21, 24, 50, 51, 53, 60, 61 |
