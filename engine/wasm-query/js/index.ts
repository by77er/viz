/**
 * The JavaScript binding of the viz QUERY engine: the query half of `contracts/engine.ts`
 * (`selectors`/`plan`, `queryRange`, `queryInstant`, `select`), the metadata calls and
 * file pruning, over the C ABI documented in `../src/lib.rs`.
 *
 * Number rules (contracts/engine.ts):
 *  - Times going in must be integers (Unix milliseconds). A fractional or NaN time is
 *    refused, never rounded. They cross as i64, written into the request buffer.
 *  - Sample values never pass through JavaScript arithmetic. Query results are JSON
 *    produced inside the engine, with values as Prometheus-formatted strings; `select`
 *    copies raw bytes from WASM memory into a `Float64Array`'s backing buffer.
 *  - Limits are passed with every call. Nothing is configured on the instance.
 *
 * Memory: a request (files and batches included) is written straight into WASM linear
 * memory, one copy per input buffer; results are copied out once and the WASM side is
 * freed before returning. Linear memory never shrinks, so `memoryBytes()` is the
 * instance's high-water mark; `reset()` drops the instance so the memory can be reclaimed.
 *
 * A trap (the Rust side is built with panic=abort) leaves an instance in an unknown state.
 * The binding then drops the instance and creates a fresh one for the next call.
 */
import type { LogReadPlan, Matcher, PromMatrix, PromScalar, PromString, PromVector, ScanInput, SeriesData, SignalBudget, SignalEngine, SignalFilePlan, TraceReadPlan } from '../../../contracts/engine'

export const ABI_VERSION = 13

/** Bounds on one query (`engine/query` `Limits`, plus the step cap of `viz-promql`). */
export interface QueryLimits {
  /** Samples loaded from storage, summed over every selector of the query. */
  maxSamples: number
  /** Series loaded from storage, summed over every selector. */
  maxSeries: number
  /** Points in the result. */
  maxOutputPoints: number
  /** For any one selector: series times evaluation steps (the evaluator's grid). */
  maxStepPoints: number
  /** Length of the query text in bytes. */
  maxQueryBytes: number
  /** Nesting depth of the expression. */
  maxDepth: number
  /** Steps of a range query (Prometheus: 11,000). Exceeding it is `bad_data`. */
  maxSteps: number
}

/** The engine's own defaults (`engine/query/src/limits.rs`), sized for a 128 MB isolate. */
export const DEFAULT_LIMITS: QueryLimits = {
  maxSamples: 2_000_000,
  maxSeries: 20_000,
  maxOutputPoints: 500_000,
  maxStepPoints: 1_000_000,
  maxQueryBytes: 16 * 1024,
  maxDepth: 100,
  maxSteps: 11_000,
}

export type ErrorType = 'bad_data' | 'execution' | 'unsupported' | 'internal'

/** An error the engine reported, with the Prometheus `errorType`. */
export class QueryError extends Error {
  override name = 'QueryError'
  readonly errorType: ErrorType
  /** Set when a limit was exceeded: its name (`max_samples`, …), its value and the number reached. */
  readonly limit?: { name: string; max: number; reached: number }
  constructor(errorType: ErrorType, message: string, limit?: { name: string; max: number; reached: number }) {
    super(message)
    this.errorType = errorType
    this.limit = limit
  }
}

/**
 * An engine session (ABI 10 extent, ABI 11 spans) was lost: the instance it lived in was replaced
 * (another call trapped, or the instance was reset) while the query waited between waves.
 * Nothing was answered; the query may be retried as it is (the caller answers 503).
 */
export class SessionLost extends QueryError {
  override name = 'SessionLost'
  constructor(what: string) {
    super('internal', `engine: the ${what} session was lost (the engine instance was replaced while the query waited between waves); retry the query`)
  }
}

/**
 * An engine session (ABI 10 extent, ABI 11 spans) was not opened: the instance already keeps
 * `MAX_ENGINE_SESSIONS` of that kind, and none is dropped to make room (review of D81 r2, N-2).
 * Nothing was answered; the query may be retried as it is (the caller answers 503).
 */
export class SessionsFull extends QueryError {
  override name = 'SessionsFull'
  constructor(what: string) {
    super('internal', `engine: ${MAX_ENGINE_SESSIONS} ${what} sessions are open in this instance; retry the query`)
  }
}

/** Sessions of each kind an engine instance keeps at once (`traces.rs` `MAX_EXTENTS`). */
export const MAX_ENGINE_SESSIONS = 64

/** The message prefix of `EngineLoadError` (it survives an RPC boundary as text). */
export const ENGINE_LOAD_PREFIX = 'engine: the WebAssembly module did not load'

/**
 * The module could not be instantiated (or is not the ABI this binding speaks). Not a
 * query's fault and not transient: retrying in the same deployment cannot help.
 */
export class EngineLoadError extends Error {
  override name = 'EngineLoadError'
  constructor(cause: string) {
    super(`${ENGINE_LOAD_PREFIX}: ${cause}`)
  }
}

/** What a query read (design §6.5). */
export interface QueryStats {
  /** Calls the evaluator made to storage. */
  selects: number
  series: number
  samples: number
  outputPoints: number
}

/** One thing to fetch: every sample of every series matching `matchers` in `[minTs, maxTs]`. */
export interface FetchRange {
  matchers: Matcher[]
  minTs: number
  maxTs: number
}

export type InstantData = PromVector | PromScalar | PromMatrix | PromString

/** How a query is executed (`engine/query` `split_plan`). */
export type SplitPlan = { split: true; fragments: number; without: string[] } | { split: false; reason: string }

/** Where a split query is evaluated: a range query, or an instant query at `time`. */
export type Grid = { start: number; end: number; step: number } | { time: number }

/** What one leaf may hold and load: its share of the query's budget. */
export interface LeafBudget {
  samples: number
  series: number
  stepPoints: number
  /** What the label sets of the part's series may take, counted as `labelBytes` of a `ReadPlan` is. */
  labelBytes: number
}

/** A reader's rows of one part, as one `VZB1` batch (empty: no rows). */
export interface Extract {
  batch: Uint8Array
  rows: number
  series: number
  /** The part's series whose `series_id` is in another part's range (their key leaves out a label they carry). */
  strays: number
  /**
   * ABI 5: series some range selects whose `series_id` is in this part's range but whose key is
   * another part's (another part's strays). With series files read by the part's id range, no
   * part can see its own strays; if no part has a foreign series, there are none.
   */
  foreign: number
}

/** The fixed header of a leaf's answer (`engine/query` `LeafOutput`). */
export interface LeafSummary {
  status: 'ok' | 'error' | 'aborted'
  /** Distinct samples and series the leaf held. */
  gatheredSamples: number
  gatheredSeries: number
  /** Samples and series its selects loaded. */
  loadedSamples: number
  loadedSeries: number
}

/** Bounds on a cardinality report (exact counting; above a cap the report is refused). */
export interface CardinalityCaps {
  maxSeries: number
  maxPairs: number
}

/** Read the fixed header of a leaf's answer without a call into the module. */
export function leafSummary(answer: Uint8Array): LeafSummary {
  if (answer.byteLength < 37 || answer[0] !== 0x56 || answer[1] !== 0x5a || answer[2] !== 0x4c || answer[3] !== 0x31) throw new RangeError('engine: not a leaf answer')
  const dv = new DataView(answer.buffer, answer.byteOffset, answer.byteLength)
  const n = (i: number): number => Number(dv.getBigUint64(5 + 8 * i, true))
  const status = answer[4] === 0 ? 'ok' : answer[4] === 1 ? 'error' : 'aborted'
  return { status, gatheredSamples: n(0), gatheredSeries: n(1), loadedSamples: n(2), loadedSeries: n(3) }
}

/**
 * How to read one file (`engine/query` `FilePlan`): skip it, read it whole, or range-read
 * these `[offset, length]` byte ranges (its footer and the row groups needed; sorted,
 * disjoint) and hand the engine `sparseFile(size, …)` of them.
 */
export type FileRead = 'skip' | 'whole' | [number, number][]

export interface FilePlan {
  /** Upper bound on the rows the reads decode from the file; null when its fragment does not parse. */
  rows: number | null
  read: FileRead
}

/** `samplePlan`'s answer. */
export interface ReadPlan {
  /** Series the reads select (summed over reads, per file in their window): exact for the lake. */
  series: number
  /** The same for each read. */
  perRead: number[]
  /**
   * What the label sets of the series selected take where they are held, each series once: their text
   * and 40 bytes a label (`engine/query` `split::label_bytes`). Null when every read selects by a
   * metric's name alone: no label set was read then.
   */
  labelBytes: number | null
  /** `countedPlan` only (else null): the stored samples the reads certainly load from `files` (their `rows` say at most how many). */
  sure: number | null
  files: FilePlan[]
  /**
   * `samplePlan` only, when every read selects by more than a name: a batch of exactly the selected
   * series (rows at a time no read covers). Evaluate with it FIRST among the tail batches and no
   * series files: same answer, without resolving the series again or holding the series files.
   */
  carrier: Uint8Array | null
}

/** What the limits will say of a query, told before it runs (`engine/query` `foresee`). */
export interface Foresight {
  /** The error the query would get, as evaluation would word it, or null. */
  refusal: { errorType: string; error: string } | null
  /** Limits it may pass, a sentence each: only reading the samples would tell. */
  warnings: string[]
}

/** Ranges less than this many bytes apart are read as one (contracts/TABLES.md, "Reading part of a file"). */
export const RANGE_GAP = 64 << 10

/** Bytes a plan reads of a file of `size` bytes. */
export function planBytes(p: FilePlan, size: number): number {
  return p.read === 'skip' ? 0 : p.read === 'whole' ? size : p.read.reduce((a, r) => a + r[1], 0)
}

const SPARSE_MAGIC = [0x56, 0x5a, 0x53, 0x31] // "VZS1"

/**
 * A sparse file container (`engine/storage` `sparse`): the `segments` of a file of `size`
 * bytes, each at its offset, as the engine takes a file it has only part of. Segments must
 * be sorted and disjoint (as `FileRead` ranges are); the engine checks.
 */
export function sparseFile(size: number, segments: { offset: number; bytes: Uint8Array }[]): Uint8Array {
  const data = segments.reduce((a, s) => a + s.bytes.byteLength, 0)
  const out = new Uint8Array(16 + 16 * segments.length + data)
  const dv = new DataView(out.buffer)
  out.set(SPARSE_MAGIC, 0)
  dv.setBigUint64(4, BigInt(size), true)
  dv.setUint32(12, segments.length, true)
  let at = 16
  for (const s of segments) {
    dv.setBigUint64(at, BigInt(s.offset), true)
    dv.setBigUint64(at + 8, BigInt(s.bytes.byteLength), true)
    at += 16
  }
  for (const s of segments) {
    out.set(s.bytes, at)
    at += s.bytes.byteLength
  }
  return out
}

/**
 * What a span or log call may hold (`contracts/engine.ts` `SignalBudget`; ABI 7, widened in ABI 8).
 * Counted by the engine as each thing is made, and refused before the thing that would pass it:
 * per row a fixed overhead and the length of every string it holds, a span's resource once per
 * distinct resource of the call, what the evaluation derives (series and their points, histogram
 * buckets, label sets, tag values, extents), and the answer before it is written (`../src/sigfiles.rs` `Mem`).
 */
export type { SignalBudget }

/** The default of `SignalBudget.maxBytes` (query/src/config.ts `maxDecodedBytes` sets the Worker's). */
export const DEFAULT_SIGNAL_BYTES = 32 << 20

/** The PromQL operations and, since ABI 6, the span and log ones (`contracts/engine.ts` `SignalEngine`, as declared there: ABI 7 added `SignalBudget`, ABI 8 gave it to `lqLabels`, and `ranges` to `tqExtent` and `tqFilePlan`; ABI 9 added `tqProbe` and `bloom` to `tqFilePlan`'s plans; ABI 10 the extent session, `tqExtentNew`, `tqExtentAdd`, `tqExtentEnd`, `tqExtentFree`; ABI 11 the span session, `tqSpansNew`, `tqSpansAdd`, `tqSpansEnd`, `tqSpansFree`). */
export interface QueryEngine extends SignalEngine {
  /** What to fetch before evaluating: merged, clamped ranges. `startMs === endMs` plans an instant query. */
  plan(promql: string, startMs: number, endMs: number, stepMs: number, limits?: QueryLimits): FetchRange[]
  /** `contracts/engine.ts` `selectors`: one entry per selector, unmerged. */
  selectors(promql: string, startMs: number, endMs: number, stepMs: number, limits?: QueryLimits): FetchRange[]
  /** `contracts/engine.ts` `queryRange`: the parsed `data` object. */
  queryRange(input: ScanInput, promql: string, startMs: number, endMs: number, stepMs: number, limits?: QueryLimits): PromMatrix
  /** The same as the engine wrote it (JSON text of `data`), with what it read. An HTTP layer passes the text through unparsed. */
  queryRangeJson(input: ScanInput, promql: string, startMs: number, endMs: number, stepMs: number, limits?: QueryLimits): { json: string; stats: QueryStats }
  queryInstant(input: ScanInput, promql: string, timeMs: number, limits?: QueryLimits): InstantData
  queryInstantJson(input: ScanInput, promql: string, timeMs: number, limits?: QueryLimits): { json: string; stats: QueryStats }
  /** `contracts/engine.ts` `select`. */
  select(input: ScanInput, matchers: Matcher[], minTs: number, maxTs: number): SeriesData[]
  /** `match[]` strings to matchers. Anything but a bare, selective series selector is `bad_data`. */
  parseSelectors(selectors: string[]): Matcher[][]
  /** `/api/v1/labels`. `match` empty: every series. */
  labelNames(input: ScanInput, match: string[], minTs: number, maxTs: number, limits?: QueryLimits): string[]
  /** `/api/v1/label/<name>/values`. */
  labelValues(input: ScanInput, name: string, match: string[], minTs: number, maxTs: number, limits?: QueryLimits): string[]
  /** `/api/v1/series`. At least one `match`. */
  series(input: ScanInput, match: string[], minTs: number, maxTs: number, limits?: QueryLimits): Record<string, string>[]
  /**
   * For each index fragment (`FileEntry.index`): false if the file provably holds nothing
   * the ranges read and need not be fetched. Sound by `engine/query` `files_needed`.
   */
  filesNeeded(indexes: string[], ranges: FetchRange[]): boolean[]
  /**
   * For each index fragment: an upper bound on the rows the ranges decode from the file
   * (each row group once per range that may read it). 0 means skip the file; `null` that
   * the fragment does not parse, so the bound is unknown and the file must be read.
   */
  scanRows(indexes: string[], ranges: FetchRange[]): (number | null)[]
  /**
   * For each index fragment: how to read the file for `ranges` by name and time alone
   * (`engine/query` `file_plan`). For either table.
   */
  filePlan(indexes: string[], ranges: FetchRange[], gap?: number): FilePlan[]
  /**
   * Series-level pruning (`engine/query` `sample_plan`): resolve each read's matchers
   * against `seriesFiles` (whole or sparse), keep `part`'s series if given, and say how to
   * read each sample file (`indexes`: their fragments) so that only the footer and the row
   * groups holding a selected series are fetched. `series`: what the reads select. `pairs`:
   * for each sample file, the index in `seriesFiles` of the series file written with it
   * (null: unknown), so that it is planned for its own series only.
   */
  samplePlan(seriesFiles: Uint8Array[], indexes: string[], reads: FetchRange[], part?: { without: string[]; part: number; parts: number }, pairs?: (number | null)[], gap?: number): ReadPlan
  /**
   * `samplePlan` of a whole query that is only planned: with `sure`, which `foresee` judges,
   * and without a carrier.
   */
  countedPlan(seriesFiles: Uint8Array[], indexes: string[], reads: FetchRange[], pairs?: (number | null)[], gap?: number): ReadPlan
  /**
   * What `limits` will say of a query, from what `countedPlan` over its `selectors` knows: series
   * per selector, and how many samples are loaded at least (`sure`) and at most (the files' `rows`).
   */
  foresee(promql: string, startMs: number, endMs: number, stepMs: number, known: { series: number[]; least: number; most: number }, limits?: QueryLimits): Foresight
  /**
   * One split part's reads from the fragments alone (`engine/query` `part_plan`): the row
   * groups whose key range holds its `series_id` range. Enough for every series of the part
   * that carries none of the key's `without` labels; `samplePlan` with the part says what
   * the rest need.
   */
  partPlan(indexes: string[], ranges: FetchRange[], part: number, parts: number, gap?: number): FilePlan[]
  /** How a query is executed: split over leaves, or in one place and why. */
  splitPlan(promql: string, limits?: QueryLimits): SplitPlan
  /**
   * Reader: the rows of `part` of `parts` in the sample files (precedence order) for `ranges`. A part
   * whose label sets in these files take more than `labelBytes` is refused before anything is written:
   * a `QueryError` whose `limit` is `max_label_bytes`, with what they take in all.
   */
  extract(seriesFiles: Uint8Array[], sampleFiles: Uint8Array[], without: string[], part: number, parts: number, ranges: FetchRange[], labelBytes: number): Extract
  /** Coordinator: the tail batches cut by part, each part's in the input order. */
  splitTails(batches: Uint8Array[], without: string[], parts: number, ranges: FetchRange[]): Uint8Array[][]
  /** Leaf: start gathering a split's data. Returns a session handle kept in this instance. */
  gatherNew(ranges: FetchRange[], budget: LeafBudget): number
  /** Leaf: add an extract or a tail batch with its precedence (higher wins on equal timestamps). */
  gatherAdd(handle: number, rank: number, batch: Uint8Array): { aborted: boolean; samples: number; series: number }
  /** Leaf: evaluate the split's fragments; frees the session. Throws the refusal of a part whose label sets passed the budget (`max_label_bytes`). The answer goes to the coordinator as bytes. */
  gatherEval(handle: number, promql: string, grid: Grid, fragments: number, limits?: QueryLimits): Uint8Array
  /** Leaf: drop a session that will not be evaluated. */
  gatherFree(handle: number): void
  /** Coordinator: merge the leaves' answers and finish the query; the result as the engine wrote it. */
  mergeJson(answers: Uint8Array[], promql: string, grid: Grid, limits?: QueryLimits): { json: string; stats: QueryStats }
  /** Cardinality: one part's summary of `metric_series` files and tail batches over `[startMs, endMs]`. */
  cardinalityPart(seriesFiles: Uint8Array[], tailBatches: Uint8Array[], startMs: number, endMs: number, part: number, parts: number, caps: CardinalityCaps): Uint8Array
  /** Cardinality: merge the parts and render `/api/v1/status/tsdb` and `/api/v1/status/cardinality` (`data` objects, JSON text). */
  cardinalityReport(summaries: Uint8Array[], limit: number, startMs: number, endMs: number, lookbackStartMs: number, caps: CardinalityCaps): { tsdb: string; cardinality: string }
  /**
   * One part of a label call over leaves (ABI 4): what `labelNames` (`kind` 'names'),
   * `labelValues` ('values', of `name`) or `series` ('series') list of the series whose
   * `series_id` is in part `part` of `parts`, as the engine wrote it (JSON text), and the
   * `series_id`s of the series listed: one list per `match[]` set for names and values (one
   * when there is none), one for series. Parts are disjoint: their listings union to the whole
   * and their series add up to the whole's. The ids let several calls over a part's files be
   * counted exactly together (a series is in many files).
   */
  metaPart(kind: 'names' | 'values' | 'series', input: ScanInput, name: string, match: string[], minTs: number, maxTs: number, part: number, parts: number, limits?: QueryLimits): { json: string; ids: BigInt64Array[] }
  /** Size of the instance's linear memory now, which is also its peak: it only grows. */
  memoryBytes(): number
  /** How many times a WASM instance has been created (1, plus one per trap or reset). */
  instances(): number
  /** Drop the instance so its memory can be reclaimed; the next call creates a new one. */
  reset(): void
  /**
   * Extent and span sessions (ABI 10, 11) of the current instance not yet ended or freed. A
   * caller that resets to reclaim memory waits for none (review of D81 M-1): a reset loses them.
   */
  openSessions(): number
}

interface Exports {
  memory: WebAssembly.Memory
  viz_q_abi_version(): number
  viz_alloc(len: number): number
  viz_free(ptr: number, len: number): void
}
type Op =
  | 'viz_q_plan'
  | 'viz_q_selectors'
  | 'viz_q_query_range'
  | 'viz_q_query_instant'
  | 'viz_q_select'
  | 'viz_q_parse_selectors'
  | 'viz_q_label_names'
  | 'viz_q_label_values'
  | 'viz_q_series'
  | 'viz_q_scan_rows'
  | 'viz_q_split_plan'
  | 'viz_q_extract'
  | 'viz_q_split_tails'
  | 'viz_q_gather_new'
  | 'viz_q_gather_add'
  | 'viz_q_gather_eval'
  | 'viz_q_gather_free'
  | 'viz_q_merge'
  | 'viz_q_card_part'
  | 'viz_q_card_report'
  | 'viz_q_file_plan'
  | 'viz_q_sample_plan'
  | 'viz_q_foresee'
  | 'viz_q_part_plan'
  | 'viz_q_meta_part'
  | 'viz_q_tq_plan'
  | 'viz_q_tq_file_plan'
  | 'viz_q_tq_probe'
  | 'viz_q_tq_extent'
  | 'viz_q_tq_extent_new'
  | 'viz_q_tq_extent_add'
  | 'viz_q_tq_extent_end'
  | 'viz_q_tq_extent_free'
  | 'viz_q_tq_spans_new'
  | 'viz_q_tq_spans_add'
  | 'viz_q_tq_spans_end'
  | 'viz_q_tq_spans_free'
  | 'viz_q_tq_search'
  | 'viz_q_tq_metrics'
  | 'viz_q_tq_trace'
  | 'viz_q_tq_tags'
  | 'viz_q_tq_tag_values'
  | 'viz_q_lq_plan'
  | 'viz_q_lq_file_plan'
  | 'viz_q_lq_query'
  | 'viz_q_lq_labels'
type Module = Exports & Record<Op, (ptr: number, len: number) => number>

const OPS: Record<Matcher['op'], number> = { '=': 0, '!=': 1, '=~': 2, '!~': 3 }
const ERROR_TYPES: Record<number, ErrorType> = { 1: 'bad_data', 2: 'execution', 3: 'unsupported', 4: 'internal' }
const I64_MIN = -(2n ** 63n)
const I64_MAX = 2n ** 63n - 1n
const U64_MAX = 2n ** 64n - 1n
const utf8 = new TextEncoder()
const text = new TextDecoder('utf-8', { fatal: true })

function time(name: string, v: number): bigint {
  if (v === Infinity) return I64_MAX
  if (v === -Infinity) return I64_MIN
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new RangeError(`engine: ${name} must be an integer number of milliseconds, got ${v}`)
  return BigInt(v)
}

/** A nanosecond time: a bigint within i64. */
function nanos(name: string, v: bigint): bigint {
  if (typeof v !== 'bigint' || v < I64_MIN || v > I64_MAX) throw new RangeError(`engine: ${name} must be a bigint of nanoseconds within i64, got ${String(v)}`)
  return v
}

function limit(name: string, v: number): bigint {
  if (v === Infinity) return U64_MAX
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new RangeError(`engine: limit ${name} must be a non-negative integer, got ${v}`)
  return BigInt(v)
}

/** A request under construction: parts are sized first, then written once into WASM memory. */
class Request {
  private readonly parts: ((mem: Uint8Array, dv: DataView, at: number) => void)[] = []
  size = 0
  private push(n: number, write: (mem: Uint8Array, dv: DataView, at: number) => void): this {
    const at = this.size
    this.parts.push((mem, dv, base) => write(mem, dv, base + at))
    this.size += n
    return this
  }
  u8(v: number): this {
    return this.push(1, (mem, _dv, at) => {
      mem[at] = v
    })
  }
  u32(v: number): this {
    return this.push(4, (_m, dv, at) => dv.setUint32(at, v, true))
  }
  i64(v: bigint): this {
    return this.push(8, (_m, dv, at) => dv.setBigInt64(at, v, true))
  }
  u64(v: bigint): this {
    return this.push(8, (_m, dv, at) => dv.setBigUint64(at, v, true))
  }
  /** Bytes with no length in front (a trace id). */
  raw(b: Uint8Array): this {
    return this.push(b.byteLength, (mem, _dv, at) => mem.set(b, at))
  }
  bytes(b: Uint8Array): this {
    this.u32(b.byteLength)
    return this.push(b.byteLength, (mem, _dv, at) => mem.set(b, at))
  }
  str(s: string): this {
    return this.bytes(utf8.encode(s))
  }
  strs(list: string[]): this {
    this.u32(list.length)
    for (const s of list) this.str(s)
    return this
  }
  limits(l: QueryLimits): this {
    this.u64(limit('maxSamples', l.maxSamples)).u64(limit('maxSeries', l.maxSeries)).u64(limit('maxOutputPoints', l.maxOutputPoints))
    this.u64(limit('maxStepPoints', l.maxStepPoints)).u64(limit('maxQueryBytes', l.maxQueryBytes)).u64(limit('maxDepth', l.maxDepth))
    return this.u64(limit('maxSteps', l.maxSteps))
  }
  scan(input: ScanInput): this {
    this.u32(input.seriesFiles.length).u32(input.sampleFiles.length).u32(input.tailBatches.length)
    for (const list of [input.seriesFiles, input.sampleFiles, input.tailBatches]) for (const b of list) this.bytes(b)
    return this
  }
  ranges(rs: FetchRange[]): this {
    this.u32(rs.length)
    for (const r of rs) this.i64(time('minTs', r.minTs)).i64(time('maxTs', r.maxTs)).matchers(r.matchers)
    return this
  }
  files(list: Uint8Array[]): this {
    this.u32(list.length)
    for (const b of list) this.bytes(b)
    return this
  }
  count(name: string, v: number): this {
    if (!Number.isInteger(v) || v < 0 || v > 0xffff_ffff) throw new RangeError(`engine: ${name} must be a 32-bit count, got ${v}`)
    return this.u32(v)
  }
  grid(g: Grid): this {
    if ('time' in g) return this.u8(1).i64(time('timeMs', g.time)).i64(time('timeMs', g.time)).i64(1n)
    return this.u8(0).i64(time('startMs', g.start)).i64(time('endMs', g.end)).i64(time('stepMs', g.step))
  }
  matchers(ms: Matcher[]): this {
    this.u32(ms.length)
    for (const m of ms) {
      const op = OPS[m.op]
      if (op === undefined) throw new RangeError(`engine: unknown matcher operator ${String(m.op)}`)
      this.u8(op).str(m.name).str(m.value)
    }
    return this
  }
  write(mem: Uint8Array, at: number): void {
    const dv = new DataView(mem.buffer)
    for (const p of this.parts) p(mem, dv, at)
  }
}

/**
 * Create a query engine from the compiled module (`import wasm from './viz_query.wasm'`
 * in a Worker). Instantiation is synchronous and lazy, with an EMPTY import object.
 */
export function createQueryEngine(module: WebAssembly.Module): QueryEngine {
  let x: Module | null = null
  let created = 0

  const instance = (): Module => {
    if (x) return x
    let made: Module
    let abi: number
    try {
      made = new WebAssembly.Instance(module, {}).exports as unknown as Module
      abi = made.viz_q_abi_version()
    } catch (e) {
      throw new EngineLoadError(e instanceof Error ? e.message : String(e))
    }
    if (abi !== ABI_VERSION) throw new EngineLoadError(`module ABI ${abi}, binding expects ${ABI_VERSION}`)
    created++
    x = made
    return made
  }

  /** Run one operation. Views over WASM memory are taken after every call that can grow it, never kept. */
  function call<T>(op: Op, req: Request, read: (payload: Uint8Array) => T): T {
    if (req.size > 0xffff_ffff) throw new RangeError('engine: request larger than 4 GiB')
    const w = instance()
    let at = 0
    let res = 0
    let total = 0
    let own = false
    try {
      at = w.viz_alloc(req.size)
      req.write(new Uint8Array(w.memory.buffer), at)
      res = w[op](at, req.size)
      w.viz_free(at, req.size)
      at = 0
      const head = new DataView(w.memory.buffer, res, 8)
      total = head.getUint32(0, true)
      const status = head.getUint32(4, true)
      const payload = new Uint8Array(w.memory.buffer, res + 8, total - 8)
      if (status !== 0) {
        const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
        const n = dv.getUint32(0, true)
        const name = new TextDecoder().decode(payload.subarray(4, 4 + n))
        // u64 as BigInt, then to Number: informational, and limits are far below 2^53 in practice.
        const max = Number(dv.getBigUint64(4 + n, true))
        const reached = Number(dv.getBigUint64(12 + n, true))
        const message = new TextDecoder().decode(payload.subarray(20 + n))
        own = true
        const type = ERROR_TYPES[status]
        if (!type) throw new QueryError('internal', `engine: malformed request (binding bug): ${message}`)
        throw new QueryError(type, message, n > 0 ? { name, max, reached } : undefined)
      }
      return read(payload)
    } catch (e) {
      // Anything that is not the engine's own error means the instance may be corrupt
      // (a trap, out of memory): never reuse it.
      if (!own) x = null
      throw e
    } finally {
      if (x === w) {
        if (at !== 0) w.viz_free(at, req.size)
        if (res !== 0) w.viz_free(res, total)
      }
    }
  }

  const json = <T>(payload: Uint8Array): T => JSON.parse(text.decode(payload)) as T

  const withStats = (payload: Uint8Array): { json: string; stats: QueryStats } => {
    const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
    const n = (i: number): number => Number(dv.getBigUint64(8 * i, true))
    return { stats: { selects: n(0), series: n(1), samples: n(2), outputPoints: n(3) }, json: text.decode(payload.subarray(32)) }
  }

  const planReq = (promql: string, startMs: number, endMs: number, stepMs: number, limits: QueryLimits): Request =>
    new Request().limits(limits).i64(time('startMs', startMs)).i64(time('endMs', endMs)).i64(time('stepMs', stepMs)).str(promql)

  /** The rest of a `viz_q_sample_plan` request, after its gap and part, and its answer. */
  function readPlan(req: Request, seriesFiles: Uint8Array[], indexes: string[], reads: FetchRange[], pairs?: (number | null)[]): ReadPlan {
    req.ranges(reads).files(seriesFiles).strs(indexes).u32(pairs?.length ?? 0)
    for (const p of pairs ?? []) req.u32(p === null ? 0xffff_ffff : p)
    return call('viz_q_sample_plan', req, (payload) => {
      const n = new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(0, true)
      const plan = JSON.parse(text.decode(payload.subarray(4, 4 + n))) as Omit<ReadPlan, 'carrier'>
      return { ...plan, carrier: payload.byteLength > 4 + n ? payload.slice(4 + n) : null }
    })
  }

  function queryRangeJson(input: ScanInput, promql: string, startMs: number, endMs: number, stepMs: number, limits = DEFAULT_LIMITS) {
    return call('viz_q_query_range', planReq(promql, startMs, endMs, stepMs, limits).scan(input), withStats)
  }

  function queryInstantJson(input: ScanInput, promql: string, timeMs: number, limits = DEFAULT_LIMITS) {
    return call('viz_q_query_instant', new Request().limits(limits).i64(time('timeMs', timeMs)).str(promql).scan(input), withStats)
  }

  function select(input: ScanInput, matchers: Matcher[], minTs: number, maxTs: number): SeriesData[] {
    const req = new Request().i64(time('minTs', minTs)).i64(time('maxTs', maxTs)).matchers(matchers).scan(input)
    return call('viz_q_select', req, (payload) => {
      const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
      let p = 0
      const str = (): string => {
        const n = dv.getUint32(p, true)
        p += 4 + n
        return text.decode(payload.subarray(p - n, p))
      }
      const n = dv.getUint32(p, true)
      p += 4
      const out: SeriesData[] = new Array(n)
      for (let i = 0; i < n; i++) {
        const nLabels = dv.getUint32(p, true)
        p += 4
        const labels: Record<string, string> = {}
        for (let l = 0; l < nLabels; l++) {
          const name = str()
          // defineProperty, so a label called `__proto__` is an ordinary own property.
          Object.defineProperty(labels, name, { value: str(), enumerable: true, writable: true, configurable: true })
        }
        const rows = dv.getUint32(p, true)
        p = (p + 4 + 7) & ~7
        // Raw byte copies into the arrays' buffers: no f64 is read and written back.
        const ts = new Float64Array(rows)
        new Uint8Array(ts.buffer).set(payload.subarray(p, p + 8 * rows))
        p += 8 * rows
        const values = new Float64Array(rows)
        new Uint8Array(values.buffer).set(payload.subarray(p, p + 8 * rows))
        p += 8 * rows
        out[i] = { labels, ts, values }
      }
      return out
    })
  }

  const metaReq = (limits: QueryLimits, minTs: number, maxTs: number): Request => new Request().limits(limits).i64(time('minTs', minTs)).i64(time('maxTs', maxTs))

  function scanRows(indexes: string[], ranges: FetchRange[]): (number | null)[] {
    const req = new Request().strs(indexes).u32(ranges.length)
    for (const r of ranges) req.i64(time('minTs', r.minTs)).i64(time('maxTs', r.maxTs)).matchers(r.matchers)
    return call('viz_q_scan_rows', req, (payload) => {
      const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
      return indexes.map((_, i) => {
        const rows = dv.getBigUint64(8 * i, true)
        // A count, far below 2^53 unless it saturated; saturation is reported as Infinity.
        return rows === U64_MAX ? null : rows > BigInt(Number.MAX_SAFE_INTEGER) ? Infinity : Number(rows)
      })
    })
  }

  const u64At = (dv: DataView, at: number): number => Number(dv.getBigUint64(at, true))

  function splitTails(batches: Uint8Array[], without: string[], parts: number, ranges: FetchRange[]): Uint8Array[][] {
    const req = new Request().strs(without).count('parts', parts).ranges(ranges).files(batches)
    return call('viz_q_split_tails', req, (payload) => {
      const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
      const out: Uint8Array[][] = []
      let p = 0
      for (let j = 0; j < parts; j++) {
        const n = dv.getUint32(p, true)
        p += 4
        const list: Uint8Array[] = []
        for (let i = 0; i < n; i++) {
          const len = dv.getUint32(p, true)
          list.push(payload.slice(p + 4, p + 4 + len))
          p += 4 + len
        }
        out.push(list)
      }
      return out
    })
  }

  const traceId = (req: Request, id: Uint8Array | undefined): Request => {
    if (id === undefined) return req.u8(0)
    if (!(id instanceof Uint8Array) || id.byteLength !== 16) throw new RangeError('engine: a trace id is 16 bytes')
    return req.u8(1).raw(id)
  }
  const counted = (payload: Uint8Array): { json: string; spans: number; traces: number } => {
    const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
    return { spans: u64At(dv, 0), traces: u64At(dv, 8), json: text.decode(payload.subarray(16)) }
  }
  const textOf = (payload: Uint8Array): string => text.decode(payload)
  const sels = (req: Request, list: LogReadPlan['selectors']): Request => {
    req.u32(list.length)
    for (const s of list) req.i64(nanos('start', BigInt(s.start))).i64(nanos('end', BigInt(s.end))).matchers(s.matchers)
    return req
  }

  /** `u64 max_bytes` (ABI 7). */
  const maxBytes = (req: Request, b: SignalBudget | undefined): Request => req.u64(limit('maxBytes', b?.maxBytes ?? DEFAULT_SIGNAL_BYTES))
  /** `i64 bound_lo, i64 bound_hi` (ABI 7); all time by default. */
  const bound = (req: Request, b: SignalBudget | undefined): Request => {
    const lo = b?.bound?.lo ?? I64_MIN
    const hi = b?.bound?.hi ?? I64_MAX
    if (lo > hi) throw new RangeError('engine: bound.lo is after bound.hi')
    return req.i64(nanos('bound.lo', lo)).i64(nanos('bound.hi', hi))
  }
  /** `u64 max_spans, u64 max_bytes, i64 bound_lo, i64 bound_hi`. */
  /** `u64 max_spans, u64 max_bytes, i64 bound_lo, i64 bound_hi, u32 k, (i64 lo, i64 hi)*k` (ABI 9: `ranges`, none by default). */
  const spanBudget = (req: Request, maxSpans: number, b: SignalBudget | undefined): Request => {
    const out = bound(maxBytes(req.u64(limit('maxSpans', maxSpans)), b), b).u32(b?.ranges?.length ?? 0)
    for (const r of b?.ranges ?? []) {
      if (r.lo > r.hi) throw new RangeError('engine: a range ends before it starts')
      out.i64(nanos('range.lo', r.lo)).i64(nanos('range.hi', r.hi))
    }
    return out
  }

  /** `u64 gap, u8 table, i64 lo, i64 hi, u8 has_id, [id], u32 k, (i64 lo, i64 hi)*k` (ABI 8: none, every row group of `[lo, hi]`). */
  const fileQuery = (table: 'spans' | 'trace_index', lo: bigint, hi: bigint, id: Uint8Array | undefined, ranges: { lo: bigint; hi: bigint }[] | undefined): Request => {
    const req = traceId(new Request().u64(BigInt(RANGE_GAP)).u8(table === 'spans' ? 0 : 1).i64(nanos('lo', lo)).i64(nanos('hi', hi)), id).u32(ranges?.length ?? 0)
    for (const r of ranges ?? []) {
      if (r.lo > r.hi) throw new RangeError('engine: a range ends before it starts')
      req.i64(nanos('range.lo', r.lo)).i64(nanos('range.hi', r.hi))
    }
    return req
  }

  /** Extent sessions by the binding's handle: the instance each lives in and its handle there. */
  const extents = new Map<number, { w: Module; h: number }>()
  let extentCount = 0
  const extentOf = (handle: number): { w: Module; h: number } => {
    const s = extents.get(handle)
    if (!s) throw new QueryError('internal', `engine: no extent session ${handle}`)
    if (s.w !== x) {
      extents.delete(handle)
      throw new SessionLost('extent')
    }
    return s
  }
  /** Sessions of a kind that live in the current instance (those of a replaced one are gone). */
  const live = (m: Map<number, { w: Module; h: number }>): number => {
    let n = 0
    for (const s of m.values()) if (s.w === x) n++
    return n
  }
  /** Span sessions (ABI 11), as `extents`. */
  const spanSessions = new Map<number, { w: Module; h: number }>()
  let spanCount = 0
  const spansOf = (handle: number): { w: Module; h: number } => {
    const s = spanSessions.get(handle)
    if (!s) throw new QueryError('internal', `engine: no span session ${handle}`)
    if (s.w !== x) {
      spanSessions.delete(handle)
      throw new SessionLost('span')
    }
    return s
  }

  const signals: Pick<QueryEngine, keyof SignalEngine> = {
    tqPlan: (kind, query, startNs, endNs, stepNs) => {
      const k = kind === 'search' ? 0 : kind === 'range' ? 1 : 2
      return call('viz_q_tq_plan', new Request().u8(k).i64(nanos('start', startNs)).i64(nanos('end', endNs)).i64(nanos('step', stepNs)).str(query), json<TraceReadPlan>)
    },
    tqFilePlan: (table, indexes, lo, hi, id, ranges) => call('viz_q_tq_file_plan', fileQuery(table, lo, hi, id, ranges).strs(indexes), json<SignalFilePlan[]>),
    tqProbe: (table, indexes, lo, hi, id, ranges, blooms) => {
      if (blooms.length !== indexes.length) throw new RangeError('engine: tqProbe takes one bloom container per fragment')
      return call('viz_q_tq_probe', fileQuery(table, lo, hi, id, ranges).strs(indexes).files(blooms), json<SignalFilePlan[]>)
    },
    tqExtent: (indexFiles, tailBatches, lo, hi, id, budget) =>
      call('viz_q_tq_extent', maxBytes(bound(traceId(new Request().i64(nanos('lo', lo)).i64(nanos('hi', hi)), id), budget), budget).files(indexFiles).files(tailBatches), json<{ traces: number; lo?: string; hi?: string; hours: number[]; ranges?: [string, string][] }>),
    // ABI 10 (D81): the extent passes over `trace_index` files handed in waves. A handle names
    // the instance its session lives in: after an instance is replaced (a trap), the session is
    // gone, and a new instance's session of the same engine number is another query's.
    tqExtentNew: (tailBatches, lo, hi, id, budget) => {
      const req = maxBytes(bound(traceId(new Request().i64(nanos('lo', lo)).i64(nanos('hi', hi)), id), budget), budget).files(tailBatches)
      if (live(extents) >= MAX_ENGINE_SESSIONS) throw new SessionsFull('extent')
      const h = call('viz_q_tq_extent_new', req, (payload) => new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(0, true))
      const handle = ++extentCount
      extents.set(handle, { w: x!, h })
      return handle
    },
    tqExtentAdd: (handle, pass, indexFiles) => {
      const s = extentOf(handle)
      if (pass !== 1 && pass !== 2 && pass !== 3) throw new RangeError('engine: an extent pass is 1, 2 or 3')
      try {
        return call('viz_q_tq_extent_add', new Request().count('handle', s.h).u8(pass).files(indexFiles), (payload) => {
          const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
          return { found: u64At(dv, 0), after: u64At(dv, 8), peakBytes: u64At(dv, 16) }
        })
      } catch (e) {
        // The engine ended the session.
        extents.delete(handle)
        throw e
      }
    },
    tqExtentEnd: (handle) => {
      const s = extentOf(handle)
      extents.delete(handle)
      return call('viz_q_tq_extent_end', new Request().count('handle', s.h), json<{ traces: number; lo?: string; hi?: string; hours: number[]; ranges?: [string, string][] }>)
    },
    tqExtentFree: (handle) => {
      const s = extents.get(handle)
      extents.delete(handle)
      if (s && s.w === x) call('viz_q_tq_extent_free', new Request().count('handle', s.h), () => undefined)
    },
    // ABI 11 (review of D81): `tqSearch` and `tqMetrics` with their span files handed in waves.
    tqSpansNew: (op, budget) => {
      const req = new Request()
      if ('search' in op) {
        const q = op.search
        spanBudget(req.u8(0), q.maxSpans, budget).count('limit', q.limit).count('spss', q.spss).i64(nanos('start', q.startNs)).i64(nanos('end', q.endNs)).str(q.query)
      } else {
        const q = op.metrics
        spanBudget(req.u8(1), q.maxSpans, budget).u64(limit('maxSeries', q.maxSeries)).u64(limit('maxPoints', q.maxPoints)).u8(q.instant ? 1 : 0)
          .i64(nanos('start', q.startNs)).i64(nanos('end', q.endNs)).i64(nanos('step', q.stepNs)).str(q.query)
      }
      if (live(spanSessions) >= MAX_ENGINE_SESSIONS) throw new SessionsFull('span')
      const h = call('viz_q_tq_spans_new', req, (payload) => new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(0, true))
      const handle = ++spanCount
      spanSessions.set(handle, { w: x!, h })
      return handle
    },
    tqSpansAdd: (handle, files) => {
      const s = spansOf(handle)
      try {
        return call('viz_q_tq_spans_add', new Request().count('handle', s.h).files(files), (payload) => {
          const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
          return { spans: u64At(dv, 0), peakBytes: u64At(dv, 8) }
        })
      } catch (e) {
        // The engine ended the session.
        spanSessions.delete(handle)
        throw e
      }
    },
    tqSpansEnd: (handle, tails) => {
      const s = spansOf(handle)
      spanSessions.delete(handle)
      return call('viz_q_tq_spans_end', new Request().count('handle', s.h).files(tails), counted)
    },
    tqSpansFree: (handle) => {
      const s = spanSessions.get(handle)
      spanSessions.delete(handle)
      if (s && s.w === x) call('viz_q_tq_spans_free', new Request().count('handle', s.h), () => undefined)
    },
    tqSearch: (files, tails, query, q, budget) =>
      call('viz_q_tq_search', spanBudget(new Request(), q.maxSpans, budget).count('limit', q.limit).count('spss', q.spss).i64(nanos('start', q.startNs)).i64(nanos('end', q.endNs)).str(query).files(files).files(tails), counted),
    tqMetrics: (files, tails, query, q, budget) =>
      call(
        'viz_q_tq_metrics',
        spanBudget(new Request(), q.maxSpans, budget).u64(limit('maxSeries', q.maxSeries)).u64(limit('maxPoints', q.maxPoints)).u8(q.instant ? 1 : 0)
          .i64(nanos('start', q.startNs)).i64(nanos('end', q.endNs)).i64(nanos('step', q.stepNs)).str(query).files(files).files(tails),
        counted,
      ),
    tqTrace: (files, tails, id, version, maxSpans, budget) => {
      if (!(id instanceof Uint8Array) || id.byteLength !== 16) throw new RangeError('engine: a trace id is 16 bytes')
      return call('viz_q_tq_trace', spanBudget(new Request().u8(version).raw(id), maxSpans, budget).files(files).files(tails), (payload) => {
        const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
        return { spans: Number(dv.getBigUint64(1, true)), json: payload[0] === 1 ? text.decode(payload.subarray(9)) : null }
      })
    },
    tqTags: (files, tails, version, scope, lo, hi, n, maxSpans, budget) =>
      call('viz_q_tq_tags', maxBytes(new Request().u8(version).str(scope).i64(nanos('lo', lo)).i64(nanos('hi', hi)).count('limit', n).u64(limit('maxSpans', maxSpans)), budget).files(files).files(tails), textOf),
    tqTagValues: (files, tails, version, tag, q, lo, hi, n, maxSpans, budget) =>
      call('viz_q_tq_tag_values', maxBytes(new Request().u8(version).str(tag).str(q).i64(nanos('lo', lo)).i64(nanos('hi', hi)).count('limit', n).u64(limit('maxSpans', maxSpans)), budget).files(files).files(tails), textOf),
    lqPlan: (kind, query, startNs, endNs, stepNs) =>
      call('viz_q_lq_plan', new Request().u8(kind === 'range' ? 0 : 1).i64(nanos('start', startNs)).i64(nanos('end', endNs)).i64(nanos('step', stepNs)).str(query), json<LogReadPlan>),
    lqFilePlan: (indexes, selectors) => call('viz_q_lq_file_plan', sels(new Request().u64(BigInt(RANGE_GAP)), selectors).strs(indexes), json<SignalFilePlan[]>),
    lqQuery: (files, tails, query, q, budget) =>
      call(
        'viz_q_lq_query',
        maxBytes(new Request().u64(limit('maxRows', q.maxRows)), budget).u64(limit('maxSeries', q.maxSeries)).u64(limit('maxSteps', q.maxSteps)).count('limit', q.limit).u8(q.direction === 'forward' ? 1 : 0).u8(q.kind === 'range' ? 0 : 1)
          .i64(nanos('start', q.startNs)).i64(nanos('end', q.endNs)).i64(nanos('step', q.stepNs)).str(query).files(files).files(tails),
        (payload) => ({ rows: u64At(new DataView(payload.buffer, payload.byteOffset, payload.byteLength), 0), json: text.decode(payload.subarray(8)) }),
      ),
    lqLabels: (kind, name, selectors, startNs, endNs, fragments, files, tails, budget) =>
      call('viz_q_lq_labels', maxBytes(new Request().u8(kind === 'names' ? 0 : kind === 'values' ? 1 : 2).str(name).i64(nanos('start', startNs)).i64(nanos('end', endNs)), budget).strs(selectors).strs(fragments).files(files).files(tails), textOf),
  }

  return {
    ...signals,
    splitPlan: (promql, limits = DEFAULT_LIMITS) => call('viz_q_split_plan', new Request().limits(limits).str(promql), json<SplitPlan>),
    extract: (seriesFiles, sampleFiles, without, part, parts, ranges, labelBytes) => {
      const req = new Request().strs(without).count('part', part).count('parts', parts).u64(limit('labelBytes', labelBytes)).ranges(ranges).files(seriesFiles).files(sampleFiles)
      return call('viz_q_extract', req, (payload) => {
        const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
        return { rows: u64At(dv, 0), series: u64At(dv, 8), strays: u64At(dv, 16), foreign: u64At(dv, 24), batch: payload.slice(32) }
      })
    },
    splitTails,
    gatherNew: (ranges, budget) => {
      const req = new Request().u64(limit('samples', budget.samples)).u64(limit('series', budget.series)).u64(limit('stepPoints', budget.stepPoints)).u64(limit('labelBytes', budget.labelBytes)).ranges(ranges)
      return call('viz_q_gather_new', req, (payload) => new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(0, true))
    },
    gatherAdd: (handle, rank, batch) =>
      call('viz_q_gather_add', new Request().count('handle', handle).count('rank', rank).bytes(batch), (payload) => {
        const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
        return { aborted: payload[0] === 1, samples: u64At(dv, 1), series: u64At(dv, 9) }
      }),
    gatherEval: (handle, promql, grid, fragments, limits = DEFAULT_LIMITS) =>
      call('viz_q_gather_eval', new Request().count('handle', handle).limits(limits).grid(grid).count('fragments', fragments).str(promql), (payload) => payload.slice()),
    gatherFree: (handle) => {
      // Only if the instance is alive: a dropped instance has dropped its sessions.
      if (x) call('viz_q_gather_free', new Request().count('handle', handle), () => undefined)
    },
    mergeJson: (answers, promql, grid, limits = DEFAULT_LIMITS) => call('viz_q_merge', new Request().limits(limits).grid(grid).str(promql).files(answers), withStats),
    cardinalityPart: (seriesFiles, tailBatches, startMs, endMs, part, parts, caps) => {
      const req = new Request().i64(time('startMs', startMs)).i64(time('endMs', endMs)).count('part', part).count('parts', parts)
      req.u64(limit('maxSeries', caps.maxSeries)).u64(limit('maxPairs', caps.maxPairs)).files(seriesFiles).files(tailBatches)
      return call('viz_q_card_part', req, (payload) => payload.slice())
    },
    cardinalityReport: (summaries, n, startMs, endMs, lookbackStartMs, caps) => {
      const req = new Request().u64(limit('maxSeries', caps.maxSeries)).u64(limit('maxPairs', caps.maxPairs)).count('limit', n)
      req.i64(time('startMs', startMs)).i64(time('endMs', endMs)).i64(time('lookbackStartMs', lookbackStartMs)).files(summaries)
      return call('viz_q_card_report', req, (payload) => {
        const len = new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(0, true)
        return { tsdb: text.decode(payload.subarray(4, 4 + len)), cardinality: text.decode(payload.subarray(4 + len)) }
      })
    },
    plan: (promql, startMs, endMs, stepMs, limits = DEFAULT_LIMITS) => call('viz_q_plan', planReq(promql, startMs, endMs, stepMs, limits), json<FetchRange[]>),
    selectors: (promql, startMs, endMs, stepMs, limits = DEFAULT_LIMITS) => call('viz_q_selectors', planReq(promql, startMs, endMs, stepMs, limits), json<FetchRange[]>),
    queryRangeJson,
    queryRange: (input, promql, startMs, endMs, stepMs, limits) => JSON.parse(queryRangeJson(input, promql, startMs, endMs, stepMs, limits).json) as PromMatrix,
    queryInstantJson,
    queryInstant: (input, promql, timeMs, limits) => JSON.parse(queryInstantJson(input, promql, timeMs, limits).json) as InstantData,
    select,
    parseSelectors: (selectors) => call('viz_q_parse_selectors', new Request().strs(selectors), json<Matcher[][]>),
    labelNames: (input, match, minTs, maxTs, limits = DEFAULT_LIMITS) => call('viz_q_label_names', metaReq(limits, minTs, maxTs).strs(match).scan(input), json<string[]>),
    labelValues: (input, name, match, minTs, maxTs, limits = DEFAULT_LIMITS) => call('viz_q_label_values', metaReq(limits, minTs, maxTs).str(name).strs(match).scan(input), json<string[]>),
    series: (input, match, minTs, maxTs, limits = DEFAULT_LIMITS) => call('viz_q_series', metaReq(limits, minTs, maxTs).strs(match).scan(input), json<Record<string, string>[]>),
    filesNeeded: (indexes, ranges) => scanRows(indexes, ranges).map((rows) => rows !== 0),
    scanRows,
    filePlan: (indexes, ranges, gap = RANGE_GAP) => call('viz_q_file_plan', new Request().u64(limit('gap', gap)).ranges(ranges).strs(indexes), json<FilePlan[]>),
    samplePlan: (seriesFiles, indexes, reads, part, pairs, gap = RANGE_GAP) => {
      const req = new Request().u64(limit('gap', gap))
      if (part) req.u8(1).strs(part.without).count('part', part.part).count('parts', part.parts)
      else req.u8(0)
      return readPlan(req, seriesFiles, indexes, reads, pairs)
    },
    countedPlan: (seriesFiles, indexes, reads, pairs, gap = RANGE_GAP) => readPlan(new Request().u64(limit('gap', gap)).u8(2), seriesFiles, indexes, reads, pairs),
    foresee: (promql, startMs, endMs, stepMs, known, limits = DEFAULT_LIMITS) => {
      const req = planReq(promql, startMs, endMs, stepMs, limits).u32(known.series.length)
      for (const n of known.series) req.u64(limit('series', n))
      return call('viz_q_foresee', req.u64(limit('least', known.least)).u64(limit('most', known.most)), json<Foresight>)
    },
    partPlan: (indexes, ranges, part, parts, gap = RANGE_GAP) =>
      call('viz_q_part_plan', new Request().u64(limit('gap', gap)).count('part', part).count('parts', parts).ranges(ranges).strs(indexes), json<FilePlan[]>),
    metaPart: (kind, input, name, match, minTs, maxTs, part, parts, limits = DEFAULT_LIMITS) => {
      const k = kind === 'names' ? 0 : kind === 'values' ? 1 : 2
      const req = new Request().u8(k).limits(limits).i64(time('minTs', minTs)).i64(time('maxTs', maxTs)).count('part', part).count('parts', parts).str(name).strs(match).scan(input)
      return call('viz_q_meta_part', req, (payload) => {
        const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
        const k = dv.getUint32(0, true)
        let p = 4
        const ids: BigInt64Array[] = []
        for (let s = 0; s < k; s++) {
          const n = dv.getUint32(p, true)
          p += 4
          const set = new BigInt64Array(n)
          for (let i = 0; i < n; i++) set[i] = dv.getBigInt64(p + 8 * i, true)
          p += 8 * n
          ids.push(set)
        }
        return { ids, json: text.decode(payload.subarray(p)) }
      })
    },
    memoryBytes: () => (x ? x.memory.buffer.byteLength : 0),
    instances: () => created,
    reset: () => {
      x = null
    },
    openSessions: () => {
      let n = 0
      for (const m of [extents, spanSessions]) for (const s of m.values()) if (s.w === x) n++
      return n
    },
  }
}
