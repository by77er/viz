import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { errorKind } from '../api/errors'
import { listMonitors, type Monitor, type MonitorFilter, type MonitorList } from '../api/monitors'
import { warmChartWhenIdle } from '../charts/warm'
import { useWaiting } from '../explore/waiting'
import { now as clockNow } from '../lib/clock'
import { ReadFailure } from '../shared/Failure'
import { Freshness, OldDataBanner, useBehind } from '../shared/Freshness'
import { useRead } from '../shared/useRead'
import { Stopped, StoppedLine, WaitingLine } from '../shared/Waiting'
import { useCommands } from '../shell/commands'
import { useSession } from '../shell/session'
import { RecordingRefusal } from '../shell/RecordingRefusal'
import { filterOf, listText, receiverWords, sortMonitors, stateWords, thresholdWords, valueWords, type MonitorsSearch } from './model'
import { Ago, Status } from './Status'

/** The key of a list as the query cache holds it; a monitor's page reads its name and state from it before its own answer. */
export const listKey = (connectionId: string, filter: MonitorFilter) => ['monitors', connectionId, filter] as const

const FILTER_WORDS: Record<MonitorFilter, string> = { attention: 'Needs attention', silenced: 'Silenced', all: 'All' }

export function MonitorsListPage({ search, onOpen }: { search: MonitorsSearch; onOpen?: (id: string) => void }) {
  const navigate = useNavigate()
  const { client, connectionId } = useSession()
  const filter = filterOf(search)
  const [textOpen, setTextOpen] = useState(false)
  const setFilter = (next: MonitorFilter) => void navigate({ to: '/monitors', search: next === 'attention' ? {} : { filter: next }, replace: true })

  const list = useRead<MonitorList>({ key: listKey(connectionId, filter), read: (opts) => listMonitors(client, filter, opts), keepPrevious: true })
  // Once the list is drawn: the chart's code is made ready for the monitor a person opens from it (charts/warm.ts, M-B1).
  const listed = !!list.data
  useEffect(() => {
    if (listed) warmChartWhenIdle()
  }, [listed])

  useCommands(
    'monitors',
    [
      { id: 'm-attention', group: 'View', title: 'Show the monitors that need attention', keywords: 'firing pending alerts', run: () => setFilter('attention') },
      { id: 'm-silenced', group: 'View', title: 'Show the silenced monitors', keywords: 'muted', run: () => setFilter('silenced') },
      { id: 'm-all', group: 'View', title: 'Show every monitor', keywords: 'all alerts rules', run: () => setFilter('all') },
    ],
    'static',
  )

  const { data, error, waiting } = list
  const behind = useBehind(error)
  const wait = useWaiting(waiting)
  // The list says what is so at the ruler's own time; on screen it grows older until it is read again.
  const now = data?.nowMs ?? clockNow()
  const rows = useMemo(() => (data ? sortMonitors(data.monitors) : []), [data])
  const forbidden = !data && error !== null && errorKind(error) === 'scope'
  const firstRun = !!data && data.total === 0
  const firing = data?.counts.firing ?? 0

  return (
    <div className="vz-page" data-testid="monitors-list">
      {data && <OldDataBanner error={error} at={list.at} what="monitors" />}
      <header className="vz-page-head">
        <div>
          <h1 className="vz-page-title">Monitors</h1>
          {/* The count and how fresh the list is, one line each, kept from the first frame (PageHeader, "List pages"): waiting while the list is first asked for, not drawn in a first run or an error, where there is nothing to count. Each line is short enough for one line at 320 px (second review, N2, N3); the states one by one are the table's. */}
          {data && data.total > 0 ? (
            <p className="vz-page-sub" data-lines="2" data-testid="monitors-sub">
              <span className="vz-qty">{data.total}</span> {data.total === 1 ? 'monitor' : 'monitors'},{' '}
              {firing > 0 ? (
                <>
                  <span className="vz-qty">{firing}</span> firing
                </>
              ) : (
                'none firing'
              )}
              .<br />
              {data.lastEvaluationMs && !behind ? (
                <>
                  Checked <Ago ms={data.lastEvaluationMs} />.
                </>
              ) : (
                <Freshness at={list.at} error={error} />
              )}
            </p>
          ) : !data && !error ? (
            <p className="vz-page-sub" data-lines="2" data-waiting="" data-testid="monitors-sub" />
          ) : null}
        </div>
      </header>

      {!forbidden && !firstRun && (
        <div className="vz-controls vz-filters" data-testid="monitors-filters">
          <div className="vz-field">
            <span className="vz-label" id="monitors-filter-label">
              Show
            </span>
            <div className="vz-segmented" role="group" aria-labelledby="monitors-filter-label" data-testid="monitors-filter">
              {(['attention', 'silenced', 'all'] as const).map((f) => (
                <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)} data-filter={f}>
                  {FILTER_WORDS[f]}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      <section className="vz-panel-body" aria-label="Monitors" aria-busy={waiting} data-testid="monitors-region">
        <WaitingLine wait={wait} words="Loading monitors." onCancel={list.cancel} focusAfter="[data-testid=try-again]" testId="monitors-progress" />
        {list.cancelled && data && <StoppedLine words="This is the previous filter." onAgain={list.ask} />}
        {!data && error ? (
          errorKind(error) === 'recording' ? (
            <RecordingRefusal error={error} what="monitors" testId="monitors-refused">
              <Link to="/monitors" search={{}} className="vz-link" data-testid="monitors-refused-back">
                See every monitor
              </Link>
            </RecordingRefusal>
          ) : (
            <ReadFailure error={error} what="monitors" asking={waiting} onAgain={list.ask} testId="monitors-error" />
          )
        ) : !data && list.cancelled ? (
          <Stopped onAgain={list.ask} />
        ) : firstRun ? (
          <section className="vz-start" data-testid="monitors-first-run" aria-labelledby="no-monitors">
            <h2 className="vz-section-title" id="no-monitors">
              No monitors yet
            </h2>
            <p>A monitor watches one query against a threshold and tells its receiver when the query stays past it. Once one exists it is listed here with its state, owner and receiver.</p>
            <p>
              This app cannot make a monitor yet. Create one through the monitors API (<span className="vz-qty">POST /api/v1/monitors</span>, with a key that has the <span className="vz-qty">monitors:write</span> scope), or import a Prometheus rule file.
            </p>
          </section>
        ) : data && rows.length === 0 ? (
          <div className="vz-empty" role="status" data-testid="monitors-empty">
            <p className="vz-empty-title">{filter === 'silenced' ? 'No monitor is silenced' : 'Nothing needs attention'}</p>
            <p>
              {filter === 'silenced' ? 'No monitor has every alert silenced.' : 'No monitor is firing, pending, without data or impossible to check.'}
            </p>
            <div className="vz-controls">
              <button className="vz-button" data-size="sm" onClick={() => setFilter('all')} data-focus-after="[data-filter=all]" data-testid="monitors-show-all">
                Show every monitor
              </button>
            </div>
          </div>
        ) : data ? (
          <>
            <p className="vz-table-caption" data-testid="monitors-caption">
              {filter === 'all' ? (
                <>
                  <span className="vz-qty">{rows.length}</span> {rows.length === 1 ? 'monitor' : 'monitors, those that need attention first'}
                </>
              ) : (
                <>
                  <span className="vz-qty">{rows.length}</span> of <span className="vz-qty">{data.total}</span> monitors {filter === 'silenced' ? 'are silenced' : 'need attention'}, firing first
                </>
              )}
              {list.previous ? '. Showing the previous filter' : ''}.
            </p>
            <div className="vz-table-wrap">
              <table className="vz-table" data-fold="wide" role="table">
                <thead>
                  <tr role="row">
                    <th role="columnheader" className="vz-label">
                      Monitor
                    </th>
                    <th role="columnheader" className="vz-label" data-priority="1">
                      State
                    </th>
                    <th role="columnheader" className="vz-label">
                      Value
                    </th>
                    <th role="columnheader" className="vz-label">
                      Threshold
                    </th>
                    <th role="columnheader" className="vz-label">
                      Owner
                    </th>
                    <th role="columnheader" className="vz-label">
                      Notifies
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((m) => (
                    <Row key={m.id} m={m} now={now} onOpen={onOpen} />
                  ))}
                </tbody>
              </table>
            </div>
            <details className="vz-details" data-testid="monitors-text" onToggle={(e) => setTextOpen((e.target as HTMLDetailsElement).open)}>
              <summary>Text form</summary>
              {textOpen && (
                <pre className="vz-query code-scroll is-prose" tabIndex={0} aria-label="Text form of the monitors" data-testid="monitors-digest">
                  {listText(rows, filter, data.total, now)}
                </pre>
              )}
            </details>
          </>
        ) : null}
      </section>
    </div>
  )
}

function Row({ m, now, onOpen }: { m: Monitor; now: number; onOpen?: (id: string) => void }) {
  return (
    <tr role="row" data-testid="monitor-row" data-monitor={m.id} data-state={m.state}>
      <td role="cell" data-key="">
        <Link
          to="/monitors"
          search={{ id: m.id }}
          className="vz-link"
          data-testid={`open-${m.id}`}
          onClick={(e) => {
            // A plain press opens it here, at once, and the address follows (M-B1); a press that opens another tab or window leaves this page as it is.
            if (!onOpen || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
            e.preventDefault()
            onOpen(m.id)
          }}
        >
          {m.name}
        </Link>
      </td>
      <td role="cell" data-label="State" data-priority="1" className="cell-wrap" data-testid="monitor-state">
        <Status words={stateWords(m, now)} />
      </td>
      <td role="cell" data-label="Value" className="vz-num">
        {m.state === 'no_data' ? 'no data' : m.state === 'error' || m.value === null ? '–' : valueWords(m.value, m)}
      </td>
      <td role="cell" data-label="Threshold" className="vz-num">
        {thresholdWords(m) ?? 'in the query'}
      </td>
      <td role="cell" data-label="Owner">
        {m.owner || 'nobody'}
      </td>
      <td role="cell" data-label="Notifies" className="cell-wrap">
        {receiverWords(m)}
      </td>
    </tr>
  )
}
