// What each receiver makes of one unusual data point, and of instrumentation scopes: sends every case to every
// receiver and prints what was answered and what is stored.
//
//   node probe.mjs [--only case,case] NAME=ORIGIN[,HEADERS_FILE[,HEADERS_FILE_TO_READ]] ...
//
// The receiver named `viz` takes OTLP at /v1/metrics, every other one is a Prometheus with
// --web.enable-otlp-receiver. HEADERS_FILE holds `Name: value` lines (mode 0600); the second one is for a key
// that only writes.
import { readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const at = args.indexOf('--only')
const only = at < 0 ? null : args.splice(at, 2)[1].split(',')
const headersIn = (file) => (file ? Object.fromEntries(readFileSync(file, 'utf8').split('\n').filter((l) => l.includes(':')).map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()])) : {})
const receivers = args.map((a) => {
  const [name, rest] = [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]
  const [origin, write, read = write] = rest.split(',')
  return { name, origin, write: headersIn(write), read: headersIn(read), otlp: name === 'viz' ? '/v1/metrics' : '/api/v1/otlp/v1/metrics' }
})
if (!receivers.length) throw new Error('usage: node probe.mjs [--only case,case] NAME=ORIGIN[,HEADERS_FILE[,HEADERS_FILE_TO_READ]] …')

const now = Date.now()
const run = now.toString(36)
const timeUnixNano = `${now}000000`
const attributes = (o) => Object.entries(o).map(([key, v]) => ({ key, value: { stringValue: v } }))
const point = (p) => ({ timeUnixNano, startTimeUnixNano: `${now - 60_000}000000`, ...p })
const histogram = (p, more = {}) => ({ name: 'm', histogram: { aggregationTemporality: 2, dataPoints: [point(p)], ...more } })
const summary = (p) => ({ name: 'm', summary: { dataPoints: [point(p)] } })
const gauge = (v) => ({ name: 'm', gauge: { dataPoints: [point({ asDouble: v })] } })
const observed = (n, more = {}) => histogram({ count: String(n), sum: n, bucketCounts: [String(n), '0'], explicitBounds: [1], ...more })
const library = (name, metrics, more = {}) => ({ scope: { name, version: '1.2.3' }, metrics, ...more })

const CASES = {
  usual: ['a histogram, bounds 0, 1, 2.5', histogram({ count: '10', sum: 3.5, bucketCounts: ['1', '2', '3', '4'], explicitBounds: [0, 1, 2.5], min: 0.1, max: 9 })],
  bounds: ['bounds that need an exponent', histogram({ count: '6', sum: 1, bucketCounts: ['1', '1', '1', '1', '1', '1'], explicitBounds: [1e-7, 0.00001, 100000, 1e6, 1.5e21] })],
  nosum: ['no sum', histogram({ count: '3', bucketCounts: ['1', '2'], explicitBounds: [1] })],
  nobuckets: ['no buckets and no bounds', histogram({ count: '3', sum: 4 })],
  infinity: ['a last bound of +Inf', histogram({ count: '6', sum: 4, bucketCounts: ['1', '2', '3', '0'], explicitBounds: [1, 2, 'Infinity'] })],
  mismatch: ['a count of 2 over buckets that add up to 6', histogram({ count: '2', sum: 4, bucketCounts: ['1', '2', '3'], explicitBounds: [1, 2] })],
  large: ['counts over 2^53', histogram({ count: '18446744073709551615', sum: 1, bucketCounts: ['9007199254740993', '9007199254740993', '18428729675200069629'], explicitBounds: [1, 2] })],
  short: ['two counts for three bounds', histogram({ count: '6', sum: 4, bucketCounts: ['1', '2'], explicitBounds: [1, 2, 3] })],
  long: ['five counts for two bounds', histogram({ count: '15', sum: 4, bucketCounts: ['1', '2', '3', '4', '5'], explicitBounds: [1, 2] })],
  unsorted: ['bounds 2, 1', histogram({ count: '6', sum: 4, bucketCounts: ['1', '2', '3'], explicitBounds: [2, 1] })],
  twice: ['bounds 1, 1', histogram({ count: '6', sum: 4, bucketCounts: ['1', '2', '3'], explicitBounds: [1, 1] })],
  le: ['an attribute named le', histogram({ count: '3', sum: 1, bucketCounts: ['1', '2'], explicitBounds: [1], attributes: attributes({ le: 'mine' }) })],
  delta: ['delta temporality', histogram({ count: '1', sum: 1, bucketCounts: ['1'] }, { aggregationTemporality: 1 })],
  unspecified: ['no temporality', histogram({ count: '1', sum: 1, bucketCounts: ['1'] }, { aggregationTemporality: undefined })],
  exponential: ['an exponential histogram', { name: 'm', exponentialHistogram: { aggregationTemporality: 2, dataPoints: [point({ count: '4', sum: 5, scale: 0, zeroCount: '1', positive: { offset: 0, bucketCounts: ['1', '2'] } })] } }],
  summary: ['a summary', summary({ count: '5', sum: 12.5, quantileValues: [{ quantile: 0, value: 1 }, { quantile: 0.5, value: 2 }, { quantile: 0.99, value: 'NaN' }, { quantile: 1, value: 9 }] })],
  quantiles: ['a summary with one quantile twice', summary({ count: '5', sum: 12.5, quantileValues: [{ quantile: 0.5, value: 1 }, { quantile: 0.5, value: 2 }] })],
  ratio: ['the unit 1', { ...histogram({ count: '1', sum: 1, bucketCounts: ['1'] }), unit: '1' }],
  // From here on the scopes of a request, each with its metrics.
  scope: ['a histogram and a gauge from a scope with everything a scope can have', [{
    scope: { name: 'lib/a', version: '1.2.3', attributes: attributes({ 'build.kind': 'debug', name: 'dropped', 'a..b': 'two dots' }) }, schemaUrl: 'https://example.com/schemas/1',
    metrics: [observed(3), { ...gauge(3), name: 'g' }],
  }]],
  histograms: ['the same histogram from two scopes', [library('lib/a', [observed(3)]), library('lib/b', [observed(11)])]],
  gauges: ['the same gauge from two scopes', [library('lib/a', [gauge(3)]), library('lib/b', [gauge(11)])]],
  unnamed: ['a scope with a version and an attribute, and no name', [library('', [observed(3)], { scope: { version: '1.2.3', attributes: attributes({ 'build.kind': 'debug' }) } })]],
  owns: ['a point with an attribute otel.scope.name', [library('lib/a', [observed(3, { attributes: attributes({ 'otel.scope.name': 'mine' }) })])]],
}

const value = (v) => (typeof v === 'string' ? v : 'a native histogram')
/** The series of a case and the values each holds at the time that was sent. */
async function stored({ origin, read }, job) {
  const get = async (query, time) => {
    const r = await fetch(`${origin}/api/v1/query?${new URLSearchParams({ query, time: String(time / 1000) })}`, { headers: read })
    if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`)
    return (await r.json()).data.result
  }
  return (await get(`{job="${job}",__name__!="target_info"}`, now)).map((s) => {
    const { __name__, job: _, ...labels } = s.metric
    const text = Object.entries(labels).map(([k, v]) => `${k}="${v}"`).join(',')
    return `${__name__}${text ? `{${text}}` : ''} ${value(s.value?.[1] ?? s.histogram)}`
  }).sort()
}

/** The first text in an answer that says why: a partial success or an error, protobuf not needed since JSON is sent. */
const why = (text) => {
  try {
    const j = JSON.parse(text || '{}')
    return j.partialSuccess ? `refused ${j.partialSuccess.rejectedDataPoints}: ${j.partialSuccess.errorMessage}` : j.message ?? ''
  } catch {
    return text.trim()
  }
}
for (const [name, [what, sent]] of Object.entries(CASES)) {
  if (only && !only.includes(name)) continue
  const job = `probe-${name}-${run}`
  const body = JSON.stringify({ resourceMetrics: [{ resource: { attributes: attributes({ 'service.name': job }) }, scopeMetrics: Array.isArray(sent) ? sent : [{ metrics: [sent] }] }] })
  console.log(`\n${name}: ${what}`)
  for (const r of receivers) {
    const res = await fetch(`${r.origin}${r.otlp}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...r.write }, body })
    const told = why(await res.text())
    const series = await stored(r, job)
    console.log(`  ${r.name}: HTTP ${res.status}${told ? `, ${told}` : ''}`)
    console.log(`    ${series.length ? series.join('  ') : 'nothing stored'}`)
  }
}
