// Everything a sender can do: keys, the four protocols, what is stored exactly, what is refused and
// how that is said, the limits of one request, and retries. The promises are those of
// docs/pages/30-ingest.md, the ingest paths of openapi.json and edge/README.md.
// The tenant's own limits, key rotation and expiry take minutes: they are in ingest-tenant.e2e.mjs.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { connect } from 'node:tls'
import { gzipSync } from 'node:zlib'
import { after, before, describe, test } from 'node:test'
import { attrs, cleanup, eventually, hexId, http, lokiPush, mint, ns, ok, otlp, prom, redact, runId, target, tempo } from '../lib/viz.mjs'
import {
  linesOf, logsOf, lokiGzip, lokiProto, metadata, metricsOf, otlpBytes, otlpProto, partial, pb, rpcStatus, samplesOf, snappy, spansOf, timeSeries, tracesOf, write, writeBytes, writeRequestOf, written,
} from '../lib/ingest.mjs'

let key // write and read: what a sender's own key and a reader's would hold
before(async () => void (key = (await mint(['write', 'read'], { name: `e2e ingest ${runId}` })).key))
after(cleanup)

const MiB = 1 << 20
const MIN = 60_000
const HOUR = 60 * MIN
const JSON_TYPE = { 'Content-Type': 'application/json' }
const PROTO = { 'Content-Type': 'application/x-protobuf' }
const SNAPPY = { ...PROTO, 'Content-Encoding': 'snappy' }
const S = (s) => ({ stringValue: s })
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i))
/** Attributes `a0…` as an object. */
const nAttrs = (n) => Object.fromEntries(many(n, (i) => [`a${i}`, i]))
/** An array in an array in an array …, `depth` deep. */
const nested = (depth) => (depth === 0 ? { intValue: '1' } : { arrayValue: { values: [nested(depth - 1)] } })
/** The numbers of samples as numbers: `1e-7` and `0.0000001` are the same sample. */
const num = (s) => (s === '+Inf' ? Infinity : s === '-Inf' ? -Infinity : Number(s))
const oneGauge = (labels, value = 1, ms = Date.now() - 1_000) => ({ labels: { __name__: 'e2e_ingest', run: runId, ...labels }, samples: [[ms, value]] })
const span = (more = {}) => ({ traceId: hexId(16), spanId: hexId(8), name: 'op', kind: 1, startTimeUnixNano: ns(Date.now() - 1_000), endTimeUnixNano: ns(Date.now()), ...more })
const record = (more = {}) => ({ timeUnixNano: ns(Date.now() - 1_000), body: S('x'), ...more })
const PATHS = {
  '/api/v1/write': () => ({ body: snappy(pb.join(timeSeries(oneGauge({ c: 'auth' })))), headers: SNAPPY, accepted: 204 }),
  '/v1/metrics': () => ({ body: JSON.stringify(metricsOf(attrs({ 'service.name': 'auth', run: runId }), [{ name: 'e2e.auth', gauge: { dataPoints: [{ asDouble: 1, timeUnixNano: ns(Date.now()) }] } }])), headers: JSON_TYPE, accepted: 200 }),
  '/v1/traces': () => ({ body: JSON.stringify(tracesOf(attrs({ 'service.name': 'auth', run: runId }), [span()])), headers: JSON_TYPE, accepted: 200 }),
  '/v1/logs': () => ({ body: JSON.stringify(logsOf(attrs({ 'service.name': 'auth', run: runId }), [record()])), headers: JSON_TYPE, accepted: 200 }),
  '/loki/api/v1/push': () => ({ body: JSON.stringify({ streams: [{ stream: { run: runId, c: 'auth' }, values: [[ns(Date.now()), 'x']] }] }), headers: JSON_TYPE, accepted: 204 }),
}

describe('keys', () => {
  test('ING-01 a key with write is accepted on every path, as a bearer token and as the password of Basic auth with any user name', async () => {
    for (const [path, make] of Object.entries(PATHS)) {
      for (const auth of [`Bearer ${key}`, `Basic ${btoa(`anyone:${key}`)}`, `Basic ${btoa(`:${key}`)}`]) {
        const { body, headers, accepted } = make()
        ok(await http('POST', path, { body, headers: { ...headers, Authorization: auth } }), accepted)
      }
    }
  })

  test('ING-02 without a key 401 with a challenge, with a wrong one 401, with one that lacks write 403, and nothing is stored', async () => {
    const reader = await mint(['read'], { name: `e2e ingest reader ${runId}` })
    const wrong = `${key.slice(0, -1)}${key.endsWith('a') ? 'b' : 'a'}`
    const unknown = `viz_${'0'.repeat(16)}_${'0'.repeat(40)}`
    for (const [path, make] of Object.entries(PATHS)) {
      const { body, headers } = make()
      const send = (Authorization) => http('POST', path, { body, headers: { ...headers, ...(Authorization ? { Authorization } : {}) } })
      for (const auth of [undefined, 'Bearer ', 'Bearer nonsense', `Bearer ${unknown}`, `Bearer ${wrong}`, `Basic ${btoa(`${key}:`)}`]) {
        const res = ok(await send(auth), 401)
        assert.match(res.headers.get('www-authenticate') ?? '', /^Bearer/, `${path}: a 401 carries a challenge`)
        assert.ok(!res.text.includes('viz_'), 'an answer never repeats a key')
      }
      ok(await send(`Bearer ${reader.key}`), 403)
    }
    const c = `refused${runId}`
    ok(await write(reader.key, [oneGauge({ c })]), 403)
    assert.deepEqual(await samplesOf(key, `e2e_ingest{c="${c}"}`), [])
  })

  test('ING-03 the commands of the Getting started and Send data pages work as they are printed', async () => {
    // The JSON body and the path of the first curl command under a heading of the served page, with its $(date +%s) filled in.
    const command = async (page, title) => {
      const text = ok(await http('GET', `/docs/${page}.md`), 200).text
      const block = [...text.matchAll(/```sh[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]).find((b) => b.includes(title))
      assert.ok(block, `${page} has a command with ${title}`)
      const path = /curl -sS \S*?:\/\/[^/\s]+(\/\S+)/.exec(block)[1]
      const body = /-d '([\s\S]*)'\s*$/.exec(block)[1].replaceAll(`'"$(date +%s)"'`, String(Math.floor(Date.now() / 1000)))
      return { path, body }
    }
    const metric = await command('getting-started', '/v1/metrics')
    const sent = ok(await http('POST', metric.path, { key, body: metric.body, headers: JSON_TYPE }), 200)
    assert.deepEqual(sent.json, {}, 'an empty object answers success')
    const { value } = await eventually('the first metric', async () => (await prom.query(key, 'demo_temperature_celsius')).result[0], { within: 10_000, every: 250 })
    assert.deepEqual(value.metric, { __name__: 'demo_temperature_celsius', job: 'getting-started' })
    assert.equal(value.value[1], '21.5')
    const push = await command('ingest', '/loki/api/v1/push')
    ok(await http('POST', push.path, { key, body: push.body, headers: JSON_TYPE }), 204)
    const ts = /"(\d{19})"/.exec(push.body)[1]
    const lines = await linesOf(key, '{service_name="checkout",level="error"}', { start: ts, end: `${BigInt(ts) + 1n}` })
    assert.deepEqual(lines.map((l) => l.line), ['payment provider timed out after 2500 ms'])
  })

  test('ING-04 every path the Send data page lists takes what it says', { todo: 'ING-F2: the page lists /api/v1/push for metrics, and it answers 404' }, async () => {
    const page = ok(await http('GET', '/docs/ingest.md'), 200).text
    const listed = [...page.matchAll(/^\| `(\/[^`]+)` \| ([^|]+) \| `write` \|$/gm)].map((m) => m[1])
    assert.ok(listed.length >= 5, 'the table of paths')
    const answers = {}
    for (const path of listed) {
      const { body, headers } = (PATHS[path] ?? PATHS['/api/v1/write'])()
      answers[path] = (await http('POST', path, { key, body, headers })).status
    }
    assert.deepEqual(Object.entries(answers).filter(([, s]) => s !== 200 && s !== 204), [], 'paths that did not take a write')
  })
})

describe('Remote Write', () => {
  test('ING-10 values are stored bit for bit: NaN, both infinities, both zeroes, the smallest, the largest, and what does not fit a decimal', async () => {
    const values = { nan: NaN, inf: Infinity, ninf: -Infinity, zero: 0, nzero: -0, min: 5e-324, max: Number.MAX_VALUE, sum: 0.1 + 0.2, third: 1 / 3, big: 2 ** 53, e21: 1e21, e30: 1.2345678901234568e30, small: 1e-7, neg: -1.5e-10 }
    const t = Date.now() - 2_000
    ok(await write(key, Object.entries(values).map(([c, v]) => ({ labels: { __name__: 'e2e_value', run: runId, c }, samples: [[t, v]] }))), 204)
    const got = await samplesOf(key, `e2e_value{run="${runId}"}`)
    assert.equal(got.length, Object.keys(values).length)
    for (const { labels, samples } of got) {
      assert.equal(samples.length, 1)
      assert.equal(samples[0][0], t, `${labels.c}: the millisecond`)
      assert.ok(Object.is(num(samples[0][1]), values[labels.c]), `${labels.c}: ${samples[0][1]}`)
    }
  })

  test('ING-11 label sets are stored exactly: any UTF-8 name and value, 128 labels, a name of 1 KiB and a value of 8 KiB', async () => {
    const t = Date.now() - 2_000
    const sets = [
      { v: 'zażółć 日本 🚀 "quoted" back\\slash\nnewline\ttab \u0001' },
      { 'dotted.name': 'x', 'a space': 'y', 'ключ': 'z' },
      { long: 'v'.repeat(8192) },
      { ['n'.repeat(1024)]: 'x' },
      Object.fromEntries(many(125, (i) => [`l${i}`, `${i}`])),
    ].map((more, i) => ({ __name__: 'e2e_label', run: runId, i: `${i}`, ...more }))
    assert.equal(Object.keys(sets[4]).length, 128)
    ok(await write(key, [...sets, { __name__: 'dotted.metric.name', run: runId, i: '9' }].map((labels) => ({ labels, samples: [[t, 1]] }))), 204)
    const got = Object.fromEntries((await samplesOf(key, `{run="${runId}",__name__=~"e2e_label|dotted.metric.name"}`)).map((s) => [s.labels.i, s.labels]))
    for (const [i, want] of sets.entries()) assert.deepEqual(got[i], want)
    assert.deepEqual(got[9], { __name__: 'dotted.metric.name', run: runId, i: '9' })
  })

  test('ING-12 the order of labels does not matter and an empty value is no label: one series', async () => {
    const t = Date.now() - 5_000
    ok(await write(key, [
      { labels: [['__name__', 'e2e_order'], ['run', runId], ['b', '2'], ['a', '1'], ['empty', '']], samples: [[t, 1]] },
      { labels: [['a', '1'], ['b', '2'], ['__name__', 'e2e_order'], ['run', runId]], samples: [[t + 1, 2]] },
    ]), 204)
    assert.deepEqual(await samplesOf(key, `e2e_order{run="${runId}"}`), [{ labels: { __name__: 'e2e_order', run: runId, a: '1', b: '2' }, samples: [[t, '1'], [t + 1, '2']] }])
  })

  test('ING-13 samples may arrive out of order, be 59 minutes old or 4 minutes ahead; at 61 and 6 minutes they are refused and counted', async () => {
    const now = Date.now()
    const labels = { __name__: 'e2e_window', run: runId }
    ok(await write(key, [{ labels, samples: [[now - 1_000, 3]] }]), 204)
    ok(await write(key, [{ labels, samples: [[now - 2_000, 2], [now - 59 * MIN, 1], [now + 4 * MIN, 4]] }]), 204)
    const res = ok(await write(key, [{ labels, samples: [[now - 61 * MIN, 9], [now - 1_500, 2.5]] }, { labels, samples: [[now + 6 * MIN, 9]] }]), 400)
    assert.equal(res.text, 'rejected 2 of 3 samples (1 timestamp older than the accept window; 1 timestamp too far in the future); 1 written')
    assert.equal(written(res), 1)
    const { result } = await prom.query(key, `e2e_window{run="${runId}"}[2h]`, { time: String((now + 5 * MIN) / 1000) })
    assert.deepEqual(result[0].values.map(([t, v]) => [Math.round(t * 1000), v]), [[now - 59 * MIN, '1'], [now - 2_000, '2'], [now - 1_500, '2.5'], [now - 1_000, '3'], [now + 4 * MIN, '4']])
  })

  test('ING-14 the staleness marker a Prometheus sends ends the series at once', async () => {
    const now = Date.now()
    const labels = { __name__: 'e2e_stale', run: runId }
    ok(await write(key, [{ labels, samples: [[now - 10_000, 5]] }]), 204)
    assert.equal((await prom.query(key, `e2e_stale{run="${runId}"}`)).result.length, 1)
    ok(await write(key, [{ labels, samples: [[now - 1_000, Buffer.from('020000000000f07f', 'hex')]] }]), 204)
    assert.deepEqual((await prom.query(key, `e2e_stale{run="${runId}"}`)).result, [])
    assert.deepEqual((await samplesOf(key, `e2e_stale{run="${runId}"}`)).map((s) => s.samples), [[[now - 10_000, '5']]], 'the marker is not a sample')
  })

  test('ING-15 a bad series is refused alone, with the reason and the count, and the rest of the request is stored', async () => {
    const name = ['__name__', 'e2e_ingest']
    const run = ['run', runId]
    const bad = {
      'series without a __name__ label': [run],
      'duplicate label name': [name, run, run],
      'invalid label (empty name, NUL byte or invalid UTF-8)': [name, run, ['', 'x']],
      'too many labels on one series': [name, run, ...many(127, (i) => [`l${i}`, 'x'])],
      'label name too long': [name, run, ['n'.repeat(1025), 'x']],
      'label value too long': [name, run, ['v', 'x'.repeat(8193)]],
    }
    const more = [[name, run, ['v', 'a\0b']], [name, run, ['v', Buffer.from([0xff, 0xfe])]]]
    let i = 0
    for (const [reason, labels] of [...Object.entries(bad), ...more.map((l) => ['invalid label (empty name, NUL byte or invalid UTF-8)', l])]) {
      const c = `good${i++}`
      const res = ok(await write(key, [oneGauge({ c }), { labels, samples: [[Date.now(), 1], [Date.now() - 1, 1]] }]), 400)
      assert.equal(res.text, `rejected 2 of 3 samples (2 ${reason}); 1 written`)
      assert.equal(written(res), 1)
      assert.equal((await samplesOf(key, `e2e_ingest{run="${runId}",c="${c}"}`)).length, 1, `the good series next to "${reason}"`)
    }
  })

  test('ING-16 exemplars and metadata are ignored; a native histogram is refused and counted', async () => {
    const good = timeSeries({ ...oneGauge({ c: 'exemplar' }), exemplars: [{ labels: { trace_id: 'abc' }, value: 1, ms: Date.now() }] })
    assert.equal(written(ok(await writeBytes(key, pb.join(good, metadata({ name: 'e2e_ingest', help: 'text', unit: 's' }))), 204)), 1)
    const res = ok(await write(key, [oneGauge({ c: 'histogram' }), { labels: { __name__: 'e2e_native', run: runId }, histograms: [pb.join(pb.varint(1, 5), pb.double(3, 7), pb.varint(15, Date.now()))] }]), 400)
    assert.equal(res.text, 'rejected 1 of 2 samples (1 native histograms are not supported); 1 written')
  })

  test('ING-17 Remote Write 2.0, other encodings and broken bodies are refused as documented', async () => {
    const good = pb.join(timeSeries(oneGauge({ c: 'format' })))
    const send = (body, headers) => http('POST', '/api/v1/write', { key, body, headers })
    const v2 = ok(await send(snappy(good), { ...SNAPPY, 'Content-Type': 'application/x-protobuf;proto=io.prometheus.write.v2.Request', 'X-Prometheus-Remote-Write-Version': '2.0.0' }), 415)
    assert.match(v2.text, /Remote Write 1\.0/, 'the answer names the version to use')
    ok(await send(snappy(good), { ...SNAPPY, 'Content-Type': 'application/x-protobuf;proto=prometheus.WriteRequest' }), 204)
    ok(await send('{}', JSON_TYPE), 415)
    for (const encoding of ['zstd', 'gzip', 'identity']) assert.equal(ok(await send(snappy(good), { ...PROTO, 'Content-Encoding': encoding }), 415).headers.get('accept-encoding'), 'snappy')
    for (const [what, body] of Object.entries({ 'nothing': Buffer.alloc(0), 'not snappy': Buffer.from('hello world, not snappy'), 'half a body': snappy(good).subarray(0, 30), 'snappy of something else': snappy(Buffer.from('hello world')) })) {
      assert.match(ok(await send(body, SNAPPY), 400).text, /^malformed (snappy|protobuf): /, what)
    }
    assert.equal(written(ok(await writeBytes(key, Buffer.alloc(0)), 204)), 0, 'a request with no series')
  })

  test('ING-18 a request sent twice is counted once; a new value for a stored timestamp replaces it', async () => {
    const t = Date.now() - 2_000
    const labels = { __name__: 'e2e_twice', run: runId }
    const body = pb.join(many(3, (i) => timeSeries({ labels: { ...labels, i: `${i}` }, samples: [[t, i], [t + 1, i]] })))
    for (let i = 0; i < 3; i++) assert.equal(written(ok(await writeBytes(key, body), 204)), 6)
    assert.deepEqual((await prom.query(key, `sum(count_over_time(e2e_twice{run="${runId}"}[5m]))`)).result[0].value[1], '6')
    ok(await write(key, [{ labels: { ...labels, i: '0' }, samples: [[t, 42]] }]), 204)
    assert.deepEqual((await samplesOf(key, `e2e_twice{run="${runId}",i="0"}`))[0].samples, [[t, '42'], [t + 1, '0']])
  })

  test('ING-19 a request whose connection is cut before the answer arrives can be sent again: it is counted once', async () => {
    const t = Date.now() - 1_000
    const body = snappy(pb.join(many(5, (i) => timeSeries({ labels: { __name__: 'e2e_cut', run: runId, i: `${i}` }, samples: [[t, i]] }))))
    await new Promise((done, failed) => {
      const { hostname } = target()
      const socket = connect({ host: hostname, port: 443, servername: hostname, ALPNProtocols: ['http/1.1'] }, () => {
        const head = ['POST /api/v1/write HTTP/1.1', `Host: ${hostname}`, `Authorization: Bearer ${key}`, 'Content-Type: application/x-protobuf', 'Content-Encoding: snappy', `Content-Length: ${body.length}`, '', ''].join('\r\n')
        // The whole request is out; hang up without reading a byte of the answer.
        socket.write(Buffer.concat([Buffer.from(head), body]), () => setTimeout(() => done(socket.destroy()), 150))
      })
      socket.on('error', (e) => failed(new Error(redact(e.message))))
    })
    ok(await http('POST', '/api/v1/write', { key, body, headers: SNAPPY }), 204)
    assert.equal((await prom.query(key, `sum(count_over_time(e2e_cut{run="${runId}"}[5m]))`)).result[0].value[1], '5')
  })
})

describe('OTLP metrics', () => {
  const point = (more = {}) => ({ asDouble: 1, timeUnixNano: ns(Date.now() - 1_000), ...more })
  const gauge = (name, unit = '', points = [point()]) => ({ name, unit, gauge: { dataPoints: points } })
  const sum = (name, unit = '', more = {}) => ({ name, unit, sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints: [point()], ...more } })

  test('ING-20 names and units become the names Prometheus itself gives them', async () => {
    // The right-hand side is what the OTLP receiver of Prometheus 3.17.0 stores for the same metrics (default translation).
    const names = [
      [gauge('e2e.temp', 'Cel'), 'e2e_temp_celsius'],
      [gauge('e2e.cpu.utilization', '1'), 'e2e_cpu_utilization_ratio'],
      [gauge('e2e.memory.usage', 'By'), 'e2e_memory_usage_bytes'],
      [gauge('e2e.cache', 'KiBy'), 'e2e_cache_kibibytes'],
      [gauge('e2e.io', 'By/s'), 'e2e_io_bytes_per_second'],
      [gauge('e2e.speed', 'm/s'), 'e2e_speed_meters_per_second'],
      [gauge('e2e.fill', '%'), 'e2e_fill_percent'],
      [gauge('e2e.queue', '{message}'), 'e2e_queue'],
      [gauge('e2e.latency', 'ms'), 'e2e_latency_milliseconds'],
      [gauge('e2e.latency.seconds', 's'), 'e2e_latency_seconds'],
      [gauge('e2e-dash/slash'), 'e2e_dash_slash'],
      [gauge('e2e.widgets', 'widgets'), 'e2e_widgets'],
      [sum('e2e.requests', '{request}'), 'e2e_requests_total'],
      [sum('e2e.time', 's'), 'e2e_time_seconds_total'],
      [sum('e2e.sent', 'By'), 'e2e_sent_bytes_total'],
      [sum('e2e.done.total'), 'e2e_done_total'],
      [sum('e2e.active', '{conn}', { isMonotonic: false }), 'e2e_active'],
      [sum('e2e.held', 'By', { isMonotonic: false }), 'e2e_held_bytes'],
    ]
    ok(await otlpProto(key, 'metrics', metricsOf(attrs({ 'service.name': 'names', run: runId }), names.map(([m]) => m))), 200)
    const got = (await prom.query(key, `{job="names",run="${runId}"}`)).result.map((r) => r.metric.__name__)
    assert.deepEqual(got.sort(), names.map(([, n]) => n).sort())
  })

  test('ING-21 service.name becomes job (with its namespace), service.instance.id instance, every other attribute a label', async () => {
    const resource = attrs({ 'service.name': 'cart', 'service.namespace': 'shop', 'service.instance.id': 'i-1', 'deployment.environment.name': 'prod', run: runId, job: 'mine', both: 'resource', 'a.b': 'dot', a_b: 'underscore' })
    ok(await otlpProto(key, 'metrics', metricsOf(resource, [gauge('e2e.res', '', [point({ attributes: [...attrs({ both: 'point', 'http.route': '/a/{id}', ok: true, code: 200, share: 0.5 }), { key: 'list', value: { arrayValue: { values: [S('x'), { intValue: '2' }] } } }] })])])), 200)
    assert.deepEqual((await prom.query(key, `e2e_res{run="${runId}"}`)).result.map((r) => r.metric), [
      { __name__: 'e2e_res', job: 'shop/cart', instance: 'i-1', deployment_environment_name: 'prod', run: runId, exported_job: 'mine', both: 'point', a_b: 'dot;underscore', http_route: '/a/{id}', ok: 'true', code: '200', share: '0.5', list: '["x",2]' },
    ])
  })

  test('ING-22 protobuf, gzipped protobuf, JSON and gzipped JSON store the same values and milliseconds', async () => {
    const t = Date.now() - 2_000
    const cases = { double: { asDouble: 0.1 }, int: { asInt: '-42' }, 'int max': { asInt: '9223372036854775807' }, zero: { asDouble: 0 }, floor: { asDouble: 7, timeUnixNano: `${BigInt(ns(t)) + 999_999n}` } }
    const points = Object.entries(cases).map(([c, more]) => ({ timeUnixNano: ns(t), attributes: attrs({ c }), ...more }))
    const want = { double: 0.1, int: -42, 'int max': 2 ** 63, zero: 0, floor: 7 }
    const senders = {
      proto: (p) => otlpProto(key, 'metrics', p, { gzip: false }), 'proto gzip': (p) => otlpProto(key, 'metrics', p),
      json: (p) => otlp(key, 'metrics', p), 'json gzip': (p) => otlp(key, 'metrics', p, { gzip: true }),
    }
    for (const [how, send] of Object.entries(senders)) {
      const res = ok(await send(metricsOf(attrs({ 'service.name': 'enc', run: runId, how }), [gauge('e2e.enc', '', points)])), 200)
      assert.match(res.headers.get('content-type'), how.startsWith('json') ? /^application\/json/ : /^application\/x-protobuf/, 'the answer is in the encoding of the request')
      assert.deepEqual(partial(res), { rejected: 0, message: '' })
      const got = await samplesOf(key, `e2e_enc{run="${runId}",how="${how}"}`)
      assert.deepEqual(Object.fromEntries(got.map((s) => [s.labels.c, s.samples.map(([ms, v]) => [ms, num(v)])])), Object.fromEntries(Object.entries(want).map(([c, v]) => [c, [[t, v]]])), how)
    }
  })

  test('ING-23 what is not stored yet is counted in partial_success with its kind, and the rest of the request is stored', async () => {
    const t = { startTimeUnixNano: ns(Date.now() - MIN), timeUnixNano: ns(Date.now() - 1_000) }
    const metrics = [
      { name: 'e2e.exp', exponentialHistogram: { aggregationTemporality: 2, dataPoints: [{ ...t, count: 3, sum: 6, zeroCount: 3 }] } },
      { name: 'e2e.summary', summary: { dataPoints: [{ ...t, count: 3, sum: 6 }] } },
      sum('e2e.delta', '', { aggregationTemporality: 1 }),
      gauge('e2e.novalue', '', [{ timeUnixNano: t.timeUnixNano }]),
      gauge('e2e.old', '', [point({ timeUnixNano: ns(Date.now() - 61 * MIN) })]),
      gauge('e2e.kept'),
    ]
    for (const [how, send] of Object.entries({ json: otlp, proto: otlpProto })) {
      const p = partial(ok(await send(key, 'metrics', metricsOf(attrs({ 'service.name': 'unsupported', run: runId, how }), metrics)), 200))
      assert.equal(p.rejected, 5, how)
      for (const why of ['1 exponential histograms are not supported', '1 summaries are not supported', '1 delta temporality sums are not supported', '1 data point without a value', '1 timestamp older than the accept window']) assert.ok(p.message.includes(why), `${how}: "${why}" in "${p.message}"`)
      assert.deepEqual((await prom.query(key, `{run="${runId}",job="unsupported",how="${how}"}`)).result.map((r) => r.metric.__name__), ['e2e_kept'])
    }
  })

  const histogram = (name) => ({ name, unit: 's', histogram: { aggregationTemporality: 2, dataPoints: [{ startTimeUnixNano: ns(Date.now() - MIN), timeUnixNano: ns(Date.now() - 1_000), count: 3, sum: 6, bucketCounts: ['1', '2'], explicitBounds: [1] }] } })
  test('ING-24 a histogram is either stored or counted in partial_success, never dropped in silence', async () => {
    const res = ok(await otlpProto(key, 'metrics', metricsOf(attrs({ 'service.name': 'hist', run: runId }), [histogram('e2e.either')])), 200)
    const stored = (await prom.query(key, `{job="hist",run="${runId}",__name__=~"e2e_either.*"}`)).result.length
    if (stored === 0) assert.deepEqual(partial(res), { rejected: 1, message: '1 histograms are not supported' })
  })
  test('ING-25 the latency histograms every OpenTelemetry SDK sends are stored, as _bucket, _sum and _count', { todo: 'ING-F1: histograms are refused; a default SDK loses http.server.request.duration' }, async () => {
    ok(await otlpProto(key, 'metrics', metricsOf(attrs({ 'service.name': 'hist', run: runId }), [histogram('http.server.request.duration')])), 200)
    const got = (await prom.query(key, `{job="hist",run="${runId}",__name__=~"http_server.*"}`)).result.map((r) => [r.metric.__name__, r.metric.le, num(r.value[1])]).sort()
    assert.deepEqual(got, [['http_server_request_duration_seconds_bucket', '+Inf', 3], ['http_server_request_duration_seconds_bucket', '1', 1], ['http_server_request_duration_seconds_count', undefined, 3], ['http_server_request_duration_seconds_sum', undefined, 6]])
  })
  test('ING-26 bytes that are not UTF-8 in one attribute do not cost the other metrics of the request', { todo: 'ING-F8: the whole request is refused with 400, where traces and logs replace the bytes as the OTLP specification asks' }, async () => {
    const res = await otlpProto(key, 'metrics', metricsOf(attrs({ 'service.name': 'utf8', run: runId }), [gauge('e2e.good'), gauge('e2e.bad', '', [point({ attributes: [{ key: 'x', value: S(Buffer.from([0x61, 0xff, 0x62])) }] })])]))
    ok(res, 200)
    assert.equal((await prom.query(key, `e2e_good{run="${runId}"}`)).result.length, 1)
  })
})

describe('OTLP traces', () => {
  test('ING-30 a span comes back with every field it was sent with, sent as protobuf or as JSON', async () => {
    const start = BigInt(Date.now() - 5_000) * 1_000_000n + 123_456n
    for (const [how, send] of Object.entries({ json: otlp, proto: otlpProto })) {
      const traceId = hexId(16)
      const [a, b] = [hexId(8), hexId(8)]
      const attributes = [
        ...attrs({ b: true, d: 0.1, empty: '', 'http.route': '/a/{id}', i: 42, uni: 'zażółć 日本 🚀\n"q"' }),
        { key: 'arr', value: { arrayValue: { values: [S('x'), { intValue: '2' }, { boolValue: false }] } } },
        { key: 'big', value: { intValue: '-9223372036854775808' } },
        { key: 'bytes', value: { bytesValue: 'AAH+/w==' } },
        { key: 'kv', value: { kvlistValue: { values: [{ key: 'k', value: S('v') }] } } },
      ]
      const spans = [
        {
          traceId, spanId: a, name: 'GET /a/{id}', kind: 2, startTimeUnixNano: `${start}`, endTimeUnixNano: `${start + 1_500_000_001n}`, traceState: 'vendor=1,other=2', attributes, droppedAttributesCount: 3,
          status: { code: 2, message: 'ünicode' }, events: [{ timeUnixNano: `${start + 10n}`, name: 'exception', attributes: attrs({ 'exception.message': 'two\nlines', n: 5 }) }, { timeUnixNano: `${start + 5n}`, name: 'listed second' }], droppedEventsCount: 2,
          links: [{ traceId: hexId(16), spanId: b, traceState: 'l=1', attributes: attrs({ why: 'follows' }) }], droppedLinksCount: 5,
        },
        { traceId, spanId: b, parentSpanId: a, name: 'child', kind: 3, startTimeUnixNano: `${start + 1_000n}`, endTimeUnixNano: `${start + 2_000n}`, status: { code: 1 } },
      ]
      ok(await send(key, 'traces', tracesOf(attrs({ 'service.name': 'shop', run: runId, 'host.name': 'h' }), spans, { name: 'lib', version: '1.0', attributes: attrs({ sa: 's' }) })), 200)
      const got = spansOf(ok(await tempo.trace(key, traceId), 200).json)
      const want = spansOf(tracesOf(attrs({ 'service.name': 'shop', run: runId, 'host.name': 'h' }), spans, { name: 'lib', version: '1.0', attributes: attrs({ sa: 's' }) }))
      assert.deepEqual(got, want, how)
    }
  })

  test('ING-31 a bad span is refused alone and counted: ids, kind, time, attributes, events, links, sizes', async () => {
    const far = (ms) => ({ startTimeUnixNano: ns(Date.now() + ms), endTimeUnixNano: ns(Date.now() + ms) })
    const bad = {
      'invalid trace_id': [{ traceId: '0'.repeat(32) }, { traceId: 'ab'.repeat(8) }],
      'invalid span_id': [{ spanId: '0'.repeat(16) }],
      'invalid parent_span_id': [{ parentSpanId: 'abcd' }],
      'unknown kind': [{ kind: 6 }],
      'unknown status code': [{ status: { code: 3 } }],
      'older than the accept window': [far(-25 * HOUR), { startTimeUnixNano: '0' }],
      'too far in the future': [far(6 * MIN)],
      'more than 128 attributes': [{ attributes: attrs(nAttrs(129)) }],
      'attribute key over 1,024 bytes': [{ attributes: attrs({ ['k'.repeat(1025)]: 1 }) }],
      'attribute value over 65,536 bytes': [{ attributes: attrs({ v: 'x'.repeat(65_537) }) }],
      'attribute with an empty key': [{ attributes: attrs({ '': 1 }) }],
      'more than 128 events': [{ events: many(129, () => ({ timeUnixNano: ns(Date.now()), name: 'e' })) }],
      'more than 128 links': [{ links: many(129, () => ({ traceId: hexId(16), spanId: hexId(8) })) }],
      'over 8,192 bytes': [{ name: 'n'.repeat(8_193) }],
      'span over 256 KiB': [{ attributes: attrs(Object.fromEntries(many(5, (i) => [`a${i}`, 'x'.repeat(60_000)]))) }],
    }
    const good = span()
    const p = partial(ok(await otlpProto(key, 'traces', tracesOf(attrs({ 'service.name': 'refused', run: runId }), [good, ...Object.values(bad).flat().map(span)])), 200))
    assert.equal(p.rejected, Object.values(bad).flat().length)
    for (const why of Object.keys(bad)) assert.ok(p.message.includes(why), `"${why}" in "${p.message}"`)
    assert.equal(spansOf(ok(await tempo.trace(key, good.traceId), 200).json).length, 1, 'the good span of the request')
  })

  test('ING-32 at the documented limits a span is stored: 128 attributes, a 1 KiB key, a 64 KiB value, 16 levels, 23 h 59 min old, 4 min ahead', async () => {
    const at = (ms) => ({ startTimeUnixNano: ns(Date.now() + ms), endTimeUnixNano: ns(Date.now() + ms) })
    const spans = [{ attributes: attrs(nAttrs(128)) }, { attributes: attrs({ ['k'.repeat(1024)]: 'x'.repeat(65_536) }) }, { attributes: [{ key: 'n', value: nested(16) }] }, at(-24 * HOUR + MIN), at(4 * MIN)].map(span)
    assert.deepEqual(partial(ok(await otlpProto(key, 'traces', tracesOf(attrs({ 'service.name': 'limits', run: runId }), spans)), 200)), { rejected: 0, message: '' })
    for (const s of spans) {
      const [got] = spansOf(ok(await tempo.trace(key, s.traceId), 200).json)
      assert.deepEqual(got.attributes, spansOf(tracesOf([], [s]))[0].attributes)
    }
  })

  test('ING-33 a span sent twice is one span', async () => {
    const s = span({ attributes: attrs({ n: 1 }) })
    for (let i = 0; i < 3; i++) ok(await otlpProto(key, 'traces', tracesOf(attrs({ 'service.name': 'twice', run: runId }), [s])), 200)
    ok(await otlpProto(key, 'traces', tracesOf(attrs({ 'service.name': 'twice', run: runId }), [span(), s])), 200) // the same span in another batch
    assert.equal(spansOf(ok(await tempo.trace(key, s.traceId), 200).json).length, 1)
  })
})

describe('OTLP logs', () => {
  const read = (service) => linesOf(key, `{service_name="${service}"} | run="${runId}"`)
  test('ING-40 a record comes back with its nanosecond, body, severity, trace and attributes', async () => {
    const t = BigInt(Date.now() - 5_000) * 1_000_000n + 987_654n
    const resource = attrs({ 'service.name': 'e2e-logs', 'service.namespace': 'shop', 'deployment.environment.name': 'prod', 'service.instance.id': 'i-9', 'host.name': 'h1', run: runId })
    const [traceId, spanId] = [hexId(16), hexId(8)]
    const records = [
      { timeUnixNano: `${t + 1n}`, observedTimeUnixNano: `${t + 1_000n}`, severityNumber: 17, severityText: 'ERROR', body: S('  zażółć 🚀\nsecond line \n'), attributes: attrs({ 'http.status_code': 500, ok: false, 'user id': 'u' }), traceId, spanId, flags: 1 },
      { timeUnixNano: `${t + 2n}`, body: { kvlistValue: { values: [{ key: 'msg', value: S('structured') }, { key: 'n', value: { intValue: '5' } }] } } },
      { timeUnixNano: `${t + 3n}`, body: S(''), attributes: [{ key: 'm', value: { kvlistValue: { values: [{ key: 'x.y', value: S('deep') }] } } }] },
      { observedTimeUnixNano: `${t + 4n}`, body: { intValue: '42' } },
    ]
    for (const [how, send] of Object.entries({ json: otlp, proto: otlpProto })) ok(await send(key, 'logs', logsOf([...resource, ...attrs({ how })], records, { name: 'lib', attributes: attrs({ sa: 'x' }) })), 200)
    const all = await read('e2e-logs')
    const base = { service_name: 'e2e-logs', service_namespace: 'shop', deployment_environment_name: 'prod', service_instance_id: 'i-9', host_name: 'h1', run: runId, sa: 'x' }
    for (const how of ['json', 'proto']) {
      const got = all.filter((l) => l.labels.how === how).map((l) => ({ at: Number(BigInt(l.ns) - t), line: l.line, labels: l.labels }))
      assert.deepEqual(got, [
        { at: 1, line: '  zażółć 🚀\nsecond line \n', labels: { ...base, how, severity_number: '17', severity_text: 'ERROR', trace_id: traceId, span_id: spanId, flags: '1', observed_timestamp: `${t + 1_000n}`, http_status_code: '500', ok: 'false', user_id: 'u' } },
        { at: 2, line: '{"msg":"structured","n":5}', labels: { ...base, how } },
        { at: 3, line: '', labels: { ...base, how, m_x_y: 'deep' } },
        { at: 4, line: '42', labels: { ...base, how, observed_timestamp: `${t + 4n}` } },
      ], how)
    }
  })

  test('ING-41 a bad record is refused alone and counted; at the limits it is stored', async () => {
    const resource = attrs({ 'service.name': 'e2e-log-limits', run: runId })
    const bad = {
      'without a timestamp': [{ timeUnixNano: undefined }],
      'older than the accept window': [{ timeUnixNano: ns(Date.now() - 25 * HOUR) }],
      'too far in the future': [{ timeUnixNano: ns(Date.now() + 6 * MIN) }],
      'severity number above 24': [{ severityNumber: 25 }],
      'trace_id that is not 16 bytes': [{ traceId: 'abcd' }],
      'log line over 256 KiB': [{ body: S('x'.repeat(256 * 1024 + 1)) }],
      'attribute with an empty key': [{ attributes: attrs({ '': 1 }) }],
      'more than 128 structured metadata entries': [{ attributes: attrs(nAttrs(129)) }],
    }
    const good = [{ timeUnixNano: ns(Date.now() - 24 * HOUR + MIN), body: S('almost a day old') }, { timeUnixNano: ns(Date.now() + 4 * MIN), body: S('ahead') }, { body: S('y'.repeat(256 * 1024)) }, { severityNumber: 24, severityText: 'FATAL4' }, { attributes: attrs(nAttrs(127)) }].map(record)
    const p = partial(ok(await otlpProto(key, 'logs', logsOf(resource, [...good, ...Object.values(bad).flat().map(record)])), 200))
    assert.equal(p.rejected, Object.values(bad).flat().length)
    for (const why of Object.keys(bad)) assert.ok(p.message.includes(why), `"${why}" in "${p.message}"`)
    const lines = await linesOf(key, `{service_name="e2e-log-limits"} | run="${runId}"`, { start: ns(Date.now() - 25 * HOUR), end: ns(Date.now() + 10 * MIN) })
    assert.deepEqual(lines.map((l) => l.line.length).sort((a, b) => a - b), good.map((r) => r.body.stringValue.length).sort((a, b) => a - b))
  })

  test('ING-42 a record with a stack trace of 20 KB is stored: the page allows an attribute value 64 KiB', { todo: 'ING-F3: over 8,192 bytes in one attribute the whole log record is refused' }, async () => {
    const stack = many(500, (i) => `\tat com.example.shop.Checkout.step${i}(Checkout.java:${i})`).join('\n')
    assert.ok(stack.length > 20_000 && stack.length < 65_536)
    const res = ok(await otlpProto(key, 'logs', logsOf(attrs({ 'service.name': 'e2e-stack', run: runId }), [record({ body: S('checkout failed'), attributes: attrs({ 'exception.type': 'java.lang.IllegalStateException', 'exception.stacktrace': stack }) })])), 200)
    assert.deepEqual(partial(res), { rejected: 0, message: '' })
    assert.deepEqual((await read('e2e-stack')).map((l) => l.labels.exception_stacktrace), [stack])
  })

  test('ING-43 the scope a record came from is kept, as Loki keeps it (scope_name, scope_version)', { todo: 'ING-F7: the scope\'s name and version are dropped, and the answer does not say so' }, async () => {
    ok(await otlpProto(key, 'logs', logsOf(attrs({ 'service.name': 'e2e-scope', run: runId }), [record()], { name: 'com.example.shop', version: '1.2.3' })), 200)
    const [l] = await read('e2e-scope')
    assert.deepEqual([l.labels.scope_name, l.labels.scope_version], ['com.example.shop', '1.2.3'])
  })

  test('ING-44 a batch of records sent twice is stored once', async () => {
    const t = Date.now() - 2_000
    const payload = logsOf(attrs({ 'service.name': 'e2e-log-twice', run: runId }), many(20, (i) => record({ timeUnixNano: `${BigInt(ns(t)) + BigInt(i)}`, body: S(`line ${i}`) })))
    for (let i = 0; i < 3; i++) ok(await otlpProto(key, 'logs', payload), 200)
    assert.deepEqual((await read('e2e-log-twice')).map((l) => l.line), many(20, (i) => `line ${i}`))
  })
})

describe('Loki push', () => {
  test('ING-50 JSON, gzipped JSON and snappy protobuf store the same streams, nanoseconds and structured metadata', async () => {
    const t = BigInt(Date.now() - 5_000) * 1_000_000n + 123_456n
    const label = 'q"uote \\ zażółć\n'
    const values = [[`${t + 2n}`, 'second', { trace_id: 'abc', user: 'ü' }], [`${t}`, 'out of order'], [`${t + 1n}`, ''], [`${t + 3n}`, ' tab\t, newline\n and 🚀\n ']]
    const streams = (how) => [{ stream: { run: runId, how, label }, values }]
    ok(await lokiPush(key, streams('json'), { 'X-Scope-OrgID': 'someone-else' }), 204)
    ok(await lokiGzip(key, streams('gzip')), 204)
    ok(await lokiProto(key, [{ labels: `{run="${runId}", how="proto", label="q\\"uote \\\\ zażółć\\n",}`, entries: values.map(([n, line, md]) => ({ ns: n, line, metadata: md })) }]), 204)
    for (const how of ['json', 'gzip', 'proto']) {
      const base = { run: runId, how, label }
      assert.deepEqual((await linesOf(key, `{run="${runId}",how="${how}"}`)).map((l) => [BigInt(l.ns) - t, l.line, l.labels]), [
        [0n, 'out of order', base], [1n, '', base], [2n, 'second', { ...base, trace_id: 'abc', user: 'ü' }], [3n, ' tab\t, newline\n and 🚀\n ', base],
      ], how)
    }
  })

  test('ING-51 entries that cannot be stored are refused with 400, why and how many were written, and the rest is stored', async () => {
    const t = ns(Date.now() - 1_000)
    const values = [[t, 'x'], [`${BigInt(t) + 1n}`, 'y']]
    const bad = {
      'log timestamp older than the accept window': { stream: { run: runId, c: 'old' }, values: [[ns(Date.now() - 25 * HOUR), 'x'], [ns(Date.now() - 26 * HOUR), 'y']] },
      'log timestamp too far in the future': { stream: { run: runId, c: 'future' }, values: [[ns(Date.now() + 6 * MIN), 'x'], [ns(Date.now() + 7 * MIN), 'y']] },
      'stream without labels': { stream: {}, values },
      'stream label name breaks [A-Za-z_][A-Za-z0-9_]* or is over 1,024 bytes': { stream: { run: runId, 'a.b': 'x' }, values },
      'stream with more than 32 labels': { stream: nAttrsAsText(33), values },
      'stream label value over 8,192 bytes or with a NUL byte': { stream: { run: runId, c: 'v'.repeat(8193) }, values },
      'more than 128 structured metadata entries': { stream: { run: runId, c: 'md' }, values: values.map(([n, l]) => [n, l, nAttrsAsText(129)]) },
      'log line over 256 KiB': { stream: { run: runId, c: 'long' }, values: values.map(([n]) => [n, 'x'.repeat(256 * 1024 + 1)]) },
    }
    let i = 0
    for (const [why, stream] of Object.entries(bad)) {
      const c = `kept${i++}`
      const res = ok(await lokiPush(key, [{ stream: { run: runId, c }, values: [[t, 'kept']] }, stream]), 400)
      assert.equal(res.text, `rejected 2 of 3 entries (2 ${why}); 1 written`)
      assert.equal((await linesOf(key, `{run="${runId}",c="${c}"}`)).length, 1, `the good stream next to "${why}"`)
    }
  })

  test('ING-52 a push sent twice is stored once; the same line at the same nanosecond with other metadata is another entry', async () => {
    const t = BigInt(Date.now() - 2_000) * 1_000_000n
    const push = (md) => lokiPush(key, [{ stream: { run: runId, c: 'twice' }, values: [[`${t}`, 'x', md], [`${t + 1n}`, 'y', md]] }])
    for (const md of [{ m: '1' }, { m: '1' }, { m: '2' }]) ok(await push(md), 204)
    assert.deepEqual((await linesOf(key, `{run="${runId}",c="twice"}`)).map((l) => `${l.line}${l.labels.m}`).sort(), ['x1', 'x2', 'y1', 'y2'])
  })

  test('ING-53 broken pushes are refused: 415 for a type or encoding it does not take, 400 for a body that does not parse', async () => {
    const good = JSON.stringify({ streams: [{ stream: { run: runId, c: 'format' }, values: [[ns(Date.now()), 'x']] }] })
    const send = (body, headers) => http('POST', '/loki/api/v1/push', { key, body, headers })
    ok(await send(good, { 'Content-Type': 'text/plain' }), 415)
    ok(await send(good, { ...JSON_TYPE, 'Content-Encoding': 'zstd' }), 415)
    ok(await send(gzipSync('x'), { ...PROTO, 'Content-Encoding': 'gzip' }), 415)
    for (const body of ['', '{"streams":[', '[]', '{"streams":[{"stream":{"a":"b"},"values":[["1",5]]}]}']) ok(await send(body, JSON_TYPE), 400)
    ok(await send(Buffer.from('hello world, not snappy'), PROTO), 400)
    ok(await send(gzipSync(good).subarray(0, 30), { ...JSON_TYPE, 'Content-Encoding': 'gzip' }), 400)
  })

  test('ING-54 a push viz finds no stream in is refused, not acknowledged', { todo: 'ING-F9: {} and {"stream": [...]} are answered 204 and stored nowhere; Loki answers 422' }, async () => {
    for (const body of ['{}', JSON.stringify({ stream: [{ stream: { run: runId }, values: [[ns(Date.now()), 'x']] }] })]) {
      const res = await http('POST', '/loki/api/v1/push', { key, body, headers: JSON_TYPE })
      assert.ok(res.status >= 400 && res.status < 500, `${body.slice(0, 20)}: ${res.status}`)
    }
  })

  test('ING-55 a structured metadata name with a dot is stored with an underscore, as Loki stores it', { todo: 'ING-F10: the entry is refused with 400' }, async () => {
    ok(await lokiPush(key, [{ stream: { run: runId, c: 'dot' }, values: [[ns(Date.now()), 'x', { 'trace.id': 'abc' }]] }]), 204)
    assert.deepEqual((await linesOf(key, `{run="${runId}",c="dot"}`)).map((l) => l.labels.trace_id), ['abc'])
  })
})

describe('OTLP over HTTP', () => {
  test('ING-60 a refused request carries a google.rpc.Status in the encoding it came in', async () => {
    for (const signal of ['metrics', 'traces', 'logs']) {
      const send = (body, headers) => http('POST', `/v1/${signal}`, { key, body, headers })
      const cases = [
        [400, '{"a":', JSON_TYPE], [400, '[]', JSON_TYPE], [400, Buffer.from('hello world'), PROTO], [400, Buffer.from('not gzip'), { ...PROTO, 'Content-Encoding': 'gzip' }],
        [400, gzipSync('{"a":1}').subarray(0, 15), { ...JSON_TYPE, 'Content-Encoding': 'gzip' }], [415, 'x', { ...PROTO, 'Content-Encoding': 'zstd' }], [415, '{}', { ...JSON_TYPE, 'Content-Encoding': 'br' }],
      ]
      for (const [status, body, headers] of cases) {
        const res = ok(await send(body, headers), status)
        assert.equal(res.headers.get('content-type'), headers['Content-Type'], `${signal} ${status}`)
        assert.ok(rpcStatus(res).message.length > 0, `${signal} ${status}: a message`)
      }
      ok(await send('{}', { 'Content-Type': 'text/plain' }), 415)
      // Nothing to store is not an error, and unknown fields are ignored (OTLP specification, "JSON Protobuf Encoding").
      for (const body of ['{}', '{"unknown":1}']) assert.deepEqual(ok(await send(body, { 'Content-Type': 'application/json; charset=utf-8' }), 200).json, {})
      ok(await send(Buffer.alloc(0), PROTO), 200)
    }
  })

  test('ING-61 an ingest path answers another method with 405 and what it allows, and an unknown path with 404', async () => {
    for (const path of Object.keys(PATHS)) for (const method of ['GET', 'PUT']) assert.equal(ok(await http(method, path, { key, body: method === 'PUT' ? 'x' : undefined }), 405).headers.get('allow'), 'POST')
    for (const path of ['/v1/profiles', '/v1/metrics/', '/api/prom/push', '/otlp/v1/logs']) {
      const res = ok(await http('POST', path, { key, body: '{}', headers: JSON_TYPE }), 404)
      assert.ok(Array.isArray(res.json.entrypoints.ingest), 'the answer lists the ingest paths')
    }
  })
})

describe('the size of one request', () => {
  const jsonMetric = (size) => {
    const text = JSON.stringify(metricsOf(attrs({ 'service.name': 'size', run: runId }), [{ name: 'e2e.size', gauge: { dataPoints: [{ asDouble: 1, timeUnixNano: ns(Date.now()) }] } }]))
    return Buffer.from(text + ' '.repeat(size - text.length))
  }
  test('ING-70 a body of 8 MiB is taken, as sent or after decompression; one byte more is 413', async () => {
    const at = (size) => writeRequestOf([oneGauge({ c: 'size' })], size)
    ok(await writeBytes(key, at(8 * MiB)), 204)
    assert.match(ok(await writeBytes(key, at(8 * MiB + 1)), 413).text, /limit of 8388608/, 'the answer names the limit')
    const send = (body, headers) => http('POST', '/v1/metrics', { key, body, headers: { ...JSON_TYPE, ...headers } })
    ok(await send(jsonMetric(8 * MiB)), 200)
    assert.equal(rpcStatus(ok(await send(jsonMetric(8 * MiB + 1)), 413)).code, 413)
    ok(await send(gzipSync(jsonMetric(8 * MiB)), { 'Content-Encoding': 'gzip' }), 200)
    ok(await send(gzipSync(jsonMetric(8 * MiB + 1)), { 'Content-Encoding': 'gzip' }), 413)
    ok(await send(gzipSync(Buffer.alloc(256 * MiB, 0x20)), { 'Content-Encoding': 'gzip' }), 413) // 256 MiB of spaces in 250 KB
  })

  test('ING-71 more than 100,000 series, 500,000 samples, 200,000 log records or 1,048,576 JSON tokens is 413 and stores nothing', async () => {
    // At the limits only with samples too old to be kept, so that a run does not store half a million samples.
    const old = Date.now() - 2 * HOUR
    const series = (n) => pb.join(many(n, (i) => pb.bytes(1, pb.join(pb.bytes(1, pb.join(pb.bytes(1, '__name__'), pb.bytes(2, 'e2e_many'))), pb.bytes(1, pb.join(pb.bytes(1, 'n'), pb.bytes(2, String(i)))), pb.bytes(2, pb.join(pb.double(1, 1), pb.varint(2, old)))))))
    assert.equal(ok(await writeBytes(key, series(100_000)), 400).text, 'rejected 100000 of 100000 samples (100000 timestamp older than the accept window); 0 written')
    assert.equal(ok(await writeBytes(key, series(100_001)), 413).text, 'more than 100000 series in one request')
    // A sample of value 0 leaves its value out, which is the only way 500,001 of them fit in 8 MiB.
    const label = pb.bytes(1, pb.join(pb.bytes(1, '__name__'), pb.bytes(2, `e2e_many_${runId}`)))
    assert.equal(ok(await writeBytes(key, pb.bytes(1, pb.join(label, many(500_001, () => pb.bytes(2, pb.varint(2, Date.now())))))), 413).text, 'more than 500000 samples in one request')
    assert.deepEqual(await samplesOf(key, `e2e_many_${runId}`), [])
    const one = otlpBytes('ScopeLogs', { logRecords: [{ timeUnixNano: ns(Date.now()) }] })
    const logs = pb.bytes(1, pb.join(otlpBytes('ResourceLogs', { resource: { attributes: attrs({ 'service.name': `e2e-many-${runId}` }) } }), pb.bytes(2, Buffer.concat(Array(200_001).fill(one)))))
    assert.match(rpcStatus(ok(await otlpProto(key, 'logs', logs), 413)).message, /more than 200000 log records/)
    assert.deepEqual(await linesOf(key, `{service_name="e2e-many-${runId}"}`), [])
    const zeroes = (n) => gzipSync(`{"x":[${Array(n).fill('0').join(',')}]}`) // {, :, [ and n-1 commas
    const send = (body) => http('POST', '/v1/metrics', { key, body, headers: { ...JSON_TYPE, 'Content-Encoding': 'gzip' } })
    ok(await send(zeroes(1_048_576 - 2)), 200)
    ok(await send(zeroes(1_048_576 - 1)), 413)
  })
})

describe('freshness', () => {
  test('ING-80 what was acknowledged can be read at once, in every signal', async () => {
    const t = ns(Date.now())
    const u = randomBytes(6).toString('hex')
    const s = span({ name: u })
    ok(await write(key, [oneGauge({ u })]), 204)
    assert.equal((await prom.query(key, `e2e_ingest{u="${u}"}`)).result.length, 1, 'Remote Write')
    ok(await otlpProto(key, 'metrics', metricsOf(attrs({ 'service.name': 'fresh' }), [{ name: 'e2e.fresh', gauge: { dataPoints: [{ asDouble: 1, timeUnixNano: t, attributes: attrs({ u }) }] } }])), 200)
    assert.equal((await prom.query(key, `e2e_fresh{u="${u}"}`)).result.length, 1, 'OTLP metrics')
    ok(await otlpProto(key, 'traces', tracesOf(attrs({ 'service.name': 'fresh' }), [s])), 200)
    assert.equal(spansOf(ok(await tempo.trace(key, s.traceId), 200).json)[0].name, u, 'OTLP traces')
    ok(await otlpProto(key, 'logs', logsOf(attrs({ 'service.name': 'fresh' }), [record({ timeUnixNano: t, body: S(u) })])), 200)
    assert.equal((await linesOf(key, `{service_name="fresh"} |= "${u}"`)).length, 1, 'OTLP logs')
    ok(await lokiPush(key, [{ stream: { run: runId, c: 'fresh' }, values: [[t, u]] }]), 204)
    assert.equal((await linesOf(key, `{run="${runId}",c="fresh"} |= "${u}"`)).length, 1, 'Loki push')
  })
})

/** `a0…` with text values: labels or structured metadata. */
function nAttrsAsText(n) {
  return Object.fromEntries(many(n, (i) => [`a${i}`, 'x']))
}
