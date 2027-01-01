import { MAX_BATCH_BYTES } from '../../shard/src/shard'
import { HttpError } from './errors'

/**
 * The ceilings contracts/BATCH.md fixes. A deployment may set tighter limits through
 * `INGEST_LIMITS`, never looser ones: a batch that breaks these is not a valid `VZB1` batch.
 * The batch size cap is `MAX_BATCH_BYTES`, the one constant the shard enforces too.
 */
export const CONTRACT = {
  maxLabelsPerSeries: 128,
  maxLabelNameBytes: 1024,
  maxLabelValueBytes: 8192,
  maxBatchBytes: MAX_BATCH_BYTES,
  /** Timestamps are Unix milliseconds in the years 1970 to 9999, so a UTC day is `YYYY-MM-DD`. */
  minTimestampMs: 0,
  maxTimestampMs: 253_402_300_799_999,
} as const

export interface Limits {
  /** Largest request body as received (compressed, if it is compressed). */
  maxBodyBytes: number
  /** Largest request body after decompression. Checked before / while inflating. */
  maxDecompressedBytes: number
  /**
   * Largest decoded request: the series table (metrics), or the entries and rows (spans,
   * logs), counted as they are built. A resource is copied into every series or entry it
   * has, so a small body can decode into far more than itself (edge/README.md, "Memory per
   * request").
   */
  maxDecodedBytes: number
  /**
   * Label bytes read to find the series of an OTLP metrics request's points: a resource's labels are
   * read for every series under it, and for a point whose series is not found by its own attributes, so this
   * and not the body's size bounds the time they take (contracts/BATCH.md, "Decode limits").
   */
  maxLabelBytes: number
  /**
   * What the batches of one request take together. Each repeats the labels, or the resource, of the
   * rows it holds, so this is not bounded by `maxDecodedBytes` (contracts/BATCH.md, "Decode limits").
   */
  maxAppendBytes: number
  /** Structural characters (`{ [ , :`) of a JSON body, counted before it is parsed. */
  maxJsonTokens: number
  /** Distinct series in one request. */
  maxSeries: number
  /** Samples (rows) in one request. */
  maxSamples: number
  maxLabelsPerSeries: number
  /** UTF-8 bytes. At most the contract's 1,024 (names) and 8,192 (values). */
  maxLabelNameBytes: number
  maxLabelValueBytes: number
  /** Accept window: a sample may be this much older than now … */
  acceptBackMs: number
  /** … or this much newer. */
  acceptAheadMs: number
  /**
   * One request is split into batches no larger than this per slot. Never above
   * `MAX_BATCH_BYTES` (1 MiB, contracts/BATCH.md): the shard answers `too_large` beyond it.
   */
  maxBatchBytes: number
  /** Spans in one request (OTLP traces). */
  maxSpans: number
  /** Log records in one request (OTLP logs, Loki push). */
  maxLogRecords: number
  /** Accept window for spans, on their start time. */
  spanAcceptBackMs: number
  spanAcceptAheadMs: number
  /** Accept window for log records, on their timestamp. */
  logAcceptBackMs: number
  logAcceptAheadMs: number
}

export const DEFAULT_LIMITS: Limits = {
  maxBodyBytes: 8 << 20,
  // D71: realistic batches are 0.4 to 7.1 MiB decompressed (edge/README.md, "Memory per request").
  maxDecompressedBytes: 8 << 20,
  maxDecodedBytes: 16 << 20,
  // D108: ordinary points read up to 1.5 times what their series take, those of few series (a summary without
  // quantiles) up to 1.8 times, and 4 MiB more until points are looked for.
  maxLabelBytes: 32 << 20,
  maxAppendBytes: 48 << 20,
  maxJsonTokens: 1 << 20,
  maxSeries: 100_000,
  maxSamples: 500_000,
  maxLabelsPerSeries: CONTRACT.maxLabelsPerSeries,
  maxLabelNameBytes: CONTRACT.maxLabelNameBytes,
  maxLabelValueBytes: CONTRACT.maxLabelValueBytes,
  acceptBackMs: 60 * 60_000,
  acceptAheadMs: 5 * 60_000,
  maxBatchBytes: CONTRACT.maxBatchBytes,
  maxSpans: 200_000,
  maxLogRecords: 200_000,
  spanAcceptBackMs: 24 * 60 * 60_000,
  spanAcceptAheadMs: 5 * 60_000,
  logAcceptBackMs: 24 * 60 * 60_000,
  logAcceptAheadMs: 5 * 60_000,
}

/** One structured metadata value: what every release reads, and the most a row can hold (contracts/BATCH.md, "Longer metadata values"). */
export const METADATA_VALUE_BYTES = { min: 8192, max: 65_535 } as const

/**
 * The longest structured metadata value to store, from `INGEST_LOG_VALUE_BYTES`; unset, 8,192. A
 * var of its own and not a field of `INGEST_LIMITS`: a release that sets it is checked against what
 * the Workers beside it can read (deploy/workers.json, `rollback_floors`). One that is no whole
 * number from 8,192 to 65,535 is not guessed at: refused as an unusable `INGEST_LIMITS` is.
 */
export function metadataValueBytes(raw: string | undefined): number {
  if (raw === undefined || raw === '') return METADATA_VALUE_BYTES.min
  const n = /^\d+$/.test(raw) ? Number(raw) : 0
  if (n < METADATA_VALUE_BYTES.min || n > METADATA_VALUE_BYTES.max) throw new HttpError(503, 'INGEST_LOG_VALUE_BYTES is not usable', { 'Retry-After': '30' })
  return n
}

let cachedRaw: string | undefined
let cached: Limits = DEFAULT_LIMITS

/** Limits = defaults overridden by the `INGEST_LIMITS` JSON variable. */
export function limitsFrom(raw: string | undefined): Limits {
  if (!raw) return DEFAULT_LIMITS
  if (raw === cachedRaw) return cached
  let o: unknown
  try {
    o = JSON.parse(raw)
  } catch {
    // The deployment's fault, not the sender's: a status it retries, so nothing is lost while it is put right.
    throw new HttpError(503, 'INGEST_LIMITS is not valid JSON', { 'Retry-After': '30' })
  }
  const out: Limits = { ...DEFAULT_LIMITS }
  if (o && typeof o === 'object') {
    for (const k of Object.keys(DEFAULT_LIMITS) as (keyof Limits)[]) {
      const v = (o as Record<string, unknown>)[k]
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[k] = Math.floor(v)
    }
  }
  out.maxLabelsPerSeries = Math.min(out.maxLabelsPerSeries, CONTRACT.maxLabelsPerSeries)
  out.maxLabelNameBytes = Math.min(out.maxLabelNameBytes, CONTRACT.maxLabelNameBytes)
  out.maxLabelValueBytes = Math.min(out.maxLabelValueBytes, CONTRACT.maxLabelValueBytes)
  out.maxBatchBytes = Math.min(out.maxBatchBytes, CONTRACT.maxBatchBytes)
  cachedRaw = raw
  cached = out
  return out
}
