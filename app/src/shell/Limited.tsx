import { useEffect, useRef, useState } from 'react'
import type { PromApiError } from '../api/client'
import { isLimited, LIMITED_RETRY_MS } from '../api/errors'

/**
 * A query refused by a recording's limit per address, on a page that asks one query (a monitor's chart, Explore, a dashboard's
 * variable). Nothing is wrong with the query, and the wait is known: the page says what the limit is and when the query goes
 * again, and it goes by itself. A dashboard's panels do the same together (dashboards/store.ts).
 */

/** The text form of a chart whose query waits: it stands under the line that says for how long. */
export const LIMITED_TEXT = 'Not answered yet: the query is asked again by itself, as the line above says.'

/** Asks again when the refusal's own wait is over. Null when `error` is not such a refusal; nothing is then asked. */
export function askAgainLater(error: unknown, ask: () => void): { error: PromApiError; retryAt: number; cancel: () => void } | null {
  if (!isLimited(error)) return null
  const wait = error.retryAfterMs ?? LIMITED_RETRY_MS
  const timer = setTimeout(ask, wait)
  return { error, retryAt: performance.now() + wait, cancel: () => clearTimeout(timer) }
}

/** `askAgainLater` while the page shows `error`: when the query is asked again (`performance.now()`), or null. */
export function useAskAgain(error: unknown, ask: () => void): number | null {
  const latest = useRef(ask)
  latest.current = ask
  const [planned, setPlanned] = useState<{ error: unknown; retryAt: number } | null>(null)
  useEffect(() => {
    const plan = askAgainLater(error, () => latest.current())
    if (plan) setPlanned({ error, retryAt: plan.retryAt })
    return plan?.cancel
  }, [error])
  if (!isLimited(error)) return null
  // Until the effect has run, the wait counts from this render.
  return planned?.error === error ? planned.retryAt : performance.now() + (error.retryAfterMs ?? LIMITED_RETRY_MS)
}

/** The seconds until `retryAt`, on the real clock (a recording's own stands still); null from the moment it is reached. */
function useLeft(retryAt: number): string | null {
  const [left, setLeft] = useState(() => retryAt - performance.now())
  useEffect(() => {
    setLeft(retryAt - performance.now())
    const tick = setInterval(() => setLeft(retryAt - performance.now()), 1000)
    return () => clearInterval(tick)
  }, [retryAt])
  return left > 500 ? `${Math.ceil(left / 1000)} s` : null
}

/** "in 56 s", counted down, then "now". Its words change each second: never inside a live region. */
export function AgainIn({ retryAt }: { retryAt: number }) {
  const left = useLeft(retryAt)
  return left !== null ? (
    <>
      in <span className="vz-qty" data-running="">{left}</span>
    </>
  ) : (
    <>now</>
  )
}

/** About how long a wait is, said once: "in about a minute". */
function aboutWords(ms: number): string {
  const s = Math.max(1, Math.ceil(ms / 1000))
  if (s < 50) return `in about ${s} ${s === 1 ? 'second' : 'seconds'}`
  const min = Math.round(s / 60)
  return min <= 1 ? 'in about a minute' : `in about ${min} minutes`
}

/**
 * In the place of a result: the API's own words, and when the query goes again. No mark: there is nothing for the reader to do.
 * What a screen reader is told is said once, with about how long the wait is, and stays as it is; the running seconds stand
 * outside the status region and are for the eye only, as the waiting line's are.
 */
export function LimitedState({ error, retryAt }: { error: PromApiError; retryAt: number }) {
  const left = useLeft(retryAt)
  return (
    <div className="vz-empty" data-testid="query-limited">
      <p className="vz-empty-title">Waiting to ask again</p>
      <p role="status" data-testid="query-limited-words">
        {`${error.message} Asked again ${aboutWords(error.retryAfterMs ?? LIMITED_RETRY_MS)}.`}
      </p>
      <p aria-hidden="true" data-testid="query-limited-left">
        {left !== null ? (
          <>
            <span className="vz-qty" data-running="">{left}</span> left
          </>
        ) : (
          'Asking now'
        )}
      </p>
    </div>
  )
}
