/**
 * The shop's metrics, as a Prometheus server would scrape them every 15 seconds:
 *
 *   http_requests_total{service,route,method,status}           counter   (54 series)
 *   http_request_duration_seconds_bucket/_sum/_count{…,le}     histogram (234 series)
 *   payment_provider_requests_total{provider,outcome}          counter   (6)
 *   pod_cpu_usage_cores, pod_memory_working_set_bytes, up      gauges per pod and the database (27)
 *   checkout_orders_queue_depth                                gauge (1)
 *   pg_connections_active, pg_connections_max, pg_locks_waiting gauges (3)
 *   pg_query_duration_seconds_bucket/_sum/_count{operation}    histogram (26)
 *   inventory_stock_units{warehouse}                           gauge (2)
 *
 * every series also labelled `job` (the service), `instance` (the scraped address) and `pod`. 353
 * series, 4 samples a minute each. Counters restart at 00:00 UTC (the shop deploys at midnight;
 * `rate()` reads a restart as one), so a counter's value is what the day counted up to it:
 * generating a minute walks the day from midnight, at worst 5,760 cheap steps (about 0.1 s).
 */
import { hashStr, normal, u01, wave } from './rng.ts'
import { backlog, BUCKETS, DB_INSTANCE, latencyCdf, latencyMean, load, phi, PODS, requests, ROUTES, SERVICES, shopMinute, type RouteMinute, type Service } from './shop.ts'
import { HOUR, MINUTE, severity } from './schedule.ts'

export type Labels = Record<string, string>
export interface Series {
  labels: Labels
  /** [Unix ms, value], in time order. */
  samples: [number, number][]
}

export const SCRAPE_OFFSETS_S = [0, 15, 30, 45] as const
const DAY = 24 * HOUR

/** The address each target is scraped at, as a cluster's pod network would give it. */
const ADDRESS: Record<string, string> = Object.fromEntries(
  [...SERVICES.flatMap((s) => PODS[s]), DB_INSTANCE].map((pod, i) => [pod, `10.12.${3 + (i % 3)}.${17 + i * 23}:${pod === DB_INSTANCE ? 9187 : 9464}`]),
)
const podLabels = (service: string, pod: string): Labels => ({ job: service, instance: ADDRESS[pod]!, service, pod })

/** What one source of events (a route on a pod, a kind of query) does in a minute, in fractions, as the model says it. */
interface Minute {
  /** Events in the minute. */
  events: number
  /** The share of each outcome but the first, which gets the rest. */
  shares?: readonly number[]
  /** For a histogram: the share of events that took at most each of `BUCKETS`, and the mean duration. */
  cdf?: readonly number[]
  mean?: number
}

/** A source and its counters: one per outcome (in the order of `Minute.shares`), then a histogram's. */
interface Source {
  outcomes: Labels[]
  /** `_bucket` per bound, `_bucket` +Inf, `_count`, `_sum`; empty without a histogram. */
  histogram: Labels[]
  minute: (minute: number) => Minute
}

/**
 * Counts a source's events, which are whole: each has one outcome and one duration, so its
 * counters always add up (the buckets never disagree with the count, as they would if every
 * counter were rounded alone). Fractions are carried over until they make a whole event.
 */
class Tally {
  private due = 0
  private counted = 0
  private seconds = 0
  private readonly outcomeCarry: Float64Array
  private readonly slowerCarry = new Float64Array(BUCKETS.length)
  private readonly outcomes: Float64Array
  /** Events slower than each bound. */
  private readonly slower = new Float64Array(BUCKETS.length)
  private readonly source: Source

  constructor(source: Source) {
    this.source = source
    this.outcomeCarry = new Float64Array(source.outcomes.length)
    this.outcomes = new Float64Array(source.outcomes.length)
  }

  /** A quarter of a minute, the time between two scrapes. */
  advance(m: Minute): void {
    this.due += m.events / SCRAPE_OFFSETS_S.length
    const events = Math.floor(this.due) - this.counted
    this.counted += events
    if (events === 0) return
    let left = events
    let leftShare = 1
    m.shares?.forEach((share, i) => {
      const n = carry(this.outcomeCarry, i, leftShare > 0 ? (left * share) / leftShare : 0)
      this.outcomes[i + 1]! += n
      left -= n
      leftShare -= share
    })
    if (this.outcomes.length) this.outcomes[0]! += left
    if (!m.cdf) return
    this.seconds += events * (m.mean ?? 0)
    // Of the events slower than one bound, those slower than the next.
    let slower = events
    let share = 1
    m.cdf.forEach((atMost, i) => {
      const over = Math.max(0, 1 - atMost)
      slower = carry(this.slowerCarry, i, share > 0 ? (slower * over) / share : 0)
      this.slower[i]! += slower
      share = over
    })
  }

  /** The counters' values now, in the order of `labelsOf`. */
  values(): number[] {
    const out = [...this.outcomes]
    if (this.source.histogram.length) out.push(...[...this.slower].map((n) => this.counted - n), this.counted, this.counted, round(this.seconds, 3))
    return out
  }
}

/** Add `x` to the fraction kept at `i` and take out the whole part. */
function carry(kept: Float64Array, i: number, x: number): number {
  const sum = kept[i]! + x
  const whole = Math.floor(sum + 1e-9)
  kept[i] = sum - whole
  return whole
}

const labelsOf = (s: Source): Labels[] => [...s.outcomes, ...s.histogram]

/** The labels of a histogram's series, in the order `Tally.values` gives them. */
const histogramOf = (name: string, labels: Labels): Labels[] => [
  ...[...BUCKETS.map(String), '+Inf'].map((le) => ({ __name__: `${name}_bucket`, ...labels, le })),
  { __name__: `${name}_count`, ...labels },
  { __name__: `${name}_sum`, ...labels },
]

/** One gauge: its value at an instant. */
interface Gauge {
  labels: Labels
  at: (t: number) => number
}

interface Model {
  sources: Source[]
  gauges: Gauge[]
}

/** The database's queries in a minute: selects follow stock reads, updates follow reservations. */
function dbMinute(seed: number, op: 'select' | 'update', minute: number) {
  const { stock, reserve } = shopMinute(seed, minute)
  const count = op === 'select' ? requests(stock) * 1.2 : requests(reserve) * 2
  const db = severity('database', minute + MINUTE / 2)
  const m = Math.floor(minute / MINUTE)
  const median = (op === 'select' ? 0.0018 : 0.0055) * (1 + 24 * db) * (1 + 0.04 * normal(seed, hashStr(op), m, 9))
  return { count, median, sigma: 0.5 + 0.45 * db }
}

/** Share of the database's queries that took at most `le` seconds (log-normal, no timeout tail). */
const pgCdf = (d: { median: number; sigma: number }, le: number) => phi((Math.log(le) - Math.log(d.median)) / d.sigma)

const MiB = 1024 * 1024
/** Noise that differs from scrape to scrape (standard normal), by what it is for. */
const jitter = (seed: number, key: number, t: number, what: number) => normal(seed, key, Math.floor(t / 15_000), what)

/** A day of orders at the smooth daily shape, as the running share of the day sold by each minute since 02:00. */
const SOLD_BY_MINUTE: readonly number[] = (() => {
  const out = [0]
  for (let i = 0; i < 1440; i++) out.push(out[i]! + load(2 * HOUR + i * MINUTE))
  return out.map((v) => v / out[1440]!)
})()

function model(seed: number): Model {
  const sources: Source[] = []
  const gauges: Gauge[] = []

  for (const r of ROUTES) {
    PODS[r.service].forEach((pod, p) => {
      const base = { ...podLabels(r.service, pod), route: r.route, method: r.method }
      sources.push({
        outcomes: [r.ok, r.clientError.status, '500'].map((status) => ({ __name__: 'http_requests_total', ...base, status })),
        histogram: histogramOf('http_request_duration_seconds', base),
        minute: (minute) => {
          const rm = shopMinute(seed, minute)[r.id]
          return { events: rm.perPod[p]!, shares: [rm.clientErrorRatio, rm.serverErrorRatio], cdf: BUCKETS.map((le) => latencyCdf(rm, le)), mean: latencyMean(rm) }
        },
      })
    })
  }

  // What the card provider answered, as payments counts it: a charge is taken, declined (402 to the customer) or never answered.
  PODS.payments.forEach((pod, p) => {
    sources.push({
      outcomes: ['ok', 'declined', 'timeout'].map((outcome) => ({ __name__: 'payment_provider_requests_total', ...podLabels('payments', pod), provider: 'card-provider', outcome })),
      histogram: [],
      minute: (minute) => {
        const { charge } = shopMinute(seed, minute)
        return { events: charge.perPod[p]!, shares: [charge.clientErrorRatio, charge.timeoutShare] }
      },
    })
  })

  const db = podLabels('postgres', DB_INSTANCE)
  for (const operation of ['select', 'update'] as const) {
    sources.push({
      outcomes: [],
      histogram: histogramOf('pg_query_duration_seconds', { ...db, operation }),
      minute: (minute) => {
        const d = dbMinute(seed, operation, minute)
        return { events: d.count, cdf: BUCKETS.map((le) => pgCdf(d, le)), mean: d.median * Math.exp((d.sigma * d.sigma) / 2) }
      },
    })
  }

  // Gauges per pod. A payments incident leaves CPU alone (its pods wait, they do not work) and holds
  // requests in memory; a database incident keeps Postgres and inventory busy.
  const cpuAtPeak: Record<Service, number> = { frontend: 1.35, checkout: 0.42, payments: 0.16, inventory: 0.74 }
  const memory: Record<Service, number> = { frontend: 610, checkout: 440, payments: 230, inventory: 360 }
  for (const service of SERVICES) {
    PODS[service].forEach((pod) => {
      const k = hashStr(pod)
      const labels = podLabels(service, pod)
      gauges.push({
        labels: { __name__: 'pod_cpu_usage_cores', ...labels },
        at: (t) => {
          const own = 1 + 0.06 * wave(seed, k, t / (11 * MINUTE)) + 0.03 * jitter(seed, k, t, 11)
          const db = service === 'inventory' ? 0.3 * severity('database', t) : 0
          return round(Math.max(0.01, cpuAtPeak[service] * (0.12 + 0.88 * load(t)) * own + db), 4)
        },
      })
      gauges.push({
        labels: { __name__: 'pod_memory_working_set_bytes', ...labels },
        at: (t) => {
          // checkout leaks a little and is reset by the midnight deploy; every pod's garbage collector draws its saw.
          const leak = service === 'checkout' ? (7 * (t % DAY)) / HOUR : 0
          const period = 9 + (k % 9)
          const saw = 0.09 * memory[service] * (((t / MINUTE + (k % 97)) % period) / period)
          const held = service === 'payments' ? 70 * severity('payments', t) : 0
          return Math.round((memory[service] + leak + saw + held + 1.5 * jitter(seed, k, t, 12)) * MiB)
        },
      })
      gauges.push({ labels: { __name__: 'up', ...labels }, at: () => 1 })
    })
  }
  gauges.push({ labels: { __name__: 'up', ...db }, at: () => 1 })
  gauges.push({
    labels: { __name__: 'pod_cpu_usage_cores', ...db },
    at: (t) => round(Math.max(0.02, 2.1 * (0.15 + 0.85 * load(t)) * (1 + 0.05 * wave(seed, 77, t / (13 * MINUTE)) + 0.025 * jitter(seed, 77, t, 13)) + 0.9 * severity('database', t)), 4),
  })
  gauges.push({ labels: { __name__: 'pod_memory_working_set_bytes', ...db }, at: (t) => Math.round((6240 + 90 * wave(seed, 78, t / (47 * MINUTE)) + 6 * jitter(seed, 78, t, 14)) * MiB) })

  gauges.push({
    labels: { __name__: 'checkout_orders_queue_depth', ...podLabels('checkout', PODS.checkout[0]!), queue: 'orders' },
    at: (t) => Math.round(1 + 4 * load(t) + Math.abs(jitter(seed, 90, t, 15)) + backlog(seed, t)),
  })
  gauges.push({
    labels: { __name__: 'pg_connections_active', ...db },
    at: (t) => {
      // Queries that wait keep their connection, so the pool fills up long before the locks are at their worst.
      const full = Math.min(1, 1.5 * severity('database', t))
      const usual = 18 + 36 * load(t) + 3 * wave(seed, 91, t / (9 * MINUTE)) + 1.6 * jitter(seed, 91, t, 16)
      return Math.round(Math.min(100, (1 - full) * usual + full * (94 + 6 * u01(seed, 91, Math.floor(t / 15_000), 17))))
    },
  })
  gauges.push({ labels: { __name__: 'pg_connections_max', ...db }, at: () => 100 })
  gauges.push({
    labels: { __name__: 'pg_locks_waiting', ...db },
    at: (t) => {
      const quiet = u01(seed, 92, Math.floor(t / 15_000), 18) < 0.12 ? 1 : 0
      return Math.round(quiet + severity('database', t) * (34 + 12 * wave(seed, 93, t / (2 * MINUTE)) + 4 * jitter(seed, 92, t, 19)))
    },
  })
  // Units on the shelves: sold through the day, a delivery booked in pallet by pallet from 02:00.
  for (const [warehouse, full, dailySales] of [['ams', 86_000, 61_000], ['iad', 64_000, 38_000]] as const) {
    gauges.push({
      labels: { __name__: 'inventory_stock_units', ...podLabels('inventory', PODS.inventory[0]!), warehouse },
      at: (t) => {
        const sinceDelivery = (((t - 2 * HOUR) % DAY) + DAY) % DAY
        const pallets = Math.min(12, 1 + Math.floor(sinceDelivery / (6 * MINUTE)))
        const sold = SOLD_BY_MINUTE[Math.floor(sinceDelivery / MINUTE)]!
        return Math.round(full - dailySales * (1 - pallets / 12) - dailySales * sold)
      },
    })
  }
  return { sources, gauges }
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
  return [...m.sources.flatMap(labelsOf), ...m.gauges.map((g) => g.labels)]
}

/**
 * The samples of every series for the minutes in [from, to) (Unix ms, multiples of a minute), four
 * per minute and series. Counting starts at the midnight before `from`, whichever run asks, so a
 * minute has the same values alone and inside a longer range.
 */
export function metricsBetween(seed: number, from: number, to: number): Series[] {
  if (from % MINUTE !== 0 || to % MINUTE !== 0 || to <= from) throw new Error('metricsBetween: from and to must be whole minutes, from < to')
  const m = modelOf(seed)
  const counters: Series[] = m.sources.flatMap(labelsOf).map((labels) => ({ labels, samples: [] }))
  const gauges: Series[] = m.gauges.map((g) => ({ labels: g.labels, samples: [] }))
  let tallies: Tally[] = []
  for (let minute = Math.floor(from / DAY) * DAY; minute < to; minute += MINUTE) {
    if (minute % DAY === 0) tallies = m.sources.map((s) => new Tally(s))
    const shapes = m.sources.map((s) => s.minute(minute))
    for (const s of SCRAPE_OFFSETS_S) {
      const t = minute + s * 1000
      if (t >= from) {
        let i = 0
        for (const tally of tallies) for (const v of tally.values()) counters[i++]!.samples.push([t, v])
        m.gauges.forEach((g, k) => gauges[k]!.samples.push([t, g.at(t)]))
      }
      tallies.forEach((tally, k) => tally.advance(shapes[k]!))
    }
  }
  return [...counters, ...gauges]
}

/** The metrics of one minute: what the feeder sends at the minute's end. */
export const metricsForMinute = (seed: number, minute: number): Series[] => metricsBetween(seed, minute, minute + MINUTE)
