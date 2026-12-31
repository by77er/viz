import { useEffect, useRef, useState } from 'react'
import type { PromApiError } from '../api/client'
import { isLimited, LIMITED_RETRY_MS } from '../api/errors'

/**
 * A query refused by a recording's limit per address, on a page that asks one query (a monitor's chart, Explore, a dashboard's
 * variable). Nothing is wrong with the query, and the wait is known: the page says what the limit is and when the query goes
 * again, and it goes by itself. A dashboard's panels do the same together (dashboards/store.ts).
 */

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

/** "in 56 s", counted down on the real clock (a recording's own stands still), then "now". */
export function AgainIn({ retryAt }: { retryAt: number }) {
  const [left, setLeft] = useState(() => retryAt - performance.now())
  useEffect(() => {
    setLeft(retryAt - performance.now())
    const tick = setInterval(() => setLeft(retryAt - performance.now()), 1000)
    return () => clearInterval(tick)
  }, [retryAt])
  return left > 500 ? (
    <>
      in <span className="vz-qty">{Math.ceil(left / 1000)} s</span>
    </>
  ) : (
    <>now</>
  )
}

/** In the place of a result: the API's own words, and when the query goes again. No mark: there is nothing for the reader to do. */
export function LimitedState({ error, retryAt }: { error: PromApiError; retryAt: number }) {
  return (
    <div className="vz-empty" role="status" data-testid="query-limited">
      <p className="vz-empty-title">Waiting to ask again</p>
      <p>
        {error.message} Asked again <AgainIn retryAt={retryAt} />.
      </p>
    </div>
  )
}
