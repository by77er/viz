// What a page can ask of the chart and is told by it, in a browser: the options of vzChart and the methods of the chart it returns
// (src/chart.d.ts). Pictures are the audit's and the reviewer's; here are the promises an application builds on.
//   VIZ_SLOW=1 node --test tools/test/chart-page.test.mjs          (needs Playwright's Chromium; without VIZ_SLOW it is skipped)
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { classicScript } from '../chart-script.mjs'
import { buildCss } from '../css.mjs'

const root = new URL('../..', import.meta.url).pathname, skip = process.env.VIZ_SLOW ? false : 'needs a browser: VIZ_SLOW=1'
const MIN = 60000, T0 = Date.UTC(2026, 10, 18, 9, 30), STEP = 6 * MIN, N = 61
let browser, html
before(async () => {
  if (skip) return
  browser = await createRequire(import.meta.url)('playwright').chromium.launch()
  html = `<!doctype html><html class="vz" data-theme="light"><head><meta charset="utf-8"><style>${buildCss(root).viz}</style></head><body class="vz"><main style="width:900px"><section class="vz-panel"><div class="vz-panel-head"><h2 class="vz-panel-title">Requests by route</h2><span class="vz-panel-meta"><span data-range></span></span></div><div class="vz-panel-body"><div class="vz-chart"></div></div></section><ul id="form"></ul></main><script>${classicScript(root)}</script></body></html>`
})
after(() => browser?.close())

/* A page with one chart of `n` series in it, drawn with `options` (what each callback was told is kept in `told`), and its helpers. */
async function open(options = '{}', { n = 3, zone = 'UTC' } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 }, timezoneId: zone }), page = await ctx.newPage(), errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  // with the system's own letters: how high and how wide they are decides what lies on what
  await page.route('http://chart.test/**', (r) => { const font = /\/fonts\/([\w-]+\.woff2)$/.exec(r.request().url()); return r.fulfill(font ? { contentType: 'font/woff2', path: root + 'project/fonts/' + font[1] } : { contentType: 'text/html; charset=utf-8', body: html }) })
  await page.goto('http://chart.test/')
  assert.ok(await page.evaluate(async () => (await Promise.all([...document.fonts].filter((f) => !/Fallback/.test(f.family)).map((f) => f.load()))).length > 1), 'the fonts are there')
  await page.evaluate(({ n, options, T0, STEP, N }) => {
    window.told = []; window.make = (count, scale = 1) => ({ unit: 'req/s', t0: T0, step: STEP, series: Array.from({ length: count }, (_, i) => ({ labels: { __name__: 'requests', route: '/r' + i, service: 's' + (i % 3) }, values: Array.from({ length: N }, (_, k) => scale * (count - i) * (10 + (k % 7))) })) })
    window.root = document.querySelector('.vz-chart'); const say = (what) => (v) => window.told.push([what, v])
    window.chart = window.vzChart(window.root, window.make(n), { textForm: 'form', onCursor: say('cursor'), onRange: say('range'), onChoose: say('choose'), ...new Function('return (' + options + ')')() })
  }, { n, options, T0, STEP, N })
  const told = () => page.evaluate(() => window.told.splice(0)), plot = page.locator('svg.vz-plot')
  const at = async (i) => { const b = await plot.boundingBox(), g = await page.evaluate(() => { const l = document.querySelector('.vz-baseline'); return [+l.getAttribute('x1'), +l.getAttribute('x2')] }); return [b.x + g[0] + (g[1] - g[0]) * i / (N - 1), b.y + b.height / 2] }
  return { page, told, plot, at, form: () => page.locator('#form li').allTextContents(), close: async () => { assert.deepEqual(errors, []); await ctx.close() } }
}

test('the page is told where the crosshair is, as an instant, once for each place, and that it is gone', { skip }, async () => {
  const p = await open()
  await p.page.mouse.move(...await p.at(10)); assert.deepEqual(await p.told(), [['cursor', T0 + 10 * STEP]])
  const [x, y] = await p.at(10); await p.page.mouse.move(x, y + 20); assert.deepEqual(await p.told(), [], 'the same instant at another height')
  await p.page.mouse.move(...await p.at(40)); assert.deepEqual((await p.told()).pop(), ['cursor', T0 + 40 * STEP])
  await p.page.mouse.move(5, 890); assert.deepEqual(await p.told(), [['cursor', null]])
  await p.plot.focus(); for (const k of ['ArrowLeft', 'ArrowLeft', 'Home', 'Escape']) await p.page.keyboard.press(k)
  assert.deepEqual(await p.told(), [['cursor', T0 + 60 * STEP], ['cursor', T0 + 59 * STEP], ['cursor', T0], ['cursor', null]])
  await p.close()
})
test('the page is told the range a person zooms to, by button, key or drag, and that the whole result is shown again', { skip }, async () => {
  const p = await open(), ranges = async () => (await p.told()).filter(([w]) => w === 'range').map(([, r]) => r)
  await p.page.click('[data-zoom=in]'); assert.deepEqual(await ranges(), [{ from: T0 + 30 * STEP, to: T0 + 60 * STEP }])
  await p.page.click('[data-zoom=out]'); assert.deepEqual(await ranges(), [null])
  await p.page.mouse.move(...await p.at(12)); await p.page.mouse.down(); await p.page.mouse.move(...await p.at(20), { steps: 4 }); await p.page.mouse.move(...await p.at(36), { steps: 4 }); assert.deepEqual(await ranges(), [], 'nothing before the button is let go')
  await p.page.mouse.up(); assert.deepEqual(await ranges(), [{ from: T0 + 12 * STEP, to: T0 + 36 * STEP }])
  await p.page.evaluate(() => window.chart.setData(window.make(3, 2))); assert.deepEqual(await ranges(), [null], 'a new result is shown whole')
  await p.page.evaluate(() => window.chart.setData(window.make(3, 3))); assert.deepEqual(await ranges(), [], 'and says so once')
  await p.close()
})
test('the page is told which rows of the legend are chosen, in the order they were pressed', { skip }, async () => {
  const p = await open('{}', { n: 12 }), rows = p.page.locator('.vz-legend-table .vz-series'), chosen = async () => (await p.told()).filter(([w]) => w === 'choose').map(([, k]) => k)
  const key = (i) => `__name__=requests,route=/r${i},service=s${i % 3}`
  await rows.nth(1).click(); await rows.nth(0).click(); await p.page.click('tr[data-key=other] .vz-series')
  assert.deepEqual(await chosen(), [[key(1)], [key(1), key(0)], [key(1), key(0), 'other']])
  await rows.nth(1).click(); assert.deepEqual(await chosen(), [[key(0), 'other']])
  await p.close()
})
test('an error lies over the plot in the page\'s own element, stays where it is while the chart is drawn again, and ends with a new result', { skip }, async () => {
  const p = await open()
  await p.page.evaluate(() => { const host = (window.host = document.createElement('div')); host.innerHTML = '<p>store-2 did not answer.</p><button>Try again</button>'; window.chart.setError({ title: 'The query failed', host }); host.querySelector('button').focus() })
  const look = () => p.page.evaluate(() => ({ first: window.root.firstElementChild === window.host, role: window.host.getAttribute('role'), cls: window.host.className, focus: document.activeElement?.textContent, over: (() => { const a = window.host.getBoundingClientRect(), b = document.querySelector('svg.vz-plot').getBoundingClientRect(); return a.top <= b.top + 1 && a.bottom >= b.bottom - 1 })() }))
  assert.deepEqual(await look(), { first: true, role: 'alert', cls: 'vz-empty', focus: 'Try again', over: true })
  await p.page.evaluate(async () => { document.querySelector('main').style.width = '700px'; await new Promise((r) => setTimeout(r, 100)) })
  assert.deepEqual(await look(), { first: true, role: 'alert', cls: 'vz-empty', focus: 'Try again', over: true }, 'after the chart was drawn at another size')
  assert.match((await p.form())[0], /^The latest query failed: The query failed\./)
  await p.page.evaluate(() => window.chart.setData(window.make(3)))
  assert.deepEqual(await p.page.evaluate(() => [window.host.isConnected, window.root.hasAttribute('data-error'), window.host.textContent]), [false, false, 'store-2 did not answer.Try again'])
  await p.page.evaluate(() => { window.chart.setError({ title: 'The query failed', text: 'Shorten the range.' }) }); assert.match(await p.page.locator('.vz-chart > .vz-empty').textContent(), /The query failed\s*Shorten the range\./, 'the chart\'s own words when it is given no element')
  await p.page.evaluate(() => window.chart.setError(null)); assert.equal(await p.page.locator('.vz-empty').count(), 0)
  await p.close()
})
test('times in the device\'s zone, with the day when the range does not end today, in the head, the name, the axis and the text form', { skip }, async () => {
  const p = await open(`{ zone: 'local', now: () => ${T0 + 3 * 86400000} }`, { zone: 'Europe/Berlin' }), name = await p.plot.getAttribute('aria-label')
  assert.equal(await p.page.locator('[data-range]').textContent(), '18 Nov 10:30 to 16:30'); assert.match(name, /^Requests by route, req\/s, 18 Nov 10:30 to 16:30\. 3 series\./); assert.match((await p.form())[0], /, 18 Nov 10:30 to 16:30 UTC\+1, one value every 6 min\./)
  const words = await p.page.locator('svg.vz-plot > g[aria-hidden] > text').allTextContents(); assert.ok(words.includes('10:30') && words.includes('16:30') && words.includes('12:00'), words.join(' '))
  await p.plot.focus(); await p.page.keyboard.press('Home'); assert.match(await p.page.locator('.vz-legend-table thead').textContent(), /At 10:30/); assert.deepEqual((await p.told()).pop(), ['cursor', T0], 'what the page is told is the instant')
  await p.page.click('[data-zoom=in]'); assert.match(await p.page.locator('[data-range]').textContent(), /^18 Nov \d\d:\d\d to /)
  await p.close()
})
test('a result with no unit: no comma where a unit would be; a result that may be incomplete: the name says so', { skip }, async () => {
  const p = await open()
  await p.page.evaluate(() => window.chart.setData({ ...window.make(2), unit: '', partial: 'store-2 did not answer.' }))
  assert.equal(await p.page.locator('th[data-col=last]').textContent(), 'Last'); await p.plot.focus(); await p.page.keyboard.press('Home'); assert.equal(await p.page.locator('th[data-col=last]').textContent(), 'At 09:30')
  const name = await p.plot.getAttribute('aria-label'); assert.match(name, /^Requests by route, 09:30 to 15:30\./); assert.match(name, / The result may be incomplete\.$/); assert.equal((await p.form())[1], 'store-2 did not answer.')
  await p.page.evaluate(() => window.chart.setData(window.make(2))); assert.doesNotMatch(await p.plot.getAttribute('aria-label'), /incomplete/)
  await p.close()
})
test('a legend row\'s accessible name starts with the words it shows; the page can name rows itself', { skip }, async () => {
  const p = await open('{}', { n: 12 }), names = () => p.page.$$eval('.vz-legend-table .vz-series', (b) => b.map((x) => [x.getAttribute('aria-label'), x.textContent]))
  for (const [name, shown] of await names()) assert.ok(name.startsWith(shown), `"${name}" does not start with "${shown}"`)
  assert.ok((await names()).some(([name]) => name === 'Other 4 series, as one band'))
  await p.close()
  const q = await open(`{ rowName: (r) => (r.other ? r.other + ' more' : r.labels.route + ' of ' + r.labels.service) }`, { n: 12 }); const own = await q.page.$$eval('.vz-legend-table .vz-series', (b) => b.map((x) => x.getAttribute('aria-label'))); assert.equal(own[0], '/r0 of s0'); assert.ok(own.includes('4 more')); await q.close()
})
/* The points of a drawn path, made absolute, stroke by stroke: M is a place, l a run of steps, Z closes. */
const strokes = (d) => { const out = []; let x = 0, y = 0
  for (const [, what, rest] of d.matchAll(/([MlZ])([^MlZ]*)/g)) { const n = (rest.match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number); assert.equal(n.length % 2, 0, rest)
    if (what === 'M') { assert.equal(n.length, 2); [x, y] = n; out.push([[x, y]]) } else for (let i = 0; i < n.length; i += 2) { x += n[i]; y += n[i + 1]; out.at(-1).push([x, y]) } }
  return out }
test('a line goes through its values: each at its step and its height, broken where there is no value; one that is hidden as well, however far outside the axis it lies', { skip }, async () => {
  const p = await open(); await p.page.setViewportSize({ width: 1700, height: 900 }); await p.page.evaluate(() => { document.querySelector('main').style.width = '1600px' })
  // Two gaps, a value alone between them, one after the thousandth pixel, steps of nothing and steps of hundreds of pixels.
  const v = Array.from({ length: N }, (_, i) => (i === 20 || i === 22 || i === 50 ? null : [0, 7, 7, 3.3, 10, 0.125, 9.99][i % 7]))
  const set = (all) => p.page.evaluate((all) => window.chart.setData({ ...window.make(1), series: all.map((values, i) => ({ labels: { route: '/' + 'ab'[i] }, values })) }), all)
  const read = (nth) => p.page.evaluate((nth) => { const base = document.querySelector('.vz-baseline'), ticks = [...document.querySelectorAll('svg.vz-plot text[text-anchor="end"]')].map((t) => [Number(t.textContent), Number(t.getAttribute('y')) - 4]).filter(([a]) => Number.isFinite(a)).sort((a, b) => a[0] - b[0])
    const g = document.querySelectorAll('.vz-series-g')[nth]; return { d: g.querySelector('.vz-line').getAttribute('d'), shown: g.getAttribute('display') !== 'none', x: [Number(base.getAttribute('x1')), Number(base.getAttribute('x2'))], ticks } }, nth)
  const check = ({ d, x: [left, right], ticks }, values) => { const [[v0, y0], [v1, y1]] = [ticks[0], ticks.at(-1)], runs = strokes(d), want = []; let run = null
    values.forEach((a, i) => { if (a == null) { run = null; return } if (!run) want.push((run = [])); run.push([left + (right - left) * i / (N - 1), y0 + (y1 - y0) * (a - v0) / (v1 - v0)]) })
    assert.deepEqual(runs.map((r) => r.length), want.map((r) => r.length))
    runs.forEach((r, k) => r.forEach(([x, y], i) => { const [wx, far] = want[k][i], wy = Math.max(-2e6, Math.min(2e6, far)); assert.ok(Math.abs(x - wx) < 0.06, `x ${x} for ${wx}`); assert.ok(Math.abs(y - wy) < 0.06, `y ${y} for ${wy}`) })) }
  await set([v]); const alone = await read(0); assert.ok(alone.shown && alone.x[1] > 1500); check(alone, v)
  // The second has the places of the first and two values of another world. Once the first is chosen, the axis is the first one's.
  const far = v.map((a, i) => (i === 3 ? 1e13 : i === 4 ? -1e300 : a)); await set([v, far]); await p.page.locator('.vz-legend-table tr', { hasText: '/a' }).locator('.vz-series').click()
  const both = [await read(0), await read(1)].sort((a, b) => b.shown - a.shown); assert.deepEqual(both.map((g) => g.shown), [true, false]); check(both[0], v); check(both[1], far)
  await p.close()
})
test('a view\'s colours are kept for the tab under its name, once the page is idle or when it is left; a chart without a view keeps none', { skip }, async () => {
  const stored = (p) => p.page.evaluate(() => Object.keys(sessionStorage)), p = await open(`{ view: 'latency' }`)
  await p.page.waitForFunction(() => sessionStorage.length > 0, null, { timeout: 5000 }); assert.deepEqual(await stored(p), ['vz-series8:latency'])
  const left = await p.page.evaluate(() => {
    const coloured = () => Object.values(JSON.parse(sessionStorage.getItem('vz-series8:latency')).owner).filter(Boolean).length
    window.chart.setData(window.make(6)); const drawn = coloured(); dispatchEvent(new PageTransitionEvent('pagehide')); return [drawn, coloured()] })
  assert.deepEqual(left, [3, 6], 'a draw does not wait for the writing, and a page that is left has written what it drew last'); await p.close()
  const q = await open('{ view: null }', { n: 12 }); await q.page.evaluate(() => { window.chart.setData(window.make(12, 2)); return window.chart.slot('route=/r0') }); assert.deepEqual(await stored(q), [])
  // its colours are its own all the same: they stay as long as it does
  const slots = await q.page.evaluate(() => { const s = () => window.chart.figures().map((f) => [f.key, f.slot]).sort().join(' '), a = s(); const next = window.make(12); next.series.reverse().forEach((x, i) => (x.values = x.values.map((v) => v * (i + 1)))); window.chart.setData(next); return [a, s()] }); assert.equal(slots[0], slots[1])
  await q.close()
  // one view's colours given to another are a copy: a colour the first chart gives later is not taken in the second
  const r = await open(`{ view: 'here' }`), slot = await r.page.evaluate(() => {
    window.vzChartRules.copyColours('here', 'there'); window.chart.setData(window.make(4)) // a fourth series takes slot 4 of the first view
    const host = document.body.appendChild(document.createElement('div')), x = window.make(1); host.className = 'vz-chart'; x.series[0].labels.route = '/x'
    return [window.chart.figures().map((f) => f.slot), window.vzChart(host, x, { view: 'there' }).figures()[0].slot] })
  assert.deepEqual(slot, [[1, 2, 3, 4], 4]); await r.close()
})
/* Where the decimal point of each figure in the legend's Last column stands (the end of the figure when it has none), and the columns' right edges. */
const points = (p) => p.page.evaluate(() => {
  const at = [...document.querySelectorAll('.vz-legend-table tbody td[data-c=last]')].filter((td) => td.textContent).map((td) => { const t = td.firstChild, i = t.data.lastIndexOf('.'), r = document.createRange(); r.setStart(t, 0); r.setEnd(t, i < 0 ? t.length : i); return r.getBoundingClientRect().right })
  return { spread: Math.max(...at) - Math.min(...at), at: at[0], words: [...document.querySelectorAll('.vz-legend-table tbody td[data-c=last]')].map((td) => td.textContent), edges: [...document.querySelectorAll('.vz-legend-table th')].map((th) => th.getBoundingClientRect().right), wide: document.querySelector('.vz-legend-table').getBoundingClientRect().width } })
const near = (a, b, what) => assert.ok(Math.abs(a - b) < 0.6, `${what}: ${a} and ${b}`)

test('the legend is as wide as its names and figures; decimal points are in line, and the crosshair moves no column and no point', { skip }, async () => {
  const p = await open()
  await p.page.evaluate(() => { const s = window.make(4); s.series.forEach((x, i) => (x.values = x.values.map((_, k) => [300 + k, 9 + k / 7, 0.4 + k / 50, 0.004 * k][i]))); window.chart.setData(s) })
  const rest = await points(p); assert.deepEqual(rest.words, ['360', '17.6', '1.60', '0.240']); near(rest.spread, 0, 'the points'); assert.ok(rest.wide < 450, `${rest.wide} px for four short names on a chart of 900`)
  await p.plot.focus(); await p.page.keyboard.press('Home')
  for (const i of [0, 1, 7, 30]) { for (let k = 0; k < (i === 7 ? 6 : i === 30 ? 23 : i); k++) await p.page.keyboard.press('ArrowRight')
    const now = await points(p); near(now.spread, 0, `the points at step ${i} (${now.words})`); near(now.at, rest.at, 'the points under the crosshair and without it'); now.edges.forEach((e, k) => near(e, rest.edges[k], `the right edge of column ${k}`)) }
  await p.close()
})
test('Other folded: its range is in line with the rows by its upper end, and small members nobody sees take no room', { skip }, async () => {
  const p = await open(), rows = () => p.page.$$eval('.vz-legend-table tbody td[data-c=last]', (tds) => tds.map((td) => td.textContent + (td.dataset.pad ? '|' + td.dataset.pad : '')))
  await p.page.evaluate(() => { const s = window.make(12); s.series.forEach((x, i) => (x.values = x.values.map(() => (i < 8 ? 100 + i + 0.5 : [2.25, 0.5, 0.03, 0.002][i - 8])))); window.chart.setData(s) })
  assert.deepEqual((await rows()).slice(-2), ['104|.00', '0.002 to 2.25']); await p.page.click('[data-more]'); assert.deepEqual((await rows()).slice(-6), ['104|.000', '0.002 to 2.25|0', '2.25|0', '0.500', '0.030', '0.002'])
  await p.close()
})
test('"Other" is whole in a narrow legend: its count of series gives way first', { skip }, async () => {
  const p = await open()
  await p.page.evaluate(() => { const s = window.make(12); s.series.forEach((x, i) => (x.values = x.values.map(() => (i < 8 ? 2000 + i : [1230, 45.6, 0.5, 0.012][i - 8])))); window.chart.setData(s) })
  const at = (width) => p.page.evaluate((width) => { window.root.style.width = width + 'px'; const cut = (e) => e.scrollWidth - e.clientWidth, row = document.querySelector('tr[data-key="other"]'); return [cut(row.querySelector('.vz-series-name')), cut(row.querySelector('.vz-series-rest'))] }, width)
  const seen = []; for (const width of [280, 260, 240, 220, 200]) seen.push(await at(width))
  assert.ok(seen.some(([, count]) => count > 0), `no width cuts the count: ${JSON.stringify(seen)}`); assert.ok(seen.every(([name]) => name <= 0), `"Other" is cut: ${JSON.stringify(seen)}`); await p.close()
})
test('a step under a minute: the time under the crosshair has its seconds', { skip }, async () => {
  const p = await open(); await p.page.evaluate(() => { window.chart.setData({ ...window.make(2), step: 15000 }) }); await p.plot.focus(); await p.page.keyboard.press('Home'); await p.page.keyboard.press('ArrowRight')
  assert.match(await p.page.locator('.vz-legend-table thead').textContent(), /At 09:30:15/); assert.equal(await p.page.locator('.vz-readout b').textContent(), '09:30:15'); await p.close()
})
test('the readout on a phone: the time and the figure with its unit are whole, whatever gives way, no letter is past its edge, and what gave way had no room', { skip }, async () => {
  // the chart's own width in the application on a screen of 400, 360 and 320 px; a step of 30 s, so the time has its seconds, and one of 30 min, so it has its date
  const MiB = 2 ** 20, cases = [['s', [2.194, 0.06, 0.07], '2,194 ms'], ['/s', [45266, 31000, 9000], '45,266/s'], ['B/s', [1256 * MiB, 50 * MiB, 40 * MiB], '1,256 MiB/s'], ['', [11.0e9, 3.1e9, 2.4e9], '11.0G'], ['cores', [1.42, 0.6, 0.5], '1.42 cores'], ['connections', [1256, 600, 500], '1,256 connections']]
  const p = await open(), seen = new Set(), look = () => p.page.evaluate(async () => { await new Promise((r) => requestAnimationFrame(r)); const box = document.querySelector('.vz-readout'), right = box.getBoundingClientRect().right
    return { over: Math.max(...[...box.querySelectorAll('.vz-qty')].map((e) => e.getBoundingClientRect().right - right)), wide: box.scrollWidth - box.clientWidth, time: box.querySelector('b')?.textContent ?? '', figure: box.querySelector('span .vz-qty')?.textContent, words: box.querySelector('b + span, span')?.firstChild?.data ?? '' } })
  // how far past its edge the readout would reach with these words, drawn by this browser: a letter is a pixel wider in one version than in the next, so no answer is written here
  const past = (time, words, figure) => p.page.evaluate(([time, words, figure]) => { const box = document.querySelector('.vz-readout'), copy = box.cloneNode(); copy.style.cssText = 'position: absolute; width: max-content; max-width: none'
    copy.innerHTML = (time && `<b class="vz-qty">${time}</b>`) + `<span>${words}<span class="vz-qty">${figure}</span></span>`; box.after(copy); const w = copy.getBoundingClientRect().width; copy.remove(); return w - box.clientWidth }, [time, words, figure])
  for (const width of [368, 328, 288]) for (const [unit, values, figure] of cases) for (const [step, times] of [[30000, ['09:40:30', '09:40', '']], [30 * MIN, ['18 Nov 20:00', '20:00', '']]]) {
    await p.page.evaluate(([width, unit, values, step]) => { window.root.style.width = width + 'px'; const s = window.make(3); window.chart.setData({ ...s, unit, step, series: s.series.map((x, i) => ({ labels: { service: ['catalog', 'auth', 'orders'][i] }, values: x.values.map(() => values[i]) })) }) }, [width, unit, values, step])
    await p.page.waitForTimeout(60); const [x] = await p.at(21), box = await p.plot.boundingBox(); await p.page.mouse.move(x, box.y + 40)
    const now = await look(), what = `${figure} in ${width} px, a step of ${step / 1000} s: ${JSON.stringify(now)}`
    assert.equal(now.figure, figure, what); assert.ok(now.over <= 0.5 && now.wide <= 0, what)
    // the word goes first, then the name, then the seconds or the date, then the time: each only when it has no room (two pixels for two ways of measuring a letter)
    const names = ['nearest: catalog ', 'catalog ', 'ca…og ', ''], time = times.indexOf(now.time), name = now.words.includes('…') ? 2 : names.indexOf(now.words); assert.ok(time >= 0 && name >= 0, what)
    if (time > 0) assert.ok(await past(times[time - 1], '', figure) > -2, `${what}: "${times[time - 1]}" had room`)
    if (name > 0) assert.ok(await past(now.time, names[name - 1], figure) > -2, `${what}: "${names[name - 1]}" had room`)
    seen.add('time ' + time).add('name ' + name) }
  assert.deepEqual([...seen].sort(), ['name 0', 'name 1', 'name 2', 'name 3', 'time 0', 'time 1', 'time 2'], 'every way of giving way was seen')
  await p.close()
})
test('a legend shows the labels that fit: none is dropped while its chart is as wide as the names, the swatch and the figures; and it has no edge of its own', { skip }, async () => {
  const p = await open(), legend = () => p.page.evaluate(() => { const t = document.querySelector('.vz-legend-table'); return { head: t.querySelector('[data-col=name]').textContent, wide: t.getBoundingClientRect().width, cut: Math.max(...[...t.querySelectorAll('.vz-series-name')].map((e) => e.scrollWidth - e.clientWidth)), edge: getComputedStyle(t.parentElement).borderRightWidth } })
  await p.page.evaluate(() => { const s = window.make(3); s.series.forEach((x, i) => (x.labels = { pod: 'orders-3e6b8-w4yp' + i, node: 'node-' + (i % 2) })); window.chart.setData(s) })
  const at = async (width) => { await p.page.evaluate((w) => { window.root.style.width = w + 'px' }, width); await p.page.waitForTimeout(60); return legend() }
  const rest = await at(600), least = Math.ceil(rest.wide) - 12 // below 640 px the legend has one column of figures at every width; twelve of its pixels are air
  assert.match(rest.head, /pod · node/); const narrow = await at(least + 1); assert.match(narrow.head, /pod · node/, 'there is room for both labels'); assert.ok(narrow.cut <= 0, `a name is cut by ${narrow.cut} px`); assert.equal(narrow.edge, '0px')
  assert.doesNotMatch((await at(least - 12)).head, /node/); await p.close()
})
test('a last value that is no number is in the legend as it came', { skip }, async () => {
  const p = await open(); await p.page.evaluate(() => { const s = window.make(3); s.series.forEach((x, i) => { x.values = Float64Array.from(x.values); if (i < 2) x.values[60] = [Infinity, NaN][i] }); s.series[1].last = NaN; window.chart.setData(s) })
  assert.deepEqual((await points(p)).words, ['+Inf', 'NaN', '14']); assert.deepEqual(await p.page.evaluate(() => window.chart.figures().map((f) => f.last)), ['+Inf', 'NaN', '14']); await p.close()
})
test('a scale from outside: other words and the shared axis, the same range, crosshair and chosen rows; a part of the result has an axis of its own', { skip }, async () => {
  // the words of the top tick, as they are written: from 10,000 on they have a letter
  const p = await open(), top = () => p.page.$$eval('svg.vz-plot > g[aria-hidden] > text[text-anchor=end]', (t) => t.map((x) => x.textContent).filter((x) => /^[\d,.]+[kMGTP]?$/.test(x)).at(-1))
  const look = async () => ({ top: await top(), range: await p.page.evaluate(() => [window.chart.state.t0, window.chart.state.t1, window.chart.state.cursor]), last: (await points(p)).words[0] })
  await p.page.evaluate(() => { const s = window.make(3); s.unit = 's'; window.chart.setData(s) }); await p.plot.focus(); await p.page.keyboard.press('Home'); const own = await look(); assert.deepEqual([own.top, own.last], ['60', '30'], 'whole numbers, in their own unit')
  const scale = (unit, div, hi) => p.page.evaluate(([unit, div, hi]) => window.chart.setScale({ unit: { unit, div, letter: '', binary: false, dec: 3 }, axis: { lo: 0, hi, threshold: null, whole: false } }), [unit, div, hi])
  await scale('ms', 0.001, 0.15); assert.deepEqual(await look(), { ...own, top: '60k', last: '30,000' })
  await scale('s', 1, 150); assert.deepEqual(await look(), { ...own, top: '150' })
  await p.page.locator('.vz-series').nth(2).click(); assert.equal(await top(), '20', 'a chosen row fits the axis to itself'); await p.page.locator('.vz-series').nth(2).click(); assert.equal(await top(), '150')
  await p.page.click('[data-zoom=in]'); assert.equal(await top(), '60', 'a part of the range too'); await p.page.click('[data-zoom=out]'); assert.equal(await top(), '150')
  await p.page.evaluate(() => window.chart.setScale(null)); assert.equal(await top(), '60'); await p.close()
})
test('text that a person spaces out (WCAG 1.4.12) is measured as it is drawn: the chart is drawn again, and nothing is cut by its own cell', { skip }, async () => {
  const p = await open('{}', { n: 12 }), cut = () => p.page.$$eval('.vz-legend-table td, .vz-legend-table th, .vz-series-name, .vz-sort', (els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => `${e.textContent} (${e.scrollWidth} in ${e.clientWidth})`))
  const width = () => p.page.evaluate(() => document.querySelector('.vz-legend-table').getBoundingClientRect().width), before = await width(); assert.deepEqual(await cut(), [])
  await p.page.addStyleTag({ content: '*{letter-spacing:0.12em!important;word-spacing:0.16em!important}' }); await p.page.waitForTimeout(150)
  assert.ok(await width() > before + 20, `the legend is as wide as before: ${before} and ${await width()}`); assert.deepEqual(await cut(), []); await p.close()
})
test('the time axis: every round time of a range that begins and ends at one, at any width, and no two words closer than 8 px', { skip }, async () => {
  const p = await open(), seen = new Set()
  for (const [round, minute] of [[true, 0], [false, 34], [false, 47]]) {
    await p.page.evaluate((t0) => window.chart.setData({ ...window.make(1), t0 }), Date.UTC(2026, 10, 18, 6, minute))
    for (let width = 620; width <= 980; width += 6) {
      const words = await p.page.evaluate(async (width) => {
        document.querySelector('main').style.width = width + 'px'; for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame)
        return [...document.querySelectorAll('svg.vz-plot text')].filter((t) => /^\d\d:\d\d$/.test(t.textContent)).map((t) => { const b = t.getBoundingClientRect(); return [t.textContent, b.left, b.right] }).sort((a, b) => a[1] - b[1])
      }, width)
      for (let i = 1; i < words.length; i++) assert.ok(words[i][1] - words[i - 1][2] >= 7.5, `at ${width} px ${words[i - 1][0]} and ${words[i][0]} are ${(words[i][1] - words[i - 1][2]).toFixed(1)} px apart`)
      if (!round) continue
      const minutes = words.map(([t]) => t.slice(0, 2) * 60 + +t.slice(3)), steps = new Set(minutes.slice(1).map((m, i) => m - minutes[i]))
      assert.equal(steps.size, 1, `at ${width} px: ${words.map(([t]) => t).join(' ')}`); seen.add([...steps][0])
    }
  }
  assert.ok(seen.size > 1, 'the widths cover more than one distance between ticks'); await p.close()
})
test('the words round the plot: the unit clear of the top tick, the axes one group nobody has to listen to, what is marked still said', { skip }, async () => {
  const p = await open(); await p.page.evaluate(() => window.chart.setData({ ...window.make(4), threshold: { value: 500, label: '500 req/s limit' }, markers: [{ t: window.make(1).t0 + 3600000, label: 'Deploy 10:30' }], spans: [{ from: window.make(1).t0 + 7200000, to: window.make(1).t0 + 1e8, label: 'Firing since 11:30' }] }))
  const [unit, tick] = await p.page.evaluate(() => { const box = (e) => { const r = e.getBoundingClientRect(); return [r.top, r.bottom] }, ticks = [...document.querySelectorAll('svg.vz-plot > g[aria-hidden] > text[text-anchor=end]:not(.vz-axis-unit)')].filter((t) => /^[\d,]+$/.test(t.textContent)); return [box(document.querySelector('.vz-axis-unit')), box(ticks.at(-1))] })
  assert.ok(unit[1] <= tick[0], `the unit ends at ${unit[1]} and the top tick begins at ${tick[0]}`)
  const said = await p.page.$$eval('svg.vz-plot text', (els) => els.filter((e) => !e.closest('[aria-hidden]')).map((e) => e.textContent)); assert.deepEqual(said.sort(), ['500 req/s limit', 'Deploy 10:30', 'Firing since 11:30'])
  await p.close()
})
test('the words of an interval that began near the end: on a second line, whole, before they are cut', { skip }, async () => {
  const p = await open(), words = async (from, label = 'Firing since 11:30') => { await p.page.evaluate(([from, label]) => { const s = window.make(1); window.chart.setData({ ...s, spans: [{ from: s.t0 + from * s.step, to: s.t0 + 1e8, label }] }) }, [from, label])
    return p.page.evaluate(() => { const end = +document.querySelector('.vz-baseline').getAttribute('x2'), from = +document.querySelector('.vz-span').getAttribute('x'); return [...document.querySelectorAll('.vz-plot text.vz-on-plot')].map((t) => { const b = t.getBBox(); return { text: t.textContent, inside: b.x >= from - 0.5 && b.x + b.width <= end + 0.5, y: b.y } }) }) }
  const at = (list) => list.map((w) => w.text), room = await words(20); assert.deepEqual(at(room), ['Firing since 11:30'])
  const two = await words(53); assert.deepEqual(at(two), ['Firing since', '11:30']); assert.ok(two.every((w) => w.inside) && two[1].y >= two[0].y + 15, JSON.stringify(two))
  assert.deepEqual(at(await words(57)), ['Firing'], 'no room for either line: the first word')
  // two words, one of them wider than the room: two lines would do for the count, and not for the width
  assert.deepEqual([at(await words(54, 'Deployment started')), at(await words(57, 'Deployment started'))], [['Deployment', 'started'], ['Deployment']]); await p.close()
})
test('a chart that was taken away does nothing more: no drawing, no listening, no word; its element keeps its height', { skip }, async () => {
  const p = await open()
  const before = await p.page.evaluate(() => window.root.getBoundingClientRect().height); await p.page.mouse.move(...await p.at(10)); await p.told()
  await p.page.evaluate(() => { window.children = window.root.children.length; window.chart.destroy() })
  assert.deepEqual(await p.page.evaluate(() => [window.children > 0, window.root.childNodes.length, window.root.getBoundingClientRect().height]), [true, 0, before])
  // its size, its fonts, and the word it would have said 500 ms after the pointer rested
  await p.page.evaluate(async () => { document.querySelector('main').style.width = '600px'; document.fonts.dispatchEvent(new Event('loadingdone')); await new Promise((r) => setTimeout(r, 700)) })
  assert.deepEqual(await p.told(), []); assert.equal(await p.page.evaluate(() => window.root.childNodes.length), 0)
  // another chart can be drawn in the same element, and it alone answers there
  await p.page.evaluate(() => { window.chart = window.vzChart(window.root, window.make(2), { view: null, onChoose: () => window.told.push('the new one') }) })
  const rows = p.page.locator('.vz-legend-table tbody tr'); assert.equal(await rows.count(), 2); await rows.nth(0).locator('.vz-series').click(); assert.deepEqual(await p.told(), ['the new one'])
  await p.close()
})
