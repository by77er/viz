/* eslint-disable */
// The page layout rule, as rendered: every page and state at 1440 and 400 px, measured.
//
//   node e2e/spacing.cjs [app dir with dist/]     (default: this app; VIZ_SPACING_PORT moves its ports, default 19020..19024)
//
// What it holds every page to (design system, Layout and PageHeader; reviews/page-spacing):
//   gutter   the page's content, its title and every region start at the gutter (space-6, space-4 below breakpoint-narrow) and end at
//            the same distance from the right edge; nothing scrolls sideways;
//   regions  the regions of a page (its head, the rows and regions under it) are space-6 apart, each drawn one counted once;
//   lines    the title always has words; a state or sub-line is drawn with words or marked waiting (data-waiting), or not at all, and
//            drawn it is at least as many lines tall as it reserves (data-lines, else one): a line with no words never takes room with
//            its margin alone (the Monitors list's empty sub-line put its first run 4 px lower than the Dashboards list's), and a line
//            waiting for its words keeps its lines (a monitor's head was 8 px tall while it loaded; review n1);
//   steady   a page that loads keeps its layout when its data arrives: on the two lists the head, the filters and the list start
//            where they will be once loaded (review M1, m2), and a monitor and a dashboard opened by address keep their head's height,
//            so what is under it does not move (review m1);
//   nav      every item of the top bar is whole inside the window and the bar does not scroll (at 400 px "Settings" was cut at the
//            edge; from the demo stage), and with a coarse pointer every link in it is a control-touch tall target;
//   same     the title stands at the same height on every page with a head; the same state of the two list pages (first run, nothing
//            matched, error, loading, populated) has the same regions at the same heights (review m3); a monitor and a dashboard that
//            cannot be read show their error at the same height.
// The two lists and the two pages opened by address are also measured at 400 px with a coarse pointer (touch emulation, one
// navigation per context), where controls are control-touch tall and a row of filters can wrap (review m2 was seen there).
// It starts its own mocks and `vite preview` of the build, and stops them.
const path = require('node:path')
const lib = require('./lib.cjs')

const appDir = path.resolve(process.argv[2] || lib.ROOT)
const PORT = Number(process.env.VIZ_SPACING_PORT || 19020)
const MOCK = `http://127.0.0.1:${PORT + 2}`
const KEYED = `http://127.0.0.1:${PORT + 3}`
const KEY = 'viz_e2eReadKey0000000_goodSecret'
const explore = (q, extra = '') => `/explore?q=${encodeURIComponent(q)}&from=${lib.T0}&to=${lib.T1}${extra}`
const hook = (q) => fetch(`${MOCK}/__mock/monitors?${q}`)
const later = (ms) => new Promise((r) => setTimeout(r, ms))
const px = (name) => parseFloat(JSON.parse(require('node:fs').readFileSync(path.join(lib.ROOT, '../design-system/project/tokens.json'), 'utf8')).spacing.tokens.find((t) => t.name === name).value)
const NARROW = 640
const size = (name) => parseFloat(JSON.parse(require('node:fs').readFileSync(path.join(lib.ROOT, '../design-system/project/tokens.json'), 'utf8')).size.tokens.find((t) => t.name === name).value)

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

const COARSE = new Set(STATES.map(([n]) => n).filter((n) => /^(monitors|dashboards|monitor|dashboard)(-|$)/.test(n)))
const LAYOUTS = ['1440', '400', '400c']

/** Runs in the page: the boxes the rule is about. */
function measure() {
  const box = (el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, h: b.height } }
  const name = (el) => (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : el.tagName.toLowerCase())
  const page = document.querySelector('main#main .vz-page')
  const cs = getComputedStyle(page)
  const head = page.querySelector(':scope > .vz-page-head')
  const title = head && head.querySelector('.vz-page-title')
  const regions = [...page.children].filter((k) => k.getClientRects().length && getComputedStyle(k).position !== 'absolute').map((k) => ({ name: name(k), ...box(k) }))
  const lines = head ? [...head.querySelectorAll('.vz-page-title, .vz-page-state, .vz-page-sub')].map((e) => ({ name: name(e), drawn: e.getClientRects().length > 0, h: e.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(e).lineHeight), words: e.textContent.trim().length > 0, waiting: e.hasAttribute('data-waiting'), reserve: Number(e.getAttribute('data-lines') || 1), title: e.classList.contains('vz-page-title') })) : []
  const first = page.querySelector('.vz-start, .vz-empty')
  const bar = document.querySelector('.vz-nav')
  const nav = bar ? { scroll: bar.scrollWidth - bar.clientWidth, items: [...bar.children].filter((k) => k.getClientRects().length).map((k) => ({ text: k.textContent.trim(), link: k.tagName === 'A', ...box(k) })) } : null
  const pb = page.getBoundingClientRect()
  return {
    width: innerWidth,
    coarse: matchMedia('(pointer: coarse)').matches,
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(parseFloat),
    contentLeft: pb.left + parseFloat(cs.paddingLeft),
    contentRight: innerWidth - pb.right + parseFloat(cs.paddingRight),
    regions,
    lines,
    title: title ? box(title) : null,
    first: first ? box(first) : null,
    nav,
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
      for (const layout of LAYOUTS) {
        if (layout === '400c' && !COARSE.has(state)) continue
        const width = parseInt(layout, 10), coarse = layout.endsWith('c')
        await hook('reset=1')
        const ctx = await browser.newContext({ viewport: { width, height: 900 }, ...(coarse ? { hasTouch: true, isMobile: true } : {}) })
        const page = await ctx.newPage()
        try {
          if (prepare) await prepare(page)
          await page.goto(`http://127.0.0.1:${keyed ? PORT + 4 : PORT}${address ?? `/monitors?id=${monitor}`}`)
          await page.waitForSelector(ready, { timeout: 15000 })
          await page.evaluate(() => document.fonts.ready)
          await page.waitForTimeout(state.endsWith('loading') ? 1000 : 400)
          const m = await page.evaluate(measure)
          if (m.coarse !== coarse) throw new Error(`the pointer is ${m.coarse ? 'coarse' : 'fine'}, not ${coarse ? 'coarse' : 'fine'}`)
          got[`${state}@${layout}`] = m
        } catch (e) {
          check(`${state} at ${layout} px: the state is reached`, false, String(e).split('\n')[0])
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
    if (m.nav) {
      const out = m.nav.items.filter((i) => i.left < -0.5 || i.right > m.width + 0.5)
      const small = m.coarse ? m.nav.items.filter((i) => i.link && i.h < size('control-touch') - 0.5) : []
      check(`[nav] ${state} at ${w} px: every item of the top bar is whole inside the window, the bar does not scroll${m.coarse ? ', and every link is a control-touch target' : ''}`, out.length === 0 && small.length === 0 && m.nav.scroll <= 0,
        `${m.nav.items.map((i) => `${i.text} ${+i.left.toFixed(1)}–${+i.right.toFixed(1)}${m.coarse && i.link ? ` (${i.h} tall)` : ''}`).join(', ')}; scrolls ${m.nav.scroll} px`)
    }
    const bad = m.lines.filter((l) => (l.title && !l.words) || (l.drawn && !l.words && !l.waiting) || (l.drawn && l.h < l.reserve * l.lh - 0.5))
    check(`[lines] ${state} at ${w} px: the title has words; every other head line has words or waits, and is drawn as many lines tall as it reserves, or not at all`, bad.length === 0,
      m.lines.map((l) => `${l.name}${l.waiting ? '[waiting]' : ''} ${l.drawn ? `${l.h}/${l.reserve}x${l.lh}` : 'not drawn'}${l.words ? '' : ' (no words)'}`).join(', '))
  }
  for (const w of LAYOUTS) {
    const withHead = Object.entries(got).filter(([k, m]) => k.endsWith(`@${w}`) && m.title)
    const tops = [...new Set(withHead.map(([, m]) => +m.title.top.toFixed(1)))]
    check(`[same] at ${w} px: the title stands at the same height on every page with a head`, tops.length === 1, withHead.map(([k, m]) => `${k.split('@')[0]} ${m.title.top}`).join(', '))
    const pair = (a, b, what) => {
      const A = got[`${a}@${w}`], B = got[`${b}@${w}`]
      if (!A || !B || !A.first || !B.first) return check(`[same] at ${w} px: ${what}`, false, 'a state was not reached')
      check(`[same] at ${w} px: ${what}`, near(A.first.top - A.title.top, B.first.top - B.title.top), `${a} ${A.first.top - A.title.top} px under its title, ${b} ${B.first.top - B.title.top} px`)
    }
    pair('monitor-missing', 'dashboard-missing', 'a monitor and a dashboard that cannot be read show their error at the same distance under the title')
    const where = (m) => m.regions.map((r) => `${r.name.split('.').filter((c) => c.startsWith('vz-') && c !== 'vz-controls').join('.') || r.name} ${+r.top.toFixed(1)}–${+r.bottom.toFixed(1)}`).join(', ')
    // Same regions at the same heights; the last may end anywhere (its contents differ).
    const alike = (A, B) => A.regions.length === B.regions.length && A.regions.every((r, i) => r.name === B.regions[i].name && near(r.top, B.regions[i].top) && (i === A.regions.length - 1 || near(r.bottom, B.regions[i].bottom)))
    for (const s of ['first-run', 'empty', 'error', 'loading', '']) {
      const a = `monitors${s && '-' + s}`, b = `dashboards${s && '-' + s}`
      const A = got[`${a}@${w}`], B = got[`${b}@${w}`]
      check(`[same] at ${w} px: ${a} and ${b} have the same regions at the same heights`, !!A && !!B && alike(A, B), A && B ? `${a}: ${where(A)} / ${b}: ${where(B)}` : 'a state was not reached')
    }
    for (const list of ['monitors', 'dashboards']) {
      const A = got[`${list}-loading@${w}`], B = got[`${list}@${w}`]
      check(`[steady] at ${w} px: the ${list} list's head, filters and list start where they are once it has loaded`, !!A && !!B && alike(A, B), A && B ? `loading: ${where(A)} / loaded: ${where(B)}` : 'a state was not reached')
    }
    // A monitor's sub-line and a dashboard's intent are sentences of any length: the head reserves two lines of them, and the only
    // growth allowed when the data arrives is those words taking more lines than that (at 400 px; at 1440 px none). Everything else (title, state line, the
    // actions' side) is where it will be; the growth is printed, and the README reports it.
    for (const one of ['monitor', 'dashboard']) {
      const A = got[`${one}-loading@${w}`], B = got[`${one}@${w}`]
      let ok = !!A && !!B && A.regions.length > 1 && B.regions.length > 1 && A.lines.length === B.lines.length, detail = 'a state was not reached'
      if (A && B) {
        const lines = A.lines.map((l, i) => ({ name: l.name, from: l.h, to: B.lines[i] ? B.lines[i].h : NaN, reserved: l.reserve * l.lh }))
        const grown = lines.reduce((n, l) => n + (l.to - l.from), 0)
        const head = B.regions[0].bottom - A.regions[0].bottom, under = B.regions[1] && A.regions[1] ? B.regions[1].top - A.regions[1].top : NaN
        ok = ok && lines.every((l) => near(l.to, l.from) || (l.to > l.from && near(l.from, l.reserved) && l.to > l.reserved)) && near(head, grown) && near(under, head)
        // At 1440 px the mock's sentences take the two lines reserved for them: there nothing may move at all.
        if (w === '1440') ok = ok && near(head, 0) && near(under, 0)
        detail = `head grows ${+head.toFixed(1)} px, lines grow ${+grown.toFixed(1)} px (${lines.map((l) => `${l.name} ${l.from}→${l.to}`).join(', ')}), what is under it moves ${+under.toFixed(1)} px — loading: ${where(A)} / loaded: ${where(B)}`
      }
      check(`[steady] at ${w} px: a ${one} opened by address keeps its head's shape while it loads; only words longer than their reserved lines move what is under it`, ok, detail)
    }
  }
  console.log(`\n${failed() ? `${failed()} FAILED` : 'all passed'} (${Object.keys(got).length} page states measured)`)
  process.exit(failed() ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
