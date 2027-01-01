import { useEffect, useState, type ReactNode } from 'react'
import { PromApiError } from '../api/client'
import { errorKind, whyNotRead } from '../api/errors'
import { isFrozen, now as clockNow } from '../lib/clock'
import { useConnection } from '../lib/connection'
import { when } from '../monitors/model'
import { Ago } from '../monitors/Status'
import { useSession } from '../shell/session'
import { readsOf, type What } from './Failure'

/** How long ago something was last read, for "Not updated for 5 min"; beyond a day it is said as the moment. Pure. */
export function behindWords(sinceMs: number, nowMs: number): { lead: 'for' | 'since'; time: string } {
  const s = Math.max(1, Math.floor((nowMs - sinceMs) / 1000))
  if (s < 60) return { lead: 'for', time: `${s} s` }
  if (s < 3600) return { lead: 'for', time: `${Math.floor(s / 60)} min` }
  if (s < 86_400) return { lead: 'for', time: `${Math.floor(s / 3600)} h` }
  return { lead: 'since', time: when(sinceMs, nowMs) }
}

/** In the place of an age, once what is on screen could not be read again: for how long it has been old, with the warning mark, kept current. */
export function NotUpdated({ since }: { since: number }) {
  const [now, setNow] = useState(() => clockNow())
  useEffect(() => {
    setNow(clockNow())
    const tick = setInterval(() => setNow(clockNow()), 1000)
    return () => clearInterval(tick)
  }, [since])
  const { lead, time } = behindWords(since, now)
  return (
    <span className="vz-status" data-state="warn" data-testid="not-updated">
      <span>
        Not updated {lead} <span className="vz-qty">{time}</span>
      </span>
    </span>
  )
}

/**
 * What a failed read of something still on screen waits for: `time`, and the page asks again by itself; or somebody: another key
 * (`auth`, `scope`), or nothing any more, because what was read has been deleted (`gone`).
 */
export type Behind = 'time' | 'auth' | 'scope' | 'gone'
export function behindFor(error: unknown): Behind {
  const kind = errorKind(error)
  if (kind === 'auth' || kind === 'scope') return kind
  return error instanceof PromApiError && error.status === 404 ? 'gone' : 'time'
}

/**
 * Whether what is on screen grows old: it could not be read again, or nothing is read while the connection is lost. `live` is false for
 * what would not be read again anyway, such as a range that has ended. A recording is never read again.
 */
export function useBehind(error: unknown, live = true): boolean {
  const { lost } = useConnection()
  return !!error || (lost && live && !isFrozen())
}

/**
 * A page's words about how old what it shows is: "Updated 12 s ago.", or "Not updated for 5 min: viz is busy." The reason is said once
 * on a page: not here while the connection is lost (the shell's banner says it) or when `OldDataBanner` does. Its element is there from the
 * start, so a screen reader is told the reason when it comes, and nothing every second.
 */
export function Freshness({ at, error }: { at: number; error: Error | null }) {
  const { lost } = useConnection()
  const behind = useBehind(error)
  const why = error && !lost && behindFor(error) === 'time' ? `: ${whyNotRead(error)}` : ''
  return (
    <span data-testid="freshness">
      {behind ? (
        <NotUpdated since={at} />
      ) : (
        <>
          Updated <Ago ms={at} />
        </>
      )}
      <span role="status">{why}</span>.
    </span>
  )
}

/** Above a page that still shows what it last read, and cannot read it again until somebody does something: which, and the way to it (`children`: where else to go when it is gone). */
export function OldDataBanner({ error, at, what, onSignIn, children }: { error: unknown; at: number; what: What; onSignIn?: (reason: 'refused' | 'left') => void; children?: ReactNode }) {
  const { signOut } = useSession()
  const behind = error ? behindFor(error) : 'time'
  if (behind === 'time') return null
  return (
    <div className="vz-banner" role="alert" data-testid="old-data" data-behind={behind}>
      <span className="vz-mark" data-state="critical" />
      <p>
        {behind === 'auth' ? 'Your key no longer works: it was disabled, rotated or deleted, or it has expired.' : behind === 'scope' ? `Your key may no longer read ${readsOf(what)}.` : `This ${what} no longer exists: it has been deleted.`} What you see is from{' '}
        <time className="vz-qty">{when(at, clockNow())}</time>.
      </p>
      {behind === 'gone' ? (
        children
      ) : (
        <button className="vz-button" data-size="sm" onClick={() => (onSignIn ?? signOut)(behind === 'auth' ? 'refused' : 'left')} data-testid="old-data-sign-in">
          {behind === 'auth' ? 'Sign in' : 'Sign in with another key'}
        </button>
      )}
    </div>
  )
}
