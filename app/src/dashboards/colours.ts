/**
 * One colour per series identity across a dashboard (D-M2 of the third design review; a proposal
 * for the design system's owner, who defines colour assignment: README, "Decisions").
 *
 * The system's chart keeps one colour map per view ("A view owns a map"), and every panel of a
 * dashboard is a view of its own, so each panel handed out its slots largest first by itself and
 * one service had three colours on one page. Here the dashboard keeps one map of its own, by
 * series identity (the label set without `__name__`, so `pod_cpu_usage_cores{pod="a"}` and
 * `pod_memory_working_set_bytes{pod="a"}` are one pod), in groups of the same label names (a
 * service, a pod and a route are different things and never compete for a slot). The first time
 * a panel is drawn in this tab, its eight largest series are coloured, each in the slot its
 * identity has on the dashboard when no larger series of the panel has that slot, else in the
 * next free one; the rest are Other, so a panel never starts with a series in Other that is larger
 * than a coloured one (D-M3 of the fourth review; `seed`). The panel's chart is then handed that map as its view's map
 * before it draws, and from there on follows its own rules: a series on screen never changes
 * colour, a viewer's "Colour the eight largest" changes that panel's copy only.
 *
 * **In page order, not in the order answers arrive (D-M4 of the fifth review; the D80 amendment).**
 * A panel's slots are those the panels above it on the page (timeseries, in reading order) have
 * given, whichever of them answered first. A panel that answers before a panel above it has
 * answered is coloured provisionally, under a view name of its own (`<view>~p`), and when every
 * panel above it has answered it is coloured again in page order, before anyone has seen it: not
 * drawn yet, it simply takes the final map; drawn off screen and never seen, its chart is replaced by
 * one under its own view name (a task of its own, after any frame a scroll is owed); in view, or
 * seen since it was drawn, it keeps the colours it showed (a series on screen never changes colour),
 * and that panel's map alone depends on the order the answers came in. Without a page order
 * (`setOrder` not called) every panel is final when it answers, as before.
 *
 * How the map is handed over: the chart reads a view's map from the tab's session storage the
 * first time it draws the view (`vz-series8:<view>`, in the shape its own `vzChartRules.newMap()`
 * makes). The app writes it there before that first draw. That is the chart's storage, not an
 * input it documents: the need for an input of its own is in README, "Needed from the chart".
 */
import { chartLabels } from '../charts/spec'
import type { AlignedData } from '../lib/series'
import { scrollOwed } from './drawSoon'

const SLOTS = 8
const STORE = 'viz.dashboard.colours:'
const CHART_STORE = 'vz-series8:'
/** The chart's reserved height for a view (charts/Chart.tsx). */
const RESERVE = 'viz.chart.reserve:'

/** The chart's key for a label set (viz-chart.js `key`): names sorted, `name=value` joined by commas. */
export const chartKey = (labels: Record<string, string>) =>
  Object.keys(labels)
    .sort()
    .map((k) => `${k}=${labels[k]}`)
    .join(',')

/** A series' identity on the dashboard, and the group it competes for slots in. */
export function identityOf(labels: Record<string, string>): { group: string; id: string } {
  const own = Object.fromEntries(Object.entries(labels).filter(([k]) => k !== '__name__'))
  return { group: Object.keys(own).sort().join(','), id: chartKey(own) }
}

interface Group {
  /** owner[slot] for slots 1 to 8 (index 0 unused), null while free. */
  owner: (string | null)[]
}
type Groups = Record<string, Group>
interface Stored {
  v: 1
  groups: Groups
  /** The views whose chart map this dashboard has handed over in this tab. */
  seeded: string[]
  /** For each of those views, how many of its colours name other series on the dashboard (n-d5): its note, on every load in this tab. */
  others?: Record<string, number>
}

function read(dashboard: string): Stored {
  try {
    const v = JSON.parse(sessionStorage.getItem(STORE + dashboard) ?? 'null') as Stored | null
    if (v && v.v === 1 && v.groups && Array.isArray(v.seeded)) return v
  } catch {
    // Nothing kept: start again.
  }
  return { v: 1, groups: {}, seeded: [] }
}

/** A series as the dashboard colours it: the chart's key, its identity and group, and the chart's rank (its highest value). */
interface Ranked {
  key: string
  group: string
  id: string
  max: number
}

function rankedOf(data: AlignedData, query: string): Ranked[] {
  const series = data.series.map((s) => {
    const labels = chartLabels(s.labels, query)
    // The chart's rank (viz-chart.js `chartModel`): the highest value in the window; a series with no value in it ranks last.
    let max = -Infinity
    const v = s.values
    for (let i = 0; i < v.length; i++) if (v[i]! > max) max = v[i]! // NaN (a gap) compares false
    return { key: chartKey(labels), ...identityOf(labels), max }
  })
  // The chart's order (`byRank`): highest first, ties by key.
  return series.sort((a, b) => b.max - a.max || (a.key < b.key ? -1 : 1))
}

const groupIn = (groups: Groups, g: string) => (groups[g] ??= { owner: new Array<string | null>(SLOTS + 1).fill(null) })

/**
 * A panel's starting slots against the dashboard's map `groups` (which it extends), by the rule the lead set for D-M3 (review
 * round 4; an amendment to D80): **the panel's eight largest series, by the chart's own rank, are coloured; a series keeps the
 * colour the dashboard's map gives its identity when that colour is free in this panel, else takes the next free one; the rest
 * are Other, so nothing larger than a coloured series is in Other.** "The next free one" is the lowest slot no series of this panel
 * holds, preferring a slot the dashboard has given no identity of the series' group, then one whose identity is not in this panel.
 * A series coloured here whose identity has no slot on the dashboard yet is given the slot it took, if no other identity of its
 * group has it.
 */
function slotsFor(groups: Groups, ranked: Ranked[]): Map<string, number> {
  const top = ranked.slice(0, SLOTS)
  const slot = new Map<string, number>()
  const taken = new Set<number>()
  // 1. The dashboard's colour for the identity, when no larger series of this panel has taken it.
  for (const s of top) {
    const d = groupIn(groups, s.group).owner.indexOf(s.id)
    if (d > 0 && !taken.has(d)) {
      slot.set(s.key, d)
      taken.add(d)
    }
  }
  // 2. The rest of the eight, largest first: the next free slot.
  const here = new Set(ranked.map((s) => `${s.group}\u0000${s.id}`))
  for (const s of top) {
    if (slot.has(s.key)) continue
    const owner = groupIn(groups, s.group).owner
    const free = [1, 2, 3, 4, 5, 6, 7, 8].filter((i) => !taken.has(i))
    const pick = free.find((i) => owner[i] === null) ?? free.find((i) => !here.has(`${s.group}\u0000${owner[i]}`)) ?? free[0]!
    slot.set(s.key, pick)
    taken.add(pick)
    if (!owner.includes(s.id) && owner[pick] === null) owner[pick] = s.id
  }
  return slot
}

/** What a panel coloured with `slots` adds to the dashboard's map: exactly what `slotsFor` added when it gave them. */
function replay(groups: Groups, ranked: Ranked[], slots: Map<string, number>): void {
  for (const s of ranked) {
    const i = slots.get(s.key)
    if (!i) continue
    const owner = groupIn(groups, s.group).owner
    if (!owner.includes(s.id) && owner[i] === null) owner[i] = s.id
  }
}

/**
 * Of a panel's coloured series, how many show a colour that is not theirs on the dashboard: the slot names another identity of
 * the group there, or the identity has another slot there (eight hues for more than eight series: the price of colouring each
 * panel's eight largest, D-M3; said under the legend, n-d5 of the fifth review). `groups` includes the panel's own additions.
 */
function othersOf(groups: Groups, ranked: Ranked[], slots: Map<string, number>): number {
  let n = 0
  for (const s of ranked) {
    const i = slots.get(s.key)
    if (!i) continue
    const owner = groupIn(groups, s.group).owner
    const own = owner.indexOf(s.id)
    if ((owner[i] !== null && owner[i] !== s.id) || (own > 0 && own !== i)) n++
  }
  return n
}

const sameSlots = (a: Map<string, number>, b: Map<string, number>) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v)

function writeChartMap(name: string, slots: Map<string, number>): void {
  const map = (window.vzChartRules as unknown as { newMap(): unknown }).newMap() as { owner: (string | null)[]; s: Record<string, { slot: number; held: number; was: string }> }
  for (const [key, i] of slots) {
    map.owner[i] = key
    map.s[key] = { slot: i, held: 0, was: 'away' }
  }
  try {
    sessionStorage.setItem(CHART_STORE + name, JSON.stringify(map))
  } catch {
    // Not kept: the chart starts the view's map from nothing, as before.
  }
}
/** A chart drawn under `from` is kept under `to` from now on, for the next load in this tab: its map and its reserved height. */
function copyKept(from: string, to: string): void {
  try {
    for (const prefix of [CHART_STORE, RESERVE]) {
      const v = sessionStorage.getItem(prefix + from)
      if (v !== null) sessionStorage.setItem(prefix + to, v)
    }
  } catch {
    // Not kept: the next load in this tab starts that view's map from the dashboard's.
  }
}

/** The view name a panel is drawn under while its colours wait for a panel above it (D-M4). */
export const provisionalName = (view: string) => `${view}~p`

type Status = 'none' | 'final' | 'provisional' | 'frozen'
interface Panel {
  /** Answered (with or without series) or failed: a panel below it need not wait for it. */
  settled: boolean
  ranked: Ranked[] | null
  status: Status
  /** The view name its chart is drawn under: the view's own, or `provisionalName` while provisional or once frozen. */
  name: string
  slots: Map<string, number> | null
  /** How many of its coloured series show a colour that names another series elsewhere on the dashboard, or not their own colour there (n-d5). */
  others: number
  drawn: boolean
  seen: boolean
}

let postTask = (fn: () => void) => {
  const ch = new MessageChannel()
  ch.port1.onmessage = () => fn()
  ch.port2.postMessage(0)
}
/** For tests: run the posted finishing work when the test says. */
export function setPostTask(fn: (f: () => void) => void): void {
  postTask = fn
}

/** The dashboard's colours for the tab's session. One per dashboard page. */
export class DashboardColours {
  private readonly dashboard: string
  /** What earlier loads in this tab handed over: the map they made, and their views (which keep their charts' own maps). */
  private readonly kept: Stored
  private order: string[] | null = null
  private readonly panels = new Map<string, Panel>()
  private readonly listeners = new Map<string, Set<() => void>>()
  private posted = false
  private seenBy: IntersectionObserver | null = null
  constructor(dashboard: string) {
    this.dashboard = dashboard
    this.kept = read(dashboard)
  }

  /** The timeseries panels' views in page order (reading order: row by row, left to right). */
  setOrder(views: string[]): void {
    this.order = views
  }

  /** The slot (1 to 8) an identity has on this dashboard, 0 for none yet. */
  slotOf(labels: Record<string, string>): number {
    const { group, id } = identityOf(labels)
    const g = this.fold(null)[group]
    return g ? Math.max(0, g.owner.indexOf(id)) : 0
  }

  /** How many colours of the panel's chart name other series elsewhere on the dashboard (n-d5). */
  othersOf(view: string): number {
    return this.panels.get(view)?.others ?? this.kept.others?.[view] ?? 0
  }

  /** The view name the panel's chart is drawn under now. */
  nameOf(view: string): string {
    return this.panels.get(view)?.name ?? view
  }
  subscribe(view: string, fn: () => void): () => void {
    let set = this.listeners.get(view)
    if (!set) this.listeners.set(view, (set = new Set()))
    set.add(fn)
    return () => set.delete(fn)
  }

  private panel(view: string): Panel {
    let p = this.panels.get(view)
    if (!p) this.panels.set(view, (p = { settled: false, ranked: null, status: 'none', name: view, slots: null, others: 0, drawn: false, seen: false }))
    return p
  }

  /** Every panel above `view` on the page has answered or failed (or was handed over in an earlier load). */
  private ready(view: string): boolean {
    if (!this.order) return true
    const at = this.order.indexOf(view)
    if (at < 0) return true
    return this.order.slice(0, at).every((v) => this.kept.seeded.includes(v) || this.panels.get(v)?.settled)
  }

  /** The dashboard's map: what earlier loads made, then this load's coloured panels in page order (above `view` only, when given). */
  private fold(view: string | null): Groups {
    const groups = JSON.parse(JSON.stringify(this.kept.groups)) as Groups
    const seq = this.order ? [...this.order, ...[...this.panels.keys()].filter((v) => !this.order!.includes(v))] : [...this.panels.keys()]
    for (const v of seq) {
      if (v === view) break
      const p = this.panels.get(v)
      if (p && (p.status === 'final' || p.status === 'frozen') && p.ranked && p.slots) replay(groups, p.ranked, p.slots)
    }
    return groups
  }

  private persist(): void {
    const seeded = [...this.kept.seeded]
    const others = { ...this.kept.others }
    for (const [v, p] of this.panels) {
      if (p.status !== 'final' && p.status !== 'frozen') continue
      if (!seeded.includes(v)) seeded.push(v)
      others[v] = p.others
    }
    try {
      sessionStorage.setItem(STORE + this.dashboard, JSON.stringify({ v: 1, groups: this.fold(null), seeded, others }))
    } catch {
      // Not kept: the next load in this tab colours from nothing.
    }
  }

  /**
   * Called when a panel's first answer with series arrives, before its chart first draws `data` under `view`, with the query
   * that names a series without labels (as `toSpec` names it). Gives the panel's chart its starting map (`slotsFor`): final
   * when every panel above it has answered, provisional (under `provisionalName(view)`) otherwise. Does nothing for a view
   * already handed over in this tab: its chart keeps its own map from then on.
   */
  seed(view: string, data: AlignedData, query: string): void {
    if (this.kept.seeded.includes(view)) return
    const p = this.panel(view)
    if (p.status !== 'none') return
    p.settled = true
    p.ranked = rankedOf(data, query)
    if (this.ready(view)) {
      const groups = this.fold(view)
      p.slots = slotsFor(groups, p.ranked)
      p.others = othersOf(groups, p.ranked, p.slots)
      p.status = 'final'
      p.name = view
      writeChartMap(view, p.slots)
      this.persist()
    } else {
      const groups = this.fold(null)
      p.slots = slotsFor(groups, p.ranked)
      p.others = othersOf(groups, p.ranked, p.slots)
      p.status = 'provisional'
      p.name = provisionalName(view)
      writeChartMap(p.name, p.slots)
    }
    this.later()
  }

  /** A panel answered with no series, or failed: the panels below it need not wait for it. */
  settle(view: string): void {
    const p = this.panel(view)
    if (p.settled) return
    p.settled = true
    this.later()
  }

  /** The panel's chart is drawn (under `nameOf(view)`), in `el`. A provisional chart is watched: once it has been on screen, its colours stay. */
  drawn(view: string, el: Element | null): void {
    const p = this.panels.get(view)
    if (!p) return
    p.drawn = true
    if (p.status !== 'provisional' || !el || typeof IntersectionObserver === 'undefined') return
    this.seenBy ??= new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue
        const v = (e.target as HTMLElement).dataset.dashView
        const q = v ? this.panels.get(v) : undefined
        if (q) q.seen = true
        this.seenBy?.unobserve(e.target)
      }
    })
    ;(el as HTMLElement).dataset.dashView = view
    this.seenBy.observe(el)
  }

  private later(): void {
    if (this.posted) return
    if (![...this.panels.values()].some((p) => p.status === 'provisional')) return
    this.posted = true
    postTask(() => {
      this.posted = false
      this.finish()
    })
  }

  /**
   * Colours again, in page order, each provisional panel whose panels above it have all answered (D-M4). Not drawn: it takes the
   * final map. Seen or in view: it keeps what it showed (frozen). Drawn and never seen: its chart is replaced by one under its own
   * view name with the final map, one panel per task, never between a scroll and the frame that shows it.
   */
  private finish(): void {
    const seq = this.order ?? []
    for (const view of seq) {
      const p = this.panels.get(view)
      if (!p || p.status !== 'provisional' || !this.ready(view)) continue
      const groups = this.fold(view)
      const final = slotsFor(groups, p.ranked!)
      const others = othersOf(groups, p.ranked!, final)
      const shown = p.drawn && (p.seen || inView(p.name))
      if (!p.drawn) {
        p.slots = final
        p.others = others
        p.status = 'final'
        p.name = view
        writeChartMap(view, final)
      } else if (shown || sameSlots(final, p.slots!)) {
        // What it showed (or would show) stays: its map is kept under the view's own name for the next load in this tab. Its
        // note (n-d5) is counted again against the panels above it, which have all answered now; the chart is told if it changed.
        p.status = shown && !sameSlots(final, p.slots!) ? 'frozen' : 'final'
        copyKept(p.name, view)
        const kept = this.fold(view)
        replay(kept, p.ranked!, p.slots!)
        const now = othersOf(kept, p.ranked!, p.slots!)
        if (now !== p.others) {
          p.others = now
          this.persist()
          for (const fn of this.listeners.get(view) ?? []) fn()
        }
      } else {
        if (scrollOwed()) {
          // A frame is owed to a scroll: it comes first, then this.
          requestAnimationFrame(() => this.later())
          this.persist()
          return
        }
        p.slots = final
        p.others = others
        p.status = 'final'
        copyKept(p.name, view)
        writeChartMap(view, final)
        p.name = view
        this.persist()
        for (const fn of this.listeners.get(view) ?? []) fn()
        // One chart drawn again per task.
        this.later()
        return
      }
      this.persist()
    }
  }
}

function inView(name: string): boolean {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return false
  const el = document.querySelector(`.vz-chart[data-view="${CSS.escape(name)}"]`)
  if (!el) return false
  const r = el.getBoundingClientRect()
  return r.bottom > 0 && r.top < window.innerHeight && r.width > 0
}
