import { parseLimitCeilings } from '../../contracts/limits.mjs'
import { type PoolMap, shardName, signalPool, slotFor, tenantSlots, validBasePool } from '../../shard/src/pool'
import type { AppendResult, ReserveResult, ReservedBatch, Shard } from '../../shard/src/shard'
import { type Batch, type Collector, type PlannedBatch, buildBatches, moved } from './batch'
import { HttpError } from './errors'
import type { Limits } from './limits'

/**
 * Routing and append: rows → one or more `VZB1` batches per shard slot → `Shard.append`.
 *
 * The request is acknowledged only if every batch of every slot was appended. Anything
 * else is a retryable refusal of the whole request; batch fingerprints (SHA-256 of the
 * batch bytes) make the sender's full retry idempotent on the slots that had succeeded.
 *
 * A refusal for a full buffer or a rate stores nothing (D77; contracts/BATCH.md "What a refusal
 * stored"): a request of more than one batch first reserves room on every shard it routes to
 * (`Shard.reserve`, all at once) and appends, with the grants' tokens, only when every shard
 * granted it; a refusal there appends nothing and releases the other grants. Anything refused
 * after a batch of the request was stored is `unavailable`: a 503 that does not say so.
 */

export interface RouteEnv {
  SHARD: DurableObjectNamespace<Shard>
  CONFIG: KVNamespace
  DEFAULT_POOL?: string
  /**
   * The operator's ceilings on tenant limits (JSON object; one deployment-wide value, also
   * control's: deploy/workers.json `shared_vars`). Edge reads the two ingest rates from it (D85
   * review M-3; contracts/BATCH.md "Ingest byte rate").
   */
  LIMIT_CEILINGS?: string
}

/**
 * Spans and log records go to shards of their own (contracts/BATCH.md, "Streams per
 * signal"): the pool `{pool}/traces` or `{pool}/logs`, with the tenant's slots, spread and
 * epoch. Metrics use the pool itself.
 */
export type Signal = 'metrics' | 'traces' | 'logs'

/** The pool map a signal's batches are appended with. 503 if the derived name is not a valid pool name. */
export function signalMap(map: PoolMap, signal: Signal): PoolMap {
  if (signal === 'metrics') return map
  // One derivation for every component (shard/src/pool.ts `signalPool`).
  const derived = signalPool(map, signal)
  if (!derived) throw new HttpError(503, `the ${signal} pool name derived from ${map.pool} is not a valid pool name`, { 'Retry-After': '30' })
  return derived
}

/** What `appendAll` needs of a request's decoded rows: the metrics `Collector`, or a span or log collector. */
export interface Collected {
  readonly limits: Limits
  readonly nRows: number
  readonly nSeries: number
  /** Distinct routing keys, and the one of each series (entry, stream). */
  readonly routes: readonly string[]
  readonly routeOf: ArrayLike<number>
}

/** Batches per slot, planned, from the slot of each series. */
export type BuildBatches = (slotOfSeries: ArrayLike<number>, maxBatchBytes: number) => Map<number, PlannedBatch[]>

/** Series refused for the tenant's active-series limit. The rest of the request was appended. */
export interface Limited {
  /** The tenant's limit, and the share of it one shard enforces. */
  limit: number
  share: number
  /** Active series on the shard that refused (the largest, if several did). */
  current: number
  /** Distinct new series refused. */
  series: number
  /** The data points left out because they need one of them, and the samples those carried. */
  points: number
  rows: number
}

/** A request's batches, per slot of the map it was routed with: what a refused body's retry is checked against before it is decoded (D77). */
export interface Plan {
  pool: string
  epoch: number
  slots: [number, ReservedBatch[]][]
}

/** A request refused for the tenant's ingest byte rate of its signal (D85): the limit, and the share of it one shard enforces. */
export interface RateLimited {
  signal: 'traces' | 'logs'
  limit: number
  share: number
  slots: number
}

export type Outcome =
  | { status: 'ok'; rows: number; batches: number; limited?: Limited }
  /**
   * A tenant or shard buffer is full: 503 (D116). Or the tenant is over its ingest byte rate
   * (`rate`, D85): 429. Nothing of the request was stored (D77). `plan`: its batches, when known.
   */
  | { status: 'backpressure'; retryAfterMs: number; plan?: Plan; rate?: RateLimited }
  /**
   * A shard has more in flight than it takes (or cannot serve its storage): 503, which every sender
   * retries. `registering`: none has; a new stream's registration is under way (D61). The same answer in other words.
   */
  | { status: 'overloaded'; retryAfterMs: number; registering?: true }
  /** 503; part of the request may be stored, a full retry stores each batch once. */
  | { status: 'unavailable'; reason: string; retryAfterMs?: number }

/**
 * Every `AppendResult` status this code knows. Anything else (a newer shard's) is a failure
 * of the whole request, never counted as stored (contracts/COMPATIBILITY.md §3.2, design/UPGRADES.md §7).
 */
const KNOWN: ReadonlySet<string> = new Set(['ok', 'backpressure', 'stale_epoch', 'too_large', 'series_limit', 'invalid'])

/**
 * Shards that recently refused as overloaded, until when (this isolate's memory only; a
 * hint). A request whose every slot is in here is refused before its body is read or
 * decoded: it would be refused anyway, and the decode is the edge's largest cost.
 */
const hot = new Map<string, number>()

/**
 * Refuse before decoding: 503 with the shards' own Retry-After when every shard the tenant
 * may write to answered `overload` and its wait has not passed. Null otherwise.
 */
export async function refuseEarly(env: RouteEnv, tenant: string, now = Date.now(), signal: Signal = 'metrics'): Promise<{ status: 'overloaded'; retryAfterMs: number } | null> {
  if (hot.size === 0) return null
  const map = signalMap(await poolMap(env, tenant), signal)
  let until = Infinity
  for (const slot of tenantSlots(map, tenant)) {
    const t = hot.get(shardName(map, slot))
    if (t === undefined || t <= now) return null
    until = Math.min(until, t)
  }
  return { status: 'overloaded', retryAfterMs: until - now }
}

export function noteOverload(map: PoolMap, slot: number, retryAfterMs: number): void {
  if (hot.size >= MAX_CACHE) hot.clear()
  hot.set(shardName(map, slot), Date.now() + retryAfterMs)
}

const MAP_TTL_MS = 30_000
const MAX_CACHE = 10_000
const maps = new Map<string, { map: PoolMap; expires: number }>()

export function clearMapCache(): void {
  maps.clear()
  limits.clear()
  hot.clear()
}

/** Active series a tenant may have when `limits:<tenant>` says nothing. */
export const DEFAULT_ACTIVE_SERIES = 1_000_000

/**
 * The fields of `limits:<tenant>` that edge enforces (contracts/BATCH.md "Active series" and
 * "Ingest byte rate"). A rate is null when the record does not set it (not limited), or the
 * reason the stored value cannot be used.
 */
interface IngestLimits {
  activeSeries: number
  rates: Record<'traces' | 'logs', number | null | { invalid: string }>
}
const limits = new Map<string, { limits: IngestLimits; expires: number }>()

/** The record's field for each signal's ingest byte rate (D85). */
export const RATE_FIELD = { traces: 'trace_ingest_bytes_per_second', logs: 'log_ingest_bytes_per_second' } as const

/** A rate field's value: absent is null (not limited); anything but a positive safe integer cannot be used. */
function rateOf(record: Record<string, unknown> | null, field: string): number | null | { invalid: string } {
  const v = record?.[field]
  if (v === undefined) return null
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1) return v
  return { invalid: `${field} must be a positive integer` }
}

async function ingestLimits(env: RouteEnv, tenant: string): Promise<IngestLimits> {
  const now = Date.now()
  const hit = limits.get(tenant)
  if (hit && hit.expires > now) return hit.limits
  let activeSeries = DEFAULT_ACTIVE_SERIES
  let record: Record<string, unknown> | null = null
  let unreadable = false
  const stored = await env.CONFIG.get(`limits:${tenant}`)
  if (stored !== null) {
    try {
      const v: unknown = JSON.parse(stored)
      if (v && typeof v === 'object' && !Array.isArray(v)) record = v as Record<string, unknown>
      else unreadable = true
    } catch {
      unreadable = true
    }
    const version = record?.v === undefined ? 1 : record.v
    if (record && version !== 1) {
      // Written by a newer release (contracts/COMPATIBILITY.md §3.2): keep the last good
      // value, else refuse (503). Never fall back to a default that could loosen the limit.
      if (hit) return hit.limits
      throw new HttpError(503, `limits record version ${String(version)} is newer than this release reads`, { 'Retry-After': '30' })
    }
    const n = record?.active_series
    if (typeof n === 'number' && Number.isInteger(n) && n >= 0) activeSeries = n
  }
  // A record that cannot be read gives the active-series default, not "no limit"; for the rates,
  // whose default is no limit, it is a refusal of that signal's writes (D85), never a guess.
  const rates = unreadable
    ? { traces: { invalid: 'the limits record is not a JSON object' }, logs: { invalid: 'the limits record is not a JSON object' } }
    : { traces: rateOf(record, RATE_FIELD.traces), logs: rateOf(record, RATE_FIELD.logs) }
  const out: IngestLimits = { activeSeries, rates }
  if (limits.size >= MAX_CACHE) limits.clear()
  limits.set(tenant, { limits: out, expires: now + MAP_TTL_MS })
  return out
}

/**
 * The tenant's active-series limit: `limits:<tenant>` in KV = `{ "active_series": N }`,
 * else the default. A record that cannot be read gives the default, not "no limit".
 */
export async function activeSeriesLimit(env: RouteEnv, tenant: string): Promise<number> {
  return (await ingestLimits(env, tenant)).activeSeries
}

let ceilingsSeen: { text: string | undefined; rates: IngestLimits['rates'] } | null = null

/**
 * The deployment's ceilings on the two ingest rates (`LIMIT_CEILINGS`), parsed once per value by the
 * parser control and deploy share (contracts/limits.mjs; re-check M-6). A value it refuses refuses
 * both signals, never "no ceiling"; deploy/configure.mjs refuses such a value before a release.
 */
function rateCeilings(env: RouteEnv): IngestLimits['rates'] {
  const text = env.LIMIT_CEILINGS
  if (ceilingsSeen && ceilingsSeen.text === text) return ceilingsSeen.rates
  const parsed = parseLimitCeilings(text)
  const rates: IngestLimits['rates'] = parsed.ok
    ? { traces: parsed.ceilings[RATE_FIELD.traces] ?? null, logs: parsed.ceilings[RATE_FIELD.logs] ?? null }
    : { traces: { invalid: parsed.error }, logs: { invalid: parsed.error } }
  ceilingsSeen = { text, rates }
  return rates
}

/**
 * The tenant's ingest byte rate for spans or logs (D85; contracts/BATCH.md "Ingest byte rate"):
 * `limits:<tenant>`'s `trace_ingest_bytes_per_second` or `log_ingest_bytes_per_second`, capped by
 * the deployment's ceiling for it (`LIMIT_CEILINGS`); the ceiling when the record sets none, so a
 * ceiling holds for a tenant that never wrote its limits and for a value written before the
 * ceiling was lowered (review M-3); null only when neither sets one. A value this code cannot use,
 * in the record or the ceiling, refuses the signal's writes (503, retryable once it is fixed):
 * falling back to no limit would loosen it.
 */
export async function ingestRate(env: RouteEnv, tenant: string, signal: 'traces' | 'logs'): Promise<number | null> {
  const c = rateCeilings(env)[signal]
  if (c !== null && typeof c === 'object') throw new HttpError(503, `the deployment's LIMIT_CEILINGS cannot be used: ${c.invalid}`, { 'Retry-After': '30' })
  const r = (await ingestLimits(env, tenant)).rates[signal]
  if (r !== null && typeof r === 'object') throw new HttpError(503, `the tenant's limits record cannot be used: ${r.invalid}`, { 'Retry-After': '30' })
  if (r === null) return c
  return c === null ? r : Math.min(r, c)
}

/**
 * One shard's share of the tenant's limit. Series are spread over the tenant's slots by
 * sender (`job`, `instance`), so the limit is divided evenly among them, rounded up. A
 * tenant whose senders are unevenly spread reaches a shard's share before the whole limit;
 * the sum over its shards never exceeds the limit by more than one series per slot.
 */
export const shardShare = (limit: number, map: PoolMap, tenant: string): number => Math.ceil(limit / tenantSlots(map, tenant).length)

/** One shard's share of the tenant's ingest byte rate (D85): as `shardShare`, over the tenant's slots of the signal's pool. */
export const rateShare = (limit: number, map: PoolMap, tenant: string): number => shardShare(limit, map, tenant)

/**
 * Whether a pool may be the base pool of a map is `validBasePool` (shard/src/pool.ts): one function
 * for this reader and for control, which writes the maps (D66), so control never publishes a map
 * this code refuses. Re-exported for the readers that imported it from here.
 */
export { validBasePool }

/** A pool map of a version this code does not read. */
const NEWER_MAP = Symbol('newer pool map')

function parseMap(v: unknown): PoolMap | null | typeof NEWER_MAP {
  if (!v || typeof v !== 'object') return null
  const m = v as Record<string, unknown>
  // contracts/COMPATIBILITY.md §3.2: never route on a guess.
  if (m.v !== undefined && m.v !== 1) return NEWER_MAP
  const int = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x)
  // contracts/TABLES.md: only pool names whose shards' key encoding is one-to-one; and
  // contracts/BATCH.md: no base pool ending in `/traces` or `/logs`.
  if (!validBasePool(m.pool)) return null
  if (!int(m.slots) || m.slots < 1 || m.slots > 4096) return null
  if (!int(m.spread) || m.spread < 1) return null
  if (!int(m.epoch) || m.epoch < 0) return null
  return { pool: m.pool, slots: m.slots, spread: m.spread, epoch: m.epoch }
}

/** A pool map this code routes with, from a value given or stored; null for any other, one of a newer version included. */
export function mapOf(v: unknown): PoolMap | null {
  const map = parseMap(v)
  return map === NEWER_MAP ? null : map
}

/** The shared pool (`DEFAULT_POOL`), where a tenant without a map of its own is routed; null when it is unset or cannot be used. */
export function defaultMap(env: Pick<RouteEnv, 'DEFAULT_POOL'>): PoolMap | null {
  if (!env.DEFAULT_POOL) return null
  try {
    return mapOf(JSON.parse(env.DEFAULT_POOL))
  } catch {
    return null
  }
}

/** The tenant's pool map: `pool:<tenant>` in KV, else the default shared pool. */
export async function poolMap(env: RouteEnv, tenant: string, refresh = false): Promise<PoolMap> {
  const now = Date.now()
  const hit = maps.get(tenant)
  if (!refresh && hit && hit.expires > now) return hit.map
  const stored = await env.CONFIG.get(`pool:${tenant}`)
  let map: PoolMap | null = null
  if (stored !== null) {
    // A tenant with a map of its own must never fall through to the shared pool: that
    // would send its rows to shards its readers do not look at.
    let parsed: PoolMap | null | typeof NEWER_MAP = null
    try {
      parsed = parseMap(JSON.parse(stored))
    } catch {
      parsed = null
    }
    if (parsed === NEWER_MAP) {
      if (hit) return hit.map // the last good map of this tenant
      throw new HttpError(503, 'shard pool map is of a newer version than this release reads', { 'Retry-After': '30' })
    }
    map = parsed
    if (!map) throw new HttpError(503, 'shard pool map is invalid', { 'Retry-After': '30' })
  } else map = defaultMap(env)
  if (!map) throw new HttpError(503, 'no shard pool is configured', { 'Retry-After': '30' })
  if (maps.size >= MAX_CACHE) maps.clear()
  maps.set(tenant, { map, expires: now + MAP_TTL_MS })
  return map
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  let s = ''
  for (let i = 0; i < d.length; i++) s += (d[i]! < 16 ? '0' : '') + d[i]!.toString(16)
  return s
}

/**
 * What became of one slot's batches: `settled`, each is stored or, at the active-series limit, what is
 * left of it is; `moving`, a batch met that limit every time it was sent; or the first refusal.
 */
type SlotResult = Exclude<AppendResult, { status: 'ok' | 'series_limit' }> | { status: 'settled' | 'moving' | 'error' }

/** Shards that a request appends to at once, each with a batch in memory. A request can have no more connections open. */
const AT_ONCE = 6
/** How often a batch is sent that meets the active-series limit (contracts/BATCH.md, "Active series"). */
const MAX_SENDS = 5

/** The batches of one slot, in the order they are sent. */
interface SlotBatches {
  slot: number
  planned: PlannedBatch[]
  /** What the shard is asked for room for. */
  ids: ReservedBatch[]
  /** Those of them that are kept as they were made for their fingerprints. */
  kept: (Batch | undefined)[]
}

/** What the shards refused of one attempt for the active-series limit. */
interface Refused {
  series: Set<bigint>
  points: number
  rows: number
  current: number
}

/** Give a batch's memory back now that it is sent. Left to the garbage collector, a large request's pile up. */
const discard = (b: Batch): void => void moved(b.bytes, 0)

/**
 * The fingerprint and the size of every batch. Each is made for that, and made again when it is sent unless
 * it is kept: all of a request's are if they are no more than are in memory anyway while it is appended,
 * as an ordinary one's are, else those that are sent first. Together they can be several times what the
 * request decoded into (edge/README.md, "Memory per request").
 */
async function identify(bySlot: Map<number, PlannedBatch[]>): Promise<SlotBatches[]> {
  const out: SlotBatches[] = []
  let batches = 0
  for (const planned of bySlot.values()) batches += planned.length
  for (const [slot, planned] of bySlot) {
    const s: SlotBatches = { slot, planned, ids: [], kept: [] }
    for (const p of planned) {
      const b = p.make()
      s.ids.push({ fingerprint: await sha256Hex(b.bytes), bytes: b.bytes.byteLength })
      if (batches <= AT_ONCE || (out.length < AT_ONCE && s.ids.length === 1)) s.kept.push(b)
      else discard(b)
    }
    out.push(s)
  }
  return out
}

/** `Promise.all(items.map(run))` with at most `AT_ONCE` begun and not ended. */
async function atOnce<T, R>(items: readonly T[], run: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const lane = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      out[i] = await run(items[i]!, i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, lane))
  return out
}

/**
 * One slot's batches go in order, stopping at the first refusal, except one for the active-series limit:
 * then the points that need a refused series are left out of that batch and the rest of it is sent again,
 * before the next one, which could otherwise take the room this one counted on (contracts/BATCH.md,
 * "Active series"). `token`: the slot's grant (D77). A slot that ends with a batch not
 * taken (a refusal, a status this code does not know, a throw) gives back what is left of its grant
 * before it answers, so no grant outlives its request (review of D77, M-2; the shard also drops a
 * grant on a refusal under it, after which the slot's appends are admitted one by one, as without
 * a token, and an unreleased one expires). `stored.any`: set once a batch was newly stored.
 */
async function appendSlot(env: RouteEnv, map: PoolMap, tenant: string, s: SlotBatches, seriesLimit: number, bytesPerSecond: number | null, token: string | null, stored: { any: boolean }, refused: Refused): Promise<SlotResult> {
  let stub: DurableObjectStub<Shard> | null = null
  const stop = async (r: SlotResult): Promise<SlotResult> => {
    if (token !== null && stub !== null) {
      try {
        await stub.release(tenant, token)
      } catch {
        // expires by itself
      }
    }
    return r
  }
  try {
    stub = env.SHARD.get(env.SHARD.idFromName(shardName(map, s.slot)))
    for (let i = 0; i < s.planned.length; i++) {
      let left: PlannedBatch | null = s.planned[i]!
      let batch = s.kept[i] ?? left.make()
      let fingerprint = s.ids[i]!.fingerprint
      let limit = seriesLimit
      for (let sends = 1; left !== null; sends++) {
        const r: AppendResult = await stub.append({
          tenant, epoch: map.epoch, fingerprint, payload: batch.bytes, rows: batch.rows, seriesIds: batch.seriesIds, seriesLimit: limit,
          ...(bytesPerSecond !== null ? { bytesPerSecond } : {}), ...(token !== null ? { reservation: token } : {}),
        })
        discard(batch)
        // A status this code does not know is never success (fail closed).
        if (!KNOWN.has(r.status)) return await stop({ status: 'error' })
        // `invalid` is this Worker contradicting itself; it is not the sender's to fix. Not acknowledged.
        if (r.status === 'invalid') return await stop({ status: 'error' })
        if (r.status === 'backpressure' && r.scope === 'overload') noteOverload(map, s.slot, r.retryAfterMs)
        if (r.status === 'ok') {
          if (!r.duplicate) stored.any = true
          break
        }
        if (r.status !== 'series_limit') return await stop(r)
        if (sends === MAX_SENDS || !left.without) return await stop({ status: 'moving' })
        const series = new Set(r.refused)
        const rest = left.without(series)
        for (const id of series) refused.series.add(id)
        refused.points += rest.points
        refused.rows += rest.rows
        refused.current = Math.max(refused.current, r.current)
        // Refused twice: others are taking the room. Held to what is active now there is none, so the
        // answer names every new series of the batch and not only those past the room.
        if (sends >= 2) limit = Math.min(seriesLimit, r.current)
        left = rest.batch
        if (left !== null) {
          batch = left.make()
          fingerprint = await sha256Hex(batch.bytes)
        }
      }
    }
  } catch {
    // Overloaded or unreachable shard. Nothing about the batch is known: not acknowledged,
    // and it may have been stored.
    stored.any = true
    return await stop({ status: 'error' })
  }
  return { status: 'settled' }
}

/** Every `ReserveResult` status this code knows; anything else is treated as no answer (append without a token). */
const RESERVE_KNOWN: ReadonlySet<string> = new Set(['ok', 'backpressure', 'stale_epoch', 'too_large'])

/**
 * Ask one shard for room for its batches of the request. `null`: no usable answer (a shard of a
 * release before D77 has no `reserve`, an error, a status this code does not know); the slot is
 * then appended without a token, as before D77, and anything refused after a batch was stored
 * is still answered 503.
 */
async function reserveSlot(env: RouteEnv, map: PoolMap, tenant: string, slot: number, batches: ReservedBatch[], hold: boolean, bytesPerSecond: number | null): Promise<ReserveResult | null> {
  try {
    const stub = env.SHARD.get(env.SHARD.idFromName(shardName(map, slot)))
    const r = await stub.reserve({ tenant, epoch: map.epoch, batches, hold, ...(bytesPerSecond !== null ? { bytesPerSecond } : {}) })
    if (!r || typeof r !== 'object' || !RESERVE_KNOWN.has(r.status)) return null
    if (r.status === 'backpressure' && r.scope === 'overload') noteOverload(map, slot, r.retryAfterMs)
    return r
  } catch {
    return null
  }
}

/** Ask every slot of a plan, without holding anything, whether its batches would be admitted now (D77). Refusals only. `rate`: the tenant's ingest byte rate of the plan's signal (D85). */
export async function probePlan(env: RouteEnv, map: PoolMap, tenant: string, plan: Plan, rate: number | null = null): Promise<SlotResult[]> {
  const share = rate === null ? null : rateShare(rate, map, tenant)
  const answers = await Promise.all(plan.slots.map(([slot, batches]) => reserveSlot(env, map, tenant, slot, batches, false, share)))
  return answers.filter((r): r is Exclude<ReserveResult, { status: 'ok' }> => r !== null && r.status !== 'ok') as SlotResult[]
}

/** Send the whole request once, by one pool map and in batches of at most `maxBatchBytes`. */
async function attempt(env: RouteEnv, map: PoolMap, tenant: string, c: Collected, build: BuildBatches, maxBatchBytes: number, limit: number, rate: number | null, stored: { any: boolean }): Promise<{ results: SlotResult[]; batches: number; plan: Plan; refused: Refused }> {
  // Most senders repeat few routing keys, so the slot is computed once per distinct key. Pushed streams without `job` and `instance` have one each.
  const slotOfRoute = c.routes.map((key) => slotFor(map, tenant, key))
  const slotOfSeries = new Int32Array(c.nSeries)
  for (let i = 0; i < c.nSeries; i++) slotOfSeries[i] = slotOfRoute[c.routeOf[i]!]!
  const slots = await identify(build(slotOfSeries, maxBatchBytes))
  const share = shardShare(limit, map, tenant)
  const bytesPerSecond = rate === null ? null : rateShare(rate, map, tenant)
  const batches = slots.reduce((n, s) => n + s.ids.length, 0)
  const plan: Plan = { pool: map.pool, epoch: map.epoch, slots: slots.map((s) => [s.slot, s.ids]) }
  const refused: Refused = { series: new Set(), points: 0, rows: 0, current: 0 }
  // One batch is all or nothing by itself. More: room on every shard first, then the appends (D77).
  const tokens: (string | null)[] = slots.map(() => null)
  if (batches > 1) {
    const granted = await Promise.all(slots.map((s) => reserveSlot(env, map, tenant, s.slot, s.ids, true, bytesPerSecond)))
    const refusals = granted.filter((r): r is Exclude<ReserveResult, { status: 'ok' }> => r !== null && r.status !== 'ok')
    if (refusals.length > 0) {
      // Nothing of the request is appended; give the other shards their room back (a grant
      // that cannot be released expires by itself).
      await Promise.all(granted.map(async (r, i) => {
        if (r?.status !== 'ok' || r.token === null) return
        try {
          await env.SHARD.get(env.SHARD.idFromName(shardName(map, slots[i]!.slot))).release(tenant, r.token)
        } catch {
          // expires by itself
        }
      }))
      return { results: refusals as SlotResult[], batches, plan, refused }
    }
    granted.forEach((r, i) => {
      if (r?.status === 'ok') tokens[i] = r.token
    })
  }
  const results = await atOnce(slots, (s, i) => appendSlot(env, map, tenant, s, share, bytesPerSecond, tokens[i]!, stored, refused))
  return { results, batches, plan, refused }
}

/**
 * Append everything the collector accepted. Resolves only when every shard has answered.
 * Metrics by default; spans and log records pass their signal and their batch builder, and
 * go to their signal's pool unmetered (their batches carry no `seriesIds`).
 */
export async function appendAll(env: RouteEnv, tenant: string, c: Collected, signal: Signal = 'metrics', build?: BuildBatches): Promise<Outcome> {
  if (c.nRows === 0) return { status: 'ok', rows: 0, batches: 0 }
  const make: BuildBatches = build ?? ((slots, max) => buildBatches(c as Collector, slots, max))
  let map = signalMap(await poolMap(env, tenant), signal)
  const limit = signal === 'metrics' ? await activeSeriesLimit(env, tenant) : 0
  // Spans and logs: the tenant's ingest byte rate of the signal, if it has one (D85).
  const rate = signal === 'metrics' ? null : await ingestRate(env, tenant, signal)
  // Whether any attempt stored a batch of this request: then no refusal of it may be a 429 (D77).
  const stored = { any: false }
  let { results, batches, plan, refused } = await attempt(env, map, tenant, c, make, c.limits.maxBatchBytes, limit, rate, stored)

  const stale = results.find((r) => r.status === 'stale_epoch')
  if (stale) {
    // Our map is older than one a shard has seen: fetch it again, once, and re-route.
    const fresh = signalMap(await poolMap(env, tenant, true), signal)
    if (fresh.epoch <= map.epoch) return { status: 'unavailable', reason: 'shard map is being updated' }
    map = fresh
    ;({ results, batches, plan, refused } = await attempt(env, map, tenant, c, make, c.limits.maxBatchBytes, limit, rate, stored))
    if (results.some((r) => r.status === 'stale_epoch')) return { status: 'unavailable', reason: 'shard map is being updated' }
  }
  if (results.some((r) => r.status === 'error')) return { status: 'unavailable', reason: 'shard unavailable' }
  // A shard configured with a smaller cap than this Worker split at: split again at the
  // shard's cap, once. (The default on both sides is the same constant, MAX_BATCH_BYTES, so
  // this is a deployment whose shard was configured down.) Batches that had been appended
  // are stored again under new fingerprints; readers de-duplicate on (series_id, ts).
  const tooLarge = results.filter((r) => r.status === 'too_large')
  if (tooLarge.length > 0) {
    let cap = c.limits.maxBatchBytes
    for (const r of tooLarge) if (r.status === 'too_large') cap = Math.min(cap, r.maxBytes)
    if (cap >= c.limits.maxBatchBytes) return { status: 'unavailable', reason: 'shard refused the batch size' }
    ;({ results, batches, plan, refused } = await attempt(env, map, tenant, c, make, cap, limit, rate, stored))
    // Still refused: a single row does not fit the shard's cap, or the map moved. Either
    // way nothing is acknowledged; the whole request is retryable (contracts/BATCH.md).
    if (results.some((r) => r.status === 'too_large' || r.status === 'stale_epoch')) {
      return { status: 'unavailable', reason: 'shard refused the batch size' }
    }
    if (results.some((r) => r.status === 'error')) return { status: 'unavailable', reason: 'shard unavailable' }
  }
  // Fail closed: only `settled` counts as stored; anything not handled here refuses the request.
  if (results.some((r) => r.status !== 'settled' && r.status !== 'backpressure' && r.status !== 'moving')) return { status: 'unavailable', reason: 'shard refused the batch' }
  // An overloaded shard, a stream whose registration is not yet logged (D61) and a full buffer are
  // all 503: every sender retries that, and Prometheus drops what is answered 429 (D116).
  let overloadMs = 0
  let retryAfterMs = 0
  let rated = false
  let busy = false
  for (const r of results) {
    if (r.status !== 'backpressure') continue
    const scope = (r as { scope: string }).scope
    if (scope === 'overload' || scope === 'registering') overloadMs = Math.max(overloadMs, r.retryAfterMs, 1)
    else retryAfterMs = Math.max(retryAfterMs, r.retryAfterMs, 1)
    if (scope === 'rate') rated = true
    if (scope !== 'registering') busy = true
  }
  if (overloadMs > 0) return { status: 'overloaded', retryAfterMs: Math.max(overloadMs, retryAfterMs), ...(busy ? {} : { registering: true as const }) }
  // `backpressure` promises that nothing of the request was stored (D77): a shard that lost its
  // grant, a shard of a release without `reserve`, or a later round can refuse after another stored.
  if (retryAfterMs > 0) {
    if (stored.any) return { status: 'unavailable', reason: 'ingest buffer filled while the request was being appended', retryAfterMs }
    // Over the tenant's ingest byte rate (D85): the sender is told which limit.
    if (rated && rate !== null && signal !== 'metrics') return { status: 'backpressure', retryAfterMs, plan, rate: { signal, limit: rate, share: rateShare(rate, map, tenant), slots: tenantSlots(map, tenant).length } }
    return { status: 'backpressure', retryAfterMs, plan }
  }
  // The active series moved under a batch every time it was sent: let the sender retry the request, told
  // that nothing was stored only if that is so (D77).
  if (results.some((r) => r.status === 'moving')) return { status: 'unavailable', reason: `active series changed while the request was appended${stored.any ? '' : '; nothing was stored'}`, retryAfterMs: 1000 }
  if (refused.points === 0) return { status: 'ok', rows: c.nRows, batches }
  return { status: 'ok', rows: c.nRows - refused.rows, batches, limited: { limit, share: shardShare(limit, map, tenant), current: refused.current, series: refused.series.size, points: refused.points, rows: refused.rows } }
}
