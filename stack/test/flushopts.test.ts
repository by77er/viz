/**
 * S19: the flush consumer's run options can be set on a stage through `FLUSH` (as `MAINTENANCE`
 * sets maintenance's), and each flush group's outcome is one log line, so a tail shows how often
 * a run ends `awaiting_log`.
 */
import { describe, expect, it } from 'vitest'
import { flushLine, flushOptions } from '../src/index'

describe('FLUSH and the flush log line (S19)', () => {
  it('takes the four numeric options and ignores anything else', () => {
    expect(flushOptions({})).toEqual({})
    expect(flushOptions({ FLUSH: 'not json' })).toEqual({})
    expect(flushOptions({ FLUSH: '[1]' })).toEqual({})
    expect(flushOptions({ FLUSH: JSON.stringify({ logWaitMs: 5000, logStallMs: 0, maxConcurrentRuns: 2, pipeline: 1, other: 7 }) })).toEqual({ logWaitMs: 5000, logStallMs: 0, maxConcurrentRuns: 2, pipeline: 1 })
    expect(flushOptions({ FLUSH: JSON.stringify({ logWaitMs: -1, logStallMs: '9', maxConcurrentRuns: null }) })).toEqual({})
  })

  it('says why a group is retried, or done', () => {
    const result = { status: 'ok' as const, tenant: 't', shard: 'p/traces/1', segments: [], loggedThrough: 9, recordedThrough: 7, awaitingLog: true, remaining: 0, changed: true }
    expect(flushLine({ tenant: 't', shard: 'p/traces/1', messages: 2, action: 'again', why: 'awaiting_log', result }, 812)).toBe('flush t p/traces/1: awaiting_log, 0 segments, recorded 7, logged 9, batch 812 ms')
    expect(flushLine({ tenant: 't', shard: 's', messages: 1, action: 'done' }, 5)).toBe('flush t s: done, 0 segments, recorded ?, logged ?, batch 5 ms')
  })
})
