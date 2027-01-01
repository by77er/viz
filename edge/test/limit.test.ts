import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { type PoolMap, shardName, slotFor } from '../../shard/src/pool'
import type { AppendRequest, Shard } from '../../shard/src/shard'
import { Collector, buildBatches } from '../src/batch'
import { clearCaches } from '../src/index'
import { DEFAULT_LIMITS, type Limits } from '../src/limits'
import { type BuildBatches, DEFAULT_ACTIVE_SERIES, activeSeriesLimit, appendAll, poolMap, shardShare } from '../src/route'
import { decodeRemoteWrite } from '../src/prw'
import { type PrwSeries, bitsOf, canon, decodeVZB1, makeKey, newTenant, otlpProto, postOtlp, postWrite, refSeriesId, setPool, shardStub, tail, tailOfSlot, writeRequest } from './helpers'
import { Rnd } from './histogram-model'

/** A tenant with its own pool of `slots` shards and an active-series limit. */
async function tenantWith(limit: number | null, slots = 1) {
  const tenant = newTenant('lim')
  const key = await makeKey(tenant)
  const map: PoolMap = { pool: `lim/${tenant}`, slots, spread: slots, epoch: 1 }
  await setPool(tenant, map)
  if (limit !== null) await env.CONFIG.put(`limits:${tenant}`, JSON.stringify({ active_series: limit }))
  clearCaches()
  return { tenant, key, map }
}
const now = Date.now()
const one = (name: string, i: number, at = now, job = 'api'): PrwSeries => ({
  labels: [['__name__', name], ['job', job], ['instance', 'a:1'], ['n', String(i)]],
  samples: [{ ts: at, value: i }],
})
const many = (name: string, lo: number, hi: number, at = now) => Array.from({ length: hi - lo }, (_, k) => one(name, lo + k, at))
const want = (series: PrwSeries[]) => canon(series.flatMap((s) => s.samples.map((x) => ({ labels: Object.fromEntries(s.labels), ts: x.ts, bits: bitsOf(x.value as number) }))))

describe('series ids travel with the batch', () => {
  it('every batch carries the series_id of each table entry, in table order', () => {
    const c = new Collector(DEFAULT_LIMITS, now)
    const series = [...many('up', 0, 40), ...many('cpu', 0, 40)]
    decodeRemoteWrite(writeRequest(series), c)
    const slots = Int32Array.from({ length: c.nSeries }, (_, i) => i % 3)
    for (const [, batches] of buildBatches(c, slots, 600)) {
      expect(batches.length).toBeGreaterThan(1)
      for (const b of batches.map((p) => p.make())) {
        const d = decodeVZB1(b.bytes)
        expect([...b.seriesIds]).toEqual(d.series.map((s) => s.id))
        expect(b.seriesIds.length).toBe(new DataView(b.bytes.buffer).getUint32(12, true))
        for (const s of d.series) expect(s.id).toBe(refSeriesId(s.labels))
      }
    }
    // A series that is left out is not in the table either.
    const [batch] = buildBatches(c, new Int32Array(c.nSeries), 1 << 20).get(0)!
    const rest = batch!.without(new Set([c.seriesId(3), 4n]))
    expect(rest).toMatchObject({ points: 1, rows: 1 })
    expect(rest.batch!.make().rows).toBe(79)
    expect([...rest.batch!.make().seriesIds]).toEqual(Array.from({ length: 80 }, (_, i) => c.seriesId(i)).filter((_, i) => i !== 3))
    expect(batch!.without(new Set(batch!.make().seriesIds))).toEqual({ batch: null, points: 80, rows: 80 })
  })
})

describe('active-series limit', () => {
  it('reads limits:<tenant>, defaults to 1,000,000, and divides the limit evenly over the tenant\'s slots', async () => {
    const a = await tenantWith(null)
    expect(DEFAULT_ACTIVE_SERIES).toBe(1_000_000)
    expect(await activeSeriesLimit(env, a.tenant)).toBe(1_000_000)
    const b = await tenantWith(250)
    expect(await activeSeriesLimit(env, b.tenant)).toBe(250)
    for (const bad of ['{', '{"active_series":-1}', '{"active_series":"9"}', '{}']) {
      await env.CONFIG.put(`limits:${b.tenant}`, bad)
      clearCaches()
      expect(await activeSeriesLimit(env, b.tenant)).toBe(1_000_000) // never "no limit"
    }
    expect(shardShare(1_000_000, { pool: 'p', slots: 8, spread: 2, epoch: 1 }, 't')).toBe(500_000)
    expect(shardShare(10, { pool: 'p', slots: 3, spread: 3, epoch: 1 }, 't')).toBe(4)
    expect(shardShare(0, { pool: 'p', slots: 3, spread: 3, epoch: 1 }, 't')).toBe(0)
  })

  it('Remote Write: 400 (not retried) naming the limit when new series do not fit; existing series are written, also at the limit (review R-4)', async () => {
    const t = await tenantWith(10)
    expect((await postWrite(t.key, many('up', 0, 8))).status).toBe(204)
    expect((await shardStub(t.map, 0).seriesCount(t.tenant)).count).toBe(8)

    // 5 series it already has + 5 new ones, room for 2.
    const mixed = many('up', 3, 13, now + 1)
    const r = await postWrite(t.key, mixed)
    // 400, not 429: a sender that retries 429 would resend the refused series for ever
    // and fall behind on the ones that are accepted.
    expect(r.status).toBe(400)
    expect(r.headers.get('Retry-After')).toBeNull()
    expect(r.headers.get('X-Prometheus-Remote-Write-Samples-Written')).toBe('7')
    const text = await r.text()
    expect(text).toContain('active series limit reached: the limit is 10 active series per tenant (10 on each of its shards, 8 active on the fullest)')
    expect(text).toContain('3 new series with 3 samples refused')
    expect(text).toContain('7 samples written')
    // Exactly the first request and the 7 accepted series of the second are stored.
    expect(canon(await tail(t.map, t.tenant))).toEqual([...want(many('up', 0, 8)), ...want(many('up', 3, 10, now + 1))].sort())
    expect((await shardStub(t.map, 0).seriesCount(t.tenant)).count).toBe(10)

    // At the limit: every existing series keeps being accepted...
    expect((await postWrite(t.key, many('up', 0, 10, now + 2))).status).toBe(204)
    // ...a request of only new series is refused whole, and stores nothing...
    const before = (await tail(t.map, t.tenant)).length
    const full = await postWrite(t.key, many('other', 0, 4, now + 3))
    expect(full.status).toBe(400)
    expect(full.headers.get('X-Prometheus-Remote-Write-Samples-Written')).toBe('0')
    expect(await full.text()).toContain('4 new series with 4 samples refused')
    expect((await tail(t.map, t.tenant)).length).toBe(before)
    // ...and the sender's retry of the mixed request is refused the same way and stores nothing twice.
    const batches = (await tailOfSlot(t.map, 0, t.tenant)).batches.length
    expect((await postWrite(t.key, mixed)).status).toBe(400)
    expect((await tailOfSlot(t.map, 0, t.tenant)).batches.length).toBe(batches)
  })

  it('OTLP: 200 with partial_success counting the refused points and naming the limit', async () => {
    const t = await tenantWith(2)
    const str = (key: string, v: string) => ({ key, value: { stringValue: v } })
    const body = (queues: string[]) => otlpProto({
      resourceMetrics: [{
        resource: { attributes: [str('service.name', 'svc'), str('service.instance.id', 'i1')] },
        scopeMetrics: [{ metrics: [{ name: 'depth', gauge: { dataPoints: queues.map((q, i) => ({ timeUnixNano: String(BigInt(now) * 1_000_000n), asDouble: i, attributes: [str('queue', q)] })) } }] }],
      }],
    })
    const ok = await postOtlp(t.key, body(['a', 'b']), 'application/x-protobuf')
    expect(ok.status).toBe(200)
    expect((await ok.arrayBuffer()).byteLength).toBe(0)
    const res = await postOtlp(t.key, JSON.stringify({
      resourceMetrics: [{
        resource: { attributes: [str('service.name', 'svc'), str('service.instance.id', 'i1')] },
        scopeMetrics: [{ metrics: [{ name: 'depth', gauge: { dataPoints: ['a', 'c', 'd'].map((q, i) => ({ timeUnixNano: String(BigInt(now + 1) * 1_000_000n), asDouble: i, attributes: [str('queue', q)] })) } }] }],
      }],
    }), 'application/json')
    expect(res.status).toBe(200)
    const out = (await res.json()) as { partialSuccess: { rejectedDataPoints: string; errorMessage: string } }
    expect(out.partialSuccess.rejectedDataPoints).toBe('2')
    expect(out.partialSuccess.errorMessage).toContain('active series limit reached: the limit is 2 active series per tenant')
    expect(out.partialSuccess.errorMessage).toContain('2 data points refused for 2 new series they need')
    // The point of the existing series was stored.
    expect((await tail(t.map, t.tenant)).filter((s) => s.labels.queue === 'a')).toHaveLength(2)
    expect((await tail(t.map, t.tenant)).some((s) => s.labels.queue === 'c' || s.labels.queue === 'd')).toBe(false)
  })

  it('each shard enforces its share, and one tenant\'s limit does not touch another tenant in the same shards', async () => {
    const t = await tenantWith(4, 2) // 2 per shard
    const jobFor = (slot: number): string => {
      for (let i = 0; ; i++) if (slotFor(t.map, t.tenant, `job=job-${i}\u0000instance=a:1`) === slot) return `job-${i}`
    }
    const on = (slot: number, lo: number, hi: number) => Array.from({ length: hi - lo }, (_, k) => one('up', lo + k, now, jobFor(slot)))
    // Three series for slot 0 (one too many), one for slot 1.
    const r = await postWrite(t.key, [...on(0, 0, 3), ...on(1, 0, 1)])
    expect(r.status).toBe(400)
    expect(await r.text()).toContain('(2 on each of its shards')
    expect((await shardStub(t.map, 0).seriesCount(t.tenant)).count).toBe(2)
    expect((await shardStub(t.map, 1).seriesCount(t.tenant)).count).toBe(1)
    expect(canon(await tail(t.map, t.tenant))).toEqual([...want(on(0, 0, 2)), ...want(on(1, 0, 1))].sort())
    // Another tenant using the SAME shard objects is not limited by this one.
    const other = newTenant('lim-other')
    const otherKey = await makeKey(other)
    await setPool(other, t.map)
    clearCaches()
    expect((await postWrite(otherKey, many('up', 0, 50))).status).toBe(204)
  })

  it('a limit of zero refuses every series; no limits record means the default, which these requests are far below', async () => {
    const zero = await tenantWith(0)
    const r = await postWrite(zero.key, many('up', 0, 3))
    expect(r.status).toBe(400)
    expect((await tail(zero.map, zero.tenant)).length).toBe(0)
    const none = await tenantWith(null)
    expect((await postWrite(none.key, many('up', 0, 300))).status).toBe(204)
    expect((await shardStub(none.map, 0).seriesCount(none.tenant)).count).toBe(300)
  })
})

describe('at the limit one batch is settled before the next (contracts/BATCH.md, "Active series"), against shards that only meter series', () => {
  /**
   * Stand-in shards: the series window and the batches of a real one, and nothing that can refuse for
   * another reason. `meanwhile`: what happens to a shard's window after each answer.
   */
  function meters(meanwhile: (window: Set<bigint>, answers: number) => void = () => {}) {
    const shards = new Map<string, { window: Set<bigint>; held: Set<string>; reserved: number; limits: number[]; again: number; rows: Set<string> }>()
    const at = (name: string) => {
      let s = shards.get(name)
      if (!s) shards.set(name, (s = { window: new Set(), held: new Set(), reserved: 0, limits: [], again: 0, rows: new Set() }))
      return s
    }
    const get = (name: string) => ({
      reserve: async () => (at(name).reserved++, { status: 'ok', token: 'grant', expiresInMs: 5000 }),
      release: async () => {},
      append: async (b: AppendRequest) => {
        const s = at(name)
        const answer = () => {
          s.limits.push(b.seriesLimit!)
          const ok = { status: 'ok', incarnation: 'one', seq: 1, duplicate: s.held.has(b.fingerprint) }
          if (ok.duplicate) return s.again++, ok
          const fresh = [...b.seriesIds!].filter((id) => !s.window.has(id))
          const room = Math.max(0, b.seriesLimit! - s.window.size)
          if (fresh.length > room) return { status: 'series_limit', limit: b.seriesLimit, current: s.window.size, refused: BigInt64Array.from(fresh.slice(room)) }
          for (const id of fresh) s.window.add(id)
          s.held.add(b.fingerprint)
          const d = decodeVZB1(b.payload)
          for (const r of d.rows) s.rows.add(`${d.series[r.series]!.id} ${r.ts}`)
          return ok
        }
        const r = answer()
        meanwhile(s.window, s.limits.length)
        return r
      },
    })
    return { at, env: { ...env, SHARD: { idFromName: (n: string) => n, get } as unknown as DurableObjectNamespace<Shard> } }
  }

  interface Point {
    /** Its series: this many, of the metric's `id`th combination of attributes. */
    width: number
    id: number
    /** Seconds ago. */
    ago?: number
    job?: string
  }
  function request(points: Point[], limits: Limits = DEFAULT_LIMITS) {
    const c = new Collector(limits, now)
    const enc = new TextEncoder()
    const ids = points.map(({ width, id, ago = 0, job = 'a' }) => {
      const series = Array.from({ length: width }, (_, i) => {
        const parts = ['__name__', 'h', 'job', job, 'le', String(i), 'p', String(id)].map((x) => enc.encode(x))
        const offs = new Int32Array(parts.length * 2)
        let at = 0
        parts.forEach((x, k) => {
          offs[2 * k] = at
          offs[2 * k + 1] = at += x.length
        })
        return c.addSeries(Uint8Array.from(parts.flatMap((x) => [...x])), offs, parts.length / 2)
      })
      c.addPoint(series, width, now - ago * 1000, new Uint8Array(8 * width))
      return series.map((i) => c.seriesId(i))
    })
    return { c, ids, rows: points.map((p, k) => ids[k]!.map((id) => `${id} ${now - (p.ago ?? 0) * 1000}`)) }
  }

  /** The same with these points in these batches, all for one shard. */
  function batched(batches: Point[][]) {
    const build: BuildBatches = () => new Map([[0, batches.flatMap((points) => {
      const { c } = request(points)
      return buildBatches(c, new Int32Array(c.nSeries), 1 << 20).get(0)!
    })]])
    return { ...request(batches.flat()), build }
  }
  const narrow = (n: number, from = 0): Point[] => Array.from({ length: n }, (_, i) => ({ width: 1, id: from + i }))

  it('a later batch does not take the room that an earlier one counted on', async () => {
    // Room for 8, all of which the first batch takes; it wants 9.
    const { c, ids, build } = batched([narrow(9), [{ width: 1, id: 9 }], [{ width: 1, id: 10 }, { width: 8, id: 11 }], [{ width: 1, id: 12 }, { width: 6, id: 13 }, { width: 8, id: 14 }]])
    const t = await tenantWith(8)
    const m = meters()
    const out = await appendAll(m.env, t.tenant, c, 'metrics', build)
    const shard = m.at(shardName(t.map, 0))
    expect(out).toMatchObject({ status: 'ok', rows: 8, limited: { limit: 8, share: 8, current: 8, points: 1 + 1 + 2 + 3, series: 1 + 1 + 9 + 15 } })
    expect([...shard.window]).toEqual(ids.slice(0, 8).flat())
    // The first batch twice, the others once: nothing of them is left to send again.
    expect([shard.reserved, shard.limits, shard.again]).toEqual([1, [8, 8, 8, 8, 8], 0])
  })

  it('a series with points in two batches counts as refused where it was, and not where it was stored', async () => {
    // Room for one. The first batch brings a and b, the second b again: refused in both, so a is stored alone.
    const [a, b, again] = [{ width: 1, id: 0, ago: 10 }, { width: 1, id: 1, ago: 10 }, { width: 1, id: 1 }]
    const { c, rows, build } = batched([[a, b], [again]])
    const t = await tenantWith(1)
    const full = meters()
    expect(await appendAll(full.env, t.tenant, c, 'metrics', build)).toMatchObject({ status: 'ok', rows: 1, limited: { points: 2, series: 1, rows: 2 } })
    expect([...full.at(shardName(t.map, 0)).rows]).toEqual(rows[0])
    // The window turns over between the two: then b fits the second time.
    const turning = meters((window, answers) => (answers === 2 ? window.clear() : null))
    expect(await appendAll(turning.env, t.tenant, c, 'metrics', build)).toMatchObject({ status: 'ok', rows: 2, limited: { points: 1, series: 1, rows: 1 } })
    expect([...turning.at(shardName(t.map, 0)).rows]).toEqual([...rows[0]!, ...rows[2]!])
  })

  it('answer every request: whole points, up to the limit, all of the series the tenant has, and exact counts', { timeout: 120_000 }, async () => {
    let many = 0
    let twice = 0
    let apart = 0
    for (let seed = 1; seed <= 200; seed++) {
      const r = new Rnd(3000 + seed)
      const slots = 1 + r.int(3)
      const share = 5 + r.int(60)
      const t = await tenantWith(share * slots, slots)
      const jobs = 1 + r.int(8)
      // Most points are narrow; some want most of what a shard has. In one to four export cycles.
      const some = Array.from({ length: 20 + r.int(100) }, (_, id) => ({ id, width: r.chance(0.1) ? 1 + r.int(share) : 1 + r.int(6), job: `job-${r.int(jobs)}` }))
      const cycles = 1 + r.int(4)
      const sent = Array.from({ length: cycles }, (_, k) => some.filter(() => r.chance(0.9)).map((p) => ({ ...p, ago: 10 * (cycles - k) }))).flat()
      const { c, ids, rows } = request(sent, { ...DEFAULT_LIMITS, maxBatchBytes: 4000 + r.int(2000) })
      const m = meters()
      const shardOf = sent.map((p) => m.at(shardName(t.map, slotFor(t.map, t.tenant, `job=${p.job}\u0000instance=`))))
      // Some of the series are active before, of some points all of them.
      ids.forEach((series, p) => {
        if (r.chance(0.4)) for (const id of series) if (shardOf[p]!.window.size < share && r.chance(0.9)) shardOf[p]!.window.add(id)
      })
      const active = ids.map((series, p) => series.every((id) => shardOf[p]!.window.has(id)))
      const batches = buildBatches(c, Int32Array.from({ length: c.nSeries }, (_, i) => slotFor(t.map, t.tenant, c.routes[c.routeOf[i]!]!)), c.limits.maxBatchBytes)

      const out = await appendAll(m.env, t.tenant, c)
      if (out.status !== 'ok') throw new Error(`seed ${seed}: ${out.status}`)
      const stored = rows.map((point, p) => point.filter((row) => shardOf[p]!.rows.has(row)).length)
      stored.forEach((n, p) => {
        expect([0, rows[p]!.length], `seed ${seed}, point ${p}`).toContain(n)
        if (active[p]) expect(n, `seed ${seed}, point ${p}`).toBe(rows[p]!.length)
      })
      expect([out.limited?.points ?? 0, out.rows], `seed ${seed}`).toEqual([stored.filter((n) => n === 0).length, stored.reduce((a, b) => a + b, 0)])
      for (const [slot, list] of batches) {
        const s = m.at(shardName(t.map, slot))
        expect(s.window.size).toBeLessThanOrEqual(share)
        expect([s.again, s.reserved]).toEqual([0, [...batches.values()].flat().length > 1 ? 1 : 0])
        // Nobody else writes, so what is left of a refused batch has its room.
        expect(s.limits.length).toBeLessThanOrEqual(2 * list.length)
        expect(new Set(s.limits)).toEqual(new Set([share]))
        if (list.length > 5) many++
        if (s.limits.length > list.length) twice++
      }
      if (new Set(sent.filter((_, p) => stored[p] === 0).map((p) => p.id)).size < stored.filter((n) => n === 0).length) apart++
      // Points are left out only of a shard that has no room for all that it was sent.
      const wanted = new Map(shardOf.map((s) => [s, new Set(s.window)]))
      ids.forEach((series, p) => series.forEach((id) => wanted.get(shardOf[p]!)!.add(id)))
      stored.forEach((n, p) => {
        if (n === 0) expect(wanted.get(shardOf[p]!)!.size, `seed ${seed}, point ${p}`).toBeGreaterThan(share)
      })
    }
    expect(many).toBeGreaterThan(50)
    expect(twice).toBeGreaterThan(50)
    expect(apart).toBeGreaterThan(50)
  })

  it('leaves no room from the third time on, when others take what there was', async () => {
    // Three series the tenant has and six new ones, with room for four; other requests take that two by two.
    const { c, ids, build } = batched([narrow(9)])
    const t = await tenantWith(10)
    let other = 0n
    const m = meters((window) => {
      for (let i = 0; i < 2; i++) if (window.size < 10) window.add(--other)
    })
    const shard = m.at(shardName(t.map, 0))
    for (const id of [...ids.slice(0, 3).flat(), 1n, 2n, 3n]) shard.window.add(id)
    const out = await appendAll(m.env, t.tenant, c, 'metrics', build)
    // The third time the limit is what the shard counted before, 8, and all that is new is refused at once.
    expect(shard.limits).toEqual([10, 10, 8, 10])
    // The series it has were written; all the others are counted, each once.
    expect(out).toMatchObject({ status: 'ok', rows: 3, limited: { points: 6, series: 6, rows: 6, current: 10 } })
    expect([...shard.window].filter((id) => ids.flat().includes(id))).toEqual(ids.slice(0, 3).flat())
  })

  it('sends a batch at most five times, and then the sender is asked to send the request again', async () => {
    const t = await tenantWith(20)
    /** A shard that refuses the last series of whatever it is sent, but for the first `taken` batches. */
    const never = (taken = 0) => {
      const m = meters()
      const real = m.env.SHARD.get('' as unknown as DurableObjectId) as unknown as { append(b: AppendRequest): Promise<unknown> }
      const sent: number[] = []
      const append = async (b: AppendRequest) => {
        sent.push(b.seriesIds!.length)
        return sent.length > taken ? { status: 'series_limit', limit: b.seriesLimit, current: 1, refused: b.seriesIds!.slice(-1) } : real.append(b)
      }
      const SHARD = { idFromName: (n: string) => n, get: () => ({ ...real, append }) } as unknown as DurableObjectNamespace<Shard>
      return { sent, env: { ...m.env, SHARD } }
    }
    const one = batched([narrow(9)])
    const alone = never()
    // Nothing of the request is stored, and the sender is told so.
    expect(await appendAll(alone.env, t.tenant, one.c, 'metrics', one.build)).toMatchObject({ status: 'unavailable', reason: 'active series changed while the request was appended; nothing was stored', retryAfterMs: 1000 })
    expect(alone.sent).toEqual([9, 8, 7, 6, 5])

    // A batch before it is.
    const two = batched([narrow(2), narrow(9, 2)])
    const after = never(1)
    expect(await appendAll(after.env, t.tenant, two.c, 'metrics', two.build)).toMatchObject({ status: 'unavailable', reason: 'active series changed while the request was appended', retryAfterMs: 1000 })
    expect(after.sent).toEqual([2, 9, 8, 7, 6, 5])
  })

  it('reports only what the attempt that counts was refused, when the shard map is a newer one', async () => {
    // Two shards, room for two series on each. The first knows a newer map, in which its series have more room.
    const t = await tenantWith(4, 2)
    const jobs = [0, 1].map((slot) => {
      for (let i = 0; ; i++) if (slotFor(t.map, t.tenant, `job=job-${i}\u0000instance=`) === slot) return `job-${i}`
    })
    const { c } = request([...Array.from({ length: 3 }, (_, id) => ({ width: 1, id, job: jobs[0]! })), { width: 1, id: 9, job: jobs[1]! }])
    const m = meters()
    const SHARD = m.env.SHARD as unknown as { get(name: string): { append(b: AppendRequest): Promise<unknown>; reserve(): Promise<unknown> } }
    const seen: string[] = []
    const get = (name: string) => {
      const real = SHARD.get(name)
      return { ...real, append: async (b: AppendRequest) => {
        const r = b.epoch === 1 && name === shardName(t.map, 1) ? { status: 'stale_epoch', epoch: 2 } : await real.append(b)
        seen.push(`${b.epoch} ${(r as { status: string }).status}`)
        return r
      } }
    }
    await poolMap(env, t.tenant) // and keeps it
    await setPool(t.tenant, { ...t.map, epoch: 2, pool: `${t.map.pool}/2`, slots: 1, spread: 1 })
    const out = await appendAll({ ...m.env, SHARD: { ...m.env.SHARD, get } } as unknown as typeof m.env, t.tenant, c)
    expect(seen).toContain('1 series_limit')
    expect(seen).toContain('1 stale_epoch')
    expect(seen.at(-1)).toBe('2 ok')
    expect(out).toMatchObject({ status: 'ok', rows: 4 })
    expect(out).not.toHaveProperty('limited')
  })

  it('names the count of the fullest shard, whichever answered last', async () => {
    const t = await tenantWith(20, 2)
    const jobs = [0, 1].map((slot) => {
      for (let i = 0; ; i++) if (slotFor(t.map, t.tenant, `job=job-${i}\u0000instance=`) === slot) return `job-${i}`
    })
    for (const fullest of [0, 1]) {
      const { c } = request([0, 1].flatMap((slot) => Array.from({ length: 11 }, (_, id) => ({ width: 1, id: 100 * slot + id, job: jobs[slot]! }))))
      const m = meters()
      for (const slot of [0, 1]) for (let i = 0; i < (slot === fullest ? 9 : 4); i++) m.at(shardName(t.map, slot)).window.add(BigInt(-1 - i))
      expect(await appendAll(m.env, t.tenant, c), `slot ${fullest}`).toMatchObject({ status: 'ok', limited: { limit: 20, share: 10, current: 9, points: 10 + 5 } })
    }
  })
})
