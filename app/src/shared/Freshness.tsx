import { useEffect, useState, type ReactNode } from 'react'
import { PromApiError } from '../api/client'
import { errorKind, whyNotRead } from '../api/errors'
import { isFrozen, now as clockNow } from '../lib/clock'
import { useConnection, type Told } from '../lib/connection'
import { when } from '../monitors/model'
import { Ago } from '../monitors/Status'
import { useSession } from '../shell/session'
import { readsOf, serverWords, type What } from './Failure'

/** How long ago something was last read, for "Not updated for 5 min"; beyond a day it is said as the moment. Pure. */
export function behindWords(sinceMs: number, nowMs: number): { lead: 'for' | 'since'; time: string } {
  const s = Math.max(1, Math.floor((nowMs - sinceMs) / 1000))
  if (s < 60) return { lead: 'for', time: `${s} s` }
  if (s < 3600) return { lead: 'for', time: `${Math.floor(s / 60)} min` }
  if (s < 86_400) return { lead: 'for', time: `${Math.floor(s / 3600)} h` }
  return { lead: 'since', time: when(sinceMs, nowMs) }
}

/**
 * In the place of an age, once what is on screen could not be read again: for how long it has been old, with the warning mark, kept
 * current. `why`: the reason, unless a banner gives it.
 */
export function NotUpdated({ since, why = null }: { since: number; why?: string | null }) {
  const [now, setNow] = useState(() => clockNow())
  useEffect(() => {
    setNow(clockNow())
    const tick = setInterval(() => setNow(clockNow()), 1000)
    return () => clearInterval(tick)
  }, [since])
  const { lead, time } = behindWords(since, now)
  return (
    <span className="in-line" data-testid="not-updated">
      <span className="vz-phrase">
        <span className="vz-mark" data-state="warn" />
        Not updated {lead} <span className="vz-qty">{time}</span>
      </span>
      {why ? `: ${why}` : ''}
    </span>
  )
}

/** Whether a failure is one of the connection's, and the banner at the top says it, has just said it, or may have to in a moment. Pure. */
export const saidAbove = (error: unknown, told: Told): boolean => told !== 'no' && errorKind(error) === 'network'

/** Failures that time does not repair: the query would have to be another one, or ask for less. */
const LASTING = new Set<ReturnType<typeof errorKind>>(['query', 'unsupported', 'limit', 'resolution'])

/**
 * Under what is still on screen, for a failure that its head alone does not settle: one that stays until somebody does something, in viz's
 * own words; or, when this is not the answer that was asked for (`earlier`), that there was none. With the way to ask again.
 */
export function StaysBecause({ error, earlier = false, asking = false, onAgain, focusAfter }: { error: unknown; earlier?: boolean; asking?: boolean; onAgain: () => void; focusAfter?: string }) {
  const { told } = useConnection()
  const kind = errorKind(error)
  const noAnswer = kind === 'network' && earlier && !saidAbove(error, told)
  if (!error || (!noAnswer && !LASTING.has(kind))) return null
  return (
    <div className="vz-notice" role="status" data-testid="stays-because">
      <p className="wrap-anywhere">{noAnswer ? 'viz did not answer.' : `viz says: ${serverWords(error)}`}</p>
      <button className="vz-button" data-size="sm" onClick={onAgain} aria-busy={asking} data-testid="try-again" data-focus-after={focusAfter}>
        Try again
      </button>
    </div>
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
 * Whether what is on screen grows old: it could not be read again, or nothing is read while the connection is lost. Not for a loss that
 * may be over within the second (`brief`). `live` is false for what would not be read again anyway, such as a range that has ended. A
 * recording is never read again.
 */
export function useBehind(error: unknown, live = true): boolean {
  const { lost, told } = useConnection()
  if (error) return !(told === 'brief' && errorKind(error) === 'network')
  return lost && told === 'banner' && live && !isFrozen()
}

/**
 * A page's words about how old what it shows is: "Updated 12 s ago.", or "Not updated for 5 min: viz is busy." The reason is said once
 * on a page: not here while the connection is lost (the shell's banner says it) or when `OldDataBanner` does. Its element is there from the
 * start, so a screen reader is told the reason when it comes, and nothing every second.
 */
export function Freshness({ at, error }: { at: number; error: Error | null }) {
  const { told } = useConnection()
  const behind = useBehind(error)
  const why = error && !saidAbove(error, told) && behindFor(error) === 'time' ? `: ${whyNotRead(error)}` : ''
  return (
    <span className="freshness" data-testid="freshness">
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
