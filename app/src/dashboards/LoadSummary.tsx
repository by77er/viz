import { useEffect, useState } from 'react'
import { useConnection } from '../lib/connection'
import type { Limited, LoadSummary, Reason } from './store'

/** The reasons said here: a refused key is said above the panels, and a connection that is lost above the page. */
const saidHere = (behind: readonly Reason[], lost: boolean) => behind.filter((r) => r.kind !== 'auth' && r.kind !== 'scope' && !(lost && r.kind === 'network'))

/**
 * What there is to say of the panels together, after who changed the dashboard; nothing when all of them show what the page asks.
 * While somebody waits, how many have loaded; then how many did not, and how many show older figures because they could not be read
 * again, with the reason said once here and not in each of them. When the whole range is before a recording's metrics (`before`),
 * every panel is empty for a reason the page knows: this line says so, and the panels say only that nothing matched. The range's own
 * line says where the recording starts.
 */
export function LoadSummaryText({ summary, before }: { summary: LoadSummary; before: boolean }) {
  const { lost } = useConnection()
  const { total, answered, failed, waiting } = summary
  const reasons = saidHere(summary.behind ?? [], lost)
  const old = reasons.reduce((n, r) => n + r.panels, 0)
  const some = (n: number) => (
    <>
      <span className="vz-qty">{n}</span> of <span className="vz-qty">{total}</span> panels
    </>
  )
  return (
    <span role="status" data-testid="load-summary" data-state={waiting > 0 ? 'loading' : 'loaded'}>
      {waiting > 0 ? (
        <>{some(answered)} loaded.</>
      ) : before ? (
        'The range is before the recording.'
      ) : (
        <>
          {failed > 0 && <>{some(failed)} did not load. </>}
          {old > 0 && (
            <>
              {some(old)} {old === 1 ? 'is' : 'are'} not updated: {reasons.map((r) => r.why).join('; ')}.
            </>
          )}
        </>
      )}
    </span>
  )
}

/**
 * The panels a recording's limit refused, said once for the page, in a neutral banner under its head: the API's own words, how many
 * panels, and when the store asks them again, counted down on the real clock. No mark: there is nothing for the reader to do.
 */
export function LimitedBanner({ limited }: { limited: Limited }) {
  const [left, setLeft] = useState(() => limited.retryAt - performance.now())
  useEffect(() => {
    setLeft(limited.retryAt - performance.now())
    const tick = setInterval(() => setLeft(limited.retryAt - performance.now()), 1000)
    return () => clearInterval(tick)
  }, [limited])
  const n = limited.panels
  return (
    <div className="vz-banner" data-testid="limited-line">
      <p>
        {limited.error.message} {n === 1 ? 'The panel it refused is' : `The ${n} panels it refused are`} asked again{' '}
        {left > 500 ? (
          <>
            in <span className="vz-qty">{Math.ceil(left / 1000)} s</span>.
          </>
        ) : (
          'now.'
        )}
      </p>
    </div>
  )
}
