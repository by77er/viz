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
  /**
   * An array in which null is a gap, or a Float64Array in which NaN is one (design/DECISIONS.md D76). An infinite value is not a gap: it is
   * not drawn, and the legend, the readout and the text form write it as it came ("+Inf").
   */
  values: readonly (number | null)[] | Float64Array
  /** The series' last value as it came, where `values` cannot say it: a NaN, which in a Float64Array is a gap. Used while the chart shows the end of the result. */
  last?: number | null
}

/** A dashed line across the plot with its words ("> 0.02 threshold"); `value` is in the values' unit. `below`: past it is under it ("Below it at 01:41"). */
export interface ChartThreshold {
  value: number
  label: string
  below?: boolean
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
  /**
   * The unit the values arrive in: `B` or `B/s` (shown in binary steps), `s`, `ms`, `us` or `ns` (shown in one of them), `ratio` (shown in %),
   * any other name, kept as it is, or '' for none.
   */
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
  /** The scale the page chose for this chart and its neighbours (`shareScales`). Left out: the chart chooses its own from its own values. */
  scale?: ChartScale | null
}

/** The display unit of a chart's figures and axis, and the span its value axis holds beside its own values, both in the values' unit. */
export interface ChartScale {
  unit: UnitScale
  axis?: { lo: number; hi: number; threshold: number | null; whole: boolean } | null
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
  /** The time it is now. With it, a range of clock times that does not end today says its day ("18 Nov 09:30 to 12:30"). */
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
  /** The scale the page chose for several charts (`shareScales`), or null for the chart's own. The range shown, the crosshair and the chosen rows stay. */
  setScale(scale: ChartScale | null): void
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
  /** The figures the legend shows for each series, in the chart's words. */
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
/** The scale a result's figures are written in, one for all of them. */
export interface UnitScale {
  /** The unit as it is shown ("ms"). */
  unit: string
  /** What a value is divided by to be in that unit. */
  div: number
  /** The letter every figure carries where the unit keeps its name: '', 'M', 'G', 'T' or 'P'. */
  letter: string
  /** The axis steps in powers of two. */
  binary: boolean
  /** The most decimals a figure has. */
  dec: number
}
/** What the choice of a scale needs of a result. Numbers are in the result's own unit. */
export interface ScaleFacts {
  unit: string
  /** The middle one of the series' last values, by size; 0 when there is none. */
  typical: number
  lo: number
  hi: number
  threshold: number | null
  whole: boolean
}
export function scaleFacts(spec: Pick<ChartSpec, 'unit' | 'series' | 'threshold'>): ScaleFacts
/** The scale for figures of a typical size, the largest of which is `largest` (default: the typical one). */
export function scaleUnit(unit: string, typical: number, largest?: number): UnitScale
/** One scale for each of several results that are read together: those of one unit are shown in the same, and those that name the same `axis` hold one span of values. */
export function shareScales(results: readonly (ScaleFacts & { axis?: string | null })[]): ChartScale[]
/** The words of figures in a scale. `whole`: every value of the result is a whole number (`ScaleFacts.whole`). */
export interface FigureFormat {
  /** A value as it arrived, in words without its unit; '' for null. */
  value(raw: number | null | undefined): string
  /** How many decimals those words have. */
  dec(raw: number | null | undefined): number
  /** For a column of these values: what each of them holds free after its last digit, so that the points stand under each other (`data-pad`). */
  column(raws: readonly (number | null | undefined)[]): (raw: number | null | undefined) => string
  /** The values between `lo` and `hi`, zero or at least `tiny` in size, whose words are the widest. */
  reach(lo: number, hi: number, tiny: number, under?: number): number[]
}
export function figureFormat(scale: UnitScale, whole?: boolean): FigureFormat
/** A figure with its unit after it: "572/s", "6.7%", "62.4 ms". */
export function quantity(figure: string, unit: string): string
export interface ValueAxis {
  bottom: number
  top: number
  step: number
  ticks: number[]
}
/** The value axis that holds `lo` to `hi` and the threshold (all in the shown unit) on a plot of height `plotH`, with tick words `lineH` high and at most `room` characters long. */
export function valueTicks(o: { lo?: number; hi?: number; threshold?: number | null; plotH: number; lineH: number; binary?: boolean; whole?: boolean; from?: number; room?: number }): ValueAxis
/** The words of an axis's ticks, from a value in the shown unit. */
export function tickFormat(axis: ValueAxis): (value: number) => string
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
export function textLines(model: ChartModel, drawn: Record<string, any>, facts: Record<string, any>, spec: ChartSpec, o: { title: string; error?: string | null; clock?: ChartClock }): string[]
export function seriesName(model: ChartModel, series: Record<string, any>): string
export function fit(values: readonly string[], width: number, measure: (text: string) => number): string
/** What the readout shows in `room` pixels: a value and its unit are whole or not there, and the rest gives way to them (the Chart README, "Crosshair"). */
export function readoutOf(what: { times: readonly string[]; mark: string; parts: readonly { word: string; name: string; figure: string }[] }, room: number, wide: { time: (text: string) => number; words: (text: string) => number; figure: (text: string) => number; gap: number; least: number }): { time: string; mark: string; parts: { words: string; figure: string }[] }
export interface ChartClock {
  clock(at: number, seconds?: boolean): string
  stamp(at: number, long?: boolean, seconds?: boolean): string
  midnight(at: number): boolean
  day(at: number): string
  range(from: number, to: number): string
  /** The zone those words are in, "UTC", "UTC−9:30"; with both offsets when the clock changes between the two instants. */
  zone(from: number, to: number): string
  ticks(from: number, to: number, step: number): number[]
}
export function clockOf(zone?: ChartZone, now?: (() => number) | null): ChartClock
