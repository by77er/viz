/* eslint-disable */
// Images of what the app says when it cannot read, when somebody could not be told, and on a device whose clock is wrong (design/DECISIONS.md D122).
//
//   node e2e/told-shots.cjs <app dir with a dist/> <out dir> [only,names]
//
// Run once for the app before and once for the app after: the mock is this checkout's both times, the time is VIZ_E2E_NOW, and a state is what
// happened (the network went, the key was refused), then a minute and a half, never what a build does about it. Then, from design-system/:
//   node tools/shots.mjs compare <before> <after> <compare dir>
const path = require('node:path')
const fs = require('node:fs')
const lib = require('./lib.cjs')

const [root, out] = process.argv.slice(2, 4).map((p) => path.resolve(p))
const only = (process.argv[4] || '').split(',').filter(Boolean)
const { MOCK, Q_RATE } = lib
const APP = lib.APP
const ADMIN = 'viz_e2eOwnerKey000000_ownerSecretOwnerSecretOwnerSecret00'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const hook = (q) => fetch(`${MOCK}/__mock/${q}`)
const refused = (status, code) => (r) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ error: { code, message: status === 404 ? 'no such monitor' : 'the API key is not valid' } }) })
const busy = (r) => r.fulfill({ status: 503, contentType: 'application/json', headers: { 'Retry-After': '30' }, body: JSON.stringify({ status: 'error', errorType: 'unavailable', error: 'the query service is busy; retry' }) })
/** Presses Refresh where the page has it, and waits for what comes of it. */
const refresh = async (page) => { await page.click('[data-testid=refresh]', { timeout: 2000 }).catch(() => {}); await sleep(1200) }
const later = async (page) => { await page.clock.fastForward(90_000); await sleep(1500) }
const offline = async (page) => { await page.context().setOffline(true); await later(page) }

async function main() {
  fs.mkdirSync(out, { recursive: true })
  const stop = await lib.startServers(root)
  const KEYED_PORT = lib.APP_PORT + 20
  const stops = [stop, await lib.startMock(lib.MOCK_PORT + 10, ['--require-token', 'viz_e2eReadKey0000000_goodSecret', '--admin-token', ADMIN]), await lib.startPreview(KEYED_PORT, `http://127.0.0.1:${lib.MOCK_PORT + 10}`, root)]
  const browser = await lib.launch()
  const firing = (await (await fetch(`${MOCK}/api/v1/monitors`)).json()).monitors.find((m) => m.name === 'Checkout 5xx ratio').id
  const monitor = `/monitors?id=${firing}`
  const drawn = (page) => page.waitForSelector('[data-testid=monitor-chart][data-state=drawn]')
  const answered = (page) => page.waitForFunction(() => { const p = [...document.querySelectorAll('[data-testid=panel]')]; return p.length > 0 && p.every((x) => x.dataset.state === 'answered') })
  const STATES = {
    'list-no-network': ['/monitors', (p) => p.waitForSelector('[data-testid=monitor-row]'), offline],
    'monitor-no-network': [monitor, drawn, offline],
    'dashboard-no-network': ['/dashboards?id=services_overview', answered, async (p) => { await offline(p); await refresh(p) }, { show: '[data-panel=requests]' }],
    'panel-not-updated': ['/dashboards?id=services_overview', answered, async (p) => {
      await p.route('**/api/v1/query_range', (r) => (/^(sum\(rate\(http_requests_total\[|pod_cpu)/.test(new URLSearchParams(r.request().postData() || '').get('query')) ? busy(r) : r.continue()))
      await p.clock.fastForward(20_000)
      await refresh(p)
      await p.clock.fastForward(20_000)
      await sleep(800)
    }, { show: '[data-panel=requests]' }],
    // Somebody asks for something else while there is no connection.
    'dashboard-other-range': ['/dashboards?id=services_overview', answered, async (p) => { await offline(p); await p.click('[data-testid=preset-1h]'); await later(p) }, { show: '[data-panel=requests]' }],
    'explore-other-query': [`/explore?q=${encodeURIComponent(Q_RATE)}&from=now-3h&to=now`, (p) => p.waitForSelector('[data-testid=chart] svg.vz-plot', { state: 'attached' }), async (p) => {
      await offline(p)
      await p.click('.cm-content')
      await p.keyboard.press('Control+a')
      await p.keyboard.type('up')
      await p.keyboard.press('Escape') // the completion, not the query
      await p.keyboard.press('Control+Enter')
      await later(p)
    }, { show: '[data-testid=result]' }],
    'delivery-failed-list': ['/monitors', (p) => p.waitForSelector('[data-testid=monitor-row]'), async () => {}, { before: () => hook(`monitors?d112=1&delivery=${encodeURIComponent('HTTP 405')}`) }],
    'delivery-failed': [monitor, drawn, async () => {}, { before: () => hook(`monitors?delivery=${encodeURIComponent('HTTP 405')}`) }],
    // The network is away for as long as it takes to be told, and the picture is from half a second after it is back.
    'network-returned': [monitor, drawn, async (p) => {
      await p.context().setOffline(true)
      await p.waitForSelector('[data-testid=offline-banner]', { timeout: 3000 }).catch(() => {})
      await p.context().setOffline(false)
      await sleep(500)
    }],
    // A notification failed, and then nothing is read for an hour, past the next try.
    'delivery-failed-no-network': [monitor, drawn, async (p) => { await p.context().setOffline(true); await p.clock.fastForward(31_000); await sleep(1000); await p.clock.fastForward(3_600_000); await sleep(1500) }, { before: () => hook(`monitors?d112=1&delivery=${encodeURIComponent('HTTP 405')}`) }],
    'monitor-deleted': [monitor, drawn, async (p) => { await p.route(`**/api/v1/monitors/${firing}`, refused(404, 'not_found')); await refresh(p); await later(p) }],
    'key-refused': [monitor, drawn, async (p) => { await p.route('**/api/v1/**', refused(401, 'unauthorized')); await refresh(p); await later(p) }],
    'key-refused-dashboard': ['/dashboards?id=services_overview', answered, async (p) => { await p.route('**/api/v1/**', refused(401, 'unauthorized')); await refresh(p); await later(p) }],
    'empty-range': [`/explore?q=${encodeURIComponent(Q_RATE)}&from=now&to=now-1h`, () => sleep(1500), async () => {}],
    'empty-range-dashboard': ['/dashboards?id=services_overview&from=now&to=now-1h', () => sleep(1500), async () => {}],
    'wrong-clock': [`/explore?q=${encodeURIComponent(Q_RATE)}&from=now-15m&to=now`, (p) => p.waitForSelector('[data-testid=chart] svg.vz-plot', { state: 'attached' }), () => sleep(1500), { ahead: 300_000, before: () => hook('clock?on=1') }],
    help: ['/help', () => sleep(500), async () => {}, { full: true }],
    keys: ['/settings', (p) => p.waitForSelector('[data-testid=key-row]'), () => sleep(300), { key: ADMIN, full: true }],
  }
  try {
    for (const [name, [address, ready, then, opts = {}]] of Object.entries(STATES)) {
      if (only.length && !only.includes(name)) continue
      for (const theme of ['light', 'dark']) for (const width of [1440, 400]) {
        await hook('monitors?reset=1')
        await hook('clock?on=0')
        await opts.before?.()
        const layout = { viewport: { width, height: width === 1440 ? 900 : 800 }, colorScheme: theme, deviceScaleFactor: 1, ...(width === 400 ? { hasTouch: true, isMobile: true } : {}) }
        const ctx = opts.key ? await lib.contextWithKey(browser, opts.key, layout) : await browser.newContext(layout)
        const page = await ctx.newPage()
        // The page's own clock at the suites' time, so that a minute and a half does not have to be waited for. A device that is wrong has another.
        if (opts.ahead) await ctx.addInitScript(lib.clock.shiftDate, opts.ahead)
        else await page.clock.install({ time: Date.now() })
        try {
          await page.goto(`${opts.key ? `http://127.0.0.1:${KEYED_PORT}` : APP}${address}`)
          await ready(page)
          await sleep(600)
          await then(page)
          // On a phone the panels are under the fold: from the line over them on.
          if (opts.show && width === 400) { await page.evaluate((s) => document.querySelector(s).scrollIntoView({ block: 'center' }), opts.show); await sleep(300) }
          await page.screenshot({ path: path.join(out, `${name}-${theme}-${width}.png`), fullPage: !!opts.full })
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
