/**
 * When what a dashboard read by itself is put on screen (design/DECISIONS.md D122).
 *
 * Nobody asked for it, so nobody may notice it being drawn. An answer somebody waits for is drawn in the task it arrives in; these
 * wait here and are drawn one panel at a time, when the page is idle, never while the page scrolls (a chart costs more than a frame
 * on a slow machine) and not in a panel somebody is reading: its crosshair, its zoom or the text selected in it would go. The age in
 * the panel's head keeps counting meanwhile, so what waits here is never passed off as new.
 */
import { sinceScroll } from './drawSoon'

/** Nothing is drawn this soon after a scroll: another is likely to follow. */
export const AFTER_SCROLL_MS = 150
/** How often it is looked at whether somebody is done with the panels that wait for them. */
export const LOOK_AGAIN_MS = 500

export interface LaterJob {
  /** Somebody is reading what this would replace. */
  busy: () => boolean
  draw: () => void
}

const whenIdle = (fn: () => void): void => {
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback
  if (ric) ric(fn, { timeout: 1000 })
  else setTimeout(fn, 0)
}

export class Later {
  private readonly jobs = new Map<string, LaterJob>()
  private planned = false

  /** `job` waits to be drawn, in the place of an earlier one of the same name that still waits. */
  put(name: string, job: LaterJob): void {
    this.jobs.set(name, job)
    this.plan(0)
  }
  drop(name: string): void {
    this.jobs.delete(name)
  }
  clear(): void {
    this.jobs.clear()
  }
  get size(): number {
    return this.jobs.size
  }

  private plan(ms: number): void {
    if (this.planned || this.jobs.size === 0) return
    this.planned = true
    const next = () =>
      whenIdle(() => {
        this.planned = false
        this.next()
      })
    if (ms > 0) setTimeout(next, ms)
    else next()
  }

  /** Draws the first job nobody stands in the way of, and leaves the rest for the next idle time. */
  private next(): void {
    const still = AFTER_SCROLL_MS - sinceScroll()
    if (still > 0) return this.plan(still)
    for (const [name, job] of this.jobs) {
      if (job.busy()) continue
      this.jobs.delete(name)
      job.draw()
      return this.plan(0)
    }
    this.plan(LOOK_AGAIN_MS)
  }
}
