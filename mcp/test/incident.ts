/**
 * An hour of a small shop with something wrong in it, as its services would send it: metrics, traces
 * and logs that tell one story, for an agent to find the cause of. The same data serves the tests
 * against the real query service (test/real), the end-to-end suite (e2e/suites/mcp-signals.e2e.mjs)
 * and the investigation on a stage (spikes/s26-mcp-signals), so it is plain TypeScript that Node runs
 * as it is.
 *
 * The story. `web` takes a request for `POST /checkout` and calls `checkout`, which calls `inventory`
 * (fine) and then `payments`, which takes a connection to its database `ledger-db` and writes there.
 * 25 minutes before the end `payments` 1.43.0 is started: its pool holds 4 connections where 1.42.0
 * had 40. From then on a growing share of the charges waits 2 s for a connection and fails; `payments`
 * answers 503, `checkout` and `web` 502. So the error rate of `web` rises, the cause is three calls
 * down, and only the log says what changed. Two things are there to mislead: `inventory` warns about
 * its cache for the whole hour, and `web` has always had a few errors of its own.
 *
 * Every number is a function of `seed`, so a test can assert exact counts. `tag` is put after every
 * service name and in a label of every series: runs that share a tenant do not see each other.
 */

export interface IncidentOptions {
  /** End of the hour, Unix milliseconds. */
  end: number
  tag?: string
  seed?: number
  minutes?: number
  /** Minutes before the end at which the new version starts. */
  badMinutes?: number
  /** Requests a minute. */
  checkouts?: number
  products?: number
}

export type Attrs = Record<string, string | number | boolean>

/** A series for Remote Write: `[[ms, value], …]`. */
export interface Series {
  labels: Record<string, string>
  samples: [number, number][]
}
/** Loki push streams. */
export interface PushStream {
  stream: Record<string, string>
  values: [string, string][]
}

export interface Incident {
  /** The services' names, tagged. */
  service: { web: string; checkout: string; payments: string; inventory: string }
  start: number
  /** When `payments` 1.43.0 started, Unix milliseconds. */
  badFrom: number
  end: number
  series: Series[]
  /** OTLP export requests, each small enough for one POST. */
  traces: object[]
  logs: object[]
  /** The access log of `web`, pushed as Loki streams with labels of its own (no service_name); the trace id is only in the text. */
  push: PushStream[]
  /** What there is to find. */
  facts: {
    /** Trace ids (32 hex digits), in start order. */
    failed: string[]
    fine: string[]
    spans: number
    /** Log records sent with OTLP, and access log lines. */
    records: number
    accessLines: number
    /** The error message `payments` gives its spans and logs. */
    message: string
    config: string
  }
}

const NS = 1_000_000n
export const ns = (ms: number): string => String(BigInt(Math.floor(ms)) * NS + BigInt(Math.round((ms - Math.floor(ms)) * 1e6)))

/** mulberry32: small, seeded, good enough for data. */
export function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const attributes = (o: Attrs): object[] =>
  Object.entries(o).map(([key, v]) => ({ key, value: typeof v === 'string' ? { stringValue: v } : typeof v === 'boolean' ? { boolValue: v } : Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v } }))

const chunks = <T>(list: T[], n: number): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n))

// ---- spans and records before they are written as OTLP ----

export interface SpanSpec {
  service: string
  traceId: string
  spanId: string
  parentId?: string
  name: string
  /** 1 internal, 2 server, 3 client. */
  kind: number
  start: number
  end: number
  attrs?: Attrs
  error?: string
  exception?: { type: string; message: string; stacktrace: string }
}
interface RecordSpec {
  service: string
  at: number
  level: 'INFO' | 'WARN' | 'ERROR' | 'DEBUG'
  body: string
  attrs?: Attrs
  traceId?: string
  spanId?: string
}

const SEVERITY = { DEBUG: 5, INFO: 9, WARN: 13, ERROR: 17 } as const

const byService = <T extends { service: string }>(list: T[]): [string, T[]][] => {
  const m = new Map<string, T[]>()
  for (const x of list) {
    const l = m.get(x.service)
    if (l) l.push(x)
    else m.set(x.service, [x])
  }
  return [...m]
}

/** OTLP trace export requests of at most `most` spans. */
export const spanRequests = (spans: SpanSpec[], resource: (service: string) => Attrs, most = 1000): object[] =>
  chunks(spans, most).map((part) => ({
    resourceSpans: byService(part).map(([service, list]) => ({
      resource: { attributes: attributes({ 'service.name': service, ...resource(service) }) },
      scopeSpans: [
        {
          scope: { name: 'shop', version: '2.1.0' },
          spans: list.map((x) => ({
            traceId: x.traceId,
            spanId: x.spanId,
            ...(x.parentId ? { parentSpanId: x.parentId } : {}),
            name: x.name,
            kind: x.kind,
            startTimeUnixNano: ns(x.start),
            endTimeUnixNano: ns(x.end),
            attributes: attributes(x.attrs ?? {}),
            events: x.exception ? [{ timeUnixNano: ns(x.end), name: 'exception', attributes: attributes({ 'exception.type': x.exception.type, 'exception.message': x.exception.message, 'exception.stacktrace': x.exception.stacktrace }) }] : [],
            status: x.error !== undefined ? { code: 2, message: x.error } : {},
          })),
        },
      ],
    })),
  }))

/** OTLP log export requests of at most `most` records. */
export const recordRequests = (records: RecordSpec[], resource: (service: string) => Attrs, most = 2000): object[] =>
  chunks(records, most).map((part) => ({
    resourceLogs: byService(part).map(([service, list]) => ({
      resource: { attributes: attributes({ 'service.name': service, ...resource(service) }) },
      scopeLogs: [
        {
          scope: { name: 'shop' },
          logRecords: list.map((x) => ({
            timeUnixNano: ns(x.at),
            observedTimeUnixNano: ns(x.at),
            severityNumber: SEVERITY[x.level],
            severityText: x.level,
            body: { stringValue: x.body },
            attributes: attributes(x.attrs ?? {}),
            ...(x.traceId ? { traceId: x.traceId, spanId: x.spanId } : {}),
          })),
        },
      ],
    })),
  }))

// ---- the hour ----

const STEP_MS = 15_000
const POOL_MESSAGE = 'timed out after 2000 ms waiting for a connection to ledger-db (pool size 4, all in use)'
const STACK = [
  `PoolTimeoutError: ${POOL_MESSAGE}`,
  '    at Pool.acquire (/srv/payments/node_modules/pool/index.js:212:19)',
  '    at async Ledger.withConnection (/srv/payments/src/ledger.js:41:16)',
  '    at async Ledger.charge (/srv/payments/src/ledger.js:77:5)',
  '    at async charge (/srv/payments/src/routes/charge.js:28:20)',
].join('\n')

export function incident(o: IncidentOptions): Incident {
  const { end, tag = '', seed = 7, minutes = 60, badMinutes = 25, checkouts = 10, products = 14 } = o
  const rnd = random(seed)
  const hex = (n: number): string => Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join('')
  const t = (name: string): string => (tag ? `${name}-${tag}` : name)
  const service = { web: t('web'), checkout: t('checkout'), payments: t('payments'), inventory: t('inventory') }
  const start = end - minutes * 60_000
  const badFrom = end - badMinutes * 60_000
  const between = (a: number, b: number): number => a + rnd() * (b - a)

  const spans: SpanSpec[] = []
  const records: RecordSpec[] = []
  const access: { at: number; line: string }[] = []
  const failed: string[] = []
  const fine: string[] = []
  /** Requests that ended, for the counters. */
  const done: { at: number; service: string; route: string; status: number; seconds: number }[] = []

  let order = 0
  const requests = [
    ...Array.from({ length: checkouts * minutes }, () => 'checkout' as const),
    ...Array.from({ length: products * minutes }, () => 'product' as const),
  ].map((kind) => ({ kind, at: Math.floor(between(start + 1000, end - 5000)) }))
  requests.sort((a, b) => a.at - b.at || (a.kind < b.kind ? -1 : 1))

  for (const { kind, at } of requests) {
    const traceId = hex(32)
    const id = (): string => hex(16)
    const client = ['Mozilla/5.0', 'shop-ios/7.2', 'shop-android/7.1'][Math.floor(rnd() * 3)]!
    if (kind === 'product') {
      const product = 100 + Math.floor(rnd() * 900)
      const took = between(12, 60)
      // web's own errors, there all along: one product in 250.
      const bad = rnd() < 0.004
      const root = id()
      const stock = id()
      spans.push(
        { service: service.web, traceId, spanId: root, name: 'GET /product/{id}', kind: 2, start: at, end: at + took, attrs: { 'http.request.method': 'GET', 'http.route': '/product/{id}', 'http.response.status_code': bad ? 500 : 200, 'user_agent.original': client }, ...(bad ? { error: 'template product.html: price is missing' } : {}) },
        { service: service.web, traceId, spanId: stock, parentId: root, name: 'GET /stock/{id}', kind: 3, start: at + 2, end: at + took * 0.6, attrs: { 'http.request.method': 'GET', 'server.address': 'inventory', 'http.response.status_code': 200 } },
        { service: service.inventory, traceId, spanId: id(), parentId: stock, name: 'GET /stock/{id}', kind: 2, start: at + 3, end: at + took * 0.55, attrs: { 'http.route': '/stock/{id}', 'product.id': product, 'cache.hit': rnd() < 0.6 } },
      )
      done.push({ at: at + took, service: service.web, route: '/product/{id}', status: bad ? 500 : 200, seconds: took / 1000 }, { at: at + took * 0.55, service: service.inventory, route: '/stock/{id}', status: 200, seconds: (took * 0.55 - 3) / 1000 })
      access.push({ at: at + took, line: `method=GET path=/product/${product} status=${bad ? 500 : 200} duration_ms=${took.toFixed(1)} trace_id=${traceId}` })
      ;(bad ? failed : fine).push(traceId)
      continue
    }

    order++
    const orderId = `ord_${(seed * 1000 + order).toString(36).padStart(6, '0')}`
    const items = 1 + Math.floor(rnd() * 5)
    const total = Math.round(between(5, 240) * 100) / 100
    // From 10 % just after the start of the new version to 60 % at the end.
    const share = at < badFrom ? 0 : 0.1 + (0.5 * (at - badFrom)) / (end - badFrom)
    const bad = rnd() < share
    const reserve = between(6, 25)
    const waited = bad ? 2000 : at < badFrom ? between(0.05, 0.4) : between(40, 900)
    const insert = bad ? 0 : between(4, 18)
    const root = id()
    const call = id()
    const handle = id()
    const callStock = id()
    const callPay = id()
    const charge = id()
    const acquire = id()
    const a = at + 3
    const payStart = a + 2 + reserve + 2
    const payEnd = payStart + 1 + waited + insert + 2
    const checkoutEnd = payEnd + 2
    const webEnd = checkoutEnd + 2
    const status = bad ? 502 : 200
    const money = { 'order.id': orderId, 'order.total': total, 'order.items': items }
    spans.push(
      { service: service.web, traceId, spanId: root, name: 'POST /checkout', kind: 2, start: at, end: webEnd, attrs: { 'http.request.method': 'POST', 'http.route': '/checkout', 'http.response.status_code': status, 'user_agent.original': client }, ...(bad ? { error: 'checkout answered 502' } : {}) },
      { service: service.web, traceId, spanId: call, parentId: root, name: 'POST /orders', kind: 3, start: at + 1, end: webEnd - 1, attrs: { 'http.request.method': 'POST', 'server.address': 'checkout', 'http.response.status_code': status }, ...(bad ? { error: '502 Bad Gateway' } : {}) },
      { service: service.checkout, traceId, spanId: handle, parentId: call, name: 'POST /orders', kind: 2, start: a, end: checkoutEnd, attrs: { 'http.request.method': 'POST', 'http.route': '/orders', 'http.response.status_code': status, ...money }, ...(bad ? { error: 'payments answered 503' } : {}) },
      { service: service.checkout, traceId, spanId: callStock, parentId: handle, name: 'POST /reserve', kind: 3, start: a + 1, end: a + 1 + reserve, attrs: { 'http.request.method': 'POST', 'server.address': 'inventory', 'http.response.status_code': 200 } },
      { service: service.inventory, traceId, spanId: id(), parentId: callStock, name: 'POST /reserve', kind: 2, start: a + 2, end: a + reserve, attrs: { 'http.route': '/reserve', 'http.response.status_code': 200, 'order.items': items } },
      { service: service.checkout, traceId, spanId: callPay, parentId: handle, name: 'POST /charge', kind: 3, start: payStart - 1, end: payEnd + 1, attrs: { 'http.request.method': 'POST', 'server.address': 'payments', 'http.response.status_code': bad ? 503 : 200 }, ...(bad ? { error: '503 Service Unavailable' } : {}) },
      { service: service.payments, traceId, spanId: charge, parentId: callPay, name: 'POST /charge', kind: 2, start: payStart, end: payEnd, attrs: { 'http.request.method': 'POST', 'http.route': '/charge', 'http.response.status_code': bad ? 503 : 200, 'order.id': orderId }, ...(bad ? { error: 'no database connection' } : {}) },
      { service: service.payments, traceId, spanId: acquire, parentId: charge, name: 'pool.acquire', kind: 1, start: payStart + 1, end: payStart + 1 + waited, attrs: { 'db.system.name': 'postgresql', 'db.namespace': 'ledger', 'pool.name': 'ledger-db' }, ...(bad ? { error: POOL_MESSAGE, exception: { type: 'PoolTimeoutError', message: POOL_MESSAGE, stacktrace: STACK } } : {}) },
    )
    if (!bad) spans.push({ service: service.payments, traceId, spanId: id(), parentId: charge, name: 'INSERT ledger.entries', kind: 3, start: payStart + 1 + waited, end: payStart + 1 + waited + insert, attrs: { 'db.system.name': 'postgresql', 'db.operation.name': 'INSERT', 'db.query.text': 'INSERT INTO ledger.entries (order_id, amount, currency) VALUES ($1, $2, $3)', 'server.address': 'ledger-db' } })

    records.push({ service: service.checkout, at: a + 1, level: 'INFO', body: `order ${orderId} received: ${items} items, total ${total.toFixed(2)} EUR`, attrs: { 'order.id': orderId }, traceId, spanId: handle })
    if (bad) {
      records.push(
        { service: service.payments, at: payStart + 1 + waited, level: 'ERROR', body: `charge for order ${orderId} failed: PoolTimeoutError: ${POOL_MESSAGE}`, attrs: { 'order.id': orderId, 'pool.waiting': 1 + Math.floor(rnd() * 20) }, traceId, spanId: acquire },
        { service: service.checkout, at: checkoutEnd - 1, level: 'ERROR', body: `order ${orderId} not placed: payments answered 503 after ${Math.round(payEnd - payStart)} ms`, attrs: { 'order.id': orderId }, traceId, spanId: handle },
      )
    } else records.push({ service: service.payments, at: payEnd - 1, level: 'INFO', body: `charged ${total.toFixed(2)} EUR for order ${orderId} in ${Math.round(payEnd - payStart)} ms`, attrs: { 'order.id': orderId }, traceId, spanId: charge })
    access.push({ at: webEnd, line: `method=POST path=/checkout status=${status} duration_ms=${(webEnd - at).toFixed(1)} trace_id=${traceId}` })
    done.push(
      { at: webEnd, service: service.web, route: '/checkout', status, seconds: (webEnd - at) / 1000 },
      { at: checkoutEnd, service: service.checkout, route: '/orders', status, seconds: (checkoutEnd - a) / 1000 },
      { at: a + reserve, service: service.inventory, route: '/reserve', status: 200, seconds: reserve / 1000 },
      { at: payEnd, service: service.payments, route: '/charge', status: bad ? 503 : 200, seconds: (payEnd - payStart) / 1000 },
    )
    ;(bad ? failed : fine).push(traceId)
  }

  // What changed, and what only looks like it.
  const config = 'configuration changed since 1.42.0: ledger.pool.max 40 -> 4'
  records.push(
    { service: service.payments, at: badFrom - 2000, level: 'INFO', body: 'shutting down payments 1.42.0' },
    { service: service.payments, at: badFrom - 500, level: 'WARN', body: config },
    { service: service.payments, at: badFrom, level: 'INFO', body: 'payments 1.43.0 started, listening on :8080' },
  )
  for (let at = start + 30_000; at < end; at += 60_000) records.push({ service: service.inventory, at, level: 'WARN', body: `cache miss ratio ${between(0.38, 0.44).toFixed(2)} is above 0.35`, attrs: { 'cache.name': 'stock' } })
  records.sort((x, y) => x.at - y.at)
  spans.sort((x, y) => x.start - y.start)
  access.sort((x, y) => x.at - y.at)

  // ---- the counters, every 15 s ----
  const own: Record<string, string> = tag ? { run: tag } : {}
  const first = Math.ceil(start / STEP_MS) * STEP_MS
  const times: number[] = []
  for (let at = first; at <= end; at += STEP_MS) times.push(at)
  const counters = new Map<string, { labels: Record<string, string>; at: number[]; add: number[] }>()
  const count = (labels: Record<string, string>, at: number, n: number): void => {
    const key = JSON.stringify(labels)
    let c = counters.get(key)
    if (!c) counters.set(key, (c = { labels, at: [], add: [] }))
    c.at.push(at)
    c.add.push(n)
  }
  const LE = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5]
  for (const d of done) {
    const base = { service: d.service, route: d.route, ...own }
    count({ __name__: 'http_server_requests_total', ...base, status: String(d.status) }, d.at, 1)
    for (const le of [...LE.map(String), '+Inf']) count({ __name__: 'http_server_request_duration_seconds_bucket', ...base, le }, d.at, le === '+Inf' || d.seconds <= Number(le) ? 1 : 0)
    count({ __name__: 'http_server_request_duration_seconds_count', ...base }, d.at, 1)
    count({ __name__: 'http_server_request_duration_seconds_sum', ...base }, d.at, d.seconds)
  }
  const series: Series[] = [...counters.values()].map((c) => {
    const events = c.at.map((at, i) => ({ at, n: c.add[i]! })).sort((x, y) => x.at - y.at)
    let k = 0
    let sum = 0
    return {
      labels: c.labels,
      samples: times.map((at): [number, number] => {
        while (k < events.length && events[k]!.at <= at) sum += events[k++]!.n
        return [at, Math.round(sum * 1e6) / 1e6]
      }),
    }
  })
  const gauge = (name: string, labels: Record<string, string>, value: (at: number) => number): void => void series.push({ labels: { __name__: name, ...labels, ...own }, samples: times.map((at) => [at, value(at)]) })
  const ledger = { service: service.payments, pool: 'ledger-db' }
  gauge('db_pool_connections_max', ledger, (at) => (at < badFrom ? 40 : 4))
  gauge('db_pool_connections_in_use', ledger, (at) => (at < badFrom ? 3 + (Math.floor(at / STEP_MS) % 4) : 4))
  gauge('inventory_cache_miss_ratio', { service: service.inventory, cache: 'stock' }, (at) => 0.38 + (Math.floor(at / STEP_MS) % 7) / 100)
  gauge('process_cpu_utilization', { service: service.payments }, (at) => 0.12 + (Math.floor(at / STEP_MS) % 5) / 100)

  const version = (at: number): Attrs => ({ 'service.version': at < badFrom ? '1.42.0' : '1.43.0' })
  // One resource per service and version, as a process has one.
  const resource = (s: string, at: number): Attrs => ({ 'deployment.environment.name': 'prod', ...(s === service.payments ? version(at) : { 'service.version': '3.8.1' }) })
  const split = <T extends { service: string }>(list: T[], at: (x: T) => number): [T[], T[]] => [list.filter((x) => at(x) < badFrom - 1000), list.filter((x) => at(x) >= badFrom - 1000)]
  const [spansOld, spansNew] = split(spans, (x) => x.start)
  const [recordsOld, recordsNew] = split(records, (x) => x.at)
  return {
    service,
    start,
    badFrom,
    end,
    series,
    traces: [...spanRequests(spansOld, (s) => resource(s, badFrom - 1)), ...spanRequests(spansNew, (s) => resource(s, badFrom))],
    logs: [...recordRequests(recordsOld, (s) => resource(s, badFrom - 1)), ...recordRequests(recordsNew, (s) => resource(s, badFrom))],
    push: chunks(access, 2000).map((part) => ({ stream: { app: t('web-access'), env: 'prod' }, values: part.map((x): [string, string] => [ns(x.at), x.line]) })),
    facts: { failed, fine, spans: spans.length, records: records.length, accessLines: access.length, message: POOL_MESSAGE, config },
  }
}

// ---- large things ----

/** One trace of `spans` spans: a nightly job that reads pages and writes rows, with one failed write deep inside. */
export function largeTrace(o: { at: number; spans?: number; tag?: string; seed?: number }): { traceId: string; traces: object[]; failed: string; service: string } {
  const { at, spans: want = 5000, tag = '', seed = 11 } = o
  const rnd = random(seed)
  const hex = (n: number): string => Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join('')
  const service = tag ? `reports-${tag}` : 'reports'
  const traceId = hex(32)
  const root = hex(16)
  const spans: SpanSpec[] = []
  let clock = at + 5
  let failed = ''
  const pages = Math.max(1, Math.floor((want - 1) / 50))
  for (let p = 0; p < pages; p++) {
    const page = hex(16)
    const from = clock
    spans.push({ service, traceId, spanId: hex(16), parentId: page, name: 'SELECT orders', kind: 3, start: from + 1, end: from + 9, attrs: { 'db.system.name': 'postgresql', 'db.operation.name': 'SELECT' } })
    clock += 10
    for (let i = 0; i < 48; i++) {
      const bad = p === Math.floor(pages / 2) && i === 20
      const took = 0.5 + rnd() * 1.5
      const id = hex(16)
      if (bad) failed = id
      spans.push({ service, traceId, spanId: id, parentId: page, name: 'write row', kind: 1, start: clock, end: clock + took, attrs: { 'row.number': p * 48 + i }, ...(bad ? { error: 'row 20 of page: value out of range for column "amount"' } : {}) })
      clock += took
    }
    spans.push({ service, traceId, spanId: page, parentId: root, name: 'page', kind: 1, start: from, end: clock, attrs: { 'page.number': p } })
  }
  // What is left over, so that the count is exact.
  while (spans.length < want - 1) spans.push({ service, traceId, spanId: hex(16), parentId: root, name: 'heartbeat', kind: 1, start: at + 6 + spans.length / 100, end: at + 6.2 + spans.length / 100 })
  spans.push({ service, traceId, spanId: root, name: 'nightly report', kind: 1, start: at, end: clock + 5 })
  return { traceId, traces: spanRequests(spans, () => ({ 'deployment.environment.name': 'prod' })), failed, service }
}

/** `lines` log lines of one chatty service, evenly over `minutes` from `start`; a few of them are errors. */
export function manyLines(o: { start: number; minutes: number; lines: number; tag?: string; seed?: number }): { service: string; logs: object[]; errors: number } {
  const { start, minutes, lines, tag = '', seed = 13 } = o
  const rnd = random(seed)
  const service = tag ? `gateway-${tag}` : 'gateway'
  const every = (minutes * 60_000) / lines
  let errors = 0
  const records = Array.from({ length: lines }, (_, i): RecordSpec => {
    const at = start + i * every
    const x = rnd()
    if (x < 0.002) {
      errors++
      return { service, at, level: 'ERROR', body: `upstream 10.0.${Math.floor(rnd() * 4)}.${Math.floor(rnd() * 250)} closed the connection after ${Math.floor(rnd() * 900)} ms` }
    }
    if (x < 0.4) return { service, at, level: 'DEBUG', body: `route matched: /api/v2/items/${Math.floor(rnd() * 1e6)} -> items in ${(rnd() * 3).toFixed(2)} ms` }
    return { service, at, level: 'INFO', body: `GET /api/v2/items/${Math.floor(rnd() * 1e6)} 200 ${Math.floor(rnd() * 5000)} bytes ${(rnd() * 80).toFixed(1)} ms` }
  })
  return { service, logs: recordRequests(records, () => ({ 'deployment.environment.name': 'prod' })), errors }
}
