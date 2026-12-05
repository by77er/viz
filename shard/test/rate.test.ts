/**
 * The ingest byte rate of spans and logs (D85; contracts/BATCH.md "Ingest byte rate"): once a
 * tenant has stored `bytesPerSecond` x the window (the allowance) in the last `rateWindowMs`, a
 * batch is refused `backpressure`/`rate` with nothing stored; below it any batch is admitted (an
 * overdraft, review M-2). The count is the tenant's own, survives an eviction (rebuilt from the
 * batch rows), counts grants and the open group, never refuses a duplicate or an append under a
 * grant, gives up nothing on a refusal, and holds no memory for a tenant sent no rate (M-1).
 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { Shard } from '../src/shard'

let n = 0
const fresh = () => env.SHARD.get(env.SHARD.idFromName(`rate-${Date.now().toString(36)}/${n++}`))
const payload = (size: number, tag = 0) => {
  const p = new Uint8Array(size)
  if (size >= 4) new DataView(p.buffer).setUint32(0, tag, true)
  return p
}
const rows = (s: DurableObjectStub<Shard>, tenant: string) =>
  runInDurableObject(s, (_i, state) => state.storage.sql.exec(`SELECT COUNT(*) AS n FROM batch WHERE tenant = ?`, tenant).one().n as number)
const append = (s: DurableObjectStub<Shard>, tenant: string, fp: string, size: number, bytesPerSecond?: number, reservation?: string) =>
  s.append({ tenant, epoch: 1, fingerprint: fp, payload: payload(size), rows: 1, ...(bytesPerSecond !== undefined ? { bytesPerSecond } : {}), ...(reservation ? { reservation } : {}) })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('ingest byte rate (D85)', () => {
  it('admits up to bytesPerSecond x the window, refuses past it with nothing stored, and says when to retry', async () => {
    const s = fresh()
    // 100 bytes a second over 10 s: 1,000 bytes in the window.
    await s.configure({ rateWindowMs: 10_000 })
    expect(await append(s, 'a', 'f1', 600, 100)).toMatchObject({ status: 'ok', duplicate: false })
    expect(await append(s, 'a', 'f2', 400, 100)).toMatchObject({ status: 'ok', duplicate: false })
    const r = await append(s, 'a', 'f3', 1, 100)
    expect(r).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // The first 600 bytes must age out: at most the window, and more than nine tenths of it now.
    const wait = (r as { retryAfterMs: number }).retryAfterMs
    expect(wait).toBeGreaterThan(9_000)
    expect(wait).toBeLessThanOrEqual(10_000)
    expect(await rows(s, 'a')).toBe(2)
    expect(await s.stats()).toMatchObject({ refusedRate: 1 })
    // A retry of a stored batch is a duplicate, not a refusal, and stores nothing.
    expect(await append(s, 'a', 'f2', 400, 100)).toMatchObject({ status: 'ok', duplicate: true })
    // Without a rate the same shard does not limit (the caller did not ask: a metric shard, or no limit set).
    expect(await append(s, 'a', 'f4', 500)).toMatchObject({ status: 'ok', duplicate: false })
  })

  it('is per tenant: another tenant on the same shard is not refused for the first one\'s bytes', async () => {
    const s = fresh()
    await s.configure({ rateWindowMs: 10_000 })
    expect(await append(s, 'a', 'f1', 1000, 100)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'a', 'f2', 10, 100)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await append(s, 'b', 'f2', 1000, 100)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'b', 'f3', 10, 100)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // A tenant whose id differs from a's by case only is its own tenant too.
    expect(await append(s, 'A', 'f2', 1000, 100)).toMatchObject({ status: 'ok' })
    // A window already in memory never takes another tenant's bytes: b's, built before a appends.
    const u = fresh()
    await u.configure({ rateWindowMs: 10_000 })
    expect(await append(u, 'b', 'x', 100, 100)).toMatchObject({ status: 'ok' })
    expect(await append(u, 'a', 'y', 1000, 100)).toMatchObject({ status: 'ok' })
    expect(await append(u, 'b', 'z', 900, 100)).toMatchObject({ status: 'ok' })
    expect(await append(u, 'b', 'w', 1, 100)).toMatchObject({ status: 'backpressure', scope: 'rate' })
  })

  it('bytes age out of the window', async () => {
    const s = fresh()
    await s.configure({ rateWindowMs: 300 })
    // 1,000 bytes a second over 0.3 s: 300 bytes.
    expect(await append(s, 'a', 'f1', 300, 1000)).toMatchObject({ status: 'ok' })
    const r = await append(s, 'a', 'f2', 100, 1000)
    expect(r).toMatchObject({ status: 'backpressure', scope: 'rate' })
    await sleep((r as { retryAfterMs: number }).retryAfterMs + 50)
    expect(await append(s, 'a', 'f2', 100, 1000)).toMatchObject({ status: 'ok', duplicate: false })
  })

  it('below the allowance a batch of any size is admitted (an overdraft), and the tenant then waits until it has aged out', async () => {
    const s = fresh()
    await s.configure({ rateWindowMs: 10_000 })
    // 10 bytes a second: 100 in the window; one batch of 5,000 gets in when nothing else is there.
    expect(await append(s, 'a', 'big', 5000, 10)).toMatchObject({ status: 'ok' })
    const r = await append(s, 'a', 'small', 1, 10)
    expect(r).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // And with bytes already in the window, as long as they are below the allowance.
    const s2 = fresh()
    await s2.configure({ rateWindowMs: 10_000 })
    expect(await append(s2, 'a', 'small', 99, 10)).toMatchObject({ status: 'ok' })
    expect(await append(s2, 'a', 'big', 5000, 10)).toMatchObject({ status: 'ok' })
    const r2 = await append(s2, 'a', 'next', 1, 10)
    expect(r2).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // Both stored batches must age out: the whole window from the second.
    expect((r2 as { retryAfterMs: number }).retryAfterMs).toBeGreaterThan(9_000)
  })

  it('a request larger than the allowance gets in while the tenant keeps writing under its rate (review M-2, R4)', async () => {
    const s = fresh()
    // 1,000 bytes a second over 0.3 s: 300 bytes. Background at 60 % of it: 30 bytes every 50 ms.
    await s.configure({ rateWindowMs: 300 })
    let stop = false
    let bg = 0
    let bgOk = 0
    const background = (async () => {
      while (!stop) {
        if ((await append(s, 'a', `bg${bg++}`, 30, 1000)).status === 'ok') bgOk++
        await sleep(50)
      }
    })()
    await sleep(400)
    let tries = 0
    let admitted = false
    while (!admitted && tries < 15) {
      tries++
      const r = await append(s, 'a', 'big', 400, 1000)
      if (r.status === 'ok') admitted = true
      else await sleep(Math.min((r as { retryAfterMs: number }).retryAfterMs, 400))
    }
    stop = true
    await background
    expect(admitted, `refused ${tries} times`).toBe(true)
    expect(bgOk).toBeGreaterThan(0)
  })

  it('survives an eviction: the count is rebuilt from the batch rows', async () => {
    const s = fresh()
    await s.configure({ rateWindowMs: 60_000 })
    // 20 x 60 = 1,200 in the window.
    expect(await append(s, 'a', 'f1', 700, 20)).toMatchObject({ status: 'ok' })
    await evictDurableObject(s)
    // 700 rebuilt: below the allowance, admitted; 1,200 now.
    expect(await append(s, 'a', 'f2', 500, 20)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'a', 'f3', 1, 20)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    await evictDurableObject(s)
    expect(await append(s, 'a', 'f4', 1, 20)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // The other tenant's rows are not counted for it after the rebuild either.
    expect(await append(s, 'b', 'f4', 1200, 20)).toMatchObject({ status: 'ok' })
  })

  it('counts a batch whose payload is gone: its row keeps its size through the alarm and an eviction (default fingerprintTtlMs)', async () => {
    const s = fresh()
    await s.configure({ rateWindowMs: 60_000 })
    expect(await append(s, 'a', 'f1', 1200, 20)).toMatchObject({ status: 'ok' })
    // As if flushed, recorded and its payload given up: the row keeps `at` and `bytes`.
    await runInDurableObject(s, (_i, state) => {
      state.storage.sql.exec(`UPDATE batch SET payload = NULL WHERE tenant = 'a'`)
    })
    await evictDurableObject(s)
    await runDurableObjectAlarm(s)
    expect(await rows(s, 'a')).toBe(1)
    await evictDurableObject(s)
    expect(await append(s, 'a', 'f2', 1, 20)).toMatchObject({ status: 'backpressure', scope: 'rate' })
  })

  it('reserve checks a request\'s batches together, a grant counts until appended, and an append under it is not refused', async () => {
    const s = fresh()
    await s.configure({ rateWindowMs: 10_000 })
    // 1,000 bytes in the window.
    expect(await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'f1', bytes: 600 }, { fingerprint: 'f2', bytes: 600 }], bytesPerSecond: 100 }))
      .toEqual({ status: 'ok', token: expect.any(String), expiresInMs: expect.any(Number) })
    // The first grant was below the allowance (an overdraft: 1,200 > 1,000 alone): admitted, and now it counts.
    const g = await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'g1', bytes: 10 }], bytesPerSecond: 100 })
    expect(g).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await append(s, 'a', 'g1', 10, 100)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    const s1 = fresh()
    await s1.configure({ rateWindowMs: 10_000 })
    expect(await append(s1, 'a', 'x', 1000, 100)).toMatchObject({ status: 'ok' })
    // 1,000 stored: at the allowance, refused, nothing held.
    expect(await s1.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'f1', bytes: 300 }, { fingerprint: 'f2', bytes: 300 }], bytesPerSecond: 100 })).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await s1.stats()).toMatchObject({ reservations: 0, refusedReserve: 1 })
    // A probe answers the same and holds nothing.
    expect(await s1.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'f1', bytes: 300 }, { fingerprint: 'f2', bytes: 300 }], bytesPerSecond: 100, hold: false })).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await s1.stats()).toMatchObject({ reservations: 0 })
    const s2 = fresh()
    await s2.configure({ rateWindowMs: 10_000 })
    expect(await append(s2, 'a', 'x', 500, 100)).toMatchObject({ status: 'ok' })
    // 500 + 250 + 250: granted; the appends under it are admitted even though, counted with the
    // grant itself, the window is full.
    const ok = await s2.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'f1', bytes: 250 }, { fingerprint: 'f2', bytes: 250 }], bytesPerSecond: 100 })
    if (ok.status !== 'ok' || ok.token === null) throw new Error(JSON.stringify(ok))
    expect(await append(s2, 'a', 'f1', 250, 100, ok.token)).toMatchObject({ status: 'ok', duplicate: false })
    expect(await append(s2, 'a', 'f2', 250, 100, ok.token)).toMatchObject({ status: 'ok', duplicate: false })
    expect(await append(s2, 'a', 'f3', 1, 100)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await rows(s2, 'a')).toBe(3)
  })

  it('counts appends waiting in the open group', async () => {
    const s = fresh()
    await s.configure({ rateWindowMs: 10_000, groupWindowMs: 50 })
    const first = append(s, 'a', 'f1', 1000, 100)
    const second = append(s, 'a', 'f2', 1, 100)
    const [a, b] = await Promise.all([first, second])
    expect(a).toMatchObject({ status: 'ok' })
    expect(b).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await rows(s, 'a')).toBe(1)
  })

  it('another tenant waiting in the open group does not count (review M-4, K2)', async () => {
    const s = fresh()
    await s.configure({ rateWindowMs: 10_000, groupWindowMs: 50 })
    expect(await append(s, 'a', 'a0', 100, 100)).toMatchObject({ status: 'ok' })
    const b = append(s, 'b', 'b1', 950, 100)
    await sleep(10)
    // b's 950 wait in the open group; a holds 100 of its 1,000.
    const a = append(s, 'a', 'a1', 800, 100)
    expect(await b).toMatchObject({ status: 'ok' })
    expect(await a).toMatchObject({ status: 'ok' })
  })

  it('another tenant\'s grant does not count (review M-4, K3)', async () => {
    const s = fresh()
    await s.configure({ rateWindowMs: 10_000 })
    expect(await append(s, 'a', 'a0', 100, 100)).toMatchObject({ status: 'ok' })
    expect(await s.reserve({ tenant: 'b', epoch: 1, batches: [{ fingerprint: 'x', bytes: 900 }, { fingerprint: 'y', bytes: 100 }], bytesPerSecond: 100 })).toMatchObject({ status: 'ok' })
    expect(await append(s, 'a', 'a1', 800, 100)).toMatchObject({ status: 'ok' })
    expect(await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'a2', bytes: 50 }], bytesPerSecond: 100, hold: false })).toMatchObject({ status: 'ok' })
  })

  it('a rate refusal gives up no recorded payload (D82 N-2; review M-4, K6)', async () => {
    const s = fresh()
    await s.configure({ rateWindowMs: 10_000, tenantMaxBytes: 1000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    // 900 bytes stored, sealed and recorded: reclaimable, and in the rate window.
    for (let i = 0; i < 3; i++) expect(await append(s, 'a', `r${i}`, 300)).toMatchObject({ status: 'ok' })
    const seg = (await s.seal('a'))!
    expect(await s.recorded('a', seg.incarnation, seg.seqHi)).toMatchObject({ status: 'ok' })
    // 90 a second: 900 in the window, at the allowance. Room alone would reclaim the 900 for 300 more.
    expect(await append(s, 'a', 'x', 300, 90)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'y', bytes: 300 }], bytesPerSecond: 90 })).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await s.stats()).toMatchObject({ reclaimedBytes: 0 })
    expect(await s.describe('a')).toMatchObject({ retainedBytes: 900, discardedThrough: 0 })
    expect(await s.tailRead('a', seg.incarnation, 0)).toMatchObject({ status: 'ok' })
  })

  it('holds no count for a tenant sent no rate, and keeps only the window of one that is (review M-1)', async () => {
    type Rates = Map<string, { at: number[]; head: number; sum: number }>
    const rates = (s: DurableObjectStub<Shard>) => runInDurableObject(s, (i: Shard) => {
      const m = (i as unknown as { rates: Rates }).rates
      return Object.fromEntries([...m].map(([k, w]) => [k, { live: w.at.length - w.head, sum: w.sum }]))
    })
    const s = fresh()
    await s.configure({ rateWindowMs: 100 })
    expect(await append(s, 'a', 'l0', 10, 1_000_000)).toMatchObject({ status: 'ok' })
    expect(await rates(s)).toEqual({ a: { live: 1, sum: 10 } })
    // The limit is lifted (or an older edge sends the batch): the count goes, and stays gone.
    for (let i = 0; i < 300; i++) expect(await append(s, 'a', `u${i}`, 10)).toMatchObject({ status: 'ok' })
    expect(await rates(s)).toEqual({})
    // Appends under one grant are not checked one by one: the commit still ages the window.
    const fps = Array.from({ length: 40 }, (_, i) => `g${i}`)
    const g = await s.reserve({ tenant: 'a', epoch: 1, batches: fps.map((fingerprint) => ({ fingerprint, bytes: 10 })), bytesPerSecond: 1_000_000 })
    if (g.status !== 'ok' || g.token === null) throw new Error(JSON.stringify(g))
    const t0 = Date.now()
    for (const f of fps) {
      expect(await append(s, 'a', f, 10, 1_000_000, g.token)).toMatchObject({ status: 'ok' })
      await sleep(10)
    }
    expect(Date.now() - t0).toBeGreaterThan(250)
    const w = (await rates(s)).a!
    // At most the last 100 ms of the 40 appends (one every 10 ms or more), never all of them.
    expect(w.live).toBeLessThan(20)
    expect(w.sum).toBe(w.live * 10)
  })

  it('Retry-After counts granted bytes: they leave only when the stored bytes after them have aged out (review m-1)', async () => {
    const s = fresh()
    // 500 bytes a second over 2 s: 1,000 in the window.
    await s.configure({ rateWindowMs: 2_000 })
    expect(await append(s, 'a', 'f1', 300, 500)).toMatchObject({ status: 'ok' })
    await sleep(600)
    expect(await append(s, 'a', 'f2', 600, 500)).toMatchObject({ status: 'ok' })
    // 900 stored, below the allowance: a grant of 400 more.
    expect(await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'g', bytes: 400 }], bytesPerSecond: 500 })).toMatchObject({ status: 'ok' })
    const r = await append(s, 'a', 'f3', 1, 500)
    expect(r).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // 1,300 counted: f1 leaving gives 1,000, still at the allowance; f2 must leave too, about 2 s
    // from now (f1 alone would say about 1.4 s).
    expect((r as { retryAfterMs: number }).retryAfterMs).toBeGreaterThan(1_700)
  })

  it('a rebuilt window is in time order: the oldest bytes age out first (review m-3)', async () => {
    const s = fresh()
    // 600 bytes a second over 1 s: 600 in the window.
    await s.configure({ rateWindowMs: 1_000 })
    const t0 = Date.now()
    expect(await append(s, 'a', 'old', 500, 600)).toMatchObject({ status: 'ok' })
    await sleep(500)
    expect(await append(s, 'a', 'new', 100, 600)).toMatchObject({ status: 'ok' })
    await evictDurableObject(s)
    const r = await append(s, 'a', 'x', 1, 600)
    expect(r).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // The older 500 leave first, about 1 s after t0; not when the newer 100 leave (1.5 s).
    const wait = (r as { retryAfterMs: number }).retryAfterMs
    expect(Date.now() + wait - t0).toBeLessThan(1_300)
    await sleep(Math.max(0, t0 + 1_100 - Date.now()))
    expect(await append(s, 'a', 'x', 1, 600)).toMatchObject({ status: 'ok' })
  })

  it('refuses a bytesPerSecond that is not a positive safe integer, never guessing one', async () => {
    const s = fresh()
    for (const bad of [0, -1, 1.5, Number.NaN, 2 ** 60]) {
      expect(await append(s, 'a', `f${bad}`, 10, bad)).toMatchObject({ status: 'invalid' })
      await runInDurableObject(s, async (inst: Shard) => {
        await expect(inst.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'x', bytes: 10 }], bytesPerSecond: bad })).rejects.toThrow(/bytesPerSecond/)
      })
    }
    expect(await rows(s, 'a')).toBe(0)
  })
})
