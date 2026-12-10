/* eslint-disable */
// The images of the layers change (design-system/reviews/explore-layers): every situation e2e/layers.cjs checks, before and after, both
// themes, 1440 px fine and 400 px coarse, the same mock, data and steps for both builds, composed side by side by
// design-system/tools/shots.mjs; then the composed set the method asks for before judging (the build after only): full Explore with the
// list open over a result, the list over an empty and an error state and over a long table, a dialog over the page, and a menu over a
// table, both themes, 1500 px with a fine pointer and 400 px with a coarse one.
//
//   node e2e/layers-shots.cjs <before dist> <after dist> <work dir> <review dir> [--reuse]
//
// The single images go to <work dir>/shots-{before,after} (not kept: each is half of a pair); --reuse takes them from there as an
// earlier run left them. The pairs go to <review dir>/compare and the composed set to <review dir>/compose, stored with a palette that
// holds every token colour exactly (e2e/encode-review-images.py --flat). Ports: as e2e/layers.cjs, and VIZ_E2E_APP_PORT + 64 and
// VIZ_E2E_MOCK_PORT + 64, + 65 for the composed set.
const path = require('node:path')
const fs = require('node:fs')
const { spawn, spawnSync } = require('node:child_process')
const lib = require('./lib.cjs')
const { chromium, T0, T1, Q_RATE, Q_MANY } = lib

const args = process.argv.slice(2)
const [beforeDist, afterDist, work, review] = args.filter((a) => !a.startsWith('--')).map((p) => path.resolve(p))
const REUSE = args.includes('--reuse')
const SHOTS = path.resolve(lib.ROOT, '../design-system/tools/shots.mjs')
const APP_PORT = lib.APP_PORT + 64, MOCK_PORT = lib.MOCK_PORT + 64, KEYS_APP_PORT = lib.APP_PORT + 65, KEYS_MOCK_PORT = lib.MOCK_PORT + 65
const APP = `http://127.0.0.1:${APP_PORT}`, KEYS_APP = `http://127.0.0.1:${KEYS_APP_PORT}`
const OWNER = 'viz_e2eOwnerKey000000_ownerSecretOwnerSecretOwnerSecret00'
const READ = 'viz_e2eReadKey0000000_readOnlySecretReadOnlySecretReadOnl'
const explore = (q, extra = '') => `/explore?q=${encodeURIComponent(q)}&from=${T0}&to=${T1}${extra}`
const node = (script, env = {}) => spawnSync(process.execPath, [script, ...(env.__args || [])], { cwd: lib.ROOT, stdio: 'inherit', env: { ...process.env, ...env } })

async function preview(port, target, dist) {
  const p = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(port), '--host', '127.0.0.1', '--strictPort', '--outDir', dist], { cwd: lib.ROOT, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, VIZ_API_TARGET: target } })
  const stop = () => { try { p.kill('SIGTERM') } catch {} }
  process.on('exit', stop)
  if (!(await lib.waitFor(`http://127.0.0.1:${port}`))) { stop(); throw new Error('vite preview did not start') }
  return stop
}
const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120)))))
async function open(page, url) {
  await page.goto(url)
  await page.waitForFunction(() => document.querySelector('.cm-content') && [...document.querySelectorAll('[data-testid=result] .vz-chart svg, [data-testid=result] table, [data-testid=result] .vz-empty, [data-testid=result] [role=alert]')].some((e) => e.getClientRects().length && getComputedStyle(e).visibility === 'visible'), null, { timeout: 20000 }).catch(() => {})
  await page.evaluate(() => document.fonts.ready)
  await settle(page)
}
async function type(page, text) {
  await page.focus('.cm-content')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  await page.keyboard.type(text, { delay: 15 })
  await page.waitForSelector('.cm-tooltip-autocomplete li', { timeout: 5000 }).catch(() => {})
  await settle(page)
}

/** The composed set: [name, base (app or keys), url, steps(page), heights { 1500, 400 }]. */
const COMPOSED = [
  ['full-explore-list', 'app', explore(Q_RATE), async (p) => { await type(p, 'rat'); await p.waitForSelector('.cm-completionInfo', { timeout: 3000 }).catch(() => {}); await settle(p) }, { 1500: 1000, 400: 1500 }],
  ['empty-explore-list', 'app', explore('no_such_metric_total'), async (p) => type(p, 'http_requests_total{'), { 1500: 900, 400: 1100 }],
  ['error-explore-lint', 'app', explore('rate(http_requests_total)'), async (p) => { await p.waitForSelector('.cm-lintRange-error', { timeout: 5000 }).catch(() => {}); const r = await p.locator('.cm-lintRange-error').last().boundingBox().catch(() => null); if (r) await p.mouse.move(r.x + r.width / 2, r.y + r.height / 2); await p.waitForSelector('.cm-tooltip-lint', { timeout: 3000 }).catch(() => {}); await settle(p) }, { 1500: 900, 400: 1100 }],
  ['long-table-list', 'app', explore(Q_MANY, '&view=table'), async (p) => { await p.evaluate(() => { const w = document.querySelector('[data-testid=query-well]').getBoundingClientRect(); scrollBy(0, w.top - 16) }); await settle(p); await type(p, 'http_requests_total{service="') }, { 1500: 1000, 400: 1500 }],
  ['dialog-palette', 'app', explore(Q_RATE), async (p) => { await type(p, 'http_req'); await p.keyboard.press('ControlOrMeta+k'); await p.waitForSelector('dialog.palette[open]', { timeout: 3000 }).catch(() => {}); await settle(p) }, { 1500: 900, 400: 1000 }],
  ['menu-over-table', 'keys', '/settings', async (p) => { await p.waitForSelector('[data-testid=key-row]', { timeout: 15000 }); const o = p.locator('[data-testid^=key-actions-]').first(); await o.scrollIntoViewIfNeeded(); await o.click(); await settle(p) }, { 1500: 900, 400: 1000 }],
]

;(async () => {
  if (!review) throw new Error('usage: layers-shots.cjs <before dist> <after dist> <work dir> <review dir> [--reuse]')
  fs.mkdirSync(work, { recursive: true })
  for (const [name, dist] of [['before', beforeDist], ['after', afterDist]]) {
    const dir = path.join(work, `shots-${name}`)
    if (REUSE && fs.existsSync(dir)) continue
    fs.rmSync(dir, { recursive: true, force: true })
    node('e2e/layers.cjs', { VIZ_DIST: dist, VIZ_SHOTS: dir, VIZ_JSON: path.join(work, `audit-${name}.json`) }) // main fails its checks; the images are what is wanted here
  }
  const compare = path.join(review, 'compare')
  fs.rmSync(compare, { recursive: true, force: true })
  spawnSync(process.execPath, [SHOTS, 'compare', path.join(work, 'shots-before'), path.join(work, 'shots-after'), compare, 'Before (main)', 'After'], { stdio: 'inherit' })
  spawnSync('python3', [path.join(__dirname, 'encode-review-images.py'), compare, '--flat'], { stdio: 'inherit' })

  // the composed set, on the build after
  const compose = path.join(review, 'compose')
  fs.rmSync(compose, { recursive: true, force: true }); fs.mkdirSync(compose, { recursive: true })
  const stops = [await lib.startMock(MOCK_PORT), await preview(APP_PORT, `http://127.0.0.1:${MOCK_PORT}`, afterDist), await lib.startMock(KEYS_MOCK_PORT, ['--require-token', READ, '--admin-token', OWNER]), await preview(KEYS_APP_PORT, `http://127.0.0.1:${KEYS_MOCK_PORT}`, afterDist)]
  const browser = await chromium.launch()
  try {
    for (const [name, base, url, steps, heights] of COMPOSED) for (const width of [1500, 400]) for (const theme of ['light', 'dark']) {
      const opts = { viewport: { width, height: heights[width] }, deviceScaleFactor: 1, colorScheme: theme, ...(width === 400 ? { hasTouch: true, isMobile: true } : {}) }
      const ctx = base === 'keys' ? await lib.contextWithKey(browser, OWNER, opts) : await browser.newContext(opts)
      await ctx.addInitScript((t) => { try { localStorage.setItem('viz.theme', t) } catch {} }, theme)
      const page = await ctx.newPage()
      if (base === 'keys') { await page.goto(`${KEYS_APP}${url}`); await page.evaluate(() => document.fonts.ready) } else await open(page, `${APP}${url}`)
      await steps(page)
      await page.screenshot({ path: path.join(compose, `${name}-${theme}-${width}.png`) })
      await ctx.close()
    }
  } finally { await browser.close(); stops.forEach((s) => s()) }
  spawnSync('python3', [path.join(__dirname, 'encode-review-images.py'), compose, '--flat'], { stdio: 'inherit' })
  const size = (d) => fs.readdirSync(d).reduce((n, f) => n + fs.statSync(path.join(d, f)).size, 0)
  console.log(`compare: ${fs.readdirSync(compare).length} images, ${(size(compare) / 1e6).toFixed(1)} MB; compose: ${fs.readdirSync(compose).length} images, ${(size(compose) / 1e6).toFixed(1)} MB`)
})().catch((e) => { console.error(e); process.exit(1) })
