/**
 * Sampled requests through the shop, as spans: one in 400 of the storefront's page views, one in 20
 * of its checkouts, and every failed checkout (up to 25 a minute), as a tail-sampling collector
 * would keep them. A visit's latencies and errors are drawn from the same route model as the
 * metrics, so the error spans of a minute are there because the metrics' error ratio rose in it.
 */
import { hexId, normal, u01 } from './rng.ts'
import { DB_INSTANCE, latencySample, PODS, PROVIDER_TIMEOUT_S, requests, ROUTES, shopMinute, type RouteId, type Service, type ShopMinute } from './shop.ts'
import { MINUTE } from './schedule.ts'

/** Of the storefront's requests, one in this many is traced. */
export const SAMPLE_ONE_IN = { page: 400, checkout: 20 } as const
export const MAX_ERROR_TRACES = 25
export const CACHE_INSTANCE = 'cache-0'
/** The card provider's timeout as payments' log line and span say it. */
export const PROVIDER_TIMEOUT_TEXT = `card provider did not answer within ${PROVIDER_TIMEOUT_S * 1000} ms`

export interface Span {
  traceId: string
  spanId: string
  parentSpanId: string
  service: Service | 'postgres'
  pod: string
  name: string
  /** OTLP SpanKind: 2 server, 3 client. */
  kind: 2 | 3
  start: number
  /** Duration in milliseconds (fractional). */
  ms: number
  attributes: Record<string, string | number>
  error: string | null
}

export type VisitKind = 'home' | 'product' | 'cart' | 'checkout'

export interface Visit {
  kind: VisitKind
  traceId: string
  start: number
  spans: Span[]
  /** Why it failed, or null. */
  error: string | null
  /** The product or order it was about, for log lines. */
  subject: string
}

const QUERY = {
  SELECT: 'SELECT units FROM shop.stock WHERE sku = $1',
  UPDATE: 'UPDATE shop.stock SET units = units - $1 WHERE sku = $2 AND units >= $1',
} as const

const ROUTE = Object.fromEntries(ROUTES.map((r) => [r.id, r])) as Record<RouteId, (typeof ROUTES)[number]>

export function visitsForMinute(seed: number, minute: number): Visit[] {
  const shop = shopMinute(seed, minute)
  const m = minute / MINUTE
  /** An expectation as a whole number of visits, rounded by a fixed draw. */
  const whole = (n: number, salt: number) => Math.floor(n + u01(seed, salt, m, 31))
  const checkouts = requests(shop.checkout)
  // Tail sampling: every failed checkout is kept (up to a cap), and a sample of everything else.
  const plan: [VisitKind, boolean][] = []
  const add = (kind: VisitKind, n: number, fails = false) => {
    for (let i = 0; i < n; i++) plan.push([kind, fails])
  }
  add('home', whole(requests(shop.home) / SAMPLE_ONE_IN.page, 1))
  add('product', whole(requests(shop.product) / SAMPLE_ONE_IN.page, 2))
  add('cart', whole(requests(shop.cart) / SAMPLE_ONE_IN.page, 3))
  add('checkout', whole((checkouts * (1 - shop.checkout.serverErrorRatio)) / SAMPLE_ONE_IN.checkout, 4))
  add('checkout', Math.min(MAX_ERROR_TRACES, whole(checkouts * shop.checkout.serverErrorRatio, 99)), true)
  return plan.map(([kind, fails], index) => visit(seed, shop, minute, index, kind, fails))
}

function visit(seed: number, shop: ShopMinute, minute: number, index: number, kind: VisitKind, fails: boolean): Visit {
  const m = minute / MINUTE
  const r = (k: number) => u01(seed, m, index, k)
  const z = (k: number) => normal(seed, m, index, k)
  const traceId = hexId(seed, 16, m, index, 1)
  const sid = (k: number) => hexId(seed, 8, m, index, 10 + k)
  const start = minute + Math.floor(r(2) * 58_000)
  const pod = (s: Service) => PODS[s][r(3 + s.length) < 0.5 ? 0 : 1]!
  const spans: Span[] = []
  const http = (method: string, route: string, status: number) => ({ 'http.request.method': method, 'http.route': route, 'http.response.status_code': status })
  const product = `sku-${String(1000 + Math.floor(r(4) * 240)).padStart(4, '0')}`
  let error: string | null = null

  /** The query behind a request to inventory: most of the request's time, so a slow request shows its slow query. */
  const db = (parent: Span, at: number, op: 'SELECT' | 'UPDATE'): Span => {
    const ms = Math.max(0.8, (parent.ms - 1.5) * (0.7 + 0.25 * r(20 + spans.length)))
    const span: Span = { traceId, spanId: sid(spans.length), parentSpanId: parent.spanId, service: parent.service, pod: parent.pod, name: `${op} shop.stock`, kind: 3, start: at, ms, attributes: { 'db.system': 'postgresql', 'db.namespace': 'shop', 'db.operation.name': op, 'db.query.text': QUERY[op], 'server.address': DB_INSTANCE }, error: null }
    spans.push(span)
    return span
  }
  const server = (id: RouteId, parentSpanId: string, at: number, status: number, k: number): Span => {
    const rt = ROUTE[id]
    const ms = latencySample(shop[id], fails && status >= 500 ? 0 : 1, z(k)) * 1000
    const span: Span = { traceId, spanId: sid(spans.length), parentSpanId, service: rt.service, pod: pod(rt.service), name: `${rt.method} ${rt.route}`, kind: 2, start: at, ms, attributes: http(rt.method, rt.route, status), error: status >= 500 ? `HTTP ${status}` : null }
    spans.push(span)
    return span
  }
  const client = (from: Span, id: RouteId, at: number): Span => {
    const rt = ROUTE[id]
    const span: Span = { traceId, spanId: sid(spans.length), parentSpanId: from.spanId, service: from.service, pod: from.pod, name: `${rt.method} ${rt.route}`, kind: 3, start: at, ms: 0, attributes: { 'http.request.method': rt.method, 'server.address': rt.service, 'url.path': rt.route }, error: null }
    spans.push(span)
    return span
  }
  /** A parent lasts at least as long as its children, plus its own work. */
  const cover = (parent: Span, ownMs: number) => {
    const children = spans.filter((s) => s.parentSpanId === parent.spanId)
    const end = Math.max(parent.start + ownMs, ...children.map((c) => c.start + c.ms))
    parent.ms = Math.max(parent.ms, end - parent.start + 0.3)
  }

  if (kind === 'home' || kind === 'product') {
    const notFound = kind === 'product' && r(5) < ROUTE.product.clientError.ratio
    const fe = server(kind, '', start, notFound ? 404 : 200, 6)
    fe.attributes['url.path'] = kind === 'home' ? '/' : `/product/${product}`
    // The home page's list of products is cached; one time in eight it has run out and inventory is asked.
    const cached = kind === 'home' && r(13) < 0.88
    if (kind === 'home') {
      spans.push({ traceId, spanId: sid(spans.length), parentSpanId: fe.spanId, service: 'frontend', pod: fe.pod, name: 'GET featured-products', kind: 3, start: start + 1, ms: 0.6 * Math.exp(0.3 * z(14)), attributes: { 'db.system': 'redis', 'db.operation.name': 'GET', 'server.address': CACHE_INSTANCE, 'cache.hit': cached ? 'true' : 'false' }, error: null })
    }
    if (!cached) {
      const at = start + (kind === 'home' ? 3 : 1)
      const call = client(fe, 'stock', at)
      const inv = server('stock', call.spanId, at + 1, notFound ? 404 : 200, 7)
      db(inv, at + 2, 'SELECT')
      cover(inv, 1)
      call.ms = inv.ms + 1.5
      call.attributes['http.response.status_code'] = notFound ? 404 : 200
    }
    cover(fe, fe.ms)
  } else if (kind === 'cart') {
    const fe = server('cart', '', start, 200, 6)
    const call = client(fe, 'api-cart', start + 2)
    const co = server('api-cart', call.spanId, start + 3, 200, 7)
    call.ms = co.ms + 1.5
    call.attributes['http.response.status_code'] = 200
    cover(fe, fe.ms)
  } else {
    const status = fails ? 500 : 201
    const fe = server('checkout', '', start, status, 6)
    fe.ms = 0
    const toOrders = client(fe, 'orders', start + 1)
    const orders = server('orders', toOrders.spanId, start + 2, status, 7)
    orders.ms = 0
    // Reserve the stock first …
    const toReserve = client(orders, 'reserve', start + 4)
    const reserve = server('reserve', toReserve.spanId, start + 5, 200, 8)
    db(reserve, start + 6, 'UPDATE')
    cover(reserve, 1)
    toReserve.ms = reserve.ms + 1
    toReserve.attributes['http.response.status_code'] = 200
    // … then charge the card.
    const chargeAt = toReserve.start + toReserve.ms + 1
    const toCharge = client(orders, 'charge', chargeAt)
    const charge = server('charge', toCharge.spanId, chargeAt + 1, fails ? 500 : 200, 9)
    // A charge that fails while nothing is wrong with the provider was refused at once, not timed out.
    const timedOut = fails && shop.charge.timeoutShare > 0
    const providerMs = timedOut ? PROVIDER_TIMEOUT_S * 1000 * (1 + 0.004 * Math.abs(z(10))) : Math.max(40, charge.ms - 8)
    const provider: Span = {
      traceId,
      spanId: sid(spans.length),
      parentSpanId: charge.spanId,
      service: 'payments',
      pod: charge.pod,
      name: 'POST /v1/charges',
      kind: 3,
      start: chargeAt + 3,
      ms: providerMs,
      attributes: { 'http.request.method': 'POST', 'server.address': 'api.card-provider.example', 'peer.service': 'card-provider', ...(timedOut ? { 'error.type': 'timeout' } : { 'http.response.status_code': fails ? 503 : 200 }) },
      error: timedOut ? PROVIDER_TIMEOUT_TEXT : fails ? 'HTTP 503' : null,
    }
    spans.push(provider)
    cover(charge, 4)
    const why = timedOut ? 'card provider timeout' : 'card provider answered 503'
    if (fails) charge.error = `charge failed: ${why}`
    toCharge.ms = charge.ms + 1
    toCharge.attributes['http.response.status_code'] = fails ? 500 : 200
    if (fails) toCharge.error = 'HTTP 500'
    cover(orders, 6 + 4 * r(11))
    if (fails) orders.error = 'payment failed'
    toOrders.ms = orders.ms + 1
    toOrders.attributes['http.response.status_code'] = status
    if (fails) toOrders.error = 'HTTP 500'
    cover(fe, 8 + 6 * r(12))
    if (fails) error = `payment failed: ${why}`
    orders.attributes['shop.order.id'] = `ord-${traceId.slice(0, 10)}`
  }
  return { kind, traceId, start, spans, error, subject: kind === 'checkout' ? `ord-${traceId.slice(0, 10)}` : product }
}
