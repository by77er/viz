/* node render.cjs [present|mock]: the proposals as images, and today's screens at the same moment, from the running app. */
const { chromium } = require('playwright')
const fs = require('node:fs')
const W = __dirname + '/', out = W + 'out/'
fs.mkdirSync(out, { recursive: true })
const what = process.argv[2] || 'all', only = (process.argv[3] || '').split(',').filter(Boolean)
const T0 = Date.UTC(2026, 10, 18, 9, 30), T1 = Date.UTC(2026, 10, 18, 12, 30), q = encodeURIComponent
const NIGHT = new Date('2026-12-24T03:51:00Z'), OPEN = 'http://127.0.0.1:19400', NAPP = 'http://127.0.0.1:19407', KEYED = 'http://127.0.0.1:19402'
const size = (n) => (/wall/.test(n) ? [1920, 1080] : /pods/.test(n) ? [720, 316] : /phone/.test(n) ? [400, /bar/.test(n) ? 49 : 800] : /palette/.test(n) ? [1440, 560] : /bar/.test(n) ? [1440, 49] : [1440, 900])
;(async () => {
  const b = await chromium.launch({ args: ['--font-render-hinting=none'] })
  if (what !== 'present') for (const f of fs.readdirSync(W + 'html')) {
    const n = f.replace('.html', ''); if (only.length && !only.some((o) => n.startsWith(o))) continue
    const [w, h] = size(n), scale = 2
    const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: scale })
    p.on('pageerror', (e) => console.log(n, 'ERR', String(e).slice(0, 200)))
    await p.goto('file://' + W + 'html/' + f); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(80)
    const over = await p.evaluate(() => { const pg = document.querySelector('.m-page').getBoundingClientRect(); const bad = []; for (const e of document.querySelectorAll('.m-page *')) { const r = e.getBoundingClientRect(); if (r.width && (r.right > pg.right + 1)) bad.push(e.className?.baseVal ?? e.className) } return { bottom: Math.round(Math.max(...[...document.querySelectorAll('.m-page > *')].map((e) => e.getBoundingClientRect().bottom))), bad: bad.slice(0, 5) } })
    console.log(n, 'content bottom', over.bottom, 'of', h, over.bad.length ? 'WIDE ' + JSON.stringify(over.bad) : '')
    await p.screenshot({ path: `${out}${n}.png` }); await p.close()
  }
  if (what !== 'mock') {
    const shot = async (n, url, { w = 1440, h = 900, theme = 'light', clock, steps, clip, scale = 2, key } = {}) => {
      if (only.length && !only.some((o) => n.startsWith(o))) return
      const phone = w <= 480, ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: scale, colorScheme: theme, isMobile: phone, hasTouch: phone, timezoneId: 'UTC', locale: 'en-GB' })
      if (clock) await ctx.clock.install({ time: clock })
      const p = await ctx.newPage(); await p.goto(url); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(1800)
      await p.evaluate(() => document.querySelector('[data-testid=mock-banner]')?.remove()); await p.waitForTimeout(400)
      if (steps) await steps(p)
      await p.screenshot({ path: `${out}${n}.png`, animations: 'disabled', ...(clip ? { clip } : {}) }); console.log(n); await ctx.close()
    }
    const RATE = 'sum by (service) (rate(http_requests_total[5m]))', R = `&from=${T0}&to=${T1}`
    const MON = NAPP + '/monitors?id=mon_a5ddb2fb094988ad'
    await shot('now-dashboard', OPEN + '/dashboards?id=services_overview' + R)
    await shot('now-dashboard-dark', OPEN + '/dashboards?id=services_overview' + R, { theme: 'dark' })
    await shot('now-dashboard-phone', OPEN + '/dashboards?id=services_overview' + R, { w: 400, h: 800 })
    await shot('now-explore', OPEN + '/explore?q=' + q(RATE) + R)
    await shot('now-explore-phone', OPEN + '/explore?q=' + q(RATE) + R, { w: 400, h: 800 })
    await shot('now-signin', KEYED + '/')
    await shot('now-monitor', MON, { clock: NIGHT })
    await shot('now-monitor-phone-1', KEYED + '/monitors?id=mon_a5ddb2fb094988ad', { w: 400, h: 800, theme: 'dark', clock: NIGHT })
    await shot('now-monitor-phone-2', MON, { w: 400, h: 800, theme: 'dark', clock: NIGHT })
    await shot('now-monitor-phone-3', MON, { w: 400, h: 800, theme: 'dark', clock: NIGHT, steps: async (p) => { await p.mouse.wheel(0, 800); await p.waitForTimeout(600) } })
    await shot('now-monitor-phone-4', MON, { w: 400, h: 800, theme: 'dark', clock: NIGHT, steps: async (p) => { await p.mouse.wheel(0, 1600); await p.waitForTimeout(600) } })
    await shot('now-palette', NAPP + '/monitors', { h: 560, clock: NIGHT, steps: async (p) => { await p.keyboard.press('Control+k'); await p.waitForTimeout(250); await p.keyboard.type('checkout'); await p.waitForTimeout(300) } })
    await shot('now-wall', NAPP + '/dashboards?id=services_overview', { w: 1920, h: 1080, theme: 'dark', clock: NIGHT })
    await shot('now-night-dashboard', NAPP + '/dashboards?id=services_overview', { clock: NIGHT })
    await shot('now-explore-2560', OPEN + '/explore?q=' + q(RATE) + R, { w: 2560, h: 1440, scale: 1 })
    await shot('now-monitors', NAPP + '/monitors', { clock: NIGHT })
    await shot('now-monitors-phone', NAPP + '/monitors', { clock: NIGHT, w: 400, h: 800, theme: 'dark' })
    await shot('now-dashboards', OPEN + '/dashboards')
    await shot('now-bar-phone', NAPP + '/monitors', { clock: NIGHT, w: 400, h: 800, clip: { x: 0, y: 0, width: 400, height: 98 } })
  }
  await b.close()
})().catch((e) => { console.error(e); process.exit(1) })
