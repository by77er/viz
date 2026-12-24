import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { type PoolMap, shardName, slotFor } from '../../shard/src/pool'
import type { AppendRequest, Shard } from '../../shard/src/shard'
import { Collector, buildBatches } from '../src/batch'
import { clearCaches } from '../src/index'
import { DEFAULT_LIMITS, type Limits } from '../src/limits'
import { type BuildBatches, DEFAULT_ACTIVE_SERIES, activeSeriesLimit, appendAll, shardShare } from '../src/route'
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
      for (const b of batches) {
        const d = decodeVZB1(b.bytes)
        expect([...b.seriesIds]).toEqual(d.series.map((s) => s.id))
        expect(b.seriesIds.length).toBe(new DataView(b.bytes.buffer).getUint32(12, true))
        for (const s of d.series) expect(s.id).toBe(refSeriesId(s.labels))
      }
    }
    // Skipped rows are not there, and neither is a series that has no other.
    const skip = new Uint8Array(c.nRows)
    skip[3] = 1
    const rows = [...buildBatches(c, slots, 1 << 20, skip).values()].flat().reduce((a, b) => a + b.rows, 0)
    expect(rows).toBe(79)
    const ids = [...buildBatches(c, slots, 1 << 20, skip).values()].flat().flatMap((b) => [...b.seriesIds])
    expect(ids).not.toContain(c.seriesId(3))
    expect(ids).toHaveLength(79)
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

describe('the rounds at the limit (contracts/BATCH.md, "Active series"), against shards that only meter series', () => {
  /** Stand-in shards: the series window and the batches of a real one, and nothing that can refuse for another reason. */
  function meters() {
    const shards = new Map<string, { window: Set<bigint>; held: Set<string>; rounds: number; again: number; ids: bigint[] }>()
    const at = (name: string) => {
      let s = shards.get(name)
      if (!s) shards.set(name, (s = { window: new Set(), held: new Set(), rounds: 0, again: 0, ids: [] }))
      return s
    }
    const get = (name: string) => ({
      reserve: async () => (at(name).rounds++, { status: 'ok', token: 'grant', expiresInMs: 5000 }),
      release: async () => {},
      append: async (b: AppendRequest) => {
        const s = at(name)
        const ok = { status: 'ok', incarnation: 'one', seq: 1, duplicate: s.held.has(b.fingerprint) }
        if (ok.duplicate) return s.again++, ok
        const fresh = [...b.seriesIds!].filter((id) => !s.window.has(id))
        const room = Math.max(0, b.seriesLimit! - s.window.size)
        if (fresh.length > room) return { status: 'series_limit', limit: b.seriesLimit, current: s.window.size, refused: BigInt64Array.from(fresh.slice(room)) }
        for (const id of fresh) s.window.add(id)
        s.held.add(b.fingerprint)
        s.ids.push(...b.seriesIds!)
        return ok
      },
    })
    return { at, env: { ...env, SHARD: { idFromName: (n: string) => n, get } as unknown as DurableObjectNamespace<Shard> } }
  }

  /** A request whose points have these numbers of series, all of them new; `job` gives a point's sender. */
  function request(widths: number[], limits: Limits = DEFAULT_LIMITS, job: (point: number) => string = () => 'a') {
    const c = new Collector(limits, now)
    const enc = new TextEncoder()
    const points = widths.map((width, p) => {
      const series = Array.from({ length: width }, (_, i) => {
        const parts = ['__name__', 'h', 'job', job(p), 'le', String(i), 'p', String(p)].map((x) => enc.encode(x))
        const offs = new Int32Array(parts.length * 2)
        let at = 0
        parts.forEach((x, k) => {
          offs[2 * k] = at
          offs[2 * k + 1] = at += x.length
        })
        return c.addSeries(Uint8Array.from(parts.flatMap((x) => [...x])), offs, parts.length / 2)
      })
      c.addPoint(series, width, now, new Uint8Array(8 * width))
      return series.map((i) => c.seriesId(i))
    })
    return { c, points }
  }

  it('go on for as long as batches that are taken use up the room others counted on', async () => {
    // Room for 8. The first batch wants 9 series and is refused, and so keeps 8; every later batch gets
    // one series in, each a round after the one before it, and takes the last place the first batch kept.
    const batches = [Array(9).fill(1), [1], [1, 8], [1, 6, 8]]
    const { c, points } = request(batches.flat())
    const batchOf = batches.flatMap((b, i) => b.flatMap((width) => Array<number>(width).fill(i)))
    const build: BuildBatches = (slots, max, skip) =>
      new Map([[0, batches.flatMap((_, i) => buildBatches(c, slots, max, Uint8Array.from(batchOf, (b, r) => (b !== i || skip?.[r] ? 1 : 0))).get(0) ?? [])]])
    const t = await tenantWith(8)
    const m = meters()
    const out = await appendAll(m.env, t.tenant, c, 'metrics', build)
    const shard = m.at(shardName(t.map, 0))
    // Five of the first batch, and the narrow point of each other one. `series`: those the shard named.
    expect(out).toMatchObject({ status: 'ok', rows: 8, limited: { points: 4 + 1 + 2, series: 4 + 2 + 9 } })
    expect([...shard.window].sort()).toEqual([...points.slice(0, 5), points[9]!, points[10]!, points[12]!].flat().sort())
    expect([shard.rounds, shard.again]).toEqual([5, 0])
  })

  it('answer every request: whole points, up to the limit, and all of the series the tenant has', { timeout: 120_000 }, async () => {
    const rounds: number[] = []
    let many = 0
    for (let seed = 1; seed <= 200; seed++) {
      const r = new Rnd(3000 + seed)
      const slots = 1 + r.int(3)
      const share = 5 + r.int(60)
      const t = await tenantWith(share * slots, slots)
      const jobs = 1 + r.int(8)
      const job = Array.from({ length: 20 + r.int(200) }, () => `job-${r.int(jobs)}`)
      const { c, points } = request(job.map(() => 1 + r.int(6)), { ...DEFAULT_LIMITS, maxBatchBytes: 600 + r.int(2000) }, (p) => job[p]!)
      const m = meters()
      const shardOf = job.map((j) => m.at(shardName(t.map, slotFor(t.map, t.tenant, `job=${j}\u0000instance=`))))
      // Some of the series are active before, of some points all of them.
      points.forEach((ids, p) => {
        if (r.chance(0.4)) for (const id of ids) if (shardOf[p]!.window.size < share && r.chance(0.9)) shardOf[p]!.window.add(id)
      })
      const active = points.map((ids, p) => ids.every((id) => shardOf[p]!.window.has(id)))

      const out = await appendAll(m.env, t.tenant, c)
      expect(out.status, `seed ${seed}`).toBe('ok')
      const stored = points.map((ids, p) => ids.filter((id) => shardOf[p]!.ids.includes(id)).length)
      stored.forEach((n, p) => {
        expect([0, points[p]!.length], `seed ${seed}, point ${p}`).toContain(n)
        if (active[p]) expect(n, `seed ${seed}, point ${p}`).toBe(points[p]!.length)
      })
      const left = stored.filter((n) => n === 0).length
      expect(out.status === 'ok' ? out.limited?.points ?? 0 : -1).toBe(left)
      for (const s of new Set(shardOf)) {
        expect(s.window.size).toBeLessThanOrEqual(share)
        expect(s.again).toBe(0)
        rounds.push(s.rounds)
        if (s.held.size > 5 && s.rounds > 1) many++
      }
      // A point is left out only for a shard that is full, or too full for a whole point.
      points.forEach((_, p) => {
        if (stored[p] === 0) expect(shardOf[p]!.window.size, `seed ${seed}, point ${p}`).toBeGreaterThan(share - 6)
      })
    }
    // Requests of many batches at the limit, and few rounds for each: most of them two.
    expect(many).toBeGreaterThan(50)
    expect(Math.max(...rounds)).toBeLessThanOrEqual(5)
    expect(rounds.filter((n) => n <= 2).length).toBeGreaterThan(rounds.length / 2)
  })
})
