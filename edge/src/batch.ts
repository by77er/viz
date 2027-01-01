import { tooLarge } from './errors'
import { CONTRACT, type Limits } from './limits'
import { validUtf8 } from './pb'

/**
 * The `VZB1` columnar batch (contracts/BATCH.md): canonical labels, series ids, and the
 * encoder. `Collector` is the one place every decoder feeds; it owns validation of labels
 * and timestamps, so Remote Write and OTLP cannot disagree about what a valid series is.
 */

const FNV_OFFSET = 0xcbf29ce484222325n
const FNV_PRIME = 0x100000001b3n

/**
 * FNV-1a 64 exactly as the contract states it, with BigInt. This is the reference: the
 * hot path below computes the same function on two 32-bit halves with integer arithmetic,
 * inline with the copy of the label bytes, and the tests hold the two equal on random input.
 */
export function fnv1a64(bytes: Uint8Array): bigint {
  let h = FNV_OFFSET
  for (let i = 0; i < bytes.length; i++) {
    h ^= BigInt(bytes[i]!)
    h = BigInt.asUintN(64, h * FNV_PRIME)
  }
  return BigInt.asIntN(64, h)
}

/** The bytes a series id is computed over: `name 0x00 value 0x00` per label, in order. */
export function seriesIdInput(labels: readonly (readonly [string, string])[]): Uint8Array {
  const enc = new TextEncoder()
  const parts = labels.map(([n, v]) => [enc.encode(n), enc.encode(v)] as const)
  const out = new Uint8Array(parts.reduce((a, [n, v]) => a + n.length + v.length + 2, 0))
  let p = 0
  for (const [n, v] of parts) {
    out.set(n, p)
    p += n.length + 1
    out.set(v, p)
    p += v.length + 1
  }
  return out
}

export const Reject = {
  MissingName: 1,
  DuplicateLabel: 2,
  TooManyLabels: 3,
  LabelNameTooLong: 4,
  LabelValueTooLong: 5,
  InvalidLabel: 6,
  TooOld: 7,
  TooNew: 8,
  SeriesTooLarge: 9,
  PointTooLarge: 10,
  RequestFull: 11,
} as const

const REASONS: Record<number, string> = {
  [Reject.MissingName]: 'series without a __name__ label',
  [Reject.DuplicateLabel]: 'duplicate label name',
  [Reject.TooManyLabels]: 'too many labels on one series',
  [Reject.LabelNameTooLong]: 'label name too long',
  [Reject.LabelValueTooLong]: 'label value too long',
  [Reject.InvalidLabel]: 'invalid label (empty name, NUL byte or invalid UTF-8)',
  [Reject.TooOld]: 'timestamp older than the accept window',
  [Reject.TooNew]: 'timestamp too far in the future',
  [Reject.SeriesTooLarge]: 'label set too large to fit one batch',
  [Reject.PointTooLarge]: 'histogram or summary with too many buckets or label bytes to fit one batch',
  [Reject.RequestFull]: 'histogram or summary that did not fit the limits of one request (send fewer data points per request: in the Collector, sending_queue.batch.max_size of the exporter, or send_batch_max_size of the batch processor)',
}

const utf8 = new TextDecoder()

/** Does `buf[s..e)` equal the ASCII string `lit`? */
function isAscii(buf: Uint8Array, s: number, e: number, lit: string): boolean {
  if (e - s !== lit.length) return false
  for (let i = 0; i < lit.length; i++) if (buf[s + i] !== lit.charCodeAt(i)) return false
  return true
}

/**
 * How many entries, or bytes of them, a request may have compared in vain to find its series again
 * (contracts/BATCH.md, "Decode limits"). Ordinary ones stay below a hundred: of 100,000 series about five
 * pairs share a hash of 30 bits, and each such pair costs one or a few for a point.
 */
export const MAX_COMPARED = 1 << 17

const pad8 = (n: number): number => (n + 7) & ~7

/**
 * The bytes of a whole buffer in one of `n` bytes, the old one's memory given back at once and not when
 * the garbage collector gets to it (`ArrayBuffer.prototype.transfer`, which this target's types lack).
 */
export const moved = (a: Uint8Array, n: number): Uint8Array<ArrayBuffer> => new Uint8Array((a.buffer as unknown as { transfer(n: number): ArrayBuffer }).transfer(n))

/** The size of a batch of `rows` rows whose series table entries take `tableBytes`. */
const batchBytes = (tableBytes: number, rows: number): number => pad8(16 + tableBytes) + pad8(4 * rows) + 16 * rows

/** Accumulates the validated series and rows of one request. */
export class Collector {
  // Series table: encoded entries back to back in one arena.
  private arena: Uint8Array
  private arenaLen = 0
  readonly entryOff: number[] = []
  readonly entryLen: number[] = []
  /** Distinct routing keys of this request (contracts/BATCH.md), and which one each series has. */
  readonly routes: string[] = []
  readonly routeOf: number[] = []
  private readonly routeBytes: Uint8Array[] = []
  private readonly routeByHash = new Map<number, number>()
  private readonly byHash = new Map<number, number>()
  private nextSameHash: number[] = []
  /** Mixed into the key of `byHash`, another for each request, so that which series share one is nobody's choice. */
  private readonly seed = crypto.getRandomValues(new Int32Array(2))
  /** Of `MAX_COMPARED`. */
  private compared = 0
  /** The labels `measure` kept, in the order they are stored, and how many. */
  private order = new Int32Array(64)
  private kept = 0
  /** Of the label set that `addSeries` read last as a whole: the size of its entry without the value of the last label in `offs`, where that label stands, and what the entry before it came to. */
  private readonly resume = { bytes: 0, k: 0, h0: 0, h1: 0, h2: 0, h3: 0, jobS: 0, jobE: 0, instS: 0, instE: 0, from: 0, length: 0 }

  // Rows, in arrival order.
  nRows = 0
  rowSeries = new Uint32Array(1024)
  /** 1: this row belongs to the same data point as the row before it, and is stored with it or not at all. */
  rowPart = new Uint8Array(1024)
  rowTs = new Float64Array(1024)
  rowVal = new Uint8Array(8 * 1024)
  private valView = new DataView(this.rowVal.buffer)

  /** Label bytes read so far, each label with what it was compared with to sort it and one for itself: against `limits.maxLabelBytes`. */
  labelBytes = 0
  /** From so many on a decoder looks for a point's series by the point's own attributes first (`Seen`). A test sets it to 0. */
  seenFrom = 4 << 20

  /** Samples/points seen, accepted or not. */
  received = 0
  rejectedTotal = 0
  readonly rejected = new Map<string, number>()
  /** Points that are stored and of which the sender is told something, by what that is. */
  private readonly noted = new Map<string, number>()
  /** For some of either, the first metric it is about. */
  private readonly firstIn = new Map<string, string>()

  private readonly minTs: number
  private readonly maxTs: number

  /** `bodyBytes`: size of the decoded request, a good first guess for the series table. */
  constructor(readonly limits: Limits, now: number, bodyBytes = 1 << 16) {
    this.arena = new Uint8Array(Math.min(Math.max(bodyBytes, 1 << 12), limits.maxDecodedBytes + (1 << 12), 64 << 20))
    // The accept window, clamped to the contract's range (years 1970 to 9999), so every
    // accepted timestamp is an exact i64 and its UTC day is always `YYYY-MM-DD`.
    this.minTs = Math.max(now - limits.acceptBackMs, CONTRACT.minTimestampMs)
    this.maxTs = Math.min(now + limits.acceptAheadMs, CONTRACT.maxTimestampMs)
  }

  get nSeries(): number {
    return this.entryOff.length
  }

  /**
   * The request is read, no series follows: give back what only that needed. What is left is held until
   * the shards have answered, which is far longer, beside other requests.
   */
  finish(): void {
    this.byHash.clear()
    this.nextSameHash = []
    // Not for a small gain: it is one more copy of the table.
    if (this.arena.length - this.arenaLen > 2 << 20) this.arena = moved(this.arena, this.arenaLen)
  }

  /** Bytes of the series table, against `limits.maxDecodedBytes`. */
  get decoded(): number {
    return this.arenaLen
  }

  entry(i: number): Uint8Array {
    return this.arena.subarray(this.entryOff[i]!, this.entryOff[i]! + this.entryLen[i]!)
  }

  /** The `series_id` of series `i`: the first eight bytes of its table entry. */
  seriesId(i: number): bigint {
    return new DataView(this.arena.buffer, this.arena.byteOffset + this.entryOff[i]!, 8).getBigInt64(0, true)
  }

  /** `metric`: named in the summary if it is the first refused for this reason. */
  reject(reason: number | string, count: number, metric = ''): void {
    if (count <= 0) return
    const r = typeof reason === 'string' ? reason : REASONS[reason]!
    this.rejected.set(r, (this.rejected.get(r) ?? 0) + count)
    this.first(r, metric)
    this.rejectedTotal += count
    this.received += count
  }

  /** The sender is told `what` of one more point of `metric`, which is stored. */
  note(what: string, metric: string): void {
    this.noted.set(what, (this.noted.get(what) ?? 0) + 1)
    this.first(what, metric)
  }

  private first(what: string, metric: string): void {
    if (metric !== '' && !this.firstIn.has(what)) this.firstIn.set(what, metric.length > 100 ? `${metric.slice(0, 97)}...` : metric)
  }

  /** "3 timestamp older than the accept window; 1 duplicate label name" */
  rejectionSummary(max = 512): string {
    return this.summary(this.rejected, max)
  }

  /** The same of the points that were noted. */
  noteSummary(max = 512): string {
    return this.summary(this.noted, max)
  }

  private summary(counts: ReadonlyMap<string, number>, max: number): string {
    const s = [...counts].map(([what, n]) => {
      const metric = this.firstIn.get(what)
      return `${n} ${what}${metric === undefined ? '' : `, first in ${metric}`}`
    }).join('; ')
    return s.length > max ? `${s.slice(0, max - 3)}...` : s
  }

  /**
   * Check and sort one label set without storing it. `offs` holds four offsets into `buf` per
   * label: name start, name end, value start, value end. Returns the bytes its entry takes in
   * the series table, or `-Reject` if it is refused. (NUL bytes and invalid UTF-8 are found only
   * when it is stored.)
   */
  measure(buf: Uint8Array, offs: Int32Array, n: number): number {
    const L = this.limits
    if (this.order.length < n) this.order = new Int32Array(Math.max(n, this.order.length * 2))
    const order = this.order

    // Empty-valued labels are dropped; the rest are sorted by name, byte order.
    let m = 0
    let bytes = 12
    for (let i = 0; i < n; i++) {
      const o = 4 * i
      const at = offs[o]!
      const nameLen = offs[o + 1]! - at
      const valueLen = offs[o + 3]! - offs[o + 2]!
      this.labelBytes++
      if (valueLen === 0) continue
      if (nameLen === 0) return -Reject.InvalidLabel
      if (nameLen > L.maxLabelNameBytes) return -Reject.LabelNameTooLong
      if (valueLen > L.maxLabelValueBytes) return -Reject.LabelValueTooLong
      if (m >= L.maxLabelsPerSeries) return -Reject.TooManyLabels
      bytes += 4 + nameLen + valueLen
      this.labelBytes += nameLen + valueLen
      // Insertion sort: senders almost always send labels already sorted.
      let j = m
      while (j > 0) {
        const p = 4 * order[j - 1]!
        const prev = offs[p]!
        const prevLen = offs[p + 1]! - prev
        const most = Math.min(prevLen, nameLen)
        let same = 0
        while (same < most && buf[prev + same] === buf[at + same]) same++
        this.labelBytes += same + 1
        const c = same < most ? buf[prev + same]! - buf[at + same]! : prevLen - nameLen
        if (c === 0) return -Reject.DuplicateLabel
        if (c < 0) break
        order[j] = order[j - 1]!
        j--
      }
      order[j] = i
      m++
    }
    this.kept = m

    // A batch must hold at least one row of this series: header, this entry, one row.
    if (batchBytes(bytes, 1) > L.maxBatchBytes) return -Reject.SeriesTooLarge
    return bytes
  }

  /**
   * Canonicalise one label set and add it to the series table (or find it there). `offs` as for
   * `measure`. Returns the series index, or `-Reject` if the series is invalid.
   *
   * `like`: the label set is that of the last call without it, which gave a series as all since did, but for the value of the last label in
   * `offs`, as in the buckets of a histogram. Both values are ASCII and not empty. Then only that label is read and
   * those behind it in the order of names; what stands before it is copied, with what its bytes came to.
   */
  addSeries(buf: Uint8Array, offs: Int32Array, n: number, like = false): number {
    const { resume } = this
    const last = 4 * n - 4
    const value = offs[last + 3]! - offs[last + 2]!
    const bytes = like ? resume.bytes + value : this.measure(buf, offs, n)
    if (bytes < 0) return bytes
    if (!like) resume.bytes = bytes - value
    const L = this.limits
    const order = this.order
    const m = this.kept

    if (this.arenaLen + bytes > this.arena.length) {
      // Doubling, up to the decoded-size limit and one entry past it: an entry is written there before
      // it is known to be new, and the limit checked (below). Never by one entry at a time: each time is
      // a copy of all of it.
      const need = this.arenaLen + bytes
      this.arena = moved(this.arena, Math.max(Math.min(this.arena.length * 2, L.maxDecodedBytes + L.maxBatchBytes), need))
    }
    const out = this.arena
    const start = this.arenaLen
    let p = start + 12

    // FNV-1a 64 over `name 0 value 0`, while copying the entry. The hash is kept as four parts of 16
    // bits, h3 the highest, and multiplied by the prime 2^40 + 435. No number here needs more than 30 bits:
    // keep it so. Workerd compresses pointers, and in code not yet optimised a larger number is an object on the heap. With several for each byte, 32 MiB of
    // labels took 1.3 to 8.2 s of CPU on Cloudflare (edge/README.md, "The series of a point is found again").
    let h0 = 0x2325
    let h1 = 0x8422
    let h2 = 0x9ce4
    let h3 = 0xcbf2
    let any = 0
    let hasName = like
    let jobS = 0
    let jobE = 0
    let instS = 0
    let instE = 0
    let k = 0
    if (like) {
      ;({ k, h0, h1, h2, h3, jobS, jobE, instS, instE } = resume)
      out.copyWithin(p, resume.from, resume.from + resume.length)
      p += resume.length
      this.labelBytes += bytes - 12 - resume.length
    }
    for (; k < m; k++) {
      const o = 4 * order[k]!
      if (o === last && !like) {
        resume.k = k
        resume.h0 = h0
        resume.h1 = h1
        resume.h2 = h2
        resume.h3 = h3
        resume.jobS = jobS
        resume.jobE = jobE
        resume.instS = instS
        resume.instE = instE
        resume.from = start + 12
        resume.length = p - start - 12
      }
      const ns = offs[o]!
      const ne = offs[o + 1]!
      const vs = offs[o + 2]!
      const ve = offs[o + 3]!
      for (let half = 0; half < 2; half++) {
        const from = half === 0 ? ns : vs
        const to = half === 0 ? ne : ve
        out[p++] = (to - from) & 255
        out[p++] = (to - from) >>> 8
        for (let i = from; i < to; i++) {
          const c = buf[i]!
          if (c === 0) return -Reject.InvalidLabel
          any |= c
          out[p++] = c
          h0 ^= c
          h3 = h3 * 435 + (h1 << 8)
          h2 = h2 * 435 + (h0 << 8)
          h0 *= 435
          h1 = h1 * 435 + (h0 >>> 16)
          h2 += h1 >>> 16
          h3 = (h3 + (h2 >>> 16)) & 0xffff
          h0 &= 0xffff
          h1 &= 0xffff
          h2 &= 0xffff
        }
        // The 0x00 behind it: xor with zero changes nothing, only multiply.
        h3 = h3 * 435 + (h1 << 8)
        h2 = h2 * 435 + (h0 << 8)
        h0 *= 435
        h1 = h1 * 435 + (h0 >>> 16)
        h2 += h1 >>> 16
        h3 = (h3 + (h2 >>> 16)) & 0xffff
        h0 &= 0xffff
        h1 &= 0xffff
        h2 &= 0xffff
      }
      const nameLen = ne - ns
      if (nameLen === 8) {
        if (isAscii(buf, ns, ne, '__name__')) hasName = true
        else if (isAscii(buf, ns, ne, 'instance')) {
          instS = vs
          instE = ve
        }
      } else if (nameLen === 3 && isAscii(buf, ns, ne, 'job')) {
        jobS = vs
        jobE = ve
      }
    }
    if (!hasName) return -Reject.MissingName
    if (any & 0x80 && !like) {
      for (let k = 0; k < m; k++) {
        const o = 4 * order[k]!
        if (!validUtf8(buf, offs[o]!, offs[o + 1]!) || !validUtf8(buf, offs[o + 2]!, offs[o + 3]!)) return -Reject.InvalidLabel
      }
    }
    const lo = (h1 << 16) | h0
    const hi = (h3 << 16) | h2
    // series_id i64 little-endian, then n_labels u32.
    out[start] = lo & 255
    out[start + 1] = (lo >>> 8) & 255
    out[start + 2] = (lo >>> 16) & 255
    out[start + 3] = lo >>> 24
    out[start + 4] = hi & 255
    out[start + 5] = (hi >>> 8) & 255
    out[start + 6] = (hi >>> 16) & 255
    out[start + 7] = hi >>> 24
    out[start + 8] = m & 255
    out[start + 9] = (m >>> 8) & 255
    out[start + 10] = (m >>> 16) & 255
    out[start + 11] = m >>> 24

    // Same series seen earlier in this request? Compare the whole entry, not just the id.
    // 30 bits, so the Map key stays a small integer.
    let key = Math.imul(lo ^ this.seed[0]!, 0x9e3779b1)
    key = Math.imul(key ^ (key >>> 15) ^ hi ^ this.seed[1]!, 0x85ebca6b)
    key = Math.imul(key ^ (key >>> 13), 0xc2b2ae35)
    key = (key ^ (key >>> 16)) & 0x3fffffff
    const first = this.byHash.get(key)
    for (let s = first; s !== undefined && s >= 0; s = this.nextSameHash[s]) {
      const so = this.entryOff[s]!
      let same = 0
      if (this.entryLen[s] === bytes) while (same < bytes && out[so + same] === out[start + same]) same++
      if (same === bytes) {
        // All of it was compared. (A new series is counted against the decoded size.)
        if (like) this.labelBytes += resume.length
        return s
      }
      this.compared += same + 1
      if (this.compared > MAX_COMPARED) throw tooLarge('request has series whose hashes are the same, too often to tell them apart; send them in separate requests')
    }
    if (this.entryOff.length >= L.maxSeries) throw tooLarge(`more than ${L.maxSeries} series in one request`)
    // A resource's labels are copied into every series of it: a small body can name far more
    // label bytes than it holds (edge/README.md, "Memory per request").
    if (start + bytes > L.maxDecodedBytes) throw tooLarge(`request decodes into more than ${L.maxDecodedBytes} bytes of series labels; send smaller requests`)
    const idx = this.entryOff.length
    this.entryOff.push(start)
    this.entryLen.push(bytes)
    this.routeOf.push(this.route(buf, jobS, jobE, instS, instE))
    this.nextSameHash.push(first ?? -1)
    this.byHash.set(key, idx)
    this.arenaLen = start + bytes
    return idx
  }

  /**
   * The routing key `job=<job>\u0000instance=<instance>` of a series, interned: a sender
   * repeats a handful of job/instance pairs across thousands of series, so the string is
   * built once per distinct pair and found again by comparing bytes.
   */
  private route(buf: Uint8Array, js: number, je: number, is: number, ie: number): number {
    let h = 0x811c9dc5
    for (let i = js; i < je; i++) h = Math.imul(h ^ buf[i]!, 0x01000193)
    h = Math.imul(h ^ 0x100, 0x01000193)
    for (let i = is; i < ie; i++) h = Math.imul(h ^ buf[i]!, 0x01000193)
    h &= 0x3fffffff
    const jl = je - js
    const il = ie - is
    const hit = this.routeByHash.get(h)
    if (hit !== undefined) {
      const b = this.routeBytes[hit]!
      if (b.length === jl + il + 1 && b[jl] === 0) {
        let same = true
        for (let i = 0; same && i < jl; i++) same = b[i] === buf[js + i]
        for (let i = 0; same && i < il; i++) same = b[jl + 1 + i] === buf[is + i]
        if (same) return hit
      }
    }
    // New pair (or a hash collision, which just costs a second entry for the same string).
    const bytes = new Uint8Array(jl + il + 1)
    bytes.set(buf.subarray(js, je), 0)
    bytes.set(buf.subarray(is, ie), jl + 1)
    const idx = this.routes.length
    this.routes.push(`job=${utf8.decode(buf.subarray(js, je))}\u0000instance=${utf8.decode(buf.subarray(is, ie))}`)
    this.routeBytes.push(bytes)
    this.routeByHash.set(h, idx)
    return idx
  }

  /** 0 if `ts` is inside the accept window, else the reason it is refused. */
  outside(ts: number): number {
    // Integers beyond 2^53 are far outside any window; which side depends on the sign.
    if (!(ts >= this.minTs)) return Reject.TooOld
    if (!(ts <= this.maxTs)) return Reject.TooNew
    return 0
  }

  /** Validates the timestamp and reserves a row; returns the byte offset of its value, or -1. */
  private row(series: number, ts: number): number {
    const outside = this.outside(ts)
    if (outside !== 0) {
      this.reject(outside, 1)
      return -1
    }
    this.received++
    return this.push(series, ts, 0)
  }

  /** Reserves a row; returns the byte offset of its value. */
  private push(series: number, ts: number, part: 0 | 1): number {
    const i = this.nRows
    if (i >= this.limits.maxSamples) throw tooLarge(`more than ${this.limits.maxSamples} samples in one request`)
    if (i === this.rowTs.length) {
      const cap = i * 2
      const s = new Uint32Array(cap)
      s.set(this.rowSeries)
      this.rowSeries = s
      const g = new Uint8Array(cap)
      g.set(this.rowPart)
      this.rowPart = g
      const t = new Float64Array(cap)
      t.set(this.rowTs)
      this.rowTs = t
      const v = new Uint8Array(cap * 8)
      v.set(this.rowVal)
      this.rowVal = v
      this.valView = new DataView(v.buffer)
    }
    this.rowSeries[i] = series
    this.rowPart[i] = part
    this.rowTs[i] = ts
    this.nRows = i + 1
    return i * 8
  }

  /**
   * Whether there is room for a data point of `n` series whose table entries take `bytes`
   * (contracts/BATCH.md, "Points of several series"): 0, or the reason the point is refused. It
   * must fit one batch by itself and the request must stay within its limits. Every series is
   * counted as new to the request, so the answer needs no lookup and nothing has to be undone.
   */
  room(n: number, bytes: number): number {
    const L = this.limits
    if (batchBytes(bytes, n) > L.maxBatchBytes) return Reject.PointTooLarge
    if (this.nSeries + n > L.maxSeries || this.nRows + n > L.maxSamples || this.arenaLen + bytes > L.maxDecodedBytes) return Reject.RequestFull
    return 0
  }

  /**
   * Add a data point of several series: one row for each of `series[0..n)`, all at `ts`, with the
   * eight value bytes at `values[8 * i..]`. The rows stay together (`rowPart`). The caller has
   * asked `outside` and `room`, so all of them are added.
   */
  addPoint(series: ArrayLike<number>, n: number, ts: number, values: Uint8Array): void {
    this.received++
    for (let i = 0; i < n; i++) {
      const p = this.push(series[i]!, ts, i === 0 ? 0 : 1)
      const v = this.rowVal
      for (let k = 0; k < 8; k++) v[p + k] = values[8 * i + k]!
    }
  }

  /**
   * Add a sample whose value is 8 little-endian IEEE 754 bytes at `src[off..]`. The bytes
   * are copied, never passed through a JS number, so NaN payloads survive.
   * `src === null` means the value 0 (a protobuf default).
   */
  addSampleBytes(series: number, ts: number, src: Uint8Array | null, off: number): void {
    const p = this.row(series, ts)
    if (p < 0 || src === null) return
    const v = this.rowVal
    for (let i = 0; i < 8; i++) v[p + i] = src[off + i]!
  }

  addSampleNumber(series: number, ts: number, value: number): void {
    const p = this.row(series, ts)
    if (p >= 0) this.valView.setFloat64(p, value, true)
  }

  /** The Prometheus staleness marker, NaN with bits 0x7ff0000000000002. */
  addStale(series: number, ts: number): void {
    const p = this.row(series, ts)
    if (p < 0) return
    this.valView.setUint32(p, 2, true)
    this.valView.setUint32(p + 4, 0x7ff00000, true)
  }
}

export interface Batch {
  bytes: Uint8Array<ArrayBuffer>
  rows: number
  /**
   * The `series_id` of each series table entry, in table order: what the shard meters
   * (contracts/BATCH.md). Absent for span and log batches, which are not metered.
   */
  seriesIds?: BigInt64Array
}

/** A metrics batch: always carries its series ids. */
export interface MetricBatch extends Batch {
  seriesIds: BigInt64Array
}

/**
 * A batch whose rows are decided and whose bytes are not made: together, a request's batches can take
 * several times what the request decoded into (edge/README.md, "Memory per request").
 */
export interface PlannedBatch {
  /** The batch: the same bytes each time. */
  make(): Batch
  /**
   * What is left of it without the data points that need a series in `refused`, and how many points and
   * rows those are. Only for metrics, whose series are metered.
   */
  without?(refused: ReadonlySet<bigint>): { batch: PlannedBatch | null; points: number; rows: number }
}

/** A planned metrics batch. */
export interface PlannedMetrics extends PlannedBatch {
  make(): MetricBatch
  without(refused: ReadonlySet<bigint>): { batch: PlannedMetrics | null; points: number; rows: number }
}

/** 413 when a request's batches would take more than `limits.maxAppendBytes` together. */
export function checkAppendBytes(total: number, limits: Limits): void {
  if (total > limits.maxAppendBytes) throw tooLarge(`request makes more than ${limits.maxAppendBytes} bytes of batches; send smaller requests`)
}

/**
 * Split the collected rows into `VZB1` batches: rows are grouped by `slotOf(series)`,
 * and each slot's rows are cut into batches of at most `maxBatchBytes`. A cut is only ever
 * made between data points: the rows of one point are in one batch, and a batch holds at
 * least one point. Rows are in arrival order, but for the samples of one series, which are
 * put together (`bySeries`).
 */
export function buildBatches(c: Collector, slotOfSeries: ArrayLike<number>, maxBatchBytes: number): Map<number, PlannedMetrics[]> {
  c.finish()
  const nSeries = c.nSeries
  const order = bySeries(c)
  const counts = new Map<number, number>()
  for (let r = 0; r < c.nRows; r++) {
    const slot = slotOfSeries[c.rowSeries[r]!]!
    counts.set(slot, (counts.get(slot) ?? 0) + 1)
  }
  const rowsOf = new Map<number, { rows: Uint32Array; n: number }>()
  for (const [slot, n] of counts) rowsOf.set(slot, { rows: new Uint32Array(n), n: 0 })
  for (let i = 0; i < c.nRows; i++) {
    const r = order === null ? i : order[i]!
    const s = rowsOf.get(slotOfSeries[c.rowSeries[r]!]!)!
    s.rows[s.n++] = r
  }

  // `stamp[series] === gen` means that `local[series]` is about the batch in hand: its place in the
  // batch's series table, or whether it was refused.
  const stamp = new Int32Array(nSeries)
  const local = new Int32Array(nSeries)
  let gen = 0
  /** The batch that starts at `rows[from]`: where it ends, and its series table. */
  const cut = (rows: Uint32Array, from: number): Cut => {
    gen++
    const series: number[] = []
    let tableBytes = 0
    // Where the last point began: the batch ends there if that point does not fit.
    let point = from
    let pointBytes = 0
    for (let to = from; to < rows.length; to++) {
      if (c.rowPart[rows[to]!] === 0) {
        point = to
        pointBytes = tableBytes
      }
      const s = c.rowSeries[rows[to]!]!
      const isNew = stamp[s] !== gen
      const table = tableBytes + (isNew ? c.entryLen[s]! : 0)
      if (point > from && batchBytes(table, to - from + 1) > maxBatchBytes) {
        return { to: point, series, tableBytes: pointBytes }
      }
      if (isNew) {
        stamp[s] = gen
        local[s] = series.length
        series.push(s)
        tableBytes = table
      }
    }
    return { to: rows.length, series, tableBytes }
  }
  /** The batch of these rows, which are known to fit one. */
  const planned = (rows: Uint32Array): PlannedMetrics => ({
    make: () => encodeBatch(c, cut(rows, 0), rows, local),
    without(refused) {
      gen++
      const out = (row: number): boolean => {
        const s = c.rowSeries[row]!
        if (stamp[s] !== gen) {
          stamp[s] = gen
          local[s] = refused.has(c.seriesId(s)) ? 1 : 0
        }
        return local[s] === 1
      }
      const left = new Uint32Array(rows.length)
      let n = 0
      let points = 0
      for (let from = 0, to = 0; from < rows.length; from = to) {
        let whole = true
        do {
          if (out(rows[to]!)) whole = false
          to++
        } while (to < rows.length && c.rowPart[rows[to]!] === 1)
        if (!whole) points++
        else for (let i = from; i < to; i++) left[n++] = rows[i]!
      }
      return { batch: n > 0 ? planned(left.slice(0, n)) : null, points, rows: rows.length - n }
    },
  })
  const batches = new Map<number, PlannedMetrics[]>()
  let total = 0
  for (const [slot, { rows }] of rowsOf) {
    const list: PlannedMetrics[] = []
    for (let from = 0; from < rows.length; ) {
      const { to, tableBytes } = cut(rows, from)
      checkAppendBytes((total += batchBytes(tableBytes, to - from)), c.limits)
      list.push(planned(rows.subarray(from, to)))
      from = to
    }
    batches.set(slot, list)
  }
  return batches
}

/**
 * The rows in the order they are written, with the data points of one series next to each other, so that
 * its labels are in as few batches as can be; null if they arrived so, as most requests do. Points of
 * several series go by the last of these, the count, which the points of one histogram share even if
 * their bounds differ. The points of one series stay in the order they arrived.
 */
function bySeries(c: Collector): Uint32Array | null {
  const n = c.nRows
  /** The row after the point that begins at `from`. */
  const end = (from: number): number => {
    let to = from + 1
    while (to < n && c.rowPart[to] === 1) to++
    return to
  }
  // A counting sort: `at[s]` is where the next row of the points that go by series `s` is written.
  const at = new Uint32Array(c.nSeries + 1)
  let sorted = true
  let last = 0
  for (let from = 0; from < n; ) {
    const to = end(from)
    const s = c.rowSeries[to - 1]!
    if (s < last) sorted = false
    last = s
    at[s + 1]! += to - from
    from = to
  }
  if (sorted) return null
  for (let s = 0; s < c.nSeries; s++) at[s + 1]! += at[s]!
  const rows = new Uint32Array(n)
  for (let from = 0; from < n; ) {
    const to = end(from)
    const s = c.rowSeries[to - 1]!
    while (from < to) rows[at[s]!++] = from++
  }
  return rows
}

interface Cut {
  /** The row after the batch's last one. */
  to: number
  /** The batch's series in table order, and what their entries take. */
  series: number[]
  tableBytes: number
}

function encodeBatch(c: Collector, { series, tableBytes }: Cut, rows: Uint32Array, local: Int32Array): MetricBatch {
  const n = rows.length
  const idxAt = pad8(16 + tableBytes)
  const tsAt = idxAt + pad8(4 * n)
  const valAt = tsAt + 8 * n
  const bytes = new Uint8Array(valAt + 8 * n)
  const view = new DataView(bytes.buffer)
  bytes[0] = 0x56 // V
  bytes[1] = 0x5a // Z
  bytes[2] = 0x42 // B
  bytes[3] = 0x31 // 1
  bytes[4] = 1 // signal: metrics
  view.setUint32(8, n, true)
  view.setUint32(12, series.length, true)
  let p = 16
  for (const s of series) {
    bytes.set(c.entry(s), p)
    p += c.entryLen[s]!
  }
  for (let i = 0; i < n; i++) {
    const r = rows[i]!
    view.setUint32(idxAt + 4 * i, local[c.rowSeries[r]!]!, true)
    // i64 from a safe integer, without BigInt: two's complement by halves.
    const ts = c.rowTs[r]!
    let lo: number
    let hi: number
    if (ts >= 0) {
      lo = ts % 4294967296
      hi = (ts - lo) / 4294967296
    } else {
      const m = -ts - 1
      const mlo = m % 4294967296
      lo = ~mlo
      hi = ~((m - mlo) / 4294967296)
    }
    view.setUint32(tsAt + 8 * i, lo >>> 0, true)
    view.setUint32(tsAt + 8 * i + 4, hi >>> 0, true)
  }
  for (let i = 0; i < n; i++) {
    const src = rows[i]! * 8
    bytes.set(c.rowVal.subarray(src, src + 8), valAt + 8 * i)
  }
  return { bytes, rows: n, seriesIds: BigInt64Array.from(series, (s) => c.seriesId(s)) }
}
