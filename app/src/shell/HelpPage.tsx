import { useEffect } from 'react'
import { now as clockNow } from '../lib/clock'
import { recording, type Recording } from '../lib/recording'
import { momentText } from '../lib/timeInput'
import { MOD, useCommandsControl } from './commands'
import { isReleased } from './released'
import { noticeText } from './RecordingBanner'

const SHORTCUTS: [string[], string][] = [
  [[MOD, 'Enter'], 'Run the query, from the editor or anywhere on Explore'],
  [[MOD, 'K'], 'Open the command palette'],
  [['/'], 'Put the cursor in the query editor'],
  [['T'], 'Switch between the chart and its text form'],
  [['Ctrl', 'Space'], 'Open autocomplete in the query editor'],
  [['←', '→'], 'On the chart: move the crosshair one value (with Shift, ten)'],
  [['Home', 'End'], 'On the chart: go to the start or the end of the range'],
  [['+', '−'], 'On the chart: zoom in and out'],
  [['↑', '↓'], 'In the legend: move between series. Space or Enter shows one alone, then adds or removes others'],
  [['Esc'], 'Close the command palette; on the chart, remove the crosshair'],
]

const Key = ({ k }: { k: string }) => <span className="vz-kbd">{k}</span>
const Scope = ({ s }: { s: string }) => <span className="vz-code">{s}</span>

/** On a recording, before anything else: what this is, what it can answer, and that nothing in it can be changed. */
function ThisDemo({ recorded }: { recorded: Recording }) {
  return (
    <section className="vz-section" aria-labelledby="help-recording" data-testid="help-recording">
      <h2 className="vz-section-title" id="help-recording">
        This demo
      </h2>
      <p className="vz-text">
        {noticeText(recorded, Date.now())} Every page answers as of that moment: a range that ends &ldquo;now&rdquo; ends there, and nothing refreshes. Explore runs
        any PromQL query over its metrics
        {recorded.heldFrom !== null && <>, which begin at {momentText(recorded.heldFrom / 1000, clockNow())}; a range before that is empty</>}. The dashboards and
        the monitors are as they stood at that moment. Nothing can be changed, and there is no sign-in: there is no live service behind the recording.
      </p>
    </section>
  )
}

export function HelpPage() {
  const { setPaletteOpen } = useCommandsControl()
  // What a recording does not have (a key, a refresh, anything to act on) is not described on one. A paragraph with such a sentence
  // is one string: in a text node of its own, a sentence moves the letters beside it by a fraction of a pixel everywhere else.
  const recorded = recording()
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
        {recorded && <ThisDemo recorded={recorded} />}
        <section className="vz-section" aria-labelledby="help-docs">
          <h2 className="vz-section-title" id="help-docs">
            Documentation
          </h2>
          <p className="vz-text">
            The documentation is public: how to send data, query it, connect an agent over MCP, and every route, scope, limit and error. Each page is also
            Markdown, for an agent to read.
          </p>
          {/* Plain links, not the router's: the gateway serves these pages, not the app (D98). */}
          <ul className="vz-links" data-testid="help-docs">
            <li>
              <a className="vz-link" href="/docs">
                Overview
              </a>
            </li>
            <li>
              <a className="vz-link" href="/docs/mcp">
                Connect an agent over MCP
              </a>
            </li>
            <li>
              <a className="vz-link" href="/docs/reference">
                Reference
              </a>
            </li>
          </ul>
        </section>
        <section className="vz-section" aria-labelledby="help-explore">
          <h2 className="vz-section-title" id="help-explore">
            Explore
          </h2>
          <ul className="vz-text">
            <li>
              Type a PromQL query and press Run query, or <Key k={MOD} /> <Key k="Enter" />. Choosing a range or a step runs it too.
            </li>
            <li>{`Share what you see: copy the address. It holds the query, the range, the step, the unit and the form of the result${recorded ? '' : ', never your key'}.`}</li>
            <li>{'Write a time as "18 Nov 09:16", "09:16" for today, "now" or "now - 6 h". It is read in this device\'s time zone.'}</li>
            <li>Look closer: drag across the chart, or press Zoom in. Query the chart's range asks for that range in finer steps.</li>
            <li>The eight largest series have a color. The rest are the gray band Other; open it in the legend.</li>
            <li>A gap in a line means that no samples arrived.</li>
            {!recorded && <li>A result stays as it is until you run the query again. Its age stands above it.</li>}
          </ul>
        </section>
        {isReleased('dashboards') && (
          <section className="vz-section" aria-labelledby="help-dashboards">
            <h2 className="vz-section-title" id="help-dashboards">
              Dashboards
            </h2>
            <ul className="vz-text">
              <li>Share what you see: the address holds the range and the values you chose.</li>
              <li>Open in Explore shows a panel's query. Text form describes the panel in sentences.</li>
              {!recorded && <li>While the range ends now, the figures are read again by themselves, every 30 s or as often as the dashboard says.</li>}
              <li>{recorded ? 'Heatmaps are shown as tables. Dashboards cannot be edited here.' : 'Heatmaps are shown as tables for now. Dashboards cannot be edited here yet.'}</li>
              {!recorded && (
                <li>
                  You need a key with the <Scope s="dashboards:read" /> scope.
                </li>
              )}
            </ul>
          </section>
        )}
        {isReleased('monitors') && (
          <section className="vz-section" aria-labelledby="help-monitors">
            <h2 className="vz-section-title" id="help-monitors">
              Monitors
            </h2>
            <ul className="vz-text">
              <li>The ones that need attention come first.</li>
              {recorded ? (
                <li>Here they can only be read: nothing can be acknowledged, silenced, created or edited.</li>
              ) : (
                <>
                  <li>Acknowledge says that you have it. Repeat notifications stop until the alert resolves.</li>
                  <li>Silence stops notifications for 15 min, 1 h or 4 h. You can undo it for 60 s.</li>
                  <li>The list and an open monitor are read again by themselves, every 30 s.</li>
                  <li>
                    You need <Scope s="monitors:read" /> to look, and <Scope s="monitors:ack" /> to acknowledge or silence. Monitors cannot be made here yet.
                  </li>
                </>
              )}
            </ul>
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
            {`The command palette lists the commands of the page it is opened on. Opened here it has the sections${recorded ? ' and the theme' : ', the theme and Sign out'}; ` +
              'on Explore it also has running the query, the forms of the result, the time ranges and Copy link'}
            {isReleased('dashboards') && (recorded ? ', on a dashboard its text form' : ', on a dashboard its refresh and its text form')}
            {isReleased('monitors') && !recorded && ', on a monitor acknowledge, silence for 1 h and read again'}. It is a shortcut for a keyboard: every command is also a control
            on its page.
          </p>
          <div className="vz-controls">
            <button className="vz-button" onClick={() => setPaletteOpen(true)} aria-keyshortcuts="Control+K Meta+K" data-testid="open-commands">
              Open the command palette
            </button>
          </div>
        </section>
        {!recorded && (
          <section className="vz-section" aria-labelledby="help-key">
            <h2 className="vz-section-title" id="help-key">
              Your key
            </h2>
            <ul className="vz-text">
              <li>
                Paste a key that has the <Scope s="read" /> scope. Somebody with an admin key makes keys in Settings (<a className="vz-link" href="/docs/keys-and-scopes">Keys and scopes</a>).
              </li>
              <li>The key stays in this tab. Settings shows whose it is and signs you out.</li>
            </ul>
          </section>
        )}
      </div>
    </div>
  )
}
