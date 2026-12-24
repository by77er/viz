// The data the query suite asks about: one small shop, written once per run and small enough that
// every right answer can be worked out from the numbers in this file. All of it lies between 50 and
// 10 minutes ago, so no answer moves while the suite runs. Everything is told apart by `runId`:
// the label `run` on metrics and logs, the service names on traces.
import { createHash } from 'node:crypto'
import { attrs, http, lokiPush, ns, ok, otlp, runId } from './viz.mjs'

export const TICK = 15_000
export const TICKS = 160
/** The first sample's time, on a whole minute. */
export const T0 = Math.floor(Date.now() / 60_000) * 60_000 - 50 * 60_000
/** Tick `n` in milliseconds, and in the seconds Prometheus' API takes. */
export const at = (n) => T0 + n * TICK
export const sec = (n) => at(n) / 1000

// ───────────────────────── metrics ─────────────────────────

/** A value that is written as Prometheus' stale marker: the series ended here. */
export const STALE = Symbol('stale')

/**
 * Remote Write 1.0, like `remoteWrite` in viz.mjs, for samples that may be `STALE`. A stale marker is
 * one particular NaN (0x7ff0000000000002) and JavaScript does not keep a NaN's bits in a number.
 */
function writeRequest(series) {
  const varint = (n) => { const out = []; let v = n; while (v > 127) { out.push((v % 128) | 128); v = Math.floor(v / 128) } out.push(v); return Buffer.from(out) }
  const field = (k, ...parts) => { const b = Buffer.concat(parts); return Buffer.concat([Buffer.from([(k << 3) | 2]), varint(b.length), b]) }
  const text = (k, s) => field(k, Buffer.from(String(s)))
  const sample = ([t, v]) => { const b = Buffer.alloc(9); b[0] = 9; if (v === STALE) b.writeBigUInt64LE(0x7ff0000000000002n, 1); else b.writeDoubleLE(v, 1); return field(2, b, Buffer.from([16]), varint(t)) }
  const raw = Buffer.concat(series.map((s) => field(1, ...Object.keys(s.labels).sort().map((n) => field(1, text(1, n), text(2, s.labels[n]))), ...s.samples.map(sample))))
  const blocks = [varint(raw.length)] // snappy, stored: a length and literal blocks
  for (let i = 0; i < raw.length; i += 60) { const b = raw.subarray(i, i + 60); blocks.push(Buffer.from([(b.length - 1) << 2]), b) }
  return Buffer.concat(blocks)
}
export const writeSeries = (key, series) =>
  http('POST', '/api/v1/write', { key, body: writeRequest(series), headers: { 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'snappy', 'X-Prometheus-Remote-Write-Version': '0.1.0' } })

const series = (name, labels, value) => {
  const samples = []
  for (let n = 0; n < TICKS; n++) { const v = value(n); if (v !== undefined) samples.push([at(n), v]) }
  return { labels: { __name__: name, run: runId, ...labels }, samples }
}

/**
 * The metrics, one sample every 15 s.
 * - `qry_requests_total`: per tick, instance a adds 5 (code 200) and 1 (code 500) on /cart, b adds 3
 *   on /cart and 2 on /pay. Instance a restarts at tick 100: its counters start again from 0.
 * - `qry_up`: instance a is down at ticks 100 and 101. `qry_build_info`: a runs 1.5.0 from tick 100.
 * - `qry_temp`: the hall climbs from 20 to 29 and starts again, the lab is always 30 and says nothing
 *   from tick 60 to 89.
 * - `qry_latency_seconds`: per tick ten requests, 6 within 0.1 s, 3 within 0.5 s, 1 within 1 s, 3 s in all.
 * - `qry_pod_ready`: p-1 and p-2 end at tick 59, p-1 with a stale marker at 60; p-3 starts at 50.
 * - `qry_wide`: 120 series with one sample at tick 150, `i` as the value.
 */
export const METRICS = [
  series('qry_requests_total', { instance: 'a', route: '/cart', code: '200' }, (n) => (n < 100 ? 1000 + 5 * n : 5 * (n - 100))),
  series('qry_requests_total', { instance: 'a', route: '/cart', code: '500' }, (n) => (n < 100 ? 40 + n : n - 100)),
  series('qry_requests_total', { instance: 'b', route: '/cart', code: '200' }, (n) => 500 + 3 * n),
  series('qry_requests_total', { instance: 'b', route: '/pay', code: '200' }, (n) => 10 + 2 * n),
  series('qry_up', { instance: 'a' }, (n) => (n === 100 || n === 101 ? 0 : 1)),
  series('qry_up', { instance: 'b' }, () => 1),
  series('qry_build_info', { instance: 'a', version: '1.4.0' }, (n) => (n < 100 ? 1 : n === 100 ? STALE : undefined)),
  series('qry_build_info', { instance: 'a', version: '1.5.0' }, (n) => (n < 100 ? undefined : 1)),
  series('qry_build_info', { instance: 'b', version: '1.4.0' }, () => 1),
  series('qry_temp', { room: 'hall' }, (n) => 20 + (n % 10)),
  series('qry_temp', { room: 'lab' }, (n) => (n < 60 || n >= 90 ? 30 : undefined)),
  ...[['0.1', 6], ['0.5', 9], ['1', 10], ['+Inf', 10]].map(([le, k]) => series('qry_latency_seconds_bucket', { le }, (n) => 700 + k * n)),
  series('qry_latency_seconds_sum', {}, (n) => 90 + 3 * n),
  series('qry_latency_seconds_count', {}, (n) => 700 + 10 * n),
  series('qry_pod_ready', { pod: 'p-1' }, (n) => (n < 60 ? 1 : n === 60 ? STALE : undefined)),
  series('qry_pod_ready', { pod: 'p-2' }, (n) => (n < 60 ? 1 : undefined)),
  series('qry_pod_ready', { pod: 'p-3' }, (n) => (n >= 50 ? 1 : undefined)),
  ...Array.from({ length: 120 }, (_, i) => ({ labels: { __name__: 'qry_wide', run: runId, i: String(i) }, samples: [[at(150), i]] })),
]

/** `{a="1",…}` answers as `[[labels without run, value], …]`, sorted, so that they can be compared whole. */
export const vector = (d) =>
  d.result.map(({ metric: { run, ...m }, value }) => [m, value[1]]).sort((x, y) => (JSON.stringify(x[0]) < JSON.stringify(y[0]) ? -1 : 1))
/** Equal to 1 part in 10^12: PromQL's arithmetic is IEEE 754, and the order of a sum is not specified. */
export const near = (got, want) => Math.abs(Number(got) - want) <= Math.abs(want) * 1e-12

// ───────────────────────── logs ─────────────────────────

const hash = (s, n) => createHash('sha256').update(`${runId}/${s}`).digest('hex').slice(0, n)
/** A stable trace id for this run. */
export const traceId = (i) => hash(`trace ${i}`, 32)
export const spanId = (i, j) => hash(`span ${i} ${j}`, 16)

export const LINES = 240
/** Line `k` of the shop, in nanoseconds: every 10 s, and `k` nanoseconds past, so that precision shows. */
export const lineNs = (k) => `${BigInt(T0 + k * 10_000) * 1_000_000n + BigInt(k)}`
/** The shop's lines: every 10th an error (status 500, with a trace id beside it), every 10th + 1 a warning. */
export const line = (k) => {
  const level = k % 10 === 0 ? 'error' : k % 10 === 1 ? 'warn' : 'info'
  return { level, method: k % 3 ? 'GET' : 'POST', path: k % 2 ? '/pay' : '/cart', status: level === 'error' ? 500 : 200, ms: k % 100 }
}
/** The stock keeper's lines, in logfmt, one a minute: 100 ms + k, k KiB. */
export const STOCK = 40
const stockLine = (k) => `level=info took=${100 + k}ms size=${k}KiB msg="row ${k} read" table=stock`

async function writeLogs(key, back) {
  const all = Array.from({ length: LINES }, (_, k) => k), earlier = (t) => `${BigInt(t) - BigInt(back) * 1_000_000n}`
  ok(await lokiPush(key, [
    { stream: { app: 'qry-shop', env: 'prod', run: runId }, values: all.map((k) => [earlier(lineNs(k)), JSON.stringify(line(k)), k % 10 === 0 ? { trace_id: traceId((k / 10) % 8) } : {}]) },
    { stream: { app: 'qry-stock', env: 'test', run: runId }, values: Array.from({ length: STOCK }, (_, k) => [earlier(ns(T0 + k * 60_000)), stockLine(k)]) },
    { stream: { app: 'qry-raw', env: 'test', run: runId }, values: [[earlier(ns(T0)), '{"level":"info","n":1}'], [earlier(ns(T0 + 1000)), '{"level":"error","n":2'], [earlier(ns(T0 + 2000)), 'plain words, no JSON']] },
  ]), 204)
}

// ───────────────────────── traces ─────────────────────────

export const TRACES = 8
export const WEB = `web-${runId}`
export const SHOP = `shop-${runId}`
/** When trace `i` starts: one a minute, from minute 5. */
export const traceAt = (i) => T0 + (5 + i) * 60_000 + 250
export const traceMs = (i) => 200 + 100 * i
export const failed = (i) => i % 4 === 3

/**
 * Trace `i`, five spans: web answers GET /cart (200 + 100·i ms) and calls the shop, which reserves
 * `items` = i at `price` = i + 0.5 and asks its database twice. Traces 3 and 7 fail: the page is a 500,
 * and the reservation has an error status and an exception. Each trace links to the one before it.
 */
function spansOf(i, back) {
  const t = traceAt(i) - back, id = traceId(i)
  const span = (j, parent, name, kind, from, ms, a, more = {}) => ({ traceId: id, spanId: spanId(i, j), ...(parent === null ? {} : { parentSpanId: spanId(i, parent) }), name, kind, startTimeUnixNano: ns(t + from), endTimeUnixNano: ns(t + from + ms), attributes: attrs(a), ...more })
  return {
    web: [
      span(0, null, 'GET /cart', 2, 0, traceMs(i), { 'http.request.method': 'GET', 'http.route': '/cart', 'http.response.status_code': failed(i) ? 500 : 200 }, i ? { links: [{ traceId: traceId(i - 1), spanId: spanId(i - 1, 0), attributes: attrs({ why: 'follows' }) }] } : {}),
      span(1, 0, 'call shop', 3, 10, 100, { 'server.address': 'shop' }),
    ],
    shop: [
      span(2, 1, 'reserve', 2, 20, 80, { items: i, price: i + 0.5, gift: i % 2 === 0 }, failed(i) ? { status: { code: 2, message: 'out of stock' }, events: [{ timeUnixNano: ns(t + 90), name: 'exception', attributes: attrs({ 'exception.type': 'OutOfStock', 'exception.message': `item ${i}` }) }] } : {}),
      span(3, 2, 'SELECT stock', 3, 30, 20, { 'db.system.name': 'postgresql' }),
      span(4, 2, 'UPDATE stock', 3, 55, 30, { 'db.system.name': 'postgresql' }),
    ],
  }
}
async function writeTraces(key, back) {
  const all = Array.from({ length: TRACES }, (_, i) => spansOf(i, back))
  const of = (service, spans) => ({ resource: { attributes: attrs({ 'service.name': service, 'deployment.environment.name': 'prod' }) }, scopeSpans: [{ scope: { name: 'qry', version: '1.0' }, spans }] })
  ok(await otlp(key, 'traces', { resourceSpans: [of(WEB, all.flatMap((t) => t.web)), of(SHOP, all.flatMap((t) => t.shop))] }), 200)
}

/**
 * Writes all of it. A write is answered once it is durable, so what follows may be asked for at once.
 * `back`: the lines and the traces lie this many milliseconds earlier than `lineNs` and `traceAt` say.
 */
export async function writeShop(key, { back = 0 } = {}) {
  await Promise.all([(async () => ok(await writeSeries(key, METRICS), 204))(), writeLogs(key, back), writeTraces(key, back)])
}

// ───────────────────────── an ordinary service's volume ─────────────────────────

/** A window of one hour that ended seven hours ago, away from everything else. */
export const BUSY = { start: Math.floor(Date.now() / 3_600_000 - 8) * 3600, get end() { return this.start + 3600 } }

/** One hour of a service that logs ten lines a second: 36,000 short lines. */
export async function writeBusyLogs(key) {
  const t = BigInt(BUSY.start) * 1_000_000_000n
  for (let from = 0; from < 36_000; from += 12_000) {
    ok(await lokiPush(key, [{ stream: { app: 'qry-busy', run: runId }, values: Array.from({ length: 12_000 }, (_, k) => [`${t + BigInt(from + k) * 100_000_000n}`, `level=${(from + k) % 10 ? 'info' : 'error'} n=${from + k}`]) }]), 204)
  }
}

/** Forty minutes of a service that logs one JSON line a second from T0: 2,400 lines, no two alike, a trace id beside each. */
export async function writeSecondLogs(key) {
  const level = (k) => (k % 10 === 0 ? 'error' : k % 10 === 1 ? 'warn' : 'info')
  ok(await lokiPush(key, [{ stream: { app: 'qry-second', run: runId }, values: Array.from({ length: 2400 }, (_, k) => [ns(T0 + k * 1000), JSON.stringify({ level: level(k), n: k }), { trace_id: hash(`second ${k}`, 32) }]) }]), 204)
}

/** One hour of a service that takes two requests a second, five spans each: 36,000 spans. */
export async function writeBusyTraces(key) {
  for (let from = 0; from < 7200; from += 1800) {
    const spans = []
    for (let i = from; i < from + 1800; i++) {
      const t = BUSY.start * 1000 + i * 500, id = hash(`busy ${i}`, 32)
      for (let j = 0; j < 5; j++) spans.push({ traceId: id, spanId: hash(`busy ${i} ${j}`, 16), ...(j ? { parentSpanId: hash(`busy ${i} 0`, 16) } : {}), name: j ? 'step' : 'GET /', kind: j ? 1 : 2, startTimeUnixNano: ns(t + j), endTimeUnixNano: ns(t + j + 5), ...(i % 720 === 0 && j === 4 ? { status: { code: 2 } } : {}) })
    }
    ok(await otlp(key, 'traces', { resourceSpans: [{ resource: { attributes: attrs({ 'service.name': `busy-${runId}` }) }, scopeSpans: [{ spans }] }] }, { gzip: true }), 200)
  }
}
