// Draws this review's scenes with a build of the design system, one image for each scene, theme and width:
//   node reviews/chart-v10/tools/draw.mjs <design-system dir> <outDir> [scene,scene] [light,dark] [1440,400]
// The dir needs its dist/ (npm run build). At 400 px the pointer is coarse and a pixel is two of the screen's. The same command on the base's build and on the change's gives the two
// sides of `tools/shots.mjs compare`. Exit 1 when a page reports an error.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { cases, scenes } from './cases.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
const [dir, out, wanted, themes = 'light,dark', widths = '1440,400'] = process.argv.slice(2)
const names = !wanted || wanted === 'all' ? Object.keys(scenes) : wanted.split(','), root = resolve(dir), to = resolve(out)
mkdirSync(to, { recursive: true })
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;'), key = (n, i) => n + '-' + i
const pageOf = (theme, scene) => `<!doctype html><html lang="en" data-theme="${theme}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${scene}</title><link rel="stylesheet" href="file://${root}/dist/viz.css"><style>main{padding:16px;display:flex;flex-direction:column;gap:32px;container-type:inline-size}.vz-chart{content-visibility:visible!important}${scenes[scene].css ?? ''}</style>
<body class="vz"><main>${scenes[scene].cases.map((n, i) => `<section class="vz-panel" data-case="${key(n, i)}"><div class="vz-panel-head"><h2 class="vz-panel-title">${esc(cases[n].title)}</h2><span class="vz-panel-meta"><span data-range></span></span></div><div class="vz-chart" data-view="${key(n, i)}" data-text-form="text-${key(n, i)}"></div>${scenes[scene].text ? `<div class="vz-text-form" id="text-${key(n, i)}"></div>` : ''}</section>`).join('')}</main><script src="file://${root}/dist/viz-chart.js"></script></body></html>`
let failed = false
const browser = await chromium.launch()
for (const name of names) for (const theme of themes.split(',')) for (const width of widths.split(',').map(Number)) {
  const scene = scenes[name], file = join(to, `${name}-${theme}-${width}`)
  if (scene.themes && !scene.themes.includes(theme)) continue
  writeFileSync(file + '.html', pageOf(theme, name))
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, ...(scene.forced ? { forcedColors: 'active' } : {}), ...(width < 640 ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}) }), page = await ctx.newPage()
  page.on('pageerror', (e) => { failed = true; console.log(`${name}-${theme}-${width}: page error: ${e.message}`) })
  await page.goto('file://' + file + '.html')
  await page.evaluate((specs) => {
    // Infinity does not survive the way into the page. Before version 10 the application gave the chart no value there, and a share as a percentage.
    const old = !window.vzChartRules.shareScales
    for (const [k, s] of specs) { const share = old && s.unit === 'ratio'
      for (const x of s.series) x.values = x.values.map((v) => (v === 'inf' ? (old ? null : Infinity) : v == null ? v : share ? v * 100 : v))
      if (share) s.unit = '%'
      const el = document.querySelector(`[data-case="${k}"] .vz-chart`); el.vz = window.vzChart(el, s) }
  }, scene.cases.map((n, i) => [key(n, i), JSON.parse(JSON.stringify(cases[n].spec(), (_, v) => (v === Infinity ? 'inf' : v)))]))
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(300)
  if (scene.then) { await page.evaluate(scene.then); await page.waitForTimeout(300) }
  // The viewport is made as tall as the page: a full-page capture would reset the emulation, and the pointer would be fine again (tools/shots.mjs)
  await page.setViewportSize({ width, height: await page.evaluate(() => Math.ceil(document.documentElement.scrollHeight)) }); await page.waitForTimeout(100)
  if (width < 640 && !(await page.evaluate(() => matchMedia('(pointer: coarse)').matches && innerWidth < 640))) { failed = true; console.log(`${name}-${theme}-${width}: not a narrow window with a coarse pointer`) }
  await page.screenshot({ path: file + '.png' })
  console.log(`${name}-${theme}-${width}: ${await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)} px of sideways scroll`)
  await ctx.close()
}
await browser.close()
process.exit(failed ? 1 : 0)
