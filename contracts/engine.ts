/**
 * The JavaScript face of the Rust/WASM engine. The engine does no I/O: callers hand it
 * bytes and get bytes back. See contracts/BATCH.md and contracts/TABLES.md.
 *
 * Numbers across this boundary:
 * - Times going IN are Unix milliseconds as JS numbers (integers, exact below 2^53; the
 *   engine uses i64). Times in Prometheus-shaped RESULTS (`PromMatrix`, `PromVector`,
 *   `PromScalar`) are Unix seconds as floats, exactly as the Prometheus HTTP API returns.
 * - Sample values cross as raw bytes. A binding copies them into a `Float64Array` and
 *   nothing on the JS side may read an element and write it back: JavaScript engines can
 *   rewrite a NaN's payload, which would destroy staleness markers. Staleness is
 *   interpreted only inside the engine; query results never contain a marker.
 * - Traces and logs (added 2026-11-19, ABI 6 of `engine/wasm-query`): nanosecond times cross
 *   as `bigint` going in and as decimal STRINGS in results (a Unix nanosecond does not fit a
 *   JS number exactly). Trace ids cross as 16 raw bytes going in and as lowercase hex (search)
 *   or base64 (OTLP JSON) in results. Result shapes are the bodies of Tempo's and Loki's HTTP
 *   APIs; the engines write them as JSON text and an HTTP layer passes the text through
 *   unparsed (as for PromQL), so the types below describe text a client parses.
 */

import type { SignalTable, Table } from './ledger'

/** One Parquet file produced from a sealed segment. */
export interface EncodedFile {
  table: Table
  /** UTC day, `YYYY-MM-DD`. */
  day: string
  bytes: Uint8Array
  rows: number
  minTs: number
  maxTs: number
  /** Row-group index fragment for the ledger (opaque JSON string). */
  index: string
}

/**
 * One Parquet file of the span and log tables (contracts/TRACES.md, contracts/LOGS.md),
 * produced from a sealed segment of signal 2 or 3 batches by `SignalFlushEngine`, or from
 * files of one table and partition by `SignalMergeEngine` (compaction). Added 2026-11-19
 * (stage 2 of traces and logs); additive.
 *
 * `minTs`/`maxTs` are Unix MILLISECONDS, as for every `FileEntry` the ledger lists: the
 * floor of `minNs`/`maxNs`, so a plan's millisecond range overlaps the file exactly when its
 * nanosecond range does (`[a, b]` in ms covers `[a·10⁶, b·10⁶ + 999,999]` in ns). The exact
 * nanosecond bounds cross as decimal strings (a Unix nanosecond does not fit a JS number):
 *
 *   spans        smallest and largest `start_unix_nano`
 *   trace_index  smallest `min_start_unix_nano`, largest `max_end_unix_nano`
 *   logs         smallest and largest `ts`
 */
export interface EncodedSignalFile extends Omit<EncodedFile, 'table'> {
  table: SignalTable
  /** `spans` only: the UTC hour (0 to 23) of `day` that every row's start time falls in; null for the other tables. */
  hour: number | null
  minNs: string
  maxNs: string
}

/**
 * Flush of span and log batches (added 2026-11-19, ABI 3 of `engine/wasm`). Metrics are
 * unchanged: `Engine.encodeSegment` is still the only encoder of signal 1.
 */
export interface SignalFlushEngine {
  /**
   * A sealed segment's span batches (`VZB1` signal 2, sequence order) as `spans` files, one
   * per UTC hour of start time (hours ascending), then `trace_index` files, one per UTC day of
   * the fragments' first start. The later of two rows with one `(trace_id, span_id)` wins.
   * Throws for a batch that is not signal 2.
   */
  encodeSpans(batches: Uint8Array[]): EncodedSignalFile[]
  /**
   * A sealed segment's log-record batches (`VZB1` signal 3) as `logs` files, one per UTC day
   * of `ts`. Rows equal on `(stream_id, ts, line, metadata)` are one row. Throws for a batch
   * that is not signal 3.
   */
  encodeLogs(batches: Uint8Array[]): EncodedSignalFile[]
}

/**
 * Compaction of the span and log tables (contracts/TRACES.md "Compaction", contracts/LOGS.md
 * §4 "Compaction"; design/DECISIONS.md D68). Added 2026-11-19, ABI 4 of `engine/wasm`
 * (`viz_merge_signal_files`; ABI 3 lacks it). Additive: `Engine.mergeFiles` still merges the
 * metric tables only. An engine may lack this operation; compaction checks for it at run time
 * and then merges the metric tables only.
 */
export interface SignalMergeEngine {
  /**
   * Merge whole files of ONE table and ONE partition into one file with the table's schema,
   * sort order, page and statistics rules and a fresh index fragment. The partition is one UTC
   * hour of one day for `spans` and one UTC day for `trace_index` and `logs`. Inputs are given
   * in ascending precedence (contracts/ledger.ts `LiveFile`), and the later input wins:
   *
   *   spans        rows equal on `(trace_id, span_id)` are one row, the later input's
   *                (within one input, the later row)
   *   trace_index  the rows of one `trace_id` are one row, merged as TRACES.md "Merging
   *                fragments" merges fragments (the later input's root when two claim the
   *                same root span; at most 64 services, then `services_truncated`)
   *   logs         rows equal on `(stream_id, ts, line, metadata)` are one row, the later
   *                input's (within one input, the later row)
   *
   * The output is an `EncodedSignalFile` as `encodeSpans`/`encodeLogs` give one: `table` is
   * `table`, `hour` the partition's hour for `spans` (0 to 23) and null otherwise, `minNs`/`maxNs`
   * the exact nanosecond bounds and `minTs`/`maxTs` their floor in milliseconds. A `logs` output
   * carries its token filter inside the file, located by the fragment's `tok` (LOGS.md §6, D65),
   * unless it holds more than 524,288 distinct tokens.
   *
   * Limits. Output row groups are cut at 2 MiB of data (flush cuts at 16 MiB; both within the
   * contracts' caps). Inputs and output are held in memory, so the caller bounds the bytes it
   * passes in: compaction passes at most 8 files and 10 MiB a merge (compact/ `DEFAULT_POLICY`),
   * which for ordinary data peaked at 42 MiB (spans) and 45 MiB (logs) of WASM memory, measured locally,
   * not on Cloudflare (compact/README.md, "Memory"). Of the widest data that was tried one
   * shape takes at most 85 MiB, and all others at most 78.
   *
   * Errors. Throws, leaving the engine usable, for no inputs, inputs that hold no rows, a file
   * that is not of `table`, rows of more than one partition (two hours of `spans`, two days
   * otherwise) and an input that is not sorted. A `table` that is not a `SignalTable` is a
   * `RangeError`, thrown before the engine is called.
   */
  mergeSignalFiles(table: SignalTable, files: Uint8Array[]): EncodedSignalFile
}

/** Prometheus-style label matcher. */
export interface Matcher {
  name: string
  op: '=' | '!=' | '=~' | '!~'
  value: string
}

/** One series' samples, time-ordered, de-duplicated. */
export interface SeriesData {
  labels: Record<string, string>
  ts: Float64Array
  values: Float64Array
}

export interface ScanInput {
  /** Whole `metric_series` files for the range. Must include the series file that was written with each sample file. */
  seriesFiles: Uint8Array[]
  /** Whole `metric_samples` files for the range, in ascending precedence (`Plan.files` order; contracts/ledger.ts `LiveFile`): a later file wins a duplicate. */
  sampleFiles: Uint8Array[]
  /** `VZB1` batches from shard tails, in sequence order. */
  tailBatches: Uint8Array[]
}

export interface Engine {
  /**
   * Turn a sealed segment's batches (sequence order) into sorted Parquet files:
   * one `metric_samples` and one `metric_series` file per UTC day present.
   * Later batches win on duplicate `(series_id, ts)`.
   */
  encodeSegment(batches: Uint8Array[]): EncodedFile[]

  /**
   * Select series matching all matchers with samples in `[minTs, maxTs]`, merging lake
   * files and tail batches into one ordered, de-duplicated stream per series (tail wins).
   * A series that matches but has no sample in the range is not returned.
   */
  select(input: ScanInput, matchers: Matcher[], minTs: number, maxTs: number): SeriesData[]

  /**
   * Compaction: merge whole files of ONE table and one tenant-day into one file with the
   * same schema, sort order and row-group cap, and a fresh index fragment.
   *
   * `metric_samples`: rows with the same `(metric_name, series_id, ts)` collapse to one; the
   * row of the LATER file in `files` wins, so callers pass inputs in ascending precedence
   * (contracts/ledger.ts `LiveFile`). `metric_series`: rows with the same
   * `(metric_name, series_id)` collapse to one, with the labels of the later file, the
   * smallest `min_ts` and the largest `max_ts`. The output therefore holds exactly the
   * de-duplicated rows of its inputs: a `select` over the output (with the series file
   * merged from the matching series inputs) returns what it returned over the inputs.
   *
   * Throws for no rows, for inputs that are not sorted, and for rows of more than one UTC
   * day. The caller bounds the bytes it passes in: inputs and output are held in memory.
   */
  mergeFiles(table: Table, files: Uint8Array[]): EncodedFile

  /** Prometheus `query_range`. Returns the `data` object of the HTTP API response. */
  queryRange(input: ScanInput, promql: string, startMs: number, endMs: number, stepMs: number): PromMatrix

  /** Prometheus instant `query` at `timeMs`. A range selector gives a matrix; a string literal a string. */
  queryInstant(input: ScanInput, promql: string, timeMs: number): PromVector | PromScalar | PromMatrix | PromString

  /** Selectors in a query, so the caller knows what to fetch before evaluating. */
  selectors(promql: string, startMs: number, endMs: number, stepMs: number): { matchers: Matcher[]; minTs: number; maxTs: number }[]
}

export interface PromMatrix {
  resultType: 'matrix'
  result: { metric: Record<string, string>; values: [number, string][] }[]
}
export interface PromVector {
  resultType: 'vector'
  result: { metric: Record<string, string>; value: [number, string] }[]
}
export interface PromScalar {
  resultType: 'scalar'
  result: [number, string]
}
export interface PromString {
  resultType: 'string'
  result: [number, string]
}

// ─────────────────────────────── traces (contracts/TRACES.md) ───────────────────────────────
// Added 2026-11-19 with ABI 6 of engine/wasm-query. Additive: nothing above changed.

/** An OTLP `AnyValue` in the protobuf JSON mapping (64-bit integers as strings, NaN and ±Infinity as strings). */
export type OtlpAnyValue =
  | { stringValue: string }
  | { intValue: string }
  | { doubleValue: number | 'NaN' | 'Infinity' | '-Infinity' }
  | { boolValue: boolean }
  | { arrayValue: { values?: OtlpAnyValue[] } }
  | { kvlistValue: { values?: OtlpKeyValue[] } }
  | { bytesValue: string }
  | Record<string, never>
export interface OtlpKeyValue {
  key: string
  value: OtlpAnyValue
}

/** One span of a search result (`spanSets[].spans[]`): ids in lowercase hex, times as strings. */
export interface TempoSpan {
  spanID: string
  name?: string
  startTimeUnixNano: string
  durationNanos: string
  /** The fields the query reads, as Tempo echoes them. */
  attributes?: OtlpKeyValue[]
}
export interface TempoSpanSet {
  spans: TempoSpan[]
  /** Spans the spanset matched; `spans` holds at most `spss` of them. */
  matched: number
  /** Results of `by()`, `count()`, … of the pipeline. */
  attributes?: OtlpKeyValue[]
}
/** One trace of a search result. */
export interface TempoTraceSummary {
  /** Hex, without leading zeros (as Tempo prints it). */
  traceID: string
  rootServiceName?: string
  rootTraceName?: string
  startTimeUnixNano: string
  durationMs?: number
  /** The first spanset (Tempo's older field), and all of them. */
  spanSet?: TempoSpanSet
  spanSets?: TempoSpanSet[]
  serviceStats?: Record<string, { spanCount: number; errorCount?: number }>
}
/** Body of Tempo's `GET /api/search`. Most recent trace first. */
export interface TempoSearchResponse {
  traces: TempoTraceSummary[]
  /** What the engine inspected (empty fields left out). */
  metrics: { inspectedTraces?: number; inspectedSpans?: string }
}
/** Body of Tempo's `GET /api/metrics/query_range`. */
export interface TempoMetricsResponse {
  series: {
    /** Typed labels (`__name__` without `by`, `p` for quantiles, `__bucket` for histograms). */
    labels: OtlpKeyValue[]
    /** NaN samples are left out. */
    samples: { timestampMs: string; value: number }[]
  }[]
  metrics: { inspectedTraces?: number; inspectedSpans?: string }
}
/**
 * Body of Tempo's `GET /api/metrics/query` (instant): one number per series, beside its labels and
 * without a time, as Tempo 3.1.2 answers and Grafana reads it (observed, 2026-12-24). A series
 * whose number is NaN is left out. Tempo leaves out a `value` of 0 (protobuf's default); viz writes
 * it, which every reader of that form takes as the same.
 */
export interface TempoInstantMetricsResponse {
  series: { labels: OtlpKeyValue[]; value: number }[]
  metrics: { inspectedTraces?: number; inspectedSpans?: string }
}

export type OtlpSpanKind = 'SPAN_KIND_UNSPECIFIED' | 'SPAN_KIND_INTERNAL' | 'SPAN_KIND_SERVER' | 'SPAN_KIND_CLIENT' | 'SPAN_KIND_PRODUCER' | 'SPAN_KIND_CONSUMER'
/** An OTLP span in the protobuf JSON mapping: ids base64, enums by name, 64-bit integers as strings, empty fields left out. */
export interface OtlpSpan {
  traceId: string
  spanId: string
  traceState?: string
  parentSpanId?: string
  flags?: number
  name: string
  kind: OtlpSpanKind
  startTimeUnixNano: string
  endTimeUnixNano: string
  attributes?: OtlpKeyValue[]
  droppedAttributesCount?: number
  events?: { timeUnixNano: string; name: string; attributes?: OtlpKeyValue[] }[]
  droppedEventsCount?: number
  links?: { traceId: string; spanId: string; traceState?: string; attributes?: OtlpKeyValue[] }[]
  droppedLinksCount?: number
  status: { message?: string; code?: 'STATUS_CODE_OK' | 'STATUS_CODE_ERROR' }
}
/**
 * Body of Tempo's `GET /api/traces/<id>`: resource spans as `batches` (Tempo's "mostly
 * compatible" OpenTelemetry JSON), each resource once, its scopes in the order their first
 * span starts, spans in `(start, span id)` order. `/api/v2/traces/<id>` wraps it: `{ trace }`.
 */
export interface OtlpTrace {
  batches: { resource: { attributes?: OtlpKeyValue[] }; scopeSpans: { scope: { name?: string; version?: string; attributes?: OtlpKeyValue[] }; spans: OtlpSpan[] }[] }[]
}
/** Body of `GET /api/search/tags` (v1). */
export interface TempoTagNames {
  tagNames: string[]
  metrics: Record<string, string>
}
/** Body of `GET /api/v2/search/tags`. */
export interface TempoTagScopes {
  scopes: { name: 'resource' | 'span' | 'intrinsic' | 'event' | 'link' | 'instrumentation'; tags: string[] }[]
  metrics: Record<string, string>
}
/** Body of `GET /api/search/tag/<tag>/values` (v1: strings) and `/api/v2/search/tag/<tag>/values` (typed). */
export interface TempoTagValues {
  tagValues: string[] | { type: 'string' | 'int' | 'float' | 'bool' | 'keyword'; value: string }[]
  metrics: Record<string, string>
}

// ──────────────────────────────── logs (contracts/LOGS.md) ────────────────────────────────

/** Loki's `stats` object, in its documented shape; the fields this engine does not know are 0. */
export interface LokiStats {
  summary: { bytesProcessedPerSecond: number; linesProcessedPerSecond: number; totalBytesProcessed: number; totalLinesProcessed: number; execTime: number; queueTime: number; totalEntriesReturned: number }
  querier: { store: Record<string, unknown> }
  ingester: Record<string, unknown>
}
/**
 * The `data` object of Loki's `GET /loki/api/v1/query_range` and `/query`. Streams: entries
 * as `[nanoseconds as a string, line]`; matrix and vector: Prometheus' shapes (times in
 * seconds, values as strings).
 */
export type LokiData =
  | { resultType: 'streams'; result: { stream: Record<string, string>; values: [string, string][] }[]; stats: LokiStats }
  | { resultType: 'matrix'; result: { metric: Record<string, string>; values: [number, string][] }[]; stats: LokiStats }
  | { resultType: 'vector'; result: { metric: Record<string, string>; value: [number, string] }[]; stats: LokiStats }
  | { resultType: 'scalar'; result: [number, string]; stats: LokiStats }
/** The `data` of `/loki/api/v1/labels` and `/label/<name>/values` (sorted by UTF-8 bytes, unique). */
export type LokiLabels = string[]
/** The `data` of `/loki/api/v1/series`: the label sets of the matching streams, sorted. */
export type LokiSeries = Record<string, string>[]

// ─────────────────────── the plan of a trace or log query (D110) ───────────────────────

/**
 * What viz-query's `/api/v1/plan` answers for a TraceQL or LogQL query (`lang=traceql` or
 * `lang=logql`; without `lang` the query is PromQL and the answer is `query/src/coordinator.ts`
 * `QueryPlan`): what the query returns, what it would read, and the refusal it would get before
 * anything is fetched. It comes from the ledger's file list and the files' index fragments. No data
 * file and no shard is read, so what is not flushed yet is not in the numbers.
 */
export interface SignalPlan {
  lang: 'traceql' | 'logql'
  /** `traces`: a TraceQL search. `lines`: a LogQL log query. `numbers`: a metrics query in either language. */
  returns: 'traces' | 'lines' | 'numbers'
  ledgerVersion: number
  filesListed: number
  filesSkipped: number
  filesToRead: number
  bytesToRead: number
  /**
   * Rows (spans or log lines) the query is sure to hold: those of the row groups wholly inside its
   * range. `max_spans` and `max_log_rows` are checked against this number before anything is fetched.
   */
  rowsAtLeast: number
  /** Rows of every row group to read: the query holds at most these and the unflushed ones. Null when `partial`. */
  rowsAtMost: number | null
  /**
   * How many rows one query may hold: `max_spans` or `max_log_rows` as it is for this tenant. A query with
   * `rowsAtLeast` above it is refused; one with `rowsAtMost` up to it is within it as far as its data is in
   * files; between the two, or without a `rowsAtMost`, it is known when the query reads.
   */
  rowsLimit: number
  /**
   * True for a query that needs whole traces (a search, and metrics that are not span-local). Which
   * span files it reads depends on the traces it finds, so the numbers cover the trace index around
   * the range and the span files of the range; what its traces have outside the range comes on top.
   */
  partial: boolean
  /**
   * The refusal these numbers alone are sure to bring the query, or null. A query with none here can
   * still be refused for what is not known before it reads: the unflushed rows, the bytes its rows
   * take decoded and, when `partial`, its traces' spans outside the range.
   */
  refusal: { errorType: string; error: string } | null
}

// ─────────────────── the engine's span and log operations (ABI 6; 7, 8, 9 and 10 additive) ───────────────────

/** How to read one file, from its index fragment: skip it, whole, or these `[offset, length]` byte ranges (footer and row groups). */
export interface SignalFilePlan {
  /** Rows of the row groups chosen; null when the fragment does not parse (read whole). */
  rows: number | null
  read: 'skip' | 'whole' | [number, number][]
  /**
   * ABI 9 (D81), `tqFilePlan` with a trace id only: the `[offset, length]` of the chosen row
   * groups' `trace_id` bloom filters that the file's fragment names (`contracts/TRACES.md`, "Index
   * fragments", `bf`). Fetch them and pass them to `tqProbe` to drop the groups that cannot hold
   * the id; absent or empty, nothing is to be probed and `read` stands. ABI 11: ranges less than
   * the plan's gap apart are joined (review of D81 m-3: few, coalesced reads), so a range may
   * hold several filters and the bytes between them; `tqProbe` finds each filter inside them.
   */
  bloom?: [number, number][]
  /** ABI 9 (D81), `tqProbe` only: the row groups its bloom filters ruled out. */
  skipped?: number
  /**
   * ABI 9 (D81), `tqFilePlan('spans', …)` and `lqFilePlan`: of `rows`, those a call cut to the
   * same range is sure to hold (the row groups wholly inside it; logs: holding only streams a
   * selector admits). A lower bound of what the engine counts against `maxSpans`/`maxRows`, so a
   * check before any fetch refuses on it only what the engine would refuse.
   */
  certain?: number
  /**
   * ABI 10 (D81), `tqFilePlan('trace_index', …)`; ABI 11 also `tqFilePlan('spans', …)`: each
   * chosen row group's `[offset, length]` and the footer's (everything after the last row group).
   * Any subset of `groups`, read with `foot` as a sparse file container, is a file the extent and
   * span calls read (its other groups absent), so a reader may hand a file larger than a wave over
   * a few groups at a time (`tqExtentAdd`, `tqSpansAdd`).
   */
  groups?: [number, number][]
  foot?: [number, number]
}

/**
 * What a TraceQL query reads (`tqPlan`). Nanosecond times as decimal strings.
 *
 * The text of a TraceQL or LogQL query has the limit of a PromQL one, `maxQueryBytes` (16 KiB unless
 * set lower): past it, every operation that takes one refuses with `execution` and the limit
 * `max_query_bytes`, before it parses it. 16 KiB is the most for these two whatever is set.
 */
export interface TraceReadPlan {
  /** Every span of each candidate trace must be read (search; metrics that are not span-local). */
  complete: boolean
  /** Span starts (metrics) or trace extents (search) that matter: `[lo, hi]`, inclusive. */
  lo: string
  hi: string
  /** Metrics: the request as Tempo's query frontend aligns it. */
  start?: string
  end?: string
  step?: string
}

/** What a LogQL query reads (`lqPlan`): one entry per selector, `[start, end)` in nanoseconds. */
export interface LogReadPlan {
  metric: boolean
  selectors: { matchers: Matcher[]; start: string; end: string }[]
}

/**
 * What a span or log call may hold, and (traces) which spans are its data (D62; ABI 7 of
 * `engine/wasm-query`, 2026-11-19, additive: an optional last argument; ABI 8, the same day,
 * widened what `maxBytes` counts and gave it to `lqLabels`: design/reviews/signals-end-to-end-r2.md
 * R2-M1, R2-M2).
 * `maxBytes`: the bytes one call may hold, as the engine counts them, charged as each thing is
 * made and refused BEFORE the thing that would pass it is built, never after: decoded rows (a
 * resource once per distinct resource of the call); what the evaluation derives from them as it
 * grows (trace extents and the ids the margin needs, TraceQL metric series with every point and
 * histogram bucket, one output series per quantile or bucket, tag-name and tag-value sets, LogQL
 * series and the label sets `regexp`, `label_format` and the other stages make, the streams, names
 * and values of the label calls); and the answer, four times its length, before it is written.
 * Past it an `execution` error whose limit is `max_decoded_bytes`. The charge is the engine's
 * estimate, set at or above measured growth; what one row or value takes before it is charged,
 * and the call's inputs, are not part of it (`engine/wasm-query/README.md`, "Memory"). Default:
 * the engine's (32 MiB). `bound`: a span whose start lies outside `[lo, hi]` (nanoseconds,
 * inclusive) is not part of the call's data and is dropped before de-duplication; `tqExtent`
 * counts only fragments that overlap it and tail spans that start in it, and cuts the hull,
 * ranges and hours to it. Default: all time. Calls without spans ignore `bound`.
 */
export interface SignalBudget {
  maxBytes?: number
  bound?: { lo: bigint; hi: bigint }
  /**
   * ABI 9 (D81), `tqSearch`, `tqMetrics` and `tqTrace`: when given, a span is part of the call's
   * data only if it also starts inside one of these (inclusive nanoseconds): the `ranges` a
   * `tqExtent` gave. Every span of a trace it found that starts inside `bound` starts inside one
   * of them, so the answer is the same; spans of other traces in the same row groups are passed
   * over, not held, and not counted against `maxSpans`.
   */
  ranges?: { lo: bigint; hi: bigint }[]
}

/**
 * The span and log half of the read path's engine. Files are whole Parquet files or the byte
 * ranges a `SignalFilePlan` read (a sparse file container), passed in ascending precedence
 * (`contracts/ledger.ts` `LiveFile`); tail batches are `VZB1` signal 2 (spans) or 3 (logs)
 * in sequence order, after the files. The later of two rows with one row key wins
 * (`contracts/BATCH.md`). `maxSpans`/`maxRows` bound the rows HELD, never the rows decoded: a
 * span outside `bound`, a span of another trace than the one `tqTrace` asks for, a span that
 * starts outside a tag call's `[lo, hi]`, and a log row no selector reads are read and passed
 * over, not held and not counted. `budget.maxBytes` bounds the bytes of what is held, derived
 * and answered (`SignalBudget`). Past either, an `execution` error naming the limit. Errors are
 * typed as for PromQL (`bad_data`, `execution`, `unsupported`, `internal`).
 */
export interface SignalEngine {
  tqPlan(kind: 'search' | 'range' | 'instant', query: string, startNs: bigint, endNs: bigint, stepNs: bigint): TraceReadPlan
  /**
   * Row groups of `spans` files whose span starts overlap `[lo, hi]`, or of `trace_index` files
   * whose fragments do (and hold `traceId`). With `ranges` (`spans`; ABI 8), only row groups that
   * also overlap one of them: the `ranges` a `tqExtent` gave (inclusive nanoseconds).
   */
  tqFilePlan(table: 'spans' | 'trace_index', indexes: string[], lo: bigint, hi: bigint, traceId?: Uint8Array, ranges?: { lo: bigint; hi: bigint }[]): SignalFilePlan[]
  /**
   * ABI 9 (D81): `tqFilePlan`'s plans for the same arguments, without the row groups whose
   * `trace_id` bloom filter says `traceId` is not there. `blooms[i]` is file i's bytes at the
   * ranges its plan's `bloom` listed, as a sparse file container (empty: none read). A group whose
   * fragment names no filter, whose filter was not handed over or does not parse, stays: the
   * filter only saves reads (no false negatives), and the answer is the same with or without it.
   */
  tqProbe(table: 'spans' | 'trace_index', indexes: string[], lo: bigint, hi: bigint, traceId: Uint8Array, ranges: { lo: bigint; hi: bigint }[] | undefined, blooms: Uint8Array[]): SignalFilePlan[]
  /**
   * The traces overlapping `[lo, hi]` (or `traceId`) from `trace_index` files and the tail: how
   * many, their hull, the `spans` hours holding them, and (ABI 8) `ranges`: their fragments'
   * extents and tail spans, merged, ascending, disjoint and cut to `bound`, at most 256 (the
   * closest are joined beyond that). Every span of a found trace that starts inside `bound`
   * starts inside one of `ranges`, so a reader that plans `spans` by them (`tqFilePlan`) reads
   * every such span and not the hull's other units. A trace is found when its extent, merged over
   * every fragment and tail span inside `bound`, overlaps `[lo, hi]`; the call holds the traces
   * with a piece in `[lo, hi]` and the ids of those with a piece after it, not every trace of
   * `bound`. `ranges` is absent from an engine before ABI 8 (read the hull).
   */
  tqExtent(indexFiles: Uint8Array[], tailBatches: Uint8Array[], lo: bigint, hi: bigint, traceId?: Uint8Array, budget?: SignalBudget): { traces: number; lo?: string; hi?: string; hours: number[]; ranges?: [string, string][] }
  /**
   * ABI 10 (D81, D62 follow-up 2): `tqExtent` with its `trace_index` files handed in waves, so a
   * search need not hold its bound's `trace_index` at once. `tqExtentNew` reads the tail and keeps
   * a session in the engine instance; `tqExtentAdd` runs files (whole, or the row groups a plan
   * read) through pass `pass`: 1, the traces with a piece in `[lo, hi]` and the ids of those with
   * a piece after it (needs the pieces that end at or after `lo`); 2, those with a piece wholly
   * before `[lo, hi]` and one after it (the pieces that end before `lo`; left out only when
   * `after` is 0); 3, the hull, hours and ranges of the traces found (every piece of `bound`; left
   * out only when `found` is 0). Passes go forward only; moving on runs the tail through the next
   * pass. `tqExtentEnd` gives what `tqExtent` gives over every file added, the same answer
   * whatever the order of the files or how they were cut into waves, and ends the session; it is
   * refused when a pass that had work was not run. An error ends the session; `tqExtentFree` ends
   * one quietly (call it in `finally`). `budget.maxBytes` bounds what the session holds over all
   * its calls. An instance keeps at most 64 sessions and never drops a live one: a 65th
   * `tqExtentNew` is refused (`SessionsFull`, retryable; review of D81 r2, N-2).
   */
  tqExtentNew(tailBatches: Uint8Array[], lo: bigint, hi: bigint, traceId?: Uint8Array, budget?: SignalBudget): number
  tqExtentAdd(handle: number, pass: 1 | 2 | 3, indexFiles: Uint8Array[]): { found: number; after: number; peakBytes: number }
  tqExtentEnd(handle: number): { traces: number; lo?: string; hi?: string; hours: number[]; ranges?: [string, string][] }
  tqExtentFree(handle: number): void
  /**
   * ABI 11 (D81, review of D81: the span round at volume): `tqSearch` or `tqMetrics` with their
   * span files handed in waves, so a search need not hold the found traces' span files at once.
   * `tqSpansNew` takes the call and keeps a session in the engine instance; `tqSpansAdd` reads
   * files (whole, or the row groups a plan read) in the order `tqSearch` would take them, and keeps
   * only the spans that are part of the data (inside the bound and the ranges), de-duplicated as
   * they come (a later file wins); `tqSpansEnd` reads the tail and answers what `tqSearch` or
   * `tqMetrics` answers over every file added then the tail, and ends the session. `budget`
   * bounds what the session holds over all its calls; `peakBytes` is what it holds at most so
   * far. An error ends the session; `tqSpansFree` ends one quietly (call it in `finally`). An
   * instance keeps at most 64 sessions of each kind and never drops a live one: a 65th
   * `tqSpansNew` is refused (`SessionsFull`, retryable; review of D81 r2, N-2).
   */
  tqSpansNew(call: { search: { query: string; limit: number; spss: number; startNs: bigint; endNs: bigint; maxSpans: number } } | { metrics: { query: string; instant: boolean; startNs: bigint; endNs: bigint; stepNs: bigint; maxSpans: number; maxSeries: number; maxPoints: number } }, budget?: SignalBudget): number
  tqSpansAdd(handle: number, spanFiles: Uint8Array[]): { spans: number; peakBytes: number }
  tqSpansEnd(handle: number, tailBatches: Uint8Array[]): { json: string; spans: number; traces: number }
  tqSpansFree(handle: number): void
  tqSearch(spanFiles: Uint8Array[], tailBatches: Uint8Array[], query: string, req: { limit: number; spss: number; startNs: bigint; endNs: bigint; maxSpans: number }, budget?: SignalBudget): { json: string; spans: number; traces: number }
  /** `json` is `TempoMetricsResponse`, or with `instant` `TempoInstantMetricsResponse`. */
  tqMetrics(spanFiles: Uint8Array[], tailBatches: Uint8Array[], query: string, req: { instant: boolean; startNs: bigint; endNs: bigint; stepNs: bigint; maxSpans: number; maxSeries: number; maxPoints: number }, budget?: SignalBudget): { json: string; spans: number; traces: number }
  /**
   * `json` is `OtlpTrace` (v1) or `{ trace: OtlpTrace }` (v2); null when no span of the trace was
   * read. `maxSpans` bounds the trace's spans held (ABI 8; before, every span of the row groups
   * read counted); `spans` is every span decoded, other traces' included.
   */
  tqTrace(spanFiles: Uint8Array[], tailBatches: Uint8Array[], traceId: Uint8Array, version: 1 | 2, maxSpans: number, budget?: SignalBudget): { json: string | null; spans: number }
  /**
   * Tag names of the spans that start in `[lo, hi]`; `maxSpans` bounds those spans counted (ABI 8).
   * ABI 12: each span is reduced to its set of names as it is read, so the budget holds a set id a
   * span and each distinct set once, not the spans.
   */
  tqTags(spanFiles: Uint8Array[], tailBatches: Uint8Array[], version: 1 | 2, scope: string, lo: bigint, hi: bigint, limit: number, maxSpans: number, budget?: SignalBudget): string
  /**
   * Values of `tag` on the spans that start in `[lo, hi]`; the set of values is charged as it grows
   * (ABI 8). ABI 12: without `q`, as tag names (a set id a span); with `q`, the spans are held, to
   * match the filter against whole traces.
   */
  tqTagValues(spanFiles: Uint8Array[], tailBatches: Uint8Array[], version: 1 | 2, tag: string, q: string, lo: bigint, hi: bigint, limit: number, maxSpans: number, budget?: SignalBudget): string
  lqPlan(kind: 'range' | 'instant', query: string, startNs: bigint, endNs: bigint, stepNs: bigint): LogReadPlan
  lqFilePlan(indexes: string[], selectors: LogReadPlan['selectors']): SignalFilePlan[]
  /** `json` is `LokiData`. */
  lqQuery(logFiles: Uint8Array[], tailBatches: Uint8Array[], query: string, req: { kind: 'range' | 'instant'; startNs: bigint; endNs: bigint; stepNs: bigint; limit: number; direction: 'forward' | 'backward'; maxRows: number; maxSeries: number; maxSteps: number }, budget?: SignalBudget): { json: string; rows: number }
  /**
   * `json` is `LokiLabels` (names, values of `name`) or `LokiSeries`. Streams from fragments that
   * list them, from the files given whole or in part, and from the tail. `budget.maxBytes` (ABI
   * 8; before, nothing was counted) bounds the label texts read, the distinct streams, names or
   * values held, and the answer: past it `max_decoded_bytes`, never a shortened list (Loki's API
   * documents no `limit` for these calls). `bound` is ignored.
   */
  lqLabels(kind: 'names' | 'values' | 'series', name: string, selectors: string[], startNs: bigint, endNs: bigint, fragments: string[], logFiles: Uint8Array[], tailBatches: Uint8Array[], budget?: SignalBudget): string
}
