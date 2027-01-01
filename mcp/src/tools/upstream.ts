import { NOT_APPROVED, type QueryOptions, type Result } from '../clients'
import { PromQLSyntaxError, parsePromQL } from '../promql'
import { type Session, addCost, allowSignalTime } from '../session'
import { LANG_NAME, type Lang, type SignalLang, callsText, limitName, otherLanguage, rangeArgs, shorterRange } from '../signals'
import { ToolError } from '../tool'
import { clean, MAX } from '../untrusted'
import { type TimeRange, errorKind } from './common'

/**
 * How the tools ask the query service about traces and logs (D110): each call within what is left of
 * the tool call's time, what it read added to `usage`, and a refusal turned into something the agent
 * can do next.
 */

/** Left for this server to make its answer after the query service gave up. */
const REPLY_MS = 300

/**
 * One request to the query service for traces or logs. `query` counts it as a query in `usage`;
 * looking up names is not one.
 */
export async function ask<T>(s: Session, call: (o: QueryOptions) => Promise<Result<T>>, how: { query?: boolean } = {}): Promise<Result<T>> {
  allowSignalTime(s)
  const left = s.deadline - performance.now()
  if (left < REPLY_MS) return { ok: false, status: 503, errorType: 'timeout', error: 'Not asked: this call had no time left.' }
  s.usage.upstreamCalls++
  if (how.query) s.usage.queries++
  const r = await call({ timeout: (left - REPLY_MS / 2) / 1000, signal: AbortSignal.timeout(Math.round(left)) })
  if (r.ok) addCost(s.usage, r.headers)
  return r
}

/** Whether the query service refused for the size of what it would read or hold: a shorter range may pass. */
export const isLimit = (r: Result<unknown>): r is Extract<Result<unknown>, { ok: false }> => !r.ok && r.errorType === 'execution' && limitName(r.error) !== null

/** Whether an engine refused for the number of series the query makes, in the words of either. */
export const tooManySeries = (r: { errorType: string; error: string }): boolean => r.errorType === 'execution' && /\bmore than \d+ series\b|\bmaximum of series\b/.test(r.error)

/**
 * `call` over `r`, or, when that is more than the limits allow, over a shorter range at the end of
 * `r`. For lists of names only: a query is refused, never answered for a range nobody asked for.
 */
export async function fitting<T>(s: Session, r: TimeRange, call: (w: TimeRange, o: QueryOptions) => Promise<Result<T>>, how: { query?: boolean; tries?: number } = {}): Promise<{ res: Result<T>; w: TimeRange }> {
  let w = r
  for (let left = how.tries ?? 3; ; left--) {
    const res = await ask(s, (o) => call(w, o), how)
    // So many series when names hold ids: a shorter range has fewer of them.
    const shorter = !res.ok && (isLimit(res) || tooManySeries(res)) && left > 1 ? shorterRange(res.error, w) : null
    if (!shorter) return { res, w }
    w = { ...w, ...shorter }
  }
}

// ---- refusals ----

export const EXAMPLES: Record<SignalLang, { search: string; numbers: string }> = {
  traceql: {
    search: '{ resource.service.name = "checkout" && status = error && duration > 500ms }',
    numbers: '{ resource.service.name = "checkout" } | rate() by (name)',
  },
  logql: {
    search: '{service_name="checkout"} |= "timeout" | json | status >= 500',
    numbers: 'sum by (service_name) (count_over_time({service_name=~".+"} |= "error" [5m]))',
  },
}

const FORM: Record<SignalLang, string> = {
  traceql: `A search is conditions in braces: ${EXAMPLES.traceql.search}. Attributes need their scope (resource., span., or a leading dot), text is in double quotes, conditions join with && or ||. Numbers: ${EXAMPLES.traceql.numbers}. More: the resource viz://docs/traceql.`,
  logql: `A query starts with labels in braces and goes on with filters: ${EXAMPLES.logql.search}. Numbers: ${EXAMPLES.logql.numbers}. More: the resource viz://docs/logql.`,
}

/** The place a parse error names, or null: TraceQL's and LogQL's end in `at line 1, col 3`, PromQL's begin with `1:3`. */
export function placeOf(error: string): { line: number; column: number } | null {
  const m = /\bat line (\d{1,6}), col (\d{1,6})\b/.exec(error) ?? /^(?:invalid parameter "query": )?(\d{1,6}):(\d{1,6}): parse error/.exec(error)
  return m ? { line: Number(m[1]), column: Number(m[2]) } : null
}

/** The line of the expression a parse error is on with a caret under the place (`length` characters of it), cleaned. */
export function caretAt(expr: string, at: { line: number; column: number }, length = 1): string {
  const line = expr.split('\n')[at.line - 1] ?? ''
  const from = Math.max(0, at.column - 1 - 60)
  return `${clean(line.slice(from, from + 120), { kind: 'expr', max: 160 })}\n${' '.repeat(Math.max(0, at.column - 1 - from))}${'^'.repeat(Math.max(1, Math.min(length, 40)))}\n`
}

/** Where this server's own PromQL parser stops in an expression the query service refused; null when it takes it. */
export function promqlPlace(expr: string): PromQLSyntaxError | null {
  try {
    parsePromQL(expr)
    return null
  } catch (e) {
    if (e instanceof PromQLSyntaxError) return e
    throw e
  }
}

/** "Did you mean another language" for an expression one of them did not parse. */
export function languageHint(expr: string, lang: Lang): string {
  const other = otherLanguage(expr)
  return other && other !== lang ? `This looks like ${LANG_NAME[other]}: call again with "lang": "${other}". ` : ''
}

/**
 * Whether what the query service refused is the expression itself. Another parameter (`invalid
 * parameter "end"`), a limit or an outage says nothing about it.
 */
export const aboutExpression = (res: { errorType: string; error: string }): boolean =>
  res.errorType === 'unsupported' || (res.errorType === 'bad_data' && !/^(?:invalid parameter "(?!query")|exceeded maximum resolution)/.test(res.error))

/** What the query service did not answer of a PromQL query, as an error with the next step in it. */
export function promError(res: Extract<Result<unknown>, { ok: false }>, expr: string): ToolError {
  let detail = `error (${clean(res.errorType, { max: 40 })}): ${clean(res.error, { max: MAX.error })}\n`
  let other: SignalLang | null = null
  if (res.errorType === 'bad_data') {
    other = aboutExpression(res) ? otherLanguage(expr) : null
    const said = placeOf(res.error)
    const e = !said && aboutExpression(res) ? promqlPlace(expr) : null
    if (said) detail += caretAt(expr, said)
    else if (e) detail += `at ${e.position.line}:${e.position.column}:\n${caretAt(expr, e.position, e.length)}`
  }
  const fix =
    res.errorType === 'bad_data' && !aboutExpression(res) ? 'Check "from", "to" and "step".'
    : res.errorType === 'bad_data' ? (other ? `This looks like ${LANG_NAME[other]}: call again with "lang": "${other}".` : 'Fix the expression (validate_query shows positions and near names) and run it again.')
    : res.errorType === 'unsupported' ? 'Write it another way: the engine does not have this part of PromQL.'
    : res.errorType === 'timeout' ? 'Shorten the range, raise the step, or aggregate; nothing partial is returned for a timed-out query.'
    : res.status === 401 || res.status === 403 ? 'Use a key with the read scope.'
    : 'Retry; narrow the query if it keeps failing.'
  return new ToolError('query-failed', `The query service did not answer the query (${errorKind(res.errorType)}).`, fix, { status: res.status === 401 || res.status === 403 ? res.status : res.errorType === 'bad_data' ? 400 : res.status >= 500 ? 502 : 422, detail })
}

/** What the query service refused, as an error with the next step in it. The refusal's own text is shown as data. */
export function signalError(res: Extract<Result<unknown>, { ok: false }>, q: { lang: SignalLang; expr: string; r: TimeRange; whole?: TimeRange; what?: string }): ToolError {
  const name = LANG_NAME[q.lang]
  const what = q.what ?? 'the query'
  const detail = `error (${clean(res.errorType, { max: 40 })}): ${clean(res.error, { kind: 'expr', max: 700 })}\n`
  if (res.errorType === NOT_APPROVED) return new ToolError('approval-needed', 'This application may read metrics only: when a person approved it, "read" meant metrics.', 'Ask the person to connect the application to viz again and approve it: the page then names logs and traces. Until then, ask about metrics.', { status: 403 })
  if (res.status === 401 || res.status === 403) return new ToolError('query-failed', `The query service did not accept the credential (HTTP ${res.status}).`, 'Use a key with the read scope.', { status: res.status, detail })
  if (res.errorType === 'bad_data') {
    const at = placeOf(res.error)
    return new ToolError('query-failed', `The query service could not read ${what} as ${name}.`, `${languageHint(q.expr, q.lang)}${FORM[q.lang]}`, { status: 400, detail: detail + (at ? caretAt(q.expr, at) : '') })
  }
  if (res.errorType === 'no_api' || /^this deployment does not answer queries of/.test(res.error)) return new ToolError('not-available', `This deployment does not answer ${name} queries.`, 'Ask about metrics instead.', { status: 501, detail })
  if (res.errorType === 'unsupported') return new ToolError('query-failed', `The query uses a part of ${name} viz does not have.`, `Write it without that part. ${FORM[q.lang]}`, { status: 422, detail })
  const limit = limitName(res.error)
  if (limit) {
    const w = shorterRange(res.error, q.r)
    // Without an expression of the caller's there are no braces to fill.
    const other =
      !q.expr ? (w ? '' : 'The range cannot be made shorter: query one service by name.')
      : q.lang === 'traceql'
        ? 'Conditions do not make a trace query smaller: every span of the range is read.'
        : `${w ? 'Or select' : 'Select'} fewer streams: more labels in the braces make a log query smaller, line filters do not.`
    return new ToolError('query-failed', `${what[0]!.toUpperCase()}${what.slice(1)} would read more than one query may (${limit}); nothing was read in part.`, `${w ? `Ask for a shorter range; this one should fit: ${rangeArgs(w)}. ${callsText(q.whole ?? q.r, w)} ` : ''}${other}`.trimEnd(), {
      status: 422,
      detail,
      ...(w ? { meta: { suggestedRange: { from: w.start, to: w.end } } } : {}),
    })
  }
  if (tooManySeries(res) && !q.expr) return new ToolError('query-failed', 'There are more names here than one query may return, also in a short range: some hold an id or another value.', 'Ask for a much shorter range with "from" and "to", or query one service by name.', { status: 422, detail })
  if (tooManySeries(res)) return new ToolError('query-failed', 'The query gives more series than one query may.', `Group by fewer labels, or select less: a series counts before topk() or a comparison leaves it out.${q.lang === 'logql' ? ' After | json or | logfmt every field is a label: name the ones to group by.' : ''}`, { status: 422, detail })
  if (res.errorType === 'timeout') {
    const w = shorterRange('', q.r)
    return new ToolError('query-failed', `${what[0]!.toUpperCase()}${what.slice(1)} did not finish in time; nothing was answered in part.`, `${w ? `Ask for a shorter range, for example ${rangeArgs(w)}, or ask` : 'Ask'} again: a second run can be faster.`, { status: 502, detail })
  }
  if (res.errorType === 'execution') return new ToolError('query-failed', `${name} could not be evaluated over these ${q.lang === 'logql' ? 'lines' : 'spans'}.`, q.lang === 'logql' ? 'Lines the query could not parse carry __error__: add | __error__="" before the aggregation to leave them out.' : 'Change the expression as the detail says.', { status: 422, detail })
  if (res.errorType === 'too_large') return new ToolError('query-failed', 'The answer is larger than this server reads.', q.expr ? `Ask for less: a lower "limit"${q.lang === 'logql' ? ' such as 40' : ''}, a shorter range, or an aggregation.` : 'Ask for a shorter range with "from" and "to".', { status: 422, detail })
  return new ToolError('query-failed', `The query service did not answer (${errorKind(res.errorType)}).`, 'Retry in a moment; narrow the query if it keeps failing.', { status: res.status >= 500 ? 502 : 422, detail })
}

/** The refusal's own words, short, for a line inside a data block. */
export const refusalText = (res: Extract<Result<unknown>, { ok: false }>): string => clean(res.error, { kind: 'expr', max: MAX.error })
