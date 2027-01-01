import type { LokiData } from '../../../contracts/engine'
import { CURSOR_ARG, MAX_TOKENS_ARG, TIME_ARG, parseTime, ArgError } from '../args'
import type { Result } from '../clients'
import { type LogEntry, type LokiStreams, SOURCE_LABELS, TRACE_LABELS, entriesOf, levelOf, matchedLines, plain, serviceOfLine, sharedLabels, spanOfLine } from '../logs'
import { type CursorState, type Item, budgetOf, lazyItem } from '../page'
import type { Session } from '../session'
import { TRACE_MARGIN_NS, costText, countText, durationText, isoNs, plural, rangeArgs, traceIdOf } from '../signals'
import { type ToolDef, type ToolResult, ToolError, pagedResult } from '../tool'
import { type Attr, type SpanGroup, type Trace, type TraceSpan, ancestors, attr, childrenOf, criticalPath, durationNs, errorOrigins, mainRoot, outline, pathTime, traceOf } from '../traces'
import { cell, clean, cleanLabels, joined, labelsText, MAX, pairsText, quoted } from '../untrusted'
import { cursorOf } from './common'
import { LABEL_CHARS, fewerText, levelAndService, rowsText } from './lines'
import { ask, isLimit, signalError } from './upstream'

/**
 * `get_trace` (D110): one trace, small enough to read. A trace of 5,000 spans is 1.5 MB of JSON and
 * more; what an agent needs of it is which span failed first, with its message, and where the time went.
 * That is the summary. Every span, one span in full, and the log lines of the trace are a further
 * call each.
 */

export const TRACE_VIEWS = ['summary', 'spans', 'logs'] as const
/** Spans of the summary's tree shown one by one, at most; the others are counted under them. */
export const MAX_TREE_SPANS = 60
/** Places errors start that the summary tells in full. */
export const MAX_ERRORS = 10
/** Kinds of spans the summary's critical path names. */
const PATH_ROWS = 8
/** Rows for the children of one span, with `span_id`. */
const MAX_CHILDREN = 50
/** Log lines read for one trace. */
export const MAX_TRACE_LINES = 1000
/** How far around the trace its log lines are looked for, in seconds: less when the limits refuse more. */
const LOG_MARGINS = [60, 5, 0]
/** Services a log query names. */
const MAX_SERVICES = 50

interface Call {
  tool: string
  s: Session
  args: Record<string, unknown>
  c: CursorState | null
  id: string
  t: Trace
  maxTokens: number
  note: string
  /** What was looked for, when that was not every span: a sentence for the first line of every view. What was read cannot show what was not. */
  near: string
  /** "at" does not reach the whole trace: its later pages read it without. */
  whole: boolean
}

// ---- spans as text ----

const nameOf = (x: { service: string; name: string }): string => joined(cell(x.service, 80) || '(no service)', cell(x.name, 160) || '(no name)')
const offsetOf = (t: Trace, at: bigint): string => `${at < t.start ? '' : '+'}${durationText(Number(at - t.start))}`

/** Attributes that say what a span did, most telling first; the first of each group that is present. */
const TELLING: string[][] = [
  ['error.type'],
  ['http.response.status_code', 'http.status_code', 'rpc.grpc.status_code'],
  ['http.request.method', 'http.method', 'rpc.method', 'db.operation.name', 'db.operation', 'messaging.operation.name', 'messaging.operation'],
  ['http.route', 'url.path', 'http.target', 'url.full', 'http.url', 'rpc.service', 'messaging.destination.name', 'messaging.destination'],
  ['db.query.text', 'db.statement', 'db.query.summary'],
  ['db.system.name', 'db.system', 'messaging.system', 'rpc.system'],
  ['db.namespace', 'db.name', 'db.collection.name', 'db.sql.table'],
  ['peer.service', 'server.address', 'net.peer.name', 'http.host'],
]

function telling(x: TraceSpan, max: number): Attr[] {
  const out: Attr[] = []
  for (const names of TELLING) {
    const v = attr(x.attrs, ...names)
    if (v !== undefined && !x.name.includes(v)) out.push([names.find((n) => attr(x.attrs, n) !== undefined)!, v])
    if (out.length >= max) break
  }
  return out
}

/** What a failed span says went wrong: its status message, then its last exception. */
function reasons(x: TraceSpan): { message: string; exception: { type: string; message: string } | null } {
  const e = [...x.events].reverse().find((v) => v.name === 'exception' || attr(v.attrs, 'exception.type', 'exception.message') !== undefined)
  return { message: x.statusMessage, exception: e ? { type: attr(e.attrs, 'exception.type') ?? '', message: attr(e.attrs, 'exception.message') ?? '' } : null }
}
function reasonText(x: TraceSpan, max: number): string {
  const r = reasons(x)
  const parts = [r.message ? quoted(r.message, max) : '', r.exception && r.exception.message !== r.message ? `exception ${[cell(r.exception.type, 120), quoted(r.exception.message, max)].filter((y) => y && y !== '""').join(' ')}` : '']
  return parts.filter(Boolean).join('; ')
}

const spanData = (t: Trace, x: TraceSpan): Record<string, unknown> => ({
  spanId: x.id || null,
  parentSpanId: x.parentId || null,
  service: clean(x.service, { max: MAX.label }) || null,
  name: clean(x.name, { max: MAX.label }),
  kind: x.kind || null,
  startOffsetMs: Number(x.start - t.start) / 1e6,
  durationMs: durationNs(x) / 1e6,
  error: x.error,
})

/** From the root down to the span, the spans in between; a long path is told by its ends. */
function pathText(t: Trace, i: number): string {
  const up = ancestors(t, i).reverse()
  const named = (l: number[]) => l.map((k) => nameOf(t.spans[k]!))
  if (up.length === 0) return ''
  return up.length <= 5 ? named(up).join(' > ') : [...named(up.slice(0, 2)), `(${up.length - 4} spans)`, ...named(up.slice(-2))].join(' > ')
}

/** Equal spans on one line: how many, and their time. */
const groupText = (g: SpanGroup): string =>
  `${countText(g.spans)} × ${nameOf(g)} | ${g.spans > 1 ? `${durationText(g.total)} in all, longest ${durationText(g.longest)}` : durationText(g.longest)}${g.errors ? ` | ${plural(g.errors, 'ERROR', 'ERRORS')}` : ''}`
const groupData = (g: SpanGroup): Record<string, unknown> => ({ service: clean(g.service, { max: MAX.label }) || null, name: clean(g.name, { max: MAX.label }), spans: g.spans, errors: g.errors, totalMs: g.total / 1e6, longestMs: g.longest / 1e6 })

/** What has no row, under a span of `service`: the names when they are few, with the service where it is another one. */
const restText = (r: { spans: number; errors: number; kinds: number; names: { service: string; name: string }[] }, service: string | null, one: string, many?: string): string =>
  `(${plural(r.spans, one, many)}${r.names.length ? `: ${r.names.map((x) => (x.service === service ? cell(x.name, 160) || '(no name)' : nameOf(x))).join(', ')}` : ` of ${plural(r.kinds, 'kind')}`}${r.errors ? ` | ${plural(r.errors, 'ERROR', 'ERRORS')}` : ''})`

// ---- the summary ----

interface ServiceRow {
  service: string
  spans: number
  errors: number
  pathNs: number
}

function servicesOf(t: Trace, time: Map<number, number>): ServiceRow[] {
  const by = new Map<string, ServiceRow>()
  for (const x of t.spans) {
    let r = by.get(x.service)
    if (!r) by.set(x.service, (r = { service: x.service, spans: 0, errors: 0, pathNs: 0 }))
    r.spans++
    if (x.error) r.errors++
    r.pathNs += time.get(x.i) ?? 0
  }
  return [...by.values()].sort((a, b) => b.errors - a.errors || b.pathNs - a.pathNs || b.spans - a.spans || (a.service < b.service ? -1 : 1))
}

const percent = (part: number, whole: number): string => {
  const p = whole > 0 ? (part / whole) * 100 : 0
  return `${p >= 10 ? Math.round(p) : Number(p.toPrecision(1))}%`
}

/** Where the trace is and how it went, in numbers: the first line of every view. */
function about(q: Call, services: number, origins: number): string {
  const { t } = q
  const failed = t.spans.filter((x) => x.error).length
  return (
    `${plural(t.spans.length, 'span')} of ${plural(services, 'service')} over ${durationText(Number(t.end - t.start))} from ${isoNs(t.start)}; ` +
    (failed ? `${countText(failed)} failed, the errors start in ${countText(origins)}` : 'none failed') +
    (t.roots.length > 1 ? `; ${countText(t.roots.length)} roots` : '') +
    (t.orphans ? `; ${plural(t.orphans, 'span names', 'spans name')} a parent that is not here (not sent, ${q.near ? 'still to come, or started earlier' : 'or still to come'})` : '') +
    `.${q.near}\n`
  )
}

const metaOf = (q: Call, view: string, services: number): Record<string, unknown> => ({
  traceId: q.id,
  view,
  start: isoNs(q.t.start),
  durationMs: Number(q.t.end - q.t.start) / 1e6,
  spans: q.t.spans.length,
  services,
  failed: q.t.spans.filter((x) => x.error).length,
  roots: q.t.roots.length,
  missingParents: q.t.orphans,
})

/** What every page after the first repeats: the number of spans, so that a trace that grew meanwhile is said to have. */
const pinned = (q: Call, more: Record<string, unknown> = {}): Record<string, unknown> => ({ n: (q.c?.p?.n as number | undefined) ?? q.t.spans.length, ...(q.whole ? { w: true } : {}), ...more })
const grown = (q: Call): string => {
  const n = q.c?.p?.n
  return typeof n === 'number' && n !== q.t.spans.length ? `The trace has ${countText(q.t.spans.length)} spans now and had ${countText(n)} on the first page: rows can repeat or be missing. Start again without "cursor".\n` : ''
}

function summary(q: Call): ToolResult {
  const { t } = q
  const origins = errorOrigins(t)
  const main = mainRoot(t)
  const path = main === null ? [] : criticalPath(t, main)
  const time = pathTime(path)
  const rootNs = main === null ? 0 : durationNs(t.spans[main]!)
  const services = servicesOf(t, time)
  const items: Item[] = []

  items.push({
    key: 'services',
    text: `services: ${services.slice(0, 12).map((x) => `${cell(x.service, 80) || '(no service)'} ${plural(x.spans, 'span')}${x.errors ? `, ${plural(x.errors, 'error')}` : ''}`).join('; ')}${services.length > 12 ? `; ${services.length - 12} more` : ''}\n`,
    data: { row: 'services', services: services.slice(0, 100).map((x) => ({ service: clean(x.service, { max: MAX.label }) || null, spans: x.spans, errors: x.errors, criticalMs: x.pathNs / 1e6 })) },
  })

  for (const i of origins.slice(0, MAX_ERRORS)) {
    const x = t.spans[i]!
    const why = reasons(x)
    const facts = telling(x, 5)
    const via = pathText(t, i)
    items.push({
      key: `e${i}`,
      text: `error in ${nameOf(x)} | ${offsetOf(t, x.start)}, ${durationText(durationNs(x))}${x.id ? ` | span ${x.id}` : ''}\n  ${reasonText(x, 300) || 'no message'}${facts.length ? ` | ${pairsText(facts, 160)}` : ''}\n${via ? `  under ${via}\n` : ''}`,
      data: { row: 'error', ...spanData(t, x), message: clean(why.message, { max: MAX.long }) || null, exception: why.exception ? { type: clean(why.exception.type, { max: MAX.label }), message: clean(why.exception.message, { max: MAX.long }) } : null, attributes: Object.fromEntries(facts.map(([k, v]) => [clean(k, { max: MAX.name }), clean(v, { max: MAX.text })])), path: ancestors(t, i).reverse().slice(0, 50).map((k) => nameOf(t.spans[k]!)) },
    })
  }
  if (origins.length > MAX_ERRORS) items.push({ key: 'errors', text: `(errors start in ${plural(origins.length - MAX_ERRORS, 'more span')}; the view "spans" has them all)\n`, data: { row: 'errors', more: origins.length - MAX_ERRORS } })

  if (rootNs > 0) {
    const by = new Map<string, { x: TraceSpan; ns: number; spans: number }>()
    for (const [i, ns] of time) {
      const x = t.spans[i]!
      const key = `${x.service}\u0000${x.name}`
      const r = by.get(key)
      if (r) {
        r.ns += ns
        r.spans++
      } else by.set(key, { x, ns, spans: 1 })
    }
    const rows = [...by.values()].sort((a, b) => b.ns - a.ns || a.x.i - b.x.i)
    const rest = rows.slice(PATH_ROWS)
    const restNs = rest.reduce((a, r) => a + r.ns, 0)
    items.push({
      key: 'time',
      text: `where the ${durationText(rootNs)} went${t.roots.length > 1 ? ' (longest root)' : ''}: ${rows.slice(0, PATH_ROWS).map((r) => `${nameOf(r.x)}${r.spans > 1 ? ` ×${countText(r.spans)}` : ''} ${durationText(r.ns)} (${percent(r.ns, rootNs)})`).join('; ')}${rest.length ? `; ${plural(rest.length, 'other')} ${durationText(restNs)} (${percent(restNs, rootNs)})` : ''}\n`,
      data: { row: 'criticalPath', rootMs: rootNs / 1e6, parts: rows.slice(0, 50).map((r) => ({ service: clean(r.x.service, { max: MAX.label }) || null, name: clean(r.x.name, { max: MAX.label }), spans: r.spans, ms: r.ns / 1e6, share: r.ns / rootNs })) },
    })
  }

  const tree = outline(t, MAX_TREE_SPANS, { origins, path: time })
  /** The id of the span a group is counted under; null at the top. */
  const underOf = (i: number | null): string | null => (i === null ? null : t.spans[i]!.id || null)
  for (const row of tree.rows) {
    const pad = '  '.repeat(Math.min(row.depth, 12))
    if (row.kind === 'span') {
      const x = t.spans[row.span]!
      const share = (time.get(x.i) ?? 0) / (rootNs || 1)
      const marked = x.error || x.parent === null || share >= 0.1
      items.push({
        key: `s${x.i}`,
        text: `${pad}${nameOf(x)} | ${offsetOf(t, x.start)} | ${durationText(durationNs(x))}${x.error ? ' | ERROR' : ''}${marked && x.id ? ` | ${x.id}` : ''}${row.skipped ? ` | ${plural(row.skipped, 'level')} between not shown` : ''}\n`,
        data: { row: 'span', depth: row.depth, skippedLevels: row.skipped, ...spanData(t, x) },
      })
    } else if (row.kind === 'group') {
      const g = row
      items.push({
        key: `g${g.under ?? 'r'}:${items.length}`,
        text: `${pad}(${groupText(g)})\n`,
        data: { row: 'group', depth: g.depth, under: underOf(g.under), ...groupData(g) },
      })
    } else {
      items.push({ key: `r${row.under ?? 'r'}:${items.length}`, text: `${pad}${restText(row, row.under === null ? null : t.spans[row.under]!.service, 'more span')}\n`, data: { row: 'rest', depth: row.depth, under: underOf(row.under), spans: row.spans, errors: row.errors, kinds: row.kinds } })
    }
  }

  const bad = origins.find((i) => t.spans[i]!.id !== '')
  return pagedResult({
    tool: q.tool,
    s: q.s,
    args: q.args,
    maxTokens: q.maxTokens,
    header:
      `${q.note}${grown(q)}get_trace: ${q.id}: ${about(q, services.length, origins.length)}` +
      `Services, where errors start, where the time went, then the tree: service: span | start | duration${t.spans.length > tree.kept ? `; ${plural(tree.kept, 'span')} one by one, the others counted in (n × …) under their nearest parent shown` : ''}.\n`,
    items,
    offset: q.c?.o ?? 0,
    pinned: pinned(q),
    footer: () => `Next: the same call with "view": "logs" for what was logged in this trace, or "span_id"${bad !== undefined ? `: "${t.spans[bad]!.id}" for all of the first error` : ' for one span in full'}, or "view": "spans" for every span.\n` + costText(q.s.usage),
    meta: { ...metaOf(q, 'summary', services.length), errorOrigins: origins.length },
  })
}

// ---- every span ----

function everySpan(q: Call): ToolResult {
  const { t } = q
  const services = new Set(t.spans.map((x) => x.service)).size
  const row = (x: TraceSpan): string => {
    const facts = telling(x, 3)
    const why = x.error ? reasonText(x, 160) : ''
    return `${offsetOf(t, x.start)} | ${durationText(durationNs(x))} | ${nameOf(x)}${x.kind && x.kind !== 'internal' ? ` | ${x.kind}` : ''}${x.error ? ' | ERROR' : ''} | ${x.id || '-'} < ${x.parentId || 'root'}${facts.length ? ` | ${pairsText(facts, 100)}` : ''}${why ? ` | ${why}` : ''}\n`
  }
  const items = t.spans.map((x): Item =>
    lazyItem(`s${x.i}`, () => row(x), () => ({ ...spanData(t, x), attributes: Object.fromEntries(telling(x, 3).map(([k, v]) => [clean(k, { max: MAX.name }), clean(v, { max: MAX.text })])), ...(x.error ? { message: clean(x.statusMessage, { max: MAX.text }) || null } : {}) })),
  )
  return pagedResult({
    tool: q.tool,
    s: q.s,
    args: q.args,
    maxTokens: q.maxTokens,
    header: `${q.note}${grown(q)}get_trace: ${q.id}: ${about(q, services, errorOrigins(t).length)}Every span in the order they started: start | duration | service: span | kind | id < parent id | attributes\n`,
    items,
    offset: q.c?.o ?? 0,
    pinned: pinned(q),
    footer: () => costText(q.s.usage),
    meta: metaOf(q, 'spans', services),
  })
}

// ---- one span ----

function oneSpan(q: Call, spanId: string): ToolResult {
  const { t } = q
  const hits = t.spans.filter((x) => x.id === spanId)
  if (!hits.length && q.near) throw new ToolError('not-found', `No span ${spanId} is among those of the trace that started within two hours of "at".`, 'Call again without "at": then every part of the trace is looked for.', { status: 404 })
  if (!hits.length) throw new ToolError('not-found', `The trace has no span ${spanId}.`, 'Use a span id from get_trace of the same trace.', { status: 404 })
  const items: Item[] = []
  const add = (key: string, text: string, data: Record<string, unknown>) => items.push({ key: `${key}:${items.length}`, text: `${text}\n`, data })
  const pair = (kind: string, [k, v]: Attr, max = MAX.long as number) => add(kind, `${kind} ${cell(k, MAX.name)} = ${clean(v, { max })}`, { row: kind, name: clean(k, { max: MAX.name }), value: clean(v, { max }) })
  for (const x of hits) {
    const why = reasonText(x, MAX.long)
    add('span', `${nameOf(x)}${x.kind ? ` | ${x.kind}` : ''} | ${offsetOf(t, x.start)} | ${durationText(durationNs(x))} | ${x.error ? 'ERROR' : 'ok'}${why ? ` | ${why}` : ''}`, { row: 'span', ...spanData(t, x), message: clean(x.statusMessage, { max: MAX.long }) || null })
    const via = pathText(t, x.i)
    if (via) add('path', `under ${via}`, { row: 'path', path: ancestors(t, x.i).reverse().slice(0, 50).map((k) => nameOf(t.spans[k]!)) })
    for (const e of x.events) {
      // A stack trace is most of an exception; it is the part a person would open the span for.
      add('event', `event ${offsetOf(t, e.time)} ${cell(e.name, 120)}${e.attrs.map(([k, v]) => `\n  ${cell(k, MAX.name)} = ${clean(v, { max: MAX.spec })}`).join('')}`, { row: 'event', name: clean(e.name, { max: MAX.label }), offsetMs: Number(e.time - t.start) / 1e6, attributes: Object.fromEntries(e.attrs.map(([k, v]) => [clean(k, { max: MAX.name }), clean(v, { max: MAX.spec })])) })
    }
    for (const a of x.attrs) pair('attribute', a)
    for (const l of x.links) add('link', `link to trace ${l.traceId || '-'} span ${l.spanId || '-'}${l.attrs.length ? ` | ${pairsText(l.attrs.slice(0, 10), 120)}` : ''}`, { row: 'link', traceId: l.traceId || null, spanId: l.spanId || null, attributes: Object.fromEntries(l.attrs.slice(0, 50).map(([k, v]) => [clean(k, { max: MAX.name }), clean(v, { max: MAX.label })])) })
    const lost = [x.dropped.attributes ? `${countText(x.dropped.attributes)} attributes` : '', x.dropped.events ? `${countText(x.dropped.events)} events` : '', x.dropped.links ? `${countText(x.dropped.links)} links` : ''].filter(Boolean)
    if (lost.length) add('dropped', `the client left out ${lost.join(', ')}`, { row: 'dropped', ...x.dropped })
    for (const c of childrenOf(t, x.i, MAX_CHILDREN)) {
      if (c.kind === 'rest') {
        add('child', restText(c, x.service, 'more child', 'more children'), { row: 'children', more: c.spans, errors: c.errors, kinds: c.kinds })
        continue
      }
      const y = t.spans[c.span]!
      if (c.kind === 'group') add('child', `children ${groupText(c)}: ${y.id || '-'}`, { row: 'childGroup', ...groupData(c), longestSpanId: y.id || null })
      else add('child', `child ${nameOf(y)} | ${offsetOf(t, y.start)} | ${durationText(durationNs(y))}${y.error ? ' | ERROR' : ''} | ${y.id || '-'}`, { row: 'child', ...spanData(t, y) })
    }
    if (x.scope) add('scope', `instrumentation library = ${clean(x.scope, { max: MAX.long })}`, { row: 'scope', name: 'instrumentation', value: clean(x.scope, { max: MAX.long }) })
    for (const a of x.resource) pair('resource', a)
  }
  const services = new Set(t.spans.map((x) => x.service)).size
  return pagedResult({
    tool: q.tool,
    s: q.s,
    args: q.args,
    maxTokens: q.maxTokens,
    header: `${q.note}${grown(q)}get_trace: span ${spanId} of ${q.id}${hits.length > 1 ? `: ${hits.length} spans were sent with this id, all of them below` : ''}. Its events, attributes, links, children, then the resource it ran in.${q.near}\n`,
    items,
    offset: q.c?.o ?? 0,
    pinned: pinned(q),
    footer: () => costText(q.s.usage),
    meta: { ...metaOf(q, 'span', services), spanId },
  })
}

// ---- the log lines of the trace ----

const regexpText = (s: string): string => s.replace(/[\\.+*?()|[\]{}^$]/g, '\\$&')

// Some clients write the id in capitals, or an id of 64 bits without the zeros before it. Never fewer
// than its last 16 digits: a line with a 1 in it is not a line of trace 1.
const shortId = (id: string): string => id.replace(/^0{1,16}/, '')
/**
 * The two ways a line has a trace id: as a label, in any of its spellings, and only in its text.
 * Services that send the id beside services that print it are common in one trace, so both are
 * always asked; no line is in both answers.
 */
const labelQuery = (sel: string, id: string): string => `${sel} | ${TRACE_LABELS.map((l) => `${l}=~"(?i)0*${shortId(id)}"`).join(' or ')}`
const textQuery = (sel: string, id: string): string => `${sel} |~ "(?i)${shortId(id)}" | ${TRACE_LABELS.map((l) => `${l}!~"(?i)0*${shortId(id)}"`).join(' | ')}`
/** Labels that streams without a `service_name` are looked for by. */
const OTHER_LABELS = SOURCE_LABELS.filter((l) => l !== 'service_name')

async function traceLogs(q: Call): Promise<ToolResult> {
  const { s, t, id } = q
  const names = [...new Set(t.spans.map((x) => x.service || 'unknown_service'))]
  const bySize = names.slice(0, MAX_SERVICES)
  const own = `{service_name=~${JSON.stringify(bySize.map(regexpText).join('|'))}}`
  const window = (margin: number) => ({ start: t.start - BigInt(margin) * 1_000_000_000n, end: t.end + BigInt(margin) * 1_000_000_000n + 1n })
  interface Found {
    /** Oldest first. */
    entries: LogEntry[]
    matched: number
    /** How many of `entries` have the id only in their text. */
    inText: number
  }
  type Refused = Extract<Result<LokiData>, { ok: false }>
  let most = MAX_TRACE_LINES
  const read = async (sel: string, margin: number): Promise<Found | Refused> => {
    const [label, text] = await Promise.all([labelQuery, textQuery].map((q) => ask(s, (o) => s.query.logs(q(sel, id), window(margin), { limit: most, direction: 'forward' }, o), { query: true })))
    if ([label!, text!].some((x) => !x.ok && x.errorType === 'too_large') && most === MAX_TRACE_LINES) {
      most = MAX_TRACE_LINES / 4
      return read(sel, margin)
    }
    if (!label!.ok) return label!
    if (!text!.ok) return text!
    const some = [label!.data as LokiStreams, text!.data as LokiStreams]
    const lists = some.map(entriesOf)
    const printed = new Set(lists[1]!)
    // Each answer is whole up to its last line, so the first lines of both together are the first of the trace.
    const entries = lists.flat().sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0)).slice(0, most)
    return { entries, matched: lists.reduce((n, l, i) => n + Math.max(l.length, matchedLines(some[i]!) ?? 0), 0), inText: entries.filter((e) => printed.has(e)).length }
  }

  // A later page asks what the first one found lines with.
  const p = q.c?.p as { m?: unknown; l?: unknown } | undefined
  let margin = LOG_MARGINS.find((m) => m === p?.m) ?? LOG_MARGINS[0]!
  let label = typeof p?.l === 'string' ? (OTHER_LABELS.find((l) => l === p.l) ?? null) : null
  /** Streams that could not be searched: the label they have, and why. */
  let unread: { label: string; why: string } | null = null
  let res = await read(label ? `{${label}=~".+"}` : own, margin)
  if (!q.c) {
    for (const m of LOG_MARGINS.slice(1)) {
      if (!('ok' in res) || !isLimit(res)) break
      margin = m
      res = await read(own, margin)
    }
    if (!('ok' in res) && res.entries.length === 0) {
      // Lines pushed with labels of their own have no service_name to select them by.
      const labels = await ask(s, (o) => s.query.logLabels(window(margin), undefined, o))
      const other = labels.ok && Array.isArray(labels.data) ? OTHER_LABELS.find((l) => labels.data.includes(l)) : undefined
      if (other) {
        const more = await read(`{${other}=~".+"}`, margin)
        if (!('ok' in more)) [res, label] = [more, other]
        else unread = { label: other, why: isLimit(more) ? 'that is more than one query may read' : 'the query service did not answer' }
      }
    }
  }
  if ('ok' in res) {
    const r = { start: Number(t.start / 1_000_000_000n), end: Number(t.end / 1_000_000_000n) + 1, step: 1 }
    const e = signalError(res, { lang: 'logql', expr: labelQuery(own, id), r, what: 'the log query for this trace' })
    // This tool takes no range and no labels: what makes the query smaller is asked of another one.
    const smaller = ['timeout', 'too_large', 'execution'].includes(res.errorType)
    throw smaller ? new ToolError(e.code, e.message, `Ask for the lines of one service: query with "lang": "logql", ${rangeArgs(r)} and {service_name="<a service of this trace>"} | trace_id="${id}", or |= "${id}" where the lines only print the id. The view "summary" names the services.`, { status: e.opts.status, detail: e.opts.detail }) : e
  }
  const { entries, matched, inText } = res
  const shared = entries.length > 1 ? sharedLabels(entries) : []
  const onEvery = new Set(shared.map(([k]) => k))
  const byId = new Map(t.spans.filter((x) => x.id).map((x) => [x.id, x]))
  const spanName = (e: LogEntry): string => {
    const span = spanOfLine(e)
    return span === null ? '-' : `${cell(byId.get(span)?.name ?? '', 80)} ${span}`.trimStart()
  }
  const rows = rowsText(entries, onEvery, { columns: "time after the trace's start | level | service | span", of: (e) => `${offsetOf(t, e.ts)} | ${levelAndService(e)} | ${spanName(e)}` }, { trace: false, span: false })
  const items = entries.map((e, i): Item =>
    lazyItem(`l${i}`, () => rows.row(e), () => ({ time: isoNs(e.ts), offsetMs: Number(e.ts - t.start) / 1e6, level: levelOf(e.labels, e.line), service: clean(serviceOfLine(e), { max: MAX.label }) || null, spanId: spanOfLine(e), line: clean(plain(e.line), { max: MAX.long }), labels: cleanLabels(e.labels) })),
  )
  const services = names.length
  // An agent ends an investigation with "there are no log lines", so it is said which streams that is about.
  const when = `from ${margin ? `${margin} s before the trace to ${margin} s after it` : 'the time of the trace itself'}`
  const ownLogs = `in the logs of ${names.length > MAX_SERVICES ? `${MAX_SERVICES} of its ${names.length} services` : 'its services'}`
  return pagedResult({
    tool: q.tool,
    s,
    args: q.args,
    maxTokens: q.maxTokens,
    header:
      `${q.note}${most < MAX_TRACE_LINES ? fewerText(most) : ''}get_trace: ${id}: ${about(q, services, errorOrigins(t).length)}` +
      (entries.length
        ? `${plural(matched, 'log line')} ${matched === 1 ? 'has' : 'have'} its trace id${inText === entries.length ? ' in the text' : inText ? `, ${countText(inText)} of them only in the text` : ''} (${when}, ${label ? `in the streams with the label ${label}` : ownLogs})${matched > entries.length ? `; the first ${countText(entries.length)} are here, query has the rest` : ''}, oldest first. Columns: ${rows.columns}\n`
        : `No line ${ownLogs} has its trace id, as a label or in its text${label ? `, and none in the streams with the label ${label} either` : ''} (${when}). ` +
          (unread ? `The streams with the label ${unread.label} were not searched: ${unread.why}. ` : '') +
          'The services may not put the trace id in their logs: query them by time instead, with "lang": "logql".\n'),
    items,
    offset: q.c?.o ?? 0,
    pinned: { ...pinned(q), m: margin, ...(label ? { l: label } : {}) },
    prelude: shared.length ? `on every line below: ${labelsText(shared, 2 * LABEL_CHARS, ' ')}\n` : '',
    footer: () => costText(s.usage),
    meta: { ...metaOf(q, 'logs', services), matched, read: entries.length },
    data: { shared: cleanLabels(Object.fromEntries(shared)) },
  })
}

// ---- the tool ----

export const getTrace: ToolDef = {
  name: 'get_trace',
  title: 'Get a trace',
  description:
    'Read one trace by its id. The default view, summary, is small whatever the size of the trace: its services, the spans where errors start with their messages and exceptions, where the time went (the critical path), and the tree with at most 60 spans one by one and the others counted under their parents. view "spans" lists every span, paged; view "logs" the log lines written in the trace, oldest first; span_id gives one span in full, with every attribute, event and stack trace. Trace ids come from query (a TraceQL search, or the trace of a log line); pass the time that came with the id as "at".',
  scopes: ['read'],
  defaultTokens: 2000,
  readOnly: true,
  destructive: false,
  idempotent: true,
  openWorld: false,
  input: {
    type: 'object',
    additionalProperties: false,
    required: ['trace_id'],
    properties: {
      trace_id: { type: 'string', pattern: '^[0-9a-fA-F]{1,32}$', description: 'The trace id: up to 32 hexadecimal digits, e.g. "4bf92f3577b34da6a3ce929d0e0e4736".' },
      at: { ...TIME_ARG('When the trace ran, to within two hours; answers that name a trace give it. Without it every stored trace index is searched, which is slower and can be refused', 'not set'), examples: ['2026-12-01T09:00:00Z'] },
      view: { type: 'string', enum: [...TRACE_VIEWS], default: 'summary', description: 'summary (default), spans (every span) or logs (the log lines of the trace).' },
      span_id: { type: 'string', pattern: '^[0-9a-fA-F]{16}$', description: 'One span in full, instead of a view: 16 hexadecimal digits.' },
      max_tokens: MAX_TOKENS_ARG(2000),
      cursor: CURSOR_ARG,
    },
  },
  async run(s, args) {
    const c = cursorOf(this.name, args)
    const id = traceIdOf(args.trace_id)
    if (!id) throw new ToolError('invalid-arguments', 'The trace id is all zeros, which no trace has.', 'Use an id from a TraceQL search or from a log line.')
    let at: number | null = null
    if (args.at !== undefined) {
      try {
        at = parseTime(args.at, s.now, '/at')
      } catch (e) {
        if (e instanceof ArgError) throw new ToolError('invalid-arguments', `Argument ${e.path} ${e.message}.`, e.suggestion ?? 'Leave "at" out, or give the time that came with the id.')
        throw e
      }
    }
    const read = (hint: number | null) => ask(s, (o) => s.query.trace(id, hint === null ? null : { start: hint, end: hint }, o), { query: true })
    let whole = at === null || c?.p?.w === true
    let res = await read(whole ? null : at)
    let note = ''
    if (!res.ok && res.errorType === 'not_found' && !whole) {
      res = await read(null)
      whole = true
      if (res.ok) note = 'Note: the trace did not run within two hours of "at"; it was found without it.\n'
      else if (isLimit(res)) throw new ToolError('not-found', `No trace ${id} ran within two hours of "at", and looking through every stored trace index is more than one query may read.`, 'Check the time: the answer that named the trace gives it.', { status: 404 })
    }
    let t = res.ok ? traceOf(res.data) : null
    let near = ' Only spans that started within two hours of "at" were looked for; without "at" every part is.'
    if (t?.spans.length && !whole && t.end > BigInt(Math.round(at! * 1000)) * 1_000_000n + TRACE_MARGIN_NS) {
      // It goes on after the last span that was read can have started. What came later is often the end of the story.
      const all = await read(null)
      if (all.ok) {
        t = traceOf(all.data)
        whole = true
      } else near = ' Only spans that started within two hours of "at" were looked for, and the trace goes on after them; reading all of it failed, so for the rest give a later time as "at".'
    }
    if ((!res.ok && res.errorType === 'not_found') || (t && t.spans.length === 0)) {
      throw new ToolError('not-found', `No trace ${id} is stored.`, `Check the id. Spans can take some seconds to arrive, and a trace is gone when its retention has passed. Lines logged with this id: query with "lang": "logql" and {service_name=~".+"} | trace_id="${id}".`, { status: 404 })
    }
    if (!res.ok) {
      // A trace too large to hand over whole can still be asked about.
      const e = signalError(res, { lang: 'traceql', expr: '', r: { start: at ?? s.now / 1000 - 3600, end: at ?? s.now / 1000, step: 60 }, what: 'reading the trace' })
      const limited = isLimit(res)
      const fix = limited || res.errorType === 'too_large'
        ? limited && at === null
          ? 'Give the time the trace ran as "at": without it every stored trace index is read.'
          : `Ask about its spans instead: query with "lang": "traceql" and { trace:id = "${id}" && status = error }, over a short range around the trace.`
        : res.errorType === 'timeout' ? `Ask again: a second run can be faster.${at === null ? ' With the time the trace ran as "at" less is read.' : ''}`
        : e.fix
      throw new ToolError(e.code, e.message, fix, { status: e.opts.status, detail: e.opts.detail })
    }
    s.usage.series += 1
    const q: Call = { tool: this.name, s, args, c, id, t: t!, maxTokens: budgetOf(args.max_tokens, this.defaultTokens), note, near: whole ? '' : near, whole: whole && at !== null }
    if (args.span_id !== undefined) return oneSpan(q, String(args.span_id).toLowerCase())
    const view = (args.view as (typeof TRACE_VIEWS)[number] | undefined) ?? 'summary'
    return view === 'spans' ? everySpan(q) : view === 'logs' ? traceLogs(q) : summary(q)
  },
}
