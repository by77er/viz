/* viz reference chart. Plain SVG, no library. Every colour, stroke and type size comes from classes in components.css;
   the script computes geometry only, at the pixel size of its region, and redraws when that size changes. The functions under
   "rules as functions" are the Chart README's rules as code, pure (no page), and tools/test/chart-rules.test.mjs checks them as properties.
   This module is the chart's one source. Nothing in it reads the page before vzChart is called. tools/build.mjs copies it into dist/ for
   applications (viz-chart.mjs, its types from chart.d.ts) and, with src/chart-demos.js, into the Chart preview and dist/viz-chart.js as one
   script for pages (tools/chart-script.mjs, which asks for one export statement, at the end). */
const MIN = 60000, H = 60 * MIN, D = 24 * H
const key = (labels) => Object.keys(labels).sort().map((k) => k + '=' + labels[k]).join(',')

// ---- rules as functions ----
/* Series colour (Chart README, "Series colour", the algorithm: what a person sees wins). A series is on screen when it is in the
   result and the view's filter does not hide it; hidden when the view's own filter hides it (a filter in the chart, or a label matcher
   a dashboard filter adds to the query); away when it is in neither (a query edited or narrowed, a pod gone). Hidden and away are the
   same to the colours: neither is on screen. The view's map records, for every series it has had on screen:
     slot   the slot it had the last time it was on screen (1 to 8), or 0 for Other;
     held   the number of the last step at which it was on screen holding that slot;
     was    where it was at the last step: 'screen', 'hidden' or 'away';
   and owner[1..8], the series each slot belongs to (null while no series ever had it: the slot is free). A slot is held when its owner
   is on screen; otherwise it is open. Each step (a result, or a change of the filter), numbered n:
     1. Series on screen now and at the last step keep their slot, or Other.
     2. Series that come on screen take back the slot they had if no series on screen owns it; when two want one slot, the one that
        held it more recently.
     3. Then every series on screen in Other (new, back without its slot, or there already), largest first (ties by key), takes an open
        slot while one is left: a free one first, else the one whose owner left the screen longest ago (ties: the lowest).
     4. Series on screen record n with their slot, or record Other.
   So the largest series on screen is never grey while a slot is open, whichever way the screen changed. Hidden and away series are
   never given a slot. Choosing legend rows changes what is drawn, not what is on screen. "Colour the eight largest" starts the map
   again from what is on screen. */
const newMap = () => ({ v: 8, n: 0, owner: [null, null, null, null, null, null, null, null, null], s: {} })
const slotOf = (map, k) => { const e = map.s[k]; return e && e.slot && map.owner[e.slot] === k ? e.slot : 0 }
const byRank = (a, b) => b.rank - a.rank || (a.key < b.key ? -1 : 1)
const SLOTS = [1, 2, 3, 4, 5, 6, 7, 8]
function assignSeries(map, series, opts = {}) {
  const n = ++map.n, S = map.s, O = map.owner, inResult = new Map(series.map((s) => [s.key, s]))
  const shown = opts.visible || (() => true), out = opts.filteredOut || (() => false)
  const where = (k) => (inResult.has(k) ? (shown(inResult.get(k)) ? 'screen' : 'hidden') : out(k) ? 'hidden' : 'away')
  const screen = series.filter((s) => where(s.key) === 'screen'), held = (i) => !!O[i] && where(O[i]) === 'screen'
  const take = (s, i) => { const e = S[s.key] || (S[s.key] = { slot: 0, held: 0, was: 'away' }); e.slot = i; O[i] = s.key }
  // 2. coming on screen: back into the slot it had, unless a series on screen owns it
  for (const s of screen.filter((x) => S[x.key] && S[x.key].was !== 'screen' && S[x.key].slot).sort((a, b) => S[b.key].held - S[a.key].held || (a.key < b.key ? -1 : 1))) {
    const i = S[s.key].slot; if (O[i] === s.key || !held(i)) take(s, i) }
  // 3. what a person sees wins: every series on screen in Other, largest first, takes an open slot while one is left
  const open = () => SLOTS.filter((i) => !held(i)).sort((a, b) => (O[a] ? S[O[a]].held : -1) - (O[b] ? S[O[b]].held : -1) || a - b)
  for (const s of screen.filter((x) => !slotOf(map, x.key)).sort(byRank)) { const slot = open()[0]; if (!slot) break; take(s, slot) }
  // 4.
  for (const [k, e] of Object.entries(S)) { e.was = where(k); if (e.was === 'screen') { if (e.slot && O[e.slot] === k) e.held = n; else e.slot = 0 } }
  return map
}
/* "Colour the eight largest": the map starts again from what is on screen: the eight largest take slots 1 to 8, the rest are in Other.
   Series hidden or away have no slot afterwards; they are placed by rule 3 when they come on screen. */
function recolour(map, m) { Object.assign(map, newMap()); assignSeries(map, [...m.listed].sort(byRank)); return map }
/* Legend names: labels every series shares are dropped (and stated once); the rest are ordered by how many distinct values they
   take, most first, so the part that tells series apart is read first. */
function distinguish(series) {
  const keys = [...new Set(series.flatMap((s) => Object.keys(s.labels)))], common = {}, counts = {}
  for (const k of keys) { const vals = new Set(series.map((s) => s.labels[k] ?? '')); counts[k] = vals.size; if (vals.size === 1 && series.length > 1) common[k] = series[0].labels[k] }
  const order = keys.filter((k) => !(k in common)).sort((a, b) => counts[b] - counts[a] || (a < b ? -1 : 1))
  return { common, order: order.length ? order : keys.filter((k) => k !== '__name__').slice(0, 1) }
}
/* Fitting a name: values arrive most distinguishing first. While too wide, drop the last value; with one left, cut it in the middle,
   keeping its start and end, never below 2…2. */
function fit(values, width, measure) {
  const v = values.map((x) => ({ full: String(x), keep: String(x).length })), text = () => v.map((x) => (x.keep >= x.full.length ? x.full : x.full.slice(0, Math.ceil(x.keep / 2)) + '…' + x.full.slice(x.full.length - Math.floor(x.keep / 2)))).join(' · ')
  for (let guard = 0; measure(text()) > width && guard < 400; guard++) { const long = v.reduce((a, b) => (b.keep > a.keep ? b : a)); if (v.length > 1) v.pop(); else if (long.keep <= 4) break; else long.keep-- }
  return text()
}
/* What the readout shows in `room` pixels. A value and its unit are whole or not there: what is left of a figure that was cut reads as
   another one ("11.0" of "11.0G"). Everything else gives way to them, in this order: of two series the second; the word before the name; a
   marker's words, which are whole or not there too: cut, they stand where a name stands and read as one; the name, down to nothing, since
   the ring on the line and the legend's rows name the series too; and the time, form by form (`times`, the longest first), which the
   legend's head has whole. `wide` measures each part in the face it is written in, and has the gap between two parts and the least room a
   name that is cut needs for a second series to stay. Returned: the time, the marker's words, and for each series the words before its
   figure, and the figure. */
function readoutOf({ times, mark, parts }, room, wide) {
  const of = (time, mark, shown) => { const w = [time && wide.time(time), mark && wide.words(mark), ...shown.map((p) => wide.words(p.words) + wide.figure(p.figure))].filter(Boolean); return w.reduce((a, b) => a + b, 0) + wide.gap * Math.max(0, w.length - 1) }
  const say = (p, name, word = '') => ({ words: word + (name && name + ' '), figure: p.figure }), named = (p) => p.word + ': '
  const cut = (text, width) => { const s = width > 0 ? fit([text], width, wide.words) : ''; return s && wide.words(s) <= width ? s : '' }
  if (parts.length > 1) { // the shorter name takes what it needs, at most half; the longer one has the rest
    const left = room - of(times[0], mark, parts.map((p) => say(p, '', named(p) + ' '))), needs = parts.map((p) => wide.words(p.name)), low = Math.min(...needs, left / 2), has = (need) => (need <= low ? low : left - low)
    if (needs.every((need) => has(need) >= Math.min(need, wide.least))) return { time: times[0], mark, parts: parts.map((p, i) => say(p, cut(p.name, has(needs[i])), named(p))) } }
  const first = parts[0], bare = first ? [say(first, '')] : [], time = [...times, ''].find((x) => of(x, '', bare) <= room)
  if (time === undefined) return { time: times.find((x) => of(x, '', []) <= room) ?? '', mark: '', parts: [] }
  const fits = (...shown) => of(time, mark, shown) <= room, plain = first && say(first, first.name), full = first && say(first, first.name, named(first))
  if (!first) return { time, mark: fits() ? mark : '', parts: [] }
  if (fits(full)) return { time, mark, parts: [full] }
  if (fits(plain)) return { time, mark, parts: [plain] }
  return { time, mark: '', parts: [say(first, cut(first.name, room - of(time, '', [say(first, '', ' ')])))] }
}
/* A value that can be drawn and compared: not a gap, not NaN, not infinite. A result may hold the others ("0 / 0", "1 / 0"): they are
   written as they came and not drawn. */
const isNumber = (x) => x != null && x - x === 0
/* The units the chart knows: the kind of each, how much of the kind's base one of it is, and the sizes the kind is shown in, smallest first.
   Bytes go up in binary steps, time in thousands; a ratio is shown in per cent. Any other unit is a kind of its own and keeps its name. */
const steps = (names, size, most) => ({ names, sizes: names.map((_, i) => size ** i), most })
const BYTES = steps(['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB'], 1024, 8193), PLAIN = { names: ['', 'M', 'G', 'T', 'P'], sizes: [1, 1e6, 1e9, 1e12, 1e15], most: 1e10 }
const KINDS = { B: { ...BYTES, binary: true }, 'B/s': { ...BYTES, names: BYTES.names.map((n) => n + '/s'), binary: true }, s: { names: ['ns', 'µs', 'ms', 's'], sizes: [1e-9, 1e-6, 1e-3, 1], most: 1e4 } }
const UNITS = { ms: ['s', 1e-3], us: ['s', 1e-6], ns: ['s', 1e-9], ratio: ['%', 100] }, kindOf = (unit) => UNITS[unit] ?? [unit, 1]
/* What the choice of a scale needs of a result: its unit; the typical value, which is the middle one of the series' last values by size (of
   an even number the lower one, so that more than half of the figures are at least 1 in the unit it chooses; zeros are left out, they read
   the same in every unit); the lowest and highest value; the threshold; and whether every value is a whole number. */
function factsOf(unit, lasts, lo, hi, threshold, whole) {
  const sizes = lasts.filter((x) => isNumber(x) && x !== 0).map(Math.abs).sort((a, b) => a - b)
  return { unit, typical: sizes.length ? sizes[(sizes.length - 1) >> 1] : 0, lo, hi, threshold: threshold ?? null, whole }
}
function scaleFacts(spec) {
  let lo = Infinity, hi = -Infinity, whole = true; const lasts = []
  for (const { values: v } of spec.series) { let last = null; for (let i = 0, len = v.length; i < len; i++) { const x = v[i]; if (x != null && x - x === 0) { last = x; if (x < lo) lo = x; if (x > hi) hi = x; if (whole && Math.floor(x) !== x) whole = false } } lasts.push(last) }
  return factsOf(spec.unit, lasts, lo > hi ? 0 : lo, lo > hi ? 0 : hi, spec.threshold?.value, whole)
}
const largestOf = (f) => Math.max(Math.abs(f.lo), Math.abs(f.hi), Math.abs(f.threshold ?? 0))
/* The scale the figures of a chart are written in, one for all of them. Bytes and time take the largest size in which the typical value is at
   least 1, and a larger one while the largest value would need a fifth digit on the axis (8,192 is the last power of two with four). Any
   other unit keeps its name; from a typical value of a million its figures carry M, G, T or P. `dec` is the most decimals a figure has:
   three, or, when the typical value is below 0.01, as many as give that value three significant digits. */
function scaleUnit(unit, typical, largest = typical) {
  const [kind, base] = kindOf(unit), { names, sizes, most, binary = false } = KINDS[kind] ?? PLAIN, known = kind in KINDS, t = typical * base, l = largest * base
  let i = 0; while (i < sizes.length - 1 && t >= sizes[i + 1]) i++; while (i < sizes.length - 1 && l >= most * sizes[i]) i++
  if (!known && l >= 1e18) i = 0 // too large for a letter: such figures have an exponent
  const v = t / sizes[i], dec = v > 0 && v < 0.01 ? Math.min(9, 2 - Math.floor(Math.log10(v))) : 3
  return { unit: known ? names[i] : kind, div: known ? sizes[i] / base : 1 / base, letter: known ? '' : names[i], binary, dec }
}
/* One scale for several results shown together, so that a figure and a height mean the same in each. Results of one kind (bytes, time, or the
   same name) get the smallest unit any of them needs; those that also name the same `axis` hold one span of values. One scale for each
   result, in the order given and in its own terms (a result in s beside one in ms). */
function shareScales(results) {
  const kind = (r) => kindOf(r.unit)[0], base = (r) => kindOf(r.unit)[1]
  return results.map((r) => {
    const same = results.filter((q) => kind(q) === kind(r)), sizes = same.map((q) => q.typical * base(q)).filter((x) => x > 0), k = base(r)
    const unit = scaleUnit(r.unit, (sizes.length ? Math.min(...sizes) : 0) / k, Math.max(...same.map((q) => largestOf(q) * base(q))) / k)
    if (r.axis == null) return { unit, axis: null }
    const held = same.filter((q) => q.axis === r.axis), marks = held.map((q) => (q.threshold == null ? null : q.threshold * base(q) / k)), set = marks.filter((x) => x != null)
    return { unit, axis: { lo: Math.min(...held.map((q) => q.lo * base(q) / k), ...set), hi: Math.max(...held.map((q) => q.hi * base(q) / k), ...set), threshold: marks.every((x) => x === marks[0]) ? marks[0] : null, whole: held.every((q) => q.whole) } }
  })
}
/* Value axis. It always holds zero, every drawn value and the threshold: from `from` (zero unless the panel starts it higher, never above
   the lowest value) or the lowest value if lower, to the highest value or the threshold. At most one interval per two `micro` lines of plot
   height and at most four. The step is the smallest round step (1, 2, 2.5 or 5 times a power of ten; powers of two for bytes; never below 1
   when every value is `whole`) whose ticks cover that span in that many intervals; with a threshold, the smallest such step that puts a tick
   on it, if one does. A step whose words are longer than `room` characters, which is what the gutter holds, is passed over while a larger one
   still leaves the values two fifths of the height. The ends are the ticks at or beyond the span; nothing is added for the threshold's
   label. Values are in the chart's display unit. */
function valueTicks({ lo = 0, hi = 0, threshold = null, plotH, lineH, binary = false, whole = false, from = 0, room = Infinity }) {
  const most = Math.max(1, Math.min(4, Math.floor(plotH / (2 * lineH)))), th = threshold ?? null
  let a = Math.min(from, lo, th ?? Infinity), b = Math.max(from, hi, th ?? -Infinity); if (from <= 0) { a = Math.min(a, 0); b = Math.max(b, 0) }
  a = Math.max(a, -8e307); b = Math.min(b, 8e307); if (!(b - a > 1e-300)) b = a + 1 // the largest number there is has no tick above it
  const steps = [], least = (log) => Math.floor(log((b - a) / most)) - 1
  if (binary) for (let p = least(Math.log2); steps.length < 6; p++) steps.push(2 ** p)
  else for (let p = least(Math.log10); steps.length < 16; p++) for (const k of [1, 2, 2.5, 5]) steps.push(+(k * 10 ** p).toPrecision(2))
  const axis = (step) => { const bottom = Math.floor(a / step + 1e-9) * step, top = Math.max(bottom + step, Math.ceil(b / step - 1e-9) * step), ticks = []
    for (let v = bottom; v <= top + step / 2; v += step) ticks.push(+v.toPrecision(12) || 0)
    return { bottom: +bottom.toPrecision(12) || 0, top: +top.toPrecision(12), step, ticks } }
  const intervals = (s) => Math.ceil(b / s - 1e-9) - Math.floor(a / s + 1e-9), can = steps.filter((s) => intervals(s) <= most && !(whole && s % 1)).sort((x, y) => x - y).map(axis)
  const short = (x) => { const words = tickFormat(x); return x.ticks.every((v) => words(v).length <= room) }, full = (x) => x.top - x.bottom <= 2.5 * (b - a)
  const fits = room < Infinity ? can.filter((x) => short(x) && full(x)) : can, from1 = fits.length ? fits : can
  // a tick on the threshold: a step it is a whole number of, and at least one (a step much larger than it divides nothing: R2's 2,147,483,648 GiB)
  return (th && from1.find((x) => Math.round(th / x.step) !== 0 && Math.abs(th / x.step - Math.round(th / x.step)) < 1e-9)) || from1[0] || axis(1)
}
/* Digits. One formatter for each number of decimals, made once for the page: constructing one is the costly part of formatting. A size below
   LIMITS[d] needs a decimal more than d to have three significant digits. */
const MINUS = '−', LIMITS = Array.from({ length: 10 }, (_, d) => Number('99.95e-' + d)), FORMATS = [], digits = (v, dec) => (FORMATS[dec] ??= new Intl.NumberFormat('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })).format(Math.abs(v))
const exponent = (v, dec) => v.toExponential(dec).replace('e+', 'e').replace('-', MINUS), POWERS = { '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15 }
/* The words on the value axis. Every tick but zero has exactly the decimals the step needs (a 2.5 step prints 2.5 and 5.0). From 10,000 all of them
   carry one letter: k, M, G, T or P; from 1,000 when a tick is below zero, whose sign takes a place. Steps that need more than three
   decimals, and values too large for the letters, are written with an exponent ("5e−4"), as a query's answer is: a letter for the small
   ones would be m, which reads as a million. */
function tickFormat({ bottom, top, step }) {
  const size = Math.max(Math.abs(bottom), Math.abs(top)), [letter, per] = Object.entries(POWERS).filter(([l, p]) => p === 1 || size >= (l === 'k' && bottom >= 0 ? 10 * p : p)).pop()
  let dec = 0; for (let x = step / per; dec < 4 && (Math.round(x) === 0 || Math.abs(x - Math.round(x)) > 1e-9 * x); x *= 10) dec++
  if (dec > 3 || size >= 1e18) return (v) => (v === 0 ? '0' : (v < 0 ? MINUS : '') + exponent(+Math.abs(v).toPrecision(6)))
  return (v) => (v === 0 ? '0' : (v < 0 ? MINUS : '') + digits(v / per, dec) + letter)
}
/* The figures of a legend, a readout, a table or a text: three significant digits, and at most the scale's `dec` decimals. Whole numbers above
   999 keep every digit ("41,231"): a letter would be a second scale in the column, except the one the scale itself gives to all. A result of
   `whole` numbers, not rescaled, has no decimals. In per cent, from 99 to 100, two decimals, or three where two would say 100: the
   difference between 99.95% and 99.99% is the one people ask for. What is not zero but too small for the decimals says so ("< 0.001",
   "> −0.001"), and so does what is just under 100% ("> 99.999"); from 1e15 on a figure has an exponent ("1.80e308"). NaN and the infinities
   are written as they are; a gap is ''.
     value(raw)     the words;
     dec(raw)       how many decimals they have;
     column(raws)   for a column of figures: what each lacks after its point (".00"), which the column holds free after it (`data-pad`), so
                    that the points stand under each other; what is no number has no point and stands at the column's edge, under its head;
     reach(lo, hi, tiny, under)  values whose words are the widest of all from `lo` to `hi` that are zero or at least `tiny` in size, by which
                    a column's width is known before any of them is shown; `under` is the largest below 100%, where that matters. */
function figureFormat(scale, whole = false) {
  const per = scale.div * POWERS[scale.letter], cap = scale.dec, plain = whole && per === 1, low = 0.5 * 10 ** -cap, percent = scale.unit === '%'
  const dec = (raw) => {
    if (!isNumber(raw) || raw === 0 || plain) return 0
    const a = Math.abs(raw / per); if (a < low) return cap
    if (a >= 1e15) return 0
    if (percent && a >= 99 && a < 100) return a < 99.995 ? 2 : 3
    let d = 0; while (d < cap && a < LIMITS[d]) d++; return d }
  const value = (raw) => {
    if (raw == null) return ''
    if (!isNumber(raw)) return raw !== raw ? 'NaN' : (raw < 0 ? MINUS : '+') + 'Inf'
    const v = raw / per, a = Math.abs(v), minus = v < 0 ? MINUS : ''
    if (a > 0 && a < low && !plain) return (v < 0 ? '> ' : '< ') + minus + digits(10 ** -cap, cap) + scale.letter
    if (a >= 1e15) return minus + exponent(a, 2) + scale.letter
    if (percent && a >= 99.9995 && a < 100) return (v < 0 ? '< ' : '> ') + minus + '99.999'
    return minus + digits(v, dec(raw)) + (raw === 0 ? '' : scale.letter) }
  const column = (raws) => { let most = 0; for (const raw of raws) most = Math.max(most, dec(raw)); const all = most ? '.' + '0'.repeat(most) : ''; return (raw) => (!isNumber(raw) ? '' : all.slice(dec(raw) && dec(raw) + 1) + (raw !== 0 ? '' : scale.letter)) }
  const reach = (lo, hi, tiny, under = hi) => [lo, hi, under, ...(tiny < Infinity ? [...(hi > 0 ? [tiny] : []), ...(lo < 0 ? [-tiny] : [])] : [])]
  return { value, dec, column, reach }
}
// a range of Other's figures, lowest to highest; one figure when both ends read the same ("< 0.001", not "< 0.001 to < 0.001")
const span = (f, lo, hi) => { const a = f(lo), b = f(hi); return a === b ? a : a + ' to ' + b }
/* A figure with its unit after it: a space between, none before % and none before a bare period ("7/h"). What is no number has no unit. */
const quantity = (figure, unit) => (figure === '' || !unit || /Inf$|^NaN$/.test(figure) ? figure : unit === '%' || unit[0] === '/' ? figure + unit : figure + ' ' + unit)
/* A series over the window [from, to): its values as they are drawn, in which null is a gap, and its figures. The chart takes either form of
   a series' values (design/DECISIONS.md D76): an array, in which null is a gap, or a Float64Array, in which NaN is one. A typed series with
   no gap in the window is held as a view of it, without a copy; everything after this reads one form, and draws the same for both. The chart
   never writes to what it is given.
     v               what is drawn. A value that is no number to draw (infinite; NaN in an array) is a gap here, and in `odd` by its step;
     last, min, max  as they came: an infinite one is "+Inf", and the last may be NaN;
     lo, hi          the lowest and highest drawn value; `tiny` the smallest by size that is not zero: by it a column keeps room for decimals;
     whole           every one of its values is a whole number.
   The loops are plain indexed loops: a result of 200 series is 144,000 values, read here once (reviews/chart-speed). A typed window with a
   number to draw at every step, the usual case, is read by a loop that only ever meets numbers (allNumbers): it takes a third of the time. */
function windowOf(series, from, to, atEnd) {
  const typed = ArrayBuffer.isView(series.values), src = typed ? series.values.subarray(from, to) : series.values.slice(from, to), len = src.length
  const all = typed && len ? allNumbers(src) : null
  let lo = Infinity, hi = -Infinity, last = null, whole = true, clean = true
  if (all) { lo = all.lo; hi = all.hi; whole = all.whole; last = src[len - 1] } else for (let i = 0; i < len; i++) { const x = src[i]; if (x != null && x - x === 0) { last = x; if (x < lo) lo = x; if (x > hi) hi = x; if (whole && Math.floor(x) !== x) whole = false } else if (x !== null) clean = false }
  let v = src, odd = null, min = lo, max = hi
  if (!clean) { v = new Array(len); last = null
    for (let i = 0; i < len; i++) { const x = src[i]; if (x == null || (typed && x !== x)) { if (x !== undefined || i in src) v[i] = null; continue } last = x
      if (x - x === 0) { v[i] = x; continue } v[i] = null; (odd ??= new Map()).set(i, x); if (x < min) min = x; if (x > max) max = x } }
  if (atEnd && series.last !== undefined) last = series.last
  let tiny = lo > 0 ? lo : hi < 0 ? -hi : Infinity
  if (tiny === Infinity) for (let i = 0; i < len; i++) { const x = v[i]; if (x != null && x !== 0) { const a = x < 0 ? -x : x; if (a < tiny) tiny = a } }
  const none = lo > hi, nothing = min > max
  return { v, odd, last, min: nothing ? null : min, max: nothing ? null : max, lo: none ? null : lo, hi: none ? null : hi, tiny, whole }
}
/* The lowest and highest of a typed window and whether all are whole numbers; null when one of them is no number to draw. */
function allNumbers(src) {
  let lo = Infinity, hi = -Infinity, whole = true
  for (let i = 0, len = src.length; i < len; i++) { const x = src[i]; if (x - x !== 0) return null; if (x < lo) lo = x; if (x > hi) hi = x; if (whole && Math.floor(x) !== x) whole = false }
  return { lo, hi, whole }
}
/* A series' value at a step as it came: also one that is not drawn. */
const valueAt = (s, i) => s.v[i] ?? s.odd?.get(i) ?? null
/* A band widened to hold a series' drawn values. A function of its own, with the one loop: called once for each member of Other, it is
   compiled after a few of them, which a loop inside the model is not. */
function widen(lo, hi, v) { for (let i = 0, len = Math.min(lo.length, v.length); i < len; i++) { const x = v[i]; if (x != null) { if (x < lo[i]) lo[i] = x; if (x > hi[i]) hi[i] = x } } }
/* The model of a result as drawn: every series in it with its figures over the window, the slots, what the legend lists (the result less
   what the view's filter hides), the Other band, the scale and the words for figures. Pure: the page and the tests both call it. */
function chartModel(spec, map, view) {
  const i0 = Math.round((view.t0 - spec.t0) / spec.step), i1 = Math.round((view.t1 - spec.t0) / spec.step), n = i1 - i0 + 1
  const result = spec.series.map((s) => { const w = windowOf(s, i0, i1 + 1, i1 >= s.values.length - 1); return { labels: s.labels, key: key(s.labels), ...w, rank: w.hi ?? -Infinity } })
  assignSeries(map, result, { visible: view.filter, filteredOut: view.filteredOut })
  for (const s of result) s.slot = slotOf(map, s.key)
  const listed = view.filter ? result.filter(view.filter) : result
  const coloured = listed.filter((s) => s.slot).sort((a, b) => a.slot - b.slot), other = listed.filter((s) => !s.slot).sort(byRank)
  // the band: the lowest and highest folded value at each step, gathered series by series (each series' values lie together in memory)
  const bn = Math.max(0, n), bl = new Float64Array(bn).fill(Infinity), bh = new Float64Array(bn).fill(-Infinity)
  for (const s of other) widen(bl, bh, s.v)
  const band = { lo: [], hi: [] }, top = { lo: Infinity, tiny: Infinity }
  for (let i = 0; i < n; i++) { const x = bh[i]; band.lo.push(bl[i] === Infinity ? null : bl[i]); if (x === -Infinity) { band.hi.push(null); continue } band.hi.push(x); if (x < top.lo) top.lo = x; const a = x < 0 ? -x : x; if (a > 0 && a < top.tiny) top.tiny = a }
  const smallest = coloured.length ? Math.min(...coloured.map((s) => s.rank)) : null, larger = smallest == null ? [] : other.filter((s) => s.rank > smallest)
  // where the slots not drawn are: owned by a series the filter hides, or by one not in this result
  const onScreen = new Set(listed.map((s) => s.key)), inResult = new Set(result.map((s) => s.key)), out = view.filteredOut || (() => false)
  let hidden = 0, absent = 0; for (const k of map.owner) if (k && !onScreen.has(k)) { if (inResult.has(k) || out(k)) hidden++; else absent++ }
  // the scale: the page's when it chose one for several charts, else from what the legend lists
  const lo = Math.min(...listed.map((s) => s.lo ?? Infinity)), hi = Math.max(...listed.map((s) => s.hi ?? -Infinity)), none = lo > hi, whole = listed.every((s) => s.whole)
  const facts = factsOf(spec.unit, listed.map((s) => s.last), none ? 0 : lo, none ? 0 : hi, spec.threshold?.value, whole), unit = spec.scale?.unit ?? scaleUnit(spec.unit, facts.typical, largestOf(facts)), fmt = figureFormat(unit, whole)
  // The values whose figures are the widest a column can show at any step: `all` with a row for each member of Other, `reach` with Other
  // folded, whose range is lined up by its upper end
  const full = 100 * unit.div; let under = hi; if (unit.unit === '%' && hi >= full && lo < full) { under = lo; for (const { v } of listed) for (let i = 0, len = v.length; i < len; i++) { const x = v[i]; if (x != null && x < full && x > under) under = x } }
  const odd = listed.flatMap((s) => (s.odd || !isNumber(s.last) ? [s.last, s.min, s.max, ...(s.odd?.values() ?? [])] : [])), reachOf = (rows, low, tiny) => [...fmt.reach(Math.min(low, ...rows.map((s) => s.lo ?? Infinity), facts.hi), facts.hi, Math.min(tiny, ...rows.map((s) => s.tiny)), none ? 0 : under), ...odd]
  const all = reachOf(listed, Infinity, Infinity), reach = other.length ? reachOf(coloured, top.lo, top.tiny) : all
  return { i0, n, t0: view.t0, t1: view.t1, result, listed, series: listed, coloured, other, band, larger, hiddenColoured: hidden, absentColoured: absent, names: distinguish(listed), facts, unit, fmt, reach, all, byKey: new Map(result.map((s) => [s.key, s])) }
}
/* What is drawn: the coloured series not switched off in the legend, the members of Other picked out (at most three, in ink), and the band. */
function drawnSet(m, st) {
  const shown = (s) => !st.picked?.size || st.picked.has(s.key)
  return { lines: m.coloured.filter(shown), picked: (st.pickOrder || []).map((k) => m.byKey.get(k)).filter((s) => s && m.other.includes(s)), band: m.other.length > 0 && (!st.picked?.size || st.picked.has('other')) }
}
/* The legend note about Other: one sentence, counted over the series the legend lists, so it never names a colour that is not drawn. */
function otherNote(m) {
  if (!m.other.length) return null
  // Nothing coloured on screen while Other has members cannot happen (rule 3 gives every open slot to the screen); said if it ever does
  if (!m.coloured.length) { const a = m.absentColoured
    return { kind: 'none-coloured', text: `No series is coloured: ${a ? `the ${a === 1 ? 'one' : a} coloured ${a === 1 ? 'is' : 'are'} not in this result` : 'none has a slot'}` } }
  if (m.larger.length) { const k = m.larger.length; return { kind: 'larger', count: k, text: `${k} in Other ${k === 1 ? 'is' : 'are'} now larger than a coloured series` } }
  return { kind: 'by-size', coloured: m.coloured.length, other: m.other.length, text: `${m.coloured.length} coloured by size; ${m.other.length} in Other` }
}
/* What the action rows under Other offer: more of Other (or fewer), and "Colour the eight largest" only when pressing it would change a
   colour, that is, when one of the eight largest series on screen is not coloured (v9: the lead's decision on the v8 review's m3; every
   response is meaningful, and at load the eight largest are already coloured). The eight largest are ranked as the recolour ranks them. */
function legendActions(m) { if (!m.other.length) return []; return [...m.listed].sort(byRank).slice(0, 8).some((s) => !s.slot) ? ['more', 'recolour'] : ['more'] }
/* Facts over every drawn series, members of Other included: the highest at a point (the readout), the series past the threshold at the end of
   the range and only earlier in it (the text form; past is above it, or below it when the threshold is a lower one), the highest member of
   Other, and the note. One computation for the readout, the legend and the text form, so they cannot disagree. */
function chartFacts(m, vis, spec) {
  const seen = new Set(), drawn = [...vis.lines, ...vis.picked, ...(vis.band ? m.other : [])].filter((s) => !seen.has(s.key) && seen.add(s.key))
  const th = spec.threshold?.value, side = spec.threshold?.below ? -1 : 1, far = (s) => (side > 0 ? s.max : s.min), past = (x) => x != null && (x - th) * side > 0
  return { drawn, highestAt: (i) => drawn.reduce((a, s) => { const x = valueAt(s, i); return x == null || x !== x || (a && !(x > valueAt(a, i))) ? a : s }, null),
    threshold: th == null ? null : { atEnd: drawn.filter((s) => past(s.last)).sort((a, b) => (b.last - a.last) * side), earlier: drawn.filter((s) => past(far(s)) && !past(s.last)).sort((a, b) => (far(b) - far(a)) * side), far },
    otherHighest: vis.band && m.other.length ? m.other.reduce((a, s) => ((s.max ?? -Infinity) > (a.max ?? -Infinity) ? s : a)) : null, note: otherNote(m) }
}
const seriesName = (m, s) => (s.slot ? '' : 'Other, ') + m.names.order.map((k) => s.labels[k]).filter((x) => x != null && x !== '').join(' · ')
const TSTEPS = [MIN, 5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, H, 2 * H, 3 * H, 6 * H, 12 * H, D, 2 * D, 7 * D]
const two = (n) => String(n).padStart(2, '0'), DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/* Times. The data's times are instants (epoch milliseconds), and a chart writes all of them in one zone: 'UTC' (the default), 'local' (the
   device's) or a function from an instant to its offset, in minutes east of UTC. An instant is moved by its zone's offset at that instant
   and read with the UTC getters, so a range across a clock change is written right on both sides of it. `now` (a function, or null) is
   what the words about a day are measured against: with it, a range of clock times that does not end today says its day. A range of a day or
   more is `long`: the same clock time comes twice in it, so its times have their dates. No comma stands between a date and a time: what is
   written here can be typed into a time field. */
const isLong = (a, b) => b - a >= D
function clockOf(zone, now = null) {
  const offset = typeof zone === 'function' ? (t) => zone(t) * MIN : zone === 'local' ? (t) => -new Date(t).getTimezoneOffset() * MIN : () => 0
  const at = (t) => new Date(t + offset(t)), clock = (t, seconds) => { const d = at(t); return two(d.getUTCHours()) + ':' + two(d.getUTCMinutes()) + (seconds ? ':' + two(d.getUTCSeconds()) : '') }
  const date = (t) => at(t).getUTCDate() + ' ' + MONTHS[at(t).getUTCMonth()], stamp = (t, long, seconds) => (long ? date(t) + ' ' : '') + clock(t, seconds)
  const year = (t) => at(t).getUTCFullYear(), sameDay = (a, b) => date(a) === date(b) && year(a) === year(b)
  const zoneAt = (t) => { const east = Math.round(offset(t) / MIN), size = Math.abs(east); return 'UTC' + (east ? (east < 0 ? MINUS : '+') + Math.floor(size / 60) + (size % 60 ? ':' + two(size % 60) : '') : '') }
  return { clock, stamp, midnight: (t) => clock(t) === '00:00', day: (t) => DAYS[at(t).getUTCDay()] + ' ' + at(t).getUTCDate(),
    /* A range: with both dates when it ends on another day than it starts; else as clock times, after their day when that is not today. A
       date in another year than `now` names it. */
    range(a, b) { const dated = (t) => date(t) + (!now || year(t) === year(now()) ? '' : ' ' + year(t)) + ' ' + clock(t)
      return sameDay(a, b) ? (!now || sameDay(b, now()) ? clock(a) : dated(a)) + ' to ' + clock(b) : dated(a) + ' to ' + dated(b) },
    /* The zone of a range: "UTC", "UTC−9:30", and both of its offsets when the clock changes in it. */
    zone(a, b) { const first = zoneAt(a), last = zoneAt(b); return first === last ? last : first + ', then ' + last },
    /* The instants in [a, b) at which the zone's clock stands at a whole number of `step`s. After a clock change a step counted from `a`
       may land beside one (six hours after 00:00 it is 07:00, or 05:00) and is moved onto it; a time the change skipped has no tick. */
    ticks(a, b, step) {
      const out = [], base = offset(a), moved = (t) => t + base - offset(t), on = (t) => (t + offset(t)) % step === 0
      for (let t = a - (a + base) % step; t < b || moved(t) < b; t += step) { const at = on(t) ? t : moved(t); if (at >= a && at < b && on(at)) out.push(at) }
      return out } }
}
const UTC = clockOf('UTC')
/* A duration, largest unit first: "15 s", "1 min 30 s", "2 h". */
const durationWords = (ms) => { let left = Math.round(ms), out = ''; for (const [unit, size] of [['d', D], ['h', H], ['min', MIN], ['s', 1000], ['ms', 1]]) { const n = Math.floor(left / size); if (n) { out += ' ' + n + ' ' + unit; left -= n * size } } return out.trim() }
/* What a step of the data holds: "every 6 min, max", and with no aggregate, a value read at each step, "one value every 15 s". */
const stepWords = (spec) => (spec.agg ? `every ${durationWords(spec.step)}, ${spec.agg}` : `one value every ${durationWords(spec.step)}`)
/* A word with the chart's unit after it, "Last, ms"; a result with no unit leaves no empty place for one. */
const inUnit = (word, unit) => (unit ? word + ', ' + unit : word)
/* A legend row's accessible name: the words the row shows, so that a person who speaks what they see is understood, then what they stand
   for (its every label; what Other is), unless that holds the words already. */
const rowName = (row) => (row.other ? `Other ${row.other} series, as one band` : row.shown === '' || row.full.includes(row.shown) ? row.full : row.shown + ': ' + row.full)
/* The text form: the same facts in sentences, from the same model and facts as the picture (Chart README, "Text form"). */
function textLines(m, vis, facts, spec, o) {
  const times = o.clock ?? UTC, unit = m.unit.unit, fmt = (v) => quantity(m.fmt.value(v), unit), long = isLong(m.t0, m.t1), when = (t) => times.stamp(t, long), end = when(m.t1), list = (a, v) => (a.length ? a.map((s) => `${seriesName(m, s)} (${fmt(v(s))})`).join('; ') : 'none')
  const drawnN = facts.drawn.length, chosen = vis.lines.length < m.coloured.length || !vis.band && m.other.length
  const lines = [`${inUnit(o.title, unit)}, ${times.range(m.t0, m.t1)} ${times.zone(m.t0, m.t1)}, ${stepWords(spec)}. ${m.listed.length} series${m.other.length ? `, ${m.coloured.length} drawn separately and ${m.other.length} as one band` : ''}${chosen ? `; ${drawnN} drawn, as chosen in the legend` : ''}.`]
  if (spec.partial) lines.push(spec.partial)
  if (o.error) lines.unshift(`The latest query failed: ${o.error}. What follows is the previous query's result, which is not drawn.`)
  const common = Object.entries(m.names.common).filter(([k]) => k !== '__name__').map(([k, v]) => k + '="' + v + '"').join(', ')
  if (common && m.listed.length > 1) lines.push(`All series: ${common}.`)
  // a series' figures, and what of it is not drawn; one without a number has no lowest and highest
  const figures = (s) => { const gaps = s.v.reduce((n, p) => n + (p == null), 0) - (s.odd?.size ?? 0)
    if (s.last == null) return 'no data in this range'
    if (s.min == null) return `last ${fmt(s.last)}, no number in this range`
    return `last ${fmt(s.last)}, lowest ${fmt(s.min)}, highest ${fmt(s.max)}${s.odd ? `; ${[...new Set([...s.odd.values()].map((x) => m.fmt.value(x)))].join(' and ')} is not drawn` : ''}${gaps > 0 ? '; no data for part of the range' : ''}` }
  for (const s of vis.lines) lines.push(`${seriesName(m, s)}: ${figures(s)}.`)
  vis.picked.forEach((s, i) => lines.push(`${seriesName(m, s)}, picked out in ink, ${['solid', 'dashed', 'dotted'][i]}: ${figures(s)}.`))
  if (vis.band && m.other.length) { const lasts = m.other.map((s) => s.last).filter((p) => p != null && p === p), top = facts.otherHighest
    lines.push(`Other, ${m.other.length} series as one band: last ${lasts.length ? quantity(span(m.fmt.value, Math.min(...lasts), Math.max(...lasts)), unit) : 'no data'}${top.max == null ? '' : `; the highest, ${seriesName(m, { ...top, slot: 1 })}, reached ${fmt(top.max)}`}.`) }
  if (facts.note) lines.push(facts.note.text + '.')
  if (facts.threshold) { const side = spec.threshold.below ? 'Below' : 'Above'; lines.push(`${spec.threshold.label}. ${side} it at ${end}: ${list(facts.threshold.atEnd, (s) => s.last)}. ${side} it earlier in the range but not at ${end}: ${list(facts.threshold.earlier, facts.threshold.far)}.`) }
  for (const s of spec.spans || []) lines.push(`${s.label}: ${when(s.from)} to ${when(s.to)}.`)
  for (const k of spec.markers || []) lines.push(`${k.agent && !/^Agent:/.test(k.label) ? 'Agent: ' : ''}${k.label}.`)
  return lines
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
/* The text of a path, written as bytes: positions in whole tenths of a pixel, the first of a stroke absolute and each after it as a step from
   the one before. Of the ways that were compared (reviews/chart-v10/tools/paths.mjs) this is the quickest to write and the shortest to
   read: a result of many series is thousands of points, and joining strings was the larger part of drawing them. One writer for the page:
   a path is written from `pathStart` to `pathText` with nothing between. */
let bytes = new Uint8Array(1 << 14), used = 0, fromX = 0, fromY = 0, inStroke = false; const utf8 = new TextDecoder()
const pathRoom = () => { if (used + 32 > bytes.length) { const more = new Uint8Array(bytes.length * 2); more.set(bytes); bytes = more } }
function putTenths(t) {
  if (t < 0) { bytes[used++] = 45; t = -t }
  const whole = (t / 10) | 0, tenth = t - whole * 10
  if (whole > 9999) { for (const c of String(whole)) bytes[used++] = c.charCodeAt(0) }
  else { if (whole > 999) bytes[used++] = 48 + ((whole / 1000) | 0); if (whole > 99) bytes[used++] = 48 + (((whole / 100) | 0) % 10); if (whole > 9) bytes[used++] = 48 + (((whole / 10) | 0) % 10); if (whole || !tenth) bytes[used++] = 48 + (whole % 10) }
  if (tenth) { bytes[used++] = 46; bytes[used++] = 48 + tenth }
}
/* A height in whole tenths. A series that is hidden has its line too, on the axis of those that are shown, and can lie far outside it: past two
   million pixels its place is held, because the digits of a place are counted in 32 bits. */
const FAR = 2e7, tenths = (px) => Math.max(-FAR, Math.min(FAR, Math.round(px * 10)))
const pathStart = () => { used = 0; inStroke = false }
const pathMove = (x, y) => { pathRoom(); bytes[used++] = 77; putTenths(x); bytes[used++] = 32; putTenths(y); fromX = x; fromY = y; inStroke = false }
const pathTo = (x, y) => { pathRoom(); bytes[used++] = inStroke ? 32 : 108; putTenths(x - fromX); bytes[used++] = 32; putTenths(y - fromY); fromX = x; fromY = y; inStroke = true }
const pathClose = () => { bytes[used++] = 90; inStroke = false }
const pathText = () => utf8.decode(bytes.subarray(0, used))
const PATTERNS = ['solid', 'dash', 'dot'] // a member of Other picked out: ink, in this pattern, in the order picked; at most three at once
/* The colour map of each view, kept in the tab's session, so a reload keeps colours. A chart whose view is null keeps its map to itself. */
const STORE = 'vz-series8:', maps = {}
const keptMap = (id) => { if (maps[id]) return maps[id]; try { const m = JSON.parse(sessionStorage.getItem(STORE + id)); return m && m.v === 8 ? m : null } catch { return null } }
const loadMap = (id) => (maps[id] = keptMap(id) ?? newMap())
const saveMap = (id) => { try { sessionStorage.setItem(STORE + id, JSON.stringify(maps[id])) } catch {} }
/* A draw's map is written when the page has nothing else to do, or when the page is left or hidden, whichever comes first: the frame that
   shows a result does not wait for it. Until then it is read from memory (keptMap). */
const unsaved = new Set(), saveAll = () => { for (const id of unsaved) saveMap(id); unsaved.clear() }
let watched = false
function saveSoon(id) {
  if (!watched) { watched = true; addEventListener('pagehide', saveAll); document.addEventListener('visibilitychange', () => { if (document.hidden) saveAll() }) }
  const first = !unsaved.size; unsaved.add(id)
  if (document.hidden) saveAll(); else if (first) typeof requestIdleCallback === 'function' ? requestIdleCallback(saveAll, { timeout: 1000 }) : setTimeout(saveAll, 200)
}
/* The colours a view starts with, for an application that knows them before the view's chart is drawn (a dashboard gives a service one colour
   in every panel): `slots` holds pairs of a series' key (seriesKey) and its slot, 1 to 8. From the first draw on the view follows the
   algorithm above, as if those series had just left the screen. */
function startColours(id, slots) { const map = (maps[id] = newMap()); for (const [k, slot] of slots) { map.owner[slot] = k; map.s[k] = { slot, held: 0, was: 'away' } } saveMap(id) }
/* The colours of one view given to another as they are now, when a chart is drawn under a new name. */
function copyColours(from, to) { const map = keptMap(from); if (map) { maps[to] = JSON.parse(JSON.stringify(map)); saveMap(to) } }

/* Draws `spec` in `root`, a `.vz-chart`, and returns the chart: what it draws can be replaced, asked for and taken away (chart.d.ts has the
   whole interface, and what each option means). */
function vzChart(root, spec, options = {}) {
  const view = options.view !== undefined ? options.view : root.dataset.view || 'view', small = root.dataset.size === 'sm'
  const times = clockOf(options.zone, options.now), { clock, day, stamp } = times, nameOf = options.rowName ?? rowName
  const own = view == null ? newMap() : null, colours = () => own ?? loadMap(view), keep = () => own || saveSoon(view)
  root.innerHTML = '<svg class="vz-plot" tabindex="0" role="group" aria-roledescription="chart"></svg><div class="vz-chart-foot"><div class="vz-readout" aria-hidden="true"></div><span class="vz-sr" role="status"></span><div class="vz-controls" data-size="sm"><button class="vz-button" data-size="sm" data-zoom="in">Zoom in</button><button class="vz-button" data-size="sm" data-zoom="out">Zoom out</button></div></div><div class="vz-table-wrap"><table class="vz-table vz-legend-table" role="table"><thead></thead><tbody></tbody></table></div><div class="vz-legend-note"></div><div class="vz-probe" aria-hidden="true"><span data-text="micro">0</span><span data-text="small">0</span><span data-text="strong">0</span><span data-text="label">0</span><span class="vz-num">0</span><span class="vz-qty">0</span><b class="vz-qty">0</b></div>'
  const svg = root.querySelector('svg'), readout = root.querySelector('.vz-readout'), live = root.querySelector('.vz-sr'), thead = root.querySelector('thead'), tbody = root.querySelector('tbody'), note = root.querySelector('.vz-legend-note'), legendWrap = root.querySelector('.vz-table-wrap'), table = tbody.parentElement, probe = root.querySelector('.vz-probe')
  let full = null, version = 0
  const st = { t0: 0, t1: 0, filter: null, filterId: 0, picked: new Set(), pickOrder: [], cursor: null, py: null, sort: { col: 'rank', dir: -1 }, open: 0, brush: null, focusRow: 0, emph: null, error: null }
  const ctx = document.createElement('canvas').getContext('2d')
  /* Text widths. A canvas gives the letters' width and the page's own spacing is added, so that a text is as wide here as on the page also
     for a person who spaces letters and words out (WCAG 1.4.12). Kept for each kind of text: one map for each, so a look-up builds no key
     (the legend asks for every series' name on every draw). */
  const widths = new Map(), measure = (text, kind) => { let kept = widths.get(kind.id); if (!kept) widths.set(kind.id, (kept = new Map())); let w = kept.get(text)
    if (w == null) { ctx.font = kind.font; w = ctx.measureText(text).width + kind.letter * text.length + (kind.word ? kind.word * (text.split(' ').length - 1) : 0); kept.set(text, w) } return w }
  const written = { cols: null, head: null, rows: null, note: null } // the markup each part of the legend was last written from (legend())
  let g = null, cache = null, lastW = 0, lastH = 0, textW = 0, tok = null, liveTimer = 0, cursorWas = null; const sizes = { legendW: 0, readW: 0 }
  /* Every token the drawing reads, read once per draw. The spaces are read here too, not on each use: a read of a computed style in the
     crosshair's handler, after it has written the readout, made the browser restyle the page on every move (7 ms a move at 4x CPU). The kinds
     of text are read from the probe, which holds one character of each: there every size is in pixels, whatever unit the token is in and
     whatever a person's own style sheet makes of it. */
  const tokens = () => { if (tok) return tok; const cs = getComputedStyle(root), n = (p) => parseFloat(cs.getPropertyValue(p)) || 0
    const kind = (el) => { const c = getComputedStyle(el), px = (v) => parseFloat(v) || 0, font = `${c.fontWeight} ${c.fontSize} ${c.fontFamily}`, letter = px(c.letterSpacing), word = px(c.wordSpacing); return { id: font + '|' + letter + '|' + word, font, letter, word, lh: px(c.lineHeight) } }
    const space = Object.fromEntries(['half', 1, 2, 3, 4, 6, 8, 12].map((k) => [k, n('--space-' + k)])), [micro, small, strong, label, data, figure, time] = [...probe.children].map(kind)
    return (tok = { axis: n('--axis'), gutter: n('--label-gutter'), stroke: n('--stroke'), strip: n('--strip'), sp: (k) => space[k], micro, small, strong, label, data, figure, time }) }
  function setSpec(next) { spec = next; const n = spec.series.length ? spec.series[0].values.length : 1; full = { t0: spec.t0, t1: spec.t0 + (n - 1) * spec.step }; st.t0 = full.t0; st.t1 = full.t1; st.cursor = null; version++ }
  setSpec(spec)

  /* The model of what is drawn. It depends on the data, the range and the filter only; a toggle, a sort, the crosshair and emphasis reuse it. */
  function model() {
    const k = version + '|' + st.t0 + '|' + st.t1 + '|' + st.filterId; if (cache && cache.k === k) return cache.m
    const m = chartModel(spec, colours(), { t0: st.t0, t1: st.t1, filter: st.filter }); keep()
    cache = { k, m }; return m
  }
  const visibleSet = (m) => drawnSet(m, st)
  const pickedOther = (m) => drawnSet(m, st).picked
  /* What the axis must hold: every drawn line, picked member and the band, and the threshold. An axis given from outside, which the page's other
     charts hold too, is added to it while the chart shows its whole result; one that shows a part of it, by a zoom or by chosen rows, fits
     its axis to that part. */
  function dataRange(m, vis) { let lo = 0, hi = 0; const take = (p) => { if (p != null) { if (p < lo) lo = p; if (p > hi) hi = p } }
    for (const s of [...vis.lines, ...vis.picked]) { take(s.lo); take(s.hi) } if (vis.band) { m.band.lo.forEach(take); m.band.hi.forEach(take) }
    const held = st.picked.size || st.t0 !== full.t0 || st.t1 !== full.t1 ? null : spec.scale?.axis; if (held) { take(held.lo); take(held.hi) }
    return { lo, hi, threshold: (held ? held.threshold : spec.threshold?.value) ?? null, whole: held ? held.whole : m.facts.whole } }

  /* Layout of the plot for a set of visible series: axis, direct labels, x and y. */
  function layout(m, vis) {
    const t = tokens(), W = lastW, HT = lastH, L = t.axis, T = t.strip, B = t.sp(4) + t.sp(1), plotH = HT - T - B, div = m.unit.div, r = dataRange(m, vis)
    const ax = valueTicks({ lo: r.lo / div, hi: r.hi / div, threshold: r.threshold == null ? null : r.threshold / div, plotH, lineH: t.micro.lh, binary: m.unit.binary, whole: r.whole && div === 1, room: Math.floor((L - t.sp(2)) / measure('0', t.micro) + 0.01) }), y = (v) => T + plotH * (ax.top - v / div) / (ax.top - ax.bottom)
    // Direct labels: two or more series, 640px of chart or more, not a small chart, every coloured line reaching the right edge, every label within two label heights of its own line end.
    let labels = null; const lineH = t.small.lh
    if (W >= 640 && !small && vis.lines.length >= 2 && !vis.picked.length) {
      const ends = vis.lines.filter((s) => s.v[m.n - 1] != null).map((s) => ({ s, want: y(s.v[m.n - 1]), at: 0 })).sort((a, b) => a.want - b.want)
      if (ends.length === vis.lines.length && ends.length * lineH <= plotH) {
        const lo = T + lineH / 2 - t.sp('half'), hi = T + plotH
        ends.forEach((e, i) => { e.at = Math.max(e.want, i ? ends[i - 1].at + lineH : lo) })
        for (let i = ends.length - 1; i >= 0; i--) ends[i].at = Math.min(ends[i].at, i === ends.length - 1 ? hi : ends[i + 1].at - lineH)
        if (ends.every((e) => Math.abs(e.at - e.want) <= 2 * lineH)) labels = ends
      }
    }
    const R = labels ? t.gutter : t.sp(2), plotW = W - L - R, x = (i) => L + plotW * i / Math.max(1, m.n - 1), xt = (tm) => L + plotW * (tm - st.t0) / (st.t1 - st.t0)
    return { m, vis, L, T, B, R, plotW, plotH, x, xt, y, ax, labels, tick: tickFormat(ax), long: isLong(st.t0, st.t1), seconds: spec.step % MIN !== 0 || spec.t0 % MIN !== 0, sig: ax.top + '|' + ax.bottom + '|' + ax.step + '|' + !!labels }
  }
  /* The plot's lines. Positions are whole tenths of a pixel: every series of a draw shares its x (`xTenths`, made once a draw). A step with no
     element at all (a sparse array) is skipped without lifting the pen; a value with a gap on both sides is a dot, since a line of one
     point draws nothing. A path's text is not in the markup of the plot: `paths` collects it and `drawPlot` gives each to its element,
     which spares the page's parser the longest attributes there are. */
  const xTenths = (gg) => { if (!gg.xs) { const n = gg.m.n, xs = (gg.xs = new Int32Array(n)); for (let i = 0; i < n; i++) xs[i] = Math.round(gg.x(i) * 10) } return gg.xs }
  const line = (v, xs, y) => { let dots = '', pen = false; pathStart()
    for (let i = 0, len = v.length; i < len; i++) { const p = v[i]; if (p == null) { if (p === undefined && !(i in v)) continue; pen = false; continue }
      const px = xs[i], py = tenths(y(p)); if (v[i - 1] == null && v[i + 1] == null) dots += `<circle cx="${px / 10}" cy="${py / 10}" r="2"/>`
      if (pen) pathTo(px, py); else pathMove(px, py); pen = true }
    return { d: pathText(), dots } }
  let paths = []
  const lineMarkup = (s, ds, pattern, xs, y, hidden) => { const { d, dots } = line(s.v, xs, y); paths.push(d); return `<g class="vz-series-g" data-key="${esc(s.key)}"${hidden ? ' display="none"' : ''}><path class="vz-line" data-series="${ds}"${pattern ? ` data-pattern="${pattern}"` : ''}/>${dots ? `<g class="vz-dot" data-series="${ds}">${dots}</g>` : ''}</g>` }
  const patternOf = (k) => PATTERNS[pickedOther(cache.m).map((s) => s.key).indexOf(k)]

  /* The plot: every layer rebuilt. Called when the geometry, the range, the data or the value axis changes; a toggle that keeps the axis does not call it. */
  function drawPlot(gg) {
    const t = tokens(), { m, vis, L, T, plotW, plotH, xt, y, ax, tick, long } = gg, xs = xTenths(gg), word = T - t.sp(3); paths = []; let o = '<g aria-hidden="true">' // the axes' words are one group, not read out figure by figure: the chart's name says its range and unit
    for (const v of ax.ticks) o += `<line class="${v === 0 ? 'vz-baseline' : 'vz-gridline'}" x1="${L}" x2="${L + plotW}" y1="${y(v * m.unit.div)}" y2="${y(v * m.unit.div)}"/><text x="${L - t.sp(2)}" y="${y(v * m.unit.div) + 4}" text-anchor="end">${tick(v)}</text>`
    // the unit: over the tick numbers when it fits the axis gutter, else from the chart's left edge into the strip, never off the page
    const uw = measure(m.unit.unit, t.micro), ufits = uw <= L - t.sp(2)
    o += `<text class="vz-axis-unit" x="${ufits ? L - t.sp(2) : 0}" y="${word}" text-anchor="${ufits ? 'end' : 'start'}">${esc(m.unit.unit)}</text>`
    const range = st.t1 - st.t0, tstep = TSTEPS.find((s) => plotW / (range / s) >= (long ? 56 : 64)) || 7 * D, tl = (tm) => (long && times.midnight(tm) ? day(tm) : clock(tm)), ty = T + plotH + t.sp(4)
    // a time between the ends has its tick where its words keep a gap to the first and the last time's, by what each of them measures: less
    // than ticks 64px apart leave, so an axis that begins at a round time does not begin with a hole
    const wide = (words) => measure(words, t.micro), from = L + wide(stamp(st.t0, long)) + t.sp(2), to = L + plotW - wide(stamp(st.t1, long)) - t.sp(2)
    o += `<text x="${L}" y="${ty}">${stamp(st.t0, long)}</text><text x="${L + plotW}" y="${ty}" text-anchor="end">${stamp(st.t1, long)}</text>`
    for (const tm of times.ticks(st.t0, st.t1, tstep)) { const px = xt(tm), half = wide(tl(tm)) / 2; if (px - half < from || px + half > to) continue; o += `<line class="vz-gridline" x1="${px}" x2="${px}" y1="${T + plotH}" y2="${T + plotH + t.sp(1)}"/><text x="${px}" y="${ty}" text-anchor="middle">${tl(tm)}</text>` }
    o += '</g>'; for (const s of spec.spans || []) { const a = Math.max(L, xt(s.from)), b = Math.min(L + plotW, xt(s.to)); if (b < L || a > L + plotW) continue; const w = Math.max(t.stroke, b - a)
      o += `<rect class="vz-span" x="${a}" y="${T}" width="${w}" height="${plotH}"/><line class="vz-span-edge" x1="${a}" x2="${a}" y1="${T}" y2="${T + plotH}"/><line class="vz-span-edge" x1="${a + w}" x2="${a + w}" y1="${T}" y2="${T + plotH}"/>` }
    if (st.brush) o += `<rect class="vz-brush" x="${Math.min(st.brush.a, st.brush.b)}" y="${T}" width="${Math.abs(st.brush.b - st.brush.a)}" height="${plotH}"/>`
    // Other: one band from the lowest to the highest folded series at each step, under the lines
    o += `<g data-layer="band"${vis.band ? '' : ' display="none"'}>` + bandMarkup(gg) + '</g>'
    // lines: every coloured series (hidden ones with display none, so a toggle only flips it), last slot first so slot 1 is on top; picked members of Other in ink with their pattern
    o += '<g data-layer="lines">' + [...m.coloured].reverse().map((s) => lineMarkup(s, s.slot, null, xs, y, !vis.lines.includes(s))).join('') + vis.picked.map((s) => lineMarkup(s, 'picked', patternOf(s.key), xs, y, false)).join('') + '</g>'
    // markers: a hairline with its word above the plot; words that would collide are dropped (the readout names a marker under the crosshair)
    // a marker an agent placed says "Agent:" and carries the agent's rule before its word
    let lastEnd = -1e9, words = ''; for (const k of [...(spec.markers || [])].sort((a, b) => a.t - b.t)) { const px = xt(k.t); if (px < L || px > L + plotW) continue; const label = k.agent && !/^Agent:/.test(k.label) ? 'Agent: ' + k.label : k.label, pad = k.agent ? t.sp(2) : 0, w = measure(label, t.micro) + pad, left = px + 3 + w <= L + plotW ? px + 3 : Math.max(L, px - 3 - w), ty = word
      o += `<line class="vz-marker" x1="${px}" x2="${px}" y1="${T - t.sp(1)}" y2="${T + plotH}"/>`; if (left > lastEnd + t.sp(2)) { words += (k.agent ? `<line class="vz-agent-rule" x1="${left + 1}" x2="${left + 1}" y1="${ty - t.micro.lh + 4}" y2="${ty + 3}"/>` : '') + `<text x="${left + pad}" y="${ty}">${esc(label)}</text>`; lastEnd = left + w } }
    // the threshold's words sit on its line, above it; when that would put them in the strip (a threshold at the top tick), under it
    if (spec.threshold) { const ty2 = y(spec.threshold.value), above = ty2 - t.sp(1) - t.micro.lh + 4 >= T; o += `<line class="vz-threshold" x1="${L}" x2="${L + plotW}" y1="${ty2}" y2="${ty2}"/>`; words += `<text class="vz-on-plot" x="${L + t.sp(1)}" y="${above ? ty2 - t.sp(1) : ty2 + t.sp(1) + t.micro.lh - 4}">${esc(spec.threshold.label)}</text>` }
    // an interval's words start at its span; when they are too long for the room they end at the plot's edge, and if that would put them over time before the span they
    // take a second line, and only when two lines do not hold them are they cut to the first word
    for (const s of spec.spans || []) { const a = Math.max(L, xt(s.from)), end = L + plotW; if (a > end || xt(s.to) < L) continue
      const wide = (words) => measure(words, t.micro), room = end - a - 2 * t.sp(1), [first, ...rest] = s.label.split(' '), over = wide(s.label) > room + t.sp(1)
      let lines = [s.label]; if (over && end - t.sp(1) - wide(s.label) < a) { lines = [first]; for (const part of rest) { const more = lines.at(-1) + ' ' + part; if (wide(more) <= room) lines[lines.length - 1] = more; else lines.push(part) } if (lines.length > 2 || lines.some((line) => wide(line) > room)) lines = [first] }
      lines.forEach((line, i) => { const right = a + t.sp(1) + wide(line) > end; words += `<text class="vz-on-plot" x="${right ? end - t.sp(1) : a + t.sp(1)}" y="${T + t.sp(3) + i * t.micro.lh}" text-anchor="${right ? 'end' : 'start'}">${esc(line)}</text>` }) }
    o += words + '<g data-layer="labels" aria-hidden="true">' + labelMarkup(gg) + '</g><g class="vz-cursor"></g>'
    svg.setAttribute('viewBox', `0 0 ${lastW} ${lastH}`); svg.innerHTML = o; svg.querySelectorAll('path').forEach((el, i) => el.setAttribute('d', paths[i])); paths = []
    if (st.emph) emphasise(st.emph)
  }
  function bandMarkup(gg) { const { m, y } = gg, { lo, hi } = m.band; if (!m.other.length) return ''
    const xs = xTenths(gg), at = (p) => tenths(y(p)); pathStart()
    for (let i = 0, start = -1; i <= m.n; i++) { if (i < m.n && hi[i] != null) { if (start < 0) start = i } else if (start >= 0) { pathMove(xs[start], at(hi[start])); for (let k = start + 1; k < i; k++) pathTo(xs[k], at(hi[k])); for (let k = i - 1; k >= start; k--) pathTo(xs[k], at(lo[k])); pathClose(); start = -1 } }
    paths.push(pathText(), line(hi, xs, y).d, line(lo, xs, y).d)
    return '<path class="vz-other-band"/><path class="vz-other-edge"/><path class="vz-other-edge"/>' }
  function labelMarkup(gg) { if (!gg.labels) return ''; const t = tokens(), x1 = gg.L + gg.plotW, room = gg.R - t.sp(4) - t.sp(1); let o = ''
    for (const e of gg.labels) { const text = fit([gg.m.names.order.map((k) => e.s.labels[k] ?? '')[0]], room, (s) => measure(s, t.small))
      o += `<polyline class="vz-leader" points="${x1 + 2},${e.want.toFixed(1)} ${x1 + t.sp(2)},${e.at.toFixed(1)} ${x1 + t.sp(3)},${e.at.toFixed(1)}"/><text class="vz-direct" x="${x1 + t.sp(4)}" y="${(e.at + 4).toFixed(1)}">${esc(text)}</text>` }
    return o }

  /* Full draw: geometry, data, range or filter changed. */
  function draw() {
    const W = svg.clientWidth, HT = svg.clientHeight; if (!W) return; lastW = W; lastH = HT; textW = probe.offsetWidth; tok = null; sizes.legendW = legendWrap.clientWidth || W; sizes.readW = readout.clientWidth || W // every size is read before anything is written
    if (failure && failure.of !== st.error) { failure.el.remove(); failure = null } root.removeAttribute('data-error'); legendWrap.inert = false
    if (st.error) st.cursor = null
    const m = model(); g = layout(m, visibleSet(m)); drawPlot(g); legend(true); legendState(); cursor(); describe()
    if (st.error) showError()
    const r = root.closest('.vz-panel')?.querySelector('[data-range]'); if (r) r.textContent = times.range(st.t0, st.t1)
    root.querySelector('[data-zoom="out"]').disabled = st.t0 <= full.t0 && st.t1 >= full.t1; root.querySelector('[data-zoom="in"]').disabled = m.n <= 4
    textForm(); tell()
  }
  /* What the chart did, told to whoever asked: the instant under the crosshair, the range shown (null: the whole result) and the series
     chosen in the legend, each only when it is another than the last one told. */
  const told = { cursor: null, range: null, chosen: '' }
  function tell() {
    const at = st.cursor == null ? null : spec.t0 + (g.m.i0 + st.cursor) * spec.step, whole = st.t0 === full.t0 && st.t1 === full.t1, range = whole ? null : st.t0 + ' ' + st.t1, chosen = st.pickOrder.join('\n')
    if (at !== told.cursor) { told.cursor = at; options.onCursor?.(at) }
    if (range !== told.range) { told.range = range; options.onRange?.(whole ? null : { from: st.t0, to: st.t1 }) }
    if (chosen !== told.chosen) { told.chosen = chosen; options.onChoose?.([...st.pickOrder]) }
  }

  /* A toggle changes only what it changes: the rows' attributes and which paths are displayed. The value axis and the direct labels are
     recomputed from numbers already held; the plot is redrawn only if either changed. Names are never re-fitted, the model and the Other
     band are never rebuilt. */
  function toggle(k) {
    const m = model()
    if (st.picked.has(k)) { st.picked.delete(k); st.pickOrder = st.pickOrder.filter((q) => q !== k) }
    else { const s = m.byKey.get(k); if (s && !s.slot && pickedOther(m).length >= 3) return false; st.picked.add(k); st.pickOrder.push(k) }
    const vis = visibleSet(m), next = layout(m, vis); next.nameKeys = g.nameKeys; next.pads = g.pads // the legend is not rebuilt: its fitted names and columns carry over
    if (next.sig !== g.sig || vis.picked.length || g.vis.picked.length) { g = next; drawPlot(g) }
    else { g = next
      const show = (el, on) => (on ? el.removeAttribute('display') : el.setAttribute('display', 'none'))
      for (const el of svg.querySelectorAll('[data-layer="lines"] > g')) { const s = m.byKey.get(el.dataset.key); if (s && s.slot) show(el, vis.lines.includes(s)) }
      show(svg.querySelector('[data-layer="band"]'), vis.band)
      svg.querySelector('[data-layer="labels"]').innerHTML = labelMarkup(g) }
    legendState(); cursor(); describe(); textForm(); tell(); return true
  }

  /* Emphasis: a legend row under the pointer, focused, or held by a finger brings its line forward; every other line drops to a
     series-other hairline until it is let go. Nothing is laid out again. */
  function emphasise(k) {
    st.emph = k; const lines = svg.querySelector('[data-layer="lines"]'); if (!lines) return
    svg.querySelectorAll('[data-emph-on]').forEach((e) => e.removeAttribute('data-emph-on'))
    if (k == null) { svg.removeAttribute('data-emph'); for (const s of [...g.m.coloured].reverse()) { const el = lines.querySelector(`:scope > g[data-key="${CSS.escape(s.key)}"]`); if (el) lines.appendChild(el) } for (const el of [...lines.querySelectorAll(':scope > g')].filter((e) => !g.m.byKey.get(e.dataset.key)?.slot)) lines.appendChild(el); return }
    svg.setAttribute('data-emph', k === 'other' ? 'other' : 'series')
    const el = k === 'other' ? null : lines.querySelector(`:scope > g[data-key="${CSS.escape(k)}"]`); if (el) { el.setAttribute('data-emph-on', ''); lines.appendChild(el) }
  }

  /* Order of the legend's rows by one of its columns; a series without a number there comes last from the highest. */
  const size = (x) => (x == null || x !== x ? -Infinity : x), order = (by, dir) => (by === 'rank' ? (a, b) => a.slot - b.slot : by === 'name' ? (a, b) => (a.key < b.key ? -1 : 1) * dir : (a, b) => { const x = size(a[by]), y = size(b[by]); return x === y ? 0 : (x < y ? -1 : 1) * dir })
  const timeAt = (i, seconds = g.seconds) => stamp(spec.t0 + (g.m.i0 + i) * spec.step, g.long, seconds)
  const atHead = (when) => inUnit(when == null ? 'Last' : 'At ' + when, g.m.unit.unit), numCell = (raw, pad, words = g.m.fmt.value(raw)) => ({ words, pad: words && pad(raw) })
  /* Other's cell: the lowest and highest of its members' figures, as one range; what follows the point is lined up at its right end. */
  const figureIn = (td, { words, pad }) => { if (td.textContent !== words) td.textContent = words; if ((td.dataset.pad ?? '') !== pad) pad ? (td.dataset.pad = pad) : delete td.dataset.pad }
  const otherEnds = (values) => { const v = values.filter((p) => p != null && p === p); return v.length ? [Math.min(...v), Math.max(...v)] : null }
  const otherCell = (values, pad) => { const ends = otherEnds(values); return ends ? numCell(ends[1], pad, span(g.m.fmt.value, ...ends)) : { words: '', pad: '' } }
  /* The head of the names: which labels they show, and under a crosshair, where the figures are of another time, by what the rows are ordered. */
  const nameHead = (byLast) => (g.nameKeys.length && g.m.names.order.length > 1 ? 'Series (' + g.nameKeys.join(' · ') + ')' : 'Series') + (byLast ? ', by last value' : '')
  function legend(reuse) { // reuse: a draw (a new result, a new range) may keep what is already written; a sort or Show more writes afresh
    const t = tokens(), m = g.m, fmt = m.fmt
    const legendW = sizes.legendW, narrow = legendW < 640, beside = t.sp(2) * 3 + t.sp(3) // what stands beside a name in its cell: the cell's padding, the swatch and the gap after it
    const cols = [['name', 'Series', 0], ['last', 'Last', 1], ['min', 'Min', 2], ['max', 'Max', 2]].filter((c) => !(narrow && c[2] === 2))
    // What each column holds free after a figure, so that decimal points are in line. Last can show any figure of the window (the crosshair),
    // so it and its width are made for the widest of them, and moving the crosshair never moves a column; Min and Max are what they are.
    const reach = st.open ? m.all : m.reach, shown = (c) => [...(st.open ? m.listed : m.coloured).map((s) => s[c]), otherEnds(m.other.map((s) => s[c]))?.[1]]
    const pads = (g.pads = { last: fmt.column(reach), min: fmt.column(shown('min')), max: fmt.column(shown('max')) })
    const cellW = ({ words, pad }) => measure(words + pad, t.data), wide = (raws, c) => Math.max(0, ...raws.map((raw) => cellW(numCell(raw, pads[c]))))
    // Other's Last moves between the lowest and highest of its figures: as wide as two of the widest it can show, or one when all read the same
    const otherLast = () => { const ends = [Math.min(...m.other.map((s) => s.min ?? Infinity)), Math.max(...m.other.map((s) => s.max ?? -Infinity))]; if (ends[0] > ends[1]) return 0
      const can = [...ends, ...m.all.filter((x) => x > ends[0] && x < ends[1])]; return new Set(can.map(fmt.value)).size === 1 ? 0 : Math.max(...can.map((x) => measure(fmt.value(x), t.data))) + measure(' to ', t.data) + wide(can, 'last') }
    const widest = (c) => Math.max(c === 'last' ? wide(reach, c) : wide(m.coloured.map((s) => s[c]), c), !m.other.length ? 0 : c === 'last' ? otherLast() : cellW(otherCell(m.other.map((s) => s[c]), pads[c])))
    const headW = (c, label) => measure(c === 'last' ? atHead(timeAt(m.n - 1)) : label, t.label) + t.sp(4)
    // On a draw the legend is written part by part, and a part only when its markup differs from what was last written there: a new
    // result of the same series changes the figures, not the rows, and every element written again is parsed, styled and laid out again
    // (the table's layout was most of the browser's work after a draw). The DOM is the same as writing every part afresh. With focus in
    // the legend, and for a sort or Show more (whose handlers do not restate the rows' state), every part is written afresh, as before,
    // so neither what is shown nor where focus goes changes (design-system/reviews/chart-speed, C5).
    const afresh = !reuse || !written.cols || legendWrap.contains(document.activeElement)
    const colsHtml = '<colgroup>' + cols.map(([c, label]) => (c === 'name' ? '<col>' : `<col style="width:${Math.ceil(Math.max(widest(c), headW(c, label)) + t.sp(4))}px">`)).join('') + '</colgroup>', headHtml = '<tr role="row">' + cols.map(([c, label, pr]) => `<th role="columnheader" class="vz-label${c === 'name' ? '' : ' vz-right'}"${pr === 2 ? ' data-priority="2"' : ''} data-col="${c}"><button class="vz-sort" data-col="${c}">${esc(c === 'last' ? atHead() : label)}</button></th>`).join('') + '</tr>'
    if (afresh || colsHtml !== written.cols) { table.querySelector('colgroup')?.remove(); thead.insertAdjacentHTML('beforebegin', colsHtml); written.cols = colsHtml }
    if (afresh || headHtml !== written.head) { thead.innerHTML = headHtml; written.head = headHtml }
    const numW = cols.slice(1).reduce((w, [c, label]) => w + Math.ceil(Math.max(widest(c), headW(c, label)) + t.sp(4)), 0), nameW = Math.max(t.sp(12), legendW - numW - beside)
    // every row shows the same labels: the most that fit on all of them. Measured in the weight of a chosen row, the wider one.
    const widestName = (k) => { const keys = m.names.order.slice(0, k); return m.listed.reduce((w, s) => Math.max(w, measure(keys.map((q) => s.labels[q] ?? '').join(' · '), t.strong)), 0) }
    let shownKeys = m.names.order.length, longest = widestName(shownKeys); while (shownKeys > 1 && longest > nameW) longest = widestName(--shownKeys)
    g.nameKeys = m.names.order.slice(0, shownKeys)
    const shownName = (s) => fit(g.nameKeys.map((k) => s.labels[k] ?? ''), nameW, (q) => measure(q, t.strong)), fullName = (s) => Object.entries(s.labels).map(([k, v]) => k + '="' + v + '"').join(', ')
    const cells = (of) => ['last', ...(narrow ? [] : ['min', 'max'])].map(of)
    const cellHtml = ({ words, pad }, j) => `<td role="cell" class="vz-num vz-right" ${j ? 'data-priority="2"' : 'data-c="last"'}${pad ? ` data-pad="${pad}"` : ''}>${words}</td>`
    const row = (s, ds) => { const shown = shownName(s), whole = fullName(s); return [`<tr role="row" data-key="${esc(s.key)}" title="${esc(whole)}"><td role="cell"><button class="vz-series" tabindex="-1" aria-pressed="false" aria-label="${esc(nameOf({ shown, full: whole, labels: s.labels }))}"><span class="vz-swatch" data-series="${ds}"></span><span class="vz-series-name">${esc(shown)}</span></button></td>`, cells((c) => numCell(s[c], pads[c]))] }
    const by = st.sort.col, cmp = order(by, st.sort.dir)
    // a row is [the markup of its first cell, its figures]: a figure that changed is written alone, into the cell that is there
    const rows = [...m.coloured].sort(cmp).map((s) => row(s, s.slot))
    const actions = !m.other.length ? [] : [st.open < m.other.length ? ['more', `Show ${Math.min(20, m.other.length - st.open)} more of Other`] : ['less', `Hide the ${m.other.length} in Other`], ...(legendActions(m).includes('recolour') ? [['recolour', 'Colour the eight largest']] : [])]
    // The table is as wide as its names and figures, so that a value stands beside its name; its head, Other's row and its buttons fit it too.
    const head = nameHead(st.sort.col === 'last'), names = Math.max(Math.min(nameW, longest) + t.sp(12), measure(head, t.label) + t.sp(8), m.other.length ? measure(`Other ${m.other.length} series`, t.strong) + t.sp(12) : 0)
    const tableW = `min(100%, ${Math.ceil(Math.max(names + numW, ...actions.map(([, words]) => measure(words, t.small) + t.sp(12))))}px)`; if (table.style.width !== tableW) table.style.width = tableW
    if (m.other.length) { rows.push([`<tr role="row" data-key="other" title="${m.other.length} series drawn as one band, lowest to highest"><td role="cell"><button class="vz-series" tabindex="-1" aria-pressed="false" aria-label="${esc(nameOf({ shown: 'Other', full: '', other: m.other.length }))}"><span class="vz-swatch" data-series="other"></span><span class="vz-series-name">Other</span> <span class="vz-series-rest">${m.other.length} series</span></button></td>`, cells((c) => otherCell(m.other.map((s) => s[c]), pads[c]))])
      rows.push(...[...m.other].sort(by === 'rank' ? byRank : cmp).slice(0, st.open).map((s) => row(s, 'other')))
      // the legend's last rows: what can be done with Other, one action to a row, each a legend row tall, so nothing wraps and the rows
      // the legend draws are the rows it reserves, at every width (v9: two actions in one row wrapped at 320 px, 44 px past the reservation)
      rows.push(...actions.map(([what, words]) => [`<tr role="row" class="vz-legend-actions"><td role="cell" colspan="${cols.length}"><div class="vz-controls" data-size="sm"><button class="vz-button" data-size="sm" data-${what}>${words}</button></div></td>`, []])) }
    const html = ([lead, cs]) => lead + cs.map(cellHtml).join('') + '</tr>', was = written.rows
    if (afresh || !was || was.length !== rows.length || tbody.rows.length !== rows.length) tbody.innerHTML = rows.map(html).join('')
    else rows.forEach((r, i) => { const p = was[i]; if (p[0] === r[0] && p[1].length === r[1].length) r[1].forEach((c, j) => { if (c.words !== p[1][j].words || c.pad !== p[1][j].pad) figureIn(tbody.rows[i].cells[j + 1], c) }); else if (html(p) !== html(r)) tbody.rows[i].outerHTML = html(r) })
    written.rows = rows
    // the note: one line per fact, each cut to fit, so the reserved height holds at any width
    const common = Object.entries(m.names.common).filter(([k]) => k !== '__name__').map(([k, v]) => k + '="' + v + '"').join(', ')
    const lines = [], other = otherNote(m)
    if (common && m.series.length > 1) lines.push(['All series: ', common])
    if (other) lines.push([other.text, ''])
    const noteHtml = lines.map(([a, b]) => `<p title="${esc(a + b)}">${esc(a)}${b ? `<span class="vz-qty">${esc(fit([b], Math.max(t.sp(12), legendW - measure(a, t.small)), (q) => measure(q, t.data)))}</span>` : ''}</p>`).join('')
    if (afresh || noteHtml !== written.note) { note.innerHTML = noteHtml; written.note = noteHtml }
    note.hidden = !lines.length
    // The reservation is what the legend draws: its rows (every series row, Other's row, the members shown and one row per action) and its
    // note lines, set on the chart whenever the legend is drawn. So a chart this script draws reserves exactly what it draws, at every width
    // and pointer, before and after it is skipped off screen (content-visibility: auto), and keeps the last result's height while the next
    // one waits. Set only when it changes: the property is inherited, and a change restyles the chart (v9; the v8 review's B1).
    for (const [p, v] of [['--legend-rows', tbody.rows.length], ['--legend-notes', lines.length]]) if (root.style.getPropertyValue(p) !== String(v)) root.style.setProperty(p, v)
  }
  /* Row state only: chosen, off, pressed, the order statement in the head, the sort triangle. Cheap; a toggle calls this. */
  function legendState() {
    const m = g.m, picked = st.picked.size, full3 = pickedOther(m).length >= 3
    for (const tr of tbody.rows) { const k = tr.dataset.key; if (!k) continue; const on = st.picked.has(k), b = tr.querySelector('.vz-series')
      on ? tr.setAttribute('aria-selected', 'true') : tr.removeAttribute('aria-selected'); picked && !on ? tr.setAttribute('data-off', '') : tr.removeAttribute('data-off'); b.setAttribute('aria-pressed', on)
      const s = m.byKey.get(k), sw = tr.querySelector('.vz-swatch')
      if (s && !s.slot) { sw.dataset.series = on ? 'picked' : 'other'; on ? sw.setAttribute('data-pattern', patternOf(k)) : sw.removeAttribute('data-pattern'); b.setAttribute('aria-disabled', String(!on && full3)) } }
    const rows = [...tbody.querySelectorAll('.vz-series')]; rows.forEach((r, i) => (r.tabIndex = i === Math.min(st.focusRow, rows.length - 1) ? 0 : -1))
    for (const th of thead.querySelectorAll('th')) { const c = th.dataset.col, sorted = st.sort.col === c && !(c === 'last' && st.cursor != null); sorted ? th.setAttribute('aria-sort', st.sort.dir > 0 ? 'ascending' : 'descending') : th.removeAttribute('aria-sort') }
    const first = thead.querySelector('[data-col="name"] .vz-sort'); if (first) first.textContent = nameHead(st.cursor != null && st.sort.col === 'last')
  }
  const panelTitle = () => root.closest('.vz-panel')?.querySelector('.vz-panel-title')?.textContent ?? 'Chart'
  function describe() { const m = g.m; svg.setAttribute('aria-label', `${inUnit(panelTitle(), m.unit.unit)}, ${times.range(st.t0, st.t1)}. ${m.series.length} series${m.other.length ? ', ' + m.coloured.length + ' drawn separately and ' + m.other.length + ' as one band' : ''}${st.picked.size ? ', ' + st.picked.size + ' chosen' : ''}. Left and right arrows read values; plus and minus zoom.${spec.partial ? ' The result may be incomplete.' : ''}`) }

  /* The crosshair moves without redrawing the chart: one SVG group, the readout and the legend's figure column change; nothing is laid out again.
     The readout names the series nearest the pointer (pointer or finger) and the highest drawn series (chartFacts: every drawn series, the
     members of Other included); with the keyboard, the highest. A marker under the crosshair is named. */
  function cursor(fromKey) {
    const c = svg.querySelector('.vz-cursor'); if (!c || !g) return
    const m = g.m, t = tokens(), i = st.cursor, when = i == null ? null : timeAt(i), words = (v) => quantity(m.fmt.value(v), m.unit.unit)
    const th = thead.querySelector('[data-col="last"] .vz-sort'); if (th) th.textContent = atHead(when)
    const at = (s) => (i == null ? s.last : valueAt(s, i))
    for (const tr of tbody.rows) { const td = tr.querySelector('[data-c="last"]'); if (!td) continue; const s = m.byKey.get(tr.dataset.key); figureIn(td, s ? numCell(at(s), g.pads.last) : otherCell(m.other.map(at), g.pads.last)) }
    if ((st.cursor == null) !== cursorWas) { cursorWas = st.cursor == null; legendState() }
    if (st.cursor == null) { c.innerHTML = ''; readout.innerHTML = ''; return }
    const px = g.x(i), facts = chartFacts(m, g.vis, spec), drawn = facts.drawn.filter((s) => s.v[i] != null), top = facts.highestAt(i)
    const near = st.py == null || fromKey ? null : drawn.reduce((a, s) => (!a || Math.abs(g.y(s.v[i]) - st.py) < Math.abs(g.y(a.v[i]) - st.py) ? s : a), null)
    let o = `<line class="vz-crosshair" x1="${px}" x2="${px}" y1="${g.T}" y2="${g.T + g.plotH}"/>`
    for (const s of [...g.vis.lines, ...g.vis.picked]) if (s.v[i] != null) o += `<circle class="vz-dot" data-series="${s.slot || 'picked'}" cx="${px}" cy="${g.y(s.v[i])}" r="3"/>`
    const named = near || top; if (named && named.v[i] != null) o += `<circle class="vz-dot-named" cx="${px}" cy="${g.y(named.v[i])}" r="5"/>`
    c.innerHTML = o
    const mk = (spec.markers || []).find((k) => Math.abs(k.t - (spec.t0 + (m.i0 + i) * spec.step)) <= spec.step / 2)
    const who = (s) => (s.slot || g.vis.picked.includes(s) ? '' : 'Other, ') + (s.labels[g.m.names.order[0]] ?? '')
    const parts = []; if (near) parts.push(['nearest', near]); if (top && (!near || top !== near) && (lastW >= 640 || !near)) parts.push(['highest', top])
    const forms = [...new Set([when, timeAt(i, false), clock(spec.t0 + (m.i0 + i) * spec.step)])] // the time whole, without its seconds, without its date
    const shown = readoutOf({ times: forms, mark: mk ? mk.label : '', parts: parts.map(([word, s]) => ({ word, name: who(s), figure: words(valueAt(s, i)) })) }, sizes.readW,
      { time: (q) => measure(q, t.time), words: (q) => measure(q, t.small), figure: (q) => measure(q, t.figure), gap: t.sp(3), least: t.sp(12) })
    readout.innerHTML = (shown.time && `<b class="vz-qty">${shown.time}</b>`) + (shown.mark && `<span>${esc(shown.mark)}</span>`) + shown.parts.map((p) => `<span>${esc(p.words)}<span class="vz-qty">${esc(p.figure)}</span></span>`).join('')
    // announced from the keyboard at once, from a pointer only after it rests 500 ms
    const say = () => { live.textContent = when + (mk ? ', ' + mk.label : '') + parts.map(([w, s]) => `, ${w} ${who(s)} ${words(valueAt(s, i))}`).join('') }
    clearTimeout(liveTimer); if (fromKey) say(); else liveTimer = setTimeout(say, 500)
  }
  const formEl = () => { const f = options.textForm ?? root.dataset.textForm; return typeof f === 'string' ? document.getElementById(f) : f } // looked up at each draw: the page may show it later than the chart
  function textForm() {
    const el = formEl(); if (!el) return
    const lines = textLines(g.m, g.vis, chartFacts(g.m, g.vis, spec), spec, { title: panelTitle(), clock: times, error: st.error && st.error.title })
    el.innerHTML = '<ul>' + lines.map((l) => `<li>${esc(l)}</li>`).join('') + '</ul>'
  }
  /* An error after a result was drawn. The message lies over the plot, at its height (the plot stays laid out under it, hidden, so nothing
     moves and the next result draws at once). The legend keeps the previous result's names and figures, which is what "Showing the previous
     query" and the age in the head describe; it is inert, because there is no plot for its rows to change, and its swatches are hollow,
     because no line is drawn for them. The words are the chart's (title, text and the action's button) or, with `host`, an element of the
     caller's that holds its own; it stays in place while the error is the same, so a redraw does not take the focus from a button in it. */
  let failure = null
  function showError() {
    root.setAttribute('data-error', ''); legendWrap.inert = true; readout.innerHTML = ''; live.textContent = ''
    if (failure) return
    const e = st.error.host ?? document.createElement('div'); e.className = 'vz-empty'; e.setAttribute('role', 'alert'); root.prepend(e); failure = { el: e, of: st.error }
    if (!st.error.host) e.innerHTML = `<p class="vz-empty-title"><span class="vz-mark" data-state="critical"></span>${esc(st.error.title)}</p><p>${esc(st.error.text)}</p>` + (st.error.action ? `<div class="vz-controls"><button class="vz-button" data-size="sm">${esc(st.error.action)}</button></div>` : '')
  }

  const indexAt = (e) => { const r = svg.getBoundingClientRect(); return Math.max(0, Math.min(g.m.n - 1, Math.round((e.clientX - r.left - g.L) / g.plotW * (g.m.n - 1)))) }
  /* Zoom in halves the range, zoom out doubles it. Centred on the crosshair when it is set; without one, the end of the range stays where
     it is, so a range that ends now still ends now. Never past the data. */
  const zoom = (dir) => { const range = st.t1 - st.t0, len = dir > 0 ? range / 2 : range * 2, snap = (tm) => Math.round((tm - spec.t0) / spec.step) * spec.step + spec.t0
    let a, b; if (st.cursor != null) { const mid = spec.t0 + (g.m.i0 + st.cursor) * spec.step; a = snap(mid - len / 2); b = snap(mid + len / 2) } else { b = st.t1; a = snap(b - len) }
    if (a < full.t0) { b += full.t0 - a; a = full.t0 } if (b > full.t1) { a -= b - full.t1; b = full.t1 } st.t0 = Math.max(full.t0, a); st.t1 = Math.min(full.t1, b); if (st.t1 - st.t0 < 3 * spec.step) return; st.cursor = null; draw() }
  const ended = new AbortController(), on = (el, type, fn) => el.addEventListener(type, fn, { signal: ended.signal }) // every listener goes with the chart
  // pointer: a mouse moves the crosshair and drags a range; a finger drags the crosshair (zoom is the two buttons)
  const pointerY = (e) => e.clientY - svg.getBoundingClientRect().top, point = (i, py, fromKey) => { st.cursor = i; st.py = py; cursor(fromKey); tell() }
  on(svg, 'pointermove', (e) => { if (!g) return; if (st.brush) { st.brush.b = Math.max(g.L, Math.min(g.L + g.plotW, e.clientX - svg.getBoundingClientRect().left)); const b = svg.querySelector('.vz-brush'); if (b) { b.setAttribute('x', Math.min(st.brush.a, st.brush.b)); b.setAttribute('width', Math.abs(st.brush.b - st.brush.a)) } else drawPlot(g); return } const i = indexAt(e), py = pointerY(e); if (i !== st.cursor || Math.abs((st.py ?? -99) - py) > 2) point(i, py) })
  on(svg, 'pointerdown', (e) => { if (!g) return; svg.setPointerCapture?.(e.pointerId); point(indexAt(e), pointerY(e)); if (e.pointerType === 'mouse') { const px = e.clientX - svg.getBoundingClientRect().left; st.brush = { a: px, b: px } } })
  on(svg, 'pointerup', () => { if (!st.brush) return; const { a, b } = st.brush; st.brush = null; svg.querySelector('.vz-brush')?.remove(); if (Math.abs(b - a) > 8) { const tm = (px) => Math.round((px - g.L) / g.plotW * (g.m.n - 1)) * spec.step + st.t0, lo = tm(Math.min(a, b)), hi = tm(Math.max(a, b)); if (hi - lo >= 3 * spec.step) { st.t0 = lo; st.t1 = hi; st.cursor = null; draw() } } })
  on(svg, 'pointerleave', (e) => { if (e.pointerType === 'mouse' && !st.brush) point(null, null) })
  on(svg, 'keydown', (e) => { if (!g) return; const n = g.m.n - 1, k = e.key; let c = st.cursor
    if (k === 'ArrowLeft') c = c == null ? n : Math.max(0, c - (e.shiftKey ? 10 : 1)); else if (k === 'ArrowRight') c = c == null ? n : Math.min(n, c + (e.shiftKey ? 10 : 1)); else if (k === 'Home') c = 0; else if (k === 'End') c = n; else if (k === 'Escape') c = null; else if (k === '+' || k === '=') return zoom(1); else if (k === '-') return zoom(-1); else return
    e.preventDefault(); point(c, null, true) })
  on(root, 'click', (e) => { const z = e.target.closest('[data-zoom]'); if (z) return zoom(z.dataset.zoom === 'in' ? 1 : -1)
    const sortBtn = e.target.closest('.vz-sort'); if (sortBtn) { const c = sortBtn.dataset.col; if (c === 'last' && st.cursor != null) { st.cursor = null; st.py = null } st.sort = st.sort.col === c ? { col: c, dir: -st.sort.dir } : { col: c, dir: c === 'name' ? 1 : -1 }; legend(); cursor(); tell(); thead.querySelector(`[data-col="${c}"] .vz-sort`)?.focus(); return }
    if (e.target.closest('[data-more]')) { st.open = Math.min(g.m.other.length, st.open + 20); legend(); legendState(); cursor(); return } if (e.target.closest('[data-less]')) { st.open = 0; legend(); legendState(); cursor(); return }
    if (e.target.closest('[data-recolour]')) { st.picked.clear(); st.pickOrder = []; recolour(colours(), model()); keep(); cache = null; draw(); return }
    const tr = e.target.closest('tbody tr[data-key]'); if (tr) { const had = document.activeElement?.closest?.('.vz-series'); st.focusRow = [...tbody.querySelectorAll('.vz-series')].indexOf(tr.querySelector('.vz-series')); toggle(tr.dataset.key); if (had) tbody.querySelectorAll('.vz-series')[st.focusRow]?.focus() } })
  // emphasis from the legend: pointer over a row, keyboard focus on a row, or a finger held on it
  const rowKey = (e) => e.target.closest?.('tbody tr[data-key]')?.dataset.key
  on(tbody, 'pointerover', (e) => { if (e.pointerType === 'mouse') { const k = rowKey(e); if (k && k !== st.emph) emphasise(k) } })
  on(tbody, 'pointerleave', (e) => { if (e.pointerType === 'mouse') emphasise(null) })
  on(tbody, 'pointerdown', (e) => { if (e.pointerType !== 'mouse') { const k = rowKey(e); if (k) emphasise(k) } })
  for (const ev of ['pointerup', 'pointercancel']) on(tbody, ev, (e) => { if (e.pointerType !== 'mouse') emphasise(null) })
  on(tbody, 'focusin', (e) => { const k = rowKey(e); if (k) emphasise(k) })
  on(tbody, 'focusout', (e) => { if (!tbody.contains(e.relatedTarget)) emphasise(null) })
  // the legend is one tab stop; up and down move between rows, space or enter toggles the row
  on(tbody, 'keydown', (e) => { const rows = [...tbody.querySelectorAll('.vz-series')], i = rows.indexOf(document.activeElement); if (i < 0) return; const to = e.key === 'ArrowDown' ? Math.min(rows.length - 1, i + 1) : e.key === 'ArrowUp' ? Math.max(0, i - 1) : -1; if (to < 0) return; e.preventDefault(); rows[i].tabIndex = -1; rows[to].tabIndex = 0; rows[to].focus(); st.focusRow = to })
  // Drawn again when its region has another size, or its text (a font that arrived, a style sheet of the person's own: the probe grows with
  // it). A hidden chart is not redrawn, and showing it again at the same size costs nothing.
  const sized = new ResizeObserver(() => { const w = svg.clientWidth; if (w && (w !== lastW || svg.clientHeight !== lastH || probe.offsetWidth !== textW)) draw() }); sized.observe(svg); sized.observe(probe)
  if (root.dataset.errorTitle) st.error = { title: root.dataset.errorTitle, text: root.dataset.errorText, action: root.dataset.errorAction }
  draw(); if (document.fonts?.addEventListener) on(document.fonts, 'loadingdone', () => { widths.clear(); draw() }) // text is fitted by measuring it; a font that arrives later changes every width
  return { draw, state: st, toggle,
    setFilter(f) { st.filter = f; st.filterId++; draw() },
    /* A new result for the same view: the chart is kept, its data replaced. Colours (the view's map), chosen rows and sort order survive. */
    setData(next) { setSpec(next); st.error = null; cache = null; draw() },
    /* The scale the page has chosen for several charts, or null for the chart's own. Only the figures and the axis follow it: the range, the
       crosshair and the chosen rows stay, and nothing is drawn again when it is the scale the chart has. */
    setScale(scale) { if (JSON.stringify(scale ?? null) === JSON.stringify(spec.scale ?? null)) return; spec = { ...spec, scale }; version++; draw() },
    /* An error after a result was drawn: the message lies over the plot at its height; the legend keeps the previous result's figures. */
    setError(err) { st.error = err; draw() },
    text() { return formEl()?.textContent ?? '' },
    slot(k) { return slotOf(colours(), k) },
    /* Takes the chart away: its listeners, what it watches and what it drew. The element keeps the height it reserved, so nothing under it
       moves, and the view keeps its colours for the next chart. */
    destroy() { ended.abort(); sized.disconnect(); clearTimeout(liveTimer); root.replaceChildren(); root.removeAttribute('data-error') },
    /* The members of Other, largest first: what "Show 20 more of Other" lists, and what can be picked out. */
    otherKeys() { return g.m.other.map((s) => s.key) },
    /* The figures the legend shows for each series it lists, in the chart's number format: what a composition's stats and tables must agree with. */
    figures() { const m = g.m, f = m.fmt; return m.listed.map((s) => ({ key: s.key, names: Object.values(s.labels), slot: s.slot, last: f.value(s.last), min: f.value(s.min), max: f.value(s.max) })) } }
}

export { vzChart, key as seriesKey, startColours, copyColours, clockOf, durationWords, rowName, byRank, assignSeries, newMap, slotOf, recolour, legendActions, distinguish, fit, readoutOf, valueTicks, scaleUnit, scaleFacts, shareScales, tickFormat, figureFormat, quantity, chartModel, drawnSet, otherNote, chartFacts, textLines, seriesName }
