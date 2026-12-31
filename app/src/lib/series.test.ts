import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import type { PromMatrixData } from '../api/types'
import { parseMatrix } from '../api/matrix'
import { alignMatrix, alignSeries, latest, parseSampleValue, seriesKey, seriesName, type AlignedData } from './series'

/** The plain way to put a matrix on its grid, which the one-pass implementation must agree with. */
function reference(data: PromMatrixData, start: number, end: number, step: number): AlignedData {
  const n = Math.floor((end - start) / step + 1e-9) + 1
  let onGrid = n > 0 && n <= 1_000_000
  if (onGrid) {
    outer: for (const s of data.result) {
      for (const [t] of s.values) {
        const i = (t - start) / step
        if (i < -1e-6 || i > n - 1 + 1e-6 || Math.abs(i - Math.round(i)) > 1e-6) {
          onGrid = false
          break outer
        }
      }
    }
  }
  let xs: number[]
  let indexOf: (t: number) => number
  if (onGrid) {
    xs = Array.from({ length: n }, (_, i) => start + i * step)
    indexOf = (t) => Math.round((t - start) / step)
  } else {
    const set = new Set<number>()
    for (const s of data.result) for (const [t] of s.values) set.add(t)
    xs = [...set].sort((a, b) => a - b)
    const map = new Map(xs.map((t, i) => [t, i]))
    indexOf = (t) => map.get(t) ?? -1
  }
  const series = data.result.map((s) => {
    // A gap is NaN in a Float64Array; an infinite value is kept as it came.
    const values = new Float64Array(xs.length).fill(NaN)
    for (const [t, v] of s.values) {
      const i = indexOf(t)
      if (i >= 0) values[i] = parseSampleValue(v)
    }
    // A last sample that is NaN cannot be told from a gap in them, so when it was taken is kept beside them.
    const last = s.values.at(-1)
    return { key: seriesKey(s.metric), labels: s.metric, name: seriesName(s.metric), values, ...(last && Number.isNaN(parseSampleValue(last[1])) ? { nan: last[0] } : {}) }
  })
  series.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return { xs, series }
}

describe('alignMatrix in one pass (B3)', () => {
  const value = fc.oneof(
    fc.double({ noNaN: true, noDefaultInfinity: true, min: -1e12, max: 1e12 }).map(String),
    fc.constantFrom('NaN', '+Inf', '-Inf', 'Inf', '0', '-0', '1e-9', '', '1.5e300'),
  )
  const start = 1000
  const step = 15
  // Offsets in steps; a fraction now and then puts a sample off the grid.
  const offset = fc.oneof(fc.integer({ min: -2, max: 30 }), fc.integer({ min: 0, max: 30 }).map((i) => i + 0.4))
  const matrix = fc.array(
    fc.record({
      metric: fc.dictionary(fc.constantFrom('__name__', 'a', 'b'), fc.constantFrom('x', 'y', 'z', 'q"r')),
      values: fc.uniqueArray(fc.tuple(offset, value), { selector: ([o]) => o, maxLength: 25 }),
    }),
    { maxLength: 6 },
  )

  it('property: gives exactly what the plain implementation gives, on and off the grid', () => {
    fc.assert(
      fc.property(matrix, fc.integer({ min: 0, max: 28 }), (rows, steps) => {
        const data: PromMatrixData = {
          resultType: 'matrix',
          result: rows.map((r) => ({ metric: r.metric, values: [...r.values].sort((a, b) => a[0] - b[0]).map(([o, v]) => [start + o * step, v] as [number, string]) })),
        }
        const end = start + steps * step
        expect(alignMatrix(data, start, end, step)).toEqual(reference(data, start, end, step))
      }),
      { numRuns: 500 },
    )
  })
  it('property: the body read into typed arrays (api/matrix.ts) aligns to exactly what the plain implementation gives', () => {
    fc.assert(
      fc.property(matrix, fc.integer({ min: 0, max: 28 }), (rows, steps) => {
        const data: PromMatrixData = {
          resultType: 'matrix',
          result: rows.map((r) => ({ metric: r.metric, values: [...r.values].sort((a, b) => a[0] - b[0]).map(([o, v]) => [start + o * step, v] as [number, string]) })),
        }
        const end = start + steps * step
        const text = JSON.stringify({ status: 'success', data })
        expect(alignSeries(parseMatrix(text).series, start, end, step)).toEqual(reference(data, start, end, step))
      }),
      { numRuns: 500 },
    )
  })
  it('keeps the API\'s millisecond grid for steps of milliseconds: a missing step is a gap, not a bridged line', () => {
    // Steps as the API answers them (times are whole milliseconds), the third step missing. As
    // doubles near 1.8e9 s such times are up to 1e-4 of a 1 ms step off the exact grid
    // (a 0.1 s step stays within 1e-6 of a step at this epoch, so it alone would not tell).
    for (const [step, times] of [
      [0.1, ['1794994200', '1794994200.1', '1794994200.3', '1794994200.4']],
      [0.002, ['1794994200', '1794994200.002', '1794994200.006', '1794994200.008']],
      [0.001, ['1794994200.007', '1794994200.008', '1794994200.01', '1794994200.011']],
    ] as const) {
      const text = `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"a":"x"},"values":[${times.map((t, i) => `[${t},"${i + 1}"]`).join(',')}]}]}}`
      const start = Number(times[0])
      const a = alignSeries(parseMatrix(text).series, start, Math.round((start + 4 * step) * 1000) / 1000, step)
      expect(a.xs, String(step)).toHaveLength(5)
      expect([...a.series[0]!.values], String(step)).toEqual([1, 2, NaN, 3, 4])
    }
  })
  it('keeps an infinite value as it came: a division by zero is not a series without data', () => {
    const a = alignMatrix({ resultType: 'matrix', result: [{ metric: {}, values: [[0, 'NaN'], [15, '+Inf'], [30, '-Inf'], [45, '2.5'], [60, 'Inf']] }] }, 0, 60, 15)
    expect([...a.series[0]!.values]).toEqual([NaN, Infinity, -Infinity, 2.5, Infinity])
    expect(latest(a.xs, a.series[0]!)).toEqual({ last: Infinity, lastAt: 60 })
  })
  it('a last sample that is NaN is the latest value; a gap at the end is not', () => {
    const of = (values: [number, string][]) => {
      const a = alignMatrix({ resultType: 'matrix', result: [{ metric: {}, values }] }, 0, 60, 15)
      return latest(a.xs, a.series[0]!)
    }
    expect(of([[0, '1'], [60, 'NaN']])).toEqual({ last: NaN, lastAt: 60 })
    expect(of([[0, '1'], [30, '2']])).toEqual({ last: 2, lastAt: 30 })
    expect(of([])).toEqual({ last: null, lastAt: null })
  })
})
