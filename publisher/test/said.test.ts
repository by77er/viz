/**
 * What the publisher says of itself (contracts/say.ts; design/DECISIONS.md D113): a job of its alarm
 * that fails, and a tenant whose log stops its publication, are one line when they start, one when they
 * change and one when they are over, however often the alarm comes back and the object is evicted.
 */
import { evictDurableObject, runDurableObjectAlarm } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it, onTestFinished } from 'vitest'
import { listen } from '../../contracts/test/listen'
import { parseLedgerLogKey } from '../../contracts/ledger'
import { DAY_MS, T0, addUnit, dropCheckpoints, fresh, ledgerVersion, listKeys, metaDir, mirror, pairUnit, publisher, segmentsOf } from './helpers'

const HOUR = 3_600_000
/** What is said of `cell` from here on. */
function hearing(cell: string) {
  const { lines, raw, stop } = listen()
  onTestFinished(stop)
  return { said: (event?: string) => lines.filter((l) => l.cell === cell && (!event || l.event === event)), raw }
}

describe('what the publisher says', () => {
  it('a publication that fails: once, over evictions, and when it works again', async () => {
    const { cell, tenant } = fresh()
    const t = tenant('a')
    const p = publisher(cell)
    const { said } = hearing(cell)
    await addUnit(t, pairUnit(cell, t, 1, 1, T0))
    await mirror(t, cell)
    await p.notify([t])
    for (let i = 0; i < 3; i++) {
      await p.failOnGet('/ledger/')
      expect(await runDurableObjectAlarm(p)).toBe(true)
      expect(await p.pending()).toEqual([t])
      await evictDurableObject(p)
    }
    // Its words are not viz's own, so only its kind and its place are said.
    expect(said()).toEqual([{ event: 'publisher.job', level: 'error', state: 'starts', since: expect.any(String), error: 'Error', at: expect.any(String), cell, job: 'publish' }])
    expect(await runDurableObjectAlarm(p)).toBe(true)
    expect(await p.pending()).toEqual([])
    expect(said().slice(1)).toEqual([{ event: 'publisher.job', level: 'log', state: 'over', since: said()[0]!.since, cell, job: 'publish' }])
    // A publication that works, and one with nothing to do, are no news.
    await p.publish([t])
    expect(said()).toHaveLength(2)
  })

  it('a tenant whose log stops it: what is wrong, without what the object holds; another fault is a change; to wait for a later publish is none', async () => {
    const { cell, tenant } = fresh()
    const [a, b] = [tenant('a'), tenant('b')]
    const p = publisher(cell)
    await p.configure({ maxTenantsPerPublish: 1 }) // each publish leaves one of the two for the next
    const { said, raw } = hearing(cell)
    for (const t of [a, b]) {
      for (let i = 1; i <= 3; i++) await addUnit(t, pairUnit(cell, t, i, i, T0), { drain: true })
      await mirror(t, cell)
      await dropCheckpoints(cell, t)
    }
    const segments = await segmentsOf(cell, a, (await ledgerVersion(a)).ledgerIncarnation)
    const bodies = await Promise.all(segments.map(async (s) => (await env.BUCKET.get(s.key))!.text()))
    // Its first object is broken off in the middle of a name.
    await env.BUCKET.put(segments[0]!.key, `${bodies[0]!.split('\n')[0]}\n{"kind":"base","added":[{"secretname`)
    await p.notify([a, b])
    for (let i = 0; i < 3; i++) {
      await runDurableObjectAlarm(p)
      await evictDurableObject(p)
    }
    expect(said()).toEqual([
      { event: 'publisher.tenant', level: 'error', state: 'starts', since: expect.any(String), cell, tenant: a, status: 'corrupt', text: expect.stringMatching(/incarnation \d+: it is not the lines of JSON that a ledger writes$/) },
    ])
    expect(raw.join()).not.toContain('secretname')
    // That one is whole again; the next one is missing.
    await env.BUCKET.put(segments[0]!.key, bodies[0]!)
    await env.BUCKET.delete(segments[1]!.key)
    for (let i = 0; i < 2; i++) await runDurableObjectAlarm(p)
    expect(said().slice(1)).toMatchObject([{ event: 'publisher.tenant', level: 'error', state: 'changes', since: said()[0]!.since, tenant: a, status: 'gap', gapAt: segments[1]!.first, text: expect.stringMatching(/is in no segment/) }])
    await env.BUCKET.put(segments[1]!.key, bodies[1]!)
    for (let i = 0; i < 2; i++) await runDurableObjectAlarm(p)
    expect(await p.pending()).toEqual([])
    expect(said().slice(2)).toEqual([{ event: 'publisher.tenant', level: 'log', state: 'over', since: said()[0]!.since, cell, tenant: a, status: 'ok' }])
  })

  it('a checkpoint that is broken off: that it is, without what it holds', async () => {
    const { cell, tenant } = fresh()
    const t = tenant('a')
    const p = publisher(cell)
    for (let i = 1; i <= 3; i++) await addUnit(t, pairUnit(cell, t, i, i, T0), { drain: true })
    await mirror(t, cell)
    const checkpoints = (await listKeys(`${cell}/ledger/tenant=${t}/`)).filter((k) => ['checkpoint', 'checkpoint_part'].includes(parseLedgerLogKey(k)?.type ?? ''))
    expect(checkpoints.length).toBeGreaterThan(0)
    for (const k of checkpoints) {
      const body = await (await env.BUCKET.get(k))!.text()
      await env.BUCKET.put(k, `${body.split('\n')[0]}\n{"file":{"secretname`)
    }
    const { said, raw } = hearing(cell)
    expect((await p.publish([t])).tenants[0]).toMatchObject({ status: 'corrupt' })
    expect(said('publisher.tenant')).toMatchObject([{ state: 'starts', tenant: t, status: 'corrupt', text: expect.stringMatching(/checkpoint.*it is not the lines of JSON that a ledger writes$/) }])
    expect(raw.join()).not.toContain('secretname')
  })

  it('an expiry and a sweep that fail, each by itself', async () => {
    const { cell, tenant } = fresh()
    const t = tenant('a')
    const p = publisher(cell)
    await p.configure({ snapshotWindowMs: 2 * HOUR, orphanGraceMs: HOUR })
    for (let i = 1; i <= 3; i++) {
      await addUnit(t, pairUnit(cell, t, i, i, T0 + i * DAY_MS))
      await mirror(t, cell)
      await p.publish([t])
    }
    const { said } = hearing(cell)
    /** Run the alarm at each deadline there is, the first read of the metadata of metric samples failing each time or never. */
    const pass = async (fails: boolean) => {
      for (let i = 0; i < 6; i++) {
        const s = await p.schedule()
        if (s.alarm === null) return
        await p.advanceClock(Math.max(0, Math.min(...Object.values(s.due).filter((x): x is number => x !== undefined)) - s.now))
        if (fails) await p.failOnGet(metaDir(cell, 'metric_samples'))
        await runDurableObjectAlarm(p)
      }
    }
    await pass(true)
    await pass(true)
    const jobs = said('publisher.job')
    expect(jobs.map((x) => [x.job, x.state]).sort()).toEqual([['expire:metric_samples', 'starts'], ['sweep', 'starts']])
    await pass(false)
    expect(said('publisher.job').slice(2).map((x) => [x.job, x.state]).sort()).toEqual([['expire:metric_samples', 'over'], ['sweep', 'over']])
  })
})
