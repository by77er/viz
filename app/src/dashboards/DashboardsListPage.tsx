import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { errorKind } from '../api/errors'
import type { Actor, DashboardList, DashboardSummary } from '../api/types'
import { formatAge, useWaiting } from '../explore/waiting'
import { ReadFailure } from '../shared/Failure'
import { useHasEarlier } from '../shared/earlier'
import { Freshness, OldDataBanner, StaysBecause } from '../shared/Freshness'
import { useRead } from '../shared/useRead'
import { Stopped, StoppedLine, WaitingLine } from '../shared/Waiting'
import { useSession } from '../shell/session'
import { RecordingRefusal } from '../shell/RecordingRefusal'
import type { DashboardsSearch } from './model'
import { isFrozen, now as clockNow } from '../lib/clock'

/** How long after the last keystroke the list is asked for again, in ms. A wait, not a motion. */
const SEARCH_DELAY = 250
/** The most dashboards one request returns (control's limit). */
export const PAGE = 200

/** The key of the list as the query cache holds it; the dashboard page reads a name from it before its own answer arrives. */
export const listKey = (connectionId: string, q: string, tag: string) => ['dashboards', connectionId, q, tag] as const

/** Who changed something, as the list says it: the name, and that it was an agent when it was one (Words: an agent's work says so). */
export function actorWords(by: Actor): string {
  const name = by.name ?? by.subject
  return by.kind === 'agent' ? `${name} (agent)` : name
}

/** The agent that made the dashboard's current revision, when it was an agent: until a person saves over it, its words are the agent's (D-B1). */
export function agentOf(by: Actor): string | null {
  return by.kind === 'agent' ? (by.name ?? by.subject) : null
}

/**
 * The provenance line of something an agent wrote, as Claim writes it (`vz-claim-by`): who wrote
 * it, then "Not verified" with the unknown dash. It stands first inside the agent's rule
 * (`vz-agent`) that marks the words it covers.
 */
export function AgentBy({ name, what }: { name: string; what: string }) {
  return (
    <p className="vz-claim-by" data-testid="agent-by">
      <span>
        Agent's {what}, written by {name}
      </span>{' '}
      <span className="vz-status">Not verified</span>
    </p>
  )
}

/** "24 Nov 16:12" or "14 min ago", for a time the API gave as ISO text. */
export function changedWords(iso: string, nowMs: number): { n: string; rest: string } | null {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return null
  // To the minute: a change is not read to the second.
  return formatAge(Math.max(0, (nowMs - at) / 1000), Math.floor(at / 60_000) * 60, nowMs)
}

export function DashboardsListPage({ search }: { search: DashboardsSearch }) {
  const navigate = useNavigate()
  const { client, connectionId } = useSession()
  const q = search.q ?? ''
  const tag = search.tag ?? ''

  useEffect(() => {
    document.title = 'Dashboards · viz'
  }, [])

  const list = useRead<DashboardList>({ key: listKey(connectionId, q, tag), read: (opts) => client.dashboards({ q, tag, limit: PAGE }, opts), keepPrevious: true })
  // The tags to choose from are those of every dashboard, not of the ones the search left.
  const all = useRead<DashboardList>({ key: listKey(connectionId, '', ''), read: (opts) => client.dashboards({ limit: PAGE }, opts) })
  const tags = useMemo(() => [...new Set((all.data?.items ?? []).flatMap((d) => d.tags))].sort(), [all.data])

  // ---- the search field: typed here, asked for a moment after the last keystroke.
  const [typed, setTyped] = useState(q)
  const sent = useRef(q)
  useEffect(() => {
    // The address changed elsewhere (Back, a link): the field follows it.
    if (q !== sent.current) {
      sent.current = q
      setTyped(q)
    }
  }, [q])
  useEffect(() => {
    const next = typed.trim()
    if (next === sent.current) return
    const timer = setTimeout(() => {
      sent.current = next
      void navigate({ to: '/dashboards', search: (prev) => ({ ...prev, q: next || undefined }), replace: true })
    }, SEARCH_DELAY)
    return () => clearTimeout(timer)
  }, [typed, navigate])
  const setTag = (next: string) => void navigate({ to: '/dashboards', search: (prev) => ({ ...prev, tag: next || undefined }), replace: true })
  const clear = () => {
    sent.current = ''
    setTyped('')
    void navigate({ to: '/dashboards', search: {}, replace: true })
  }

  const { data, error, waiting } = list
  useHasEarlier(!!data)
  // While the rows of another search are on screen, what is said of them is said of that one.
  const [listedQ = '', listedTag = ''] = list.of.slice(2) as [string?, string?]
  const wait = useWaiting(waiting)
  const filtered = listedQ !== '' || listedTag !== ''
  // Every dashboard is here: in order of name. Some are not: in the API's order (by id), and the caption says so.
  const whole = !!data && data.items.length === data.total
  const rows = useMemo(() => (data ? (data.items.length === data.total ? [...data.items].sort((a, b) => a.name.localeCompare(b.name, 'en')) : data.items) : []), [data])
  const now = clockNow()
  const forbidden = !data && error !== null && errorKind(error) === 'scope'
  const firstRun = !!data && data.total === 0 && !filtered && !list.previous
  // A recording is never read again: when it was read is the notice's instant, so the head does not say it.
  const recorded = isFrozen()
  const subLines = recorded ? undefined : '2'

  return (
    <div className="vz-page" data-testid="dashboards-list">
      {data && <OldDataBanner error={error} at={list.at} what="dashboards" />}
      <header className="vz-page-head">
        <div>
          <h1 className="vz-page-title">Dashboards</h1>
          {/* As on Monitors (PageHeader, "List pages"): how many dashboards the tenant has and when the list was read, one line each, kept from the first frame; waiting while it is first asked for, not drawn in a first run or an error. */}
          {data && all.data && all.data.total > 0 ? (
            <p className="vz-page-sub" data-lines={subLines} data-testid="dashboards-sub">
              <span className="vz-qty">{all.data.total}</span> {all.data.total === 1 ? 'dashboard' : 'dashboards'}.
              {!recorded && (
                <>
                  <br />
                  <Freshness at={list.at} error={error} />
                </>
              )}
            </p>
          ) : !error && !firstRun && !list.cancelled && !(data && all.data) ? (
            <p className="vz-page-sub" data-lines={subLines} data-waiting="" data-testid="dashboards-sub" />
          ) : null}
        </div>
      </header>

      {!forbidden && !firstRun && (
        <div className="vz-controls vz-filters" role="search" data-testid="dashboards-filters">
          <label className="vz-field">
            <span className="vz-label">Search</span>
            <input
              className="vz-input"
              size={28}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              aria-describedby="search-help"
              data-testid="dashboards-search"
            />
          </label>
          {/* Drawn in every state, so the row has its final size from the first frame (review m2); it offers a choice once there are tags to choose from. */}
          <label className="vz-field">
            <span className="vz-label">Tag</span>
            <select className="vz-select" value={tag} onChange={(e) => setTag(e.target.value)} disabled={tags.length < 2 && tag === ''} data-testid="dashboards-tag">
              <option value="">Any tag</option>
              {(tag !== '' && !tags.includes(tag) ? [...tags, tag].sort() : tags).map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <span className="vz-sr" id="search-help">
            Searches names, ids, intents, owners and tags.
          </span>
        </div>
      )}

      <section className="vz-panel-body" aria-label="Dashboards" aria-busy={waiting} data-testid="dashboards-region">
        <WaitingLine wait={wait} words="Loading dashboards." onCancel={list.cancel} focusAfter="[data-testid=try-again]" testId="list-progress" />
        {list.cancelled && data && <StoppedLine words="This is the previous search." onAgain={list.ask} />}
        {!data && error ? (
          errorKind(error) === 'recording' ? (
            <RecordingRefusal error={error} what="dashboards" testId="list-refused">
              <Link to="/dashboards" search={{}} className="vz-link" data-testid="list-refused-back">
                See every dashboard
              </Link>
            </RecordingRefusal>
          ) : (
            <ReadFailure error={error} what="dashboards" asking={waiting} onAgain={list.ask} testId="list-error" />
          )
        ) : !data && list.cancelled ? (
          <Stopped onAgain={list.ask} />
        ) : firstRun ? (
          <section className="vz-start" data-testid="list-first-run" aria-labelledby="no-dashboards">
            <h2 className="vz-section-title" id="no-dashboards">
              No dashboards yet
            </h2>
            <p>A dashboard is a set of panels over this tenant's metrics, with the question it answers written on it. Once one exists it is listed here with its owner and its last change.</p>
            <p>
              This app reads dashboards and cannot make one yet. Create one through the control API (<span className="vz-code">POST /api/v1/control/dashboards</span>, with a key that has the{' '}
              <span className="vz-code">dashboards:apply</span> scope), or have an agent propose one.
            </p>
          </section>
        ) : data && data.total === 0 ? (
          <div className="vz-empty" role="status" data-testid="list-empty">
            <p className="vz-empty-title">No dashboard matched</p>
            <p>
              Nothing has {listedQ !== '' ? <span className="vz-code">{listedQ}</span> : null}
              {listedQ !== '' ? ' in its name, id, intent, owner or tags' : ''}
              {listedQ !== '' && listedTag !== '' ? ' and ' : ''}
              {listedTag !== '' ? (
                <>
                  the tag <span className="vz-code">{listedTag}</span>
                </>
              ) : null}
              .
            </p>
            <div className="vz-controls">
              <button className="vz-button" data-size="sm" onClick={clear} data-focus-after="[data-testid=dashboards-search]" data-testid="list-clear">
                Show every dashboard
              </button>
            </div>
          </div>
        ) : data ? (
          <>
            <p className="vz-table-caption" data-testid="list-caption">
              {whole ? (
                <>
                  {/* The count is the head's (second review, N4); filtered, how many of them match. */}
                  {filtered ? (
                    <>
                      <span className="vz-qty">{rows.length}</span> of {all.data?.total ?? rows.length} dashboards match, by name
                    </>
                  ) : (
                    'By name'
                  )}
                </>
              ) : (
                <>
                  <span className="vz-qty">{rows.length}</span> of <span className="vz-qty">{data.total}</span> dashboards, the first by id. Search to narrow the list
                </>
              )}
              {list.previous ? '. Showing the previous search' : ''}.
            </p>
            {!waiting && <StaysBecause error={error} earlier={list.previous} onAgain={list.ask} focusAfter="[data-testid=dashboards-search]" />}
            <div className="vz-table-wrap">
              <table className="vz-table" data-fold="wide" role="table">
                <thead>
                  <tr role="row">
                    <th role="columnheader" className="vz-label">
                      Name
                    </th>
                    <th role="columnheader" className="vz-label">
                      Intent
                    </th>
                    <th role="columnheader" className="vz-label">
                      Tags
                    </th>
                    <th role="columnheader" className="vz-label">
                      Owner
                    </th>
                    <th role="columnheader" className="vz-label" data-priority="1">
                      Changed
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((d) => (
                    <Row key={d.id} d={d} now={now} />
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </section>
    </div>
  )
}

function Row({ d, now }: { d: DashboardSummary; now: number }) {
  const changed = changedWords(d.lastChangedAt, now)
  const agent = agentOf(d.lastChangedBy)
  return (
    <tr role="row" data-testid="dashboard-row">
      <td role="cell" data-key="">
        <Link to="/dashboards" search={{ id: d.id }} className="vz-link" data-testid={`open-${d.id}`}>
          {d.name}
        </Link>
      </td>
      <td role="cell" data-label="Intent" className="cell-wrap" data-testid="row-intent">
        {agent ? (
          <div className="vz-agent">
            Agent: {d.intent} Not verified.
          </div>
        ) : (
          d.intent
        )}
      </td>
      <td role="cell" data-label="Tags">
        {d.tags.length ? d.tags.join(', ') : 'none'}
      </td>
      <td role="cell" data-label="Owner">
        {d.owner ?? 'nobody'}
      </td>
      <td role="cell" data-label="Changed" data-priority="1" className="cell-wrap">
        {changed ? (
          <>
            {changed.n !== '' && <span className="vz-qty">{changed.n}</span>}
            {changed.rest}
            <span className="vz-phrase"> by {actorWords(d.lastChangedBy)}</span>
          </>
        ) : (
          `by ${actorWords(d.lastChangedBy)}`
        )}
      </td>
    </tr>
  )
}
