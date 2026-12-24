#!/usr/bin/env node
// Continuous traffic for an upgrade: writers of metrics, logs and traces that behave as a Prometheus,
// a Collector and a Promtail do (one request after another, the same body again until it is
// acknowledged), and readers that know what every answer must be. Run it across a deploy, a rollback
// or an interrupted deploy, and it says what was lost, what was answered wrongly, and what was refused
// and for how long. contracts/COMPATIBILITY.md promises: nothing acknowledged is lost, and an answer
// is exact or an explicit retryable error, never a short one.
//
//   node e2e/ops/traffic.mjs run    --url <origin> | --url-file <f>  --key-file <f> --out <dir> [--minutes 30]
//   node e2e/ops/traffic.mjs verify --url … --key-file <f> --out <dir>      read everything back, from the journal
//   node e2e/ops/traffic.mjs report --out <dir>                             what happened, per phase
//
// <key-file>: one key (mode 0600) with the write and read scopes (deploy/bootstrap.mjs --smoke-key-file).
// `run` stops after --minutes, or when the file <dir>/stop appears, and then verifies.
// <dir>/journal.jsonl has one line per attempt and per answer. <dir>/phases.jsonl is yours: one line
// {"at": "<ISO time>", "name": "upgrade"} for everything you do to the deployment; `report` splits the
// journal at those times.
//
// It is not a suite (it needs somebody to deploy meanwhile) and it measures this client, not viz's
// capacity: about ten requests a second.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { remoteWriteBody } from '../../deploy/lib/prw.mjs'
import { attrs, hexId, ns, redact, sleep } from '../lib/viz.mjs'

const { values: a, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    url: { type: 'string' }, 'url-file': { type: 'string' }, 'key-file': { type: 'string' }, out: { type: 'string' },
    minutes: { type: 'string', default: '30' }, every: { type: 'string', default: '1000' },
  },
})
const command = positionals[0]
if (!['run', 'verify', 'report'].includes(command) || !a.out) {
  console.error('usage: node e2e/ops/traffic.mjs run|verify|report --out <dir> [--url <origin> | --url-file <f>] [--key-file <f>] [--minutes 30]')
  process.exit(2)
}
mkdirSync(a.out, { recursive: true })
const JOURNAL = join(a.out, 'journal.jsonl')
const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const note = (o) => appendFileSync(JOURNAL, redact(JSON.stringify(o)) + '\n')

const SERIES = 100
const LINES = 20
/** How many of the newest log requests a reader counts the lines of at a time. */
const COUNTED = 600
const TRACES = 5
const SPANS = 4

let base
let key
if (command !== 'report') {
  base = new URL(a.url ?? readFileSync(a['url-file'], 'utf8').trim()).origin
  if (/^https:\/\/(viz|vis)\.bitcru\.sh$/.test(base)) throw new Error('this writes data without pause: never against production')
  if ((statSync(a['key-file']).mode & 0o077) !== 0) throw new Error(`${a['key-file']} can be read by others: chmod 600 it`)
  key = readFileSync(a['key-file'], 'utf8').trim()
}

/** One request, never thrown: `{ status (0: no answer), ms, retryAfter, text, headers }`. */
async function ask(method, path, { headers = {}, body, query } = {}) {
  const url = new URL(base + path)
  for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, String(v))
  const t = performance.now()
  try {
    const res = await fetch(url, { method, body, redirect: 'manual', signal: AbortSignal.timeout(30_000), headers: { Authorization: `Bearer ${key}`, 'User-Agent': 'viz-ops-traffic/1', ...headers } })
    const text = await res.text()
    return { status: res.status, ms: Math.round(performance.now() - t), retryAfter: res.headers.get('retry-after'), text, headers: res.headers }
  } catch (e) {
    return { status: 0, ms: Math.round(performance.now() - t), retryAfter: null, text: `${e.cause?.code ?? e.name}: ${e.message}`, headers: new Headers() }
  }
}
const vizHeaders = (h) => Object.fromEntries([...h].filter(([k]) => k.startsWith('x-viz-') || k === 'cf-ray'))

// ───────────────────────── what is written ─────────────────────────

/** Each writer makes the body of its `seq`th request at time `ts`, and says what an answer means. */
const writers = (run) => ({
  'metrics-0': metrics(run, 'metrics-0'),
  'metrics-1': metrics(run, 'metrics-1'),
  'logs-otlp': {
    signal: 'logs',
    make: (seq, ts) => ({
      path: '/v1/logs',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resourceLogs: [{ resource: { attributes: attrs({ 'service.name': `${run}-logs-otlp` }) }, scopeLogs: [{ logRecords: Array.from({ length: LINES }, (_, i) => ({ timeUnixNano: ns(ts), severityText: 'INFO', body: { stringValue: `id=${run}-otlp-${seq}-${i} ordinary line` } })) }] }] }),
    }),
  },
  'logs-loki': {
    signal: 'logs',
    make: (seq, ts) => ({
      path: '/loki/api/v1/push',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ streams: [{ stream: { service_name: `${run}-logs-loki`, level: 'info' }, values: Array.from({ length: LINES }, (_, i) => [ns(ts), `id=${run}-loki-${seq}-${i} ordinary line`]) }] }),
    }),
  },
  traces: {
    signal: 'traces',
    make: (seq, ts) => {
      const ids = Array.from({ length: TRACES }, () => hexId(16))
      const spans = ids.flatMap((traceId, k) => {
        const root = hexId(8)
        return Array.from({ length: SPANS }, (_, i) => ({ traceId, spanId: i === 0 ? root : hexId(8), ...(i ? { parentSpanId: root } : {}), name: i ? `step ${i}` : 'request', kind: 2, startTimeUnixNano: ns(ts), endTimeUnixNano: ns(ts + 40), attributes: attrs({ 'ops.seq': seq * TRACES + k }) }))
      })
      return { path: '/v1/traces', headers: { 'Content-Type': 'application/json' }, ids, body: JSON.stringify({ resourceSpans: [{ resource: { attributes: attrs({ 'service.name': `${run}-traces` }) }, scopeSpans: [{ spans }] }] }) }
    },
  },
})
function metrics(run, sender) {
  return {
    signal: 'metrics',
    make: (seq, ts) => ({
      path: '/api/v1/write',
      headers: { 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'snappy', 'X-Prometheus-Remote-Write-Version': '0.1.0' },
      body: remoteWriteBody(Array.from({ length: SERIES }, (_, i) => ({ labels: { __name__: 'ops_traffic_total', run, sender, series: String(i) }, samples: [[ts, seq]] }))),
    }),
  }
}

/** Per writer: every request it resolved, in order: `{ seq, ts, ids? }`, and the ones it gave up on. */
const acked = {}
const maybe = {}

async function writer(name, w, every, until) {
  acked[name] = []
  maybe[name] = []
  let last = 0
  for (let seq = 1; Date.now() < until(); seq++) {
    const ts = (last = Math.max(Date.now(), last + 1))
    const req = w.make(seq, ts)
    const first = Date.now()
    for (let attempt = 1; ; attempt++) {
      const at = Date.now()
      const r = await ask('POST', req.path, req)
      let refused = 0
      if (r.status === 200) refused = Number(/"rejected[A-Za-z]*"\s*:\s*"?(\d+)/.exec(r.text)?.[1] ?? 0)
      const stored = (r.status === 200 || r.status === 204) && refused === 0
      note({ k: 'w', name, seq, ts, attempt, at, status: r.status, ms: r.ms, ...(stored ? { sinceFirst: Date.now() - first, ...(req.ids ? { ids: req.ids } : {}) } : { retryAfter: r.retryAfter, text: r.text.slice(0, 200), refused, ...vizHeaders(r.headers) }) })
      if (stored) {
        acked[name].push({ seq, ts, ids: req.ids })
        break
      }
      // A sender does not retry what cannot succeed; it would be data the sender loses.
      if (![0, 429, 500, 502, 503, 504].includes(r.status) || Date.now() - first > 600_000) {
        note({ k: 'lost', name, seq, ts, status: r.status, text: r.text.slice(0, 300) })
        maybe[name].push({ seq, ts, ids: req.ids })
        break
      }
      await sleep(Math.min(Math.max(Number(r.retryAfter) || 1, 0.5), 30) * 1000)
    }
    await sleep(Math.max(0, every - (Date.now() - first)))
  }
}

// ───────────────────────── what every answer must be ─────────────────────────

const prom = (query, time) => ask('GET', '/api/v1/query', { query: { query, time: (time / 1000).toFixed(3) } })
const number = (r, pick) => {
  try {
    const v = pick(JSON.parse(r.text))
    return v === undefined ? 0 : Number(v)
  } catch {
    return NaN
  }
}

/** One check per writer: `ask()` gives the answer; `want` what it must say; `got(answer)` what it says. */
function check(run, name, done) {
  const n = done.length
  const { ts } = done[n - 1]
  const from = done[0].ts
  const window = `${ts - from + 60_000}ms`
  if (name.startsWith('metrics')) {
    const sel = `ops_traffic_total{run="${run}",sender="${name}"}`
    return [
      { what: 'every sample counted', want: n * SERIES, ask: () => prom(`sum(count_over_time(${sel}[${window}]))`, ts), got: (r) => number(r, (j) => j.data.result[0]?.value[1]) },
      { what: 'the newest value of every series', want: done[n - 1].seq * SERIES, ask: () => prom(`sum(${sel})`, ts), got: (r) => number(r, (j) => j.data.result[0]?.value[1]) },
    ]
  }
  if (name.startsWith('logs')) {
    const kind = name.slice(5)
    const some = done[Math.floor(Math.random() * n)]
    const id = `id=${run}-${kind}-${some.seq}-${Math.floor(Math.random() * LINES)} `
    // viz refuses (422) a log query that would hold more than 30,000 rows, a count included, so only the
    // newest requests are counted here; `verify` reads every line.
    const newest = done.slice(-COUNTED)
    return [
      {
        what: 'every line counted', want: newest.length * LINES,
        // From just before the first of them to a moment after the last, before the next request's lines.
        ask: () => ask('GET', '/loki/api/v1/query', { query: { query: `sum(count_over_time({service_name="${run}-${name}"}[${ts - newest[0].ts + 2}ms]))`, time: ns(ts + 1) } }),
        got: (r) => number(r, (j) => j.data.result[0]?.value[1]),
      },
      {
        what: 'one line found by its id', want: 1,
        ask: () => ask('GET', '/loki/api/v1/query_range', { query: { query: `{service_name="${run}-${name}"} |= "${id}"`, start: ns(some.ts - 1000), end: ns(some.ts + 1000), limit: 10 } }),
        got: (r) => number(r, (j) => j.data.result.reduce((s, x) => s + x.values.length, 0)),
      },
    ]
  }
  const some = done[Math.floor(Math.random() * n)]
  const k = Math.floor(Math.random() * TRACES)
  return [
    { what: 'a trace by id, whole', want: SPANS, ask: () => ask('GET', `/api/traces/${some.ids[k]}`, { headers: { Accept: 'application/json' } }), got: (r) => spanCount(r) },
    {
      what: 'one trace found by an attribute', want: 1,
      ask: () => ask('GET', '/api/search', { query: { q: `{ resource.service.name = "${run}-traces" && span.ops.seq = ${some.seq * TRACES + k} }`, start: Math.floor(some.ts / 1000) - 5, end: Math.ceil(some.ts / 1000) + 5, limit: 20 } }),
      got: (r) => number(r, (j) => (j.traces ?? []).length),
    },
  ]
}
const spanCount = (r) =>
  r.status === 404 ? 0 : number(r, (j) => new Set((j.batches ?? j.trace?.resourceSpans ?? j.resourceSpans ?? []).flatMap((b) => (b.scopeSpans ?? b.instrumentationLibrarySpans ?? []).flatMap((s) => s.spans.map((x) => x.spanId)))).size)

async function reader(run, name, every, until) {
  while (Date.now() < until()) {
    const t = Date.now()
    if (acked[name].length > 0) {
      for (const c of check(run, name, acked[name].slice())) {
        const at = Date.now()
        const r = await c.ask()
        const answered = r.status === 200 || (r.status === 404 && name === 'traces')
        const got = answered ? c.got(r) : null
        const verdict = !answered ? 'refused' : got === c.want ? 'exact' : 'WRONG'
        note({ k: 'r', name, what: c.what, at, status: r.status, ms: r.ms, verdict, ...(verdict === 'exact' ? {} : { want: c.want, got, retryAfter: r.retryAfter, text: r.text.slice(0, 300), ...vizHeaders(r.headers) }) })
        // A wrong answer is asked for again at once: does it heal, and when?
        if (verdict === 'WRONG') {
          for (let i = 0; i < 20; i++) {
            await sleep(500)
            const again = await c.ask()
            if (again.status === 200 && c.got(again) === c.want) {
              note({ k: 'healed', name, what: c.what, at, afterMs: Date.now() - at })
              break
            }
            if (i === 19) note({ k: 'not healed', name, what: c.what, at, status: again.status, got: c.got(again), want: c.want })
          }
        }
      }
    }
    await sleep(Math.max(0, every - (Date.now() - t)))
  }
}

async function health(until) {
  let was = null
  while (Date.now() < until()) {
    const at = Date.now()
    const r = await ask('GET', '/healthz')
    let release = null
    let bad = []
    try {
      const j = JSON.parse(r.text)
      release = String(j.release).slice(0, 12)
      bad = Object.entries(j.backends).filter(([, b]) => !b.ok).map(([k, b]) => `${k} ${b.status}`)
    } catch {}
    const now = `${r.status} ${release} ${bad.join(',')}`
    if (now !== was) note({ k: 'health', at, status: r.status, release, bad })
    was = now
    await sleep(1000)
  }
}

// ───────────────────────── reading it all back ─────────────────────────

/** Every acknowledged sample, line and span, each exactly once; from the journal. Resolves to a report. */
async function verify() {
  const all = lines(JOURNAL)
  const run = all.find((e) => e.k === 'start').run
  const by = (name) => all.filter((e) => e.k === 'w' && e.name === name && (e.status === 200 || e.status === 204) && e.refused === undefined)
  const patient = async (what, fn) => {
    for (let i = 0; ; i++) {
      const r = await fn()
      if (r.status === 200 || i === 20) {
        if (r.status !== 200) throw new Error(redact(`${what}: ${r.status} ${r.text.slice(0, 300)}`))
        return JSON.parse(r.text)
      }
      await sleep(1000)
    }
  }
  const out = { at: new Date().toISOString(), run }
  for (const name of Object.keys(writers(run))) {
    const done = by(name)
    if (!done.length) continue
    const from = done[0].ts
    const to = done[done.length - 1].ts
    if (name.startsWith('metrics')) {
      const sel = `ops_traffic_total{run="${run}",sender="${name}"}`
      const at = { time: (to / 1000).toFixed(3) }
      const w = `${to - from + 60_000}ms`
      const count = (await patient(name, () => ask('GET', '/api/v1/query', { query: { query: `count_over_time(${sel}[${w}])`, ...at } }))).data.result
      const sum = (await patient(name, () => ask('GET', '/api/v1/query', { query: { query: `sum_over_time(${sel}[${w}])`, ...at } }))).data.result
      const wantSum = done.reduce((s, e) => s + e.seq, 0)
      const raw = (await patient(name, () => ask('GET', '/api/v1/query', { query: { query: `ops_traffic_total{run="${run}",sender="${name}",series="7"}[${w}]`, ...at } }))).data.result[0]?.values ?? []
      const wantRaw = new Map(done.map((e) => [e.ts, e.seq]))
      out[name] = {
        requests: done.length, acknowledged: done.length * SERIES, series: count.length,
        stored: count.reduce((s, r) => s + Number(r.value[1]), 0),
        seriesWithTheRightCount: count.filter((r) => Number(r.value[1]) === done.length).length,
        seriesWithTheRightSum: sum.filter((r) => Number(r.value[1]) === wantSum).length,
        oneSeriesSampleBySample: raw.length === done.length && raw.every(([t, v]) => wantRaw.get(Math.round(t * 1000)) === Number(v)),
      }
      out[name].ok = out[name].series === SERIES && out[name].seriesWithTheRightCount === SERIES && out[name].seriesWithTheRightSum === SERIES && out[name].oneSeriesSampleBySample
    } else if (name.startsWith('logs')) {
      const kind = name.slice(5)
      const seen = new Map()
      // A minute at a time: well under the limit of 5,000 lines an answer holds.
      for (let t = from; t <= to; t += 60_000) {
        const j = await patient(name, () => ask('GET', '/loki/api/v1/query_range', { query: { query: `{service_name="${run}-${name}"}`, start: ns(t), end: ns(Math.min(t + 60_000, to + 1)), limit: 5000, direction: 'forward' } }))
        for (const s of j.data.result) for (const [, line] of s.values) seen.set(/id=(\S+)/.exec(line)[1], (seen.get(/id=(\S+)/.exec(line)[1]) ?? 0) + 1)
      }
      const want = done.flatMap((e) => Array.from({ length: LINES }, (_, i) => `${run}-${kind}-${e.seq}-${i}`))
      out[name] = { requests: done.length, acknowledged: want.length, stored: [...seen.values()].reduce((x, y) => x + y, 0), missing: want.filter((id) => !seen.has(id)).length, twice: [...seen.values()].filter((c) => c > 1).length }
      out[name].ok = out[name].missing === 0 && out[name].twice === 0
    } else {
      const ids = done.flatMap((e) => e.ids)
      const queue = [...ids]
      const bad = []
      await Promise.all(Array.from({ length: 8 }, async () => {
        for (let id = queue.pop(); id; id = queue.pop()) {
          let r
          for (let i = 0; i < 20; i++) {
            r = await ask('GET', `/api/traces/${id}`, { headers: { Accept: 'application/json' } })
            if (r.status === 200 || r.status === 404) break
            await sleep(1000)
          }
          const got = spanCount(r)
          if (got !== SPANS) bad.push({ id, status: r.status, got })
        }
      }))
      out[name] = { requests: done.length, acknowledged: ids.length * SPANS, traces: ids.length, incomplete: bad.length, examples: bad.slice(0, 5), ok: bad.length === 0 }
    }
  }
  out.ok = Object.values(out).every((v) => typeof v !== 'object' || v.ok)
  appendFileSync(join(a.out, 'verify.jsonl'), JSON.stringify(out) + '\n')
  return out
}

// ───────────────────────── what happened, per phase ─────────────────────────

function report() {
  const all = lines(JOURNAL)
  const start = all.find((e) => e.k === 'start').at
  const end = Math.max(...all.filter((e) => e.at).map((e) => e.at))
  const phases = [{ at: start, name: 'before' }, ...lines(join(a.out, 'phases.jsonl')).map((p) => ({ ...p, at: Date.parse(p.at) }))].sort((x, y) => x.at - y.at)
  const q = (xs, p) => (xs.length ? [...xs].sort((x, y) => x - y)[Math.min(xs.length - 1, Math.ceil(p * xs.length) - 1)] : null)
  const tally = (xs, f) => xs.reduce((o, x) => ({ ...o, [f(x)]: (o[f(x)] ?? 0) + 1 }), {})
  const rows = phases.map((p, i) => {
    const to = phases[i + 1]?.at ?? end + 1
    const mine = all.filter((e) => e.at >= p.at && e.at < to)
    const w = mine.filter((e) => e.k === 'w')
    const r = mine.filter((e) => e.k === 'r')
    const no = (xs) => xs.filter((e) => !(e.verdict ? e.verdict === 'exact' : e.sinceFirst !== undefined))
    const span = (xs) => (xs.length ? `${((xs[0].at - p.at) / 1000).toFixed(1)}–${((xs[xs.length - 1].at + xs[xs.length - 1].ms - p.at) / 1000).toFixed(1)} s` : null)
    return {
      phase: p.name, seconds: Math.round((to - p.at) / 1000),
      writes: w.length, acknowledged: w.filter((e) => e.sinceFirst !== undefined).length, notAcknowledged: tally(no(w), (e) => `${e.name} ${e.status}`), writesRefusedBetween: span(no(w)),
      slowestRequestUntilAcknowledged: Math.max(0, ...w.map((e) => e.sinceFirst ?? 0)), writeMs: { p50: q(w.map((e) => e.ms), 0.5), p99: q(w.map((e) => e.ms), 0.99) },
      reads: r.length, exact: r.filter((e) => e.verdict === 'exact').length, wrong: r.filter((e) => e.verdict === 'WRONG').length, refusedReads: tally(r.filter((e) => e.verdict === 'refused'), (e) => `${e.name} ${e.status}`), readsRefusedBetween: span(r.filter((e) => e.verdict === 'refused')),
      readMs: { p50: q(r.map((e) => e.ms), 0.5), p99: q(r.map((e) => e.ms), 0.99) },
      health: mine.filter((e) => e.k === 'health').map((e) => `+${((e.at - p.at) / 1000).toFixed(1)} s: ${e.status} ${e.release}${e.bad.length ? ` (${e.bad.join(', ')})` : ''}`),
    }
  })
  return { rows, lost: all.filter((e) => e.k === 'lost'), wrong: all.filter((e) => e.verdict === 'WRONG'), healed: all.filter((e) => e.k === 'healed'), notHealed: all.filter((e) => e.k === 'not healed'), refusedWithoutRetryAfter: all.filter((e) => (e.k === 'w' || e.k === 'r') && [429, 503].includes(e.status) && !e.retryAfter).length }
}

if (command === 'run') {
  if (existsSync(JOURNAL)) throw new Error(`${JOURNAL} exists: give each run its own directory`)
  const run = `ops${Date.now().toString(36)}${randomBytes(2).toString('hex')}`
  note({ k: 'start', at: Date.now(), run })
  const end = Date.now() + Number(a.minutes) * 60_000
  let stopping = false
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => (stopping = true))
  const until = () => (stopping || existsSync(join(a.out, 'stop')) ? 0 : end)
  const all = writers(run)
  const every = Number(a.every)
  console.log(`run ${run}: ${Object.keys(all).join(', ')}; journal ${JOURNAL}`)
  await Promise.all([...Object.entries(all).map(([name, w]) => writer(name, w, every, until)), ...Object.keys(all).map((name) => reader(run, name, every, until)), health(until)])
  note({ k: 'stop', at: Date.now() })
  const v = await verify()
  console.log(JSON.stringify(v, null, 2))
  process.exitCode = v.ok && !lines(JOURNAL).some((e) => e.k === 'lost' || e.verdict === 'WRONG') ? 0 : 1
} else if (command === 'verify') {
  const v = await verify()
  console.log(JSON.stringify(v, null, 2))
  process.exitCode = v.ok ? 0 : 1
} else {
  const r = report()
  writeFileSync(join(a.out, 'report.json'), JSON.stringify(r, null, 2) + '\n')
  console.log(JSON.stringify(r, null, 2))
}
