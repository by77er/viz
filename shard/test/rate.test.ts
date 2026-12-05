/**
 * The ingest byte rate of spans and logs (D85; contracts/BATCH.md "Ingest byte rate"): a tenant
 * may have stored at most `bytesPerSecond` x the window in the last `rateWindowMs`; a batch that
 * would take it past that is refused `backpressure`/`rate` with nothing stored; the count is the
 * tenant's own, survives an eviction (rebuilt from the batch rows), counts grants and the open
 * group, and never refuses a duplicate or an append under a grant.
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
    expect(await append(u, 'b', 'z', 800, 100)).toMatchObject({ status: 'ok' })
    expect(await append(u, 'b', 'w', 101, 100)).toMatchObject({ status: 'backpressure', scope: 'rate' })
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

  it('a batch larger than the allowance is admitted into an empty window only', async () => {
    const s = fresh()
    await s.configure({ rateWindowMs: 10_000 })
    // 10 bytes a second: 100 in the window; one batch of 5,000 still gets in when nothing else is there.
    expect(await append(s, 'a', 'big', 5000, 10)).toMatchObject({ status: 'ok' })
    const r = await append(s, 'a', 'small', 1, 10)
    expect(r).toMatchObject({ status: 'backpressure', scope: 'rate' })
    const s2 = fresh()
    await s2.configure({ rateWindowMs: 10_000 })
    expect(await append(s2, 'a', 'small', 1, 10)).toMatchObject({ status: 'ok' })
    expect(await append(s2, 'a', 'big', 5000, 10)).toMatchObject({ status: 'backpressure', scope: 'rate' })
  })

  it('survives an eviction: the count is rebuilt from the batch rows', async () => {
    const s = fresh()
    await s.configure({ rateWindowMs: 60_000 })
    expect(await append(s, 'a', 'f1', 900, 20)).toMatchObject({ status: 'ok' })
    await evictDurableObject(s)
    // 20 x 60 = 1,200: 900 stored, 400 more do not fit.
    expect(await append(s, 'a', 'f2', 400, 20)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await append(s, 'a', 'f3', 300, 20)).toMatchObject({ status: 'ok' })
    await evictDurableObject(s)
    expect(await append(s, 'a', 'f4', 1, 20)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // The other tenant's rows are not counted for it after the rebuild either.
    expect(await append(s, 'b', 'f4', 1200, 20)).toMatchObject({ status: 'ok' })
  })

  it('keeps a batch row through the window even when fingerprints are kept for less, so the alarm cannot lose the count', async () => {
    const s = fresh()
    await s.configure({ rateWindowMs: 60_000, fingerprintTtlMs: 0 })
    expect(await append(s, 'a', 'f1', 1000, 20)).toMatchObject({ status: 'ok' })
    // As if flushed, recorded and its payload given up: the row keeps `at` and `bytes`.
    await runInDurableObject(s, (_i, state) => {
      state.storage.sql.exec(`UPDATE batch SET payload = NULL WHERE tenant = 'a'`)
    })
    await evictDurableObject(s)
    await runDurableObjectAlarm(s)
    expect(await rows(s, 'a')).toBe(1)
    await evictDurableObject(s)
    expect(await append(s, 'a', 'f2', 300, 20)).toMatchObject({ status: 'backpressure', scope: 'rate' })
  })

  it('reserve checks a request\'s batches together, a grant counts until appended, and an append under it is not refused', async () => {
    const s = fresh()
    await s.configure({ rateWindowMs: 10_000 })
    // 1,000 bytes in the window.
    expect(await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'f1', bytes: 600 }, { fingerprint: 'f2', bytes: 600 }], bytesPerSecond: 100 }))
      .toEqual({ status: 'ok', token: expect.any(String), expiresInMs: expect.any(Number) })
    // The first grant was into an empty window (1,200 > 1,000 alone): admitted, and now it counts.
    const g = await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'g1', bytes: 10 }], bytesPerSecond: 100 })
    expect(g).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await append(s, 'a', 'g1', 10, 100)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    const s2 = fresh()
    await s2.configure({ rateWindowMs: 10_000 })
    expect(await append(s2, 'a', 'x', 500, 100)).toMatchObject({ status: 'ok' })
    // 500 stored + 300 + 300 > 1,000: refused, nothing held.
    expect(await s2.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'f1', bytes: 300 }, { fingerprint: 'f2', bytes: 300 }], bytesPerSecond: 100 })).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await s2.stats()).toMatchObject({ reservations: 0, refusedReserve: 1 })
    // A probe answers the same and holds nothing.
    expect(await s2.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'f1', bytes: 300 }, { fingerprint: 'f2', bytes: 300 }], bytesPerSecond: 100, hold: false })).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // 500 + 250 + 250 fits: granted; the appends under it are admitted even though, counted
    // with the grant itself, the window would look full.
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
    const first = append(s, 'a', 'f1', 800, 100)
    const second = append(s, 'a', 'f2', 800, 100)
    const [a, b] = await Promise.all([first, second])
    expect(a).toMatchObject({ status: 'ok' })
    expect(b).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await rows(s, 'a')).toBe(1)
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
