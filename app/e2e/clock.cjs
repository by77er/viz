/* eslint-disable */
// The time and the zone a suite runs in. Unset, the time is the machine's. VIZ_E2E_NOW sets the time the run starts at, for the suite, the mock and every page
// alike, and time goes on from there:
//
//   VIZ_E2E_NOW=2027-01-01T00:04:00Z node e2e/monitors.cjs     four minutes into a year
//   VIZ_E2E_NOW=+9h node e2e/monitors.cjs                      nine hours from now
//
// With it a run does not depend on when it happens (CI gives its own a fixed time), and what depends on the time of day can be run at
// the times that break it. Only Date moves. Timers, performance.now() and the browser's own cookies and caches keep the machine's
// clock, and so does workerd: the suites against the local stack (real.cjs, contract.cjs) refuse a time of their own (lib.cjs).
//
// The offset is worked out once, by the first process that reads VIZ_E2E_NOW, and handed to the Node processes it starts (the mock),
// which load this file first (NODE_OPTIONS).

/** A time of its own ("+9h", "-30m", or an ISO instant) as an offset from the machine's clock, in ms. */
function offsetOf(spec, now = Date.now()) {
  const rel = /^([+-])(\d+)(ms|s|m|h|d)$/.exec(spec)
  if (rel) return Number(`${rel[1]}1`) * Number(rel[2]) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[rel[3]]
  const at = Date.parse(spec)
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?Z$/.test(spec) || Number.isNaN(at)) throw new Error(`VIZ_E2E_NOW is "${spec}": give an instant in UTC (2027-01-01T00:04:00Z) or an offset from now (+9h)`)
  return at - now
}

/** Moves the global Date by `offset` ms, in whatever global it runs in: this process, or a page (so it closes over nothing). */
function shiftDate(offset) {
  const real = Date
  const now = () => real.now() + offset
  globalThis.Date = new Proxy(real, {
    get: (target, key, receiver) => (key === 'now' ? now : Reflect.get(target, key, receiver)),
    construct: (target, args, as) => Reflect.construct(target, args.length ? args : [now()], as),
    apply: () => new real(now()).toString(),
  })
}

// In UTC, whatever the machine's zone: the suite, the mock and, unless a check gives its page a zone, the browser. What the suites
// expect is written in UTC.
process.env.TZ = 'UTC'

const OFFSET = 'VIZ_E2E_CLOCK_OFFSET_MS'
let offset = 0
if (process.env[OFFSET]) offset = Number(process.env[OFFSET])
else if (process.env.VIZ_E2E_NOW) {
  offset = offsetOf(process.env.VIZ_E2E_NOW)
  process.env[OFFSET] = String(offset)
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --require ${JSON.stringify(__filename)}`.trim()
}
if (offset) {
  shiftDate(offset)
  // One line, by the process a person started.
  if (process.env.VIZ_E2E_NOW && require.main && /[\\/]e2e[\\/]/.test(require.main.filename)) console.log(`[clock] this run is at ${new Date().toISOString()} (VIZ_E2E_NOW=${process.env.VIZ_E2E_NOW})`)
}

/** Every page of `browser` runs at this time from its first script on. */
function inPages(browser) {
  if (!offset) return browser
  const open = browser.newContext.bind(browser)
  browser.newContext = async (options) => {
    const context = await open(options)
    await context.addInitScript(shiftDate, offset)
    return context
  }
  return browser
}

/**
 * A text, or a pattern, that names days of the fixtures' year, 2026, as the app writes it at this run's time: it leaves the year out
 * of a day of the current year only ("18 Nov 09:30", and from the first of January on "18 Nov 2026 09:30"), in the zone it shows.
 */
function dated(said, zone = 'UTC') {
  const year = new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric' }).format(new Date())
  const text = (s) => (year === '2026' ? s : s.replace(/\b(\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec))\b/g, '$1 2026'))
  return said instanceof RegExp ? new RegExp(text(said.source), said.flags) : text(said)
}

module.exports = { offset, inPages, offsetOf, shiftDate, dated }
