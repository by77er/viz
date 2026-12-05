/**
 * The chart's code made ready before the first chart a view draws (review round 4, M-B1).
 *
 * A monitor's chart is the first chart its document draws when the monitor is opened from the
 * list: the system's chart then runs for the first time, and at 4x CPU its first draw took 45 to
 * 56 ms of the 75 to 86 ms between the answer and the frame that shows it (profiled here). A
 * chart drawn once before runs quicker. So once the list has drawn and the page is idle, one
 * chart is drawn out of sight (`visibility: hidden`, fixed over the window, inert and hidden from
 * assistive technology), and removed in the same task, with the colour map it kept for its view.
 * Nothing is shown, focused, announced or kept; it is done once per document.
 */
import { drawChart } from './systemChart'

const VIEW = 'viz-warm-up'
let done = false

export function warmChartWhenIdle(): void {
  if (done || typeof window === 'undefined' || typeof window.vzChart !== 'function') return
  done = true
  const ric = (window as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback
  const run = () => {
    const host = document.createElement('div')
    host.className = 'vz-chart'
    host.dataset.view = VIEW
    host.setAttribute('aria-hidden', 'true')
    host.inert = true
    Object.assign(host.style, { position: 'fixed', inset: '0', visibility: 'hidden', pointerEvents: 'none' })
    document.body.append(host)
    try {
      const n = 120
      const step = 30_000
      const t0 = Date.now() - n * step
      const series = [0, 1, 2].map((k) => ({ labels: { service: `warm-${k}` }, values: Array.from({ length: n }, (_, i) => 1.5 + Math.sin(i / 9 + k)) }))
      drawChart(host, { unit: '%', agg: 'mean', t0, step, series, threshold: { value: 2, label: '> 2% threshold' }, markers: [{ t: t0 + 60 * step, label: 'Fired 12:00' }], spans: [{ from: t0 + 60 * step, to: t0 + n * step, label: 'Firing since 12:00' }] })
    } catch {
      // Nothing is lost: the first real chart is drawn as before.
    } finally {
      host.remove()
      try {
        sessionStorage.removeItem('vz-series8:' + VIEW)
      } catch {
        // No storage: nothing was kept.
      }
    }
  }
  if (ric) ric(run, { timeout: 2000 })
  else setTimeout(run, 200)
}
