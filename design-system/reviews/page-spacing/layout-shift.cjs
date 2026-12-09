/* Layout shift of the loads this change moves (the Monitors and Dashboards lists, a monitor and a dashboard opened by address; the second
 * pair added for the review, m1/m2), before and after, alternating run by run, each answer held 600 ms (past the 400 ms after which the
 * waiting line shows), desktop (1440 x 900, mouse), phone (400 x 800, touch) and a narrow phone (320 x 800, touch; added for the second review, where a
 * monitor's head grows 98 px), CPU 4x, every layout-shift entry counted.
 *   node design-system/reviews/page-spacing/layout-shift.cjs <before app> <after app> <runs> <out.json> */
const os = require('node:os')
const fs = require('node:fs')
const lib = require(require('node:path').resolve(__dirname, '../../../app/e2e/lib.cjs'))
const [beforeDir, afterDir, runsArg, out] = process.argv.slice(2)
const RUNS = Number(runsArg || 10)
const PORT = Number(process.env.VIZ_SHIFT_PORT || 19010)
const MOCK = `http://127.0.0.1:${PORT + 2}`
const hook = (q) => fetch(`${MOCK}/__mock/monitors?${q}`)

const held = (ms) => async (r) => { await new Promise((ok) => setTimeout(ok, ms)); await r.continue().catch(() => {}) }

async function one(browser, origin, layout, address, ready, delayGet, route) {
  const ctx = await browser.newContext(layout !== 'desktop' ? { viewport: { width: layout === 'phone320' ? 320 : 400, height: 800 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } })
  await ctx.addInitScript(() => { window.__s = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__s.push({ v: e.value, input: e.hadRecentInput }) }).observe({ type: 'layout-shift', buffered: true }) })
  const page = await ctx.newPage()
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  await hook('reset=1')
  if (route) await page.route(route, held(600))
  else if (delayGet) await hook('delay=600&route=get&count=1')
  else await hook('delay=600&route=list&count=1')
  await page.goto(origin + address)
  await page.waitForSelector(ready, { timeout: 20000 })
  await page.waitForTimeout(2500)
  const s = await page.evaluate(() => window.__s)
  await ctx.close()
  return { all: s.reduce((a, e) => a + e.v, 0), entries: s.length }
}

async function main() {
  const stops = [await lib.startMock(PORT + 2), await lib.startPreview(PORT, MOCK, beforeDir), await lib.startPreview(PORT + 1, MOCK, afterDir)]
  const browser = await lib.chromium.launch()
  const rows = []
  try {
    const monitor = (await (await fetch(`${MOCK}/api/v1/monitors?filter=all`)).json()).monitors[0].id
    for (const layout of ['desktop', 'phone', 'phone320']) for (let i = 0; i < RUNS; i++) for (const [build, port] of [['before', PORT], ['after', PORT + 1]]) {
      const origin = `http://127.0.0.1:${port}`
      const load = os.loadavg()[0]
      const list = await one(browser, origin, layout, '/monitors', '[data-testid=monitor-row]', false)
      const mon = await one(browser, origin, layout, `/monitors?id=${monitor}`, '[data-testid=monitor-title]', true)
      const dlist = await one(browser, origin, layout, '/dashboards', '[data-testid=dashboard-row]', false, (u) => u.pathname === '/api/v1/control/dashboards')
      const dash = await one(browser, origin, layout, '/dashboards?id=services_overview', '[data-testid=dashboard-title]', false, '**/api/v1/control/dashboards/services_overview*')
      rows.push({ layout, run: i, build, load, list: list.all, monitor: mon.all, dashboards: dlist.all, dashboard: dash.all })
    }
    await hook('reset=1')
  } finally {
    await browser.close()
    for (const s of stops) s()
  }
  const q = (xs, p) => { const a = [...xs].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.ceil(p * a.length) - 1)] }
  const summary = []
  for (const layout of ['desktop', 'phone', 'phone320']) for (const what of ['list', 'monitor', 'dashboards', 'dashboard']) for (const build of ['before', 'after']) {
    const xs = rows.filter((r) => r.layout === layout && r.build === build).map((r) => r[what])
    const loads = rows.filter((r) => r.layout === layout && r.build === build).map((r) => r.load)
    summary.push({ layout, what, build, p75: +q(xs, 0.75).toFixed(4), median: +q(xs, 0.5).toFixed(4), worst: +Math.max(...xs).toFixed(4), loadMedian: +q(loads, 0.5).toFixed(2), loadMax: +Math.max(...loads).toFixed(2) })
  }
  fs.writeFileSync(out, JSON.stringify({ cores: os.cpus().length, runs: RUNS, rows, summary }, null, 1))
  console.table(summary)
}
main().catch((e) => { console.error(e); process.exit(1) })
