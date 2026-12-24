/**
 * The chart of the viz design system: a result drawn as lines, with its legend, its readout and its text form.
 * What it does and why is in project/components/Chart/README.md; this file is how a program uses it.
 *
 *   const chart = vzChart(element, spec, { view: 'latency', zone: 'local', now: () => Date.now(), onRange: (r) => ... })
 *   chart.setData(next)     // a new result for the same view
 *   chart.destroy()         // before the element goes
 *
 * `element` is a `.vz-chart`. Every time is an instant, in epoch milliseconds.
 */

/** A series on the result's regular grid: `values[i]` is its value at `t0 + i * step`. The chart never writes to it. */
export interface ChartSeries {
  labels: Record<string, string>
  /** An array in which null is a gap, or a Float64Array in which a value that is not finite is one (design/DECISIONS.md D76). */
  values: readonly (number | null)[] | Float64Array
}

/** A dashed line across the plot with its words ("> 0.02 threshold"); `value` is in the values' unit. */
export interface ChartThreshold {
  value: number
  label: string
}

/** A shaded interval of time with its words ("Firing since 13:07"). */
export interface ChartSpan {
  from: number
  to: number
  label: string
}

/** A vertical line with its words above the plot ("Fired 13:07"). `agent`: an agent placed it, and the chart says so. */
export interface ChartMarker {
  t: number
  label: string
  agent?: boolean
}

/** One result, as the chart draws it. */
export interface ChartSpec {
  /** The unit the values arrive in: `B` (shown in binary steps), `s` or `ms` (shown in s, ms or µs), any other name, kept as it is, or '' for none. */
  unit: string
  /** What was made of the samples of one step ("max"), for the text form. Left out when each value was read at its step. */
  agg?: string
  /** The first step. */
  t0: number
  /** The distance between two steps, in milliseconds. */
  step: number
  series: ChartSeries[]
  threshold?: ChartThreshold
  spans?: ChartSpan[]
  markers?: ChartMarker[]
  /** Why the result may be incomplete, as a sentence for the text form; the chart's accessible name then says that it may be. */
  partial?: string | null
}

/** The zone times are written in: 'UTC', 'local' (the device's), or a function from an instant to its offset, in minutes east of UTC. */
export type ChartZone = 'UTC' | 'local' | ((at: number) => number)

/** What a legend row shows and stands for, for `rowName`. */
export interface ChartRow {
  /** The words the row shows: a series' distinguishing label values, fitted to the column, or "Other". */
  shown: string
  /** The series' whole label set (`route="/", service="web"`); '' for Other. */
  full: string
  /** The series' labels; not there for Other. */
  labels?: Record<string, string>
  /** For Other's row, how many series are in it. */
  other?: number
}

/** What the page tells the chart, beside the result. All of it holds for the chart's life. */
export interface ChartOptions {
  /** The view whose colours the chart keeps for the tab's session, under this name (Chart, "Series colour"). Default: the element's `data-view`. null: the colours are the chart's own and go with it. */
  view?: string | null
  /** The element the text form is written into, or its id. Default: the element's `data-text-form`. */
  textForm?: string | HTMLElement
  /** Default 'UTC'. */
  zone?: ChartZone
  /** The time it is now. With it, a range of clock times that does not end today says its day ("18 Nov, 09:30 to 12:30"). */
  now?: () => number
  /** A legend row's accessible name. Default: the words the row shows, then the series' whole label set. */
  rowName?: (row: ChartRow) => string
  /** The crosshair is at another instant; null: it is gone. */
  onCursor?: (at: number | null) => void
  /** The chart shows another part of the result (a zoom); null: the whole of it again. */
  onRange?: (range: { from: number; to: number } | null) => void
  /** Other rows of the legend are chosen: the keys of their series (`seriesKey`), and 'other', in the order they were pressed. */
  onChoose?: (keys: string[]) => void
}

/** An error after a result was drawn: its message lies over the plot, and the legend keeps the result's figures (Chart, "States"). */
export interface ChartError {
  /** What failed; the text form's first line says it. */
  title: string
  text?: string
  /** The words of a button under the text. */
  action?: string
  /** An element that holds the message, in place of the words above. The chart puts it over the plot as a `.vz-empty` alert and leaves its content alone; it is taken out when the error ends. */
  host?: HTMLElement
}

/** The chart in an element. */
export interface Chart {
  /** What it shows now. To be read, not written. */
  readonly state: { readonly t0: number; readonly t1: number; readonly cursor: number | null }
  /** Draws again, at the element's size. The chart does this itself when its size changes. */
  draw(): void
  /** A new result for the same view, drawn whole. Colours, chosen rows and the legend's order stay; an error ends. */
  setData(next: ChartSpec): void
  /** Hides the series for which `shown` is false (a filter of the view's own; null: none). */
  setFilter(shown: ((series: { key: string; labels: Record<string, string> }) => boolean) | null): void
  setError(error: ChartError | null): void
  /** Chooses or lets go a legend row, as a press on it does. False when no more can be chosen. */
  toggle(key: string): boolean
  /** Takes the chart away: its listeners, what it watches and what it drew. The element keeps the height it reserved. */
  destroy(): void
  /** The text form as one string. */
  text(): string
  /** The colour a series has in the view, 1 to 8; 0 for Other. */
  slot(key: string): number
  /** The members of Other, largest first. */
  otherKeys(): string[]
  /** The figures the legend shows for each series, in the chart's format. */
  figures(): { key: string; names: string[]; slot: number; last: string; min: string; max: string }[]
}

export function vzChart(root: HTMLElement, spec: ChartSpec, options?: ChartOptions): Chart

/** The name a series is known by in the legend, in `toggle` and in a view's colours: its labels in order, `name=value`, joined by commas. */
export function seriesKey(labels: Record<string, string>): string
/** The order of size that decides which series are coloured: the highest `rank` (a series' highest value) first, ties by key. */
export function byRank(a: { key: string; rank: number }, b: { key: string; rank: number }): number

/** The colours a view starts with, for a page that knows them before the view's first chart: pairs of a series' key and its colour, 1 to 8. */
export function startColours(view: string, slots: Iterable<readonly [key: string, slot: number]>): void
/** The colours of one view given to another, as they are now. */
export function copyColours(from: string, to: string): void

/** A duration as the chart writes it, largest unit first: "15 s", "1 min 30 s". */
export function durationWords(ms: number): string
/** A legend row's accessible name when the page gives no `rowName` of its own. */
export function rowName(row: ChartRow): string

// ---- the Chart rules as functions, for what shows the same figures without the chart
export interface UnitScale {
  /** What a value is divided by before it is written. */
  div: number
  unit: string
  /** Written after each number on the axis: 'k', 'M' or ''. */
  suffix: string
  binary?: boolean
}
/** The unit a result is shown in, from its largest value. */
export function scaleUnit(unit: string, max: number): UnitScale
export interface ValueAxis {
  bottom: number
  top: number
  step: number
  ticks: number[]
}
/** The value axis that holds `lo` to `hi` and the threshold (all in the shown unit) on a plot of height `plotH`, with tick words `lineH` high. */
export function valueTicks(o: { lo?: number; hi?: number; threshold?: number | null; plotH: number; lineH: number; binary?: boolean; from?: number }): ValueAxis
export interface NumberFormat {
  dec: number
  /** A tick's words, from a value in the shown unit. */
  tick(value: number): string
  /** A figure's words, from a value as it arrived; '' for null. */
  value(raw: number | null): string
}
export function numberFormat(step: number, suffix?: string, div?: number): NumberFormat
/** The labels every series shares, and the others in the order that tells the series apart soonest. */
export function distinguish(series: readonly { labels: Record<string, string> }[]): { common: Record<string, string>; order: string[] }

// ---- the parts the chart is made of, for its own tests
export interface ColourMap {
  v: 8
  n: number
  owner: (string | null)[]
  s: Record<string, { slot: number; held: number; was: 'screen' | 'hidden' | 'away' }>
}
export function newMap(): ColourMap
export function slotOf(map: ColourMap, key: string): number
export function assignSeries<S extends { key: string; rank: number }>(map: ColourMap, series: readonly S[], view?: { visible?: ((series: S) => boolean) | null; filteredOut?: ((key: string) => boolean) | null }): ColourMap
export function recolour(map: ColourMap, model: ChartModel): ColourMap
export type ChartModel = Record<string, any>
export function chartModel(spec: ChartSpec, map: ColourMap, view: { t0: number; t1: number; filter?: unknown; filteredOut?: ((key: string) => boolean) | null }): ChartModel
export function drawnSet(model: ChartModel, chosen: { picked?: Set<string>; pickOrder?: string[] }): Record<string, any>
export function otherNote(model: ChartModel): { kind: string; text: string } | null
export function legendActions(model: ChartModel): string[]
export function chartFacts(model: ChartModel, drawn: Record<string, any>, spec: ChartSpec): Record<string, any>
export function textLines(model: ChartModel, drawn: Record<string, any>, facts: Record<string, any>, spec: ChartSpec, o: { title: string; fmt: NumberFormat; error?: string | null; clock?: ChartClock }): string[]
export function seriesName(model: ChartModel, series: Record<string, any>): string
export function fit(values: readonly string[], width: number, measure: (text: string) => number): string
export interface ChartClock {
  clock(at: number): string
  stamp(at: number, long?: boolean): string
  midnight(at: number): boolean
  day(at: number): string
  range(from: number, to: number): string
  ticks(from: number, to: number, step: number): number[]
}
export function clockOf(zone?: ChartZone, now?: (() => number) | null): ChartClock
