/** Files of every table as the engine writes them, for tests that read them. */
import type { LedgerTable } from '../../contracts/ledger'
import { encodeLogBatch, encodeSpanBatch, id } from '../../engine/wasm/test/signal'
import { encodeBatch } from '../../engine/wasm/test/vzb1'
import { T0 } from '../../flush/test/helpers'
import { engine } from '../src/index'

const NS = 1_000_000n
const f64 = new Float64Array(1)
const bits = (x: number) => ((f64[0] = x), new BigUint64Array(f64.buffer)[0]!)

/** Numbers that repeat from run to run. */
export function random(seed: number) {
  let s = seed
  return () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32
}

const metrics = (series: number, steps: number, value: (id: number, step: number) => number, name = (_: number) => 'm') =>
  engine.encodeSegment([
    encodeBatch(
      Array.from({ length: series }, (_, k) => ({ __name__: name(k), k: `${k}` })),
      Array.from({ length: series * steps }, (_, i) => ({ series: i % series, ts: T0 + Math.floor(i / series) * 1000, bits: bits(value(i % series, Math.floor(i / series))) })),
    ),
  ])
const spans = (count: number, attributes: number) =>
  engine.encodeSpans([
    encodeSpanBatch(
      [{ resourceFp: 1n, resource: [['service.name', { s: 'api' }]] }],
      Array.from({ length: count }, (_, i) => ({ entry: 0, traceId: id(16, 1 + (i >> 2)), spanId: id(8, 1 + i), start: BigInt(T0 + i) * NS, end: BigInt(T0 + i + 5) * NS, name: `op ${i % 7}`, attrs: Array.from({ length: attributes }, (_, k) => [`k${String(k).padStart(3, '0')}`, { s: `v${(i + k) % 9}` }] as [string, { s: string }]) })),
    ),
  ])
const logs = (seed: number, count: number, words: number) => {
  const r = random(seed)
  return engine.encodeLogs([encodeLogBatch([{ labels: { service_name: 'api' } }], Array.from({ length: count }, (_, i) => ({ entry: 0, ts: BigInt(T0 + seed * 100_000 + i) * NS, line: Array.from({ length: words }, () => r().toString(36).slice(2)).join(' ') })))])
}

/** Samples and series of 20 names, each `length` long, 50 samples a name. */
export const longNames = (length: number) => metrics(20, 50, () => 1, (k) => `m${k}`.padEnd(length, 'x')).map((f) => f.bytes) as [Uint8Array, Uint8Array]

/** A file of every table, by name. */
export function everyTable(): Record<string, { table: LedgerTable; bytes: Uint8Array }> {
  const [samples, series] = metrics(300, 200, () => 1)
  const [wide, index] = spans(40, 128)
  const lines = [1, 2, 3].map((s) => logs(s, 400, 200)[0]!)
  return { samples: samples!, series: series!, 'spans with 128 attributes': wide!, trace_index: index!, logs: lines[0]!, 'logs, merged': engine.mergeSignalFiles('logs', lines.map((f) => f.bytes)) }
}
