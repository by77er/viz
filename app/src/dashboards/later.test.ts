import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => ({ sinceScroll: Infinity }))
vi.mock('./drawSoon', () => ({ sinceScroll: () => page.sinceScroll }))
const { AFTER_SCROLL_MS, Later, LOOK_AGAIN_MS, Rest, REST_AT_MOST_MS } = await import('./later')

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

describe('what the page reads by itself is read when it rests (Rest)', () => {
  /** With a read that has just begun. */
  const begun = () => {
    const rest = new Rest()
    rest.due(() => {})
    givesIdle()
    return rest
  }

  it('one step in each idle period, in order, and none while the page scrolls or just has', () => {
    const log: string[] = []
    const rest = begun()
    page.sinceScroll = 0
    for (const name of ['a', 'b', 'c']) rest.put(() => void log.push(name))
    givesIdle()
    expect(log).toEqual([])
    page.sinceScroll = AFTER_SCROLL_MS
    vi.advanceTimersByTime(AFTER_SCROLL_MS)
    givesIdle()
    expect(log).toEqual(['a'])
    // Somebody scrolls on: the rest of the read waits for the next pause.
    page.sinceScroll = 0
    givesIdle()
    expect(log).toEqual(['a'])
    page.sinceScroll = Infinity
    vi.advanceTimersByTime(AFTER_SCROLL_MS)
    givesIdle()
    givesIdle()
    expect(log).toEqual(['a', 'b', 'c'])
    expect(idle).toHaveLength(0)
  })

  it('a read that is due waits as long as the page scrolls; one that has begun only for a while', () => {
    const log: string[] = []
    const rest = new Rest()
    const scrollsFor = (ms: number) => {
      for (let t = 0; t < ms; t += AFTER_SCROLL_MS) {
        givesIdle()
        vi.advanceTimersByTime(AFTER_SCROLL_MS)
      }
    }
    page.sinceScroll = 0
    rest.due(() => {
      log.push('begins')
      for (const name of ['a', 'b']) rest.put(() => void log.push(name))
    })
    scrollsFor(3 * REST_AT_MOST_MS)
    expect(log).toEqual([])
    page.sinceScroll = Infinity
    vi.advanceTimersByTime(AFTER_SCROLL_MS)
    givesIdle()
    expect(log).toEqual(['begins'])
    page.sinceScroll = 0
    scrollsFor(REST_AT_MOST_MS - AFTER_SCROLL_MS)
    expect(log).toEqual(['begins'])
    scrollsFor(4 * AFTER_SCROLL_MS)
    expect(log).toEqual(['begins', 'a', 'b'])
  })

  it('a read that is withdrawn before the page rests does not begin', () => {
    const log: string[] = []
    const rest = new Rest()
    page.sinceScroll = 0
    rest.due(() => void log.push('begins'))()
    page.sinceScroll = Infinity
    vi.advanceTimersByTime(AFTER_SCROLL_MS)
    givesIdle()
    expect(log).toEqual([])
  })

  it('a request that is ended meanwhile does not wait, and takes nobody\'s turn', async () => {
    const log: string[] = []
    const rest = begun()
    page.sinceScroll = 0
    const ends = new AbortController()
    const ended = rest.turn(ends.signal)
    rest.put(() => void log.push('b'))
    ends.abort()
    await ended
    await rest.turn(ends.signal)
    page.sinceScroll = Infinity
    vi.advanceTimersByTime(AFTER_SCROLL_MS)
    givesIdle()
    vi.advanceTimersByTime(AFTER_SCROLL_MS)
    givesIdle()
    expect(log).toEqual(['b'])
  })
})
