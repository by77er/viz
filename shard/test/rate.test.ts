/**
 * The ingest byte rate of spans and logs (D85; contracts/BATCH.md "Ingest byte rate"): a tenant's
 * level is a leaky bucket in time (re-check M-5): each stored batch adds its bytes at the rate it was
 * sent with, and the level drains one second per second, so at one rate it drains its bytes at
 * `bytesPerSecond` (second re-check B-1: a rate change re-prices nothing, and the rebuilt level is
 * the cached one). While the level,
 * with the tenant's waiting and granted bytes, is at or above the allowance (`bytesPerSecond` x the
 * window) a batch is refused `backpressure`/`rate` with nothing stored; below it any batch is
 * admitted (an overdraft, review M-2), whose bytes then hold the tenant off for as long as they take
 * at its rate. The level is the tenant's own, survives an eviction (rebuilt from the batch rows),
 * counts grants and the open group, never refuses a duplicate or an append under a grant, gives up
 * nothing on a refusal, and counts only batches sent with a rate (re-check m-8).
 *
 * The level drains with time, so the shards here run on the test's clock (`Shard.clock`), held
 * still and stepped explicitly: no time passes between two calls, however slow the runner, and
 * every `Retry-After` is exact. (These tests read the wall clock until 2026-12-09, and a loaded CI
 * runner drained a level below the allowance between two appends: an expected refusal was admitted.)
 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AppendRequest, Shard } from '../src/shard'

let n = 0
/** The test's clock, in ms since the epoch: set to the wall clock before each test, then moved only by the test. */
let now = 0
beforeEach(() => {
  now = Date.now()
})
const step = (ms: number) => {
  now += ms
}
type Stub = DurableObjectStub<Shard>
/** Puts the test's clock into `s`'s instance. A new instance reads the wall clock again, so `evict` puts it back. */
const useClock = (s: Stub) => runInDurableObject(s, (i: Shard) => { (i as unknown as { clock: () => number }).clock = () => now })
const named = () => env.SHARD.get(env.SHARD.idFromName(`rate-${Date.now().toString(36)}/${n++}`))
const fresh = async () => {
  const s = named()
  await useClock(s)
  return s
}
const evict = async (s: Stub) => {
  await evictDurableObject(s)
  await useClock(s)
}
const payload = (size: number, tag = 0) => {
  const p = new Uint8Array(size)
  if (size >= 4) new DataView(p.buffer).setUint32(0, tag, true)
  return p
}
const rows = (s: Stub, tenant: string) =>
  runInDurableObject(s, (_i, state) => state.storage.sql.exec(`SELECT COUNT(*) AS n FROM batch WHERE tenant = ?`, tenant).one().n as number)
const storedBytes = (s: Stub, tenant: string) =>
  runInDurableObject(s, (_i, state) => state.storage.sql.exec(`SELECT COALESCE(SUM(bytes), 0) AS b FROM batch WHERE tenant = ?`, tenant).one().b as number)
const request = (tenant: string, fp: string, size: number, bytesPerSecond?: number, reservation?: string): AppendRequest =>
  ({ tenant, epoch: 1, fingerprint: fp, payload: payload(size), rows: 1, ...(bytesPerSecond !== undefined ? { bytesPerSecond } : {}), ...(reservation ? { reservation } : {}) })
const append = (s: Stub, tenant: string, fp: string, size: number, bytesPerSecond?: number, reservation?: string) =>
  s.append(request(tenant, fp, size, bytesPerSecond, reservation))
const retry = (r: unknown) => (r as { retryAfterMs: number }).retryAfterMs
type Levels = Record<string, { level: number; t: number }>
const levels = (s: Stub) => runInDurableObject(s, (i: Shard) => Object.fromEntries((i as unknown as { rates: Map<string, Levels[string]> }).rates))
/** The tenant's level (ms of debt) at `at`, as a check sees it: the cached one, or rebuilt from the rows if none is cached. */
type Inner = { rateLevel(t: string, now: number): Levels[string]; levelAt(b: Levels[string], now: number): number; flushGroup(): Promise<void> }
const levelAt = (s: Stub, tenant: string, at: number) =>
  runInDurableObject(s, (i: Shard) => { const x = i as unknown as Inner; return x.levelAt(x.rateLevel(tenant, at), at) })

describe('ingest byte rate (D85)', () => {
  it('admits below the allowance, refuses at or above it with nothing stored, and says when the level will be below it', async () => {
    const s = await fresh()
    // 100 bytes a second, a 10 s window: an allowance of 1,000 bytes.
    await s.configure({ rateWindowMs: 10_000 })
    expect(await append(s, 'a', 'f1', 600, 100)).toMatchObject({ status: 'ok', duplicate: false })
    expect(await append(s, 'a', 'f2', 600, 100)).toMatchObject({ status: 'ok', duplicate: false })
    const r = await append(s, 'a', 'f3', 1, 100)
    expect(r).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // 1,200 against 1,000: 200 bytes at 100 a second, 2 s (and a millisecond: below, not at, the allowance).
    expect(retry(r)).toBe(2_001)
    expect(await rows(s, 'a')).toBe(2)
    expect(await s.stats()).toMatchObject({ refusedRate: 1 })
    // A retry of a stored batch is a duplicate, not a refusal, and stores nothing.
    expect(await append(s, 'a', 'f2', 600, 100)).toMatchObject({ status: 'ok', duplicate: true })
    // Without a rate the same shard does not limit (the caller did not ask: a metric shard, or no limit set).
    expect(await append(s, 'a', 'f4', 500)).toMatchObject({ status: 'ok', duplicate: false })
    // Admitted at the Retry-After, not a millisecond before it.
    step(retry(r) - 1)
    expect(await append(s, 'a', 'f3', 1, 100)).toMatchObject({ status: 'backpressure', scope: 'rate', retryAfterMs: 1 })
    step(1)
    expect(await append(s, 'a', 'f3', 1, 100)).toMatchObject({ status: 'ok', duplicate: false })
  })

  it('is per tenant: another tenant on the same shard is not refused for the first one\'s bytes', async () => {
    const s = await fresh()
    await s.configure({ rateWindowMs: 10_000 })
    // 1,100 bytes at 100 a second: 11 s of debt against a 10 s window. No time passes between the
    // calls, so each tenant's level stays 1 s over it (with the wall clock, 1 s of a slow runner
    // drained it below, and b's refusal was admitted).
    expect(await append(s, 'a', 'f1', 1100, 100)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'a', 'f2', 10, 100)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await append(s, 'b', 'f2', 1100, 100)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'b', 'f3', 10, 100)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // A tenant whose id differs from a's by case only is its own tenant too.
    expect(await append(s, 'A', 'f2', 1100, 100)).toMatchObject({ status: 'ok' })
    // A level already in memory never takes another tenant's bytes: b's, built before a appends.
    const u = await fresh()
    await u.configure({ rateWindowMs: 10_000 })
    expect(await append(u, 'b', 'x', 100, 100)).toMatchObject({ status: 'ok' })
    expect(await append(u, 'a', 'y', 1100, 100)).toMatchObject({ status: 'ok' })
    expect(await append(u, 'b', 'z', 950, 100)).toMatchObject({ status: 'ok' })
    expect(await append(u, 'b', 'w', 1, 100)).toMatchObject({ status: 'backpressure', scope: 'rate' })
  })

  it('the level drains at the rate', async () => {
    const s = await fresh()
    // 1,000 bytes a second over 0.3 s: 300 bytes.
    await s.configure({ rateWindowMs: 300, reservationTtlMs: 200 })
    expect(await append(s, 'a', 'f1', 400, 1000)).toMatchObject({ status: 'ok' })
    const r = await append(s, 'a', 'f2', 100, 1000)
    expect(r).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // 100 bytes over the allowance at 1,000 a second: 0.1 s.
    expect(retry(r)).toBe(101)
    // After 100 ms the level is at the allowance: still refused, for one more millisecond.
    step(retry(r) - 1)
    expect(await append(s, 'a', 'f2', 100, 1000)).toMatchObject({ status: 'backpressure', scope: 'rate', retryAfterMs: 1 })
    step(1)
    expect(await append(s, 'a', 'f2', 100, 1000)).toMatchObject({ status: 'ok', duplicate: false })
  })

  it('an overdraft is admitted below the allowance, and holds the tenant off for its bytes at the rate, not for one window (re-check M-5)', async () => {
    const s = await fresh()
    await s.configure({ rateWindowMs: 10_000 })
    // 10 bytes a second: an allowance of 100; one batch of 5,000 gets in when nothing else is there.
    expect(await append(s, 'a', 'big', 5000, 10)).toMatchObject({ status: 'ok' })
    const r = await append(s, 'a', 'small', 1, 10)
    expect(r).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // 4,900 bytes over the allowance at 10 a second: 490 s, not the 10 s window.
    expect(retry(r)).toBe(490_001)
    // And with bytes already counted, as long as they are below the allowance.
    const s2 = await fresh()
    await s2.configure({ rateWindowMs: 10_000 })
    expect(await append(s2, 'a', 'small', 99, 10)).toMatchObject({ status: 'ok' })
    expect(await append(s2, 'a', 'big', 5000, 10)).toMatchObject({ status: 'ok' })
    const r2 = await append(s2, 'a', 'next', 1, 10)
    expect(r2).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // 5,099 bytes, 4,999 over: 499.9 s.
    expect(retry(r2)).toBe(499_901)
  })

  it('large requests do not get past the rate: over an interval the shard stores at most the rate x the interval, the allowance and one request (re-check M-5, R5)', async () => {
    const s = await fresh()
    // The reviewer's probe: 1,024 bytes a second (control's lowest), a 0.5 s window (512 bytes), each
    // request four batches of 200,000 bytes reserved together and appended under the grant. Before:
    // about 1,500 times the rate. The client retries every 200 ms for the first 3 s, whatever the
    // Retry-After says, then a millisecond before each Retry-After and at it, for 40 minutes of the
    // clock: one request holds the tenant off for about 13 minutes, so three Retry-Afters are crossed.
    await s.configure({ rateWindowMs: 500, reservationTtlMs: 400 })
    const rate = 1024
    const interval = 2_400_000
    const t0 = now
    /** What the shard may have stored by now: the rate x the time so far, the allowance and one request. */
    const bound = () => (rate * (now - t0)) / 1000 + 512 + 800_000
    let req = 0
    let admitted = 0
    const waits: number[] = []
    while (now - t0 <= interval) {
      const fps = [0, 1, 2, 3].map((i) => `r${req}-${i}`)
      req++
      const g = await s.reserve({ tenant: 'a', epoch: 1, batches: fps.map((fingerprint) => ({ fingerprint, bytes: 200_000 })), bytesPerSecond: rate })
      if (g.status === 'ok' && g.token !== null) {
        for (const f of fps) expect(await append(s, 'a', f, 200_000, rate, g.token)).toMatchObject({ status: 'ok' })
        admitted++
        expect(await storedBytes(s, 'a')).toBeLessThanOrEqual(bound())
        continue
      }
      expect(g).toMatchObject({ status: 'backpressure', scope: 'rate' })
      waits.push(retry(g))
      step(now - t0 < 3_000 ? Math.min(retry(g), 200) : Math.max(1, retry(g) - 1))
    }
    expect(await storedBytes(s, 'a')).toBeLessThanOrEqual(bound())
    // The one request holds it off for 800,000 / 1,024 s (781.25 s) less the window, some 13 minutes.
    expect(waits[0]).toBe(780_751)
    // Admitted at each Retry-After and at no other probe: once at the start, then once every 781.25 s
    // (the rate), at 780.751 s, 1,562.001 s and 2,343.251 s.
    expect(admitted).toBe(4)
    expect(req).toBeGreaterThan(20)
  })

  it('a request larger than the allowance gets in while the tenant keeps writing under its rate (review M-2, R4)', async () => {
    const s = await fresh()
    // 1,000 bytes a second over 0.3 s: 300 bytes. Background at 60 % of the rate: 30 bytes every 50 ms
    // of the clock. From 0.4 s, a request of 400 bytes, retried after its Retry-After (at most 0.4 s).
    await s.configure({ rateWindowMs: 300, reservationTtlMs: 200 })
    let bg = 0
    let bgOk = 0
    let nextBg = now
    let nextBig = now + 400
    let tries = 0
    let admitted = false
    while (!admitted && tries < 15) {
      if (nextBg <= nextBig) {
        step(nextBg - now)
        if ((await append(s, 'a', `bg${bg++}`, 30, 1000)).status === 'ok') bgOk++
        nextBg += 50
      } else {
        step(nextBig - now)
        tries++
        const r = await append(s, 'a', 'big', 400, 1000)
        if (r.status === 'ok') admitted = true
        else nextBig += Math.min(retry(r), 400)
      }
    }
    expect(admitted, `refused ${tries} times`).toBe(true)
    expect(bgOk).toBeGreaterThan(0)
  })

  it('survives an eviction: the level is rebuilt from the batch rows', async () => {
    const s = await fresh()
    // 20 bytes a second over 60 s: 1,200.
    await s.configure({ rateWindowMs: 60_000 })
    expect(await append(s, 'a', 'f1', 700, 20)).toMatchObject({ status: 'ok' })
    await evict(s)
    // 700 rebuilt: below the allowance, admitted; 1,300 now.
    expect(await append(s, 'a', 'f2', 600, 20)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'a', 'f3', 1, 20)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    await evict(s)
    const r = await append(s, 'a', 'f4', 1, 20)
    expect(r).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // 100 bytes over at 20 a second: 5 s, as before the eviction.
    expect(retry(r)).toBe(5_001)
    // The other tenant's rows are not counted for it after the rebuild either.
    expect(await append(s, 'b', 'f4', 1300, 20)).toMatchObject({ status: 'ok' })
  })

  it('rebuilds the level as it was: rows replayed in time order, drained between them, back past the window while a debt drains (re-check M-5, m-3)', async () => {
    const s = await fresh()
    // 1,000 bytes a second over 0.3 s: 300.
    await s.configure({ rateWindowMs: 300, reservationTtlMs: 200 })
    expect(await append(s, 'a', 'old', 1000, 1000)).toMatchObject({ status: 'ok' })
    step(1_500)
    // The 1,000 drained away after 1 s; 500 now.
    expect(await append(s, 'a', 'new', 500, 1000)).toMatchObject({ status: 'ok' })
    await evict(s)
    const r = await append(s, 'a', 'x', 1, 1000)
    expect(r).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // 200 over at 1,000 a second: not 0 (summed, drained once at the end: admitted), nor 1,200
    // (newest first).
    expect(retry(r)).toBe(201)
    // A debt older than the window is still owed after an eviction: 3,000 bytes take 3 s to drain.
    const s2 = await fresh()
    await s2.configure({ rateWindowMs: 300, reservationTtlMs: 200 })
    expect(await append(s2, 'a', 'big', 3000, 1000)).toMatchObject({ status: 'ok' })
    step(1_000)
    await evict(s2)
    const r2 = await append(s2, 'a', 'x', 1, 1000)
    expect(r2).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // 2,000 left, 1,700 over the allowance.
    expect(retry(r2)).toBe(1_701)
  })

  it('counts a batch whose payload is gone: its row keeps its size through the alarm and an eviction (default fingerprintTtlMs)', async () => {
    const s = await fresh()
    await s.configure({ rateWindowMs: 60_000 })
    expect(await append(s, 'a', 'f1', 1300, 20)).toMatchObject({ status: 'ok' })
    // As if flushed, recorded and its payload given up: the row keeps `at` and `bytes`.
    await runInDurableObject(s, (_i, state) => {
      state.storage.sql.exec(`UPDATE stream SET sealed_through = 1, recorded_through = 1, discarded_through = 1 WHERE tenant = 'a'`)
      state.storage.sql.exec(`UPDATE batch SET payload = NULL WHERE tenant = 'a'`)
    })
    // The alarm reads the wall clock, which has not passed the row's `at` by `fingerprintTtlMs`.
    await evictDurableObject(s)
    await runDurableObjectAlarm(s)
    expect(await rows(s, 'a')).toBe(1)
    await evict(s)
    expect(await append(s, 'a', 'f2', 1, 20)).toMatchObject({ status: 'backpressure', scope: 'rate' })
  })

  it('reserve checks a request\'s batches together, a grant counts until appended, and an append under it is not refused', async () => {
    const s = await fresh()
    await s.configure({ rateWindowMs: 10_000 })
    // 1,000 bytes allowed: the first grant is below it (an overdraft: 1,200 > 1,000 alone), and now it counts.
    expect(await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'f1', bytes: 600 }, { fingerprint: 'f2', bytes: 600 }], bytesPerSecond: 100 }))
      .toEqual({ status: 'ok', token: expect.any(String), expiresInMs: expect.any(Number) })
    const g = await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'g1', bytes: 10 }], bytesPerSecond: 100 })
    expect(g).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await append(s, 'a', 'g1', 10, 100)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    const s1 = await fresh()
    await s1.configure({ rateWindowMs: 10_000 })
    expect(await append(s1, 'a', 'x', 1100, 100)).toMatchObject({ status: 'ok' })
    // Above the allowance: refused, nothing held.
    expect(await s1.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'f1', bytes: 300 }, { fingerprint: 'f2', bytes: 300 }], bytesPerSecond: 100 })).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await s1.stats()).toMatchObject({ reservations: 0, refusedReserve: 1 })
    // A probe answers the same and holds nothing.
    expect(await s1.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'f1', bytes: 300 }, { fingerprint: 'f2', bytes: 300 }], bytesPerSecond: 100, hold: false })).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await s1.stats()).toMatchObject({ reservations: 0 })
    const s2 = await fresh()
    await s2.configure({ rateWindowMs: 10_000 })
    expect(await append(s2, 'a', 'x', 600, 100)).toMatchObject({ status: 'ok' })
    // 600 + 250 + 250: granted; the appends under it are admitted even though, counted with the
    // grant itself, the level is over the allowance.
    const ok = await s2.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'f1', bytes: 250 }, { fingerprint: 'f2', bytes: 250 }], bytesPerSecond: 100 })
    if (ok.status !== 'ok' || ok.token === null) throw new Error(JSON.stringify(ok))
    expect(await append(s2, 'a', 'f1', 250, 100, ok.token)).toMatchObject({ status: 'ok', duplicate: false })
    expect(await append(s2, 'a', 'f2', 250, 100, ok.token)).toMatchObject({ status: 'ok', duplicate: false })
    expect(await append(s2, 'a', 'f3', 1, 100)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await rows(s2, 'a')).toBe(3)
  })

  // The two open-group tests append inside the instance: `append` is checked and joins the open group
  // before its first await, and the group commits only when the test calls `flushGroup` (an hour's
  // window otherwise), so a batch is certainly waiting in the group when the next one is checked.
  // Over RPC with a 50 ms window, a slow runner could commit the group first and the test passed
  // without trying what it names.
  it('counts appends waiting in the open group', async () => {
    const s = await fresh()
    await s.configure({ rateWindowMs: 10_000, groupWindowMs: 3_600_000 })
    const [a, b] = await runInDurableObject(s, async (i: Shard) => {
      const first = i.append(request('a', 'f1', 1100, 100))
      const second = i.append(request('a', 'f2', 1, 100))
      await (i as unknown as Inner).flushGroup()
      return [await first, await second]
    })
    expect(a).toMatchObject({ status: 'ok' })
    expect(b).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await rows(s, 'a')).toBe(1)
  })

  it('another tenant waiting in the open group does not count (review M-4, K2)', async () => {
    const s = await fresh()
    await s.configure({ rateWindowMs: 10_000, groupWindowMs: 3_600_000 })
    const [a0, b, a] = await runInDurableObject(s, async (i: Shard) => {
      const flush = () => (i as unknown as Inner).flushGroup()
      const a0 = i.append(request('a', 'a0', 100, 100))
      await flush()
      // b's 950 wait in the open group; a holds 100 of its 1,000.
      const b = i.append(request('b', 'b1', 950, 100))
      const a = i.append(request('a', 'a1', 800, 100))
      await flush()
      return [await a0, await b, await a]
    })
    expect(a0).toMatchObject({ status: 'ok' })
    expect(b).toMatchObject({ status: 'ok' })
    expect(a).toMatchObject({ status: 'ok' })
    expect(await rows(s, 'a')).toBe(2)
  })

  it('another tenant\'s grant does not count (review M-4, K3)', async () => {
    const s = await fresh()
    await s.configure({ rateWindowMs: 10_000 })
    expect(await append(s, 'a', 'a0', 100, 100)).toMatchObject({ status: 'ok' })
    expect(await s.reserve({ tenant: 'b', epoch: 1, batches: [{ fingerprint: 'x', bytes: 900 }, { fingerprint: 'y', bytes: 100 }], bytesPerSecond: 100 })).toMatchObject({ status: 'ok' })
    expect(await append(s, 'a', 'a1', 800, 100)).toMatchObject({ status: 'ok' })
    // b's grant is still held (the clock has not moved its 5 s): a's check ran beside it.
    expect(await s.stats()).toMatchObject({ reservations: 1, reservedBytes: 1000 })
    expect(await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'a2', bytes: 50 }], bytesPerSecond: 100, hold: false })).toMatchObject({ status: 'ok' })
  })

  it('refuses at the allowance exactly: a grant of the whole allowance leaves room for nothing (re-check N3)', async () => {
    const s = await fresh()
    await s.configure({ rateWindowMs: 10_000 })
    // A grant does not drain: 1,000 bytes held against an allowance of 1,000 (100 B/s x 10 s) is
    // exactly at the edge, whatever the time between the calls.
    expect(await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'g1', bytes: 600 }, { fingerprint: 'g2', bytes: 400 }], bytesPerSecond: 100 })).toMatchObject({ status: 'ok' })
    step(4_999)
    const r = await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'x', bytes: 1 }], bytesPerSecond: 100, hold: false })
    expect(r).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(retry(r)).toBe(1)
  })

  it('a rate refusal gives up no recorded payload (D82 N-2; review M-4, K6)', async () => {
    const s = await fresh()
    await s.configure({ rateWindowMs: 10_000, tenantMaxBytes: 1000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    // 960 bytes stored, sealed and recorded: reclaimable, and counted when the level is built.
    for (let i = 0; i < 3; i++) expect(await append(s, 'a', `r${i}`, 320, 90)).toMatchObject({ status: 'ok' })
    const seg = (await s.seal('a'))!
    expect(await s.recorded('a', seg.incarnation, seg.seqHi)).toMatchObject({ status: 'ok' })
    // 90 a second: an allowance of 900, which 960 is above (10.67 s of debt against 10 s: with the
    // wall clock, a runner 0.67 s slow was admitted here). Room alone would reclaim the 960 for 300 more.
    expect(await append(s, 'a', 'x', 300, 90)).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'y', bytes: 300 }], bytesPerSecond: 90 })).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(await s.stats()).toMatchObject({ reclaimedBytes: 0 })
    expect(await s.describe('a')).toMatchObject({ retainedBytes: 960, discardedThrough: 0 })
    expect(await s.tailRead('a', seg.incarnation, 0)).toMatchObject({ status: 'ok' })
  })

  it('keeps two numbers per tenant, and counts only batches sent with a rate: a lifted limit is not owed when it returns (re-check m-8)', async () => {
    const s = await fresh()
    await s.configure({ rateWindowMs: 10_000 })
    expect(await append(s, 'a', 'l0', 10, 1024)).toMatchObject({ status: 'ok' })
    const before = (await levels(s)).a!
    expect(Object.keys(before).sort()).toEqual(['level', 't'])
    // 10 bytes at 1,024 a second: under 10 ms.
    expect(before.level).toBeLessThanOrEqual(10)
    // The limit is lifted (or an older edge sends the batches): 300 batches, 3 MB, not counted.
    for (let i = 0; i < 300; i++) expect(await append(s, 'a', `u${i}`, 10_000)).toMatchObject({ status: 'ok' })
    expect((await levels(s)).a!.level).toBeLessThanOrEqual(10)
    // The limit returns: admitted, not held off for the 3 MB sent without it.
    expect(await append(s, 'a', 'l1', 10, 1024)).toMatchObject({ status: 'ok' })
    expect(Object.keys(await levels(s))).toEqual(['a'])
    // And after an eviction: the rebuild does not count them either (second re-check B-1, P2).
    await evict(s)
    expect(await append(s, 'a', 'l2', 10, 1024)).toMatchObject({ status: 'ok' })
  })

  it('a rate set after traffic without one owes nothing for it, before and after an eviction (second re-check B-1, P1)', async () => {
    const s = await fresh()
    // The default window (10 s) at 1,024 B/s. 2 MB stored without a rate, as before a limit is set.
    for (let i = 0; i < 20; i++) expect(await append(s, 'a', `u${i}`, 100_000)).toMatchObject({ status: 'ok' })
    // No level is cached yet: this first check builds it from the rows, and only rows with a rate count.
    expect(await append(s, 'a', 'l0', 100, 1024)).toMatchObject({ status: 'ok' })
    await evict(s)
    expect(await append(s, 'a', 'l1', 100, 1024)).toMatchObject({ status: 'ok' })
    // The rated rows are counted after the eviction: 200 bytes at 1,024 a second, 195.3 ms.
    // (The 2 MB without a rate would be about 1,950 s.)
    expect(await levelAt(s, 'a', now)).toBe((200 * 1000) / 1024)
  })

  it('limited, lifted, restored, evicted: the same answer before and after the eviction (second re-check B-1, P2)', async () => {
    const s = await fresh()
    expect(await append(s, 'a', 'l0', 100, 1024)).toMatchObject({ status: 'ok' })
    for (let i = 0; i < 20; i++) expect(await append(s, 'a', `u${i}`, 100_000)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'a', 'l1', 100, 1024)).toMatchObject({ status: 'ok' })
    await evict(s)
    expect(await append(s, 'a', 'l2', 100, 1024)).toMatchObject({ status: 'ok' })
  })

  it('a rate change re-prices nothing: bytes are charged at the rate they were sent with, before and after an eviction (second re-check B-1 P3, m-12)', async () => {
    // Lowered: 2 MB at 10 MB/s is 0.2 s of debt; at 1,024 B/s the same bytes would be 32 minutes.
    const s = await fresh()
    for (let i = 0; i < 20; i++) expect(await append(s, 'a', `h${i}`, 100_000, 10_000_000)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'a', 'l0', 100, 1024)).toMatchObject({ status: 'ok' })
    await evict(s)
    expect(await append(s, 'a', 'l1', 100, 1024)).toMatchObject({ status: 'ok' })
    // Raised: 5,000 bytes at 10 B/s is 500 s of debt (an overdraft), and a higher rate does not
    // drain it faster (m-12: no credit backdated at the new rate).
    const u = await fresh()
    expect(await append(u, 'a', 'big', 5000, 10)).toMatchObject({ status: 'ok' })
    const r = await append(u, 'a', 'x', 1, 1000)
    expect(r).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // 500 s of debt against the 10 s window: 490 s.
    expect(retry(r)).toBe(490_001)
    await evict(u)
    const r2 = await append(u, 'a', 'x', 1, 1000)
    expect(r2).toMatchObject({ status: 'backpressure', scope: 'rate' })
    expect(retry(r2)).toBe(490_001)
  })

  it('the cached and the rebuilt level agree after the same rows: rates changed, batches without one, a grant (second re-check B-1)', async () => {
    const s = await fresh()
    await s.configure({ rateWindowMs: 10_000 })
    expect(await append(s, 'a', 'f1', 5_000, 1_000)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'a', 'u1', 50_000)).toMatchObject({ status: 'ok' })
    step(30)
    expect(await append(s, 'a', 'f2', 1_500, 300)).toMatchObject({ status: 'ok' })
    const g = await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'g1', bytes: 400 }, { fingerprint: 'g2', bytes: 700 }], bytesPerSecond: 2_000 })
    expect(g).toMatchObject({ status: 'ok' })
    const token = (g as { token: string }).token
    expect(await append(s, 'a', 'g1', 400, 2_000, token)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'a', 'g2', 700, 2_000, token)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'b', 'other', 9_000, 1_000)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'a', 'u2', 70_000)).toMatchObject({ status: 'ok' })
    const at = now + 1_000
    const cached = await levelAt(s, 'a', at)
    // 5 s, 30 ms drained, 5 s and 0.55 s of debt, then 1 s drained: 9.52 s (a refusal now, at 10.52 s).
    expect(cached).toBe(9_520)
    await evict(s)
    expect(await levelAt(s, 'a', at)).toBe(cached)
    const r = await append(s, 'a', 'x', 1, 1_000)
    expect(r).toMatchObject({ status: 'backpressure', scope: 'rate', retryAfterMs: 521 })
  })

  it('Retry-After counts granted and waiting bytes as stored now (review m-1)', async () => {
    const s = await fresh()
    // 500 bytes a second over 2 s: 1,000.
    await s.configure({ rateWindowMs: 2_000, reservationTtlMs: 1_000 })
    expect(await append(s, 'a', 'f1', 300, 500)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'a', 'f2', 600, 500)).toMatchObject({ status: 'ok' })
    // 900 counted, below the allowance: a grant of 400 more.
    expect(await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'g', bytes: 400 }], bytesPerSecond: 500 })).toMatchObject({ status: 'ok' })
    const r = await append(s, 'a', 'f3', 1, 500)
    expect(r).toMatchObject({ status: 'backpressure', scope: 'rate' })
    // 1,300 against 1,000: 300 bytes at 500 a second, 0.6 s (without the grant, admitted).
    expect(retry(r)).toBe(601)
  })

  it('a grant lives less than the window: a configuration that breaks it is refused whole, and a stored one falls back to the defaults (third re-check m-13)', async () => {
    const s = await fresh()
    // The default grant lives 5 s: a 0.3 s window alone breaks it.
    // Caught with try/await, as bounds.recheck.test.ts does: `expect(stub.configure(..)).rejects` over RPC
    // also leaves the rejection unhandled, which vitest counts as an error.
    const refusal = async (cfg: Record<string, number>): Promise<string> => {
      try {
        await s.configure(cfg)
        return 'accepted'
      } catch (e) {
        return String(e)
      }
    }
    expect(await refusal({ rateWindowMs: 300 })).toMatch(/reservationTtlMs \(5000\) must be less than rateWindowMs \(300\)/)
    expect(await refusal({ reservationTtlMs: 10_000 })).toMatch(/must be less than rateWindowMs/)
    expect(await s.configure({ rateWindowMs: 300, reservationTtlMs: 200 })).toMatchObject({ rateWindowMs: 300, reservationTtlMs: 200 })
    expect(await refusal({ reservationTtlMs: 300 })).toMatch(/nothing was changed/)
    // A stored pair that breaks it (written by a release before the rule) is read as the defaults.
    await runInDurableObject(s, (_i, state) => {
      state.storage.sql.exec(`UPDATE config SET v = json_set(v, '$.reservationTtlMs', 9000) WHERE k = 'cfg'`)
    })
    await evict(s)
    expect(await s.configure({})).toMatchObject({ rateWindowMs: 10_000, reservationTtlMs: 5_000 })
  })

  it('refuses a bytesPerSecond that is not a positive safe integer, never guessing one', async () => {
    const s = await fresh()
    for (const bad of [0, -1, 1.5, Number.NaN, 2 ** 60]) {
      expect(await append(s, 'a', `f${bad}`, 10, bad)).toMatchObject({ status: 'invalid' })
      await runInDurableObject(s, async (inst: Shard) => {
        await expect(inst.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'x', bytes: 10 }], bytesPerSecond: bad })).rejects.toThrow(/bytesPerSecond/)
      })
    }
    expect(await rows(s, 'a')).toBe(0)
  })
})

describe('the test clock (Shard.clock)', () => {
  it('is the wall clock unless a test sets it on the instance, and a caller of the stub can neither call, read nor configure it', async () => {
    const s = named()
    // A shard nobody set a clock on stamps its batches with the wall clock.
    const before = Date.now()
    expect(await append(s, 'a', 'f1', 10, 100)).toMatchObject({ status: 'ok' })
    const after = Date.now()
    const at = await runInDurableObject(s, (_i, state) => state.storage.sql.exec(`SELECT at FROM batch WHERE tenant = 'a'`).one().at as number)
    expect(at).toBeGreaterThanOrEqual(before)
    expect(at).toBeLessThanOrEqual(after)
    // Over RPC (what a Worker in production holds), the field is not there: not as a method, not as a property.
    const outcome = async (f: () => Promise<unknown>): Promise<string> => {
      try {
        return `answered ${JSON.stringify(await f())}`
      } catch (e) {
        return `refused ${String(e)}`
      }
    }
    const rpc = s as unknown as { clock: (() => Promise<unknown>) & PromiseLike<unknown> }
    // workerd: "The RPC receiver's prototype does not implement "clock", but the receiver instance does."
    expect(await outcome(() => rpc.clock())).toMatch(/^refused .*prototype does not implement "clock"/)
    expect(await outcome(async () => await rpc.clock)).toMatch(/^refused .*prototype does not implement "clock"/)
    expect(await outcome(() => s.configure({ clock: 0 } as never))).toMatch(/^refused .*"clock" is not a configuration field/)
    // Still the wall clock after all that.
    const later = Date.now()
    expect(await append(s, 'a', 'f2', 10, 100)).toMatchObject({ status: 'ok' })
    const at2 = await runInDurableObject(s, (_i, state) => state.storage.sql.exec(`SELECT at FROM batch WHERE tenant = 'a' AND fingerprint = 'f2'`).one().at as number)
    expect(at2).toBeGreaterThanOrEqual(later)
  })
})
