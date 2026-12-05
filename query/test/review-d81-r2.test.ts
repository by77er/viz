/**
 * Review of D81, round 2 (design/reviews/d81-signals-read-r2.md): the reviewer's probes R2-P3 and
 * R2-P5 to R2-P7, inverted. A request's reservations and engine sessions end with the request,
 * however it ends (N-1); a 65th session is refused retryably and no live one is dropped (N-2);
 * limits only the span and log paths cannot serve refuse only those paths, and a part larger
 * than the room left is split again (N-3).
 */
import { env, exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it } from 'vitest'
import type { LiveFile } from '../../contracts/ledger'
import { clearLimitsCache } from '../src/config'
import { ISOLATE_BUDGET_BYTES, Lease, hooks, inFlightBytes, liveSessions, reserveBytes } from '../src/coordinator'
import { SessionsFull, createQueryEngine } from '../../engine/wasm-query/js/index'
import wasm from '../../engine/wasm-query/js/viz_query.wasm'
import { engine } from '../src/index'
import { split, waves } from '../src/signals'
import { flushSignals } from './signals-load'
import { api, type World, world } from './world'

afterEach(async () => {
  delete hooks.signalWaveFiles
  delete hooks.signalSpanWaveFiles
  delete hooks.beforeLeafCall
  delete hooks.isolateBudgetBytes
  delete hooks.resetWasmAbove
  clearLimitsCache()
})

const T = 1_795_000_000_000 // ms
const ns = (ms: number) => String(BigInt(ms) * 1_000_000n)
const hex = (n: number, len: number) => n.toString(16).padStart(len, '0')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function unit(w: World, list: [number, number, number][]): Promise<void> {
  const body = JSON.stringify({ resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'svc' } }] }, scopeSpans: [{ scope: { name: 't' }, spans: list.map(([tr, sp, at]) => ({ traceId: hex(tr, 32), spanId: hex(sp, 16), name: `op-${sp}`, kind: 2, startTimeUnixNano: ns(at), endTimeUnixNano: ns(at + 1000) })) }] }] })
  const res = await exports.default.fetch('https://viz.test/v1/traces', { method: 'POST', headers: { Authorization: `Bearer ${w.a.key}`, 'Content-Type': 'application/json' }, body })
  expect(res.status).toBe(200)
  await flushSignals(w, w.a)
}
/** Four flush units, so a search in span waves of one file takes four waves. */
async function four(): Promise<World> {
  const w = await world()
  for (const m of [0, 10, 20, 30]) await unit(w, [[0x100 + m, 0x100 + m, T + m * 1000]])
  return w
}
const searchParams: [string, string][] = [['q', '{ }'], ['start', String(T / 1000)], ['end', String(T / 1000 + 60)], ['limit', '20'], ['spss', '10']]
const search = (key: string) => api(key, '/api/search', searchParams)
/** Nothing held in the isolate: no live session, no reserved byte (the whole budget can be had). */
const held = (): string => `sessions ${liveSessions()}, engine sessions ${engine.openSessions()}, reserved ${inFlightBytes()}`
const NOTHING = 'sessions 0, engine sessions 0, reserved 0'
/** Slows the `n`th span-file read (0-based) by `ms`. */
function slowSpanRead(n: number, ms: number): void {
  let seen = 0
  hooks.beforeLeafCall = async (_leaf, items) => {
    if (items.some((i) => i.key.includes('spans')) && seen++ === n) await sleep(ms)
  }
}
async function setLimits(w: World, limits: Record<string, number> | null): Promise<void> {
  if (limits) await env.CONFIG.put(`limits:${w.a.name}`, JSON.stringify(limits))
  else await env.CONFIG.delete(`limits:${w.a.name}`)
  clearLimitsCache()
}

describe('review of D81 r2, N-1: a request that ends before its handler holds nothing afterwards', () => {
  it('R2-P6: a search answered 503 by the timeout, during its at-once span read and between span waves: nothing held, and a later request\'s end resets the engine', async () => {
    const w = await four()
    await setLimits(w, { timeoutMs: 1000 })
    for (const mode of ['at once', 'span waves'] as const) {
      if (mode === 'span waves') hooks.signalSpanWaveFiles = 1
      slowSpanRead(mode === 'span waves' ? 1 : 0, 2500)
      const r = await search(w.a.key)
      expect([mode, r.status, (await r.text()).slice(0, 40)]).toEqual([mode, 503, 'query timed out after 1 s (the tenant’s '])
      expect([mode, held()]).toEqual([mode, NOTHING])
      await sleep(2000)
      delete hooks.beforeLeafCall
      expect([mode, held()]).toEqual([mode, NOTHING])
    }
    // A request's end over the reset line resets the engine again (M-1's gate is not stuck).
    hooks.resetWasmAbove = 0
    const before = engine.instances()
    await (await api(w.a.key, '/api/search/tags', [])).text()
    await (await api(w.a.key, '/api/search/tags', [])).text()
    expect(engine.instances()).toBeGreaterThan(before)
    await setLimits(w, null)
    const after = await search(w.a.key)
    expect(after.status).toBe(200)
  }, 60_000)

  it('R2-P7: the client aborts a search between span waves: nothing held once the request is gone (the request\'s abort signal, `enable_request_signal`)', async () => {
    const w = await four()
    hooks.signalSpanWaveFiles = 1
    slowSpanRead(1, 2500)
    const ac = new AbortController()
    const p = exports.default.fetch(`https://viz.test/api/search?${new URLSearchParams(searchParams)}`, { headers: { Authorization: `Bearer ${w.a.key}` }, signal: ac.signal })
    await sleep(800)
    const during = held()
    ac.abort()
    await p.then((r) => r.text()).catch(() => undefined)
    // At the default limits (a 30 s timeout): the abort ends the lease, not its expiry.
    await sleep(200)
    const after = held()
    await sleep(2500)
    delete hooks.beforeLeafCall
    expect([during.replace(/reserved \d+/, 'reserved n'), after, held()]).toEqual(['sessions 1, engine sessions 1, reserved n', NOTHING, NOTHING])
  }, 60_000)

  it('at a 16 KiB isolate budget a search answers 200 before and after another search timed out between waves (the leak made it 503 for the isolate\'s life)', async () => {
    const w = await four()
    hooks.signalSpanWaveFiles = 1
    hooks.isolateBudgetBytes = 16 << 10
    const first = await search(w.a.key)
    const firstText = await first.text()
    expect(first.status).toBe(200)
    await setLimits(w, { timeoutMs: 1000 })
    slowSpanRead(1, 2500)
    const timedOut = await search(w.a.key)
    expect(timedOut.status).toBe(503)
    await timedOut.text()
    await sleep(2000)
    delete hooks.beforeLeafCall
    await setLimits(w, null)
    const again = await search(w.a.key)
    expect([again.status, await again.text()]).toEqual([200, firstText])
  }, 60_000)

  it('a lease lets its reservations go when it ends or when its time passes, and frees its sessions once', () => {
    const a = new Lease(Date.now() + 60_000)
    reserveBytes({ lease: a }, 1000)
    let freed = 0
    a.sessions.add(() => freed++)
    expect([inFlightBytes(), liveSessions()]).toEqual([1000, 1])
    a.end()
    a.end()
    expect([inFlightBytes(), liveSessions(), freed]).toEqual([0, 0, 1])
    // Past its deadline and the margin, a lease nobody ended counts for nothing, and is freed.
    const b = new Lease(Date.now() - 5_000)
    b.holds.add({ bytes: 5000 })
    b.sessions.add(() => freed++)
    expect([inFlightBytes(), liveSessions(), freed]).toEqual([0, 0, 2])
    // A reservation under an ended lease is refused (the request is gone), and the whole budget is free.
    expect(() => reserveBytes({ lease: b }, 1)).toThrow(/timed out/)
    const c = new Lease(Date.now() + 60_000)
    reserveBytes({ lease: c }, ISOLATE_BUDGET_BYTES)()
    c.end()
  })
})

describe('review of D81 r2, N-2: past 64 engine sessions a query is refused retryably, and no live session is dropped', () => {
  it('R2-P3: 65 searches between span waves at once: 64 answer as alone, one 503 with Retry-After; nothing held after', async () => {
    const w = await four()
    hooks.signalSpanWaveFiles = 1
    const alone = await search(w.a.key)
    const aloneText = await alone.text()
    let arrived = 0
    let open!: () => void
    const gate = new Promise<void>((r) => (open = r))
    hooks.beforeLeafCall = async (_leaf, items) => {
      if (items.some((i) => i.key.includes('spans'))) {
        if (++arrived >= 64) open()
        await Promise.race([gate, sleep(20_000)])
      }
    }
    const got = await Promise.all(Array.from({ length: 65 }, async () => {
      const r = await search(w.a.key)
      return { status: r.status, text: await r.text(), retry: r.headers.get('Retry-After') }
    }))
    delete hooks.beforeLeafCall
    const by = new Map<string, number>()
    for (const g of got) {
      const k = g.status === 200 && g.text === aloneText ? '200 as alone' : `${g.status} ${g.retry} ${g.text.trim().slice(0, 40)}`
      by.set(k, (by.get(k) ?? 0) + 1)
    }
    expect([...by].sort()).toEqual([['200 as alone', 64], ['503 1 the query service is busy; retry', 1]])
    expect(held()).toBe(NOTHING)
  }, 120_000)
})

describe('review of D81 r2, N-2: the binding', () => {
  it('a query whose engine instance is full of sessions it did not open is refused 503 with Retry-After, not 500', async () => {
    const w = await four()
    hooks.signalSpanWaveFiles = 1
    const startNs = BigInt(T) * 1_000_000n
    const op = { metrics: { query: '{ } | rate()', instant: false, startNs, endNs: startNs + 60_000_000_000n, stepNs: 60_000_000_000n, maxSpans: 1000, maxSeries: 100, maxPoints: 1000 } }
    const others = Array.from({ length: 64 }, () => engine.tqSpansNew(op))
    try {
      const r = await search(w.a.key)
      expect([r.status, r.headers.get('Retry-After'), (await r.text()).trim()]).toEqual([503, '1', 'engine: 64 span sessions are open in this instance; retry the query'])
    } finally {
      for (const h of others) engine.tqSpansFree(h)
    }
    expect(held()).toBe(NOTHING)
  })

  it('a 65th session of a kind in one instance is refused (SessionsFull, retryable) and the 64 open ones still answer', () => {
    const e = createQueryEngine(wasm)
    const startNs = BigInt(T) * 1_000_000n
    const op = { metrics: { query: '{ } | rate()', instant: false, startNs, endNs: startNs + 60_000_000_000n, stepNs: 60_000_000_000n, maxSpans: 1000, maxSeries: 100, maxPoints: 1000 } }
    const spans = Array.from({ length: 64 }, () => e.tqSpansNew(op))
    expect(() => e.tqSpansNew(op)).toThrow(SessionsFull)
    for (const h of spans) expect(e.tqSpansAdd(h, []).spans).toBe(0)
    const extents = Array.from({ length: 64 }, () => e.tqExtentNew([], startNs, startNs + 60_000_000_000n))
    expect(() => e.tqExtentNew([], startNs, startNs + 60_000_000_000n)).toThrow(SessionsFull)
    for (const h of extents) expect(e.tqExtentAdd(h, 1, []).found).toBe(0)
    expect(e.openSessions()).toBe(128)
    // One freed makes room for one.
    e.tqSpansFree(spans[0]!)
    spans[0] = e.tqSpansNew(op)
    for (const h of spans) e.tqSpansFree(h)
    for (const h of extents) e.tqExtentFree(h)
    expect(e.openSessions()).toBe(0)
  })
})

describe('review of D81 r2, N-3: limits only the span and log paths cannot serve refuse only those', () => {
  it('R2-P5: a tenant with maxFetchBytes 64 MiB: PromQL and its metadata answer; a trace search and a log query are refused 422', async () => {
    const w = await world()
    const now = Math.floor(Date.now() / 1000)
    await setLimits(w, { maxFetchBytes: 64 << 20 })
    const promql = await api(w.a.key, '/api/v1/query', { query: '1', time: now })
    const labels = await api(w.a.key, '/api/v1/labels', {})
    const traces = await search(w.a.key)
    const logs = await api(w.a.key, '/loki/api/v1/labels', {})
    expect([promql.status, labels.status, traces.status, logs.status]).toEqual([200, 200, 422, 422])
    expect(await traces.text()).toMatch(/maxFetchBytes is 67108864 bytes/)
  })

  it('a part larger than the room left beside what the session holds is split again at that room; only one row group with its footer that does not fit is refused', () => {
    const f = { key: 'k', bytes: 400 } as LiveFile
    const plan = { rows: 30, read: 'whole' as const, groups: [[4, 100], [104, 100], [204, 100]] as [number, number][], foot: [304, 50] as [number, number] }
    // Cut at a cap of 400 (one part, the whole file), then handed over where only 260 bytes are left.
    expect(split({ f, plan }, 400)).toHaveLength(1)
    const cut = [...waves(split({ f, plan }, 400), () => 260, 8, () => 0, 'a part')]
    expect(cut.map((w) => w.files.map((x) => x.plan.read))).toEqual([[[[4, 100], [104, 100], [304, 50]]], [[[204, 100], [304, 50]]]])
    // A part already cut is cut again (it keeps its groups and footer).
    const again = [...waves(split({ f, plan }, 300), () => 160, 8, () => 0, 'a part')]
    expect(again.map((w) => w.files.map((x) => x.plan.read))).toEqual([[[[4, 100], [304, 50]]], [[[104, 100], [304, 50]]], [[[204, 100], [304, 50]]]])
    // Below one group with its footer: refused, naming the isolate's memory.
    expect(() => [...waves(split({ f, plan }, 400), () => 140, 8, () => 7, 'a part')]).toThrow(/the engine holds 7 bytes .* a part is 150 bytes/)
  })
})
