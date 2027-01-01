/**
 * What the data path logs (contracts/say.ts; stack/README.md, "What it logs"; design/DECISIONS.md D113):
 *
 *   - a line holds names that viz gives, counts, times and words of the code, and of an exception what
 *     the rule allows: nothing a tenant sent, whatever fails and wherever it is quoted;
 *   - a failure that lasts is said when it starts, when it changes and when it is over.
 */
import { createMessageBatch, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { RETRY_AFTER_MS } from '../../compact/src/failed'
import { type Fault, PlainError, fault, lineOf, say, sayTurn, turn } from '../../contracts/say'
import { SchemaTooNewError } from '../../contracts/schema'
import { type Line, listen } from '../../contracts/test/listen'
import { EngineError } from '../../engine/wasm/js/index'
import { encodeLogBatch, encodeSpanBatch, id } from '../../engine/wasm/test/signal'
import { append, ledgerStub, sha256Hex, shardStub } from '../../flush/test/helpers'
import { FLUSH_QUEUE_NAME, MAINT_QUEUE_NAME, type StackEnv, engine, handleQueue, handleScheduled, maintMarkerKey } from '../src/index'
import { failedMergesKey } from '../src/failed'
import { type Sim, createSim } from './sim'

const heard = () => {
  const h = listen()
  onTestFinished(h.stop)
  return h
}

describe('a line', () => {
  it('is JSON, its event first; what is no name viz gives is left out, wherever it is', () => {
    expect(lineOf('merge.start', { tenant: 'acme', files: ['1a2b3c4d'], day: '2026-11-18', key: 'cell-0/tenants/acme/spans/2026-11-18/L0-7.00000001-1a2b3c4d.parquet', rows: 7, more: false, retention: null, none: undefined })).toBe(
      '{"event":"merge.start","tenant":"acme","files":["1a2b3c4d"],"day":"2026-11-18","key":"cell-0/tenants/acme/spans/2026-11-18/L0-7.00000001-1a2b3c4d.parquet","rows":7,"more":false,"retention":null}',
    )
    for (const sent of ['{job="api"}', 'a b', 'GET /cart?id=7', 'naïve', 'two\nlines', 'x'.repeat(1101)]) expect(JSON.parse(lineOf('e', { a: sent, b: [{ c: sent }] }))).toEqual({ event: 'e', a: '(not printed)', b: [{ c: '(not printed)' }] })
  })

  it('is an error, unless it says otherwise or that something is over', () => {
    const { lines } = heard()
    say('a', {})
    say('b', {}, 'log')
    say('c', { state: 'starts' })
    say('d', { state: 'over' })
    expect(lines.map((l) => [l.event, l.level])).toEqual([['a', 'error'], ['b', 'log'], ['c', 'error'], ['d', 'log']])
  })
})

describe('of an exception', () => {
  class EngineError extends Error {}
  const thrown = (f: () => unknown): Fault => {
    try {
      f()
    } catch (e) {
      return fault(e)
    }
    throw new Error('it did not throw')
  }

  it('its class and where it was thrown, not its text, which may quote what a tenant sent', () => {
    const merge = () => {
      throw new EngineError('label name "secret" is not valid')
    }
    const f = thrown(merge)
    expect(f).toEqual({ error: 'EngineError', at: expect.stringMatching(/^merge@say\.test\.ts:\d+:\d+$/) })
    // A name of its own counts before its class; one that is no name counts for nothing.
    expect(fault(Object.assign(new Error('x'), { name: 'MergeError' })).error).toBe('MergeError')
    expect(fault(Object.assign(new Error('x'), { name: 'said "secret"' })).error).toBe('Error')
    // JSON.parse quotes what it was given.
    expect(JSON.stringify(thrown(() => JSON.parse('{"secret": secret}')))).not.toContain('secret')
    // A text that looks like a line of the stack is not taken for one.
    const posing = fault(new Error('first\n    at secret (secret.ts:1:1)'))
    expect(JSON.stringify(posing)).not.toContain('secret')
    expect(posing.at).toMatch(/say\.test\.ts:\d+:\d+$/)
    for (const [e, error] of [['secret', 'string'], [undefined, 'undefined'], [{ secret: 1 }, 'object']] as const) expect(fault(e)).toEqual({ error })
  })

  it("R2's number, and the runtime's marks", () => {
    expect(fault(new Error('get: Unspecified error (0)'))).not.toHaveProperty('code')
    expect(fault(new Error('get: We encountered an internal error. Please try again. (10001)'))).toMatchObject({ error: 'Error', code: 10001 })
    // Of any other text the number may be what a tenant sent.
    for (const text of ['label value "x" is not valid (48213)', 'push: no such stream (48213)', 'x get: y (48213)']) expect(fault(new Error(text)), text).not.toHaveProperty('code')
    expect(fault(Object.assign(new Error('secret'), { remote: true, overloaded: true, retryable: false }))).toMatchObject({ remote: true, overloaded: true })
    expect(fault(Object.assign(new Error('secret'), { remote: true, retryable: false }))).not.toHaveProperty('retryable')
  })

  it('the text too where viz wrote it from names and numbers, also when storage of a newer release was refused at the other side of a call', () => {
    class LogFault extends PlainError {}
    expect(fault(new LogFault('segment 3-5 is not in R2'))).toMatchObject({ error: 'LogFault', text: 'segment 3-5 is not in R2' })
    const refusal = new SchemaTooNewError({ status: 'schema_too_new', component: 'ledger.Ledger', found: 9, compat: 9, known: 4, retryAfterMs: 30_000 })
    expect(fault(new Error(refusal.message))).toMatchObject({ error: 'Error', text: 'schema_too_new: ledger.Ledger storage is at version 9 (readable from 9); this code knows up to 4. Retry in 30 s.' })
    expect(fault(new Error('schema_too_new: "secret"'))).not.toHaveProperty('text')
  })
})

describe('a failure that lasts', () => {
  it('starts, changes and is over; the same again is nothing new', () => {
    const none = turn(null, null, 1000)
    expect(none).toBeNull()
    const first = turn(null, 'gap 7', 1000)!
    expect(first).toEqual({ state: 'starts', since: '1970-01-01T00:00:01.000Z', after: { what: 'gap 7', since: 1000 } })
    expect(turn(first.after, 'gap 7', 2000)).toBeNull()
    const second = turn(first.after, 'corrupt', 3000)!
    expect(second).toMatchObject({ state: 'changes', since: first.since, after: { what: 'corrupt', since: 1000 } })
    expect(turn(second.after, null, 4000)).toEqual({ state: 'over', since: first.since, after: null })
  })

  it('is remembered in the storage of a Durable Object: what is met at every try is said once', async () => {
    const { lines } = heard()
    const l = ledgerStub(`say-${Date.now().toString(36)}`)
    await runInDurableObject(l, (_i, state) => {
      const tell = (wrong: unknown, now: number) => sayTurn(state.storage.sql, 'test.job', 'job', wrong, { tenant: 't' }, now)
      const down = () => new Error(`"secret" ${Math.random()}`)
      tell(null, 0)
      tell(down(), 1000)
      tell(down(), 2000) // another text of the same class: the same failure, as far as may be said
      tell(new TypeError('secret'), 3000)
      tell(new PlainError('part 2 is not in R2'), 4000)
      tell(new PlainError('part 2 is not in R2'), 5000)
      tell(new PlainError('part 3 is not in R2'), 6000)
      tell('full', 7000)
      tell(null, 8000)
      tell(null, 9000)
      expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM trouble`).one().n).toBe(0)
    })
    const since = '1970-01-01T00:00:01.000Z'
    expect(lines.filter((x) => x.event === 'test.job')).toEqual([
      { event: 'test.job', level: 'error', state: 'starts', since, error: 'Error', at: expect.any(String), tenant: 't' },
      { event: 'test.job', level: 'error', state: 'changes', since, error: 'TypeError', at: expect.any(String), tenant: 't' },
      { event: 'test.job', level: 'error', state: 'changes', since, error: 'PlainError', at: expect.any(String), text: 'part 2 is not in R2', tenant: 't' },
      { event: 'test.job', level: 'error', state: 'changes', since, error: 'PlainError', at: expect.any(String), text: 'part 3 is not in R2', tenant: 't' },
      { event: 'test.job', level: 'error', state: 'changes', since, tenant: 't' },
      { event: 'test.job', level: 'log', state: 'over', since, tenant: 't' },
    ])
  })

  it('where the storage is what fails, it is said at every try, and saying it fails nothing', () => {
    const { lines } = heard()
    const sql = { exec: () => { throw new Error('database or disk is full: SQLITE_FULL') } } as unknown as SqlStorage
    for (const wrong of ['full', 'full', null]) sayTurn(sql, 'test.job', 'job', wrong, { tenant: 't' }, 1000)
    expect(lines.map((x) => x.state)).toEqual(['starts', 'starts'])
  })
})

describe('the lines of the data path', () => {
  /** A word that would pass for a name that viz gives, in everything the tenant sends and in the words of everything that fails. */
  const MARK = 'zqsentqz'
  const failing = () => { throw new Error(`${MARK} is not a valid label name`) }
  const NS = 1_000_000n
  /** Noon two days ago: a day that is closed, and that no retention has reached. */
  const NOON = Math.floor(Date.now() / 86_400_000) * 86_400_000 - 36 * 3_600_000

  /** One tenant, its metrics, spans and log lines all marked, each signal in a shard of its own. */
  async function marked() {
    const sim = await createSim(1, 1)
    onTestFinished(() => sim.restore())
    const tenant = sim.tenants[0]!.name
    const pool = sim.map.pool
    const shards = [`${pool}/0`, `${pool}/traces/0`, `${pool}/logs/0`]
    let sent = 0
    const more = async (units: number) => {
      for (let u = 0; u < units; u++) {
        const n = sent++
        const at = BigInt(NOON + n * 1000) * NS
        await append(shardStub(shards[0]!), tenant, [0, 1].map((k) => ({ labels: { __name__: `${MARK}_total`, [MARK]: `${MARK} ${k}` }, ts: NOON + n * 1000 + k, value: k })))
        const said: [string, string] = [MARK, MARK]
        const payloads = [
          encodeSpanBatch([{ resourceFp: 1n, resource: [['service.name', { s: MARK }]] }], [{ entry: 0, traceId: id(16, 1 + n), spanId: id(8, 7), start: at, end: at + 9n, name: MARK, attrs: [[MARK, { s: MARK }]] }]),
          encodeLogBatch([{ labels: { service_name: MARK } }], [{ entry: 0, ts: at, line: `${MARK} failed`, metadata: [said] }]),
        ]
        for (const [i, payload] of payloads.entries()) {
          const rows = new DataView(payload.buffer, payload.byteOffset).getUint32(8, true)
          expect((await shardStub(shards[i + 1]!).append({ tenant, epoch: 1, fingerprint: await sha256Hex(payload), payload, rows })).status).toBe('ok')
        }
        for (const s of shards) await shardStub(s).seal(tenant)
      }
    }
    return { sim, tenant, shards, more }
  }
  let n = 0
  const deliver = (queue: string, bodies: unknown[], e: StackEnv, attempts = 1) => handleQueue(createMessageBatch(queue, bodies.map((body) => ({ id: `m${n++}`, timestamp: new Date(), attempts, body }))), e)
  /** `env` with one binding whose `method` fails. */
  const down = (sim: Sim, binding: 'BUCKET' | 'CONFIG', method: string): StackEnv => ({ ...sim.env, [binding]: new Proxy(env[binding] as object, { get: (b, p) => (p === method ? async () => failing() : typeof Reflect.get(b, p) === 'function' ? (Reflect.get(b, p) as (...a: unknown[]) => unknown).bind(b) : Reflect.get(b, p)) }) }) as StackEnv
  const broken = (sim: Sim, binding: 'LEDGER' | 'PUBLISHER') => ({ ...sim.env, [binding]: { idFromName: (x: string) => x, get: () => new Proxy({}, { get: () => async () => failing() }) } }) as unknown as StackEnv
  const breakEngine = (...methods: ('encodeSegment' | 'encodeSpans' | 'encodeLogs' | 'mergeFiles' | 'mergeSignalFiles')[]) => {
    const spies = methods.map((m) => vi.spyOn(engine, m).mockImplementation(() => { throw new EngineError(`${MARK} cannot be decoded`) }))
    return () => { for (const s of spies) s.mockRestore() }
  }
  const of = (lines: Line[], event: string) => lines.filter((l) => l.event === event)

  it('whatever fails, wherever it is, has a line; nothing that a tenant sent is in any of them', async () => {
    const { sim, tenant, shards, more } = await marked()
    const flushes = shards.map((shard) => ({ v: 1, tenant, shard, incarnation: 1, seqLo: 1, seqHi: 1 }))
    const { lines, raw } = heard()
    /** What was said since the last call. */
    let read = 0
    const now = () => {
      const got = lines.slice(read)
      read = lines.length
      return got
    }
    await more(1)
    now()

    // A flush: the engine fails, then R2, then the ledger; then it works.
    const mended = breakEngine('encodeSegment', 'encodeSpans', 'encodeLogs')
    await deliver(FLUSH_QUEUE_NAME, flushes, sim.env, 3)
    mended()
    for (const l of of(now(), 'flush')) expect(l).toMatchObject({ level: 'error', tenant, outcome: 'unreadable_segment', unreadable: [1], error: 'EngineError', deliveries: 3 })
    await deliver(FLUSH_QUEUE_NAME, flushes, down(sim, 'BUCKET', 'put'))
    await deliver(FLUSH_QUEUE_NAME, flushes, broken(sim, 'LEDGER'))
    expect(of(now(), 'flush').map((l) => l.outcome)).toEqual(Array(6).fill('exception'))
    await deliver(FLUSH_QUEUE_NAME, flushes, sim.env)
    for (const l of of(now(), 'flush')) expect(l).toMatchObject({ level: 'log', tenant, segments: 1, admitted: 1 })
    // What is not a message at all.
    await deliver(FLUSH_QUEUE_NAME, [{ [MARK]: MARK }, { tenant: `${MARK}.x`, shard: MARK }], sim.env)
    await deliver(MAINT_QUEUE_NAME, [{ tenant: `${MARK} ` }], sim.env)
    await deliver('viz-maint-dlq', [{ v: 1, tenant }], sim.env, 6)
    expect(of(now(), 'dead_letter')).toMatchObject([{ queue: FLUSH_QUEUE_NAME }, { queue: FLUSH_QUEUE_NAME }, { queue: MAINT_QUEUE_NAME }, { queue: 'viz-maint-dlq', tenant, attempts: 6 }])

    // Maintenance: the engine cannot merge, any table.
    await more(3)
    await deliver(FLUSH_QUEUE_NAME, flushes, sim.env)
    now()
    const mergesAgain = breakEngine('mergeFiles', 'mergeSignalFiles')
    await deliver(MAINT_QUEUE_NAME, [{ v: 1, tenant }], sim.env)
    mergesAgain()
    const said = now()
    expect(of(said, 'merge.start').map((l) => l.kind)).toEqual(['metric', 'spans', 'trace_index', 'logs'])
    expect(of(said, 'merge.failed')).toMatchObject(['metric', 'spans', 'trace_index', 'logs'].map((kind) => ({ level: 'error', tenant, kind, reason: 'exception', phase: 'merge', error: 'EngineError', times: 1 })))
    expect(of(said, 'maintenance')).toMatchObject([{ level: 'log', tenant, outcome: 'done', deliveries: 1, merged: 0, failedMerges: 4 }])
    // The same files are not tried again yet, so there is nothing to say of them; that the publisher was not reached is in the run's line.
    await deliver(MAINT_QUEUE_NAME, [{ v: 1, tenant }], broken(sim, 'PUBLISHER'))
    expect(now()).toMatchObject([{ event: 'maintenance', nudged: false }])
    // Due again, and mended: each says that it is over.
    const record = JSON.parse((await env.CONFIG.get(failedMergesKey(tenant)))!) as { failed: { at: number }[] }
    for (const f of record.failed) f.at -= RETRY_AFTER_MS[0]!
    await env.CONFIG.put(failedMergesKey(tenant), JSON.stringify(record))
    // A run merges eight times at most, and the last kind's turn comes in the run that follows.
    for (const _ of [1, 2]) await deliver(MAINT_QUEUE_NAME, [{ v: 1, tenant }], sim.env)
    const after = now()
    expect(of(after, 'merge.over').map((l) => [l.kind, l.level])).toEqual(expect.arrayContaining(['metric', 'spans', 'trace_index', 'logs'].map((k) => [k, 'log'])))
    expect(of(after, 'merge.failed')).toEqual([])

    // A retention record that cannot be read: said when it starts and when it is over, not by every run.
    await env.CONFIG.put(`retention:${tenant}`, `{"metric_samples_days": "${MARK}"}`)
    for (const _ of [1, 2, 3]) await deliver(MAINT_QUEUE_NAME, [{ v: 1, tenant }], sim.env)
    const kept = now()
    expect(of(kept, 'retention.unreadable')).toMatchObject([{ tenant, state: 'starts' }])
    // Each run says it of itself, and the cron says whose record it is, every hour.
    expect(of(kept, 'maintenance')).toMatchObject(Array(3).fill({ level: 'error', tenant, outcome: 'done', retention: 'unreadable' }))
    // A run that waited in vain for a newer record did not judge this one: it is still as unreadable as before.
    await deliver(MAINT_QUEUE_NAME, [{ v: 1, tenant, retentionRevision: 9 }], sim.env, 99)
    await deliver(MAINT_QUEUE_NAME, [{ v: 1, tenant }], sim.env)
    const waited = now()
    expect(of(waited, 'retention.unreadable')).toEqual([])
    expect(of(waited, 'maintenance')).toMatchObject([{ level: 'error', retention: { asked: 9, read: null } }, { level: 'error', retention: 'unreadable' }])
    await handleScheduled(sim.env)
    expect(of(now(), 'cron')).toMatchObject([{ level: 'error', maintenance: { retentionUnreadable: 1, retentionOf: [tenant] } }])
    await env.CONFIG.delete(`retention:${tenant}`)
    for (const _ of [1, 2]) await deliver(MAINT_QUEUE_NAME, [{ v: 1, tenant }], sim.env)
    expect(of(now(), 'retention.unreadable')).toMatchObject([{ tenant, state: 'over', kept: [] }])

    // A run that fails as a whole.
    for (const e of [broken(sim, 'LEDGER'), down(sim, 'BUCKET', 'list')]) {
      await env.CONFIG.delete(maintMarkerKey(tenant))
      await deliver(MAINT_QUEUE_NAME, [{ v: 1, tenant }], e, 2)
      const l = of(now(), 'maintenance')
      expect(l.length).toBe(1)
    }
    // The cron.
    await handleScheduled(down(sim, 'CONFIG', 'list'))
    expect(of(now(), 'cron')).toMatchObject([{ level: 'error', flush: { error: 'Error' }, maintenance: { error: 'Error' } }])

    expect(raw.length).toBe(lines.length)
    expect(raw.filter((x) => x.includes(MARK))).toEqual([])
  })

  it('the cron names whose retention record and whose marker cannot be read, ten of each', async () => {
    const sim = await createSim(1, 1)
    onTestFinished(() => sim.restore())
    const names = (p: string) => Array.from({ length: 12 }, (_, i) => `${p}-${String(i).padStart(2, '0')}`)
    const keys = [...names('cron-r'), ...names('cron-m')].map(maintMarkerKey)
    onTestFinished(async () => { for (const k of keys) await env.CONFIG.delete(k) })
    const later = Date.now() + 3_600_000
    for (const [i, k] of keys.entries()) await env.CONFIG.put(k, '', { metadata: i < 12 ? { v: 1, due: later, retention: `${MARK} is no number` } : { v: 99, due: later } })
    const { lines, raw } = heard()
    await handleScheduled(sim.env)
    expect(of(lines, 'cron')).toMatchObject([{ level: 'error', maintenance: { retentionUnreadable: 12, retentionOf: names('cron-r').slice(0, 10), unreadable: 12, markersOf: names('cron-m').slice(0, 10) } }])
    expect(raw.join()).not.toContain(MARK)
  })
})
