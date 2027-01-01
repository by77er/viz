import { useEffect, useRef, useSyncExternalStore } from 'react'
import { recording } from './recording'

/**
 * How far this device's clock is from viz's, learnt from the `Date` header of the API's answers (design/DECISIONS.md D122).
 *
 * Every range that ends "now" ends where the app's clock says (clock.ts). On a device that is a minute ahead it would end a minute
 * after the last sample, where a rate sees less and less of it: figures too low, without a word. So the app's "now" is the device's
 * time corrected by this difference, and from 30 s on the shell says that the device is wrong (shell/ClockBanner.tsx).
 *
 * The header has whole seconds and the answer took a while to come, so one answer gives bounds, not a number. Bounds of several
 * answers are narrowed to what they share. As long as no difference at all is possible, there is none: a device that is right is
 * left alone. Without the header (another origin does not show it) nothing changes.
 */

/** viz's time minus the device's, in ms, is between these. */
export interface Bounds {
  low: number
  high: number
}

/** The app's clock was set, not merely measured more closely: what a page asked before is asked again. */
const SET_BY_MS = 5_000

/** What one answer says: its `Date` names the second it was made in, between asking (`sentAt`) and its arrival (`receivedAt`) by the device. Pure. */
export function boundsOf(date: string | null, sentAt: number, receivedAt: number): Bounds | null {
  const at = date === null ? NaN : Date.parse(date)
  return Number.isFinite(at) ? { low: at - receivedAt, high: at + 1000 - sentAt } : null
}

/** What both say; when they contradict each other one of the clocks was set in between, and the newer stands alone. Pure. */
export function narrowed(known: Bounds | null, seen: Bounds): Bounds {
  if (known === null) return seen
  const low = Math.max(known.low, seen.low)
  const high = Math.min(known.high, seen.high)
  return low <= high ? { low, high } : seen
}

/** What is added to the device's time: nothing while that is possible, else the middle of what is. Pure. */
export const skewOf = (b: Bounds | null): number => (b === null || (b.low <= 0 && b.high >= 0) ? 0 : Math.round((b.low + b.high) / 2))

/** Kept for the tab while the device is wrong, so a reload's first query already ends at the right time. */
const STORE = 'viz.clock'
function read(): Bounds | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(STORE) ?? 'null') as Partial<Bounds> | null
    return typeof v?.low === 'number' && typeof v.high === 'number' ? { low: v.low, high: v.high } : null
  } catch {
    return null
  }
}
function write(b: Bounds | null): void {
  try {
    if (b) sessionStorage.setItem(STORE, JSON.stringify(b))
    else sessionStorage.removeItem(STORE)
  } catch {
    // Learnt again from the next answer.
  }
}

let known = read()
let skew = skewOf(known)
const listeners = new Set<() => void>()

/** viz's time minus this device's, in ms; 0 on a recording, whose clock stands still. */
export const deviceSkew = (): number => (recording() ? 0 : skew)

/** An answer arrived that no cache can have kept: `tookMs` after it was asked for. */
export function heardTime(date: string | null, tookMs: number): void {
  const now = Date.now()
  const seen = boundsOf(date, now - tookMs, now)
  if (seen === null || recording()) return
  known = narrowed(known, seen)
  const next = skewOf(known)
  if (next === skew) return
  skew = next
  write(skew === 0 ? null : known)
  for (const fn of [...listeners]) fn()
}

const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}
export const useDeviceSkew = (): number => useSyncExternalStore(subscribe, deviceSkew, deviceSkew)

/** Calls `again` when the app's clock was set: what the page asked for ended at the wrong time. */
export function useClockSet(again: () => void): void {
  const now = useDeviceSkew()
  const asked = useRef(now)
  const latest = useRef(again)
  useEffect(() => {
    latest.current = again
  })
  useEffect(() => {
    if (Math.abs(now - asked.current) < SET_BY_MS) return
    asked.current = now
    latest.current()
  }, [now])
}
