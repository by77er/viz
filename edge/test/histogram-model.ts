/**
 * Random OTLP requests with histograms and summaries, and a model of what must be stored of them,
 * written from the description (contracts/BATCH.md, "Points of several series"; design/DECISIONS.md
 * D108) and sharing nothing with src/. Used by `histograms-model.test.ts`, and by
 * `scripts/prometheus-otlp.mjs`, which sends the same requests to a Prometheus server; so nothing
 * here needs the Workers runtime.
 */
import type { Limits } from '../src/limits'

type J = Record<string, any>

// ───────────────────────── random requests ─────────────────────────

export class Rnd {
  constructor(private s: number) {}
  next(): number {
    this.s = (Math.imul(this.s, 1664525) + 1013904223) >>> 0
    return this.s / 4294967296
  }
  int(n: number): number {
    return Math.floor(this.next() * n)
  }
  chance(p: number): boolean {
    return this.next() < p
  }
  of<T>(xs: readonly T[]): T {
    return xs[this.int(xs.length)]!
  }
}

/** Bounds and quantiles, in order, with the text Prometheus gives them. */
const NUMBERS: readonly [number, string][] = [
  [-10, '-10.0'], [-0.5, '-0.5'], [0, '0.0'], [1e-5, '1e-05'], [0.005, '0.005'], [0.5, '0.5'], [0.99, '0.99'], [1, '1.0'], [2.5, '2.5'], [100, '100.0'], [123456, '123456.0'], [2.5e6, '2.5e+06'], [1e21, '1e+21'],
]
/** Metric name, unit, and the name both give in Prometheus, which is the same for two of them. */
const NAMES: readonly [string, string, string][] = [
  ['http.server.request.duration', 's', 'http_server_request_duration_seconds'], ['rpc.size', 'By', 'rpc_size_bytes'], ['h', '', 'h'], ['items', '{item}', 'items'], ['rpc_size', 'By', 'rpc_size_bytes'],
]

/** Gauges: two of them have the name that the count of a histogram or summary `h` gets. */
const GAUGES: readonly [string, string, string][] = [['queue.depth', '', 'queue_depth'], ['h.count', '', 'h_count'], ['h_count', '', 'h_count']]

const COUNTS: readonly string[] = ['0', '1', '7', '4294967295', '4294967296', '9007199254740993', '1152921504606846977']

const attribute = (key: string, stringValue: string): J => ({ key, value: { stringValue } })
/** Instrumentation scopes, some of which differ in one field only. The attribute `name` is not a label (`otel_scope_name` is the scope's name). */
const SCOPES: readonly J[] = [
  {}, { scope: {} }, { scope: { name: 'lib/a' } }, { scope: { name: 'lib/a', version: '1.2.3' } }, { scope: { name: 'lib/a', version: '1.2.3' }, schemaUrl: 'https://example.com/1' },
  { scope: { name: 'lib/a', attributes: [attribute('mascot.kind', 'gopher'), attribute('b', 'x')] } }, { scope: { name: 'lib/a', attributes: [attribute('b', 'x'), attribute('mascot.kind', 'gopher')] } },
  { scope: { name: 'lib/a', attributes: [attribute('name', 'other')] } }, { scope: { attributes: [attribute('name', 'other')] } },
  // The last one, which Prometheus stores otherwise: of two attributes that become one label it keeps one.
  { scope: { name: 'lib/a', attributes: [attribute('a_b', '2'), attribute('a.b', '1')] } },
]

/**
 * `faults: false`: only what every receiver can store and nothing it has to choose about: no
 * malformed point, no delta, no exponential histogram, no staleness marker, no time outside the
 * accept window, no two points of one series, no empty attribute in the place of a resource's, no
 * point's attribute in the place of a scope's, and of attributes that become one label only a
 * histogram's or summary's out of order. The attribute `n` of a gauge then starts with `g`.
 * `large`: thousands of rows, of hundreds of series.
 */
export function randomRequest(r: Rnd, now: number, { faults = true, service = '', large = false } = {}): J {
  const fault = (p: number) => r.chance(p) && faults
  // `le` is the one name that a resource and its points both use. Without faults it is never empty: on a
  // point, edge takes that as "no such label", and Prometheus as "the resource's". Nor are those that
  // become one label: Prometheus joins an empty value too.
  const never = ['le', 'otel.scope.name', 'http.method', 'http_method']
  const attrs = (keys: string[]) => keys.filter(() => r.chance(0.3)).map((key) => attribute(key, r.of(['a', 'b', 'Zürich', ...(never.includes(key) && !faults ? [] : [''])])))
  const shuffled = (attributes: J[]) => (r.chance(0.5) ? attributes.reverse() : attributes)
  let n = 0
  const time = () => (fault(0.3) ? r.of([now - 61 * 60_000, now + 6 * 60_000]) : now - r.int(2) * 1000)
  const point = (mark = ''): J => ({
    attributes: [
      ...(mark === '' || faults ? shuffled : (x: J[]) => x)(attrs(['route', 'le', 'quantile', 'http.method', 'http_method'])),
      ...(faults ? (r.chance(0.1) ? attrs(['otel.scope.name']) : []) : [attribute('n', mark + String(n++))]), ...(large && faults ? [attribute('n', String(r.int(200)))] : []),
    ],
    timeUnixNano: `${BigInt(time()) * 1_000_000n + 999_999n}`, ...(fault(0.1) ? { flags: 1 } : {}),
  })
  const numbers = (n: number): (number | string)[] => {
    const picked = NUMBERS.filter(() => r.chance(n / NUMBERS.length)).map(([v]) => v as number | string)
    if (r.chance(0.1)) picked.push('Infinity')
    if (picked.length > 1 && fault(0.08)) [picked[0], picked[1]] = [picked[1]!, picked[0]!]
    if (picked.length > 0 && fault(0.04)) picked.splice(1, 0, picked[0]!)
    if (fault(0.02)) picked.push('NaN')
    return picked
  }
  const histogram = (): J => {
    const explicitBounds = numbers(4)
    const n = explicitBounds.length === 0 && r.chance(0.5) ? 0 : explicitBounds.length + 1 + (fault(0.05) ? r.of([-1, 1]) : 0)
    return { ...point(), count: r.of(COUNTS), ...(r.chance(0.8) ? { sum: r.of([0, 1.5, -3, 'NaN']) } : {}), bucketCounts: Array.from({ length: Math.max(0, n) }, () => r.of(COUNTS)), explicitBounds }
  }
  const summary = (): J => ({ ...point(), count: r.of(COUNTS), sum: r.of([0, 2.5]), quantileValues: numbers(3).map((quantile) => ({ quantile, value: r.of([0, 1, 'NaN', 2.25]) })) })
  const metric = (): J => {
    const [name, unit] = r.of(NAMES)
    const many = (make: () => J) => Array.from({ length: large ? 20 + r.int(60) : r.int(6) }, make)
    if (fault(0.15)) return { name, unit, exponentialHistogram: { aggregationTemporality: 2, dataPoints: many(point) } }
    if (r.chance(0.2)) return { name: r.of(GAUGES)[0], unit: '', gauge: { dataPoints: many(() => ({ ...point('g'), asDouble: 1.5 })) } }
    if (r.chance(0.2)) return { name, unit, summary: { dataPoints: many(summary) } }
    return { name, unit, histogram: { ...(fault(0.05) ? {} : { aggregationTemporality: fault(0.1) ? 1 : 2 }), dataPoints: many(histogram) } }
  }
  return {
    resourceMetrics: Array.from({ length: 1 + r.int(3) }, () => ({
      resource: { attributes: [attribute('service.name', service || r.of(['web', 'api'])), ...attrs(['le', 'region']), ...(faults ? shuffled(attrs(['host.name', 'host_name'])) : []), ...(r.chance(0.2) ? attrs(['otel.scope.name']) : [])] },
      scopeMetrics: Array.from({ length: 1 + r.int(3) }, () => ({ ...r.of(faults ? SCOPES : SCOPES.slice(0, -1)), metrics: Array.from({ length: r.int(5) }, metric) })),
    })),
  }
}

// ───────────────────────── the model ─────────────────────────

export interface Row {
  labels: Record<string, string>
  ts: number
  bits: bigint
}

function bitsOf(v: number): bigint {
  const dv = new DataView(new ArrayBuffer(8))
  dv.setFloat64(0, v)
  return dv.getBigUint64(0)
}

/** Attributes as labels. Values that meet under one name are joined, those of a gauge as they arrive and the others in the order of their keys. */
function labelsOf(attributes: J[], arrived: boolean, prefix = ''): Record<string, string> {
  const labels: Record<string, string> = {}
  for (const { key, value } of arrived ? attributes : [...attributes].sort((a, b) => (a.key < b.key ? -1 : 1))) {
    const name = key === 'service.name' ? 'job' : prefix + key.replaceAll('.', '_')
    labels[name] = [labels[name], value.stringValue].filter((v) => v).join(';')
  }
  return labels
}
/** The labels a scope adds to its histograms and summaries: only the fields it has. */
const scopeLabelsOf = ({ scope = {}, schemaUrl }: J): Record<string, string> => ({
  ...labelsOf((scope.attributes ?? []).filter((a: J) => a.key !== 'name'), false, 'otel_scope_'),
  ...(scope.name && { otel_scope_name: scope.name }), ...(scope.version && { otel_scope_version: scope.version }), ...(schemaUrl && { otel_scope_schema_url: schemaUrl }),
})
/** What makes two metrics the same one. */
const identity = ({ scope = {}, schemaUrl = '' }: J, m: J, kind: string): string =>
  JSON.stringify([scope.name ?? '', scope.version ?? '', schemaUrl, (scope.attributes ?? []).map((a: J) => `${a.key}=${a.value.stringValue}`).sort(), m.name, m.unit, kind])
const clean = (labels: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(labels).filter(([, v]) => v !== '').sort(([a], [b]) => (a < b ? -1 : 1)))
const numberText = (v: number): string => (v === Infinity ? '+Inf' : Number.isNaN(v) ? 'NaN' : NUMBERS.find(([n]) => n === v)![1])

/** The rows of one point, or null if it is refused. `shared`: the labels of its resource, and of its scope if they are on this kind. */
function rowsOfPoint(m: J, kind: string, p: J, shared: Record<string, string>, now: number): Row[] | null {
  const ts = Number(BigInt(p.timeUnixNano) / 1_000_000n)
  if (ts < now - 60 * 60_000 || ts > now + 5 * 60_000) return null
  const base = [...NAMES, ...GAUGES].find(([n]) => n === m.name)![2]
  const labels = { ...shared, ...labelsOf(p.attributes, kind === 'gauge') }
  const stale = p.flags === 1
  const row = (suffix: string, value: bigint | number, extra: Record<string, string> = {}): Row => ({
    labels: clean({ ...labels, __name__: base + suffix, ...extra }), ts, bits: stale ? 0x7ff0000000000002n : bitsOf(Number(value)),
  })
  if (kind === 'gauge') return [row('', p.asDouble)]
  if (kind === 'exponentialHistogram') return null
  if (kind === 'summary') {
    const texts = p.quantileValues.map((q: J) => numberText(Number(q.quantile)))
    if (new Set(texts).size < texts.length) return null
    return [...p.quantileValues.map((q: J, i: number) => row('', Number(q.value), { quantile: texts[i] })), row('_sum', p.sum), row('_count', BigInt(p.count))]
  }
  if (m.histogram.aggregationTemporality !== 2) return null
  const bounds: number[] = p.explicitBounds.map(Number)
  if (bounds.some((b, i) => Number.isNaN(b) || (i > 0 && b <= bounds[i - 1]!))) return null
  const counts: bigint[] = p.bucketCounts.map(BigInt)
  if (!stale && counts.length !== bounds.length + 1 && (counts.length > 0 || bounds.length > 0)) return null
  const finite = bounds.filter((b) => b !== Infinity)
  const upTo = (i: number) => counts.slice(0, i + 1).reduce((a, b) => a + b, 0n)
  return [
    ...finite.map((b, i) => row('_bucket', stale ? 0 : BigInt.asUintN(64, upTo(i)), { le: numberText(b) })),
    row('_bucket', BigInt(p.count), { le: '+Inf' }),
    ...(p.sum !== undefined || stale ? [row('_sum', stale ? 0 : Number(p.sum))] : []),
    row('_count', BigInt(p.count)),
  ]
}

const pad8 = (n: number): number => Math.ceil(n / 8) * 8
const utf8 = (s: string): number => new TextEncoder().encode(s).length
const entryBytes = (labels: Record<string, string>): number => Object.entries(labels).reduce((n, [k, v]) => n + 4 + utf8(k) + utf8(v), 12)
const batchBytes = (table: number, rows: number): number => pad8(16 + table) + pad8(4 * rows) + 16 * rows

/**
 * The points stored, in the order they arrive: gauges first, then each point that still fits; how many
 * are refused, `twice` of them because another metric has rows in one of their series; and how many
 * gauge points are stored in a series that another metric has rows in.
 */
export function model(req: J, limits: Limits, now: number): { points: Row[][]; refused: number; twice: number; noted: number } {
  const points: Row[][] = []
  const table = new Map<string, number>()
  const owner = new Map<string, string>()
  let refused = 0
  let twice = 0
  let noted = 0
  let rows = 0
  let held = 0
  for (const kinds of [['gauge'], ['histogram', 'exponentialHistogram', 'summary']]) {
    for (const rm of req.resourceMetrics) for (const sm of rm.scopeMetrics) for (const m of sm.metrics) {
      const kind = kinds.find((k) => m[k] !== undefined)
      if (kind === undefined) continue
      const shared = { ...labelsOf(rm.resource.attributes, kind === 'gauge'), ...(kind === 'gauge' ? {} : scopeLabelsOf(sm)) }
      const me = identity(sm, m, kind)
      for (const p of m[kind].dataPoints) {
        const own = rowsOfPoint(m, kind, p, shared, now)
        const bytes = own?.reduce((n, r) => n + entryBytes(r.labels), 0) ?? 0
        if (own === null || (kind !== 'gauge' && !(batchBytes(bytes, own.length) <= limits.maxBatchBytes && table.size + own.length <= limits.maxSeries && rows + own.length <= limits.maxSamples && held + bytes <= limits.maxDecodedBytes))) {
          refused++
          continue
        }
        const series = own.map((r) => [JSON.stringify(r.labels), entryBytes(r.labels)] as const)
        for (const [s, bytes] of series) {
          if (!table.has(s)) held += bytes
          table.set(s, bytes)
        }
        const others = series.some(([s]) => (owner.get(s) ?? me) !== me)
        if (others && kind !== 'gauge') {
          twice++
          refused++
          continue
        }
        if (others) noted++
        else for (const [s] of series) owner.set(s, me)
        rows += own.length
        points.push(own)
      }
    }
  }
  return { points, refused, twice, noted }
}
