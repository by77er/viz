/* The data of the flows' screens that the composed screens of version 10 do not have, drawn by the same script (reviews/system-v10/stand-in.js).
   The incident, its clock and its figures are the same: Wednesday 18 Nov 2026, 15:16 UTC, acme-prod. The past week is the design system's own
   fixture (the error ratio of cart, 7 days at a 5 min step); when a rule would have fired is worked out here from its values, never typed in. */
(() => {
  const F = window.flows, D = window.vzChartDemos, S = window.standIn, { T, MIN, NOW } = F, m = F.markers, DAY = 1440 * MIN, SVG = 'http://www.w3.org/2000/svg'
  const lcg = (seed) => { let s = seed >>> 0; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296 }
  const six = { t0: T(9, 16), step: 6 * MIN }
  const at = (t) => Math.round((t - six.t0) / six.step)
  /** 61 points of 6 min: about `calm` until 12:58, then up to `full` by 13:04, where it stays. */
  const fills = (seed, calm, full) => { const r = lcg(seed); return Array.from({ length: 61 }, (_, i) => (i < at(T(12, 58)) ? Math.round(calm * (1 + 0.35 * (r() - 0.5))) : i === at(T(12, 58)) ? Math.round((calm + full) / 2) : full)) }
  const pod = (p) => ({ service: 'checkout-api', pod: 'checkout-api-7d9f8c6b5-' + p })

  /** When a rule would have fired: the value above `value` for `minutes` without a break. From the first point above it, as the ruler counts. */
  const fired = (b, value, minutes) => { const v = b.series[0].values, out = []; let from = null
    v.forEach((x, i) => { const over = x != null && x > value; if (over && from === null) from = i; if ((!over || i === v.length - 1) && from !== null) { const long = (i - from) * b.step - minutes * MIN; if (long > 0) out.push({ from: b.t0 + from * b.step + minutes * MIN, to: b.t0 + i * b.step, label: `${Math.round(long / MIN)} min` }); from = null } })
    return out }
  const week = (value, minutes = 10, label = `fires above ${value}%`) => () => { const b = D.backtest(); return { ...b, threshold: { value, label }, spans: fired(b, value, minutes) } }

  const UNLIKE = [[14, 5, 41, 20], [16, 20, 6, 25]]
  /** Seven days of a 5 min step for the routes of checkout-api: a day's rhythm, and today as the incident has it (flows/fixture.js). */
  const days = { t0: NOW - 7 * DAY, step: 5 * MIN }, today = F.latency()
  const weekOf = (k, base, seed) => { const r = lcg(seed), v = today.series[k].values
    return Array.from({ length: 2017 }, (_, i) => { const t = days.t0 + i * days.step, j = Math.round((t - today.t0) / today.step); return j >= 0 ? v[Math.min(j, v.length - 1)] : Math.round(base * (1 + 0.09 * Math.sin((2 * Math.PI * (((t % DAY) / 3600000) - 9)) / 24) + 0.08 * (r() - 0.5))) }) }
  const statement = (name, seed, calm, full, last) => { const r = lcg(seed); return { labels: { service: 'payments-db', statement: name }, values: Array.from({ length: 61 }, (_, i) => (i === 60 ? last : i < at(T(12, 58)) ? Math.round(calm * (1 + 0.3 * (r() - 0.5))) : i === at(T(12, 58)) ? Math.round((calm + full) / 3) : Math.round(full * (1 + 0.06 * (r() - 0.5))))) } }

  Object.assign(S.charts, {
    connections: () => ({ unit: '', agg: 'max', ...six, series: [['x2k4p', 61, 17], ['q8m1z', 62, 15], ['r4t6w', 63, 14]].map(([p, seed, calm]) => ({ labels: pod(p), values: fills(seed, calm, 50) })), threshold: { value: 45, label: 'critical above 45' }, markers: [m.deploy] }),
    'connections-plain': () => { const { threshold, ...c } = S.charts.connections(); return c },
    'latency-450': () => ({ ...F.latency(), threshold: { value: 450, label: 'critical above 450 ms' }, markers: [m.deploy] }),
    'latency-500': () => ({ ...F.latency(), threshold: { value: 500, label: 'critical above 500 ms' }, markers: [m.deploy] }),
    'latency-600': () => ({ ...F.latency(), threshold: { value: 600, label: 'critical above 600 ms' }, markers: [m.deploy] }),
    'deps-500': () => ({ ...F.deps(), threshold: { value: 500, label: 'critical above 500 ms' }, markers: [m.deploy] }),
    statements: () => ({ unit: 'ms', agg: 'max', ...six, series: [statement('SELECT payment_intents', 71, 28, 618, 624), statement('UPDATE payment_intents', 72, 34, 252, 255), statement('INSERT payment_events', 73, 12, 14, 14)], markers: [m.deploy] }),
    'orders-1000': () => ({ unit: 'ms', agg: 'max', ...days, series: today.series.map((x, k) => ({ labels: x.labels, values: weekOf(k, [332, 330, 119][k], 81 + k) })), threshold: { value: 1000, label: 'fires above 1000 ms' } }),
    'week-1': week(1), 'week-2': week(2), 'week-0.4': week(0.4),
    'week-share': () => ({ ...D.backtest(), threshold: { value: 0.5, label: '0.5% may fail' }, spans: [] }),
    // when the ruler's own detector (anomaly/src/detectors/robustz.ts, a window of 1,500 min, k 2) would have fired on this week: `node facts.mjs` works it out
    'week-unlike': () => { const { threshold, ...b } = D.backtest(); return { ...b, spans: UNLIKE.map(([d, h, min, long]) => ({ from: T(h, min, d), to: T(h, min, d) + long * MIN, label: `${long} min` })) } },
  })

  /** What is past the threshold is filled, and the highest point says its value and when: with the day, because the range is a week. */
  function past(c, spec) { const svg = c.querySelector('svg.vz-plot'), th = svg?.querySelector('.vz-threshold'), base = svg?.querySelector('.vz-baseline'); if (!th || !base) return // without a threshold nothing is past it
    const x0 = +th.getAttribute('x1'), x1 = +th.getAttribute('x2'), yt = +th.getAttribute('y1'), y0 = +base.getAttribute('y1'), v = spec.series[0].values, lim = spec.threshold.value, x = (i) => x0 + ((x1 - x0) * i) / (v.length - 1), y = (p) => y0 + ((yt - y0) * p) / lim
    svg.querySelectorAll('.vz-wash, .vz-peak, [data-peak]').forEach((e) => e.remove())
    const el = (n, a) => { const e = document.createElementNS(SVG, n); for (const [k, w] of Object.entries(a)) e.setAttribute(k, w); return e }
    let d = '', run = []; const end = () => { if (run.length > 1) d += `M${run[0][0].toFixed(1)} ${yt}` + run.map((p) => `L${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('') + `L${run.at(-1)[0].toFixed(1)} ${yt}Z`; run = [] }
    v.forEach((p, i) => { if (p != null && p > lim) run.push([x(i), y(p)]); else end() }); end()
    if (d) svg.prepend(el('path', { class: 'vz-wash', d }))
    const top = v.reduce((a, p, i) => (p != null && p > v[a] ? i : a), 0), when = new Date(spec.t0 + top * spec.step), day = `${when.getUTCDate()} ${when.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })} ${when.toISOString().slice(11, 16)}`
    svg.append(el('circle', { class: 'vz-peak', cx: x(top), cy: y(v[top]), r: 5 })); const w = el('text', { class: 'vz-on-plot', 'data-peak': '', x: x(top) - 12, y: y(v[top]) + 4, 'text-anchor': 'end' }); w.textContent = `Highest: ${+v[top].toPrecision(3)} on ${day}`; svg.append(w) }

  for (const c of document.querySelectorAll('.vz-chart[data-flow]')) c.dataset.chart = c.dataset.flow
  S.draw()
  // the chart draws itself again when its width or its fonts change, and that takes away what was added to it
  for (const c of document.querySelectorAll('.vz-chart[data-past]')) { const spec = S.charts[c.dataset.chart](), go = () => c.vz && !c.querySelector('[data-peak]') && past(c, spec); go(); new MutationObserver(go).observe(c, { childList: true, subtree: true }) }
  document.querySelector('[data-here]')?.scrollIntoView({ block: 'end' }) // a page that opens at the thing it is about
  // the screens can be walked: a button that leads on opens the screen that follows
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-to]'); if (b) location.href = b.dataset.to })
  window.flowData = { UNLIKE }
})()
