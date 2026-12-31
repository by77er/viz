/**
 * Series-level pruning and the series-only read through the whole read path
 * (CARDINALITY.md, items 2 and 3).
 *
 * Tenant a: `pr_total{job, ns, pod}` for 25,000 series, thirty scrapes a minute apart, all
 * flushed in one unit on one shard (whose seal size is raised so that the unit is one
 * segment), so the samples file holds 750,000 rows in eight row groups and a one-series read
 * leaves most of them out. Tenant b shares the shards. Every
 * answer here is compared with the same call answered without the pruning (default
 * limits: the query fits one place and reads whole files), and must be byte-identical.
 */
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { type TenantLimits, clearLimitsCache } from '../src/config'
import { Lease, hooks, inFlightBytes, reserveBytes } from '../src/coordinator'
import { leafHooks } from '../src/leaf'
import { Bulk } from './bulk'
import { type Tenant, type World, api, cost, discardAll, flushAll, sealAll, shardOf, workload, world, write } from './world'

const N = 25_000
const END = workload.end + 3 * 3_600_000
const T0 = END - 29 * 60_000
const sec = (ms: number): string => String(ms / 1000)
/** The series of `ns="n3"`: 1,250 of them, spread over the whole id space. */
const IN_N3 = Array.from({ length: N }, (_, i) => i).filter((i) => Math.floor(i / 3) % 20 === 3)
const labels = (i: number): Record<string, string> => ({ __name__: 'pr_total', job: `j${i % 7}`, ns: `n${Math.floor(i / 3) % 20}`, pod: `p${String(i).padStart(5, '0')}` })

async function setLimits(t: Tenant, limits: Partial<TenantLimits> | null): Promise<void> {
  if (limits === null) await env.CONFIG.delete(`limits:${t.name}`)
  else await env.CONFIG.put(`limits:${t.name}`, JSON.stringify(limits))
  clearLimitsCache()
}

const range = (t: Tenant, query: string) => api(t.key, '/api/v1/query_range', { query, start: sec(T0 + 60_000), end: sec(END), step: '60' })

describe('series-level pruning', () => {
  let w: World
  beforeAll(async () => {
    w = await world(1) // one shard, one segment: the samples file holds all 750,000 rows
    for (const s of w.shards) await shardOf(s).configure({ sealBytes: 256 << 20, tenantMaxBytes: 256 << 20 })
    await write(w.a, new Bulk(T0, 60_000, N, labels).series(30))
    await write(w.b, new Bulk(T0, 60_000, 50, (i) => ({ __name__: 'pr_total', job: 'secret', pod: `b${i}` })).series(30))
    await sealAll(w)
    await flushAll(w)
    await discardAll(w)
  }, 600_000)

  afterEach(async () => {
    await setLimits(w.a, null)
    delete hooks.forceLeaves
    delete hooks.leafStats
    delete hooks.beforeSplitLeaf
    delete leafHooks.resetBeforeEvaluate
  })

  it('one series: refused before; now its row group and the footer are read, and the answer is the same', async () => {
    const q = 'pr_total{pod="p01234"}'
    const base = await range(w.a, q)
    const want = await base.text()
    expect(base.status).toBe(200)
    expect(base.headers.get('X-Viz-Pruning')).toBe('fragments')
    const coarse = cost(base, 'Scan-Samples')
    // Every row of the metric: the scan bound of the fragments alone.
    expect(coarse).toBe(N * 30)
    // A scan cap below the metric's rows: the fragments alone would refuse (as every
    // release before this one did); resolving the matcher reads one row group a file.
    await setLimits(w.a, { maxScanSamples: coarse - 1 })
    const res = await range(w.a, q)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(want)
    expect(res.headers.get('X-Viz-Pruning')).toBe('series')
    expect(cost(res, 'Series-Estimate')).toBe(1)
    expect(cost(res, 'Scan-Samples')).toBeLessThan(coarse)
    expect(cost(res, 'Scan-Samples')).toBeGreaterThanOrEqual(6)
    // Fewer bytes of sample files than the whole objects (series files are read either way).
    expect(cost(res, 'Bytes-Read')).toBeLessThan(cost(base, 'Bytes-Read'))
    expect(cost(res, 'Samples-Loaded')).toBe(cost(base, 'Samples-Loaded'))
  })

  it('a selection scattered over the ids: exact series count, every row group, the same answer split or not', async () => {
    const q = 'sum by (pod) (rate(pr_total{ns="n3"}[5m]))'
    const base = await range(w.a, q)
    expect(base.status).toBe(200)
    const want = await base.text()
    // Force the fragments' verdict over one place: the series estimate becomes exact.
    await setLimits(w.a, { splitAboveSeries: 100 })
    const res = await range(w.a, q)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(want)
    expect(res.headers.get('X-Viz-Pruning')).toBe('series')
    expect(cost(res, 'Series-Estimate')).toBe(IN_N3.length)
    expect(res.headers.get('X-Viz-Execution')).toBe('split')
  })

  it('more series than one place takes: the front goes through the series files once, in its turn, and reserves nothing while the leaves work', async () => {
    const q = 'count by (job) (pr_total{ns=~"n.*"})'
    const want = Array.from({ length: 7 }, (_, j) => [`j${j}`, String(Math.ceil((N - j) / 7))])
    const held: number[] = []
    hooks.beforeSplitLeaf = async () => void held.push(inFlightBytes())
    const at = [['query', q], ['time', sec(END)]] as [string, string][]
    const res = await api(w.a.key, '/api/v1/query', at)
    expect(res.status).toBe(200)
    const { data } = await res.json<{ data: { result: { metric: Record<string, string>; value: [number, string] }[] } }>()
    expect(data.result.map((r) => [r.metric.job, r.value[1]])).toEqual(want)
    expect([res.headers.get('X-Viz-Pruning'), res.headers.get('X-Viz-Execution'), cost(res, 'Series-Estimate'), held]).toEqual(['series', 'split', N, [0, 0]])
    // The files count against what the isolate holds: beside others that hold all of it, the
    // query is told to come back, and reads nothing.
    const other = new Lease(Date.now() + 60_000)
    try {
      reserveBytes({ lease: other }, 1000)
      hooks.isolateBudgetBytes = 1001
      const busy = await api(w.a.key, '/api/v1/query', at)
      expect([busy.status, (await busy.json<{ error: string }>()).error, cost(busy, 'Leaf-Calls')]).toEqual([503, 'the query service is busy; retry', 0])
    } finally {
      other.end()
      delete hooks.isolateBudgetBytes
    }
    expect((await api(w.a.key, '/api/v1/query', at)).status).toBe(200)
  })

  it('split readers read their part of each file, and the answer is the one-place answer', async () => {
    // The second query's split key leaves out `job`, which every series carries: a part's
    // series are then not its id range, and a reader must read again what its first,
    // id-range read did not cover.
    for (const q of ['sum by (job) (rate(pr_total[5m]))', 'sum by (job) (label_replace(pr_total{ns="n5"}, "job", "x-$1", "pod", "p0*(.*)"))']) {
      delete hooks.forceLeaves
      const base = await range(w.a, q)
      expect(base.status).toBe(200)
      const want = await base.text()
      for (const leaves of [2, 5]) {
        hooks.forceLeaves = leaves
        let readerBytes = 0
        hooks.leafStats = (_p, st) => {
          readerBytes += st.bytesRead
        }
        const res = await range(w.a, q)
        delete hooks.leafStats
        expect([q, leaves, res.status]).toEqual([q, leaves, 200])
        expect(await res.text()).toBe(want)
        expect(res.headers.get('X-Viz-Execution')).toBe('split')
        // Together the readers read less than every part reading every file whole (a part
        // that needs half of a file or more reads it whole).
        // The relabelled query's parts are spread over every id: each reads what it needs
        // of each file after the series files, which here is all of it.
        if (leaves === 5 && !q.includes('label_replace')) expect(readerBytes).toBeLessThan(leaves * cost(base, 'Bytes-Read'))
      }
    }
  })

  it('label calls read series files and the tail only: no sample file, no sample limit, their own series limit', async () => {
    const params: [string, string][] = [['match[]', 'pr_total{ns="n3"}'], ['start', sec(T0)], ['end', sec(END)]]
    const res = await api(w.a.key, '/api/v1/label/pod/values', params)
    expect(res.status).toBe(200)
    const pods = (await res.json<{ data: string[] }>()).data
    expect(pods).toEqual(IN_N3.map((i) => `p${String(i).padStart(5, '0')}`))
    expect(res.headers.get('X-Viz-Pruning')).toBe('series-only')
    // Only the series file was read (one shard).
    expect(cost(res, 'Files-Read')).toBe(1)
    expect(cost(res, 'Samples-Loaded')).toBe(0)
    // A sample budget does not bind them; the listing does.
    await setLimits(w.a, { maxScanSamples: 1, maxSamples: 1, maxSeries: 1 })
    expect((await api(w.a.key, '/api/v1/label/pod/values', params)).status).toBe(200)
    await setLimits(w.a, { maxMetadataSeries: pods.length - 1 })
    const over = await api(w.a.key, '/api/v1/label/pod/values', params)
    expect([over.status, (await over.json<{ error: string }>()).error]).toEqual([422, expect.stringMatching(/^query exceeded limit max_series: \d+ series listed, the limit is \d+$/)])
    // /series and /labels agree with the values.
    await setLimits(w.a, null)
    const one = await api(w.a.key, '/api/v1/series', [['match[]', 'pr_total{pod="p00042"}'], ['start', sec(T0)], ['end', sec(END)]])
    expect((await one.json<{ data: unknown[] }>()).data).toEqual([labels(42)])
    const names = await api(w.a.key, '/api/v1/labels', [['match[]', 'pr_total'], ['start', sec(T0)], ['end', sec(END)]])
    expect((await names.json<{ data: string[] }>()).data).toEqual(['__name__', 'job', 'ns', 'pod'])
    // Tenant b sees only its own.
    const b = await api(w.b.key, '/api/v1/label/job/values', [['start', sec(T0)], ['end', sec(END)]])
    expect((await b.json<{ data: string[] }>()).data).toEqual(['secret'])
  })
})

describe('a selection whose label sets are more than the carrier holds (D138)', () => {
  const SERIES = 14_000
  const wide = (i: number): Record<string, string> => ({ __name__: 'wide_total', job: `j${i % 7}`, group: i % 7 === 0 ? 'b' : 'a', pod: `p${i}`, note: `${i}-`.repeat(130).slice(0, 800) })
  let w: World
  beforeAll(async () => {
    w = await world(1)
    for (const s of w.shards) await shardOf(s).configure({ sealBytes: 256 << 20, tenantMaxBytes: 256 << 20 })
    for (let at = 0; at < SERIES; at += 2000) await write(w.a, new Bulk(END, 60_000, 2000, (i) => wide(at + i)).series(1))
    await sealAll(w)
    await flushAll(w)
    await discardAll(w)
  }, 600_000)
  afterEach(async () => {
    await setLimits(w.a, null)
  })

  it('is resolved, and one place answers it from the series files', async () => {
    const at = [['query', 'sum by (job) (count_over_time(wide_total{group="a"}[1m]))'], ['time', sec(END)]] as [string, string][]
    const base = await api(w.a.key, '/api/v1/query', at)
    const want = await base.text()
    expect([base.status, base.headers.get('X-Viz-Pruning'), cost(base, 'Series-Loaded')]).toEqual([200, 'fragments', SERIES - SERIES / 7])
    expect(JSON.parse(want).data.result).toHaveLength(6)
    await setLimits(w.a, { splitAboveSeries: SERIES - 1000 })
    const res = await api(w.a.key, '/api/v1/query', at)
    expect([res.status, res.headers.get('X-Viz-Pruning'), res.headers.get('X-Viz-Execution')]).toEqual([200, 'series', 'single'])
    expect([cost(res, 'Series-Estimate'), cost(res, 'Series-Loaded')]).toEqual([SERIES - SERIES / 7, SERIES - SERIES / 7])
    expect(await res.text()).toBe(want)
  })

  it('a query that goes back to the ledger does not count its own hold against itself', async () => {
    const at = [['query', 'sum by (job) (count_over_time(wide_total{group="a"}[1m]))'], ['time', sec(END)]] as [string, string][]
    await setLimits(w.a, { splitAboveSeries: SERIES - 1000 })
    const one = await api(w.a.key, '/api/v1/query', at)
    const want = await one.text()
    let attempts = 0
    hooks.afterPlan = async (_t, attempt) => {
      attempts = attempt
      if (attempt !== 1) return
      await write(w.a, new Bulk(END - 30_000, 60_000, 1, () => ({ __name__: 'other_total', job: 'z' })).series(1))
      await sealAll(w)
      await flushAll(w)
      await discardAll(w)
    }
    hooks.isolateBudgetBytes = Math.floor(cost(one, 'Bytes-Read') * 1.2)
    try {
      const res = await api(w.a.key, '/api/v1/query', at)
      expect([res.status, await res.text()]).toEqual([200, want])
      expect(attempts).toBe(2)
    } finally {
      delete hooks.afterPlan
      delete hooks.isolateBudgetBytes
    }
  })

  // What the label sets of the parts take: about 1,000 bytes a series, 12 MB for the group and 14 MB for all.
  const byName = 'sum by (job) (count_over_time(wide_total[1m]))'
  const ask = (query: string, path = '/api/v1/query') => api(w.a.key, path, [['query', query], ['time', sec(END)]])
  const leaves = (r: Response) => Number(r.headers.get('X-Viz-Split-Leaves'))

  it('a split is cut for the label sets of the series, when the matchers were resolved', async () => {
    const q = 'sum by (job) (count_over_time(wide_total{group="a"}[1m]))'
    const want = await (await ask(q)).text()
    await setLimits(w.a, { splitAboveSeries: 1000 })
    const res = await ask(q)
    // 12,000 series are two leaves' worth of max_series; their label sets are three times half a part's bound.
    expect([res.status, res.headers.get('X-Viz-Pruning'), res.headers.get('X-Viz-Execution'), leaves(res)]).toEqual([200, 'series', 'split', 3])
    expect(await res.text()).toBe(want)
    const plan = (await (await ask(q, '/api/v1/plan')).json()) as { data: { leaves: number; warnings: string[]; limitsChecked: string[] } }
    expect([plan.data.leaves, plan.data.warnings, plan.data.limitsChecked.at(-1)]).toEqual([3, [], 'max_label_bytes'])
    // By name alone nothing says beforehand what the label sets take.
    const name = (await (await ask(byName, '/api/v1/plan')).json()) as { data: { execution: string; limitsChecked: string[] } }
    expect([name.data.execution, name.data.limitsChecked.includes('max_label_bytes')]).toEqual(['split', false])
  })

  it('a part with more label bytes than it may hold: the query is cut into more parts, and refused when there are no more', async () => {
    const want = await (await ask(byName)).text()
    await setLimits(w.a, { splitAboveSeries: 1000 })
    const plain = await ask(byName)
    expect([plain.status, leaves(plain), cost(plain, 'Leaf-Calls'), await plain.text()]).toEqual([200, 2, 2, want])
    leafHooks.partLabelBytes = 3 << 20
    try {
      // Not known before the leaves read them (the name alone selects): two parts, then as many as that asks for (here all the pool has).
      const res = await ask(byName)
      expect([res.status, await res.text()]).toEqual([200, want])
      expect(leaves(res)).toBe(8)
      expect(cost(res, 'Leaf-Calls')).toBe(2 + leaves(res))
      await setLimits(w.a, { splitAboveSeries: 1000, maxLeaves: 3 })
      const no = await ask(byName)
      expect([no.status, cost(no, 'Leaf-Calls')]).toEqual([422, 2 + 3])
      const said = (await no.json()) as { errorType: string; error: string }
      expect(said.errorType).toBe('execution')
      expect(said.error).toMatch(/^query exceeded limit max_label_bytes: \d+ bytes of labels in one part of the query, the limit is 3145728\. Select fewer series with another label matcher, .* \(over 3 leaves\)$/)
      // Resolved, the plan knows the size and says so.
      const plan = (await (await ask('sum by (job) (count_over_time(wide_total{group="a"}[1m]))', '/api/v1/plan')).json()) as { data: { leaves: number; refusal: unknown; warnings: string[] } }
      expect([plan.data.leaves, plan.data.refusal]).toEqual([3, null])
      expect(plan.data.warnings).toEqual([expect.stringMatching(/^the label sets of the series take \d+ bytes, more than 3 leaves hold; the limit max_label_bytes is 3145728 in one leaf$/)])
    } finally {
      delete leafHooks.partLabelBytes
    }
  })

  it('the label sets a part gathers from the lake and the tail count together', async () => {
    const both = (i: number): Record<string, string> => ({ ...wide(i), __name__: 'both_total' })
    await write(w.a, new Bulk(END, 60_000, 700, both).series(1))
    await sealAll(w)
    await flushAll(w)
    await discardAll(w)
    await write(w.a, new Bulk(END, 60_000, 1800, (i) => both(700 + i)).series(1))
    const q = 'sum by (job) (count_over_time(both_total[1m]))'
    const want = await (await ask(q)).text()
    await setLimits(w.a, { splitAboveSeries: 500 })
    leafHooks.partLabelBytes = 1 << 20
    try {
      const res = await ask(q)
      expect([res.status, res.headers.get('X-Viz-Execution'), await res.text()]).toEqual([200, 'split', want])
      expect(leaves(res)).toBeGreaterThanOrEqual(4)
      expect(cost(res, 'Leaf-Calls')).toBe(2 + leaves(res))
    } finally {
      delete leafHooks.partLabelBytes
    }
  })

  const many = async (name: string, n: number): Promise<void> => {
    for (let at = 0; at < n; at += 1000) await write(w.a, new Bulk(END, 60_000, Math.min(1000, n - at), (i) => ({ ...wide(at + i), __name__: name })).series(1))
  }
  const late = 'sum by (job) (count_over_time(late_total[1m]))' // 4,000 series, all in the tail

  it('a tail that does not fit the coordinator: the label sets of what was read of it size the split, and the limit on its readers holds', async () => {
    await many('late_total', 4000)
    const want = await (await ask(late)).text()
    const mode = 'filtered+leaves'
    const at = async (mib: number | null, readers: number) => {
      await setLimits(w.a, { splitAboveSeries: 500, maxTailReadParts: readers })
      if (mib === null) delete leafHooks.partLabelBytes
      else leafHooks.partLabelBytes = Math.floor(mib * (1 << 20))
      const r = await ask(late)
      return { is: [r.status, r.headers.get('X-Viz-Tail-Mode'), leaves(r), cost(r, 'Leaf-Calls')], text: await r.text() }
    }
    try {
      // Nothing of the tail was read here, so nothing is known of its label sets: about 3.8 MiB.
      hooks.tailCap = 1
      expect(await at(null, 3)).toEqual({ is: [200, mode, 2, 2], text: want })
      expect(await at(1.5, 5)).toEqual({ is: [200, mode, 3, 5], text: want })
      const none = await at(1.5, 3)
      expect(none.is).toEqual([422, mode, 2, 2])
      expect((JSON.parse(none.text) as { error: string }).error).toMatch(/^query exceeded limit max_label_bytes: .* \(over 2 leaves\)\. It is not cut into more parts because the unflushed tail is more than max_fetch_bytes \(\d+\) and at most max_tail_read_parts \(3\) parts may read it: retry once the tail is flushed, within minutes$/)
      expect((await at(0.8, 5)).is).toEqual([422, mode, 3, 5])
      // Half of it was read here: as many parts from the start as may read the rest.
      hooks.tailCap = 2 << 20
      expect(await at(1.5, 3)).toEqual({ is: [200, mode, 3, 3], text: want })
    } finally {
      delete leafHooks.partLabelBytes
      delete hooks.tailCap
    }
  })

  it('every run of a split counts against the parts that may read the tail', async () => {
    await setLimits(w.a, { splitAboveSeries: 500, maxTailReadParts: 8 })
    hooks.tailCap = 1
    hooks.sequentialLeaves = true
    let calls = 0
    hooks.beforeSplitLeaf = async () => {
      // The first run is refused by one bound, the second by a lower one.
      leafHooks.partLabelBytes = ++calls <= 2 ? Math.floor(1.5 * (1 << 20)) : 200_000
    }
    try {
      const r = await ask(late)
      // 2 parts and 5 leave room for one of the 8: no third run.
      expect([r.status, leaves(r), cost(r, 'Leaf-Calls')]).toEqual([422, 5, 7])
      expect(await r.text()).toContain('max_tail_read_parts (8)')
    } finally {
      delete hooks.beforeSplitLeaf
      delete hooks.sequentialLeaves
      delete leafHooks.partLabelBytes
      delete hooks.tailCap
    }
  })

  it('a query refused twice is answered by its third run, and nothing stays reserved, also when a leaf fails for good', async () => {
    const q = 'sum by (job) (count_over_time(both_total[1m]))'
    const want = await (await ask(q)).text()
    await setLimits(w.a, { splitAboveSeries: 500 })
    for (const [mode, status, calls] of [['three', 200, 15], ['fail2', 503, 4], ['fail3', 503, 9]] as const) {
      leafHooks.partLabelBytes = 1 << 20
      hooks.sequentialLeaves = true
      const held: number[] = []
      let n = 0
      let run = 0
      let reads = 0
      hooks.leafStats = (_part, st) => void (reads += st.r2Gets + st.cacheHits)
      hooks.beforeSplitLeaf = async (part) => {
        if (part === 0) run++
        n++
        held.push(inFlightBytes())
        // Run 2 is refused again by a lower bound, run 3 fits.
        leafHooks.partLabelBytes = run === 2 ? 200_000 : 1 << 20
        if (mode === 'fail2' && n > 2) throw new Error('gone')
        if (mode === 'fail3' && n > 7) throw new Error('gone')
      }
      try {
        const r = await ask(q)
        const text = await r.text()
        expect([mode, r.status, cost(r, 'Leaf-Calls'), Math.max(...held), inFlightBytes()]).toEqual([mode, status, calls, 0, 0])
        if (mode !== 'three') continue
        expect(text).toBe(want)
        // The files were read by the parts that were refused too, and the figures say so.
        expect(reads).toBeGreaterThan(0)
        expect(cost(r, 'R2-Gets') + cost(r, 'Cache-Hits')).toBeGreaterThan(reads)
        expect(cost(r, 'Reader-Calls')).toBe(15)
      } finally {
        delete hooks.beforeSplitLeaf
        delete hooks.leafStats
        delete hooks.sequentialLeaves
        delete leafHooks.partLabelBytes
      }
    }
  })

  it('a leaf run again with a larger share may be refused for its label sets then: the query is cut again', async () => {
    const q = 'sum by (job) (count_over_time(both_total[1m]))'
    const want = await (await ask(q)).text()
    // Two shares that add up to exactly what the query loads: one part has more than its own.
    await setLimits(w.a, { splitAboveSeries: 500, maxQuerySeries: 2500 })
    hooks.sequentialLeaves = true
    let calls = 0
    const parts: number[] = []
    hooks.beforeSplitLeaf = async (part) => {
      parts.push(part)
      if (++calls === 3) leafHooks.partLabelBytes = 1 << 20
      else delete leafHooks.partLabelBytes
    }
    try {
      const r = await ask(q)
      expect([r.status, await r.text()]).toEqual([200, want])
      expect(leaves(r)).toBeGreaterThan(2)
      // Both parts, one of them again, then the new cut.
      expect([parts.slice(0, 2), parts[2]! < 2, parts[3], cost(r, 'Leaf-Reruns') > 0]).toEqual([[0, 1], true, 0, true])
    } finally {
      delete hooks.beforeSplitLeaf
      delete hooks.sequentialLeaves
      delete leafHooks.partLabelBytes
    }
  })
})
