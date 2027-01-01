// OTLP histograms and summaries: the request latency every OpenTelemetry SDK reports by default. What is
// stored is compared series by series with what Prometheus' own OTLP receiver makes of the same points
// (`le` in the form it writes for scraped targets), and the quantiles with ones computed here from the
// buckets that were sent. What viz does not store is refused, and the answer says what to change. Two
// libraries that report the same metric are not mixed up.
//
// The test at the tenant's active-series limit refuses everything new the tenant sends while it runs, so
// it is skipped unless asked for, against a tenant nothing else is using at that moment:
//   VIZ_E2E_TENANT_LIMITS=1 node e2e/run.mjs … --only histograms
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { attrs, cleanup, eventually, http, mint, ns, ok, onCleanup, otlp, prom, runId, target } from '../lib/viz.mjs'
import { metricsOf, otlpProto, partial, samplesOf } from '../lib/ingest.mjs'

after(cleanup)

const MIN = 60_000
let key
before(async () => {
  key = (await mint(['write', 'read'], { name: `e2e histograms ${runId}` })).key
})

/** The bounds OpenTelemetry's HTTP conventions advise, and how Prometheus writes each as a label. */
const BOUNDS = { 0.005: '0.005', 0.01: '0.01', 0.025: '0.025', 0.05: '0.05', 0.075: '0.075', 0.1: '0.1', 0.25: '0.25', 0.5: '0.5', 0.75: '0.75', 1: '1.0', 2.5: '2.5', 5: '5.0', 7.5: '7.5', 10: '10.0' }
const explicitBounds = Object.keys(BOUNDS).map(Number).sort((a, b) => a - b)
const total = (counts) => counts.reduce((a, b) => a + b, 0)

/** One data point of a cumulative histogram over `explicitBounds`; `more` replaces or adds fields. */
const point = (counts, sum, { at = Date.now() - 1_000, attributes = {}, ...more } = {}) => ({
  startTimeUnixNano: ns(at - 10 * MIN), timeUnixNano: ns(at), attributes: attrs(attributes), count: String(total(counts)), sum, bucketCounts: counts.map(String), explicitBounds, ...more,
})
const histogram = (name, dataPoints, more = {}) => ({ name, unit: 's', histogram: { aggregationTemporality: 2, dataPoints, ...more } })
const service = (name, more = {}) => attrs({ 'service.name': name, run: runId, ...more })
const send = async (resource, metrics, how = otlpProto) => partial(ok(await how(key, 'metrics', metricsOf(resource, metrics)), 200))
const names = async (selector, more) => (await prom.query(key, `{run="${runId}",${selector}}`, more)).result.map((r) => r.metric.__name__).sort()
const near = (got, want, what) => assert.ok(Math.abs(got - want) <= 1e-9 * Math.abs(want), `${what}: ${got}, not ${want}`)

describe('OTLP histograms and summaries', { concurrency: true }, () => {
  test('HIS-01 a histogram as an SDK sends it is stored as _bucket, _sum and _count, exactly, from protobuf and from JSON', async () => {
    const counts = explicitBounds.map((_, i) => i).concat(3)
    const t = Date.now() - 2_000
    const p = point(counts, 12.75, { at: t, attributes: { 'http.request.method': 'GET', 'http.route': '/cart/{id}', 'http.response.status_code': 200 } })
    const values = counts.map(((sum) => (n) => (sum += n))(0)).map(String)
    for (const [how, sender] of Object.entries({ proto: otlpProto, json: otlp })) {
      assert.deepEqual(await send(service('shop', { 'service.instance.id': 'a', how }), [histogram('http.server.request.duration', [p])], sender), { rejected: 0, message: '' })
      const labels = { how, http_request_method: 'GET', http_response_status_code: '200', http_route: '/cart/{id}', instance: 'a', job: 'shop', run: runId }
      const name = 'http_server_request_duration_seconds'
      const want = [
        ...[...explicitBounds.map((b) => BOUNDS[b]), '+Inf'].map((le, i) => ({ labels: { __name__: `${name}_bucket`, ...labels, le }, samples: [[t, values[i]]] })),
        { labels: { __name__: `${name}_sum`, ...labels }, samples: [[t, '12.75']] },
        { labels: { __name__: `${name}_count`, ...labels }, samples: [[t, String(total(counts))]] },
      ]
      const byLabels = (list) => Object.fromEntries(list.map((s) => [JSON.stringify(Object.entries(s.labels).sort()), s.samples]))
      assert.deepEqual(byLabels(await samplesOf(key, `{run="${runId}",job="shop",how="${how}"}`)), byLabels(want), how)
    }
  })

  test('HIS-02 quantiles, rate, average and the share under a bound are what the sent buckets say, also through the documented query', async () => {
    // Every 15 s for three minutes, 100 more requests: 92 within 0.1 s, 97 within 0.25 s, taking 5.5 s together.
    const each = [0, 2, 10, 40, 30, 10, 5, 2, 1, 0, 0, 0, 0, 0, 0]
    const end = Math.floor(Date.now() / 1000 - 5) * 1000
    const route = `/his/${runId}`
    const points = Array.from({ length: 13 }, (_, i) => point(each.map((n) => n * (i + 1)), 5.5 * (i + 1), { at: end - (12 - i) * 15_000, attributes: { 'http.route': route } }))
    assert.deepEqual(await send(service('latency'), [histogram('http.server.request.duration', points)]), { rejected: 0, message: '' })
    const h = 'http_server_request_duration_seconds'
    const m = `{run="${runId}",job="latency"}`
    const one = async (query) => {
      const { result } = await prom.query(key, query, { time: String(end / 1000) })
      assert.equal(result.length, 1, query)
      return Number(result[0].value[1])
    }
    // The 95th of 100 is the third of the five between 0.1 and 0.25 s; the median the 38th of the 40 between 0.025 and 0.05 s.
    near(await one(`histogram_quantile(0.95, sum by (le) (rate(${h}_bucket${m}[1m])))`), 0.1 + 0.15 * (3 / 5), 'the 95th percentile')
    near(await one(`histogram_quantile(0.5, sum by (le) (rate(${h}_bucket${m}[1m])))`), 0.025 + 0.025 * (38 / 40), 'the median')
    near(await one(`sum(rate(${h}_count${m}[1m]))`), 100 / 15, 'requests a second')
    near(await one(`sum(rate(${h}_sum${m}[1m])) / sum(rate(${h}_count${m}[1m]))`), 0.055, 'the average')
    near(await one(`sum(rate(${h}_bucket{run="${runId}",job="latency",le="0.1"}[1m])) / sum(rate(${h}_count${m}[1m]))`), 0.92, 'the share within 0.1 s')
    assert.equal(await one(`sum(${h}_bucket{run="${runId}",job="latency",le="1.0"})`), 1_300, 'le="1.0" is how a whole number is written')

    const documented = /```promql[^\n]*\n(histogram_quantile[\s\S]*?)```/.exec(ok(await http('GET', '/docs/from-an-application.md'), 200).text)?.[1].trim().replaceAll('checkout', 'latency')
    assert.ok(documented, 'the page has a latency query')
    const { result } = await prom.query(key, documented, { time: String(end / 1000) })
    near(Number(result.find((r) => r.metric.http_route === route)?.value[1]), 0.19, `${documented}, this route`)
  })

  test('HIS-03 a summary is stored as its quantiles, _sum and _count', async () => {
    const at = Date.now() - 2_000
    const summary = { name: 'rpc.duration', unit: 'ms', summary: { dataPoints: [{ timeUnixNano: ns(at), count: '42', sum: 99.5, quantileValues: [{ quantile: 0.5, value: 1.25 }, { quantile: 0.99, value: 20 }, { quantile: 1, value: 31.5 }] }] } }
    assert.deepEqual(await send(service('summary'), [summary], otlp), { rejected: 0, message: '' })
    const got = await samplesOf(key, `{run="${runId}",job="summary"}`)
    assert.deepEqual(got.map((s) => [s.labels.__name__, s.labels.quantile, s.samples]).sort(([, a = '', [[, x]]], [, b = '', [[, y]]]) => (a + x < b + y ? -1 : 1)), [
      ['rpc_duration_milliseconds', '0.5', [[at, '1.25']]], ['rpc_duration_milliseconds', '0.99', [[at, '20']]], ['rpc_duration_milliseconds', '1.0', [[at, '31.5']]],
      ['rpc_duration_milliseconds_count', undefined, [[at, '42']]], ['rpc_duration_milliseconds_sum', undefined, [[at, '99.5']]],
    ])
  })

  test('HIS-04 exponential histograms and delta temporality are refused and counted, the answer names the setting to change, and the rest is stored', async () => {
    const counts = [1, ...Array(14).fill(0)]
    const t = { startTimeUnixNano: ns(Date.now() - MIN), timeUnixNano: ns(Date.now() - 1_000) }
    const metrics = [
      { name: 'his.exp', unit: 's', exponentialHistogram: { aggregationTemporality: 2, dataPoints: [{ ...t, count: '3', sum: 6, zeroCount: '3' }, { ...t, count: '4', sum: 6, zeroCount: '4', attributes: attrs({ a: 'b' }) }] } },
      histogram('his.delta', [point(counts, 1)], { aggregationTemporality: 1 }),
      { name: 'his.delta.sum', sum: { aggregationTemporality: 1, isMonotonic: true, dataPoints: [{ ...t, asInt: '1' }] } },
      histogram('his.none', [point(counts, 1)], { aggregationTemporality: undefined }),
      histogram('his.kept', [point(counts, 1)]),
      { name: 'his.kept.gauge', gauge: { dataPoints: [{ ...t, asDouble: 1 }] } },
    ]
    for (const [how, sender] of Object.entries({ proto: otlpProto, json: otlp })) {
      const p = await send(service('refused', { how }), metrics, sender)
      assert.equal(p.rejected, 5, how)
      const why = ['2 exponential histogram (', 'OTEL_EXPORTER_OTLP_METRICS_DEFAULT_HISTOGRAM_AGGREGATION=explicit_bucket_histogram', 'first in his_exp_seconds', '2 data point with delta temporality (', 'OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=cumulative', 'delta_to_cumulative', '1 sum or histogram without an aggregation temporality']
      for (const w of why) assert.ok(p.message.includes(w), `${how}: "${w}" in "${p.message}"`)
      assert.deepEqual([...new Set(await names(`job="refused",how="${how}"`))], ['his_kept_gauge', 'his_kept_seconds_bucket', 'his_kept_seconds_count', 'his_kept_seconds_sum'])
    }
  })

  test('HIS-05 a point that is no histogram is refused whole and named, and its neighbours are stored', async () => {
    const good = point([1, ...Array(14).fill(0)], 1)
    const bad = {
      short: { ...good, bucketCounts: good.bucketCounts.slice(1) },
      order: { ...good, explicitBounds: explicitBounds.with(3, 100) },
    }
    const p = await send(service('malformed'), [...Object.entries(bad).map(([n, x]) => histogram(`his.${n}`, [x])), histogram('his.good', [good])])
    assert.equal(p.rejected, 2, 'a refused histogram counts as one data point')
    for (const w of ['1 histogram whose bucket counts do not match its bounds', 'first in his_short_seconds', '1 histogram whose bounds are not in increasing order', 'first in his_order_seconds']) assert.ok(p.message.includes(w), `"${w}" in "${p.message}"`)
    assert.deepEqual([...new Set(await names('job="malformed"'))], ['his_good_seconds_bucket', 'his_good_seconds_count', 'his_good_seconds_sum'])
  })

  test('HIS-06 a point without a recorded value ends every series of the histogram, its sum included', async () => {
    const [first, last] = [Date.now() - 40_000, Date.now() - 10_000]
    await send(service('gone'), [histogram('his.gone', [point([1, ...Array(14).fill(0)], 1, { at: first })])])
    // As the Collector says that a scrape target is gone: bounds, and no counts and no sum.
    await send(service('gone'), [histogram('his.gone', [{ timeUnixNano: ns(last), explicitBounds, flags: 1 }])], otlp)
    const at = (ms) => names('job="gone"', { time: String(ms / 1000) })
    assert.equal((await at(last - 1)).length, 17, 'until then')
    assert.deepEqual(await at(last), [], 'from then on')
  })

  test('HIS-07 two libraries that report one metric stay two histograms; two that report one gauge share its series, and the sender is told', async () => {
    const at = Date.now() - 2_000
    const library = (name, n) => ({
      scope: { name, version: '1.2.3' }, schemaUrl: 'https://example.com/1',
      metrics: [histogram('his.two', [point([n, ...Array(14).fill(0)], n, { at })]), { name: 'his.active', gauge: { dataPoints: [{ timeUnixNano: ns(at), asDouble: n }] } }],
    })
    for (const [how, sender] of Object.entries({ proto: otlpProto, json: otlp })) {
      const resource = { attributes: service('libraries', { how }) }
      const p = partial(ok(await sender(key, 'metrics', { resourceMetrics: [{ resource, scopeMetrics: [library('lib/http', 3), library('lib/fetch', 11)] }] }), 200))
      // The gauge has no scope in its labels: both points are stored in one series, and at one time the last counts.
      assert.equal(p.rejected, 0, how)
      assert.match(p.message, /data points of gauges or sums stored in a series that another metric of the same request sends too.*his_active/, how)
      const stored = await samplesOf(key, `{run="${runId}",job="libraries",how="${how}",__name__=~"his_active|his_two_seconds_count"}`)
      const parts = ({ labels: l, samples }) => [l.__name__, l.otel_scope_name, l.otel_scope_version, l.otel_scope_schema_url, samples]
      assert.deepEqual(stored.map(parts).sort((a, b) => (a.join() < b.join() ? -1 : 1)), [
        ['his_active', undefined, undefined, undefined, [[at, '11']]],
        ['his_two_seconds_count', 'lib/fetch', '1.2.3', 'https://example.com/1', [[at, '11']]],
        ['his_two_seconds_count', 'lib/http', '1.2.3', 'https://example.com/1', [[at, '3']]],
      ], how)
    }
  })

  test('HIS-08 a request with more histograms than it may have keeps its other metrics and as many histograms as fit, and says how many it left out', async () => {
    // 100,000 series a request: one gauge and 5,882 histograms of 17.
    const at = Date.now() - 2_000
    const counts = [1, ...Array(14).fill(0)]
    const metrics = [histogram('his.big', Array.from({ length: 6_000 }, (_, i) => point(counts, i, { at, attributes: { i } }))), { name: 'his.big.gauge', gauge: { dataPoints: [{ timeUnixNano: ns(at), asDouble: 7 }] } }]
    const p = await send(service('big'), metrics)
    assert.equal(p.rejected, 118)
    assert.match(p.message, /^118 histogram or summary that did not fit the limits of one request \(send fewer data points per request: .*max_size.*\), first in his_big_seconds$/)
    const count = async (selector) => Number((await prom.query(key, `count(${selector})`)).result[0]?.value[1])
    const m = `{run="${runId}",job="big"}`
    assert.deepEqual([await count(`his_big_gauge${m}`), await count(`his_big_seconds_count${m}`), await count(`his_big_seconds_sum${m}`), await count(`his_big_seconds_bucket{run="${runId}",job="big",le="+Inf"}`), await count(`his_big_seconds_bucket{run="${runId}",job="big",le="0.005"}`)], [1, 5_882, 5_882, 5_882, 5_882])
  })
})

const LIMITS = '/api/v1/control/settings/limits'
const asked = process.env.VIZ_E2E_TENANT_LIMITS === '1'
test('HIS-09 past the active-series limit a histogram is stored whole or not at all, and the ones the tenant has go on', { skip: asked ? false : 'refuses what is new from the tenant for minutes: VIZ_E2E_TENANT_LIMITS=1, on a tenant nothing else is using' }, async () => {
  const set = async (value) => ok(await http('PUT', LIMITS, { key: target().owner, json: { value } }), 200)
  const { version, value } = ok(await http('GET', LIMITS, { key: target().owner }), 200).json
  const resource = service('limited')
  let n = 0
  const newSeries = async () => send(resource, [{ name: 'his.probe', gauge: { dataPoints: [{ timeUnixNano: ns(Date.now()), asDouble: 1, attributes: attrs({ n: n++ }) }] } }])
  onCleanup('the limits', async () => {
    await set(version > 0 && value && Object.keys(value).length ? value : { active_series: 1_000_000 })
    // Workers keep a tenant's limits for a minute or so. Whoever sends next must not be refused for this test.
    await eventually('the old limit to apply again', async () => (await newSeries()).rejected === 0, { within: 3 * MIN, every: 2_000 })
  })
  const counts = [1, 1, ...Array(13).fill(0)]
  const t = Date.now()
  const of = (c, at, more) => point(counts, 1, { at, attributes: { c }, ...more })
  assert.equal((await send(resource, [histogram('his.limited', [of('known', t - 5_000)])])).rejected, 0)
  await set({ active_series: 10 })
  await eventually('the limit to be applied', async () => (await newSeries()).rejected === 1, { within: 3 * MIN, every: 2_000 })
  // Known: all 17 series are active. New: none is. Changed: one bound more than the known one has, so one new series.
  const later = Date.now()
  const changed = of('known', later + 1, { explicitBounds: explicitBounds.toSpliced(10, 0, 2), bucketCounts: [...counts, 0].map(String) })
  const p = await send(resource, [histogram('his.limited', [of('known', later), of('new', later), changed])])
  assert.equal(p.rejected, 2)
  assert.match(p.message, /^active series limit reached: the limit is 10 active series per tenant \(\d+ on each of its shards, \d+ active on the fullest\); 2 data points refused for 18 new series they need; points whose series are all active were accepted$/)
  const stored = await samplesOf(key, `{run="${runId}",job="limited",__name__=~"his_limited.*"}`)
  assert.deepEqual([stored.length, [...new Set(stored.map((s) => s.labels.c))], [...new Set(stored.map((s) => s.samples.map(([ms]) => ms).join()))]], [17, ['known'], [`${t - 5_000},${later}`]])
})
