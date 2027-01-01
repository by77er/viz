import { memo, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { readerNow } from '../lib/clock'
import { vzChart, type ChartSpec, type SystemChart } from './systemChart'

/** The range a zoomed chart shows, as instants (epoch ms). */
export interface ShownRange {
  fromMs: number
  toMs: number
}

export interface ChartProps {
  /** The result on screen, as the system's chart takes it (charts/spec.ts). A new object is a new result. */
  spec: ChartSpec
  /** The view's colour map: series keep their colours for the tab's session under this name (Chart, "Series colour", 2). */
  view: string
  /** The id of the element the chart writes its text form into (`.vz-text-form`). */
  textFormId: string
  /**
   * An error after this result was drawn: the message lies over the plot and the legend keeps
   * the result's figures (Chart, "States"). `title` is what the text form says failed; the
   * node is what is shown.
   */
  error: { title: string; node: ReactNode } | null
  /** The range the chart shows changed by a zoom; null when it shows the whole result again. */
  onShownRange?: (range: ShownRange | null) => void
  /** Parked: laid out and drawn (the text form and the next switch need it) but not shown. */
  parked: boolean
}

const RESERVE = 'viz.chart.reserve:'

/** The legend rows and note lines the view's last result drew, so the next load reserves them before its data arrives (Chart, "Reserved height"). */
function reserved(view: string): CSSProperties {
  try {
    const v = JSON.parse(sessionStorage.getItem(RESERVE + view) ?? 'null') as { rows?: unknown; notes?: unknown } | null
    if (v && Number.isInteger(v.rows) && Number.isInteger(v.notes)) return { '--legend-rows': v.rows, '--legend-notes': v.notes } as CSSProperties
  } catch {
    // Nothing remembered.
  }
  return {}
}
function remember(view: string, root: HTMLElement): void {
  const rows = Number(root.style.getPropertyValue('--legend-rows'))
  const notes = Number(root.style.getPropertyValue('--legend-notes'))
  if (!Number.isInteger(rows) || !Number.isInteger(notes)) return
  try {
    sessionStorage.setItem(RESERVE + view, JSON.stringify({ rows, notes }))
  } catch {
    // Not remembered: the next load reserves the chart's fixed parts only.
  }
}

/** The reserved height of a view's chart before any chart is drawn (the waiting and empty states use it). */
export const reservedStyle = reserved

/**
 * The design system's chart for one result. This component owns no drawing: it hands the
 * system's chart each result in the device's zone, tells it of an error, and passes on the range
 * a person zooms to.
 */
export const Chart = memo(function Chart({ spec, view, textFormId, error, onShownRange, parked }: ChartProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const chart = useRef<SystemChart | null>(null)
  const [reserve] = useState(() => reserved(view))
  // The message of an error is React's, in an element of its own that the chart puts over the plot.
  const [errorHost] = useState(() => document.createElement('div'))
  const shownError = useRef<string | null>(null)
  const onRange = useRef(onShownRange)
  onRange.current = onShownRange

  // ---- the chart lives as long as its element, its view and its text form.
  useLayoutEffect(
    () => () => {
      chart.current?.destroy()
      chart.current = null
    },
    [view, textFormId],
  )

  // ---- a result: drawn before the frame that shows it.
  useLayoutEffect(() => {
    const root = rootRef.current!
    if (chart.current) chart.current.setData(spec)
    else
      chart.current = vzChart(root, spec, {
        view,
        textForm: textFormId,
        zone: 'local',
        now: readerNow,
        onRange: (r) => onRange.current?.(r && { fromMs: r.from, toMs: r.to }),
      })
    remember(view, root)
    shownError.current = null // a new result ends an error
  }, [spec, view, textFormId])

  // ---- an error after the result was drawn, and its end.
  const failed = error?.title ?? null
  useLayoutEffect(() => {
    if (failed === shownError.current) return
    shownError.current = failed
    chart.current?.setError(failed === null ? null : { title: failed, host: errorHost })
  }, [failed, spec, view, textFormId, errorHost])

  return (
    <>
      <div ref={rootRef} className={parked ? 'vz-chart is-parked' : 'vz-chart'} inert={parked} data-view={view} data-text-form={textFormId} style={reserve} data-testid="chart" />
      {error && createPortal(error.node, errorHost)}
    </>
  )
})
