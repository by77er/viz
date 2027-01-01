import { Problem, invalid, notFound } from './errors'
import type { Actor } from './identity'
import { PROPOSAL_TTL_DAYS } from './caps'
import { oweStreams, settleStreams } from './streams'
import { type Ctx, NoChange, type Op, type Tenant } from './tenant'
import { fields, int, isRecord, iso } from './util'

/**
 * Settings, one versioned JSON value per section. Three sections are also published to KV
 * for the data path, in the shapes the readers already use:
 *
 *   retention:<tenant> → { metric_samples_days: N, …, revision }  (janitor/src/janitor.ts; revision: D89)
 *   limits:<tenant>    → { active_series: N, … }                 (edge/src/route.ts)
 *   pool:<tenant>      → { pool, slots, spread, epoch }          (shard/src/pool.ts `PoolMap`)
 *
 * `notifications` is not published to KV: its webhook secret must not sit in a namespace every
 * Worker reads. The ruler asks for it over the Durable Object binding instead
 * (`Tenant.notificationTarget`, contracts/control.ts). The secret is write-only: it is kept in
 * `tenant_meta` (k `notifications.webhookSecret`), never in the section's value, so no read,
 * list or audit entry can carry it; the value records only when it was set
 * (`webhookSecretSetAt`).
 */
import type { NotificationTargetResult, WebhookFormat } from '../../contracts/control'
import { webhookUrlProblem } from '../../contracts/webhook'
import { deepEqual } from '../../dashboard/src/index.ts'
import { DERIVED_SIGNALS, dedicatedPool, validBasePool } from '../../shard/src/pool'
import { INGEST_RATE_FIELDS, MIN_INGEST_RATE } from '../../contracts/limits.mjs'

export const SECTIONS = ['general', 'retention', 'limits', 'pool', 'notifications'] as const
export type Section = (typeof SECTIONS)[number]

export interface General {
  /** May an agent identity apply its own changes? Default false: a person approves. */
  agentsMayApply: boolean
  proposalTtlDays: number
}

const DEFAULTS: Record<Section, unknown> = {
  general: { agentsMayApply: false, proposalTtlDays: PROPOSAL_TTL_DAYS } satisfies General,
  // What the readers take for a field a record leaves out, or when KV has none. The janitor keeps spans
  // and logs its own default whatever the metrics' days are (D63); `test/settings.test.ts` checks these
  // three against its `parseRetention`, so that the two cannot drift.
  retention: { metric_samples_days: 30, log_days: 30, trace_days: 30 },
  limits: { active_series: 1_000_000 },
  pool: null,
  notifications: { email: [], webhookUrl: null, webhookFormat: 'alertmanager', sendResolved: true, webhookSecretSetAt: null } satisfies NotificationsValue,
}

/** The `notifications` section as stored. Values written before the webhook fields existed lack them; `notificationsOf` fills the defaults. */
export interface NotificationsValue {
  email: string[]
  webhookUrl: string | null
  webhookFormat: WebhookFormat
  sendResolved: boolean
  /** When the current webhook secret was set (Unix ms); null: requests are not signed. The secret itself is never here. */
  webhookSecretSetAt: number | null
}

/** Where the webhook secret is kept: `tenant_meta`, never in a value an API returns. */
const SECRET_KEY = 'notifications.webhookSecret'
const SECRET_MIN = 16
const SECRET_MAX = 512

interface SettingRow {
  section: Section
  version: number
  value: string
  updated_at: number
  updated_by: string
}

function row(t: Tenant, section: Section): SettingRow | undefined {
  return t.one<SettingRow>('SELECT section, version, value, updated_at, updated_by FROM settings WHERE tenant = ? AND section = ?', t.tenant, section)
}

export function general(t: Tenant): General {
  const r = row(t, 'general')
  return r ? (JSON.parse(r.value) as General) : (DEFAULTS.general as General)
}

/** Retention of rollups, which viz does not make. Refused, except as it was stored while it was taken. */
const ROLLUP_KEYS = ['metric_5m_days', 'metric_1h_days'] as const

/**
 * Fields of a stored value that nothing applies. They stay in `value`, `notApplied` names them there, and
 * `effective` leaves them out.
 */
const NOT_APPLIED: Partial<Record<Section, readonly string[]>> = {
  retention: ROLLUP_KEYS,
  limits: ['samples_per_second', 'query_max_series', 'query_max_samples', 'query_timeout_seconds', 'query_max_range_days', 'query_concurrency'],
}

/** What applies: what is stored, the default of each field it leaves out, and nothing that is not applied. */
function effectiveOf(section: Section, stored: unknown): unknown {
  const defaults = DEFAULTS[section]
  if (!isRecord(defaults)) return stored
  const out: Record<string, unknown> = { ...defaults, ...(isRecord(stored) ? stored : {}) }
  for (const k of NOT_APPLIED[section] ?? []) delete out[k]
  return out
}

/**
 * What applies of the limits: each ingest rate as capped by its ceiling, and the
 * ceiling where the value sets none, as edge enforces them (D85 re-check m-10). Null ceilings: the
 * deployment's LIMIT_CEILINGS cannot be read (the view says so instead).
 */
function effectiveLimits(value: Record<string, unknown>, ceilings: Record<string, number> | null): Record<string, unknown> {
  if (!ceilings) return value
  const out: Record<string, unknown> = { ...value }
  for (const k of INGEST_RATE_FIELDS) {
    const c = ceilings[k]
    const v = value[k]
    if (c === undefined) continue
    out[k] = typeof v === 'number' ? Math.min(v, c) : c
  }
  return out
}

function view(section: Section, r: SettingRow | undefined, t?: Tenant): Record<string, unknown> {
  const stored = r ? (JSON.parse(r.value) as unknown) : null
  let effective = effectiveOf(section, stored)
  let ceilingsError: string | undefined
  if (section === 'limits' && t) {
    let ceilings: Record<string, number> | null = null
    try {
      ceilings = t.limitCeilings
    } catch (e) {
      ceilingsError = e instanceof Error ? e.message : String(e)
    }
    effective = effectiveLimits(effective as Record<string, unknown>, ceilings)
  }
  const notApplied = isRecord(stored) ? (NOT_APPLIED[section] ?? []).filter((k) => stored[k] !== undefined) : []
  return {
    section,
    version: r?.version ?? 0,
    // `value` is what was set; `effective` is what applies: the default of what was not set, and
    // for limits each ingest rate as capped by the deployment's ceiling (as edge enforces it).
    value: stored,
    effective,
    ...(notApplied.length ? { notApplied } : {}),
    ...(ceilingsError ? { limitCeilingsError: ceilingsError } : {}),
    updatedAt: iso(r?.updated_at),
    updatedBy: r ? (JSON.parse(r.updated_by) as Actor) : null,
    publishedTo: section === 'retention' || section === 'limits' || section === 'pool' ? `${section}:<tenant>` : null,
  }
}

/**
 * What `view` says beside `value`: viz sets it. Whoever read a section may send all of it back with
 * `value` changed, so these are taken as they are now, and refused otherwise.
 */
const SET_BY_VIZ = ['section', 'effective', 'notApplied', 'limitCeilingsError', 'updatedAt', 'updatedBy', 'publishedTo'] as const

/** A field of `value` that viz sets and that came back as something else: not used, and the answer says so. */
interface Ignored {
  field: string
  reason: string
}

function sectionOf(c: Ctx): Section {
  const s = c.input.params.section!
  if (!(SECTIONS as readonly string[]).includes(s)) throw notFound('settings section')
  return s as Section
}

// ---- validation: each returns the value to store ----

const RETENTION_KEYS = ['metric_samples_days', ...ROLLUP_KEYS, 'log_days', 'trace_days'] as const
/** The ones data is deleted by. */
const KEPT_KEYS = ['metric_samples_days', 'log_days', 'trace_days'] as const
type KeptKey = (typeof KEPT_KEYS)[number]

/** The days of data kept under a stored value, as the janitor applies it: the value, else the default. */
const keptDays = (v: Record<string, number>, k: KeptKey): number => v[k] ?? (DEFAULTS.retention as Record<KeptKey, number>)[k]

/**
 * A PUT replaces the whole value (as for every section), so a field left out returns to its
 * reader's default. Shortening is judged on what the readers keep, before and after, never on the
 * fields the new value happens to name (review B-1, `design/reviews/signals-end-to-end.md`): a
 * PUT that names only `metric_samples_days` over a record keeping traces 365 days shortens them
 * to 30 and needs `confirmShorter` like any other shortening.
 */
function validateRetention(v: Record<string, unknown>, before: Record<string, number>, confirmShorter: boolean): Record<string, number> {
  for (const k of ROLLUP_KEYS) {
    if (v[k] !== undefined && v[k] !== before[k]) throw invalid(`"${k}" cannot be set: viz makes no rollups, so there is nothing it would keep.`, 'Leave it out. "metric_samples_days" is how long metrics are kept.', { field: k })
  }
  const out: Record<string, number> = {}
  for (const k of RETENTION_KEYS) if (v[k] !== undefined) out[k] = int(v[k], k, 1, 3650)
  // Shortening retention deletes data that cannot be brought back, so it has to be said twice.
  const shorter = KEPT_KEYS.filter((k) => keptDays(out, k) < keptDays(before, k))
  if (shorter.length && !confirmShorter) {
    const leftOut = shorter.filter((k) => out[k] === undefined)
    const change = (k: KeptKey): string => `${k}: ${keptDays(before, k)} → ${keptDays(out, k)}${out[k] === undefined ? ' (left out: the default)' : ''}`
    throw new Problem(
      422,
      'confirmation-required',
      `This shortens retention (${shorter.map(change).join(', ')}). Data older than the new period is gone for good, from every answer usually within minutes of the change (the tenant's next maintenance run); its files are deleted about a day later.`,
      `${leftOut.length ? `A PUT replaces the whole value, and a field left out returns to its default: to keep ${leftOut.join(' and ')}, send ${leftOut.length > 1 ? 'them' : 'it'} too (GET /settings/retention shows the stored value). ` : ''}Send "confirmShorter": true to go ahead. dryRun shows the change without making it.`,
      { shortened: shorter, ...(leftOut.length ? { leftOut } : {}) },
    )
  }
  return out
}

/**
 * The limits a value may set, with the range of each. The signal limits (D85) are read by:
 *
 *   trace_ingest_bytes_per_second, log_ingest_bytes_per_second
 *       edge, which passes each span or log shard its share; the shard refuses past it (429).
 *       At least 1,024. Absent: the deployment's ceiling, if any, which edge applies where it
 *       reads the rate, else not limited (contracts/BATCH.md "Ingest byte rate").
 *   trace_query_max_spans, trace_query_max_bytes, log_query_max_rows, log_query_max_bytes
 *       query, for Tempo's and Loki's APIs: spans or log rows one query may hold, and bytes of
 *       files and tail one query may read. They only lower the deployment's limits (query's
 *       `QUERY_LIMITS`), never raise them: those are sized to the query isolate (D62, D81), and
 *       an admin key of the tenant may set these (query/src/config.ts `forSignal`).
 *
 * `active_series` is read by edge and the shard; `samples_per_second` and the `query_*` fields
 * have no reader yet: they are kept and shown as not applied (`NOT_APPLIED`).
 */
// The lowest ingest rate a value may set, MIN_INGEST_RATE, is 1 KiB a second (D85 review m-4;
// contracts/limits.mjs, which also holds a ceiling to it, re-check m-9): a few bytes a second, a typo
// for kilobytes, would hold a tenant to about one small request per shard per ten seconds or worse.
// At 1 KiB/s a tenant on one slot may burst 10 KiB, about one small export. Edge enforces whatever
// the record holds: the floor is a check on what control writes.

export const LIMIT_KEYS: Record<string, [number, number]> = {
  active_series: [1, 1_000_000_000],
  samples_per_second: [1, 100_000_000],
  query_max_series: [1, 100_000_000],
  query_max_samples: [1, 100_000_000_000],
  query_timeout_seconds: [1, 600],
  query_max_range_days: [1, 3650],
  query_concurrency: [1, 1000],
  trace_ingest_bytes_per_second: [MIN_INGEST_RATE, 10_000_000_000],
  log_ingest_bytes_per_second: [MIN_INGEST_RATE, 10_000_000_000],
  trace_query_max_spans: [1, 100_000_000],
  trace_query_max_bytes: [1, 1_099_511_627_776],
  log_query_max_rows: [1, 100_000_000],
  log_query_max_bytes: [1, 1_099_511_627_776],
}

/**
 * Limits whose absence means "not limited" (D85). With an operator ceiling (`LIMIT_CEILINGS`), a
 * value that leaves one out is stored with the ceiling, so leaving it out cannot lift it.
 */
const UNLIMITED_WHEN_ABSENT = ['trace_ingest_bytes_per_second', 'log_ingest_bytes_per_second'] as const

/** A value above a ceiling is refused, except the one that is stored: a ceiling set later does not stand in the way of the other limits. */
function validateLimits(t: Tenant, v: Record<string, unknown>, before: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  const ceilings = t.limitCeilings
  for (const [k, [min, max]] of Object.entries(LIMIT_KEYS)) {
    if (v[k] === undefined) continue
    out[k] = int(v[k], k, min, max)
    const ceiling = ceilings[k]
    if (typeof ceiling === 'number' && out[k]! > ceiling && out[k] !== before[k]) {
      throw invalid(`"${k}" may be at most ${ceiling} in this deployment.`, 'Ask the operator to raise the ceiling (LIMIT_CEILINGS), or choose a lower value.', { field: k, ceiling })
    }
  }
  for (const k of UNLIMITED_WHEN_ABSENT) {
    const ceiling = ceilings[k]
    if (out[k] === undefined && typeof ceiling === 'number' && Number.isSafeInteger(ceiling) && ceiling >= 1) out[k] = ceiling
  }
  return out
}

interface PoolValue {
  pool: string
  slots: number
  spread: number
  epoch: number
}

/**
 * The pool map. Only two changes are safe without the drain-and-handover protocol of
 * DESIGN §4.1, which does not exist yet: giving the tenant its first own map, and raising
 * `spread`. Everything else moves keys between shards that still hold unrecorded data and
 * dedup fingerprints, and is refused.
 */
function validatePool(t: Tenant, v: Record<string, unknown>, before: PoolValue | null): PoolValue {
  // A caller that holds another epoch than the current one holds an old map.
  if (v.epoch !== undefined && v.epoch !== before?.epoch) throw invalid(`"epoch" is assigned by viz${before ? ` and is ${before.epoch} now` : ''}.`, 'Send {"pool","slots","spread"}, or the epoch as it was last read with them; it is raised for you.', { field: 'epoch' })
  // The tenant's dedicated pool is D38's `dedicatedPool`: `tenant/<id>`, with `_` written `-`,
  // since pool names have no `_` (POOL_NAME). Nothing else is ever offered or accepted as one.
  const own = dedicatedPool(t.tenant, 1, 0).pool
  if (typeof v.pool !== 'string') throw invalid('"pool" must be a string.', `Use "${own}" for a dedicated pool, or the shared pool's name.`, { field: 'pool' })
  const slots = int(v.slots, 'slots', 1, 1024)
  const spread = int(v.spread, 'spread', 1, 64)
  if (spread > slots) throw invalid('"spread" cannot exceed "slots".', 'A tenant can use at most every slot of its pool.', { field: 'spread' })
  const shared = t.sharedPool
  if (v.pool !== own && v.pool !== shared.pool) {
    const spelt = v.pool === `tenant/${t.tenant}` ? ` Pool names cannot contain "_", so this tenant's dedicated pool is "${own}".` : ''
    throw invalid(`A tenant may only use its own pool ("${own}")${typeof shared.pool === 'string' ? ` or the shared pool ("${shared.pool}")` : ''}.${spelt}`, 'Another tenant\'s dedicated pool is not yours to write to.', { field: 'pool' })
  }
  // The data path's own rule for a pool map's pool (`validBasePool`, shard/src/pool.ts, the
  // function edge reads every map with; D66): a valid pool name (POOL_NAME: no `_`, at most 120
  // characters) that does not end in a derived pool's suffix (contracts/BATCH.md "Streams per
  // signal"). Edge answers 503 to every write of a tenant whose map breaks it, so it is refused here.
  const pool = v.pool
  if (!validBasePool(pool as unknown)) {
    const derived = DERIVED_SIGNALS.find((s) => pool.endsWith(`/${s}`))
    if (derived !== undefined) {
      const fix = pool === shared.pool
        ? 'The shared pool itself breaks this rule, and the data path refuses it for every tenant: the operator must rename it (DEFAULT_POOL).'
        : `Use the shared pool${typeof shared.pool === 'string' ? ` ("${shared.pool}")` : ''}. A tenant whose id is "traces" or "logs" cannot have a dedicated pool.`
      throw invalid(`The pool "${pool}" ends in "/${derived}", the suffix of the derived ${derived} pools; the data path refuses a pool map whose pool ends so.`, fix, { field: 'pool' })
    }
    // Only the shared pool can get here (a dedicated pool's name always fits POOL_NAME).
    throw invalid(`The pool "${pool}" is not a valid pool name (segments of letters, digits and "-" joined by "/", at most 120 characters); the data path refuses a pool map naming it.`, 'The shared pool is misconfigured and the data path refuses it for every tenant: the operator must rename it (DEFAULT_POOL).', { field: 'pool' })
  }
  if (v.pool === shared.pool && slots !== shared.slots) throw invalid(`The shared pool has ${String(shared.slots)} slots.`, 'A tenant can choose its spread within the shared pool, not the pool\'s size.', { field: 'slots' })
  // The first own map starts above the shared map's epoch, so a shard never sees it as older.
  const sharedEpoch = typeof shared.epoch === 'number' && Number.isInteger(shared.epoch) && shared.epoch >= 0 ? shared.epoch : 0
  if (before === null) return { pool: v.pool, slots, spread, epoch: sharedEpoch + 1 }
  const unsupported = (what: string): Problem =>
    new Problem(409, 'pool-change-unsupported', `Changing ${what} needs the drain-and-handover protocol (DESIGN §4.1), which is not implemented: old shards must be recorded and their dedup fingerprints handed over first. Nothing was changed.`, 'Only raising "spread" is possible for now. Keep "pool" and "slots" as they are.', { current: before })
  if (v.pool !== before.pool) throw unsupported('the pool')
  if (slots !== before.slots) throw unsupported('the number of slots')
  if (spread < before.spread) throw unsupported('"spread" downwards')
  return { pool: v.pool, slots, spread, epoch: spread === before.spread ? before.epoch : before.epoch + 1 }
}

function notificationsOf(raw: unknown): NotificationsValue {
  const v = (isRecord(raw) ? raw : {}) as Partial<NotificationsValue>
  return {
    email: Array.isArray(v.email) ? v.email : [],
    webhookUrl: typeof v.webhookUrl === 'string' ? v.webhookUrl : null,
    webhookFormat: v.webhookFormat === 'json' ? 'json' : 'alertmanager',
    sendResolved: v.sendResolved !== false,
    webhookSecretSetAt: typeof v.webhookSecretSetAt === 'number' ? v.webhookSecretSetAt : null,
  }
}

function storedSecret(t: Tenant): { secret: string; setAt: number } | null {
  const r = t.one<{ v: string }>('SELECT v FROM tenant_meta WHERE tenant = ? AND k = ?', t.tenant, SECRET_KEY)
  return r ? (JSON.parse(r.v) as { secret: string; setAt: number }) : null
}

/**
 * The value to store, and what to do with the secret. `webhookSecret` is write-only: a string
 * sets it, null or "" removes it, and leaving it out keeps the stored one, but only while the
 * URL stays the same (a secret never follows a webhook to a new address).
 */
function validateNotifications(v: Record<string, unknown>, before: NotificationsValue, now: number): { value: NotificationsValue; secret: string | null | undefined; ignored: Ignored[] } {
  const o = fields(v, ['email', 'webhookUrl', 'webhookFormat', 'sendResolved', 'webhookSecret', 'webhookSecretSetAt'], 'notifications value')
  const email = o.email ?? []
  if (!Array.isArray(email) || email.length > 20 || !email.every((e) => typeof e === 'string' && /^[^\s@]{1,64}@[^\s@]{1,255}$/.test(e))) throw invalid('"email" must be a list of at most 20 addresses.', 'Send e.g. ["oncall@example.com"].', { field: 'email' })
  let webhookUrl: string | null = null
  if (o.webhookUrl !== undefined && o.webhookUrl !== null) {
    // One that is stored from before this rule goes on as it is until the section is next saved.
    const problem = webhookUrlProblem(o.webhookUrl)
    if (problem) throw invalid(`"webhookUrl" ${problem.message}.`, `${problem.fix} Or send null for none.`, { field: 'webhookUrl' })
    webhookUrl = o.webhookUrl as string
  }
  const format = o.webhookFormat ?? 'alertmanager'
  if (format !== 'alertmanager' && format !== 'json') throw invalid('"webhookFormat" must be "alertmanager" or "json".', '"alertmanager" sends Alertmanager\'s webhook JSON (version 4); "json" sends viz\'s plain form (viz.notification/v1).', { field: 'webhookFormat' })
  if (o.sendResolved !== undefined && typeof o.sendResolved !== 'boolean') throw invalid('"sendResolved" must be true or false.', 'Send a boolean; the default is true.', { field: 'sendResolved' })
  // Set below, never from what is sent. It comes back with everything a client read, and is another
  // one when the secret was set, replaced or removed since: no reason to refuse the rest.
  const ignored: Ignored[] = []
  if (o.webhookSecretSetAt !== undefined && o.webhookSecretSetAt !== before.webhookSecretSetAt) {
    ignored.push({ field: 'webhookSecretSetAt', reason: 'Set by viz: when the secret was last set. A secret is never shown, so sending back what was read cannot restore one; send "webhookSecret" to set it.' })
  }
  let secret: string | null | undefined
  let setAt: number | null
  if (o.webhookSecret === null || o.webhookSecret === '') {
    secret = null
    setAt = null
  } else if (o.webhookSecret !== undefined) {
    if (typeof o.webhookSecret !== 'string' || o.webhookSecret.length < SECRET_MIN || o.webhookSecret.length > SECRET_MAX) {
      throw invalid(`"webhookSecret" must be a string of ${SECRET_MIN} to ${SECRET_MAX} characters.`, 'Use a random secret the receiver verifies X-Viz-Signature with; it is never shown again.', { field: 'webhookSecret' })
    }
    if (webhookUrl === null) throw invalid('"webhookSecret" needs a "webhookUrl".', 'Set the webhook URL in the same request, or leave the secret out.', { field: 'webhookSecret' })
    secret = o.webhookSecret
    setAt = now
  } else if (webhookUrl !== null && webhookUrl === before.webhookUrl && before.webhookSecretSetAt !== null) {
    secret = undefined // kept
    setAt = before.webhookSecretSetAt
  } else {
    // No URL, or a new one: a secret does not follow a webhook to another address.
    secret = before.webhookSecretSetAt !== null ? null : undefined
    setAt = null
  }
  return { value: { email: email as string[], webhookUrl, webhookFormat: format, sendResolved: o.sendResolved !== false, webhookSecretSetAt: setAt }, secret, ignored }
}

/**
 * contracts/control.ts `notificationTarget`: the default destination as the ruler's notifier
 * needs it, secret included. The secret is used only while the stored value says it is the one
 * set with it (`webhookSecretSetAt`): a release that rewrites the value without the field (a
 * rollback) leaves requests unsigned rather than signed with a secret nobody set for that URL.
 */
export function notificationTarget(t: Tenant): NotificationTargetResult {
  const r = row(t, 'notifications')
  const value = notificationsOf(r ? (JSON.parse(r.value) as unknown) : DEFAULTS.notifications)
  if (value.webhookUrl === null) return { v: 1, status: 'ok', version: r?.version ?? 0, target: null }
  const stored = storedSecret(t)
  const secret = stored !== null && value.webhookSecretSetAt !== null && stored.setAt === value.webhookSecretSetAt ? stored.secret : null
  return { v: 1, status: 'ok', version: r?.version ?? 0, target: { url: value.webhookUrl, format: value.webhookFormat, sendResolved: value.sendResolved, secret } }
}

function validateGeneral(v: Record<string, unknown>): General {
  const o = fields(v, ['agentsMayApply', 'proposalTtlDays'], 'general value')
  if (o.agentsMayApply !== undefined && typeof o.agentsMayApply !== 'boolean') throw invalid('"agentsMayApply" must be true or false.', 'Send a boolean.', { field: 'agentsMayApply' })
  return {
    agentsMayApply: o.agentsMayApply === true,
    proposalTtlDays: o.proposalTtlDays === undefined ? PROPOSAL_TTL_DAYS : int(o.proposalTtlDays, 'proposalTtlDays', 1, 90),
  }
}

// ---- operations ----

const list: Op = (t) => ({ status: 200, body: { items: SECTIONS.map((s) => view(s, row(t, s), t)) } })

const get: Op = (t, c) => {
  const section = sectionOf(c)
  return { status: 200, body: view(section, row(t, section), t) }
}

const put: Op = (t, c) => {
  const section = sectionOf(c)
  const b = fields(c.input.body, ['value', 'version', 'confirmShorter', 'dryRun', ...SET_BY_VIZ], 'request body')
  const current = row(t, section)
  const version = current?.version ?? 0
  const shown = view(section, current, t)
  const differs = (k: string): boolean => b[k] !== undefined && !deepEqual(b[k], shown[k] ?? null)
  const setByViz = (k: string): Problem => invalid(`"${k}" is set by viz and differs from what it is now.`, 'Change only "value". Send the rest as it was last read, or leave it out.', { field: k })
  if (differs('section')) throw setByViz('section') // whatever its version, it is not this section's document
  if (b.version !== undefined && b.version !== version) {
    if (!Number.isSafeInteger(b.version)) throw invalid('"version" must be a whole number.', 'Send the "version" that was read, a number, or leave it out.', { field: 'version' })
    throw new Problem(409, 'stale-version', `The ${section} settings are at version ${version}, not ${String(b.version)}. Nothing was changed.`, 'Read the section again and resend with its current "version".', { currentVersion: version, current: shown })
  }
  const edited = SET_BY_VIZ.find(differs)
  if (edited) throw setByViz(edited)
  // A section nobody has set reads `"value": null`, and may be saved like that too.
  if (b.value === null && !current) throw new NoChange({ status: 200, body: { outcome: 'unchanged', ...shown } })
  if (!isRecord(b.value)) throw invalid('"value" must be a JSON object.', `Send {"value": {…}} for the ${section} section.`, { field: 'value' })
  const before = current ? (JSON.parse(current.value) as unknown) : null
  for (const k of Object.keys(b.value)) {
    const known = section === 'retention' ? (RETENTION_KEYS as readonly string[]) : section === 'limits' ? Object.keys(LIMIT_KEYS) : section === 'pool' ? ['pool', 'slots', 'spread', 'epoch'] : null
    if (known && !known.includes(k)) throw invalid(`Unknown ${section} setting "${k}".`, `Known: ${known.filter((x) => x !== 'epoch' && !(ROLLUP_KEYS as readonly string[]).includes(x)).join(', ')}.`, { field: k })
  }
  let value: unknown
  let ignored: Ignored[] = []
  if (section === 'retention') value = validateRetention(b.value, (before ?? {}) as Record<string, number>, b.confirmShorter === true)
  else if (section === 'limits') value = validateLimits(t, b.value, (before ?? {}) as Record<string, number>)
  else if (section === 'pool') value = validatePool(t, b.value, before as PoolValue | null)
  else if (section === 'notifications') {
    const n = validateNotifications(b.value, notificationsOf(before ?? DEFAULTS.notifications), c.now)
    value = n.value
    ignored = n.ignored
    // In the same transaction as the value; rolled back with it on a dry run. Never in the value or the audit row.
    if (n.secret === null) t.run('DELETE FROM tenant_meta WHERE tenant = ? AND k = ?', t.tenant, SECRET_KEY)
    else if (n.secret !== undefined) {
      t.run('INSERT INTO tenant_meta (tenant, k, v) VALUES (?, ?, ?) ON CONFLICT (tenant, k) DO UPDATE SET v = excluded.v', t.tenant, SECRET_KEY, JSON.stringify({ secret: n.secret, setAt: n.value.webhookSecretSetAt }))
    }
  } else value = validateGeneral(b.value)

  const text = JSON.stringify(value)
  const said = ignored.length ? { ignored } : {}
  if (current && current.value === text) throw new NoChange({ status: 200, body: { outcome: 'unchanged', ...shown, ...said } })
  t.run(
    'INSERT INTO settings (tenant, section, version, value, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (tenant, section) DO UPDATE SET version = excluded.version, value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by',
    t.tenant, section, version + 1, text, c.now, JSON.stringify(c.actor),
  )
  // The retention record also carries `revision` (this section's new version), which control's
  // maintenance request names, so a run can tell an older copy from the change (contracts/maintenance.ts),
  // and always the days of metrics: the janitor deletes nothing by a record without them.
  if (section === 'retention') {
    const { metric_samples_days } = effectiveOf(section, value) as Record<string, number>
    t.publish(`${section}:${t.tenant}`, { metric_samples_days, ...(value as Record<string, number>), revision: version + 1 }, c.now)
  } else if (section === 'limits' || section === 'pool') t.publish(`${section}:${t.tenant}`, value, c.now)
  // Its streams were registered before this transaction (`Tenant.registerAhead`), unless viz-ingest did
  // not say so, or this is not the map it was asked about: then the alarm asks again (D111).
  if (section === 'pool') {
    if (c.prepared === text) settleStreams(t)
    else oweStreams(t, Date.now())
  }
  t.audit(c.actor, c.now, `settings.${section}`, 'setting', section, { version, value: before }, { version: version + 1, value })
  return { status: 200, body: { outcome: 'applied', ...view(section, row(t, section), t), ...said } }
}

export const settingsOps = {
  'settings.list': list,
  'settings.get': get,
  'settings.put': put,
} satisfies Record<string, Op>
