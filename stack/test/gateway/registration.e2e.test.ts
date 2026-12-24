/**
 * A new tenant, from its creation to its first write, through the public API of a deployment (D111):
 * the operator's one-time bootstrap (viz-gateway → control's Tenant object), a key for its senders
 * (viz-control), and their first requests (viz-gateway → viz-ingest: edge → Shard), with the shards
 * in registration mode `logged` as in production (test/gateway/wrangler.jsonc).
 *
 * Control has the tenant's streams registered before it hands out the first key, and before it
 * publishes a changed pool map, so no sender sees a refusal. The same with control unable to:
 * the tenant is created all the same, and each first request is refused once, with `Retry-After`.
 */
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { Tenant } from '../../../control/src/tenant'
import { clearCaches } from '../../../edge/src/index'
import { handle } from '../../../deploy/gateway/src/index'
import { shardStub } from '../../../flush/test/helpers'
import { type PoolMap, shardName, tenantSlots } from '../../../shard/src/pool'
import { type HttpWrite, PATHS, attempt, mapFor, sendersOf } from '../paths'
import type { E2EEnv } from './worker'

const E = env as unknown as E2EEnv
const BASE = 'https://viz.bitcru.sh'
const SHARED = JSON.parse(E.DEFAULT_POOL!) as PoolMap
const HTTP = PATHS.filter((p) => p.http !== null)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('')
let n = 0
const fresh = () => `gwreg-${Date.now().toString(36)}${n++}`
const tenantStub = (name: string) => (E.TENANT as unknown as DurableObjectNamespace<Tenant>).get(E.TENANT.idFromName(name) as DurableObjectId)

const api = (key: string, method: string, path: string, body?: unknown) =>
  exports.default.fetch(new Request(`${BASE}${path}`, { method, headers: { Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))
const json = async <T>(r: Response, status: number): Promise<T> => {
  const text = await r.text()
  expect(r.status, text).toBe(status)
  return JSON.parse(text) as T
}

/** What `deploy/bootstrap.mjs` does: a one-time secret in the gateway, and one request with its token. */
async function bootstrap(tenant: string): Promise<string> {
  const token = crypto.randomUUID()
  const secret = { tenant, tokenSha256: hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))), expiresAt: Date.now() + 60_000 }
  const r = await handle(new Request(`${BASE}/api/v1/bootstrap`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }), { ...E, VIZ_BOOTSTRAP: JSON.stringify(secret) })
  return (await json<{ key: string }>(r, 201)).key
}
const writeKey = async (admin: string) => (await json<{ secret: string }>(await api(admin, 'POST', '/api/v1/control/keys', { name: 'senders', scopes: ['write', 'read'] }), 201)).secret
const post = (key: string) => (r: HttpWrite) => exports.default.fetch(new Request(`${BASE}${r.path}`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, ...r.headers }, body: r.body }))

/** The first request of a sender of every slot, on every HTTP path, all at once, each sent once. */
const firstWrites = async (tenant: string, map: PoolMap, key: string, at = Date.now()) =>
  Promise.all(HTTP.flatMap((p) => tenantSlots(map, tenant).map(async (slot) => {
    const o = await attempt(p, tenant, sendersOf(p, map, tenant, shardName(mapFor(p, map), slot), 1)[0]!, at, post(key))
    return { path: p.name, slot, ok: o.status === p.ok, ...o }
  })))
const refusedOf = (xs: Awaited<ReturnType<typeof firstWrites>>) => xs.filter((x) => !x.ok).map((x) => `${x.path} slot ${x.slot}: ${x.status} ${x.text}`)

describe('a new tenant (bootstrap → key → first writes)', () => {
  it('no first write of any path to any of its slots is refused, and what they wrote is answered', async () => {
    const tenant = fresh()
    const admin = await bootstrap(tenant)
    const key = await writeKey(admin)
    const at = Date.now()
    expect(refusedOf(await firstWrites(tenant, SHARED, key, at))).toEqual([])
    const q = await json<{ data: { result: { value: [number, string] }[] } }>(await api(key, 'GET', `/api/v1/query?${new URLSearchParams({ query: 'count(reg_up)', time: String(Math.ceil(at / 1000)) })}`), 200)
    expect(q.data.result[0]!.value[1]).toBe(String(SHARED.spread))
    const l = await json<{ data: { result: { values: unknown[] }[] } }>(await api(key, 'GET', `/loki/api/v1/query_range?${new URLSearchParams({ query: '{job="reg"}', start: `${Math.floor(at / 1000) - 60}000000000`, end: `${Math.ceil(at / 1000) + 5}000000000` })}`), 200)
    expect(l.data.result.flatMap((r) => r.values)).toHaveLength(SHARED.spread)
  })

  it('created while viz-ingest has no such entrypoint: the creation succeeds, each first write is refused once and then stored, and control asks again later', async () => {
    const tenant = fresh()
    await runInDurableObject(tenantStub(tenant), (i: Tenant) => { i.streams = E.STREAMS_ABSENT })
    const admin = await bootstrap(tenant)
    const key = await writeKey(admin)
    const at = Date.now()
    const first = await firstWrites(tenant, SHARED, key, at)
    // Every path is refused at the first request to a slot: retryable, with a wait, and nothing stored.
    expect(first.filter((x) => x.path === 'Remote Write' || x.path === 'OTLP traces').map((x) => x.status)).toEqual(Array.from({ length: 2 * SHARED.spread }, () => 503))
    for (const x of first) expect([503, HTTP.find((p) => p.name === x.path)!.ok], x.path).toContain(x.status)
    for (const x of first.filter((y) => !y.ok)) expect(x.retryAfterS, x.path).toBeGreaterThanOrEqual(1)
    await sleep(1000 * Math.max(...first.map((x) => x.retryAfterS ?? 0)))
    expect(refusedOf(await firstWrites(tenant, SHARED, key, at))).toEqual([])
    // The note control left is settled by its alarm, once viz-ingest has the entrypoint.
    await runInDurableObject(tenantStub(tenant), (i: Tenant, s) => {
      i.streams = E.STREAMS
      s.storage.sql.exec("UPDATE tenant_meta SET v = json_set(v, '$.at', 1) WHERE k = 'streams.owed'")
    })
    expect(await runDurableObjectAlarm(tenantStub(tenant))).toBe(true)
    expect(await runInDurableObject(tenantStub(tenant), (_i, s) => s.storage.sql.exec("SELECT COUNT(*) AS n FROM tenant_meta WHERE k = 'streams.owed'").one().n)).toBe(0)
  })

  it('created while viz-ingest has no such entrypoint, and its senders start later: the alarm registered the streams, and no first write is refused', async () => {
    const tenant = fresh()
    await runInDurableObject(tenantStub(tenant), (i: Tenant) => { i.streams = E.STREAMS_ABSENT })
    const admin = await bootstrap(tenant)
    await runInDurableObject(tenantStub(tenant), (i: Tenant) => { i.streams = E.STREAMS })
    // The object's own alarm, 2 s after the creation, by itself.
    const until = Date.now() + 15_000
    while ((await runInDurableObject(tenantStub(tenant), (_i, s) => s.storage.sql.exec("SELECT COUNT(*) AS n FROM tenant_meta WHERE k = 'streams.owed'").one().n)) !== 0) {
      expect(Date.now(), 'the alarm did not register the streams').toBeLessThan(until)
      await sleep(100)
    }
    expect(refusedOf(await firstWrites(tenant, SHARED, await writeKey(admin)))).toEqual([])
  })
})

describe('a changed pool map (PUT /api/v1/control/settings/pool)', () => {
  it('the first own map, then a raised spread: no first write to a slot the tenant gains is refused, on any path', async () => {
    const tenant = fresh()
    const admin = await bootstrap(tenant)
    const key = await writeKey(admin)
    expect(refusedOf(await firstWrites(tenant, SHARED, key))).toEqual([])
    for (const spread of [2, 5]) {
      const r = await json<{ value: PoolMap; outcome: string }>(await api(admin, 'PUT', '/api/v1/control/settings/pool', { value: { pool: `tenant/${tenant}`, slots: 8, spread } }), 200)
      expect(r.outcome).toBe('applied')
      clearCaches() // edge keeps a tenant's map for a while; its senders get the new one
      expect(refusedOf(await firstWrites(tenant, r.value, key)), `spread ${spread}`).toEqual([])
      // They did go to the new map's shards.
      for (const p of HTTP) for (const slot of tenantSlots(r.value, tenant)) expect((await shardStub(shardName(mapFor(p, r.value), slot)).describe(tenant))!.nextSeq, `${p.name} ${slot}`).toBeGreaterThan(1)
    }
  })
})
