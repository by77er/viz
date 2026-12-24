import { DurableObject } from 'cloudflare:workers'
import { openSchema, refusalOf, type SchemaState } from '../../contracts/schema'
import {
  IDEMPOTENCY_HEADER,
  SIGNATURE_HEADER,
  type Acknowledgement,
  type AlertActionResult,
  type AlertGeneratorV2,
  type AlertNotifyState,
  type AlertUpdateV2 as AlertUpdate,
  type DescribeItem,
  type DescribeResult,
  type IngestResult,
  type NotifierAlertV2 as NotifierAlert,
  type NotifierHealth,
  type NotifierRpcV2 as NotifierRpc,
  type OutboxEntry,
  type ReceiverSummary,
  type Silence,
  type SilenceAlertsResult,
  type SilenceInput,
  type Timeline,
  type TimelineEntry,
  type Refused,
} from '../contracts-proposal/rules.v2'
import { CONTROL_SERVICE_VERSION, type NotificationTarget, type NotificationTargetResult, type TenantServiceRpc } from '../../contracts/control'
import {
  addressesOf,
  compileConfig,
  compileSilenceMatchers,
  effectiveConfig,
  groupKey,
  groupLabels,
  inhibitedBy,
  keepSecrets,
  matchRoutes,
  receiverSummary,
  redactConfig,
  shownAddress,
  silencedBy,
  unsendable,
  validateSilence,
  type CompiledConfig,
  type CompiledSilence,
  type Integration,
  type Marks,
  type Route,
} from './amconfig'
import { jsonPayload, slackPayload, webhookPayload, type PayloadAlert } from './payload'
import { NOTIFIER_SCHEMA } from './schema'
import { signatureHeader } from './signature'
import { backoffMs, hash64, LABEL_NAME_RE, resolveObjectName, stageExpired, type Labels } from './util'

/**
 * The notifier: Alertmanager's model for one tenant, owned by a single object.
 *
 * It is a sibling of the Ruler rather than part of it because routing, grouping and above
 * all inhibition are defined over ALL of a tenant's alerts, and a tenant's rules are spread
 * over several ruler shards (`<tenant>/<n>`). One owner of group state also removes the
 * need for Alertmanager's gossip and notification-log replication. The price is a hop:
 * rulers hand transitions over through their own outbox (`Ruler.handoff`), and `ingest`
 * here is idempotent, so the hop is at-least-once with exactly-once effect.
 *
 * Time. A group is flushed only at its ticks: `anchor + k * group_interval`, where the
 * anchor is the group's creation plus `group_wait`. A flush decides from the state "as of
 * the tick": an alert counts once it was received at or before the tick, and counts as
 * resolved once its resolution was received at or before the tick. Decisions are therefore
 * a function of stored rows and the tick time, not of when the alarm happened to run, so a
 * replayed or late alarm decides the same thing, and the notification log (in the group
 * row, written in the same transaction as the outbox row) stops a second send.
 *
 * Delivery. `flush` inserts outbox rows; `drain` POSTs them. A row is deleted only after a
 * 2xx. Every attempt of one notification carries the same `Idempotency-Key`.
 */

export const DEFAULT_NOTIFIER_LIMITS = {
  maxAlerts: 5000,
  maxSilences: 1000,
  maxPayloadAlerts: 500,
  drainBatch: 25,
  /** Entries kept per monitor in the notification log; older ones are dropped and counted. */
  logLimit: 200,
  /** Monitors one notification is logged under; a group notification rarely spans more than one. */
  maxLogSubjects: 50,
  /** How long a silence made from an alert can be undone as if it had never been made. */
  undoWindowMs: 60_000,
  maxSilenceMs: 30 * 86_400_000,
}

interface StoredAlert {
  fingerprint: string
  labels: Labels
  annotations: Labels
  status: 'firing' | 'resolved'
  startsAt: number
  endsAt: number | null
  value: number
  /** Evaluation time of the last applied update. */
  at: number
  /** Clock time the firing state was first received. */
  receivedAt: number
  /** Clock time the resolution was received. */
  resolvedReceivedAt: number | null
  expiresAt: number | null
  source: string
  generator: AlertGeneratorV2
  /** Who acknowledged the alert and when. Gone when the alert resolves. */
  ack?: Acknowledgement | null
}

interface StoredSilence {
  input: SilenceInput
  updatedAt: number
  /** Present on silences made from an alert: the token that removes them while the window is open. */
  undo?: { token: string; until: number }
  /** Monitor ids whose history mentions this silence. */
  subjects?: string[]
}

interface LogEntry {
  firing: string[]
  resolved: string[]
  /** Tick of the last notification. */
  ts: number
  /** Notifications decided so far for this (group, integration). */
  n: number
}

interface GroupBody {
  routeKey: string
  receiver: string
  labels: Labels
  createdAt: number
  /** First flush time; later flushes are at `anchor + k * group_interval`. */
  anchor: number
  /** The notification log, per integration. */
  log: Record<string, LogEntry>
}

interface GroupRt {
  key: string
  route: Route
  body: GroupBody
  members: Set<string>
}

interface Decision {
  integration: Integration
  firing: string[]
  resolved: string[]
  /** Something must be recorded in the notification log. */
  update: boolean
  /** ...and a request must actually be sent. */
  send: boolean
  /** Nothing changed; `repeat_interval` passed. Acknowledged alerts are left out of a repeat. */
  repeat: boolean
  /** The firing alerts the request lists. */
  payloadFiring: string[]
}

type OutboxRow = {
  id: number
  gkey: string
  receiver: string
  integration: string
  url: string
  idem_key: string
  body: string
  status: string
  attempts: number
  created_at: number
  next_attempt_at: number
  last_error: string | null
  subjects: string | null
}

/** The part of an outbox row that says where it goes and whose history it is in: everything but the (large) body. */
type Waiting = Pick<OutboxRow, 'id' | 'receiver' | 'integration' | 'url' | 'idem_key' | 'subjects'>
const WAITING = 'id, receiver, integration, url, idem_key, subjects'

function isSubset(a: string[], b: string[]): boolean {
  if (a.length > b.length) return false
  const set = new Set(b)
  for (const x of a) if (!set.has(x)) return false
  return true
}

function errorText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 500)
}

/**
 * A delivery failure as it may be stored and shown (`last_error`, the monitors' history, the
 * outbox RPC): the error's kind and message with every URL cut out. A receiver URL can carry
 * a credential in its path or query (Slack's does), and a runtime's network error may quote
 * the URL it failed on.
 */
export function deliveryError(e: unknown): string {
  const name = e instanceof Error || e instanceof DOMException ? e.name : 'Error'
  const message = errorText(e).replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]*/gi, '<url>')
  return `${name}: ${message}`.slice(0, 300)
}

/** How often the notifier asks control for the tenant's default destination while it has work. */
export const CONTROL_REFRESH_MS = 60_000

/**
 * While the stored config is one this release cannot use (after a rollback, say), waiting
 * notifications are neither sent nor given up on: nothing says where they go. The alarm looks
 * again after this long, so they leave once a release that can read it runs.
 */
export const UNUSABLE_CONFIG_RETRY_MS = 15 * 60_000

/**
 * An alarm that failed comes back after this long, doubling to the cap. Whatever failed (storage,
 * a row that cannot be written) may fail again, and an alarm at once would do so without a pause.
 */
const ALARM_RETRY_BASE_MS = 1_000
const ALARM_RETRY_MAX_MS = 60_000

const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308])

/** What a monitor's history says of a notification whose destination was taken out of the settings while it waited. */
export const DESTINATION_REMOVED = 'the destination was removed before this could be delivered'

export interface NotifierEnv {
  /** control's `Tenant` object (contracts/control.ts), for `CONTROL_RECEIVER`'s destination. */
  TENANT?: DurableObjectNamespace
  VIZ_STAGE_EXPIRES_AT?: string
}

/** The copy of control's destination kept in `meta` (k `control_target`), so a control outage changes nothing. */
interface ControlCopy {
  version: number
  target: NotificationTarget | null
}

export class Notifier extends DurableObject<NotifierEnv> implements NotifierRpc {
  protected tenant = ''
  /** What opening storage found. Anything but `ok`: every RPC answers `schema_too_new` and nothing is written. */
  private schema: SchemaState = { status: 'schema_too_new', component: NOTIFIER_SCHEMA.component, found: 0, compat: 0, known: 0, retryAfterMs: 0 }
  private cfg: CompiledConfig | null = null
  /** A config of the tenant's own is stored, and this release cannot use it (`cfg` is null then too). */
  private unusable = false
  private alerts = new Map<string, StoredAlert>()
  private silences = new Map<string, StoredSilence & { compiled: CompiledSilence }>()
  private groups = new Map<string, GroupRt>()
  private nextOutboxId = 1
  private silenceCounter = 0
  /** control's destination as last stored (`meta` `control_target`); rebuilt in `load`. */
  private control: ControlCopy | null = null
  /** When control was last asked (memory only: after an eviction it is asked again, which is harmless). */
  private controlAskedAt = -Infinity
  /** Alarms in a row that failed (memory only: after an eviction the back-off starts again). */
  private alarmFailures = 0
  private counters = { sqlRowsWritten: 0, alarmsSet: 0, delivered: 0, attempts: 0 }

  constructor(ctx: DurableObjectState, env: NotifierEnv) {
    super(ctx, env)
    // The object's name IS the tenant.
    // Versioned storage (contracts/COMPATIBILITY.md §2): migrate, or refuse storage a newer
    // release wrote. Local SQLite only, so holding other events off for it is allowed.
    void ctx.blockConcurrencyWhile(async () => {
      this.schema = openSchema(ctx.storage, NOTIFIER_SCHEMA)
      if (this.schema.status !== 'ok') return
      // The object's own identity, not tenant data: one row, written with the first config.
      this.tenant = resolveObjectName(ctx.id.name, ctx.storage.sql.exec<{ name: string }>(`SELECT name FROM self`).toArray()[0]?.name)
      this.load()
    })
  }

  // ───────────────────────── injection points ─────────────────────────

  protected now(): number {
    return Date.now()
  }

  /** The outbound HTTP client. Tests substitute a fake receiver. */
  protected fetcher(): (url: string, init: RequestInit) => Promise<Response> {
    return (url, init) => fetch(url, init)
  }

  /** Fault-injection point for crash tests. Does nothing in production. */
  protected fault(_point: 'control-commit' | 'flush-commit' | 'flush-committed' | 'sent' | 'ack-commit'): void {}

  /** The tenant's default destination, from its control plane. Rejects when there is no binding or it cannot be reached. */
  protected controlTarget(): Promise<NotificationTargetResult> {
    const ns = this.env?.TENANT
    if (!ns) return Promise.reject(new Error('no TENANT binding'))
    return (ns.get(ns.idFromName(this.tenant)) as unknown as TenantServiceRpc).notificationTarget(this.tenant)
  }

  /** An unguessable token. Not derived from the clock or from data: it must not be predictable. */
  protected token(): string {
    return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
  }

  // ───────────────────────── storage ─────────────────────────

  private exec<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: SqlStorageValue[]): T[] {
    const cursor = this.ctx.storage.sql.exec<T>(query, ...bindings)
    const rows = cursor.toArray()
    this.counters.sqlRowsWritten += cursor.rowsWritten
    return rows
  }

  private putAlert(a: StoredAlert): void {
    this.exec(`INSERT INTO alert (tenant, fp, body) VALUES (?, ?, ?) ON CONFLICT (tenant, fp) DO UPDATE SET body = excluded.body`, this.tenant, a.fingerprint, JSON.stringify(a))
  }

  private putGroup(g: GroupRt): void {
    this.exec(`INSERT INTO agg_group (tenant, gkey, body) VALUES (?, ?, ?) ON CONFLICT (tenant, gkey) DO UPDATE SET body = excluded.body`, this.tenant, g.key, JSON.stringify(g.body))
  }

  private load(): void {
    const t = this.tenant
    const cfg = this.exec<{ v: string }>(`SELECT v FROM meta WHERE tenant = ? AND k = 'config'`, t)[0]
    const control = this.exec<{ v: string }>(`SELECT v FROM meta WHERE tenant = ? AND k = 'control_target'`, t)[0]
    this.control = control ? (JSON.parse(control.v) as ControlCopy) : null
    this.cfg = effectiveConfig(cfg ? JSON.parse(cfg.v) : null, this.control?.target ?? null)
    this.unusable = cfg !== undefined && this.cfg === null
    for (const r of this.exec<{ body: string }>(`SELECT body FROM alert WHERE tenant = ?`, t)) {
      const a = JSON.parse(r.body) as StoredAlert
      this.alerts.set(a.fingerprint, a)
    }
    for (const r of this.exec<{ id: string; body: string }>(`SELECT id, body FROM silence WHERE tenant = ?`, t)) {
      const s = JSON.parse(r.body) as StoredSilence
      this.silences.set(r.id, { ...s, compiled: { id: r.id, matchers: compileSilenceMatchers(s.input.matchers), startsAt: s.input.startsAt, endsAt: s.input.endsAt } })
    }
    const bodies = new Map(this.exec<{ gkey: string; body: string }>(`SELECT gkey, body FROM agg_group WHERE tenant = ?`, t).map((r) => [r.gkey, JSON.parse(r.body) as GroupBody]))
    this.rebuildGroups(bodies)
    this.nextOutboxId = (this.exec<{ top: number | null }>(`SELECT MAX(id) AS top FROM outbox WHERE tenant = ?`, t)[0]?.top ?? 0) + 1
  }

  /** Derive group membership from the routing tree, attaching the stored group rows. */
  private rebuildGroups(bodies: Map<string, GroupBody>): void {
    this.groups.clear()
    if (!this.cfg) return
    for (const a of this.alerts.values()) {
      for (const route of matchRoutes(this.cfg.root, a.labels)) {
        const labels = groupLabels(route, a.labels)
        const key = groupKey(route, labels)
        let g = this.groups.get(key)
        if (!g) {
          const body = bodies.get(key)
          if (!body) continue
          this.groups.set(key, (g = { key, route, body, members: new Set() }))
        }
        g.members.add(a.fingerprint)
      }
    }
  }

  /** A transaction failed after memory was touched: storage is the truth, start again from it. */
  private reset(): void {
    this.cfg = null
    this.alerts.clear()
    this.silences.clear()
    this.groups.clear()
    this.load()
  }

  /**
   * Inside a transaction: add entries to a monitor's notification log. One row per monitor,
   * at most `logLimit` entries; what falls off the front is counted in `dropped`.
   */
  private appendLog(monitor: string, entries: TimelineEntry[]): void {
    if (entries.length === 0) return
    const log = this.readLog(monitor)
    log.entries.push(...entries)
    const over = log.entries.length - DEFAULT_NOTIFIER_LIMITS.logLimit
    if (over > 0) {
      log.entries.splice(0, over)
      log.dropped += over
    }
    this.writeLog(monitor, log)
  }

  private readLog(monitor: string): Timeline {
    const row = this.exec<{ body: string }>(`SELECT body FROM notify_log WHERE tenant = ? AND monitor = ?`, this.tenant, monitor)[0]
    return row ? (JSON.parse(row.body) as Timeline) : { entries: [], dropped: 0 }
  }

  private writeLog(monitor: string, log: Timeline): void {
    this.exec(`INSERT INTO notify_log (tenant, monitor, body) VALUES (?, ?, ?) ON CONFLICT (tenant, monitor) DO UPDATE SET body = excluded.body`, this.tenant, monitor, JSON.stringify(log))
  }

  /** Fingerprints by the monitor that generated them (alerts of plain rules have none). */
  private bySubject(fps: Iterable<string>): Map<string, string[]> {
    const out = new Map<string, string[]>()
    for (const fp of fps) {
      const m = this.alerts.get(fp)?.generator.monitor
      if (m === undefined) continue
      const list = out.get(m)
      if (list) list.push(fp)
      else if (out.size < DEFAULT_NOTIFIER_LIMITS.maxLogSubjects) out.set(m, [fp])
    }
    return out
  }

  /** Every RPC asks this first: storage this code may not touch, or another tenant's object. */
  private wrongTenant(tenant: string): Refused | null {
    const refused = refusalOf(this.schema)
    if (refused) return refused
    return this.tenant !== '' && tenant === this.tenant ? null : { status: 'wrong_tenant' }
  }

  // ───────────────────────── control's destination ─────────────────────────

  /**
   * Ask control for the tenant's default destination at most every `CONTROL_REFRESH_MS`, and
   * when it changed, store the copy and route by it (as `setConfig` does). Any failure keeps
   * the stored copy: a control outage changes no routing. Nothing of it is logged. True when the
   * routing changed: there may be something to send sooner than the alarm is set for (`rearm`).
   */
  private async refreshControl(now: number): Promise<boolean> {
    if (this.tenant === '' || now - this.controlAskedAt < CONTROL_REFRESH_MS) return false
    this.controlAskedAt = now
    let r: NotificationTargetResult
    try {
      r = await this.controlTarget()
    } catch {
      return false
    }
    if (!r || r.status !== 'ok' || r.v !== CONTROL_SERVICE_VERSION) return false
    const next: ControlCopy = { version: r.version, target: r.target }
    if (JSON.stringify(next) === JSON.stringify(this.control)) return false
    if (this.control === null && next.target === null) return false
    const own = this.exec<{ v: string }>(`SELECT v FROM meta WHERE tenant = ? AND k = 'config'`, this.tenant)[0]
    const cfg = effectiveConfig(own ? JSON.parse(own.v) : null, next.target)
    const bodies = new Map([...this.groups.values()].map((g) => [g.key, g.body]))
    try {
      this.ctx.storage.transactionSync(() => {
        this.exec(`INSERT OR IGNORE INTO self (one, name) VALUES (1, ?)`, this.tenant)
        this.exec(`INSERT INTO meta (tenant, k, v) VALUES (?, 'control_target', ?) ON CONFLICT (tenant, k) DO UPDATE SET v = excluded.v`, this.tenant, JSON.stringify(next))
        this.control = next
        const before = this.cfg
        this.cfg = cfg
        this.unusable = own !== undefined && cfg === null
        this.rebuildGroups(bodies)
        for (const key of bodies.keys()) if (!this.groups.has(key)) this.exec(`DELETE FROM agg_group WHERE tenant = ? AND gkey = ?`, this.tenant, key)
        for (const a of this.alerts.values()) if (a.status === 'firing') this.joinGroups(a, now)
        this.settleAll(before, now)
        this.fault('control-commit')
      })
    } catch (e) {
      this.reset()
      throw e
    }
    return true
  }

  // ───────────────────────── grouping and decisions ─────────────────────────

  /** Inside a transaction: make sure the groups a firing alert belongs to exist, and add it to them. */
  private joinGroups(a: StoredAlert, now: number): void {
    if (!this.cfg) return
    for (const route of matchRoutes(this.cfg.root, a.labels)) {
      const labels = groupLabels(route, a.labels)
      const key = groupKey(route, labels)
      let g = this.groups.get(key)
      if (!g) {
        // Alertmanager: a new group waits `group_wait`, unless the alert has already been
        // firing for longer than that, in which case it is flushed at once.
        const anchor = a.startsAt + route.groupWaitMs < now ? now : now + route.groupWaitMs
        g = { key, route, body: { routeKey: route.key, receiver: route.receiver, labels, createdAt: now, anchor, log: {} }, members: new Set() }
        this.putGroup(g)
        this.groups.set(key, g)
      }
      g.members.add(a.fingerprint)
    }
  }

  /** The latest flush tick of `g` at or before `t`, or null before its first flush. */
  private tickAt(g: GroupRt, t: number): number | null {
    if (t < g.body.anchor) return null
    return g.body.anchor + Math.floor((t - g.body.anchor) / g.route.groupIntervalMs) * g.route.groupIntervalMs
  }

  /** The first flush tick of `g` at or after `t`. */
  private tickAtOrAfter(g: GroupRt, t: number): number {
    if (t <= g.body.anchor) return g.body.anchor
    return g.body.anchor + Math.ceil((t - g.body.anchor) / g.route.groupIntervalMs) * g.route.groupIntervalMs
  }

  private firingAsOf(a: StoredAlert, tick: number): boolean {
    return a.receivedAt <= tick && !(a.status === 'resolved' && (a.resolvedReceivedAt as number) <= tick)
  }

  private *sourcesAsOf(tick: number): Iterable<StoredAlert> {
    for (const a of this.alerts.values()) if (this.firingAsOf(a, tick)) yield a
  }

  private muted(a: StoredAlert, tick: number): boolean {
    if (silencedBy(this.compiledSilences(), a.labels, tick).length > 0) return true
    return this.cfg !== null && this.cfg.inhibit.length > 0 && inhibitedBy(this.cfg.inhibit, a.labels, this.sourcesAsOf(tick)) !== null
  }

  private *compiledSilences(): Iterable<CompiledSilence> {
    for (const s of this.silences.values()) yield s.compiled
  }

  /**
   * What a flush of `g` at `tick` must do, per integration. This is Alertmanager's
   * pipeline: mute (inhibition, silences), then the dedup stage's `needsUpdate` against
   * the notification log.
   */
  private decide(g: GroupRt, tick: number): Decision[] {
    const firing: string[] = []
    const resolved: string[] = []
    for (const fp of g.members) {
      const a = this.alerts.get(fp)
      if (!a || a.receivedAt > tick) continue
      if (this.muted(a, tick)) continue
      if (this.firingAsOf(a, tick)) firing.push(fp)
      else resolved.push(fp)
    }
    firing.sort()
    resolved.sort()
    const out: Decision[] = []
    // Every alert is muted (or not yet visible): the pipeline stops, the log is untouched.
    if (firing.length === 0 && resolved.length === 0) return out
    for (const integration of this.cfg?.receivers.get(g.route.receiver) ?? []) {
      const entry = g.body.log[integration.key]
      let update: boolean
      let repeat = false
      let payloadFiring = firing
      if (!entry) update = firing.length > 0
      else if (!isSubset(firing, entry.firing)) update = true
      // No firing alerts now: notify only if the last notification had some (the resolve).
      else if (firing.length === 0) update = entry.firing.length > 0
      else if (integration.sendResolved && !isSubset(resolved, entry.resolved)) update = true
      else {
        // Nothing changed: repeat once `repeat_interval` has passed since the last
        // notification, but only for alerts nobody has acknowledged. An acknowledgement
        // counts from the moment it is stored, whatever tick is being decided: once a
        // person has taken the alert, no repeat for it may leave, not even a late one.
        payloadFiring = firing.filter((fp) => !this.alerts.get(fp)?.ack)
        update = repeat = entry.ts + g.route.repeatIntervalMs <= tick && payloadFiring.length > 0
      }
      // A receiver that does not want resolved notifications gets nothing when no alert is
      // firing, but the log still moves on, as in Alertmanager.
      const send = update && (integration.sendResolved || firing.length > 0)
      out.push({ integration, firing, resolved: integration.sendResolved ? resolved : [], update, send, repeat, payloadFiring: repeat ? payloadFiring : firing })
    }
    return out
  }

  /** One flush pass over every group whose tick has come. Decisions and outbox rows commit together. */
  private flush(now: number): void {
    if (!this.cfg) return
    const cfg = this.cfg
    const t = this.tenant
    const plans: { g: GroupRt; tick: number; decisions: Decision[] }[] = []
    for (const g of this.groups.values()) {
      const tick = this.tickAt(g, now)
      if (tick === null) continue
      plans.push({ g, tick, decisions: this.decide(g, tick).filter((d) => d.update) })
    }
    // Resolved alerts leave once every group that holds them has flushed past the resolution.
    // With inhibition rules they stay one more `group_interval` (the longest in the tree):
    // until then some group's latest tick may predate the resolution, and that tick must
    // still see the alert as a firing inhibitor.
    const ticks = new Map(plans.map((p) => [p.g.key, p.tick]))
    const gone: string[] = []
    for (const a of this.alerts.values()) {
      if (a.status !== 'resolved') continue
      let held = now < this.forgetAt(a)
      for (const g of this.groups.values()) {
        if (!g.members.has(a.fingerprint)) continue
        const tick = ticks.get(g.key)
        if (tick === undefined || tick < (a.resolvedReceivedAt as number)) held = true
      }
      if (!held) gone.push(a.fingerprint)
    }
    if (gone.length === 0 && plans.every((p) => p.decisions.length === 0)) return

    const goneSet = new Set(gone)
    const emptied: GroupRt[] = []
    const newLogs: { g: GroupRt; log: Record<string, LogEntry> }[] = []
    let nextId = this.nextOutboxId
    const history = new Map<string, TimelineEntry[]>()
    this.ctx.storage.transactionSync(() => {
      for (const { g, tick, decisions } of plans) {
        let newLog: Record<string, LogEntry> | null = null
        if (decisions.length > 0) {
          const log = (newLog = { ...g.body.log })
          for (const d of decisions) {
            const n = (log[d.integration.key]?.n ?? 0) + 1
            log[d.integration.key] = { firing: d.firing, resolved: d.resolved, ts: tick, n }
            if (!d.send) continue
            const alerts: PayloadAlert[] = [...d.payloadFiring, ...d.resolved].map((fp) => {
              const a = this.alerts.get(fp) as StoredAlert
              const isFiring = this.firingAsOf(a, tick)
              return { fingerprint: fp, labels: a.labels, annotations: a.annotations, status: isFiring ? 'firing' : 'resolved', startsAt: a.startsAt, endsAt: isFiring ? null : a.endsAt, value: a.value }
            })
            const group = { groupKey: g.key, receiver: g.route.receiver, groupLabels: g.body.labels, externalUrl: cfg.externalUrl }
            const cap = d.integration.maxAlerts > 0 ? Math.min(d.integration.maxAlerts, DEFAULT_NOTIFIER_LIMITS.maxPayloadAlerts) : DEFAULT_NOTIFIER_LIMITS.maxPayloadAlerts
            // Deterministic and attempt-independent: the same decision always yields this key.
            const state = hash64(`${d.firing.join(',')}|${d.resolved.join(',')}`)
            // `createdAt` tells apart two lives of the same group key: the log, and with it
            // `n`, starts again when a group empties and is later recreated.
            const seed = `${t}\n${g.route.receiver}\n${d.integration.key}\n${g.key}\n${g.body.createdAt}\n${state}\n${n}`
            const idem = hash64(seed) + hash64(`viz-notification\n${seed}`)
            // Built once, here, and stored: every attempt sends these bytes.
            const body =
              d.integration.kind === 'slack' ? slackPayload(group, alerts, d.integration.channel, tick)
              : d.integration.format === 'json' ? jsonPayload(group, alerts, idem, cap)
              : webhookPayload(group, alerts, cap)
            // History, per monitor: who was told what, by which channel, under which key.
            const subjects = this.bySubject([...d.payloadFiring, ...d.resolved])
            for (const [monitor, fps] of subjects) {
              const list = history.get(monitor) ?? []
              history.set(monitor, list)
              list.push({
                // The clock time of the decision, not the tick it was decided for: a repeat
                // released by an un-acknowledgement must read as coming after it.
                at: now, source: 'notifier', kind: 'notified', receiver: g.route.receiver, integration: d.integration.key, channel: d.integration.channel,
                status: d.payloadFiring.length > 0 ? 'firing' : 'resolved', repeat: d.repeat, fingerprints: fps, idempotencyKey: idem, deliveredAt: null, failed: null,
              })
            }
            this.exec(`INSERT INTO outbox (tenant, id, gkey, receiver, integration, url, idem_key, body, status, attempts, created_at, next_attempt_at, last_error, subjects)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, NULL, ?)`,
              t, nextId++, g.key, g.route.receiver, d.integration.key, d.integration.url, idem, JSON.stringify(body), now, now, subjects.size > 0 ? JSON.stringify([...subjects.keys()]) : null)
          }
          newLogs.push({ g, log })
        }
        let remaining = 0
        for (const fp of g.members) if (!goneSet.has(fp)) remaining++
        if (remaining === 0) {
          this.exec(`DELETE FROM agg_group WHERE tenant = ? AND gkey = ?`, t, g.key)
          emptied.push(g)
        } else if (newLog) {
          this.exec(`UPDATE agg_group SET body = ? WHERE tenant = ? AND gkey = ?`, JSON.stringify({ ...g.body, log: newLog }), t, g.key)
        }
      }
      for (const fp of gone) this.exec(`DELETE FROM alert WHERE tenant = ? AND fp = ?`, t, fp)
      for (const [monitor, entries] of history) this.appendLog(monitor, entries)
      this.fault('flush-commit')
    })
    // Committed: adopt in memory.
    this.nextOutboxId = nextId
    for (const { g, log } of newLogs) g.body.log = log
    for (const fp of gone) {
      this.alerts.delete(fp)
      for (const g of this.groups.values()) g.members.delete(fp)
    }
    for (const g of emptied) this.groups.delete(g.key)
  }

  /** Earliest time a resolved alert may be forgotten (see `flush`). */
  private forgetAt(a: StoredAlert): number {
    return (a.resolvedReceivedAt as number) + (this.cfg && this.cfg.inhibit.length > 0 ? this.cfg.maxGroupIntervalMs : 0)
  }

  /** Heartbeat alerts (the dead-man's switch) that were not refreshed in time resolve themselves. */
  private expire(now: number): void {
    const due = [...this.alerts.values()].filter((a) => a.status === 'firing' && a.expiresAt !== null && a.expiresAt <= now)
    if (due.length === 0) return
    const next = due.map((a): StoredAlert => ({ ...a, status: 'resolved', endsAt: a.expiresAt, at: a.expiresAt as number, resolvedReceivedAt: now, expiresAt: null, ack: null }))
    this.ctx.storage.transactionSync(() => {
      for (const a of next) this.putAlert(a)
    })
    for (const a of next) this.alerts.set(a.fingerprint, a)
  }

  // ───────────────────────── delivery ─────────────────────────

  /**
   * Where a stored notification goes under the current config; null when it has no destination any
   * more. Its address decides: while the receiver still has it, that is where it goes, wherever in
   * the list it stands now. An address that is gone was either replaced, and the notification goes
   * to the one now in its place, or removed. `before` is the config before a change: with it, a
   * neighbour that moved up into the place is not taken for a replacement (it has notifications of
   * its own).
   */
  private destinationOf(row: Waiting, before: CompiledConfig | null): Integration | null {
    const list = this.cfg?.receivers.get(row.receiver) ?? []
    const here = list.find((i) => i.key === row.integration)
    if (here?.url === row.url) return here
    const moved = list.find((i) => i.url === row.url && row.integration.startsWith(`${i.kind}[`))
    if (moved) return moved
    if (!here || before?.receivers.get(row.receiver)?.some((i) => i.url === here.url)) return null
    return here
  }

  /** `destinationOf`, or why the notification goes nowhere: it has no destination, or one nothing can arrive at. */
  private resolve(row: Waiting, before: CompiledConfig | null): { to: Integration } | { why: string } {
    const to = this.destinationOf(row, before)
    if (to === null) return { why: DESTINATION_REMOVED }
    const why = unsendable(to)
    return why === null ? { to } : { why }
  }

  /**
   * Inside a transaction: waiting notifications follow their destinations. One whose address was
   * replaced starts afresh there, because the new address has not failed yet. One that goes
   * nowhere is given up on, with the reason on the monitors' history: nothing more is sent to an
   * address the tenant took out of its settings, and nothing is tried again and again at one that
   * cannot be reached. Returns the destination of each row.
   */
  private settle(rows: Waiting[], before: CompiledConfig | null, now: number): (Integration | null)[] {
    if (this.unusable) return rows.map(() => null)
    const t = this.tenant
    const lost = new Map<string, Waiting[]>()
    const out = rows.map((row) => {
      const r = this.resolve(row, before)
      if ('why' in r) {
        lost.set(r.why, [...(lost.get(r.why) ?? []), row])
        this.exec(`UPDATE outbox SET status = 'dead', last_error = ? WHERE tenant = ? AND id = ?`, r.why, t, row.id)
        return null
      }
      const { to } = r
      if (to.url !== row.url) {
        this.exec(`UPDATE outbox SET url = ?, integration = ?, attempts = 0, next_attempt_at = ? WHERE tenant = ? AND id = ?`, to.url, to.key, now, t, row.id)
      } else if (to.key !== row.integration) {
        this.exec(`UPDATE outbox SET integration = ? WHERE tenant = ? AND id = ?`, to.key, t, row.id)
      }
      return to
    })
    for (const [failed, gone] of lost) this.markLog(gone, { failed })
    return out
  }

  /** Inside the transaction that changes the config: settle every notification still waiting. */
  private settleAll(before: CompiledConfig | null, now: number): void {
    this.settle(this.exec<Waiting>(`SELECT ${WAITING} FROM outbox WHERE tenant = ? AND status = 'pending' ORDER BY id`, this.tenant), before, now)
  }

  /**
   * Send what is due. A row leaves the outbox only after the receiver said 2xx. Every row that is
   * due is taken (sent, or given up on), so the time of the earliest one is always a time worth an
   * alarm (`rearm`); the exception is a config this release cannot use, and `rearm` knows it.
   */
  private async drain(now: number): Promise<void> {
    if (this.unusable) return
    const t = this.tenant
    const due = this.exec<{ id: number }>(
      `SELECT id FROM outbox WHERE tenant = ? AND status = 'pending' AND next_attempt_at <= ? ORDER BY id LIMIT ?`, t, now, DEFAULT_NOTIFIER_LIMITS.drainBatch)
    for (const { id } of due) {
      // Read again for every send: while one request is out the config can change, and a waiting row with it.
      const row = this.exec<OutboxRow>(`SELECT * FROM outbox WHERE tenant = ? AND id = ? AND status = 'pending' AND next_attempt_at <= ?`, t, id, now)[0]
      if (!row) continue
      // Usually settled when the config changed; this catches rows an earlier release left without a destination.
      const [to] = this.ctx.storage.transactionSync(() => this.settle([row], null, now))
      if (!to) continue
      const { delivery } = this.cfg as CompiledConfig
      let ok = false
      let permanent = false
      let error = ''
      this.counters.attempts++
      // A timer that is cleared as soon as the request settles: `AbortSignal.timeout` would
      // keep the object in memory (and billed) for the full timeout after every send.
      const abort = new AbortController()
      const timer = setTimeout(() => abort.abort(new DOMException('receiver did not answer in time', 'TimeoutError')), delivery.timeoutMs)
      try {
        const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'viz-notifier', [IDEMPOTENCY_HEADER]: row.idem_key }
        // The secret is read from the config at send time; it is never copied into the outbox row.
        if (to.secret) headers[SIGNATURE_HEADER] = await signatureHeader(to.secret, now, row.idem_key, row.body)
        const res = await this.fetcher()(to.url, {
          method: 'POST',
          headers,
          body: row.body,
          // The rule for addresses holds for the one that was saved, not for wherever that one points on to.
          redirect: 'manual',
          signal: abort.signal,
        })
        ok = res.ok
        if (!ok) {
          error = `HTTP ${res.status}${REDIRECTS.has(res.status) ? ': the receiver points to another address, and viz does not follow; save the address it points to' : ''}`
          // The receiver rejected the request itself, or is somewhere else: sending it again cannot help.
          permanent = res.status < 500 && res.status !== 408 && res.status !== 429
        }
        await res.body?.cancel()
      } catch (e) {
        error = deliveryError(e)
      } finally {
        clearTimeout(timer)
      }
      this.fault('sent')
      const attempts = (to.url === row.url ? row.attempts : 0) + 1
      if (ok) {
        this.ctx.storage.transactionSync(() => {
          this.exec(`DELETE FROM outbox WHERE tenant = ? AND id = ?`, t, row.id)
          this.markLog([row], { deliveredAt: now })
        })
        this.counters.delivered++
        continue
      }
      // A failure counts against the address it was sent to: a row that was given up on or moved
      // to another address while the request was out keeps what the config change made of it.
      const dead = permanent || attempts >= delivery.maxAttempts
      const next = now + backoffMs(attempts, delivery.baseBackoffMs, delivery.maxBackoffMs, row.idem_key)
      this.ctx.storage.transactionSync(() => {
        const hit = this.exec(`UPDATE outbox SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ? WHERE tenant = ? AND id = ? AND status = 'pending' AND url = ? RETURNING id`,
          dead ? 'dead' : 'pending', attempts, dead ? row.next_attempt_at : next, error, t, row.id, to.url)
        if (dead && hit.length > 0) this.markLog([row], { failed: error })
      })
    }
  }

  /** Inside a transaction: record on the monitors' history that notifications were delivered, or given up on. */
  private markLog(rows: Waiting[], patch: { deliveredAt?: number; failed?: string }): void {
    const keys = new Map<string, Set<string>>()
    for (const row of rows) {
      for (const monitor of row.subjects ? (JSON.parse(row.subjects) as string[]) : []) keys.set(monitor, (keys.get(monitor) ?? new Set()).add(row.idem_key))
    }
    for (const [monitor, idem] of keys) {
      const log = this.readLog(monitor)
      let changed = false
      for (const e of log.entries) {
        if (e.kind !== 'notified' || !idem.has(e.idempotencyKey)) continue
        if (patch.deliveredAt !== undefined && e.deliveredAt === null) {
          e.deliveredAt = patch.deliveredAt
          e.failed = null
          changed = true
        }
        if (patch.failed !== undefined && e.deliveredAt === null) {
          e.failed = patch.failed
          changed = true
        }
      }
      if (changed) this.writeLog(monitor, log)
    }
  }

  // ───────────────────────── the alarm ─────────────────────────

  async alarm(): Promise<void> {
    const refused = refusalOf(this.schema)
    if (refused) {
      // Keep the alarm for the release that owns this storage; touch nothing else.
      await this.ctx.storage.setAlarm(Date.now() + refused.retryAfterMs)
      return
    }
    // A staged trial past its deadline stops by itself (AGENTS.md: timers end at a deadline).
    if (stageExpired(this.env?.VIZ_STAGE_EXPIRES_AT, Date.now())) {
      await this.ctx.storage.deleteAlarm()
      return
    }
    const now = this.now()
    let failed = true
    try {
      await this.refreshControl(now)
      this.expire(now)
      this.flush(now)
      this.fault('flush-committed')
      await this.drain(now)
      failed = false
    } finally {
      // What committed is durable and the rest is decided again, so coming back is safe; just not at once.
      this.alarmFailures = failed ? this.alarmFailures + 1 : 0
      await this.rearm(now, failed ? now + backoffMs(this.alarmFailures, ALARM_RETRY_BASE_MS, ALARM_RETRY_MAX_MS, `${this.tenant}/alarm`) : undefined)
    }
  }

  /** One alarm at the earliest time anything can change, but not before `notBefore`; none when nothing can. */
  private async rearm(now: number, notBefore = -Infinity): Promise<void> {
    let at = Infinity
    const pending = this.exec<{ next: number | null }>(`SELECT MIN(next_attempt_at) AS next FROM outbox WHERE tenant = ? AND status = 'pending'`, this.tenant)[0]?.next
    // `drain` takes whatever is due, except under a config this release cannot use: never arm for a time it would pass over.
    if (pending !== null && pending !== undefined) at = this.unusable ? Math.max(pending, now + UNUSABLE_CONFIG_RETRY_MS) : pending
    for (const a of this.alerts.values()) {
      if (a.status === 'firing' && a.expiresAt !== null) at = Math.min(at, a.expiresAt)
      if (a.status === 'resolved' && this.forgetAt(a) > now) at = Math.min(at, this.forgetAt(a))
    }
    const boundaries: number[] = []
    for (const s of this.silences.values()) {
      if (s.compiled.startsAt > now) boundaries.push(s.compiled.startsAt)
      if (s.compiled.endsAt > now) boundaries.push(s.compiled.endsAt)
    }
    for (const g of this.groups.values()) {
      if (g.body.anchor > now) {
        at = Math.min(at, g.body.anchor)
        continue
      }
      const tick = this.tickAt(g, now) as number
      // The tick that is already due still has something to do (an update arrived exactly on it).
      if (this.decide(g, tick).some((d) => d.update)) {
        at = Math.min(at, now)
        continue
      }
      const nextTick = tick + g.route.groupIntervalMs
      let hasResolved = false
      for (const fp of g.members) if (this.alerts.get(fp)?.status === 'resolved') hasResolved = true
      if (hasResolved || this.decide(g, nextTick).some((d) => d.update)) {
        at = Math.min(at, nextTick)
        continue
      }
      for (const e of Object.values(g.body.log)) {
        // A repeat that is already overdue and still not sent is muted; a silence boundary
        // or an alert change, not the passing of time, is what will release it.
        const repeatAt = this.tickAtOrAfter(g, e.ts + g.route.repeatIntervalMs)
        if (e.firing.length > 0 && repeatAt > now) at = Math.min(at, repeatAt)
      }
      for (const b of boundaries) at = Math.min(at, this.tickAtOrAfter(g, b))
    }
    at = Math.max(at, notBefore)
    const cur = await this.ctx.storage.getAlarm()
    if (at === Infinity) {
      if (cur !== null) await this.ctx.storage.deleteAlarm()
    } else if (cur !== at) {
      this.counters.alarmsSet++
      await this.ctx.storage.setAlarm(at)
    }
  }

  // ───────────────────────── RPC ─────────────────────────

  /** The config as it was saved, null when the tenant has none of its own. */
  private storedConfig(): unknown {
    const row = this.exec<{ v: string }>(`SELECT v FROM meta WHERE tenant = ? AND k = 'config'`, this.tenant)[0]
    return row ? JSON.parse(row.v) : null
  }

  /**
   * The mark of every address in `config` (contracts/rules.ts `WebhookConfig.url`). Random, so it
   * says nothing about the address, and stored, so an address keeps it for as long as the config
   * holds it. One saved by an earlier release gets its marks when it is first shown.
   */
  private marks(config: unknown): Marks {
    const row = this.exec<{ v: string }>(`SELECT v FROM meta WHERE tenant = ? AND k = 'marks'`, this.tenant)[0]
    const old = new Map<string, string>(row ? JSON.parse(row.v) : [])
    const taken = new Set(old.values())
    const fresh = (): string => {
      const mark = crypto.randomUUID().slice(0, 8)
      if (taken.has(mark)) return fresh()
      taken.add(mark)
      return mark
    }
    const marks = new Map<string, string>()
    for (const url of new Set(addressesOf(config))) marks.set(url, old.get(url) ?? fresh())
    if (marks.size !== old.size || [...marks.keys()].some((url) => !old.has(url))) {
      this.exec(`INSERT INTO meta (tenant, k, v) VALUES (?, 'marks', ?) ON CONFLICT (tenant, k) DO UPDATE SET v = excluded.v`, this.tenant, JSON.stringify([...marks]))
    }
    return marks
  }

  /** A config somebody sent, with what a read had cut out of it put back. */
  private completed(config: unknown): unknown {
    const stored = this.storedConfig()
    return keepSecrets(config, stored, this.marks(stored))
  }

  async checkConfig(tenant: string, config: unknown) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const compiled = compileConfig(this.completed(config), this.control?.target ?? null)
    return compiled.ok ? { status: 'ok' as const, receivers: this.summaries(compiled.config) } : { status: 'invalid' as const, errors: compiled.errors }
  }

  private summaries(cfg: CompiledConfig): ReceiverSummary[] {
    return [...cfg.receivers.keys()].map((name) => receiverSummary(cfg, name))
  }

  async setConfig(tenant: string, config: unknown) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    config = this.completed(config)
    const compiled = compileConfig(config, this.control?.target ?? null)
    if (!compiled.ok) return { status: 'invalid' as const, errors: compiled.errors }
    const now = this.now()
    const bodies = new Map([...this.groups.values()].map((g) => [g.key, g.body]))
    try {
      this.ctx.storage.transactionSync(() => {
      this.exec(`INSERT OR IGNORE INTO self (one, name) VALUES (1, ?)`, this.tenant)
      this.exec(`INSERT INTO meta (tenant, k, v) VALUES (?, 'config', ?) ON CONFLICT (tenant, k) DO UPDATE SET v = excluded.v`, this.tenant, JSON.stringify(config))
      this.marks(config)
      const before = this.cfg
      this.cfg = compiled.config
      this.unusable = false
      this.rebuildGroups(bodies)
      // Groups the new tree no longer produces are dropped with their notification log;
      // firing alerts get groups under the new tree.
      for (const key of bodies.keys()) if (!this.groups.has(key)) this.exec(`DELETE FROM agg_group WHERE tenant = ? AND gkey = ?`, this.tenant, key)
      for (const a of this.alerts.values()) if (a.status === 'firing') this.joinGroups(a, now)
      this.settleAll(before, now)
      })
    } catch (e) {
      this.reset()
      throw e
    }
    await this.rearm(now)
    return { status: 'ok' as const }
  }

  async ingest(tenant: string, source: string, updates: AlertUpdate[]): Promise<IngestResult> {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    // A ruler shard may only speak for its own tenant.
    if (!source.startsWith(`${this.tenant}/`)) return { status: 'wrong_tenant' }
    if (await this.refreshControl(this.now())) await this.rearm(this.now())
    const now = this.now()
    // Later updates in one batch see the earlier ones.
    const staged = new Map<string, StoredAlert>()
    let added = 0
    for (const u of updates) {
      const cur = staged.get(u.fingerprint) ?? this.alerts.get(u.fingerprint)
      if (cur) {
        if (u.at < cur.at) continue
        // At the same evaluation time a resolution outranks a firing, so a redelivered
        // "firing" can never undo the "resolved" that followed it.
        if (u.at === cur.at && (cur.status === 'resolved' || (u.status === 'firing' && u.expiresAt === cur.expiresAt))) continue
      }
      if (u.status === 'firing') {
        if (cur && cur.status === 'firing') {
          staged.set(u.fingerprint, { ...cur, annotations: u.annotations, value: u.value, at: u.at, expiresAt: u.expiresAt })
        } else {
          if (!cur) added++
          staged.set(u.fingerprint, {
            fingerprint: u.fingerprint, labels: u.labels, annotations: u.annotations, status: 'firing', startsAt: u.startsAt, endsAt: null,
            value: u.value, at: u.at, receivedAt: now, resolvedReceivedAt: null, expiresAt: u.expiresAt, source, generator: u.generator,
          })
        }
      } else if (cur && cur.status === 'firing') {
        // The acknowledgement ends with the alert: if it fires again, it pages again.
        staged.set(u.fingerprint, { ...cur, status: 'resolved', endsAt: u.endsAt ?? u.at, at: u.at, resolvedReceivedAt: now, expiresAt: null, ack: null })
      }
      // A resolution for an alert this notifier never saw firing has nothing to resolve.
    }
    if (added > 0 && this.alerts.size + added > DEFAULT_NOTIFIER_LIMITS.maxAlerts) return { status: 'overloaded', retryAfterMs: 30_000 }
    const changes = [...staged.values()]
    if (changes.length === 0) return { status: 'ok', applied: 0 }
    try {
      this.ctx.storage.transactionSync(() => {
        this.exec(`INSERT OR IGNORE INTO self (one, name) VALUES (1, ?)`, this.tenant)
        for (const a of changes) {
          this.putAlert(a)
          if (a.status === 'firing') this.joinGroups(a, now)
        }
      })
    } catch (e) {
      this.reset()
      throw e
    }
    for (const a of changes) this.alerts.set(a.fingerprint, a)
    await this.rearm(now)
    return { status: 'ok', applied: changes.length }
  }

  async createSilence(tenant: string, silence: SilenceInput) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    const errors = validateSilence(silence, now)
    if (errors.length === 0 && this.silences.size >= DEFAULT_NOTIFIER_LIMITS.maxSilences) {
      // Expired silences make room first.
      for (const [id, s] of this.silences) {
        if (s.compiled.endsAt <= now) {
          this.exec(`DELETE FROM silence WHERE tenant = ? AND id = ?`, this.tenant, id)
          this.silences.delete(id)
        }
      }
      if (this.silences.size >= DEFAULT_NOTIFIER_LIMITS.maxSilences) errors.push({ path: '', message: `this tenant already has ${this.silences.size} silences`, fix: 'Expire silences that are no longer needed.' })
    }
    if (errors.length > 0) return { status: 'invalid' as const, errors }
    const input: SilenceInput = { matchers: silence.matchers, startsAt: silence.startsAt, endsAt: silence.endsAt, createdBy: silence.createdBy, comment: silence.comment }
    const id = hash64(`${this.tenant}\n${now}\n${this.silenceCounter++}\n${JSON.stringify(input)}`)
    this.exec(`INSERT INTO silence (tenant, id, body) VALUES (?, ?, ?)`, this.tenant, id, JSON.stringify({ input, updatedAt: now }))
    this.silences.set(id, { input, updatedAt: now, compiled: { id, matchers: compileSilenceMatchers(input.matchers), startsAt: input.startsAt, endsAt: input.endsAt } })
    await this.rearm(now)
    return { status: 'ok' as const, id }
  }

  async expireSilence(tenant: string, id: string, by = '', dryRun = false) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const s = this.silences.get(id)
    if (!s) return { status: 'not_found' as const }
    const now = this.now()
    if (s.compiled.endsAt > now && !dryRun) {
      const input = { ...s.input, endsAt: now, startsAt: Math.min(s.input.startsAt, now) }
      const stored: StoredSilence = { input, updatedAt: now, subjects: s.subjects }
      this.ctx.storage.transactionSync(() => {
        this.exec(`UPDATE silence SET body = ? WHERE tenant = ? AND id = ?`, JSON.stringify(stored), this.tenant, id)
        for (const monitor of s.subjects ?? []) this.appendLog(monitor, [{ at: now, source: 'notifier', kind: 'silence_expired', by, silenceIds: [id] }])
      })
      this.silences.set(id, { ...stored, compiled: { ...s.compiled, startsAt: input.startsAt, endsAt: now } })
      await this.rearm(now)
    }
    return { status: 'ok' as const }
  }

  // ───────────────────────── acknowledge and silence from an alert ─────────────────────────

  private split(fingerprints: string[]): { hit: StoredAlert[]; skipped: string[] } {
    const hit: StoredAlert[] = []
    const skipped: string[] = []
    for (const fp of new Set(fingerprints)) {
      const a = this.alerts.get(fp)
      if (a && a.status === 'firing') hit.push(a)
      else skipped.push(fp)
    }
    return { hit, skipped }
  }

  /**
   * Somebody has taken these alerts. Recorded on each alert with who and when; from the
   * moment the row is written no repeat notification is decided for an acknowledged alert,
   * until it resolves. Nothing is hidden: the alert stays listed, and a change in its group
   * (a new alert, a resolution) still notifies.
   */
  async acknowledge(tenant: string, fingerprints: string[], by: string, dryRun = false): Promise<AlertActionResult> {
    return this.setAck(tenant, fingerprints, by, true, dryRun)
  }

  /** Give the alerts back: repeats resume, at once if one is overdue. */
  async unacknowledge(tenant: string, fingerprints: string[], by: string, dryRun = false): Promise<AlertActionResult> {
    return this.setAck(tenant, fingerprints, by, false, dryRun)
  }

  private async setAck(tenant: string, fingerprints: string[], by: string, on: boolean, dryRun: boolean): Promise<AlertActionResult> {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    const { hit, skipped } = this.split(fingerprints)
    // The first acknowledgement stands: a second person acknowledging does not rewrite who took it.
    const changes = hit.filter((a) => Boolean(a.ack) !== on).map((a): StoredAlert => ({ ...a, ack: on ? { by, at: now } : null }))
    const result: AlertActionResult = { status: 'ok', applied: hit.map((a) => a.fingerprint), skipped }
    if (dryRun || changes.length === 0) return result
    this.ctx.storage.transactionSync(() => {
      for (const a of changes) this.putAlert(a)
      for (const [monitor, fps] of this.bySubject(changes.map((a) => a.fingerprint))) {
        this.appendLog(monitor, [{ at: now, source: 'notifier', kind: on ? 'acknowledged' : 'unacknowledged', by, fingerprints: fps }])
      }
      this.fault('ack-commit')
    })
    for (const a of changes) this.alerts.set(a.fingerprint, a)
    await this.rearm(now)
    return result
  }

  /**
   * Silence exactly these alerts for `durationMs`: one Alertmanager-style silence per
   * alert, with an equality matcher for every label the alert carries. The silences start
   * at the current flush tick of the alert's groups, so a notification that is due but not
   * yet decided is already muted. All of them share one undo token.
   */
  async silenceAlerts(tenant: string, fingerprints: string[], durationMs: number, by: string, comment: string, dryRun = false): Promise<SilenceAlertsResult> {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 1000 || durationMs > DEFAULT_NOTIFIER_LIMITS.maxSilenceMs) {
      return { status: 'invalid', errors: [{ path: 'duration', message: 'duration must be between 1s and 30d', fix: 'Choose e.g. "15m", "1h" or "4h".' }] }
    }
    const { hit, skipped } = this.split(fingerprints)
    const usable = hit.filter((a) => Object.keys(a.labels).some((k) => LABEL_NAME_RE.test(k) && a.labels[k] !== ''))
    if (this.silences.size + usable.length > DEFAULT_NOTIFIER_LIMITS.maxSilences) {
      return { status: 'invalid', errors: [{ path: '', message: `this tenant already has ${this.silences.size} silences`, fix: 'Expire silences that are no longer needed.' }] }
    }
    const undo = { token: this.token(), until: now + DEFAULT_NOTIFIER_LIMITS.undoWindowMs }
    const made: { id: string; stored: StoredSilence }[] = []
    for (const a of usable) {
      let startsAt = now
      for (const g of this.groups.values()) if (g.members.has(a.fingerprint)) startsAt = Math.min(startsAt, this.tickAt(g, now) ?? now)
      const input: SilenceInput = {
        matchers: Object.keys(a.labels).sort().map((name) => ({ name, value: a.labels[name] as string, isRegex: false, isEqual: true })),
        startsAt, endsAt: now + durationMs, createdBy: by, comment,
      }
      const id = hash64(`${this.tenant}\n${now}\n${this.silenceCounter++}\n${JSON.stringify(input)}`)
      made.push({ id, stored: { input, updatedAt: now, undo, subjects: a.generator.monitor ? [a.generator.monitor] : [] } })
    }
    const view = (id: string, s: StoredSilence): Silence => ({ id, ...s.input, updatedAt: s.updatedAt, state: 'active' })
    const result: SilenceAlertsResult = {
      status: 'ok', silences: made.map((m) => view(m.id, m.stored)), applied: usable.map((a) => a.fingerprint),
      skipped: [...skipped, ...hit.filter((a) => !usable.includes(a)).map((a) => a.fingerprint)], undoToken: dryRun ? '' : undo.token, undoUntil: undo.until,
    }
    if (dryRun || made.length === 0) return made.length === 0 ? { ...result, undoToken: '' } : result
    this.ctx.storage.transactionSync(() => {
      made.forEach((m, i) => {
        this.exec(`INSERT INTO silence (tenant, id, body) VALUES (?, ?, ?)`, this.tenant, m.id, JSON.stringify(m.stored))
        const fp = (usable[i] as StoredAlert).fingerprint
        for (const monitor of m.stored.subjects ?? []) {
          this.appendLog(monitor, [{ at: now, source: 'notifier', kind: 'silenced', by, until: m.stored.input.endsAt, silenceIds: [m.id], fingerprints: [fp] }])
        }
      })
    })
    for (const m of made) {
      this.silences.set(m.id, { ...m.stored, compiled: { id: m.id, matchers: compileSilenceMatchers(m.stored.input.matchers), startsAt: m.stored.input.startsAt, endsAt: m.stored.input.endsAt } })
    }
    await this.rearm(now)
    return result
  }

  /**
   * Take back a `silenceAlerts` call while its window is open: the silences are deleted, not
   * ended, so the alerts notify as if the silence had never existed. After the window a
   * silence can only be expired.
   */
  async undoSilence(tenant: string, undoToken: string, by: string, dryRun = false) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    const ids = typeof undoToken === 'string' && undoToken !== '' ? [...this.silences.entries()].filter(([, s]) => s.undo?.token === undoToken).map(([id]) => id) : []
    if (ids.length === 0) return { status: 'not_found' as const }
    const until = (this.silences.get(ids[0] as string) as StoredSilence).undo?.until ?? 0
    if (now > until) return { status: 'expired' as const, undoUntil: until }
    if (dryRun) return { status: 'ok' as const, removed: ids }
    this.ctx.storage.transactionSync(() => {
      for (const id of ids) {
        this.exec(`DELETE FROM silence WHERE tenant = ? AND id = ?`, this.tenant, id)
        for (const monitor of this.silences.get(id)?.subjects ?? []) this.appendLog(monitor, [{ at: now, source: 'notifier', kind: 'silence_undone', by, silenceIds: [id] }])
      }
    })
    for (const id of ids) this.silences.delete(id)
    await this.rearm(now)
    return { status: 'ok' as const, removed: ids }
  }

  /** For the monitor views: where a rule's alerts go, and what has happened to each alert. */
  async describe(tenant: string, items: DescribeItem[]) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    const cfg = this.cfg
    const results: DescribeResult[] = items.map((item) => {
      const receivers = cfg ? [...new Set(matchRoutes(cfg.root, item.labels).map((r) => r.receiver))].map((name) => receiverSummary(cfg, name)) : []
      const alerts = item.fingerprints.map((fp): AlertNotifyState => {
        const a = this.alerts.get(fp)
        if (!a || a.status !== 'firing') {
          return { fingerprint: fp, known: false, acknowledged: null, silencedUntil: null, silencedBy: [], inhibited: false, lastNotifiedAt: null, nextRepeatAt: null }
        }
        const by = silencedBy(this.compiledSilences(), a.labels, now)
        const inhibited = cfg !== null && inhibitedBy(cfg.inhibit, a.labels, this.sourcesAsOf(now)) !== null
        let last: number | null = null
        let next: number | null = null
        for (const g of this.groups.values()) {
          if (!g.members.has(fp)) continue
          for (const e of Object.values(g.body.log)) {
            if (!e.firing.includes(fp)) continue
            last = Math.max(last ?? 0, e.ts)
            next = Math.min(next ?? Infinity, this.tickAtOrAfter(g, e.ts + g.route.repeatIntervalMs))
          }
        }
        const quiet = Boolean(a.ack) || by.length > 0 || inhibited
        return {
          fingerprint: fp, known: true, acknowledged: a.ack ?? null,
          silencedUntil: by.length > 0 ? Math.max(...by.map((id) => this.silences.get(id)?.compiled.endsAt ?? 0)) : null,
          silencedBy: by, inhibited, lastNotifiedAt: last, nextRepeatAt: quiet ? null : next,
        }
      })
      return { ref: item.ref, receivers, alerts }
    })
    return { status: 'ok' as const, results, configured: cfg !== null }
  }

  async notificationLog(tenant: string, monitorId: string) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const log = this.readLog(monitorId)
    return { status: 'ok' as const, entries: log.entries, dropped: log.dropped }
  }

  /** Forget the notification history of monitors that were deleted. */
  async dropLogs(tenant: string, monitorIds: string[]) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const gone = new Set(monitorIds)
    // Alerts of a deleted monitor are still held until their resolution has been sent.
    // They stop naming the monitor, so that last notification does not start a new log.
    const orphans = [...this.alerts.values()].filter((a) => a.generator.monitor !== undefined && gone.has(a.generator.monitor)).map((a): StoredAlert => ({ ...a, generator: { group: a.generator.group, rule: a.generator.rule } }))
    this.ctx.storage.transactionSync(() => {
      for (const id of monitorIds) this.exec(`DELETE FROM notify_log WHERE tenant = ? AND monitor = ?`, this.tenant, id)
      for (const a of orphans) this.putAlert(a)
    })
    for (const a of orphans) this.alerts.set(a.fingerprint, a)
    return { status: 'ok' as const }
  }

  /** The stored config, safe to show: no secret and no secret-bearing URL leaves this object. */
  async getConfig(tenant: string) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const stored = this.storedConfig()
    return { status: 'ok' as const, config: redactConfig(stored, this.marks(stored)), receivers: this.cfg ? this.summaries(this.cfg) : [] }
  }

  async listSilences(tenant: string) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    const silences: Silence[] = [...this.silences.entries()].map(([id, s]) => ({
      id, ...s.input, updatedAt: s.updatedAt,
      state: s.compiled.endsAt <= now ? 'expired' : s.compiled.startsAt > now ? 'pending' : 'active',
    }))
    return { status: 'ok' as const, silences }
  }

  async listAlerts(tenant: string) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    const alerts: NotifierAlert[] = [...this.alerts.values()].map((a) => ({
      fingerprint: a.fingerprint,
      labels: a.labels,
      annotations: a.annotations,
      status: a.status,
      startsAt: a.startsAt,
      endsAt: a.endsAt,
      silencedBy: silencedBy(this.compiledSilences(), a.labels, now),
      acknowledged: a.ack ?? null,
      silencedUntil: silencedBy(this.compiledSilences(), a.labels, now).reduce<number | null>((m, id) => Math.max(m ?? 0, this.silences.get(id)?.compiled.endsAt ?? 0), null),
      inhibited: this.cfg !== null && inhibitedBy(this.cfg.inhibit, a.labels, this.sourcesAsOf(now)) !== null,
      receivers: this.cfg ? [...new Set(matchRoutes(this.cfg.root, a.labels).map((r) => r.receiver))] : [],
    }))
    return { status: 'ok' as const, alerts }
  }

  async outbox(tenant: string) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const marks = this.marks(this.storedConfig())
    const entries: OutboxEntry[] = this.exec<OutboxRow>(`SELECT * FROM outbox WHERE tenant = ? ORDER BY id LIMIT 1000`, this.tenant).map((r) => ({
      id: r.id, groupKey: r.gkey, receiver: r.receiver, integration: r.integration, url: shownAddress(r.url, marks), idempotencyKey: r.idem_key,
      status: r.status as 'pending' | 'dead', attempts: r.attempts, createdAt: r.created_at, nextAttemptAt: r.next_attempt_at, lastError: r.last_error,
    }))
    return { status: 'ok' as const, entries }
  }

  async retryDeadLetter(tenant: string, id: number) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    const row = this.exec<Waiting>(`SELECT ${WAITING} FROM outbox WHERE tenant = ? AND id = ? AND status = 'dead'`, this.tenant, id)[0]
    // A destination the tenant has taken out gets nothing more, whoever asks: there is nowhere to retry it to.
    if (!row || (!this.unusable && 'why' in this.resolve(row, null))) return { status: 'not_found' as const }
    this.ctx.storage.transactionSync(() => {
      this.exec(`UPDATE outbox SET status = 'pending', attempts = 0, next_attempt_at = ? WHERE tenant = ? AND id = ?`, now, this.tenant, id)
      this.settle([row], null, now)
    })
    await this.rearm(now)
    return { status: 'ok' as const }
  }

  async discardDeadLetter(tenant: string, id: number) {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const rows = this.exec(`DELETE FROM outbox WHERE tenant = ? AND id = ? AND status = 'dead' RETURNING id`, this.tenant, id)
    return rows.length === 0 ? { status: 'not_found' as const } : { status: 'ok' as const }
  }

  async health(tenant: string): Promise<({ status: 'ok' } & NotifierHealth) | Refused> {
    const bad = this.wrongTenant(tenant)
    if (bad) return bad
    const now = this.now()
    const o = this.exec<{ pending: number; dead: number; oldest: number | null }>(
      `SELECT COALESCE(SUM(status = 'pending'), 0) AS pending, COALESCE(SUM(status = 'dead'), 0) AS dead,
        MIN(CASE WHEN status = 'pending' THEN created_at END) AS oldest FROM outbox WHERE tenant = ?`, this.tenant)[0]
    let firing = 0
    for (const a of this.alerts.values()) if (a.status === 'firing') firing++
    return {
      status: 'ok',
      tenant: this.tenant,
      nowMs: now,
      alerts: { firing, resolved: this.alerts.size - firing },
      groups: this.groups.size,
      silences: this.silences.size,
      outboxDepth: o?.pending ?? 0,
      oldestUndeliveredAgeMs: o?.oldest === null || o?.oldest === undefined ? null : Math.max(0, now - o.oldest),
      deadLetters: o?.dead ?? 0,
      alarmAtMs: await this.ctx.storage.getAlarm(),
      counters: { ...this.counters },
    }
  }
}
