import { type Collector, Reject } from './batch'
import { CUMULATIVE, DELTA, Distribution, NOTED, REFUSED } from './distribution'
import { HttpError, badRequest, tooLarge } from './errors'
import { CONTRACT } from './limits'
import { BUILT, FREE, Meter, SKIM, checkJsonTokens } from './meter'
import { PbReader, checkUtf8, utf8String } from './pb'
import { Seen } from './seen'
import { base64, cut, jsonText, pieceEnd } from './text'

/**
 * OTLP metrics → Prometheus-shaped samples, following the OpenTelemetry → Prometheus
 * compatibility specification at a basic level:
 *
 *  - Gauge                         → one sample per point
 *  - Sum, cumulative, monotonic    → counter: name gets `_total`
 *  - Sum, cumulative, not monotonic→ gauge
 *  - Histogram, cumulative         → `_bucket` per bound (label `le`), `_sum`, `_count`
 *  - Summary                       → one series per quantile (label `quantile`), `_sum`, `_count`
 *  - Sum or Histogram, delta or unspecified, and every ExponentialHistogram → rejected
 *    (reported in partial_success, with what the sender can change)
 *  - metric name sanitised, unit appended as a suffix
 *  - resource `service.name` (with `service.namespace/` in front if set) → `job`,
 *    `service.instance.id` → `instance`; every other resource attribute and every point
 *    attribute becomes a label with a sanitised name (point attributes win a clash)
 *  - the instrumentation scope → `otel_scope_name`, `otel_scope_version`, `otel_scope_schema_url` and
 *    `otel_scope_<attribute>` on histograms and summaries. Gauges and sums have none: where two scopes
 *    of a request send the same series both are stored in it, and the answer says so
 *  - a point flagged NO_RECORDED_VALUE becomes a Prometheus staleness marker
 *
 * The protobuf and JSON front-ends below both feed `OtlpMapper`, so the mapping exists once.
 * Each goes through the request twice: gauges and sums first, then histograms and summaries,
 * which take what the first leave of the request's limits (contracts/BATCH.md, "Decode
 * limits"): a histogram is many series, and must not cost a request its other points. Nor does
 * anything in a histogram, a summary or a scope that cannot be read: it costs the points it belongs
 * to. In a gauge, a sum or a resource it still refuses the request.
 *
 * Memory (edge/README.md, "Memory per request"): the attribute values of a resource with one of its
 * scopes, and of a data point, are counted while they are decoded (src/meter.ts). A resource over the
 * limit refuses every point under it, a scope over it its histograms and summaries, a point over it is
 * refused on its own ("label set too large to fit one batch": a series cannot hold 65,536 values), and
 * none of them is built past the limit. Names and values are built up to their own limits (src/text.ts), a
 * point's labels up to one more than a series may have, a resource's and a scope's up to the size of a batch.
 *
 * Time: a point's labels are its own and all of its resource's. They are read only for a point that has
 * a value and a time to store it at, and not twice in a row for the same series. In a request with many of them
 * the series of a point is found again by its own attributes (src/seen.ts), so that a resource's are read for
 * each series and not for each point. At most `maxLabelBytes` are read in a request.
 */

/** An attribute as it was sent: `attrText` is its value as a label. */
type Attr = readonly [key: string, value: unknown]

/** The instrumentation scope that metrics were recorded under, and the schema URL of its metrics. */
interface Scope {
  name: string
  version: string
  schemaUrl: string
  attrs: Attr[]
}

/** Why nothing under a resource or a scope can be stored: a `Reject` or a text; 0 if nothing speaks against it. */
type Refusal = number | string

const UNIT: Record<string, string> = {
  d: 'days', h: 'hours', min: 'minutes', s: 'seconds', ms: 'milliseconds', us: 'microseconds', ns: 'nanoseconds',
  By: 'bytes', KiBy: 'kibibytes', MiBy: 'mebibytes', GiBy: 'gibibytes', TiBy: 'tebibytes',
  KBy: 'kilobytes', MBy: 'megabytes', GBy: 'gigabytes', TBy: 'terabytes',
  m: 'meters', V: 'volts', A: 'amperes', J: 'joules', W: 'watts', g: 'grams',
  Cel: 'celsius', Hz: 'hertz', '%': 'percent',
}
const PER: Record<string, string> = { s: 'second', m: 'minute', min: 'minute', h: 'hour', d: 'day', w: 'week', mo: 'month', y: 'year' }

/** The longest metric name that is built: over the limit even without `_total` and a last `_`. */
const MAX_METRIC = CONTRACT.maxLabelValueBytes + 16

/** `[^a-zA-Z0-9_]` (and `:` unless allowed) → `_`, runs of `_` collapsed. Built up to `max` characters and a piece. */
function sanitise(s: string, allowColon: boolean, max: number): string {
  const other = allowColon ? /[^a-zA-Z0-9:]+/g : /[^a-zA-Z0-9]+/g
  let out = ''
  for (let i = 0; i < s.length && out.length <= max; ) {
    const end = pieceEnd(s, i)
    const piece = s.slice(i, end).replace(other, '_')
    out += piece.startsWith('_') && out.endsWith('_') ? piece.slice(1) : piece
    i = end
  }
  return out
}

/**
 * Attribute key → label name, for keys that repeat on every point. It lives as long as the isolate, so it
 * holds at most `MAX_KEYS` keys, and only short ones: longer keys are not what repeats.
 */
const labelNames = new Map<string, string>()
const MAX_KEYS = 4096
const MAX_KEY = 128

/** Attribute key → label name. */
export function labelName(key: string): string {
  let name = labelNames.get(key)
  if (name === undefined) {
    const s = sanitise(key, false, CONTRACT.maxLabelNameBytes)
    name = s.length > 0 && s.charCodeAt(0) >= 48 && s.charCodeAt(0) <= 57 ? `key_${s}` : s
    if (key.length <= MAX_KEY) {
      if (labelNames.size >= MAX_KEYS) labelNames.clear()
      labelNames.set(key, name)
    }
  }
  return name
}

function unitSuffix(unit: string, ratio: boolean): string {
  // Annotations are dropped, `{...}` from each opening brace to the next closing one. Behind the last closing
  // brace there is none, so an opening one there is not searched for its end.
  const end = unit.lastIndexOf('}') + 1
  const u = (unit.slice(0, end).replace(/\{[^}]*\}/g, '') + unit.slice(end)).trim()
  if (u === '') return ''
  if (u === '1') return ratio ? 'ratio' : ''
  const slash = u.indexOf('/')
  if (slash >= 0) {
    const a = u.slice(0, slash).trim()
    const b = u.slice(slash + 1).trim()
    if (b === '') return sanitise(UNIT[a] ?? a, false, MAX_METRIC)
    return sanitise(`${a === '' ? '' : `${UNIT[a] ?? a}_`}per_${PER[b] ?? UNIT[b] ?? b}`, false, MAX_METRIC)
  }
  return sanitise(UNIT[u] ?? u, false, MAX_METRIC)
}

/** `ratio`: whether the unit `1` is written as `_ratio`, which it is for gauges only. */
export function metricName(name: string, unit: string, counter: boolean, ratio = !counter): string {
  let n = sanitise(name, true, MAX_METRIC)
  if (n.length > 0 && n.charCodeAt(0) >= 48 && n.charCodeAt(0) <= 57) n = `_${n}`
  if (counter && n.endsWith('_total')) n = n.slice(0, -6)
  n = n.replace(/(?<=.)_+$/, '')
  const suffix = unitSuffix(unit, ratio).replace(/^_+|_+$/g, '')
  if (suffix !== '' && !n.endsWith(`_${suffix}`)) n = `${n}_${suffix}`
  if (counter) n = `${n}_total`
  return n
}

const FLAG_NO_RECORDED_VALUE = 1

type Kind = 'gauge' | 'sum' | 'histogram' | 'exponential histogram' | 'summary'

const enc = new TextEncoder()

/** Two hashes of 32 bits: what a scope, and then a metric, is known again by within a request. */
type Hashes = readonly [number, number]

/** The same for two scopes whenever name, version, schema URL and attributes are. */
function scopeHashes({ name, version, schemaUrl, attrs }: Scope): Hashes {
  let [a, b] = hashes([name, version, schemaUrl])
  // Added up, so that the order of the attributes does not matter.
  for (const [k, v] of attrs) {
    const [x, y] = hashes([k, attrText(v)])
    a += x
    b += y
  }
  return [a, b]
}

/** The hashes of a list of strings, after those of `from`. */
function hashes(strings: readonly string[], [a, b]: Hashes = [0x811c9dc5, 0x9747b28c]): Hashes {
  const add = (c: number): void => {
    a = Math.imul(a ^ c, 0x01000193)
    b = Math.imul(b ^ c, 0x5bd1e995)
  }
  for (const s of strings) {
    for (let i = 0; i < s.length; i++) add(s.charCodeAt(i))
    add(0x10000) // the end of a string: no character
  }
  return [a, b]
}

/** Behind a name or a value, and behind a point's own labels where the rows it has follow: bytes that UTF-8 never has. */
const END = 0xff
const ROWS = 0xfe

/** A metric as one of its types: its name as it is stored, its number (`metricOf`), and whether its points are several series. */
interface Named {
  name: string
  number: number
  several: boolean
}

/**
 * Label bytes are laid out in one scratch buffer, so that a point costs only its own
 * attributes:   [ resource labels … ][ scope labels … ][ __name__ = metric ][ this point's attributes … ]
 * The first part is written once per resource, the second once per scope, the third when a point
 * needs it and another one stands there. Only histograms and summaries have the second; they have three names, and after the
 * attributes one more label, `le` or `quantile`, written again for each series.
 * Every name and value has an END behind it, so that two parts with the same bytes are the same labels:
 * by them the series of a point is found again (`Seen`).
 */
export class OtlpMapper {
  private buf = new Uint8Array(1 << 14)
  private offs = new Int32Array(4 * 64)
  private p = 0
  /** Resource labels: how many, and where their bytes end. */
  private nResource = 0
  private resourceEnd = 0
  /** The same with the scope's after them: the labels that a metric's points share. */
  private nShared = 0
  private sharedEnd = 0
  /** Which slot each shared label is in, by its name. */
  private sharedSlot = new Map<string, number>()
  /** What the scope changed of the resource's: the names it added, and the labels it replaced (`replace`). */
  private readonly scopeNames: string[] = []
  private readonly scopeReplaced: number[] = []
  private metricEnd = 0
  /** Why the points under the current scope are refused, or 0. */
  private refusal: Refusal = 0
  /**
   * The current scope; the current metric, by its scope, name, unit and type; and the metric that each
   * series of the request first had a row of, or 0. A number of 2^53, so that two metrics do not get one
   * by chance; a number, so that a request of very many needs no more memory than eight bytes a series.
   */
  private scopeIs: Hashes = [0, 0]
  private metricOf = new Float64Array(256)
  /** Set by a decoder when the request has metrics whose points are several series: it goes through the request again for them. */
  several = false
  /** The labels of the current resource alone take more than a batch: nothing under it can be stored. */
  private resourceFull = false
  /** The last metric, and what it is called by its type: a metric may have many data messages, of several types. */
  private named = { name: '', unit: '', scope: this.scopeIs, as: new Map<string, Named>() }
  /** What the current metric is called, and what stands behind the shared labels in `buf`. (Every scope names its metrics anew, so that is never the name of another's.) */
  private is: Named = { name: '', number: 1, several: false }
  private laid: Named | null = null
  // Scratch for one point.
  private ownNames: string[] = []
  private ownValues: string[] = []
  private ownIndex = new Map<string, number>()
  private readonly replaced: number[] = []
  /** The attributes of the metric's last gauge or sum point, and the series they gave (or why not). */
  private last: Attr[] | null = null
  private lastSeries = 0
  // A histogram or summary: the label its first series carry, and where in `buf` the values of
  // `__name__` are for those series, for the sum's and for the count's: start and end of each.
  private partLabel: 'le' | 'quantile' = 'le'
  private readonly partNames = new Int32Array(6)
  private partSeries = new Int32Array(64)
  /** The parts of `buf` that the request had before, each under the one before it: a resource, scope and metric, and the points' own. */
  private readonly seen = new Seen()
  /** The nodes there of the labels that stand in `buf`: 0 if they were not looked for. */
  private resourceNode = 0
  private sharedNode = 0
  private metricNode = 0
  /** Of the histograms and summaries in `seen`, one after another: the bytes their series' entries take, then the series. */
  private readonly partsSeen: number[] = []
  /** What the entries of the last one's series take. */
  private partBytes = 0
  /** The histogram or summary point being decoded. */
  readonly distribution: Distribution

  constructor(private readonly c: Collector) {
    this.distribution = new Distribution(c.limits.maxBatchBytes)
  }

  /** Append a string's UTF-8 bytes at `p`; ASCII is written directly. */
  private write(s: string): void {
    const need = this.p + 3 * s.length + 1 // and a mark behind it
    if (need > this.buf.length) {
      const grown = new Uint8Array(need * 2)
      grown.set(this.buf.subarray(0, this.p))
      this.buf = grown
    }
    const buf = this.buf
    let p = this.p
    for (let i = 0; i < s.length; i++) {
      const ch = s.charCodeAt(i)
      if (ch >= 128) {
        p = this.p + enc.encodeInto(s, buf.subarray(this.p)).written
        break
      }
      buf[p++] = ch
    }
    this.p = p
  }

  private label(slot: number, name: string, value: string): void {
    if (4 * slot + 4 > this.offs.length) {
      const grown = new Int32Array(this.offs.length * 2)
      grown.set(this.offs)
      this.offs = grown
    }
    const o = 4 * slot
    this.offs[o] = this.p
    this.write(cut(name, CONTRACT.maxLabelNameBytes))
    this.offs[o + 1] = this.p
    this.buf[this.p++] = END
    this.offs[o + 2] = this.p
    this.write(cut(value, CONTRACT.maxLabelValueBytes))
    this.offs[o + 3] = this.p
    this.buf[this.p++] = END
  }

  /**
   * `labelled`, here and for a scope: for histograms and summaries, whose series carry the scope as
   * labels, and whose attributes that meet under one label name are joined in the order of their keys, as
   * the specification says and not as they arrive (design/DECISIONS.md D108; for gauges and sums that
   * would change series that are stored).
   */
  resourceAttrs(attrs: Attr[], labelled: boolean): void {
    if (labelled) attrs.sort(byKey)
    const m = new Map<string, string>()
    let service = ''
    let namespace = ''
    let size = 0
    this.resourceFull = false
    for (const [k, raw] of attrs) {
      const v = attrText(raw)
      if (k === 'service.name') service = v
      else if (k === 'service.namespace') namespace = v
      else if (k === 'service.instance.id') m.set('instance', v)
      else {
        const name = attrLabel(k)
        const had = m.get(name)
        const joined = join(had, v)
        m.set(name, joined)
        if (joined === '') continue
        size = grown(size, name, had, joined)
        if (size > this.c.limits.maxBatchBytes) {
          // More than a series may take in a batch: its points are refused, and no label is needed.
          this.resourceFull = true
          m.clear()
          break
        }
      }
    }
    if (service !== '') m.set('job', namespace !== '' ? `${namespace}/${service}` : service)
    this.p = 0
    this.sharedSlot.clear()
    this.scopeNames.length = this.scopeReplaced.length = 0
    let n = 0
    // Sorted here once, or it would be done again for every series (`Collector.measure`).
    for (const [k, v] of [...m].sort(byName)) {
      this.sharedSlot.set(k, n)
      this.label(n++, k, v)
    }
    this.nResource = this.nShared = n
    this.resourceEnd = this.sharedEnd = this.p
    this.resourceNode = 0
  }

  /** Start the metrics of a scope. `refusal`: why none of their points can be stored, or 0. */
  scope(scope: Scope, labelled: boolean, refusal: Refusal): void {
    this.refusal = refusal !== 0 ? refusal : this.resourceFull ? Reject.SeriesTooLarge : 0
    this.scopeIs = scopeHashes(scope)
    // The resource's labels as they were before the last scope.
    this.restore(this.scopeReplaced)
    for (const name of this.scopeNames) this.sharedSlot.delete(name)
    this.scopeNames.length = 0
    this.p = this.resourceEnd
    let n = this.nResource
    if (labelled) {
      const m = new Map<string, string>()
      let size = 0
      for (const [k, raw] of scope.attrs.sort(byKey)) {
        const name = attrLabel(`otel_scope_${k}`)
        const had = m.get(name)
        const joined = join(had, attrText(raw))
        m.set(name, joined)
        if (joined === '') continue
        size = grown(size, name, had, joined)
        if (size > this.c.limits.maxBatchBytes) {
          if (this.refusal === 0) this.refusal = Reject.SeriesTooLarge
          m.clear()
          break
        }
      }
      // Over an attribute that would take one of these names, also when the scope has no such field:
      // the specification drops the attribute.
      m.set('otel_scope_name', scope.name).set('otel_scope_version', scope.version).set('otel_scope_schema_url', scope.schemaUrl)
      for (const [name, v] of [...m].sort(byName)) {
        if (v === '') continue
        const slot = this.sharedSlot.get(name)
        if (slot !== undefined) this.replace(slot, name, v, this.scopeReplaced)
        else {
          this.sharedSlot.set(name, n)
          this.scopeNames.push(name)
          this.label(n++, name, v)
        }
      }
    }
    this.nShared = n
    this.sharedEnd = this.p
    this.sharedNode = 0
  }

  /** Give the label in `slot`, which is called `name`, another value; `restore` gives it its own back. */
  private replace(slot: number, name: string, value: string, replaced: number[]): void {
    const o = 4 * slot
    replaced.push(o, this.offs[o + 2]!, this.offs[o + 3]!)
    this.write(name)
    this.buf[this.p++] = END
    this.offs[o + 2] = this.p
    this.write(cut(value, CONTRACT.maxLabelValueBytes))
    this.offs[o + 3] = this.p
    this.buf[this.p++] = END
  }

  /** Undo every `replace` in the list. (None is of the same label: values of one name are joined before.) */
  private restore(replaced: number[]): void {
    for (let i = 0; i < replaced.length; i += 3) {
      const o = replaced[i]!
      this.offs[o + 2] = replaced[i + 1]!
      this.offs[o + 3] = replaced[i + 2]!
    }
    replaced.length = 0
  }

  /** Start a metric with `points` data points. False, and they are counted as refused, if none of them can be stored. */
  metric(name: string, unit: string, kind: Kind, points: number, temporality = 0, monotonic = false): boolean {
    // Nothing to name or to refuse.
    if (points === 0) return false
    this.last = null
    const several = kind === 'histogram' || kind === 'summary'
    if (this.named.scope !== this.scopeIs || this.named.name !== name || this.named.unit !== unit) this.named = { name, unit, scope: this.scopeIs, as: new Map() }
    const type = monotonic ? `${kind}, monotonic` : kind
    let is = this.named.as.get(type)
    if (is === undefined) {
      const [a, b] = hashes([name, unit, kind], this.scopeIs)
      const as = metricName(name, unit, kind === 'sum' && monotonic, kind === 'gauge' || (kind === 'sum' && !monotonic))
      this.named.as.set(type, (is = { name: as, number: (a >>> 0) * 2 ** 21 + (b >>> 11) + 1, several }))
    }
    this.is = is
    let reason: Refusal = this.refusal
    if (kind === 'exponential histogram') reason = REFUSED.exponential
    else if ((kind === 'sum' || kind === 'histogram') && temporality !== CUMULATIVE) reason = temporality === DELTA ? REFUSED.delta : REFUSED.noTemporality
    // (A gauge or sum without a name has none in its series, unless its unit or type gives it one.)
    else if (several && name === '') reason = Reject.MissingName
    if (reason !== 0) {
      this.c.reject(reason, points, reason === Reject.SeriesTooLarge ? '' : is.name)
      return false
    }
    if (several) this.partLabel = kind === 'histogram' ? 'le' : 'quantile'
    return true
  }

  /** Put the current metric's name behind the shared labels, unless it stands there. It counts as label bytes read, each time it is written. */
  private layName(): void {
    const { is } = this
    if (this.laid === is) return
    this.p = this.sharedEnd
    if (is.several) {
      this.label(this.nShared, '__name__', '')
      const suffixes = [this.partLabel === 'le' ? '_bucket' : '', '_sum', '_count']
      suffixes.forEach((suffix, i) => {
        this.partNames[2 * i] = this.p
        this.write(cut(is.name, CONTRACT.maxLabelValueBytes) + suffix)
        this.partNames[2 * i + 1] = this.p
        this.buf[this.p++] = END
      })
    } else this.label(this.nShared, '__name__', is.name)
    this.metricEnd = this.p
    this.c.labelBytes += this.metricEnd - this.sharedEnd
    this.laid = is
    this.metricNode = 0
  }

  /**
   * Whether points are looked for in `seen`: only once the request has read more label bytes than most requests
   * do. Those have each series once, and to look for it would only cost them time.
   */
  private get looks(): boolean {
    return this.c.labelBytes >= this.c.seenFrom
  }

  /** The node in `seen` of the point whose labels are laid out, or -1. */
  private pointNode(): number {
    if (!this.looks) return -1
    const { seen, buf } = this
    if (this.metricNode === 0) {
      if (this.sharedNode === 0) {
        if (this.resourceNode === 0) this.resourceNode = seen.find(0, buf, 0, this.resourceEnd)
        this.sharedNode = seen.find(this.resourceNode, buf, this.resourceEnd, this.sharedEnd)
      }
      this.metricNode = seen.find(this.sharedNode, buf, this.sharedEnd, this.metricEnd)
    }
    return seen.find(this.metricNode, buf, this.metricEnd, this.p)
  }

  rejectPoints(reason: Refusal, n: number): void {
    this.c.reject(reason, n)
  }

  /** Refuse a point of the current metric. */
  rejectPoint(reason: Refusal): void {
    this.c.reject(reason, 1, this.is.name)
  }

  /** `value` is a number, or 8 IEEE bytes at `src[off..]`, or absent. */
  point(attrs: Attr[], tsMs: number, flags: number, value: number | undefined, src?: Uint8Array, off?: number): void {
    const stale = (flags & FLAG_NO_RECORDED_VALUE) !== 0
    if (!stale && src === undefined && value === undefined) return this.c.reject('data point without a value', 1)
    const outside = this.c.outside(tsMs)
    if (outside !== 0) return this.c.reject(outside, 1)
    const series = this.seriesOf(attrs)
    if (series < 0) return this.c.reject(-series, 1)
    if (stale) this.c.addStale(series, tsMs)
    else if (src !== undefined) this.c.addSampleBytes(series, tsMs, src, off!)
    else this.c.addSampleNumber(series, tsMs, value!)
    if (this.ofAnotherMetric(series)) this.c.note(NOTED, this.is.name)
    else this.take(series)
  }

  /** The series of a gauge's or sum's point, or `-Reject`. */
  private seriesOf(attrs: Attr[]): number {
    const { last, c } = this
    if (last !== null && last.length === attrs.length && last.every(([k, v], i) => k === attrs[i]![0] && sameValue(v, attrs[i]![1]))) return this.lastSeries
    if (this.spent) throw tooLarge(`request has more than ${c.limits.maxLabelBytes} bytes of labels, those of a resource counted for each of its points; send smaller requests`)
    const n = this.layout(attrs) // before the two are looked at: it may put larger ones in their place
    const node = this.pointNode()
    const known = this.seen.get(node)
    this.lastSeries = known > 0 ? known - 1 : known < 0 ? known : c.addSeries(this.buf, this.offs, n)
    if (known === 0) this.seen.set(node, this.lastSeries < 0 ? this.lastSeries : this.lastSeries + 1)
    this.restore(this.replaced)
    this.last = attrs
    return this.lastSeries
  }

  /** Whether the request has had all the label bytes read that it may (contracts/BATCH.md, "Decode limits"). Asked before the labels of a series are read. */
  private get spent(): boolean {
    return this.c.labelBytes >= this.c.limits.maxLabelBytes
  }

  /** Whether the request already has rows in this series from another metric: two sources of one series. */
  private ofAnotherMetric(series: number): boolean {
    const metric = this.metricOf[series] ?? 0
    return metric !== 0 && metric !== this.is.number
  }

  /** The current metric has rows in this series. */
  private take(series: number): void {
    if (series >= this.metricOf.length) {
      const grown = new Float64Array(Math.max(series + 1, 2 * this.metricOf.length))
      grown.set(this.metricOf)
      this.metricOf = grown
    }
    this.metricOf[series] = this.is.number
  }

  /**
   * The point in `distribution`, a histogram's or a summary's: all of its series are stored, or
   * none and the point is counted once (contracts/BATCH.md, "Points of several series").
   */
  distributionPoint(attrs: Attr[]): void {
    const d = this.distribution
    const outside = this.c.outside(d.tsMs)
    if (outside !== 0) return this.c.reject(outside, 1)
    let reason = d.resolve(this.partLabel === 'le')
    if (reason === 0 && this.spent) reason = Reject.RequestFull
    if (reason === 0) {
      reason = this.partsOf(this.layout(attrs.sort(byKey)))
      this.restore(this.replaced)
    }
    for (let i = 0; i < d.rows && reason === 0; i++) if (this.ofAnotherMetric(this.partSeries[i]!)) reason = REFUSED.twice
    if (reason !== 0) return this.rejectPoint(reason)
    for (let i = 0; i < d.rows; i++) this.take(this.partSeries[i]!)
    this.c.addPoint(this.partSeries, d.rows, d.tsMs, d.values)
  }

  /** The series of a histogram's or summary's rows, into `partSeries`. `n`: the labels laid out. Returns 0, or why the point is refused. */
  private partsOf(n: number): number {
    const { rows, labelled, texts, summed } = this.distribution
    // Which rows a point has is one more part of what it is found again by. It stands in `buf` only for that.
    const end = this.p
    if (this.looks) {
      this.write(summed ? 's' : '')
      this.buf[this.p++] = ROWS
      for (let i = 0; i < labelled; i++) {
        this.write(texts[i]!)
        this.buf[this.p++] = END
      }
    }
    const node = this.pointNode()
    this.p = end
    const at = this.seen.get(node)
    if (this.partSeries.length < rows) this.partSeries = new Int32Array(2 * rows)
    if (at > 0) {
      for (let i = 0; i < rows; i++) this.partSeries[i] = this.partsSeen[at + i]!
      return this.c.room(rows, this.partsSeen[at - 1]!)
    }
    const refused = this.addParts(n)
    if (refused === 0 && node > 0) {
      this.seen.set(node, this.partsSeen.push(this.partBytes))
      for (let i = 0; i < rows; i++) this.partsSeen.push(this.partSeries[i]!)
    }
    return refused
  }

  /** The same for a point that the request did not have before. */
  private addParts(n: number): number {
    const { rows, labelled, texts } = this.distribution
    const c = this.c
    this.label(n, this.partLabel, '')
    const offs = this.offs
    const nameAt = 4 * this.nShared
    const partAt = 4 * n
    const textAt = this.p
    // A label of the sender's with that name gives way on the rows that need it, and stays on the sum and the count.
    const own = this.sharedSlot.get(this.partLabel) ?? (this.ownIndex.has(this.partLabel) ? this.nShared + 1 + this.ownIndex.get(this.partLabel)! : -1)
    const ownEnd = own < 0 ? 0 : offs[4 * own + 3]!

    // Which of the three names row `i` has, and its labels: the name, `le` or `quantile`, and the sender's own.
    const part = (i: number): number => (i < labelled ? 0 : i < rows - 1 ? 2 : 4)
    const row = (i: number): void => {
      offs[nameAt + 2] = this.partNames[part(i)]!
      offs[nameAt + 3] = this.partNames[part(i) + 1]!
      if (own >= 0) offs[4 * own + 3] = i < labelled ? offs[4 * own + 2]! : ownEnd
      this.p = textAt
      if (i < labelled) this.write(texts[i]!)
      offs[partAt + 2] = textAt
      offs[partAt + 3] = this.p
    }

    // The entries differ only in those labels, so the size of all of them follows from the first's:
    // a point without room is refused before any of it is hashed or stored.
    const ownBytes = own < 0 || ownEnd === offs[4 * own + 2]! ? 0 : 4 + this.partLabel.length + ownEnd - offs[4 * own + 2]!
    const varying = (i: number): number => this.partNames[part(i) + 1]! - this.partNames[part(i)]! + (i < labelled ? 4 + this.partLabel.length + texts[i]!.length : ownBytes)
    row(0)
    const first = c.measure(this.buf, offs, n + 1)
    let refused = first < 0 ? -first : 0
    if (refused === 0) {
      this.partBytes = 0
      for (let i = 0; i < rows; i++) this.partBytes += first - varying(0) + varying(i)
      refused = c.room(rows, this.partBytes)
    }

    for (let i = 0; i < rows && refused === 0; i++) {
      row(i)
      // The buckets, or quantiles, behind the first differ from it only in that label.
      const series = this.spent ? -Reject.RequestFull : c.addSeries(this.buf, offs, n + 1, i > 0 && i < labelled)
      if (series < 0) refused = -series
      else this.partSeries[i] = series
    }
    if (own >= 0) offs[4 * own + 3] = ownEnd
    return refused
  }

  /** Lay the labels of a point out after the metric's. Returns how many labels there are; `restore` must follow. */
  private layout(attrs: Attr[]): number {
    this.layName()
    this.p = this.metricEnd
    const names = this.ownNames
    const values = this.ownValues
    const index = this.ownIndex
    names.length = values.length = 0
    index.clear()
    const first = this.nShared + 1
    let used = 0
    for (const [key, raw] of attrs) {
      const name = attrLabel(key)
      const v = attrText(raw)
      // A Map, not `indexOf`: a point may carry thousands of attributes before it is refused.
      const k = index.get(name)
      if (k === undefined) {
        index.set(name, names.length)
        names.push(name)
        values.push(v)
      } else {
        if (values[k] !== '') used--
        // Two attributes of this point that sanitise to one name are joined with `;`.
        values[k] = join(values[k], v)
      }
      // One label more than a series may have is enough for the collector to refuse the point.
      if (values[k ?? names.length - 1] !== '' && ++used > this.c.limits.maxLabelsPerSeries) break
    }
    // Written once each, when every value is whole.
    for (let k = 0; k < names.length; k++) {
      const v = values[k]!
      const shared = this.sharedSlot.get(names[k]!)
      if (shared !== undefined) {
        // A point attribute replaces the label of the same name that the resource or the scope
        // has, for this point only: its value goes into that label's slot, and its own slot
        // stays empty, which the collector drops.
        this.replace(shared, names[k]!, v, this.replaced)
        this.label(first + k, '', '')
      } else this.label(first + k, names[k]!, v)
    }
    return first + names.length
  }
}

/**
 * The label for an attribute. `job` and `instance` are reserved for the resource's
 * `service.*` attributes (they are the routing key, contracts/BATCH.md "Routing"): any
 * other attribute that would land on those names is renamed `exported_job` /
 * `exported_instance`, as Prometheus does for a scraped label that clashes with a target
 * label. So a data point can never change which shard its sender's rows go to.
 */
function attrLabel(key: string): string {
  const name = labelName(key)
  return name === 'job' ? 'exported_job' : name === 'instance' ? 'exported_instance' : name
}

/** The order of a series' labels, byte order: label names are ASCII, and no two are the same. */
const byName = ([a]: Attr, [b]: Attr): number => (a < b ? -1 : 1)

/** The order in which attributes that become one label are joined. */
const byKey = ([a]: Attr, [b]: Attr): number => (a < b ? -1 : a > b ? 1 : 0)

/** Values of one label name. One that is too long already is refused, whatever else is joined to it. */
const join = (prev: string | undefined, value: string): string =>
  prev === undefined || prev === '' ? value : value === '' || prev.length > CONTRACT.maxLabelValueBytes ? prev : `${prev};${value}`

/** The size of a set of labels, `size`, once the value of `name` in it is `joined` and no longer `had`: the name counts once, a value up to one character over its limit. */
const grown = (size: number, name: string, had: string | undefined, joined: string): number =>
  size + (had ? 0 : name.length) + Math.min(joined.length, CONTRACT.maxLabelValueBytes + 1) - Math.min((had ?? '').length, CONTRACT.maxLabelValueBytes + 1)

/** Whether two values of attributes are one label value. */
const sameValue = (a: unknown, b: unknown): boolean => a === b || (typeof a === 'object' && typeof b === 'object' && attrText(a) === attrText(b))

/** An attribute's value as a label: a string as it is, anything else its JSON, built up to the limit of a label. */
function attrText(v: unknown): string {
  return typeof v === 'string' ? v : v === undefined ? '' : jsonText(v, CONTRACT.maxLabelValueBytes)
}

// ───────────────────────────── protobuf ─────────────────────────────
//
//   ExportMetricsServiceRequest { repeated ResourceMetrics resource_metrics = 1; }
//   ResourceMetrics { Resource resource = 1; repeated ScopeMetrics scope_metrics = 2; }
//   Resource        { repeated KeyValue attributes = 1; }
//   ScopeMetrics    { InstrumentationScope scope = 1; repeated Metric metrics = 2; string schema_url = 3; }
//   InstrumentationScope { string name = 1; string version = 2; repeated KeyValue attributes = 3; }
//   Metric          { string name = 1; string unit = 3; Gauge gauge = 5; Sum sum = 7;
//                     Histogram histogram = 9; ExponentialHistogram exponential_histogram = 10;
//                     Summary summary = 11; }
//   Gauge           { repeated NumberDataPoint data_points = 1; }
//   Sum             { repeated NumberDataPoint data_points = 1;
//                     AggregationTemporality aggregation_temporality = 2; bool is_monotonic = 3; }
//   Histogram       { repeated HistogramDataPoint data_points = 1;
//                     AggregationTemporality aggregation_temporality = 2; }
//   Summary         { repeated SummaryDataPoint data_points = 1; }
//   NumberDataPoint { fixed64 time_unix_nano = 3; double as_double = 4; sfixed64 as_int = 6;
//                     repeated KeyValue attributes = 7; uint32 flags = 8; }
//   HistogramDataPoint { fixed64 time_unix_nano = 3; fixed64 count = 4; optional double sum = 5;
//                     repeated fixed64 bucket_counts = 6; repeated double explicit_bounds = 7;
//                     repeated KeyValue attributes = 9; uint32 flags = 10; }
//   SummaryDataPoint { fixed64 time_unix_nano = 3; fixed64 count = 4; double sum = 5;
//                     repeated ValueAtQuantile quantile_values = 6 { double quantile = 1; double value = 2; }
//                     repeated KeyValue attributes = 7; uint32 flags = 8; }
//   KeyValue        { string key = 1; AnyValue value = 2; }
//   AnyValue        { string_value = 1; bool_value = 2; int_value = 3; double_value = 4;
//                     ArrayValue array_value = 5; KeyValueList kvlist_value = 6; bytes_value = 7; }
//
// A message's fields may arrive in any order, so a level is read twice: first for its
// scalar fields (and to count its children), then for its children in order. Nothing is kept
// per child between the two passes.

export function decodeOtlpProto(body: Uint8Array, c: Collector): void {
  const r = new PbReader(body)
  const m = new OtlpMapper(c)
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength)
  const meter = new Meter()
  // Gauges and sums, then the metrics whose points are several series, if there are any.
  for (const fields of [SINGLE, SEVERAL]) {
    r.pos = 0
    // Resources and names were read strictly the first time.
    r.lenient = fields === SEVERAL
    while (r.pos < r.end) {
      const tag = r.uint32()
      if (tag === 0x0a) resourceMetrics(r, m, view, meter, fields)
      else r.skip(tag & 7)
    }
    if (!m.several) break
  }
}

/** The data messages of a Metric, by their tags: gauge 5 and sum 7; histogram 9, exponential histogram 10 and summary 11. */
const SINGLE: Readonly<Record<number, Kind>> = { 0x2a: 'gauge', 0x3a: 'sum' }
const SEVERAL: Readonly<Record<number, Kind>> = { 0x4a: 'histogram', 0x52: 'exponential histogram', 0x5a: 'summary' }

function resourceMetrics(r: PbReader, m: OtlpMapper, view: DataView, meter: Meter, fields: Readonly<Record<number, Kind>>): void {
  const end = r.len()
  const start = r.pos
  const attrs: Attr[] = []
  meter.reset()
  let scopes = 0
  while (r.pos < end) {
    const tag = r.uint32()
    if (tag === 0x0a) {
      const rend = r.len()
      while (r.pos < rend) {
        const t = r.uint32()
        if (t === 0x0a) {
          const kv = keyValue(r, view, meter)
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
  m.resourceAttrs(attrs, fields === SEVERAL)
  const used = meter.used
  r.pos = start
  while (r.pos < end) {
    const tag = r.uint32()
    if (tag === 0x12) scopeMetrics(r, m, view, meter.reset(used), fields)
    else r.skip(tag & 7)
  }
  r.pos = end
}

/** `meter`: with the resource's values counted. */
function scopeMetrics(r: PbReader, m: OtlpMapper, view: DataView, meter: Meter, fields: Readonly<Record<number, Kind>>): void {
  const end = r.len()
  const start = r.pos
  const scope: Scope = { name: '', version: '', schemaUrl: '', attrs: [] }
  const labelled = fields === SEVERAL
  const refusal = meter.over ? Reject.SeriesTooLarge : 0
  let metrics = 0
  r.lenient = true
  while (r.pos < end) {
    const tag = r.uint32()
    if (tag === 0x0a) {
      const send = r.len()
      while (r.pos < send) {
        const t = r.uint32()
        if (t === 0x0a) scope.name = string(r)
        else if (t === 0x12) scope.version = string(r)
        else if (t === 0x1a) {
          const kv = keyValue(r, view, meter)
          if (kv) scope.attrs.push(kv)
        } else r.skip(t & 7)
      }
      r.done(send)
    } else if (tag === 0x12) {
      metrics++
      r.pos = r.len()
    } else if (tag === 0x1a) scope.schemaUrl = string(r)
    else r.skip(tag & 7)
  }
  r.done(end)
  r.lenient = labelled
  if (metrics === 0) return
  // What is wrong with the scope concerns those whose labels it is on.
  m.scope(scope, labelled, labelled && meter.over ? Reject.SeriesTooLarge : refusal)
  r.pos = start
  while (r.pos < end) {
    const tag = r.uint32()
    if (tag === 0x12) metric(r, m, view, meter, fields)
    else r.skip(tag & 7)
  }
}

const lenientUtf8 = new TextDecoder()

/** A string field, '' if it is not kept. What is not UTF-8 in it is U+FFFD, or refuses the request (`PbReader.lenient`). */
function string(r: PbReader, keep = true): string {
  const end = r.len()
  const at = r.pos
  r.pos = end
  if (r.lenient) return keep ? lenientUtf8.decode(r.buf.subarray(at, end)) : ''
  if (keep) return utf8String(r.buf, at, end)
  checkUtf8(r.buf, at, end)
  return ''
}

function metric(r: PbReader, m: OtlpMapper, view: DataView, meter: Meter, fields: Readonly<Record<number, Kind>>): void {
  const end = r.len()
  const start = r.pos
  let name = ''
  let unit = ''
  while (r.pos < end) {
    const tag = r.uint32()
    if (tag === 0x0a) name = string(r)
    else if (tag === 0x1a) unit = string(r)
    else r.skip(tag & 7)
  }
  r.done(end)
  // The data messages, in order.
  r.pos = start
  while (r.pos < end) {
    const tag = r.uint32()
    const kind = fields[tag]
    if (kind !== undefined) data(r, m, view, meter, kind, name, unit)
    else {
      if (SEVERAL[tag] !== undefined) m.several = true
      r.skip(tag & 7)
    }
  }
  r.pos = end
}

function data(r: PbReader, m: OtlpMapper, view: DataView, meter: Meter, kind: Kind, name: string, unit: string): void {
  const dend = r.len()
  const dstart = r.pos
  let points = 0
  let temporality = 0
  let monotonic = false
  while (r.pos < dend) {
    const t = r.uint32()
    if (t === 0x0a) {
      points++
      r.pos = r.len()
    } else if (t === 0x10 && kind !== 'gauge' && kind !== 'summary') temporality = r.uint32()
    else if (t === 0x18 && kind === 'sum') monotonic = r.uint32() !== 0
    else r.skip(t & 7)
  }
  r.done(dend)
  if (m.metric(name, unit, kind, points, temporality, monotonic)) {
    const point = kind === 'histogram' ? histogramDataPoint : kind === 'summary' ? summaryDataPoint : numberDataPoint
    r.pos = dstart
    while (r.pos < dend) {
      const t = r.uint32()
      if (t === 0x0a) point(r, m, view, meter)
      else r.skip(t & 7)
    }
  }
  r.pos = dend
}

/** The next eight bytes, a `*_unix_nano`, as whole milliseconds: floor(nanos / 1e6) exactly, 2^32 being 4294 * 1e6 + 967296. */
function unixMs(r: PbReader): number {
  r.fixed64()
  return r.hi * 4294 + Math.floor((r.hi * 967296 + r.lo) / 1e6)
}

function numberDataPoint(r: PbReader, m: OtlpMapper, view: DataView, meter: Meter): void {
  const end = r.len()
  const attrs: Attr[] = []
  meter.reset()
  let tsMs = 0
  let flags = 0
  let doubleAt = -1
  let int: number | undefined
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag) {
      case 0x19: // time_unix_nano, fixed64
        tsMs = unixMs(r)
        break
      case 0x21: // as_double
        doubleAt = r.fixed64At()
        int = undefined
        break
      case 0x31: // as_int, sfixed64
        r.fixed64()
        int = r.int64()
        doubleAt = -1
        break
      case 0x3a: {
        const kv = keyValue(r, view, meter)
        if (kv) attrs.push(kv)
        break
      }
      case 0x40:
        flags = r.uint32()
        break
      default:
        r.skip(tag & 7)
    }
  }
  r.done(end)
  if (meter.over) return m.rejectPoints(Reject.SeriesTooLarge, 1)
  if (doubleAt >= 0) m.point(attrs, tsMs, flags, undefined, r.buf, doubleAt)
  else m.point(attrs, tsMs, flags, int)
}

/** A HistogramDataPoint into the mapper's `distribution`. The two repeated scalar fields may be packed or not. */
function histogramDataPoint(r: PbReader, m: OtlpMapper, view: DataView, meter: Meter): void {
  const end = r.len()
  const attrs: Attr[] = []
  const d = m.distribution
  d.reset()
  meter.reset()
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag) {
      case 0x19: // time_unix_nano
        d.tsMs = unixMs(r)
        break
      case 0x21: // count
        r.fixed64()
        d.countLo = r.lo
        d.countHi = r.hi
        break
      case 0x29: // sum
        d.setSum(r.buf, r.fixed64At())
        break
      case 0x31: // one of bucket_counts
        r.fixed64()
        d.bucket(r.lo, r.hi)
        break
      case 0x32: {
        const e = r.len()
        while (r.pos < e) {
          r.fixed64()
          d.bucket(r.lo, r.hi)
        }
        r.done(e)
        break
      }
      case 0x39: // one of explicit_bounds
        d.bound(view.getFloat64(r.fixed64At(), true))
        break
      case 0x3a: {
        const e = r.len()
        while (r.pos < e) d.bound(view.getFloat64(r.fixed64At(), true))
        r.done(e)
        break
      }
      case 0x4a: {
        const kv = keyValue(r, view, meter)
        if (kv) attrs.push(kv)
        break
      }
      case 0x50:
        d.flags = r.uint32()
        break
      default:
        r.skip(tag & 7)
    }
  }
  r.done(end)
  if (meter.over) return m.rejectPoints(Reject.SeriesTooLarge, 1)
  m.distributionPoint(attrs)
}

/** A SummaryDataPoint into the mapper's `distribution`. */
function summaryDataPoint(r: PbReader, m: OtlpMapper, view: DataView, meter: Meter): void {
  const end = r.len()
  const attrs: Attr[] = []
  const d = m.distribution
  d.reset()
  meter.reset()
  while (r.pos < end) {
    const tag = r.uint32()
    switch (tag) {
      case 0x19: // time_unix_nano
        d.tsMs = unixMs(r)
        break
      case 0x21: // count
        r.fixed64()
        d.countLo = r.lo
        d.countHi = r.hi
        break
      case 0x29: // sum
        d.setSum(r.buf, r.fixed64At())
        break
      case 0x32: { // one of quantile_values; a field left out is 0
        const e = r.len()
        let quantile = 0
        let valueAt = -1
        while (r.pos < e) {
          const t = r.uint32()
          if (t === 0x09) quantile = view.getFloat64(r.fixed64At(), true)
          else if (t === 0x11) valueAt = r.fixed64At()
          else r.skip(t & 7)
        }
        r.done(e)
        d.quantile(quantile, valueAt < 0 ? null : r.buf, valueAt)
        break
      }
      case 0x3a: {
        const kv = keyValue(r, view, meter)
        if (kv) attrs.push(kv)
        break
      }
      case 0x40:
        d.flags = r.uint32()
        break
      default:
        r.skip(tag & 7)
    }
  }
  r.done(end)
  if (meter.over) return m.rejectPoints(Reject.SeriesTooLarge, 1)
  m.distributionPoint(attrs)
}

/** The deepest that an attribute's value is read. */
const MAX_DEPTH = 16

/** A KeyValue as a label: counted as one value; null when it is not built (its point or resource is over). */
function keyValue(r: PbReader, view: DataView, meter: Meter): Attr | null {
  const end = r.len()
  const keep = meter.take()
  let key = ''
  let value: unknown
  while (r.pos < end) {
    const tag = r.uint32()
    if (tag === 0x0a) key = string(r, keep)
    else if (tag === 0x12) value = anyValue(r, view, 0, keep ? meter : SKIM)
    else r.skip(tag & 7)
  }
  r.done(end)
  if (!keep || meter.over) return null
  BUILT.n++
  return [key, value]
}

/**
 * An AnyValue as a JavaScript value (for `JSON.stringify`). Every array element and key-value
 * entry is counted against `meter` before it is built; once it is over, the rest is only
 * read, with the same checks (wire, nesting, UTF-8), and nothing is built. A value nested too deep
 * puts it over and is skipped, or refuses the request (`PbReader.lenient`).
 */
function anyValue(r: PbReader, view: DataView, depth: number, meter: Meter): unknown {
  if (depth > MAX_DEPTH && !r.lenient) throw badRequest('malformed OTLP: attribute value nested too deeply')
  const end = r.len()
  let value: unknown
  if (depth > MAX_DEPTH) {
    meter.exceed()
    r.pos = end
    return value
  }
  while (r.pos < end) {
    const tag = r.uint32()
    const keep = !meter.over
    switch (tag) {
      case 0x0a: {
        const s = string(r, keep)
        if (keep) value = s
        break
      }
      case 0x10: {
        const b = r.uint32() !== 0
        if (keep) value = b
        break
      }
      case 0x18: {
        r.varint64()
        if (keep) {
          const n = r.int64()
          value = Number.isSafeInteger(n) ? n : r.int64Big().toString()
        }
        break
      }
      case 0x21: {
        const at = r.fixed64At()
        if (keep) value = view.getFloat64(at, true)
        break
      }
      case 0x2a: {
        const aend = r.len()
        const items: unknown[] | null = keep ? [] : null
        while (r.pos < aend) {
          const t = r.uint32()
          if (t === 0x0a) {
            const ok = meter.take()
            const item = anyValue(r, view, depth + 1, meter) ?? null
            if (ok && !meter.over) {
              BUILT.n++
              items!.push(item)
            }
          } else r.skip(t & 7)
        }
        r.done(aend)
        if (keep) value = items
        break
      }
      case 0x32: {
        const kend = r.len()
        const obj: Record<string, unknown> | null = keep ? {} : null
        while (r.pos < kend) {
          const t = r.uint32()
          if (t === 0x0a) {
            const kvend = r.len()
            const ok = meter.take()
            let k = ''
            let v: unknown = null
            while (r.pos < kvend) {
              const kt = r.uint32()
              if (kt === 0x0a) k = string(r, ok)
              else if (kt === 0x12) v = anyValue(r, view, depth + 1, meter) ?? null
              else r.skip(kt & 7)
            }
            r.done(kvend)
            if (ok && !meter.over) {
              BUILT.n++
              obj![k] = v
            }
          } else r.skip(t & 7)
        }
        r.done(kend)
        if (keep) value = obj
        break
      }
      case 0x3a: {
        const e = r.len()
        // As many bytes as a label may have are more than that in base64.
        if (keep) value = base64(r.buf.subarray(r.pos, Math.min(e, r.pos + CONTRACT.maxLabelValueBytes)))
        r.pos = e
        break
      }
      default:
        r.skip(tag & 7)
    }
  }
  r.done(end)
  return value
}

// ─────────────────────────────── JSON ───────────────────────────────
// The OTLP/JSON mapping: lowerCamelCase field names, 64-bit integers as decimal strings
// (numbers are accepted too), enums as integers (names are accepted too), unknown fields
// ignored.

const bad = (what: string): never => {
  throw badRequest(`malformed OTLP JSON: ${what}`)
}

/**
 * `read()`, and why it was refused, or 0: for what a histogram, a summary or a scope holds. A field that
 * is not what OTLP says it is costs the points that need it, and not the request.
 */
function faultOf(read: () => void): Refusal {
  try {
    read()
    return 0
  } catch (e) {
    if (e instanceof HttpError && e.status === 400) return e.message
    throw e
  }
}

function list(v: unknown, what: string): unknown[] {
  if (v === undefined || v === null) return []
  return Array.isArray(v) ? v : bad(`${what} is not an array`)
}

function object(v: unknown, what: string): Record<string, unknown> {
  if (v === undefined || v === null) return {}
  return typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : bad(`${what} is not an object`)
}

function text(v: unknown, what: string): string {
  if (v === undefined || v === null) return ''
  return typeof v === 'string' ? v : bad(`${what} is not a string`)
}

export function decodeOtlpJson(body: Uint8Array, c: Collector): void {
  checkJsonTokens(body, c.limits.maxJsonTokens)
  let root: unknown
  try {
    root = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
  } catch {
    throw badRequest('malformed OTLP JSON: body does not parse')
  }
  if (typeof root !== 'object' || root === null || Array.isArray(root)) bad('body is not an object')
  const m = new OtlpMapper(c)
  const meter = new Meter()
  // Gauges and sums, then the metrics whose points are several series, as `decodeOtlpProto`.
  for (const fields of [JSON_SINGLE, JSON_SEVERAL]) {
    const labelled = fields === JSON_SEVERAL
    for (const rmRaw of list((root as Record<string, unknown>).resourceMetrics, 'resourceMetrics')) {
      const rm = object(rmRaw, 'resourceMetrics[]')
      meter.reset()
      m.resourceAttrs(jsonAttrs(object(rm.resource, 'resource').attributes, meter), labelled)
      const used = meter.used
      const refusal = meter.over ? Reject.SeriesTooLarge : 0
      for (const smRaw of list(rm.scopeMetrics, 'scopeMetrics')) {
        const sm = object(smRaw, 'scopeMetrics[]')
        const scope: Scope = { name: '', version: '', schemaUrl: '', attrs: [] }
        const fault = jsonScope(sm, scope, meter.reset(used))
        // What is wrong with the scope concerns those whose labels it is on.
        m.scope(scope, labelled, labelled ? fault : refusal)
        for (const metricRaw of list(sm.metrics, 'metrics')) {
          const metric = object(metricRaw, 'metrics[]')
          const name = text(metric.name, 'metric name')
          const unit = text(metric.unit, 'metric unit')
          if (JSON_SEVERAL.some(([field]) => metric[field] != null)) m.several = true
          for (const [field, kind] of fields) {
            if (metric[field] == null) continue
            const data = object(metric[field], field)
            jsonData(m, meter, kind, name, unit, data, list(data.dataPoints, 'dataPoints'))
          }
        }
      }
    }
    if (!m.several) break
  }
}

/** The scope of a ScopeMetrics, into `scope`. Returns why it cannot be on a series, or 0. `meter`: with the resource's values counted. */
function jsonScope(sm: Record<string, unknown>, scope: Scope, meter: Meter): Refusal {
  const fault = faultOf(() => {
    const s = object(sm.scope, 'scope')
    scope.name = text(s.name, 'scope name')
    scope.version = text(s.version, 'scope version')
    scope.schemaUrl = text(sm.schemaUrl, 'schemaUrl')
    scope.attrs = jsonAttrs(s.attributes, meter, true)
  })
  return meter.over ? Reject.SeriesTooLarge : fault
}

function jsonData(m: OtlpMapper, meter: Meter, kind: Kind, name: string, unit: string, data: Record<string, unknown>, points: unknown[]): void {
  if (kind === 'gauge' || kind === 'sum') {
    if (!m.metric(name, unit, kind, points.length, temporality(data.aggregationTemporality), data.isMonotonic === true)) return
    for (const p of points) jsonPoint(m, object(p, 'dataPoints[]'), meter)
    return
  }
  let t = 0
  const fault = faultOf(() => {
    t = temporality(data.aggregationTemporality)
  })
  if (fault !== 0) return m.rejectPoints(fault, points.length)
  if (!m.metric(name, unit, kind, points.length, t)) return
  const point = kind === 'histogram' ? jsonHistogramPoint : jsonSummaryPoint
  for (const p of points) {
    const fault = faultOf(() => point(m, object(p, 'dataPoints[]'), meter))
    if (fault !== 0) m.rejectPoint(fault)
  }
}

const JSON_SINGLE: readonly (readonly [field: string, Kind])[] = [['gauge', 'gauge'], ['sum', 'sum']]
const JSON_SEVERAL: readonly (readonly [field: string, Kind])[] = [['histogram', 'histogram'], ['exponentialHistogram', 'exponential histogram'], ['summary', 'summary']]

function temporality(v: unknown): number {
  if (v === undefined || v === null) return 0
  if (typeof v === 'number') return v
  if (v === 'AGGREGATION_TEMPORALITY_CUMULATIVE') return 2
  if (v === 'AGGREGATION_TEMPORALITY_DELTA') return 1
  if (v === 'AGGREGATION_TEMPORALITY_UNSPECIFIED') return 0
  return bad('unknown aggregationTemporality')
}

const DECIMAL = /^\d{1,10}$/

function jsonPoint(m: OtlpMapper, p: Record<string, unknown>, meter: Meter): void {
  const flags = typeof p.flags === 'string' && DECIMAL.test(p.flags) ? Number(p.flags) : typeof p.flags === 'number' ? p.flags : 0
  let value: number | undefined
  if (p.asDouble !== undefined && p.asDouble !== null) value = jsonNumber(p.asDouble, 'asDouble')
  else if (p.asInt !== undefined && p.asInt !== null) value = jsonNumber(p.asInt, 'asInt')
  meter.reset()
  const attrs = jsonAttrs(p.attributes, meter)
  const ts = nanosToMs(p.timeUnixNano)
  if (meter.over) return m.rejectPoints(Reject.SeriesTooLarge, 1)
  m.point(attrs, ts, flags, value)
}

function jsonHistogramPoint(m: OtlpMapper, p: Record<string, unknown>, meter: Meter): void {
  const d = m.distribution
  jsonDistribution(d, p)
  if (p.sum !== undefined && p.sum !== null) d.setSum(doubleBytes(jsonNumber(p.sum, 'sum')), 0)
  for (const n of list(p.bucketCounts, 'bucketCounts')) {
    const count = jsonUint64(n, 'bucketCounts[]')
    d.bucket(count.lo, count.hi)
  }
  for (const b of list(p.explicitBounds, 'explicitBounds')) d.bound(jsonNumber(b, 'explicitBounds[]'))
  jsonDistributionPoint(m, p, meter)
}

function jsonSummaryPoint(m: OtlpMapper, p: Record<string, unknown>, meter: Meter): void {
  const d = m.distribution
  jsonDistribution(d, p)
  if (p.sum !== undefined && p.sum !== null) d.setSum(doubleBytes(jsonNumber(p.sum, 'sum')), 0)
  for (const raw of list(p.quantileValues, 'quantileValues')) {
    const q = object(raw, 'quantileValues[]')
    const zero = (v: unknown, what: string): number => (v === undefined || v === null ? 0 : jsonNumber(v, what))
    d.quantile(zero(q.quantile, 'quantile'), doubleBytes(zero(q.value, 'quantile value')), 0)
  }
  jsonDistributionPoint(m, p, meter)
}

/** What a histogram's and a summary's data point have in common. */
function jsonDistribution(d: Distribution, p: Record<string, unknown>): void {
  d.reset()
  d.tsMs = nanosToMs(p.timeUnixNano)
  if (p.flags !== undefined && p.flags !== null) d.flags = jsonUint64(p.flags, 'flags').lo
  if (p.count !== undefined && p.count !== null) {
    const count = jsonUint64(p.count, 'count')
    d.countLo = count.lo
    d.countHi = count.hi
  }
}

function jsonDistributionPoint(m: OtlpMapper, p: Record<string, unknown>, meter: Meter): void {
  meter.reset()
  const attrs = jsonAttrs(p.attributes, meter, true)
  if (meter.over) return m.rejectPoints(Reject.SeriesTooLarge, 1)
  m.distributionPoint(attrs)
}

const eight = new Uint8Array(8)
const eightView = new DataView(eight.buffer)

/** The bytes of a double, as protobuf has them; the same eight bytes every time. */
function doubleBytes(v: number): Uint8Array {
  eightView.setFloat64(0, v, true)
  return eight
}

/** An unsigned 64-bit integer (a decimal string, or a number), as its two halves. */
function jsonUint64(v: unknown, what: string): { lo: number; hi: number } {
  if (typeof v === 'string' && /^\d{1,20}$/.test(v)) {
    if (v.length > 15) {
      const n = BigInt(v)
      if (n < 1n << 64n) return { lo: Number(n & 0xffffffffn), hi: Number(n >> 32n) }
    } else v = Number(v)
  }
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v >= 2 ** 64) return bad(`${what} is not an unsigned integer`)
  return { lo: v % 4294967296, hi: Math.floor(v / 4294967296) }
}

function jsonNumber(v: unknown, what: string): number {
  if (typeof v === 'number') return v
  if (typeof v === 'string' && v.trim() !== '') {
    if (v === 'NaN') return NaN
    if (v === 'Infinity') return Infinity
    if (v === '-Infinity') return -Infinity
    const n = Number(v)
    if (!Number.isNaN(n)) return n
  }
  return bad(`${what} is not a number`)
}

/** `timeUnixNano` (decimal string, or a number) → whole milliseconds. */
function nanosToMs(v: unknown): number {
  if (v === undefined || v === null) return 0
  if (typeof v === 'string' && /^\d{1,20}$/.test(v)) return v.length <= 6 ? 0 : Number(v.slice(0, -6))
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.floor(v / 1e6)
  return bad('timeUnixNano is not an unsigned integer')
}

/**
 * Attributes as labels, counted as the protobuf decoder counts: one per entry and array element.
 * `lenient`: what a value nested too deep costs, as `PbReader.lenient`.
 */
function jsonAttrs(v: unknown, meter: Meter = FREE, lenient = false): Attr[] {
  const out: Attr[] = []
  for (const kvRaw of list(v, 'attributes')) {
    const kv = object(kvRaw, 'attributes[]')
    const ok = meter.take()
    const key = text(kv.key, 'attribute key')
    const value = jsonAny(kv.value, 0, meter, lenient)
    if (ok && !meter.over) {
      BUILT.n++
      out.push([key, value])
    }
  }
  return out
}

function jsonAny(raw: unknown, depth: number, meter: Meter, lenient: boolean): unknown {
  if (depth > MAX_DEPTH) {
    if (!lenient) bad('attribute value nested too deeply')
    meter.exceed()
    return undefined
  }
  if (raw === undefined || raw === null) return undefined
  const v = object(raw, 'attribute value')
  if (v.stringValue !== undefined) return text(v.stringValue, 'stringValue')
  if (v.boolValue !== undefined) return v.boolValue === true
  if (v.intValue !== undefined) {
    const n = jsonNumber(v.intValue, 'intValue')
    return Number.isSafeInteger(n) ? n : String(v.intValue)
  }
  if (v.doubleValue !== undefined) return jsonNumber(v.doubleValue, 'doubleValue')
  if (v.arrayValue !== undefined) {
    const keep = !meter.over
    const items: unknown[] | null = keep ? [] : null
    for (const x of list(object(v.arrayValue, 'arrayValue').values, 'arrayValue.values')) {
      const ok = meter.take()
      const item = jsonAny(x, depth + 1, meter, lenient) ?? null
      if (ok && !meter.over) {
        BUILT.n++
        items!.push(item)
      }
    }
    return items ?? undefined
  }
  if (v.kvlistValue !== undefined) {
    const keep = !meter.over
    const obj: Record<string, unknown> | null = keep ? {} : null
    for (const kvRaw of list(object(v.kvlistValue, 'kvlistValue').values, 'kvlistValue.values')) {
      const kv = object(kvRaw, 'kvlistValue.values[]')
      const ok = meter.take()
      const key = text(kv.key, 'attribute key')
      const item = jsonAny(kv.value, depth + 1, meter, lenient) ?? null
      if (ok && !meter.over) {
        BUILT.n++
        obj![key] = item
      }
    }
    return obj ?? undefined
  }
  if (v.bytesValue !== undefined) return text(v.bytesValue, 'bytesValue')
  return undefined
}

// ───────────────────────────── responses ─────────────────────────────

function varint(n: number): number[] {
  const out: number[] = []
  while (n >= 128) {
    out.push((n % 128) | 128)
    n = Math.floor(n / 128)
  }
  out.push(n)
  return out
}

function lenField(tag: number, payload: Uint8Array | number[]): number[] {
  return [tag, ...varint(payload.length), ...payload]
}

/**
 * ExportMetricsServiceResponse { ExportMetricsPartialSuccess partial_success = 1 { int64 rejected_data_points = 1; string error_message = 2; } }
 * A message with none rejected is a warning (OTLP specification, "Partial Success").
 */
export function exportResponse(json: boolean, rejected: number, message: string): Uint8Array<ArrayBuffer> {
  const partly = rejected > 0 || message !== ''
  if (json) {
    const body = partly ? { partialSuccess: { rejectedDataPoints: String(rejected), errorMessage: message } } : {}
    return enc.encode(JSON.stringify(body))
  }
  if (!partly) return new Uint8Array(0)
  const partial = [...(rejected > 0 ? [0x08, ...varint(rejected)] : []), ...lenField(0x12, enc.encode(message))]
  return new Uint8Array(lenField(0x0a, partial))
}

/** google.rpc.Status { int32 code = 1; string message = 2; } — the body of an OTLP error response. */
export function statusBody(json: boolean, code: number, message: string): Uint8Array<ArrayBuffer> {
  if (json) return enc.encode(JSON.stringify({ code, message }))
  return new Uint8Array([0x08, ...varint(code), ...lenField(0x12, enc.encode(message))])
}
