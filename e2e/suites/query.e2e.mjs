// The three query APIs as their documentation (docs/pages/40-query.md) and the originals define
// them: Prometheus', Loki's and Tempo's. The data and what it means are in ../lib/query.mjs; every
// expected value below follows from the numbers there. The same questions were put to Prometheus
// 3.17.0, Loki 3.7.11 and Tempo 3.1.2 over a larger data set for the review
// (design/reviews/platform-2026-12/query.md); this keeps what can be checked without them.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { cleanup, hexId, http, loki, lokiPush, mint, ns, ok, otlp, prom, remoteWrite, runId, tempo } from '../lib/viz.mjs'
import { UNKNOWN_KEY, differences, openapi } from '../lib/control.mjs'
import { BUSY, LINES, SHOP, STOCK, T0, TRACES, WEB, at, line, lineNs, near, sec, spanId, traceAt, traceId, traceMs, vector, writeBusyLogs, writeBusyTraces, writeSecondLogs, writeShop } from '../lib/query.mjs'

let read, write
before(async () => {
  const keys = await Promise.all([mint(['read']), mint(['write'])])
  read = keys[0].key
  write = keys[1].key
  await Promise.all([writeShop(write), writeSecondLogs(write)])
})
after(cleanup)

const R = `run="${runId}"`
const ask = async (query, n, more = {}) => vector(await prom.query(read, query, { time: sec(n), ...more }))
/** One value without labels. */
const one = async (query, n) => { const v = await ask(query, n); assert.equal(v.length, 1, `${query}: ${JSON.stringify(v)}`); return v[0][1] }
const closeTo = (got, want, what) => assert.ok(near(got, want), `${what}: ${got}, not ${want}`)
const promError = async (path, query, status, errorType) => {
  const res = await http('GET', path, { key: read, query })
  assert.equal(res.status, status, `${JSON.stringify(query)}: ${res.status} ${res.text.slice(0, 200)}`)
  assert.equal(res.json.status, 'error')
  assert.equal(res.json.errorType, errorType)
  return res.json.error
}

// ───────────────────────── Prometheus: answers ─────────────────────────

test('QRY-01 rate and increase follow Prometheus: extrapolated to the window, and a counter that starts again loses nothing', async () => {
  // 20 samples of (t - 5m, t] span 285 s; Prometheus extrapolates to 300 s because both ends are closer than 1.1 intervals.
  const inc = async (n) => (await ask(`increase(qry_requests_total{${R},instance="a",code="200"}[5m])`, n))[0][1]
  closeTo(await inc(80), 100, 'five per tick, twenty ticks')
  closeTo(await inc(105), (90 * 300) / 285, 'over the restart at tick 100')
  assert.equal(await one(`sum(resets(qry_requests_total{${R},instance="a"}[5m]))`, 105), '2')
  closeTo(await one(`sum(rate(qry_requests_total{${R},code="500"}[5m])) / sum(rate(qry_requests_total{${R}}[5m]))`, 80), 1 / 11, 'the share of errors')
})

test('QRY-02 an instant selector looks back five minutes and no further, and a stale marker ends a series at once', async () => {
  const pods = async (time) => vector(await prom.query(read, `qry_pod_ready{${R}}`, { time })).map(([m]) => m.pod)
  assert.deepEqual(await pods(sec(55)), ['p-1', 'p-2', 'p-3'])
  assert.deepEqual(await pods(sec(60)), ['p-2', 'p-3'], 'p-1 ended with a marker at this instant')
  assert.deepEqual(await pods(sec(79) - 0.001), ['p-2', 'p-3'], 'the last sample of p-2 is 4:59.999 old')
  assert.deepEqual(await pods(sec(79)), ['p-3'], 'five minutes old is out: the window is open on the left (Prometheus 3)')
})

test('QRY-03 a range query answers at start + k·step, whether or not the step divides the range', async () => {
  const points = async (q) => (await prom.range(read, `qry_temp{${R},room="hall"}`, q)).result[0].values
  assert.deepEqual(await points({ start: sec(0), end: sec(3), step: 15 }), [0, 1, 2, 3].map((n) => [sec(n), String(20 + n)]))
  // Steps of 40 s: 0, 40, 80, 120 and no point at the end (150 s); each takes the latest sample at or before it.
  assert.deepEqual(await points({ start: sec(0), end: sec(10), step: 40 }), [[0, 0], [40, 2], [80, 5], [120, 8]].map(([s, n]) => [sec(0) + s, String(20 + n)]))
  assert.deepEqual(await points({ start: sec(4) + 7, end: sec(4) + 7, step: 60 }), [[sec(4) + 7, '24']], 'one point')
  assert.deepEqual((await prom.range(read, `qry_temp{${R},room="lab"}`, { start: sec(76), end: sec(91), step: 15 })).result[0].values.map(([t]) => (t - sec(0)) / 15), [76, 77, 78, 90, 91], 'a gap longer than the look-back is a gap')
})

test('QRY-04 quantiles of a classic histogram are interpolated inside their bucket', async () => {
  const q = (p) => one(`histogram_quantile(${p}, sum by (le) (rate(qry_latency_seconds_bucket{${R}}[5m])))`, 80)
  for (const [p, want] of [[0.5, (0.1 * 5) / 6], [0.9, 0.5], [0.95, 0.75], [0.99, 0.95], [1, 1]]) assert.ok(Math.abs((await q(p)) - want) < 1e-9, `p${p * 100}: ${await q(p)}, not ${want}`)
  closeTo(await one(`sum(rate(qry_latency_seconds_sum{${R}}[5m])) / sum(rate(qry_latency_seconds_count{${R}}[5m]))`, 80), 0.3, 'the mean')
})

test('QRY-05 aggregation, joins, set operators and comparisons answer as on a dashboard', async () => {
  assert.deepEqual((await ask(`sum by (route) (increase(qry_requests_total{${R}}[5m]))`, 80)).map(([m, v]) => [m.route, Math.round(v * 1e6) / 1e6]), [['/cart', 180], ['/pay', 40]])
  const byVersion = async (n) => (await ask(`sum by (version) (increase(qry_requests_total{${R}}[5m]) * on (instance) group_left (version) qry_build_info{${R}})`, n)).map(([m, v]) => [m.version, Math.round(v * 1e6) / 1e6])
  assert.deepEqual(await byVersion(80), [['1.4.0', 220]])
  assert.deepEqual(await byVersion(140), [['1.4.0', 100], ['1.5.0', 120]], 'after the upgrade of a')
  assert.deepEqual(await ask(`qry_up{${R}} == 0`, 100), [[{ __name__: 'qry_up', instance: 'a' }, '0']])
  assert.deepEqual(await ask(`qry_up{${R}} == 0`, 102), [])
  assert.deepEqual(await ask(`topk(2, qry_wide{${R}})`, 150), [[{ __name__: 'qry_wide', i: '118' }, '118'], [{ __name__: 'qry_wide', i: '119' }, '119']])
  assert.deepEqual(await ask(`count(qry_wide{${R}} > 59) or vector(0)`, 150), [[{}, '60']])
  assert.deepEqual(await ask(`qry_temp{${R}} unless on (room) (qry_temp{${R}} > 25)`, 4), [[{ __name__: 'qry_temp', room: 'hall' }, '24']])
})

test('QRY-06 subqueries, offset and @ read the right window', async () => {
  assert.equal(await one(`max_over_time(sum(qry_temp{${R},room="hall"})[5m:15s])`, 80), '29')
  assert.equal(await one(`sum(qry_temp{${R},room="hall"} offset 1m)`, 13), '29', 'tick 9')
  assert.equal(await one(`sum(qry_temp{${R},room="hall"} @ ${sec(7)})`, 90), '27')
  assert.equal(await one(`sum(qry_requests_total{${R},instance="b",route="/pay"} @ end()) - sum(qry_requests_total{${R},instance="b",route="/pay"} offset 5m)`, 80), '40')
  assert.deepEqual((await prom.range(read, `sum(qry_temp{${R},room="hall"} @ start())`, { start: sec(3), end: sec(5), step: 15 })).result[0].values.map(([, v]) => v), ['23', '23', '23'])
})

test('QRY-07 a metric nobody writes is an empty answer, not an error, and absent() sees it', async () => {
  assert.deepEqual(await prom.query(read, `qry_nothing{${R}}`), { resultType: 'vector', result: [] })
  assert.deepEqual(await prom.range(read, `rate(qry_nothing{${R}}[5m])`, { start: sec(0), end: sec(9), step: 15 }), { resultType: 'matrix', result: [] })
  assert.deepEqual((await prom.query(read, `absent(qry_nothing{${R}})`)).result.map((s) => [s.metric, s.value[1]]), [[{ run: runId }, '1']])
})

test('QRY-08 times are Unix seconds, with a fraction, or RFC 3339 with any offset; steps are seconds or durations; POST answers as GET', async () => {
  const q = `qry_temp{${R},room="hall"}`
  const want = [[{ __name__: 'qry_temp', room: 'hall' }, '27']]
  const plusTwo = new Date(at(7) + 7_200_000).toISOString().replace('Z', '+02:00')
  for (const time of [sec(7), `${sec(7)}.900`, new Date(at(7)).toISOString(), plusTwo]) assert.deepEqual(vector(await prom.query(read, q, { time })), want, String(time))
  const seconds = await prom.range(read, q, { start: sec(0), end: sec(12), step: 90 })
  assert.deepEqual(await prom.range(read, q, { start: new Date(at(0)).toISOString(), end: sec(12), step: '1m30s' }), seconds)
  const form = (o) => ({ key: read, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: String(new URLSearchParams(o)) })
  assert.deepEqual(ok(await http('POST', '/api/v1/query_range', form({ query: q, start: sec(0), end: sec(12), step: 90 })), 200).json.data, seconds)
  assert.deepEqual(vector(ok(await http('POST', '/api/v1/query', form({ query: q, time: sec(7) })), 200).json.data), want)
})

// ───────────────────────── Prometheus: labels, limits, errors ─────────────────────────

test('QRY-09 labels, values and series keep to the matchers and the time range, and say so when a limit cut them', async () => {
  const range = { start: sec(0), end: sec(159) }
  assert.deepEqual(await prom.get(read, 'labels', { 'match[]': `qry_requests_total{${R}}`, ...range }), ['__name__', 'code', 'instance', 'route', 'run'])
  assert.deepEqual(await prom.get(read, 'label/route/values', { 'match[]': `qry_requests_total{${R},code="500"}`, ...range }), ['/cart'])
  assert.deepEqual(await prom.get(read, 'label/__name__/values', { 'match[]': `{${R},instance="b"}`, ...range }), ['qry_build_info', 'qry_requests_total', 'qry_up'])
  assert.deepEqual((await prom.get(read, 'series', { 'match[]': [`qry_up{${R}}`, `qry_temp{${R},room="lab"}`], ...range })).map(({ run, ...m }) => JSON.stringify(m)).sort(), ['{"__name__":"qry_temp","room":"lab"}', '{"__name__":"qry_up","instance":"a"}', '{"__name__":"qry_up","instance":"b"}'])
  const cut = ok(await http('GET', '/api/v1/label/i/values', { key: read, query: { 'match[]': `qry_wide{${R}}`, limit: 7, ...range } }), 200).json
  assert.equal(cut.data.length, 7)
  assert.deepEqual(cut.warnings, ['results truncated due to limit']) // Prometheus' words
  const posted = ok(await http('POST', '/api/v1/series', { key: read, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: String(new URLSearchParams({ 'match[]': `qry_up{${R}}`, ...range })) }), 200).json
  assert.equal(posted.data.length, 2)
  assert.match(await promError('/api/v1/series', range, 400, 'bad_data'), /match\[\]/)
})

test('QRY-10 a request that is wrong is refused with 400 bad_data and what is wrong with it', async () => {
  const q = { query: `qry_up{${R}}`, start: sec(0), end: sec(9), step: 15 }
  assert.match(await promError('/api/v1/query', { query: `sum(qry_up{${R}}` }, 400, 'bad_data'), /unclosed left parenthesis/)
  assert.match(await promError('/api/v1/query', { query: `rate(qry_up{${R}})` }, 400, 'bad_data'), /rate/)
  assert.match(await promError('/api/v1/query', { query: `nosuch(qry_up)` }, 400, 'bad_data'), /unknown function.*nosuch/)
  assert.match(await promError('/api/v1/query', { query: 'up', time: 'yesterday' }, 400, 'bad_data'), /yesterday/)
  assert.match(await promError('/api/v1/query_range', { ...q, step: 0 }, 400, 'bad_data'), /step/)
  assert.match(await promError('/api/v1/query_range', { ...q, end: sec(0) - 1 }, 400, 'bad_data'), /end timestamp must not be before start/)
  assert.match(await promError('/api/v1/query_range', { ...q, start: sec(0) - 11_001, step: 1 }, 400, 'bad_data'), /11000 points/)
})

test('QRY-11 a typing error in PromQL is answered with where it is, as Prometheus, and as LogQL and TraceQL here', async () => {
  // Prometheus 3.17.0: `1:8: parse error: unexpected identifier "job" in grouping opts, expected "("`
  const message = await promError('/api/v1/query', { query: 'sum by job (up)' }, 400, 'bad_data')
  assert.match(message, /\b1:8\b|col 8/)
  assert.match(message, /job/)
})

test('QRY-12 PromQL that viz does not implement is 422 unsupported and named, never a different answer', async () => {
  for (const [query, name] of [[`limitk(1, qry_up{${R}})`, /limitk/], [`info(qry_up{${R}})`, /info/]]) assert.match(await promError('/api/v1/query', { query, time: sec(9) }, 422, 'unsupported'), name)
})

test('QRY-13 a query over a limit is refused whole with the limit named, and the plan says so without reading anything', async () => {
  // 120 series at 10,001 points is over a million step points.
  const q = { query: `qry_wide{${R}}`, start: sec(150) - 500, end: sec(150) + 500, step: 0.1 }
  assert.match(await promError('/api/v1/query_range', q, 422, 'execution'), /max_step_points.*1000000/)
  const plan = await http('GET', '/api/v1/plan', { key: read, query: { query: `sum(rate(qry_requests_total{${R}}[5m]))`, start: sec(20), end: sec(159), step: 15 } })
  ok(plan, 200)
  assert.equal(plan.headers.get('x-viz-samples-loaded'), '0', 'the plan reads no data')
  assert.equal(plan.json.data.refusal, null)
  for (const k of ['execution', 'filesToRead', 'bytesToRead', 'seriesEstimate', 'scanSamples']) assert.ok(k in plan.json.data, k)
})

test('QRY-17 a query is stopped after the time its "timeout" allows, and says so', async () => {
  const q = { query: `sum(rate(qry_requests_total{${R}}[5m]))`, start: sec(0), end: sec(159), step: 15 }
  assert.match(await promError('/api/v1/query_range', { ...q, timeout: '1ms' }, 503, 'timeout'), /timed out/)
  assert.match(await promError('/api/v1/query_range', { ...q, timeout: 'soon' }, 400, 'bad_data'), /timeout.*soon/)
  assert.equal((await prom.range(read, q.query, { ...q, timeout: 20 })).result.length, 1)
})

test('QRY-14 the endpoints the documentation names answer, and every answer says what it read', async () => {
  assert.deepEqual(await prom.get(read, 'metadata'), {})
  assert.match((await prom.get(read, 'status/buildinfo')).version, /viz/)
  const res = ok(await http('GET', '/api/v1/query', { key: read, query: { query: `count(qry_up{${R}})`, time: sec(80) } }), 200)
  assert.equal(res.headers.get('x-viz-series-loaded'), '2')
  for (const h of ['x-viz-files-read', 'x-viz-bytes-read', 'x-viz-samples-loaded', 'x-viz-engine-ms', 'x-viz-execution']) assert.ok(res.headers.has(h), h)
  const tsdb = await prom.get(read, 'status/tsdb', { start: sec(0), end: sec(159), limit: 3 })
  assert.ok(tsdb.headStats.numSeries >= 137, `${tsdb.headStats.numSeries} series`)
  assert.ok(tsdb.seriesCountByMetricName.length <= 3)
  assert.ok(Array.isArray((await prom.get(read, 'status/cardinality', { range: '2h', limit: 3 })).createdByMetric))
})

test('QRY-15 each API refuses a key without the read scope, and a request without a key, in the shape its clients expect', async () => {
  for (const [path, json] of [['/api/v1/query?query=up', true], ['/loki/api/v1/labels', false], ['/api/search', false], ['/api/echo', false]]) {
    for (const [key, status] of [[write, 403], [undefined, 401]]) {
      const res = await http('GET', path, { key })
      assert.equal(res.status, status, `${path}: ${res.status}`)
      if (json) assert.equal(res.json.status, 'error')
    }
  }
})

// ───────────────────────── Loki ─────────────────────────

const L = `app="qry-shop",${R}`
const window = { start: lineNs(0), end: `${BigInt(lineNs(LINES)) + 1n}` }
/** Every line of a log answer as `[ns, line, labels]`, newest first. */
const lines = (d) => d.result.flatMap((s) => s.values.map(([t, l]) => [t, l, s.stream])).sort((x, y) => (BigInt(x[0]) < BigInt(y[0]) ? 1 : -1))
const numbers = async (query, more = {}) => lines(await loki.range(read, query, { ...window, limit: 1000, ...more })).map(([t]) => Number(BigInt(t) % 1_000_000n))
const K = Array.from({ length: LINES }, (_, k) => k)
const newest = (f) => K.filter(f).reverse()

test('QRY-20 log lines come back exactly, to the nanosecond, newest first or oldest first, as many as asked for', async () => {
  const all = lines(await loki.range(read, `{${L}}`, { ...window, limit: 1000 }))
  assert.deepEqual(all.map(([t, l]) => [t, l]), newest(() => true).map((k) => [lineNs(k), JSON.stringify(line(k))]))
  assert.deepEqual(await numbers(`{${L}}`, { limit: 3 }), [239, 238, 237])
  assert.deepEqual((await numbers(`{${L}}`, { limit: 3, direction: 'forward' })).reverse(), [0, 1, 2])
  // Within a stream the order sent is the order asked for.
  const sent = async (direction) => (await loki.range(read, `{${L}} |= "info"`, { ...window, limit: 5, direction })).result.map((s) => s.values.map(([t]) => t))
  assert.deepEqual(await sent('backward'), [[239, 238, 237, 236, 235].map(lineNs)])
  assert.deepEqual(await sent('forward'), [[2, 3, 4, 5, 6].map(lineNs)])
  assert.equal((await numbers(`{${L}}`, { limit: undefined })).length, 100, 'the default limit')
})

test('QRY-21 line filters, parsers and label filters keep the right lines', async () => {
  assert.deepEqual(await numbers(`{${L}} |= "error"`), newest((k) => k % 10 === 0))
  assert.deepEqual(await numbers(`{${L}} != "info" !~ "err.r"`), newest((k) => k % 10 === 1))
  assert.deepEqual(await numbers(`{${L}} | json | status >= 500 and path="/cart" | ms < 30`), newest((k) => k % 10 === 0 && k % 100 < 30))
  assert.deepEqual(await numbers(`{${L}} | json | level =~ "warn|error" | method="POST"`), newest((k) => k % 10 < 2 && k % 3 === 0))
  const stock = async (q) => lines(await loki.range(read, `{app="qry-stock",${R}} | logfmt | ${q}`, { ...window, limit: 100 })).map(([, l]) => Number(/row (\d+)/.exec(l)[1]))
  assert.deepEqual(await stock('took > 130ms'), Array.from({ length: STOCK - 31 }, (_, i) => STOCK - 1 - i))
  assert.deepEqual(await stock('size <= 2048B'), [2, 1, 0], 'KiB is 1024 bytes')
  assert.deepEqual(lines(await loki.range(read, `{app="qry-stock",${R}} | logfmt | size = 7KiB | line_format "{{.msg}} in {{.took}}"`, { ...window })).map(([, l]) => l), ['row 7 read in 107ms'])
})

test('QRY-22 a line that does not parse is kept and marked, __error__ filters it, and dropping the marks lets it be counted', async () => {
  const raw = async (q) => lines(await loki.range(read, `{app="qry-raw",${R}} ${q}`, { ...window }))
  const marks = (await raw('| json')).map(([, , m]) => m.__error__)
  assert.deepEqual(marks, ['JSONParserErr', 'JSONParserErr', undefined])
  assert.deepEqual((await raw('| json | __error__=""')).map(([, , m]) => m.n), ['1'])
  const count = async (stages) => (await loki.get(read, 'query', { query: `sum(count_over_time({app="qry-raw",${R}} | json ${stages} [5m]))`, time: T0 / 1000 + 60 })).result.map((s) => s.value[1])
  assert.deepEqual([await count('| __error__=""'), await count('| __error__!="" | drop __error__, __error_details__')], [['1'], ['2']])
})

test('QRY-23 structured metadata is beside the line: filterable, returned, and the way from a log line to its trace', async () => {
  const found = lines(await loki.range(read, `{${L}} | trace_id="${traceId(3)}"`, { ...window, limit: 100 }))
  assert.deepEqual(found.map(([t]) => Number(BigInt(t) % 1_000_000n)), newest((k) => k % 10 === 0 && (k / 10) % 8 === 3))
  assert.equal(found[0][2].trace_id, traceId(3))
  const trace = ok(await tempo.trace(read, found[0][2].trace_id), 200).json
  assert.equal(trace.batches.flatMap((b) => b.scopeSpans.flatMap((s) => s.spans)).length, 5)
})

test('QRY-24 metric queries over logs count, rate and measure exactly', async () => {
  const time = `${BigInt(lineNs(119)) + 1n}` // lines 90 to 119 lie in the five minutes before
  const v = async (query) => (await loki.get(read, 'query', { query, time })).result.map((s) => [s.metric, s.value[1]]).sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1))
  assert.deepEqual(await v(`sum by (level) (count_over_time({${L}} | json [5m]))`), [[{ level: 'error' }, '3'], [{ level: 'info' }, '24'], [{ level: 'warn' }, '3']])
  assert.deepEqual(await v(`sum(rate({${L}} |= "error" [5m]))`), [[{}, '0.01']])
  assert.deepEqual(await v(`max_over_time({${L}} | json | unwrap ms [5m]) by (method)`), [[{ method: 'GET' }, '98'], [{ method: 'POST' }, '99']])
  assert.deepEqual(await v(`sum(bytes_over_time({${L}} [5m]))`), [[{}, String(K.slice(90, 120).reduce((s, k) => s + JSON.stringify(line(k)).length, 0))]])
  const range = await loki.range(read, `sum(count_over_time({${L}} [1m]))`, { start: T0 / 1000 + 600, end: T0 / 1000 + 900, step: 60 })
  assert.deepEqual(range.result[0].values.map(([t, x]) => [t - T0 / 1000, x]), [600, 660, 720, 780, 840, 900].map((s) => [s, '6']))
})

test('QRY-25 log labels, values and series keep to the query and the time range, by GET and by POST', async () => {
  assert.deepEqual(await loki.get(read, 'labels', { ...window, query: `{${L}}` }), ['app', 'env', 'run'])
  assert.deepEqual(await loki.get(read, 'label/app/values', { ...window, query: `{env="test",${R}}` }), ['qry-raw', 'qry-stock'])
  assert.deepEqual((await loki.get(read, 'series', { ...window, 'match[]': [`{${L}}`, `{app="qry-raw",${R}}`] })).map((s) => s.app).sort(), ['qry-raw', 'qry-shop'])
  const posted = ok(await http('POST', '/loki/api/v1/labels', { key: read, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: String(new URLSearchParams({ ...window, query: `{${L}}` })) }), 200).json
  assert.deepEqual(posted.data, ['app', 'env', 'run'])
})

test('QRY-26 Loki times are nanoseconds, seconds, fractions of a second or RFC 3339, or "since"', async () => {
  const q = `sum(count_over_time({${L}} [1m]))`
  const s = T0 / 1000 + 600, want = (await loki.range(read, q, { step: 60, start: `${s}000000000`, end: `${s + 60}000000000` })).result
  assert.equal(want[0].values.length, 2)
  for (const f of [(x) => x, (x) => `${x}.0`, (x) => new Date(x * 1000).toISOString()]) assert.deepEqual((await loki.range(read, q, { step: 60, start: f(s), end: f(s + 60) })).result, want)
  assert.equal(lines(await loki.range(read, `{${L}}`, { since: '1h', limit: 1000 })).length, LINES)
})

test('QRY-27 what Loki refuses is refused in its words, as plain text', async () => {
  const no = async (path, query, status, words) => {
    const res = await http('GET', `/loki/api/v1/${path}`, { key: read, query })
    assert.equal(res.status, status, `${JSON.stringify(query)}: ${res.status} ${res.text.slice(0, 200)}`)
    assert.match(res.headers.get('content-type'), /^text\/plain/)
    assert.match(res.text, words)
  }
  await no('query', { query: `{${L}}` }, 400, /log queries are not supported as an instant query type/)
  await no('query_range', { query: `{app=qry}` }, 400, /line 1, col 6.*IDENTIFIER/)
  await no('query_range', { query: `{app=~".*"}` }, 400, /at least one regexp or equality matcher/)
  await no('query_range', { query: `sum by (n) (count_over_time({app="qry-raw",${R}} | json [5m]))`, start: ns(T0), end: ns(T0 + 60_000), step: 60 }, 422, /JSONParserErr/)
  await no('query_range', { query: `{${L}}`, limit: 'many' }, 400, /limit/)
})

test('QRY-28 the last lines, and the count, of an hour of a service that logs ten lines a second', { todo: 'QRY-F2: any log query over more than 30,000 lines in its window is refused, whatever its limit' }, async () => {
  await writeBusyLogs(write)
  const q = `{app="qry-busy",${R}}`
  assert.deepEqual(lines(await loki.range(read, q, { start: BUSY.start, end: BUSY.end, limit: 2 })).map(([, l]) => l), ['level=info n=35999', 'level=info n=35998'])
  assert.deepEqual((await loki.get(read, 'query', { query: `sum(count_over_time(${q}[1h]))`, time: BUSY.end })).result.map((s) => s.value[1]), ['35999'], 'the line at the very start is outside (start, end]')
})

/**
 * The panel every log dashboard has, for forty minutes of a service that logs one line a second, each
 * with its trace id beside it. Grafana asks for a point every 5 s; the windows (t - 5 s, t] hold every line once.
 */
const panel = async (query) => (await loki.range(read, query, { start: T0 / 1000, end: T0 / 1000 + 2400, step: 5 })).result.map((s) => [Object.values(s.metric)[0], s.values.reduce((n, [, v]) => n + Number(v), 0)]).sort()
const SECOND = `{app="qry-second",${R}}`, LEVELS = [['error', 240], ['info', 1920], ['warn', 240]]

test('QRY-29 lines by app and lines by level, over 40 minutes of a service that logs one line a second', { todo: 'QRY-F3: a line with a trace id, or parsed, is a series of its own until the sum, and about 670,000 lines × steps are refused' }, async () => {
  assert.deepEqual(await panel(`sum by (app) (count_over_time(${SECOND} [5s]))`), [['qry-second', 2400]])
  assert.deepEqual(await panel(`sum by (level) (count_over_time(${SECOND} | json [5s]))`), LEVELS)
})

test('QRY-46 the same two panels are answered when the query names the label it needs with "keep"', async () => {
  assert.deepEqual(await panel(`sum by (app) (count_over_time(${SECOND} | keep app [5s]))`), [['qry-second', 2400]])
  assert.deepEqual(await panel(`sum by (level) (count_over_time(${SECOND} | json | keep level [5s]))`), LEVELS)
})

test('QRY-47 the lines that did not parse can be counted by their error, as in Loki', { todo: 'QRY-F11: 422 "pipeline error", although the query asks for these lines; counted once their marks are dropped (QRY-22)' }, async () => {
  const { result } = await loki.get(read, 'query', { query: `sum by (__error__) (count_over_time({app="qry-raw",${R}} | json | __error__!="" [5m]))`, time: T0 / 1000 + 60 })
  assert.deepEqual(result.map((s) => [s.metric, s.value[1]]), [[{ __error__: 'JSONParserErr' }, '2']])
})

test('QRY-48 a bad regular expression in a line filter is 400 with its place, as it is everywhere else in a query', { todo: 'QRY-F11: 422 without the place' }, async () => {
  const no = async (query) => { const res = await http('GET', '/loki/api/v1/query_range', { key: read, query: { ...window, query } }); return [res.status, /line 1, col \d+/.test(res.text)] }
  assert.deepEqual(await no(`{app=~"("}`), [400, true])
  assert.deepEqual(await no(`{${L}} | json | level =~ "("`), [400, true])
  assert.deepEqual(await no(`{${L}} |~ "("`), [400, true])
})

// ───────────────────────── Tempo ─────────────────────────

const traceWindow = { start: T0 / 1000, end: T0 / 1000 + 1200 }
const short = (id) => id.replace(/^0+/, '')
/** The numbers of the traces a search finds, newest first as `contracts/engine.ts` says. */
const found = async (q, more = {}) => (await tempo.search(read, { q, ...traceWindow, limit: 100, ...more })).traces.map((t) => Array.from({ length: TRACES }, (_, i) => short(traceId(i))).indexOf(short(t.traceID)))
const base64 = (hex) => Buffer.from(hex, 'hex').toString('base64')

test('QRY-30 a trace is returned whole by its id: spans, parents, attributes, events, links and status', async () => {
  const res = ok(await tempo.trace(read, traceId(7)), 200).json
  const spans = res.batches.flatMap((b) => b.scopeSpans.flatMap((s) => s.spans.map((x) => ({ ...x, service: b.resource.attributes.find((a) => a.key === 'service.name').value.stringValue }))))
  assert.deepEqual(spans.map((s) => s.spanId).sort(), [0, 1, 2, 3, 4].map((j) => base64(spanId(7, j))).sort())
  const [root, reserve] = ['GET /cart', 'reserve'].map((n) => spans.find((s) => s.name === n))
  assert.deepEqual([root.service, root.kind, root.startTimeUnixNano, root.endTimeUnixNano, root.parentSpanId], [WEB, 'SPAN_KIND_SERVER', ns(traceAt(7)), ns(traceAt(7) + traceMs(7)), undefined])
  assert.deepEqual([root.links[0].traceId, root.links[0].spanId], [base64(traceId(6)), base64(spanId(6, 0))])
  assert.equal(reserve.parentSpanId, base64(spanId(7, 1)))
  assert.deepEqual(reserve.attributes.map((a) => [a.key, a.value]).sort(), [['gift', { boolValue: false }], ['items', { intValue: '7' }], ['price', { doubleValue: 7.5 }]])
  assert.deepEqual([reserve.status.code, reserve.status.message], ['STATUS_CODE_ERROR', 'out of stock'])
  assert.deepEqual(reserve.events[0].attributes.map((a) => [a.key, a.value.stringValue]).sort(), [['exception.message', 'item 7'], ['exception.type', 'OutOfStock']])
  // v2 wraps the same trace; protobuf is what Grafana asks for.
  assert.ok(ok(await http('GET', `/api/v2/traces/${traceId(7)}`, { key: read }), 200).json.trace)
  const pb = ok(await http('GET', `/api/v2/traces/${traceId(7)}`, { key: read, headers: { Accept: 'application/protobuf' } }), 200)
  assert.equal(pb.headers.get('content-type'), 'application/protobuf')
  assert.ok(Buffer.from(pb.bytes).includes(Buffer.from(spanId(7, 4), 'hex')))
  assert.equal((await tempo.trace(read, hexId(16))).status, 404)
  assert.equal((await tempo.trace(read, 'not-an-id')).status, 400)
})

test('QRY-31 TraceQL finds traces by service, attribute of any type, status, duration, event and link', async () => {
  const shop = `resource.service.name = "${SHOP}"`, web = `resource.service.name = "${WEB}"`
  assert.deepEqual(await found(`{ ${web} }`), [7, 6, 5, 4, 3, 2, 1, 0])
  assert.deepEqual(await found(`{ ${shop} && span.items >= 4 }`), [7, 6, 5, 4])
  assert.deepEqual(await found(`{ ${shop} && span.price > 5.6 }`), [7, 6])
  assert.deepEqual(await found(`{ ${shop} && span.gift = true && span.items != 0 }`), [6, 4, 2])
  assert.deepEqual(await found(`{ ${shop} && status = error }`), [7, 3])
  assert.deepEqual(await found(`{ ${web} && kind = server && duration >= 700ms }`), [7, 6, 5])
  assert.deepEqual(await found(`{ ${shop} && event.exception.type = "OutOfStock" }`), [7, 3])
  assert.deepEqual(await found(`{ ${web} && link:traceID = "${traceId(2)}" }`), [3])
  assert.deepEqual(await found(`{ ${web} && span.http.response.status_code = 500 }`), [7, 3])
  assert.deepEqual(await found(`{ ${web} && name =~ "nothing.*" }`), [])
})

test('QRY-32 structural operators and aggregates look at the whole trace', async () => {
  assert.deepEqual(await found(`{ resource.service.name = "${WEB}" } >> { resource.service.name = "${SHOP}" && status = error }`), [7, 3])
  assert.deepEqual(await found(`{ name = "reserve" && resource.service.name = "${SHOP}" && span.items < 2 } > { span.db.system.name = "postgresql" }`), [1, 0])
  assert.deepEqual(await found(`{ resource.service.name = "${SHOP}" && span.db.system.name = "postgresql" } | count() = 2`), [7, 6, 5, 4, 3, 2, 1, 0])
  assert.deepEqual(await found(`{ resource.service.name = "${SHOP}" && span.db.system.name = "postgresql" } | count() > 2`), [])
  assert.deepEqual(await found(`{ resource.service.name = "${WEB}" } | max(duration) > 750ms`), [7, 6])
})

test('QRY-33 a search result names the trace: root, start, duration, the spans that matched and what was selected', async () => {
  const q = `{ resource.service.name = "${SHOP}" && status = error } | select(span.items)`
  const [t] = (await tempo.search(read, { q, ...traceWindow, limit: 1 })).traces
  assert.deepEqual([short(t.traceID), t.rootServiceName, t.rootTraceName, t.startTimeUnixNano, t.durationMs], [short(traceId(7)), WEB, 'GET /cart', ns(traceAt(7)), traceMs(7)])
  assert.equal(t.spanSets[0].matched, 1)
  assert.equal(t.spanSets[0].spans[0].spanID, spanId(7, 2))
  assert.deepEqual(t.spanSets[0].spans[0].attributes.find((a) => a.key === 'items')?.value, { intValue: '7' })
  assert.equal((await found(`{ resource.service.name = "${WEB}" }`, { limit: 3 })).length, 3)
  const two = (await tempo.search(read, { q: `{ resource.service.name = "${SHOP}" }`, ...traceWindow, limit: 1, spss: 2 })).traces[0].spanSets[0]
  assert.deepEqual([two.matched, two.spans.length], [3, 2], 'spss cuts the spans shown, not the count')
})

test('QRY-34 TraceQL metrics count every span once, by any attribute', async () => {
  const range = async (q) => ok(await http('GET', '/api/metrics/query_range', { key: read, query: { q, ...traceWindow, step: '60s' } }), 200).json.series
  const sum = (s) => s.samples.reduce((x, p) => x + (p.value ?? 0), 0)
  const by = await range(`{ resource.service.name = "${WEB}" && kind = server } | count_over_time() by (span.http.response.status_code)`)
  assert.deepEqual(by.map((s) => [s.labels[0].value.intValue, sum(s)]).sort(), [['200', 6], ['500', 2]])
  const [rate] = await range(`{ resource.service.name = "${SHOP}" } | rate()`)
  assert.ok(Math.abs(sum(rate) * 60 - 3 * TRACES) < 1e-9, `${sum(rate) * 60} spans`)
  const [slowest] = await range(`{ resource.service.name = "${WEB}" } | max_over_time(duration)`)
  assert.ok(Math.abs(Math.max(...slowest.samples.map((p) => p.value)) - traceMs(7) / 1000) < 1e-9)
})

test('QRY-35 an instant TraceQL metrics query answers one value per series, as Tempo and Grafana read it', async () => {
  // Tempo 3.1.2: {"series":[{"labels":[…],"value":3}]}
  const { series } = ok(await http('GET', '/api/metrics/query', { key: read, query: { q: `{ resource.service.name = "${SHOP}" } | count_over_time()`, ...traceWindow } }), 200).json
  assert.equal(series.length, 1)
  assert.equal(series[0].value, 3 * TRACES)
})

test('QRY-45 a span has a service: "resource.service.name != nil" is true, not an error', async () => {
  // Tempo refuses `= nil` here and answers `!= nil`; its documentation offers `!= nil` for any attribute.
  assert.deepEqual(await found(`{ resource.service.name != nil && resource.service.name = "${WEB}" }`), [7, 6, 5, 4, 3, 2, 1, 0])
})

test('QRY-36 tag names and values say what can be asked for, filtered by a query', async () => {
  const get = async (path, query = {}) => ok(await http('GET', path, { key: read, query: { ...traceWindow, ...query } }), 200).json
  const span = (await get('/api/v2/search/tags', { scope: 'span' })).scopes.find((s) => s.name === 'span').tags
  for (const t of ['http.route', 'items', 'price', 'gift', 'db.system.name']) assert.ok(span.includes(t), t)
  assert.ok((await get('/api/search/tags')).tagNames.includes('service.name'))
  assert.ok((await get('/api/search/tag/service.name/values')).tagValues.includes(WEB))
  const values = async (tag, q) => (await get(`/api/v2/search/tag/${tag}/values`, { q })).tagValues.map((v) => `${v.type} ${v.value}`).sort()
  assert.deepEqual(await values('span.items', `{ resource.service.name = "${SHOP}" && span.price > 5 }`), ['int 5', 'int 6', 'int 7'])
  assert.deepEqual(await values('name', `{ resource.service.name = "${WEB}" }`), ['string GET /cart', 'string call shop'])
  assert.deepEqual(await values('resource.service.name', `{ name = "reserve" && resource.service.name =~ ".*${runId}" }`), [`string ${SHOP}`])
})

test('QRY-37 every tag viz lists can be asked for its values', { todo: 'QRY-F9: twelve of the twenty intrinsic tags listed are refused, among them rootName and duration, and numbers are missing from v1' }, async () => {
  const listed = ok(await http('GET', '/api/v2/search/tags', { key: read, query: { ...traceWindow, scope: 'intrinsic' } }), 200).json.scopes[0].tags
  const refused = []
  for (const tag of listed) { const res = await http('GET', `/api/v2/search/tag/${tag}/values`, { key: read, query: traceWindow }); if (res.status !== 200) refused.push(tag) }
  assert.deepEqual(refused, [])
  assert.deepEqual(ok(await http('GET', '/api/search/tag/items/values', { key: read, query: traceWindow }), 200).json.tagValues.sort(), ['0', '1', '2', '3', '4', '5', '6', '7'])
})

test('QRY-38 the errors of an hour of a service that takes two requests a second', { todo: 'QRY-F2: any trace search or metrics query whose window holds more than 18,000 spans is refused' }, async () => {
  await writeBusyTraces(write)
  const { traces } = await tempo.search(read, { q: `{ resource.service.name = "busy-${runId}" && status = error }`, start: BUSY.start, end: BUSY.end, limit: 100 })
  assert.equal(traces.length, 10)
})

test('QRY-39 a TraceQL query that is wrong is 400 with the place, and what Tempo has and viz has not is 422', async () => {
  const no = async (q, status, words) => {
    const res = await http('GET', '/api/search', { key: read, query: { q, ...traceWindow } })
    assert.equal(res.status, status, `${q}: ${res.status} ${res.text}`)
    assert.match(res.headers.get('content-type'), /^text\/plain/)
    assert.match(res.text, words)
  }
  await no('{ status = }', 400, /line 1, col 12/)
  await no('{ foo }', 400, /unknown identifier "foo"/)
  await no('{ } | count()', 400, /comparison/)
  const tags = await http('GET', '/api/search', { key: read, query: { tags: 'service.name=web', ...traceWindow } })
  assert.equal(tags.status, 422)
  assert.match(tags.text, /TraceQL/)
})

// ───────────────────────── Grafana, freshness, the published interface ─────────────────────────

test('QRY-40 the requests of Grafana\'s "Save & test" succeed, with the key as a bearer token and as a Basic password', async () => {
  const basic = { Authorization: `Basic ${Buffer.from(`viz:${read}`).toString('base64')}` }
  for (const auth of [{ Authorization: `Bearer ${read}` }, basic]) {
    const q = ok(await http('POST', '/api/v1/query', { headers: { ...auth, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'query=1%2B1&time=4' }), 200).json // Prometheus source
    assert.deepEqual(q.data, { resultType: 'scalar', result: [4, '2'] })
    const l = ok(await http('GET', '/loki/api/v1/query', { headers: auth, query: { query: 'vector(1)+vector(1)', time: 4_000_000_000, limit: 1000, direction: 'backward' } }), 200).json // Loki source
    assert.deepEqual(l.data.result.map((s) => s.value), [[4_000_000_000, '2']]) // ten digits are seconds, as Loki reads them
    assert.equal(ok(await http('GET', '/api/echo', { headers: auth }), 200).text, 'echo') // Tempo source
  }
})

test('QRY-41 what a write acknowledged is in the first answer after it: a sample, a line, a trace', async () => {
  const late = []
  for (let i = 0; i < 5; i++) {
    const t = Date.now(), id = hexId(16)
    ok(await remoteWrite(write, [{ labels: { __name__: 'qry_fresh', run: runId }, samples: [[t, i]] }]), 204)
    if ((await prom.query(read, `qry_fresh{${R}}`)).result[0]?.value[1] !== String(i)) late.push(`sample ${i}`)
    ok(await lokiPush(write, [{ stream: { app: 'qry-fresh', run: runId }, values: [[ns(t), `line ${i}`]] }]), 204)
    if (lines(await loki.range(read, `{app="qry-fresh",${R}}`, { since: '5m', limit: 1 }))[0]?.[1] !== `line ${i}`) late.push(`line ${i}`)
    ok(await otlp(write, 'traces', { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: `fresh-${runId}` } }] }, scopeSpans: [{ spans: [{ traceId: id, spanId: id.slice(16), name: 'one', kind: 2, startTimeUnixNano: ns(t), endTimeUnixNano: ns(t + 1) }] }] }] }), 200)
    if ((await tempo.trace(read, id)).status !== 200) late.push(`trace ${i}`)
  }
  assert.deepEqual(late, [])
})

test('QRY-42 rules and alerts are served in Prometheus\' shape to a key that may read monitors', async () => {
  const { key } = await mint(['monitors:read'])
  const rules = ok(await http('GET', '/api/v1/rules', { key }), 200).json
  assert.ok(Array.isArray(rules.data.groups))
  assert.ok(Array.isArray(ok(await http('GET', '/api/v1/alerts', { key }), 200).json.data.alerts))
  assert.equal((await http('GET', '/api/v1/rules', { key: read })).json.errorType, 'forbidden')
})

test('QRY-43 /openapi.json describes every query path as it answers: each form of an answer, its parameters, and the refusals', async () => {
  const requests = `qry_requests_total{${R}}`
  const steps = { start: sec(60), end: sec(80), step: 60 }
  const hour = { start: sec(0), end: sec(150), limit: 5 }
  const spans = `{ resource.service.name = "${WEB}" }`
  const asked = [
    ['/api/v1/query', { query: requests, time: sec(80), limit: 2, timeout: '5s' }],
    ['/api/v1/query', { query: `${requests}[1m]`, time: sec(80) }],
    ['/api/v1/query', { query: '1' }],
    ['/api/v1/query', { query: '"text"' }],
    ['/api/v1/query', { query: 'sum(' }, 400],
    ['/api/v1/query', { query: 'info(up)' }, 422],
    ['/api/v1/query_range', { query: `rate(${requests}[5m])`, ...steps, limit: 5 }],
    ['/api/v1/query_range', { query: '1', start: sec(60), end: sec(80) }, 400], // no step
    ['/api/v1/labels', { 'match[]': requests, ...hour }],
    ['/api/v1/label/route/values', { 'match[]': requests, ...hour }],
    ['/api/v1/series', { 'match[]': requests, ...hour }],
    ['/api/v1/metadata'],
    ['/api/v1/status/buildinfo'],
    ['/api/v1/status/tsdb', hour],
    ['/api/v1/status/cardinality', { end: sec(150), range: '1h', lookback: '1h', limit: 5 }],
    ['/api/v1/plan', { query: requests, ...steps }],
    ['/loki/api/v1/query_range', { query: `{${L}}`, ...window, limit: 5, direction: 'forward' }],
    ['/loki/api/v1/query_range', { query: `{${L}} | json`, since: '1h', end: window.end, limit: 5 }],
    ['/loki/api/v1/query_range', { query: `sum by (level) (count_over_time({${L}} | json [1m]))`, ...window, step: '1m' }],
    ['/loki/api/v1/query', { query: `sum(count_over_time({${L}}[10m]))`, time: window.end }],
    ['/loki/api/v1/query', { query: `{${L}` }, 400],
    ['/loki/api/v1/labels', window],
    ['/loki/api/v1/label/app/values', window],
    ['/loki/api/v1/series', { 'match[]': `{${L}}`, ...window }],
    ['/api/search', { q: spans, ...traceWindow, limit: 2, spss: 1 }],
    ['/api/search', { q: `${spans} | select(span.http.route) | count() > 0`, ...traceWindow }],
    ['/api/search', { q: '{' }, 400],
    ['/api/search', { tags: 'service.name=web', ...traceWindow }, 422],
    [`/api/traces/${traceId(7)}`, traceWindow],
    [`/api/v2/traces/${traceId(7)}`],
    [`/api/traces/${hexId(16)}`, {}, 404],
    ['/api/search/tags', { ...traceWindow, scope: 'span' }],
    ['/api/v2/search/tags', traceWindow],
    ['/api/search/tag/name/values', traceWindow],
    ['/api/v2/search/tag/span.http.route/values', { q: spans, ...traceWindow }],
    ['/api/metrics/query_range', { q: `${spans} | rate() by (name)`, ...traceWindow, step: '1m' }],
    ['/api/metrics/query', { q: `${spans} | count_over_time()`, ...traceWindow }],
    ['/api/echo'],
  ]
  const apart = await Promise.all(asked.map(([path, query, want = 200]) => differences('GET', path, want, { key: read, query })))
  const one = ['/api/v1/query', '/loki/api/v1/labels', '/api/search']
  for (const path of one) apart.push(await differences('GET', path, 401, { key: UNKNOWN_KEY }), await differences('GET', path, 403, { key: write }))
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' }
  for (const [path, body] of [['/api/v1/query', 'query=1'], ['/loki/api/v1/labels', 'since=5m']]) apart.push(await differences('POST', path, 200, { key: read, headers, body }))
  assert.deepEqual(apart.flat(), [])
  // Nothing in the document that was not asked for here.
  const { paths } = await openapi()
  const mine = Object.keys(paths).filter((p) => /^\/(loki\/api\/v1\/(?!push)|api\/(search|traces|v2|metrics|echo)|api\/v1\/(query|label|series|metadata|status|plan))/.test(p))
  assert.ok(mine.length >= 25, `${mine.length} query paths`)
  const tried = asked.map(([path]) => path)
  assert.deepEqual(mine.filter((p) => !tried.some((t) => new RegExp(`^${p.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(t))), [])
})
