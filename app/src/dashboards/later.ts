/**
 * When a dashboard reads by itself, and when what it read is put on screen (design/DECISIONS.md D122).
 *
 * Nobody asked for it, so nobody may notice it being drawn. An answer somebody waits for is drawn in the task it arrives in; these
 * wait here and are drawn one panel at a time, when the page is idle, never while the page scrolls (a chart costs more than a frame
 * on a slow machine) and not in a panel somebody is reading: its crosshair, its zoom or the text selected in it would go. The age in
 * the panel's head keeps counting meanwhile, so what waits here is never passed off as new.
 */
import { sinceScroll } from './drawSoon'

/** Nothing is drawn this soon after a scroll: another is likely to follow. */
export const AFTER_SCROLL_MS = 150
/** The longest a read that has begun waits for a page that does not stop scrolling: well under the 60 s after which a panel says that viz did not answer. */
export const REST_AT_MOST_MS = 20_000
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

/**
 * The reading itself waits for the page to rest as well: twenty panels are some twenty requests and answers, none of them long, and
 * together a second's work for a slow phone, in which the page would scroll in jerks. What is put here goes on one at a time, when the
 * page is idle and not while it scrolls. A read that is `due` waits as long as the page scrolls: what it brought could not be drawn
 * before. Once it has `begun` its requests are on their way, and after `REST_AT_MOST_MS` they no longer wait for a scroll to end.
 */
export class Rest {
  private steps: (() => void)[] = []
  private planned = false
  private until = 0

  /** Calls `read` once the page rests, and returns what withdraws it. */
  due(read: () => void): () => void {
    this.until = Infinity
    return this.put(() => {
      this.until = performance.now() + REST_AT_MOST_MS
      read()
    })
  }
  /** Calls `step` when it is its turn, and returns what withdraws it. */
  put(step: () => void): () => void {
    this.steps.push(step)
    this.plan(0)
    return () => void (this.steps = this.steps.filter((s) => s !== step))
  }
  /** Settles when it is this one's turn, or at once when `signal` ends it: what follows then finds it ended. */
  turn(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) return resolve()
      const withdraw = this.put(() => {
        signal.removeEventListener('abort', ended)
        resolve()
      })
      const ended = () => {
        withdraw()
        resolve()
      }
      signal.addEventListener('abort', ended, { once: true })
    })
  }

  private plan(ms: number): void {
    if (this.planned || this.steps.length === 0) return
    this.planned = true
    const next = () =>
      whenIdle(() => {
        this.planned = false
        const still = Math.min(AFTER_SCROLL_MS - sinceScroll(), this.until - performance.now())
        if (still > 0) return this.plan(still)
        this.steps.shift()?.()
        this.plan(0)
      })
    if (ms > 0) setTimeout(next, ms)
    else next()
  }
}
