import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { errorKind, whyNotRead } from '../api/errors'
import { getMonitor, getRenderedAlerts, listMonitors, setAcknowledged, silenceMonitor, undoSilence, ACK_SCOPE, RulerApiError, type Acknowledgement, type Monitor, type MonitorDocument, type MonitorList, type RenderedAlerts } from '../api/monitors'
import { Chart, chartUnit, toSpec, type ChartSpec } from '../charts'
import { reservedStyle } from '../charts/Chart'
import { windowOf } from '../dashboards/model'
import { RangeControls, TimeRangeField } from '../explore/TimeRangeField'
import { Age, useWaiting } from '../explore/waiting'
import { isFrozen, now as clockNow } from '../lib/clock'
import { useClockSet } from '../lib/deviceClock'
import { useConnection } from '../lib/connection'
import { READ_EVERY_MS, useReadAgain } from '../lib/readAgain'
import { alignSeries, type SampleColumns } from '../lib/series'
import type { QueryWindow } from '../lib/step'
import { stepWords, type TimeSpec } from '../lib/time'
import { rangeWords } from '../lib/timeInput'
import { ReadFailure, serverWords } from '../shared/Failure'
import { useHasEarlier } from '../shared/earlier'
import { behindFor, Freshness, NotUpdated, OldDataBanner, saidAbove, StaysBecause, useBehind } from '../shared/Freshness'
import { useHeld, useLegendFocus, useReadingOf } from '../shared/held'
import { READ_FOR_MS, useRead } from '../shared/useRead'
import { Stopped, StoppedLine, WaitingLine } from '../shared/Waiting'
import { useCommands } from '../shell/commands'
import { useSession } from '../shell/session'
import { listKey } from './MonitorsListPage'
import { AppLink, placeOf } from '../shell/AppLink'
import { LIMITED_TEXT, useAskAgain } from '../shell/Limited'
import { RecordingRefusal } from '../shell/RecordingRefusal'
import { actionFailure, alertState, DEFAULT_RANGE, historyLines, isDone, lastChange, lastSilencer, lasted, leftOutWords, mayAct, messageRow, monitorText, monitorUnit, passedWord, ReadGuard, receiverWords, stateWords, telling, roomForNotified, tellingWords, thresholdWords, undoLeftMs, undoOpen, valueWords, when, who, withoutEnded, type Action, type MonitorsSearch, type Undo } from './model'
import { ChartFailure } from './ChartFailure'
import { InLine, Status, Words } from './Status'

/** The choices of "Silence…": Prometheus durations, as the API takes them, and as they are read. */
const DURATIONS: { spec: string; words: string; ms: number }[] = [
  { spec: '15m', words: '15 min', ms: 15 * 60_000 },
  { spec: '1h', words: '1 h', ms: 3_600_000 },
  { spec: '4h', words: '4 h', ms: 4 * 3_600_000 },
]

/** What the last write said is now true, until a read made after it is on screen. */
interface Override {
  acknowledged?: Acknowledgement | null
  silencedUntil?: number | null
}

/**
 * One monitor's document: read by this page, and again by itself, as `useRead` reads everything else. It keeps its own state because of
 * what a write says (`wrote`), which holds until a read made after it is on screen: the answer to a read that started before the latest
 * write describes the monitor as it was, and is not painted (`ReadGuard`).
 */
function useMonitorDocument(id: string) {
  const { client } = useSession()
  const guard = useRef(new ReadGuard()).current
  const [doc, setDoc] = useState<(MonitorDocument & { receivedAt: number }) | null>(null)
  const [override, setOverride] = useState<Override | null>(null)
  // The ruler's own rendering of the message (getRenderedAlerts): undefined while asked for, null when it could not be read.
  const [rendered, setRendered] = useState<RenderedAlerts | null | undefined>(undefined)
  const [error, setError] = useState<Error | null>(null)
  // Who waits for the read in flight: a person (the first one is somebody's), or nobody (the page made it by itself).
  const [reading, setReading] = useState<'person' | 'nobody' | null>('person')
  const [endedAt, setEndedAt] = useState(0)
  const latest = useRef<AbortController | null>(null)

  const read = useCallback(
    async (by: 'person' | 'nobody') => {
      latest.current?.abort()
      const own = (latest.current = new AbortController())
      const opts = { signal: own.signal, within: READ_FOR_MS }
      const stamp = guard.stamp()
      setReading(by)
      try {
        const d = await getMonitor(client, id, opts)
        if (own.signal.aborted) return
        // A write began since: this is the monitor before it.
        if (!guard.current(stamp)) return void read(by)
        setDoc({ ...d, receivedAt: clockNow() })
        setOverride(null)
        setError(null)
        // Asked only when there is a message to show: a template, and an alert that fired.
        if (d.monitor.message.includes('{{') && d.history.entries.some((e) => e.kind === 'firing')) {
          getRenderedAlerts(client, d.monitor.group, d.monitor.name, opts).then(
            (r) => !own.signal.aborted && setRendered(r),
            () => !own.signal.aborted && setRendered(null),
          )
        }
      } catch (e) {
        if (own.signal.aborted) return
        if (!guard.current(stamp)) return void read(by)
        setError(e as Error)
      } finally {
        if (latest.current === own && !own.signal.aborted) {
          setReading(null)
          setEndedAt(Date.now())
        }
      }
    },
    [client, id, guard],
  )
  useEffect(() => {
    void read('person')
    return () => latest.current?.abort()
  }, [read])
  useReadAgain(() => void read('nobody'), reading !== null, { every: doc || error ? READ_EVERY_MS : null, endedAt, error })

  /** A write is about to be sent: what is being read now describes the monitor before it. */
  const writing = useCallback(() => guard.bump(), [guard])
  /** What the answer to a write says is true at once; then the monitor is read again. */
  const wrote = useCallback(
    (next: Override) => {
      guard.bump()
      setOverride((o) => ({ ...o, ...next }))
      void read('nobody')
    },
    [guard, read],
  )
  const ask = useCallback(() => void read('person'), [read])
  const cancel = useCallback(() => {
    latest.current?.abort()
    setReading(null)
  }, [])
  return { doc, override, rendered, error, waiting: reading === 'person', cancelled: !doc && !error && reading === null, ask, cancel, writing, wrote }
}

export function MonitorPage({ id, search }: { id: string; search: MonitorsSearch }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { client, connectionId, session, me } = useSession()
  // A recording is read-only: no actions, and no words about what a visitor could do but may not.
  const recorded = isFrozen()
  const { doc, override, error, rendered, waiting, cancelled, ask, cancel, writing, wrote } = useMonitorDocument(id)
  // The recording does not hold this monitor: how many it does, for the sentence that says so (the list's own query, shared).
  const notHeld = !!error && !doc && errorKind(error) === 'recording'
  const recordedList = useQuery<MonitorList, Error>({ queryKey: listKey(connectionId, 'all'), queryFn: ({ signal }) => listMonitors(client, 'all', { signal }), enabled: notHeld, staleTime: 15_000 })
  const identity = session.status === 'in' ? session.identity : null

  // The name and state a list in this tab already has, shown before the monitor's own answer.
  const cachedList = useMemo<{ monitor: Monitor; at: number } | null>(() => {
    for (const [, list] of queryClient.getQueriesData<MonitorList>({ queryKey: ['monitors', connectionId] })) {
      const hit = list?.monitors.find((m) => m.id === id)
      if (hit) return { monitor: hit, at: list!.nowMs }
    }
    return null
  }, [queryClient, connectionId, id])
  const cached = cachedList?.monitor ?? null
  // The head first, and the rest of the page in the next frame: opening a monitor paints its name, state and actions at once.
  const [bodyReady, setBodyReady] = useState(false)
  useEffect(() => {
    const r = requestAnimationFrame(() => setBodyReady(true))
    return () => cancelAnimationFrame(r)
  }, [])

  // ---- the two actions
  const [busy, setBusy] = useState<Action | null>(null)
  const [failure, setFailure] = useState<{ action: Action; error: Error; at: number } | null>(null)
  const [undo, setUndo] = useState<Undo | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const [closedUndo, setClosedUndo] = useState<{ at: number; until: number | null } | null>(null)
  const [focusTo, setFocusTo] = useState<string | null>(null)
  const [tick, setTick] = useState(() => clockNow())
  const [textOpen, setTextOpen] = useState(false)
  const allowed = refused !== null ? false : mayAct(identity?.scopes ?? null)

  const base = doc?.monitor ?? cached
  const now = doc ? doc.nowMs + (tick - doc.receivedAt) : tick
  // The last silence that has ended since the monitor was read: it is not said of it any more.
  const ended = Math.max(0, ...[base?.silencedUntil, override?.silencedUntil, ...(base?.alerts.map((a) => a.silencedUntil) ?? [])].filter((t): t is number => typeof t === 'number' && t <= now))
  const monitor = useMemo<Monitor | null>(() => {
    const m = base && override ? { ...base, ...override } : base
    return m && withoutEnded(m, ended)
  }, [base, override, ended])
  const firing = monitor ? monitor.alerts.filter((a) => a.state === 'firing') : []
  useHasEarlier(!!doc)

  useEffect(() => {
    document.title = monitor ? `${monitor.name} · Monitors · viz` : 'Monitors · viz'
  }, [monitor?.name])

  // An action without an answer turns out to have been done: there is nothing left to say about it.
  useEffect(() => {
    if (failure && doc && doc.receivedAt > failure.at && errorKind(failure.error) === 'network' && isDone(failure.action, doc.monitor)) setFailure(null)
  }, [failure, doc])

  // The page's clock, for ages and the undo window: once a second, four times while an undo is open.
  useEffect(() => {
    const t = setInterval(
      () => {
        const n = clockNow()
        setTick(n)
        if (undo && !undoOpen(undo, id, n)) {
          setClosedUndo({ at: undo.undoUntil - undo.skewMs, until: undo.until })
          setUndo(null)
        }
      },
      undo ? 250 : 1000,
    )
    return () => clearInterval(t)
  }, [undo, id])

  useEffect(() => {
    if (!focusTo) return
    const el = document.querySelector<HTMLElement>(`[data-testid="${focusTo}"]`)
    if (el) {
      el.focus()
      setFocusTo(null)
    }
  }, [focusTo, override, undo, busy, doc])

  // The page is read again and so is its chart: one press, one moment (APP-F3).
  const [refreshes, setRefreshes] = useState(0)
  const refresh = useCallback(() => {
    ask()
    setRefreshes((n) => n + 1)
  }, [ask])

  const act = useCallback(
    async (action: Action, duration?: string) => {
      // Never sent: a key that may not act, an action already running, nothing to act on.
      if (allowed === false || busy !== null || !monitor) return
      if (action === 'undo' && !undoOpen(undo, monitor.id, clockNow())) return
      setBusy(action)
      setFailure(null)
      writing()
      // What the answer says is shown at once, and the monitor is read again; the next action need not wait for that (APP-F10).
      const said = (next: Override) => {
        wrote(next)
        void queryClient.invalidateQueries({ queryKey: ['monitors', connectionId] })
      }
      try {
        if (action === 'acknowledge' || action === 'unacknowledge') {
          const r = await setAcknowledged(client, monitor.id, action === 'acknowledge')
          setFocusTo(action === 'acknowledge' ? 'unacknowledge' : 'acknowledge')
          // The first acknowledgement stands: one already there keeps who took it.
          said({ acknowledged: action === 'acknowledge' ? (monitor.acknowledged ?? r) : null })
        } else if (action === 'silence') {
          const r = await silenceMonitor(client, monitor.id, duration ?? '1h')
          const skew = doc ? doc.nowMs - doc.receivedAt : 0
          setClosedUndo(null)
          setUndo(r.undoToken && r.undoUntil ? { monitor: monitor.id, token: r.undoToken, undoUntil: r.undoUntil, until: r.until, skewMs: skew } : null)
          setFocusTo(r.undoToken ? 'undo' : 'silence')
          said({ silencedUntil: r.until ?? monitor.silencedUntil })
        } else if (action === 'undo' && undo) {
          await undoSilence(client, undo.token)
          setUndo(null)
          setFocusTo('silence')
          said({ silencedUntil: null })
        }
      } catch (e) {
        // Nothing on screen changes: the control comes back with what happened under it.
        const err = e as Error
        setFailure({ action, error: err, at: clockNow() })
        // No answer is no refusal: whether it was done, the monitor itself says.
        if (errorKind(err) === 'network') wrote({})
        if (err instanceof RulerApiError && err.status === 403) setRefused(err.message)
        if (action === 'undo' && err instanceof RulerApiError && err.status === 410 && undo) {
          setClosedUndo({ at: undo.undoUntil - undo.skewMs, until: undo.until })
          setUndo(null)
        }
      } finally {
        setBusy(null)
      }
    },
    [allowed, busy, monitor, undo, client, doc, writing, wrote, queryClient, connectionId],
  )

  // Deleted, or no longer this key's to read: what is on screen is of the past, so nothing can be done to it from here.
  const past = error !== null && behindFor(error) !== 'time'
  const behind = useBehind(doc ? error : null)
  useCommands(
    'monitor',
    [
      ...(!recorded && !past && allowed !== false && firing.length > 0 && !monitor?.acknowledged ? [{ id: 'mon-ack', group: 'View' as const, title: 'Acknowledge this monitor', keywords: 'take ack', run: () => void act('acknowledge') }] : []),
      ...(!recorded && !past && allowed !== false && firing.length > 0 && monitor?.silencedUntil == null ? [{ id: 'mon-silence', group: 'View' as const, title: 'Silence this monitor for 1 h', keywords: 'mute snooze', run: () => void act('silence', '1h') }] : []),
      ...(recorded || past ? [] : [{ id: 'mon-refresh', group: 'View' as const, title: 'Refresh this monitor', keywords: 'read again reload', run: refresh }]),
      { id: 'mon-list', group: 'Navigation', title: 'Go to the list of monitors', run: () => void navigate({ to: '/monitors', search: {} }) },
    ],
    `${past}/${allowed}/${firing.length}/${!!monitor?.acknowledged}/${monitor?.silencedUntil ?? ''}/${busy}`,
  )

  const wait = useWaiting(waiting && !doc && !error)
  const from = search.from ?? DEFAULT_RANGE.from
  const to = search.to ?? DEFAULT_RANGE.to
  const onRange = useCallback((f: TimeSpec, t: TimeSpec) => void navigate({ to: '/monitors', search: (prev) => ({ ...prev, from: f, to: t }), resetScroll: false, replace: true }), [navigate])

  // ---- there is nothing to show: it could not be read, or the wait for it was ended
  if ((error || cancelled) && !doc) {
    const toList = (
      <Link to="/monitors" search={{}} className="vz-link" data-testid="to-list">
        See every monitor
      </Link>
    )
    return (
      <div className="vz-page" data-testid="monitor-page">
        <header className="vz-page-head">
          <div>
            <h1 className="vz-page-title">{monitor?.name ?? 'Monitor'}</h1>
          </div>
        </header>
        {!error ? (
          <Stopped onAgain={ask} />
        ) : notHeld ? (
          <RecordingRefusal error={error} what="monitor" count={recordedList.data?.total ?? null} testId="monitor-refused">
            {toList}
          </RecordingRefusal>
        ) : (
          <ReadFailure error={error} what="monitor" asking={waiting} onAgain={ask} testId="monitor-error">
            {toList}
          </ReadFailure>
        )}
      </div>
    )
  }

  const gone = past && behindFor(error) === 'gone'
  // When the monitor was last read, by its own clock, while it cannot be read: nothing said of it goes past that.
  const seenAt = behind ? (doc ? doc.nowMs : (cachedList?.at ?? null)) : null
  const stateLine = monitor ? stateWords(monitor, now, true, seenAt) : null
  const silencer = doc ? lastSilencer(doc) : null
  const changed = doc ? lastChange(doc.history.entries) : null
  // Who has been told of this firing. Before the monitor's own answer there is no history to say whether a notification arrived.
  const told = monitor ? tellingWords(monitor, telling(monitor, doc?.history.entries ?? null), now, gone, seenAt) : []
  const leftOut = monitor ? leftOutWords(monitor, gone) : null
  const room = monitor && !doc ? roomForNotified(monitor, now) : null
  const doneText = monitor?.acknowledged ? `Acknowledged by ${who(monitor.acknowledged, me)} at ${when(monitor.acknowledged.at, now)}` : null
  const undoShown = !!monitor && undoOpen(undo, monitor.id, tick)
  // Undo pressed after the API's own window: one notice says it, and the line about the window is not said again under it.
  const lateUndo = failure?.action === 'undo' && failure.error instanceof RulerApiError && failure.error.status === 410 && closedUndo ? closedUndo : null
  const fired = doc ? [...doc.history.entries].reverse().find((e) => e.kind === 'firing') : undefined
  // The message as the ruler renders it for the alert of the latest firing entry, or filled in here and said so (messageRow).
  const message = monitor && monitor.message.includes('{{') ? messageRow(monitor.message, fired, rendered, !!doc) : null

  return (
    <div className="vz-page" data-testid="monitor-page" data-monitor={id}>
      {doc && (
        <OldDataBanner error={error} at={doc.receivedAt} what="monitor">
          <Link to="/monitors" search={{}} className="vz-link" data-testid="to-list">
            See every monitor
          </Link>
        </OldDataBanner>
      )}
      <header className="vz-page-head">
        <div>
          <h1 className="vz-page-title" data-testid="monitor-title">
            {monitor?.name ?? 'Monitor'}
          </h1>
          {/* While the monitor is asked for, the head keeps its final shape (PageHeader): its kind as the title, the state line and two lines of sub-line waiting, and a row for its actions (review m1). */}
          <p className="vz-page-state" data-testid="monitor-state" data-state={monitor?.state} data-waiting={stateLine ? undefined : ''}>
            {stateLine ? (
              <>
                <span className="vz-mark" data-state={stateLine.mark || undefined} data-testid="monitor-mark" />
                <Words words={stateLine} />
              </>
            ) : null}
          </p>
          {leftOut && (
            <p className="vz-page-sub">
              <InLine words={leftOut} testId="left-out" />
            </p>
          )}
          <p className="vz-page-sub" data-lines="2" data-waiting={monitor ? undefined : ''} data-testid="monitor-sub">
            {monitor ? (
              <>
                {/* What went wrong first, with its mark: somebody who should know does not. */}
                {told.filter((t) => t.mark).map((t, i) => (
                  <Fragment key={i}>
                    <InLine words={t} testId="not-notified" />{' '}
                  </Fragment>
                ))}
                {firing.length > 0 && !monitor.acknowledged ? 'Not acknowledged. ' : ''}
                {told.filter((t) => !t.mark).map((t, i) => (
                  <Fragment key={i}>
                    <Words words={t} />{' '}
                  </Fragment>
                ))}
                {room && (
                  <span className="is-reserved" aria-hidden="true">
                    <Words words={room} />
                  </span>
                )}
                {/* A recording is never read again: when it was read is the notice's instant, so it is not said here. */}
                {(doc || cachedList) && !recorded ? <Freshness at={doc ? doc.receivedAt : cachedList!.at} error={doc ? error : null} /> : null}
              </>
            ) : null}
          </p>
        </div>
        {/* While it is asked for, the row of actions is reserved and holds no button: which actions the monitor has is not known yet, and a
            button drawn now would stand where Acknowledge lands when it arrives (second review, N1). A recording has no actions, and only
            says who has the monitor. */}
        {!monitor && !recorded && (
          <div className="vz-notice-group" data-testid="monitor-actions">
            <div className="vz-controls" data-waiting="" />
          </div>
        )}
        {recorded && doneText && (
          <span className="vz-status" data-state="ack" data-testid="ack-done-words">
            {doneText}
          </span>
        )}
        {monitor && !recorded && !past && (
          <div className="vz-notice-group" data-testid="monitor-actions">
            <div className="vz-controls">
              {firing.length > 0 && (
                <>
                  {monitor.acknowledged ? (
                    <span className="vz-done" data-testid="ack-done">
                      <span className="vz-status" data-state="ack" data-testid="ack-done-words">
                        {doneText}
                      </span>
                      <button className="vz-button" data-size="sm" onClick={() => void act('unacknowledge')} aria-busy={busy === 'unacknowledge'} aria-disabled={allowed === false || undefined} aria-describedby={allowed === false ? 'act-why' : undefined} data-testid="unacknowledge">
                        Remove acknowledgement
                      </button>
                    </span>
                  ) : (
                    <button className="vz-button" data-tone="green" onClick={() => void act('acknowledge')} aria-busy={busy === 'acknowledge'} aria-disabled={allowed === false || undefined} aria-describedby={allowed === false ? 'act-why' : undefined} data-testid="acknowledge">
                      Acknowledge
                    </button>
                  )}
                  {monitor.silencedUntil !== null ? (
                    <span className="vz-done" data-testid="silence-done">
                      <span className="vz-status" data-state="silenced" data-testid="silence-done-words">
                        Silenced{silencer ? ` by ${who(silencer, me)}` : ''} until {when(monitor.silencedUntil, now)}
                      </span>
                      {undoShown && (
                        <button className="vz-button" data-size="sm" onClick={() => void act('undo')} aria-busy={busy === 'undo'} data-testid="undo">
                          Undo
                        </button>
                      )}
                    </span>
                  ) : (
                    <SilenceMenu disabled={allowed === false} busy={busy === 'silence'} now={now} onSilence={(d) => void act('silence', d)} />
                  )}
                </>
              )}
              <button className="vz-button" onClick={refresh} aria-busy={waiting && !!doc} data-testid="refresh">
                Refresh
              </button>
            </div>
            {failure && (
              <div className="vz-notice" role="alert" data-testid="action-failure">
                <span className="vz-mark" data-state="critical" />
                {lateUndo ? (
                  // Undo pressed after the API's window (M-M1): said once, in the app's words and times.
                  <p data-testid="action-failure-words">
                    Too late to undo{monitor.silencedUntil ? <>: the silence ends at <time className="vz-qty">{when(monitor.silencedUntil, now)}</time></> : null}.
                  </p>
                ) : (
                  <p>
                    <span data-testid="action-failure-words">{actionFailure(failure.action, failure.error, !!doc && doc.receivedAt > failure.at)}</span>
                    {serverWords(failure.error) && (
                      <span className="vz-help wrap-anywhere" data-testid="server-words">
                        {serverWords(failure.error)}
                      </span>
                    )}
                  </p>
                )}
                {!(failure.error instanceof RulerApiError && (failure.error.status === 403 || failure.error.status === 410)) && (
                  <button className="vz-button" data-size="sm" onClick={() => void act(failure.action)} data-testid="action-retry">
                    Try again
                  </button>
                )}
                <button className="vz-button" data-size="sm" data-quiet="" onClick={() => setFailure(null)} data-testid="action-dismiss">
                  Dismiss
                </button>
              </div>
            )}
            {allowed === false && firing.length > 0 && (
              <p className="vz-help" id="act-why" data-testid="act-why">
                To acknowledge or silence, sign in with a key that has the <span className="vz-code">{ACK_SCOPE}</span> scope.
              </p>
            )}
            {undo && undoShown && (
              <p className="vz-help" data-testid="undo-window">
                You can undo this for <span className="vz-qty">{Math.floor(undoLeftMs(undo, tick) / 1000)} s</span>.
              </p>
            )}
            {!undoShown && !lateUndo && closedUndo && monitor.silencedUntil !== null && (
              <p className="vz-help" data-testid="undo-closed">
                The silence ends at <time className="vz-qty">{when(monitor.silencedUntil, now)}</time> and can no longer be undone here.
              </p>
            )}
            {firing.length === 0 && (
              <p className="vz-help" data-testid="nothing-to-act">
                You can acknowledge or silence this monitor when it fires.
              </p>
            )}
          </div>
        )}
      </header>

      {!monitor || !bodyReady ? (
        <section className="vz-panel-body" aria-busy="true" data-testid="monitor-waiting">
          <WaitingLine wait={wait} words="Loading the monitor." onCancel={cancel} focusAfter="[data-testid=try-again]" />
        </section>
      ) : (
        <div className="vz-split">
          <div>
            <MonitorChart monitor={monitor} from={from} to={to} onRange={onRange} refreshes={refreshes} readAt={doc && behind ? doc.receivedAt : null} past={past} />
            <section className="vz-section" aria-labelledby="alerts-title" data-testid="monitor-alerts">
              <h2 className="vz-section-title" id="alerts-title">
                Alerts
              </h2>
              {monitor.alerts.length === 0 ? (
                <p className="vz-text">{monitor.state === 'error' ? 'None: the query fails, so nothing is compared with the threshold.' : 'No alerts.'}</p>
              ) : (
                <>
                  <p className="vz-table-caption">
                    <span className="vz-qty">{monitor.alerts.length}</span> {monitor.alerts.length === 1 ? 'alert' : 'alerts'}, oldest first.
                  </p>
                  <div className="vz-table-wrap">
                    <table className="vz-table" data-fold="wide" role="table">
                      <thead>
                        <tr role="row">
                          <th role="columnheader" className="vz-label">
                            Labels
                          </th>
                          <th role="columnheader" className="vz-label" data-priority="1">
                            State
                          </th>
                          <th role="columnheader" className="vz-label">
                            Value
                          </th>
                          <th role="columnheader" className="vz-label">
                            Acknowledged
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {monitor.alerts.map((a) => (
                          <tr role="row" key={a.fingerprint} data-testid="alert-row" data-fingerprint={a.fingerprint}>
                            <td role="cell" data-key="" className="cell-wrap">
                              {Object.entries(a.labels)
                                .filter(([k]) => k !== 'alertname')
                                .map(([k, v]) => `${k}=${v}`)
                                .join(', ') || 'no labels'}
                            </td>
                            <td role="cell" data-label="State" data-priority="1" className="cell-wrap">
                              <Status
                                words={{
                                  mark: a.silencedUntil ? 'silenced' : a.acknowledged ? 'ack' : a.state === 'firing' ? 'critical' : 'warn',
                                  parts: [{ text: alertState(a, seenAt !== null) }, { text: when(a.firingSince ?? a.activeAt, now), qty: true }, ...(a.silencedUntil ? [{ text: ', silenced until ' }, { text: when(a.silencedUntil, now), qty: true }] : [])],
                                }}
                              />
                            </td>
                            <td role="cell" data-label="Value">
                              {a.noData ? 'no data' : valueWords(a.value, monitor)}
                            </td>
                            <td role="cell" data-label="Acknowledged" data-testid="alert-ack">
                              {a.acknowledged ? `By ${who(a.acknowledged, me)} at ${when(a.acknowledged.at, now)}` : a.state === 'firing' ? 'Nobody yet' : 'Not firing yet'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </section>
          </div>
          <div>
            <section className="vz-section" aria-labelledby="definition-title" data-testid="monitor-definition">
              <h2 className="vz-section-title" id="definition-title">
                What it watches
              </h2>
              <dl className="vz-kv">
                {monitor.message.includes('{{') ? (
                  // Both rows from the first frame (the history that fills the first arrives with the monitor's own answer), so nothing under them moves.
                  <>
                    <dt data-testid="message-label">
                      {message?.kind === 'ruler'
                        ? message.at !== null
                          ? `Message at ${when(message.at, now)}`
                          : 'Message'
                        : message?.kind === 'here'
                          ? `Message, estimated from the value at ${when(message.at, now)}`
                          : 'Message'}
                    </dt>
                    <dd data-testid="message-sent" data-source={message?.kind}>
                      {message?.text}
                    </dd>
                    <dt>Message template</dt>
                    <dd data-testid="message-template">{monitor.message}</dd>
                  </>
                ) : (
                  <>
                    <dt>Message</dt>
                    <dd>{monitor.message || 'none'}</dd>
                  </>
                )}
                <dt>Description</dt>
                <dd>{monitor.description || 'none'}</dd>
                <dt>Runbook</dt>
                <dd>
                  <Runbook text={monitor.runbookUrl} />
                </dd>
                <dt>Threshold</dt>
                {/* A detector's threshold is a sentence, and only a quantity is kept on one line: as one, it left a phone's screen (APP-F17). */}
                <dd data-testid="threshold-text">
                  <span className={monitor.condition ? 'vz-qty' : undefined}>{thresholdWords(monitor, false) ?? 'in the query'}</span>
                </dd>
                <dt>Fires after</dt>
                <dd>{monitor.forMs ? lasted(monitor.forMs) : 'at once'}</dd>
                <dt>If no data</dt>
                <dd>{monitor.noData === 'alerting' ? `fires after ${lasted(monitor.noDataForMs || monitor.forMs || 60_000)}` : monitor.noData === 'keep' ? 'keeps its last state' : 'resolves'}</dd>
                <dt>Receiver</dt>
                <dd>{receiverWords(monitor)}</dd>
                <dt>Owner</dt>
                <dd>{monitor.owner || 'nobody'}</dd>
                <dt>Checked</dt>
                <dd>
                  every {lasted(monitor.intervalMs || 60_000)}
                  {monitor.lastEvaluationMs ? (
                    <>
                      , last at <time className="vz-qty">{when(monitor.lastEvaluationMs, now)}</time>
                    </>
                  ) : null}
                </dd>
                {monitor.lastError && (
                  <>
                    <dt>Last error</dt>
                    <dd data-testid="last-error">{monitor.lastError}</dd>
                  </>
                )}
                <dt>Changed</dt>
                <dd>{changed ? `${changed.kind === 'created' ? 'Created by' : 'By'} ${who(changed, me)}, ${when(changed.at, now)}` : doc ? 'Not in its history' : 'Loading'}</dd>
              </dl>
            </section>
          </div>
        </div>
      )}
      {monitor && bodyReady && (
        // Under both columns: the history arrives with the monitor's own answer, and nothing that is already on screen is below it.
        <div className="vz-sections">
            <section className="vz-section" aria-labelledby="history-title" data-testid="monitor-history">
              <h2 className="vz-section-title" id="history-title">
                History, newest first
              </h2>
              {doc ? (
                <>
                  <ol className="vz-timeline">
                    {historyLines(doc, me).map((h, i, all) => (
                      // Counted from the oldest: a new line at the top leaves the others the elements they are, with what is selected in them.
                      <li key={doc.history.dropped + all.length - i} data-testid="history-line">
                        <time className="vz-qty">{when(h.at, now)}</time>
                        <span className="vz-mark" data-state={h.mark || undefined} />
                        <p>{h.sentence}</p>
                      </li>
                    ))}
                  </ol>
                  {doc.history.dropped > 0 && <p className="vz-secondary">{doc.history.dropped} older entries are not kept: a monitor's history has 200.</p>}
                </>
              ) : (
                <p className="vz-secondary">Loading the history.</p>
              )}
            </section>
            {doc && (
              <details className="vz-details" data-testid="monitor-text" onToggle={(e) => setTextOpen((e.target as HTMLDetailsElement).open)}>
                <summary>Text form of this monitor</summary>
                {/* Written when opened: a closed disclosure holds no well to scroll or focus. */}
                {textOpen && (
                  <pre className="vz-query code-scroll is-prose" tabIndex={0} aria-label="Text form of this monitor" data-testid="monitor-digest">
                    {monitorText({ ...doc, monitor }, me, now, doneText, seenAt, gone)}
                  </pre>
                )}
              </details>
            )}
        </div>
      )}
    </div>
  )
}

/** "Silence…": a menu that confirms a cautionary choice (Menu): the durations, what will happen, and the yellow button that does it. */
function SilenceMenu({ disabled, busy, now, onSilence }: { disabled: boolean; busy: boolean; now: number; onSilence: (duration: string) => void }) {
  const [open, setOpen] = useState(false)
  const [choice, setChoice] = useState(DURATIONS[1]!)
  const anchor = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      if (!anchor.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        opener.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    anchor.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  // Where it opens (Menu): under the button, left edges aligned; right edges aligned when there is no room to the right; above
  // when there is no room below and there is above. Measured before the frame that shows it, and again when the window changes
  // (a zoom), so it never runs past the window's edge (review round 4, M-B2). The sheet (a coarse pointer below 640 px) is the
  // screen's width whatever these say.
  const [place, setPlace] = useState<{ end: boolean; flip: boolean }>({ end: false, flip: false })
  useLayoutEffect(() => {
    if (!open) return
    const measure = () => {
      const a = anchor.current
      const menu = a?.querySelector<HTMLElement>('.vz-menu')
      if (!a || !menu) return
      const box = a.getBoundingClientRect()
      const w = menu.offsetWidth
      const h = menu.offsetHeight
      const width = document.documentElement.clientWidth
      const height = document.documentElement.clientHeight
      const end = box.left + w > width && box.right - w >= 0
      const flip = box.bottom + h > height && box.top - h >= 0
      setPlace((p) => (p.end === end && p.flip === flip ? p : { end, flip }))
    }
    measure()
    addEventListener('resize', measure)
    return () => removeEventListener('resize', measure)
  }, [open])
  return (
    <div className="vz-menu-anchor" ref={anchor}>
      <button
        ref={opener}
        className="vz-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-busy={busy}
        aria-disabled={disabled || undefined}
        aria-describedby={disabled ? 'act-why' : undefined}
        onClick={() => {
          if (!disabled && !busy) setOpen((o) => !o)
        }}
        data-testid="silence"
      >
        Silence…
      </button>
      <div className="vz-menu" role="menu" aria-label="Silence for" data-open={open ? '' : undefined} data-align={open && place.end ? 'end' : undefined} data-flip={open && place.flip ? '' : undefined} data-testid="silence-menu">
        {DURATIONS.map((d) => (
          <button key={d.spec} role="menuitemradio" aria-checked={choice.spec === d.spec} onClick={() => setChoice(d)} data-duration={d.spec}>
            {d.words}
          </button>
        ))}
        <div role="separator" />
        <p className="vz-menu-note">
          No notifications until <span className="vz-qty">{when(now + choice.ms, now)}</span>. The monitor keeps checking, and its history shows who silenced it.
        </p>
        <div className="vz-controls">
          <button
            className="vz-button"
            data-tone="yellow"
            onClick={() => {
              setOpen(false)
              onSilence(choice.spec)
            }}
            data-testid="silence-confirm"
          >
            Silence for {choice.words}
          </button>
        </div>
      </div>
    </div>
  )
}

/** An answer of the monitor's query. */
interface Samples {
  /** The range as the address writes it: two answers for one are the same picture, moved on. */
  range: string
  series: readonly SampleColumns[]
  window: QueryWindow
  receivedAt: number
}
/** What the chart draws of it, with the monitor's threshold and marks. */
interface Picture extends Samples {
  spec: ChartSpec
}
/** A series up to `end` (epoch seconds), without what is later. */
function before(s: SampleColumns, end: number): SampleColumns {
  let n = s.times.length
  while (n > 0 && s.times[n - 1]! > end) n--
  return { metric: s.metric, times: Array.from(s.times).slice(0, n), values: Array.from(s.values).slice(0, n) }
}
const sameRange = (was: Picture | null, next: Picture | null) => was !== null && was.range === next?.range

/** Under the chart, when it draws no threshold: what decides that the monitor fires, and what the chart shows of it. */
const DECIDES: Record<Exclude<Monitor['decides'], 'threshold'>, string> = {
  detector: 'This monitor compares each series with its own past, so there is no threshold to draw. The chart shows every series it watches.',
  limits: "This monitor's limits are its detector's, so none is drawn. The chart shows every series it watches.",
  objective: 'This monitor fires when an error budget is used up too fast, so there is no threshold to draw. The chart shows what each check counts.',
  query: 'The threshold is part of the query, so the chart shows only the series that pass it.',
}

/**
 * The monitor's query over a range around now, with its threshold, when it went past it and when it fired. It is read again with the
 * page (`refreshes`) and by itself while its range ends now, so that it is as new as what stands above it (APP-F3).
 * `readAt`: when the monitor was last read, while it cannot be: whether it has fired since is not known, so the band ends there. `past`: it
 * will not be read again, so the chart is not either, and shows nothing later than the rest of the page.
 */
// Memoised: the page renders again every second (its clock) and with every read; the chart's section only when the monitor or the range changes.
const MonitorChart = memo(function MonitorChart({ monitor, from, to, onRange, refreshes, readAt, past }: { monitor: Monitor; from: TimeSpec; to: TimeSpec; onRange: (f: TimeSpec, t: TimeSpec) => void; refreshes: number; readAt: number | null; past: boolean }) {
  const { client, connectionId, signOut } = useSession()
  const { told } = useConnection()
  const query = monitor.query ?? monitor.expr
  // The step is the range's; "now" is read anew for every read.
  const step = useMemo(() => windowOf(from, to, clockNow() / 1000)?.step ?? null, [from, to])
  const chart = useRead<Samples>({
    key: ['monitor-chart', connectionId, monitor.id, query, from, to],
    enabled: step !== null && !past,
    keepPrevious: true,
    every: step !== null && to.startsWith('now') ? Math.max(READ_EVERY_MS, step * 1000) : null,
    read: async (opts) => {
      const window = windowOf(from, to, clockNow() / 1000)!
      const r = await client.queryRangeMatrix(query, window.start, window.end, window.step, opts)
      return { range: `${from} ${to}`, series: r.matrix.series, window, receivedAt: clockNow() }
    },
  })
  const { data: samples, error, ask } = chart
  const behind = useBehind(error, to.startsWith('now')) || past
  /** Nothing later than this is drawn. */
  const cut = past ? readAt : null
  const wait = useWaiting(chart.waiting)

  // The unit of the query, as the list and the history write its values (M-M2): its condition's, its message's, or the query's own.
  const unit = monitorUnit(monitor)
  const thresholdLabel = monitor.condition ? `${thresholdWords(monitor, false)} threshold` : ''
  // Primitives, not the condition object: each read of the monitor parses a new one, and a new object would redraw the chart (M-B1).
  const { activeAt, firingSince, name } = monitor
  const threshold = monitor.condition?.threshold ?? null
  const op = monitor.condition?.op ?? ''
  const below = op.startsWith('<')
  const began = passedWord(op)
  const next = useMemo<Picture | null>(() => {
    if (!samples || samples.series.length === 0) return null
    const { start, step } = samples.window
    const end = cut === null ? samples.window.end : Math.max(start, Math.min(samples.window.end, start + Math.floor((cut / 1000 - start) / step) * step))
    const series = end === samples.window.end ? samples.series : samples.series.map((s) => before(s, end))
    const firedUntil = Math.min(end * 1000, readAt ?? Infinity)
    const nowMs = clockNow()
    return {
      ...samples,
      receivedAt: Math.min(samples.receivedAt, cut ?? Infinity),
      spec: {
        ...toSpec({ data: alignSeries(series, start, end, step), start, step, unit: chartUnit(unit), query: name }),
        ...(threshold !== null ? { threshold: { value: threshold, label: thresholdLabel, below } } : {}),
        ...(firingSince !== null ? { spans: [{ from: firingSince, to: firedUntil, label: `Firing since ${when(firingSince, nowMs)}` }] } : {}),
        markers: [...(activeAt !== null ? [{ t: activeAt, label: `${began} ${when(activeAt, nowMs)}` }] : []), ...(firingSince !== null ? [{ t: firingSince, label: `Fired ${when(firingSince, nowMs)}` }] : [])],
      },
    }
  }, [samples, unit, name, activeAt, firingSince, threshold, below, began, thresholdLabel, readAt, cut])

  // A newer picture waits while somebody has the crosshair on this one or has zoomed into it, unless they asked for it.
  const region = useRef<HTMLDivElement>(null)
  const isRead = useReadingOf(region)
  const zoomed = useRef(false)
  const wanted = useRef(false)
  const busy = useCallback(() => !wanted.current && (zoomed.current || isRead()), [isRead])
  const drawn = useHeld(next, sameRange, busy)
  useLegendFocus(region, drawn)
  useEffect(() => {
    wanted.current = false
  }, [drawn])
  const askNow = useRef(ask)
  useEffect(() => {
    askNow.current = ask
  })
  useEffect(() => {
    if (refreshes === 0) return
    wanted.current = true
    askNow.current()
  }, [refreshes])

  useClockSet(ask)

  const shown: Samples | null = drawn ?? samples ?? null
  const why = error && !past && !saidAbove(error, told) ? whyNotRead(error) : null
  // When a query refused for a recording's limit is asked again; null: it is no such refusal.
  const againAt = useAskAgain(error, ask)
  const failure = error && <ChartFailure error={error} againAt={againAt} asking={chart.waiting} onAgain={ask} onSignIn={() => signOut(errorKind(error) === 'auth' ? 'refused' : 'left')} />
  // One series reserved (a monitor's query usually draws one), or what this view drew last.
  const place = { '--legend-rows': 1, '--legend-notes': 0, ...reservedStyle(`monitor:${monitor.id}`) } as CSSProperties
  return (
    <section className="vz-panel" aria-labelledby="chart-title" aria-busy={chart.waiting} data-testid="monitor-chart" data-state={chart.waiting ? 'waiting' : againAt !== null ? 'limited' : error && !shown ? 'failed' : drawn ? 'drawn' : shown ? 'empty' : 'idle'}>
      <div className="vz-panel-head">
        <h2 className="vz-panel-title" id="chart-title">
          {monitor.condition ? 'Query and threshold' : 'Query'}
        </h2>
        <span className="vz-panel-meta" data-testid="chart-meta">
          {chart.previous && shown ? (
            <>
              <span className="vz-panel-note" data-testid="chart-previous">
                Showing {rangeWords(shown.window.start, shown.window.end, clockNow())}, the previous range
              </span>
              {behind && !chart.waiting && <NotUpdated since={shown.receivedAt} why={why} />}
            </>
          ) : shown ? (
            <>
              <span>
                every <span className="vz-qty">{stepWords(shown.window.step)}</span>
              </span>
              {behind ? (
                <NotUpdated since={shown.receivedAt} why={why} />
              ) : (
                <Age at={shown.receivedAt} />
              )}
            </>
          ) : (
            <span className="is-reserved">every 30 s</span>
          )}
        </span>
      </div>
      {/* Another range is not read either once the monitor is gone. */}
      {!past && (
        <div className="vz-stack">
          <RangeControls from={from} to={to} onChange={onRange} shown={null} />
          <div className="vz-dashboard">
            <div className="vz-grid">
              <TimeRangeField from={from} to={to} onChange={onRange} heldAt={behind && shown ? shown.receivedAt : null} />
            </div>
          </div>
        </div>
      )}
      {/* The query wraps (o6): nothing of it is behind a sideways scroll that nothing on screen points to. */}
      <pre className="vz-query is-prose" aria-label="The monitor's query" data-testid="monitor-query">
        {query}
      </pre>
      {shown && !past && !chart.waiting && againAt === null && <StaysBecause error={error} earlier={chart.previous} onAgain={ask} focusAfter="[data-testid=time-from]" />}
      <div className="vz-panel-body" data-view="chart" ref={region}>
        <WaitingLine wait={wait} words="Loading the chart." onCancel={chart.cancel} focusAfter="[data-testid=try-again], [data-testid=time-from]" testId="chart-progress" />
        {chart.cancelled && shown && <StoppedLine words="This is the previous range." onAgain={ask} focusAfter="[data-testid=time-from]" />}
        {error && !shown ? (
          // A query that waits for a limit is asked again by itself, so the chart comes by itself too: its place is held.
          againAt !== null ? (
            <div className="vz-chart" style={place}>
              {failure}
            </div>
          ) : (
            failure
          )
        ) : drawn ? (
          <Chart spec={drawn.spec} view={`monitor:${monitor.id}`} textFormId="monitor-chart-text" error={error && againAt !== null ? { title: error.message, node: failure } : null} parked={false} onShownRange={(range) => void (zoomed.current = range !== null)} />
        ) : shown ? (
          <div className="vz-empty" role="status" data-testid="chart-empty">
            <p className="vz-empty-title">The query returned no series</p>
            {monitor.noData === 'alerting' && <p>This monitor fires when there is no data.</p>}
          </div>
        ) : chart.cancelled ? (
          <Stopped onAgain={ask} />
        ) : past ? (
          <p className="vz-secondary">The chart had not loaded.</p>
        ) : (
          <div className="vz-chart" style={place} data-testid="chart-reserved" />
        )}
      </div>
      {monitor.decides !== 'threshold' && (
        <p className="vz-secondary" data-testid="chart-decides">
          {DECIDES[monitor.decides]}
        </p>
      )}
      <details className="vz-details" data-testid="chart-text">
        <summary>The chart as text</summary>
        {againAt !== null && !drawn && <p data-testid="chart-text-limited">{LIMITED_TEXT}</p>}
        <ul className="vz-text-form" id="monitor-chart-text" />
      </details>
      <ul className="vz-links">
        <li>
          <Link to="/explore" search={{ q: query, from, to }} className="vz-link" data-testid="open-in-explore">
            Open in Explore
          </Link>
        </li>
      </ul>
    </section>
  )
})

/** A monitor's runbook: a link when an address was written for it, else what was written, as text. */
function Runbook({ text }: { text: string }) {
  const address = text.trim()
  if (placeOf(address, '') === null) return <>{text || 'none'}</>
  return (
    <AppLink href={address} testId="runbook">
      Open the runbook
    </AppLink>
  )
}
