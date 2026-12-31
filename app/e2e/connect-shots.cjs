/* eslint-disable */
// Images of the approval page (/connect, D107) for design review: every state of connect-states.cjs, both themes, at 1440 px
// (mouse) and 400 px (touch, coarse pointer), the whole page, from the build under serve.json's headers. The build is answered at
// https://viz.example.com inside the browser (connect-states.cjs `buildAtHost`): no server, and the page's own address reads as one.
//
//   node e2e/connect-shots.cjs [out dir] [--before <dir>]     default ../design-system/reviews/mcp-approval-page; needs `npm run build`
//   VIZ_ONLY=request,stale node e2e/connect-shots.cjs         some states only; the others' images are kept
//
// `after/` is this page. `before/` is the plain-text page the same browser showed for the same request until D107, drawn from
// <dir>/<state>.txt (how those are made: the review's README). What a browser that runs no script is shown comes from the
// real control plane: `VIZ_DOOR_SHOTS=<out dir>/after node e2e/connect-flow.cjs`.
const fs = require('node:fs')
const path = require('node:path')
const lib = require('./lib.cjs')
const { chromium } = lib
const { STATES, SEARCH, HOST, openState } = require('./connect-states.cjs')

const args = process.argv.slice(2)
const i = args.indexOf('--before')
const TEXTS = i >= 0 ? path.resolve(args.splice(i, 2)[1]) : null
const OUT = path.resolve(args[0] || path.join(lib.ROOT, '../design-system/reviews/mcp-approval-page'))
const only = (process.env.VIZ_ONLY || '').split(',').filter(Boolean)
const wanted = (n) => only.length === 0 || only.includes(n)
const LAYOUTS = { 1440: { viewport: { width: 1440, height: 900 } }, 400: { viewport: { width: 400, height: 800 }, hasTouch: true, isMobile: true } }
const written = []

async function shoot(page, dir, file, layout) {
  await page.evaluate(() => document.fonts?.ready)
  const height = Math.max(layout.viewport.height, await page.evaluate(() => document.documentElement.scrollHeight))
  await page.setViewportSize({ width: layout.viewport.width, height })
  // Another window size takes the pointer off what it was over.
  if (/^(hover|pressed)-/.test(file)) { const b = await page.locator('[data-testid=approve]').boundingBox(); await page.mouse.move(b.x + b.width / 2 + 1, b.y + b.height / 2) }
  await page.waitForTimeout(200)
  fs.mkdirSync(path.join(OUT, dir), { recursive: true })
  await page.screenshot({ path: path.join(OUT, dir, file) })
  written.push({ file: `${dir}/${file}`, height })
}

async function main() {
  const browser = await chromium.launch()
  try {
    for (const colorScheme of ['light', 'dark']) {
      for (const [width, base] of Object.entries(LAYOUTS)) {
        const layout = { ...base, deviceScaleFactor: 2, colorScheme }
        const file = (n) => `${n}-${colorScheme}-${width}.png`
        for (const [name] of Object.entries(STATES)) {
          if (!wanted(name)) continue
          const { page, ctx } = await openState(browser, HOST, name, layout)
          await shoot(page, 'after', file(name), layout)
          await ctx.close()
        }
        if (!TEXTS) continue
        // Laid out 400 px wide, as the review that found it falling apart drew it. A phone's browser lays plain text out 980 px wide and shrinks it: smaller still.
        const ctx = await browser.newContext({ ...layout, isMobile: false })
        for (const f of fs.readdirSync(TEXTS)) {
          const name = path.basename(f, '.txt')
          if (!wanted(name) || !f.endsWith('.txt')) continue
          const page = await ctx.newPage()
          await page.route('**/oauth/authorize*', (r) => r.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: fs.readFileSync(path.join(TEXTS, f), 'utf8') }))
          await page.goto(`${HOST}/oauth/authorize${SEARCH}`)
          await shoot(page, 'before', file(name), layout)
          await page.close()
        }
        await ctx.close()
      }
      console.log(`${colorScheme}: ${written.length} images`)
    }
  } finally {
    await browser.close()
  }
  console.log(`${written.length} images in ${OUT}; tallest ${Math.max(...written.map((w) => w.height))} px`)
}
main().catch((e) => { console.error(e); process.exit(1) })
