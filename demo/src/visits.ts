/**
 * Sampled requests through the shop, as spans: one in 40 of the frontend's requests, plus every
 * failed checkout (up to 30 a minute), as a tail-sampling collector would keep them. A visit's
 * latencies and errors are drawn from the same route model as the metrics, so the error spans
 * of a minute are there because the metrics' error ratio rose in it.
 */
import { hexId, normal, u01 } from './rng.ts'
import { DB_INSTANCE, latencySample, PODS, routeMinute, ROUTES, type RouteMinute, type Service } from './shop.ts'
import { MINUTE } from './schedule.ts'

export const SAMPLE_ONE_IN = 40
export const MAX_ERROR_TRACES = 30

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

const routeIndex = (service: Service, route: string) => ROUTES.findIndex((r) => r.service === service && r.route === route)
const FE = { home: routeIndex('frontend', '/'), product: routeIndex('frontend', '/product/{id}'), cart: routeIndex('frontend', '/cart'), checkout: routeIndex('frontend', '/checkout') }
const CART = routeIndex('checkout', '/api/cart')
const ORDERS = routeIndex('checkout', '/api/orders')
const CHARGE = routeIndex('payments', '/api/charge')
const STOCK = routeIndex('inventory', '/api/stock')
const RESERVE = routeIndex('inventory', '/api/reserve')

/** How many of a route's requests in the minute are sampled: its expectation over 40, rounded by a fixed draw. */
function sampled(seed: number, rm: RouteMinute, salt: number, minute: number): number {
  const n = (rm.perPod[0] + rm.perPod[1]) / SAMPLE_ONE_IN
  return Math.floor(n + u01(seed, salt, minute / MINUTE, 31))
}

export function visitsForMinute(seed: number, minute: number): Visit[] {
  const rms = ROUTES.map((r) => routeMinute(seed, r, minute))
  const visits: Visit[] = []
  let index = 0
  const plan: [VisitKind, number][] = []
  for (const kind of ['home', 'product', 'cart', 'checkout'] as const) {
    const n = sampled(seed, rms[FE[kind]]!, FE[kind] + 1, minute)
    for (let i = 0; i < n; i++) plan.push([kind, 0])
  }
  // Every failed checkout of the minute (tail sampling keeps errors), up to a cap.
  const co = rms[FE.checkout]!
  const failed = Math.min(MAX_ERROR_TRACES, Math.floor((co.perPod[0] + co.perPod[1]) * co.serverErrorRatio + u01(seed, 99, minute / MINUTE, 32)))
  for (let i = 0; i < failed; i++) plan.push(['checkout', 1])
  for (const [kind, forceError] of plan) visits.push(visit(seed, rms, minute, index++, kind, forceError === 1))
  return visits
}

function visit(seed: number, rms: RouteMinute[], minute: number, index: number, kind: VisitKind, forceError: boolean): Visit {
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

  const db = (parent: Span, at: number, op: 'SELECT' | 'UPDATE', baseMs: number): Span => {
    const ms = baseMs * Math.exp(0.4 * z(20 + spans.length))
    const span: Span = { traceId, spanId: sid(spans.length), parentSpanId: parent.spanId, service: parent.service, pod: parent.pod, name: `${op} shop.stock`, kind: 3, start: at, ms, attributes: { 'db.system': 'postgresql', 'db.namespace': 'shop', 'db.operation.name': op, 'server.address': DB_INSTANCE }, error: null }
    spans.push(span)
    return span
  }
  const server = (service: Service, idx: number, parentSpanId: string, at: number, status: number, k: number): Span => {
    const rt = ROUTES[idx]!
    const ms = latencySample(rms[idx]!, forceError && status >= 500 ? 0 : 1, z(k)) * 1000
    const span: Span = { traceId, spanId: sid(spans.length), parentSpanId, service, pod: pod(service), name: `${rt.method} ${rt.route}`, kind: 2, start: at, ms, attributes: http(rt.method, rt.route, status), error: status >= 500 ? `HTTP ${status}` : null }
    spans.push(span)
    return span
  }
  const client = (from: Span, service: Service, idx: number, at: number): Span => {
    const rt = ROUTES[idx]!
    const span: Span = { traceId, spanId: sid(spans.length), parentSpanId: from.spanId, service: from.service, pod: from.pod, name: `${rt.method} ${rt.route}`, kind: 3, start: at, ms: 0, attributes: { 'http.request.method': rt.method, 'server.address': service, 'url.path': rt.route }, error: null }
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
    const idx = kind === 'home' ? FE.home : FE.product
    const notFound = kind === 'product' && r(5) < ROUTES[idx]!.clientError.ratio
    const fe = server('frontend', idx, '', start, notFound ? 404 : 200, 6)
    const call = client(fe, 'inventory', STOCK, start + 2)
    const inv = server('inventory', STOCK, call.spanId, start + 3, notFound ? 404 : 200, 7)
    db(inv, start + 4, 'SELECT', Math.max(1.2, rms[STOCK]!.median * 400))
    cover(inv, 1)
    call.ms = inv.ms + 1.5
    call.attributes['http.response.status_code'] = notFound ? 404 : 200
    cover(fe, fe.ms)
  } else if (kind === 'cart') {
    const fe = server('frontend', FE.cart, '', start, 200, 6)
    const call = client(fe, 'checkout', CART, start + 2)
    const co = server('checkout', CART, call.spanId, start + 3, 200, 7)
    call.ms = co.ms + 1.5
    call.attributes['http.response.status_code'] = 200
    cover(fe, fe.ms)
  } else {
    const chargeRm = rms[CHARGE]!
    const fails = forceError || r(8) < chargeRm.serverErrorRatio
    const status = fails ? 500 : 201
    const fe = server('frontend', FE.checkout, '', start, status, 6)
    fe.ms = 0
    const toOrders = client(fe, 'checkout', ORDERS, start + 1)
    const orders = server('checkout', ORDERS, toOrders.spanId, start + 2, status, 7)
    orders.ms = 0
    // Reserve the stock first …
    const toReserve = client(orders, 'inventory', RESERVE, start + 4)
    const reserve = server('inventory', RESERVE, toReserve.spanId, start + 5, 200, 8)
    db(reserve, start + 6, 'UPDATE', Math.max(3, rms[RESERVE]!.median * 300))
    cover(reserve, 1)
    toReserve.ms = reserve.ms + 1
    toReserve.attributes['http.response.status_code'] = 200
    // … then charge the card.
    const chargeAt = toReserve.start + toReserve.ms + 1
    const toCharge = client(orders, 'payments', CHARGE, chargeAt)
    const charge = server('payments', CHARGE, toCharge.spanId, chargeAt + 1, fails ? 500 : 200, 9)
    const providerMs = fails ? 3000 + 30 * Math.abs(z(10)) : Math.max(40, charge.ms - 8)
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
      attributes: { 'http.request.method': 'POST', 'server.address': 'api.card-provider.example', 'peer.service': 'card-provider', ...(fails ? { 'error.type': 'timeout' } : { 'http.response.status_code': 200 }) },
      error: fails ? 'card provider did not answer within 3000 ms' : null,
    }
    spans.push(provider)
    cover(charge, 4)
    if (fails) charge.error = 'charge failed: card provider timeout'
    toCharge.ms = charge.ms + 1
    toCharge.attributes['http.response.status_code'] = fails ? 500 : 200
    if (fails) toCharge.error = 'HTTP 500'
    cover(orders, 6 + 4 * r(11))
    if (fails) orders.error = 'payment failed'
    toOrders.ms = orders.ms + 1
    toOrders.attributes['http.response.status_code'] = status
    if (fails) toOrders.error = 'HTTP 500'
    cover(fe, 8 + 6 * r(12))
    if (fails) error = 'payment failed: card provider timeout'
    orders.attributes['shop.order.id'] = `ord-${traceId.slice(0, 10)}`
  }
  return { kind, traceId, start, spans, error, subject: kind === 'checkout' ? `ord-${traceId.slice(0, 10)}` : product }
}
