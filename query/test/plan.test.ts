/**
 * `/api/v1/plan` says what a limit will do to a query before it runs (review of 2026-12,
 * QRY-F4): the series and steps are the query's own, so the refusals of `max_series` and
 * `max_step_points` are the ones the query gets, word for word; samples are known between two
 * bounds; and an expression the engine does not implement is refused, not planned.
 *
 * Everything is in the lake here: rows that are not flushed are not in a plan (README, "Not implemented").
 */
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { type TenantLimits, clearLimitsCache } from '../src/config'
import { hooks } from '../src/coordinator'
import { QUERIES, type Query, type World, api, cost, discardAll, flushAll, ingest, run, sealAll, world } from './world'
import { AGG } from './split.queries'

interface Plan {
  execution: string
  leaves: number
  bytesToRead: number
  scanSamples: number
  seriesEstimate: number
  refusal: { errorType: string; error: string } | null
  warnings: string[]
  limitsChecked: string[]
}

const rateSumBy = QUERIES.find((q) => q.id === 'rate-sum-by')!
const all: Query[] = [
  ...QUERIES,
  ...AGG.flatMap((query, i) => [
    { id: `agg-${i}`, kind: 'range' as const, query, start: rateSumBy.start, end: rateSumBy.end, step: rateSumBy.step },
    { id: `agg-${i}-i`, kind: 'instant' as const, query, time: rateSumBy.end },
  ]),
]

describe('what a plan says of the limits', () => {
  let w: World
  beforeAll(async () => {
    w = await world()
    await ingest(w)
    await sealAll(w)
    await flushAll(w)
    await discardAll(w)
  })
  afterEach(async () => {
    delete hooks.forceLeaves
    await set(null)
  })

  async function set(limits: Partial<TenantLimits> | null): Promise<void> {
    if (limits === null) await env.CONFIG.delete(`limits:${w.a.name}`)
    else await env.CONFIG.put(`limits:${w.a.name}`, JSON.stringify(limits))
    clearLimitsCache()
  }
  const ask = (q: Query): Promise<Response> =>
    q.kind === 'range'
      ? api(w.a.key, '/api/v1/plan', { query: q.query, start: String(q.start! / 1000), end: String(q.end! / 1000), step: String(q.step! / 1000) })
      : api(w.a.key, '/api/v1/plan', { query: q.query, time: String(q.time! / 1000) })
  const plan = async (q: Query): Promise<Plan> => {
    const res = await ask(q)
    expect(res.status, q.id).toBe(200)
    // The ledger and the series files, never a sample or a shard.
    expect([cost(res, 'Shard-Calls'), cost(res, 'Samples-Loaded')], q.id).toEqual([0, 0])
    return (await res.json<{ data: Plan }>()).data
  }
  const refusalOf = async (q: Query): Promise<{ errorType: string; error: string } | null> => {
    const res = await run(w.a.key, q)
    const body = await res.json<{ errorType: string; error: string }>()
    return res.status === 200 ? null : { errorType: body.errorType, error: body.error }
  }

  it('the series are the ones the query loads, and max_series and max_step_points refuse in a plan as they refuse the query', { timeout: 300_000 }, async () => {
    let refused = 0
    for (const q of all) {
      await set(null)
      const real = await run(w.a.key, q)
      await real.text()
      if (real.status !== 200) continue
      const series = cost(real, 'Series-Loaded')
      const free = await plan(q)
      expect([free.seriesEstimate, free.refusal, free.warnings], q.id).toEqual([series, null, []])
      if (series === 0) continue
      expect(free.limitsChecked, q.id).toEqual(['max_scan_samples', 'max_files', 'max_fetch_bytes', 'max_series', 'max_step_points', 'max_samples'])
      for (const limits of [{ maxSeries: series }, { maxSeries: series - 1 }, { maxStepPoints: series - 1 }]) {
        await set(limits)
        const want = await refusalOf(q)
        expect((await plan(q)).refusal, `${q.id} under ${JSON.stringify(limits)}`).toEqual(want)
        if (want) refused++
      }
    }
    expect(refused).toBeGreaterThan(all.length)
  })

  it('the steps count: the same selector is planned at a long step and refused at a short one', async () => {
    const q: Query = { id: 'wide', kind: 'range', query: 'http_requests_total', start: rateSumBy.start, end: rateSumBy.end, step: rateSumBy.step }
    const p = await plan(q)
    const steps = (rateSumBy.end! - rateSumBy.start!) / rateSumBy.step! + 1
    await set({ maxStepPoints: p.seriesEstimate * steps })
    expect((await plan(q)).refusal).toBe(null)
    const finer = { ...q, step: rateSumBy.step! / 2 }
    const said = (await plan(finer)).refusal
    expect(said?.error).toMatch(/^query exceeded limit max_step_points: \d+ step points/)
    expect(said).toEqual(await refusalOf(finer))
  })

  it('samples: refused when the stored ones that are surely loaded pass max_samples, a warning when only the row groups do', async () => {
    const q: Query = { id: 'all', kind: 'range', query: 'http_requests_total', start: rateSumBy.start! - 3_600_000, end: rateSumBy.end! + 3_600_000, step: 60_000 }
    const p = await plan(q)
    const loaded = cost(await run(w.a.key, q), 'Samples-Loaded')
    expect(p.scanSamples).toBeGreaterThanOrEqual(loaded)
    // One row group holds every metric of a segment here: how many samples are this one's is not known before they are read.
    await set({ maxSamples: loaded - 1 })
    const near = await plan(q)
    expect([near.refusal, near.warnings]).toEqual([null, [expect.stringMatching(new RegExp(`^between 0 and \\d+ samples would be loaded; the limit max_samples is ${loaded - 1}$`))]])
    // At most: the row groups that may hold its series, which is never more than what is scanned.
    const most = Number(/and (\d+) samples/.exec(near.warnings[0]!)![1])
    expect(most).toBeGreaterThanOrEqual(loaded)
    expect(most).toBeLessThanOrEqual(p.scanSamples)
    expect((await refusalOf(q))?.error).toMatch(/^query exceeded limit max_samples: /)
    // Every metric: every row group lies inside the read, so all of them are.
    const every: Query = { ...q, id: 'every', query: 'count({__name__=~".+"})' }
    await set(null)
    const total = cost(await run(w.a.key, every), 'Samples-Loaded')
    await set({ maxSamples: total - 1, maxQuerySamples: total - 1 })
    const sure = await plan(every)
    expect(sure.refusal?.error).toMatch(/^query exceeded limit max_samples: \d+ samples loaded at the least, the limit is \d+$/)
    expect((await refusalOf(every))?.error).toMatch(/^query exceeded limit max_samples: /)
  })

  it('an answer of the samples themselves, or of one series for each: the points it may have are said', async () => {
    const q: Query = { id: 'up', kind: 'range', query: 'up', start: rateSumBy.start, end: rateSumBy.end, step: rateSumBy.step }
    await set({ maxOutputPoints: 1 })
    const p = await plan(q)
    expect([p.refusal, p.warnings.length]).toEqual([null, 1])
    expect(p.warnings[0]).toMatch(/^the answer would have up to \d+ points; the limit max_output_points is 1$/)
    // Of an aggregation only evaluation knows, and max_output_points is not among the limits checked.
    const sum = await plan({ ...q, query: 'sum(up)' })
    expect([sum.warnings, sum.limitsChecked.includes('max_output_points')]).toEqual([[], false])
  })

  it('a split is judged by what all its leaves may load', async () => {
    hooks.forceLeaves = 3
    const p = await plan(rateSumBy)
    expect([p.execution, p.leaves, p.refusal]).toEqual(['split', 3, null])
    expect(p.limitsChecked).toEqual(['max_query_scan_samples', 'max_query_files', 'max_query_fetch_bytes', 'max_series', 'max_step_points', 'max_samples'])
    await set({ maxQuerySeries: p.seriesEstimate })
    expect((await plan(rateSumBy)).refusal).toBe(null)
    await set({ maxQuerySeries: p.seriesEstimate - 1 })
    expect((await plan(rateSumBy)).refusal?.error).toBe(`query exceeded limit max_series: ${p.seriesEstimate} series loaded, the limit is ${p.seriesEstimate - 1}. Select fewer with another label matcher or a shorter time range, or record the aggregation with a recording rule`)
    expect((await refusalOf(rateSumBy))?.error).toMatch(/^query exceeded limit max_series: /)
    // Three leaves hold three times one isolate's step points.
    const steps = (rateSumBy.end! - rateSumBy.start!) / rateSumBy.step! + 1
    await set({ maxStepPoints: Math.ceil((p.seriesEstimate * steps) / 3) })
    expect((await plan(rateSumBy)).refusal).toBe(null)
    await set({ maxStepPoints: Math.floor((p.seriesEstimate * steps - 1) / 3) })
    expect((await plan(rateSumBy)).refusal?.error).toMatch(/max_step_points/)
    // The query is refused by the leaf whose part is the largest, in the words for a leaf.
    expect((await refusalOf(rateSumBy))?.error).toMatch(/^query exceeded limit max_samples: one leaf's part holds more than one isolate may load/)
  })

  it('a refusal the ledger tells is told without a file being read; series files over one place are said to be uncounted', async () => {
    await set({ maxScanSamples: 1 })
    const res = await ask(rateSumBy)
    const p = (await res.json<{ data: Plan }>()).data
    expect(p.refusal?.error).toMatch(/^query exceeded limit max_scan_samples: /)
    expect([cost(res, 'Leaf-Calls'), p.warnings, p.limitsChecked]).toEqual([0, [], ['max_scan_samples', 'max_files', 'max_fetch_bytes']])
    // Fewer bytes in one place than the series files take: a split, sized from the row groups.
    await set({ maxFetchBytes: 1000 })
    const big = await ask(rateSumBy)
    const b = (await big.json<{ data: Plan }>()).data
    expect([b.execution, b.refusal, cost(big, 'Leaf-Calls')]).toEqual(['split', null, 0])
    expect(b.warnings).toEqual([expect.stringMatching(/^the series files in range are \d+ bytes, more than max_fetch_bytes \(1000\): .* were not checked$/)])
    expect(b.limitsChecked).toEqual(['max_query_scan_samples', 'max_query_files', 'max_query_fetch_bytes'])
  })

  it('what the engine does not implement is refused as the query is', async () => {
    for (const query of ['limitk(1, up)', 'limit_ratio(0.5, up)', 'info(up)', 'histogram_avg(up)', 'sum(rate(up[5m])) > histogram_count(up)']) {
      const got = await api(w.a.key, '/api/v1/plan', { query })
      const real = await api(w.a.key, '/api/v1/query', { query })
      const said = await got.json<{ errorType: string; error: string }>()
      expect([got.status, said.errorType], query).toEqual([422, 'unsupported'])
      expect(said, query).toEqual(await real.json())
    }
  })
})
