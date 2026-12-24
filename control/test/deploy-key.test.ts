/**
 * The key a deploy makes to check what it deployed (contracts/deploy-key.mjs, design/DECISIONS.md D120): its record is
 * written to KV by the deploy, with the deploy's own Cloudflare credentials, and control takes it on:
 *
 *   - at its first use, for the tenant `smoke` only, with the contract's four scopes whatever the record says, until the
 *     record's end and never for more than an hour, listed and audited like any key, and never put into KV by control;
 *   - not when it was disabled here, has ended, or carries no mark or one this code does not know;
 *   - without making the tenant somebody's: an operator can still provision it.
 */
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEPLOY_KEY_MAX_MS, DEPLOY_KEY_SCOPES, DEPLOY_KEY_TTL_S, DEPLOY_TENANT, deployKeyOf, deployKeyRecord } from '../../contracts/deploy-key.mjs'
import { SERVICE_KEYS } from '../../contracts/control'
import { authenticate } from '../../edge/src/auth'
import { identify } from '../src/identity'
import { type Tenant } from '../src/tenant'
import { randomId } from '../src/util'
import { ROUTES } from '../src/routes'
import { auditOf, call, clearAuthCache, env, get, kvGet, makeKey, newTenant, post, stubOf } from './helpers'

const sha256 = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('')
const smoke = () => stubOf(DEPLOY_TENANT)
const NAME = (keyId: string) => `service:viz-deploy/${keyId}`

interface Made {
  key: string
  keyId: string
  secret: string
  secretSha256: string
}
/** What deploy/lib/smoke-key.mjs does: draw a key, write its record. `edit` changes the record first. */
async function deployMakes({ endsAt = Date.now() + DEPLOY_KEY_TTL_S * 1000, edit = (r: any) => r }: { endsAt?: number; edit?: (r: any) => any } = {}): Promise<Made> {
  const [keyId, secret] = [randomId(16), randomId(40)]
  const secretSha256 = await sha256(secret)
  await env.CONFIG.put(`key:${keyId}`, JSON.stringify(edit(deployKeyRecord(secretSha256, endsAt))))
  return { key: `viz_${keyId}_${secret}`, keyId, secret, secretSha256 }
}
const whoami = (key: string) => (clearAuthCache(), get(key, '/whoami'))
/** The object's own rows, or null when nothing was ever written to it. */
const rowsOf = (stub = smoke()) =>
  runInDurableObject(stub, (_t: Tenant, state) => {
    const sql = state.storage.sql
    if (sql.exec("SELECT name FROM sqlite_master WHERE name = 'keys'").toArray().length === 0) return null
    return {
      names: sql.exec('SELECT name FROM keys ORDER BY name').toArray().map((r) => r.name as string),
      secrets: sql.exec('SELECT key_id FROM key_secrets ORDER BY key_id').toArray().map((r) => r.key_id as string),
      outbox: sql.exec('SELECT kv_key FROM outbox').toArray().length,
      revocation: sql.exec("SELECT v FROM tenant_meta WHERE k = 'revocation'").toArray().length,
      services: sql.exec("SELECT target_id FROM audit WHERE action = 'key.service'").toArray().length,
    }
  })

beforeEach(async () => {
  // One tenant, so one object for the whole file: each test starts from one nobody has written to.
  await runInDurableObject(smoke(), (_t: Tenant, state) => state.storage.deleteAll())
  await evictDurableObject(smoke())
  clearAuthCache()
})
afterEach(() => void vi.useRealTimers())

describe('a key a deploy made (contracts/deploy-key.mjs)', () => {
  it('is taken on at its first use: whoami names it, one row and one audit entry, no word of it to KV, and an eviction changes nothing', async () => {
    const k = await deployMakes()
    expect(await rowsOf()).toBeNull()
    const me = await whoami(k.key)
    expect(me.status, me.text).toBe(200)
    expect(me.body).toMatchObject({ tenant: 'smoke', kind: 'key', name: NAME(k.keyId), scopes: ['write', 'read', 'monitors:read', 'monitors:write'] })
    expect((await whoami(k.key)).status).toBe(200)
    expect(await rowsOf()).toEqual({ names: [NAME(k.keyId)], secrets: [k.keyId], outbox: 0, revocation: 0, services: 1 })
    // The record in KV is the deploy's own still: control neither rewrote it nor will.
    expect(await kvGet(`key:${k.keyId}`)).toMatchObject({ deploy: { v: 1 } })
    await evictDurableObject(smoke())
    expect((await whoami(k.key)).status).toBe(200)
    // Without the record the key proves nothing any more, whatever the object holds.
    await env.CONFIG.delete(`key:${k.keyId}`)
    expect((await whoami(k.key)).status).toBe(401)
  })

  it('opens whoami in this API and nothing else, whatever scopes its record claims', async () => {
    const k = await deployMakes({ edit: (r) => ({ ...r, scopes: ['admin', 'dashboards:apply', ...r.scopes] }) })
    expect((await whoami(k.key)).body.scopes).toEqual([...DEPLOY_KEY_SCOPES])
    const answers = []
    for (const r of ROUTES) if (r.op !== 'whoami') answers.push([r.op, (await call(k.key, r.method, r.path.replace(/\{[a-z]+\}/g, 'x1'), r.method === 'GET' ? undefined : {})).status])
    expect(answers.filter(([, status]) => status !== 403)).toEqual([])
    expect(answers.length).toBeGreaterThan(25)
  })

  it('leaves the tenant to whoever provisions it: the first admin key is made, sees the deploy\'s key with its end and who made it, and is made once', async () => {
    const endsAt = Date.now() + 600_000
    const k = await deployMakes({ endsAt })
    await whoami(k.key)
    const { key: admin } = await smoke().provision(DEPLOY_TENANT)
    const items = (await get(admin, '/keys')).body.items as any[]
    expect(items.map((x) => x.name).sort()).toEqual(['first admin key', NAME(k.keyId)])
    expect(items.find((x) => x.name === NAME(k.keyId))).toMatchObject({ prefix: `viz_${k.keyId}`, expiresAt: new Date(endsAt).toISOString(), expired: false, disabled: false, createdBy: { subject: 'system:viz-deploy', kind: 'system', name: 'viz-deploy' } })
    const audit = await auditOf(admin, '&action=key.service')
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ by: { subject: 'system:viz-deploy', kind: 'system' }, before: null, after: { name: NAME(k.keyId), scopes: [...DEPLOY_KEY_SCOPES] } })
    expect(JSON.stringify([items, audit])).not.toContain(k.secretSha256)
    expect(await smoke().provision(DEPLOY_TENANT).then(() => 'made another', String)).toMatch(/already provisioned/)
    // And a key is taken on just the same in a tenant that somebody has.
    expect((await whoami((await deployMakes()).key)).status).toBe(200)
  })

  it('is what lets the ruler work for the tenant: control issues it a service key once the deploy\'s key is known', async () => {
    expect(await smoke().serviceKey(DEPLOY_TENANT, 'viz-ruler', '0')).toEqual({ v: 1, status: 'not_provisioned' })
    await whoami((await deployMakes()).key)
    expect(await smoke().serviceKey(DEPLOY_TENANT, 'viz-ruler', '0')).toMatchObject({ status: 'ok', scopes: [...SERVICE_KEYS['viz-ruler'].scopes] })
    // A ruler's key is no owner either.
    await expect(smoke().provision(DEPLOY_TENANT)).resolves.toMatchObject({ key: expect.stringMatching(/^viz_/) })
  })

  it('belongs to the one tenant: a marked record for any other is refused, and its object is not written to', async () => {
    const other = await newTenant('bystander')
    for (const tenant of [other.tenant, 'nobody-has-provisioned-this']) {
      const k = await deployMakes({ edit: (r) => ({ ...r, tenant }) })
      expect((await whoami(k.key)).status, tenant).toBe(401)
      const terms = { secretSha256: k.secretSha256, endsAt: Date.now() + 60_000 }
      expect(await stubOf(tenant).adoptDeployKey(tenant, k.keyId, terms)).toBeNull()
      // Nor is another tenant's object taken over in the deploy's name.
      if (tenant === other.tenant) expect(await stubOf(tenant).adoptDeployKey(DEPLOY_TENANT, k.keyId, terms)).toBeNull()
    }
    expect(await rowsOf(stubOf('nobody-has-provisioned-this'))).toBeNull()
    expect((await rowsOf(stubOf(other.tenant)))!.names).toEqual(['first admin key'])
    expect((await whoami(other.admin)).body.tenant).toBe(other.tenant)
  })

  it('costs no other tenant a look: a key KV knows and its object does not is asked about in KV once, twice only in the deploy\'s tenant', async () => {
    const readsFor = async (edit: (r: any) => any) => {
      const k = await deployMakes({ edit })
      clearAuthCache()
      const reads: string[] = []
      const CONFIG = { get: (key: string) => (reads.push(key), env.CONFIG.get(key)) } as unknown as KVNamespace
      await identify(new Request('https://x/', { headers: { Authorization: `Bearer ${k.key}` } }), { CONFIG, TENANT: env.TENANT }).catch(() => null)
      return reads.map((r) => r.replace(k.keyId, 'it'))
    }
    expect(await readsFor((r) => ({ ...r, tenant: 'nobody-has-provisioned-this' }))).toEqual(['key:it'])
    expect(await readsFor((r) => r)).toEqual(['key:it', 'key:it'])
  })

  it('needs the mark, of a version this code knows, with an end that is ahead and at most an hour away', async () => {
    const now = Date.now()
    const refused: Record<string, (r: any) => any> = {
      'no mark: an ordinary record control has never heard of': ({ deploy: _d, ...r }) => r,
      'a mark that is not an object': (r) => ({ ...r, deploy: true }),
      'null for a mark': (r) => ({ ...r, deploy: null }),
      'a mark of a later version': (r) => ({ ...r, deploy: { ...r.deploy, v: 2 } }),
      'no end': (r) => ({ ...r, deploy: { v: 1 } }),
      'an end that is text': (r) => ({ ...r, deploy: { v: 1, endsAt: String(now + 60_000) } }),
      'an end that has passed': (r) => ({ ...r, deploy: { v: 1, endsAt: now - 1 } }),
      'an end more than an hour away': (r) => ({ ...r, deploy: { v: 1, endsAt: now + DEPLOY_KEY_MAX_MS + 60_000 } }),
      'a disabled record': (r) => ({ ...r, disabled: true }),
    }
    for (const [why, edit] of Object.entries(refused)) expect((await whoami((await deployMakes({ edit })).key)).status, why).toBe(401)
    // The object holds to the same terms by itself, whoever calls it.
    const [keyId, secretSha256] = [randomId(16), await sha256('x')]
    for (const [id, terms] of [
      [keyId, { secretSha256, endsAt: now - 1 }],
      [keyId, { secretSha256, endsAt: now + DEPLOY_KEY_MAX_MS + 60_000 }],
      [keyId, { secretSha256: 'not a hash', endsAt: now + 60_000 }],
      [keyId, null],
      ['not/an id', { secretSha256, endsAt: now + 60_000 }],
    ] as const) expect(await smoke().adoptDeployKey(DEPLOY_TENANT, id, terms as never)).toBeNull()
    expect(await rowsOf(), 'none of these wrote anything').toBeNull()
    expect(await smoke().adoptDeployKey(DEPLOY_TENANT, keyId, { secretSha256, endsAt: now + 60_000 })).toMatchObject({ name: NAME(keyId) })
  })

  it('stays disabled when somebody disabled it here, though its record still says it is good', async () => {
    const k = await deployMakes()
    await whoami(k.key)
    const { key: admin } = await smoke().provision(DEPLOY_TENANT)
    const { id } = (await get(admin, '/keys')).body.items.find((x: any) => x.name === NAME(k.keyId))
    expect((await post(admin, `/keys/${id}/disable`)).status).toBe(200)
    await env.CONFIG.put(`key:${k.keyId}`, JSON.stringify(deployKeyRecord(k.secretSha256, Date.now() + 600_000)))
    expect((await whoami(k.key)).status).toBe(401)
    expect((await rowsOf())!.names.filter((n) => n.startsWith('service:'))).toEqual([NAME(k.keyId)])
  })

  it('ends when its record says, and the next deploy\'s key takes its place without a word to KV', async () => {
    const t0 = Date.now()
    const first = await deployMakes({ endsAt: t0 + 600_000 })
    expect((await whoami(first.key)).status).toBe(200)
    vi.useFakeTimers({ toFake: ['Date'], now: t0 + 599_000 })
    expect((await whoami(first.key)).status).toBe(200)
    vi.setSystemTime(t0 + 600_001)
    expect((await whoami(first.key)).status).toBe(401)
    // A record rewritten with a later end does not bring back a key the object has seen end.
    await env.CONFIG.put(`key:${first.keyId}`, JSON.stringify(deployKeyRecord(first.secretSha256, t0 + 1_200_000)))
    expect((await whoami(first.key)).status).toBe(401)
    const second = await deployMakes({ endsAt: t0 + 1_200_000 })
    expect((await whoami(second.key)).status).toBe(200)
    expect(await rowsOf()).toEqual({ names: [NAME(second.keyId)], secrets: [second.keyId], outbox: 0, revocation: 0, services: 2 })
  })

  it('forgets only the deploys\' ended keys: a person\'s key that has ended stays in the list, as ever', async () => {
    const t0 = Date.now()
    const { key: admin } = await smoke().provision(DEPLOY_TENANT)
    await makeKey(admin, ['read'], { name: 'a person\'s', expiresAt: new Date(t0 + 400_000).toISOString() })
    await whoami((await deployMakes({ endsAt: t0 + 400_000 })).key)
    vi.useFakeTimers({ toFake: ['Date'], now: t0 + 400_001 })
    const next = await deployMakes()
    expect((await whoami(next.key)).status).toBe(200)
    expect((await rowsOf())!.names).toEqual(['a person\'s', 'first admin key', NAME(next.keyId)])
  })

  it('two deploys at once each have their key, and requests that arrive together with a new key are all served and take it on once', async () => {
    const [a, b] = [await deployMakes(), await deployMakes()]
    const together = await Promise.all([a, b, a, b, a].map((k) => get(k.key, '/whoami')))
    expect(together.map((r) => [r.status, r.body.name])).toEqual([a, b, a, b, a].map((k) => [200, NAME(k.keyId)]))
    expect(await rowsOf()).toEqual({ names: [NAME(a.keyId), NAME(b.keyId)].sort(), secrets: [a.keyId, b.keyId].sort(), outbox: 0, revocation: 0, services: 2 })
  })

  it('is refused when the tenant may have no more keys, and nothing is stored', async () => {
    await smoke().provision(DEPLOY_TENANT)
    await runInDurableObject(smoke(), (t: Tenant) => void (t.caps = { ...t.caps, maxKeys: 1 }))
    expect((await whoami((await deployMakes()).key)).status).toBe(401)
    expect((await rowsOf())!.names).toEqual(['first admin key'])
  })

  it('is an ordinary key where data goes in and out: edge\'s verifier takes the record for its scopes and tenant', async () => {
    const k = await deployMakes()
    const req = () => new Request('https://x/', { headers: { Authorization: `Bearer ${k.key}` } })
    expect(await authenticate(req(), env.CONFIG, 'write')).toEqual({ tenant: 'smoke', keyId: k.keyId, scopes: [...DEPLOY_KEY_SCOPES] })
    expect((await authenticate(req(), env.CONFIG, 'read')).tenant).toBe('smoke')
  })

  it('the record\'s reader takes text and objects, and nothing it cannot read', () => {
    const now = 1_800_000_000_000
    const record = deployKeyRecord('a'.repeat(64), now + 1)
    expect(deployKeyOf(record, now)).toEqual({ secretSha256: 'a'.repeat(64), endsAt: now + 1 })
    expect(deployKeyOf(JSON.stringify(record), now)).toEqual({ secretSha256: 'a'.repeat(64), endsAt: now + 1 })
    expect(deployKeyOf(record, now + 1)).toBeNull()
    expect(deployKeyOf(deployKeyRecord('a'.repeat(64), now + DEPLOY_KEY_MAX_MS), now)).not.toBeNull()
    expect(deployKeyOf(deployKeyRecord('a'.repeat(64), now + DEPLOY_KEY_MAX_MS + 1), now)).toBeNull()
    for (const v of [null, undefined, '', '{', '[]', 7, 'null', { ...record, secretSha256: 'A'.repeat(64) }, { ...record, tenant: 'other' }, { ...record, disabled: true }, { ...record, deploy: { ...record.deploy, v: 2 } }]) expect(deployKeyOf(v, now), JSON.stringify(v)).toBeNull()
    // What the deploy asks for fits what control accepts, with room for clocks that disagree.
    expect(DEPLOY_KEY_TTL_S * 1000).toBeLessThanOrEqual(DEPLOY_KEY_MAX_MS / 2)
  })
})
