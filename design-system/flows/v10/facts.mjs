/* The figures that the sentences of these screens state, worked out from the data that the charts draw: the design system's own week (the error
   ratio of cart) and the week of checkout-api's routes. compose.mjs takes them from here, so no sentence can differ from its chart.
   `node facts.mjs` prints them, and runs the ruler's own detector on the week to compare its firings with those that data.js draws. */
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
const here = new URL('.', import.meta.url), MIN = 60000, read = (p) => readFileSync(new URL(p, here), 'utf8')
const none = { readyState: 'complete', querySelector: () => null, querySelectorAll: () => [], addEventListener() {} }, ctx = { document: none, addEventListener() {}, requestAnimationFrame() {}, ResizeObserver: class { observe() {} } }
ctx.window = ctx; ctx.globalThis = ctx; vm.createContext(ctx)
for (const f of ['../../dist/viz-chart.js', '../fixture.js', '../../reviews/system-v10/stand-in.js', 'data.js']) vm.runInContext(read(f), ctx)
const charts = ctx.standIn.charts, sorted = (v) => [...v].sort((a, b) => a - b), at99 = (v) => sorted(v)[Math.ceil(v.length * 0.99) - 1]
const long = (s) => Math.round((s.to - s.from) / MIN), when = (t) => new Date(t).toISOString().slice(5, 16).replace('T', ' ')
/** How long each stretch without a value was, in minutes. */
const gaps = (v, step) => { const out = []; let run = 0; for (const x of [...v, 0]) if (x == null) run++; else { if (run) out.push(run * step); run = 0 } return out }
/** What a chart of a week says: its last and highest value, what it was at most for 99% of the week, for how long it would have fired, and where it has no values. */
export const week = (name) => { const c = charts[name](), v = c.series[0].values, top = Math.max(...v); return { last: v.at(-1), highest: top, at: when(c.t0 + v.indexOf(top) * c.step), at99: at99(v), mean: v.reduce((a, x) => a + x, 0) / v.length, fired: (c.spans ?? []).map(long), from: (c.spans ?? []).map((s) => when(s.from)), gaps: gaps(v, c.step / MIN) } }
/** The lengths of the firings in words: the two, or from the shortest to the longest. */
export const lengths = (l) => { const s = sorted(l); return { times: l.length, shortest: s[0], longest: s.at(-1) } }
if (process.argv[1]?.endsWith('facts.mjs')) {
  for (const n of ['week-1', 'week-2', 'week-0.4', 'week-share', 'week-unlike', 'orders-1000']) { const w = week(n); console.log(`${n}: last ${w.last}, highest ${w.highest} at ${w.at}, 99% of the week at most ${w.at99}, mean ${w.mean.toFixed(3)}, fired ${w.fired.length}${w.fired.length ? `: ${w.fired.slice(0, 6).map((x, i) => `${w.from[i]} for ${x} min`).join(', ')}${w.fired.length > 6 ? ', …' : ''}` : ''}`); if (w.fired.length > 2) console.log('  ', lengths(w.fired)) }
  const { robustZ } = await import('../../../anomaly/src/index.ts'), b = charts['week-1'](), v = b.series[0].values, ts = v.map((_, i) => b.t0 + i * b.step), out = []
  for (const p of robustZ.detect({ ts, values: v }, { windowMs: 1500 * MIN, k: 2, spread: 'quantile', spreadQuantile: 0.99, stepMs: b.step }).points) if (p.anomalous) { const l = out.at(-1); if (l && p.ts - l.to <= 10 * MIN) l.to = p.ts; else out.push({ from: p.ts, to: p.ts }) }
  const found = out.map((s) => [when(s.from), long(s) + 10]), drawn = week('week-unlike'), same = JSON.stringify(found) === JSON.stringify(drawn.from.map((f, i) => [f, drawn.fired[i]])) // it goes on firing for 10 min after the last value that was unusual
  console.log(`the ruler's detector: ${found.map(([f, l]) => `${f} for ${l} min`).join(', ')}; ${same ? 'as drawn' : 'NOT as drawn: ' + JSON.stringify(drawn.from)}`); if (!same) process.exit(1)
}
