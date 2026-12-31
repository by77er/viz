/**
 * D82: recorded payloads kept for in-flight queries (`retainRecordedMs`) never cost an append its
 * room. S10 measured a tenant refused for about 33 s while its 64 MiB cap was held by segments the
 * ledger had already logged: the 30 s retention. Now an append or a reserve that would be refused
 * for room gives up recorded payloads when that admits it (the tenant's own first, then other
 * tenants' for the shard's budget), oldest first and only as many as it needs, and only those
 * recorded at least `reclaimMinAgeMs` ago; a request refused anyway, and a probe, give up nothing
 * (review of D82, M-1 and M-2). Unrecorded rows still count in full. Most tests here set
 * `reclaimMinAgeMs` to 0; "the floor" tests the default.
 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { Shard } from '../src/shard'

let n = 0
const fresh = () => env.SHARD.get(env.SHARD.idFromName(`rcl-${Date.now().toString(36)}/${n++}`))
const payload = (size: number, tag: number) => {
  const p = new Uint8Array(size)
  new DataView(p.buffer).setUint32(0, tag, true)
  return p
}
let fp = 0
const append = (s: DurableObjectStub<Shard>, tenant: string, size: number) => s.append({ tenant, epoch: 1, fingerprint: `f${fp++}`, payload: payload(size, fp), rows: 1 })
const held = (s: DurableObjectStub<Shard>, tenant: string) =>
  runInDurableObject(s, (_i, state) => state.storage.sql.exec(`SELECT COALESCE(SUM(bytes), 0) AS b FROM batch WHERE tenant = ? AND payload IS NOT NULL`, tenant).one().b as number)

/** `count` batches of `size` sealed as one segment and recorded, as a flush whose unit was logged would. */
async function recordedSegment(s: DurableObjectStub<Shard>, tenant: string, count: number, size: number) {
  for (let i = 0; i < count; i++) expect(await append(s, tenant, size)).toMatchObject({ status: 'ok' })
  const seg = (await s.seal(tenant))!
  expect(await s.recorded(tenant, seg.incarnation, seg.seqHi)).toMatchObject({ status: 'ok' })
  return seg
}

describe('reclaim of recorded payloads (D82)', () => {
  it('a tenant whose cap is held by recorded payloads is admitted, and a reader of them re-plans', async () => {
    const s = fresh()
    await s.configure({ tenantMaxBytes: 1000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    const seg = await recordedSegment(s, 'a', 3, 300)
    expect(await s.describe('a')).toMatchObject({ bufferedBytes: 900, retainedBytes: 900, recordedThrough: 3, discardedThrough: 0 })
    // 900 retained + 300 > 1000: before D82 this was `backpressure` (scope tenant) for an hour.
    expect(await append(s, 'a', 300)).toMatchObject({ status: 'ok' })
    expect(await s.describe('a')).toMatchObject({ bufferedBytes: 300, retainedBytes: 0, discardedThrough: 3 })
    expect(await held(s, 'a')).toBe(300)
    expect(await s.stats()).toMatchObject({ reclaimedBytes: 900 })
    // A reader that planned before the record still holds watermark 0: refused, never handed a gap.
    expect(await s.tailRead('a', seg.incarnation, 0)).toEqual({ status: 'stale_watermark', incarnation: seg.incarnation, discardedThrough: 3 })
    // One that re-planned (the ledger is at 3) reads the rest.
    expect(await s.tailRead('a', seg.incarnation, 3)).toMatchObject({ status: 'ok', batches: [{ seq: 4 }] })
  })

  it('unrecorded rows still count in full: sealed but not recorded, or recorded only up to part of them', async () => {
    const s = fresh()
    await s.configure({ tenantMaxBytes: 1000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    for (let i = 0; i < 3; i++) expect(await append(s, 'a', 300)).toMatchObject({ status: 'ok' })
    await s.seal('a')
    // Sealed, pending flush: nothing may be given up.
    expect(await append(s, 'a', 300)).toMatchObject({ status: 'backpressure', scope: 'tenant' })
    expect(await held(s, 'a')).toBe(900)
    // Recorded, but what is still needed exceeds the cap even after giving it up: refused, and
    // nothing is given up (review of D82, M-2: the reclaim is priced first).
    const t = fresh()
    await t.configure({ tenantMaxBytes: 1000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    const seg = await recordedSegment(t, 'a', 1, 200)
    for (let i = 0; i < 3; i++) expect(await append(t, 'a', 250)).toMatchObject({ status: 'ok' })
    // 750 unrecorded + 200 retained + 300 > 1000; without the retained: 1050 > 1000.
    expect(await append(t, 'a', 300)).toMatchObject({ status: 'backpressure', scope: 'tenant' })
    expect(await t.describe('a')).toMatchObject({ bufferedBytes: 950, retainedBytes: 200, discardedThrough: 0 })
    expect(await t.stats()).toMatchObject({ reclaimedBytes: 0 })
    expect(await t.tailRead('a', seg.incarnation, 0)).toMatchObject({ status: 'ok' })
    // A smaller batch fits once the retained 200 are given up: given up then.
    expect(await append(t, 'a', 200)).toMatchObject({ status: 'ok' })
    expect(await t.describe('a')).toMatchObject({ bufferedBytes: 950, retainedBytes: 0, discardedThrough: 1 })
  })

  it('never gives up another tenant\'s payloads for a tenant\'s own cap', async () => {
    const s = fresh()
    await s.configure({ tenantMaxBytes: 1000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    await recordedSegment(s, 'b', 2, 300)
    for (let i = 0; i < 3; i++) expect(await append(s, 'a', 300)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'a', 300)).toMatchObject({ status: 'backpressure', scope: 'tenant' })
    expect(await s.describe('b')).toMatchObject({ retainedBytes: 600, discardedThrough: 0 })
  })

  it('for the shard\'s budget, gives up any tenant\'s recorded payloads before refusing', async () => {
    const s = fresh()
    await s.configure({ shardMaxBytes: 1000, tenantMaxBytes: 10_000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    await recordedSegment(s, 'b', 3, 300)
    // Without D82: 900 + 600 > 1000 and 600 is over a's fair share of two: refused (scope shard).
    expect(await append(s, 'a', 600)).toMatchObject({ status: 'ok' })
    expect(await s.describe('b')).toMatchObject({ retainedBytes: 0, discardedThrough: 3, bufferedBytes: 0 })
    // The shard's own total went down with them (mutant X13).
    expect(await s.describe('a')).toMatchObject({ bufferedBytes: 600, totalBytes: 600 })
    // What is left is judged as before: unrecorded rows over the budget are refused.
    expect(await append(s, 'a', 300)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'a', 300)).toMatchObject({ status: 'backpressure', scope: 'shard' })
  })

  it('a tenant refused for its cap, then for the shard\'s budget once its own are given up, gives up other tenants\' too', async () => {
    const s = fresh()
    await s.configure({ shardMaxBytes: 1000, tenantMaxBytes: 1000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    await recordedSegment(s, 'b', 2, 300)
    await recordedSegment(s, 'a', 1, 300)
    expect(await append(s, 'a', 200)).toMatchObject({ status: 'ok' }) // unrecorded
    // a: 500 held + 600 > its 1000 (tenant). Its own 300 given up: 800 fits its cap, but the shard
    // holds 600 + 200 + 600 > 1000 and a's 800 is over its fair share of two (shard). b's 600 are
    // only kept for queries: given up too, and a is admitted.
    expect(await append(s, 'a', 600)).toMatchObject({ status: 'ok' })
    expect(await s.describe('b')).toMatchObject({ retainedBytes: 0, bufferedBytes: 0, discardedThrough: 2 })
    expect(await s.describe('a')).toMatchObject({ retainedBytes: 0, bufferedBytes: 800 })
    expect(await s.stats()).toMatchObject({ reclaimedBytes: 900 })
  })

  it('for the shard\'s budget, what is left after giving up every tenant\'s recorded payloads is judged again', async () => {
    const s = fresh()
    await s.configure({ shardMaxBytes: 1000, tenantMaxBytes: 10_000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    await recordedSegment(s, 'b', 1, 300)
    for (let i = 0; i < 2; i++) expect(await append(s, 'a', 300)).toMatchObject({ status: 'ok' })
    // 900 + 600 > 1000 and a is over its share of two. Were b's 300 given up, a alone would hold
    // 600 + 600 > 1000: refused, so they are not given up (review of D82, M-2).
    expect(await append(s, 'a', 600)).toMatchObject({ status: 'backpressure', scope: 'shard' })
    expect(await s.describe('b')).toMatchObject({ retainedBytes: 300, discardedThrough: 0 })
    expect(await s.stats()).toMatchObject({ reclaimedBytes: 0 })
    expect(await held(s, 'a')).toBe(600)
  })

  it('a reserve is judged the same way (D77 grants), and the room it frees is real', async () => {
    const s = fresh()
    await s.configure({ tenantMaxBytes: 1000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    await recordedSegment(s, 'a', 3, 300)
    const r = await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'x1', bytes: 400 }, { fingerprint: 'x2', bytes: 400 }] })
    expect(r).toMatchObject({ status: 'ok' })
    expect(await s.describe('a')).toMatchObject({ bufferedBytes: 0, retainedBytes: 0 })
  })

  it('the retained count is rebuilt from storage after an eviction, so the reclaim still happens', async () => {
    const s = fresh()
    await s.configure({ tenantMaxBytes: 1000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    await recordedSegment(s, 'a', 2, 300)
    expect(await append(s, 'a', 100)).toMatchObject({ status: 'ok' }) // unrecorded, not sealed
    await evictDurableObject(s)
    expect(await s.describe('a')).toMatchObject({ bufferedBytes: 700, retainedBytes: 600 })
    expect(await append(s, 'a', 500)).toMatchObject({ status: 'ok' })
    expect(await s.describe('a')).toMatchObject({ bufferedBytes: 600, retainedBytes: 0, discardedThrough: 2 })
  })

  it('the alarm\'s discard after retention keeps the count right (nothing reclaimed twice)', async () => {
    const s = fresh()
    await s.configure({ tenantMaxBytes: 1000, retainRecordedMs: 0, reclaimMinAgeMs: 0, sealAgeMs: 3_600_000 })
    await recordedSegment(s, 'a', 2, 300)
    expect(await runDurableObjectAlarm(s)).toBe(true)
    expect(await s.describe('a')).toMatchObject({ bufferedBytes: 0, retainedBytes: 0, discardedThrough: 2 })
    await recordedSegment(s, 'a', 1, 400)
    expect(await s.describe('a')).toMatchObject({ bufferedBytes: 400, retainedBytes: 400 })
    expect(await s.stats()).toMatchObject({ reclaimedBytes: 0 })
  })
})

/**
 * D77's promises with D82's reclaim in the way: a full buffer's refusal stores nothing of the request (a refused
 * reserve holds no room, and none of its batches is stored or known), and the room a reclaim frees
 * for a grant is the grant's until it is appended or released, counted as load as before.
 */
describe('reclaim and reservations (D77 with D82)', () => {
  const batchRows = (s: DurableObjectStub<Shard>, tenant: string) =>
    runInDurableObject(s, (_i, state) => state.storage.sql.exec(`SELECT fingerprint FROM batch WHERE tenant = ? ORDER BY seq`, tenant).toArray().map((r) => r.fingerprint as string))

  it('a reserve refused after its reclaim stores nothing of the request and holds no room', async () => {
    const s = fresh()
    await s.configure({ tenantMaxBytes: 1000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    await recordedSegment(s, 'a', 1, 200)
    for (let i = 0; i < 3; i++) expect(await append(s, 'a', 250)).toMatchObject({ status: 'ok' })
    const before = await batchRows(s, 'a')
    // 750 unrecorded + 400 > 1000 even without the 200 retained: refused for the tenant.
    const r = await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'r1', bytes: 200 }, { fingerprint: 'r2', bytes: 200 }] })
    expect(r).toMatchObject({ status: 'backpressure', scope: 'tenant' })
    expect(await s.stats()).toMatchObject({ reservations: 0, reservedBytes: 0, refusedReserve: 1, reclaimedBytes: 0 })
    expect(await batchRows(s, 'a')).toEqual(before)
    expect(await s.describe('a')).toMatchObject({ nextSeq: 5, bufferedBytes: 950, retainedBytes: 200 })
    // Nothing of the request is known: its first batch, sent again alone, is stored as new.
    const again = await s.append({ tenant: 'a', epoch: 1, fingerprint: 'r1', payload: payload(200, 1), rows: 1 })
    expect(again).toMatchObject({ status: 'ok', seq: 5 })
    expect((again as { duplicate?: boolean }).duplicate).toBeFalsy()
  })

  it('the room a reclaim frees for a grant is the grant\'s: a plain append cannot take it, and the grant counts as load', async () => {
    const s = fresh()
    await s.configure({ tenantMaxBytes: 1000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    await recordedSegment(s, 'a', 3, 300)
    await recordedSegment(s, 'b', 1, 100)
    const r = await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'g1', bytes: 400 }, { fingerprint: 'g2', bytes: 400 }] })
    expect(r).toMatchObject({ status: 'ok' })
    const token = (r as { token: string }).token
    expect(token).toBeTruthy()
    expect(await s.stats()).toMatchObject({ reservations: 1, reservedBytes: 800, reclaimedBytes: 900 })
    // 800 granted + 300 > 1000, with nothing of a's left to give up: refused, and nothing more reclaimed.
    expect(await append(s, 'a', 300)).toMatchObject({ status: 'backpressure', scope: 'tenant' })
    expect(await s.stats()).toMatchObject({ reclaimedBytes: 900 })
    // The live grant is in flight (D77): with one slot, another tenant's append is refused for
    // load, and a refusal for load gives up nothing.
    await s.configure({ maxInFlight: 1 })
    expect(await append(s, 'b', 100)).toMatchObject({ status: 'backpressure', scope: 'overload' })
    expect(await s.describe('b')).toMatchObject({ retainedBytes: 100, discardedThrough: 0 })
    // The grant's batches go in without a second reclaim; then nothing is held or in flight.
    for (const f of ['g1', 'g2']) {
      expect(await s.append({ tenant: 'a', epoch: 1, fingerprint: f, payload: payload(400, 9), rows: 1, reservation: token })).toMatchObject({ status: 'ok' })
    }
    expect(await s.stats()).toMatchObject({ reservations: 0, reservedBytes: 0, reclaimedBytes: 900 })
    expect(await s.describe('a')).toMatchObject({ bufferedBytes: 800, retainedBytes: 0 })
    expect(await append(s, 'b', 100)).toMatchObject({ status: 'ok' })
  })
})


/**
 * The review of D82 (design/reviews/d82-signals-write.md): M-2's reproductions R1 and R2 and M-1's
 * R3, now answered the other way; the floor; and the fence after an eviction (mutant X1).
 */
describe('a reclaim gives up only what admits the request (review of D82)', () => {
  it('R1: a tenant over its fair share, refused anyway, leaves another tenant\'s recorded payloads and its reader alone', async () => {
    const s = fresh()
    await s.configure({ shardMaxBytes: 1000, tenantMaxBytes: 10_000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    for (let i = 0; i < 4; i++) expect(await append(s, 'a', 200)).toMatchObject({ status: 'ok' }) // a's flush is behind
    for (let round = 0; round < 3; round++) {
      // b, inside its share, records a segment; its reader planned before that holds the old watermark.
      const before = (await s.describe('b'))?.recordedThrough ?? 0
      const seg = await recordedSegment(s, 'b', 1, 50)
      // a: 800 + 300 over its share of two (500) whatever b gives up (a alone would hold 1100 > 1000).
      expect(await append(s, 'a', 300)).toMatchObject({ status: 'backpressure', scope: 'shard' })
      expect(await s.tailRead('b', seg.incarnation, before)).toMatchObject({ status: 'ok' })
    }
    expect(await s.describe('b')).toMatchObject({ discardedThrough: 0, retainedBytes: 150 })
    expect(await s.stats()).toMatchObject({ reclaimedBytes: 0 })
  })

  it('R2: a probe (reserve, hold: false) gives up nothing, whether or not a reclaim would admit it; the reserve that follows does', async () => {
    const s = fresh()
    await s.configure({ shardMaxBytes: 1000, tenantMaxBytes: 10_000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    const seg = await recordedSegment(s, 'b', 2, 300)
    // A tenant the shard holds nothing of, past the hard ceiling: refused, nothing given up.
    expect(await s.reserve({ tenant: 'z', epoch: 1, hold: false, batches: [{ fingerprint: 'z1', bytes: 2500 }] })).toMatchObject({ status: 'backpressure', scope: 'shard' })
    expect(await s.tailRead('b', seg.incarnation, 0)).toMatchObject({ status: 'ok' })
    // z holds 100, so 700 more is over its share of two unless b's 600 go: a reclaim would admit
    // it. The probe is answered ok, and still nothing is given up.
    expect(await append(s, 'z', 100)).toMatchObject({ status: 'ok' })
    expect(await s.reserve({ tenant: 'z', epoch: 1, hold: false, batches: [{ fingerprint: 'z2', bytes: 700 }] })).toMatchObject({ status: 'ok', token: null })
    expect(await s.describe('b')).toMatchObject({ retainedBytes: 600, discardedThrough: 0 })
    expect(await s.tailRead('b', seg.incarnation, 0)).toMatchObject({ status: 'ok' })
    expect(await s.stats()).toMatchObject({ reclaimedBytes: 0, reservations: 0 })
    // The reserve that follows makes the reclaim.
    expect(await s.reserve({ tenant: 'z', epoch: 1, batches: [{ fingerprint: 'z2', bytes: 700 }] })).toMatchObject({ status: 'ok' })
    expect(await s.describe('b')).toMatchObject({ retainedBytes: 0, discardedThrough: 2 })
  })

  it('R3: oldest first and only as far as needed: a reader planned one segment back survives a reclaim that needs one segment', async () => {
    const s = fresh()
    await s.configure({ tenantMaxBytes: 1000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    const first = await recordedSegment(s, 'a', 2, 200)
    const second = await recordedSegment(s, 'a', 2, 200)
    expect(await append(s, 'a', 100)).toMatchObject({ status: 'ok' }) // 900 held
    // 900 + 200 > 1000: 100 bytes needed. The oldest segment (400) admits it; the second is kept.
    expect(await append(s, 'a', 200)).toMatchObject({ status: 'ok' })
    expect(await s.describe('a')).toMatchObject({ discardedThrough: first.seqHi, retainedBytes: 400, bufferedBytes: 700 })
    expect(await s.stats()).toMatchObject({ reclaimedBytes: 400 })
    // A reader planned after the first record (watermark 2) is answered; one planned before is refused.
    const r = await s.tailRead('a', second.incarnation, first.seqHi)
    expect(r).toMatchObject({ status: 'ok' })
    expect((r as { batches: { seq: number }[] }).batches.map((b) => b.seq)).toEqual([3, 4, 5, 6])
    expect(await s.tailRead('a', first.incarnation, 0)).toMatchObject({ status: 'stale_watermark', discardedThrough: first.seqHi })
  })

  it('across tenants, the requester\'s own segments go first, then the oldest of the others, and no more', async () => {
    const s = fresh()
    await s.configure({ shardMaxBytes: 1000, tenantMaxBytes: 10_000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    const b1 = await recordedSegment(s, 'b', 1, 200)
    const c1 = await recordedSegment(s, 'c', 1, 200)
    // Make c's older than b's, whatever the clock did between them.
    await runInDurableObject(s, (_i, state) => {
      state.storage.sql.exec(`UPDATE segment SET recorded_at = recorded_at - 60000 WHERE tenant = 'c'`)
    })
    const a1 = await recordedSegment(s, 'a', 1, 100)
    expect(await append(s, 'a', 100)).toMatchObject({ status: 'ok' }) // the shard holds 600
    // a asks 600: 1200 > 1000 and a's 800 over its share of three (333). Its own 100 freed: 1100,
    // still over. Then c's (the older): 900, admitted. b's are kept.
    expect(await append(s, 'a', 600)).toMatchObject({ status: 'ok' })
    expect(await s.describe('a')).toMatchObject({ discardedThrough: a1.seqHi })
    expect(await s.describe('c')).toMatchObject({ discardedThrough: c1.seqHi, retainedBytes: 0 })
    expect(await s.describe('b')).toMatchObject({ discardedThrough: 0, retainedBytes: 200 })
    expect(await s.tailRead('b', b1.incarnation, 0)).toMatchObject({ status: 'ok' })
    expect(await s.stats()).toMatchObject({ reclaimedBytes: 300 })
    // Another tenant's, oldest first, for a tenant with nothing of its own to give.
    const t2 = fresh()
    await t2.configure({ shardMaxBytes: 1000, tenantMaxBytes: 10_000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    await recordedSegment(t2, 'b', 1, 300)
    await recordedSegment(t2, 'c', 1, 300)
    await runInDurableObject(t2, (_i, state) => {
      state.storage.sql.exec(`UPDATE segment SET recorded_at = recorded_at - 60000 WHERE tenant = 'b'`)
    })
    // 600 + 500 > 1000 and 500 over z's share of three.
    expect(await append(t2, 'z', 500)).toMatchObject({ status: 'ok' })
    expect(await t2.describe('b')).toMatchObject({ retainedBytes: 0, discardedThrough: 1 })
    expect(await t2.describe('c')).toMatchObject({ retainedBytes: 300, discardedThrough: 0 })
  })

  it('the floor: a segment recorded less than reclaimMinAgeMs ago is kept and still counts; once older it may go', async () => {
    const s = fresh()
    await s.configure({ tenantMaxBytes: 1000, retainRecordedMs: 3_600_000 })
    const seg = await recordedSegment(s, 'a', 3, 300)
    expect(await append(s, 'a', 300)).toMatchObject({ status: 'backpressure', scope: 'tenant' })
    expect(await s.describe('a')).toMatchObject({ retainedBytes: 900, discardedThrough: 0 })
    expect(await s.tailRead('a', seg.incarnation, 0)).toMatchObject({ status: 'ok' })
    await runInDurableObject(s, (_i, state) => {
      state.storage.sql.exec(`UPDATE segment SET recorded_at = recorded_at - 5000 WHERE tenant = 'a'`)
    })
    expect(await append(s, 'a', 300)).toMatchObject({ status: 'ok' })
    expect(await s.describe('a')).toMatchObject({ retainedBytes: 0, discardedThrough: seg.seqHi })
  })

  it('X1: the fence a reclaim moves is in storage: after an eviction a reader of what was given up is still refused, never handed a hole', async () => {
    const s = fresh()
    await s.configure({ tenantMaxBytes: 1000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    const seg = await recordedSegment(s, 'a', 3, 300)
    expect(await append(s, 'a', 300)).toMatchObject({ status: 'ok' })
    await evictDurableObject(s)
    expect(await s.describe('a')).toMatchObject({ discardedThrough: seg.seqHi, retainedBytes: 0, bufferedBytes: 300, totalBytes: 300 })
    expect(await s.tailRead('a', seg.incarnation, 0)).toEqual({ status: 'stale_watermark', incarnation: seg.incarnation, discardedThrough: seg.seqHi })
  })

  it('a reserve whose reclaim gave up what set the alarm re-arms it before answering (review of D82, n-1)', async () => {
    const s = fresh()
    await s.configure({ tenantMaxBytes: 1000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    await recordedSegment(s, 'a', 3, 300)
    const before = await runInDurableObject(s, (_i, state) => state.storage.getAlarm())
    expect(await s.reserve({ tenant: 'a', epoch: 1, batches: [{ fingerprint: 'g', bytes: 800 }] })).toMatchObject({ status: 'ok' })
    // What is left to wait for is the fingerprints' expiry (15 min), not the hour's retention.
    const after = await runInDurableObject(s, (_i, state) => state.storage.getAlarm())
    expect(before).not.toBeNull()
    expect(after).not.toBeNull()
    expect(after!).toBeLessThan(before! - 30 * 60_000)
  })
})

/** A metric batch: `n_series` at offset 12, as the shard's one cheap header check reads it. */
const metricPayload = (size: number, tag: number, nSeries: number) => {
  const p = payload(size, tag)
  new DataView(p.buffer).setUint32(12, nSeries, true)
  return p
}
const metric = (s: DurableObjectStub<Shard>, tenant: string, size: number, ids: bigint[], limit: number, header = ids.length) =>
  s.append({ tenant, epoch: 1, fingerprint: `f${fp++}`, payload: metricPayload(size, fp, header), rows: ids.length, seriesIds: BigInt64Array.from(ids), seriesLimit: limit })

describe('the re-check of D82 (round 2)', () => {
  it('N-2 (the re-check\'s Z1): a metric append refused series_limit after the room check gives up nothing; the next one admitted does', async () => {
    const s = fresh()
    await s.configure({ shardMaxBytes: 1000, tenantMaxBytes: 10_000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    const seg = await recordedSegment(s, 'b', 2, 300) // b: 600 recorded, retained
    expect(await metric(s, 'a', 300, [1n], 1)).toMatchObject({ status: 'ok' })
    // a: 300 + 300 over its share of two, the shard at 1200 of 1000: room only if b's 600 go.
    expect(await metric(s, 'a', 300, [2n], 1)).toMatchObject({ status: 'series_limit' })
    expect((await s.stats()).reclaimedBytes).toBe(0)
    expect(await s.describe('b')).toMatchObject({ retainedBytes: 600, discardedThrough: 0 })
    expect(await s.tailRead('b', seg.incarnation, 0)).toMatchObject({ status: 'ok' })
    // The same append with the series a already has is admitted, and only then is b's room taken.
    expect(await metric(s, 'a', 300, [1n], 1)).toMatchObject({ status: 'ok' })
    expect((await s.stats()).reclaimedBytes).toBe(600)
    expect(await s.tailRead('b', seg.incarnation, 0)).toMatchObject({ status: 'stale_watermark' })
  })

  it('N-2 (the re-check\'s Z1b): an append refused `invalid` (a header that does not match its ids) gives up nothing', async () => {
    const s = fresh()
    await s.configure({ shardMaxBytes: 1000, tenantMaxBytes: 10_000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 })
    const seg = await recordedSegment(s, 'b', 2, 300)
    expect(await append(s, 'a', 300)).toMatchObject({ status: 'ok' })
    expect(await metric(s, 'a', 300, [1n, 2n], 100, 7)).toMatchObject({ status: 'invalid' })
    expect((await s.stats()).reclaimedBytes).toBe(0)
    expect(await s.describe('b')).toMatchObject({ retainedBytes: 600, discardedThrough: 0 })
    expect(await s.tailRead('b', seg.incarnation, 0)).toMatchObject({ status: 'ok' })
  })

  it('Y1: the floor holds for other tenants\' segments too: a young one of b is kept, refused for a; once older it may go', async () => {
    const s = fresh()
    await s.configure({ shardMaxBytes: 1000, tenantMaxBytes: 10_000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 60_000 })
    const seg = await recordedSegment(s, 'b', 2, 300)
    expect(await append(s, 'a', 300)).toMatchObject({ status: 'ok' })
    expect(await append(s, 'a', 300)).toMatchObject({ status: 'backpressure', scope: 'shard' })
    expect((await s.stats()).reclaimedBytes).toBe(0)
    expect(await s.describe('b')).toMatchObject({ retainedBytes: 600, discardedThrough: 0 })
    expect(await s.tailRead('b', seg.incarnation, 0)).toMatchObject({ status: 'ok' })
    await runInDurableObject(s, (_i, state) => {
      state.storage.sql.exec(`UPDATE segment SET recorded_at = recorded_at - 60000 WHERE tenant = 'b'`)
    })
    expect(await append(s, 'a', 300)).toMatchObject({ status: 'ok' })
    expect(await s.describe('b')).toMatchObject({ retainedBytes: 0, discardedThrough: seg.seqHi })
  })

  it('the re-check\'s Z2: after evictions the reclaim is priced and floored from storage alone', async () => {
    const s = fresh()
    await s.configure({ tenantMaxBytes: 1000, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 2_000 })
    const seg = await recordedSegment(s, 'a', 3, 300)
    await evictDurableObject(s)
    expect(await append(s, 'a', 300)).toMatchObject({ status: 'backpressure', scope: 'tenant' })
    expect(await s.describe('a')).toMatchObject({ retainedBytes: 900, discardedThrough: 0 })
    await runInDurableObject(s, (_i, state) => {
      state.storage.sql.exec(`UPDATE segment SET recorded_at = recorded_at - 3000 WHERE tenant = 'a'`)
    })
    await evictDurableObject(s)
    expect(await append(s, 'a', 300)).toMatchObject({ status: 'ok' })
    expect(await s.describe('a')).toMatchObject({ retainedBytes: 0, discardedThrough: seg.seqHi, bufferedBytes: 300, totalBytes: 300 })
  })

  it('the re-check\'s Z3: random appends, seals, records and evictions over three tenants: a refusal gives up nothing, memory equals storage, the caps hold', async () => {
    const s = fresh()
    const cfg = { shardMaxBytes: 2000, tenantMaxBytes: 1200, retainRecordedMs: 3_600_000, reclaimMinAgeMs: 0 }
    await s.configure(cfg)
    let seed = 12345
    const rnd = (k: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed % k
    }
    const tenants = ['a', 'b', 'c']
    let refusals = 0
    let reclaims = 0
    let refusedAfterGiving = 0
    for (let step = 0; step < 250; step++) {
      const t = tenants[rnd(3)]!
      const op = rnd(10)
      if (op < 6) {
        const before = await s.stats()
        const fences = await Promise.all(tenants.map((x) => s.describe(x).then((d) => d?.discardedThrough ?? 0)))
        const r = await append(s, t, 50 + rnd(400))
        const after = await s.stats()
        const fences2 = await Promise.all(tenants.map((x) => s.describe(x).then((d) => d?.discardedThrough ?? 0)))
        if (r.status !== 'ok') {
          refusals++
          if (after.reclaimedBytes !== before.reclaimedBytes || fences.join() !== fences2.join()) refusedAfterGiving++
        } else if (after.reclaimedBytes !== before.reclaimedBytes) reclaims++
      } else if (op < 8) {
        await s.seal(t)
      } else if (op < 9) {
        const d = await s.describe(t)
        if (d) {
          const segs = await s.pendingSegments(t)
          const k = segs.length === 0 ? -1 : rnd(segs.length)
          if (k >= 0) await s.recorded(t, d.incarnation, segs[k]!.seqHi)
        }
      } else {
        await evictDurableObject(s)
      }
      const rows = new Map(
        await runInDurableObject(s, (_i, state) =>
          state.storage.sql.exec(`SELECT tenant, COALESCE(SUM(bytes), 0) AS b FROM batch WHERE payload IS NOT NULL GROUP BY tenant`).toArray().map((r) => [r.tenant as string, r.b as number] as const),
        ),
      )
      let total = 0
      for (const x of tenants) {
        const d = await s.describe(x)
        if (!d) continue
        expect(d.bufferedBytes, `step ${step} ${x}`).toBe(rows.get(x) ?? 0)
        expect(d.bufferedBytes).toBeLessThanOrEqual(cfg.tenantMaxBytes)
        total = d.totalBytes
        const retained = await runInDurableObject(s, (_i, state) =>
          state.storage.sql.exec(`SELECT COALESCE(SUM(bytes), 0) AS b FROM batch WHERE tenant = ? AND payload IS NOT NULL AND seq <= ?`, x, d.recordedThrough).one().b as number,
        )
        expect(d.retainedBytes, `step ${step} ${x} retained`).toBe(retained)
      }
      expect(total).toBe([...rows.values()].reduce((a, b) => a + b, 0))
      expect(total).toBeLessThanOrEqual(2 * cfg.shardMaxBytes)
    }
    expect(refusedAfterGiving).toBe(0)
    expect({ refusals: refusals > 20, reclaims: reclaims > 5 }).toEqual({ refusals: true, reclaims: true })
  })
})
