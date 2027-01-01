import type { LokiData, OtlpTrace, PromMatrix, PromScalar, PromString, PromVector, SignalPlan, TempoInstantMetricsResponse, TempoMetricsResponse, TempoSearchResponse, TempoTagScopes, TempoTagValues } from '../../contracts/engine'

/**
 * The three services the agent surface reads and writes through. Each is reached with the
 * CALLER'S OWN credential, so each enforces tenancy itself: this Worker holds no credential
 * of its own and never names a tenant to anyone.
 *
 * - `QueryClient`: the query service (`query/`): the Prometheus HTTP API for metrics, Tempo's for
 *   traces and Loki's for logs.
 * - `ControlClient`: the tenant control plane's HTTP API, `/api/v1/control/…` (`control/`).
 * - `MonitorsClient`: the ruler's `/api/v1/monitors`, and its `/api/v1/monitors/backtest` (read-only).
 *
 * In production each is a service binding (`QUERY`, `CONTROL`, `RULER`); in tests the query
 * service and the ruler are deterministic fakes and the control plane is the real one.
 */

/** Something with a `fetch`: a service binding, or an in-process stand-in in tests. */
export interface Fetcher {
  fetch(req: Request): Promise<Response>
}

export type PromData = PromMatrix | PromVector | PromScalar | PromString

export type Result<T> =
  | { ok: true; data: T; warnings: string[]; headers: Record<string, string> }
  | { ok: false; status: number; errorType: string; error: string }

export interface QueryOptions {
  /** Seconds; forwarded as Prometheus' `timeout`. */
  timeout?: number
  signal?: AbortSignal
}

export interface RangeOptions extends QueryOptions {
  start?: number
  end?: number
}

/**
 * What the query service says a query would read and how it would run, without running it
 * (`/api/v1/plan` in query/src/index.ts, its `QueryPlan`): one ledger read and the range's series files (through
 * the query service's leaves); no shard is asked and no sample read, so rows still in the shards' tails are not in it.
 */
export interface QueryPlanView {
  execution: 'single' | 'split' | 'none'
  splitReason: string
  leaves: number
  ledgerVersion: number
  filesListed: number
  filesSkipped: number
  filesToRead: number
  bytesToRead: number
  scanSamples: number
  seriesEstimate: number
  /** The refusal the query would get from a limit of `limitsChecked`, or null. */
  refusal: { errorType: string; error: string } | null
  /** Limits the query may pass, a sentence each. Absent from a query service before 2026-12-31. */
  warnings?: string[]
  /** The limits compared with the query's numbers; any other can still refuse it. Absent as `warnings`. */
  limitsChecked?: string[]
}

/** A half-open or closed range, as each API reads it, in Unix seconds. */
export interface Window {
  start: number
  end: number
}

/** A range in Unix nanoseconds, start included and end excluded: how Loki's API reads one. */
export interface WindowNs {
  start: bigint
  end: bigint
}

/** The query service's three APIs. Times of the Prometheus API are Unix seconds, as in that API. */
export interface QueryClient {
  instant(expr: string, time: number, opts?: QueryOptions): Promise<Result<PromData>>
  range(expr: string, start: number, end: number, step: number, opts?: QueryOptions): Promise<Result<PromMatrix>>
  labelNames(match: string[], opts?: RangeOptions): Promise<Result<string[]>>
  labelValues(name: string, match: string[], opts?: RangeOptions): Promise<Result<string[]>>
  series(match: string[], opts?: RangeOptions): Promise<Result<Record<string, string>[]>>
  metadata(metric?: string, opts?: QueryOptions): Promise<Result<Record<string, { type: string; help: string; unit: string }[]>>>
  /** `/api/v1/plan` over a range (seconds), as `query_range` would run it. */
  plan(expr: string, start: number, end: number, step: number, opts?: QueryOptions): Promise<Result<QueryPlanView>>

  /** `/api/v1/plan` of a TraceQL or LogQL query over a range: what it returns, what it would read, whether a limit refuses it (D110). */
  signalPlan(lang: SignalPlan['lang'], expr: string, w: Window, step: number, opts?: QueryOptions): Promise<Result<SignalPlan>>

  /** Tempo's `/api/search`: traces with a span that matches, most recent first. `spans` is how many matching spans each lists. */
  searchTraces(q: string, w: Window, limit: number, spans: number, opts?: QueryOptions): Promise<Result<TempoSearchResponse>>
  /** Tempo's `/api/metrics/query_range`, or with `step` null `/api/metrics/query`: one value over the whole range. */
  traceMetrics(q: string, w: Window, step: number | null, opts?: QueryOptions): Promise<Result<TempoMetricsResponse | TempoInstantMetricsResponse>>
  /** Tempo's `/api/v2/traces/<id>`: the trace, of the pieces near `hint` when one is given. `not_found` when there is none. */
  trace(id: string, hint: Window | null, opts?: QueryOptions): Promise<Result<OtlpTrace>>
  /** Tempo's `/api/v2/search/tags`: attribute names by scope. */
  traceTags(w: Window, opts?: QueryOptions): Promise<Result<TempoTagScopes>>
  /** Tempo's `/api/v2/search/tag/<tag>/values`. `tag` is scoped, e.g. `resource.service.name`. */
  traceTagValues(tag: string, w: Window, opts?: QueryOptions): Promise<Result<TempoTagValues>>

  /** Loki's `/loki/api/v1/query_range`: lines (`limit`, `direction`) or, for a metric query, numbers at `step` nanoseconds. */
  logs(expr: string, w: WindowNs, how: { limit?: number; direction?: 'forward' | 'backward'; step?: bigint }, opts?: QueryOptions): Promise<Result<LokiData>>
  /** Loki's `/loki/api/v1/query`: a metric query at one time (Unix nanoseconds). */
  logsAt(expr: string, time: bigint, opts?: QueryOptions): Promise<Result<LokiData>>
  /** Loki's `/loki/api/v1/labels`: names of stream labels, of the streams `selector` matches when given. */
  logLabels(w: WindowNs, selector?: string, opts?: QueryOptions): Promise<Result<string[]>>
  logLabelValues(name: string, w: WindowNs, selector?: string, opts?: QueryOptions): Promise<Result<string[]>>
  /** Loki's `/loki/api/v1/series`: the label sets of the matching streams. */
  logStreams(selectors: string[], w: WindowNs, opts?: QueryOptions): Promise<Result<Record<string, string>[]>>
}

/** What `metricsOnly` answers in place of the query service (`signalError` in tools/upstream.ts says what to do about it). */
export const NOT_APPROVED = 'not_approved'

/**
 * `q` for an application that a person approved for metrics (D110, point 8): what reads logs or
 * traces is refused here, before anything is asked, in whatever tool it is. Each method is named, so
 * that one added to `QueryClient` does not compile until somebody says on which side it is.
 */
export function metricsOnly(q: QueryClient): QueryClient {
  const no = async () => ({ ok: false as const, status: 403, errorType: NOT_APPROVED, error: 'This application was approved to read metrics only. To read logs and traces it has to be connected to viz again and approved.' })
  return {
    instant: q.instant,
    range: q.range,
    labelNames: q.labelNames,
    labelValues: q.labelValues,
    series: q.series,
    metadata: q.metadata,
    plan: q.plan,
    signalPlan: no,
    searchTraces: no,
    traceMetrics: no,
    trace: no,
    traceTags: no,
    traceTagValues: no,
    logs: no,
    logsAt: no,
    logLabels: no,
    logLabelValues: no,
    logStreams: no,
  }
}

/** Bytes of a downstream response this Worker will read before giving up. */
export const MAX_RESPONSE_BYTES = 16 << 20

/** The body as text, at most `MAX_RESPONSE_BYTES` of it. */
async function readText(res: Response): Promise<string> {
  const declared = Number(res.headers.get('Content-Length') ?? '0')
  if (declared > MAX_RESPONSE_BYTES) throw new TooLarge()
  const reader = res.body?.getReader()
  if (!reader) return ''
  const chunks: Uint8Array[] = []
  let n = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    n += value.byteLength
    if (n > MAX_RESPONSE_BYTES) {
      await reader.cancel()
      throw new TooLarge()
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(n)
  let at = 0
  for (const c of chunks) {
    bytes.set(c, at)
    at += c.byteLength
  }
  return new TextDecoder().decode(bytes)
}

async function readJson(res: Response): Promise<unknown> {
  const text = await readText(res)
  return text ? (JSON.parse(text) as unknown) : null
}

/** The query service's cost headers. */
function costHeaders(res: Response): Record<string, string> {
  const headers: Record<string, string> = {}
  res.headers.forEach((v, k) => {
    if (k.startsWith('x-viz-')) headers[k] = v
  })
  return headers
}

/**
 * The kind of a plain-text refusal of the Tempo and Loki APIs, which send no error type
 * (query/src/index.ts `STATUS`): 422 is a limit or something the engines do not support, and a 404
 * is a trace that is not stored, or, in any other words, a deployment that does not have the API.
 */
const plainKind = (status: number, error: string): string =>
  status === 400 ? 'bad_data'
  : status === 401 ? 'unauthorized'
  : status === 403 ? 'forbidden'
  : status === 404 ? (error.startsWith('trace not found') ? 'not_found' : 'no_api')
  : status === 422 ? (error.startsWith('unsupported') || /^this deployment does not|\bis not supported\b/.test(error) ? 'unsupported' : 'execution')
  : status === 503 ? (error.startsWith('query timed out') ? 'timeout' : 'unavailable')
  : 'error'

class TooLarge extends Error {}

const unreachable = (what: string, e: unknown): { ok: false; status: number; errorType: string; error: string } => {
  if (e instanceof TooLarge) return { ok: false, status: 422, errorType: 'too_large', error: `The ${what} answer is larger than ${MAX_RESPONSE_BYTES} bytes. Aggregate, narrow the selector or shorten the range.` }
  if (e instanceof DOMException && (e.name === 'AbortError' || e.name === 'TimeoutError')) return { ok: false, status: 503, errorType: 'timeout', error: `The ${what} did not answer before the deadline.` }
  return { ok: false, status: 503, errorType: 'unavailable', error: `The ${what} could not be reached.` }
}

/** The Prometheus HTTP API over a fetcher, sending `authorization` exactly as the caller sent it. */
export function httpQueryClient(fetcher: Fetcher, authorization: string, base = 'https://query.internal'): QueryClient {
  async function call<T>(method: 'GET' | 'POST', path: string, params: URLSearchParams, opts: QueryOptions = {}): Promise<Result<T>> {
    // A number of seconds, which the query service parses as Prometheus does.
    if (opts.timeout !== undefined) params.set('timeout', String(Number(Math.max(0.001, opts.timeout).toFixed(3))))
    const url = method === 'GET' ? `${base}${path}?${params}` : `${base}${path}`
    const init: RequestInit = { method, headers: { Authorization: authorization, Accept: 'application/json' }, signal: opts.signal ?? null }
    if (method === 'POST') {
      init.body = params.toString()
      ;(init.headers as Record<string, string>)['Content-Type'] = 'application/x-www-form-urlencoded'
    }
    let res: Response
    let body: unknown
    try {
      res = await fetcher.fetch(new Request(url, init))
      body = await readJson(res)
    } catch (e) {
      return unreachable('query service', e)
    }
    const headers = costHeaders(res)
    const env = body as { status?: string; data?: T; warnings?: unknown; errorType?: unknown; error?: unknown } | null
    if (res.ok && env?.status === 'success') {
      return { ok: true, data: env.data as T, warnings: Array.isArray(env.warnings) ? env.warnings.map(String) : [], headers }
    }
    return {
      ok: false,
      status: res.status,
      errorType: typeof env?.errorType === 'string' ? env.errorType : res.status === 401 ? 'unauthorized' : 'error',
      error: typeof env?.error === 'string' ? env.error : `The query service answered ${res.status}.`,
    }
  }
  /** Tempo's and Loki's APIs: a JSON answer (Loki's in the Prometheus envelope), errors as plain text. */
  async function signalCall<T>(method: 'GET' | 'POST', path: string, params: URLSearchParams, opts: QueryOptions | undefined, pick: (body: unknown) => T | undefined): Promise<Result<T>> {
    if (opts?.timeout !== undefined) params.set('timeout', String(Number(Math.max(0.001, opts.timeout).toFixed(3))))
    const qs = params.toString()
    const init: RequestInit = { method, headers: { Authorization: authorization, Accept: 'application/json' }, signal: opts?.signal ?? null }
    if (method === 'POST') {
      init.body = qs
      ;(init.headers as Record<string, string>)['Content-Type'] = 'application/x-www-form-urlencoded'
    }
    try {
      const res = await fetcher.fetch(new Request(method === 'GET' ? `${base}${path}?${qs}` : `${base}${path}`, init))
      if (!res.ok) {
        const error = (await readText(res)).trim().slice(0, 4000)
        return { ok: false, status: res.status, errorType: plainKind(res.status, error), error: error || `The query service answered ${res.status}.` }
      }
      const data = pick(await readJson(res))
      if (data === undefined || data === null) return { ok: false, status: 502, errorType: 'error', error: 'The query service sent an answer this server does not know.' }
      return { ok: true, data, warnings: [], headers: costHeaders(res) }
    } catch (e) {
      return unreachable('query service', e)
    }
  }
  const whole = <T>(b: unknown): T => b as T
  const envelope = <T>(b: unknown): T | undefined => ((b as { status?: unknown } | null)?.status === 'success' ? (b as { data: T }).data : undefined)
  /** Whole seconds, widened to hold the window: all Tempo's search takes. */
  const seconds = (w: Window, p: Record<string, string> = {}) => new URLSearchParams({ ...p, start: String(Math.floor(w.start)), end: String(Math.ceil(w.end)) })
  /** Nanoseconds: Loki's and Tempo's metrics API read long integers as such. */
  const ns = (w: WindowNs, p: Record<string, string> = {}) => new URLSearchParams({ ...p, start: String(w.start), end: String(w.end) })
  const toNs = (sec: number): bigint => BigInt(Math.round(sec * 1000)) * 1_000_000n
  const stepText = (sec: number): string => `${Math.max(1, Math.round(sec * 1000))}ms`

  const range = (p: URLSearchParams, o?: RangeOptions) => {
    if (o?.start !== undefined) p.set('start', String(o.start))
    if (o?.end !== undefined) p.set('end', String(o.end))
    return p
  }
  const matches = (match: string[]) => {
    const p = new URLSearchParams()
    for (const m of match) p.append('match[]', m)
    return p
  }
  return {
    instant: (expr, time, opts) => call('POST', '/api/v1/query', new URLSearchParams({ query: expr, time: String(time) }), opts),
    range: (expr, start, end, step, opts) => call('POST', '/api/v1/query_range', new URLSearchParams({ query: expr, start: String(start), end: String(end), step: String(step) }), opts),
    labelNames: (match, opts) => call('GET', '/api/v1/labels', range(matches(match), opts), opts),
    labelValues: (name, match, opts) => call('GET', `/api/v1/label/${encodeURIComponent(name)}/values`, range(matches(match), opts), opts),
    series: (match, opts) => call('GET', '/api/v1/series', range(matches(match), opts), opts),
    metadata: (metric, opts) => call('GET', '/api/v1/metadata', new URLSearchParams(metric ? { metric } : {}), opts),
    plan: (expr, start, end, step, opts) => call('POST', '/api/v1/plan', new URLSearchParams({ query: expr, start: String(start), end: String(end), step: String(step) }), opts),
    signalPlan: (lang, expr, w, step, opts) => call('POST', '/api/v1/plan', ns({ start: toNs(w.start), end: toNs(w.end) }, { lang, query: expr, step: stepText(step) }), opts),

    searchTraces: (q, w, limit, spans, opts) => signalCall('GET', '/api/search', seconds(w, { q, limit: String(limit), spss: String(spans) }), opts, whole<TempoSearchResponse>),
    traceMetrics: (q, w, step, opts) =>
      signalCall('GET', step === null ? '/api/metrics/query' : '/api/metrics/query_range', ns({ start: toNs(w.start), end: toNs(w.end) }, { q, ...(step === null ? {} : { step: stepText(step) }) }), opts, whole<TempoMetricsResponse | TempoInstantMetricsResponse>),
    trace: (id, hint, opts) => signalCall('GET', `/api/v2/traces/${encodeURIComponent(id)}`, hint ? seconds(hint) : new URLSearchParams(), opts, (b) => (b as { trace?: OtlpTrace } | null)?.trace),
    traceTags: (w, opts) => signalCall('GET', '/api/v2/search/tags', seconds(w), opts, whole<TempoTagScopes>),
    traceTagValues: (tag, w, opts) => signalCall('GET', `/api/v2/search/tag/${encodeURIComponent(tag)}/values`, seconds(w), opts, whole<TempoTagValues>),

    logs: (expr, w, how, opts) =>
      signalCall('POST', '/loki/api/v1/query_range', ns(w, { query: expr, ...(how.limit !== undefined ? { limit: String(how.limit) } : {}), ...(how.direction ? { direction: how.direction } : {}), ...(how.step !== undefined ? { step: `${how.step / 1_000_000n}ms` } : {}) }), opts, envelope<LokiData>),
    logsAt: (expr, time, opts) => signalCall('POST', '/loki/api/v1/query', new URLSearchParams({ query: expr, time: String(time) }), opts, envelope<LokiData>),
    logLabels: (w, selector, opts) => signalCall('GET', '/loki/api/v1/labels', ns(w, selector ? { query: selector } : {}), opts, envelope<string[]>),
    logLabelValues: (name, w, selector, opts) => signalCall('GET', `/loki/api/v1/label/${encodeURIComponent(name)}/values`, ns(w, selector ? { query: selector } : {}), opts, envelope<string[]>),
    logStreams: (selectors, w, opts) => {
      const p = ns(w)
      for (const m of selectors) p.append('match[]', m)
      return signalCall('POST', '/loki/api/v1/series', p, opts, envelope<Record<string, string>[]>)
    },
  }
}

/** A query service that is not connected: every call answers the same. */
export function noQueryClient(error: string): QueryClient {
  const no = async () => ({ ok: false as const, status: 503, errorType: 'unavailable', error })
  return {
    instant: no, range: no, labelNames: no, labelValues: no, series: no, metadata: no, plan: no, signalPlan: no,
    searchTraces: no, traceMetrics: no, trace: no, traceTags: no, traceTagValues: no,
    logs: no, logsAt: no, logLabels: no, logLabelValues: no, logStreams: no,
  }
}

// ---- control plane ----

export interface ControlResponse {
  status: number
  body: any
}

export interface ControlClient {
  call(method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, opts?: { query?: Record<string, string | string[] | undefined>; body?: unknown }): Promise<ControlResponse>
}

export const CONTROL_PREFIX = '/api/v1/control'

/** The control plane's HTTP API over a fetcher, with the caller's own credential. */
export function httpControlClient(fetcher: Fetcher, authorization: string, base = 'https://control.internal'): ControlClient {
  return {
    async call(method, path, opts = {}) {
      const q = new URLSearchParams()
      for (const [k, v] of Object.entries(opts.query ?? {})) {
        if (v === undefined) continue
        for (const x of Array.isArray(v) ? v : [v]) q.append(k, x)
      }
      const qs = q.toString()
      const headers: Record<string, string> = { Authorization: authorization, Accept: 'application/json' }
      const init: RequestInit = { method, headers }
      if (opts.body !== undefined) {
        headers['Content-Type'] = 'application/json'
        init.body = JSON.stringify(opts.body)
      }
      try {
        const res = await fetcher.fetch(new Request(`${base}${CONTROL_PREFIX}${path}${qs ? `?${qs}` : ''}`, init))
        return { status: res.status, body: await readJson(res) }
      } catch (e) {
        const u = unreachable('control plane', e)
        return { status: u.status, body: { code: u.errorType, detail: u.error, fix: 'Retry in a moment.' } }
      }
    },
  }
}

// ---- monitors (the ruler's HTTP API) ----

/** What this surface reads of a monitor. A subset of the ruler's proposed `MonitorView` (ruler/contracts-proposal/rules.v2.ts). */
export interface MonitorView {
  id: string
  name: string
  group?: string
  /** `warming`: an anomaly or SLO monitor that does not have the history it needs yet, so it is not watching. */
  state: 'firing' | 'pending' | 'ok' | 'no_data' | 'error' | 'unknown' | 'warming'
  firingSince: number | null
  activeAt?: number | null
  value: number | null
  thresholdText: string | null
  expr: string
  query?: string | null
  forMs?: number
  intervalMs?: number
  description?: string
  message?: string
  runbookUrl?: string
  owner?: string
  labels?: Record<string, string>
  annotations?: Record<string, string>
  health?: 'ok' | 'err' | 'unknown'
  lastError?: string | null
  lastEvaluationMs?: number | null
  silencedUntil?: number | null
  acknowledged?: { by: string; at: number } | null
  alerts?: { fingerprint: string; labels: Record<string, string>; state: 'pending' | 'firing'; activeAt: number; firingSince: number | null; value: number }[]
}

export interface MonitorList {
  monitors: MonitorView[]
  counts?: Record<string, number>
  total?: number
}

export interface MonitorDetail {
  monitor: MonitorView
  history?: { entries: { at: number; kind?: string; [k: string]: unknown }[]; dropped: number }
}

export type MonitorResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string }

/**
 * The body of the ruler's `POST /api/v1/monitors/backtest` (ruler/openapi.json `BacktestRequest`),
 * as this surface sends it: always a monitor document, never a rule-file entry or a tenant.
 */
export interface BacktestRequest {
  monitor: Record<string, unknown>
  fromMs: number
  toMs: number
  /** A Prometheus duration, e.g. "1m". */
  step: string
}

/** One span of the backtest (ruler/openapi.json `BacktestInterval`). */
export interface BacktestIntervalView {
  fingerprint: string
  labels: Record<string, string>
  state: 'pending' | 'firing'
  startMs: number
  endMs: number
  open: boolean
  noData?: boolean
  annotations?: Record<string, string>
}

/**
 * What this surface reads of the ruler's answer: a subset of `BacktestResult` in
 * ruler/contracts-proposal/rules.v2.ts (README "Contract issues").
 */
export interface BacktestView {
  fromMs: number
  toMs: number
  stepMs: number
  steps: number
  intervals: BacktestIntervalView[]
  summary: { firingCount: number; pendingCount: number; firingMs: number; longestFiringMs: number; clearedCount: number; firingAtEnd: boolean; series: number }
  resolution: { stepMs: number; liveIntervalMs: number; edgeErrorMs: number; note: string }
  kind?: 'alert' | 'anomaly' | 'slo'
  warmup?: { reads: { fromMs: number; toMs: number; stepMs: number }[]; points: number } | null
  cost?: {
    scanSamples: number
    bytesToRead: number
    queries: number
    budget: { scanSamples: number; bytesToRead: number }
    memory?: { peakBytes: number; budgetBytes: number; windowSteps: number[]; queries: number }
    cpu?: { modelledMs: number; budgetMs: number }
  }
}

/** The ruler's 422 `over_budget` (ruler/openapi.json `OverBudget`): refused whole, nothing kept. */
export interface OverBudgetView {
  /**
   * Which budget, as the ruler names it (`HistoryBudget` in contracts/rules.ts: scan_samples, bytes,
   * queries, memory, cpu; at most 32 characters, as sent); null when the ruler says it was not a
   * budget of its own; absent from a ruler older than the field.
   */
  exceeded?: string | null
  plan: { scanSamples: number; bytesToRead: number; queries: number } | null
  budget: { scanSamples: number; bytesToRead: number } | null
  memory: { peakBytes: number; budgetBytes: number } | null
  cpu: { modelledMs: number; budgetMs: number } | null
}

export type BacktestAnswer =
  | { ok: true; data: BacktestView }
  | {
      ok: false
      status: number
      /** The ruler's `error.code` (`invalid`, `over_budget`, `evaluation_failed`, …), or this client's (`timeout`, `unavailable`, `too_large`). */
      code: string
      /** The ruler's `error.message`. It can quote the query service, so it is untrusted text. */
      message: string
      /** 422 `invalid`: each problem with its path in the ruler's field names. */
      problems?: { path: string; message: string; fix: string }[]
      /** 422 `over_budget`. */
      overBudget?: OverBudgetView
      /** From `Retry-After`, when the ruler sent one (503 `schema_too_new`). */
      retryAfterSeconds?: number
    }

export interface MonitorsClient {
  list(filter?: 'all' | 'attention' | 'silenced'): Promise<MonitorResult<MonitorList>>
  get(id: string): Promise<MonitorResult<MonitorDetail>>
  /** One `POST /api/v1/monitors/backtest`, with the caller's credential. Never retried here. */
  backtest(req: BacktestRequest, opts?: { signal?: AbortSignal }): Promise<BacktestAnswer>
}

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** The numbers of an `over_budget` answer, each kept only when it is a finite number. */
function overBudgetOf(body: Record<string, unknown>): OverBudgetView {
  const pick = <K extends string>(v: unknown, keys: readonly K[]): Record<K, number> | null => {
    const o = obj(v)
    if (!o) return null
    const out = {} as Record<K, number>
    for (const k of keys) {
      const n = num(o[k])
      if (n === null) return null
      out[k] = n
    }
    return out
  }
  const exceeded = typeof body.exceeded === 'string' ? { exceeded: body.exceeded.slice(0, 32) } : body.exceeded === null ? { exceeded: null } : {}
  return {
    ...exceeded,
    plan: pick(body.plan, ['scanSamples', 'bytesToRead', 'queries'] as const),
    budget: pick(body.budget, ['scanSamples', 'bytesToRead'] as const),
    memory: pick(body.memory, ['peakBytes', 'budgetBytes'] as const),
    cpu: pick(body.cpu, ['modelledMs', 'budgetMs'] as const),
  }
}

export function httpMonitorsClient(fetcher: Fetcher, authorization: string, base = 'https://ruler.internal'): MonitorsClient {
  async function get<T>(path: string): Promise<MonitorResult<T>> {
    try {
      const res = await fetcher.fetch(new Request(`${base}${path}`, { headers: { Authorization: authorization, Accept: 'application/json' } }))
      const body = (await readJson(res)) as { error?: { message?: unknown } | string } | null
      if (res.ok) return { ok: true, data: body as T }
      const err = body?.error
      return { ok: false, status: res.status, error: typeof err === 'string' ? err : typeof err?.message === 'string' ? err.message : `The ruler answered ${res.status}.` }
    } catch (e) {
      const u = unreachable('ruler', e)
      return { ok: false, status: u.status, error: u.error }
    }
  }
  return {
    list: (filter = 'all') => get(`/api/v1/monitors?filter=${encodeURIComponent(filter)}`),
    get: (id) => get(`/api/v1/monitors/${encodeURIComponent(id)}`),
    async backtest(req, opts = {}) {
      let res: Response
      let body: Record<string, unknown> | null
      try {
        res = await fetcher.fetch(
          new Request(`${base}/api/v1/monitors/backtest`, {
            method: 'POST',
            headers: { Authorization: authorization, Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify(req),
            signal: opts.signal ?? null,
          }),
        )
        body = obj(await readJson(res))
      } catch (e) {
        const u = unreachable('ruler', e)
        return { ok: false, status: u.status, code: u.errorType, message: u.error }
      }
      if (res.ok && body) return { ok: true, data: body as unknown as BacktestView }
      const err = obj(body?.error)
      const code = typeof err?.code === 'string' ? err.code : res.ok ? 'bad_answer' : `http_${res.status}`
      const message = typeof err?.message === 'string' ? err.message : typeof body?.error === 'string' ? body.error : `The ruler answered ${res.status}.`
      const out: Extract<BacktestAnswer, { ok: false }> = { ok: false, status: res.ok ? 502 : res.status, code, message }
      if (code === 'over_budget' && body) out.overBudget = overBudgetOf(body)
      if (Array.isArray(body?.problems)) {
        out.problems = (body.problems as unknown[]).map(obj).filter((p): p is Record<string, unknown> => p !== null).map((p) => ({ path: String(p.path ?? ''), message: String(p.message ?? ''), fix: String(p.fix ?? '') }))
      }
      const retry = Number(res.headers.get('Retry-After') ?? '')
      if (Number.isFinite(retry) && retry > 0) out.retryAfterSeconds = Math.ceil(retry)
      return out
    },
  }
}
