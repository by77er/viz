/* eslint-disable */
// Images of every view of the app, for a change of the design system that draws them all anew (design/DECISIONS.md D119).
//
//   node e2e/system-shots.cjs <app dir with a dist/> <out dir> [only,names]
//
// Run once for the app built on the design system before and once for the one after: the mock is this checkout's both times and the range is
// a fixed one, so what differs is the style sheet. Then, from design-system/:
//   node tools/shots.mjs compare <before> <after> <compare dir>
const path = require('node:path')
const fs = require('node:fs')
const lib = require('./lib.cjs')

const [root, out] = process.argv.slice(2, 4).map((p) => path.resolve(p))
const only = (process.argv[4] || '').split(',').filter(Boolean)
const { MOCK, APP, Q_RATE, Q_MANY, Q_BAD, T0, T1 } = lib
const ADMIN = 'viz_e2eOwnerKey000000_ownerSecretOwnerSecretOwnerSecret00'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const RANGE = `from=${T0}&to=${T1}`
const explore = (q, extra = '') => `/explore?q=${encodeURIComponent(q)}&${RANGE}${extra}`

async function main() {
  fs.mkdirSync(out, { recursive: true })
  const KEYED_PORT = lib.APP_PORT + 20
  const stops = [await lib.startServers(root), await lib.startMock(lib.MOCK_PORT + 10, ['--require-token', 'viz_e2eReadKey0000000_goodSecret', '--admin-token', ADMIN]), await lib.startPreview(KEYED_PORT, `http://127.0.0.1:${lib.MOCK_PORT + 10}`, root)]
  const browser = await lib.launch()
  const monitors = (await (await fetch(`${MOCK}/api/v1/monitors`)).json()).monitors
  const firing = monitors.find((m) => m.name === 'Checkout 5xx ratio').id
  const plot = (page) => page.waitForSelector('[data-testid=chart] svg.vz-plot', { state: 'attached' })
  const answered = (page) => page.waitForFunction(() => { const p = [...document.querySelectorAll('[data-testid=panel]')]; return p.length > 0 && p.every((x) => x.dataset.state === 'answered') })
  const rows = (id) => (page) => page.waitForSelector(`[data-testid=${id}]`)
  const still = () => sleep(1200)
  const VIEWS = {
    explore: [explore(Q_RATE), plot],
    'explore-36-series': [explore(Q_MANY), plot],
    'explore-table': [explore(Q_RATE, '&view=table'), still],
    'explore-text': [explore(Q_RATE, '&view=text'), still],
    'explore-refused': [explore(Q_BAD), still],
    'explore-nothing-found': [explore('no_such_metric_total'), still],
    'explore-start': ['/explore', still],
    dashboards: ['/dashboards', still],
    dashboard: [`/dashboards?id=services_overview&${RANGE}`, answered],
    // One of each: drawn, a number, a kind of panel viz does not draw yet, a query it refuses, one without an answer, words.
    'dashboard-kinds': [`/dashboards?id=pod_capacity&${RANGE}`, async (p) => { await p.waitForSelector('[data-testid=load-summary][data-state=loaded]', { state: 'attached' }); await sleep(600) }],
    'dashboard-none': ['/dashboards?id=no_such_dashboard', still],
    monitors: ['/monitors', rows('monitor-row')],
    'monitor-firing': [`/monitors?id=${firing}`, (p) => p.waitForSelector('[data-testid=monitor-chart][data-state=drawn]')],
    settings: ['/settings', rows('key-row'), { key: ADMIN }],
    help: ['/help', still],
    search: [explore(Q_RATE), async (p) => { await plot(p); await p.keyboard.press('Control+k'); await sleep(500) }],
    'no-such-page': ['/nope', still],
  }
  try {
    for (const [name, [address, ready, opts = {}]] of Object.entries(VIEWS)) {
      if (only.length && !only.includes(name)) continue
      for (const theme of ['light', 'dark']) for (const width of [1440, 400]) {
        const layout = { viewport: { width, height: width === 1440 ? 900 : 800 }, colorScheme: theme, deviceScaleFactor: 1, ...(width === 400 ? { hasTouch: true, isMobile: true } : {}) }
        const ctx = opts.key ? await lib.contextWithKey(browser, opts.key, layout) : await browser.newContext(layout)
        const page = await ctx.newPage()
        await page.clock.install({ time: Date.now() })
        try {
          await page.goto(`${opts.key ? `http://127.0.0.1:${KEYED_PORT}` : APP}${address}`)
          await ready(page)
          await sleep(700)
          await page.screenshot({ path: path.join(out, `${name}-${theme}-${width}.png`) })
          console.log('ok   ', name, theme, width)
        } catch (e) {
          console.log('FAIL ', name, theme, width, String(e).split('\n')[0])
          process.exitCode = 1
          await page.screenshot({ path: path.join(out, `${name}-${theme}-${width}.png`) }).catch(() => {})
        }
        await ctx.close()
      }
    }
  } finally {
    await browser.close()
    for (const s of stops) s()
  }
}
main().catch((e) => { console.error(e); process.exit(1) })
