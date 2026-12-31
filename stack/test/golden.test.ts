/**
 * Golden formats (contracts/COMPATIBILITY.md §3, §8): what the maintenance code writes that
 * another release reads, produced by the real code; times replaced by a placeholder after their
 * shape is checked. Each file is `test/golden/formats/<format>.v<N>.json`, N = `FORMATS[...]`
 * in `src/formats.ts`. Also the readers: a marker or message of an unknown version is not acted on.
 */
import { createExecutionContext, createMessageBatch, getQueueResult } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { FORMATS } from '../src/formats'
import { MAINT_QUEUE_NAME, type MaintMessage, type StackEnv, consumeMaintBatch, engine, enqueueDue, flushTenant, maintMarkerKey, maintainTenant, noteFlushed } from '../src/index'
import { FailedMerges } from '../../compact/src/failed'
import { decodeFailed, encodeFailed } from '../src/failed'
import { expectGolden, goldenDir } from './golden'
import { DAY_MS, createSim, ingest, ledger, rng, shard } from './sim'

type Format = keyof typeof FORMATS
const file = (f: Format) => `formats/${f}.v${FORMATS[f]}.json`

function recording() {
  const sent: MaintMessage[] = []
  const MAINT_QUEUE = { send: async (b: MaintMessage) => void sent.push(b), sendBatch: async (bs: { body: MaintMessage }[]) => void sent.push(...bs.map((b) => b.body)) } as unknown as Queue<MaintMessage>
  return { sent, env: { ...(env as unknown as StackEnv), MAINT_QUEUE } }
}
const scrubMs = (m: Record<string, unknown>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, (k === 'due' || k === 'orphansAt') && typeof v === 'number' ? '<ms>' : v]))

describe('golden formats: every format this component writes has a golden file for its current version', () => {
  it('no format is missing a file, and no file claims a version the code does not', () => {
    const files = goldenDir('formats')
    for (const f of Object.keys(FORMATS) as Format[]) {
      expect(files[`${f}.v${FORMATS[f]}.json`], `test/golden/${file(f)}`).toMatchObject({ format: f, version: FORMATS[f] })
    }
    for (const [name, g] of Object.entries(files)) {
      const { format, version } = g as { format: Format; version: number }
      expect(name).toBe(`${format}.v${version}.json`)
      expect(version, `${name} is newer than the code's ${format}`).toBeLessThanOrEqual(FORMATS[format])
    }
  })

  it('queue.maint and kv.maint-marker: what a flush, the cron and a maintenance run write', async () => {
    const tenant = `golden-m-${Date.now().toString(36)}`
    const q = recording()
    await noteFlushed(q.env, { tenant })
    const afterFlush = (await env.CONFIG.getWithMetadata<Record<string, unknown>>(maintMarkerKey(tenant))).metadata!
    await enqueueDue(q.env, Date.now() + 1000)
    // A run on a tenant with no data and an unreadable retention record: the marker says so.
    await env.CONFIG.put(`retention:${tenant}`, '{"metric_samples_days": 365,}')
    await maintainTenant(q.env, engine, tenant, { orphanEveryMs: 0 })
    const afterRefusal = (await env.CONFIG.getWithMetadata<Record<string, unknown>>(maintMarkerKey(tenant))).metadata!
    for (const m of [afterFlush, afterRefusal]) for (const k of ['due', 'orphansAt']) expect(m[k]).toBeGreaterThan(1.7e12)
    expectGolden(file('queue.maint'), { format: 'queue.maint', version: FORMATS['queue.maint'], afterFlush: JSON.stringify(q.sent[0]).replace(tenant, '<tenant>'), fromCron: JSON.stringify(q.sent[1]).replace(tenant, '<tenant>') })
    expectGolden(file('kv.maint-marker'), { format: 'kv.maint-marker', version: FORMATS['kv.maint-marker'], afterFlush: JSON.stringify(scrubMs(afterFlush)), afterRefusal: JSON.stringify(scrubMs(afterRefusal)) })
    await env.CONFIG.delete(`retention:${tenant}`)
    await env.CONFIG.delete(maintMarkerKey(tenant))
  })

  it('kv.maint-failed: the failed merges of a tenant, and their reader', () => {
    const failed = [
      { kind: 'metric' as const, files: ['0a1b2c3d', '4e5f6071'], tried: 4, times: 1, at: 1_766_541_600_000, reason: 'exception' as const },
      { kind: 'spans' as const, files: ['deadbeef'], tried: 1, times: 4, at: 1_766_628_000_000, reason: 'row_count' as const },
    ]
    const rows = [{ kind: 'metric' as const, failures: 1, at: 1_766_541_600_000, newest: true }, { kind: 'spans' as const, failures: 9, at: 1_766_628_000_000, newest: false }]
    const aside = [{ kind: 'spans' as const, files: ['8a9b0c1d', '2e3f4051'], due: 1_766_714_400_000 }]
    const value = encodeFailed(new FailedMerges(failed, rows, aside))
    expectGolden(file('kv.maint-failed'), { format: 'kv.maint-failed', version: FORMATS['kv.maint-failed'], value })
    expect([decodeFailed(value)!.all, decodeFailed(value)!.inARow, decodeFailed(value)!.aside]).toEqual([failed, rows, aside])
    // A hint of another version is no hint: nothing is known to fail (contracts/COMPATIBILITY.md §3.2, the safe direction).
    expect(decodeFailed(value.replace('"v":1', '"v":2'))).toBeNull()
  })

  it('reader: a marker of an unknown version is not acted on, not overwritten, and refuses the run', async () => {
    const tenant = `golden-u-${Date.now().toString(36)}`
    const newer = { v: 2, due: 0, orphansAt: 0, sweep: true, somethingNew: 1 }
    await env.CONFIG.put(maintMarkerKey(tenant), '1', { metadata: newer })
    const q = recording()
    const due = await enqueueDue(q.env)
    expect(due.unsupported).toContain(tenant)
    expect(due.enqueued).not.toContain(tenant)
    await noteFlushed(q.env, { tenant })
    expect(q.sent).toEqual([{ v: 1, tenant, wrote: true }])
    expect((await env.CONFIG.getWithMetadata(maintMarkerKey(tenant))).metadata).toEqual(newer)
    await expect(maintainTenant(q.env, engine, tenant)).rejects.toThrow(/version 2/)
    expect((await env.CONFIG.getWithMetadata(maintMarkerKey(tenant))).metadata).toEqual(newer)
    // Every message of the tenant in that run's batch is retried, not acknowledged or dead-lettered: nothing was done for any.
    const batch = createMessageBatch(MAINT_QUEUE_NAME, ['g', 'h', 'i'].map((id, i) => ({ id, timestamp: new Date(0), attempts: 1 + i, body: { v: 1, tenant } })))
    const ctx = createExecutionContext()
    const out = await consumeMaintBatch(batch, q.env, engine)
    expect(out[0]).toMatchObject({ action: 'again', why: expect.stringContaining('version 2') })
    expect((await getQueueResult(batch, ctx)).retryMessages.map((m) => m.msgId)).toEqual(['g', 'h', 'i'])
    await env.CONFIG.delete(maintMarkerKey(tenant))
  })

  it('reader: nor does such a run merge what there is to merge', async () => {
    const sim = await createSim(1, 6)
    try {
      const t = sim.tenants[0]!
      for (const s of sim.shards) await shard(s).configure({ sealBytes: 1 << 20, sealAgeMs: 3_600_000 })
      for (let i = 0; i < 6; i++) {
        expect(await ingest(sim, t, rng(i), 6, 2, 0)).toBe(204)
        for (const s of sim.shards) {
          await shard(s).seal(t.name)
          expect(await flushTenant(sim.env, engine, t.name, s)).toMatchObject({ status: 'ok' })
        }
      }
      const live = async () => (await ledger(t).plan({ table: 'metric_samples', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })).files.map((f) => f.key).sort()
      const before = await live()
      expect(before.length).toBeGreaterThan(2)
      const consume = () => consumeMaintBatch(createMessageBatch(MAINT_QUEUE_NAME, [{ id: 'g', timestamp: new Date(0), attempts: 1, body: { v: 1, tenant: t.name } }]), sim.env, engine, { compaction: { closeAfterMs: -DAY_MS } })
      const newer = { v: 2, due: 0 }
      await env.CONFIG.put(maintMarkerKey(t.name), '1', { metadata: newer })
      expect(await consume()).toMatchObject([{ action: 'again', why: expect.stringContaining('version 2') }])
      expect(await live()).toEqual(before)
      expect((await env.CONFIG.getWithMetadata(maintMarkerKey(t.name))).metadata).toEqual(newer)
      // With a marker that it can read, the same message merges them.
      await env.CONFIG.delete(maintMarkerKey(t.name))
      expect(await consume()).toMatchObject([{ action: 'done' }])
      expect((await live()).length).toBeLessThan(before.length)
    } finally {
      sim.restore()
    }
  })
})
