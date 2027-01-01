import { useConnection } from '../lib/connection'
import { errorKind, isLimited, refusedForWhatItAsks } from '../api/errors'
import { FailureNotice, queryFailure, serverWords } from '../shared/Failure'
import { LimitedState } from '../shell/Limited'

/**
 * Why a monitor's chart has no lines, in its place. That the monitor itself cannot be checked follows only when the query was
 * refused for what it asks: the monitor runs the same query. A busy API, a limit or a lost connection is this page's alone.
 * `againAt`: when a query refused for a recording's limit is asked again.
 */
export function ChartFailure({ error, againAt, asking, onAgain, onSignIn }: { error: Error; againAt: number | null; asking: boolean; onAgain: () => void; onSignIn: () => void }) {
  const { told } = useConnection()
  if (isLimited(error) && againAt !== null) return <LimitedState error={error} retryAt={againAt} />
  const words = queryFailure(error, { above: told === 'banner' })
  return (
    <FailureNotice
      words={refusedForWhatItAsks(error) ? { ...words, next: <>{words.next} This query fails, so the monitor cannot be checked.</> } : words}
      server={serverWords(error, errorKind(error) === 'query')}
      kind={errorKind(error)}
      asking={asking}
      onAgain={onAgain}
      onSignIn={onSignIn}
      testId="chart-error"
    />
  )
}
