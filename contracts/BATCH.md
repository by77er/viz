# Batch format `VZB1`

One batch is one acknowledged unit of ingest for one tenant: the payload of
`Shard.append`. `edge` encodes it; the engine decodes it for flush and for tail reads. A
shard stores it as sent and reads inside it for three things only: the header (the signal
byte and `n_series`), the metric rows a filtered tail read keeps (D48), and, at append, the
time column of a span or log batch ("Tail reads of spans and log records by time", D72).
All integers little-endian.

| `signal` | Rows | Status |
|---|---|---|
| 1 | metric samples (this section and the next five) | built |
| 2 | spans ("Spans, signal 2" below) | built (2026-11-19): `edge` encodes it behind `INGEST_SIGNALS`; the shards of `{pool}/traces` store it; flush encodes it (`engine/wasm` ABI 3) into `spans` and `trace_index` files the ledger lists (stage 2) |
| 3 | log records ("Log records, signal 3" below) | built as signal 2, into `logs` files, from the shards of `{pool}/logs` |

Every signal has the same 16-byte header (magic, signal, flags, reserved, `n_rows`, and at
offset 12 the size of the batch's entry table) and the same strictness: a decoder rejects
anything an encoder following this file would not produce. Signals 2 and 3 are never mixed
with signal 1 in one shard stream ("Streams per signal" below).

## Metrics, signal 1

```
offset  size  field
0       4     magic            ASCII "VZB1"
4       1     signal           1 = metrics
5       1     flags            0
6       2     reserved         0
8       4     n_rows    u32
12      4     n_series  u32
16      ...   series table     n_series entries, see below
...     pad   zero bytes to the next multiple of 8 (from the start of the batch)
...     4*n_rows   series_idx  u32[n_rows]   index into the series table
...     pad   zero bytes to the next multiple of 8
...     8*n_rows   ts          i64[n_rows]   Unix milliseconds
...     8*n_rows   value       f64[n_rows]   IEEE 754 bits, NaN payloads preserved
```

Series table entry:

```
series_id   i64
n_labels    u32
then n_labels times:  u16 name_len, name bytes (UTF-8), u16 value_len, value bytes (UTF-8)
```

Rules:

- **Size.** An encoded batch is at most 1 MiB (1,048,576 bytes), because a shard stores it
  as one value. `edge` splits a slot's rows into as many batches as that takes, in order.
  `Shard.append` answers `too_large` for anything bigger. The number exists once in code, as
  `MAX_BATCH_BYTES` in `shard/src/shard.ts`; `edge` imports it.
- **Labels.** Names and values are valid UTF-8 with no NUL byte. Names are non-empty and at
  most 1,024 bytes; values at most 8,192 bytes; a series has at most 128 labels.
  Empty-valued labels are dropped before encoding. An entry's labels are sorted by name in
  **UTF-8 byte order** (not JavaScript's default string order), names unique, and include
  `__name__`.
- **`series_id`** is FNV-1a 64-bit (offset basis `0xcbf29ce484222325`, prime `0x100000001b3`)
  over the bytes `name 0x00 value 0x00` for each label in sorted order, reinterpreted as a
  signed 64-bit integer. Only `edge` computes it; everything downstream trusts it. Because
  `__name__` is one of the labels, a `series_id` has exactly one metric name. It is a
  function of the label set alone, and uses all 64 bits to tell series apart (no bits are
  spent on locality; `design/DECISIONS.md` D19).
- **Timestamps** are Unix milliseconds from 0 to 253,402,300,799,999 (years 1970 to 9999),
  so a UTC day is always `YYYY-MM-DD`. `edge` rejects anything else, and anything outside
  the accept window.
- **Rows** need not be sorted. If a batch holds two rows with the same `(series_id, ts)`, the
  **later row wins**, everywhere: flush, merge and read. `edge` writes a request's rows in the order
  they arrived, but puts the samples of one series next to each other (a histogram's or summary's
  points go by their `_count` series), each series in its arrival order still, but for a `_bucket` or quantile
  series that points share which differ only in an attribute of their own named `le` or `quantile`: of
  those the order is not kept from one point to the next. (Changed 2026-12-24,
  D108. A series' labels are in every batch that has a sample of it, so a request with several
  exports of the same series, as a Collector makes, was several times as many batches.)
- **Staleness.** A Prometheus staleness marker is the NaN with bits `0x7ff0000000000002`. It
  is stored as a normal value and interpreted only inside the engine. Value bytes are
  copied, never passed through arithmetic: JavaScript engines may rewrite a NaN's payload.
- **Decoders are strict.** Reject a wrong magic or signal, non-zero flags, reserved or
  padding bytes, trailing bytes, an index out of range, unsorted or duplicate label names,
  a missing `__name__`, an empty label value and invalid UTF-8. A batch with
  `n_rows = n_series = 0` is valid and contributes nothing, but is not sent.

## Active series

`Shard.append` takes, next to the batch, `seriesIds`: the `series_id` of every entry of
the batch's series table, in table order, as a `BigInt64Array`. `edge` already has them.
For this the shard reads only the header: it checks that the array's length equals the
header's `n_series` (answering `invalid` if not) and uses the ids to count the stream's
**active series**: distinct ids seen in a sliding window of one hour, kept as two
half-hour buckets (so a series stays active for 30 to 60 minutes after its last sample).

With `seriesLimit` (this shard's share of the tenant's limit, from KV `limits:<tenant>` =
`{ "active_series": N }`, default 1,000,000, divided evenly over the tenant's slots and
rounded up), a batch whose new series would take the stream past the limit is refused:

```
{ status: 'series_limit', limit, current, refused: BigInt64Array }
```

Nothing of the batch is stored. `refused` holds the ids that are new to the window and do
not fit; ids already active are never in it. `edge` leaves out the points that need them and
appends the rest of the batch, so samples of existing series are accepted at the limit; a point of
several series is left out whole when any of its series is refused (next section). The sender
is told: Remote Write gets 400 naming the limit and how many samples were written (D21); OTLP
gets `partial_success` with the refused points counted and the same message.

**One batch is settled before the next one is sent to that shard**, so a later batch of a request
never takes the room that an earlier one counted on, and no other batch changes. (After a refusal
under a grant, the rest of that shard's batches are appended without one.) A batch is sent **at most
five times**: with the shard's share of the limit; again without the points it was refused for; and
if other requests have taken the room meanwhile, with the count the shard last gave as `seriesLimit`.
That leaves no room, so the shard answers with every new series of the batch, and what is left of it
needs none. (Not 0: a shard sizes its filter of active series by the limit it is sent.) If the fifth is
refused too, the request is, with a retryable status. So what a request costs a shard at the limit is
a few times its batches, and the request is answered. (Added 2026-12-24, D108:
until then `edge` sent all batches again after each refusal, for at most three rounds that learned
of one batch each, and a request with new series in more batches than that was refused with a
retryable status on every retry.)

The count is exact up to 4,096 ids per bucket and an estimate above (HyperLogLog, standard
error 1.6%); membership above that threshold is a Bloom filter, so about 1% of new series
can pass as existing while a stream is at its limit. A batch sent without `seriesIds` is
not metered. `Shard.seriesCount(tenant)` reports the current count.

## Points of several series (added 2026-12-24, D108)

One OTLP histogram or summary data point is several rows, one per series, as Prometheus stores
them:

| Point | Series |
|---|---|
| Histogram | `<name>_bucket` with the label `le`, one for each explicit bound and one for `+Inf`, its value the count of observations up to and including the bound; `<name>_sum`, when the point has a sum; `<name>_count` |
| Summary | `<name>` with the label `quantile`, one for each quantile value; `<name>_sum`; `<name>_count` |

- **Whole or not at all.** `edge` sends every row of a point or none of them. The rows have one
  timestamp and one routing key, so one shard; they stand next to each other and are in **one
  batch**: a slot's rows are cut into batches between points, never inside one. A point that does
  not fit a batch by itself is refused. So no refusal, failure or retry can leave part of a
  histogram stored, which would be a wrong quantile and not a missing one.
- **At the active-series limit** a point is left out whole when any of its series is refused, the
  rows of its series that are already active included. A new series that only such a point has is
  not sent, so it does not become active.
- **`le` and `quantile` values are OpenMetrics canonical numbers**: the shortest decimal that reads
  back as the same double. Below `1e-4` and from `1e+06` on it has an exponent of at least two digits
  (`1e-05`, `2.5e+06`); between them it has none, and `.0` is appended to a whole number (`0.0`,
  `0.005`, `1.0`, `100000.0`). Infinity is `+Inf`. A label is text, so another spelling of the same
  number is another series.
- **Nothing downstream knows of points.** To a shard and to the engine these are rows like any
  other. A Remote Write request carries the same series as separate samples, and gets no grouping.

## Fingerprint and idempotency

The batch **fingerprint** passed to `Shard.append` is the lowercase hex SHA-256 of the
batch bytes.

Idempotency has two layers, and correctness rests on the second:

1. The fingerprint stops a shard storing an identical retried batch twice.
2. Every reader and writer de-duplicates on `(series_id, ts)`. A retry that is split
   differently (the pool map changed, or the accept window moved between attempts) has a
   different fingerprint and is stored again, and the duplicate rows are then invisible in
   every result and removed at flush and compaction.

So a sender may always retry a whole request. The fingerprint saves storage; it is not what
makes retries safe. (Signals without a natural row key, such as logs, will need their own
answer.)

## A batch that cannot be read

A shard's stream is flushed in order and read whole, so a stored batch that no longer decodes (a damaged
row) stops both, for the whole tenant: readers refuse, and nothing from it on reaches files. That is
right until a person has looked, and there is one way on (`contracts/aside.ts`, D113 point 14): the batch is
**set aside**. Its bytes go to R2 unchanged, and in its place, under its sequence number and
fingerprint, the shard holds the **empty batch** of its signal: no entries and no rows, which is 16 bytes for
metrics, 64 for spans and 40 for logs, 0 after the signal byte. A
reader needs to know nothing of it: it is a valid batch without rows. A segment in which nothing else is left
becomes a unit without files that says `empty` (`FlushUnit`).

**Cannot be read** means that the engine looked at the batch and refused it (`EngineError`). An engine that
fails in any other way has said nothing of the batch: what was asked fails, nothing is changed, and it may be
asked again. A batch is set aside only after the **ledger** was asked: if the committed watermark of its
incarnation has reached its sequence number, its rows are in files, logged or about to be, and it is
refused. If the ledger does not answer, nothing is changed either.

The object is `{cell}/set-aside/tenant={tenant}/{shard}-{incarnation}-{seq}-{hash8}.vzb1`, the shard name
with `/` as `_`, `hash8` the first 8 hex characters of the SHA-256 of its bytes. Its custom metadata, all
strings: `v` (`1`), `shard`, `incarnation`, `seq`, `rows` (as the sender's batch said), `received` (ISO time).

## Routing

The **routing key** for a series is the string `job=<job>\u0000instance=<instance>` built
from its `job` and `instance` labels (missing label = empty string). For OTLP these two
labels come only from resource attributes (`service.namespace`/`service.name` and
`service.instance.id`); a data-point attribute named `job` or `instance` is renamed
`exported_job` or `exported_instance`, so it can never change where a sender's data goes.
`edge` splits one request into batches per shard slot.

## Responses when a request spans shards

A request succeeds only if every batch is appended. If any append is refused or fails, the
whole request gets a retryable status with `Retry-After` and the sender retries all of it.
`partial_success` is used only for rows rejected by validation, which a retry would not fix.

**Which status** (every ingest path; changed 2026-12-24 by D116: a full buffer was 429 and an
unexpected error 500):

| Status | When |
|---|---|
| 503 | viz cannot take the request now, whatever the reason on its side: the tenant's or the shard's buffer is full, a shard has too much in flight (D37), a stream is being registered (D61), a shard or the key-value store cannot be reached, a stored record or pool map cannot be used, or something failed that nobody foresaw |
| 429 | the tenant's own ingest rate for spans or logs is used up (D85), and nothing else |

An ingest path never answers 500. The status decides whether the data survives: every sender
retries 503 without being told to, Prometheus drops what is answered 429 unless its
`queue_config` says otherwise, and OpenTelemetry SDKs and the Collector drop what is answered 500
(`edge/README.md`, "What senders do with each status", measured with the released programs).

**What a refusal stored** (added 2026-11-28, D77). A refusal that says **`nothing was stored`**
stored nothing of the request: no batch of it was newly appended to any shard (a batch some
earlier request had already stored may be there, under its fingerprint). Every 429 says so, and so
does the 503 for a full buffer. Any other **503** may have stored part of it; the sender's full
retry stores each batch once (fingerprints) and readers de-duplicate the rest (above), so a sender
that retries loses nothing and duplicates nothing it can see. A sender that gives up after such a
503 may leave part of its request stored.

How `edge` keeps that promise: a request of more than one batch first asks every shard it
routes to for room (`Shard.reserve`, one call per shard, all at once) and appends only once
every shard has granted it. A grant holds the batches' bytes against the tenant's and the
shard's room (its cap, the shard's budget and fair share) until it is used, released or
expires (`reservationTtlMs`, 5 s from its last use: each append under it extends it); against
the in-flight limits (D37) it counts as **one append of its largest batch**, since its batches
are appended one at a time (changed 2026-11-28 by the review of D77, M-1: it had counted every
batch and their sum, which refused a request of more than `maxInFlight` batches or
`maxPendingBytes` bytes to one shard for ever). An append that carries its token
(`AppendRequest.reservation`) is not refused for room or for load. A refusal at `reserve`
(backpressure, overload, `registering`, `stale_epoch`, `too_large`) appends nothing, and the
other grants are released. **No grant outlives its request** (review M-2): an append under a
grant that is refused (anything but `ok`, a duplicate being an `ok`) or fails drops what is
left of the grant at the shard, and `edge` releases the grant of every slot that stopped before
its last batch. Anything refused after an append of the request stored a batch is answered 503,
never with `nothing was stored`. A request of one batch is appended directly: one append is all or nothing. The grant
is memory only: a shard that restarts between the two calls forgets it, and the append is then
admitted as one without a token (and, if refused there, answered 503).

`Shard.reserve` with `hold: false` answers the same question without holding anything (a
probe): `edge` uses it before decoding a body it has seen refused (D77). A probe of a tenant
the shard has no stream for creates none and starts no registration (review n-1).

## Decode limits (every signal; added 2026-11-19, review M-3)

What `edge` builds while it decodes a request is bounded whatever the body's shape: a protobuf
key-value entry or array element can be two bytes on the wire and fifty in memory, and a
resource is copied into every series or entry it has. These limits are counted while the body
is read, before anything is built, so an item is refused at the limit instead of after it has
been built. They are `edge`'s; nothing downstream checks them.

- **Values per item.** At most **65,536 key-value entries and array elements**, at any depth,
  counted as received, in each of: a span with its events and links; a resource with one of its
  scopes (spans, and since D108 metrics, whose scopes were not read before); a log resource; a log
  scope; a log record (its body and attributes) or a Loki entry (its structured metadata); a Loki
  stream's label set; a metric data point. Every entry counts, including a repeated key (which OTLP
  forbids: "keys MUST be unique"), an entry with an empty value and an empty key-value list, which
  the mappings then drop. An item over the limit is refused on its own, and the rest of the request
  is decoded as before; a resource or scope over it refuses every span, record or point under it, but
  a metric scope only the histograms and summaries, whose series carry it. A metric data point over it,
  and those under such a resource or scope, are refused as `label set too large to fit one batch`: no
  series can hold that many labels.
- **Nesting.** An attribute value or a log body nested more than **16** deep counts as over the values
  limit, however few values it holds: its item is refused on its own, and what lies deeper is skipped and
  not read. (Since 2027-01-01, D116, in every signal; before, it refused the whole request with 400,
  but for histograms, summaries and metric scopes.)
- **Bytes that are not UTF-8** in an OTLP request become U+FFFD, as the OTLP specification recommends
  ("UTF-8 String Handling"), in every signal. (Since 2027-01-01, D116, for all of a metrics request;
  before, one such byte in a resource, a gauge, a sum or a metric's name or unit refused the request with
  400.) A Remote Write series with such a label is refused on its own, as before.
- **What cannot be read of a JSON histogram, summary or metric scope** (added 2026-12-24, D108) costs the
  points it belongs to and not the request, whose gauges and sums were stored before viz read these
  parts at all: a JSON field of the wrong type refuses the point, or the points of the metric or of
  the scope that it stands in, and is named (a `uint32` may be a number or a decimal string). A body that
  is not protobuf or not JSON is 400 as before, and so is a field of the wrong type in a gauge, a sum, a
  resource, or a metric's name or unit. So is a JSON `histogram`, `summary` or `exponentialHistogram`
  that is not an object, or whose `dataPoints` is not a list: there is no point to count.
- **Events and links** past the 128th of a span are read but not built; the span is refused
  for its events or links, as before.
- **Names, values and lists up to their limits** (added 2026-12-31, `design/DECISIONS.md` D140). A
  name, a value, a log line and the JSON of a nested value are built up to their own limit and at
  most 1,024 characters more, which is enough to refuse them. A data point is read up to one label
  more than a series may have; the attributes of a log resource, scope or record up to one metadata
  entry more than a record may have.
- **Labels of a metric resource** (added 2026-12-31, D140). A resource whose labels alone hold more
  bytes than a batch (`maxBatchBytes`, 1 MiB by default) refuses every point under it as `label set
  too large to fit one batch`, also a point that would replace enough of those labels to fit.
- **Which reason.** An item over the values limit is refused for it after the checks that need
  only its scalar fields (ids, kind, status, timestamps, event and link counts), which keep
  their reasons. The checks that need its attributes are not made, so an item that also breaks
  one of those is named for the values limit. Likewise a span whose attribute list passes
  256 KiB while it is encoded is refused as over 256 KiB without the keys after that point being
  checked, and a data point with more labels, or a log record with more metadata entries, than
  allowed is refused for their number without what follows being checked. An item that breaks one
  rule is refused for that rule. Of an item that breaks several one is named, and a sender must
  not rely on which.
- **Decoded size per request.** At most `maxDecodedBytes` (16 MiB unless the deployment sets
  less or more) of decoded data: the series table for metrics, the entries (or streams) and
  rows for spans and logs. Over it the request is refused whole: 413, nothing appended. This
  bounds the copies a resource makes: one resource's labels in every series of it, one
  resource's attributes in every (resource, scope) entry.
- **Points of several series take what is left** (added 2026-12-24, D108). A default histogram is 17
  series, each with every label of its resource, so a request can hold far fewer of them than of
  gauges. OTLP gauges and sums are decoded first, whatever their place in the body, under the limits
  above; histograms and summaries after them, each point only while the request stays within the
  decoded size, the number of series and the number of samples. A point that does not fit is refused
  on its own (`partial_success`), and the rest of the request is stored. So histograms do not cost a
  request its gauges and sums, and are not the reason for a 413 (but for one that takes points whose
  labels fill most of a batch: "What a request's batches take", below).
- **Labels read per OTLP metrics request** (added 2026-12-24, D108; changed 2027-01-01). A resource's labels are in the
  body once and are read for every series under it, so they are counted apart from the body. At most
  `maxLabelBytes` (32 MiB by default) are read to find the series of a request's points, each point's
  with those of its resource, and a histogram's for each of its series, but for its second and later buckets only from the
  label `le` on, in the order of names (for a summary `quantile`), unless the request had that series; a label counts its bytes,
  what it is compared with to put it in order, and one more, also if it has no value. The name of a metric
  counts once more for each data message in which another one, or the same with another type, comes before
  it; one without a point to store counts nothing. When they
  are used up, the next gauge or sum point refuses the request whole (413, nothing appended), and
  histograms and summaries are refused one by one, as points that did not fit the request. What needs
  no labels is looked at first: a point without a time inside the accept window, or without a value,
  is refused for that and its labels are not read. A gauge or sum point with the same attributes as
  the point before it has that point's series, and nothing is read again. Once 4 MiB are read, the series
  of a point is looked for by the point's own attributes, under the resource, scope and metric that it
  is in, and for a histogram or summary its bounds or quantiles: what the request had before is found again,
  in other exports of the same resource too, and the resource's labels are not read for it. `edge` remembers up
  to 4 MiB of such attributes; what does not fit is read again. Which series a point gets never depends on
  this. So a request of ordinary points reads up to 1.5 times what its series table holds, and mostly meets
  `maxDecodedBytes` first. Points of few series read more, up to 1.8 times for a summary with only a sum and a count, and
  can meet `maxLabelBytes` just below `maxDecodedBytes` (measured here).
- **Series compared in vain** (every metrics request, Remote Write too; added 2026-12-24, D108). `edge` finds
  a series of the request again by 30 bits of a hash that is seeded for each request, and then by its
  labels. At most 131,072 entries, or bytes of them, may be compared with a series they are not; over it
  the request is refused whole: 413, nothing appended. 100,000 ordinary series need fewer than a hundred.
- **What a request's batches take** (every signal; added 2026-12-24, D108). At most `maxAppendBytes`
  (48 MiB by default) for all of them together; over it the request is refused whole: 413, nothing
  appended. Each batch repeats the labels (or resource and scope) of what it has rows of, which the
  decoded size counts once. A request that passes this limit within the others has series, points or
  resources whose labels fill a large part of a batch, over and over. A shard takes at most 64 MiB of
  one tenant, so without the limit such a request could be refused for room on every retry.
- **JSON bodies.** At most `maxJsonTokens` (1,048,576 by default) structural characters
  (`{`, `[`, `,` and `:` outside strings), counted before the body is parsed, because parsing
  builds every value at once. Over it: 413.
- **Body size.** `maxDecompressedBytes` is 8 MiB by default (`design/DECISIONS.md` D71).

## Rules common to signals 2 and 3

Settled 2026-11-19 with the first encoder (`edge/src/spans.ts`, `edge/src/logs.ts`) and
decoder (`engine/storage/src/otel.rs`).

**Layout.** The 16-byte header as for metrics: magic `VZB1`, `signal`, `flags` 0,
`reserved` 0, `n_rows` u32, and `n_entries` u32 at offset 12 (resources for spans, streams
for logs). Then the entry table, then the columns in the order listed for the signal.
**Every column starts at a multiple of 8** from the start of the batch (zero padding before
it), and the batch ends at the end of its last column padded with zeros to a multiple of 8.
A fixed-width column is `n_rows` values back to back. A **variable-length column** is
`off u32[n_rows + 1]` (`off[0] = 0`, never decreasing), then, starting at the next multiple
of 8, `off[n_rows]` data bytes; row `i`'s value is `data[off[i]..off[i+1]]`.

**Strings** are valid UTF-8. `edge` replaces invalid sequences in OTLP strings with U+FFFD, as
the OTLP specification recommends ("UTF-8 String Handling"), rather than refusing the item.

**Typed attribute list** (`attrs`), used for resource and span attributes:

```
n        u16                   at most 128
n times: key_len u16, key      UTF-8, 1 to 1,024 bytes
         type u8, then         1 string: len u32, UTF-8, at most 65,536 bytes
                               2 int:    i64
                               3 double: u64, the IEEE 754 bits as received
                               4 bool:   u8, 0 or 1
                               5 other:  len u32, canonical OTLP JSON of the AnyValue, at most 65,536 bytes
```

Entries are sorted by key in UTF-8 byte order and keys are unique: when OTLP sends a key
twice in one list, the **last** value is kept. "Other" is an array, a key-value list, bytes,
or an AnyValue with no value set (`{}`).

**Canonical OTLP JSON** is the OTLP/JSON encoding (OTLP specification, "JSON Protobuf
Encoding") written one way only, so that equal values have equal bytes:

- an AnyValue is exactly one of `{"stringValue":S}`, `{"boolValue":true|false}`,
  `{"intValue":"<decimal>"}`, `{"doubleValue":N}`, `{"arrayValue":{"values":[…]}}`,
  `{"kvlistValue":{"values":[…]}}`, `{"bytesValue":"<base64>"}`, or `{}`; an empty array
  or list is `{"arrayValue":{}}` / `{"kvlistValue":{}}`;
- a key-value list is `[{"key":K,"value":V},…]`, at every depth sorted by key in UTF-8 byte
  order with the last of duplicate keys kept; arrays keep their order;
- `<decimal>` has no sign for zero or positives, no leading zeros; base64 is RFC 4648 with
  padding; `N` is ECMAScript `Number.prototype.toString` of the double, except that NaN and
  ±Infinity are the strings `"NaN"`, `"Infinity"`, `"-Infinity"` (proto3 JSON);
- strings are escaped as `JSON.stringify` (RFC 8785) escapes them; no whitespace anywhere.

**Plain JSON text** of an AnyValue (for log lines and label values made from OTLP values):
a string is itself (unquoted, at the top level only); otherwise the JSON value: booleans,
integers as decimal digits (exact), doubles as above (NaN and ±Infinity as quoted strings),
bytes as a base64 string, arrays in order, key-value lists as objects with keys sorted by
UTF-8 bytes (last duplicate kept), an empty AnyValue as `null`.

**Timestamps** are Unix nanoseconds as i64, from 0 to 2^63−1 (1970-01-01 to
2262-04-11T23:47:16.854775807Z): what an INT64 nanosecond column can hold. `edge` rejects
anything else, and anything outside the signal's accept window.

**Decoders are strict**, as for metrics: wrong magic or signal, non-zero flags, reserved or
padding bytes, trailing bytes, an entry index out of range, offsets that decrease or point
past the data, a string that is not UTF-8, attribute lists unsorted or with duplicate or
empty keys or unknown types, a value outside the ranges stated here: all are errors.
`n_rows = 0` with `n_entries = 0` is valid and contributes nothing, but is not sent.

## Spans, signal 2

**Entry table: one entry per (resource, instrumentation scope) pair.**

```
resource_fp   i64        FNV-1a 64 (as series_id) over the canonical OTLP JSON of the full
                         resource attribute list, as a signed integer
resource      attrs      the full resource attribute list, typed
scope_name    u16 len, UTF-8, at most 8,192 bytes
scope_version u16 len, UTF-8, at most 8,192 bytes
scope_attrs   u32 len, canonical OTLP JSON key-value list of the scope's attributes;
                         length 0 when the scope has none
```

An entry is at most 256 KiB. `resource_fp` is computed only by `edge`; downstream trusts it
(decoders do not recompute it, as for `series_id`).

**Columns** (`n = n_rows`):

| # | Column | Type | Meaning |
|---|---|---|---|
| 1 | `entry` | u32[n] | index into the entry table |
| 2 | `trace_id` | 16 bytes × n | never all zero |
| 3 | `span_id` | 8 bytes × n | never all zero |
| 4 | `parent_span_id` | 8 bytes × n | all zero: no parent (OTLP's empty or all-zero parent) |
| 5 | `start` | i64[n] | `start_time_unix_nano` |
| 6 | `end` | i64[n] | `end_time_unix_nano`, never before `start` |
| 7 | `flags` | u32[n] | OTLP span flags, 0 when not sent |
| 8 | `dropped` | u32[3n] | per row: dropped attributes, events, links counts as received |
| 9 | `kind` | u8[n] | 0 to 5 (OTLP `SpanKind`) |
| 10 | `status` | u8[n] | 0 to 2 (OTLP `StatusCode`) |
| 11 | `name` | variable | UTF-8, at most 8,192 bytes; may be empty |
| 12 | `trace_state` | variable | UTF-8, at most 8,192 bytes |
| 13 | `status_message` | variable | UTF-8, at most 8,192 bytes |
| 14 | `attrs` | variable | a typed attribute list (span attributes) |
| 15 | `events` | variable | `n_events u16` (at most 128), then per event: `time i64`, `name_len u16`, name, `attrs_len u32`, canonical OTLP JSON key-value list (`[]` when none), in OTLP order |
| 16 | `links` | variable | `n_links u16` (at most 128), then per link: `trace_id` 16 bytes, `span_id` 8 bytes, `trace_state_len u16`, trace state, `attrs_len u32`, canonical OTLP JSON key-value list, in OTLP order |

A row is at most 256 KiB, counting 94 bytes (its fixed columns, 70 bytes, and its six
offsets) plus its variable-length bytes, so a row and its entry always fit one batch.

What `edge` does before encoding (each refusal is per span, counted in `partial_success`):
a `trace_id` that is not 16 bytes or is all zero, a `span_id` that is not 8 bytes or is all
zero, a `parent_span_id` of another length than 0 or 8, a kind or status code outside the
enums, a start or end outside the timestamp range or a start outside the accept window, an
attribute with an empty key, more than 128 attributes in a list, a key over 1,024 bytes, a
value over 65,536 bytes, more than 128 events or links, a link whose ids have the wrong
length, a field over its limit and a row over 256 KiB are refused; every span of a resource
whose entry would be over 256 KiB is refused; so is a span, and every span of a resource and
scope, over the decode limits ("Decode limits"). A span whose end is before its start is
stored with `end = start` and the span attribute `viz.clamped_end = true` (bool).

An event or a link whose `dropped_attributes_count` is not 0 is stored with the attribute
`otel.dropped_attributes_count` (int), the name that OpenTelemetry gives it for formats without a
field of their own (since 2027-01-01, D116; before, the count was lost). It never refuses a span: it
is left out of an event or link that has an attribute of that name or 128 attributes already, and of
all of them when the span is over 256 KiB with them. In JSON, a count of the wrong type is as if it
were not there. It does count, as all of a row does, towards what one request may decode into (16 MiB,
"Decode limits"): a request just below it is refused whole with 413 for the counts of its events and
links. A count of 1 takes about 65 bytes more in the row than in the request.

Not carried (not in `contracts/TRACES.md`'s tables): `schema_url`, the span's
`type` (OTLP 1.12, development), link `flags` (they have no name as an attribute), `entity_refs`, the resource's `dropped_attributes_count`.

**Row key and duplicates.** A span is identified by `(trace_id, span_id)`. If one tenant's
data holds two rows with the same key, the **later row wins**, everywhere: within a batch the
later row, across batches the later batch, across files the file of higher precedence
(`contracts/TABLES.md`), as `(series_id, ts)` does for metrics. A retried request is stored
again only if it was split differently, and is invisible after de-duplication.

## Log records, signal 3

**Entry table: one entry per stream**, exactly a metrics series entry without the
`__name__` rule:

```
stream_id   i64          FNV-1a 64 over `name 0x00 value 0x00` per label, as series_id
n_labels    u32          at most 32 (contracts/LOGS.md)
n_labels times: u16 name_len, name, u16 value_len, value
```

Labels are sorted by name in UTF-8 byte order, names unique, values non-empty; names match
`[A-Za-z_][A-Za-z0-9_]*` and are at most 1,024 bytes; values at most 8,192 bytes, no NUL.
`stream_id` is computed only by `edge` and is exactly `series_id`'s function of the labels.

**Columns** (`n = n_rows`):

| # | Column | Type | Meaning |
|---|---|---|---|
| 1 | `entry` | u32[n] | index into the stream table |
| 2 | `ts` | i64[n] | Unix ns |
| 3 | `observed_ts` | i64[n] | OTLP `observed_time_unix_nano`; 0 when absent |
| 4 | `trace_id` | 16 bytes × n | all zero when absent |
| 5 | `span_id` | 8 bytes × n | all zero when absent |
| 6 | `flags` | u32[n] | OTLP log record flags; 0 when absent |
| 7 | `severity_number` | u8[n] | 1 to 24; 0 when absent |
| 8 | `line` | variable | UTF-8, at most 262,144 bytes (256 KiB); may be empty |
| 9 | `severity_text` | variable | UTF-8, at most 1,024 bytes; empty when absent |
| 10 | `metadata` | variable | per row: `n u16` (at most 128), then `name_len u16, name, value_len u16, value` per entry, sorted by name in UTF-8 byte order, names unique and following the label-name rule, values non-empty, at most 65,535 bytes and without NUL, names and values together at most 65,536 bytes ("Longer metadata values" below) |

With these limits a row and its stream entry always fit one batch.

**Longer metadata values** (added 2026-12-24, D116). A metadata value's limit was a stream label's,
8,192 bytes, and `edge` refused the whole record for one attribute over it: a stack trace, a query
or a request body, and with it the line that said what had happened. The limit is now what the
`u16` length can say, 65,535 bytes, so one value may take nearly all of the 65,536 a row's metadata
has together. A stream label's stays at 8,192: it is repeated in every batch, in every index
fragment that names the stream and in every query answer.

The layout does not change, so nothing in the header says that a batch holds such a value, and a
decoder of a release from before refuses the **whole batch** for it. In `flush` the segment would be
tried again, then go to the dead letters, and hold back its stream; in `viz-query` every query that
reads the shard's tail would fail. So the readers come first (`COMPATIBILITY.md` §3.3): a release that
reads such values and does not write them (#69), then one that writes them. `edge` stores a value of more than 8,192 bytes only when
`INGEST_LOG_VALUE_BYTES` on viz-ingest says so (a whole number, 8,192 to 65,535; unset, 8,192), and
the release tool refuses a release that sets it, or a rollback once one has, unless viz-query and
viz-ingest read them (`log-metadata-values` in `deploy/workers.json`, D69). Files need no such step:
no release's reader of `logs` files checks how long a value is.

**Row key and duplicates** (`contracts/LOGS.md` §4): `(stream_id, ts, line, metadata)`.
Rows equal on all four are one row; the later row wins for the other columns.

## Streams per signal (built, stage 2)

Spans and log records are appended to shards of their own, so that a shard stream (and so a
sealed segment, a flush and a tail read) holds one signal only: for a tenant whose pool map
is `{pool, slots, spread, epoch}`, spans go to the pool `{pool}/traces` and log records to
`{pool}/logs`, with the same `slots`, `spread` and `epoch`. Shard names stay
`{pool}/{slot}` (so `shared/c1/traces/3`), and keys, streams, watermarks and units need no new
field. The base pool name must therefore be at most 113 characters; `edge` refuses a tenant
whose derived pool name breaks `POOL_NAME` (503). **A base pool name never ends in `/traces`
or `/logs`** (added 2026-11-19, stage 3): otherwise the metric shard `{base}/{slot}` of a pool
`p/traces` would be the very object, and carry the very name, of the span shard
`p/traces/{slot}` of a pool `p`, and readers that tell a shard's signal by its name (`query/`,
D62) would take metric shards for span or log shards. With the rule, a shard named
`…/traces/{slot}` or `…/logs/{slot}` is always a span or log shard and the three signals' shard
names never meet. `edge` refuses a pool map (`pool:<tenant>` or `DEFAULT_POOL`) whose pool
breaks it, for every signal, metrics included (503, as for a name outside `POOL_NAME`);
`POOL_NAME` itself cannot say it, since the derived pools end so. `design/DECISIONS.md` D57
gives the alternatives. `control`, which writes `pool:<tenant>`, refuses to assign such a pool
(`PUT /settings/pool`: 422 `invalid`, field `pool`), so it never publishes a map `edge` would
refuse for this reason. Tenant ids are not restricted for it (`TENANT_ID` is unchanged): a
tenant whose id is `traces` or `logs` can be created and uses the shared pool, but cannot have
the dedicated pool `tenant/<id>` (D66). As built, `edge` appends there only when `INGEST_SIGNALS` enables the signal.
The derivation is one function, `signalPool` in `shard/src/pool.ts`, used by `edge`, flush's
sweep and the stack's tests. Flush reads a segment's signal byte and refuses a segment whose
batches are not all of one signal it flushes (`unreadable_segment`). A filtered tail read
chooses batches by this byte (`TailFilter.signals`, `shard/src/tail.ts`): a metrics read passes
`signals: [1]`, a span or log read `[2]` or `[3]`, and gets those batches whole; with a time
range, only those whose time bounds overlap it (next section).

## Tail reads of spans and log records by time (added 2026-11-19, D72; revised after its review)

A shard records, once, when it appends a span or log batch, the batch's **time bounds**: the
floor, in Unix milliseconds, of its smallest and largest span `start` (signal 2) or log `ts`
(signal 3), the same floor the ledger takes of a file's nanosecond bounds (D63). It finds that
one column by walking the entry table's length fields, without decoding the batch, and keeps the
bounds with the batch. The batch format does not change: nothing here is in the bytes `edge`
sends, and the bounds are the shard's own, never sent to a reader.

**The one layout a shard reads, and how a later one must say so.** This walk is the only place a
shard reads the layout of signals 2 and 3. It accepts exactly the layout this file defines up to
that column: magic `VZB1`, signal 2 or 3, **`flags` 0 and `reserved` 0** (offsets 5 to 7), at
least one entry, and zero padding before and after the `entry` column. A batch with anything
else there gets **no bounds**, and every time range keeps it; it is still stored and
acknowledged (an append is never refused for its bounds). So a revision of signal 2 or 3 that
changes the entry table (to carry, say, `schema_url` or the resource's
`dropped_attributes_count`) or the columns before `start` or `ts` **must signal itself in the
header**: a new magic, a new signal number, or a non-zero `flags` or `reserved` byte. Signalled
so, it needs no shard release first: a shard of this release keeps such batches by every range.
Unsignalled, a shard would record bounds from the wrong bytes and skip batches holding rows in
range; such a change must update the shard first, as every other reader of the layout
(COMPATIBILITY §3.3).

A filtered tail read (`TailReadOptions` `v` 1, `shard/src/tail.ts`) with a time range
`[minTs, maxTs]` (inclusive milliseconds) returns a span or log batch it admits **whole**, as
before, when the batch's bounds overlap the range (`max ≥ minTs` and `min ≤ maxTs`), and skips it
when they do not. **Deciding reads the bounds, not the batch**: a skipped batch's payload is not
read from storage. A batch **without bounds** is kept by every time range: one stored before
this, one appended by a shard of the release before (which ignores the bounds), and one the walk
does not accept (above). Metric rows are filtered by time as before, one by one.

**Pages** (D48, with one addition). One call examines at most `TAIL_SCAN_MAX_BYTES` (32 MiB) of
stored batches, as before, and now also considers at most `TAIL_SCAN_MAX_BATCHES` (32,768)
batches, skipped ones included; the rest is the next page's, through `page.next`, which may name
a batch the read then skips. A page can therefore hold no batch and still continue the read (as
under D48 when a filter kept nothing). A skipped batch is not examined: it counts in neither
`scannedBatches` nor `scannedBytes`. `through`, cursors, the discard fence and every refusal are
as before; the time range is part of the filter a cursor is bound to. A `page_limit` names only
a batch the read keeps, and carries **`last`** (added with this revision): `true` when no batch
after it, up to `through`, can hold a row the read keeps by its time bounds, so that its `bytes`
plus what the read holds is the whole answer; `false` when one may. A read that admits only metric batches
(`signals` without 2 and 3) consults no bounds: it examines every batch above its watermark, as
before D72, and its `page_limit` says `last` only for the tail's last batch. A shard of an earlier release
sends no `last` (read it as unknown).

**What a caller passes.** A reader that needs every span starting (or record stamped) in the
nanosecond range `[lo, hi]` passes `minTs = floor(lo / 10⁶)` and `maxTs = floor(hi / 10⁶)`:
a row at `t ∈ [lo, hi]` has `floor(t / 10⁶)` in `[minTs, maxTs]` and in its batch's bounds, so
its batch is returned. A trace query passes the bound it reads spans in (its window widened by
`traceMarginMs`, D62), never the window alone. A batch is returned whole, so it can hold rows
outside the range; the reader still selects rows. `minTs > maxTs` is refused (`invalid`): a
reader whose range is empty reads no tail at all.

**What skipping can change, and release skew.** Skipping drops only batches with no row inside
the range. A reader whose answer depends on rows outside the range can therefore see a
difference: a later copy of a span (same `trace_id` and `span_id`) that starts outside the range
hides an earlier copy inside it only if its batch is read. A reader must drop rows outside the
range before it de-duplicates them (query does, D62; review of D72, m-2); then a shard of the
release before, which ignores the range for span and log batches and returns every batch of the
signal, gives the same answer, and a caller needs no change for skew.

## Routing (signals 2 and 3)

As for metrics, by sender: the routing key is `job=<job>\u0000instance=<instance>`.

- **OTLP traces and logs**: per resource, `job` is `service.name` with `service.namespace/`
  in front when that is set, and `instance` is `service.instance.id`; string values as they
  are, any other value as its plain JSON text. For the string values every sender uses, this
  is the key the OTLP metrics path builds, so one sender's metrics, spans and logs take the
  same slot number in their pools.
- **Loki push**: per stream, from its `job` and `instance` labels (one of them missing = empty), as for
  Remote Write. A stream with **neither** label is routed by itself: its key is
  `stream=<stream_id in decimal>` (since 2027-01-01, D116; before, every such stream of a tenant had
  the same key, so all of them went to one of its shards and the others' room was never used).

Nothing downstream may rely on where a stream is. Its slot changes when the pool map does, and the
slots of pushed streams with neither label changed with the release that began to route them by
themselves. Neither needs a step of its own: readers ask every shard the tenant may write to, rows are
ordered by their columns and not by arrival, and a retry stored on both sides of such a change is one
row by its row key.

`edge` groups rows by slot and splits each slot's rows into batches of at most
`MAX_BATCH_BYTES`, in arrival order.

## Fingerprint, metering, responses (signals 2 and 3)

- **Fingerprint**: the lowercase hex SHA-256 of the batch bytes, as for metrics; it saves
  storage, the row keys above make retries safe.
- **Active series**: span batches are sent without `seriesIds` (not metered). Log batches
  too, for now; metering active streams with the same mechanism (`seriesIds` = the stream
  ids, against a separate per-tenant limit) is proposed, not built.
- **Responses** follow "Responses when a request spans shards": a request succeeds only if
  every batch is appended; `partial_success` (OTLP) and 400 (Loki push) are used only for
  items refused by validation.
- **Ingest byte rate** (added 2026-12-05, D85): see below.

## Ingest byte rate (signals 2 and 3; added 2026-12-05, D85)

A tenant's spans and log records are bounded per tenant by bytes a second, one limit per signal,
from KV `limits:<tenant>` (written by control's limits settings):

| Field | Shards it applies to |
|---|---|
| `trace_ingest_bytes_per_second` | the tenant's `{pool}/traces` shards |
| `log_ingest_bytes_per_second` | the tenant's `{pool}/logs` shards (OTLP logs and Loki push) |

A positive integer. The deployment's ceiling caps it where it is read: `LIMIT_CEILINGS` (a JSON
object, one deployment-wide value that control and `edge` both declare, `deploy/workers.json`
`shared_vars`) may hold either field, and `edge` enforces `min(field, ceiling)`, the ceiling when
the record or the field is absent, and no limit only when both are absent. So a ceiling holds for
every tenant at once, including one that never wrote its limits and one whose record was written
before the ceiling was lowered (D85 review M-3). `LIMIT_CEILINGS` is parsed by one function,
`contracts/limits.mjs` `parseLimitCeilings`: unset, empty or `{}` is no ceilings; otherwise a JSON
object whose keys are limit fields and whose values are positive integers, an ingest rate at least
1,024. `deploy/configure.mjs` refuses a release whose value fails it; a value that still gets
through (set by hand) fails closed in both readers: `edge` refuses the trace and log writes with
503, control refuses a PUT of limits with 503 (D85 re-check M-6). A tenant's value that is not a
positive safe integer is not guessed at either: `edge` refuses that signal's writes with 503 and
`Retry-After` until it is fixed (a guess could loosen the limit). What is counted is the **payload bytes of
the `VZB1` batches** the shards store (the canonical form `edge` builds, uncompressed), not the
request's bytes on the wire.

`edge` divides the limit evenly over the tenant's slots of the signal's pool, rounded up, and
passes the share with every `Shard.reserve` and `Shard.append` of that signal
(`bytesPerSecond`). As with active series, a tenant whose senders are unevenly spread reaches one
shard's share before the whole limit, and the sum over its shards never exceeds the limit by more
than one byte a second per slot.

The shard keeps, per tenant, a **level** measured in time: a leaky bucket (a virtual-time token
bucket, GCRA; D85 re-check M-5) that drains one second per second. Each batch it **newly stores**
with a `bytesPerSecond` adds its payload bytes divided by the `bytesPerSecond` **it was sent
with**; a duplicate (a batch the stream holds or has waiting) adds nothing and is not refused.
Holding the level in time is the rule for a **rate change** (second re-check, B-1 and m-12): bytes
are charged at the rate they were admitted under, so neither a lowered nor a raised rate
re-prices what is already stored, and elapsed time drains the same whatever the rate. At one rate
this is the same bucket as one in bytes draining at `bytesPerSecond`. The **window** (the burst,
as time) is the rate window (10 s by default, `ShardConfig.rateWindowMs`); in bytes, the
**allowance** is `bytesPerSecond` x the window. A batch, or at `reserve` the batches of a request
together, is refused when the level, plus the bytes of the tenant's appends waiting in the open
group and the bytes `reserve` has granted it and not yet seen appended (those two divided by this
request's `bytesPerSecond`), is **at or above the window**:

```
{ status: 'backpressure', scope: 'rate', retryAfterMs }
```

Nothing is stored or counted. Below the allowance a batch or request is admitted whatever its size
(an **overdraft**): a request larger than the allowance still gets in once the level drains below
it, even while the tenant's other senders keep writing (D85 review M-2). Its bytes then drain at
the rate, so the tenant is held off for as long as they take at its rate, not for one window. Over
any interval of length T a shard therefore stores at most `bytesPerSecond` x T plus the allowance
plus one admission (one request's batches on that shard, at most `tenantMaxBytes`); over a day,
`bytesPerSecond` x 86,400 plus that. (While the rate changes, the first term is the integral of
the rate over the interval.) `retryAfterMs` is when the level, with the waiting and granted bytes
taken as stored now, falls below the window: that sum − the window, plus 1 ms. It is exact and
unbounded (a request of `tenantMaxBytes` at 1,024 B/s holds the tenant off for about 18 hours);
`edge` bounds what it tells senders (below). An append under a grant (D77) is not refused for rate: the grant was checked when it
was made.

A shard updates a tenant's level only with batches that carry `bytesPerSecond`. A batch without it
(metrics; a tenant without a limit; an older `edge` during a gradual deployment) is neither checked
nor counted, so bytes sent while a limit was lifted, or before the first one was set, are not owed
when it is set, before or after an eviction.

The level is a function of storage alone. A stored batch's row records the `bytesPerSecond` it was
sent with (`batch.rate`, NULL without one; written by the same `INSERT`, shard schema version 4),
and keeps its time (`at`), size and rate for at least `fingerprintTtlMs` (15 minutes) whatever happens
to its payload. The level in memory is a cache: after a restart or eviction it is rebuilt by replaying
the tenant's rows **that carry a rate**, in the order they were stored, each adding its bytes at
its own rate, with the same arithmetic the cache applies when it stores them; a check computes the
level at its time without changing it. So the cached and the rebuilt level are equal for the same
rows. The rebuild reads the rows newest first and stops at a row whose level must have drained
before the next one (a level after a row is at most the window plus one admission at that row's
rate), or at the oldest row kept. That bound takes the row's own rate; grants made at a lower rate
(another `edge` isolate's view of the limit) that commit just before the row can leave more, and a
stop there drops it only when the next row comes after the bound, by when the true level is below
the window: the rebuild is then at most one window low (third re-check m-13). A grant lives less
than the window (`reservationTtlMs` < `rateWindowMs`, which the shard's configuration enforces), so
its bytes commit within it. A debt older than `fingerprintTtlMs` (a request larger than 15
minutes of the rate) is therefore forgotten after an eviction, and rows written by a release
before schema version 4 (no rate) are not counted: the level is rebuilt low, never high.

`edge` answers a request refused for rate **429** with `Retry-After`, naming the limit, the
signal and the share: OTLP and Loki senders retry 429. `Retry-After` is the shard's `retryAfterMs`
in whole seconds, **at most 900** (15 minutes, the time a row is kept); the message says how long
the tenant is over its rate when that is longer (second re-check m-11): a sender that waits hours
on one header drops or forgets what it held, one that retries every 15 minutes costs a refused
request each time and resumes within 15 minutes of the level allowing it. As for every 429, nothing of the request
was stored (D77, "What a refusal stored"). Metric batches are never sent a `bytesPerSecond`.

