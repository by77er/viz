/**
 * What a maintenance batch does when it is delivered again (design/DECISIONS.md D113): the invocation
 * it was in may have been ended by a merge, which no code can catch. So it does one merge in all, of
 * fewer files each time, and a merge that may take long is noted in KV before it starts, so that the
 * runs after it know which one did not come back.
 */
import { createExecutionContext, createMessageBatch, getQueueResult } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_POLICY } from '../../compact/src/compact'
import { GONE_AFTER_MS, RETRY_AFTER_MS, contentHash } from '../../compact/src/failed'
import { DAY_MS, type Sim, type SimTenant, checkTenant, createSim, ingest, rng, shard } from './sim'
import { MAINT_QUEUE_NAME, type MaintOptions, type MaintReport, NOTED_FROM, type StackEnv, consumeMaintBatch, engine, flushTenant, maintainTenant } from '../src/index'
import { decodeFailed, failedMergesKey } from '../src/failed'

let sim: Sim
afterEach(() => sim.restore())

const OPTS = { compaction: { minL0Files: 2 }, deleteGraceMs: 0, orphanGraceMs: 3_600_000, orphanEveryMs: DAY_MS } satisfies MaintOptions

const HOUR = 3_600_000
/** Tenants with a dozen files or more each, all of one hour that has gone quiet, so that a merge takes as many as it may. */
async function tenants(n: number): Promise<SimTenant[]> {
  sim = await createSim(n, 6)
  const any = rng(11)
  // `ingest` spreads the samples over the three hours before a time: here over twenty minutes before half past.
  const r = { ...any, int: (n: number) => (n === 180 ? any.int(20) : any.int(n)) }
  const halfPast = Math.floor(Date.now() / HOUR) * HOUR - HOUR / 2
  for (const s of sim.shards) await shard(s).configure({ sealBytes: 1 << 20, sealAgeMs: 3_600_000 })
  for (const t of sim.tenants) {
    for (let i = 0; i < 12; i++) {
      expect(await ingest(sim, t, r, 6, 2, 0, halfPast)).toBe(204)
      for (const s of sim.shards) {
        await shard(s).seal(t.name)
        expect(await flushTenant(sim.env, engine, t.name, s)).toMatchObject({ status: 'ok' })
      }
    }
  }
  return [...sim.tenants]
}
const batchOf = (list: { t: SimTenant; attempts: number }[]) => createMessageBatch(MAINT_QUEUE_NAME, list.map(({ t, attempts }) => ({ id: t.name, timestamp: new Date(), attempts, body: { v: 1, tenant: t.name } })))
/** The merges of a run, each by how many pairs it took. */
const merges = (r?: MaintReport) => (r?.compaction.steps ?? []).flatMap((s) => (s.status === 'merged' ? [s.job.inputs.length / 2] : []))
const noted = async (t: SimTenant) => {
  const text = await env.CONFIG.get(failedMergesKey(t.name))
  return text === null ? null : [...decodeFailed(text)!.all]
}

/** The buckets, with every read of a whole data file never answered: for the code that runs, the invocation has ended there. */
function endsAtTheFirstMerge(base: StackEnv) {
  let reached: (keys: string) => void
  const ended = new Promise<string>((r) => (reached = r))
  const BUCKET = new Proxy(base.BUCKET, {
    get: (b, p) => (p === 'get' ? (k: string, o?: { range?: unknown }) => (k.endsWith('.parquet') && !o?.range ? (reached(k), new Promise(() => {})) : b.get(k, o as R2GetOptions)) : (Reflect.get(b, p) as (...a: unknown[]) => unknown).bind(b)),
  })
  return { ended, env: { ...base, BUCKET } as StackEnv }
}

describe('a maintenance batch that is delivered again', () => {
  it('does one merge in all, of half the files for each time it was delivered before; the rest is for messages of their own', async () => {
    const [a, b] = await tenants(2)
    // Twice before, for one of them: a quarter of eight, and for the tenant whose message came back.
    const third = batchOf([{ t: a!, attempts: 1 }, { t: b!, attempts: 3 }])
    const out = await consumeMaintBatch(third, sim.env, engine, OPTS)
    expect(out.map((o) => [o.tenant, o.action, merges(o.report), o.report!.more])).toEqual([[b!.name, 'done', [2], true], [a!.name, 'done', [], true]])
    expect((await getQueueResult(third, createExecutionContext())).explicitAcks.sort()).toEqual([a!.name, b!.name].sort())
    // Once before: half of eight.
    const [second] = await consumeMaintBatch(batchOf([{ t: a!, attempts: 2 }]), sim.env, engine, OPTS)
    expect([merges(second!.report), second!.report!.more]).toEqual([[DEFAULT_POLICY.maxInputPairs / 2], true])
    // Never less than two: one file alone is no merge.
    const [late] = await consumeMaintBatch(batchOf([{ t: a!, attempts: 6 }]), sim.env, engine, OPTS)
    expect(merges(late!.report)).toEqual([2])
    // The first delivery of another message: as many as fit, as often as there are any.
    const [fresh] = await consumeMaintBatch(batchOf([{ t: b!, attempts: 1 }]), sim.env, engine, OPTS)
    expect(merges(fresh!.report)[0]).toBe(DEFAULT_POLICY.maxInputPairs)
    expect(fresh!.report!.more).toBe(false)
    for (const t of [a!, b!]) await checkTenant(sim, t, 0, 'delivered again')
  })

  it('a tenant with several messages counts by the one that came back most often', async () => {
    const [a] = await tenants(1)
    const batch = createMessageBatch(MAINT_QUEUE_NAME, [1, 3, 1].map((attempts, i) => ({ id: `m${i}`, timestamp: new Date(), attempts, body: { v: 1, tenant: a!.name } })))
    const [out] = await consumeMaintBatch(batch, sim.env, engine, OPTS)
    expect([merges(out!.report), out!.report!.more]).toEqual([[2], true])
  })

  it('prices what it may merge down with the size: a merge at the full price waits for a message of its own', async () => {
    const [a] = await tenants(1)
    // Half of what a step may cost here is less than the least that any merge is priced at.
    const compaction = { ...OPTS.compaction, maxStepCpuMs: 150 }
    const [out] = await consumeMaintBatch(batchOf([{ t: a!, attempts: 2 }]), sim.env, engine, { ...OPTS, compaction })
    expect([merges(out!.report), out!.report!.more]).toEqual([[], true])
    const [fresh] = await consumeMaintBatch(batchOf([{ t: a!, attempts: 1 }]), sim.env, engine, { ...OPTS, compaction })
    expect(merges(fresh!.report).length).toBeGreaterThan(0)
  })

  it('a merge that ends the invocation is known afterwards: its files rest, then half of them are tried', async () => {
    const [t] = await tenants(1)
    const now = Date.now()
    const w = endsAtTheFirstMerge(sim.env)
    void consumeMaintBatch(batchOf([{ t: t!, attempts: 1 }]), w.env, engine, { ...OPTS, now, notedFromMs: 0 })
    const inputs = await w.ended
    const [note, ...others] = (await noted(t!))!
    expect(others).toEqual([])
    expect(note).toMatchObject({ kind: 'metric', reason: 'started', tried: DEFAULT_POLICY.maxInputPairs, times: 1 })
    expect(note!.at).toBeGreaterThanOrEqual(now)
    expect(note!.files).toContain(contentHash(inputs))

    // Its message comes back at once. The merge may still be running somewhere: its files are left alone, the others are merged.
    const took = (r?: MaintReport) => (r?.compaction.steps ?? []).flatMap((s) => (s.status === 'merged' ? s.job.inputs.map(contentHash) : []))
    const [again] = await consumeMaintBatch(batchOf([{ t: t!, attempts: 2 }]), sim.env, engine, { ...OPTS, now: now + 1000 })
    expect(merges(again!.report)).toHaveLength(1)
    expect(took(again!.report).filter((f) => note!.files.includes(f))).toEqual([])
    expect(await noted(t!)).toEqual([note])

    // Minutes later it is known that it is not coming back.
    const later = await maintainTenant(sim.env, engine, t!.name, { ...OPTS, now: note!.at + GONE_AFTER_MS })
    expect(took(later).filter((f) => note!.files.includes(f))).toEqual([])
    expect(await noted(t!)).toEqual([{ ...note, reason: 'cut_off' }])

    // When its files are due, four of the eight are tried, and then the other four; nothing is noted any more.
    const due = await maintainTenant(sim.env, engine, t!.name, { ...OPTS, now: note!.at + RETRY_AFTER_MS[0]! })
    const retried = due.compaction.steps.flatMap((s) => (s.status === 'merged' && s.job.inputs.some((k) => note!.files.includes(contentHash(k))) ? [s.job.inputs.length / 2] : []))
    expect(retried).toEqual([4, 4])
    expect(await noted(t!)).toBeNull()
    await checkTenant(sim, t!, 0, 'after a merge that never ended')
  })

  it('only a merge that may take long is noted, and any merge of a batch that was delivered before', async () => {
    const [t] = await tenants(1)
    const writes: string[] = []
    const CONFIG = new Proxy(sim.env.CONFIG, {
      get: (k, p) => (p === 'put' || p === 'delete' ? (key: string, ...a: unknown[]) => (key === failedMergesKey(t!.name) && writes.push(p), (k[p] as (...x: unknown[]) => unknown)(key, ...a)) : (Reflect.get(k, p) as (...a: unknown[]) => unknown).bind(k)),
    })
    const [again] = await consumeMaintBatch(batchOf([{ t: t!, attempts: 2 }]), { ...sim.env, CONFIG }, engine, OPTS)
    expect([merges(again!.report).length, writes]).toEqual([1, ['put', 'delete']])
    writes.length = 0
    const [first] = await consumeMaintBatch(batchOf([{ t: t!, attempts: 1 }]), { ...sim.env, CONFIG }, engine, OPTS)
    expect(merges(first!.report).length).toBeGreaterThan(0)
    expect(writes).toEqual([])
  })

  it('which merges may take long: from half of the most that one may be priced at', async () => {
    const [t] = await tenants(1)
    const notes: { at: number }[][] = []
    const slow = new Proxy(sim.env.BUCKET, { get: (b, p) => (p === 'get' ? async (k: string, o?: R2GetOptions) => (o?.range || (await new Promise((r) => setTimeout(r, 30))), b.get(k, o)) : (Reflect.get(b, p) as (...a: unknown[]) => unknown).bind(b)) })
    const CONFIG = new Proxy(sim.env.CONFIG, {
      get: (k, p) => (p === 'put' ? (key: string, v: string, ...a: unknown[]) => (key === failedMergesKey(t!.name) && notes.push([...decodeFailed(v)!.all]), (k.put as (...x: unknown[]) => unknown)(key, v, ...a)) : (Reflect.get(k, p) as (...a: unknown[]) => unknown).bind(k)),
    })
    const w = { ...sim.env, CONFIG, BUCKET: slow } as StackEnv
    // Small merges: each costs little more than the least there is.
    const run = async (maxStepCpuMs: number) => {
      const now = Date.now()
      const r = await maintainTenant(w, engine, t!.name, { ...OPTS, now, maxCompactSteps: 2, compaction: { ...OPTS.compaction, maxInputPairs: 3, maxStepCpuMs } })
      expect(r.compaction.steps.map((s) => s.status === 'merged' && s.job.modelledCpuMs)).toEqual([101, 101])
      return now
    }
    await run(204)
    expect(notes).toEqual([])
    const now = await run(202)
    expect(notes).toHaveLength(2)
    // The second is noted at the time that it starts, not at the run's.
    expect(notes[0]![0]!.at).toBeGreaterThanOrEqual(now)
    expect(notes[1]![0]!.at - notes[0]![0]!.at).toBeGreaterThanOrEqual(30)
    expect(DEFAULT_POLICY.maxStepCpuMs * NOTED_FROM).toBe(4_000)
  })
})
