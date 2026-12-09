/* eslint-disable */
// The page layout rule, as rendered: every page and state at 1440 and 400 px, measured.
//
//   node e2e/spacing.cjs [app dir with dist/]     (default: this app; VIZ_SPACING_PORT moves its ports, default 18960..18966)
//
// What it holds every page to (design system, Layout and PageHeader; reviews/page-spacing):
//   gutter   the page's content, its title and every region start at the gutter (space-6, space-4 below breakpoint-narrow) and end at
//            the same distance from the right edge; nothing scrolls sideways;
//   regions  the regions of a page (its head, the rows and regions under it) are space-6 apart, each drawn one counted once;
//   lines    a line of the head (title, state line, sub-line) is drawn at least one line tall or not at all: a line with no words never
//            takes room with its margin alone (the Monitors list's empty sub-line put its first run 4 px lower than the Dashboards
//            list's), and a line waiting for its words keeps its line (a monitor's head was 8 px tall while it loaded);
//   same     the title stands at the same height on every page with a head, and the first block of the same state of the two list
//            pages (first run; an error with only the title above it) starts at the same height.
// It starts its own mocks and `vite preview` of the build, and stops them.
const path = require('node:path')
const lib = require('./lib.cjs')

const appDir = path.resolve(process.argv[2] || lib.ROOT)
const PORT = Number(process.env.VIZ_SPACING_PORT || 18960)
const MOCK = `http://127.0.0.1:${PORT + 2}`
const KEYED = `http://127.0.0.1:${PORT + 3}`
const KEY = 'viz_e2eReadKey0000000_goodSecret'
const explore = (q, extra = '') => `/explore?q=${encodeURIComponent(q)}&from=${lib.T0}&to=${lib.T1}${extra}`
const hook = (q) => fetch(`${MOCK}/__mock/monitors?${q}`)
const later = (ms) => new Promise((r) => setTimeout(r, ms))
const px = (name) => parseFloat(JSON.parse(require('node:fs').readFileSync(path.join(lib.ROOT, '../design-system/project/tokens.json'), 'utf8')).spacing.tokens.find((t) => t.name === name).value)
const NARROW = 640

const json = (body, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
const PROBLEM = json({ status: 'error', errorType: 'unavailable', error: 'the control plane did not answer' }, 503)
const held = (ms) => async (r) => { await later(ms); await r.continue().catch(() => {}) }

// [name, address (null: the first monitor), prepare(page) before the page is opened, what shows when it is ready, on the mock that needs a key]
const STATES = [
  ['explore-start', '/explore', null, '.vz-page-title'],
  ['explore', explore(lib.Q_RATE), null, 'svg.vz-plot'],
  ['explore-empty', explore('no_such_metric_total'), null, '.vz-empty'],
  ['explore-error', explore(lib.Q_BAD), null, '.vz-empty'],
  ['dashboards', '/dashboards', null, '[data-testid=dashboard-row]'],
  ['dashboards-empty', '/dashboards?q=zzz-nothing', null, '[data-testid=list-empty]'],
  ['dashboards-first-run', '/dashboards', (p) => p.route('**/api/v1/control/dashboards*', (r) => r.fulfill(json({ items: [], total: 0, next: null }))), '[data-testid=list-first-run]'],
  ['dashboards-error', '/dashboards', (p) => p.route('**/api/v1/control/dashboards*', (r) => r.fulfill(PROBLEM)), '[data-testid=list-error]'],
  ['dashboards-loading', '/dashboards', (p) => p.route('**/api/v1/control/dashboards*', held(4000)), '[data-testid=list-progress]'],
  ['dashboard', '/dashboards?id=services_overview', null, '[data-testid=dashboard-title]'],
  ['dashboard-loading', '/dashboards?id=services_overview', (p) => p.route('**/api/v1/control/dashboards/services_overview*', held(4000)), '[data-testid=dashboard-page]'],
  ['dashboard-missing', '/dashboards?id=no_such_dashboard', null, '[data-testid=dashboard-error]'],
  ['monitors', '/monitors', null, '[data-testid=monitor-row]'],
  ['monitors-empty', '/monitors', (p) => p.route('**/api/v1/monitors?filter=*', (r) => r.fulfill(json({ monitors: [], total: 7, counts: { ok: 7 }, lastEvaluationMs: Date.now() - 30000, nowMs: Date.now() }))), '[data-testid=monitors-empty]'],
  ['monitors-first-run', '/monitors', () => hook('empty=1'), '[data-testid=monitors-first-run]'],
  ['monitors-error', '/monitors', () => hook('fail=list&status=503&count=4'), '[data-testid=monitors-error]'],
  ['monitors-loading', '/monitors', () => hook('delay=4000&route=list&count=1'), '[data-testid=monitors-progress]'],
  ['monitor', null, null, '[data-testid=monitor-title]'],
  ['monitor-loading', null, () => hook('delay=4000&route=get&count=1'), '[data-testid=monitor-page]'],
  ['monitor-missing', '/monitors?id=mon_0000000000000000', null, '[data-testid=monitor-error]'],
  ['settings', '/settings', null, '.vz-page-title'],
  ['help', '/help', null, '.vz-page-title'],
  ['sign-in', '/explore', null, '[data-testid=sign-in]', true],
]

/** Runs in the page: the boxes the rule is about. */
function measure() {
  const box = (el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, h: b.height } }
  const name = (el) => (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : el.tagName.toLowerCase())
  const page = document.querySelector('main#main .vz-page')
  const cs = getComputedStyle(page)
  const head = page.querySelector(':scope > .vz-page-head')
  const title = head && head.querySelector('.vz-page-title')
  const regions = [...page.children].filter((k) => k.getClientRects().length && getComputedStyle(k).position !== 'absolute').map((k) => ({ name: name(k), ...box(k) }))
  const lines = head ? [...head.querySelectorAll('.vz-page-title, .vz-page-state, .vz-page-sub')].map((e) => ({ name: name(e), drawn: e.getClientRects().length > 0, h: e.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(e).lineHeight), words: e.textContent.trim().length > 0 })) : []
  const first = page.querySelector('.vz-start, .vz-empty')
  const pb = page.getBoundingClientRect()
  return {
    width: innerWidth,
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(parseFloat),
    contentLeft: pb.left + parseFloat(cs.paddingLeft),
    contentRight: innerWidth - pb.right + parseFloat(cs.paddingRight),
    regions,
    lines,
    title: title ? box(title) : null,
    first: first ? box(first) : null,
  }
}

async function main() {
  const { check, failed } = lib.makeChecker()
  const stops = [await lib.startMock(PORT + 2), await lib.startMock(PORT + 3, ['--require-token', KEY])]
  stops.push(await lib.startPreview(PORT, MOCK, appDir), await lib.startPreview(PORT + 4, KEYED, appDir))
  const browser = await lib.chromium.launch()
  const got = {}
  try {
    const monitor = (await (await fetch(`${MOCK}/api/v1/monitors?filter=all`)).json()).monitors[0].id
    for (const [state, address, prepare, ready, keyed] of STATES) {
      for (const width of [1440, 400]) {
        await hook('reset=1')
        const ctx = await browser.newContext({ viewport: { width, height: 900 } })
        const page = await ctx.newPage()
        try {
          if (prepare) await prepare(page)
          await page.goto(`http://127.0.0.1:${keyed ? PORT + 4 : PORT}${address ?? `/monitors?id=${monitor}`}`)
          await page.waitForSelector(ready, { timeout: 15000 })
          await page.evaluate(() => document.fonts.ready)
          await page.waitForTimeout(state.endsWith('loading') ? 1000 : 400)
          got[`${state}@${width}`] = await page.evaluate(measure)
        } catch (e) {
          check(`${state} at ${width} px: the state is reached`, false, String(e).split('\n')[0])
        } finally {
          await ctx.close()
        }
      }
    }
    await hook('reset=1')
  } finally {
    await browser.close()
    for (const s of stops) s()
  }

  const near = (a, b) => Math.abs(a - b) < 0.5
  for (const [key, m] of Object.entries(got)) {
    const [state, w] = key.split('@')
    const gutter = px(m.width < NARROW ? 'space-4' : 'space-6')
    check(`[gutter] ${state} at ${w} px: content, title and every region start at the gutter (${gutter} px) and end ${gutter} px from the right; nothing scrolls sideways`,
      m.padding.every((p) => near(p, gutter)) && near(m.contentLeft, gutter) && near(m.contentRight, gutter) && m.regions.every((r) => near(r.left, gutter)) && (!m.title || near(m.title.left, gutter)) && m.sideways === 0,
      `padding ${m.padding.join('/')}, left ${m.contentLeft}, right ${m.contentRight}, regions at ${m.regions.map((r) => r.left).join(', ')}, sideways ${m.sideways}`)
    const gaps = m.regions.slice(1).map((r, i) => +(r.top - m.regions[i].bottom).toFixed(1))
    check(`[regions] ${state} at ${w} px: regions are space-6 (${px('space-6')} px) apart`, gaps.every((g) => near(g, px('space-6'))), m.regions.map((r) => r.name).join(' | ') + ` — gaps ${gaps.join(', ') || 'none'}`)
    const bad = m.lines.filter((l) => l.drawn && l.h < l.lh - 0.5)
    check(`[lines] ${state} at ${w} px: every head line is drawn at least one line tall, or not at all`, bad.length === 0, m.lines.map((l) => `${l.name} ${l.drawn ? `${l.h}/${l.lh}` : 'not drawn'}${l.words ? '' : ' (no words)'}`).join(', '))
  }
  for (const w of [1440, 400]) {
    const withHead = Object.entries(got).filter(([k, m]) => k.endsWith(`@${w}`) && m.title)
    const tops = [...new Set(withHead.map(([, m]) => +m.title.top.toFixed(1)))]
    check(`[same] at ${w} px: the title stands at the same height on every page with a head`, tops.length === 1, withHead.map(([k, m]) => `${k.split('@')[0]} ${m.title.top}`).join(', '))
    const pair = (a, b, what) => {
      const A = got[`${a}@${w}`], B = got[`${b}@${w}`]
      if (!A || !B || !A.first || !B.first) return check(`[same] at ${w} px: ${what}`, false, 'a state was not reached')
      check(`[same] at ${w} px: ${what}`, near(A.first.top - A.title.top, B.first.top - B.title.top), `${a} ${A.first.top - A.title.top} px under its title, ${b} ${B.first.top - B.title.top} px`)
    }
    pair('monitors-first-run', 'dashboards-first-run', 'the two list pages\' first runs start at the same distance under the title')
    if (w === 1440) pair('monitors-error', 'dashboard-missing', 'an error under a head of one line starts at the same distance under the title on Monitors and on a dashboard')
    pair('monitor-missing', 'dashboard-missing', 'a monitor and a dashboard that cannot be read show their error at the same distance under the title')
  }
  console.log(`\n${failed() ? `${failed()} FAILED` : 'all passed'} (${Object.keys(got).length} page states measured)`)
  process.exit(failed() ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
