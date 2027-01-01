/**
 * The traces and logs side of the fake query service: Tempo's and Loki's paths over the spans and
 * lines a test puts in, in the shapes of `contracts/engine.ts`. It understands only as much TraceQL
 * and LogQL as the tools and these tests send, and is for what the real service cannot be made to
 * do on demand: hostile text in every place, refusals, delays, odd answers, traces of thousands of
 * spans in milliseconds. That the tools read the real service's answers is shown by test/real.
 */
import type { LokiData, OtlpKeyValue, OtlpSpan, OtlpTrace, SignalPlan, TempoInstantMetricsResponse, TempoSearchResponse, TempoTagScopes, TempoTraceSummary } from '../../../contracts/engine'

export interface FakeSpan {
  traceId: string
  spanId: string
  parentId?: string
  service: string
  name: string
  kind?: OtlpSpan['kind']
  /** Unix milliseconds, and how long. */
  start: number
  ms: number
  /** A list becomes an OTLP array. */
  attrs?: Record<string, string | string[]>
  resource?: Record<string, string>
  /** The instrumentation that made it. */
  scope?: string
  /** The status message of a failed span. */
  error?: string
  events?: { name: string; attrs?: Record<string, string> }[]
  links?: { traceId: string; spanId: string; attrs?: Record<string, string> }[]
}
export interface FakeLine {
  /** Unix milliseconds. */
  at: number
  /** Stream labels, and what comes with the line (`trace_id`, `severity_text`, …). */
  stream: Record<string, string>
  meta?: Record<string, string>
  line: string
}
export interface FakeSignals {
  spans: FakeSpan[]
  lines: FakeLine[]
  /** Names the tag calls add. */
  tags?: Record<string, string[]>
}

export interface SignalOptions {
  /** The deployment does not answer queries of traces and logs. */
  signalsOff?: boolean
  /** `[status, text]` for a trace or log request whose path or query contains the key. */
  signalErrors?: Record<string, [status: number, text: string]>
  /** Milliseconds every trace or log request waits. */
  signalDelayMs?: number
  /** A range longer than this many seconds is refused as holding too many rows. */
  signalMaxSeconds?: number
  /** Series one TraceQL metrics query may make. */
  signalMaxSeries?: number
  /** A trace asked for without a time is refused: too many index files. */
  signalNoTraceIndex?: boolean
  /** `/api/v1/plan` with `lang` answers this refusal. */
  signalPlanRefusal?: string
  /** Rows one query may hold, as the plan says it (30,000). */
  signalRowsLimit?: number
  /** More log lines than this in one answer are more bytes than the tools read. */
  signalMaxLines?: number
  /** Files that hold the tenant's traces and logs (4); with 0 nothing was flushed yet. */
  signalFiles?: number
}

export const HEADERS = { 'X-Viz-Files-Read': '3', 'X-Viz-Bytes-Read': '120000', 'X-Viz-Rows-Decoded': '400' }

const b64 = (hex: string): string => btoa(hex.replace(/../g, (h) => String.fromCharCode(parseInt(h, 16))))
const kv = (o: Record<string, string | string[]> | undefined): OtlpKeyValue[] =>
  Object.entries(o ?? {}).map(([key, v]) => ({ key, value: typeof v === 'string' ? { stringValue: v } : { arrayValue: { values: v.map((x) => ({ stringValue: x })) } } }))
const flat = (v: string | string[] | undefined): string => (Array.isArray(v) ? v.join(',') : (v ?? ''))
const nano = (ms: number): string => String(BigInt(Math.round(ms * 1000)) * 1000n)

/** The spans of one trace as the query service answers them. */
export function otlpTrace(spans: FakeSpan[]): OtlpTrace {
  const batches = new Map<string, FakeSpan[]>()
  for (const s of spans) {
    const key = JSON.stringify([s.service, s.resource ?? {}, s.scope ?? 'fake'])
    const l = batches.get(key)
    if (l) l.push(s)
    else batches.set(key, [s])
  }
  return {
    batches: [...batches.values()].map((list) => ({
      resource: { attributes: kv({ 'service.name': list[0]!.service, ...list[0]!.resource }) },
      scopeSpans: [
        {
          scope: { name: list[0]!.scope ?? 'fake' },
          spans: list.map((s) => ({
            traceId: b64(s.traceId),
            spanId: b64(s.spanId),
            ...(s.parentId ? { parentSpanId: b64(s.parentId) } : {}),
            name: s.name,
            kind: s.kind ?? 'SPAN_KIND_INTERNAL',
            startTimeUnixNano: nano(s.start),
            endTimeUnixNano: nano(s.start + s.ms),
            ...(s.attrs ? { attributes: kv(s.attrs) } : {}),
            ...(s.events ? { events: s.events.map((e) => ({ timeUnixNano: nano(s.start + s.ms), name: e.name, attributes: kv(e.attrs) })) } : {}),
            ...(s.links ? { links: s.links.map((l) => ({ traceId: b64(l.traceId), spanId: b64(l.spanId), attributes: kv(l.attrs) })) } : {}),
            status: s.error !== undefined ? { code: 'STATUS_CODE_ERROR', message: s.error } : {},
          })),
        },
      ],
    })),
  }
}

const tracesOf = (spans: FakeSpan[]): FakeSpan[][] => {
  const m = new Map<string, FakeSpan[]>()
  for (const s of spans) {
    const l = m.get(s.traceId)
    if (l) l.push(s)
    else m.set(s.traceId, [s])
  }
  return [...m.values()].map((l) => [...l].sort((a, b) => a.start - b.start))
}

function summaryOf(list: FakeSpan[], matched: FakeSpan[], spss: number): TempoTraceSummary {
  const root = list.find((s) => !s.parentId) ?? list[0]!
  const stats: Record<string, { spanCount: number; errorCount?: number }> = Object.create(null)
  for (const s of list) {
    const x = (stats[s.service] ??= { spanCount: 0 })
    x.spanCount++
    if (s.error !== undefined) x.errorCount = (x.errorCount ?? 0) + 1
  }
  const set = { matched: matched.length, spans: matched.slice(0, spss).map((s) => ({ spanID: s.spanId.replace(/^0+/, ''), name: s.name, startTimeUnixNano: nano(s.start), durationNanos: String(Math.round(s.ms * 1e6)), attributes: kv(s.attrs) })) }
  return { traceID: root.traceId.replace(/^0+/, ''), rootServiceName: root.service, rootTraceName: root.name, startTimeUnixNano: nano(list[0]!.start), durationMs: Math.round(Math.max(...list.map((s) => s.start + s.ms)) - list[0]!.start), spanSets: [set], spanSet: set, serviceStats: stats }
}

// ---- the little LogQL ----

const unquote = (s: string): string => (s[0] === '`' ? s.slice(1, -1) : (JSON.parse(s) as string))
type Row = FakeLine & { labels: Record<string, string> }
/** A label's value, '' without it; `constructor` is a label like others. */
const own = (o: Record<string, string>, k: string): string => (Object.hasOwn(o, k) ? o[k]! : '')

const matches = (op: string, have: string, want: string): boolean => (op === '=' ? have === want : op === '!=' ? have !== want : new RegExp(`^(?:${want.replace(/^\(\?i\)/, '')})$`, want.startsWith('(?i)') ? 'i' : '').test(have) === (op === '=~'))

const MATCHERS = /^\s*(?:[A-Za-z_][A-Za-z0-9_]*\s*(?:=~|!~|!=|=)\s*(?:"(?:[^"\\]|\\.)*"|`[^`]*`)\s*(?:,\s*|$))*$/

/** The lines a log query selects; `[error]` when it is not one this fake can read. */
function select(expr: string, lines: FakeLine[]): Row[] | [error: string] {
  const m = /^\s*\{([^}]*)\}/.exec(expr)
  if (!m) return ['parse error at line 1, col 1: syntax error: unexpected IDENTIFIER']
  if (!MATCHERS.test(m[1]!)) return [`parse error at line 1, col ${expr.indexOf('{') + 2}: syntax error: unexpected IDENTIFIER, expecting STRING`]
  let rows: Row[] = lines.map((l) => ({ ...l, labels: { ...l.stream, ...l.meta } }))
  for (const x of m[1]!.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*(=~|!~|!=|=)\s*("(?:[^"\\]|\\.)*"|`[^`]*`)/g)) rows = rows.filter((r) => matches(x[2]!, own(r.stream, x[1]!), unquote(x[3]!)))
  let rest = expr.slice(m[0].length)
  while (rest.trim()) {
    const f = /^\s*(\|=|!=|\|~|!~|\|>|!>)\s*("(?:[^"\\]|\\.)*"|`[^`]*`)/.exec(rest)
    if (f) {
      const v = unquote(f[2]!)
      const has = f[1]!.endsWith('=') ? (s: string) => s.includes(v) : f[1]!.endsWith('>') ? (s: string) => patternMatches(v, s) : (s: string) => new RegExp(v.replace(/^\(\?i\)/, ''), v.startsWith('(?i)') ? 'i' : '').test(s)
      rows = rows.filter((r) => has(r.line) === (f[1]![0] === '|'))
      rest = rest.slice(f[0].length)
      continue
    }
    const ONE = /([A-Za-z_][A-Za-z0-9_]*)\s*(=~|!~|!=|=)\s*("(?:[^"\\]|\\.)*"|`[^`]*`)/.source
    const l = new RegExp(`^\\s*\\|\\s*${ONE}(?:\\s+or\\s+${ONE})*`).exec(rest)
    if (l) {
      const any = [...l[0].matchAll(new RegExp(ONE, 'g'))]
      rows = rows.filter((r) => any.some((x) => matches(x[2]!, own(r.labels, x[1]!), unquote(x[3]!))))
      rest = rest.slice(l[0].length)
      continue
    }
    const stage = /^\s*\|\s*(?:json|logfmt|drop\s+[A-Za-z0-9_, ]+)/.exec(rest)
    if (!stage) return [`parse error at line 1, col ${expr.length - rest.length + 2}: syntax error: unexpected IDENTIFIER`]
    rest = rest.slice(stage[0].length)
  }
  return rows
}

/** Whether a line has the pieces of a `<_>` pattern in order, from its start to its end. */
export function patternMatches(pattern: string, line: string): boolean {
  const parts = pattern.split('<_>')
  let at = 0
  for (const [i, p] of parts.entries()) {
    const hit = i === 0 ? (line.startsWith(p) ? 0 : -1) : i === parts.length - 1 && p ? line.lastIndexOf(p) : line.indexOf(p, at)
    if (hit < at) return false
    at = hit + p.length
  }
  return parts[parts.length - 1] === '' || at === line.length
}

const STATS = (n: number): LokiData['stats'] => ({ summary: { bytesProcessedPerSecond: 0, linesProcessedPerSecond: 0, totalBytesProcessed: 0, totalLinesProcessed: n, execTime: 0, queueTime: 0, totalEntriesReturned: n }, querier: { store: { chunk: { postFilterLines: n } } }, ingester: {} })

const group = (labels: Record<string, string>, by: string[]): Record<string, string> => Object.fromEntries(by.filter((k) => own(labels, k)).map((k) => [k, own(labels, k)]))

/** `sum by (…) (count_over_time(<log query> [N ms|s|m|h]))` at the given times (nanoseconds). */
function counts(expr: string, lines: FakeLine[], times: bigint[]): { metric: Record<string, string>; values: [number, string][] }[] | [error: string] {
  const m = /^\s*sum by \(([^)]*)\)\s*\(count_over_time\(([\s\S]*)\[(\d+)(ms|s|m|h)\]\)\)\s*$/.exec(expr)
  if (!m) return ['parse error at line 1, col 1: syntax error: unexpected IDENTIFIER']
  const by = m[1]!.split(',').map((x) => x.trim())
  const width = BigInt(Number(m[3]) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[m[4] as 'ms']) * 1_000_000n
  const rows = select(m[2]!, lines)
  if (typeof rows[0] === 'string') return rows as [string]
  const out = new Map<string, { metric: Record<string, string>; values: [number, string][] }>()
  for (const t of times) {
    const n = new Map<string, number>()
    for (const r of rows as Row[]) {
      const at = BigInt(nano(r.at))
      if (at > t - width && at <= t) n.set(JSON.stringify(group(r.labels, by)), (n.get(JSON.stringify(group(r.labels, by))) ?? 0) + 1)
    }
    for (const [k, v] of n) {
      let s = out.get(k)
      if (!s) out.set(k, (s = { metric: JSON.parse(k) as Record<string, string>, values: [] }))
      s.values.push([Number(t / 1_000_000n) / 1000, String(v)])
    }
  }
  return [...out.values()]
}

// ---- the paths ----

const text = (status: number, message: string): Response => new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
const json = (body: unknown): Response => Response.json(body, { headers: HEADERS })
const loki = (data: unknown): Response => json({ status: 'success', data })
const nsParam = (v: string | null, fallback: bigint): bigint => (v === null ? fallback : /^\d{1,10}$/.test(v) ? BigInt(v) * 1_000_000_000n : BigInt(v))

export const isSignalPath = (path: string, params: URLSearchParams): boolean => /^\/(?:loki\/|api\/(?:v2\/)?(?:traces|search|metrics)\b)/.test(path) || (path === '/api/v1/plan' && params.has('lang') && params.get('lang') !== 'promql')

/** Answer one trace or log request from a tenant's own data. */
export function answerSignal(path: string, params: URLSearchParams, data: FakeSignals, nowSec: number, o: SignalOptions): Response {
  const q = params.get('q') ?? params.get('query') ?? params.getAll('match[]').join(' ')
  for (const [k, [status, message]] of Object.entries(o.signalErrors ?? {})) {
    if (!path.includes(k) && !q.includes(k)) continue
    // viz's own endpoint answers in the Prometheus envelope, Tempo's and Loki's in plain text.
    if (path === '/api/v1/plan') return Response.json({ status: 'error', errorType: status === 400 ? 'bad_data' : status === 503 ? 'unavailable' : 'unsupported', error: message }, { status })
    return text(status, message)
  }
  if (path === '/api/v1/plan') return plan(params, data, o)
  if (o.signalsOff) return Response.json({ status: 'error', errorType: 'not_found', error: 'not found' }, { status: 404 })
  const logs = path.startsWith('/loki/')
  const start = logs ? nsParam(params.get('start'), BigInt(nowSec - 3600) * 1_000_000_000n) : nsParam(params.get('start'), BigInt(nowSec - 3600) * 1_000_000_000n)
  const end = nsParam(params.get('end'), BigInt(nowSec) * 1_000_000_000n)
  const seconds = Number((end - start) / 1_000_000_000n)
  const one = /^\/api(?:\/v2)?\/traces\/([0-9a-f]+)$/.exec(path)
  if (!one && o.signalMaxSeconds !== undefined && seconds > o.signalMaxSeconds) {
    const over = Math.ceil((30_000 * seconds) / o.signalMaxSeconds)
    return text(422, logs ? `query exceeded limit max_log_rows: at least ${over} rows in range, the limit is 30000. Select fewer streams or a shorter range` : `query exceeded limit max_spans: at least ${over} spans in range, the limit is 30000. Ask for a shorter range`)
  }
  const inWindow = (ms: number): boolean => BigInt(nano(ms)) >= start && BigInt(nano(ms)) < end

  if (one) {
    const id = one[1]!.padStart(32, '0')
    const spans = data.spans.filter((s) => s.traceId === id)
    const hint = params.get('start')
    if (hint === null && o.signalNoTraceIndex) return text(422, 'query exceeded limit max_files: 900 data files to read, the limit is 500. Send start and end')
    const near = hint === null ? spans : spans.filter((s) => Math.abs(s.start / 1000 - Number(hint)) <= 7200)
    if (!near.length) return text(404, 'trace not found')
    return json(path.startsWith('/api/v2/') ? { trace: otlpTrace(near) } : otlpTrace(near))
  }
  if (logs) {
    const lines = data.lines
    if (path === '/loki/api/v1/labels') return loki([...new Set(lines.filter((l) => inWindow(l.at)).flatMap((l) => Object.keys(l.stream)))].sort())
    const label = /^\/loki\/api\/v1\/label\/(.+)\/values$/.exec(path)
    if (label) return loki([...new Set(lines.filter((l) => inWindow(l.at)).map((l) => l.stream[decodeURIComponent(label[1]!)]).filter((v): v is string => !!v))].sort())
    if (path === '/loki/api/v1/series') {
      const sets = new Map<string, Record<string, string>>()
      for (const m of params.getAll('match[]')) for (const r of select(m, lines.filter((l) => inWindow(l.at))) as Row[]) if (typeof r === 'object') sets.set(JSON.stringify(r.stream), r.stream)
      return loki([...sets.values()])
    }
    if (path === '/loki/api/v1/query') {
      if (/^\s*\{/.test(q)) return text(400, 'log queries are not supported as an instant query type, please change your query to a range query type')
      const at = nsParam(params.get('time'), BigInt(nowSec) * 1_000_000_000n)
      const r = counts(q, lines, [at])
      return typeof r[0] === 'string' ? text(400, r[0]) : loki({ resultType: 'vector', result: (r as { metric: Record<string, string>; values: [number, string][] }[]).map((x) => ({ metric: x.metric, value: x.values[0]! })), stats: STATS(0) })
    }
    if (path === '/loki/api/v1/query_range') {
      if (/^\s*sum by/.test(q)) {
        const step = BigInt(Math.round(Number(/^([\d.]+)(ms|s)?$/.exec(params.get('step') ?? '60')?.[1] ?? 60) * (/ms$/.test(params.get('step') ?? '') ? 1 : 1000))) * 1_000_000n
        const times: bigint[] = []
        for (let t = start; t <= end; t += step) times.push(t)
        const r = counts(q, lines, times)
        return typeof r[0] === 'string' ? text(400, r[0]) : loki({ resultType: 'matrix', result: r, stats: STATS(0) })
      }
      const r = select(q, lines.filter((l) => inWindow(l.at)))
      if (typeof r[0] === 'string') return text(400, r[0])
      if (o.signalMaxLines !== undefined && Number(params.get('limit') ?? 100) > o.signalMaxLines) return new Response('{}', { headers: { ...HEADERS, 'Content-Length': String(20 << 20) } })
      const rows = (r as Row[]).sort((a, b) => (params.get('direction') === 'forward' ? a.at - b.at : b.at - a.at))
      return loki({ resultType: 'streams', result: rows.slice(0, Number(params.get('limit') ?? 100)).map((x) => ({ stream: x.labels, values: [[nano(x.at), x.line]] })), stats: STATS(rows.length) })
    }
    return text(404, 'not found')
  }
  const traces = tracesOf(data.spans.filter((s) => inWindow(s.start)))
  const wanted = (s: FakeSpan): boolean => !/status\s*=\s*error/.test(q) || s.error !== undefined
  if (q && !/^\s*\{/.test(q)) return text(400, 'invalid TraceQL query: parse error at line 1, col 1: syntax error: unexpected IDENTIFIER')
  // A line filter is LogQL's.
  const filter = /\}\s*(?:\|=|\|~|\|>|!=|!~|!>)/.exec(q)
  if (filter) return text(400, `invalid TraceQL query: parse error at line 1, col ${filter.index + 2}: syntax error: unexpected |`)
  if (path === '/api/search') {
    if (/\|\s*(?:rate|\w+_over_time)\s*\(/.test(q)) return text(400, 'invalid TraceQL query: metrics queries are not supported on search')
    const hits = traces.map((l) => ({ l, m: l.filter(wanted) })).filter((x) => x.m.length > 0).sort((a, b) => b.l[0]!.start - a.l[0]!.start)
    return json({ traces: hits.slice(0, Number(params.get('limit') ?? 20)).map((x) => summaryOf(x.l, x.m, Number(params.get('spss') ?? 3))), metrics: { inspectedTraces: traces.length } } satisfies TempoSearchResponse)
  }
  if (path === '/api/v2/search/tags') {
    const spans = data.spans.filter((s) => inWindow(s.start))
    const names = (f: (s: FakeSpan) => Record<string, unknown> | undefined, extra: string[] = []): string[] => (spans.length ? [...new Set([...extra, ...spans.flatMap((s) => Object.keys(f(s) ?? {}))])].sort() : [])
    return json({ scopes: [{ name: 'intrinsic', tags: ['duration', 'name', 'status'] }, { name: 'resource', tags: names((s) => s.resource, ['service.name']) }, { name: 'span', tags: names((s) => s.attrs, data.tags?.span) }], metrics: {} } satisfies TempoTagScopes)
  }
  const values = /^\/api\/v2\/search\/tag\/(.+)\/values$/.exec(path)
  if (values) {
    const tag = decodeURIComponent(values[1]!)
    const spans = data.spans.filter((s) => inWindow(s.start))
    const attrOf = (s: FakeSpan): string | string[] | undefined => s.attrs?.[tag.replace(/^(?:span)?\./, '')]
    const of = (s: FakeSpan): string | undefined => (tag === 'resource.service.name' ? s.service : tag === 'name' ? s.name : attrOf(s) === undefined ? undefined : flat(attrOf(s)))
    return json({ tagValues: [...new Set(spans.map(of).filter((v): v is string => v !== undefined))].map((value) => ({ type: 'string', value })), metrics: {} })
  }
  if (path === '/api/metrics/query_range' || path === '/api/metrics/query') {
    const by = /by\s*\(([^)]*)\)/.exec(q)?.[1]?.split(',').map((x) => x.trim()) ?? []
    const spans = data.spans.filter((s) => inWindow(s.start) && wanted(s))
    const labelOf = (s: FakeSpan, k: string): string => (k === 'resource.service.name' ? s.service : k === 'name' ? s.name : k === 'status' ? (s.error !== undefined ? 'error' : 'unset') : flat(s.attrs?.[k.replace(/^(?:span)?\./, '')]))
    const groups = new Map<string, { labels: OtlpKeyValue[]; spans: FakeSpan[] }>()
    for (const s of spans) {
      const labels = kv(Object.fromEntries(by.map((k) => [k, labelOf(s, k)])))
      const key = JSON.stringify(labels)
      const g = groups.get(key)
      if (g) g.spans.push(s)
      else groups.set(key, { labels, spans: [s] })
    }
    if (o.signalMaxSeries !== undefined && groups.size > o.signalMaxSeries) return text(422, `evaluation error: the query produces more than ${o.signalMaxSeries} series`)
    const f = /(avg|max)_over_time\(duration\)/.exec(q)?.[1]
    const value = (l: FakeSpan[]): number => (f === 'max' ? Math.max(...l.map((s) => s.ms)) / 1000 : f === 'avg' ? l.reduce((a, s) => a + s.ms, 0) / l.length / 1000 : l.length)
    return json({ series: [...groups.values()].map((g) => ({ labels: g.labels, value: value(g.spans) })), metrics: { inspectedSpans: String(spans.length) } } satisfies TempoInstantMetricsResponse)
  }
  return text(404, 'not found')
}

function plan(params: URLSearchParams, data: FakeSignals, o: SignalOptions): Response {
  const lang = params.get('lang') as SignalPlan['lang']
  const q = params.get('query') ?? ''
  const fail = (status: number, errorType: string, error: string): Response => Response.json({ status: 'error', errorType, error }, { status })
  if (o.signalsOff) return fail(422, 'unsupported', `this deployment does not answer queries of ${lang === 'traceql' ? 'traces' : 'logs'}`)
  if (lang === 'traceql' ? !/^\s*\{/.test(q) : typeof (/^\s*sum by/.test(q) ? counts(q, [], [0n]) : select(q, []))[0] === 'string') return fail(400, 'bad_data', 'parse error at line 1, col 1: syntax error: unexpected IDENTIFIER')
  const files = o.signalFiles ?? 4
  const rows = files === 0 ? 0 : lang === 'traceql' ? data.spans.length : data.lines.length
  return json({
    status: 'success',
    data: {
      lang,
      returns: lang === 'logql' ? (/^\s*sum by/.test(q) ? 'numbers' : 'lines') : /\|\s*(?:rate|\w+_over_time)\s*\(/.test(q) ? 'numbers' : 'traces',
      ledgerVersion: 1, filesListed: files, filesSkipped: files ? 1 : 0, filesToRead: files ? files - 1 : 0, bytesToRead: files ? 120_000 : 0, rowsAtLeast: rows, rowsAtMost: lang === 'logql' ? rows : null, rowsLimit: o.signalRowsLimit ?? 30_000, partial: lang === 'traceql',
      refusal: o.signalPlanRefusal ? { errorType: 'execution', error: o.signalPlanRefusal } : null,
    } satisfies SignalPlan,
  })
}
