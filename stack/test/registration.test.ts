import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { TenantPool } from '../../contracts/ingest'
import { clearCaches } from '../../edge/src/index'
import { type PrwSeries, call, makeKey, postWrite, setPool } from '../../edge/test/helpers'
import { breakLedgerLog, flushSettled, healLedgerLog, ledgerStub, shardStub } from '../../flush/test/helpers'
import { flushTenant } from '../../flush/src/flush'
import { engine } from '../src/index'
import { type PoolMap, shardName, tenantSlots } from '../../shard/src/pool'
import type { Shard } from '../../shard/src/shard'
import { type HttpWrite, type Outcome, PATHS, type WritePath, attempt, control, mapFor, sendersOf } from './paths'

/**
 * Registration before writes as production runs it (`SHARD_REGISTRATION: "logged"`, D61 and D111),
 * end to end from the sender's request: edge, shards, ledgers. For each way in (test/paths.ts):
 *
 * - a tenant whose streams control had registered (`TenantStreams`) writes at once;
 * - a stream nobody registered, and one whose shard lost its storage, refuse once: 503 with
 *   `Retry-After`, nothing stored; the same request after that wait is stored, once;
 * - a tenant of the mode before (`lazy`) keeps writing to every stream it wrote to, whatever state its
 *   registrations are in, across the switch, a rollback and the switch again.
 *
 * The mode is the Worker's var, as in production, not a per-shard setting; the tests that need the
 * mode before give a running shard its value until the object is evicted (`runAs`).
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let n = 0
const run = Date.now().toString(36)

interface T {
  name: string
  map: PoolMap
  post(r: HttpWrite): Promise<Response>
}
/** A tenant with a pool of its own, and its key. No stream exists yet. */
async function tenant(slots = 2, spread = slots): Promise<T> {
  const name = `reg-${run}-${n++}`
  const map: PoolMap = { pool: `reg/${name}`, slots, spread, epoch: 3 }
  await setPool(name, map)
  const key = await makeKey(name)
  return { name, map, post: (r) => call(r.path, { method: 'POST', headers: { Authorization: `Bearer ${key}`, ...r.headers }, body: r.body, env: { INGEST_SIGNALS: 'traces,logs' } as never }) }
}
const shardsFor = (p: WritePath, t: T): string[] => tenantSlots(t.map, t.name).map((s) => shardName(mapFor(p, t.map), s))
const allShards = (t: T): string[] => [...new Set(PATHS.flatMap((p) => shardsFor(p, t)))]
const describeOf = (t: T, shard: string) => shardStub(shard).describe(t.name)
/** Batches the shard has ever stored for the tenant's present stream. */
const stored = async (t: T, shard: string): Promise<number> => ((await describeOf(t, shard))?.nextSeq ?? 1) - 1
const evict = (x: Parameters<typeof evictDurableObject>[0]) => evictDurableObject(x).catch((e: Error) => { if (!/not currently running/.test(e.message)) throw e })
const loseStorage = async (shard: string) => {
  await runInDurableObject(shardStub(shard), async (_i, s) => { await s.storage.deleteAll() })
  await evict(shardStub(shard))
}
/** Run these shards in this mode until they are evicted: what a Worker with that value of the var does. */
const runAs = async (mode: 'lazy' | 'logged', shards: string[]) => {
  for (const s of shards) await runInDurableObject(shardStub(s), (i: Shard) => { (i as unknown as { env: object }).env = { ...(i as unknown as { env: object }).env, SHARD_REGISTRATION: mode } })
}
/** Every object of the tenant starts again from its storage, in the deployment's own mode: a release. */
const restart = async (t: T) => {
  for (const s of allShards(t)) await evict(shardStub(s))
  await evict(ledgerStub(t.name))
}
const registered = async (t: T, shard: string, ms = 10_000): Promise<number> => {
  const until = Date.now() + ms
  for (;;) {
    const d = await describeOf(t, shard)
    if (d?.registered) return d.incarnation
    if (Date.now() > until) throw new Error(`${shard}: not registered: ${JSON.stringify(d)}`)
    await sleep(20)
  }
}
/** As a sender does: wait what the refusal says, then the same request again. Returns every answer. */
async function sendAsTold(t: T, p: WritePath, sender: string, at: number): Promise<Outcome[]> {
  const out: Outcome[] = []
  for (;;) {
    const o = await attempt(p, t.name, sender, at, t.post)
    out.push(o)
    if (o.status !== 503 || out.length > 10) return out
    await sleep((o.retryAfterS ?? 1) * 1000)
  }
}
const now = Date.now()

it('the ingest Worker runs its shards in mode `logged`, as production does', () => {
  expect((env as unknown as { SHARD_REGISTRATION?: string }).SHARD_REGISTRATION).toBe('logged')
})

describe('streams registered ahead (TenantStreams, contracts/ingest.ts)', () => {
  it('the first write of every sender on every path, to every slot of the tenant, is stored at the first attempt', async () => {
    const t = await tenant(3)
    expect(await control().register(t.name, t.map)).toEqual({ v: 1, status: 'registered', streams: 9 })
    const first = await Promise.all(PATHS.flatMap((p) => shardsFor(p, t).map(async (shard) => {
      const o = await attempt(p, t.name, sendersOf(p, t.map, t.name, shard, 1)[0]!, now, t.post)
      return `${p.name} ${shard}: ${o.status} ${o.text}`.trim()
    })))
    expect(first.sort()).toEqual(PATHS.flatMap((p) => shardsFor(p, t).map((shard) => `${p.name} ${shard}: ${p.ok}`)).sort())
    // Metrics take three paths' batches in each slot, traces one, logs two.
    for (const shard of allShards(t)) expect(await stored(t, shard), shard).toBe(shard.includes('/traces/') ? 1 : shard.includes('/logs/') ? 2 : 3)
  })

  it('no map of its own: the shared pool as edge routes to it', async () => {
    const name = `reg-${run}-shared`
    const map = JSON.parse(env.DEFAULT_POOL!) as PoolMap
    expect(await control().register(name, null)).toEqual({ v: 1, status: 'registered', streams: 3 * map.spread })
    const key = await makeKey(name)
    const jobs: PrwSeries[] = Array.from({ length: 40 }, (_, i) => ({ labels: [['__name__', 'up'], ['job', `j-${i}`]], samples: [{ ts: now, value: 1 }] }))
    expect((await postWrite(key, jobs)).status).toBe(204)
    for (const s of tenantSlots(map, name)) expect((await shardStub(shardName(map, s)).describe(name))!.nextSeq).toBe(2)
  })

  it('asked again, at any time, it changes nothing: the same incarnations, the rows kept, no change logged', async () => {
    const t = await tenant(2)
    await control().register(t.name, t.map)
    const p = PATHS[0]!
    const sender = sendersOf(p, t.map, t.name, shardsFor(p, t)[0]!, 1)[0]!
    expect((await attempt(p, t.name, sender, now, t.post)).status).toBe(p.ok)
    const state = async () => Promise.all(allShards(t).map(async (s) => { const d = (await describeOf(t, s))!; return [s, d.incarnation, d.nextSeq, d.registered] }))
    const before = await state()
    const changes = async () => (await env.BUCKET.list({ prefix: 'cell-0/' })).objects.filter((o) => o.key.includes(t.name)).map((o) => o.key)
    const logged = await changes()
    expect(logged.length).toBeGreaterThan(0)
    const t0 = Date.now()
    expect(await control().register(t.name, t.map)).toEqual({ v: 1, status: 'registered', streams: 6 })
    expect(Date.now() - t0).toBeLessThan(1000)
    await restart(t)
    expect(await control().register(t.name, t.map)).toEqual({ v: 1, status: 'registered', streams: 6 })
    expect(await state()).toEqual(before)
    await sleep(500) // past the ledger's drain
    expect(await changes()).toEqual(logged)
  })

  it('a raised spread: the new slots are registered before the map is out, and the slots in use are left alone', async () => {
    const t = await tenant(8, 2)
    await control().register(t.name, t.map)
    const wider: TenantPool = { ...t.map, spread: 5, epoch: 4 }
    expect(await control().register(t.name, wider)).toEqual({ v: 1, status: 'registered', streams: 15 })
    await setPool(t.name, wider)
    clearCaches() // edge keeps a map a while; its senders get the new one
    const w: T = { ...t, map: wider }
    for (const p of PATHS) for (const shard of shardsFor(p, w)) expect((await attempt(p, w.name, sendersOf(p, w.map, w.name, shard, 1)[0]!, now, w.post)).status, `${p.name} ${shard}`).toBe(p.ok)
  })

  it('while the ledger cannot log, `pending` in time; the shards finish by themselves, with no further call', async () => {
    const t = await tenant(1)
    await breakLedgerLog(ledgerStub(t.name))
    const t0 = Date.now()
    expect(await control().register(t.name, t.map)).toEqual({ v: 1, status: 'pending', streams: 3, registered: 0 })
    expect(Date.now() - t0).toBeLessThan(5500)
    await healLedgerLog(ledgerStub(t.name))
    for (const s of allShards(t)) await registered(t, s, 40_000)
    for (const p of PATHS) expect((await attempt(p, t.name, 's-0', now, t.post)).status, p.name).toBe(p.ok)
  }, 60_000)
})

describe('a stream nobody registered: one retryable refusal, then success, on every path', () => {
  const once = async (t: T, p: WritePath, shard: string, sender: string, at: number) => {
    const before = await stored(t, shard)
    const [refusal, ...rest] = await sendAsTold(t, p, sender, at)
    expect(refusal!.status, refusal!.text).toBe(503)
    expect(refusal!.text).toContain('a new stream is being registered') // and not that something is overloaded
    expect(Number.isInteger(refusal!.retryAfterS)).toBe(true)
    expect(refusal!.retryAfterS).toBeGreaterThanOrEqual(1)
    expect(refusal!.retryAfterS).toBeLessThanOrEqual(2)
    expect(rest.map((o) => o.status)).toEqual([p.ok]) // once
    expect(await stored(t, shard)).toBe(before + 1)
    // The sender's own retry of a request that was stored (a lost answer) stores nothing more.
    expect((await attempt(p, t.name, sender, at, t.post)).status).toBe(p.ok)
    expect(await stored(t, shard)).toBe(before + 1)
  }

  it.each(PATHS)('$name: a new tenant control could not register', async (p) => {
    const t = await tenant(2)
    const shard = shardsFor(p, t)[1]!
    const sender = sendersOf(p, t.map, t.name, shard, 1)[0]!
    const first = await attempt(p, t.name, sender, now, t.post)
    expect(first.status).toBe(503)
    // Nothing of it is anywhere: the refusal stores no row in any shard of the tenant.
    for (const s of allShards(t)) expect(await stored(t, s), s).toBe(0)
    await sleep((first.retryAfterS ?? 1) * 1000)
    expect((await attempt(p, t.name, sender, now, t.post)).status).toBe(p.ok)
    expect(await stored(t, shard)).toBe(1)
  })

  it.each(PATHS)('$name: the shard lost its storage', async (p) => {
    const t = await tenant(2)
    await control().register(t.name, t.map)
    const [a, b] = shardsFor(p, t)
    const [sender, other] = [sendersOf(p, t.map, t.name, a!, 1)[0]!, sendersOf(p, t.map, t.name, b!, 1)[0]!]
    expect((await attempt(p, t.name, sender, now - 60_000, t.post)).status).toBe(p.ok)
    const old = (await describeOf(t, a!))!.incarnation
    await loseStorage(a!)
    await once(t, p, a!, sender, now)
    expect((await describeOf(t, a!))!.incarnation).toBeGreaterThan(old)
    // The tenant's other shard never refused.
    expect((await attempt(p, t.name, other, now, t.post)).status).toBe(p.ok)
  })

  it.each(PATHS)('$name: a tenant of the mode before, writing to a slot it never used', async (p) => {
    const t = await tenant(2)
    await runAs('lazy', allShards(t))
    const [used, unused] = shardsFor(p, t)
    const [sender, other] = [sendersOf(p, t.map, t.name, used!, 1)[0]!, sendersOf(p, t.map, t.name, unused!, 1)[0]!]
    expect((await attempt(p, t.name, sender, now - 60_000, t.post)).status).toBe(p.ok)
    await restart(t) // the switch
    expect((await attempt(p, t.name, sender, now, t.post)).status).toBe(p.ok)
    await once(t, p, unused!, other, now)
  })

  it('a request over two slots, one of them new: refused whole with nothing stored in either, then stored in both', async () => {
    const t = await tenant(2)
    const p = PATHS[0]!
    const [a, b] = shardsFor(p, t)
    await shardStub(a!).ensureStream(t.name)
    await registered(t, a!)
    const key = await makeKey(t.name)
    const series: PrwSeries[] = [a!, b!].map((s) => ({ labels: [['__name__', 'two_slots'], ['instance', sendersOf(p, t.map, t.name, s, 1)[0]!], ['job', 'reg']], samples: [{ ts: now, value: 7 }] }))
    const r = await postWrite(key, series)
    expect(r.status).toBe(503)
    expect([await stored(t, a!), await stored(t, b!)]).toEqual([0, 0])
    await sleep(Number(r.headers.get('Retry-After')) * 1000)
    expect((await postWrite(key, series)).status).toBe(204)
    expect([await stored(t, a!), await stored(t, b!)]).toEqual([1, 1])
  })
})

/**
 * What the mode before leaves in storage, per stream. None of these is a stream that holds nothing:
 * such a one is a slot never used (above).
 */
describe('tenants of the mode before (`lazy`): no stream that holds rows is ever refused or stuck', () => {
  /** Write one request of `path` to its shard in the present mode; it must be stored at the first attempt. */
  let tick = 0
  const writeNow = async (t: T, p: WritePath, shard: string, why: string) => {
    const before = await stored(t, shard)
    const o = await attempt(p, t.name, sendersOf(p, t.map, t.name, shard, 1)[0]!, now + ++tick, t.post)
    expect(o.status, `${why}: ${p.name} ${o.text}`).toBe(p.ok)
    expect(await stored(t, shard), `${why}: ${p.name}`).toBe(before + 1)
  }
  const flush = async (t: T, shard: string) => {
    await shardStub(shard).seal(t.name)
    expect((await flushSettled(env as never, engine, t.name, shard)).status).toBe('ok')
  }
  /** One path per signal, and what its stream went through before the switch. */
  const HISTORIES: [string, (t: T, p: WritePath, shard: string) => Promise<void>][] = [
    ['written, never flushed: its ledger has never heard of it', async (t, p, s) => {
      await writeNow(t, p, s, 'lazy')
      expect((await ledgerStub(t.name).loggedWatermarks()).map((w) => w.shard)).not.toContain(s)
    }],
    ['flushed: its ledger knows it from its first unit, the shard was never told', async (t, p, s) => {
      await writeNow(t, p, s, 'lazy')
      await flush(t, s)
      await writeNow(t, p, s, 'lazy')
    }],
    ['flushed and discarded: it holds no payload any more', async (t, p, s) => {
      await shardStub(s).configure({ retainRecordedMs: 0, fingerprintTtlMs: 0 })
      await writeNow(t, p, s, 'lazy')
      await flush(t, s)
      await runInDurableObject(shardStub(s), (i: Shard) => i.alarm())
      expect(await runInDurableObject(shardStub(s), (_i, st) => st.storage.sql.exec('SELECT COUNT(*) AS n FROM batch').one().n)).toBe(0)
      await shardStub(s).configure({ retainRecordedMs: 60_000, fingerprintTtlMs: 900_000 })
    }],
    ['its first unit admitted but not logged: its ledger cannot write its log', async (t, p, s) => {
      await writeNow(t, p, s, 'lazy')
      await shardStub(s).seal(t.name)
      await breakLedgerLog(ledgerStub(t.name))
      const r = await flushTenant(env as never, engine, t.name, s)
      expect(r.status === 'ok' && r.awaitingLog).toBe(true)
    }],
  ]
  const BY_SIGNAL = [PATHS[0]!, PATHS[2]!, PATHS[3]!]

  it.each(HISTORIES)('%s', async (_why, history) => {
    const t = await tenant(1)
    const shards = BY_SIGNAL.map((p) => [p, shardsFor(p, t)[0]!] as const)
    await runAs('lazy', allShards(t))
    for (const [p, s] of shards) await history(t, p, s)
    for (const [, s] of shards) expect((await describeOf(t, s))!.registered, 'the mode before confirms no stream that is written to').toBe(false)

    // The switch: every object starts again from its storage. The first write is stored, and the
    // stream is confirmed in the background.
    await restart(t)
    for (const [p, s] of shards) await writeNow(t, p, s, 'after the switch')
    for (const [, s] of shards) await registered(t, s, 40_000)

    // A rollback of the switch: the same; and a stream the old mode starts meanwhile.
    await restart(t)
    await runAs('lazy', allShards(t))
    for (const [p, s] of shards) await writeNow(t, p, s, 'after the rollback')
    const late = await tenant(1)
    await runAs('lazy', allShards(late))
    for (const p of BY_SIGNAL) await writeNow(late, p, shardsFor(p, late)[0]!, 'a new tenant during the rollback')

    // And the switch again.
    await restart(t)
    await restart(late)
    for (const [p, s] of shards) await writeNow(t, p, s, 'after the second switch')
    for (const p of BY_SIGNAL) await writeNow(late, p, shardsFor(p, late)[0]!, 'the late tenant after the second switch')
    for (const p of BY_SIGNAL) await registered(late, shardsFor(p, late)[0]!, 40_000)
    for (const [, s] of shards) expect((await describeOf(t, s))!.registered).toBe(true)
  }, 120_000)

  it('its ledger is down at the switch and stays down: the streams that hold rows are written to all the same', async () => {
    const t = await tenant(1)
    await runAs('lazy', allShards(t))
    const p = PATHS[0]!
    const [s] = shardsFor(p, t)
    await writeNow(t, p, s!, 'lazy')
    await restart(t)
    await breakLedgerLog(ledgerStub(t.name))
    for (let i = 0; i < 5; i++) await writeNow(t, p, s!, 'with its ledger down')
    expect((await describeOf(t, s!))!.registered).toBe(false)
  })

  it('a request the shard already stored under the mode before is still known after the switch: stored once', async () => {
    const t = await tenant(1)
    await runAs('lazy', allShards(t))
    for (const p of BY_SIGNAL) expect((await attempt(p, t.name, 's-0', now, t.post)).status).toBe(p.ok)
    await restart(t)
    for (const p of BY_SIGNAL) {
      expect((await attempt(p, t.name, 's-0', now, t.post)).status).toBe(p.ok)
      expect(await stored(t, shardsFor(p, t)[0]!), p.name).toBe(1)
    }
  })
})
