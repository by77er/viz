/**
 * The write path in one script: senders → edge → Shard → flush → R2 Parquet → Ledger,
 * and everything that keeps it moving without being called:
 *
 *   default export   fetch      the edge Worker (every ingest path, and `GET /healthz`: edge/README.md, "Endpoints")
 *                    queue      the flush queue (a shard's seal → `flushTenant`), the
 *                               maintenance queue (compaction, retention, deletion), and
 *                               both dead-letter queues
 *                    scheduled  hourly: re-enqueue streams whose segments are still pending,
 *                               and tenants whose maintenance is due
 *   Flush            the flush entrypoint (`flushTenant(tenant, shardName)` over RPC)
 *   RecordedSamples  the ruler's recording-rule samples over a service binding (contracts/ingest.ts)
 *   TenantStreams    a tenant's streams, registered before its senders write: control asks, over
 *                    a service binding, for a new tenant and before a changed pool map (D111)
 *   Shard, Ledger    the Durable Object classes
 *
 * Bound, not defined here: `PUBLISHER`, the cell's publisher (viz-publisher), which each
 * maintenance run nudges and which deletion waits for. Nothing on the ingest or flush path
 * calls it (D15).
 *
 * Nothing here adds behaviour of its own beyond `maintain.ts` (the order of the
 * maintenance jobs and their marker) and the answer to `GET /healthz`, which looks for the
 * bindings of all of it (`bindings.ts`) where edge's own looks for edge's: it puts the components
 * behind one set of bindings.
 */
import { HEALTH_PATH, answerHealth } from '../../contracts/health'
import { fault, say } from '../../contracts/say'
import edge from '../../edge/src/index'
import { type ConsumerOptions, type GroupOutcome, type SweepResult, consumeDeadLetters, consumeFlushBatch, engine, sweepPending } from '../../flush/src/index'
import type { FlushMessage } from '../../shard/src/shard'
import { BINDINGS } from './bindings'
import { type DueResult, type MaintEnv, type MaintMessage, type MaintOptions, consumeMaintBatch, enqueueDue, noteFlushed } from './maintain'

export { Shard } from '../../shard/src/shard'
export { Ledger } from '../../ledger/src/ledger'
// The ruler's recorded samples, and control's call to register a tenant's streams ahead of its
// senders, each over a service binding naming the entrypoint (contracts/ingest.ts).
export { RecordedSamples } from '../../edge/src/recorded'
export { TenantStreams } from '../../edge/src/streams'
export { Flush, engine, flushTenant } from '../../flush/src/index'
export type { FlushOptions, FlushResult } from '../../flush/src/index'
export * from './maintain'

export interface StackEnv extends MaintEnv {
  SHARD: DurableObjectNamespace<import('../../shard/src/shard').Shard>
  FLUSH_QUEUE: Queue<FlushMessage>
  MAINT_QUEUE: Queue<MaintMessage>
  DEFAULT_POOL?: string
  INGEST_LIMITS?: string
  /** JSON overriding `MaintOptions` (graces, compaction policy). Tests and small deployments. */
  MAINTENANCE?: string
  /**
   * JSON overriding the flush consumer's run options (`logWaitMs`, `logStallMs`,
   * `maxConcurrentRuns`, `pipeline`: numbers; `recheckAdmitted`: a boolean; anything else ignored). Stage experiments
   * (S19); production leaves it unset.
   */
  FLUSH?: string
}

export const FLUSH_QUEUE_NAME = 'viz-flush'
export const MAINT_QUEUE_NAME = 'viz-maint'

function maintOptions(env: StackEnv): MaintOptions {
  if (!env.MAINTENANCE) return {}
  try {
    return JSON.parse(env.MAINTENANCE) as MaintOptions
  } catch {
    return {}
  }
}

/** The numeric run options `FLUSH` sets; a value that is not a non-negative finite number is left at its default. */
/** What `FLUSH` may set, and its inclusive range. */
export const FLUSH_BOUNDS = [
  ['logWaitMs', 0, 10_000],
  ['logStallMs', 0, 10_000],
  ['maxConcurrentRuns', 1, 6],
  ['pipeline', 1, 4],
] as const

export function flushOptions(env: Pick<StackEnv, 'FLUSH'>): Pick<ConsumerOptions, 'logWaitMs' | 'logStallMs' | 'maxConcurrentRuns' | 'pipeline' | 'recheckAdmitted'> {
  if (!env.FLUSH) return {}
  let v: unknown
  try {
    v = JSON.parse(env.FLUSH)
  } catch {
    return {}
  }
  const out: Pick<ConsumerOptions, 'logWaitMs' | 'logStallMs' | 'maxConcurrentRuns' | 'pipeline' | 'recheckAdmitted'> = {}
  if (!v || typeof v !== 'object') return out
  const re = (v as Record<string, unknown>).recheckAdmitted
  if (typeof re === 'boolean') out.recheckAdmitted = re
  // Each value within a range a measurement could want; anything else keeps the default (review of
  // D90, m-4): more runs or a deeper pipeline lift the memory bound (about 4 MiB a segment held),
  // and a wait near the invocation's length holds a run for all of it.
  for (const [k, lo, hi] of FLUSH_BOUNDS) {
    const x = (v as Record<string, unknown>)[k]
    if (typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi) out[k] = x
  }
  return out
}

/** One line per flush group: what the run did, and why it is retried (S19). */
export function sayFlush(o: GroupOutcome, batchMs: number): void {
  const r = o.result
  const files = r?.segments.flatMap((s) => s.files)
  const created = files?.filter((f) => f.put === 'created').length
  const outcome = o.fault ? 'exception' : (o.why ?? 'done')
  say('flush', {
    tenant: o.tenant, shard: o.shard, outcome, deliveries: o.deliveries,
    segments: r?.segments.length, admitted: r?.segments.filter((s) => s.outcome === 'admitted').length, created, existing: files && files.length - created!,
    recorded: r?.recordedThrough, logged: r?.loggedThrough, batchMs, ...o.fault,
  }, o.fault || r?.status === 'error' ? 'error' : 'log')
}

export async function handleQueue(batch: MessageBatch<unknown>, env: StackEnv): Promise<void> {
  if (batch.queue === FLUSH_QUEUE_NAME) {
    const t0 = Date.now()
    const outcomes = await consumeFlushBatch(batch, env, engine, { ...flushOptions(env), onFlushed: (r) => noteFlushed(env, r) })
    const ms = Date.now() - t0
    for (const o of outcomes) sayFlush(o, ms)
  }
  else if (batch.queue === MAINT_QUEUE_NAME) {
    await consumeMaintBatch(batch, env, engine, {
      ...maintOptions(env),
      // Junk of one batch in ONE dead-letter object; a failed write retries those messages.
      deadLetter: async (messages, reason) => {
        if ((await consumeDeadLetters({ queue: batch.queue, messages } as unknown as MessageBatch<unknown>, env, reason)) !== messages.length) throw new Error('dead letters not written')
      },
    })
  }
  // Anything else bound to this consumer is a dead-letter queue: record what was given up on.
  else await consumeDeadLetters(batch, env)
}

export interface CronResult {
  /** The flush sweep's result, or null if it failed as a whole (its KV listing threw). */
  flush: SweepResult | null
  /** The maintenance sweep's result, or null if it failed as a whole. */
  maintenance: DueResult | null
  /** Everything that went wrong, one line each: a sweep that failed, a shard that threw, messages not sent, retention records that cannot be read, markers of an unknown version. */
  errors: string[]
}

/**
 * The cron: both sweeps, independently. Each lists KV and touches nothing else unless
 * something is due. One failing shard, listing or send never stops the other sweep, nor the
 * rest of its own (review R-7); what went wrong is returned. The log gets one line a run whatever
 * happened (no line for an hour: no cron), besides those of the sweeps for each thing that failed.
 */
export async function handleScheduled(env: StackEnv, now = Date.now()): Promise<CronResult> {
  const [f, m] = await Promise.allSettled([sweepPending(env, { now }), enqueueDue(env, now)])
  const errors: string[] = []
  const why = (e: unknown) => (e instanceof Error ? e.message : String(e))
  if (f.status === 'rejected') errors.push(`flush sweep failed: ${why(f.reason)}`)
  else {
    for (const x of f.value.failed) errors.push(`flush sweep: shard ${x.shard} failed: ${x.error}`)
    if (f.value.unsent > 0) errors.push(`flush sweep: ${f.value.unsent} messages not sent`)
  }
  if (m.status === 'rejected') errors.push(`maintenance sweep failed: ${why(m.reason)}`)
  else {
    if (m.value.unsent > 0) errors.push(`maintenance sweep: ${m.value.unsent} messages not sent`)
    for (const x of m.value.retentionRefused) errors.push(`retention:${x.tenant} cannot be read (${x.reason}); nothing is expired for this tenant`)
    if (m.value.unsupported.length > 0) errors.push(`maintenance markers of a version this release does not read: ${m.value.unsupported.join(', ')}`)
  }
  say('cron', {
    flush: f.status === 'rejected' ? { ...fault(f.reason) } : { marked: f.value.markers, asked: f.value.shardsAsked, deferred: f.value.deferred, sent: f.value.enqueued.length, unsent: f.value.unsent, failed: f.value.failed.length },
    maintenance: m.status === 'rejected' ? { ...fault(m.reason) } : { marked: m.value.markers, sent: m.value.enqueued.length, unsent: m.value.unsent, retentionUnreadable: m.value.retentionRefused.length, unreadable: m.value.unsupported.length },
  }, errors.length > 0 ? 'error' : 'log')
  return { flush: f.status === 'fulfilled' ? f.value : null, maintenance: m.status === 'fulfilled' ? m.value : null, errors }
}

export default {
  // A write is a POST and goes straight to edge; only a GET or HEAD is looked at for the health path.
  fetch: (req, env) => ((req.method === 'GET' || req.method === 'HEAD') && new URL(req.url).pathname === HEALTH_PATH ? answerHealth(req, env, BINDINGS) : edge.fetch(req, env)),
  queue: (batch, env) => handleQueue(batch, env),
  scheduled: async (_controller, env, ctx) => {
    // Both sweeps have run whatever failed; the invocation is then marked failed, so the
    // problem shows in the cron's history as well as in the log.
    ctx.waitUntil(
      handleScheduled(env).then((r) => {
        if (r.errors.length > 0) throw new Error(`cron: ${r.errors.length} problem(s), as the log says`)
      }),
    )
  },
} satisfies ExportedHandler<StackEnv>
