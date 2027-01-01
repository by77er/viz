/**
 * D89: an idle tenant's spans and logs expire by their own days. The maintenance marker says
 * when time alone gives a tenant work; before D89 it looked at the metric tables only, so a tenant
 * that stopped sending kept its spans and logs past `trace_days` / `log_days` until its metrics
 * expired, and for ever when it had no metric file (its marker was deleted).
 *
 * Each test settles the tenant (flushed, compacted, nothing waiting for a grace or the sweep),
 * then reads the marker: it must be due no later than the midnight at which the oldest span or
 * log day passes its retention, the cron must enqueue the tenant then, and the run it causes
 * must remove those files.
 */
import { createExecutionContext, createMessageBatch, getQueueResult } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterAll, describe, expect, it } from 'vitest'
import { LOG_TABLES, type LedgerTable, METRIC_TABLES, TRACE_TABLES } from '../../contracts/ledger'
import { RETENTION_STALE_MAX_ATTEMPTS } from '../../contracts/maintenance'
import { MAINT_QUEUE_NAME, type MaintOptions, type MaintReport, type StackEnv, StaleRetentionError, consumeMaintBatch, engine, enqueueDue, maintMarkerKey, maintainTenant } from '../src/index'
import { quiesce } from './settle'
import { sendLogs, sendSpans } from './signals'
import { DAY_MS, type Sim, type SimTenant, createSim, ingest, ledger, rng } from './sim'

let sim: Sim | undefined
afterAll(() => sim?.restore())

const files = async (t: SimTenant, tables: readonly LedgerTable[]) =>
  (await Promise.all(tables.map((table) => ledger(t).plan({ table, minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })))).flatMap((p) => p.files)
const midnightAfter = (day: string, keepDays: number) => Date.parse(`${day}T00:00:00Z`) + (keepDays + 1) * DAY_MS
const markerDue = async (t: SimTenant) => (await env.CONFIG.getWithMetadata<{ due: number }>(maintMarkerKey(t.name))).metadata?.due ?? null
const HOUR_MS = 3_600_000
/** The UTC days of these files, oldest first. The sim dates what it sends up to 3 h before `now - daysBack`, so a
 * run just after midnight UTC sends onto two days, and each day expires at its own midnight. */
const daysOf = (fs: { day: string }[]) => [...new Set(fs.map((f) => f.day))].sort()
const SIGNAL_TABLES: readonly string[] = [...TRACE_TABLES, ...LOG_TABLES]

/**
 * The sim's env with the Ledger's `expire` (or `plan`, once the merges have looked at a table) failing
 * for the span and log tables: what an older ledger release, or a ledger that fails, does to them.
 */
function failingSignals(base: StackEnv, what: 'expire' | 'plan'): StackEnv {
  const ns = base.LEDGER
  const looked = new Set<string>() // shared by every stub of this env: the run gets several
  const wrap = (stub: object) => {
    return new Proxy(stub, {
      get(target, prop) {
        // An RPC stub's methods are called on the stub itself (they cannot be bound).
        const call = (...a: unknown[]) => (target as Record<PropertyKey, (...x: unknown[]) => Promise<unknown>>)[prop as string]!(...a)
        if (prop === 'then') return undefined
        const f = call as (req: { tables?: string[]; table?: string }) => Promise<unknown>
        if (prop === what) {
          return (req: { tables?: string[]; table?: string }) => {
            const tables = req.tables ?? (req.table ? [req.table] : [])
            const fails = tables.some((x) => SIGNAL_TABLES.includes(x) && (what === 'expire' || looked.has(x)))
            for (const x of tables) looked.add(x)
            return fails ? Promise.reject(new Error(`unknown table ${tables.join(', ')}`)) : f(req)
          }
        }
        return f
      },
    })
  }
  return { ...base, LEDGER: { idFromName: (n: string) => ns.idFromName(n), get: (id: DurableObjectId) => wrap(ns.get(id)) } as unknown as StackEnv['LEDGER'] }
}

/** Maintenance until nothing but time is left: no merge to do, nothing in a grace, the sweep done. */
async function settle(t: SimTenant): Promise<MaintReport> {
  let last: MaintReport | undefined
  for (let i = 0; i < 12; i++) {
    last = await maintainTenant(sim!.env, engine, t.name, { compaction: { maxL0AgeMs: 0, minL0Files: 2 }, deleteGraceMs: 0, orphanGraceMs: 0, orphanEveryMs: 0, maxCompactStepMs: 0 })
    // What a run merged is deleted by the next one: a run purges before it merges.
    if (!last.more && last.compaction.merged === 0 && last.compaction.nextDueAt === null && last.purged.waiting === 0 && (last.orphans?.waitingSince ?? undefined) === undefined) return last
    await ledger(t).drain()
  }
  throw new Error(`${t.name} did not settle: ${JSON.stringify(last)}`)
}

describe('an idle tenant\'s spans and logs expire by their own days (D89)', () => {
  it('a tenant with spans and logs and no metric file keeps a marker due when its oldest day passes its retention, and that run removes them', { timeout: 180_000 }, async () => {
    sim = await createSim(5, 4, { signals: true })
    const r = rng(89)
    const t = sim.tenants[0]!
    await env.CONFIG.put(`retention:${t.name}`, JSON.stringify({ metric_samples_days: 30, trace_days: 4, log_days: 6 }))
    for (const sender of t.senders!.slice(0, 2)) {
      await sendSpans(t.signals!, t.key, sender, r, 3, 2)
      await sendLogs(t.signals!, t.key, sender, r, 3, 2)
    }
    await quiesce(sim, t)
    const report = await settle(t)
    // Read after settling: compaction may have merged them.
    const spans = await files(t, TRACE_TABLES)
    const logs = await files(t, LOG_TABLES)
    expect(spans.length).toBeGreaterThan(0)
    expect(logs.length).toBeGreaterThan(0)
    const spanDays = daysOf(spans)
    const spanDay = spanDays[0]!
    const logDay = daysOf(logs)[0]!
    const due = midnightAfter(spanDay, 4)
    expect(report.nextDueAt, 'the marker follows trace_days, the earliest').toBe(Math.min(due, midnightAfter(logDay, 6)))
    expect(await markerDue(t)).toBe(report.nextDueAt)
    expect((await enqueueDue(sim.env, due - 1)).enqueued).not.toContain(t.name)
    expect((await enqueueDue(sim.env, due)).enqueued).toContain(t.name)
    // A run a millisecond earlier expires nothing: the marker is not later than the janitor's own
    // cutoff, and not earlier either (review of D89, m-3).
    const early = await maintainTenant(sim.env, engine, t.name, { now: due - 1, deleteGraceMs: 3_600_000 })
    expect(early.expired.removed).toEqual([])

    // The run the cron causes then (policy clock at that midnight) removes that day's spans and
    // their trace_index files; a later day's go at its own midnight. The logs are kept, and the
    // tenant is due again when they expire.
    let run: MaintReport | undefined
    for (const day of spanDays) {
      run = await maintainTenant(sim.env, engine, t.name, { now: midnightAfter(day, 4), deleteGraceMs: 3_600_000 })
      expect(run.expired.removed.sort(), day).toEqual(spans.filter((f) => f.day === day).map((f) => f.key).sort())
    }
    expect(await files(t, TRACE_TABLES)).toEqual([])
    expect((await files(t, LOG_TABLES)).length).toBe(logs.length)
    expect(run!.nextDueAt).not.toBeNull()
    expect(run!.nextDueAt!).toBeLessThanOrEqual(midnightAfter(logDay, 6))
  })

  it('a tenant whose logs are kept for less time than its metrics is due when the logs expire, not the metrics', { timeout: 180_000 }, async () => {
    const r = rng(890)
    const t = sim!.tenants[1]!
    await env.CONFIG.put(`retention:${t.name}`, JSON.stringify({ metric_samples_days: 30, log_days: 3 }))
    expect(await ingest(sim!, t, r, 4, 2, 2)).toBe(204)
    for (const sender of t.senders!.slice(0, 2)) await sendLogs(t.signals!, t.key, sender, r, 3, 2)
    await quiesce(sim!, t)
    const report = await settle(t)
    const logs = await files(t, LOG_TABLES)
    expect(logs.length).toBeGreaterThan(0)
    const logDays = daysOf(logs)
    expect(report.nextDueAt).toBe(midnightAfter(logDays[0]!, 3))
    for (const day of logDays) {
      const run = await maintainTenant(sim!.env, engine, t.name, { now: midnightAfter(day, 3), deleteGraceMs: 3_600_000 })
      expect(run.expired.removed.sort(), day).toEqual(logs.filter((f) => f.day === day).map((f) => f.key).sort())
    }
    expect(await files(t, LOG_TABLES)).toEqual([])
  })

  it('a signal whose expiry the ledger refuses, or whose files cannot be listed, is looked at again within the hour (review of D89, m-1)', { timeout: 180_000 }, async () => {
    const r = rng(891)
    const t = sim!.tenants[2]!
    await env.CONFIG.put(`retention:${t.name}`, JSON.stringify({ metric_samples_days: 30, trace_days: 30, log_days: 30 }))
    for (const sender of t.senders!.slice(0, 2)) {
      await sendSpans(t.signals!, t.key, sender, r, 3, 2)
      await sendLogs(t.signals!, t.key, sender, r, 3, 2)
    }
    await quiesce(sim!, t)
    const settled = await settle(t)
    // Settled: only the signals' retention is ahead, days away.
    expect(settled.nextDueAt!).toBeGreaterThan(Date.now() + 2 * HOUR_MS)
    for (const what of ['expire', 'plan'] as const) {
      const started = Date.now()
      const run = await maintainTenant(failingSignals(sim!.env, what), engine, t.name, { deleteGraceMs: 3_600_000 })
      if (what === 'expire') expect(run.expired.signals!.every((x) => x.error !== undefined)).toBe(true)
      expect(run.nextDueAt, what).not.toBeNull()
      expect(run.nextDueAt!, what).toBeLessThanOrEqual(Date.now() + HOUR_MS)
      expect(run.nextDueAt!, what).toBeGreaterThanOrEqual(started + HOUR_MS)
      expect(await markerDue(t)).toBe(run.nextDueAt)
    }
  })

  it('a request naming a retention record newer than the one read runs nothing on the older copy; it is retried, and given up on after the bound (review of D89, M-2)', { timeout: 180_000 }, async () => {
    const r = rng(892)
    const t = sim!.tenants[3]!
    const record = (days: number, revision?: number) => env.CONFIG.put(`retention:${t.name}`, JSON.stringify({ metric_samples_days: days, trace_days: days, log_days: days, ...(revision !== undefined ? { revision } : {}) }))
    await record(30, 1)
    expect(await ingest(sim!, t, r, 4, 2, 2)).toBe(204)
    await quiesce(sim!, t)
    await settle(t)
    const metricFiles = await files(t, METRIC_TABLES)
    expect(metricFiles.length).toBeGreaterThan(0)
    const at = midnightAfter(daysOf(metricFiles).at(-1)!, 1) // past a 1-day retention for every day sent, inside 30
    const opts: MaintOptions = { now: at, deleteGraceMs: 3_600_000 }

    // Control has published revision 2 (1 day); this location still reads revision 1 (30 days).
    await expect(maintainTenant(sim!.env, engine, t.name, { ...opts, retentionRevision: 2 })).rejects.toBeInstanceOf(StaleRetentionError)
    expect(await files(t, METRIC_TABLES)).toEqual(metricFiles) // nothing expired on the old copy
    // A record without a revision (written before it existed) is older than any revision asked for.
    await record(30)
    await expect(maintainTenant(sim!.env, engine, t.name, { ...opts, retentionRevision: 2 })).rejects.toBeInstanceOf(StaleRetentionError)

    // Given up on: it expires nothing, says so, and is due again within the hour.
    await record(30, 1)
    const gave = await maintainTenant(sim!.env, engine, t.name, { ...opts, retentionRevision: 2, retentionGiveUp: true })
    expect(gave.staleRetention).toEqual({ asked: 2, read: 1 })
    expect(gave.expired.removed).toEqual([])
    expect(gave.nextDueAt!).toBeLessThanOrEqual(Date.now() + HOUR_MS)

    // The record arrives: the same request runs and applies it. A newer revision than asked is fine too.
    await record(1, 3)
    const run = await maintainTenant(sim!.env, engine, t.name, { ...opts, retentionRevision: 2 })
    expect(run.staleRetention).toBeUndefined()
    expect(run.expired.removed.sort()).toEqual(metricFiles.map((f) => f.key).sort())
  })

  it('a stale SHORTER record expires nothing, not even when the request gives up waiting for the newer one (re-check of D89, r2-M1)', { timeout: 180_000 }, async () => {
    const r = rng(893)
    const t = sim!.tenants[4]!
    const record = (days: number, revision: number) => env.CONFIG.put(`retention:${t.name}`, JSON.stringify({ metric_samples_days: days, trace_days: days, log_days: days, revision }))
    await record(30, 2)
    expect(await ingest(sim!, t, r, 4, 2, 2)).toBe(204)
    await quiesce(sim!, t)
    await settle(t)
    const metricFiles = await files(t, METRIC_TABLES)
    expect(metricFiles.length).toBeGreaterThan(0)
    const at = midnightAfter(daysOf(metricFiles).at(-1)!, 1) // past a 1-day retention for every day sent, inside 30
    const opts: MaintOptions = { now: at, deleteGraceMs: 3_600_000 }

    // A shortening to 1 day (revision 1) was reverted to 30 days (revision 2); this location still
    // reads revision 1. Applying it would delete what revision 2 keeps.
    await record(1, 1)
    await expect(maintainTenant(sim!.env, engine, t.name, { ...opts, retentionRevision: 2 })).rejects.toBeInstanceOf(StaleRetentionError)
    expect(await files(t, METRIC_TABLES)).toEqual(metricFiles)
    // Given up on: still nothing expired; logged in the report; due again within the hour.
    const gave = await maintainTenant(sim!.env, engine, t.name, { ...opts, retentionRevision: 2, retentionGiveUp: true })
    expect(gave.staleRetention).toEqual({ asked: 2, read: 1 })
    expect(gave.expired.removed).toEqual([])
    expect(gave.expired.signals ?? []).toEqual([])
    expect(await files(t, METRIC_TABLES)).toEqual(metricFiles)
    expect(gave.nextDueAt!).toBeLessThanOrEqual(Date.now() + HOUR_MS)
    // The record arrives: 30 days keeps them.
    await record(30, 2)
    const run = await maintainTenant(sim!.env, engine, t.name, { ...opts, retentionRevision: 2 })
    expect(run.staleRetention).toBeUndefined()
    expect(run.expired.removed).toEqual([])
    expect(await files(t, METRIC_TABLES)).toEqual(metricFiles)
  })

  it('the consumer retries every message of a tenant whose record is stale, keeps the request that names a record on any failure, and gives up at the bound (review of D89, M-2)', async () => {
    const calls: MaintOptions[] = []
    let mode: 'stale' | 'fail' | 'ok' = 'stale'
    // A run is refused, or fails, in its first half; a stale one merges nothing.
    let merged = 0
    const counting = { ...env, LEDGER: new Proxy(env.LEDGER, { get: (ns, p) => { if (p === 'get') merged++; return (Reflect.get(ns, p) as (...a: unknown[]) => unknown).bind(ns) } }) }
    const tidy = async (_e: unknown, _tenant: string, o: MaintOptions = {}) => {
      calls.push(o)
      if (mode === 'stale') throw new StaleRetentionError(o.retentionRevision!, 1)
      if (mode === 'fail') throw new Error('ledger down')
      return {} as never
    }
    const consume = async (msgs: { body: unknown; attempts: number }[]) => {
      const batch = createMessageBatch(MAINT_QUEUE_NAME, msgs.map((m, i) => ({ id: `m${i}`, timestamp: Date.now(), attempts: m.attempts, body: m.body })))
      const ctx = createExecutionContext()
      await consumeMaintBatch(batch, counting as unknown as StackEnv, engine, { tidy, finish: async () => ({ more: false }) as never })
      const res = await getQueueResult(batch, ctx)
      return { retried: res.retryMessages.map((m) => m.msgId).sort(), acked: res.explicitAcks.sort() }
    }
    const msgs = (attempts: number) => [
      { body: { v: 1, tenant: 'tr', retentionRevision: 4 }, attempts },
      { body: { v: 1, tenant: 'tr', retentionRevision: 3 }, attempts: 1 },
      { body: { v: 1, tenant: 'tr', wrote: true }, attempts: 1 },
    ]
    // Stale: nothing ran, so every message is retried; the newest revision is the one asked for.
    expect(await consume(msgs(1))).toEqual({ retried: ['m0', 'm1', 'm2'], acked: [] })
    expect(calls.at(-1)).toMatchObject({ retentionRevision: 4, retentionGiveUp: false, wrote: true })
    expect(merged).toBe(0)
    // Another failure: the least-delivered message and every one naming a record are retried.
    mode = 'fail'
    expect(await consume([{ body: { v: 1, tenant: 'tr', retentionRevision: 4 }, attempts: 3 }, { body: { v: 1, tenant: 'tr', wrote: true }, attempts: 1 }])).toEqual({ retried: ['m0', 'm1'], acked: [] })
    // At the bound the run is told to give up waiting; it ran, so all are acknowledged.
    mode = 'ok'
    expect(await consume(msgs(RETENTION_STALE_MAX_ATTEMPTS - 1))).toEqual({ retried: [], acked: ['m0', 'm1', 'm2'] })
    expect(calls.at(-1)).toMatchObject({ retentionRevision: 4, retentionGiveUp: false })
    expect(await consume(msgs(RETENTION_STALE_MAX_ATTEMPTS))).toEqual({ retried: [], acked: ['m0', 'm1', 'm2'] })
    expect(calls.at(-1)).toMatchObject({ retentionRevision: 4, retentionGiveUp: true })
    // A message naming no record asks for nothing of the kind.
    expect(await consume([{ body: { v: 1, tenant: 'tr' }, attempts: 1 }])).toEqual({ retried: [], acked: ['m0'] })
    expect(calls.at(-1)!.retentionRevision).toBeUndefined()
  })
})
