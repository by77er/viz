/**
 * The ruler's HTTP API. Two faces over the same objects:
 *
 *   /api/v1/rules, /api/v1/alerts     Prometheus' own response shapes, read-only, so
 *                                     Grafana's alerting views and promtool-style clients work.
 *   /api/v1/monitors/...              viz's API: monitors, rule groups, rule files,
 *                                     acknowledge, silence, backtest, notifier config.
 *
 * Authentication is edge's API-key verification, imported, not copied. The tenant is the
 * one in the key record and nothing else: no path segment, query parameter, header or
 * body field is read for it. Every route names the scope it needs in `ROUTES`, which is
 * also what `openapi.json` is checked against.
 */
import { readCapped } from '../../contracts/body'
import { readDryRun } from '../../contracts/dry-run'
import { SCHEMA_RETRY_AFTER_MS, type SchemaTooNew } from '../../contracts/schema'
import { authenticate } from '../../edge/src/auth'
import { HttpError } from '../../edge/src/errors'
import { CONTROL_RECEIVER, RECEIVER_LABEL } from '../contracts-proposal/rules.v2'
import type {
  AlertingRuleV2,
  AnomalyRuleV2,
  DescribeItem,
  DescribeResult,
  GroupBundle,
  GroupSnapshot,
  MonitorMeta,
  MonitorView,
  NotifierRpcV2,
  RuleGroup,
  RulerIndexRpc,
  RulerRpcV2,
  RuleSnapshot,
  SaveGroupsResult,
  Timeline,
  ValidationError,
} from '../contracts-proposal/rules.v2'
import { DEFAULT_DETECTOR, DEFAULT_PAGE_DETECTOR, DETECTOR_GUIDE } from './anomaly'
import { adoptMonitors, ANOMALY_MONITOR_DEFAULTS, defaultGroup, mergeTimelines, MONITOR_GROUP_CAP, monitorIdOf, monitorPaths, monitorView, planMonitor, routingLabels, type GroupPrefix, type MonitorRule } from './monitors'
import { assign, DEFAULT_PLACEMENT, shardOf, type GroupSize, type PlacementLimits } from './placement'
import { indexName } from './registry'
import { exportRuleFile, importRuleFile, ruleFileDocument, sloEntry } from './rulefile'
import { yamlComment } from './yaml'
import { DEADMAN_GROUP } from './rules'
import { mapLimit, parseDuration, rfc3339 } from './util'

export type Scope = 'monitors:read' | 'monitors:write' | 'monitors:ack'

export interface ApiEnv {
  /** edge's key store: `key:<keyId>` → { tenant, secretSha256, scopes }. */
  CONFIG: KVNamespace
  RULER: DurableObjectNamespace
  NOTIFIER: DurableObjectNamespace
  RULER_INDEX: DurableObjectNamespace
}

export interface ApiOptions {
  placement?: PlacementLimits
  now?: () => number
}

type RulerStub = RulerRpcV2
type NotifierStub = NotifierRpcV2

const MAX_BODY_BYTES = 4 << 20
const ZERO_TIME = '0001-01-01T00:00:00Z'

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } })
}

/** Marks an answer of this Worker, errors included: no cache may keep it, and it is only ever the type it says it is. */
export function privateAnswer(res: Response): Response {
  res.headers.set('Cache-Control', 'no-store')
  res.headers.set('X-Content-Type-Options', 'nosniff')
  return res
}

/** An error of viz's own API. `problems` carries validation errors, each with a path and a fix. */
class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly problems?: ValidationError[],
    readonly headers: Record<string, string> = {},
  ) {
    super(message)
  }
}

/**
 * An object's storage was written by a newer release than this code (contracts/COMPATIBILITY.md
 * §2.4): nothing was read or changed, and the same request works once that release serves it.
 */
const schemaTooNew = (retryAfterMs: number): ApiError =>
  new ApiError(503, 'schema_too_new', 'this data was last written by a newer release of the service, which a deployment or rollback is moving between; nothing was changed', undefined, { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) })

const invalid = (problems: ValidationError[]): ApiError => new ApiError(422, 'invalid', `${problems.length} problem${problems.length === 1 ? '' : 's'} found; nothing was saved`, problems)
const notFound = (what: string): ApiError => new ApiError(404, 'not_found', `${what} not found`)

/** Unwrap an object's answer. `wrong_tenant` here would mean this layer addressed another tenant's object: a bug, never the caller's fault. */
function ok<T extends { status: string }>(r: T): Exclude<T, { status: 'wrong_tenant' } | { status: 'schema_too_new' }> {
  if (r.status === 'wrong_tenant') throw new ApiError(500, 'internal', 'an object refused its own tenant')
  if (r.status === 'schema_too_new') throw schemaTooNew((r as unknown as SchemaTooNew).retryAfterMs)
  return r as Exclude<T, { status: 'wrong_tenant' } | { status: 'schema_too_new' }>
}

/** One authenticated request: the tenant and actor from the credential, and the tenant's objects. */
class Call {
  readonly url: URL
  private shardCount: number | null = null
  constructor(
    readonly req: Request,
    readonly env: ApiEnv,
    /** From the API key record. The only source of the tenant in this file. */
    readonly tenant: string,
    readonly by: string,
    readonly params: Record<string, string>,
    readonly opts: Required<ApiOptions>,
  ) {
    this.url = new URL(req.url)
  }

  ruler(shard: number | string): RulerStub {
    return this.env.RULER.get(this.env.RULER.idFromName(`${this.tenant}/${shard}`)) as unknown as RulerStub
  }
  notifier(): NotifierStub {
    return this.env.NOTIFIER.get(this.env.NOTIFIER.idFromName(this.tenant)) as unknown as NotifierStub
  }
  index(): RulerIndexRpc {
    return this.env.RULER_INDEX.get(this.env.RULER_INDEX.idFromName(indexName(this.tenant))) as unknown as RulerIndexRpc
  }
  async shards(): Promise<number> {
    this.shardCount ??= (await this.index().shardCount(this.tenant)).shards
    return this.shardCount
  }
  setShards(n: number): void {
    this.shardCount = n
  }

  /** Every group of the tenant with the shard that holds it. A group found on two shards (a move in progress) is read from the one it is assigned to. */
  async groups(): Promise<{ shard: string; group: GroupSnapshot }[]> {
    const n = await this.shards()
    // A Worker has six outbound connections; stay under them.
    const snaps = await mapLimit(Array.from({ length: n }, (_, i) => i), 4, async (i) => ok(await this.ruler(i).snapshot(this.tenant)))
    const out = new Map<string, { shard: string; group: GroupSnapshot }>()
    for (const s of snaps) {
      for (const group of s.groups) {
        const seen = out.get(group.name)
        if (!seen || String(shardOf(group.name, n)) === s.shard) out.set(group.name, { shard: s.shard, group })
      }
    }
    return [...out.values()].sort((a, b) => Number(a.shard) - Number(b.shard) || (a.group.name < b.group.name ? -1 : 1))
  }

  /** Where every group is now, including strays, for placement. */
  async locations(): Promise<{ name: string; shard: number; rules: number }[]> {
    const n = await this.shards()
    const snaps = await mapLimit(Array.from({ length: n }, (_, i) => i), 4, async (i) => ok(await this.ruler(i).listGroups(this.tenant)).groups.map((g: RuleGroup) => ({ name: g.name, shard: i, rules: g.rules.length })))
    return snaps.flat().filter((g) => g.name !== DEADMAN_GROUP)
  }

  /** A write that was asked to report what would happen and change nothing. Set before the handler runs (`createApi`). */
  dryRun = false

  /** The body of a write: an object, or nothing at all. */
  async object(): Promise<Record<string, unknown>> {
    const body = await this.body()
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw invalid([{ path: '', message: 'the request body must be a JSON object', fix: 'Send its fields as { "name": value, … }.' }])
    return body as Record<string, unknown>
  }

  /** The fields of a write's body, without `dryRun`, which has been read. */
  async fields(): Promise<Record<string, unknown>> {
    const { dryRun: _read, ...rest } = await this.object()
    return rest
  }

  /** The import takes a rule file as YAML text unless the request says that it is JSON. Every other body is JSON. */
  sendsJson(): boolean {
    return (this.req.headers.get('content-type') ?? '').toLowerCase().includes('json')
  }

  async body(): Promise<unknown> {
    const text = await this.text()
    if (text.trim() === '') return {}
    try {
      return JSON.parse(text)
    } catch {
      throw new ApiError(400, 'bad_request', 'the request body is not valid JSON')
    }
  }

  private read: Promise<string> | null = null
  /** The body as it was sent. Kept, because a write's `dryRun` is read from it before its handler asks. */
  text(): Promise<string> {
    return (this.read ??= this.readText())
  }

  private async readText(): Promise<string> {
    const bytes = await readCapped(this.req, MAX_BODY_BYTES)
    if (!bytes) throw new ApiError(413, 'too_large', `the request body is larger than ${MAX_BODY_BYTES} bytes`)
    return new TextDecoder().decode(bytes)
  }
}

/** Whether a write is a dry run, by the rule all of viz's APIs share (contracts/dry-run.ts); every other way to ask is refused. */
function dryRunOf(query: URLSearchParams, body: Record<string, unknown>): boolean {
  const asked = readDryRun(query, body)
  if (!asked.ok) throw invalid(asked.problems)
  return asked.dryRun
}

// ───────────────────────────── placement and moves ─────────────────────────────

/** Move one group to another shard with its alert state: copy, then release. Idempotent; safe to repeat after a crash in the middle. */
async function moveGroup(c: Call, name: string, from: number, to: number, targetHasIt: boolean): Promise<void> {
  if (!targetHasIt) {
    const exported = ok(await c.ruler(from).exportGroup(c.tenant, name))
    if (exported.status === 'not_found') return
    const imported = ok(await c.ruler(to).importGroup(c.tenant, exported.bundle as GroupBundle))
    if (imported.status !== 'ok') throw invalid(imported.errors)
  }
  ok(await c.ruler(from).releaseGroup(c.tenant, name))
}

/**
 * Decide where groups live once `changes` (group → new rule count; 0 removes) are applied,
 * grow the shard count if a shard would exceed its limit, and, unless `dryRun`, move every
 * group that is not on its assigned shard. Returns the assignment.
 */
async function place(c: Call, changes: Map<string, number>, dryRun: boolean): Promise<Map<string, number>> {
  const current = await c.locations()
  const sizes = new Map<string, number>(current.map((g) => [g.name, g.rules]))
  for (const [name, rules] of changes) {
    if (rules === 0) sizes.delete(name)
    else sizes.set(name, rules)
  }
  const list: GroupSize[] = [...sizes].map(([name, rules]) => ({ name, rules }))
  const n = await c.shards()
  const a = assign(list, n, c.opts.placement)
  if (!a.ok) throw invalid([a.error])
  if (dryRun) return a.placement
  if (a.shards > n) c.setShards((await c.index().growShards(c.tenant, a.shards)).shards)
  for (const g of current) {
    const target = a.placement.get(g.name)
    if (target === undefined || target === g.shard) continue
    await moveGroup(c, g.name, g.shard, target, current.some((x) => x.name === g.name && x.shard === target))
  }
  return a.placement
}

/** Save a rule-file document: each group on its assigned shard, validated everywhere before anything is written. */
async function saveDocument(c: Call, file: unknown, dryRun: boolean): Promise<unknown> {
  const groups = typeof file === 'object' && file !== null && Array.isArray((file as { groups?: unknown }).groups) ? ((file as { groups: unknown[] }).groups as unknown[]) : null
  if (groups === null || Object.keys(file as object).some((k) => k !== 'groups')) {
    // Not even the outer shape: let the validator say what is wrong.
    const r = ok(await c.ruler(0).checkGroups(c.tenant, file))
    throw invalid(r.status === 'invalid' ? r.errors : [{ path: 'groups', message: 'a rule file is an object with a "groups" list', fix: 'Send { "groups": [...] }.' }])
  }
  const named = (g: unknown): g is { name: string; rules: unknown[] } => typeof g === 'object' && g !== null && typeof (g as { name?: unknown }).name === 'string' && Array.isArray((g as { rules?: unknown }).rules)
  const changes = new Map<string, number>()
  for (const g of groups) if (named(g) && g.rules.length > 0) changes.set(g.name, g.rules.length)
  const placement = await place(c, changes, true)
  const byShard = new Map<number, number[]>()
  groups.forEach((g, i) => {
    const shard = named(g) ? (placement.get(g.name) ?? 0) : 0
    byShard.set(shard, [...(byShard.get(shard) ?? []), i])
  })
  const remap = (errors: ValidationError[], indexes: number[]) => errors.map((e) => ({ ...e, path: e.path.replace(/^groups\[(\d+)\]/, (_m, k: string) => `groups[${indexes[Number(k)]}]`) }))
  const run = async (how: 'checkGroups' | 'saveGroups') => {
    const problems: ValidationError[] = []
    const warnings: ValidationError[] = []
    const saved: unknown[] = []
    for (const [shard, indexes] of byShard) {
      const r: SaveGroupsResult = await c.ruler(shard)[how](c.tenant, { groups: indexes.map((i) => groups[i]) })
      const res = ok(r)
      if (res.status === 'invalid') problems.push(...remap(res.errors, indexes))
      else {
        warnings.push(...remap(res.warnings, indexes))
        for (const g of res.groups) saved.push({ ...g, shard: String(shard) })
      }
    }
    if (problems.length > 0) throw invalid(problems)
    return { groups: saved, warnings }
  }
  const checked = await run('checkGroups')
  if (dryRun) return { dryRun: true, ...checked }
  await place(c, changes, false)
  return { dryRun: false, ...(await run('saveGroups')) }
}

// ───────────────────────────── monitors ─────────────────────────────

interface Found {
  shard: string
  group: GroupSnapshot
  snap: RuleSnapshot
  /** A monitor is an alerting rule, an anomaly rule or an SLO rule. */
  rule: MonitorRule
}

function alertingRules(groups: { shard: string; group: GroupSnapshot }[]): Found[] {
  const out: Found[] = []
  for (const { shard, group } of groups) {
    if (group.name === DEADMAN_GROUP) continue
    for (const snap of group.rules) if (snap.rule.kind !== 'record') out.push({ shard, group, snap, rule: snap.rule })
  }
  return out
}

async function findMonitor(c: Call): Promise<Found> {
  const id = c.params.id as string
  const hit = alertingRules(await c.groups()).find((f) => monitorIdOf(f.group.name, f.rule) === id)
  if (!hit) throw notFound(`monitor ${id}`)
  return hit
}

async function views(c: Call, found: Found[]): Promise<MonitorView[]> {
  const items: DescribeItem[] = found.map((f) => ({ ref: monitorIdOf(f.group.name, f.rule), labels: routingLabels(f.rule), fingerprints: f.snap.alerts.filter((a) => a.state === 'firing').map((a) => a.fingerprint) }))
  const described = items.length > 0 ? ok(await c.notifier().describe(c.tenant, items)).results : []
  const byRef = new Map<string, DescribeResult>(described.map((d) => [d.ref, d]))
  return found.map((f) => monitorView(f.group, f.shard, f.snap, byRef.get(monitorIdOf(f.group.name, f.rule))))
}

const NEEDS_ATTENTION = new Set(['firing', 'pending', 'no_data', 'error'])

async function listMonitors(c: Call): Promise<Response> {
  const groups = await c.groups()
  const all = await views(c, alertingRules(groups))
  const filter = c.url.searchParams.get('filter') ?? 'all'
  if (!['all', 'attention', 'silenced'].includes(filter)) throw new ApiError(400, 'bad_request', 'filter must be all, attention or silenced')
  const monitors = all.filter((m) => (filter === 'attention' ? NEEDS_ATTENTION.has(m.state) : filter === 'silenced' ? m.silencedUntil !== null : true))
  const counts: Record<string, number> = { firing: 0, pending: 0, no_data: 0, error: 0, ok: 0, unknown: 0, warming: 0 }
  for (const m of all) counts[m.state] = (counts[m.state] ?? 0) + 1
  const evaluated = groups.map((g) => g.group.lastEvaluationMs).filter((t): t is number => t !== null)
  const watchdog = groups.find((g) => g.group.name === DEADMAN_GROUP)
  return json(200, {
    monitors,
    counts,
    total: all.length,
    lastEvaluationMs: evaluated.length > 0 ? Math.max(...evaluated) : null,
    watchdog: watchdog ? { lastEvaluationMs: watchdog.group.lastEvaluationMs, firing: watchdog.group.rules.some((r) => r.alerts.some((a) => a.state === 'firing')) } : null,
    nowMs: c.opts.now(),
  })
}

async function history(c: Call, id: string): Promise<Timeline> {
  const n = await c.shards()
  const parts = await mapLimit(Array.from({ length: n }, (_, i) => i), 4, async (i) => ok(await c.ruler(i).timeline(c.tenant, id)))
  const sent = ok(await c.notifier().notificationLog(c.tenant, id))
  return mergeTimelines([...parts, sent])
}

async function getMonitor(c: Call): Promise<Response> {
  const f = await findMonitor(c)
  const [view] = await views(c, [f])
  return json(200, { monitor: view, history: await history(c, (view as MonitorView).id), nowMs: c.opts.now() })
}

function newMonitorId(): string {
  return `mon_${[...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

/** The receivers a monitor can name. The webhook of the tenant's settings is always one, also before it is set. */
async function receiverNames(c: Call): Promise<string[]> {
  const cfg = ok(await c.notifier().getConfig(c.tenant))
  return [...new Set([CONTROL_RECEIVER, ...cfg.receivers.map((r) => r.name)])]
}

/** The default group for an interval: the first `monitors/<interval>[/<n>]` with room, or the one that already holds the monitor. */
function pickGroup(found: { group: GroupSnapshot }[], interval: string, id: string, prefix: GroupPrefix = 'monitors'): string {
  for (let n = 1; ; n++) {
    const name = defaultGroup(interval, n, prefix)
    const g = found.find((f) => f.group.name === name)?.group
    if (!g || g.rules.length < MONITOR_GROUP_CAP || g.rules.some((r) => r.rule.kind !== 'record' && r.rule.monitor?.id === id)) return name
  }
}

async function writeMonitor(c: Call, existing: Found | null): Promise<Response> {
  const body = await c.fields()
  const { dryRun } = c
  const now = c.opts.now()
  if (existing && !existing.rule.monitor) {
    throw new ApiError(409, 'not_a_monitor', 'this rule was saved without monitor metadata; save its group through /api/v1/monitors/groups to edit it as a monitor')
  }
  const meta: MonitorMeta = existing?.rule.monitor
    ? { ...existing.rule.monitor, updatedAt: now, updatedBy: c.by }
    : { id: newMonitorId(), owner: '', startInvestigation: false, condition: null, createdAt: now, createdBy: c.by, updatedAt: now, updatedBy: c.by }
  const planned = planMonitor(body, meta, await receiverNames(c))
  if (!planned.ok) throw invalid(planned.errors)
  const { rule, interval } = planned.plan
  // Written with `query` (a condition, or the series an anomaly monitor watches): errors on `expr` belong to `query`.
  const viaCondition = (rule.monitor?.condition !== null && rule.monitor?.condition !== undefined) || planned.plan.anomaly
  const groups = await c.groups()
  // An anomaly or SLO monitor goes in its own default group: a release that predates the kind,
  // during a rollback, then never rewrites a group holding them when a threshold monitor is edited.
  const prefix: GroupPrefix = planned.plan.slo ? 'slos' : planned.plan.anomaly ? 'anomalies' : 'monitors'
  const kindOf = (k: MonitorRule['kind']): GroupPrefix => (k === 'slo' ? 'slos' : k === 'anomaly' ? 'anomalies' : 'monitors')
  const sameInterval = existing !== null && parseDuration(interval) === existing.group.intervalMs && kindOf(existing.rule.kind) === prefix
  const group = planned.plan.group ?? (sameInterval ? (existing as Found).group.name : pickGroup(groups, interval, meta.id, prefix))
  if (group === DEADMAN_GROUP) throw invalid([{ path: 'group', message: 'group names starting with "viz:" are reserved', fix: 'Choose another name.' }])
  const size = groups.find((g) => g.group.name === group)?.group.rules.length ?? 0
  const adds = existing !== null && existing.group.name === group ? 0 : 1
  const placement = await place(c, new Map([[group, size + adds]]), dryRun)
  const shard = placement.get(group) ?? 0
  const saved = ok(await c.ruler(shard).saveRule(c.tenant, { name: group, interval }, rule, dryRun))
  if (saved.status === 'invalid') throw invalid(monitorPaths(saved.errors, saved.ruleIndex ?? 0, viaCondition))
  if (existing && existing.group.name !== group && !dryRun) {
    // The monitor changed group (a new interval): its `for` timers start again there.
    ok(await c.ruler(existing.shard).removeRule(c.tenant, existing.group.name, meta.id))
  }
  const savedRule = saved.groups[0]?.rules[saved.ruleIndex ?? 0]
  const out: Record<string, unknown> = {
    dryRun,
    id: meta.id,
    group,
    shard: String(shard),
    cost: savedRule?.cost ?? null,
    // An SLO monitor has no expression of its own: its SLI is in `slo`.
    expr: 'expr' in rule ? rule.expr : null,
    warnings: monitorPaths(saved.warnings, saved.ruleIndex ?? 0, viaCondition),
  }
  // An anomaly monitor: what its detector reads per tick and to warm up (design §7 classes).
  if (savedRule?.history) out.history = savedRule.history
  // An SLO monitor: what it reads per tick and to warm up.
  if (savedRule?.slo) out.sloHistory = savedRule.slo
  return json(existing || dryRun ? 200 : 201, out)
}

async function deleteMonitor(c: Call): Promise<Response> {
  const f = await findMonitor(c)
  const { dryRun } = c
  const id = monitorIdOf(f.group.name, f.rule)
  const r = ok(await c.ruler(f.shard).removeRule(c.tenant, f.group.name, id, dryRun))
  if (r.status === 'invalid') throw invalid(r.errors)
  if (!dryRun) await forget(c, [id])
  return json(200, { dryRun, deleted: r.removed, id, firingAlertsResolved: f.snap.alerts.filter((a) => a.state === 'firing').length })
}

/** Delete the history of monitors that no longer exist. */
async function forget(c: Call, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const n = await c.shards()
  await mapLimit(Array.from({ length: n }, (_, i) => i), 4, async (i) => ok(await c.ruler(i).dropTimelines(c.tenant, ids)))
  ok(await c.notifier().dropLogs(c.tenant, ids))
}

/** The monitor's firing alerts, or the one named in the body. Pending alerts have not reached the notifier and cannot be acted on. */
async function targetAlerts(c: Call, body: unknown): Promise<{ id: string; fingerprints: string[] }> {
  const f = await findMonitor(c)
  const firing = f.snap.alerts.filter((a) => a.state === 'firing').map((a) => a.fingerprint)
  const one = (body as { fingerprint?: unknown } | null)?.fingerprint
  if (one !== undefined) {
    if (typeof one !== 'string' || !firing.includes(one)) throw new ApiError(404, 'not_found', 'the monitor has no firing alert with that fingerprint')
    return { id: monitorIdOf(f.group.name, f.rule), fingerprints: [one] }
  }
  return { id: monitorIdOf(f.group.name, f.rule), fingerprints: firing }
}

async function acknowledge(c: Call, on: boolean): Promise<Response> {
  const body = await c.fields()
  const { dryRun } = c
  const t = await targetAlerts(c, body)
  const r = ok(on ? await c.notifier().acknowledge(c.tenant, t.fingerprints, c.by, dryRun) : await c.notifier().unacknowledge(c.tenant, t.fingerprints, c.by, dryRun))
  return json(200, { dryRun, id: t.id, [on ? 'acknowledged' : 'unacknowledged']: r.applied, notYetHandedOff: r.skipped, by: c.by, at: c.opts.now() })
}

async function silence(c: Call): Promise<Response> {
  const body = (await c.fields()) as { duration?: unknown; comment?: unknown }
  const { dryRun } = c
  const ms = typeof body.duration === 'string' ? parseDuration(body.duration) : null
  if (ms === null || ms <= 0) throw invalid([{ path: 'duration', message: body.duration === undefined ? 'duration is required' : 'duration must be a time with its unit, longer than zero', fix: 'Give how long to silence the alert, e.g. "15m", "1h" or "4h".' }])
  if (body.comment !== undefined && (typeof body.comment !== 'string' || body.comment.length > 4096)) throw invalid([{ path: 'comment', message: 'comment must be a string of at most 4096 characters', fix: 'Shorten it.' }])
  const t = await targetAlerts(c, body)
  const comment = typeof body.comment === 'string' && body.comment !== '' ? body.comment : `Silenced from monitor ${t.id}`
  const r = ok(await c.notifier().silenceAlerts(c.tenant, t.fingerprints, ms, c.by, comment, dryRun))
  if (r.status === 'invalid') throw invalid(r.errors)
  return json(200, {
    dryRun, id: t.id, silences: r.silences, silenced: r.applied, notYetHandedOff: r.skipped,
    // The token undoes exactly this call while the window is open. It is returned once, here.
    undoToken: r.undoToken === '' ? null : r.undoToken, undoUntil: r.undoToken === '' && !dryRun ? null : r.undoUntil,
  })
}

async function undoSilence(c: Call): Promise<Response> {
  const body = (await c.fields()) as { undoToken?: unknown }
  const { dryRun } = c
  if (typeof body.undoToken !== 'string' || body.undoToken === '') throw invalid([{ path: 'undoToken', message: 'undoToken is required', fix: 'Send the token the silence call returned.' }])
  const r = ok(await c.notifier().undoSilence(c.tenant, body.undoToken, c.by, dryRun))
  if (r.status === 'not_found') throw notFound('undo token')
  if (r.status === 'expired') throw new ApiError(410, 'undo_expired', `the undo window closed at ${rfc3339(r.undoUntil)}; expire the silence instead`)
  return json(200, { dryRun, removed: r.removed })
}

async function listSilences(c: Call): Promise<Response> {
  return json(200, { silences: ok(await c.notifier().listSilences(c.tenant)).silences, nowMs: c.opts.now() })
}

async function expireSilence(c: Call): Promise<Response> {
  const { dryRun } = c
  const r = ok(await c.notifier().expireSilence(c.tenant, c.params.silenceId as string, c.by, dryRun))
  if (r.status === 'not_found') throw notFound('silence')
  return json(200, { dryRun, expired: c.params.silenceId })
}

// ───────────────────────────── groups and rule files ─────────────────────────────

async function fullSpecs(c: Call): Promise<{ spec: RuleGroup; shard: string }[]> {
  const n = await c.shards()
  const lists = await mapLimit(Array.from({ length: n }, (_, i) => i), 4, async (i) => ok(await c.ruler(i).listGroups(c.tenant)).groups.map((spec: RuleGroup) => ({ spec, shard: String(i) })))
  const seen = new Map<string, { spec: RuleGroup; shard: string }>()
  for (const g of lists.flat()) {
    if (g.spec.name === DEADMAN_GROUP) continue
    if (!seen.has(g.spec.name) || String(shardOf(g.spec.name, n)) === g.shard) seen.set(g.spec.name, g)
  }
  return [...seen.values()].sort((a, b) => (a.spec.name < b.spec.name ? -1 : 1))
}

async function listGroups(c: Call): Promise<Response> {
  const all = await fullSpecs(c)
  const doc = ruleFileDocument(all.map((g) => g.spec), { extensions: true }).file
  return json(200, { groups: doc.groups.map((g, i) => ({ ...g, shard: (all[i] as { shard: string }).shard })) })
}

async function existingMonitors(c: Call): Promise<Map<string, MonitorRule>> {
  const out = new Map<string, MonitorRule>()
  for (const f of alertingRules(await c.groups())) if (f.rule.monitor) out.set(f.rule.monitor.id, f.rule)
  return out
}

async function putGroup(c: Call): Promise<Response> {
  const group = await c.fields()
  const name = c.params.name as string
  if (group.name !== undefined && group.name !== name) throw invalid([{ path: 'name', message: 'the group name in the body differs from the one in the path', fix: 'Remove "name" from the body, or make the two agree.' }])
  const file = { groups: [{ ...group, name }] }
  adoptMonitors(file, await existingMonitors(c), c.by, c.opts.now())
  return json(200, await saveDocument(c, file, c.dryRun))
}

async function deleteGroup(c: Call): Promise<Response> {
  const name = c.params.name as string
  const { dryRun } = c
  if (name === DEADMAN_GROUP) throw new ApiError(409, 'reserved', 'the built-in watchdog group cannot be deleted; turn it off in the ruler config')
  const held = (await c.groups()).filter((g) => g.group.name === name)
  if (held.length === 0) throw notFound(`group ${name}`)
  const ids = held.flatMap((g) => g.group.rules.flatMap((r) => (r.rule.kind !== 'record' && r.rule.monitor ? [r.rule.monitor.id] : [])))
  if (!dryRun) {
    for (const g of (await c.locations()).filter((x) => x.name === name)) ok(await c.ruler(g.shard).deleteGroup(c.tenant, name))
    await forget(c, ids)
  }
  return json(200, { dryRun, deleted: name, monitors: ids.length })
}

async function importFile(c: Call): Promise<Response> {
  let file: unknown
  if (c.sendsJson()) file = await c.fields()
  else {
    const parsed = importRuleFile(await c.text())
    if (!parsed.ok) throw invalid(parsed.errors)
    file = parsed.file
  }
  adoptMonitors(file, await existingMonitors(c), c.by, c.opts.now())
  return json(200, await saveDocument(c, file, c.dryRun))
}

async function exportFile(c: Call): Promise<Response> {
  const ext = c.url.searchParams.get('extensions')
  const out = exportRuleFile((await fullSpecs(c)).map((g) => g.spec), { extensions: ext === null ? true : ext === 'true' || ext === '1' })
  const note = out.dropped.length > 0 ? [`Left out because Prometheus has no such field (${out.dropped.length}):`, ...out.dropped.map((d) => `  ${d}`)].map(yamlComment).join('') : ''
  return new Response(note + out.yaml, { status: 200, headers: { 'content-type': 'application/yaml; charset=utf-8', 'x-viz-dropped-fields': String(out.dropped.length) } })
}

async function backtest(c: Call): Promise<Response> {
  const body = (await c.object()) as { monitor?: unknown; rule?: unknown; fromMs?: unknown; toMs?: unknown; step?: unknown; interval?: unknown }
  let rule = body.rule
  let interval = typeof body.interval === 'string' ? body.interval : undefined
  if (body.monitor !== undefined) {
    const planned = planMonitor(body.monitor, { id: 'mon_0000000000000000', owner: '', startInvestigation: false, condition: null, createdAt: 0, createdBy: c.by, updatedAt: 0, updatedBy: c.by }, await receiverNames(c))
    if (!planned.ok) throw invalid(planned.errors.map((e) => ({ ...e, path: `monitor.${e.path}` })))
    rule = planned.plan.rule
    interval ??= planned.plan.interval
  } else if (rule === undefined) {
    throw invalid([{ path: 'monitor', message: 'give "monitor" (a monitor document) or "rule" (an alerting rule)', fix: 'Send the monitor you are about to save.' }])
  }
  const stepMs = typeof body.step === 'string' ? parseDuration(body.step) : null
  const intervalMs = interval === undefined ? undefined : (parseDuration(interval) ?? undefined)
  if (stepMs === null) throw invalid([{ path: 'step', message: 'step is required', fix: 'Give the resolution as a duration, e.g. "1m"; the monitor\'s interval is the most faithful choice (and the only one for anomaly and SLO monitors).' }])
  return backtestAnswer(ok(await c.ruler(0).backtest(c.tenant, rule, body.fromMs as number, body.toMs as number, stepMs, intervalMs)))
}

function backtestAnswer(r: Exclude<Awaited<ReturnType<RulerStub['backtest']>>, { status: 'wrong_tenant' } | { status: 'schema_too_new' }>): Response {
  if (r.status === 'invalid') throw invalid(r.errors)
  if (r.status === 'failed') throw new ApiError(502, 'evaluation_failed', r.error)
  // Refused, whole: the read is over the backtest budget (or its cost is unknown), or the CPU model's projection is over its budget.
  if (r.status === 'over_budget') return json(422, { error: { code: 'over_budget', message: r.message }, exceeded: r.exceeded ?? null, plan: r.plan, budget: r.budget, memory: r.memory ?? null, cpu: r.cpu ?? null })
  const { status: _s, ...result } = r
  return json(200, result)
}

/**
 * A saved monitor over a past range: its rule as stored, at its group's interval (the step, unless
 * an alerting rule is given another). The monitor is found among the caller's own groups only.
 */
async function backtestMonitor(c: Call): Promise<Response> {
  const f = await findMonitor(c)
  const body = (await c.object()) as { fromMs?: unknown; toMs?: unknown; step?: unknown }
  const stepMs = typeof body.step === 'string' ? parseDuration(body.step) : body.step === undefined ? f.group.intervalMs : null
  if (stepMs === null) throw invalid([{ path: 'step', message: 'step must be a duration', fix: 'Leave it out for the monitor\'s interval, or give e.g. "5m" (alerting monitors only).' }])
  const entry = f.rule.kind === 'slo' ? sloEntry(f.rule) : (ruleFileDocument([{ name: f.group.name, intervalMs: f.group.intervalMs, queryOffsetMs: 0, limit: 0, rules: f.rule.kind === 'alert' ? [f.rule] : [], anomalyRules: f.rule.kind === 'anomaly' ? [f.rule] : undefined }], { extensions: true }).file.groups[0]!.rules as Record<string, unknown>[])[0]!
  // The backtest saves nothing, and a monitor block would only be checked: leave it out.
  delete entry.monitor
  return backtestAnswer(ok(await c.ruler(f.shard).backtest(c.tenant, entry, body.fromMs as number, body.toMs as number, stepMs, f.group.intervalMs)))
}

/**
 * What each detector is for, its defaults and the evidence behind them (anomaly/README.md: NAB held
 * out, SMD with every parameter frozen on NAB; design D33). The same text is in openapi.json and
 * ruler/README.md; this is the copy the code uses.
 */
async function detectors(_c: Call): Promise<Response> {
  return json(200, {
    default: DEFAULT_DETECTOR,
    defaultForPage: DEFAULT_PAGE_DETECTOR,
    monitorDefaults: { ...ANOMALY_MONITOR_DEFAULTS, severity: 'ticket' },
    detectors: Object.values(DETECTOR_GUIDE),
    source: 'Numenta Anomaly Benchmark, held-out protocol: parameters chosen on one half of the files, scored on the other; then the Server Machine Dataset (SMD), with every parameter frozen on NAB before it was fetched (anomaly/README.md). Each evidence line says which: held_out, confirmed or not_confirmed on SMD, or post_hoc (chosen or scored after seeing results). Not measured on viz\'s own data.',
  })
}

async function getNotifier(c: Call): Promise<Response> {
  const r = ok(await c.notifier().getConfig(c.tenant))
  return json(200, { config: r.config, receivers: r.receivers, problems: r.problems ?? [] })
}

/** Monitors that name a receiver which is not, or no longer, there: their alerts go through the routes like all others, and somebody should know. */
async function unheard(c: Call, receivers: string[]): Promise<ValidationError[]> {
  const gone = new Map<string, string[]>()
  for (const { rule } of alertingRules(await c.groups())) {
    const name = rule.labels[RECEIVER_LABEL]
    if (name !== undefined && name !== CONTROL_RECEIVER && !receivers.includes(name)) gone.set(name, [...(gone.get(name) ?? []), rule.name])
  }
  return [...gone].map(([name, monitors]) => ({
    path: 'receivers',
    message: `there is no receiver "${name}", and ${monitors.length === 1 ? 'a monitor names' : `${monitors.length} monitors name`} it in "notify": ${monitors.slice(0, 10).join(', ')}${monitors.length > 10 ? ', …' : ''}`,
    fix: 'Their alerts go where the routes send them. Define the receiver, or change "notify" of these monitors.',
  }))
}

async function deleteNotifier(c: Call): Promise<Response> {
  const { receivers } = ok(await c.notifier().clearConfig(c.tenant, c.dryRun))
  return json(200, { dryRun: c.dryRun, receivers, warnings: await unheard(c, []) })
}

async function putNotifier(c: Call): Promise<Response> {
  const config = await c.fields()
  if (c.dryRun) {
    // The notifier's own answer: only it knows what an address in its shown form stands for.
    const r = ok(await c.notifier().checkConfig(c.tenant, config))
    if (r.status === 'invalid') throw invalid(r.errors)
    const names = r.receivers.map((x) => x.name)
    return json(200, { dryRun: true, receivers: names, warnings: [...(await unheard(c, names)), ...(r.notes ?? [])] })
  }
  const r = ok(await c.notifier().setConfig(c.tenant, config))
  if (r.status === 'invalid') throw invalid(r.errors)
  const now = ok(await c.notifier().getConfig(c.tenant))
  return json(200, { dryRun: false, receivers: now.receivers, warnings: [...(await unheard(c, now.receivers.map((x) => x.name))), ...(now.notes ?? [])] })
}

// ───────────────────────────── Prometheus-compatible, read-only ─────────────────────────────

/** Go's `strconv.FormatFloat(v, 'e', -1, 64)`, which is how Prometheus prints an alert's value. */
export function promFloat(v: number): string {
  if (Number.isNaN(v)) return 'NaN'
  if (v === Infinity) return '+Inf'
  if (v === -Infinity) return '-Inf'
  return v.toExponential().replace(/e([+-])(\d)$/, 'e$10$2')
}

/**
 * A time as Go's encoding/json prints a `time.Time`: RFC 3339 with the fraction's trailing
 * zeros dropped (`...:05Z`, `...:05.12Z`), in UTC. Prometheus' API structs hold `time.Time`,
 * so this is the exact text Prometheus would send for the same instant.
 */
export function goTime(ms: number): string {
  return rfc3339(ms).replace(/\.?0+Z$/, 'Z')
}

const promTime = (ms: number | null): string => (ms === null ? ZERO_TIME : goTime(ms))

class PromError extends Error {
  constructor(
    readonly status: number,
    readonly errorType: string,
    message: string,
  ) {
    super(message)
  }
}

function promAlerts(snap: RuleSnapshot): Record<string, unknown>[] {
  return snap.alerts
    .filter((a) => a.state !== 'inactive')
    .map((a) => {
      const out: Record<string, unknown> = { labels: a.labels, annotations: a.annotations, state: a.state, activeAt: goTime(a.activeAt) }
      if (a.keepFiringSince !== null) out.keepFiringSince = goTime(a.keepFiringSince)
      out.value = promFloat(a.value)
      return out
    })
}

const fileOf = (shard: string): string => `shard-${shard}`

async function promRules(c: Call): Promise<Response> {
  const q = c.url.searchParams
  const type = (q.get('type') ?? '').toLowerCase()
  if (type !== '' && type !== 'alert' && type !== 'record') throw new PromError(400, 'bad_data', `invalid parameter "type": not supported value "${type}"`)
  const flag = (q.get('exclude_alerts') ?? '').toLowerCase()
  if (!['', 'true', 'false', '1', '0', 't', 'f'].includes(flag)) throw new PromError(400, 'bad_data', 'invalid parameter "exclude_alerts": not a boolean')
  const excludeAlerts = ['true', '1', 't'].includes(flag)
  if (q.getAll('match[]').length > 0) throw new PromError(400, 'bad_data', 'invalid parameter "match[]": label selectors on rules are not supported by viz; filter with rule_name[] or rule_group[]')
  const names = new Set(q.getAll('rule_name[]'))
  const groupNames = new Set(q.getAll('rule_group[]'))
  const files = new Set(q.getAll('file[]'))
  const limitText = q.get('group_limit')
  const nextToken = q.get('group_next_token') ?? ''
  let maxGroups = 0
  if (limitText !== null && limitText !== '') {
    maxGroups = Number(limitText)
    if (!Number.isInteger(maxGroups) || maxGroups <= 0) throw new PromError(400, 'bad_data', 'invalid parameter "group_limit": must be a positive integer')
  }
  if (nextToken !== '' && maxGroups === 0) throw new PromError(400, 'bad_data', 'invalid parameter "group_limit": must be set when group_next_token is given')
  const token = (file: string, name: string) => [...new TextEncoder().encode(`${file};${name}`)].map((b) => b.toString(16).padStart(2, '0')).join('')

  const out: Record<string, unknown>[] = []
  let groupNextToken: string | undefined
  let found = nextToken === ''
  for (const { shard, group } of await c.groups()) {
    const file = fileOf(shard)
    if (!found) {
      if (token(file, group.name) !== nextToken) continue
      found = true
    }
    if (groupNames.size > 0 && !groupNames.has(group.name)) continue
    if (files.size > 0 && !files.has(file)) continue
    const rules: Record<string, unknown>[] = []
    for (const snap of group.rules) {
      const r = snap.rule
      if (names.size > 0 && !names.has(r.name)) continue
      const tail: Record<string, unknown> = { health: snap.health }
      if (snap.lastError !== null && snap.lastError !== '') tail.lastError = snap.lastError
      tail.evaluationTime = (snap.lastDurationMs ?? 0) / 1000
      tail.lastEvaluation = promTime(snap.lastEvaluationMs)
      // An anomaly rule is an alerting rule to Prometheus' API: its query is the watched expression.
      if (r.kind !== 'record') {
        if (type === 'record') continue
        const states = snap.alerts.map((a) => a.state)
        rules.push({
          state: states.includes('firing') ? 'firing' : states.includes('pending') ? 'pending' : 'inactive',
          name: r.name,
          query: r.expr,
          duration: r.forMs / 1000,
          keepFiringFor: r.keepFiringForMs / 1000,
          labels: r.labels,
          annotations: r.annotations,
          alerts: excludeAlerts ? null : promAlerts(snap),
          ...tail,
          type: 'alerting',
        })
      } else {
        if (type === 'alert') continue
        rules.push({ name: r.name, query: r.expr, labels: r.labels, ...tail, type: 'recording' })
      }
    }
    // "If the rule group response has no rules, skip it": every rule was filtered out.
    if (rules.length === 0) continue
    if (maxGroups > 0 && out.length === maxGroups) {
      groupNextToken = token(file, group.name)
      break
    }
    out.push({ name: group.name, file, rules, interval: group.intervalMs / 1000, limit: group.limit, evaluationTime: (group.lastDurationMs ?? 0) / 1000, lastEvaluation: promTime(group.lastEvaluationMs) })
  }
  if (!found) throw new PromError(400, 'bad_data', `invalid parameter "group_next_token": invalid group_next_token '${nextToken}'. were rule groups changed?`)
  const data: Record<string, unknown> = { groups: out }
  if (groupNextToken !== undefined) data.groupNextToken = groupNextToken
  return json(200, { status: 'success', data })
}

async function promAlertsRoute(c: Call): Promise<Response> {
  const alerts: Record<string, unknown>[] = []
  for (const { group } of await c.groups()) for (const snap of group.rules) if (snap.rule.kind !== 'record') alerts.push(...promAlerts(snap))
  return json(200, { status: 'success', data: { alerts } })
}

// ───────────────────────────── routing ─────────────────────────────

export interface RouteDef {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  /** OpenAPI path template. */
  path: string
  scope: Scope
  /** A write: `dryRun` is read for it (`dryRunOf`) before its handler runs. */
  dryRun: boolean
  /** Answers in Prometheus' envelope, errors included. */
  prometheus: boolean
  handler: (c: Call) => Promise<Response>
}

/** A route is a write unless it reads or takes a read scope (the backtests), so a new one cannot be left without a dry run by oversight. */
const route = (method: RouteDef['method'], path: string, scope: Scope, handler: RouteDef['handler'], prometheus = false): RouteDef => ({ method, path, scope, dryRun: method !== 'GET' && scope !== 'monitors:read', prometheus, handler })

/** Literal paths come before the `{id}` paths they would otherwise be swallowed by. */
export const ROUTES: RouteDef[] = [
  route('GET', '/api/v1/rules', 'monitors:read', promRules, true),
  route('GET', '/api/v1/alerts', 'monitors:read', promAlertsRoute, true),
  route('GET', '/api/v1/monitors', 'monitors:read', listMonitors),
  route('POST', '/api/v1/monitors', 'monitors:write', (c) => writeMonitor(c, null)),
  route('GET', '/api/v1/monitors/groups', 'monitors:read', listGroups),
  route('PUT', '/api/v1/monitors/groups/{name}', 'monitors:write', putGroup),
  route('DELETE', '/api/v1/monitors/groups/{name}', 'monitors:write', deleteGroup),
  route('GET', '/api/v1/monitors/rulefile', 'monitors:read', exportFile),
  route('POST', '/api/v1/monitors/rulefile', 'monitors:write', importFile),
  route('POST', '/api/v1/monitors/backtest', 'monitors:read', backtest),
  route('GET', '/api/v1/monitors/detectors', 'monitors:read', detectors),
  route('GET', '/api/v1/monitors/notifier', 'monitors:read', getNotifier),
  route('PUT', '/api/v1/monitors/notifier', 'monitors:write', putNotifier),
  route('DELETE', '/api/v1/monitors/notifier', 'monitors:write', deleteNotifier),
  route('GET', '/api/v1/monitors/silences', 'monitors:read', listSilences),
  route('POST', '/api/v1/monitors/silences/undo', 'monitors:ack', undoSilence),
  route('DELETE', '/api/v1/monitors/silences/{silenceId}', 'monitors:ack', expireSilence),
  route('GET', '/api/v1/monitors/{id}', 'monitors:read', getMonitor),
  route('PUT', '/api/v1/monitors/{id}', 'monitors:write', async (c) => writeMonitor(c, await findMonitor(c))),
  route('DELETE', '/api/v1/monitors/{id}', 'monitors:write', deleteMonitor),
  route('POST', '/api/v1/monitors/{id}/acknowledge', 'monitors:ack', (c) => acknowledge(c, true)),
  route('POST', '/api/v1/monitors/{id}/unacknowledge', 'monitors:ack', (c) => acknowledge(c, false)),
  route('POST', '/api/v1/monitors/{id}/silence', 'monitors:ack', silence),
  route('POST', '/api/v1/monitors/{id}/backtest', 'monitors:read', backtestMonitor),
]

const RESERVED = new Set(['groups', 'rulefile', 'backtest', 'notifier', 'silences', 'detectors'])
const ID_RE = /^(mon|r)_[0-9a-f]{16}$/

function match(def: RouteDef, segments: string[]): Record<string, string> | null {
  const want = def.path.split('/').slice(1)
  if (want.length !== segments.length) return null
  const params: Record<string, string> = {}
  for (let i = 0; i < want.length; i++) {
    const w = want[i] as string
    const s = segments[i] as string
    if (w.startsWith('{')) {
      let value: string
      try {
        value = decodeURIComponent(s)
      } catch {
        return null
      }
      if (value === '') return null
      const name = w.slice(1, -1)
      if (name === 'id' && (RESERVED.has(value) || !ID_RE.test(value))) return null
      params[name] = value
    } else if (w !== s) return null
  }
  return params
}

/**
 * One line for a failure nobody planned for: the caller reads only "internal error", so this is
 * all there is to find it by. It says which route (its template, not the path), what kind of error
 * and where in the code it was thrown. It leaves the message out, because one can quote a rule, a
 * label or a request; only the runtime's own (a lost connection, an object that was reset or is
 * overloaded, which it marks) and this file's constants are printed.
 */
function logUnexpected(route: string, e: unknown): void {
  const err = e as { name?: unknown; message?: unknown; stack?: unknown; retryable?: unknown; overloaded?: unknown; durableObjectReset?: unknown } | null
  const known = e instanceof ApiError || err?.retryable === true || err?.overloaded === true || err?.durableObjectReset === true
  // The stack starts with the message, which can itself hold a line that looks like a frame.
  const at = typeof err?.stack === 'string' ? err.stack.replace(String(err.message), '').split('\n').filter((l) => /^\s+at /.test(l)).slice(0, 3).map((l) => l.trim()) : []
  console.error(`ruler: unexpected failure in ${route}: ${[typeof err?.name === 'string' ? err.name : typeof e, ...(known ? [String(err?.message)] : []), ...at].join(' | ')}`)
}

function errorResponse(e: unknown, prometheus: boolean, route: string): Response {
  if (e instanceof PromError) return json(e.status, { status: 'error', errorType: e.errorType, error: e.message })
  let status = 500
  let code = 'internal'
  let message = 'internal error'
  let headers: Record<string, string> = {}
  let problems: ValidationError[] | undefined
  if (e instanceof HttpError) {
    status = e.status
    code = e.status === 401 ? 'unauthorized' : e.status === 403 ? 'forbidden' : 'bad_request'
    message = e.message
    headers = e.headers
  } else if (e instanceof ApiError) {
    ;({ status, code, message, problems, headers } = e)
  } else if (e instanceof Error && e.message.startsWith('schema_too_new')) {
    // Thrown by an object whose results have no status union (the registry), across RPC.
    ;({ status, code, message, headers } = schemaTooNew(SCHEMA_RETRY_AFTER_MS))
  }
  if (status === 500) logUnexpected(route, e)
  if (prometheus) {
    const errorType = status === 400 || status === 422 ? 'bad_data' : status === 404 ? 'not_found' : status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : status === 503 ? 'unavailable' : 'internal'
    return json(status, { status: 'error', errorType, error: message }, headers)
  }
  return json(status, problems ? { error: { code, message }, problems } : { error: { code, message } }, headers)
}

export function createApi(options: ApiOptions = {}) {
  const opts: Required<ApiOptions> = { placement: options.placement ?? DEFAULT_PLACEMENT, now: options.now ?? (() => Date.now()) }
  const answer = async (req: Request, env: ApiEnv): Promise<Response> => {
    const url = new URL(req.url)
    const segments = url.pathname.split('/').slice(1)
    const prometheus = url.pathname === '/api/v1/rules' || url.pathname === '/api/v1/alerts'
    let def: RouteDef | undefined
    let params: Record<string, string> = {}
    let pathKnown = false
    for (const d of ROUTES) {
      const p = match(d, segments)
      if (!p) continue
      pathKnown = true
      if (d.method === req.method) {
        def = d
        params = p
        break
      }
    }
    try {
      if (!def) {
        if (pathKnown) throw new ApiError(405, 'method_not_allowed', `${req.method} is not supported on this path`)
        throw new ApiError(404, 'not_found', 'no such route')
      }
      // Who is asking, and for whom: both come from the key record.
      const principal = await authenticate(req, env.CONFIG, def.scope as never)
      const call = new Call(req, env, principal.tenant, `key:${principal.keyId}`, params, opts)
      if (def.dryRun) call.dryRun = dryRunOf(url.searchParams, def.handler === importFile && !call.sendsJson() ? {} : await call.object())
      return await def.handler(call)
    } catch (e) {
      return errorResponse(e, def?.prometheus ?? prometheus, def ? `${def.method} ${def.path}` : 'routing')
    }
  }
  return { fetch: async (req: Request, env: ApiEnv): Promise<Response> => privateAnswer(await answer(req, env)) }
}
