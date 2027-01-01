import type { OtlpKeyValue, TempoSearchResponse, TempoSpan, TempoTraceSummary } from '../../../contracts/engine'
import type { CursorState, Item } from '../page'
import type { Session } from '../session'
import { TRACE_MARGIN_NS, costText, countText, durationText, isoNs, nsOf, plural, traceIdOf } from '../signals'
import { type ToolResult, pagedResult } from '../tool'
import { valueText } from '../traces'
import { cell, clean, joined, MAX, pairsText } from '../untrusted'
import { type TimeRange, pinRange, spanText } from './common'

/**
 * The traces a TraceQL search found (D110): one row each, with what it takes to choose the one to
 * read next: when, how long, the root, and where its errors are. get_trace reads one.
 */

/** Traces returned when `limit` is not given, and the most it may ask for. */
export const SEARCH_TRACES = 20
export const MAX_SEARCH_TRACES = 200
/** Matching spans the query service lists for each trace. */
export const SEARCH_SPANS = 3
/** Services named in a row. */
const SHOWN_SERVICES = 5

const attrText = (kv: OtlpKeyValue[] | undefined, skip: ReadonlySet<string>): string =>
  pairsText((kv ?? []).filter((x) => !skip.has(x.key)).slice(0, 6).map((x) => [x.key, valueText(x.value)]), 80)
const NONE: ReadonlySet<string> = new Set()
// A row says these in columns of their own.
const SAID: ReadonlySet<string> = new Set(['service.name', 'duration', 'name', 'rootServiceName', 'rootName', 'traceDuration'])

const spanLine = (x: TempoSpan): string => `${cell(x.name ?? '', 80) || '(no name)'} ${durationText(Number(x.durationNanos))}${x.attributes?.length ? ` ${attrText(x.attributes, SAID)}`.trimEnd() : ''}`

interface Row {
  /** What the row says beside its id, start and duration. */
  says: string
  /** The row when the one above it says the same, and how long the spans that matched took, which it says when those differ. */
  short: string
  took: string
  id: string | null
  start: bigint | null
  durationMs: number
  errors: number
  spans: number
  item: Item
}

function rowOf(t: TempoTraceSummary, i: number): Row {
  const id = traceIdOf(t.traceID)
  const start = nsOf(t.startTimeUnixNano)
  const stats = Object.entries(t.serviceStats ?? {}).map(([service, x]) => ({ service, spans: Number(x.spanCount) || 0, errors: Number(x.errorCount) || 0 }))
  stats.sort((a, b) => b.errors - a.errors || b.spans - a.spans || (a.service < b.service ? -1 : 1))
  const errors = stats.reduce((a, x) => a + x.errors, 0)
  const spans = stats.reduce((a, x) => a + x.spans, 0)
  const durationMs = Number(t.durationMs ?? 0)
  const sets = t.spanSets ?? (t.spanSet ? [t.spanSet] : [])
  const matched = sets.reduce((a, x) => a + (Number(x.matched) || 0), 0)
  const listed = sets.flatMap((x) => x.spans ?? []).slice(0, SEARCH_SPANS)
  const values = sets.map((x) => attrText(x.attributes, NONE)).filter(Boolean).slice(0, 3)
  const services = stats.slice(0, SHOWN_SERVICES).map((x) => `${cell(x.service, 80) || '(no service)'} ${x.spans}${x.errors ? ` (${plural(x.errors, 'error')})` : ''}`)
  const head = `${id ?? '(no valid id)'} | ${start === null ? '-' : isoNs(start)} | ${durationMs > 0 ? durationText(durationMs * 1e6) : '<1ms'} | `
  const where = `${joined(cell(t.rootServiceName ?? '', 80) || '-', cell(t.rootTraceName ?? '', 120) || '-')} | ${plural(spans, 'span')}, ${plural(errors, 'error')}: ${services.join(', ')}${stats.length > SHOWN_SERVICES ? `, +${stats.length - SHOWN_SERVICES} services` : ''}\n`
  const count = `  ${plural(matched, 'span')} matched${values.length ? ` [${values.join('; ')}]` : ''}: `
  return {
    // The whole of it, not the services shown; of the spans that matched all but how long they took.
    says: JSON.stringify([where, stats, count, listed.map((x) => [x.name ?? '', attrText(x.attributes, SAID)])]),
    short: `${head}as the one above`,
    took: `${listed.map((x) => `${cell(x.name ?? '', 80) || '(no name)'} ${durationText(Number(x.durationNanos))}`).join('; ')}${matched > listed.length ? '; …' : ''}`,
    id,
    start,
    durationMs,
    errors,
    spans,
    item: {
      key: id ?? `t${i}`,
      text:
        head + where + count +
        `${listed.map(spanLine).join('; ')}${matched > listed.length ? '; …' : ''}\n`,
      data: {
        traceId: id,
        start: start === null ? null : isoNs(start),
        durationMs,
        rootService: clean(t.rootServiceName ?? '', { max: MAX.label }) || null,
        rootName: clean(t.rootTraceName ?? '', { max: MAX.label }) || null,
        spans,
        errors,
        services: stats.slice(0, 50).map((x) => ({ service: clean(x.service, { max: MAX.label }), spans: x.spans, errors: x.errors })),
        matched,
        matchedSpans: listed.map((x) => ({ spanId: /^[0-9a-f]{1,16}$/.test(x.spanID) ? x.spanID.padStart(16, '0') : null, name: clean(x.name ?? '', { max: MAX.label }), start: ((n) => (n === null ? null : isoNs(n)))(nsOf(x.startTimeUnixNano)), durationMs: Number(x.durationNanos) / 1e6, attributes: Object.fromEntries((x.attributes ?? []).slice(0, 50).map((a) => [clean(a.key, { max: MAX.name }), clean(valueText(a.value), { max: MAX.label })])) })),
      },
    },
  }
}

export interface FoundSpec {
  tool: string
  s: Session
  args: Record<string, unknown>
  c: CursorState | null
  r: TimeRange
  limit: number
  maxTokens: number
  note?: string
}

/** The answer to a search that found something. */
export function foundTraces(q: FoundSpec, data: TempoSearchResponse): ToolResult {
  const rows = data.traces.map(rowOf)
  const full = rows.length >= q.limit
  const inspected = Number(data.metrics?.inspectedTraces ?? 0)
  // The trace most likely to say what is wrong: most errors, then longest.
  const usable = rows.filter((x) => x.id !== null && x.start !== null)
  const best = [...usable].sort((a, b) => b.errors - a.errors || b.durationMs - a.durationMs)[0]
  const why = !best ? '' : !best.errors ? 'the longest one' : usable.filter((x) => x.errors === best.errors).length > 1 ? 'the longest of those with the most errors' : 'the one with the most errors'
  // Read around its start, a longer trace would lack what began later than that.
  const at = best && best.durationMs * 1e6 < Number(TRACE_MARGIN_NS) ? `, "at": "${isoNs(best.start!)}"` : ''
  const offset = q.c?.o ?? 0
  // The first row of a page has none above it.
  const items = rows.map((x, i) => (i > offset && x.says === rows[i - 1]!.says ? { ...x.item, text: `${x.short}${x.took === rows[i - 1]!.took ? '' : `; matched: ${x.took}`}\n` } : x.item))
  return pagedResult({
    tool: q.tool,
    s: q.s,
    args: q.args,
    maxTokens: q.maxTokens,
    header:
      (q.note ?? '') +
      `query: traces (TraceQL search) over ${spanText(q.r)}: ${full ? `the ${countText(rows.length)} most recent that match; there can be more (raise "limit", or count them with | count_over_time())` : `${plural(rows.length, 'trace')} matched`}${inspected > 0 ? `, of ${countText(inspected)} read` : ''}.\n` +
      'Columns: trace id | start | duration | root service: root span | spans and errors by service; then the spans that matched\n',
    items,
    offset,
    pinned: pinRange(q.r),
    footer: () => (best ? `Next: get_trace {"trace_id": "${best.id}"${at}} reads ${rows.length === 1 ? 'it' : why}.\n` : '') + costText(q.s.usage),
    meta: { resultType: 'traces', format: 'digest', found: rows.length, limitReached: full, complete: !full, range: { start: q.r.start, end: q.r.end, step: q.r.step } },
    data: { warnings: [] },
  })
}
