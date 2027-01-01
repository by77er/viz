/**
 * Traces and logs through the query Worker (README, "Traces and logs"): Tempo's and Loki's
 * HTTP APIs over files the stage-1 encoders wrote and tails of span and log shards, against
 * the answers of the engines' IN-MEMORY sources on the same data.
 *
 * Fixtures (`tools/gen-signal-fixtures.sh`, git-ignored): per seed, `VZB1` span and log batches
 * that edge's own decoders made from OTLP and Loki push requests (`edge/scripts/otel-corpus.mjs`),
 * the first 70 % flushed into three units by `viz_storage::encode_spans`/`encode_logs`, and
 * cases with the answers `viz_traceql::MemSource` and `viz_logql::MemSource` give over every
 * batch (`engine/wasm-query/examples/signal_fixtures.rs`). Here every batch is appended to the
 * tenant's `{pool}/traces/0` or `{pool}/logs/0` shard, in order, as edge would, and each unit's
 * files go to R2 and to the ledger through `addUnit` (the ledger accepts the tables through the
 * test-only change of `vitest.ledger.ts`), so the tail is what lies above the units' watermark.
 */
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { FileEntry, LiveFile } from '../../contracts/ledger'
import { encodeLogBatch } from '../../engine/wasm/test/signal'
import { clearLimitsCache } from '../src/config'
import { Lease, type Planned, hooks, reserveBytes } from '../src/coordinator'
import query, { engine } from '../src/index'
import { LOG_METADATA_VALUE_BYTES, shardSignalFilter, signalOfShard } from '../src/shards'
import { coalesceReads, openWaveSessions, readsInWaves, split } from '../src/signals'
import { tailHooks } from '../src/tail'
import seed1 from './fixtures/signals/seed-1.json'
import seed2 from './fixtures/signals/seed-2.json'
import seed3 from './fixtures/signals/seed-3.json'
import { type Case, type Fixture, appendBatches, flushSignals, load, loadSignal, unb64 } from './signals-load'
import { type Tenant, type World, api, cost, expected, ingest, ledgerOf, run, shardOf, QUERIES, world } from './world'

const SEEDS = [seed1, seed2, seed3] as unknown as Fixture[]

/** Tempo's body without its `metrics` (what was inspected: the read path reads less than the in-memory source holds, by design). */
function withoutMetrics(s: string): string {
  const at = s.lastIndexOf(',"metrics":{')
  if (at < 0) return s
  const end = s.indexOf('}', at) + 1
  return s.slice(0, at) + s.slice(end)
}

async function call(key: string, c: Case, extra: Record<string, string> = {}): Promise<Response> {
  return api(key, c.path, c.params, { headers: extra })
}

/** Check one case's answer against the in-memory one; returns a description of the difference, or null. */
async function check(res: Response, c: Case): Promise<string | null> {
  const text = await res.text()
  if (res.status !== c.status) return `${c.id}: status ${res.status} (${text.slice(0, 200)}), expected ${c.status}`
  if (c.compare === 'status') return null
  if (c.compare === 'tempo') return withoutMetrics(text) === c.body ? null : `${c.id}: ${withoutMetrics(text).slice(0, 300)}\n   expected ${String(c.body).slice(0, 300)}`
  if (c.compare === 'text-data') {
    const want = `{"status":"success","data":${c.body as string}}`
    return text === want ? null : `${c.id}: ${text.slice(0, 300)}\n   expected ${want.slice(0, 300)}`
  }
  try {
    expect(JSON.parse(text)).toEqual(c.body)
    return null
  } catch {
    // Where the two first differ, with some context.
    const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v)
    const a = JSON.stringify(canon(JSON.parse(text)))
    const b = JSON.stringify(canon(c.body))
    let k = 0
    while (k < a.length && a[k] === b[k]) k++
    return `${c.id}: differs at ${k}: …${a.slice(Math.max(0, k - 150), k + 150)}\n   expected …${b.slice(Math.max(0, k - 150), k + 150)}`
  }
}

async function runAll(t: Tenant, fx: Fixture, extra: Record<string, string> = {}): Promise<{ failures: string[]; skipped: number; listed: number }> {
  const failures: string[] = []
  let skipped = 0
  let listed = 0
  for (const c of fx.cases) {
    const res = await call(t.key, c, extra)
    skipped += cost(res, 'Files-Skipped')
    listed += cost(res, 'Files-Listed')
    const d = await check(res, c)
    if (d) failures.push(d)
  }
  return { failures, skipped, listed }
}

afterEach(() => {
  delete hooks.signalPruning
  delete hooks.signalBlooms
  delete hooks.signalWaveFiles
  delete hooks.signalSpanWaveFiles
  delete hooks.beforeLeafCall
  delete hooks.resetWasmAbove
  delete hooks.maxBloomReads
  delete hooks.afterPlan
  delete hooks.alterTail
  delete hooks.tailCap
  delete tailHooks.previousRelease
  delete tailHooks.alter
  clearLimitsCache()
})

beforeAll(() => {
  // A fixture is a whole corpus: make sure it is the one this file was written for.
  for (const fx of SEEDS) expect(fx.cases.length).toBeGreaterThan(80)
})

describe('traces and logs: every endpoint equals the in-memory engines', () => {
  for (const [i, fx] of SEEDS.entries()) {
    it(`seed ${fx.seed}: ${fx.counts.spans} spans in ${fx.counts.traces} traces, ${fx.counts.logs} log rows; another tenant's data in the same shards`, async () => {
      const w = await world()
      await load(w, w.a, fx)
      // Tenant b's data (the next seed) shares every shard object and the bucket.
      await load(w, w.b, SEEDS[(i + 1) % SEEDS.length]!)
      const a = await runAll(w.a, fx)
      expect(a.failures).toEqual([])
      // Pruning by the index fragments did prune.
      expect(a.skipped).toBeGreaterThan(0)
      const b = await runAll(w.b, SEEDS[(i + 1) % SEEDS.length]!)
      expect(b.failures).toEqual([])
    })
  }
})

describe('pruning', () => {
  it('on and off give identical answers (every file whole, every span hour, no time pruning)', async () => {
    const fx = SEEDS[0]!
    const w = await world()
    await load(w, w.a, fx)
    const on = await runAll(w.a, fx)
    expect(on.failures).toEqual([])
    hooks.signalPruning = false
    const off = await runAll(w.a, fx)
    expect(off.failures).toEqual([])
    expect(off.skipped).toBe(0)
    expect(on.skipped).toBeGreaterThan(0)
  })

  it('trace by ID reads the trace_index row groups that can hold the id and the span hours its fragments name, and less than without pruning', async () => {
    const fx = SEEDS[1]!
    const w = await world()
    await load(w, w.a, fx)
    let pruned = 0
    let whole = 0
    for (const c of fx.cases.filter((x) => x.id.startsWith('trace/') && x.status === 200)) {
      const res = await call(w.a.key, c)
      expect(await check(res, c)).toBeNull()
      expect(res.headers.get('X-Viz-Pruning')).toBe('hours')
      pruned += cost(res, 'Bytes-Read')
      hooks.signalPruning = false
      const off = await call(w.a.key, c)
      expect(await check(off, c)).toBeNull()
      expect(off.headers.get('X-Viz-Pruning')).toBe('off')
      whole += cost(off, 'Bytes-Read')
      delete hooks.signalPruning
    }
    expect(pruned).toBeLessThan(whole / 2)
  })
})

describe('tenancy', () => {
  it('the tenant comes from the key only: headers and parameters naming another tenant change nothing', async () => {
    const fx = SEEDS[2]!
    const w = await world()
    await load(w, w.a, fx)
    await load(w, w.b, SEEDS[0]!)
    const sample = fx.cases.filter((_, k) => k % 7 === 0)
    for (const c of sample) {
      for (const extra of [{ 'X-Scope-OrgID': w.b.name }, { 'X-Viz-Tenant': w.b.name }] as Record<string, string>[]) {
        expect(await check(await call(w.a.key, c, extra), c)).toBeNull()
      }
      const withParam: Case = { ...c, params: [...c.params, ['tenant', w.b.name], ['orgId', w.b.name]] }
      expect(await check(await call(w.a.key, withParam), c)).toBeNull()
    }
  })

  it('a key without the read scope is 403, no key is 401', async () => {
    const w = await world()
    const c = SEEDS[0]!.cases[0]!
    expect((await api(null, c.path, c.params)).status).toBe(401)
    const { makeKey } = await import('../../edge/test/helpers')
    const writeOnly = await makeKey(w.a.name, { scopes: ['write'] })
    for (const path of ['/api/search', '/loki/api/v1/labels']) expect((await api(writeOnly, path, [])).status).toBe(403)
  })
})

/** A case of each kind, for the cap tests. */
const pick = (fx: Fixture, prefix: string): Case => fx.cases.find((c) => c.id.startsWith(prefix) && c.status === 200)!

describe('trace by ID by membership (D81)', () => {
  it('the bloom filters change no answer, rule out the flush units that do not hold the trace, and are not used where a file names none', async () => {
    for (const fx of SEEDS) {
      const w = await world()
      await load(w, w.a, fx)
      const named = fx.spans.units.flatMap((u) => u.files).filter((f) => f.table !== 'logs').every((f) => f.index.includes('"bf":['))
      const unnamed = fx.spans.units.flatMap((u) => u.files).every((f) => !f.index.includes('"bf":'))
      // Either the fixtures were written by this release's writer (every row group names its
      // filter) or before D81 (none does): both are read.
      expect(named || unnamed).toBe(true)
      let probedFiles = 0
      let ruledOut = 0
      let withBlooms = 0
      let without = 0
      for (const c of fx.cases.filter((x) => x.id.startsWith('trace/'))) {
        const res = await call(w.a.key, c)
        expect(await check(res, c)).toBeNull()
        probedFiles += cost(res, 'Bloom-Files')
        ruledOut += cost(res, 'Bloom-Skipped')
        withBlooms += cost(res, 'Bytes-Read')
        hooks.signalBlooms = false
        const off = await call(w.a.key, c)
        expect(await check(off, c)).toBeNull()
        expect(cost(off, 'Bloom-Files')).toBe(0)
        without += cost(off, 'Bytes-Read')
        delete hooks.signalBlooms
      }
      if (unnamed) {
        expect([fx.seed, probedFiles, withBlooms]).toEqual([fx.seed, 0, without])
      } else {
        expect(probedFiles).toBeGreaterThan(0)
        expect(ruledOut).toBeGreaterThan(0)
        expect(withBlooms).toBeLessThan(without)
      }
    }
  })
})

describe('trace by ID over units this release wrote (D81: every row group names its filter)', () => {
  // The seeds' fixtures were written before D81 (no `bf`), so the filters are exercised here on
  // units flushed through the real writer: six units over the same two seconds, four traces each,
  // their ids interleaved (unit u holds 0x100 + 6k + u), so neither time nor id ranges rule a unit out.
  async function written(): Promise<{ w: World; t: World['a']; c: Case }> {
    const w = await world()
    const t = w.a
    const T = 1_795_000_000_000 // ms
    const ns = (ms: number) => String(BigInt(ms) * 1_000_000n)
    const hex = (n: number, len: number) => n.toString(16).padStart(len, '0')
    for (let u = 0; u < 6; u++) {
      const spans = [0, 1, 2, 3].flatMap((k) => [0, 1].map((p) => ({ traceId: hex(0x100 + k * 6 + u, 32), spanId: hex((0x100 + k * 6 + u) * 8 + p + 1, 16), name: `op-${p}`, kind: 2, startTimeUnixNano: ns(T + u + p * 1000), endTimeUnixNano: ns(T + u + p * 1000 + 500) })))
      const body = JSON.stringify({ resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'svc' } }] }, scopeSpans: [{ scope: { name: 't' }, spans }] }] })
      const res = await exports.default.fetch('https://viz.test/v1/traces', { method: 'POST', headers: { Authorization: `Bearer ${t.key}`, 'Content-Type': 'application/json' }, body })
      expect(res.status).toBe(200)
      await flushSignals(w, t)
    }
    const c: Case = { id: 'written', path: `/api/traces/${hex(0x100 + 1 * 6 + 2, 32)}`, params: [], status: 200, body: null, compare: 'status' }
    return { w, t, c }
  }

  it('reads only the unit that holds the trace, from both tables, and answers as without the filters', async () => {
    const { t, c } = await written()
    const on = await call(t.key, c)
    const body = await on.text()
    expect([on.status, (JSON.parse(body) as { batches: { scopeSpans: { spans: unknown[] }[] }[] }).batches.flatMap((b) => b.scopeSpans.flatMap((s) => s.spans)).length]).toEqual([200, 2])
    hooks.signalBlooms = false
    const off = await call(t.key, c)
    delete hooks.signalBlooms
    expect([off.status, await off.text()]).toEqual([200, body])
    // Filters on: one trace_index file and one spans file (each table's filters ruled out the other
    // five units); off: every unit of the bound in both tables.
    expect([cost(on, 'Files-Read'), cost(on, 'Bloom-Files') >= 12, cost(on, 'Bloom-Skipped') >= 10, cost(off, 'Files-Read'), cost(off, 'Bloom-Files')]).toEqual([2, true, true, 12, 0])
  })

  it('past the cap on bloom range reads a table is not probed: its row groups are read as planned, the same answer (review of D81 m-3)', async () => {
    const { t, c } = await written()
    const on = await call(t.key, c)
    const body = await on.text()
    expect(cost(on, 'Bloom-Unprobed')).toBe(0)
    hooks.maxBloomReads = 5
    const over = await call(t.key, c)
    expect([over.status, await over.text()]).toEqual([200, body])
    // Six filters a table: neither table is probed, every unit is read.
    expect([cost(over, 'Bloom-Unprobed'), cost(over, 'Bloom-Files'), cost(over, 'Files-Read')]).toEqual([12, 0, 12])
  })

  it('past the cap the closest filters of a file are read together: at most cap reads, every filter covered, the fewest extra bytes (S17)', () => {
    const f = (key: string) => ({ key, bytes: 1 << 20 })
    const reads: Planned[] = [
      { f: f('a'), read: [[1000, 10], [100, 10], [300, 10], [120, 10]] },
      { f: f('b'), read: [[0, 50], [5000, 50]] },
      { f: f('c'), read: 'whole' },
    ]
    expect(coalesceReads(reads, 7)).toBe(reads)
    // 7 reads, cap 5: the two smallest gaps (a: 110..120, then a: 130..300) are joined.
    expect(coalesceReads(reads, 5).map((r) => r.read)).toEqual([[[100, 210], [1000, 10]], [[0, 50], [5000, 50]], 'whole'])
    // Cap 3: every gap of a file joined, a whole read stays one; the cap cannot go under one a file.
    expect(coalesceReads(reads, 3).map((r) => r.read)).toEqual([[[100, 910]], [[0, 5050]], 'whole'])
    expect(coalesceReads(reads, 1).map((r) => r.read)).toEqual([[[100, 910]], [[0, 5050]], 'whole'])
    for (let cap = 1; cap <= 8; cap++) {
      const out = coalesceReads(reads, cap)
      for (const [i, r] of reads.entries()) {
        if (!Array.isArray(r.read)) continue
        const got = out[i]!.read as [number, number][]
        for (const [o, l] of r.read) expect(got.some(([a, n]) => a <= o && o + l <= a + n)).toBe(true)
      }
    }
  })

  it('max_fetch_bytes under the bloom filters themselves: refused before they are fetched', async () => {
    const { t, c } = await written()
    await env.CONFIG.put(`limits:${t.name}`, JSON.stringify({ maxFetchBytes: 16 }))
    clearLimitsCache()
    const res = await call(t.key, c)
    expect([res.status, /max_fetch_bytes: the trace_index bloom filters to read/.test(await res.text()), cost(res, 'Bytes-Read'), cost(res, 'R2-Gets') + cost(res, 'Cache-Hits')]).toEqual([422, true, 0, 0])
  })
})

describe('searches read trace_index in waves (D81)', () => {
  /** The cases whose answers need the traces' extents: searches and whole-trace metrics. */
  const traceCases = (fx: Fixture): Case[] => fx.cases.filter((c) => c.id.startsWith('search/') || c.id.startsWith('metrics'))

  it('one file a wave: every search and metrics answer as read at once, in more waves than files', async () => {
    for (const fx of SEEDS) {
      const w = await world()
      await load(w, w.a, fx)
      const cases = traceCases(fx)
      expect(cases.length).toBeGreaterThan(30)
      hooks.signalWaveFiles = 1
      let waves = 0
      let searches = 0
      for (const c of cases) {
        const res = await call(w.a.key, c)
        if (c.id.startsWith('search/') && c.status === 200) {
          searches++
          // Every search found something to read around: pass 1 and pass 3 at least, a file each.
          expect([c.id, cost(res, 'Index-Waves') >= 2]).toEqual([c.id, true])
        }
        waves += cost(res, 'Index-Waves')
        expect(await check(res, c)).toBeNull()
      }
      expect(searches).toBeGreaterThan(20)
      delete hooks.signalWaveFiles
      // Read at once (it fits): no wave.
      for (const c of cases.slice(0, 5)) {
        const res = await call(w.a.key, c)
        expect([c.id, cost(res, 'Index-Waves')]).toEqual([c.id, 0])
        expect(await check(res, c)).toBeNull()
      }
      expect(waves).toBeGreaterThan(searches * 2)
    }
  })

  it('a search or whole-trace metrics query whose trace_index round does not fit max_fetch_bytes or max_files at once reads it in waves; trace by ID never does', () => {
    const limits = { maxFetchBytes: 1000, maxFiles: 3 }
    const r = (bytes: number, files: number) => ({ bytes, files: Array.from({ length: files }) })
    expect([readsInWaves(limits, r(1000, 3), false), readsInWaves(limits, r(1001, 3), false), readsInWaves(limits, r(1000, 4), false)]).toEqual([false, true, true])
    expect([readsInWaves(limits, r(1001, 3), true), readsInWaves(limits, r(1000, 4), true)]).toEqual([false, false])
    hooks.signalWaveFiles = 1
    expect([readsInWaves(limits, r(0, 0), false), readsInWaves(limits, r(0, 0), true)]).toEqual([true, false])
  })

  it('a file larger than a wave is handed over a few row groups at a time, each with its footer (ABI 10)', () => {
    const f = { key: 'k', bytes: 400 } as LiveFile
    const plan = { rows: 30, read: 'whole' as const, groups: [[4, 100], [104, 100], [204, 100]] as [number, number][], foot: [304, 50] as [number, number] }
    expect(split({ f, plan }, 400)).toEqual([{ f, plan }])
    expect(split({ f, plan }, 260).map((x) => x.plan.read)).toEqual([[[4, 100], [104, 100], [304, 50]], [[204, 100], [304, 50]]])
    expect(split({ f, plan }, 100).map((x) => x.plan.read)).toEqual([[[4, 100], [304, 50]], [[104, 100], [304, 50]], [[204, 100], [304, 50]]])
    // Without the groups (an engine before ABI 10): as planned.
    expect(split({ f, plan: { rows: 30, read: 'whole' } }, 100)).toEqual([{ f, plan: { rows: 30, read: 'whole' } }])
  })

  it('one trace_index row group with its footer larger than max_fetch_bytes: refused before anything is fetched (the fixtures\' tails are larger than their trace_index, so a wave that fits and an at-once read that does not cannot both be made from them)', async () => {
    const fx = SEEDS[0]!
    const w = await world()
    await load(w, w.a, fx)
    const index = fx.spans.units.flatMap((u) => u.files).filter((f) => f.table === 'trace_index')
    // The least one hand-over can be: a row group and the footer, from the fragments.
    const least = Math.max(...index.map((f) => {
      const frag = JSON.parse(f.index) as { rg: { len: number }[]; foot: [number, number] }
      return Math.max(...frag.rg.map((g) => g.len)) + frag.foot[1]
    }))
    const c = pick(fx, 'search/1/')
    await env.CONFIG.put(`limits:${w.a.name}`, JSON.stringify({ maxFetchBytes: least - 1 }))
    clearLimitsCache()
    const res = await call(w.a.key, c)
    expect([res.status, /max_fetch_bytes: one row group of a trace_index file with its footer/.test(await res.text()), cost(res, 'R2-Gets') + cost(res, 'Cache-Hits'), cost(res, 'Tail-Bytes')]).toEqual([422, true, 0, 0])
  })

  it('flush units apart in time: a trace with a piece before the window and one in it, and one that straddles the window, are answered the same in waves (each pass its own row groups, waves cut by bytes) as at once, with nothing unflushed', async () => {
    const w = await world()
    const t = w.a
    const T = 1_795_000_000_000 // ms
    const ns = (ms: number) => String(BigInt(ms) * 1_000_000n)
    const hex = (n: number, len: number) => n.toString(16).padStart(len, '0')
    // Traces: A has a span 40 min before the window and one in it; B one 40 min before and one
    // 30 min after (none in it); C only in the window; D 3 h before (outside the 2 h margin);
    // ten more traces, one span each in a unit of its own inside the margin (five before the
    // window, five after it, none within 40 min of it), none found.
    const spans = (list: [trace: number, span: number, atMs: number][]) =>
      JSON.stringify({ resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'svc' } }] }, scopeSpans: [{ scope: { name: 't' }, spans: list.map(([tr, sp, at]) => ({ traceId: hex(tr, 32), spanId: hex(sp, 16), name: `op-${sp}`, kind: 2, startTimeUnixNano: ns(at), endTimeUnixNano: ns(at + 1000) })) }] }] })
    const units: [number, number, number][][] = [
      [[0xd, 1, T - 180 * 60_000]],
      [[0xa, 2, T - 40 * 60_000], [0xb, 3, T - 40 * 60_000 + 500]],
      [[0xa, 4, T + 10_000], [0xc, 5, T + 20_000]],
      [[0xb, 6, T + 30 * 60_000]],
      ...[-110, -100, -90, -80, -70, 50, 60, 70, 80, 90].map((m, i): [number, number, number][] => [[0x20 + i, 0x20 + i, T + m * 60_000]]),
    ]
    for (const u of units) {
      const res = await exports.default.fetch('https://viz.test/v1/traces', { method: 'POST', headers: { Authorization: `Bearer ${t.key}`, 'Content-Type': 'application/json' }, body: spans(u) })
      expect(res.status).toBe(200)
      await flushSignals(w, t)
    }
    const c: Case = { id: 'synthetic', path: '/api/search', params: [['q', '{ }'], ['start', String(T / 1000)], ['end', String(T / 1000 + 60)], ['limit', '20'], ['spss', '10']], status: 200, body: null, compare: 'status' }
    const at = await call(t.key, c)
    const body = await at.text()
    expect([at.status, cost(at, 'Index-Waves'), cost(at, 'Tail-Bytes')]).toEqual([200, 0, 0])
    const found = (JSON.parse(body) as { traces: { traceID: string; spanSets?: { matched: number }[]; spanSet?: { matched: number } }[] }).traces
    // A, B and C are found; D lies outside the margin.
    expect(found.map((x) => x.traceID.replace(/^0+/, '')).sort()).toEqual(['a', 'b', 'c'])
    // In waves, one file at a time.
    hooks.signalWaveFiles = 1
    const waved = await call(t.key, c)
    expect([waved.status, await waved.text()]).toEqual([200, body])
    // Pass 1: the window's unit and the 6 after it; pass 2: the 6 before; pass 3: all 13 in the margin.
    expect(cost(waved, 'Index-Waves')).toBe(7 + 6 + 13)
    delete hooks.signalWaveFiles
    // In waves because the bound's trace_index does not fit max_fetch_bytes at once: the cap is the
    // span files the found traces lie in (units 2 to 4), which the span round must read at once.
    const listed = async (table: 'trace_index' | 'spans', lo: number, hi: number) => (await ledgerOf(t).plan({ table, minTs: lo, maxTs: hi })).files.map((f) => f.bytes)
    const index = await listed('trace_index', T - 120 * 60_000, T + 60_000 + 120 * 60_000)
    const spanBytes = (await listed('spans', T - 41 * 60_000, T + 31 * 60_000)).reduce((a, n) => a + n, 0)
    const limit = spanBytes + 64
    expect([index.length, index.reduce((a, n) => a + n, 0) > limit, Math.max(...index) < limit]).toEqual([13, true, true])
    await env.CONFIG.put(`limits:${t.name}`, JSON.stringify({ maxFetchBytes: limit }))
    clearLimitsCache()
    const capped = await call(t.key, c)
    expect([capped.status, await capped.text()]).toEqual([200, body])
    // Waves cut by bytes: more than one a pass, fewer than a file each.
    expect(cost(capped, 'Index-Waves')).toBeGreaterThan(3)
    expect(cost(capped, 'Index-Waves')).toBeLessThan(26)
  })

  it('in waves, the tail may take only what the largest trace_index hand-over leaves of max_fetch_bytes', async () => {
    const fx = SEEDS[0]!
    const w = await world()
    await load(w, w.a, fx)
    const c = pick(fx, 'search/1/')
    hooks.signalWaveFiles = 1
    const free = await call(w.a.key, c)
    expect(free.status).toBe(200)
    const tail = cost(free, 'Tail-Bytes')
    const least = Math.max(...fx.spans.units.flatMap((u) => u.files).filter((f) => f.table === 'trace_index').map((f) => {
      const frag = JSON.parse(f.index) as { rg: { len: number }[]; foot: [number, number] }
      return Math.max(...frag.rg.map((g) => g.len)) + frag.foot[1]
    }))
    // Room for the tail alone, not for the tail and the largest hand-over: refused at the tail, before any wave.
    await env.CONFIG.put(`limits:${w.a.name}`, JSON.stringify({ maxFetchBytes: tail + least - 1 }))
    clearLimitsCache()
    const res = await call(w.a.key, c)
    expect([res.status, /unflushed span batches that overlap/.test(await res.text()), cost(res, 'Index-Waves')]).toEqual([422, true, 0])
  })

  it('the passes together are bounded by max_query_fetch_bytes and max_query_files, refused before anything is fetched', async () => {
    const fx = SEEDS[1]!
    const w = await world()
    await load(w, w.a, fx)
    hooks.signalWaveFiles = 1
    const c = pick(fx, 'search/0/')
    for (const [limits, name] of [[{ maxQueryFetchBytes: 8000 }, 'max_query_fetch_bytes'], [{ maxQueryFiles: 3 }, 'max_query_files']] as const) {
      await env.CONFIG.put(`limits:${w.a.name}`, JSON.stringify(limits))
      clearLimitsCache()
      const res = await call(w.a.key, c)
      const text = await res.text()
      expect([name, res.status, text.includes(name), cost(res, 'R2-Gets') + cost(res, 'Cache-Hits'), cost(res, 'Tail-Bytes')]).toEqual([name, 422, true, 0, 0])
    }
  })
})

describe('trace by ID as protobuf (Accept: application/protobuf; S17: Grafana 12.3 asks for it)', () => {
  /** A length-delimited field 1's contents (v2 wraps v1's message in it). */
  const field1 = (b: Uint8Array): Uint8Array => {
    expect(b[0]).toBe(0x0a)
    let n = 0
    let shift = 0
    let at = 1
    for (;;) {
      const x = b[at++]!
      n += (x & 0x7f) * 2 ** shift
      shift += 7
      if (x < 0x80) break
    }
    expect(at + n).toBe(b.length)
    return b.subarray(at)
  }

  it('v1 and v2: read back by edge\'s OTLP decoder (another reader) as an export request, the trace answers again as the same JSON', async () => {
    for (const fx of SEEDS) {
      const w = await world()
      await load(w, w.a, fx)
      let checked = 0
      for (const c0 of fx.cases.filter((x) => x.id.startsWith('trace/') && x.status === 200)) for (const c of [c0, { ...c0, path: c0.path.replace('/api/traces/', '/api/v2/traces/') }]) {
        const asJson = await (await call(w.a.key, c)).text()
        const res = await call(w.a.key, c, { Accept: 'application/protobuf' })
        expect([c.id, res.status, res.headers.get('Content-Type')]).toEqual([c.id, 200, 'application/protobuf'])
        const bytes = new Uint8Array(await res.arrayBuffer())
        const body = c.path.startsWith('/api/v2/') ? field1(bytes) : bytes
        // Tenant b: a tenant of its own, so its answer holds only what this body carried.
        const t = (await world()).a
        const sent = await exports.default.fetch('https://viz.test/v1/traces', { method: 'POST', headers: { Authorization: `Bearer ${t.key}`, 'Content-Type': 'application/x-protobuf' }, body: body as Uint8Array<ArrayBuffer> })
        expect([c.id, sent.status, (await sent.arrayBuffer()).byteLength]).toEqual([c.id, 200, 0])
        expect([c.id, await (await call(t.key, c)).text()]).toEqual([c.id, asJson])
        checked++
      }
      expect(checked).toBeGreaterThan(10)
    }
  })

  it('values at their defaults (a zero int, false, an empty string, a zero double), a negative int, and doubles that are not numbers survive the round trip', async () => {
    const w = await world()
    const kv = (key: string, value: Record<string, unknown>) => ({ key, value })
    const attrs = [kv('zero', { intValue: '0' }), kv('neg', { intValue: '-5' }), kv('no', { boolValue: false }), kv('empty', { stringValue: '' }), kv('d0', { doubleValue: 0 }), kv('nan', { doubleValue: 'NaN' }), kv('inf', { doubleValue: '-Infinity' }), kv('arr', { arrayValue: { values: [{ intValue: '0' }, { stringValue: 'x' }] } }), kv('kv', { kvlistValue: { values: [kv('in', { boolValue: true })] } })]
    const T = 1_795_000_000_000
    const body = JSON.stringify({ resourceSpans: [{ resource: { attributes: [kv('service.name', { stringValue: 'svc' }), ...attrs] }, scopeSpans: [{ scope: { name: 's', version: '1' }, spans: [{ traceId: 'ab'.repeat(16), spanId: 'cd'.repeat(8), name: 'op', kind: 3, startTimeUnixNano: String(BigInt(T) * 1_000_000n), endTimeUnixNano: String(BigInt(T + 5) * 1_000_000n), attributes: attrs, events: [{ timeUnixNano: String(BigInt(T + 1) * 1_000_000n), name: 'e', attributes: attrs }], status: { code: 2, message: 'm' } }] }] }] })
    const sent = await exports.default.fetch('https://viz.test/v1/traces', { method: 'POST', headers: { Authorization: `Bearer ${w.a.key}`, 'Content-Type': 'application/json' }, body })
    expect(sent.status).toBe(200)
    for (const path of ['/api/traces/' + 'ab'.repeat(16), '/api/v2/traces/' + 'ab'.repeat(16)]) {
      const c: Case = { id: path, path, params: [], status: 200, body: null, compare: 'status' }
      const asJson = await (await call(w.a.key, c)).text()
      expect(asJson).toContain('"intValue":"0"')
      expect(asJson).toContain('"doubleValue":"NaN"')
      const res = await call(w.a.key, c, { Accept: 'application/protobuf' })
      const bytes = new Uint8Array(await res.arrayBuffer())
      const t = (await world()).a
      const back = await exports.default.fetch('https://viz.test/v1/traces', { method: 'POST', headers: { Authorization: `Bearer ${t.key}`, 'Content-Type': 'application/x-protobuf' }, body: (path.includes('/v2/') ? field1(bytes) : bytes) as Uint8Array<ArrayBuffer> })
      expect([path, back.status, (await back.arrayBuffer()).byteLength]).toEqual([path, 200, 0])
      expect([path, await (await call(t.key, c)).text()]).toEqual([path, asJson])
    }
  })

  it('JSON without the header, and with another Accept; a trace not found is 404 either way', async () => {
    const fx = SEEDS[1]!
    const w = await world()
    await load(w, w.a, fx)
    const c = pick(fx, 'trace/')
    for (const accept of [undefined, 'application/json', '*/*', 'application/protobuf;q=0, application/json', 'application/protobuf; q=0.000']) {
      const res = await call(w.a.key, c, accept ? { Accept: accept } : {})
      expect([accept, res.headers.get('Content-Type'), res.headers.get('Vary')]).toEqual([accept, 'application/json', 'Origin, Accept-Encoding, Accept'])
      expect(await check(res, c)).toBeNull()
    }
    expect((await call(w.a.key, c, { Accept: 'application/protobuf;q=0.5' })).headers.get('Content-Type')).toBe('application/protobuf')
    const missing: Case = { ...c, path: c.path.replace(/traces\/[0-9a-f]+/, `traces/${'7'.repeat(32)}`) }
    expect((await call(w.a.key, missing, { Accept: 'application/protobuf' })).status).toBe(404)
  })
})

describe('caps: refused before anything is fetched, or by the engine as it decodes', () => {
  async function capped(limits: Record<string, number>): Promise<{ w: World; fx: Fixture }> {
    const fx = SEEDS[0]!
    const w = await world()
    await load(w, w.a, fx)
    await env.CONFIG.put(`limits:${w.a.name}`, JSON.stringify(limits))
    clearLimitsCache()
    return { w, fx }
  }

  it('max_fetch_bytes', async () => {
    const { w, fx } = await capped({ maxFetchBytes: 4096 })
    for (const prefix of ['search/0/', 'loki/0/', 'trace/0', 'metrics/0', 'tags/v1', 'loki-labels']) {
      const res = await call(w.a.key, pick(fx, prefix))
      const text = await res.text()
      expect([prefix, res.status, /max_fetch_bytes/.test(text)]).toEqual([prefix, 422, true])
      // Refused from the ledger's sizes: nothing was read from R2, but for trace by ID its
      // bloom filters (D81: they decide which row groups are read, so they come first; their
      // bytes are checked against the cap before they are fetched).
      if (prefix === 'trace/0') expect(cost(res, 'Bytes-Read')).toBe(cost(res, 'Bloom-Bytes'))
      else expect(cost(res, 'R2-Gets') + cost(res, 'Cache-Hits')).toBe(0)
    }
  })

  it('max_files: a log query is refused; a search reads its files a wave at a time (review of D81: ABI 11 reads span files in waves too)', async () => {
    const { w, fx } = await capped({ maxFiles: 1 })
    const logs = await call(w.a.key, pick(fx, 'loki/0/'))
    expect([logs.status, /max_files/.test(await logs.text())]).toEqual([422, true])
    const c = pick(fx, 'search/0/')
    const search = await call(w.a.key, c)
    expect([cost(search, 'Index-Waves') > 0, cost(search, 'Span-Waves') > 0]).toEqual([true, true])
    expect(await check(search, c)).toBeNull()
  })

  it('max_spans and max_log_rows: from the fragments before any fetch when rows certain to be held pass the cap, else by the engine (D81)', async () => {
    const { w, fx } = await capped({ maxSpans: 10, maxLogRows: 10 })
    // A log query whose row groups lie wholly inside its range holds their rows for certain and is
    // refused before any log file is fetched (max_log_rows); one whose groups straddle the range is
    // refused by the engine as it holds the 11th row (max_rows). Which one depends on where the
    // corpus's times fall against the case's range; both are 422 and name the cap.
    const logs = await call(w.a.key, pick(fx, 'loki/0/'))
    const text = await logs.text()
    const before = /max_log_rows/.test(text)
    expect([logs.status, before || /max_rows/.test(text)]).toEqual([422, true])
    if (before) expect(cost(logs, 'R2-Gets') + cost(logs, 'Cache-Hits')).toBe(0)
    // A search's span row groups reach outside the found traces' pieces (D81: only the spans that
    // start inside those are held), so the fragments cannot say; the engine refuses it as it holds
    // the 11th span, having read no more than the plan's bytes.
    const search = await call(w.a.key, pick(fx, 'search/0/'))
    expect([search.status, (await search.text()).includes('max_spans')]).toEqual([422, true])
    // The span files were fetched: the pre-check did not refuse it on rows it would not hold.
    const indexBytes = fx.spans.units.flatMap((u) => u.files).filter((f) => f.table === 'trace_index').reduce((a, f) => a + unb64(f.bytes).byteLength, 0)
    expect(cost(search, 'Bytes-Read')).toBeGreaterThan(indexBytes)
  })

  it('max_spans and max_rows as the engine decodes: the rows it holds from the tail count, the ones outside the query do not', async () => {
    const fx = SEEDS[0]!
    const w = await world()
    // Every batch in the tail, nothing flushed: the fragments hold no row, so only the engine can refuse.
    await loadSignal(w, w.a, 'traces', { ...fx.spans, units: [], lake: 0 })
    await loadSignal(w, w.a, 'logs', { ...fx.logs, units: [], lake: 0 })
    await env.CONFIG.put(`limits:${w.a.name}`, JSON.stringify({ maxSpans: 1, maxLogRows: 1 }))
    clearLimitsCache()
    for (const [prefix, name] of [['metrics/0', 'max_spans'], ['search/0/', 'max_spans'], ['loki/2/', 'max_rows']] as const) {
      const res = await call(w.a.key, pick(fx, prefix))
      const text = await res.text()
      expect([prefix, res.status, text.includes(name), cost(res, 'Scan-Rows')]).toEqual([prefix, 422, true, 0])
    }
    // The same tail, under the same caps, read by queries that hold none of it: a log selector
    // that no stream matches, over the data's time (the shard returns the batches, review m-3: what
    // lies outside the query costs no row), and a search whose window, widened by the margin, ends
    // days before the data (the shard skips every batch by its time bounds, D72: no tail byte).
    const logs = { ...pick(fx, 'loki/2/'), params: pick(fx, 'loki/2/').params.map(([k, v]): [string, string] => [k, k === 'query' ? '{service_name="no-such-service"}' : v]) }
    const early = { ...pick(fx, 'search/0/'), params: pick(fx, 'search/0/').params.map(([k, v]): [string, string] => [k, k === 'start' || k === 'end' ? String(Number(v) - 7 * 86_400) : v]) }
    for (const [c, tail] of [[logs, true], [early, false]] as const) {
      const res = await call(w.a.key, c)
      expect([c.id, res.status, cost(res, 'Tail-Bytes') > 0]).toEqual([c.id, 200, tail])
    }
  })

  it('the tail is read inside each query\'s bound (D72): queries a day after the data take no tail byte; over the data, the same answers, with the shard\'s filter off and with a shard that ignores the range', async () => {
    const fx = SEEDS[0]!
    const w = await world()
    // Every batch in the tail: what a query takes from the shards is all it reads.
    await loadSignal(w, w.a, 'traces', { ...fx.spans, units: [], lake: 0 })
    await loadSignal(w, w.a, 'logs', { ...fx.logs, units: [], lake: 0 })
    const later = (c: Case, keys: string[]): Case => ({ ...c, params: c.params.map(([k, v]): [string, string] => [k, keys.includes(k) ? String(BigInt(v) + (v.length > 10 ? 86_400n * 1_000_000_000n : 86_400n)) : v]) })
    const away = [later(pick(fx, 'search/0/'), ['start', 'end']), later(pick(fx, 'tags/v1'), ['start', 'end']), later(pick(fx, 'tag-values/v1'), ['start', 'end']), later(pick(fx, 'loki/2/'), ['start', 'end'])]
    for (const c of away) {
      const res = await call(w.a.key, c)
      expect([c.id, res.status, cost(res, 'Tail-Bytes')], (await res.text()).slice(0, 200)).toEqual([c.id, 200, 0])
    }
    const some = { ...fx, cases: fx.cases.filter((_, k) => k % 3 === 0) }
    expect((await runAll(w.a, some)).failures).toEqual([])
    shardSignalFilter.enabled = false
    try {
      expect((await runAll(w.a, some)).failures).toEqual([])
    } finally {
      shardSignalFilter.enabled = true
    }
    tailHooks.previousRelease = () => true
    expect((await runAll(w.a, some)).failures).toEqual([])
  })
})

describe('signals in shard tails', () => {
  it('shards are told apart by name: …/traces/N and …/logs/N hold spans and log records', () => {
    expect(['p/0', 'shared/c1/3', 'shared/c1/traces/3', 'shared/c1/logs/0', 'x/traces', 'x/logs-2/1'].map(signalOfShard)).toEqual(['metrics', 'metrics', 'traces', 'logs', 'metrics', 'metrics'])
  })

  it('a metrics query of a tenant whose ledger names span and log streams reads only metric shards, and answers exactly', async () => {
    const w = await world()
    await ingest(w)
    await load(w, w.a, SEEDS[0]!)
    // The ledger's watermarks name the span and log streams beside the metric ones, two slots of each.
    const plan = await ledgerOf(w.a).plan({ table: 'metric_samples', minTs: 0, maxTs: 1 })
    expect(plan.watermarks.map((x) => signalOfShard(x.shard)).sort()).toEqual(['logs', 'logs', 'metrics', 'metrics', 'traces', 'traces'])
    for (const q of QUERIES.filter((_, k) => k % 5 === 0)) {
      const res = await run(w.a.key, q)
      expect(await res.json(), q.id).toEqual(expected.a[q.id])
    }
    // Shards of an earlier release answer unfiltered (no signal filter): only the name rule keeps
    // the span and log shards out of a metrics read, and the answers stay exact.
    tailHooks.previousRelease = () => true
    for (const q of QUERIES.filter((_, k) => k % 5 === 0)) {
      const res = await run(w.a.key, q)
      expect(await res.json(), `${q.id} (unfiltered shards)`).toEqual(expected.a[q.id])
    }
  })

  it('a batch of another signal in a tail read is refused (503), never read as the wrong signal', async () => {
    const fx = SEEDS[0]!
    const w = await world()
    await ingest(w)
    await load(w, w.a, fx)
    const spanBatch = unb64(fx.spans.batches.at(-1)!)
    const logBatch = unb64(fx.logs.batches.at(-1)!)
    // A metrics read answered with a span batch (a shard of the previous release, or a misnamed pool).
    hooks.alterTail = (_shard, answer) => {
      const a = answer as { status: string; batches?: { seq: number; rows: number; payload: Uint8Array }[] }
      return a.status === 'ok' ? { ...a, batches: [...(a.batches ?? []), { seq: 1_000_000, rows: 1, payload: spanBatch }] } : answer
    }
    const res = await run(w.a.key, QUERIES[0]!)
    const body = await res.json<{ errorType?: string; error?: string }>()
    expect([res.status, body.errorType, /signal 2/.test(body.error ?? '')]).toEqual([503, 'unavailable', true])
    // A log read answered with a span batch, and a span read with a log batch.
    for (const [prefix, wrong] of [['loki/0/', spanBatch], ['search/0/', logBatch]] as const) {
      hooks.alterTail = (_shard, answer) => {
        const a = answer as { status: string; batches?: { seq: number; rows: number; payload: Uint8Array }[] }
        return a.status === 'ok' ? { ...a, batches: [...(a.batches ?? []), { seq: 1_000_000, rows: 1, payload: wrong }] } : answer
      }
      const r = await call(w.a.key, pick(fx, prefix))
      expect([prefix, r.status, /answered a tail read for signal/.test(await r.text())]).toEqual([prefix, 503, true])
    }
  })

  it('without the signal field in the tail options (as before the shard had it): the same answers', async () => {
    const fx = SEEDS[1]!
    const w = await world()
    await ingest(w)
    await load(w, w.a, fx)
    shardSignalFilter.enabled = false
    try {
      const r = await runAll(w.a, { ...fx, cases: fx.cases.filter((_, k) => k % 5 === 0) })
      expect(r.failures).toEqual([])
      for (const q of QUERIES.filter((_, k) => k % 9 === 0)) expect(await (await run(w.a.key, q)).json(), q.id).toEqual(expected.a[q.id])
    } finally {
      shardSignalFilter.enabled = true
    }
  })

  it('a shard of the previous release (no paging) gives the same answers', async () => {
    const fx = SEEDS[0]!
    const w = await world()
    await load(w, w.a, fx)
    tailHooks.previousRelease = () => true
    const r = await runAll(w.a, { ...fx, cases: fx.cases.filter((_, k) => k % 4 === 0) })
    expect(r.failures).toEqual([])
  })
})

describe('long metadata values of log records (contracts/BATCH.md, "Longer metadata values")', () => {
  it('a value as long as shards.ts says query reads is answered whole from the tail, and from the file flush makes of it', async () => {
    const w = await world()
    const t = w.a
    const at = BigInt(Date.now() - 60_000) * 1_000_000n
    const long = (i: number) => `${i} `.padEnd(LOG_METADATA_VALUE_BYTES, 'at com.example.Shop.checkout ')
    const x = Array.from({ length: 10 }, (_, i) => (i % 2 ? long(i) : `${i}`))
    await ledgerOf(t).loggedWatermarks() // the ledger starts before the tenant has an object in R2
    await appendBatches(w, t, `${w.map.pool}/logs/0`, [encodeLogBatch([{ labels: { service_name: 'long' } }], x.map((v, i) => ({ entry: 0, ts: at + BigInt(i), line: `line ${i}`, metadata: [['x', v]] })))])
    const ask = async (query: string) => {
      const res = await api(t.key, '/loki/api/v1/query_range', [['query', query], ['start', String(at)], ['end', String(at + 100n)], ['limit', '100']])
      const text = await res.text()
      expect(res.status, text.slice(0, 300)).toBe(200)
      const { data } = JSON.parse(text) as { data: { result: { stream: Record<string, string>; values: [string, string][] }[] } }
      const rows = data.result.flatMap((s) => s.values.map(([, line]) => ({ line, x: s.stream.x }))).sort((a, b) => (a.line < b.line ? -1 : 1))
      return { rows, tail: cost(res, 'Tail-Batches'), files: cost(res, 'Files-Read') }
    }
    for (const where of ['tail', 'file'] as const) {
      const all = await ask('{service_name="long"}')
      expect([all.tail, all.files], where).toEqual(where === 'tail' ? [1, 0] : [0, 1])
      expect(all.rows.map((r) => r.line), where).toEqual(x.map((_, i) => `line ${i}`))
      expect(all.rows.map((r, i) => r.x === x[i]), where).toEqual(x.map(() => true))
      // The engine sees all of it too, not only the answer.
      const one = await ask('{service_name="long"} | x=~"7 at com.+"')
      expect(one.rows.map((r) => [r.line, r.x === x[7]]), where).toEqual([['line 7', true]])
      if (where === 'tail') await flushSignals(w, t)
    }
  })
})

describe('the seam for traces and logs', () => {
  it('a shard that refuses the tail read (it discarded above the watermark) sends the query back to the ledger; it answers exactly on the next attempt, or 503 after bounded retries, never a partial answer', async () => {
    const fx = SEEDS[0]!
    const w = await world()
    await load(w, w.a, fx)
    for (const prefix of ['loki/0/', 'search/0/', 'trace/0', 'metrics/0', 'tags/v1', 'loki-labels']) {
      const c = pick(fx, prefix)
      {
        let calls = 0
        hooks.alterTail = (shard, answer) => {
          if (!/\/(traces|logs)\/0$/.test(shard) || calls++ > 0) return answer
          return { status: 'stale_watermark', incarnation: (answer as { incarnation: number }).incarnation, discardedThrough: 99 }
        }
        const res = await call(w.a.key, c)
        expect([prefix, await check(res, c)]).toEqual([prefix, null])
        expect([prefix, cost(res, 'Plan-Attempts')]).toEqual([prefix, prefix === 'search/0/' || prefix === 'trace/0' ? 3 : 2])
      }
      // A shard that keeps refusing: 503 once the bound is passed.
      hooks.alterTail = (shard, answer) => (/\/(traces|logs)\/0$/.test(shard) ? { status: 'stale_watermark', incarnation: (answer as { incarnation: number }).incarnation, discardedThrough: 99 } : answer)
      const res = await call(w.a.key, c)
      expect([prefix, res.status]).toEqual([prefix, 503])
      delete hooks.alterTail
    }
  })
})

describe('the flag', () => {
  it('without QUERY_SIGNALS the Tempo and Loki paths are 404', async () => {
    const w = await world()
    for (const path of ['/api/search', '/api/traces/00ff', '/api/metrics/query_range', '/api/v2/search/tags', '/loki/api/v1/query_range', '/loki/api/v1/labels']) {
      const req = new Request(`https://viz.test${path}`, { headers: { Authorization: `Bearer ${w.a.key}` } })
      const res = await query.fetch(req, { ...env, QUERY_SIGNALS: undefined } as never)
      expect([path, res.status]).toEqual([path, 404])
    }
    void exports
  })
})

/**
 * The review of D54 (design/reviews/d54-d56-d59.md) on the span and log reads, which go through
 * the same `readTails` as metrics: one byte budget over the signal's shards (M-2), resumed in a
 * second round with the signal's filter; shards of the previous release checked together (whole
 * answers); a page that does not advance the read (m-7). Each signal's tail is spread over its two
 * shards, so that the budget has two reads to share.
 */
describe('span and log tails under one byte budget over the signal\'s shards (review of D54)', () => {
  const PREFIXES = ['search/0/', 'loki/0/', 'trace/0', 'metrics/0', 'tags/v1', 'loki-labels']
  const payloadBytes = (answer: unknown): number => {
    const a = answer as { status?: string; batches?: { payload: Uint8Array }[] }
    return a.status === 'ok' && Array.isArray(a.batches) ? a.batches.reduce((x, b) => x + b.payload.byteLength, 0) : 0
  }

  /** Seed 1 with each signal's tail over two shards: slot 0 the lake and the first half of the tail, slot 1 the rest (a stream with no flushed unit). */
  async function twoShards(): Promise<{ w: World; fx: Fixture }> {
    const fx = SEEDS[0]!
    const w = await world()
    for (const [signal, s] of [['traces', fx.spans], ['logs', fx.logs]] as const) {
      const half = s.lake + Math.ceil((s.batches.length - s.lake) / 2)
      expect(half).toBeLessThan(s.batches.length)
      await loadSignal(w, w.a, signal, { ...s, batches: s.batches.slice(0, half) })
      await appendBatches(w, w.a, `${w.map.pool}/${signal}/1`, s.batches.slice(half))
    }
    return { w, fx }
  }

  it('the tail over two shards: the same answers; at its size they answer, resumed with the signal\'s filter; under it, 422 with never more than the cap received', async () => {
    const { w, fx } = await twoShards()
    const all = await runAll(w.a, { ...fx, cases: fx.cases.filter((_, k) => k % 4 === 0) })
    expect(all.failures).toEqual([])
    for (const prefix of PREFIXES) {
      const c = pick(fx, prefix)
      const free = await call(w.a.key, c)
      const tail = cost(free, 'Tail-Bytes')
      expect([prefix, await check(free, c), tail > 0]).toEqual([prefix, null, true])
      const got = new Map<string, number>()
      tailHooks.alter = (shard, answer, where) => {
        if (where === 'coordinator') got.set(shard, (got.get(shard) ?? 0) + payloadBytes(answer))
        return answer
      }
      // Exactly the tail: each read first under half of it; one then goes on with what the other
      // left (from the page that stopped: its cursor is bound to the signal's filter).
      hooks.tailCap = tail
      const at = await call(w.a.key, c)
      expect([prefix, await check(at, c), cost(at, 'Tail-Bytes')]).toEqual([prefix, null, tail])
      expect([prefix, got.size]).toEqual([prefix, 2])
      for (const cap of [tail - 1, Math.floor(tail * 0.45)]) {
        got.clear()
        hooks.tailCap = cap
        const res = await call(w.a.key, c)
        const text = await res.text()
        const received = [...got.values()].reduce((a, b) => a + b, 0)
        expect([prefix, cap, res.status, /max_fetch_bytes/.test(text), received <= cap]).toEqual([prefix, cap, 422, true, true])
      }
      delete hooks.tailCap
      delete tailHooks.alter
    }
  }, 300_000)

  it('shards of the previous release (whole answers): tails that fit one by one but not together are over the budget', async () => {
    const { w, fx } = await twoShards()
    tailHooks.previousRelease = () => true
    for (const prefix of ['search/0/', 'loki/0/']) {
      const c = pick(fx, prefix)
      const free = await call(w.a.key, c)
      const tail = cost(free, 'Tail-Bytes')
      expect([prefix, await check(free, c), free.headers.get('X-Viz-Tail-Mode')]).toEqual([prefix, null, 'unfiltered'])
      hooks.tailCap = tail
      expect([prefix, await check(await call(w.a.key, c), c)]).toEqual([prefix, null])
      hooks.tailCap = tail - 1
      const res = await call(w.a.key, c)
      expect([prefix, res.status, /max_fetch_bytes: the .* plus the unflushed (span|log) batches .*are \d+ bytes/.test(await res.text())]).toEqual([prefix, 422, true])
      delete hooks.tailCap
    }
  }, 300_000)

  it('a span or log shard whose pages do not advance the read: 503, not asked for again (m-7)', async () => {
    const fx = SEEDS[0]!
    const w = await world()
    await load(w, w.a, fx)
    const shards = (['traces', 'logs'] as const).map((s) => `${w.map.pool}/${s}/0`)
    // A shard that examines nothing per call answers every page with the cursor it was given.
    for (const s of shards) await shardOf(s).configure({ tailScanMaxBytes: 0 })
    // A valve, so that code without the check ends (and fails here) instead of spinning.
    let calls = 0
    tailHooks.alter = (_s, answer) => (++calls > 60 ? { status: 'valve' } : answer)
    try {
      for (const prefix of ['loki/0/', 'search/0/']) {
        calls = 0
        const res = await call(w.a.key, pick(fx, prefix))
        expect([prefix, res.status, /answered a page that did not advance the read/.test(await res.text()), cost(res, 'Shard-Calls') < 10]).toEqual([prefix, 503, true, true])
      }
    } finally {
      for (const s of shards) await shardOf(s).configure({ tailScanMaxBytes: 32 << 20 })
    }
  }, 120_000)
})

describe('the span round in waves (ABI 11; review of D81: short searches at volume)', () => {
  const traceCases = (fx: Fixture): Case[] => fx.cases.filter((c) => c.id.startsWith('search/') || c.id.startsWith('metrics'))

  it('one span file a wave, and both rounds in waves: every search and metrics answer as read at once', async () => {
    for (const fx of SEEDS) {
      const w = await world()
      await load(w, w.a, fx)
      let waved = 0
      for (const both of [false, true]) {
        hooks.signalSpanWaveFiles = 1
        if (both) hooks.signalWaveFiles = 1
        for (const c of traceCases(fx)) {
          const res = await call(w.a.key, c)
          if (c.status === 200 && c.id.startsWith('search/')) waved += cost(res, 'Span-Waves') > 0 ? 1 : 0
          expect(await check(res, c)).toBeNull()
        }
        delete hooks.signalWaveFiles
      }
      expect(waved).toBeGreaterThan(20)
      expect(openWaveSessions()).toBe(0)
    }
  })

  /** Units of single-span traces a second apart, each its own flush (no tail): span files of their own, a few found by a short search. */
  async function busy(units: number, per: number): Promise<{ w: World; c: Case; spanBytes: number[] }> {
    const w = await world()
    const t = w.a
    const T = 1_795_000_000_000 // ms
    const ns = (ms: number) => String(BigInt(ms) * 1_000_000n)
    const hex = (n: number, len: number) => n.toString(16).padStart(len, '0')
    for (let u = 0; u < units; u++) {
      // Every unit holds spans inside the window and around it.
      const spans = Array.from({ length: per }, (_, k) => {
        const tr = 0x1000 + u * per + k
        const at = T - 30_000 + k * Math.floor(90_000 / per)
        return { traceId: hex(tr, 32), spanId: hex(tr, 16), name: `op-${k % 7}`, kind: 2, startTimeUnixNano: ns(at), endTimeUnixNano: ns(at + 500) }
      })
      const body = JSON.stringify({ resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: `svc-${u}` } }] }, scopeSpans: [{ scope: { name: 't' }, spans }] }] })
      const res = await exports.default.fetch('https://viz.test/v1/traces', { method: 'POST', headers: { Authorization: `Bearer ${t.key}`, 'Content-Type': 'application/json' }, body })
      expect(res.status).toBe(200)
      await flushSignals(w, t)
    }
    const c: Case = { id: 'busy', path: '/api/search', params: [['q', '{ }'], ['start', String(T / 1000)], ['end', String(T / 1000 + 10)], ['limit', '20'], ['spss', '3']], status: 200, body: null, compare: 'status' }
    const spanBytes = (await ledgerOf(t).plan({ table: 'spans', minTs: T - 3 * 3_600_000, maxTs: T + 3 * 3_600_000 })).files.map((f) => f.bytes)
    return { w, c, spanBytes }
  }

  it('span files over max_fetch_bytes together: answered in waves, as read at once under a larger cap; refused only when one file with the tail does not fit', async () => {
    const { w, c, spanBytes } = await busy(6, 40)
    const t = w.a
    const atOnce = await call(t.key, c)
    const body = await atOnce.text()
    expect([atOnce.status, cost(atOnce, 'Span-Waves')]).toEqual([200, 0])
    expect(JSON.parse(body).traces.length).toBe(20)
    const total = spanBytes.reduce((a, n) => a + n, 0)
    const largest = Math.max(...spanBytes)
    expect([spanBytes.length, total > 2 * largest]).toEqual([6, true])
    // A cap the span files pass together (before ABI 11: refused, as S17's 2 s and 10 s searches
    // were), above the largest file: in waves, the same answer.
    await env.CONFIG.put(`limits:${t.name}`, JSON.stringify({ maxFetchBytes: largest + 1 }))
    clearLimitsCache()
    const waved = await call(t.key, c)
    expect([waved.status, await waved.text()]).toEqual([200, body])
    expect(cost(waved, 'Span-Waves')).toBeGreaterThan(1)
    // max_query_fetch_bytes bounds the waves before any span file is fetched.
    await env.CONFIG.put(`limits:${t.name}`, JSON.stringify({ maxFetchBytes: largest + 1, maxQueryFetchBytes: total - 1 }))
    clearLimitsCache()
    const capped = await call(t.key, c)
    expect([capped.status, /max_query_fetch_bytes: reading the span files in waves/.test(await capped.text())]).toEqual([422, true])
    expect(openWaveSessions()).toBe(0)
  })

  it('a span re-sent in a later flush unit wins across waves as at once: the newer copy decides (mutant R7: waves newest first survived)', async () => {
    const w = await world()
    const t = w.a
    const T = 1_795_000_000_000 // ms
    const ns = (ms: number) => String(BigInt(ms) * 1_000_000n)
    const hex = (n: number, len: number) => n.toString(16).padStart(len, '0')
    // Three units, each its own flush; the same span (same ids, same start) in the first with
    // v=old and in the third with v=new; other traces beside it in every unit.
    for (let u = 0; u < 3; u++) {
      const spans = Array.from({ length: 6 }, (_, k) => ({ traceId: hex(0x2000 + u * 6 + k, 32), spanId: hex(0x2000 + u * 6 + k, 16), name: 'op', kind: 2, startTimeUnixNano: ns(T + k * 100), endTimeUnixNano: ns(T + k * 100 + 50), attributes: [{ key: 'v', value: { stringValue: 'other' } }] }))
      if (u !== 1) spans.push({ traceId: hex(0xabc, 32), spanId: hex(0xabc, 16), name: 'op', kind: 2, startTimeUnixNano: ns(T + 1000), endTimeUnixNano: ns(T + 1500), attributes: [{ key: 'v', value: { stringValue: u === 0 ? 'old' : 'new' } }] })
      const body = JSON.stringify({ resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'svc' } }] }, scopeSpans: [{ scope: { name: 't' }, spans }] }] })
      const res = await exports.default.fetch('https://viz.test/v1/traces', { method: 'POST', headers: { Authorization: `Bearer ${t.key}`, 'Content-Type': 'application/json' }, body })
      expect(res.status).toBe(200)
      await flushSignals(w, t)
    }
    const search = (v: string): Case => ({ id: v, path: '/api/search', params: [['q', `{ span.v = "${v}" }`], ['start', String(T / 1000 - 5)], ['end', String(T / 1000 + 5)], ['limit', '20']], status: 200, body: null, compare: 'status' })
    const ids = async (res: Response) => (JSON.parse(await res.text()) as { traces: { traceID: string }[] }).traces.map((x) => x.traceID.padStart(32, '0'))
    const atOnce = { neu: await ids(await call(t.key, search('new'))), old: await ids(await call(t.key, search('old'))) }
    expect(atOnce).toEqual({ neu: [hex(0xabc, 32)], old: [] })
    hooks.signalSpanWaveFiles = 1
    const n = await call(t.key, search('new'))
    expect(cost(n, 'Span-Waves')).toBeGreaterThan(1)
    expect({ neu: await ids(n), old: await ids(await call(t.key, search('old'))) }).toEqual(atOnce)
    expect(openWaveSessions()).toBe(0)
  })

  it('max_spans across waves: refused as read at once', async () => {
    const { w, c, spanBytes } = await busy(6, 40)
    const t = w.a
    await env.CONFIG.put(`limits:${t.name}`, JSON.stringify({ maxSpans: 10 }))
    clearLimitsCache()
    const atOnce = await call(t.key, c)
    const text = await atOnce.text()
    expect([atOnce.status, /max_spans/.test(text)]).toEqual([422, true])
    await env.CONFIG.put(`limits:${t.name}`, JSON.stringify({ maxSpans: 10, maxFetchBytes: Math.max(...spanBytes) + 1 }))
    clearLimitsCache()
    const waved = await call(t.key, c)
    expect([waved.status, /max_spans/.test(await waved.text())]).toEqual([422, true])
    expect(openWaveSessions()).toBe(0)
  })
})

describe('the review of D81: sessions between waves (M-1) and the isolate budget (M-2)', () => {
  const T = 1_795_000_000_000 // ms
  const ns = (ms: number) => String(BigInt(ms) * 1_000_000n)
  const hex = (n: number, len: number) => n.toString(16).padStart(len, '0')
  async function unit(w: World, list: [number, number, number][]): Promise<void> {
    const body = JSON.stringify({ resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'svc' } }] }, scopeSpans: [{ scope: { name: 't' }, spans: list.map(([tr, sp, at]) => ({ traceId: hex(tr, 32), spanId: hex(sp, 16), name: `op-${sp}`, kind: 2, startTimeUnixNano: ns(at), endTimeUnixNano: ns(at + 1000) })) }] }] })
    const res = await exports.default.fetch('https://viz.test/v1/traces', { method: 'POST', headers: { Authorization: `Bearer ${w.a.key}`, 'Content-Type': 'application/json' }, body })
    expect(res.status).toBe(200)
    await flushSignals(w, w.a)
  }
  const search = (key: string) => api(key, '/api/search', [['q', '{ }'], ['start', String(T / 1000)], ['end', String(T / 1000 + 60)], ['limit', '20'], ['spss', '10']])
  async function four(): Promise<World> {
    const w = await world()
    for (const m of [0, 10, 20, 30]) await unit(w, [[0x100 + m, 0x100 + m, T + m * 1000]])
    return w
  }

  for (const round of ['trace_index', 'spans'] as const) {
    it(`another request ending with its WASM memory over the reset line while a search waits between ${round} waves: no reset, the same answer (M-1)`, async () => {
      const w = await four()
      const waves = () => (round === 'trace_index' ? (hooks.signalWaveFiles = 1) : (hooks.signalSpanWaveFiles = 1))
      waves()
      const ok = await search(w.a.key)
      const okText = await ok.text()
      expect(ok.status).toBe(200)
      // Every request's end now finds the engine "over the line" (as at volume: S17 saw 56 to 83 MB).
      hooks.resetWasmAbove = 0
      let other: Response | null = null
      hooks.beforeLeafCall = async (_leaf, items) => {
        if (other === null && items.some((i) => i.key.includes(`/${round}/`) || i.key.includes(round))) {
          other = await api(w.a.key, '/api/search/tags', [])
          await other.text()
        }
      }
      const before = engine.instances()
      const res = await search(w.a.key)
      expect([res.status, await res.text()]).toEqual([200, okText])
      expect(other).not.toBeNull()
      expect(other!.status).toBe(200)
      // No instance was made during the search: the other request's end did not reset the engine.
      expect(engine.instances()).toBe(before)
      // With no session open, a request's end resets as before: the next call makes an instance.
      delete hooks.beforeLeafCall
      await (await api(w.a.key, '/api/search/tags', [])).text()
      expect(engine.instances()).toBe(before + 1)
    })

    it(`a session lost all the same (the instance replaced between ${round} waves) is a retryable 503, not a 500 (M-1)`, async () => {
      const w = await four()
      if (round === 'trace_index') hooks.signalWaveFiles = 1
      else hooks.signalSpanWaveFiles = 1
      let done = false
      hooks.beforeLeafCall = async (_leaf, items) => {
        if (!done && items.some((i) => i.key.includes(round))) {
          done = true
          engine.reset()
        }
      }
      const res = await search(w.a.key)
      const text = await res.text()
      expect([done, res.status, res.headers.get('Retry-After'), /session was lost/.test(text)]).toEqual([true, 503, '1', true])
      expect(openWaveSessions()).toBe(0)
    })
  }

  it('the reviewer\'s reproductions: beside another query\'s 16 MiB in flight, and for a tenant with maxDecodedBytes 48 MiB, a search in waves answers (M-2)', async () => {
    const w = await four()
    for (const set of [() => (hooks.signalWaveFiles = 1), () => (hooks.signalSpanWaveFiles = 1)]) {
      delete hooks.signalWaveFiles
      delete hooks.signalSpanWaveFiles
      await env.CONFIG.delete(`limits:${w.a.name}`)
      clearLimitsCache()
      set()
      const ok = await search(w.a.key)
      const okText = await ok.text()
      expect(ok.status).toBe(200)
      const other = new Lease(Date.now() + 60_000)
      reserveBytes({ lease: other }, 16 << 20)
      let busy: Response
      try {
        busy = await search(w.a.key)
      } finally {
        other.end()
      }
      expect([busy.status, await busy.text()]).toEqual([200, okText])
      await env.CONFIG.put(`limits:${w.a.name}`, JSON.stringify({ maxDecodedBytes: 48 << 20 }))
      clearLimitsCache()
      const raised = await search(w.a.key)
      expect([raised.status, await raised.text()]).toEqual([200, okText])
    }
  })

  it('limits no isolate can serve are refused when they are read, 422 naming the limit, not a retry hint (M-2)', async () => {
    const w = await four()
    for (const k of ['maxDecodedBytes', 'maxFetchBytes']) {
      await env.CONFIG.put(`limits:${w.a.name}`, JSON.stringify({ [k]: (48 << 20) + 1 }))
      clearLimitsCache()
      const res = await search(w.a.key)
      const text = await res.text()
      expect([k, res.status, res.headers.get('Retry-After'), text.includes(`${k} is ${(48 << 20) + 1} bytes`)]).toEqual([k, 422, null, true])
    }
  })

  it('a wave that cannot fit beside what its own session holds in the isolate budget is a 422, not a 503 that retrying cannot help (M-2)', async () => {
    const w = await four()
    hooks.signalSpanWaveFiles = 1
    hooks.isolateBudgetBytes = 64
    try {
      const res = await search(w.a.key)
      const text = await res.text()
      expect([res.status, /the isolate's memory/.test(text)]).toEqual([422, true])
    } finally {
      delete hooks.isolateBudgetBytes
    }
    expect(openWaveSessions()).toBe(0)
  })
})
