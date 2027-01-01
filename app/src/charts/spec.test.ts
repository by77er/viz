import { describe, expect, it } from 'vitest'
import { distinguish } from '../../../design-system/dist/viz-chart.mjs'
import { alignSeries, type AlignedData, type SampleColumns } from '../lib/series'
import { UNITS } from '../lib/units'
import { chartLabels, chartUnit, figuresFor, figuresOf, figureWords, toSpec, writtenWords, type SpecInput } from './spec'

const spec = (series: number[][], over: Partial<SpecInput> = {}) => {
  const data: AlignedData = {
    xs: (series[0] ?? []).map((_, i) => 1000 + i * 15),
    series: series.map((v, i) => ({ key: `s=${i}`, labels: { s: String(i) }, name: `{s="${i}"}`, values: Float64Array.from(v) })),
  }
  return toSpec({ data, start: 1000, step: 15, unit: '', query: 'q', ...over })
}
const MiB = 1024 ** 2
const GiB = 1024 ** 3

describe('a result as the system\'s chart takes it', () => {
  it('its values are the result\'s own arrays, in the unit they came in, whatever they hold', () => {
    const lcg = (seed: number) => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296
    const r = lcg(1128)
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!
    for (let c = 0; c < 200; c++) {
      const step = pick([15, 60, 0.5])
      const n = 1 + Math.floor(r() * 50)
      const start = 1_795_000_000
      const series: SampleColumns[] = Array.from({ length: 1 + Math.floor(r() * 10) }, (_, i) => {
        const at = Array.from({ length: n }, (_, k) => start + k * step).filter(() => r() > 0.15)
        const value = () => (r() < 0.05 ? NaN : r() < 0.03 ? -Infinity : r() < 0.02 ? -0 : (r() - 0.3) * 1e6)
        return { metric: { pod: 'p' + i }, times: Float64Array.from(at), values: Float64Array.from(at, value) }
      })
      const data = alignSeries(series, start, start + (n - 1) * step, step)
      const { id } = pick(UNITS)
      const out = toSpec({ data, start, step, unit: chartUnit(id), query: 'q' })
      expect(out.unit).toBe(chartUnit(id))
      out.series.forEach((s, i) => expect(s.values).toBe(data.series[i]!.values))
    }
  })
  it('says when a series\' last sample is NaN, which its array cannot tell from a gap', () => {
    const at = Float64Array.of(1000, 1015, 1030)
    const data = alignSeries([{ metric: { s: 'a' }, times: at, values: Float64Array.of(1, 2, NaN) }, { metric: { s: 'b' }, times: at.subarray(0, 2), values: Float64Array.of(1, 2) }], 1000, 1030, 15)
    const [a, b] = toSpec({ data, start: 1000, step: 15, unit: '', query: 'q' }).series
    expect(a!.last).toBeNaN()
    expect('last' in b!).toBe(false)
  })
  it('times are instants in milliseconds, and no aggregate is claimed: a range query reads one value at each step', () => {
    const s = spec([[1, 2]], { start: 1_795_000_000 })
    expect([s.t0, s.step, s.agg]).toEqual([1_795_000_000_000, 15_000, undefined])
  })
  it('a warning about the result goes with it; without one nothing is said', () => {
    expect(spec([[1, 2]], { partial: 'store-2 did not answer.' }).partial).toBe('store-2 did not answer.')
    expect(spec([[1, 2]], { partial: null }).partial).toBeNull()
    expect(spec([[1, 2]]).partial).toBeNull()
  })
  it('a series with no labels is named by the query it is the value of', () => {
    expect(chartLabels({}, 'sum(rate(x[5m]))')).toEqual({ query: 'sum(rate(x[5m]))' })
    expect(chartLabels({ __name__: '' }, 'up')).toEqual({ query: 'up' })
    expect(chartLabels({ job: 'api' }, 'up')).toEqual({ job: 'api' })
    // The chart then has a name for the row: its first label that is not the metric name.
    expect(distinguish([{ labels: chartLabels({}, 'sum(up)') }]).order).toEqual(['query'])
  })
})

describe('units: the app names them, the chart knows how they are read', () => {
  const read = (unit: string, v: number) => {
    const f = figuresFor(chartUnit(unit), [v])
    return [f.value(v), f.unit]
  }
  it('each unit the app infers is read as the unit it is', () => {
    expect(read('seconds', 0.0425)).toEqual(['42.5', 'ms'])
    expect(read('bytes', 512 * MiB)).toEqual(['512', 'MiB'])
    // Bytes per second in steps of 1024, not 1000.
    expect(read('bytes/s', 3 * MiB)).toEqual(['3.00', 'MiB/s'])
    // A share is written as a percentage; a percentage is one already.
    expect(read('percentunit', 0.0421)).toEqual(['4.21', '%'])
    expect(read('percent', 4.21)).toEqual(['4.21', '%'])
    expect(read('rps', 572.4)).toEqual(['572', '/s'])
    expect(read('cores', 1.42)).toEqual(['1.42', 'cores'])
    expect(read('none', 7)).toEqual(['7', ''])
  })
  it('a unit it does not know keeps its name', () => {
    expect(chartUnit('messages')).toBe('messages')
    expect(read('messages', 1000)).toEqual(['1,000', 'messages'])
  })
})

describe('the figures beside a chart are the chart\'s own', () => {
  it('a result\'s: one unit, from the typical last value and not the largest, while the largest has at most four digits in it', () => {
    const f = figuresOf(spec([[0.3, 0.0425], [0.01, 0.0612], [2, 3]], { unit: 's' }))
    expect([f.unit, f.value(0.0425), f.value(0.0612), f.value(3)]).toEqual(['ms', '42.5', '61.2', '3,000'])
    const spike = figuresOf(spec([[0.3, 0.0425], [0.01, 0.0612], [9, 30]], { unit: 's' }))
    expect([spike.unit, spike.value(0.0425), spike.value(0.0612), spike.value(30)]).toEqual(['s', '0.043', '0.061', '30.0'])
  })
  it('the unit the page chose for several charts, when it did', () => {
    const s = spec([[300 * MiB]], { unit: 'B' })
    const shared = figuresOf(spec([[3 * GiB]], { unit: 'B' }))
    expect(figuresOf(s).unit).toBe('MiB')
    expect(shared.unit).toBe('GiB')
    const f = figuresOf({ ...s, scale: { unit: { unit: 'GiB', div: GiB, letter: '', binary: true, dec: 3 } } })
    expect([f.unit, f.value(300 * MiB)]).toEqual(['GiB', '0.293'])
  })
  it('a value too small for the decimals says so, a value that is no number is written as it is, and a gap is empty', () => {
    const f = figuresFor('cores', [3, 2, 0.0004, 0, null, NaN, Infinity])
    expect([3, 0.0004, 0, null, NaN, Infinity].map(f.value)).toEqual(['3.00', '< 0.001', '0', '', 'NaN', '+Inf'])
    // A result whose typical value is that small has the decimals it needs.
    expect(figuresFor('cores', [0.0004]).value(0.0004)).toBe('0.000400')
  })
  it('a figure alone in a sentence has no zeros at its end', () => {
    expect(figureWords('ratio', 0.02)).toBe('2%')
    expect(figureWords('ratio', 0.08367)).toBe('8.37%')
    expect(figureWords('s', 0.5)).toBe('500 ms')
    expect(figureWords('B', 1.5 * GiB)).toBe('1.5 GiB')
    expect(figureWords('messages', 1234.5)).toBe('1,235 messages')
    expect(figureWords('', 100)).toBe('100')
    expect(figureWords('s', Infinity)).toBe('+Inf')
  })
  it('a number somebody wrote keeps every digit it has', () => {
    expect(writtenWords('ratio', 0.9995)).toBe('99.95%')
    expect(writtenWords('ratio', 0.012345)).toBe('1.2345%')
    expect(writtenWords('ratio', 0.07)).toBe('7%') // 0.07 * 100 is 7.000000000000001
    expect(writtenWords('s', 0.0025)).toBe('2.5 ms')
    expect(writtenWords('messages', 1000)).toBe('1,000 messages')
    expect(writtenWords('messages', 12_345_678)).toBe('12,345,678 messages')
    expect(writtenWords('', 0.00001)).toBe('0.00001')
    expect(writtenWords('B', 8 * GiB)).toBe('8 GiB')
    expect(writtenWords('B', 2e9)).toBe('1.86 GiB')
  })
})
