#!/usr/bin/env node
// A sender that was cut off and catches up: the last minutes of many series, as fast as viz takes them, and
// then every sample counted. An hour of 50,000 series every 15 s is 12 million samples: what the merges of a
// small company's hour have to go through. Run it beside `ingest-cpu.mjs`, which measures them.
//
//   node e2e/ops/catch-up.mjs --url-file <f> --key-file <f> [--series 50000] [--step 15] [--minutes 55]
//
// <key-file>: a key with the write and read scopes. viz takes samples of the last hour by default; samples
// of one clock hour are merged with one another, so start late in the hour for a full one.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { parseArgs } from 'node:util'
import { redact, sleep } from '../lib/viz.mjs'
const snappy = createRequire(new URL('../../edge/package.json', import.meta.url))('snappyjs')

const { values: a } = parseArgs({ options: { 'url-file': { type: 'string' }, 'key-file': { type: 'string' }, series: { type: 'string', default: '50000' }, step: { type: 'string', default: '15' }, minutes: { type: 'string', default: '55' } } })
const base = new URL(readFileSync(a['url-file'], 'utf8').trim()).origin
const key = readFileSync(a['key-file'], 'utf8').trim()
const run = `catchup${Date.now().toString(36)}`
const began = Date.now()
const say = (s) => console.log(redact(`${new Date().toISOString().slice(11, 19)}  ${s}`))

const GROUP = 2000 // series in a request
const step = Number(a.step) * 1000
const end = Math.floor(began / step) * step
const steps = Math.floor((Number(a.minutes) * 60_000) / step)
const groups = Math.ceil(Number(a.series) / GROUP)
const PER_REQUEST = 100 // samples of each series in a request

/** Series `n` of a group: nine counters with slopes of their own to one gauge that jumps about. */
const labels = (g, n) => ({ __name__: n % 10 === 9 ? 'catch_up_bytes' : 'catch_up_total', run, group: `g${g}`, instance: `10.${g}.${n >> 8}.${n & 255}:9090`, route: `/api/v1/resource/${n % 20}` })
const value = (n, k) => (n % 10 === 9 ? 2e8 + ((k * 7919 + n * 104729) % 1e7) : k * (1 + (n % 9)))

/** A protobuf varint, and a field with its length before it. */
const varint = (n) => {
  const out = []
  for (; n > 127; n = Math.floor(n / 128)) out.push((n % 128) | 128)
  return Buffer.from([...out, n])
}
const field = (id, bytes) => Buffer.concat([Buffer.from([(id << 3) | 2]), varint(bytes.length), bytes])
/** A Remote Write 1.0 body: samples `from` to `to` of every series of a group. deploy/lib/prw.mjs is simpler and too slow for this many. */
function body(g, from, to) {
  const times = Array.from({ length: to - from }, (_, i) => varint(end - (steps - 1 - from - i) * step))
  const size = 9 + 1 + times[0].length
  const series = Array.from({ length: GROUP }, (_, n) => {
    const names = Object.entries(labels(g, n)).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, v]) => field(1, Buffer.concat([field(1, Buffer.from(k)), field(2, Buffer.from(v))])))
    const samples = Buffer.alloc((size + 2) * times.length)
    times.forEach((t, i) => {
      const at = i * (size + 2)
      samples.set([0x12, size, 0x09], at)
      samples.writeDoubleLE(value(n, from + i), at + 3)
      samples[at + 11] = 0x10
      t.copy(samples, at + 12)
    })
    return field(1, Buffer.concat([...names, samples]))
  })
  return snappy.compress(Buffer.concat(series))
}

const todo = []
// Oldest first, as a sender with a queue does; every group's first part before any group's second.
for (let from = 0; from < steps; from += PER_REQUEST) for (let g = 0; g < groups; g++) todo.push({ g, from, to: Math.min(steps, from + PER_REQUEST) })
const refusals = {}
let sent = 0
let slowest = 0
async function sender() {
  for (let t; (t = todo.shift()); ) {
    const bytes = body(t.g, t.from, t.to)
    for (let tries = 0; ; tries++) {
      const at = Date.now()
      let r
      try {
        const res = await fetch(`${base}/api/v1/write`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'snappy', 'X-Prometheus-Remote-Write-Version': '0.1.0' }, body: bytes, signal: AbortSignal.timeout(120_000) })
        r = { status: res.status, text: await res.text(), wait: Number(res.headers.get('retry-after') ?? 1) }
      } catch (e) {
        r = { status: 0, text: String(e.message), wait: 1 }
      }
      if (r.status === 204 || r.status === 200) {
        slowest = Math.max(slowest, Date.now() - at)
        sent += GROUP * (t.to - t.from)
        break
      }
      const what = `${r.status} ${r.text.slice(0, 120)}`
      refusals[what] = (refusals[what] ?? 0) + 1
      if (tries > 200 || (r.status >= 400 && r.status < 500 && r.status !== 429)) throw new Error(redact(what))
      await sleep(Math.max(1, r.wait) * 1000)
    }
  }
}
say(`run ${run}: ${groups * GROUP} series, ${steps} samples each from ${new Date(end - (steps - 1) * step).toISOString().slice(11, 19)} to ${new Date(end).toISOString().slice(11, 19)}`)
const ticker = setInterval(() => say(`${(sent / 1e6).toFixed(2)} million samples acknowledged`), 15_000)
try {
  await Promise.all(Array.from({ length: 4 }, sender))
} finally {
  clearInterval(ticker)
}
say(`${sent} samples acknowledged in ${Math.round((Date.now() - began) / 1000)} s, the slowest request ${slowest} ms, refusals ${JSON.stringify(refusals)}`)

/** Samples viz has of one group, in windows small enough to be answered. */
async function count(g) {
  let n = 0
  const windowMs = 15 * 60_000
  for (let to = end; to > end - steps * step; to -= windowMs) {
    const from = Math.max(to - windowMs, end - steps * step)
    const q = new URL(`${base}/api/v1/query`)
    q.searchParams.set('query', `sum(count_over_time({run="${run}",group="g${g}"}[${Math.round((to - from) / 1000)}s]))`)
    q.searchParams.set('time', String(to / 1000))
    for (let tries = 0; ; tries++) {
      const res = await fetch(q, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(120_000) }).catch((e) => ({ status: 0, text: async () => String(e.message) }))
      const text = await res.text()
      if (res.status === 200) {
        n += Number(JSON.parse(text).data.result[0]?.value[1] ?? 0)
        break
      }
      if (tries >= 8) throw new Error(redact(`${res.status} ${text.slice(0, 200)}`))
      await sleep(2000)
    }
  }
  return n
}
let counted = 0
const wrong = []
for (let g = 0; g < groups; g++) {
  const n = await count(g)
  counted += n
  if (n !== GROUP * steps) wrong.push(`g${g}: ${n} of ${GROUP * steps}`)
}
say(`${counted} counted, ${sent} acknowledged${wrong.length ? `; ${wrong.join(', ')}` : ''}`)
process.exit(counted === sent ? 0 : 1)
