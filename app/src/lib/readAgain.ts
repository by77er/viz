import { useEffect, useRef, useSyncExternalStore } from 'react'
import { errorKind } from '../api/errors'
import { isFrozen } from './clock'
import { useConnection, type ConnectionState } from './connection'

/**
 * A page reads again by itself (design/DECISIONS.md D122): what is on screen is never older than the page says, and never old in silence.
 *
 * It reads while somebody can see it, and at once when it is looked at again or the connection returns; a hidden page asks nothing.
 * The time to the next read runs from the end of the last one, so a slow API is not asked faster than it answers.
 */

/** How often a list is read, and the least time between two reads of anything that does not say how often itself. */
export const READ_EVERY_MS = 30_000
/** What was read less than this ago is not read once more because the page is looked at again. */
export const JUST_READ_MS = 5_000
/** The longest a timer is trusted for: one set before the machine slept does not count the sleep. */
const LOOK_AGAIN_MS = 30_000

export interface LastRead {
  /** From the end of one read to the start of the next; null: it is not read by itself (a range that has ended, a wait somebody cancelled). */
  every: number | null
  /** When the last read ended, whatever came of it, by the device's clock; 0: none has. */
  endedAt: number
  /** What the last read failed with, or null. */
  error: unknown
}

/** How long until something is read again, in ms; null: not until something changes. Pure. `visibleSince` is null while the page is hidden. */
export function untilRead(last: LastRead, visibleSince: number | null, connection: Pick<ConnectionState, 'lost' | 'backAt'>, now: number): number | null {
  // Nobody sees it, or nothing would answer: the connection's own tries find out when it does.
  if (visibleSince === null || connection.lost) return null
  const kind = last.error ? errorKind(last.error) : null
  // It had no answer because there was no connection, and now there is one: whatever it is, it is asked once more.
  if (kind === 'network' && connection.backAt > last.endedAt) return 0
  if (last.every === null) return null
  // The key is refused, or may not read this: asking again changes nothing until somebody signs in.
  if (kind === 'auth' || kind === 'scope' || kind === 'recording') return null
  // Looked at again: at once, but never sooner than a busy API asked for.
  const lookedAt = Math.max(visibleSince, connection.backAt) > last.endedAt && now - last.endedAt >= JUST_READ_MS
  const wait = Math.max(lookedAt ? 0 : last.every, retryAfterMs(last.error))
  return Math.max(0, last.endedAt + wait - now)
}

/** The wait a busy API asked for. */
const retryAfterMs = (error: unknown) => (error as { retryAfterMs?: number | null } | null)?.retryAfterMs ?? 0

// ---- since when the page has been visible: one watcher for the page.
const watchers = new Set<() => void>()
let visibleSince: number | null = 0
if (typeof document !== 'undefined') {
  if (document.visibilityState === 'hidden') visibleSince = null
  document.addEventListener('visibilitychange', () => {
    visibleSince = document.visibilityState === 'hidden' ? null : Date.now()
    for (const fn of [...watchers]) fn()
  })
}
function watch(fn: () => void): () => void {
  watchers.add(fn)
  return () => void watchers.delete(fn)
}
const since = () => visibleSince

/** Calls `read` whenever `last` is due to be read again. While `reading`, nothing is due. */
export function useReadAgain(read: () => void, reading: boolean, last: LastRead): void {
  const { lost, backAt } = useConnection()
  const visible = useSyncExternalStore(watch, since, since)
  const latest = useRef(read)
  useEffect(() => {
    latest.current = read
  })
  const { endedAt, error } = last
  // A recording never changes: only what had no answer is asked for once more, when the connection is back.
  const every = isFrozen() ? null : last.every
  useEffect(() => {
    if (reading) return
    let timer: ReturnType<typeof setTimeout>
    const look = () => {
      const due = untilRead({ every, endedAt, error }, visible, { lost, backAt }, Date.now())
      if (due === null) return
      if (due === 0) latest.current()
      // After a read that began, `reading` is true and this timer is gone before it fires.
      timer = setTimeout(look, due === 0 ? LOOK_AGAIN_MS : Math.min(due, LOOK_AGAIN_MS))
    }
    look()
    return () => clearTimeout(timer)
  }, [reading, every, endedAt, error, visible, lost, backAt])
}
