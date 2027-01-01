/* eslint-disable */
// Pictures of the application with two builds of it, for this review: the same mock, the same data and the same steps, through tools/shots.mjs.
//   node reviews/chart-v10/tools/app-shots.cjs <before app dir> <after app dir> <work dir> <compare dir> [name,name]
// Both app dirs need their dist/. At 400 px the pointer is coarse. Ports: VIZ_SHOTS_PORT (18980) and the two after it. Exit 1 when a picture could not be taken.
const path = require('node:path'), fs = require('node:fs'), { spawnSync } = require('node:child_process')
const lib = require('../../../../app/e2e/lib.cjs')
const [beforeDir, afterDir, work, compare, wanted] = process.argv.slice(2).map((p, i) => (i < 4 ? path.resolve(p) : p.split(',')))
const PORT = Number(process.env.VIZ_SHOTS_PORT || 18980), MOCK = `http://127.0.0.1:${PORT + 2}`, SHOTS = path.resolve(__dirname, '../../../tools/shots.mjs')
const range = `from=${lib.T0}&to=${lib.T1}`, explore = (q, more = '') => `/explore?q=${encodeURIComponent(q)}&${range}${more}`, board = (id, more = '') => `/dashboards?id=${id}&${range}${more}`
const settle = { wait: 1200 }, tell = (p) => ({ eval: `fetch('${MOCK}/__mock/${p}')` }), row = '[data-testid=chart] tbody tr[data-key] .vz-series'
const states = (firing) => [
  ['explore', explore(lib.Q_RATE)],
  ['explore-36', explore(lib.Q_MANY), [], [1150, 2100]],
  ['explore-200', explore('viz_synthetic_series'), [], [1150, 2100]],
  ['explore-latency', explore(lib.Q_P95)],
  ['explore-bytes', explore('pod_memory_working_set_bytes')],
  ['explore-no-unit', explore('up')],
  ['explore-crosshair', explore(lib.Q_MANY), [{ hover: 'svg.vz-plot' }, { wait: 300 }], [1150, 2100]],
  ['explore-row-chosen', explore(lib.Q_RATE), [{ click: row }, { wait: 300 }, { hover: '.vz-nav-name' }]],
  ['explore-other-opened', explore(lib.Q_MANY), [{ click: '[data-more]' }, { wait: 300 }, { hover: '.vz-nav-name' }], [1900, 3000]],
  ['explore-table', explore(lib.Q_MANY, '&view=table'), [], [1900, 2900]],
  ['explore-text', explore(lib.Q_MANY, '&view=text'), [], [1500, 2400]],
  ['explore-empty', explore('no_such_metric_total')],
  ['explore-error', explore(lib.Q_BAD)],
  ['explore-waiting', explore(lib.Q_RATE), [tell('delay?ms=3000'), { wait: 150 }, { click: '[data-testid=run]' }, { wait: 1000 }, tell('delay?ms=0')]],
  ['dashboard-overview', board('services_overview'), [{ wait: 1200 }], [2600, 7200]],
  ['dashboard-service', board('service_red', '&var.service=orders&var.status=500'), [{ wait: 800 }], [2200, 4600]],
  ['dashboard-states', board('pod_capacity'), [{ wait: 800 }], [2000, 4200]],
  ['monitor-firing', `/monitors?id=${firing}`, [{ wait: 800 }], [1700, 2600]],
]
;(async () => {
  const stopMock = await lib.startMock(PORT + 2)
  try {
    const list = (await fetch(`${MOCK}/api/v1/monitors?filter=all`).then((r) => r.json())).monitors
    for (const [label, dir, port] of [['before', beforeDir, PORT], ['after', afterDir, PORT + 1]]) {
      const stop = await lib.startPreview(port, MOCK, dir), out = path.join(work, label), file = path.join(work, `${label}.json`)
      try {
        fs.mkdirSync(out, { recursive: true })
        fs.writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${port}/explore`, name: 'app', states: states(list.find((m) => m.name === 'Checkout 5xx ratio').id).filter(([n]) => !wanted || wanted.includes(n)).flatMap(([name, url, steps = [], heights = [1100, 1700]]) =>
          [1440, 400].map((width, i) => ({ name: `${name}-${width}`, url: `http://127.0.0.1:${port}${url}`, width, height: heights[i], scale: 1, steps: [settle, ...steps], ...(i ? { coarse: true } : {}) }))) }))
        const r = spawnSync(process.execPath, [SHOTS, 'scenario', file, out], { encoding: 'utf8', maxBuffer: 1 << 26 })
        fs.writeFileSync(path.join(work, `${label}.log`), r.stdout + r.stderr)
        if (r.status !== 0) throw new Error(`${label}: ${r.stderr.slice(-800)}`)
      } finally { stop() }
    }
    const r = spawnSync(process.execPath, [SHOTS, 'compare', path.join(work, 'before'), path.join(work, 'after'), compare, 'Before', 'After'], { stdio: 'inherit' })
    if (r.status !== 0) throw new Error('the pairs could not be put together')
  } finally { stopMock() }
})().catch((e) => { console.error(e); process.exit(1) })
