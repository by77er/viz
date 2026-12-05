// Reviewer's tests for D90 (in the scratch COPY only, never the checkout). Each targets one of R1-R3.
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

describe('reviewer: D90', () => {
  // R2: what a run passes over on the re-read must not be told to the shard as recorded until the
  // ledger has LOGGED it; a ledger that then loses its storage must lose no rows.
  it('a segment passed over on the re-read is not recorded before the ledger logs it', async () => {
    const s = await sixSegments()
    await s.ledger.registerStream({ shard: s.shardName, incarnation: (await s.shard.describe(s.tenant))!.incarnation })
    await s.ledger.drain()
    await breakLedgerLog(s.ledger)
    let release!: () => void
    const aDone = new Promise<void>((r) => { release = r })
    const b = flush(s.tenant, s.shardName, { hooks: { afterPut: async (seg) => { if (seg.seqLo === 1) await aDone } } })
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
    const b = flush(s.tenant, s.shardName, { hooks: { afterPut: async (seg) => { if (seg.seqLo === 1) await aDone } } }, envB)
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
    const r = await flush(s.tenant, s.shardName)
    expect(r.segments.map((x) => x.outcome)).toEqual(['admitted', 'admitted', 'admitted'])
    const w = (await s.ledger.plan({ table: 'metric_series', minTs: 1, maxTs: 0 })).watermarks.find((x) => x.shard === s.shardName)!
    expect(w.seq).toBe(r.segments.at(-1)!.seqHi)
  })
})
