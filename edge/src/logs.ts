import { type Batch, type PlannedBatch, checkAppendBytes, fnv1a64 } from './batch'
import { badRequest, tooLarge } from './errors'
import { type Limits, METADATA_VALUE_BYTES } from './limits'
import {
  type AnyV,
  Buf,
  type KV,
  bad,
  cmpUtf8,
  jsonAny,
  jsonAttrs,
  jsonId,
  jsonInt,
  jsonU32,
  list,
  longer,
  nsHalves,
  nsToMs,
  object,
  parseJson,
  pbAnyValue,
  pbBytes,
  pbFixed32,
  pbKeyValue,
  pbString,
  plainText,
  resourceRoute,
  text,
  utf8,
  droppedCount,
} from './otel'
import { BUILT, DECODE, Meter, checkJsonTokens } from './meter'
import { PbReader } from './pb'
import { pieceEnd } from './text'

/**
 * Log records → `VZB1` signal 3 (contracts/BATCH.md, "Log records, signal 3";
 * contracts/LOGS.md §1): OTLP/HTTP logs (protobuf, JSON) and Loki push (protobuf with
 * snappy, JSON). A record that breaks a rule is refused on its own and counted with its
 * reason; the rest of the request is stored.
 *
 * Memory (edge/README.md, "Memory per request"): what is built for one resource, scope or
 * record is counted while it is decoded (src/meter.ts); a request's streams and rows are
 * bytes, at most `maxDecodedBytes` of them; nothing refers to the body after decoding.
 */

export const LOG = {
  maxLine: 262_144,
  maxSeverityText: 1024,
  maxLabels: 32,
  maxNameBytes: 1024,
  /** A stream label's value; that of structured metadata is the deployment's (`metadataValueBytes`, src/limits.ts). */
  maxValueBytes: 8192,
  maxMetadata: 128,
  maxMetadataBytes: 65_536,
  rowFixedBytes: 61,
} as const

const metadataValueReason = (max: number): string => `structured metadata value over ${max.toLocaleString('en-US')} bytes or with a NUL byte`

export const LogReject = {
  noTime: 'log record without a timestamp',
  badTime: 'log timestamp outside 1970 to 2262, or malformed',
  tooOld: 'log timestamp older than the accept window',
  tooNew: 'log timestamp too far in the future',
  severity: 'severity number above 24',
  severityText: 'severity text over 1,024 bytes',
  traceId: 'log record with a trace_id that is not 16 bytes',
  spanId: 'log record with a span_id that is not 8 bytes',
  line: 'log line over 256 KiB',
  labelName: 'stream label name breaks [A-Za-z_][A-Za-z0-9_]* or is over 1,024 bytes',
  labelValue: 'stream label value over 8,192 bytes or with a NUL byte',
  labelDup: 'stream label name repeated',
  noLabels: 'stream without labels',
  noValues: 'stream without values',
  tooManyLabels: 'stream with more than 32 labels',
  labelSyntax: 'stream labels do not parse as {name="value", ...}',
  mdName: 'structured metadata name empty or over 1,024 bytes',
  /** What `LogCollector.reject` says instead where the deployment takes longer values. */
  mdValue: metadataValueReason(METADATA_VALUE_BYTES.min),
  mdTooMany: 'more than 128 structured metadata entries',
  mdTooLarge: 'structured metadata over 64 KiB',
  emptyKey: 'attribute with an empty key',
  values: 'log record with more than 65,536 values in its body, attributes and metadata (entries and array elements, as received), or with one nested more than 16 deep',
  resourceValues: 'resource or scope with more than 65,536 attribute values (entries and array elements, as received), or with one nested more than 16 deep',
  labelPairs: 'stream with more than 65,536 labels as received',
} as const

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Resource attributes that are stream labels by default (contracts/LOGS.md §1). */
export const STREAM_LABEL_KEYS: ReadonlySet<string> = new Set([
  'service.name',
  'service.namespace',
  'deployment.environment.name',
  'cloud.region',
  'cloud.availability_zone',
  'k8s.cluster.name',
  'k8s.namespace.name',
  'k8s.container.name',
  'container.name',
  'k8s.replicaset.name',
  'k8s.deployment.name',
  'k8s.statefulset.name',
  'k8s.daemonset.name',
  'k8s.cronjob.name',
  'k8s.job.name',
])

/** `s` with every character but `[A-Za-z0-9_]` as `_`, built up to the length of a name and a piece. What it gives past a name's length is refused, so the `_` that `labelName` may still put in front changes nothing. */
function nameChars(s: string): string {
  let out = ''
  for (let i = 0; i < s.length && out.length <= LOG.maxNameBytes; ) {
    const end = pieceEnd(s, i)
    out += s.slice(i, end).replace(/[^A-Za-z0-9_]/gu, '_')
    i = end
  }
  return out
}

/** An attribute key as a label or metadata name: non-`[A-Za-z0-9_]` characters become `_`; a leading digit gets `_` in front. */
export function labelName(key: string): string {
  const out = nameChars(key)
  const c0 = out.charCodeAt(0)
  return c0 >= 48 && c0 <= 57 ? `_${out}` : out
}

/**
 * A row lies in the collector's heap from its offset: these fixed fields (49 bytes), the
 * lengths of its three variable-length columns (u32 each), then their bytes. Its size,
 * `LOG.rowFixedBytes` (61) plus its variable bytes, is what contracts/BATCH.md counts.
 */
const F = { entry: 0, ts: 4, observed: 12, traceId: 20, spanId: 36, flags: 44, severity: 48, lens: 49, data: 61 } as const

export interface LogIn {
  /** i64 nanoseconds as halves, or null when the record has no usable timestamp. */
  ts: [number, number] | null
  observed: [number, number]
  traceId: Uint8Array
  spanId: Uint8Array
  flags: number
  severity: number
  severityText: string
  line: string
  /** The record's own metadata by name (`level`, `putOwn`), and what its resource and scope give to every record. */
  metadata: ReadonlyMap<string, string>
  under: Under
  /** What an OTLP record has beside its attributes, or '' and 0 (contracts/LOGS.md §1). */
  eventName: string
  dropped: number
  /** Over the decode limit (src/meter.ts): not all of it was built, and it is refused. */
  over: boolean
}

const ZERO16 = new Uint8Array(16)
const ZERO8 = new Uint8Array(8)
const zero = (b: Uint8Array): boolean => b.every((x) => x === 0)

type Pair = [name: string, value: string]

const isName = (n: string): boolean => n.length <= LOG.maxNameBytes && NAME.test(n)
const isValue = (v: string, max: number): boolean => !longer(v, max) && !v.includes('\u0000')

const byName = (a: Pair, b: Pair): number => cmpUtf8(a[0], b[0])

/** A stream's labels, canonical: empty values dropped, sorted by UTF-8 bytes; or why they are refused. A label names a stream, so nothing about it is mended. */
function labelPairs(raw: readonly Pair[]): Pair[] | string {
  const out: Pair[] = []
  for (const [n, v] of raw) {
    if (v === '') continue
    if (!isName(n)) return LogReject.labelName
    if (!isValue(v, LOG.maxValueBytes)) return LogReject.labelValue
    out.push([n, v])
  }
  out.sort(byName)
  for (let i = 1; i < out.length; i++) if (out[i - 1]![0] === out[i]![0]) return LogReject.labelDup
  return out
}

/** Gives `name` its value; values that meet under one name are joined with `;`, in arrival order, as far as it takes to be over `max`. */
function join(m: Map<string, string>, name: string, value: string, max: number): void {
  const had = m.get(name)
  if (had === undefined) m.set(name, value)
  else if (had.length <= max) m.set(name, `${had};${value}`)
}

/** An entry of a pushed record's metadata: its name made legal as an attribute's is, and no more names than it takes to refuse the record. */
function putOwn(m: Map<string, string>, name: string, value: string, max: number): void {
  if (value !== '' && m.size <= LOG.maxMetadata) join(m, NAME.test(name) ? name : labelName(name), value, max)
}

/** A record's own metadata sorted by UTF-8 bytes, or why the record is refused. */
function metadataPairs(own: ReadonlyMap<string, string>, max: number): Pair[] | string {
  const out: Pair[] = []
  for (const [n, v] of own) {
    if (!isName(n)) return LogReject.mdName
    if (!isValue(v, max)) return LogReject.mdValue
    out.push([n, v])
  }
  return out.sort(byName)
}

/** Accumulates the validated log records of one request, grouped by stream. */
export class LogCollector {
  readonly streamBytes: Uint8Array[] = []
  readonly streamIds: bigint[] = []
  private readonly streamByKey = new Map<string, number>()
  readonly routes: string[] = []
  readonly routeOf: number[] = []
  private readonly routeIdx = new Map<string, number>()
  /** Every accepted row, as bytes (layout `F`). */
  private readonly heap: Buf
  /** Where a batch is put together, one after another. */
  private readonly scratch = new Buf(1 << 16)
  private rowAt: Uint32Array = new Uint32Array(256)
  private rowEntry: Uint32Array = new Uint32Array(256)
  nRows = 0
  rowSeries: Uint32Array = new Uint32Array(0)
  /** Bytes of streams and rows so far, against `limits.maxDecodedBytes`. */
  decoded = 0
  /** Meters of the resource, the scope and the record being decoded. */
  readonly resourceMeter = new Meter()
  readonly scopeMeter = new Meter()
  readonly recordMeter = new Meter()

  received = 0
  rejectedTotal = 0
  readonly rejected = new Map<string, number>()
  private readonly minMs: number
  private readonly maxMs: number

  /** `maxMetadataValue`: the longest metadata value to take, in bytes (`metadataValueBytes`, src/limits.ts). */
  constructor(readonly limits: Limits, now: number, readonly maxMetadataValue: number = METADATA_VALUE_BYTES.min) {
    // Rows past the decoded-size limit are refused (413), so the heap need not double past it and one more row.
    this.heap = new Buf(1 << 16, limits.maxDecodedBytes + LOG.maxLine + LOG.maxMetadataBytes + 4096)
    this.minMs = Math.max(now - limits.logAcceptBackMs, 0)
    this.maxMs = now + limits.logAcceptAheadMs
  }

  get nSeries(): number {
    return this.streamBytes.length
  }
  seriesId(i: number): bigint {
    return this.streamIds[i]!
  }

  reject(reason: string, count = 1): void {
    if (count <= 0) return
    if (reason === LogReject.mdValue) reason = metadataValueReason(this.maxMetadataValue)
    this.rejected.set(reason, (this.rejected.get(reason) ?? 0) + count)
    this.rejectedTotal += count
    this.received += count
  }

  rejectionSummary(): string {
    const s = [...this.rejected].map(([r, n]) => `${n} ${r}`).join('; ')
    // Bounded, as the OTLP specification asks of partial-success messages; long enough to name every reason.
    return s.length > 2048 ? `${s.slice(0, 2045)}...` : s
  }

  private charge(bytes: number): void {
    if (this.decoded + bytes > this.limits.maxDecodedBytes) {
      throw tooLarge(`request decodes into more than ${this.limits.maxDecodedBytes} bytes of log records; send smaller requests`)
    }
    this.decoded += bytes
  }

  /**
   * The stream for a label set: its index, or the reason its records are refused. `route` is
   * the routing key; by default it is built from the `job` and `instance` labels, or is the stream
   * itself when it has neither: one key for all of those would put them all on one shard.
   */
  stream(raw: readonly [string, string][], route?: string): number | string {
    const labels = labelPairs(raw)
    if (typeof labels === 'string') return labels
    if (labels.length === 0) return LogReject.noLabels
    if (labels.length > LOG.maxLabels) return LogReject.tooManyLabels
    const b = new Buf(64)
    const idInput = new Buf(64)
    b.big(0n)
    b.u32(labels.length)
    let job = ''
    let instance = ''
    for (const [n, v] of labels) {
      const nb = utf8(n)
      const vb = utf8(v)
      b.u16(nb.length)
      b.bytes(nb)
      b.u16(vb.length)
      b.bytes(vb)
      idInput.bytes(nb)
      idInput.u8(0)
      idInput.bytes(vb)
      idInput.u8(0)
      if (n === 'job') job = v
      else if (n === 'instance') instance = v
    }
    const id = fnv1a64(idInput.done())
    const bytes = b.done()
    new DataView(bytes.buffer).setBigInt64(0, id, true)
    let key = ''
    for (let i = 0; i < bytes.length; i += 4096) key += String.fromCharCode(...bytes.subarray(i, i + 4096))
    const hit = this.streamByKey.get(key)
    if (hit !== undefined) return hit
    const r = route ?? (job === '' && instance === '' ? `stream=${id}` : `job=${job}\u0000instance=${instance}`)
    this.charge(bytes.length + key.length + r.length)
    const idx = this.streamBytes.length
    this.streamBytes.push(bytes)
    this.streamIds.push(id)
    this.streamByKey.set(key, idx)
    let ri = this.routeIdx.get(r)
    if (ri === undefined) {
      ri = this.routes.length
      this.routes.push(r)
      this.routeIdx.set(r, ri)
    }
    this.routeOf.push(ri)
    return idx
  }

  /** Validate one record of stream `stream` (or refuse it) and add it. */
  add(stream: number, x: LogIn): void {
    if (x.ts === null) return this.reject(LogReject.noTime)
    const ms = nsToMs(x.ts[0], x.ts[1])
    if (ms < this.minMs) return this.reject(LogReject.tooOld)
    if (ms > this.maxMs) return this.reject(LogReject.tooNew)
    if (!(x.severity >= 0 && x.severity <= 24)) return this.reject(LogReject.severity)
    if (x.traceId.length !== 0 && x.traceId.length !== 16) return this.reject(LogReject.traceId)
    if (x.spanId.length !== 0 && x.spanId.length !== 8) return this.reject(LogReject.spanId)
    if (x.over) return this.reject(LogReject.values)
    // Longer than the limit in UTF-16 units is longer in bytes too: refused before it is written.
    if (x.line.length > LOG.maxLine) return this.reject(LogReject.line)
    const h = this.heap
    const at = h.n
    const undo = (reason: string): void => {
      h.n = at
      this.reject(reason)
    }
    h.u32(stream)
    h.i64(x.ts[0], x.ts[1])
    h.i64(x.observed[0], x.observed[1])
    h.bytes(x.traceId.length === 0 ? ZERO16 : x.traceId)
    h.bytes(x.spanId.length === 0 ? ZERO8 : x.spanId)
    h.u32(x.flags >>> 0)
    h.u8(x.severity)
    for (let i = 0; i < 3; i++) h.u32(0)
    const lineLen = h.str(x.line)
    if (lineLen > LOG.maxLine) return undo(LogReject.line)
    if (x.severityText.length > LOG.maxSeverityText) return undo(LogReject.severityText)
    const stLen = h.str(x.severityText)
    if (stLen > LOG.maxSeverityText) return undo(LogReject.severityText)
    const md = metadataPairs(x.metadata, this.maxMetadataValue)
    if (typeof md === 'string') return undo(md)
    const all = withBeside(x.under, md, x.eventName, x.dropped, this.maxMetadataValue)
    if (typeof all === 'string') return undo(all)
    const m0 = h.n
    h.u16(all.count)
    // A level with more than a record may have is not written out for the few of its entries that are left to few records.
    if (all.under.pays()) writeEntries(all.under.entries(), all.own, h)
    else writeEntries(NOTHING.entries(), all.under.with(all.own), h)
    if (this.nRows >= this.limits.maxLogRecords) throw tooLarge(`more than ${this.limits.maxLogRecords} log records in one request`)
    const size = h.n - at
    this.charge(size)
    h.setU32(at + F.lens, lineLen)
    h.setU32(at + F.lens + 4, stLen)
    h.setU32(at + F.lens + 8, h.n - m0)
    if (this.nRows === this.rowAt.length) {
      const grow = (a: Uint32Array): Uint32Array => {
        const g = new Uint32Array(a.length * 2)
        g.set(a)
        return g
      }
      this.rowAt = grow(this.rowAt)
      this.rowEntry = grow(this.rowEntry)
    }
    this.rowAt[this.nRows] = at
    this.rowEntry[this.nRows] = stream
    this.nRows++
    this.received++
  }

  seal(): void {
    this.rowSeries = this.rowEntry.slice(0, this.nRows)
  }

  private sizeOf(i: number): number {
    return (i + 1 < this.nRows ? this.rowAt[i + 1]! : this.heap.n) - this.rowAt[i]!
  }

  /** Batches per slot, planned: rows in arrival order, each batch at most `maxBatchBytes`. */
  build(slotOfStream: ArrayLike<number>, maxBatchBytes: number): Map<number, PlannedBatch[]> {
    const bySlot = new Map<number, number[]>()
    for (let i = 0; i < this.nRows; i++) {
      const slot = slotOfStream[this.rowEntry[i]!]!
      let l = bySlot.get(slot)
      if (!l) bySlot.set(slot, (l = []))
      l.push(i)
    }
    const out = new Map<number, PlannedBatch[]>()
    let total = 0
    for (const [slot, rows] of bySlot) {
      const batches: PlannedBatch[] = []
      let from = 0
      while (from < rows.length) {
        const local = new Map<number, number>()
        let entryBytes = 0
        let varBytes = 0
        let size = 0
        let to = from
        for (; to < rows.length; to++) {
          const row = rows[to]!
          const entry = this.rowEntry[row]!
          const isNew = !local.has(entry)
          const e = entryBytes + (isNew ? this.streamBytes[entry]!.length : 0)
          const n = to - from + 1
          const v = this.sizeOf(row) - LOG.rowFixedBytes
          const bound = 16 + e + 8 + 49 * n + 12 * (n + 1) + varBytes + v + 8 * 12
          if (n > 1 && bound > maxBatchBytes) break
          size = bound
          if (isNew) {
            local.set(entry, local.size)
            entryBytes = e
          }
          varBytes += v
        }
        checkAppendBytes((total += size), this.limits)
        const own = rows.slice(from, to)
        batches.push({ make: () => this.encode(own, local) })
        from = to
      }
      out.set(slot, batches)
    }
    return out
  }

  private encode(rows: number[], local: Map<number, number>): Batch {
    const b = this.scratch
    b.n = 0
    b.bytes(new Uint8Array([0x56, 0x5a, 0x42, 0x31, 3, 0, 0, 0]))
    b.u32(rows.length)
    b.u32(local.size)
    for (const e of local.keys()) b.bytes(this.streamBytes[e]!)
    const heap = this.heap.b
    const view = new DataView(heap.buffer, heap.byteOffset, heap.byteLength)
    const fixed = (off: number, len: number): void => {
      b.pad8()
      for (const r of rows) {
        const at = this.rowAt[r]! + off
        b.bytes(heap.subarray(at, at + len))
      }
    }
    b.pad8()
    for (const r of rows) b.u32(local.get(this.rowEntry[r]!)!)
    fixed(F.ts, 8)
    fixed(F.observed, 8)
    fixed(F.traceId, 16)
    fixed(F.spanId, 8)
    fixed(F.flags, 4)
    fixed(F.severity, 1)
    for (let col = 0; col < 3; col++) {
      b.pad8()
      let off = 0
      b.u32(0)
      for (const r of rows) {
        off += view.getUint32(this.rowAt[r]! + F.lens + 4 * col, true)
        b.u32(off)
      }
      b.pad8()
      for (const r of rows) {
        const at = this.rowAt[r]!
        let from = at + F.data
        for (let k = 0; k < col; k++) from += view.getUint32(at + F.lens + 4 * k, true)
        b.bytes(heap.subarray(from, from + view.getUint32(at + F.lens + 4 * col, true)))
      }
    }
    b.pad8()
    return { bytes: b.done(), rows: rows.length }
  }
}

// ───────────────────────────── OTLP mapping ─────────────────────────────

/**
 * One level's attributes as metadata: key-value lists flattened by `_` (contracts/LOGS.md §1), named,
 * colliding names joined with `;`. A more specific level can replace a value and not take a name away,
 * so one name more than a record may have refuses every record of the level, and no more are collected.
 */
function level(attrs: readonly KV[], max: number, skip?: ReadonlySet<string>): Map<string, string> | string {
  const m = new Map<string, string>()
  const put = (name: string, v: AnyV): void => {
    if (m.size > LOG.maxMetadata) return
    if (v.k === 'l') {
      // A name that is too long already stays so, whatever is put behind it.
      for (const [k, x] of v.v) put(name.length > LOG.maxNameBytes ? name : `${name}_${nameChars(k)}`, x)
      return
    }
    const value = plainText(v, max)
    if (value !== '') join(m, name, value, max)
  }
  for (const [k, v] of attrs) {
    if (k === '') return LogReject.emptyKey
    if (!skip?.has(k)) put(labelName(k), v)
  }
  return m
}

/** The stream labels of an OTLP resource. */
export function otlpLabels(resource: readonly KV[]): [string, string][] | string {
  const m = new Map<string, string>()
  for (const [k, v] of resource) {
    if (k === '') return LogReject.emptyKey
    if (STREAM_LABEL_KEYS.has(k)) m.set(labelName(k), plainText(v, LOG.maxValueBytes))
  }
  if ((m.get('service_name') ?? '') === '') m.set('service_name', 'unknown_service')
  return [...m]
}

/** Entries in order, written as a record has them (contracts/BATCH.md): entry `i` is `bytes[at[i]..at[i + 1]]`. */
interface Entries {
  names: string[]
  at: number[]
  bytes: Uint8Array
}

/**
 * The metadata that every record of a resource, or of a scope in it, begins with; what is more specific replaces a value of the
 * same name. It is checked and measured once, and it is put in order and written once, when the first record that is stored needs
 * it: a record costs what it brings itself and what is stored of it, whatever stands above it.
 */
class Level {
  /** Bytes of name and value for each entry that this level adds or replaces; 0 for a value that no record may have. */
  private readonly own = new Map<string, number>()
  /** Entries, those under this level included; a name can be given another value and not be taken away. */
  readonly count: number
  /** Bytes of all their names and values. */
  readonly text: number
  /** How many have a value that no record may have. A record is stored only when it replaces them all. */
  readonly bad: number
  private all: Entries | null = null
  /** How many stored records a level over 64 KiB was put together for, one by one. */
  private uses = 0
  private readonly under: Level | undefined
  private readonly pairs: readonly Pair[]

  /** Nothing, or `pairs` over a level: names checked and in order, `''` for a value that no record may have. */
  constructor(...[under, pairs = []]: [] | [under: Level, pairs: readonly Pair[]]) {
    this.under = under
    this.pairs = pairs
    let { count, text, bad } = under ?? { count: 0, text: 0, bad: 0 }
    for (const [n, v] of pairs) {
      const had = under?.size(n)
      if (had === undefined) count++
      else if (had === 0) bad--
      else text -= had
      const bytes = v === '' ? 0 : n.length + byteLength(v)
      if (bytes === 0) bad++
      text += bytes
      this.own.set(n, bytes)
    }
    this.count = count
    this.text = text
    this.bad = bad
  }

  /** Bytes of this name's entry, 0 for a value that no record may have. */
  size(name: string): number | undefined {
    return this.own.get(name) ?? this.under?.size(name)
  }

  /** `own` and what it does not replace here, in order. */
  with(own: readonly Pair[]): readonly Pair[] {
    let all = own
    for (let l: Level | undefined = this; l !== undefined; l = l.under) if (l.pairs.length > 0) all = over(all, l.pairs)
    return all
  }

  /**
   * Whether to write all of them out, for one more record that is stored: at once if a record may have as much, and otherwise when
   * the records before this one could have had as much as it is.
   */
  pays(): boolean {
    return this.all !== null || this.text <= LOG.maxMetadataBytes || ++this.uses * LOG.maxMetadataBytes > this.text
  }

  /** All of them, written once. */
  entries(): Entries {
    if (this.all === null) {
      const all: Entries = { names: [], at: [0], bytes: EMPTY }
      if (this.under !== undefined) {
        const b = new Buf(256)
        writeEntries(this.under.entries(), this.pairs, b, all)
        all.bytes = b.done()
      }
      this.all = all
    }
    return this.all
  }
}

/** Two lists in order as one: where both have a name, the first's entry. */
function over(a: readonly Pair[], b: readonly Pair[]): Pair[] {
  const out: Pair[] = []
  let i = 0
  for (const e of b) {
    while (i < a.length && a[i]![0] < e[0]) out.push(a[i++]!)
    if (i < a.length && a[i]![0] === e[0]) continue
    out.push(e)
  }
  while (i < a.length) out.push(a[i++]!)
  return out
}

/** No level: what is above a resource, and above an entry of a Loki push. */
const NOTHING = new Level()

/** What every record of one resource and scope begins with. */
interface Under {
  /** The attributes of both. */
  attrs: Level
  /** The same with what the scope has beside its attributes, which a record has if it has room for it. */
  full: Level
  /** What that is, checked: `first` comes before what a record has beside its attributes, and `last` after it. */
  first: readonly Pair[]
  last: readonly Pair[]
}
/** Above an entry of a Loki push. */
const PUSHED: Under = { attrs: NOTHING, full: NOTHING, first: [], last: [] }

/** What an instrumentation scope has beside its attributes. */
interface Beside {
  name: string
  version: string
  dropped: number
}

/** Bytes of a string as UTF-8; a short one of ASCII, as most values are, is not encoded to know it. */
function byteLength(s: string): number {
  if (s.length > 64) return utf8(s).length
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) >= 128) return utf8(s).length
  return s.length
}

const countText = (n: number): string => (n === 0 ? '' : String(n))

/** With what a scope has beside its attributes, which is checked here, once for all of its records (contracts/LOGS.md §1). */
function underScope(attrs: Level, scope: Beside, max: number): Under {
  const mayHave = ([n, v]: Pair): boolean => v !== '' && isValue(v, max) && attrs.size(n) === undefined
  const first = ([['scope_name', scope.name], ['scope_version', scope.version]] as Pair[]).filter(mayHave)
  const last = ([['scope_dropped_attributes_count', countText(scope.dropped)]] as Pair[]).filter(mayHave)
  return { attrs, full: first.length + last.length === 0 ? attrs : new Level(attrs, [...first, ...last].sort(byName)), first, last }
}

/**
 * A record's metadata, as what it has of its own (`own`: checked, in order) over a level; or why it is refused. That is never because of
 * what stands beside the attributes: an entry of it is left out if an attribute has its name, or if the record has no room for it.
 */
function withBeside({ attrs, full, first, last }: Under, own: Pair[], eventName: string, dropped: number, max: number): { under: Level; own: Pair[]; count: number } | string {
  const isNew = ([name]: Pair): boolean => !own.some(([n]) => n === name)
  const mayHave = (e: Pair): boolean => e[1] !== '' && isValue(e[1], max) && attrs.size(e[0]) === undefined && isNew(e)
  // Nearly every record has room for all of it, and nothing but its attributes of its own.
  const beside = eventName === '' && dropped === 0 ? [] : ([['event_name', eventName], ['dropped_attributes_count', countText(dropped)]] as Pair[]).filter(mayHave)
  const whole = beside.length === 0 ? own : [...own, ...beside].sort(byName)
  const all = together(full, whole)
  if (typeof all === 'number') return { under: full, own: whole, count: all }
  let count = together(attrs, own)
  if (typeof count === 'string') return count
  if (count === LOG.maxMetadata) return { under: attrs, own, count }
  let text = attrs.text
  for (const [n, v] of own) text += n.length + byteLength(v) - (attrs.size(n) ?? 0)
  const some = [...own]
  for (const e of [...first.filter(isNew), ...beside, ...last.filter(isNew)]) {
    const bytes = full.size(e[0]) ?? e[0].length + byteLength(e[1])
    if (count === LOG.maxMetadata || text + bytes > LOG.maxMetadataBytes) continue
    some.push(e)
    text += bytes
    count++
  }
  return { under: attrs, own: some.sort(byName), count }
}

/** How many entries `own` (checked, in order) and what it stands under have together, or why a record of them is refused. */
function together(under: Level, own: readonly Pair[]): number | string {
  let { count, bad } = under
  // Bytes, but for the values of `own`, which count as characters: they can be `more` longer. Names are ASCII.
  let text = under.text
  let more = 0
  for (const [n, v] of own) {
    const had = under.size(n)
    if (had === undefined) count++
    else if (had === 0) bad--
    else text -= had
    text += n.length + v.length
    more += 2 * v.length
  }
  if (bad > 0) return LogReject.mdValue
  if (count > LOG.maxMetadata) return LogReject.mdTooMany
  if (text + more > LOG.maxMetadataBytes) {
    for (const [, v] of own) text += byteLength(v) - v.length
    if (text > LOG.maxMetadataBytes) return LogReject.mdTooLarge
  }
  return count
}

/** Writes `base` with `own` in its places, both in order; `index` is given the names and where their entries lie. */
function writeEntries(base: Entries, own: readonly Pair[], h: Buf, index?: Entries): void {
  const start = h.n
  let i = 0
  const copyTo = (end: number): void => {
    if (end === i) return
    if (index) {
      const by = h.n - start - base.at[i]!
      for (let k = i; k < end; k++) {
        index.names.push(base.names[k]!)
        index.at.push(base.at[k + 1]! + by)
      }
    }
    h.bytes(base.bytes.subarray(base.at[i], base.at[end]))
    i = end
  }
  for (const [n, v] of own) {
    // The first of the names left that does not come before this one.
    let lo = i
    let hi = base.names.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (base.names[mid]! < n) lo = mid + 1
      else hi = mid
    }
    copyTo(lo)
    if (base.names[i] === n) i++
    // A value that no record may have is only a place, which a stored record fills.
    if (v !== '') {
      h.strU16(n)
      h.strU16(v)
    }
    if (index) {
      index.names.push(n)
      index.at.push(h.n - start)
    }
  }
  copyTo(base.names.length)
}

/** The level that a resource's or a scope's attributes make over another, or why every record under it is refused. */
function levelOver(under: Level, attrs: readonly KV[], max: number, skip?: ReadonlySet<string>): Level | string {
  const m = level(attrs, max, skip)
  if (typeof m === 'string') return m
  if (m.size === 0) return under
  const own: Pair[] = []
  for (const [n, v] of m) {
    if (!isName(n)) return LogReject.mdName
    own.push([n, isValue(v, max) ? v : ''])
  }
  return new Level(under, own.sort((a, b) => cmpUtf8(a[0], b[0])))
}

interface OtlpRecord {
  time: [number, number]
  observed: [number, number]
  severity: number
  severityText: string
  body: AnyV
  attrs: KV[]
  flags: number
  traceId: Uint8Array
  spanId: Uint8Array
  eventName: string
  dropped: number
  /** Over the decode limit: refused, with what was built of it. */
  over: boolean
}

const EMPTY: Uint8Array = new Uint8Array(0)
const NO_BODY: AnyV = { k: 'n' }

/** Never written to: records are given new arrays for the times they carry. */
const ZERO2: [number, number] = [0, 0]

const newRecord = (): OtlpRecord => ({ time: ZERO2, observed: ZERO2, severity: 0, severityText: '', body: NO_BODY, attrs: [], flags: 0, traceId: EMPTY, spanId: EMPTY, eventName: '', dropped: 0, over: false })

/** Reuse one record object for every record of a request: nothing keeps it after `addOtlp`. */
function clearRecord(x: OtlpRecord): void {
  x.time = x.observed = ZERO2
  x.severity = x.flags = x.dropped = 0
  x.severityText = x.eventName = ''
  x.body = NO_BODY
  x.attrs.length = 0
  x.traceId = x.spanId = EMPTY
  x.over = false
}

function addOtlp(c: LogCollector, stream: number, under: Under, rec: OtlpRecord): void {
  const own = level(rec.attrs, c.maxMetadataValue)
  if (typeof own === 'string') return c.reject(own)
  const hasTime = rec.time[0] !== 0 || rec.time[1] !== 0
  const hasObserved = rec.observed[0] !== 0 || rec.observed[1] !== 0
  const ts = hasTime ? rec.time : hasObserved ? rec.observed : null
  if (ts !== null && ts[1] >= 0x80000000) return c.reject(LogReject.badTime)
  if (rec.observed[1] >= 0x80000000) return c.reject(LogReject.badTime)
  c.add(stream, {
    ts,
    observed: rec.observed,
    traceId: rec.traceId.length === 16 && zero(rec.traceId) ? EMPTY : rec.traceId,
    spanId: rec.spanId.length === 8 && zero(rec.spanId) ? EMPTY : rec.spanId,
    flags: rec.flags,
    severity: rec.severity,
    severityText: rec.severityText,
    // A record over the decode limit is refused before its line or metadata are looked at.
    line: rec.over || rec.body.k === 'n' ? '' : plainText(rec.body, LOG.maxLine),
    metadata: own,
    under,
    eventName: rec.eventName,
    dropped: rec.dropped,
    over: rec.over,
  })
}

/** A resource: its stream (or the reason its records are refused) and its metadata level. */
type Res = { stream: number | string; meta: Level | string }
const OVER_RESOURCE: Res = { stream: LogReject.resourceValues, meta: LogReject.resourceValues }

function otlpResource(c: LogCollector, attrs: KV[]): Res {
  const labels = otlpLabels(attrs)
  if (typeof labels === 'string') return { stream: labels, meta: labels }
  return { stream: c.stream(labels, resourceRoute(attrs)), meta: levelOver(NOTHING, attrs, c.maxMetadataValue, STREAM_LABEL_KEYS) }
}

/** What every record of this scope begins with, or why they are all refused. */
function scopeLevel(c: LogCollector, res: Res, attrs: readonly KV[], scope: Beside, over: boolean): Under | string {
  if (typeof res.stream === 'string') return res.stream
  if (typeof res.meta === 'string') return res.meta
  const meta = over ? LogReject.resourceValues : levelOver(res.meta, attrs, c.maxMetadataValue)
  return typeof meta === 'string' ? meta : underScope(meta, scope, c.maxMetadataValue)
}

// ───────────────────────────── OTLP protobuf ─────────────────────────────
//
//   ExportLogsServiceRequest { repeated ResourceLogs resource_logs = 1; }
//   ResourceLogs { Resource resource = 1; repeated ScopeLogs scope_logs = 2; }
//   ScopeLogs    { InstrumentationScope scope = 1; repeated LogRecord log_records = 2; }
//   InstrumentationScope { string name = 1; string version = 2; repeated KeyValue attributes = 3;
//                          uint32 dropped_attributes_count = 4; }
//   LogRecord    { fixed64 time_unix_nano = 1; SeverityNumber severity_number = 2;
//                  string severity_text = 3; AnyValue body = 5; repeated KeyValue attributes = 6;
//                  uint32 dropped_attributes_count = 7; fixed32 flags = 8; bytes trace_id = 9;
//                  bytes span_id = 10; fixed64 observed_time_unix_nano = 11; string event_name = 12; }
//
// A level is read twice, as for spans (src/spans.ts): first for what its children need and to
// count them, then for the children in order; nothing is kept per child between the passes.

export function decodeLogsProto(body: Uint8Array, c: LogCollector): void {
  const r = new PbReader(body)
  const x = newRecord()
  while (r.pos < r.end) {
    const tag = r.uint32()
    if (tag === 0x0a) resourceLogs(r, c, x)
    else r.skip(tag & 7)
  }
  c.seal()
}

function resourceLogs(r: PbReader, c: LogCollector, x: OtlpRecord): void {
  const end = r.len()
  const start = r.pos
  const m = c.resourceMeter.reset()
  const attrs: KV[] = []
  let scopes = 0
  while (r.pos < end) {
    const tag = r.uint32()
    if (tag === 0x0a) {
      const rend = r.len()
      while (r.pos < rend) {
        const t = r.uint32()
        if (t === 0x0a) {
          const kv = pbKeyValue(r, m)
          if (kv) attrs.push(kv)
        } else r.skip(t & 7)
      }
      r.done(rend)
    } else if (tag === 0x12) {
      scopes++
      r.pos = r.len()
    } else r.skip(tag & 7)
  }
  r.done(end)
  if (scopes === 0) return
  let res: Res | null = m.over ? OVER_RESOURCE : null
  r.pos = start
  while (r.pos < end) {
    const tag = r.uint32()
    if (tag !== 0x12) {
      r.skip(tag & 7)
      continue
    }
    const send = r.len()
    const sstart = r.pos
    const sm = c.scopeMeter.reset()
    const sattrs: KV[] = []
    const scope: Beside = { name: '', version: '', dropped: 0 }
    let records = 0
    while (r.pos < send) {
      const t = r.uint32()
      if (t === 0x0a) {
        const scend = r.len()
        while (r.pos < scend) {
          const st = r.uint32()
          if (st === 0x0a) scope.name = pbString(r)
          else if (st === 0x12) scope.version = pbString(r)
          else if (st === 0x1a) {
            const kv = pbKeyValue(r, sm)
            if (kv) sattrs.push(kv)
          } else if (st === 0x20) scope.dropped = r.uint32()
          else r.skip(st & 7)
        }
        r.done(scend)
      } else if (t === 0x12) {
        records++
        r.pos = r.len()
      } else r.skip(t & 7)
    }
    r.done(send)
    if (records === 0) continue
    res ??= otlpResource(c, attrs)
    const under = scopeLevel(c, res, sattrs, scope, sm.over)
    if (typeof under === 'string') {
      c.reject(under, records)
      continue
    }
    r.pos = sstart
    while (r.pos < send) {
      const t = r.uint32()
      if (t === 0x12) {
        pbRecord(r, c.recordMeter, x)
        addOtlp(c, res.stream as number, under, x)
      } else r.skip(t & 7)
    }
  }
  r.pos = end
}

function pbRecord(r: PbReader, m: Meter, x: OtlpRecord): void {
  const end = r.len()
  m.reset()
  clearRecord(x)
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag) {
      case 0x09:
        r.fixed64()
        x.time = [r.lo, r.hi]
        break
      case 0x10:
        r.varint64()
        x.severity = r.hi === 0 && r.lo <= 0x7fffffff ? r.lo : -1
        break
      case 0x1a:
        x.severityText = pbString(r)
        break
      case 0x2a:
        x.body = pbAnyValue(r, 0, m)
        break
      case 0x32: {
        const kv = pbKeyValue(r, m)
        if (kv) x.attrs.push(kv)
        break
      }
      case 0x38:
        x.dropped = r.uint32()
        break
      case 0x45:
        x.flags = pbFixed32(r)
        break
      case 0x4a:
        x.traceId = pbBytes(r)
        break
      case 0x52:
        x.spanId = pbBytes(r)
        break
      case 0x59:
        r.fixed64()
        x.observed = [r.lo, r.hi]
        break
      case 0x62:
        x.eventName = pbString(r)
        break
      default:
        r.skip(tag & 7)
    }
  }
  r.done(end)
  x.over = m.over
}

// ─────────────────────────────── OTLP JSON ───────────────────────────────

const SEVERITIES = (() => {
  const names = ['UNSPECIFIED', 'TRACE', 'TRACE2', 'TRACE3', 'TRACE4', 'DEBUG', 'DEBUG2', 'DEBUG3', 'DEBUG4', 'INFO', 'INFO2', 'INFO3', 'INFO4', 'WARN', 'WARN2', 'WARN3', 'WARN4', 'ERROR', 'ERROR2', 'ERROR3', 'ERROR4', 'FATAL', 'FATAL2', 'FATAL3', 'FATAL4']
  return names.map((n) => `SEVERITY_NUMBER_${n}`)
})()

function jsonTime(v: unknown, what: string): [number, number] {
  const n = jsonInt(v, what) ?? 0n
  if (n < 0n) bad(`${what} is negative`)
  return nsHalves(n) ?? [0, 0x80000000]
}

// What stands beside the attributes costs no record (contracts/LOGS.md §1): of the wrong type, it is as if it were not there.
const besideText = (v: unknown): string => (typeof v === 'string' ? v : '')

export function decodeLogsJson(body: Uint8Array, c: LogCollector): void {
  checkJsonTokens(body, c.limits.maxJsonTokens)
  const root = parseJson(body, 'OTLP JSON')
  const rec = newRecord()
  for (const rlRaw of list(root.resourceLogs, 'resourceLogs')) {
    const rl = object(rlRaw, 'resourceLogs[]')
    const m = c.resourceMeter.reset()
    const attrs = jsonAttrs(object(rl.resource, 'resource').attributes, m)
    let res: Res | null = m.over ? OVER_RESOURCE : null
    for (const slRaw of list(rl.scopeLogs, 'scopeLogs')) {
      const sl = object(slRaw, 'scopeLogs[]')
      const sm = c.scopeMeter.reset()
      const own = object(sl.scope, 'scope')
      const sattrs = jsonAttrs(own.attributes, sm)
      const scope: Beside = { name: besideText(own.name), version: besideText(own.version), dropped: droppedCount(own.droppedAttributesCount) }
      const records = list(sl.logRecords, 'logRecords')
      if (records.length === 0) continue
      res ??= otlpResource(c, attrs)
      const under = scopeLevel(c, res, sattrs, scope, sm.over)
      if (typeof under === 'string') {
        c.reject(under, records.length)
        continue
      }
      for (const raw of records) {
        const x = object(raw, 'logRecords[]')
        const rm = c.recordMeter.reset()
        const sev = x.severityNumber
        rec.time = jsonTime(x.timeUnixNano, 'timeUnixNano')
        rec.observed = jsonTime(x.observedTimeUnixNano, 'observedTimeUnixNano')
        rec.severity = typeof sev === 'string' ? SEVERITIES.indexOf(sev) : sev === undefined || sev === null ? 0 : typeof sev === 'number' && Number.isInteger(sev) ? sev : bad('severityNumber is not an enum')
        rec.severityText = text(x.severityText, 'severityText')
        rec.body = jsonAny(x.body, 0, rm)
        rec.attrs = jsonAttrs(x.attributes, rm)
        rec.flags = jsonU32(x.flags, 'flags')
        rec.traceId = jsonId(x.traceId, 'traceId')
        rec.spanId = jsonId(x.spanId, 'spanId')
        rec.eventName = besideText(x.eventName)
        rec.dropped = droppedCount(x.droppedAttributesCount)
        rec.over = rm.over
        addOtlp(c, res.stream as number, under, rec)
      }
    }
  }
  c.seal()
}

// ─────────────────────────────── Loki push ───────────────────────────────

/** What `parseLabelSet` returns for a label set with more than its `max` pairs. */
export const TOO_MANY_PAIRS = 'too many pairs'

/** A byte written as an escape: `\xNN`, or `\NNN` in octal (at most `\377`). */
const BYTE_ESCAPE = /\\(?:x([0-9a-fA-F]{2})|([0-3][0-7]{2}))/y
const utf8Exact = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/**
 * A Prometheus label set as Loki's protobuf push carries it: `{name="value", ...}`, values
 * in Go's double-quoted string syntax (https://go.dev/ref/spec#String_literals), where `\u` and
 * `\U` name a character, `\x` and octal a byte. Returns the pairs, or null if it does not parse or
 * such bytes are not UTF-8, or `TOO_MANY_PAIRS` as soon as it has read more than `max` of them.
 */
export function parseLabelSet(s: string, max = Number.POSITIVE_INFINITY): [string, string][] | null | typeof TOO_MANY_PAIRS {
  let i = 0
  const ws = (): void => {
    while (i < s.length && (s[i] === ' ' || s[i] === '\t' || s[i] === '\n' || s[i] === '\r')) i++
  }
  ws()
  if (s[i] !== '{') return null
  i++
  const out: [string, string][] = []
  ws()
  if (s[i] === '}') {
    i++
    ws()
    return i === s.length ? out : null
  }
  for (;;) {
    ws()
    const start = i
    while (i < s.length && /[A-Za-z0-9_]/.test(s[i]!)) i++
    const name = s.slice(start, i)
    if (name === '') return null
    ws()
    if (s[i] !== '=') return null
    i++
    ws()
    if (s[i] !== '"') return null
    i++
    // A value over the limit is refused for it: the rest of it is read for its syntax only.
    let v = ''
    const add = (x: string): void => {
      if (v.length <= LOG.maxValueBytes) v += x.slice(0, LOG.maxValueBytes + 1 - v.length)
    }
    for (;;) {
      if (i >= s.length) return null
      // Up to the next quote or escape at once.
      const from = i
      while (i < s.length && s[i] !== '"' && s[i] !== '\\') i++
      if (i > from) add(s.slice(from, i))
      if (i >= s.length) return null
      if (s[i++] === '"') break
      const e = s[i++]
      const simple: Record<string, string> = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', '"': '"', "'": "'" }
      if (e !== undefined && simple[e] !== undefined) add(simple[e])
      else if (e === 'u' || e === 'U') {
        const n = e === 'u' ? 4 : 8
        const h = s.slice(i, i + n)
        if (h.length !== n || !/^[0-9a-fA-F]+$/.test(h)) return null
        i += n
        const cp = parseInt(h, 16)
        if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null
        add(String.fromCodePoint(cp))
      } else {
        // Whatever stands around them is whole characters, so the bytes of one run spell theirs alone.
        const run: number[] = []
        let n = 0
        BYTE_ESCAPE.lastIndex = i - 2
        for (let m = BYTE_ESCAPE.exec(s); m; m = BYTE_ESCAPE.exec(s)) {
          if (n++ < LOG.maxValueBytes) run.push(m[1] !== undefined ? parseInt(m[1], 16) : parseInt(m[2]!, 8))
          i = BYTE_ESCAPE.lastIndex
        }
        if (n === 0) return null
        try {
          // More bytes than a value may have are not looked at: it is refused for its length.
          add(n > LOG.maxValueBytes ? ' '.repeat(LOG.maxValueBytes + 1) : utf8Exact.decode(Uint8Array.from(run)))
        } catch {
          return null
        }
      }
    }
    if (out.length >= max) return TOO_MANY_PAIRS
    BUILT.n++
    out.push([name, v])
    ws()
    if (s[i] === ',') {
      i++
      ws()
      if (s[i] === '}') {
        i++
        break
      }
      continue
    }
    if (s[i] === '}') {
      i++
      break
    }
    return null
  }
  ws()
  return i === s.length ? out : null
}

/** A push that holds no stream: its sender has something else in mind, and a 204 would say that it is stored. */
const noStreams = (): never => {
  throw badRequest('no streams in the push')
}

/** The stream of a pushed stream's labels, or why its entries are refused. */
function lokiStream(c: LogCollector, labels: [string, string][] | null | typeof TOO_MANY_PAIRS): number | string {
  if (labels === null) return LogReject.labelSyntax
  if (labels === TOO_MANY_PAIRS) return LogReject.labelPairs
  return c.stream(labels)
}

//   PushRequest   { repeated StreamAdapter streams = 1; }
//   StreamAdapter { string labels = 1; repeated EntryAdapter entries = 2; uint64 hash = 3; }
//   EntryAdapter  { google.protobuf.Timestamp timestamp = 1; string line = 2;
//                   repeated LabelPairAdapter structuredMetadata = 3; repeated LabelPairAdapter parsed = 4; }
//   Timestamp     { int64 seconds = 1; int32 nanos = 2; }
//   LabelPairAdapter { string name = 1; string value = 2; }

export function decodeLokiProto(body: Uint8Array, c: LogCollector): void {
  const r = new PbReader(body)
  const m = c.recordMeter
  const md = new Map<string, string>()
  const x: LogIn = { ts: null, observed: ZERO2, traceId: EMPTY, spanId: EMPTY, flags: 0, severity: 0, severityText: '', line: '', metadata: md, under: PUSHED, eventName: '', dropped: 0, over: false }
  let streams = 0
  while (r.pos < r.end) {
    const tag = r.uint32()
    if (tag !== 0x0a) {
      r.skip(tag & 7)
      continue
    }
    streams++
    const end = r.len()
    const start = r.pos
    let labels = ''
    let entries = 0
    while (r.pos < end) {
      const t = r.uint32()
      if (t === 0x0a) labels = pbString(r)
      else if (t === 0x12) {
        entries++
        r.pos = r.len()
      } else r.skip(t & 7)
    }
    r.done(end)
    if (entries === 0) continue
    const stream = lokiStream(c, parseLabelSet(labels, DECODE.maxValues))
    if (typeof stream === 'string') {
      c.reject(stream, entries)
      r.pos = end
      continue
    }
    r.pos = start
    while (r.pos < end) {
      const t0 = r.uint32()
      if (t0 !== 0x12) {
        r.skip(t0 & 7)
        continue
      }
      const eend = r.len()
      m.reset()
      let ts: [number, number] | null = ZERO2
      let line = ''
      md.clear()
      while (r.pos < eend) {
        const t = r.uint32()
        if (t === 0x0a) {
          const tend = r.len()
          let seconds = 0n
          let nanos = 0n
          while (r.pos < tend) {
            const tt = r.uint32()
            if (tt === 0x08) {
              r.varint64()
              seconds = r.int64Big()
            } else if (tt === 0x10) {
              r.varint64()
              nanos = BigInt.asIntN(32, r.int64Big())
            } else r.skip(tt & 7)
          }
          r.done(tend)
          ts = nanos < 0n || nanos > 999_999_999n ? null : nsHalves(seconds * 1_000_000_000n + nanos)
        } else if (t === 0x12) line = pbString(r)
        else if (t === 0x1a) {
          const mend = r.len()
          const ok = m.take()
          let n = ''
          let v = ''
          while (r.pos < mend) {
            const mt = r.uint32()
            if (ok && mt === 0x0a) n = pbString(r)
            else if (ok && mt === 0x12) v = pbString(r)
            else r.skip(mt & 7)
          }
          r.done(mend)
          if (ok) {
            BUILT.n++
            putOwn(md, n, v, c.maxMetadataValue)
          }
        } else r.skip(t & 7)
      }
      r.done(eend)
      if (ts === null) {
        c.reject(LogReject.badTime)
        continue
      }
      x.ts = ts
      x.line = line
      x.over = m.over
      c.add(stream, x)
    }
    r.pos = end
  }
  if (streams === 0) noStreams()
  c.seal()
}

/** A name in an error message: all of it if it is short. */
const quoted = (name: string): string => JSON.stringify(name.length > 200 ? `${name.slice(0, 200)}...` : name)

const malformed = (what: string): never => {
  throw badRequest(`malformed Loki push JSON: ${what}`)
}

/** `{"streams":[{"stream":{...},"values":[["<ns>","<line>"(, {metadata})], ...]}]}` */
export function decodeLokiJson(body: Uint8Array, c: LogCollector): void {
  checkJsonTokens(body, c.limits.maxJsonTokens)
  const root = parseJson(body, 'Loki push JSON')
  const streams = root.streams ?? []
  if (!Array.isArray(streams)) malformed('streams is not an array')
  if ((streams as unknown[]).length === 0) noStreams()
  const m = c.recordMeter
  const md = new Map<string, string>()
  const x: LogIn = { ts: null, observed: ZERO2, traceId: EMPTY, spanId: EMPTY, flags: 0, severity: 0, severityText: '', line: '', metadata: md, under: PUSHED, eventName: '', dropped: 0, over: false }
  for (const sRaw of streams as unknown[]) {
    if (typeof sRaw !== 'object' || sRaw === null || Array.isArray(sRaw)) malformed('a stream is not an object')
    const s = sRaw as Record<string, unknown>
    // Loki's older form has `labels` and `entries` instead. Read as a stream of nothing, it would be acknowledged and lost.
    if (s.values === undefined || s.values === null) {
      c.reject(LogReject.noValues)
      continue
    }
    const labelsRaw = s.stream ?? {}
    if (typeof labelsRaw !== 'object' || labelsRaw === null || Array.isArray(labelsRaw)) malformed('stream is not an object')
    const labels: [string, string][] = []
    const lm = c.scopeMeter.reset()
    for (const [k, v] of Object.entries(labelsRaw as Record<string, unknown>)) {
      if (typeof v !== 'string') malformed(`label ${quoted(k)} is not a string`)
      if (lm.take()) {
        BUILT.n++
        labels.push([k, v as string])
      }
    }
    const values = s.values
    if (!Array.isArray(values)) malformed('values is not an array')
    const stream = lm.over ? LogReject.labelPairs : lokiStream(c, labels)
    if (typeof stream === 'string') {
      c.reject(stream, (values as unknown[]).length)
      continue
    }
    for (const e of values as unknown[]) {
      if (!Array.isArray(e) || e.length < 2 || e.length > 3) malformed('an entry is not [timestamp, line] or [timestamp, line, metadata]')
      const [tsRaw, line, mdRaw] = e as unknown[]
      if (typeof line !== 'string') malformed('a line is not a string')
      m.reset()
      md.clear()
      if (mdRaw !== undefined && mdRaw !== null) {
        if (typeof mdRaw !== 'object' || Array.isArray(mdRaw)) malformed('structured metadata is not an object')
        for (const [k, v] of Object.entries(mdRaw as Record<string, unknown>)) {
          if (typeof v !== 'string') malformed(`structured metadata ${quoted(k)} is not a string`)
          if (m.take()) {
            BUILT.n++
            putOwn(md, k, v as string, c.maxMetadataValue)
          }
        }
      }
      const ts = typeof tsRaw === 'string' && /^\d{1,19}$/.test(tsRaw) ? nsHalves(BigInt(tsRaw)) : null
      if (ts === null) {
        c.reject(LogReject.badTime)
        continue
      }
      x.ts = ts
      x.line = line as string
      x.over = m.over
      c.add(stream, x)
    }
  }
  c.seal()
}
