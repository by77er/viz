import { type ReactNode, useEffect, useRef, useState } from 'react'
import { momentText } from '../lib/timeInput'
import { isFrozen, now as clockNow } from '../lib/clock'

/**
 * The design system's waiting table (design-system/project/README.md, "Responsiveness and
 * feedback"), in milliseconds. Durations of waiting, not of motion, so they are not tokens.
 */
export const WAIT = {
  /** Under this, nothing but the busy control. */
  showAfter: 400,
  /** Cancel is offered from here. */
  cancelAfter: 2000,
  /** From here the line names the cheaper alternative. */
  alternativeAfter: 10_000,
  /** Stop, keep what arrived, and say so. */
  stopAfter: 60_000,
} as const

/**
 * Whether the progress line is shown for a wait, and how long the wait has run. `shown` turns true
 * after `showAfter` ms of continuous waiting, and false in the render that shows what was waited for:
 * the change that ends a wait is the answer, and nothing on the page may still say that it is awaited
 * (D118c, which says why it has no shortest time). When something else is asked for meanwhile
 * (`what`), the time counts from then.
 */
export function useWaiting(active: boolean, what: unknown = null): { shown: boolean; elapsedMs: number } {
  const [shown, setShown] = useState(false)
  const [elapsedMs, setElapsedMs] = useState(0)
  const startedAt = useRef(0)

  useEffect(() => {
    if (!active) return
    startedAt.current = performance.now()
    const show = setTimeout(() => {
      setElapsedMs(performance.now() - startedAt.current)
      setShown(true)
    }, WAIT.showAfter)
    return () => clearTimeout(show)
  }, [active, what])

  // The running time, ten times a second, only while the line is up and the wait is on.
  useEffect(() => {
    if (!active || !shown) return
    const tick = setInterval(() => setElapsedMs(performance.now() - startedAt.current), 100)
    return () => clearInterval(tick)
  }, [active, shown])

  // In this render and not in an effect after it: an effect would leave the line over the answer for a
  // frame, and render the page twice for one answer (15 to 20 ms at 4x CPU: design-system/reviews/chart-speed).
  if (!active && shown) setShown(false)
  return { shown: active && shown, elapsedMs }
}

/**
 * An age as the system writes it (Number, "Age of data"): "just now" under 5 s, then seconds,
 * minutes and hours, and the absolute time beyond a day. Never "0 s ago".
 */
export function formatAge(seconds: number, atEpochSec: number, nowMs = clockNow()): { n: string; rest: string } {
  if (seconds < AGE_NOW_BELOW) return { n: '', rest: 'just now' }
  if (seconds < 60) return { n: `${Math.floor(seconds)} s`, rest: ' ago' }
  if (seconds < 3600) return { n: `${Math.floor(seconds / 60)} min`, rest: ' ago' }
  if (seconds < 86400) return { n: `${Math.floor(seconds / 3600)} h`, rest: ' ago' }
  return { n: momentText(atEpochSec, nowMs), rest: '' }
}

/** A result younger than this many seconds was updated "just now". */
export const AGE_NOW_BELOW = 5

/** The room of an age in its first minute (the system's data-room): its words grow and shrink in it, and nothing moves. */
const AGE_ROOM = '· updated 59 s ago'
/** An age's words in that room. Also what stands there, unseen, before there is an answer. */
export function Updated({ children = 'just now', ...rest }: { children?: ReactNode; 'data-testid'?: string }) {
  return (
    <span data-room={AGE_ROOM} {...rest}>
      <span>· updated {children}</span>
    </span>
  )
}

/**
 * The last part of the panel head's meta: how old the data on screen is, kept current once a
 * second. It is the age of the result that is drawn, handed in from that result, never from
 * the query being typed or waited for. Only this element re-renders with the clock.
 */
export function Age({ at }: { at: number }) {
  const [now, setNow] = useState(() => clockNow())
  const frozen = isFrozen()
  useEffect(() => {
    if (frozen) return
    setNow(clockNow())
    const tick = setInterval(() => setNow(clockNow()), 1000)
    return () => clearInterval(tick)
  }, [at, frozen])
  // A recording never updates: its "now" is the recorded instant, so an age would always read "just now".
  if (frozen) return <span data-testid="age">· as recorded</span>
  const age = formatAge((now - at) / 1000, at / 1000, now)
  return (
    <Updated data-testid="age">
      {age.n === '' ? age.rest : <span className="vz-qty">{age.n}</span>}
      {age.n === '' ? '' : age.rest}
    </Updated>
  )
}

/** The cheaper alternative offered after 10 s of waiting: the longest preset shorter than the range asked for. */
export function shorterRange(spanSeconds: number): { preset: string; seconds: number } | null {
  for (const [preset, seconds] of [['1h', 3600], ['15m', 900]] as const) if (spanSeconds > seconds * 1.01) return { preset, seconds }
  return null
}
