import { describe, expect, it } from 'vitest'
import { metricsBetween, metricsForMinute, seriesLabels, type Series } from '../src/metrics.ts'
import { logLines, minuteSignals } from '../src/otlp.ts'
import { encodeWriteRequest, remoteWriteBody } from '../src/prw.ts'
import { INCIDENTS, MINUTE, severity, windowAt, windowsBetween } from '../src/schedule.ts'
import { DEFAULT_SEED, ROUTES } from '../src/shop.ts'
import { visitsForMinute } from '../src/visits.ts'

const SEED = DEFAULT_SEED
const at = (h: number, m: number, day = 9) => Date.UTC(2026, 11, day, h, m)
const key = (s: Series) => JSON.stringify(Object.entries(s.labels).sort())
const find = (series: Series[], name: string, labels: Record<string, string> = {}) =>
  series.filter((s) => s.labels.__name__ === name && Object.entries(labels).every(([k, v]) => s.labels[k] === v))
/** Sum over series of the increase across the range (first to last sample). */
const increase = (series: Series[]) => series.reduce((n, s) => n + (s.samples.at(-1)![1] - s.samples[0]![1]), 0)

describe('determinism', () => {
  it('the same seed and minute give the same samples, bytes included', () => {
    const a = metricsForMinute(SEED, at(17, 25))
    const b = metricsForMinute(SEED, at(17, 25))
    expect(b).toEqual(a)
    expect(remoteWriteBody(b)).toEqual(remoteWriteBody(a))
    expect(JSON.stringify(minuteSignals(SEED, at(17, 25)))).toBe(JSON.stringify(minuteSignals(SEED, at(17, 25))))
  })

  it('another seed gives other data', () => {
    const a = metricsForMinute(SEED, at(17, 25))
    const b = metricsForMinute(SEED + 1, at(17, 25))
    expect(b).not.toEqual(a)
    expect(minuteSignals(SEED + 1, at(17, 25)).visits[0]!.traceId).not.toBe(minuteSignals(SEED, at(17, 25)).visits[0]!.traceId)
  })

  it('a minute sent alone (the feeder) equals the same minute inside a longer range (the backfill)', () => {
    const alone = metricsForMinute(SEED, at(10, 3))
    const inRange = metricsBetween(SEED, at(9, 40), at(10, 10))
    for (const s of alone) {
      const other = inRange.find((x) => key(x) === key(s))!
      expect(other.samples.filter(([t]) => t >= at(10, 3) && t < at(10, 4))).toEqual(s.samples)
    }
  })

  it('across midnight: counters restart at 00:00 UTC, and the range equals its two halves', () => {
    const whole = metricsBetween(SEED, at(23, 50, 9), at(0, 10, 10))
    const after = metricsBetween(SEED, at(0, 0, 10), at(0, 10, 10))
    const reqs = find(whole, 'http_requests_total', { route: '/', status: '200' })[0]!
    const first = reqs.samples.find(([t]) => t === at(0, 0, 10))!
    expect(first[1]).toBe(0)
    for (const s of after) {
      const other = whole.find((x) => key(x) === key(s))!
      expect(other.samples.filter(([t]) => t >= at(0, 0, 10))).toEqual(s.samples)
    }
  })
})

describe('shape and cardinality', () => {
  it('347 distinct series, far inside the per-tenant default of 1,000,000 active series', () => {
    const labels = seriesLabels(SEED)
    expect(labels.length).toBe(347)
    expect(new Set(labels.map((l) => JSON.stringify(Object.entries(l).sort()))).size).toBe(347)
    for (const l of labels) expect(Object.keys(l).length).toBeLessThanOrEqual(10)
  })

  it('four samples a minute, 15 s apart, inside the minute', () => {
    const m = at(12, 1)
    for (const s of metricsForMinute(SEED, m)) expect(s.samples.map(([t]) => t - m)).toEqual([0, 15_000, 30_000, 45_000])
  })

  it('counters never decrease within a day; histogram buckets are cumulative; +Inf equals _count', () => {
    const series = metricsBetween(SEED, at(16, 0), at(18, 0))
    for (const s of series.filter((x) => /_total$|_bucket$|_count$|_sum$/.test(x.labels.__name__!))) {
      for (let i = 1; i < s.samples.length; i++) expect(s.samples[i]![1]).toBeGreaterThanOrEqual(s.samples[i - 1]![1])
    }
    const buckets = find(series, 'http_request_duration_seconds_bucket', { service: 'payments' }).filter((s) => s.labels.pod === 'payments-6c8b7d-7pjxd')
    const byLe = (le: string) => buckets.find((b) => b.labels.le === le)!.samples.at(-1)![1]
    const les = ['0.005', '0.01', '0.025', '0.05', '0.1', '0.25', '0.5', '1', '2.5', '5', '+Inf']
    for (let i = 1; i < les.length; i++) expect(byLe(les[i]!)).toBeGreaterThanOrEqual(byLe(les[i - 1]!))
    const count = find(series, 'http_request_duration_seconds_count', { service: 'payments', pod: 'payments-6c8b7d-7pjxd' })[0]!
    expect(count.samples).toEqual(buckets.find((b) => b.labels.le === '+Inf')!.samples)
  })

  it('more traffic at the evening peak than before dawn', () => {
    const peak = increase(find(metricsBetween(SEED, at(17, 0), at(17, 10)), 'http_requests_total', { service: 'frontend' }))
    const night = increase(find(metricsBetween(SEED, at(5, 0), at(5, 10)), 'http_requests_total', { service: 'frontend' }))
    expect(peak / night).toBeGreaterThan(2.5)
  })

  it('the Remote Write body decodes back to the series and samples', () => {
    const series = metricsForMinute(SEED, at(12, 1)).slice(0, 5)
    const decoded = decodeWriteRequest(encodeWriteRequest(series))
    expect(decoded).toEqual(series.map((s) => ({ labels: Object.fromEntries(Object.entries(s.labels).sort(([a], [b]) => (a < b ? -1 : 1))), samples: s.samples })))
    // Snappy literal framing: the uncompressed length as a varint first.
    const body = remoteWriteBody(series)
    expect(body.length).toBeGreaterThan(encodeWriteRequest(series).length)
  })
})

describe('the incident schedule', () => {
  it('payments every hour 20–31, database every third hour (1, 4, …, 22) 45–54, UTC', () => {
    expect(windowAt('payments', at(3, 19))).toBeNull()
    expect(windowAt('payments', at(3, 20))).toEqual({ kind: 'payments', start: at(3, 20), end: at(3, 32) })
    expect(windowAt('payments', at(3, 31))).not.toBeNull()
    expect(windowAt('payments', at(3, 32))).toBeNull()
    expect(windowAt('database', at(4, 45))).toEqual({ kind: 'database', start: at(4, 45), end: at(4, 55) })
    expect(windowAt('database', at(5, 45))).toBeNull()
    expect(windowAt('database', at(22, 50))).not.toBeNull()
    expect(windowAt('database', at(4, 55))).toBeNull()
    const day = windowsBetween(at(0, 0), at(0, 0, 10))
    expect(day.filter((w) => w.kind === 'payments')).toHaveLength(24)
    expect(day.filter((w) => w.kind === 'database').map((w) => new Date(w.start).getUTCHours())).toEqual([1, 4, 7, 10, 13, 16, 19, 22])
    expect(INCIDENTS.payments.toMinute - INCIDENTS.payments.fromMinute).toBe(12)
  })

  it('severity is 0 outside a window, 1 in its middle, and ramps at the edges', () => {
    expect(severity('payments', at(3, 10))).toBe(0)
    expect(severity('payments', at(3, 25))).toBe(1)
    expect(severity('payments', at(3, 20))).toBeGreaterThan(0)
    expect(severity('payments', at(3, 20))).toBeLessThan(1)
  })

  it('the metrics carry it: checkout error ratio, payments latency, queue depth, Postgres pool', () => {
    const ratio = (from: number) => {
      const s = metricsBetween(SEED, from, from + 5 * MINUTE)
      const bad = increase(find(s, 'http_requests_total', { service: 'checkout', route: '/api/orders', status: '500' }))
      const all = increase(find(s, 'http_requests_total', { service: 'checkout', route: '/api/orders' }))
      return bad / all
    }
    expect(ratio(at(14, 24))).toBeGreaterThan(0.2)
    expect(ratio(at(14, 5))).toBeLessThan(0.01)
    const slow = (from: number) => {
      const s = metricsBetween(SEED, from, from + 5 * MINUTE)
      const b = find(s, 'http_request_duration_seconds_bucket', { service: 'payments' })
      const le1 = increase(b.filter((x) => x.labels.le === '1'))
      const inf = increase(b.filter((x) => x.labels.le === '+Inf'))
      return 1 - le1 / inf
    }
    // More than 1% of payments' requests slower than 1 s: its p99 is above 1 s.
    expect(slow(at(14, 24))).toBeGreaterThan(0.05)
    expect(slow(at(14, 5))).toBeLessThan(0.01)
    const last = (name: string, t: number) => find(metricsForMinute(SEED, t), name)[0]!.samples.at(-1)![1]
    expect(last('checkout_orders_queue_depth', at(14, 30))).toBeGreaterThan(200)
    expect(last('checkout_orders_queue_depth', at(14, 50))).toBeLessThan(20)
    expect(last('pg_connections_active', at(13, 50)) / last('pg_connections_max', at(13, 50))).toBeGreaterThan(0.85)
    expect(last('pg_connections_active', at(14, 50)) / last('pg_connections_max', at(14, 50))).toBeLessThan(0.6)
  })
})

describe('traces and logs follow the metrics', () => {
  it('error traces during the payments incident, none in a quiet minute', () => {
    const busy = visitsForMinute(SEED, at(17, 25))
    const quiet = visitsForMinute(SEED, at(17, 10))
    expect(busy.filter((v) => v.error).length).toBeGreaterThanOrEqual(5)
    expect(quiet.filter((v) => v.error)).toHaveLength(0)
    expect(quiet.length).toBeGreaterThan(10)
    const failed = busy.find((v) => v.error)!
    expect(failed.spans.map((s) => s.service)).toEqual(expect.arrayContaining(['frontend', 'checkout', 'payments', 'inventory']))
    expect(failed.spans.find((s) => s.name === 'POST /v1/charges')!.ms).toBeGreaterThanOrEqual(3000)
  })

  it('every span lies in its minute and inside its parent; ids are well formed and unique', () => {
    const m = at(17, 25)
    const visits = visitsForMinute(SEED, m)
    const ids = new Set<string>()
    for (const v of visits) {
      expect(v.traceId).toMatch(/^[0-9a-f]{32}$/)
      for (const s of v.spans) {
        expect(s.spanId).toMatch(/^[0-9a-f]{16}$/)
        expect(ids.has(s.spanId)).toBe(false)
        ids.add(s.spanId)
        expect(s.start).toBeGreaterThanOrEqual(m)
        expect(s.start).toBeLessThan(m + MINUTE)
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
    const m = at(17, 25)
    const visits = visitsForMinute(SEED, m)
    const lines = logLines(SEED, m, visits)
    const errors = lines.filter((l) => l.severity === 'ERROR' && l.service === 'payments')
    expect(errors.length).toBeGreaterThan(0)
    for (const l of errors) {
      const v = visits.find((x) => x.traceId === l.traceId)!
      expect(v.error).not.toBeNull()
      expect(v.spans.some((s) => s.spanId === l.spanId)).toBe(true)
    }
    const quiet = logLines(SEED, at(17, 10), visitsForMinute(SEED, at(17, 10)))
    expect(quiet.filter((l) => l.severity === 'ERROR')).toHaveLength(0)
    expect(logLines(SEED, at(13, 50), visitsForMinute(SEED, at(13, 50))).some((l) => l.service === 'postgres' && /ShareLock/.test(l.body))).toBe(true)
  })

  it('a minute stays modest: tens of traces, a few hundred spans and lines', () => {
    for (const m of [at(17, 25), at(4, 0), at(13, 50)]) {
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
