// The slow half of query.e2e.mjs, up to a quarter of an hour. What a tenant just sent is answered from
// memory; about ten minutes later it is in files, and the same question goes another way through the
// product (another reader, another plan). The person asking must not be able to tell: no answer
// changes, and a rate, a count or a trace whose data lies on both sides of the move is whole.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { cleanup, eventually, hexId, http, lokiPush, mint, ns, ok, otlp, remoteWrite, runId } from '../lib/viz.mjs'
import { LINES, SHOP, T0, WEB, at, near, sec, spanId, traceId, writeShop } from '../lib/query.mjs'

const R = `run="${runId}"`
let read, write
before(async () => {
  const keys = await Promise.all([mint(['read']), mint(['write'])])
  read = keys[0].key
  write = keys[1].key
})
after(cleanup)

const RANGE = '/api/v1/query_range', INSTANT = '/api/v1/query', LOGS = '/loki/api/v1/query_range', SEARCH = '/api/search', SPANS = '/api/metrics/query_range'
/**
 * Lines and traces lie fifteen hours back. The read from memory takes whatever a tenant sent for the
 * same time, and a trace search reads two hours past its window: this keeps other writers out of it.
 */
const BACK = 15 * 3_600_000, TT = T0 - BACK
const all = { start: sec(0), end: sec(159) }, logs = { start: ns(TT), end: ns(TT + LINES * 10_000), limit: 1000 }, traces = { start: TT / 1000, end: TT / 1000 + 1200 }
const c = `qry_requests_total{${R}}`, h = `qry_latency_seconds_bucket{${R}}`, g = `qry_temp{${R}}`
const shop = `{app="qry-shop",${R}}`, web = `resource.service.name = "${WEB}"`, stock = `resource.service.name = "${SHOP}"`

const QUESTIONS = [
  // PromQL, at steps that divide the range and steps that do not.
  ...[15, 60, 45, 7].flatMap((step) => [c, g, `sum by (route) (rate(${c}[5m]))`, `increase(${c}[2m])`].map((query) => [RANGE, { query, ...all, step }])),
  ...[
    `irate(${c}[1m])`, `resets(${c}[10m])`, `changes(${g}[5m])`, `delta(${g}[1m])`, `deriv(${g}[2m])`, `predict_linear(${g}[2m], 600)`,
    `avg_over_time(${g}[5m])`, `max_over_time(${g}[3m])`, `quantile_over_time(0.9, ${g}[5m])`, `stddev_over_time(${g}[5m])`, `last_over_time(${g}[15m])`, `present_over_time(${g}[1m])`, `absent_over_time(qry_temp{${R},room="lab"}[1m])`, `timestamp(${g})`,
    `histogram_quantile(0.95, sum by (le) (rate(${h}[5m])))`, `topk(2, ${c})`, `count_values("v", qry_up{${R}})`, `quantile(0.5, ${c})`, `sort_desc(${c})`,
    `rate(${c}[5m]) * on (instance) group_left (version) qry_build_info{${R}}`, `qry_up{${R}} == 0 or absent(qry_pod_ready{${R},pod="p-1"})`,
    `max_over_time(sum(rate(${c}[1m]))[10m:1m])`, `${g} offset 5m`, `${g} @ ${sec(20)}`, `sum(${c} @ end())`, `label_replace(${g}, "where", "$1", "room", "(.).*")`,
  ].map((query) => [RANGE, { query, ...all, step: 60 }]),
  ...[55, 59, 60, 78, 79, 100, 105, 159].map((n) => [INSTANT, { query: `{${R}, __name__=~"qry_(up|pod_ready|temp|build_info|requests_total)"}`, time: sec(n) }]),
  ['/api/v1/labels', { 'match[]': c, ...all }], ['/api/v1/label/route/values', { 'match[]': c, ...all }], ['/api/v1/series', { 'match[]': `{${R}}`, ...all }],
  // LogQL
  ...[shop, `${shop} |= "error"`, `${shop} | json | ms > 50 and level != "info"`, `${shop} | trace_id = "${traceId(3)}"`, `{app="qry-stock",${R}} | logfmt | size > 10KiB | line_format "{{.took}}"`, `{app="qry-raw",${R}} | json`].map((query) => [LOGS, { query, ...logs }]),
  [LOGS, { query: shop, ...logs, limit: 7 }], [LOGS, { query: shop, ...logs, limit: 7, direction: 'forward' }],
  ...[`sum by (level) (count_over_time(${shop} | json [1m]))`, `sum(rate(${shop} |= "error" [5m]))`, `quantile_over_time(0.9, ${shop} | json | unwrap ms [5m]) by (method)`, `sum(bytes_over_time({${R}}[10m])) by (app)`, `topk(1, sum by (path) (count_over_time(${shop} | json [2m])))`].map((query) => [LOGS, { query, start: TT / 1000, end: TT / 1000 + 2400, step: 60 }]),
  ['/loki/api/v1/labels', { start: logs.start, end: logs.end, query: shop }], ['/loki/api/v1/label/app/values', { start: logs.start, end: logs.end, query: `{${R}}` }], ['/loki/api/v1/series', { start: logs.start, end: logs.end, 'match[]': `{${R}}` }],
  // TraceQL
  ...[
    `{ ${web} }`, `{ ${stock} && status = error }`, `{ ${stock} && span.items >= 4 } | select(span.price)`, `{ ${web} && duration > 500ms }`, `{ ${stock} && event.exception.type = "OutOfStock" }`, `{ ${web} && link:traceID = "${traceId(2)}" }`,
    `{ ${web} } >> { ${stock} && status = error }`, `{ ${web} } > { ${stock} }`, `{ ${stock} } | count() > 2`, `{ ${stock} && name = "reserve" } | avg(duration) > 1ms`, `{ ${stock} } | by(name) | count() = 1`,
  ].map((q) => [SEARCH, { q, ...traces, limit: 100, spss: 10 }]),
  ...[`{ ${web} } | rate() by (name)`, `{ ${stock} } | count_over_time() by (status)`, `{ ${web} } | quantile_over_time(duration, .5, .9)`, `{ ${web} } | histogram_over_time(duration)`].map((q) => [SPANS, { q, ...traces, step: '60s' }]),
  [`/api/traces/${traceId(7)}`, {}], ['/api/v2/search/tag/span.items/values', { q: `{ ${stock} }`, ...traces }],
]

/** The answer without what it cost, and with a trace's spans in one order: the format gives them none. */
const plain = (res) => JSON.stringify(res.json, (k, v) => {
  if (k === 'stats' || (k === 'metrics' && v?.inspectedBytes !== undefined)) return undefined
  return k === 'batches' ? v.flatMap((b) => b.scopeSpans.flatMap((s) => s.spans.map((x) => [x.spanId, b.resource, s.scope, x]))).sort((a, b) => (a[0] < b[0] ? -1 : 1)) : v
})
async function askAll() {
  const out = new Array(QUESTIONS.length)
  let next = 0
  await Promise.all([0, 1, 2, 3].map(async () => {
    for (let i = next++; i < QUESTIONS.length; i = next++) {
      const [path, query] = QUESTIONS[i], res = ok(await http('GET', path, { key: read, query }), 200)
      out[i] = { what: `${path} ${query.query ?? query.q ?? ''} step ${query.step ?? '-'}`, answer: plain(res), files: Number(res.headers.get('x-viz-files-read')), memory: Number(res.headers.get('x-viz-tail-batches')) }
    }
  }))
  return out
}

test('QRY-50 no answer changes when its data moves from memory to files, and one that needs both sides is whole', { timeout: 25 * 60_000 }, async (t) => {
  const counter = (from, to) => [{ labels: { __name__: 'qry_cross_total', run: runId }, samples: Array.from({ length: to - from }, (_, i) => [at(from + i), 2 * (from + i)]) }]
  const cross = (from, to) => [{ stream: { app: 'qry-cross', run: runId }, values: Array.from({ length: to - from }, (_, i) => [ns(TT + (from + i) * 10_000), `n=${from + i}`]) }]
  const id = hexId(16)
  const span = (j, more = {}) => ({ resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: `cross-${runId}` } }] }, scopeSpans: [{ spans: [{ traceId: id, spanId: spanId('cross', j), ...(j ? { parentSpanId: spanId('cross', j - 1) } : {}), name: `step ${j}`, kind: 1, startTimeUnixNano: ns(TT + 600_000 + j), endTimeUnixNano: ns(TT + 600_100 + j), ...more }] }] }] })

  await writeShop(write, { back: BACK })
  ok(await remoteWrite(write, counter(0, 80)), 204)
  ok(await lokiPush(write, cross(0, 120)), 204)
  ok(await otlp(write, 'traces', span(0)), 200)
  const sent = Date.now(), inMemory = await askAll()
  for (const p of [RANGE, LOGS, SEARCH]) assert.ok(inMemory.some((a) => a.what.startsWith(p) && a.memory > 0), `${p}: nothing was read from memory, so there is no move to see`)
  assert.deepEqual(inMemory.filter((a) => /"(result|traces|series|data|tagValues)":\[\]/.test(a.answer)).map((a) => a.what), [], 'an empty answer would prove nothing')

  // A small tenant's oldest row waits ten minutes for the next write to files (design/DESIGN.md §4.3).
  const { value: inFiles } = await eventually('answers from files alone', async () => {
    const probes = await Promise.all([[RANGE, { query: c, ...all, step: 60 }], [LOGS, { query: shop, ...logs }], [SEARCH, { q: `{ ${web} }`, ...traces }]].map(([p, query]) => http('GET', p, { key: read, query })))
    return probes.every((r) => r.status === 200 && r.headers.get('x-viz-tail-batches') === '0' && Number(r.headers.get('x-viz-files-read')) > 0) && askAll()
  }, { within: 20 * 60_000, every: 15_000 })
  t.diagnostic(`${QUESTIONS.length} questions; answered from files alone ${Math.round((Date.now() - sent) / 1000)} s after the data was sent`)
  const changed = inMemory.filter((a, i) => a.answer !== inFiles[i].answer).map((a) => a.what)
  assert.deepEqual(changed, [])

  // The rest arrives now: a counter's next samples, the log's next lines, the trace's next spans.
  ok(await remoteWrite(write, counter(80, 160)), 204)
  ok(await lokiPush(write, cross(120, 240)), 204)
  ok(await otlp(write, 'traces', span(1)), 200)
  ok(await otlp(write, 'traces', span(2, { status: { code: 2 } })), 200)
  const both = (res) => { ok(res, 200); assert.ok(Number(res.headers.get('x-viz-files-read')) > 0 && Number(res.headers.get('x-viz-tail-batches')) > 0, 'read from files and from memory'); return res.json }
  const rate = both(await http('GET', RANGE, { key: read, query: { query: `increase(qry_cross_total{${R}}[5m])`, start: sec(20), end: sec(159), step: 15 } })).data.result[0].values
  assert.equal(rate.length, 140)
  for (const [time, v] of rate) assert.ok(near(v, 40), `two a tick over twenty ticks is 40, not ${v} at tick ${(time - sec(0)) / 15}`)
  const count = both(await http('GET', LOGS, { key: read, query: { query: `sum(count_over_time({app="qry-cross",${R}}[1m]))`, start: TT / 1000 + 60, end: TT / 1000 + 2340, step: 60 } })).data.result[0].values
  assert.deepEqual([...new Set(count.map(([, v]) => v))], ['6'])
  assert.equal(count.length, 39)
  const trace = both(await http('GET', `/api/traces/${id}`, { key: read }))
  assert.equal(trace.batches.flatMap((b) => b.scopeSpans.flatMap((s) => s.spans)).length, 3)
  const found = both(await http('GET', SEARCH, { key: read, query: { q: `{ resource.service.name = "cross-${runId}" && name = "step 0" } >> { status = error }`, ...traces } }))
  assert.equal(found.traces.length, 1, 'an ancestor in a file and its descendant in memory')
})

// After the test above, whose rows are in files by now: a plan speaks for the files, not for what a tenant sent in the last minutes.
test('QRY-16 the plan says beforehand that a query will be refused', { timeout: 25 * 60_000 }, async () => {
  const q = { query: `qry_wide{${R}}`, start: sec(150) - 500, end: sec(150) + 500, step: 0.1 } // refused in QRY-13
  const { value: plan } = await eventually('the plan to count the series in files', async () => {
    const p = ok(await http('GET', '/api/v1/plan', { key: read, query: q }), 200).json.data
    return p.seriesEstimate > 0 && p
  }, { within: 15 * 60_000, every: 5_000 })
  assert.equal(plan.seriesEstimate, 120, 'the series of this query, not all that share its files')
  assert.match(plan.refusal?.error ?? 'none', /max_step_points/)
  assert.ok(plan.limitsChecked.includes('max_step_points'))
  const refused = await http('GET', RANGE, { key: read, query: q })
  assert.deepEqual([refused.status, refused.json.error], [422, plan.refusal.error], 'the query is refused in the words of its plan')
})
