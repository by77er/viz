#!/usr/bin/env node
// How much CPU one run of viz-ingest's queue consumers needs, against the 30 s Cloudflare gives it, and
// what happens when flushing was stopped for some minutes and then has everything to catch up with. Run it
// beside a load (load/driver.mjs run) on a stage of your own. Needs the two Cloudflare variables.
//
//   node e2e/ops/ingest-cpu.mjs --stage <s> --out <dir> --minutes 15 [--pause-at 4 --resume-at 11]
//   node e2e/ops/ingest-cpu.mjs --stage <s> --out <dir> --report      the table again, from what was kept
//
// What a run did comes from the line it logs (`wrangler tail`, which gives its CPU and wall time too). A run
// that was killed logs nothing, so how every run ended comes from Cloudflare's analytics, which are complete
// some minutes later: --report again then, and before the stage is deleted, after which Cloudflare no longer
// answers for its Workers. --pause-at and --resume-at are minutes from the start; the queue is resumed
// whatever happens to this script, short of SIGKILL. One listener at a time: a second one, begun while the
// first was still open, was sent nothing.
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { cf, cfList } from '../../deploy/lib/cf.mjs'
import { WRANGLER } from '../../deploy/lib/wrangler.mjs'
import { redact, sleep } from '../lib/viz.mjs'

const { values: a } = parseArgs({ options: { stage: { type: 'string' }, out: { type: 'string', default: '.' }, minutes: { type: 'string', default: '15' }, 'pause-at': { type: 'string' }, 'resume-at': { type: 'string' }, report: { type: 'boolean' } } })
if (!/^[a-z][a-z0-9]{1,15}$/.test(a.stage ?? '')) throw new Error('--stage: the name of a stage (never production)')
const OUT = resolve(a.out)
mkdirSync(OUT, { recursive: true })
const WORKER = `viz-${a.stage}-ingest`
const LINES = join(OUT, 'lines.json')
const WINDOW = join(OUT, 'window.json')
const say = (s) => console.log(redact(`${new Date().toISOString().slice(11, 19)}  ${s}`))

/** The JSON objects `wrangler tail --format json` printed one after another. */
function* events(text) {
  let depth = 0, start = 0, quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '\\') i++
      else if (c === '"') quoted = false
    } else if (c === '"') quoted = true
    else if (c === '{' && depth++ === 0) start = i
    else if (c === '}' && --depth === 0) yield JSON.parse(text.slice(start, i + 1))
  }
}

/** Every queue run of the window, to the second, as Cloudflare counted it. */
async function counted({ from, to }) {
  const query = `query($a:String!,$f:Time!,$t:Time!,$s:String!){ viewer { accounts(filter:{accountTag:$a}) { x: workersInvocationsAdaptive(limit:5000, filter:{datetime_geq:$f, datetime_leq:$t, scriptName:$s, eventType:"queue"}) { dimensions { datetime status } sum { requests cpuTimeUs subrequests } max { cpuTime wallTime wasmMemoryBytes memoryUsageBytes } } } } }`
  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', { method: 'POST', headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables: { a: process.env.CLOUDFLARE_ACCOUNT_ID, f: from, t: to, s: WORKER } }) })
  const j = await res.json()
  if (j.errors?.length) throw new Error(JSON.stringify(j.errors).replaceAll(process.env.CLOUDFLARE_ACCOUNT_ID, '<account>').slice(0, 300))
  return j.data.viewer.accounts[0].x
}

async function report() {
  const f = (x, d = 1) => x.toFixed(d)
  const longest = (xs, n) => [...xs].sort((x, y) => y.cpu - x.cpu).slice(0, n)
  const total = (xs, k) => xs.reduce((s, r) => s + r[k], 0)
  const rows = [...events(existsSync(LINES) ? readFileSync(LINES, 'utf8') : '')].filter((e) => e.event?.queue).map((e) => {
    const lines = e.logs.flatMap((l) => l.message).filter((m) => typeof m === 'string')
    const flushes = lines.map((l) => /^flush \S+ (\S+): (.*?), (\d+) segments \((\d+) admitted here\)/.exec(l)).filter(Boolean)
    const merges = lines.map((l) => /^maintenance \S+: merged (\d+) \(modelled CPU (\d+) ms, input (\d+) bytes, (\d+) rows/.exec(l)).filter(Boolean)
    const sum = (xs, i) => xs.reduce((s, x) => s + Number(x[i]), 0)
    return {
      at: new Date(e.eventTimestamp).toISOString().slice(11, 19), messages: e.event.batchSize, outcome: e.outcome, cpu: e.cpuTime / 1000, wall: e.wallTime / 1000, flushes: flushes.length, merges: merges.length,
      segments: sum(flushes, 3), written: sum(flushes, 4), merged: sum(merges, 1), modelled: sum(merges, 2) / 1000, mib: sum(merges, 3) / 1048576, krows: sum(merges, 4) / 1000,
    }
  })
  const flush = rows.filter((r) => r.flushes > 0)
  const maint = rows.filter((r) => r.merges > 0)
  console.log(`\nflushing, from the lines logged: ${flush.length} runs, ${total(flush, 'written')} segments written, ${f(total(flush, 'cpu'))} s of CPU. The longest:`)
  for (const r of longest(flush, 6)) console.log(`  ${r.at}  cpu ${f(r.cpu)} s  wall ${f(r.wall)} s  ${r.messages} messages, ${r.flushes} streams, ${r.segments} segments (${r.written} written here${r.written ? `, ${f((r.cpu * 1000) / r.written, 0)} ms each` : ''})`)
  console.log(`maintenance: ${maint.length} runs, ${total(maint, 'merged')} merges, ${f(total(maint, 'cpu'))} s of CPU where the price was ${f(total(maint, 'modelled'))} s. The longest:`)
  for (const r of longest(maint, 10)) console.log(`  ${r.at}  cpu ${f(r.cpu)} s (price ${f(r.modelled)} s)  wall ${f(r.wall)} s  ${r.merged} merged, ${f(r.mib, 2)} MiB, ${f(r.krows, 0)} thousand rows${r.krows ? `, ${f((r.cpu * 1000) / r.krows, 1)} ms a thousand` : ''}`)
  if (!existsSync(WINDOW)) return
  const all = (await counted(JSON.parse(readFileSync(WINDOW, 'utf8')))).map((x) => ({ at: x.dimensions.datetime.slice(11, 19), status: x.dimensions.status, runs: x.sum.requests, cpu: x.max.cpuTime / 1e6, wall: x.max.wallTime / 1e6, subrequests: x.sum.subrequests, wasm: x.max.wasmMemoryBytes / 1048576, isolate: x.max.memoryUsageBytes / 1048576 }))
  console.log(`all queue runs, as Cloudflare counted them so far: ${total(all, 'runs')}`)
  for (const [status, xs] of Object.entries(Object.groupBy(all, (x) => x.status))) {
    const at = xs.map((x) => x.at).sort()
    console.log(`  ${status}: ${total(xs, 'runs')}, from ${at[0]} to ${at.at(-1)}. The longest:`)
    for (const x of longest(xs, 6)) console.log(`    ${x.at}  cpu ${f(x.cpu)} s  wall ${f(x.wall)} s  ${x.subrequests} subrequests  WASM ${f(x.wasm, 0)} MiB, isolate ${f(x.isolate, 0)} MiB`)
  }
}

if (a.report) {
  await report()
  process.exit(0)
}

const queue = (await cfList('/queues')).find((q) => q.queue_name === `viz-${a.stage}-flush`)
if (!queue) throw new Error(`viz-${a.stage}-flush does not exist`)
const paused = async (yes) => {
  await cf('PATCH', `/queues/${queue.queue_id}`, { settings: { delivery_paused: yes } })
  const now = (await cf('GET', `/queues/${queue.queue_id}`)).result.settings?.delivery_paused ?? false
  if (now !== yes) throw new Error(`the queue says delivery_paused: ${now}, not ${yes}`)
  say(yes ? 'delivery of the flush queue paused' : 'delivery resumed')
}

let isPaused = false
let ending = false
let child
const file = createWriteStream(LINES, { mode: 0o600 })
// One listener. Cloudflare filters for it, since the writes of a load would crowd these lines out; ", " is
// in the lines of both consumers and in nothing else the Worker logs. (Listeners that are opened at the same
// moment all get the filter of one of them.) The connection ends now and then: begin again until the end.
function listen() {
  child = spawn(WRANGLER, ['tail', WORKER, '--format', 'json', '--search', ', '], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: 'true', FORCE_COLOR: '0', WRANGLER_SEND_METRICS: 'false' } })
  child.stdout.on('data', (d) => file.write(d))
  child.stderr.on('data', (d) => /error/i.test(String(d)) && say(`tail: ${String(d).trim().slice(0, 200)}`))
  child.on('exit', (code) => {
    if (ending) return
    say(`the listener ended (${code}); again`)
    setTimeout(listen, 1000)
  })
}
const finish = async () => {
  ending = true
  child?.kill('SIGINT')
  if (isPaused) await paused(false)
  isPaused = false
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => finish().finally(() => process.exit(130)))

const began = Date.now()
listen()
const until = (minutes) => sleep(Math.max(0, began + Number(minutes) * 60_000 - Date.now()))
try {
  say(`listening to ${WORKER} for ${a.minutes} minutes`)
  if (a['pause-at'] !== undefined) {
    if (!(Number(a['resume-at']) > Number(a['pause-at']) && Number(a.minutes) > Number(a['resume-at']))) throw new Error('--resume-at: later than --pause-at, and before the end')
    await until(a['pause-at'])
    isPaused = true
    await paused(true)
    await until(a['resume-at'])
    await paused(false)
    isPaused = false
  }
  await until(a.minutes)
} finally {
  await finish()
}
writeFileSync(WINDOW, JSON.stringify({ from: new Date(began).toISOString(), to: new Date().toISOString() }) + '\n')
await sleep(3000)
await report()
