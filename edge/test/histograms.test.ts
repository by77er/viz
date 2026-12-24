/**
 * OTLP histograms and summaries as Prometheus series (contracts/BATCH.md, "Points of several
 * series"; design/DECISIONS.md D108): the mapping by example, what is refused and what the sender
 * is told, and that a point is stored whole or not at all whatever limit it meets.
 * `histograms-model.test.ts` has the same rules on random requests.
 */
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { type PoolMap, slotFor } from '../../shard/src/pool'
import { Collector, Reject, buildBatches } from '../src/batch'
import { Distribution, canonicalNumber } from '../src/distribution'
import { clearCaches } from '../src/index'
import { DEFAULT_LIMITS, type Limits } from '../src/limits'
import { decodeOtlpJson, decodeOtlpProto } from '../src/otlp'
import numbers from './canonical-numbers.json'
import { DEFAULT_MAP, STALE_NAN, checkCanonical, decodeVZB1, makeKey, newTenant, otlpProto, postOtlp, setPool, shardStub, tail } from './helpers'
import { NS, cat, fixed64, kvArray, ld, rep, status, str as strField } from './wire'

type J = Record<string, any>
const now = Date.now()
const at = (ms: number): string => `${BigInt(ms) * 1_000_000n}`
const str = (key: string, v: string): J => ({ key, value: { stringValue: v } })

/** A request of one resource (job `svc` unless `resource` is given) with these metrics. */
const request = (metrics: J[], resource: J[] = [str('service.name', 'svc')]): J => ({ resourceMetrics: [{ resource: { attributes: resource }, scopeMetrics: [{ metrics }] }] })
const histogram = (...points: J[]): J => ({ name: 'h', histogram: { aggregationTemporality: 2, dataPoints: points.map((p) => ({ timeUnixNano: at(now), ...p })) } })
const summary = (...points: J[]): J => ({ name: 's', summary: { dataPoints: points.map((p) => ({ timeUnixNano: at(now), ...p })) } })
const gauge = (name: string, value: number, attributes: J[] = []): J => ({ name, gauge: { dataPoints: [{ timeUnixNano: at(now), asDouble: value, attributes }] } })

function decode(body: Uint8Array, json: boolean, limits: Partial<Limits> = {}): Collector {
  const c = new Collector({ ...DEFAULT_LIMITS, ...limits }, now, body.length)
  ;(json ? decodeOtlpJson : decodeOtlpProto)(body, c)
  return c
}

/** What a collector would send: the rows of each batch, `name{label="value",…} value`, without `job="svc"`. */
function batchesOf(c: Collector, maxBatchBytes = c.limits.maxBatchBytes): string[][] {
  return [...buildBatches(c, new Int32Array(c.nSeries), maxBatchBytes).values()].flat().map((b) => {
    const d = decodeVZB1(b.bytes)
    d.series.forEach(checkCanonical)
    return d.rows.map((r) => {
      const labels = d.series[r.series]!.labels
      const name = labels.find(([n]) => n === '__name__')![1]
      const rest = labels.filter(([n, v]) => n !== '__name__' && !(n === 'job' && v === 'svc')).map(([n, v]) => `${n}="${v}"`)
      return `${name}${rest.length > 0 ? `{${rest.join(',')}}` : ''} ${r.bits === STALE_NAN ? 'stale' : asNumber(r.bits)}`
    })
  })
}
const rowsOf = (c: Collector): string[] => batchesOf(c).flat()

function asNumber(bits: bigint): number {
  const v = new DataView(new ArrayBuffer(8))
  v.setBigUint64(0, bits)
  return v.getFloat64(0)
}

/** The rows and refusals of a request: the same from protobuf, with repeated numbers packed and not, and from JSON. */
function store(req: J, limits: Partial<Limits> = {}): { rows: string[]; refused: Record<string, number> } {
  const text = new TextEncoder().encode(JSON.stringify(req))
  const all = [decode(otlpProto(req), false, limits), decode(otlpProto(req, { unpacked: true }), false, limits), decode(text, true, limits)]
  const [packed, unpacked, json] = all.map((c) => ({ rows: rowsOf(c), refused: Object.fromEntries(c.rejected) }))
  expect(unpacked).toEqual(packed)
  expect(json).toEqual(packed)
  return packed!
}

const REFUSED = {
  counts: 'histogram whose bucket counts do not match its bounds (there must be one more count than bounds)',
  bounds: 'histogram whose bounds are not in increasing order',
  quantiles: 'summary that gives one quantile twice',
  delta: "data point with delta temporality (cumulative is required: set OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=cumulative in the SDK, or use the Collector's delta_to_cumulative processor, named deltatocumulative before v0.158)",
  noTemporality: 'sum or histogram without an aggregation temporality',
  exponential: 'exponential histogram (not stored: send explicit buckets, the SDK default, with OTEL_EXPORTER_OTLP_METRICS_DEFAULT_HISTOGRAM_AGGREGATION=explicit_bucket_histogram)',
  scope: "data point of a series that another instrumentation scope of the same request already sent (the first is kept; gauges and sums do not carry their scope: add an attribute that tells the two apart, for example the scope's name with the Collector's transform processor)",
  tooLarge: 'histogram or summary with too many buckets or label bytes to fit one batch',
  full: 'histogram or summary that did not fit the limits of one request (send fewer data points per request: in the Collector, sending_queue.batch.max_size of the exporter, or send_batch_max_size of the batch processor)',
}

describe('an explicit-bucket histogram becomes a classic Prometheus histogram', () => {
  it('one bucket series per bound and one for +Inf with cumulative counts, then the sum and the count', () => {
    const req = request([
      {
        name: 'http.server.request.duration', unit: 's', description: 'ignored',
        histogram: {
          aggregationTemporality: 2,
          dataPoints: [{
            attributes: [str('http.request.method', 'GET'), str('http.route', '/cart')], startTimeUnixNano: at(now - 60_000), timeUnixNano: at(now),
            count: '10', sum: 12.75, min: 0.001, max: 4, bucketCounts: ['1', '2', '3', '4'], explicitBounds: [0.005, 1, 2.5],
            exemplars: [{ timeUnixNano: at(now - 5), asDouble: 0.7 }],
          }],
        },
      },
    ], [str('service.name', 'svc'), str('host.name', 'h1')])
    const labels = 'host_name="h1",http_request_method="GET",http_route="/cart"'
    expect(store(req)).toEqual({
      rows: [
        `http_server_request_duration_seconds_bucket{${labels},le="0.005"} 1`,
        `http_server_request_duration_seconds_bucket{${labels},le="1.0"} 3`,
        `http_server_request_duration_seconds_bucket{${labels},le="2.5"} 6`,
        `http_server_request_duration_seconds_bucket{${labels},le="+Inf"} 10`,
        `http_server_request_duration_seconds_sum{${labels}} 12.75`,
        `http_server_request_duration_seconds_count{${labels}} 10`,
      ],
      refused: {},
    })
  })

  it('no sum series when the point has no sum; a histogram without bounds has only +Inf', () => {
    expect(store(request([histogram({ count: 3, bucketCounts: [1, 2], explicitBounds: [5] })])).rows).toEqual(['h_bucket{le="5.0"} 1', 'h_bucket{le="+Inf"} 3', 'h_count 3'])
    expect(store(request([histogram({ count: 3, sum: 0, bucketCounts: [3] })])).rows).toEqual(['h_bucket{le="+Inf"} 3', 'h_sum 0', 'h_count 3'])
    // Neither counts nor bounds, as the protocol allows: only what was counted, and its sum.
    expect(store(request([histogram({ count: 7, sum: 2 })])).rows).toEqual(['h_bucket{le="+Inf"} 7', 'h_sum 2', 'h_count 7'])
    expect(store(request([histogram({})])).rows).toEqual(['h_bucket{le="+Inf"} 0', 'h_count 0'])
  })

  it('a last bound of +Inf is the +Inf bucket, not a second one; bounds may be negative', () => {
    expect(store(request([histogram({ count: 6, sum: -9, bucketCounts: [1, 2, 3, 0], explicitBounds: [-5, 0, 'Infinity'] })])).rows).toEqual([
      'h_bucket{le="-5.0"} 1', 'h_bucket{le="0.0"} 3', 'h_bucket{le="+Inf"} 6', 'h_sum -9', 'h_count 6',
    ])
    expect(store(request([histogram({ count: 1, bucketCounts: [0, 1], explicitBounds: ['-Infinity'] })])).rows).toEqual(['h_bucket{le="-Inf"} 0', 'h_bucket{le="+Inf"} 1', 'h_count 1'])
  })

  it('+Inf and the count are the point\'s count, also when the buckets add up to something else', () => {
    expect(store(request([histogram({ count: 9, bucketCounts: [1, 1], explicitBounds: [1] })])).rows).toEqual(['h_bucket{le="1.0"} 1', 'h_bucket{le="+Inf"} 9', 'h_count 9'])
  })

  it('adds counts as 64-bit integers, and rounds only the result to a double', () => {
    const [big, three] = ['4294967295', '3']
    expect(store(request([histogram({ count: '4294967304', bucketCounts: [big, three, '6'], explicitBounds: [1, 2] })])).rows.slice(0, 2)).toEqual(['h_bucket{le="1.0"} 4294967295', 'h_bucket{le="2.0"} 4294967298'])
    // 2^53 + 1 + 1 is a double, but 2^53 + 1 is not: added as doubles, the second bucket would be 2^53.
    const [a, b] = ['9007199254740992', '1']
    expect(store(request([histogram({ count: '9007199254740994', bucketCounts: [a, b, b], explicitBounds: [1, 2] })])).rows).toEqual([
      'h_bucket{le="1.0"} 9007199254740992', 'h_bucket{le="2.0"} 9007199254740992', 'h_bucket{le="+Inf"} 9007199254740994', 'h_count 9007199254740994',
    ])
    expect(store(request([histogram({ count: '18446744073709551615', bucketCounts: [a, b, b, '18437736874454810621'], explicitBounds: [1, 2, 3] })])).rows).toEqual([
      'h_bucket{le="1.0"} 9007199254740992', 'h_bucket{le="2.0"} 9007199254740992', 'h_bucket{le="3.0"} 9007199254740994', 'h_bucket{le="+Inf"} 18446744073709552000', 'h_count 18446744073709552000',
    ])
  })

  it('keeps the sum\'s bytes: a NaN with a payload from protobuf, the special values from JSON', () => {
    const payload = 0x7ff8_dead_beef_0001n
    const c = decode(otlpProto(request([histogram({ count: 1, bucketCounts: [1], sumBits: payload })])), false)
    const [batch] = [...buildBatches(c, new Int32Array(c.nSeries), 1 << 20).values()].flat()
    expect(decodeVZB1(batch!.bytes).rows[1]!.bits).toBe(payload)
    for (const v of ['NaN', 'Infinity', '-Infinity']) expect(store(request([histogram({ count: 1, bucketCounts: [1], sum: v })])).rows[1]).toBe(`h_sum ${Number(v)}`)
  })

  it('names: the unit is added as for a gauge, but the unit 1 gives no _ratio', () => {
    const named = (name: string, unit: string) => ({ ...histogram({ bucketCounts: [0] }), name, unit })
    const names = (m: J) => store(request([m])).rows.map((r) => r.split(/[ {]/)[0])
    expect(names(named('rpc.duration', 'ms'))).toEqual(['rpc_duration_milliseconds_bucket', 'rpc_duration_milliseconds_count'])
    expect(names(named('request.size', 'By'))).toEqual(['request_size_bytes_bucket', 'request_size_bytes_count'])
    expect(names(named('fill', '1'))).toEqual(['fill_bucket', 'fill_count'])
    expect(names(named('batch.items', '{item}'))).toEqual(['batch_items_bucket', 'batch_items_count'])
  })
})

describe('a summary becomes what Prometheus makes of one', () => {
  it('one series per quantile, then the sum and the count', () => {
    expect(store(request([{ ...summary({ count: 4, sum: 10, quantileValues: [{ quantile: 0, value: 1 }, { quantile: 0.5, value: 2.5 }, { quantile: 1, value: 5 }] }), name: 'gc.pause', unit: 'ms' }]))).toEqual({
      rows: ['gc_pause_milliseconds{quantile="0.0"} 1', 'gc_pause_milliseconds{quantile="0.5"} 2.5', 'gc_pause_milliseconds{quantile="1.0"} 5', 'gc_pause_milliseconds_sum 10', 'gc_pause_milliseconds_count 4'],
      refused: {},
    })
  })

  it('without quantiles only the sum and the count; a summary always has a sum', () => {
    expect(store(request([summary({ count: 4, sum: 10 })])).rows).toEqual(['s_sum 10', 's_count 4'])
    expect(store(request([summary({ count: 4 })])).rows).toEqual(['s_sum 0', 's_count 4'])
  })

  it('quantiles in any order, and more of them than a small buffer holds', () => {
    expect(store(request([summary({ count: 1, sum: 1, quantileValues: [{ quantile: 0.9, value: 3 }, { quantile: 0.5 }, { quantile: 0.99, value: 'NaN' }] })])).rows.slice(0, 3)).toEqual([
      's{quantile="0.9"} 3', 's{quantile="0.5"} 0', 's{quantile="0.99"} NaN',
    ])
    const many = Array.from({ length: 300 }, (_, i) => ({ quantile: i / 1000, value: i }))
    const { rows } = store(request([summary({ count: 1, sum: 1, quantileValues: many })]))
    expect(rows).toHaveLength(302)
    expect(rows[250]).toBe('s{quantile="0.25"} 250')
  })
})

describe('labels', () => {
  it('le and quantile are written as Prometheus writes them (numbers from Go)', () => {
    const v = new DataView(new ArrayBuffer(8))
    const wrong = (numbers as [string, string][]).flatMap(([bits, text]) => {
      v.setBigUint64(0, BigInt(`0x${bits}`))
      const got = canonicalNumber(v.getFloat64(0))
      return got === text ? [] : [`${bits}: ${got}, not ${text}`]
    })
    expect(wrong).toEqual([])
    expect(numbers.length).toBeGreaterThan(400)
  })

  it('a sender\'s own le gives way on the bucket series, and stays on the sum and the count', () => {
    const point = { count: 1, sum: 2, bucketCounts: [1] }
    const expected = ['h_bucket{le="+Inf"} 1', 'h_sum{le="mine"} 2', 'h_count{le="mine"} 1']
    expect(store(request([histogram({ ...point, attributes: [str('le', 'mine')] })])).rows).toEqual(expected)
    // From the resource: the same, and the next metric's points have it.
    const resource = [str('service.name', 'svc'), str('le', 'mine')]
    expect(store(request([histogram(point, point), { ...summary({ count: 1 }), name: 't' }], resource)).rows).toEqual([...expected, ...expected, 't_sum{le="mine"} 0', 't_count{le="mine"} 1'])
    // From both: the point's.
    expect(store(request([histogram({ ...point, attributes: [str('le', 'mine')] }, point)], [str('service.name', 'svc'), str('le', 'other')])).rows).toEqual([
      ...expected, 'h_bucket{le="+Inf"} 1', 'h_sum{le="other"} 2', 'h_count{le="other"} 1',
    ])
    expect(store(request([summary({ count: 1, quantileValues: [{ quantile: 0.5, value: 3 }], attributes: [str('quantile', 'mine')] })])).rows).toEqual(['s{quantile="0.5"} 3', 's_sum{quantile="mine"} 0', 's_count{quantile="mine"} 1'])
  })

  it('a refused point leaves the labels of the next one as they were', () => {
    const wide = Array.from({ length: 128 }, (_, i) => str(`a${i}`, 'x'))
    const ok = { count: 1, sum: 2, bucketCounts: [1], attributes: [str('le', 'mine')] }
    const { rows, refused } = store(request([histogram({ ...ok, attributes: [...wide, str('le', 'other')] }, ok)], [str('service.name', 'svc'), str('le', 'resource')]))
    expect(rows).toEqual(['h_bucket{le="+Inf"} 1', 'h_sum{le="mine"} 2', 'h_count{le="mine"} 1'])
    expect(refused).toEqual({ 'too many labels on one series': 1 })
  })

  it('the bucket label counts towards the 128 labels of a series', () => {
    const attributes = (n: number) => Array.from({ length: n }, (_, i) => str(`a${i}`, 'x'))
    const point = (n: number) => histogram({ count: 1, sum: 1, bucketCounts: [1], attributes: attributes(n) })
    // __name__, job and le are the other three.
    expect(store(request([point(125)])).rows).toHaveLength(3)
    expect(store(request([point(126)]))).toEqual({ rows: [], refused: { 'too many labels on one series': 1 } })
  })
})

describe('the instrumentation scope', () => {
  /** A request of one resource with these scopes: `[scope fields, schema URL, its metrics]`. */
  const scoped = (scopes: [J, ...J[]][], resource: J[] = [str('service.name', 'svc')]): J => ({
    resourceMetrics: [{ resource: { attributes: resource }, scopeMetrics: scopes.map(([{ schemaUrl, ...scope }, ...metrics]) => ({ scope, ...(schemaUrl === undefined ? {} : { schemaUrl }), metrics })) }],
  })
  const h = (count: number, attributes: J[] = [], ms = now) => histogram({ timeUnixNano: at(ms), count, bucketCounts: [count], attributes })
  /** The `_count` rows only: one for each histogram stored. */
  const counts = (req: J) => store(req).rows.filter((r) => r.startsWith('h_count'))

  it('is on the series of histograms and summaries, and not on those of gauges and sums', () => {
    const scope = { name: 'lib/a', version: '1.2.3', attributes: [str('mascot.kind', 'gopher')], schemaUrl: 'https://example.com/1' }
    const sum = { name: 'jobs', sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints: [{ timeUnixNano: at(now), asInt: 4 }] } }
    const labels = 'otel_scope_mascot_kind="gopher",otel_scope_name="lib/a",otel_scope_schema_url="https://example.com/1",otel_scope_version="1.2.3"'
    expect(store(scoped([[scope, histogram({ count: 1, sum: 2, bucketCounts: [1] }), summary({ count: 3, sum: 5, quantileValues: [{ quantile: 0.5, value: 6 }] }), gauge('g', 7), sum]]))).toEqual({
      rows: [
        'g 7', 'jobs_total 4',
        `h_bucket{le="+Inf",${labels}} 1`, `h_sum{${labels}} 2`, `h_count{${labels}} 1`,
        `s{${labels},quantile="0.5"} 6`, `s_sum{${labels}} 5`, `s_count{${labels}} 3`,
      ],
      refused: {},
    })
  })

  it('makes a label of what it has, and of nothing else', () => {
    expect(counts(scoped([[{ name: 'lib' }, h(1)], [{ version: '2' }, h(2)], [{ schemaUrl: 'u' }, h(3)], [{}, h(4)]]))).toEqual([
      'h_count{otel_scope_name="lib"} 1', 'h_count{otel_scope_version="2"} 2', 'h_count{otel_scope_schema_url="u"} 3', 'h_count 4',
    ])
    expect(counts(scoped([[{ name: '', version: '', schemaUrl: '', attributes: [str('a', '')] }, h(5)]]))).toEqual(['h_count 5'])
    // As the specification says: an attribute that would take the name of one of the three fields is dropped, also when the scope has no such field.
    const attributes = [str('name', 'x'), str('version', 'x'), str('schema.url', 'x'), str('a.b', '1'), str('a/b', '2')]
    expect(counts(scoped([[{ name: 'lib', attributes }, h(1)], [{ attributes }, h(2)]]))).toEqual(['h_count{otel_scope_a_b="1;2",otel_scope_name="lib"} 1', 'h_count{otel_scope_a_b="1;2"} 2'])
  })

  it('of a label that a point, its scope and its resource all give, the point\'s is stored, then the scope\'s; the next one has its own again', () => {
    const named = (v: string) => [str('otel.scope.name', v)]
    const resource = [str('service.name', 'svc'), ...named('of the resource')]
    const c = (v: string, n: number) => `h_count{otel_scope_name="${v}"} ${n}`
    // The sixth has the labels of the second and another scope, so it is refused.
    expect(counts(scoped([[{}, h(1)], [{ name: 'a' }, h(2, named('of the point')), h(3)], [{ name: 'b' }, h(4)], [{ version: '1' }, h(5)], [{}, h(6, named('of the point')), h(7, [], now - 1)]], resource))).toEqual([
      c('of the resource', 1), c('of the point', 2), c('a', 3), c('b', 4), 'h_count{otel_scope_name="of the resource",otel_scope_version="1"} 5', c('of the resource', 7),
    ])
    expect(store(scoped([[{ name: 'a' }, gauge('g', 1)]], resource)).rows).toEqual(['g{otel_scope_name="of the resource"} 1'])
    // The same without a label of the resource; and one that a point replaces twice, with two attributes that become one label.
    expect(counts(scoped([[{ name: 'a' }, h(1)], [{}, h(2, named('of the point')), h(3)]]))).toEqual([c('a', 1), c('of the point', 2), 'h_count 3'])
    expect(counts(scoped([[{ name: 'a' }, h(1, [str('otel.scope.name', 'x'), str('otel_scope_name', 'y')]), h(2)]]))).toEqual([c('x;y', 1), c('a', 2)])
  })

  it('two scopes that send the same gauge or sum: the first is stored, the other refused and named, never one over the other', () => {
    const g = (v: number, ms = now, attributes: J[] = []) => ({ name: 'http.active', gauge: { dataPoints: [{ timeUnixNano: at(ms), asDouble: v, attributes }] } })
    const [a, b] = [{ name: 'lib/a' }, { name: 'lib/b' }]
    expect(store(scoped([[a, g(3)], [b, g(11)]]))).toEqual({ rows: ['http_active 3'], refused: { [REFUSED.scope]: 1 } })
    // At another time it is still another scope's: a counter of two would alternate between them. The first goes on.
    expect(store(scoped([[a, g(3)], [b, g(11, now - 1), g(12, now, [str('x', '1')])], [a, g(4, now - 1)]]))).toEqual({ rows: ['http_active 3', 'http_active{x="1"} 12', 'http_active 4'], refused: { [REFUSED.scope]: 1 } })
    // The answer has the metric's name.
    const c = decode(otlpProto(scoped([[a, g(3)], [b, g(11)]])), false)
    expect(c.rejectionSummary()).toBe(`1 ${REFUSED.scope}, first in http_active`)
    // What makes another scope: any of its fields. Not: the order of its attributes, or a second block of the same.
    const all = { name: 'l', version: '1', schemaUrl: 'u', attributes: [str('p', '1'), str('q', '2')] }
    const values = (...scopes: J[]) => store(scoped(scopes.map((s, i) => [s, g(i, now - i)]))).rows.length
    for (const other of [{ ...all, name: 'm' }, { ...all, version: '2' }, { ...all, schemaUrl: 'v' }, { ...all, attributes: [str('p', '1')] }, { ...all, attributes: [str('p', '2'), str('q', '1')] }, { ...all, name: 'l1', version: '' }, {}]) expect(values(all, other), JSON.stringify(other)).toBe(1)
    expect(values(all, { ...all, attributes: [str('q', '2'), str('p', '1')] }, all)).toBe(3)
    expect(values({}, { name: '', attributes: [] })).toBe(2)
    // A point that was not stored leaves the series to the next scope that has one.
    expect(store(scoped([[a, g(3, now - 61 * 60_000)], [b, g(11)]]))).toEqual({ rows: ['http_active 11'], refused: { 'timestamp older than the accept window': 1 } })
    // Many series, and one of two scopes near the end.
    const many = { name: 'm', gauge: { dataPoints: Array.from({ length: 2000 }, (_, i) => ({ timeUnixNano: at(now), asDouble: i, attributes: [str('i', String(i))] })) } }
    const last = { name: 'm', gauge: { dataPoints: many.gauge.dataPoints.slice(-3) } }
    const { rows, refused } = store(scoped([[a, many], [b, last]]))
    expect([rows.length, refused]).toEqual([2000, { [REFUSED.scope]: 3 }])
  })

  it('two scopes that send the same histogram stay two, and one that no label tells apart is refused whole', () => {
    const [http, fetch] = [{ name: 'instrumentation-http', version: '1' }, { name: 'instrumentation-undici', version: '1' }]
    expect(counts(scoped([[http, h(3)], [fetch, h(11)]]))).toEqual(['h_count{otel_scope_name="instrumentation-http",otel_scope_version="1"} 3', 'h_count{otel_scope_name="instrumentation-undici",otel_scope_version="1"} 11'])
    // The attribute that makes them two is one the specification drops. They have only +Inf and the count in common.
    const bounded = (count: number, bound: number) => histogram({ count, bucketCounts: [count, 0], explicitBounds: [bound] })
    expect(store(scoped([[{ attributes: [str('name', 'x')] }, bounded(3, 1)], [{ attributes: [str('name', 'y')] }, bounded(11, 2)]]))).toEqual({ rows: ['h_bucket{le="1.0"} 3', 'h_bucket{le="+Inf"} 3', 'h_count 3'], refused: { [REFUSED.scope]: 1 } })
    // One of a histogram's series is a gauge of another scope.
    expect(store(scoped([[{}, h(3)], [{ name: 'lib' }, gauge('h.count', 9)]]))).toEqual({ rows: ['h_count 9'], refused: { [REFUSED.scope]: 1 } })
  })

  it('is read wherever its fields stand in the message, counted with its resource against the decode limit, and checked', () => {
    const point = ld(0x0a, cat(fixed64(0x19, NS), fixed64(0x21, 5n)))
    const h = ld(0x12, cat(strField(0x0a, 'h'), ld(0x4a, cat(point, Uint8Array.from([0x10, 2])))))
    const g = ld(0x12, cat(strField(0x0a, 'g'), ld(0x2a, ld(0x0a, cat(fixed64(0x19, NS), fixed64(0x21, 0n))))))
    const body = (scope: Uint8Array[], resource = ld(0x0a, cat(strField(0x0a, 'service.name'), ld(0x12, strField(0x0a, 'svc'))))) => ld(0x0a, cat(...scope.map((s) => ld(0x12, s)), ld(0x0a, resource)))
    const rows = (...scope: Uint8Array[]) => rowsOf(decode(body(scope), false)).filter((r) => r.startsWith('h_count'))
    // Fields in any order, and a scope in two parts, which protobuf joins.
    expect(rows(cat(strField(0x1a, 'u'), h, ld(0x0a, strField(0x0a, 'lib')), ld(0x0a, strField(0x12, '1'))))).toEqual(['h_count{otel_scope_name="lib",otel_scope_schema_url="u",otel_scope_version="1"} 5'])

    const values = (n: number) => ld(0x0a, ld(0x1a, kvArray('a', n)))
    const refused = (c: Collector) => Object.fromEntries(c.rejected)
    const over = decode(body([cat(values(65_536), h, g), cat(values(1), g)]), false)
    expect([rowsOf(over), refused(over)]).toEqual([['g 0'], { 'label set too large to fit one batch': 2 }])
    // 30,001 values on the resource leave 35,535 for a scope: an entry and its array.
    const wide = ld(0x0a, kvArray('r', 30_000))
    expect(refused(decode(body([cat(values(35_534), g)], wide), false))).toEqual({ 'label value too long': 1 })
    expect(refused(decode(body([cat(values(35_535), g), cat(values(1), g)], wide), false))).toEqual({ 'label set too large to fit one batch': 1, 'label value too long': 1 })
    const array = (key: string, n: number) => ({ key, value: { arrayValue: { values: Array(n).fill({}) } } })
    const scopes = [35_535, 1].map((n) => ({ scope: { attributes: [array('a', n)] }, metrics: [gauge('g', 1)] }))
    expect(refused(decode(new TextEncoder().encode(JSON.stringify({ resourceMetrics: [{ resource: { attributes: [array('r', 30_000)] }, scopeMetrics: scopes }] })), true))).toEqual({ 'label set too large to fit one batch': 1, 'label value too long': 1 })

    for (const bad of [ld(0x0a, Uint8Array.from([0x0a, 9])), ld(0x0a, ld(0x0a, Uint8Array.from([0xff]))), ld(0x1a, Uint8Array.from([0xff])), Uint8Array.from([0x0a, 200])]) expect(status(() => decode(body([cat(h, bad)]), false))).toBe(400)
    const json = (sm: J) => status(() => decode(new TextEncoder().encode(JSON.stringify({ resourceMetrics: [{ scopeMetrics: [sm] }] })), true))
    expect(json({ scope: null, schemaUrl: null })).toBe('ok')
    for (const bad of [{ scope: 'lib' }, { scope: { name: 1 } }, { scope: { version: {} } }, { schemaUrl: 3 }, { scope: { attributes: {} } }]) expect(json(bad), JSON.stringify(bad)).toBe(400)
  })
})

describe('NO_RECORDED_VALUE', () => {
  it('ends every series the metric may have, the sum included, without needing counts', () => {
    const stale = ['h_bucket{le="1.0"} stale', 'h_bucket{le="+Inf"} stale', 'h_sum stale', 'h_count stale']
    expect(store(request([histogram({ flags: 1, explicitBounds: [1] })])).rows).toEqual(stale)
    expect(store(request([histogram({ flags: 1, explicitBounds: [1], bucketCounts: [0, 0], sum: 0, count: 0 })])).rows).toEqual(stale)
    expect(store(request([histogram({ flags: 1 })])).rows).toEqual(stale.slice(1))
    expect(store(request([summary({ flags: 1, quantileValues: [{ quantile: 0.5 }] })])).rows).toEqual(['s{quantile="0.5"} stale', 's_sum stale', 's_count stale'])
  })
})

describe('what is refused, each point counted once', () => {
  it('a point that is not a histogram or a summary is refused, not repaired', () => {
    const refused = (m: J) => {
      const out = store(request([m]))
      expect(out.rows).toEqual([])
      return out.refused
    }
    const bounds = (...explicitBounds: (number | string)[]) => histogram({ count: 6, bucketCounts: Array(explicitBounds.length + 1).fill(1), explicitBounds })
    for (const bad of [[1, 3, 2], [1, 1], [0, -0], [2, 'NaN', 3], ['NaN'], ['Infinity', 'Infinity'], [1, 'Infinity', 2]]) expect(refused(bounds(...bad)), JSON.stringify(bad)).toEqual({ [REFUSED.bounds]: 1 })
    for (const [bucketCounts, explicitBounds] of [[[1, 2], [1, 2]], [[1, 2, 3, 4], [1, 2]], [[], [1]], [[1, 2], []]]) {
      expect(refused(histogram({ count: 3, bucketCounts, explicitBounds })), JSON.stringify([bucketCounts, explicitBounds])).toEqual({ [REFUSED.counts]: 1 })
    }
    // A stale point's bounds name its series, so they have to be bounds.
    expect(refused(histogram({ flags: 1, explicitBounds: [2, 1] }))).toEqual({ [REFUSED.bounds]: 1 })
    const quantiles = (...qs: (number | string)[]) => summary({ count: 1, quantileValues: qs.map((quantile) => ({ quantile, value: 1 })) })
    for (const bad of [[0.5, 0.9, 0.5], [0, -0], ['NaN', 0.5, 'NaN']]) expect(refused(quantiles(...bad)), JSON.stringify(bad)).toEqual({ [REFUSED.quantiles]: 1 })
    expect(store(request([quantiles('NaN', 0.5)])).rows).toHaveLength(4)
  })

  it('time outside the accept window, a missing name and an invalid label', () => {
    const point = (extra: J) => ({ count: 1, sum: 1, bucketCounts: [0, 1], explicitBounds: [1], ...extra })
    expect(store(request([
      histogram(point({ timeUnixNano: at(now - 61 * 60_000) }), point({}), point({ timeUnixNano: at(now + 6 * 60_000) }), point({ timeUnixNano: undefined })),
      { ...histogram(point({}), point({})), name: '' },
      histogram(point({ attributes: [str('nul', 'a\u0000b')] })),
      { ...summary({ count: 1 }), name: '' },
    ]))).toEqual({
      rows: ['h_bucket{le="1.0"} 0', 'h_bucket{le="+Inf"} 1', 'h_sum 1', 'h_count 1'],
      refused: { 'timestamp older than the accept window': 2, 'timestamp too far in the future': 1, 'series without a __name__ label': 3, 'invalid label (empty name, NUL byte or invalid UTF-8)': 1 },
    })
  })

  it('delta temporality, no temporality and exponential histograms: the answer says what to change', () => {
    const point = { timeUnixNano: at(now), count: 1, bucketCounts: [1], asDouble: 1 }
    const { rows, refused } = store(request([
      { name: 'a', sum: { aggregationTemporality: 1, isMonotonic: true, dataPoints: [point, point] } },
      { name: 'b', histogram: { aggregationTemporality: 1, dataPoints: [point, point, point] } },
      { name: 'c', sum: { isMonotonic: false, dataPoints: [point] } },
      { name: 'd', histogram: { dataPoints: [point] } },
      { name: 'e', exponentialHistogram: { aggregationTemporality: 2, dataPoints: [point, point] } },
      { name: 'f', exponentialHistogram: { aggregationTemporality: 1, dataPoints: [point] } },
      gauge('kept', 1),
    ]))
    expect(rows).toEqual(['kept 1'])
    expect(refused).toEqual({ [REFUSED.delta]: 5, [REFUSED.noTemporality]: 2, [REFUSED.exponential]: 3 })
  })

  it('a point of 65,536 attribute values is refused on its own, and so is everything under such a resource', () => {
    const values = ld(0x4a, kvArray('a', 65_536))
    const pointOf = (...fields: Uint8Array[]) => ld(0x0a, cat(fixed64(0x19, NS), fixed64(0x21, 1n), ...fields))
    const metric = (...points: Uint8Array[]) => ld(0x12, cat(strField(0x0a, 'h'), ld(0x4a, cat(...points, Uint8Array.from([0x10, 2])))))
    const body = (resource: Uint8Array, ...points: Uint8Array[]) => ld(0x0a, cat(ld(0x0a, resource), ld(0x12, metric(...points))))
    const service = ld(0x0a, cat(strField(0x0a, 'service.name'), ld(0x12, strField(0x0a, 'svc'))))
    const one = decode(body(service, pointOf(values), pointOf()), false)
    expect(rowsOf(one)).toEqual(['h_bucket{le="+Inf"} 1', 'h_count 1'])
    expect(Object.fromEntries(one.rejected)).toEqual({ 'label set too large to fit one batch': 1 })
    const all = decode(body(ld(0x0a, kvArray('a', 65_536)), pointOf(), pointOf()), false)
    expect(rowsOf(all)).toEqual([])
    expect(Object.fromEntries(all.rejected)).toEqual({ 'label set too large to fit one batch': 2 })
  })

  it('a malformed body is 400, also in the fields only histograms and summaries have', () => {
    const point = (...fields: Uint8Array[]) => ld(0x0a, ld(0x12, ld(0x12, cat(strField(0x0a, 'h'), ld(0x4a, cat(ld(0x0a, cat(fixed64(0x19, NS), ...fields)), Uint8Array.from([0x10, 2])))))))
    expect(status(() => decode(point(ld(0x32, rep([0], 8)), ld(0x3a, new Uint8Array(0))), false))).toBe('ok')
    for (const bad of [ld(0x32, rep([0], 12)), ld(0x3a, rep([0], 7)), Uint8Array.from([0x32, 200, 1, 0]), Uint8Array.from([0x31, 0])]) expect(status(() => decode(point(bad), false))).toBe(400)
    const json = (p: J, kind = 'histogram') => status(() => decode(new TextEncoder().encode(JSON.stringify(request([{ name: 'h', [kind]: { aggregationTemporality: 2, dataPoints: [p] } }]))), true))
    expect(json({ count: '18446744073709551615', bucketCounts: [1e3] })).toBe('ok')
    for (const bad of [
      { count: '18446744073709551616' }, { count: -1 }, { count: 'x' }, { count: 1.5 }, { count: 2 ** 64 }, { bucketCounts: ['-1'] }, { bucketCounts: 3 }, { bucketCounts: [null] },
      { explicitBounds: ['x'] }, { explicitBounds: [null] }, { sum: {} },
    ]) expect(json(bad), JSON.stringify(bad)).toBe(400)
    for (const bad of [{ quantileValues: [3] }, { quantileValues: [{ quantile: 'x' }] }, { quantileValues: [{ value: true }] }]) expect(json(bad, 'summary'), JSON.stringify(bad)).toBe(400)
  })
})

describe('a point is stored whole or not at all', () => {
  const buckets = (n: number, extra: J = {}) => histogram({ count: n, sum: 1, bucketCounts: Array(n + 1).fill(1), explicitBounds: Array.from({ length: n }, (_, i) => i), ...extra })

  it('a point of more rows than one batch holds is refused, however many buckets the sender claims', () => {
    // The largest that fits, found by the size of its batch; one bucket more does not.
    const sizeOf = (n: number) => [...buildBatches(decode(otlpProto(request([buckets(n)])), false), new Int32Array(n + 3), 1 << 20).values()][0]![0]!.bytes.length
    const cap = 8192
    let most = 1
    while (sizeOf(most + 1) <= cap) most++
    expect(store(request([buckets(most)]), { maxBatchBytes: cap }).rows).toHaveLength(most + 3)
    expect(store(request([buckets(most + 1), buckets(most)]), { maxBatchBytes: cap })).toEqual({ rows: store(request([buckets(most)])).rows, refused: { [REFUSED.tooLarge]: 1 } })
    // Far too many are refused as well, and not held on the way.
    expect(store(request([buckets(1000)]), { maxBatchBytes: cap }).refused).toEqual({ [REFUSED.tooLarge]: 1 })
    const quantileValues = Array.from({ length: 1000 }, (_, i) => ({ quantile: i, value: i }))
    expect(store(request([summary({ count: 1, quantileValues })]), { maxBatchBytes: cap }).refused).toEqual({ [REFUSED.tooLarge]: 1 })
    const d = new Distribution(cap)
    for (let i = 0; i < 100_000; i++) d.bucket(1, 0)
    for (let i = 0; i < 100_000; i++) d.bound(i)
    expect(d.resolve(true)).toBe(Reject.PointTooLarge)
    expect(Object.values(d).reduce((n, v) => n + (ArrayBuffer.isView(v) ? v.byteLength : 0), 0)).toBeLessThan(cap * 4)
  })

  it('batches are cut between points, never inside one', () => {
    const points = Array.from({ length: 40 }, (_, i) => ({ count: i, sum: i, bucketCounts: [i, 0, 0, 0], explicitBounds: [1, 2, 3], attributes: [str('n', String(i))] }))
    const c = decode(otlpProto(request([gauge('g', 1), histogram(...points), gauge('g2', 2)])), false)
    const batches = batchesOf(c, 1500)
    expect(batches.length).toBeGreaterThan(8)
    expect(batches.flat()).toHaveLength(2 + 40 * 6)
    for (const batch of batches) {
      const per = new Map<string, number>()
      for (const row of batch) {
        const n = /n="(\d+)"/.exec(row)?.[1]
        if (n !== undefined) per.set(n, (per.get(n) ?? 0) + 1)
      }
      for (const rows of per.values()) expect(rows).toBe(6)
    }
    // A cap below one point (a shard configured down): still never cut. The two gauges come first, and fit one batch.
    expect(batchesOf(c, 200).map((batch) => batch.length)).toEqual([2, ...Array(40).fill(6)])
  })

  it('histograms take what the gauges and sums leave of a request, wherever they stand in it, and are never the reason for a 413', () => {
    const points = (n: number) => histogram(...Array.from({ length: n }, (_, i) => ({ count: 1, sum: 1, bucketCounts: [0, 1], explicitBounds: [1], attributes: [str('n', String(i))] })))
    const gauges = (n: number) => ({ name: 'g', gauge: { dataPoints: Array.from({ length: n }, (_, i) => ({ timeUnixNano: at(now), asDouble: 1, attributes: [str('n', String(i))] })) } })
    for (const metrics of [[points(10), gauges(5)], [gauges(5), points(10)]]) {
      // Four series a point: 5 + 3 * 4 = 17 of 20.
      for (const limits of [{ maxSeries: 20 }, { maxSamples: 20 }]) {
        const { rows, refused } = store(request(metrics), limits)
        expect(rows.filter((r) => r.startsWith('g{'))).toHaveLength(5)
        expect(rows.filter((r) => r.startsWith('h_'))).toHaveLength(12)
        expect(refused).toEqual({ [REFUSED.full]: 7 })
      }
      // The same for the bytes of the series table: exactly full, and one byte short of it.
      const all = decode(otlpProto(request([gauges(5), points(3)])), false).decoded
      expect(store(request(metrics), { maxDecodedBytes: all }).refused).toEqual({ [REFUSED.full]: 7 })
      expect(store(request(metrics), { maxDecodedBytes: all - 1 }).refused).toEqual({ [REFUSED.full]: 8 })
    }
    // Later points may still fit: the limit is not a switch.
    expect(store(request([histogram({ bucketCounts: Array(30).fill(0), explicitBounds: Array.from({ length: 29 }, (_, i) => i) }, { bucketCounts: [0] })]), { maxSeries: 20 })).toEqual({ rows: ['h_bucket{le="+Inf"} 0', 'h_count 0'], refused: { [REFUSED.full]: 1 } })
    // Gauges over the limits are 413, as before.
    expect(status(() => decode(otlpProto(request([points(1), gauges(21)])), false, { maxSeries: 20 }))).toBe(413)
    expect(status(() => decode(otlpProto(request([gauges(21), points(1)])), false, { maxSamples: 20 }))).toBe(413)
  })
})

describe('over HTTP', () => {
  const PROTO = 'application/x-protobuf'
  const attrs = (n: number | string) => [str('n', String(n))]
  /** Four series a point. */
  const point = (n: number | string, ms = now): J => ({ timeUnixNano: at(ms), count: 5, sum: 2, bucketCounts: [2, 3], explicitBounds: [1], attributes: attrs(n) })
  const points = (from: number, to: number, ms = now) => histogram(...Array.from({ length: to - from }, (_, i) => point(from + i, ms)))
  async function tenantWith(limit: number, slots = 1): Promise<{ tenant: string; key: string; map: PoolMap }> {
    const tenant = newTenant('hist')
    const key = await makeKey(tenant)
    const map: PoolMap = { pool: `hist/${tenant}`, slots, spread: slots, epoch: 1 }
    await setPool(tenant, map)
    await env.CONFIG.put(`limits:${tenant}`, JSON.stringify({ active_series: limit }))
    clearCaches()
    return { tenant, key, map }
  }
  async function send(key: string, req: J, extra = {}): Promise<{ status: number; rejected: number; message: string }> {
    const res = await postOtlp(key, JSON.stringify(req), 'application/json', extra)
    const body = (await res.json()) as { partialSuccess?: { rejectedDataPoints?: string; errorMessage?: string }; message?: string }
    return { status: res.status, rejected: Number(body.partialSuccess?.rejectedDataPoints ?? 0), message: body.partialSuccess?.errorMessage ?? body.message ?? '' }
  }
  /** The points stored, by time and `n`, with how many rows each has. */
  async function storedPoints(map: PoolMap, tenant: string): Promise<Map<string, number>> {
    const out = new Map<string, number>()
    for (const s of await tail(map, tenant)) {
      const id = `${Number(s.ts) - now} ${s.labels.n}`
      out.set(id, (out.get(id) ?? 0) + 1)
    }
    return out
  }

  it('partial_success counts data points, not series, and names the first metric of each reason', async () => {
    const tenant = newTenant()
    const key = await makeKey(tenant)
    const req = request([
      { name: 'rpc.size', unit: 'By', exponentialHistogram: { aggregationTemporality: 2, dataPoints: [point(0)] } },
      { name: 'jobs', sum: { aggregationTemporality: 1, isMonotonic: true, dataPoints: [{ timeUnixNano: at(now), asInt: 1 }] } },
      { name: 'lat', unit: 's', histogram: { aggregationTemporality: 1, dataPoints: [point(0), point(1)] } },
      histogram(point(0), { ...point(1), explicitBounds: [1, 2] }),
      { ...histogram({ ...point(2), explicitBounds: [1, 2] }), name: 'second' },
    ])
    const answer = await send(key, req)
    expect(answer).toEqual({
      status: 200,
      rejected: 6,
      message: `3 ${REFUSED.delta}, first in jobs_total; 1 ${REFUSED.exponential}, first in rpc_size_bytes; 2 ${REFUSED.counts}, first in h`,
    })
    expect(await storedPoints(DEFAULT_MAP, tenant)).toEqual(new Map([['0 0', 4]]))
    // The same count and text in the protobuf answer.
    const res = await postOtlp(key, otlpProto(req), PROTO)
    expect(new TextDecoder().decode(await res.arrayBuffer())).toContain(answer.message)
  })

  it('at the active-series limit a point is left out whole, the rows of its active series too', async () => {
    const t = await tenantWith(4 * 6 + 3) // six points and three quarters
    expect(await send(t.key, request([points(0, 4)]))).toEqual({ status: 200, rejected: 0, message: '' })
    // Four it has, and five new ones with room for two and three quarters.
    const over = await send(t.key, request([points(0, 9, now + 1)]))
    expect(over.status).toBe(200)
    expect(over.rejected).toBe(3)
    expect(over.message).toBe('active series limit reached: the limit is 27 active series per tenant (27 on each of its shards, 16 active on the fullest); 3 data points refused for 9 new series they need; points whose series are all active were accepted')
    expect(await storedPoints(t.map, t.tenant)).toEqual(new Map([...[0, 1, 2, 3].map((n) => [`0 ${n}`, 4] as const), ...[0, 1, 2, 3, 4, 5].map((n) => [`1 ${n}`, 4] as const)]))
    // The series of a refused point did not become active: there is still room for three.
    expect((await shardStub(t.map, 0).seriesCount(t.tenant)).count).toBe(24)
    // A point that needs one new bucket is refused with its four active series; a gauge still has room.
    const finer = await send(t.key, request([histogram({ ...point(0, now + 2), bucketCounts: [1, 1, 1, 1, 1, 0], explicitBounds: [1, 2, 3, 4, 5] }), gauge('g', 1, attrs('g'))]))
    expect(finer).toMatchObject({ status: 200, rejected: 1 })
    const stored = await storedPoints(t.map, t.tenant)
    expect(stored.get('2 0')).toBeUndefined()
    expect(stored.get('0 g')).toBe(1)
  })

  it('a request of many batches at the limit is answered at once: every point is stored whole or counted', async () => {
    // Batches of about five points, so more than twenty for each shard.
    const small = { env: { INGEST_LIMITS: JSON.stringify({ maxBatchBytes: 2000 }) } }
    const slots = 2
    const t = await tenantWith(40 * slots, slots)
    /** Four instances whose rows go to each shard. */
    const instances = Array.from({ length: slots }, (_, slot) => {
      const out: string[] = []
      for (let i = 0; out.length < 4; i++) if (slotFor(t.map, t.tenant, `job=svc\u0000instance=i${i}`) === slot) out.push(`i${i}`)
      return out
    }).flat()
    const each = (metric: J) => ({ resourceMetrics: instances.flatMap((i) => request([metric], [str('service.name', 'svc'), str('service.instance.id', i)]).resourceMetrics) })

    // 32 active series on each shard, of 40.
    expect(await send(t.key, each(points(0, 2)), small)).toEqual({ status: 200, rejected: 0, message: '' })
    const before = await Promise.all(Array.from({ length: slots }, async (_, slot) => (await shardStub(t.map, slot).stats()).reserved!))
    const req = each(points(0, 30, now + 1))
    const answer = await send(t.key, req, small)
    expect(answer.status).toBe(200)

    const rows = new Map<string, number>()
    const stored = await tail(t.map, t.tenant)
    for (const s of stored) if (Number(s.ts) === now + 1) rows.set(`${s.labels.instance} ${s.labels.n}`, (rows.get(`${s.labels.instance} ${s.labels.n}`) ?? 0) + 1)
    // The two active points of every instance, and the two new ones each shard has room for, all of them whole.
    expect(new Set(rows.values())).toEqual(new Set([4]))
    for (const i of instances) expect([rows.has(`${i} 0`), rows.has(`${i} 1`)]).toEqual([true, true])
    expect(rows.size).toBe(instances.length * 2 + slots * 2)
    expect(answer.rejected).toBe(instances.length * 30 - rows.size)
    // Nothing was stored twice on the way, and it did not take a round for each batch.
    expect(stored).toHaveLength(4 * (instances.length * 2 + rows.size))
    const c = decode(new TextEncoder().encode(JSON.stringify(req)), true)
    const slotOf = Int32Array.from({ length: c.nSeries }, (_, i) => slotFor(t.map, t.tenant, c.routes[c.routeOf[i]!]!))
    for (const [slot, batches] of buildBatches(c, slotOf, 2000)) {
      expect((await shardStub(t.map, slot).seriesCount(t.tenant)).count).toBe(40)
      const { reserved } = await shardStub(t.map, slot).stats()
      expect(batches.length).toBeGreaterThan(20)
      expect(reserved! - before[slot]!).toBeLessThanOrEqual(4)
    }
  })
})
