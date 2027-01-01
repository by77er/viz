import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PromApiError } from '../api/client'
import { CONNECTION, type Told } from '../lib/connection'
import { behindFor, behindWords, NotUpdated, saidAbove, StaysBecause } from './Freshness'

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

describe('why it is old, where it stands', () => {
  afterEach(() => vi.restoreAllMocks())
  const failed = (type: string, status: number, message = 'x') => new PromApiError(type, message, status)
  const text = (html: string) => html.replace(/<[^>]+>/g, '')
  const none = failed('network', 0, 'Cannot reach the API: Failed to fetch')

  it('the reason follows the time it has been old, in one line with the mark', () => {
    const html = renderToStaticMarkup(createElement(NotUpdated, { since: Date.now() - 43_000, why: 'viz is busy' }))
    expect(text(html)).toBe('Not updated for 43 s: viz is busy')
    expect(html).toContain('data-state="warn"')
  })

  it('no answer is said by the banner once it is there, a moment before and a moment after; any other failure is not', () => {
    for (const told of ['brief', 'banner', 'over'] as const) expect(saidAbove(none, told), told).toBe(true)
    expect(saidAbove(none, 'no')).toBe(false)
    expect(saidAbove(failed('unavailable', 503), 'banner')).toBe(false)
  })

  it('what time does not repair is said in viz\'s words with a way to ask again; what the page asks again by itself is not', () => {
    const said = (error: unknown, earlier = false, told: Told = 'no') => {
      vi.spyOn(CONNECTION, 'get').mockReturnValue({ lost: told === 'banner', noNetwork: false, backAt: 0, told })
      return text(renderToStaticMarkup(createElement(StaysBecause, { error, earlier, onAgain: () => {} })))
    }
    expect(said(failed('execution', 422, 'query exceeded limit max_series: 20,000'))).toBe('viz says: execution, HTTP 422: query exceeded limit max_series: 20,000Try again')
    expect(said(failed('bad_data', 400, 'parse error: x'))).toMatch(/^viz says: .*parse error: x/)
    expect(said(failed('unavailable', 503))).toBe('')
    expect(said(null)).toBe('')
    // No answer to what is asked now, and an earlier answer on screen: said here only when no banner says it.
    expect(said(none, true)).toBe('viz did not answer.Try again')
    expect(said(none, true, 'banner')).toBe('')
    expect(said(none)).toBe('')
  })
})
