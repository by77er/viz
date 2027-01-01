/**
 * D82: compaction is priced in CPU before it runs. Workers cannot read their own CPU, so each merge
 * is modelled (from what its files hold, test/price.test.ts, and until that is read from their size and
 * rows, `modelledCpuMs`); a merge's inputs are chosen to fit `maxStepCpuMs`, and a run (`cpuBudgetMs`) never starts the merge that would
 * take it past its budget: it stops with `budget` and `more`, having read and written nothing for
 * that merge, and a later run does it. S10 measured runs of 8 merges at 21 and 28 s of CPU and one
 * killed at the 30 s limit.
 */
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { LiveFile } from '../../contracts/ledger'
import { encodeLogBatch } from '../../engine/wasm/test/signal'
import { DAY_MS, T0, dataKeys, flushSettled, ledgerStub, sha256Hex, shardStub } from '../../flush/test/helpers'
import { CPU_MS_PER_KROW, CPU_MS_PER_MIB, DEFAULT_POLICY, STEP_CPU_MS, type Unit, chooseJob, compactStep, compactTenant, engine, modelledCpuMs, readPrices } from '../src/index'
import { pretendLake } from './lake'

const MiB = 1 << 20
const HOUR = 3_600_000
const NS = 1_000_000n

const unit = (i: number, bytes: number, day = '2026-11-18'): Unit => {
  const f = { key: `cell-0/data/logs/tenant=t/day=${day}/L0-s-1-${i}-${i}-0000000${i % 10}.parquet`, table: 'logs', day, bytes, rows: 10, minTs: T0 + i, maxTs: T0 + i, level: 0, precedenceLow: i, precedence: i } as unknown as LiveFile
  return { files: [f], key: f.key, day, level: 0, bytes, minTs: f.minTs, maxTs: f.maxTs, precedenceLow: i, precedence: i }
}

describe('the CPU model (D82)', () => {
  it('prices a merge by table and input bytes', () => {
    expect(modelledCpuMs('logs', 0)).toBe(STEP_CPU_MS)
    expect(modelledCpuMs('logs', 10 * MiB)).toBe(STEP_CPU_MS + 10 * CPU_MS_PER_MIB.logs)
    expect(modelledCpuMs('metric', 16 * MiB)).toBe(STEP_CPU_MS + 16 * CPU_MS_PER_MIB.metric)
    // Ordinary spans (S18: 14,200 rows a MiB) at the byte budget are over the step's CPU cap: the cap binds.
    expect(modelledCpuMs('spans', DEFAULT_POLICY.maxInputBytes, DEFAULT_POLICY.maxInputBytes / MiB * 14_200)).toBeGreaterThan(DEFAULT_POLICY.maxStepCpuMs)
    expect(modelledCpuMs('metric', DEFAULT_POLICY.maxInputBytes)).toBeLessThanOrEqual(DEFAULT_POLICY.maxStepCpuMs)
  })

  it('prices spans and trace_index by rows where rows cost more than bytes (review of D82, M-3)', () => {
    // S18's spans: 14,200 rows a MiB. 10 MiB of them is priced by rows, above the bytes price.
    expect(modelledCpuMs('spans', 10 * MiB, 142_000)).toBe(Math.ceil(STEP_CPU_MS + 142 * CPU_MS_PER_KROW.spans))
    expect(modelledCpuMs('spans', 10 * MiB, 142_000)).toBeGreaterThan(modelledCpuMs('spans', 10 * MiB))
    // Few rows: the bytes price.
    expect(modelledCpuMs('spans', 10 * MiB, 1000)).toBe(modelledCpuMs('spans', 10 * MiB))
    expect(modelledCpuMs('trace_index', 10 * MiB, 1_000_000)).toBe(Math.ceil(STEP_CPU_MS + 1000 * CPU_MS_PER_KROW.trace_index))
    // Metrics: at two bytes a sample by bytes, when they compress better by rows.
    expect(modelledCpuMs('metric', 10 * MiB, 2_000_000)).toBe(modelledCpuMs('metric', 10 * MiB))
    expect(modelledCpuMs('metric', 10 * MiB, 10_000_000)).toBe(Math.ceil(STEP_CPU_MS + 10_000 * CPU_MS_PER_KROW.metric))
    // Logs (S19): at S19's density (15,000 rows a MiB) the bytes price; row-dense logs by rows.
    expect(modelledCpuMs('logs', 10 * MiB, 150_000)).toBe(modelledCpuMs('logs', 10 * MiB))
    expect(modelledCpuMs('logs', 10 * MiB, 1_000_000)).toBe(Math.ceil(STEP_CPU_MS + 1000 * CPU_MS_PER_KROW.logs))
    expect(modelledCpuMs('logs', 10 * MiB, 1_000_000)).toBeGreaterThan(modelledCpuMs('logs', 10 * MiB))
    // A merge's inputs are chosen by the larger price: spans files of 3 MiB with 50,000 rows each
    // (3,250 ms by rows, 2,100 by bytes): two fit 8 s, three do not.
    const spans = (i: number) => { const u = unit(i, 3 * MiB); (u.files[0] as { rows: number }).rows = 50_000; return u }
    const closed = Date.parse('2026-11-18T00:00:00Z') + 2 * DAY_MS + DEFAULT_POLICY.closeAfterMs
    expect(chooseJob([0, 1, 2, 3].map(spans), closed, DEFAULT_POLICY, [], 'spans').job!.inputs).toHaveLength(2)
  })

  it('chooses a merge\'s inputs to fit the step\'s CPU cap, by the table\'s price', () => {
    const units = Array.from({ length: 8 }, (_, i) => unit(i, 3 * MiB))
    const closed = Date.parse('2026-11-18T00:00:00Z') + 2 * DAY_MS + DEFAULT_POLICY.closeAfterMs
    // spans: 3 x 3 MiB = 6,400 ms modelled fits 8,000; a fourth (8,500) does not.
    const spans = chooseJob(units, closed, DEFAULT_POLICY, [], 'spans').job!
    expect(spans.inputs).toHaveLength(3)
    expect(modelledCpuMs('spans', spans.inputs.reduce((a, u) => a + u.bytes, 0))).toBeLessThanOrEqual(DEFAULT_POLICY.maxStepCpuMs)
    // The same files priced as logs or metrics: the byte budget binds first (3 x 3 MiB <= 10 MiB).
    expect(chooseJob(units, closed, DEFAULT_POLICY, [], 'logs').job!.inputs).toHaveLength(3)
    expect(chooseJob(units, closed, DEFAULT_POLICY, [], 'metric').job!.inputs).toHaveLength(3)
    // A file that alone is over the cap is left as it is (as one over the byte budget is).
    const big = [unit(0, 12 * MiB), unit(1, 12 * MiB)]
    expect(chooseJob(big, closed, DEFAULT_POLICY, [], 'spans').job).toBeNull()
    expect(chooseJob(big, closed, { ...DEFAULT_POLICY, maxStepCpuMs: 60_000, maxInputBytes: 32 * MiB }, [], 'spans').job!.inputs).toHaveLength(2)
  })
})

describe('files too large for a merge (D113)', () => {
  it('are counted by the run that leaves them, of every table, and the others are merged', async () => {
    const lake = pretendLake()
    const most = DEFAULT_POLICY.maxInputBytes
    const held = { rows: 10, values: 100, rawBytes: 1000 }
    for (const bytes of [1000, most + 1, 1000, most]) lake.add('logs', '2026-11-18', 1, held, bytes)
    lake.add('trace_index', '2026-11-18', 0, held, most + 1)
    // At the top level it is where it belongs.
    lake.add('logs', '2026-11-18', 2, held, most + 1)
    const now = Date.parse('2026-11-20T00:00:00Z')
    const run = await compactTenant(lake.env, lake.engine, 'pretend', { now })
    expect([run.merged > 0, run.tooLarge, run.more]).toEqual([true, 2, false])
    expect(lake.live('logs').map((f) => f.level).sort()).toEqual([1, 2, 2, 2])
    expect((await compactTenant(lake.env, lake.engine, 'pretend', { now, policy: { maxInputBytes: most + 1 } })).tooLarge).toBeUndefined()
  })
})

let n = 0
/** A log stream with `perHour` flushed one-batch units in each of hours 12 and 13 of T0's day, one line each, `pad` characters longer. */
async function logUnits(perHour: number, pad = 0) {
  const id = `bud-${Date.now().toString(36)}-${n++}`
  const tenant = `cb-${id}`
  const shardName = `pool-${id}/logs/0`
  const shard = shardStub(shardName)
  for (const hour of [0, 1]) {
    for (let i = 0; i < perHour; i++) {
      const ts = BigInt(T0 + hour * HOUR + i * 60_000) * NS
      const payload = encodeLogBatch([{ labels: { service_name: 'api' } }], [{ entry: 0, ts, line: `line ${hour} ${i}${'.'.repeat(pad)}` }])
      const rows = new DataView(payload.buffer, payload.byteOffset).getUint32(8, true)
      expect((await shard.append({ tenant, epoch: 1, fingerprint: await sha256Hex(payload), payload, rows })).status).toBe('ok')
      await shard.seal(tenant)
    }
  }
  expect(await flushSettled(env, engine, tenant, shardName)).toMatchObject({ status: 'ok', awaitingLog: false })
  return { tenant, ledger: ledgerStub(tenant) }
}
const QUIET = T0 + 3 * HOUR
const liveLogs = async (l: ReturnType<typeof ledgerStub>) => (await l.plan({ table: 'logs', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })).files.map((f) => f.key).sort()

describe('a run spends at most its CPU budget (D82)', () => {
  it('a step whose merge costs more than the budget reads and writes nothing, and says so', async () => {
    const t = await logUnits(4)
    const before = { live: await liveLogs(t.ledger), objects: await dataKeys(t.tenant) }
    const r = await compactStep(env, engine, t.tenant, { now: QUIET, cpuBudgetMs: STEP_CPU_MS - 1 })
    expect(r).toMatchObject({ status: 'budget', cpuBudgetMs: STEP_CPU_MS - 1, job: { table: 'logs', level: 1 } })
    expect(r.status === 'budget' && r.job.modelledCpuMs).toBeGreaterThan(STEP_CPU_MS - 1)
    expect(await liveLogs(t.ledger)).toEqual(before.live)
    expect(await dataKeys(t.tenant)).toEqual(before.objects)
  })

  it('a run merges while the next merge fits what is left, then stops with `more`; the next run finishes', async () => {
    const t = await logUnits(4)
    // Room for one small merge (about STEP_CPU_MS) but not two.
    const one = await compactTenant(env, engine, t.tenant, { now: QUIET, cpuBudgetMs: 1.5 * STEP_CPU_MS })
    expect(one.steps.map((s) => s.status)).toEqual(['merged', 'budget'])
    expect(one).toMatchObject({ merged: 1, more: true })
    expect(one.modelledCpuMs).toBeLessThanOrEqual(1.5 * STEP_CPU_MS)
    expect(one.modelledCpuMs).toBe(one.steps[0]!.status === 'merged' ? one.steps[0]!.job.modelledCpuMs : -1)
    const rest = await compactTenant(env, engine, t.tenant, { now: QUIET, cpuBudgetMs: 10 * STEP_CPU_MS })
    expect(rest.steps.map((s) => s.status)).toEqual(['merged', 'idle'])
    expect(rest.more).toBe(false)
    // Two level-1 files, one per hour: the same result as one run with no budget would give.
    const live = await t.ledger.plan({ table: 'logs', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })
    expect(live.files.map((f) => f.level)).toEqual([1, 1])
  })

  it('a log step chooses its inputs by the logs price of what they hold', async () => {
    const t = await logUnits(4, 200_000)
    const files = (await t.ledger.plan({ table: 'logs', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })).files
    const prices = new Map<string, number>()
    await readPrices(env.BUCKET, files, prices)
    const each = Math.max(...prices.values())
    expect(each).toBeGreaterThan(2)
    // Room for two of them and a half. By their size, which is small (one letter, repeated), four would fit.
    const cap = Math.ceil(STEP_CPU_MS + 2.5 * each)
    expect(modelledCpuMs('logs', files.slice(0, 4).reduce((a, f) => a + f.bytes, 0), 4)).toBeLessThanOrEqual(cap)
    const r = await compactStep(env, engine, t.tenant, { now: QUIET, policy: { maxStepCpuMs: cap } })
    expect(r.status).toBe('merged')
    if (r.status !== 'merged') return
    expect(r.job.table).toBe('logs')
    expect(r.job.inputs).toHaveLength(2)
    expect(r.job.modelledCpuMs).toBeLessThanOrEqual(cap)
  })

  it('X4 (review of D82): a merge that ends `conflict` after doing its work is charged, to the run and through `charge` as it starts', async () => {
    const t = await logUnits(4)
    const day = (await t.ledger.plan({ table: 'logs', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })).files[0]!.day
    const next = new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10)
    let puts = 0
    const charged: number[] = []
    const r = await compactTenant(env, engine, t.tenant, {
      now: QUIET,
      cpuBudgetMs: 100 * STEP_CPU_MS,
      charge: (ms) => charged.push(ms),
      hooks: {
        // Retention removes the day between the second merge's PUTs and its swap: it conflicts, its work done.
        afterPut: async () => {
          if (++puts === 2) await t.ledger.expire({ table: 'logs', beforeDay: next })
        },
      },
    })
    const ran = r.steps.filter((s) => s.status !== 'idle' && s.status !== 'budget')
    expect(ran.map((s) => s.status)).toEqual(['merged', 'conflict'])
    const prices = ran.map((s) => (s.status === 'merged' || s.status === 'conflict' ? s.job.modelledCpuMs : -1))
    expect(prices.every((p) => p > STEP_CPU_MS)).toBe(true)
    expect(r.modelledCpuMs).toBe(prices[0]! + prices[1]!)
    expect(charged).toEqual(prices)
  })

  it('without a budget it runs as before D82 (the Workflow and direct callers)', async () => {
    const t = await logUnits(4)
    const r = await compactTenant(env, engine, t.tenant, { now: QUIET })
    expect(r.steps.map((s) => s.status)).toEqual(['merged', 'merged', 'idle'])
    expect(r.modelledCpuMs).toBeGreaterThan(2 * STEP_CPU_MS)
  })
})
