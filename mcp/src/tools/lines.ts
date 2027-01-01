import type { LokiData } from '../../../contracts/engine'
import { formatDuration } from '../args'
import type { WindowNs } from '../clients'
import { type Buckets, LEVELS, type Level, type LevelCounts, type LogEntry, type LokiStreams, bucketsOf, countEntries, countQuery, countSeries, countTimes, entriesOf, levelOf, matchedLines, ownLabels, plain, serviceOfLine, sharedLabels, spanOfLine, sumOf, traceOfLine } from '../logs'
import { type CursorState, type Item, charsFor, lazyItem } from '../page'
import { type Pattern, patternText, patternsOf } from '../patterns'
import type { Session } from '../session'
import { NS_PER_S, costText, countText, isoNs, plural } from '../signals'
import { type ToolResult, ToolError, pagedResult } from '../tool'
import { cell, clean, cleanLabels, isExact, labelsText, MAX } from '../untrusted'
import { type TimeRange, badCursor, pinRange, spanText } from './common'
import { stepNs, windowNs } from './names'
import { ask, signalError } from './upstream'

/**
 * Log lines for an agent (D110): 100,000 of them do not fit in an answer, so by default `query` says
 * how many there are of each level over time, groups them into patterns and gives one example of
 * each. `format: "lines"` lists every line, page by page.
 */

/** Newest lines read to make the patterns, unless `limit` says otherwise, and the most it may say. */
export const DIGEST_LINES = 1000
export const MAX_LINES = 5000
/** Lines up to which a digest lists them all instead. */
export const LIST_ALL = 20
/** Lines one page of `format: "lines"` asks for at most. */
const MAX_PAGE_LINES = 1000
/** Characters of a line shown in a list and in an example, and of the labels beside it. */
const LINE_CHARS = 2000
const EXAMPLE_CHARS = 240
export const LABEL_CHARS = 300

/** Said when the lines asked for were more bytes than one answer may have, and `n` of them were asked for instead. */
export const fewerText = (n: number): string => `Note: so many of these lines are more than this server reads at once; at most ${countText(n)} were asked for.\n`

export interface LinesSpec {
  tool: string
  s: Session
  args: Record<string, unknown>
  c: CursorState | null
  expr: string
  r: TimeRange
  maxTokens: number
  topK: number
  /** The `limit` argument. */
  limit?: number
  /** Said first in the header, e.g. that a format does not apply. */
  note?: string
}

// ---- one line ----

/**
 * Lines as rows. The line itself comes last: it can hold any text, a `|` included, and what follows it
 * would be read as columns. Labels, trace and span are columns only when some line has one to show; `ids`
 * says which of the last two may be.
 */
export function rowsText(entries: LogEntry[], shared: ReadonlySet<string>, first: { columns: string; of: (e: LogEntry) => string }, ids = { trace: true, span: true }): { columns: string; row: (e: LogEntry) => string } {
  const labels = entries.some((e) => ownLabels(e, shared).length > 0)
  const trace = ids.trace && entries.some((e) => traceOfLine(e) !== null)
  const span = ids.span && entries.some((e) => spanOfLine(e) !== null)
  return {
    columns: `${first.columns}${labels ? ' | labels' : ''}${trace ? ' | trace id' : ''}${span ? ' | span id' : ''} | line`,
    row: (e) => `${first.of(e)}${labels ? ` | ${labelsText(ownLabels(e, shared), LABEL_CHARS, ' ') || '-'}` : ''}${trace ? ` | ${traceOfLine(e) ?? '-'}` : ''}${span ? ` | ${spanOfLine(e) ?? '-'}` : ''} | ${clean(plain(e.line), { max: LINE_CHARS })}\n`,
  }
}

/** The level and the service of a line, as two columns. */
export function levelAndService(e: LogEntry): string {
  const level = levelOf(e.labels, e.line)
  return `${level === 'other' ? '-' : level} | ${cell(serviceOfLine(e), 80) || '-'}`
}
const TIMED = { columns: 'time | level | service', of: (e: LogEntry): string => `${isoNs(e.ts)} | ${levelAndService(e)}` }

function lineData(e: LogEntry): Record<string, unknown> {
  return { time: isoNs(e.ts), timeUnixNano: String(e.ts), level: levelOf(e.labels, e.line), service: clean(serviceOfLine(e), { max: MAX.label }) || null, traceId: traceOfLine(e), spanId: spanOfLine(e), line: clean(plain(e.line), { max: LINE_CHARS }), labels: cleanLabels(e.labels) }
}

/** What every one of the lines has in common, said once above them. */
function sharedText(entries: LogEntry[]): { text: string; names: Set<string>; trace: string | null; labels: Record<string, string> } {
  const labels = entries.length > 1 ? sharedLabels(entries) : []
  const first = entries.length > 1 ? traceOfLine(entries[0]!) : null
  const trace = first && entries.every((e) => traceOfLine(e) === first) ? first : null
  const parts = [labels.length ? labelsText(labels, 2 * LABEL_CHARS, ' ') : '', trace ? `trace ${trace}` : ''].filter(Boolean)
  return { text: parts.length ? `on every line below: ${parts.join(' | ')}\n` : '', names: new Set(labels.map(([k]) => k)), trace, labels: cleanLabels(Object.fromEntries(labels)) }
}

// ---- counts ----

const countRow = (name: string, row: number[]): string => `${name} ${countText(sumOf(row))}: ${row.join(' ')}\n`

/** Lines per level and bucket, one level a row. Trusted text: levels are this server's words, the rest are numbers. */
function countsText(counts: LevelCounts, b: Buckets): string {
  const levels = LEVELS.filter((l) => counts[l])
  if (!levels.length) return ''
  const all = levels.reduce((a, l) => a.map((x, i) => x + counts[l]![i]!), new Array<number>(b.n).fill(0))
  return `Lines per ${formatDuration(Number(b.width) / Number(NS_PER_S))} from the start of the range:\n` + (levels.length > 1 ? countRow('all', all) : '') + levels.map((l) => countRow(l === 'other' ? 'no level' : l, counts[l]!)).join('')
}

const countsData = (counts: LevelCounts | null, b: Buckets): Record<string, unknown> | null =>
  counts && { bucketSeconds: Number(b.width) / Number(NS_PER_S), start: isoNs(b.start), levels: Object.fromEntries(LEVELS.filter((l) => counts[l]).map((l) => [l, counts[l]!])) }

/** Exact counts over the whole range for a query whose lines were not all read; null when they cannot be had. */
async function countAll(q: LinesSpec, b: Buckets): Promise<LevelCounts | null> {
  const t = countTimes(b)
  const res = await ask(q.s, (o) => q.s.query.logs(countQuery(q.expr, b), { start: t.start, end: t.end }, { step: t.step }, o), { query: true })
  return res.ok && res.data.resultType === 'matrix' ? countSeries(res.data, b) : null
}

// ---- the digest ----

const RANK: Record<Level, number> = { fatal: 0, error: 0, warn: 1, info: 2, debug: 2, trace: 2, other: 2 }

interface Row {
  p: Pattern
  text: string
  /** The worst one it has: a text that is logged at two levels stands where its errors do. */
  level: Level
  levels: Partial<Record<Level, number>>
  services: [string, number][]
  /** Entries are newest first: the first one is the newest. */
  newest: LogEntry
  oldest: LogEntry
  /** The newest line of its worst level that says its trace, else the newest of that level. */
  example: LogEntry
}

function rowOf(p: Pattern, entries: LogEntry[]): Row {
  const levels: Partial<Record<Level, number>> = {}
  const services = new Map<string, number>()
  for (const i of p.lines) {
    const e = entries[i]!
    const l = levelOf(e.labels, e.line)
    levels[l] = (levels[l] ?? 0) + 1
    const name = serviceOfLine(e)
    services.set(name, (services.get(name) ?? 0) + 1)
  }
  const level = LEVELS.find((l) => levels[l])!
  const worst = p.lines.filter((i) => levelOf(entries[i]!.labels, entries[i]!.line) === level)
  const newest = entries[p.lines[0]!]!
  return {
    p,
    text: patternText(p.parts, isExact),
    level,
    levels,
    services: [...services].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)),
    newest,
    oldest: entries[p.lines[p.lines.length - 1]!]!,
    example: entries[worst.find((i) => traceOfLine(entries[i]!) !== null) ?? worst[0]!]!,
  }
}

function patternItem(x: Row, i: number, read: number, shared: ReadonlySet<string>): Item {
  const n = x.p.lines.length
  const share = n / read
  const names = LEVELS.filter((l) => x.levels[l])
  const levels = names.length > 1 ? names.map((l) => `${l === 'other' ? 'no level' : l} ${countText(x.levels[l]!)}`).join(', ') : x.level === 'other' ? '-' : x.level
  const service = x.services[0]![0]
  const trace = traceOfLine(x.example)
  const span = spanOfLine(x.example)
  const own = ownLabels(x.example, shared)
  const same = !x.text.includes('<_>')
  return {
    key: `p${i}`,
    text:
      `${n} | ${share >= 0.1 ? Math.round(share * 100) : Number((share * 100).toPrecision(1))}% | ${levels} | ${cell(service, 80) || '-'}${x.services.length > 1 ? ` (+${x.services.length - 1})` : ''} | ${isoNs(x.oldest.ts)} | ${isoNs(x.newest.ts)} | ${JSON.stringify(x.text)}\n` +
      `  e.g. ${isoNs(x.example.ts)}${own.length ? ` | ${labelsText(own, LABEL_CHARS, ' ')}` : ''}${trace ? ` | trace ${trace}` : ''}${span ? ` | span ${span}` : ''}${same ? '' : ` | ${clean(plain(x.example.line), { max: EXAMPLE_CHARS })}`}\n`,
    data: {
      pattern: x.text,
      /** Ready to add to the query: the lines of this pattern. */
      filter: `|> ${JSON.stringify(x.text)}`,
      lines: n,
      share,
      levels: x.levels,
      services: x.services.slice(0, 10).map(([name, k]) => ({ service: clean(name, { max: MAX.label }) || null, lines: k })),
      first: isoNs(x.oldest.ts),
      last: isoNs(x.newest.ts),
      example: lineData(x.example),
    },
  }
}

/** The next call an agent will want: the trace behind the newest failed line. Ids and times only. */
function nextTrace(entries: LogEntry[]): string {
  const bad = entries.find((e) => RANK[levelOf(e.labels, e.line)] === 0 && traceOfLine(e)) ?? entries.find((e) => traceOfLine(e))
  if (!bad) return ''
  const failed = RANK[levelOf(bad.labels, bad.line)] === 0
  return `Next: get_trace {"trace_id": "${traceOfLine(bad)}", "at": "${isoNs(bad.ts)}"} is the trace of the newest ${failed ? 'error line' : 'line that has one'}.\n`
}

/** Lines of a log query as counts, patterns and examples; all of them when there are few. */
export async function linesDigest(q: LinesSpec, data: LokiStreams): Promise<ToolResult> {
  const entries = entriesOf(data)
  const matched = Math.max(matchedLines(data) ?? entries.length, entries.length)
  const read = entries.length
  const b = bucketsOf(q.r)
  const all = read === matched
  // Later pages repeat the patterns, not the counts.
  const first = (q.c?.o ?? 0) === 0
  const inText = entries.filter((e) => levelOf(e.labels) === 'other' && levelOf(e.labels, e.line) !== 'other').length
  const counts = all ? countEntries(entries, b) : first ? await countAll(q, b) : null
  const few = all && read <= LIST_ALL
  const shared = sharedText(entries)
  const rows = rowsText(entries, shared.names, TIMED, { trace: !shared.trace, span: true })
  const listed = few
    ? entries.map((e, i): Item => lazyItem(`l${i}`, () => rows.row(e), () => lineData(e)))
    : (() => {
        const found = patternsOf(entries.map((e) => e.line)).map((p) => rowOf(p, entries))
        found.sort((x, y) => RANK[x.level] - RANK[y.level] || y.p.lines.length - x.p.lines.length || (x.text < y.text ? -1 : 1))
        const items = found.slice(0, q.topK).map((x, i) => patternItem(x, i, read, shared.names))
        const rest = found.slice(q.topK)
        const lines = rest.reduce((a, x) => a + x.p.lines.length, 0)
        if (rest.length) items.push({ key: 'rest', text: `(${plural(rest.length, 'more pattern')} of ${plural(lines, 'line')}; raise top_k or filter to see them)\n`, data: { more: rest.length, lines } })
        return items
      })()
  const oldest = entries[entries.length - 1]!
  const header =
    (q.note ?? '') +
    `query: log lines (LogQL) over ${spanText(q.r)}: ${plural(matched, 'line')} matched${all ? '' : `; the newest ${countText(read)} were read, back to ${isoNs(oldest.ts)}: patterns, shares and examples are of those`}.\n` +
    (first && !few ? (counts ? countsText(counts, b) : 'Counts over time are not available for this query.\n') : '') +
    (first && !all && inText * 2 > read ? `Levels above come from labels; most of these lines say theirs only in their text: of the lines read, ${levelsRead(entries)}.\n` : '') +
    (few ? `Columns: ${rows.columns}; newest first\n` : 'Columns: lines | share | level | service | first | last | pattern (<_> is any text); an example of each below it, of its worst level\n')
  return pagedResult({
    tool: q.tool,
    s: q.s,
    args: q.args,
    maxTokens: q.maxTokens,
    header,
    items: listed,
    offset: q.c?.o ?? 0,
    pinned: pinRange(q.r),
    prelude: shared.text,
    footer: () =>
      nextTrace(entries) +
      (few ? '' : 'Lines of one pattern: the same query with |> and the pattern added, as it stands with its quotes. Every line: format "lines".\n') +
      costText(q.s.usage),
    meta: { resultType: 'logs', format: few ? 'lines' : 'digest', matched, read, complete: all, range: { start: q.r.start, end: q.r.end, step: q.r.step }, counts: countsData(counts, b), oldestRead: isoNs(oldest.ts) },
    data: { shared: shared.labels, warnings: [] },
  })
}

const levelsRead = (entries: LogEntry[]): string => {
  const n: Partial<Record<Level, number>> = {}
  for (const e of entries) {
    const l = levelOf(e.labels, e.line)
    n[l] = (n[l] ?? 0) + 1
  }
  return LEVELS.filter((l) => n[l]).map((l) => `${countText(n[l]!)} ${l === 'other' ? 'without a level' : l}`).join(', ')
}

// ---- every line ----

/** Where a page of lines stopped: `ts` nanoseconds and how many lines of that very time were shown. */
interface Place {
  ts: bigint
  n: number
  seen: number
}

function placeIn(c: CursorState | null): Place | null {
  if (!c) return null
  const p = c.p as { ts?: unknown; n?: unknown } | undefined
  if (typeof p?.ts !== 'string' || !/^\d{1,19}$/.test(p.ts) || !Number.isSafeInteger(p.n) || (p.n as number) < 0 || (p.n as number) > MAX_LINES) throw badCursor()
  return { ts: BigInt(p.ts), n: p.n as number, seen: c.o }
}

/**
 * Every line, newest first; null when there is none, and the numbers when the query returns those.
 * A page asks for the lines before the last one shown, so it does not depend on how many came before
 * it, and a line that arrives late changes no later page.
 */
export async function linesList(q: LinesSpec): Promise<ToolResult | Exclude<LokiData, LokiStreams> | null> {
  const at = placeIn(q.c)
  const w = windowNs(q.r)
  // The last nanosecond shown is read again: more lines can have the same time.
  const window: WindowNs = at ? { start: w.start, end: at.ts + 1n < w.end ? at.ts + 1n : w.end } : w
  const before = at?.n ?? 0
  const wanted = Math.min(MAX_PAGE_LINES, Math.ceil(charsFor(q.maxTokens) / 60), q.limit !== undefined ? Math.max(1, q.limit - (at?.seen ?? 0)) : Infinity)
  let data: LokiStreams
  let entries: LogEntry[]
  let fewer = ''
  for (let n = before + wanted + 1; ; n = Math.min(MAX_LINES, n * 4)) {
    const res = await ask(q.s, (o) => q.s.query.logs(q.expr, window, { limit: n, direction: 'backward', step: stepNs(q.r) }, o), { query: true })
    if (!res.ok && res.errorType === 'too_large' && !fewer && wanted > 1) {
      // Once: a page still needs a line more than those that were shown.
      n = before + Math.ceil(wanted / 4) + 1
      fewer = fewerText(n)
      // The loop makes four times this of it.
      n /= 4
      continue
    }
    if (!res.ok) throw signalError(res, { lang: 'logql', expr: q.expr, r: q.r })
    if (res.data.resultType !== 'streams') return res.data
    data = res.data
    entries = entriesOf(data)
    if (entries.length < n) break
    // Cut by the limit: the oldest time may have more lines than came back, so it waits for the next page.
    const oldest = entries[entries.length - 1]!.ts
    const whole = entries.filter((e) => e.ts > oldest)
    if (whole.length > before) {
      entries = whole
      break
    }
    if (n >= MAX_LINES) throw new ToolError('query-failed', `More than ${countText(MAX_LINES)} lines have the same time, ${isoNs(oldest)}; they cannot be listed one by one.`, 'Add a filter, or call without "format" for their patterns.', { status: 422 })
  }
  if (!at && entries.length === 0) return null
  const rest = entries.slice(before)
  const seen = at?.seen ?? 0
  const matched = seen + Math.max(rest.length, (matchedLines(data) ?? entries.length) - before)
  const total = q.limit !== undefined ? Math.min(matched, Math.max(q.limit, seen)) : matched
  const shown = rest.slice(0, total - seen)
  const shared = sharedText(shown)
  const rows = rowsText(shown, shared.names, TIMED, { trace: !shared.trace, span: true })
  const items = shown.map((e, i): Item => lazyItem(`l${seen + i}`, () => rows.row(e), () => lineData(e)))
  const header =
    (q.note ?? '') +
    fewer +
    `query: log lines (LogQL), newest first, over ${spanText(q.r)}: ${plural(matched, 'line')} matched${total < matched ? `, at most ${countText(total)} listed ("limit")` : ''}${seen ? `; from line ${countText(seen + 1)} on` : ''}.\n` +
    (items.length ? `Columns: ${rows.columns}\n` : '')
  return pagedResult({
    tool: q.tool,
    s: q.s,
    args: q.args,
    maxTokens: q.maxTokens,
    header,
    items,
    offset: 0,
    prelude: shared.text,
    of: { before: seen, total },
    cursorAt: (next) => {
      const last = shown[next - 1]
      const place = last ? { ts: last.ts, n: shown.slice(0, next).filter((e) => e.ts === last.ts).length + (at && last.ts === at.ts ? before : 0) } : { ts: at?.ts ?? w.end - 1n, n: before }
      return { o: seen + next, p: { ...pinRange(q.r), ts: String(place.ts), n: place.n } }
    },
    footer: () => nextTrace(shown) + costText(q.s.usage),
    meta: { resultType: 'logs', format: 'lines', matched, complete: total === matched, range: { start: q.r.start, end: q.r.end, step: q.r.step } },
    data: { shared: shared.labels, warnings: [] },
  })
}
