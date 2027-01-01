import type { Engine } from '../../contracts/engine'
import { type LedgerTable, METRIC_TABLES, TABLES, TENANT_ID } from '../../contracts/ledger'
import { MAINTENANCE_REQUEST_VERSION, type MaintenanceRequest, RETENTION_STALE_MAX_ATTEMPTS } from '../../contracts/maintenance'
import { type Fault, type Fields, PlainError, fault, iso, say, turn } from '../../contracts/say'
import { type CompactPolicy, type CompactRun, DEFAULT_POLICY, type EndedStep, type JobSummary, type StepOptions, compactTenant, filesOf, kindOf } from '../../compact/src/compact'
import type { FailedMerge } from '../../compact/src/failed'
import { FooterReads, KeptPrices } from '../../compact/src/price'
import type { FlushResult } from '../../flush/src/flush'
import { DEFAULT_DELETE_GRACE_MS, DEFAULT_ORPHAN_GRACE_MS, type ExpireResult, type JanitorEnv, type OrphanResult, type PublisherGate, type PurgeResult, expireTenant, purgeTenant, sweepOrphans } from '../../janitor/src/janitor'
import { NUDGE_TIMEOUT_MS, nudge } from '../../publisher/src/nudge'
import { readFailed, writeFailed } from './failed'

/**
 * Maintenance of one tenant's files, and what makes it run without anyone calling it. A run has
 * two halves:
 *
 *   tidyTenant     retention (expire), physical deletion of what the ledger calls deletable, now
 *                  and then the orphan sweep, and a nudge to the publisher;
 *   finishTenant   compaction, then the marker that says when to look again.
 *
 * The merges come last, and in a batch after the first half of EVERY tenant (`consumeMaintBatch`),
 * because they are what can end an invocation: a merge is by far the most CPU a run spends, and an
 * invocation past its CPU limit is stopped where it stands, with no chance to catch anything. So
 * whatever becomes of the merges, storage is freed and the rest is published. Nothing is lost by
 * the order: what a merge removes waits an hour before it may be deleted (`DEFAULT_DELETE_GRACE_MS`),
 * and a run that merged something nudges the publisher once more. A message that is delivered again
 * may follow an invocation that a merge ended, so its batch does one merge in all, a smaller one each
 * time, and a merge that may take long is noted before it starts. (design/DECISIONS.md D113)
 *
 * Who calls them: the consumer of the maintenance queue (`MAINT_QUEUE`, messages `{tenant}`).
 * Who writes to that queue:
 *
 *   - the flush consumer, after every flush run that ended ok (new files may be mergeable);
 *   - the cron handler, for every tenant whose maintenance marker is due.
 *
 * The marker is the KV key `maint:<tenant>` with metadata `{ due, orphansAt, sweep }`. `due`
 * is the earliest time at which time alone gives this tenant something to do: an hour going
 * quiet, a day closing, the tenant's OLDEST day passing its retention, a grace period
 * ending, an orphan sweep that is still needed. `sweep` says that objects may have been
 * written since the last orphan sweep that found nothing to wait for (a flush, a merge, a
 * merge that crashed); without it the sweep is not due, however long ago it ran. Every
 * maintenance run rewrites the marker from what it found, and deletes it when the tenant has
 * no live file, no tombstone and nothing for the orphan sweep. The cron lists the markers
 * (one KV list, the metadata comes with it) and enqueues only the due ones, so a deployment
 * whose tenants are idle wakes no Durable Object and sends no message until the first of
 * them has a day to expire.
 *
 * With a publisher bound (`PUBLISHER`, the viz-publisher Worker's namespace), every run nudges the
 * cell's publisher (design/DECISIONS.md D34): bounded, never throwing, and off the ingest and flush
 * paths (D15: the publisher is never upstream of ingest). A nudge that may not
 * have been recorded makes the tenant due again within the hour, so the cron runs it and it
 * nudges again. Deletion then also waits for publication (janitor's `purgeTenant`).
 */

/**
 * A maintenance message (format `queue.maint`, src/formats.ts): `contracts/maintenance.ts`, which
 * also lists its producers (flush, the cron, and since D89 control after a retention change). `v`
 * absent means 1; a consumer that meets another version retries the message
 * (contracts/COMPATIBILITY.md §3.2).
 */
export type MaintMessage = MaintenanceRequest

export const MAINT_MESSAGE_VERSION = MAINTENANCE_REQUEST_VERSION

/** The cell's publisher as maintenance uses it: nudged by every run (D34), asked before deletion (janitor). */
export interface MaintPublisherNamespace {
  idFromName(name: string): DurableObjectId
  get(id: DurableObjectId): PublisherGate & { notify(tenants: string[]): Promise<void> }
}

export interface MaintEnv extends JanitorEnv {
  MAINT_QUEUE: Queue<MaintMessage>
  /** Absent: no publication, no nudge, deletion on the ledger's rules alone. */
  PUBLISHER?: MaintPublisherNamespace
}

/** Kept objects stop keeping the orphan sweep due once the youngest has waited this long (review S-6). */
export const STALLED_AFTER_MS = 7 * 24 * 3_600_000

/**
 * How soon a run looks again when its only waiting tombstones are ones the ledger would delete
 * but the publisher has not released. The publisher releases a file its delete grace (1 h) after
 * the last snapshot referencing it expired, and a snapshot expires 24 h after a newer one has
 * replaced it, so looking every grace (1 h) would mostly find nothing. Bounded so that what it
 * releases is deleted the same day.
 */
export const PUBLICATION_RECHECK_MS = 6 * 3_600_000

export interface MaintOptions {
  /** Policy clock (tests). Graces are always judged by real clocks: the ledger's and R2's. */
  now?: number
  /** A flush wrote objects since the last run (the message said so): the orphan sweep is needed. */
  wrote?: boolean
  compaction?: Partial<CompactPolicy>
  /** Merges per run; more work is left for a follow-up message. */
  maxCompactSteps?: number
  /**
   * D82: the modelled CPU (compact/ `modelledCpuMs`) this run's merges may spend; a merge that
   * would take it past this is left for a follow-up message. `consumeMaintBatch` shares one budget,
   * `MAINT_CPU_BUDGET_MS`, among the runs of a batch: they run in one invocation, under one CPU limit.
   */
  cpuBudgetMs?: number
  /** Called with each merge's price as it starts (compact/ `StepOptions.charge`): what the run spent, even if it then throws. */
  charge?(modelledCpuMs: number): void
  /** How often the messages this run answers were delivered before, at most: from 1 on, the run does one merge, halved that often. */
  deliveredBefore?: number
  /** A merge priced at this much or more is noted before it starts. Default: `NOTED_FROM` of the most one may be priced at. */
  notedFromMs?: number
  /** What this run may read of files' footers. `consumeMaintBatch` shares `MAINT_FOOTERS` among the runs of a batch. Default `TENANT_FOOTERS`. */
  reads?: FooterReads
  deleteGraceMs?: number
  orphanGraceMs?: number
  /** For the orphan sweep's rule about compaction outputs; default is the compaction policy's `maxStepMs`. */
  maxCompactStepMs?: number
  /**
   * Objects the orphan sweep keeps because they wait on the ledger or a shard (a unit that may
   * yet be admitted, a stream the ledger has not seen, a merge whose inputs remain) keep the
   * sweep due only until the youngest of them has waited this long; after that only a new write
   * makes it due again (review S-6). Default `STALLED_AFTER_MS`, seven days.
   */
  stalledAfterMs?: number
  /** The orphan sweep lists the tenant's whole prefix, so it runs at most this often. */
  orphanEveryMs?: number
  /** First delay before the marker write is retried (KV's per-key rate). Default 1 s. */
  markerRetryMs?: number
  /** How long the run waits for the publisher, per call (the nudge, the deletion gate). Default `NUDGE_TIMEOUT_MS`, 2 s. */
  publisherTimeoutMs?: number
  /** See `PUBLICATION_RECHECK_MS`. */
  publicationRecheckMs?: number
  /**
   * The retention record's revision a request named (`MaintenanceRequest.retentionRevision`, D89).
   * A record read at a lower revision, or without one, is a copy older than the change: the run
   * throws `StaleRetentionError` before expiring anything, unless `retentionGiveUp` (review M-2).
   */
  retentionRevision?: number
  /** Stop waiting for that record (the request was delivered `RETENTION_STALE_MAX_ATTEMPTS` times): expire nothing, log it, run the rest of maintenance, and be due again within the hour (review of D89, r2-M1). */
  retentionGiveUp?: boolean
}

/** The run was asked for a retention record newer than the one this location reads (D89, review M-2): nothing was done. */
export class StaleRetentionError extends PlainError {
  constructor(readonly asked: number, readonly read: number | null) {
    super(`retention record read at revision ${read ?? 'none'}, older than revision ${asked} this run was asked for`)
  }
}

/** The tenant's marker is of a version this code does not read: a newer release is at work, and nothing is done. */
export class UnreadableMarkerError extends Error {
  constructor(tenant: string, version: unknown) {
    super(`maintain: ${maintMarkerKey(tenant)} is version ${JSON.stringify(version)}; this code reads ${MAINT_MARKER_VERSION}. Retry once a release that reads it runs`)
  }
}

/** Whether a run was refused, not broken: then nothing of it may happen, its merges included. */
const isRefusal = (e: unknown): boolean => e instanceof StaleRetentionError || e instanceof UnreadableMarkerError

/** What the first half of a run did (`tidyTenant`). */
export interface Tidied {
  /** The marker as the run found it, null if there was none. */
  marker: MaintMarker | null
  expired: ExpireResult
  purged: PurgeResult
  orphans: OrphanResult | null
  /** When the orphan sweep last ran, and whether it is needed again for what it had to leave. */
  orphansAt: number
  sweep: boolean
  /** The nudge to the cell's publisher: recorded (true), maybe not (false: looked at again within the hour), or no publisher bound (null). */
  nudged: boolean | null
  /** Set when the run gave up waiting for the retention record it was asked for (`retentionGiveUp`): it expired nothing. */
  staleRetention?: { asked: number; read: number | null }
}

export interface MaintReport extends Pick<Tidied, 'expired' | 'purged' | 'orphans' | 'nudged' | 'staleRetention'> {
  tenant: string
  compaction: CompactRun
  /** When to look again, or null if the tenant has nothing left (its marker is deleted). */
  nextDueAt: number | null
  /** True if compaction stopped at `maxCompactSteps`: run again now. */
  more: boolean
}

export const MAINT_MARKER_PREFIX = 'maint:'
export const maintMarkerKey = (tenant: string): string => `${MAINT_MARKER_PREFIX}${tenant}`
/**
 * The marker's metadata (format `kv.maint-marker`, src/formats.ts). `v` absent means 1. A
 * reader that meets another version does not act on it and does not overwrite it.
 */
export interface MaintMarker {
  v?: number
  due: number
  orphansAt: number
  /** Objects may exist that only the orphan sweep would remove. A marker written before this field existed counts as true. */
  sweep: boolean
  /** Set while the tenant's retention record cannot be read: why (janitor/, review R-1). */
  retention?: string
}

export const MAINT_MARKER_VERSION = 1
const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

export type MarkerRead = { status: 'none' } | { status: 'ok'; marker: MaintMarker } | { status: 'unsupported'; version: unknown }

export async function readMarkerVersioned(env: Pick<MaintEnv, 'CONFIG'>, tenant: string): Promise<MarkerRead> {
  const r = await env.CONFIG.getWithMetadata<Partial<MaintMarker>>(maintMarkerKey(tenant))
  if (r.value === null) return { status: 'none' }
  const v = r.metadata?.v ?? 1
  if (v !== MAINT_MARKER_VERSION) return { status: 'unsupported', version: v }
  const m: MaintMarker = { v: MAINT_MARKER_VERSION, due: r.metadata?.due ?? 0, orphansAt: r.metadata?.orphansAt ?? 0, sweep: r.metadata?.sweep ?? true }
  if (typeof r.metadata?.retention === 'string') m.retention = r.metadata.retention
  return { status: 'ok', marker: m }
}

/** The marker, null if there is none; throws for a marker of a version this code does not read. */
export async function readMarker(env: Pick<MaintEnv, 'CONFIG'>, tenant: string): Promise<MaintMarker | null> {
  const r = await readMarkerVersioned(env, tenant)
  if (r.status === 'unsupported') throw new UnreadableMarkerError(tenant, r.version)
  return r.status === 'ok' ? r.marker : null
}

/** One attempt (the best-effort writes: their facts also travel in a message). */
const writeMarker = (env: MaintEnv, tenant: string, m: MaintMarker): Promise<void> =>
  env.CONFIG.put(maintMarkerKey(tenant), '1', {
    // Exactly these fields, in this order (the golden file pins it); KV metadata holds 1,024 bytes.
    metadata: { v: MAINT_MARKER_VERSION, due: m.due, orphansAt: m.orphansAt, sweep: m.sweep, ...(m.retention !== undefined ? { retention: m.retention } : {}) },
  })

/**
 * KV takes one write per second per key and refuses more with 429 ("Writes to same key: 1 per
 * second", https://developers.cloudflare.com/kv/platform/limits/; the 429 and the advice to
 * retry with exponential backoff: https://developers.cloudflare.com/kv/api/write-key-value-pairs/).
 * Two runs of one tenant finishing within a second (a flush's message and the cron's, in
 * different batches) both write this key; the second is retried after 1 s, 2 s, 4 s instead
 * of failing a run that has done all its work (review R-11(c)). A delete is a write too.
 */
export const MARKER_WRITE_ATTEMPTS = 4
export const MARKER_RETRY_MS = 1000

const sameMarker = (a: MaintMarker | null, b: MaintMarker | null): boolean =>
  a === b || (a !== null && b !== null && a.due === b.due && a.orphansAt === b.orphansAt && a.sweep === b.sweep && a.retention === b.retention)

async function retried(write: () => Promise<void>, retryMs = MARKER_RETRY_MS): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write()
    } catch (e) {
      if (attempt >= MARKER_WRITE_ATTEMPTS) throw e
      await new Promise((r) => setTimeout(r, retryMs * 2 ** (attempt - 1)))
    }
  }
}

async function settleMarker(env: MaintEnv, tenant: string, before: MaintMarker | null, after: MaintMarker | null, retryMs?: number): Promise<void> {
  // Unchanged since the run read it: no write at all (fewer writes, fewer collisions).
  if (sameMarker(before, after)) return
  await retried(() => (after === null ? env.CONFIG.delete(maintMarkerKey(tenant)) : writeMarker(env, tenant, after)), retryMs)
}

/**
 * After a flush run that ended ok: make sure the tenant has a marker and ask for a
 * maintenance run now. Used as the flush consumer's `onFlushed`.
 */
export async function noteFlushed(env: MaintEnv, result: Pick<FlushResult, 'tenant'>): Promise<void> {
  const read = await readMarkerVersioned(env, result.tenant)
  // A marker of a version this code does not read is left as it is (never overwritten by an older writer).
  const existing = read.status === 'ok' ? read.marker : null
  if (read.status !== 'unsupported' && (!existing || existing.due > Date.now() || !existing.sweep)) {
    // Best effort: KV allows one write a second per key, and two shards of a tenant may be
    // flushed in the same second. The message below carries the same facts (`wrote`), and
    // the maintenance run it causes writes the marker anyway.
    await writeMarker(env, result.tenant, { ...existing, due: Date.now(), orphansAt: existing?.orphansAt ?? Date.now(), sweep: true }).catch(() => undefined)
  }
  await env.MAINT_QUEUE.send({ v: MAINT_MESSAGE_VERSION, tenant: result.tenant, wrote: true })
}

/** One run for one tenant, both halves (the consumer runs those of a whole batch apart). */
export async function maintainTenant(env: MaintEnv, engine: Engine, tenant: string, opts: MaintOptions = {}): Promise<MaintReport> {
  return finishTenant(env, engine, tenant, await tidyTenant(env, tenant, opts), opts)
}

/** The first half of a run: what frees storage and publishes, and costs little. */
export async function tidyTenant(env: MaintEnv, tenant: string, opts: MaintOptions = {}): Promise<Tidied> {
  if (!TENANT_ID.test(tenant)) throw new Error('maintain: tenant id must match [A-Za-z0-9_-]{1,64}')
  // A marker of a version this code does not read: refuse the run (retried), never overwrite it.
  const marker = await readMarker(env, tenant)

  // D89, review M-2: a request from control names the retention record it was sent for. A copy
  // older than that (KV has not reached this location yet) is not applied: nothing is expired with
  // it, and the request is retried, so neither a stale longer policy (the change would wait for
  // the old due date) nor a stale shorter one (a reverted shortening, a lengthening read stale) is
  // applied by this request. The janitor reads the record once and compares the revision of the
  // record it would expire with (review of D89, r2-m1). Given up on (the bound of deliveries),
  // the run still expires nothing: it logs, runs the rest of maintenance, and is due again within
  // the hour, when the cron's run reads the record afresh (review of D89, r2-M1). The rest cannot
  // remove live data: the purge deletes only objects whose keys left the ledger before this run,
  // and the orphan sweep only objects no ledger knows.
  let staleRetention: { asked: number; read: number | null } | undefined
  // Retention before anything else: there is no point merging a day that is about to expire.
  const expired = await expireTenant(env, tenant, opts.now ?? Date.now(), opts.retentionRevision !== undefined ? { revisionAtLeast: opts.retentionRevision } : {})
  if (expired.stale) {
    if (!opts.retentionGiveUp) throw new StaleRetentionError(expired.stale.asked, expired.stale.read)
    staleRetention = expired.stale
  }
  // With a publisher, deletion also waits for publication (janitor): bounded, fails closed.
  const publisherTimeoutMs = opts.publisherTimeoutMs ?? NUDGE_TIMEOUT_MS
  const purged = await purgeTenant(env, tenant, { graceMs: opts.deleteGraceMs ?? DEFAULT_DELETE_GRACE_MS, publisherTimeoutMs })
  // The orphan sweep lists the tenant's whole prefix. It is needed only if objects may have been
  // written since the last sweep that found nothing to wait for: by a flush (the message says so),
  // or by the merges of an earlier run (`finishTenant` notes them in the marker).
  let sweep = (marker?.sweep ?? true) || opts.wrote === true
  let orphans: OrphanResult | null = null
  let orphansAt = marker?.orphansAt ?? 0
  if (sweep && Date.now() - orphansAt >= (opts.orphanEveryMs ?? DAY_MS)) {
    orphans = await sweepOrphans(env, tenant, { graceMs: opts.orphanGraceMs ?? DEFAULT_ORPHAN_GRACE_MS, maxCompactStepMs: opts.maxCompactStepMs })
    orphansAt = Date.now()
    // Still needed only for what it had to leave for later: young objects, units that may
    // yet be admitted, streams the ledger has not seen, merges whose inputs remain. (A name it
    // cannot judge never changes.) Only while the youngest of those has waited less than
    // `stalledAfterMs`: what waits longer waits on the ledger or a shard, which change only with
    // a write, and a write makes the sweep due again (review S-6).
    const stalledAfterMs = opts.stalledAfterMs ?? STALLED_AFTER_MS
    sweep = orphans.waitingSince !== undefined && Date.now() - orphans.waitingSince < stalledAfterMs
  }

  // This half's changes to the ledger are made: tell the cell's publisher (D34). At most
  // `publisherTimeoutMs`, never throws.
  const nudged = await tellPublisher(env, tenant, publisherTimeoutMs)
  return { marker, expired, purged, orphans, orphansAt, sweep, nudged, ...(staleRetention ? { staleRetention } : {}) }
}

/** Nudge the cell's publisher; null without one: no tenant is then made due for a nudge nobody would receive. */
const tellPublisher = async (env: MaintEnv, tenant: string, timeoutMs: number): Promise<boolean | null> =>
  env.PUBLISHER ? nudge(env.PUBLISHER, env.CELL || 'cell-0', [tenant], timeoutMs) : null

/**
 * A merge priced at this part of the most that one may be priced at (`maxStepCpuMs`: so at 4 s) is noted
 * in KV before it starts.
 * If it ends the invocation, the runs after it know, leave its files out until they are due again, and
 * then take fewer. A note costs a write or two (US$5 a million), more than a small merge, so those are
 * noted only in a batch that was delivered before.
 */
export const NOTED_FROM = 1 / 2

/**
 * How many footers one maintenance invocation reads at most for the prices of merges, all its tenants
 * together, and how many for one tenant (compact/ `FooterReads`). An invocation may make 10,000
 * requests to R2, KV and Durable Objects (design/reviews/write-path-completion.md, R-7), and what a tenant
 * stores must not use up those of the others in its batch. A footer above 128 KiB takes two reads, so the
 * most is twice as many requests. The most for one tenant is what eight merges
 * of eight files of every kind take, twice over.
 */
export const MAINT_FOOTERS = 2_000
export const TENANT_FOOTERS = 512

/** Prices of files, by their keys, for all the runs of this isolate. */
const prices = new KeptPrices()

/** A merge, as its lines in the log name it. `files` counts a samples file and its series file as one. */
const mergeOf = (job: JobSummary): Fields => ({
  kind: kindOf(job), day: job.day, ...(job.hour !== undefined ? { hour: job.hour } : {}), toLevel: job.level,
  files: filesOf(job).length, bytes: job.inputBytes, rows: job.inputRows, pricedMs: job.modelledCpuMs,
})
/** The tenant's merges, leaving out those known to fail (D113) and keeping what fails now. */
async function mergeTenant(env: MaintEnv, engine: Engine, tenant: string, opts: MaintOptions): Promise<CompactRun> {
  const now = opts.now ?? Date.now()
  const again = opts.deliveredBefore ?? 0
  const began = Date.now()
  const policy = { ...DEFAULT_POLICY, ...opts.compaction }
  const remembered = await readFailed(env, tenant)
  // How often a merge of these files has failed by now, how many of the kind in a row, and when they are tried again.
  const againOf = (f: FailedMerge): Fields => ({
    times: f.times, tried: f.tried, inARow: remembered.failed.inARow.find((r) => r.kind === f.kind)?.failures ?? 0, again: iso(remembered.failed.againAt(f)),
  })
  // Kept at once, not at the end of the run, which the next merge may not reach. If it is not kept,
  // the next run tries the same merge once more.
  const keep = () => retried(() => writeFailed(env, tenant, remembered, now), opts.markerRetryMs).catch(() => undefined)
  const step: StepOptions & { maxSteps?: number } = {
    now,
    policy: opts.compaction,
    failed: remembered.failed,
    prices,
    reads: opts.reads ?? new FooterReads(TENANT_FOOTERS),
    ...(opts.cpuBudgetMs !== undefined ? { cpuBudgetMs: opts.cpuBudgetMs } : {}),
    ...(opts.charge ? { charge: opts.charge } : {}),
    starting: async (job) => {
      // Said before it starts: a merge that ends the invocation is the one with nothing after this line.
      say('merge.start', { tenant, ...mergeOf(job), deliveredBefore: again }, 'log')
      if (again === 0 && job.modelledCpuMs < (opts.notedFromMs ?? policy.maxStepCpuMs * NOTED_FROM)) return
      // The time it starts, not the run's: merges of the run before it may have taken minutes.
      remembered.failed.add(kindOf(job), filesOf(job), 'started', now + (Date.now() - began), job.newest)
      await keep()
    },
    found: (f) => {
      if (f.what === 'over') say('merge.over', { tenant, kind: f.merge.kind, files: f.merge.files.length, times: f.merge.times }, 'log')
      else say('merge.failed', { tenant, kind: f.merge.kind, files: f.merge.files.length, reason: 'cut_off', ...againOf(f.merge) })
    },
  }
  const ended = async (s: EndedStep, noted?: FailedMerge) => {
    if (s.status === 'error' && noted) say('merge.failed', { tenant, ...mergeOf(s.job), reason: s.reason, ...againOf(noted), ...(s.reason === 'exception' ? { phase: s.at, ...s.fault } : { text: s.detail }) })
    await keep()
  }
  try {
    if (again === 0) return await compactTenant(env, engine, tenant, { ...step, ended, maxSteps: opts.maxCompactSteps ?? 8 })
    // Delivered before: one merge, of half the files and half the price for each time it was.
    const careful = { ...policy, maxInputPairs: Math.max(2, policy.maxInputPairs >> again), maxStepCpuMs: policy.maxStepCpuMs / 2 ** again }
    const run = await compactTenant(env, engine, tenant, { ...step, ended, policy: careful, maxSteps: 1 })
    // What else is due, at any size, is for a message of its own.
    const rest = await compactTenant(env, engine, tenant, { ...step, cpuBudgetMs: 0, maxSteps: 1 })
    return { ...run, more: rest.more, nextDueAt: rest.nextDueAt }
  } finally {
    await keep()
  }
}

/**
 * For a run that will not write the marker: its merges may have left outputs behind, which only the
 * orphan sweep removes, so the marker must say that a sweep is needed. Best effort.
 */
async function noteLeftovers(env: MaintEnv, tenant: string): Promise<void> {
  const marker = await readMarker(env, tenant).catch(() => null)
  if (marker?.sweep === false) await writeMarker(env, tenant, { ...marker, sweep: true }).catch(() => undefined)
}

/** The second half of a run: the merges, and then the marker. One that fails, in the merges or after them, notes that they may have left something. */
export async function finishTenant(env: MaintEnv, engine: Engine, tenant: string, tidied: Tidied, opts: MaintOptions = {}): Promise<MaintReport> {
  try {
    return await mergeAndMark(env, engine, tenant, tidied, opts)
  } catch (e) {
    await noteLeftovers(env, tenant)
    throw e
  }
}

/**
 * The merges, and then the marker that says when to look again, from what both halves of the run
 * found. The marker is written last, so a run that does not get there stays due.
 */
async function mergeAndMark(env: MaintEnv, engine: Engine, tenant: string, tidied: Tidied, opts: MaintOptions): Promise<MaintReport> {
  const deleteGraceMs = opts.deleteGraceMs ?? DEFAULT_DELETE_GRACE_MS
  const { marker, expired, purged, orphans, orphansAt, staleRetention } = tidied
  const compaction = await mergeTenant(env, engine, tenant, opts)
  // A merge, a conflict or a refused swap wrote objects after the sweep looked.
  const wrote = compaction.steps.some((s) => s.status !== 'idle' && s.status !== 'budget')
  const sweep = tidied.sweep || wrote
  const nudged = compaction.merged > 0 ? await tellPublisher(env, tenant, opts.publisherTimeoutMs ?? NUDGE_TIMEOUT_MS) : tidied.nudged

  // When could time alone make work again?
  const ledger = env.LEDGER.get(env.LEDGER.idFromName(tenant))
  // The tables are listed at once, not one after another (review of D89, m-6).
  const oldestDay = async (tables: readonly LedgerTable[]): Promise<string | undefined> => {
    let oldest: string | undefined
    for (const p of await Promise.all(tables.map((table) => ledger.plan({ table, minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })))) {
      for (const f of p.files) if (oldest === undefined || f.day < oldest) oldest = f.day
    }
    return oldest
  }
  const due: number[] = []
  const more = compaction.more
  if (more) due.push(Date.now())
  if (compaction.nextDueAt !== null) due.push(compaction.nextDueAt) // an hour going quiet, a day closing, or a failed merge due again
  // Retention removes whole UTC days: the oldest live day expires at the first midnight at
  // which it is more than `keepDays` days old (janitor's `retentionCutoffDay`), not before.
  // A policy changed in KV is applied by the tenant's next run, whatever causes it; for an
  // idle tenant that is this date, computed with the old policy (stack/README.md, "Idle").
  // Each signal by its own days (D89): spans with their trace_index files by `trace_days`, logs by
  // `log_days`, as `expireTenant` removes them. Before D89 only the metric tables were looked at,
  // so a tenant that stopped sending kept its spans and logs past their retention until its
  // metrics expired, and for ever when it had no metric file (its marker was deleted).
  const expiresAt = (day: string | undefined, keepDays: number) => (day === undefined ? null : Date.parse(`${day}T00:00:00Z`) + (keepDays + 1) * DAY_MS)
  const signalDays = (expired.signals ?? []).map((s) =>
    // The ledger refused or failed this signal's expiry: try again within the hour, idle or not.
    s.error !== undefined ? Promise.resolve(Date.now() + HOUR_MS) : oldestDay(s.tables).then((day) => expiresAt(day, s.keepDays), () => Date.now() + HOUR_MS),
  )
  if (expired.keepDays !== null) {
    const at = expiresAt(await oldestDay(METRIC_TABLES), expired.keepDays)
    if (at !== null) due.push(at)
  }
  for (const at of await Promise.all(signalDays)) if (at !== null) due.push(at)
  // Ran on an older retention record than the request named: look again within the hour.
  if (staleRetention) due.push(Date.now() + HOUR_MS)
  // A retention record that cannot be read: nothing was expired. Look again every hour (so a
  // fix is applied within the hour), and say why in the marker, which the cron logs.
  if (expired.refused !== undefined) due.push(Date.now() + HOUR_MS)
  // Tombstones waiting for their grace or for the ledger's log, those of this run's merges among
  // them: after the grace at the latest. Those waiting only for the publisher to release them:
  // after `publicationRecheckMs`.
  const onLedger = purged.waiting - (purged.unpublished ?? 0)
  if (onLedger > 0 || compaction.merged > 0 || (purged.waiting > 0 && purged.publisher !== undefined)) due.push(Date.now() + Math.max(deleteGraceMs, 60_000))
  else if (purged.waiting > 0) due.push(Date.now() + (opts.publicationRecheckMs ?? PUBLICATION_RECHECK_MS))
  if (sweep) due.push(orphansAt + (opts.orphanEveryMs ?? DAY_MS))
  // A nudge that may not have been recorded: within the hour the cron runs the tenant, which nudges again.
  if (nudged === false) due.push(Date.now() + HOUR_MS)

  const nextDueAt = due.length === 0 ? null : Math.min(...due)
  // A run that gave up waiting for a newer record did not judge the one there is: what the marker says of it stays.
  const retention = staleRetention ? marker?.retention : expired.refused?.slice(0, 200)
  // The marker is written before the run is acknowledged: if this still throws after its
  // retries, the message is retried.
  const after: MaintMarker | null =
    nextDueAt === null ? null : { v: MAINT_MARKER_VERSION, due: nextDueAt, orphansAt, sweep, ...(retention !== undefined ? { retention } : {}) }
  await settleMarker(env, tenant, marker, after, opts.markerRetryMs)
  // A retention record that cannot be read keeps what it cannot say how long to keep. The marker
  // remembers it, so it is said when it starts and when it is over, not by every run.
  const unread = turn(marker?.retention === undefined ? null : { what: marker.retention, since: 0 }, after?.retention ?? null, 0)
  if (unread) {
    const expiring = (t: LedgerTable) => expired.beforeDay !== null && (METRIC_TABLES.includes(t as never) || expired.signals?.some((s) => s.tables.includes(t as never)))
    say('retention.unreadable', { tenant, state: unread.state, kept: TABLES.filter((t) => !expiring(t)) })
  }
  return { tenant, compaction, expired, purged, orphans, nextDueAt, more, nudged, ...(staleRetention ? { staleRetention } : {}) }
}

export interface DueResult {
  markers: number
  enqueued: string[]
  /** Tenants whose retention record cannot be read (the marker says so). */
  retentionRefused: { tenant: string; reason: string }[]
  /** Markers of a version this code does not read: not acted on (a newer release wrote them). */
  unsupported: string[]
  /** Due tenants whose message could not be sent (their `sendBatch` failed); the next cron sends them. */
  unsent: number
}

/**
 * The cron's part: enqueue every tenant whose marker is due. One KV list; no Durable Object.
 * A failed send loses only its batch of 100 (the markers stay due, the next cron sends them).
 */
export async function enqueueDue(env: MaintEnv, now = Date.now()): Promise<DueResult> {
  const out: DueResult = { markers: 0, enqueued: [], retentionRefused: [], unsupported: [], unsent: 0 }
  const due: string[] = []
  let cursor: string | undefined
  do {
    const page: KVNamespaceListResult<Partial<MaintMarker>> = await env.CONFIG.list<Partial<MaintMarker>>({ prefix: MAINT_MARKER_PREFIX, cursor })
    for (const k of page.keys) {
      out.markers++
      const tenant = k.name.slice(MAINT_MARKER_PREFIX.length)
      if (!TENANT_ID.test(tenant)) continue
      if ((k.metadata?.v ?? 1) !== MAINT_MARKER_VERSION) {
        out.unsupported.push(tenant)
        continue
      }
      if (typeof k.metadata?.retention === 'string') out.retentionRefused.push({ tenant, reason: k.metadata.retention })
      if ((k.metadata?.due ?? 0) <= now) due.push(tenant)
    }
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor)
  for (let i = 0; i < due.length; i += 100) {
    const batch = due.slice(i, i + 100)
    try {
      await env.MAINT_QUEUE.sendBatch(batch.map((tenant) => ({ body: { v: MAINT_MESSAGE_VERSION, tenant } })))
      out.enqueued.push(...batch)
    } catch (e) {
      out.unsent += batch.length
      say('maintenance.unsent', { messages: batch.length, ...fault(e) })
    }
  }
  return out
}

/**
 * What a run did and what it waits for, in counts: its line in the log. Tolerates a partial report
 * (a stand-in `finish`): logging never changes a run's outcome.
 */
export function counts(r: Partial<MaintReport>): Fields {
  // The merges that did their work, whatever came of it: what the run's modelled CPU counts (review of D82, M-3).
  const ran = (r.compaction?.steps ?? []).filter((x): x is Extract<typeof x, { status: 'merged' | 'conflict' | 'error' }> => x.status === 'merged' || x.status === 'conflict' || x.status === 'error')
  const p = r.purged
  return {
    merged: r.compaction?.merged,
    ...(ran.length > 0
      ? { levels: ran.map((x) => x.job.level), pricedMs: r.compaction!.modelledCpuMs, bytes: ran.reduce((a, x) => a + x.job.inputBytes, 0), rows: ran.reduce((a, x) => a + x.job.inputRows, 0), failedMerges: ran.filter((x) => x.status === 'error').length }
      : {}),
    expired: r.expired?.removed.length,
    deleted: p?.deleted.length,
    waiting: p?.waiting,
    unpublished: p?.unpublished,
    ...(p?.fault ? { publisher: { ...p.fault } } : {}),
    orphans: r.orphans?.deleted.length,
    tooLarge: r.compaction?.tooLarge,
    nudged: r.nudged,
    next: typeof r.nextDueAt === 'number' ? iso(r.nextDueAt) : r.nextDueAt,
    // Not all was expired that should be: the revision it was asked for and the one it found, or that the record cannot be read.
    retention: r.staleRetention ?? (r.expired?.refused === undefined ? undefined : 'unreadable'),
  }
}

/**
 * D82: what the merges of ONE maintenance invocation may cost by their price (compact/src/price.ts),
 * over all its tenants: half of a Worker's default 30 s CPU limit. The other half is for an engine or a
 * machine slower than those the prices were measured on (S28), and for the rest of the run.
 */
export const MAINT_CPU_BUDGET_MS = 15_000

export interface MaintOutcome {
  tenant: string
  action: 'done' | 'again'
  /** For `again`: what was thrown, for the caller (it may quote the tenant's data) and for the log. */
  why?: string
  fault?: Fault
  report?: MaintReport
}

/** One tenant's run in a batch: its messages, what they ask for, and what its first half did, or why it did not. */
interface TenantRun {
  tenant: string
  messages: Message<unknown>[]
  /** How often a message of it was delivered, this time included: the most of them. */
  deliveries: number
  opts: MaintOptions
  /** The messages that name a retention record. */
  asking: Message<unknown>[]
  tidied?: Tidied
  failed?: unknown
}

/**
 * Consumer of the maintenance queue. One run per tenant per batch; a run that throws is
 * retried with a delay (and dead-lettered by the queue after `max_retries`); a run that
 * stopped at its step limit sends a follow-up message instead of holding this one.
 *
 * The first half of every tenant's run comes before the merges of any: a merge can end the whole
 * invocation at its CPU limit, and then neither the other tenants' deletion and publication nor
 * this one's has waited for the messages to be delivered again. (`tidy` and `finish` stand in for
 * the two halves in tests.)
 */
export async function consumeMaintBatch(
  batch: MessageBatch<unknown>,
  env: MaintEnv,
  engine: Engine,
  opts: MaintOptions & { tidy?: typeof tidyTenant; finish?: typeof finishTenant; deadLetter?(messages: Message<unknown>[], reason: string): Promise<void> } = {},
): Promise<MaintOutcome[]> {
  const groups = new Map<string, Message<unknown>[]>()
  const junk: Message<unknown>[] = []
  for (const m of batch.messages) {
    const body = m.body
    const isObject = typeof body === 'object' && body !== null && !Array.isArray(body)
    // A version this release does not know: retry, never run on a guess, never dead-letter
    // (contracts/COMPATIBILITY.md §3.2). `v` absent means 1.
    if (isObject && ((body as MaintMessage).v ?? 1) !== MAINT_MESSAGE_VERSION) {
      m.retry({ delaySeconds: Math.min(600, 15 * 2 ** Math.max(0, m.attempts - 1)) })
      continue
    }
    const tenant = isObject ? (body as MaintMessage).tenant : undefined
    if (typeof tenant !== 'string' || !TENANT_ID.test(tenant)) {
      junk.push(m)
      continue
    }
    groups.set(tenant, [...(groups.get(tenant) ?? []), m])
  }
  if (junk.length > 0) {
    // Invalid in every version: recorded in ONE write, acknowledged; if the write fails, retried.
    try {
      await opts.deadLetter?.(junk, 'not a {tenant} message')
      for (const m of junk) m.ack()
    } catch {
      for (const m of junk) m.retry({ delaySeconds: 60 })
    }
  }
  const runs: TenantRun[] = []
  for (const [tenant, messages] of groups) {
    // D89, review M-2: the newest retention record a request of the group names, and whether the
    // request naming it has been delivered often enough to give up waiting for it.
    const asking = messages.filter((m) => typeof (m.body as MaintMessage).retentionRevision === 'number')
    const newest = asking.reduce<Message<unknown> | null>((a, b) => (a === null || (b.body as MaintMessage).retentionRevision! > (a.body as MaintMessage).retentionRevision! ? b : a), null)
    const retention = newest ? { retentionRevision: (newest.body as MaintMessage).retentionRevision!, retentionGiveUp: newest.attempts >= RETENTION_STALE_MAX_ATTEMPTS } : {}
    // One run for the group; it knows a flush wrote objects if any message says so.
    const wrote = opts.wrote === true || messages.some((m) => (m.body as MaintMessage).wrote === true)
    const run: TenantRun = { tenant, messages, deliveries: Math.max(...messages.map((m) => m.attempts)), asking, opts: { ...opts, ...retention, wrote } }
    try {
      run.tidied = await (opts.tidy ?? tidyTenant)(env, tenant, run.opts)
    } catch (e) {
      run.failed = e
    }
    runs.push(run)
  }
  const out: MaintOutcome[] = []
  // One CPU budget for the whole batch (D82): its runs share the invocation's CPU limit. A run
  // that finds it spent merges nothing; its merges wait for the follow-up message.
  let budget = opts.cpuBudgetMs ?? MAINT_CPU_BUDGET_MS
  // A batch that was delivered before may have ended the invocation it was in (D113): then the whole
  // batch does one merge, for the tenant whose message came back most often if it has one to do.
  runs.sort((a, b) => b.deliveries - a.deliveries)
  const deliveredBefore = Math.max(0, (runs[0]?.deliveries ?? 1) - 1)
  // The footers its runs may read (D113): each run has an equal part of what is left, up to the most for one tenant.
  let footers = MAINT_FOOTERS
  for (const [i, { tenant, messages, deliveries, asking, tidied, failed, opts: runOpts }] of runs.entries()) {
    const outcome: MaintOutcome = { tenant, action: 'done' }
    const refused = isRefusal(failed)
    const reads = new FooterReads(Math.min(TENANT_FOOTERS, Math.floor(footers / (runs.length - i))))
    let spent = 0
    // Each merge is charged as it starts (review of D82, m-1): a run that throws after merging
    // (the ledger failing, the marker) spent that CPU too.
    const merging: MaintOptions = { ...runOpts, cpuBudgetMs: budget, charge: (ms) => { spent += ms }, reads, deliveredBefore }
    try {
      if (!tidied) {
        // Its merges do not wait for what went wrong there, unless the run was refused, for the
        // retention record or the marker it read; the message does, and comes back for the rest and the marker.
        if (!refused) await mergeTenant(env, engine, tenant, merging).finally(() => noteLeftovers(env, tenant))
        throw failed
      }
      outcome.report = await (opts.finish ?? finishTenant)(env, engine, tenant, tidied, merging)
      if (outcome.report.more) await env.MAINT_QUEUE.send({ v: MAINT_MESSAGE_VERSION, tenant })
    } catch (e) {
      // Anything thrown is retried with a delay, including a ledger that refuses with
      // `schema_too_new` during a deploy (contracts/COMPATIBILITY.md §2.4): nothing happened.
      outcome.action = 'again'
      outcome.why = e instanceof Error ? e.message : String(e)
      outcome.fault = fault(e)
    } finally {
      budget = deliveredBefore > 0 && spent > 0 ? 0 : Math.max(0, budget - spent)
      footers = Math.max(0, footers - reads.made)
    }
    // One line a run, at every delivery. A run that expired nothing for want of its retention record is no success.
    const how = outcome.action === 'again' ? (failed instanceof StaleRetentionError ? 'waits_for_retention' : 'failed') : outcome.report?.more ? 'more' : 'done'
    say('maintenance', { tenant, outcome: how, deliveries, ...counts(outcome.report ?? {}), ...outcome.fault }, how === 'failed' || outcome.report?.staleRetention || outcome.report?.expired?.refused !== undefined ? 'error' : 'log')
    // Retried: of a run that was refused, every message of the group (none of them ran); otherwise the one
    // delivered least often, and any that names a retention record, so that request is not lost.
    const carrier = outcome.action === 'again' ? messages.reduce((a, b) => (b.attempts < a.attempts ? b : a)) : null
    for (const m of messages) {
      if (outcome.action === 'again' && (refused || m === carrier || asking.includes(m))) m.retry({ delaySeconds: Math.min(600, 15 * 2 ** Math.max(0, m.attempts - 1)) })
      else m.ack()
    }
    out.push(outcome)
  }
  return out
}
