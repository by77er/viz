/* The data of these screens, and what the chart will draw by itself once D118 is merged (stand-in.css says what). The incident, its times and
   its figures are the flows' (flows/fixture.js): Wednesday 18 Nov 2026, 15:16, acme-prod. */
(() => {
  const F = window.flows, D = window.vzChartDemos, { T, MIN, NOW } = F, m = F.markers, SVG = 'http://www.w3.org/2000/svg'
  const lcg = (seed) => { let s = seed >>> 0; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296 }
  const six = { t0: T(9, 16), step: 6 * MIN, n: 61 }
  // a day's walk that ends at the figure the screen states
  const walk = (seed, base, noise, last, dec = 0) => { const r = lcg(seed), out = []; for (let i = 0; i < 61; i++) out.push(+(base * (1 + noise * (r() - 0.5) + 0.05 * Math.sin(i / 9))).toFixed(dec)); out[60] = last; return out }
  const route = (r) => ({ service: 'checkout-api', route: r })
  const limit = { value: 500, label: 'fires above 500 ms' }, firing = F.firing()
  const errorsAll = () => { const e = F.errors().series, q = [212.4, 842.6, 229]; return e[0].values.map((_, i) => +(e.reduce((a, s, k) => a + s.values[i] * q[k], 0) / 1284).toFixed(2)) }
  const charts = {
    latency: () => ({ ...F.latency(), threshold: limit, spans: [firing], markers: [m.deploy] }),
    'latency-plain': () => ({ ...F.latency(), markers: [m.deploy] }),
    'latency-calm': () => { const s = F.latency(); s.series[0] = { ...s.series[0], values: walk(7, 330, 0.12, 318) }; return { ...s, threshold: limit, markers: [m.deploy] } },
    'latency-blind': () => { const s = F.latency(); return { ...s, series: [{ labels: { service: 'payments' }, values: walk(5, 0.4, 0.5, 0.41, 2).map((v, i) => (i > 38 ? null : v)) }], unit: '/s', threshold: { value: 1, label: 'fires above 1/s' } } },
    search: () => ({ unit: 'ms', agg: 'max', ...six, series: [{ labels: { service: 'search' }, values: walk(51, 86, 0.16, 84) }], threshold: { value: 300, label: 'fires above 300 ms' } }),
    errors: () => ({ ...F.errors(), markers: [m.deploy] }),
    requests: () => ({ unit: 'req/s', agg: 'mean', ...six, series: [['GET /v2/cart/{id}', 31, 840, 842.6], ['GET /v2/products', 32, 232, 229], ['POST /v2/orders', 33, 214, 212.4]].map(([r, seed, b, l]) => ({ labels: route(r), values: walk(seed, b, 0.1, l, 1) })), markers: [m.deploy] }),
    deps: () => ({ ...F.deps(), markers: [m.deploy] }),
    cpu: () => D.s36(),
    memory: () => D.bytes(),
    // the traces that were asked for, those over half a second: there are some from 13:02 on. Of the last two steps the second slowest is the 1 in 100
    durations: () => { const from = 38, steps = six.n - from, r = lcg(71), at = (a, b, i) => Math.round((a + (b - a) * Math.min(1, i / 12)) * (1 + 0.04 * (r() - 0.5))), line = (a, b, ends) => [...Array(from).fill(null), ...Array.from({ length: steps }, (_, i) => at(a, b, i))].map((v, i, all) => ends[i - all.length + ends.length] ?? v)
      return { unit: 'ms', agg: 'max', ...six, series: [{ labels: { quantile: 'p99' }, values: line(820, 1130, [1131, 1187]) }, { labels: { quantile: 'p50' }, values: line(540, 640, [638, 642]) }], markers: [m.deploy] } },
    logs: () => ({ ...F.logs(), spans: [firing], markers: [m.deploy] }),
  }
  const sparks = { requests: walk(41, 1290, 0.08, 1284), errors: errorsAll(), orders: F.latency().series[0].values, 'errors-calm': walk(61, 0.08, 0.5, 0.08, 2), 'orders-calm': walk(7, 330, 0.12, 318), 'budget-calm': Array.from({ length: 61 }, (_, i) => +(84.6 - i * 0.007).toFixed(2)), budget: Array.from({ length: 61 }, (_, i) => +(i < 38 ? 84.2 - i * 0.02 : 83.4 - (i - 38) * 1).toFixed(1)) }
  const el = (name, attrs, parent) => { const e = document.createElementNS(SVG, name); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); parent?.append(e); return e }

  function spark(svg) { const v = sparks[svg.dataset.spark], w = 136, h = 32, hi = Math.max(...v), lo = Math.min(...v), x = (i) => 1 + (i / (v.length - 1)) * (w - 6), y = (p) => 3 + (1 - (p - lo) / (hi - lo || 1)) * (h - 6)
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`); svg.setAttribute('preserveAspectRatio', 'xMaxYMid meet'); svg.replaceChildren()
    el('path', { d: v.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p).toFixed(1)}`).join('') }, svg); el('circle', { cx: x(v.length - 1), cy: y(v.at(-1)).toFixed(1), r: 2.5 }, svg) }

  // the legend on one line: what is not named is counted
  function legend(chart, line) { const all = chart.vz.figures(), kinds = all[0].names.map((_, i) => new Set(all.map((f) => f.names[i])).size), tells = kinds.indexOf(Math.max(...kinds)), named = all.filter((f) => f.slot), rest = all.length - named.length + (chart.vz.otherKeys?.().length ?? 0)
    const total = named.length + (all.some((f) => !f.slot) ? all.length - named.length : 0) + (rest && all.every((f) => f.slot) ? chart.vz.otherKeys().length : 0)
    const write = (n) => { line.replaceChildren(); const add = (html, cls) => { const s = document.createElement('span'); if (cls) s.className = cls; s.innerHTML = html; line.append(s) }
      add('Last', 'vz-legend-when'); for (const f of named.slice(0, n)) add(`<span class="vz-swatch" data-series="${f.slot}"></span><span>${f.names[tells]}</span> <b>${f.last}</b>`, 'vz-legend-name'); if (total > n) add(`and ${total - n} more`) }
    line.removeAttribute('data-cut'); let n = Math.min(named.length, named.length > 6 ? 4 : 6); write(n); while (n > 1 && line.scrollWidth > line.clientWidth) write(--n)
    line.toggleAttribute('data-cut', line.scrollWidth > line.clientWidth) }

  // one series, one colour on the whole page, whatever it is sorted by: a dashboard keeps one map of them, and this is the one it was saved with. What
  // is not in it gets its colour from the first chart that shows it
  const { startColours, seriesKey } = window.vzChartRules, given = new Map(['POST /v2/orders', 'GET /v2/cart/{id}', 'GET /v2/products'].map((r, i) => [seriesKey(route(r)), i + 1]))
  const coloursOf = (c, spec) => startColours(c.dataset.view, spec.series.map((s) => seriesKey(s.labels)).filter((k) => given.has(k)).map((k) => [k, given.get(k)]))
  const keepColours = (c) => { for (const f of c.vz.figures()) if (f.slot && !given.has(f.key)) given.set(f.key, f.slot) }

  // the series beside a chart: their colours are the chart's, and while an instant is pointed at their figures are that instant's
  function besides(c, spec) { const list = [...c.parentElement.querySelectorAll('table, .vz-wall-names')].find((e) => !c.contains(e)), rows = list ? [...list.querySelectorAll('tbody tr, li')] : [], of = (row) => c.vz.figures().find((f) => f.names.some((w) => row.textContent.includes(w)))
    for (const row of rows) { const f = of(row), s = row.querySelector('.vz-swatch'); if (f && s) s.dataset.series = f.slot }
    const head = list?.querySelector('[data-reads]'); if (!head) return () => {}
    const was = head.textContent, last = rows.map((r) => r.cells[1].textContent)
    return (at) => { const i = at == null ? -1 : Math.round((at - spec.t0) / spec.step); if (i < 0) head.textContent = was; else head.innerHTML = `<span><span class="vz-qty" data-running>${new Date(at).toISOString().slice(11, 16)}</span>, ${head.dataset.reads}</span>`
      rows.forEach((r, k) => { const v = spec.series.find((s) => s.labels && seriesKey(s.labels) === of(r)?.key)?.values[i]; r.cells[1].textContent = i < 0 ? last[k] : v == null ? '' : v.toLocaleString('en-US') }) } }

  // what is past the threshold, the highest point, and the state under the axis
  function watch(chart, spec) { const svg = chart.querySelector('svg.vz-plot'), th = svg.querySelector('.vz-threshold'), base = svg.querySelector('.vz-baseline'); if (!th || !base) return
    const x0 = +th.getAttribute('x1'), x1 = +th.getAttribute('x2'), yt = +th.getAttribute('y1'), y0 = +base.getAttribute('y1'), n = spec.series[0].values.length, x = (i) => x0 + ((x1 - x0) * i) / (n - 1), y = (v) => y0 + ((yt - y0) * v) / spec.threshold.value
    let d = '', top = [0, 0]; for (const s of spec.series) { let run = []; const end = () => { if (run.length > 1) d += `M${run[0][0].toFixed(1)} ${yt}` + run.map((p) => `L${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('') + `L${run.at(-1)[0].toFixed(1)} ${yt}Z`; run = [] }
      s.values.forEach((v, i) => { if (v != null && v > top[1]) top = [i, v]; if (v == null || v <= spec.threshold.value) { const p = s.values[i - 1]; if (run.length && v != null && p != null) run.push([x(i - 1 + (p - spec.threshold.value) / (p - v)), yt]); end(); return } if (!run.length) { const p = s.values[i - 1]; if (p != null) run.push([x(i - 1 + (spec.threshold.value - p) / (v - p)), yt]) } run.push([x(i), y(v)]) }); end() }
    svg.querySelectorAll('.vz-wash, .vz-peak, [data-peak]').forEach((e) => e.remove()); if (!d) return
    svg.prepend(el('path', { class: 'vz-wash', d })); const t = new Date(spec.t0 + top[0] * spec.step).toISOString().slice(11, 16)
    el('circle', { class: 'vz-peak', cx: x(top[0]), cy: y(top[1]), r: 5 }, svg); const w = el('text', { class: 'vz-on-plot', 'data-peak': '', x: x(top[0]) - 12, y: y(top[1]) - 8, 'text-anchor': 'end' }, svg); w.textContent = `Highest: ${top[1]} at ${t}` }

  // the threshold's words start after a marker that would strike them through
  function clear(chart, spec) { const words = spec.threshold && [...chart.querySelectorAll('text.vz-on-plot')].find((t) => t.textContent === spec.threshold.label); if (!words) return
    for (const l of chart.querySelectorAll('.vz-marker')) { const x = +l.getAttribute('x1'), b = words.getBBox(); if (x > b.x - 4 && x < b.x + b.width + 4) words.setAttribute('x', x + 6) } }

  function draw() {
    document.querySelectorAll('.vz-spark[data-spark]').forEach(spark)
    for (const c of document.querySelectorAll('.vz-chart[data-chart]:not([data-ready])')) {
      if (!c.getClientRects().length) { if (!c.waits) { c.waits = true; addEventListener('resize', () => requestAnimationFrame(draw)) } continue } // not on this width of the page: drawn when it is shown
      c.dataset.ready = ''; const spec = charts[c.dataset.chart]()
      if (c.dataset.shade === 'none') spec.spans = []
      if (c.dataset.marks === 'none') spec.markers = [] // another day
      if (c.dataset.old != null) for (const s of spec.series) s.values = [...s.values.slice(0, -2), s.values.at(-1), null] // last read at 15:11, with the figures the page states: the axis goes on to now, the lines do not
      if (c.dataset.scale) { const fit = () => { c.style.zoom = String(+c.dataset.scale * Math.min(innerWidth / 1920, innerHeight / 1080)) }; fit(); addEventListener('resize', fit) }
      const states = c.querySelector('.vz-states'); let reads = () => {}; coloursOf(c, spec); c.vz = window.vzChart(c, spec, { onCursor: (at) => reads(at) }); keepColours(c); reads = besides(c, spec); const over = () => { if (c.dataset.watch != null) watch(c, spec) }
      const line = c.dataset.legend === 'line' ? document.createElement('div') : null; if (line) { line.className = 'vz-legend-line'; line.setAttribute('aria-hidden', 'true'); c.append(line) } if (states) c.insertBefore(states, line)
      const after = () => { over(); clear(c, spec); if (line) legend(c, line) }; after(); new ResizeObserver(() => requestAnimationFrame(after)).observe(c); document.fonts?.addEventListener?.('loadingdone', () => requestAnimationFrame(after)) } }
  window.standIn = { charts, sparks, draw }
  draw()
})()
