import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { authenticate } from '../../edge/src/auth'
import { auditOf, call, clearAuthCache, env, get, kvGet, makeKey, newTenant, post, stubOf } from './helpers'
import { expiryOf, maxExpiryMs } from '../src/ops-keys'
import { kvExpiration, kvLimitBroken } from '../src/tenant'

const edgeReq = (key: string) => new Request('https://viz.bitcru.sh/api/v1/write', { headers: { Authorization: `Bearer ${key}` } })
/** Edge's own verifier, against the same KV, with its cache emptied first unless told otherwise. */
async function edgeAccepts(key: string, scope: 'write' | 'read' = 'write', now?: number, keepCache = false): Promise<string | number> {
  if (!keepCache) clearAuthCache()
  try {
    return (await authenticate(edgeReq(key), env.CONFIG, scope, now)).tenant
  } catch (e) {
    return (e as { status: number }).status
  }
}
const sha256 = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('')

/** Every value of every row of every table in the tenant's SQLite, as one string. */
async function dumpStorage(tenant: string): Promise<string> {
  return runInDurableObject(stubOf(tenant), (_i, state) => {
    const tables = state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'").toArray()
    return JSON.stringify(tables.map((t) => state.storage.sql.exec(`SELECT * FROM "${t.name as string}"`).toArray()))
  })
}

describe('keys', () => {
  it('create returns the full key once; only the SHA-256 of the secret is stored, here and in KV, in edge\'s exact record format', async () => {
    const t = await newTenant()
    const res = await post(t.admin, '/keys', { name: 'prod collectors', scopes: ['write'] })
    expect(res.status, res.text).toBe(201)
    expect(res.body.kv).toBe('published')
    const full: string = res.body.secret
    const m = /^viz_([A-Za-z0-9]{16})_([A-Za-z0-9]{40})$/.exec(full)!
    expect(m).not.toBeNull()
    const [, keyId, secret] = m
    expect(res.body.key.prefix).toBe(`viz_${keyId}`)

    // KV: exactly edge's KeyRecord, nothing more.
    const record = await kvGet(`key:${keyId}`)
    expect(record).toEqual({ tenant: t.tenant, secretSha256: await sha256(secret!), scopes: ['write'], disabled: false })
    expect(JSON.stringify(record)).not.toContain(secret!)

    // Edge's verifier, imported from edge/src, accepts it for the tenant and the scope it has, and not for another.
    expect(await edgeAccepts(full, 'write')).toBe(t.tenant)
    expect(await edgeAccepts(full, 'read')).toBe(403)
    expect(await edgeAccepts(`${full}x`)).toBe(401)

    // Nothing stored anywhere contains the secret; the hash is there.
    const dump = await dumpStorage(t.tenant)
    expect(dump).not.toContain(secret!)
    expect(dump).toContain(await sha256(secret!))

    // No later response contains the secret or its hash: list, get, audit.
    const list = await get(t.admin, '/keys')
    const one = await get(t.admin, `/keys/${res.body.key.id}`)
    const audit = await get(t.admin, '/audit')
    for (const r of [list, one, audit]) {
      expect(r.status).toBe(200)
      expect(r.text).not.toContain(secret!)
      expect(r.text).not.toContain(await sha256(secret!))
    }
    expect(one.body.key.secret).toBeUndefined()
  })

  it('list shows the columns of the keys screen and nulls for usage nobody has reported', async () => {
    const t = await newTenant()
    const k = await makeKey(t.admin, ['read'], { name: 'grafana' })
    const list = await get(t.admin, '/keys')
    expect(list.body.items).toHaveLength(2)
    const row = list.body.items.find((x: any) => x.id === k.id)
    expect(row).toMatchObject({ name: 'grafana', kind: 'key', scopes: ['read'], prefix: `viz_${k.keyId}`, disabled: false, expiresAt: null, lastUsedAt: null, samples24h: null })
    expect(row.createdBy).toEqual({ subject: `key:${t.adminId}`, kind: 'key', name: 'first admin key' })
    expect(Date.parse(row.createdAt)).toBeGreaterThan(Date.now() - 60_000)
    expect(Object.keys(row).sort()).toEqual(['createdAt', 'createdBy', 'disabled', 'expired', 'expiresAt', 'id', 'kind', 'lastUsedAt', 'name', 'prefix', 'previousSecretValidUntil', 'rotatedAt', 'samples24h', 'scopes'])
    // paging with an opaque cursor
    const p1 = await get(t.admin, '/keys?limit=1')
    expect(p1.body.items).toHaveLength(1)
    expect(typeof p1.body.next).toBe('string')
    const p2 = await get(t.admin, `/keys?limit=1&cursor=${p1.body.next}`)
    expect(p2.body.items[0].id).not.toBe(p1.body.items[0].id)
    expect(p2.body.next).toBeNull()
  })

  it('recordUsage is the interface for last used and samples in 24 h; until it is called both are null', async () => {
    const t = await newTenant()
    const other = await newTenant()
    const k = await makeKey(t.admin, ['write'])
    const now = Date.now()
    const row = async () => (await get(t.admin, `/keys/${k.id}`)).body.key
    expect(await row()).toMatchObject({ lastUsedAt: null, samples24h: null })
    // a batch from the data path: two recent reports, one older than 24 h, one for a key id nobody has
    const r = await stubOf(t.tenant).recordUsage(t.tenant, [
      { keyId: k.keyId, at: now - 5_000, samples: 1200 },
      { keyId: k.keyId, at: now - 3 * 3_600_000, samples: 300 },
      { keyId: k.keyId, at: now - 30 * 3_600_000, samples: 99_999 },
      { keyId: 'nosuchkeyid', at: now, samples: 5 },
    ])
    expect(r).toEqual({ accepted: 3, unknown: 1 })
    expect(await row()).toMatchObject({ lastUsedAt: new Date(now - 5_000).toISOString(), samples24h: 1500 })
    // reported with the wrong tenant, or to another tenant's object: nothing is recorded
    expect(await stubOf(other.tenant).recordUsage(other.tenant, [{ keyId: k.keyId, at: now, samples: 7 }])).toEqual({ accepted: 0, unknown: 1 })
    expect(await stubOf(t.tenant).recordUsage(other.tenant, [{ keyId: k.keyId, at: now, samples: 7 }])).toEqual({ accepted: 0, unknown: 1 })
    expect((await row()).samples24h).toBe(1500)
    // usage is not a configuration change: it is not in the audit log
    expect((await auditOf(t.admin)).map((a) => a.action)).toEqual(['key.create', 'tenant.provision'])
  })

  it('disable stops the key on this API at once and at edge when its cache entry ends; enable brings it back', async () => {
    const t = await newTenant()
    const k = await makeKey(t.admin, ['write', 'dashboards:read'])
    const t0 = Date.now()
    expect(await edgeAccepts(k.key, 'write', t0)).toBe(t.tenant) // edge now holds a cached copy of its record
    expect((await get(k.key, '/whoami')).status).toBe(200)
    expect(await kvGet(`revocation:${t.tenant}`)).toBeNull()

    const res = await post(t.admin, `/keys/${k.id}/disable`)
    expect(res.status, res.text).toBe(200)
    expect(res.body.key.disabled).toBe(true)
    expect(await kvGet(`key:${k.keyId}`)).toMatchObject({ disabled: true, tenant: t.tenant })
    const revocation = await kvGet(`revocation:${t.tenant}`)
    expect(revocation.generation).toBe(1)
    expect(revocation.revokedBefore).toBeGreaterThanOrEqual(t0)

    // The control API asks the Tenant object, so it refuses immediately, cache or no cache.
    expect((await get(k.key, '/whoami')).status).toBe(401)
    // Edge, with its cached copy from before: still accepted until the copy is 20 s old, refused after.
    expect(await edgeAccepts(k.key, 'write', t0 + 19_000, true)).toBe(t.tenant)
    expect(await edgeAccepts(k.key, 'write', t0 + 20_001, true)).toBe(401)
    expect(await edgeAccepts(k.key)).toBe(401)

    const en = await post(t.admin, `/keys/${k.id}/enable`)
    expect(en.body.key.disabled).toBe(false)
    expect((await kvGet(`key:${k.keyId}`)).disabled).toBe(false)
    expect(await edgeAccepts(k.key)).toBe(t.tenant)
    expect((await get(k.key, '/whoami')).status).toBe(200)
    expect((await kvGet(`revocation:${t.tenant}`)).generation).toBe(1) // enabling revokes nothing
  })

  it('rotate switches the secret: at once by default, or with an overlap during which both work', async () => {
    const t = await newTenant()
    const k = await makeKey(t.admin, ['write', 'dashboards:read'])

    const r1 = await post(t.admin, `/keys/${k.id}/rotate`)
    expect(r1.status, r1.text).toBe(200)
    const k2: string = r1.body.secret
    expect(k2).not.toBe(k.key)
    expect(r1.body.key.id).toBe(k.id)
    expect(r1.body.key.prefix).toBe(k2.slice(0, k2.lastIndexOf('_')))
    expect(await kvGet(`key:${k.keyId}`)).toBeNull()
    expect(await edgeAccepts(k.key)).toBe(401)
    expect(await edgeAccepts(k2)).toBe(t.tenant)
    expect((await get(k.key, '/whoami')).status).toBe(401)
    expect((await get(k2, '/whoami')).body.subject).toBe(`key:${k.id}`)
    expect((await kvGet(`revocation:${t.tenant}`)).generation).toBe(1)

    // with an overlap: old and new both authenticate; the old KV record carries an expiration
    const before = Date.now()
    const r2 = await post(t.admin, `/keys/${k.id}/rotate`, { overlapSeconds: 3600 })
    const k3: string = r2.body.secret
    expect(await edgeAccepts(k2)).toBe(t.tenant)
    expect(await edgeAccepts(k3)).toBe(t.tenant)
    expect((await get(k2, '/whoami')).status).toBe(200)
    expect((await get(k3, '/whoami')).status).toBe(200)
    const oldId = /^viz_([^_]+)_/.exec(k2)![1]!
    const listed = await env.CONFIG.list({ prefix: `key:${oldId}` })
    const exp = listed.keys[0]!.expiration!
    expect(exp).toBeGreaterThanOrEqual(Math.floor(before / 1000) + 3600)
    expect(exp).toBeLessThanOrEqual(Math.ceil(Date.now() / 1000) + 3601)
    const newId = /^viz_([^_]+)_/.exec(k3)![1]!
    expect((await env.CONFIG.list({ prefix: `key:${newId}` })).keys[0]!.expiration).toBeUndefined()
    expect(Date.parse(r2.body.key.previousSecretValidUntil)).toBeGreaterThan(before + 3_599_000)
    expect((await kvGet(`revocation:${t.tenant}`)).generation).toBe(1) // nothing was revoked by an overlapping rotation

    // when the overlap is over, the Tenant object no longer knows the old secret
    await runInDurableObject(stubOf(t.tenant), (_i, state) => void state.storage.sql.exec('UPDATE key_secrets SET valid_until = ? WHERE tenant = ? AND key_id = ?', Date.now() - 1, t.tenant, oldId))
    expect((await get(k2, '/whoami')).status).toBe(401)
    expect((await get(k3, '/whoami')).status).toBe(200)

    // an overlap shorter than services need to hear of the change is refused, not rounded
    const bad = await post(t.admin, `/keys/${k.id}/rotate`, { overlapSeconds: 30 })
    expect(bad.status).toBe(422)
    expect(bad.body.fix).toContain('60')
    expect((await get(k3, '/whoami')).status).toBe(200)
  })

  it('an overlap of a minute is a minute: at edge as here the old secret works until it is over and not after, whatever happens to the key meanwhile', async () => {
    const t = await newTenant()
    const k = await makeKey(t.admin, ['write', 'dashboards:read'])
    const asked = Date.now()
    const r = await post(t.admin, `/keys/${k.id}/rotate`, { overlapSeconds: 60 })
    expect(r.body.kv).toBe('published')
    const end = Date.parse(r.body.key.previousSecretValidUntil)
    expect(end).toBeGreaterThanOrEqual(asked + 60_000)
    expect(end).toBeLessThanOrEqual(Date.now() + 60_000)
    expect(await kvGet(`key:${k.keyId}`)).toMatchObject({ disabled: false, expiresAt: end })
    expect(await edgeAccepts(k.key)).toBe(t.tenant)
    expect(await edgeAccepts(k.key, 'write', end - 1)).toBe(t.tenant)
    expect(await edgeAccepts(k.key, 'write', end)).toBe(401)
    expect(await edgeAccepts(k.key, 'write', end, true)).toBe(401) // from the cached record as well
    // The new secret has no end.
    const newId = /^viz_([^_]+)_/.exec(r.body.secret)![1]!
    expect(await kvGet(`key:${newId}`)).not.toHaveProperty('expiresAt')

    // Changed when the overlap has seconds left: still an overlap, still with that end.
    const soon = Date.now() + 5_000
    await runInDurableObject(stubOf(t.tenant), (_i, state) => void state.storage.sql.exec('UPDATE key_secrets SET valid_until = ? WHERE tenant = ? AND key_id = ?', soon, t.tenant, k.keyId))
    expect((await post(t.admin, `/keys/${k.id}/disable`)).body.kv).toBe('published')
    expect(await kvGet(`key:${k.keyId}`)).toMatchObject({ disabled: true, expiresAt: soon })
    expect(await edgeAccepts(k.key)).toBe(401)
    await post(t.admin, `/keys/${k.id}/enable`)
    expect(await edgeAccepts(k.key)).toBe(t.tenant)
    expect(await edgeAccepts(k.key, 'write', soon)).toBe(401)
    // Its record is cleared away by KV afterwards, by itself.
    const expiration = (await env.CONFIG.list({ prefix: `key:${k.keyId}` })).keys[0]!.expiration!
    expect(expiration * 1000).toBeGreaterThan(soon)
    expect(expiration * 1000).toBeLessThan(Date.now() + 95_000)
  })

  it('a key made to expire ends at that moment, at edge as here', async () => {
    const t = await newTenant()
    const end = Date.now() + 10 * 60_000
    const k = await makeKey(t.admin, ['write', 'dashboards:read'], { expiresAt: new Date(end).toISOString() })
    expect((await kvGet(`key:${k.keyId}`)).expiresAt).toBe(end)
    expect(await edgeAccepts(k.key, 'write', end - 1)).toBe(t.tenant)
    expect(await edgeAccepts(k.key, 'write', end, true)).toBe(401)
    // An overlap that would go on for longer than the key ends with the key.
    const r = await post(t.admin, `/keys/${k.id}/rotate`, { overlapSeconds: 3600 })
    for (const id of [k.keyId, /^viz_([^_]+)_/.exec(r.body.secret)![1]!]) expect((await kvGet(`key:${id}`)).expiresAt).toBe(end)
  })

  it('the KV expiration of a record only clears it away: never before its end, never sooner than KV can, and not at all when it is over', () => {
    const now = Date.parse('2027-03-01T00:00:00.500Z')
    const s = Math.floor(now / 1000)
    const says = JSON.stringify({ tenant: 't', expiresAt: 1 })
    expect(kvExpiration({ value: says, expiration: s }, now)).toBeNull()
    for (const left of [1, 59, 60, 61, 90]) expect(kvExpiration({ value: says, expiration: s + left }, now), `${left} s`).toBe(s + 1 + 90)
    for (const left of [92, 3600]) expect(kvExpiration({ value: says, expiration: s + left }, now), `${left} s`).toBe(s + left)
    // A record that does not say when it ends, as releases before D114 queued them, ends with its expiration or just before.
    for (const left of [0, 1, 60, 61]) expect(kvExpiration({ value: '{"tenant":"t"}', expiration: s + left }, now), `${left} s`).toBeNull()
    for (const left of [62, 90, 3600]) expect(kvExpiration({ value: '{"tenant":"t"}', expiration: s + left }, now), `${left} s`).toBe(s + left)
  })

  it('delete needs the key\'s name repeated; then the key is gone everywhere', async () => {
    const t = await newTenant()
    const k = await makeKey(t.admin, ['write'], { name: 'staging collectors' })
    for (const body of [{}, { confirmName: 'staging' }, { confirmName: 'Staging collectors' }, { confirmName: k.id }]) {
      const res = await call(t.admin, 'DELETE', `/keys/${k.id}`, body)
      expect(res.status).toBe(422)
      expect(res.body.fix).toContain('confirmName')
    }
    expect((await call(t.admin, 'DELETE', `/keys/${k.id}`)).status).toBe(422)
    expect(await edgeAccepts(k.key)).toBe(t.tenant)
    const res = await call(t.admin, 'DELETE', `/keys/${k.id}`, { confirmName: 'staging collectors' })
    expect(res.status, res.text).toBe(200)
    expect(await kvGet(`key:${k.keyId}`)).toBeNull()
    expect(await edgeAccepts(k.key)).toBe(401)
    expect((await get(t.admin, `/keys/${k.id}`)).status).toBe(404)
    expect((await get(t.admin, '/keys')).body.items.map((x: any) => x.id)).toEqual([t.adminId])
    expect((await kvGet(`revocation:${t.tenant}`)).generation).toBe(1)
    // the query-string form of the confirmation works too
    const k2 = await makeKey(t.admin, ['write'], { name: 'tmp' })
    expect((await call(t.admin, 'DELETE', `/keys/${k2.id}?confirmName=tmp`)).status).toBe(200)
  })

  it('expiry: carried to KV as the record\'s expiration, enforced by the Tenant object', async () => {
    const t = await newTenant()
    const soon = await post(t.admin, '/keys', { name: 'too soon', scopes: ['read'], expiresAt: new Date(Date.now() + 30_000).toISOString() })
    expect(soon.status).toBe(422)
    expect((await post(t.admin, '/keys', { name: 'bad', scopes: ['read'], expiresAt: 'tomorrow' })).status).toBe(422)
    const at = Date.now() + 7 * 86_400_000
    const k = await makeKey(t.admin, ['read', 'dashboards:read'], { name: 'temp', expiresAt: new Date(at).toISOString() })
    expect((await env.CONFIG.list({ prefix: `key:${k.keyId}` })).keys[0]!.expiration).toBe(Math.ceil(at / 1000))
    expect((await get(k.key, '/whoami')).status).toBe(200)
    await runInDurableObject(stubOf(t.tenant), (_i, state) => void state.storage.sql.exec('UPDATE keys SET expires_at = ? WHERE tenant = ? AND id = ?', Date.now() - 1, t.tenant, k.id))
    expect((await get(k.key, '/whoami')).status).toBe(401)
    expect((await get(t.admin, `/keys/${k.id}`)).body.key.expired).toBe(true)
  })

  it('validation, scopes and the last-admin guard', async () => {
    const t = await newTenant()
    const bad = [
      { scopes: ['write'] },
      { name: '', scopes: ['write'] },
      { name: 'x', scopes: [] },
      { name: 'x', scopes: ['root'] },
      { name: 'x', scopes: ['write'], kind: 'robot' },
      { name: 'x', scopes: ['write'], secret: 'viz_mine_please' },
    ]
    for (const b of bad) {
      const res = await post(t.admin, '/keys', b)
      expect(res.status, JSON.stringify(b)).toBe(422)
      expect(res.body.fix.length).toBeGreaterThan(5)
    }
    await makeKey(t.admin, ['write'], { name: 'dup' })
    expect((await post(t.admin, '/keys', { name: 'dup', scopes: ['read'] })).status).toBe(409)

    // keys are for admins
    for (const scopes of [['write'], ['read'], ['dashboards:read', 'dashboards:write', 'dashboards:apply']]) {
      const k = await makeKey(t.admin, scopes)
      for (const [method, path] of [['GET', '/keys'], ['POST', '/keys'], ['GET', `/keys/${t.adminId}`], ['POST', `/keys/${t.adminId}/disable`], ['POST', `/keys/${t.adminId}/rotate`], ['DELETE', `/keys/${t.adminId}`]] as const) {
        const res = await call(k.key, method, path, method === 'GET' ? undefined : { name: 'n', scopes: ['admin'], confirmName: 'first admin key' })
        expect(res.status, `${scopes} ${method} ${path}`).toBe(403)
        expect(res.body.code).toBe('missing-scope')
      }
    }

    // the only admin key cannot be disabled or deleted; with a second one, it can
    expect((await post(t.admin, `/keys/${t.adminId}/disable`)).body.code).toBe('last-admin-key')
    expect((await call(t.admin, 'DELETE', `/keys/${t.adminId}`, { confirmName: 'first admin key' })).body.code).toBe('last-admin-key')
    const second = await makeKey(t.admin, ['admin'], { name: 'second admin' })
    expect((await post(second.key, `/keys/${t.adminId}/disable`)).status).toBe(200)
    expect((await get(t.admin, '/whoami')).status).toBe(401)
    expect((await post(second.key, `/keys/${second.id}/disable`)).body.code).toBe('last-admin-key')

    // an agent's key says so
    const agent = await makeKey(second.key, ['dashboards:read'], { name: 'investigator', kind: 'agent' })
    expect((await get(agent.key, '/whoami')).body).toMatchObject({ kind: 'agent', name: 'investigator', subject: `key:${agent.id}`, tenant: t.tenant })
  })

  it('the last-admin rule covers rotation, and counts only admin keys that last another hour (D84)', async () => {
    const t = await newTenant()
    // The only admin key: rotation with no overlap, or one under an hour, is refused and changes nothing.
    for (const overlapSeconds of [0, 60, 3599]) {
      const r = await post(t.admin, `/keys/${t.adminId}/rotate`, { overlapSeconds })
      expect(r.status, `${overlapSeconds} ${r.text}`).toBe(409)
      expect(r.body.code).toBe('last-admin-key')
      expect(r.body.field).toBe('overlapSeconds')
      expect(r.body.fix).toContain('3600')
    }
    expect((await post(t.admin, `/keys/${t.adminId}/rotate`)).body.code).toBe('last-admin-key') // the default overlap is 0
    expect((await get(t.admin, '/whoami')).status).toBe(200)
    expect((await kvGet(`revocation:${t.tenant}`))?.generation ?? 0).toBe(0)

    // An admin key that expires within the hour is not "another admin": disable, delete and a short rotation stay refused.
    const brief = await makeKey(t.admin, ['admin'], { name: 'brief admin', expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() })
    expect((await post(t.admin, `/keys/${t.adminId}/disable`)).body.code).toBe('last-admin-key')
    expect((await call(t.admin, 'DELETE', `/keys/${t.adminId}`, { confirmName: 'first admin key' })).body.code).toBe('last-admin-key')
    expect((await post(t.admin, `/keys/${t.adminId}/rotate`, { overlapSeconds: 0 })).body.code).toBe('last-admin-key')
    // ...and the lasting key may not leave the brief one alone either.
    expect((await call(brief.key, 'DELETE', `/keys/${t.adminId}`, { confirmName: 'first admin key' })).body.code).toBe('last-admin-key')
    // The brief key itself is not guarded by the lasting one's presence: it may go.
    expect((await post(t.admin, `/keys/${brief.id}/disable`)).status).toBe(200)

    // With an hour's overlap the last admin key rotates; the old secret still works.
    const r = await post(t.admin, `/keys/${t.adminId}/rotate`, { overlapSeconds: 3600 })
    expect(r.status, r.text).toBe(200)
    const owner: string = r.body.secret
    expect((await get(t.admin, '/whoami')).status).toBe(200)
    expect((await get(owner, '/whoami')).status).toBe(200)

    // A rotation keeps the key's expiry: the owner key still does not expire.
    expect(r.body.key.expiresAt).toBeNull()

    // An admin key with no expiry is "another admin": then everything is allowed.
    const standing = await makeKey(owner, ['admin'], { name: 'standing admin' })
    expect((await post(owner, `/keys/${t.adminId}/rotate`, { overlapSeconds: 0 })).status).toBe(200)
    expect((await get(owner, '/whoami')).status).toBe(401)
    expect((await get(standing.key, '/whoami')).status).toBe(200)

    // A disabled or expired admin key is no admin to lose: it may be deleted even when no other admin key lasts the hour.
    const t2 = await newTenant()
    const spare = await makeKey(t2.admin, ['admin'], { name: 'spare admin' })
    expect((await post(t2.admin, `/keys/${spare.id}/disable`)).status).toBe(200)
    await runInDurableObject(stubOf(t2.tenant), (_i, state) => void state.storage.sql.exec('UPDATE keys SET expires_at = ? WHERE tenant = ? AND id = ?', Date.now() + 20 * 60_000, t2.tenant, t2.adminId))
    expect((await call(t2.admin, 'DELETE', `/keys/${spare.id}`, { confirmName: 'spare admin' })).status).toBe(200)
  })

  it('the last admin key with no expiry is kept, whatever expiring admin keys exist (D84, review d83-keys-r2 N-1, E2b and E2c)', async () => {
    for (const [label, ms] of [['2 hours', 2 * 3_600_000], ['90 days', 90 * 86_400_000], ['1 year', 365 * 86_400_000]] as const) {
      const t = await newTenant()
      const expiring = await makeKey(t.admin, ['admin'], { name: `admin for ${label}`, expiresAt: new Date(Date.now() + ms).toISOString() })
      // Neither key may leave the owner key's place empty: disable, delete and a short rotation are refused, by either key.
      for (const by of [t.admin, expiring.key]) {
        const d = await post(by, `/keys/${t.adminId}/disable`)
        expect(d.status, `${label} ${d.text}`).toBe(409)
        expect(d.body.code).toBe('last-admin-key')
        expect(d.body.detail).toContain('with no expiry, and a tenant must keep one')
        expect(d.body.fix).toContain('no expiry')
        expect((await call(by, 'DELETE', `/keys/${t.adminId}`, { confirmName: 'first admin key' })).body.code).toBe('last-admin-key')
        for (const overlapSeconds of [0, 3599]) {
          const r = await post(by, `/keys/${t.adminId}/rotate`, { overlapSeconds })
          expect(r.body.code, `${label} ${overlapSeconds}`).toBe('last-admin-key')
          expect(r.body.field).toBe('overlapSeconds')
        }
      }
      expect((await get(t.admin, '/whoami')).status).toBe(200)
      // The expiring key itself may go: the standing one remains.
      expect((await post(t.admin, `/keys/${expiring.id}/disable`)).status).toBe(200)
      expect((await call(t.admin, 'DELETE', `/keys/${expiring.id}`, { confirmName: `admin for ${label}` })).status).toBe(200)
    }

    // E2b as the review ran it: had the delete gone through, the tenant would be locked out once the 2-hour key expired.
    // With a second standing admin key the owner key may go, and that key keeps the tenant.
    const t = await newTenant()
    const two = await makeKey(t.admin, ['admin'], { name: 'two hours', expiresAt: new Date(Date.now() + 2 * 3_600_000).toISOString() })
    expect((await call(two.key, 'DELETE', `/keys/${t.adminId}`, { confirmName: 'first admin key' })).body.code).toBe('last-admin-key')
    const standing = await makeKey(two.key, ['admin'], { name: 'standing' })
    expect((await call(two.key, 'DELETE', `/keys/${t.adminId}`, { confirmName: 'first admin key' })).status).toBe(200)
    await runInDurableObject(stubOf(t.tenant), (_i, state) => void state.storage.sql.exec('UPDATE keys SET expires_at = ? WHERE tenant = ? AND id = ?', Date.now() - 1000, t.tenant, two.id))
    clearAuthCache()
    expect((await get(standing.key, '/whoami')).status).toBe(200)
    // ...and the standing key is now the one kept.
    expect((await post(standing.key, `/keys/${standing.id}/disable`)).body.code).toBe('last-admin-key')

    // A disabled standing admin key is no standing admin: it does not let the other one go.
    // (A two-hour admin key is there too, so the hour rule would allow each of these: only the standing rule refuses.)
    const t3 = await newTenant()
    const off = await makeKey(t3.admin, ['admin'], { name: 'off admin' })
    expect((await post(t3.admin, `/keys/${off.id}/disable`)).status).toBe(200)
    await makeKey(t3.admin, ['admin'], { name: 'two-hour admin', expiresAt: new Date(Date.now() + 2 * 3_600_000).toISOString() })
    const del3 = await call(t3.admin, 'DELETE', `/keys/${t3.adminId}`, { confirmName: 'first admin key' })
    expect(del3.body.code).toBe('last-admin-key')
    expect(del3.body.detail).toContain('with no expiry')
    // A standing key without the admin scope does not count either.
    await makeKey(t3.admin, ['read', 'dashboards:write'], { name: 'standing reader' })
    const rot3 = await post(t3.admin, `/keys/${t3.adminId}/rotate`, { overlapSeconds: 0 })
    expect(rot3.body.code).toBe('last-admin-key')
    expect(rot3.body.detail).toContain('with no expiry')

    // A tenant with no standing admin key (from before this rule) keeps the hour rule: an admin key that lasts the hour counts.
    const t4 = await newTenant()
    await runInDurableObject(stubOf(t4.tenant), (_i, state) => void state.storage.sql.exec('UPDATE keys SET expires_at = ? WHERE tenant = ? AND id = ?', Date.now() + 2 * 86_400_000, t4.tenant, t4.adminId))
    await makeKey(t4.admin, ['admin'], { name: 'half an hour', expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() })
    // A key that lasts but has no admin scope does not count either.
    await makeKey(t4.admin, ['read', 'dashboards:apply'], { name: 'lasting reader' })
    const short = await post(t4.admin, `/keys/${t4.adminId}/disable`)
    expect(short.body.code).toBe('last-admin-key')
    expect(short.body.detail).toContain('within the hour')
    const day = await makeKey(t4.admin, ['admin'], { name: 'a day', expiresAt: new Date(Date.now() + 86_400_000).toISOString() })
    expect((await post(day.key, `/keys/${t4.adminId}/disable`)).status).toBe(200)
    const last = await post(day.key, `/keys/${day.id}/disable`)
    expect(last.body.code).toBe('last-admin-key')
    expect(last.body.detail).toContain('within the hour')
  })

  it('an expiry beyond 3650 days is refused; a key from before the cap publishes, its record ending at KV\'s limit (D88, review d83-keys-r3 N3-1)', async () => {
    const t = await newTenant()
    for (const at of ['2099-01-01T00:00:00Z', new Date(Date.now() + 3651 * 86_400_000).toISOString()]) {
      const r = await post(t.admin, '/keys', { name: `far ${at}`, scopes: ['read'], expiresAt: at })
      expect(r.status, `${at} ${r.text}`).toBe(422)
      expect(r.body.field).toBe('expiresAt')
      expect(r.body.detail).toContain('3650 days')
    }
    const near = await post(t.admin, '/keys', { name: 'ten years', scopes: ['read'], expiresAt: new Date(Date.now() + 3649 * 86_400_000).toISOString() })
    expect(near.status, near.text).toBe(201)
    expect(near.body.kv).toBe('published')

    // A key made before the cap, expiring in 2099: disabling it publishes (no longer blocks the outbox).
    const old = await makeKey(t.admin, ['read'], { name: 'from before the cap', expiresAt: new Date(Date.now() + 86_400_000).toISOString() })
    await runInDurableObject(stubOf(t.tenant), (_i, state) => {
      state.storage.sql.exec('UPDATE keys SET expires_at = ? WHERE tenant = ? AND id = ?', Date.parse('2099-01-01T00:00:00Z'), t.tenant, old.id)
    })
    const d = await post(t.admin, `/keys/${old.id}/disable`)
    expect(d.status, d.text).toBe(200)
    expect(d.body.kv).toBe('published')
    expect((await kvGet(`key:${old.keyId}`)).disabled).toBe(true)
    const e = await post(t.admin, `/keys/${old.id}/enable`)
    expect(e.body.kv).toBe('published')
    expect(await edgeAccepts(old.key, 'read')).toBe(t.tenant)
    expect(await runInDurableObject(stubOf(t.tenant), (_i, state) => state.storage.sql.exec('SELECT COUNT(*) AS n FROM outbox').one().n)).toBe(0)
  })

  it('W2: a write KV refuses outright is set aside and recorded, and the writes behind it, revocations among them, still publish (D88, review d83-keys-r3 N3-1)', async () => {
    const t = await newTenant()
    const far = await makeKey(t.admin, ['read'], { name: 'far' })
    const leaked = await makeKey(t.admin, ['write'], { name: 'leaked' })
    expect(await edgeAccepts(far.key, 'read')).toBe(t.tenant)
    expect(await edgeAccepts(leaked.key)).toBe(t.tenant)
    // The poison, as a pre-cap key with a 2099 expiry left it: its disabled record, at the head of the outbox.
    const farRecord = JSON.stringify({ tenant: t.tenant, secretSha256: await sha256(far.secret), scopes: ['read'], disabled: true })
    await runInDurableObject(stubOf(t.tenant), (_i, state) => {
      const sql = state.storage.sql
      sql.exec('INSERT INTO outbox (tenant, kv_key, value, expiration, created_at) VALUES (?, ?, ?, ?, ?)', t.tenant, `key:${far.keyId}`, farRecord, Date.parse('2099-01-01T00:00:00Z') / 1000, Date.now())
      sql.exec('INSERT INTO outbox (tenant, kv_key, value, expiration, created_at) VALUES (?, ?, ?, ?, ?)', t.tenant, `retention:${t.tenant}`, '{"poison":true}', 2 ** 32, Date.now())
    })
    const del = await call(t.admin, 'DELETE', `/keys/${leaked.id}`, { confirmName: 'leaked' })
    expect(del.status, del.text).toBe(200)
    expect(del.body.kv).toBe('published') // its own writes went through; the refused ones were not its own
    expect(await kvGet(`key:${leaked.keyId}`)).toBeNull()
    expect(await edgeAccepts(leaked.key)).toBe(401)
    // Fail closed: the far key's record is removed, not left as it was (enabled).
    expect(await kvGet(`key:${far.keyId}`)).toBeNull()
    expect(await edgeAccepts(far.key, 'read')).toBe(401)
    expect(await kvGet(`retention:${t.tenant}`)).toBeNull()
    expect(await runInDurableObject(stubOf(t.tenant), (_i, state) => state.storage.sql.exec('SELECT COUNT(*) AS n FROM outbox').one().n)).toBe(0)
    const refused = await auditOf(t.admin, '&action=kv.refused')
    expect(refused.map((a) => [a.by.kind, a.target.type, a.after.kvKey, a.after.outcome]).sort()).toEqual([
      ['system', 'outbox', `key:${far.keyId}`, 'record removed instead'],
      ['system', 'outbox', `retention:${t.tenant}`, 'set aside'],
    ])
    expect(refused[0].after.error).toMatch(/^expiration \d+, past KV's 2147483647$/)
    // Later writes publish as usual.
    const after = await makeKey(t.admin, ['write'], { name: 'made afterwards' })
    expect(await edgeAccepts(after.key)).toBe(t.tenant)
  })

  it('a write that breaks a KV limit, queued by the call itself, answers kv "refused"; whatever KV throws is retried, a TypeError included (D88, review d83-keys-r4 N4-1)', async () => {
    const t = await newTenant()
    const k = await makeKey(t.admin, ['write'], { name: 'victim' })
    type Fake = { put?: () => Error; del?: () => Error; afterMs?: number }
    const swap = (fail: Fake | null) =>
      runInDurableObject(stubOf(t.tenant), (instance) => {
        const o = instance as unknown as { kv: KVNamespace }
        if (!fail) {
          o.kv = env.CONFIG
          return
        }
        // As a binding fails: after I/O (a timer), not at once (review d83-keys-r4, the hanging mutant).
        const later = (e: Error) => new Promise<never>((_r, reject) => setTimeout(() => reject(e), fail.afterMs ?? 1))
        o.kv = {
          put: (...a: Parameters<KVNamespace['put']>) => (fail.put && a[0].startsWith('key:') ? later(fail.put()) : env.CONFIG.put(...a)),
          delete: (key: string) => (fail.del ? later(fail.del()) : env.CONFIG.delete(key)),
        } as unknown as KVNamespace
      })
    const outbox = () => runInDurableObject(stubOf(t.tenant), (_i, state) => state.storage.sql.exec('SELECT COUNT(*) AS n FROM outbox').one().n)
    const refusals = async () => (await auditOf(t.admin, '&action=kv.refused')).length

    // Any throw, the binding's TypeError for a lost connection included (the review's M1), is retried: "pending", nothing set aside.
    for (const err of [new TypeError('Network connection lost.'), new RangeError('anything'), new Error('KV PUT failed: 400 Bad Request'), new Error('KV PUT failed: 503 Service Unavailable'), new Error('KV PUT failed: 429 Too Many Requests')]) {
      await swap({ put: () => err })
      const r = await post(t.admin, `/keys/${k.id}/rotate`, { overlapSeconds: 3600 })
      expect(r.status, r.text).toBe(200)
      expect(r.body.kv, err.message).toBe('pending')
      expect(await outbox(), err.message).toBeGreaterThan(0)
      await swap(null)
      await runDurableObjectAlarm(stubOf(t.tenant))
      expect(await outbox(), err.message).toBe(0)
      expect(await edgeAccepts(r.body.secret), err.message).toBe(t.tenant)
      expect(await refusals()).toBe(0)
    }

    // A write that breaks a limit, queued by this call: forced here by making publish ask for an expiration past 2^31 - 1 s.
    await runInDurableObject(stubOf(t.tenant), (instance) => {
      const o = instance as unknown as { publish: (k: string, v: unknown, now: number, exp?: number | null) => void }
      const orig = o.publish.bind(instance)
      o.publish = (kk, v, now, exp = null) => orig(kk, v, now, kk.startsWith('key:') && v !== null ? 2 ** 32 : exp)
    })
    const made = await post(t.admin, '/keys', { name: 'over the limit', scopes: ['read'] })
    expect(made.status, made.text).toBe(201)
    expect(made.body.kv).toBe('refused')
    expect(await edgeAccepts(made.body.secret, 'read')).toBe(401)
    expect(await outbox()).toBe(0)
    const a = await auditOf(t.admin, '&action=kv.refused')
    expect(a.length).toBe(1)
    expect(a[0].after.error).toMatch(/^expiration 4294967296, past KV's 2147483647$/)
    expect(a[0].after.outcome).toBe('record removed instead')
  })

  it('a KV that keeps failing ends the drain at once: the call answers within the test timeout, and the delete lands later (review d83-keys-r4, the hanging mutant)', { timeout: 5000 }, async () => {
    const t = await newTenant()
    const k = await makeKey(t.admin, ['write'], { name: 'to delete' })
    await runInDurableObject(stubOf(t.tenant), (instance) => {
      const later = () => new Promise<never>((_r, reject) => setTimeout(() => reject(new TypeError('Network connection lost.')), 1))
      ;(instance as unknown as { kv: KVNamespace }).kv = { put: later, delete: later } as unknown as KVNamespace
    })
    const gone = await call(t.admin, 'DELETE', `/keys/${k.id}`, { confirmName: 'to delete' })
    expect(gone.status, gone.text).toBe(200)
    expect(gone.body.kv).toBe('pending')
    expect(await kvGet(`key:${k.keyId}`)).not.toBeNull()
    await runInDurableObject(stubOf(t.tenant), (instance) => {
      ;(instance as unknown as { kv: KVNamespace }).kv = env.CONFIG
    })
    await runDurableObjectAlarm(stubOf(t.tenant))
    expect(await kvGet(`key:${k.keyId}`)).toBeNull()
    expect(await edgeAccepts(k.key)).toBe(401)
    expect((await auditOf(t.admin, '&action=kv.refused')).length).toBe(0)
  })

  it('a revocation generation KV cannot take is set aside and audited, so the key deletion behind it lands; the next bump publishes a newer one; each row at most once a drain (D88, review d83-keys-r5 N5-1)', async () => {
    const t = await newTenant()
    const k = await makeKey(t.admin, ['write'], { name: 'behind the revocation' })
    const other = await makeKey(t.admin, ['read'], { name: 'disabled later' })
    expect(await edgeAccepts(k.key)).toBe(t.tenant)
    await runInDurableObject(stubOf(t.tenant), (_i, state) => {
      const sql = state.storage.sql
      sql.exec('INSERT INTO outbox (tenant, kv_key, value, expiration, created_at) VALUES (?, ?, ?, ?, ?)', t.tenant, `key:${'x'.repeat(600)}`, '{}', null, Date.now())
      sql.exec('INSERT INTO outbox (tenant, kv_key, value, expiration, created_at) VALUES (?, ?, ?, ?, ?)', t.tenant, `revocation:${t.tenant}`, '{"generation":99,"revokedBefore":0}', 2 ** 32, Date.now())
      sql.exec('INSERT INTO outbox (tenant, kv_key, value, expiration, created_at) VALUES (?, ?, ?, ?, ?)', t.tenant, `key:${k.keyId}`, null, null, Date.now())
      return state.storage.setAlarm(Date.now())
    })
    expect(await runDurableObjectAlarm(stubOf(t.tenant))).toBe(true)
    const rows = await runInDurableObject(stubOf(t.tenant), (_i, state) => state.storage.sql.exec('SELECT kv_key FROM outbox').toArray().length)
    expect(rows).toBe(0) // nothing left: the broken rows went, the deletion behind them landed
    expect(await kvGet(`key:${k.keyId}`)).toBeNull()
    expect(await edgeAccepts(k.key)).toBe(401)
    const a = await auditOf(t.admin, '&action=kv.refused')
    expect(a.map((x) => [x.after.kvKey.slice(0, 11), x.after.outcome, x.after.error.replace(/\d+/g, 'N')]).sort()).toEqual([
      ['key:xxxxxxx', 'set aside', "key of N bytes, over KV's N"],
      [`revocation:`, 'set aside', "expiration N, past KV's N"],
    ])
    // The next bump publishes a newer generation, which KV takes.
    const before = await kvGet(`revocation:${t.tenant}`)
    const off = await post(t.admin, `/keys/${other.id}/disable`, {})
    expect(off.status, off.text).toBe(200)
    expect(off.body.kv).toBe('published')
    const after = await kvGet(`revocation:${t.tenant}`)
    expect(after?.generation).toBeGreaterThan(before?.generation ?? -1)
    expect((await auditOf(t.admin, '&action=kv.refused')).length).toBe(2)
  })

  it('kvLimitBroken at its boundaries: 512 and 513 bytes of key, 25 MiB and one byte over, an expiration of 2^31 - 1 and 2^31, a delete (review d83-keys-r5, N5-4)', () => {
    const MiB25 = 25 * 1024 * 1024
    const row = (kv_key: string, value: string | null, expiration: number | null = null) => ({ kv_key, value, expiration })
    expect(kvLimitBroken(row('k'.repeat(512), '{}'))).toBeNull()
    expect(kvLimitBroken(row('k'.repeat(513), '{}'))).toBe("key of 513 bytes, over KV's 512")
    expect(kvLimitBroken(row('k', 'v'.repeat(MiB25)))).toBeNull()
    expect(kvLimitBroken(row('k', 'v'.repeat(MiB25 + 1)))).toBe(`value of ${MiB25 + 1} bytes, over KV's ${MiB25}`)
    expect(kvLimitBroken(row('k', '{}', 2 ** 31 - 1))).toBeNull()
    expect(kvLimitBroken(row('k', '{}', 2 ** 31))).toBe("expiration 2147483648, past KV's 2147483647")
    // A delete carries no value or expiration; only its key can break a limit.
    expect(kvLimitBroken(row('k', null, 2 ** 32))).toBeNull()
    expect(kvLimitBroken(row('k'.repeat(513), null))).toBe("key of 513 bytes, over KV's 512")
  })

  it('create refuses an expiry past the 2038 bound when "now" is 2030, where 3650 days would allow it (review d83-keys-r5, N5-2)', () => {
    const now = Date.parse('2030-01-01T00:00:00Z')
    const last = (2 ** 31 - 1 - 7 * 86_400) * 1000 // 2038-01-12T03:14:07Z
    expect(expiryOf('2038-01-12T03:14:07Z', now)).toBe(last)
    expect(expiryOf(null, now)).toBeNull()
    for (const late of ['2038-01-12T03:14:08Z', '2039-12-30T00:00:00Z']) {
      let refused: unknown = null
      try {
        expiryOf(late, now)
      } catch (e) {
        refused = e
      }
      expect(refused, late).toMatchObject({ status: 422 })
      expect(JSON.stringify(refused), late).toMatch(/expiresAt/)
    }
  })

  it('the expiry cap is 3650 days, and never past 2^31 s less the longest overlap (review d83-keys-r4, N4-2)', () => {
    const DAY = 86_400_000
    const now = Date.parse('2026-12-05T00:00:00Z')
    expect(maxExpiryMs(now)).toBe(now + 3650 * DAY)
    for (const at of ['2028-01-22T03:14:08Z', '2030-01-01T00:00:00Z', '2037-12-31T00:00:00Z']) expect(maxExpiryMs(Date.parse(at)), at).toBe((2 ** 31 - 1 - 7 * 86_400) * 1000)
    expect(maxExpiryMs(Date.parse('2028-01-01T00:00:00Z'))).toBe(Date.parse('2028-01-01T00:00:00Z') + 3650 * DAY)
  })

  it('rotating an expired key is refused; a disabled key rotates (its secret works once enabled)', async () => {
    const t = await newTenant()
    const k = await makeKey(t.admin, ['read'], { name: 'old reader', expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() })
    await runInDurableObject(stubOf(t.tenant), (_i, state) => void state.storage.sql.exec('UPDATE keys SET expires_at = ? WHERE tenant = ? AND id = ?', Date.now() - 1000, t.tenant, k.id))
    const r = await post(t.admin, `/keys/${k.id}/rotate`, { overlapSeconds: 0 })
    expect(r.status, r.text).toBe(409)
    expect(r.body.code).toBe('key-expired')
    expect(r.text).not.toMatch(/viz_[A-Za-z0-9]+_[A-Za-z0-9]{20,}/)
    expect((await auditOf(t.admin)).map((a) => a.action)).not.toContain('key.rotate')

    const d = await makeKey(t.admin, ['read'], { name: 'paused reader' })
    expect((await post(t.admin, `/keys/${d.id}/disable`)).status).toBe(200)
    const rd = await post(t.admin, `/keys/${d.id}/rotate`, { overlapSeconds: 0 })
    expect(rd.status, rd.text).toBe(200)
    expect(rd.body.key.disabled).toBe(true)
    expect((await get(rd.body.secret, '/whoami')).status).toBe(401)
    expect((await post(t.admin, `/keys/${d.id}/enable`)).status).toBe(200)
    clearAuthCache() // the disabled record read above is cached for a while, as edge's is (README, "How long a revoked key keeps working")
    expect((await get(rd.body.secret, '/whoami')).status).toBe(200)
  })

  it('dry runs of create, rotate, disable and delete report the outcome and change nothing', async () => {
    const t = await newTenant()
    const k = await makeKey(t.admin, ['write'], { name: 'steady' })
    const snapshot = async () => ({ keys: (await get(t.admin, '/keys')).body, audit: (await auditOf(t.admin)).length, kv: (await env.CONFIG.list({ prefix: 'key:' })).keys.length, rev: await kvGet(`revocation:${t.tenant}`), record: await kvGet(`key:${k.keyId}`) })
    const before = await snapshot()

    const c = await post(t.admin, '/keys', { name: 'would be', scopes: ['read'], dryRun: true })
    expect(c.status).toBe(201)
    expect(c.body).toMatchObject({ dryRun: true, secret: null, key: { name: 'would be', scopes: ['read'] } })
    const r = await post(t.admin, `/keys/${k.id}/rotate`, { dryRun: true })
    expect(r.body).toMatchObject({ dryRun: true, secret: null })
    const d = await post(t.admin, `/keys/${k.id}/disable`, { dryRun: true })
    expect(d.body).toMatchObject({ dryRun: true, key: { disabled: true } })
    const x = await call(t.admin, 'DELETE', `/keys/${k.id}?dryRun=true`, { confirmName: 'steady' })
    expect(x.body).toMatchObject({ dryRun: true, deleted: k.id })

    expect(await snapshot()).toEqual(before)
    expect(await edgeAccepts(k.key)).toBe(t.tenant)
  })
})
