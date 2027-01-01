import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { Link } from '@tanstack/react-router'
import { errorKind, isLimited, whyNotRead } from '../api/errors'
import { Chart, toSpec } from '../charts'
import { reservedStyle } from '../charts/Chart'
import { Age, useWaiting, WAIT } from '../explore/waiting'
import { alignSeries, seriesKey, type AlignedData, type SampleColumns } from '../lib/series'
import { stepWords, type TimeSpec } from '../lib/time'
import { FailureNotice, queryFailure, serverWords, type FailureWords } from '../shared/Failure'
import { useConnection } from '../lib/connection'
import { NotUpdated, saidAbove, StaysBecause, useBehind } from '../shared/Freshness'
import { useLegendFocus, useReadingOf } from '../shared/held'
import { Stopped } from '../shared/Waiting'
import type { DashboardColours } from './colours'
import { chartUnitOf, digestOf, exploreSearch, isDrawn, queryWords, rangeWords, type PanelDigest, type ResolvedDashboard, type ResolvedPanel, type Span } from './model'
import { drawNow, drawSoon, layOutNow } from './drawSoon'
import { Note } from './Note'
import { isBehind, isBlocked, isKept, NotSent, type DashboardStore, type Earlier, type PanelResult, type PanelState } from './store'
import { RecordingRefusal } from '../shell/RecordingRefusal'
import { bucketsOf, exactFigure, formatFor, leftOutWords, panelSentences, seriesFormat, tableOf, thresholdWords, type AgentName } from './textForm'
import { now as clockNow } from '../lib/clock'

/** The series a stat panel shows as figures; the rest are in its text form, and the panel says how many. */
const STAT_FIGURES = 4
/** Rows a table panel reserves before its first answer when the spec gives no limit. */
const TABLE_ROWS = 5
const KIND_WORDS: Record<string, string> = { heatmap: 'heatmap', text: 'text note' }

/**
 * A chart is drawn in the task its answer arrives when its panel is within ten screens of the
 * window; the others wait in their reserved place (the height their chart draws) and are drawn as
 * they come near, when the page is idle, or at once in the frame that brings them into view,
 * whichever comes first (`drawSoon.ts`: D-B2 of the third design review, D-B3 of the fourth).
 */
interface Props {
  id: string
  span: Span
  /** The dashboard as it is resolved now: what the panel is while it has no answer yet. */
  resolved: ResolvedDashboard
  store: DashboardStore
  /** The dashboard's range as its address writes it: what "Open in Explore" carries. */
  from: TimeSpec
  to: TimeSpec
  /** `h2` under the page's title, `h3` under a row's heading. */
  level: 2 | 3
  onSignIn: () => void
  /** The agent that wrote the dashboard while no person has saved over it (D-B1): its words are marked as the agent's. */
  agent: AgentName
  /** The dashboard's one colour per series identity (D-M2). */
  colours: DashboardColours
  /** The range the page asks for now, as words: what the head would say of it while a later one waits. */
  rangeNow: string
  /** The page reads the panels again by itself: what they show grows old when it cannot. */
  live: boolean
}

/** Whether a panel's head, or its text, says for how long its figures have not been updated, and why, unless the page says that above. */
export function usePanelBehind(state: PanelState, live: boolean): { behind: boolean; why: string | null } {
  const { told } = useConnection()
  const unread = useBehind(state.error, live)
  const behind = state.error !== null ? unread && (isBehind(state) || isKept(state)) : isBehind(state) || (unread && !state.waiting && state.result !== null && state.stale === null)
  const kind = state.error === null ? null : errorKind(state.error)
  const why = state.halted ? 'viz did not answer within 60 s' : kind === null || kind === 'auth' || kind === 'scope' || saidAbove(state.error, told) ? null : whyNotRead(state.error)
  return { behind, why: behind ? why : null }
}

/** What a panel's head says of an answer to an earlier question. The range is named: it is what the figures are read against. */
export const earlierWords = (stale: Earlier, result: PanelResult, now: number) =>
  stale === 'range' ? `Showing ${rangeWords(result.window.start, result.window.end, now)}, the previous range` : `Showing the previous ${stale}`
/** The words of a range that follows the clock at their longest: with seconds, where a short range has them, whatever second it ends on now. */
const longestWords = ({ start, end }: PanelResult['window'], now: number) => rangeWords(start - (start % 60) + 30, end - (end % 60) + 30, now)

/**
 * One panel. Everything it says about data (its queries, range, step, age, figures and text
 * form) comes from the answer that is drawn (`state.result`), never from what the page asks now;
 * while the two differ the head says "Showing …, the previous range". An answer that could not be
 * read again stays, and the head says for how long it has not been updated.
 */
export const PanelView = memo(function PanelView({ id, span, resolved, store, from, to, level, onSignIn, agent, colours, rangeNow, live }: Props) {
  const state = useSyncExternalStore(
    (fn) => store.subscribe(id, fn),
    () => store.get(id),
  )
  const result = state.result
  // What is drawn is described by its own resolution; before any answer, by the current one.
  const shown = result?.resolved ?? resolved
  const panel = (shown.panels[id] ?? resolved.panels[id])!
  const current = resolved.panels[id]!
  const wait = useWaiting(state.waiting, state.since)
  const [textOpen, setTextOpen] = useState(false)
  const drawn = isDrawn(panel.kind)
  const titleId = `panel-${id.replace(/\./g, '-')}`
  const Heading = level === 2 ? 'h2' : 'h3'

  // The model's structured digest: every series (the text form leaves none out), computed for a figure, a table, a kind not drawn, or an open text form.
  const digest = useMemo(() => (result && (textOpen || !drawn || panel.kind !== 'timeseries') ? digestOf(result.resolved, id, result.data, result.window, 100_000) : null), [result, textOpen, drawn, panel.kind, id])
  const sentences = useMemo(() => (result && digest && textOpen ? panelSentences(result.resolved, id, digest, result.window, clockNow(), agent) : null), [result, digest, textOpen, id, agent])
  const sectionRef = useRef<HTMLElement>(null)
  const seriesCount = useMemo(() => (result ? Object.values(result.data).reduce((n, s) => n + s.length, 0) : 0), [result])
  const hasQueries = current.kind !== 'text' && current.queries.length > 0
  const empty = !!result && hasQueries && seriesCount === 0

  const blocked = isBlocked(state)
  const { behind, why } = usePanelBehind(state, live)

  // The dashboard's colours are given in page order (D-M4): a timeseries panel reports its first answer (its series, ranked as its
  // chart ranks them) or its failure when it comes, drawn or not, so the panels below it know what the panels above them hold.
  const view = viewName(resolved, id)
  const aligned = useMemo(() => (result && panel.kind === 'timeseries' && !empty ? alignedOf(result, panel) : null), [result, panel, empty])
  const query = result ? chartQuery(result, panel) : ''
  if (panel.kind === 'timeseries' && current.kind === 'timeseries') {
    if (aligned) colours.seed(view, aligned, query)
    else if (blocked || empty) colours.settle(view)
  }
  const now = clockNow()

  // What the page reads by itself waits while somebody reads this panel or looks at a part of its range: it would take that from them.
  const reading = useReadingOf(sectionRef)
  const zoomed = useRef(false)
  const onZoom = useCallback((range: unknown) => void (zoomed.current = range !== null), [])
  useEffect(() => store.readBy(id, () => zoomed.current || reading()), [store, id, reading])

  const progress = wait.shown ? (
    <div className="vz-progress" data-unmeasured="" data-testid="panel-progress">
      <div className="vz-progress-text">
        <span role="status">{current.kind !== 'text' && current.queries.length > 1 ? `Waiting for ${current.queries.length} queries.` : 'Waiting for the query.'}</span>
        <span className="vz-qty" data-running="" aria-hidden="true">
          {(wait.elapsedMs / 1000).toFixed(1)} s
        </span>
        {wait.elapsedMs >= WAIT.cancelAfter && state.waiting && (
          <button className="vz-progress-action" onClick={() => store.cancelPanel(id)} data-testid="panel-cancel" data-focus-after={`[data-panel="${CSS.escape(id)}"] [data-testid=try-again]`}>
            Cancel
          </button>
        )}
      </div>
    </div>
  ) : null

  let body: ReactNode
  if (blocked) body = <PanelFailure state={state} kind={panel.kind} onAgain={() => store.reload(id)} onSignIn={onSignIn} />
  else if (!result) body = <Reserved panel={current} view={viewName(resolved, id)} agent={agent} colours={colours} range={rangeNow} />
  else if (!drawn) body = <NotDrawn panel={panel} digest={digest} result={result} now={now} level={level} agent={agent} />
  else if (empty) body = <Empty result={result} now={now} chart={panel.kind === 'timeseries'} />
  else if (panel.kind === 'timeseries' && aligned) body = <DeferredChart id={id} result={result} panel={panel} colours={colours} place={sectionRef} aligned={aligned} query={query} onZoom={onZoom} />
  else if (panel.kind === 'stat' && digest) body = <StatBody digest={digest} panel={panel} result={result} now={now} agent={agent} />
  else if (panel.kind === 'table' && digest) body = <TableBody digest={digest} panel={panel} />
  else body = null

  const queries = current.kind === 'text' ? [] : current.queries
  const leftOut = useMemo(() => leftOutWords(panel), [panel])

  return (
    <section ref={sectionRef} className="vz-panel" data-span={span === 6 ? undefined : span} aria-labelledby={titleId} aria-busy={state.waiting} data-testid="panel" data-panel={id} data-kind={panel.kind} data-state={state.waiting ? 'waiting' : blocked ? 'failed' : behind ? 'behind' : result ? 'answered' : 'idle'}>
      <div className="vz-panel-head">
        <Heading className={agent ? 'vz-panel-title vz-agent' : 'vz-panel-title'} id={titleId} data-testid="panel-title">
          {agent && <span className="vz-sr">The agent's title: </span>}
          {panel.title}
        </Heading>
        {/*
          The meta has one place for both things it can say, as wide and as tall as the longer of them, so the head is the same
          height before the first answer, with an answer, and while a new range waits: nothing under it moves when the words change.
        */}
        <span className="meta-hold">
          {state.stale && result && !blocked ? (
            <span className="vz-panel-meta" data-testid="panel-meta">
              <span className="vz-panel-note" data-testid="panel-stale">
                {earlierWords(state.stale, result, now)}
              </span>
              {behind && <NotUpdated since={result.receivedAt} why={why} />}
            </span>
          ) : (
            // The words it would say, at their length: the answer's own range once there is one, else the range asked for now.
            <span className="vz-panel-meta is-reserved" aria-hidden="true">
              <span className="vz-panel-note">Showing {!result ? rangeNow : live ? longestWords(result.window, now) : rangeWords(result.window.start, result.window.end, now)}, the previous range</span>
            </span>
          )}
          {result && !blocked && !state.stale && hasQueries ? (
            <span className="vz-panel-meta" data-testid="panel-meta">
              {behind ? (
                <NotUpdated since={result.receivedAt} why={why} />
              ) : (
                <>
                  <span>
                    every <span className="vz-qty">{stepWords(result.window.step)}</span>
                  </span>
                  <Age at={result.receivedAt} />
                </>
              )}
            </span>
          ) : (
            <span className="vz-panel-meta is-reserved" aria-hidden="true">
              <span>every 30 s</span>
              <span>· updated just now</span>
            </span>
          )}
        </span>
      </div>
      {'description' in panel && panel.description ? (
        agent ? (
          <p className="vz-panel-desc vz-agent" data-testid="panel-desc">
            Agent: {panel.description} Not verified.
          </p>
        ) : (
          <p className="vz-panel-desc" data-testid="panel-desc">
            {panel.description}
          </p>
        )
      ) : null}
      {leftOut && (
        <p className="vz-panel-desc" data-testid="panel-left-out">
          {leftOut}
        </p>
      )}
      {behind && result && !state.waiting && <StaysBecause error={state.error} earlier={state.stale !== null} onAgain={() => store.reload(id)} focusAfter={`[data-panel="${CSS.escape(id)}"] .vz-links a`} />}
      <div className="vz-panel-body" data-view={panel.kind === 'timeseries' ? 'chart' : panel.kind}>
        {progress}
        {body}
      </div>
      {/* Its place is kept before the first answer and beside a failure (not seen, not reachable), so the panel is as tall waiting, answered and failed. */}
      {drawn && (blocked || !result) && (
        <div className="vz-details is-reserved" aria-hidden="true">
          <summary>Text form</summary>
        </div>
      )}
      {drawn && result && !blocked && (
        <details className="vz-details" onToggle={(e) => setTextOpen((e.target as HTMLDetailsElement).open)} data-testid="panel-text">
          <summary>Text form</summary>
          {sentences !== null && <Sentences lines={sentences} label={`Text form of ${panel.title}`} />}
        </details>
      )}
      {queries.length > 0 && (
        <ul className="vz-links" data-testid="panel-links">
          {queries.map((qid) => {
            const q = resolved.queries[qid]
            if (!q || q.error || q.lang !== 'promql') return null
            return (
              <li key={qid}>
                <Link to="/explore" search={exploreSearch(q.expr, from, to)} className="vz-link" data-testid="open-in-explore" data-query={qid}>
                  {queries.length > 1 ? `Open ${queryWords(current, qid, q.legend)} in Explore` : 'Open in Explore'}
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
})

/** The name a panel's chart keeps its colours and its reserved height under, for the tab's session. */
export const viewName = (resolved: ResolvedDashboard, id: string) => `dashboard:${resolved.metadata.id}:${id}`

/** A panel's place before its first answer: the height its body will have, with nothing drawn in it. */
function Reserved({ panel, view, agent, colours, range }: { panel: ResolvedPanel; view: string; agent: AgentName; colours: DashboardColours; range: string }) {
  if (panel.kind === 'timeseries')
    return (
      <>
        <div className="vz-chart" style={reservedStyle(view)} data-testid="panel-reserved" />
        <ColourNote others={colours.othersOf(view)} />
      </>
    )
  if (panel.kind === 'stat')
    // The figure's place, its words at their length (on a phone they take two lines when the range names a year), and the thresholds'
    // line (the spec's, so known before the answer): the panel is as tall waiting as answered.
    return (
      <div className="vz-stack" data-testid="panel-reserved">
        <div className="vz-stat is-reserved" aria-hidden="true">
          <span className="vz-stat-value">0</span>
          <span className="vz-stat-context">
            {reducerWords(panel.options?.reduce)} of {range}.{' '}
            {thresholdWords(panel) && (
              <span className="vz-status" data-state="ok">
                <span>{STATE.ok!.words}</span>
              </span>
            )}
          </span>
        </div>
        <Thresholds panel={panel} agent={agent} />
      </div>
    )
  if (panel.kind === 'table') {
    const rows = panel.options?.limit ?? TABLE_ROWS
    return <div className="panel-rows" style={{ '--rows': rows } as React.CSSProperties} data-testid="panel-reserved" />
  }
  return <div data-testid="panel-reserved" />
}

/** The series of every query of a panel on the window's grid, as the chart takes them. */
function alignedOf(result: PanelResult, panel: ResolvedPanel): AlignedData {
  const w = result.window
  const queries = panel.kind === 'text' ? [] : panel.queries
  const several = queries.length > 1
  let out: AlignedData | null = null
  for (const qid of queries) {
    const q = result.resolved.queries[qid]
    // Several queries in one chart: each series also says which query it answers, by the query's own name for it.
    const name = queryWords(panel, qid, q?.legend)
    const series: SampleColumns[] = (result.data[qid] ?? []).map((s) => (several ? { ...s, metric: { ...s.metric, query: name } } : (s as SampleColumns)))
    const a = alignSeries(series, w.start, w.end, w.step)
    if (!out) out = a
    else if (a.xs.length === out.xs.length) out = { xs: out.xs, series: [...out.series, ...a.series] }
  }
  return out ?? { xs: [], series: [] }
}

/** What a series with no labels is called: what the dashboard calls its query ("p95") when it gives it a fixed name, else the query itself, as in Explore. */
function chartQuery(result: PanelResult, panel: ResolvedPanel): string {
  const queries = panel.kind === 'text' ? [] : panel.queries
  const first = result.resolved.queries[queries[0] ?? '']
  return first?.legend && !first.legend.includes('{{') ? first.legend : (first?.expr ?? panel.title)
}

interface ChartProps {
  id: string
  result: PanelResult
  panel: ResolvedPanel
  colours: DashboardColours
  aligned: AlignedData
  query: string
  /** The panel. */
  place: RefObject<HTMLElement | null>
  /** The part of the range the chart shows changed; null: all of it again. */
  onZoom: (range: unknown) => void
}

/** A chart drawn at once when its panel is on screen; else in its reserved place, at the height it draws, until `drawSoon` draws it. */
function DeferredChart(props: ChartProps) {
  const { id, result, place } = props
  // Where the panel is now, read in the render of its answer, not where an observer last said: a jump in this task (a key, a
  // link) is not known to one yet. Near the window (`drawSoon.ts`): the chart is drawn in this render, in the answer's task, unless
  // a scroll's frame is owed and the chart is not in its view (`drawNow`): then right after that frame.
  const [show, setShow] = useState(() => drawNow(place.current))
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (show) return
    const withdraw = drawSoon(ref.current!, () => flushSync(() => setShow(true)))
    // Near after all (it came near between the render and this effect): drawn in this task, before the frame.
    if (withdraw === null) setShow(true)
    return withdraw ?? undefined
  }, [show])
  if (!show)
    return (
      <>
        <div ref={ref} className="vz-chart" style={reservedStyle(viewName(result.resolved, id))} data-testid="panel-deferred" />
        <ColourNote others={props.colours.othersOf(viewName(result.resolved, id))} />
      </>
    )
  return <ChartBody {...props} />
}

const ChartBody = memo(function ChartBody({ id, result, panel, colours, aligned, query, place, onZoom }: ChartProps) {
  const base = viewName(result.resolved, id)
  // The name the chart draws under: the view's own, or a provisional one while a panel above it has not answered (D-M4). When the
  // dashboard colours it again in page order before anyone has seen it, the name changes and the chart is drawn anew under it.
  // With it, the count of its colours that name other series on the dashboard (n-d5), which can change when the panels above answer.
  const state = useSyncExternalStore(
    (fn) => colours.subscribe(base, () => flushSync(fn)),
    () => `${colours.nameOf(base)}\n${colours.othersOf(base)}`,
  )
  const view = state.slice(0, state.lastIndexOf('\n'))
  const others = Number(state.slice(state.lastIndexOf('\n') + 1))
  const drawn = useMemo(
    () => toSpec({ data: aligned, start: result.window.start, step: result.window.step, unit: chartUnitOf(panel.kind === 'timeseries' ? panel.unit : undefined), query }),
    [result, panel, aligned, query],
  )
  // After the chart has drawn (its own layout effect runs first): a chart drawn off screen is laid out now, in its answer's task, so
  // that the frame that brings it into view has only to paint it (`drawSoon.ts`, `layOutNow`: D-B3 of the fourth review).
  useLayoutEffect(() => {
    layOutNow(view)
    colours.drawn(base, document.querySelector(`.vz-chart[data-view="${CSS.escape(view)}"]`))
  }, [drawn, view, base, colours])
  useLegendFocus(place, drawn)
  return (
    <>
      <Chart key={view} spec={drawn} view={view} textFormId={`chart-text-${id}`} error={null} onShownRange={onZoom} parked={false} />
      <ColourNote others={others} />
    </>
  )
})

/**
 * Eight hues for more than eight series: a colour here may name another series in another panel (n-d5, fifth review). Said where
 * the legend is, so nobody matches lines across panels by a colour that does not match. Shown wherever the count is known, also in
 * a chart's reserved place (waiting for its answer on a later load in the tab, or answered and waiting to be drawn), so the panel is
 * as tall before its chart is drawn as after.
 */
function ColourNote({ others }: { others: number }) {
  if (others <= 0) return null
  return (
    <div className="vz-legend-note" data-testid="panel-colour-note">
      <p>{others === 1 ? 'One color here names' : `${others} colors here name`} other series elsewhere on this dashboard.</p>
    </div>
  )
}

const REDUCER_WORDS: Record<string, string> = { last: 'Last value', mean: 'Mean', min: 'Lowest value', max: 'Highest value', sum: 'Sum' }
const reducerWords = (reduce: string | undefined): string => REDUCER_WORDS[reduce ?? 'last'] ?? 'Last value'
const STATE: Record<string, { state: string; words: string }> = {
  ok: { state: 'ok', words: 'Within its thresholds' },
  info: { state: 'info', words: 'Past its information threshold' },
  warn: { state: 'warn', words: 'Past its warning threshold' },
  crit: { state: 'critical', words: 'Past its critical threshold' },
}

function StatBody({ digest, panel, result, now, agent }: { digest: PanelDigest; panel: ResolvedPanel; result: PanelResult; now: number; agent: AgentName }) {
  if (panel.kind !== 'stat') return null
  const shown = digest.series.slice(0, STAT_FIGURES)
  const reducer = reducerWords(panel.options?.reduce)
  const w = result.window
  // The panel's figures in one unit and the chart's words, so that one can be read against the next.
  const format = formatFor(panel.unit, digest.series.map((s) => s.value))
  return (
    <div className="vz-stack" data-testid="panel-stat">
      <div className="vz-controls">
        {shown.map((s) => {
          const st = s.state ? STATE[s.state] : null
          return (
            <div className="vz-stat" key={seriesKey(s.labels) + (s.query ?? '')}>
              {digest.seriesCount > 1 && <span className="vz-label">{s.name}</span>}
              <span className="vz-stat-value" data-testid="stat-value">
                {s.value === null ? 'no value' : format.figure(s.value)}
                {s.value !== null && format.unit && <span className="vz-stat-unit">{format.unit}</span>}
              </span>
              <span className="vz-stat-context" data-testid="stat-context">
                {reducer} of {rangeWords(w.start, w.end, now)}.{' '}
                {st && (
                  <span className="vz-status" data-state={st.state} data-testid="stat-state">
                    <span>
                      {st.words}
                      {s.breached ? (
                        <>
                          : {s.breached.startsWith('>') ? 'above' : 'below'} <span className="vz-qty">{exactFigure(panel.unit, Number(s.breached.slice(1)))}</span>
                        </>
                      ) : null}
                    </span>
                  </span>
                )}
              </span>
            </div>
          )
        })}
      </div>
      <Thresholds panel={panel} agent={agent} />
      {digest.seriesCount > shown.length && (
        <p className="vz-secondary" data-size="sm">
          <span className="vz-qty">{digest.seriesCount - shown.length}</span> more series are in the text form.
        </p>
      )}
    </div>
  )
}

/** What a stat's state is measured against, from the spec: a status names its thresholds (d1), and an agent's are said to be the agent's (D-B1). */
function Thresholds({ panel, agent }: { panel: ResolvedPanel; agent: AgentName }) {
  const limits = useMemo(() => thresholdWords(panel), [panel])
  if (!limits) return null
  return (
    <p className={agent ? 'vz-stat-context vz-agent' : 'vz-stat-context'} data-testid="stat-thresholds">
      {agent ? `Agent's thresholds: ${limits}. Not verified.` : `Thresholds: ${limits}.`}
    </p>
  )
}

function TableBody({ digest, panel }: { digest: PanelDigest; panel: ResolvedPanel }) {
  const table = useMemo(() => tableOf(digest, panel), [digest, panel])
  // The rows the spec cuts are a press away (d8), as in Explore's table.
  const [all, setAll] = useState(false)
  if (!table) return null
  const rows = all ? table.rows : table.shown
  const more = table.total - table.shown.length
  return (
    <div data-testid="panel-table">
      <p className="vz-table-caption" data-testid="panel-table-caption">
        <span className="vz-qty">{rows.length}</span> of <span className="vz-qty">{table.total}</span> rows, {table.order}.
      </p>
      {/* What follows the table is a stack with it, clear of its last row with either pointer (as Explore's "Show 50 more", the v9 review's B2). */}
      <div className={more > 0 ? 'vz-stack' : undefined}>
      <div className="vz-table-wrap">
        <table className="vz-table">
          <thead>
            <tr>
              {table.keys.map((k) => (
                <th key={k} scope="col" className="vz-label">
                  {k}
                </th>
              ))}
              {table.heads.map((h) => (
                <th key={h.query} scope="col" className="vz-label vz-right">
                  {h.head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={seriesKey(r.labels)}>
                {table.keys.map((k, i) => (
                  <td key={k} className="vz-num" data-key={i === 0 ? '' : undefined}>
                    {r.labels[k] ?? 'none'}
                  </td>
                ))}
                {table.heads.map((h) => (
                  <td key={h.query} className="vz-num vz-right" data-pad={h.pad(r.values[h.query] ?? null) || undefined}>
                    {r.values[h.query] == null ? 'none' : h.value(r.values[h.query]!)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {more > 0 && (
        <div className="vz-controls panel-more">
          <button className="vz-button" data-size="sm" onClick={() => setAll((a) => !a)} data-testid="panel-table-more">
            {all ? `Show the first ${table.shown.length}` : `Show ${more} more`}
          </button>
        </div>
      )}
      </div>
    </div>
  )
}

/** A panel's text form: sentences, wrapped at the measure (the system's text form), never a well that scrolls sideways. */
function Sentences({ lines, label }: { lines: string[]; label: string }) {
  return (
    <div className="vz-text-form" aria-label={label} role="region" data-testid="panel-sentences">
      <ul>
        {lines.map((l, i) => (
          <li key={i} className={l.startsWith('Agent') ? 'vz-agent' : undefined}>
            {l}
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * A kind of panel the app does not draw: said so, and its data as the system shows data that is
 * not a picture (D-M1). A heatmap's buckets are a table (bound, last, lowest, highest), without
 * the model's statistical notes; a note is its Markdown as text. Never drawn as another kind.
 */
function NotDrawn({ panel, digest, result, now, level, agent }: { panel: ResolvedPanel; digest: PanelDigest | null; result: PanelResult; now: number; level: 2 | 3; agent: AgentName }) {
  if (panel.kind === 'text')
    return (
      <div className={agent ? 'vz-agent' : undefined} data-testid="panel-not-drawn">
        <Note markdown={panel.content} level={level} lead={agent ? <p className="vz-claim-by"><span>Agent's note</span> <span className="vz-status">Not verified</span></p> : undefined} />
      </div>
    )
  const kind = KIND_WORDS[panel.kind] ?? panel.kind
  const buckets = digest ? bucketsOf(digest, panel, result.resolved) : null
  const range = rangeWords(result.window.start, result.window.end, now)
  const fmt = digest && !buckets ? seriesFormat('unit' in panel ? panel.unit : undefined, digest.series) : null
  return (
    <div className="vz-stack" data-testid="panel-not-drawn">
      <p className="vz-secondary">
        This panel is a {kind}, a kind this app does not draw yet. {buckets ? `Its ${buckets.rows.length} buckets over ${range}, as a table:` : `Its series over ${range}, as a table:`}
      </p>
      {buckets ? (
        <div data-testid="panel-buckets">
          <p className="vz-table-caption">
            <span className="vz-qty">{buckets.rows.length}</span> buckets, shortest first. Each counts what took at most its duration, so each includes the rows above it.
          </p>
          <div className="vz-table-wrap">
            <table className="vz-table">
              <thead>
                <tr>
                  <th scope="col" className="vz-label">
                    At most
                  </th>
                  {['Last', 'Lowest', 'Highest'].map((h) => (
                    <th key={h} scope="col" className="vz-label vz-right">
                      {buckets.valueUnit ? `${h}, ${buckets.valueUnit}` : h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {buckets.rows.map((r) => (
                  <tr key={r.le}>
                    <td className="vz-num" data-key="">
                      {r.bound}
                    </td>
                    {[r.last, r.min, r.max].map((v, i) => (
                      <td key={i} className="vz-num vz-right" data-pad={buckets.pad(v) || undefined}>
                        {buckets.value(v)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : digest && fmt ? (
        <div className="vz-table-wrap">
          <table className="vz-table">
            <thead>
              <tr>
                <th scope="col" className="vz-label">
                  Series
                </th>
                {['Last', 'Lowest', 'Highest'].map((h) => (
                  <th key={h} scope="col" className="vz-label">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {digest.series.map((s) => (
                <tr key={seriesKey(s.labels) + (s.query ?? '')}>
                  <td className="vz-num" data-key="">
                    {s.name}
                  </td>
                  <td className="vz-num">{fmt.value(s.last)}</td>
                  <td className="vz-num">{fmt.value(s.min)}</td>
                  <td className="vz-num">{fmt.value(s.max)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  )
}

function Empty({ result, now, chart }: { result: PanelResult; now: number; chart: boolean }) {
  // In a chart's place, at the chart's height (Empty): the panel is as tall with nothing in it as with something.
  // One sentence (d7): what was asked and over which range. What nothing means is the panel's own explanation, above; Explore is linked below.
  // On a recording, a range wholly before it is said once for the page, not in each panel.
  return (
    <div className={chart ? 'vz-chart' : undefined}>
      <div className="vz-empty" role="status" data-testid="panel-empty">
        <p className="vz-empty-title">No series matched</p>
        <p>
          Nothing matched this panel's {Object.keys(result.data).length > 1 ? 'queries' : 'query'} from {rangeWords(result.window.start, result.window.end, now)}.
        </p>
      </div>
    </div>
  )
}

/** Why a panel's query could not run. It cannot be changed here, so what is wrong with the query itself is left to Explore, whose link is under the panel. */
function panelFailure({ error, halted }: PanelState, above: boolean): FailureWords {
  if (halted) return { title: 'No answer after 60 s', next: 'The query was stopped. A shorter time range is answered sooner.', act: 'again' }
  if (error instanceof NotSent) return { title: 'This panel has no query viz can run', next: error.message, act: null }
  const kind = errorKind(error)
  if (kind === 'query' || kind === 'unsupported') return { title: "This panel's query does not work in viz", next: 'Open it in Explore to see why.', act: null }
  return queryFailure(error, { above })
}

/** In the place of a panel's figures when there are none for what the page asks: the other panels are not touched by it. */
function PanelFailure({ state, kind, onAgain, onSignIn }: { state: PanelState; kind: string; onAgain: () => void; onSignIn: () => void }) {
  const { error, halted } = state
  const { told } = useConnection()
  const failure = error instanceof NotSent ? 'not-sent' : (halted ?? errorKind(error))
  // In a chart's place, at the chart's height.
  const box = kind === 'timeseries' ? 'vz-chart' : undefined
  // A recording's refusal: nothing failed.
  if (failure === 'recording')
    return (
      <div className={box}>
        <RecordingRefusal error={error} what="panel" testId="panel-refused" />
      </div>
    )
  if (halted === 'cancelled')
    return (
      <div className={box}>
        <Stopped onAgain={onAgain} />
      </div>
    )
  // The page says why once, and the store asks every such panel again.
  if (isLimited(error))
    return (
      <div className={box}>
        <div className="vz-empty" role="status" data-testid="panel-limited">
          <p className="vz-empty-title">Waiting to ask again</p>
          <p>Asked again with the other panels, as the line above them says.</p>
        </div>
      </div>
    )
  return (
    <div className={box}>
      <FailureNotice words={panelFailure(state, told === 'banner')} server={halted || error instanceof NotSent ? '' : serverWords(error)} kind={failure} asking={false} onAgain={onAgain} onSignIn={onSignIn} testId="panel-error" />
    </div>
  )
}

export type { PanelState }
