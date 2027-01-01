import { answerLine, isLimited, refusedForWhatItAsks } from '../api/errors'
import { LimitedState } from '../shell/Limited'

/**
 * Why a monitor's chart has no lines, in its place. That the monitor itself cannot be evaluated follows only when the query was
 * refused for what it says: the ruler runs the same query. A busy API, a limit or a lost connection is this page's alone.
 * `againAt`: when a query refused for a recording's limit is asked again.
 */
export function ChartFailure({ error, againAt }: { error: Error; againAt: number | null }) {
  if (isLimited(error) && againAt !== null) return <LimitedState error={error} retryAt={againAt} />
  return (
    <div className="vz-empty" role="alert" data-testid="chart-error">
      <p className="vz-empty-title">
        <span className="vz-mark" data-state="critical" />
        The query could not be drawn
      </p>
      <p data-testid="chart-error-message">{error.message}</p>
      <p>
        {answerLine(error)}
        {refusedForWhatItAsks(error) && ' The ruler runs the same query, which is why the monitor cannot be evaluated.'}
      </p>
    </div>
  )
}
