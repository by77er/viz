/**
 * What a tenant's maintenance remembers of merges that failed (design/DECISIONS.md D113, src/failed.ts):
 * the KV key `maint-failed:<tenant>`, written by the run a merge fails in and read by the next one. It is a
 * hint: a record that is lost, unreadable or cannot be written costs one more attempt at the merge, and
 * never stops a run.
 */
import { env } from 'cloudflare:workers'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { EncodedFile } from '../../contracts/engine'
import { RETRY_AFTER_MS } from '../../compact/src/failed'
import { type StackEnv, engine, flushTenant, maintMarkerKey, maintainTenant, noteFlushed } from '../src/index'
import { decodeFailed, encodeFailed, failedMergesKey } from '../src/failed'
import { type Sim, type SimTenant, checkTenant, createSim, ingest, rng, shard } from './sim'

const MIN = 60_000
let sim: Sim
let t: SimTenant
const HOUR = 60 * MIN
const any = rng(11)
// `ingest` spreads the samples over the three hours before a time. Here they all lie in one hour that has
// gone quiet, twenty minutes before its half, so that what is flushed is always enough for a merge.
const r = { ...any, int: (n: number) => (n === 180 ? any.int(20) : any.int(n)) }
const halfPast = Math.floor(Date.now() / HOUR) * HOUR - HOUR / 2
beforeAll(async () => {
  sim = await createSim(1, 12)
  t = sim.tenants[0]!
  for (const s of sim.shards) await shard(s).configure({ sealBytes: 1 << 20, sealAgeMs: 3_600_000 })
})
afterAll(() => sim.restore())

/** `n` more flushed units per shard, and what a flush leaves behind for maintenance (the marker, a message). */
async function flushMore(n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    expect(await ingest(sim, t, r, 12, 2, 0, halfPast)).toBe(204)
    for (const s of sim.shards) {
      await shard(s).seal(t.name)
      expect(await flushTenant(sim.env, engine, t.name, s)).toMatchObject({ status: 'ok' })
    }
  }
  await noteFlushed(sim.env, { tenant: t.name })
}

/** An engine that cannot merge metric samples while `broken`, and counts how often it was asked to. */
function samplesBroken() {
  const e = { broken: true, asked: 0, ...engine, mergeFiles: (table: 'metric_samples' | 'metric_series', inputs: Uint8Array[]): EncodedFile => {
    if (table === 'metric_samples') {
      e.asked++
      if (e.broken) throw new Error('injected: {job="api"} cannot be merged')
    }
    return engine.mergeFiles(table, inputs)
  } }
  return e
}
const OPTS = { compaction: { minL0Files: 2 }, deleteGraceMs: 3_600_000, orphanEveryMs: 86_400_000 }
const stored = () => env.CONFIG.get(failedMergesKey(t.name))

describe('a failing merge between maintenance runs', () => {
  it('is kept in KV, also across a flush; the next run does not pay for it again; it is tried when it is due and then forgotten', async () => {
    const now = Date.now()
    await flushMore(1)
    const e = samplesBroken()
    const first = await maintainTenant(sim.env, e, t.name, { ...OPTS, now })
    expect(first.compaction.steps[0]).toMatchObject({ status: 'error', reason: 'exception', at: 'merge' })
    expect(e.asked).toBe(1)
    const record = await stored()
    expect(decodeFailed(record!)).toMatchObject([{ kind: 'metric', times: 1, at: now, reason: 'exception' }])
    // Nothing of the exception's text, which may quote the tenant's data, is kept.
    expect(record).not.toContain('api')
    // KV forgets it by itself, a day after the merge was due again.
    const listed = (await env.CONFIG.list({ prefix: failedMergesKey(t.name) })).keys[0]!
    expect(listed.expiration! * 1000).toBeGreaterThan(now + RETRY_AFTER_MS[0]! + 23 * 60 * MIN)
    expect(listed.expiration! * 1000).toBeLessThan(now + RETRY_AFTER_MS[0]! + 25 * 60 * MIN)
    // The marker brings the tenant back, and a merge may have left an object behind.
    expect(first.nextDueAt).toBeLessThanOrEqual(now + RETRY_AFTER_MS[0]!)
    expect((await env.CONFIG.getWithMetadata<{ sweep: boolean }>(maintMarkerKey(t.name))).metadata!.sweep).toBe(true)

    // A flush later (it rewrites the marker): nothing is merged that failed; the engine is not asked.
    await noteFlushed(sim.env, { tenant: t.name })
    const second = await maintainTenant(sim.env, e, t.name, { ...OPTS, now: now + MIN })
    expect(second.compaction.steps.map((s) => s.status)).toEqual(['idle'])
    expect(e.asked).toBe(1)
    expect(await stored()).toBe(record)

    // Due, and the engine mended: merged, and nothing is remembered.
    e.broken = false
    const third = await maintainTenant(sim.env, e, t.name, { ...OPTS, now: now + RETRY_AFTER_MS[0]! })
    expect(third.compaction.merged).toBeGreaterThan(0)
    expect(await stored()).toBeNull()
    await checkTenant(sim, t, 3_600_000, 'after the retry')
  })

  it('a record that is gone, of another version or no JSON counts as none: one more attempt, and the run goes on', async () => {
    await flushMore(2)
    const now = Date.now()
    const e = samplesBroken()
    await maintainTenant(sim.env, e, t.name, { ...OPTS, now })
    const record = (await stored())!
    let asked = e.asked
    expect(asked).toBeGreaterThan(0)
    for (const text of [null, 'not JSON', JSON.stringify({ ...JSON.parse(record), v: 2 }), '{"v":1}', 'null']) {
      if (text === null) await env.CONFIG.delete(failedMergesKey(t.name))
      else await env.CONFIG.put(failedMergesKey(t.name), text)
      const run = await maintainTenant(sim.env, e, t.name, { ...OPTS, now })
      expect(run.compaction.steps[0], String(text)).toMatchObject({ status: 'error' })
      expect(e.asked, String(text)).toBe(++asked)
      expect(decodeFailed((await stored())!), String(text)).toHaveLength(1)
    }
  })

  it('KV refusing to read or write the record does not fail the run', async () => {
    const e = samplesBroken()
    const refusing = (what: 'get' | 'put') =>
      ({ ...sim.env, CONFIG: new Proxy(env.CONFIG, { get: (kv, p) => (p === what ? async (k: string, ...a: unknown[]) => { if (k === failedMergesKey(t.name)) throw new Error('KV 429'); return (kv[what] as (...x: unknown[]) => unknown)(k, ...a) } : (Reflect.get(kv, p) as (...a: unknown[]) => unknown).bind(kv)) }) }) as StackEnv
    for (const what of ['get', 'put'] as const) {
      await env.CONFIG.delete(failedMergesKey(t.name))
      const run = await maintainTenant(refusing(what), e, t.name, { ...OPTS, markerRetryMs: 1 })
      expect(run.compaction.steps[0], what).toMatchObject({ status: 'error' })
      expect(run.nextDueAt, what).not.toBeNull()
    }
  })

  it('an entry this release does not understand is left out, the others are kept', () => {
    const good = { kind: 'logs' as const, files: ['0a1b2c3d'], tried: 3, times: 2, at: 5, reason: 'row_count' as const }
    expect(decodeFailed(encodeFailed([good]))).toEqual([good])
    const odd = [{ ...good, kind: 'rollups' }, { ...good, reason: 'later' }, { ...good, files: ['../../x'] }, { ...good, at: 'soon' }, { ...good, times: null }, { ...good, times: 0 }, { ...good, tried: undefined }, null, 7]
    expect(decodeFailed(JSON.stringify({ v: 1, failed: [...odd, good] }))).toEqual([good])
    expect(decodeFailed(JSON.stringify({ failed: [good] }))).toEqual([good]) // `v` absent means 1
  })
})
