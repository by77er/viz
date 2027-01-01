import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => ({ sinceScroll: Infinity }))
vi.mock('./drawSoon', () => ({ sinceScroll: () => page.sinceScroll }))
const { AFTER_SCROLL_MS, Later, LOOK_AGAIN_MS } = await import('./later')

/** The page's idle periods, given one at a time. */
let idle: (() => void)[] = []
const givesIdle = () => idle.splice(0, 1).forEach((fn) => fn())

beforeEach(() => {
  vi.useFakeTimers()
  idle = []
  page.sinceScroll = Infinity
  vi.stubGlobal('requestIdleCallback', (fn: () => void) => idle.push(fn))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const job = (log: string[], name: string, busy: () => boolean = () => false) => ({ busy, draw: () => void log.push(name) })

describe('what the page read by itself is drawn when nobody notices (Later)', () => {
  it('one panel in each idle period, in the order they came', () => {
    const log: string[] = []
    const later = new Later()
    for (const name of ['a', 'b', 'c']) later.put(name, job(log, name))
    expect(log).toEqual([])
    givesIdle()
    expect(log).toEqual(['a'])
    givesIdle()
    givesIdle()
    expect(log).toEqual(['a', 'b', 'c'])
    expect(later.size).toBe(0)
    // Nothing left to plan for.
    vi.advanceTimersByTime(60_000)
    expect(idle).toHaveLength(0)
  })

  it('never while the page scrolls, and not before it has stood still for a while', () => {
    const log: string[] = []
    const later = new Later()
    page.sinceScroll = 0
    later.put('a', job(log, 'a'))
    givesIdle()
    expect(log).toEqual([])
    vi.advanceTimersByTime(AFTER_SCROLL_MS)
    // Still scrolling.
    givesIdle()
    expect(log).toEqual([])
    page.sinceScroll = AFTER_SCROLL_MS - 10
    vi.advanceTimersByTime(AFTER_SCROLL_MS)
    givesIdle()
    expect(log).toEqual([])
    page.sinceScroll = AFTER_SCROLL_MS
    vi.advanceTimersByTime(10)
    givesIdle()
    expect(log).toEqual(['a'])
  })

  it('a panel somebody reads waits for them, and does not hold the others up', () => {
    const log: string[] = []
    const later = new Later()
    let reading = true
    later.put('a', job(log, 'a', () => reading))
    later.put('b', job(log, 'b'))
    givesIdle()
    expect(log).toEqual(['b'])
    givesIdle()
    expect(log).toEqual(['b'])
    vi.advanceTimersByTime(LOOK_AGAIN_MS)
    givesIdle()
    expect(log).toEqual(['b'])
    reading = false
    vi.advanceTimersByTime(LOOK_AGAIN_MS)
    givesIdle()
    expect(log).toEqual(['b', 'a'])
  })

  it('a newer answer takes the place of one that still waits; one that is dropped is never drawn', () => {
    const log: string[] = []
    const later = new Later()
    later.put('a', job(log, 'a1'))
    later.put('b', job(log, 'b'))
    later.put('a', job(log, 'a2'))
    later.drop('b')
    givesIdle()
    givesIdle()
    expect(log).toEqual(['a2'])
    later.put('c', job(log, 'c'))
    later.clear()
    givesIdle()
    expect(log).toEqual(['a2'])
  })

  it('works without idle periods (Safari has none)', () => {
    vi.stubGlobal('requestIdleCallback', undefined)
    const log: string[] = []
    const later = new Later()
    later.put('a', job(log, 'a'))
    expect(log).toEqual([])
    vi.advanceTimersByTime(1)
    expect(log).toEqual(['a'])
  })
})
