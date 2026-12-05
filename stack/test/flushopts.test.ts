/**
 * S19: the flush consumer's run options can be set on a stage through `FLUSH` (as `MAINTENANCE`
 * sets maintenance's), and each flush group's outcome is one log line, so a tail shows how often
 * a run ends `awaiting_log`.
 */
import { describe, expect, it } from 'vitest'
import { flushLine, flushOptions } from '../src/index'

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
    expect(flushLine({ tenant: 't', shard: 'p/traces/1', messages: 2, action: 'again', why: 'awaiting_log', result: { ...result, segments } }, 812)).toBe(
      'flush t p/traces/1: awaiting_log, 3 segments (1 admitted here), files 2 created 1 existing, recorded 7, logged 9, batch 812 ms',
    )
    // An exception is logged by class: its message may quote tenant label names (review of D90, m-3).
    const line = flushLine({ tenant: 't', shard: 's', messages: 1, action: 'again', why: 'exception: label name "secret_label" is not valid', errorName: 'TypeError' }, 5)
    expect(line).toBe('flush t s: exception TypeError, 0 segments (0 admitted here), files 0 created 0 existing, recorded ?, logged ?, batch 5 ms')
    expect(line).not.toContain('secret_label')
    expect(flushLine({ tenant: 't', shard: 's', messages: 1, action: 'done' }, 5)).toBe('flush t s: done, 0 segments (0 admitted here), files 0 created 0 existing, recorded ?, logged ?, batch 5 ms')
  })
})
