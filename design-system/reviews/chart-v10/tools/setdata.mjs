// One chart given one result after another, alone in a page, at CPU 4x: what the chart itself costs between the answer and its picture.
//   node setdata.mjs name=<design-system dir>[,name=<dir>…] [--series 200] [--steps 721] [--rounds 24] [--phone] [--profile]
// Each build has a page of its own and they take turns, round by round, so a change of the machine's load meets all of them. `script` is the
// call of setData; `layout` the style and layout it left to do, forced right after it; `frame` from the call until the frame with the new
// picture was handed over. Medians and 75th percentiles. The dirs need their dist/ (npm run build). Only the differences say something: the
// budget is measured in the application (../../chart-speed/tools/ab.cjs).
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
const { chromium } = createRequire(import.meta.url)('playwright')
const arg = (name, or) => { const i = process.argv.indexOf('--' + name); return i < 0 ? or : process.argv[i + 1] }
const builds = process.argv[2].split(',').map((x) => ({ name: x.split('=')[0], dir: resolve(x.split('=')[1]) }))
const series = Number(arg('series', 200)), steps = Number(arg('steps', 721)), rounds = Number(arg('rounds', 24)), phone = process.argv.includes('--phone'), profile = process.argv.includes('--profile')
const tmp = mkdtempSync(join(tmpdir(), 'setdata-')), browser = await chromium.launch(), pages = []
for (const b of builds) {
  const file = join(tmp, b.name + '.html')
  writeFileSync(file, `<!doctype html><html lang="en" data-theme="light"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>setdata</title><link rel="stylesheet" href="file://${b.dir}/dist/viz.css">
<body class="vz"><main><section class="vz-panel"><div class="vz-panel-head"><h2 class="vz-panel-title">Requests by route and status</h2><span class="vz-panel-meta"><span data-range></span></span></div><div class="vz-chart" data-view="v" data-text-form="text"></div><div class="vz-text-form" id="text" hidden></div></section></main><script src="file://${b.dir}/dist/viz-chart.js"></script>`)
  const ctx = await browser.newContext(phone ? { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport: { width: 1440, height: 900 } }), page = await ctx.newPage()
  page.on('pageerror', (e) => { console.error(`${b.name}: page error: ${e.message}`); process.exitCode = 1 })
  await page.goto('file://' + file); await page.evaluate(() => document.fonts.ready)
  const cdp = await ctx.newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  await page.evaluate(({ series, steps }) => {
    const T0 = Date.UTC(2026, 10, 18, 9, 30), noise = (i, k) => ((i * 7919 + k * 104729) % 1000) / 1000
    window.result = (round) => ({ t0: T0, step: 15000, unit: '/s', agg: 'max', series: Array.from({ length: series }, (_, k) => { const v = new Float64Array(steps), size = 400 / (k + 1)
      for (let i = 0; i < steps; i++) v[i] = size * (2 + Math.sin(i / 60 + k + round) + 0.2 * noise(i + round, k)); return { labels: { route: '/v1/r' + (k % 25), status: String(200 + (k % 5)), pod: 'pod-' + k }, values: v } }) })
    window.chart = window.vzChart(document.querySelector('.vz-chart'), window.result(0))
  }, { series, steps })
  pages.push({ ...b, page, cdp, got: [] })
}
for (let r = 1; r <= rounds + 3; r++) for (const p of r % 2 ? pages : [...pages].reverse()) {
  if (profile && r === 4) { await p.cdp.send('Profiler.enable'); await p.cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await p.cdp.send('Profiler.start') }
  const one = await p.page.evaluate(async (r) => {
    const next = window.result(r); await new Promise((ok) => setTimeout(ok, 60)); await new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 0)))
    const t0 = performance.now(); window.chart.setData(next); const t1 = performance.now(); void document.documentElement.offsetHeight; const t2 = performance.now()
    await new Promise((ok) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = ok; c.port2.postMessage(0) })); return { script: t1 - t0, layout: t2 - t1, frame: performance.now() - t0 }
  }, r)
  if (r > 3) p.got.push(one) // the first three warm the page up
}
const at = (a, p) => [...a].sort((x, y) => x - y)[Math.ceil(p * a.length) - 1].toFixed(1).padStart(6)
for (const p of pages) console.log(p.name.padEnd(10), ['script', 'layout', 'frame'].map((k) => `${k} ${at(p.got.map((x) => x[k]), 0.5)} /${at(p.got.map((x) => x[k]), 0.75)}`).join('   '), `  (median / p75 of ${p.got.length}, ms)`)
if (profile) for (const p of pages) {
  const { profile: { nodes, samples, timeDeltas } } = await p.cdp.send('Profiler.stop'), byId = new Map(nodes.map((n) => [n.id, n])), up = new Map(); for (const n of nodes) for (const c of n.children ?? []) up.set(c, n.id)
  const self = new Map(), all = new Map(), add = (m, k, d) => m.set(k, (m.get(k) ?? 0) + d), name = (n) => `${n.callFrame.functionName || '(anonymous)'}:${n.callFrame.lineNumber + 1}`
  samples.forEach((id, i) => { const d = timeDeltas[i] / 1000 / rounds, seen = new Set(), chain = []; for (let x = id; x != null; x = up.get(x)) chain.push(name(byId.get(x)))
    if (!chain.some((x) => x.startsWith('setData'))) return; add(self, chain[0], d); for (const x of chain) if (!seen.has(x)) { seen.add(x); add(all, x, d) } })
  const top = (m, n) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${v.toFixed(1).padStart(7)}  ${k}`)
  const a = top(self, 26), b = top(all, 26); console.log(`\n${p.name}: ms a call, itself${' '.repeat(26)}with what it calls`); a.forEach((x, i) => console.log(x.padEnd(44), b[i] ?? ''))
}
await browser.close()
