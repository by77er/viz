import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CONNECTION, type Told } from '../lib/connection'
import { LoadSummaryText } from './LoadSummary'
import type { LoadSummary, Reason } from './store'

const reason = (kind: Reason['kind'], why: string, panels: number): Reason => ({ kind, why, panels, since: 0, error: new Error('x') })
const both = (over: Partial<LoadSummary>, before = false) => {
  const html = renderToStaticMarkup(createElement(LoadSummaryText, { summary: { total: 12, answered: 12, failed: 0, waiting: 0, ...over }, before }))
  const at = html.indexOf('<span role="status"')
  const plain = (part: string) => part.replace(/<[^>]+>/g, '').trim()
  return { html, seen: plain(html.slice(0, at)), heard: plain(html.slice(at)) }
}
/** What is drawn. */
const words = (over: Partial<LoadSummary>, before = false) => both(over, before).seen
const told = (now: Told) => vi.spyOn(CONNECTION, 'get').mockReturnValue({ lost: now === 'banner', noNetwork: false, backAt: 0, told: now })

afterEach(() => vi.restoreAllMocks())

describe('what the page says of its panels together', () => {
  it('nothing when all of them show what the page asks', () => {
    expect(words({})).toBe('')
  })
  it('how many have loaded while somebody waits, and nothing else then', () => {
    expect(words({ answered: 5, waiting: 7, failed: 0 })).toBe('5 of 12 panels loaded.')
    expect(words({ answered: 5, waiting: 6, failed: 1 }, true)).toBe('5 of 12 panels loaded.')
  })
  it('how many did not load; the reasons are in the panels', () => {
    expect(words({ answered: 10, failed: 2 })).toBe('2 of 12 panels did not load.')
  })
  it('how many could not be read again, with each reason once', () => {
    expect(words({ behind: [reason('busy', 'viz is busy', 3)] })).toBe('3 of 12 panels are not updated: viz is busy.')
    expect(words({ behind: [reason('busy', 'viz is busy', 1)] })).toBe('1 of 12 panels is not updated: viz is busy.')
    expect(words({ answered: 11, failed: 1, behind: [reason('busy', 'viz is busy', 2), reason('timeout', 'the query took too long', 1)] })).toBe('1 of 12 panels did not load. 3 of 12 panels are not updated: viz is busy; the query took too long.')
  })
  it('not what is said above the panels: a refused key, and a connection that is lost', () => {
    expect(words({ behind: [reason('auth', 'your key no longer works', 12)] })).toBe('')
    const gone = [reason('network', 'viz did not answer', 12)]
    expect(words({ behind: gone })).toBe('12 of 12 panels are not updated: viz did not answer.')
    for (const now of ['brief', 'banner', 'over'] as const) {
      told(now)
      expect(words({ behind: gone }), now).toBe('')
    }
    expect(words({ behind: [...gone, reason('busy', 'viz is busy', 1)] })).toBe('1 of 12 panels is not updated: viz is busy.')
  })
  it('who cannot see it is told that the panels are being read and what came of it, and not each one that has loaded', () => {
    const heard = [0, 1, 5, 11].map((answered) => both({ answered, waiting: 12 - answered }).heard)
    expect(new Set(heard)).toEqual(new Set(['Loading the panels.']))
    expect(both({}).heard).toBe('The panels have loaded.')
    expect(both({ answered: 10, failed: 2 }).heard).toBe('2 of 12 panels did not load.')
    // Once, not twice: what is drawn is not read out as well.
    expect(both({ answered: 5, waiting: 7 }).html).toMatch(/^<span aria-hidden="true"/)
  })
  it('the count of panels that are not updated has the warning mark', () => {
    expect(both({ behind: [reason('busy', 'viz is busy', 3)] }).html).toContain('data-state="warn"')
    expect(both({ answered: 10, failed: 2 }).html).not.toContain('data-state="warn"')
  })
})
