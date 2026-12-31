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
  await page.route('http://chart.test/**', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }))
  await page.goto('http://chart.test/')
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
test('a view\'s colours are kept for the tab under its name; a chart without a view keeps none', { skip }, async () => {
  const stored = (p) => p.page.evaluate(() => Object.keys(sessionStorage)), p = await open(`{ view: 'latency' }`); assert.deepEqual(await stored(p), ['vz-series8:latency']); await p.close()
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
test('a step under a minute: the time under the crosshair has its seconds', { skip }, async () => {
  const p = await open(); await p.page.evaluate(() => { window.chart.setData({ ...window.make(2), step: 15000 }) }); await p.plot.focus(); await p.page.keyboard.press('Home'); await p.page.keyboard.press('ArrowRight')
  assert.match(await p.page.locator('.vz-legend-table thead').textContent(), /At 09:30:15/); assert.equal(await p.page.locator('.vz-readout b').textContent(), '09:30:15'); await p.close()
})
test('a last value that is no number is in the legend as it came', { skip }, async () => {
  const p = await open(); await p.page.evaluate(() => { const s = window.make(3); s.series.forEach((x, i) => { x.values = Float64Array.from(x.values); if (i < 2) x.values[60] = [Infinity, NaN][i] }); s.series[1].last = NaN; window.chart.setData(s) })
  assert.deepEqual((await points(p)).words, ['+Inf', 'NaN', '14']); assert.deepEqual(await p.page.evaluate(() => window.chart.figures().map((f) => f.last)), ['+Inf', 'NaN', '14']); await p.close()
})
test('a scale from outside: other words and the shared axis, the same range, crosshair and chosen rows; a part of the result has an axis of its own', { skip }, async () => {
  const p = await open(), top = () => p.page.$$eval('svg.vz-plot > g[aria-hidden] > text[text-anchor=end]', (t) => Math.max(...t.map((x) => +x.textContent.replace(/,/g, '')).filter(isFinite)))
  const look = async () => ({ top: await top(), range: await p.page.evaluate(() => [window.chart.state.t0, window.chart.state.t1, window.chart.state.cursor]), last: (await points(p)).words[0] })
  await p.page.evaluate(() => { const s = window.make(3); s.unit = 's'; window.chart.setData(s) }); await p.plot.focus(); await p.page.keyboard.press('Home'); const own = await look(); assert.deepEqual([own.top, own.last], [60, '30'], 'whole numbers, in their own unit')
  await p.page.evaluate(() => { window.scale = { unit: { unit: 'ms', div: 0.001, letter: '', binary: false, dec: 3 }, axis: { lo: 0, hi: 0.15, threshold: null, whole: false } }; window.chart.setScale(window.scale) }); assert.deepEqual(await look(), { ...own, top: 60000, last: '30,000' })
  await p.page.evaluate(() => { window.scale.unit = { unit: 's', div: 1, letter: '', binary: false, dec: 3 }; window.scale.axis.hi = 150; window.chart.setScale({ ...window.scale }) }); assert.deepEqual(await look(), { ...own, top: 200 })
  await p.page.locator('.vz-series').nth(2).click(); assert.equal(await top(), 20, 'a chosen row fits the axis to itself'); await p.page.locator('.vz-series').nth(2).click(); assert.equal(await top(), 200)
  await p.page.click('[data-zoom=in]'); assert.equal(await top(), 60, 'a part of the range too'); await p.page.click('[data-zoom=out]'); assert.equal(await top(), 200)
  await p.page.evaluate(() => window.chart.setScale(null)); assert.equal(await top(), 60); await p.close()
})
test('text that a person spaces out (WCAG 1.4.12) is measured as it is drawn: the chart is drawn again, and nothing is cut by its own cell', { skip }, async () => {
  const p = await open('{}', { n: 12 }), cut = () => p.page.$$eval('.vz-legend-table td, .vz-legend-table th, .vz-series-name, .vz-sort', (els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => `${e.textContent} (${e.scrollWidth} in ${e.clientWidth})`))
  const width = () => p.page.evaluate(() => document.querySelector('.vz-legend-table').getBoundingClientRect().width), before = await width(); assert.deepEqual(await cut(), [])
  await p.page.addStyleTag({ content: '*{letter-spacing:0.12em!important;word-spacing:0.16em!important}' }); await p.page.waitForTimeout(150)
  assert.ok(await width() > before + 20, `the legend is as wide as before: ${before} and ${await width()}`); assert.deepEqual(await cut(), []); await p.close()
})
test('the words round the plot: the unit clear of the top tick, the axes one group nobody has to listen to, what is marked still said', { skip }, async () => {
  const p = await open(); await p.page.evaluate(() => window.chart.setData({ ...window.make(4), threshold: { value: 500, label: '500 req/s limit' }, markers: [{ t: window.make(1).t0 + 3600000, label: 'Deploy 10:30' }], spans: [{ from: window.make(1).t0 + 7200000, to: window.make(1).t0 + 1e8, label: 'Firing since 11:30' }] }))
  const [unit, tick] = await p.page.evaluate(() => { const box = (e) => { const r = e.getBoundingClientRect(); return [r.top, r.bottom] }, ticks = [...document.querySelectorAll('svg.vz-plot > g[aria-hidden] > text[text-anchor=end]:not(.vz-axis-unit)')].filter((t) => /^[\d,]+$/.test(t.textContent)); return [box(document.querySelector('.vz-axis-unit')), box(ticks.at(-1))] })
  assert.ok(unit[1] <= tick[0] + 0.5, `the unit ends at ${unit[1]} and the top tick begins at ${tick[0]}`)
  const said = await p.page.$$eval('svg.vz-plot text', (els) => els.filter((e) => !e.closest('[aria-hidden]')).map((e) => e.textContent)); assert.deepEqual(said.sort(), ['500 req/s limit', 'Deploy 10:30', 'Firing since 11:30'])
  await p.close()
})
test('the words of an interval that began near the end: on a second line, whole, before they are cut', { skip }, async () => {
  const p = await open(), words = async (from) => { await p.page.evaluate((from) => { const s = window.make(1); window.chart.setData({ ...s, spans: [{ from: s.t0 + from * s.step, to: s.t0 + 1e8, label: 'Firing since 11:30' }] }) }, from)
    return p.page.evaluate(() => { const end = +document.querySelector('.vz-baseline').getAttribute('x2'), from = +document.querySelector('.vz-span').getAttribute('x'); return [...document.querySelectorAll('.vz-plot text.vz-on-plot')].map((t) => { const b = t.getBBox(); return { text: t.textContent, inside: b.x >= from - 0.5 && b.x + b.width <= end + 0.5, y: b.y } }) }) }
  const at = (list) => list.map((w) => w.text), room = await words(20); assert.deepEqual(at(room), ['Firing since 11:30'])
  const two = await words(53); assert.deepEqual(at(two), ['Firing since', '11:30']); assert.ok(two.every((w) => w.inside) && two[1].y >= two[0].y + 15, JSON.stringify(two))
  assert.deepEqual(at(await words(57)), ['Firing'], 'no room for either line: the first word'); await p.close()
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
