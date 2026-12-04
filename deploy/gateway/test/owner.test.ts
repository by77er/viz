/**
 * D83: the key bootstrap hands the operator signs in to the web app. deploy/lib/owner.mjs is run
 * against the gateway's bootstrap route and control's REAL Tenant object and HTTP surface: the
 * first key (admin only, as `provision` makes it) makes the owner key and is removed.
 */
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import control from '../../../control/src/index'
import { authenticate } from '../../../edge/src/auth'
import { FIRST_KEY_NAME, makeOwnerKey, OWNER_NAME, OWNER_SCOPES } from '../../lib/owner.mjs'
import { type Env, handle } from '../src/index'

const BASE = 'https://viz.bitcru.sh'
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
/** control's own fetch on this Worker's bindings: what the gateway forwards /api/v1/control/… to in production. */
const controlFetch = ((input: RequestInfo | URL, init?: RequestInit) => control.fetch!(new Request(input as string, init) as never, env as never, ctx)) as typeof fetch

async function bootstrap(): Promise<{ tenant: string; key: string; keyId: string; scopes: string[] }> {
  const tenant = `owner-${crypto.randomUUID().slice(0, 8)}`
  const token = `tok_${crypto.randomUUID()}`
  const e = { ...env, VIZ_BOOTSTRAP: JSON.stringify({ tenant, tokenSha256: await sha256(token), expiresAt: Date.now() + 600_000 }) } as unknown as Env
  const res = await handle(new Request(`${BASE}/api/v1/bootstrap`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }), e)
  expect(res.status).toBe(201)
  return { tenant, ...((await res.json()) as { key: string; keyId: string; scopes: string[] }) }
}

const keysOf = (tenant: string) =>
  runInDurableObject(env.TENANT.get(env.TENANT.idFromName(tenant)), (obj) => obj.all<{ name: string; scopes: string }>('SELECT name, scopes FROM keys WHERE tenant = ? ORDER BY created_at', tenant).map((k) => ({ name: k.name, scopes: JSON.parse(k.scopes) as string[] })))
const edge = (key: string, scope: 'read' | 'write') => authenticate(new Request('https://x/', { headers: { Authorization: `Bearer ${key}` } }), env.CONFIG, scope)

describe('the owner key (D83)', () => {
  it('the first key cannot read (S16-1); the owner key it makes can, holds admin, and is the only key left', async () => {
    const first = await bootstrap()
    // What S16 found: provision's key has admin only, and the query API checks read literally.
    expect((await keysOf(first.tenant))[0]).toEqual({ name: FIRST_KEY_NAME, scopes: ['admin'] })
    await expect(edge(first.key, 'read')).rejects.toMatchObject({ status: 403 })

    const owner = await makeOwnerKey({ base: BASE, firstKey: first.key, firstKeyId: first.keyId, fetchFn: controlFetch, sleep: async () => {} })
    expect(owner.notes).toEqual([])
    expect(owner.removedFirst).toBe(true)
    expect(owner.key).not.toBe(first.key)
    expect(owner.scopes).toEqual([...OWNER_SCOPES])
    expect(await keysOf(first.tenant)).toEqual([{ name: OWNER_NAME, scopes: [...OWNER_SCOPES] }])
    // The owner key reads at edge (what the web app's sign-in needs), and still cannot write data.
    await expect(edge(owner.key, 'read')).resolves.toMatchObject({ tenant: first.tenant })
    await expect(edge(owner.key, 'write')).rejects.toMatchObject({ status: 403 })
    // The first key is gone: control refuses it at once (edge may hold a cached hit for up to 60 s, control/README.md "Keys").
    expect((await controlFetch(`${BASE}/api/v1/control/whoami`, { headers: { Authorization: `Bearer ${first.key}` } })).status).toBe(401)
    // whoami for the owner key: what the web app asks at sign-in.
    const me = (await (await controlFetch(`${BASE}/api/v1/control/whoami`, { headers: { Authorization: `Bearer ${owner.key}` } })).json()) as { tenant: string; name: string; scopes: string[] }
    expect(me).toMatchObject({ tenant: first.tenant, name: OWNER_NAME, scopes: [...OWNER_SCOPES] })
  })

  it('when the owner key cannot be made, the first key is handed over unchanged and the operator is told why', async () => {
    const first = await bootstrap()
    // A tenant that already has a key named "owner": control refuses the name (409 name-taken).
    const taken = await controlFetch(`${BASE}/api/v1/control/keys`, { method: 'POST', headers: { Authorization: `Bearer ${first.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: OWNER_NAME, scopes: ['read'] }) })
    expect(taken.status).toBe(201)
    const owner = await makeOwnerKey({ base: BASE, firstKey: first.key, firstKeyId: first.keyId, fetchFn: controlFetch, sleep: async () => {} })
    expect(owner.key).toBe(first.key)
    expect(owner.removedFirst).toBe(false)
    expect(owner.notes.join(' ')).toMatch(/409 name-taken.*cannot sign in/)
    expect(owner.notes.join(' ')).not.toMatch(/viz_/)
    expect((await keysOf(first.tenant)).map((k) => k.name)).toEqual([FIRST_KEY_NAME, OWNER_NAME])
  })

  it('an existing tenant is unaffected: bootstrap refuses it, and its keys keep their scopes', async () => {
    const first = await bootstrap()
    const before = await keysOf(first.tenant)
    const token = `tok_${crypto.randomUUID()}`
    const e = { ...env, VIZ_BOOTSTRAP: JSON.stringify({ tenant: first.tenant, tokenSha256: await sha256(token), expiresAt: Date.now() + 600_000 }) } as unknown as Env
    const again = await handle(new Request(`${BASE}/api/v1/bootstrap`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }), e)
    expect(again.status).toBe(409)
    expect(await keysOf(first.tenant)).toEqual(before)
  })
})
