// The load a small company makes, from inside Cloudflare: each client is its own Durable Object
// (`Client`), so none shares another's connections, and each talks to the deployment's public URL as
// any sender or browser does. The driver (driver.mjs) starts the clients and collects what they saw;
// nothing passes through it.
//
// Every request needs the `x-key` header (LOAD_KEY, a secret made at deploy time). TARGET (the
// deployment's origin) and DATA_KEY (a key with the write and read scopes) are secrets too; none is
// ever returned. A client runs on its own alarm, in segments of at most four minutes, until the end of
// its plan, and never past DEADLINE.
//
// Kinds of client (`plan.kind`, `plan.index`):
//   metrics   an agent scraping 5,000 series every 15 s: three Remote Write requests, sent at once
//   logs      a host shipping 100 KB of lines a second: one request a second, Loki push or OTLP
//   traces    a service sending 50 spans a second: one OTLP request a second
//   viewer    a person with a dashboard of twelve panels open, refreshed every 15 s
// Senders behave as real ones: a 429 or 5xx is sent again, the same bytes, after its Retry-After.
import { DurableObject } from 'cloudflare:workers'
import snappy from 'snappyjs'
import { Pb, lcg32, logsProto, lokiProto, tracesProto } from '../../../spikes/s10-signals-trial/load/bodies.mjs'

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)))
const enc = new TextEncoder()
const SEGMENT_MS = 240_000

async function sameSecret(a, b) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', enc.encode(s))))
  return crypto.subtle.timingSafeEqual(x, y)
}

export default {
  async fetch(req, env) {
    if (!(Date.now() < Date.parse(env.DEADLINE))) return json({ error: `past the deadline ${env.DEADLINE}` }, 410)
    if (!env.LOAD_KEY || !(await sameSecret(req.headers.get('x-key') ?? '', env.LOAD_KEY))) return new Response('not found', { status: 404 })
    const op = await req.json()
    if (op.op === 'probe') {
      const r = await fetch(`${env.TARGET}/healthz`)
      return json({ status: r.status, body: (await r.text()).slice(0, 300) })
    }
    const stub = env.CLIENT.get(env.CLIENT.idFromName(op.client))
    if (op.op === 'start') return json(await stub.start(op.plan))
    if (op.op === 'stop') return json(await stub.stop())
    if (op.op === 'result') return json(await stub.result())
    return json({ error: 'op: probe, start, stop or result' }, 400)
  },
}

// ───────────────────────── bodies ─────────────────────────

/** The 5,000 series of agent `a`: what a scrape of one small service's hosts looks like. */
export function seriesOf(run, a) {
  const out = []
  const add = (labels) => out.push({ run, agent: `a${a}`, ...labels })
  const service = `svc-${a}`
  for (let i = 0; i < 10; i++) for (let r = 0; r < 20; r++) for (const status of ['200', '201', '204', '301', '400', '401', '404', '429', '500', '503']) add({ __name__: 'http_requests_total', service, instance: `10.${a}.0.${i}:9090`, method: 'GET', route: `/api/v1/resource/${r}`, status })
  for (let i = 0; i < 10; i++) for (let r = 0; r < 20; r++) for (const le of ['0.005', '0.01', '0.05', '0.1', '0.25', '0.5', '1', '2.5', '10', '+Inf']) add({ __name__: 'http_request_duration_seconds_bucket', service, instance: `10.${a}.0.${i}:9090`, route: `/api/v1/resource/${r}`, le })
  for (let i = 0; i < 10; i++) for (let c = 0; c < 10; c++) for (const mode of ['idle', 'user', 'system', 'iowait', 'steal']) add({ __name__: 'node_cpu_seconds_total', instance: `10.${a}.0.${i}:9100`, cpu: String(c), mode })
  for (let p = 0; p < 500; p++) add({ __name__: 'container_memory_working_set_bytes', namespace: `ns-${p % 8}`, pod: `svc-${a}-${p}-7d9f8b`, container: 'app' })
  return out
}

/** A Remote Write body of `series` at `ts`; label bytes are encoded once per client. */
function writeBody(series, ts, k) {
  const w = new Pb(1 << 19)
  for (const s of series) {
    w.begin(1)
    if (!s.bytes) {
      const l = new Pb(256)
      for (const name of Object.keys(s.labels).sort()) {
        l.begin(1)
        l.string(1, name)
        l.string(2, s.labels[name])
        l.end()
      }
      s.bytes = l.finish()
    }
    w.grow(s.bytes.length)
    w.buf.set(s.bytes, w.pos)
    w.pos += s.bytes.length
    w.begin(2)
    w.double(1, s.gauge ? 2e8 + ((k * 7919 + s.n * 104729) % 1e7) : k * (1 + (s.n % 10)))
    w.uint64(2, BigInt(ts))
    w.end()
    w.end()
  }
  return snappy.compress(w.finish())
}

const LEVELS = ['info', 'info', 'info', 'info', 'info', 'info', 'info', 'warn', 'debug', 'error']
/** About 100 KB of log lines, 500 of them, ending at `ts`; each carries its own id. */
function logLines(run, index, seq, ts, rnd) {
  return Array.from({ length: 500 }, (_, i) => {
    const level = LEVELS[Math.floor(rnd() * 10)]
    const status = level === 'error' ? 500 : 200
    return { level, ts: BigInt(ts) * 1_000_000n - BigInt(499 - i) * 1_900_000n, line: `level=${level} id=${run}-${index}-${seq}-${i} method=GET path=/api/v1/resource/${Math.floor(rnd() * 20)} status=${status} duration_ms=${(rnd() * 900).toFixed(1)} user=u${Math.floor(rnd() * 1e5)} trace_id=${Math.floor(rnd() * 2 ** 48).toString(16).padStart(32, '0')} msg="request ${level === 'error' ? 'failed: upstream timed out' : 'served'}"` }
  })
}
const kv = (o) => Object.entries(o).map(([key, v]) => ({ key, value: typeof v === 'number' ? { int_value: v } : { string_value: v } }))
const SEVERITY = { debug: 5, info: 9, warn: 13, error: 17 }

function logRequest(run, index, seq, ts, rnd) {
  const lines = logLines(run, index, seq, ts, rnd)
  if (index % 2 === 0) {
    const streams = Object.entries(Object.groupBy(lines, (l) => l.level)).map(([level, ls]) => ({ labels: `{env="prod", host="h${index}", level="${level}", service_name="${run}-svc-${index}"}`, hash: 0n, entries: ls.map((l) => ({ timestamp: { seconds: l.ts / 1_000_000_000n, nanos: Number(l.ts % 1_000_000_000n) }, line: l.line, structuredMetadata: [], parsed: [] })) }))
    return { path: '/loki/api/v1/push', headers: { 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'snappy' }, body: snappy.compress(lokiProto({ streams })), items: 500 }
  }
  const l = { resource_logs: [{ resource: { attributes: kv({ 'service.name': `${run}-svc-${index}`, 'host.name': `h${index}`, 'deployment.environment.name': 'prod' }) }, scope_logs: [{ scope: { name: 'app' }, log_records: lines.map((x) => ({ time_unix_nano: x.ts, observed_time_unix_nano: x.ts, severity_number: SEVERITY[x.level], severity_text: x.level, body: { string_value: x.line }, attributes: [], trace_id: new Uint8Array(0), span_id: new Uint8Array(0), flags: 0 })) }] }] }
  return { path: '/v1/logs', headers: { 'Content-Type': 'application/x-protobuf' }, body: logsProto(l), items: 500 }
}

function traceRequest(run, index, ts, rnd) {
  const id = (n) => Uint8Array.from({ length: n }, () => (rnd() * 256) | 1)
  const start = BigInt(ts) * 1_000_000n
  const spans = Array.from({ length: 10 }, () => id(16)).flatMap((trace_id) => {
    const root = id(8)
    const failed = rnd() < 0.05
    return Array.from({ length: 5 }, (_, i) => ({
      trace_id, span_id: i ? id(8) : root, parent_span_id: i ? root : new Uint8Array(0), flags: 0x101, name: i ? `SELECT table_${i}` : `GET /api/v1/resource/${Math.floor(rnd() * 20)}`, kind: i ? 3 : 2,
      start_time_unix_nano: start - 400_000_000n + BigInt(i) * 20_000_000n, end_time_unix_nano: start - BigInt(Math.floor(rnd() * 200)) * 1_000_000n,
      attributes: kv(i ? { 'db.system': 'postgresql', 'db.statement': `SELECT * FROM table_${i} WHERE id = $1`, 'server.address': 'db-1' } : { 'http.request.method': 'GET', 'http.response.status_code': failed ? 500 : 200, 'url.path': `/api/v1/resource/${Math.floor(rnd() * 1e6)}`, 'user_agent.original': 'Mozilla/5.0 (X11; Linux x86_64)' }),
      events: [], status: { code: failed && !i ? 2 : 0 },
    }))
  })
  return { path: '/v1/traces', headers: { 'Content-Type': 'application/x-protobuf' }, body: tracesProto({ resource_spans: [{ resource: { attributes: kv({ 'service.name': `${run}-svc-${index}`, 'host.name': `h${index}`, 'deployment.environment.name': 'prod' }) }, scope_spans: [{ scope: { name: 'io.opentelemetry.http', version: '1.0' }, spans }] }] }), items: 50 }
}

/** The twelve panels of the dashboard a viewer has open, as the queries a browser makes of them. */
function panels(run, now, startedAt) {
  const end = Math.floor(now / 15_000) * 15
  // Never an empty range: the first round comes in the second the load starts.
  const start = Math.min(end - 15, Math.max(end - 900, Math.floor(startedAt / 1000)))
  const m = `run="${run}"`
  const range = (query) => ({ path: '/api/v1/query_range', q: { query, start, end, step: 15 } })
  const nano = (s) => `${s}000000000`
  return [
    ['requests by service', range(`sum by (service) (rate(http_requests_total{${m}}[1m]))`)],
    ['error ratio', range(`sum(rate(http_requests_total{${m},status=~"5.."}[1m])) / sum(rate(http_requests_total{${m}}[1m]))`)],
    ['latency p99', range(`histogram_quantile(0.99, sum by (le, service) (rate(http_request_duration_seconds_bucket{${m}}[1m])))`)],
    ['top routes', range(`topk(5, sum by (route) (rate(http_requests_total{${m}}[1m])))`)],
    ['cpu', range(`1 - avg by (instance) (rate(node_cpu_seconds_total{${m},mode="idle"}[1m]))`)],
    ['memory', range(`sum by (namespace) (container_memory_working_set_bytes{${m}})`)],
    ['active series', { path: '/api/v1/query', q: { query: `count({${m}})`, time: end - 30 } }],
    ['service variable', { path: '/api/v1/label/service/values', q: { 'match[]': `http_requests_total{${m}}`, start, end } }],
    ['error lines', { path: '/loki/api/v1/query_range', q: { query: `{service_name="${run}-svc-3"} |= "level=error"`, start: nano(start), end: nano(end), limit: 100 } }],
    ['lines by level', { path: '/loki/api/v1/query_range', q: { query: `sum by (level) (count_over_time({service_name=~"${run}-svc-.*"}[1m]))`, start: nano(Math.max(start, end - 300)), end: nano(end), step: 60 } }],
    ['failed traces', { path: '/api/search', q: { q: `{ resource.service.name = "${run}-svc-1" && status = error }`, start, end, limit: 20 } }],
    ['span rate', { path: '/api/metrics/query_range', q: { q: '{ } | rate() by (resource.service.name)', start: Math.max(start, end - 300), end, step: '60s' } }],
  ]
}

// ───────────────────────── one client ─────────────────────────

export class Client extends DurableObject {
  async start(plan) {
    await this.ctx.storage.deleteAll()
    await this.ctx.storage.put('plan', plan)
    await this.ctx.storage.setAlarm(Math.max(Date.now() + 100, plan.startAt - 2000))
    return { ok: true }
  }
  async stop() {
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.put('stopped', true)
    return { ok: true }
  }
  async result() {
    const parts = await this.ctx.storage.list({ prefix: 'part:' })
    return { plan: await this.ctx.storage.get('plan'), next: await this.ctx.storage.get('next'), finished: (await this.ctx.storage.get('finished')) ?? false, error: await this.ctx.storage.get('error'), records: [...parts.values()].flat() }
  }

  async alarm() {
    const plan = await this.ctx.storage.get('plan')
    if (!plan || (await this.ctx.storage.get('stopped'))) return
    const end = Math.min(plan.endAt, Date.parse(this.env.DEADLINE))
    const until = Math.min(end, Date.now() + SEGMENT_MS)
    const records = []
    let next = (await this.ctx.storage.get('next')) ?? 0
    try {
      next = await this.run(plan, next, until, records)
    } catch (e) {
      await this.ctx.storage.put('error', String(e?.stack ?? e).slice(0, 1500))
    }
    const at = Date.now()
    // A value may hold 128 KiB: a segment's records in pieces.
    for (let i = 0; i < records.length; i += 400) await this.ctx.storage.put(`part:${at}:${String(i).padStart(6, '0')}`, records.slice(i, i + 400))
    await this.ctx.storage.put('next', next)
    if (Date.now() < end) await this.ctx.storage.setAlarm(Date.now() + 10)
    else await this.ctx.storage.put('finished', true)
  }

  /** Ticks `next`, `next + 1`, … of the plan, each at its own time, until `until`; resolves to the first tick not run. */
  async run(plan, next, until, records) {
    const every = { metrics: 15_000, viewer: 15_000, logs: 1000, traces: 1000 }[plan.kind]
    const offset = (plan.index * every) / (plan.of ?? 1)
    const pending = new Set()
    let k = next
    for (; ; k++) {
      const due = plan.startAt + offset + k * every
      if (due >= until) break
      await sleep(due - Date.now())
      const job = this[plan.kind](plan, k, due, records).finally(() => pending.delete(job))
      pending.add(job)
      // A sender holds a few unacknowledged batches and then waits, as Prometheus' shards do.
      while (pending.size > 20) await Promise.race(pending)
    }
    await Promise.all(pending)
    return k
  }

  async ask(method, path, init = {}) {
    const url = new URL(this.env.TARGET + path)
    for (const [k, v] of Object.entries(init.q ?? {})) url.searchParams.set(k, String(v))
    const t = Date.now()
    try {
      const res = await fetch(url, { method, body: init.body, signal: AbortSignal.timeout(60_000), headers: { Authorization: `Bearer ${this.env.DATA_KEY}`, 'User-Agent': 'viz-ops-load/1', ...(init.headers ?? {}) } })
      const text = await res.text()
      return { status: res.status, ms: Date.now() - t, text, retryAfter: res.headers.get('retry-after'), headers: res.headers }
    } catch (e) {
      return { status: 0, ms: Date.now() - t, text: String(e?.message ?? e), retryAfter: null, headers: new Headers() }
    }
  }

  /** One request until it is acknowledged, as a sender sends it. Records `{ k, at, ms, items, bytes, tries }`. */
  async send(k, r, records) {
    const first = Date.now()
    const refusals = []
    for (let i = 0; ; i++) {
      const a = await this.ask('POST', r.path, r)
      const ok = a.status === 200 || a.status === 204
      if (ok || ![0, 429, 500, 502, 503, 504].includes(a.status) || Date.now() - first > 300_000) {
        // An OTLP answer that took everything is empty.
        records.push({ k, at: first, ms: a.ms, total: Date.now() - first, status: a.status, items: r.items, bytes: r.body.byteLength, ...(refusals.length ? { refusals } : {}), ...(ok && !(r.path.startsWith('/v1/') && a.text.length > 2) ? {} : { text: a.text.slice(0, 200) }) })
        return
      }
      refusals.push([Date.now(), a.status, a.retryAfter, a.text.slice(0, 120)])
      await sleep(Math.min(30, Math.max(1, Number(a.retryAfter) || 1)) * 1000)
    }
  }

  async metrics(plan, k, due, records) {
    this.series ??= seriesOf(plan.run, plan.index).map((labels, n) => ({ labels, n, gauge: labels.__name__.startsWith('container') }))
    await Promise.all([0, 2000, 4000].map((from) => {
      const some = this.series.slice(from, from + 2000)
      return this.send(k, { path: '/api/v1/write', headers: { 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'snappy', 'X-Prometheus-Remote-Write-Version': '0.1.0' }, body: writeBody(some, due, k + 1), items: some.length }, records)
    }))
  }
  async logs(plan, k, due, records) {
    await this.send(k, logRequest(plan.run, plan.index, k, due, lcg32(plan.index * 1e6 + k)), records)
  }
  async traces(plan, k, due, records) {
    await this.send(k, traceRequest(plan.run, plan.index, due, lcg32(plan.index * 7e6 + k + 11)), records)
  }
  async viewer(plan, k, due, records) {
    const queue = panels(plan.run, due, plan.startAt)
    // A browser loads six at a time from one host.
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let p = queue.shift(); p; p = queue.shift()) {
        const [name, { path, q }] = p
        const at = Date.now()
        const a = await this.ask('GET', path, { q })
        const h = (x) => a.headers.get(`x-viz-${x}`)
        records.push({ k, name, at, ms: a.ms, status: a.status, bytes: a.text.length, files: h('files-read'), read: h('bytes-read'), ...(name === 'active series' ? { value: Number(/"value":\[[^,]+,"(\d+)"/.exec(a.text)?.[1] ?? 0) } : {}), ...(a.status === 200 ? {} : { text: a.text.slice(0, 250), retryAfter: a.retryAfter }) })
      }
    }))
  }
}
