#!/usr/bin/env node
// What happens when nothing can be flushed to R2 any more, and how long somebody has to notice: pauses
// the delivery of a stage's flush queue, sends log lines until viz refuses them, resumes the queue, waits
// until writes are taken again, and counts every acknowledged line. Needs the two Cloudflare variables.
//
//   node e2e/ops/stuck-flush.mjs --stage <s> --url-file <f> --key-file <f> [--mbps 5] [--max-seconds 420] [--instance]
//
// --instance gives every client's stream an `instance` label. viz spreads a tenant's Loki streams over its
// shards by `job` and `instance` alone, so without them all of the tenant's logs share one shard's buffer.
// <key-file>: a key with the write and read scopes, of a tenant nobody else uses. The queue is resumed
// whatever happens; if the script is killed, resume it by hand (Cloudflare dashboard, Queues, or run
// this script again with --resume-only).
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { cf, cfList } from '../../deploy/lib/cf.mjs'
import { hexId, ns, redact, sleep } from '../lib/viz.mjs'

const { values: a } = parseArgs({ options: { stage: { type: 'string' }, 'url-file': { type: 'string' }, 'key-file': { type: 'string' }, mbps: { type: 'string', default: '5' }, 'max-seconds': { type: 'string', default: '420' }, 'resume-only': { type: 'boolean', default: false }, instance: { type: 'boolean', default: false } } })
if (!/^[a-z][a-z0-9]{1,15}$/.test(a.stage ?? '')) throw new Error('--stage: the name of a stage (never production)')
const queue = (await cfList('/queues')).find((q) => q.queue_name === `viz-${a.stage}-flush`)
if (!queue) throw new Error(`viz-${a.stage}-flush does not exist`)
const paused = async (yes) => {
  await cf('PATCH', `/queues/${queue.queue_id}`, { settings: { delivery_paused: yes } })
  const now = (await cf('GET', `/queues/${queue.queue_id}`)).result.settings?.delivery_paused
  if (now !== yes) throw new Error(`the queue says delivery_paused: ${now}, not ${yes}`)
}
if (a['resume-only']) {
  await paused(false)
  console.log('delivery resumed')
  process.exit(0)
}
const base = new URL(readFileSync(a['url-file'], 'utf8').trim()).origin
const key = readFileSync(a['key-file'], 'utf8').trim()
const run = `stuck${Date.now().toString(36)}`
const began = Date.now()
const say = (s) => console.log(redact(`+${String(Math.round((Date.now() - began) / 1000)).padStart(4)} s  ${s}`))
async function ask(method, path, { q = {}, json } = {}) {
  const u = new URL(base + path)
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, String(v))
  try {
    const r = await fetch(u, { method, headers: { Authorization: `Bearer ${key}`, ...(json ? { 'Content-Type': 'application/json' } : {}) }, body: json ? JSON.stringify(json) : undefined, signal: AbortSignal.timeout(60_000) })
    return { status: r.status, text: await r.text(), retryAfter: r.headers.get('retry-after'), headers: r.headers }
  } catch (e) {
    return { status: 0, text: String(e.message), retryAfter: null, headers: new Headers() }
  }
}

const LINES = 500
const CLIENTS = 10
const BYTES = 215 * LINES
const line = (c, seq, i) => `level=info id=${c}-${seq}-${i} method=GET path=/api/v1/resource/${(seq * 7 + i) % 20} status=200 duration_ms=${(Math.random() * 900).toFixed(1)} user=u${Math.floor(Math.random() * 1e5)} trace_id=${hexId(16)} msg="request served"`
/** Every acknowledged request: `{ c, ts, bytes }`. All 500 lines of a request have the time `ts`. */
const acked = []
let bytes = 0
let firstRefusal = null
let refused = 0
let taken = 0
let stop = false
async function client(c) {
  const every = (BYTES * CLIENTS * 1000) / (Number(a.mbps) * 1e6)
  let last = 0
  for (let seq = 0; !stop; seq++) {
    const at = Date.now()
    const ts = (last = Math.max(at, last + 1))
    const json = { streams: [{ stream: { service_name: `${run}-${c}`, level: 'info', ...(a.instance ? { instance: `host-${c}` } : {}) }, values: Array.from({ length: LINES }, (_, i) => [ns(ts), line(c, seq, i)]) }] }
    for (;;) {
      const r = await ask('POST', '/loki/api/v1/push', { json })
      if (r.status === 204 || r.status === 200) {
        acked.push({ c, ts })
        bytes += json.streams[0].values.reduce((s, v) => s + v[1].length, 0)
        taken = Date.now()
        break
      }
      refused++
      if (!firstRefusal) {
        firstRefusal = { afterSeconds: Math.round((Date.now() - pausedAt) / 1000), afterMegabytes: Math.round(bytes / 1e6), status: r.status, retryAfter: r.retryAfter, text: r.text.trim().slice(0, 300) }
        say(`the first refusal: ${JSON.stringify(firstRefusal)}`)
      }
      if (stop) return
      await sleep(Math.min(30, Math.max(1, Number(r.retryAfter) || 1)) * 1000)
    }
    await sleep(Math.max(0, every - (Date.now() - at)))
  }
}
const health = async () => {
  const r = await ask('GET', '/healthz')
  return `${r.status} ${/"status":"(\w+)"/.exec(r.text)?.[1]}`
}

let pausedAt = 0
try {
  await paused(true)
  pausedAt = Date.now()
  say(`delivery of viz-${a.stage}-flush paused; sending ${a.mbps} MB/s of log lines (run ${run})`)
  const clients = Array.from({ length: CLIENTS }, (_, c) => client(c))
  while (!firstRefusal && Date.now() - pausedAt < Number(a['max-seconds']) * 1000) {
    await sleep(15_000)
    say(`${Math.round(bytes / 1e6)} MB acknowledged, ${refused} requests refused; /healthz says ${await health()}`)
  }
  await sleep(20_000)
  say(`20 s on: ${Math.round(bytes / 1e6)} MB acknowledged, ${refused} requests refused; /healthz says ${await health()}`)
  await paused(false)
  const resumed = Date.now()
  say('delivery resumed')
  const before = refused
  // Taken again, and no refusal for 20 s.
  let quietSince = Date.now()
  let was = refused
  while (Date.now() - quietSince < 20_000 && Date.now() - resumed < 600_000) {
    await sleep(1000)
    if (refused !== was) quietSince = Date.now()
    was = refused
  }
  say(`${refused - before} more refusals after the queue was resumed, the last ${Math.round((quietSince - resumed) / 1000)} s after it`)
  stop = true
  await Promise.all(clients)
} finally {
  stop = true
  await paused(false)
}

// Every acknowledged line, exactly once. In windows a query may hold (30,000 rows).
let stored = 0
const wrong = []
const windows = []
for (let c = 0; c < CLIENTS; c++) {
  const mine = acked.filter((x) => x.c === c).sort((x, y) => x.ts - y.ts)
  for (let i = 0; i < mine.length; i += 40) windows.push({ c, from: mine[i].ts, to: mine[Math.min(i + 39, mine.length - 1)].ts, want: Math.min(40, mine.length - i) * LINES })
}
await Promise.all(Array.from({ length: 8 }, async () => {
  for (let w = windows.pop(); w; w = windows.pop()) {
    let r
    for (let i = 0; i < 20; i++) {
      r = await ask('GET', '/loki/api/v1/query', { q: { query: `sum(count_over_time({service_name="${run}-${w.c}"}[${w.to - w.from + 1}ms]))`, time: ns(w.to) } })
      if (r.status === 200 || r.status === 422) break
      await sleep(1500)
    }
    const got = r.status === 200 ? Number(JSON.parse(r.text).data.result[0]?.value[1] ?? 0) : `${r.status} ${r.text.slice(0, 160)}`
    if (got === w.want) stored += got
    else wrong.push({ ...w, got })
  }
}))
const want = acked.length * LINES
say(`${want} lines acknowledged (${Math.round(bytes / 1e6)} MB), ${stored} counted in windows that are exact, ${wrong.length} windows not exact`)
for (const w of wrong.slice(0, 5)) say(JSON.stringify(w))
console.log(redact(JSON.stringify({ run, firstRefusal, refused, megabytes: Math.round(bytes / 1e6), linesAcknowledged: want, linesInExactWindows: stored, windowsNotExact: wrong.length })))
process.exitCode = wrong.length || stored !== want ? 1 : 0
