import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { substitute } from '../../../dashboard/src/index.ts'
import { errorKind, isLimited, whyNotRead } from '../api/errors'
import type { DashboardDocument, DashboardList, DashboardSummary } from '../api/types'
import { CopyButton } from '../explore/CopyButton'
import { RangeControls, TimeRangeField } from '../explore/TimeRangeField'
import { useWaiting } from '../explore/waiting'
import { useConnection } from '../lib/connection'
import { useReadAgain } from '../lib/readAgain'
import type { QueryWindow } from '../lib/step'
import type { TimeSpec } from '../lib/time'
import { momentText } from '../lib/timeInput'
import { ReadFailure, serverWords } from '../shared/Failure'
import { behindFor, NotUpdated, OldDataBanner } from '../shared/Freshness'
import { useHasEarlier } from '../shared/earlier'
import { useReadingOf } from '../shared/held'
import { useRead } from '../shared/useRead'
import { Stopped, WaitingLine } from '../shared/Waiting'
import { useCommands } from '../shell/commands'
import { useSession } from '../shell/session'
import { actorWords, agentOf, AgentBy, DashboardsListPage, listKey, PAGE } from './DashboardsListPage'
import { AgainIn, useAskAgain } from '../shell/Limited'
import { RecordingRefusal } from '../shell/RecordingRefusal'
import { DashboardColours } from './colours'
import { builtinsFor, dashboardText, digestOf, labelValuesOf, parseDashboardsSearch, rangeOf, rangeWords, readSpec, refreshEvery, resolveFor, sectionsOf, variablesOf, windowOf, type Dashboard, type DashboardsSearch, type ResolvedDashboard, type Variable } from './model'
import { earlierWords, PanelView, usePanelBehind, viewName } from './PanelView'
import { DashboardStore, isBehind, isKept, NotSent, type PanelState, type Question } from './store'
import { LimitedBanner, LoadSummaryText } from './LoadSummary'
import { panelSentences, type AgentName } from './textForm'
import { isFrozen, now as clockNow, recordingStart } from '../lib/clock'
import { useClockSet } from '../lib/deviceClock'

const route = getRouteApi('/dashboards')

/** `/dashboards`: the list, or the dashboard the address names with `id`. */
export function DashboardsPage() {
  const raw = route.useSearch()
  const search = useMemo(() => parseDashboardsSearch(raw as Record<string, unknown>), [raw])
  // A dashboard's page is made anew for another dashboard: nothing of one is ever shown as another's.
  return search.id ? <DashboardPage key={search.id} id={search.id} search={search} /> : <DashboardsListPage search={search} />
}

/** How often the dashboard itself, its panels and queries, is read again, in ms: it changes when somebody saves it. */
const DOCUMENT_EVERY_MS = 5 * 60_000

/** The variable values as one key, whatever order the address gives them in. */
const keyOfVariables = (values: Record<string, string>) => JSON.stringify(Object.entries(values).sort(([a], [b]) => (a < b ? -1 : 1)))
/** What one load asks: the same key twice is one load (the press sends it; the address that follows does not send it again). */
const loadKey = (revision: string, from: TimeSpec, to: TimeSpec, variables: string, runId: number, w: QueryWindow) => JSON.stringify([revision, from, to, variables, runId, w.start, w.end, w.step])

const questionOf = (revision: string, from: TimeSpec, to: TimeSpec, variables: string): Question => ({ revision, range: `${from} ${to}`, values: variables })
/** Whether two windows ask the same queries: the rate window, the interval and the range written into them are the same. */
const sameQueries = (a: QueryWindow, b: QueryWindow) => JSON.stringify(builtinsFor(a)) === JSON.stringify(builtinsFor(b))

/** Runs `fn` in a task after the next frame is drawn: what was rendered before it is on screen first. */
function afterFrame(fn: () => void): void {
  requestAnimationFrame(() => setTimeout(fn, 0))
}

/** The dashboard's name and intent as a list already in this tab has them, to show before its own answer arrives. */
function cachedSummary(lists: [unknown, DashboardList | undefined][], id: string): DashboardSummary | null {
  for (const [, list] of lists) {
    const hit = list?.items.find((d) => d.id === id)
    if (hit) return hit
  }
  return null
}

function DashboardPage({ id, search }: { id: string; search: DashboardsSearch }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { client, connectionId, signOut } = useSession()

  const doc = useRead<DashboardDocument>({ key: ['dashboard', connectionId, id], read: (opts) => client.dashboard(id, opts), every: DOCUMENT_EVERY_MS })
  // A recording refused this dashboard: how many it holds, for the sentence that says so (the list's own query, shared).
  const refused = !!doc.error && !doc.data && errorKind(doc.error) === 'recording'
  const recordedList = useQuery<DashboardList, Error>({ queryKey: listKey(connectionId, '', ''), queryFn: ({ signal }) => client.dashboards({ limit: PAGE }, { signal }), enabled: refused, staleTime: 30_000 })
  const known = useMemo(() => doc.data?.dashboard ?? cachedSummary(queryClient.getQueriesData<DashboardList>({ queryKey: ['dashboards', connectionId] }), id), [doc.data, queryClient, connectionId, id])
  const written = doc.data?.spec
  const read = useMemo(() => (written === undefined ? null : readSpec(written)), [written])
  const spec: Dashboard | null = read?.ok ? read.spec : null
  const title = spec?.metadata.title ?? known?.name ?? null
  const intent = spec?.metadata.intent ?? known?.intent ?? null
  // An agent wrote this revision and no person has saved over it: its words say so where they are read (D-B1).
  const agent: AgentName = known ? agentOf(known.lastChangedBy) : null

  useEffect(() => {
    document.title = title ? `${title} · Dashboards · viz` : 'Dashboards · viz'
  }, [title])

  // ---- what is asked: the range (the address's, else the spec's own), the variable values, and when.
  const { from, to } = rangeOf(spec, search)
  const variables = useMemo(() => variablesOf(search), [search])
  const variablesKey = keyOfVariables(variables)
  const [runId, setRunId] = useState(0)
  useClockSet(() => setRunId((n) => n + 1))
  const revision = doc.data?.revision ?? ''
  const window_ = useMemo<QueryWindow | null>(
    () => (spec ? windowOf(from, to, clockNow() / 1000) : null),
    // runId re-resolves "now" for a relative range; the variables and the revision do too, so a panel's data and the range it states are one moment's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [spec, from, to, runId, variablesKey, revision],
  )
  const resolved = useMemo<ResolvedDashboard | null>(() => (spec ? resolveFor(spec, variables, window_) : null), [spec, variables, window_])

  // ---- the panels' data: one store for this page, emptied of its requests when the page is left.
  const store = useMemo(() => new DashboardStore(client), [client])
  const colours = useMemo(() => new DashboardColours(id), [id])
  useEffect(() => () => store.dispose(), [store])
  useEffect(() => {
    if (resolved && window_) store.load(resolved, window_, questionOf(revision, from, to, variablesKey), loadKey(revision, from, to, variablesKey, runId, window_))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, resolved, window_])
  const summary = useSyncExternalStore(
    (fn) => store.subscribeSummary(fn),
    () => store.summary(),
  )

  const setSearch = useCallback((patch: DashboardsSearch) => void navigate({ to: '/dashboards', search: (prev) => ({ ...prev, ...patch }), resetScroll: false }), [navigate])
  // The press's own frame says every panel waits for the new range (D-B2): the store marks them in the press's task, and the
  // address, the resolution and the requests follow once that frame is drawn. Changed in the same task, the router's change and
  // the page's resolution of the spec held that frame back by 100 to 150 ms (measured here).
  // After that frame, the requests are sent first, from the range pressed, and the address follows; the page's own load for the
  // new address is then the same load (`loadKey`) and sends nothing again.
  const askFor = useCallback(
    (f: TimeSpec, t: TimeSpec, values: Record<string, string>) => {
      if (!spec) return
      const w = windowOf(f, t, clockNow() / 1000)
      const vk = keyOfVariables(values)
      if (w) store.load(resolveFor(spec, values, w), w, questionOf(revision, f, t, vk), loadKey(revision, f, t, vk, runId, w))
    },
    [spec, store, revision, runId],
  )
  const onRange = useCallback(
    (f: TimeSpec, t: TimeSpec) => {
      if (f === from && t === to) return setSearch({ from: f, to: t })
      store.expect('range')
      afterFrame(() => {
        askFor(f, t, variables)
        setSearch({ from: f, to: t })
      })
    },
    [setSearch, store, from, to, askFor, variables],
  )
  const askDocument = doc.ask
  // A second press while the panels are being asked is ignored: the button is busy (States).
  const refresh = useCallback(() => {
    if (store.summary().waiting > 0) return
    askDocument()
    setRunId((n) => n + 1)
  }, [store, askDocument])
  // What the page reads by itself is the same question a moment later: nothing of the page is asked to render, only the panels that change.
  const unreadable = doc.error !== null && behindFor(doc.error) !== 'time'
  const every = spec && window_ && !unreadable ? refreshEvery(spec.time?.refresh, to, window_.step) : null
  const readAgain = useCallback(() => {
    const w = spec && every !== null ? windowOf(from, to, clockNow() / 1000) : null
    // A range that has ended: only what had no answer.
    if (!spec || !window_ || !w) return store.again()
    store.again(w, sameQueries(w, window_) ? undefined : resolveFor(spec, variables, w))
  }, [store, spec, every, from, to, window_, variables])
  const [form, setForm] = useState<'panels' | 'text'>('panels')
  const onSignIn = useCallback(() => signOut('refused'), [signOut])
  // The key is refused, so no panel can be read again: said once, above them.
  const refusal = summary.behind?.find((r) => r.kind === 'auth' || r.kind === 'scope')
  // Nothing here is read again until somebody does something else first: the page offers no reading, as a monitor's does not.
  const past = !!refusal || unreadable

  useCommands(
    'dashboard',
    [
      // A recording has nothing newer to show: no Refresh, as on the monitor page.
      ...(isFrozen() || past ? [] : [{ id: 'd-refresh', group: 'View' as const, title: 'Refresh this dashboard', keywords: 'reload run again now', run: refresh }]),
      { id: 'd-text', group: 'View', title: 'Switch between the panels and the text form', keywords: 'digest accessible agent', run: () => setForm((f) => (f === 'panels' ? 'text' : 'panels')) },
      { id: 'd-list', group: 'Navigation', title: 'Go to the list of dashboards', run: () => void navigate({ to: '/dashboards', search: {} }) },
    ],
    past ? 'past' : 'static',
  )

  const sections = useMemo(() => (resolved ? sectionsOf(resolved.layout) : []), [resolved])
  // The colour map is given in page order, whichever panel answers first (D-M4): the timeseries panels in reading order.
  useMemo(() => {
    if (resolved) colours.setOrder(sections.flatMap((x) => x.items).filter((p) => resolved.panels[p.panel]?.kind === 'timeseries').map((p) => viewName(resolved, p.panel)))
  }, [colours, resolved, sections])
  const wait = useWaiting(doc.waiting && !doc.data)
  const now = clockNow()
  const loading = summary.waiting > 0
  useHasEarlier(!!doc.data)
  // Nothing is read: the time the range's "now" was stands still with the figures.
  const { told } = useConnection()
  const heldAt = told === 'banner' && store.latest() > 0 ? store.latest() : null
  const rangeNow = window_ ? rangeWords(window_.start, window_.end, now) : ''
  // On a recording, a range wholly before it: said once, by the range's line and the facts line, not by each panel.
  const held = isFrozen() ? recordingStart() : null
  const before = held !== null && !!window_ && window_.end <= held / 1000 + 0.5

  const toList = (
    <Link to="/dashboards" search={{}} className="vz-link" data-testid="to-list">
      See every dashboard
    </Link>
  )
  // ---- the dashboard itself could not be read, or somebody ended the wait for it
  if (!doc.data && (doc.error || doc.cancelled)) {
    return (
      <div className="vz-page" data-testid="dashboard-page">
        <header className="vz-page-head">
          <div>
            <h1 className="vz-page-title">{title ?? 'Dashboard'}</h1>
          </div>
        </header>
        {refused ? (
          <RecordingRefusal error={doc.error} what="dashboard" count={recordedList.data?.total ?? null} testId="dashboard-refused">
            {toList}
          </RecordingRefusal>
        ) : doc.error ? (
          <ReadFailure error={doc.error} what="dashboard" asking={doc.waiting} onAgain={doc.ask} testId="dashboard-error">
            {toList}
          </ReadFailure>
        ) : (
          <Stopped onAgain={doc.ask} />
        )}
      </div>
    )
  }

  return (
    <div className="vz-page" data-testid="dashboard-page" data-dashboard={id}>
      {/* What you see is its figures: from when they were read, not from when the dashboard itself was. */}
      <OldDataBanner error={doc.error} at={store.latest() || doc.at} what="dashboard">
        {toList}
      </OldDataBanner>
      {refusal && !unreadable && <OldDataBanner error={refusal.error} at={refusal.since} what="metrics" />}
      <header className="vz-page-head">
        <div className={agent ? 'vz-agent' : undefined} data-testid="dashboard-words">
          {agent && <AgentBy name={agent} what="dashboard" />}
          {/* While the dashboard is asked for, the head keeps its final shape (PageHeader): its kind as the title and two lines of intent waiting; an intent takes at least two lines, so one arriving moves nothing below it (review m1). */}
          <h1 className="vz-page-title" data-testid="dashboard-title">
            {title ?? 'Dashboard'}
          </h1>
          <p className="vz-page-sub" data-lines="2" data-waiting={intent === null ? '' : undefined} data-testid="dashboard-intent">
            {intent}
          </p>
        </div>
        <div className="vz-controls">
          <div className="vz-segmented" role="group" aria-label="Show the dashboard as">
            <button aria-pressed={form === 'panels'} onClick={() => setForm('panels')} data-testid="form-panels">
              Panels
            </button>
            <button aria-pressed={form === 'text'} onClick={() => setForm('text')} data-testid="form-text">
              Text
            </button>
          </div>
          {isFrozen() || past ? null : (
            <button className="vz-button" onClick={refresh} aria-busy={loading} data-testid="refresh">
              Refresh
            </button>
          )}
        </div>
      </header>

      {read && !read.ok ? (
        <div className="vz-empty" role="alert" data-testid="dashboard-invalid">
          <p className="vz-empty-title">
            <span className="vz-mark" data-state="critical" />
            This dashboard is not a valid viz.dashboard/v1
          </p>
          <p>The API returned a spec the dashboard model refuses, so nothing of it is drawn. The first problems:</p>
          <ul className="vz-text">
            {read.errors.slice(0, 3).map((e) => (
              <li key={e.path + e.code}>
                <span className="vz-code">{e.path || '/'}</span> {e.message}
              </li>
            ))}
          </ul>
        </div>
      ) : !spec || !resolved ? (
        // Waiting for the dashboard's spec: nothing under 400 ms, then what is being waited for.
        <section className="vz-panel-body" aria-busy="true" data-testid="dashboard-waiting">
          <WaitingLine wait={wait} words="Loading the dashboard." onCancel={doc.cancel} focusAfter="[data-testid=try-again]" />
        </section>
      ) : (
        <>
          <ReadsAgain store={store} every={every} read={readAgain} />
          <p className="vz-secondary facts" data-size="sm" data-testid="dashboard-facts">
            {doc.data ? (
              <>
                Changed <ChangedAt iso={doc.data.dashboard.lastChangedAt} now={now} /> by {actorWords(doc.data.dashboard.lastChangedBy)}. Revision <span className="vz-qty">{doc.data.number}</span>
                {/* Whether there is a newer one could not be asked: which one this is stays true, when it was the newest is said. */}
                {doc.error && !unreadable ? (
                  <>
                    , as of <span className="vz-qty">{momentText(Math.floor(doc.at / 60_000) * 60, now)}</span>
                  </>
                ) : null}
                .{' '}
              </>
            ) : null}
            <LoadSummaryText summary={summary} before={before} />
          </p>
          {summary.limited && <LimitedBanner limited={summary.limited} />}

          {past ? (
            // What was chosen is still what the figures are of; each says its own range.
            Object.keys(resolved.variables).length > 0 && <p className="vz-secondary" data-testid="variables-said">{variableWords(resolved)}</p>
          ) : (
          <div className="vz-stack">
            <RangeControls from={from} to={to} onChange={onRange} shown={null} />
            <div className="vz-dashboard">
              <div className="vz-grid">
                <TimeRangeField from={from} to={to} onChange={onRange} heldAt={heldAt} />
                {Object.entries(spec.variables ?? {}).map(([name, def]) => (
                  <VariableField key={name} name={name} def={def} resolved={resolved} from={from} to={to} store={store} onChange={(value) => {
                      if (value === (variables[name] ?? '')) return setSearch({ [`var.${name}`]: value } as DashboardsSearch)
                      store.expect('values')
                      afterFrame(() => {
                        askFor(from, to, { ...variables, [name]: value })
                        setSearch({ [`var.${name}`]: value } as DashboardsSearch)
                      })
                    }} />
                ))}
              </div>
            </div>
          </div>
          )}

          {resolved.issues.length > 0 && (
            <div role="status" className="vz-banner" data-testid="dashboard-issues">
              <span className="vz-mark" data-state="warn" />
              <p>
                {resolved.issues
                  .slice(0, 2)
                  .map((i) => i.message)
                  .join(' ')}
                {resolved.issues.length > 2 ? ` And ${resolved.issues.length - 2} more.` : ''}
              </p>
            </div>
          )}

          {!window_ ? (
            // What is wrong with it stands at the time fields.
            <div className="vz-empty" role="status" data-testid="empty-range">
              <p className="vz-empty-title">This time range ends before it starts</p>
              <p>Set another range above to see the panels.</p>
            </div>
          ) : form === 'text' ? (
            <DashboardText resolved={resolved} store={store} agent={agent} live={every !== null} facts={doc.data ? `Changed ${changedWords(doc.data.dashboard.lastChangedAt, now)} by ${actorWords(doc.data.dashboard.lastChangedBy)}. Revision ${doc.data.number}.` : null} />
          ) : (
            <div className="vz-dashboard" data-testid="dashboard-panels">
              <div className="vz-sections">
                {sections.map((s, i) => (
                  <section className="vz-section" key={i} aria-labelledby={s.title ? `row-${i}` : undefined} aria-label={s.title ? undefined : `Row ${i + 1}`}>
                    {s.title && (
                      <h2 className="vz-section-title" id={`row-${i}`}>
                        {s.title}
                      </h2>
                    )}
                    <div className="vz-grid">
                      {s.items.map((p) => (
                        <PanelView key={p.panel} id={p.panel} span={p.span} resolved={resolved} store={store} from={from} to={to} level={s.title ? 3 : 2} onSignIn={onSignIn} agent={agent} colours={colours} rangeNow={rangeNow} live={every !== null} />
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** When the dashboard was last changed, in the page's words (the text form says what the head says: review round 4, n-d3). */
function changedWords(iso: string, now: number): string {
  const at = Date.parse(iso)
  return Number.isFinite(at) ? momentText(Math.floor(at / 60_000) * 60, now) : 'at an unknown time'
}

function ChangedAt({ iso, now }: { iso: string; now: number }) {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return <>at an unknown time</>
  return (
    <time className="vz-qty" dateTime={iso}>
      {momentText(Math.floor(at / 60_000) * 60, now)}
    </time>
  )
}

/** Reads the panels again by itself (lib/readAgain.ts). A component of its own, so that a read that begins or ends renders nothing of the page. */
function ReadsAgain({ store, every, read }: { store: DashboardStore; every: number | null; read: () => void }) {
  const turn = useSyncExternalStore(
    (fn) => store.subscribeReading(fn),
    () => store.reading(),
  )
  // Not before the first load has ended.
  useReadAgain(() => store.whenAtRest(read), turn.reading, { every: turn.endedAt ? every : null, endedAt: turn.endedAt, error: turn.error })
  return null
}

/** The values the dashboard's variables have, as a sentence. */
const variableWords = (resolved: ResolvedDashboard): string =>
  `Variables: ${Object.entries(resolved.variables)
    .map(([k, v]) => `${k} ${v.all ? 'all' : v.values.join(' or ')}`)
    .join(', ')}.`

/** What an agent is told of why figures are old. Without an answer there are no words of the server's. */
const whyWords = (error: unknown): string => serverWords(error) || whyNotRead(error)

/** Why a panel has no figures for what the page asks, as the text form says it. */
function withoutWords({ waiting, halted, error }: PanelState): string {
  if (halted) return 'Stopped before it finished.'
  if (waiting || error === null) return 'Loading.'
  if (isLimited(error)) return 'Not answered yet: it is asked again with the others, as the line above says.'
  return error instanceof NotSent ? `Its query was not sent. ${error.message}` : errorKind(error) === 'recording' ? 'This recording has no answer for it.' : `Its query failed: ${whyNotRead(error)}.`
}

/**
 * The whole dashboard as text (D-M1): every panel's own text form, in the page's order, as
 * sentences wrapped at the measure, in the page's units and dates. What "Copy for an agent" copies
 * is the model's compact digest instead, and in it too every panel that has no figures is named.
 */
function DashboardText({ resolved, store, agent, live, facts }: { resolved: ResolvedDashboard; store: DashboardStore; agent: AgentName; live: boolean; facts: string | null }) {
  const digest = () => {
    const digests: ReturnType<typeof digestOf>[] = []
    const without: { id: string; why: string }[] = []
    let w: QueryWindow | null = null
    for (const id of resolved.order) {
      const s = store.get(id)
      if (s.result && (s.stale === null || isKept(s))) {
        digests.push(digestOf(s.result.resolved, id, s.result.data, s.result.window))
        w = s.result.window
        if (isKept(s)) without.push({ id, why: `these figures answer the previous ${s.stale}, from ${new Date(s.result.receivedAt).toISOString().slice(0, 19)}Z: what is asked now had no answer (${whyWords(s.error)})` })
        else if (isBehind(s)) without.push({ id, why: `these figures are from ${new Date(s.result.receivedAt).toISOString().slice(0, 19)}Z and could not be read again since: ${s.halted ? 'no answer within 60 s' : whyWords(s.error)}` })
      } else without.push({ id, why: isLimited(s.error) ? 'not answered yet' : s.error && !(s.error instanceof NotSent) ? `its query failed (${whyWords(s.error)})` : withoutWords(s).replace(/\.$/, '').toLowerCase() })
    }
    return dashboardText(resolved, digests, w, without)
  }
  return (
    <section className="vz-stack" data-testid="dashboard-text" aria-label="Text form of the dashboard">
      <div className="vz-text-form" data-testid="dashboard-sentences">
        <ul>
          <li className={agent ? 'vz-agent' : undefined}>
            {agent ? 'Agent: ' : ''}
            {resolved.metadata.title}. {resolved.metadata.intent}
            {agent ? ' Not verified.' : ''}
          </li>
          {facts && <li>{facts}</li>}
          {Object.keys(resolved.variables).length > 0 && <li>{variableWords(resolved)}</li>}
        </ul>
      </div>
      {resolved.order.map((id) => (
        <PanelText key={id} id={id} resolved={resolved} store={store} agent={agent} live={live} />
      ))}
      <div className="vz-controls">
        <CopyButton text={digest} label="Copy for an agent" />
      </div>
    </section>
  )
}

/** One panel in sentences, written again when its answer is a newer one; while somebody has text of it selected, that waits. */
const PanelText = memo(function PanelText({ id, resolved, store, agent, live }: { id: string; resolved: ResolvedDashboard; store: DashboardStore; agent: AgentName; live: boolean }) {
  const state = useSyncExternalStore(
    (fn) => store.subscribe(id, fn),
    () => store.get(id),
  )
  const { behind, why } = usePanelBehind(state, live)
  const ref = useRef<HTMLElement>(null)
  const reading = useReadingOf(ref)
  useEffect(() => store.readBy(id, reading), [store, id, reading])
  const title = resolved.panels[id]!.title
  const shown = state.stale === null || isKept(state) ? state.result : null
  const lines = useMemo(() => {
    if (!shown) return null
    const all = panelSentences(shown.resolved, id, digestOf(shown.resolved, id, shown.data, shown.window, 100_000), shown.window, clockNow(), agent)
    // The first sentence begins with the title, which is the heading here.
    return [all[0]!.slice(title.length + 2) || all[0]!, ...all.slice(1)]
  }, [shown, id, agent, title])
  return (
    <section ref={ref} className="vz-section" aria-labelledby={`text-${id}`} data-testid="dashboard-text-panel" data-panel={id}>
      <h2 className="vz-section-title" id={`text-${id}`}>
        {title}
      </h2>
      <div className="vz-text-form">
        <ul>
          {shown && behind && (
            <li>
              <NotUpdated since={shown.receivedAt} why={why} />
            </li>
          )}
          {shown && state.stale && <li>{earlierWords(state.stale, shown, clockNow())}.</li>}
          {(lines ?? [withoutWords(state)]).map((l, i) => (
            <li key={i} className={l.startsWith('Agent') ? 'vz-agent' : undefined}>
              {l}
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
})

const ALL = '*'

/** How often the values of a variable are listed again, in ms: a service that is new is among them within the hour. */
const VALUES_EVERY_MS = 3_600_000
/** The choice of several values an address or the dashboard names, in a list that lets one be chosen. */
const SEVERAL = '\u0000several'

/**
 * One variable as a control. An enum's values are the spec's; a query variable's are asked of
 * the API (through the page's six-request limit) in the window on screen. Several values at
 * once cannot be chosen here, one value or all; when the dashboard or a link names several, each
 * is shown as chosen.
 */
function VariableField({ name, def, resolved, from, to, store, onChange }: { name: string; def: Variable; resolved: ResolvedDashboard; from: TimeSpec; to: TimeSpec; store: DashboardStore; onChange: (value: string) => void }) {
  const { client, connectionId } = useSession()
  const bound = resolved.variables[name]
  const chosen = bound?.all ? [ALL] : (bound?.values ?? [])
  const label = def.label ?? name
  const id = `var-${name}`

  // A query variable's own expression, with the other variables written into it by the model.
  const lookup = useMemo(() => {
    if (def.kind !== 'query') return null
    const sub = substitute(def.query.expr, (n) => (resolved.variables[n] ? { values: resolved.variables[n]!.values, all: resolved.variables[n]!.all } : undefined), def.query.lang)
    return sub.errors.length ? null : labelValuesOf(sub.expr)
  }, [def, resolved.variables])
  const asked = useRead<string[]>({
    key: ['dashboard-variable', connectionId, resolved.metadata.id, name, lookup?.label, lookup?.match, from, to],
    enabled: def.kind === 'query' && lookup !== null && windowOf(from, to, clockNow() / 1000) !== null,
    keepPrevious: true,
    every: to.startsWith('now') ? VALUES_EVERY_MS : null,
    read: ({ signal, within }) => {
      // Whole hours: the API answers the same for every page that asks within one.
      const w = windowOf(from, to, clockNow() / 1000)!
      const range = { start: Math.floor(w.start / 3600) * 3600, end: Math.ceil(w.end / 3600) * 3600 }
      return store.limiter.run((s) => client.labelValues(lookup!.label, { ...(lookup!.match ? { match: [lookup!.match] } : {}), ...range }, { signal: s, within }), signal)
    },
  })
  const againAt = useAskAgain(asked.error, asked.ask)

  if (def.kind === 'text')
    return (
      <div className="vz-field" data-span="3" data-testid={`variable-${name}`}>
        <span className="vz-label">{label}</span>
        <span className="vz-qty">{chosen.join(', ') || 'empty'}</span>
      </div>
    )

  const all = def.kind === 'query' || (def.kind === 'enum' && def.includeAll === true)
  const listed = def.kind === 'query' ? (asked.data ?? []) : def.values
  // The values in use are always among the options, also before a query variable's values arrive.
  const options = [...chosen.filter((v) => v !== ALL && v !== '' && !listed.includes(v)), ...listed]
  const unread = def.kind === 'query' && lookup === null
  const failed = asked.error !== null && !asked.data
  // A choice among a few fixed values is a segmented control; a list whose length is the data's is a select (Field).
  if (def.kind !== 'query' && options.length + (all ? 1 : 0) <= 6)
    return (
      <div className="vz-field" data-span="3" data-testid={`variable-${name}`}>
        <span className="vz-label" id={id}>
          {label}
        </span>
        <div className="vz-segmented" role="group" aria-labelledby={id}>
          {all && (
            <button aria-pressed={chosen.includes(ALL)} onClick={() => onChange(ALL)} data-value={ALL}>
              All
            </button>
          )}
          {options.map((v) => (
            <button key={v} aria-pressed={chosen.includes(v)} onClick={() => onChange(v)} data-value={v}>
              {v}
            </button>
          ))}
        </div>
      </div>
    )
  return (
    <div className="vz-field" data-span="3" data-testid={`variable-${name}`}>
      <label className="vz-label" htmlFor={id}>
        {label}
      </label>
      <select id={id} className="vz-select" value={chosen.length > 1 ? SEVERAL : (chosen[0] ?? '')} onChange={(e) => e.target.value !== SEVERAL && onChange(e.target.value)} aria-busy={asked.waiting} aria-describedby={unread || failed ? `${id}-help` : undefined}>
        {chosen.length > 1 && <option value={SEVERAL}>{chosen.join(', ')}</option>}
        {all && <option value={ALL}>All</option>}
        {options.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>
      {(unread || failed) && (
        <span className="vz-help" id={`${id}-help`} data-testid={`variable-${name}-help`}>
          {unread ? (
            'viz cannot list the other values yet.'
          ) : againAt !== null ? (
            <>
              The other values are asked for again <AgainIn retryAt={againAt} />.
            </>
          ) : (
            `The other values did not load: ${whyNotRead(asked.error)}.`
          )}
        </span>
      )}
    </div>
  )
}
