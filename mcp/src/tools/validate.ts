import type { QueryPlanView } from '../clients'
import { CURSOR_ARG, MAX_TOKENS_ARG, TIME_ARG, formatDuration } from '../args'
import { budgetOf, type Item } from '../page'
import { COUNTER_FUNCTIONS, FUNCTIONS, type Node, PromQLSyntaxError, RENAMED, dropsBuckets, parsePromQL, selectorText, selectorsOf, typeName, walk } from '../promql'
import { didYouMean } from '../suggest'
import { mapBounded, type Session } from '../session'
import { type ToolDef, ToolError, pagedResult } from '../tool'
import { cell, clean, MAX, quoted } from '../untrusted'
import { LANG_NAME, type SignalLang, bytesText, callsText, countText, otherLanguage, plural, rangeArgs, selectsNoMetric, shorterRange, costText } from '../signals'
import { type CursorState } from '../page'
import type { ToolResult } from '../tool'
import { type TimeRange, cursorOf, errorKind, looksLikeCounter, pinRange, rangeOf, rangeText, spanText } from './common'
import { checkNames, namesSay, namesData, namesText } from './names'
import { aboutExpression, ask, caretAt, languageHint, placeOf, promError, refusalText, signalError } from './upstream'

export const EXPR_ARG = { type: 'string', minLength: 1, maxLength: 10000, description: 'The query expression.' } as const
export const LANG_ARG = { type: 'string', enum: ['promql', 'traceql', 'logql'], default: 'promql', description: 'The language of expr: promql for metrics (default), traceql for traces, logql for logs.' } as const

/** Assumed sample spacing for the scan estimate when nothing better is known. */
export const ASSUMED_SCRAPE_SECONDS = 15
const LOOKBACK_SECONDS = 300

interface Finding {
  severity: 'error' | 'warning' | 'info'
  code: string
  /** Untrusted (may quote the expression or a name); shown as data. */
  message: string
  suggestion?: string[]
  position?: { offset: number; line: number; column: number }
  /** Already cleaned: the line and a caret under the error. */
  caret?: string
}

export const validateQuery: ToolDef = {
  name: 'validate_query',
  title: 'Validate a query',
  description:
    'Check a query without running it: syntax with the position of each error and a caret, the names it uses checked against this tenant\'s own with did-you-mean suggestions, and what it would cost over the range (default the last hour), with the refusal it would get. PromQL: also value types, common mistakes (rate() on a gauge, histogram_quantile without le) and series counts per selector. TraceQL and LogQL (say which with lang): also what the query returns (traces, log lines or numbers), the services that have data, and the files, bytes and rows to read, with a shorter range when it is too much.',
  scopes: ['read'],
  defaultTokens: 800,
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
      from: TIME_ARG('Start of the range the estimate is for', 'now-1h'),
      to: TIME_ARG('End of that range', 'now'),
      step: { type: ['string', 'number'], maxLength: 32, description: 'Step for a range query, e.g. "1m"; default chosen from the range (about 120 points).' },
      max_tokens: MAX_TOKENS_ARG(800),
      cursor: CURSOR_ARG,
    },
  },
  async run(s, args) {
    const c = cursorOf(this.name, args)
    const expr = String(args.expr)
    const r = rangeOf(s, args, c)
    if (args.lang === 'traceql' || args.lang === 'logql') return validateSignal({ tool: this.name, s, args, c, lang: args.lang, expr, r, maxTokens: budgetOf(args.max_tokens, this.defaultTokens) })
    const findings: Finding[] = []
    // The verdict is the query service's: its plan (what the query would read, and the refusal a limit
    // would give, from one ledger read and the series files; the query is not run) parses the expression with the parser
    // that would run it. Without that answer there is no verdict to give.
    s.usage.upstreamCalls++
    const planned = await s.query.plan(expr, r.start, r.end, r.step, { timeout: Math.max(0.05, Math.min(s.limits.queryTimeoutMs, s.deadline - performance.now()) / 1000) })
    if (!planned.ok && !aboutExpression(planned)) throw promError(planned, expr)
    const plan: QueryPlanView | null = planned.ok ? planned.data : null
    // This server's own parser finds the types and selectors the checks below are about, and the place of
    // an error when the query service names none.
    let ast: Node | null = null
    let type: string | null = null
    let stopped: PromQLSyntaxError | null = null
    try {
      const p = parsePromQL(expr)
      ast = p.ast
      type = p.type
    } catch (e) {
      if (!(e instanceof PromQLSyntaxError)) throw e
      stopped = e
    }
    if (!planned.ok) {
      ast = null
      type = null
      const named = placeOf(planned.error)
      const at = named ?? stopped?.position ?? null
      const said = planned.error.replace(/^invalid parameter "query": /, '').replace(named ? /^\d+:\d+: / : '', '')
      const unknown = stopped?.unknown?.name
      const near = unknown === undefined ? [] : Object.hasOwn(RENAMED, unknown) ? [RENAMED[unknown]!] : didYouMean(unknown, Object.keys(FUNCTIONS), 3)
      findings.push({
        severity: 'error',
        code: planned.errorType === 'unsupported' ? 'unsupported' : 'syntax',
        message: `${at ? `${at.line}:${at.column}: ` : ''}${said}${named || !stopped || sameWords(said, stopped.message) ? '' : ` (here: ${stopped.message})`}`,
        ...(at ? { caret: caretAt(expr, at, stopped && samePlace(at, stopped.position) ? stopped.length : 1), position: { offset: offsetOf(expr, at), line: at.line, column: at.column } } : {}),
        ...(near.length ? { suggestion: near } : {}),
      })
      const other = otherLanguage(expr)
      if (other) findings.push({ severity: 'info', code: 'other-language', message: `This looks like ${LANG_NAME[other]}: call again with "lang": "${other}".` })
    } else {
      if (plan!.refusal) findings.push({ severity: 'warning', code: 'would-be-refused', message: `The query service would refuse this query over ${rangeText(r)}: ${plan!.refusal.error}` })
      for (const w of plan!.warnings ?? []) findings.push({ severity: 'warning', code: 'may-pass-limit', message: `Over ${rangeText(r)}: ${w}` })
      if (stopped) findings.push({ severity: 'info', code: 'not-checked', message: 'The query service takes this expression. The names, types and series in it were not checked: this tool does not know all of its syntax.' })
    }

    const estimate: { selector: string; series: number | null; note?: string }[] = []
    if (ast) {
      if (type === 'matrix') findings.push({ severity: 'warning', code: 'range-vector', message: 'The result is a range vector: it can be queried only as an instant query, not over a range.' })
      if (type === 'string') findings.push({ severity: 'warning', code: 'string-result', message: 'The result is a string literal.' })
      if (selectsNoMetric(expr)) findings.push({ severity: 'info', code: 'other-language', message: 'The selector names no metric. For log lines, call again with "lang": "logql".' })
      const names = new Set(await s.metricNames())
      const sels = selectorsOf(ast)
      const metas = await (async () => {
        s.usage.upstreamCalls++
        const m = await s.query.metadata()
        return m.ok ? m.data : {}
      })()
      // Names and labels, against this tenant's own.
      const labelsOf = new Map<string, Set<string>>()
      const known = [...new Set(sels.map((x) => x.node.name).filter((n): n is string => n !== undefined && names.has(n)))]
      const lookups = await mapBounded(known, s.limits.maxParallel, s.deadline, async (n) => {
        s.usage.upstreamCalls++
        const res = await s.query.labelNames([`{__name__=${JSON.stringify(n)}}`], { start: r.start - LOOKBACK_SECONDS, end: r.end })
        return res.ok ? res.data : null
      })
      known.forEach((n, i) => {
        const l = lookups[i]!
        if (l.ok && l.value) labelsOf.set(n, new Set(l.value))
      })
      for (const { node, fn } of sels) {
        const n = node.name
        if (n !== undefined && !names.has(n)) {
          const near = didYouMean(n, names, 3)
          findings.push({ severity: 'warning', code: 'unknown-metric', message: `No metric named ${quoted(n, MAX.name)} has data in this tenant; the query will return nothing.`, ...(near.length ? { suggestion: near } : {}) })
        }
        const labels = n !== undefined ? labelsOf.get(n) : undefined
        if (labels) {
          for (const m of node.matchers) {
            if (!labels.has(m.name) && !(m.op === '=' && m.value === '') && !(m.op === '!=' || m.op === '!~')) {
              const near = didYouMean(m.name, labels, 3)
              findings.push({ severity: 'warning', code: 'unknown-label', message: `Metric ${quoted(n, MAX.name)} has no label ${quoted(m.name, MAX.name)}; this matcher matches nothing.`, ...(near.length ? { suggestion: near } : {}) })
            }
          }
        }
        if (fn && COUNTER_FUNCTIONS.has(fn) && n !== undefined) {
          const t = metas[n]?.[0]?.type
          if ((t && t !== 'counter' && t !== 'histogram' && t !== 'summary') || (!t && !looksLikeCounter(n))) {
            findings.push({ severity: 'warning', code: 'rate-on-gauge', message: `${fn}() expects a counter, and ${quoted(n, MAX.name)} looks like a gauge (${t ? `metadata says ${t}` : 'its name has no _total, _count, _sum or _bucket'}). For a gauge use deriv(), delta() or avg_over_time().` })
          }
        }
      }
      walk(ast, (node) => {
        if (node.type !== 'call' || node.fn !== 'histogram_quantile') return
        const [q, buckets] = node.args
        if (q?.type === 'number' && !(q.value >= 0 && q.value <= 1)) findings.push({ severity: 'warning', code: 'quantile-range', message: 'histogram_quantile() takes a share from 0 to 1: 0.99 for the 99th percentile. Outside of that the result is infinite.' })
        if (buckets && dropsBuckets(buckets)) findings.push({ severity: 'warning', code: 'histogram-without-le', message: 'histogram_quantile() needs the label le, and an aggregation inside drops it: the result is empty. Aggregate with sum by (le) (...), and add the other labels to keep.' })
      })
      // Cost: series per selector over the range, from the series API (the query is not run).
      const toCount = sels.slice(0, 20)
      const counts = await mapBounded(toCount, s.limits.maxParallel, s.deadline, async ({ node }) => {
        s.usage.upstreamCalls++
        const window = (node.range ?? LOOKBACK_SECONDS) + Math.max(0, node.offset ?? 0)
        return s.query.series([selectorText(node)], { start: r.start - window, end: r.end })
      })
      toCount.forEach(({ node }, i) => {
        const x = counts[i]!
        const sel = clean(selectorText(node, quoted), { kind: 'expr', max: MAX.text })
        if (!x.ok) estimate.push({ selector: sel, series: null, note: 'not counted: the call reached its deadline' })
        else if (!x.value.ok) estimate.push({ selector: sel, series: null, note: `not counted: ${clean(x.value.error, { max: MAX.error })}` })
        else estimate.push({ selector: sel, series: x.value.data.length })
      })
      if (sels.length > toCount.length) estimate.push({ selector: `(${sels.length - toCount.length} more selectors not counted)`, series: null })
    }

    const steps = Math.floor((r.end - r.start) / r.step) + 1
    const series = estimate.reduce((a, e) => a + (e.series ?? 0), 0)
    const sels = ast ? selectorsOf(ast) : []
    const samples = sels.slice(0, 20).reduce((a, { node }, i) => {
      const n = estimate[i]?.series ?? 0
      const window = node.range ?? LOOKBACK_SECONDS
      return a + n * Math.ceil((r.end - r.start + window) / ASSUMED_SCRAPE_SECONDS)
    }, 0)
    const valid = planned.ok
    const items: Item[] = [
      ...findings.map((f, i) => ({
        key: `f${i}`,
        text: `${f.severity} ${f.code}: ${clean(f.message, { kind: 'expr', max: MAX.long })}${f.suggestion ? ` Did you mean: ${f.suggestion.map((x) => cell(x, MAX.name)).join(', ')}?` : ''}\n${f.caret ?? ''}`,
        data: { severity: f.severity, code: f.code, message: clean(f.message, { kind: 'expr', max: MAX.long }), ...(f.suggestion ? { suggestions: f.suggestion.map((x) => clean(x, { max: MAX.name })) } : {}), ...(f.position ? { position: f.position } : {}), ...(f.caret ? { caret: f.caret } : {}) },
      })),
      ...estimate.map((e, i) => ({
        key: `e${i}`,
        text: `selector ${e.selector}: ${e.series === null ? (e.note ?? 'not counted') : `${e.series} series`}\n`,
        data: e,
      })),
    ]
    const largest = Math.max(0, ...estimate.map((e) => e.series ?? 0))
    const cls = !ast ? 'unknown' : series === 0 ? 'empty' : series <= 1000 && samples <= 5e6 ? 'small' : series <= 20_000 && samples <= 1e8 ? 'medium' : 'large'
    const header =
      `validate_query: ${valid ? 'valid' : 'invalid'} PromQL${type ? `, result type ${typeName(type as 'vector')}` : ''}; ${findings.filter((f) => f.severity === 'error').length} error(s), ${findings.filter((f) => f.severity === 'warning').length} warning(s).\n` +
      (ast
        ? `Estimate (series API only; the query was not run) over ${rangeText(r)}: ${series} series touched (largest selector ${largest}), ${steps} step(s), up to ${series * steps} output points before aggregation, about ${samples} samples to read assuming ${ASSUMED_SCRAPE_SECONDS}s spacing; cost class ${cls}.\n`
        : '') +
      (plan
        ? `Plan (the query service's own, from one ledger read and the series files; rows still in the shards are not counted): ${plan.execution === 'none' ? 'reads nothing' : `${plan.execution} execution${plan.execution === 'split' ? ` over ${plan.leaves} leaves` : ''}`}; ${plan.filesToRead} file(s) to read of ${plan.filesListed} listed (${plan.filesSkipped} skipped), ${plan.bytesToRead} bytes, up to ${plan.scanSamples} samples to decode, about ${plan.seriesEstimate} series; ${plan.refusal ? `refused: ${errorKind(plan.refusal.errorType)}` : 'within the limits'}.\n`
        : '') +
      (ast && largest > 5000 ? `High cardinality: aggregate (sum by (...)) or add topk(); step ${formatDuration(r.step)}.\n` : '')
    return pagedResult({
      tool: this.name,
      s,
      args,
      maxTokens: budgetOf(args.max_tokens, this.defaultTokens),
      header,
      items,
      offset: c?.o ?? 0,
      pinned: pinRange(r),
      meta: {
        valid,
        resultType: type,
        estimate: {
          series, steps, outputPoints: series * steps, samples, assumedScrapeSeconds: ASSUMED_SCRAPE_SECONDS, class: cls, ran: false,
          plan: plan ? { execution: plan.execution, leaves: plan.leaves, filesListed: plan.filesListed, filesSkipped: plan.filesSkipped, filesToRead: plan.filesToRead, bytesToRead: plan.bytesToRead, scanSamples: plan.scanSamples, seriesEstimate: plan.seriesEstimate, refused: plan.refusal ? errorKind(plan.refusal.errorType) : null } : null,
        },
        range: { start: r.start, end: r.end, step: r.step },
      },
    })
  },
}

const samePlace = (a: { line: number; column: number }, b: { line: number; column: number }): boolean => a.line === b.line && a.column === b.column

/** Where a line and a column (in characters, both from 1) are in the text, in UTF-16 code units. */
function offsetOf(text: string, at: { line: number; column: number }): number {
  const lines = text.split('\n')
  return lines.slice(0, at.line - 1).reduce((n, l) => n + l.length + 1, 0) + [...(lines[at.line - 1] ?? '')].slice(0, at.column - 1).join('').length
}

/** Whether two error messages say the same: letters and digits only, the engine's words for "parse error" left out. */
function sameWords(a: string, b: string): boolean {
  const words = (x: string) => x.toLowerCase().replace(/^parse error: /, '').replace(/[^a-z0-9]+/g, ' ').trim()
  return words(a) === words(b)
}

// ---- TraceQL and LogQL ----

interface SignalCheck {
  tool: string
  s: Session
  args: Record<string, unknown>
  c: CursorState | null
  lang: SignalLang
  expr: string
  r: TimeRange
  maxTokens: number
}

/**
 * The query service's own plan (its parser, its file plan, its limits; D110) and the names of the
 * query against those of the range. Nothing is run, and no expression is parsed here: a second
 * parser would disagree with the first one some day.
 */
const noPlan = (name: string): ToolError => new ToolError('not-available', `This deployment does not plan ${name} queries.`, 'Run it with query: a query over the limits is refused, never answered in part.', { status: 501 })

async function validateSignal(q: SignalCheck): Promise<ToolResult> {
  const { s, r, expr, lang } = q
  const name = LANG_NAME[lang]
  const res = await ask(s, (o) => s.query.signalPlan(lang, expr, r, r.step, o))
  const meta = { lang, range: { start: r.start, end: r.end, step: r.step } }
  const answer = (header: string, prelude: string, more: Record<string, unknown>, data: Record<string, unknown> = {}, items: Item[] = []): ToolResult =>
    pagedResult({ tool: q.tool, s, args: q.args, maxTokens: q.maxTokens, header, items, offset: q.c?.o ?? 0, pinned: pinRange(r), prelude, footer: () => costText(s.usage), meta: { ...meta, ...more }, data })
  if (!res.ok) {
    // A query service from before D110 reads every plan as PromQL, and says so in PromQL's form of a place.
    if (res.errorType === 'bad_data' && /^(?:invalid parameter "query": )?\d+:\d+: parse error/.test(res.error)) throw noPlan(name)
    const syntax = res.errorType === 'bad_data' || (res.errorType === 'unsupported' && !/^this deployment/.test(res.error))
    if (!syntax) throw signalError(res, { lang, expr, r })
    const at = placeOf(res.error)
    const e = signalError(res, { lang, expr, r })
    return answer(
      `validate_query: invalid ${name}; 1 error(s). ${languageHint(expr, lang)}\n${e.fix}\n`,
      `error ${res.errorType === 'unsupported' ? 'unsupported' : 'syntax'}: ${refusalText(res)}\n${at ? caretAt(expr, at) : ''}`,
      { valid: false, resultType: null },
      { error: { code: res.errorType === 'unsupported' ? 'unsupported' : 'syntax', message: refusalText(res), ...(at ? { position: at } : {}) } },
    )
  }
  const plan = res.data
  if (plan.lang !== lang || plan.returns !== 'traces' && plan.returns !== 'lines' && plan.returns !== 'numbers') throw noPlan(name)
  const names = await checkNames(s, lang, expr, r)
  const returns = plan.returns === 'traces' ? 'traces (read one with get_trace)' : plan.returns === 'lines' ? 'log lines' : 'numbers'
  const rows = lang === 'logql' ? 'line' : 'span'
  const shorter = plan.refusal ? shorterRange(plan.refusal.error, r) : null
  const atMost = plan.rowsAtMost !== null && plan.rowsAtMost > plan.rowsAtLeast ? ` to ${countText(plan.rowsAtMost)}` : ''
  // "Within the limits" is a promise, and the plan can make it only for what it counted whole: the files.
  const fits =
    plan.refusal ? `It would be refused, before anything is read.${shorter ? ` A range that should fit: ${rangeArgs(shorter)}. ${callsText(r, shorter)}` : ''}`
    : plan.filesListed === 0 ? 'Nothing of this range is in files yet: how much it holds is known when it is read.'
    : plan.rowsAtMost === null ? `One query may hold ${countText(plan.rowsLimit)} ${rows}s; whether it holds more is known when the traces are read.`
    : plan.rowsAtMost > plan.rowsLimit ? `It may be refused: one query may hold ${countText(plan.rowsLimit)} ${rows}s.`
    : `As far as it is in files, it is within the limits on files, bytes and ${rows}s.`
  const header =
    `validate_query: valid ${name}; it returns ${returns}. ${namesSay(names, lang)}`.trimEnd() + '\n' +
    `Plan over ${spanText(r)} (from the file list; what is not in files yet is not counted): ${countText(plan.filesToRead)} of ${plural(plan.filesListed, 'file')} to read, ${bytesText(plan.bytesToRead)}, ${plan.partial ? 'at least ' : ''}${countText(plan.rowsAtLeast)}${atMost} ${rows}s to hold${plan.partial ? ', and the spans its traces have outside the range' : ''}. ${fits}\n`
  return answer(
    header,
    (plan.refusal ? `refusal: ${clean(plan.refusal.error, { max: MAX.long })}\n` : '') + namesText(names),
    {
      valid: true,
      resultType: plan.returns === 'lines' ? 'logs' : plan.returns,
      estimate: { ran: false, plan: { filesListed: plan.filesListed, filesSkipped: plan.filesSkipped, filesToRead: plan.filesToRead, bytesToRead: plan.bytesToRead, rowsAtLeast: plan.rowsAtLeast, rowsAtMost: plan.rowsAtMost, rowsLimit: plan.rowsLimit, partial: plan.partial, refused: plan.refusal ? plan.refusal.errorType : null } },
      ...(shorter ? { suggestedRange: { from: shorter.start, to: shorter.end } } : {}),
    },
    { ...(plan.refusal ? { refusal: clean(plan.refusal.error, { max: MAX.long }) } : {}), names: namesData(names) },
  )
}
