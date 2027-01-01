/**
 * A batch that is set aside (design/DECISIONS.md D113, point 14; BATCH.md, "A batch that cannot be read").
 *
 * A shard's batch that no release can read holds up everything behind it: flush files a stream in
 * order, and a read of the stream is refused rather than answered without it. Setting it aside puts its
 * bytes in R2 as they are, and an empty batch in its place, so that the sequence has no hole.
 */
import { TENANT_ID } from './ledger'

/** Version of the object in R2: its key, its body (the batch's bytes, unchanged) and its custom metadata (`AsideMeta`). */
export const ASIDE_VERSION = 1

/** Custom metadata, all strings: which batch it was, how many rows it was sent with, and when the shard acknowledged it (ISO). */
export interface AsideMeta {
  v: string
  shard: string
  incarnation: string
  seq: string
  rows: string
  received: string
}

export const asidePrefix = (cell: string, tenant: string): string => {
  if (!TENANT_ID.test(tenant)) throw new Error('aside: not a tenant id')
  return `${cell}/set-aside/tenant=${tenant}/`
}

/** Every object of one batch: there is one, unless the batch changed between two attempts. */
export const asideBatchPrefix = (cell: string, tenant: string, shard: string, incarnation: number, seq: number): string =>
  `${asidePrefix(cell, tenant)}${shard.replaceAll('/', '_')}-${incarnation}-${seq}-`

export const asideKey = (cell: string, tenant: string, shard: string, incarnation: number, seq: number, sha256Hex: string): string =>
  `${asideBatchPrefix(cell, tenant, shard, incarnation, seq)}${sha256Hex.slice(0, 8)}.vzb1`

/** The size of a signal's batch without rows: the header, and for spans and logs one offset, 0, of each variable column with its padding. */
const EMPTY_BYTES = { 1: 16, 2: 64, 3: 40 } as const

/** The batch of a signal (BATCH.md) that holds nothing. */
export function emptyBatch(signal: 1 | 2 | 3): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(EMPTY_BYTES[signal])
  b.set([0x56, 0x5a, 0x42, 0x31, signal])
  return b
}

/** Whether `b` is that, byte for byte: a damaged batch is never taken for one. */
export const isEmptyBatch = (b: Uint8Array): boolean =>
  b[0] === 0x56 && b[1] === 0x5a && b[2] === 0x42 && b[3] === 0x31 && (b[4] === 1 || b[4] === 2 || b[4] === 3) && b.byteLength === EMPTY_BYTES[b[4]] && b.subarray(5).every((x) => x === 0)
