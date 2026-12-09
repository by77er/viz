/**
 * Public read mode (design/DECISIONS.md D93; contracts/public.ts): a stage that anyone may read
 * without a key. For a request with no Authorization header, to a method and path on
 * `PUBLIC_READ_ROUTES`, the gateway adds the Authorization of a read-only key (the secret
 * VIZ_PUBLIC_READ_KEY) and hands the request on; the backend authenticates it as always.
 *
 * It is on only when ALL of these hold, and otherwise nothing is added to any request:
 *   - VIZ_PUBLIC_READ is `{ "tenant": "<id>", "expiresAt": "<ISO>" }` and now is before expiresAt
 *     (deploy/configure.mjs sets it for a stage only, with --public-read);
 *   - the secret VIZ_PUBLIC_READ_KEY is set and has the shape of a viz key (deleting it is the
 *     kill switch: the next request is served without it);
 *   - the per-IP Rate Limiting binding PUBLIC_RATE and the budget object PUBLIC_BUDGET are bound.
 *
 * Cost bounds, in the order a request meets them: one anonymous request per path and method on
 * the allowlist only; PUBLIC_RATE per client IP (CF-Connecting-IP); then PUBLIC_BUDGET, one
 * Durable Object that grants at most `perMinute` injected requests a minute for the whole
 * deployment and at most `total` over the mode's whole life (handed to isolates in leases of
 * LEASE, so most requests never wait for it). A request refused by either gets 429 with
 * Retry-After and is never forwarded. Once `total` is spent the mode refuses every request until
 * it expires: what it can cost is `total` times the most one read can cost (demo/README.md).
 * `total` counts tokens granted, not requests forwarded: what an isolate leaves of its lease when
 * its minute ends is spent all the same (at most LEASE - 1 an isolate a minute), which keeps the
 * bound safe and makes the lease small.
 */
import { DurableObject } from 'cloudflare:workers'
import { openSchema, type SchemaSpec } from '../../../contracts/schema'
import { PUBLIC_MONITOR_RESERVED, PUBLIC_READ_ROUTES, type PublicSession } from '../../../contracts/public'

export interface PublicEnv {
  /** JSON `{ "tenant", "expiresAt", "perMinute"?, "total"? }`, set by configure.mjs for a stage with --public-read. */
  VIZ_PUBLIC_READ?: string
  /** The read-only key of that tenant (secret). */
  VIZ_PUBLIC_READ_KEY?: string
  /** Per client IP (Workers Rate Limiting binding). */
  PUBLIC_RATE?: { limit(o: { key: string }): Promise<{ success: boolean }> }
  /** The deployment-wide budget of injected requests. */
  PUBLIC_BUDGET?: DurableObjectNamespace<PublicBudget>
}

export interface PublicConfig {
  tenant: string
  expiresAt: number
  /** Injected requests a minute for the whole deployment. */
  perMinute: number
  /** Injected requests over the mode's whole life, for the whole deployment. */
  total: number
}

const TENANT_ID = /^[A-Za-z0-9_-]{1,64}$/
const KEY_SHAPE = /^viz_[A-Za-z0-9]+_[A-Za-z0-9]+$/
export const DEFAULT_PER_MINUTE = 600
export const MAX_PER_MINUTE = 6000
export const DEFAULT_TOTAL = 50_000
export const MAX_TOTAL = 10_000_000
/** Tokens an isolate takes from the budget at a time. */
export const LEASE = 5
export const NOTICE = 'Public demo · read only · data is synthetic'

/** VIZ_PUBLIC_READ read, or null when absent or not exactly what configure.mjs writes (then the mode is off). */
export function publicConfig(raw: string | undefined): PublicConfig | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as { tenant?: unknown; expiresAt?: unknown; perMinute?: unknown; total?: unknown }
    if (typeof v.tenant !== 'string' || !TENANT_ID.test(v.tenant)) return null
    if (typeof v.expiresAt !== 'string') return null
    const at = Date.parse(v.expiresAt)
    if (!Number.isFinite(at)) return null
    const perMinute = v.perMinute === undefined ? DEFAULT_PER_MINUTE : v.perMinute
    if (typeof perMinute !== 'number' || !Number.isSafeInteger(perMinute) || perMinute < 1 || perMinute > MAX_PER_MINUTE) return null
    const total = v.total === undefined ? DEFAULT_TOTAL : v.total
    if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 1 || total > MAX_TOTAL) return null
    return { tenant: v.tenant, expiresAt: at, perMinute, total }
  } catch {
    return null
  }
}

/** The mode as it applies to this request's moment, or null when it is off for any reason. */
export function activeMode(env: PublicEnv, now: number): (PublicConfig & { key: string }) | null {
  const cfg = publicConfig(env.VIZ_PUBLIC_READ)
  if (!cfg || now >= cfg.expiresAt) return null
  const key = env.VIZ_PUBLIC_READ_KEY?.trim()
  if (!key || !KEY_SHAPE.test(key)) return null
  if (!env.PUBLIC_RATE || !env.PUBLIC_BUDGET) return null
  return { ...cfg, key }
}

const COMPILED = PUBLIC_READ_ROUTES.map((r) => ({
  method: r.method,
  re: new RegExp(`^${r.path.split('{}').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+')}$`),
  monitor: r.path === '/api/v1/monitors/{}',
}))

/** Whether an anonymous request with this method and path may be read on the tenant's behalf. */
export function onPublicAllowlist(method: string, path: string): boolean {
  return COMPILED.some((c) => {
    if (c.method !== method || !c.re.test(path)) return false
    if (c.monitor && (PUBLIC_MONITOR_RESERVED as readonly string[]).includes(path.slice('/api/v1/monitors/'.length))) return false
    return true
  })
}

/** A request the mode may act on: no Authorization header at all, an allowlisted method and path, and a POST only as a form. */
export function eligible(req: Request, path: string): boolean {
  if (req.headers.has('Authorization')) return false
  if (!onPublicAllowlist(req.method, path)) return false
  if (req.method === 'POST') {
    const type = (req.headers.get('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase()
    if (type !== 'application/x-www-form-urlencoded') return false
  }
  return true
}

/** The answer to GET /api/v1/public while the mode is on. */
export function sessionOf(mode: PublicConfig): PublicSession {
  return { readOnly: true, tenant: mode.tenant, expiresAt: new Date(mode.expiresAt).toISOString(), notice: NOTICE }
}

// ---- the deployment-wide budget ----

/** Tokens this isolate holds for the current minute. */
let held: { minute: number; tokens: number } = { minute: -1, tokens: 0 }

/** For tests: forget the isolate's lease. */
export function resetLease(): void {
  held = { minute: -1, tokens: 0 }
}

/**
 * Take one token for this request: from the isolate's lease, or a new lease from the budget
 * object. False when the deployment's budget for this minute is spent (or the object cannot be
 * asked: fail closed).
 */
export async function takeToken(env: PublicEnv, mode: PublicConfig, now: number): Promise<boolean> {
  const minute = Math.floor(now / 60_000)
  if (held.minute === minute && held.tokens > 0) {
    held.tokens--
    return true
  }
  try {
    const stub = env.PUBLIC_BUDGET!.get(env.PUBLIC_BUDGET!.idFromName('budget'))
    const granted = await stub.grant(minute, LEASE, mode.perMinute, mode.total)
    held = { minute, tokens: Math.max(0, granted - 1) }
    return granted > 0
  } catch (e) {
    console.error('gateway: the public read budget could not be asked; refused', e instanceof Error ? e.message : String(e))
    return false
  }
}

/** The budget object's storage (contracts/COMPATIBILITY.md §2): one row per minute granted. */
export const PUBLIC_BUDGET_SCHEMA: SchemaSpec = {
  component: 'gateway.PublicBudget',
  migrations: [
    {
      version: 1,
      name: 'granted: tokens handed out per minute',
      readableFrom: 1,
      up: (sql) => void sql.exec('CREATE TABLE IF NOT EXISTS granted (minute INTEGER PRIMARY KEY, tokens INTEGER NOT NULL)'),
    },
    {
      version: 2,
      name: 'spent: tokens handed out over the whole life of the mode',
      // Code of version 1 ignores the table: it still reads what it knows.
      readableFrom: 1,
      up: (sql) => void sql.exec('CREATE TABLE IF NOT EXISTS spent (id INTEGER PRIMARY KEY CHECK (id = 1), tokens INTEGER NOT NULL)'),
    },
  ],
}

/**
 * One object for the deployment (`idFromName('budget')`): how many injected requests it has
 * granted in each minute. Storage is the only truth (AGENTS.md): every grant is a row update, so
 * an evicted or restarted object never grants a minute twice. Rows older than ten minutes are
 * deleted as it goes; no alarm.
 */
export class PublicBudget extends DurableObject {
  /** Whether storage opened at a version this code knows; if not, nothing is granted (fail closed). */
  private opened = false

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env)
    // Local SQLite only, so holding other events off for it is allowed.
    void ctx.blockConcurrencyWhile(async () => {
      this.opened = openSchema(ctx.storage, PUBLIC_BUDGET_SCHEMA).status === 'ok'
    })
  }

  /** Up to `want` tokens of minute `minute`: never more than `perMinute` in that minute, nor more than `total` in all. */
  grant(minute: number, want: number, perMinute: number, total: number): number {
    if (!this.opened) return 0
    if (!Number.isSafeInteger(minute) || !Number.isSafeInteger(want) || want < 1 || !Number.isSafeInteger(perMinute) || perMinute < 1 || !Number.isSafeInteger(total) || total < 1) return 0
    const sql = this.ctx.storage.sql
    return this.ctx.storage.transactionSync(() => {
      const row = sql.exec<{ tokens: number }>('SELECT tokens FROM granted WHERE minute = ?', minute).toArray()[0]
      const used = row?.tokens ?? 0
      const spent = sql.exec<{ tokens: number }>('SELECT tokens FROM spent WHERE id = 1').toArray()[0]?.tokens ?? 0
      const give = Math.max(0, Math.min(want, perMinute - used, total - spent))
      if (give > 0) {
        sql.exec('INSERT INTO granted (minute, tokens) VALUES (?, ?) ON CONFLICT (minute) DO UPDATE SET tokens = tokens + excluded.tokens', minute, give)
        sql.exec('INSERT INTO spent (id, tokens) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET tokens = tokens + excluded.tokens', give)
      }
      sql.exec('DELETE FROM granted WHERE minute < ?', minute - 10)
      return give
    })
  }

  /** For tests and the operator: what was granted over the mode's life. */
  spentInAll(): number {
    return this.ctx.storage.sql.exec<{ tokens: number }>('SELECT tokens FROM spent WHERE id = 1').toArray()[0]?.tokens ?? 0
  }

  /** For tests and the operator: what was granted in a minute. */
  grantedIn(minute: number): number {
    return this.ctx.storage.sql.exec<{ tokens: number }>('SELECT tokens FROM granted WHERE minute = ?', minute).toArray()[0]?.tokens ?? 0
  }
}

/** The request with the public key's Authorization added: same method, URL, other headers and body stream. */
export function withKey(req: Request, key: string): Request {
  const headers = new Headers(req.headers)
  headers.set('Authorization', `Bearer ${key}`)
  return new Request(req, { headers })
}

/** The client's address as Cloudflare saw it; one key for all requests without one. */
export const clientIp = (req: Request): string => req.headers.get('CF-Connecting-IP') ?? 'unknown'
