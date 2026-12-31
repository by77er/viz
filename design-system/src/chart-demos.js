/* The demonstration charts: deterministic data, and the wiring of a page that holds them (the Chart preview, the reference, the fixture
   dashboard, the compositions and the flow screens). An application loads none of this. fixtures/generate.mjs calls the same recipes, so
   every page of the system draws the same numbers. */
import { vzChart, seriesKey as key } from './chart.js'

const NOW = Date.UTC(2026, 10, 18, 15, 16), MIN = 60000, H = 60 * MIN, D = 24 * H
const lcg = (seed) => { let s = seed >>> 0; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296 }
const walk = (rnd, n, base, noise, shape) => { const out = []; let v = base; for (let i = 0; i < n; i++) { v += (rnd() - 0.5) * noise; v = Math.max(base * 0.6, Math.min(base * 1.4, v)); out.push(Math.max(0, shape ? shape(i, v) : v)) } return out }
const newPod = () => ({ labels: { __name__: 'pod_cpu_usage_cores', namespace: 'prod', service: 'checkout-api', pod: 'checkout-api-7d9f8c6b5-new01', node: 'node-b' }, values: walk(lcg(99), 61, 3.4, 0.3) })
const demos = {
  s3() { const n = 61, r = lcg(7), t0 = NOW - 6 * H, step = 6 * MIN, at = (h, m) => Math.round((Date.UTC(2026, 10, 18, h, m) - t0) / step)
    const rise = (i, v) => (i < at(12, 52) ? v : i < at(13, 2) ? v + (500 - 330) * (i - at(12, 52)) / (at(13, 2) - at(12, 52)) : 520 + 392 * (1 - Math.exp(-(i - at(13, 2)) / 7)) / (1 - Math.exp(-22 / 7)) + (i === n - 1 ? 0 : (v - 330) * 0.3))
    const products = walk(r, n, 120, 14); for (let i = at(11, 10); i < at(11, 40); i++) products[i] = null
    return { unit: 'ms', agg: 'max', t0, step, threshold: { value: 500, label: '500 ms objective' }, spans: [{ from: Date.UTC(2026, 10, 18, 13, 7), to: NOW, label: 'Firing since 13:07' }], markers: [{ t: Date.UTC(2026, 10, 18, 9, 41), label: 'Deploy 09:41' }, { t: Date.UTC(2026, 10, 18, 13, 2), label: 'Above 13:02' }],
      series: [{ labels: { service: 'checkout-api', route: 'POST /v2/orders' }, values: walk(r, n, 330, 30, rise) }, { labels: { service: 'checkout-api', route: 'GET /v2/cart/{id}' }, values: walk(r, n, 360, 40) }, { labels: { service: 'checkout-api', route: 'GET /v2/products' }, values: products }] } },
  s8() { const n = 61, r = lcg(11), names = ['catalog', 'checkout-api', 'cart', 'search', 'auth', 'inventory', 'payments', 'recommendations'], base = [3900, 1284, 843, 656, 512, 318, 207, 96]
    return { unit: 'req/s', agg: 'mean', t0: NOW - 6 * H, step: 6 * MIN, series: names.map((s, i) => ({ labels: { namespace: 'prod', service: s }, values: walk(r, n, base[i], base[i] * 0.08) })) } },
  many(count, seed, svcs = ['checkout-api', 'cart', 'catalog', 'search', 'auth', 'inventory', 'payments', 'recommendations', 'gateway', 'notifications']) { const n = 61, r = lcg(seed), nodes = ['node-a', 'node-b', 'node-c', 'node-d'], hex = '0123456789abcdef', series = []
    for (let i = 0; i < count; i++) { const svc = svcs[i % (count > 40 ? Math.min(10, svcs.length) : Math.min(3, svcs.length))]; let id = ''; for (let k = 0; k < 5; k++) id += hex[Math.floor(r() * 16)]
      const base = 2.9 * Math.pow(r(), 5) + 0.03 // heavy-tailed: a few large, most near zero
      series.push({ labels: { __name__: 'pod_cpu_usage_cores', namespace: 'prod', service: svc, pod: svc + '-7d9f8c6b5-' + id, node: nodes[Math.floor(r() * 4)] }, values: walk(r, n, base, base * 0.1) }) }
    return { unit: 'cores', agg: 'max', t0: NOW - 6 * H, step: 6 * MIN, series } },
  s36() { return demos.many(36, 36) }, s200() { return demos.many(200, 200) },
  search() { return demos.many(36, 37, ['search']) }, // the same panel's query edited to another service's pods
  s36limit() { return { ...demos.s36(), threshold: { value: 3.5, label: '3.5 cores limit' } } },
  limit() { const s = demos.s36limit(); s.series.push(newPod()); return s },
  nodeb() { const s = demos.s36(); s.series = s.series.filter((x) => x.labels.node === 'node-b'); return s }, // the query narrowed to node="node-b": a second result (v7 review, M1) // a second result in which a new pod, larger than every coloured one, crosses the limit
  delta() { const n = 61, w = (i) => (2 * Math.PI * i) / 36
    return { unit: 'req/s', agg: 'mean', t0: NOW - 6 * H, step: 6 * MIN, series: [{ labels: { service: 'checkout-api' }, values: Array.from({ length: n }, (_, i) => +(120 * Math.sin(w(i))).toFixed(2)) }, { labels: { service: 'cart' }, values: Array.from({ length: n }, (_, i) => +(60 * Math.cos(w(i))).toFixed(2)) }] } },
  bytes() { const n = 61, r = lcg(23), MiB = 1048576
    return { unit: 'B', agg: 'max', t0: NOW - 6 * H, step: 6 * MIN, series: [['checkout-api', 690], ['catalog', 512], ['cart', 300]].map(([s, b]) => ({ labels: { service: s }, values: walk(r, n, b * MiB, b * MiB * 0.06) })) } },
  backtest() { const step = 5 * MIN, n = 7 * D / step + 1, r = lcg(5), t0 = NOW - 7 * D, a = Math.round(2.6 * D / step), b = Math.round(5.2 * D / step)
    const v = walk(r, n, 0.4, 0.05, (i, x) => (i >= a && i < a + 3 ? 1.25 + (x - 0.4) : i >= b && i < b + 6 ? 1.6 + (x - 0.4) : x))
    return { unit: '%', agg: 'max', t0, step, threshold: { value: 1, label: '1% threshold' }, spans: [{ from: t0 + a * step, to: t0 + (a + 3) * step - MIN, label: '14 min' }, { from: t0 + b * step, to: t0 + (b + 6) * step + MIN, label: '31 min' }], series: [{ labels: { service: 'cart' }, values: v }] } },
}

const init = () => { document.querySelectorAll('.vz-chart[data-demo]:not([data-ready])').forEach((el) => { el.dataset.ready = '1'; el.vz = vzChart(el, demos[el.dataset.demo]()); if (el.dataset.then) el.vz.setData(demos[el.dataset.then]())
    // data-pick="3": the largest members of Other picked out, as a person would (open Other, choose them): solid, dashed, dotted
    if (el.dataset.pick) { el.querySelector('[data-more]')?.click(); for (const k of el.vz.otherKeys().slice(0, +el.dataset.pick)) el.vz.toggle(k) } })
  // "Without the three largest": the three series with the highest maximum in the chart's data, whatever the chart
  document.querySelectorAll('[data-filter-for]:not([data-ready])').forEach((seg) => { seg.dataset.ready = '1'; seg.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b))
    const el = document.querySelector(`.vz-chart[data-view="${seg.dataset.filterFor}"]`); if (!el?.vz) return
    const keyOf = (s) => key(s.labels), top3 = new Set(demos[el.dataset.demo]().series.map((s) => [keyOf(s), Math.max(...s.values.filter((v) => v != null))]).sort((a, c) => c[1] - a[1]).slice(0, 3).map((x) => x[0]))
    el.vz.setFilter(b.dataset.filter === 'top3' ? (s) => !top3.has(s.key) : null) }) })
  // the panel's query: its own pods, or another service's, and back. A new result each time, in the same view, so the map holds the colours
  const current = (el) => { const spec = el.dataset.query === 'search' ? demos.search() : demos[el.dataset.demo](); if (el.dataset.query !== 'search' && el.dataset.added) spec.series.push(newPod())
    if (el.dataset.query === 'node-b') spec.series = spec.series.filter((s) => s.labels.node === 'node-b') // the query narrowed: node="node-b"
    return spec }
  document.querySelectorAll('[data-query-for]:not([data-ready])').forEach((seg) => { seg.dataset.ready = '1'; seg.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === b))
    const el = document.querySelector(`.vz-chart[data-view="${seg.dataset.queryFor}"]`); if (!el?.vz) return; el.dataset.query = b.dataset.query; el.vz.setData(current(el)) }) })
  // a new pod, larger than every pod in the view: a series new to the view when all eight slots are held joins Other, and the legend says it is larger
  document.querySelectorAll('[data-add-pod]:not([data-ready])').forEach((btn) => { btn.dataset.ready = '1'; btn.addEventListener('click', () => { const el = document.querySelector(`.vz-chart[data-view="${btn.dataset.addPod}"]`); if (!el?.vz || btn.disabled) return
    el.dataset.added = '1'; el.vz.setData(current(el)); btn.disabled = true }) }) }

export { demos, init }
