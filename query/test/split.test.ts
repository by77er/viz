/**
 * Split execution over HTTP (README, "Split execution"): a query that decomposes is
 * evaluated by leaves that each own a range of series keys, and the coordinator merges
 * their partial aggregates. The property: the response is BYTE-IDENTICAL to evaluating
 * the query in one place, for the query table and for aggregation-heavy queries, at 1, 2,
 * 7 and 32 leaves, with the rows all in shard tails, in the lake with an overlapping tail
 * that rewrites samples, and all in the lake.
 */
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { type TenantLimits, clearLimitsCache } from '../src/config'
import { hooks, leafCount, seriesEstimate } from '../src/coordinator'
import { cacheUrl, fileCache, leafEngine, leafHooks } from '../src/leaf'
import { QUERIES, type Query, type Tenant, type World, api, cost, discardAll, expected, flushAll, ingest, ledgerOf, run, sealAll, workload, world } from './world'

const rateSumBy = QUERIES.find((q) => q.id === 'rate-sum-by')!

/** Aggregation-heavy queries over the workload's metrics, as range and instant queries. */
export const AGG = [
  'sum(rate(http_requests_total[5m]))',
  'sum by (job, code) (increase(http_requests_total[2m]))',
  'avg by (job) (memory_bytes)',
  'avg without (instance) (rate(http_requests_total[1m]))',
  'count by (job) (http_requests_total)',
  'min by (job) (memory_bytes)',
  'max(temperature)',
  'group by (job) (up)',
  'stddev without (instance) (memory_bytes)',
  'stdvar(rate(http_requests_total[5m]))',
  'topk(3, rate(http_requests_total[5m]))',
  'bottomk by (job) (1, memory_bytes)',
  'count_values("value", up)',
  'count_values by (job) ("v", round(rate(http_requests_total[5m])))',
  'sum(special)',
  'min(special)',
  'max(special)',
  'avg(special)',
  'stddev(special)',
  'sum by (job) (rate(http_requests_total{code=~"5.."}[5m])) / sum by (job) (rate(http_requests_total[5m]))',
  'histogram_quantile(0.5, sum by (le) (increase(http_request_duration_seconds_bucket[5m])))',
  'quantile(0.5, sum by (instance) (rate(http_requests_total[5m])))',
  'sum(sum by (job, instance) (rate(http_requests_total[5m])))',
  'sum by (job) (label_replace(up, "instance", "all", "instance", ".*"))',
  'sum by (host) (label_replace(memory_bytes, "host", "$1", "instance", "(.*):.*"))',
  'count({__name__=~"up|memory_bytes"})',
  'sum by (job) (up @ end())',
  'sum(http_requests_total offset 5m)',
  'sum(max_over_time(rate(http_requests_total[1m])[5m:30s]))',
  'scalar(count(up)) * 2',
  'sum(shared_metric)',
  'topk(1, sum by (job) (temperature))',
]

const extra: Query[] = AGG.flatMap((query, i) => [
  { id: `agg-${i}`, kind: 'range' as const, query, start: rateSumBy.start, end: rateSumBy.end, step: rateSumBy.step },
  { id: `agg-${i}-i`, kind: 'instant' as const, query, time: rateSumBy.end },
])

async function setLimits(t: Tenant, limits: Partial<TenantLimits> | null): Promise<void> {
  if (limits === null) await env.CONFIG.delete(`limits:${t.name}`)
  else await env.CONFIG.put(`limits:${t.name}`, JSON.stringify(limits))
  clearLimitsCache()
}

/** Every query once in one place and at each leaf count; returns the number of split answers. */
async function compare(t: Tenant, leaves: number[], moment: string): Promise<number> {
  let splits = 0
  for (const q of [...QUERIES, ...extra]) {
    delete hooks.forceLeaves
    const one = await run(t.key, q)
    const want = await one.text()
    expect(one.headers.get('X-Viz-Execution') ?? '', `${moment} ${q.id}`).not.toBe('split')
    if (expected[t.which][q.id]) expect(JSON.parse(want), `${moment}: ${t.which} ${q.id}`).toEqual(expected[t.which][q.id])
    for (const n of leaves) {
      hooks.forceLeaves = n
      const res = await run(t.key, q)
      const body = await res.text()
      expect(body, `${moment}: tenant ${t.which}, ${q.id} (${q.query}) over ${n} leaves`).toBe(want)
      expect(res.status).toBe(one.status)
      const how = res.headers.get('X-Viz-Execution')
      if (how === 'split') {
        splits++
        expect(cost(res, 'Split-Leaves')).toBe(n)
        if (res.status === 200 && cost(one, 'Samples-Loaded') > 0) {
          // What the query loaded is the same, summed over the leaves.
          expect([cost(res, 'Samples-Loaded'), cost(res, 'Series-Loaded')], `${q.id}`).toEqual([cost(one, 'Samples-Loaded'), cost(one, 'Series-Loaded')])
        }
      }
    }
  }
  delete hooks.forceLeaves
  return splits
}

describe('sizing a split by series', () => {
  const key = (shard: string, lo: number, level = 0) => `cell-0/data/metric_series/tenant=t/day=2026-11-18/L${level}-${shard}-1-${lo}-${lo + 9}-0123abcd.parquet`
  const f = (k: string, minTs: number, maxTs: number, rows: number) => ({ key: k, minTs, maxTs, rows })

  it('seriesEstimate: shards add up; size-cut segments of one span add up; time slices of a shard repeat its series', () => {
    // One shard, three segments cut by size over the same ten minutes: different series.
    const sized = [f(key('p_0', 1), 0, 599, 100), f(key('p_0', 11), 0, 599, 100), f(key('p_0', 21), 0, 599, 50)]
    expect(seriesEstimate(sized, [null, null, null])).toBe(250)
    // The same shard cut by time: each slice holds the shard's series again.
    const sliced = [f(key('p_0', 1), 0, 599, 250), f(key('p_0', 11), 600, 1199, 250), f(key('p_0', 21), 1200, 1799, 240)]
    expect(seriesEstimate(sliced, [null, null, null])).toBe(250)
    // Two shards add up; the row-group counts from scanRows replace the files' rows.
    const two = [...sliced, f(key('p_1', 1), 0, 599, 400), f(key('p_1', 11), 600, 1199, 300)]
    expect(seriesEstimate(two, [null, null, null, null, null])).toBe(650)
    expect(seriesEstimate(two, [10, 20, 30, 5, null])).toBe(30 + 300)
    // A compaction output holds every shard's series of its span: at least that.
    const merged = { key: 'cell-0/data/metric_series/tenant=t/day=2026-11-18/L1-h03-0123456789abcdef-0123abcd.parquet', minTs: 0, maxTs: 3_599_999, rows: 2_000 }
    expect(seriesEstimate([...two, merged], [null, null, null, null, null, null])).toBe(2_000)
    expect(seriesEstimate([], [])).toBe(0)
  })

  it('leafCount: enough leaves for the samples and for the series, at least 2, at most maxLeaves and the pool', () => {
    const limits = { maxSamples: 2_000_000, maxSeries: 20_000, maxLeaves: 32 }
    expect(leafCount(limits, 32, 0, 0)).toBe(2)
    expect(leafCount(limits, 32, 6_000_000, 0)).toBe(4)
    expect(leafCount(limits, 32, 6_000_000, 100_000)).toBe(7)
    expect(leafCount(limits, 32, 0, 1_000_000)).toBe(32)
    expect(leafCount(limits, 8, 0, 1_000_000)).toBe(8)
  })
})

describe('split execution equals one place', () => {
  let w: World
  beforeAll(async () => {
    w = await world()
    await ingest(w)
  })
  afterEach(() => {
    delete hooks.forceLeaves
  })

  it(`${QUERIES.length} + ${extra.length} queries at 1, 2, 7 and 32 leaves, in the tail, lake + tail and the lake`, { timeout: 900_000 }, async () => {
    // 1. All in shard tails.
    const s1 = await compare(w.a, [1, 2, 7, 32], 'all tail')
    await compare(w.b, [7], 'all tail')
    // 2. The first segment flushed; the tail overlaps it and rewrites samples.
    await flushAll(w)
    const s2 = await compare(w.a, [1, 2, 7, 32], 'lake + tail')
    await compare(w.b, [7], 'lake + tail')
    // 3. All in the lake.
    await sealAll(w)
    await flushAll(w)
    await discardAll(w)
    const s3 = await compare(w.a, [1, 2, 7, 32], 'all lake')
    await compare(w.b, [7], 'all lake')
    // Most of it really was split (the rest fell back, and said why).
    for (const s of [s1, s2, s3]) expect(s).toBeGreaterThanOrEqual(4 * (2 * AGG.length + 10))
  })
})

describe('split execution', () => {
  let w: World
  beforeAll(async () => {
    w = await world()
    await ingest(w)
    await flushAll(w) // lake + tail
  })
  afterEach(async () => {
    delete hooks.forceLeaves
    delete hooks.beforeSplitLeaf
    delete hooks.sequentialLeaves
    delete leafHooks.beforeExtract
    delete leafHooks.beforeEvaluate
    await setLimits(w.a, null)
  })

  it('a query that does not decompose is evaluated in one place, says why, and is still right', async () => {
    const cases: [string, string][] = [
      ['rate', 'outside any aggregation'],
      ['quantile', '`quantile` does not decompose'],
      ['hist-avg', 'outside any aggregation'],
      ['bin-group-left', 'outside any aggregation'],
      ['subquery-avg-sum', 'subquery'],
      ['i-matrix', 'range vector'],
      ['absent', 'outside any aggregation'],
      ['err-many-to-many', 'outside any aggregation'],
    ]
    hooks.forceLeaves = 7
    for (const [id, why] of cases) {
      const q = QUERIES.find((x) => x.id === id)!
      const res = await run(w.a.key, q)
      expect(await res.json(), id).toEqual(expected.a[id])
      expect(res.headers.get('X-Viz-Execution'), id).toBe('single')
      expect(res.headers.get('X-Viz-Split-Reason'), id).toContain(why)
      expect(cost(res, 'Split-Leaves')).toBe(0)
    }
    // A query that decomposes but is small stays in one place unless forced.
    delete hooks.forceLeaves
    const res = await run(w.a.key, rateSumBy)
    expect([res.headers.get('X-Viz-Execution'), res.headers.get('X-Viz-Split-Reason')]).toEqual(['single', 'the query fits in one place'])
  })

  it('a query is split by itself once its scan bound is above splitAboveSamples, and the answer is the same', async () => {
    const base = await run(w.a.key, rateSumBy)
    const want = await base.text()
    await setLimits(w.a, { splitAboveSamples: cost(base, 'Scan-Samples') - 1 })
    const res = await run(w.a.key, rateSumBy)
    expect(await res.text()).toBe(want)
    expect(res.headers.get('X-Viz-Execution')).toBe('split')
    expect(cost(res, 'Split-Leaves')).toBe(2)
    expect(cost(res, 'Reader-Calls')).toBeGreaterThanOrEqual(2)
    expect(cost(res, 'Rpc-Bytes')).toBeGreaterThan(0)
    expect(cost(res, 'Leaf-Peak-Wasm-Bytes')).toBeGreaterThan(0)
  })

  it('a query is split by itself once its series estimate is above splitAboveSeries, with leaves enough for its series, and the answer is the same', async () => {
    const base = await run(w.a.key, rateSumBy)
    const want = await base.text()
    // Known from the series files' row groups before anything is fetched.
    const est = cost(base, 'Series-Estimate')
    expect(est).toBeGreaterThan(4)
    await setLimits(w.a, { splitAboveSeries: est })
    let res = await run(w.a.key, rateSumBy)
    expect([res.headers.get('X-Viz-Execution'), await res.text()]).toEqual(['single', want])
    await setLimits(w.a, { splitAboveSeries: est - 1 })
    res = await run(w.a.key, rateSumBy)
    expect([res.headers.get('X-Viz-Execution'), cost(res, 'Split-Leaves'), await res.text()]).toEqual(['split', 2, want])
    // Leaves are sized by series too: three quarters of maxSeries a leaf gives 3 leaves here.
    const maxSeries = Math.ceil(est / 2.25)
    await setLimits(w.a, { splitAboveSeries: est - 1, maxSeries })
    res = await run(w.a.key, rateSumBy)
    expect([res.headers.get('X-Viz-Execution'), cost(res, 'Split-Leaves'), await res.text()]).toEqual(['split', 3, want])
  })

  it('/api/v1/plan says what a query would read and how it would run, from the ledger alone', async () => {
    const params = (q: Query): Record<string, string> =>
      q.kind === 'range' ? { query: q.query, start: String(q.start! / 1000), end: String(q.end! / 1000), step: String(q.step! / 1000) } : { query: q.query, time: String(q.time! / 1000) }
    const plan = async (q: Query, method: 'GET' | 'POST' = 'GET') => {
      const res = await api(w.a.key, '/api/v1/plan', params(q), { method })
      expect(res.status).toBe(200)
      // Nothing but the ledger is read.
      expect([cost(res, 'Shard-Calls'), cost(res, 'Leaf-Calls'), cost(res, 'R2-Gets'), cost(res, 'Cache-Hits'), cost(res, 'Samples-Loaded')]).toEqual([0, 0, 0, 0, 0])
      return (await res.json<{ status: string; data: Record<string, unknown> }>()).data
    }
    const instant = QUERIES.find((q) => q.kind === 'instant' && q.query.includes('http_requests_total'))!
    for (const q of [rateSumBy, instant]) {
      for (const method of ['GET', 'POST'] as const) {
        const p = await plan(q, method)
        const real = await run(w.a.key, q)
        expect(p, q.id).toEqual({
          execution: real.headers.get('X-Viz-Execution'),
          splitReason: real.headers.get('X-Viz-Split-Reason'),
          leaves: 0,
          ledgerVersion: cost(real, 'Ledger-Version'),
          filesListed: cost(real, 'Files-Listed'),
          filesSkipped: cost(real, 'Files-Skipped'),
          filesToRead: cost(real, 'Files-Read'),
          bytesToRead: cost(real, 'Bytes-Read'),
          scanSamples: cost(real, 'Scan-Samples'),
          seriesEstimate: cost(real, 'Series-Estimate'),
          refusal: null,
        })
      }
    }
    // A split: the leaves it would use (the tail is not read, so they come from the lake).
    const one = await run(w.a.key, rateSumBy)
    await setLimits(w.a, { splitAboveSamples: cost(one, 'Scan-Samples') - 1 })
    const real = await run(w.a.key, rateSumBy)
    expect(await plan(rateSumBy)).toMatchObject({ execution: 'split', splitReason: '', leaves: cost(real, 'Split-Leaves'), filesToRead: cost(real, 'Files-Read') })
    // A query the limits refuse before fetching: 200, with the refusal the query gets.
    await setLimits(w.a, { maxScanSamples: cost(one, 'Scan-Samples') - 1 })
    const refused = await run(w.a.key, rateSumBy)
    expect(refused.status).toBe(422)
    expect((await plan(rateSumBy)).refusal).toEqual({ errorType: 'execution', error: (await refused.json<{ error: string }>()).error })
    await setLimits(w.a, null)
    // A query that does not decompose, and one that reads nothing.
    const quantile = QUERIES.find((q) => q.id === 'quantile')!
    expect(await plan(quantile)).toMatchObject({ execution: 'single', splitReason: expect.stringContaining('`quantile` does not decompose') })
    expect(await plan({ id: 'lit', kind: 'instant', query: '1 + 1', time: rateSumBy.end })).toMatchObject({ execution: 'none', filesListed: 0, refusal: null })
    // A bad query is a 400, as for the query itself.
    const bad = await api(w.a.key, '/api/v1/plan', { query: 'sum(' })
    expect([bad.status, (await bad.json<{ errorType: string }>()).errorType]).toEqual([400, 'bad_data'])
  })

  it('each leaf stops at its share of the budget; one that the skew pushed over is run again, and the answer is the same', async () => {
    const base = await run(w.a.key, rateSumBy)
    const want = await base.text()
    const samples = cost(base, 'Samples-Loaded')
    hooks.forceLeaves = 2
    const at = async (limits: Partial<TenantLimits>) => {
      await setLimits(w.a, limits)
      return run(w.a.key, rateSumBy)
    }
    // Shares of exactly what the query loads in total, one leaf's share each: a leaf
    // whose part holds more than half stops while gathering, and is run again with what
    // the other left. Same bytes.
    let res = await at({ maxSamples: samples, maxQuerySamples: samples })
    expect(await res.text()).toBe(want)
    const held = cost(res, 'Leaf-Max-Samples')
    expect(held).toBeGreaterThan(0)
    // The query's budget one sample below what it loads: refused, naming the limit.
    res = await at({ maxSamples: samples, maxQuerySamples: samples - 1 })
    expect(res.status).toBe(422)
    const body = await res.json<{ errorType: string; error: string; data?: unknown }>()
    expect(body.errorType).toBe('execution')
    expect(body.error).toMatch(/^query exceeded limit max_samples: (at least )?\d+ samples loaded, the limit is \d+/)
    expect(body.data).toBeUndefined()
    // A share far below a part: every leaf stops while gathering, long before it holds its part.
    res = await at({ maxSamples: 20, maxQuerySamples: 40 })
    expect(res.status).toBe(422)
    expect((await res.json<{ error: string }>()).error).toMatch(/^query exceeded limit max_samples: at least \d+ samples loaded, the limit is 40 \(over 2 leaves\)/)
    expect(cost(res, 'Leaf-Max-Samples')).toBeLessThan(samples)
    // The series budget the same way.
    res = await at({ maxQuerySeries: 1 })
    expect([res.status, (await res.json<{ error: string }>()).error.split(':')[0]]).toEqual([422, 'query exceeded limit max_series'])
  })

  it('a leaf whose part is over its share is run again only when the others left room', async () => {
    const base = await run(w.a.key, rateSumBy)
    const want = await base.text()
    const samples = cost(base, 'Samples-Loaded')
    hooks.forceLeaves = 7
    hooks.sequentialLeaves = true
    // Seven shares of a budget exactly the query's size: parts are uneven, so some leaf
    // exceeds its seventh and is run again with the rest.
    await setLimits(w.a, { maxSamples: samples, maxQuerySamples: samples })
    const res = await run(w.a.key, rateSumBy)
    expect(await res.text()).toBe(want)
    expect(cost(res, 'Leaf-Reruns')).toBeGreaterThan(0)
  })

  it('a reader or a split leaf that fails once is retried, and nothing is counted twice; twice is a 503', async () => {
    const one = await run(w.a.key, rateSumBy)
    const want = await one.text()
    hooks.forceLeaves = 3
    leafHooks.beforeExtract = async (_part, group, attempt) => {
      if (attempt === 0 && group === 0) throw new Error('injected reader failure')
    }
    let res = await run(w.a.key, rateSumBy)
    expect(await res.text()).toBe(want)
    delete leafHooks.beforeExtract
    hooks.beforeSplitLeaf = async (part, attempt) => {
      if (attempt === 0 && part === 1) throw new Error('injected leaf failure')
    }
    res = await run(w.a.key, rateSumBy)
    expect(await res.text()).toBe(want)
    expect([cost(res, 'Samples-Loaded'), cost(res, 'Series-Loaded')]).toEqual([cost(one, 'Samples-Loaded'), cost(one, 'Series-Loaded')])
    expect(cost(res, 'Leaf-Calls')).toBe(4)
    hooks.beforeSplitLeaf = async (part) => {
      if (part === 2) throw new Error('injected leaf failure')
    }
    res = await run(w.a.key, rateSumBy)
    expect([res.status, (await res.json<{ errorType: string }>()).errorType]).toEqual([503, 'unavailable'])
  })

  it('a split answered 503 leaves its other parts running; a copy of a file one of them puts in the Cache API after the file left R2 answers for it, whole', async () => {
    // A hazard for any test that deletes an object of a world other requests still read (this was
    // first taken for the cause of the CI failures of the missing-file test, wrongly: see the
    // describe below). (1) The coordinator answers as soon as one part has failed twice; the other
    // parts' leaves go on and read files.
    hooks.forceLeaves = 3
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let answered = false
    const readsAfter: number[] = []
    leafHooks.beforeEvaluate = async (part) => {
      if (part !== 2) await gate
    }
    leafHooks.beforeExtract = async (part) => {
      if (answered) readsAfter.push(part)
    }
    hooks.beforeSplitLeaf = async (part) => {
      if (part === 2) throw new Error('injected leaf failure')
    }
    try {
      const res = await run(w.a.key, rateSumBy)
      expect([res.status, (await res.json<{ errorType: string }>()).errorType]).toEqual([503, 'unavailable'])
      answered = true
      release()
      for (let i = 0; i < 500 && readsAfter.length < 2; i++) await new Promise((r) => setTimeout(r, 10))
      expect(readsAfter.sort()).toEqual([0, 1])
    } finally {
      release()
      delete leafHooks.beforeEvaluate
      delete hooks.beforeSplitLeaf
    }
    // (2) Such a reader that read the object before the delete and put it after the cache's copy
    // was deleted leaves the object's bytes in the cache (here put directly). The query then has
    // every byte the ledger lists, from the cache: 200 on the first plan, the complete answer, not
    // a partial one (the key names the bytes: contracts/TABLES.md, `hash8`).
    hooks.forceLeaves = 2
    const plan = await ledgerOf(w.a).plan({ table: 'metric_samples', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })
    const victim = plan.files[0]!.key
    const bytes = new Uint8Array(await (await env.BUCKET.get(victim))!.arrayBuffer())
    await env.BUCKET.delete(victim)
    await fileCache().delete(cacheUrl({ key: victim }))
    leafHooks.wholeReads = true
    await fileCache().put(cacheUrl({ key: victim }), new Response(bytes, { headers: { 'Cache-Control': 'public, max-age=600' } }))
    try {
      const res = await run(w.a.key, rateSumBy)
      expect([res.status, cost(res, 'Plan-Attempts'), res.headers.get('X-Viz-Execution')]).toEqual([200, 1, 'split'])
      expect(cost(res, 'Cache-Hits')).toBeGreaterThan(0)
      expect(await res.json()).toEqual(expected.a['rate-sum-by'])
    } finally {
      leafHooks.wholeReads = undefined
      await fileCache().delete(cacheUrl({ key: victim }))
      await env.BUCKET.put(victim, bytes)
    }
  })

  it('the tail travels to the leaf that owns each series: a rate window that straddles lake and tail is exact', async () => {
    // Moment 2's tail overlaps the lake and rewrites samples in it (fixtures): the same
    // answer as the reference at every leaf count is the proof; here, explicitly for the
    // rewritten series and a rate over the seam.
    for (const n of [1, 2, 7]) {
      hooks.forceLeaves = n
      for (const id of ['rate-sum-by', 'i-rate-sum-by', 'step-15s']) {
        const q = QUERIES.find((x) => x.id === id)!
        const res = await run(w.a.key, q)
        expect(await res.json(), `${id} at ${n}`).toEqual(expected.a[id])
        expect(cost(res, 'Tail-Batches')).toBeGreaterThan(0)
      }
      const res = await api(w.a.key, '/api/v1/query_range', { query: 'max(temperature)', start: String(workload.t0 / 1000), end: String(workload.end / 1000), step: '15' })
      hooks.forceLeaves = undefined
      const one = await api(w.a.key, '/api/v1/query_range', { query: 'max(temperature)', start: String(workload.t0 / 1000), end: String(workload.end / 1000), step: '15' })
      expect(await res.text()).toBe(await one.text())
    }
  })
})

describe('split execution: a data file the ledger lists and R2 does not have', () => {
  // A pinned world. Its id puts all four of tenant a's senders of `http_requests_total` in shard 1,
  // and the series that do land in shard 0 leave that shard's sample file without a row group the
  // query can need (its fragment's names and times rule it out): the ledger lists it FIRST, and the
  // coordinator never reads it. A world from the clock is like this for roughly one id in 40
  // (estimated: 3 of the 8 such placements built here), and a missing-file test that deleted the
  // ledger's first file then got 200 on the first plan, the complete answer (CI on main at 7f54b77,
  // and on #19 at 27f16ab after #18 had changed the world).
  let v: World
  let files: { key: string; index: string }[]
  let needed: boolean[]
  beforeAll(async () => {
    v = await world(2, () => 'unread15')
    await ingest(v)
    await flushAll(v) // lake + tail
    files = (await ledgerOf(v.a).plan({ table: 'metric_samples', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })).files
    // What the coordinator reads: the files whose fragments the query's ranges can touch (`gather`).
    needed = leafEngine.filesNeeded(
      files.map((f) => f.index),
      leafEngine.plan(rateSumBy.query, rateSumBy.start!, rateSumBy.end!, rateSumBy.step!),
    )
  })
  afterEach(() => {
    delete hooks.forceLeaves
  })

  /** Delete `key` from R2 (and any copy from the Cache API), run the query, put it back. */
  async function without(key: string): Promise<{ res: Response; body: string }> {
    const bytes = new Uint8Array(await (await env.BUCKET.get(key))!.arrayBuffer())
    await env.BUCKET.delete(key)
    await fileCache().delete(cacheUrl({ key }))
    try {
      const res = await run(v.a.key, rateSumBy)
      return { res, body: await res.text() }
    } finally {
      await env.BUCKET.put(key, bytes)
    }
  }

  it('a file the query does not read can go: the first plan answers, with the complete answer (what the CI failures were)', async () => {
    expect(needed).toEqual([false, true])
    hooks.forceLeaves = 2
    const { res, body } = await without(files[0]!.key)
    expect([res.status, cost(res, 'Plan-Attempts'), res.headers.get('X-Viz-Execution')]).toEqual([200, 1, 'split'])
    expect(cost(res, 'Files-Skipped')).toBeGreaterThan(0)
    expect(JSON.parse(body)).toEqual(expected.a['rate-sum-by'])
  })

  it('a data file missing from R2 sends a split query back to the ledger, never to a partial answer', async () => {
    // The victim is a file the query reads (the ledger's first is not, in this world).
    const victim = files.find((_, i) => needed[i])!.key
    hooks.forceLeaves = 2
    const { res, body } = await without(victim)
    expect([res.status, (JSON.parse(body) as { errorType?: string }).errorType, cost(res, 'Plan-Attempts')]).toEqual([503, 'unavailable', 4])
    expect(await (await run(v.a.key, rateSumBy)).json()).toEqual(expected.a['rate-sum-by'])
  })
})
