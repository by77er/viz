import { useEffect, useState } from 'react'
import type { Limited, LoadSummary } from './store'

/**
 * How many panels answered, in the dashboard's facts line. On a recording (D97), when the whole range is before it, every
 * panel is empty for a reason the page knows: the line says so instead of "all answered", and the panels say only that
 * nothing matched (design review 3, N3-1). The range's own line says where the recording starts.
 */
export function LoadSummaryText({ summary, before }: { summary: LoadSummary; before: boolean }) {
  return (
    <span role="status" data-testid="load-summary">
      <span className="vz-qty">{summary.total}</span> {summary.total === 1 ? 'panel' : 'panels'}
      {summary.waiting > 0 ? (
        <>
          , <span className="vz-qty">{summary.total - summary.waiting}</span> answered so far.
        </>
      ) : before ? (
        '; the range is before the recording.'
      ) : summary.failed > 0 ? (
        <>
          , <span className="vz-qty">{summary.answered}</span> answered and <span className="vz-qty">{summary.failed}</span> not.
        </>
      ) : (
        ', all answered.'
      )}
    </span>
  )
}

/**
 * Panels refused with a 429, said once for the page (review 2 m3) in a neutral banner under the page's head, where it is
 * not missed (review 3 N3-4): the API's own words, how many panels, and when they are asked again (the store does it),
 * counted down on the real clock: the wait is real even on a recording. No mark: nothing failed that the reader must act on.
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
