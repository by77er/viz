/**
 * D82, the write side's throughput: a run reads, encodes and writes the next segment while the
 * one before it is admitted, and admits strictly in sequence; it waits (bounded) for the ledger's
 * log so the shard is told `recorded` in the same run; the consumer runs a batch's streams at
 * once, at most `maxConcurrentRuns`, with every R2 request of the invocation under one limit of six.
 */
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { type FlushResult, Limiter, Stop, consumeFlushBatch, flushTenant } from '../src/index'
import { engine } from '../src/index'
import { T0, append, ledgerStub, someSamples, stream } from './helpers'
import { NONE, type Op, instrumented, sleep } from './instrument'

const DAY = 86_400_000

/** A stream with `segments` sealed segments, each of samples over `days` UTC days (one samples and one series file per day). */
async function sealed(segments: number, days = 1) {
  const s = stream('thr')
  for (let g = 0; g < segments; g++) {
    for (let d = 0; d < days; d++) await append(s.shard, s.tenant, someSamples(s.tenant, T0 + d * DAY + g * 60_000, 6, g * 100 + d))
    await s.shard.seal(s.tenant)
  }
  return s
}

function batchOf(groups: { tenant: string; shard: string }[]) {
  const acked: string[] = []
  const retried: string[] = []
  const messages = groups.map((b, i) => ({ id: `m${i}`, timestamp: new Date(), attempts: 1, body: b, ack: () => acked.push(b.shard), retry: () => retried.push(b.shard) }))
  return { batch: { queue: 'viz-flush', messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<unknown>, acked, retried }
}

describe('Limiter', () => {
  it('lets at most `size` calls run at once and runs every one, in order of arrival', async () => {
    const l = new Limiter(3)
    let active = 0
    let peak = 0
    const order: number[] = []
    await Promise.all(Array.from({ length: 10 }, (_, i) => l.run(async () => {
      peak = Math.max(peak, ++active)
      order.push(i)
      await sleep(5 + (i % 3))
      active--
      return i
    })))
    expect(peak).toBe(3)
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('releases its slot when the call throws', async () => {
    const l = new Limiter(1)
    await expect(l.run(async () => { throw new Error('x') })).rejects.toThrow('x')
    expect(await l.run(async () => 7)).toBe(7)
  })
})

describe('a run pipelines its segments (D82)', () => {
  it('writes the next segment while the one before it is admitted, and admits in sequence even when a later write finishes first', async () => {
    const s = await sealed(4)
    const ops: Op[] = []
    // The FIRST segment's PUTs are slow: the second's finish first.
    const e = instrumented(NONE, ops, performance.now(), (op, args) => (op === 'r2.put' && /-1-1-[0-9a-f]{8}\.parquet$/.test(String(args[0])) ? 150 : 0))
    const r = await flushTenant(e, engine, s.tenant, s.shardName)
    expect(r).toMatchObject({ status: 'ok', segments: [1, 2, 3, 4].map((seqLo) => ({ seqLo, outcome: 'admitted' })) })
    const adds = ops.filter((o) => o.op === 'ledger.addUnit')
    expect(adds.map((o) => o.arg)).toEqual(['seqLo=1', 'seqLo=2', 'seqLo=3', 'seqLo=4'])
    // Segment 2's objects were written before segment 1 was admitted: the overlap.
    const put2 = ops.find((o) => o.op === 'r2.put' && /-2-2-[0-9a-f]{8}\.parquet$/.test(o.arg ?? ''))!
    expect(put2.start).toBeLessThan(adds[0]!.start)
    // Never more than `pipeline` segments ahead: segment 3's PUTs start only once segment 1 is admitted.
    const put3 = ops.find((o) => o.op === 'r2.put' && /-3-3-[0-9a-f]{8}\.parquet$/.test(o.arg ?? ''))!
    expect(put3.start).toBeGreaterThanOrEqual(adds[0]!.start)
    expect((await ledgerStub(s.tenant).plan({ table: 'metric_samples', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })).watermarks).toEqual([{ shard: s.shardName, incarnation: r.segments[0]!.incarnation, seq: 4 }])
  })

  it('with pipeline 1 it writes one segment at a time, as before D82', async () => {
    const s = await sealed(3)
    const ops: Op[] = []
    const r = await flushTenant(instrumented(NONE, ops, performance.now()), engine, s.tenant, s.shardName, { pipeline: 1 })
    expect(r.status).toBe('ok')
    const add1 = ops.find((o) => o.op === 'ledger.addUnit')!
    const put2 = ops.find((o) => o.op === 'r2.put' && /-2-2-[0-9a-f]{8}\.parquet$/.test(o.arg ?? ''))!
    expect(put2.start).toBeGreaterThan(add1.start)
  })
})

describe('a run waits for the ledger\'s log (D82)', () => {
  // The suite's ledgers drain only when asked (vitest.config.ts): a drain is started by hand.
  it('tells the shard `recorded` in the same run once the log reaches its last unit', async () => {
    const s = await sealed(2)
    setTimeout(() => void ledgerStub(s.tenant).drain(), 300)
    const r = await flushTenant(env, engine, s.tenant, s.shardName, { logWaitMs: 5000, logPollMs: 50 })
    expect(r).toMatchObject({ status: 'ok', awaitingLog: false, recordedThrough: 2, loggedThrough: 2 })
  })

  it('waits no longer than `logWaitMs`, and then leaves it to a retry as before', async () => {
    const s = await sealed(1)
    const t = Date.now()
    const r = await flushTenant(env, engine, s.tenant, s.shardName, { logWaitMs: 400, logPollMs: 50 })
    const waited = Date.now() - t
    expect(r).toMatchObject({ status: 'ok', awaitingLog: true, recordedThrough: 0 })
    expect(waited).toBeGreaterThanOrEqual(400)
    expect(waited).toBeLessThan(3000)
  })

  it('stops waiting once the log has not moved for `logStallMs` (review of D82, m-4): a stalled log does not hold a run slot for the whole wait', async () => {
    const s = await sealed(1)
    const t = Date.now()
    const r = await flushTenant(env, engine, s.tenant, s.shardName, { logWaitMs: 10_000, logPollMs: 50, logStallMs: 400 })
    const waited = Date.now() - t
    expect(r).toMatchObject({ status: 'ok', awaitingLog: true, recordedThrough: 0 })
    expect(waited).toBeGreaterThanOrEqual(400)
    expect(waited).toBeLessThan(3000)
  })

  it('Y5 (re-check of D82): the stall clock restarts whenever the log moves, so a log advancing every second is waited for to its end', async () => {
    const s = await sealed(3)
    // The ledger's logged watermark as seen by the run: one more segment each second from the
    // run's first look (and never past what the ledger has really logged, drained on each look).
    let first = 0
    const real = env.LEDGER
    const ledger = {
      idFromName: (n: string) => real.idFromName(n),
      get: (id: DurableObjectId) => {
        const stub = real.get(id) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
        return new Proxy(stub, {
          get: (t, p: string) =>
            p !== 'loggedWatermarks'
              ? (...a: unknown[]) => t[p]!(...a)
              : async () => {
                  first ||= Date.now()
                  const k = 1 + Math.floor((Date.now() - first) / 1000)
                  await t.drain!() // the test ledger logs only when asked
                  const marks = (await t[p]!()) as { shard: string; incarnation: number; seq: number }[]
                  return marks.map((m) => ({ ...m, seq: Math.min(m.seq, k) }))
                },
        })
      },
    } as unknown as typeof real
    const t = Date.now()
    const r = await flushTenant({ ...env, LEDGER: ledger }, engine, s.tenant, s.shardName, { logWaitMs: 4000, logPollMs: 100, logStallMs: 1500 })
    // Not `awaitingLog`: the wait ended because the log arrived, not at a stall or at `logWaitMs`. How long the whole run took says nothing
    // more: it has the encoding and the writes in it, and took 5.75 s once on a slow runner.
    expect(r).toMatchObject({ status: 'ok', awaitingLog: false, recordedThrough: 3 })
    expect(Date.now() - t).toBeGreaterThanOrEqual(1900) // longer than one stall
  })

  it('does not wait at all by default (a direct caller is answered at once)', async () => {
    const s = await sealed(1)
    const t = Date.now()
    const r = await flushTenant(env, engine, s.tenant, s.shardName)
    expect(r).toMatchObject({ status: 'ok', awaitingLog: true })
    expect(Date.now() - t).toBeLessThan(2000)
  })
})

describe('the consumer runs a batch\'s streams at once (D82)', () => {
  it('at most `maxConcurrentRuns` at a time, every group acknowledged by its own outcome, outcomes in batch order', async () => {
    let active = 0
    let peak = 0
    const flush = async (tenant: string, shard: string): Promise<FlushResult> => {
      peak = Math.max(peak, ++active)
      await sleep(30)
      active--
      return { status: shard.endsWith('/bad') ? 'error' : 'ok', reason: shard.endsWith('/bad') ? 'gap' : undefined, tenant, shard, segments: [], loggedThrough: 0, recordedThrough: 0, awaitingLog: false, remaining: 0, changed: false } as FlushResult
    }
    const groups = ['a/0', 'a/1', 'b/0', 'b/bad', 'c/0', 'c/1', 'd/0'].map((shard) => ({ tenant: `t-${shard[0]}`, shard }))
    const { batch, acked, retried } = batchOf(groups)
    const out = await consumeFlushBatch(batch, env, engine, { flush, maxConcurrentRuns: 3 })
    expect(peak).toBe(3)
    expect(out.map((o) => o.shard)).toEqual(groups.map((g) => g.shard))
    expect(retried).toEqual(['b/bad'])
    expect(acked.sort()).toEqual(groups.map((g) => g.shard).filter((x) => x !== 'b/bad').sort())
    peak = 0
    await consumeFlushBatch(batchOf(groups).batch, env, engine, { flush, maxConcurrentRuns: 1 })
    expect(peak).toBe(1)
  })

  it('every R2 request of the invocation shares one limit of six, however many runs and files', async () => {
    // Three streams, each two segments of samples over 5 days: 10 files a segment.
    const streams = [await sealed(2, 5), await sealed(2, 5), await sealed(2, 5)]
    const ops: Op[] = []
    const e = instrumented({ ...NONE, put: 20 }, ops, performance.now())
    const groups = streams.map((s) => ({ tenant: s.tenant, shard: s.shardName }))
    const { batch } = batchOf(groups)
    const out = await consumeFlushBatch(batch, e, engine, { logWaitMs: 0 })
    expect(out.every((o) => o.result?.status === 'ok' && o.result.segments.length === 2)).toBe(true)
    expect(ops.filter((o) => o.op === 'r2.put')).toHaveLength(60)
    expect(e.peakR2()).toBe(6)
  })

  it('Y6 (re-check of D82): `onFlushed` (the stack\'s KV and Queue calls) holds one of the same six while it runs', async () => {
    // One short stream finishes, and calls `onFlushed`, while two longer ones still keep six PUTs going.
    const streams = [await sealed(1, 5), await sealed(4, 5), await sealed(4, 5)]
    const ops: Op[] = []
    let active = 0
    let peakAll = 0
    const e = instrumented({ ...NONE, put: 20 }, ops, performance.now(), () => {
      peakAll = Math.max(peakAll, e.inFlightR2() + active)
      return 0
    })
    const groups = streams.map((s) => ({ tenant: s.tenant, shard: s.shardName }))
    const { batch } = batchOf(groups)
    let calls = 0
    const out = await consumeFlushBatch(batch, e, engine, {
      logWaitMs: 0,
      onFlushed: async () => {
        calls++
        active++
        for (let i = 0; i < 15; i++) {
          peakAll = Math.max(peakAll, e.inFlightR2() + active)
          await sleep(10)
        }
        active--
      },
    })
    expect(out.every((o) => o.result?.status === 'ok')).toBe(true)
    expect(calls).toBe(3)
    expect(peakAll).toBe(6)
  })
})

describe('the review of D82: duplicate runs and in-flight writes', () => {
  it('m-2: a duplicate run that finds a listed segment already recorded and given up takes it as already admitted, not `segment_incomplete`', async () => {
    const s = await sealed(2)
    // Run B lists both segments and reads the ledger, then its segment reads are slow: run A
    // flushes both meanwhile, the log records them and the shard gives up their payloads.
    const ops: Op[] = []
    const b = flushTenant(instrumented(NONE, ops, performance.now(), (op) => (op === 'shard.readSegment' ? 2000 : 0)), engine, s.tenant, s.shardName)
    await sleep(100)
    const a = await flushTenant(env, engine, s.tenant, s.shardName)
    expect(a).toMatchObject({ status: 'ok', segments: [{ outcome: 'admitted' }, { outcome: 'admitted' }] })
    await ledgerStub(s.tenant).drain()
    await s.shard.configure({ retainRecordedMs: 0 })
    expect(await flushTenant(env, engine, s.tenant, s.shardName)).toMatchObject({ status: 'ok', recordedThrough: 2 })
    await runDurableObjectAlarm(s.shard)
    expect(await s.shard.describe(s.tenant)).toMatchObject({ discardedThrough: 2 })
    const r = await b
    expect(r).toMatchObject({ status: 'ok', segments: [{ seqLo: 1, outcome: 'already_admitted' }, { seqLo: 2, outcome: 'already_admitted' }] })
    expect(ops.filter((o) => o.op === 'ledger.addUnit')).toEqual([])
  })

  it('m-2: a listed segment whose payloads are gone but which is NOT recorded still ends the run `segment_incomplete`', async () => {
    const s = await sealed(1)
    const ops: Op[] = []
    const b = flushTenant(instrumented(NONE, ops, performance.now(), (op) => (op === 'shard.readSegment' ? 500 : 0)), engine, s.tenant, s.shardName)
    await sleep(100)
    // Something no shard does (it discards only what is recorded): the payloads vanish unrecorded.
    await runInDurableObject(s.shard, (_i, state) => {
      state.storage.sql.exec(`UPDATE batch SET payload = NULL WHERE tenant = ?`, s.tenant)
    })
    expect(await b).toMatchObject({ status: 'error', reason: 'segment_incomplete' })
  })

  it('X6: the log wait tells the shard what the log holds, not the run\'s last segment', async () => {
    const s = await sealed(2)
    // The log takes segment 1 (drained right after its admission) and never segment 2.
    const r = await flushTenant(env, engine, s.tenant, s.shardName, {
      logWaitMs: 300,
      logPollMs: 50,
      hooks: {
        afterAddUnit: async (seg) => {
          if (seg.seqLo === 1) await ledgerStub(s.tenant).drain()
        },
      },
    })
    expect(r).toMatchObject({ status: 'ok', awaitingLog: true, loggedThrough: 1, recordedThrough: 1 })
    expect(await s.shard.describe(s.tenant)).toMatchObject({ recordedThrough: 1 })
  })

  it('X5: a run that ends on a failure while a later segment\'s PUTs are in flight returns only once they have settled', async () => {
    const s = await sealed(2)
    const ops: Op[] = []
    let started = 0
    // The second segment's PUTs are slow; the first segment's admission fails (a Stop from the hook).
    const e = instrumented(NONE, ops, performance.now(), (op, args) => {
      if (op !== 'r2.put') return 0
      started++
      return /-2-2-[0-9a-f]{8}\.parquet$/.test(String(args[0])) ? 400 : 0
    })
    const r = await flushTenant(e, engine, s.tenant, s.shardName, {
      hooks: {
        afterPut: (seg) => {
          if (seg.seqLo === 1) throw new Stop('invalid_unit', 'injected')
        },
      },
    })
    expect(r).toMatchObject({ status: 'error', reason: 'invalid_unit' })
    const done = ops.filter((o) => o.op === 'r2.put').length
    expect(started).toBeGreaterThan(1)
    expect(done).toBe(started)
  })
})

