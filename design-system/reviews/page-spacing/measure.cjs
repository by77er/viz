/* The audit behind README.md (page-spacing): measures the vertical rhythm and gutters of every page and state of a built app.
 *   node design-system/reviews/page-spacing/measure.cjs <app dir with dist/> <out.json> [portBase]
 */
const path = require('node:path')
const fs = require('node:fs')
const lib = require(require('node:path').resolve(__dirname, '../../../app/e2e/lib.cjs'))

const [appDir, outFile, portArg] = process.argv.slice(2)
const PORT = Number(portArg || 18930)
const MOCK = `http://127.0.0.1:${PORT + 2}`
const KEYED = `http://127.0.0.1:${PORT + 3}`
const KEY = 'viz_e2eReadKey0000000_goodSecret'
const W = `from=${lib.T0}&to=${lib.T1}`
const explore = (q, extra = '') => `/explore?q=${encodeURIComponent(q)}&${W}${extra}`
const hook = (q) => fetch(`${MOCK}/__mock/monitors?${q}`)
const later = (ms) => new Promise((r) => setTimeout(r, ms))

const emptyMonitors = (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ monitors: [], total: 7, counts: { ok: 7 }, lastEvaluationMs: Date.now() - 30000, nowMs: Date.now() }) })
const problem = { status: 503, contentType: 'application/json', body: JSON.stringify({ status: 'error', errorType: 'unavailable', error: 'the control plane did not answer' }) }

// [name, address, prepare(page) before goto, ready selector, keyed]
const STATES = [
  ['explore-start', '/explore', null, '.vz-page-title'],
  ['explore', explore(lib.Q_RATE), null, '[data-testid=chart] svg, svg.vz-plot'],
  ['explore-empty', explore('no_such_metric_total'), null, '.vz-empty'],
  ['explore-error', explore(lib.Q_BAD), null, '.vz-empty'],
  ['dashboards', '/dashboards', null, '[data-testid=dashboard-row]'],
  ['dashboards-empty', '/dashboards?q=zzz-nothing', null, '[data-testid=list-empty]'],
  ['dashboards-first-run', '/dashboards', (p) => p.route('**/api/v1/control/dashboards*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], total: 0, next: null }) })), '[data-testid=list-first-run]'],
  ['dashboards-error', '/dashboards', (p) => p.route('**/api/v1/control/dashboards*', (r) => r.fulfill(problem)), '[data-testid=list-error]'],
  ['dashboards-loading', '/dashboards', (p) => p.route('**/api/v1/control/dashboards*', async (r) => { await later(4000); await r.continue().catch(() => {}) }), '[data-testid=list-progress]'],
  ['dashboard', '/dashboards?id=services_overview', null, '[data-testid=dashboard-title]'],
  ['dashboard-missing', '/dashboards?id=no_such_dashboard', null, '[data-testid=dashboard-error]'],
  ['monitors', '/monitors?filter=all', null, '[data-testid=monitor-row]'],
  ['monitors-attention', '/monitors', null, '[data-testid=monitor-row]'],
  ['monitors-empty', '/monitors', (p) => p.route('**/api/v1/monitors?filter=*', emptyMonitors), '[data-testid=monitors-empty]'],
  ['monitors-first-run', '/monitors', async () => { await hook('empty=1') }, '[data-testid=monitors-first-run]'],
  ['monitors-error', '/monitors', async () => { await hook('empty=0'); await hook('fail=list&status=503&count=4') }, '[data-testid=monitors-error]'],
  ['monitors-loading', '/monitors', async () => { await hook('reset=1'); await hook('delay=4000&route=list&count=1') }, '[data-testid=monitors-progress]'],
  ['monitor', null, async () => { await hook('reset=1') }, '[data-testid=monitor-title]'],
  ['monitor-loading', null, async () => { await hook('reset=1'); await hook('delay=4000&route=get&count=1') }, '[data-testid=monitor-page]'],
  ['monitor-missing', '/monitors?id=mon_0000000000000000', null, '[data-testid=monitor-error]'],
  ['dashboard-loading', '/dashboards?id=services_overview', (p) => p.route('**/api/v1/control/dashboards/services_overview*', async (r) => { await later(4000); await r.continue().catch(() => {}) }), '[data-testid=dashboard-page]'],
  ['settings', '/settings', null, '.vz-page-title'],
  ['help', '/help', null, '.vz-page-title'],
  ['sign-in', '/explore', null, '[data-testid=sign-in]', true],
]

function measure() {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), left: +b.left.toFixed(1), right: +b.right.toFixed(1), h: +b.height.toFixed(1) } }
  const cls = (el) => (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : '') || el.tagName.toLowerCase()
  const main = document.querySelector('main#main')
  const page = main.querySelector('.vz-page')
  const cs = getComputedStyle(page)
  const nav = document.querySelector('.vz-nav')
  const notices = document.querySelector('.app-notices')
  const head = page.querySelector(':scope > .vz-page-head')
  const title = page.querySelector('.vz-page-title') || page.querySelector('h1')
  const kids = [...page.children].filter((k) => k.getClientRects().length && getComputedStyle(k).position !== 'absolute')
  const blocks = kids.map((k) => ({ cls: cls(k), ...r(k) }))
  const gaps = blocks.slice(1).map((b, i) => +(b.top - blocks[i].bottom).toFixed(1))
  const content = kids.find((k) => k !== head)
  // The first thing that says something in the content: the empty or first-run block, a caption, a table, a section title.
  const empty = page.querySelector('.vz-empty, .vz-start')
  const emptyTitle = empty && empty.querySelector('.vz-empty-title, .vz-section-title, h1, h2')
  const firstText = content && [...content.querySelectorAll('p, h2, h3, table, .vz-empty, .vz-start, label, .vz-panel, .query-well')].find((e) => e.getClientRects().length && getComputedStyle(e).visibility === 'visible')
  const pt = parseFloat(cs.paddingTop)
  return {
    viewport: innerWidth,
    navBottom: r(nav).bottom,
    notices: notices ? r(notices) : null,
    noticesPad: notices ? getComputedStyle(notices).padding : null,
    page: { ...r(page), padding: cs.padding, gap: cs.rowGap },
    pageContentTop: +(page.getBoundingClientRect().top + pt).toFixed(1),
    head: r(head),
    title: r(title),
    titleTag: title && title.tagName,
    sub: r(head && head.querySelector('.vz-page-sub')),
    blocks,
    gaps,
    content: content ? { cls: cls(content), ...r(content) } : null,
    firstText: firstText ? { cls: cls(firstText), tag: firstText.tagName, ...r(firstText) } : null,
    empty: empty ? { cls: cls(empty), ...r(empty) } : null,
    emptyTitle: r(emptyTitle),
    gutterLeft: +(page.getBoundingClientRect().left + parseFloat(cs.paddingLeft)).toFixed(1),
    titleLeft: title ? +title.getBoundingClientRect().left.toFixed(1) : null,
    contentLeft: content ? +content.getBoundingClientRect().left.toFixed(1) : null,
    emptyLeft: empty ? +empty.getBoundingClientRect().left.toFixed(1) : null,
    gutterRight: +(innerWidth - page.getBoundingClientRect().right + parseFloat(cs.paddingRight)).toFixed(1),
    headLines: head ? [...head.querySelectorAll('.vz-page-title, .vz-page-state, .vz-page-sub')].map((e) => ({ cls: cls(e), display: getComputedStyle(e).display, h: +e.getBoundingClientRect().height.toFixed(1), mt: getComputedStyle(e).marginTop, lh: getComputedStyle(e).lineHeight, text: e.textContent.slice(0, 20) })) : [],
    scrollW: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }
}

async function main() {
  const stops = [await lib.startMock(PORT + 2), await lib.startMock(PORT + 3, ['--require-token', KEY])]
  stops.push(await lib.startPreview(PORT, MOCK, appDir))
  stops.push(await lib.startPreview(PORT + 4, KEYED, appDir))
  const browser = await lib.chromium.launch()
  const out = {}
  try {
    // The first monitor's id, for the monitor page.
    const list = await (await fetch(`${MOCK}/api/v1/monitors?filter=all`)).json()
    const monId = list.monitors[0].id
    for (const [name, addr, prep, ready, keyed] of STATES) {
      for (const width of [1440, 400]) {
        const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: 'light' })
        const page = await ctx.newPage()
        try {
          if (prep) await prep(page)
          const origin = `http://127.0.0.1:${keyed ? PORT + 4 : PORT}`
          await page.goto(origin + (addr ?? `/monitors?id=${monId}`))
          await page.waitForSelector(ready, { timeout: 15000 })
          await page.evaluate(() => document.fonts.ready)
          await page.waitForTimeout(name.endsWith('loading') ? 1200 : 500)
          out[`${name}@${width}`] = await page.evaluate(measure)
        } catch (e) {
          out[`${name}@${width}`] = { error: String(e).slice(0, 300) }
        } finally {
          await ctx.close()
        }
        if (name.startsWith('monitors-')) await hook('reset=1')
      }
    }
  } finally {
    await browser.close()
    for (const s of stops) s()
  }
  fs.writeFileSync(outFile, JSON.stringify(out, null, 1))
  console.log(`${Object.keys(out).length} measurements in ${outFile}`)
}
main().catch((e) => { console.error(e); process.exit(1) })
