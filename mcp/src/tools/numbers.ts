import { type PanelDigest, type SeriesDigest, digestPanel, formatNumber } from '../../../dashboard/src/index.ts'
import { TABLE_BUCKETS, formatDuration, isoOf } from '../args'
import type { PromData } from '../clients'
import type { CursorState, Item } from '../page'
import type { Session } from '../session'
import { durationText } from '../signals'
import { type ToolResult, pagedResult } from '../tool'
import { MAX, cell, clean, cleanLabels, labelsText } from '../untrusted'
import { type TimeRange, pinRange, rangeText } from './common'

/**
 * A query result made of numbers (PromQL, TraceQL metrics, LogQL metric queries), as the digest, the
 * table or every point.
 */

/** Why a PromQL query can come back empty: its result alone does not say which. */
const EMPTY = 'Usual reasons: a metric or a label value that nobody sends here (validate_query checks the names), a comparison that is never true, two sides without a pair of equal labels, or histogram_quantile() over buckets without "le".'
/** Points per item in the series format. */
export const SERIES_CHUNK = 60

const trendText = (s: SeriesDigest): string => {
  const t = s.trend
  if (!t) return '-'
  if (t.relChange === null) return t.direction
  const pct = t.relChange * 100
  return `${t.direction} ${pct >= 0 ? '+' : ''}${Math.abs(pct) >= 100 ? pct.toFixed(0) : Number(pct.toPrecision(2))}%`
}

const notes = (s: SeriesDigest): string => {
  const f: string[] = []
  if (s.outlier) f.push(`far from the other series (z ${formatNumber(s.z)})`)
  if (s.gaps.count) f.push(`${s.gaps.count} gap(s)`)
  if (s.stale !== undefined) f.push(`stale ${formatNumber(s.stale)}s`)
  if (s.nonFinite) f.push(`${s.nonFinite} non-finite`)
  return f.join('; ')
}

/** A series' name and labels, cleaned: ready to show in any format. */
function seriesName(labels: Record<string, string>): string {
  const rest = Object.entries(labels).filter(([k]) => k !== '__name__').sort((a, b) => a[0].localeCompare(b[0]))
  return `${cell(labels.__name__ ?? '', MAX.name)}{${labelsText(rest, MAX.text)}}`
}

/** Points with the time of day; the date stands at the first one and where the day changes. */
function pointsText(points: [number, string][]): string {
  let day = ''
  return points
    .map(([t, v]) => {
      const iso = isoOf(t)
      const at = iso.slice(0, 10) === day ? iso.slice(11, -1) : iso
      day = iso.slice(0, 10)
      return `${at}=${v}`
    })
    .join(' ')
}

/**
 * The buckets of a table: each ends at a point, and holds more than one only when the step is finer
 * than a bucket can be. The points say where the steps lie, since TraceQL's stand at multiples of the step
 * and not at the start of the range. A point at the start is over what came before the range, and has no bucket.
 */
function gridOf(times: number[], r: TimeRange): { ends: number[]; per: number; uneven: boolean; after: number; bucket: (t: number) => number } {
  const any = times[0] ?? r.start
  // Half a millisecond: times are whole milliseconds, a step need not be.
  let first = any + Math.ceil((r.start + 0.0005 - any) / r.step) * r.step
  const last = Math.max(r.end, times.reduce((a, t) => Math.max(a, t), -Infinity))
  let n = Math.floor((last + 0.0005 - first) / r.step) + 1
  // A range shorter than its step has the point at its start alone.
  if (n < 1) [first, n] = [first - r.step, 1]
  // One more than the buckets asked for: steps that do not begin with the range take one more to cover it.
  const per = n <= TABLE_BUCKETS + 1 ? 1 : Math.ceil(n / TABLE_BUCKETS)
  const at = (k: number) => Math.round((first + Math.min(k, n - 1) * r.step) * 1000) / 1000
  const ends = Array.from({ length: Math.ceil(n / per) }, (_, i) => at((i + 1) * per - 1))
  return { ends, per, uneven: n % per !== 0, after: Math.max(0, Math.round((r.end - ends[ends.length - 1]!) * 1000) / 1000), bucket: (t) => Math.floor(Math.round((t - first) / r.step) / per) }
}

/**
 * TraceQL's points stand at multiples of the step and count the spans of the range alone, so a range
 * that begins or ends between two of them leaves a part of a step to the first or the last one.
 */
export function edgesText(r: TimeRange): string {
  const [start, end, step] = [r.start, r.end, r.step].map((x) => Math.round(x * 1000)) as [number, number, number]
  const first = step - (start % step)
  const last = end % step || step
  if (first === step && last === step) return ''
  const of = (ms: number) => `${durationText(ms * 1e6)} of its ${durationText(step * 1e6)}`
  const low = 'so a count or a rate there reads too low.\n'
  if (Math.floor(start / step) + 1 >= Math.ceil(end / step)) return `The one point holds ${of(end - start)}, ${low}`
  if (last === step) return `The range begins between two points: the first holds ${of(first)}, ${low}`
  if (first === step) return `The range ends between two points: the last holds ${of(last)}, ${low}`
  return `The range begins and ends between two points: the first holds ${of(first)}, the last ${durationText(last * 1e6)}, ${low}`
}

export type NumbersFormat = 'digest' | 'table' | 'series'

export interface NumbersSpec {
  tool: string
  s: Session
  args: Record<string, unknown>
  c: CursorState | null
  r: TimeRange
  maxTokens: number
  format: NumbersFormat
  topK: number
  instant: boolean
  unit?: string
  /** The language, when it is not PromQL, for the header. */
  lang?: string
  /** The Explore link, when the app has a view for it. */
  link?: string
  /** Cleaned. */
  warnings: string[]
  /** The windows a value is made from, in seconds, as far as they are known: a table says when one is shorter than its steps. */
  windows?: number[]
  /** What the numbers are of, when it is not "range …" or "instant at …". */
  when?: string
  /** Trusted lines: before the header, after it, and after the data. */
  note?: string
  about?: string
  footer?: () => string
  /** When no series came back: why, as far as it is known (trusted), and the names that say so (data). */
  none?: string
  noneText?: string
}

export function numbersResult(q: NumbersSpec, data: PromData): ToolResult {
  const { s, r, format, topK, instant, unit, warnings } = q
  const title = `${q.note ?? ''}query: ${q.lang ? `${q.lang}, ` : ''}`
  const link = q.link ? `link: ${q.link}\n` : ''
  const beside = { ...(q.link ? { link: q.link } : {}), warnings }
  const base = { tool: q.tool, s, args: q.args, maxTokens: q.maxTokens, offset: q.c?.o ?? 0, pinned: pinRange(r), footer: q.footer }

  if (data.resultType === 'scalar' || data.resultType === 'string') {
    const v = data.result[1]
    return pagedResult({
      ...base,
      header: `${title}${data.resultType} result at ${isoOf(data.result[0])}; complete.\n${q.about ?? ''}`,
      items: [{ key: 'value', text: `value: ${data.resultType === 'string' ? cell(v) : formatNumber(Number(v))}\n`, data: { value: data.resultType === 'string' ? clean(v) : Number(v) } }],
      prelude: link,
      meta: { resultType: data.resultType, complete: true, range: { start: r.start, end: r.end, step: r.step }, format },
      data: beside,
    })
  }

  // Vector or matrix.
  const all = data.result as { metric: Record<string, string>; values?: [number, string][]; value?: [number, string] }[]
  const total = all.length
  s.usage.series += total
  for (const x of all) s.usage.points += x.values ? x.values.length : 1
  let kept = all
  if (total > s.limits.maxSeries) {
    // Largest last values first: never silently truncate, say what was left out.
    const lastOf = (x: (typeof all)[number]) => Math.abs(Number(x.values ? x.values[x.values.length - 1]?.[1] : x.value?.[1]) || 0)
    kept = [...all].sort((a, b) => lastOf(b) - lastOf(a)).slice(0, s.limits.maxSeries)
  }
  const complete = kept.length === total && warnings.length === 0
  const completeness = kept.length < total
    ? `partial: ${kept.length} of ${total} series digested (largest last values); aggregate with sum by (...) or topk() for a complete answer`
    : warnings.length ? `complete, with ${warnings.length} warning(s) from the query service` : 'complete'
  const shaped = data.resultType === 'matrix' ? { resultType: 'matrix' as const, result: kept.map((x) => ({ metric: x.metric, values: x.values! })) } : { resultType: 'vector' as const, result: kept.map((x) => ({ metric: x.metric, value: x.value! })) }

  const prelude = link + (warnings.length ? `warnings: ${warnings.join(' ; ')}\n` : '') + (total === 0 ? (q.noneText ?? '') : '')
  const none = total === 0 ? `No data: the query returned no series ${instant && !q.when ? 'at this time' : 'over this range'}. ${q.none ?? EMPTY}\n` : ''
  const meta = { resultType: data.resultType, seriesTotal: total, seriesDigested: kept.length, complete, completeness, ...(none ? { explanation: none.trimEnd() } : {}), format, instant, range: { start: r.start, end: r.end, step: r.step } }

  if (format === 'digest') {
    const panel = { kind: 'timeseries' as const, title: 'query', description: '', unit: (unit ?? 'none') as 'none', queries: ['q'] }
    const d: PanelDigest = digestPanel(panel, shaped, { topK: kept.length, step: instant ? undefined : r.step, start: instant ? undefined : r.start, end: instant ? undefined : r.end })
    const rows = d.series.slice(0, topK)
    const rest = d.series.slice(topK)
    const items: Item[] = rows.map((x, i) => ({
      key: `s${i}`,
      // At one time the last, lowest, highest and mean value are one number.
      text: instant ? `${seriesName(x.labels)} | ${formatNumber(x.last)} | ${notes(x)}\n` : `${seriesName(x.labels)} | ${formatNumber(x.last)} | ${formatNumber(x.min)} | ${formatNumber(x.max)} | ${formatNumber(x.mean)} | ${trendText(x)} | ${notes(x)}\n`,
      data: { labels: cleanLabels(x.labels), last: x.last, min: x.min, max: x.max, mean: x.mean, points: x.points, trend: x.trend, outlier: x.outlier, z: x.z, gaps: x.gaps, ...(x.stale !== undefined ? { stale: x.stale } : {}) },
    }))
    if (rest.length) {
      const lasts = rest.map((x) => x.last).filter((v): v is number => v !== null)
      items.push({
        key: 'rest',
        text: `(${rest.length} more series: ${instant ? '' : 'last '}values from ${formatNumber(Math.min(...lasts))} to ${formatNumber(Math.max(...lasts))}${rest.some((x) => x.outlier) ? `, ${rest.filter((x) => x.outlier).length} far from the others` : ''}; raise top_k or aggregate to see them)\n`,
        data: { more: rest.length, lastMin: lasts.length ? Math.min(...lasts) : null, lastMax: lasts.length ? Math.max(...lasts) : null },
      })
    }
    const header =
      `${title}${q.when ?? (instant ? `instant at ${isoOf(r.end)}` : `range ${rangeText(r)}`)}; ${total} series${d.outliers ? `, ${d.outliers} far from the others` : ''}; ${completeness}.\n` +
      (none || `${q.about ?? ''}Columns: ${instant ? 'series | value | notes' : 'series | last | min | max | mean | trend | notes'}\n`)
    return pagedResult({ ...base, header, items, prelude, meta, data: beside })
  }

  if (format === 'table') {
    const g = instant ? null : gridOf(shaped.result.flatMap((x) => ('values' in x ? x.values.map(([t]) => t) : [])), r)
    const ends = g ? g.ends : [r.end]
    const items: Item[] = shaped.result.map((x, i) => {
      const vals = new Array<number | null>(ends.length).fill(null)
      if (g && 'values' in x) {
        for (const [t, v] of x.values) {
          const b = g.bucket(t)
          if (b >= 0) vals[b] = Number(v) // the last point of the bucket
        }
      } else if ('value' in x) vals[0] = Number(x.value[1])
      return { key: `s${i}`, text: `${seriesName(x.metric)}\t${vals.map((v) => formatNumber(v)).join('\t')}\n`, data: { labels: cleanLabels(x.metric), values: vals } }
    })
    const shape = !g
      ? ', one value each'
      : ` × ${ends.length} bucket(s) of ${formatDuration(r.step * g.per)} (${g.per === 1 ? 'the value at the end of each' : `the last of ${g.uneven ? 'up to ' : ''}${g.per} points in each; the others are not shown`}${g.after > 0 ? `; the last ${formatDuration(g.after)} of the range come after them` : ''})`
    // The shortest decides: what the others see of a step says nothing of what this one leaves out.
    const windows = instant ? [] : (q.windows ?? [])
    const shortest = Math.min(...windows)
    const window = shortest < r.step ? `${windows.some((x) => x !== shortest) ? 'The shortest window is over' : 'Each value is over'} the ${formatDuration(shortest)} before ${windows.some((x) => x !== shortest) ? 'each value' : 'it'}, not over the whole step of ${formatDuration(r.step)}: a window as long as the step leaves nothing out.\n` : ''
    const header = `${title}table, ${total} series${shape}; ${completeness}.\n${none || `${q.about ?? ''}${window}Columns: series then ${g ? 'bucket end times' : 'the value at'} ${ends.map(isoOf).join(' ')}\n`}`
    return pagedResult({ ...base, header, items, prelude, meta, data: { ...beside, bucketEnds: ends } })
  }

  // series: every point, paged in chunks.
  const items: Item[] = []
  shaped.result.forEach((x, i) => {
    const pts: [number, string][] = 'values' in x ? x.values : [x.value]
    for (let j = 0; j < Math.max(1, pts.length); j += SERIES_CHUNK) {
      const chunk = pts.slice(j, j + SERIES_CHUNK)
      items.push({
        key: `s${i}:${j}`,
        text: `${seriesName(x.metric)} [${j}..${j + chunk.length - 1}]: ${pointsText(chunk)}\n`,
        data: { series: i, labels: cleanLabels(x.metric), from: j, points: chunk.map(([t, v]) => [t, Number(v)]) },
      })
    }
  })
  const header = `${title}raw points, ${total} series, ${items.length} chunk(s) of up to ${SERIES_CHUNK} points (UTC time=value); ${completeness}.\n${none || (q.about ?? '')}`
  return pagedResult({ ...base, header, items, prelude, meta, data: beside })
}
