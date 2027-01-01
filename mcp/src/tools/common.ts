import {
  type Dashboard,
  type PanelDigest,
  type PromData as DigestData,
  type ResolvedDashboard,
  digestPanel,
  resolve,
} from '../../../dashboard/src/index.ts'
import { ArgError, autoStep, formatDuration, isoOf, parseStep, parseTime } from '../args'
import type { ControlResponse, PromData, QueryOptions, Result } from '../clients'
import { matchedLines } from '../logs'
import type { CursorState } from '../page'
import { decodeCursor, CursorError } from '../page'
import { didYouMean } from '../suggest'
import { parsePromQL, selectorsOf } from '../promql'
import { type Session, addCost, allowSignalTime, mapBounded } from '../session'
import { type Lang, type SignalLang, countText, looksLikeTraceMetrics } from '../signals'
import { ToolError } from '../tool'
import { matrixOf } from '../traces'
import { clean, cleanLabels, MAX } from '../untrusted'

// ---- cursors and ranges ----

/** For a cursor that reads as one but holds what this server never puts in one. */
export const badCursor = (): ToolError => new ToolError('bad-cursor', 'The cursor is not one this server issued.', 'Call again without "cursor" to start from the first page.')

/** A whole number the cursor holds under `name`: undefined when it holds none, refused when it is something else. */
export function wholeOf(c: CursorState | null, name: string): number | undefined {
  const v = c?.p?.[name]
  if (v === undefined) return undefined
  if (!Number.isSafeInteger(v) || (v as number) < 0) throw badCursor()
  return v as number
}

export function cursorOf(tool: string, args: Record<string, unknown>): CursorState | null {
  if (args.cursor === undefined) return null
  try {
    return decodeCursor(String(args.cursor), tool, args)
  } catch (e) {
    if (e instanceof CursorError) throw new ToolError('bad-cursor', e.message, 'Call again without "cursor" to start from the first page.')
    throw e
  }
}

/** The kind of an error as the query service names it (`bad_data`, `timeout`), or `error` when it is not one word. */
export const errorKind = (type: string): string => (/^[a-z_]{1,20}$/.test(type) ? type : 'error')

export interface TimeRange {
  start: number
  end: number
  step: number
}

/**
 * The absolute range of a call: from the cursor when continuing (so later pages read the
 * same window), else from the arguments, else from the defaults. `dfltStep` chooses the step when no
 * argument names one.
 */
export function rangeOf(s: Session, args: Record<string, unknown>, c: CursorState | null, dflt: { from: string; to: string } = { from: 'now-1h', to: 'now' }, dfltStep: (start: number, end: number) => number = autoStep): TimeRange {
  const p = c?.p as { s?: unknown; e?: unknown; st?: unknown } | undefined
  if (p && typeof p.s === 'number' && typeof p.e === 'number' && typeof p.st === 'number') {
    const pinned = { start: p.s, end: p.e, step: p.st }
    // Unix seconds up to the year 9999, a range, and no more points than a call may ask for.
    if (pinned.start < 0 || pinned.end > 253_402_300_799 || pinned.end <= pinned.start || !(pinned.step > 0) || (pinned.end - pinned.start) / pinned.step > s.limits.maxPoints + 1) throw badCursor()
    return pinned
  }
  try {
    const start = parseTime(args.from ?? dflt.from, s.now, '/from')
    const end = parseTime(args.to ?? dflt.to, s.now, '/to')
    if (end <= start) throw new ArgError('/to', 'must be after "from"')
    let step = args.step !== undefined ? parseStep(args.step, '/step') : dfltStep(start, end)
    if ((end - start) / step + 1 > s.limits.maxPoints) {
      if (args.step !== undefined) throw new ArgError('/step', `gives more than ${s.limits.maxPoints} points over this range`, `Use a step of at least ${formatDuration(Math.ceil((end - start) / (s.limits.maxPoints - 1)))}.`)
      step = Math.ceil((end - start) / (s.limits.maxPoints - 1))
    }
    return { start, end, step }
  } catch (e) {
    if (e instanceof ArgError) throw new ToolError('invalid-arguments', `Argument ${e.path} ${e.message}.`, e.suggestion ?? 'Fix the argument and call again.')
    throw e
  }
}

export const pinRange = (r: TimeRange): Record<string, unknown> => ({ s: r.start, e: r.end, st: r.step })

export const spanText = (r: { start: number; end: number }): string => `${isoOf(r.start)} → ${isoOf(r.end)}`
export const rangeText = (r: TimeRange): string => `${spanText(r)}, step ${formatDuration(r.step)}`

/** The app's Explore view for one expression with the range pinned (app/README.md: q, from, to, step, unit as search params; times in ms). */
export function exploreLink(appUrl: string, expr: string, r: TimeRange, unit?: string): string {
  const p = new URLSearchParams({ q: expr, from: String(Math.round(r.start * 1000)), to: String(Math.round(r.end * 1000)), step: formatDuration(r.step) })
  if (unit && /^[a-z0-9/_-]{1,16}$/i.test(unit)) p.set('unit', unit)
  return `${appUrl.replace(/\/+$/, '')}/explore?${p}`
}

// ---- metric metadata, inferred where the query service has none ----

export type MetricType = 'counter' | 'gauge' | 'histogram' | 'summary' | 'unknown'

export function inferType(name: string, meta?: { type?: string }): { type: MetricType; source: 'metadata' | 'name' } {
  const t = meta?.type
  if (t === 'counter' || t === 'gauge' || t === 'histogram' || t === 'summary') return { type: t, source: 'metadata' }
  if (/_bucket$/.test(name)) return { type: 'histogram', source: 'name' }
  if (/_(total|count|sum)$/.test(name)) return { type: 'counter', source: 'name' }
  return { type: name.includes('_') ? 'gauge' : 'unknown', source: 'name' }
}

export function inferUnit(name: string, meta?: { unit?: string }): string {
  if (meta?.unit) return meta.unit
  const n = name.replace(/_(total|count|sum|bucket)$/, '')
  if (/_seconds$/.test(n)) return 's'
  if (/_milliseconds$|_ms$/.test(n)) return 'ms'
  if (/_bytes$/.test(n)) return 'bytes'
  if (/_ratio$/.test(n)) return 'ratio'
  if (/_percent$/.test(n)) return 'percent'
  if (/_celsius$/.test(n)) return 'celsius'
  if (/_cores$/.test(n)) return 'cores'
  return 'none'
}

export const looksLikeCounter = (name: string): boolean => /_(total|count|sum|bucket)$/.test(name)

// ---- the control plane's answers ----

/** A control-plane refusal as a ToolError. Its detail text can name tenant things, so it is shown as data. */
export function controlError(r: ControlResponse, what: string): ToolError {
  const b = (r.body ?? {}) as { code?: unknown; detail?: unknown; fix?: unknown; errors?: unknown }
  const code = typeof b.code === 'string' && /^[a-z0-9-]{1,40}$/.test(b.code) ? b.code : `control-${r.status}`
  const detail = [typeof b.detail === 'string' ? `detail: ${clean(b.detail, { max: MAX.error })}` : '', typeof b.fix === 'string' ? `fix: ${clean(b.fix, { max: MAX.error })}` : '']
    .filter(Boolean)
    .join('\n')
  const fixes: Record<number, string> = {
    401: 'Use a key that is enabled and not expired.',
    403: 'Use a key with the scope the control plane names in the detail, or propose the change instead.',
    404: 'Use an id from search_dashboards; ids of other tenants never resolve.',
    409: 'Read the dashboard again (get_dashboard) and rebuild the change against its current revision.',
    422: 'Fix what the detail lists and call again.',
  }
  return new ToolError(code, `The control plane refused to ${what} (HTTP ${r.status}).`, fixes[r.status] ?? 'Retry; if it keeps failing, report the time of the call.', {
    status: r.status >= 400 && r.status < 600 ? r.status : 502,
    ...(detail ? { detail } : {}),
  })
}

// ---- running a dashboard's panels ----

export interface PanelRun {
  id: string
  digest: PanelDigest
  /** Why the digest is incomplete, if it is. `list`: a query that returns traces or log lines, which have no digest. */
  problem?: { kind: 'error' | 'deadline' | 'limit' | 'list' | 'substitution'; text: string }
  /** The languages of its queries that the web app does not draw yet. */
  notDrawn?: SignalLang[]
  /** First promql expression, resolved, for the deep link. */
  expr?: string
  /** Metric names the panel's queries read that this tenant does not have. */
  unknownMetrics: { name: string; suggestions: string[] }[]
}

export function builtinsFor(r: TimeRange): Record<'__rate' | '__interval' | '__range', string> {
  return { __interval: formatDuration(r.step), __rate: formatDuration(Math.max(r.step + 15, 60)), __range: formatDuration(Math.max(1, Math.round(r.end - r.start))) }
}

export function resolveSpec(spec: Dashboard, variables: Record<string, string | string[]> | undefined, r: TimeRange): ResolvedDashboard {
  return resolve(spec, { variables: variables ?? {}, builtins: builtinsFor(r) })
}

/** A panel's query, answered: numbers to digest, or a word on what it lists instead. */
type PanelAnswer = Result<PromData> | { ok: true; lists: string }

/** Run a TraceQL or LogQL query of a panel. A panel shows numbers, so a search for traces is not run. */
async function runSignal(s: Session, lang: SignalLang, expr: string, instant: boolean, r: TimeRange, o: QueryOptions): Promise<PanelAnswer> {
  if (lang === 'traceql') {
    if (!looksLikeTraceMetrics(expr)) return { ok: true, lists: 'traces' }
    const res = await s.query.traceMetrics(expr, r, instant ? null : r.step, o)
    return res.ok ? { ...res, data: matrixOf(res.data, r.end) } : res
  }
  const w = { start: BigInt(Math.round(r.start * 1000)) * 1_000_000n, end: BigInt(Math.round(r.end * 1000)) * 1_000_000n }
  const res = await (instant ? s.query.logsAt(expr, w.end, o) : s.query.logs(expr, w, { limit: 1, step: BigInt(Math.max(1, Math.round(r.step * 1000))) * 1_000_000n }, o))
  if (!res.ok) return res
  if (res.data.resultType === 'streams') return { ok: true, lists: `log lines (${countText(matchedLines(res.data) ?? 0)} matched)` }
  return { ...res, data: res.data }
}

const asDigestData = (d: PromData): DigestData | null => {
  if (d.resultType === 'matrix' || d.resultType === 'vector') return d as DigestData
  if (d.resultType === 'scalar') return { resultType: 'vector', result: [{ metric: {}, value: d.result }] }
  return null
}

/**
 * Evaluate the panels `ids` of a resolved dashboard: every query once (identical queries are
 * shared), at most `maxParallel` in flight, nothing started after the deadline (later when a panel
 * reads traces or logs). Each panel gets a digest from `digestPanel` and, when something is missing, a
 * problem saying what and why. Never throws for a query failure.
 */
export async function runPanels(s: Session, resolved: ResolvedDashboard, ids: string[], r: TimeRange, opts: { topK: number; checkNames?: boolean }): Promise<PanelRun[]> {
  type Job = { lang: Lang; expr: string; instant: boolean }
  const jobs = new Map<string, Job>()
  const keyOf = (j: Job) => `${j.lang}:${j.instant ? 'i' : 'r'}:${j.expr}`
  for (const id of ids) {
    const p = resolved.panels[id]!
    if (p.kind === 'text') continue
    for (const q of p.queries) {
      const rq = resolved.queries[q]
      if (!rq || rq.error) continue
      const job = { lang: rq.lang, expr: rq.expr, instant: rq.instant === true }
      jobs.set(keyOf(job), job)
    }
  }
  const list = [...jobs.values()]
  if (list.some((j) => j.lang !== 'promql')) allowSignalTime(s)
  const settled = await mapBounded(list, s.limits.maxParallel, s.deadline, async (job, signal): Promise<PanelAnswer> => {
    s.usage.queries++
    s.usage.upstreamCalls++
    const most = job.lang === 'promql' ? s.limits.queryTimeoutMs : Infinity
    const timeout = Math.max(0.05, Math.min(most, s.deadline - performance.now()) / 1000)
    const res = await (job.lang !== 'promql' ? runSignal(s, job.lang, job.expr, job.instant, r, { timeout, signal }) : job.instant ? s.query.instant(job.expr, r.end, { timeout, signal }) : s.query.range(job.expr, r.start, r.end, r.step, { timeout, signal }))
    if (res.ok && 'headers' in res) addCost(s.usage, res.headers)
    return res
  })
  const results = new Map<string, (typeof settled)[number]>()
  list.forEach((j, i) => results.set(keyOf(j), settled[i]!))

  const names = opts.checkNames ? new Set(await s.metricNames()) : null
  const out: PanelRun[] = []
  for (const id of ids) {
    const p = resolved.panels[id]!
    const legends: Record<string, string> = {}
    const data: Record<string, DigestData> = {}
    let problem: PanelRun['problem']
    let expr: string | undefined
    const unknownMetrics: PanelRun['unknownMetrics'] = []
    const notDrawn = new Set<SignalLang>()
    if (p.kind !== 'text') {
      for (const q of p.queries) {
        const rq = resolved.queries[q]
        if (!rq) continue
        if (rq.legend) legends[q] = rq.legend
        if (rq.error) {
          problem ??= { kind: 'substitution', text: `query ${q}: ${rq.error}` }
          continue
        }
        if (rq.lang !== 'promql') notDrawn.add(rq.lang)
        else expr ??= rq.expr
        if (names && rq.lang === 'promql') {
          try {
            for (const sel of selectorsOf(parsePromQL(rq.expr).ast)) {
              const n = sel.node.name
              if (n !== undefined && !names.has(n) && !unknownMetrics.some((u) => u.name === n)) unknownMetrics.push({ name: n, suggestions: didYouMean(n, names) })
            }
          } catch {
            /* the query service reports syntax errors */
          }
        }
        const res = results.get(keyOf({ lang: rq.lang, expr: rq.expr, instant: rq.instant === true }))!
        if (!res.ok) {
          problem ??= res.reason === 'deadline' ? { kind: 'deadline', text: 'not evaluated: the call reached its deadline first' } : { kind: 'error', text: `query ${q} failed` }
          continue
        }
        if (!res.value.ok) {
          problem ??= res.value.errorType === 'timeout' && performance.now() >= s.deadline
            ? { kind: 'deadline', text: 'not evaluated: the call reached its deadline first' }
            : { kind: 'error', text: `query ${q} failed (${res.value.errorType}): ${res.value.error}` }
          continue
        }
        if ('lists' in res.value) {
          problem ??= { kind: 'list', text: `query ${q} lists ${res.value.lists}, which have no digest; run it with the query tool, "lang": "${rq.lang}"` }
          continue
        }
        const d = asDigestData(res.value.data)
        if (d) {
          data[q] = d
          s.usage.series += d.result.length
          if (d.resultType === 'matrix') for (const x of d.result) s.usage.points += x.values.length
          else s.usage.points += d.result.length
        }
      }
    }
    const digest = digestPanel(p, Object.keys(data).length === 1 && p.kind !== 'text' && p.queries.length === 1 ? data[p.queries[0]!] : data, {
      id,
      topK: opts.topK,
      step: r.step,
      start: r.start,
      end: r.end,
      legends,
    })
    out.push({ id, digest, ...(problem ? { problem } : {}), ...(expr ? { expr } : {}), ...(notDrawn.size ? { notDrawn: [...notDrawn] } : {}), unknownMetrics })
  }
  return out
}

/** A panel digest with every string that came from the tenant cleaned, ready to render. */
export function cleanDigest(d: PanelDigest): PanelDigest {
  return {
    ...d,
    id: clean(d.id, { max: MAX.name }),
    title: clean(d.title, { max: MAX.title }),
    ...(d.description !== undefined ? { description: clean(d.description, { max: MAX.text }) } : {}),
    ...(d.text !== undefined ? { text: clean(d.text, { max: MAX.long }) } : {}),
    series: d.series.map((x) => ({ ...x, name: clean(x.name, { max: MAX.label }), labels: cleanLabels(x.labels), ...(x.query !== undefined ? { query: clean(x.query, { max: MAX.name }) } : {}) })),
  }
}

const PROBLEM_BADGES = { error: 'QUERY FAILED', deadline: 'NOT EVALUATED', limit: 'NOT EVALUATED', list: 'NOT NUMBERS', substitution: 'QUERY INVALID' } as const

/** A panel in one or two words: what its numbers say, then what else of it gave none. A panel that breaches is marked so whatever failed beside it. */
export function badgeOf(d: PanelDigest, problem?: PanelRun['problem']): string {
  const said = d.state && d.state !== 'ok' ? d.state.toUpperCase() : d.outliers ? 'FAR FROM THE OTHERS' : ''
  if (problem) return [said, PROBLEM_BADGES[problem.kind]].filter(Boolean).join(', ')
  if (d.noData) return 'NO DATA'
  return said || (d.state === 'ok' ? 'ok' : '')
}
