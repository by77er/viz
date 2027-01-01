/**
 * In a maintenance batch the merges come last (design/DECISIONS.md D113). A merge can end the whole
 * invocation at its CPU limit, which no code can catch, so by the time the first one starts every
 * tenant of the batch has had its expiry, its deletions, its orphan sweep and its nudge to the publisher.
 */
import { createExecutionContext, createMessageBatch, getQueueResult } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it } from 'vitest'
import { DAY_MS, type Sim, type SimTenant, checkTenant, createSim, ingest, ledger, rng, shard } from './sim'
import { MAINT_QUEUE_NAME, type MaintOptions, type StackEnv, consumeMaintBatch, engine, flushTenant, maintMarkerKey, maintainTenant } from '../src/index'

let sim: Sim
afterEach(() => sim.restore())

// Every day counts as closed: an open day's files are merged by the hour of their newest row, and the clock would decide which.
const OPTS = { compaction: { closeAfterMs: -DAY_MS }, deleteGraceMs: 0, orphanGraceMs: 3_600_000, orphanEveryMs: DAY_MS } satisfies MaintOptions
const markerOf = async (t: SimTenant) => (await env.CONFIG.getWithMetadata<{ due: number; orphansAt: number; sweep: boolean }>(maintMarkerKey(t.name))).metadata

/** Tenants that each have inputs of an earlier merge to delete, fresh files to merge, and an orphan sweep due. */
async function tenants(n: number): Promise<{ t: SimTenant; doomed: string[] }[]> {
  sim = await createSim(n, 6)
  const r = rng(5)
  for (const s of sim.shards) await shard(s).configure({ sealBytes: 1 << 20, sealAgeMs: 3_600_000 })
  const flush = async (t: SimTenant) => {
    for (let i = 0; i < 3; i++) {
      expect(await ingest(sim, t, r, 6, 2, 0)).toBe(204)
      for (const s of sim.shards) {
        await shard(s).seal(t.name)
        expect(await flushTenant(sim.env, engine, t.name, s)).toMatchObject({ status: 'ok' })
      }
    }
  }
  const out = []
  for (const t of sim.tenants) {
    await flush(t)
    expect((await maintainTenant(sim.env, engine, t.name, OPTS)).compaction.merged).toBeGreaterThan(0)
    await flush(t)
    await ledger(t).drain()
    const doomed = (await ledger(t).deletable({ minAgeMs: 0, limit: 1000 })).tombstones.map((x) => x.key)
    expect(doomed.length).toBeGreaterThan(0)
    await env.CONFIG.put(maintMarkerKey(t.name), '1', { metadata: { v: 1, due: 1, orphansAt: 1, sweep: true } })
    out.push({ t, doomed })
  }
  return out
}

/** The environment with a publisher that releases everything, and a note of what was deleted, listed and told, in order. */
function watched(base: StackEnv) {
  const did: string[] = []
  const BUCKET = new Proxy(base.BUCKET, {
    get: (b, p) => {
      if (p === 'delete') return async (keys: string | string[]) => (did.push(...[keys].flat().map((k) => `delete ${k}`)), b.delete(keys))
      if (p === 'list') return async (o: R2ListOptions) => (did.push(`list ${o.prefix}`), b.list(o))
      return (Reflect.get(b, p) as (...a: unknown[]) => unknown).bind(b)
    },
  })
  const PUBLISHER = {
    idFromName: (name: string) => name as unknown as DurableObjectId,
    get: () => ({
      notify: async (names: string[]) => void did.push(...names.map((x) => `tell ${x}`)),
      safeToDelete: async (name: string) => (await env.LEDGER.get(env.LEDGER.idFromName(name)).deletable({ minAgeMs: 0, limit: 10_000 })).tombstones.map((x) => x.key),
      acknowledgeDeleted: async () => undefined,
    }),
  }
  return { did, env: { ...base, BUCKET, PUBLISHER } as unknown as StackEnv }
}

const batchOf = (list: SimTenant[], attempts = 1) => createMessageBatch(MAINT_QUEUE_NAME, list.map((t) => ({ id: t.name, timestamp: new Date(), attempts, body: { v: 1, tenant: t.name } })))
const isDataFile = (key: string) => key.endsWith('.parquet')

describe('the merges of a maintenance batch come last', () => {
  it('an invocation that ends inside the first merge has deleted, swept and told the publisher for every tenant; delivered again, it merges', async () => {
    const all = await tenants(3)
    const w = watched(sim.env)
    // The first merge reads its inputs: there the invocation ends, for all the code that runs in it can tell.
    let reached: () => void
    const started = new Promise<void>((r) => (reached = r))
    const BUCKET = new Proxy(w.env.BUCKET, { get: (b, p) => (p === 'get' ? (k: string, ...a: unknown[]) => (isDataFile(k) ? (reached(), new Promise(() => {})) : (b.get as (...x: unknown[]) => unknown)(k, ...a)) : Reflect.get(b, p)) })
    const batch = batchOf(all.map((x) => x.t))
    let ended = false
    void consumeMaintBatch(batch, { ...w.env, BUCKET }, engine, OPTS).then(() => (ended = true))
    await started
    for (const { t, doomed } of all) {
      expect(w.did.filter((d) => doomed.some((k) => d === `delete ${k}`)), t.name).toHaveLength(doomed.length)
      expect(w.did.filter((d) => d.startsWith('list ') && d.includes(t.name)).length, t.name).toBeGreaterThan(0)
      expect(w.did.filter((d) => d === `tell ${t.name}`), t.name).toHaveLength(1)
      for (const k of doomed) expect(await env.BUCKET.head(k), k).toBeNull()
    }
    // Nothing is acknowledged, and every tenant is as due as it was: the messages come back, or the cron does.
    expect(ended).toBe(false)
    expect(await getQueueResult(batch, createExecutionContext())).toMatchObject({ explicitAcks: [], retryMessages: [] })
    for (const { t } of all) expect(await markerOf(t)).toMatchObject({ due: 1, sweep: true })

    const again = batchOf(all.map((x) => x.t), 2)
    const out = await consumeMaintBatch(again, w.env, engine, OPTS)
    expect(out.map((o) => o.action)).toEqual(['done', 'done', 'done'])
    expect(out.reduce((n, o) => n + o.report!.compaction.merged, 0)).toBeGreaterThan(0)
    for (const { t } of all) await checkTenant(sim, t, 0, 'delivered again')
  })

  it('a run that cannot plan its merges fails after the rest of it, and holds up no other tenant', async () => {
    const all = await tenants(2)
    const w = watched(sim.env)
    const [a, b] = all
    const LEDGER = new Proxy(sim.env.LEDGER, {
      get: (ns, p) => (p !== 'get' ? (Reflect.get(ns, p) as (...x: unknown[]) => unknown).bind(ns) : (id: DurableObjectId) => {
        const stub = ns.get(id)
        if (!id.equals(ns.idFromName(a!.t.name))) return stub
        return new Proxy(stub, { get: (s, q) => (q === 'then' ? undefined : q === 'plan' ? async () => { throw new Error('injected: no plan') } : (...x: unknown[]) => (s as unknown as Record<string | symbol, (...y: unknown[]) => unknown>)[q]!(...x)) })
      }),
    })
    const batch = batchOf([a!.t, b!.t])
    const out = await consumeMaintBatch(batch, { ...w.env, LEDGER } as StackEnv, engine, OPTS)
    expect(out).toMatchObject([{ action: 'again', why: 'injected: no plan' }, { action: 'done' }])
    expect(out[1]!.report!.compaction.merged).toBeGreaterThan(0)
    const result = await getQueueResult(batch, createExecutionContext())
    expect([result.retryMessages.map((m) => m.msgId), result.explicitAcks]).toEqual([[a!.t.name], [b!.t.name]])
    for (const { t, doomed } of all) {
      for (const k of doomed) expect(await env.BUCKET.head(k), k).toBeNull()
      expect(w.did).toContain(`tell ${t.name}`)
    }
  })

  it('merges do not wait for a first half that fails: its message comes back for it, and the marker says that objects may be left', async () => {
    const [a] = await tenants(1)
    await env.CONFIG.put(maintMarkerKey(a!.t.name), '1', { metadata: { v: 1, due: 1, orphansAt: 1, sweep: false } })
    const w = watched(sim.env)
    const before = (await ledger(a!.t).plan({ table: 'metric_samples', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })).files.length
    const batch = createMessageBatch(MAINT_QUEUE_NAME, [{ id: 'm', timestamp: new Date(), attempts: 1, body: { v: 1, tenant: a!.t.name, wrote: true } }])
    const BUCKET = new Proxy(w.env.BUCKET, { get: (b, p) => (p === 'list' ? async () => { throw new Error('injected: R2 list failed') } : Reflect.get(b, p)) })
    const out = await consumeMaintBatch(batch, { ...w.env, BUCKET }, engine, OPTS)
    expect(out).toEqual([{ tenant: a!.t.name, action: 'again', why: 'injected: R2 list failed', fault: { error: 'Error', at: expect.any(String) } }])
    expect((await getQueueResult(batch, createExecutionContext())).retryMessages.map((m) => m.msgId)).toEqual(['m'])
    expect((await ledger(a!.t).plan({ table: 'metric_samples', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })).files.length).toBeLessThan(before)
    expect(await markerOf(a!.t)).toMatchObject({ due: 1, sweep: true })
  })

  it('a run that merged tells the publisher again and is due when what it replaced may be deleted; one that did not does neither', async () => {
    const [a] = await tenants(1)
    const w = watched(sim.env)
    const told = () => w.did.filter((d) => d === `tell ${a!.t.name}`).length
    const merged = await maintainTenant(w.env, engine, a!.t.name, OPTS)
    expect(merged.compaction.merged).toBeGreaterThan(0)
    expect(told()).toBe(2)
    // Everything that waited before the merges is deleted, so only what they replaced is left to come back for: a minute, the least grace.
    expect(merged.purged.waiting).toBe(0)
    expect(merged.nextDueAt! - Date.now()).toBeLessThanOrEqual(60_000)
    const idle = await maintainTenant(w.env, engine, a!.t.name, OPTS)
    expect(idle.compaction.merged).toBe(0)
    expect(told()).toBe(3)
  })

  it('what the merges of a run wrote is looked at by one more orphan sweep, which came before them in the run', async () => {
    const [a] = await tenants(1)
    const run = () => maintainTenant(sim.env, engine, a!.t.name, { ...OPTS, orphanEveryMs: 0 })
    const merged = await run()
    expect([merged.compaction.merged > 0, merged.orphans !== null]).toEqual([true, true])
    expect(await markerOf(a!.t)).toMatchObject({ sweep: true })
    const next = await run()
    expect([next.compaction.merged > 0, next.orphans !== null]).toEqual([false, true])
    expect(await markerOf(a!.t)).toMatchObject({ sweep: false })
    expect((await run()).orphans).toBeNull()
  })
})
