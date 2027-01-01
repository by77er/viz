/**
 * The fictional shop: four services and a database, their routes, and what each route does in
 * a given minute (requests, error ratio, latency). Metrics, traces and logs are all drawn from
 * this one model, so a spike in a chart has matching error spans and error log lines.
 */
import { hashStr, normal, u01, wave } from './rng.ts'
import { HOUR, latestWindow, MINUTE, severity } from './schedule.ts'

/** The default seed: runs with the same seed produce the same data. */
export const DEFAULT_SEED = 0x5eed2026

export type Service = 'frontend' | 'checkout' | 'payments' | 'inventory'
export const SERVICES: readonly Service[] = ['frontend', 'checkout', 'payments', 'inventory']

/** Two pods per service: Kubernetes-like names, stable. */
export const PODS: Record<Service, readonly string[]> = {
  frontend: ['frontend-7d9f8c-2xkqp', 'frontend-7d9f8c-9hzvw'],
  checkout: ['checkout-5b6d4f-4mtnc', 'checkout-5b6d4f-qrw8z'],
  payments: ['payments-6c8b7d-7pjxd', 'payments-6c8b7d-ks2lf'],
  inventory: ['inventory-84f5c9-bn6tr', 'inventory-84f5c9-x5gdm'],
}
export const DB_INSTANCE = 'postgres-0'

/** How long payments waits for the card provider before it gives up. */
export const PROVIDER_TIMEOUT_S = 4.5

export type RouteId = 'home' | 'product' | 'cart' | 'checkout' | 'api-cart' | 'orders' | 'reserve' | 'charge' | 'stock'

export interface Route {
  id: RouteId
  service: Service
  method: 'GET' | 'POST'
  route: string
  /**
   * Where its requests come from: customers (requests a second at the daily peak, all pods
   * together), or other routes of the shop, each with the share of its requests that gets this far.
   */
  traffic: { peakRps: number } | { from: readonly (readonly [RouteId, number])[] }
  /** Status of a good answer, and the client-error status with its share. */
  ok: string
  clientError: { status: string; ratio: number }
  /** Median latency in seconds, and the spread of its log-normal. */
  median: number
  sigma: number
}

/**
 * Callers before what they call: a minute is worked out in this order. The 1% of checkouts with a
 * bad form never reach the checkout service, nor the 1% of orders without stock the payments
 * service; the home page asks inventory only when its cached list of products has run out.
 */
export const ROUTES: readonly Route[] = [
  { id: 'home', service: 'frontend', method: 'GET', route: '/', traffic: { peakRps: 180 }, ok: '200', clientError: { status: '404', ratio: 0.002 }, median: 0.038, sigma: 0.45 },
  { id: 'product', service: 'frontend', method: 'GET', route: '/product/{id}', traffic: { peakRps: 140 }, ok: '200', clientError: { status: '404', ratio: 0.02 }, median: 0.055, sigma: 0.5 },
  { id: 'cart', service: 'frontend', method: 'GET', route: '/cart', traffic: { peakRps: 40 }, ok: '200', clientError: { status: '401', ratio: 0.01 }, median: 0.044, sigma: 0.45 },
  { id: 'checkout', service: 'frontend', method: 'POST', route: '/checkout', traffic: { peakRps: 1.6 }, ok: '201', clientError: { status: '400', ratio: 0.01 }, median: 0.3, sigma: 0.35 },
  { id: 'api-cart', service: 'checkout', method: 'GET', route: '/api/cart', traffic: { from: [['cart', 0.99]] }, ok: '200', clientError: { status: '404', ratio: 0.005 }, median: 0.012, sigma: 0.4 },
  { id: 'orders', service: 'checkout', method: 'POST', route: '/api/orders', traffic: { from: [['checkout', 0.99]] }, ok: '201', clientError: { status: '409', ratio: 0.01 }, median: 0.25, sigma: 0.35 },
  { id: 'reserve', service: 'inventory', method: 'POST', route: '/api/reserve', traffic: { from: [['orders', 1]] }, ok: '200', clientError: { status: '409', ratio: 0.01 }, median: 0.02, sigma: 0.4 },
  { id: 'charge', service: 'payments', method: 'POST', route: '/api/charge', traffic: { from: [['reserve', 0.99]] }, ok: '200', clientError: { status: '402', ratio: 0.03 }, median: 0.17, sigma: 0.3 },
  { id: 'stock', service: 'inventory', method: 'GET', route: '/api/stock', traffic: { from: [['product', 1], ['home', 0.12]] }, ok: '200', clientError: { status: '404', ratio: 0.003 }, median: 0.009, sigma: 0.5 },
]

/** Histogram bucket bounds (seconds), as client libraries default them, plus +Inf. */
export const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5] as const

/** Traffic at each full hour (UTC) as a share of the daily peak: quiet around 04:00, busy over lunch, busiest in the evening. */
const HOURLY = [0.43, 0.31, 0.22, 0.17, 0.16, 0.18, 0.26, 0.4, 0.56, 0.69, 0.78, 0.84, 0.86, 0.82, 0.77, 0.75, 0.78, 0.85, 0.93, 0.99, 1, 0.92, 0.77, 0.59] as const

/** The day's shape at `t`: a smooth curve (Catmull-Rom) through the hourly shares. */
export function load(t: number): number {
  const hours = t / HOUR
  const i = Math.floor(hours)
  const f = hours - i
  const at = (k: number) => HOURLY[(((i + k) % 24) + 24) % 24]!
  const [a, b, c, d] = [at(-1), at(0), at(1), at(2)]
  return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)))
}

/** Customers' demand at `t`: the day's shape, and the swells and lulls all of the storefront's routes share. */
export function demand(seed: number, t: number): number {
  const swells = 0.05 * wave(seed, 501, t / (95 * MINUTE)) + 0.045 * wave(seed, 502, t / (23 * MINUTE)) + 0.035 * wave(seed, 503, t / (5 * MINUTE))
  return load(t) * (1 + swells)
}

export interface RouteMinute {
  route: Route
  /** Requests in the minute, per pod (two pods). Fractional: the model's expectation. */
  perPod: [number, number]
  /** Share answered 5xx, and the client-error share. */
  serverErrorRatio: number
  clientErrorRatio: number
  /** Latency of good answers: log-normal median and spread. */
  median: number
  sigma: number
  /** Share of requests that hang until a timeout (seconds) and fail: the incident's tail. */
  timeoutShare: number
  timeoutSeconds: number
}

export type ShopMinute = Record<RouteId, RouteMinute>

/** Requests of the minute, both pods. */
export const requests = (rm: RouteMinute): number => rm.perPod[0] + rm.perPod[1]

const BASE_5XX = 0.0003

const minutes = new Map<string, ShopMinute>()

/** What every route does in the minute starting at `minute` (Unix ms, a multiple of 60 000). */
export function shopMinute(seed: number, minute: number): ShopMinute {
  const id = `${seed} ${minute}`
  let known = minutes.get(id)
  if (!known) {
    known = workOut(seed, minute)
    if (minutes.size > 256) minutes.clear()
    minutes.set(id, known)
  }
  return known
}

function workOut(seed: number, minute: number): ShopMinute {
  const m = Math.floor(minute / MINUTE)
  const middle = minute + MINUTE / 2
  const pay = severity('payments', middle)
  const db = severity('database', middle)
  const day = load(middle)
  /** The share of charges the card provider never answers. */
  const unanswered = 0.35 * pay
  const out = {} as ShopMinute
  for (const r of ROUTES) {
    const key = hashStr(r.id)
    let count: number
    if ('peakRps' in r.traffic) {
      count = r.traffic.peakRps * 60 * demand(seed, middle) * (1 + 0.022 * normal(seed, key, m, 1))
      // Customers whose checkout failed press the button again.
      if (r.id === 'checkout') count *= 1 + 0.15 * pay
    } else {
      count = r.traffic.from.reduce((n, [caller, share]) => n + requests(out[caller]) * share, 0)
    }
    const split = 0.5 + 0.03 * (u01(seed, key, m, 2) - 0.5)
    const rm: RouteMinute = {
      route: r,
      perPod: [count * split, count * (1 - split)],
      serverErrorRatio: BASE_5XX * (0.4 + 1.2 * u01(seed, key, m, 3)),
      clientErrorRatio: r.clientError.ratio,
      // A little slower when busy, and drifting a little like everything that shares machines.
      median: r.median * (1 + 0.25 * day * day) * (1 + 0.05 * wave(seed, key, middle / (17 * MINUTE)) + 0.03 * normal(seed, key, m, 4)),
      sigma: r.sigma,
      timeoutShare: 0,
      timeoutSeconds: 0,
    }
    if (r.id === 'charge') {
      rm.median *= 1 + 5 * pay
      rm.sigma += 0.25 * pay
      failSlowly(rm, unanswered, PROVIDER_TIMEOUT_S)
    } else if (r.id === 'orders') {
      rm.median += 0.85 * pay + 0.12 * db
      failSlowly(rm, unanswered * 0.99, PROVIDER_TIMEOUT_S + 0.04)
    } else if (r.id === 'checkout') {
      rm.median += 0.85 * pay + 0.12 * db
      failSlowly(rm, unanswered * 0.98, PROVIDER_TIMEOUT_S + 0.08)
    } else if (r.service === 'inventory') {
      rm.median *= 1 + 9 * db
      rm.sigma += 0.35 * db
      failSlowly(rm, 0.002 * db, 2)
    } else if (r.id === 'product') {
      // The product page waits for its stock line.
      rm.median += 0.09 * db
      rm.sigma += 0.15 * db
    }
    out[r.id] = rm
  }
  return out
}

/** `share` more of the route's requests hang for `seconds` and then answer 5xx. */
function failSlowly(rm: RouteMinute, share: number, seconds: number): void {
  rm.serverErrorRatio += share
  rm.timeoutShare = share
  rm.timeoutSeconds = seconds
}

/** What one route does in a minute. */
export const routeMinute = (seed: number, id: RouteId, minute: number): RouteMinute => shopMinute(seed, minute)[id]

/** Of the orders whose charge failed, the share that waits to be charged again; the other customers give up. */
const KEPT = 0.8
/** Waiting orders charged a minute once the card provider answers again. */
const DRAINED_PER_MINUTE = 45

/**
 * Orders waiting to be charged at `t` because the card provider did not answer: they pile up while
 * a payments incident lasts and are worked off once it is over.
 */
export function backlog(seed: number, t: number): number {
  const w = latestWindow('payments', t)
  if (!w) return 0
  const until = Math.min(t, w.end)
  let waiting = 0
  for (let minute = w.start; minute < until; minute += MINUTE) {
    const { orders } = shopMinute(seed, minute)
    waiting += requests(orders) * orders.timeoutShare * KEPT * Math.min(1, (until - minute) / MINUTE)
  }
  return Math.max(0, waiting - (DRAINED_PER_MINUTE * (t - until)) / MINUTE)
}

/** Standard normal CDF (Abramowitz and Stegun 7.1.26; |error| < 1.5e-7). */
export function phi(x: number): number {
  const z = Math.abs(x) / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * z)
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z)
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y)
}

/** Share of the minute's requests that took at most `le` seconds. */
export function latencyCdf(rm: RouteMinute, le: number): number {
  const ok = phi((Math.log(le) - Math.log(rm.median)) / rm.sigma)
  if (rm.timeoutShare <= 0) return ok
  const slow = phi((Math.log(le) - Math.log(rm.timeoutSeconds)) / 0.02)
  return (1 - rm.timeoutShare) * ok + rm.timeoutShare * slow
}

/** Mean latency of the minute's requests, for the histogram's `_sum`. */
export function latencyMean(rm: RouteMinute): number {
  const ok = rm.median * Math.exp((rm.sigma * rm.sigma) / 2)
  return (1 - rm.timeoutShare) * ok + rm.timeoutShare * rm.timeoutSeconds
}

/** A latency drawn from the minute's distribution, for a span: `u` uniform in [0, 1). */
export function latencySample(rm: RouteMinute, u: number, z: number): number {
  if (u < rm.timeoutShare) return rm.timeoutSeconds * (1 + 0.004 * Math.abs(z))
  return rm.median * Math.exp(rm.sigma * z)
}
