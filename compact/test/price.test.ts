/// <reference path="../../engine/wasm/js/wasm.d.ts" />
/**
 * What a merge is priced by (src/price.ts; design/DECISIONS.md D113): the prices are not below what
 * merges cost on Cloudflare; `readPrices` asks R2 for the ends of the files only; and a step chooses its
 * inputs by what they hold, not by what their size and rows suggest.
 */
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { LedgerTable, LiveFile } from '../../contracts/ledger'
import { encodeSpanBatch, id } from '../../engine/wasm/test/signal'
import { T0, flushSettled, ledgerStub, sha256Hex, shardStub } from '../../flush/test/helpers'
import measured from '../../spikes/s28-merge-price/measured.json'
import { type Held, footerBytes, held } from '../src/footer'
import { DEFAULT_POLICY, FailedMerges, FooterReads, KeptPrices, LOOK_AGAIN_MS, MS_PER_SHARED_MIB, PRICES, STEP_CPU_MS, type Unit, chooseJob, compactStep, compactTenant, engine, fileMs, jobMs, modelledCpuMs, readPrices } from '../src/index'
import { everyTable } from './files'
import { pretendLake } from './lake'

const HOUR = 3_600_000
const NS = 1_000_000n

/** S28 (`spikes/s28-merge-price/`): merges measured on Cloudflare, what their input files hold, and the CPU of each run, cheapest first. */
interface Measured {
  kind: string
  shape: string
  merge: string
  files: number
  holds: Partial<Record<LedgerTable, Held & { bytes: number }>>
  cpuMs: number[]
}

describe('the prices against what merges cost on Cloudflare (S28)', () => {
  const MERGES = (measured as Measured[]).map((m) => ({
    ...m, name: `${m.kind} ${m.shape} ${m.merge}`, dearest: Math.max(...m.cpuMs), median: m.cpuMs[m.cpuMs.length >> 1]!,
    price: STEP_CPU_MS + Object.entries(m.holds).reduce((a, [table, h]) => a + fileMs(table as LedgerTable, h), 0),
  }))
  /** What the policy may pick. */
  const PICKED = MERGES.filter((m) => m.price <= DEFAULT_POLICY.maxStepCpuMs)
  /** What a small merge may cost over its price, once in a while: most likely an isolate's first, while the engine's WASM is compiled. */
  const COLD_MS = 500

  it('no merge that the policy can pick cost more than its price in any run, but for what a cold isolate costs', () => {
    for (const m of PICKED) expect(m.dearest, m.name).toBeLessThanOrEqual(m.price + (m.price < 2_000 ? COLD_MS : 0))
    // How far the measurements reach towards what the policy may pick (8 s), by the kind of table. trace_index
    // merges are as large as a step may read long before.
    for (const [kind, ms] of [['metric', 4_000], ['spans', 7_500], ['trace_index', 5_500], ['logs', 5_500]] as const) {
      expect(Math.max(...PICKED.filter((m) => m.kind === kind).map((m) => m.price)), kind).toBeGreaterThan(ms)
    }
    expect(MERGES.length).toBeGreaterThan(100)
    expect(MERGES.reduce((a, m) => a + m.cpuMs.length, 0)).toBeGreaterThan(5.5 * MERGES.length)
  })

  it('ordinary data is not priced much higher than it costs', () => {
    const ordinary = PICKED.filter((m) => ['steady', 'attributes12', 'lines'].includes(m.shape) && m.price > 1_000)
    expect(ordinary.length).toBeGreaterThan(6)
    for (const m of ordinary) expect(m.price / m.median, m.name).toBeLessThan(2.6)
  })
})

describe('the price of a file', () => {
  it('is so much a value and so much a byte before compression, by its table', () => {
    for (const [table, p] of Object.entries(PRICES) as [LedgerTable, (typeof PRICES)[LedgerTable]][]) {
      expect(fileMs(table, { rows: 5, values: 1_000_000, rawBytes: 3 << 20 }), table).toBeCloseTo(p.nsPerValue + 3 * p.msPerRawMiB)
      expect(fileMs(table, { rows: 5, values: 1_000_000, rawBytes: 3 << 20, sharedBytes: 7 << 20 }), table).toBeCloseTo(p.nsPerValue + 3 * p.msPerRawMiB + 7 * MS_PER_SHARED_MIB)
    }
  })

  it('is read from the end of the file: one range read, or a second when the footer is longer', async () => {
    const files = Object.entries(everyTable())
    const { bytes } = files[0]![1]
    // The same file with a long name for its writer in its footer.
    const pad = 200_000
    const size = footerBytes(bytes)
    const metadata = bytes.subarray(bytes.byteLength - size, bytes.byteLength - 8)
    const long = new Uint8Array(bytes.byteLength + pad + 4)
    long.set(bytes.subarray(0, bytes.byteLength - 9))
    long.set([0x88, 0x80 | (pad & 127), 0x80 | ((pad >> 7) & 127), pad >> 14], bytes.byteLength - 9)
    new DataView(long.buffer).setUint32(long.byteLength - 8, metadata.byteLength + pad + 4, true)
    long.set([0x50, 0x41, 0x52, 0x31], long.byteLength - 4)
    expect(held(long)).toEqual(held(bytes))
    files.push(['a long footer', { table: files[0]![1].table, bytes: long }])

    const live: LiveFile[] = []
    for (const [name, f] of files) {
      const key = `price/${name}`
      await env.BUCKET.put(key, f.bytes)
      live.push({ key, table: f.table, bytes: f.bytes.byteLength } as LiveFile)
    }
    let flying = 0
    let most = 0
    const asked: [string, number, number][] = []
    const bucket = {
      get: async (key: string, o: { range: { offset: number; length: number } }) => {
        asked.push([key, o.range.offset, o.range.length])
        most = Math.max(most, ++flying)
        const r = await env.BUCKET.get(key, o)
        flying--
        return r
      },
    } as unknown as R2Bucket
    const prices = new Map<string, number>()
    await readPrices(bucket, live, prices)
    for (const [i, f] of live.entries()) expect(prices.get(f.key), f.key).toBe(fileMs(f.table, held(files[i]![1].bytes)))
    expect(most).toBeLessThanOrEqual(6)
    // Every read is an end of the file, 128 KiB of it at most unless its footer is longer.
    for (const [key, offset, length] of asked) expect(offset + length).toBe(live.find((f) => f.key === key)!.bytes)
    expect(asked.filter(([, , length]) => length > 128 << 10).map(([key, , length]) => [key, length])).toEqual([['price/a long footer', footerBytes(long)]])
    expect(asked).toHaveLength(live.length + 1)
    await expect(readPrices(env.BUCKET, [{ ...live[0]!, key: 'price/gone' }], prices)).rejects.toThrow('price/gone')
  })
})

describe('a merge is chosen by what its files hold', () => {
  const unit = (i: number, bytes: number, rows: number, table: LedgerTable = 'spans'): Unit => {
    const f = { key: `${table}-${i}`, table, day: '2026-11-18', bytes, rows, minTs: T0 + i, maxTs: T0 + i, level: 0, precedenceLow: i, precedence: i } as unknown as LiveFile
    return { files: [f], key: f.key, day: f.day, level: 0, bytes, minTs: f.minTs, maxTs: f.maxTs, precedenceLow: i, precedence: i }
  }
  const CLOSED = Date.parse('2026-11-20T03:00:00Z')

  it('known prices count as they are, and the others by their size and rows', () => {
    const units = [0, 1, 2, 3, 4, 5].map((i) => unit(i, 1 << 20, 1000))
    const guess = modelledCpuMs('spans', 1 << 20, 1000) - STEP_CPU_MS
    expect(jobMs('spans', units)).toBe(STEP_CPU_MS + 6 * guess)
    const prices = new Map([['spans-0', 3000], ['spans-1', 3000]])
    expect(jobMs('spans', units, prices)).toBe(STEP_CPU_MS + 6000 + 4 * guess)
    const take = (known: Map<string, number>) => chooseJob(units, CLOSED, DEFAULT_POLICY, [], 'spans', known).job?.inputs.map((u) => u.key)
    expect(take(new Map())).toHaveLength(6)
    // 100 + 3000 + 3000 + 700 + 700 fits 8,000; a third unknown one does not.
    expect(take(prices)).toEqual(['spans-0', 'spans-1', 'spans-2', 'spans-3'])
    // One that is over the limit alone is passed over, and the next start is tried.
    expect(take(new Map([['spans-0', 9000]]))).toEqual(['spans-1', 'spans-2', 'spans-3', 'spans-4', 'spans-5'])
    expect(take(new Map(units.map((u) => [u.key, 9000])))).toBeUndefined()
  })

  it('a step reads the footers of the files it would merge, and merges as many as really fit', async () => {
    const name = `price-${Date.now().toString(36)}`
    const tenant = `t-${name}`
    const shard = shardStub(`pool-${name}/traces/0`)
    for (let i = 0; i < 6; i++) {
      // Three hundred spans with 128 attributes each: few rows, small files, many values.
      const payload = encodeSpanBatch([{ resourceFp: 1n, resource: [['service.name', { s: 'api' }]] }], Array.from({ length: 300 }, (_, k) => ({ entry: 0, traceId: id(16, 1 + i), spanId: Uint8Array.of(1, k >> 8, k & 255, 0, 0, 0, 0, i), start: BigInt(T0 + i * 1000 + k) * NS, end: BigInt(T0 + i * 1000 + k + 5) * NS, name: 'op', attrs: Array.from({ length: 128 }, (_, a) => [`k${String(a).padStart(3, '0')}`, { s: 'v' }] as [string, { s: string }]) })))
      expect((await shard.append({ tenant, epoch: 1, fingerprint: await sha256Hex(payload), payload, rows: 300 })).status).toBe('ok')
      await shard.seal(tenant)
    }
    expect(await flushSettled(env, engine, tenant, `pool-${name}/traces/0`)).toMatchObject({ status: 'ok', awaitingLog: false })
    const files = (await ledgerStub(tenant).plan({ table: 'spans', minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })).files
    const exact = new Map(await Promise.all(files.map(async (f) => [f.key, fileMs('spans', held(new Uint8Array(await (await env.BUCKET.get(f.key))!.arrayBuffer())))] as const)))
    const guessed = modelledCpuMs('spans', files.reduce((a, f) => a + f.bytes, 0), files.reduce((a, f) => a + f.rows, 0))
    // Room for three of them; by size and rows all six would fit.
    const maxStepCpuMs = Math.ceil(STEP_CPU_MS + Math.max(...exact.values()) * 3.5)
    expect(guessed).toBeLessThan(maxStepCpuMs)
    const reads: string[] = []
    const BUCKET = new Proxy(env.BUCKET, { get: (b, p) => (p === 'get' ? (key: string, o?: { range?: unknown }) => (reads.push(o?.range ? 'footer' : 'file'), b.get(key, o as R2GetOptions)) : (Reflect.get(b, p) as (...a: unknown[]) => unknown).bind(b)) })
    const prices = new Map<string, number>()
    const r = await compactStep({ ...env, BUCKET }, engine, tenant, { now: T0 + 3 * HOUR, policy: { maxStepCpuMs }, prices })
    expect(r).toMatchObject({ status: 'merged', job: { table: 'spans' } })
    if (r.status !== 'merged') return
    expect(r.job.inputs).toHaveLength(3)
    expect(r.job.modelledCpuMs).toBe(Math.ceil(STEP_CPU_MS + r.job.inputs.reduce((a, k) => a + exact.get(k)!, 0)))
    expect(r.job.modelledCpuMs).toBeLessThanOrEqual(maxStepCpuMs)
    // The six footers were read once, and then only the three files.
    expect(reads.sort()).toEqual([...Array.from({ length: 3 }, () => 'file'), ...Array.from({ length: 6 }, () => 'footer')])
    expect(prices.size).toBe(6)
    // The next step knows the other three already, and reads the footer of the first one's output only if it takes it.
    reads.length = 0
    const next = await compactStep({ ...env, BUCKET }, engine, tenant, { now: T0 + 3 * HOUR, policy: { maxStepCpuMs }, prices })
    expect(next).toMatchObject({ status: 'merged', job: { inputs: expect.anything() } })
    expect(reads.filter((x) => x === 'footer').length).toBeLessThanOrEqual(1)
  })
})

/**
 * Files whose size and rows say that eight of them make a merge and whose footers say that no two do: log
 * lines with very many metadata entries (S28, `metadata` "eight").
 */
describe('what a run reads of footers', () => {
  const DENSE = { rows: 29_680, values: 7_870_000, rawBytes: 3_774_874 }
  const small = { rows: 100, values: 1_000, rawBytes: 10_000 }
  const NOW = Date.parse('2026-12-20T12:00:00Z')
  const day = (i: number) => new Date(Date.parse('2026-09-01T00:00:00Z') + i * 86_400_000).toISOString().slice(0, 10)
  function dense(days: number, a: number) {
    const lake = pretendLake()
    for (let d = 0; d < days; d++) for (let i = 0; i < a; i++) lake.add('logs', day(d), 2, DENSE, 587_202)
    return lake
  }
  /** Numbers from 0 to 1 that repeat from run to run. */
  const seeded = () => {
    let s = 7
    return () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32
  }

  it('a price is read once: the next run of a tenant with nothing to merge reads nothing', async () => {
    const lake = dense(30, 20)
    const prices = new KeptPrices()
    expect(await compactTenant(lake.env, lake.engine, 'pretend', { now: NOW, prices })).toMatchObject({ merged: 0, more: false, nextDueAt: null })
    expect(lake.footers).toHaveLength(600)
    await compactTenant(lake.env, lake.engine, 'pretend', { now: NOW, prices })
    expect(lake.footers).toHaveLength(600)
  })

  it('what is kept is bounded: the price learnt first is forgotten', () => {
    const prices = new KeptPrices(3)
    for (const k of ['a', 'b', 'c', 'd']) prices.set(k, 1)
    expect([...prices.keys()]).toEqual(['b', 'c', 'd'])
  })

  it('a run reads no more than it may, and says when to look again', async () => {
    const lake = dense(90, 20)
    const reads = new FooterReads(400, seeded())
    const run = await compactTenant(lake.env, lake.engine, 'pretend', { now: NOW, prices: new KeptPrices(), reads })
    // A quarter for each kind of table.
    expect(lake.footers).toHaveLength(100)
    expect([reads.made, reads.left]).toEqual([100, true])
    expect(run).toMatchObject({ merged: 0, more: false, nextDueAt: NOW + LOOK_AGAIN_MS })
    // With room for all of them nothing is passed over.
    const all = new FooterReads(8 * 1_800, seeded())
    expect(await compactTenant(lake.env, lake.engine, 'pretend', { now: NOW, prices: new KeptPrices(), reads: all })).toMatchObject({ more: false, nextDueAt: null })
    expect([all.made, all.left]).toEqual([1_800, false])
  })

  it('very many files that cannot be merged keep back no other merge for good, even if no run remembers a price', async () => {
    const lake = dense(40, 20)
    // Behind all of them: a merge of the same table, and one of another.
    for (let i = 0; i < 4; i++) lake.add('logs', day(41), 0, small, 10_000)
    for (let i = 0; i < 4; i++) lake.add('trace_index', day(41), 0, small, 10_000)
    const random = seeded()
    const late = () => lake.live('logs').filter((f) => f.day === day(41))
    let runs = 0
    while (late().length > 1 && runs < 200) {
      const before = lake.footers.length
      const run = await compactTenant(lake.env, lake.engine, 'pretend', { now: NOW, prices: new KeptPrices(), failed: new FailedMerges(), reads: new FooterReads(400, random) })
      expect(lake.footers.length - before).toBeLessThanOrEqual(200)
      if (++runs === 1) expect(lake.live('trace_index').map((f) => f.level)).toEqual([2])
      // What merged something and passed files over goes on at once; what only passed them over does not.
      expect(run.more).toBe(run.merged > 0)
    }
    expect(late().map((f) => f.level)).toEqual([2])
    // 50 of 800 files from a random place on, each run.
    expect(runs).toBeLessThan(60)
  })

  it('no merge jumps over a file that was passed over: it is live, though this run does without it', async () => {
    const lake = pretendLake()
    const old = [0, 1].map(() => lake.add('logs', day(0), 0, small, 10_000))
    const between = lake.add('logs', day(0), 0, small, 10_000)
    const late = [0, 1].map(() => lake.add('logs', day(0), 0, small, 10_000))
    // The prices of the others are known, and there is no room to read the footer of the one between them.
    const prices = new Map([...old, ...late].map((f) => [f.key, 1]))
    const swaps: string[][] = []
    const inner = lake.env.LEDGER.get(lake.env.LEDGER.idFromName('pretend'))
    const LEDGER = { idFromName: (n: string) => n, get: () => ({ plan: inner.plan, replace: (r: { remove: string[]; add: never[] }) => (swaps.push(r.remove), inner.replace(r as never)) }) } as unknown as typeof lake.env.LEDGER
    const reads = new FooterReads(0, seeded())
    const run = await compactTenant({ ...lake.env, LEDGER }, lake.engine, 'pretend', { now: NOW, prices, reads })
    expect([lake.footers.includes(between.key), reads.left]).toEqual([false, true])
    expect(swaps.length).toBeGreaterThan(0)
    expect(lake.live('logs').some((f) => f.key === between.key)).toBe(true)
    for (const s of swaps) expect(s.some((k) => old.some((f) => f.key === k)) && s.some((k) => late.some((f) => f.key === k))).toBe(false)
    expect(run.steps.filter((x) => x.status === 'conflict' || x.status === 'error')).toEqual([])
  })

  it('with a warm memory each run goes on where the prices end, and then reads nothing', async () => {
    const lake = dense(40, 20)
    const prices = new KeptPrices()
    const random = seeded()
    let runs = 0
    for (let left = true; left && runs < 100; runs++) {
      const reads = new FooterReads(800, random)
      await compactTenant(lake.env, lake.engine, 'pretend', { now: NOW, prices, reads })
      left = reads.left
    }
    expect(runs).toBeLessThan(20)
    expect(lake.footers).toHaveLength(800)
    expect(new Set(lake.footers).size).toBe(800)
  })
})
