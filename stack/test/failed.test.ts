/**
 * What a tenant's maintenance remembers of merges that failed (design/DECISIONS.md D113, src/failed.ts):
 * the KV key `maint-failed:<tenant>`, written by the run a merge fails in and read by the next one. It is a
 * hint: a record that is lost, unreadable or cannot be written costs one more attempt at the merge, and
 * never stops a run.
 */
import { env } from 'cloudflare:workers'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { EncodedFile } from '../../contracts/engine'
import { FailedMerges, GONE_AFTER_MS, RETRY_AFTER_MS } from '../../compact/src/failed'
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
afterEach(() => void vi.restoreAllMocks())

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

/** Nothing is known to fail and all that was flushed is merged; then `n` more flushes, few enough for one merge. */
async function freshly(n: number): Promise<void> {
  await env.CONFIG.delete(failedMergesKey(t.name))
  await maintainTenant(sim.env, engine, t.name, { ...OPTS, maxCompactSteps: 100 })
  await flushMore(n)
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
    expect(decodeFailed(record!)!.all).toMatchObject([{ kind: 'metric', times: 1, at: now, reason: 'exception' }])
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
      expect(decodeFailed((await stored())!)!.all, String(text)).toHaveLength(1)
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
    const row = { kind: 'logs' as const, failures: 3, at: 5, newest: true }
    const aside = { kind: 'logs' as const, files: ['4e5f6071', '8a9b0c1d'], due: 6 }
    const read = (r: unknown) => { const f = decodeFailed(JSON.stringify(r))!; return [f.all, f.inARow, f.aside] }
    expect(read(JSON.parse(encodeFailed(new FailedMerges([good], [row], [aside]))))).toEqual([[good], [row], [aside]])
    const odd = [{ ...good, kind: 'rollups' }, { ...good, reason: 'later' }, { ...good, files: ['../../x'] }, { ...good, at: 'soon' }, { ...good, times: null }, { ...good, times: 0 }, { ...good, tried: undefined }, null, 7]
    const oddRows = [{ ...row, kind: 'rollups' }, { ...row, failures: 'many' }, { ...row, at: 0 }, { ...row, newest: 1 }, null, 7]
    const written = { ...aside, files: aside.files.join('') }
    const oddAside = [{ ...written, kind: 'rollups' }, { ...written, files: '4e5f607' }, { ...written, files: ['4e5f6071'] }, { ...written, files: '' }, { ...written, due: null }, null, 7]
    expect(read({ v: 1, failed: [...odd, good], rows: [...oddRows, row], aside: [...oddAside, written] })).toEqual([[good], [row], [aside]])
    expect(read({ failed: [good], rows: 'none', aside: 'none' })).toEqual([[good], [], []]) // `v` absent means 1
  })
})

describe('a merge that failed is said', () => {
  /** The error lines of a run. */
  const said = async (run: () => Promise<unknown>) => {
    const lines: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...a) => void lines.push(a.join(' ')))
    await run()
    spy.mockRestore()
    return lines
  }

  it('in one line, of names and counts: what failed, why, in which part, how often; nothing the tenant wrote', async () => {
    await freshly(2)
    const now = Date.now()
    const failing = (name: string) => ({ ...engine, mergeFiles: () => { throw Object.assign(new Error('{job="api"} in cell-0/data/x.parquet'), { name }) } }) as unknown as typeof engine
    const lines = await said(() => maintainTenant(sim.env, failing('RangeError'), t.name, { ...OPTS, now }))
    const note = decodeFailed((await stored())!)!.all[0]!
    expect(lines.map((l) => JSON.parse(l))).toMatchObject([{ event: 'merge.failed', tenant: t.name, kind: 'metric', reason: 'exception', phase: 'merge', error: 'RangeError', files: note.files.length, times: 1, inARow: 1, again: new Date(now + RETRY_AFTER_MS[0]!).toISOString() }])
    // While its files wait there is nothing to say; when it fails again, how often it has. A name that is no name is not printed.
    expect(await said(() => maintainTenant(sim.env, failing('RangeError'), t.name, { ...OPTS, now: now + MIN }))).toEqual([])
    const again = await said(() => maintainTenant(sim.env, failing('api {job}'), t.name, { ...OPTS, now: now + RETRY_AFTER_MS[0]! }))
    expect(again.map((l) => JSON.parse(l))).toMatchObject([{ error: 'Error', times: 2, inARow: 2 }])
    expect([...lines, ...again].join()).not.toMatch(/api|parquet|cell-0/)
  })

  it('also one that lost rows, and one that ended its invocation, by the first run that finds out, once', async () => {
    await env.CONFIG.delete(failedMergesKey(t.name))
    const now = Date.now()
    const loses = { ...engine, mergeFiles: (...a: Parameters<typeof engine.mergeFiles>) => ({ ...engine.mergeFiles(...a), rows: 0 }) } as unknown as typeof engine
    const [line, ...more] = (await said(() => maintainTenant(sim.env, loses, t.name, { ...OPTS, now }))).map((l) => JSON.parse(l))
    expect([line, more]).toMatchObject([{ event: 'merge.failed', tenant: t.name, kind: 'metric', reason: 'row_count', files: expect.any(Number), times: 1, inARow: 1 }, []])
    const { failed } = JSON.parse((await stored())!) as { failed: object[] }
    await env.CONFIG.put(failedMergesKey(t.name), JSON.stringify({ v: 1, failed: [{ ...failed[0], reason: 'started' }], rows: [{ kind: 'metric', failures: 1, at: now }] }))
    const later = () => said(() => maintainTenant(sim.env, engine, t.name, { ...OPTS, now: now + GONE_AFTER_MS }))
    expect((await later()).map((l) => JSON.parse(l))).toMatchObject([{ event: 'merge.failed', tenant: t.name, kind: 'metric', reason: 'cut_off', files: line.files, times: 1, inARow: expect.any(Number) }])
    expect(await later()).toEqual([])
  })
})

describe('the prices of files', () => {
  it('are kept from run to run: a run that finds what the last one found reads no footer', async () => {
    await freshly(2)
    let footers = 0
    const BUCKET = new Proxy(sim.env.BUCKET, { get: (b, p) => (p === 'get' ? (k: string, o?: R2GetOptions) => (o?.range && footers++, b.get(k, o)) : (Reflect.get(b, p) as (...a: unknown[]) => unknown).bind(b)) })
    // A budget that no merge fits: each run finds the same merge and leaves it.
    const run = () => maintainTenant({ ...sim.env, BUCKET } as StackEnv, engine, t.name, { ...OPTS, cpuBudgetMs: 0 })
    expect((await run()).compaction.steps).toMatchObject([{ status: 'budget' }])
    expect(footers).toBeGreaterThan(0)
    footers = 0
    expect((await run()).compaction.steps).toMatchObject([{ status: 'budget' }])
    expect(footers).toBe(0)
  })
})
