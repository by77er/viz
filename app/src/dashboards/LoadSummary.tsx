import { AgainIn } from '../shell/Limited'
import type { Limited, LoadSummary } from './store'

/**
 * How many panels answered, in the dashboard's facts line. When the whole range is before a recording's metrics (`before`), every
 * panel is empty for a reason the page knows: the line says so instead of "all answered", and the panels say only that nothing
 * matched. The range's own line says where the recording starts.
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
 * The panels a recording's limit refused, said once for the page, in a neutral banner under its head: the API's own words, how many
 * panels, and when the store asks them again, counted down on the real clock. No mark: there is nothing for the reader to do.
 */
export function LimitedBanner({ limited }: { limited: Limited }) {
  const n = limited.panels
  return (
    <div className="vz-banner" data-testid="limited-line">
      <p>
        {limited.error.message} {n === 1 ? 'The panel it refused is' : `The ${n} panels it refused are`} asked again <AgainIn retryAt={limited.retryAt} />.
      </p>
    </div>
  )
}
