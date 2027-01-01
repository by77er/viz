/**
 * What each panel of the dashboard on screen holds, and the requests that fill it.
 *
 * One store per dashboard page. Every request goes through the app's API client (`PromClient`)
 * and through one `Limiter` (six in flight, in total); a load is one generation of a `Loader`
 * (scheduler.ts), so a change of range or of a variable cancels what is in flight and nothing it
 * still answers is ever put into a panel.
 *
 * A panel's state is an immutable object, replaced when it changes, and each panel subscribes
 * to its own: an answer for one panel renders that panel and nothing else.
 *
 * Two kinds of loads. One somebody asked for (`load`: another range, other values, Refresh): every
 * panel says that it waits. One the page makes by itself (`again`, design/DECISIONS.md D122): no
 * panel says anything, what is drawn stays until its next answer can be drawn without being
 * noticed (later.ts), and a panel that cannot be read again keeps its figures and says how old
 * they are.
 */
import { PromApiError, type PromClient } from '../api/client'
import { errorKind, isLimited, LIMITED_RETRY_MS, whyNotRead, type ErrorKind } from '../api/errors'
import type { PromQueryData } from '../api/types'
import type { SampleColumns } from '../lib/series'
import type { QueryWindow } from '../lib/step'
import { Later, Rest } from './later'
import type { ResolvedDashboard } from './model'
import { Limiter, Loader, type PanelOutcome, type PanelRequest } from './scheduler'
import { now as clockNow } from '../lib/clock'

/** What a load asks, apart from the moment: the dashboard's revision, the range as written and the variable values. */
export interface Question {
  revision: string
  range: string
  values: string
}
/** The part of the question in which a drawn answer's differs from the one asked now: of several, the one a reader notices first. */
export type Earlier = 'range' | 'values' | 'revision'
export const earlierIn = (was: Question, now: Question): Earlier | null => (['range', 'values', 'revision'] as const).find((part) => was[part] !== now[part]) ?? null

/** A panel's answer, with what it answers: the question, the dashboard as it was resolved (queries, variables) and the window. Everything a panel says about its data comes from here. */
export interface PanelResult {
  data: Record<string, readonly SampleColumns[]>
  resolved: ResolvedDashboard
  window: QueryWindow
  question: Question
  /** Epoch ms. */
  receivedAt: number
}

export interface PanelState {
  /** Somebody waits for the answer to what the page now asks. What the page reads by itself is nobody's wait. */
  waiting: boolean
  /** When that wait began (`performance.now()`), for the waiting line. */
  since: number
  /** The last answer drawn. */
  result: PanelResult | null
  /** That answer is to an earlier question, which differs in this; null: it is to the one asked now. */
  stale: Earlier | null
  /** Why the last request had no answer: the API's refusal, a failure, or a query that cannot be sent. */
  error: unknown
  /** The wait was ended by the person (`cancelled`) or by the 60 s stop (`stopped`). */
  halted: 'cancelled' | 'stopped' | null
}

/** The panel shows figures for what the page asks, and could not read them again: they stay, and it says how old they are. */
export const isBehind = (s: PanelState): boolean => s.result !== null && s.stale === null && (s.error !== null || s.halted === 'stopped')
/** No answer, or a key that is refused: nothing of what is asked, so it says nothing about the figures on screen, and the page says it above them. */
const SAID_ABOVE = new Set<ErrorKind>(['network', 'auth', 'scope'])
/** What the page asks now was not answered for such a reason: the earlier answer stays, as the earlier answer it is. */
export const isKept = (s: PanelState): boolean => !s.waiting && s.result !== null && s.stale !== null && s.error !== null && !(s.error instanceof NotSent) && SAID_ABOVE.has(errorKind(s.error))
/** The panel has nothing to show for what the page asks, because its request failed or was ended: it says so in the figures' place. */
export const isBlocked = (s: PanelState): boolean => !s.waiting && (s.error !== null || s.halted !== null) && (s.result === null || s.stale !== null) && !isKept(s)

/** Why panels could not be read again, how many share the reason, the failure itself, and when the oldest of their figures were read. */
export interface Reason {
  kind: ErrorKind | 'stopped'
  why: string
  panels: number
  error: unknown
  since: number
}

/** The state of the dashboard's reading, for what reads it again (lib/readAgain.ts). */
export interface Turn {
  reading: boolean
  /** When the last request ended, by the device's clock; 0: none has. */
  endedAt: number
  /** What stands in the way of the next read, for the dashboard as a whole. */
  error: unknown
}

/** How far the current load is, in panels: a real numerator and denominator. */
export interface LoadSummary {
  total: number
  /** Panels that show figures for what the page asks, also when those could not be read again. */
  answered: number
  failed: number
  waiting: number
  /** The panels that show an earlier answer because they could not be read again, by reason. */
  behind?: readonly Reason[]
  /** On a recording only: the panels its limit per address refused, which the page says once and the store asks again. */
  limited?: Limited
}

/** The refusal the limited panels share: the API's own words, how many panels, and when they are asked again (`performance.now()`). */
export interface Limited {
  error: PromApiError
  panels: number
  retryAt: number
}

const IDLE: PanelState = { waiting: false, since: 0, result: null, stale: null, error: null, halted: null }
/** The waiting table's last row: stop, keep what arrived, and say so. */
export const STOP_AFTER_MS = 60_000

/** A query that is not sent: the model could not write it, or it is not PromQL. */
export class NotSent extends Error {}

/** An instant query's answer as series of one sample each. */
function columnsOf(data: PromQueryData): SampleColumns[] {
  if (data.resultType === 'matrix') return data.result.map((s) => ({ metric: s.metric, times: s.values.map((v) => v[0]), values: s.values.map((v) => Number(v[1])) }))
  if (data.resultType === 'vector') return data.result.map((s) => ({ metric: s.metric, times: [s.value[0]], values: [Number(s.value[1])] }))
  if (data.resultType === 'scalar') return [{ metric: {}, times: [data.result[0]], values: [Number(data.result[1])] }]
  return []
}

/**
 * Whether asking again would bring the same failure: a query that cannot be sent, or that viz refuses as it is written. The page
 * does not ask those again by itself; Refresh does.
 */
const isFinal = (error: unknown): boolean => error instanceof NotSent || (error instanceof PromApiError && (error.status === 400 || errorKind(error) === 'unsupported'))

export class DashboardStore {
  readonly limiter = new Limiter()
  private readonly client: PromClient
  private readonly loader: Loader<readonly SampleColumns[]>
  private readonly states = new Map<string, PanelState>()
  private readonly listeners = new Map<string, Set<() => void>>()
  private readonly summaryListeners = new Set<() => void>()
  private readonly turnListeners = new Set<() => void>()
  /** The panels whose requests have not ended, each with what ends them and the 60 s stop. */
  private readonly open = new Map<string, { controller: AbortController; stop: ReturnType<typeof setTimeout> }>()
  /** What panels will show, once it can be drawn unnoticed. */
  private readonly coming = new Map<string, PanelState>()
  private readonly later = new Later()
  private readonly rest = new Rest()
  /** Withdraws the read that is due and waits for the page to rest. */
  private due: (() => void) | null = null
  private readonly readers = new Map<string, () => boolean>()
  private current: { resolved: ResolvedDashboard; window: QueryWindow; question: Question } | null = null
  private summaryNow: LoadSummary = { total: 0, answered: 0, failed: 0, waiting: 0 }
  private turnNow: Turn = { reading: false, endedAt: 0, error: null }
  private limit: { error: PromApiError; retryAt: number; timer: ReturnType<typeof setTimeout> } | null = null
  private loadKey: string | null = null

  constructor(client: PromClient) {
    this.client = client
    this.loader = new Loader<readonly SampleColumns[]>(this.limiter, (panel, outcome) => this.deliver(panel, outcome))
  }

  /** Asks every panel, for somebody, for `resolved` over `window`. While a drawn answer is to another `question`, its panel says so. */
  load(resolved: ResolvedDashboard, window: QueryWindow, question: Question, key?: string): void {
    // The same load asked again (the press sent it, then the address named it): nothing is sent or changed.
    if (key !== undefined && key === this.loadKey) return
    this.loadKey = key ?? null
    this.current = { resolved, window, question }
    this.end()
    const now = performance.now()
    for (const id of this.panelIds()) {
      const old = this.states.get(id) ?? IDLE
      const stale = old.result && earlierIn(old.result.question, question)
      // Figures that could not be read again say so until they have been.
      const kept = old.result !== null && stale === null
      const next: PanelState = { waiting: true, since: now, result: old.result, stale, error: kept ? old.error : null, halted: kept ? old.halted : null }
      // Already marked so by `expect`: the same state is not set again, so the panel does not render again.
      if (!(old.waiting && old.stale === next.stale && old.error === next.error && old.halted === next.halted)) this.set(id, next)
    }
    for (const id of [...this.states.keys()]) if (!resolved.panels[id]) this.states.delete(id)
    this.send(this.panelIds())
  }

  /**
   * The page is about to ask for another range or other values: every panel says it waits, with
   * what it drew marked as the earlier answer it is, in the frame of the press that asked, before
   * anything is resolved or sent (D-B2). `load` follows with the requests.
   */
  expect(what: 'range' | 'values'): void {
    if (!this.current) return
    this.end()
    const now = performance.now()
    for (const id of this.panelIds()) {
      const old = this.states.get(id) ?? IDLE
      const stale = old.result && what
      if (old.waiting && old.stale === stale) continue
      this.set(id, { ...old, waiting: true, since: now, stale, error: null, halted: null })
    }
    this.summarise()
  }

  /** A read the page makes by itself is due: `read` is called once the page rests, unless somebody asks for something before. */
  whenAtRest(read: () => void): void {
    if (this.due) return
    this.due = this.rest.due(() => {
      this.due = null
      read()
    })
  }

  /**
   * Reads the panels again for the same question, by itself: over `window`, a later one, or, without it, over the same one only what
   * had no answer. `resolved` when the later window changes what is asked (a longer range has a larger step).
   */
  again(window?: QueryWindow, resolved?: ResolvedDashboard): void {
    if (!this.current || this.open.size > 0) return
    if (window) this.current = { ...this.current, window, resolved: resolved ?? this.current.resolved }
    const { panels } = this.current.resolved
    this.send(
      this.panelIds().filter((id) => {
        const panel = panels[id]!
        const { error } = this.newest(id)
        return panel.kind !== 'text' && panel.queries.length > 0 && !isFinal(error) && (window !== undefined || error !== null)
      }),
      true,
    )
  }

  /** Asks one panel again, for somebody (after its error, its cancellation or the stop). */
  reload(id: string): void {
    if (!this.current?.resolved.panels[id]) return
    const old = this.states.get(id) ?? IDLE
    this.coming.delete(id)
    this.later.drop(id)
    this.close(id)
    this.set(id, { ...old, waiting: true, since: performance.now(), error: null, halted: null })
    this.loader.reload(this.request(id))
    this.turn()
    this.summarise()
  }

  /** Ends one panel's wait at the person's request. */
  cancelPanel(id: string): void {
    this.open.get(id)?.controller.abort('cancelled')
  }

  /** The view is left: every request in flight is aborted, and nothing is delivered or drawn afterwards. */
  dispose(): void {
    if (this.limit) clearTimeout(this.limit.timer)
    this.limit = null
    this.loadKey = null
    this.end()
  }

  get(id: string): PanelState {
    return this.states.get(id) ?? IDLE
  }
  subscribe(id: string, fn: () => void): () => void {
    let set = this.listeners.get(id)
    if (!set) this.listeners.set(id, (set = new Set()))
    set.add(fn)
    return () => void set.delete(fn)
  }
  /** When the newest of the figures on screen were read, by the app's clock; 0: there are none. */
  latest(): number {
    return Math.max(0, ...[...this.states.values()].map((s) => s.result?.receivedAt ?? 0))
  }
  summary(): LoadSummary {
    return this.summaryNow
  }
  subscribeSummary(fn: () => void): () => void {
    this.summaryListeners.add(fn)
    return () => void this.summaryListeners.delete(fn)
  }
  reading(): Turn {
    return this.turnNow
  }
  subscribeReading(fn: () => void): () => void {
    this.turnListeners.add(fn)
    return () => void this.turnListeners.delete(fn)
  }
  /** `busy` says whether somebody is reading the panel on screen: what the page read by itself waits until they are done. Returns what withdraws it. */
  readBy(id: string, busy: () => boolean): () => void {
    this.readers.set(id, busy)
    return () => {
      if (this.readers.get(id) === busy) this.readers.delete(id)
    }
  }

  private panelIds(): string[] {
    const r = this.current!.resolved
    return [...r.order, ...Object.keys(r.panels).filter((p) => !r.order.includes(p))]
  }

  /** The panel as it will be once everything that has arrived is drawn. */
  private newest(id: string): PanelState {
    return this.coming.get(id) ?? this.get(id)
  }

  /** The requests in flight are ended, and what has arrived and is not drawn yet is dropped. */
  private end(): void {
    this.due?.()
    this.due = null
    this.loader.cancel()
    for (const id of [...this.open.keys()]) this.close(id)
    this.later.clear()
    this.coming.clear()
  }

  private close(id: string): void {
    const request = this.open.get(id)
    if (!request) return
    clearTimeout(request.stop)
    this.open.delete(id)
    request.controller.abort()
  }

  /** `unasked`: the page reads by itself, and each request and each answer waits until the page rests. */
  private send(ids: string[], unasked = false): void {
    this.loader.load(ids.map((id) => this.request(id, unasked)))
    this.turn()
    this.summarise()
  }

  private request(id: string, unasked = false): PanelRequest<readonly SampleColumns[]> {
    const { resolved, window: w } = this.current!
    const panel = resolved.panels[id]!
    const controller = new AbortController()
    this.open.set(id, { controller, stop: setTimeout(() => controller.abort('stopped'), STOP_AFTER_MS) })
    const queries = panel.kind === 'text' ? [] : panel.queries
    return {
      panel: id,
      signal: controller.signal,
      queries: queries.map((qid) => ({
        id: qid,
        run: async (signal: AbortSignal): Promise<readonly SampleColumns[]> => {
          const q = resolved.queries[qid]
          if (!q) throw new NotSent(`The panel names the query "${qid}", which the dashboard does not define.`)
          if (q.error) throw new NotSent(q.error)
          if (q.lang !== 'promql') throw new NotSent(`The query is written in ${q.lang}. viz runs PromQL queries only.`)
          const opts = unasked ? { signal, beforeReading: () => this.rest.turn(signal) } : { signal }
          if (unasked) await this.rest.turn(signal)
          if (q.instant) return columnsOf((await this.client.query(q.expr, w.end, opts)).data)
          return (await this.client.queryRangeMatrix(q.expr, w.start, w.end, w.step, opts)).matrix.series
        },
      })),
    }
  }

  private deliver(id: string, outcome: PanelOutcome<readonly SampleColumns[]>): void {
    const now = this.current
    const request = this.open.get(id)
    if (!now || !request) return
    clearTimeout(request.stop)
    this.open.delete(id)
    const drawn = this.get(id)
    let next: PanelState
    if (outcome.status === 'done') {
      next = { waiting: false, since: 0, result: { data: outcome.data, resolved: now.resolved, window: now.window, question: now.question, receivedAt: clockNow() }, stale: null, error: null, halted: null }
    } else {
      const reason = request.controller.signal.reason as unknown
      const halted = reason === 'cancelled' || reason === 'stopped' ? reason : null
      // A failure is this panel's, and takes nothing from it: what it drew before stays.
      next = { ...this.newest(id), waiting: false, since: 0, error: halted ? null : outcome.error, halted }
      if (!halted && isLimited(outcome.error)) this.limited(outcome.error)
    }
    // Somebody waits for it, or has since there was no connection, or it only changes what the panel's head says: at once. Else when nobody notices.
    if (drawn.waiting || drawn.stale !== null || next.result === drawn.result) {
      this.coming.delete(id)
      this.later.drop(id)
      this.set(id, next)
    } else {
      this.coming.set(id, next)
      this.later.put(id, {
        busy: () => this.readers.get(id)?.() ?? false,
        draw: () => {
          const coming = this.coming.get(id)
          this.coming.delete(id)
          if (coming) this.set(id, coming)
          this.summarise()
        },
      })
    }
    this.turn()
    this.summarise()
  }

  /** The recording's limit refused a panel: every such panel is asked again once, together, when the API said to (the latest wait it named). */
  private limited(error: PromApiError): void {
    const wait = error.retryAfterMs ?? LIMITED_RETRY_MS
    const retryAt = performance.now() + wait
    if (this.limit && this.limit.retryAt >= retryAt) return
    if (this.limit) clearTimeout(this.limit.timer)
    this.limit = { error, retryAt, timer: setTimeout(() => this.retryLimited(), wait) }
  }

  private retryLimited(): void {
    this.limit = null
    for (const [id, s] of [...this.states]) if (!s.waiting && isLimited(s.error)) this.reload(id)
    this.summarise()
  }

  private set(id: string, state: PanelState): void {
    this.states.set(id, state)
    const set = this.listeners.get(id)
    if (set) for (const fn of [...set]) fn()
  }

  /**
   * Whether the dashboard is being read, and once it is not, since when and what stands in the way of the next read: the key, which
   * every panel is read with; no answer at all, which ends when the connection is back; or the longest wait a busy API asked for.
   */
  private turn(): void {
    if (this.open.size > 0) {
      if (this.turnNow.reading) return
      this.turnNow = { ...this.turnNow, reading: true }
    } else {
      let error: unknown = null
      let weight = 0
      for (const id of this.current ? this.panelIds() : []) {
        const e = this.newest(id).error
        if (e === null) continue
        const kind = errorKind(e)
        const w = kind === 'auth' || kind === 'scope' ? 3e12 : kind === 'network' ? 2e12 : kind === 'busy' ? 1 + ((e as PromApiError).retryAfterMs ?? 0) : 0
        if (w > weight) {
          error = e
          weight = w
        }
      }
      this.turnNow = { reading: false, endedAt: Date.now(), error }
    }
    for (const fn of [...this.turnListeners]) fn()
  }

  private summarise(): void {
    const s: LoadSummary = { total: 0, answered: 0, failed: 0, waiting: 0 }
    let limited = 0
    const behind: Reason[] = []
    for (const state of this.states.values()) {
      s.total++
      if (state.waiting) s.waiting++
      else if (isBlocked(state)) s.failed++
      else if (!isKept(state)) s.answered++
      if (!state.waiting && isLimited(state.error)) limited++
      if (isBehind(state) || isKept(state)) {
        const why = state.halted ? 'viz did not answer within 60 s' : whyNotRead(state.error)
        const at = state.result!.receivedAt
        const same = behind.find((r) => r.why === why)
        if (same) {
          same.panels++
          same.since = Math.min(same.since, at)
        } else behind.push({ kind: state.halted ? 'stopped' : errorKind(state.error), why, panels: 1, error: state.error, since: at })
      }
    }
    const old = this.summaryNow
    if (limited > 0 && this.limit) {
      const { error, retryAt } = this.limit
      // The same object while it says the same thing: a new one is a render.
      const same = old.limited?.error === error && old.limited.panels === limited && old.limited.retryAt === retryAt
      s.limited = same ? old.limited : { error, panels: limited, retryAt }
    }
    if (behind.length) {
      const same = old.behind?.length === behind.length && behind.every((r, i) => (['why', 'panels', 'since'] as const).every((k) => r[k] === old.behind![i]![k]))
      s.behind = same ? old.behind : behind
    }
    if (old.total === s.total && old.answered === s.answered && old.failed === s.failed && old.waiting === s.waiting && old.limited === s.limited && old.behind === s.behind) return
    this.summaryNow = s
    for (const fn of [...this.summaryListeners]) fn()
  }
}
