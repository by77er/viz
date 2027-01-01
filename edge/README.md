# Edge

The ingest Worker: it authenticates a sender, decodes Prometheus Remote Write or OTLP
metrics into `VZB1` batches (`contracts/BATCH.md`), routes them to shard slots and answers
only once every shard has durably appended. Stage 1 of traces and logs (2026-11-19): OTLP
traces, OTLP logs and Loki push decode into `VZB1` signals 2 and 3, behind `INGEST_SIGNALS`
("Traces and logs" below). For now it ships in one script with the shard
(`src/index.ts` re-exports `Shard`, bound as `SHARD`), so the tests run against the real
Durable Object.

| File | Contents |
|---|---|
| `src/index.ts` | Routes, body reading with size limits, gzip, protocol responses |
| `src/auth.ts` | API keys: parsing, KV lookup with a short cache, constant-time check, scopes |
| `src/batch.ts` | Canonical labels, series ids, `Collector` (validation shared by all decoders), `VZB1` encoder and batch splitting |
| `src/prw.ts` | Remote Write 1.0 decoder |
| `src/otlp.ts` | OTLP metrics decoders (protobuf, JSON), OpenTelemetry → Prometheus mapping, response bodies |
| `src/distribution.ts` | One OTLP histogram or summary point between the wire and the series table: its checks, the `le` and `quantile` texts, the values of its rows, and what a refused point's sender is told |
| `src/route.ts` | Pool maps, routing, room reserved on every shard before a multi-batch request appends (D77), concurrent appends, epoch refetch |
| `src/early.ts` | Refusing a body this isolate saw refused (a full buffer, or the tenant's rate) before it is decoded, while its shards would still refuse it (D77) |
| `src/pb.ts`, `src/snappy.ts` | Protobuf wire reader and snappy block decompressor; no dependencies |
| `src/text.ts` | Names, values and JSON text built up to a limit |
| `src/limits.ts` | Limits and the accept window, with defaults |
| `src/recorded.ts` | `RecordedSamples`: the entrypoint the ruler writes recording-rule samples to over a service binding (contracts/ingest.ts) |
| `src/streams.ts` | `TenantStreams`: the entrypoint through which control has a tenant's streams registered before its senders write (contracts/ingest.ts, D111) |
| `src/otel.ts` | What OTLP traces and logs share: AnyValue and KeyValue decoding (protobuf, JSON), canonical OTLP JSON and plain JSON text, the typed attribute list encoding, a byte writer, partial-success bodies |
| `src/spans.ts` | OTLP/HTTP traces (protobuf, JSON) → validated spans → `VZB1` signal 2 batches |
| `src/logs.ts` | OTLP/HTTP logs (protobuf, JSON) and Loki push (protobuf, JSON) → validated log records → `VZB1` signal 3 batches; the OTLP-to-labels mapping |
| `scripts/otel-corpus.mjs` | The cross-language corpus: random requests encoded with protobufjs, decoded by this code into batches, with the expected rows (`engine/storage/readback`) |
| `bench/otel.mjs` | Decode CPU per request for traces, logs and Loki push |
| `scripts/prometheus-otlp.mjs` | The same random OTLP requests to a Prometheus server and to this decoder, compared sample by sample |
| `scripts/senders/statuses.mjs` | What released senders do with each status ("What senders do with each status"): Prometheus, the Collector, Alloy, Promtail, and the Python and Node SDKs in `sdk.py` and `sdk.cjs` beside it, run against a server that refuses on purpose |
| `scripts/senders/trial.mjs` | Whether released senders keep their data through a bad connection to a viz whose buffer is full now and then; `app.py` and `app.cjs` beside it are the applications that it starts with the SDKs |

There are no runtime dependencies. `snappyjs` and `protobufjs` are dev dependencies, used
only to cross-check the hand-written codecs.

## Endpoints

| | |
|---|---|
| `POST /api/v1/write` | Remote Write 1.0: snappy block-compressed `prometheus.WriteRequest` |
| `POST /api/v1/push` | The same endpoint, at the path that senders to Mimir and Cortex have in their configuration (D116) |
| `POST /v1/metrics` | OTLP/HTTP metrics, `application/x-protobuf` or `application/json`, optionally `Content-Encoding: gzip` |
| `POST /v1/traces` | OTLP/HTTP traces, as `/v1/metrics`; only when `INGEST_SIGNALS` contains `traces` (else 404) |
| `POST /v1/logs` | OTLP/HTTP logs, as `/v1/metrics`; only when `INGEST_SIGNALS` contains `logs` |
| `POST /loki/api/v1/push` | Loki push: `application/x-protobuf` with a snappy block body, or `application/json` optionally gzipped; only when `INGEST_SIGNALS` contains `logs` |
| `GET /healthz` | The Worker's release and the bindings it found and lacks (`contracts/health.ts`); 503 when one it needs is missing. No key; the gateway asks it and does not forward it |

And two RPC entrypoints, reachable only through a service binding (never over HTTP):

| Entrypoint | Method |
|---|---|
| `RecordedSamples` (contracts/ingest.ts) | `write(tenant, batches: SampleBatch[]): Promise<void>`: the ruler's recording-rule output |
| `TenantStreams` (contracts/ingest.ts) | `register(tenant, pool: TenantPool \| null): Promise<TenantStreamsResult>`: a tenant's streams registered before its senders write, for control |

Bindings: `SHARD` (Durable Object namespace), `CONFIG` (KV), `DEFAULT_POOL` (JSON `PoolMap`
for tenants without their own), optionally `INGEST_LIMITS` (JSON overriding any field
of `Limits`), optionally `INGEST_LOG_VALUE_BYTES` (below), and optionally `INGEST_SIGNALS` (`traces`, `logs` or `traces,logs`; both in
production since D91, unset here in the tests' configuration).

`INGEST_LOG_VALUE_BYTES` is the longest structured metadata value of a log record to store, a whole
number from 8,192 to 65,535. Unset it is 8,192, because a release from before D116 cannot read a
longer one from a shard (`contracts/BATCH.md`, "Longer metadata values"); the release tool refuses
to set it, or to roll back once it was set, while a reader of that kind is about
(`log-metadata-values` in `deploy/workers.json`). A value outside the range answers 503 to every
request for logs, and touches nothing else. `stack/wrangler.jsonc` sets it to 65,535, all that a row can
hold: #69 brought the readers, and the release after it set this.

KV layout:

- `key:<keyId>` → `{ "tenant": "...", "secretSha256": "<hex>", "scopes": ["write"], "disabled": false, "expiresAt": 1830297600000 }`;
  `expiresAt` (Unix ms) only for a secret that ends (D114)
- `pool:<tenant>` → a `PoolMap` (`{ pool, slots, spread, epoch }`)

## What is implemented

**Auth.** Keys are `viz_<keyId>_<secret>` (`keyId` alphanumeric; `secret` 8–256 characters
of `A-Z a-z 0-9 _ -`), sent as `Authorization: Bearer <key>` or as the password of HTTP
Basic (any username). The SHA-256 of the secret is compared with the stored hash without
an early exit, and is computed even when the key id is unknown. The tenant is the one in
the key record; nothing in the request can change it. A record whose tenant id does not
match `TENANT_ID` authenticates nobody (review R-9): its rows could never be flushed or read. Records are cached in memory for
20 s and unknown key ids for 10 s, and KV is asked for a copy of its own that is at most 30 s old
(`cacheTtl`): a key that was disabled, deleted or rotated is refused everywhere 50 s after KV has the
change. A secret whose record names an end (`expiresAt`) is refused from that moment on, from the cache
as from KV; one without the field ends when KV removes its record. 401 for a missing, malformed,
unknown, wrong, disabled, ended or unreadable key; 403 for a key without `write`. Nothing logs or echoes a credential.

**Remote Write 1.0.** Labels are hashed and copied straight from the decompressed body and
sample values are copied as their 8 wire bytes, so NaN payloads (the staleness marker
included) survive bit for bit. Labels are canonicalised: empty values dropped, sorted by
name in UTF-8 byte order, so an unsorted sender gets the same series id as a sorted one. A
series is rejected for a missing `__name__`, a duplicate name, an empty name, a NUL byte,
invalid UTF-8, too many labels, or a name or value over the length limit. Native
histograms are counted as rejected; exemplars and metadata are ignored. Remote Write 2.0
gets 415 with `Accept` hints so a sender can fall back.

**OTLP metrics.** Gauges and cumulative sums become samples. Monotonic sums get `_total`;
non-monotonic sums are gauges. Metric names are sanitised and get a unit suffix
(`s` → `_seconds`, `By` → `_bytes`, `1` → `_ratio` on gauges, `a/b` → `a_per_b`,
`{annotations}` dropped). `service.name` (prefixed by `service.namespace/` when set)
becomes `job` and `service.instance.id` becomes `instance`. Every other resource attribute
and every point attribute becomes a label with a sanitised name; a point attribute
replaces a resource attribute of the same name, and two attributes that sanitise to one
name are joined with `;`. A point flagged `NO_RECORDED_VALUE` becomes a staleness marker.
Timestamps are floored from nanoseconds to milliseconds exactly. Cumulative histograms with
explicit buckets become `_bucket`, `_sum` and `_count` series and summaries become `quantile`,
`_sum` and `_count` series, a point whole or not at all, labelled with their instrumentation scope
("Histograms and summaries"). Exponential histograms, sums and histograms with delta or no
temporality and points without a value are counted in `partial_success`, with the reason and what to
change in `error_message`. A gauge or sum that shares a series with another metric of the request is
stored, and the text says so.

**Limits** (defaults, all overridable through `INGEST_LIMITS`):

| Limit | Default | Over the limit |
|---|---|---|
| `maxBodyBytes` (as received) | 8 MiB | 413 |
| `maxDecompressedBytes` | 8 MiB (was 32 MiB; D71) | 413; checked before snappy allocates and while gzip inflates |
| `maxDecodedBytes` | 16 MiB (D71) | 413, nothing appended: the series table (metrics, Remote Write included), or the entries and rows (spans, logs), counted as they are built. Not for OTLP histograms and summaries: one that does not fit after the gauges and sums is refused on its own (D108) |
| `maxAppendBytes` | 48 MiB (D108) | 413, nothing appended: all batches of the request together (every signal) |
| `maxLabelBytes` | 32 MiB (D108) | OTLP metrics: the label bytes read to find the series of the points, those of a resource again for each of its series. For a gauge or sum 413, nothing appended; a histogram or summary is refused on its own |
| series compared in vain (constant, `MAX_COMPARED`) | 131,072 entries or bytes of them (D108) | 413, nothing appended (metrics, Remote Write included). "Memory per request" |
| `maxJsonTokens` | 1,048,576 (D71) | 413 before parsing: structural characters (`{ [ , :`) of a JSON body outside strings |
| values per item (constant, `DECODE.maxValues`) | 65,536 key-value entries and array elements, as received | that data point is rejected ("label set too large to fit one batch"); a resource with one of its scopes over it rejects all points of that scope. Counted before anything is built ("Memory per request") |
| `maxSeries` per request | 100,000 | 413; an OTLP histogram or summary is refused on its own, as above |
| `maxSamples` per request | 500,000 | the same |
| `maxLabelsPerSeries` | 128 (the contract's ceiling; cannot be raised) | that series is rejected |
| `maxLabelNameBytes` / `maxLabelValueBytes` | 1,024 / 8,192 (the contract's ceilings; cannot be raised) | that series is rejected |
| `acceptBackMs` / `acceptAheadMs` | 1 h / 5 min, always clamped to 0..253,402,300,799,999 | that sample is rejected |
| `maxBatchBytes` | `MAX_BATCH_BYTES` = 1 MiB, imported from `shard/src/shard.ts` (cannot be raised) | the slot's rows are split into several batches; the rows of one histogram or summary are never split, so one that needs more than a batch is refused |

**Contracts v2** (`contracts/BATCH.md`), all through `src/limits.ts` `CONTRACT`:

- **Batch cap.** The 1 MiB cap is one constant, `MAX_BATCH_BYTES`, exported by the shard
  and imported here; `INGEST_LIMITS` can lower it, not raise it. A label set that could
  not fit one batch with a single row is rejected at validation ("label set too large to
  fit one batch") instead of producing a batch the shard would refuse. If a shard still
  answers `too_large` (its cap was configured lower), the request is split again at the
  shard's `maxBytes`, once; if that is refused too the whole request gets 503 and
  `Retry-After`, never 2xx.
- **Labels.** Byte limits as above; names non-empty; no NUL byte; valid UTF-8; sorted in
  **UTF-8 byte order** (the sort always compared bytes; there is now a test with an
  astral-plane name, where JavaScript string order differs).
- **Timestamps** outside 0..253,402,300,799,999 are rejected whatever the accept window is
  configured to, so a UTC day is always `YYYY-MM-DD`.
- **OTLP routing labels.** `job` and `instance` come only from `service.namespace` /
  `service.name` and `service.instance.id`. Any other attribute that lands on those names,
  on a data point or on the resource, becomes `exported_job` / `exported_instance`, so it
  cannot change which shard a sender's rows go to.
- **Whole-request retry.** Unchanged and re-verified: any refused or failed append gives
  a retryable status for the whole request; `partial_success` and Remote Write's 400 are only for
  rows a retry would not fix: rejected by validation, or new series over the active-series
  limit.

**Routing and append.** The routing key of a series is `job=<job>\0instance=<instance>`.
Rows are grouped by `slotFor(map, tenant, key)`, each slot gets its batches one after another,
the points of a series next to each other and otherwise in arrival order, and at most six slots are
appended to concurrently. The fingerprint is the SHA-256 hex of the
batch bytes. The pool map comes from `pool:<tenant>`, else `DEFAULT_POOL`, cached for 30 s.
A tenant whose own map is present but unreadable gets 503 rather than falling back to the
shared pool.

**Responses.**

| Outcome | Remote Write | OTLP |
|---|---|---|
| Everything appended | 204, `X-Prometheus-Remote-Write-Samples-Written` | 200, empty `ExportMetricsServiceResponse` in the request's encoding |
| Some rows invalid, the rest appended | 400 with counts and reasons, plus the written-count header | 200 with `partial_success` |
| Any slot's buffer is full (`backpressure`, scope `tenant` or `shard`) | 503 with the shard's `Retry-After`, for the whole request (429 until D116) | same |
| The tenant is over its ingest rate for spans or logs (`backpressure`, scope `rate`) | does not happen: metrics have no such rate | 429 with `Retry-After`, for the whole request |
| Any slot is overloaded (`backpressure`, scope `overload`), or every slot of the tenant refused so within its `Retry-After` | 503 with the shard's `Retry-After`; in the second case before the body is read or decoded | same |
| Any slot is new to the tenant and its registration not yet logged (`backpressure`, scope `registering`, D61): only where nobody registered it ahead (below) | 503 with the shard's `Retry-After` (2 s, which is what a registration usually takes; once one takes longer, the time until the shard asks its ledger again, 1 s at first), "a new stream is being registered"; nothing of the request is stored in that slot | same |
| New series over the active-series limit | 400 naming the limit (below); the rest is written | 200 with `partial_success` |
| A shard status this code does not know, a newer key record, pool map or limits record | 503 with `Retry-After`; never counted as stored, never authenticated on a guess | same |
| `stale_epoch` | map refetched once and the request re-routed; otherwise 503 with `Retry-After` | same |
| Shard error, no pool, or a pool map naming a pool outside `POOL_NAME` (D38) or a pool ending in `/traces` or `/logs` (contracts/BATCH.md, "Streams per signal") | 503 with `Retry-After` | same |
| Malformed body | 400 with a short reason | 400, body is a `Status` in the request's encoding |
| Anything that fails unforeseen (the key-value store does not answer, a defect) | 503 with `Retry-After: 1` (500 until D116); the log has one line, `edge.failed`, with the kind of exception and where it was thrown (`stack/README.md`, "What it logs"); its text is in neither, because it may quote the request | same |
| Too large | 413 | 413 |

A 2xx is sent only after every append has returned `ok`.

## Histograms and summaries (D108, 2026-12-24)

An OTLP histogram or summary is one data point that Prometheus keeps as several series. Why each rule is
as it is: `design/DECISIONS.md` D108. That the rows of a point stay together: `contracts/BATCH.md`,
"Points of several series".

| Point | Stored as |
|---|---|
| histogram with explicit buckets, cumulative | `<name>_bucket` with the cumulative count for each bound (`le`) and for `le="+Inf"`; `<name>_sum`, if the point has a sum; `<name>_count` |
| summary | `<name>` with its value for each `quantile`; `<name>_sum`; `<name>_count` |
| either of them, flagged `NO_RECORDED_VALUE` | a staleness marker on each of those series, and on `_sum` whether or not the point has one. Its bucket counts may be missing |
| exponential histogram, delta or no temporality, a malformed point | nothing. Counted in `partial_success` with the reason |

**Implemented.**

- **Names, units and labels** are those of a gauge or a sum, except that the unit `1` adds no `_ratio` and that
  the instrumentation scope is in the labels: `otel_scope_name`, `otel_scope_version`, `otel_scope_schema_url` and
  `otel_scope_<attribute>`, each if the scope has it. An attribute of the scope named `name`, `version` or
  `schema_url` is dropped, as the mapping specification says. Where a point, its scope and its resource have the
  same label, the point's is stored, then the scope's.
- **Values.** Bucket counts are added as 64-bit integers and rounded once, to the nearest double. `le="+Inf"`
  and `_count` are the point's `count`, even when the buckets add up to something else. The eight bytes of
  the sum are copied.
- **`le` and `quantile`** are OpenMetrics canonical numbers: `0.005`, `1.0`, `10.0`, `1e+06`, `+Inf`. This is
  how Prometheus writes them for a target it scrapes, so a metric has the same series whichever way it
  came. An attribute of the sender's own that is named `le` gives way on the bucket series and stays on the
  sum and the count (the same for `quantile`).
- **Whole or not at all.** The rows of a point go into one batch, or the point is refused. When a shard refuses
  one of its series for the active-series limit, all its rows are left out, those of active series too. A
  refused point counts as one in `rejected_data_points`, however many series it has.
- **Gauges and sums first.** A request is read twice: its gauges and sums, then its histograms and
  summaries, which take what is left of `maxSeries`, `maxSamples`, `maxDecodedBytes` and `maxLabelBytes`. Those that do
  not fit are refused one by one. Only what is counted for the whole request makes a histogram part of a 413:
  `maxAppendBytes`, and series compared in vain.
- **What cannot be read costs its points, not the request.** Bytes that are not UTF-8 become U+FFFD, and a value nested
  more than 16 deep refuses the points it belongs to (for gauges, sums and resources too since D116). In a histogram, a summary
  or a scope a JSON field of the wrong type does as well. The gauges and sums beside them are stored.
- **Two metrics in one series.** Gauges and sums have no scope in their labels, as before, so that their series
  stay the ones they were. Where two metrics of a request (another scope, name, unit or type) send the same series,
  the points of both are stored in it, of two at one time readers take the last, and the answer says so: a
  `partial_success` with a count of 0. A histogram or summary that no label tells from another metric's is refused.
  A scope is its name, version, schema URL and attributes, in any order; the decoder keeps a hash of the metric for
  each series, eight bytes. This is seen within one request only.
- **Attributes that become one label** are joined with `;` in the order of their keys on a histogram, a summary
  and their scope and resource, as the specification says; on gauges and sums as they arrive, as before.

| Reason in `error_message` | The point |
|---|---|
| `exponential histogram (not stored: send explicit buckets, …)` | an exponential histogram. The text names the SDK's environment variable |
| `data point with delta temporality (cumulative is required: …)` | a sum or histogram with delta temporality. The text names the SDK's environment variable and the Collector's processor |
| `sum or histogram without an aggregation temporality` | neither delta nor cumulative |
| `histogram whose bucket counts do not match its bounds (…)` | not one more count than bounds; no counts and no bounds is a histogram with only `+Inf` |
| `histogram whose bounds are not in increasing order` | a bound that is not above the one before it, or is NaN |
| `summary that gives one quantile twice` | |
| `histogram or summary data point of a series that another metric of the same request already sent (…)` | no label tells the two metrics apart; the first is kept |
| `malformed OTLP JSON: …` | a field of a histogram, a summary or their scope that is not what OTLP says it is |
| `histogram or summary with too many buckets or label bytes to fit one batch` | its rows and series need more than `maxBatchBytes`: some 3,500 buckets with 250 bytes of labels |
| `histogram or summary that did not fit the limits of one request (send fewer data points per request: …)` | the room above is used up. The text names the Collector's settings |

One text comes with points that are stored: `data points of gauges or sums stored in a series that another metric
of the same request sends too, …`, with an attribute that would tell the two apart and the Collector's `transform`
processor.

Each reason comes with how many points it refused and the name of the first metric, for example `2
exponential histogram (…), first in http_server_request_duration_seconds`. The reasons of gauges and sums
(time, labels, too many values) apply as well.

**Not implemented.** Exponential histograms (they need native histograms in the batch format, the files and the
query engine), delta temporality (it needs a running total per series), exemplars, `min`, `max` and start
times; the scope of gauges and sums, so two libraries that send the same one are one series. D108 says what each would take.
## What senders do with each status (D116, 2026-12-24)

Whether data survives a refusal is the sender's doing, and senders differ. **Measured here** with the
released programs at their default settings, each against a local server that gave the first request of
a destination the status in the column and took every later one (`scripts/senders/statuses.mjs`;
`Retry-After: 5` where the status allows one). "again" means that the same body came again, "dropped"
that it never did in the 60 s of the run.

| Sender | 400, 401, 404, 413 | 429 | 500 | 502, 503, 504 | connection cut | goes on for (its documentation) |
|---|---|---|---|---|---|---|
| Prometheus 3.17.0, `remote_write` | dropped | **dropped** | again | again | again | about 2 hours, until its write-ahead log lets go of the samples |
| OpenTelemetry Collector 0.167.0, `otlp_http` | dropped | again | **dropped** | again | again | 5 minutes a batch (`max_elapsed_time`) |
| Alloy 1.23.0, `prometheus.remote_write` | dropped | again | again | again | again | up to 8 hours, until its write-ahead log lets go (`max_keepalive_time`) |
| Alloy 1.23.0, `otelcol.exporter.otlphttp` | dropped | again | **dropped** | again | again | 5 minutes a batch, as the Collector |
| Alloy 1.23.0, `loki.write` | dropped | again | again | again | again | 10 retries, 0.5 s doubling to 5 minutes apart |
| Promtail 3.6.24 | dropped | again | again | again | again | 10 retries, the same |
| Python SDK 1.46.2 (OTLP over HTTP) | dropped | again | **dropped** | again | again | 10 s in all (measured too) |
| Node SDK 0.303.0 (OTLP over HTTP) | dropped | again | **dropped** | again | again | 10 s in all (measured too) |

- `Retry-After` was waited out by all but the two that speak Loki's push, which came again after 0.5 to
  1 s whatever it said. An SDK told to wait longer than what is left of its 10 s drops the data at once:
  answered 503 with `Retry-After: 5` for ever it sent a batch twice and gave up, with `Retry-After: 30`
  once.
- So **503 is the one refusal that every sender tries again**, and 429 and 500 each lose somebody's
  data. An ingest path answers 429 only for the tenant's rate, and never 500.

**What viz answers a sender, and what can be lost.** Every answer of the ingest paths that is not a
success, from here and from the gateway in front (`deploy/gateway`):

| Answer | When | Can data be lost? |
|---|---|---|
| 503, `Retry-After` 1 to 2 s | a full buffer, an overloaded shard, a stream being registered, a shard or the key-value store out of reach, an unforeseen error | only when it goes on for longer than the sender keeps trying (the table above): 10 s for an SDK that sends by itself, 5 minutes for a Collector, 2 hours for Prometheus |
| 503, `Retry-After: 30` | a record written by a newer release, a pool map, a limits record or a setting of the deployment that cannot be used, the gateway's host aliases unusable | the same; an SDK drops at once |
| 502, `Retry-After: 1` | from the gateway: the ingest Worker threw or did not answer | the same |
| 429, `Retry-After` up to 15 minutes | the tenant is over its ingest rate for spans or logs (D85); nothing of the request was stored | yes, by design, for what the sender cannot hold: a Collector drops a batch whose wait is longer than what is left of its 5 minutes. Prometheus never sees it: metrics have no such rate |
| 400 (Remote Write, Loki push); 200 with `partial_success` (OTLP) | some items refused, the others stored | the refused items: no sender sends them again, and the answer says how many and why. Python's SDK does not look at `partial_success`; Node's logs it, once the application has switched the SDK's own logging on |
| 400, 404, 413, 415 for the whole request | a body that cannot be read or is too large, a path or a signal that this deployment does not serve | the request: no sender sends it again, or sends it in smaller parts |
| 401, 403 | no key, or one that may not write | the request, until the key is right |

Not measured: how each sender behaves after more than 60 s, which is from its documentation (read
2026-12-24); senders other than these; any of this on Cloudflare, where an answer can also come from
the platform in front of the Worker.

## Traces and logs (stage 1, behind `INGEST_SIGNALS`)

What `/v1/traces`, `/v1/logs` and `/loki/api/v1/push` do when enabled. Contracts:
`contracts/BATCH.md` (signals 2 and 3, routing, "Streams per signal"), `contracts/TRACES.md`,
`contracts/LOGS.md` §1; decisions D57 (batches and per-signal shards) and D58 (OTLP stream
labels). Not enabled anywhere: since stage 2 flush drains these shards and the ledger lists
their files, but the publisher must read those tables first ("Needed changes" 2).

- **Tenant** only from the credential, as for metrics (`authenticate`). A resource attribute,
  a stream label or structured metadata named `tenant`, Loki's `X-Scope-OrgID`, other headers
  and the query string are never read.
- **Decoding.** Hand-written protobuf readers (fields in any order; unknown fields skipped;
  `key_strindex` and `string_value_strindex`, which are for profiles, ignored) and OTLP/JSON
  readers (lowerCamelCase, hex ids case-insensitive, 64-bit integers as strings or numbers,
  enums as integers and also as names). Strings are decoded leniently: invalid UTF-8 becomes
  U+FFFD, as the OTLP specification recommends ("UTF-8 String Handling"). Doubles keep their
  8 wire bytes. `gzip` for OTLP and Loki JSON; Loki protobuf is a snappy block body.
- **Canonical form** (what flush copies): attributes typed and sorted by key in UTF-8 order,
  the last of a repeated key kept; arrays, key-value lists, bytes and empty values as
  canonical OTLP JSON; event and link attributes as canonical OTLP JSON lists; `resource_fp`
  = FNV-1a 64 over the canonical resource list; `stream_id` = `series_id`'s function of the
  stream labels.
- **Spans.** One batch entry per (resource, scope). A span whose end is before its start is
  stored with `end = start` and `viz.clamped_end = true`. Routed per resource by
  `job=<namespace/name>\u0000instance=<service.instance.id>` to the tenant's slot in
  `{pool}/traces`.
- **OTLP logs.** Stream labels from the default resource attributes of D58 (`service_name =
  "unknown_service"` when absent), metadata from everything else (flattened, named, joined),
  timestamp `time_unix_nano` else `observed_time_unix_nano`, line = string body or plain
  JSON. Routed per resource, as spans, to `{pool}/logs`. What a record has beside its attributes
  becomes metadata too since D116: `scope_name`, `scope_version`, `event_name`,
  `dropped_attributes_count`, `scope_dropped_attributes_count`, in that order, each only if no
  attribute has its name and the row has room for it, so none of them refuses a record. They count towards
  `maxDecodedBytes` of the request, as all of a row does. What the
  scope has is written once with the metadata of the scope (`Under.full`), for the records that have room for all of it.
- **Loki push.** Labels parsed from `{name="value", …}` (Go escapes: `\u` and `\U` name a character,
  `\xHH` and octal a byte, and bytes that are not UTF-8 are refused; trailing comma) or the JSON `stream` object; structured metadata from the protobuf field or
  the JSON third element, its names made legal as attribute keys are (`trace.id` is stored as
  `trace_id`; values that meet under a name are joined with `;`). A push without any stream is 400,
  and a JSON stream without `values` is refused and counted: both were acknowledged until D116, and
  stored nothing. Routed by the stream's `job` and `instance` labels, or by the stream itself when it
  has neither.
- **Batches** of at most `MAX_BATCH_BYTES` per slot in arrival order, fingerprinted with
  SHA-256, appended with the same `appendAll` as metrics (whole-request retry, backpressure,
  overload, `stale_epoch`, `too_large` re-split), without `seriesIds` (not metered).
- **Wiring for stage 2** (2026-11-19, the only edge change of it): the derived pool's name comes
  from `signalPool` in `shard/src/pool.ts` (`signalMap` keeps its 503 for a name outside
  `POOL_NAME`), and `INGEST_SIGNALS` is read by `enabledSignals` there, so flush's full sweep and
  the stack derive the same names and the same flag. `scripts/otel-corpus.mjs --requests` also
  writes the requests it encodes, for the stack's end-to-end run through the real Worker
  (`stack/tools/signals_readback.mjs`); without the flag its output is as before. Run after it
  (2026-11-19): `npx vitest run`, **91 passed, 0 failed** (11 files); `tsc --noEmit` clean; the
  corpus at seed 1 (no `--requests`) writes the same batches and expected rows as before (the
  generator's draws are unchanged: requests are written after they are built).

**Base pools (stage 3, 2026-11-19).** A pool map whose pool ends in `/traces` or `/logs`
(`pool:<tenant>` or `DEFAULT_POOL`) is refused like one outside `POOL_NAME`: 503 with
`Retry-After: 30`, for every signal, metrics included, and nothing is stored (`validBasePool`, in `shard/src/pool.ts` since
review M-5 and shared with control, re-exported by `src/route.ts`; `contracts/BATCH.md`, "Streams per signal", changed first). Otherwise the metric
shard `{pool}/{slot}` of a pool `p/logs` would be the very object, under the very name, of the log
shard `p/logs/{slot}` of a pool `p`, and `query/` (which tells a shard's signal by its name, D62)
would read it as a log shard. Names that only look alike are pools like any other (`…/tracesx`,
`…/traces-1`, `…/logs/a`, `traces`). `query/` reads pool maps through this module's `poolMap`, so
it refuses such a tenant's reads with 503 too (`stack/README.md`, "Through the gateway").

**Per-item refusals.** A span or record that breaks a rule is refused on its own; the rest is
stored. OTLP answers 200 with `partial_success` (`rejected_spans` / `rejected_log_records`
and an `error_message` naming each reason with its count, at most 2,048 characters), as the
OTLP specification requires ("OTLP/HTTP Response", "Partial Success": "the server MUST
respond with HTTP 200 OK … MUST set the respective rejected_spans … or rejected_log_records
field with the number of … it rejected"; "The client MUST NOT retry the request when it
receives a partial success response"; read from opentelemetry-proto `docs/specification.md`
on 2026-11-19). Loki push answers 400 with the counts and how many entries were written (as
Remote Write: valid entries are stored, the sender does not retry 4xx). A body that does not
decode is 400 (OTLP: a `google.rpc.Status` in the request's encoding); too large is 413.

| Item | Refused when |
|---|---|
| span | `trace_id` not 16 bytes or all zero; `span_id` not 8 bytes or all zero; `parent_span_id` not 0 or 8 bytes; kind not 0–5; status code not 0–2; start or end past 2^63−1 ns; start outside the accept window (24 h back, 5 min ahead); name, trace_state, status message, event name or link trace_state over 8,192 bytes; more than 128 attributes in a list, an empty key, a key over 1,024 bytes, a value over 65,536 bytes; more than 128 events or links; a link id of the wrong length or all zero; an event time past 2^63−1; the span over 256 KiB |
| all spans of a resource and scope | a resource or scope attribute list breaking the attribute rules; scope name or version over 8,192 bytes; the entry over 256 KiB |
| log record | no timestamp; timestamp past 2^63−1 or outside the accept window (24 h back, 5 min ahead); severity number over 24; `trace_id` not 0 or 16 bytes, `span_id` not 0 or 8; line over 256 KiB; severity text over 1,024 bytes; a metadata name that is empty or over 1,024 bytes, a value over 8,192 bytes (or `INGEST_LOG_VALUE_BYTES`) or with NUL, more than 128 entries or 64 KiB, those of the resource and the scope counted in; an attribute with an empty key |
| all records of a stream (or OTLP resource and scope) | a label name breaking the rule or repeated, a value over 8,192 bytes or with NUL, more than 32 labels, no labels; Loki labels that do not parse; a JSON stream without `values` (counts as one entry) |
| span, record or Loki entry (decode limits, D71) | more than 65,536 key-value entries and array elements as received (a span with its events and links; a record's body and attributes; an entry's metadata): refused once its ids, kind, status, timestamps and event and link counts pass, without the attribute checks; not built past the limit. The same for a value nested more than 16 deep (until D116 that refused the whole request) |
| all spans, records or entries of it (decode limits) | a resource with one scope (spans), a log resource, a log scope or a Loki label set over the same limit, or with a value nested more than 16 deep |
| the request (413) | more than `maxSpans` / `maxLogRecords` (200,000 each), the body limits of metrics, more than `maxDecodedBytes` decoded or `maxJsonTokens` in a JSON body |

New limits (`INGEST_LIMITS` may set them): `maxSpans`, `maxLogRecords`, `spanAcceptBackMs`,
`spanAcceptAheadMs`, `logAcceptBackMs`, `logAcceptAheadMs`. The contract's ceilings (attribute
and field sizes) are constants and cannot be raised.

## Recorded samples over a service binding (contracts/ingest.ts, D45)

`RecordedSamples` is a named `WorkerEntrypoint` export of the ingest Worker (re-exported by
`stack/src/index.ts`, so viz-ingest has it). The ruler reaches it through a service binding
whose config names the entrypoint and carries `props: { caller: "viz-ruler" }`; no API key is
involved.

- **Who may call.** Only a binding of this account that names the entrypoint: the internet
  reaches only the default export's `fetch`, and the gateway binds only the default entrypoint.
  `ctx.props.caller` must be in `RECORDED_SAMPLES_CALLERS` (`viz-ruler`); any other binding, or
  one without props, is refused `unauthorized`.
- **Whose samples.** The tenant is the explicit first argument, never anything in a body;
  it must match `TENANT_ID`, and every batch id must start with `<tenant>/` (a `SampleBatch` id
  is `<tenant>/<shard>/<group>/<rule key>@<time>`), so a caller that mixed tenants up is refused
  and nothing is written.
- **The same path as Remote Write after decoding**: the same `Collector` (labels canonical and
  validated, the accept window, the series and sample limits), routing, appends, early refusal,
  active-series limit. Values are Prometheus' text form (`+Inf`, `Inf`, `-Inf`, `NaN`, a decimal;
  not hex, not empty, no whitespace).
- **Fails closed.** The promise resolves only when every sample is durably appended (a 204);
  otherwise it rejects with a message starting with the refusal word (`invalid`,
  `series_limit`, `too_large`, `backpressure`, `overloaded`, `unavailable`, `unauthorized`).
  Unlike Remote Write, a call with any invalid sample writes nothing at all. Re-sending is safe:
  identical batches are recognised by their fingerprint.
- **Every error it sees carries a word** (review of D52, m-8; 2026-11-19). `writeRecorded` turns
  anything thrown into a refusal (`asRefusal`): a refusal stays as it is, a request over the
  limits (413) is `too_large`, and anything else (the limits configuration, the pool map or KV
  unreadable, a shard unreachable, an unexpected error) is `unavailable`. A rejection without a
  word therefore comes only from the platform (no entrypoint, the callee's CPU or memory limit, a
  lost connection), which is when the ruler falls back to Remote Write (D52).

## A tenant's streams registered ahead (contracts/ingest.ts, D111)

In production a shard refuses the first write of a new stream until the tenant's ledger has logged the
stream's registration (`SHARD_REGISTRATION: "logged"`, D61), and edge answers that write 503 with
`Retry-After`. `TenantStreams`, a second named entrypoint of the ingest Worker, does that step without
a write. viz-control calls it for a new tenant and before it publishes a changed pool map, so the
tenant's first writes find their streams registered.

- **Who may call.** As for `RecordedSamples`: only a binding that names the entrypoint and whose
  `props.caller` is in `TENANT_STREAMS_CALLERS` (`viz-control`).
- **Which shards.** Exactly those edge would route the tenant's writes to under that map, in the three
  pools (metrics, `{pool}/traces`, `{pool}/logs`), by the router's own functions. All three whatever
  `INGEST_SIGNALS` says. The map is the caller's argument; `null` is the shared pool, `DEFAULT_POOL`.
- **What it does.** It calls `ensureStream` on each shard, at most six at a time, and asks those that
  are not yet registered again after 0.2 to 0.5 s: the ledger logs a registration about 0.2 s after it
  committed it, plus one R2 write.
- **Bounded.** It answers within 4 s whatever the shards do (`TENANT_STREAMS_WAIT_MS`): `registered`,
  or `pending` with how many are. A shard that was asked goes on by itself. It never throws.
- **Idempotent.** A stream that exists is left as it is; asked again, nothing is written.

## Active-series limit

Every batch `edge` appends carries `seriesIds`, the `series_id` of each series table entry
(read back from the entries it already built), and `seriesLimit`, the shard's share of
the tenant's limit: `limits:<tenant>` in KV = `{ "active_series": N }`, default
1,000,000, cached 30 s like the pool map; a record that cannot be read means the default,
not "no limit". The share is the limit divided evenly over the tenant's slots, rounded up.

When a shard answers `series_limit` it has stored nothing of that batch and names the new
series that do not fit. `edge` leaves the points that need one of them out (a histogram or a
summary whole) and sends the rest of that batch again, before the next one, so no batch takes room
that an earlier one counted on and no batch that was stored is sent again. A batch is sent at most five
times (`MAX_SENDS`): from the third on with the count the shard last gave as its limit, so that the
shard names every new series at once. That happens only if other requests take the room meanwhile;
when the fifth is refused too, the request is answered 503 for a retry. So a tenant at its limit keeps
writing the series it has; only new series are dropped. A series with points in two batches counts as
refused where it was and as stored where it was. The sender is told:

| Protocol | Answer |
|---|---|
| Remote Write | **400** (not retried by senders), `X-Prometheus-Remote-Write-Samples-Written`, and a body naming the limit, the shard's share, the active count, how many new series and samples were refused and how many were written. Not 429: a sender that retries 429 would resend the same new series for ever and fall behind on the series it has (review R-4; D21 rewritten) |
| OTLP | **200** with `partial_success`: `rejected_data_points` includes the refused points and `error_message` carries the same text |

Why the shard returns ids and `edge` filters, rather than `edge` splitting batches per
series: `design/DECISIONS.md` D21. `test/limit.test.ts` (11 tests); mutants in
`stack/scripts/mutants.mjs limit` and `scripts/mutants.mjs 'points (D108): W'`.

## Memory per request (decode limits, D71; review M-3)

What a request holds is bounded whatever its body's shape (`contracts/BATCH.md`, "Decode limits").

- **Counted before built.** Every decoder (OTLP metrics, traces and logs, protobuf and JSON; Loki
  push, protobuf and JSON) counts each key-value entry and array element, at any depth, against
  its item (`src/meter.ts`) before building it. At 65,536 the item is refused, the decoder builds
  nothing more of it and reads the rest only to check the wire, so a malformed body is still 400.
  `BUILT` counts what the decoders build, for the tests.
- **No offsets per child.** A protobuf level is read twice (first what its children need and
  how many there are, then the children), so an empty scope, span or record costs its two bytes
  and nothing more. A resource is encoded once for all its scopes.
- **Rows are bytes.** Accepted spans and records are laid out in one buffer (their fixed columns,
  their lengths, their variable bytes), not one object each, and the buffer does not double past
  `maxDecodedBytes`. A request's entries, streams, rows and series table count against that limit.
  Nothing refers to the body after decoding, and `index.ts` lets it go before the shards are
  written.
- **At most six batches at once** (D108, every signal). A batch repeats the labels, or the resource, of what it
  has rows of, so together they can be several times the decoded data. `edge` first plans them: which rows are in
  which. Of a request of up to six it makes all, once. Of a larger one it makes each for its fingerprint and size,
  lets it go, and makes it again when it is sent, one for each shard and at most six shards at a time; the
  memory of a batch is given back when the shard has answered, not when the garbage collector comes to it. While
  the fingerprints are made it can be seven: the six that are kept until it is known that there are more, and the one in hand.
  The points of one series are put next to each other first, in the order they arrived, so that its labels are in as
  few batches as can be. All of them together are at most `maxAppendBytes`.
- **The series table** grows by doubling up to its limit, and what it did not need is given back once the request
  is read, if that is more than 2 MiB. A series is found again by 30 bits of its hash mixed with two numbers chosen for the
  request, and then by comparing its entry; what is compared in vain is counted (`MAX_COMPARED`).
- **Labels are read only for a point that is stored** (OTLP metrics): its value and its time are looked at first, a gauge or sum
  point with the attributes of the one before it has that one's series, and `maxLabelBytes` bounds the rest. After 4 MiB of
  labels the series of a point is looked for by the point's own attributes, under its resource, scope and metric
  (`src/seen.ts`; for a histogram also by its bounds): every byte is compared, and what is found has its labels read no more. What is
  remembered for that takes at most 4 MiB, and about as much again while it grows. The buckets of a histogram after the first read only the labels from `le` on. The name of a
  metric is made once for each of its types, however many data messages it has, and put before the labels of a point
  only if another one stands there; it counts each time.
- **Names and values up to their limits** (`src/text.ts`). A label name, a label value, a metadata name
  or value, a log line, an attribute's typed or plain JSON is built up to its own limit and at most a
  piece of 1,024 characters more: that is enough to refuse it, and what follows is not built. The JSON
  of a nested value is exactly `JSON.stringify`'s below the limit. Attributes that become one label are
  joined first and written once. A point's labels are read up to one more than a series may have, a log
  level's metadata names up to one more than a record may have, a resource's labels up to
  `maxBatchBytes`. Between requests only label names of keys up to 128 characters are remembered, at
  most 4,096 of them. UTF-8 is checked on the bytes, without a string for each name and value.
- **Metadata of a resource and a scope, once** (`Level` in `src/logs.ts`). What they give to every log
  record is named, checked and measured once, and put in order and written once, when the first record
  that is stored needs it. A record is refused or measured by what it brings itself; when it is stored,
  the written entries are copied and its own put in their places. A scope without attributes uses
  its resource's. What stands beside a scope's attributes is checked once for each scope.
- **JSON** is refused (413) above `maxJsonTokens` structural characters before `JSON.parse`, which
  builds every value at once; realistic OTLP and Loki JSON has one per 10 to 35 bytes (measured
  on the bodies below), hostile JSON one per 1.5.

**The model.** While it decodes, a request holds its body as received (at most `maxBodyBytes`,
8 MiB) and decompressed (at most 8 MiB; gzip inflates through chunks of up to as much again), the
decoded data so far (at most `maxDecodedBytes`, 16 MiB, in a buffer at most one row larger), and
V8 heap: for protobuf, the item being decoded (at most 65,536 values) and a few numbers for each
series (at most 100,000; a protobuf body of as many series as a request may have peaks at 12.4 to 24.2
MiB in workerd, every other one measured at 8.9 MiB or less), for JSON, the parse tree (28.2 MiB at
the token limit, the worst shape found) and the body's text (up to 8 MiB more, modelled). While the
shards are written it holds the decoded data and at most six batches (6 MiB) and no body. All
but the V8 heap are ArrayBuffers. With every limit reached at once that is about 65 MiB for protobuf
and 95 MiB for JSON, both while it decodes (modelled from the parts, which no one body measured reaches together); two such
requests do not fit one 128 MB isolate. Realistic requests of 8,200 spans, records, entries, gauges or sums
(measured here) peak at 1.4 to 3.2 MiB of V8 heap as protobuf and 8.1 to 17.1 MiB as JSON in workerd,
and decode into 1.9 to 3.7 MiB (`Decoded` in the harness). Histograms take more ("With histograms", below).

**Measured here** (`node bench/memory.mjs`; 2026-11-19, one run per case; workerd 2026-11-17 local,
V8 heap only, from `--trace-gc`: "peak" is the largest heap a GC saw before collecting, garbage
included, "live" the largest it left. Node 22 alongside; Node does not compress pointers, so its
numbers are about twice workerd's). Hostile bodies are 4 MiB decompressed, each a few bytes per
item (review M-3's shapes and those found while fixing them); realistic ones have 8,200 items in
the shape of `bench/otel.mjs`.

| Body | Size | workerd peak, MiB: before → after | Node peak, MiB: before → after | Outcome: before → after | Node decode time, ms: before → after |
|---|---|---|---|---|---|
| traces: resource of empty KeyValues | 4.00 MiB | 139.2 → **2.7** | 245.2 → 5.3 | 0 stored → 0 stored | 878 → 44 |
| traces: resource attribute, array of empty values | 4.00 MiB | 63.4 → **1.0** | 133.6 → 1.4 | 0 stored → 0 stored | 472 → 27 |
| traces: empty scopes | 4.00 MiB | 49.2 → **0.2** | 69.8 → 0.3 | 0 stored → 0 stored | 16797 → 29 |
| traces: span of empty attributes | 4.00 MiB | 159.2 → **3.4** | 270.3 → 6.4 | 0 stored, 1 refused → 0 stored, 1 refused | 1402 → 46 |
| traces: span of empty events | 4.00 MiB | 115.7 → **0.1** | 213.5 → 0.3 | 0 stored, 1 refused → 0 stored, 1 refused | 993 → 29 |
| traces: span name of 4 MiB | 4.00 MiB | 4.0 → **4.1** | 4.2 → 4.2 | 0 stored, 1 refused → 0 stored, 1 refused | 21 → 9 |
| traces: minimal valid spans | 4.00 MiB | 64.9 → **3.6** | 67.8 → 6.1 | 107,546 stored → 107,546 stored | 523 → 302 |
| traces: empty spans | 4.00 MiB | 44.4 → **1.1** | 69.8 → 1.2 | 0 stored, 2,097,152 refused → 0 stored, 2,097,152 refused | 913 → 360 |
| traces: empty resources | 4.00 MiB | 1.0 → **1.0** | 0.8 → 0.6 | 0 stored → 0 stored | 24 → 28 |
| traces: span attribute of nested key-value lists | 4.00 MiB | 49.0 → **6.0** | 83.7 → 11.8 | 1 stored → 0 stored, 1 refused | 391 → 89 |
| logs: resource of empty KeyValues | 4.00 MiB | 123.7 → **2.7** | 232.9 → 5.3 | 0 stored → 0 stored | 1222 → 44 |
| logs: empty records | 4.00 MiB | 33.8 → **1.1** | 69.8 → 1.2 | 0 stored, 2,097,152 refused → 0 stored, 2,097,152 refused | 825 → 465 |
| logs: record of empty attributes | 4.00 MiB | 113.4 → **2.7** | 231.9 → 5.2 | 0 stored, 1 refused → 0 stored, 1 refused | 1244 → 38 |
| logs: record body, array of empty values | 4.00 MiB | 71.4 → **1.2** | 147.5 → 1.7 | 0 stored, 1 refused → 0 stored, 1 refused | 669 → 34 |
| logs: minimal valid records (200,000) | 2.10 MiB | 38.8 → **6.9** | 70.3 → 7.5 | 200,000 stored → 200,000 stored | 441 → 381 |
| loki: entry of empty metadata | 4.00 MiB | 119.7 → **2.7** | 181.2 → 5.2 | 1 stored → 0 stored, 1 refused | 831 → 34 |
| loki json: small entries | 4.00 MiB | 47.4 → **19.6** | 74.8 → 39.6 | 149,796 stored → 149,796 stored | 493 → 328 |
| metrics: resource of empty KeyValues | 4.00 MiB | 119.7 → **5.2** | 181.2 → 8.4 | 0 stored → 0 stored | 996 → 39 |
| metrics: resource attribute, array of empty values | 4.00 MiB | 43.1 → **1.3** | 71.4 → 1.6 | 0 stored → 0 stored | 235 → 27 |
| metrics: a 96 KiB resource copied into 2,000 series (157 KiB body) | 157 KiB | 1.4 → **1.2** | 1.3 → 1.2 | 2,000 stored → 413 | 1250 → 113 |
| metrics: point of distinct attribute keys, 256 KiB | 229 KiB | 2.8 → **3.2** | 4.4 → 4.9 | 0 stored, 1 refused → 0 stored, 1 refused | 363 → 36 |
| traces json: resource of empty attributes | 4.00 MiB | 112.0 → **0.0** | 224.1 → 0.2 | 0 stored → 413 | 777 → 9 |
| logs json: resource of empty attributes | 4.00 MiB | 112.0 → **0.0** | 224.1 → 0.2 | 0 stored → 413 | 916 → 9 |
| metrics json: resource of empty attributes | 4.00 MiB | 135.3 → **0.0** | 222.0 → 0.2 | 0 stored → 413 | 929 → 7 |
| traces json: attribute array of empty values | 4.00 MiB | 75.7 → **0.0** | 138.8 → 0.2 | 0 stored → 413 | 723 → 8 |
| traces json: empty objects at the token limit | 1.50 MiB | 43.0 → **28.2** | 85.0 → 50.8 | 0 stored → 0 stored | 289 → 178 |
| traces json: empty arrays at the token limit | 1.50 MiB | 13.5 → **11.5** | 25.6 → 21.6 | 400 → 400 | 121 → 120 |
| realistic traces, 8,200 spans | 3.44 MiB | 7.6 → **1.6** | 12.9 → 2.6 | 8,200 stored → 8,200 stored | 180 → 151 |
| realistic traces JSON, 8,200 spans | 7.11 MiB | 28.6 → **17.1** | 42.2 → 36.7 | 8,200 stored → 8,200 stored | 398 → 231 |
| realistic logs, 8,200 records | 2.14 MiB | 6.4 → **1.6** | 11.9 → 2.6 | 8,200 stored → 8,200 stored | 172 → 138 |
| realistic logs JSON, 8,200 records | 4.00 MiB | 16.8 → **12.7** | 25.4 → 14.6 | 8,200 stored → 8,200 stored | 274 → 166 |
| realistic Loki push (snappy), 8,200 entries | 383 KiB | 3.3 → **1.4** | 6.0 → 1.6 | 8,200 stored → 8,200 stored | 139 → 112 |
| realistic Loki push JSON, 8,200 entries | 1.64 MiB | 8.3 → **8.1** | 9.5 → 8.7 | 8,200 stored → 8,200 stored | 159 → 121 |
| realistic metrics, 8,200 points | 1.34 MiB | 3.1 → **3.2** | 4.0 → 4.0 | 8,200 stored → 8,200 stored | 121 → 132 |
| realistic metrics JSON, 8,200 points | 3.06 MiB | 8.5 → **9.2** | 18.1 → 18.2 | 8,200 stored → 8,200 stored | 117 → 124 |

Two outcomes change, both as the contract now says ("Decode limits": entries count as received):
the span's key-value list repeats one key two million times (OTLP forbids repeated keys; before,
the copies collapsed into one after all were built, and it was stored) and the Loki entry's two
million metadata pairs have empty values (dropped by the mapping; before, the entry was stored
without them). Every other outcome is the same, and so are the batches of every realistic body
(`bench/differential.mjs`). Node decode time is wall time of one synchronous run on a shared machine at load 7 to 9.

**With histograms** (D108; measured on a GitHub runner, 2026-12-24, the same harness, workerd 2026-11-17 local). A point
of the shape SDKs report by default (the 14 bounds of the HTTP conventions, 4 attributes, a scope with a name and a
version, a resource of 5 attributes) is 17 rows and about 5.4 KiB of series table, against about 270 bytes for a gauge.

| Body | Size | Rows stored | Points refused | Decoded | workerd, V8 heap peak / live / retained (MiB) | Node |
|---|---|---|---|---|---|---|
| 100,000 gauge points, no two alike | 3.23 MiB | 100,000 | 0 | 4.28 MiB | 12.4 / 8.6 / 3.7 | 21.0 / 13.3 / 7.3 |
| histogram points of 400 bounds, no two alike | 3.98 MiB | 100,098 | 400 | 6.20 MiB | 16.9 / 16.7 / 3.9 | 23.3 / 11.0 / 7.4 |
| 250 such points as JSON | 2.15 MiB | 100,098 | 1 | 5.25 MiB | 16.5 / 8.6 / 3.9 | 22.8 / 17.9 / 7.5 |
| one histogram point of 4 MiB of buckets | 4.00 MiB | 0 | 1 | 0 | 0.6 / 0.1 / 0.1 | 1.1 / 0.2 / 0.1 |
| 1,000 points as an SDK reports them | 410 KiB | 17,000 | 0 | 5.31 MiB | 3.5 / 1.6 / 1.2 | 5.0 / 3.1 / 2.1 |
| the same as JSON | 577 KiB | 17,000 | 0 | 5.31 MiB | 4.1 / 2.2 / 1.2 | 8.1 / 4.3 / 2.1 |
| 8,200 such points | 3.27 MiB | 51,017 | 5,199 | 16.00 MiB | 8.9 / 5.0 / 2.5 | 12.2 / 6.7 / 4.6 |
| the same as JSON | 4.59 MiB | 51,017 | 5,199 | 16.00 MiB | 17.9 / 9.5 / 2.5 | 37.2 / 21.6 / 4.6 |

The first row is a request `main` accepts too, which had not been measured: 12.5 / 8.7 / 3.7 there (measured here).
The peak of the second moves with what V8 has not collected yet: 15.9 to 24.2 MiB in eight runs here (30.0 to 37.4 in
Node). So `bench/memory.mjs --check` allows a request of 100,000 rows or more the budget of a JSON body, 32 MiB in
workerd.

Not measured: anything on Cloudflare (the isolate's memory as Workers reports it, under concurrent
requests); ArrayBuffers in workerd (no API; the harness prints Node's).

## A 429 stores nothing; a known refusal is not decoded again (D77, 2026-11-28)

(Since D116, 2026-12-24, a full buffer is answered 503 `ingest buffer is full; nothing was stored;
retry the whole request`. Where this section and its measurements below say 429 for a full buffer,
read that; 429 is left for the tenant's rate. The rule is the same: an answer that says nothing was
stored is true, and a refusal after a stored part does not say so.)

Two defects S10 measured on Cloudflare (`spikes/s10-signals-trial/README.md`, "Ingest"): a request
refused at the end could be partly stored (one of a tenant's two span shards appended, the other
was full, the request was answered 429), and a 429 cost a full decode (about 200 ms of CPU for
8,200 spans per refused attempt). Both had the same shape for metrics and logs: every signal fans a
request out to the tenant's slots through `appendAll`, and a single slot with several batches
could store the first and refuse the second.

**Implemented** (`src/route.ts`, `src/early.ts`, `src/index.ts`).
- **Admission before append.** `attempt` builds every batch and its fingerprint first; a request of
  more than one batch calls `Shard.reserve` on each of its shards at once and appends only when every
  shard granted, passing each shard's token with its appends. A refusal there (backpressure,
  overload, registering, stale epoch, too large) appends nothing; the grants already given are
  released. A request of one batch is appended directly, as before (no extra call). A slot that
  stops before its last batch (a refusal, a status this code does not know, a thrown call) releases
  its grant before it answers, so no grant outlives its request (review of D77, M-2; the shard also
  drops a grant on a refusal under it).
- **429 only if nothing was stored.** `appendAll` tracks whether any attempt newly stored a batch (an
  `ok` that is not a duplicate, or an append that threw). A full buffer after that, in any attempt
  (re-route on a stale epoch, re-split on `too_large`, the active-series limit, including giving up
  after a batch's fifth send), is answered **503 `ingest buffer filled while the request was
  being appended; retry the whole request`** with the shard's `Retry-After`. The `unavailable`
  outcome now carries an optional `retryAfterMs`.
- **Skew.** A shard without `reserve` (a release before D77 still running during a deploy), an error
  or an answer this code does not know: that slot is appended without a token, and the 503 rule
  still holds.
- **Refusing before decoding** (`src/early.ts`). In this isolate, a tenant refused 429 for a signal
  is suspect for 60 s; while it is, each of its request bodies is hashed (SHA-256 of the wire bytes,
  with the path, content type and encoding) before it is decompressed. A suspect body refused 429 is
  remembered with its plan (pool, epoch, and per shard each batch's fingerprint and size) for 5 min
  (at most 1,000 bodies and about 4 MiB, counted by `planCost`, oldest forgotten first; a plan of
  more than about 1,600 batches is not remembered: review of D77, m-5). Sent again: before the `Retry-After` it was given, 429 at once with the
  rest of it; after, `reserve(..., hold: false)` on its shards for exactly its batches: refused for
  room, 429 with the shards' `Retry-After`; overload or registering, 503; otherwise decoded and
  appended as usual. A map with another pool or epoch drops the entry. Remote Write, OTLP metrics,
  OTLP traces and logs and Loki push all do this. Another tenant, or another body of the same
  tenant, is decoded as before.

**Not implemented.**
- Refusing before decoding is per isolate: a retry that reaches another isolate is decoded there
  once. A new body of a tenant that is being refused is always decoded once.
- The probe's answer is not carried into the append: a body that passes the probe is reserved
  again after decoding (one more round trip on that path).
- No skipping of the reserve round trip when the shards have plenty of room (D77, "Would change
  if").

**Verified** (local workerd): `test/atomic.test.ts`, 13 tests. Before the fix (the release at
375e9ba, same tests, run in a scratch copy) the four defect-1 tests failed with the half stored:
OTLP traces over two shards `[1, 0]` batches stored after a 429; one shard, several batches `[1]`;
Loki push `[0, 1]`; Remote Write `[1, 0]`; and the defect-2 test decoded a body refused five times
**5** times. After: nothing stored after any 429, and that body decoded at most twice (its first
refusal marks the tenant, its second is remembered). The rest: grants released after a refusal; a
grant lost between the calls (`reserve` answering a token the shard does not know) and a shard
without `reserve` give 503, never 429, with the stored part counted; a one-batch request makes no
`reserve` call; inside the `Retry-After` no shard is asked; after it, with room, the body is decoded
once and stored, and no grant is left; still full, the probe refuses without a decode and holds
nothing; another body of the refused tenant and the same bytes from another tenant are accepted;
Remote Write's retries are refused before decoding too. Measurements and mutants: "Verification",
"A 429 stores nothing (D77)".

**With D82** (2026-12-04): a shard now gives up recorded payloads before it refuses for room
(`shard/README.md`, "Recorded payloads give way to appends"). A 14th test, "D77 with D82", checks that
this keeps the rule: one span shard has room for the request only once its recorded segment is given
up, the other is full; the request is answered 429 with no batch and no grant left on either shard,
and once the full one has room it is stored whole, once, with the recorded segment given up for it.
Edge's code is unchanged.

**Review of D77** (`design/reviews/d77-ingest-reservations.md`, dispositions there): M-1 (a grant
counted a request's whole one-shard total against the in-flight limits, so requests of more than 64
batches or 16 MiB to one shard were refused 503 for ever) is fixed in the shard; M-2 at both ends;
m-5 here. Tests: `test/admission.test.ts`, 16, each run first against 01e2770 (the reproductions R1a,
R1b, R1c, R2 and the "after every outcome" test failed there).

**Risks.** The extra round trip on multi-batch requests (measured here and on Cloudflare: S15); a
503 where a 429 used to be when a grant is lost (Remote Write senders retry 5xx, which is the safer
direction, M-2); remembered bodies cost up to about 4 MiB of isolate memory.

## Ingest byte rate of spans and logs (D85, 2026-12-05; revised after its review and both re-checks the same day)

**Implemented.** `limits:<tenant>` may set `trace_ingest_bytes_per_second` and
`log_ingest_bytes_per_second` (control's limits settings write them; contracts/BATCH.md "Ingest
byte rate"). `appendAll` reads the one of its signal for the credential's tenant (the record is
read and cached as the active-series limit is, `ingestLimits`), divides it evenly over the tenant's
slots of the signal's pool, rounded up (`rateShare`), and sends the share as `bytesPerSecond` with
every `reserve`, `append` and probe of a span or log request; OTLP logs and Loki push share the
log rate. Metric requests never carry one. A shard's `rate` refusal is answered **429** with the
shard's `Retry-After`, at most 900 s (`RATE_RETRY_AFTER_MAX_S`, 15 minutes, the time a shard keeps a
row; second re-check m-11: the shard's wait is exact and can be hours after one large request at a
low rate), and

    trace ingest rate limit reached: the limit is N bytes a second of spans per tenant
    (trace_ingest_bytes_per_second; S on each of its K span shards); nothing was stored; retry the
    whole request

with `the tenant is over this limit for about N s more;` before `retry` when the shard's wait is
longer than 900 s (OTLP: in a `google.rpc.Status` of the request's encoding; Loki push: plain text). As for every
429 nothing of the request was stored (D77): a request of several batches reserved room on every
shard first, so one shard over its share stores nothing on the others. A body refused for rate is
remembered and probed with the rate like any refused body (`refuseKnown`). The operator's ceilings
apply where the rate is read (review M-3): `LIMIT_CEILINGS`, one deployment-wide JSON value that the
ingest Worker (`stack/wrangler.jsonc`) and control both declare and `deploy/workers.json`
`shared_vars` sets for both, may hold either rate's ceiling, and `ingestRate` returns
`min(record, ceiling)`, the ceiling when the record or its field is absent, and no limit only when
both are absent. So a ceiling caps a tenant that never wrote its limits and a value stored before
the ceiling was lowered, with nothing republished. `LIMIT_CEILINGS` is parsed by the function control
and `deploy/configure.mjs` use too (`contracts/limits.mjs`, re-check M-6): unset, empty or `{}` is
no ceilings; anything but a JSON object of limit fields and positive integers, an ingest ceiling at
least 1,024, refuses **both** signals' writes with 503 (configure refuses such a release, so only a
value set by hand reaches this). A tenant's rate that is not a positive safe integer, or a record
that is not a JSON object, refuses that signal's writes with **503** and `Retry-After: 30` (never
"no limit"), while metrics and the other signal go on. The shard holds a tenant off for an
overdraft's bytes at the rate (contracts/BATCH.md): the header says at most 15 minutes, the message
the whole wait.

**Not implemented.** A default rate set by viz (D85 (g): the operator's ceiling is the deployment's
default); a daily byte budget; a
rate for metrics (`samples_per_second` still has no reader); weighting a tenant's share by where
its senders are.

**How it was verified** (local workerd, 2 workers, a fresh `--fsModuleCachePath` per run): `npx
vitest run` 16 files, 172 tests passed (163 before, plus `test/rate.test.ts`'s 9); `npx tsc
--noEmit` clean. `test/rate.test.ts` posts OTLP traces, OTLP logs and Loki push through the Worker
to real shards: 429, `Retry-After` and the message (at 1 B/s the wait is over 15 minutes: the
header says 900 and the message the whole wait), nothing stored by the refused request and its
retry; a request over two span shards, one over its share, storing nothing on either; the share
each shard is sent (1,000,001 over 4 slots: 250,001; 7: 2) and none for a tenant without a rate or
for metrics; the log rate not applying to spans nor the trace rate to logs; two tenants on the same
shard objects, each under its own limit, with `X-Scope-OrgID` naming the other ignored; unusable
values (0, negative, fractional, a string, null, a non-object record) answered 503 with metrics and
the other signal unaffected; the ceilings (a tenant without a record and one above the ceiling held
at it, one below kept, `{}`, empty and unset meaning none, eight unusable values, among them
`5000000`, `0`, a string, 1,023 and a misspelt field, answered 503 for both signals), and through
the Worker a tenant with no record refused 429 at a ceiling of 1,024 bytes a second and not limited
without it.

**Mutants** (applied to a copy of the tree outside git, `test/rate.test.ts` run with a fresh module cache). E1 to E10 ran on the first version (all killed); G1 to G4 on the first revision (all killed); G1 to G5 on the second (G5: a value the shared parser refuses read as no ceilings), all killed (the G1 to G5 rows below are this run's); G6 and G7 (m-11) on the third, both killed.

| Mutant | Caught by |
|---|---|
| E1: rate not sent with append | 4 failed; first: `test/rate.test.ts` "a tenant over its trace rate gets 429 with Retry-After, naming the limit and its share; nothing of the request is stored" |
| E2: rate not sent with reserve | 1 failed; first: `test/rate.test.ts` "a request of several batches over two shards, one of them over its share: 429, and neither shard stores its part (D77)" |
| E3: share not divided over slots | 1 failed; first: `test/rate.test.ts` "passes each shard its share of the limit, rounded up, and nothing to a tenant without one or to metrics" |
| E4: unusable rate read as no limit | 1 failed; first: `test/rate.test.ts` "a rate edge cannot use refuses that signal with 503 and Retry-After, never no limit; metrics and the other signal go on" |
| E5: tenant taken from a header (OTLP signals) | 1 failed; first: `test/rate.test.ts` "the limit is the credential's tenant's: another tenant on the same shards is not refused, and a tenant header changes nothing" |
| E6: rate limit read for the wrong tenant (first tenant cached) | 3 failed; first: `test/rate.test.ts` "passes each shard its share of the limit, rounded up, and nothing to a tenant without one or to metrics" |
| E7: rate refusal answered 503 | 4 failed; first: `test/rate.test.ts` "a tenant over its trace rate gets 429 with Retry-After, naming the limit and its share; nothing of the request is stored" |
| E8: trace field read for logs | 4 failed; first: `test/rate.test.ts` "passes each shard its share of the limit, rounded up, and nothing to a tenant without one or to metrics" |
| E9: metrics sent the trace rate | 2 failed; first: `test/rate.test.ts` "passes each shard its share of the limit, rounded up, and nothing to a tenant without one or to metrics" |
| E10: rate refusal message not naming the limit | 2 failed; first: `test/rate.test.ts` "a tenant over its trace rate gets 429 with Retry-After, naming the limit and its share; nothing of the request is stored" |
| G1: ceiling not applied to a tenant without a rate | 2 failed; first: `test/rate.test.ts` "the deployment's ceilings cap every tenant where the rate is read: one without a record, one whose value is higher, never one that is lower (review M-3)" |
| G2: ceiling not applied over a higher rate | 1 failed; first: `test/rate.test.ts` "the deployment's ceilings cap every tenant where the rate is read: one without a record, one whose value is higher, never one that is lower (review M-3)" |
| G3: unusable ceiling read as none | 1 failed; first: `test/rate.test.ts` "the deployment's ceilings cap every tenant where the rate is read: one without a record, one whose value is higher, never one that is lower (review M-3)" |
| G4: ceiling cache not keyed by value | 2 failed; first: `test/rate.test.ts` "the deployment's ceilings cap every tenant where the rate is read: one without a record, one whose value is higher, never one that is lower (review M-3)" |
| G5: a value the parser refuses read as no ceilings | 1 failed; first: `test/rate.test.ts` "the deployment's ceilings cap every tenant where the rate is read: one without a record, one whose value is higher, never one that is lower (review M-3)" |
| G6: Retry-After for rate not bounded (m-11) | 1 failed; first: `test/rate.test.ts` "a tenant over its trace rate gets 429 with Retry-After, naming the limit and its share; nothing of the request is stored" |
| G7: the message does not give the whole wait (m-11) | 1 failed; first: `test/rate.test.ts` "a tenant over its trace rate gets 429 with Retry-After, naming the limit and its share; nothing of the request is stored" |
**Known risks.** The even share refuses a tenant whose senders sit on few slots before its whole
limit (as for active series). The limit is cached 30 s per isolate, so a change takes up to 30 s
to apply. The message counts bytes of stored batches, which a sender cannot compute from its
request; it can only lower its rate. A `limits:<tenant>` record that is not a JSON object now
refuses that tenant's traces and logs (503) even for a signal with no rate; before D85 it affected
only metrics, which fall back to the default (review m-7: control cannot write one, so only a hand
edit can). A `LIMIT_CEILINGS` the parser refuses stops every tenant's traces and logs (503) until it is fixed;
`deploy/configure.mjs` refuses a release with such a value, so this needs a value set by hand (in
the dashboard), and control then refuses PUTs of limits the same way.
Conflict risk with the unmerged branches: none in `edge/`.

## Not implemented

- **Waiting for a registration instead of refusing.** A write to a stream nobody registered ahead (a slot
  an older tenant never used, a shard that lost its storage) is answered 503 at once and is the sender's
  to repeat; edge does not hold the request (D111, "Alternatives").
- **D77's refusal before decoding is per isolate**, and the probe's answer is not carried into the
  append ("A 429 stores nothing; a known refusal is not decoded again").

- Remote Write 2.0 (415), native histograms, exemplars, metadata.
- OTLP exponential histograms, and sums and histograms with delta temporality (refused in
  `partial_success` with what the sender can change; D108 has what each would need). Exemplars, a
  histogram's minimum and maximum, start timestamps, `target_info` and the scope of gauges and sums are
  ignored without a word in the answer. zstd is refused with 415.
- OTLP/gRPC. OTLP traces and logs and Loki push are decoded and appended, but only behind
  `INGEST_SIGNALS` (on in production from #21, D91; off by default elsewhere); stage 2 drains their shards into the ledger, `query/` reads
  them behind `QUERY_SIGNALS` (D62), the gateway routes both (stage 3), and the publisher reads
  them without publishing them (D64; "Needed changes" 2).
- For traces and logs: OTLP `schema_url`, the span `type` field (OTLP 1.12, development), event
  and link dropped-attribute counts, link flags, a log resource's count of dropped attributes, resource `entity_refs`;
  Loki's service-name discovery (a Loki stream without `service_name` keeps none); Loki's
  `parsed` field; metering active log streams; truncating over-long values instead of
  refusing the item; a per-tenant choice of OTLP stream labels.
- Per-tenant decode limits: `INGEST_LIMITS` applies to every tenant of the deployment. (Per-tenant
  ingest rates of spans and logs exist since D85: "Ingest byte rate of spans and logs".)
- Rate limiting at the edge. Quotas are the shard's job; the edge relays its backpressure
  and, while every shard of a tenant is inside an overload `Retry-After`, refuses that
  tenant's requests before decoding (an isolate-local hint, not a limit).
- Key revocation faster than the two caches (50 s together), and any tooling to create keys.
- Metrics about the edge itself (rejections by reason, bytes per tenant).
- Decoding without building: an item's attributes are still JavaScript objects while it is
  decoded (at most 65,536 values, 6.0 MiB at worst measured), not written from the wire to
  their stored form; a JSON body is still parsed whole (bounded by `maxJsonTokens`). D71 has the
  alternatives.
- Truncating an item over the decode limits instead of refusing it, and naming every rule an item
  over them breaks (it is named for the values limit once its scalar checks pass).

## Verification

2027-01-01, every answer held against `/openapi.json` (D124): `test/helpers.ts` passes what the tests get through `docs/test/document.mjs`, so an answer
that the document does not have fails the test that got it. 321 of 321 in 24 files; `tsc` clean. Three mutants of the document (`document (D124): …`), on a copy: 3 of 3 killed.

```
npm install
npx vitest run --maxWorkers=2   # 62 tests in 8 files, in workerd, against the real Shard
npm run typecheck               # clean
node scripts/mutants.mjs        # 43 mutants, on a copy outside the git checkout (the script refuses to run in it)
npm run bench       # decode throughput, in Node
npm run fixtures    # regenerate test/fixtures.json with protobufjs + snappyjs
```

Last run, 2026-11-19: **62 passed, 0 failed**; `tsc --noEmit` clean.

**With the recorded-samples entrypoint (2026-11-19): 71 passed, 0 failed** (9 files);
`tsc --noEmit` clean. `test/recorded.test.ts` (9 tests) calls the entrypoint the way the ruler
will, through service bindings that `wrangler.jsonc` points at this script itself (as
`viz-ruler`, as `viz-mcp`, and without props): seven samples in two batches with `1.5`, `+Inf`,
`-Inf`, `NaN`, `-0`, `1e3` and `Inf`, labels unsorted and one empty, read back from the shards
bit for bit with canonical labels and the contract's series ids, and the same call again stores
nothing new; the `viz-mcp` binding and the bare one are refused and write nothing; five bad
tenant ids, a non-string tenant, another tenant's batch, a batch id that only starts with the
tenant's name and one without an id are refused and write nothing to either tenant; nine kinds
of bad sample (not a value, hex, empty, no `__name__`, too old, too new, a fractional time, a NUL,
a non-string label value) each refuse the whole call with nothing written; a full shard buffer is
`backpressure`, never a success, and the same call succeeds once there is room; a tenant at its
active-series limit gets `series_limit` naming one new series, with the existing series written;
every refusal word is one the contract lists; the value parser accepts exactly Prometheus' text
form. On Cloudflare: `deploy/README.md`, Trial 3.

What the tests establish:

- **Round trip.** Remote Write bodies and OTLP protobuf and JSON bodies are sent through
  the Worker, read back with `tailRead`, and decoded by a `VZB1` decoder in
  `test/helpers.ts` that shares no code with the encoder. The stored samples equal the
  sent ones exactly, including `-0`, ±Infinity, a NaN with a payload and the staleness
  marker. Every stored series entry is checked for sorted unique labels, `__name__`, no
  empty values and a correct series id.
- **Series ids.** Five vectors were computed in Python with arbitrary-precision integers
  and pasted into `test/helpers.ts` (`PY_VECTORS`), including non-ASCII labels. The BigInt
  function, the hot-path function and the test's own implementation all reproduce them,
  and the hot path equals the BigInt function on 2,000 random label sets that include
  characters whose UTF-16 and UTF-8 orders differ.
- **Independent codecs.** `snappyjs` runs inside workerd: the decompressor inverts its
  output on ten inputs up to 200 KB, and `snappyjs` accepts the test compressor's output.
  `test/fixtures.json` holds a 54,751-byte `WriteRequest` (300 series, 600 samples,
  10,657 bytes compressed) and a 491-byte OTLP request, both encoded by `protobufjs` from
  `.proto` text in Node, compressed by `snappyjs` and `node:zlib`; the Worker stores
  exactly the expected samples from each.
- **Hostile input.** Truncated, overlong and out-of-range snappy and protobuf are refused
  with 400, a 4 GiB length declaration and a gzip bomb with 413, and 3,000 random byte
  strings produce nothing but 400 or 413.
- **Tenancy.** Two keys for two tenants writing to the same shard object each read back
  only their own rows. Five tenant-looking headers, a query string and labels naming
  another tenant do not move a write.
- **Backpressure and idempotency.** With `tenantMaxBytes: 16` on one of two slots the
  request gets 503 (429 until D116) and `Retry-After: 1`, and neither slot keeps a batch (until D77 the healthy one did). After
  the cap is lifted, the identical request gets 204 and each slot holds exactly one batch;
  a further duplicate changes nothing (`nextSeq` stays 2).
- **Acknowledgement order.** With a stand-in shard namespace whose appends resolve on
  command, the response is still pending after one of two appends has resolved.
- **Epochs.** A cached map at epoch 3 against a shard at epoch 5 gives 503 while KV still
  says 3, and 204 after exactly one KV read once KV says 5.
- **Splitting.** A 25,000-series request for one slot is stored as several batches of at
  most 1 MiB, in order.
- **Contracts v2** (`test/contract.test.ts`, 7 tests, and one rewritten in `codec.test.ts`).
  A series with labels named U+FFFF and U+10000 is stored with U+FFFF first, has the id of
  the byte-sorted label set and not the id JavaScript's order would give, and is one series
  whichever order the sender used. 128 labels, a 1,024-byte name (also 512 two-byte
  characters) and an 8,192-byte value are accepted; one more of each is rejected, as is a
  NUL in a name or value, and `INGEST_LIMITS` cannot loosen any of it. A 1,054,112-byte
  label set is rejected while the rest of the request is stored. Every timestamp in
  0..253,402,300,799,999 is written exactly; `-1`, the first millisecond of year 10000,
  ±2^53, `NaN` and ±Infinity are rejected even with an unlimited accept window. With a
  shard capped at 4,096 bytes the request succeeds in batches of at most 4,096 bytes; with
  a cap no row fits, it gets 503 and `Retry-After` and nothing is stored. Forty OTLP points
  with 39 different `job`/`instance` attributes all land in the one slot the resource
  routes to, carrying `exported_job` / `exported_instance`, in protobuf and in JSON.

Also checked by hand: `wrangler deploy --dry-run` bundles (69 KiB), and under
`wrangler dev` a 500-series body made by `protobufjs` + `snappyjs` sent with `curl`
returned 204 with `Samples-Written: 500`, and an OTLP/JSON body with one histogram
returned 200 with `rejectedDataPoints: "1"`.

### Mutation checks

`scripts/mutants.mjs` applies each change below on its own, runs the suite and restores
the file. Every one makes at least one test fail.

| # | Mutant |
|---|---|
| 1 | Tenant taken from the `X-Scope-OrgID` header |
| 2 | Response sent before the appends complete |
| 3 | Fingerprint random instead of derived from the batch |
| 4 | Fingerprint the same for every batch |
| 5 | Routing key built from `job` only |
| 6 | Routing by series instead of by sender |
| 7 | Expired timestamps accepted |
| 8 | Far-future timestamps accepted |
| 9 | 2xx on backpressure |
| 10 | 2xx on a shard error |
| 11 | No map refetch on `stale_epoch` |
| 12 | `stale_epoch` ignored |
| 13 | Secret not checked |
| 14 | Disabled keys accepted |
| 15 | Scope not checked |
| 16 | Labels not sorted |
| 17 | Empty-valued labels kept |
| 18 | Series id without the separator after the value |
| 19 | Series id without the carry between its two halves |
| 20 | OTLP exponential histograms dropped without being counted |
| 21 | Delta sums and histograms stored as if cumulative |
| 22 | Remote Write 204 despite rejected samples |
| 23 | Sample value passed through a JS number (NaN payload lost) |
| 24 | Batches not split at the size limit |
| 25 | Snappy decompressed-size limit not enforced |
| 26 | Snappy copy bounds not checked |
| 27 | Labels sorted in JavaScript string order instead of UTF-8 bytes |
| 28 | Timestamps before 1970 accepted |
| 29 | Timestamps after year 9999 accepted |
| 30 | `INGEST_LIMITS` may loosen the contract label limits |
| 31 | `INGEST_LIMITS` may raise the batch cap |
| 32 | Label set larger than a batch not rejected |
| 33 | OTLP point attribute `job`/`instance` not renamed |
| 34 | `too_large` from a shard treated as success |
| 35 | No re-split after `too_large` |

**Review fixes, early refusal, compatibility, names** (`test/overload.test.ts`, 7 tests;
`test/limit.test.ts`). An overloaded shard gives Remote Write and OTLP 503 with
`Retry-After`, stores nothing, and the retry after it clears is stored once; once every shard
of the tenant has refused, the next request is refused before its body is read; a status
edge does not know is 503, never 2xx; a key record with a tenant id outside `TENANT_ID`
authenticates nobody (R-9); key records, pool maps and limits records of a newer `v` are
503 unless this isolate holds the last good value, and a limit is never loosened to the
default; a pool map naming a pool with `_` is 503 and nothing is stored (D38); Remote Write
over the active-series limit is 400 and the existing series are written, also at the limit
(R-4).

**Registration before writes (D61).** A shard's `registering` refusal (the stream's
registration is not yet logged) is answered 503 with `Retry-After`, never 429, for Remote
Write and OTLP, and is not taken for an overloaded shard: the tenant's next request still
reaches the shard (`test/overload.test.ts`, "a stream being registered (D61)…"). Its text says what it is,
"a new stream is being registered; retry the whole request", unless a shard of the same request is
overloaded too. Mutants,
run on a scratch copy and both caught by that test: `registering` answered 429 ("expected 429
to be 503"), and `registering` noted as overload ("expected 1 to be 2"). This is release A's
edge half of D61 (`shard/README.md`, "Needed changes elsewhere" 1). Production runs the shards that way since
D111 ("A tenant's streams registered ahead"); every way in is tested against real shards and ledgers in
`stack/test/registration.test.ts`.

**Mutation check of 2026-11-19** (`node scripts/mutants.mjs` on a copy of `contracts/`,
`shard/` and `edge/` in a scratch directory; each mutant against the whole suite): **41 of
43 killed.** The eight added here and the test that failed for each: R-4 answered 429 again
(limit.test "Remote Write: 400 (not retried)…"); R-9 tenant ids not checked (overload.test
"…R-9"); overload answered 429, and overload without the shard's `Retry-After` (overload.test
"Remote Write and OTLP get 503 with Retry-After…"); no refusal before decoding, and an
overload not remembered (overload.test "…refused before its body is read or decoded"); a pool
outside `POOL_NAME` used (overload.test "a pool map naming a pool outside POOL_NAME…"). **Two
survive, both equivalent:** "2xx on shard error" (mutant 10) and "a shard status edge does not
know counts as stored" each remove one of the layers that refuse a failed or unknown append;
the last check of `appendAll` ("only `ok` counts as stored; anything not handled above
refuses the request") still answers 503, so behaviour does not change. The property has no
single point of failure; a mutant removing every layer at once was not run.

**Mutants of the entrypoint (2026-11-19)**, `node scripts/mutants.mjs recorded` on a copy of
the tree in a scratch directory (each against the whole suite, after the copy's unmutated
suite passed 71 of 71): **7 of 7 killed**. `node scripts/mutants.mjs --check`: all 50 patterns
apply (the earlier 43 were not re-run here).

| Mutant | Killed by |
|---|---|
| any service binding may write (caller not checked) | refuses a binding that does not name the ruler; every refusal word is one the contract lists |
| the tenant argument is not validated | takes the tenant only from its argument, validated; every refusal word … |
| batches of another tenant are accepted | takes the tenant only from its argument, validated (another tenant's batch) |
| invalid samples are dropped and the rest written | a call with any sample the HTTP API would reject writes nothing at all |
| a full buffer resolves (acknowledged, not written) | a full shard buffer is a retryable refusal, never a success |
| new series over the limit resolve | new series over the tenant's active-series limit are refused (series_limit) |
| values parsed with `Number()` (hex, empty accepted) | writes nothing at all (hex, empty); parses exactly Prometheus' text form |

### A 429 stores nothing (D77, 2026-11-28)

Measured here (local workerd). `npx tsc --noEmit` clean; `npx vitest run --maxWorkers=2`: **146 passed**
(14 files; 133 before this change, plus `test/atomic.test.ts`'s 13). One existing test asserted the
defect and was changed: `flow.test.ts` "429 … when one slot refuses" said "the healthy slot did
commit its batch"; it now says nothing is stored, and waits out the `Retry-After` before its retry
(`clearCaches()`, as the overload tests do), since a retry sent inside it is now refused before
decoding.

- **Reproduction first**: `test/atomic.test.ts` run against the release before (375e9ba, a scratch
  copy): the four defect-1 tests failed with `[1, 0]` (traces, two shards), `[1]` (one shard, several
  batches), `[0, 1]` (Loki push), `[1, 0]` (Remote Write) batches stored after a 429, and the defect-2
  test counted **5 decodes for 5 attempts**. After: all 13 pass.
- **Before/after on local workerd** (`spikes/s15-ingest-atomic/local-bench.mjs`; the two builds as
  two `wrangler dev` instances, requests alternating between them; a tenant's two span shards filled
  with S10's realistic 8,200-span bodies until they refused, 37 bodies each; CPU is utime + stime of
  every workerd process of the build over the batch, divided by the requests):

| Refused request, buffer full | Before: client ms p50 / p90, CPU ms per request | After |
|---|---|---|
| the same body retried at once (n = 200 each) | 135.5 / 196.8, **189.6** | 8.3 / 13.3, **9.0** |
| the same body after its `Retry-After` (n = 20) | 133.3 / 191.6, 164.0 | 16.6 / 20.7, 17.0 (the probe) |
| a new body each time (n = 30) | 126.0 / 215.3, 173.0 | 145.7 / 199.6, 208.7 |

  A new body is decoded in both (it has never been refused); its higher numbers after are within
  this machine's run-to-run spread at n = 30, and include the hash of the body (the tenant is
  suspect), the reserve and release round trips. Not separated further.

| Accepted request, acknowledgement (client ms, n = 199–200 each, alternating) | p50 | p90 |
|---|---|---|
| 2,000 spans, two shards, several batches (the reserve path), before | 51.6 | 69.8 |
| the same, after | 55.4 | 73.7 |
| 40 spans, one batch (no reserve), before | 10.2 | 13.6 |
| the same, after | 10.1 | 13.0 |

  So the reserve round trip costs about **3.8 ms at the median (7%)** of a multi-batch request
  locally, and nothing on a one-batch request. On Cloudflare a Durable Object round trip is longer
  (not measured: `spikes/s15-ingest-atomic/README.md`, the stage plan).
- **Rows written**: none added (24 per accepted 8,200-span request before and after; a refused one 10
  before, 0 after: `shard/README.md`, "Reservations (D77)").
- **Mutants** (`scripts/mutants.mjs`, "atomic (D77)", on a copy in the scratch area, against
  `test/atomic.test.ts`): all 10 killed.

| Mutant | Killed by |
|---|---|
| E1 no reserve phase | OTLP traces: one shard full…; one shard, several batches… |
| E2 a refusal at reserve still appends | the same tests |
| E3 other grants not released | the shard that granted room gets it back… |
| E4 a refusal after a stored part says that nothing was stored (it was "429 after a stored part" until D116) | a grant lost between the two calls…: 503, never 429; a shard without `reserve`… |
| E5 grants not passed to the appends | inside the Retry-After…; after it, with room… (no grant left) |
| E6 early refusal outlives the Retry-After | the same test |
| E7 the probe holds room | the same test |
| E8 every body of a suspect tenant refused early | another body of a refused tenant, and any body of another tenant… |
| E9 no refusal before decoding | the same traces body sent while the buffer is full…; inside the Retry-After… |
| E10 the probe ignored (refused until forgotten) | inside the Retry-After…; after it, with room… |

### A refusal keeps the data (D116, 2026-12-24)

`test/failures.test.ts` (new) sends one good request to every path in every encoding while the key-value store throws, and while
`INGEST_LIMITS` is no JSON: 503 with `Retry-After`, in the form the path's senders read, with nothing of the error in it; a mistake of the
sender is still a 4xx. The tests of a full buffer (`flow`, `atomic`, `admission`) expect 503 now. `npx vitest run --maxWorkers=2` with a
fresh `--fsModuleCachePath`, 2026-12-31: 179 of 179; `tsc` clean. The mutants below: 6 of 6 killed, after the three files were green in the same copy.

| Mutant (`scripts/mutants.mjs "status (D116)" -- test/failures.test.ts test/flow.test.ts test/atomic.test.ts`, on a copy) | Killed by, among others |
|---|---|
| a full buffer answered 429, which Prometheus drops | 503 with Retry-After for the whole request when one slot is full, nothing of it stored (D77, D116); a full retry stores nothing twice |
| an unforeseen error answered 500, which OpenTelemetry senders drop | the key-value store does not answer: 503, and nothing of the error is echoed |
| an unforeseen error without `Retry-After` | the same |
| an unforeseen error is echoed to the sender | the same |
| an unforeseen error on `/v1/metrics` answered in plain text, not as a `Status` | the same |
| `INGEST_LIMITS` that is not JSON answered 500 | INGEST_LIMITS that is not JSON (a mistake in the deployment): 503 |

The line in the log (D113; `scripts/mutants.mjs "failed (D113)" -- test/failures.test.ts`, 2027-01-01, on a copy): the exception's text in it, and no line at
all: 2 of 2 killed. All tests of `edge/` the same day: 334 passed.

What the senders themselves do was measured with `scripts/senders/statuses.mjs` ("What senders do with each status").

**Real senders against a viz whose buffer is full now and then** (`node scripts/senders/trial.mjs ORIGIN KEYFILE PROGRAMS WORK 30`, one run here, 2027-01-01,
against the whole viz in one process with `tenantMaxBytes` in `shard/src/shard.ts` at `6 << 20` in a copy). Each was set up with the file that "Send data"
prints, and its every third request was spoiled on the way: answered 429, cut, or its answer lost. Floods of metrics, spans and log lines kept the
buffer full: 1,594 of their 1,983 requests were answered 503 by viz. Nothing was missing and nothing there twice:

| Sender | It had | Requests | 503, buffer full | 429 | Cut | Answer lost | Missing in viz | There twice |
|---|---|---|---|---|---|---|---|---|
| Prometheus 3.17.0 | 11,110 samples | 17 | 3 | 2 | 1 | 1 | 0 | 0 |
| OpenTelemetry Collector 0.167.0 | 225 spans, records and points | 321 | 0 | 32 | 32 | 32 | 0 | 0 |
| Alloy 1.23.0, `otelcol.exporter.otlphttp` | 225 spans, records and points | 318 | 0 | 31 | 31 | 31 | 0 | 0 |
| Alloy 1.23.0, `loki.write` | 75 log lines | 34 | 0 | 4 | 4 | 3 | 0 | 0 |
| Alloy 1.23.0, `prometheus.remote_write` | 22 scrapes, by the gaps in `up` | 21 | 7 | 2 | 2 | 1 | 0 | 0 |
| Promtail 3.6.24 | 75 log lines | 28 | 0 | 3 | 3 | 3 | 0 | 0 |
| Node.js SDK | 151 spans and lines, and their count | 46 | 0 | 5 | 5 | 4 | 0 | 0 |
| Python SDK | 151 spans and lines, and their count | 55 | 0 | 6 | 6 | 5 | 0 | 0 |

Only the two that write metrics met viz's own 503 in this run; for the others it is known from `statuses.mjs` alone. Not tested: any of this on Cloudflare.

### One item and not the request (D116, 2027-01-01)

What the tests hold, each of which fails on the sources before the change:

- *What cannot be read costs its item* (`test/decode.test.ts`, `test/decode-metrics.test.ts`): a value nested 17 deep in a point, span, record,
  resource or scope refuses what it belongs to, in protobuf and JSON, 16 deep is stored, and so is the rest of the request; a byte that is not
  UTF-8 becomes U+FFFD wherever a string can stand.
- *What a log record has beside its attributes* (`test/logs.test.ts`) is stored as metadata, an attribute of the same name wins, and with 128 entries, or
  64 KiB less a few bytes, what fits is added and nothing is refused. `test/levels.test.ts` compares 400 random resources with a model that is written without the lists made once.
- *A long value* (`test/logs.test.ts`): refused past 8,192 bytes while nothing is set, stored whole up to 65,535 when `INGEST_LOG_VALUE_BYTES`
  says so (OTLP and Loki, protobuf and JSON), with the limits beside it unchanged; a setting out of range refuses the logs and nothing else.
- *What an event or a link left out* (`test/traces.test.ts`) is stored as its attribute `otel.dropped_attributes_count`, unless it has one of that
  name or 128 already, and a span that is over 256 KiB only with these counts, of events or of links, is stored without them. So they refuse no
  span; but they count towards the 16 MiB that a request may decode into, and a request just below that is refused whole with 413.
- *A unit that begins with `1/`* (`test/otlp.test.ts`) is written without the 1, as a unit in braces over `s` is: `1/s` is `_per_second`, `1/min`
  `_per_minute`, `1/{request}` nothing; `11/s` keeps its number.
- *Loki push*: names made legal and joined, a push without a stream refused, a stream without `values`, or with `null`, refused alone, exactly 128 names stored and 129 refused, and streams with neither
  `job` nor `instance` spread over the tenant's shards.

**Against `main`** (`node bench/differential.mjs origin/main --seeds 1`, 10,254 requests): 9,045 the same, 204 the same but for a reason's words, 1,005 different. To see
what the differences come from, three parts of the change were taken back in a copy: what stands beside the attributes, the new route, and the words of the
reason for a name. Then every request for logs and traces over OTLP is the same byte for byte. What is left is 83 Loki pushes with names that are mended (and 7
with another reason, because the name is no longer one), and 489 damaged metrics requests: 103 that were refused whole are taken, and 386 are refused with another word of what is malformed.

Against the release with that (6da3586e, 10,254 requests of seed 1): 46 are different, all of them traces that have such counts on an event or a link. With the
counts and the rule for units that begin with `1/` taken back in a copy, none is, for seeds 1 and 2 (10,476 requests).

**Decode time**, ordinary bodies of 8,200 items, lower quartile of 30 runs taken by turns with `main` (measured here, load 1 to 3): OTLP logs 25.6 ms and 26.8 ms on `main`, as JSON
48.8 and 49.3; Loki push 11.8 and 11.1, as JSON 13.3 and 13.0; spans 41.2 and 41.2. Only Loki's push in protobuf is slower by more than `main` differs from itself (0.1 to 1.5 ms), by 0.7 ms in
8,200 entries. Long values, the counts of events and links and the scope's checked list, which came after, change nothing of it:
in four processes of each, by turns, spans 41.9 to 48.0 ms (41.4 to 47.9 before them) and OTLP logs 26.5 to 28.4 (25.8 to 29.7).

`npx vitest run --maxWorkers=2` with a fresh `--fsModuleCachePath`, 2027-01-01, with long values and the counts of events and links: 333 of 333; `tsc` clean. Real senders with the files of "Send data" as printed
(Prometheus, the Collector, Alloy, Promtail; `e2e/suites/ingest-senders.e2e.mjs`) against a whole viz on this machine: 5 of 5.

**Other readers.** `scripts/otel-corpus.mjs` now sends scopes, event names, counts of dropped attributes and metadata names to be mended. Seeds 1 and 2, scale 2 (3,949 spans, 11,576 log entries):
flushed and read back by `engine/storage/readback`, and by PyArrow 27.0.0 and DuckDB 2.0.1 (549,225 checks), without a difference from what the generator expects.

**Mutants** (`scripts/mutants.mjs`, on a copy whose unmutated tests had passed): every mutant of this change is killed, 63 of 63 of `beside`, `value`, `dropped` and `unit`
in the last run, and so are the six of "A refusal keeps the data". Of the 20 named `levels:`, which the change touches, 19: "a metric without points is
refused" lives, as below. Two older mutants lived
at first, because the tests that caught them had shown something that is no longer refused: "a value past the limit not read" (they now have a value cut short) and
"UTF-8 surrogates accepted" (the test of `validUtf8`, which Remote Write uses, now tries every first byte with every second). Both are killed.

| Mutant | Killed by, among others |
|---|---|
| deep: a value nested too deep refuses the request (traces and logs, protobuf) | a value nested more than 16 deep refuses its span or record, or all of its resource, and the rest is stored |
| deep: a value nested too deep refuses the request (traces and logs, JSON) | a value nested more than 16 deep refuses its span or record, or all of its resource, and the rest is stored |
| deep: a value nested too deep refuses the request (metrics, protobuf) | a value nested more than 16 deep refuses its point, or every point of its resource, and the rest is stored |
| deep: a value nested too deep refuses the request (metrics, JSON) | a value nested more than 16 deep refuses its point, or every point of its resource, and the rest is stored |
| deep: a value nested too deep is stored without what it holds, and nobody told (traces and logs, protobuf) | a value nested more than 16 deep refuses its span or record, or all of its resource, and the rest is stored |
| deep: a value nested too deep is stored without what it holds, and nobody told (traces and logs, JSON) | a value nested more than 16 deep refuses its span or record, or all of its resource, and the rest is stored |
| deep: a value nested too deep is stored without what it holds, and nobody told (metrics, protobuf) | a value nested more than 16 deep refuses its point, or every point of its resource, and the rest is stored |
| deep: a value nested too deep is stored without what it holds, and nobody told (metrics, JSON) | a value nested more than 16 deep refuses its point, or every point of its resource, and the rest is stored |
| deep: off by one, 16 deep is refused (traces and logs, protobuf) | a value nested more than 16 deep refuses its span or record, or all of its resource, and the rest is stored |
| deep: off by one, 16 deep is refused (metrics, JSON) | a value nested more than 16 deep refuses its point, or every point of its resource, and the rest is stored |
| utf8: a byte that is not UTF-8 refuses the request (metrics) | bytes that are not UTF-8 are stored as U+FFFD, in a metric's name and in the key and value of an attribute, as in traces and logs |
| utf8: a byte that is not UTF-8 refuses the request (traces and logs) | bytes that are not UTF-8 are stored as U+FFFD, and cost nothing else |
| push: a metadata name that breaks the rule is stored as it came | Loki push: structured metadata names are made legal as attribute keys are, and only what cannot be is refused |
| push: an empty metadata name is stored | Loki push: structured metadata names are made legal as attribute keys are, and only what cannot be is refused |
| push: the last of the metadata values that meet under a name is kept, not all | Loki push: structured metadata names are made legal as attribute keys are, and only what cannot be is refused |
| push: values that are joined are not measured together | Loki push: structured metadata names are made legal as attribute keys are, and only what cannot be is refused |
| push: an entry keeps the metadata of the one before it (JSON) | Loki push: structured metadata names are made legal as attribute keys are, and only what cannot be is refused |
| push: an entry keeps the metadata of the one before it (protobuf) | Loki push: structured metadata names are made legal as attribute keys are, and only what cannot be is refused |
| push: JSON without streams is acknowledged | Loki push: a push that holds nothing viz reads is refused, not acknowledged |
| push: protobuf without streams is acknowledged | Loki push: a push that holds nothing viz reads is refused, not acknowledged |
| push: a stream without values is passed over in silence | Loki push: a push that holds nothing viz reads is refused, not acknowledged |
| push: a stream without values refuses the push | Loki push: a push that holds nothing viz reads is refused, not acknowledged |
| push: a stream whose values are null is acknowledged | Loki push: a push that holds nothing viz reads is refused, not acknowledged |
| push: the 129th metadata name is left out and nobody told | Loki push: an entry may have 128 metadata names, and one more refuses it |
| beside: the scope name is dropped | is written once for all records, and copied into each |
| beside: the scope version is dropped | is written once for all records, and copied into each |
| beside: the event name is dropped | is what the three lists make together, and what stands beside them as far as there is room, for 400 random resources |
| beside: the record's dropped count is dropped | is what the three lists make together, and what stands beside them as far as there is room, for 400 random resources |
| beside: the scope's dropped count is dropped | is what the three lists make together, and what stands beside them as far as there is room, for 400 random resources |
| beside: an event name is read from protobuf only | is what the three lists make together, and what stands beside them as far as there is room, for 400 random resources |
| beside: an event name is read from JSON only | is what the three lists make together, and what stands beside them as far as there is room, for 400 random resources |
| beside: a record keeps the event name of the one before it | is what the three lists make together, and what stands beside them as far as there is room, for 400 random resources |
| beside: a record keeps the dropped count of the one before it | is what the three lists make together, and what stands beside them as far as there is room, for 400 random resources |
| beside: a JSON count of the wrong type refuses the request | of the wrong type in JSON, it is as if it were not there |
| beside: the scope wins over an attribute of its name | is what the three lists make together, and what stands beside them as far as there is room, for 400 random resources |
| beside: the event name wins over the record's attribute | an attribute of the same name wins, whether it is the resource's, the scope's or the record's |
| beside: the event name wins over the scope's or resource's attribute | an attribute of the same name wins, whether it is the resource's, the scope's or the record's |
| beside: a full row is refused for what stands beside its attributes | never costs a record: what does not fit in the row's limits is left out |
| beside: what does not fit takes the rest with it | never costs a record: what does not fit in the row's limits is left out |
| beside: what does not fit ends the list, though the next entry would | never costs a record: what does not fit in the row's limits is left out |
| beside: what stands beside is added in another order | never costs a record: what does not fit in the row's limits is left out |
| beside: an entry too many is added to a record with one place left | never costs a record: what does not fit in the row's limits is left out |
| beside: the bytes of an entry that was added are forgotten | never costs a record: what does not fit in the row's limits is left out |
| beside: a value that the record replaces counts twice | is what the three lists make together, and what stands beside them as far as there is room, for 400 random resources |
| beside: a scope's name is added to a record that has one of its own | is what the three lists make together, and what stands beside them as far as there is room, for 400 random resources, with values of up to 65,535 bytes |
| beside: a scope's count is added to a record that has one of its own | never costs a record: what does not fit in the row's limits is left out |
| beside: a short value that is not ASCII counts as its characters | never costs a record: what does not fit in the row's limits is left out |
| beside: an event name with a NUL byte or too long is stored | is what the three lists make together, and what stands beside them as far as there is room, for 400 random resources |
| beside: what was added is not put in order | is what the three lists make together, and what stands beside them as far as there is room, for 400 random resources |
| beside: a scope name with a NUL byte or too long is stored | never costs a record: what does not fit in the row's limits is left out |
| value: a metadata value over 8,192 bytes is stored although no deployment asked for it | refuses each invalid OTLP record on its own, counted in partial_success |
| value: OTLP logs ignore INGEST_LOG_VALUE_BYTES | is stored whole up to 65,535 bytes when the deployment says so; the limits beside it stay |
| value: Loki push ignores INGEST_LOG_VALUE_BYTES | is stored whole up to 65,535 bytes when the deployment says so; the limits beside it stay |
| value: a setting past the format is taken at its word | a setting that is no whole number from 8,192 to 65,535 refuses the logs (503), and only them |
| value: a setting under 8,192 is taken: values every release stores are refused | a setting that is no whole number from 8,192 to 65,535 refuses the logs (503), and only them |
| value: a stream label may be as long as a metadata value | refuses each invalid OTLP record on its own, counted in partial_success |
| value: the refusal names 8,192 bytes whatever the deployment allows | is stored whole up to 65,535 bytes when the deployment says so; the limits beside it stay |
| value: an attribute of a record is cut at 8,192 bytes | holds at every level, for values that are joined, and for what stands beside the attributes |
| value: an attribute of a resource is cut at 8,192 bytes | holds at every level, for values that are joined, and for what stands beside the attributes |
| value: an attribute of a scope is cut at 8,192 bytes | holds at every level, for values that are joined, and for what stands beside the attributes |
| value: values that meet in a push are joined up to 8,192 bytes (protobuf) | holds at every level, for values that are joined, and for what stands beside the attributes |
| value: values that meet in a push are joined up to 8,192 bytes (JSON) | holds at every level, for values that are joined, and for what stands beside the attributes |
| value: a level over 64 KiB wins over what a record brings | a level with more than a record may have is not written out for what is left of it |
| value: a level over 64 KiB is written out of order | a level with more than a record may have is not written out for what is left of it |
| value: a level over 64 KiB is written without the levels above it | a level with more than a record may have is not written out for what is left of it |
| value: a level over 64 KiB is written out for every scope | a level with more than a record may have is not written out for what is left of it |
| value: a level over 64 KiB is put together for every record | a level with more than a record may have is written out once many records replace values of it |
| value: values that meet are cut when the first is as long as the limit | values that meet at one name are over the limit together, though the first alone is as long as a value may be |
| value: the event name keeps the limit of 8,192 bytes | holds at every level, for values that are joined, and for what stands beside the attributes |
| value: the scope name keeps the limit of 8,192 bytes | holds at every level, for values that are joined, and for what stands beside the attributes |
| dropped: the count of an event is lost (protobuf) | stores every span exactly, in protobuf, JSON and gzip, in the traces pool only |
| dropped: the count of a link is lost (protobuf) | stores every span exactly, in protobuf, JSON and gzip, in the traces pool only |
| dropped: the count of an event is lost (JSON) | stores every span exactly, in protobuf, JSON and gzip, in the traces pool only |
| dropped: the count of a link is lost (JSON) | stores every span exactly, in protobuf, JSON and gzip, in the traces pool only |
| dropped: a count of 0 is stored | stores every span exactly, in protobuf, JSON and gzip, in the traces pool only |
| dropped: the count wins over an attribute of its name | stores how many attributes an event or a link left out as one of its attributes, and refuses no span for it |
| dropped: the count refuses a span whose event has 128 attributes | stores how many attributes an event or a link left out as one of its attributes, and refuses no span for it |
| dropped: off by one, no count beside 127 attributes | stores how many attributes an event or a link left out as one of its attributes, and refuses no span for it |
| dropped: the counts refuse a span that is over 256 KiB only with them | stores how many attributes an event or a link left out as one of its attributes, and refuses no span for it |
| dropped: the counts of links refuse a span that is over 256 KiB only with them | stores how many attributes an event or a link left out as one of its attributes, and refuses no span for it |
| dropped: entries are counted in place of names | stores how many attributes an event or a link left out as one of its attributes, and refuses no span for it |
| dropped: a span that is too large without its counts is put together again | puts a span together once that is over 256 KiB by more than such counts |
| dropped: a span that is too large without its counts is put together to its end | puts a span together once that is over 256 KiB by more than such counts |
| dropped: a JSON count of the wrong type refuses the request | a JSON count of the wrong type on an event or a link is as if it were not there |
| unit: 1/s is written _1_per_second | maps gauges and cumulative sums identically from protobuf, JSON and gzip, and answers in kind |
| unit: a 1 is taken away in front of anything | maps gauges and cumulative sums identically from protobuf, JSON and gzip, and answers in kind |
| unit: a 1 before a blank stays | maps gauges and cumulative sums identically from protobuf, JSON and gzip, and answers in kind |
| route: Loki streams with neither job nor instance all go to one shard | routes a Loki stream with neither job nor instance by itself, so that such streams use all of a tenant's shards |
| route: a stream with an instance and no job is routed by itself | routes a Loki stream with neither job nor instance by itself, so that such streams use all of a tenant's shards |
| route: a stream without a sender is routed by its place in the push | routes a Loki stream with neither job nor instance by itself, so that such streams use all of a tenant's shards |
| push: /api/v1/push is not served | /api/v1/push, where a sender to Mimir or Cortex points, stores and answers as /api/v1/write does |
| push: /api/v1/push is taken for OTLP | /api/v1/push, where a sender to Mimir or Cortex points, stores and answers as /api/v1/write does |

Not tested: any of this on Cloudflare.

### When a secret ends, and how long a changed key is taken as it was (D114, 2026-12-24)

Measured here (local workerd). `npx tsc --noEmit` clean; `npx vitest run --maxWorkers=2`: 175 of 175 in 16
files. (Beside other jobs a test of `admission.test.ts`, which sends bodies of several MiB, once ran past vitest's 5 s.) The three new tests fail on the source before. New, in `test/auth.test.ts`, with the clock given:

- a secret whose record names an end works a millisecond before it and is refused at it, with one read of KV in
  all: from the record the isolate still has cached;
- a record without the field, as a release before D114 writes it, has no end of its own; an end that is not a
  whole number of milliseconds authenticates nobody;
- a key that is disabled is taken as it was for 20 s in an isolate and refused after them, and KV is asked for a
  copy at most 30 s old. That KV keeps to that is Cloudflare's documentation, not measured.

| Mutant (`scripts/mutants.mjs`, on a copy, against `test/auth.test.ts`) | Killed by |
|---|---|
| a secret's end is ignored | is refused from the moment its record names… |
| a secret works at the moment it ends | the same test |
| an end that cannot be read counts as none | without the field… an end that cannot be read authenticates nobody |
| a changed key is taken as it was for a minute by the isolate | is taken as it was for 20 s in an isolate… |
| a changed key is taken as it was for a minute by KV's cache | the same test |

### The review of D77 (2026-11-28)

Measured here (local workerd), each vitest run with `--no-cache` **and** `--fsModuleCachePath` set to a
directory of the tree's own (in vitest 5.1.1 `--no-cache` leaves the module cache on: review m-6).
`npx tsc --noEmit` clean; the whole suite **162 passed of 162** (15 files; 146 before). `test/admission.test.ts` (16 tests) was first
run against a copy of 01e2770: R1a (503 ×3), R1b (503), R1c (200 and 503), R2 (grants held) and "after
every outcome" (grants held) failed there, as the review reproduced them; all pass now.

**Mutants** (`scripts/mutants.mjs 'review (D77)'`, on a copy in the scratch area, each against the
**whole** suite, with a module cache of the copy's own). The review ran its nine against a 35-test
subset (8 survived). Against the whole suite, before the m-4 tests were written: **7 of 9 survived**
(R1–R5, R8, R9; R6 was killed by the new m-5 test, R7 as in the review). After the tests: **9 of 9
killed**, and the fixes' own three killed:

| Mutant | Killed by |
|---|---|
| R1 an append that throws does not mark the request stored | R1: an append that throws counts as stored… (a throw, then a re-route, then a full buffer: 503) |
| R2 the probe ignores a changed pool or epoch | R2: a remembered body is decoded again when the tenant's map moved… |
| R3 the body key without path, content type and encoding | R3: the same bytes under another content encoding are not the remembered body |
| R4 a duplicate counts as stored | R4: a duplicate is not counted as stored… (429) |
| R5 series rounds exhausted: 429 even after a stored part (since D116: says that nothing was stored) | R5: the series rounds give up after a part was stored: 503, and not told that nothing was stored |
| R5 series rounds exhausted: does not say that nothing was stored (2026-12-31; until then it said that the buffer was full) | R5: the series rounds give up with nothing stored: 503 that says so… |
| R6 an accepted body is not forgotten | R6: an accepted body is forgotten…; m-5 "…an accepted body is forgotten" |
| R7 every body hashed, no suspect gate | Remote Write: a refused body sent again…; `flow` OTLP gets 429… |
| R8 the probe's `overload` answer ignored | R8: a probe answered `overload` is a 503 at once, not a decode |
| R9 an early refusal's `Retry-After` fixed at 1 s | R9: inside its Retry-After, an early refusal answers what is left… (a unit test of `refuseKnown` with 5 s; at the HTTP level it was equivalent while the shard's room `Retry-After` is 1 s) |
| F1 a slot that stopped early does not release its grant (M-2) | after every outcome: … the shards hold no grant |
| F2 the refused-body cache not bounded by bytes (m-5) | plans of many small batches: what is remembered stays under MAX_BODY_BYTES… |
| F3 a plan over a sixteenth of the bound is remembered (m-5) | a plan larger than a sixteenth of the bound is not remembered… |

The builder's E1–E10 ("atomic (D77)") against the whole suite: **10 of 10 killed**. Six older patterns
that no longer applied to `route.ts` (written before D77 changed it) were re-anchored and run: five
killed; **"a shard status edge does not know counts as stored" survived**, equivalent as before (the
fail-closed check at the end of `appendAll` refuses an unknown status whatever `appendSlot` does with
it). `node scripts/mutants.mjs --check`: all 127 patterns apply.

### Streams registered ahead, and the refusal's own words (D111, 2026-12-24)

`npx vitest run --maxWorkers=2 --fsModuleCachePath <fresh dir>`: **184 passed (17 files)**; `npx tsc --noEmit` clean.
New: `test/streams.test.ts` (11) and one test in `test/overload.test.ts`. The shards here have no ledger, so
these tests cover who is asked, how often and for how long; that a stream is registered in the end, and
what a sender then sees on each path, is tested with the real ledger in `stack/test/registration.test.ts`
and through control in `stack/test/gateway/registration.e2e.test.ts`.

**Mutants** (`node scripts/mutants.mjs 'streams (D111)'` and `'D61: a'`, on a GitHub runner, in a full copy of the
checkout without `.git` in which the unmutated tests passed first, a fresh module cache each): **18 of 18
killed.** Run again on 2026-12-31 at `cd5c839c`: the suite 192 of 192, the 14 of `'streams (D111)'` killed. For the shard that hangs, that run had
no result, because the test then ended by its own time limit; its stand-in hangs for three seconds now, and the mutant fails on what the test expects.

| Mutant (`src/streams.ts` unless named) | Caught by |
|---|---|
| asked for metrics only; for the tenant's first slot only; for every slot of the pool | "asks once per slot of the tenant for metrics, traces and logs…", "the shards it asks are exactly those edge sends the tenant's writes to…" |
| a shard that answers "not registered" is taken as done; asked once, never again; a registered one is asked again | "asks the shards still waiting again, and only those…" |
| a shard that fails is taken as done; one that hangs is waited for without end | "answers in time whatever the shards do…" |
| more than six calls at once | "holds at most six calls at once" |
| a shard there was no time to ask is taken as done | "a shard there was no time to ask is not counted as registered…". It survived until that test was added |
| the caller is not checked | "refuses a binding that does not name control…" |
| the tenant id is not checked; a map edge would not route with is used; no limit on the slots | "refuses a tenant or a map edge would not route with…" |
| a registration under way is called an overload (`src/route.ts`) | "a stream being registered (D61)…" |
| an overload beside a registration is called a registration (`src/route.ts`) | "one shard overloaded and another registering…" |
| a stream being registered answered 429; or noted as an overloaded shard (`src/route.ts`) | "a stream being registered (D61)…" |

Three older patterns of `scripts/mutants.mjs` do not apply to the present source (`--check` lists them: "no
re-split after too_large", "E7 the probe holds room", "R9 an early refusal's Retry-After fixed at 1 s"). They did
not before this change either, and nothing here re-ran them.

### Stage 3 of traces and logs (2026-11-19)

The base-pool rule above. `npx vitest run --maxWorkers=2`: **92 passed, 0 failed** (11 files; one
new test in `test/overload.test.ts`: two bad pools (`…/traces`, `…/logs`) as the tenant's map and
as `DEFAULT_POOL`, each refused for Remote Write, OTLP metrics, OTLP traces and Loki push with
nothing in the shard it names or in its derived pools; six look-alike names accepted and stored;
the good map again stores spans in its traces pool). `npx tsc --noEmit` clean.
`node scripts/mutants.mjs --check`: all 73 patterns apply (one older pattern, "spans appended to
the metrics pool", no longer applied since stage 2 moved the derivation to `signalPool`; it now
mutates `signalMap` to return the metrics pool). Run on a copy of the tree in a scratch directory,
after the copy's suite passed 92 of 92, each against the whole suite:

| Mutant | Killed by |
|---|---|
| a base pool ending in `/logs` is accepted | a base pool ending in /traces or /logs is refused (503) … |
| a base pool ending in `/traces` or `/logs` is accepted | the same |
| a pool map whose pool is outside `POOL_NAME` is used (pattern moved into `validBasePool`) | a pool map naming a pool outside POOL_NAME is refused (503) …|
| spans appended to the metrics pool (retargeted at `signalMap`) | the base-pool test; stores every span exactly …; refuses each invalid span … |

Through the gateway, the same rule is also checked end to end and the first mutant killed again
there (`stack/README.md`, "Through the gateway").

### Every error of the recorded-samples entrypoint carries a refusal word (2026-11-19)

Review of D52, m-8: with any shard of the isolate marked hot, `writeRecorded` read the tenant's pool
map in `refuseEarly` outside any `try`, so an unreadable map (invalid, of a newer version, a KV
error) or a missing shared pool rejected with the bare error (`shard pool map is invalid`), and the
ruler took the entrypoint for one that did not answer and sent the same batches by Remote Write.
Errors other than 413 thrown while the samples were read were also rethrown bare. Now
`writeRecorded` wraps the whole call and maps every error (`asRefusal`; the three inner `try`
blocks it replaces mapped the same way). The `unavailable` row of `contracts/ingest.ts` now also
names an unreadable limits record and an unexpected error, and says that every error the
entrypoint sees carries a word (contract text first; no new word, since an older ruler would
take a new one for no answer and fall back).

Two tests in `test/recorded.test.ts`:

- **Through the binding** (`RULER_SINK`, the review's case): a shard sheds load (`maxInFlight: 0`)
  and the call is `overloaded`. The shard then takes load again, and a second `overloaded` proves
  the isolate serving the entrypoint holds a hot shard. Then four tenants whose `pool:` record is
  not JSON, names a pool outside `POOL_NAME`, names a pool ending in `/logs`, or is of a newer
  version are each `unavailable: shard pool map …`.
- **Each error path, with its word**, first with nothing hot and then with a shard hot: the limits
  configuration not JSON, KV failing while the pool map is read, no shard pool configured, an
  invalid pool map, a shard that cannot be reached, an unexpected error while the samples are read
  (a value whose text form throws, only possible in a direct call: such a value cannot cross a
  binding) are `unavailable`, more samples than a call may carry is `too_large`, and each word is
  one the contract lists. With `unauthorized`, `invalid`, `series_limit`, `backpressure` and
  `overloaded` tested above, every word is reached.

**Before the change** (the 859e201 `src/recorded.ts`, in a scratch copy): both new tests fail,
through the binding with exactly `expected 'shard pool map is invalid' to match /^unavailable:
shard pool map /`, the table at the unexpected error (`'injected: no text form'`). **After**: `npx
vitest run --maxWorkers=2`, **94 passed, 0 failed** (11 files); `npx tsc --noEmit` clean.

**Mutants** (`node scripts/mutants.mjs recorded:` on a copy of `contracts/`, `shard/` and `edge/` in
a scratch directory, after the copy's suite passed 94 of 94 and `--check` found all 76 patterns;
each against the whole suite; the copy's sources compared with the shared tree afterwards: equal):
**10 of 10 killed**, the seven earlier entrypoint mutants again (the three inner `try` blocks they
sit beside were removed) and three new ones:

| Mutant | Killed by |
|---|---|
| an error the entrypoint sees is rethrown without a refusal word | through the binding …; each error path …; every refusal word is one the contract lists |
| only HTTP errors get a refusal word (KV and unexpected errors pass bare) | each error path … |
| a request over the limits (413) is `unavailable`, not `too_large` | each error path …; every refusal word is one the contract lists |

### Decode limits and memory (2026-11-19, review M-3, D71)

```
npx tsc --noEmit
npx vitest run --maxWorkers=2                 # test/decode.test.ts is new
node bench/memory.mjs                         # heap per request, Node and workerd (bodies: bench/bodies.mjs)
MEM_SRC=/copy/of/old/src node bench/memory.mjs   # the same against another version of src/
node bench/differential.mjs origin/main       # metrics: same batches as main (live)
node bench/differential.mjs 530c1cd --seeds 1,2,3   # every signal: same batches as before this change
node scripts/mutants.mjs decode:              # on a copy outside the git checkout
```

**Last run** (2026-11-19): `npx vitest run --maxWorkers=2` **133 passed, 0 failed** (13 files, 39 tests new); `npx tsc --noEmit`
clean. New: `test/decode.test.ts` (spans, logs, Loki) and `test/decode-metrics.test.ts` (metrics, kept
apart so it carries over to a tree with metrics only), bodies written by hand in `test/wire.ts`:

- **Each hostile shape is refused, cheaply**, for every path (OTLP traces, logs and metrics in
  protobuf and JSON, Loki push in protobuf and JSON): a resource, scope, span, event, record,
  entry, label set or data point of 4N and 8N empty entries or elements (2N and 4N for JSON) is
  refused with its reason, the valid item after it is stored, and `BUILT` (every entry and element
  a decoder creates, counted apart from the meters) stays at most N + 64 and the same for both
  sizes: building stopped at the limit.
- **At the limit**: an item of exactly 65,536 values is stored with every value (a span of four
  arrays, a log record's body, a data point of 16 labels, a Loki entry, a Loki label set) and one
  more is refused; a span of exactly 128 events and 128 links is stored with every one; a resource
  and its scope are counted together; exactly `maxDecodedBytes` is accepted and a byte less is 413
  (metrics, spans, logs); exactly `maxJsonTokens` is accepted and one less is 413 (each endpoint).
- **The rest is still read**: past the limit a truncated field is still 400; JSON still checks every value's type.
- **Through the Worker**: each endpoint answers with its status (OTLP `partial_success`, Loki 400)
  and stores the rest; a resource copied into more series or entries than `maxDecodedBytes` is
  413 and nothing is stored.
- `validUtf8` agrees with a fatal `TextDecoder` on 20,000 random byte strings biased to the edges
  of multi-byte forms (more than 5,000 of them invalid, as the test checks).

**Unchanged answers.** `node bench/differential.mjs origin/main`: **605 of 605 metrics requests
identical** to `main`'s decoders (batches byte for byte, series ids, counts, refusal reasons):
`test/fixtures.json` (Remote Write and OTLP, protobufjs and snappyjs), the realistic metrics
bodies, and 300 random OTLP metrics requests in protobuf and JSON (every AnyValue kind, nested,
repeated and colliding keys, empty values, NaN, unicode, every temporality, histograms, staleness
flags; 5,618 points refused for their reasons). `node bench/differential.mjs 530c1cd --seeds
1,2,3` (the tree before this change): **1,294 of 1,294 identical**, also the realistic traces,
logs and Loki bodies and `scripts/otel-corpus.mjs`'s 187 requests for three seeds, and 496 copies
of its protobuf requests with one to three random bytes changed (33 items refused and 118 bodies
refused whole, with the same reasons and messages before and after).

**Memory**: the table in "Memory per request" (`node bench/memory.mjs`, before with
`MEM_SRC` at the old sources); `node bench/memory.mjs --check` passes: every case under its heap budget, 16 MiB for
protobuf in Node and workerd, 32 MiB (workerd) and 64 MiB (Node) for JSON, whose parse tree only the
token limit bounds.

**Mutants** (`node scripts/mutants.mjs <subset>` on a copy of `contracts/`, `shard/` and `edge/`
outside the checkout, after the copy's suite passed 133 of 133 (13 files); each against the whole suite).
`--check`: all 105 patterns apply. The four older patterns this change moved were re-anchored with
the same intent (histograms silently dropped; a refused resource counted once; span attributes
after the third dropped; resource and scope attributes dropped from log metadata).

**Last run: 59 of 60 killed; the one survivor is killed by `bench/memory.mjs --check`.**
Subsets: `decode:` (29), every `otel:` mutant (19, re-anchored ones included), and the metrics
mutants this change could reach (histograms, delta sums, `exported_job`, label order, empty-valued
labels, series ids, NaN payload, batch splitting, label sets over a batch, the snappy limit,
Remote Write 204; 12). The other subsets do not touch the decoders.

| Mutant (`decode:`) | Killed by (one of) |
|---|---|
| span attributes built without the meter and counted afterwards | traces: span of empty attributes, then a valid span: … built no further than the limit however large it is |
| log record attributes built without the meter and counted afterwards | logs: record of empty attributes, then a valid record: … |
| data point attributes built without the meter and counted afterwards (metrics) | metrics: point of empty attributes, then a valid point: … |
| array elements built past the limit (the check after the build) | traces: span attribute, an array of empty values: … |
| the meter is not incremented | traces: resource of empty KeyValues: … |
| key-value list entries not counted | traces: span attribute, a key-value list of empty entries: … |
| array elements not counted (metrics) | metrics: point attribute, an array of empty values: … |
| Loki structured metadata not counted | Loki: entry of empty structured metadata, then a valid entry: … |
| the span meter not reset per span | traces: span of empty attributes, then a valid span: … |
| a scope counted without its resource | counts a resource and each of its scopes together (spans) |
| off by one: an item of exactly the limit refused (`take` and `over` disagree: the last value is dropped and the item stored) | stores an item of exactly 65,536 values, and refuses one more (the stored content: this mutant **survived** the first run, which checked statuses only; the test now reads every value back) |
| off by one: an item one over the limit accepted | stores a data point of exactly 65,536 values, and refuses one more |
| off by one: a Loki label set of exactly the limit refused | stores an item of exactly 65,536 values, and refuses one more |
| off by one: events past the 128th built (a span of 128 events loses one) | stores a span of exactly 128 events and 128 links, every one … (**survived** the first run; the test was added for it) |
| off by one: links past the 128th built | the same |
| a value past the limit not read (a malformed body accepted) | still reads the rest of an item it has stopped building: a malformed body is 400 |
| overlong three-byte UTF-8 accepted | `validUtf8` agrees with a fatal TextDecoder … (its first pattern deleted a line and broke the syntax, a kill that proved nothing; re-anchored to change the bound) |
| UTF-8 surrogates accepted | `validUtf8` agrees … (**lived** once the metrics test that caught it was gone, D116: the random strings hold no surrogate; the test now tries every first byte with every second) |
| JSON tokens off by one (a body of exactly the limit refused) | JSON bodies: more than maxJsonTokens … is 413 before parsing, as many is accepted |
| JSON structure inside strings counted | the same |
| series labels past maxDecodedBytes accepted (metrics) | metrics: a resource copied into more series bytes than maxDecodedBytes is refused whole (413), nothing stored |
| span entries not charged to maxDecodedBytes | spans: a resource copied into more entries than maxDecodedBytes allows is refused whole (413) … |
| log rows not charged to maxDecodedBytes | takes exactly maxDecodedBytes, and refuses a byte less (spans, logs) |
| off by one: a request of exactly maxDecodedBytes refused | the same |
| span entries found again by scope alone (resource ignored) | routes by sender: a resource takes one slot … |
| a span row read from the wrong place (parent from span_id) | stores every span exactly, in protobuf, JSON and gzip … |
| a log row read from the wrong place (observed from ts) | Loki push: protobuf with snappy and JSON (also gzip) store exactly the entries |
| JSON tokens counted after parsing (same answer, the body built first) | **survives the suite** (the status is the same by construction); killed by `node bench/memory.mjs --node --check "traces json"`: the JSON hostile bodies peak at 89.4 MiB in Node with it, 0.2 MiB without |

The 31 others all killed: the four re-anchored ones (histograms silently dropped: "accepts a body
produced by protobufjs"; a refused resource counted once: "refuses each invalid span on its own and
counts it in partial_success"; span attributes after the third dropped: "stores every span
exactly"; resource and scope attributes dropped from log metadata: "maps OTLP resources, scopes and
records …"), the other 16 `otel:` mutants and the other 11 metrics ones, each by the test that killed it
before.


**The metrics part, for `main`** (where `/v1/metrics` is live). It is self-contained:
`src/meter.ts` (new), `src/pb.ts` (`validUtf8`, `checkUtf8` appended), `src/otlp.ts` (the decoder:
two passes per level, meters, the point's `Map`, JSON tokens), `src/batch.ts` (the `Collector`:
the series table's limit, its growth capped, `decoded`), `src/limits.ts` (`maxDecodedBytes`,
`maxJsonTokens`, `maxDecompressedBytes` 8 MiB), and in `src/index.ts` only the `EMPTY` constant and
the two lines that let the body go in `remoteWrite` and `otlpMetrics`; tests `test/wire.ts` and
`test/decode-metrics.test.ts`. Applied to `origin/main` as exported on 2026-11-19 (8 files, one
patch, no conflicts): `npx tsc --noEmit` clean, `npx vitest run --maxWorkers=2` **84 passed**
(main's 71 and these 13), and `bench/differential.mjs origin/main` above shows the decoded batches
equal `main`'s. Its contract text is `contracts/BATCH.md`, "Decode limits" (the metrics bullets).

### Histograms and summaries (D108, 2026-12-24; the bounds and the repairs of its review 2026-12-31)

```
npx tsc --noEmit && npx vitest run --maxWorkers=2 --fsModuleCachePath <a fresh directory>
node scripts/prometheus-otlp.mjs http://127.0.0.1:9090 --seeds 1000        # random requests, a Prometheus server beside it
go run scripts/canonical-numbers.go > test/canonical-numbers.json           # how Go writes 469 numbers
node bench/differential.mjs origin/main --gauges-and-sums --seeds 1         # everything else is as it was
node bench/memory.mjs --check
node scripts/mutants.mjs 'points (D108)' && node scripts/mutants.mjs 'cost (D108)'   # on a copy outside the checkout
```

**Last run, here, 2026-12-31: 297 passed, 0 failed in 24 files; `tsc --noEmit` clean.** What is about D108:

- `test/histograms.test.ts`: the rules one by one, the last ones through the Worker with real shards.
- `test/histograms-model.test.ts` against `test/histogram-model.ts`, a second implementation of the mapping that shares
  no code with `src/`. Random requests, each as protobuf with packed and with unpacked numbers and as JSON, give
  exactly the model's rows and its count of refusals; cut into batches of any size, no batch ends inside
  a point. Requests with little room beside their gauges are never a 413 and hold the points the model says. Requests
  with random series refused lose exactly the points that need them.
- `test/request-cost.test.ts`: what one request may cost. How many batches are in memory, that a request of up to six
  makes each once, that the points of a series are in as few batches as can be, both byte limits at their edge for every
  signal, which points have their labels read, how the series table grows, series that share a hash, and that the place of a
  series is another in each request.
- `test/limit.test.ts`: the active-series limit. Random requests over one to three shards, against stand-in shards that only
  meter series: every request is answered with exact counts, each point is stored whole or not at all, one whose series
  are all active always is, and no batch that was stored is sent twice.
- `test/fixtures.json` has two histograms, a summary and an exponential histogram written by protobufjs.

**Against Prometheus** (`scripts/prometheus-otlp.mjs`, 2026-12-24, before the repairs; 6,000 random requests, 117,202 points, 630,692 samples, 415,937 of them
with a scope's labels): what Prometheus 3.17.0 stored and what these decoders make of the same bytes are equal sample by
sample. So are 1,000 requests with a build of Prometheus' main branch that writes canonical `le`. Both ran with
`promote_scope_metadata: true`; the labels it also puts on gauges are left out of the comparison. The program leaves out what the two answer
differently on purpose (malformed points, exponential histograms, delta, the sum of a stale point, a point's attribute with
the name of a scope's label); `spikes/s31-otlp-histograms/README.md` has those one by one, and the same comparison with real
SDKs, the Collector and Grafana. Again on 2026-12-31 with the repairs, here: 1,000 requests, 17,707 points, 93,740 samples, none different from
3.17.0 or from the build of the main branch, and none from 3.17.0 after the second review's repairs.

**What did not change.** `bench/differential.mjs origin/main --gauges-and-sums --seeds 1` (here, 2026-12-31) compares what each series
and stream is stored as, the counts and the answer, for metrics without histograms, traces, logs, Loki push and Remote Write.
Of 10,248 requests 9,991 are the same and 219 differ in the text of a reason only: a point without a value, or outside the accept window,
is named for that now, whatever is wrong with its labels. 38 differ, all of them damaged protobuf
bodies: the scope of a metric is read now, so 21 that were stored are 400, and 17 are 400 with another text. A gauge or sum without a
name is refused now. In 110 requests the rows of a batch are in another order, because the points of a series are put together.

**Decode time of ordinary bodies** (Node 22, here, 2026-12-31, medians of 40, `main` (2378991a) and this branch by turns, milliseconds):

| Body | Decoding, before and now | Batches, before and now |
|---|---|---|
| OTLP metrics, protobuf, 8,200 points | 27.8, 29.0 | 2.3, 2.6 |
| OTLP metrics, JSON | 36.7, 39.0 | 2.4, 2.8 |
| OTLP traces, protobuf, 8,200 spans | 43.8, 42.7 | 7.7, 6.9 |
| OTLP traces, JSON | 85.0, 89.3 | 7.9, 7.0 |
| OTLP logs, protobuf, 8,200 records | 40.6, 30.2 | 5.6, 4.9 |
| OTLP logs, JSON | 58.9, 55.2 | 5.0, 4.3 |
| Loki push, snappy and JSON, 8,200 entries | 11.4, 11.2 and 13.0, 13.3 | 3.8, 3.5 and 3.9, 3.5 |
| OTLP histograms, protobuf, 1,000 and 8,200 points | 0.2, 29.3 and 1.3, 118.5 | none before; 5.8 and 17.9 |

Histograms were counted and not stored before. `main` was without the change to the metadata of logs. On the loaded machine a difference under a fifth says little. Before `main` was merged, a body of 15,200 points and
one of Remote Write with 16,000 samples took 46.1 and 46.2, and 18.8 and 18.9.

**Memory.** `bench/memory.mjs --check`, here, 2026-12-31: every case within its heap budget. 8,200 default histogram points peak at 8.9 MiB of V8 heap
in workerd (the harness keeps all batches, where the Worker holds at most six). On Cloudflare, with the six-batch rule, ten default Collector batches at
once left the isolates of the request path at 71 MiB or less (`spikes/s31-otlp-histograms/README.md`, "The second stage").

**What a name costs** (Node 22, here, 2026-12-31). 50,000 data messages of one metric with a name of 8,000 characters take 0.02 s if no point
in them can be stored, and 0.20 s, to the limit (2027-01-01), if each needs the name again.

**What finding a series costs** (Node 22, here): a request of 100,000 ordinary series takes 0.19 to 0.20 s, 0.21 s before. One whose series
all share a hash is a 413 after 0.02 to 0.03 s.

**Mutants** (`scripts/mutants.mjs`, here, 2026-12-31, on a copy outside the checkout whose unmutated tests had passed first, no module
cache): **105 of 105 killed.** "The model" is `test/histograms-model.test.ts`. The third column is the first test that failed.
Three more survived and are gone with what they were about: two lines that forgot the name of a metric between scopes, though each scope names its
metrics anew, and the order in which replaced labels get their own values back, of which none is replaced twice any more.

| | Mutant | Caught by |
|---|---|---|
| H1 | bucket counts not cumulative | the model: its rows, exactly |
| H2 | no carry between the halves of a cumulative count | the model: its rows, exactly |
| H3 | counts rounded to doubles before they are added | the model: its rows, exactly |
| H4 | +Inf is the sum of the buckets, not the count | the model: its rows, exactly |
| H5 | a sum of 0 stored for a histogram without one | the model: its rows, exactly |
| H6 | a summary without a sum gets no _sum | without quantiles only the sum and the count; a summary always has a sum |
| H7 | a last bound of +Inf stored as a second +Inf bucket | the model: its rows, exactly |
| H8 | le as JavaScript writes the number | the model: its rows, exactly |
| H9 | le has no exponent below 1e21 | the model: its rows, exactly |
| H9b | le has an exponent of one digit | the model: its rows, exactly |
| H10 | the sum of the point before is kept | the model: its rows, exactly |
| H11 | a quantile without a value gets the one of the point before | the model: its rows, exactly |
| H12 | unpacked bucket counts not read | the model: its rows, exactly |
| H13 | 64-bit counts of JSON read as doubles | adds counts as 64-bit integers, and rounds only the result to a double |
| H14 | the unit 1 written as _ratio on a histogram | names: the unit is added as for a gauge, but the unit 1 gives no _ratio |
| H15 | a sender's own le on the bucket series as well | the model: its rows, exactly |
| H16 | a sender's own le lost from the sum and the count | the model: its rows, exactly |
| H17 | a resource's own le lost after a refused point | fill what the gauges leave of the request limits, a point at a time, and are never a 413 |
| S1 | a stale point leaves its _sum alone | the model: its rows, exactly |
| S2 | a stale point needs its counts | ends every series the metric may have, the sum included, without needing counts |
| S3 | NO_RECORDED_VALUE ignored on a histogram or summary | ends every series the metric may have, the sum included, without needing counts |
| R1 | bounds out of order accepted | the model: its rows, exactly |
| R2 | a bound given twice accepted | a point that is not a histogram or a summary is refused, not repaired |
| R3 | a first bound of NaN accepted | a point that is not a histogram or a summary is refused, not repaired |
| R4 | counts that do not match the bounds accepted | a point that is not a histogram or a summary is refused, not repaired |
| R5 | bounds without any counts accepted | a point that is not a histogram or a summary is refused, not repaired |
| R6 | one quantile twice accepted | a point that is not a histogram or a summary is refused, not repaired |
| R7 | a histogram outside the accept window stored | a JSON field of the wrong type is named |
| R8 | the first metric refused for a reason not named | partial_success counts data points, not series, and names the first metric of each reason |
| R9 | more buckets held than a batch can have | a point of more rows than one batch holds is refused, however many buckets the sender claims |
| W1 | no check for room: a histogram over the limits is a 413 | fill what the gauges leave of the request limits, a point at a time, and are never a 413 |
| W2 | a sender's own le not in the room asked for | fill what the gauges leave of the request limits, a point at a time, and are never a 413 |
| W3 | a point of more than one batch accepted | fill what the gauges leave of the request limits, a point at a time, and are never a 413 |
| W4 | histograms decoded before gauges | the model: its rows, exactly |
| W5 | the rows of a point not marked as one | the model: its rows, exactly |
| W6 | at the series limit only the refused series' rows left out | at the active-series limit lose the points of the refused series, whole, and nothing else moves |
| W7 | partial_success counts samples, not points, at the series limit | at the active-series limit a point is left out whole, the rows of its active series too |
| W8 | a batch is sent once at the series limit | R2: a metrics request at the active-series limit (its batches sent again, then 400): no grant is left, and another tenant is not refused for load |
| W9 | a batch sent again until it is given up | R5: the edge gives up at the active-series limit when other senders keep taking the room: 503, which says that nothing was stored only if that is so |
| W10 | the limit is not lowered when others take the room | leaves no room from the third time on, when others take what there was |
| W11 | a batch refused for the series limit is dropped whole | Remote Write: 400 (not retried) naming the limit when new series do not fit; existing series are written, also at the limit (review R-4) |
| W12 | only the last refusal is reported | a request of many batches at the limit is answered at once: every point is stored whole or counted |
| W13 | what the attempt before a newer map was refused is reported | reports only what the attempt that counts was refused, when the shard map is a newer one |
| W14 | the count of the last shard reported, not of the fullest | names the count of the fullest shard, whichever answered last |
| C1 | the scope not on the series of a histogram (protobuf) | the model: its rows, exactly |
| C2 | the scope on gauges and sums as well | the model: its rows, exactly |
| C3 | a gauge or sum of two metrics in one series: the sender is not told | two scopes that send the same gauge or sum: both are stored, as they were before viz looked at scopes, and the sender is told |
| C4 | a histogram of another metric written over the first | of a label that a point, its scope and its resource all give, the point's is stored, then the scope's; the next one has its own again |
| C5 | only a histogram's first series looked up | a histogram or summary whose series another metric of the request has sent is refused whole: two would be mixed in one |
| C6 | only a histogram's first series taken | a histogram or summary whose series another metric of the request has sent is refused whole: two would be mixed in one |
| C7 | a series goes to each metric that is noted | two scopes that send the same gauge or sum: both are stored, as they were before viz looked at scopes, and the sender is told |
| C8 | a scope known by its name alone | two scopes that send the same gauge or sum: both are stored, as they were before viz looked at scopes, and the sender is told |
| C9 | a scope's attributes do not make it another | two scopes that send the same gauge or sum: both are stored, as they were before viz looked at scopes, and the sender is told |
| C10 | the order of its attributes makes a scope another | two scopes that send the same gauge or sum: both are stored, as they were before viz looked at scopes, and the sender is told |
| C11 | the fields of a scope run together | two scopes that send the same gauge or sum: both are stored, as they were before viz looked at scopes, and the sender is told |
| C12 | an attribute called name in the place of the scope's name | the model: its rows, exactly |
| C13 | the same, only of a scope without a name | the model: its rows, exactly |
| C14 | a field the scope does not have hides the resource's label | of a label that a point, its scope and its resource all give, the point's is stored, then the scope's; the next one has its own again |
| C15 | the resource's label wins over the scope's | of a label that a point, its scope and its resource all give, the point's is stored, then the scope's; the next one has its own again |
| C16 | the resource's label stays replaced under the next scope | of a label that a point, its scope and its resource all give, the point's is stored, then the scope's; the next one has its own again |
| C17 | the labels of the last scope looked for under the next | the model: its rows, exactly |
| C19 | a scope with too many attributes accepted | is read wherever its fields stand in the message, and counted with its resource against the decode limit |
| C20 | a scope counted without its resource (protobuf) | is read wherever its fields stand in the message, and counted with its resource against the decode limit |
| C21 | a scope counted without its resource (JSON) | is read wherever its fields stand in the message, and counted with its resource against the decode limit |
| C22 | the scope's fields read only where they stand before the metrics | the model: its rows, exactly |
| N1 | the marks of a point's rows lost when the arrays grow | the model: its rows, exactly |
| N2 | the metrics of the first series forgotten when the array grows | two scopes that send the same gauge or sum: both are stored, as they were before viz looked at scopes, and the sender is told |
| N19 | the stale flag seen only when it is the only one | ends every series the metric may have, the sum included, without needing counts |
| N21 | counts past 2^64 do not wrap | adds counts as 64-bit integers, and rounds only the result to a double |
| U4 | a JSON field of the wrong type is not reported | a JSON field of the wrong type is named |
| U5 | a JSON scope that cannot be read refuses the request | a JSON field of the wrong type is named |
| U6 | the flags of a JSON point that are not a number ignored | the flags of a JSON point may be a decimal string |
| J1 | attributes of a histogram joined as they arrive | the model: its rows, exactly |
| J2 | attributes of a scope joined as they arrive | are joined in the order of their names on a histogram, a summary and their scope and resource, whatever order they come in |
| J3 | attributes of a gauge's resource joined in the order of their names | are joined as they come on a gauge or sum, as those that are stored have been |
| G1 | a point's labels taken from a buffer they are no longer in | stores a data point of exactly 65,536 values, and refuses one more |
| K1 | all batches of a request in memory | whatever it was decoded into: 12 shards of 4 batches |
| K2 | every shard at once | whatever it was decoded into: 12 shards of 4 batches |
| K3 | a batch stays in memory after it is sent | whatever it was decoded into: 12 shards of 4 batches |
| K4 | a batch made for its fingerprint stays in memory | whatever it was decoded into: 12 shards of 4 batches |
| K5 | the batches of a small request made twice | one of no more than six batches makes each of them once |
| K6 | the bytes of a request's batches not limited | metrics: exactly as many are taken, one byte less is a 413 |
| K7 | those of spans not counted | every signal: 413 that says what to do, and nothing is stored |
| K8 | those of logs not counted | every signal: 413 that says what to do, and nothing is stored |
| K9 | the points of a series where they arrived | puts the points of one series together, so that its labels are in as few batches as can be |
| K10 | the labels of a point outside the accept window read | two scopes that send the same gauge or sum: both are stored, as they were before viz looked at scopes, and the sender is told |
| K11 | the labels of the point before read again | once for points that follow one another in a series, and for each that does not |
| K12 | a point with another attribute value taken for the one before | histograms take what the gauges and sums leave of a request, wherever they stand in it, and are never the reason for a 413 |
| K13 | a point of another metric taken for the one before | every signal: 413 that says what to do, and nothing is stored |
| K14 | label bytes of gauges not limited | gauges and sums past it: 413 that says what to do, nothing stored |
| K15 | label bytes of histograms not limited between points | histograms past it are refused one by one, also in the middle of one, and the gauges are stored |
| K16 | label bytes of a histogram not limited between its series | histograms past it are refused one by one, also in the middle of one, and the gauges are stored |
| K17 | labels without a value not counted | counts labels without a value, which are looked at and dropped |
| K18 | what is compared in vain not limited | compares series that share a hash up to a limit, then the request is a 413 |
| K19 | the same places in the series table for every request | chooses the place of a series anew for each request |
| K20 | the series table grows by an entry at the limit | grows by doubling, also at the limit, and is copied for no point of a series it has |
| K21 | the room of the series table not given back | grows by doubling, also at the limit, and is copied for no point of a series it has |
| K22 | a metric's name not counted | once for points that follow one another in a series, and for each that does not |
| K23 | a metric's name written for each of its data messages | once for points that follow one another in a series, and for each that does not |
| K24 | a metric named before a point of it is stored | not for a point that has no value or no time to be stored at |
| K25 | the name of a metric left where the last scope had it | the name of a metric is behind the labels of its own scope and resource |
| K26 | the comparisons that put labels in order not counted | counts what it takes to put labels in order |

**The mutants of earlier changes.** The code of 19 of them moved, so their patterns were rewritten and they ran again, here, against the
test files of the request path: 19 of 19 killed. Three of them (a label set larger than a batch, no re-split after `too_large`, an overload refusal not remembered) by files that
the first selection left out, so they ran against the whole suite. The 16 mutants of `stack/scripts/mutants.mjs limit`: 16 of 16 killed, here.
The others were not run again since the run of 2026-12-24, on GitHub runners, in which 124 of 127 were killed. The three that
survived there: "2xx on shard error" and "a shard status edge does not know counts as stored" each remove one of two checks, and "JSON tokens
counted after parsing" gives the same answers; `bench/memory.mjs --node --check "traces json"` catches it.
`node scripts/mutants.mjs --check`: all 325 patterns apply.

### The series of a point is found again by its own attributes (D108, 2027-01-01)

`src/seen.ts` and `test/request-cost.test.ts`; the model in `test/histograms-model.test.ts` takes its JSON and its unpacked
protobuf requests with the look from the first point on (`Collector.seenFrom = 0`) and its packed ones without.

**Decode time of ordinary bodies** (here, 2027-01-01, `main` (83190574) and this branch by turns, milliseconds; the lower quartile of 40 in Node 22, the
median of 20 requests in workerd):

| Body | Node, before and now | workerd, before and now |
|---|---|---|
| OTLP metrics, protobuf, 8,200 points | 28.4, 31.1 | 32.1, 36.2 |
| OTLP metrics, JSON | 35.2, 38.6 | |
| OTLP histograms, protobuf, 1,000 points | 28.0, 16.9 | 26.4, 21.0 |
| OTLP histograms, JSON, 1,000 points | 31.1, 19.9 | |
| OTLP histograms, protobuf, 8,200 points | 107.6, 85.1 | 97.0, 81.6 |
| OTLP histograms, JSON, 8,200 points | 137.2, 111.2 | |

So histograms take a fifth to two fifths less time, and gauges and sums about a tenth more. Slower too are points that are all new and have large labels of their
own, which are hashed once more: 1,000 gauges with one value of 7,900 characters take 51 ms and took 36 (measured here, in the review).

**On Cloudflare** (measured there 2027-01-01, on a stage with this change, five requests a kind, each in a minute of its own): bodies of 3.2 to 4.0 MB that are refused at the
label limit (413) cost the ingest Worker 0.2 to 0.6 s of CPU (medians 0.21 to 0.50 s). Before the change the three worst kinds cost 3.3 to 3.7, 1.3 to 2.0 and 7.6 to 8.2 s. Part of that was the hash:
numbers over 2^30 are heap objects in workerd's code that is not optimised yet, and no number in it needs more than 30 bits now.

**Label bytes read**, MiB, before and now, with the resource of a Java service in Kubernetes (18 attributes, measured here): 8,192 gauge points in 8 exports of
1,024 series 6.7, 4.8; 30,000 in 5 exports 24.6, 8.9; 8,192 histograms of their own series 25.6, 14.8; 512 histograms in 16 exports 139.5, 12.0; with 30 attributes more,
8,192 histograms of their own series 44.2, 29.6. The last is the most that a request of this kind was seen to read.

**Nothing else changed.** `bench/differential.mjs origin/main --seeds 1,2`, and again with `--seen`: 10,476 requests each, all identical, the reasons of refusals too.
Prometheus 3.17.0 stored the same for 1,000 random requests, looked for from the first point on.

**Mutants** (here, on a copy outside the checkout, no module cache): 64 of 64 killed: the 32 below (R2, R7 and R8 are the review's, `design/reviews/d108-histograms-3.md`), K1 to K26
of D108, four of its others and the two of the series hash whose code moved. Two more survived and are gone with what they were about: a check before a write that does nothing, and a
place that was noted again for each bucket though the first stays right.

| | Mutant | Caught by |
|---|---|---|
| F1 | the bytes of a part not compared | parts are told apart by all their bytes and by what they stand under |
| F2 | what a part stands under not compared | parts are told apart by all their bytes and by what they stand under |
| F3 | the length of a part not compared | parts are told apart by all their bytes and by what they stand under |
| F4 | no limit on what is remembered | there is room for 4 MiB of them, and what does not fit, or what is under it, is not found |
| F5 | a part under one that has no room taken for one under the root | there is room for 4 MiB of them, and what does not fit, or what is under it, is not found |
| F6 | a node counts for nothing | there is room for 4 MiB of them, and what does not fit, or what is under it, is not found |
| F7 | the bytes lost when their array grows | a resource is read once for each series, in every export that has it |
| F8 | the nodes lost when their array grows | parts are told apart by all their bytes and by what they stand under |
| F9 | no mark between a name and its value | once for points that follow one another in a series, and for each that does not |
| F10 | a label in the place of another without its name | not under another resource, scope, metric or type, nor with other attributes, bounds or rows |
| F11 | a histogram without its bounds | are stored exactly as the model says, the same from protobuf and JSON, in batches of whole points |
| F12 | a histogram without whether it has a sum | the buckets of a histogram read only what stands behind `le`, and all of it where the request had them |
| F13 | the resource before | not under another resource, scope, metric or type, nor with other attributes, bounds or rows |
| F14 | the scope before | not under another resource, scope, metric or type, nor with other attributes, bounds or rows |
| F15 | the metric before | are stored exactly as the model says, the same from protobuf and JSON, in batches of whole points |
| F16 | a point that is refused read each time | also why it has none |
| F17 | points looked for from the first | once for points that follow one another in a series, and for each that does not |
| F18 | points never looked for | a resource is read once for each series, in every export that has it |
| F19 | a histogram that is found takes no room | a point that is found still needs room for all its rows |
| F20 | the size of a histogram that is found forgotten | a point that is found still needs room for all its rows |
| F21 | the series of a histogram that is found one off | a resource is read once for each series, in every export that has it |
| L1 | the start of a like series not hashed | are stored exactly as the model says, the same from protobuf and JSON, in batches of whole points |
| L2 | a like series without its place | the buckets of a histogram read only what stands behind `le`, and all of it where the request had them |
| L3 | a like series that the request had not counted whole | the buckets of a histogram read only what stands behind `le`, and all of it where the request had them |
| L4 | the labels behind the value of a like series not counted | a resource is read once for each series, in every export that has it |
| L5 | the start of a like series a byte too long | are stored exactly as the model says, the same from protobuf and JSON, in batches of whole points |
| L6 | a like series as long as the one before | are stored exactly as the model says, the same from protobuf and JSON, in batches of whole points |
| L7 | the sum taken for a like series | are stored exactly as the model says, the same from protobuf and JSON, in batches of whole points |
| L8 | no series like the one before | the buckets of a histogram read only what stands behind `le`, and all of it where the request had them |
| R2 | a histogram that is refused remembered like one that is stored | not for a histogram that is refused, which has no series |
| R7 | what stands before `le` lost when the table grows after the first bucket | the buckets keep what stands before `le` when the table grows after the first |
| R8 | another reason for a refused point that is found | also why it has none |

### Names and values up to their limits (2026-12-31)

`test/names.test.ts` looks at what is built and held: the size of the metrics mapper's scratch buffer,
the strings put into maps, the characters `JSON.stringify` writes, the calls of `TextDecoder`, for
metrics, logs, Loki pushes and traces. `test/text.test.ts` compares the bounded JSON writer with
`JSON.stringify` on 3,000 random values, each at five limits.

The same requests before and after (`node bench/differential.mjs origin/main --seeds 1,2`, before =
83e88423, measured here): 8,072 requests of every signal in protobuf and JSON, 7,000 of them random
with names and values around the limits or with damaged bytes. 8,058 have identical answers and batches,
14 are the same but for the reason of a refusal, none is different. Most of the random rows are refused;
257,015 Remote Write samples and 3,729 other rows of them are stored. No limit changes.
Where a point or a record breaks two rules at once and one of them is the number of its labels
or metadata entries, the reason given can be the number, because the rest is no longer read
(`contracts/BATCH.md`, "Decode limits"); a resource
with more label bytes than a batch holds is refused as "label set too large to fit one batch", also
where the points replace so many of its labels that the rest would fit (D140).

Ordinary bodies take as long as before. Decoding 8,200 rows, both versions by turns in one process,
median of 40, milliseconds (measured here, 2026-12-31, on a machine shared with other work):

| Body | Before | After |
|---|---|---|
| OTLP metrics, protobuf | 25.4 | 26.7 |
| OTLP metrics, JSON | 32.4 | 32.8 |
| OTLP traces, protobuf | 43.3 | 42.8 |
| OTLP traces, JSON | 78.0 | 78.4 |
| OTLP logs, protobuf | 32.7 | 32.6 |
| OTLP logs, JSON | 56.5 | 56.6 |
| Loki push, protobuf | 12.4 | 12.0 |
| Loki push, JSON | 13.5 | 13.2 |

Not measured: the memory of an isolate on Cloudflare. How V8 keeps a string inside is not looked at,
only its length.

Mutants (`node scripts/mutants.mjs "text: " -- test/names.test.ts test/text.test.ts test/logs.test.ts
test/decode.test.ts test/otlp.test.ts`): 45 of 45 caught, the last eleven with `test/names.test.ts` alone;
seven of the eleven are mutants of the independent review that the tests of its day let pass. All 45 again, here, 2027-01-01, with the code
of D108: 44 caught, the last (a name kept for one of another kind) after its test was widened. The first
test that failed for each:

| Test | Mutants it catches |
|---|---|
| attributes that become one label are written once, joined | a joined label written at every attribute; a value replacing a resource's not restored; a joined label counted twice |
| a point stops at one label more than a series may have | a point's attributes read to the end |
| a name and a value are written up to one character over their limits | a label's value written whole; a value over a resource's written whole; cut at the limit, not one over |
| keys are remembered from one request to the next only when they are short | a long key remembered; a run of other characters over the end of a piece kept twice |
| names are built up to their limit | metric label names built whole; log label and metadata names built whole |
| values at their limits are stored, one over is refused | a metric name built up to the limit of a value, without room for what it loses |
| a resource stops at a batch's size, and its points are refused | a resource read to its end; a resource's joined values counted each time; a resource stops at half a batch |
| a value inside a list is written as JSON up to the limit | a nested value's JSON written whole (metrics); JSON of a long string without its limit |
| is what JSON.stringify writes, or longer than the limit where that is | a piece ends inside a surrogate pair |
| base64 joins its pieces without padding between them | base64 in pieces that are not whole groups |
| metadata from a list of many keys is named up to the limit of a name, and of their number | a metadata name carried whole into every leaf; metadata past the most a record may have collected; metadata collected up to the most a record may have |
| values joined under one metadata name stop at the limit | a metadata value joined without its limit |
| a line, a metadata value and a stream label made of a list stop at their limits | a metadata value's JSON written whole; a log line's JSON written whole; a stream label's JSON written whole; a routing value's JSON written whole |
| a label string is read to its end, its value kept up to the limit | a value of a label string, or a run of it without escapes, kept whole |
| an error names a long label by its start | an error carries a label's whole name |
| attributes of a span, an event, a link and a scope made of a list stop at their limits | an attribute's typed JSON written whole; a listed attribute's typed JSON written whole |
| UTF-8 is checked without making a string of each name and value | UTF-8 checked by decoding |
| a point of as many labels as a series may have is read to its end | a point stops before the labels a series may have; a label without a value counted |
| at most 4,096 short keys are remembered, and each is still named by itself | remembered keys without a most |
| a metric after one of the same name has its own unit and kind | a metric's name kept for one of another unit, of another kind, of another name |
| bytes become base64, whole up to the limit of a value | bytes cut before the limit of a value |
| the attributes of an event, a link and a scope are stored whole, over the limit of one value together | an event's, a link's, a scope's attributes built up to the limit of one value |
| a unit loses its annotations in one pass | a unit's annotations searched from every opening brace |
| a metadata value is measured in bytes | a string of three bytes a character measured by its characters |

### Metadata of a resource and a scope, once (2026-12-31)

`test/levels.test.ts` compares what is stored with a plain model of the mapping (three lists, the more
specific wins, the limits looked at for the whole record) for 400 random resources in protobuf and
JSON: 823 records stored and 1,651 refused; 44 of the stored replace a value of their resource or
scope that would have refused them. It counts what is written into buffers, copied and put into maps, for
records that are stored and for records that are refused for each reason.

The same requests before and after (`node bench/differential.mjs origin/main --seeds 1,2`, measured
here): every batch is the same, byte for byte, and no other record is stored or refused. Of a record that
breaks two rules, another one can be named than before (`contracts/BATCH.md`, "Decode limits").

Decoding and building batches, both versions by turns in one process, median of 41 (the realistic
bodies of `bench/bodies.mjs`) or of 15, milliseconds (measured here, 2026-12-31, Node 22, on a machine
shared with other work):

| Body | Before | After |
|---|---|---|
| OTLP logs, protobuf, 8,200 records | 37.3 | 31.3 |
| OTLP logs, JSON, 8,200 records | 56.8 | 51.3 |
| Loki push, JSON, 8,200 entries | 16.1 | 15.9 |
| 20,000 records with 2 entries of their own under a resource with 8 | 95.5 | 49.3 |
| 20,000 records with 2 entries of their own under a resource with 20 | 157.5 | 59.8 |
| 1,400 records with 1 entry of their own under a resource with 100 | 73.3 | 20.7 |

Mutants (`node scripts/mutants.mjs "levels: " -- test/levels.test.ts`): 19 of 20 caught, here, 2027-01-01. The first run left three
alive, all about a value that is replaced (counted beside the new one, or still refusing the record);
the test for that was added then. The first test that failed for each:

| Test | Mutants it catches |
|---|---|
| is what the three lists make together, for 400 random resources | a scope does not see its resource; a scope's value counted beside the one it replaces; a scope's value does not make up for the resource's; a value over the limit is not remembered; a record under a value over the limit is stored; a record's value does not make up for the one above; a record's value counted beside the one it replaces; a name given twice counted twice; values counted as characters; values that count as characters refused for what they could be; a replaced value is written too; a name in the wrong place; an entry's place off by the ones before it; a name that breaks the rule is kept; a scope's attributes in the order they came |
| may have 128 entries and 64 KiB together, counted in bytes | one entry more than allowed; one byte less than allowed |
| is written once for all records, and copied into each | written again for every record |
| costs a scope only what it brings itself | a scope without attributes writes the resource's again |

Not caught: a metric without points is refused. A refusal of no points counts nothing and a name is made only for a
point that is stored, so the check that it takes away saves a little work and changes no answer.

### Decode throughput

`npm run bench`, Node 22 on a shared and noisy development machine; medians of 15 runs,
ranges over four invocations. This is V8 but not the Workers runtime or its CPU.

| Workload | Size | CPU | Per decompressed MB |
|---|---|---|---|
| Remote Write, 2,000 series × 1 sample, 11 labels (a default Prometheus send) | 625 KB, 97 KB snappy | 8–15 ms total: snappy 1.3–2.0, decode and series ids 4.5–6.4, batches 0.4–1.0, SHA-256 0.4 | 13–24 ms |
| Remote Write, 50,000 series × 1 sample | 15.7 MB, 2.4 MB snappy | 270–415 ms total | 18–28 ms |
| OTLP protobuf, 50,000 points, one resource | 7.7 MB | 227–327 ms decode and mapping | 30–45 ms |
| OTLP JSON, same points | 16.3 MB | 270–320 ms parse, decode and mapping | 17–21 ms |
| OTLP protobuf, 1,000 histogram points of 14 bounds, 17,000 rows (D108) | 420 KB | 33–41 ms decode and mapping, 5 ms batches, 4 ms SHA-256 | 103–127 ms |
| OTLP JSON, same points | 591 KB | 37–38 ms parse, decode and mapping | 65–67 ms |
| OTLP protobuf, 8,200 such points, of which 3,001 fit one request | 3.4 MB | 123 ms decode and mapping, 19–22 ms batches, 14–17 ms SHA-256 | 48–50 ms |
| OTLP JSON, same points | 4.8 MB | 156 ms parse, decode and mapping | 34 ms |

The histogram rows are from 2026-12-24, two runs. On that day the older rows were measured with the code before D108
(c98a86f) and with this one, by turns, two runs each: OTLP protobuf 209 and 238 ms before, 193 and 201 now; OTLP JSON
267 and 328 before, 232 and 286 now; 50,000 series by Remote Write 268 and 380 before, 266 and 274 now. So gauges and
sums are decoded no slower than before; the machine was loaded (a load average of 9 to 12 on 4 cores), and differences
under a fifth say nothing. A body of histograms is dearer per megabyte because it is small for what it stores: about 25
bytes for each row, against 154 for each point of the 50,000 above.

So roughly 4–7 µs of CPU per sample, or roughly 100–150 ms per megabyte of snappy on the wire.
Most of it is the series id: FNV-1a is one multiply per byte in a serial chain, about
3.6 ms per MiB of label bytes here.

### Traces and logs (2026-11-19)

```
npx vitest run --maxWorkers=2      # 90 tests in 11 files (19 new in test/traces.test.ts and test/logs.test.ts)
npx tsc --noEmit                   # clean
node scripts/mutants.mjs otel:     # on a copy outside the git checkout
node bench/otel.mjs                # decode CPU per request
node scripts/otel-corpus.mjs OUT 1 2   # then engine/storage/readback and tools/otel_independent_check.py
```

**Last run: 90 passed, 0 failed; `tsc --noEmit` clean.** The 71 metrics and entrypoint tests are
unchanged and pass. New, all through the Worker against the real Shard, with requests written by
test-side protobuf and JSON writers and batches read back by a test-side signal 2/3 decoder
that share no code with `src/` (`test/otelhelpers.ts`), compared with an oracle of the
contracts' mapping written separately:

- **Round trips (properties):** 40 random OTLP traces requests (1–3 resources, 1–2 scopes, 1–8
  spans each; attributes of every AnyValue kind with Unicode, astral characters, U+FFFF, NUL and
  control characters, empty strings, NaN, ±Inf, −0, nested arrays and key-value lists, bytes;
  events, links, clamped ends) and 36 OTLP logs requests, protobuf, JSON and gzip; 12 Loki
  pushes (protobuf with snappy, JSON, gzip). Every stored row equals the input under the
  contract's rules.
- **Refusals:** 15 kinds of invalid span and 11 kinds of invalid log record, each refused on its
  own with the rest stored, counted exactly in `partial_success` (protobuf and JSON bodies
  decoded and checked), a refused resource counting each of its spans; Loki: 7 refused of 9
  entries answered 400 with every reason and "2 written", unparseable labels, repeated label and
  metadata names; 413 above `maxSpans`; 400 with a `Status` for bodies that do not decode; 415.
- **Tenancy:** a resource attribute, stream label and metadata named `tenant`, `X-Scope-OrgID`,
  other headers and a query string naming another tenant move nothing.
- **Routing:** each resource's spans in the slot `slotFor` gives its `job`/`instance` key, the
  same slot number its metrics take; Loki streams by `job`/`instance`; nothing in the metrics
  pool; batches of at most 1 MiB in arrival order. A JSON request carrying the same spans as an
  earlier protobuf one produced the same batch bytes and was stored once (fingerprint).
- **Mapping:** OTLP labels, flattening, `;` joins, level precedence, `unknown_service`, body to
  line, observed time, column fields; `stream_id` equal to values computed in Python.
- **Flag:** 404 without `INGEST_SIGNALS`, and for the signal it does not name.

**Cross-language:** `scripts/otel-corpus.mjs` encodes random requests with **protobufjs**
(from .proto definitions; field numbers as in opentelemetry-proto and Loki's `pkg/push`, both
Apache-2.0) and snappyjs, runs this code's decoders, and `engine/storage`'s strict decoder
accepted every batch and re-encoded each to the same bytes; flushed, the files read back equal
the generator's expected rows in Rust, PyArrow and DuckDB, and TraceQL and LogQL answer the
same over them as over their in-memory sources (`engine/storage/README.md`, five seeds). That
run found a bug here: a double inside an array or key-value list was read from the wrong bytes
when the body was a Node `Buffer` (`slice` is a view there); fixed by copying.

**Mutants (2026-11-19)**, `node scripts/mutants.mjs otel:` on a copy of `contracts/`, `shard/` and
`edge/` in a scratch directory, each against the whole suite: **19 of 19 killed**; the two older
mutants whose patterns this change moved (`no map refetch on stale_epoch`, `no re-split after
too_large`) were updated and re-run: killed. `--check`: all 69 patterns apply.

| Mutant | Killed by (one of) |
|---|---|
| tenant from the body (OTLP traces: a resource attribute `tenant`) | takes the tenant from the credential only |
| tenant from the body (Loki push: a stream label `tenant`) | takes the tenant from the credential only (X-Scope-OrgID is ignored) |
| tenant from `X-Scope-OrgID` (Loki push) | same |
| partial success counts a refused resource once, not each span | refuses each invalid span on its own and counts it |
| partial success says whether, not how many | the same, and its JSON and logs counterparts |
| partial success omitted | the three partial-success tests |
| Loki push 204 despite refused entries | Loki push: invalid entries … refused with 400 |
| `stream_id` without the separator after each value | stream ids are series ids; Loki round trip; OTLP mapping |
| `stream_id` over values only | same |
| span attributes after the third dropped | stores every span exactly; round-trips random requests |
| resource and scope attributes dropped from log metadata | OTLP mapping; OTLP logs round trip |
| the first of a repeated key kept, not the last | logs and traces round trips |
| end before start stored as is | traces round trips; refusals test (the clamped span) |
| span accept window not applied | refuses each invalid span on its own |
| an attribute with an empty key accepted | same |
| OTLP log stream labels from every resource attribute | OTLP mapping; OTLP logs round trip |
| a record without a timestamp stored at 0 | OTLP mapping; OTLP record refusals |
| spans appended to the metrics pool | every test reading the signal pools |
| routes served without `INGEST_SIGNALS` | the two flag tests |

**Decode CPU per request** (`node bench/otel.mjs`, Node 22, V8 but not workerd or Cloudflare's
CPU; 4 shared cores at load average 7 to 9; median of 15 runs after 3 warm-ups, range in
brackets; decode, validation, mapping, batches and SHA-256, no gzip). Measured after removing
per-item allocations (a profile showed GC 30% and `TextEncoder.encode` 30% before; the same
table measured 2.5 to 4 times slower then):

| Request | Items | Body | CPU per request | Per item |
|---|---|---|---|---|
| OTLP traces, protobuf | 1,000 spans, 10 resources, 9 attributes each | 432 KiB | 18.0 ms (8.6–27.0) | 18 µs |
| OTLP traces, JSON | 1,000 | 892 KiB | 17.4 ms (14.4–45.9) | 17 µs |
| OTLP traces, protobuf | 8,000 | 3,440 KiB | 128 ms (103–225) | 16 µs |
| OTLP traces, JSON | 8,000 | 7,100 KiB | 173 ms (133–361) | 22 µs |
| OTLP logs, protobuf | 1,000 records, 3 attributes, trace ids | 268 KiB | 12.9 ms (6.3–16.6) | 13 µs |
| OTLP logs, JSON | 1,000 | 502 KiB | 15.6 ms (7.2–30.1) | 16 µs |
| OTLP logs, protobuf | 8,000 | 2,142 KiB | 83 ms (54–247) | 10 µs |
| OTLP logs, JSON | 8,000 | 3,995 KiB | 151 ms (71–225) | 19 µs |
| Loki push, protobuf + snappy | 1,000 entries, 10 streams | 47 KiB | 4.9 ms (3.1–20.0) | 5 µs |
| Loki push, JSON | 1,000 | 206 KiB | 2.8 ms (2.4–11.5) | 3 µs |
| Loki push, protobuf + snappy | 8,000 | 373 KiB | 37 ms (29–81) | 5 µs |
| Loki push, JSON | 8,000 | 1,637 KiB | 38 ms (22–90) | 5 µs |

Spans cost three to four times a metric sample (4–7 µs): attributes are canonicalised and
typed, and every request's resource is hashed over its canonical JSON.

## Known risks

- **`unavailable` also covers ingest's own bugs.** An unexpected error in the entrypoint is
  answered `unavailable` (retryable), so a bug that fails every call is retried by the ruler
  within each tick (3 attempts) instead of being reported as `invalid`; the message carries the
  error, and nothing is written. The alternative, a new word, would send every older ruler to
  Remote Write (see above).
- **A refused recorded-sample write is an `exception` in viz-ingest's metrics** (Trial 3 on
  Cloudflare, `deploy/README.md`): the caller received each refusal in 2–4 ms and nothing was
  written, but the callee's invocation ended "canceled … hung". Not understood; not seen in
  workerd here. Successful writes end `ok`.

- **A retry is idempotent only if it produces the same batch bytes.** The same body, map
  and limits always do. A sample that leaves the accept window between the first attempt
  and the retry changes the batch, so the rows that had already been appended are stored
  again. The exposure is a retry that straddles the one-hour boundary.
- **A re-split after `too_large` double-stores.** Batches that had been appended before
  the refusal are stored again under new fingerprints. Readers and flush de-duplicate on
  `(series_id, ts)` (tested end to end in `stack/`), so results are unaffected; the cost is
  storage until the next flush.
- **Re-routing after `stale_epoch` can double-store.** If some slots accepted a request
  under the old map and the new map sends those series elsewhere, the new shard has no
  fingerprint for them. The design closes this with fingerprint handover on a map change,
  which the shard does not do yet.
- **A slot's batches are not atomic.** A request split into several batches for one slot
  can be refused part-way; the committed prefix stays and the full retry skips it by
  fingerprint.
- **Remote Write 400 after a partial write.** When some samples are invalid the valid
  ones are stored and the sender is told 400, which Prometheus does not retry. Its logs
  show the reason, but a sender far behind real time loses everything older than an hour.
- **CPU.** A request at the default limits (8 MiB decompressed) costs up to a few hundred
  ms of CPU by the numbers above (modelled from Node). Nothing has been measured on
  Cloudflare, and nothing has been run under concurrent load.
- **Memory.** Bounded per request ("Memory per request", D71): about 65 MiB (protobuf) or 95 MiB
  (JSON) with every limit reached at once (modelled from measured parts), 1.4 to 18.5 MiB of V8
  heap for realistic requests (measured here and on a GitHub runner, local workerd). Two requests at every limit do not
  fit one 128 MB isolate; nothing was measured on Cloudflare or under concurrent requests.
- **413 drops a sender's batch.** OTLP senders do not retry 413 (training knowledge: the
  Collector treats it as permanent and does not split the batch). A Collector whose batches
  exceed 8 MiB decompressed, or decode into more than 16 MiB, loses them and logs why; limit
  their size (`sending_queue.batch.max_size` of the exporter, or `send_batch_max_size` of the batch
  processor; 8,192 items is 1.3 to 7.1 MiB here). Metrics whose resources carry many attributes come
  closest to the decoded limit, because each series copies its resource (about 11.5 MiB for 8,192 points
  with a Kubernetes-sized resource, modelled).
- **A large batch loses histograms** (D108). A request has room for some 3,000 default histogram points
  with a resource of 5 attributes (16 MiB of series, measured with the bodies above) and for about 970 with the
  resource that the Java agent sends (measured in the review), and the Collector's default batch is 8,192 items
  with no upper bound. What does not fit is refused and named in the answer, which the Collector logs and
  the SDKs do not show. The next export carries the totals again, but a sender whose order does not
  change loses the same histograms every time. `docs/pages/30-ingest.md` asks for batches of 500.
  One that repeats the same histograms, as a sender does that catches up, is stored whole as long as its series fit: 512 histograms
  in 16 exports (8,192 points, 3.6 MiB, a resource of 18 attributes) read 12 MiB of labels for 7.4 MiB of series (measured here).
- **At the active-series limit a histogram that can never fit keeps smaller ones out** (D108). A shard names what does
  not fit after the series before it in the batch, and `edge` does not ask again about a series that was named. So with room for
  36 series, a histogram of 53 before one of 17 has both refused, in every export.
- **Two gauges or sums in one series** (D108). Two libraries that send the same one take turns in it, and `rate` over it
  means nothing, whatever viz keeps. The sender is told only if both are in one request, and only if its exporter
  reads the answer.
- **Histograms use up the active-series limit.** A default histogram is 17 series for each combination of
  attributes, 18 with the SDKs' own 15 bounds, where a gauge is one.
- **A library's new version starts new series** of its histograms and summaries, because `otel_scope_version` is one of
  their labels (D108); so does a Collector's, for the histograms that its Prometheus receiver scrapes.
- **`le="1.0"`, not `le="1"`** (D108). A query with a matcher written for the OTLP receiver of Prometheus 3.17
  or older finds nothing in viz. Quantiles are not affected.
- **Decode limits name the values limit first.** An item over 65,536 values is refused for it
  even when it also breaks an attribute rule; a repeated key (which OTLP forbids) and entries
  that a mapping drops (empty values) count like any other.
- **Caches are per isolate.** A disabled key keeps working for up to 20 s in each isolate that has it
  cached, after up to 30 s in KV's own cache in that location. The sum is the bound the documentation
  gives (60 s, `docs/pages/60-keys-and-scopes.md`); it is not measured on Cloudflare.
- **OTLP labels.** Resource attributes are copied onto every series rather than into
  `target_info`, which the compatibility spec prefers; high-cardinality resources make
  wide series. On gauges and sums the `;` join of colliding attribute names follows arrival order, not the
  spec's sorted order; changing it would start new series for those that are stored (D108).
- **Traces and logs CPU.** An 8,000-span request costs 100 to 230 ms of CPU here (Node, noisy);
  OTLP's recommended 64 MiB body would cost seconds. `maxDecompressedBytes` (8 MiB) bounds
  it; nothing was measured on Cloudflare. Two million empty spans or records (4 MiB) cost
  0.36 to 0.47 s in Node, the most CPU per byte found.
- **Traces and logs are refused, not truncated**, when an attribute or field is over its limit;
  senders with very long attribute values (SQL statements over 64 KiB) lose those spans and are
  told why.
- **Retries of logs and spans are safe only by row key**, as for metrics; a retry that falls on
  the other side of the accept window is partly refused the second time.
- **Series ids use a hand-written 64-bit multiply.** The contract's BigInt form exists as
  `fnv1a64` and the tests hold the two equal, but the hot path is the integer one.

## Contract issues

Issues 1 to 5 are **resolved in contracts v2** and implemented here (see "Contracts v2"
above): a stated batch size and `too_large`; label byte rules and limits; UTF-8 byte order;
OTLP routing labels with `exported_job` / `exported_instance`; retryable statuses instead
of `partial_success` for a failed shard. Issue 6 stands; issue 7 is resolved for overload.
The original list:

1. **`BATCH.md`: "one batch per shard slot" cannot always hold.** Cloudflare documents a
   2 MB cap on a value in a SQLite-backed Durable Object, and the shard stores a batch as
   one BLOB. The edge therefore splits a slot's rows into batches of at most 1 MiB. Local
   workerd did not enforce the cap (a 3 MB append succeeded), so this is untested against
   the real limit. The contract should state a maximum batch size, and `Shard.append`
   should say what it returns for an oversized payload.
2. **`BATCH.md`: label bytes are unconstrained.** A NUL inside a name or value makes the
   series id input ambiguous (`name 0 value 0`). The edge rejects such labels, empty
   names and invalid UTF-8; the contract should say so, and should state length limits
   (the format's `u16` allows 65,535 bytes).
3. **`BATCH.md`: "sorted by name (byte order)"** should say UTF-8 bytes. JavaScript's
   default string order is UTF-16 code units, which differs for characters above U+FFFF,
   and the engine has to agree with the edge.
4. **Routing key for OTLP.** `BATCH.md` builds it from the `job` and `instance` labels;
   `DESIGN.md` §4.1 says OTLP routes by resource attributes. The edge follows `BATCH.md`,
   so only `service.namespace`, `service.name` and `service.instance.id` take part, and a
   point attribute named `job` or `instance` changes the route of that point.
5. **`DESIGN.md` §4.2 step 3** suggests OTLP `partial_success` when one shard of several
   fails. `partial_success` tells the client not to retry, which would lose the rows. The
   edge answers 503 for the whole request instead (429 when it is the tenant's rate).
6. **Fingerprint scope.** The fingerprint covers the batch bytes, so it depends on how the
   edge splits a request (map, limits, accept window). See the first two risks above; a
   fingerprint handed over on map changes, as §4.1 describes, is needed for the second.
7. **`Shard.append` reports `retryAfterMs: 1000` always**, and failures other than
   backpressure and `stale_epoch` arrive as exceptions. The edge maps every exception to
   503 with `Retry-After: 1`; an overloaded shard and a permanently failing one look the
   same to the sender. *Resolved for overload* (2026-11-19): the shard refuses early with
   scope `overload` and a real, jittered `Retry-After`, which edge passes through with 503;
   exceptions (an unreachable or reset object) are still 503 with `Retry-After: 1`.

## Needed changes

In components others own; not made here.

1. **ruler: write recorded samples through the entrypoint. Done for writes (2026-11-19,
   D52)**; the stored key remains for queries. The ruler binds `SINK` → viz-ingest's `RecordedSamples` with `props:
   { caller: "viz-ruler" }` (`ruler/wrangler.jsonc`; `deploy/configure.mjs` keeps `entrypoint`
   and `props` and refuses a release whose callee does not export the entrypoint), sends every
   flush with the Ruler object's own tenant, reports `unauthorized`, `invalid` and
   `series_limit` without retrying, splits on `too_large` and retries the rest after the hint
   (`ruler/src/recorded.ts`). For one release, a rejection with no refusal word (an ingest
   release without the entrypoint) goes through Remote Write over `INGEST` with the service key
   instead; `INGEST` goes once every ingest release that may run has the entrypoint (the
   ruler's README, "Needed changes"). The service key now writes only in that fallback; it needs
   `read` for queries until query has its own entrypoint. Since 2026-11-19 (review of D52, m-8)
   every error the entrypoint sees carries a word, so the fallback fires only for a missing
   entrypoint or a platform failure. Still open in the ruler, from the same finding: fall back at
   most once per tick (when the platform fails the call, each of a tick's 3 attempts costs one RPC
   plus one Remote Write).

2. **Traces and logs, stage 2.** The write side is **built** (2026-11-19): the shard's tail
   filter takes `signals` and never throws on a span or log batch (`shard/`); flush encodes a
   span segment into `spans` files by hour and `trace_index` files by day, a log segment into
   `logs` files by day, through `engine/wasm` ABI 3, one unit per segment (`flush/`); the ledger
   lists, plans, logs and expires those tables (`contracts/ledger.ts` `LedgerTable`, `ledger/`);
   the janitor expires them by `trace_days` / `log_days`, purges them and sweeps their orphans
   (`janitor/`); flush's full sweep lists the derived pools of the signals `INGEST_SIGNALS`
   enables. End to end through this Worker, and through viz-traceql and viz-logql:
   `stack/README.md`, "Traces and logs end to end". What remains before `INGEST_SIGNALS` is set
   in a deployment:
   - **publisher** (must come first wherever a publisher runs): it refuses a ledger change that
     adds or removes a file of a table it does not know (`publisher/src/log.ts` `check`,
     `unsupported`) and stops that tenant's publication there, metrics included; and it then
     releases none of the tenant's keys to the janitor. It needs at least to pass over the
     `spans`, `trace_index` and `logs` files (or to publish them: Iceberg tables with hour
     partitions from `start_time`, `contracts/TRACES.md`, `LOGS.md`), and its typecheck to name
     `MetricTable`/`Table` for its metric definitions as it does now (`contracts/ledger.ts`
     keeps `Table` the metric pair for that reason; `LedgerChange.removedFiles` stays typed
     `Table` until it reads the other tables, see the note there).
   - **query**: its metrics tail reads should pass `signals: [1]` (`TailFilter.signals`) and its
     span and log reads `[2]` / `[3]`; the readers over files (`query/src/signals.ts`) find the
     files listed now: `plan` answers for the three tables in milliseconds, the floor of the
     files' nanosecond bounds, as its `msRange` assumes.
   - **edge**: nothing; the mapping of `registering` to 503 (D61) already covers the derived
     pools' new streams.

   **Stage 3 (2026-11-19).** Done since: `query/` reads the tables and sends `signals` (D62); the
   gateway routes `/v1/traces`, `/v1/logs` and `/loki/api/v1/push` here and Tempo's and Loki's
   read paths to viz-query (`deploy/README.md`, "Topology and routes"); edge refuses base pools
   ending in `/traces` or `/logs` (query's "Needed changes elsewhere" 4); the publisher reads the
   tables without publishing them (D64, its README). What remains before the flag is set in
   production is listed once, in `deploy/README.md` ("Needed changes in components", stage 3):
   the publisher's rollback floor, a trial on Cloudflare, a client run.

3. **control (and `shard/src/pool.ts` `dedicatedPool`): a tenant named `traces` or `logs`.** Its
   dedicated pool is `tenant/traces` or `tenant/logs` (`control/src/ops-settings.ts` accepts
   exactly `tenant/<tenant>`), which edge now refuses (503 for every request of that tenant).
   Wanted: control refuses such a pool setting with a reason (or the dedicated pool gets a name
   that cannot end so, e.g. `tenant/<tenant>/p`, with a migration for existing records). No
   such tenant exists in any deployment; `TENANT_ID` allows the names.

## Contract issues (traces and logs, 2026-11-19)

What could not be settled here, or was settled in a way someone else must confirm:

1. **Per-signal pools are a naming convention**, not part of the pool map
   (`shard/src/pool.ts`, a contract this change does not own): `edge`, flush's sweep and query
   must all derive `{pool}/traces` and `{pool}/logs` the same way. A field in the pool map
   would be explicit (D57, "Would change if"). Since stage 3 the convention is unambiguous:
   `contracts/BATCH.md` forbids a base pool ending in `/traces` or `/logs`, and edge enforces it
   when it reads a map. `POOL_NAME` (`contracts/ledger.ts`) cannot say it (the derived pools end
   so), and its comment does not mention it: the file was another engineer's while this was done.
2. **`trace_index` counts over-count** a span stored by two units (`contracts/TRACES.md`,
   "Duplicates across units"). Exact counts need the de-duplicated spans or a compaction that
   re-aggregates fragments from them.
3. **`contracts/ledger.ts` `Table`** did not name the new tables. **Resolved in stage 2** as
   `LedgerTable` (`Table` stays the metric pair, for the code that maps every metric table).
4. **Loki push semantics** for a request with some invalid entries (400, the rest written)
   follow Remote Write and Loki's documentation; Loki's own behaviour was not observed here.
5. **The token filter** has a format (`contracts/LOGS.md` §6) but no builder, reader, or
   ledger fields for its object.
6. **Fields not carried** (listed in "Not implemented") would need new columns.

