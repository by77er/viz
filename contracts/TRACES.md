# Trace tables

Status (2026-11-19): **the file layout is settled and written; the write side is built
(stage 2), and so is compaction of both tables (section "Compaction", below), and both tables
are published as Iceberg tables (section "Iceberg publication", built 2026-11-19); the query
path reads them behind `QUERY_SIGNALS`, on in production from #21 (D91).** `engine/storage`
(`src/spans.rs`) writes `spans` and `trace_index` files from span batches (`contracts/BATCH.md`,
signal 2) exactly as below; `edge` decodes OTLP traces into those batches (behind
`INGEST_SIGNALS`), the shards of `{pool}/traces` hold them, flush encodes each sealed segment
through `engine/wasm` (ABI 3) into one unit of `spans` and `trace_index` files under the keys
below, and the ledger lists them (`contracts/ledger.ts` `LedgerTable`), plans them by time and
expires them by day; the publisher publishes them (design/DECISIONS.md D67). The query Worker
reads both tables and the span tails behind `QUERY_SIGNALS`, off by default (design/DECISIONS.md
D62: "The query Worker answers Tempo's and Loki's APIs (behind `QUERY_SIGNALS`, …) in one place:
files through the leaf pool, the signal's shard tails, one engine call"; `query/README.md`,
"Traces and logs"). The flag stays off until the adversarial review's two findings against D62
are fixed (design/reviews/signals-end-to-end.md, verdict "Reject as written"): **M-1**, a found
trace's fragments that lie outside the query's window are never read, so its hull, summary and
trace-level matches can come from part of its spans; **M-2**, the query caps bound rows and
compressed bytes, not the memory a query takes. Until then nothing here describes what a query
over these tables guarantees. The query engine (`engine/traceql`)
evaluates over an in-memory span source with the logical shape described here (`Span`,
`TraceSummary`), and a test reads files written here into that shape and gets the same
answers (`engine/storage/readback`). What stays proposed is marked "proposed".

Sources: `design/DESIGN.md` §5.1 and §6.4, decisions D3 (tenant-pure files), D6 (flat rows),
D10 (per-signal tables), and `research/04-traces-logs-storage.md` §5–6. The metric tables'
rules in `TABLES.md` apply unless this file says otherwise.

## Rules common to both tables

- **Tenancy.** Files are tenant-pure, as for metrics. The tenant is not a column of the data
  files: it is in the object key and, in the Iceberg tables, an optional `tenant` column
  filled from the partition tuple (`identity(tenant)`), as `publisher/` does for metrics.
  Tenant identity comes only from the credential; the engine is handed one tenant's rows.
- **Format.** Parquet, format v2 data pages, snappy for now (zstd once the WASM build is
  proven). Row groups hold at most 100,000 rows and at most 16 MiB of data, whichever comes
  first (research 04 §6.2: Tempo's 250 MB row groups do not fit an isolate). A row's size for
  this bound is 96 bytes plus the bytes its variable-length values and its resource entry
  occupy in the batch (`contracts/BATCH.md`, signal 2); `trace_index` rows count 64 bytes
  plus their strings. Data pages hold at most 20,000 rows and are cut at about 256 KiB, as
  for metrics. **Statistics:** exact row-group min/max for every scalar column; the page
  index (column index with page min/max, and the offset index) for every column listed as
  "sorted" or "pruned"; no statistics for the attribute maps, the JSON columns, `events` and
  `links`, whose values are large and never compared by range. The offset index is written
  for every column.
- **Identifiers** are stored as raw bytes, never hex: `trace_id` FIXED_LEN_BYTE_ARRAY(16),
  span ids FIXED_LEN_BYTE_ARRAY(8). An all-zero `parent_span_id` from OTLP is stored as null.
  Hex is produced only at the API boundary (lower case).
- **Times** are Unix nanoseconds as INT64, the exact OTLP values. `start_time` is the same
  instant truncated to microseconds as an Iceberg `timestamptz`, so that Iceberg can derive
  hour partitions from it (the metric tables lack such a column; see `publisher/README.md`,
  contract issue 6). Spans whose start or end is outside what an INT64 of nanoseconds holds
  (1970-01-01 to 2262-04-11; an earlier draft said "years 1970–9999", which INT64
  nanoseconds cannot hold) never reach a table, nor do spans outside the accept window. A
  span whose end is before its start is stored with `end_unix_nano = start_unix_nano` and
  the span attribute `viz.clamped_end = true` (`edge` does this at ingest).
- **Attribute values are typed.** OTLP `AnyValue` kinds map to: string, int (i64), double
  (f64), bool, and "other" (arrays, key-value lists, bytes, and an AnyValue with no value). A
  key appears at most once per scope per span; if OTLP sends a key twice, the last value wins
  (`edge`).
- **Canonical OTLP JSON** (used for "other" values and for event and link attributes) is
  defined exactly in `contracts/BATCH.md` ("Rules common to signals 2 and 3"): the
  OTLP/JSON encoding of a `KeyValue` list, keys sorted by UTF-8 bytes at every depth, no
  whitespace, `intValue` as a decimal string, `bytesValue` as base64. Any OTLP-aware reader
  can decode it. `edge` produces it; storage copies it.
- **Duplicates.** `(trace_id, span_id)` identifies a span; within a file it is unique, and
  across files the file of higher precedence wins (`contracts/BATCH.md`, signal 2, "Row key").
  Readers de-duplicate on it, as compaction does (section "Compaction", D68): the query path's
  engine lets the later of two rows with one key win (`contracts/engine.ts` `SignalEngine`; D62,
  behind `QUERY_SIGNALS`, on in production from #21, D91).

## `spans`

One row per span (D6). Partitioned by tenant and **hour of `start_time`** (DESIGN §5.1): one
file per hour of start time present in a flush. Sorted by `service_name` (nulls first),
`span_name`, `start_unix_nano`, then `trace_id` and `span_id` (bytes) so that the order is
total and a flush is deterministic (research 04 §6.2: the ClickStack and Jaeger choice,
measured far better for search than trace-id order). The first three are declared as the
row groups' sorting columns.

| Column | Parquet type | Null | Encoding | Notes |
|---|---|---|---|---|
| `trace_id` | FIXED_LEN_BYTE_ARRAY(16) | required | plain, **bloom filter** per row group (1% false positives, sized for the row group's distinct ids) | never dictionary |
| `span_id` | FIXED_LEN_BYTE_ARRAY(8) | required | plain | |
| `parent_span_id` | FIXED_LEN_BYTE_ARRAY(8) | optional | plain | null for a root span |
| `trace_state` | BYTE_ARRAY (UTF8) | optional | dictionary | W3C tracestate |
| `flags` | INT32 | optional | | OTLP span flags (the u32 bits as INT32); null when 0 |
| `start_unix_nano` | INT64 | required | DELTA_BINARY_PACKED | sorted (third key) |
| `end_unix_nano` | INT64 | required | DELTA_BINARY_PACKED | `>= start_unix_nano` |
| `duration_nano` | INT64 | required | DELTA_BINARY_PACKED | `end - start`; pruned |
| `start_time` | INT64 TIMESTAMP(MICROS, UTC) | required | DELTA_BINARY_PACKED | partition source, `hours(start_time)` |
| `service_name` | BYTE_ARRAY (UTF8) | optional | dictionary | resource `service.name` when it is a string; null when absent. Sorted (first key, nulls first) |
| `span_name` | BYTE_ARRAY (UTF8) | required | dictionary | may be `""`; sorted (second key) |
| `span_kind` | INT32 | required | dictionary | OTLP: 0 unspecified, 1 internal, 2 server, 3 client, 4 producer, 5 consumer |
| `status_code` | INT32 | required | dictionary | OTLP: 0 unset, 1 ok, 2 error |
| `status_message` | BYTE_ARRAY (UTF8) | optional | dictionary | null when empty |
| `scope_name`, `scope_version` | BYTE_ARRAY (UTF8) | optional | dictionary | instrumentation scope |
| `resource_fp` | INT64 | required | DELTA_BINARY_PACKED | FNV-1a 64 over the canonical OTLP JSON of the full resource attribute list (all keys, promoted ones included), as signed i64. Groups rows of one resource |
| `r_<key>` / `s_<key>` | per promoted key | optional | dictionary (string) or delta (int) | promoted attributes, see below |
| `resource_attrs_str` | MAP<UTF8, UTF8> | optional | dictionary keys and values | residual resource attributes by type; null when the resource has none of that type. Keys sorted by UTF-8 bytes |
| `resource_attrs_int` | MAP<UTF8, INT64> | optional | | |
| `resource_attrs_dbl` | MAP<UTF8, DOUBLE> | optional | | NaN and ±Inf preserved |
| `resource_attrs_bool` | MAP<UTF8, BOOLEAN> | optional | | |
| `resource_attrs_other` | BYTE_ARRAY (UTF8) | optional | dictionary | canonical OTLP JSON key-value list of the residual "other" attributes (arrays, key-value lists, bytes, empty values); null when none |
| `span_attrs_str`, `_int`, `_dbl`, `_bool`, `_other` | as for resource | optional | span maps: dictionary keys, plain values | residual span attributes |
| `scope_attrs` | BYTE_ARRAY (UTF8) | optional | dictionary | canonical OTLP JSON of the instrumentation scope's attributes (rare); null when none |
| `events` | LIST<STRUCT<`time_unix_nano` INT64, `name` UTF8, `attrs` UTF8>> | optional | | all struct fields required; `attrs` is canonical OTLP JSON (`[]` when none); events in OTLP order; null when the span has none. What an event or a link left out is in its `attrs` too, as `otel.dropped_attributes_count` ([`BATCH.md`](BATCH.md), signal 2) |
| `links` | LIST<STRUCT<`trace_id` FLBA(16), `span_id` FLBA(8), `trace_state` UTF8, `attrs` UTF8>> | optional | | all struct fields required (`trace_state` may be `""`); links in OTLP order; null when none |
| `dropped_attributes_count`, `dropped_events_count`, `dropped_links_count` | INT32 | optional | | null when zero |
| `nested_left`, `nested_right`, `parent_local_id` | INT32 | optional | | **proposed, phase 2**: nested-set numbers written only by compaction of a sealed hour, see below. Flush files do not have these columns |

Lists and maps use Parquet's standard three-level forms (`LIST`: `repeated group list {
element }`; `MAP`: `repeated group key_value { key, value }`, keys required), so any Parquet
reader decodes them (`engine/storage/README.md`: PyArrow and DuckDB read every column).

**Promoted attributes** (research 04 §4.3, §6.2). A promoted key is written only to its
column, never also to the residual map, and only when the value has the column's type; a
value of another type goes to the residual map of its type. Promotion is an Iceberg
`ADD COLUMN`, metadata-only; older files read the column as null, and a reader therefore
resolves an attribute per file: the promoted column if the file has it, else the residual
maps. The initial set, chosen from the well-known OpenTelemetry semantic conventions:

| Column | Scope and key | Type |
|---|---|---|
| `service_name` | resource `service.name` | string |
| `r_service_namespace` | resource `service.namespace` | string |
| `r_deployment_environment` | resource `deployment.environment.name` | string |
| `r_k8s_namespace_name` | resource `k8s.namespace.name` | string |
| `r_k8s_pod_name` | resource `k8s.pod.name` | string |
| `r_cloud_region` | resource `cloud.region` | string |
| `s_http_request_method` | span `http.request.method` | string |
| `s_http_response_status_code` | span `http.response.status_code` | int |
| `s_http_route` | span `http.route` | string |
| `s_db_system_name` | span `db.system.name` | string |
| `s_rpc_service` | span `rpc.service` | string |
| `s_error_type` | span `error.type` | string |

The older key `deployment.environment` is not promoted: it stays in the residual map. (An
earlier draft put it in the same column when the newer key was absent; a reader could then
not tell which key a value came from, so the logical view could not be rebuilt.)

Per-tenant promotion beyond this set (chosen by bytes contributed to the residual maps,
measured at compaction, capped at about 20–30 per scope) is **proposed**.

**Logical view.** Whatever the physical layout, a reader hands the engine, per span: the
intrinsic columns above; the resource attributes as one typed list (promoted columns
included, `service.name` included); the span attributes as one typed list; the scope name,
version and attributes; events and links with typed attributes. `engine/traceql`'s `Span`
type is exactly this view. The engine never sees which keys were promoted, so promotion
changes cost, never results. Rebuilding it (as `engine/storage/readback` does):

- a list is the union of the promoted columns that are not null and the five residual maps,
  sorted by key; a promoted column's key is the one in the table above;
- an "other" value that is an array whose elements are all strings (all ints, all doubles,
  all bools) is the engine's typed array of that kind; an empty array is an empty string
  array; any other "other" value stays canonical OTLP JSON (`AttrValue::Other`);
- `parent_span_id` null is a root; `scope_name` and `scope_version` null read as `""`.

**Trace-level values are not span columns.** `trace:duration`, `trace:rootName` and
`trace:rootService` describe the whole trace, which no single flush sees. They come from
`trace_index` (below), merged across fragments, or are computed from every span of the
trace when the engine has them all.

**Nested-set numbers (proposed, phase 2).** Structural operators are evaluated from
`span_id` and `parent_span_id` of every span of a candidate trace (research 04 §5.4); no
extra columns are needed. Compaction of a sealed hour may later add `nested_left`,
`nested_right` and `parent_local_id` so that descendant checks need only the matched spans.
A file carries the Parquet key-value metadata `viz.nested_set_complete=true` only if every
trace in it was complete when numbered; otherwise readers must fall back to the join.

**Sampling weight (proposed).** A span's sampling probability, from W3C tracestate `ot=th:`,
is not stored as a column yet; TraceQL `with(extrapolate=true)` is unsupported until it is.

**How the engine reads these values** (`engine/traceql`, chosen to match Tempo; see its
README):

- A span without `service.name` reads as `resource.service.name = ""` (Tempo stores the
  service name in a column that cannot be null, and rejects `resource.service.name = nil`).
  Storage still writes null; the engine supplies the empty string.
- Structural operators (`>`, `>>`, `<`, `<<`, `~` and their `!`/`&` forms) consider only
  spans connected to a root span through `parent_span_id`. A span whose parent (or an
  ancestor's parent) is missing from the trace takes no part in them, on either side.
  Several parentless spans in one trace are each a root, and are siblings of one another.
- `span:childCount` counts the spans whose `parent_span_id` is the span's id, connected or
  not.

## `trace_index`

One row per (trace, flush unit) **fragment**: for every trace with a span in the unit, one
row describing that trace's spans in the unit's `spans` files (however many hours they
span), written by flush next to them; compaction merges the rows of one trace into one
(section "Compaction").
Partitioned by tenant and **day** of `min_start_unix_nano` (so a unit spanning midnight has
two `trace_index` files); sorted by `trace_id` (bytes) with the page index on, so
trace-by-id is a binary search (DESIGN §6.4, research 04 §6.3). Statistics and page index on
`trace_id`, `min_start_unix_nano`, `max_end_unix_nano`; row groups and pages as for `spans`.
**Bloom filter** on `trace_id` per row group, as for `spans` (1% false positives, sized for the
row group's distinct ids; added 2026-11-28, design/DECISIONS.md D81): a flush unit's fragments
cover the whole id range, so a row group's `min_tid`/`max_tid` cannot rule out an id, and its
filter can. A file written before D81 has none; a reader reads its row groups as before.

| Column | Parquet type | Null | Notes |
|---|---|---|---|
| `trace_id` | FIXED_LEN_BYTE_ARRAY(16) | required | sorted |
| `min_start_unix_nano` | INT64 | required | earliest span start in this fragment |
| `max_end_unix_nano` | INT64 | required | latest span end in this fragment |
| `span_count` | INT32 | required | |
| `error_count` | INT32 | required | spans with `status_code = 2` |
| `root_service_name` | BYTE_ARRAY (UTF8) | optional | the root span's `service_name`; null when the fragment holds no root span (a span with null `parent_span_id`) or the root has no string `service.name` |
| `root_span_name` | BYTE_ARRAY (UTF8) | optional | set if and only if the fragment holds a root span (so it tells the two nulls above apart) |
| `root_start_unix_nano` | INT64 | optional | start of that root span |
| `root_span_id` | FIXED_LEN_BYTE_ARRAY(8) | optional | that root span's id (the merge rule below needs it) |
| `services` | LIST<STRUCT<`name` UTF8, `spans` INT32, `errors` INT32>> | required | per-service counts in this fragment (a span without a string `service.name` counts under `""`); at most 64: the 64 with the most spans (ties: the smaller name), listed by name in UTF-8 byte order, then `services_truncated = true` |
| `services_truncated` | BOOLEAN | required | |
| `hours` | LIST<INT32> | required | the `spans` hour partitions (hours since the epoch) holding this fragment's spans, ascending, distinct; logical references survive compaction |

**Merging fragments** (at query time and at compaction): `min` of starts, `max` of ends,
sums of counts, per-service sums, union of `hours`; the root fields come from the fragment
that has them. If two fragments both claim a root, the one with the earlier
`root_start_unix_nano` wins, then the smaller span id (a trace with two parentless spans has
no single root; this rule makes the answer deterministic). Within one fragment the same
rule picks the root. The engine's `TraceSummary` (`start`, `end`, root service and name,
per-service counts) is this merged row; merged `services` lists are exact only when no
fragment was truncated.

**Duplicates across units.** A span stored by two flush units (a retried request split
differently, `contracts/BATCH.md` "Row key") is counted in both units' fragments, so merged
`span_count`, `error_count` and per-service counts can be too high, and `min`/`max` and the
root stay right. A reader that needs exact counts computes them from the de-duplicated spans;
compaction re-aggregating fragments from de-duplicated spans would remove the over-count
(proposed). Measured on the read-back corpus (`engine/storage/README.md`): 43 to 52 of 300
traces over-counted, all of them traces with a retried span in another unit.

## Compaction (settled and built 2026-11-19)

`compact/` merges the files of each table by the rules of `TABLES.md` ("Object keys":
`inputs16`, levels, precedence) and design/DECISIONS.md D30 (every output carries its inputs,
a step never deletes its outputs), with these differences (D68):

- **`spans` is merged per hour, never across hours.** The inputs of a merge are files of one
  hour of one day (one `…/day=D/hour=HH/` prefix), and so is its output: level 1 while the
  day is open, level 2 once it is closed (each hour of a closed day becomes its own level-2
  file). The output's key is `…/day=D/hour=HH/L{level}-h{HH}-{inputs16}-{hash8}.parquet` at
  both levels (`h{HH}`, never `d`). Rows equal on `(trace_id, span_id)` are one row: the input
  of higher precedence wins, and within one input the later row (so a merge of flush files
  equals one flush of their batches in admission order). The sort order, pages, statistics,
  bloom filter and index fragment are exactly flush's; row groups are cut by flush's rule at
  2 MiB of data instead of 16 MiB (within the caps above), so that a merge at the step budget
  fits an isolate (`engine/storage/README.md`, "Compaction of spans and logs").
- **`trace_index` is merged per day.** The rows of one `trace_id` in the inputs become one
  row, merged as "Merging fragments" says (sums, min and max, per-service sums, union of
  `hours`, the root by the rule there; when two fragments claim the same root span, which a span
  stored by two units does, the fragment of the later input supplies it, as the later write of
  a span wins); when the merged `services` list has more than 64
  entries it keeps the 64 with the most spans (ties: the smaller name), listed by name, and
  `services_truncated` is true. Fragments are not de-duplicated against spans: a span retried
  into two units stays counted twice, as when fragments are merged at query time, so a
  trace's extent, root and `hours` are the same before and after compaction. Row groups as for
  `spans` (2 MiB). Keys as `TABLES.md` (`L1-h{HH}`, `L2-d`; `inputs16` over this table's input
  keys only).
- **Spans and their `trace_index` are compacted independently.** Nothing pairs them: a
  fragment names hours (logical references that survive compaction), never files, and both
  tables are expired by each file's own `day`. A merge's inputs and outputs are of one table.
- **What a merge does not resolve.** A span id re-sent with a start in another hour lies in two
  hours' files, which are never merged together; a reader resolves it by precedence, and the
  ledger orders by precedence only files that overlap in time, so after a merge of one of the
  two hours the older copy can rank above the newer one. A sender that changes a span's start
  between retries is the only way to get there (a retried OTLP request carries the same start).

The per-step limits are the metric ones (`compact/`, `DEFAULT_POLICY`): at most 8 inputs and
10 MiB of input bytes, and the same step deadline.

## Index fragments

`FileEntry.index` for these tables (produced by `engine/storage`, read only by the engine),
compact JSON, one `rg` entry per row group in file order, and `foot` as for metrics
(`contracts/TABLES.md`, "The index fragment": offset and length of everything after the
last row group):

```
spans:       {"v":1,"rg":[{"rows":N,"off":N,"len":N,"min_name":S,"max_name":S,"min_ts":N,"max_ts":N,"min_dur":N,"max_dur":N,"bf":[N,N]},…],"foot":[N,N]}
trace_index: {"v":1,"rg":[{"rows":N,"off":N,"len":N,"min_tid":H,"max_tid":H,"min_ts":N,"max_ts":N,"bf":[N,N]},…],"foot":[N,N]}
```

- `bf` (added 2026-11-28, additively within version 1, COMPATIBILITY.md §3.2: unknown fields
  are ignored; design/DECISIONS.md D81): `[offset, length]` of the row group's `trace_id`
  Parquet bloom filter (header and bitset, exactly the column chunk's `bloom_filter_offset` and
  `bloom_filter_length`). The writer places each row group's filter right after its column
  chunks, so it lies between `off + len` and the next row group's `off` (for the last row group,
  at the start of `foot`). It is the only filter in those bytes. Absent when the row group has
  no filter (every file written before D81): a reader then reads the row group. A reader that
  fetches these bytes alone can tell, without the footer, that the row group cannot hold a trace
  id (`viz_q_tq_probe`), and must treat a filter it cannot parse, or did not fetch, as "may
  hold". Compaction writes `bf` exactly as flush does (the same writers).

- `spans`: `min_name`/`max_name` are the row group's smallest and largest `service_name` in
  byte order, a null counting as `""` (so the range is conservative); `min_ts`/`max_ts`
  bound `start_unix_nano`, `min_dur`/`max_dur` bound `duration_nano`.
- `trace_index`: `min_tid`/`max_tid` are the first and last row's `trace_id` as 32 lowercase
  hex digits; `min_ts` is the smallest `min_start_unix_nano`, `max_ts` the largest
  `max_end_unix_nano`.
- How trace by ID reads both tables (D81): the row groups whose id range (`trace_index`) and
  time hold the id are chosen from the fragments; their filters (`bf`) are fetched, one range
  each, and only the row groups whose filter may hold the id are fetched with the footer. A
  filter never makes an answer differ: it has no false negatives, and every row group without
  one is read.
- Integers are 64-bit; a JavaScript reader must not read them as numbers.

## Object keys (built, stage 2)

As in `TABLES.md`, with an hour level for `spans` (`dataKeyPrefix` in `contracts/ledger.ts`):

```
{cell}/data/spans/tenant={tenant}/day={YYYY-MM-DD}/hour={HH}/L{level}-…-{hash8}.parquet
{cell}/data/trace_index/tenant={tenant}/day={YYYY-MM-DD}/L{level}-…-{hash8}.parquet
```

The stream and compaction parts of the name follow `TABLES.md`, except that a `spans`
compaction output is named after its hour at both levels (`L1-h{HH}-…`, `L2-h{HH}-…`, under
`hour={HH}/`; section "Compaction"). A flush unit's `spans`
files and its `trace_index` files enter the ledger in one change, like a metric samples file
and its series file; retention expires both tables in one change, each file by its own `day`
(a span's start day; a fragment's first start), so a `trace_index` file can leave a day before
spans of its unit that started after midnight. The ledger admits a `spans` key only under the
hour that the file's `[minTs, maxTs]` lies in, and every key only under its tenant, table and
day. In the ledger (`FileEntry`), `minTs`/`maxTs` are milliseconds, the floor of the files'
nanosecond bounds (`contracts/engine.ts` `EncodedSignalFile`), and `PlanRequest` is in
milliseconds as for metrics.

## Reads (what the engine asks storage for)

`engine/traceql` exposes `plan(query, start, end)`, which returns, without touching data:

- the **time range** of span starts the query reads (search: the request's window; metrics:
  `[start, end)` aligned to the step);
- the **columns**: intrinsics and attributes (by scope and key; `.key` means span then
  resource) the query reads;
- a **span predicate**: a span that fails it can be dropped before evaluation, because it
  cannot change the result;
- a **trace predicate**: a trace none of whose spans satisfies it can be dropped whole;
- `full_traces`: whether evaluation needs every span of a candidate trace (structural
  operators, `span:childCount`, trace-level intrinsics without `trace_index`); then the span
  predicate is `true` and only the trace predicate prunes.

Predicates are trees of comparisons on single columns with `and`/`or`, conservative
(a reader may ignore any of them, or evaluate them on row-group statistics only). Results
must be identical with pruning on and off; the engine's property tests check this for its
in-memory source, and any storage reader must be tested the same way. The query path's reader
meets this within a margin (design/DECISIONS.md D62 (2), which fixed
design/reviews/signals-end-to-end.md M-1): a trace the answer names is evaluated over exactly its
spans that start inside the window widened by the tenant's `traceMarginMs` (2 h) on each side,
with pruning on or off. A trace longer than the margin is answered from its part inside it, the
same part every time; trace by ID without a time hint is bounded by all time, so it reads the
whole trace. The reader is behind `QUERY_SIGNALS`, on in production from #21 (D91).

## Ingest batch

`VZB1` signal 2 (`contracts/BATCH.md`, "Spans, signal 2"), settled 2026-11-19. `edge` decodes
OTLP/HTTP traces (protobuf and JSON, optionally gzip) into it; spans go to the tenant's
`{pool}/traces` shards (proposed, `BATCH.md` "Streams per signal").

## Iceberg publication (built 2026-11-19, design/DECISIONS.md D67)

The publisher (`publisher/`) publishes `spans` and `trace_index` as Iceberg v2 tables of their own,
one per cell, beside the metric tables (`{cell}/iceberg/spans/`, `{cell}/iceberg/trace_index/`):

- **Schema.** Every column of the files above, in file order and with the same nullability
  (`fixed[16]`/`fixed[8]` for ids, `timestamptz` for `start_time`, the maps with required string
  keys and required values, `events`, `links` and `services` lists of required structs, `hours` a
  list of required ints), preceded by the optional partition columns: `tenant` for both, `day`
  for `trace_index`. Neither is in the files; readers fill them from the partition tuple, as for
  metrics. The nested-set columns (proposed) are not in the schema.
- **Field ids** are pinned in `publisher/src/iceberg.ts` (`SIGNAL_DEFS`) and in
  `publisher/test/golden/formats/iceberg.signal-metadata.v1.json`: the files' columns 1..N in file
  order, then the partition columns, then every map key and value, list element and struct field.
  The files carry no field ids, so the tables set `schema.name-mapping.default`, which maps every
  field, nested ones included (`element`, `key`, `value`).
- **Partitions.** `spans`: `identity(tenant)` and `hour(start_time)` (partition field
  `start_time_hour`, hours since the epoch), the value of the file's `hour=HH` key level, which the
  ledger admits only under the hour its times lie in. `trace_index`: `identity(tenant)` and
  `identity(day)`, the key's day.
- **Statistics per file.** Row count and size; value and null counts for the required top-level
  primitive columns only; bounds for `start_unix_nano` and `start_time` (`spans`) and
  `min_start_unix_nano`/`max_end_unix_nano` (`trace_index`) from the ledger's millisecond bounds
  widened to the whole last millisecond; `service_name` (`spans`) and `trace_id` (`trace_index`)
  bounds and split offsets from the index fragment.
- A promoted attribute added later is an Iceberg schema change, which needs a publisher release
  that writes a new schema id (the current one refuses metadata whose schema it did not write).

## What stays proposed

- Re-aggregation of `trace_index` from de-duplicated spans (compaction merges fragments; it
  does not read spans). (Flush, compaction, the ledger's tables, retention, the object keys and
  Iceberg publication are built; the query reader and its pruning by index fragment are built
  behind `QUERY_SIGNALS` (D62), on in production from #21 (D91): see the status above.)
- Nested-set columns, per-tenant promotion, sampling weights, `with(extrapolate=true)`.
- The accept window for spans (`edge`'s default: start within 24 hours back and 5 minutes
  ahead) is a default, not a contract value.
