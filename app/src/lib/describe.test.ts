import { describe, expect, it } from 'vitest'
import { describeResult, identify, type ResultRequest } from './describe'
import { nameSeries } from './naming'
import { chartUnit } from '../charts/spec'

const RATE = 'sum by (service) (rate(http_requests_total[5m]))'
const CPU = 'pod_cpu_usage_cores{service="checkout"}'
const MEM = 'pod_memory_working_set_bytes'
const window_ = { start: 1000, end: 4600, step: 15 }
const req = (q: string, extra: Partial<ResultRequest> = {}): ResultRequest => ({ q, from: 'now-1h', to: 'now', step: 'auto', ...extra })

/** Everything the page writes about a result, as one string, the way the page derives it. */
function chrome(resultQuery: string, pendingQuery: string, displayUnit = 'auto'): string {
  const result = identify(req(resultQuery), window_, 1_795_000_000_000)
  const d = describeResult(result, { unit: displayUnit }, req(pendingQuery), window_)
  // The unit the chart is handed, and so what its axis, legend head and readout say.
  return JSON.stringify({ q: d.q, unit: d.unit, chartUnit: chartUnit(d.unit, 171).name })
}

describe('a result describes itself (B1)', () => {
  it('takes the unit from the result on screen, not from the pending query', () => {
    const result = identify(req(RATE), window_, 0)
    for (const pending of [CPU, MEM, 'up', '']) {
      const d = describeResult(result, { unit: 'auto' }, req(pending), window_)
      expect(d.unit).toBe('rps')
      expect(chartUnit(d.unit, 136).name).toBe('/s') // never "", "B" or "cores"
    }
  })
  it('names the query of the result, which the panel title, the chart name and the text form carry', () => {
    const d = describeResult(identify(req(RATE), window_, 0), { unit: 'auto' }, req(CPU), window_)
    expect(d.q).toBe(RATE)
    expect(JSON.stringify(d)).not.toContain('pod_cpu_usage_cores')
  })
  it('nothing in the description changes with the pending query, and none of it mentions that query', () => {
    const settled = chrome(RATE, RATE)
    for (const pending of [CPU, MEM, 'histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))']) {
      const waiting = chrome(RATE, pending)
      expect(waiting).toBe(settled)
      expect(waiting).not.toContain(pending)
    }
    expect(chrome(MEM, RATE)).toBe(chrome(MEM, MEM))
  })
  it('says plainly when the result is not the answer to the current request', () => {
    const result = identify(req(RATE), window_, 0)
    expect(describeResult(result, { unit: 'auto' }, req(RATE), window_).stale).toBeNull()
    expect(describeResult(result, { unit: 'auto' }, req(RATE), window_).staleText).toBeNull()
    const other = describeResult(result, { unit: 'auto' }, req(CPU), window_)
    expect(other.stale).toBe('query')
    expect(other.staleText).toBe('Showing the previous query')
    const zoomed = describeResult(result, { unit: 'auto' }, req(RATE, { from: 'now-6h' }), { start: 0, end: 4600, step: 15 })
    expect(zoomed.stale).toBe('range')
    expect(zoomed.staleText).toBe('Showing the previous time range')
    expect(describeResult(result, { unit: 'auto' }, req(RATE, { step: '1m' }), { ...window_, step: 60 }).stale).toBe('range')
  })
  it('a range or a step written another way that asks for the same window is the same request (code review, 3)', () => {
    const result = identify(req(RATE), window_, 0)
    // A step of 15 s where the automatic one is 15 s: nothing new is asked, so nothing would ever end "Showing the previous time range".
    expect(describeResult(result, { unit: 'auto' }, req(RATE, { step: '15s' }), window_).stale).toBeNull()
    expect(describeResult(result, { unit: 'auto' }, req(RATE, { from: '1000000', to: '4600000' }), window_).stale).toBeNull()
    expect(describeResult(result, { unit: 'auto' }, req(CPU, { step: '15s' }), window_).stale).toBe('query')
    // While the same request is asked again a moment later, the result is its answer until the next one.
    expect(describeResult(result, { unit: 'auto' }, req(RATE), { start: 1015, end: 4615, step: 15 }).stale).toBeNull()
    // A range that names no window at all is not the one shown.
    expect(describeResult(result, { unit: 'auto' }, req(RATE, { from: 'now', to: 'now-1h' }), null).stale).toBe('range')
  })
  it('a unit chosen in the toolbar applies to what is on screen; "auto" is the result’s own', () => {
    const result = identify(req(RATE), window_, 0)
    expect(describeResult(result, { unit: 'bytes' }, req(CPU), window_).unit).toBe('bytes')
    expect(describeResult(result, { unit: 'auto' }, req(CPU), window_).unit).toBe('rps')
    expect(describeResult(result, { unit: 'nonsense' }, req(CPU), window_).unit).toBe('rps')
  })
  it('fixes the inferred unit when the result is made', () => {
    expect(identify(req(CPU), window_, 5).inferredUnit).toBe('cores')
    expect(identify(req(MEM), window_, 5)).toEqual({ request: req(MEM), window: window_, inferredUnit: 'bytes', receivedAt: 5 })
  })
  it('names of the series come from the result’s label sets', () => {
    expect(nameSeries([{ service: 'auth' }, { service: 'orders' }]).names.map((n) => n.name)).toEqual(['auth', 'orders'])
  })
})
