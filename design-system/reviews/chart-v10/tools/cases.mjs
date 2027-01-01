/* The cases of this review, each a result and what is done to the chart that shows it. One page can draw all of them with any build of the
   system: only the public script (dist/viz-chart.js) and stylesheet are used, so version 9 and version 10 are given the same numbers.
   The series are made here, seeded: named and sized after what the product's own mock and the readability review measured. */
const MIN = 60000, H = 60 * MIN, T1 = Date.UTC(2026, 10, 18, 12, 30), GB = 1e9
const lcg = (seed) => { let s = seed >>> 0; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296 }
const walk = (rnd, n, last, noise, shape = (i, v) => v) => { const out = new Array(n); let v = last; for (let i = n - 1; i >= 0; i--) { out[i] = shape(i, v); v += (rnd() - 0.5) * noise * last; v = Math.max(last * 0.55, Math.min(last * 1.5, v)) } return out }
const spec = (unit, series, more = {}) => { const n = 181, step = MIN; return { unit, agg: 'mean', t0: T1 - (n - 1) * step, step, series, ...more } }
const from = (seed, unit, rows, noise = 0.12, more, shape) => { const r = lcg(seed); return spec(unit, rows.map(([labels, last], k) => ({ labels, values: walk(r, 181, last, noise, shape && ((i, v) => shape(i, v, k))) })), more) }
const SERVICES = ['checkout', 'catalog', 'orders', 'auth', 'cart', 'search', 'payments', 'inventory', 'gateway', 'notifications'], ROUTES = ['/v1/login', '/v1/logout', '/v1/token', '/v1/orders', '/v1/cart', '/v1/search', '/v1/items', '/v1/pay', '/v1/health', '/v1/stock']
export const lib = { MIN, H, T1, lcg, walk, spec, from }
export const cases = {
  latency: { title: 'p95 latency by service', spec: () => from(3, 's', [[{ service: 'orders' }, 0.795], [{ service: 'checkout' }, 0.459], [{ service: 'catalog' }, 0.125], [{ service: 'auth' }, 0.0624]]) },
  marker: { title: 'p95 latency by service, a deploy under the crosshair', spec: () => from(26, 's', [[{ service: 'checkout' }, 2.16], [{ service: 'auth' }, 0.585]], 0.03, { markers: [{ t: T1 - (180 - 64) * MIN, label: 'Deploy checkout 4f2a9c' }] }) },
  spike: { title: 'p95 latency by service, after a spike to 30 s', spec: () => from(4, 's', [[{ service: 'orders' }, 0.795], [{ service: 'auth' }, 0.0601], [{ service: 'catalog' }, 0.0702], [{ service: 'cart' }, 0.0404]], 0.12, {}, (i, v, k) => (k === 0 && i > 60 && i < 66 ? 30 - Math.abs(63 - i) * 6 : v)) },
  rates: { title: 'Requests by route and status', spec: () => { const rows = []; const r = lcg(8); for (const [k, route] of ROUTES.entries()) for (const [status, share] of [['200', 1], ['404', 0.013], ['400', 0.0021], ['500', 0.0011]]) if (rows.length < 36) rows.push([{ service: k < 3 ? 'auth' : 'catalog', route, status }, 414 / 1.7 ** k * share * (0.7 + 0.6 * r())]); return from(9, '/s', rows) } },
  one: { title: 'Requests', spec: () => from(12, '/s', [[{ service: 'checkout' }, 572.4]]) },
  whole: { title: 'Targets that are up', spec: () => spec('', ['checkout', 'catalog', 'orders'].map((service, k) => ({ labels: { service }, values: Array.from({ length: 181 }, (_, i) => (k === 1 && i > 90 && i < 100 ? 0 : 1)) }))) },
  bytes: { title: 'Checkout pod memory', spec: () => from(14, 'B', [[{ pod: 'checkout-7d9f-x2k4p' }, 1.71 * GB], [{ pod: 'checkout-7d9f-m8c2q' }, 1.12 * GB], [{ pod: 'checkout-7d9f-r5t9w' }, 0.38 * GB]], 0.03, { threshold: { value: 2 * GB, label: '2 GB limit' } }) },
  eight: { title: 'Requests by service', spec: () => from(16, '/s', SERVICES.slice(0, 8).map((service, k) => [{ service }, [572, 414, 318, 207, 161, 96, 41.2, 14.6][k]]), 0.09) },
  many: { title: 'CPU by pod', spec: () => { const r = lcg(21), rows = Array.from({ length: 200 }, (_, i) => { const service = SERVICES[i % 10]; return [{ service, pod: `${service}-7d9f-${Math.floor(r() * 36 ** 5).toString(36).padStart(5, '0')}` }, 2.9 * r() ** 5 + 0.03] }); return from(22, 'cores', rows, 0.1) } },
  below: { title: 'Requests against last week', spec: () => { const wave = (a, w) => Array.from({ length: 181 }, (_, i) => a * Math.sin(i / w)); return spec('/s', [{ labels: { service: 'checkout' }, values: wave(7200, 19) }, { labels: { service: 'cart' }, values: wave(1800, 11) }]) } },
  odd: { title: 'Errors per request', spec: () => { const s = from(24, 'ratio', [[{ service: 'checkout' }, 0.0213], [{ service: 'catalog' }, 0.0042], [{ service: 'orders' }, 0.9994], [{ service: 'auth' }, 0.0006]], 0.02); s.series[1].values.fill(Infinity, 170); s.series[3].values.fill(NaN, 160); s.unit = 'ratio'; return s } },
}
/* What the review looks at. `then` runs in the page once every chart is drawn: `chart(n)` is not needed, each chart is on its element (`el.vz`). */
const each = (js) => `for (const el of document.querySelectorAll('.vz-chart')) { const c = el.vz; ${js} }`
export const scenes = {
  figures: { cases: ['latency', 'spike', 'bytes', 'one'], text: true },
  many: { cases: ['eight', 'rates', 'many'] },
  numbers: { cases: ['whole', 'below', 'odd'], text: true },
  crosshair: { cases: ['latency', 'rates', 'odd', 'marker'], then: each("c.state.cursor = 64; c.draw()") },
  filter: { cases: ['rates', 'rates'], then: "const [a, b] = document.querySelectorAll('.vz-chart'), own = (s) => s.labels.route === '/v1/login' || s.labels.status === '500'; a.vz.setFilter(own); b.vz.setFilter(own); b.vz.setFilter(null)" },
  grey: { cases: ['latency', 'eight', 'rates'], css: 'html{filter:grayscale(1)}' },
  forced: { cases: ['latency', 'bytes', 'rates'], forced: true },
  // the text spacing of WCAG 1.4.12, as a person's own style sheet sets it
  spacing: { cases: ['latency', 'rates'], css: '*{line-height:1.5!important;letter-spacing:0.12em!important;word-spacing:0.16em!important}', themes: ['light'] },
}
