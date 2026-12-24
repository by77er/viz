import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CONNECTION } from '../lib/connection'
import { LoadSummaryText } from './LoadSummary'
import type { LoadSummary, Reason } from './store'

const reason = (kind: Reason['kind'], why: string, panels: number): Reason => ({ kind, why, panels, since: 0, error: new Error('x') })
const words = (over: Partial<LoadSummary>, before = false) =>
  renderToStaticMarkup(createElement(LoadSummaryText, { summary: { total: 12, answered: 12, failed: 0, waiting: 0, ...over }, before }))
    .replace(/<[^>]+>/g, '')
    .trim()
const lost = (yes: boolean) => vi.spyOn(CONNECTION, 'get').mockReturnValue({ lost: yes, backAt: 0 })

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
    lost(true)
    expect(words({ behind: gone })).toBe('')
    expect(words({ behind: [...gone, reason('busy', 'viz is busy', 1)] })).toBe('1 of 12 panels is not updated: viz is busy.')
  })
})
