import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { busyLine, errorKind, isLimited, limitName, retryDelayMs, shouldRetry } from '../api/errors'
import type { ParsedMatrix } from '../api/matrix'
import type { ApiCost } from '../api/types'
import { Chart, chartUnit, figuresOf, toSpec, type ShownRange } from '../charts'
import { reservedStyle } from '../charts/Chart'
import type { PromqlEditorHandle } from '../editor/PromqlEditor'
import { describeResult, identify, type ResultIdentity, type ResultRequest } from '../lib/describe'
import { HeldBody } from '../lib/HeldBody'
import { nameSeries } from '../lib/naming'
import { useConnection } from '../lib/connection'
import { useReadAgain } from '../lib/readAgain'
import { countRender } from '../lib/renders'
import { alignSeries, latest } from '../lib/series'
import { alignWindow, autoStep, bucketWidth, type QueryWindow } from '../lib/step'
import { parseDuration, resolveTimeSpec, stepWords } from '../lib/time'
import { momentText, rangeWords } from '../lib/timeInput'
import { inferUnit, UNITS } from '../lib/units'
import { parseExploreSearch, type ExploreSearch, type ResultView } from '../lib/urlState'
import { FailureNotice, queryFailure, serverWords, type FailureWords } from '../shared/Failure'
import { useHasEarlier } from '../shared/earlier'
import { StaysBecause } from '../shared/Freshness'
import { StoppedLine } from '../shared/Waiting'
import { useBackendInfo } from '../shell/AppShell'
import { MOD, useCommands } from '../shell/commands'
import { Boundary, isMissingFile, ReloadButton } from '../shell/ErrorBoundary'
import { LimitedState, useAskAgain } from '../shell/Limited'
import { useSession } from '../shell/session'
import { Age, shorterRange, useWaiting, WAIT } from './waiting'
import { CopyButton } from './CopyButton'
import { forgetDraft, keepDraft, readDraft } from './draft'
import { JsonView } from './JsonView'
import { ResultTable, type TableRow } from './ResultTable'
import { TextView } from './TextView'
import { beforeRecording, isRange, presetsFor, presetWords, RangeControls, StepField, TimeRangeField } from './TimeRangeField'
import { isFrozen, now as clockNow, recordingStart } from '../lib/clock'
import { useClockSet } from '../lib/deviceClock'
import { recording } from '../lib/recording'

const exploreRoute = getRouteApi('/explore')
const PromqlEditor = lazy(() => import('../editor/PromqlEditor'))

const VIEWS: [ResultView, string][] = [
  ['chart', 'Chart'],
  ['table', 'Table'],
  ['text', 'Text'],
  ['json', 'JSON'],
]

const MOCK_EXAMPLES: { title: string; q: string }[] = [
  { title: 'Request rate by service', q: 'sum by (service) (rate(http_requests_total[5m]))' },
  { title: 'p95 latency by service', q: 'histogram_quantile(0.95, sum by (le, service) (rate(http_request_duration_seconds_bucket[5m])))' },
  { title: 'Error ratio (5xx)', q: 'sum(rate(http_requests_total{status="500"}[5m])) / sum(rate(http_requests_total[5m]))' },
  { title: 'CPU by pod (with a gap)', q: 'pod_cpu_usage_cores{service="checkout"}' },
  { title: 'Memory by pod', q: 'pod_memory_working_set_bytes' },
]

/** How long after the last change of form the address bar is brought up to date, in ms. */
const VIEW_URL_DELAY = 300

/** The colour map and the reserved height of this view's chart are kept under this name for the tab's session. */
const CHART_VIEW = 'explore'
const TEXT_FORM = 'explore-text'

/**
 * A result carries what is needed to describe it (lib/describe, design review B1): the
 * request it answers, the window, the unit its query implies and when it arrived. Everything
 * the page writes about data on screen is derived from this object, never from `search`.
 */
interface RangeResult extends ResultIdentity {
  /** The response, read into typed arrays as it arrived (api/matrix.ts). */
  matrix: ParsedMatrix
  warnings: string[]
  /** What the API said the query cost (`X-Viz-*`); kept with the result, not shown yet. */
  cost: ApiCost
  elapsedMs: number
}

/**
 * The query row. The editor owns the text being typed; this component and the page read it
 * only when the query is run, so a keystroke renders nothing here.
 */
const QueryRow = memo(function QueryRow({
  committed,
  draft,
  loading,
  run,
  client,
  editorRef,
  rangeRef,
  onEditorReady,
}: {
  committed: string
  /** What was typed over it before the page was loaded again. */
  draft: string | null
  loading: boolean
  run: () => void
  client: ReturnType<typeof useSession>['client']
  editorRef: React.RefObject<PromqlEditorHandle | null>
  rangeRef: React.RefObject<{ start: number; end: number } | null>
  onEditorReady: () => void
}) {
  countRender('QueryRow')
  // The editor is a file of its own, which a release may have replaced under a page that is open: the page goes on without it.
  const [lost, setLost] = useState<Error | null>(null)
  const asText = <div>{(draft ?? committed) || '\u00a0'}</div>
  return (
    <>
      <div className="vz-controls">
        {/* Until the editor has loaded the well shows the query as text, at the same height. */}
        <div className="vz-query query-well" onClick={() => editorRef.current?.focus()} data-testid="query-well">
          <Boundary fallback={() => asText} onError={setLost}>
            <Suspense fallback={asText}>
              <PromqlEditor value={committed} draft={draft ?? undefined} onRun={run} client={client} handleRef={editorRef} rangeRef={rangeRef} onReady={onEditorReady} />
            </Suspense>
          </Boundary>
        </div>
        <button className="vz-button" data-tone="blue" onClick={run} aria-busy={loading} data-testid="run" aria-keyshortcuts="Control+Enter Meta+Enter">
          Run query
        </button>
      </div>
      {lost && (
        <div className="vz-banner" role="alert" data-testid="editor-lost">
          <span className="vz-mark" data-state="warn" />
          <p>{isMissingFile(lost) ? 'The query editor did not load: viz was updated, or the connection dropped.' : 'The query editor hit an error.'} Run query still works. Reload the page to change the query.</p>
          <ReloadButton />
        </div>
      )}
    </>
  )
})

type Aligned = ReturnType<typeof alignSeries>
type Drawn = ReturnType<typeof toSpec>
interface PreparedTable {
  rows: TableRow[]
  unit: string
  columns: string[]
  common: Record<string, string>
}

/** The table of a result: the latest value of each series, in the chart's unit and number format. */
function tableOf(aligned: Aligned, chart: Drawn): PreparedTable {
  const naming = nameSeries(aligned.series.map((s) => s.labels))
  const ends = aligned.series.map((s) => latest(aligned.xs, s))
  const figures = figuresOf(chart)
  const points = figures.column(ends.map((e) => e.last))
  const rows: TableRow[] = aligned.series.map((s, i) => ({ id: s.key, full: naming.names[i]!.full, labels: s.labels, ...ends[i]!, text: figures.value(ends[i]!.last), pad: points(ends[i]!.last) }))
  // The columns: the labels that differ, most distinguishing first. A single series shows every label.
  let columns = naming.distinguishing
  let common = naming.common
  if (columns.length === 0) {
    const keys = Object.keys(aligned.series[0]?.labels ?? {}).sort()
    columns = keys.includes('__name__') ? ['__name__', ...keys.filter((k) => k !== '__name__')] : keys
    common = {}
  }
  return { rows, unit: figures.unit, columns, common }
}

/** Run `work` when the page has nothing to paint or answer (within a second at the latest). Returns its cancellation. */
function whenIdle(work: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(work, { timeout: 1000 })
    return () => cancelIdleCallback(id)
  }
  const id = setTimeout(work, 200)
  return () => clearTimeout(id)
}

export function ExplorePage() {
  countRender('ExplorePage')
  const rawSearch = exploreRoute.useSearch()
  const search = useMemo(() => parseExploreSearch(rawSearch), [rawSearch])
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { client, connectionId, hasKey, signOut } = useSession()
  const backend = useBackendInfo()

  const setSearch = useCallback(
    (patch: Partial<ExploreSearch>, replace = false) =>
      // The address follows what the page already shows: the page stays where it is. (The router's default for a navigation is the top of the page.)
      void navigate({ to: '/explore', search: (prev) => ({ ...prev, ...patch }), replace, resetScroll: false }),
    [navigate],
  )

  // ---- query text: the URL holds the committed query; the editor owns the text being typed
  // and is read when the query is run. Nothing here changes on a keystroke.
  const editorRef = useRef<PromqlEditorHandle | null>(null)
  // The editor is a lazy chunk: an error state shown before it loaded asks it again once it has
  // (where the syntax error is). One render, at load; typing renders nothing.
  const [editorReady, setEditorReady] = useState(false)
  // What was typed and not run when this page was loaded again. From here on the editor holds it.
  const [draft] = useState(() => readDraft(search.q))
  const onEditorReady = useCallback(() => {
    forgetDraft()
    setEditorReady(true)
  }, [])
  const committedRef = useRef(search.q)
  committedRef.current = search.q
  /** The query as it stands in the editor; before that has loaded, as it stands in its place. */
  const typed = useCallback(() => (editorRef.current?.getValue() ?? (draft?.of === committedRef.current ? draft.text : committedRef.current)).trim(), [draft])
  useEffect(() => {
    const keep = () => editorRef.current && keepDraft(committedRef.current, editorRef.current.getValue())
    window.addEventListener('pagehide', keep)
    return () => window.removeEventListener('pagehide', keep)
  }, [])

  // ---- time window: resolved when the range, the step, the width or the run counter changes.
  const [runId, setRunId] = useState(0)
  const toolsRef = useRef<HTMLDivElement>(null)
  const [widthBucket, setWidthBucket] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = toolsRef.current
    if (!el) return
    const measure = () => setWidthBucket(bucketWidth(el.clientWidth))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const window_ = useMemo<QueryWindow | null>(() => {
    if (widthBucket === null) return null
    const now = clockNow() / 1000
    const start = resolveTimeSpec(search.from, now)
    const end = resolveTimeSpec(search.to, now)
    if (!(end > start)) return null
    const step = search.step === 'auto' ? autoStep(end - start, widthBucket) : (parseDuration(search.step) ?? autoStep(end - start, widthBucket))
    return alignWindow(start, end, step)
    // runId and the query text re-resolve "now" for relative ranges on every run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.from, search.to, search.step, search.q, widthBucket, runId])

  // Autocomplete looks up names and values in the window being queried (editor/promClient.ts).
  const lookupRange = useRef<{ start: number; end: number } | null>(null)
  lookupRange.current = window_ ? { start: window_.start, end: window_.end } : null

  const q = search.q.trim()
  // The tab's title is the query, so that several tabs can be told apart.
  useEffect(() => {
    document.title = q ? `${q} · Explore · viz` : 'Explore · viz'
  }, [q])
  /** What the page now wants answered. A result is compared with it, never described by it. */
  const current = useMemo<ResultRequest>(() => ({ q, from: search.from, to: search.to, step: search.step }), [q, search.from, search.to, search.step])
  // The API key is deliberately not part of the query key; connectionId changes when the key does.
  const queryKey = ['query_range', connectionId, q, window_?.start, window_?.end, window_?.step, runId]
  /** When the current wait began: retries count against the waiting table's 60 s stop. */
  const waitStartedAt = useRef(0)
  const query = useQuery<RangeResult, Error>({
    queryKey,
    enabled: q !== '' && window_ !== null,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: 60_000,
    queryFn: async ({ signal }) => {
      const w = window_!
      const request = current
      const t0 = performance.now()
      const res = await client.queryRangeMatrix(request.q, w.start, w.end, w.step, { signal })
      // The result takes its own description with it: the request, the window, the unit, the time.
      return { ...identify(request, w, clockNow()), matrix: res.matrix, warnings: res.warnings, cost: res.cost, elapsedMs: performance.now() - t0 }
    },
    // A result is new every time and never edited: comparing it with the last one, field by
    // field, is work for nothing.
    structuralSharing: false,
    // A busy API (429, 502, 503 other than its time limit) is asked again after its Retry-After,
    // or 1, 2 and 4 s, at most three times and never past the 60 s stop (api/errors.ts).
    retry: (failures, error) => shouldRetry(error, failures, performance.now() - waitStartedAt.current, WAIT.stopAfter),
    retryDelay: (failures, error) => retryDelayMs(error, failures),
  })

  // ---- waiting: the button is busy at once; the progress line follows the waiting table.
  const loading = q !== '' && query.isFetching
  /** What is being asked: another query, range or step asked for meanwhile is another wait. */
  const asking = loading ? JSON.stringify(queryKey) : null
  // When this wait began, and how long the last one lasted (an error reports it).
  const asked = useRef<string | null>(null)
  const lastWaitMs = useRef(0)
  if (asking !== asked.current) {
    if (asking === null) lastWaitMs.current = performance.now() - waitStartedAt.current
    else waitStartedAt.current = performance.now()
    asked.current = asking
  }
  /** Tries that failed busy in the current wait, and when the next one goes. */
  const failures = loading ? query.failureCount : 0
  const retryClock = useRef({ failures: 0, at: 0 })
  if (failures !== retryClock.current.failures)
    retryClock.current = { failures, at: failures > 0 ? performance.now() + retryDelayMs(query.failureReason, failures - 1) : 0 }
  const loadingRef = useRef(loading)
  loadingRef.current = loading
  const wait = useWaiting(loading, asking)
  /** Why the last wait ended without a result, until the next run. */
  const [halted, setHalted] = useState<'cancelled' | 'stopped' | null>(null)
  const keyRef = useRef(queryKey)
  keyRef.current = queryKey
  const halt = useCallback(
    (why: 'cancelled' | 'stopped') => {
      setHalted(why)
      // Aborts the request through the AbortSignal the API client passes to fetch.
      void queryClient.cancelQueries({ queryKey: keyRef.current })
    },
    [queryClient],
  )
  useEffect(() => {
    if (asking === null) return
    setHalted(null)
    const stop = setTimeout(() => halt('stopped'), WAIT.stopAfter)
    return () => clearTimeout(stop)
  }, [asking, halt])

  const run = useCallback(() => {
    // The editor is asked for its text now, at the press.
    const next = typed()
    // A second press while the same query runs is ignored: the button is busy. Another query takes its place (APP-F6).
    if (loadingRef.current && next === committedRef.current.trim()) return
    setHalted(null)
    // A new query text changes the query key (and re-resolves "now") by itself once the URL
    // has it; bumping the run counter as well would first re-send the old text.
    if (next !== committedRef.current) setSearch({ q: next })
    else setRunId((n) => n + 1)
  }, [setSearch, typed])

  // ---- the result on screen, and its description. `result` may be the previous query's
  // (kept while the next one waits, or after Cancel, the 60 s stop or an error): nothing below
  // this line may read `search.q` or `q` to describe it.
  // After an error the query library holds no data, and the chart's error state keeps the legend
  // of the result that was drawn (Chart, "States"): the last result is kept here for that.
  const lastResult = useRef<RangeResult | undefined>(undefined)
  if (q === '') lastResult.current = undefined
  else if (query.data) lastResult.current = query.data
  const result = q === '' ? undefined : (query.data ?? (query.isError ? lastResult.current : undefined))
  const description = useMemo(() => (result ? describeResult(result, { unit: search.unit }, current, window_) : null), [result, search.unit, current, window_])
  const aligned = useMemo(
    () => (result ? alignSeries(result.matrix.series, result.window.start, result.window.end, result.window.step) : null),
    [result],
  )
  const hasData = !!aligned && aligned.series.length > 0
  const isEmpty = !!result && result.matrix.series.length === 0

  // ---- the chart: the design system's, given the result as it takes one (charts/spec.ts).
  // That the API sent a warning is said beside the result, in the chart's name and in its text form (design review M2).
  const partial = useMemo(() => (result ? warningWords(result.warnings) : null), [result])
  const chart = useMemo(
    () =>
      hasData && result && description
        ? toSpec({ data: aligned!, start: result.window.start, step: result.window.step, unit: chartUnit(description.unit), query: result.request.q, partial })
        : null,
    [hasData, aligned, result, description, partial],
  )
  const [shownRange, setShownRange] = useState<ShownRange | null>(null)

  // ---- keyboard & commands
  // The form of the result is local: it changes in this render and the URL follows.
  const [view, setViewState] = useState<ResultView>(search.view)

  // ---- the table: the latest value of each series, in the chart's unit and number format.
  // The names and the statistics of 200 series are 10 ms at 4x CPU. Neither the chart's first
  // paint nor the change to the table pays them: they are prepared once the result has been
  // painted and the page is idle, and at once only if the table is asked for before that.
  const prepared = useRef<{ aligned: Aligned; chart: Drawn; table: PreparedTable } | null>(null)
  const prepare = useCallback((a: Aligned, c: Drawn): PreparedTable => {
    const have = prepared.current
    if (have && have.aligned === a && have.chart === c) return have.table
    const made = tableOf(a, c)
    prepared.current = { aligned: a, chart: c, table: made }
    return made
  }, [])
  useEffect(() => {
    if (!aligned || !chart) {
      prepared.current = null
      return
    }
    return whenIdle(() => void prepare(aligned, chart))
  }, [aligned, chart, prepare])
  const table = useMemo(() => (view === 'table' && aligned && chart ? prepare(aligned, chart) : null), [view, aligned, chart, prepare])

  // A range or a step asks anew, and it asks what stands in the editor: a typed query is not put aside for the one before it.
  const onRange = useCallback((from: string, to: string) => setSearch({ from, to, q: typed() }), [setSearch, typed])
  const onStep = useCallback((step: string) => setSearch({ step, q: typed() }), [setSearch, typed])

  /** The form last chosen here whose URL update is still on its way; the URL must not undo it. */
  const pushedView = useRef<ResultView | null>(null)
  useEffect(() => {
    if (pushedView.current !== null) {
      if (pushedView.current === search.view) pushedView.current = null
      return
    }
    setViewState(search.view)
  }, [search.view])
  // The new form is painted first. The address bar follows VIEW_URL_DELAY ms after the last
  // switch: a router navigation costs about 25 ms of main thread at 4x CPU, and run in the
  // next task it delayed the frame after the switch (design review B3). It is not lost on a
  // reload or a tab close (pagehide), and is dropped if the page is left first.
  const viewUrlTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingView = useRef<ResultView | null>(null)
  const urlView = useRef(search.view)
  urlView.current = search.view
  const flushViewUrl = useCallback(() => {
    if (viewUrlTimer.current !== null) clearTimeout(viewUrlTimer.current)
    viewUrlTimer.current = null
    const v = pendingView.current
    pendingView.current = null
    if (v === null) return
    // Switched away and back before the URL followed: it is already right, and nothing will
    // arrive to clear the guard, so it is cleared here.
    if (v === urlView.current) pushedView.current = null
    else setSearch({ view: v }, true)
  }, [setSearch])
  useEffect(() => {
    window.addEventListener('pagehide', flushViewUrl)
    return () => {
      window.removeEventListener('pagehide', flushViewUrl)
      if (viewUrlTimer.current !== null) clearTimeout(viewUrlTimer.current)
    }
  }, [flushViewUrl])
  const setView = useCallback(
    (v: ResultView) => {
      pushedView.current = v
      setViewState(v)
      pendingView.current = v
      if (viewUrlTimer.current !== null) clearTimeout(viewUrlTimer.current)
      viewUrlTimer.current = setTimeout(flushViewUrl, VIEW_URL_DELAY)
    },
    [flushViewUrl],
  )
  const toggleView = useCallback(() => setView(view === 'text' ? 'chart' : 'text'), [view, setView])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault()
        run()
        return
      }
      const t = e.target as HTMLElement | null
      const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
      if (typing || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return
      if (e.key === '/') {
        e.preventDefault()
        editorRef.current?.focus()
      } else if (e.key === 't' || e.key === 'T') {
        toggleView()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [run, toggleView])

  const copyLinkRef = useRef<HTMLButtonElement>(null)
  /** The address of this view with the form now shown (the address bar follows a change of form 300 ms later). */
  const viewRef = useRef(view)
  viewRef.current = view
  const linkText = useCallback(() => {
    const href = window.location.href
    const v = viewRef.current
    if ((new URL(href).searchParams.get('view') ?? 'chart') === v) return href
    const bare = href.replace(/([?&])view=[a-z]+(&|$)/, (_m, lead: string, tail: string) => (tail ? lead : ''))
    return v === 'chart' ? bare : `${bare}${bare.includes('?') ? '&' : '?'}view=${v}`
  }, [])
  useCommands(
    'explore',
    [
      { id: 'q-run', group: 'Query', title: 'Run query', shortcut: `${MOD}+Enter`, keywords: 'execute refresh reload', run },
      { id: 'q-focus', group: 'Query', title: 'Focus the query editor', shortcut: '/', run: () => editorRef.current?.focus() },
      {
        id: 'q-link',
        group: 'Query',
        title: 'Copy a link to this view',
        keywords: 'share url permalink',
        // The page's own button does it, and says there whether the address was copied (design review M1, m4).
        run: () => {
          copyLinkRef.current?.focus()
          copyLinkRef.current?.click()
        },
      },
      { id: 'v-text', group: 'View', title: 'Switch between the chart and the text form', shortcut: 'T', keywords: 'toggle digest accessible agent show', run: toggleView },
      { id: 'v-table', group: 'View', title: 'Show the result as a table', run: () => setView('table') },
      { id: 'v-json', group: 'View', title: 'Show the raw JSON', run: () => setView('json') },
      ...presetsFor(clockNow(), isFrozen() ? recordingStart() : null).map((p) => ({
        id: `t-${p}`,
        group: 'Time range' as const,
        title: `Show the last ${presetWords(p)}`,
        keywords: 'time range relative',
        run: () => onRange(`now-${p}`, 'now'),
      })),
    ],
    'static',
  )

  // ---- render
  const error = q !== '' && query.isError ? query.error : null
  // A result is not read again by itself: it says how old it is, and Run query asks again. Only a query that had no answer because
  // there was no connection is asked once more when there is one (lib/readAgain.ts).
  useReadAgain(
    useCallback(() => setRunId((n) => n + 1), []),
    loading,
    { every: null, endedAt: query.errorUpdatedAt, error },
  )
  useClockSet(() => setRunId((n) => n + 1))
  // A link can name a range that ends before it starts: the time fields say so, and there is nothing to ask.
  const { told } = useConnection()
  useHasEarlier(!!result)
  const emptyRange = q !== '' && !isRange(search.from, search.to, clockNow())
  const widest = search.to === 'now' && search.from === 'now-24h'
  // A recording's range wholly before its metrics: the empty result says where the recording starts.
  const held = isFrozen() ? recordingStart() : null
  const outside = result && held !== null && result.window.end <= held / 1000 + 0.5 ? beforeRecording(result.window.start, result.window.end, clockNow(), held) : null
  const alternative = window_ ? shorterRange(window_.end - window_.start) : null
  /** Something of a result is on screen: its chart (under an error, its legend), its table, its text or its JSON. */
  const kept = !!result && error !== null && errorKind(error) === 'network'
  // No answer at all says nothing about the result on screen: it stays as it is, in every form, and the head says whose it is (D122).
  const inPlace = error !== null && !kept
  const drawn = !!result && !!description && (hasData || isEmpty) && (!inPlace || (hasData && view === 'chart'))
  const shown = drawn ? description : null
  const autoStepSet = search.step === 'auto'
  const character = error ? errorCharacter(error, () => (editorReady ? (editorRef.current?.syntaxErrorAt(q) ?? null) : null)) : null
  const failure = error ? queryFailure(error, { tries: Math.max(1, query.failureCount), elapsedMs: lastWaitMs.current, autoStep: autoStepSet, keySet: hasKey, character, above: told === 'banner' }) : null
  // Refused by a recording's limit: nothing is wrong with the query, and it goes again by itself.
  const againAt = useAskAgain(error, () => void query.refetch())
  const errorNode: ReactNode =
    isLimited(error) && againAt !== null ? (
      <LimitedState error={error} retryAt={againAt} />
    ) : error && failure ? (
      <ErrorState
        error={error}
        words={failure}
        character={character}
        autoStep={autoStepSet}
        onGoTo={(at) => editorRef.current?.focus(at)}
        onRetry={run}
        onSignIn={() => signOut(errorKind(error) === 'scope' ? 'left' : 'refused')}
        onAutoStep={() => onStep('auto')}
      />
    ) : null
  const errorTitle = error && failure ? (isLimited(error) ? error.message : failure.title) : ''
  const chartError = useMemo(() => (inPlace && errorNode ? { title: errorTitle, node: errorNode } : null), [errorTitle, errorNode, inPlace])
  const now = clockNow()

  /** The waiting line: over the strip of words every form of the result starts with (Panel). */
  const progress =
    halted && !loading ? (
      <StoppedLine timedOut={halted === 'stopped'} words={drawn ? 'This is the previous result.' : ''} onAgain={run} focusAfter="[data-testid=run]" />
    ) : wait.shown ? (
      <div className="vz-progress" data-unmeasured="" data-testid="progress">
        <div className="vz-progress-text">
          <span role="status" data-testid="progress-text">
            {failures > 0 && query.failureReason
              ? busyLine(retryClock.current.at > performance.now() ? retryClock.current.at - performance.now() : null)
              : wait.elapsedMs >= WAIT.alternativeAfter
                ? 'Still waiting for the query.'
                : 'Waiting for the query.'}
          </span>
          <span className="vz-qty" data-running="" aria-hidden="true" data-testid="progress-elapsed">
            {(wait.elapsedMs / 1000).toFixed(1)} s
          </span>
          {wait.elapsedMs >= WAIT.alternativeAfter && loading && alternative && (
            <button className="vz-progress-action" onClick={() => onRange(`now-${alternative.preset}`, 'now')} data-testid="alternative">
              Show the last {presetWords(alternative.preset)}
            </button>
          )}
          {wait.elapsedMs >= WAIT.cancelAfter && loading && (
            // When Cancel goes, "Try again" stands in the same place and takes the focus Cancel had.
            <button className="vz-progress-action" onClick={() => halt('cancelled')} data-testid="cancel" data-focus-after="[data-testid=try-again]">
              Cancel
            </button>
          )}
        </div>
      </div>
    ) : null

  return (
    <div className="vz-page">
      <header className="vz-page-head">
        <div>
          <h1 className="vz-page-title">Explore</h1>
        </div>
        {/* The page's actions. The address bar is the link; this copies it without one (a phone's address bar hides it), and is the control of the palette's command. */}
        <div className="vz-controls">
          <CopyButton text={linkText} label="Copy link" buttonRef={copyLinkRef} testId="copy-link" />
        </div>
      </header>

      <div className="vz-stack" ref={toolsRef}>
        {/* The query and the view's one blue button. */}
        <QueryRow committed={search.q} draft={draft?.of === search.q ? draft.text : null} loading={loading} run={run} client={client} editorRef={editorRef} rangeRef={lookupRange} onEditorReady={onEditorReady} />
        <RangeControls from={search.from} to={search.to} onChange={onRange} shown={shownRange} />
        <div className="vz-dashboard">
          <div className="vz-grid">
            <TimeRangeField from={search.from} to={search.to} onChange={onRange} heldAt={told === 'banner' && result ? result.receivedAt : null} />
            <StepField value={search.step} auto={window_ && search.step === 'auto' ? window_.step : null} onChange={onStep} />
            <div className="vz-field" data-span="3">
              <label className="vz-label" htmlFor="unit">
                Unit
              </label>
              <select id="unit" data-testid="unit" className="vz-select" value={search.unit} onChange={(e) => setSearch({ unit: e.target.value }, true)}>
                {/* "Automatic" names the unit of what is on screen while a result is shown, and of the query otherwise. */}
                <option value="auto">Automatic: {UNITS.find((u) => u.id === (shown && result ? result.inferredUnit : inferUnit(q)))?.label ?? 'number'}</option>
                {UNITS.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </div>

      {q === '' && !result ? (
        <StartState mock={!!backend.data?.mock} />
      ) : (
        <section className="vz-panel" aria-labelledby="result-title" aria-busy={loading} data-testid="result">
          <div className="vz-panel-head">
            {/* The chart names itself, and titles its text form, with this element's text: the query is part of it, for a reader who cannot see the editor. */}
            <h2 className="vz-panel-title" id="result-title">
              Query result{shown ? <span className="vz-sr">: {shown.q}</span> : null}
            </h2>
            {shown && result ? (
              <span className="vz-panel-meta" data-testid="result-meta">
                {/* While the result is not the answer to the current request, the head says so; everything else stays the result's. */}
                {shown.staleText && (
                  <span className="vz-panel-note" data-testid="stale">
                    {shown.staleText}
                  </span>
                )}
                <span data-testid="result-range">
                  {shown.staleText ? '· ' : ''}
                  {/* The chart writes the range it shows here, and again when it is zoomed (Chart, draw). With no chart (no series matched) the page writes the range that was asked. */}
                  {hasData ? <span data-range="" /> : rangeWords(result.window.start, result.window.end, now)}
                </span>
                <span data-testid="result-step">
                  · every <span className="vz-qty">{stepWords(result.window.step)}</span>
                </span>
                <Age at={result.receivedAt} />
              </span>
            ) : (
              // The meta's place while no result is on screen, so the head is the same height when one lands.
              <span className="vz-panel-meta is-reserved" aria-hidden="true">
                {isFrozen() && window_ ? (
                  // A recording's are known before the answer, and shorter or longer by a year: on a phone that is a line.
                  <>
                    <span>{rangeWords(window_.start, window_.end, now)}</span>
                    <span>· every {stepWords(window_.step)}</span>
                    <span>· as recorded</span>
                  </>
                ) : (
                  <>
                    <span>18 Nov 09:30 to 12:30</span>
                    <span>· every 15 s</span>
                    <span>· updated just now</span>
                  </>
                )}
              </span>
            )}
            <div className="vz-segmented" role="group" aria-label="Show the result as">
              {VIEWS.map(([v, label]) => (
                <button key={v} aria-pressed={view === v} onClick={() => setView(v)} data-testid={`view-${v}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          {shown ? (
            // The query the data on screen answers, which is not always the one in the editor: it may have been edited since, or be waiting.
            <p className="vz-panel-desc result-query" aria-hidden="true" title={shown.q} data-testid="result-query">
              <span className="vz-code">{shown.q}</span>
            </p>
          ) : (
            // Its place while no result is on screen: nothing under it moves when one lands.
            <p className="vz-panel-desc result-query is-reserved" aria-hidden="true">
              <span className="vz-code">{'\u00a0'}</span>
            </p>
          )}
          {shown && partial && <Warnings words={partial} />}

          {kept && !loading && <StaysBecause error={error} earlier onAgain={run} focusAfter="[data-testid=run]" />}
          <HeldBody form={`${view} ${drawn} ${!result && !error}`} view={view}>
            {progress}
            {chart && result && (
              <Chart
                spec={chart}
                view={CHART_VIEW}
                textFormId={TEXT_FORM}
                error={view === 'chart' ? chartError : null}
                onShownRange={setShownRange}
                parked={view !== 'chart' || !drawn}
              />
            )}
            {inPlace && !(hasData && view === 'chart') ? (
              // Nothing of an earlier result is on screen: the error takes the plot's place, at its height. A query that goes again by
              // itself holds the whole of the chart's, which comes by itself too.
              <div className="vz-chart" style={againAt !== null ? reservedStyle(CHART_VIEW) : undefined}>
                {errorNode}
              </div>
            ) : isEmpty && shown && result ? (
              <div className="vz-chart">
                <div className="vz-empty" data-testid="empty-state" role="status">
                  <p className="vz-empty-title">No series matched</p>
                  <p>
                    Nothing matched <span className="vz-code">{shown.q}</span> between <span className="vz-qty">{momentText(result.window.start, now)}</span> and{' '}
                    <span className="vz-qty">{momentText(result.window.end, now)}</span>
                    {/* A range wholly before a recording is empty because of where it is, not because of the query. */}
                    {`. ${outside ?? 'Check the metric name and the label matchers, or widen the time range.'}`}
                  </p>
                  {(!widest || outside) && (
                    <div className="vz-controls">
                      <button className="vz-button" data-size="sm" onClick={() => onRange('now-24h', 'now')} data-focus-after="[data-testid=time-from]">
                        Show the last 24 h
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ) : !result && !error && emptyRange ? (
              // What is wrong with it stands at the time fields.
              <div className="vz-chart">
                <div className="vz-empty" data-testid="empty-range" role="status">
                  <p className="vz-empty-title">This time range ends before it starts</p>
                  <p>Set another range above to run the query.</p>
                </div>
              </div>
            ) : !result && !error ? (
              // Waiting for the first result: the chart's place, at the height its last result had in this tab.
              <div className="vz-chart" style={reservedStyle(CHART_VIEW)} data-testid="chart-reserved" />
            ) : null}
            {drawn && table && view === 'table' && <ResultTable rows={table.rows} unit={table.unit} columns={table.columns} common={table.common} nowMs={now} />}
            {/* The chart writes its text form into this element whenever it draws, so it is always here. */}
            <TextView id={TEXT_FORM} hidden={!(drawn && hasData && view === 'text')} />
            {drawn && hasData && result && view === 'json' && <JsonView data={result.matrix} elapsedMs={result.elapsedMs} />}
          </HeldBody>
        </section>
      )}
    </div>
  )
}

/**
 * Prometheus' `warnings`: the API answered, but says the result may not be whole (a partial
 * response from a store that did not answer, an approximation). The banner says so before the
 * API's own words. The viz API sends none today (README, "Needed changes in query/").
 */
function Warnings({ words }: { words: string }) {
  return (
    <div role="status" className="vz-banner" data-testid="warnings">
      <span className="vz-mark" data-state="warn" />
      <p>{words}</p>
    </div>
  )
}

/** The sentence about a result the API sent warnings with, the same in the head's banner and in the text form; null when it sent none. */
export function warningWords(warnings: readonly string[]): string | null {
  if (warnings.length === 0) return null
  return `${warnings.length === 1 ? 'The API sent a warning with this result' : `The API sent ${warnings.length} warnings with this result`}, so it may be incomplete: ${warnings.join(' ')}`
}

/**
 * Where in the query the error is, counted from 1: what viz and Prometheus write before a parse error ("1:48"; a query is one line),
 * or, for a message without it, where the editor's own parser underlines it.
 */
function errorCharacter(error: Error, fromEditor: () => number | null): number | null {
  if (errorKind(error) !== 'query') return null
  const at = /\b1:(\d+): parse error/.exec(error.message)
  if (at) return Number(at[1])
  const found = /parse error/.test(error.message) ? fromEditor() : null
  return found === null ? null : found + 1
}

/** The refusals of a step that is too small for the range: the automatic step is the way out, unless it was that. */
const isStepTooSmall = (error: Error) => errorKind(error) === 'resolution' || ['max_output_points', 'max_step_points'].includes(limitName(error) ?? '')

function ErrorState({
  error,
  words,
  character,
  autoStep,
  onGoTo,
  onRetry,
  onSignIn,
  onAutoStep,
}: {
  error: Error
  words: FailureWords
  /** Where in the query the error is, counted from 1, when that is known. */
  character: number | null
  /** Whether the step is the automatic one. */
  autoStep: boolean
  onGoTo: (at: number) => void
  onRetry: () => void
  /** Back to the sign-in form. */
  onSignIn: () => void
  /** Clears an explicit step: the fix for a step too small for the range (running it again would be refused again). */
  onAutoStep: () => void
}) {
  const kind = errorKind(error)
  return (
    <FailureNotice words={words} server={serverWords(error, kind === 'query')} kind={kind} asking={false} onAgain={onRetry} onSignIn={onSignIn} focusAfter="[data-testid=run]" testId="error-state">
      {character !== null ? (
        <button className="vz-button" data-size="sm" onClick={() => onGoTo(character - 1)} data-testid="error-fix">
          Go to character {character}
        </button>
      ) : isStepTooSmall(error) && !autoStep ? (
        <button className="vz-button" data-size="sm" onClick={onAutoStep} data-testid="error-fix" data-focus-after="[data-testid=run]">
          Use the automatic step
        </button>
      ) : null}
    </FailureNotice>
  )
}

/** Before any query in this view: what will appear, and how to ask (FirstRun). Examples only where the data is known: the mock's, a recording's. */
function StartState({ mock }: { mock: boolean }) {
  const recorded = recording()?.examples ?? []
  const examples = recorded.length > 0 ? recorded : mock ? MOCK_EXAMPLES : []
  return (
    <section className="vz-start" data-testid="start-state" aria-labelledby="start-title">
      <h2 className="vz-section-title" id="start-title">
        No query yet
      </h2>
      <p>The answer to a PromQL query appears here as a chart, with a table, a text form and the API's JSON beside it.</p>
      <ol className="vz-steps">
        <li>
          <p>Type a query in the field above. Metric names, label names and label values complete from the data in the time range.</p>
        </li>
        <li>
          <p>
            Press Run query, or <span className="vz-kbd">{MOD}</span> <span className="vz-kbd">Enter</span>.
          </p>
        </li>
      </ol>
      {examples.length > 0 && (
        <>
          <p>{recorded.length > 0 ? 'Or open one of these on the recorded data:' : "Or open one of these on the mock's data:"}</p>
          <ul className="vz-links">
            {examples.map((ex) => (
              <li key={ex.q}>
                <Link to="/explore" search={{ q: ex.q }} className="vz-link" data-focus-after="[data-testid=run]">
                  {ex.title}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
