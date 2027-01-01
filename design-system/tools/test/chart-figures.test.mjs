// The chart's figures and its value axis as rules (Chart README, "Unit", "Value axis" and "Numbers"): which unit a result is written in, how a
// figure is written, what several results shown together share, which ticks the axis has and what their words are. No page.
//   node --test tools/test/chart-figures.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as R from '../../src/chart.js'

const T0 = Date.UTC(2026, 10, 18, 9, 30), STEP = 60000, GiB = 2 ** 30, MiB = 2 ** 20
const lcg = (seed) => { let s = seed >>> 0; return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296 }
const spec = (unit, series, more = {}) => ({ unit, t0: T0, step: STEP, series: series.map((values, i) => ({ labels: { s: 'abcdefghij'[i] }, values })), ...more })
const modelOf = (s, window = [0, s.series[0].values.length - 1]) => R.chartModel(s, R.newMap(), { t0: s.t0 + window[0] * s.step, t1: s.t0 + window[1] * s.step, filter: null })
const lasts = (m) => m.listed.map((s) => m.fmt.value(s.last))
const flat = (...ends) => ends.map((x) => [x, x, x]) // three equal values: only the size matters
const textOf = (s, o = {}) => { const m = modelOf(s), vis = R.drawnSet(m, {}); return R.textLines(m, vis, R.chartFacts(m, vis, s), s, { title: 'T', ...o }) }
const glyphs = (words, pad) => { const all = words + pad, at = all.indexOf('.'); return at < 0 ? 0 : all.length - at }

// ---- the readability review's table (reviews/platform-2026-12/readability.md, R1): the true last value and what is written ----
test('figures that differ are written differently: the reviewed queries', () => {
  const show = (unit, ends, more = []) => { const m = modelOf(spec(unit, [...flat(...ends), ...more])); return [m.unit.unit, ...lasts(m)] }
  assert.deepEqual(show('s', [0.795, 0.459, 0.125, 0.0624]), ['ms', '795', '459', '125', '62.4'])
  assert.deepEqual(show('s', [0.0601, 0.0702, 0.0404], [[0.5, 30, 0.795]]), ['s', '0.060', '0.070', '0.040', '0.795'], 'after one spike to 30 s')
  assert.deepEqual(show('/s', [414.2, 0.456, 0.014]), ['/s', '414', '0.456', '0.014'])
  assert.deepEqual(show('/s', [41231, 3.2]), ['/s', '41,231', '3.20'], 'no letter for the large one alone: two scales in one column')
  assert.deepEqual(show('', [1, 0, 1]), ['', '1', '0', '1'], 'whole numbers have no decimals')
  assert.deepEqual(show('', [1, 0.5]), ['', '1.00', '0.500'])
})
test('the unit is chosen by the middle one of the last values, and a larger one when the largest would need five digits', () => {
  const unit = (...a) => R.scaleUnit(...a).unit
  assert.deepEqual([unit('s', 0.125, 0.8), unit('s', 0.06, 30), unit('s', 0.06, 9.9), unit('s', 3e-5), unit('s', 4e-8), unit('s', 7200)], ['ms', 's', 'ms', 'µs', 'ns', 's'])
  assert.deepEqual([unit('ms', 0.4), unit('ms', 12), unit('ms', 5000), unit('us', 40), unit('ns', 40)], ['µs', 'ms', 's', 'µs', 'ns'])
  assert.deepEqual([unit('B', 700 * MiB, 8 * GiB), unit('B', 700 * MiB, 8.1 * GiB), unit('B', 3), unit('B', 5e9), unit('B/s', 5e6)], ['MiB', 'GiB', 'B', 'GiB', 'MiB/s'])
  assert.equal(R.scaleUnit('ms', 12).div, 1); assert.equal(R.scaleUnit('ms', 5000).div, 1000); assert.equal(R.scaleUnit('ratio', 0.2).div, 0.01); assert.equal(unit('ratio', 0.2), '%')
  assert.deepEqual([R.scaleUnit('req/s', 5e6).letter, R.scaleUnit('req/s', 5e6).unit, R.scaleUnit('req/s', 40, 9e9).letter, R.scaleUnit('req/s', 40, 2e10).letter], ['M', 'req/s', '', 'M'])
  // the middle one of the last values by size: zeros do not count, of an even number the lower one
  const typical = (...ends) => R.scaleFacts(spec('s', flat(...ends))).typical
  assert.deepEqual([typical(4, 1, 3), typical(4, 1, 3, 2), typical(0, 0, 0, 5), typical(-7), typical(0)], [3, 2, 5, 7, 0])
  assert.deepEqual(R.scaleFacts(spec('B', [[1, 9, 2], [null, 4, null]], { threshold: { value: 12, label: '' } })), { unit: 'B', typical: 2, lo: 1, hi: 9, threshold: 12, whole: true })
})
test('three significant digits, never a zero that is none, never a hundred per cent that is less', () => {
  const f = (unit, typical = 1) => R.figureFormat(R.scaleUnit(unit, typical)).value
  assert.deepEqual([9.995, 9.994, 99.95, 99.94, 0.9995, 0.9994, 999.4, 1234.5].map(f('')), ['10.0', '9.99', '100', '99.9', '1.00', '0.999', '999', '1,235'])
  assert.deepEqual([0, 0.0005, 0.0004, -0.0004, -120, -0.25].map(f('')), ['0', '0.001', '< 0.001', '> −0.001', '−120', '−0.250'])
  assert.deepEqual([0.9999, 0.99995, 0.999994, 0.999996, 1, 0.9871, 0.9, 1.2, -0.999996].map(f('ratio', 0.5)), ['99.99', '99.995', '99.999', '> 99.999', '100', '98.7', '90.0', '120', '< −99.999'])
  assert.deepEqual([f('', 0.002)(0.0023), f('', 0.002)(0.00021), f('', 0.002)(1), f('', 0.00002)(0.0000214)], ['0.00230', '0.00021', '1.00', '0.0000214'], 'a small result has the decimals its typical figure needs')
  assert.deepEqual([2.5e6, 3e4, 400, 0, -1.234e8].map(f('/s', 2.5e6)), ['2.50M', '0.030M', '< 0.001M', '0', '−123M'])
  assert.deepEqual([Number.MAX_VALUE, -Number.MAX_VALUE, 2e15, Infinity, -Infinity, NaN, null, undefined].map(f('')), ['1.80e308', '−1.80e308', '2.00e15', '+Inf', '−Inf', 'NaN', '', ''])
  assert.deepEqual([[572, '/s'], [6.71, '%'], [62.4, 'ms'], ['', 'ms'], [3, ''], [4, 'messages']].map(([v, u]) => R.quantity(String(v), u)), ['572/s', '6.71%', '62.4 ms', '', '3', '4 messages'])
})
test('2,000 random figures: read back, they are the value to three digits, or to the decimals the scale has', () => {
  const r = lcg(5), back = (words) => Number(words.replace(/[,%]/g, '').replace('−', '-').replace(/^[<>] /, ''))
  for (let i = 0; i < 2000; i++) { const scale = R.scaleUnit('', 10 ** (r() * 5 - 3)), f = R.figureFormat(scale), v = (r() < 0.2 ? -1 : 1) * 10 ** (r() * 9 - 4), words = f.value(v)
    assert.notEqual(words.replace('−', ''), '0', `${v} is written as zero`)
    if (/^[<>]/.test(words)) { assert.ok(Math.abs(v) < 10 ** -scale.dec, words); continue }
    const off = Math.abs(back(words) - v), digit = 10 ** (Math.floor(Math.log10(Math.abs(v))) - 2)
    assert.ok(off <= Math.max(0.5 * Math.min(digit, 1), 0.5 * 10 ** -scale.dec) * 1.0001, `${v} is written as ${words} (${scale.dec} decimals)`) }
})
test('a column: the points stand under each other, and no figure the crosshair can bring is wider than the column was made for', () => {
  const r = lcg(6)
  for (let k = 0; k < 300; k++) {
    const unit = ['', 's', 'B', '/s', 'ratio'][k % 5], sign = k % 3 ? 1 : -1, size = 10 ** (r() * 6 - 3)
    const s = spec(unit, Array.from({ length: 1 + Math.floor(r() * 5) }, () => { const own = size * 10 ** (r() * 4 - 2); return Array.from({ length: 30 }, () => (r() < 0.05 ? null : r() < 0.05 ? 0 : (r() < 0.2 ? sign : 1) * own * (0.4 + r()))) })), m = modelOf(s), column = m.fmt.column(m.reach)
    const cell = (x) => [m.fmt.value(x), column(x)], room = Math.max(...m.reach.map((x) => cell(x).join('').length)), points = new Set()
    for (const q of s.series) for (const x of q.values) { const [words, pad] = cell(x); if (x == null) { assert.equal(words + pad, ''); continue }
      assert.ok((words + pad).length <= room, `${words}${pad} is wider than the ${room} characters of the column (${unit})`); points.add(glyphs(words, pad)) }
    points.delete(0); assert.ok(points.size <= 1, `points at ${[...points]} characters from the right`) }
})
test('a column: what is no number stands at its edge, under the head, not where a whole number would', () => {
  const column = R.figureFormat(R.scaleUnit('/s', 2)).column([1.234, 0]); assert.deepEqual([Infinity, -Infinity, NaN, null, 0, 12.3].map(column), ['', '', '', '', '.00', '0'])
})

// ---- the readout ----
/* Its widths here: 7 px a character for the time and a figure, 6 for words. */
const wide = { time: (s) => 7 * s.length, words: (s) => 6 * s.length, figure: (s) => 7 * s.length, gap: 12, least: 48 }
const line = (r) => [r.time, r.mark, ...r.parts.map((p) => p.words + p.figure)].filter(Boolean)
const widthOf = (r) => [r.time && wide.time(r.time), r.mark && wide.words(r.mark), ...r.parts.map((p) => wide.words(p.words) + wide.figure(p.figure))].filter(Boolean).reduce((a, b) => a + b + 12, -12)
const TIMES = ['31 Dec 11:18:30', '31 Dec 11:18', '11:18'], at = (times, mark, ...parts) => ({ times, mark, parts: parts.map(([word, name, figure]) => ({ word, name, figure })) })

test('the readout gives way in order: the word, the name, the seconds, the date, the time; never the figure or its unit', () => {
  const say = (room, what) => line(R.readoutOf(what, room, wide)).join(' | '), one = at(TIMES, '', ['nearest', 'catalog', '45,266/s'])
  for (const [room, words] of [[275, '31 Dec 11:18:30 | nearest: catalog 45,266/s'], [274, '31 Dec 11:18:30 | catalog 45,266/s'], [221, '31 Dec 11:18:30 | catalog 45,266/s'], [220, '31 Dec 11:18:30 | cat…og 45,266/s'],
    [208, '31 Dec 11:18:30 | 45,266/s'], [173, '31 Dec 11:18:30 | 45,266/s'], [172, '31 Dec 11:18 | 45,266/s'], [151, '11:18 | catalog 45,266/s'], [150, '11:18 | cat…og 45,266/s'], [103, '11:18 | 45,266/s'], [102, 'cat…og 45,266/s'], [56, '45,266/s'], [55, '11:18'], [34, '']]) assert.equal(say(room, one), words, `in ${room} px`)
  // a marker under the crosshair: its words are whole or not there, and go before the name does: cut, they would stand where a name stands
  const marked = at(['11:18'], 'deploy 1.4.2', ['nearest', 'catalog', '11.0G'])
  for (const [room, words] of [[268, '11:18 | deploy 1.4.2 | nearest: catalog 11.0G'], [267, '11:18 | deploy 1.4.2 | catalog 11.0G'], [214, '11:18 | deploy 1.4.2 | catalog 11.0G'],
    [213, '11:18 | catalog 11.0G'], [130, '11:18 | catalog 11.0G'], [129, '11:18 | cat…og 11.0G'], [117, '11:18 | 11.0G'], [90, '11:18 | 11.0G']]) assert.equal(say(room, marked), words, `in ${room} px`)
  // two series: their names are cut while there is room for a name worth reading, then the second one goes
  const two = at(['11:18'], '', ['nearest', 'checkout-api-7d9f', '62.4 ms'], ['highest', 'orders', '795 ms'])
  for (const [room, words] of [[433, '11:18 | nearest: checkout-api-7d9f 62.4 ms | highest: orders 795 ms'], [380, '11:18 | nearest: checko…-7d9f 62.4 ms | highest: orders 795 ms'], [354, '11:18 | nearest: chec…d9f 62.4 ms | highest: orders 795 ms'], [353, '11:18 | nearest: checkout-api-7d9f 62.4 ms'], [300, '11:18 | nearest: checkout-api-7d9f 62.4 ms']]) assert.equal(say(room, two), words, `in ${room} px`)
  for (const [room, words] of [[119, '11:18 | deploy 1.4.2'], [118, '11:18']]) assert.equal(say(room, at(['11:18'], 'deploy 1.4.2')), words, 'no series has a value there')
})
test('the readout in any room: what it shows fits, every figure in it is whole, and more room never takes something away', () => {
  const r = lcg(31), pick = (list) => list[Math.floor(r() * list.length)], word = (n) => Array.from({ length: n }, () => pick('abcdefgh-0123')).join('')
  for (let k = 0; k < 400; k++) {
    const figures = ['2,194 ms', '45,266/s', '1,256 MiB/s', '11.0G', '99.99%', '−3.25', '+Inf', '0'], what = at(pick([TIMES, ['11:18:30', '11:18'], ['11:18']]), pick(['', '', word(4 + Math.floor(r() * 16))]), ...Array.from({ length: pick([1, 1, 2]) }, (_, i) => [['nearest', 'highest'][i], word(2 + Math.floor(r() * 40)), pick(figures)]))
    let was = null
    for (let room = 0; room < 700; room += 3) { const shown = R.readoutOf(what, room, wide), told = `${JSON.stringify(what)} in ${room} px: ${line(shown).join(' | ')}`
      assert.ok(widthOf(shown) <= room || !line(shown).length, `wider than its room: ${told}`); shown.parts.forEach((p, i) => assert.equal(p.figure, what.parts[i].figure, told)); assert.ok(shown.time === '' || what.times.includes(shown.time), told); assert.ok(shown.mark === '' || shown.mark === what.mark, told)
      const rank = [shown.parts.length, shown.parts.length ? shown.time.length : 0]; if (was) assert.ok(rank[0] > was[0] || (rank[0] === was[0] && rank[1] >= was[1]), `less than in less room: ${told}`); was = rank }
    assert.deepEqual(line(R.readoutOf(what, 1e4, wide)), [what.times[0], ...(what.mark ? [what.mark] : []), ...what.parts.map((p) => `${p.word}: ${p.name} ${p.figure}`)]) }
})

// ---- the axis ----
const GUTTER = 5 // characters of a tick the gutter holds (36 px of 7.2)
test('a threshold in bytes: the axis stays in the unit, with a tick on the threshold when a step can have one', () => {
  const ticks = (hi, th, div) => R.valueTicks({ hi: hi / div, threshold: th / div, plotH: 176, lineH: 16, binary: true, room: GUTTER }).ticks
  assert.deepEqual(ticks(1.8e9, 2e9, GiB), [0, 0.5, 1, 1.5, 2], '2 GB on an axis in GiB, no step divides it (it was 0 and 2,147,483,648)')
  assert.deepEqual(ticks(4e8, 5e8, MiB), [0, 128, 256, 384, 512])
  assert.deepEqual(ticks(0.8 * GiB, GiB, GiB), [0, 0.25, 0.5, 0.75, 1]); assert.deepEqual(ticks(GiB, 1.5 * GiB, GiB), [0, 0.5, 1, 1.5]); assert.deepEqual(ticks(100 * MiB, 256 * MiB, MiB), [0, 64, 128, 192, 256])
  assert.deepEqual(R.valueTicks({ hi: 100, threshold: 1e-7, plotH: 176, lineH: 16 }).ticks, [0, 25, 50, 75, 100], 'a threshold far below the values is "nearly no" step of any size, and none is chosen for that')
  const m = modelOf(spec('B', flat(1.71e9, 1.12e9, 0.38e9), { threshold: { value: 2e9, label: '2 GB' } })); assert.equal(m.unit.unit, 'GiB'); assert.deepEqual(lasts(m), ['1.59', '1.04', '0.354'])
})
test('3,000 random axes: they hold the values, at most four intervals, words that fit the gutter, say each tick exactly, and leave the picture its height', () => {
  const r = lcg(7), number = (words) => Number(words.replace(/,/g, '').replace('−', '-').replace('−', '-').replace(/([kMGTP])$/, (_, l) => ({ k: 'e3', M: 'e6', G: 'e9', T: 'e12', P: 'e15' })[l]))
  let short = 0
  for (let i = 0; i < 3000; i++) { const binary = r() < 0.3, whole = r() < 0.2, hi = 10 ** (r() * (binary ? 5 : 14) - (binary ? 1 : 7)), lo = r() < 0.2 ? -hi * r() : 0, threshold = r() < 0.3 ? hi * (0.5 + r()) : null
    const need = Math.max(hi, threshold ?? 0) - lo, ax = R.valueTicks({ lo, hi, threshold, plotH: 176, lineH: 16, binary, whole, room: GUTTER }), words = R.tickFormat(ax), what = `${lo} to ${hi}, threshold ${threshold}${binary ? ', binary' : ''}${whole ? ', whole' : ''}: ${ax.ticks.map(words).join(' ')}`
    assert.ok(ax.bottom <= lo + 1e-9 * need && ax.top >= Math.max(hi, threshold ?? 0) - 1e-9 * need, what); assert.ok(ax.ticks.length >= 2 && ax.ticks.length <= 5, what)
    if (whole) assert.equal(ax.step % 1, 0, what)
    for (const v of ax.ticks) assert.ok(Math.abs(number(words(v)) - v) <= 1e-9 * Math.abs(v), `${v} is written ${words(v)} (${what})`)
    assert.equal(new Set(ax.ticks.map(words)).size, ax.ticks.length, what)
    if (need > 1 || !whole) assert.ok(ax.top - ax.bottom <= 2.5 * need + 1e-9, `the values fill less than two fifths: ${what}`)
    if (ax.ticks.every((v) => words(v).length <= GUTTER)) short++; else assert.ok(binary || lo < 0, `a tick is wider than the gutter: ${what}`) }
  assert.ok(short > 2900, `${short} of 3,000 fit the gutter`)
})
test('ticks: a letter from 10,000, one place earlier for the minus, an exponent below a thousandth', () => {
  const words = (o) => { const ax = R.valueTicks({ plotH: 176, lineH: 16, room: GUTTER, ...o }); return ax.ticks.map(R.tickFormat(ax)) }
  assert.deepEqual(words({ hi: 7.4 }), ['0', '2', '4', '6', '8']); assert.deepEqual(words({ hi: 9.4 }), ['0', '2.5', '5.0', '7.5', '10.0'])
  assert.deepEqual(words({ hi: 9400 }), ['0', '2.5k', '5.0k', '7.5k', '10.0k'])
  assert.deepEqual(words({ hi: 7800 }), ['0', '2,000', '4,000', '6,000', '8,000'])
  assert.deepEqual(words({ lo: -7200, hi: 7200 }), ['−10k', '−5k', '0', '5k', '10k'])
  assert.deepEqual(words({ hi: 0.0004 }), ['0', '1e−4', '2e−4', '3e−4', '4e−4']); assert.deepEqual(words({ hi: 0.0033 }), ['0', '0.001', '0.002', '0.003', '0.004'])
  assert.deepEqual(words({ hi: 1, whole: true }), ['0', '1'], 'whole numbers: no tick at a half')
})
test('the largest and the smallest numbers there are have an axis too', () => {
  for (const o of [{ hi: Number.MAX_VALUE }, { lo: -Number.MAX_VALUE, hi: Number.MAX_VALUE }, { hi: Number.MIN_VALUE }, { hi: 1e-300 }, { hi: 0 }, { hi: Number.MAX_VALUE, binary: true }, { hi: 1e-9, binary: true }, { hi: 1e-300, binary: true, whole: true }]) {
    const ax = R.valueTicks({ plotH: 176, lineH: 16, room: GUTTER, ...o }); assert.ok(isFinite(ax.top) && isFinite(ax.bottom) && ax.top > ax.bottom && ax.ticks.length >= 2 && ax.ticks.length <= 5, JSON.stringify([o, ax])) }
})

// ---- several results together ----
test('results of one unit share the smallest unit any of them needs; those of one axis also hold one span', () => {
  const facts = (unit, ends, more) => R.scaleFacts(spec(unit, flat(...ends), more)), units = (...results) => R.shareScales(results).map((x) => x.unit.unit)
  assert.deepEqual(units(facts('B', [900 * MiB]), facts('B', [3 * GiB]), facts('/s', [4])), ['MiB', 'MiB', '/s'])
  assert.deepEqual(units(facts('B', [900 * MiB]), facts('B', [30 * GiB])), ['GiB', 'GiB'], 'not a unit in which a neighbour needs five digits')
  assert.deepEqual(units(facts('s', [0.2]), facts('ms', [3]), facts('ratio', [0.5]), facts('%', [40])), ['ms', 'ms', '%', '%'])
  // the same value is the same figure in each, whatever unit it came in
  const [a, b] = R.shareScales([facts('s', [0.2]), facts('ms', [3])]); assert.equal(R.figureFormat(a.unit).value(0.0125), R.figureFormat(b.unit).value(12.5))
  const [p, q, z] = R.shareScales([{ ...facts('s', [0.2, 0.5], { threshold: { value: 0.4, label: '' } }), axis: 'red' }, { ...facts('ms', [900, -30], { threshold: { value: 400, label: '' } }), axis: 'red' }, facts('s', [7])])
  assert.deepEqual([p.axis.lo, p.axis.hi, p.axis.threshold], [-0.03, 0.9, 0.4]); assert.deepEqual([q.axis.lo, q.axis.hi, q.axis.threshold], [-30, 900, 400]); assert.equal(z.axis, null)
  // a threshold only one of them has is inside the span and asks for no tick; whole numbers only when all are
  const [u, v] = R.shareScales([{ ...facts('', [3], { threshold: { value: 8, label: '' } }), axis: 1 }, { ...facts('', [2.5]), axis: 1 }]); assert.deepEqual([u.axis, v.axis], [{ lo: 0, hi: 8, threshold: null, whole: false }, { lo: 0, hi: 8, threshold: null, whole: false }].map((x) => ({ ...x, lo: 2.5 })))
  // a result with no values, or only zeros, does not decide for the others
  assert.deepEqual(units(facts('B', [0]), facts('B', [3 * GiB]), R.scaleFacts(spec('B', [[null, null]]))), ['GiB', 'GiB', 'GiB'])
})
test("a chart given a scale writes its figures in it", () => {
  const s = spec('B', flat(900 * MiB, 200 * MiB)), [scale] = R.shareScales([R.scaleFacts(s), R.scaleFacts(spec('B', flat(3 * 1024)))]); assert.equal(modelOf(s).unit.unit, 'MiB')
  const m = modelOf({ ...s, scale }); assert.equal(m.unit.unit, 'MiB', 'KiB would need five digits for 900 MiB'); const [small] = R.shareScales([R.scaleFacts(spec('B', flat(5 * MiB))), R.scaleFacts(spec('B', flat(3 * 1024)))])
  assert.deepEqual([small.unit.unit, ...lasts(modelOf({ ...spec('B', flat(5 * MiB)), scale: small }))], ['KiB', '5,120'])
})

// ---- values that are no numbers ----
const NOT = [Infinity, -Infinity, NaN]
test('what is not a number is said as it came and not drawn; a gap stays a gap; both forms of values read the same', () => {
  const plain = [[1, 2, null, 4, Infinity], [1, NaN, 3, 4, 5], [-Infinity, 2, 2, 2, 2], [null, null, null, null, null], [NaN, NaN, NaN, NaN, NaN]]
  const typed = plain.map((v) => Float64Array.from(v, (x) => (x == null ? NaN : x)))
  const a = modelOf(spec('/s', plain)), s2 = spec('/s', typed); s2.series[4].last = NaN; const b = modelOf(s2)
  const read = (m) => m.listed.map((s) => [m.fmt.value(s.last), m.fmt.value(s.min), m.fmt.value(s.max), s.lo, s.hi])
  assert.deepEqual(read(a), [['+Inf', '1', '+Inf', 1, 4], ['5', '1', '5', 1, 5], ['2', '−Inf', '2', 2, 2], ['', '', '', null, null], ['NaN', '', '', null, null]]); assert.deepEqual(read(b), read(a))
  for (const m of [a, b]) { for (const s of m.listed) for (const x of s.v) assert.ok(x == null || isFinite(x), 'only numbers are drawn'); assert.equal(m.facts.hi, 5); assert.equal(m.facts.lo, 1) }
  // the same where every value is a number to draw, with a fraction in one of them
  const [p, q] = [[[1, 2.5, 3], [2, 2, 2]], [Float64Array.of(1, 2.5, 3), Float64Array.of(2, 2, 2)]].map((v) => modelOf(spec('/s', v)))
  assert.deepEqual([p, q].map((m) => m.facts.whole), [false, false]); assert.deepEqual(read(p), [['3.00', '1.00', '3.00', 1, 3], ['2.00', '2.00', '2.00', 2, 2]]); assert.deepEqual(read(q), read(p)); assert.deepEqual(q.reach, p.reach)
  // under the crosshair the highest is the infinite one, and a NaN is never the highest
  const at = (m, i) => R.chartFacts(m, R.drawnSet(m, {}), s2).highestAt(i); assert.deepEqual([at(a, 4), at(b, 4), at(a, 1), at(b, 1), at(a, 0)].map((s) => s.labels.s), ['a', 'a', 'a', 'a', 'b'])
  // the last value the page gives counts where the chart shows the end of the result, not in a part of it that ends earlier
  assert.equal(modelOf(s2, [0, 4]).listed.at(-1).last !== modelOf(s2, [0, 4]).listed.at(-1).last, true); assert.equal(modelOf(s2, [0, 3]).listed.at(-1).last, null)
  const text = textOf(spec('/s', plain)).join('\n')
  assert.match(text, /a: last \+Inf, lowest 1\/s, highest \+Inf; \+Inf is not drawn; no data for part of the range\./); assert.match(text, /b: last 5\/s, lowest 1\/s, highest 5\/s; NaN is not drawn\./)
  assert.match(text, /d: no data in this range\./); assert.match(text, /e: last NaN, no number in this range\./)
})
test('the text form: a figure with its unit, a threshold on the side that is past it, no 300 digits', () => {
  const low = spec('%', [[40, 9, 30], [50, 50, 8], [60, 60, 60.5]], { threshold: { value: 10, label: '< 10% free', below: true } }), end = '09:32'
  assert.ok(textOf(low).includes(`< 10% free. Below it at ${end}: b (8.00%). Below it earlier in the range but not at ${end}: a (9.00%).`), textOf(low).join('\n'))
  const high = spec('ms', [[700, 100, 100], [100, 100, 900]], { threshold: { value: 500, label: '500 ms objective' } }); assert.ok(textOf(high).includes(`500 ms objective. Above it at ${end}: b (900 ms). Above it earlier in the range but not at ${end}: a (700 ms).`), textOf(high).join('\n'))
  assert.match(textOf(spec('', [[1, 1, Number.MAX_VALUE]]))[1], /last 1\.80e308, lowest .*, highest 1\.80e308/)
})
test('the parts of a hundred per cent: a column whose values cross it has room for 99.99', () => {
  const m = modelOf(spec('ratio', [[0.4, 0.99991, 1.2], [0.3, 0.3, 0.3]])), room = Math.max(...m.reach.map((x) => (m.fmt.value(x) + m.fmt.column(m.reach)(x)).length))
  assert.equal(m.fmt.value(0.99991), '99.99'); assert.ok((m.fmt.value(0.99991) + m.fmt.column(m.reach)(0.99991)).length <= room)
})
test('a range of exactly a day, whose two ends read the same clock time, says which day it means', () => {
  const day = { ...spec('', [Array.from({ length: 25 }, (_, i) => i)], { threshold: { value: 20, label: 'limit 20' } }), step: 3600000 }
  assert.ok(textOf(day).includes('limit 20. Above it at 19 Nov 09:30: a (24). Above it earlier in the range but not at 19 Nov 09:30: none.'), textOf(day).join('\n'))
  assert.ok(textOf({ ...day, step: 3500000 }).includes('limit 20. Above it at 08:50: a (24). Above it earlier in the range but not at 08:50: none.'), textOf({ ...day, step: 3500000 }).join('\n'))
})
test("the figures' column with Other folded: room for its range and for every coloured figure, none for decimals only its members have", () => {
  const n = 40, r = lcg(9), values = (own) => Array.from({ length: n }, () => own * (0.5 + r()))
  // Other's highest member has as many decimals as the coloured series (3.00 beside 4.00), then more than any of them (0.312)
  for (const [highest, pad275, what] of [[3, '.00', 'unfolded, 0.004 has a third decimal'], [0.3, '.000', "the upper end of Other's own range has a third"]]) {
    const m = modelOf(spec('/s', [...[275, 120, 60, 30, 20, 9, 5, 4].map(values), ...[highest, 0.05, 0.004, 0.012].map(values)])), folded = m.fmt.column(m.reach), all = m.fmt.column(m.all)
    assert.deepEqual([m.coloured.length, m.other.length], [8, 4]); assert.deepEqual([folded(275), all(275)], [pad275, '.000'], what)
    const room = Math.max(...m.reach.map((x) => (m.fmt.value(x) + folded(x)).length)), at = new Set()
    for (const x of [...m.coloured.flatMap((s) => [...s.v]), ...m.band.hi]) { const words = m.fmt.value(x), pad = folded(x); assert.ok((words + pad).length <= room, `${words}${pad} is wider than ${room}`); at.add(glyphs(words, pad)) }
    assert.equal(at.size, 1, `points at ${[...at]} characters from the right`)
  }
})
