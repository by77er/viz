import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { DEFAULT_CONFIG, type Shard } from '../src/shard'

// A batch's row outlives its payload by at least `fingerprintTtlMs`, so that a client's retry is
// recognised. What it costs to forget those rows must follow from the rows forgotten, not from all
// the requests a tenant sent in that time: rows read are billed, and the object serves other tenants.

let n = 0
const shard = () => env.SHARD.getByName(`forget/${n++}`)
const TTL = DEFAULT_CONFIG.fingerprintTtlMs
const MINUTE = TTL / 15
const append = (s: DurableObjectStub<Shard>, tenant: string, fingerprint: string) =>
  s.append({ tenant, epoch: 1, fingerprint, payload: new Uint8Array(16), rows: 1 })

/** Rows already written to files (no payload), one per entry of `ages`: how long ago each came, in ms, in the order they came. */
async function store(s: DurableObjectStub<Shard>, tenant: string, ages: number[]): Promise<void> {
  await append(s, tenant, 'first')
  await runInDurableObject(s, (_i, state) => {
    const sql = state.storage.sql
    const now = Date.now()
    sql.exec(`DELETE FROM batch WHERE tenant = ?`, tenant)
    ages.forEach((age, i) => sql.exec(`INSERT INTO batch (tenant, seq, fingerprint, rows, bytes, at, payload) VALUES (?, ?, ?, 1, 16, ?, NULL)`, tenant, i + 1, `f${i + 1}`, now - age))
    sql.exec(`UPDATE stream SET sealed_through = ?1, recorded_through = ?1, discarded_through = ?1 WHERE tenant = ?2`, ages.length, tenant)
  })
  await evictDurableObject(s)
}

/** Runs the alarm; the rows its statements read, by statement. */
async function alarm(s: DurableObjectStub<Shard>): Promise<{ read: number; next: number | null }> {
  return runInDurableObject(s, async (instance: Shard, state) => {
    const sql = state.storage.sql
    const exec = sql.exec
    const cursors: { rowsRead: number }[] = []
    sql.exec = function (this: unknown, q: string, ...args: unknown[]) {
      const c = exec.call(sql, q, ...(args as never[]))
      cursors.push(c)
      return c
    } as typeof sql.exec
    try {
      await instance.alarm()
    } finally {
      sql.exec = exec
    }
    return { read: cursors.reduce((a, c) => a + c.rowsRead, 0), next: await state.storage.getAlarm() }
  })
}

const seqs = (s: DurableObjectStub<Shard>, tenant: string): Promise<number[]> =>
  runInDurableObject(s, (_i, state) => state.storage.sql.exec(`SELECT seq FROM batch WHERE tenant = ? ORDER BY seq`, tenant).toArray().map((r) => r.seq as number))

describe('forgetting the rows kept for retries', () => {
  it('reads the rows it drops and a few more, however many the tenant sent since', async () => {
    const read: number[] = []
    for (const kept of [50, 3_000]) {
      const s = shard()
      // Ten that are due, then the rest of the last 15 minutes.
      await store(s, 'a', [...Array.from({ length: 10 }, () => TTL + 2 * MINUTE), ...Array.from({ length: kept }, (_, i) => TTL - MINUTE - i / 10)])
      const r = await alarm(s)
      expect((await seqs(s, 'a')).length).toBe(kept)
      read.push(r.read)
    }
    expect(read[1]).toBe(read[0])
    expect(read[1]).toBeLessThan(40)
  })

  it('keeps every row 15 minutes, drops a minute\'s worth at once, and sleeps until the next minute\'s worth is due', async () => {
    const s = shard()
    // The oldest makes the group due; the second is past its 15 minutes too and goes with it.
    await store(s, 'a', [TTL + MINUTE + 1_000, TTL + 5_000, TTL - 20_000, TTL - 30_000])
    const at3 = await runInDurableObject(s, (_i, state) => state.storage.sql.exec(`SELECT at FROM batch WHERE tenant = 'a' AND seq = 3`).one().at as number)
    const { next } = await alarm(s)
    expect(await seqs(s, 'a')).toEqual([3, 4])
    expect(next).toBe(at3 + TTL + MINUTE)
    // The kept ones are still recognised, the others are new batches.
    expect(await append(s, 'a', 'f3')).toMatchObject({ status: 'ok', duplicate: true, seq: 3 })
    expect(await append(s, 'a', 'f1')).toMatchObject({ status: 'ok', duplicate: false, seq: 5 })
  })

  it('sets no alarm for a row that is due until its group is, so that requests one after another share an alarm', async () => {
    const s = shard()
    // Not due yet when the alarm runs; the second follows the first by a second.
    await store(s, 'a', [TTL - 5_000, TTL - 6_000])
    const { next } = await alarm(s)
    expect(await seqs(s, 'a')).toEqual([1, 2])
    // The first is due in five seconds, its group a minute later.
    expect(next! - Date.now()).toBeGreaterThan(MINUTE)
  })

  it('drops what is due of every tenant when the alarm runs, so that tenants share an alarm too', async () => {
    const s = shard()
    await store(s, 'a', [TTL + 2 * MINUTE])
    // Due for a few seconds: by itself it would have an alarm of its own in a minute.
    await store(s, 'b', [TTL + 5_000, TTL + 4_000, TTL - 20_000])
    await alarm(s)
    expect(await seqs(s, 'a')).toEqual([])
    expect(await seqs(s, 'b')).toEqual([3])
  })

  it('drops no row early when the clock was stepped back between two of them', async () => {
    const s = shard()
    // The second came after the first and carries an older time. The third is not due.
    await store(s, 'a', [TTL - 60_000, TTL + 2 * MINUTE, TTL - 70_000])
    await alarm(s)
    expect(await seqs(s, 'a')).toEqual([1, 2, 3])
    expect(await append(s, 'a', 'f1')).toMatchObject({ status: 'ok', duplicate: true, seq: 1 })
  })

  it('drops only the rows of the tenant they are due for, and of no batch whose payload is still there', async () => {
    const s = shard()
    await store(s, 'a', [TTL + 2 * MINUTE])
    await store(s, 'b', [TTL - 5_000, TTL - 6_000])
    // Not discarded yet: it came long ago and waits for its files.
    await append(s, 'a', 'waiting')
    await runInDurableObject(s, (_i, state) => {
      state.storage.sql.exec(`UPDATE batch SET at = at - ? WHERE tenant = 'a' AND fingerprint = 'waiting'`, TTL + 2 * MINUTE)
    })
    await alarm(s)
    expect(await seqs(s, 'a')).toEqual([2])
    expect(await seqs(s, 'b')).toEqual([1, 2])
  })

  it('keeps a batch whose files came only now, however long ago it arrived, until its payload is given up', async () => {
    const s = shard()
    await store(s, 'a', [TTL + 2 * MINUTE])
    await append(s, 'a', 'late')
    await append(s, 'a', 'fresh')
    const seg = (await s.seal('a'))!
    expect(await s.recorded('a', seg.incarnation, seg.seqHi)).toMatchObject({ status: 'ok' })
    await runInDurableObject(s, (_i, state) => {
      state.storage.sql.exec(`UPDATE batch SET at = at - ? WHERE tenant = 'a' AND fingerprint = 'late'`, TTL + 2 * MINUTE)
    })
    // A query that began before the files were recorded may still read both here.
    await alarm(s)
    const rows = await runInDurableObject(s, (_i, state) => state.storage.sql.exec(`SELECT seq, payload IS NOT NULL AS there FROM batch WHERE tenant = 'a' ORDER BY seq`).toArray())
    expect(rows).toEqual([{ seq: 2, there: 1 }, { seq: 3, there: 1 }])
    expect(await s.describe('a')).toMatchObject({ bufferedBytes: 32 })
  })

  it('a later discard does not put off the rows of an earlier one', async () => {
    const s = shard()
    await s.configure({ retainRecordedMs: 0 })
    await store(s, 'a', [TTL - 4_000])
    const oldest = await runInDurableObject(s, (_i, state) => state.storage.sql.exec(`SELECT at FROM batch WHERE tenant = 'a'`).one().at as number)
    await append(s, 'a', 'new')
    const seg = (await s.seal('a'))!
    expect(await s.recorded('a', seg.incarnation, seg.seqHi)).toMatchObject({ status: 'ok' })
    const { next } = await alarm(s)
    expect(await s.describe('a')).toMatchObject({ discardedThrough: 2 })
    expect(next).toBe(oldest + TTL + MINUTE)
  })

  it('a discard that fails half-way leaves everything as it was, and the next one does it all', async () => {
    const s = shard()
    await s.configure({ retainRecordedMs: 0 })
    await append(s, 'a', 'one')
    const seg = (await s.seal('a'))!
    expect(await s.recorded('a', seg.incarnation, seg.seqHi)).toMatchObject({ status: 'ok' })
    const failed = await runInDurableObject(s, async (instance: Shard, state) => {
      const sql = state.storage.sql
      const exec = sql.exec
      sql.exec = function (this: unknown, q: string, ...args: unknown[]) {
        if (q.startsWith('UPDATE batch SET payload = NULL')) throw new Error('database or disk is full')
        return exec.call(sql, q, ...(args as never[]))
      } as typeof sql.exec
      try {
        await instance.alarm()
        return 'nothing'
      } catch (e) {
        return (e as Error).message
      } finally {
        sql.exec = exec
      }
    })
    expect(failed).toBe('database or disk is full')
    const mark = await runInDurableObject(s, (_i, state) => state.storage.sql.exec(`SELECT discarded_through AS d FROM stream WHERE tenant = 'a'`).one().d)
    expect(mark).toBe(0)
    expect(await s.describe('a')).toMatchObject({ discardedThrough: 0, bufferedBytes: 16 })
    await alarm(s)
    expect(await s.describe('a')).toMatchObject({ discardedThrough: 1, bufferedBytes: 0, totalBytes: 0 })
  })

  it('a discard reads the batches it gives up, not the rows kept from earlier ones', async () => {
    const read: number[] = []
    for (const kept of [50, 3_000]) {
      const s = shard()
      await s.configure({ retainRecordedMs: 0 })
      await store(s, 'a', Array.from({ length: kept }, (_, i) => TTL - MINUTE - i / 10))
      for (let i = 0; i < 5; i++) expect(await append(s, 'a', `new${i}`)).toMatchObject({ status: 'ok', seq: kept + 1 + i })
      const seg = (await s.seal('a'))!
      expect(await s.recorded('a', seg.incarnation, seg.seqHi)).toMatchObject({ status: 'ok' })
      const r = await alarm(s)
      expect(await s.describe('a')).toMatchObject({ discardedThrough: kept + 5, bufferedBytes: 0, totalBytes: 0 })
      const payloads = await runInDurableObject(s, (_i, state) => state.storage.sql.exec(`SELECT COUNT(*) AS n FROM batch WHERE tenant = 'a' AND payload IS NOT NULL`).one().n)
      expect(payloads).toBe(0)
      read.push(r.read)
    }
    expect(read[1]).toBe(read[0])
    expect(read[1]).toBeLessThan(40)
  })
})
