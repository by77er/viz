// Breaks, one at a time: the two stage helpers' safety properties (the feeder and the receiver stop by themselves at EXPIRES_AT;
// nothing is sent that is timestamped at or after it), the generator's determinism, that its counters add up, and what the
// catalogue promises. Runs the suite for each and reports which test caught it. It edits demo/src in place: run it in a copy
// (mutate.mjs says how to make one).
//
//   node scripts/mutants.mjs [name filter]
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runMutants, vitestFailures } from './mutate.mjs'

const DEMO = join(dirname(fileURLToPath(import.meta.url)), '..')

/** [name, text in the file, what replaces it, file under src/] */
const MUTANTS = [
  ['deadline: the feeder never expires', '  return now >= at\n', '  return false\n', 'feeder.ts'],
  ['deadline: the deadline itself is still live (> instead of >=)', '  return now >= at\n', '  return now > at\n', 'feeder.ts'],
  ['deadline: a missing EXPIRES_AT counts as no deadline', "  if (typeof expiresAt !== 'string' || expiresAt.trim() === '') return true", "  if (typeof expiresAt !== 'string' || expiresAt.trim() === '') return false", 'feeder.ts'],
  ['deadline: an EXPIRES_AT that does not parse counts as no deadline', '  if (!Number.isFinite(at)) return true', '  if (!Number.isFinite(at)) return false', 'feeder.ts'],
  ['deadline: a tick does not check the deadline', "  if (expired(now, env.EXPIRES_AT)) return { sent: false, reason: 'expired' }\n", '', 'feeder.ts'],
  ['deadline: the minute sent is the one that is running, not the one that ended', '  const minute = Math.floor(now / MINUTE) * MINUTE - MINUTE\n', '  const minute = Math.floor(now / MINUTE) * MINUTE\n', 'feeder.ts'],
  ['deadline: a slow tick that crosses the deadline keeps sending', "    if (expired(clock(), env.EXPIRES_AT)) return Promise.resolve(new Response(null, { status: 499, statusText: 'not sent: past EXPIRES_AT' }))\n", '', 'feeder.ts'],
  ['determinism: the generator ignores its seed', '  let h = mix(seed ^ 0x9e3779b9)', '  let h = mix(0x9e3779b9)', 'rng.ts'],
  ['determinism: a draw depends on the wall clock', '  return h / 4294967296\n', '  return ((h + (Date.now() & 1)) >>> 0) / 4294967296\n', 'rng.ts'],
  ['determinism: a minute depends on where the range began', 'for (let minute = Math.floor(from / DAY) * DAY; minute < to; minute += MINUTE) {\n    if (minute % DAY === 0) tallies', 'for (let minute = from; minute < to; minute += MINUTE) {\n    if (minute === from || minute % DAY === 0) tallies', 'metrics.ts'],
  ['schedule: another seed, so another history than the recording\'s', 'export const SCHEDULE_SEED = 22768', 'export const SCHEDULE_SEED = 22769', 'schedule.ts'],
  ['schedule: incidents start on the hour', 'const start = slot * plan.slotHours * HOUR + Math.round(between(plan.startMinutes, draw(3))) * MINUTE', 'const start = slot * plan.slotHours * HOUR + 60 * MINUTE', 'schedule.ts'],
  ['schedule: an incident does not build up, it is there at once', 'return w.peak * Math.min(up, down) * wavers', 'return w.peak * wavers', 'schedule.ts'],
  ['counters: a scrape\'s statuses do not add up to its count', '    if (this.outcomes.length) this.outcomes[0]! += left\n', '    if (this.outcomes.length) this.outcomes[0]! += events\n', 'metrics.ts'],
  ['counters: midnight does not restart them', 'if (minute % DAY === 0) tallies = ', 'if (tallies.length === 0) tallies = ', 'metrics.ts'],
  ['catalog: a monitor tells a channel that does not exist', "notify: 'payments-oncall',", "notify: 'payments-on-call',", 'catalog.ts'],
  ['catalog: a query names a metric the shop does not send', "unpaid: { lang: 'promql', expr: 'max(checkout_orders_queue_depth)' }", "unpaid: { lang: 'promql', expr: 'max(checkout_orders_queue_total)' }", 'catalog.ts'],
  ['catalog: a figure that stands on several pages changes with the range', "const FIVE = '[5m]'", "const FIVE = '[$__rate]'", 'catalog.ts'],
  ['catalog: a share is taken over an hour without saying so', 'const CHECKOUTS_FAILING = `sum(${rate(`{${CHECKOUT},status=~"5.."}`)})', 'const CHECKOUTS_FAILING = `sum(increase(http_requests_total{${CHECKOUT},status=~"5.."}[1h]))', 'catalog.ts'],
  ['catalog: orders a minute with decimals, which differ on a page that ends a minute earlier', '`round(60 * sum(', '`(60 * sum(', 'catalog.ts'],
  ['catalog: a note leads out of the copy it is read in', '`[${title}](${path})`', '`[${title}](${DEMO_ORIGIN}${path})`', 'catalog.ts'],
  ['receiver: it answers after its deadline', ' || expired(now, env.EXPIRES_AT)', '', 'receiver.ts'],
  ['receiver: it takes a POST to any path', ' || !CHANNELS.has(new URL(req.url).pathname)', '', 'receiver.ts'],
]

const suite = () => vitestFailures(DEMO)
process.exit(runMutants({ root: join(DEMO, 'src'), mutants: MUTANTS, suiteOf: () => suite, filter: process.argv[2] }))
