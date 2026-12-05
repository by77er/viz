// The keys client against the mock's key routes (mock/keys.ts), in-process: what is sent, and what each refusal becomes.
import { describe, expect, it, vi } from 'vitest'
import { createMockApi, type MockOptions } from '../../mock/handler'
import { ControlApiError, PromApiError, PromClient } from './client'
import { createKey, deleteKey, fieldOf, listKeys, refusedForSure, rotateKey, setKeyDisabled } from './keys'

const OWNER = 'viz_OwnerOwnerOwner0_ownersecretownersecretownersecret0000'
function viaMock(token: string, opts: MockOptions = { requireToken: 'viz_ReadReadReadRead0_readsecret', adminToken: OWNER }) {
  const api = createMockApi(opts)
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const h = new Headers(init?.headers)
    const out = api.handle(init?.method ?? 'GET', String(input), typeof init?.body === 'string' ? init.body : '', { authorization: h.get('Authorization') ?? undefined, 'content-type': h.get('Content-Type') ?? undefined })
    return new Response(JSON.stringify(out.body), { status: out.status, headers: out.headers })
  })
  return { client: new PromClient({ token, fetch: f as unknown as typeof fetch }), f, api }
}

describe('control\'s key routes, through the app\'s client', () => {
  it('lists the mock\'s own keys, then a created key; its secret is returned once and signs in', async () => {
    const { client, f, api } = viaMock(OWNER)
    const before = await listKeys(client)
    expect(before.items.map((k) => [k.name, k.scopes])).toEqual([['owner', ['admin', 'read', 'dashboards:read', 'monitors:read', 'monitors:ack']], ['read key', ['read']]])
    // Where last use comes from, as control says it (design review B1).
    expect(before.usage).toEqual({ source: 'Tenant.recordUsage', resolution: '1h' })
    const made = await createKey(client, { name: 'grafana', scopes: ['read'], kind: 'key', expiresAt: null })
    expect(made.secret).toMatch(/^viz_[A-Za-z0-9]{16}_[A-Za-z0-9]{40}$/)
    expect(made.key.prefix).toBe(made.secret.split('_').slice(0, 2).join('_'))
    const [, init] = f.mock.calls.at(-1)!
    expect(init!.method).toBe('POST')
    expect(JSON.parse(String(init!.body))).toEqual({ name: 'grafana', scopes: ['read'], kind: 'key' })
    // The key never travels in an address: only in the Authorization header.
    for (const [url] of f.mock.calls) expect(String(url)).not.toContain(OWNER.slice(4, 20))
    expect((await listKeys(client)).items.map((k) => k.name)).toEqual(['owner', 'read key', 'grafana'])
    // The new key is a key like any other: it reads metrics, and it cannot manage keys.
    expect(api.keys.resolve(made.secret)?.name).toBe('grafana')
    const e = await listKeys(viaMockWith(api, made.secret)).catch((x) => x)
    expect(e).toBeInstanceOf(ControlApiError)
    expect(e).toMatchObject({ status: 403, errorType: 'missing-scope', message: 'This needs one of the scopes: admin.' })
  })

  it('refusals in control\'s words: a taken name, a field, the last admin key, a delete without the name', async () => {
    const { client } = viaMock(OWNER)
    const taken = await createKey(client, { name: 'read key', scopes: ['read'], kind: 'key', expiresAt: null }).catch((x) => x)
    expect(taken).toMatchObject({ status: 409, errorType: 'name-taken', message: 'A key named "read key" already exists.' })
    const reserved = await createKey(client, { name: 'service:x', scopes: ['read'], kind: 'key', expiresAt: null }).catch((x) => x)
    expect(fieldOf(reserved)).toBe('name')
    const soon = await createKey(client, { name: 'soon', scopes: ['read'], kind: 'key', expiresAt: Date.now() + 1000 }).catch((x) => x)
    expect(fieldOf(soon)).toBe('expiresAt')
    const owner = (await listKeys(client)).items.find((k) => k.name === 'owner')!
    const last = await setKeyDisabled(client, owner.id, true).catch((x) => x)
    expect(last).toMatchObject({ status: 409, errorType: 'last-admin-key' })
    expect((last as ControlApiError).fix).toBe('Create another admin key with no expiry first, then retry.')
    const reader = (await listKeys(client)).items.find((k) => k.name === 'read key')!
    const wrong = await deleteKey(client, reader.id, 'read ke').catch((x) => x)
    expect(fieldOf(wrong)).toBe('confirmName')
    expect((await listKeys(client)).items.map((k) => k.name)).toContain('read key')
    await deleteKey(client, reader.id, 'read key')
    expect((await listKeys(client)).items.map((k) => k.name)).not.toContain('read key')
  })

  it('disable, enable and rotate: the old secret stops at once with no overlap, and keeps working inside one', async () => {
    const { client, api } = viaMock(OWNER)
    const made = await createKey(client, { name: 'collector', scopes: ['write'], kind: 'key', expiresAt: null })
    expect(made.kv).toBe('published')
    const off = await setKeyDisabled(client, made.key.id, true)
    expect(off.key.disabled).toBe(true)
    expect(off.kv).toBe('published')
    expect(api.keys.resolve(made.secret)).toBeNull()
    expect((await setKeyDisabled(client, made.key.id, false)).key.disabled).toBe(false)
    const r1 = await rotateKey(client, made.key.id, 3600)
    expect(r1.overlapSeconds).toBe(3600)
    expect(r1.key.previousSecretValidUntil).not.toBeNull()
    expect(api.keys.resolve(made.secret)?.name).toBe('collector')
    expect(api.keys.resolve(r1.secret)?.name).toBe('collector')
    const r2 = await rotateKey(client, made.key.id, 0)
    expect(api.keys.resolve(made.secret)).toBeNull()
    expect(api.keys.resolve(r1.secret)).toBeNull()
    expect(api.keys.resolve(r2.secret)?.name).toBe('collector')
    const short = await rotateKey(client, made.key.id, 30).catch((x) => x)
    expect(fieldOf(short)).toBe('overlapSeconds')
  })

  it('no key, and the gateway answering for control, are not control\'s problems', async () => {
    const e = await listKeys(viaMock('').client).catch((x) => x)
    expect(e).toMatchObject({ status: 401, errorType: 'unauthenticated' })
    const { client, api } = viaMock(OWNER)
    api.handle('GET', '/__mock/keys?fail=gateway&count=1&op=write')
    const g = await setKeyDisabled(client, 'k_x', true).catch((x) => x)
    expect(g).toBeInstanceOf(PromApiError)
    expect(g).not.toBeInstanceOf(ControlApiError)
    // Said from the reader's side (design review M5), and not a sure refusal: it may have been done (review d83-keys, m-1).
    expect(g).toMatchObject({ status: 502, message: 'The keys service did not answer.', retryAfterMs: 1000 })
    expect(refusedForSure(g)).toBe(false)
    expect(refusedForSure(e)).toBe(true)
    expect(refusedForSure(new PromApiError('network', 'Failed to fetch', 0))).toBe(false)
  })

  it('D84: the last admin key rotates only with an hour\'s overlap; an expired key does not rotate; a lost answer may hide a done write', async () => {
    const { client, api } = viaMock(OWNER)
    const owner = (await listKeys(client)).items.find((k) => k.name === 'owner')!
    const now0 = await rotateKey(client, owner.id, 0).catch((x) => x)
    expect(now0).toMatchObject({ status: 409, errorType: 'last-admin-key' })
    expect(fieldOf(now0)).toBe('overlapSeconds')
    expect(await rotateKey(client, owner.id, 60).catch((x) => x)).toMatchObject({ status: 409, errorType: 'last-admin-key' })
    const ok = await rotateKey(client, owner.id, 3600)
    expect(api.keys.resolve(OWNER)?.name).toBe('owner')
    expect(api.keys.resolve(ok.secret)?.name).toBe('owner')
    // A second admin key that expires within the hour does not free the owner key.
    const brief = await createKey(viaMockWith(api, ok.secret), { name: 'brief', scopes: ['admin'], kind: 'key', expiresAt: Date.now() + 30 * 60_000 })
    expect(await setKeyDisabled(viaMockWith(api, ok.secret), owner.id, true).catch((x) => x)).toMatchObject({ errorType: 'last-admin-key' })
    // The gateway's 502 after control did the write (fail=lost): the key was made all the same.
    api.handle('GET', '/__mock/keys?fail=lost&count=1&op=write')
    const lost = await createKey(viaMockWith(api, ok.secret), { name: 'made anyway', scopes: ['read'], kind: 'key', expiresAt: null }).catch((x) => x)
    expect(lost).toMatchObject({ status: 502 })
    expect((await listKeys(viaMockWith(api, ok.secret))).items.map((k) => k.name)).toContain('made anyway')
    void brief
  })
})

function viaMockWith(api: ReturnType<typeof createMockApi>, token: string): PromClient {
  const f = async (input: RequestInfo | URL, init?: RequestInit) => {
    const h = new Headers(init?.headers)
    const out = api.handle(init?.method ?? 'GET', String(input), typeof init?.body === 'string' ? init.body : '', { authorization: h.get('Authorization') ?? undefined, 'content-type': h.get('Content-Type') ?? undefined })
    return new Response(JSON.stringify(out.body), { status: out.status, headers: out.headers })
  }
  return new PromClient({ token, fetch: f as unknown as typeof fetch })
}
