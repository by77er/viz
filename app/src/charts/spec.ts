/**
 * From a result to what the design system's chart takes, and the figures of a result where it is
 * read without the chart. Pure: no page.
 *
 * The chart draws a regular grid of values, given in the unit they came in: it knows bytes, time
 * and ratios, and chooses the unit they are shown in from the result (the Chart README, "Unit").
 * So nothing is converted here, and the result's own arrays go to the chart as they are.
 */
import { figureFormat, quantity, scaleFacts, shareScales, type ChartSpec, type FigureFormat, type ScaleFacts, type UnitScale } from '../../../design-system/dist/viz-chart.mjs'
import type { AlignedData } from '../lib/series'
import type { UnitId } from '../lib/units'

/** A figure with its unit after it, as the chart writes the two. */
export { quantity }

/** What the chart calls the units this app infers. It keeps any other name as it is and writes it after a figure. */
const CHART_UNIT: Record<UnitId, string> = { seconds: 's', bytes: 'B', 'bytes/s': 'B/s', percentunit: 'ratio', percent: '%', rps: '/s', cores: 'cores', none: '' }
export const chartUnit = (unit: string): string => CHART_UNIT[unit as UnitId] ?? unit

/**
 * A series the API returned with no labels (`sum(rate(x[5m]))`) has nothing to be named by,
 * and the chart names a legend row by its labels. Its one true name is the query it is the
 * value of, so that is the label it is given.
 */
export function chartLabels(labels: Record<string, string>, query: string): Record<string, string> {
  for (const k in labels) if (labels[k] !== '') return labels
  return { query }
}

export interface SpecInput {
  data: AlignedData
  /** Epoch seconds and the step in seconds, as queried. */
  start: number
  step: number
  /** The values' unit, by the chart's name for it (`chartUnit`). */
  unit: string
  /** The query the result answers: the name of a series that has no labels. */
  query: string
  /** Why the result may be incomplete, in one sentence, for the text form; null when nothing says so. */
  partial?: string | null
}

export function toSpec({ data, start, step, unit, query, partial = null }: SpecInput): ChartSpec {
  return {
    unit,
    t0: Math.round(start * 1000),
    step: Math.round(step * 1000),
    series: data.series.map((s) => ({ labels: chartLabels(s.labels, query), values: s.values, ...(s.nan === undefined ? {} : { last: NaN }) })),
    partial,
  }
}

/** A result's figures in the chart's words: its unit, and the words for each of its values. */
export interface Figures extends FigureFormat {
  unit: string
}
const figuresIn = (scale: UnitScale, whole: boolean): Figures => ({ unit: scale.unit, ...figureFormat(scale, whole) })
/** The scale a chart of one result alone chooses. */
const scaleOf = (facts: ScaleFacts): UnitScale => shareScales([facts])[0]!.unit

/** The figures as the chart of this result writes them, for what shows them without it (a table, a text). */
export function figuresOf(spec: Pick<ChartSpec, 'unit' | 'series' | 'threshold' | 'scale'>): Figures {
  const facts = scaleFacts(spec)
  return figuresIn(spec.scale?.unit ?? scaleOf(facts), facts.whole)
}

/** The same for figures that are not a chart's series: one unit and one scale for all of them. */
export function figuresFor(unit: string, values: readonly (number | null | undefined)[]): Figures {
  const facts = scaleFacts({ unit, series: values.map((v) => ({ labels: {}, values: [v ?? null] })) })
  return figuresIn(scaleOf(facts), facts.whole)
}

/** One figure alone in a sentence, with its unit and no zeros at its end that say nothing: "8.37%", "1 s", "1.5 GiB", "1,235 messages". */
export function figureWords(unit: string, v: number): string {
  const f = figuresFor(unit, [v])
  return quantity(f.value(v).replace(/(\.\d*?)0+(?=\D*$)/, '$1').replace(/\.(?=\D*$)/, ''), f.unit)
}

let everyDigit: Intl.NumberFormat | undefined
/**
 * A number somebody wrote (a threshold, a bucket's bound) in the unit it is read in, with every digit it has: "99.95%", "2.5 ms",
 * "1,000 messages". A size in KiB or more is rounded like any figure: few sizes written in bytes end there.
 */
export function writtenWords(unit: string, v: number): string {
  const { div, binary, unit: shown } = scaleOf(scaleFacts({ unit, series: [{ labels: {}, values: [v] }] }))
  const n = Number((v / div).toPrecision(12))
  return binary && div > 1 ? figureWords(unit, v) : quantity(Math.abs(n) < 1e15 ? (everyDigit ??= new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 })).format(n) : String(n), shown)
}
