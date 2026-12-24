import { SERVICE_KEYS, SERVICE_KEY_PREFIX, type ServiceKeyResult, type ServiceName } from '../../contracts/control'
import { DEPLOY_KEY_SCOPES, DEPLOY_SERVICE, type DeployKey } from '../../contracts/deploy-key.mjs'
import { GRANT_KEY_PREFIX } from '../../contracts/oauth'
import { sha256Hex } from '../../dashboard/src/index.ts'
import { DAY_MS } from './caps'
import { Problem, invalid, notFound } from './errors'
import type { Actor } from './identity'
import { SCOPES } from './routes'
import type { Ctx, Op, Tenant } from './tenant'
import { decodeCursor, encodeCursor, fields, int, iso, pageLimit, randomId, str } from './util'

/**
 * API keys. The Tenant object is the authority; KV is what edge reads.
 *
 * KV record, exactly edge's (edge/src/auth.ts `KeyRecord`):
 *   key:<keyId> → { tenant, secretSha256, scopes, disabled }
 * Only the SHA-256 of the secret is stored, here and in KV. The full key leaves this
 * object once, in the response to create or rotate.
 *
 * Expiry and the overlap after a rotation are KV expirations on the record, so they need
 * no alarm here and edge needs no new field.
 *
 *   revocation:<tenant> → { generation, revokedBefore }
 * is bumped whenever a credential stops being valid (disable, delete, rotate without
 * overlap). A verifier that remembers when it last checked a key against KV can refuse
 * anything checked before `revokedBefore` (Unix ms) and look again.
 */

interface KeyRow {
  id: string
  name: string
  kind: 'key' | 'agent'
  scopes: string
  key_id: string
  created_at: number
  created_by: string
  expires_at: number | null
  disabled: number
  rotated_at: number | null
  last_used_at: number | null
}

const MAX_OVERLAP_S = 7 * 86_400
const MIN_EXPIRY_MS = 5 * 60_000
/** The latest KV `expiration` the binding takes (seconds; 2^31 - 1): measured in local workerd, not documented by Cloudflare (review d83-keys-r5, N5-3). */
export const KV_MAX_EXPIRATION_S = 2_147_483_647
/**
 * The furthest expiry a key may be given (D88): 3650 days, and never later than KV can say less the
 * longest rotation overlap. KV takes an expiration as a 32-bit count of seconds, so it refuses anything
 * after 2038-01-19T03:14:07Z, and 3650 days from now passes that from 2028-01-22 (review d83-keys-r3,
 * N3-1; r4, N4-2).
 */
export const MAX_EXPIRY_DAYS = 3650
export const maxExpiryMs = (now: number): number => Math.min(now + MAX_EXPIRY_DAYS * 86_400_000, (KV_MAX_EXPIRATION_S - MAX_OVERLAP_S) * 1000)

/**
 * The expiry `POST /keys` was given, as epoch ms, or null for none; a Problem (422, field expiresAt) when it is not an
 * RFC 3339 time at least 5 minutes away and no later than `maxExpiryMs(now)` (D88). Pure, so the 2038 bound is tested
 * at any "now" (review d83-keys-r5, N5-2).
 */
export function expiryOf(raw: unknown, now: number): number | null {
  if (raw === undefined || raw === null) return null
  const expiresAt = typeof raw === 'string' ? Date.parse(raw) : NaN
  if (!Number.isFinite(expiresAt) || expiresAt < now + MIN_EXPIRY_MS) {
    throw invalid('"expiresAt" must be an RFC 3339 time at least 5 minutes from now.', 'Send e.g. "2027-01-01T00:00:00Z", or leave it out for a key that does not expire.', { field: 'expiresAt' })
  }
  if (expiresAt > maxExpiryMs(now)) {
    throw invalid(
      `"expiresAt" must be no later than ${iso(maxExpiryMs(now))}: at most ${MAX_EXPIRY_DAYS} days (about 10 years) from now, and a week before 2038-01-19T03:14:07Z, the last time KV can give a record (measured in local workerd; Cloudflare documents no maximum).`,
      'Choose an earlier time, or leave "expiresAt" out for a key that does not expire.',
      { field: 'expiresAt' },
    )
  }
  return expiresAt
}

/** What a list or a response shows of a key. There is no secret in the row to leak. */
export function keyView(t: Tenant, row: KeyRow, now: number): Record<string, unknown> {
  const previous = t.one<{ m: number | null }>('SELECT MAX(valid_until) AS m FROM key_secrets WHERE tenant = ? AND key = ? AND valid_until > ?', t.tenant, row.id, now)?.m ?? null
  // Usage is null, not zero, until the data path has reported something for this key.
  const samples24h =
    row.last_used_at === null
      ? null
      : (t.one<{ n: number | null }>('SELECT SUM(samples) AS n FROM key_usage WHERE tenant = ? AND key = ? AND hour > ?', t.tenant, row.id, Math.floor((now - DAY_MS) / 3_600_000))?.n ?? 0)
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    scopes: JSON.parse(row.scopes) as string[],
    prefix: `viz_${row.key_id}`,
    createdAt: iso(row.created_at),
    createdBy: JSON.parse(row.created_by) as Actor,
    expiresAt: iso(row.expires_at),
    expired: row.expires_at !== null && row.expires_at <= now,
    disabled: row.disabled === 1,
    rotatedAt: iso(row.rotated_at),
    previousSecretValidUntil: iso(previous),
    lastUsedAt: iso(row.last_used_at),
    samples24h,
  }
}

const COLUMNS = 'id, name, kind, scopes, key_id, created_at, created_by, expires_at, disabled, rotated_at, last_used_at'

function load(t: Tenant, id: string): KeyRow {
  const row = t.one<KeyRow>(`SELECT ${COLUMNS} FROM keys WHERE tenant = ? AND id = ?`, t.tenant, id)
  if (!row) throw notFound('key')
  return row
}

/** Queue the KV record of every live secret of a key, as it now stands. */
function publishKey(t: Tenant, id: string, now: number): void {
  const row = load(t, id)
  const secrets = t.all<{ key_id: string; secret_sha256: string; valid_until: number | null }>('SELECT key_id, secret_sha256, valid_until FROM key_secrets WHERE tenant = ? AND key = ?', t.tenant, id)
  for (const s of secrets) {
    const ends = [s.valid_until, row.expires_at].filter((x): x is number => x !== null)
    const end = ends.length ? Math.min(...ends) : null
    if (end !== null && end <= now) {
      t.publish(`key:${s.key_id}`, null, now)
      continue
    }
    const record = { tenant: t.tenant, secretSha256: s.secret_sha256, scopes: JSON.parse(row.scopes) as string[], disabled: row.disabled === 1 }
    // A key made before D88 may expire later than KV can say; its record then ends at KV's limit,
    // earlier than the key (fail closed), rather than not being published at all.
    t.publish(`key:${s.key_id}`, record, now, end === null ? null : Math.min(Math.ceil(end / 1000), KV_MAX_EXPIRATION_S))
  }
}

function bumpRevocation(t: Tenant, now: number): void {
  const prev = t.one<{ v: string }>("SELECT v FROM tenant_meta WHERE tenant = ? AND k = 'revocation'", t.tenant)
  const generation = (prev ? (JSON.parse(prev.v) as { generation: number }).generation : 0) + 1
  const value = { generation, revokedBefore: now }
  t.run("INSERT INTO tenant_meta (tenant, k, v) VALUES (?, 'revocation', ?) ON CONFLICT (tenant, k) DO UPDATE SET v = excluded.v", t.tenant, JSON.stringify(value))
  t.publish(`revocation:${t.tenant}`, value, now)
}

export function purgeStaleSecrets(t: Tenant, now: number): void {
  t.run('DELETE FROM key_secrets WHERE tenant = ? AND valid_until IS NOT NULL AND valid_until <= ?', t.tenant, now)
}

const mint = (): { keyId: string; secret: string } => ({ keyId: randomId(16), secret: randomId(40) })

/** A key id and secret, made outside a transaction (OAuth seals the secret before it commits the key). */
export const mintKey = (): { keyId: string; secret: string } => mint()

/** Insert a key and queue its KV record. Returns the one and only copy of the full key. */
export function newKey(t: Tenant, actor: Actor, now: number, k: { name: string; scopes: string[]; kind: 'key' | 'agent'; expiresAt: number | null }, preset?: { keyId: string; secret: string }): { view: Record<string, unknown>; secret: string } {
  const id = `k_${randomId(22)}`
  const { keyId, secret } = preset ?? mint()
  t.run(
    'INSERT INTO keys (tenant, id, name, kind, scopes, key_id, created_at, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    t.tenant, id, k.name, k.kind, JSON.stringify(k.scopes), keyId, now, JSON.stringify(actor), k.expiresAt,
  )
  t.run('INSERT INTO key_secrets (tenant, key_id, key, secret_sha256, valid_until) VALUES (?, ?, ?, ?, NULL)', t.tenant, keyId, id, sha256Hex(secret))
  publishKey(t, id, now)
  return { view: keyView(t, load(t, id), now), secret: `viz_${keyId}_${secret}` }
}

/**
 * A grant's key (`oauth:<grantId>`) has its secret sealed under the grant's tokens: a rotation
 * would leave every token pointing at a dead secret, and a delete would leave a grant without a
 * key. Both go through the grant. Disable and enable work as for any key (they suspend the grant).
 */
function guardGrantKey(row: KeyRow, verb: string): void {
  if (!row.name.startsWith(GRANT_KEY_PREFIX)) return
  const grant = row.name.slice(GRANT_KEY_PREFIX.length)
  throw new Problem(409, 'grant-key', `This key belongs to the OAuth grant ${grant}; it cannot be ${verb} on its own.`, `Revoke the grant instead: POST /api/v1/control/oauth/grants/${grant}/revoke. To suspend it, disable the key.`, { grant })
}

/** Remove what this object holds of a key. Inside the caller's transaction. */
function forgetKey(t: Tenant, id: string): void {
  t.run('DELETE FROM key_secrets WHERE tenant = ? AND key = ?', t.tenant, id)
  t.run('DELETE FROM key_usage WHERE tenant = ? AND key = ?', t.tenant, id)
  t.run('DELETE FROM keys WHERE tenant = ? AND id = ?', t.tenant, id)
}

/** Remove a key: its KV records, secrets, usage and row; bump the revocation generation. Inside the caller's transaction. */
export function dropKey(t: Tenant, id: string, now: number): void {
  for (const s of t.all<{ key_id: string }>('SELECT key_id FROM key_secrets WHERE tenant = ? AND key = ?', t.tenant, id)) t.publish(`key:${s.key_id}`, null, now)
  forgetKey(t, id)
  bumpRevocation(t, now)
}

/**
 * How long another admin key must stay usable to count as "an admin remains" (D84). A key that expires
 * sooner would leave the tenant with no admin key by itself, minutes after the guard let the last
 * lasting one go (review d83-keys, m-3).
 */
export const ADMIN_MARGIN_MS = 3_600_000
/** The shortest overlap a rotation of the last usable admin key may have: time to put the new secret to use (D84). */
export const LAST_ADMIN_MIN_OVERLAP_S = 3600

/** Admin keys other than `row` that are enabled and usable for at least ADMIN_MARGIN_MS more (the rule for a tenant with no standing admin key). */
function lastingAdmins(t: Tenant, row: KeyRow, now: number): number {
  return t
    .all<{ scopes: string }>('SELECT scopes FROM keys WHERE tenant = ? AND id <> ? AND disabled = 0 AND (expires_at IS NULL OR expires_at > ?)', t.tenant, row.id, now + ADMIN_MARGIN_MS)
    .filter((k) => (JSON.parse(k.scopes) as string[]).includes('admin')).length
}

/** Whether `row` is a usable admin key (admin, enabled, not expired): the only kind whose loss can lock a tenant out. */
const usableAdmin = (row: KeyRow, now: number): boolean => (JSON.parse(row.scopes) as string[]).includes('admin') && row.disabled === 0 && (row.expires_at === null || row.expires_at > now)

/** Whether `row` is a standing admin key: admin, enabled, and with no expiry (D84). */
const standingAdmin = (row: KeyRow): boolean => (JSON.parse(row.scopes) as string[]).includes('admin') && row.disabled === 0 && row.expires_at === null

/** Standing admin keys other than `row`. */
function otherStandingAdmins(t: Tenant, row: KeyRow): number {
  return t
    .all<{ scopes: string }>('SELECT scopes FROM keys WHERE tenant = ? AND id <> ? AND disabled = 0 AND expires_at IS NULL', t.tenant, row.id)
    .filter((k) => (JSON.parse(k.scopes) as string[]).includes('admin')).length
}

/**
 * Which last-admin rule, if any, `row` falls under (D84):
 * - `standing`: it is the tenant's last standing admin key. Every other admin key will expire, and
 *   when the last one has, nobody could manage the tenant (review d83-keys-r2, N-1).
 * - `usable`: the tenant has no standing admin key left (a tenant from before D84's rule, or one
 *   whose standing key is disabled), and `row` is its last usable admin key that lasts the hour.
 * Bootstrap refuses a tenant that has keys, so a tenant with no admin key has no way back.
 */
function lastAdminRule(t: Tenant, row: KeyRow, now: number): 'standing' | 'usable' | null {
  if (standingAdmin(row) && otherStandingAdmins(t, row) === 0) return 'standing'
  if (usableAdmin(row, now) && lastingAdmins(t, row, now) === 0) return 'usable'
  return null
}

const LAST_ADMIN_WHY = {
  standing: 'it is the last enabled admin key with no expiry, and a tenant must keep one: admin keys that expire would leave nobody able to manage it once they expired.',
  usable: 'it is the last enabled key with the admin scope: nobody could manage this tenant afterwards. Admin keys that expire within the hour do not count.',
} as const
const LAST_ADMIN_FIX = {
  standing: 'Create another admin key with no expiry first, then retry.',
  usable: 'Create another admin key first, then retry.',
} as const

/**
 * A tenant must not lock itself out: its last standing admin key, or failing one its last usable
 * admin key, cannot be disabled or deleted (D84).
 */
function guardLastAdmin(t: Tenant, row: KeyRow, now: number, verb: string): void {
  const rule = lastAdminRule(t, row, now)
  if (!rule) return
  throw new Problem(409, 'last-admin-key', `Cannot ${verb} the key "${row.name}": ${LAST_ADMIN_WHY[rule]}`, LAST_ADMIN_FIX[rule])
}

/**
 * The same key cannot be rotated without an overlap of at least LAST_ADMIN_MIN_OVERLAP_S, so a lost
 * new secret is not a lock-out. A rotation keeps the key's expiry, so a standing key stays standing.
 */
function guardLastAdminRotation(t: Tenant, row: KeyRow, now: number, overlap: number): void {
  if (overlap >= LAST_ADMIN_MIN_OVERLAP_S) return
  const rule = lastAdminRule(t, row, now)
  if (!rule) return
  throw new Problem(
    409,
    'last-admin-key',
    `Cannot rotate the key "${row.name}" with an overlap under ${LAST_ADMIN_MIN_OVERLAP_S} seconds: ${LAST_ADMIN_WHY[rule]} If the new secret were lost, that would happen at once.`,
    `Send "overlapSeconds" of at least ${LAST_ADMIN_MIN_OVERLAP_S}, or ${LAST_ADMIN_FIX[rule].charAt(0).toLowerCase()}${LAST_ADMIN_FIX[rule].slice(1)}`,
    { field: 'overlapSeconds' },
  )
}

const list: Op = (t, c) => {
  const limit = pageLimit(c.input.query.limit?.[0])
  const after = decodeCursor(c.input.query.cursor?.[0], ['number', 'string'])
  const rows = t.all<KeyRow>(
    `SELECT ${COLUMNS} FROM keys WHERE tenant = ? AND (created_at > ? OR (created_at = ? AND id > ?)) ORDER BY created_at, id LIMIT ?`,
    t.tenant, (after?.[0] as number) ?? -1, (after?.[0] as number) ?? -1, (after?.[1] as string) ?? '', limit + 1,
  )
  const page = rows.slice(0, limit)
  const last = page[page.length - 1]
  return {
    status: 200,
    body: {
      items: page.map((row) => keyView(t, row, c.now)),
      next: rows.length > limit && last ? encodeCursor([last.created_at, last.id]) : null,
      // Until the data path calls Tenant.recordUsage, lastUsedAt and samples24h are null for every key.
      usage: { source: 'Tenant.recordUsage', resolution: '1h' },
    },
  }
}

const get: Op = (t, c) => ({ status: 200, body: { key: keyView(t, load(t, c.input.params.key!), c.now) } })

const create: Op = (t, c) => {
  const b = fields(c.input.body, ['name', 'scopes', 'kind', 'expiresAt', 'dryRun'], 'request body')
  const name = str(b.name, 'name', { max: 80 })!
  if (name.startsWith(SERVICE_KEY_PREFIX)) {
    // Service keys are issued by viz (contracts/control.ts): a person's key under such a name would be taken over by the service.
    throw invalid(`Key names starting with "${SERVICE_KEY_PREFIX}" are reserved for keys viz issues to its own services.`, 'Choose another name.', { field: 'name' })
  }
  if (name.startsWith(GRANT_KEY_PREFIX)) {
    // A grant's key (contracts/oauth.ts) is made when a person approves an OAuth client.
    throw invalid(`Key names starting with "${GRANT_KEY_PREFIX}" are reserved for the keys of OAuth grants.`, 'Choose another name.', { field: 'name' })
  }
  if (!Array.isArray(b.scopes) || b.scopes.length === 0 || !b.scopes.every((s) => typeof s === 'string' && (SCOPES as readonly string[]).includes(s))) {
    throw invalid('"scopes" must be a non-empty list of known scopes.', `Choose from: ${SCOPES.join(', ')}.`, { field: 'scopes' })
  }
  const scopes = [...new Set(b.scopes as string[])]
  const kind = b.kind === undefined ? 'key' : b.kind
  if (kind !== 'key' && kind !== 'agent') throw invalid('"kind" must be "key" or "agent".', 'Use "agent" for a key an agent will act with, so its changes are shown as made by an agent.', { field: 'kind' })
  const expiresAt = expiryOf(b.expiresAt, c.now)
  if (t.one('SELECT id FROM keys WHERE tenant = ? AND name = ?', t.tenant, name)) {
    throw new Problem(409, 'name-taken', `A key named "${name}" already exists.`, 'Choose another name, or delete the existing key first.')
  }
  if (t.one<{ n: number }>('SELECT COUNT(*) AS n FROM keys WHERE tenant = ?', t.tenant)!.n >= t.caps.maxKeys) {
    throw new Problem(409, 'too-many-keys', `This tenant already has ${t.caps.maxKeys} keys, the most it may have.`, 'Delete keys that are no longer used.')
  }
  const k = newKey(t, c.actor, c.now, { name, scopes, kind, expiresAt })
  t.audit(c.actor, c.now, 'key.create', 'key', k.view.id as string, null, k.view)
  // A dry run mints nothing a caller could use: the secret it generated is rolled back with the rest.
  return { status: 201, body: { key: k.view, secret: c.dryRun ? null : k.secret, shownOnce: true } }
}

const setDisabled =
  (disabled: boolean): Op =>
  (t, c) => {
    fields(c.input.body, ['dryRun'], 'request body')
    const row = load(t, c.input.params.key!)
    if (disabled) guardLastAdmin(t, row, c.now, 'disable')
    const before = keyView(t, row, c.now)
    t.run('UPDATE keys SET disabled = ? WHERE tenant = ? AND id = ?', disabled ? 1 : 0, t.tenant, row.id)
    purgeStaleSecrets(t, c.now)
    publishKey(t, row.id, c.now)
    if (disabled) bumpRevocation(t, c.now)
    const after = keyView(t, load(t, row.id), c.now)
    t.audit(c.actor, c.now, disabled ? 'key.disable' : 'key.enable', 'key', row.id, before, after)
    return { status: 200, body: { key: after } }
  }

const rotate: Op = (t, c) => {
  const b = fields(c.input.body, ['overlapSeconds', 'dryRun'], 'request body')
  const overlap = b.overlapSeconds === undefined ? 0 : int(b.overlapSeconds, 'overlapSeconds', 0, MAX_OVERLAP_S)
  if (overlap > 0 && overlap < 60) {
    throw invalid('"overlapSeconds" must be 0 or at least 60.', 'The overlap is a KV expiration, which cannot be shorter than 60 seconds. Use 0 to end the old secret now.', { field: 'overlapSeconds' })
  }
  const row = load(t, c.input.params.key!)
  guardGrantKey(row, 'rotated')
  if (row.expires_at !== null && row.expires_at <= c.now) {
    // A new secret for an expired key would be refused everywhere (review d83-keys, m-4).
    throw new Problem(409, 'key-expired', `The key "${row.name}" expired at ${iso(row.expires_at)}; a new secret for it would not work.`, 'Create a new key instead, and delete this one.')
  }
  guardLastAdminRotation(t, row, c.now, overlap)
  const before = keyView(t, row, c.now)
  purgeStaleSecrets(t, c.now)
  if (overlap === 0) {
    // Every earlier secret of this key ends now, including ones still inside an older overlap.
    for (const s of t.all<{ key_id: string }>('SELECT key_id FROM key_secrets WHERE tenant = ? AND key = ?', t.tenant, row.id)) t.publish(`key:${s.key_id}`, null, c.now)
    t.run('DELETE FROM key_secrets WHERE tenant = ? AND key = ?', t.tenant, row.id)
    bumpRevocation(t, c.now)
  } else {
    t.run('UPDATE key_secrets SET valid_until = ? WHERE tenant = ? AND key = ? AND valid_until IS NULL', c.now + overlap * 1000, t.tenant, row.id)
  }
  const { keyId, secret } = mint()
  t.run('INSERT INTO key_secrets (tenant, key_id, key, secret_sha256, valid_until) VALUES (?, ?, ?, ?, NULL)', t.tenant, keyId, row.id, sha256Hex(secret))
  t.run('UPDATE keys SET key_id = ?, rotated_at = ? WHERE tenant = ? AND id = ?', keyId, c.now, t.tenant, row.id)
  publishKey(t, row.id, c.now)
  const after = keyView(t, load(t, row.id), c.now)
  t.audit(c.actor, c.now, 'key.rotate', 'key', row.id, before, { ...after, overlapSeconds: overlap })
  return { status: 200, body: { key: after, secret: c.dryRun ? null : `viz_${keyId}_${secret}`, shownOnce: true, overlapSeconds: overlap } }
}

const remove: Op = (t, c) => {
  const b = fields(c.input.body, ['confirmName', 'dryRun'], 'request body')
  const row = load(t, c.input.params.key!)
  const confirm = b.confirmName ?? c.input.query.confirmName?.[0]
  if (confirm !== row.name) {
    throw invalid('Deleting a key needs its name repeated as confirmation.', 'Send {"confirmName": "<the key\'s exact name>"} in the body (or ?confirmName=). To stop a key without deleting it, disable it.', { field: 'confirmName' })
  }
  guardLastAdmin(t, row, c.now, 'delete')
  guardGrantKey(row, 'deleted')
  const before = keyView(t, row, c.now)
  dropKey(t, row.id, c.now)
  t.audit(c.actor, c.now, 'key.delete', 'key', row.id, before, null)
  return { status: 200, body: { deleted: row.id } }
}

/**
 * contracts/control.ts `serviceKey`, inside the caller's transaction: create the key
 * `service:<service>/<instance>` with the scopes the contract fixes, or rotate it with no
 * overlap, so one secret is live at a time. A disabled one is left alone: the tenant has
 * withdrawn that service's access. One audit entry, `key.service`, by the service.
 */
export function issueServiceKey(t: Tenant, now: number, service: ServiceName, instance: string): ServiceKeyResult {
  const name = `${SERVICE_KEY_PREFIX}${service}/${instance}`
  const actor: Actor = { subject: `system:${service}`, kind: 'system', name: service }
  const scopes: string[] = [...SERVICE_KEYS[service].scopes]
  const row = t.one<KeyRow>(`SELECT ${COLUMNS} FROM keys WHERE tenant = ? AND name = ?`, t.tenant, name)
  if (row && row.disabled === 1) return { v: 1, status: 'disabled', name }
  if (!row) {
    if (t.one<{ n: number }>('SELECT COUNT(*) AS n FROM keys WHERE tenant = ?', t.tenant)!.n >= t.caps.maxKeys) {
      return { v: 1, status: 'invalid', message: `the tenant already has ${t.caps.maxKeys} keys, the most it may have` }
    }
    const k = newKey(t, actor, now, { name, scopes, kind: 'key', expiresAt: null })
    t.audit(actor, now, 'key.service', 'key', k.view.id as string, null, k.view)
    return { v: 1, status: 'ok', key: k.secret, keyId: /^viz_([A-Za-z0-9]+)_/.exec(k.secret)![1]!, name, scopes, issuedAt: now }
  }
  const before = keyView(t, row, now)
  for (const s of t.all<{ key_id: string }>('SELECT key_id FROM key_secrets WHERE tenant = ? AND key = ?', t.tenant, row.id)) t.publish(`key:${s.key_id}`, null, now)
  t.run('DELETE FROM key_secrets WHERE tenant = ? AND key = ?', t.tenant, row.id)
  bumpRevocation(t, now)
  const { keyId, secret } = mint()
  t.run('INSERT INTO key_secrets (tenant, key_id, key, secret_sha256, valid_until) VALUES (?, ?, ?, ?, NULL)', t.tenant, keyId, row.id, sha256Hex(secret))
  // The scopes are the contract's, whatever the row says.
  t.run('UPDATE keys SET key_id = ?, rotated_at = ?, scopes = ?, expires_at = NULL WHERE tenant = ? AND id = ?', keyId, now, JSON.stringify(scopes), t.tenant, row.id)
  publishKey(t, row.id, now)
  t.audit(actor, now, 'key.service', 'key', row.id, before, keyView(t, load(t, row.id), now))
  return { v: 1, status: 'ok', key: `viz_${keyId}_${secret}`, keyId, name, scopes, issuedAt: now }
}

/**
 * contracts/deploy-key.mjs, inside the caller's transaction: take on a key that a deploy made, as `service:viz-deploy/<keyId>`
 * with the scopes the contract fixes and the end its record gives. A key id this object already knows is left as it is:
 * another request took it on a moment ago, or it was disabled or has ended here, which its record in KV does not undo.
 * One audit entry, `key.service`, by the service. Nothing is written to KV: the record there is the deploy's, which
 * deletes it, and ends by itself. For the same reason the keys of earlier deploys that have ended are forgotten here
 * without a word to KV; nobody else would remove them.
 */
export function adoptDeployKey(t: Tenant, now: number, keyId: string, key: DeployKey): void {
  if (t.one('SELECT key FROM key_secrets WHERE tenant = ? AND key_id = ?', t.tenant, keyId)) return
  const prefix = `${SERVICE_KEY_PREFIX}${DEPLOY_SERVICE}/`
  for (const k of t.all<{ id: string }>('SELECT id FROM keys WHERE tenant = ? AND substr(name, 1, ?) = ? AND expires_at <= ?', t.tenant, prefix.length, prefix, now)) forgetKey(t, k.id)
  if (t.one<{ n: number }>('SELECT COUNT(*) AS n FROM keys WHERE tenant = ?', t.tenant)!.n >= t.caps.maxKeys) return
  const actor: Actor = { subject: `system:${DEPLOY_SERVICE}`, kind: 'system', name: DEPLOY_SERVICE }
  const id = `k_${randomId(22)}`
  t.run(
    'INSERT INTO keys (tenant, id, name, kind, scopes, key_id, created_at, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    t.tenant, id, prefix + keyId, 'key', JSON.stringify(DEPLOY_KEY_SCOPES), keyId, now, JSON.stringify(actor), key.endsAt,
  )
  t.run('INSERT INTO key_secrets (tenant, key_id, key, secret_sha256, valid_until) VALUES (?, ?, ?, ?, NULL)', t.tenant, keyId, id, key.secretSha256)
  t.audit(actor, now, 'key.service', 'key', id, null, keyView(t, load(t, id), now))
}

export const keyOps = {
  'keys.list': list,
  'keys.get': get,
  'keys.create': create,
  'keys.disable': setDisabled(true),
  'keys.enable': setDisabled(false),
  'keys.rotate': rotate,
  'keys.delete': remove,
} satisfies Record<string, Op>

export type { Ctx }
