import { UNITS } from '../../../dashboard/src/index.ts'
import type { TempoInstantMetricsResponse, TempoMetricsResponse } from '../../../contracts/engine'
import { CURSOR_ARG, MAX_TOKENS_ARG, TABLE_BUCKETS, TIME_ARG, autoStep, tableStep } from '../args'
import type { PromData, Result } from '../clients'
import { type CursorState, budgetOf } from '../page'
import { type Node, parsePromQL, walk } from '../promql'
import { type Session, addCost } from '../session'
import { LANG_NAME, type Lang, type SignalLang, bare, costText, logWindows, looksLikeTraceMetrics, selectsNoMetric } from '../signals'
import { type ToolDef, type ToolResult, ToolError, pagedResult } from '../tool'
import { matrixOf } from '../traces'
import { clean, MAX } from '../untrusted'
import { type TimeRange, cursorOf, exploreLink, pinRange, rangeOf, spanText } from './common'
import { MAX_SEARCH_TRACES, SEARCH_SPANS, SEARCH_TRACES, foundTraces } from './found'
import { DIGEST_LINES, MAX_LINES, fewerText, linesDigest, linesList } from './lines'
import { checkNames, emptyReason, lookedAt, namesData, namesText, stepNs, windowNs } from './names'
import { SERIES_CHUNK, edgesText, numbersResult } from './numbers'
import { ask, promError, signalError } from './upstream'
import { EXPR_ARG, LANG_ARG } from './validate'

export { SERIES_CHUNK, TABLE_BUCKETS }
export const FORMATS = ['digest', 'table', 'series', 'lines'] as const

interface Query {
  tool: string
  s: Session
  args: Record<string, unknown>
  c: CursorState | null
  expr: string
  r: TimeRange
  instant: boolean
  format: (typeof FORMATS)[number]
  topK: number
  unit?: string
  limit?: number
  maxTokens: number
}

export const query: ToolDef = {
  name: 'query',
  title: 'Run a query',
  description:
    'Run PromQL over metrics, TraceQL over traces or LogQL over logs (say which with lang), over a range (default the last hour) or at one instant. The answer depends on what the query returns. ' +
    'Numbers (PromQL, TraceQL with a function such as rate(), LogQL with one such as count_over_time()): a digest, per series the last value, min, max, mean, trend, gaps, staleness and whether it is far from the other series, most important first; format "table" gives about 24 buckets per series, "series" every point. A value is read at each step: max_over_time() and min_over_time() see what lies between. ' +
    'Traces (a TraceQL search such as { status = error }): one row each, most recent first, with id, start, duration, root, and spans and errors by service; read one with get_trace. ' +
    'Log lines (a LogQL query such as {service_name="checkout"} |= "error"): how many by level over time, then the lines grouped into patterns with an example of each; format "lines" lists every line, newest first. ' +
    'Limits: 2,000 series digested (the largest; the rest are counted), 200 traces, patterns from the newest 1,000 lines; all are said in the answer. A trace or log query over the limits of the store is refused whole, with a shorter range that should fit. Metric answers link to the same query in the app.',
  scopes: ['read'],
  defaultTokens: 1500,
  readOnly: true,
  destructive: false,
  idempotent: true,
  openWorld: false,
  input: {
    type: 'object',
    additionalProperties: false,
    required: ['expr'],
    properties: {
      expr: EXPR_ARG,
      lang: LANG_ARG,
      from: TIME_ARG('Start', 'now-1h'),
      to: TIME_ARG('End (the evaluation time for an instant query)', 'now'),
      step: { type: ['string', 'number'], maxLength: 32, description: 'Resolution of numbers, e.g. "1m" or 60; default chosen from the range (about 120 points, for a table one a bucket).' },
      instant: { type: 'boolean', default: false, description: 'Numbers: evaluate once at "to" instead of over the range. TraceQL: one value over the whole range.' },
      format: { type: 'string', enum: [...FORMATS], default: 'digest', description: 'Numbers: digest (default, statistics per series), table (about 24 buckets per series, TSV) or series (every point, paged). Log lines: digest (counts and patterns) or lines (every line, paged). Traces have one format.' },
      top_k: { type: 'integer', minimum: 1, maximum: 50, default: 10, description: 'Series or log patterns shown in full in the digest; the rest are summarised in one line.' },
      limit: { type: 'integer', minimum: 1, maximum: MAX_LINES, description: `Traces: how many to return (default ${SEARCH_TRACES}, at most ${MAX_SEARCH_TRACES}). Log lines: how many of the newest to read for the patterns (default ${DIGEST_LINES.toLocaleString('en-US')}), or with format "lines" how many to list in all pages. Not for numbers.` },
      unit: { type: 'string', enum: [...UNITS], description: 'Unit of the values, for the digest and the Explore link.' },
      max_tokens: MAX_TOKENS_ARG(1500),
      cursor: CURSOR_ARG,
    },
  },
  async run(s, args) {
    const c = cursorOf(this.name, args)
    const q: Query = {
      tool: this.name,
      s,
      args,
      c,
      expr: String(args.expr),
      r: rangeOf(s, args, c, undefined, args.format === 'table' ? tableStep : autoStep),
      instant: args.instant === true,
      format: (args.format as Query['format'] | undefined) ?? 'digest',
      topK: (args.top_k as number | undefined) ?? 10,
      unit: args.unit as string | undefined,
      limit: args.limit as number | undefined,
      maxTokens: budgetOf(args.max_tokens, this.defaultTokens),
    }
    const lang = (args.lang as Lang | undefined) ?? 'promql'
    return lang === 'traceql' ? traceQuery(q) : lang === 'logql' ? logQuery(q) : promQuery(q)
  },
}

/** Said when an argument does not apply to what the query returned; it is then left out, not an error. */
const notFor = (q: Query, what: 'numbers' | 'traces' | 'log lines'): string => {
  const out: string[] = []
  if (what !== 'log lines' && q.format === 'lines') out.push('format "lines" is for log lines')
  if (what !== 'numbers' && (q.format === 'table' || q.format === 'series')) out.push(`format "${q.format}" is for numbers`)
  if (what !== 'numbers' && q.instant) out.push('"instant" is for numbers')
  return out.length ? `Note: ${out.join(', and ')}; this query returns ${what}.\n` : ''
}

/** What a PromQL expression says of its numbers: whether `increase()` makes them, and the windows they look back over, in seconds. */
function aboutPromQL(expr: string): { increase: boolean; windows: number[] } {
  let ast: Node
  try {
    ast = parsePromQL(expr).ast
  } catch {
    return { increase: false, windows: [] }
  }
  let increase = false
  const windows: number[] = []
  const inner = new Set<Node>()
  walk(ast, (n, parent) => {
    if (n.type === 'call' && n.fn === 'increase') increase = true
    if (n.type === 'subquery') inner.add(n.expr)
    else if (parent && inner.has(parent)) inner.add(n)
    // A subquery's own range is the window: what is inside of it is read at its steps.
    if ((n.type === 'selector' || n.type === 'subquery') && n.range !== undefined && !inner.has(n)) windows.push(n.range)
  })
  return { increase, windows }
}

const numbersFormat = (q: Query) => (q.format === 'lines' ? 'digest' : q.format)

// ---- PromQL ----

async function promQuery(q: Query): Promise<ToolResult> {
  const { s, expr, r, instant } = q
  const timeout = Math.max(0.05, Math.min(s.limits.queryTimeoutMs, s.deadline - performance.now()) / 1000)
  s.usage.queries++
  s.usage.upstreamCalls++
  // The query service gets the timeout; this call also stops waiting at its own deadline.
  const signal = AbortSignal.timeout(Math.max(1, Math.round(s.deadline - performance.now())))
  const res: Result<PromData> = instant ? await s.query.instant(expr, r.end, { timeout, signal }) : await s.query.range(expr, r.start, r.end, r.step, { timeout, signal })
  if (!res.ok) throw promError(res, expr)
  addCost(s.usage, res.headers)
  const note = notFor(q, 'numbers')
  const { increase, windows } = aboutPromQL(expr)
  return numbersResult(
    {
      ...q,
      format: numbersFormat(q),
      link: exploreLink(s.appUrl, expr, r, q.unit),
      warnings: res.warnings.map((w) => clean(w, { max: MAX.error })),
      ...(note ? { note } : {}),
      ...(increase ? { about: 'increase() is an estimate from samples and need not be a whole number.\n' } : {}),
      windows,
      // A log selector is valid PromQL that matches nothing.
      ...(selectsNoMetric(expr) ? { none: 'It names no metric: for log lines call again with "lang": "logql"; for metrics, validate_query checks the names against this tenant.' } : {}),
    },
    res.data,
  )
}

// ---- nothing matched ----

/** The answer to a TraceQL or LogQL query that matched nothing: why, as far as names tell, and which services have data. */
async function nothing(q: Query, lang: SignalLang, resultType: 'traces' | 'logs', note: string): Promise<ToolResult> {
  const { rows } = q.s.usage
  const names = await checkNames(q.s, lang, q.expr, q.r)
  return pagedResult({
    tool: q.tool,
    s: q.s,
    args: q.args,
    maxTokens: q.maxTokens,
    header: `${note}query: ${LANG_NAME[lang]} over ${spanText(q.r)}: no ${resultType === 'traces' ? 'trace' : 'line'} matched. ${emptyReason(names, lang, q.expr, rows, q.r)}\n`,
    items: [],
    offset: 0,
    pinned: pinRange(q.r),
    prelude: namesText(names),
    footer: () => costText(q.s.usage),
    meta: { resultType, format: 'digest', ...(resultType === 'traces' ? { found: 0 } : { matched: 0 }), complete: true, range: { start: q.r.start, end: q.r.end, step: q.r.step } },
    data: { names: namesData(names), warnings: [] },
  })
}

/** Numbers of a TraceQL or LogQL query, in the same formats as PromQL's. */
async function numbers(q: Query, lang: SignalLang, data: PromData, about: string, when?: string): Promise<ToolResult> {
  const empty = (data.resultType === 'matrix' || data.resultType === 'vector') && data.result.length === 0
  const { rows } = q.s.usage
  const names = empty ? await checkNames(q.s, lang, q.expr, q.r) : null
  return numbersResult(
    { ...q, format: numbersFormat(q), instant: q.instant, lang: LANG_NAME[lang], warnings: [], note: notFor(q, 'numbers'), about, windows: lang === 'logql' ? logWindows(q.expr).filter((x) => x !== null) : [], ...(when ? { when } : {}), footer: () => costText(q.s.usage), ...(names ? { none: emptyReason(names, lang, q.expr, rows, q.r, lang === 'logql' ? lookedAt(q.expr, q.r, q.instant) : ''), noneText: namesText(names) } : {}) },
    data,
  )
}

// ---- TraceQL ----

async function traceQuery(q: Query): Promise<ToolResult> {
  const { s, expr, r } = q
  const limit = q.limit ?? SEARCH_TRACES
  if (limit > MAX_SEARCH_TRACES) throw new ToolError('invalid-arguments', `"limit" is at most ${MAX_SEARCH_TRACES} for traces.`, 'Ask for fewer, narrow the range or the conditions, or count them with | count_over_time().')
  const search = () => ask(s, (o) => s.query.searchTraces(expr, r, limit, SEARCH_SPANS, o), { query: true })
  const metrics = () => ask(s, (o) => s.query.traceMetrics(expr, r, q.instant ? null : r.step, o), { query: true })
  // Tempo's API has an endpoint for each kind of query. The text decides which is asked first; the
  // query service's plan has the last word when that one does not take the query.
  let asNumbers = looksLikeTraceMetrics(expr)
  let res = asNumbers ? await metrics() : await search()
  if (!res.ok && (res.errorType === 'bad_data' || res.errorType === 'unsupported')) {
    const plan = await ask(s, (o) => s.query.signalPlan('traceql', expr, r, r.step, o))
    if (plan.ok && (plan.data.returns === 'numbers') !== asNumbers) {
      asNumbers = !asNumbers
      res = asNumbers ? await metrics() : await search()
    }
  }
  if (!res.ok) throw signalError(res, { lang: 'traceql', expr, r })
  if ('traces' in res.data) {
    if (res.data.traces.length === 0) return nothing(q, 'traceql', 'traces', notFor(q, 'traces'))
    return foundTraces({ ...q, limit, note: notFor(q, 'traces') }, res.data)
  }
  const m = matrixOf(res.data as TempoMetricsResponse | TempoInstantMetricsResponse, r.end)
  const unset = m.result.some((x) => x.metric.status === 'unset') ? 'unset: the span did not say that it failed.\n' : ''
  if (!q.instant) return numbers(q, 'traceql', m, `Each point is over the step that ends at it.\n${edgesText(r)}${unset}`)
  const v: PromData = { resultType: 'vector', result: m.result.filter((x) => x.values.length > 0).map((x) => ({ metric: x.metric, value: x.values[x.values.length - 1]! })) }
  return numbers(q, 'traceql', v, unset, `one value over ${spanText(r)}`)
}

// ---- LogQL ----

async function logQuery(q: Query): Promise<ToolResult> {
  const { s, expr, r } = q
  const spec = { ...q, note: notFor(q, 'log lines') }
  const about = 'A step without a matching line has no point: a gap is none, not missing data.\n'
  if (q.format === 'lines') {
    const lines = await linesList(spec)
    if (lines === null) return nothing(q, 'logql', 'logs', '')
    return 'structured' in lines ? lines : numbers(q, 'logql', lines, about)
  }
  let limit = q.limit ?? DIGEST_LINES
  const range = () => ask(s, (o) => s.query.logs(expr, windowNs(r), { limit, direction: 'backward', step: stepNs(r) }, o), { query: true })
  let res = q.instant ? await ask(s, (o) => s.query.logsAt(expr, windowNs(r).end, o), { query: true }) : await range()
  if (q.instant && !res.ok && res.errorType === 'bad_data') {
    // Loki's API evaluates only numbers at an instant; lines are read over the range instead.
    const plan = await ask(s, (o) => s.query.signalPlan('logql', expr, r, r.step, o))
    if (plan.ok && plan.data.returns === 'lines') res = await range()
  }
  if (!res.ok && res.errorType === 'too_large' && limit > 1 && /^\s*\{/.test(bare(expr))) {
    limit = Math.ceil(limit / 4)
    spec.note += fewerText(limit)
    res = await range()
  }
  if (!res.ok) throw signalError(res, { lang: 'logql', expr, r })
  const data = res.data
  if (data.resultType !== 'streams') return numbers(q, 'logql', data, q.instant ? '' : about)
  if (data.result.length === 0) return nothing(q, 'logql', 'logs', spec.note)
  return linesDigest(spec, data)
}
