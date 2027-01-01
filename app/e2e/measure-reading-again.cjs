/* eslint-disable */
// Somebody scrolls a dashboard of 20 panels while it reads itself again every 10 s, the least interval (design/DECISIONS.md D122): the frames that were
// dropped while it scrolled, and the longest task.
//
//   node e2e/measure-reading-again.cjs [--compare <app dir with a dist/>] [--runs 5] [--seconds 24]
//
// Two ways to scroll: without a stop, and 1.5 s at a time with 400 ms between, in which charts are drawn and the next scroll may find one being drawn.
// Two machines: this one at 1440 by 900, and a CPU four times slower at 400 by 800. Alone on the machine: nothing else may run meanwhile.
const path = require('node:path')
const lib = require('./lib.cjs')
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1] }
const RUNS = Number(arg('runs', 5))
const SECONDS = Number(arg('seconds', 24))
const BEFORE = arg('compare', null)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** The mock's twelve panels and eight of its charts once more, read again every 10 s. */
function twenty(doc) {
  const { spec } = doc
  const charts = Object.keys(spec.panels).filter((id) => spec.panels[id].kind === 'timeseries')
  const again = Array.from({ length: 20 - Object.keys(spec.panels).length }, (_, i) => [`again_${i}`, charts[i % charts.length]])
  for (const [id, of] of again) spec.panels[id] = spec.panels[of]
  for (let i = 0; i < again.length; i += 2) spec.layout.rows.push({ items: again.slice(i, i + 2).map(([id]) => id) })
  spec.time = { ...spec.time, refresh: '10s' }
  return doc
}

async function run(browser, app, { phone, pauses }) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 400, height: 800 } } : { viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  await page.route('**/api/v1/control/dashboards/services_overview*', async (r) => { const res = await r.fetch(); await r.fulfill({ response: res, json: twenty(await res.json()) }) })
  let asked = 0
  page.on('request', (r) => { if (/query_range/.test(r.url())) asked++ })
  await page.addInitScript(() => {
    const m = (window.__m = { on: false, moved: -1e9, frames: 0, dropped: 0, longest: 0, tasks: 0, worst: 0, last: 0 })
    addEventListener('scroll', () => { m.moved = performance.now() }, { passive: true, capture: true })
    new PerformanceObserver((l) => { if (m.on) for (const e of l.getEntries()) { m.tasks++; m.longest = Math.max(m.longest, e.duration) } }).observe({ type: 'longtask' })
    const frame = (t) => {
      // A frame counts when the page was being scrolled: the last movement is less than 100 ms before the frame that should have been.
      if (m.on && m.last && m.moved > m.last - 100) { const gap = t - m.last; m.frames++; m.worst = Math.max(m.worst, gap); m.dropped += Math.max(0, Math.round(gap / (1000 / 60)) - 1) }
      m.last = t
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })
  if (phone) await (await ctx.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 4 })
  await page.goto(`${app}/dashboards?id=services_overview`)
  await page.waitForFunction(() => { const p = [...document.querySelectorAll('[data-testid=panel]')]; return p.length === 20 && p.every((x) => x.dataset.state === 'answered') }, null, { timeout: 60_000 })
  await page.mouse.move(200, 400)
  await sleep(1500)
  // Once down and up: every chart is drawn, and what is measured is the reading again, not the first drawing.
  const scroll = async (ms) => { const end = Date.now() + ms; while (Date.now() < end) { const way = await page.evaluate(() => { const e = document.scrollingElement; window.__way = e.scrollTop <= 0 ? 1 : e.scrollTop + innerHeight >= e.scrollHeight - 2 ? -1 : window.__way ?? 1; return window.__way }); await page.mouse.wheel(0, 60 * way); await sleep(16) } }
  await scroll(8000)
  const before = asked
  await page.evaluate(() => { window.__m.on = true })
  const end = Date.now() + SECONDS * 1000
  while (Date.now() < end) { await scroll(pauses ? 1500 : 3000); if (pauses) await sleep(400) }
  const m = await page.evaluate(() => { window.__m.on = false; return window.__m })
  await ctx.close()
  return { asked: asked - before, frames: m.frames, dropped: m.dropped, worst: Math.round(m.worst), tasks: m.tasks, longest: Math.round(m.longest) }
}

async function main() {
  const stops = [await lib.startServers()]
  if (BEFORE) stops.push(await lib.startPreview(lib.APP_PORT + 2, lib.MOCK, path.resolve(BEFORE)))
  const builds = [...(BEFORE ? [['before', `http://127.0.0.1:${lib.APP_PORT + 2}`]] : []), ['after', lib.APP]]
  const browser = await lib.chromium.launch()
  try {
    for (const phone of [false, true]) for (const pauses of [false, true]) {
      const rows = Object.fromEntries(builds.map(([b]) => [b, []]))
      for (let i = 0; i < RUNS; i++) for (const [b, app] of i % 2 ? [...builds].reverse() : builds) rows[b].push(await run(browser, app, { phone, pauses }))
      for (const [b] of builds) {
        const of = (k) => rows[b].map((r) => r[k]).sort((a, c) => a - c)
        const mid = (k) => of(k)[Math.floor(RUNS / 2)]
        console.log(`${phone ? '400 px, CPU / 4' : '1440 px'}, ${pauses ? 'scrolls with stops' : 'without a stop'}, ${b}: queries ${mid('asked')}; frames ${mid('frames')}; dropped ${mid('dropped')} (${of('dropped')[0]} to ${of('dropped').at(-1)}); longest frame ${mid('worst')} ms (worst ${of('worst').at(-1)}); long tasks ${mid('tasks')}; longest ${mid('longest')} ms (worst ${of('longest').at(-1)})`)
      }
    }
  } finally {
    await browser.close()
    for (const s of stops) s()
  }
}
main().catch((e) => { console.error(e); process.exit(1) })
