// Counts what a person gets on the first screen of a page, and takes its image: how much of it is data, where the data starts, how many
// words, boxes and rows of controls stand round it, and which act or line the view repeats (tools/lib/first-screen.mjs).
//   node tools/first-screen.mjs [page.html | url …] [--sizes 1440x900,720x900,400x800] [--themes light,dark] [--images dir] [--full] [--json file]
// Without pages: the composed screens of the latest review that has them; a page called wall… at 1920x1080 and 2560x1440. A size below 640 px
// wide is a phone (a coarse pointer). --full: images of the whole page. Exits 1 if a page misses a limit (project/review.md, First screen and Once).
import { readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve, basename } from 'node:path'
import { createRequire } from 'node:module'
import { count, judge } from './lib/first-screen.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
const args = process.argv.slice(2), opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
const valued = ['--sizes', '--themes', '--images', '--json'], given = args.filter((a, i) => !a.startsWith('--') && !valued.includes(args[i - 1]))
const root = new URL('..', import.meta.url).pathname, reviews = readdirSync(root + 'reviews').filter((d) => /^system-v\d+$/.test(d)).sort((a, b) => +b.slice(8) - +a.slice(8))
const latest = reviews.find((d) => existsSync(join(root, 'reviews', d, 'compositions')))
const pages = given.length ? given.map((p) => (p.includes('://') ? p : 'file://' + resolve(p))) : readdirSync(join(root, 'reviews', latest, 'compositions')).filter((f) => f.endsWith('.html')).sort().map((f) => 'file://' + join(root, 'reviews', latest, 'compositions', f))
const parse = (s) => s.split(',').map((x) => x.split('x').map(Number)), images = opt('--images'), themes = (opt('--themes') ?? 'light').split(',')
if (images) mkdirSync(images, { recursive: true })
const browser = await chromium.launch(), rows = [], bad = []
for (const url of pages) { const name = basename(new URL(url).pathname, '.html') || 'page'
  for (const [w, h] of parse(opt('--sizes') ?? (/^wall/.test(name) ? '1920x1080,2560x1440' : '1440x900,720x900,400x800'))) for (const theme of themes) {
    const phone = w < 640, page = await browser.newPage({ viewport: { width: w, height: h }, colorScheme: theme, deviceScaleFactor: phone ? 2 : 1, ...(phone ? { hasTouch: true, isMobile: true } : {}) })
    page.on('pageerror', (e) => bad.push(`${name} ${w}: ${e.message}`))
    await page.goto(url, { waitUntil: 'load' }); await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(250)
    const c = await page.evaluate(count), side = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    if (images) await page.screenshot({ path: join(images, `${name}-${w}-${theme}.png`), fullPage: args.includes('--full'), animations: 'disabled' })
    await page.close()
    if (theme !== themes[0]) continue
    rows.push({ name, ...c, side }); if (side > 0) bad.push(`${name} ${w}: scrolls sideways by ${side} px`)
    for (const [kind, msg] of judge(c)) bad.push(`${name} ${w}: ${kind}: ${msg}`) } }
await browser.close()
const pad = (s, n) => String(s ?? '-').padStart(n)
console.log(`${'page'.padEnd(26)}${pad('window', 11)}${pad('data %', 8)}${pad('plots %', 8)}${pad('data y', 8)}${pad('plot y', 8)}${pad('first plot', 12)}${pad('rows', 6)}${pad('words', 7)}${pad('boxes', 7)}${pad('above', 7)}${pad('page', 8)}  repeated`)
for (const r of rows) console.log(`${r.name.padEnd(26)}${pad(`${r.width}x${r.height}`, 11)}${pad(r.dataShare, 8)}${pad(r.plotShare, 8)}${pad(r.firstData, 8)}${pad(r.firstPlot, 8)}${pad(r.plots[0] ? `${r.plots[0].w}x${r.plots[0].h}` : '-', 12)}${pad(r.rows, 6)}${pad(r.words, 7)}${pad(r.boxed, 7)}${pad(r.controlRows, 7)}${pad(r.page, 8)}  ${[...Object.entries(r.acts), ...Object.entries(r.lines)].map(([w, n]) => `${w} ×${n}`).join('; ')}`)
if (opt('--json')) writeFileSync(opt('--json'), JSON.stringify(rows, null, 1) + '\n')
for (const b of bad) console.log(`FAIL  ${b}`)
console.log(`first screen: ${rows.length} page(s) counted, ${bad.length} finding(s)`)
process.exit(bad.length ? 1 : 0)
