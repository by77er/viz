import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

// drawSoon.ts reads the page through a few browser calls only; they are stood in for here, so that where a chart is (in screens from
// the window) is what the test says it is.
const HEIGHT = 900
interface FakeChart {
  top: number
  height: number
  inner: number
}
const charts = new Map<string, FakeChart>()
const scrollHandlers: (() => void)[] = []
function rect(top: number, height: number) {
  return { top, bottom: top + height, height, width: 600, left: 0, right: 600, x: 0, y: top, toJSON: () => ({}) }
}
let drawSoon: typeof import('./drawSoon')
beforeAll(async () => {
  const g = globalThis as unknown as Record<string, unknown>
  g.window = globalThis
  g.innerHeight = HEIGHT
  g.CSS = { escape: (s: string) => s }
  g.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  g.scrollY = 0
  g.addEventListener = (type: string, fn: () => void) => {
    if (type === 'scroll') scrollHandlers.push(fn)
  }
  g.removeEventListener = () => {}
  g.requestIdleCallback = () => 0
  g.document = {
    querySelector: (sel: string) => {
      const view = /data-view="([^"]+)"/.exec(sel)?.[1]
      const c = view === undefined ? undefined : charts.get(view)
      if (!c) return null
      return {
        getBoundingClientRect: () => rect(c.top, c.height),
        lastElementChild: { getBoundingClientRect: () => (c.inner++, rect(c.top, c.height)) },
      }
    },
  }
  drawSoon = await import('./drawSoon')
})
beforeEach(() => charts.clear())

describe('layOutNow: a chart drawn far off screen is laid out in the task that drew it (D-B3, fourth review)', () => {
  it('reads the size of what is inside a chart more than a screen below or above the window, and nothing of a chart near it', () => {
    charts.set('far-below', { top: 3 * HEIGHT, height: 300, inner: 0 })
    charts.set('far-above', { top: -3 * HEIGHT, height: 300, inner: 0 })
    charts.set('on-screen', { top: 100, height: 300, inner: 0 })
    charts.set('just-below', { top: HEIGHT + 100, height: 300, inner: 0 })
    const before = drawSoon.chartsLaidOut()
    for (const v of charts.keys()) drawSoon.layOutNow(v)
    expect(charts.get('far-below')!.inner).toBe(1)
    expect(charts.get('far-above')!.inner).toBe(1)
    expect(charts.get('on-screen')!.inner).toBe(0)
    expect(charts.get('just-below')!.inner).toBe(0)
    expect(drawSoon.chartsLaidOut() - before).toBe(2)
  })
  it('does nothing for a view with no chart in the page', () => {
    expect(() => drawSoon.layOutNow('absent')).not.toThrow()
  })
})

describe('nearNow: within ten screens of the window a chart is drawn in its answer\'s task', () => {
  it('is near up to ten screens above or below the window, and not beyond', () => {
    const at = (top: number) => ({ getBoundingClientRect: () => rect(top, 300) }) as unknown as Element
    expect(drawSoon.nearNow(at(0))).toBe(true)
    expect(drawSoon.nearNow(at(10 * HEIGHT))).toBe(true)
    expect(drawSoon.nearNow(at(11 * HEIGHT + 1))).toBe(false)
    expect(drawSoon.nearNow(at(-10 * HEIGHT - 299))).toBe(true)
    expect(drawSoon.nearNow(at(-10 * HEIGHT - 301))).toBe(false)
    expect(drawSoon.nearNow(null)).toBe(true)
  })
})

describe('drawNow: after a jump and before its frame, an answer whose chart that frame does not show waits for it (D-B3)', () => {
  const at = (top: number) => ({ getBoundingClientRect: () => rect(top, 300) }) as unknown as Element
  const g = globalThis as unknown as { scrollY: number }
  it('draws a near chart now while no scroll is owed; after a jump, only one in view until the frame shows the jump', () => {
    g.scrollY = 0
    for (const h of scrollHandlers) h()
    expect(drawSoon.scrollOwed()).toBe(false)
    expect(drawSoon.drawNow(at(3 * HEIGHT))).toBe(true)
    // A jump: the page's position changed in this task; the frame that shows it has not come.
    g.scrollY = 4 * HEIGHT
    expect(drawSoon.scrollOwed()).toBe(true)
    expect(drawSoon.drawNow(at(3 * HEIGHT))).toBe(false) // near, not in view: after the frame
    expect(drawSoon.drawNow(at(100))).toBe(true) // in view at the new position: drawn into that frame
    expect(drawSoon.drawNow(at(20 * HEIGHT))).toBe(false) // far, as always
    // The frame: its scroll event.
    for (const h of scrollHandlers) h()
    expect(drawSoon.scrollOwed()).toBe(false)
    expect(drawSoon.drawNow(at(3 * HEIGHT))).toBe(true)
  })
})
