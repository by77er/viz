import { ASIDE_VERSION, type AsideMeta, asideBatchPrefix, asideKey, isEmptyBatch } from '../../contracts/aside'
import { TENANT_ID } from '../../contracts/ledger'
import { iso } from '../../contracts/say'
import { EngineError } from '../../engine/wasm/js/index'
import { type FlushEngine, type FlushEnv, committedWatermark, encodeAs, signalOf } from './flush'
import { hex } from './keys'

/**
 * Whether this engine reads the batch, tried by encoding it alone. Costs what the flush of it does. Only what the
 * engine itself refuses (`EngineError`) cannot be read: an engine that fails in any other way has said nothing of
 * the batch, and its exception goes through.
 */
export function readable(engine: FlushEngine, payload: Uint8Array): boolean {
  if (isEmptyBatch(payload)) return true
  const signal = signalOf(payload)
  if (signal !== 1 && signal !== 2 && signal !== 3) return false
  const encoder = encodeAs(engine, signal)
  // No encoder for its signal: that says nothing of the batch.
  if (!encoder) return true
  try {
    encoder([payload])
    return true
  } catch (e) {
    if (!(e instanceof EngineError)) throw e
    return false
  }
}

export type SetAsideResult =
  /** Its bytes are at `key` and the stream goes on without it. `rows` is how many were acknowledged and are lost to every answer. */
  | { status: 'ok'; key: string; rows: number; bytes: number; received: string }
  /** An earlier call did it. */
  | { status: 'already'; key: string }
  /** The engine reads this batch: nothing is wrong with it, and nothing was changed. */
  | { status: 'readable' }
  /** Of a batch format newer than `VZB1`: a release that reads it is needed, not this. Nothing was changed. */
  | { status: 'newer_format' }
  /** The stream is another incarnation than the one named (0: there is none). */
  | { status: 'incarnation_mismatch'; incarnation: number }
  /** No such batch, or its rows are in files, the ledger's log told of them or not yet. */
  | { status: 'not_held' }
  /** The shard holds other bytes than it gave a moment ago. Nothing was changed; look again. */
  | { status: 'changed' }

/**
 * Set one batch aside that cannot be read, so that its stream goes on: its bytes go to R2 as they are, then
 * the shard puts an empty batch in its place, and says what is lost. Only ever asked for by a person: a
 * batch may be unreadable for a release that is being rolled back. What can be read is refused, and so is
 * what the ledger has: the shard learns of that only once it is logged. An engine, a ledger or an R2 that fails
 * rejects the call, and nothing was changed. It may stop anywhere and be called again; nothing leaves the shard before it is in R2.
 */
export async function setAside(env: FlushEnv, engine: FlushEngine, tenant: string, shardName: string, incarnation: number, seq: number): Promise<SetAsideResult> {
  if (!TENANT_ID.test(tenant)) throw new Error('flush: tenant id must match [A-Za-z0-9_-]{1,64}')
  if (!Number.isSafeInteger(seq) || seq < 1) throw new Error('flush: a sequence number is a positive integer')
  const cell = env.CELL || 'cell-0'
  const shard = env.SHARD.get(env.SHARD.idFromName(shardName))
  const held = await shard.heldBatch(tenant, incarnation, seq)
  if (held.status === 'incarnation_mismatch') return held
  if (held.status === 'not_held' || isEmptyBatch(held.payload)) {
    const done = (await env.BUCKET.list({ prefix: asideBatchPrefix(cell, tenant, shardName, incarnation, seq), limit: 1 })).objects[0]
    return done ? { status: 'already', key: done.key } : { status: 'not_held' }
  }
  const { payload, rows, at } = held
  if (payload[0] === 0x56 && payload[1] === 0x5a && payload[2] === 0x42 && payload[3]! > 0x31 && payload[3]! <= 0x39) return { status: 'newer_format' }
  if (readable(engine, payload)) return { status: 'readable' }
  const committed = await committedWatermark({ ledger: env.LEDGER.get(env.LEDGER.idFromName(tenant)), shardName })
  // The ledger knows a later incarnation: the shard's storage is older than what is filed, and what became of this batch is not known.
  if (committed && committed.incarnation > incarnation) return { status: 'incarnation_mismatch', incarnation: committed.incarnation }
  if (committed && committed.incarnation === incarnation && seq <= committed.seq) return { status: 'not_held' }
  const digest = await crypto.subtle.digest('SHA-256', payload)
  const sha256 = hex(digest)
  const key = asideKey(cell, tenant, shardName, incarnation, seq, sha256)
  const received = iso(at)
  const customMetadata: AsideMeta = { v: String(ASIDE_VERSION), shard: shardName, incarnation: String(incarnation), seq: String(seq), rows: String(rows), received }
  await env.BUCKET.put(key, payload, { sha256: digest, httpMetadata: { contentType: 'application/octet-stream' }, customMetadata: { ...customMetadata } })
  const r = await shard.setAside(tenant, incarnation, seq, { sha256, key })
  return r.status === 'ok' ? { status: 'ok', key, rows, bytes: payload.byteLength, received } : r
}
