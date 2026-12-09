import { useEffect } from 'react'
import { MOD, useCommandsControl } from './commands'
import { isReleased } from './released'
import { useSession } from './session'
import { noticeText } from './AppShell'
import { now as clockNow, recordingStart } from '../lib/clock'
import { momentText } from '../lib/timeInput'

const SHORTCUTS: [string[], string][] = [
  [[MOD, 'Enter'], 'Run the query, from the editor or anywhere on Explore'],
  [[MOD, 'K'], 'Open the command palette'],
  [['/'], 'Put the cursor in the query editor'],
  [['T'], 'Switch between the chart and its text form'],
  [['Ctrl', 'Space'], 'Open autocomplete in the query editor'],
  [['←', '→'], 'On the chart: move the crosshair one value (with Shift, ten)'],
  [['Home', 'End'], 'On the chart: go to the start or the end of the range'],
  [['+', '−'], 'On the chart: zoom in and out'],
  [['↑', '↓'], 'In the legend: move between series; Space or Enter shows or hides one'],
  [['Esc'], 'Close the command palette; on the chart, remove the crosshair'],
]

export function HelpPage() {
  const { setPaletteOpen } = useCommandsControl()
  const { publicSession } = useSession()
  // The public demo and a recording (D93, D97) have no sign-out and nothing to act on (review m4).
  const readOnly = publicSession !== null
  const frozen = Boolean(publicSession?.frozenAt)
  useEffect(() => {
    document.title = 'Help · viz'
  }, [])
  return (
    <div className="vz-page">
      <header className="vz-page-head">
        <div>
          <h1 className="vz-page-title">Help</h1>
        </div>
      </header>
      <div className="vz-sections">
        <section className="vz-section" aria-labelledby="help-explore">
          <h2 className="vz-section-title" id="help-explore">
            Explore
          </h2>
          <p className="vz-text">
            Explore runs a PromQL range query against this tenant's metrics. The query, the time range, the step, the unit and the form of the result are in the
            address, so the address bar is always a link you can share.{readOnly ? '' : ' The API key never is.'}
          </p>
          <p className="vz-text">
            A result has four forms: the chart, a table of the latest value of each series, the chart's facts as sentences, and the API's answer as JSON. The eight
            largest series are drawn in colour; the rest are one grey band, Other, which the legend opens. A series keeps its colour while it stays on screen.
            Missing samples are drawn as gaps.
          </p>
          <p className="vz-text">
            Drag across the chart, or use Zoom in, to look closer at what was fetched. To fetch that range itself, at a finer step, press Query the chart's range.
            Times are typed as "18 Nov 09:16", "09:16" for today, "now" or "now - 6 h", and read in this device's time zone, which the time range states.
          </p>
        </section>
        {isReleased('dashboards') && (
          <section className="vz-section" aria-labelledby="help-dashboards">
            <h2 className="vz-section-title" id="help-dashboards">
              Dashboards
            </h2>
            <p className="vz-text">
              Dashboards lists this tenant's dashboards and shows one at a time, read-only: its panels over a time range, with its variables as controls. The range
              and the variables' values are in the address. Each panel has a text form and a link that opens its query in Explore. A panel of a kind this app does
              not draw yet (a heatmap, a text note) is shown as its text form, and says so.{' '}
              {readOnly ? 'Dashboards cannot be edited here.' : 'Dashboards cannot be edited here yet, and the key needs the dashboards:read scope.'}
            </p>
          </section>
        )}
        {isReleased('monitors') && (
          <section className="vz-section" aria-labelledby="help-monitors">
            <h2 className="vz-section-title" id="help-monitors">
              Monitors
            </h2>
            <p className="vz-text">
              Monitors lists this tenant's monitors, the ones that need attention first, each with its state as a mark and words. One monitor shows its message,
              runbook and threshold as written, its query drawn with the threshold over a range around now, its alerts, and its history of state changes,
              notifications and what people did.{' '}
              {readOnly
                ? 'Here they can only be read: nothing can be acknowledged, silenced, created or edited.'
                : 'On call you can acknowledge its firing alerts (repeat notifications stop until they resolve; nothing is hidden) and silence them for 15 min, 1 h or 4 h; a silence can be undone for 60 s. Both need a key with the monitors:ack scope, and reading needs monitors:read. Monitors cannot be created or edited here yet.'}
            </p>
          </section>
        )}
        <section className="vz-section" aria-labelledby="help-keys">
          <h2 className="vz-section-title" id="help-keys">
            Keyboard
          </h2>
          <div className="vz-table-wrap">
            <table className="vz-table">
              <thead>
                <tr>
                  <th scope="col" className="vz-label">
                    Keys
                  </th>
                  <th scope="col" className="vz-label">
                    What they do
                  </th>
                </tr>
              </thead>
              <tbody>
                {SHORTCUTS.map(([keys, text]) => (
                  <tr key={text}>
                    <td>
                      <span className="keys">
                        {keys.map((k) => (
                          <span key={k} className="vz-kbd">
                            {k}
                          </span>
                        ))}
                      </span>
                    </td>
                    <td className="cell-wrap">{text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="vz-text">
            The command palette lists the commands of the page it is opened on. Opened here it has the sections{readOnly ? ' and the theme' : ', the theme and Sign out'}; on Explore it also has
            running the query, the forms of the result, the time ranges and Copy link
            {isReleased('dashboards') && (frozen ? ', on a dashboard its text form' : ', on a dashboard its refresh and its text form')}
            {isReleased('monitors') && !readOnly && ', on a monitor acknowledge, silence for 1 h and read again'}. It is a shortcut for a keyboard: every command is also a control
            on its page.
          </p>
          <div className="vz-controls">
            <button className="vz-button" onClick={() => setPaletteOpen(true)} aria-keyshortcuts="Control+K Meta+K" data-testid="open-commands">
              Open the command palette
            </button>
          </div>
        </section>
        {frozen && publicSession ? (
          <section className="vz-section" aria-labelledby="help-recording" data-testid="help-recording">
            <h2 className="vz-section-title" id="help-recording">
              This demo
            </h2>
            <p className="vz-text">
              {noticeText(publicSession)} Every page answers as of that moment: a range that ends &ldquo;now&rdquo; ends there, and nothing refreshes. Explore runs any
              PromQL query over its metrics
              {recordingStart() !== null ? <>, which begin at {momentText(recordingStart()! / 1000, clockNow())}; a range before that is empty</> : ''}. The dashboards and the monitors are as they stood at that moment. Nothing can be changed, and there is
              no sign-in: there is no live service behind the recording.
            </p>
          </section>
        ) : readOnly ? null : (
          <section className="vz-section" aria-labelledby="help-key">
            <h2 className="vz-section-title" id="help-key">
              API keys
            </h2>
            <p className="vz-text">
              Signing in takes one of the tenant's API keys with the read scope. A key is made by someone who holds an admin key of the tenant, through the control
              API. The key is kept in the tab it was pasted into and nowhere else; Settings shows whose it is and signs out.
            </p>
          </section>
        )}
      </div>
    </div>
  )
}
