import type { EncodedFile, EncodedSignalFile, Engine, SignalFlushEngine } from '../../contracts/engine'
import { isEmptyBatch } from '../../contracts/aside'
import { TENANT_ID, type AddUnitResult, type FileEntry, type FlushUnit, type LedgerTable } from '../../contracts/ledger'
import { type Fault, PlainError, fault } from '../../contracts/say'
import type { Ledger } from '../../ledger/src/ledger'
import type { Segment, Shard } from '../../shard/src/shard'
import { readable } from './aside'
import { dataFileKey, hex } from './keys'

/**
 * Flush: sealed segments of one tenant in one shard become Parquet files that the
 * tenant's ledger lists (design/DESIGN.md §4.3).
 *
 * For each pending segment, in sequence order:
 *
 *   1. shard.readSegment            the segment's batches
 *   2. engine.encodeSegment         one samples file and one series file per UTC day; for a
 *                                   segment of span or log batches (a stream of a derived pool,
 *                                   `{pool}/traces` or `{pool}/logs`: contracts/BATCH.md "Streams
 *                                   per signal"), by the batches' signal byte, engine.encodeSpans
 *                                   (one `spans` file per hour, one `trace_index` file per day) or
 *                                   engine.encodeLogs (one `logs` file per day)
 *   3. PUT each file, If-None-Match the key contains the content hash (contracts/TABLES.md)
 *   4. ledger.addUnit               ALL files of the segment as ONE unit, admitted atomically
 *   5. ledger.loggedWatermarks      how far the ledger's R2 change log has got
 *   6. shard.recorded(logged)       the shard may discard only what the log holds
 *
 * Nothing here keeps state. Every step is a function of the segment, so the whole thing
 * can run twice at once or stop between any two steps and be run again:
 *
 *   - Encoding is deterministic: the same segment gives the same bytes, hence the same
 *     keys. A second PUT is refused by If-None-Match and accepted as done only if the
 *     object that is there has the same size and SHA-256.
 *   - `addUnit` for a range at or below the ledger's watermark answers `ok` and changes
 *     nothing, so a second report of a segment adds no file.
 *   - The shard is told `recorded` with the ledger's LOGGED watermark, never the merely
 *     committed one: a ledger that loses its storage comes back at the logged watermark,
 *     and whatever is above that must still be in the shard to be flushed again.
 *
 * The caller decides when to run this; see the README for what triggers it in production.
 */

/**
 * What flush needs of the engine: `encodeSegment` for metrics and, for the span and log streams
 * (stage 2 of traces and logs), `encodeSpans` and `encodeLogs` (`engine/wasm`, ABI 3). An engine
 * without them refuses those segments (retryably: `unreadable_segment`), never guesses.
 */
export type FlushEngine = Engine & Partial<SignalFlushEngine>

export interface FlushEnv {
  SHARD: DurableObjectNamespace<Shard>
  LEDGER: DurableObjectNamespace<Ledger>
  BUCKET: R2Bucket
  CELL?: string
}

export interface FlushedFile {
  key: string
  table: LedgerTable
  day: string
  bytes: number
  rows: number
  /** `created`: this run wrote the object. `exists`: it was already there with the same size and hash. */
  put: 'created' | 'exists'
}

export interface FlushedSegment {
  incarnation: number
  seqLo: number
  seqHi: number
  /** `admitted`: this run's `addUnit` was answered `ok`. `already_admitted`: the ledger's watermark was already at or past it. */
  outcome: 'admitted' | 'already_admitted'
  files: FlushedFile[]
}

export type FlushFailure =
  /** The ledger called the unit unacceptable. Not retryable without a code or data fix. */
  | 'invalid_unit'
  /**
   * The ledger's state is at its limit (`LEDGER_STATE_MAX_BYTES`), so it takes no new files until
   * merges or retention have made it smaller. The rows stay in the shard and are read from there; the
   * flush is retried, and after its last retry by the sweep.
   */
  | 'ledger_full'
  /** An object exists at a file's key with a different size or hash. */
  | 'object_conflict'
  /** Rows between the ledger's watermark and the shard's first pending segment are in neither. */
  | 'gap'
  /** The ledger's watermark falls inside a segment. */
  | 'overlap'
  /** The ledger has a NEWER incarnation of this stream than the shard reports. */
  | 'stale_incarnation'
  /** The ledger still refused the incarnation after it was registered. */
  | 'incarnation_mismatch'
  /** The shard's stream changed incarnation while this run was in progress (also: a segment listed in one incarnation can no longer be read in it). */
  | 'shard_incarnation_changed'
  /** The shard refused the recorded mark as not contiguous. */
  | 'shard_not_contiguous'
  /** The shard no longer holds every batch of a segment it lists as pending. */
  | 'segment_incomplete'
  /** The ledger kept answering `not_contiguous` after the pending list was re-read. */
  | 'no_progress'
  /**
   * The segment's batches are not all of ONE signal this code flushes (1 metrics, 2 spans,
   * 3 log records), or this engine has no encoder for it. Retried, never filed on a guess: a
   * stream holds one signal (contracts/BATCH.md), so a mixed segment is a bug, and a signal
   * this release does not know was written by a newer one. Added 2026-11-19.
   *
   * Or the engine cannot read some of its batches: `FlushResult.unreadable`. Nothing of the stream from there
   * on reaches files until a release reads them or a person sets them aside (src/aside.ts, D113).
   */
  | 'unreadable_segment'

export interface FlushResult {
  status: 'ok' | 'error'
  tenant: string
  shard: string
  /** Segments handled by this run, in sequence order. */
  segments: FlushedSegment[]
  /** The ledger's logged watermark for this stream when the run ended (0 if none). */
  loggedThrough: number
  /** The shard's recorded mark when the run ended. */
  recordedThrough: number
  /**
   * True if some segment handled here is admitted but not yet recorded in the shard,
   * because the ledger's change log has not caught up. Run again later; nothing is lost.
   */
  awaitingLog: boolean
  /** Sealed segments left for a later run because of `maxSegments`. */
  remaining: number
  /**
   * This run changed something maintenance may care about: it admitted a unit, wrote an
   * object, or saw a segment it handled become recorded. A run that found everything already
   * done (a duplicate delivery) has `changed: false` (review R-11(b)).
   */
  changed: boolean
  /** For `status: 'error'`. */
  reason?: FlushFailure
  detail?: string
  /** With `unreadable_segment`: the sequence numbers of the batches that the engine cannot read, each tried alone. */
  unreadable?: number[]
  /** With it: what a log line may say of the engine's refusal of the segment. */
  fault?: Fault
}

/** Fault-injection points for tests. A hook that throws stands for a crash at that point. */
export interface FlushHooks {
  /** After the pending list was read, before any segment is. */
  afterList?(pending: Segment[]): void | Promise<void>
  afterPut?(segment: Segment, files: FlushedFile[]): void | Promise<void>
  afterAddUnit?(segment: Segment, result: AddUnitResult): void | Promise<void>
  afterRecorded?(segment: Segment): void | Promise<void>
}

export interface FlushOptions {
  /** Stop after this many segments (the rest stay pending). Default 64. */
  maxSegments?: number
  hooks?: FlushHooks
  /**
   * Segments read, encoded and written ahead of the one being admitted (D82). Admission stays in
   * sequence order; this only overlaps one segment's PUTs with the next one's read and encode.
   * Default `PIPELINE_DEPTH` (2: the one being admitted and one more); 1 is the order before D82.
   */
  pipeline?: number
  /**
   * After the last unit, wait up to this long for the ledger's log to reach it, polling
   * `loggedWatermarks` every `logPollMs`, so the shard is told `recorded` in this run instead of
   * a retry's (D82). Default 0 (a caller that asks for a flush gets its answer at once); the
   * queue consumer passes its own (`consumeFlushBatch`, default `LOG_WAIT_MS`).
   */
  logWaitMs?: number
  logPollMs?: number
  /** The log wait stops once the logged watermark has not moved for this long. Default `LOG_STALL_MS`. */
  logStallMs?: number
  /** At most this many R2 requests in flight, shared with whoever else holds it (the consumer's other runs). Default: a limit of six of this run's own. */
  r2?: Limiter
  /**
   * Before reading and writing each segment after the first, re-read the ledger's committed
   * watermark, so a segment a concurrent run of the same stream admitted meanwhile is passed over
   * instead of read, encoded and written again (S19: under
   * load the flush queue runs several invocations of one stream at once, each listing every pending
   * segment, and each segment was written by three or four of them). Default **false**, the order
   * before S19 (the watermark read once per attempt): at the production floor the re-read lowered a
   * tenant's ingest ceiling by 3-18 % in each of three alternated pairs of rounds on Cloudflare (D90,
   * as rewritten after its review), to save R2 writes. It stays an option, for a conditional
   * re-read later.
   */
  recheckAdmitted?: boolean
}

/** See `FlushOptions.pipeline`. */
export const PIPELINE_DEPTH = 2
/** See `FlushOptions.logPollMs`. */
export const LOG_POLL_MS = 250
/**
 * See `FlushOptions.logStallMs`. The ledger logs about 0.2-1 s after a commit (S10: its alarm's
 * wall p50 388 ms, an R2 PUT's p99 962 ms), so a log that has not moved in 1.5 s is not draining.
 */
export const LOG_STALL_MS = 1500

/**
 * A counting semaphore: at most `size` calls of `run` in flight. One invocation has six outbound
 * connections (AGENTS.md); the consumer gives every run of a batch the same one for R2 (D82).
 */
export class Limiter {
  private active = 0
  private readonly waiting: (() => void)[] = []
  constructor(readonly size = 6) {}
  async run<T>(f: () => Promise<T>): Promise<T> {
    if (this.active >= this.size) await new Promise<void>((r) => this.waiting.push(r))
    else this.active++
    try {
      return await f()
    } finally {
      const next = this.waiting.shift()
      if (next) next()
      else this.active--
    }
  }
}

const PARQUET = 'application/vnd.apache.parquet'
/** How often the pending list is re-read after the ledger answers `not_contiguous`. */
const MAX_RESTARTS = 2

/** Its text is made of names and counts of viz. */
export class Stop extends PlainError {
  constructor(
    readonly reason: FlushFailure,
    detail: string,
    readonly unreadable?: number[],
    readonly fault?: Fault,
  ) {
    super(detail)
  }
}

/** Marks "the ledger is behind the segment being reported": re-read both sides and start over. */
class Restart extends Error {}

function sameBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false
  const x = new Uint8Array(a)
  const y = new Uint8Array(b)
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false
  return true
}

/**
 * Write one file under its content-addressed key with `If-None-Match: *`. If an object is
 * already there, it counts as written only when its size and SHA-256 equal this file's.
 * `customMetadata` is written with a new object; an existing one keeps what it has (for a
 * compaction output the key fixes the inputs, so it is the same record).
 */
export async function putFile(bucket: R2Bucket, key: string, bytes: Uint8Array, sha256: ArrayBuffer, customMetadata?: Record<string, string>): Promise<'created' | 'exists'> {
  // `sha256` makes R2 verify the upload and keep the digest with the object.
  const created = await bucket.put(key, bytes, {
    onlyIf: { etagDoesNotMatch: '*' },
    sha256,
    httpMetadata: { contentType: PARQUET },
    ...(customMetadata ? { customMetadata } : {}),
  })
  if (created !== null) return 'created'
  const existing = await bucket.head(key)
  if (existing === null) throw new Error(`flush: ${key} was refused as existing but is not there; run again`)
  if (existing.size !== bytes.byteLength) {
    throw new Stop('object_conflict', `${key} exists with ${existing.size} bytes; this flush produced ${bytes.byteLength}`)
  }
  // Objects this Worker wrote carry their SHA-256. Anything else is read and hashed.
  let stored = existing.checksums.sha256
  if (!stored) {
    const body = await bucket.get(key)
    if (body === null) throw new Error(`flush: ${key} disappeared while it was being compared; run again`)
    stored = await crypto.subtle.digest('SHA-256', await body.arrayBuffer())
  }
  if (!sameBytes(stored, sha256)) throw new Stop('object_conflict', `${key} exists with a different SHA-256`)
  return 'exists'
}

interface Ctx {
  env: FlushEnv
  engine: FlushEngine
  cell: string
  tenant: string
  shardName: string
  shard: DurableObjectStub<Shard>
  ledger: DurableObjectStub<Ledger>
  hooks: FlushHooks
  r2: Limiter
}

/**
 * Steps 1 to 3: read, encode, write. Returns the unit to report and what was written, or null when
 * the shard no longer holds the segment because it is already recorded: another run admitted it,
 * the ledger logged it and the shard gave up its payloads (review of D82, m-2).
 */
async function writeSegment(c: Ctx, seg: Segment): Promise<{ unit: FlushUnit; files: FlushedFile[] } | null> {
  // Bound to the incarnation and range the segment was listed with: after a storage loss the
  // shard may hold another incarnation's batches under the same sequence numbers, which must
  // never be filed under the old name (spec/README.md F12). The shard answers null then.
  const batches = await c.shard.readSegment(c.tenant, seg.seqLo, seg.incarnation, seg.seqHi)
  // A pending segment still has every payload: the shard discards only after `recorded`.
  const complete =
    batches !== null && batches.length === seg.seqHi - seg.seqLo + 1 && batches.every((b, i) => b.seq === seg.seqLo + i)
  if (!complete) {
    const now = await c.shard.describe(c.tenant)
    if (now?.incarnation !== seg.incarnation) throw new Stop('shard_incarnation_changed', `stream ${c.shardName} is now incarnation ${now?.incarnation ?? 'none'}; segment ${seg.seqLo}..${seg.seqHi} was listed in ${seg.incarnation}`)
    // Another run recorded it (its rows are in the ledger's log) and the payloads went since:
    // since D82 a reclaim gives them up as soon as an append needs the room, so a duplicate run
    // meets this routinely. It is already admitted; nothing to write.
    if (now.recordedThrough >= seg.seqHi) return null
    throw new Stop('segment_incomplete', `segment ${seg.seqLo}..${seg.seqHi} is no longer fully held by the shard`)
  }

  let encoded: (EncodedFile | EncodedSignalFile)[]
  try {
    encoded = encode(c, seg, batches.map((b) => b.payload))
  } catch (e) {
    const unreadable = batches.filter((b) => !readable(c.engine, b.payload)).map((b) => b.seq)
    if (unreadable.length === 0) throw e
    throw new Stop('unreadable_segment', `segment ${seg.seqLo}..${seg.seqHi} of ${c.shardName} holds batches the engine cannot read: ${unreadable.join(', ')}`, unreadable, fault(e))
  }
  const entries: FileEntry[] = []
  const puts: Promise<'created' | 'exists'>[] = []
  for (const f of encoded) {
    const digest = await crypto.subtle.digest('SHA-256', f.bytes as Uint8Array<ArrayBuffer>)
    const key = dataFileKey({
      cell: c.cell,
      table: f.table,
      tenant: c.tenant,
      day: f.day,
      level: 0,
      shard: c.shardName,
      incarnation: seg.incarnation,
      seqLo: seg.seqLo,
      seqHi: seg.seqHi,
      sha256Hex: hex(digest),
      ...(f.table === 'spans' ? { hour: (f as EncodedSignalFile).hour ?? -1 } : {}),
    })
    // The files of a segment are independent objects: their PUTs go out together (a PUT
    // costs about the same whatever its size), at most six at a time with everything else
    // this invocation has in flight (`c.r2`).
    puts.push(c.r2.run(() => putFile(c.env.BUCKET, key, f.bytes, digest)))
    entries.push({ table: f.table, day: f.day, key, bytes: f.bytes.byteLength, rows: f.rows, minTs: f.minTs, maxTs: f.maxTs, level: 0, index: f.index })
  }
  const how = await Promise.all(puts)
  const written: FlushedFile[] = entries.map((e, i) => ({ key: e.key, table: e.table, day: e.day, bytes: e.bytes, rows: e.rows, put: how[i]! }))
  // One unit per segment, holding every file of it: samples and series become visible together,
  // as do a segment's spans files and its trace_index files (contracts/TRACES.md, "Object keys").
  // No files: every batch of it was set aside. The unit says so, or the ledger refuses it.
  const unit: FlushUnit = { shard: c.shardName, incarnation: seg.incarnation, seqLo: seg.seqLo, seqHi: seg.seqHi, files: entries, ...(batches.every((b) => isEmptyBatch(b.payload)) ? { empty: true as const } : {}) }
  return { unit, files: written }
}

/** The signal byte of a stored batch (contracts/BATCH.md, offset 4), or null when it has no `VZB1` header. */
export function signalOf(payload: Uint8Array): number | null {
  if (payload.byteLength < 16 || payload[0] !== 0x56 || payload[1] !== 0x5a || payload[2] !== 0x42 || payload[3] !== 0x31) return null
  return payload[4]!
}

/** The engine's encoder for batches of a signal, if it has one. */
export const encodeAs = (engine: FlushEngine, signal: 1 | 2 | 3): ((batches: Uint8Array[]) => (EncodedFile | EncodedSignalFile)[]) | undefined =>
  signal === 1 ? (b) => engine.encodeSegment(b) : signal === 2 ? engine.encodeSpans && ((b) => engine.encodeSpans!(b)) : engine.encodeLogs && ((b) => engine.encodeLogs!(b))

/** Which tables each signal's encoder may produce: anything else is refused before a PUT. */
const SIGNAL_TABLES: Record<1 | 2 | 3, readonly LedgerTable[]> = { 1: ['metric_samples', 'metric_series'], 2: ['spans', 'trace_index'], 3: ['logs'] }

/**
 * Step 2: the segment's files, by the signal of its batches. Every batch of a stream has the
 * same signal (contracts/BATCH.md, "Streams per signal"); a segment that mixes signals, holds
 * one this code does not flush, or meets an engine without the encoder is refused, never
 * encoded as something else.
 */
function encode(c: Ctx, seg: Segment, all: Uint8Array[]): (EncodedFile | EncodedSignalFile)[] {
  // What stands in the place of a batch that was set aside holds nothing to encode.
  const payloads = all.filter((p) => !isEmptyBatch(p))
  if (payloads.length === 0) return []
  const signals = new Set(payloads.map(signalOf))
  const signal = signals.size === 1 ? [...signals][0] : null
  const where = `segment ${seg.seqLo}..${seg.seqHi} of ${c.shardName}`
  if (signal !== 1 && signal !== 2 && signal !== 3) {
    throw new Stop('unreadable_segment', `${where} holds batches of signals ${[...signals].map((x) => x ?? 'none').join(', ')}; a segment is flushed only when all its batches are of one signal (1, 2 or 3)`)
  }
  const encoder = encodeAs(c.engine, signal)
  if (!encoder) throw new Stop('unreadable_segment', `${where} holds signal ${signal} batches and this engine has no encoder for them`)
  const files = encoder(payloads)
  for (const f of files) {
    if (!SIGNAL_TABLES[signal].includes(f.table)) throw new Stop('unreadable_segment', `${where}: the engine produced a ${f.table} file from signal ${signal} batches`)
  }
  return files
}

/** Step 4, with every answer of the ledger handled. Returns how the segment stands. */
async function report(c: Ctx, seg: Segment, unit: FlushUnit): Promise<{ outcome: FlushedSegment['outcome']; result: AddUnitResult }> {
  let result = await c.ledger.addUnit(unit)
  if (result.status === 'incarnation_mismatch') {
    // The ledger knows another incarnation of this stream. A larger number is newer.
    if (result.incarnation > seg.incarnation) {
      throw new Stop('stale_incarnation', `the ledger has incarnation ${result.incarnation} of ${c.shardName}; the shard reported the older ${seg.incarnation}`)
    }
    // The shard was recreated (storage loss): register the new incarnation, then try once more.
    await c.ledger.registerStream({ shard: c.shardName, incarnation: seg.incarnation })
    result = await c.ledger.addUnit(unit)
    if (result.status === 'incarnation_mismatch') {
      throw new Stop('incarnation_mismatch', `the ledger still has incarnation ${result.incarnation} of ${c.shardName} after registering ${seg.incarnation}`)
    }
  }
  switch (result.status) {
    case 'ok':
      return { outcome: 'admitted', result }
    case 'invalid':
      throw new Stop('invalid_unit', result.reason)
    case 'full':
      throw new Stop('ledger_full', `the state of the ledger is ${result.stateBytes} bytes, of ${result.limitBytes} at most`)
    case 'not_contiguous': {
      const w = result.watermark
      // The ledger is already at or past this segment: its rows are in listed files.
      if (w >= seg.seqHi) return { outcome: 'already_admitted', result }
      // The ledger's watermark is inside this segment: no unit of ours can extend it.
      if (w >= seg.seqLo) throw new Stop('overlap', `the ledger's watermark ${w} is inside segment ${seg.seqLo}..${seg.seqHi}`)
      // The ledger is behind (for example it was rebuilt from its log and lost an unlogged
      // unit this run had reported). Re-read the shard's pending list and the ledger's
      // watermark and continue from the segment that extends it.
      throw new Restart()
    }
    default:
      // An answer this code does not know (a newer ledger, `schema_too_new`): fail closed.
      // The exception makes the consumer retry; nothing is taken as admitted.
      throw new Error(`flush: the ledger answered addUnit with ${JSON.stringify((result as { status?: unknown }).status)}; retry`)
  }
}

/** The ledger's committed watermark for this stream, or null if the ledger has not seen the shard. */
export async function committedWatermark(c: Pick<Ctx, 'ledger' | 'shardName'>): Promise<{ incarnation: number; seq: number } | null> {
  // An empty time range: no files come back, only versions and watermarks. The range starts past
  // every timestamp (contracts/ledger.ts: Unix milliseconds for every table), so the ledger's
  // index on (tbl, max_ts) finds no row to read; [1, 0] matched none either but read every live
  // metric_series row to learn it, once per segment since D90 (design/reviews/d90-flush-recheck.md, M-3).
  const plan = await c.ledger.plan({ table: 'metric_series', minTs: Number.MAX_SAFE_INTEGER, maxTs: 0 })
  const w = plan.watermarks.find((x) => x.shard === c.shardName)
  return w ? { incarnation: w.incarnation, seq: w.seq } : null
}

/**
 * Tell the shard what the ledger's log holds of this stream (steps 5 and 6): `recorded` with the
 * LOGGED watermark, never the committed one. Returns that watermark (0: none yet).
 */
async function recordLogged(c: Ctx, incarnation: number, known?: number): Promise<number> {
  const logged = known ?? (await loggedWatermark(c, incarnation))
  if (logged > 0) {
    const r = await c.shard.recorded(c.tenant, incarnation, logged)
    if (r.status === 'incarnation_mismatch') throw new Stop('shard_incarnation_changed', `stream ${c.shardName} is now incarnation ${r.incarnation}`)
    if (r.status === 'not_contiguous') {
      throw new Stop('shard_not_contiguous', `the shard refused recorded(${logged}); it has recorded through ${r.recordedThrough}`)
    }
    // Fail closed on an answer this code does not know: never take it for "recorded".
    if (r.status !== 'ok') throw new Error(`flush: the shard answered recorded with ${JSON.stringify((r as { status?: unknown }).status)}; retry`)
  }
  return logged
}

async function loggedWatermark(c: Ctx, incarnation: number): Promise<number> {
  const w = (await c.ledger.loggedWatermarks()).find((x) => x.shard === c.shardName)
  // A mark of another incarnation says nothing about this stream.
  return w && w.incarnation === incarnation ? w.seq : 0
}

export async function flushTenant(env: FlushEnv, engine: FlushEngine, tenant: string, shardName: string, opts: FlushOptions = {}): Promise<FlushResult> {
  if (!TENANT_ID.test(tenant)) throw new Error('flush: tenant id must match [A-Za-z0-9_-]{1,64}')
  if (typeof shardName !== 'string' || shardName === '') throw new Error('flush: shard name must be a non-empty string')
  const c: Ctx = {
    env,
    engine,
    cell: env.CELL || 'cell-0',
    tenant,
    shardName,
    shard: env.SHARD.get(env.SHARD.idFromName(shardName)),
    ledger: env.LEDGER.get(env.LEDGER.idFromName(tenant)),
    hooks: opts.hooks ?? {},
    r2: opts.r2 ?? new Limiter(6),
  }
  const depth = Math.max(1, Math.floor(opts.pipeline ?? PIPELINE_DEPTH))
  const maxSegments = opts.maxSegments ?? 64
  const handled = new Map<number, FlushedSegment>()
  const out: FlushResult = { status: 'ok', tenant, shard: shardName, segments: [], loggedThrough: 0, recordedThrough: 0, awaitingLog: false, remaining: 0, changed: false }
  let incarnation: number | null = null

  try {
    for (let restarts = 0; ; restarts++) {
      try {
        const pending = await c.shard.pendingSegments(tenant)
        await c.hooks.afterList?.(pending)
        out.remaining = 0
        if (pending.length === 0) break
        if (incarnation !== null && pending[0]!.incarnation !== incarnation) {
          throw new Stop('shard_incarnation_changed', `stream ${shardName} changed incarnation during the run`)
        }
        incarnation = pending[0]!.incarnation
        let committed = await committedWatermark(c)

        // The first segment the ledger does not have must start right after its watermark.
        // (A ledger that knows an older incarnation, or none, starts this one at 1.)
        const next = committed && committed.incarnation === incarnation ? committed.seq + 1 : 1
        const first = pending.find((seg) => seg.seqHi >= next)
        if (first && first.seqLo > next && !(committed && committed.incarnation > incarnation)) {
          throw new Stop('gap', `the ledger's next sequence for ${shardName} is ${next}, the shard's first pending segment starts at ${first.seqLo}`)
        }

        const todo = pending.slice(0, maxSegments)
        if (pending.length > maxSegments) out.remaining = pending.length - maxSegments
        const isAdmitted = (seg: Segment) => committed !== null && committed.incarnation === seg.incarnation && seg.seqHi <= committed.seq
        // S19, when `recheckAdmitted` (off by default, D90): before each segment after the first,
        // the watermark is read again, so a run behind a
        // concurrent one passes over what that run admitted meanwhile. This only saves work: a
        // segment is passed over only if `isAdmitted` (same incarnation, at or below the
        // watermark); anything else is still written and replayed through `report`, which meets a
        // ledger that went back (rebuilt from its log) with not_contiguous, as before.
        const recheck = opts.recheckAdmitted ?? false
        // D82: up to `depth` segments are read, encoded and written at once; each is admitted
        // only after every one before it, as before. A segment's PUTs overlap the next one's read
        // and encode. Whatever is still in flight when this attempt ends is awaited (settled)
        // before the run goes on: a PUT left running could otherwise race the next attempt's.
        const writes: (Promise<{ unit: FlushUnit; files: FlushedFile[] } | null> | undefined)[] = []
        const startWrite = (j: number) => {
          const seg = todo[j]
          if (seg === undefined || writes[j] !== undefined || isAdmitted(seg)) return
          const w = writeSegment(c, seg)
          w.catch(() => undefined)
          writes[j] = w
        }
        try {
          for (const [i, seg] of todo.entries()) {
            // One ledger call a segment (about 30 ms; a segment takes about 600 ms to write).
            if (recheck && i > 0 && !isAdmitted(seg)) committed = await committedWatermark(c)
            for (let j = i; j < i + depth; j++) startWrite(j)
            let entry: FlushedSegment
            if (isAdmitted(seg)) {
              // Already admitted by an earlier or concurrent run: nothing to encode or write.
              entry = handled.get(seg.seqLo) ?? { incarnation: seg.incarnation, seqLo: seg.seqLo, seqHi: seg.seqHi, outcome: 'already_admitted', files: [] }
            } else {
              const written = await writes[i]!
              if (written === null) entry = { incarnation: seg.incarnation, seqLo: seg.seqLo, seqHi: seg.seqHi, outcome: 'already_admitted', files: [] }
              else {
                const { unit, files } = written
                await c.hooks.afterPut?.(seg, files)
                const { outcome, result } = await report(c, seg, unit)
                await c.hooks.afterAddUnit?.(seg, result)
                entry = { incarnation: seg.incarnation, seqLo: seg.seqLo, seqHi: seg.seqHi, outcome, files }
              }
            }
            handled.set(seg.seqLo, entry)
            // Steps 5 and 6. The LOGGED watermark: what survives the loss of the ledger's storage.
            await recordLogged(c, seg.incarnation)
            await c.hooks.afterRecorded?.(seg)
          }
        } finally {
          await Promise.allSettled(writes.filter((w) => w !== undefined))
        }
        // D82: the ledger logs about 0.2-1 s after a commit. Wait for it (bounded), so the shard
        // frees this run's segments now rather than on a retry seconds later.
        // A log that has not moved for `logStallMs` is not draining (an R2 outage, a ledger busy
        // elsewhere): the run stops waiting and ends `awaiting_log`, as before D82, instead of
        // holding one of the batch's run slots for the whole wait (review of D82, m-4).
        const last = todo.at(-1)
        if (last && (opts.logWaitMs ?? 0) > 0) {
          const until = Date.now() + opts.logWaitMs!
          const stallMs = opts.logStallMs ?? LOG_STALL_MS
          let logged = await loggedWatermark(c, last.incarnation)
          let movedAt = Date.now()
          while (logged < last.seqHi && Date.now() < until && Date.now() - movedAt < stallMs) {
            await new Promise((r) => setTimeout(r, Math.max(1, opts.logPollMs ?? LOG_POLL_MS)))
            const now = await loggedWatermark(c, last.incarnation)
            if (now > logged) movedAt = Date.now()
            logged = now
          }
          if (logged > 0) await recordLogged(c, last.incarnation, logged)
        }
        break
      } catch (e) {
        if (!(e instanceof Restart)) throw e
        if (restarts >= MAX_RESTARTS) throw new Stop('no_progress', 'the ledger kept answering not_contiguous after the pending list was re-read')
        // A segment the ledger no longer has is not "handled": it will be reported again.
        handled.clear()
      }
    }
  } catch (e) {
    if (!(e instanceof Stop)) throw e
    out.status = 'error'
    out.reason = e.reason
    if (e.unreadable) out.unreadable = e.unreadable
    if (e.fault) out.fault = e.fault
    out.detail = e.message
  }

  out.segments = [...handled.values()].sort((a, b) => a.seqLo - b.seqLo)
  const state = await c.shard.describe(tenant)
  out.recordedThrough = state?.recordedThrough ?? 0
  if (state) out.loggedThrough = await loggedWatermark(c, state.incarnation)
  out.awaitingLog = out.segments.some((s) => s.incarnation === state?.incarnation && s.seqHi > out.recordedThrough)
  // Every segment handled here was pending (unrecorded) when this run read the list; one that
  // is recorded now became so during the run.
  out.changed = out.segments.some(
    (s) => s.outcome === 'admitted' || s.files.some((f) => f.put === 'created') || (s.incarnation === state?.incarnation && s.seqHi <= out.recordedThrough),
  )
  return out
}
