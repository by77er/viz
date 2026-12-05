/* eslint-disable */
// Speed of Settings, Keys on the built app against the mock, with 4x CPU slowdown and Fast 4G
// (165 ms), as e2e/measure-monitors.cjs sets them, at the desktop layout (1440 x 900, mouse) or
// the phone layout (--phone: 400 x 800, touch emulation, coarse pointer). Measured here only.
//
//   node e2e/measure-keys.cjs [--phone] [--runs 20] [--keys 50] [--shell-only] [--app <dir>] [--out <file>]
//
// --shell-only ends each run at settingsShell (for comparing builds without the keys section, such as
// main's); --app serves the build in <dir>/dist (default this app); --out writes the JSON there
// instead of e2e/measurements/keys-<layout>.json.
//
// One run is one fresh tab, signed in with the owner key, on a mock reset and seeded with
// --keys keys (and its own two): Help is loaded, then Settings is pressed in the navigation;
// once the list is drawn, New key… is pressed, a name and a scope are filled in, and Create key
// is pressed.
//
//   settingsShell  the press on "Settings" -> the frame that shows the Settings page (its title).
//                  Budget row "Moves to a view whose data is not loaded": 100 ms.
//   settingsList   the press on "Settings" -> the frame that shows every key's row (context: it
//                  includes the keys chunk and the list's round trip at Fast 4G).
//   firstPaint     the list's body arrived -> the frame that shows its first screen of rows (the
//                  app's first frame, as many rows as its window shows: the table's data-first-rows,
//                  read from the page; 8 at every width in round 5). Budget row
//                  "Receives a result": 100 ms after it arrives, coarse first, refined in place.
//   listPaint      the list's body arrived -> the frame that shows every row (context).
//   listDom        the list's body arrived -> the rows are in the document (before style, layout
//                  and paint): where listPaint's time goes (context).
//   createBusy     the press on Create key -> the frame in which it is busy. Budget 100 ms.
//   createShown    the press on Create key -> the frame that shows the secret dialog (context:
//                  one round trip at Fast 4G).
//   secretPaint    the create's answer arrived -> the frame that shows the secret. Budget 100 ms.
//   inp            the presses as the browser reports them (Event Timing), the worst per run. Budget 200 ms.
//
// Every run records the 1-minute load average at its start and end (os.loadavg, as `uptime`
// prints it); the output records the core count and a calibration task. A row whose samples were
// mostly taken above a load of the core count is printed "not judged".
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const lib = require('./lib.cjs')
const { chromium } = lib

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback }
const PHONE = process.argv.includes('--phone')
const SHELL_ONLY = process.argv.includes('--shell-only')
const RUNS = Number(arg('runs', '20'))
const KEYS = Number(arg('keys', '50'))
const APP = `http://127.0.0.1:${lib.APP_PORT + 70}`
const MOCK = `http://127.0.0.1:${lib.MOCK_PORT + 70}`
const OWNER = 'viz_measureOwnerKey00_ownerSecretOwnerSecretOwnerSecret0'
const READ = 'viz_measureReadKey000_readOnlySecretReadOnlySecretReadOn'
const LAYOUT = PHONE ? { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } }
const FAST_4G = { offline: false, latency: 165, downloadThroughput: (9e6 / 8) * 0.9, uploadThroughput: (1.5e6 / 8) * 0.9 }
const CORES = os.cpus().length
const calibrate = () => { const t0 = performance.now(); let x = 0; for (let i = 0; i < 3e7; i++) x += Math.sqrt(i) % 7; return [performance.now() - t0, x] }
const sorted = (xs) => xs.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b)
const p75 = (xs) => { const s = sorted(xs); return s.length ? s[Math.min(s.length - 1, Math.ceil(0.75 * s.length) - 1)] : null }
const median = (xs) => { const s = sorted(xs); return s.length ? s[Math.floor((s.length - 1) / 2)] : null }
const hook = (q) => fetch(`${MOCK}/__mock/keys?${q}`).then((r) => r.json())

function instrument([total]) {
  const m = (window.__m = { events: [], marks: {}, press: {}, arrived: {} })
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.interactionId) m.events.push({ name: e.name, duration: e.duration, t: e.startTime }) }).observe({ type: 'event', durationThreshold: 16, buffered: true })
  } catch {}
  const afterFrame = (fn) => requestAnimationFrame(() => { const ch = new MessageChannel(); ch.port1.onmessage = () => fn(performance.now()); ch.port2.postMessage(0) })
  const realFetch = window.fetch
  window.fetch = async (...a) => {
    const url = String(a[0] && a[0].url ? a[0].url : a[0])
    const method = (a[1] && a[1].method) || 'GET'
    const res = await realFetch(...a)
    if (/\/api\/v1\/control\/keys/.test(url)) res.clone().text().then(() => { m.arrived[method === 'GET' ? 'list' : 'create'] ??= performance.now() }, () => {})
    return res
  }
  // The press as the browser stamps it: pointerdown for a mouse or a finger (the system's press script paints from it).
  addEventListener('pointerdown', (e) => { for (const [name, sel] of [['settings', 'nav a[href="/settings"]'], ['create', '[data-testid=create-submit]']]) if (e.target.closest(sel) && !m.press[name]) m.press[name] = e.timeStamp }, true)
  const once = (name) => { if (m.marks[name] === undefined) { m.marks[name] = null; afterFrame((t) => (m.marks[name] = t)) } }
  const watch = () => {
    if (m.press.settings) {
      if (document.querySelector('h1.vz-page-title')?.textContent === 'Settings') once('settings:shell')
      const n = document.querySelectorAll('[data-testid=key-row]').length
      const first = Number(document.querySelector('[data-testid=keys-table]')?.dataset.firstRows || 8)
      if (n > 0 && n >= Math.min(first, total)) { m.first ??= n; once('settings:first') }
      if (n >= total) { m.marks['settings:dom'] ??= performance.now(); once('settings:list') }
    }
    if (m.press.create) {
      if (document.querySelector('[data-testid=create-submit][aria-busy=true]')) once('create:busy')
      if (document.querySelector('[data-testid=secret-dialog][open] [data-testid=secret-value]')) once('create:shown')
    }
  }
  new MutationObserver(watch).observe(document, { subtree: true, childList: true, attributes: true })
}

async function main() {
  const stops = [await lib.startMock(lib.MOCK_PORT + 70, ['--require-token', READ, '--admin-token', OWNER])]
  stops.push(await lib.startPreview(lib.APP_PORT + 70, MOCK, arg('app', undefined)))
  const browser = await chromium.launch(PHONE ? {} : {})
  const runs = []
  const [cal] = calibrate()
  try {
    for (let i = 0; i < RUNS; i++) {
      await hook(`reset=1&seed=${KEYS}`)
      const total = KEYS + 2
      const load0 = os.loadavg()[0]
      const ctx = await lib.contextWithKey(browser, OWNER, { ...LAYOUT })
      const page = await ctx.newPage()
      await page.addInitScript(instrument, [total])
      const cdp = await ctx.newCDPSession(page)
      await page.goto(`${APP}/help`)
      await page.waitForSelector('nav a[href="/settings"]')
      const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
      if (PHONE && !coarse) throw new Error('the phone run is void: the pointer is not coarse')
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
      await cdp.send('Network.enable')
      await cdp.send('Network.emulateNetworkConditions', FAST_4G)
      await page.waitForTimeout(300)
      if (PHONE) await page.tap('nav a[href="/settings"]')
      else await page.click('nav a[href="/settings"]')
      if (SHELL_ONLY) {
        await page.waitForFunction(() => window.__m.marks['settings:shell'], null, { timeout: 60000 })
        await page.waitForTimeout(300)
        const m = await page.evaluate(() => window.__m)
        const run = { settingsShell: Math.round((m.marks['settings:shell'] - m.press.settings) * 10) / 10, inp: Math.max(0, ...m.events.map((e) => e.duration)), load: [Math.round(load0 * 100) / 100, Math.round(os.loadavg()[0] * 100) / 100] }
        runs.push(run)
        console.log(`run ${i + 1}: ${JSON.stringify(run)}`)
        await ctx.close()
        continue
      }
      await page.waitForFunction(() => window.__m.marks['settings:list'], null, { timeout: 60000 })
      await page.waitForTimeout(300)
      if (PHONE) await page.tap('[data-testid=new-key]')
      else await page.click('[data-testid=new-key]')
      await page.waitForSelector('[data-testid=create-dialog][open]')
      await page.fill('[data-testid=create-name]', `measured ${i}`)
      await page.check('[data-scope="read"]')
      await page.waitForTimeout(300)
      if (PHONE) await page.tap('[data-testid=create-submit]')
      else await page.click('[data-testid=create-submit]')
      await page.waitForFunction(() => window.__m.marks['create:shown'], null, { timeout: 60000 })
      await page.waitForTimeout(400)
      const m = await page.evaluate(() => window.__m)
      const d = (a, b) => (a == null || b == null ? null : Math.round((b - a) * 10) / 10)
      const run = {
        settingsShell: d(m.press.settings, m.marks['settings:shell']),
        settingsList: d(m.press.settings, m.marks['settings:list']),
        firstPaint: d(m.arrived.list, m.marks['settings:first']),
        listPaint: d(m.arrived.list, m.marks['settings:list']),
        listDom: d(m.arrived.list, m.marks['settings:dom']),
        firstRows: m.first ?? null,
        createBusy: d(m.press.create, m.marks['create:busy']),
        createShown: d(m.press.create, m.marks['create:shown']),
        secretPaint: d(m.arrived.create, m.marks['create:shown']),
        inp: Math.max(0, ...m.events.map((e) => e.duration)),
        load: [Math.round(load0 * 100) / 100, Math.round(os.loadavg()[0] * 100) / 100],
        uptime: `load average: ${os.loadavg().map((x) => x.toFixed(2)).join(', ')}`,
      }
      runs.push(run)
      console.log(`run ${i + 1}: ${JSON.stringify(run)}`)
      await ctx.close()
    }
  } finally {
    await browser.close()
    for (const s of stops.reverse()) s()
  }
  const rows = SHELL_ONLY ? [['settingsShell', 100], ['inp', 200]] : [['settingsShell', 100], ['settingsList', null], ['firstPaint', 100], ['listPaint', null], ['listDom', null], ['createBusy', 100], ['createShown', null], ['secretPaint', 100], ['inp', 200]]
  const judged = runs.filter((r) => r.load[0] <= CORES).length > runs.length / 2
  const table = rows.map(([k, budget]) => {
    const xs = runs.map((r) => r[k])
    const v = p75(xs)
    return { row: k, budget, p75: v, median: median(xs), worst: sorted(xs).at(-1), state: budget == null ? 'context' : !judged ? 'not judged' : v <= budget ? 'met' : 'NOT met' }
  })
  const out = { when: new Date().toISOString(), app: path.resolve(arg('app', lib.ROOT)), shellOnly: SHELL_ONLY, layout: PHONE ? 'phone 400x800, touch, coarse' : 'desktop 1440x900, mouse', keys: KEYS + 2, cpu: '4x', network: 'Fast 4G 165 ms', cores: CORES, calibrationMs: Math.round(cal), judged, table, runs }
  const file = arg('out', null) ? path.resolve(arg('out')) : path.join(lib.ROOT, 'e2e', 'measurements', `keys-${PHONE ? 'phone' : 'desktop'}.json`)
  fs.writeFileSync(file, JSON.stringify(out, null, 1) + '\n')
  console.table(table)
  console.log(`cores ${CORES}, calibration ${Math.round(cal)} ms, loads ${runs.map((r) => r.load[0]).join(' ')}; written to ${path.relative(lib.ROOT, file)}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
