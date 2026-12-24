import { describe, expect, it } from 'vitest'
import { PromApiError } from '../api/client'
import { JUST_READ_MS, untilRead, type LastRead } from './readAgain'

const T = 1_000_000_000
const UP = { lost: false, backAt: 0 }
const LOST = { lost: true, backAt: 0 }
const last = (over: Partial<LastRead> = {}): LastRead => ({ every: 30_000, endedAt: T, error: null, ...over })
const network = new PromApiError('network', 'x', 0)
const err = (status: number, type = 'http', retryAfterMs: number | null = null) => new PromApiError(type, 'x', status, retryAfterMs)

describe('when a page reads again by itself (untilRead)', () => {
  it('its interval after the last read has ended, however long that took', () => {
    expect(untilRead(last(), 0, UP, T)).toBe(30_000)
    expect(untilRead(last(), 0, UP, T + 12_000)).toBe(18_000)
    expect(untilRead(last(), 0, UP, T + 30_000)).toBe(0)
    expect(untilRead(last(), 0, UP, T + 500_000)).toBe(0)
  })
  it('a hidden page asks nothing, whatever is due', () => {
    for (const over of [{}, { error: network }, { endedAt: 0 }]) expect(untilRead(last(over), null, UP, T + 1e6)).toBeNull()
  })
  it('at once when it is looked at again, unless it was read a moment ago', () => {
    expect(untilRead(last(), T + 20_000, UP, T + 20_000)).toBe(0)
    expect(untilRead(last(), T + 1000, UP, T + 1000)).toBe(29_000)
    expect(untilRead(last(), T + 1000, UP, T + JUST_READ_MS)).toBe(0)
    // Looked at before the last read ended: the interval counts.
    expect(untilRead(last(), T - 20_000, UP, T + 20_000)).toBe(10_000)
  })
  it('nothing while the connection is lost, and at once when it is back', () => {
    expect(untilRead(last({ error: network }), 0, LOST, T + 1e6)).toBeNull()
    expect(untilRead(last({ error: network }), 0, { lost: false, backAt: T + 1 }, T + 1)).toBe(0)
    // Also what was read well a while before it went.
    expect(untilRead(last(), 0, { lost: false, backAt: T + 9000 }, T + 9000)).toBe(0)
  })
  it('one that is not read by itself is asked once more after the connection was back, only for what it failed for', () => {
    const back = { lost: false, backAt: T + 50_000 }
    expect(untilRead(last({ every: null, error: network }), 0, back, T + 50_000)).toBe(0)
    expect(untilRead(last({ every: null, error: network }), 0, UP, T + 50_000)).toBeNull()
    expect(untilRead(last({ every: null, error: err(503, 'unavailable') }), 0, back, T + 50_000)).toBeNull()
    expect(untilRead(last({ every: null }), 0, back, T + 50_000)).toBeNull()
    // That read has ended too: not a third time.
    expect(untilRead(last({ every: null, error: network, endedAt: T + 50_100 }), 0, back, T + 60_000)).toBeNull()
  })
  it('a refused key, a missing scope and a recording are not asked about again; a failure of viz is, after its interval', () => {
    for (const e of [err(401), err(403), err(404, 'not_recorded')]) expect(untilRead(last({ error: e }), T + 9e5, UP, T + 9e5)).toBeNull()
    expect(untilRead(last({ error: err(500) }), 0, UP, T + 1000)).toBe(29_000)
  })
  it('a busy viz is left alone for as long as it asked, when that is longer', () => {
    expect(untilRead(last({ error: err(429, 'http', 90_000) }), 0, UP, T)).toBe(90_000)
    expect(untilRead(last({ error: err(503, 'unavailable', 1000) }), 0, UP, T)).toBe(30_000)
    // Looking away and back does not cut that wait short.
    expect(untilRead(last({ error: err(429, 'http', 90_000) }), T + 20_000, UP, T + 20_000)).toBe(70_000)
  })
})
