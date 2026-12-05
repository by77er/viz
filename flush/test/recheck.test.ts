// D90's re-read pinned (design/reviews/d90-flush-recheck.md, M-1 and M-3). The first three tests are
// the adversarial reviewer's, adopted with `recheckAdmitted: true` (off by default since the fix
// pass, D90); each kills one of their mutants R1-R3 in scripts/mutants.mjs. The fourth pins what the
// re-read costs the ledger; the fifth, that it is off unless asked for.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { type FlushOptions, type FlushResult, engine, flushTenant } from '../src/index'
import { Sent, T0, append, breakLedgerLog, discardRecorded, flushSettled, loseLedgerStorage, read, shardStub, someSamples, stream } from './helpers'

const flush = (tenant: string, shardName: string, opts?: FlushOptions, e: typeof env = env): Promise<FlushResult> => flushTenant(e, engine, tenant, shardName, opts)

async function sixSegments() {
  const s = stream('rv')
  const sent = new Sent()
  for (let k = 0; k < 6; k++) {
    await append(s.shard, s.tenant, someSamples(s.tenant, T0 + k * 300_000, 20, k + 1), sent)
    await s.shard.seal(s.tenant)
  }
  return { ...s, sent }
}

describe('D90: the watermark re-read', () => {
  // R2: what a run passes over on the re-read must not be told to the shard as recorded until the
  // ledger has LOGGED it; a ledger that then loses its storage must lose no rows.
  it('a segment passed over on the re-read is not recorded before the ledger logs it', async () => {
    const s = await sixSegments()
    await s.ledger.registerStream({ shard: s.shardName, incarnation: (await s.shard.describe(s.tenant))!.incarnation })
    await s.ledger.drain()
    await breakLedgerLog(s.ledger)
    let release!: () => void
    const aDone = new Promise<void>((r) => { release = r })
    const b = flush(s.tenant, s.shardName, { recheckAdmitted: true, hooks: { afterPut: async (seg) => { if (seg.seqLo === 1) await aDone } } })
    await new Promise((r) => setTimeout(r, 50))
    const a = await flush(s.tenant, s.shardName)
    expect(a.segments.map((x) => x.outcome)).toEqual(Array(6).fill('admitted'))
    release()
    const rb = await b
    expect(rb.segments.map((x) => x.outcome)).toEqual(['admitted', ...Array(5).fill('already_admitted')])
    // Nothing is logged, so the shard holds everything.
    await discardRecorded(s.shard)
    expect(await s.shard.describe(s.tenant)).toMatchObject({ recordedThrough: 0, discardedThrough: 0 })
    await loseLedgerStorage(s.ledger)
    await flushSettled(env, engine, s.tenant, s.shardName)
    expect((await read(s.tenant, [s.shardName])).canon).toEqual(s.sent.canon())
  })

  // R1: the saving D90 claims is R2 PUTs (and reads, encodes) of segments another run admitted.
  it('a run behind a concurrent one does not PUT the segments it passes over', async () => {
    const s = await sixSegments()
    let puts = 0
    const counting = new Proxy(env.BUCKET, {
      get(t, p) {
        if (p === 'put') return (...a: Parameters<R2Bucket['put']>) => { puts++; return t.put(...a) }
        const v = Reflect.get(t, p)
        return typeof v === 'function' ? v.bind(t) : v
      },
    })
    const envB = { ...env, BUCKET: counting } as typeof env
    let release!: () => void
    const aDone = new Promise<void>((r) => { release = r })
    const b = flush(s.tenant, s.shardName, { recheckAdmitted: true, hooks: { afterPut: async (seg) => { if (seg.seqLo === 1) await aDone } } }, envB)
    await new Promise((r) => setTimeout(r, 50))
    const a = await flush(s.tenant, s.shardName)
    const filesA = a.segments.flatMap((x) => x.files).length
    release()
    await b
    // B wrote its first segment and, pipelined, the second; nothing after (two files a metric segment).
    expect(filesA).toBe(12)
    expect(puts).toBeLessThanOrEqual(4)
  })

  // R3: the re-read must take THIS stream's watermark, not another stream's of the same tenant.
  it('the re-read is of this stream: another stream of the tenant further on passes nothing over', async () => {
    const s = stream('rv')
    const other = `${s.shardName}-other`
    const o = shardStub(other)
    for (let k = 0; k < 8; k++) {
      await append(o, s.tenant, someSamples(s.tenant, T0 + k * 300_000, 5, 100 + k))
      await o.seal(s.tenant)
    }
    expect((await flush(s.tenant, other)).status).toBe('ok')
    const sent = new Sent()
    for (let k = 0; k < 3; k++) {
      await append(s.shard, s.tenant, someSamples(s.tenant, T0 + k * 300_000, 20, k + 1), sent)
      await s.shard.seal(s.tenant)
    }
    const r = await flush(s.tenant, s.shardName, { recheckAdmitted: true })
    expect(r.segments.map((x) => x.outcome)).toEqual(['admitted', 'admitted', 'admitted'])
    const w = (await s.ledger.plan({ table: 'metric_series', minTs: 1, maxTs: 0 })).watermarks.find((x) => x.shard === s.shardName)!
    expect(w.seq).toBe(r.segments.at(-1)!.seqHi)
  })

  // M-3: the re-read asks the ledger for an empty time range only to learn the watermarks. The
  // range must match no file through the index, not walk every metric_series row: a tenant with
  // many live series files would otherwise pay one row read per file for every segment flushed.
  it('the re-read reads no file rows from the ledger, however many series files the tenant has', async () => {
    const s = await sixSegments()
    expect((await flush(s.tenant, s.shardName)).status).toBe('ok')
    const series = (await s.ledger.plan({ table: 'metric_series', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })).files.length
    expect(series).toBe(6)
    for (let k = 6; k < 12; k++) {
      await append(s.shard, s.tenant, someSamples(s.tenant, T0 + k * 300_000, 20, k + 1), s.sent)
      await s.shard.seal(s.tenant)
    }
    // Count what each plan's file query reads, inside the ledger, while a run flushes six more.
    const reads: { query: string; cursor: { rowsRead: number } }[] = []
    await runInDurableObject(s.ledger, (_i, state) => {
      const sql = state.storage.sql
      const exec = sql.exec.bind(sql)
      sql.exec = ((query: string, ...b: unknown[]) => {
        const cursor = exec(query, ...(b as never[]))
        if (query.startsWith('SELECT * FROM file WHERE tbl = ?')) reads.push({ query, cursor })
        return cursor
      }) as typeof sql.exec
    })
    const r = await flush(s.tenant, s.shardName, { recheckAdmitted: true })
    // The shard still holds the first six (nothing is logged yet): the run passes over them.
    expect(r.segments.map((x) => x.outcome)).toEqual([...Array(6).fill('already_admitted'), ...Array(6).fill('admitted')])
    // At least one plan per attempt and one per segment after the first.
    expect(reads.length).toBeGreaterThanOrEqual(6)
    // SQLite counts the index probe (2 here, whatever the file count), never a row per file.
    expect(Math.max(...reads.map((x) => x.cursor.rowsRead))).toBeLessThanOrEqual(2)
    // The same query over the range the code used before D90's fix reads every series file.
    const before = await runInDurableObject(s.ledger, (_i, state) => {
      const c = state.storage.sql.exec(`SELECT * FROM file WHERE tbl = ? AND max_ts >= ? AND min_ts <= ? ORDER BY prec, key`, 'metric_series', 1, 0)
      c.toArray()
      return c.rowsRead
    })
    expect(before).toBeGreaterThanOrEqual(12)
  })

  // D90 after the fix pass: off by default (it cost ingest throughput at the 5 s floor on Cloudflare).
  it('by default a run behind a concurrent one writes every segment again, as before S19', async () => {
    const s = await sixSegments()
    let release!: () => void
    const aDone = new Promise<void>((r) => { release = r })
    const b = flush(s.tenant, s.shardName, { hooks: { afterPut: async (seg) => { if (seg.seqLo === 1) await aDone } } })
    await new Promise((r) => setTimeout(r, 50))
    expect((await flush(s.tenant, s.shardName)).segments.map((x) => x.outcome)).toEqual(Array(6).fill('admitted'))
    release()
    const rb = await b
    expect(rb.segments.map((x) => x.outcome)).toEqual(Array(6).fill('admitted'))
    expect(rb.segments.filter((x) => x.files.length > 0).length).toBe(6)
  })
})
