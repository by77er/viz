/**
 * D111: a tenant's streams are registered before its senders write (contracts/ingest.ts
 * `TenantStreams`). Control asks viz-ingest for them before it hands out a new tenant's first key
 * and before it publishes a changed pool map; a call that fails holds back neither, and the object's
 * alarm asks again. Here against a stand-in for viz-ingest; with the real one, and senders, in
 * stack/test/gateway/.
 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { TENANT_STREAMS_CALLERS, TENANT_STREAMS_ENTRYPOINT, TENANT_STREAMS_WAIT_MS, type TenantPool, type TenantStreamsResult, type TenantStreamsRpc } from '../../contracts/ingest'
import config from '../wrangler.jsonc?raw'
import type { Tenant } from '../src/tenant'
import { alarmNow, call, env, kvGet, makeKey, newTenant, post, stubOf } from './helpers'

const OK: TenantStreamsResult = { v: 1, status: 'registered', streams: 6 }
const PENDING: TenantStreamsResult = { v: 1, status: 'pending', streams: 6, registered: 4 }

interface Asked {
  tenant: string
  pool: TenantPool | null
  /** What was already visible to senders when the call was made. */
  keys: number
  mapInKv: unknown
}

/** A stand-in viz-ingest in the tenant's object; `answer` is replaceable. It stays until the object is evicted. */
async function watch(tenant: string, answer: (n: number) => unknown = () => OK) {
  const asked: Asked[] = []
  const w = { asked, answer }
  await runInDurableObject(stubOf(tenant), (i: Tenant, s) => {
    const rpc: TenantStreamsRpc = {
      register: async (t, pool) => {
        const tables = s.storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'keys'").toArray().length
        asked.push({ tenant: t, pool, keys: tables ? (s.storage.sql.exec('SELECT COUNT(*) AS n FROM keys').one().n as number) : 0, mapInKv: await kvGet(`pool:${tenant}`) })
        return (await w.answer(asked.length)) as TenantStreamsResult
      },
    }
    i.streams = rpc
  })
  return w
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Wait for `met`, for ten seconds: a call that never comes fails its test instead of holding up the suite. */
async function until(what: string, met: () => boolean) {
  for (const end = Date.now() + 10_000; !met(); await sleep(5)) if (Date.now() > end) throw new Error(`waited 10 s for ${what}`)
}
/** An answer that waits until the test opens it. Polled, because a promise made in one object's request cannot be resolved from another's. */
function gate(result: TenantStreamsResult) {
  const g = {
    open: false,
    async answer() {
      await until('the test to open its gate', () => g.open)
      return result
    },
  }
  return g
}
let n = 0
const run = Math.random().toString(36).slice(2, 8)
const fresh = () => `streams-${run}-${++n}`
const note = (tenant: string) =>
  runInDurableObject(stubOf(tenant), (_i, s) => {
    const r = s.storage.sql.exec("SELECT v FROM tenant_meta WHERE k = 'streams.owed'").toArray()[0]
    return r ? (JSON.parse(r.v as string) as { tries: number; at: number; version: number }) : null
  })
/** Make the note due now, as if its wait had passed. */
const due = (tenant: string) => runInDurableObject(stubOf(tenant), (_i, s) => void s.storage.sql.exec("UPDATE tenant_meta SET v = json_set(v, '$.at', 1) WHERE k = 'streams.owed'"))
const alarmAt = (tenant: string) => runInDurableObject(stubOf(tenant), (_i, s) => s.storage.getAlarm())
const setPool = (key: string, value: unknown, extra: Record<string, unknown> = {}) => call(key, 'PUT', '/settings/pool', { value, ...extra })
/** Ways a call can go wrong: what viz-ingest answers or does. */
const FAILURES: [string, (n: number) => unknown][] = [
  ['viz-ingest is a release without the entrypoint (every call rejects)', () => Promise.reject(new TypeError('The RPC receiver does not implement the method "register".'))],
  ['viz-ingest is down', () => Promise.reject(new Error('internal error; reference = abc'))],
  ['not all registered in time', () => PENDING],
  ['the call is refused', () => ({ v: 1, status: 'refused', reason: 'unavailable', detail: 'no usable DEFAULT_POOL' })],
  ['an answer of a later release, or none', () => ({ v: 2, status: 'queued' })],
  ['an empty answer', () => undefined],
]

describe('the binding', () => {
  it('names the entrypoint and the caller the contract does', () => {
    expect(config).toContain(`"entrypoint": "${TENANT_STREAMS_ENTRYPOINT}"`)
    expect(TENANT_STREAMS_CALLERS).toEqual(['viz-control'])
    expect(config).toContain('"service": "viz-ingest"')
    expect(config).toContain('"props": { "caller": "viz-control" }')
  })
})

describe('a new tenant', () => {
  it('its streams are registered once, in the shared pool, before its first key exists; nothing is left to do', async () => {
    const tenant = fresh()
    const w = await watch(tenant)
    const { key } = await stubOf(tenant).provision(tenant)
    expect(w.asked).toEqual([{ tenant, pool: null, keys: 0, mapInKv: null }])
    expect((await call(key, 'GET', '/whoami')).status).toBe(200)
    expect(await note(tenant)).toBeNull()
    expect(await alarmAt(tenant)).toBeNull()
  })

  it.each(FAILURES)('is created all the same, and its key works, when %s; the alarm asks again', async (_why, answer) => {
    const tenant = fresh()
    const w = await watch(tenant, answer)
    const t0 = Date.now()
    const { key } = await stubOf(tenant).provision(tenant)
    expect((await call(key, 'GET', '/whoami')).status).toBe(200)
    const owed = (await note(tenant))!
    expect(owed).toMatchObject({ tries: 1, version: 0 })
    expect(owed.at).toBeGreaterThanOrEqual(t0 + 2000)
    expect(owed.at).toBeLessThan(Date.now() + 2001)
    expect(await alarmAt(tenant)).toBe(owed.at)
    // Asked again once due; done when viz-ingest says so.
    w.answer = () => OK
    await due(tenant)
    expect(await runDurableObjectAlarm(stubOf(tenant))).toBe(true)
    expect(w.asked.map((a) => [a.tenant, a.pool])).toEqual([[tenant, null], [tenant, null]])
    expect(await note(tenant)).toBeNull()
    expect(await alarmAt(tenant)).toBeNull()
  })

  it('a call that never ends holds the creation back five seconds, and no longer', async () => {
    const tenant = fresh()
    await watch(tenant, () => new Promise(() => {}))
    const t0 = Date.now()
    const { key } = await stubOf(tenant).provision(tenant)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(TENANT_STREAMS_WAIT_MS)
    expect(Date.now() - t0).toBeLessThan(TENANT_STREAMS_WAIT_MS + 3000)
    expect((await call(key, 'GET', '/whoami')).status).toBe(200)
    expect((await note(tenant))!.tries).toBe(1)
  }, 20_000)

  it('without the binding (a deployment that has none) nothing is asked and nothing is owed', async () => {
    const { tenant } = await newTenant('nobinding')
    expect(await runInDurableObject(stubOf(tenant), (i: Tenant) => i.streams)).toBeUndefined()
    expect(await note(tenant)).toBeNull()
  })

  it('one that exists is refused without asking; of two made at once, one is made', async () => {
    const tenant = fresh()
    const w = await watch(tenant)
    const create = () => stubOf(tenant).provision(tenant).then(() => 'made', (e: Error) => e.message)
    const exists = 'tenant already provisioned; create further keys through the API'
    expect((await Promise.all([create(), create()])).sort()).toEqual(['made', exists])
    const before = w.asked.length
    expect(await create()).toBe(exists)
    expect(w.asked).toHaveLength(before)
    expect(await runInDurableObject(stubOf(tenant), (_i, s) => s.storage.sql.exec('SELECT COUNT(*) AS n FROM keys').one().n)).toBe(1)
  })

  it('asked less and less often while it fails, never while it is not due, and not for ever', async () => {
    const tenant = fresh()
    const w = await watch(tenant, () => Promise.reject(new Error('down')))
    const { key } = await stubOf(tenant).provision(tenant)
    // Another alarm (here: forced) before it is due asks nothing and keeps the note.
    expect(await runDurableObjectAlarm(stubOf(tenant))).toBe(true)
    expect(w.asked).toHaveLength(1)
    const waits: number[] = []
    for (let i = 0; i < 40 && (await note(tenant)); i++) {
      await due(tenant)
      const t0 = Date.now()
      expect(await runDurableObjectAlarm(stubOf(tenant))).toBe(true)
      const owed = await note(tenant)
      if (owed) waits.push(Math.round((owed.at - t0) / 1000))
    }
    expect(w.asked).toHaveLength(20)
    expect(waits.slice(0, 10)).toEqual([4, 8, 16, 32, 64, 128, 256, 512, 900, 900])
    expect(await note(tenant)).toBeNull()
    expect(await alarmAt(tenant)).toBeNull()
    expect((await call(key, 'GET', '/whoami')).status).toBe(200)
  })

  it('what is owed survives the object: a new instance still asks', async () => {
    const tenant = fresh()
    await watch(tenant, () => Promise.reject(new Error('down')))
    await stubOf(tenant).provision(tenant)
    await evictDurableObject(stubOf(tenant))
    const w = await watch(tenant)
    await due(tenant)
    expect(await runDurableObjectAlarm(stubOf(tenant))).toBe(true)
    expect(w.asked).toMatchObject([{ tenant, pool: null }])
    expect(await note(tenant)).toBeNull()
  })

  it('the alarm publishes a key change that KV refused before it asks viz-ingest, which may hang', async () => {
    const tenant = fresh()
    const w = await watch(tenant, () => Promise.reject(new Error('down')))
    const { key: admin } = await stubOf(tenant).provision(tenant)
    const k = await makeKey(admin, ['write'])
    const kv = (to: 'down' | 'up') => runInDurableObject(stubOf(tenant), (i: Tenant) => {
      const down = () => Promise.reject(new Error('kv down'))
      i.kv = to === 'up' ? env.CONFIG : ({ get: down, put: down, delete: down } as unknown as KVNamespace)
    })
    await kv('down')
    expect((await post(admin, `/keys/${k.id}/disable`)).body.kv).toBe('pending')
    await kv('up')
    let disabledWhenAsked: unknown
    w.answer = async () => {
      disabledWhenAsked = (await kvGet(`key:${k.keyId}`)).disabled
      return OK
    }
    await due(tenant)
    expect(await alarmNow(tenant)).toBe(true) // the next try of the key's record is due as well
    expect(w.asked).toHaveLength(2)
    expect(disabledWhenAsked).toBe(true)
    expect(await note(tenant)).toBeNull()
  })

  it('while viz-ingest hangs, a key disabled reaches KV at once: nothing waits for the streams', async () => {
    const tenant = fresh()
    const w = await watch(tenant, () => Promise.reject(new Error('down')))
    const { key: admin } = await stubOf(tenant).provision(tenant)
    const k = await makeKey(admin, ['admin'])
    const g = gate(OK)
    w.answer = g.answer
    await due(tenant)
    const alarm = runDurableObjectAlarm(stubOf(tenant))
    await until('call 2 to viz-ingest', () => w.asked.length >= 2)
    const d = await post(admin, `/keys/${k.id}/disable`)
    expect(d.body.kv).toBe('published')
    expect((await kvGet(`key:${k.keyId}`)).disabled).toBe(true)
    g.open = true
    await alarm
    expect(await note(tenant)).toBeNull()
  })
})

describe('a changed pool map', () => {
  it('its streams are registered before it is in KV: the first own map, and a raised spread; not for a dry run, a refusal, an unchanged map or another section', async () => {
    const t = await newTenant('pool')
    const w = await watch(t.tenant)
    const own = { pool: `tenant/${t.tenant}`, slots: 8, spread: 2 }
    expect((await setPool(t.admin, own, { dryRun: true })).body.outcome).toBe('applied')
    expect((await setPool(t.admin, { ...own, spread: 9 })).status).toBe(422)
    expect((await setPool(t.admin, { ...own, pool: 'tenant/other' })).status).toBe(422)
    expect((await call(t.admin, 'PUT', '/settings/limits', { value: { active_series: 1000 } })).status).toBe(200)
    expect(w.asked).toEqual([])

    const first = await setPool(t.admin, own)
    expect(first.body).toMatchObject({ outcome: 'applied', version: 1, kv: 'published' })
    expect(w.asked).toMatchObject([{ tenant: t.tenant, pool: { ...own, epoch: 2 }, mapInKv: null }])
    expect(await kvGet(`pool:${t.tenant}`)).toEqual({ ...own, epoch: 2 })

    const wider = await setPool(t.admin, { ...own, spread: 5 })
    expect(wider.body).toMatchObject({ outcome: 'applied', version: 2, kv: 'published' })
    expect(w.asked).toHaveLength(2)
    expect(w.asked[1]).toMatchObject({ tenant: t.tenant, pool: { ...own, spread: 5, epoch: 3 }, mapInKv: { ...own, epoch: 2 } })
    expect(await kvGet(`pool:${t.tenant}`)).toEqual({ ...own, spread: 5, epoch: 3 })

    expect((await setPool(t.admin, { ...own, spread: 5 })).body.outcome).toBe('unchanged')
    expect((await setPool(t.admin, { ...own, spread: 2 })).status).toBe(409)
    expect((await setPool(t.admin, { ...own, spread: 6 }, { version: 1 })).status).toBe(409)
    expect(w.asked).toHaveLength(2)
    expect(await note(t.tenant)).toBeNull()
  })

  it.each(FAILURES)('is published all the same when %s; the alarm asks again, for the map as it is then', async (_why, answer) => {
    const t = await newTenant('pool')
    const w = await watch(t.tenant, answer)
    const own = { pool: `tenant/${t.tenant}`, slots: 4, spread: 1 }
    expect((await setPool(t.admin, own)).body).toMatchObject({ outcome: 'applied', kv: 'published' })
    expect(await kvGet(`pool:${t.tenant}`)).toEqual({ ...own, epoch: 2 })
    expect(await note(t.tenant)).toMatchObject({ tries: 1, version: 1 })
    expect((await setPool(t.admin, { ...own, spread: 3 })).body.outcome).toBe('applied')
    expect(await note(t.tenant)).toMatchObject({ tries: 1, version: 2 })
    w.answer = () => OK
    await due(t.tenant)
    expect(await runDurableObjectAlarm(stubOf(t.tenant))).toBe(true)
    expect(w.asked.at(-1)).toMatchObject({ tenant: t.tenant, pool: { ...own, spread: 3, epoch: 3 } })
    expect(await note(t.tenant)).toBeNull()
  })

  it('a note of the tenant\'s creation goes once a new map\'s streams are registered', async () => {
    const tenant = fresh()
    const w = await watch(tenant, () => PENDING)
    const { key } = await stubOf(tenant).provision(tenant)
    expect(await note(tenant)).not.toBeNull()
    w.answer = () => OK
    expect((await setPool(key, { pool: `tenant/${tenant}`, slots: 2, spread: 2 })).status).toBe(200)
    expect(await note(tenant)).toBeNull()
  })

  it('two changes at once: the map that is stored is registered or owed, whichever was asked about first', async () => {
    const t = await newTenant('pool')
    const own = { pool: `tenant/${t.tenant}`, slots: 8, spread: 1 }
    const w = await watch(t.tenant)
    await setPool(t.admin, own)
    const [a, b] = await Promise.all([setPool(t.admin, { ...own, spread: 3 }), setPool(t.admin, { ...own, spread: 4 })])
    expect([a.status, b.status].sort()).not.toContain(500)
    const stored = await kvGet(`pool:${t.tenant}`)
    const registered = w.asked.some((x) => JSON.stringify(x.pool) === JSON.stringify(stored))
    expect(registered || (await note(t.tenant)) !== null).toBe(true)
  })

  it('a map changed while the alarm asks for the one before: its note is not taken for done', async () => {
    const t = await newTenant('pool')
    const own = { pool: `tenant/${t.tenant}`, slots: 8, spread: 1 }
    const w = await watch(t.tenant, () => PENDING)
    await setPool(t.admin, own)
    const g = gate(OK)
    w.answer = (nth) => (nth === 2 ? g.answer() : PENDING)
    await due(t.tenant)
    const alarm = runDurableObjectAlarm(stubOf(t.tenant))
    await until('call 2 to viz-ingest', () => w.asked.length >= 2)
    expect((await setPool(t.admin, { ...own, spread: 4 })).status).toBe(200)
    g.open = true
    await alarm
    expect(await note(t.tenant)).toMatchObject({ tries: 1, version: 2 })
    expect(await alarmAt(t.tenant)).not.toBeNull()
  })

  it('a key disabled while the streams are being registered changes nothing', async () => {
    const t = await newTenant('pool')
    const k = await makeKey(t.admin, ['admin'])
    const w = await watch(t.tenant)
    const g = gate(OK)
    w.answer = g.answer
    const change = setPool(k.key, { pool: `tenant/${t.tenant}`, slots: 2, spread: 2 })
    await until('call 1 to viz-ingest', () => w.asked.length >= 1)
    expect((await post(t.admin, `/keys/${k.id}/disable`)).status).toBe(200)
    g.open = true
    expect((await change).status).toBe(401)
    expect(await kvGet(`pool:${t.tenant}`)).toBeNull()
    expect((await call(t.admin, 'GET', '/settings/pool')).body.value).toBeNull()
  })
})
