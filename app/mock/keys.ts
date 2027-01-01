/**
 * control's key routes (control/README.md, "Keys (screen 8)"; control/src/ops-keys.ts), as control
 * answers them, over keys kept in memory. THIS IS A MOCK. The keys it knows are the mock's own
 * (the `--require-token` family of mock/server.ts, each a key here) and those created through it,
 * which then authenticate like any other: a key made here signs in, a disabled one is refused.
 *
 *   GET    /api/v1/control/keys[?limit=&cursor=]     { items, next, usage }
 *   GET    /api/v1/control/keys/{id}                 { key }
 *   POST   /api/v1/control/keys                      201 { key, secret, shownOnce, kv }
 *   POST   /api/v1/control/keys/{id}/disable|enable  { key, kv }
 *   POST   /api/v1/control/keys/{id}/rotate          { key, secret, shownOnce, overlapSeconds, kv }
 *   DELETE /api/v1/control/keys/{id}                 { deleted, kv }   (needs confirmName)
 *
 * Statuses, problem codes and words are control's, in its order of checks: the route (404, 405),
 * the key (401), a tenant in the query or body (400), the body (415, 400 bad-json), the scope
 * (403 missing-scope: these routes need `admin`), then the operation's own (422 invalid with its
 * field, 404 not-found, 409 name-taken, too-many-keys, last-admin-key, key-expired; D84's rule:
 * another admin key counts only if it lasts another hour, and the last usable admin key rotates
 * only with an hour's overlap). `e2e/contract.cjs` sends the same requests to control on the local
 * stack and compares the answers.
 *
 * Test hooks (`GET /__mock/keys?…`, not control's): `seed=<n>` adds n keys of varied scopes and
 * states, `reset=1` drops every key created or seeded, `fail=<kind>&count=<n>&op=list|write`
 * makes the next n requests of that kind fail (`gateway`: deploy/gateway's 502 when control does
 * not answer; `busy`: control's 503 schema-too-new with Retry-After; `refused`: a 409, a refusal the
 * page can be sure of; `lost`: the write is done and
 * then answered with the gateway's 502, as when control commits and its answer is lost),
 * `disable=<name>` disables a key behind the page's back (as another admin would), `drop=<name>`
 * deletes one so, `expire=<name>&in=<ms>` gives a key an expiry (a tenant from before D84),
 * `kv=refused&count=<n>` makes the next n writes answer kv "refused" (D88),
 * `used=1` gives the seeded keys the time each was last used: control's answer has the field, and nothing tells control that time yet
 * (control/README.md), so without the hook it is null for every key, as it is there.
 * `delay=<ms>` delays every keys answer. `fixed=<epoch ms>` stops the keys' clock
 * there and makes every id and secret it mints from then on (until `reset=1`, which starts the
 * sequence again) follow one fixed sequence, so that images of the same state show the same keys.
 */
import { createHash, randomBytes } from 'node:crypto'
import { readDryRun } from '../../contracts/dry-run'
import { timeOf } from '../../contracts/time'
import { refusedParameter } from './dashboards'
import type { MockResponse } from './handler'
import type { Caller } from './people'

export const KEYS_PATH = '/api/v1/control/keys'
export const KEYS_MOCK_PATH = '/__mock/keys'

/** control's scopes (control/src/routes.ts SCOPES), in its order. */
export const SCOPES = ['admin', 'dashboards:read', 'dashboards:write', 'dashboards:apply', 'write', 'read', 'monitors:read', 'monitors:write', 'monitors:ack'] as const
/** The owner key's scopes (D83, deploy/lib/owner.mjs). */
export const OWNER_SCOPES = ['admin', 'read', 'dashboards:read', 'monitors:read', 'monitors:ack']
const MAX_KEYS = 200
const MAX_OVERLAP_S = 7 * 86_400
const MIN_EXPIRY_MS = 5 * 60_000
const DAY_MS = 86_400_000

interface Actor {
  subject: string
  kind: 'user' | 'agent' | 'key' | 'system'
  name: string | null
}
interface Secret {
  keyId: string
  token: string
  validUntil: number | null
}
export interface MockKey {
  id: string
  name: string
  kind: 'key' | 'agent'
  scopes: string[]
  keyId: string
  secrets: Secret[]
  createdAt: number
  createdBy: Actor
  expiresAt: number | null
  disabled: boolean
  rotatedAt: number | null
  lastUsedAt: number | null
  samples: number | null
}

const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
/**
 * Fixed bytes (the `fixed` hook): sha256 of what is being minted (a key's name and how many times it
 * was minted) and a counter, so a key made or rotated in one image has the same public part in every
 * image, and two different keys never share one (design review r2, m-r2-4).
 */
function sequence(): (n: number, label?: string) => Buffer {
  let i = 0
  const per = new Map<string, number>()
  return (n, label) => {
    const out: Buffer[] = []
    const base = label === undefined ? `viz-mock-keys-${i++}` : `viz-mock-keys-${label}-${per.set(label, (per.get(label) ?? 0) + 1).get(label)}`
    for (let got = 0, j = 0; got < n; got += 32, j++) out.push(createHash('sha256').update(`${base}-${j}`).digest())
    return Buffer.concat(out).subarray(0, n)
  }
}
const ADMIN_MARGIN_MS = 3_600_000
const LAST_ADMIN_MIN_OVERLAP_S = 3600
const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString())

const problem = (status: number, code: string, title: string, detail: string, fix: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): MockResponse => ({
  status,
  body: { type: `https://viz.bitcru.sh/problems/${code}`, title, status, code, detail, fix, ...extra },
  headers: { 'Content-Type': 'application/problem+json', 'Cache-Control': 'no-store', ...headers },
})
const invalid = (detail: string, fix: string, extra: Record<string, unknown> = {}) => problem(422, 'invalid', 'Not valid', detail, fix, extra)
const notFound = () => problem(404, 'not-found', 'Not found', 'No such key.', 'List the keys you can see and use an id from that list. Ids from another tenant never resolve.')
const ok = (status: number, body: unknown): MockResponse => ({ status, body, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } })

/** Thrown inside an operation: answered as it is. */
class Refusal {
  constructor(readonly response: MockResponse) {}
}

export interface SeedKey {
  token: string
  name: string
  scopes: string[]
}

/** The keys of the mock's one tenant. `now` is milliseconds. */
export function createKeys({ seeds, now: clock = () => Date.now() }: { seeds: SeedKey[]; now?: () => number }) {
  const keys = new Map<string, MockKey>()
  let fixedAt: number | null = null
  let bytes: ((n: number, label?: string) => Buffer) | null = null
  let kvRefused = 0
  let usesRecorded = false
  /** What control says of its KV write: "refused" for the next writes the `kv` hook names, else "published". */
  const kvState = () => (kvRefused > 0 ? (kvRefused--, 'refused') : 'published')
  const now = () => fixedAt ?? clock()
  const randomId = (n: number, label?: string): string => [...(bytes ? bytes(n, label) : randomBytes(n))].map((b) => B62[b % 62]).join('')
  let failure: { kind: string; op: string; left: number } = { kind: '', op: '', left: 0 }
  let delayMs = 0
  const FIRST: Actor = { subject: 'key:k_mockfirstadminkey000000', kind: 'key', name: 'first admin key' }
  // The mock's own keys: created "before" anything made through it, a minute apart, by the system.
  const base = Date.UTC(2026, 10, 2, 9, 0)
  function seed(): void {
    seeds.forEach((s, i) => {
      const keyId = /^viz_([A-Za-z0-9]+)_/.exec(s.token)?.[1] ?? createHash('sha256').update(s.token).digest('hex').slice(0, 16)
      const id = `k_mock${createHash('sha256').update(s.name).digest('hex').slice(0, 18)}`
      // As bootstrap leaves a tenant (D83): the owner key made by the first key, which is gone; the others made by the owner key.
      const createdBy: Actor = s.name === 'owner' ? FIRST : { subject: `key:k_mock${createHash('sha256').update('owner').digest('hex').slice(0, 18)}`, kind: 'key', name: 'owner' }
      keys.set(id, { id, name: s.name, kind: 'key', scopes: [...s.scopes], keyId, secrets: [{ keyId, token: s.token, validUntil: null }], createdAt: base + i * 60_000, createdBy, expiresAt: null, disabled: false, rotatedAt: null, lastUsedAt: null, samples: null })
    })
  }
  seed()

  /** The key a token is, if it is live: enabled, not expired, its secret within its overlap. */
  function resolve(token: string | undefined): MockKey | null {
    if (!token) return null
    const t = now()
    for (const k of keys.values()) {
      const s = k.secrets.find((x) => x.token === token)
      if (!s) continue
      if (k.disabled || (k.expiresAt !== null && k.expiresAt <= t) || (s.validUntil !== null && s.validUntil <= t)) return null
      return k
    }
    return null
  }

  /** Who a request's key is: control's id of it, and the public part it was sent with (a rotated key has two for a while). */
  function caller(token: string | undefined): (Caller & { scopes: string[] }) | null {
    const k = resolve(token)
    return k ? { id: k.id, keyId: k.secrets.find((s) => s.token === token)!.keyId, name: k.name, scopes: [...k.scopes] } : null
  }

  function view(k: MockKey): Record<string, unknown> {
    const t = now()
    const previous = k.secrets.filter((s) => s.validUntil !== null && s.validUntil > t).reduce<number | null>((m, s) => Math.max(m ?? 0, s.validUntil!), null)
    return {
      id: k.id,
      name: k.name,
      kind: k.kind,
      scopes: [...k.scopes],
      prefix: `viz_${k.keyId}`,
      createdAt: iso(k.createdAt),
      createdBy: k.createdBy,
      expiresAt: iso(k.expiresAt),
      expired: k.expiresAt !== null && k.expiresAt <= t,
      disabled: k.disabled,
      rotatedAt: iso(k.rotatedAt),
      previousSecretValidUntil: iso(previous),
      lastUsedAt: usesRecorded ? iso(k.lastUsedAt) : null,
      samples24h: !usesRecorded || k.lastUsedAt === null ? null : (k.samples ?? 0),
    }
  }

  const ordered = (): MockKey[] => [...keys.values()].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  function load(id: string): MockKey {
    const k = keys.get(id)
    if (!k) throw new Refusal(notFound())
    return k
  }

  function fields(body: unknown, allowed: string[]): Record<string, unknown> {
    if (body === undefined || body === null) return {}
    if (typeof body !== 'object' || Array.isArray(body)) throw new Refusal(invalid('The request body must be a JSON object.', 'Send a JSON object.'))
    for (const k of Object.keys(body)) if (!allowed.includes(k)) throw new Refusal(invalid(`Unknown field "${k}" in the request body.`, `Allowed fields: ${allowed.join(', ')}.`, { field: k }))
    return body as Record<string, unknown>
  }

  /** D84, as control/src/ops-keys.ts lastAdminRule: the last standing admin key (no expiry), or, failing one, the last usable admin key that lasts the hour. */
  const usableAdmin = (k: MockKey) => k.scopes.includes('admin') && !k.disabled && (k.expiresAt === null || k.expiresAt > now())
  const standingAdmin = (k: MockKey) => k.scopes.includes('admin') && !k.disabled && k.expiresAt === null
  const lasting = (k: MockKey) => [...keys.values()].some((o) => o.id !== k.id && !o.disabled && (o.expiresAt === null || o.expiresAt > now() + ADMIN_MARGIN_MS) && o.scopes.includes('admin'))
  const rule = (k: MockKey): 'standing' | 'usable' | null => {
    if (standingAdmin(k) && ![...keys.values()].some((o) => o.id !== k.id && standingAdmin(o))) return 'standing'
    if (usableAdmin(k) && !lasting(k)) return 'usable'
    return null
  }
  const WHY = {
    standing: 'it is the last enabled admin key with no expiry, and a tenant must keep one: admin keys that expire would leave nobody able to manage it once they expired.',
    usable: 'it is the last enabled key with the admin scope: nobody could manage this tenant afterwards. Admin keys that expire within the hour do not count.',
  } as const
  const FIX = { standing: 'Create another admin key with no expiry first, then retry.', usable: 'Create another admin key first, then retry.' } as const
  function guardLastAdmin(k: MockKey, verb: string): void {
    const r = rule(k)
    if (!r) return
    throw new Refusal(problem(409, 'last-admin-key', 'Conflict', `Cannot ${verb} the key "${k.name}": ${WHY[r]}`, FIX[r]))
  }
  function guardLastAdminRotation(k: MockKey, overlap: number): void {
    if (overlap >= LAST_ADMIN_MIN_OVERLAP_S) return
    const r = rule(k)
    if (!r) return
    throw new Refusal(
      problem(
        409,
        'last-admin-key',
        'Conflict',
        `Cannot rotate the key "${k.name}" with an overlap under ${LAST_ADMIN_MIN_OVERLAP_S} seconds: ${WHY[r]} If the new secret were lost, that would happen at once.`,
        `Send "overlapSeconds" of at least ${LAST_ADMIN_MIN_OVERLAP_S}, or ${FIX[r].charAt(0).toLowerCase()}${FIX[r].slice(1)}`,
        { field: 'overlapSeconds' },
      ),
    )
  }
  function guardGrant(k: MockKey, verb: string): void {
    if (!k.name.startsWith('oauth:')) return
    const grant = k.name.slice('oauth:'.length)
    throw new Refusal(problem(409, 'grant-key', 'Conflict', `This key belongs to the OAuth grant ${grant}; it cannot be ${verb} on its own.`, `Revoke the grant instead: POST /api/v1/control/oauth/grants/${grant}/revoke. To suspend it, disable the key.`, { grant }))
  }

  function list(u: URL): MockResponse {
    const raw = u.searchParams.get('limit')
    const n = raw === null ? 50 : Number(raw)
    if (!Number.isInteger(n) || n < 1 || n > 200) return problem(400, 'bad-limit', 'Bad request', '"limit" must be an integer from 1 to 200.', 'Use a limit from 1 to 200, and follow "next" for more.')
    const cursor = u.searchParams.get('cursor')
    let after: [number, string] | null = null
    if (cursor) {
      try {
        const v = JSON.parse(Buffer.from(cursor.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')) as unknown
        if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'number' || typeof v[1] !== 'string') throw new Error('shape')
        after = [v[0], v[1]]
      } catch {
        return problem(400, 'bad-cursor', 'Bad request', 'The cursor is not one this API issued.', 'Start again without a cursor; use only the "next" value of the previous page.')
      }
    }
    const rows = ordered().filter((k) => !after || k.createdAt > after[0] || (k.createdAt === after[0] && k.id > after[1]))
    const page = rows.slice(0, n)
    const last = page[page.length - 1]
    const next = rows.length > n && last ? Buffer.from(JSON.stringify([last.createdAt, last.id])).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : null
    return ok(200, { items: page.map(view), next, usage: ordered().some((k) => k.lastUsedAt !== null) ? { source: 'Tenant.recordUsage', resolution: '1h' } : null })
  }

  function create(body: unknown, actor: Actor): MockResponse {
    const b = fields(body, ['name', 'scopes', 'kind', 'expiresAt', 'dryRun'])
    if (b.name === undefined || b.name === null) throw new Refusal(invalid('"name" is required.', 'Send "name" as a string.', { field: 'name' }))
    if (typeof b.name !== 'string') throw new Refusal(invalid('"name" must be a string.', 'Send "name" as a string.', { field: 'name' }))
    const name = b.name.trim()
    if (name.length < 1 || name.length > 80) throw new Refusal(invalid('"name" must be 1 to 80 characters.', 'Shorten or fill in "name".', { field: 'name' }))
    if (name.startsWith('service:')) throw new Refusal(invalid('Key names starting with "service:" are reserved for keys viz issues to its own services.', 'Choose another name.', { field: 'name' }))
    if (name.startsWith('oauth:')) throw new Refusal(invalid('Key names starting with "oauth:" are reserved for the keys of OAuth grants.', 'Choose another name.', { field: 'name' }))
    if (!Array.isArray(b.scopes) || b.scopes.length === 0 || !b.scopes.every((s) => typeof s === 'string' && (SCOPES as readonly string[]).includes(s))) {
      throw new Refusal(invalid('"scopes" must be a non-empty list of known scopes.', `Choose from: ${SCOPES.join(', ')}.`, { field: 'scopes' }))
    }
    const scopes = [...new Set(b.scopes as string[])]
    const kind = b.kind === undefined ? 'key' : b.kind
    if (kind !== 'key' && kind !== 'agent') throw new Refusal(invalid('"kind" must be "key" or "agent".', 'Use "agent" for a key an agent will act with, so its changes are shown as made by an agent.', { field: 'kind' }))
    let expiresAt: number | null = null
    if (b.expiresAt !== undefined && b.expiresAt !== null) {
      expiresAt = timeOf(b.expiresAt)
      if (expiresAt === null || expiresAt < now() + MIN_EXPIRY_MS) {
        throw new Refusal(invalid('"expiresAt" must be an RFC 3339 time with a zone, at least 5 minutes from now.', 'Send e.g. "2028-01-01T00:00:00Z", or leave it out for a key that does not expire.', { field: 'expiresAt' }))
      }
    }
    if ([...keys.values()].some((k) => k.name === name)) throw new Refusal(problem(409, 'name-taken', 'Conflict', `A key named "${name}" already exists.`, 'Choose another name, or delete the existing key first.'))
    if (keys.size >= MAX_KEYS) throw new Refusal(problem(409, 'too-many-keys', 'Conflict', `This tenant already has ${MAX_KEYS} keys, the most it may have.`, 'Delete keys that are no longer used.'))
    const keyId = randomId(16, `${name}/key`)
    const token = `viz_${keyId}_${randomId(40, `${name}/secret`)}`
    const k: MockKey = { id: `k_${randomId(22, `${name}/id`)}`, name, kind, scopes, keyId, secrets: [{ keyId, token, validUntil: null }], createdAt: now(), createdBy: actor, expiresAt, disabled: false, rotatedAt: null, lastUsedAt: null, samples: null }
    const dryRun = b.dryRun === true
    if (!dryRun) keys.set(k.id, k)
    // A dry run made nothing, so nothing in its answer can be looked up or used.
    if (dryRun) return ok(201, { dryRun: true, key: { ...view(k), id: null, prefix: null }, secret: null, shownOnce: false })
    return ok(201, { key: view(k), secret: token, shownOnce: true, kv: kvState() })
  }

  function setDisabled(id: string, body: unknown, disabled: boolean): MockResponse {
    const b = fields(body, ['dryRun'])
    const k = load(id)
    if (disabled) guardLastAdmin(k, 'disable')
    if (b.dryRun === true) return ok(200, { dryRun: true, key: { ...view(k), disabled } })
    k.disabled = disabled
    k.secrets = k.secrets.filter((s) => s.validUntil === null || s.validUntil > now())
    return ok(200, { key: view(k), kv: kvState() })
  }

  function rotate(id: string, body: unknown): MockResponse {
    const b = fields(body, ['overlapSeconds', 'dryRun'])
    let overlap = 0
    if (b.overlapSeconds !== undefined) {
      const v = b.overlapSeconds
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_OVERLAP_S) {
        throw new Refusal(invalid(`"overlapSeconds" must be an integer from 0 to ${MAX_OVERLAP_S}.`, 'Send "overlapSeconds" as a whole number in that range.', { field: 'overlapSeconds' }))
      }
      overlap = v
    }
    if (overlap > 0 && overlap < 60) {
      throw new Refusal(invalid('"overlapSeconds" must be 0 or at least 60.', 'Send at least 60: every service needs about that long to hear of the new secret. Send 0 to end the old one now.', { field: 'overlapSeconds' }))
    }
    const k = load(id)
    guardGrant(k, 'rotated')
    if (k.expiresAt !== null && k.expiresAt <= now()) {
      throw new Refusal(problem(409, 'key-expired', 'Conflict', `The key "${k.name}" expired at ${iso(k.expiresAt)}; a new secret for it would not work.`, 'Create a new key instead, and delete this one.'))
    }
    guardLastAdminRotation(k, overlap)
    const t = now()
    const keyId = randomId(16, `${k.name}/key`)
    const token = `viz_${keyId}_${randomId(40, `${k.name}/secret`)}`
    const kept = k.secrets.filter((s) => s.validUntil === null || s.validUntil > t)
    const secrets = overlap === 0 ? [] : kept.map((s) => (s.validUntil === null ? { ...s, validUntil: t + overlap * 1000 } : s))
    if (b.dryRun === true) return ok(200, { dryRun: true, key: { ...view({ ...k, secrets, rotatedAt: t }), prefix: null }, secret: null, shownOnce: false, overlapSeconds: overlap })
    k.secrets = [...secrets, { keyId, token, validUntil: null }]
    k.keyId = keyId
    k.rotatedAt = t
    return ok(200, { key: view(k), secret: token, shownOnce: true, overlapSeconds: overlap, kv: kvState() })
  }

  function remove(id: string, body: unknown, u: URL): MockResponse {
    const b = fields(body, ['confirmName', 'dryRun'])
    const k = load(id)
    const confirm = b.confirmName ?? u.searchParams.get('confirmName') ?? undefined
    if (confirm !== k.name) {
      throw new Refusal(invalid('Deleting a key needs its name repeated as confirmation.', 'Send {"confirmName": "<the key\'s exact name>"} in the body (or ?confirmName=). To stop a key without deleting it, disable it.', { field: 'confirmName' }))
    }
    guardLastAdmin(k, 'delete')
    guardGrant(k, 'deleted')
    if (b.dryRun === true) return ok(200, { dryRun: true, deleted: k.id })
    keys.delete(k.id)
    return ok(200, { deleted: k.id, kv: 'published' })
  }

  /**
   * One request to the key routes. `caller` is the key the request authenticated as (null: no
   * key or one that is not live); `contentType` and `rawBody` are the request's.
   */
  function handle(method: string, u: URL, rawBody: string, contentType: string, caller: MockKey | null): MockResponse & { delayMs?: number } {
    const answer = (r: MockResponse) => (delayMs ? { ...r, delayMs } : r)
    const rest = u.pathname.slice(KEYS_PATH.length)
    const m = /^(?:\/([^/]+)(?:\/(disable|enable|rotate))?)?$/.exec(rest)
    if (!m) return answer(problem(404, 'not-found', 'Not found', 'No such resource.', 'See /api/v1/control/openapi.json for the routes.'))
    const [, id, verb] = m
    const allow = !id ? ['GET', 'POST'] : verb ? ['POST'] : ['GET', 'DELETE']
    if (!allow.includes(method)) return answer(problem(405, 'method-not-allowed', 'Method not allowed', `${method} is not supported here.`, `Use one of: ${allow.join(', ')}.`, {}, { Allow: allow.join(', ') }))
    const write = method !== 'GET'
    const lost = failure.kind === 'lost' && failure.left > 0 && write && (failure.op === '' || failure.op === 'write')
    if (lost) failure.left--
    else if (failure.left > 0 && (failure.op === '' || failure.op === (write ? 'write' : 'list'))) {
      failure.left--
      // A sure refusal (4xx) that control could give for any write: the key was changed by another admin while this was asked.
      if (failure.kind === 'refused') return answer(problem(409, 'key-changed', 'Conflict', 'The key was changed by another request while this one was handled.', 'Read the key again, then retry.'))
      if (failure.kind === 'busy') return answer(problem(503, 'schema-too-new', 'Unavailable', "This tenant's data was last written by a newer release of the service (storage version 9; this release knows up to 8). Nothing was changed.", 'Retry after the number of seconds in Retry-After. A deployment is in progress or was rolled back.', {}, { 'Retry-After': '30' }))
      return answer({ status: 502, body: { status: 'error', errorType: 'unavailable', error: 'control did not answer; retry' }, headers: { 'Retry-After': '1' } })
    }
    if (!caller) {
      return answer(problem(401, 'unauthenticated', 'Not authenticated', 'The API key is missing, malformed, unknown, disabled or expired.', 'Send "Authorization: Bearer viz_<keyId>_<secret>" with a key that is enabled and not expired.', {}, { 'WWW-Authenticate': 'Bearer realm="viz"' }))
    }
    if (u.searchParams.has('tenant')) return answer(problem(400, 'tenant-not-accepted', 'Bad request', 'A tenant was named in the query string. This API never takes a tenant from a request.', 'Remove it. The tenant is always the one your credential belongs to (see GET /api/v1/control/whoami).'))
    let body: unknown
    if (write && rawBody.length > 0) {
      const type = contentType.split(';')[0]!.trim().toLowerCase()
      if (type !== 'application/json' && type !== 'application/json-patch+json') return answer(problem(415, 'not-json', 'Unsupported media type', 'The request body must be JSON.', 'Send "Content-Type: application/json".'))
      try {
        body = JSON.parse(rawBody)
      } catch {
        return answer(problem(400, 'bad-json', 'Bad request', 'The request body is not valid JSON.', 'Send a JSON object.'))
      }
      if (typeof body === 'object' && body !== null && !Array.isArray(body) && 'tenant' in body) {
        return answer(problem(400, 'tenant-not-accepted', 'Bad request', 'A tenant was named in the body. This API never takes a tenant from a request.', 'Remove it. The tenant is always the one your credential belongs to (see GET /api/v1/control/whoami).'))
      }
    }
    if (!caller.scopes.includes('admin')) {
      return answer(problem(403, 'missing-scope', 'Not allowed', 'This needs one of the scopes: admin.', `Use a key that has one of: admin. This key has: ${caller.scopes.join(', ') || 'none'}.`, { required: ['admin'] }))
    }
    // What every route settles first (control/src/tenant.ts `askedOf`): whether it is a dry run, and that the query has nothing the route does not take.
    if (write) {
      if (body !== undefined && (typeof body !== 'object' || body === null || Array.isArray(body))) return answer(invalid('The request body must be a JSON object.', 'Send a JSON object, or no body at all.'))
      const fieldsSent = (body ?? {}) as Record<string, unknown>
      const asked = readDryRun(u.searchParams, fieldsSent)
      if (!asked.ok) return answer(invalid(asked.problems[0]!.message, asked.problems[0]!.fix, { field: asked.problems[0]!.path }))
      body = { ...fieldsSent, dryRun: asked.dryRun }
    }
    const refused = refusedParameter(u.searchParams, write ? [...(method === 'DELETE' ? ['confirmName'] : []), 'dryRun'] : id ? [] : ['limit', 'cursor'])
    if (refused) return answer(refused)
    const actor: Actor = { subject: `key:${caller.id}`, kind: caller.kind, name: caller.name }
    // `lost`: whatever control did, the page hears only the gateway's 502.
    if (lost) {
      try {
        if (!id) create(body, actor)
        else if (verb === 'disable' || verb === 'enable') setDisabled(id, body, verb === 'disable')
        else if (verb === 'rotate') rotate(id, body)
        else if (method === 'DELETE') remove(id, body, u)
      } catch (e) {
        if (!(e instanceof Refusal)) throw e
      }
      return answer({ status: 502, body: { status: 'error', errorType: 'unavailable', error: 'control did not answer; retry' }, headers: { 'Retry-After': '1' } })
    }
    try {
      if (!id) return answer(method === 'GET' ? list(u) : create(body, actor))
      if (verb === 'disable' || verb === 'enable') return answer(setDisabled(id, body, verb === 'disable'))
      if (verb === 'rotate') return answer(rotate(id, body))
      if (method === 'GET') return answer(ok(200, { key: view(load(id)) }))
      return answer(remove(id, body, u))
    } catch (e) {
      if (e instanceof Refusal) return answer(e.response)
      throw e
    }
  }

  /** The test hooks (not control's). */
  function control(u: URL): MockResponse {
    const p = u.searchParams
    if (p.get('reset') === '1') {
      keys.clear()
      seed()
      failure = { kind: '', op: '', left: 0 }
      delayMs = 0
      fixedAt = null
      bytes = null
      kvRefused = 0
      usesRecorded = false
    }
    if (p.get('used') !== null) usesRecorded = p.get('used') === '1'
    const fixed = p.get('fixed')
    if (fixed !== null) {
      fixedAt = Number(fixed)
      bytes = sequence()
    }
    const n = Number(p.get('seed') ?? 0)
    if (n > 0) {
      const t = now()
      const PATTERNS: [string, string[], 'key' | 'agent'][] = [
        ['collector', ['write'], 'key'],
        ['grafana', ['read'], 'key'],
        ['on-call phone', ['read', 'dashboards:read', 'monitors:read', 'monitors:ack'], 'key'],
        ['incident agent', ['read', 'dashboards:read', 'dashboards:write'], 'agent'],
        ['ci deploys', ['dashboards:apply'], 'key'],
      ]
      for (let i = 0; i < n; i++) {
        const [stem, scopes, kind] = PATTERNS[i % PATTERNS.length]!
        const name = `${stem} ${String(i + 1).padStart(2, '0')}`
        // Ids and prefixes follow from the name, so the same seed shows the same keys in every image.
        const h = createHash('sha256').update(`seed:${name}`).digest()
        const keyId = [...h.subarray(0, 16)].map((b) => B62[b % 62]).join('')
        const expiresAt = i % 7 === 3 ? t + 30 * DAY_MS : i % 11 === 5 ? t - DAY_MS : null
        const usedAt = i % 4 === 0 ? null : t - (i % 13) * 60_000 - 4_000
        const k: MockKey = {
          id: `k_seed${[...h.subarray(16, 32)].map((b) => B62[b % 62]).join('')}`,
          name,
          kind,
          scopes: [...scopes],
          keyId,
          secrets: [{ keyId, token: `viz_${keyId}_${[...createHash('sha256').update(`secret:${name}`).digest()].map((b) => B62[b % 62]).join('')}`, validUntil: null }],
          createdAt: t - (n - i) * 3 * 3_600_000,
          createdBy: { subject: `key:k_mock${createHash('sha256').update('owner').digest('hex').slice(0, 18)}`, kind: 'key', name: 'owner' },
          expiresAt,
          disabled: i % 9 === 4,
          rotatedAt: null,
          // An expired key was last used before it expired (design review M9).
          lastUsedAt: usedAt === null ? null : expiresAt !== null && expiresAt <= t ? expiresAt - 2 * 3_600_000 : usedAt,
          samples: i % 4 === 0 ? null : stem === 'collector' ? 5_760_000 + i * 1000 : 0,
        }
        keys.set(k.id, k)
      }
    }
    const fail = p.get('fail')
    if (fail !== null) failure = { kind: fail, op: p.get('op') ?? '', left: Number(p.get('count') ?? 1) }
    if (p.get('delay') !== null) delayMs = Number(p.get('delay'))
    const off = p.get('disable')
    if (off !== null) for (const k of keys.values()) if (k.name === off) k.disabled = true
    // `kv=refused&count=<n>`: the next n writes answer kv "refused", as control does when KV will not take a record (D88).
    if (p.get('kv') === 'refused') kvRefused = Number(p.get('count') ?? 1)
    // A tenant from before D84 (review d83-keys-r3, N3-2): `expire=<name>&in=<ms>` gives that key an expiry.
    const exp = p.get('expire')
    if (exp !== null) for (const k of keys.values()) if (k.name === exp) k.expiresAt = now() + Number(p.get('in') ?? DAY_MS)
    const drop = p.get('drop')
    if (drop !== null) for (const k of [...keys.values()]) if (k.name === drop) keys.delete(k.id)
    return { status: 200, body: { keys: keys.size, failure, delayMs }, headers: { 'Content-Type': 'application/json' } }
  }

  return { handle, control, resolve, caller, keys }
}
