/**
 * Local measurement of the filtered, paged tail (D48; CARDINALITY.md "What is left" 1)
 * through the whole read path: `npm run measure -- test/tail.bench.ts`.
 *
 * The shard's case (shard/README.md, "Tail reads filtered and paged"): 100,000 series of one
 * metric (`tb_requests_total{job, instance}`, 20 jobs) at 60 s, seven minutes of it unflushed
 * in two shards' tails (about 22 MB), written through edge as Remote Write, after ten minutes
 * that are flushed (one unit) so that queries over the last fifteen minutes read lake and tail.
 *
 * Both ways on the same data, each call three times (the first cold for the engine code):
 *
 *   before   the shards answer as the previous release does (no filter, no paging: the whole
 *            tail), which is what the coordinator received before this change; `maxFetchBytes`
 *            raised to 64 MiB so that it answers at all (with the default, 16 MiB, every call
 *            is refused: that is the "before" a tenant saw);
 *   after    this release with the default limits.
 *
 * Where both answer, the bodies must be byte-identical. LOCAL: workerd on this machine, R2,
 * shards and leaves in one process; RPC is a copy in memory, so times say how much work is
 * done, not what Cloudflare takes. Split leaves run one after another (`sequentialLeaves`)
 * so that this shared machine's 1.5 GB per process holds.
 */
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { clearLimitsCache } from '../src/config'
import { hooks } from '../src/coordinator'
import { engine } from '../src/index'
import { leafHooks } from '../src/leaf'
import { splitKeyRange, tailHooks } from '../src/tail'
import { Bulk, JOBS } from './bulk'
import { type Tenant, type World, api, cost, discardAll, flushAll, sealAll, world, write } from './world'

const END = Date.UTC(2026, 10, 18, 12)
const M = 'tb_requests_total'
const N = 100_000
const sec = (ms: number): string => String(ms / 1000)
const mib = (b: number): string => (b / 2 ** 20).toFixed(2)

const labels = (i: number): Record<string, string> => ({
  __name__: M,
  job: `job-${String(i % JOBS).padStart(2, '0')}`,
  instance: `10.${i >> 16}.${(i >> 8) & 255}.${i & 255}:9100`,
})

async function setLimits(t: Tenant, limits: Record<string, number>): Promise<void> {
  await env.CONFIG.put(`limits:${t.name}`, JSON.stringify({ timeoutMs: 600_000, ...limits }))
  clearLimitsCache()
}

interface Out {
  status: number
  body: string
  wall: number[]
  res: Response
}

async function three(label: string, t: Tenant, path: string, params: Record<string, string> | [string, string][]): Promise<Out> {
  const wall: number[] = []
  let last: { res: Response; body: string } | null = null
  for (let i = 0; i < 3; i++) {
    engine.reset()
    const t0 = performance.now()
    const res = await api(t.key, path, params)
    const body = await res.text()
    wall.push(performance.now() - t0)
    if (last && body !== last.body) throw new Error(`${label}: run ${i} answered differently`)
    last = { res, body }
  }
  const { res, body } = last!
  const n = (h: string) => cost(res, h)
  const err = res.status === 200 ? '' : ` ${(JSON.parse(body) as { error: string }).error.slice(0, 140)}`
  const sorted = [...wall].sort((a, b) => a - b)
  console.log(
    `MEASURE ${label} (local): HTTP ${res.status}${err} | wall ${wall.map((x) => x.toFixed(0)).join(' / ')} ms (median ${sorted[1]!.toFixed(0)}) | engine ${n('Engine-Ms')} ms, coordinator WASM ${mib(n('Wasm-Memory-Bytes'))} MiB | ` +
      `${res.headers.get('X-Viz-Execution') || '-'}${n('Split-Leaves') ? ` over ${n('Split-Leaves')} leaves` : ''} | tail ${res.headers.get('X-Viz-Tail-Mode') || '-'}: ${n('Tail-Batches')} batches, ${mib(n('Tail-Bytes'))} MiB, ${n('Shard-Calls')} shard calls | ` +
      `files ${n('Files-Read')} (${mib(n('Bytes-Read'))} MiB) | loaded ${n('Samples-Loaded')} samples of ${n('Series-Loaded')} series | leaf calls ${n('Leaf-Calls')}, reader calls ${n('Reader-Calls')}, RPC ${mib(n('Rpc-Bytes'))} MiB, leaf peak WASM ${mib(n('Leaf-Peak-Wasm-Bytes'))} MiB | response ${body.length} B`,
  )
  return { status: res.status, body, wall, res }
}

describe('the tail, filtered and paged (local)', () => {
  // Review of D54, M-2: a tail that fits the coordinator, cut by part there (before: in the
  // engine; now: in JavaScript). Only this case: `npm run measure -- test/tail.bench.ts -t 'cut by part'`.
  it('a tail that fits, cut by part at the coordinator: its memory (20,000 and 60,000 series)', async () => cutMemory(), 1_800_000)
  // Review of D54, M-3: the shard's time for one part's read of the rest, on A and B, without the cases.
  it('the shard scans: one part\'s read of its key range, datasets A and B', async () => {
    await measure('A', 7, false)
    await measure('B', 1, false)
  }, 3_600_000)
  // The shard's case: seven scrapes in one Remote Write request, so labels are sent once (about 22 MB).
  it('100,000 series, seven minutes in one request (about 22 MB unflushed)', async () => measure('A', 7), 1_800_000)
  // One scrape per request, as a scraper sends them: every batch repeats its series' labels.
  it('100,000 series, one request a minute (about 68 MB unflushed)', async () => measure('B', 1), 1_800_000)
})

async function measure(name: string, perWrite: number, cases = true): Promise<void> {
  {
    const w: World = await world()
    const t = w.a
    // Large enough that seven minutes stay unflushed and unrefused (the defaults: 4 MiB seals, 64 MiB a tenant).
    for (const s of w.shards) await shardOf(w, s).configure({ tenantMaxBytes: 256 << 20 })
    await setLimits(t, {})
    const t0 = performance.now()
    const bulk = new Bulk(END - 17 * 60_000 + 60_000, 60_000, N, labels)
    // Ten minutes, flushed (one unit per shard)...
    await write(t, bulk.series(10))
    await sealAll(w, [t])
    await flushAll(w, [t])
    await discardAll(w)
    // ...then seven minutes left in the tails (sealed segments not flushed, and the open one).
    for (let k = 0; k < 7; k += perWrite) await write(t, bulk.series(perWrite))
    console.log(`MEASURE dataset ${name}: ${N} series (${M}, 60 s), 10 minutes flushed + 7 minutes in the tails, ${perWrite} scrape(s) per request; loading took ${((performance.now() - t0) / 1000).toFixed(0)} s`)
    await scans(name, w, t)
    if (!cases) return

    hooks.sequentialLeaves = true
    leafHooks.resetBeforeEvaluate = true
    try {
      await api(t.key, '/api/v1/query', { query: '1 + 1', time: sec(END) })
      const range = { start: sec(END - 15 * 60_000), end: sec(END), step: '60' }
      const cases: [string, string, Record<string, string> | [string, string][], number | undefined][] = [
        ['one series, rate(m{instance}[5m]), 15 min', '/api/v1/query_range', { query: `rate(${M}{instance="10.0.164.66:9100"}[5m])`, ...range }, undefined],
        ['selective, sum(rate(m{job="job-07"}[5m])), 15 min', '/api/v1/query_range', { query: `sum(rate(${M}{job="job-07"}[5m]))`, ...range }, undefined],
        ['full metric, sum by (job)(rate(m[5m])), 15 min, 8 leaves', '/api/v1/query_range', { query: `sum by (job) (rate(${M}[5m]))`, ...range }, 8],
        ['full metric, sum by (job)(rate(m[5m])), 15 min, leaves as sized', '/api/v1/query_range', { query: `sum by (job) (rate(${M}[5m]))`, ...range }, undefined],
        ['/label/job/values?match[]=m, 15 min', '/api/v1/label/job/values', [['match[]', M], ['start', range.start], ['end', range.end]], undefined],
        ['/series?match[]=m{instance}, 15 min', '/api/v1/series', [['match[]', `${M}{instance="10.0.164.66:9100"}`], ['start', range.start], ['end', range.end]], undefined],
        ['/status/tsdb, 15 min', '/api/v1/status/tsdb', { start: range.start, end: range.end }, undefined],
      ]
      for (const [what, path, params, leaves] of cases) {
        if (leaves) hooks.forceLeaves = leaves
        else delete hooks.forceLeaves
        // Before: the shards' whole tails, as the previous release answers.
        tailHooks.previousRelease = () => true
        await setLimits(t, {})
        const refusedBefore = await three(`${name} previous-release shards, this coordinator, default limits: ${what}`, t, path, params)
        await setLimits(t, { maxFetchBytes: 64 << 20 })
        const before = await three(`${name} BEFORE (previous-release shards, maxFetchBytes 64 MiB: the old coordinator's path): ${what}`, t, path, params)
        // After: this release, default limits.
        delete tailHooks.previousRelease
        await setLimits(t, {})
        const after = await three(`${name} AFTER (default limits): ${what}`, t, path, params)
        // Both sides must answer: a side that does not is a failed comparison, never a skipped one
        // (review of D81 r2, N-3: a 422 on the BEFORE side skipped it silently).
        expect([what, before.status, after.status]).toEqual([what, 200, 200])
        expect(after.body, what).toBe(before.body)
        console.log(`MEASURE   identical bodies (${after.body.length} B); previous-release shards with the default limits: HTTP ${refusedBefore.status}`)
      }
    } finally {
      delete hooks.sequentialLeaves
      delete hooks.forceLeaves
      delete leafHooks.resetBeforeEvaluate
      delete tailHooks.previousRelease
    }
  }
}

/**
 * Review of D54, M-3: what one part's read of the rest costs a shard. A part reads its key
 * range of the tenant's tail with the query's filter, and the shard scans every stored batch
 * above the watermark to find it (D48, "Cost of it"). Timed at the caller, in the same process
 * (an RPC here is a copy in memory), three parts of 8 and of 32, each read followed to its end.
 */
async function scans(name: string, w: World, t: Tenant): Promise<void> {
  for (const s of w.shards) {
    const d = await shardOf(w, s).describe(t.name)
    if (!d) continue
    for (const L of [8, 32]) {
      const ms: number[] = []
      let scanned = 0
      let kept = 0
      let calls = 0
      for (const j of [0, 1, 2]) {
        const t0 = performance.now()
        let cursor: string | undefined
        for (;;) {
          const r = await shardOf(w, s).tailRead(t.name, d.incarnation, d.discardedThrough, { v: 1, metrics: [M], keyRange: splitKeyRange(j, L), maxBytes: 16 << 20, ...(cursor === undefined ? {} : { cursor }) })
          calls++
          if (r.status !== 'ok' || !r.page) throw new Error(`shard ${s}: ${r.status}`)
          scanned += r.page.scannedBytes
          kept += r.batches.reduce((a, b) => a + b.payload.byteLength, 0)
          if (r.page.next === null) break
          cursor = r.page.next
        }
        ms.push(performance.now() - t0)
      }
      console.log(
        `MEASURE ${name} shard ${s.slice(-6)}: one part of ${L} reads its key range (local): ${ms.map((x) => x.toFixed(0)).join(' / ')} ms, ${mib(scanned / 3)} MiB scanned per read in ${(calls / 3).toFixed(0)} call(s), ${mib(kept / 3)} MiB kept; ` +
          `${((scanned / 3 / 2 ** 20) / (ms.reduce((a, b) => a + b, 0) / 3 / 1000)).toFixed(0)} MiB/s; a split of ${L} whose tail does not fit asks the shard for ${L + 1} such scans`,
      )
    }
  }
}

/** Review of D54, M-2 (the reviewer's measurement, at two sizes): the coordinator's memory cutting a tail that fits, and that of the rest read by parts. */
async function cutMemory(): Promise<void> {
  const BASE = Date.UTC(2026, 9, 1, 12)
  for (const n of [20_000, 60_000]) {
    const w = await world()
    const t = w.a
    for (const s of w.shards) await shardOf(w, s).configure({ tenantMaxBytes: 256 << 20 })
    await setLimits(t, {})
    for (let s = 0; s < 3; s++) {
      for (let c = 0; c < n; c += 5000) {
        await write(t, Array.from({ length: 5000 }, (_, k) => ({ labels: { __name__: 'rv_big', job: 'j', instance: 'i', k: `series-${String(c + k).padStart(6, '0')}` }, samples: [[BASE + s * 15_000, s] as [number, number]] })))
      }
    }
    const q = { query: 'sum(rv_big)', time: sec(BASE + 60_000) }
    // The reference, in one place with the series and sample limits raised (60,000 series are over one place's).
    await setLimits(t, { maxSeries: 200_000, maxSamples: 10_000_000 })
    engine.reset()
    const one = await api(t.key, '/api/v1/query', q)
    const want = await one.text()
    await setLimits(t, {})
    const tail = cost(one, 'Tail-Bytes')
    console.log(`MEASURE cut ${n} series: tail ${mib(tail)} MiB; one place (limits raised, the reference): HTTP ${one.status}, coordinator WASM ${mib(cost(one, 'Wasm-Memory-Bytes'))} MiB, ${want.slice(0, 120)}`)
    hooks.forceLeaves = 4
    hooks.sequentialLeaves = true
    leafHooks.resetBeforeEvaluate = true
    try {
      for (const [label, cap] of [['the tail fits, cut at the coordinator', undefined], ['the tail over the cap (1 B), the rest read by the parts', 1]] as const) {
        if (cap === undefined) delete hooks.tailCap
        else hooks.tailCap = cap
        for (let i = 0; i < 3; i++) {
          engine.reset()
          console.log(`MEASURE mark ${Date.now()} start ${n} ${label} ${i}`)
          const t0 = performance.now()
          const res = await api(t.key, '/api/v1/query', q)
          const body = await res.text()
          const wall = performance.now() - t0
          console.log(`MEASURE mark ${Date.now()} end ${n} ${label} ${i}`)
          console.log(
            `MEASURE cut ${n} series, ${label}, 4 leaves (local), run ${i}: HTTP ${res.status}, same body ${body === want}, ${res.headers.get('X-Viz-Tail-Mode')}, wall ${wall.toFixed(0)} ms, ` +
              `coordinator WASM ${mib(cost(res, 'Wasm-Memory-Bytes'))} MiB, leaf peak WASM ${mib(cost(res, 'Leaf-Peak-Wasm-Bytes'))} MiB, RPC ${mib(cost(res, 'Rpc-Bytes'))} MiB, shard calls ${cost(res, 'Shard-Calls')}`,
          )
        }
      }
    } finally {
      delete hooks.forceLeaves
      delete hooks.sequentialLeaves
      delete hooks.tailCap
      delete leafHooks.resetBeforeEvaluate
    }
  }
}

function shardOf(_w: World, name: string) {
  return env.SHARD.get(env.SHARD.idFromName(name))
}
