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
import { env } from 'cloudflare:workers'
import { afterAll, describe, expect, it } from 'vitest'
import { LOG_TABLES, type LedgerTable, TRACE_TABLES } from '../../contracts/ledger'
import { type MaintReport, engine, enqueueDue, maintMarkerKey, maintainTenant } from '../src/index'
import { quiesce } from './settle'
import { sendLogs, sendSpans } from './signals'
import { DAY_MS, type Sim, type SimTenant, createSim, ingest, ledger, rng } from './sim'

let sim: Sim | undefined
afterAll(() => sim?.restore())

const files = async (t: SimTenant, tables: readonly LedgerTable[]) =>
  (await Promise.all(tables.map((table) => ledger(t).plan({ table, minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })))).flatMap((p) => p.files)
const midnightAfter = (day: string, keepDays: number) => Date.parse(`${day}T00:00:00Z`) + (keepDays + 1) * DAY_MS
const markerDue = async (t: SimTenant) => (await env.CONFIG.getWithMetadata<{ due: number }>(maintMarkerKey(t.name))).metadata?.due ?? null

/** Maintenance until nothing but time is left: no merge to do, nothing in a grace, the sweep done. */
async function settle(t: SimTenant): Promise<MaintReport> {
  let last: MaintReport | undefined
  for (let i = 0; i < 12; i++) {
    last = await maintainTenant(sim!.env, engine, t.name, { compaction: { maxL0AgeMs: 0, minL0Files: 2 }, deleteGraceMs: 0, orphanGraceMs: 0, orphanEveryMs: 0, maxCompactStepMs: 0 })
    if (!last.more && last.compaction.nextDueAt === null && last.purged.waiting === 0 && (last.orphans?.waitingSince ?? undefined) === undefined) return last
    await ledger(t).drain()
  }
  throw new Error(`${t.name} did not settle: ${JSON.stringify(last)}`)
}

describe('an idle tenant\'s spans and logs expire by their own days (D89)', () => {
  it('a tenant with spans and logs and no metric file keeps a marker due when its oldest day passes its retention, and that run removes them', { timeout: 180_000 }, async () => {
    sim = await createSim(2, 4, { signals: true })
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
    const spanDay = spans.map((f) => f.day).sort()[0]!
    const logDay = logs.map((f) => f.day).sort()[0]!
    const due = midnightAfter(spanDay, 4)
    expect(report.nextDueAt, 'the marker follows trace_days, the earliest').toBe(Math.min(due, midnightAfter(logDay, 6)))
    expect(await markerDue(t)).toBe(report.nextDueAt)
    expect((await enqueueDue(sim.env, due - 1)).enqueued).not.toContain(t.name)
    expect((await enqueueDue(sim.env, due)).enqueued).toContain(t.name)

    // The run the cron causes then (policy clock at that midnight) removes the spans and their
    // trace_index files, keeps the logs, and is due again when the logs expire.
    const run = await maintainTenant(sim.env, engine, t.name, { now: due, deleteGraceMs: 3_600_000 })
    expect(run.expired.removed.sort()).toEqual(spans.map((f) => f.key).sort())
    expect(await files(t, TRACE_TABLES)).toEqual([])
    expect((await files(t, LOG_TABLES)).length).toBe(logs.length)
    expect(run.nextDueAt).not.toBeNull()
    expect(run.nextDueAt!).toBeLessThanOrEqual(midnightAfter(logDay, 6))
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
    const logDay = logs.map((f) => f.day).sort()[0]!
    expect(report.nextDueAt).toBe(midnightAfter(logDay, 3))
    const run = await maintainTenant(sim!.env, engine, t.name, { now: midnightAfter(logDay, 3), deleteGraceMs: 3_600_000 })
    expect(run.expired.removed.sort()).toEqual(logs.map((f) => f.key).sort())
    expect(await files(t, LOG_TABLES)).toEqual([])
  })
})
