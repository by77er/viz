/**
 * Charts of log lines that carry a value of their own beside them (an order number, a trace id): a
 * chart by a label, or of everything, has a series a group, whatever the lines carry (D115). The
 * lines are pushed through edge; half of them are flushed to files, the rest stay in the tail.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { clearLimitsCache } from '../src/config'
import { flushSignals, post } from './signals-load'
import { type Tenant, api, world } from './world'

const SENDERS = 40
const LINES = 20_000
const T0 = Math.floor((Date.now() - 2 * 3_600_000) / 60_000) * 60_000
const line = (i: number): string => `order taken by ${i % SENDERS}${'.'.repeat(i % 7)}`
/** Line `i`, in the hour after `T0`, at 0.09 s past its time so that none lies on a window's edge. */
const at = (i: number): number => T0 + Math.floor((i * 3_600_000) / LINES) + 90

let t: Tenant
beforeAll(async () => {
  const w = await world()
  t = w.a
  clearLimitsCache()
  const push = async (from: number, to: number): Promise<void> => {
    const streams = Array.from({ length: SENDERS }, (_, s) => ({ stream: { service_name: `svc-${s}` }, values: [] as [string, string, Record<string, string>][] }))
    for (let i = from; i < to; i++) streams[i % SENDERS]!.values.push([`${at(i)}000000`, line(i), { order: `o-${i}` }])
    await post(t, { path: '/loki/api/v1/push', contentType: 'application/json', body: btoa(JSON.stringify({ streams })) })
  }
  const step = 2000
  for (let i = 0; i < LINES / 2; i += step) await push(i, i + step)
  await flushSignals(w, t)
  for (let i = LINES / 2; i < LINES; i += step) await push(i, i + step)
})
afterAll(() => clearLimitsCache())

/** What the chart must show: per group, at each minute, the sum of `value` over the lines of (t - 5 min, t]. */
function chart(group: (i: number) => string, value: (i: number) => number): Map<string, [number, string][]> {
  const out = new Map<string, [number, string][]>()
  for (let m = 0; m <= 60; m++) {
    const ts = T0 + m * 60_000
    const sums = new Map<string, number>()
    for (let i = 0; i < LINES; i++) if (at(i) > ts - 300_000 && at(i) <= ts) sums.set(group(i), (sums.get(group(i)) ?? 0) + value(i))
    for (const [g, v] of sums) out.set(g, [...(out.get(g) ?? []), [ts / 1000, String(v)]])
  }
  return out
}

describe('a chart of an hour of lines, each with a value of its own beside it', () => {
  const sel = '{service_name=~".+"}'
  const cases: [string, (i: number) => string, (i: number) => number][] = [
    [`sum by (service_name) (count_over_time(${sel}[5m]))`, (i) => `svc-${i % SENDERS}`, () => 1],
    [`sum(count_over_time(${sel}[5m]))`, () => '', () => 1],
    [`sum by (service_name) (bytes_over_time(${sel}[5m]))`, (i) => `svc-${i % SENDERS}`, (i) => line(i).length],
  ]
  for (const [query, group, value] of cases) {
    it(query, async () => {
      const res = await api(t.key, '/loki/api/v1/query_range', { query, start: `${T0}000000`, end: `${T0 + 3_600_000}000000`, step: '60' })
      const text = await res.text()
      expect(res.status, text.slice(0, 300)).toBe(200)
      const got = new Map((JSON.parse(text).data.result as { metric: Record<string, string>; values: [number, string][] }[]).map((s) => [s.metric.service_name ?? '', s.values]))
      expect(got).toEqual(chart(group, value))
    })
  }
})
