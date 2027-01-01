import type { ReactNode } from 'react'
import { useConnection, type Told } from '../lib/connection'
import { AgainIn } from '../shell/Limited'
import type { Limited, LoadSummary, Reason } from './store'

/** The reasons said here: a refused key is said above the panels, and a connection that is lost above the page. */
const saidHere = (behind: readonly Reason[], told: Told) => behind.filter((r) => r.kind !== 'auth' && r.kind !== 'scope' && !(told !== 'no' && r.kind === 'network'))

/**
 * What there is to say of the panels together, after who changed the dashboard; nothing when all of them show what the page asks.
 * While somebody waits, how many have loaded; then how many did not, and how many show older figures because they could not be read
 * again, and why: each of those says it too, which may be far down the page. Who cannot see the page is told that the panels are being
 * read and what came of it, and not each one that has loaded. When the whole range is before a recording's metrics (`before`),
 * every panel is empty for a reason the page knows: this line says so, and the panels say only that nothing matched. The range's own
 * line says where the recording starts.
 */
export function LoadSummaryText({ summary, before }: { summary: LoadSummary; before: boolean }) {
  const { told } = useConnection()
  const { total, answered, failed, waiting } = summary
  const reasons = saidHere(summary.behind ?? [], told)
  const old = reasons.reduce((n, r) => n + r.panels, 0)
  const some = (n: number) => (
    <>
      <span className="vz-qty">{n}</span> of <span className="vz-qty">{total}</span> panels
    </>
  )
  const outcome: ReactNode = before ? (
    'The range is before the recording.'
  ) : (
    <>
      {failed > 0 && <>{some(failed)} did not load. </>}
      {old > 0 && (
        <span className="in-line">
          <span className="vz-mark" data-state="warn" />
          {some(old)} {old === 1 ? 'is' : 'are'} not updated: {reasons.map((r) => r.why).join('; ')}.
        </span>
      )}
    </>
  )
  return (
    <>
      <span aria-hidden="true" data-testid="load-summary" data-state={waiting > 0 ? 'loading' : 'loaded'}>
        {waiting > 0 ? (
          // One phrase with figures of one width: the count runs, and its words stay on the line they are on.
          <span className="vz-phrase">
            <span className="vz-qty" data-running="">{answered}</span> of <span className="vz-qty">{total}</span> panels loaded.
          </span>
        ) : (
          outcome
        )}
      </span>
      <span role="status" className="vz-sr" data-testid="load-said">
        {waiting > 0 ? 'Loading the panels.' : before || failed > 0 || old > 0 ? outcome : total > 0 && answered === total ? 'The panels have loaded.' : ''}
      </span>
    </>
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
