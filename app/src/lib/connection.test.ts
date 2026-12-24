import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Connection, TRY_EVERY_MS, TRY_FOR_MS } from './connection'

/** The parts of a page this reads: whether it is visible, and the browser's word about its network. */
class FakeDocument extends EventTarget {
  visibilityState = 'visible'
  see(state: 'visible' | 'hidden') {
    this.visibilityState = state
    this.dispatchEvent(new Event('visibilitychange'))
  }
}
let doc: FakeDocument
let win: EventTarget

/** An API that answers a try or not, and counts the tries. As the client does, it says what became of each. */
function harness(up = true) {
  const c = new Connection()
  const api = { up, hang: false, tries: 0 }
  const ask = async (signal: AbortSignal) => {
    api.tries++
    await new Promise<void>((resolve, reject) => {
      if (!api.hang) return void setTimeout(resolve, 5)
      signal.addEventListener('abort', () => reject(signal.reason as Error))
    }).catch(() => {})
    if (api.up && !api.hang) c.answered()
    else c.failed()
  }
  return { c, api, end: c.tries(ask) }
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  // AbortSignal.timeout is the runtime's own timer: here it follows the fake ones.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const a = new AbortController()
    setTimeout(() => a.abort(new DOMException('timed out', 'TimeoutError')), ms)
    return a.signal
  })
  doc = new FakeDocument()
  win = new EventTarget()
  vi.stubGlobal('document', doc)
  vi.stubGlobal('addEventListener', win.addEventListener.bind(win))
  vi.stubGlobal('removeEventListener', win.removeEventListener.bind(win))
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('whether viz can be reached (Connection)', () => {
  it('one request without an answer is tried once more at once, and is no lost connection when that has one', async () => {
    const { c, api } = harness()
    c.failed()
    await pass(10)
    expect(api.tries).toBe(1)
    expect(c.get()).toEqual({ lost: false, backAt: 0 })
    // Nothing is tried again while all is well.
    await pass(60_000)
    expect(api.tries).toBe(1)
  })

  it('two in a row are: it is then tried every 10 s, and the first answer ends it, with the time it came back', async () => {
    const { c, api } = harness(false)
    const told: boolean[] = []
    c.subscribe(() => told.push(c.get().lost))
    c.failed()
    await pass(10)
    expect(c.get().lost).toBe(true)
    // Each try takes a moment, and the next one is counted from its end.
    await pass(TRY_EVERY_MS * 3 + 100)
    expect(api.tries).toBe(4)
    api.up = true
    await pass(TRY_EVERY_MS)
    expect(c.get()).toEqual({ lost: false, backAt: expect.any(Number) })
    expect(c.get().backAt).toBeGreaterThan(Date.now() - TRY_EVERY_MS)
    expect(told).toEqual([true, false])
    const { tries } = api
    await pass(60_000)
    expect(api.tries).toBe(tries)
  })

  it('an answer to anything ends it, before the next try', async () => {
    const { c } = harness(false)
    c.failed()
    await pass(10)
    c.answered()
    expect(c.get().lost).toBe(false)
  })

  it('many failures at once are one try', async () => {
    const { c, api } = harness(false)
    for (let i = 0; i < 12; i++) c.failed()
    await pass(10)
    expect(api.tries).toBe(1)
  })

  it('a try that hangs has no answer after 10 s', async () => {
    const { c, api } = harness()
    api.hang = true
    c.failed()
    await pass(TRY_FOR_MS - 1)
    expect(c.get().lost).toBe(false)
    await pass(2)
    expect(c.get().lost).toBe(true)
  })

  it('an answer that comes while a try hangs counts for it', async () => {
    const { c, api } = harness()
    api.hang = true
    c.failed()
    await pass(3000)
    c.answered()
    await pass(TRY_FOR_MS)
    expect(c.get().lost).toBe(false)
  })

  it('a hidden page tries nothing; looked at again it tries at once', async () => {
    const { c, api } = harness(false)
    c.failed()
    await pass(10)
    doc.see('hidden')
    await pass(TRY_EVERY_MS * 6)
    expect(api.tries).toBe(1)
    api.up = true
    doc.see('visible')
    await pass(10)
    expect(api.tries).toBe(2)
    expect(c.get().lost).toBe(false)
  })

  it('the browser\'s word that the network went or came back is tried at once, and not believed without', async () => {
    const { c, api } = harness()
    win.dispatchEvent(new Event('offline'))
    await pass(10)
    expect(api.tries).toBe(1)
    expect(c.get().lost).toBe(false)
    api.up = false
    win.dispatchEvent(new Event('offline'))
    await pass(10)
    expect(c.get().lost).toBe(true)
    api.up = true
    win.dispatchEvent(new Event('online'))
    await pass(10)
    expect(c.get().lost).toBe(false)
  })

  it('signed out, nothing is tried or said to be lost, also when a try is still under way', async () => {
    const { c, api, end } = harness(false)
    c.failed()
    await pass(10)
    expect(c.get().lost).toBe(true)
    end()
    expect(c.get().lost).toBe(false)
    const { tries } = api
    c.failed()
    win.dispatchEvent(new Event('online'))
    doc.see('visible')
    await pass(60_000)
    expect(api.tries).toBe(tries)
    const second = harness()
    second.api.hang = true
    second.c.failed()
    second.end()
    await pass(TRY_FOR_MS + 10)
    expect(second.c.get().lost).toBe(false)
  })
})
