import { type PanelDigest, type SeriesDigest, digestPanel, formatNumber } from '../../../dashboard/src/index.ts'
import { formatDuration, isoOf } from '../args'
import type { PromData } from '../clients'
import type { CursorState, Item } from '../page'
import type { Session } from '../session'
import { type ToolResult, pagedResult } from '../tool'
import { MAX, cell, clean, cleanLabels, labelsText } from '../untrusted'
import { type TimeRange, pinRange, rangeText } from './common'

/**
 * A query result made of numbers (PromQL, TraceQL metrics, LogQL metric queries), as the digest, the
 * table or every point.
 */

/** Buckets per series in the table format. */
export const TABLE_BUCKETS = 24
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
  if (s.outlier) f.push(`outlier z=${formatNumber(s.z)}`)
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
      header: `${title}${data.resultType} result at ${isoOf(data.result[0])}; complete.\n`,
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
  const none = total === 0 ? `No data: the query returned no series over this range. ${q.none ?? EMPTY}\n` : ''
  const meta = { resultType: data.resultType, seriesTotal: total, seriesDigested: kept.length, complete, completeness, ...(none ? { explanation: none.trimEnd() } : {}), format, instant, range: { start: r.start, end: r.end, step: r.step } }

  if (format === 'digest') {
    const panel = { kind: 'timeseries' as const, title: 'query', description: '', unit: (unit ?? 'none') as 'none', queries: ['q'] }
    const d: PanelDigest = digestPanel(panel, shaped, { topK: kept.length, step: instant ? undefined : r.step, start: instant ? undefined : r.start, end: instant ? undefined : r.end })
    const rows = d.series.slice(0, topK)
    const rest = d.series.slice(topK)
    const items: Item[] = rows.map((x, i) => ({
      key: `s${i}`,
      text: `${seriesName(x.labels)} | ${formatNumber(x.last)} | ${formatNumber(x.min)} | ${formatNumber(x.max)} | ${formatNumber(x.mean)} | ${trendText(x)} | ${notes(x)}\n`,
      data: { labels: cleanLabels(x.labels), last: x.last, min: x.min, max: x.max, mean: x.mean, points: x.points, trend: x.trend, outlier: x.outlier, z: x.z, gaps: x.gaps, ...(x.stale !== undefined ? { stale: x.stale } : {}) },
    }))
    if (rest.length) {
      const lasts = rest.map((x) => x.last).filter((v): v is number => v !== null)
      items.push({
        key: 'rest',
        text: `(${rest.length} more series: last values from ${formatNumber(Math.min(...lasts))} to ${formatNumber(Math.max(...lasts))}${rest.some((x) => x.outlier) ? `, ${rest.filter((x) => x.outlier).length} outlier(s)` : ''}; raise top_k or aggregate to see them)\n`,
        data: { more: rest.length, lastMin: lasts.length ? Math.min(...lasts) : null, lastMax: lasts.length ? Math.max(...lasts) : null },
      })
    }
    const header =
      `${title}${q.when ?? (instant ? `instant at ${isoOf(r.end)}` : `range ${rangeText(r)}`)}; ${total} series${total ? `, ${d.outliers} outlier(s)` : ''}; ${completeness}.\n` +
      (none || `${q.about ?? ''}Columns: series | last | min | max | mean | trend | notes\n`)
    return pagedResult({ ...base, header, items, prelude, meta, data: beside })
  }

  if (format === 'table') {
    const buckets = instant ? 1 : Math.min(TABLE_BUCKETS, Math.max(1, Math.floor((r.end - r.start) / r.step) + 1))
    const width = (r.end - r.start) / buckets
    const edges = Array.from({ length: buckets }, (_, i) => r.start + width * (i + 1))
    const items: Item[] = shaped.result.map((x, i) => {
      const vals = new Array<number | null>(buckets).fill(null)
      if ('values' in x) {
        for (const [t, v] of x.values) {
          const b = Math.min(buckets - 1, Math.max(0, Math.floor((t - r.start) / width)))
          vals[b] = Number(v) // last sample in the bucket
        }
      } else vals[0] = Number(x.value[1])
      return { key: `s${i}`, text: `${seriesName(x.metric)}\t${vals.map((v) => formatNumber(v)).join('\t')}\n`, data: { labels: cleanLabels(x.metric), values: vals } }
    })
    const header = `${title}table, ${total} series × ${buckets} bucket(s) of ${formatDuration(Math.round(width))} (last sample in each); ${completeness}.\n${none || `${q.about ?? ''}Columns: series then bucket end times ${edges.map((e) => isoOf(Math.round(e))).join(' ')}\n`}`
    return pagedResult({ ...base, header, items, prelude, meta, data: { ...beside, bucketEnds: edges.map((e) => Math.round(e)) } })
  }

  // series: every point, paged in chunks.
  const items: Item[] = []
  shaped.result.forEach((x, i) => {
    const pts: [number, string][] = 'values' in x ? x.values : [x.value]
    for (let j = 0; j < Math.max(1, pts.length); j += SERIES_CHUNK) {
      const chunk = pts.slice(j, j + SERIES_CHUNK)
      items.push({
        key: `s${i}:${j}`,
        text: `${seriesName(x.metric)} [${j}..${j + chunk.length - 1}]: ${chunk.map(([t, v]) => `${t}=${v}`).join(' ')}\n`,
        data: { series: i, labels: cleanLabels(x.metric), from: j, points: chunk.map(([t, v]) => [t, Number(v)]) },
      })
    }
  })
  const header = `${title}raw points, ${total} series, ${items.length} chunk(s) of up to ${SERIES_CHUNK} points (Unix seconds=value); ${completeness}.\n${none || (q.about ?? '')}`
  return pagedResult({ ...base, header, items, prelude, meta, data: beside })
}
