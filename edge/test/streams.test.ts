import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { TENANT_STREAMS_CALLERS, TENANT_STREAMS_ENTRYPOINT, TENANT_STREAMS_MAX_SLOTS, TENANT_STREAMS_WAIT_MS, type TenantPool, type TenantStreamsResult } from '../../contracts/ingest'
import type { PoolMap } from '../../shard/src/pool'
import * as main from '../src/index'
import { clearCaches } from '../src/index'
import { type StreamsEnv, registerStreams, streamShards } from '../src/streams'
import { DEFAULT_MAP, call, makeKey, newTenant, postWrite, setPool } from './helpers'
import { SIGNALS_ON, logsProto, tracesProto } from './otelhelpers'

/**
 * `TenantStreams` (contracts/ingest.ts, D111): the entrypoint that registers a tenant's streams
 * before its senders write. Here its own rules, against shards that are stand-ins (this script has
 * no ledger, so a real shard never answers `registered`): who may call, what it accepts, which
 * shards it asks, how it waits. With real shards and ledgers: stack/test/registration.test.ts.
 */

/** Stand-in shards: `answer` decides what the nth `ensureStream` of a shard does. */
function shards(answer: (shard: string, nth: number) => boolean | Promise<boolean> | Error) {
  const calls: { shard: string; tenant: string }[] = []
  const nth = new Map<string, number>()
  let inFlight = 0
  let most = 0
  const ns = {
    idFromName: (name: string) => name,
    get: (shard: string) => ({
      ensureStream: async (tenant: string) => {
        calls.push({ shard, tenant })
        const n = (nth.get(shard) ?? 0) + 1
        nth.set(shard, n)
        most = Math.max(most, ++inFlight)
        try {
          const a = await answer(shard, n)
          if (a instanceof Error) throw a
          return { incarnation: 1, registered: a }
        } finally {
          inFlight--
        }
      },
    }),
  }
  return { calls, nth, most: () => most, env: { SHARD: ns as unknown as StreamsEnv['SHARD'], DEFAULT_POOL: env.DEFAULT_POOL } satisfies StreamsEnv }
}
const later = (ms: number, v: boolean) => new Promise<boolean>((r) => setTimeout(() => r(v), ms))
const map = (over: Partial<PoolMap> = {}): PoolMap => ({ pool: 'streams/p', slots: 8, spread: 3, epoch: 1, ...over })
const reg = (e: StreamsEnv, tenant: unknown, pool: unknown, waitMs?: number): Promise<TenantStreamsResult> => registerStreams(e, 'viz-control', tenant, pool, waitMs)

describe('TenantStreams.register (contracts/ingest.ts)', () => {
  it('the ingest script exports the entrypoint the contract names, and only control is an allowed caller', () => {
    expect(TENANT_STREAMS_ENTRYPOINT in main).toBe(true)
    expect([...TENANT_STREAMS_CALLERS]).toEqual(['viz-control'])
  })

  it('refuses a binding that does not name control, and asks no shard', async () => {
    const t = newTenant('st')
    expect(await env.RULER_STREAMS.register(t, null)).toMatchObject({ v: 1, status: 'refused', reason: 'unauthorized' })
    expect(await env.BARE_STREAMS.register(t, null)).toMatchObject({ v: 1, status: 'refused', reason: 'unauthorized' })
    const s = shards(() => true)
    for (const caller of [undefined, null, '', 'viz-ruler', 'viz-mcp', ['viz-control']]) expect(await registerStreams(s.env, caller, t, null)).toMatchObject({ status: 'refused', reason: 'unauthorized' })
    expect(s.calls).toEqual([])
  })

  it('refuses a tenant or a map edge would not route with, and a map of too many slots, and asks no shard', async () => {
    const s = shards(() => true)
    for (const bad of ['', 'a/b', 'x'.repeat(65), 'a b', 42, null, undefined]) expect(await reg(s.env, bad, map()), String(bad)).toMatchObject({ status: 'refused', reason: 'invalid' })
    const maps: [string, unknown][] = [
      ['a derived pool as the base', map({ pool: 'streams/p/traces' })],
      ['a pool name outside the contract', map({ pool: 'streams_p' })],
      ['no slots', map({ slots: 0 })],
      ['no spread', map({ spread: 0 })],
      ['fractional slots', map({ slots: 1.5 })],
      ['a newer version', { ...map(), v: 2 }],
      ['not a map', 'streams/p'],
      ['nothing', undefined],
      ['more slots for one tenant than a call may ask', map({ slots: 200, spread: TENANT_STREAMS_MAX_SLOTS + 1 })],
      ['more slots than a call may ask, no shuffling', map({ slots: TENANT_STREAMS_MAX_SLOTS + 1, spread: 1000 })],
    ]
    for (const [why, m] of maps) expect(await reg(s.env, 'acme', m), why).toMatchObject({ status: 'refused', reason: 'invalid' })
    for (const DEFAULT_POOL of [undefined, '', 'not json', '{"pool":"x_y","slots":1,"spread":1,"epoch":1}', '{"v":2,"pool":"x","slots":1,"spread":1,"epoch":1}'])
      expect(await reg({ ...s.env, DEFAULT_POOL }, 'acme', null), String(DEFAULT_POOL)).toMatchObject({ status: 'refused', reason: 'unavailable' })
    expect(s.calls).toEqual([])
    // The most a call may ask: every slot of it, for three signals.
    expect(await reg(s.env, 'acme', map({ slots: 200, spread: TENANT_STREAMS_MAX_SLOTS }))).toEqual({ v: 1, status: 'registered', streams: 3 * TENANT_STREAMS_MAX_SLOTS })
  })

  it('asks once per slot of the tenant for metrics, traces and logs, whether or not this deployment accepts them; no map: the shared pool', async () => {
    const own = shards(() => true)
    expect(await reg(own.env, 'acme', { pool: 'tenant/acme', slots: 2, spread: 2, epoch: 7 } satisfies TenantPool)).toEqual({ v: 1, status: 'registered', streams: 6 })
    expect(own.calls.map((c) => c.shard).sort()).toEqual(['tenant/acme/0', 'tenant/acme/1', 'tenant/acme/logs/0', 'tenant/acme/logs/1', 'tenant/acme/traces/0', 'tenant/acme/traces/1'])
    expect(new Set(own.calls.map((c) => c.tenant))).toEqual(new Set(['acme']))
    const shared = shards(() => true)
    expect(await reg(shared.env, 'acme', null)).toEqual({ v: 1, status: 'registered', streams: 6 })
    expect(shared.calls.map((c) => c.shard).sort()).toEqual(streamShards(DEFAULT_MAP, 'acme').sort())
    // A pool whose derived names are too long has no trace or log shards (edge refuses those signals): its metrics are still registered.
    const long = shards(() => true)
    expect(await reg(long.env, 'acme', map({ pool: 'p'.repeat(120), slots: 1, spread: 1 }))).toEqual({ v: 1, status: 'registered', streams: 1 })
  })

  it('the shards it asks are exactly those edge sends the tenant\'s writes to, for each signal', async () => {
    for (let i = 0; i < 6; i++) {
      const t = newTenant('st')
      const m = map({ pool: `streams/${t}`, slots: 2 + i, spread: 1 + (i % 4) })
      await setPool(t, m)
      clearCaches()
      const key = await makeKey(t)
      const reached = new Set<string>()
      const real = env.SHARD
      const SHARD = { idFromName: (n: string) => (reached.add(n), real.idFromName(n)), get: (id: DurableObjectId) => real.get(id) } as unknown as typeof real
      const now = Date.now()
      const ns = BigInt(now) * 1_000_000n
      // Enough senders that every slot of the tenant gets some.
      const jobs = Array.from({ length: 60 }, (_, j) => `job-${j}`)
      const w = await postWrite(key, jobs.map((job) => ({ labels: [['__name__', 'up'], ['job', job]] as [string, string][], samples: [{ ts: now, value: 1 }] })), { env: { SHARD } })
      expect(w.status).toBe(204)
      const post = (path: string, body: Uint8Array<ArrayBuffer>) =>
        call(path, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-protobuf' }, body, env: { ...SIGNALS_ON, SHARD } })
      const id = (n: number, len: number) => Uint8Array.from({ length: len }, (_, b) => (b === len - 1 ? n + 1 : 7))
      const attrs = (job: string) => [['service.name', { s: job }]] as [string, { s: string }][]
      const spans = jobs.map((job, j) => ({ attrs: attrs(job), scopes: [{ spans: [{ traceId: id(j, 16), spanId: id(j, 8), name: 'op', start: ns, end: ns }] }] }))
      expect((await post('/v1/traces', tracesProto(spans))).status).toBe(200)
      const logs = jobs.map((job) => ({ attrs: attrs(job), scopes: [{ logs: [{ time: ns, body: { s: 'line' } }] }] }))
      expect((await post('/v1/logs', logsProto(logs))).status).toBe(200)
      expect([...reached].sort(), JSON.stringify(m)).toEqual(streamShards(m, t).sort())
    }
  })

  it('asks the shards still waiting again, and only those, until every one is registered', async () => {
    const names = streamShards(map(), 'acme')
    const slow = new Set([names[1]!, names[5]!])
    const s = shards((shard, n) => (slow.has(shard) ? n >= 3 : n >= 2))
    expect(await reg(s.env, 'acme', map())).toEqual({ v: 1, status: 'registered', streams: 9 })
    for (const name of names) expect(s.nth.get(name), name).toBe(slow.has(name) ? 3 : 2)
  })

  it('holds at most six calls at once', async () => {
    const s = shards(() => later(5, true))
    expect(await reg(s.env, 'acme', map({ slots: 20, spread: 20 }))).toEqual({ v: 1, status: 'registered', streams: 60 })
    expect(s.most()).toBe(6)
  })

  it('answers in time whatever the shards do: one that hangs, one that fails, one that is never registered are `pending`; the others are registered', async () => {
    const [hangs, fails, never] = streamShards(map(), 'acme')
    // Three seconds: longer than the call may take, shorter than the test may, so that waiting for it fails an expectation and not the test's own time limit.
    const s = shards((shard) => (shard === hangs ? later(3_000, true) : shard === fails ? new Error('internal error') : shard !== never))
    const t0 = Date.now()
    expect(await reg(s.env, 'acme', map(), 700)).toEqual({ v: 1, status: 'pending', streams: 9, registered: 6 })
    expect(Date.now() - t0).toBeLessThan(1500)
    expect(s.nth.get(fails!)).toBeGreaterThan(0)
  })

  it('a shard there was no time to ask is not counted as registered: six that hang take every call, and three more wait', async () => {
    const m = map({ spread: 3 })
    const t = newTenant('st')
    const all = streamShards(m, t)
    expect(all).toHaveLength(9)
    const s = shards((shard) => (all.indexOf(shard) < 6 ? new Promise<boolean>(() => {}) : later(20, true)))
    expect(await reg(s.env, t, m, 300)).toEqual({ v: 1, status: 'pending', streams: 9, registered: 0 })
  })

  it('a shard namespace that throws, and an answer that is not the contract\'s, are `pending`, never an error and never `registered`', async () => {
    const throwing = { SHARD: { idFromName: () => { throw new Error('no such namespace') } } as unknown as StreamsEnv['SHARD'], DEFAULT_POOL: env.DEFAULT_POOL }
    expect(await reg(throwing, 'acme', map(), 100)).toEqual({ v: 1, status: 'pending', streams: 9, registered: 0 })
    for (const odd of [undefined, null, {}, { registered: 'yes' }, 1]) {
      const SHARD = { idFromName: (n: string) => n, get: () => ({ ensureStream: async () => odd }) } as unknown as StreamsEnv['SHARD']
      expect(await reg({ SHARD, DEFAULT_POOL: env.DEFAULT_POOL }, 'acme', map(), 100), JSON.stringify(odd)).toEqual({ v: 1, status: 'pending', streams: 9, registered: 0 })
    }
  })

  it('over the binding, with real shards that have no ledger to register with: `pending` within the contract\'s time, and no shard holds a stream', async () => {
    const t = newTenant('st')
    const m = map({ pool: `streams/${t}`, slots: 1, spread: 1 })
    const t0 = Date.now()
    const r = await env.CONTROL_STREAMS.register(t, m)
    expect(r).toMatchObject({ v: 1, status: 'pending', streams: 3, registered: 0 })
    expect(Date.now() - t0).toBeLessThan(TENANT_STREAMS_WAIT_MS + 1000)
    expect(await env.SHARD.get(env.SHARD.idFromName(`${m.pool}/0`)).describe(t)).toBeNull()
  })
})
