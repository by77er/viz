/**
 * S19: the flush consumer's run options can be set on a stage through `FLUSH` (as `MAINTENANCE`
 * sets maintenance's), and each flush group's outcome is one log line, so a tail shows how often
 * a run ends `awaiting_log`.
 */
import { describe, expect, it, onTestFinished } from 'vitest'
import { listen } from '../../contracts/test/listen'
import { flushOptions, sayFlush } from '../src/index'

describe('FLUSH and the flush log line (S19)', () => {
  it('takes the four numeric options within their bounds and ignores anything else', () => {
    expect(flushOptions({})).toEqual({})
    expect(flushOptions({ FLUSH: 'not json' })).toEqual({})
    expect(flushOptions({ FLUSH: '[1]' })).toEqual({})
    expect(flushOptions({ FLUSH: JSON.stringify({ logWaitMs: 5000, logStallMs: 0, maxConcurrentRuns: 2, pipeline: 1, other: 7 }) })).toEqual({ logWaitMs: 5000, logStallMs: 0, maxConcurrentRuns: 2, pipeline: 1 })
    expect(flushOptions({ FLUSH: JSON.stringify({ logWaitMs: -1, logStallMs: '9', maxConcurrentRuns: null, recheckAdmitted: 'no' }) })).toEqual({})
    expect(flushOptions({ FLUSH: JSON.stringify({ recheckAdmitted: false }) })).toEqual({ recheckAdmitted: false })
    // Bounded above and below (review of D90, m-4): out of range keeps the default.
    expect(flushOptions({ FLUSH: JSON.stringify({ logWaitMs: 10_000, logStallMs: 10_000, maxConcurrentRuns: 6, pipeline: 4 }) })).toEqual({ logWaitMs: 10_000, logStallMs: 10_000, maxConcurrentRuns: 6, pipeline: 4 })
    expect(flushOptions({ FLUSH: JSON.stringify({ logWaitMs: 10_001, logStallMs: 1e9, maxConcurrentRuns: 1e9, pipeline: 5 }) })).toEqual({})
    expect(flushOptions({ FLUSH: JSON.stringify({ maxConcurrentRuns: 0, pipeline: 0, logWaitMs: 1.5 }) })).toEqual({})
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
