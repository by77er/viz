import { Reject } from './batch'

/**
 * Histogram and summary data points between the wire and the series table (contracts/BATCH.md,
 * "Points of several series"; design/DECISIONS.md D108).
 *
 * A point becomes several rows, in this order: one per bucket bound (label `le`) or per quantile
 * (label `quantile`), then the sum, then the count. `Distribution` holds one point while it is
 * decoded, checks it, and computes the rows' label texts and values. The protobuf and the JSON
 * decoder both fill it, so the arithmetic exists once.
 */

export const CUMULATIVE = 2
export const DELTA = 1
/** The flag of a point that says its series has ended (OTLP `DataPointFlags`). */
export const FLAG_NO_RECORDED_VALUE = 1

/** Why the points of a metric, or one point, are refused, and what the sender can change. */
export const REFUSED = {
  delta:
    "data point with delta temporality (cumulative is required: set OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=cumulative in the SDK, or use the Collector's delta_to_cumulative processor, named deltatocumulative before v0.158)",
  noTemporality: 'sum or histogram without an aggregation temporality',
  exponential:
    'exponential histogram (not stored: send explicit buckets, the SDK default, with OTEL_EXPORTER_OTLP_METRICS_DEFAULT_HISTOGRAM_AGGREGATION=explicit_bucket_histogram)',
  counts: 'histogram whose bucket counts do not match its bounds (there must be one more count than bounds)',
  bounds: 'histogram whose bounds are not in increasing order',
  quantiles: 'summary that gives one quantile twice',
  twice:
    'histogram or summary data point of a series that another metric of the same request already sent (the first is kept: the names, instrumentation scopes and attributes of the two become the same labels)',
} as const

/** What the sender is told of a gauge's or sum's points where another metric's are stored in the same series. */
export const NOTED =
  "data points of gauges or sums stored in a series that another metric of the same request sends too, mostly the same metric from another instrumentation scope (gauges and sums do not carry their scope, and of two values at one time the last is kept: add an attribute that tells the two apart, for example the scope's name with the Collector's transform processor)"

const written = new Map<number, string>()

/**
 * A bound or a quantile as a label value: an OpenMetrics canonical number, as Prometheus writes `le`
 * and `quantile`. JavaScript and Go find the same digits, the shortest that read back as the same
 * double; only where the point goes and when there is an exponent differ.
 */
export function canonicalNumber(v: number): string {
  let s = written.get(v)
  if (s === undefined) {
    s = format(v)
    if (written.size >= 1024) written.clear()
    written.set(v, s)
  }
  return s
}

function format(v: number): string {
  if (Number.isNaN(v)) return 'NaN'
  if (v === Infinity) return '+Inf'
  if (v === -Infinity) return '-Inf'
  const size = Math.abs(v)
  if (size !== 0 && (size < 1e-4 || size >= 1e6)) {
    const [digits, e] = v.toExponential().split('e') as [string, string]
    return `${digits}e${e[0]}${e.slice(1).padStart(2, '0')}`
  }
  // Between those two JavaScript writes no exponent.
  const plain = String(v)
  return plain.includes('.') ? plain : `${plain}.0`
}

/** `a` with room for `n` elements, its content kept. */
function grown<T extends Float64Array | Uint32Array | Uint8Array>(a: T, n: number): T {
  const out = new (a.constructor as new (n: number) => T)(Math.max(n, a.length * 2))
  out.set(a)
  return out
}

export class Distribution {
  tsMs = 0
  flags = 0
  countLo = 0
  countHi = 0

  /** Explicit bounds, or quantiles, as sent. */
  private at = new Float64Array(64)
  private nAt = 0
  /** Bucket counts as sent: the halves of unsigned 64-bit integers. */
  private lo = new Uint32Array(64)
  private hi = new Uint32Array(64)
  private nCounts = 0
  private hasSum = false
  /** The sum's bytes; never read as a number, so a NaN keeps its payload. */
  private readonly sum = new Uint8Array(8)
  /** The value bytes at each quantile. */
  private quantileValues = new Uint8Array(8 * 8)

  /** The rows, once `resolve` has accepted the point. */
  rows = 0
  /** How many of the rows, the first ones, carry the `le` or `quantile` label, and its text on each. */
  labelled = 0
  readonly texts: string[] = []
  /** Whether a sum row follows them (the count's row is always the last). */
  summed = false
  /** Eight bytes a row. */
  values = new Uint8Array(8 * 64)
  private view = new DataView(this.values.buffer)

  /**
   * More buckets or quantiles than one batch can hold: their number is known to be too high long
   * before their labels are written, so the arrays above never hold more.
   */
  private readonly most: number
  private over = false

  constructor(maxBatchBytes: number) {
    // A row is 20 bytes and its series' entry more than 20.
    this.most = Math.floor(maxBatchBytes / 40)
  }

  /** Start a point. */
  reset(): void {
    this.tsMs = this.flags = this.countLo = this.countHi = 0
    this.nAt = this.nCounts = 0
    this.hasSum = this.over = false
    this.sum.fill(0)
  }

  bound(v: number): void {
    if (this.nAt >= this.most) this.over = true
    if (this.over) return
    if (this.nAt === this.at.length) this.at = grown(this.at, this.nAt + 1)
    this.at[this.nAt++] = v
  }

  bucket(lo: number, hi: number): void {
    if (this.nCounts > this.most) this.over = true
    if (this.over) return
    if (this.nCounts === this.lo.length) {
      this.lo = grown(this.lo, this.nCounts + 1)
      this.hi = grown(this.hi, this.nCounts + 1)
    }
    this.lo[this.nCounts] = lo
    this.hi[this.nCounts++] = hi
  }

  /** The value at quantile `q`: eight bytes at `src[off..]`, or 0 without `src`. */
  quantile(q: number, src: Uint8Array | null, off: number): void {
    const i = this.nAt
    this.bound(q)
    if (this.over) return
    if (8 * i + 8 > this.quantileValues.length) this.quantileValues = grown(this.quantileValues, 8 * i + 8)
    for (let k = 0; k < 8; k++) this.quantileValues[8 * i + k] = src === null ? 0 : src[off + k]!
  }

  /** The sum: eight bytes at `src[off..]`. */
  setSum(src: Uint8Array, off: number): void {
    this.hasSum = true
    for (let k = 0; k < 8; k++) this.sum[k] = src[off + k]!
  }

  /** Check the point and compute its rows. Returns 0, or the reason it is refused. */
  resolve(histogram: boolean): 0 | number | string {
    if (this.over) return Reject.PointTooLarge
    const stale = (this.flags & FLAG_NO_RECORDED_VALUE) !== 0
    const fault = histogram ? this.histogramFault(stale) : this.summaryFault()
    if (fault !== null) return fault

    // A bound of +Inf is the bucket every histogram has anyway, whose count is the point's.
    const n = histogram && this.nAt > 0 && this.at[this.nAt - 1] === Infinity ? this.nAt - 1 : this.nAt
    this.labelled = histogram ? n + 1 : n
    // A stale point ends every series the metric may have; it does not say whether there was a sum.
    this.summed = histogram ? this.hasSum || stale : true
    this.rows = this.labelled + (this.summed ? 1 : 0) + 1
    if (8 * this.rows > this.values.length) {
      this.values = new Uint8Array(Math.max(8 * this.rows, 2 * this.values.length))
      this.view = new DataView(this.values.buffer)
    }
    for (let i = 0; i < n; i++) this.texts[i] = canonicalNumber(this.at[i]!)
    if (histogram) this.texts[n] = '+Inf'

    if (stale) {
      for (let i = 0; i < this.rows; i++) this.setStale(i)
      return 0
    }
    if (histogram) {
      // Cumulative counts, added as 64-bit integers and only then rounded to a double.
      let lo = 0
      let hi = 0
      for (let i = 0; i < n; i++) {
        lo += this.lo[i]!
        hi += this.hi[i]!
        if (lo >= 4294967296) {
          lo -= 4294967296
          hi++
        }
        this.view.setFloat64(8 * i, (hi >>> 0) * 4294967296 + lo, true)
      }
      this.setCount(n)
    } else this.values.set(this.quantileValues.subarray(0, 8 * n))
    if (this.summed) this.values.set(this.sum, 8 * this.labelled)
    this.setCount(this.rows - 1)
    return 0
  }

  private setCount(row: number): void {
    this.view.setFloat64(8 * row, this.countHi * 4294967296 + this.countLo, true)
  }

  /** The Prometheus staleness marker. */
  private setStale(row: number): void {
    this.view.setUint32(8 * row, 2, true)
    this.view.setUint32(8 * row + 4, 0x7ff00000, true)
  }

  private histogramFault(stale: boolean): string | null {
    const { at, nAt, nCounts } = this
    // NaN is in no order with anything, itself included.
    for (let i = 0; i < nAt; i++) if (!(i === 0 ? at[0]! === at[0]! : at[i]! > at[i - 1]!)) return REFUSED.bounds
    // A stale point has no counts to speak of. "The exception to this rule is when the length of
    // bucket_counts is 0, then the length of explicit_bounds must also be 0" (metrics.proto).
    if (!stale && nCounts !== nAt + 1 && (nCounts !== 0 || nAt !== 0)) return REFUSED.counts
    return null
  }

  /** Any order and any number is taken, as Prometheus does; one quantile twice is two values for one series. */
  private summaryFault(): string | null {
    const { at, nAt } = this
    let increasing = true
    for (let i = 1; increasing && i < nAt; i++) increasing = at[i]! > at[i - 1]!
    if (increasing) return null
    const sorted = at.slice(0, nAt).sort()
    for (let i = 1; i < nAt; i++) {
      const [a, b] = [sorted[i - 1]!, sorted[i]!]
      if (a === b || (a !== a && b !== b)) return REFUSED.quantiles
    }
    return null
  }
}
