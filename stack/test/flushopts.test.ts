/**
 * S19: the flush consumer's run options can be set on a stage through `FLUSH`, and maintenance's
 * through `MAINTENANCE`; and each flush group's outcome is one log line, so a tail shows how often a
 * run ends `awaiting_log`.
 */
import { env } from 'cloudflare:workers'
import { describe, expect, it, onTestFinished } from 'vitest'
import { listen } from '../../contracts/test/listen'
import worker, { type StackEnv, flushOptions, maintOptions, sayFlush } from '../src/index'

describe('FLUSH and the flush log line (S19)', () => {
  const flush = (v: unknown) => flushOptions({ FLUSH: typeof v === 'string' ? v : JSON.stringify(v) })
  it('takes its options within their bounds and refuses anything else, naming it', () => {
    expect(flushOptions({})).toEqual({})
    expect(flush('')).toEqual({})
    expect(flush('{}')).toEqual({})
    expect(flush({ logWaitMs: 5000, logStallMs: 0, maxConcurrentRuns: 2, pipeline: 1, recheckAdmitted: false })).toEqual({ logWaitMs: 5000, logStallMs: 0, maxConcurrentRuns: 2, pipeline: 1, recheckAdmitted: false })
    // Bounded above and below: more runs or a deeper pipeline would lift the memory bound (review of D90, m-4).
    expect(flush({ logWaitMs: 10_000, logStallMs: 10_000, maxConcurrentRuns: 6, pipeline: 4 })).toEqual({ logWaitMs: 10_000, logStallMs: 10_000, maxConcurrentRuns: 6, pipeline: 4 })
    for (const [value, why] of [
      ['not json', 'FLUSH is not JSON'],
      ['[1]', 'FLUSH must be an object'],
      [{ other: 7 }, 'FLUSH has no field "other"; it takes logWaitMs, logStallMs, maxConcurrentRuns, pipeline, recheckAdmitted'],
      // What every object has is no field of this one.
      [{ toString: 1 }, 'FLUSH has no field "toString"'],
      ['{"constructor":{}}', 'FLUSH has no field "constructor"'],
      [{ logWaitMs: 10_001 }, 'FLUSH.logWaitMs must be a whole number from 0 to 10000, not 10001'],
      [{ logWaitMs: -1 }, 'FLUSH.logWaitMs must be a whole number from 0 to 10000, not -1'],
      [{ logStallMs: '9' }, 'FLUSH.logStallMs must be a whole number from 0 to 10000, not "9"'],
      [{ maxConcurrentRuns: 0 }, 'FLUSH.maxConcurrentRuns must be a whole number from 1 to 6, not 0'],
      [{ pipeline: 1.5 }, 'FLUSH.pipeline must be a whole number from 1 to 4, not 1.5'],
      [{ pipeline: null }, 'FLUSH.pipeline must be a whole number from 1 to 4, not null'],
      [{ recheckAdmitted: 'no' }, 'FLUSH.recheckAdmitted must be true or false'],
    ] as const) expect(() => flush(value), JSON.stringify(value)).toThrow(why)
  })

  it('MAINTENANCE likewise, the compaction policy inside it included', () => {
    const maint = (v: unknown) => maintOptions({ MAINTENANCE: typeof v === 'string' ? v : JSON.stringify(v) })
    expect(maintOptions({})).toEqual({})
    // What the stages S18 to S20 set (spikes/).
    for (const v of [{ compaction: { closeAfterMs: 108_000_000 } }, { deleteGraceMs: 120_000, orphanGraceMs: 300_000, orphanEveryMs: 60_000, publicationRecheckMs: 300_000 }]) expect(maint(v)).toEqual(v)
    for (const [value, why] of [
      ['{', 'MAINTENANCE is not JSON'],
      ['null', 'MAINTENANCE must be an object'],
      [{ now: 5 }, 'MAINTENANCE has no field "now"'],
      [{ cpuBudgetMs: '15000' }, 'MAINTENANCE.cpuBudgetMs must be a whole number of at least 0, not "15000"'],
      [{ compaction: 8 }, 'MAINTENANCE.compaction must be an object'],
      [{ compaction: { maxInputPair: 8 } }, 'MAINTENANCE.compaction has no field "maxInputPair"'],
      [{ compaction: { maxInputPairs: 0 } }, 'MAINTENANCE.compaction.maxInputPairs must be a whole number of at least 1, not 0'],
    ] as const) expect(() => maint(value), JSON.stringify(value)).toThrow(why)
  })

  it('GET /healthz names every setting that stops this Worker, and what is wrong with it', async () => {
    const ask = async (more: object) => {
      const res = await (worker.fetch as unknown as (r: Request, e: StackEnv) => Promise<Response>)(new Request('https://ingest.internal/healthz'), { ...env, ...more } as unknown as StackEnv)
      return [res.status, await res.json()]
    }
    // What production sets, and nothing.
    for (const fine of [{}, { LEDGER_STATE_MAX_BYTES: '16777216', FLUSH: '{"pipeline":2}' }]) expect(await ask(fine)).toMatchObject([200, { ok: true, missing: [] }])
    expect(await ask({ LEDGER_STATE_MAX_BYTES: '16 MiB' })).toMatchObject([503, { ok: false, missing: ['LEDGER_STATE_MAX_BYTES'], says: [expect.stringContaining('LEDGER_STATE_MAX_BYTES must be a whole number')] }])
    const all = { LEDGER_DRAIN_DELAY_MS: '0', LEDGER_CHECKPOINT_EVERY: '-1', LEDGER_STATE_MAX_BYTES: '', FLUSH: '{', MAINTENANCE: '[]' }
    expect(await ask(all)).toMatchObject([503, { missing: Object.keys(all) }])
  })

  it('says why a group is retried, or done', () => {
    const result = { status: 'ok' as const, tenant: 't', shard: 'p/traces/1', segments: [], loggedThrough: 9, recordedThrough: 7, awaitingLog: true, remaining: 0, changed: true }
    const f = (put: 'created' | 'exists') => ({ key: 'k', table: 'spans' as const, day: 'd', bytes: 1, rows: 1, put })
    const segments = [
      { incarnation: 1, seqLo: 1, seqHi: 2, outcome: 'admitted' as const, files: [f('created'), f('created')] },
      { incarnation: 1, seqLo: 3, seqHi: 4, outcome: 'already_admitted' as const, files: [f('exists')] },
      { incarnation: 1, seqLo: 5, seqHi: 6, outcome: 'already_admitted' as const, files: [] },
    ]
    const { lines, raw, stop } = listen()
    onTestFinished(stop)
    sayFlush({ tenant: 't', shard: 'p/traces/1', messages: 2, deliveries: 1, action: 'again', why: 'awaiting_log', result: { ...result, segments } }, 812)
    // An exception is logged by class: its message may quote tenant label names (review of D90, m-3).
    sayFlush({ tenant: 't', shard: 's', messages: 1, deliveries: 4, action: 'again', why: 'exception: label name "secret_label" is not valid', fault: { error: 'TypeError', at: 'encode@flush.ts:1:2' } }, 5)
    sayFlush({ tenant: 't', shard: 's', messages: 1, deliveries: 1, action: 'done', result }, 6)
    // The ledger takes no more files of this tenant: an error, by its name.
    sayFlush({ tenant: 't', shard: 's', messages: 1, deliveries: 2, action: 'again', why: 'ledger_full', result: { ...result, status: 'error', reason: 'ledger_full' } }, 7)
    const rest = { event: 'flush', tenant: 't', admitted: 0, created: 0, existing: 0, recorded: 7, logged: 9 }
    expect(lines).toEqual([
      { ...rest, level: 'log', shard: 'p/traces/1', outcome: 'awaiting_log', deliveries: 1, segments: 3, admitted: 1, created: 2, existing: 1, batchMs: 812 },
      { event: 'flush', level: 'error', tenant: 't', shard: 's', outcome: 'exception', deliveries: 4, batchMs: 5, error: 'TypeError', at: 'encode@flush.ts:1:2' },
      { ...rest, level: 'log', shard: 's', outcome: 'done', deliveries: 1, segments: 0, batchMs: 6 },
      { ...rest, level: 'error', shard: 's', outcome: 'ledger_full', deliveries: 2, segments: 0, batchMs: 7 },
    ])
    expect(raw.join()).not.toContain('secret_label')
  })
})
