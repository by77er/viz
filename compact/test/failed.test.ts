/// <reference path="../../engine/wasm/js/wasm.d.ts" />
/**
 * A merge that fails costs only itself (design/DECISIONS.md D113): the work on the other tables goes
 * on in the same run, its files are left out of later merges until they are due again, and they are
 * then tried half as many at a time, until a file no merge can take is alone. What a reader sees never
 * changes. In workerd against the real Shard, Ledger and flush; the engine, R2 or the ledger is made
 * to fail where a test needs it.
 */
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { parquetReadObjects } from '../../bench/node_modules/hyparquet/src/index.js'
import { type LedgerTable, type LiveFile, TABLES } from '../../contracts/ledger'
import { encodeLogBatch, encodeSpanBatch, id } from '../../engine/wasm/test/signal'
import { T0, append, flushSettled, ledgerStub, sha256Hex, shardStub, someSamples } from '../../flush/test/helpers'
import { type CompactEnv, type CompactRun, FAILURES_BEFORE_PAUSE, FailedMerges, type JobSummary, MAX_ASIDE, MAX_FAILED, type MergeKind, PAUSE_MS, RETRY_AFTER_MS, compactStep, compactTenant, contentHash, engine, filesOf, kindOf, nextInputs } from '../src/index'
import { pretendLake } from './lake'

const MIN = 60_000
const HOUR = 60 * MIN
const NS = 1_000_000n
/** A policy clock at which the hour of T0 is quiet and its day is open. */
const QUIET = T0 + 30 * MIN

type Signal = 'metrics' | 'traces' | 'logs'

let n = 0
/** One tenant that sends metrics, spans and logs, each to a shard of its own. */
function tenant(prefix: string) {
  const tag = `${prefix}-${Date.now().toString(36)}-${n++}`
  const name = `cf-${tag}`
  const shards: Record<Signal, string> = { metrics: `pool-${tag}/0`, traces: `pool-${tag}/traces/0`, logs: `pool-${tag}/logs/0` }
  const ledger = ledgerStub(name)
  const files = async (table: LedgerTable): Promise<LiveFile[]> => (await ledger.plan({ table, minTs: 0, maxTs: Number.MAX_SAFE_INTEGER })).files.sort((a, b) => a.precedence - b.precedence)
  let sent = 0
  return {
    name,
    ledger,
    files,
    /**
     * `count` units of one signal, flushed. Every unit of spans also writes span 1 of trace 99 again,
     * under a name that says which write it was: a reader must see the last one.
     */
    async flush(signal: Signal, count: number): Promise<void> {
      const shard = shardStub(shards[signal])
      for (let k = 0; k < count; k++) {
        const i = sent++
        const at = BigInt(T0 + i * 1000) * NS
        if (signal === 'metrics') await append(shard, name, someSamples(name, T0 + i * 1000, 12, i))
        else {
          const payload =
            signal === 'traces'
              ? encodeSpanBatch([{ resourceFp: 1n, resource: [['service.name', { s: 'api' }]] }], [
                  { entry: 0, traceId: id(16, 1 + (i % 90)), spanId: id(8, 7), start: at, end: at + 9n, name: `span ${i}` },
                  { entry: 0, traceId: id(16, 99), spanId: id(8, 1), start: BigInt(T0) * NS, end: BigInt(T0) * NS + 5n, name: `write ${i}` },
                ])
              : encodeLogBatch([{ labels: { service_name: 'api' } }], [{ entry: 0, ts: at, line: `line ${i}` }])
          const rows = new DataView(payload.buffer, payload.byteOffset).getUint32(8, true)
          expect((await shard.append({ tenant: name, epoch: 1, fingerprint: await sha256Hex(payload), payload, rows })).status).toBe('ok')
        }
        await shard.seal(name)
      }
      expect(await flushSettled(env, engine, name, shards[signal])).toMatchObject({ status: 'ok', awaitingLog: false })
    },
    /** What a reader sees: every row by its key, the files read in precedence order and the later winning. */
    async rows(): Promise<string[]> {
      const seen = new Map<string, string>()
      const hex = (b: unknown) => Array.from(b as Uint8Array, (x) => x.toString(16).padStart(2, '0')).join('')
      for (const table of ['metric_samples', 'spans', 'logs'] as const) {
        for (const f of await files(table)) {
          for (const r of (await parquetReadObjects({ file: await (await env.BUCKET.get(f.key))!.arrayBuffer() })) as Record<string, unknown>[]) {
            if (table === 'spans') seen.set(`${hex(r.trace_id)}/${hex(r.span_id)}`, String(r.span_name))
            else if (table === 'logs') seen.set(`${r.stream_id}/${r.ts}/${r.line}`, 'line')
            else seen.set(`${r.series_id}/${r.ts}`, String(r.value))
          }
        }
      }
      return [...seen].map(([k, v]) => `${k} ${v}`).sort()
    },
  }
}

type Merges = { kind: MergeKind; files: string[] }[]
/**
 * The engine, recording every merge it is asked for by the content hashes of its inputs, and failing
 * those `fails` picks. (The two merges of a metric pair of tables are recorded once, by the samples.)
 */
async function watched(t: ReturnType<typeof tenant>, fails: (m: Merges[number]) => 'throw' | 'lose rows' | null) {
  const asked: Merges = []
  const names = new Map<string, string>()
  /** Learn the bytes of the live files, so that an input can be named: call it after every flush. */
  const learn = async () => {
    for (const table of TABLES) for (const f of await t.files(table)) names.set(await digest(new Uint8Array(await (await env.BUCKET.get(f.key))!.arrayBuffer())), contentHash(f.key))
  }
  const digest = async (b: Uint8Array) => `${b.byteLength}:${quick(b)}`
  const quick = (b: Uint8Array) => { let h = 2166136261; for (const x of b) h = Math.imul(h ^ x, 16777619) >>> 0; return h }
  const nameOf = (b: Uint8Array) => names.get(`${b.byteLength}:${quick(b)}`) ?? 'a merge output'
  const wrapped = {
    ...engine,
    mergeFiles: (table: Parameters<typeof engine.mergeFiles>[0], inputs: Uint8Array[]) => {
      if (table !== 'metric_samples') return engine.mergeFiles(table, inputs)
      const m = { kind: 'metric' as const, files: inputs.map(nameOf) }
      asked.push(m)
      const how = fails(m)
      if (how === 'throw') throw new Error('injected: this file cannot be read')
      const out = engine.mergeFiles(table, inputs)
      return how === 'lose rows' ? { ...out, rows: 1 } : out
    },
    mergeSignalFiles: (table: Parameters<typeof engine.mergeSignalFiles>[0], inputs: Uint8Array[]) => {
      const m = { kind: table, files: inputs.map(nameOf) }
      asked.push(m)
      const how = fails(m)
      if (how === 'throw') throw new Error('injected: this file cannot be read')
      const out = engine.mergeSignalFiles(table, inputs)
      return how === 'lose rows' ? { ...out, rows: 1 } : out
    },
  }
  await learn()
  return { engine: wrapped as unknown as typeof engine, asked, learn }
}

/** Each step as `kind:status`, an error with its reason. */
const told = (run: CompactRun) => run.steps.map((s) => (s.status === 'idle' ? 'idle' : `${s.job.table ?? 'metric'}:${s.status}${s.status === 'error' ? `(${s.reason})` : ''}`))

describe('what is remembered of failed merges', () => {
  it('rests longer after each failure of the same files, and a day at most', () => {
    const m = new FailedMerges()
    let now = T0
    for (const [i, rest] of [...RETRY_AFTER_MS, RETRY_AFTER_MS.at(-1)!].entries()) {
      expect(m.add('logs', ['aaaaaaaa', 'bbbbbbbb'], 'row_count', now)).toMatchObject({ times: i + 1, at: now })
      expect(m.all).toHaveLength(1)
      expect(m.retries('logs', now + rest - 1)).toEqual([])
      expect(m.nextAt(now)).toBe(now + rest)
      now += rest
      expect(m.retries('logs', now)).toHaveLength(1)
      expect(m.nextAt(now)).toBeNull()
    }
    expect(RETRY_AFTER_MS.at(-1)).toBe(24 * HOUR)
  })

  it('files that fail again leave the merge they were part of; a file that is gone is forgotten, and a merge with it', () => {
    const m = new FailedMerges([{ kind: 'spans', files: ['a1', 'a2', 'a3', 'a4'], tried: 4, times: 1, at: T0 - HOUR, reason: 'exception' }])
    m.add('spans', ['a1', 'a2'], 'exception', T0)
    expect(m.all.map((f) => [f.files, f.times])).toEqual([[['a3', 'a4'], 1], [['a1', 'a2'], 2]])
    // Half of the four that failed first, whatever is left of them, and half of the two that failed after them.
    expect(m.all.map(nextInputs)).toEqual([2, 1])
    // Another table's files are another table's.
    m.add('logs', ['a3', 'b3'], 'row_count', T0)
    expect(m.filesOf('spans')).toEqual(new Set(['a1', 'a2', 'a3', 'a4']))
    // The merge that is over is told to whoever said that it failed.
    expect(m.refresh('spans', new Set(['a2']), T0)).toMatchObject([{ what: 'over', merge: { files: ['a3', 'a4'], times: 1 } }])
    expect(m.all.map((f) => [f.kind, f.files])).toEqual([['spans', ['a2']], ['logs', ['a3', 'b3']]])
  })

  it('a merge noted before it starts counts one failure, whether it then fails or never ends; the second is found out once', () => {
    const m = new FailedMerges()
    const files = ['a1', 'a2']
    expect(m.add('spans', files, 'started', T0)).toMatchObject({ times: 1 })
    expect(m.add('spans', files, 'row_count', T0 + MIN)).toMatchObject({ times: 1, reason: 'row_count' })
    // Tried again, and the invocation ends under it: nobody says so. Five minutes later it is known.
    m.add('spans', files, 'started', T0 + HOUR)
    expect(m.refresh('spans', new Set(files), T0 + HOUR + 4 * MIN)).toEqual([])
    expect(m.refresh('spans', new Set(files), T0 + HOUR + 5 * MIN)).toMatchObject([{ what: 'cut_off', merge: { times: 2, files, reason: 'cut_off' } }])
    expect(m.refresh('spans', new Set(files), T0 + HOUR + 6 * MIN)).toEqual([])
    expect(m.nextAt(T0 + HOUR)).toBe(T0 + 2 * HOUR)
    expect(m.add('spans', ['a1'], 'started', T0 + 2 * HOUR)).toMatchObject({ times: 3 })
    // One that did end, by a run whose note of it was lost: its files are no longer live.
    expect(m.refresh('spans', new Set(['a2']), T0 + 3 * HOUR)).toMatchObject([{ what: 'over', merge: { files: ['a1'], times: 2 } }])
    // One that merged is not held against its files, nor one that lost a race.
    m.add('logs', ['b1', 'b2'], 'started', T0)
    expect(m.end('logs', ['b1', 'b2'])).toEqual([])
    expect(m.all.map((f) => [f.kind, f.files, f.times])).toEqual([['spans', ['a2'], 2]])
  })

  it('a kind of which eight merges failed in a row pauses for six hours, and again after each one more; one that succeeds ends it', () => {
    const m = new FailedMerges()
    for (let i = 0; i < FAILURES_BEFORE_PAUSE; i++) {
      expect(m.may('logs', T0)).toBe('all')
      m.add('logs', [`f${i}`, `g${i}`], 'exception', T0 + i)
    }
    const resumes = T0 + FAILURES_BEFORE_PAUSE - 1 + PAUSE_MS
    expect([m.may('logs', resumes - 1), m.may('logs', resumes), m.may('spans', T0 + 10)]).toEqual(['none', 'all', 'all'])
    // Its files are due long before; they wait with the kind.
    expect(m.hasRetries(T0 + HOUR)).toBe(false)
    expect(m.nextAt(T0 + HOUR)).toBe(resumes)
    // One more fails: another six hours. It says nothing new of its files, which wait no longer than they did.
    expect(m.add('logs', ['f0', 'g0'], 'exception', resumes, false)).toMatchObject({ times: 1 })
    // It was of older files, so new files of the newest day may still be merged.
    expect(m.may('logs', resumes + PAUSE_MS - 1)).toBe('newest')
    expect(m.hasRetries(resumes + PAUSE_MS - 1)).toBe(false)
    // What a caller keeps and gives back is the same.
    const kept = new FailedMerges(m.all, m.inARow)
    expect(kept.inARow).toEqual([{ kind: 'logs', failures: FAILURES_BEFORE_PAUSE + 1, at: resumes, newest: false }])
    kept.succeeded('logs', ['f1', 'g1'], resumes)
    expect([kept.inARow, kept.may('logs', resumes + 1), kept.hasRetries(resumes + 1)]).toEqual([[], 'all', true])
  })

  it('a merge that only started counts in the row if it never ends, and not if it ends without a failure', () => {
    const m = new FailedMerges()
    const row = () => m.inARow.map((r) => r.failures)
    m.add('logs', ['a1'], 'exception', T0)
    m.add('logs', ['b1'], 'started', T0 + MIN)
    expect(row()).toEqual([2])
    m.end('logs', ['b1'])
    expect(m.inARow).toEqual([{ kind: 'logs', failures: 1, at: T0, newest: true }])
    m.add('logs', ['b1'], 'started', T0 + MIN)
    m.add('logs', ['b1'], 'row_count', T0 + 2 * MIN)
    expect(row()).toEqual([2])
    // Six that end their invocations: the kind pauses.
    for (let i = 0; i < FAILURES_BEFORE_PAUSE - 2; i++) m.add('logs', [`c${i}`], 'started', T0 + 3 * MIN)
    expect(new FailedMerges(m.all, m.inARow, m.aside).may('logs', T0 + HOUR)).toBe('none')
    // The last file goes, and the row with it.
    m.refresh('logs', new Set(), T0 + HOUR)
    expect(m.inARow).toEqual([])
  })

  it('is bounded: past a hundred merges of a kind, the files of one that had the fewest are set aside, not forgotten', () => {
    const m = new FailedMerges()
    m.add('logs', ['a', 'b', 'c'], 'exception', T0)
    for (let i = 1; i <= MAX_FAILED; i++) m.add('logs', [`f${i}`, `g${i}`], 'exception', T0 + i)
    expect(m.all).toHaveLength(MAX_FAILED)
    expect(m.aside).toEqual([{ kind: 'logs', files: ['f1', 'g1'], due: T0 + MAX_FAILED + 24 * HOUR }])
    expect(m.filesOf('logs').size).toBe(3 + 2 * MAX_FAILED)
  })

  it('a file that failed alone is set aside: one a day is tried, in turn, and the next at once if it merges', () => {
    const DAY = 24 * HOUR
    let m = new FailedMerges()
    for (const f of ['a', 'b', 'c']) m.add('logs', [f], 'exception', T0)
    expect([m.all, m.asideDue('logs', T0 + DAY - 1), m.nextAt(T0)]).toEqual([[], [], T0 + DAY])
    expect(m.asideDue('logs', T0 + DAY)).toEqual(['a', 'b', 'c'])
    expect(m.hasRetries(T0 + DAY)).toBe(true)
    // Noted before it starts, and then it fails: it goes behind the others, which wait another day.
    m.add('logs', ['a'], 'started', T0 + DAY, false)
    expect(m.asideDue('logs', T0 + DAY)).toEqual([])
    m.add('logs', ['a'], 'exception', T0 + DAY, false)
    expect(m.aside).toEqual([{ kind: 'logs', files: ['b', 'c', 'a'], due: T0 + 2 * DAY }])
    // Two that failed together had the turn as well.
    m.add('logs', ['b', 'c'], 'exception', T0 + 2 * DAY, false)
    expect(m.aside).toEqual([{ kind: 'logs', files: ['a'], due: T0 + 3 * DAY }])
    // One that merges: the others at once. What a caller keeps and gives back is the same, and what is gone is forgotten.
    m = new FailedMerges([], m.inARow, [{ kind: 'logs', files: ['a', 'b', 'c'], due: T0 }])
    m.add('logs', ['a'], 'started', T0 + 3 * DAY, false)
    m.succeeded('logs', ['a'], T0 + 3 * DAY)
    expect(m.asideDue('logs', T0 + 3 * DAY)).toEqual(['b', 'c'])
    m.refresh('logs', new Set(['c']), T0)
    expect(m.aside.map((a) => a.files)).toEqual([['c']])
    m.refresh('logs', new Set(), T0)
    expect(m.aside).toEqual([])
  })

  it('what is set aside is bounded too: past its most the one that has waited the longest is forgotten', () => {
    const files = Array.from({ length: MAX_ASIDE }, (_, i) => `f${i}`)
    const m = new FailedMerges([], [], [{ kind: 'logs', files, due: T0 }])
    m.add('logs', ['late'], 'exception', T0)
    expect([m.aside[0]!.files.length, m.aside[0]!.files[0], m.aside[0]!.files.at(-1)]).toEqual([MAX_ASIDE, 'f1', 'late'])
  })

  it('does not change under its caller: it copies what it is given', () => {
    const given = [{ kind: 'logs' as const, files: ['a', 'b'], tried: 2, times: 1, at: T0, reason: 'exception' as const }]
    new FailedMerges(given).refresh('logs', new Set(), T0)
    expect(given[0]!.files).toEqual(['a', 'b'])
  })
})

describe('a merge that fails costs only itself', () => {
  it('ends the work on its table for the run: the other tables are merged, and the run says when to come back', async () => {
    const t = tenant('kinds')
    for (const s of ['metrics', 'traces', 'logs'] as const) await t.flush(s, 4)
    const before = await t.rows()
    const w = await watched(t, (m) => (m.kind === 'spans' ? 'lose rows' : null))
    const run = await compactTenant(env, w.engine, t.name, { now: QUIET })
    expect(told(run)).toEqual(['metric:merged', 'spans:error(row_count)', 'trace_index:merged', 'logs:merged', 'idle'])
    expect(run).toMatchObject({ merged: 3, more: false, nextDueAt: QUIET + RETRY_AFTER_MS[0]! })
    expect(await t.files('spans')).toHaveLength(4)
    expect(await t.rows()).toEqual(before)
  })

  it('the same for a merge that throws, wherever it was; a single step still rejects', async () => {
    const t = tenant('throws')
    for (const s of ['metrics', 'traces', 'logs'] as const) await t.flush(s, 4)
    const live = await t.files('metric_samples')
    const down = (what: 'get' | 'put') =>
      new Proxy(env.BUCKET, { get: (b, p) => (p === what ? async (k: string, ...a: unknown[]) => { if (k.includes('/metric_samples/')) throw new TypeError(`injected: R2 ${what} failed`); return (b[what] as (...x: unknown[]) => unknown)(k, ...a) } : (Reflect.get(b, p) as (...a: unknown[]) => unknown).bind(b)) })
    const w = await watched(t, (m) => (m.kind === 'metric' ? 'throw' : null))
    const cases: [string, string, CompactEnv, typeof engine][] = [
      ['read', 'TypeError', { ...env, BUCKET: down('get') }, engine],
      ['merge', 'Error', env, w.engine],
      ['write', 'TypeError', { ...env, BUCKET: down('put') }, engine],
      ['swap', 'Error', { ...env, LEDGER: answering((r) => (r.remove[0]!.includes('/metric_') ? { status: 'schema_too_new' } : null)) }, engine],
    ]
    for (const [at, errorName, e, eng] of cases) {
      await expect(compactStep(e, eng, t.name, { now: QUIET }), at).rejects.toMatchObject({ name: 'MergeError', at, job: { day: '2026-11-18' } })
      const run = await compactTenant(e, eng, t.name, { now: QUIET, maxSteps: 1 })
      expect(run.steps, at).toMatchObject([{ status: 'error', reason: 'exception', at, fault: { error: errorName } }])
      expect(await t.files('metric_samples'), at).toEqual(live)
    }
    // The last of them again, with room for the other tables' merges.
    const run = await compactTenant(cases[3]![2], engine, t.name, { now: QUIET })
    expect(told(run)).toEqual(['metric:error(exception)', 'spans:merged', 'trace_index:merged', 'logs:merged', 'idle'])
  })

  it('a ledger that does not answer still fails the run: there is no telling what to merge', async () => {
    const t = tenant('noplan')
    const LEDGER = new Proxy(env.LEDGER, { get: (x, p) => (p === 'get' ? () => ({ plan: async () => { throw new Error('injected: ledger down') } }) : (Reflect.get(x, p) as (...a: unknown[]) => unknown).bind(x)) })
    await expect(compactTenant({ ...env, LEDGER }, engine, t.name, { now: QUIET })).rejects.toThrow('ledger down')
  })

  it('a file the ledger lists that is not in R2 rests alone: what it was to be merged with goes on at once', async () => {
    const t = tenant('gone')
    await t.flush('metrics', 4)
    await t.flush('logs', 4)
    // One of a pair of metric files and a log file.
    const [series, logs] = [await t.files('metric_series'), await t.files('logs')].map((files) => files.map((f) => f.key)) as [string[], string[]]
    const samples = (await t.files('metric_samples')).map((f) => contentHash(f.key))
    await env.BUCKET.delete([series[1]!, logs[2]!])
    const failed = new FailedMerges()
    const run = await compactTenant(env, engine, t.name, { now: QUIET, failed })
    expect(told(run)).toEqual(['metric:error(missing)', 'logs:error(missing)', 'idle'])
    expect(run.steps.slice(0, 2)).toMatchObject([series[1]!, logs[2]!].map((key) => ({ key, detail: `compact: read: the ledger lists ${key} but it is not in R2` })))
    // Noted are that file, and the pair the other is of, by its samples.
    // A file that failed alone is set aside: a day.
    expect(failed.aside).toMatchObject([{ kind: 'metric', files: [samples[1]] }, { kind: 'logs', files: [contentHash(logs[2]!)] }])
    expect(told(await compactTenant(env, engine, t.name, { now: QUIET + MIN, failed }))).toEqual(['metric:merged', 'logs:merged', 'idle'])
    // The other two on one side of it are merged; the one on the other side waits for company, as no merge jumps over it.
    const left = async (table: 'metric_series' | 'logs') => (await t.files(table)).filter((f) => f.level === 0).map((f) => f.key)
    expect(await left('metric_series')).toEqual(series.slice(0, 2))
    expect(await left('logs')).toEqual(logs.slice(2))
  })

  it('and what was noted against the others, from an earlier failure, is over: it was not they', async () => {
    const t = tenant('gone2')
    await t.flush('logs', 4)
    const logs = (await t.files('logs')).map((f) => f.key)
    const hashes = logs.map(contentHash)
    await env.BUCKET.delete(logs[1]!)
    const failed = new FailedMerges([{ kind: 'logs', files: hashes, tried: 1, times: 1, at: QUIET - 24 * HOUR, reason: 'exception' }])
    expect(told(await compactTenant(env, engine, t.name, { now: QUIET, failed, maxSteps: 1 }))).toEqual(['logs:error(missing)'])
    expect(failed.aside).toMatchObject([{ kind: 'logs', files: [hashes[1]] }])
    expect(failed.filesOf('logs').has(hashes[0]!)).toBe(false)
  })

  it('a swap the ledger refuses twice for the same files is a failure, not a loop', async () => {
    const t = tenant('refused')
    await t.flush('traces', 4)
    const e = { ...env, LEDGER: answering((r) => (r.remove[0]!.includes('/spans/') ? { status: 'conflict', missing: [], blocking: ['x'] } : null)) }
    const run = await compactTenant(e, engine, t.name, { now: QUIET })
    expect(told(run)).toEqual(['spans:conflict', 'spans:error(conflict)', 'trace_index:merged', 'idle'])
  })

  it('one noted before it starts leaves no note when it ends, merged or refused: its files are for the next run', async () => {
    const t = tenant('noted')
    await t.flush('logs', 4)
    let refuse = true
    const e = { ...env, LEDGER: answering((r) => (refuse && r.remove[0]!.includes('/logs/') ? { status: 'conflict', missing: [], blocking: ['x'] } : null)) }
    const failed = new FailedMerges()
    const noted: number[] = []
    // As a maintenance run does it; one step, so that nothing looks at the table again after the merge.
    const starting = async (job: JobSummary) => {
      failed.add(kindOf(job), filesOf(job), 'started', QUIET)
      noted.push(failed.all.length)
    }
    for (const outcome of ['logs:conflict', 'logs:merged']) {
      expect(told(await compactTenant(e, engine, t.name, { now: QUIET, failed, starting, maxSteps: 1 }))).toEqual([outcome])
      expect(failed.all, outcome).toEqual([])
      refuse = false
    }
    expect(noted).toEqual([1, 1])
  })

  it('is not paid for again while its files wait, however much is flushed after it', async () => {
    const t = tenant('wait')
    await t.flush('logs', 4)
    const bad = (await t.files('logs')).map((f) => contentHash(f.key))
    const w = await watched(t, (m) => (m.files.includes(bad[2]!) ? 'throw' : null))
    const failed = new FailedMerges()
    expect(told(await compactTenant(env, w.engine, t.name, { now: QUIET, failed }))).toEqual(['logs:error(exception)', 'idle'])
    expect(failed.all).toMatchObject([{ kind: 'logs', files: expect.arrayContaining(bad), times: 1, at: QUIET }])
    for (let i = 1; i <= 3; i++) {
      await t.flush('logs', 4)
      await w.learn()
      const run = await compactTenant(env, w.engine, t.name, { now: QUIET + i * MIN, failed })
      expect(told(run)).toEqual(['logs:merged', 'idle'])
      // Nothing else is due before the failed merge is.
      expect(run.nextDueAt).toBe(QUIET + RETRY_AFTER_MS[0]!)
    }
    expect(w.asked.filter((m) => m.files.some((f) => bad.includes(f)))).toHaveLength(1)
    // The failed four are as they were, and the twelve flushed after them are one file.
    expect((await t.files('logs')).map((f) => f.level)).toEqual([0, 0, 0, 0, 1])
    // When they are due, two of the four are tried at a time, never the same four again.
    const from = w.asked.length
    expect(told(await compactTenant(env, w.engine, t.name, { now: QUIET + RETRY_AFTER_MS[0]!, failed }))).toEqual(['logs:merged', 'logs:error(exception)', 'idle'])
    expect(w.asked.slice(from).map((m) => m.files)).toEqual([bad.slice(0, 2), bad.slice(2)])
  })

  it('a file no merge can take is soon alone; what it was merged with goes on without it', async () => {
    const t = tenant('alone')
    await t.flush('logs', 8)
    const before = await t.rows()
    const names = (await t.files('logs')).map((f) => contentHash(f.key))
    const bad = names[2]!
    const w = await watched(t, (m) => (m.files.includes(bad) ? 'throw' : null))
    const failed = new FailedMerges()
    const at = async (now: number) => {
      const from = w.asked.length
      const run = await compactTenant(env, w.engine, t.name, { now, failed })
      expect(await t.rows()).toEqual(before)
      return { told: told(run), merges: w.asked.slice(from).map((m) => m.files.map((f) => names.indexOf(f))), nextDueAt: run.nextDueAt }
    }
    let now = QUIET
    expect(await at(now)).toMatchObject({ told: ['logs:error(exception)', 'idle'], merges: [[0, 1, 2, 3, 4, 5, 6, 7]] })
    // Ten minutes on: half as many. Its half fails, and that is all the run does with logs.
    now += RETRY_AFTER_MS[0]!
    expect(await at(now)).toMatchObject({ told: ['logs:error(exception)', 'idle'], merges: [[0, 1, 2, 3]], nextDueAt: now + RETRY_AFTER_MS[0]! })
    // The next run merges the other half at once.
    expect(await at(now + MIN)).toMatchObject({ told: ['logs:merged', 'idle'], merges: [[4, 5, 6, 7]] })
    // An hour after its second failure: two at a time.
    now += RETRY_AFTER_MS[1]!
    expect(await at(now)).toMatchObject({ told: ['logs:merged', 'logs:error(exception)', 'idle'], merges: [[0, 1], [2, 3]] })
    // Six hours on: the same two again, the fewest that a merge takes while the day is open.
    now += RETRY_AFTER_MS[2]!
    expect(await at(now)).toMatchObject({ told: ['logs:error(exception)', 'idle'], merges: [[2, 3]] })
    // The day closes. What was merged so far goes to level 2, as two files: the two that wait lie
    // between them, and no merge may jump over those.
    const closes = Date.parse('2026-11-19T02:00:00Z')
    expect(await at(closes)).toMatchObject({ told: ['logs:merged', 'logs:merged', 'idle'], merges: [[-1], [-1]], nextDueAt: now + RETRY_AFTER_MS[3]! })
    // A day after their last failure: one at a time.
    now += RETRY_AFTER_MS[3]!
    expect(await at(now)).toMatchObject({ told: ['logs:error(exception)', 'idle'], merges: [[2]] })
    // The other one is healthy: alone it merges, and then with what comes after it.
    expect(await at(now + MIN)).toMatchObject({ told: ['logs:merged', 'logs:merged', 'idle'], merges: [[3], [-1, -1]] })
    expect((await t.files('logs')).map((f) => [f.level, contentHash(f.key) === bad])).toEqual([[2, false], [0, true], [2, false]])
    // From here on the file that cannot be read costs one merge of itself a day.
    expect([failed.all, failed.aside]).toEqual([[], [{ kind: 'logs', files: [bad], due: now + 24 * HOUR }]])
    for (let day = 1; day <= 3; day++) expect((await at(now + day * 24 * HOUR)).merges).toEqual([[2]])
  })

  it('whatever else is due goes first, in any table; a merge that then succeeds is forgotten', async () => {
    const t = tenant('order')
    await t.flush('metrics', 4)
    await t.flush('logs', 4)
    const samples = (await t.files('metric_samples')).map((f) => contentHash(f.key))
    const failed = new FailedMerges([{ kind: 'metric', files: samples, tried: 8, times: 1, at: QUIET - RETRY_AFTER_MS[0]!, reason: 'exception' }])
    const run = await compactTenant(env, engine, t.name, { now: QUIET, failed })
    expect(told(run)).toEqual(['logs:merged', 'metric:merged', 'idle'])
    expect(failed.all).toEqual([])
    expect(run.nextDueAt).not.toBe(QUIET + RETRY_AFTER_MS[0]!)
  })

  it('no merge jumps over the files left out: a reader still sees the last write', async () => {
    const t = tenant('jump')
    await t.flush('traces', 6)
    const before = await t.rows()
    expect(before.some((r) => r.endsWith(' write 5'))).toBe(true)
    const files = (await t.files('spans')).map((f) => contentHash(f.key))
    // The second-newest write waits. Merging the older files with the newest would hide it or be hidden by it.
    const failed = new FailedMerges([{ kind: 'spans', files: [files[4]!], tried: 1, times: 1, at: QUIET, reason: 'exception' }])
    const w = await watched(t, () => null)
    expect(told(await compactTenant(env, w.engine, t.name, { now: QUIET, failed }))).toEqual(['spans:merged', 'trace_index:merged', 'idle'])
    expect(w.asked.filter((m) => m.kind === 'spans').map((m) => m.files)).toEqual([files.slice(0, 4)])
    expect(await t.rows()).toEqual(before)
  })

  it('nor does a retry jump over the live files that are not part of it: they are not asked to be merged across', async () => {
    const t = tenant('jumpretry')
    await t.flush('traces', 3)
    const before = await t.rows()
    const files = (await t.files('spans')).map((f) => contentHash(f.key))
    // The first and the third failed together and are due; the write between them is no part of it, and is not due.
    const failed = new FailedMerges([
      { kind: 'spans', files: [files[0]!, files[2]!], tried: 4, times: 1, at: QUIET - RETRY_AFTER_MS[0]!, reason: 'exception' },
      { kind: 'spans', files: [files[1]!], tried: 1, times: 1, at: QUIET, reason: 'exception' },
    ])
    const w = await watched(t, () => null)
    const run = await compactTenant(env, w.engine, t.name, { now: QUIET, failed })
    expect(w.asked.filter((m) => m.kind === 'spans')).toEqual([])
    expect(run.steps.filter((s) => s.status === 'conflict')).toEqual([])
    expect(await t.rows()).toEqual(before)
  })

  it('while a kind pauses nothing of it is started, and the other tables go on; then what is new goes first, and what failed after it', async () => {
    const t = tenant('rests')
    await t.flush('traces', 6)
    const files = (await t.files('spans')).map((f) => contentHash(f.key))
    const failed = new FailedMerges([{ kind: 'spans', files: files.slice(0, 2), tried: 4, times: 1, at: QUIET, reason: 'exception' }], [{ kind: 'spans', failures: FAILURES_BEFORE_PAUSE, at: QUIET, newest: true }])
    const w = await watched(t, () => null)
    const run = await compactTenant(env, w.engine, t.name, { now: QUIET + HOUR, failed })
    expect(told(run)).toEqual(['trace_index:merged', 'idle'])
    expect(run.nextDueAt).toBe(QUIET + PAUSE_MS)
    const next = await compactTenant(env, w.engine, t.name, { now: QUIET + PAUSE_MS, failed })
    expect(told(next)).toEqual(['spans:merged', 'spans:merged', 'idle'])
    expect(w.asked.filter((m) => m.kind === 'spans').map((m) => m.files)).toEqual([files.slice(2), files.slice(0, 2)])
    expect([failed.all, failed.inARow]).toEqual([[], []])
  })

  it('a failed merge is charged to the run like any other', async () => {
    const t = tenant('charged')
    await t.flush('logs', 4)
    const w = await watched(t, () => 'throw')
    const charged: number[] = []
    const run = await compactTenant(env, w.engine, t.name, { now: QUIET, cpuBudgetMs: 60_000, charge: (ms) => charged.push(ms) })
    expect(charged).toHaveLength(1)
    expect(run.modelledCpuMs).toBe(charged[0])
  })
})

/** Days of runs, over a pretend lake: what a kind costs of which nothing can be merged, and how it comes back. */
describe('a kind whose every merge fails', () => {
  const DAY = 24 * HOUR
  const DATA = '2026-11-01'
  const START = Date.parse('2026-11-10T00:00:00Z')
  const small = { rows: 100, values: 1_000, rawBytes: 10_000 }

  /** Runs of a tenant, each with the notes as the one before it left them. */
  function runs(lake: ReturnType<typeof pretendLake>) {
    let kept: [FailedMerges['all'], FailedMerges['inARow'], FailedMerges['aside']] = [[], [], []]
    return async (now: number) => {
      const failed = new FailedMerges(...kept)
      const run = await compactTenant(lake.env, lake.engine, 'pretend', { now, failed })
      kept = [failed.all, failed.inARow, failed.aside]
      return run
    }
  }

  /** From here on a merge of a file with 77 rows fails; returns how many have. */
  function failing77(lake: ReturnType<typeof pretendLake>): () => number {
    const merge = lake.engine.mergeSignalFiles
    let failures = 0
    lake.engine.mergeSignalFiles = ((table, inputs) => {
      if (inputs.some((b) => new TextDecoder().decode(b).startsWith('{"rows":77,'))) {
        failures++
        throw new Error('injected: this file cannot be read')
      }
      return merge(table, inputs)
    }) as typeof merge
    return () => failures
  }

  /** `bad` files of the day `of`, closed by default, that no merge can take, and a good file every ten minutes, a run after each: for each day the good merges and the failed ones. */
  async function beside(bad: number, days: number, quiet = 0, of = '2026-11-08') {
    const lake = pretendLake()
    const failures = failing77(lake)
    for (let i = 0; i < bad; i++) lake.add('logs', of, 0, { ...small, rows: 77 }, 10_000, Date.parse(`${of}T00:00:00Z`) + i)
    const run = runs(lake)
    const good: number[] = []
    const failed: number[] = []
    let first: number | null = null
    for (let at = 0; at < days * DAY; at += 10 * MIN) {
      const day = Math.floor(at / DAY)
      const now = START + at
      const before = failures()
      if (at >= quiet) lake.add('logs', new Date(now).toISOString().slice(0, 10), 0, small, 10_000, now)
      const r = await run(now)
      if (r.merged > 0) first ??= at
      good[day] = (good[day] ?? 0) + r.merged
      failed[day] = (failed[day] ?? 0) + failures() - before
    }
    return { good, failed, first: first!, live: lake.live('logs') }
  }

  it.each([32, 128, 320, 960])('%i files of a closed day that no merge can take do not hold up new ones: those are merged as if there were none', { timeout: 60_000 }, async (bad) => {
    const DAYS = 6
    const alone = await beside(0, DAYS)
    const r = await beside(bad, DAYS)
    expect(r.first).toBe(alone.first)
    expect(r.good).toEqual(alone.good)
    const kept = (of: typeof r) => of.live.filter((f) => f.rows !== 77).map((f) => [f.day, f.level, f.rows])
    expect(kept(r)).toEqual(kept(alone))
    // A run pays for one merge that fails at most, all of them for about two for each bad file, and then for one a day.
    for (const n of r.failed) expect(n).toBeLessThanOrEqual(144)
    expect(r.failed.reduce((a, n) => a + n)).toBeLessThanOrEqual(2 * bad + DAYS)
    expect(r.failed.at(-1)).toBe(1)
  })

  it.each([64, 320, 960])('%i such files of the newest day itself hold up its new files for one pause at most, once', async (bad) => {
    const [alone, r] = [await beside(0, 4), await beside(bad, 4, 0, '2026-11-10')]
    // The first pause ends, and one more hour goes quiet at most.
    expect(r.first).toBeLessThanOrEqual(PAUSE_MS + 2 * HOUR)
    for (const [day, n] of r.good.entries()) if (day > 0) expect(n, `day ${day}`).toBeGreaterThanOrEqual(alone.good[day]! - 1)
  })

  it('while a kind pauses for its older files, those wait, failed or not, and the new files of the newest day are merged', async () => {
    const lake = pretendLake()
    const [bad, old] = [0, 1].map(() => [0, 1].map(() => lake.add('logs', '2026-11-07', 0, small, 10_000))) as [LiveFile[], LiveFile[]]
    for (let i = 0; i < 4; i++) lake.add('logs', '2026-11-08', 0, small, 10_000)
    const failed = new FailedMerges([{ kind: 'logs', files: bad.map((f) => contentHash(f.key)), tried: 2, times: 1, at: START - HOUR, reason: 'exception' }], [{ kind: 'logs', failures: FAILURES_BEFORE_PAUSE, at: START, newest: false }])
    // A merge that succeeds ends the pause: one step, to see which was the first.
    const run = await compactTenant(lake.env, lake.engine, 'pretend', { now: START + MIN, failed, maxSteps: 1 })
    expect(run.steps).toMatchObject([{ status: 'merged', job: { day: '2026-11-08', newest: true } }])
    // With nothing of the newest day to merge, the older ones wait for the end of the pause.
    failed.add('logs', bad.map((f) => contentHash(f.key)), 'exception', START, false)
    const paused = new FailedMerges(failed.all, [{ kind: 'logs', failures: FAILURES_BEFORE_PAUSE, at: START, newest: false }])
    expect(await compactTenant(lake.env, lake.engine, 'pretend', { now: START + HOUR, failed: paused })).toMatchObject({ merged: 0, nextDueAt: START + PAUSE_MS })
    expect(lake.live('logs').filter((f) => f.level === 0).map((f) => f.key)).toEqual([...bad, ...old].map((f) => f.key))
  })

  it('new files that come only after the kind has paused wait until the pause ends, once', async () => {
    const [alone, r] = [await beside(0, 5, 2 * DAY), await beside(320, 5, 2 * DAY)]
    // Nothing else was there to merge, so the kind itself seemed at fault.
    expect(r.failed[1]).toBeLessThanOrEqual(4)
    expect(r.first - alone.first).toBeGreaterThan(0)
    expect(r.first - alone.first).toBeLessThanOrEqual(PAUSE_MS)
    expect(r.good.slice(3)).toEqual(alone.good.slice(3))
  })

  const cases = [40, 64, 200].flatMap((files) => ([['minute', MIN], ['hour', HOUR]] as const).map(([name, every]) => ({ files, name, every })))
  it.each(cases)('costs about eight merges and then four a day, with $files files and a run a $name, and merges all of them within a day of working again', async ({ files, every }) => {
    const lake = pretendLake()
    for (let i = 0; i < files; i++) lake.add('logs', DATA, 0, small, 10_000)
    lake.broken = true
    const run = runs(lake)
    const perDay: number[] = []
    for (let day = 0; day < 5; day++) {
      const from = lake.merges.length
      for (let at = 0; at < DAY; at += every) {
        // Data goes on arriving: a file an hour.
        if (at % HOUR === 0) lake.add('logs', DATA, 0, small, 10_000)
        await run(START + day * DAY + at)
      }
      perDay.push(lake.merges.length - from)
    }
    expect(perDay[0]).toBeGreaterThanOrEqual(FAILURES_BEFORE_PAUSE)
    expect(perDay[0]).toBeLessThanOrEqual(FAILURES_BEFORE_PAUSE + 4)
    for (const n of perDay.slice(1)) expect(n).toBeLessThanOrEqual(4)
    for (const n of perDay.slice(1)) expect(n).toBeGreaterThanOrEqual(3)
    expect(lake.live('logs')).toHaveLength(files + 5 * 24)

    // It works again. The first merge comes when the pause ends, six hours on at most, and what never failed goes with it.
    lake.broken = false
    const back = START + 5 * DAY
    let first: number | null = null
    let done: number | null = null
    for (let at = 0; at <= DAY && done === null; at += every) {
      // A run that says there is more is followed by another at once.
      let r = await run(back + at)
      if (first === null && r.merged > 0) first = at
      for (let i = 0; r.more && i < 100; i++) r = await run(back + at)
      if (lake.live('logs').every((f) => f.level === 2)) done = at
    }
    expect(first).toBeLessThanOrEqual(PAUSE_MS)
    expect(done).not.toBeNull()
  })

  it('one file that cannot be merged does not make its kind pause while others can: they are merged as they come', async () => {
    const lake = pretendLake()
    const bad = lake.add('logs', DATA, 0, { ...small, rows: 77 }, 10_000)
    const failures = failing77(lake)
    const run = runs(lake)
    for (let at = 0; at < 10 * DAY; at += HOUR) {
      const late = lake.add('logs', DATA, 0, small, 10_000)
      await run(START + at)
      // The first run's one other file failed with it, and waits with it once.
      if (at > 0) expect(lake.live('logs').some((f) => f.key === late.key), `${at / HOUR} h`).toBe(false)
    }
    expect(failures()).toBeLessThanOrEqual(4 + 10)
    expect(lake.live('logs').filter((f) => f.level === 0).map((f) => f.key)).toEqual([bad.key])
  })
})

/** The ledgers, with `replace` answered by `reply` where it returns something. */
function answering(reply: (r: { remove: string[] }) => unknown): CompactEnv['LEDGER'] {
  const wrap = (stub: DurableObjectStub<never>) =>
    new Proxy(stub, {
      get: (s, p) => (p === 'then' ? undefined : async (...a: unknown[]) => (p === 'replace' ? reply(a[0] as { remove: string[] }) : null) ?? (s as unknown as Record<string | symbol, (...x: unknown[]) => unknown>)[p]!(...a)),
    })
  return new Proxy(env.LEDGER, { get: (x, p) => (p === 'get' ? (i: DurableObjectId) => wrap(x.get(i) as never) : (Reflect.get(x, p) as (...a: unknown[]) => unknown).bind(x)) }) as CompactEnv['LEDGER']
}
