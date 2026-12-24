// What happens to data after it is accepted: exactly what was sent comes back while it waits in the
// buffer and after it has been written to files; late, rewritten and repeated data; day boundaries;
// clocks that are wrong; retention, as far as it can be seen from outside in a few minutes.
//
// A test sees which stage answered from the documented `X-Viz-…` headers (docs/query, "What a query
// cost"). Rows leave the buffer when 4 MB have gathered or after ten minutes; the tests here gather
// the 4 MB (lib/storage.mjs), storage-soak.e2e.mjs waits the ten minutes. The published Iceberg
// tables, deletion from R2 and recovery cannot be reached through the public URL: those rows of the
// matrix (design/reviews/platform-2026-12/storage.md) were checked by hand.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { cleanup, eventually, http, loki, lokiPush, mint, ns, ok, otlp, prom, remoteWrite, runId, sleep, target } from '../lib/viz.mjs'
import { always, deliver, entriesOf, fillLogs, fillMetrics, fillTraces, hexOf, intoFiles, quietTime, read, samplesOf, traceOf, valueOf } from '../lib/storage.mjs'

after(cleanup)

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
let w // a write key
let r // a read key
before(async () => {
  ;[w, r] = (await Promise.all([mint(['write']), mint(['read'])])).map((k) => k.key)
})

/** Tests whose data must be yesterday's: near midnight the 24 hours back no longer reach it. */
const midnight = Math.floor(Date.now() / DAY) * DAY
const midnightInReach = Date.now() - midnight < DAY - 20 * MIN ? false : 'the last midnight UTC is about to leave the 24 h accept window; run again in half an hour'

test('STO-01 metric samples are exact, to the bit, in the buffer and again in files', async () => {
  // 20 series, one sample every 15 s over 50 minutes (so across an hour), and every awkward double on its own series.
  const step = 15_000
  const end = Math.floor((Date.now() - 10_000) / step) * step
  const times = Array.from({ length: 200 }, (_, i) => end - (199 - i) * step)
  const awkward = [0, -0, 5e-324, -5e-324, Number.MAX_VALUE, -Number.MAX_VALUE, Infinity, -Infinity, NaN, 0.1, 1 / 3, 2 ** 53, 1e-300, 123456789.123456789]
  const series = [
    ...Array.from({ length: 20 }, (_, s) => ({ labels: { __name__: 'e2e_sto_exact', run: runId, s: String(s) }, samples: times.map((t) => [t, valueOf(`${runId}|${s}|${t}`)]) })),
    ...awkward.map((v, i) => ({ labels: { __name__: 'e2e_sto_awkward', run: runId, i: String(i) }, samples: [[times[0], v], [times[199], v]] })),
  ]
  await deliver(() => remoteWrite(w, series), 204)
  const look = () => samplesOf(r, `e2e_sto_exact{run="${runId}"}`, 's', { at: end + 1_000 })
  const verify = async (got) => {
    assert.equal(got.series.size, 20)
    assert.equal(got.rows, 4_000, 'every sample once')
    for (const [s, m] of got.series) for (const t of times) assert.ok(Object.is(m.get(t), valueOf(`${runId}|${s}|${t}`)), `series ${s} at ${t}: ${m.get(t)}`)
    const odd = await samplesOf(r, `e2e_sto_awkward{run="${runId}"}`, 'i', { at: end + 1_000 })
    assert.equal(odd.rows, awkward.length * 2)
    for (const [i, m] of odd.series) for (const v of m.values()) assert.ok(Object.is(v, awkward[Number(i)]), `${awkward[Number(i)]} came back as ${v}`)
  }
  const { value: first } = await eventually('the samples', async () => { const g = await look(); return g.rows === 4_000 && g }, { within: 30_000 })
  assert.ok(first.buffered > 0, 'read from the buffer')
  await verify(first)
  await verify(await intoFiles('metric samples', (round) => fillMetrics(w, runId, round), always(look, (g) => g.rows, 4_000)))
})

test('STO-02 log lines are exact in the buffer and again in files: order, unicode, long lines, metadata, lines at one instant', async () => {
  const t0 = BigInt(ns(await quietTime('log lines', (t) => entriesOf(r, '{service_name=~"e2e-sto-.+"}', ns(t - MIN), ns(t + 5 * MIN)))))
  const line = (k, i) =>
    i === 5 ? ' ' : i === 7 ? `${'L'.repeat(60_000)}${hexOf(`${k}${i}`, 32)}` : i % 50 === 0 ? `${i} "quoted" \\back\\slash \t tab {"json":true} é漢字🙂` : `line ${i} ${hexOf(`${runId}${k}${i}`, 24)}`
  const streams = Array.from({ length: 3 }, (_, k) => ({
    stream: { service_name: `e2e-sto-${k}`, run: runId, level: k ? 'info' : 'error' },
    values: Array.from({ length: 1_000 }, (_, i) => [String(t0 + BigInt(i) * 250_000_123n + BigInt(k)), line(k, i), ...(i % 5 ? [] : [{ request_id: hexOf(`${k}${i}m`, 16) }])]),
  }))
  // Three different lines at one instant are three entries; the same line twice at one instant is one, as Loki stores it.
  streams.push({ stream: { service_name: 'e2e-sto-same', run: runId }, values: ['a', 'b', 'c', 'a'].map((l) => [String(t0), l]) })
  await deliver(() => lokiPush(w, streams), 204)
  const [from, to] = [t0 - 1n, t0 + 1_000n * 250_000_123n + 10n]
  const look = (k) => entriesOf(r, `{service_name="${k}", run="${runId}"}`, from, to)
  const verify = async () => {
    for (const s of streams) {
      const { entries } = await look(s.stream.service_name)
      const want = new Set(s.values.map(([ts, l]) => `${ts} ${l}`))
      assert.equal(entries.length, want.size, `${s.stream.service_name}: entries`)
      for (const e of entries) assert.ok(want.has(`${e.ts} ${e.line}`), `${s.stream.service_name}: ${e.ts} ${e.line.slice(0, 80)} was not sent`)
      const meta = new Map(s.values.filter((v) => v[2]).map(([ts, , m]) => [ts, m.request_id]))
      for (const e of entries) if (meta.has(e.ts)) assert.equal(e.labels.request_id, meta.get(e.ts))
    }
  }
  const { value: first } = await eventually('the lines', async () => { const g = await look('e2e-sto-0'); return g.entries.length === 1_000 && g }, { within: 30_000 })
  assert.ok(first.buffered > 0, 'read from the buffer')
  await verify()
  await intoFiles('log lines', (round) => fillLogs(w, runId, round), always(() => look('e2e-sto-0'), (g) => g.entries.length, 1_000))
  await intoFiles('log lines of the last stream', (round) => (round === 1 ? undefined : fillLogs(w, runId, `${round}b`)), () => look('e2e-sto-same'))
  await verify()
})

test('STO-03 spans are exact in the buffer and again in files: ids, nanoseconds, typed attributes, events, links, status', async () => {
  const search = (from, to, q) => read('/api/search', r, { q, limit: 200, start: Math.floor(from / 1000), end: Math.ceil(to / 1000) })
  const at = await quietTime('spans', (t) => search(t, t + MIN, '{}'))
  const t0 = BigInt(ns(at))
  const services = ['e2e-sto-trace-0', 'e2e-sto-trace-1']
  const traces = Array.from({ length: 40 }, (_, i) => ({
    id: hexOf(`${runId}/t${i}`, 32),
    spans: Array.from({ length: 1 + (i % 6) }, (_, j) => {
      const start = t0 + BigInt(i) * 1_000_000_007n + BigInt(j) * 1_003n
      return {
        service: services[(i + j) % 2],
        spanId: hexOf(`${runId}/s${i}/${j}`, 16),
        name: `op ${i % 7}/${j}`,
        start: String(start),
        end: String(start + BigInt(1 + i * j)),
        attrs: { run: runId, 'http.response.status_code': 200 + i, ratio: i / 16 + 0.03125, last: j === i % 6, text: `é ${hexOf(`${i}${j}`, 8)}` },
        events: j === 1 ? 1 : 0,
        links: j === 2 ? 1 : 0,
        error: (i + j) % 4 === 0,
      }
    }),
  }))
  const typed = (v) => (typeof v === 'string' ? { stringValue: v } : typeof v === 'boolean' ? { boolValue: v } : Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v })
  const byService = new Map()
  for (const t of traces) {
    for (const s of t.spans) {
      const span = { traceId: t.id, spanId: s.spanId, ...(s !== t.spans[0] ? { parentSpanId: t.spans[0].spanId } : {}), name: s.name, kind: 2, startTimeUnixNano: s.start, endTimeUnixNano: s.end, attributes: Object.entries(s.attrs).map(([key, v]) => ({ key, value: typed(v) })), status: s.error ? { code: 2, message: 'failed' } : {}, ...(s.events ? { events: [{ timeUnixNano: s.start, name: 'exception' }] } : {}), ...(s.links ? { links: [{ traceId: hexOf('l', 32), spanId: hexOf('l', 16) }] } : {}) }
      byService.set(s.service, [...(byService.get(s.service) ?? []), span])
    }
  }
  const payload = { resourceSpans: [...byService].map(([name, spans]) => ({ resource: { attributes: [{ key: 'service.name', value: { stringValue: name } }] }, scopeSpans: [{ spans }] })) }
  const sent = await deliver(() => otlp(w, 'traces', payload), 200)
  assert.ok(!sent.json?.partialSuccess, sent.text)
  const verify = async () => {
    for (const t of traces) {
      const got = await traceOf(r, t.id)
      assert.equal(got.rows, t.spans.length, `trace ${t.id}: spans`)
      for (const { spanId, ...want } of t.spans) assert.deepEqual(got.spans.get(spanId), { ...want, attrs: Object.fromEntries(Object.entries(want.attrs).map(([k, v]) => [k, String(v)])) })
    }
  }
  // A search over exactly these seconds says whether their spans are still in the buffer.
  const look = async () => {
    const got = await search(at, at + MIN, `{ span.run = "${runId}" }`)
    return { ...got, found: got.json.traces?.length ?? 0 }
  }
  const { value: first } = await eventually('the traces', async () => { const g = await look(); return g.found === 40 && g }, { within: 30_000 })
  assert.ok(first.buffered > 0, 'read from the buffer')
  await verify()
  await intoFiles('spans', (round) => fillTraces(w, runId, round, services), always(look, (g) => g.found, 40))
  await verify()
})

test('STO-04 late samples join what is already in files, a repeated request counts once, and a rewritten sample has its later value', async () => {
  const t0 = Math.floor((Date.now() - 40 * MIN) / 10_000) * 10_000
  const at = (i) => t0 + i * 10_000
  const batch = (v, from, to, step) => [{ labels: { __name__: 'e2e_sto_late', run: runId }, samples: Array.from({ length: Math.ceil((to - from) / step) }, (_, i) => from + i * step).map((i) => [at(i), valueOf(`${v}|${i}`)]) }]
  await deliver(() => remoteWrite(w, batch('first', 0, 100, 2)), 204)
  const look = () => samplesOf(r, `e2e_sto_late{run="${runId}"}`, 'run', { at: at(100) })
  await intoFiles('the first samples', (round) => fillMetrics(w, `${runId}late`, round), look)
  // The gaps between them arrive late; that request is then repeated whole; then ten of the first are rewritten.
  await deliver(() => remoteWrite(w, batch('late', 1, 100, 2)), 204)
  await deliver(() => remoteWrite(w, batch('late', 1, 100, 2)), 204)
  await deliver(() => remoteWrite(w, batch('rewritten', 0, 20, 2)), 204)
  const want = (i) => valueOf(`${i % 2 ? 'late' : i < 20 ? 'rewritten' : 'first'}|${i}`)
  const verify = (got) => {
    assert.equal(got.rows, 100, 'every time once')
    for (let i = 0; i < 100; i++) assert.equal(got.series.get(runId).get(at(i)), want(i), `sample ${i}`)
  }
  const { value } = await eventually('the late samples', async () => { const g = await look(); return g.rows === 100 && g }, { within: 30_000 })
  verify(value)
  assert.ok(value.buffered > 0 && value.files > 0, 'read from files and the buffer together')
  verify(await intoFiles('the late samples', (round) => fillMetrics(w, `${runId}late2`, round), always(look, (g) => g.rows, 100)))
})

test('STO-05 a repeated push of logs and a repeated export of spans count once', async () => {
  const t0 = BigInt(ns(Date.now() - 5 * HOUR))
  const streams = [{ stream: { service_name: 'e2e-sto-twice', run: runId }, values: Array.from({ length: 50 }, (_, i) => [String(t0 + BigInt(i)), `twice ${i}`]) }]
  const id = hexOf(`${runId}/twice`, 32)
  const spans = Array.from({ length: 5 }, (_, i) => ({ traceId: id, spanId: hexOf(`${id}${i}`, 16), name: `twice ${i}`, kind: 1, startTimeUnixNano: String(t0 + BigInt(i)), endTimeUnixNano: String(t0 + 10n) }))
  const payload = { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'e2e-sto-twice' } }] }, scopeSpans: [{ spans }] }] }
  for (let i = 0; i < 2; i++) {
    await deliver(() => lokiPush(w, streams), 204)
    await deliver(() => otlp(w, 'traces', payload), 200)
  }
  // The same spans in another request (an SDK's own retry through another collector) are still the same spans.
  await deliver(() => otlp(w, 'traces', { resourceSpans: [{ ...payload.resourceSpans[0], scopeSpans: [{ spans: spans.slice(0, 2) }] }] }), 200)
  await eventually('both', async () => (await traceOf(r, id)).rows > 0 && (await entriesOf(r, `{run="${runId}", service_name="e2e-sto-twice"}`, t0, t0 + 100n)).entries.length > 0, { within: 30_000 })
  assert.equal((await entriesOf(r, `{run="${runId}", service_name="e2e-sto-twice"}`, t0, t0 + 100n)).entries.length, 50)
  const counted = await loki.get(r, 'query', { query: `sum(count_over_time({run="${runId}", service_name="e2e-sto-twice"}[1m]))`, time: String(t0 + 1_000_000n) })
  assert.equal(counted.result[0].value[1], '50')
  assert.equal((await traceOf(r, id)).rows, 5)
})

test('STO-06 the last nanosecond of a day and the first of the next each belong to their own day', { skip: midnightInReach }, async () => {
  const m = BigInt(midnight) * 1_000_000n
  const values = [[m - 1n, 'last of the old day'], [m, 'first of the new day']]
  await deliver(() => lokiPush(w, [{ stream: { service_name: 'e2e-sto-midnight', run: runId }, values: values.map(([t, l]) => [String(t), l]) }]), 204)
  const id = hexOf(`${runId}/midnight`, 32)
  const spans = values.map(([t, name], i) => ({ traceId: id, spanId: hexOf(`${id}${i}`, 16), name, kind: 1, startTimeUnixNano: String(t), endTimeUnixNano: String(t + 5n) }))
  await deliver(() => otlp(w, 'traces', { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'e2e-sto-midnight' } }] }, scopeSpans: [{ spans }] }] }), 200)
  const sel = `{service_name="e2e-sto-midnight", run="${runId}"}`
  await eventually('the lines', async () => (await entriesOf(r, sel, m - 10n, m + 10n)).entries.length === 2, { within: 30_000 })
  // Loki's ranges include their start and leave out their end.
  assert.deepEqual((await entriesOf(r, sel, m - 1_000_000n, m)).entries.map((e) => e.line), ['last of the old day'])
  assert.deepEqual((await entriesOf(r, sel, m, m + 1_000_000n)).entries.map((e) => e.line), ['first of the new day'])
  const { value: got } = await eventually('the trace', async () => { const t = await traceOf(r, id); return t.rows === 2 && t }, { within: 30_000 })
  assert.deepEqual([...got.spans.values()].map((s) => [s.start, s.name]).sort(), values.map(([t, l]) => [String(t), l]))
})

test('STO-07 one very large request of samples is stored whole: 400,000 samples of one series', async () => {
  const n = 400_000
  const t0 = Date.now() - 50 * MIN
  await deliver(() => remoteWrite(w, [{ labels: { __name__: 'e2e_sto_big', run: runId }, samples: Array.from({ length: n }, (_, i) => [t0 + i * 6, i]) }]), 204)
  const at = (t0 + n * 6) / 1000
  const value = async (f) => Number((await prom.query(r, `${f}(e2e_sto_big{run="${runId}"}[1h])`, { time: at })).result[0]?.value[1])
  await eventually('the samples', async () => (await value('count_over_time')) > 0, { within: 30_000 })
  assert.equal(await value('count_over_time'), n)
  assert.equal(await value('sum_over_time'), (n * (n - 1)) / 2)
  assert.equal(await value('max_over_time'), n - 1)
})

test('STO-08 one very large push of logs is stored whole: 30,000 lines, 6 MB', async () => {
  const n = 30_000
  const t0 = BigInt(ns(Date.now() - 4 * HOUR))
  const values = Array.from({ length: n }, (_, i) => [String(t0 + BigInt(i) * 1_000n), `${String(i).padStart(6, '0')} ${'x'.repeat(190)}`])
  await deliver(() => lokiPush(w, [{ stream: { service_name: 'e2e-sto-big', run: runId }, values }]), 204)
  // A range (t − 1m, t] leaves out its start, as in Loki, so it ends a second after the last line.
  const q = async (expr) => Number((await loki.get(r, 'query', { query: `sum(${expr}({service_name="e2e-sto-big", run="${runId}"}[1m]))`, time: String(t0 + 1_000_000_000n) })).result[0]?.value[1])
  await eventually('the lines', async () => (await q('count_over_time')) > 0, { within: 30_000 })
  assert.equal(await q('count_over_time'), n)
  assert.equal(await q('bytes_over_time'), n * 197)
})

test('STO-09 many series with a few samples each: 2,000 series are all there, each with its own value', async () => {
  const t = Date.now() - 5 * MIN
  for (let part = 0; part < 4; part++) {
    await deliver(() => remoteWrite(w, Array.from({ length: 500 }, (_, i) => ({ labels: { __name__: 'e2e_sto_many', run: runId, n: String(part * 500 + i), team: `t${i % 37}` }, samples: [[t, valueOf(`${part * 500 + i}a`)], [t + 1_000, valueOf(`${part * 500 + i}b`)]] }))), 204)
  }
  const { value } = await eventually('the series', async () => { const g = await samplesOf(r, `e2e_sto_many{run="${runId}"}`, 'n', { at: t + 2_000, hours: 1 }); return g.series.size === 2_000 && g }, { within: 30_000 })
  for (const [n, m] of value.series) assert.deepEqual([...m.values()], [valueOf(`${n}a`), valueOf(`${n}b`)])
})

test('STO-10 a sender with a wrong clock is told so: samples outside the accept window are refused with the reason, and the rest of the request is stored', async () => {
  const now = Date.now()
  const one = (x, t) => ({ labels: { __name__: 'e2e_sto_clock', run: runId, x }, samples: [[t, 1]] })
  const refused = { epoch: 0, 'seconds sent as milliseconds': Math.floor(now / 1000), 'two hours back': now - 2 * HOUR, 'ten minutes ahead': now + 10 * MIN, 'year 9999': 253_402_300_799_999 }
  for (const [x, t] of Object.entries(refused)) {
    const res = await deliver(() => remoteWrite(w, [one('good', now - 1_000), one(x, t)]), 400)
    assert.match(res.text, t > now ? /1 timestamp too far in the future/ : /1 timestamp older than the accept window/, x)
    assert.match(res.text, /1 written/, x)
  }
  await deliver(() => remoteWrite(w, [one('55 minutes back', now - 55 * MIN), one('4 minutes ahead', now + 4 * MIN)]), 204)
  // A sample ahead of the clock is there when its time comes, not before.
  const names = async (time) => (await prom.query(r, `e2e_sto_clock{run="${runId}"}`, { time })).result.map((s) => s.metric.x)
  await eventually('the good sample', async () => (await names(now / 1000)).includes('good'), { within: 30_000 })
  assert.deepEqual(await names(now / 1000), ['good'])
  assert.deepEqual((await names((now + 4 * MIN) / 1000)).sort(), ['4 minutes ahead', 'good'])
  assert.deepEqual(await names((now - 54 * MIN) / 1000), ['55 minutes back'])
})

test('STO-11 logs and spans of a wrong clock are refused with the reason; a log record without a time uses its observed time; a span that ends before it starts is kept', async () => {
  const now = Date.now()
  const push = (t) => deliver(() => lokiPush(w, [{ stream: { service_name: 'e2e-sto-clock', run: runId }, values: [[t, 'x']] }]), 204, 400)
  for (const t of ['0', String(now), ns(now - DAY - HOUR)]) assert.match((await push(t)).text, /older than the accept window/, t)
  assert.match((await push(ns(now + 10 * MIN))).text, /too far in the future/)
  assert.equal((await push(ns(now - DAY + 30 * MIN))).status, 204, 'within 24 hours')
  const records = [{ timeUnixNano: '0', observedTimeUnixNano: ns(now), body: { stringValue: `observed ${runId}` } }, { body: { stringValue: 'no time at all' } }]
  const logs = await deliver(() => otlp(w, 'logs', { resourceLogs: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'e2e-sto-observed' } }] }, scopeLogs: [{ logRecords: records }] }] }), 200)
  assert.equal(String(logs.json.partialSuccess.rejectedLogRecords), '1')
  await eventually('the record at its observed time', async () => (await entriesOf(r, `{service_name="e2e-sto-observed"} |= "${runId}"`, ns(now), BigInt(ns(now)) + 1n)).entries.length === 1, { within: 30_000 })
  const span = (name, start, end) => ({ traceId: hexOf(`${runId}/clock/${name}`, 32), spanId: hexOf(name, 16), name, kind: 1, startTimeUnixNano: start, endTimeUnixNano: end })
  const send = (...spans) => deliver(() => otlp(w, 'traces', { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'e2e-sto-clock' } }] }, scopeSpans: [{ spans }] }] }), 200)
  const traces = await send(span('epoch', '0', '1'), span('backwards', ns(now), ns(now - 5)))
  assert.equal(String(traces.json.partialSuccess.rejectedSpans), '1')
  assert.match(traces.json.partialSuccess.errorMessage, /older than the accept window/)
  // In a request of its own: one that spans 23 hours would keep STO-03 from finding a quiet hour.
  assert.ok(!(await send(span('23 hours', ns(now - 23 * HOUR), ns(now)))).json?.partialSuccess)
  const { value: back } = await eventually('the span that ends before it starts', async () => { const t = await traceOf(r, hexOf(`${runId}/clock/backwards`, 32)); return t.rows === 1 && t }, { within: 30_000 })
  const [b] = back.spans.values()
  assert.deepEqual([b.start, b.end, b.attrs['viz.clamped_end']], [ns(now), ns(now), 'true'])
  const [long] = (await traceOf(r, hexOf(`${runId}/clock/23 hours`, 32))).spans.values()
  assert.deepEqual([long.start, long.end], [ns(now - 23 * HOUR), ns(now)])
})

test('STO-13 rows stay exact while the files that hold them are merged into fewer', async (t) => {
  // Every round adds five rows and fills the buffer, so every write to files leaves one more that holds
  // some of them. A merge, which nothing outside announces, is seen as a query that reads fewer files.
  const at = Date.now() - 20 * MIN
  const lineAt = BigInt(ns(Date.now() - 2 * MIN))
  const id = hexOf(`${runId}/merge`, 32)
  const five = (round) => Array.from({ length: 5 }, (_, i) => (round - 1) * 5 + i)
  const value = (i) => valueOf(`${runId}/merge/${i}`)
  const signals = {
    samples: {
      send: (round) => remoteWrite(w, [{ labels: { __name__: 'e2e_sto_merge', run: runId }, samples: five(round).map((i) => [at + i * 1000, value(i)]) }]),
      fill: (round) => fillMetrics(w, `${runId}merge`, round),
      look: async () => {
        const g = await samplesOf(r, `e2e_sto_merge{run="${runId}"}`, 'run', { at: at + 10 * MIN, hours: 1 })
        const m = g.series.get(runId) ?? new Map()
        return { ...g, right: [...m].filter(([time, v]) => v === value((time - at) / 1000)).length }
      },
    },
    'log lines': {
      send: (round) => lokiPush(w, [{ stream: { service_name: 'e2e-sto-merge', run: runId }, values: five(round).map((i) => [String(lineAt + BigInt(i)), `line ${i} ${value(i)}`]) }]),
      fill: (round) => fillLogs(w, `${runId}merge`, round),
      look: async () => {
        const g = await entriesOf(r, `{service_name="e2e-sto-merge", run="${runId}"}`, lineAt, lineAt + 1_000n)
        return { ...g, rows: g.entries.length, right: g.entries.filter((e) => e.line === `line ${BigInt(e.ts) - lineAt} ${value(Number(BigInt(e.ts) - lineAt))}`).length }
      },
    },
    spans: {
      send: (round) => otlp(w, 'traces', { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'e2e-sto-merge' } }] }, scopeSpans: [{ spans: five(round).map((i) => ({ traceId: id, spanId: hexOf(`${id}${i}`, 16), name: `span ${i} ${value(i)}`, kind: 1, startTimeUnixNano: String(lineAt + BigInt(i)), endTimeUnixNano: String(lineAt + BigInt(i) + 7n) })) }] }] }),
      fill: (round) => fillTraces(w, `${runId}merge`, round, ['e2e-sto-merge']),
      look: async () => {
        const g = await traceOf(r, id)
        return { ...g, right: [...g.spans].filter(([spanId, s]) => { const i = Number(BigInt(s.start) - lineAt); return spanId === hexOf(`${id}${i}`, 16) && s.name === `span ${i} ${value(i)}` && s.end === String(BigInt(s.start) + 7n) }).length }
      },
    },
  }
  await Promise.all(
    Object.entries(signals).map(async ([what, { send, fill, look }]) => {
      let most = 0
      let answers = 0
      for (let round = 1; round <= 10; round++) {
        await deliver(() => send(round), 200, 204)
        await eventually(`the ${what} of round ${round}`, async () => (await look()).rows === round * 5, { within: 30_000, every: 300 })
        await fill(round)
        for (const until = Date.now() + 7_000; Date.now() < until; await sleep(300)) {
          const g = await look()
          answers++
          assert.deepEqual([g.rows, g.right], [round * 5, round * 5], `${what}: rows and right rows in round ${round} (${g.files} files read, ${most} before)`)
          most = Math.max(most, g.files)
          if (g.files <= most - 2) return t.diagnostic(`${what}: ${most} files became ${g.files} in round ${round}; ${answers} answers, all exact`)
        }
      }
      assert.fail(`${what}: no merge in ten rounds (${most} files read at most)`)
    }),
  )
})

// ───────────────────────── retention ─────────────────────────
//
// Dry runs only, and the helper sees to it: a real change could delete the history of whatever tenant
// these run against. What happens after a real one was measured by hand (STO-16 of the matrix).

const setting = async () => ok(await http('GET', '/api/v1/control/settings/retention', { key: target().owner }), 200).json
const tryOut = (json, key = target().owner) => http('PUT', '/api/v1/control/settings/retention', { key, json: { ...json, dryRun: true } })
/** What is kept now, in days: the stored policy, and 30 for a signal it does not name (docs/control, "Retention"). */
const inForce = ({ value }) => ({ metric_samples_days: 30, log_days: 30, trace_days: 30, ...value })

test('STO-14 shortening retention is refused until it is confirmed, names what would be shortened, and a dry run changes nothing', async (t) => {
  const was = await setting()
  const now = inForce(was)
  const [metrics, logs] = [now.metric_samples_days, now.log_days]
  if (metrics < 2 || logs < 2) return t.skip('this tenant keeps metrics or logs for one day, and there is nothing shorter')
  const shorter = { ...now, metric_samples_days: metrics - 1, log_days: logs - 1 }
  const refused = ok(await tryOut({ value: shorter }), 422).json
  assert.equal(refused.code, 'confirmation-required')
  assert.deepEqual(refused.shortened, ['metric_samples_days', 'log_days'])
  assert.ok(refused.detail.includes(`metric_samples_days: ${metrics} → ${metrics - 1}, log_days: ${logs} → ${logs - 1}`), refused.detail)
  assert.match(refused.detail, /deleted for good/)
  const tried = ok(await tryOut({ value: shorter, confirmShorter: true }), 200).json
  assert.equal(tried.dryRun, true)
  assert.deepEqual(tried.value, shorter)
  for (const days of [0, -1, 1.5, '30', 3_651]) assert.equal((await tryOut({ value: { metric_samples_days: days }, confirmShorter: true })).status, 422, `${days} days`)
  assert.deepEqual(await setting(), was, 'the setting, its version and who set it are as before')
})

test('STO-15 only an admin key changes retention, and a stale version is refused', async () => {
  const value = { metric_samples_days: 30 }
  for (const key of [w, r]) assert.equal((await tryOut({ value }, key)).status, 403)
  const { version } = await setting()
  const stale = ok(await tryOut({ value, version: version + 1, confirmShorter: true }), 409)
  assert.equal(stale.json.code, 'stale-version')
})

test('STO-17 a retention for rollups is not accepted while no rollups are made', { todo: 'STO-F2: metric_5m_days and metric_1h_days are documented and accepted, and nothing keeps what they promise' }, async () => {
  const res = await tryOut({ value: { metric_samples_days: 30, metric_5m_days: 90, metric_1h_days: 365 }, confirmShorter: true })
  assert.equal(res.status, 422, 'refused, or built')
})

test('STO-18 the effective retention names every signal, logs and traces too', { todo: 'STO-F7: a policy that names metrics alone is shown without the 30 days that logs and traces get' }, async () => {
  const { effective } = ok(await tryOut({ value: { metric_samples_days: 40 }, confirmShorter: true }), 200).json
  assert.deepEqual([effective.metric_samples_days, effective.log_days, effective.trace_days], [40, 30, 30])
})

test('STO-19 a range that starts before retention is answered with what is kept, not refused', async () => {
  const now = Date.now()
  await deliver(() => remoteWrite(w, [{ labels: { __name__: 'e2e_sto_edge', run: runId }, samples: [[now - 1_000, 42]] }]), 204)
  await deliver(() => lokiPush(w, [{ stream: { service_name: 'e2e-sto-edge', run: runId }, values: [[ns(now - 1_000), 'edge']] }]), 204)
  const from = now - ((await setting()).effective.metric_samples_days + 10) * DAY
  const { value: matrix } = await eventually('the sample', async () => { const m = (await prom.range(r, `e2e_sto_edge{run="${runId}"}`, { start: from / 1000, end: now / 1000, step: 3_600 })).result; return m.length && m }, { within: 30_000 })
  assert.deepEqual(matrix.map((s) => s.values.map(([, v]) => v)), [['42']], 'one series, one step')
  const lines = await eventually('the line', async () => { const g = await entriesOf(r, `{service_name="e2e-sto-edge", run="${runId}"}`, ns(from), ns(now)); return g.entries.length && g.entries }, { within: 30_000 })
  assert.deepEqual(lines.value.map((e) => e.line), ['edge'])
})

test('STO-20 the documentation says how a tenant reads its own Iceberg tables', { todo: 'STO-F3: the public documentation does not mention them, and there is no way to' }, async () => {
  const index = ok(await http('GET', '/llms.txt'), 200).text
  const paths = [...new Set([...index.matchAll(/\]\(https?:\/\/[^/)]+(\/docs[^)]*\.md)\)/g)].map((m) => m[1]))]
  assert.ok(paths.length >= 10, `${paths.length} pages`)
  const found = []
  for (const p of paths) if (/iceberg|parquet/i.test(ok(await http('GET', p), 200).text)) found.push(p)
  assert.ok(found.length > 0, `none of the ${paths.length} documentation pages mentions them`)
})
