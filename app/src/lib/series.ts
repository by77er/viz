import type { PromMatrixData } from '../api/types'

export type Labels = Record<string, string>

/** Canonical identity of a label set: keys sorted, JSON-escaped. Stable across reloads. */
export function seriesKey(labels: Labels): string {
  return Object.keys(labels)
    .sort()
    .map((k) => `${k}=${JSON.stringify(labels[k])}`)
    .join(',')
}

/** Prometheus display form: `name{a="b", c="d"}`. */
export function seriesName(labels: Labels): string {
  const name = labels.__name__ ?? ''
  const rest = Object.keys(labels)
    .filter((k) => k !== '__name__')
    .sort()
    .map((k) => `${k}=${JSON.stringify(labels[k])}`)
  if (rest.length === 0) return name || '{}'
  return `${name}{${rest.join(', ')}}`
}

/** Parse a Prometheus sample value ("1.5", "NaN", "+Inf"). NaN is kept as NaN. */
export function parseSampleValue(v: string): number {
  if (v === '+Inf' || v === 'Inf') return Infinity
  if (v === '-Inf') return -Infinity
  return Number(v)
}

export interface AlignedSeries {
  key: string
  labels: Labels
  name: string
  /**
   * One entry per grid timestamp, as it came: NaN where the series has no sample (a gap) or one
   * that is NaN, ±Infinity where its sample is infinite. A Float64Array: 144,000 samples of 200
   * series are 1.2 MB of doubles, not 144,000 boxed numbers for the garbage collector (FIXES.md, B3).
   */
  values: Float64Array
  /** When the series' last sample was taken, if that sample is NaN: `values` cannot tell it from a gap, and the figures beside the picture say it. */
  nan?: number
}

export interface AlignedData {
  /** Epoch seconds, ascending. */
  xs: number[]
  series: AlignedSeries[]
}

/** One series as received: label set, then sample times and values in the order sent. */
export interface SampleColumns {
  metric: Labels
  times: ArrayLike<number>
  values: ArrayLike<number>
  /**
   * The series already on a grid, when its reader knew the grid (api/matrix.ts places each
   * series as it is read, while the rest of the body downloads): `placeOnGrid` of these times
   * and values. `alignSeries` uses it only for the same start, end and step.
   */
  onGrid?: OnGrid
}

/**
 * A series placed on the grid `start, start + step, ... end`: `values` as `placeOnGrid` gives them (null: a sample is off that grid),
 * with its identity, `seriesKey` and `seriesName` of its labels, which its reader works out at the same time.
 */
export interface OnGrid {
  start: number
  end: number
  step: number
  values: Float64Array | null
  key: string
  name: string
}

/**
 * The grid `start, start + step, ... end`: how many steps, and how near a time must be to a
 * step to be on it. A sample is on the grid when it is within 5 µs of a grid time, and so is
 * the end. The API's times are whole milliseconds; as doubles near 1.8e9 s they are off by up
 * to about 0.1 µs, which for a 1 ms step is 1e-4 of a step (a tolerance of 1e-6 steps, as
 * before, sent the API's answers to steps of a few milliseconds down the slow path, where a
 * missing step is no gap, and could count one point too few).
 */
export function gridOf(start: number, end: number, step: number): { n: number; tolerance: number } {
  const tolerance = 5e-6 / step
  return { n: Math.floor((end - start) / step + Math.max(1e-9, tolerance)) + 1, tolerance }
}

/** Grids this large are not placed in one pass (`alignSeries` takes the union of times instead). */
const MOST_STEPS = 1_000_000

/**
 * One series on the grid of `gridOf(start, end, step)`: its samples as they came, NaN where it
 * has none; null when a sample is not on the grid, or the grid is not one that is placed in one
 * pass.
 */
export function placeOnGrid(times: ArrayLike<number>, vs: ArrayLike<number>, start: number, end: number, step: number): Float64Array | null {
  const { n, tolerance } = gridOf(start, end, step)
  if (!(n > 0 && n <= MOST_STEPS)) return null
  const values = new Float64Array(n).fill(NaN)
  for (let k = 0; k < times.length; k++) {
    const pos = (times[k]! - start) / step
    const i = Math.round(pos)
    if (i < 0 || i >= n || Math.abs(pos - i) > tolerance) return null
    values[i] = vs[k]!
  }
  return values
}

/** A series with its identity, worked out here unless its reader has, and its values on the grid. */
function named(s: SampleColumns, values: Float64Array): AlignedSeries {
  const out: AlignedSeries = { key: s.onGrid?.key ?? seriesKey(s.metric), labels: s.metric, name: s.onGrid?.name ?? seriesName(s.metric), values }
  if (s.values.length > 0 && Number.isNaN(s.values[s.values.length - 1])) out.nan = s.times[s.values.length - 1]!
  return out
}

/**
 * Put a range-query matrix on the regular evaluation grid `start, start+step, ... end`.
 *
 * Prometheus omits steps where a series is stale, so a missing step must become an explicit
 * gap — otherwise the line would be drawn straight across the hole. Samples that are not on
 * the grid (a backend that ignores `step`) fall back to the union of observed timestamps.
 */
export function alignSeries(result: readonly SampleColumns[], start: number, end: number, step: number): AlignedData {
  const byName = (a: AlignedSeries, b: AlignedSeries) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  const { n } = gridOf(start, end, step)

  // The usual case, in one pass: every sample is on the grid, so its index is computed, not
  // looked up. The first sample off the grid abandons this pass for the general one below. A
  // series its reader already placed on this grid (`onGrid`) is not placed again: at 200 series
  // this pass was 14 ms after the last byte at 4x CPU (design-system/reviews/chart-speed).
  if (n > 0 && n <= MOST_STEPS) {
    const series: AlignedSeries[] = []
    let onGrid = true
    for (let s = 0; s < result.length; s++) {
      const r = result[s]!
      const pre = r.onGrid
      const values = pre && pre.start === start && pre.end === end && pre.step === step ? pre.values : placeOnGrid(r.times, r.values, start, end, step)
      if (values === null) {
        onGrid = false
        break
      }
      series.push(named(r, values))
    }
    if (onGrid) {
      series.sort(byName)
      return { xs: Array.from({ length: n }, (_, i) => start + i * step), series }
    }
  }

  // Samples off the grid (a backend that ignores `step`): the union of observed timestamps.
  const set = new Set<number>()
  for (const s of result) for (let k = 0; k < s.times.length; k++) set.add(s.times[k]!)
  const xs = [...set].sort((a, b) => a - b)
  const map = new Map(xs.map((t, i) => [t, i]))
  const series = result.map((s) => {
    const values = new Float64Array(xs.length).fill(NaN)
    for (let k = 0; k < s.times.length; k++) values[map.get(s.times[k]!)!] = s.values[k]!
    return named(s, values)
  })
  series.sort(byName)
  return { xs, series }
}

/** `alignSeries` of a matrix as JSON.parse gives it: values are strings ("1.5", "NaN", "+Inf"). */
export function alignMatrix(data: PromMatrixData, start: number, end: number, step: number): AlignedData {
  return alignSeries(
    data.result.map((r) => ({
      metric: r.metric,
      times: r.values.map((p) => p[0]),
      values: r.values.map((p) => parseSampleValue(p[1])),
    })),
    start,
    end,
    step,
  )
}

/** A series' latest value as it came (NaN when its last sample is one, ±Infinity) and when it was sampled; null and null when it has none. */
export function latest(xs: readonly number[], s: Pick<AlignedSeries, 'values' | 'nan'>): { last: number | null; lastAt: number | null } {
  if (s.nan !== undefined) return { last: NaN, lastAt: s.nan }
  for (let i = s.values.length - 1; i >= 0; i--) if (!Number.isNaN(s.values[i])) return { last: s.values[i]!, lastAt: xs[i] ?? null }
  return { last: null, lastAt: null }
}

/**
 * Short display names for a set of series: labels whose value is identical on every series
 * (including the metric name) are dropped, leaving what tells the series apart. Used where
 * space is tight (tooltips); the legend keeps full names.
 */
export function distinguishingNames(all: readonly Labels[]): string[] {
  if (all.length < 2) return all.map(seriesName)
  const first = all[0]!
  const common = new Set(Object.keys(first).filter((k) => all.every((l) => l[k] === first[k])))
  return all.map((labels) => {
    const rest: Labels = {}
    for (const k of Object.keys(labels)) if (!common.has(k)) rest[k] = labels[k]!
    return Object.keys(rest).length === 0 ? seriesName(labels) : seriesName(rest)
  })
}
