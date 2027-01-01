import { DurableObject } from 'cloudflare:workers'
import { emptyBatch } from '../../contracts/aside'
import { SHARD_NAME, TENANT_ID } from '../../contracts/ledger'
import type { Ledger } from '../../ledger/src/ledger'
import { type Fault, PlainError, fault, iso, say } from '../../contracts/say'
import { type SchemaSpec, type SchemaTooNew, SchemaTooNewError, columnsOf, openSchema, refusalOf } from '../../contracts/schema'
import { SeriesWindow, UnreadableSketch } from './sketch'
import {
  type CompiledFilter, PLAIN_TAIL_SQL, SKIPPED_BY_BOUNDS, TAIL_PAGE_MAX_BYTES, TAIL_READ_VERSION, TAIL_SCAN_MAX_BATCHES, TAIL_SCAN_MAX_BYTES, TIMED_TAIL_SQL, type TailPage, type TailReadOptions,
  UnreadableBatch, batchTimeBounds, compileFilter, decodeCursor, encodeCursor, filterBatch, fnv64,
} from './tail'
export {
  PLAIN_TAIL_SQL, TAIL_PAGE_MAX_BYTES, TAIL_READ_VERSION, TAIL_SCAN_MAX_BATCHES, TAIL_SCAN_MAX_BYTES, TIMED_TAIL_SQL, type TailFilter, type TailPage, type TailReadOptions, splitKeyRange,
} from './tail'

/**
 * A pooled shard: the write-ahead log for several tenants in one Durable Object.
 *
 * The unit of everything is a **stream**: one tenant's log inside this shard, identified
 * by `(shard, tenant, incarnation)`. Sequence numbers, seals, discard marks, quotas and
 * dedup fingerprints all belong to a stream. Nothing in this file reads or writes rows
 * without naming the tenant, and no state is shared between streams except the shard's
 * total byte budget and its in-flight limit.
 *
 * Lifecycle of a batch:  append → (seal) → [flush Worker writes Parquet] → recorded → discard
 *
 *   append    refused at once when the shard is over its in-flight limit (nothing is read or
 *             written for it), and, in registration mode `logged` (D61), when the stream is
 *             new and the tenant's ledger has not yet answered its registration as LOGGED
 *             (`registering`: the registration runs in the background, nothing waits for it);
 *             otherwise it joins the open GROUP, and is answered after the group's single
 *             SQLite transaction has committed (the runtime holds the answer until that write
 *             is durable)
 *   seal      fixes a contiguous range of batches as a segment; the boundary is durable,
 *             and a `{tenant, shard}` message for the flush queue is written with it
 *   recorded  the tenant's ledger has admitted the segment's files AND logged that to R2: the
 *             caller passes the ledger's `loggedWatermarks()`, never `addUnit`'s committed
 *             watermark, which a ledger that loses its storage can lose (spec F8)
 *   discard   payloads are dropped after a short retention; `discarded_through` is the fence
 */

/**
 * Largest payload `append` accepts: 1 MiB (contracts/BATCH.md, "Size"). A shard stores a
 * batch as one SQLite value, and Cloudflare caps a value at 2 MB. `edge` splits at this
 * same constant; nothing else may restate the number.
 */
export const MAX_BATCH_BYTES = 1_048_576

export interface ShardConfig {
  /** `append` answers `too_large` for a payload above this. Default `MAX_BATCH_BYTES`. */
  maxBatchBytes: number
  /** Seal a stream when its unsealed bytes reach this. */
  sealBytes: number
  /** Seal a stream when its oldest unsealed batch is this old. */
  sealAgeMs: number
  /** One tenant may buffer at most this many bytes in this shard. */
  tenantMaxBytes: number
  /** Above this total, tenants over their fair share are refused. */
  shardMaxBytes: number
  /** Keep recorded payloads this long so in-flight queries can still read them, unless an append needs the room (D82). */
  retainRecordedMs: number
  /**
   * An append that needs the room may give up a recorded segment only once it was recorded this
   * long ago (review of D82, M-1): the bound on a query attempt that is never refused while its
   * shard is under write pressure (spec/README.md F5). Younger recorded payloads still count.
   */
  reclaimMinAgeMs: number
  /**
   * Remember fingerprints at least this long, independent of discard, for client retries. They are
   * forgotten a fifteenth of this at a time (`FORGET_GROUPS`), so up to that much later.
   */
  fingerprintTtlMs: number
  /** A seal notification that could not be sent is tried again after this long. */
  notifyRetryMs: number
  /** Active-series window: a series counts while it was seen within the last half to whole window. */
  seriesWindowMs: number
  /** A window bucket is an exact set of ids up to this many, a sketch above (src/sketch.ts). */
  seriesExactMax: number
  /** Series windows changed in memory are written to storage at most this often. */
  seriesPersistMs: number
  /**
   * Early refusal: appends accepted but not yet committed may be at most this many, and
   * carry at most `maxPendingBytes`. Past either, `append` answers `backpressure` with
   * scope `overload` before it reads or writes anything.
   */
  maxInFlight: number
  maxPendingBytes: number
  /** The `Retry-After` of an overload refusal: this, plus up to as much again of jitter. */
  overloadRetryMs: number
  /**
   * Group commit: the first append of an empty group waits this long (0: until the
   * current event has finished) for others to join it; the group is then committed in one
   * transaction. A group is also committed at once when it reaches `maxGroupBytes`.
   */
  groupWindowMs: number
  maxGroupBytes: number
  /** A filtered tail read examines at most this many stored bytes per call; the rest is its next page (D48). */
  tailScanMaxBytes: number
  /** A filtered tail read considers at most this many stored batches per call, skipped ones included (review of D72, M-1). */
  tailScanMaxBatches: number
  /**
   * Registration before writes (D61; spec/README.md "Proposed fixes", R2). `logged`: an append
   * to a stream the tenant's ledger has not yet answered as registered AND logged is refused
   * at once (`backpressure`, scope `registering`) while the registration runs in the
   * background; a stream that already holds acknowledged rows (made by a release before D61,
   * or in `lazy` mode) keeps accepting while it is confirmed. `lazy`: appends as before D61
   * (the ledger first hears of a stream from its first flush). Tail reads that name a lost
   * stream, and `ensureStream`, register in either mode. The Worker var `SHARD_REGISTRATION`
   * (`logged` or `lazy`), when set, overrides this (shard/README.md, "Rollout").
   */
  registration: 'lazy' | 'logged'
  /**
   * `Retry-After` of a `registering` refusal: until a registration is usually done (`registerExpectedMs`), or
   * until this one's ledger is asked again if that is later; at least this, plus up to as much again of jitter.
   * The jitter spreads the ruler's recorded samples, which take milliseconds. Edge tells senders whole seconds,
   * rounded up, so those refused together come back together.
   */
  registerRetryAfterMs: number
  /**
   * How long a registration usually takes on Cloudflare, from a stream's first refusal until the shard
   * knows that it is logged: about 1 s in a ledger that exists, up to 2 s in one that is made for it
   * (measured, spikes/s27-registration/). The first refusals say so, so that a sender that does as it is
   * told is refused once; one told "1 s" came back too early.
   */
  registerExpectedMs: number
  /**
   * When a ledger is asked again about a registration (`askAgain`): after an answer that it is not logged
   * yet, a quarter of the time it has taken so far; after an error, as long as the errors have gone on.
   * At least `registerBackoffMs`, at most `registerBackoffMaxMs`.
   */
  registerBackoffMs: number
  registerBackoffMaxMs: number
  /** One registration call waits at most this long for the ledger (whose start alone may hold it 2 s). */
  registerTimeoutMs: number
  /** The first call for a stream waits at most this long: nothing is known of its ledger yet, and other new streams may wait for the slot. */
  registerFirstTimeoutMs: number
  /**
   * Registration calls in flight at once, per shard, over all tenants. A call to another object takes none of
   * a shard's six outbound connections (measured, spikes/s34-object-calls/), so a queue send or a KV write
   * never waits for one: this bounds what a shard with thousands of new streams starts at the same moment.
   */
  maxRegistrations: number
  /** A stream that has waited this long for its registration to be logged is reported (error log, `stats`; review m-1). */
  registerAlertMs: number
  /**
   * A grant of `reserve` that has not been used up is dropped after this long (D77). Less than
   * `rateWindowMs` (`configure` refuses otherwise): the rate level's rebuild assumes a grant's bytes
   * commit within one window (D85, third re-check m-13).
   */
  reservationTtlMs: number
  /**
   * The burst of the ingest byte rate (D85; contracts/BATCH.md "Ingest byte rate"): a tenant's level,
   * in time, drains one second per second, and a batch is refused while the level is at or above
   * this (in bytes, `bytesPerSecond` x this, the allowance). The level is rebuilt from the batch
   * rows, which the alarm keeps for at least `fingerprintTtlMs` (15 minutes) after they came.
   */
  rateWindowMs: number
}

export const DEFAULT_CONFIG: ShardConfig = {
  maxBatchBytes: MAX_BATCH_BYTES,
  sealBytes: 4 << 20,
  sealAgeMs: 10 * 60_000,
  tenantMaxBytes: 64 << 20,
  shardMaxBytes: 512 << 20,
  retainRecordedMs: 30_000,
  reclaimMinAgeMs: 5_000,
  fingerprintTtlMs: 15 * 60_000,
  notifyRetryMs: 30_000,
  seriesWindowMs: 60 * 60_000,
  seriesExactMax: 4096,
  seriesPersistMs: 60_000,
  maxInFlight: 64,
  maxPendingBytes: 16 << 20,
  overloadRetryMs: 1000,
  groupWindowMs: 0,
  maxGroupBytes: 4 << 20,
  tailScanMaxBytes: TAIL_SCAN_MAX_BYTES,
  tailScanMaxBatches: TAIL_SCAN_MAX_BATCHES,
  registration: 'lazy',
  registerRetryAfterMs: 500,
  registerExpectedMs: 1_500,
  registerBackoffMs: 250,
  registerBackoffMaxMs: 30_000,
  registerTimeoutMs: 5_000,
  registerFirstTimeoutMs: 2_000,
  maxRegistrations: 64,
  registerAlertMs: 60_000,
  reservationTtlMs: 5_000,
  rateWindowMs: 10_000,
}

/**
 * What each field of `ShardConfig` may hold (re-check of D72, r2-m-3). A value outside its rule is
 * never used: `configure` refuses the whole call and changes nothing, and a stored configuration
 * is read with the default in place of any such field (`storedConfig`). Before this the object
 * used whatever it was given, and a `tailScanMaxBatches` that was not a number (`undefined`, `NaN`)
 * made every filtered read answer a complete, empty `ok` over a tail that held rows.
 *
 *   `positive`     a safe integer of at least 1: a size or a count that 0 would make meaningless
 *   `nonNegative`  a safe integer of at least 0: a duration in milliseconds, or a limit whose 0 has
 *                  a meaning tests use and that never answers `ok` for rows it did not return:
 *                  `maxInFlight` and `maxPendingBytes` 0 refuse every append (`overload`,
 *                  retryable); `tailScanMaxBytes` 0 examines nothing per call, so every page says
 *                  there is more (`page.next` is never null while batches remain)
 *   `registration` `lazy` or `logged`
 */
const CONFIG_RULES: { [K in keyof ShardConfig]: 'positive' | 'nonNegative' | 'registration' } = {
  maxBatchBytes: 'positive',
  sealBytes: 'positive',
  sealAgeMs: 'nonNegative',
  tenantMaxBytes: 'positive',
  shardMaxBytes: 'positive',
  retainRecordedMs: 'nonNegative',
  reclaimMinAgeMs: 'nonNegative',
  fingerprintTtlMs: 'nonNegative',
  notifyRetryMs: 'nonNegative',
  seriesWindowMs: 'positive',
  seriesExactMax: 'positive',
  seriesPersistMs: 'nonNegative',
  maxInFlight: 'nonNegative',
  maxPendingBytes: 'nonNegative',
  overloadRetryMs: 'nonNegative',
  groupWindowMs: 'nonNegative',
  maxGroupBytes: 'positive',
  tailScanMaxBytes: 'nonNegative',
  tailScanMaxBatches: 'positive',
  registration: 'registration',
  registerRetryAfterMs: 'nonNegative',
  registerExpectedMs: 'nonNegative',
  registerBackoffMs: 'nonNegative',
  registerBackoffMaxMs: 'nonNegative',
  registerTimeoutMs: 'positive',
  registerFirstTimeoutMs: 'positive',
  maxRegistrations: 'positive',
  registerAlertMs: 'nonNegative',
  reservationTtlMs: 'nonNegative',
  rateWindowMs: 'positive',
}

/** Why `value` may not be the configuration field `key`, or null when it may (`CONFIG_RULES`). */
export function configFault(key: string, value: unknown): string | null {
  if (!Object.hasOwn(CONFIG_RULES, key)) return `${JSON.stringify(key.slice(0, 64))} is not a configuration field`
  const rule = CONFIG_RULES[key as keyof ShardConfig]
  const shown = typeof value === 'number' || value === undefined ? String(value) : (JSON.stringify(value) ?? typeof value).slice(0, 64)
  if (rule === 'registration') return value === 'lazy' || value === 'logged' ? null : `registration must be 'lazy' or 'logged', not ${shown}`
  const least = rule === 'positive' ? 1 : 0
  return Number.isSafeInteger(value) && (value as number) >= least ? null : `${key} must be an integer of at least ${least}, not ${shown}`
}

/** Why the fields of `cfg` may not go together, or null (D85, third re-check m-13). */
export function pairFault(cfg: ShardConfig): string | null {
  return cfg.reservationTtlMs < cfg.rateWindowMs ? null : `reservationTtlMs (${cfg.reservationTtlMs}) must be less than rateWindowMs (${cfg.rateWindowMs})`
}

/**
 * The rows kept to recognise a retry are forgotten in this many groups per `fingerprintTtlMs`: a
 * minute's worth at a time, 15 to 16 minutes after they came, with one alarm a minute.
 */
const FORGET_GROUPS = 15

/** A `bytesPerSecond` the shard enforces (D85): a positive safe integer. */
const validRate = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 1

/**
 * The configuration a stored `cfg` row gives: the defaults, then the stored fields, except that a
 * known field whose stored value breaks its rule keeps the default (a release that stored whatever
 * it was given may have written one: `NaN` is stored as `null`). Fields this release does not know
 * are carried as they are, so a rollback does not drop what a later release stored.
 */
function storedConfig(stored: unknown): ShardConfig {
  const cfg: Record<string, unknown> = { ...DEFAULT_CONFIG, ...(typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? stored : {}) }
  for (const k of Object.keys(CONFIG_RULES) as (keyof ShardConfig)[]) if (configFault(k, cfg[k]) !== null) cfg[k] = DEFAULT_CONFIG[k]
  if (pairFault(cfg as unknown as ShardConfig) !== null) {
    cfg.reservationTtlMs = DEFAULT_CONFIG.reservationTtlMs
    cfg.rateWindowMs = DEFAULT_CONFIG.rateWindowMs
  }
  return cfg as unknown as ShardConfig
}

/**
 * The shard's storage, versioned (contracts/COMPATIBILITY.md §2). Version 1 is the schema
 * as the code before versioning created it, with IF NOT EXISTS, so it adopts such storage;
 * an object created before `segment.sealed_at` existed gets that column (0), which `CREATE
 * TABLE IF NOT EXISTS` never added (design/UPGRADES.md §3.1). Stored BLOBs: `batch.payload`
 * is `VZB1` (contracts/BATCH.md); `series_window.data` carries its own format byte
 * (src/sketch.ts `SKETCH_FORMAT`).
 */
const V1 = [
  `CREATE TABLE IF NOT EXISTS config (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS stream (
      tenant TEXT PRIMARY KEY, incarnation INTEGER NOT NULL, epoch INTEGER NOT NULL,
      sealed_through INTEGER NOT NULL, recorded_through INTEGER NOT NULL, discarded_through INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS batch (
      tenant TEXT NOT NULL, seq INTEGER NOT NULL, fingerprint TEXT NOT NULL, rows INTEGER NOT NULL,
      bytes INTEGER NOT NULL, at INTEGER NOT NULL, payload BLOB, PRIMARY KEY (tenant, seq))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS batch_fp ON batch (tenant, fingerprint)`,
  `CREATE TABLE IF NOT EXISTS segment (
      tenant TEXT NOT NULL, seq_lo INTEGER NOT NULL, seq_hi INTEGER NOT NULL, bytes INTEGER NOT NULL,
      rows INTEGER NOT NULL, recorded_at INTEGER, sealed_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (tenant, seq_lo))`,
  // Outbox of seal notifications: written in the same transaction as the segment, deleted
  // when the message has been handed to the queue.
  `CREATE TABLE IF NOT EXISTS notify (tenant TEXT PRIMARY KEY, due INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS series_window (
      tenant TEXT NOT NULL, bucket INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (tenant, bucket))`,
]

export const SHARD_SCHEMA: SchemaSpec = {
  component: 'shard.Shard',
  migrations: [{
    version: 1,
    name: 'the schema as it stood when versioning began (segment.sealed_at added to objects that lack it)',
    readableFrom: 1,
    up: (sql) => {
      for (const s of V1) sql.exec(s)
      if (!columnsOf(sql, 'segment').has('sealed_at')) sql.exec(`ALTER TABLE segment ADD COLUMN sealed_at INTEGER NOT NULL DEFAULT 0`)
    },
  }, {
    // ADDITIVE (readableFrom 1): `stream.registered` is the incarnation whose registration the
    // tenant's ledger answered as logged (D61), 0 before. The release before ignores it, inserts
    // its streams with 0, and never changes a stream row's incarnation, so a value this release
    // wrote stays true under it, and its 0 is only conservative: a stream holding acknowledged
    // rows is accepted whatever the column says, and one holding none is registered first.
    // Nothing relies on the older release maintaining it (COMPATIBILITY.md §2.3; review B-1).
    version: 2,
    name: 'stream.registered: the incarnation whose registration the ledger answered as logged (D61)',
    readableFrom: 1,
    up: (sql) => {
      if (!columnsOf(sql, 'stream').has('registered')) sql.exec(`ALTER TABLE stream ADD COLUMN registered INTEGER NOT NULL DEFAULT 0`)
    },
  }, {
    // ADDITIVE (readableFrom 1): `batch.min_ts` and `batch.max_ts` are a span or log batch's time
    // bounds in Unix milliseconds (`batchTimeBounds`, D72), written with the row at append; NULL
    // means unknown, and a NULL batch is kept by every time range. Rows already stored keep NULL
    // (no backfill), and so do rows the release before writes (it names its columns and never
    // rewrites a row's other columns): this release relies on nothing it does not write itself,
    // and its only use of the columns is to skip a batch, never to keep one. Nullable, no default.
    //
    // `batch_time` (review of D72, M-1): `ADD COLUMN` puts the two columns after the payload in
    // each record, so reading them from the row walks every overflow page of the payload. A read
    // decides from this index instead (`tailPage`, `INDEXED BY`), which holds the bounds without
    // the payload. PARTIAL: only rows with bounds have an entry, so a span or log append writes one
    // more row (billed) and a metric append none. SQLite maintains it for every writer, the release
    // before included (its rows have NULL bounds: no entry, kept by every range), so it can never
    // disagree with the row it indexes. Built here over rows that all have NULL bounds, it writes
    // no entry, and reads each row's header, which lies in the table's leaf page. For a batch larger
    // than a page that is all it reads (the payload's overflow pages are not followed); a batch
    // under about 4 KB sits whole in the leaf page with its header, so over such batches the build
    // reads the table (re-check of D72, r2-n-2: 0.15 MB of a 34 MB tail of 0.4 to 1 MB batches, all
    // of a 40 MB tail of 2 KB ones, in 10 to 85 ms; measured with Python's SQLite, not workerd's:
    // shard/README.md).
    version: 3,
    name: 'batch.min_ts, batch.max_ts: a span or log batch\'s time bounds, NULL when unknown, and their index batch_time (D72)',
    readableFrom: 1,
    up: (sql) => {
      const have = columnsOf(sql, 'batch')
      if (!have.has('min_ts')) sql.exec(`ALTER TABLE batch ADD COLUMN min_ts INTEGER`)
      if (!have.has('max_ts')) sql.exec(`ALTER TABLE batch ADD COLUMN max_ts INTEGER`)
      sql.exec(`CREATE INDEX IF NOT EXISTS batch_time ON batch (tenant, seq, min_ts, max_ts) WHERE min_ts IS NOT NULL AND max_ts IS NOT NULL`)
    },
  }, {
    // ADDITIVE (readableFrom 1): `batch.rate` is the `bytesPerSecond` a span or log batch was sent
    // with (D85, second re-check B-1), written by the same INSERT as the row (no other row write),
    // NULL without one. The rate level is rebuilt from the rows that carry it, each at its own rate,
    // so the rebuilt level is the cached one. Rows already stored, and rows the release before
    // writes (it names its columns), keep NULL and are not counted: a level rebuilt over them is
    // low, never high. No index: the column lies after the payload, so the rebuild walks the
    // overflow pages of each rated row that still holds its payload (at most the tenant's buffered
    // bytes, once per tenant after `load`); an index would add a row write to every rated append.
    version: 4,
    name: 'batch.rate: the bytesPerSecond a span or log batch was sent with, NULL without one (D85)',
    readableFrom: 1,
    up: (sql) => {
      if (!columnsOf(sql, 'batch').has('rate')) sql.exec(`ALTER TABLE batch ADD COLUMN rate INTEGER`)
    },
  }],
}

/**
 * The format version of `FlushMessage` (contracts/COMPATIBILITY.md §3.1: a JSON message
 * carries an integer `v`; an absent `v`, as messages before this field were sent, means 1).
 * flush/src/consumer.ts retries a message of a version it does not know.
 */
export const FLUSH_MESSAGE_VERSION = 1

/** What a shard puts on the flush queue when it seals a segment (binding `FLUSH_QUEUE`). */
export interface FlushMessage {
  /** Always written by this shard (`FLUSH_MESSAGE_VERSION`); optional in the type because messages sent before it existed lack it. */
  v?: number
  tenant: string
  shard: string
}

/**
 * Bindings a shard uses if they are there. Without `FLUSH_QUEUE` nobody is told about a
 * seal (tests of the shard alone, and callers that poll `pendingSegments`). Without
 * `CONFIG` no pending marker is kept, so the hourly sweep cannot find this shard. Without
 * `LEDGER` (the tenants' ledgers, `idFromName(tenant)`) nothing is registered: appends are
 * lazy whatever the mode, and a tail read naming a lost stream is answered as before D61.
 */
export interface ShardEnv {
  FLUSH_QUEUE?: Queue<FlushMessage>
  CONFIG?: KVNamespace
  /** Added with D61. In viz-ingest the ledger is a class of the same script. */
  LEDGER?: DurableObjectNamespace<Ledger>
  /** `logged` or `lazy`: the registration mode, overriding `ShardConfig.registration` (shard/README.md, "Rollout"). */
  SHARD_REGISTRATION?: string
}

/**
 * KV key that exists while a shard has (or recently had) sealed segments its ledger has not
 * recorded. The sweep lists this prefix, so it never wakes a shard that has nothing pending.
 */
export const PENDING_MARKER_PREFIX = 'flush-pending:'
export const pendingMarkerKey = (shard: string): string => `${PENDING_MARKER_PREFIX}${shard}`

export interface AppendRequest {
  tenant: string
  /** Shard-map epoch the caller routed with. */
  epoch: number
  /** Hash of the batch contents, chosen by the caller; makes retries idempotent. */
  fingerprint: string
  payload: Uint8Array
  rows: number
  /**
   * The `series_id` of every entry of the batch's series table, in table order
   * (contracts/BATCH.md, "Active series"). For this the shard reads only the header: it checks
   * that the length equals the header's `n_series`. Without it the batch is not metered.
   */
  seriesIds?: BigInt64Array
  /** This shard's share of the tenant's active-series limit. Needs `seriesIds`. */
  seriesLimit?: number
  /**
   * A token `reserve` granted for this batch (added 2026-11-28, D77; contracts/BATCH.md "What a
   * refusal stored"). While the grant lives and names this batch's fingerprint, the append is not
   * refused for room (`tenant`, `shard`) or for load (`overload`); every other check is made as
   * without it. An unknown, expired or used token is ignored: the append is admitted as one
   * without a token. A release before D77 ignores the field.
   */
  reservation?: string
  /**
   * This shard's share of the tenant's ingest byte rate for the shard's signal (added 2026-12-05,
   * D85; contracts/BATCH.md "Ingest byte rate"): payload bytes a second. A positive safe integer;
   * absent: not limited. What the tenant stores here raises a level that drains at this rate, and a
   * batch is refused, `backpressure` with scope `rate`, nothing stored, while that level is at or above
   * the shard's rate window; below it a batch of any size is taken. A release before D85 ignores the field.
   */
  bytesPerSecond?: number
}

/** One batch a caller is about to append: its fingerprint and payload size. */
export interface ReservedBatch {
  fingerprint: string
  bytes: number
}

/** `Shard.reserve` (added 2026-11-28, D77). */
export interface ReserveRequest {
  tenant: string
  /** Shard-map epoch the caller routed with. */
  epoch: number
  /** The batches the caller will append to this shard for one request. */
  batches: ReservedBatch[]
  /** False: answer as for a grant but hold nothing (a probe). Default true. */
  hold?: boolean
  /** As `AppendRequest.bytesPerSecond` (D85): the batches together are checked against it, and a grant counts against it until used. */
  bytesPerSecond?: number
}

/** Why a `backpressure` refusal was made (see `AppendResult`). `rate` since D85. */
export type BackpressureScope = 'tenant' | 'shard' | 'overload' | 'registering' | 'rate'

export type ReserveResult =
  /**
   * The batches would be admitted now. With `hold`, their bytes (less those of batches the stream
   * already holds or has waiting, which an append answers as duplicates) are held for the tenant
   * until each batch is appended with `token`, the token is released, an append under it is
   * refused or fails (what is left is dropped), or `expiresInMs` passes since its last use.
   * Against the in-flight limits a grant counts as one append of its largest batch (the caller
   * appends its batches one at a time; review of D77, M-1).
   * `token` is null when nothing needed holding (every batch a duplicate, or `hold: false`).
   */
  | { status: 'ok'; token: string | null; expiresInMs: number }
  /** As `AppendResult`: nothing is held; `release` is not needed. */
  | { status: 'backpressure'; scope: BackpressureScope; retryAfterMs: number }
  | { status: 'stale_epoch'; epoch: number }
  | { status: 'too_large'; maxBytes: number }

export type AppendResult =
  | { status: 'ok'; incarnation: number; seq: number; duplicate: boolean }
  /**
   * Nothing was stored; retry after `retryAfterMs`. `tenant`: this tenant's buffer is full.
   * `shard`: the shard's byte budget is full and this tenant is over its fair share.
   * `overload`: the shard has more appends in flight than it may take (refused before
   * anything was read or written), or its storage belongs to a newer release; a caller
   * that does not know this scope treats it like the others (backpressure).
   * `registering` (added 2026-11-19, D61): the stream is new (first use, or the shard lost its
   * storage) and the tenant's ledger has not yet answered its registration as logged. The
   * registration runs in the background; nothing was stored or counted, and nothing waited for
   * the ledger. Expected for one to two seconds per new stream. Like `overload` it is the system
   * catching up, not the tenant over a limit: edge answers it 503 with `Retry-After`, never
   * 429 (Remote Write senders must retry 5xx and may drop 429: review M-2). A shard sends it
   * only in registration mode `logged`, which a deployment turns on only once every edge that
   * may run maps it (shard/README.md, "Rollout").
   * `rate` (added 2026-12-05, D85): the tenant is over the ingest byte rate the request named
   * (`bytesPerSecond`); `retryAfterMs` is when its level will have drained below the window. The
   * only refusal edge answers 429: the tenant has used up a limit of its own (D116; the others are
   * 503). A caller before D85 never sends `bytesPerSecond`, so never receives it (and would treat it
   * as `tenant`).
   */
  | { status: 'backpressure'; scope: BackpressureScope; retryAfterMs: number }
  | { status: 'stale_epoch'; epoch: number }
  /** The payload is over the batch size cap. Nothing was stored; a retry of the same bytes cannot succeed. */
  | { status: 'too_large'; maxBytes: number }
  /**
   * Accepting the batch would take the stream past its active-series limit. Nothing was
   * stored. `refused` are the ids that are new to the window and do not fit; the same batch
   * without those series is accepted (series already active are never refused).
   */
  | { status: 'series_limit'; limit: number; current: number; refused: BigInt64Array }
  /** The request contradicts itself (`seriesIds` does not match the batch header). Nothing was stored. A caller bug, not retryable as is. */
  | { status: 'invalid'; reason: string }

export interface Segment {
  tenant: string
  incarnation: number
  seqLo: number
  seqHi: number
  bytes: number
  rows: number
}

export interface TailBatch {
  seq: number
  rows: number
  payload: Uint8Array
}

/** `Shard.heldBatch`: `rows` as the batch was sent with, `at` when it was acknowledged. */
export type HeldBatch =
  | { status: 'ok'; rows: number; at: number; payload: Uint8Array<ArrayBuffer> }
  | { status: 'incarnation_mismatch'; incarnation: number }
  /** There is no such batch, or its rows are in files. */
  | { status: 'not_held' }

export type TailResult =
  /**
   * `page` is present exactly when the call passed `TailReadOptions` and this shard applied
   * them (added 2026-11-19, D48): `batches` hold only the rows the filter keeps, at most
   * `maxBytes` of them, and `page.next` continues the read. A caller that passed options and
   * gets `ok` WITHOUT `page` is talking to an older shard: the batches are the whole tail,
   * unfiltered and unpaged, as before (COMPATIBILITY.md §3.3: callee first).
   */
  | { status: 'ok'; incarnation: number; through: number; batches: TailBatch[]; page?: TailPage }
  /** The shard has discarded rows above the watermark it was asked about (for a paged read: on any page). Re-read the ledger. */
  | { status: 'stale_watermark'; incarnation: number; discardedThrough: number }
  /**
   * The stream was recreated (storage loss), or the shard held no stream for this tenant while
   * the caller names an incarnation. In the second case (D61) the shard first starts a fresh
   * stream, newer than the one named, and registers it with the tenant's ledger (one call, awaited:
   * the wait for a slot, then `registerFirstTimeoutMs`; the rest in the background), and names it here, so the
   * next plan names it and a query can finish after a storage loss (spec F6, `LIVE_impl`). It
   * holds nothing acknowledged: read from 0 it is empty. 0 only from a shard without a
   * `LEDGER` binding, or of a release before D61.
   */
  | { status: 'incarnation_mismatch'; incarnation: number }
  /**
   * Added with `TailReadOptions` (only ever answered to a call that passes them). The rows the
   * filter keeps of batch `seq` alone are `bytes`, more than the page may hold: nothing is
   * returned, never a truncated batch. Ask again with a larger `maxBytes` (up to
   * `TAIL_PAGE_MAX_BYTES`, which one stored batch never exceeds) or a narrower filter.
   * `last` (added with the review of D72, n-1; absent from a shard before it): true when no batch
   * after `seq`, up to `through`, can hold a row this read keeps by its time bounds, so `bytes`
   * completes the read; false when one may (or when the shard did not look that far).
   */
  | { status: 'page_limit'; seq: number; bytes: number; maxBytes: number; last?: boolean }
  /** Options or a cursor this shard refuses (malformed, or a cursor of another read). Not retryable as is. */
  | { status: 'invalid'; reason: string }
  /** Options or a cursor of a version this shard does not read (COMPATIBILITY.md §3.2). */
  | { status: 'unsupported_version'; version: number; supported: number }

/** A tenant with sealed segments its ledger has not recorded. */
export interface PendingTenant {
  tenant: string
  segments: number
  /** When the oldest of them was sealed. */
  oldestSealedAt: number
}

export type RecordedResult =
  | { status: 'ok'; recordedThrough: number }
  | { status: 'not_contiguous'; recordedThrough: number }
  | { status: 'incarnation_mismatch'; incarnation: number }

/** What `ensureStream` answers (added 2026-11-19, D61). */
export interface EnsureStreamResult {
  /** The stream's incarnation now: the one the shard holds, or the fresh one it started. 0 only without a `LEDGER` binding and no stream. */
  incarnation: number
  /** The tenant's ledger has answered this incarnation's registration as logged. */
  registered: boolean
}

interface Stream {
  incarnation: number
  /** The tenant's ledger has answered this incarnation's registration as logged (`stream.registered`). */
  registered: boolean
  epoch: number
  nextSeq: number
  sealedThrough: number
  recordedThrough: number
  discardedThrough: number
  /** Bytes of payload still held (unsealed + sealed + recorded-but-retained). */
  bufferedBytes: number
  /**
   * Of `bufferedBytes`, those of recorded batches kept only for in-flight queries
   * (`retainRecordedMs`): the ledger's log holds their rows, so they are given up first when an
   * append needs the room (D82).
   */
  retainedBytes: number
  unsealedBytes: number
  oldestUnsealedAt: number | null
}

/** One append waiting in the open group. */
interface Pending {
  req: AppendRequest
  bytes: number
  now: number
  /** A span or log batch's time bounds (`batchTimeBounds`), stored with its row; null: none (`batch.min_ts` NULL). */
  bounds: { minTs: number; maxTs: number } | null
  /** Appends of the same tenant and fingerprint in the same group share one row. */
  joined: Pending[]
  resolve(r: AppendResult): void
  reject(e: unknown): void
}

/**
 * Room `reserve` granted for one request's batches to this shard (D77). Memory only, and nothing
 * in it is acknowledged: it changes only what an append is refused for. Lost with the instance,
 * the appends it was for are admitted as appends without a token.
 */
interface Grant {
  tenant: string
  /** The batches not yet appended under it, by fingerprint: their bytes. */
  batches: Map<string, number>
  bytes: number
  /**
   * What the grant counts against the in-flight limits (D37): its largest batch. The caller
   * appends a grant's batches one at a time, so a grant is one append slot and one batch of
   * pending bytes, however many batches it holds (review of D77, M-1). Room counts `bytes`.
   */
  load: number
  /** Extended on each use: a grant lives `reservationTtlMs` from its last append, not from `reserve` (review m-3). */
  expires: number
}

/** Load-shedding counters since this instance started (`stats()`). */
export interface ShardStats {
  appends: number
  committed: number
  groups: number
  /** Largest group committed. */
  maxGroup: number
  refusedOverload: number
  inFlight: number
  pendingBytes: number
  /** Appends refused `registering` (D61). */
  refusedRegistering: number
  /** Registration calls this instance made to ledgers. */
  registerCalls: number
  /** Streams waiting for their registration to be logged, and how long the longest has waited (ms; 0 if none). A wait over `registerAlertMs` is also an error log line (review m-1). */
  registering: number
  registeringForMs: number
  /** `reserve` calls that held bytes, that were refused, and grants that expired unused or partly used (D77; added 2026-11-28). */
  reserved?: number
  refusedReserve?: number
  reservationsExpired?: number
  /** Bytes of recorded payloads given up before their retention ended because an append needed the room (D82; added 2026-11-28). */
  reclaimedBytes?: number
  /** Grants alive now, and the bytes they hold. */
  reservations?: number
  reservedBytes?: number
  /** Appends and `reserve` calls refused for the tenant's ingest byte rate (D85; added 2026-12-05). */
  refusedRate?: number
}

/**
 * A tenant's ingest level (D85, re-check M-5; second re-check B-1): milliseconds of debt as of `t`
 * (ms), draining one millisecond per millisecond. Each stored batch sent with a rate adds its bytes
 * at that rate (`charge`), so the level does not depend on a later rate (a leaky bucket in time,
 * GCRA). A cache of the tenant's `batch` rows: built from them on first use after `load`, then kept
 * by `commitGroup` with the same arithmetic. Constant size per tenant.
 */
interface RateLevel {
  level: number
  t: number
}

/**
 * A stream's registration while the ledger has not answered it as logged. Memory only, a
 * schedule: what must be registered is `stream.registered`, rebuilt in `load`.
 */
interface Registration {
  incarnation: number
  /** When this instance began waiting for it (the alert's clock: an eviction restarts it). */
  since: number
  attempts: number
  /** When its ledger was first asked; before that it waited for a slot. */
  asked: number | null
  /** The next call is not made before this (`askAgain`). While a call is in flight: when the alarm tries again if that call is lost with the instance. */
  at: number
  /** The first of the errors in a row up to now; null after an answer. */
  failingSince: number | null
  inFlight: Promise<boolean> | null
  /** What the last call ended with, if the ledger did not answer. */
  fault: Fault | null
  reported: boolean
}

/** In whose turn a registration call gets a slot (`acquire`): the ledger has answered before, has not been asked yet, or failed the last time. */
const ANSWERED = 0
const NEW = 1
const FAILING = 2
type Turn = typeof ANSWERED | typeof NEW | typeof FAILING

/** No answer in time, as opposed to one that says no. */
class Silence extends PlainError {}

/** `p`, or a rejection (`Silence`) after `ms`; the timer never outlives the call. */
async function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Silence(`${what} did not answer within ${ms} ms`)), ms) })])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * A stream incarnation: milliseconds since the epoch in the high bits, 10 random bits below.
 * Incarnations are therefore ordered by creation time (contracts/ledger.ts `StreamRef`): a
 * stream recreated at a later millisecond always gets a larger number, whatever the random
 * bits, and the value stays a safe integer until the year 2248. Two creations of the same
 * stream within one millisecond, or a clock that steps backwards across a storage loss, are
 * the only ways to get a non-increasing value; the ledger refuses a lower incarnation, so
 * that case fails closed (`incarnation_mismatch`) instead of rewinding a watermark.
 */
export function newIncarnation(nowMs: number, random: number): number {
  return nowMs * 1024 + Math.floor(random * 1024)
}

/** An alarm serves every deadline this close to it: it is not moved for less, and asks at once what would be asked this much later. */
const ALARM_SLACK_MS = 250

/**
 * A stream that has never stored a batch: registered ahead of its senders (D111), or refused so far.
 * It has no payload, segment or notification, so the loops over all streams skip it: a shard of a
 * shared pool holds one for every tenant it serves, also for those that never send that signal
 * (bench/manystreams.bench.test.ts).
 */
const holdsNothing = (s: Stream): boolean => s.nextSeq === 1

export class Shard extends DurableObject<ShardEnv> {
  private cfg: ShardConfig = DEFAULT_CONFIG
  private streams = new Map<string, Stream>()
  private totalBytes = 0
  /** Active-series windows, rebuilt from `series_window` rows; `dirtySince` marks unsaved changes. */
  private windows = new Map<string, { w: SeriesWindow; dirtySince: number | null }>()
  /** Tenants whose stored window this code cannot read: their metered appends are refused, never guessed. */
  private unreadableWindows = new Set<string>()
  /** True once the KV pending marker is known to be written (config row `marker`). */
  private marked = false
  private refusal: SchemaTooNew | null = null
  /** Per tenant, the oldest `at` of a discarded batch whose fingerprint is still kept (a hint, rebuilt in `load`). */
  private fingerprintsFrom = new Map<string, number>()
  /** The open group and its accounting (memory only: nothing in it is acknowledged). */
  private group: Pending[] = []
  private groupBytes = 0
  private groupTimer: ReturnType<typeof setTimeout> | null = null
  private inFlight = 0
  private pendingBytes = 0
  private counters = { appends: 0, committed: 0, groups: 0, maxGroup: 0, refusedOverload: 0, refusedRegistering: 0, registerCalls: 0, reserved: 0, refusedReserve: 0, reservationsExpired: 0, reclaimedBytes: 0, refusedRate: 0 }
  /** Grants of `reserve` by token (D77; memory only, a hint about room, never a source of truth). */
  private grants = new Map<string, Grant>()
  /** Per tenant, its ingest level (D85): a cache of `batch` rows, cleared by `load`. */
  private rates = new Map<string, RateLevel>()
  private grantedBytes = 0
  /** Sum of the live grants' `load`; each live grant also counts as one append in flight (`grants.size`). */
  private grantedLoad = 0
  /** A reclaim discarded segments whose retention may have set the alarm; `arm` clears it. */
  private rearm = false
  /** The tenants' ledgers (`env.LEDGER`). A field so that a test can put an older release's ledger behind it. */
  protected ledgerNs: DurableObjectNamespace<Ledger> | undefined
  /**
   * The time a request is admitted at, in ms since the epoch: what `append`, `reserve` and `stats`
   * read, so the ingest byte rate's level (D85), a grant's expiry and what an append stamps (a
   * batch's `at`). `Date.now` in production. A field, like `ledgerNs`, so that a test can hold it
   * still and step it (assigned on the instance through `runInDurableObject`): the level drains with
   * time, and tests that read the wall clock passed or failed with the speed of their runner. Not
   * reachable from a request: Workers RPC exposes the class's methods, not an instance's fields
   * (test/rate.test.ts checks it), and `configure` takes only configuration fields. A new instance
   * (an eviction) reads the wall clock again. The alarm and registrations read `Date.now` themselves.
   */
  private clock: () => number = () => Date.now()
  /** Registrations not yet answered as logged, by tenant (a schedule, rebuilt in `load`). */
  private regs = new Map<string, Registration>()
  /** Registration calls in flight, and how many of them are to ledgers that failed the last time (`acquire`). */
  private regSlots = { all: 0, failing: 0 }
  /** Calls waiting for one of the `maxRegistrations` slots, by `Turn`. */
  private regWaiters: [(() => void)[], (() => void)[], (() => void)[]] = [[], [], []]
  /** Which of the two that take turns has the next slot, if any of it waits. */
  private regTurn: typeof NEW | typeof ANSWERED = NEW

  constructor(ctx: DurableObjectState, env: ShardEnv) {
    super(ctx, env ?? {})
    this.ledgerNs = env?.LEDGER
    // contracts/TABLES.md: a shard is named `{pool}/{slot}` with `SHARD_NAME`, or its flush
    // files' keys could name another stream. An object addressed otherwise serves nothing.
    if (ctx.id.name !== undefined && !SHARD_NAME.test(ctx.id.name)) throw new Error(`shard: name ${JSON.stringify(ctx.id.name.slice(0, 140))} does not match SHARD_NAME`)
    this.refusal = refusalOf(openSchema(ctx.storage, SHARD_SCHEMA))
    if (this.refusal) {
      // COMPATIBILITY.md §2.4: read nothing else, write nothing, keep the alarm coming back.
      void ctx.blockConcurrencyWhile(async () => {
        if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(Date.now() + this.refusal!.retryAfterMs)
      })
      return
    }
    const sql = ctx.storage.sql
    const row = sql.exec(`SELECT v FROM config WHERE k = 'cfg'`).toArray()[0]
    if (row) this.cfg = storedConfig(JSON.parse(row.v as string))
    this.marked = sql.exec(`SELECT v FROM config WHERE k = 'marker'`).toArray()[0]?.v === '1'
    this.load()
  }

  /** Rebuild in-memory stream state from storage. Storage is the only source of truth. */
  private load(): void {
    const sql = this.ctx.storage.sql
    this.streams.clear()
    this.totalBytes = 0
    this.fingerprintsFrom.clear()
    // Rebuilt from the batch rows when next asked (`rateLevel`).
    this.rates.clear()
    for (const r of sql.exec(`SELECT * FROM stream`).toArray()) {
      const tenant = r.tenant as string
      const agg = sql
        .exec(
          `SELECT COALESCE(MAX(seq), 0) AS max_seq,
                  COALESCE(SUM(CASE WHEN payload IS NOT NULL THEN bytes END), 0) AS buffered,
                  COALESCE(SUM(CASE WHEN payload IS NOT NULL AND seq <= ? THEN bytes END), 0) AS retained,
                  COALESCE(SUM(CASE WHEN seq > ? THEN bytes END), 0) AS unsealed,
                  MIN(CASE WHEN seq > ? THEN at END) AS oldest,
                  MIN(CASE WHEN payload IS NULL THEN at END) AS fp_from
           FROM batch WHERE tenant = ?`,
          r.recorded_through, r.sealed_through, r.sealed_through, tenant,
        )
        .one()
      const s: Stream = {
        incarnation: r.incarnation as number,
        registered: r.registered === r.incarnation,
        epoch: r.epoch as number,
        nextSeq: Math.max(agg.max_seq as number, r.sealed_through as number) + 1,
        sealedThrough: r.sealed_through as number,
        recordedThrough: r.recorded_through as number,
        discardedThrough: r.discarded_through as number,
        bufferedBytes: agg.buffered as number,
        retainedBytes: agg.retained as number,
        unsealedBytes: agg.unsealed as number,
        oldestUnsealedAt: (agg.oldest as number | null) ?? null,
      }
      this.streams.set(tenant, s)
      this.totalBytes += s.bufferedBytes
      if (agg.fp_from !== null) this.fingerprintsFrom.set(tenant, agg.fp_from as number)
    }
    // Registrations to finish: every new stream (it holds nothing, so it can take no write
    // until it is registered) whose registration the ledger has not answered as logged. A call
    // in flight when the instance went is made again by the alarm. A stream from before D61
    // (rows, never confirmed) is confirmed when it is next written to or `ensureStream`ed.
    const at = Date.now()
    for (const [tenant, r] of this.regs) {
      const s = this.streams.get(tenant)
      if (!s || s.registered || s.incarnation !== r.incarnation) this.regs.delete(tenant)
    }
    if (this.ledgerNs) {
      for (const [tenant, s] of this.streams) {
        if (!s.registered && s.nextSeq === 1 && !this.regs.has(tenant)) this.regs.set(tenant, this.newRegistration(s.incarnation, at))
      }
    }
    // Series windows as last saved. Ids seen since the last save are not in them: after an
    // eviction the count is low by at most `seriesPersistMs` worth of new series.
    this.windows.clear()
    this.unreadableWindows.clear()
    const now = Date.now()
    const stored = new Map<string, [number, Uint8Array][]>()
    for (const r of sql.exec(`SELECT tenant, bucket, data FROM series_window`).toArray()) {
      const list = stored.get(r.tenant as string) ?? []
      list.push([r.bucket as number, new Uint8Array(r.data as ArrayBuffer)])
      stored.set(r.tenant as string, list)
    }
    for (const [tenant, buckets] of stored) {
      try {
        this.windows.set(tenant, { w: SeriesWindow.load(this.cfg.seriesWindowMs, this.cfg.seriesExactMax, now, buckets), dirtySince: null })
      } catch (e) {
        // Written by a newer release: refuse this tenant's metered appends rather than start
        // an empty window, which would loosen its limit (COMPATIBILITY.md §3.2).
        if (!(e instanceof UnreadableSketch)) throw e
        this.unreadableWindows.add(tenant)
        say('shard.window', { shard: this.ctx.id.name, tenant, ...fault(e) })
      }
    }
  }

  private window(tenant: string, now: number): { w: SeriesWindow; dirtySince: number | null } {
    let e = this.windows.get(tenant)
    if (!e) this.windows.set(tenant, (e = { w: new SeriesWindow(this.cfg.seriesWindowMs, this.cfg.seriesExactMax, now), dirtySince: null }))
    if (e.w.rotate(now)) e.dirtySince ??= now
    return e
  }

  private refused(): never {
    throw new SchemaTooNewError(this.refusal!)
  }

  /**
   * Distinct series of one tenant active in this shard's window. `exact` is false when the
   * count is the sketch's estimate (standard error 1.6%). For a cardinality report.
   */
  async seriesCount(tenant: string): Promise<{ count: number; exact: boolean; windowMs: number }> {
    if (this.refusal) this.refused()
    const e = this.windows.get(tenant)
    if (!e) return { count: 0, exact: true, windowMs: this.cfg.seriesWindowMs }
    e.w.rotate(Date.now())
    return { count: e.w.count(), exact: e.w.exact, windowMs: this.cfg.seriesWindowMs }
  }

  /**
   * A new stream: first use, or after storage loss. A new incarnation is created only when no
   * stream row exists, and never repeats, so sequence numbers are never silently reused. It is
   * not registered yet. `above`: an incarnation the ledger is known to have (a tail read names
   * it), which the new one must exceed even if the clock stepped back (spec S5).
   */
  private createStream(tenant: string, epoch: number, above = 0): Stream {
    const floor = Number.isSafeInteger(above + 1) ? above + 1 : 0
    const incarnation = Math.max(newIncarnation(Date.now(), Math.random()), floor)
    this.ctx.storage.sql.exec(
      `INSERT INTO stream (tenant, incarnation, epoch, sealed_through, recorded_through, discarded_through, registered) VALUES (?, ?, ?, 0, 0, 0, 0)`,
      tenant, incarnation, epoch,
    )
    const s: Stream = { incarnation, registered: false, epoch, nextSeq: 1, sealedThrough: 0, recordedThrough: 0, discardedThrough: 0, bufferedBytes: 0, retainedBytes: 0, unsealedBytes: 0, oldestUnsealedAt: null }
    this.streams.set(tenant, s)
    return s
  }

  /**
   * The registration mode in force: the Worker var if set, else the stored configuration; and
   * `lazy` whatever they say when there is no ledger to register with.
   */
  private mode(): 'lazy' | 'logged' {
    if (!this.ledgerNs) return 'lazy'
    const v = this.env.SHARD_REGISTRATION
    return v === 'logged' || v === 'lazy' ? v : this.cfg.registration === 'logged' ? 'logged' : 'lazy'
  }

  /**
   * Whether an append to this stream may join a group. `lazy`: always. `logged`: once the
   * ledger has answered its registration as logged, or if the stream already holds
   * acknowledged rows (a release before D61, or `lazy` mode, made it: refusing it would remove
   * no exposure, and it is confirmed in the background). A stream that holds none is never
   * written to before its registration is logged (D61).
   */
  private accepts(s: Stream): boolean {
    return this.mode() === 'lazy' || s.registered || s.nextSeq > 1
  }

  private registeringRefusal(tenant: string): AppendResult {
    this.counters.refusedRegistering++
    const { registerRetryAfterMs: ms, registerExpectedMs: usual } = this.cfg
    const now = Date.now()
    const r = this.regs.get(tenant)
    const usually = usual - Math.max(0, now - (r?.since ?? now))
    const asked = r && r.inFlight === null ? this.pauseLeft(r, now) : 0
    return { status: 'backpressure', scope: 'registering', retryAfterMs: Math.max(ms, usually, asked) + Math.floor(Math.random() * ms) }
  }

  /**
   * Changes the given fields of the configuration and stores it. Refused whole, with nothing changed
   * or stored, when a field is unknown or its value breaks its rule (`CONFIG_RULES`; `undefined`
   * breaks every rule), or when the result breaks `pairFault`: a limit is never left holding something the code would have to guess at
   * (re-check of D72, r2-m-3).
   */
  async configure(cfg: Partial<ShardConfig>): Promise<ShardConfig> {
    if (this.refusal) this.refused()
    if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) throw new Error('shard: configure: the configuration must be an object of fields')
    for (const [k, v] of Object.entries(cfg)) {
      const fault = configFault(k, v)
      if (fault !== null) throw new Error(`shard: configure: ${fault}; nothing was changed`)
    }
    const pair = pairFault({ ...this.cfg, ...cfg })
    if (pair !== null) throw new Error(`shard: configure: ${pair}; nothing was changed`)
    this.cfg = { ...this.cfg, ...cfg }
    this.ctx.storage.sql.exec(`INSERT OR REPLACE INTO config (k, v) VALUES ('cfg', ?)`, JSON.stringify(this.cfg))
    return this.cfg
  }

  /** In-memory load counters since this instance started, for tests and operators. */
  async stats(): Promise<ShardStats> {
    const now = Date.now()
    let longest = 0
    for (const r of this.regs.values()) longest = Math.max(longest, now - r.since)
    this.sweepGrants(this.clock())
    return {
      ...this.counters, inFlight: this.inFlight, pendingBytes: this.pendingBytes, registering: this.regs.size, registeringForMs: longest,
      reservations: this.grants.size, reservedBytes: this.grantedBytes,
    }
  }

  /** Drop grants whose time has passed. */
  private sweepGrants(now: number): void {
    for (const [token, g] of this.grants) {
      if (g.expires > now) continue
      this.dropGrant(token, g)
      this.counters.reservationsExpired++
    }
  }

  private dropGrant(token: string, g: Grant): void {
    this.grants.delete(token)
    this.grantedBytes -= g.bytes
    this.grantedLoad -= g.load
  }

  /** Bytes granted to one tenant and not yet appended. */
  private grantedTo(tenant: string): number {
    let n = 0
    for (const g of this.grants.values()) if (g.tenant === tenant) n += g.bytes
    return n
  }

  /**
   * Take one batch out of the grant `token` names, if the grant is alive, is this tenant's and
   * names the fingerprint with at least the payload's size. True: the batch was admitted at `reserve`. Taken whatever then
   * happens to the append (stored, duplicate, refused for another reason): its bytes either
   * join the group, which counts them from here, or are not needed.
   */
  private takeGrant(req: AppendRequest, now: number): boolean {
    if (typeof req.reservation !== 'string') return false
    const g = this.grants.get(req.reservation)
    if (!g || g.tenant !== req.tenant || g.expires <= now) return false
    const bytes = g.batches.get(req.fingerprint)
    // Not this batch, or more than was granted for it: admitted as without a token.
    if (bytes === undefined || req.payload.byteLength > bytes) return false
    g.batches.delete(req.fingerprint)
    g.bytes -= bytes
    this.grantedBytes -= bytes
    if (g.batches.size === 0) this.dropGrant(req.reservation, g)
    else g.expires = now + this.cfg.reservationTtlMs
    return true
  }

  /**
   * The shard has as much in flight as it may take for one more append of `bytes` (D37), counting
   * each live grant as one append of its largest batch (D77). A grant's batch waiting in the group
   * counts there as well while the grant has more to come, so a request counts for at most two
   * appends at a time: conservative, never more than it can have in flight (review of D77, M-1).
   */
  private overloaded(bytes: number): boolean {
    return this.inFlight + this.grants.size + 1 > this.cfg.maxInFlight || this.pendingBytes + this.grantedLoad + bytes > this.cfg.maxPendingBytes
  }

  private overloadRefusal(): AppendResult & { status: 'backpressure' } {
    return { status: 'backpressure', scope: 'overload', retryAfterMs: this.cfg.overloadRetryMs + Math.floor(Math.random() * this.cfg.overloadRetryMs) }
  }

  /**
   * `tenant`'s level (D85; contracts/BATCH.md "Ingest byte rate"). Built the first time it is needed
   * after `load` by replaying the tenant's `batch` rows that carry a rate (`batch.rate`, schema v4;
   * a row keeps `at`, `bytes` and `rate` for `fingerprintTtlMs` whatever happens to its payload), in
   * the order they were stored, with `charge`, as `commitGroup` adds them: the cached and rebuilt
   * levels are the same function of the rows (second re-check B-1). The read goes newest first and
   * stops at a row whose level must have drained before the next one: after a row the level is at
   * most the window plus one admission (at most `tenantMaxBytes`) at that row's rate (re-check M-5;
   * the early stop, m-3). Every statement names the tenant.
   */
  private rateLevel(tenant: string, now: number): RateLevel {
    let b = this.rates.get(tenant)
    if (!b) {
      const rows: { at: number; bytes: number; rate: number }[] = []
      let next = now
      for (const r of this.ctx.storage.sql.exec(`SELECT at, bytes, rate FROM batch WHERE tenant = ? AND rate IS NOT NULL ORDER BY seq DESC`, tenant)) {
        const at = r.at as number
        const rate = r.rate as number
        if (at + this.cfg.rateWindowMs + (this.cfg.tenantMaxBytes * 1000) / rate <= next) break
        rows.push({ at, bytes: r.bytes as number, rate })
        next = at
      }
      b = { level: 0, t: rows.length ? rows[rows.length - 1]!.at : now }
      for (let i = rows.length - 1; i >= 0; i--) this.charge(b, rows[i]!.at, rows[i]!.bytes, rows[i]!.rate)
      this.rates.set(tenant, b)
    }
    return b
  }

  /** Adds a stored batch to `b`: drained to `at`, then `bytes` at the `rate` it was sent with. The cache and the rebuild both add through here. */
  private charge(b: RateLevel, at: number, bytes: number, rate: number): void {
    if (at > b.t) {
      b.level = Math.max(0, b.level - (at - b.t))
      b.t = at
    }
    b.level += (bytes * 1000) / rate
  }

  /** `b`'s level at `now`, without changing it (a check is not stored, so it must not move the cache). */
  private levelAt(b: RateLevel, now: number): number {
    return now <= b.t ? b.level : Math.max(0, b.level - (now - b.t))
  }

  /**
   * Null, or the refusal of more bytes for `tenant` under its ingest byte rate (D85;
   * contracts/BATCH.md "Ingest byte rate"): its level at `now`, plus what waits in the open group and
   * what `reserve` granted it at `bytesPerSecond`, against the window. Refused only at or above the
   * window: below it any size is admitted (an overdraft, review M-2), whose bytes then hold the
   * tenant off for as long as they take at its rate (re-check M-5). `retryAfterMs`: when that sum,
   * waiting and granted bytes taken as stored now (m-1), falls below the window. Without
   * `bytesPerSecond` nothing is checked; the tenant's level, two numbers, is kept (re-check m-8).
   * Changes nothing but the cache's build. No await.
   */
  private rateRefusal(tenant: string, bytesPerSecond: number | undefined, now: number): (AppendResult & { status: 'backpressure' }) | null {
    if (bytesPerSecond === undefined) return null
    const window = this.cfg.rateWindowMs
    let held = this.grantedTo(tenant)
    for (const p of this.group) if (p.req.tenant === tenant) held += p.bytes
    const used = this.levelAt(this.rateLevel(tenant, now), now) + (held * 1000) / bytesPerSecond
    if (used < window) return null
    this.counters.refusedRate++
    return { status: 'backpressure', scope: 'rate', retryAfterMs: Math.max(1, Math.ceil(used - window) + 1) }
  }

  /**
   * Whether this tenant may add `bytes` now: its own cap first, so its backlog can never consume
   * the shard; then, when the shard as a whole is full, only tenants above their fair share are
   * refused, so one tenant cannot starve another. Fair-share admission can overshoot the budget
   * while over-share tenants drain, so there is also a hard ceiling at twice the budget that
   * nobody passes. What the tenant holds counts what waits in the open group and what is granted
   * and not yet appended (D77). Null: room.
   *
   * D82, as amended by its review (M-1, M-2): recorded payloads, kept only for in-flight queries,
   * give way to an append that needs the room, but only when giving them up admits it, only as
   * many as it needs, oldest first, and only those recorded at least `reclaimMinAgeMs` ago. The
   * reclaim is priced before anything is discarded: a request that would be refused anyway gives
   * up nothing, and a `probe` (`reserve` with `hold: false`) never gives up anything; it answers
   * with the priced result, and the reserve or append that follows makes the reclaim. A query
   * that still needed what was given up is answered `stale_watermark` and re-plans; the ledger's
   * log holds the rows. Synchronous, like the check: no await between pricing and discarding.
   *
   * `roomPlan` prices; `reclaim` discards what it chose. `admit` discards only after every later
   * refusal (`invalid`, an unreadable series window, `series_limit`) has passed, so an append
   * refused there gives up nothing either (re-check of D82, N-2).
   */
  private roomRefusal(tenant: string, known: Stream | undefined, bytes: number, first = bytes, whole = false, probe = false): (AppendResult & { status: 'backpressure' }) | null {
    const plan = this.roomPlan(tenant, known, bytes, first, whole)
    if ('refusal' in plan) return plan.refusal
    if (!probe) this.reclaim(plan.through)
    return null
  }

  /** Gives up each tenant's recorded payloads through the sequence `roomPlan` chose (null: nothing). */
  private reclaim(through: ReadonlyMap<string, number> | null): void {
    if (through === null) return
    let gone = 0
    for (const [t, hi] of through) gone += this.discardThrough(t, this.streams.get(t)!, hi)
    this.counters.reclaimedBytes += gone
    // The alarm may be set for the retention of what is now gone (review of D82, n-1): an
    // append's commit re-arms it; a `reserve` does before it answers.
    this.rearm = true
  }

  /**
   * The room check with a reclaim priced, nothing discarded: a refusal, or room, with the prefix
   * of each tenant's recorded segments to give up for it (`through`, null when nothing need go).
   */
  private roomPlan(tenant: string, known: Stream | undefined, bytes: number, first: number, whole: boolean): { refusal: AppendResult & { status: 'backpressure' } } | { through: Map<string, number> | null } {
    const refusal = this.roomCheck(tenant, known, bytes, first, whole)
    if (refusal === null) return { through: null }
    // Priced from memory first: if giving up every retained byte, whatever its age, would not
    // admit the request, nothing is looked up and nothing is given up (`roomCheck` only becomes
    // more permissive as bytes are freed).
    const all = new Map<string, number>()
    for (const [t, s] of this.streams) if (s.retainedBytes > 0) all.set(t, s.retainedBytes)
    if (all.size === 0 || this.roomCheck(tenant, known, bytes, first, whole, all) !== null) return { refusal }
    // The segments that may go, the tenant's own first (it pays for its own room), then every
    // other tenant's, oldest recorded first; each stream's in sequence order, since a discard
    // moves its fence through a prefix. Stop at the first prefix that admits the request.
    const now = Date.now()
    const freed = new Map<string, number>()
    const through = new Map<string, number>()
    const take = (c: { tenant: string; hi: number; bytes: number }): boolean => {
      freed.set(c.tenant, (freed.get(c.tenant) ?? 0) + c.bytes)
      through.set(c.tenant, c.hi)
      return this.roomCheck(tenant, known, bytes, first, whole, freed) === null
    }
    if (known && all.has(tenant)) for (const c of this.reclaimable(tenant, known, now)) if (take(c)) return { through }
    // Other tenants' payloads cannot lift a refusal for the tenant's own cap: when what is left
    // after its own is that, nothing more is read (re-check of D82, n-1).
    if (this.roomCheck(tenant, known, bytes, first, whole, freed)?.scope === 'tenant') return { refusal }
    const others: { tenant: string; hi: number; bytes: number; at: number }[] = []
    for (const t of all.keys()) if (t !== tenant) others.push(...this.reclaimable(t, this.streams.get(t)!, now))
    // Stable, and `at` never decreases along one stream's list: each stream's segments stay in order.
    others.sort((a, b) => a.at - b.at)
    for (const c of others) if (take(c)) return { through }
    return { refusal }
  }

  /**
   * `tenant`'s recorded segments whose payloads are held and that were recorded at least
   * `reclaimMinAgeMs` before `now`, in sequence order, stopping at the first younger one (a
   * discard moves the fence through a prefix). Read from SQLite: at most `tenantMaxBytes /
   * sealBytes` rows (16 by default), and only when a request would be refused for room.
   */
  private reclaimable(tenant: string, s: Stream, now: number): { tenant: string; hi: number; bytes: number; at: number }[] {
    if (s.retainedBytes <= 0 || s.recordedThrough <= s.discardedThrough) return []
    const out: { tenant: string; hi: number; bytes: number; at: number }[] = []
    const rows = this.ctx.storage.sql
      .exec(`SELECT seq_hi, bytes, recorded_at FROM segment WHERE tenant = ? AND recorded_at IS NOT NULL AND seq_hi > ? AND seq_hi <= ? ORDER BY seq_lo`, tenant, s.discardedThrough, s.recordedThrough)
      .toArray()
    let at = 0
    for (const r of rows) {
      // A later segment is never older than an earlier one, even if the clock stepped back.
      at = Math.max(at, r.recorded_at as number)
      if (at + this.cfg.reclaimMinAgeMs > now) break
      out.push({ tenant, hi: r.seq_hi as number, bytes: r.bytes as number, at })
    }
    return out
  }

  /** Null: room. With `freed`, as if those bytes of each tenant's recorded payloads had been given up (pricing a reclaim). */
  private roomCheck(tenant: string, known: Stream | undefined, bytes: number, first: number, whole: boolean, freed?: ReadonlyMap<string, number>): (AppendResult & { status: 'backpressure' }) | null {
    let waiting = 0
    for (const p of this.group) if (p.req.tenant === tenant) waiting += p.bytes
    let gone = 0
    if (freed) for (const b of freed.values()) gone += b
    const held = (known?.bufferedBytes ?? 0) - (freed?.get(tenant) ?? 0) + waiting + this.grantedTo(tenant)
    if (held + bytes > this.cfg.tenantMaxBytes) return { status: 'backpressure', scope: 'tenant', retryAfterMs: 1000 }
    const total = this.totalBytes - gone + this.groupBytes + this.grantedBytes
    if (total + bytes > 2 * this.cfg.shardMaxBytes) return { status: 'backpressure', scope: 'shard', retryAfterMs: 1000 }
    if (total + bytes > this.cfg.shardMaxBytes) {
      const fairShare = Math.floor(this.cfg.shardMaxBytes / this.sharers(tenant, freed))
      // At `reserve` (`whole`) a request is admitted when its first batch fits the tenant's share,
      // or the tenant holds nothing: what appending its batches one by one did for its first
      // batch before D77, without which a request larger than its share would never be admitted
      // while others keep the shard over budget. The tenant's cap and the hard ceiling still bound
      // the whole request (review of D77, m-1). For an append, `first` is its one batch.
      if (held + first > fairShare && !(whole && held === 0)) return { status: 'backpressure', scope: 'shard', retryAfterMs: 1000 }
    }
    return null
  }

  /**
   * The denominator of the fair share: tenants holding anything here (bytes buffered, waiting in
   * the open group, or granted and not yet appended), and `tenant` itself (review of D77, m-2).
   */
  private sharers(tenant: string, freed?: ReadonlyMap<string, number>): number {
    const holding = new Set<string>([tenant])
    for (const [t, s] of this.streams) if (s.bufferedBytes - (freed?.get(t) ?? 0) > 0) holding.add(t)
    for (const p of this.group) holding.add(p.req.tenant)
    for (const g of this.grants.values()) holding.add(g.tenant)
    return holding.size
  }

  /**
   * Room for one request's batches to this shard (D77; contracts/BATCH.md "What a refusal
   * stored"). The same checks an append makes for epoch, size, registration, load and room, for
   * the batches together and before any of them is sent, with nothing stored but what a first
   * append of a new stream stores in `logged` mode (its stream row, so its registration can run).
   * Batches the stream holds or has waiting need no room (their appends are duplicates). With
   * `hold`, the room is held for the tenant until the batches are appended with the token, it is
   * released, or `reservationTtlMs` passes; memory only, so an eviction drops it and the appends
   * are then admitted as appends without a token. No await: two calls cannot both take the last room.
   */
  async reserve(req: ReserveRequest): Promise<ReserveResult> {
    if (this.refusal) return { status: 'backpressure', scope: 'overload', retryAfterMs: this.refusal.retryAfterMs }
    if (typeof req !== 'object' || req === null || typeof req.tenant !== 'string' || !Array.isArray(req.batches)) throw new Error('shard: reserve: tenant and batches are required')
    for (const b of req.batches) {
      if (typeof b?.fingerprint !== 'string' || !Number.isSafeInteger(b.bytes) || b.bytes < 0) throw new Error('shard: reserve: each batch needs a fingerprint and a byte count')
    }
    if (req.bytesPerSecond !== undefined && !validRate(req.bytesPerSecond)) throw new Error('shard: reserve: bytesPerSecond must be a positive safe integer')
    const now = this.clock()
    this.sweepGrants(now)
    const known = this.streams.get(req.tenant)
    if (known && req.epoch < known.epoch) return { status: 'stale_epoch', epoch: known.epoch }
    for (const b of req.batches) if (b.bytes > this.cfg.maxBatchBytes) return { status: 'too_large', maxBytes: this.cfg.maxBatchBytes }
    // A probe (`hold: false`) of a tenant this shard does not know creates no stream and starts no
    // registration: it asks about room only, and the append that follows starts it (review n-1).
    if (this.mode() === 'logged' && (known !== undefined || req.hold !== false)) {
      const s = known ?? this.createStream(req.tenant, req.epoch)
      if (!s.registered) {
        this.kick(req.tenant)
        if (!this.accepts(s)) {
          this.counters.refusedReserve++
          return this.registeringRefusal(req.tenant) as ReserveResult
        }
      }
    }
    const need = new Map<string, number>()
    let bytes = 0
    let first = -1
    let load = 0
    const sql = this.ctx.storage.sql
    for (const b of req.batches) {
      if (need.has(b.fingerprint)) continue
      if (known && sql.exec(`SELECT 1 FROM batch WHERE tenant = ? AND fingerprint = ?`, req.tenant, b.fingerprint).toArray().length > 0) continue
      if (this.group.some((p) => p.req.tenant === req.tenant && p.req.fingerprint === b.fingerprint)) continue
      need.set(b.fingerprint, b.bytes)
      bytes += b.bytes
      if (first < 0) first = b.bytes
      load = Math.max(load, b.bytes)
    }
    if (need.size === 0) return { status: 'ok', token: null, expiresInMs: 0 }
    // Load as one append of the largest batch (the grant's batches go one at a time); room for all of them.
    if (this.overloaded(load)) {
      this.counters.refusedOverload++
      this.counters.refusedReserve++
      return this.overloadRefusal()
    }
    // The tenant's ingest byte rate (D85), for the batches together; before room, so a rate refusal reclaims nothing.
    const rate = this.rateRefusal(req.tenant, req.bytesPerSecond, now)
    if (rate) {
      this.counters.refusedReserve++
      return rate
    }
    const room = this.roomRefusal(req.tenant, known, bytes, first, true, req.hold === false)
    if (room) {
      this.counters.refusedReserve++
      return room
    }
    if (req.hold === false) return { status: 'ok', token: null, expiresInMs: 0 }
    const token = crypto.randomUUID()
    this.grants.set(token, { tenant: req.tenant, batches: need, bytes, load, expires: now + this.cfg.reservationTtlMs })
    this.grantedBytes += bytes
    this.grantedLoad += load
    this.counters.reserved++
    // After the grant is held (no await before it), so nothing can take the room in between.
    if (this.rearm) await this.arm()
    return { status: 'ok', token, expiresInMs: this.cfg.reservationTtlMs }
  }

  /** Give back what `reserve` granted and was not appended (a request refused by another shard). Unknown tokens are ignored. */
  async release(tenant: string, token: string): Promise<void> {
    this.releaseGrant(tenant, token)
  }

  async append(req: AppendRequest): Promise<AppendResult> {
    const now = this.clock()
    this.sweepGrants(now)
    // Admitted at `reserve` (D77): not refused for load or room. Memory only, no await.
    const granted = this.takeGrant(req, now)
    if (!granted) return this.admit(req, now, false)
    // A refusal or a failure under a grant ends the grant (the caller stops at the first; after
    // `series_limit` it goes on without one): what is left of it is dropped now, not held until it
    // expires (review of D77, M-2). A duplicate is an `ok` and keeps it. `admit` makes its checks
    // before its first await, so wrapping it changes nothing about who takes the last room.
    const token = req.reservation!
    try {
      const r = await this.admit(req, now, true)
      if (r.status !== 'ok') this.releaseGrant(req.tenant, token)
      return r
    } catch (e) {
      this.releaseGrant(req.tenant, token)
      throw e
    }
  }

  private releaseGrant(tenant: string, token: string): void {
    const g = this.grants.get(token)
    if (g && g.tenant === tenant) this.dropGrant(token, g)
  }

  /** `append` once the grant, if any, is taken: `granted` skips the load and room checks. */
  private async admit(req: AppendRequest, now: number, granted: boolean): Promise<AppendResult> {
    const bytes = req.payload.byteLength
    // Early refusal, before anything is read or written: the shard already has as much in
    // flight as it may take (counting what it has granted). Retryable; nothing about this
    // request is stored or counted.
    if (!granted && this.overloaded(bytes)) {
      this.counters.refusedOverload++
      return this.overloadRefusal()
    }
    // Storage of a newer release: retryable, never `ok` (design/UPGRADES.md §7).
    if (this.refusal) return { status: 'backpressure', scope: 'overload', retryAfterMs: this.refusal.retryAfterMs }
    this.counters.appends++
    const sql = this.ctx.storage.sql
    const known = this.streams.get(req.tenant)
    if (known && req.epoch < known.epoch) return { status: 'stale_epoch', epoch: known.epoch }

    // Retry of a batch this stream already holds: same answer, nothing stored twice.
    if (known) {
      const dup = sql.exec(`SELECT seq FROM batch WHERE tenant = ? AND fingerprint = ?`, req.tenant, req.fingerprint).toArray()[0]
      if (dup) return { status: 'ok', incarnation: known.incarnation, seq: dup.seq as number, duplicate: true }
    }
    // The same batch is waiting in the open group: share its answer (and its one row).
    const twin = this.group.find((p) => p.req.tenant === req.tenant && p.req.fingerprint === req.fingerprint)
    if (twin) {
      return new Promise<AppendResult>((resolve, reject) => {
        twin.joined.push({ req, bytes: 0, now: 0, bounds: null, joined: [], resolve: (r) => resolve(r.status === 'ok' ? { ...r, duplicate: true } : r), reject })
      })
    }

    // Checked before anything else about the payload, and before a stream is created for it.
    if (bytes > this.cfg.maxBatchBytes) return { status: 'too_large', maxBytes: this.cfg.maxBatchBytes }
    if (req.bytesPerSecond !== undefined && !validRate(req.bytesPerSecond)) return { status: 'invalid', reason: 'bytesPerSecond must be a positive safe integer' }

    // Registration before writes (D61). Before any quota, metering or group, and with no await:
    // a refused append is stored nowhere, counted nowhere, and waits for nothing (D37's bound
    // stays what it was; review M-1). The registration runs in the background (`kick`), at most
    // one call per stream at a time and none during its backoff, whatever the senders do.
    if (this.mode() === 'logged') {
      const s = known ?? this.createStream(req.tenant, req.epoch)
      if (!s.registered) {
        this.kick(req.tenant)
        if (!this.accepts(s)) return this.registeringRefusal(req.tenant)
      }
    }
    // Room for this tenant (`roomPlan`), unless `reserve` already held it for this batch. What a
    // reclaim would give up for it is given up only once every refusal below has passed (N-2).
    let through: Map<string, number> | null = null
    if (!granted) {
      // The tenant's ingest byte rate (D85). A grant was checked against it at `reserve`.
      const rate = this.rateRefusal(req.tenant, req.bytesPerSecond, now)
      if (rate) return rate
      const plan = this.roomPlan(req.tenant, known, bytes, bytes, false)
      if ('refusal' in plan) return plan.refusal
      through = plan.through
    }

    // Active series. Only ids NEW to the window can be refused, so a tenant at its limit
    // keeps writing the series it already has. Checked and recorded here, with no await in
    // between, so two appends in one group cannot both take the last room.
    if (req.seriesIds) {
      // The one cheap check the shard can make without parsing the batch: `n_series` at offset 12.
      const header = bytes >= 16 ? new DataView(req.payload.buffer, req.payload.byteOffset, 16).getUint32(12, true) : -1
      if (header !== req.seriesIds.length) {
        return { status: 'invalid', reason: `${req.seriesIds.length} series ids for a batch whose header says ${header}` }
      }
      if (this.unreadableWindows.has(req.tenant)) return { status: 'backpressure', scope: 'overload', retryAfterMs: 30_000 }
      const metered = this.window(req.tenant, now)
      if (req.seriesLimit !== undefined) {
        const { current, fresh } = metered.w.check(req.seriesIds)
        const room = Math.max(0, req.seriesLimit - current)
        if (fresh.length > room) {
          return { status: 'series_limit', limit: req.seriesLimit, current, refused: BigInt64Array.from(fresh.slice(room)) }
        }
      }
      // Ids of a batch that is then not stored only make the count conservative (it is
      // recorded before the commit); a save only when something changed (review R-11).
      this.reclaim(through)
      through = null
      if (metered.w.add(req.seriesIds, req.seriesLimit ?? 0)) metered.dirtySince ??= now
    }
    // No refusal is left: give up what the room check chose (no await since it was priced).
    this.reclaim(through)

    // A span or log batch's time bounds (D72), once, for the tail reads that skip by time: the
    // entry table's length fields and one column of u32 pairs; a metric batch reads one byte.
    const bounds = batchTimeBounds(req.payload)
    return new Promise<AppendResult>((resolve, reject) => {
      this.inFlight++
      this.pendingBytes += bytes
      this.group.push({ req, bytes, now, bounds, joined: [], resolve, reject })
      this.groupBytes += bytes
      if (this.groupBytes >= this.cfg.maxGroupBytes) this.commitSoon(true)
      else this.commitSoon(false)
    })
  }

  /** Commit the open group after the window (or at once). One timer per group. */
  private commitSoon(now: boolean): void {
    if (now) {
      if (this.groupTimer !== null) clearTimeout(this.groupTimer)
      this.groupTimer = null
      void this.commitGroup()
      return
    }
    if (this.groupTimer !== null) return
    this.groupTimer = setTimeout(() => {
      this.groupTimer = null
      void this.commitGroup()
    }, this.cfg.groupWindowMs)
  }

  /**
   * One transaction for every append of the group: a row per batch (never per sample), the
   * stream rows, and any seal with its notification. Each caller is answered only after it
   * commits; if it throws, every caller of the group gets the error and nothing is stored.
   */
  private async commitGroup(): Promise<void> {
    const group = this.group
    if (group.length === 0) return
    this.group = []
    this.groupBytes = 0
    const sql = this.ctx.storage.sql
    let results: AppendResult[]
    let sealed = false
    try {
      results = this.ctx.storage.transactionSync(() => {
        const out: AppendResult[] = []
        const touched = new Set<string>()
        for (const p of group) {
          const { req } = p
          // `logged` mode created the stream before the append joined (and only a stream that
          // accepts joins); `lazy` creates it here, with its first batch, as before D61.
          const s = this.streams.get(req.tenant) ?? (this.mode() === 'lazy' ? this.createStream(req.tenant, req.epoch) : null)
          if (!s || !this.accepts(s)) {
            out.push(this.registeringRefusal(req.tenant))
            continue
          }
          if (req.epoch > s.epoch) {
            s.epoch = req.epoch
            sql.exec(`UPDATE stream SET epoch = ? WHERE tenant = ?`, s.epoch, req.tenant)
          }
          const seq = s.nextSeq
          sql.exec(
            `INSERT INTO batch (tenant, seq, fingerprint, rows, bytes, at, payload, min_ts, max_ts, rate) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            req.tenant, seq, req.fingerprint, req.rows, p.bytes, p.now, req.payload, p.bounds?.minTs ?? null, p.bounds?.maxTs ?? null, req.bytesPerSecond ?? null,
          )
          s.nextSeq = seq + 1
          s.bufferedBytes += p.bytes
          s.unsealedBytes += p.bytes
          s.oldestUnsealedAt ??= p.now
          this.totalBytes += p.bytes
          touched.add(req.tenant)
          out.push({ status: 'ok', incarnation: s.incarnation, seq, duplicate: false })
        }
        for (const tenant of touched) {
          const s = this.streams.get(tenant)!
          if (s.unsealedBytes >= this.cfg.sealBytes && this.sealStream(tenant, s)) sealed = true
        }
        return out
      })
    } catch (e) {
      // Rolled back: memory may have moved with it, so it is rebuilt from storage.
      this.load()
      this.settle(group)
      for (const p of group) {
        p.reject(e)
        for (const j of p.joined) j.reject(e)
      }
      return
    }
    // The rate levels (D85) learn the bytes just stored that carried a rate, before any await (a
    // level not built yet reads them from the rows).
    group.forEach((p, i) => {
      const r = results[i]!
      if (r.status !== 'ok' || r.duplicate || p.req.bytesPerSecond === undefined) return
      const b = this.rates.get(p.req.tenant)
      if (b) this.charge(b, p.now, p.bytes, p.req.bytesPerSecond)
    })
    this.counters.groups++
    this.counters.committed += group.length
    this.counters.maxGroup = Math.max(this.counters.maxGroup, group.length)
    try {
      if (sealed) await this.deliver()
      await this.arm()
    } finally {
      // The answers go out now; the runtime holds each until the transaction is durable.
      this.settle(group)
      group.forEach((p, i) => {
        p.resolve(results[i]!)
        for (const j of p.joined) j.resolve(results[i]!)
      })
    }
  }

  private settle(group: Pending[]): void {
    this.inFlight -= group.length
    for (const p of group) this.pendingBytes -= p.bytes
  }

  /** Fix every unsealed batch of one stream as a segment. Durable before anything reads it. */
  private sealStream(tenant: string, s: Stream): Segment | null {
    const lo = s.sealedThrough + 1
    const hi = s.nextSeq - 1
    if (hi < lo) return null
    const sql = this.ctx.storage.sql
    const agg = sql.exec(`SELECT SUM(bytes) AS bytes, SUM(rows) AS rows FROM batch WHERE tenant = ? AND seq BETWEEN ? AND ?`, tenant, lo, hi).one()
    const now = Date.now()
    sql.exec(`INSERT INTO segment (tenant, seq_lo, seq_hi, bytes, rows, sealed_at) VALUES (?, ?, ?, ?, ?, ?)`, tenant, lo, hi, agg.bytes, agg.rows, now)
    sql.exec(`UPDATE stream SET sealed_through = ? WHERE tenant = ?`, hi, tenant)
    // The notification is part of the seal: same synchronous block, so same transaction.
    sql.exec(`INSERT INTO notify (tenant, due) VALUES (?, ?) ON CONFLICT (tenant) DO UPDATE SET due = excluded.due`, tenant, now)
    s.sealedThrough = hi
    s.unsealedBytes = 0
    s.oldestUnsealedAt = null
    return { tenant, incarnation: s.incarnation, seqLo: lo, seqHi: hi, bytes: agg.bytes as number, rows: agg.rows as number }
  }

  async seal(tenant: string): Promise<Segment | null> {
    if (this.refusal) this.refused()
    // Appends waiting in the open group are committed first: a seal covers what was acknowledged before it.
    if (this.group.length > 0) await this.flushGroup()
    const s = this.streams.get(tenant)
    const seg = s ? this.ctx.storage.transactionSync(() => this.sealStream(tenant, s)) : null
    if (seg) {
      await this.deliver()
      await this.arm()
    }
    return seg
  }

  /** Commit the open group now (and wait for it). */
  private async flushGroup(): Promise<void> {
    if (this.groupTimer !== null) clearTimeout(this.groupTimer)
    this.groupTimer = null
    await this.commitGroup()
  }

  /**
   * Hand one seal notification to its transport. This is the only place that knows the
   * transport is a Queue; see README, "Flush triggering", for why and what to change to
   * make it something else.
   */
  protected async announce(msg: FlushMessage): Promise<void> {
    if (this.env.FLUSH_QUEUE) await this.env.FLUSH_QUEUE.send(msg)
  }

  /**
   * Send every due notification and keep the pending marker true. A notification that
   * cannot be sent stays in the outbox and is retried by the alarm; one that was sent
   * twice is harmless (flush is idempotent).
   */
  private async deliver(): Promise<void> {
    const sql = this.ctx.storage.sql
    const now = Date.now()
    const name = this.ctx.id.name ?? ''
    for (const r of sql.exec(`SELECT tenant, due FROM notify WHERE due <= ? ORDER BY tenant`, now).toArray()) {
      const tenant = r.tenant as string
      try {
        await this.announce({ v: FLUSH_MESSAGE_VERSION, tenant, shard: name })
        // `due` is part of the key: a seal that happened during the send keeps its own row.
        sql.exec(`DELETE FROM notify WHERE tenant = ? AND due = ?`, tenant, r.due)
      } catch {
        sql.exec(`UPDATE notify SET due = ? WHERE tenant = ? AND due = ?`, now + this.cfg.notifyRetryMs, tenant, r.due)
      }
    }
    if (!this.marked && this.env.CONFIG && this.anyPending()) {
      try {
        await this.env.CONFIG.put(pendingMarkerKey(name), JSON.stringify({ since: now }))
        this.setMarked(true)
      } catch {
        // Retried by the alarm (`arm` keeps a deadline while segments are pending and unmarked).
      }
    }
  }

  private anyPending(): boolean {
    for (const [tenant, s] of this.streams) {
      if (holdsNothing(s)) continue
      if (this.ctx.storage.sql.exec(`SELECT 1 AS x FROM segment WHERE tenant = ? AND recorded_at IS NULL LIMIT 1`, tenant).toArray().length > 0) return true
    }
    return false
  }

  private setMarked(v: boolean): void {
    this.marked = v
    this.ctx.storage.sql.exec(`INSERT OR REPLACE INTO config (k, v) VALUES ('marker', ?)`, v ? '1' : '0')
  }

  /**
   * Tenants with sealed segments older than `olderThanMs` that their ledgers have not
   * recorded: what the sweep re-enqueues. When the shard has no pending segment at all it
   * removes its pending marker, so the next sweep does not wake it.
   */
  async pendingTenants(olderThanMs = 0): Promise<PendingTenant[]> {
    if (this.refusal) this.refused()
    const sql = this.ctx.storage.sql
    const out: PendingTenant[] = []
    const cutoff = Date.now() - olderThanMs
    for (const [tenant, s] of this.streams) {
      if (holdsNothing(s)) continue
      const r = sql.exec(`SELECT COUNT(*) AS n, MIN(sealed_at) AS oldest FROM segment WHERE tenant = ? AND recorded_at IS NULL`, tenant).one()
      if ((r.n as number) > 0 && (r.oldest as number) <= cutoff) out.push({ tenant, segments: r.n as number, oldestSealedAt: r.oldest as number })
    }
    if (this.marked && this.env.CONFIG && !this.anyPending()) {
      const key = pendingMarkerKey(this.ctx.id.name ?? '')
      // Believe the marker gone BEFORE deleting it (review R-6): from here a seal writes it
      // again itself (`deliver`), and if anything below fails the alarm does (`arm`).
      this.setMarked(false)
      await this.env.CONFIG.delete(key)
      // A seal during the delete may have written the marker just before the delete removed
      // it: write it once more. If that fails, `marked` stays false and the alarm retries.
      if (this.anyPending()) {
        try {
          await this.env.CONFIG.put(key, JSON.stringify({ since: Date.now() }))
          this.setMarked(true)
        } catch (e) {
          this.setMarked(false)
          await this.arm()
          throw e
        }
      }
    }
    return out
  }

  /** Sealed segments of one tenant that its ledger has not yet recorded. */
  async pendingSegments(tenant: string): Promise<Segment[]> {
    if (this.refusal) this.refused()
    const s = this.streams.get(tenant)
    if (!s) return []
    return this.ctx.storage.sql
      .exec(`SELECT seq_lo, seq_hi, bytes, rows FROM segment WHERE tenant = ? AND recorded_at IS NULL ORDER BY seq_lo`, tenant)
      .toArray()
      .map((r) => ({ tenant, incarnation: s.incarnation, seqLo: r.seq_lo as number, seqHi: r.seq_hi as number, bytes: r.bytes as number, rows: r.rows as number }))
  }

  /**
   * Payloads of one sealed segment, for the flush Worker. With `incarnation` (and `seqHi`),
   * null unless the stream is still that incarnation and the segment is exactly that range:
   * a flush that listed a segment before the shard lost its storage must not read the new
   * incarnation's batches under the old name (spec/README.md F12). Without them, as before.
   */
  async readSegment(tenant: string, seqLo: number, incarnation?: number, seqHi?: number): Promise<TailBatch[] | null> {
    if (this.refusal) this.refused()
    const s = this.streams.get(tenant)
    if (incarnation !== undefined && s?.incarnation !== incarnation) return null
    const sql = this.ctx.storage.sql
    const seg = sql.exec(`SELECT seq_hi FROM segment WHERE tenant = ? AND seq_lo = ?`, tenant, seqLo).toArray()[0]
    if (!seg || (seqHi !== undefined && seg.seq_hi !== seqHi)) return null
    return this.batches(tenant, seqLo, seg.seq_hi as number)
  }

  /** One batch whose rows are not known to be in files, whether its segment is sealed or not: what `setAside` is about. */
  async heldBatch(tenant: string, incarnation: number, seq: number): Promise<HeldBatch> {
    if (this.refusal) this.refused()
    const s = this.streams.get(tenant)
    if (!s || s.incarnation !== incarnation) return { status: 'incarnation_mismatch', incarnation: s?.incarnation ?? 0 }
    const r = this.ctx.storage.sql.exec(`SELECT rows, at, payload FROM batch WHERE tenant = ? AND seq = ? AND seq > ? AND payload IS NOT NULL`, tenant, seq, s.recordedThrough).toArray()[0]
    return r ? { status: 'ok', rows: r.rows as number, at: r.at as number, payload: new Uint8Array(r.payload as ArrayBuffer) } : { status: 'not_held' }
  }

  /**
   * Put an empty batch in the place of one that cannot be read (contracts/aside.ts; flush/src/aside.ts calls it).
   * The caller has judged the batch and written its bytes to `kept.key` in R2: `kept.sha256` must be of the
   * bytes held here, or nothing is done (`changed`). Its number, and its fingerprint, stay. What is lost is said here,
   * once: the change and the line are one synchronous step.
   */
  async setAside(tenant: string, incarnation: number, seq: number, kept: { sha256: string; key: string }): Promise<{ status: 'ok' } | { status: 'changed' } | Exclude<HeldBatch, { status: 'ok' }>> {
    const held = await this.heldBatch(tenant, incarnation, seq)
    if (held.status !== 'ok') return held
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', held.payload))].map((x) => x.toString(16).padStart(2, '0')).join('')
    if (digest !== kept.sha256) return { status: 'changed' }
    // The digest was awaited: the stream may have been flushed or replaced meanwhile.
    const s = this.streams.get(tenant)
    if (!s || s.incarnation !== incarnation) return { status: 'incarnation_mismatch', incarnation: s?.incarnation ?? 0 }
    if (seq <= s.recordedThrough) return { status: 'not_held' }
    const signal = /\/traces\/\d+$/.test(this.ctx.id.name ?? '') ? 2 : /\/logs\/\d+$/.test(this.ctx.id.name ?? '') ? 3 : 1
    const empty = emptyBatch(signal)
    const sql = this.ctx.storage.sql
    const done = this.ctx.storage.transactionSync(() => {
      const r = sql.exec(`SELECT bytes, rows, min_ts, max_ts FROM batch WHERE tenant = ? AND seq = ? AND payload = ?`, tenant, seq, held.payload).toArray()[0]
      if (!r) return null
      const freed = (r.bytes as number) - empty.byteLength
      sql.exec(`UPDATE batch SET payload = ?, bytes = ?, rows = 0, min_ts = NULL, max_ts = NULL WHERE tenant = ? AND seq = ?`, empty, empty.byteLength, tenant, seq)
      sql.exec(`UPDATE segment SET bytes = bytes - ?, rows = rows - ? WHERE tenant = ? AND seq_lo <= ? AND seq_hi >= ?`, freed, r.rows, tenant, seq, seq)
      return { freed, from: r.min_ts as number | null, to: r.max_ts as number | null }
    })
    if (!done) return { status: 'not_held' }
    s.bufferedBytes -= done.freed
    this.totalBytes -= done.freed
    if (seq > s.sealedThrough) s.unsealedBytes -= done.freed
    say('batch.set_aside', {
      shard: this.ctx.id.name, tenant, incarnation, seq, rows: held.rows, bytes: held.payload.byteLength, received: iso(held.at),
      ...(done.from !== null && done.to !== null ? { from: iso(done.from), to: iso(done.to) } : {}), key: kept.key,
    })
    return { status: 'ok' }
  }

  private batches(tenant: string, lo: number, hi: number): TailBatch[] {
    return this.ctx.storage.sql
      .exec(`SELECT seq, rows, payload FROM batch WHERE tenant = ? AND seq BETWEEN ? AND ? AND payload IS NOT NULL ORDER BY seq`, tenant, lo, hi)
      .toArray()
      .map((r) => ({ seq: r.seq as number, rows: r.rows as number, payload: new Uint8Array(r.payload as ArrayBuffer) }))
  }

  /**
   * The ledger has admitted every file of segments up to `throughSeq`, and that admission is
   * in its R2 log: `throughSeq` must come from the ledger's `loggedWatermarks()`, never from
   * `addUnit`'s answer (spec F8; the shard discards what is recorded). Must extend the
   * recorded prefix exactly at a segment boundary; anything else is refused unchanged.
   */
  async recorded(tenant: string, incarnation: number, throughSeq: number): Promise<RecordedResult> {
    if (this.refusal) this.refused()
    const s = this.streams.get(tenant)
    if (!s || s.incarnation !== incarnation) return { status: 'incarnation_mismatch', incarnation: s?.incarnation ?? 0 }
    if (throughSeq <= s.recordedThrough) return { status: 'ok', recordedThrough: s.recordedThrough }
    const sql = this.ctx.storage.sql
    const next = sql.exec(`SELECT seq_hi FROM segment WHERE tenant = ? AND seq_lo = ?`, tenant, s.recordedThrough + 1).toArray()[0]
    const boundary = sql.exec(`SELECT 1 AS ok FROM segment WHERE tenant = ? AND seq_hi = ?`, tenant, throughSeq).toArray()[0]
    if (!next || !boundary || throughSeq > s.sealedThrough) return { status: 'not_contiguous', recordedThrough: s.recordedThrough }
    const newly = sql.exec(`SELECT COALESCE(SUM(bytes), 0) AS b FROM batch WHERE tenant = ? AND seq > ? AND seq <= ? AND payload IS NOT NULL`, tenant, s.recordedThrough, throughSeq).one().b as number
    sql.exec(`UPDATE segment SET recorded_at = ? WHERE tenant = ? AND seq_hi <= ? AND recorded_at IS NULL`, Date.now(), tenant, throughSeq)
    sql.exec(`UPDATE stream SET recorded_through = ? WHERE tenant = ?`, throughSeq, tenant)
    s.recordedThrough = throughSeq
    s.retainedBytes += newly
    await this.arm()
    return { status: 'ok', recordedThrough: throughSeq }
  }

  /**
   * Rows of ONE tenant above a ledger watermark. If the shard has already discarded rows
   * the caller would need, it says so instead of returning a result with a hole in it.
   *
   * Without `opts` (the form every caller used before D48): every batch above `aboveSeq`, whole,
   * in one answer. With `opts`: only the rows the filter keeps (signals, time range, metric names,
   * exact label values, a range of series keys), in pages of at most `maxBytes`, each with `page`;
   * `page.next` continues the read where it stopped, through the same `through`. A page never
   * holds part of a batch's kept rows: if they alone exceed `maxBytes` the answer is
   * `page_limit`. Every page checks the discard fence against the read's watermark: rows
   * above it discarded since the first page refuse the rest (`stale_watermark`), even rows
   * already returned (stricter than needed, and simple).
   *
   * Signals (2026-11-19, `TailFilter.signals`): the shards of `{pool}/traces` and `{pool}/logs`
   * hold span and log batches (contracts/BATCH.md, "Streams per signal"). A filtered read keeps
   * only the signals it names; the series fields select metric rows only, and a span or log batch
   * the read admits is returned whole. The time range selects metric rows, and (D72) span and
   * log batches whole by the bounds recorded at append: one wholly outside the range is skipped,
   * decided from the index `batch_time` without reading its payload, and one without bounds is
   * kept. A read that admits only metric batches (`signals: [1]`) looks at no bounds and reads as
   * before D72 (re-check of D72, r2-m-2). One call considers at most `tailScanMaxBatches` batches, skipped ones included, and
   * examines at most `tailScanMaxBytes` of them (review of D72, M-1). A metrics read should pass
   * `signals: [1]`: a shard of an earlier release ignores the field and refuses (throws) on a
   * span or log batch, so a caller must also read only its signal's shards by name.
   */
  async tailRead(tenant: string, incarnation: number, aboveSeq: number, opts?: TailReadOptions): Promise<TailResult> {
    if (this.refusal) this.refused()
    // Appends waiting in the open group are not acknowledged yet, so not visible either.
    const s = this.streams.get(tenant)
    if (!s) {
      // No stream here. A caller that names one (an incarnation the ledger registered) is
      // told the shard does not hold it, so the loss shows instead of an empty tail (review
      // R-10); one that names none (0) and so expects nothing gets nothing.
      if (incarnation !== 0) {
        if (!this.ledgerNs) return { status: 'incarnation_mismatch', incarnation: 0 }
        // D61: the shard lost the stream the plan names. Refusing alone would refuse every
        // later query for as long as the ledger names the lost stream, which is until the
        // tenant writes here again (spec F6, `LIVE_impl`). So: start a fresh stream (the row
        // first, before any await, so concurrent reads are answered with the same one), newer
        // than the one named, register it, and name it. The next plan names it; read from 0 it
        // is empty, which is right: it holds nothing acknowledged.
        const fresh = this.createStream(tenant, 0, incarnation)
        await this.register(tenant)
        return { status: 'incarnation_mismatch', incarnation: this.streams.get(tenant)?.incarnation ?? fresh.incarnation }
      }
      const empty: TailResult = { status: 'ok', incarnation: 0, through: aboveSeq, batches: [] }
      return opts === undefined ? empty : { ...empty, page: { v: TAIL_READ_VERSION, next: null, scannedBatches: 0, scannedBytes: 0 } }
    }
    if (s.incarnation !== incarnation) return { status: 'incarnation_mismatch', incarnation: s.incarnation }
    if (aboveSeq < s.discardedThrough) return { status: 'stale_watermark', incarnation, discardedThrough: s.discardedThrough }
    if (opts === undefined) return { status: 'ok', incarnation, through: s.nextSeq - 1, batches: this.batches(tenant, aboveSeq + 1, s.nextSeq - 1) }
    return this.tailPage(tenant, s, aboveSeq, opts)
  }

  /** One page of a filtered tail read (`tailRead` with options), the stream and its fence already checked. */
  private tailPage(tenant: string, s: Stream, aboveSeq: number, opts: TailReadOptions): TailResult {
    if (typeof opts !== 'object' || opts === null) return { status: 'invalid', reason: 'options must be an object' }
    const v = opts.v ?? 1
    if (!Number.isSafeInteger(v) || v < 1) return { status: 'invalid', reason: 'v must be a positive integer' }
    if (v > TAIL_READ_VERSION) return { status: 'unsupported_version', version: v, supported: TAIL_READ_VERSION }
    const f = compileFilter(opts)
    if ('invalid' in f) return { status: 'invalid', reason: f.invalid }
    const maxBytes = opts.maxBytes ?? TAIL_PAGE_MAX_BYTES
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) return { status: 'invalid', reason: 'maxBytes must be a positive integer' }
    const limit = Math.min(maxBytes, TAIL_PAGE_MAX_BYTES)
    const binding = { t: fnv64(tenant), f: fnv64(f.canonical) }
    let through = s.nextSeq - 1
    let from = aboveSeq + 1
    if (opts.cursor !== undefined) {
      const c = decodeCursor(opts.cursor)
      if ('unsupported' in c) return { status: 'unsupported_version', version: c.unsupported, supported: TAIL_READ_VERSION }
      if ('invalid' in c) return { status: 'invalid', reason: c.invalid }
      // A cursor continues one read: the same tenant, stream, watermark and filter.
      if (c.t !== binding.t || c.inc !== s.incarnation || c.above !== aboveSeq || c.f !== binding.f || c.seq <= aboveSeq || c.seq > c.through + 1) {
        return { status: 'invalid', reason: 'the cursor belongs to another read (tenant, incarnation, watermark or filter differ)' }
      }
      through = c.through
      from = c.seq
      // (A discard above the read's watermark since its first page was refused by `tailRead`.)
    }
    const batches: TailBatch[] = []
    let bytes = 0
    let scannedBatches = 0
    let scannedBytes = 0
    let next: number | null = null
    // Row by row from SQLite (nothing is awaited here), so the page holds what it returns and
    // one stored batch, not the tail. One call considers the batches `from … upto`, at most
    // `tailScanMaxBatches` of them, and examines at most `tailScanMaxBytes` of those; the rest is
    // the next page's (D48; review of D72, M-1). With a time range, in a read that admits span or
    // log batches (`f.byBounds`), a span or log batch whose recorded bounds lie wholly outside the
    // range (D72) is skipped in SQL, decided from the index `batch_time` (`TIMED_TAIL_SQL`), never
    // from the row: its payload is not read. A batch without bounds (a metric batch, or one stored
    // before schema 3 or by the release before) has no entry there and is always read; `filterBatch`
    // decides as before. A skipped batch is not examined: it counts in neither `scannedBatches` nor
    // `scannedBytes`. Every other read, a metrics query's ranged read included, runs the statement
    // it ran before D72 (`PLAIN_TAIL_SQL`): it could skip nothing, and the index lookup is a second
    // row read (billed) per batch (re-check of D72, r2-m-2).
    const upto = Math.min(through, from + Math.max(1, this.cfg.tailScanMaxBatches) - 1)
    const rows = f.byBounds
      ? this.ctx.storage.sql.exec(TIMED_TAIL_SQL, tenant, from, upto, ...this.skipArgs(tenant, f))
      : this.ctx.storage.sql.exec(PLAIN_TAIL_SQL, tenant, from, upto)
    for (const r of rows) {
      // (Checked here, not in `TIMED_TAIL_SQL`: there it would read every row's record, skipped ones too.)
      if (r.payload === null) continue
      const seq = r.seq as number
      if (scannedBytes >= this.cfg.tailScanMaxBytes) {
        next = seq
        break
      }
      const payload = new Uint8Array(r.payload as ArrayBuffer)
      scannedBatches++
      scannedBytes += payload.byteLength
      let kept: { bytes: Uint8Array; rows: number } | null
      try {
        kept = f.all ? { bytes: payload, rows: r.rows as number } : filterBatch(payload, f)
      } catch (e) {
        // An acknowledged batch this code cannot read is never skipped: the read fails.
        if (e instanceof UnreadableBatch) throw new Error(`shard: tail of ${tenant}: batch ${seq} is unreadable (${e.message})`)
        throw e
      }
      if (!kept) continue
      if (bytes + kept.bytes.byteLength > limit) {
        if (batches.length === 0) return { status: 'page_limit', seq, bytes: kept.bytes.byteLength, maxBytes: limit, last: this.lastKept(tenant, f, seq, through) }
        next = seq
        break
      }
      batches.push({ seq, rows: kept.rows, payload: kept.bytes })
      bytes += kept.bytes.byteLength
    }
    // The call's batches ended before the tail's: the next page starts after them.
    if (next === null && upto < through) next = upto + 1
    const page: TailPage = {
      v: TAIL_READ_VERSION,
      next: next === null ? null : encodeCursor({ inc: s.incarnation, above: aboveSeq, through, seq: next, ...binding }),
      scannedBatches,
      scannedBytes,
    }
    return { status: 'ok', incarnation: s.incarnation, through, batches, page }
  }

  /** The arguments of `SKIPPED_BY_BOUNDS`: the tenant, then the read's range as SQL integers. */
  private skipArgs(tenant: string, f: CompiledFilter): [string, number, number] {
    return [tenant, Math.max(f.minTs, Number.MIN_SAFE_INTEGER), Math.min(f.maxTs, Number.MAX_SAFE_INTEGER)]
  }

  /**
   * `page_limit`'s `last` (review of D72, n-1): true when no batch after `seq`, up to `through`, can
   * hold a row this read keeps by its time bounds, so the batch's bytes complete the read. Without
   * a time range, or in a read that admits no span or log batch (nothing is skipped by bounds), only
   * `through` itself is last. Otherwise the batches after `seq` the range does not skip are looked
   * for in the index (no payload is read), at most `tailScanMaxBatches` of them: false when one is
   * found, or when the look stops before `through`.
   */
  private lastKept(tenant: string, f: CompiledFilter, seq: number, through: number): boolean {
    if (seq >= through) return true
    if (!f.byBounds) return false
    const upto = Math.min(through, seq + Math.max(1, this.cfg.tailScanMaxBatches))
    const kept = this.ctx.storage.sql
      .exec(`SELECT b.seq AS seq FROM batch AS b WHERE b.tenant = ? AND b.seq > ? AND b.seq <= ? AND NOT ${SKIPPED_BY_BOUNDS} LIMIT 1`, tenant, seq, upto, ...this.skipArgs(tenant, f))
      .toArray()
    return kept.length === 0 && upto === through
  }

  /**
   * What an append does before it is accepted, without a batch (D61): the tenant's stream in
   * this shard exists (a fresh incarnation if the shard holds none) and its registration is
   * asked of the ledger once, unless already confirmed (awaited: the wait for a slot, then
   * `registerFirstTimeoutMs`, or `registerTimeoutMs` if it has been asked before);
   * the rest goes on in the background. For the janitor, which needs a shard that lost a stream
   * to start and register a fresh one so the old incarnation's files can be judged dead (spec
   * F16), and for a map change or a new tenant, which can register every new slot before
   * senders write to it (review m-4). Holds no payload; not bounded by D37.
   */
  async ensureStream(tenant: string): Promise<EnsureStreamResult> {
    if (this.refusal) this.refused()
    if (typeof tenant !== 'string' || !TENANT_ID.test(tenant)) throw new Error('shard: tenant id must match [A-Za-z0-9_-]{1,64}')
    let s = this.streams.get(tenant)
    if (!this.ledgerNs) return { incarnation: s?.incarnation ?? 0, registered: s?.registered ?? false }
    s ??= this.createStream(tenant, 0)
    if (!s.registered) await this.register(tenant)
    const now = this.streams.get(tenant) ?? s
    return { incarnation: now.incarnation, registered: now.registered }
  }

  // ───────────────────────────── registration (D61) ─────────────────────────────

  private newRegistration(incarnation: number, now: number): Registration {
    return { incarnation, since: now, attempts: 0, asked: null, at: now, failingSince: null, inFlight: null, fault: null, reported: false }
  }

  /** The registration schedule of this stream's incarnation. */
  private registration(tenant: string, s: Stream): Registration {
    let r = this.regs.get(tenant)
    if (!r || r.incarnation !== s.incarnation) this.regs.set(tenant, (r = this.newRegistration(s.incarnation, Date.now())))
    return r
  }

  /** Start a registration call for this stream if none is in flight and it is time to ask again. Never waits. */
  private kick(tenant: string): void {
    const s = this.streams.get(tenant)
    if (!this.ledgerNs || !s || s.registered) return
    const r = this.registration(tenant, s)
    if (r.inFlight === null && this.pauseLeft(r, Date.now()) === 0) void this.register(tenant)
  }

  /** How long until this registration's ledger may be asked again. Longer than the longest pause: the clock has stepped back since, and nobody waits for it to catch up. */
  private pauseLeft(r: Registration, now: number): number {
    const left = r.at - now
    return left > this.cfg.registerBackoffMaxMs ? 0 : Math.max(0, left)
  }

  /**
   * One registration call for this stream (single-flight: a caller during a call gets that
   * call's answer). Resolves true once the ledger has answered it as logged; never throws.
   */
  private register(tenant: string): Promise<boolean> {
    const s = this.streams.get(tenant)
    if (!s) return Promise.resolve(false)
    if (s.registered) return Promise.resolve(true)
    const ns = this.ledgerNs
    if (!ns) return Promise.resolve(false)
    const r = this.registration(tenant, s)
    if (r.inFlight) return r.inFlight
    const call = this.callLedger(tenant, r, ns).finally(() => {
      if (r.inFlight === call) r.inFlight = null
    })
    r.inFlight = call
    this.ctx.waitUntil(call)
    return call
  }

  private async callLedger(tenant: string, r: Registration, ns: DurableObjectNamespace<Ledger>): Promise<boolean> {
    const name = this.ctx.id.name ?? ''
    // If this call is lost with the instance, the alarm makes it again after this (set before
    // the call: the runtime sends nothing out until the alarm's write is durable).
    r.at = this.lostBy(Date.now())
    await this.armBy(r.at).catch(() => undefined)
    let logged = false
    let failed = false
    const turn: Turn = r.failingSince !== null ? FAILING : r.attempts > 0 ? ANSWERED : NEW
    await this.acquire(turn)
    try {
      r.asked ??= Date.now()
      const patience = r.attempts === 0 ? Math.min(this.cfg.registerFirstTimeoutMs, this.cfg.registerTimeoutMs) : this.cfg.registerTimeoutMs
      r.attempts++
      this.counters.registerCalls++
      const ledger = ns.get(ns.idFromName(tenant))
      try {
        const answer = await within(ledger.registerStream({ shard: name, incarnation: r.incarnation }), patience, `the ledger of ${tenant}`)
        // A ledger of a release before D61 sends no `logged`: not logged (contracts/ledger.ts).
        logged = answer.logged === true
        r.fault = null
      } catch (e) {
        failed = true
        r.fault = fault(e)
        // Only a ledger that said no may have a higher incarnation; one that said nothing is not asked a second thing.
        if (!(e instanceof Silence)) await this.lowerThanLedger(tenant, r, ledger)
      }
    } finally {
      this.releaseRegSlot(turn)
    }
    if (logged) this.confirm(tenant, r.incarnation)
    else this.askAgain(tenant, r, failed)
    // What is left to ask about this stream (`lowerThanLedger` may have begun it anew) needs the alarm
    // by then. After the last registration, the alarm that was there for them may have nothing to do.
    const left = this.regs.get(tenant)
    if (left) await this.armBy(left.at).catch(() => undefined)
    else if (this.regs.size === 0) await this.arm().catch(() => undefined)
    return logged
  }

  /** When a call that starts at `now`, or still waits then, is taken for lost with its instance. */
  private lostBy(now: number): number {
    return now + this.cfg.registerTimeoutMs + this.cfg.registerBackoffMs
  }

  /** The ledger answered this incarnation's registration as logged: remember it (one row write), and stop scheduling it. */
  private confirm(tenant: string, incarnation: number): void {
    const s = this.streams.get(tenant)
    if (!s || s.incarnation !== incarnation) return
    if (!s.registered) {
      this.ctx.storage.sql.exec(`UPDATE stream SET registered = ? WHERE tenant = ? AND incarnation = ?`, incarnation, tenant, incarnation)
      s.registered = true
    }
    const r = this.regs.get(tenant)
    if (r?.incarnation !== incarnation) return
    this.regs.delete(tenant)
    if (r.reported) say('shard.registration', { state: 'over', since: iso(r.since), shard: this.ctx.id.name, tenant, incarnation, calls: r.attempts })
  }

  /**
   * When to ask this registration's ledger again. "Not logged yet" is no failure: a quarter of the time it
   * has taken so far (the wait for the first slot not counted), so the shard learns of it at most that much
   * late and a ledger that cannot log for long is asked less and less. After errors, as long as they have gone on, which doubles the wait. Both
   * go by the time and not by the number of calls, since control and readers ask too (`ensureStream`).
   */
  private askAgain(tenant: string, r: Registration, failed: boolean): void {
    const now = Date.now()
    r.failingSince = failed ? (r.failingSince ?? now) : null
    const wait = r.failingSince === null ? (now - (r.asked ?? r.since)) / 4 : now - r.failingSince
    r.at = now + Math.min(this.cfg.registerBackoffMaxMs, Math.max(this.cfg.registerBackoffMs, Math.round(wait)))
    if (!r.reported && now - r.since >= this.cfg.registerAlertMs && this.regs.get(tenant) === r) {
      r.reported = true
      const s = this.streams.get(tenant)
      // Its writes are refused until it is logged, unless it holds rows from before D61: then it keeps accepting.
      const refusing = !(s && s.nextSeq > 1)
      say('shard.registration', { state: 'starts', since: iso(r.since), shard: this.ctx.id.name, tenant, incarnation: r.incarnation, calls: r.attempts, refusing, ...r.fault })
    }
  }

  /**
   * S5 (spec/README.md): the ledger refuses an incarnation lower than its own for good, which
   * after a storage loss across a clock step back is this new stream's. A stream that holds
   * nothing acknowledged (never registered, no batch) can start again above the ledger's
   * incarnation, read from `loggedWatermarks()`, without losing anything (review m-7). One
   * that holds rows (made before D61) cannot be renumbered; it stays refused by the ledger and
   * is reported, as before D61.
   */
  private async lowerThanLedger(tenant: string, r: Registration, ledger: DurableObjectStub<Ledger>): Promise<void> {
    const name = this.ctx.id.name ?? ''
    const s = this.streams.get(tenant)
    if (!s || s.registered || s.incarnation !== r.incarnation || s.nextSeq !== 1) return
    let theirs: number | undefined
    try {
      theirs = (await within(ledger.loggedWatermarks(), this.cfg.registerTimeoutMs, `the ledger of ${tenant}`)).find((w) => w.shard === name)?.incarnation
    } catch {
      return // the ledger cannot say: try the registration again later
    }
    if (theirs === undefined || theirs <= r.incarnation || !Number.isSafeInteger(theirs + 1)) return // some other failure
    // Judged again after the await: still the same new stream, still holding nothing.
    if (this.streams.get(tenant) !== s || s.registered || s.incarnation !== r.incarnation || s.nextSeq !== 1 || this.group.some((p) => p.req.tenant === tenant)) return
    const fresh = theirs + 1
    this.ctx.storage.sql.exec(`UPDATE stream SET incarnation = ?, registered = 0 WHERE tenant = ? AND incarnation = ?`, fresh, tenant, s.incarnation)
    // A clock that stepped back across a storage loss (spec S5); nothing acknowledged is lost by it.
    say('shard.stream_restarted', { shard: name, tenant, incarnation: s.incarnation, ledger: theirs, next: fresh })
    s.incarnation = fresh
    this.regs.set(tenant, this.newRegistration(fresh, Date.now()))
  }

  /**
   * A slot among `maxRegistrations` registration calls in flight (review m-5). New streams and those whose
   * ledger has answered before take turns: one more call usually opens the latter, but a ledger that cannot
   * log answers "not yet" again and again. A ledger that failed the last time comes after both, and such
   * calls leave a quarter of the slots free. So a new tenant waits for the first call of each new one before
   * it, which is short (`registerFirstTimeoutMs`), and for no more calls of others than that.
   */
  private acquire(turn: Turn): Promise<void> {
    return new Promise<void>((resolve) => {
      this.regWaiters[turn].push(resolve)
      this.nextRegistrations()
    })
  }

  private releaseRegSlot(turn: Turn): void {
    this.regSlots.all--
    if (turn === FAILING) this.regSlots.failing--
    this.nextRegistrations()
  }

  private nextRegistrations(): void {
    const slots = Math.max(1, this.cfg.maxRegistrations)
    const forFailing = Math.max(1, slots - Math.ceil(slots / 4))
    while (this.regSlots.all < slots) {
      const other = this.regTurn === NEW ? ANSWERED : NEW
      const turn = this.regWaiters[this.regTurn].length > 0 ? this.regTurn : other
      let go = this.regWaiters[turn].shift()
      if (go) {
        this.regTurn = turn === NEW ? ANSWERED : NEW
      } else if (this.regSlots.failing < forFailing) {
        go = this.regWaiters[FAILING].shift()
        if (go) this.regSlots.failing++
      }
      if (!go) return
      this.regSlots.all++
      go()
    }
  }

  /** Per-stream state, for the ledger, for tests and for operators. */
  async describe(tenant: string): Promise<(Stream & { totalBytes: number }) | null> {
    if (this.refusal) this.refused()
    const s = this.streams.get(tenant)
    return s ? { ...s, totalBytes: this.totalBytes } : null
  }

  /**
   * The alarm by `at`, the deadline of one registration, just written down. The other deadlines have
   * theirs, so they are looked at (`arm`) only when the alarm has to move: a shard may have as many
   * registrations waiting as it has streams.
   */
  private async armBy(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm()
    if (current === null || current > at + ALARM_SLACK_MS) await this.arm()
  }

  /** One alarm for the whole shard, set to the earliest deadline, and absent when idle. */
  private async arm(): Promise<void> {
    this.rearm = false
    // Read before the deadline is worked out: nothing is awaited between that and setting the alarm, so
    // when two of these run at once, the one that sets it last knows the deadlines of both.
    const current = await this.ctx.storage.getAlarm()
    let due = Infinity
    for (const s of this.streams.values()) {
      if (s.oldestUnsealedAt !== null) due = Math.min(due, s.oldestUnsealedAt + this.cfg.sealAgeMs)
    }
    for (const e of this.windows.values()) {
      if (e.dirtySince !== null) due = Math.min(due, e.dirtySince + this.cfg.seriesPersistMs)
    }
    const sql = this.ctx.storage.sql
    // A notification still in the outbox, or a pending marker that could not be written.
    for (const [tenant, s] of this.streams) {
      if (holdsNothing(s)) continue
      const unsent = sql.exec(`SELECT MIN(due) AS at FROM notify WHERE tenant = ?`, tenant).one().at as number | null
      if (unsent !== null) due = Math.min(due, unsent)
      const rec = sql
        .exec(`SELECT MIN(recorded_at) AS at FROM segment WHERE tenant = ? AND recorded_at IS NOT NULL AND seq_hi > ?`, tenant, s.discardedThrough)
        .one().at as number | null
      if (rec !== null) due = Math.min(due, rec + this.cfg.retainRecordedMs)
    }
    if (!this.marked && this.env.CONFIG && this.anyPending()) due = Math.min(due, Date.now() + this.cfg.notifyRetryMs)
    for (const at of this.fingerprintsFrom.values()) due = Math.min(due, this.forgetAt(at))
    // A registration's next call (or the deadline of one in flight): the same one alarm (D61).
    for (const r of this.regs.values()) due = Math.min(due, r.at)
    if (due === Infinity) {
      if (current !== null) await this.ctx.storage.deleteAlarm()
    } else if (current === null || Math.abs(current - due) > ALARM_SLACK_MS) {
      await this.ctx.storage.setAlarm(Math.max(due, Date.now() + 1))
    }
  }

  /**
   * Discard the payloads of `tenant`'s recorded segments through `hi` (a recorded segment's
   * `seq_hi`): the alarm's step 2 once they are `retainRecordedMs` old, or at once when an append
   * needs the room (D82). Synchronous: the fence moves in the same transaction as the payloads
   * go, so a tail read that would need them answers `stale_watermark`. Returns the bytes freed.
   */
  private discardThrough(tenant: string, s: Stream, hi: number): number {
    if (hi <= s.discardedThrough || hi > s.recordedThrough) return 0
    const sql = this.ctx.storage.sql
    // From the last discard on: the rows before it are only kept to recognise a retry, and reading
    // those here would cost every discard the tenant's last 15 minutes.
    const lo = s.discardedThrough
    const freed = sql.exec(`SELECT COALESCE(SUM(bytes), 0) AS b, MIN(at) AS at FROM batch WHERE tenant = ? AND seq > ? AND seq <= ? AND payload IS NOT NULL`, tenant, lo, hi).one()
    // All three or none: the next discard starts above the mark, so it would not find a payload left below it.
    this.ctx.storage.transactionSync(() => {
      sql.exec(`UPDATE stream SET discarded_through = ? WHERE tenant = ?`, hi, tenant)
      sql.exec(`UPDATE batch SET payload = NULL WHERE tenant = ? AND seq > ? AND seq <= ? AND payload IS NOT NULL`, tenant, lo, hi)
      sql.exec(`DELETE FROM segment WHERE tenant = ? AND seq_hi <= ?`, tenant, hi)
    })
    s.discardedThrough = hi
    s.bufferedBytes -= freed.b as number
    s.retainedBytes = Math.max(0, s.retainedBytes - (freed.b as number))
    this.totalBytes -= freed.b as number
    if (freed.at !== null) this.fingerprintsFrom.set(tenant, Math.min(this.fingerprintsFrom.get(tenant) ?? Infinity, freed.at as number))
    return freed.b as number
  }

  /**
   * When an alarm is set for the rows from `oldest` on: once it has been kept `fingerprintTtlMs`, and
   * a group of a `FORGET_GROUPS`th of that has gathered behind it. An alarm for each row alone would
   * be as many alarms as the tenant sent requests. An alarm that runs earlier for another reason
   * drops what is due by then.
   */
  private forgetAt(oldest: number): number {
    return oldest + this.cfg.fingerprintTtlMs + Math.floor(this.cfg.fingerprintTtlMs / FORGET_GROUPS)
  }

  /**
   * Drop the rows of `tenant` that are kept only to recognise a retry (their payload is given up)
   * and have been for `fingerprintTtlMs`. Those rows are the stream's first, through
   * `discardedThrough`, in the order they came: this reads the rows it drops and one more, whatever
   * the tenant sent in the last 15 minutes. After a clock step back a row can be older than the one
   * before it; it is then kept until that one goes, never dropped early.
   */
  private forget(tenant: string, s: Stream, now: number): void {
    const sql = this.ctx.storage.sql
    const kept = sql
      .exec(`SELECT seq, at FROM batch WHERE tenant = ? AND seq <= ? AND at + ? > ? ORDER BY seq LIMIT 1`, tenant, s.discardedThrough, this.cfg.fingerprintTtlMs, now)
      .toArray()[0]
    sql.exec(`DELETE FROM batch WHERE tenant = ? AND seq < ?`, tenant, kept ? (kept.seq as number) : s.discardedThrough + 1)
    if (kept) this.fingerprintsFrom.set(tenant, kept.at as number)
    else this.fingerprintsFrom.delete(tenant)
  }

  /** Housekeeping. Idempotent: alarms are at-least-once. */
  async alarm(): Promise<void> {
    if (this.refusal) {
      await this.ctx.storage.setAlarm(Date.now() + this.refusal.retryAfterMs)
      return
    }
    const now = Date.now()
    const sql = this.ctx.storage.sql
    // 0. Save series windows that changed. Two rows per stream, whole buckets (never a row per id).
    for (const [tenant, e] of this.windows) {
      if (e.dirtySince === null || e.dirtySince + this.cfg.seriesPersistMs > now) continue
      e.w.rotate(now)
      const buckets = e.w.save()
      for (const [bucket, data] of buckets) sql.exec(`INSERT OR REPLACE INTO series_window (tenant, bucket, data) VALUES (?, ?, ?)`, tenant, bucket, data)
      sql.exec(`DELETE FROM series_window WHERE tenant = ? AND bucket < ?`, tenant, buckets[0]![0])
      e.dirtySince = null
    }
    for (const [tenant, s] of this.streams) {
      if (holdsNothing(s)) continue
      // 1. Seal streams whose oldest unsealed batch has waited long enough.
      if (s.oldestUnsealedAt !== null && s.oldestUnsealedAt + this.cfg.sealAgeMs <= now) this.sealStream(tenant, s)
      // 2. Discard payloads of segments recorded longer ago than the retention window.
      const hi = sql
        .exec(`SELECT MAX(seq_hi) AS hi FROM segment WHERE tenant = ? AND recorded_at IS NOT NULL AND recorded_at + ? <= ? AND seq_hi > ?`,
          tenant, this.cfg.retainRecordedMs, now, s.discardedThrough)
        .one().hi as number | null
      if (hi !== null) this.discardThrough(tenant, s, hi)
      // 3. Forget fingerprints of discarded batches once clients can no longer be retrying
      //    (per tenant, as every statement on tenant data is: AGENTS.md, review R-12). The alarm is
      //    set for a group of them (`forgetAt`), but whatever it runs for, it drops what is due of
      //    every tenant, so that the tenants of a shard share alarms.
      const oldest = this.fingerprintsFrom.get(tenant)
      if (oldest !== undefined && oldest + this.cfg.fingerprintTtlMs <= now) this.forget(tenant, s, now)
    }
    // 4. Seals made above, and anything a previous attempt could not send.
    await this.deliver()
    // 5. Registrations to ask about again, and those whose call was lost with an instance (D61). One
    //    still in flight at its deadline (it waits for one of the `maxRegistrations` slots, or for a
    //    silent ledger) gets a new deadline: left in the past, the old one would be this alarm's next
    //    deadline, at once and again and again.
    const ask: string[] = []
    for (const [tenant, r] of this.regs) {
      if (r.at > now + ALARM_SLACK_MS) continue
      if (r.inFlight === null) ask.push(tenant)
      r.at = this.lostBy(now)
    }
    // The next alarm is set before any of these calls starts, and none is waited for: a silent ledger never
    // holds back a seal, a notice or a discard, nor for long the first write of another tenant (`acquire`).
    await this.arm()
    for (const tenant of ask) void this.register(tenant)
  }
}
