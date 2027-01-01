import { beforeEach, describe, expect, it, vi } from 'vitest'
import { boundsOf, narrowed, skewOf } from './deviceClock'

const AT = Date.UTC(2026, 11, 16, 10, 24, 0)
const header = (ms: number) => new Date(ms).toUTCString()

describe('how far the device is from viz', () => {
  it('reads an answer as bounds: its header has whole seconds, and it was made between the question and its arrival', () => {
    // Right to the millisecond: made at 10:24:00.700, said as 10:24:00.
    expect(boundsOf(header(AT + 700), AT + 600, AT + 800)).toEqual({ low: -800, high: 400 })
    expect(boundsOf(null, AT, AT)).toBeNull()
    expect(boundsOf('soon', AT, AT)).toBeNull()
  })
  it('leaves a device alone that may be right', () => {
    expect(skewOf(null)).toBe(0)
    expect(skewOf({ low: -800, high: 400 })).toBe(0)
  })
  it('takes the middle of what is possible on one that is wrong, and narrows it with every answer', () => {
    const first = boundsOf(header(AT), AT + 60_000, AT + 60_400)!
    expect(skewOf(first)).toBe(-59_700)
    const second = boundsOf(header(AT + 900), AT + 60_950, AT + 61_000)!
    const both = narrowed(first, second)
    expect(both).toEqual({ low: -60_400, high: -59_950 })
    expect(skewOf(both)).toBe(-60_175)
  })
  it('starts again when an answer contradicts the ones before: a clock was set in between', () => {
    expect(narrowed({ low: -60_400, high: -59_900 }, { low: -300, high: 800 })).toEqual({ low: -300, high: 800 })
  })
})

describe('the app\'s clock', () => {
  const store = new Map<string, string>()
  beforeEach(() => {
    vi.resetModules()
    store.clear()
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) })
  })
  it('is viz\'s on a device a minute ahead, also for what the device stamped, and is kept for a reload while it is', async () => {
    const { heardTime } = await import('./deviceClock')
    const { now, fromDevice, readerNow } = await import('./clock')
    heardTime(header(Date.now() - 60_000), 50)
    expect(Math.abs(now() - (Date.now() - 60_000))).toBeLessThan(1100)
    // What a chart is told, which writes a day only where it is not today.
    expect(Math.abs(readerNow() - now())).toBeLessThan(50)
    expect(fromDevice(Date.now()) - now()).toBeLessThan(50)
    expect(fromDevice(0)).toBe(0)
    expect(store.has('viz.clock')).toBe(true)
    vi.resetModules()
    expect(Math.abs((await import('./clock')).now() - (Date.now() - 60_000))).toBeLessThan(1100)
    // Set right meanwhile: the next answer says so.
    const again = await import('./deviceClock')
    again.heardTime(header(Date.now()), 50)
    expect(again.deviceSkew()).toBe(0)
    expect(store.has('viz.clock')).toBe(false)
  })
  it('is the device\'s without a header, and when the device is right', async () => {
    const { heardTime, deviceSkew } = await import('./deviceClock')
    heardTime(null, 50)
    heardTime(header(Date.now()), 50)
    expect(deviceSkew()).toBe(0)
    expect(store.size).toBe(0)
  })
})
