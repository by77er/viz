/**
 * The fictional shop: four services and a database, their routes, and what each route does in
 * a given minute (requests, error ratio, latency). Metrics, traces and logs are all drawn from
 * this one model, so a spike in a chart has matching error spans and error log lines.
 */
import { hashStr, normal, u01 } from './rng.ts'
import { minutesSinceEnd, MINUTE, severity } from './schedule.ts'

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

export interface Route {
  service: Service
  method: 'GET' | 'POST'
  route: string
  /** Requests a second at the daily peak, all pods together. */
  peakRps: number
  /** Status of a good answer, and the client-error status with its share. */
  ok: string
  clientError: { status: string; ratio: number }
  /** Median latency in seconds, and the spread of its log-normal. */
  median: number
  sigma: number
}

export const ROUTES: readonly Route[] = [
  { service: 'frontend', method: 'GET', route: '/', peakRps: 9, ok: '200', clientError: { status: '404', ratio: 0.002 }, median: 0.045, sigma: 0.45 },
  { service: 'frontend', method: 'GET', route: '/product/{id}', peakRps: 7, ok: '200', clientError: { status: '404', ratio: 0.02 }, median: 0.06, sigma: 0.5 },
  { service: 'frontend', method: 'GET', route: '/cart', peakRps: 2.5, ok: '200', clientError: { status: '401', ratio: 0.01 }, median: 0.05, sigma: 0.45 },
  { service: 'frontend', method: 'POST', route: '/checkout', peakRps: 0.7, ok: '201', clientError: { status: '400', ratio: 0.01 }, median: 0.32, sigma: 0.35 },
  { service: 'checkout', method: 'GET', route: '/api/cart', peakRps: 2.5, ok: '200', clientError: { status: '404', ratio: 0.005 }, median: 0.012, sigma: 0.4 },
  { service: 'checkout', method: 'POST', route: '/api/orders', peakRps: 0.7, ok: '201', clientError: { status: '409', ratio: 0.01 }, median: 0.26, sigma: 0.35 },
  { service: 'payments', method: 'POST', route: '/api/charge', peakRps: 0.7, ok: '200', clientError: { status: '402', ratio: 0.03 }, median: 0.18, sigma: 0.3 },
  { service: 'inventory', method: 'GET', route: '/api/stock', peakRps: 7.5, ok: '200', clientError: { status: '404', ratio: 0.003 }, median: 0.009, sigma: 0.5 },
  { service: 'inventory', method: 'POST', route: '/api/reserve', peakRps: 0.7, ok: '200', clientError: { status: '409', ratio: 0.01 }, median: 0.022, sigma: 0.4 },
]

/** Histogram bucket bounds (seconds), as client libraries default them, plus +Inf. */
export const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5] as const

/**
 * Traffic as a share of the daily peak at `t`: low around 05:00 UTC, highest around 17:00 UTC,
 * weekends at three quarters. Smooth, so a minute's shape is the same whichever run makes it.
 */
export function load(t: number): number {
  const d = new Date(t)
  const hour = d.getUTCHours() + d.getUTCMinutes() / 60
  const day = 0.5 + 0.5 * Math.cos((2 * Math.PI * (hour - 17)) / 24)
  const weekend = d.getUTCDay() === 0 || d.getUTCDay() === 6 ? 0.75 : 1
  return (0.22 + 0.78 * day) * weekend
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

const BASE_5XX = 0.0008

/** What one route does in the minute starting at `minute` (Unix ms, a multiple of 60 000). */
export function routeMinute(seed: number, r: Route, minute: number): RouteMinute {
  const key = hashStr(`${r.service} ${r.method} ${r.route}`)
  const m = Math.floor(minute / MINUTE)
  const noise = Math.exp(0.07 * normal(seed, key, m, 1))
  const rpm = r.peakRps * 60 * load(minute) * noise
  const split = 0.5 + 0.04 * (u01(seed, key, m, 2) - 0.5)
  const pay = Math.max(severity('payments', minute), severity('payments', minute + 30_000))
  const db = Math.max(severity('database', minute), severity('database', minute + 30_000))
  let serverErrorRatio = BASE_5XX * (0.5 + u01(seed, key, m, 3))
  let median = r.median * Math.exp(0.05 * normal(seed, key, m, 4))
  let sigma = r.sigma
  let timeoutShare = 0
  let timeoutSeconds = 0
  const payFail = 0.32 * pay
  if (r.service === 'payments') {
    serverErrorRatio += payFail
    median *= 1 + 7 * pay
    sigma += 0.25 * pay
    timeoutShare = payFail
    timeoutSeconds = 3
  } else if (r.service === 'checkout' && r.route === '/api/orders') {
    serverErrorRatio += payFail * 0.97
    median += 1.3 * pay
    timeoutShare = payFail * 0.97
    timeoutSeconds = 3.05
  } else if (r.service === 'frontend' && r.route === '/checkout') {
    serverErrorRatio += payFail * 0.95
    median += 1.3 * pay
    timeoutShare = payFail * 0.95
    timeoutSeconds = 3.1
  }
  if (r.service === 'inventory') {
    median *= 1 + 9 * db
    sigma += 0.35 * db
    serverErrorRatio += 0.015 * db
    timeoutShare = 0.01 * db
    timeoutSeconds = 2
  } else if (r.service === 'frontend' && r.route === '/product/{id}') {
    median += 0.08 * db
  }
  // After the payments incident the order queue drains: a little extra latency for a while.
  const since = minutesSinceEnd('payments', minute)
  if (r.service === 'checkout' && since > 0 && since < 5) median *= 1 + 0.3 * (1 - since / 5)
  return { route: r, perPod: [rpm * split, rpm * (1 - split)], serverErrorRatio: Math.min(serverErrorRatio, 0.9), clientErrorRatio: r.clientError.ratio, median, sigma, timeoutShare, timeoutSeconds }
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
  const slow = phi((Math.log(le) - Math.log(rm.timeoutSeconds)) / 0.05)
  return (1 - rm.timeoutShare) * ok + rm.timeoutShare * slow
}

/** Mean latency of the minute's requests, for the histogram's `_sum`. */
export function latencyMean(rm: RouteMinute): number {
  const ok = rm.median * Math.exp((rm.sigma * rm.sigma) / 2)
  return (1 - rm.timeoutShare) * ok + rm.timeoutShare * rm.timeoutSeconds
}

/** A latency drawn from the minute's distribution, for a span: `u` uniform in [0, 1). */
export function latencySample(rm: RouteMinute, u: number, z: number): number {
  if (u < rm.timeoutShare) return rm.timeoutSeconds * (1 + 0.01 * z)
  return rm.median * Math.exp(rm.sigma * z)
}
