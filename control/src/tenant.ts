import { DurableObject } from 'cloudflare:workers'
import { readDryRun } from '../../contracts/dry-run'
import { parseLimitCeilings } from '../../contracts/limits.mjs'
import { TENANT_ID } from '../../contracts/ledger'
import { openSchema, refusalOf, type SchemaState, type SchemaTooNew, SchemaTooNewError } from '../../contracts/schema'
import { type Caps, capsFrom } from './caps'
import { Problem, invalid, schemaProblem } from './errors'
import type { Actor, Identity } from './identity'
import { type TargetType, auditOps } from './ops-audit'
import { dashboardOps } from './ops-dashboards'
import { expireProposals, proposalOps } from './ops-proposals'
import { issueServiceKey, keyOps, newKey, purgeStaleSecrets } from './ops-keys'
import { closedDue } from './kept'
import { applyScopeProblem, mayApply, purgeDashboards } from './ops-dashboards'
import { notificationTarget, settingsOps } from './ops-settings'
import { SERVICE_INSTANCE, SERVICE_KEYS, type NotificationTargetResult, type ServiceKeyResult, type TenantServiceRpc } from '../../contracts/control'
import { type IntrospectionResult, type RevokeResult, type TenantOAuthRpc, type TokenRequest, type TokenResult, parseCredential } from '../../contracts/oauth'
import { type OAuthConfig, type OAuthEnv, oauthConfig } from './oauth'
import { exchangeCode, introspect, oauthDeadlines, oauthOps, prepareApprove, refreshTokens, revokeToken, sweepOAuth } from './ops-oauth'
import { type OpInput, type OpName, type OpResult, type Route, mayRepeat, parametersOf, routeOf, takesParameter } from './routes'
import { type KvState, Outbox } from './outbox'
import { TENANT_SCHEMA } from './schema'
import { askForStreams, oweStreams, retryStreams, streamsDue } from './streams'
import type { TenantPool, TenantStreamsRpc } from '../../contracts/ingest'
import { MAINTENANCE_REQUEST_VERSION, type MaintenanceRequest, RETENTION_APPLY_DELAY_S } from '../../contracts/maintenance'
import { isRecord, randomId } from './util'

export interface TenantEnv extends OAuthEnv {
  CONFIG: KVNamespace
  /**
   * The maintenance queue (viz-ingest consumes it; contracts/maintenance.ts). After publishing a
   * changed `retention:<tenant>`, control asks for the tenant's maintenance run, so the change is
   * applied within minutes even for a tenant that sends nothing (D89). Absent: a retention change
   * is applied by the tenant's next run, whatever causes it (before D89, always so).
   */
  MAINT_QUEUE?: Queue<MaintenanceRequest>
  /**
   * viz-ingest's `TenantStreams` entrypoint (contracts/ingest.ts): a tenant's streams are registered
   * through it before its senders write (D111, src/streams.ts). Absent: each stream registers when it
   * is first written to, and that write is refused once.
   */
  STREAMS?: TenantStreamsRpc
  CONTROL_CAPS?: string
  LIMIT_CEILINGS?: string
  DEFAULT_POOL?: string
}

/** One request as an operation sees it. */
export interface Ctx {
  id: Identity
  actor: Actor
  input: OpInput
  now: number
  dryRun: boolean
  /** What the operation's prepare step (`PREPARE`) made before the transaction, if it has one. */
  prepared?: unknown
}

export type Op = (t: Tenant, c: Ctx) => OpResult
export type Row = Record<string, SqlStorageValue>

const SYSTEM: Actor = { subject: 'system', kind: 'system', name: null }
/** How soon the alarm asks again for maintenance that is owed. */
const MAINT_RETRY_MS = 30_000
/** `tenant_meta` key: a maintenance request is owed for the retention record of this revision (D89; 0: none named). */
const MAINT_OWED = 'maint.owed'

/** Thrown inside the transaction to undo it and still return what would have happened. */
class Rollback extends Error {
  constructor(readonly result: OpResult) {
    super('rollback')
  }
}

/** A mutation that turned out to change nothing: no revision, no audit row. */
export class NoChange extends Rollback {}

/** Said with `"kv": "pending"`: the change is made, and yet the next requests may be answered as if it were not. */
const PENDING_NOTE =
  'KV has not taken this change yet. The change is made, and viz goes on writing it to KV: nothing needs to be sent again. Until then the services that take data and answer queries go by what KV had before, so they may refuse a new key now and then.'

const OPS: Record<OpName, Op> = {
  // mayApply: whether this caller's direct dashboard writes take effect (rather than being refused or
  // turned into proposals), so a client can know without a dry run. Depends on the tenant's settings.
  whoami: (t, c) => ({ status: 200, body: { tenant: c.id.tenant, subject: c.id.subject, kind: c.id.kind, name: c.id.name ?? null, scopes: c.id.scopes, mayApply: mayApply(t, c) } }),
  ...keyOps,
  ...dashboardOps,
  ...proposalOps,
  ...settingsOps,
  ...auditOps,
  ...oauthOps,
}

/**
 * Asynchronous work an operation needs before its transaction (which is synchronous): WebCrypto.
 * It must not read or write stored state, so nothing can change between it and the transaction
 * that depends on it.
 */
const PREPARE: Partial<Record<OpName, (t: Tenant, input: OpInput) => Promise<unknown>>> = {
  'oauth.approve': (t, input) => prepareApprove(t, input.body),
}

/**
 * What a request asks for besides its operation's own fields, settled here for every route at once:
 * whether it is a dry run, by the rule all of viz's APIs share (contracts/dry-run.ts), and that it
 * has no query parameter the route does not take, and none twice that has one value. All are refused rather than ignored, because the
 * answer would look right: the change made, or a list without the filter that was asked for.
 */
function askedOf(route: Route, input: OpInput): { dryRun: boolean } {
  let dryRun = false
  if (route.mutation) {
    const body = input.body === undefined ? {} : input.body
    if (!isRecord(body)) throw invalid('The request body must be a JSON object.', 'Send a JSON object, or no body at all.')
    const asked = readDryRun(Object.entries(input.query).flatMap(([name, values]) => values.map((v) => [name, v] as const)), body)
    if (!asked.ok) throw invalid(asked.problems[0]!.message, asked.problems[0]!.fix, { field: asked.problems[0]!.path })
    dryRun = asked.dryRun
  }
  const unknown = Object.keys(input.query).find((name) => !takesParameter(route, name))
  if (unknown !== undefined) {
    const known = parametersOf(route).map((p) => p.replace('*', '<name>'))
    throw new Problem(400, 'unknown-parameter', `Unknown query parameter "${unknown}".`, known.length ? `This request takes: ${known.join(', ')}.` : 'This request takes no query parameters; leave it out.', { field: unknown })
  }
  const twice = Object.keys(input.query).find((name) => input.query[name]!.length > 1 && !mayRepeat(route, name))
  if (twice !== undefined) throw new Problem(400, 'bad-parameter', `"${twice}" is given ${input.query[twice]!.length} times.`, 'Send it once: it has one value.', { field: twice })
  return { dryRun }
}

/**
 * Everything about one tenant that is not telemetry: API keys, dashboards and their
 * revisions, proposed changes, settings, and the audit log of all of it.
 *
 * Rules this object keeps (AGENTS.md, "Durable Objects"):
 * - SQLite is the only state. The fields below are configuration, the bound tenant read
 *   back from SQLite, counters, and the writes under way; nothing is cached that another
 *   request could change.
 * - Every statement on tenant data names the tenant in its WHERE clause.
 * - A mutation, its audit row and its KV outbox rows commit in one transaction. KV is
 *   written only afterwards, from the outbox (src/outbox.ts).
 * - One alarm, at the earliest of: a proposal expiring, a deleted dashboard due for
 *   purging, an outbox row due for another try, streams still to be registered. Absent when there is none.
 */
export class Tenant extends DurableObject<TenantEnv> implements TenantServiceRpc, TenantOAuthRpc {
  /** Replaceable in tests to make KV fail. Never state. */
  kv: KVNamespace
  /** Replaceable in tests to watch or fail the maintenance requests (D89). Never state. */
  maint: Queue<MaintenanceRequest> | undefined
  /** Replaceable in tests to watch, fail or delay the registration of the tenant's streams (D111). Never state. */
  streams: TenantStreamsRpc | undefined
  caps: Caps
  /** The tenant this object belongs to, from SQLite; '' until it is provisioned. */
  tenant = ''
  /** No storage yet (never provisioned): opened, and migrated, by `provision` only. */
  private unopened = false
  /**
   * Rows written through `run` since this object started: a request compares it before and after
   * to know whether it changed anything, so one that changed nothing writes nothing more (no alarm
   * set; review of D44, M-2). A counter of this instance's own statements, not state.
   */
  rowsWritten = 0
  /** Audit entries written since this object started; a mutation compares it before and after. */
  private audited = 0
  /** The way to KV. After `retention:<tenant>` has landed there, the tenant's maintenance run is owed. */
  private readonly outbox = new Outbox(this, (name, value) => {
    if (name === `retention:${this.tenant}`) this.oweMaintenance(value)
  })

  /** What opening storage found (contracts/schema.ts). Anything but `ok` and the object serves nothing and writes nothing. */
  schema: SchemaState = { status: 'schema_too_new', component: TENANT_SCHEMA.component, found: 0, compat: 0, known: 0, retryAfterMs: 0 }

  constructor(ctx: DurableObjectState, env: TenantEnv) {
    super(ctx, env)
    this.kv = env.CONFIG
    this.maint = env.MAINT_QUEUE
    this.streams = env.STREAMS
    this.caps = capsFrom(env.CONTROL_CAPS)
    // Versioned storage: migrate, or refuse storage a newer release wrote (contracts/COMPATIBILITY.md §2).
    // Local SQLite only, so holding off other events for it is allowed (AGENTS.md).
    void ctx.blockConcurrencyWhile(async () => {
      // An object nobody provisioned holds no storage, and opening it writes none: a credential that
      // merely names a tenant (an OAuth token is `vza1.<tenant>.…`) must not create storage for any
      // name it likes. Such an object answers "not provisioned" everywhere; `provision` opens it.
      const empty = ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' LIMIT 1").toArray().length === 0
      if (empty) {
        this.unopened = true
        // Version 0: nothing recorded, nothing to refuse. Nothing reads or writes tables until provision.
        this.schema = { status: 'ok', component: TENANT_SCHEMA.component, version: 0, compat: 0, known: TENANT_SCHEMA.migrations.length, migrated: [], adopted: false }
        return
      }
      this.schema = openSchema(ctx.storage, TENANT_SCHEMA)
      if (this.schema.status !== 'ok') return
      const bound = ctx.storage.sql.exec("SELECT tenant FROM tenant_meta WHERE k = 'bound'").toArray()[0]
      if (bound) this.tenant = bound.tenant as string
      this.outbox.opened()
    })
  }

  /** Non-null when this code may not touch the storage: every entry point answers with it and writes nothing. */
  refusal(): SchemaTooNew | null {
    return refusalOf(this.schema)
  }

  /** Where the authorization server and its one resource are, and the registration signing key (contracts/oauth.ts). */
  get oauth(): OAuthConfig {
    return oauthConfig(this.env)
  }

  // ---- SQL helpers ----

  /** One synchronous transaction. One that may have queued a KV write or moved a deadline is followed by `settle`. */
  transaction<T>(fn: () => T): T {
    const before = this.outbox.mark()
    try {
      return this.ctx.storage.transactionSync(fn)
    } catch (e) {
      this.outbox.backTo(before) // rolled back with the rest
      throw e
    }
  }

  all<T = Row>(query: string, ...bindings: SqlStorageValue[]): T[] {
    return this.ctx.storage.sql.exec(query, ...bindings).toArray() as T[]
  }

  one<T = Row>(query: string, ...bindings: SqlStorageValue[]): T | undefined {
    return this.all<T>(query, ...bindings)[0]
  }

  run(query: string, ...bindings: SqlStorageValue[]): number {
    const n = this.ctx.storage.sql.exec(query, ...bindings).rowsWritten
    this.rowsWritten += n
    return n
  }

  /**
   * The operator's ceilings (`LIMIT_CEILINGS`), by the parser edge and deploy share
   * (contracts/limits.mjs). A value it refuses is a 503 naming the variable, never "no ceilings"
   * (D85 re-check M-6: before, a parse error here read as none, while edge refused the writes).
   */
  get limitCeilings(): Record<string, number> {
    const p = parseLimitCeilings(this.env.LIMIT_CEILINGS)
    if (!p.ok) throw new Problem(503, 'limit-ceilings-unusable', `This deployment's LIMIT_CEILINGS cannot be used: ${p.error}.`, 'The operator fixes LIMIT_CEILINGS in deploy/workers.json (deploy/configure.mjs refuses a release with such a value).', {}, { 'Retry-After': '30' })
    return p.ceilings
  }

  /** The shared pool's map as edge has it (`DEFAULT_POOL`), or {} when there is none. */
  get sharedPool(): { pool?: unknown; slots?: unknown; epoch?: unknown } {
    try {
      const v: unknown = JSON.parse(this.env.DEFAULT_POOL ?? '{}')
      return typeof v === 'object' && v !== null ? v : {}
    } catch {
      return {}
    }
  }

  // ---- audit and outbox: only ever called inside a mutation's transaction ----

  audit(actor: Actor, now: number, action: string, targetType: TargetType, targetId: string, before: unknown, after: unknown): string {
    const id = `a_${randomId(22)}`
    this.run(
      'INSERT INTO audit (tenant, id, at, subject, kind, name, action, target_type, target_id, before, after) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      this.tenant, id, now, actor.subject, actor.kind, actor.name, action, targetType, targetId,
      before === null || before === undefined ? null : JSON.stringify(before),
      after === null || after === undefined ? null : JSON.stringify(after),
    )
    this.audited++
    return id
  }

  /** Queue a KV write (`value === null`: delete). `expiration` is Unix seconds. */
  publish(kvKey: string, value: unknown, now: number, expiration: number | null = null): void {
    this.outbox.queue(kvKey, value, now, expiration)
  }

  /**
   * Run a mutation: everything it writes, its one audit row and its outbox rows commit
   * together or not at all. A dry run executes the same code and then rolls back, so what
   * it reports is exactly what the real call would do.
   */
  private mutate(c: Ctx, op: Op): { result: OpResult; committed: boolean } {
    try {
      const result = this.transaction(() => {
        const audits = this.audited
        const r = op(this, c)
        const written = this.audited - audits
        if (written !== 1) throw new Error(`${written} audit rows for one mutation`)
        if (c.dryRun) throw new Rollback(r)
        return r
      })
      return { result, committed: true }
    } catch (e) {
      if (e instanceof Rollback) {
        // `dryRun` first, and no ETag of something a dry run only tried: nothing in the answer to a dry run can be used.
        const { status, body, headers, queries } = e.result
        const shown = typeof body === 'object' && body !== null ? { dryRun: c.dryRun, ...body } : body
        return { result: { status, body: shown, ...(headers && e instanceof NoChange ? { headers } : {}), ...(queries ? { queries } : {}) }, committed: false }
      }
      throw e
    }
  }

  // ---- the alarm and the outbox ----

  /** Set the one alarm to the earliest deadline, or remove it. Call synchronously after a commit. */
  private schedule(): Promise<void> {
    const t = this.tenant
    const deadlines: number[] = []
    const p = this.one<{ m: number | null }>("SELECT MIN(expires_at) AS m FROM proposals WHERE tenant = ? AND status = 'open'", t)!.m
    if (p !== null) deadlines.push(p)
    const d = this.one<{ m: number | null }>('SELECT MIN(purge_at) AS m FROM dashboards WHERE tenant = ? AND purge_at IS NOT NULL', t)!.m
    if (d !== null) deadlines.push(d)
    const closed = closedDue(this)
    if (closed !== null) deadlines.push(closed)
    const o = this.outbox.due()
    if (o !== null) deadlines.push(o)
    if (this.one('SELECT 1 AS x FROM tenant_meta WHERE tenant = ? AND k = ?', t, MAINT_OWED)) deadlines.push(Date.now() + MAINT_RETRY_MS)
    const s = streamsDue(this)
    if (s !== null) deadlines.push(s)
    deadlines.push(...oauthDeadlines(this, Date.now()))
    // What is overdue is due now. (A row queued by a release before D114 is due at 0, which `setAlarm` refuses.)
    return deadlines.length ? this.ctx.storage.setAlarm(Math.max(Date.now(), Math.min(...deadlines))) : this.ctx.storage.deleteAlarm()
  }

  /**
   * After a commit, in its turn, so that the alarm is durable with it: arm the alarm, write to KV
   * what the change queued, and say what became of that (null: it queued nothing). Only after a
   * request that wrote something: each `setAlarm` is billed as a row written, and a request that
   * changed nothing (a made-up or spent credential) must write nothing at all.
   */
  private async settle(): Promise<KvState | null> {
    const names = this.outbox.taken()
    const scheduled = this.schedule()
    const kv = names.length ? await this.outbox.send(names) : null
    await scheduled
    if (kv === null) return null
    await this.sendOwed()
    await this.schedule()
    return kv
  }

  /**
   * D89: after a changed `retention:<tenant>` is in KV, the tenant's maintenance run is asked for, so
   * the change is applied within minutes and not at the due date computed with the old policy.
   * The request is owed in `tenant_meta` (`MAINT_OWED`: the highest record revision published),
   * from the transaction that removes the record's outbox row, and sent apart from the outbox: a
   * queue that is down holds back only itself (review of D89, M-1). The one alarm retries it.
   */
  private oweMaintenance(value: string | null): void {
    let revision = 0
    try {
      const r = (JSON.parse(value ?? 'null') as { revision?: unknown } | null)?.revision
      if (typeof r === 'number' && Number.isSafeInteger(r) && r > 0) revision = r
    } catch {
      // a record without a readable revision still asks for a run; it names none
    }
    const owed = this.one<{ v: string }>('SELECT v FROM tenant_meta WHERE tenant = ? AND k = ?', this.tenant, MAINT_OWED)
    const before = owed ? Number(owed.v) || 0 : 0
    this.run('INSERT INTO tenant_meta (tenant, k, v) VALUES (?, ?, ?) ON CONFLICT (tenant, k) DO UPDATE SET v = excluded.v', this.tenant, MAINT_OWED, String(Math.max(before, revision)))
  }

  /** Send the owed maintenance request, if any; never throws (the alarm retries). Without the binding, nothing is owed for long: it is dropped, as before D89. */
  private async sendOwed(): Promise<void> {
    const owed = this.one<{ v: string }>('SELECT v FROM tenant_meta WHERE tenant = ? AND k = ?', this.tenant, MAINT_OWED)
    if (!owed) return
    if (this.maint) {
      const revision = Number(owed.v) || 0
      try {
        await this.maint.send({ v: MAINTENANCE_REQUEST_VERSION, tenant: this.tenant, ...(revision > 0 ? { retentionRevision: revision } : {}) }, { delaySeconds: RETENTION_APPLY_DELAY_S })
      } catch {
        return
      }
    }
    // Only what was sent: a revision owed meanwhile (a later change) stays owed.
    this.run('DELETE FROM tenant_meta WHERE tenant = ? AND k = ? AND v = ?', this.tenant, MAINT_OWED, owed.v)
  }

  /** Idempotent and safe to run at any time: expire proposals, purge old deleted dashboards, republish, ask again for streams still to be registered. */
  override async alarm(): Promise<void> {
    const refused = this.refusal()
    if (refused) {
      // Keep the alarm for the release that owns this storage; touch nothing else.
      await this.ctx.storage.setAlarm(Date.now() + refused.retryAfterMs)
      return
    }
    if (this.tenant === '') return
    const now = Date.now()
    this.transaction(() => {
      expireProposals(this, SYSTEM, now)
      purgeDashboards(this, SYSTEM, now)
      purgeStaleSecrets(this, now)
      sweepOAuth(this, now)
    })
    await this.outbox.sendDue(this.outbox.taken())
    await this.sendOwed()
    await retryStreams(this) // last: a key's change never waits for viz-ingest
    await this.schedule()
  }

  /**
   * Register the streams of the pool map this change would publish, before it is made (D111). The map
   * comes from a trial of the change itself (a dry run: the same code, rolled back), so what is
   * registered is what the change stores. Returns that map as stored text when all its streams are
   * registered: the change then compares it with what it really stores (`put`, ops-settings.ts), since another
   * request may have changed the setting meanwhile, and leaves a note for the alarm if they differ.
   * Throws the refusal the change itself would (an invalid map); a map that changes nothing asks nothing.
   */
  private async registerAhead(c: Ctx, op: Op): Promise<string | null> {
    const { result } = this.mutate({ ...c, dryRun: true }, op)
    const { outcome, value } = result.body as { outcome: string; value: TenantPool }
    return outcome === 'applied' && (await askForStreams(this.streams, this.tenant, value)) ? JSON.stringify(value) : null
  }

  // ---- RPC ----

  /**
   * Create the tenant and its first admin key. This is the operator's entry point and is
   * reachable only through the Durable Object binding: no HTTP route leads here, because
   * an HTTP route would have to take a tenant from the request.
   */
  async provision(tenant: string, keyName = 'first admin key'): Promise<{ key: string; id: string }> {
    if (this.unopened && TENANT_ID.test(tenant)) {
      // The first write this object ever makes: open (create) its storage now.
      this.schema = openSchema(this.ctx.storage, TENANT_SCHEMA)
      this.unopened = false
    }
    const refused = this.refusal()
    if (refused) throw new SchemaTooNewError(refused)
    if (!TENANT_ID.test(tenant)) throw new Error('tenant id must match [A-Za-z0-9_-]{1,64}')
    if (this.tenant !== '' && this.tenant !== tenant) throw new Error('this object belongs to another tenant')
    const mustBeNew = () => {
      if (this.one('SELECT id FROM keys WHERE tenant = ? LIMIT 1', tenant)) throw new Error('tenant already provisioned; create further keys through the API')
    }
    mustBeNew()
    // The streams its senders will write to, registered before anybody holds a key (D111, src/streams.ts).
    // Before the commit, so that an object lost meanwhile leaves no tenant whose only key nobody saw.
    const registered = await askForStreams(this.streams, tenant, null)
    const now = Date.now()
    const actor: Actor = { subject: 'system:provision', kind: 'system', name: null }
    const out = this.transaction(() => {
      this.run("INSERT OR IGNORE INTO tenant_meta (tenant, k, v) VALUES (?, 'bound', ?)", tenant, String(now))
      this.tenant = tenant
      mustBeNew() // again: another call may have made it meanwhile
      if (!registered) oweStreams(this, now)
      const k = newKey(this, actor, now, { name: keyName, scopes: ['admin'], kind: 'key', expiresAt: null })
      this.audit(actor, now, 'tenant.provision', 'tenant', tenant, null, { firstKey: k.view })
      return k
    })
    await this.settle()
    return { key: out.secret, id: out.view.id as string }
  }

  /** The authoritative answer for an API key that KV says is good. Null: not live. `schema_too_new`: ask again later, it is not a "no". */
  async resolveKey(tenant: string, keyId: string): Promise<{ subject: string; kind: 'agent' | 'key'; name: string; scopes: string[] } | null | SchemaTooNew> {
    const refused = this.refusal()
    if (refused) return refused
    if (this.tenant === '' || tenant !== this.tenant) return null
    const now = Date.now()
    const row = this.one<{ id: string; name: string; kind: 'agent' | 'key'; scopes: string }>(
      `SELECT k.id, k.name, k.kind, k.scopes FROM key_secrets s JOIN keys k ON k.tenant = s.tenant AND k.id = s.key
       WHERE s.tenant = ? AND s.key_id = ? AND k.disabled = 0
         AND (s.valid_until IS NULL OR s.valid_until > ?) AND (k.expires_at IS NULL OR k.expires_at > ?)`,
      this.tenant, keyId, now, now,
    )
    return row ? { subject: `key:${row.id}`, kind: row.kind, name: row.name, scopes: JSON.parse(row.scopes) as string[] } : null
  }

  /**
   * Usage reported by the data path, batched by the caller (one call per flush interval,
   * not per request). Until something calls this, "last used" and "samples, 24 h" are null.
   * Usage is telemetry about a key, not a change to it: it is not in the audit log.
   */
  async recordUsage(tenant: string, batch: { keyId: string; at: number; samples: number }[]): Promise<{ accepted: number; unknown: number } | SchemaTooNew> {
    const refused = this.refusal()
    if (refused) return refused
    if (this.tenant === '' || tenant !== this.tenant) return { accepted: 0, unknown: batch.length }
    let accepted = 0
    let unknown = 0
    const now = Date.now()
    this.transaction(() => {
      for (const u of batch) {
        const ok = typeof u.keyId === 'string' && Number.isSafeInteger(u.at) && u.at > 0 && Number.isSafeInteger(u.samples) && u.samples >= 0
        const key = ok ? this.one<{ key: string }>('SELECT key FROM key_secrets WHERE tenant = ? AND key_id = ?', this.tenant, u.keyId) : undefined
        if (!key) {
          unknown++
          continue
        }
        accepted++
        this.run(
          'INSERT INTO key_usage (tenant, key, hour, samples) VALUES (?, ?, ?, ?) ON CONFLICT (tenant, key, hour) DO UPDATE SET samples = samples + excluded.samples',
          this.tenant, key.key, Math.floor(u.at / 3_600_000), u.samples,
        )
        this.run('UPDATE keys SET last_used_at = MAX(COALESCE(last_used_at, 0), ?) WHERE tenant = ? AND id = ?', u.at, this.tenant, key.key)
      }
      this.run('DELETE FROM key_usage WHERE tenant = ? AND hour < ?', this.tenant, Math.floor(now / 3_600_000) - 48)
    })
    return { accepted, unknown }
  }

  // ---- the service surface (contracts/control.ts): reachable only through the binding ----

  /** The tenant's default notification destination, secret included. Read only. */
  async notificationTarget(tenant: string): Promise<NotificationTargetResult> {
    const refused = this.refusal()
    if (refused) return refused
    if (this.tenant === '' || tenant !== this.tenant) return { v: 1, status: 'not_provisioned' }
    return notificationTarget(this)
  }

  /** Issue (create or rotate) a service's key. The scopes are the contract's; the caller names only the service and its instance. */
  async serviceKey(tenant: string, service: string, instance: string): Promise<ServiceKeyResult> {
    const refused = this.refusal()
    if (refused) return refused
    if (this.tenant === '' || tenant !== this.tenant) return { v: 1, status: 'not_provisioned' }
    if (!Object.hasOwn(SERVICE_KEYS, service)) return { v: 1, status: 'invalid', message: `unknown service ${JSON.stringify(String(service).slice(0, 40))}` }
    if (typeof instance !== 'string' || !SERVICE_INSTANCE.test(instance)) return { v: 1, status: 'invalid', message: 'instance must be 1 to 4 digits' }
    const out = this.transaction(() => issueServiceKey(this, Date.now(), service as keyof typeof SERVICE_KEYS, instance))
    if (out.status === 'ok') await this.settle()
    return out
  }

  // ---- OAuth (contracts/oauth.ts): the token endpoint, revocation, and introspection for the resource ----

  /** The token endpoint for this tenant's codes and refresh tokens. The credential must name this tenant. */
  async oauthToken(tenant: string, req: TokenRequest): Promise<TokenResult> {
    const refused = this.refusal()
    if (refused) return refused
    if (this.tenant === '' || tenant !== this.tenant) return { v: 1, status: 'not_provisioned' }
    const r = req as Partial<TokenRequest> | null
    if (!r || typeof r !== 'object' || typeof r.grant_type !== 'string' || typeof r.client_id !== 'string') return { v: 1, status: 'error', error: 'invalid_request', description: 'grant_type and client_id are required.' }
    const presented = r.grant_type === 'authorization_code' ? r.code : r.refresh_token
    const kind = typeof presented === 'string' ? parseCredential(presented) : null
    // A credential naming another tenant can match nothing here; say so without looking.
    if (kind && kind.tenant !== this.tenant) return { v: 1, status: 'error', error: 'invalid_grant', description: 'The credential is unknown, expired or revoked.' }
    const now = Date.now()
    const before = this.rowsWritten
    let out: TokenResult
    if (r.grant_type === 'authorization_code') out = await exchangeCode(this, r as TokenRequest, now)
    else if (r.grant_type === 'refresh_token') out = await refreshTokens(this, r as TokenRequest, now)
    else return { v: 1, status: 'error', error: 'unsupported_grant_type', description: 'grant_type must be authorization_code or refresh_token.' }
    if (this.rowsWritten !== before) await this.settle()
    return out
  }

  /** RFC 7009 for this tenant's tokens. Always ok for a token it does not know. */
  async oauthRevoke(tenant: string, token: string, clientId: string): Promise<RevokeResult> {
    const refused = this.refusal()
    if (refused) return refused
    if (this.tenant === '' || tenant !== this.tenant) return { v: 1, status: 'not_provisioned' }
    const now = Date.now()
    const before = this.rowsWritten
    const dead = this.transaction(() => revokeToken(this, token, clientId, now))
    if (this.rowsWritten !== before) await this.settle()
    // Whether the token is dead now (contracts/oauth.ts RevokeResult): what control's Worker lists (D70).
    return dead === undefined ? { v: 1, status: 'ok' } : { v: 1, status: 'ok', dead }
  }

  /** For the agent surface, through control's `OAuthIntrospection` entrypoint (src/introspection.ts): is this access token live, for `resource`, and who is it. Read only. */
  async introspectAccessToken(tenant: string, token: string, resource: string): Promise<IntrospectionResult> {
    const refused = this.refusal()
    if (refused) return refused
    if (this.tenant === '' || tenant !== this.tenant) return { v: 1, status: 'not_provisioned' }
    const kind = typeof token === 'string' ? parseCredential(token) : null
    if (!kind || kind.kind !== 'access' || kind.tenant !== this.tenant || typeof resource !== 'string') return { v: 1, status: 'inactive', reason: 'unknown' }
    return introspect(this, token, resource, Date.now())
  }

  /** The identity as this object's own keys have it now, allowed to run `op`; throws the refusal otherwise. */
  private async admit(id: Identity, op: OpName): Promise<Identity> {
    if (this.tenant === '' || id.tenant !== this.tenant) throw new Problem(401, 'unauthenticated', 'The credential is not usable.', 'Use a key of a provisioned tenant.')
    // The only identity there is today is an API key (`identify`), and it is checked here, against
    // this object's own keys, whatever the caller says about it. An identity without a key is
    // refused until sign-in gives a way to check a person too: a holder of this binding cannot
    // make one up (review of D44, M-1).
    if (typeof id.keyId !== 'string') throw new Problem(401, 'unauthenticated', 'Only an API key is accepted here.', 'Send "Authorization: Bearer viz_<keyId>_<secret>".')
    // The key must still be live here, whatever KV or a cache said a moment ago.
    const live = await this.resolveKey(id.tenant, id.keyId)
    if (!live) throw new Problem(401, 'unauthenticated', 'The API key is disabled, expired or deleted.', 'Use a key that is enabled and not expired.')
    if ('status' in live) throw schemaProblem(live)
    const identity: Identity = { ...id, ...live }
    const { scopes } = routeOf(op)
    if (!scopes.some((s) => identity.scopes.includes(s))) {
      // Whoever may propose is told what to do instead.
      const instead = identity.scopes.includes('dashboards:write') ? applyScopeProblem(op) : null
      if (instead) throw instead
      throw new Problem(403, 'missing-scope', `This needs one of the scopes: ${scopes.join(', ')}.`, `Use a key that has one of: ${scopes.join(', ')}. This key has: ${identity.scopes.join(', ') || 'none'}.`, { required: scopes })
    }
    return identity
  }

  /** Run one operation of the HTTP API for an identity the Worker has established. */
  async invoke(id: Identity, op: OpName, input: OpInput): Promise<OpResult> {
    try {
      const refused = this.refusal()
      if (refused) throw schemaProblem(refused)
      const now = Date.now()
      const identity = await this.admit(id, op)
      const route = routeOf(op)
      const { dryRun } = askedOf(route, input)
      const c: Ctx = { id: identity, actor: { subject: identity.subject, kind: identity.kind, name: identity.name ?? null }, input, now, dryRun }
      const prepare = PREPARE[op]
      if (prepare) c.prepared = await prepare(this, input)
      if (!route.mutation) return OPS[op](this, c)
      if (op === 'settings.put' && input.params.section === 'pool' && !dryRun) {
        c.prepared = await this.registerAhead(c, OPS[op])
        // That took up to seconds: the key may have been disabled meanwhile, and the change is made now.
        await this.admit(id, op)
        c.now = Date.now()
      }

      const { result, committed } = this.mutate(c, OPS[op])
      const kv = committed ? await this.settle() : null
      if (kv === null || typeof result.body !== 'object' || result.body === null) return result
      return { ...result, body: { ...result.body, kv, ...(kv === 'pending' ? { note: PENDING_NOTE } : {}) } }
    } catch (e) {
      if (e instanceof Problem) return { status: e.status, body: e.body(), headers: { ...e.headers, 'Content-Type': 'application/problem+json' } }
      throw e
    }
  }
}
