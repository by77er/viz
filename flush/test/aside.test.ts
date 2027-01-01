/// <reference path="../../engine/wasm/js/wasm.d.ts" />
/**
 * A batch that cannot be read (STO-F6, design/DECISIONS.md D113): it holds up its stream, whose reads are
 * refused and whose later rows do not reach files, until a person sets it aside. Then its bytes are in R2 as they
 * were, one line says what is lost, and everything else of the tenant is answered and filed.
 */
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { asidePrefix, emptyBatch, isEmptyBatch } from '../../contracts/aside'
import { type Line, listen } from '../../contracts/test/listen'
import { encodeLogBatch, encodeSpanBatch, id } from '../../engine/wasm/test/signal'
import { encodeBatch } from '../../engine/wasm/test/vzb1'
import type { Shard } from '../../shard/src/shard'
import { engine, flushTenant, setAside } from '../src/index'
import { type Sample, Sent, T0, append, flushSettled, ledgerStub, listKeys, loseLedgerStorage, read, sha256Hex, shardStub, stream } from './helpers'

const samples = (k: number, n = 3): Sample[] => Array.from({ length: n }, (_, i) => ({ labels: { __name__: 'up', job: `j${k}` }, ts: T0 + k * 60_000 + i * 1_000, value: k * 10 + i }))
const incarnationOf = async (shard: DurableObjectStub<Shard>, tenant: string) => (await shard.describe(tenant))!.incarnation
/** What a fault of the disk would leave: the row is there, its payload is zeros. */
const damage = (shard: DurableObjectStub<Shard>, tenant: string, seq: number, to?: (b: Uint8Array) => Uint8Array) =>
  runInDurableObject(shard, (_i: Shard, state) => {
    const b = new Uint8Array(state.storage.sql.exec(`SELECT payload FROM batch WHERE tenant = ? AND seq = ?`, tenant, seq).one().payload as ArrayBuffer)
    const bad = to ? to(b) : new Uint8Array(b.byteLength)
    state.storage.sql.exec(`UPDATE batch SET payload = ? WHERE tenant = ? AND seq = ?`, bad, tenant, seq)
    return bad
  })
async function heard<T>(f: () => Promise<T>): Promise<{ result: T; lines: Line[] }> {
  const l = listen()
  try {
    return { result: await f(), lines: l.lines }
  } finally {
    l.stop()
  }
}
const asideOf = (tenant: string) => listKeys(asidePrefix(env.CELL, tenant))

describe('a batch that cannot be read', () => {
  it('stops its stream until it is set aside; then all else is answered and filed, its bytes are kept, and the loss is said once', async () => {
    const { tenant, shardName, shard, ledger } = stream('aside')
    const sent = new Sent()
    await append(shard, tenant, samples(1), sent)
    await append(shard, tenant, samples(2, 5))
    await append(shard, tenant, samples(3), sent)
    await shard.seal(tenant)
    await append(shard, tenant, samples(4), sent)
    await shard.seal(tenant)
    const incarnation = await incarnationOf(shard, tenant)
    const bad = await damage(shard, tenant, 2)

    await expect(read(tenant, [shardName])).rejects.toThrow()
    // The flush says which batch it is, and files nothing from there on.
    const stuck = await flushTenant(env, engine, tenant, shardName)
    expect(stuck).toMatchObject({ status: 'error', reason: 'unreadable_segment', unreadable: [2], fault: { error: 'Stop', text: expect.stringContaining('signals') }, segments: [] })
    expect((await ledger.plan({ table: 'metric_samples', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })).files).toEqual([])

    const { result, lines } = await heard(() => setAside(env, engine, tenant, shardName, incarnation, 2))
    expect(result).toMatchObject({ status: 'ok', rows: 5, bytes: bad.byteLength })
    const key = (result as { key: string }).key
    expect(await asideOf(tenant)).toEqual([key])
    const kept = (await env.BUCKET.get(key))!
    expect(new Uint8Array(await kept.arrayBuffer())).toEqual(bad)
    expect(kept.customMetadata).toEqual({ v: '1', shard: shardName, incarnation: String(incarnation), seq: '2', rows: '5', received: (result as { received: string }).received })
    expect(lines).toMatchObject([{ event: 'batch.set_aside', level: 'error', tenant, shard: shardName, incarnation, seq: 2, rows: 5, bytes: bad.byteLength, key }])

    // Answered from the shard, then from files, then after the ledger was rebuilt from its log.
    expect((await read(tenant, [shardName])).canon).toEqual(sent.canon())
    expect(await flushSettled(env, engine, tenant, shardName)).toMatchObject({ status: 'ok', recordedThrough: 4 })
    await loseLedgerStorage(ledger)
    expect((await read(tenant, [shardName], { tailFrom: 'watermark' })).canon).toEqual(sent.canon())

    // Asked again, it says where the bytes are, and says nothing more to the log.
    const again = await heard(() => setAside(env, engine, tenant, shardName, incarnation, 2))
    expect(again).toEqual({ result: { status: 'already', key }, lines: [] })
  })

  it('a segment that held nothing else is filed without a file; a ledger takes such a unit only when it says that it is empty', async () => {
    const { tenant, shardName, shard, ledger } = stream('aside')
    const sent = new Sent()
    await append(shard, tenant, samples(1))
    await shard.seal(tenant)
    await append(shard, tenant, samples(2), sent)
    await shard.seal(tenant)
    const incarnation = await incarnationOf(shard, tenant)
    await damage(shard, tenant, 1)
    expect(await ledger.addUnit({ shard: shardName, incarnation, seqLo: 1, seqHi: 1, files: [] })).toMatchObject({ status: 'invalid' })
    await setAside(env, engine, tenant, shardName, incarnation, 1)
    const r = await flushSettled(env, engine, tenant, shardName)
    expect(r).toMatchObject({ status: 'ok', recordedThrough: 2 })
    expect(r.segments.map((s) => s.files.length)).toEqual([0, 2])
    await loseLedgerStorage(ledger)
    expect((await ledger.loggedWatermarks())[0]).toMatchObject({ incarnation, seq: 2 })
    expect((await read(tenant, [shardName])).canon).toEqual(sent.canon())
  })

  it('a unit that says it is empty and lists a file is refused', async () => {
    const { tenant, shardName, ledger } = stream('aside')
    const file = { table: 'metric_samples' as const, day: '2026-11-18', key: `${env.CELL}/data/metric_samples/tenant=${tenant}/day=2026-11-18/x.parquet`, bytes: 1, rows: 1, minTs: T0, maxTs: T0, level: 0, index: '{}' }
    expect(await ledger.addUnit({ shard: shardName, incarnation: 5, seqLo: 1, seqHi: 1, files: [file], empty: true })).toMatchObject({ status: 'invalid' })
  })

  it('a batch that is not sealed yet can be set aside, and the shard counts its bytes as it does after a restart', async () => {
    const { tenant, shardName, shard } = stream('aside')
    const sent = new Sent()
    await append(shard, tenant, samples(1), sent)
    await append(shard, tenant, samples(2))
    const incarnation = await incarnationOf(shard, tenant)
    await damage(shard, tenant, 2)
    expect(await setAside(env, engine, tenant, shardName, incarnation, 2)).toMatchObject({ status: 'ok' })
    const before = await shard.describe(tenant)
    await evictDurableObject(shard)
    expect(await shard.describe(tenant)).toEqual(before)
    expect((await read(tenant, [shardName])).canon).toEqual(sent.canon())
    const segment = await shard.seal(tenant)
    expect(segment).toMatchObject({ rows: 3, bytes: before!.unsealedBytes })
  })

  it('what nothing is wrong with is refused and left as it was: a readable batch, one of a newer format, one in files, one of another incarnation', async () => {
    const { tenant, shardName, shard } = stream('aside')
    const sent = new Sent()
    await append(shard, tenant, samples(1), sent)
    await append(shard, tenant, samples(2), sent)
    await shard.seal(tenant)
    const incarnation = await incarnationOf(shard, tenant)
    const ask = (seq: number, i = incarnation) => setAside(env, engine, tenant, shardName, i, seq)
    expect(await ask(1)).toEqual({ status: 'readable' })
    expect(await ask(1, incarnation + 1)).toEqual({ status: 'incarnation_mismatch', incarnation })
    expect(await ask(9)).toEqual({ status: 'not_held' })
    await flushSettled(env, engine, tenant, shardName)
    await append(shard, tenant, samples(3))
    await damage(shard, tenant, 1) // its rows are in files, and it is not read again
    expect(await ask(1)).toEqual({ status: 'not_held' })
    await damage(shard, tenant, 3, (b) => Uint8Array.from(b, (x, i) => (i === 3 ? 0x32 : x))) // VZB2
    expect(await ask(3)).toEqual({ status: 'newer_format' })
    expect(await asideOf(tenant)).toEqual([])
    expect((await shard.heldBatch(tenant, incarnation, 3))).toMatchObject({ status: 'ok', rows: 3 })
  })

  it('nothing leaves the shard before its bytes are in R2, and only the bytes that are: a call that stops between the two is made again', async () => {
    const { tenant, shardName, shard } = stream('aside')
    await append(shard, tenant, samples(1))
    const incarnation = await incarnationOf(shard, tenant)
    const bad = await damage(shard, tenant, 1)
    const noPut = { ...env, BUCKET: new Proxy(env.BUCKET, { get: (b, p) => (p === 'put' ? async () => { throw new Error('R2 is down') } : (Reflect.get(b, p) as () => void).bind(b)) }) }
    await expect(setAside(noPut, engine, tenant, shardName, incarnation, 1)).rejects.toThrow('R2 is down')
    expect(await shard.setAside(tenant, incarnation, 1, { sha256: await sha256Hex(new Uint8Array(3)), key: 'k' })).toEqual({ status: 'changed' })
    expect(await shard.heldBatch(tenant, incarnation, 1)).toMatchObject({ status: 'ok', payload: bad })
    expect(await setAside(env, engine, tenant, shardName, incarnation, 1)).toMatchObject({ status: 'ok' })
  })

  it('spans and logs: the empty batch is of the stream\'s signal, and every reader takes it', async () => {
    const ns = BigInt(T0) * 1_000_000n
    const of = {
      traces: (k: number) => encodeSpanBatch([{ resourceFp: 1n, resource: [['service.name', { s: 'a' }]] }], [{ entry: 0, traceId: id(16, k), spanId: id(8, k), start: ns, end: ns + 5n, name: 'n' }]),
      logs: (k: number) => encodeLogBatch([{ labels: { service_name: 'a' } }], [{ entry: 0, ts: ns + BigInt(k), line: 'x' }]),
    }
    for (const [signal, byte] of [['traces', 2], ['logs', 3]] as const) {
      const tenant = stream(signal).tenant
      const shardName = `pool-${tenant}/${signal}/0`
      const shard = shardStub(shardName)
      for (const k of [1, 2]) {
        const payload = of[signal](k)
        expect(await shard.append({ tenant, epoch: 1, fingerprint: await sha256Hex(payload), payload, rows: 1 })).toMatchObject({ status: 'ok' })
      }
      const incarnation = await incarnationOf(shard, tenant)
      await damage(shard, tenant, 1)
      const { lines } = await heard(() => setAside(env, engine, tenant, shardName, incarnation, 1))
      expect(lines, signal).toMatchObject([{ event: 'batch.set_aside', from: '2026-11-18T12:00:00.000Z' }])
      const tail = await shard.tailRead(tenant, incarnation, 0, { signals: [byte], minTs: T0 - 1, maxTs: T0 + 1 }).catch((e: Error) => e)
      const whole = await shard.tailRead(tenant, incarnation, 0)
      expect(tail, signal).not.toBeInstanceOf(Error)
      if (whole.status !== 'ok') throw new Error(whole.status)
      expect(whole.batches.map((b) => [b.rows, b.payload[4], isEmptyBatch(b.payload)]), signal).toEqual([[0, byte, true], [1, byte, false]])
      // The engine's strict decoder takes it beside another batch.
      const encode = signal === 'traces' ? engine.encodeSpans : engine.encodeLogs
      expect(encode.call(engine, whole.batches.map((b) => b.payload)).reduce((n, f) => n + (f.table === 'trace_index' ? 0 : f.rows), 0), signal).toBe(1)
      await shard.seal(tenant)
      expect(await flushSettled(env, engine, tenant, shardName), signal).toMatchObject({ status: 'ok', recordedThrough: 2 })
      expect((await ledgerStub(tenant).plan({ table: signal === 'traces' ? 'spans' : 'logs', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })).files, signal).toHaveLength(1)
    }
    // They are what the encoders make of nothing.
    expect([emptyBatch(1), emptyBatch(2), emptyBatch(3)]).toEqual([encodeBatch([], []), encodeSpanBatch([], []), encodeLogBatch([], [])])
  })
})
