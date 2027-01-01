/**
 * The frozen demo's read-only API (design/DECISIONS.md D97): answers as of one instant, with no backend.
 *
 * - Metrics (`/api/v1/query`, `query_range`, `labels`, `label/{}/values`, `series`) are answered
 *   by the query engine (engine/wasm-query) over the bundled snapshot, so any PromQL over the
 *   window works. An instant query with no `time` is evaluated at the frozen instant.
 * - Everything else the app reads (dashboards, monitors, rules, alerts) and the trace and log
 *   reads were recorded from the running stage at the instant (requests.mjs lists them).
 *   Dashboards and rules are filtered here the way control and the ruler filter them; everything
 *   else is answered only for the exact requests recorded.
 * - A request the recording holds nothing for is `not_recorded` (404), a write is `read_only`
 *   (405), and after the expiry every path is `recording_ended` (410) (contracts/public.ts).
 */
import type { ScanInput } from '../../../contracts/engine'
import { NOT_RECORDED, PUBLIC_PATH, READ_ONLY, RECORDING_ENDED, type RecordingDescriptor } from '../../../contracts/public'
import { QueryError, type QueryEngine } from '../../../engine/wasm-query/js/index'
import { ApiError } from '../../../query/src/coordinator'
import { limitParam, parseTime, rangeParams, readParams, required, windowParams } from '../../../query/src/params'
import { EXAMPLES } from '../../src/examples'

/** One recorded answer: what the stage sent for the request at the frozen instant. */
export interface Recorded {
  status: number
  type: string
  body: string
}

export interface Recording {
  /** The frozen instant, ISO 8601. */
  frozenAt: string
  /** Where and when the answers were recorded. */
  source: string
  /** Keyed by `canonical(method, url)`. */
  answers: Record<string, Recorded>
}

export interface Frozen {
  engine: QueryEngine
  input: () => ScanInput
  recording: Recording
  frozenAt: number
  /** Where the snapshot's metrics begin (Unix ms): the descriptor's `heldFrom`. */
  heldFrom: number
  expiresAt: number
}

/** What a visitor walks into (contracts/public.ts `notice`); the app adds when it was recorded, that it is not live, and that it is read-only. */
export const NOTICE = 'A made-up shop in a payments outage'
/** The page a visitor opens on: the on-call overview, mid-incident (demo/src/catalog.ts). */
export const LANDING = '/dashboards?id=shop_overview'

const JSON_TYPE = 'application/json'
const NO_STORE = 'no-store'

const STATUS: Record<string, number> = {
  bad_data: 400,
  not_found: 404,
  method_not_allowed: 405,
  execution: 422,
  unsupported: 422,
  internal: 500,
  rate_limited: 429,
  [NOT_RECORDED]: 404,
  [READ_ONLY]: 405,
  [RECORDING_ENDED]: 410,
}

export function json(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { 'Content-Type': JSON_TYPE, 'Cache-Control': NO_STORE, ...headers } })
}

export function failure(errorType: string, error: string, headers: Record<string, string> = {}): Response {
  return json(STATUS[errorType] ?? 500, JSON.stringify({ status: 'error', errorType, error }), headers)
}

const success = (data: string, warnings: string[] = []) => json(200, `{"status":"success","data":${data}${warnings.length ? `,"warnings":${JSON.stringify(warnings)}` : ''}}`)

/** A request's key in the recording: method, path, and its parameters sorted (repeats kept in order). */
export function canonical(method: string, url: URL): string {
  const params = [...url.searchParams].map(([k, v], i) => ({ k, v, i }))
  params.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.i - b.i))
  const q = params.map(({ k, v }) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
  return `${method} ${url.pathname}${q ? `?${q}` : ''}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * What every path says after the expiry, with the date in the app's style ("16 Dec 2026, 00:00 UTC"). It stands under the page's
 * title "This demo has ended", so it does not say "this demo" again, and it names the shop as the notice does.
 */
export function endedText(expiresAt: number): string {
  const d = new Date(expiresAt)
  const hm = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
  return `A recording of a made-up shop, shown until ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hm} UTC. Nothing is served here any more.`
}

const notRecorded = (path: string) => failure(NOT_RECORDED, `Not in this recording: ${path} was not recorded.`)
const readOnly = () => failure(READ_ONLY, 'This demo is a recording: nothing can be changed.', { Allow: 'GET, HEAD' })

/** Cut a list to `limit` (0: all), with Prometheus' warning when some were cut. */
function cut<T>(list: T[], limit: number, warnings: string[]): T[] {
  if (limit <= 0 || list.length <= limit) return list
  warnings.push('results truncated due to limit')
  return list.slice(0, limit)
}

/** A matrix or vector answer cut to `limit` series. The engine's JSON is parsed only when it must be cut. */
function limitSeries(data: string, limit: number, warnings: string[]): string {
  if (limit <= 0 || !/^\{"resultType":"(matrix|vector)"/.test(data)) return data
  const v = JSON.parse(data) as { resultType: string; result: unknown[] }
  if (v.result.length <= limit) return data
  warnings.push('results truncated due to limit')
  return JSON.stringify({ ...v, result: v.result.slice(0, limit) })
}

/** The engine's routes. Each returns the `data` of a success envelope. */
async function engineRoute(f: Frozen, path: string, req: Request): Promise<Response | null> {
  let kind: 'instant' | 'range' | 'labels' | 'values' | 'series'
  let label = ''
  if (path === '/api/v1/query') kind = 'instant'
  else if (path === '/api/v1/query_range') kind = 'range'
  else if (path === '/api/v1/labels') kind = 'labels'
  else if (path === '/api/v1/series') kind = 'series'
  else {
    const m = /^\/api\/v1\/label\/([^/]+)\/values$/.exec(path)
    if (!m) return null
    try {
      label = decodeURIComponent(m[1]!)
    } catch {
      return failure('bad_data', 'invalid label name')
    }
    kind = 'values'
  }
  const methods = kind === 'values' ? ['GET', 'HEAD'] : ['GET', 'HEAD', 'POST']
  if (!methods.includes(req.method)) return failure('method_not_allowed', 'method not allowed', { Allow: methods.join(', ') })
  const warnings: string[] = []
  try {
    const params = await readParams(req)
    const limit = limitParam(params)
    let data: string
    if (kind === 'instant') {
      const query = required(params, 'query')
      const t = params.get('time')
      const time = t === null || t === '' ? f.frozenAt : parseTime('time', t)
      data = limitSeries(f.engine.queryInstantJson(f.input(), query, time).json, limit, warnings)
    } else if (kind === 'range') {
      const query = required(params, 'query')
      const { start, end, step } = rangeParams(params)
      data = limitSeries(f.engine.queryRangeJson(f.input(), query, start, end, step).json, limit, warnings)
    } else {
      const { start, end } = windowParams(params)
      const match = params.getAll('match[]')
      if (kind === 'series' && match.length === 0) throw new ApiError('bad_data', 'no match[] parameter provided')
      const list: unknown[] = kind === 'labels' ? f.engine.labelNames(f.input(), match, start, end) : kind === 'values' ? f.engine.labelValues(f.input(), label, match, start, end) : f.engine.series(f.input(), match, start, end)
      data = JSON.stringify(cut(list, limit, warnings))
    }
    return success(data, warnings)
  } catch (e) {
    if (e instanceof ApiError) return failure(e.errorType, e.message)
    if (e instanceof QueryError) return failure(e.errorType, e.message)
    console.error('frozen: internal error', e instanceof Error ? e.stack : String(e))
    return failure('internal', 'internal error')
  } finally {
    // WASM memory never shrinks; a query that grew it past 48 MiB drops the instance (as viz-query does).
    if (f.engine.memoryBytes() > 48 << 20) f.engine.reset()
  }
}

const recorded = (r: Recorded) => new Response(r.body, { status: r.status, headers: { 'Content-Type': r.type || JSON_TYPE, 'Cache-Control': NO_STORE } })

function recordedJson<T>(f: Frozen, key: string): T | null {
  const r = f.recording.answers[key]
  return r && r.status === 200 ? (JSON.parse(r.body) as T) : null
}

interface DashboardItem {
  id: string
  name?: string
  intent?: string
  owner?: string
  tags?: string[]
}

/** control's list (control/src/ops-dashboards.ts `list`): `q` and `tag` as substring matches, sorted by id. */
function dashboards(f: Frozen, url: URL): Response {
  const all = recordedJson<{ items: DashboardItem[] }>(f, 'GET /api/v1/control/dashboards')
  if (!all) return notRecorded(url.pathname)
  if (url.searchParams.get('deleted') === 'true' || url.searchParams.get('cursor')) return notRecorded(url.pathname + url.search)
  const lower = (s: unknown) => String(s ?? '').toLowerCase()
  let items = all.items
  const q = url.searchParams.get('q')?.trim().slice(0, 200)
  if (q) {
    const n = q.toLowerCase()
    items = items.filter((d) => [d.name, d.id, d.intent, d.owner, JSON.stringify(d.tags ?? [])].some((v) => lower(v).includes(n)))
  }
  const tag = url.searchParams.get('tag')
  if (tag) items = items.filter((d) => lower(JSON.stringify(d.tags ?? [])).includes(lower(JSON.stringify(tag))))
  const owner = url.searchParams.get('owner')
  if (owner) items = items.filter((d) => d.owner === owner)
  items = [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const limitText = url.searchParams.get('limit')
  const limit = limitText && /^\d+$/.test(limitText) ? Math.max(1, Number(limitText)) : items.length
  if (items.length > limit) return notRecorded(url.pathname + url.search)
  return json(200, JSON.stringify({ items, total: items.length, next: null }))
}

interface RuleGroup {
  name: string
  rules: { name: string; type: string }[]
}

/** The ruler's `/api/v1/rules` filters (Prometheus): `type`, `rule_group[]`, `rule_name[]`; groups left empty are dropped. */
function rules(f: Frozen, url: URL): Response {
  const all = recordedJson<{ status: string; data: { groups: RuleGroup[] } }>(f, 'GET /api/v1/rules')
  if (!all) return notRecorded(url.pathname)
  const p = url.searchParams
  for (const k of p.keys()) if (!['type', 'rule_group[]', 'rule_name[]'].includes(k)) return notRecorded(url.pathname + url.search)
  const type = p.get('type')
  if (type !== null && type !== 'alert' && type !== 'record') return failure('bad_data', `invalid parameter "type": ${JSON.stringify(type)}`)
  const groupNames = p.getAll('rule_group[]')
  const ruleNames = p.getAll('rule_name[]')
  const groups = all.data.groups
    .filter((g) => groupNames.length === 0 || groupNames.includes(g.name))
    .map((g) => ({ ...g, rules: g.rules.filter((r) => (type === null || r.type === (type === 'alert' ? 'alerting' : 'recording')) && (ruleNames.length === 0 || ruleNames.includes(r.name))) }))
    .filter((g) => g.rules.length > 0 || (type === null && ruleNames.length === 0))
  return json(200, JSON.stringify({ ...all, data: { ...all.data, groups } }))
}

/** What this recording says it is (contracts/public.ts): in the document the app starts from (worker.ts), and at `PUBLIC_PATH`. */
export function descriptor(f: Frozen): RecordingDescriptor {
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.000Z$/, 'Z')
  return { readOnly: true, tenant: 'demo', notice: NOTICE, frozenAt: iso(f.frozenAt), expiresAt: iso(f.expiresAt), heldFrom: iso(f.heldFrom), landing: LANDING, examples: EXAMPLES }
}

/** Every path under `/api/` and `/loki/`. Anything else is worker.ts's. */
export async function api(f: Frozen, req: Request, now: number): Promise<Response> {
  const url = new URL(req.url)
  const path = url.pathname
  if (now >= f.expiresAt) return failure(RECORDING_ENDED, endedText(f.expiresAt), { 'X-Viz-Error': RECORDING_ENDED })
  const engine = await engineRoute(f, path, req)
  if (engine) return engine
  if (req.method !== 'GET' && req.method !== 'HEAD') return readOnly()
  if (path === PUBLIC_PATH) return json(200, JSON.stringify(descriptor(f)))
  if (path === '/api/v1/metadata') return success('{}')
  if (path === '/api/v1/control/dashboards') return dashboards(f, url)
  if (path === '/api/v1/rules') return rules(f, url)
  const r = f.recording.answers[canonical('GET', url)]
  if (r) return recorded(r)
  return notRecorded(path)
}
