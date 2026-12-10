/* eslint-disable */
// Typing with the query editor's suggestions open, before and after a change, alternating build by build in one session (the design
// system's "Responsiveness and feedback": presses, types: the character painted in the first frame after the input, input delay plus
// processing at most 50 ms; typing is measured in the real editor, key by key).
//
//   node e2e/measure-layers.cjs <before dist> <after dist> [--runs 20] [--phone] [--out <file.json>]
//
// Each run: a fresh browser context, CPU throttled 4x (CDP), Explore with a result (four series) over the fixed window, the editor
// emptied, "http_" typed (the list opens), then "requests_total" typed one key at a time with the list open, each key waited for. A key
// is timed from its keydown's timeStamp to the end of the first frame after it (requestAnimationFrame, then a message: the frame's work is
// done), as e2e/measure.cjs times typing. The list's opening is timed too, from the first key of "http_" (typed with the CPU throttled) to
// the end of the first frame in which the list shows an option inside the window: it includes CodeMirror's typing delay and the
// suggestions' fetch from the local mock. The list is checked open after every key. Per build: the 75th percentile, the median and the
// worst key over every key of every run, and the keys over 50 ms. Every run records the 1-minute load average at its start; a run started
// above the core count is "not judged" (design-system README, "Load"). Measured here, on this shared machine, Chromium headless shell;
// not on a device. Ports: VIZ_E2E_APP_PORT + 62, + 63 (the two builds) and VIZ_E2E_MOCK_PORT + 62.
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { spawn } = require('node:child_process')
const lib = require('./lib.cjs')
const { chromium, T0, T1, Q_RATE } = lib

const args = process.argv.slice(2)
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d }
const [beforeDist, afterDist] = args.filter((a, i) => !a.startsWith('--') && !['--runs', '--out'].includes(args[i - 1])).map((p) => path.resolve(p))
const RUNS = Number(opt('runs', 20)), PHONE = args.includes('--phone'), OUT = opt('out', null)
const MOCK_PORT = lib.MOCK_PORT + 62, MOCK = `http://127.0.0.1:${MOCK_PORT}`
const BUILDS = [['before', beforeDist, lib.APP_PORT + 62], ['after', afterDist, lib.APP_PORT + 63]]
const FIRST = 'http_', TYPED = 'requests_total'
const LAYOUT = PHONE ? { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }
const p = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] : null }

async function preview(port, dist) {
  if (await lib.ping(`http://127.0.0.1:${port}`)) throw new Error(`port ${port} is already in use`)
  const child = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(port), '--host', '127.0.0.1', '--strictPort', '--outDir', dist], { cwd: lib.ROOT, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, VIZ_API_TARGET: MOCK } })
  const stop = () => { try { child.kill('SIGTERM') } catch {} }
  process.on('exit', stop)
  if (!(await lib.waitFor(`http://127.0.0.1:${port}`))) { stop(); throw new Error('vite preview did not start') }
  return stop
}

async function run(browser, base) {
  const ctx = await browser.newContext({ ...LAYOUT, colorScheme: 'light' })
  const page = await ctx.newPage()
  const cdp = await ctx.newCDPSession(page)
  await page.goto(`${base}/explore?q=${encodeURIComponent(Q_RATE)}&from=${T0}&to=${T1}`)
  await page.waitForSelector('[data-testid=result] .vz-chart svg', { timeout: 20000 })
  await page.waitForSelector('.cm-content')
  await page.evaluate(() => document.fonts.ready)
  await page.evaluate(() => {
    const afterFrame = (fn) => requestAnimationFrame(() => { const ch = new MessageChannel(); ch.port1.onmessage = () => fn(performance.now()); ch.port2.postMessage(0) })
    window.__keys = []; window.__open = []
    window.addEventListener('keydown', (e) => { const t0 = e.timeStamp; afterFrame((t) => { window.__keys.push(t - t0); window.__open.push(!!document.querySelector('.cm-tooltip-autocomplete li')) }) }, { capture: true })
  })
  await page.focus('.cm-content')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(300)
  const load = os.loadavg()[0]
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  // list open: from the first key's keydown to the end of the first frame in which the list has an option and is placed in the window
  await page.evaluate(() => {
    window.__k0 = null; window.__listOpen = null
    window.addEventListener('keydown', (e) => { window.__k0 = e.timeStamp }, { capture: true, once: true })
    const tick = () => {
      const t = document.querySelector('.cm-tooltip-autocomplete')
      if (window.__k0 !== null && t && t.querySelector('li') && t.getBoundingClientRect().top >= 0) {
        requestAnimationFrame(() => { const ch = new MessageChannel(); ch.port1.onmessage = () => { window.__listOpen = performance.now() - window.__k0 }; ch.port2.postMessage(0) })
      } else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await page.keyboard.type(FIRST, { delay: 30 })
  await page.waitForSelector('.cm-tooltip-autocomplete li', { timeout: 5000 })
  await page.waitForFunction(() => window.__listOpen !== null, null, { timeout: 5000 })
  const listOpen = await page.evaluate(() => window.__listOpen)
  await page.waitForTimeout(300)
  await page.evaluate(() => { window.__keys = []; window.__open = [] })
  for (let k = 0; k < TYPED.length; k++) {
    await page.keyboard.type(TYPED[k])
    await page.waitForFunction((n) => window.__keys.length >= n, k + 1)
    await page.waitForTimeout(60)
  }
  const r = await page.evaluate(() => ({ keys: window.__keys, open: window.__open }))
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  await ctx.close()
  return { load, listOpen: Math.round(listOpen * 10) / 10, keys: r.keys.map((x) => Math.round(x * 10) / 10), openAll: r.open.every(Boolean) }
}

;(async () => {
  if (!beforeDist || !afterDist) throw new Error('usage: measure-layers.cjs <before dist> <after dist> [--runs 20] [--phone] [--out f]')
  const stops = [await lib.startMock(MOCK_PORT)]
  for (const [, dist, port] of BUILDS) stops.push(await preview(port, dist))
  const browser = await chromium.launch()
  const out = { what: 'typing with the suggestions open: keydown to the end of the next frame', layout: PHONE ? 'phone 400x800, touch, coarse' : 'desktop 1440x900, fine', cpu: '4x', network: 'local, unshaped', runs: RUNS, cores: os.cpus().length, when: new Date().toISOString(), builds: {} }
  for (const [name] of BUILDS) out.builds[name] = { runs: [] }
  try {
    for (let i = 0; i < RUNS; i++) for (const [name, , port] of i % 2 ? [...BUILDS].reverse() : BUILDS) {
      const r = await run(browser, `http://127.0.0.1:${port}`)
      out.builds[name].runs.push(r)
      console.log(`run ${i + 1}/${RUNS} ${name}: load ${r.load.toFixed(2)}, p75 ${p(r.keys, 0.75).toFixed(1)} ms, worst ${Math.max(...r.keys).toFixed(1)} ms, list open ${r.listOpen} ms, list open after every key: ${r.openAll}`)
    }
  } finally { await browser.close(); stops.forEach((s) => s()) }
  for (const [name] of BUILDS) {
    const b = out.builds[name], judged = b.runs.filter((r) => r.load <= out.cores), keys = judged.flatMap((r) => r.keys)
    b.summary = { judgedRuns: judged.length, keys: keys.length, p75: p(keys, 0.75), median: p(keys, 0.5), worst: Math.max(...keys), over50: keys.filter((x) => x > 50).length, listOpenMedian: p(judged.map((r) => r.listOpen), 0.5), listOpenWorst: Math.max(...judged.map((r) => r.listOpen)), listOpenEveryKey: b.runs.every((r) => r.openAll) }
    console.log(`${name}: ${JSON.stringify(b.summary)}`)
  }
  if (OUT) fs.writeFileSync(OUT, JSON.stringify(out, null, 1))
})().catch((e) => { console.error(e); process.exit(1) })
