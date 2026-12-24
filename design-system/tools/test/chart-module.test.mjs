// The chart's interface, as far as it needs no page (the rest: chart-page.test.mjs): what the module exports and what its types say it
// exports; the words it writes for ranges, days, steps, units and rows; the zone its times are in; the colours a page starts a view with.
//   node --test tools/test/chart-module.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as chart from '../../src/chart.js'

const MIN = 60000, H = 60 * MIN, D = 24 * H, utc = (...a) => Date.UTC(...a)
/* Central European time in 2026, by its rule: an hour ahead of UTC, two from 29 March 01:00 UTC to 25 October 01:00 UTC. */
const berlin = (t) => (t >= utc(2026, 2, 29, 1) && t < utc(2026, 9, 25, 1) ? 120 : 60)

test('chart.d.ts declares every value chart.js exports, and nothing else', () => {
  const types = readFileSync(new URL('../../src/chart.d.ts', import.meta.url), 'utf8')
  const declared = [...types.matchAll(/^export (?:declare )?(?:function|const|let|class) (\w+)/gm)].map((m) => m[1])
  assert.deepEqual([...new Set(declared)].sort(), Object.keys(chart).sort())
})

test('times are written in the zone the page names: UTC, the device\'s, or an offset at each instant', () => {
  const at = utc(2026, 10, 18, 9, 5)
  assert.equal(chart.clockOf('UTC').clock(at), '09:05')
  assert.equal(chart.clockOf().clock(at), '09:05', 'UTC unless the page says otherwise')
  assert.equal(chart.clockOf(berlin).clock(at), '10:05')
  assert.equal(chart.clockOf(() => -210).clock(at), '05:35')
  assert.equal(chart.clockOf('UTC').clock(at + 7000, true), '09:05:07', 'with seconds, for a step under a minute')
  const d = new Date(at); assert.equal(chart.clockOf('local').clock(at), String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'))
})

test('a range: clock times inside a day, both dates over a midnight, its day only when it is not today, and no comma before a time', () => {
  const a = utc(2026, 10, 18, 9, 30), b = a + 3 * H, on = (t) => chart.clockOf('UTC', () => t)
  assert.equal(chart.clockOf('UTC').range(a, b), '09:30 to 12:30', 'without the time it is now, no day is claimed')
  assert.equal(on(b + H).range(a, b), '09:30 to 12:30', 'it ends today')
  assert.equal(on(b + D).range(a, b), '18 Nov 09:30 to 12:30')
  assert.equal(on(utc(2027, 0, 3)).range(a, b), '18 Nov 2026 09:30 to 12:30', 'another year is named')
  assert.equal(on(b + D).range(a, a + 7 * D), '18 Nov 09:30 to 25 Nov 09:30')
  assert.equal(on(a + D).range(a, a + D), '18 Nov 09:30 to 19 Nov 09:30', 'a day whole: the same clock time twice says nothing')
  // over a midnight a range is not of one day, also when it ends today
  const night = utc(2026, 10, 18, 22), morning = utc(2026, 10, 19, 6)
  for (const now of [morning, morning + 7 * D]) assert.equal(on(now).range(night, morning), '18 Nov 22:00 to 19 Nov 06:00')
  assert.equal(chart.clockOf('UTC').range(night, morning), '18 Nov 22:00 to 19 Nov 06:00')
  assert.equal(on(utc(2027, 0, 1, 7)).range(utc(2026, 11, 31, 22), utc(2027, 0, 1, 6)), '31 Dec 2026 22:00 to 1 Jan 06:00')
  // today is the zone's: at 23:30 UTC on the 18th it is the 19th in Berlin
  assert.equal(chart.clockOf(berlin, () => utc(2026, 10, 18, 23, 30)).range(a, b), '18 Nov 10:30 to 13:30')
  assert.equal(chart.clockOf('UTC', () => utc(2026, 10, 18, 23, 30)).range(a, b), '09:30 to 12:30')
})

test('the text form is read away from the page, so it names the zone of its times, and both when the clock changes in the range', () => {
  const zone = (z, a, b = a) => chart.clockOf(z).zone(a, b), winter = utc(2026, 10, 18), change = utc(2026, 9, 25, 1)
  assert.deepEqual([zone('UTC', winter), zone(berlin, winter), zone(berlin, utc(2026, 6, 1)), zone(() => -570, winter), zone(() => 330, winter), zone(() => 0, winter)], ['UTC', 'UTC+1', 'UTC+2', 'UTC−9:30', 'UTC+5:30', 'UTC'])
  assert.equal(zone(berlin, change - 6 * H, change + 6 * H), 'UTC+2, then UTC+1')
  assert.match(form(spec({ t0: change - 6 * H, step: H }), { clock: chart.clockOf(berlin) })[0], /^Requests, req\/s, 24 Oct 21:00 to 25 Oct 08:00 UTC\+2, then UTC\+1, one value every 1 h\. /)
})

test('time ticks stand at whole steps of the zone\'s clock, also across a clock change, in order, none left out', () => {
  const steps = [5 * MIN, 30 * MIN, H, 2 * H, 3 * H, 6 * H, 12 * H, D]
  for (const change of [utc(2026, 2, 29, 1), utc(2026, 9, 25, 1)]) for (const step of steps) for (let k = 0; k < 40; k++) {
    const a = change - Math.round(step * (0.3 + k / 7)), b = change + Math.round(step * (0.3 + ((k * 13) % 40) / 7)), c = chart.clockOf(berlin), ticks = c.ticks(a, b, step), wall = (t) => t + berlin(t) * MIN
    // every instant of the range at which the clock stands on the step: looked at minute by minute (the first ones may not be whole minutes)
    const want = []; for (let t = Math.ceil(a / MIN) * MIN; t < b; t += MIN) if (wall(t) % step === 0) want.push(t)
    // a clock set back stands twice at the times it repeats: a step longer than the change takes one of the two, which may lie outside the range
    const twice = (t) => wall(t) === wall(t - H) || wall(t) === wall(t + H)
    const got = new Set(ticks); assert.equal(got.size, ticks.length); assert.deepEqual([...ticks].sort((x, y) => x - y), ticks)
    for (const t of ticks) assert.equal(wall(t) % step, 0, `${new Date(t).toISOString()} is not on a step of ${step / MIN} min`)
    for (const t of want) assert.ok(got.has(t) || (step > H && twice(t)), `${new Date(t).toISOString()} (step ${step / MIN} min) is missing`)
  }
})

const spec = (o = {}) => ({ unit: 'req/s', t0: utc(2026, 10, 18, 9, 30), step: 15000, series: [{ labels: { route: '/a', service: 'web' }, values: Array.from({ length: 13 }, (_, i) => 100 + i) }, { labels: { route: '/b', service: 'web' }, values: Array.from({ length: 13 }, (_, i) => 50 + i) }], ...o })
function form(s, o = {}) {
  const m = chart.chartModel(s, chart.newMap(), { t0: s.t0, t1: s.t0 + (s.series[0].values.length - 1) * s.step, filter: null }), vis = chart.drawnSet(m, {})
  return chart.textLines(m, vis, chart.chartFacts(m, vis, s), s, { title: 'Requests', ...o })
}
test('the text form says the step as it is: a value read at each step, or what was made of each step', () => {
  assert.equal(form(spec())[0], 'Requests, req/s, 09:30 to 09:33 UTC, one value every 15 s. 2 series.')
  assert.equal(form(spec({ step: 2 * H }))[0], 'Requests, req/s, 18 Nov 09:30 to 19 Nov 09:30 UTC, one value every 2 h. 2 series.')
  assert.equal(form(spec({ step: 90000, agg: 'max' }))[0], 'Requests, req/s, 09:30 to 09:48 UTC, every 1 min 30 s, max. 2 series.')
  assert.deepEqual([500, 15000, 60000, 90000, 7.5 * MIN, H, 36 * H].map(chart.durationWords), ['500 ms', '15 s', '1 min', '1 min 30 s', '7 min 30 s', '1 h', '1 d 12 h'])
})
test('a result with no unit leaves no empty place for one', () => {
  assert.equal(form(spec({ unit: '' }))[0], 'Requests, 09:30 to 09:33 UTC, one value every 15 s. 2 series.')
})
test('the text form is in the page\'s zone and says the day the head says', () => {
  assert.equal(form(spec(), { clock: chart.clockOf(berlin, () => utc(2026, 10, 20)) })[0], 'Requests, req/s, 18 Nov 10:30 to 10:33 UTC+1, one value every 15 s. 2 series.')
})
test('why a result may be incomplete is said straight after the line that names it, also under an error', () => {
  const why = 'store-2 did not answer.', plain = form(spec({ partial: why }))
  assert.equal(plain[1], why); assert.equal(plain.filter((l) => l === why).length, 1)
  const failed = form(spec({ partial: why }), { error: 'The query timed out' })
  assert.match(failed[0], /^The latest query failed: The query timed out\./); assert.match(failed[1], /^Requests/); assert.equal(failed[2], why)
  assert.ok(!form(spec({ partial: null })).some((l) => /incomplete|undefined|null/.test(l)))
})
test('a legend row is named by the words it shows, then by everything it stands for', () => {
  assert.equal(chart.rowName({ shown: '/product · catalog', full: 'route="/product", service="catalog"' }), '/product · catalog: route="/product", service="catalog"')
  assert.equal(chart.rowName({ shown: 'catalog', full: 'service="catalog"' }), 'service="catalog"', 'not twice')
  assert.equal(chart.rowName({ shown: '', full: 'service=""' }), 'service=""')
  assert.equal(chart.rowName({ shown: 'Other', full: '', other: 28 }), 'Other 28 series, as one band')
})

test('a page can give a view its colours before its first chart, and give one view\'s colours to another', () => {
  const kept = new Map(), was = globalThis.sessionStorage
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, writable: true, value: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) } })
  try {
    const key = (s) => chart.seriesKey({ service: s }), first = (map, ranks) => { chart.assignSeries(map, Object.entries(ranks).map(([s, rank]) => ({ key: key(s), rank }))); return Object.fromEntries(Object.keys(ranks).map((s) => [s, chart.slotOf(map, key(s))])) }
    chart.startColours('a', [[key('web'), 5], [key('auth'), 2]])
    const map = JSON.parse(kept.get('vz-series8:a'))
    // the two it was given stay where the page put them, whatever their size; the rest take the free slots, largest first
    assert.deepEqual(first(map, { web: 1, auth: 2, cart: 9, mail: 8 }), { web: 5, auth: 2, cart: 1, mail: 3 })
    chart.copyColours('a', 'b'); assert.equal(kept.get('vz-series8:b'), kept.get('vz-series8:a'))
    chart.startColours('b', [[key('web'), 1]]); assert.notEqual(kept.get('vz-series8:b'), kept.get('vz-series8:a'), 'each view has a map of its own')
    chart.copyColours('no such view', 'c'); assert.equal(kept.has('vz-series8:c'), false)
  } finally { if (was === undefined) delete globalThis.sessionStorage; else globalThis.sessionStorage = was }
})
