import { describe, expect, it } from 'vitest'
import { metricsBetween, metricsForMinute, seriesLabels, type Series } from '../src/metrics.ts'
import { logLines, minuteSignals } from '../src/otlp.ts'
import { encodeWriteRequest, remoteWriteBody } from '../src/prw.ts'
import { HOUR, latestWindow, MINUTE, PLANS, severity, windowAt, windowsBetween, type IncidentKind, type IncidentWindow } from '../src/schedule.ts'
import { DEFAULT_SEED, ROUTES } from '../src/shop.ts'
import { visitsForMinute } from '../src/visits.ts'

const SEED = DEFAULT_SEED
const at = (h: number, m: number, day = 31) => Date.UTC(2026, 11, day, h, m)
const DAY = at(0, 0)
const key = (s: Series) => JSON.stringify(Object.entries(s.labels).sort())
const find = (series: Series[], name: string, labels: Record<string, string> = {}) =>
  series.filter((s) => s.labels.__name__ === name && Object.entries(labels).every(([k, v]) => s.labels[k] === v))
/** Sum over series of the increase across the range (first to last sample). */
const increase = (series: Series[]) => series.reduce((n, s) => n + (s.samples.at(-1)![1] - s.samples[0]![1]), 0)
const lastOf = (name: string, t: number) => find(metricsForMinute(SEED, t), name)[0]!.samples.at(-1)![1]

/** The bad incident of each kind in the evening that was recorded, and the minute in its middle. */
const bad = (kind: IncidentKind) => windowsBetween(at(20, 0), at(22, 0)).find((w) => w.kind === kind && w.peak > 0.8 && w.end - w.start >= 10 * MINUTE)
// Without one a test says so ("determinism"); the file has to load for that.
const middle = (w: IncidentWindow | undefined) => (w ? Math.floor((w.start + w.end) / 2 / MINUTE) * MINUTE : at(21, 0))
const PAYMENTS = middle(bad('payments'))
const DATABASE = middle(bad('database'))
/** An hour of the same day with nothing wrong in it nor in the hour before, and its first minute. */
const QUIET_HOUR = Array.from({ length: 60 }, (_, i) => at(6, 30) + i * MINUTE)
const QUIET = QUIET_HOUR[0]!

describe('determinism', () => {
  it('the evening that was recorded has its two bad incidents: the seed of the schedule is the recording\'s', () => {
    expect(bad('payments')).toBeDefined()
    expect(bad('database')).toBeDefined()
  })

  it('the same seed and minute give the same samples, bytes included', () => {
    const a = metricsForMinute(SEED, at(17, 25))
    const b = metricsForMinute(SEED, at(17, 25))
    expect(b).toEqual(a)
    expect(remoteWriteBody(b)).toEqual(remoteWriteBody(a))
    expect(JSON.stringify(minuteSignals(SEED, at(17, 25)))).toBe(JSON.stringify(minuteSignals(SEED, at(17, 25))))
  })

  it('another seed gives other data', () => {
    expect(metricsForMinute(SEED + 1, at(17, 25))).not.toEqual(metricsForMinute(SEED, at(17, 25)))
    expect(minuteSignals(SEED + 1, at(17, 25)).visits[0]!.traceId).not.toBe(minuteSignals(SEED, at(17, 25)).visits[0]!.traceId)
  })

  it('a minute sent alone (the feeder) equals the same minute inside a longer range (the backfill, the snapshot)', () => {
    const alone = metricsForMinute(SEED, at(10, 3))
    const inRange = metricsBetween(SEED, at(9, 40), at(10, 10))
    expect(inRange).toHaveLength(alone.length)
    for (const s of alone) {
      const other = inRange.find((x) => key(x) === key(s))!
      expect(other.samples.filter(([t]) => t >= at(10, 3) && t < at(10, 4))).toEqual(s.samples)
    }
  })

  it('across midnight: counters restart at 00:00 UTC, and the range equals its two halves', () => {
    const whole = metricsBetween(SEED, at(23, 50, 23), at(0, 10, 24))
    const after = metricsBetween(SEED, at(0, 0, 24), at(0, 10, 24))
    const reqs = find(whole, 'http_requests_total', { route: '/', status: '200' })[0]!
    expect(reqs.samples.find(([t]) => t === at(0, 0, 24))![1]).toBe(0)
    expect(reqs.samples.find(([t]) => t === at(23, 59, 23))![1]).toBeGreaterThan(1000)
    for (const s of after) {
      const other = whole.find((x) => key(x) === key(s))!
      expect(other.samples.filter(([t]) => t >= at(0, 0, 24))).toEqual(s.samples)
    }
  })
})

describe('shape and cardinality', () => {
  it('353 distinct series, far inside the per-tenant default of 1,000,000 active series', () => {
    const labels = seriesLabels(SEED)
    expect(labels.length).toBe(353)
    expect(new Set(labels.map((l) => JSON.stringify(Object.entries(l).sort()))).size).toBe(353)
    for (const l of labels) expect(Object.keys(l).length).toBeLessThanOrEqual(10)
  })

  it('four samples a minute, 15 s apart, inside the minute', () => {
    const m = at(12, 1)
    for (const s of metricsForMinute(SEED, m)) expect(s.samples.map(([t]) => t - m)).toEqual([0, 15_000, 30_000, 45_000])
  })

  it('counters never decrease within a day, through an incident too', () => {
    for (const s of metricsBetween(SEED, PAYMENTS - HOUR, PAYMENTS + HOUR).filter((x) => /_total$|_bucket$|_count$|_sum$/.test(x.labels.__name__!))) {
      for (let i = 1; i < s.samples.length; i++) expect(s.samples[i]![1], key(s)).toBeGreaterThanOrEqual(s.samples[i - 1]![1])
    }
  })

  it('every scrape adds up: buckets cumulative, +Inf equal to _count, and to the requests of every status', () => {
    const series = metricsBetween(SEED, PAYMENTS - 2 * MINUTE, PAYMENTS + 2 * MINUTE)
    const les = ['0.005', '0.01', '0.025', '0.05', '0.1', '0.25', '0.5', '1', '2.5', '5', '+Inf']
    const counts = find(series, 'http_request_duration_seconds_count')
    expect(counts.length).toBe(ROUTES.length * 2)
    for (const count of counts) {
      const { pod, route } = count.labels as { pod: string; route: string }
      const buckets = find(series, 'http_request_duration_seconds_bucket', { pod, route })
      const statuses = find(series, 'http_requests_total', { pod, route })
      expect(statuses.length).toBe(3)
      for (let i = 0; i < count.samples.length; i++) {
        const values = les.map((le) => buckets.find((b) => b.labels.le === le)!.samples[i]![1])
        for (let k = 1; k < values.length; k++) expect(values[k], `${pod} ${route}`).toBeGreaterThanOrEqual(values[k - 1]!)
        expect(values.at(-1)).toBe(count.samples[i]![1])
        expect(statuses.reduce((n, s) => n + s.samples[i]![1], 0), `${pod} ${route}`).toBe(count.samples[i]![1])
      }
    }
  })

  it('more traffic at the evening peak than before dawn', () => {
    const inTen = (from: number) => increase(find(metricsBetween(SEED, from, from + 10 * MINUTE), 'http_requests_total', { service: 'frontend' }))
    expect(inTen(at(19, 40)) / inTen(at(4, 0))).toBeGreaterThan(2.5)
  })

  it('the Remote Write body decodes back to the series and samples', () => {
    const series = metricsForMinute(SEED, at(12, 1)).slice(0, 5)
    const decoded = decodeWriteRequest(encodeWriteRequest(series))
    expect(decoded).toEqual(series.map((s) => ({ labels: Object.fromEntries(Object.entries(s.labels).sort(([a], [b]) => (a < b ? -1 : 1))), samples: s.samples })))
    // Snappy literal framing: the uncompressed length as a varint first.
    expect(remoteWriteBody(series).length).toBeGreaterThan(encodeWriteRequest(series).length)
  })
})

describe('the incident schedule', () => {
  it('is the one the recording was made with: these incidents, at these minutes, in the day before it', () => {
    const words = (w: IncidentWindow) => `${w.kind} ${new Date(w.start).toISOString().slice(8, 16)} to ${new Date(w.end).toISOString().slice(11, 16)}, ${w.peak.toFixed(2)}`
    expect(windowsBetween(at(20, 32, 30), at(21, 32, 31)).map(words)).toEqual([
      'payments 30T23:16 to 23:34, 0.88',
      'payments 31T00:58 to 01:06, 0.33',
      'database 31T01:57 to 02:14, 0.92',
      'payments 31T08:00 to 08:23, 0.93',
      'database 31T10:51 to 11:02, 0.88',
      'payments 31T14:24 to 14:40, 0.91',
      'payments 31T16:52 to 16:58, 0.54',
      'payments 31T19:23 to 19:28, 0.47',
      'database 31T20:19 to 20:33, 0.93',
      'payments 31T21:18 to 21:37, 0.99',
    ])
  })

  it('comes at irregular times and in different sizes, each inside its slot, and never twice at once', () => {
    const from = DAY - 60 * 24 * HOUR
    for (const kind of Object.keys(PLANS) as IncidentKind[]) {
      const plan = PLANS[kind]
      const all = windowsBetween(from, DAY).filter((w) => w.kind === kind)
      const slots = (60 * 24) / plan.slotHours
      expect(all.length / slots, kind).toBeGreaterThan(plan.chance - 0.15)
      expect(all.length, kind).toBeLessThanOrEqual(slots)
      const longest = Math.max(...plan.sizes.map((s) => s.minutes[1]))
      for (const [i, w] of all.entries()) {
        expect(Math.floor(w.start / (plan.slotHours * HOUR))).toBe(Math.floor((w.end - 1) / (plan.slotHours * HOUR)))
        expect((w.end - w.start) / MINUTE).toBeLessThanOrEqual(longest)
        expect(w.peak).toBeGreaterThan(0)
        expect(w.peak).toBeLessThanOrEqual(1)
        if (i > 0) expect(w.start).toBeGreaterThanOrEqual(all[i - 1]!.end)
      }
      // No clock could be set by them.
      expect(new Set(all.map((w) => new Date(w.start).getUTCMinutes())).size, kind).toBeGreaterThan(25)
    }
  })

  it('a window is found from any of its minutes, and the last one from after it', () => {
    const w = bad('payments')!
    expect(windowAt('payments', w.start - 1)).toBeNull()
    expect(windowAt('payments', w.start)).toEqual(w)
    expect(windowAt('payments', w.end - 1)).toEqual(w)
    expect(windowAt('payments', w.end)).toBeNull()
    expect(latestWindow('payments', w.end + 30 * MINUTE)).toEqual(w)
  })

  it('severity is 0 outside a window, near its peak in the middle, and builds up and lets go at the edges', () => {
    const w = bad('payments')!
    expect(severity('payments', w.start - MINUTE)).toBe(0)
    expect(severity('payments', w.end)).toBe(0)
    expect(severity('payments', middle(w))).toBeGreaterThan(0.8 * w.peak)
    expect(severity('payments', middle(w))).toBeLessThanOrEqual(w.peak)
    expect(severity('payments', w.start + MINUTE)).toBeGreaterThan(0)
    for (const one of windowsBetween(DAY - 60 * 24 * HOUR, DAY + 24 * HOUR)) {
      expect(severity(one.kind, one.start)).toBe(0) // the first sample is still healthy
      expect(severity(one.kind, one.start + 15_000)).toBeLessThan(0.1 * one.peak) // the next is a tenth of the way at most
      expect(severity(one.kind, one.end - 15_000)).toBeLessThan(0.2 * one.peak) // and the last nearly over
    }
  })

  it('the metrics carry it: checkouts failing, charges slow, orders waiting, the Postgres pool full', () => {
    const ratio = (from: number) => {
      const s = metricsBetween(SEED, from, from + 5 * MINUTE)
      return increase(find(s, 'http_requests_total', { service: 'checkout', route: '/api/orders', status: '500' })) / increase(find(s, 'http_requests_total', { service: 'checkout', route: '/api/orders' }))
    }
    expect(ratio(PAYMENTS - 2 * MINUTE)).toBeGreaterThan(0.2)
    expect(ratio(QUIET)).toBeLessThan(0.01)
    const slow = (from: number) => {
      const b = find(metricsBetween(SEED, from, from + 5 * MINUTE), 'http_request_duration_seconds_bucket', { service: 'payments' })
      return 1 - increase(b.filter((x) => x.labels.le === '1')) / increase(b.filter((x) => x.labels.le === '+Inf'))
    }
    // More than 1% of payments' requests slower than 1 s: its p99 is above 1 s.
    expect(slow(PAYMENTS - 2 * MINUTE)).toBeGreaterThan(0.05)
    expect(slow(QUIET)).toBeLessThan(0.01)
    expect(lastOf('checkout_orders_queue_depth', bad('payments')!.end)).toBeGreaterThan(120)
    expect(lastOf('checkout_orders_queue_depth', QUIET)).toBeLessThan(20)
    expect(lastOf('pg_connections_active', DATABASE) / lastOf('pg_connections_max', DATABASE)).toBeGreaterThan(0.9)
    expect(lastOf('pg_connections_active', QUIET) / lastOf('pg_connections_max', QUIET)).toBeLessThan(0.7)
  })
})

describe('traces and logs follow the metrics', () => {
  it('more failed traces in one minute of the payments incident than in a quiet hour', () => {
    expect(windowsBetween(QUIET - HOUR, QUIET + HOUR)).toEqual([])
    const busy = visitsForMinute(SEED, PAYMENTS)
    expect(busy.filter((v) => v.error).length).toBeGreaterThanOrEqual(20)
    expect(QUIET_HOUR.flatMap((t) => visitsForMinute(SEED, t)).filter((v) => v.error).length).toBeLessThan(10)
    expect(visitsForMinute(SEED, QUIET).length).toBeGreaterThan(10)
    const failed = busy.find((v) => v.error)!
    expect(failed.spans.map((s) => s.service)).toEqual(expect.arrayContaining(['frontend', 'checkout', 'payments', 'inventory']))
    expect(failed.spans.find((s) => s.name === 'POST /v1/charges')!.ms).toBeGreaterThanOrEqual(3000)
  })

  it('every span lies in its minute and inside its parent; ids are well formed and unique', () => {
    const ids = new Set<string>()
    for (const v of visitsForMinute(SEED, PAYMENTS)) {
      expect(v.traceId).toMatch(/^[0-9a-f]{32}$/)
      for (const s of v.spans) {
        expect(s.spanId).toMatch(/^[0-9a-f]{16}$/)
        expect(ids.has(s.spanId)).toBe(false)
        ids.add(s.spanId)
        expect(s.start).toBeGreaterThanOrEqual(PAYMENTS)
        expect(s.start).toBeLessThan(PAYMENTS + MINUTE)
        const parent = v.spans.find((p) => p.spanId === s.parentSpanId)
        if (s.parentSpanId) {
          expect(parent).toBeDefined()
          expect(s.start).toBeGreaterThanOrEqual(parent!.start)
          expect(s.start + s.ms).toBeLessThanOrEqual(parent!.start + parent!.ms + 1e-6)
        }
      }
      expect(v.spans.filter((s) => !s.parentSpanId)).toHaveLength(1)
    }
  })

  it('error log lines carry the trace and span of the failed request', () => {
    let lines = 0
    for (const t of [PAYMENTS, ...QUIET_HOUR]) {
      const visits = visitsForMinute(SEED, t)
      const errors = logLines(SEED, t, visits).filter((l) => l.severity === 'ERROR')
      // No line without a request that failed, and none of those without its lines.
      expect(new Set(errors.map((l) => l.traceId))).toEqual(new Set(visits.filter((v) => v.error).map((v) => v.traceId)))
      for (const l of errors) expect(visits.find((v) => v.traceId === l.traceId)!.spans.some((s) => s.spanId === l.spanId)).toBe(true)
      lines += errors.length
    }
    expect(lines).toBeGreaterThan(20)
    expect(logLines(SEED, DATABASE, visitsForMinute(SEED, DATABASE)).some((l) => l.service === 'postgres' && /ShareLock/.test(l.body))).toBe(true)
  })

  it('a minute stays modest: tens of traces, a few hundred spans and lines', () => {
    for (const m of [PAYMENTS, DATABASE, QUIET, at(4, 0)]) {
      const s = minuteSignals(SEED, m)
      expect(s.visits.length).toBeLessThanOrEqual(80)
      expect(s.visits.reduce((n, v) => n + v.spans.length, 0)).toBeLessThan(600)
      expect(s.lines.length).toBeLessThan(400)
    }
    expect(ROUTES).toHaveLength(9)
  })
})

/** A WriteRequest decoder for the test: fields 1 (timeseries), 1/2 inside (labels, samples). */
function decodeWriteRequest(buf: Uint8Array): Series[] {
  let pos = 0
  const varint = (b: Uint8Array, p: { i: number }) => {
    let n = 0
    let mul = 1
    for (;;) {
      const x = b[p.i++]!
      n += (x & 0x7f) * mul
      if (x < 0x80) return n
      mul *= 128
    }
  }
  const fields = (b: Uint8Array) => {
    const out: [number, number, Uint8Array | number][] = []
    const p = { i: 0 }
    while (p.i < b.length) {
      const tag = varint(b, p)
      const num = tag >>> 3
      const wt = tag & 7
      if (wt === 2) {
        const len = varint(b, p)
        out.push([num, wt, b.subarray(p.i, p.i + len)])
        p.i += len
      } else if (wt === 1) {
        out.push([num, wt, b.subarray(p.i, p.i + 8)])
        p.i += 8
      } else out.push([num, wt, varint(b, p)])
    }
    return out
  }
  const dec = new TextDecoder()
  void pos
  return fields(buf).map(([, , ts]) => {
    const labels: Record<string, string> = {}
    const samples: [number, number][] = []
    for (const [num, , v] of fields(ts as Uint8Array)) {
      const inner = fields(v as Uint8Array)
      if (num === 1) labels[dec.decode(inner.find((f) => f[0] === 1)![2] as Uint8Array)] = dec.decode(inner.find((f) => f[0] === 2)![2] as Uint8Array)
      else {
        const vb = inner.find((f) => f[0] === 1)![2] as Uint8Array
        const value = new DataView(vb.buffer, vb.byteOffset, 8).getFloat64(0, true)
        samples.push([inner.find((f) => f[0] === 2)![2] as number, value])
      }
    }
    return { labels, samples }
  })
}
