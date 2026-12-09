/**
 * The shop's metrics, as a Prometheus server would scrape them every 15 seconds:
 *
 *   http_requests_total{service,route,method,status}           counter   (54 series)
 *   http_request_duration_seconds_bucket/_sum/_count{…,le}     histogram (234 series)
 *   pod_cpu_usage_cores, pod_memory_working_set_bytes, up     gauges per pod and the database (27)
 *   checkout_orders_queue_depth                                gauge (1)
 *   pg_connections_active, pg_connections_max, pg_locks_waiting gauges (3)
 *   pg_query_duration_seconds_bucket/_sum/_count{operation}    histogram (26)
 *   inventory_stock_units{warehouse}                           gauge (2)
 *
 * every series also labelled `job` (the service), `instance` and `pod`. 347 series, 4 samples a
 * minute each. Counters restart at 00:00 UTC (the shop deploys at midnight; `rate()` reads a
 * restart as one), so a counter's value is the sum of the day's minutes up to it: generating a
 * minute walks the day from midnight, about 1,440 cheap steps at worst.
 */
import { hashStr, normal, u01 } from './rng.ts'
import { DB_INSTANCE, BUCKETS, latencyCdf, latencyMean, load, phi, PODS, routeMinute, ROUTES, SERVICES, type RouteMinute, type Service } from './shop.ts'
import { minutesSinceEnd, MINUTE, severity, windowAt } from './schedule.ts'

export type Labels = Record<string, string>
export interface Series {
  labels: Labels
  /** [Unix ms, value], in time order. */
  samples: [number, number][]
}

export const SCRAPE_OFFSETS_S = [0, 15, 30, 45] as const
const DAY = 24 * 60 * MINUTE

const podLabels = (service: string, pod: string): Labels => ({ job: service, instance: pod, service, pod })

/** One counter: a name, its labels, and its increment in a minute. */
interface Counter {
  labels: Labels
  inc: (minute: number) => number
}

/** One gauge: its value at an instant. */
interface Gauge {
  labels: Labels
  at: (t: number) => number
}

interface Model {
  counters: Counter[]
  gauges: Gauge[]
}

/** The per-minute route model, computed once per (route, minute) and shared by every counter of the route. */
function routeCache(seed: number) {
  const cache = new Map<string, RouteMinute>()
  return (i: number, minute: number): RouteMinute => {
    const k = `${i}:${minute}`
    let v = cache.get(k)
    if (!v) {
      v = routeMinute(seed, ROUTES[i]!, minute)
      if (cache.size > 64) cache.clear()
      cache.set(k, v)
    }
    return v
  }
}

/** The database's queries in a minute: selects follow stock reads, updates follow reservations. */
function dbMinute(seed: number, rm: (i: number, minute: number) => RouteMinute, op: 'select' | 'update', minute: number) {
  const stock = ROUTES.findIndex((r) => r.route === '/api/stock')
  const reserve = ROUTES.findIndex((r) => r.route === '/api/reserve')
  const src = rm(op === 'select' ? stock : reserve, minute)
  const count = (src.perPod[0] + src.perPod[1]) * (op === 'select' ? 1.2 : 2)
  const db = Math.max(severity('database', minute), severity('database', minute + 30_000))
  const m = Math.floor(minute / MINUTE)
  const median = (op === 'select' ? 0.0018 : 0.0055) * (1 + 24 * db) * Math.exp(0.05 * normal(seed, hashStr(op), m, 9))
  return { count, median, sigma: 0.5 + 0.45 * db }
}

/** Share of the database's queries that took at most `le` seconds (log-normal, no timeout tail). */
const pgCdf = (d: { median: number; sigma: number }, le: number) => phi((Math.log(le) - Math.log(d.median)) / d.sigma)

function model(seed: number): Model {
  const rm = routeCache(seed)
  const counters: Counter[] = []
  const gauges: Gauge[] = []

  ROUTES.forEach((r, i) => {
    PODS[r.service].forEach((pod, p) => {
      const base = { ...podLabels(r.service, pod), route: r.route, method: r.method }
      const n = (minute: number) => rm(i, minute).perPod[p]!
      const statuses: [string, (x: RouteMinute) => number][] = [
        [r.ok, (x) => 1 - x.serverErrorRatio - x.clientErrorRatio],
        [r.clientError.status, (x) => x.clientErrorRatio],
        ['500', (x) => x.serverErrorRatio],
      ]
      for (const [status, share] of statuses) {
        counters.push({ labels: { __name__: 'http_requests_total', ...base, status }, inc: (minute) => n(minute) * share(rm(i, minute)) })
      }
      for (const le of BUCKETS) {
        counters.push({ labels: { __name__: 'http_request_duration_seconds_bucket', ...base, le: String(le) }, inc: (minute) => n(minute) * latencyCdf(rm(i, minute), le) })
      }
      counters.push({ labels: { __name__: 'http_request_duration_seconds_bucket', ...base, le: '+Inf' }, inc: n })
      counters.push({ labels: { __name__: 'http_request_duration_seconds_count', ...base }, inc: n })
      counters.push({ labels: { __name__: 'http_request_duration_seconds_sum', ...base }, inc: (minute) => n(minute) * latencyMean(rm(i, minute)) })
    })
  })

  const db = podLabels('postgres', DB_INSTANCE)
  for (const op of ['select', 'update'] as const) {
    const d = (minute: number) => dbMinute(seed, rm, op, minute)
    for (const le of BUCKETS) counters.push({ labels: { __name__: 'pg_query_duration_seconds_bucket', ...db, operation: op, le: String(le) }, inc: (minute) => d(minute).count * pgCdf(d(minute), le) })
    counters.push({ labels: { __name__: 'pg_query_duration_seconds_bucket', ...db, operation: op, le: '+Inf' }, inc: (minute) => d(minute).count })
    counters.push({ labels: { __name__: 'pg_query_duration_seconds_count', ...db, operation: op }, inc: (minute) => d(minute).count })
    counters.push({ labels: { __name__: 'pg_query_duration_seconds_sum', ...db, operation: op }, inc: (minute) => d(minute).count * d(minute).median * Math.exp((d(minute).sigma * d(minute).sigma) / 2) })
  }

  // Gauges per pod.
  const cpuBase: Record<Service, number> = { frontend: 0.42, checkout: 0.22, payments: 0.14, inventory: 0.3 }
  const memBase: Record<Service, number> = { frontend: 410, checkout: 300, payments: 230, inventory: 270 }
  const MiB = 1024 * 1024
  for (const service of SERVICES) {
    PODS[service].forEach((pod) => {
      const k = hashStr(pod)
      const labels = podLabels(service, pod)
      gauges.push({
        labels: { __name__: 'pod_cpu_usage_cores', ...labels },
        at: (t) => {
          const pay = service === 'payments' ? 0.25 * severity('payments', t) : 0
          const db = service === 'inventory' ? 0.35 * severity('database', t) : 0
          return round(Math.max(0.01, cpuBase[service] * (0.25 + 0.75 * load(t)) * (1 + 0.08 * normal(seed, k, Math.floor(t / 15_000), 11)) + pay + db), 4)
        },
      })
      gauges.push({
        labels: { __name__: 'pod_memory_working_set_bytes', ...labels },
        at: (t) => {
          const sinceMidnight = (t % DAY) / 3_600_000
          // checkout leaks a little and is reset by the midnight deploy; everything has a GC sawtooth.
          const leak = service === 'checkout' ? 6 * sinceMidnight : 0
          const saw = 28 * (((t / MINUTE + (k % 7)) % 7) / 7)
          return Math.round((memBase[service] + leak + saw + 4 * normal(seed, k, Math.floor(t / 15_000), 12)) * MiB)
        },
      })
      gauges.push({ labels: { __name__: 'up', ...labels }, at: () => 1 })
    })
  }
  gauges.push({ labels: { __name__: 'up', ...db }, at: () => 1 })
  gauges.push({
    labels: { __name__: 'pod_cpu_usage_cores', ...db },
    at: (t) => round(Math.max(0.02, 0.55 * (0.3 + 0.7 * load(t)) * (1 + 0.06 * normal(seed, 77, Math.floor(t / 15_000), 13)) + 1.3 * severity('database', t)), 4),
  })
  gauges.push({ labels: { __name__: 'pod_memory_working_set_bytes', ...db }, at: (t) => Math.round((1640 + 12 * normal(seed, 78, Math.floor(t / 15_000), 14)) * MiB) })

  const checkout = PODS.checkout[0]!
  gauges.push({
    labels: { __name__: 'checkout_orders_queue_depth', ...podLabels('checkout', checkout), queue: 'orders' },
    at: (t) => {
      const base = 3 + 5 * load(t) + 1.5 * Math.abs(normal(seed, 90, Math.floor(t / 15_000), 15))
      const w = windowAt('payments', t)
      if (w) return Math.round(base + 27 * ((t - w.start) / MINUTE) * severity('payments', t))
      const since = minutesSinceEnd('payments', t)
      // Drains over six minutes from the depth it reached (about 300).
      if (since < 6) return Math.round(base + 300 * (1 - since / 6))
      return Math.round(base)
    },
  })
  gauges.push({
    labels: { __name__: 'pg_connections_active', ...db },
    at: (t) => {
      const s = severity('database', t)
      const normalUse = 16 + 26 * load(t) + 3 * normal(seed, 91, Math.floor(t / 15_000), 16)
      return Math.round(Math.min(100, (1 - s) * normalUse + s * (91 + 8 * u01(seed, 91, Math.floor(t / 15_000), 17))))
    },
  })
  gauges.push({ labels: { __name__: 'pg_connections_max', ...db }, at: () => 100 })
  gauges.push({
    labels: { __name__: 'pg_locks_waiting', ...db },
    at: (t) => {
      const s = severity('database', t)
      const quiet = u01(seed, 92, Math.floor(t / 15_000), 18) < 0.15 ? 1 : 0
      return Math.round(quiet + s * (28 + 30 * u01(seed, 92, Math.floor(t / 15_000), 19)))
    },
  })
  for (const [warehouse, capacity] of [['ams', 5200], ['iad', 7400]] as const) {
    gauges.push({
      labels: { __name__: 'inventory_stock_units', ...podLabels('inventory', PODS.inventory[0]!), warehouse },
      at: (t) => {
        // Restocked at 02:00 UTC; sold through the day, faster at the peak.
        const h = (((t - 2 * 3_600_000) % DAY) + DAY) % DAY / 3_600_000
        const sold = capacity * 0.55 * (h / 24 - (0.12 * Math.sin((2 * Math.PI * h) / 24)))
        return Math.max(0, Math.round(capacity - sold))
      },
    })
  }
  return { counters, gauges }
}

const round = (x: number, digits: number) => Math.round(x * 10 ** digits) / 10 ** digits

const models = new Map<number, Model>()
function modelOf(seed: number): Model {
  let m = models.get(seed)
  if (!m) {
    m = model(seed)
    models.set(seed, m)
  }
  return m
}

/** Every series of the shop, once, without samples: the label sets (for the cardinality test and the README). */
export function seriesLabels(seed: number): Labels[] {
  const m = modelOf(seed)
  return [...m.counters.map((c) => c.labels), ...m.gauges.map((g) => g.labels)]
}

/**
 * The samples of every series for the minutes in [from, to) (Unix ms, multiples of a minute),
 * four per minute and series. `to - from` may span at most one UTC day boundary per call's
 * walk; any range works, it is only slower when long.
 */
export function metricsBetween(seed: number, from: number, to: number): Series[] {
  if (from % MINUTE !== 0 || to % MINUTE !== 0 || to <= from) throw new Error('metricsBetween: from and to must be whole minutes, from < to')
  const m = modelOf(seed)
  const out: Series[] = [...m.counters, ...m.gauges].map((s) => ({ labels: s.labels, samples: [] }))
  const cum = new Float64Array(m.counters.length)
  let day = Math.floor(from / DAY) * DAY
  let minute = day
  for (; minute < to; minute += MINUTE) {
    if (minute % DAY === 0 && minute !== day) {
      cum.fill(0)
      day = minute
    }
    const emit = minute >= from
    for (let i = 0; i < m.counters.length; i++) {
      const inc = Math.max(0, m.counters[i]!.inc(minute))
      if (emit) {
        const before = cum[i]!
        for (const s of SCRAPE_OFFSETS_S) {
          const v = before + (inc * s) / 60
          out[i]!.samples.push([minute + s * 1000, isSum(m.counters[i]!) ? round(v, 3) : Math.floor(v)])
        }
      }
      cum[i] = cum[i]! + inc
    }
    if (emit) {
      for (let g = 0; g < m.gauges.length; g++) {
        for (const s of SCRAPE_OFFSETS_S) {
          const t = minute + s * 1000
          out[m.counters.length + g]!.samples.push([t, m.gauges[g]!.at(t)])
        }
      }
    }
  }
  return out
}

const isSum = (c: Counter) => c.labels.__name__!.endsWith('_sum')

/** The metrics of one minute: what the feeder sends at the minute's end. */
export const metricsForMinute = (seed: number, minute: number): Series[] => metricsBetween(seed, minute, minute + MINUTE)
