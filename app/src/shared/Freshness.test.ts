import { describe, expect, it } from 'vitest'
import { PromApiError } from '../api/client'
import { behindFor, behindWords } from './Freshness'

const T = new Date(2026, 11, 9, 12, 0).getTime()

describe('how old something is that could not be read again', () => {
  it('counts in the largest whole unit, and beyond a day names the moment', () => {
    const ago = (s: number) => behindWords(T - s * 1000, T)
    expect([1, 59, 60, 119, 300, 3599, 3600, 86_399].map((s) => ago(s).time)).toEqual(['1 s', '59 s', '1 min', '1 min', '5 min', '59 min', '1 h', '23 h'])
    expect(ago(300).lead).toBe('for')
    expect(ago(86_400)).toEqual({ lead: 'since', time: '8 Dec 12:00' })
  })
  it('never says zero or less, also when the answer came a moment after "now" was taken', () => {
    expect(behindWords(T, T).time).toBe('1 s')
    expect(behindWords(T + 900, T).time).toBe('1 s')
  })
  it('knows what waits for time and what waits for a person', () => {
    const at = (status: number, type = 'http') => behindFor(new PromApiError(type, 'x', status))
    expect([at(0, 'network'), at(500), at(503, 'unavailable'), at(422, 'execution')]).toEqual(['time', 'time', 'time', 'time'])
    expect([at(401), at(403), at(404)]).toEqual(['auth', 'scope', 'gone'])
    expect(behindFor(new Error('x'))).toBe('time')
  })
})
