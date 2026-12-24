/* eslint-disable */
// Speed of the approval page (/connect, D107) on the built app, with 4x CPU slowdown and Fast 4G (165 ms), as
// e2e/measure-keys.cjs sets them, at the desktop layout (1440 x 900, mouse) or the phone layout (--phone: 400 x 800, touch
// emulation, coarse pointer). Measured here only. The API's answers are those of connect-states.cjs, from a server beside the build.
//
//   node e2e/measure-connect.cjs [--phone] [--runs 20] [--out <file>]     needs `npm run build`; run it alone (it measures time)
//
// One run is one fresh browser context, with nothing in its cache: the address an application opens is loaded, a box is
// unticked, a key is pasted, Sign in is pressed, and then Approve.
//
//   openText       before D107: the address opened -> the frame that shows the plain text (context: what the page replaced).
//   openTitle      the address opened -> the frame that shows the page's title (context: the door, the document and the
//                  scripts are three round trips at Fast 4G).
//   openFacts      the address opened -> the frame that shows who is asking (context: one round trip more).
//   factsPaint     control's answer arrived -> the frame that shows the facts. Budget "Receives a result": 100 ms.
//   tick           the press on a scope's box -> the frame that shows it unticked. Budget "Changes something local": 100 ms.
//   signInBusy     the press on Sign in -> the frame in which it is busy. Budget 100 ms.
//   keyPaint       the later of the two answers about the key arrived -> the frame that shows the tenant, with Approve ready. 100 ms.
//   approveBusy    the press on Approve -> the frame in which it is busy. Budget 100 ms.
//   donePaint      the approval's answer arrived -> the frame that says so. Budget 100 ms.
//   inp            the presses as the browser reports them (Event Timing), the worst per run. Budget 200 ms.
//   shift          every layout shift from the first frame to the last, summed. Budget 0.05.
//
// Every run records the 1-minute load average; the output records the core count. A row whose samples were mostly taken above a
// load of the core count is printed "not judged".
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const lib = require('./lib.cjs')
const { chromium } = lib
const { STATES, SEARCH, KEY } = require('./connect-states.cjs')

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback }
const PHONE = process.argv.includes('--phone')
const RUNS = Number(arg('runs', '20'))
const PORT = Number(process.env.VIZ_CONNECT_PORT || 18950)
const API = PORT + 1
const LAYOUT = PHONE ? { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } }
const FAST_4G = { offline: false, latency: 165, downloadThroughput: (9e6 / 8) * 0.9, uploadThroughput: (1.5e6 / 8) * 0.9 }
const CORES = os.cpus().length
const sorted = (xs) => xs.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b)
const p75 = (xs) => { const s = sorted(xs); return s.length ? s[Math.min(s.length - 1, Math.ceil(0.75 * s.length) - 1)] : null }
const median = (xs) => { const s = sorted(xs); return s.length ? s[Math.floor((s.length - 1) / 2)] : null }

/** Control as the page meets it: the door for a browser, the text when asked for it, the facts, and the two answers about a key. */
function startApi() {
  const state = STATES['signed-in']
  // The size and shape of control's own (control/src/oauth-http.ts `door` and `requestText`), without its words.
  const door = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Connection request</title><script>document.documentElement.hidden=true;location.replace('/connect'+location.search)</script></head><body><p>${'x'.repeat(900)}</p></body></html>`
  const text = `viz: an application asks to act on your tenant\n\n${`${'x'.repeat(100)}\n`.repeat(30)}`
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    const send = (status, type, body) => { res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(body) }
    const chunks = []
    req.on('data', (c) => chunks.push(c)).on('end', () => {
      if (u.pathname === '/oauth/authorize') {
        const accept = req.headers.accept ?? ''
        if (accept.includes('vnd.viz')) return send(200, 'application/vnd.viz.oauth-request+json; charset=utf-8', JSON.stringify(state.facts))
        return u.searchParams.has('viz_text') ? send(200, 'text/plain; charset=utf-8', text) : send(200, 'text/html; charset=utf-8', door)
      }
      if (u.pathname.endsWith('/whoami')) return send(200, 'application/json', JSON.stringify(state.who.body))
      if (u.pathname.endsWith('/oauth/approve')) { const a = JSON.parse(Buffer.concat(chunks).toString()).dryRun ? state.dry : state.approve; return send(a.status, 'application/json', JSON.stringify(a.body)) }
      send(404, 'application/json', '{}')
    })
  })
  return new Promise((r) => server.listen(API, '127.0.0.1', () => r(() => server.close())))
}

function instrument() {
  const m = (window.__m = { events: [], marks: {}, press: {}, arrived: {}, shift: 0 })
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.interactionId) m.events.push({ name: e.name, duration: e.duration }) }).observe({ type: 'event', durationThreshold: 16, buffered: true })
    new PerformanceObserver((l) => { for (const e of l.getEntries()) m.shift += e.value }).observe({ type: 'layout-shift', buffered: true })
  } catch {}
  const afterFrame = (fn) => requestAnimationFrame(() => { const ch = new MessageChannel(); ch.port1.onmessage = () => fn(performance.now()); ch.port2.postMessage(0) })
  const realFetch = window.fetch
  window.fetch = async (...a) => {
    const url = String(a[0] && a[0].url ? a[0].url : a[0])
    const real = /approve$/.test(url) && !/"dryRun":true/.test(String(a[1]?.body))
    const res = await realFetch(...a)
    // The latest answer of each kind: the key's two are drawn together.
    res.clone().text().then(() => { m.arrived[/authorize/.test(url) ? 'facts' : real ? 'done' : 'key'] = performance.now() }, () => {})
    return res
  }
  addEventListener('pointerdown', (e) => { for (const [name, sel] of [['tick', '[data-scope]'], ['signIn', '[data-testid=sign-in]'], ['approve', '[data-testid=approve]']]) if (e.target.closest?.(sel) && !m.press[name]) m.press[name] = e.timeStamp }, true)
  const once = (name) => { if (m.marks[name] === undefined) { m.marks[name] = null; afterFrame((t) => (m.marks[name] = t)) } }
  const q = (s) => document.querySelector(s)
  const watch = () => {
    if (q('h1')) once('title')
    if (q('[data-testid=facts]')) once('facts')
    if (m.press.signIn && q('[data-testid=sign-in][aria-busy=true]')) once('signInBusy')
    if (q('[data-testid=approve]:not([disabled])')) once('key')
    if (m.press.approve && q('[data-testid=approve][aria-busy=true]')) once('approveBusy')
    if (q('[data-testid=end]')) once('done')
  }
  new MutationObserver(watch).observe(document, { subtree: true, childList: true, attributes: true })
  addEventListener('change', (e) => { if (e.target.closest('[data-scope]')) once('tick') }, true)
}

async function slow(page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', FAST_4G)
}

async function main() {
  const stops = [await startApi(), await lib.serveBuild(PORT, API)]
  const browser = await chromium.launch()
  const runs = []
  const d = (a, b) => (a == null || b == null ? null : Math.round((b - a) * 10) / 10)
  const press = (page, sel) => (PHONE ? page.tap(sel) : page.click(sel))
  try {
    for (let i = 0; i < RUNS; i++) {
      const load = os.loadavg()[0]
      const run = { load: Math.round(load * 100) / 100 }
      {
        const ctx = await browser.newContext(LAYOUT)
        const page = await ctx.newPage()
        await slow(page)
        await page.goto(`http://127.0.0.1:${PORT}/oauth/authorize${SEARCH}&viz_text=1`)
        run.openText = await page.evaluate(() => new Promise((r) => new PerformanceObserver((l) => { const e = l.getEntriesByName('first-contentful-paint')[0]; if (e) r(Math.round(e.startTime * 10) / 10) }).observe({ type: 'paint', buffered: true })))
        await ctx.close()
      }
      const ctx = await browser.newContext(LAYOUT)
      await ctx.route((u) => u.hostname !== '127.0.0.1', (r) => r.fulfill({ status: 204 })) // the application's address: the page stays
      const page = await ctx.newPage()
      await page.addInitScript(instrument)
      if (PHONE && !(await page.evaluate(() => matchMedia('(pointer: coarse)').matches))) throw new Error('the phone run is void: the pointer is not coarse')
      await slow(page)
      const t0 = Date.now()
      await page.goto(`http://127.0.0.1:${PORT}/oauth/authorize${SEARCH}`, { waitUntil: 'commit' })
      await page.waitForFunction(() => window.__m?.marks.facts, null, { timeout: 60000 })
      const origin = await page.evaluate(() => performance.timeOrigin)
      await page.waitForTimeout(500)
      await press(page, '[data-scope="dashboards:write"]')
      await page.waitForFunction(() => window.__m.marks.tick)
      await page.fill('[data-testid=key-field]', KEY)
      await press(page, '[data-testid=sign-in]')
      await page.waitForFunction(() => window.__m.marks.key, null, { timeout: 60000 })
      await page.waitForTimeout(700) // past the time in which a press does not count
      await press(page, '[data-testid=approve]')
      await page.waitForFunction(() => window.__m.marks.done, null, { timeout: 60000 })
      await page.waitForTimeout(300)
      const m = await page.evaluate(() => window.__m)
      Object.assign(run, {
        openTitle: Math.round(origin - t0 + m.marks.title),
        openFacts: Math.round(origin - t0 + m.marks.facts),
        factsPaint: d(m.arrived.facts, m.marks.facts),
        tick: d(m.press.tick, m.marks.tick),
        signInBusy: d(m.press.signIn, m.marks.signInBusy),
        keyPaint: d(m.arrived.key, m.marks.key),
        approveBusy: d(m.press.approve, m.marks.approveBusy),
        donePaint: d(m.arrived.done, m.marks.done),
        inp: Math.max(0, ...m.events.map((e) => e.duration)),
        shift: Math.round(m.shift * 10000) / 10000,
      })
      runs.push(run)
      console.log(`run ${i + 1}: ${JSON.stringify(run)}`)
      await ctx.close()
    }
  } finally {
    await browser.close()
    for (const s of stops.reverse()) s()
  }
  const judged = runs.filter((r) => r.load <= CORES).length > runs.length / 2
  const rows = [['openText', null], ['openTitle', null], ['openFacts', null], ['factsPaint', 100], ['tick', 100], ['signInBusy', 100], ['keyPaint', 100], ['approveBusy', 100], ['donePaint', 100], ['inp', 200], ['shift', 0.05]]
  const table = rows.map(([k, budget]) => {
    const xs = runs.map((r) => r[k])
    const v = p75(xs)
    return { row: k, budget, p75: v, median: median(xs), worst: sorted(xs).at(-1), state: budget == null ? 'context' : v == null ? 'NO RESULT' : !judged && k !== 'shift' ? 'not judged' : v <= budget ? 'met' : 'NOT met' }
  })
  const out = { when: new Date().toISOString(), layout: PHONE ? 'phone 400x800, touch, coarse' : 'desktop 1440x900, mouse', cpu: '4x', network: 'Fast 4G 165 ms', cores: CORES, table, runs }
  const file = arg('out', null) ? path.resolve(arg('out')) : path.join(lib.ROOT, 'e2e', 'measurements', `connect-${PHONE ? 'phone' : 'desktop'}.json`)
  fs.writeFileSync(file, `${JSON.stringify(out, null, 1)}\n`)
  console.table(table)
  console.log(`cores ${CORES}, loads ${runs.map((r) => r.load).join(' ')}; written to ${path.relative(lib.ROOT, file)}`)
}

main().catch((e) => { console.error(e); process.exit(1) })
