/**
 * Which signal a shard holds, the shard's signal filter, and the check that a tail read got only
 * its own signal.
 *
 * Spans and log records are appended to shards of their own (contracts/BATCH.md "Streams per
 * signal", D57): for a tenant whose pool is `{pool}`, `{pool}/traces/{slot}` and
 * `{pool}/logs/{slot}`. Each of those streams is registered with the tenant's ledger, so a
 * plan's watermarks name them next to the metric streams. A metrics tail read sent to one of
 * them would fail (the shard's filter throws on a batch that is not signal 1), and an
 * unfiltered one (a shard of the previous release) would hand span bytes to the metrics
 * engine. So every read asks only its signal's shards, by name, and every batch it gets back
 * is checked by its header: a batch of another signal refuses the query (503), it is never
 * read as the wrong signal and never dropped.
 *
 * The shard's tail filter takes a signal since 2026-11-19 (`signals`, sent below); shards of an
 * earlier release ignore it, so the name still chooses, and the header check is what keeps a
 * wrong choice or an older shard from becoming a wrong answer.
 */
import type { Watermark } from '../../contracts/ledger'
import { poolMap, signalMap } from '../../edge/src/route'
import { shardName, tenantSlots } from '../../shard/src/pool'
import type { Env } from './config'

export type Signal = 'metrics' | 'traces' | 'logs'

const DERIVED = /^.+\/(traces|logs)\/\d+$/

/**
 * The signal of a shard by its name: `…/traces/{slot}` holds spans, `…/logs/{slot}` log
 * records, anything else metrics. A metric pool whose own name ends in `/traces` or `/logs`
 * would be misnamed here (edge allows such a base pool today: "Needed changes elsewhere");
 * the header check then refuses the read instead of misreading it.
 */
export function signalOfShard(name: string): Signal {
  const m = DERIVED.exec(name)
  return m ? (m[1] as Signal) : 'metrics'
}

/**
 * The longest structured metadata value of a log batch that a tail read decodes: what the engine
 * query is built with reads (contracts/BATCH.md, "Longer metadata values"). One longer value fails
 * every query over that shard's tail, so `edge` may write none before every query Worker that could
 * run reads them: this export is the evidence of the floor `log-metadata-values`
 * (deploy/workers.json), and test/signals.test.ts holds it against the engine.
 */
export const LOG_METADATA_VALUE_BYTES = 65_535

const SIGNAL_BYTE: Record<Signal, 1 | 2 | 3> = { metrics: 1, traces: 2, logs: 3 }

/** A tail batch's signal byte (contracts/BATCH.md: offset 4), or null when it is no `VZB1` batch. */
export function batchSignal(payload: Uint8Array): number | null {
  if (payload.byteLength < 16 || payload[0] !== 0x56 || payload[1] !== 0x5a || payload[2] !== 0x42 || payload[3] !== 0x31) return null
  return payload[4]!
}

/** Thrown when a shard answered a read for one signal with a batch of another. Retryable (503): nothing was misread. */
export class WrongSignal extends Error {
  constructor(
    readonly shard: string,
    readonly got: number | null,
    readonly want: number,
  ) {
    super(`shard ${shard} answered a tail read for signal ${want} with a batch of signal ${got ?? 'unknown'}; the query was refused rather than read as the wrong signal`)
  }
}

export function checkSignal(shard: string, payload: Uint8Array, want: 1 | 2 | 3): void {
  const got = batchSignal(payload)
  if (got !== want) throw new WrongSignal(shard, got, want)
}

export const signalByte = (s: Signal): 1 | 2 | 3 => SIGNAL_BYTE[s]

/**
 * The shard's own signal filter (`shard/src/tail.ts` `TailFilter.signals`, added 2026-11-19 by
 * the write side): `signals: [n]` in `TailReadOptions` keeps only batches of signal `n`; a batch
 * of another signal is passed over, never an error. On: a metrics read that meets a span or log
 * shard gets nothing from it, and a span or log read gets its batches whole. A shard of an
 * earlier release ignores the field (its `compileFilter` reads named fields only) and answers
 * as before, which is why the shards are still chosen by name and every batch is still checked
 * by its header. A test turns it off to run as before the shard had it.
 */
export const shardSignalFilter = { enabled: true }

/** `filter` with the signal field when the shard's filter has it. */
export function withSignal<F extends object>(filter: F, signal: 1 | 2 | 3): F {
  return shardSignalFilter.enabled ? { ...filter, signals: [signal] } : filter
}

/**
 * The shards a span or log read asks: the signal's pool slots the tenant may write to now
 * (`{pool}/{signal}/{slot}`), and every shard of that signal the ledger has a watermark for
 * (a stream on a shard that left the map is still read). In name order.
 */
export async function signalShards(env: Env, tenant: string, signal: 'traces' | 'logs', watermarks: Watermark[]): Promise<string[]> {
  const map = signalMap(await poolMap(env, tenant), signal)
  const names = new Set(tenantSlots(map, tenant).map((slot) => shardName(map, slot)))
  for (const w of watermarks) if (signalOfShard(w.shard) === signal) names.add(w.shard)
  return [...names].sort()
}
