// Do released senders, set up as the "Send data" page prints it, keep their data through a bad connection to a viz
// whose buffer is full now and then? (README, "Keeping a sender's data")
//
//   node scripts/senders/trial.mjs <origin of a viz> <file with a key: write, read> <programs dir> <work dir> [seconds, default 60]
//
// Every sender reaches viz through a server of its own here. For the given time that server spoils every third request:
// it answers 429 itself, or closes the connection before viz sees the request, or passes the request on and closes the
// connection instead of giving viz's answer. Meanwhile floods of metrics, spans and log lines fill viz's buffers, so that
// viz itself refuses requests with 503 (in a local viz with small ones; the README says how that was made). Then all stop,
// the senders get time to catch up, and what each had is compared with what viz answers to queries: one row per sender,
// with how much is missing and how much is there twice.
//
// The programs dir is that of statuses.mjs, PYTHON and NODE_PATH too: the applications beside this file run with
// OpenTelemetry's own zero-code start. The programs are run, never read: some are AGPL. The work dir is replaced.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as tcp } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const [origin, keyFile, programs, workArg, secondsArg] = process.argv.slice(2)
if (!workArg) {
  console.error('usage: node scripts/senders/trial.mjs <origin> <key file> <programs dir> <work dir> [seconds]')
  process.exit(2)
}
const key = readFileSync(keyFile, 'utf8').trim()
const work = resolve(workArg)
const seconds = Number(secondsArg ?? 60)
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true, mode: 0o700 })
const here = new URL('.', import.meta.url).pathname
const run = `t${randomBytes(4).toString('hex')}`
const auth = { Authorization: `Bearer ${key}` }

// ── the bad connection: a server per sender ──
let bad = true
const FAULTS = ['429', 'cut', 'lost']
const HOP = /^(host|connection|content-length|transfer-encoding|expect|keep-alive)$/
const ways = {}
const servers = []
async function wayTo(sender) {
  const seen = { requests: 0, 429: 0, cut: 0, lost: 0, full: 0, other: {} }
  const s = createServer(async (req, res) => {
    const body = Buffer.concat(await req.toArray())
    const n = seen.requests++
    const fault = bad && n % 3 === 1 ? FAULTS[((n - 1) / 3) % 3] : null
    if (fault) seen[fault]++
    if (fault === '429') return res.writeHead(429, { 'Retry-After': '1' }).end('answered by the test\n')
    if (fault === 'cut') return req.socket.destroy()
    let r, answer
    try {
      r = await fetch(origin + req.url, { method: req.method, headers: Object.fromEntries(Object.entries(req.headers).filter(([h]) => !HOP.test(h))), body })
      answer = Buffer.from(await r.arrayBuffer())
    } catch {
      return req.socket.destroy()
    }
    if (r.status === 503 && /buffer is full/.test(answer)) seen.full++
    else if (r.status >= 300) {
      const what = `${r.status} ${String(answer).trim().slice(0, 160)}`
      seen.other[what] = (seen.other[what] ?? 0) + 1
    }
    if (fault === 'lost') return req.socket.destroy()
    res.writeHead(r.status, Object.fromEntries([...r.headers].filter(([h]) => /^(content-type|retry-after|x-prometheus-.*)$/.test(h)))).end(answer)
  })
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok))
  servers.push(s)
  ways[sender] = seen
  return `http://127.0.0.1:${s.address().port}`
}

// ── the senders, with the page's own files ──
const page = await (await fetch(`${origin}/docs/ingest.md`)).text()
/** The one file of the page that names viz and holds `containing`, with viz's address replaced by the sender's own way to it. */
const printed = async (language, containing, sender) => {
  const found = [...page.matchAll(new RegExp(`\`\`\`${language}[^\\n]*\\n([\\s\\S]*?)\`\`\``, 'g'))].map((m) => m[1]).filter((s) => containing.test(s) && s.includes(origin))
  if (found.length !== 1) throw new Error(`the page has ${found.length} ${language} files that name ${origin} and hold ${containing}; it should have one`)
  return found[0].replaceAll(origin, await wayTo(sender))
}
const file = (name, text) => {
  mkdirSync(dirname(join(work, name)), { recursive: true })
  writeFileSync(join(work, name), text, { mode: 0o600 })
  return join(work, name)
}
const freePort = () =>
  new Promise((ok) => {
    const s = tcp().listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => ok(port))
    })
  })
const running = []
function start(name, command, args, env = {}) {
  const out = openSync(join(work, `${name}.log`), 'w')
  const p = spawn(command, args, { cwd: work, stdio: ['ignore', out, out], env: { PATH: process.env.PATH, HOME: work, VIZ_KEY: key, ...env } })
  p.on('error', (e) => console.log(`${name}: did not start (${e.message})`))
  p.on('exit', (code) => code && console.log(`${name}: ended with ${code}; see ${join(work, `${name}.log`)}`))
  running.push(p)
}
const has = (name) => existsSync(join(programs, name)) || console.log(`${name}: not in ${programs}, left out`)
const keyAt = file('viz-key', key)
const port = {}
for (const name of ['prometheus', 'otelcol', 'alloy', 'alloyOtlp', 'promtail']) port[name] = await freePort()
const lines = file('app.log', '')
const senders = []

// ── what viz answers to queries ──
const inSeconds = (ms) => Math.floor(ms / 1000)
async function get(at, path, query, headers) {
  const r = await fetch(`${at}${path}?${new URLSearchParams(query)}`, { headers })
  const text = await r.text()
  if (r.status !== 200) throw new Error(`${path} ${query.query ?? query.q}: ${r.status} ${text.slice(0, 200)}`)
  return JSON.parse(text)
}
/** What `ask` answers for every 5 seconds since the start, together: a query reads all of the files that it touches, and the floods below are in the same ones. */
const began = inSeconds(Date.now())
const everywhere = async (ask) => {
  const all = []
  for (let t = began; t <= inSeconds(Date.now()); t += 5) all.push(...(await ask(t, t + 5)))
  return all
}
/** The log lines of a selector. */
const logs = (query) =>
  everywhere(async (from, to) => {
    const r = await get(origin, '/loki/api/v1/query_range', { query, start: String(from), end: String(to), limit: '5000', direction: 'forward' }, auth)
    return r.data.result.flatMap((s) => s.values.map(([, line]) => line))
  })
/** Every raw sample of a selector up to `time`: its labels, its time in milliseconds and its value. */
const samples = async (at, query, time, headers = auth) => {
  const r = await get(at, '/api/v1/query', { query: `${query}[30m]`, time: String(time) }, headers)
  return r.data.result.flatMap(({ metric, values }) => values.map(([t, v]) => ({ series: JSON.stringify(Object.entries(metric).sort()), ms: Math.round(t * 1000), value: Number(v) })))
}
/** The names of a service's spans, each as often as it is stored. */
const spans = (service) =>
  everywhere(async (from, to) => {
    const r = await get(origin, '/api/metrics/query', { q: `{ resource.service.name = "${service}" } | count_over_time() by (name)`, start: String(from), end: String(to) }, auth)
    return (r.series ?? []).flatMap((s) => Array(Number(s.value ?? s.samples?.[0]?.value ?? 0)).fill(s.labels.find((l) => l.key === 'name').value.stringValue))
  })

if (has('prometheus')) {
  const remoteWrite = await printed('yaml', /remote_write:/, 'Prometheus')
  start('prometheus', join(programs, 'prometheus'), [
    `--config.file=${file('prometheus.yml', `global: { scrape_interval: 2s, scrape_timeout: 1s }\nscrape_configs: [{ job_name: ${run}-prometheus, static_configs: [{ targets: ['127.0.0.1:${port.prometheus}'] }] }]\n${remoteWrite.replace('/etc/prometheus/viz-key', keyAt)}`)}`,
    `--storage.tsdb.path=${join(work, 'tsdb')}`, `--web.listen-address=127.0.0.1:${port.prometheus}`,
  ])
  // It scrapes itself. What it kept until a moment after the bad time is what viz must have.
  let end
  const all = (at, headers) => samples(at, `{job="${run}-prometheus"}`, (end ??= inSeconds(Date.now()) - 1), headers).then((l) => l.map((s) => `${s.series} ${s.ms} ${s.value}`))
  senders.push({ name: 'Prometheus', what: 'samples', sent: () => all(`http://127.0.0.1:${port.prometheus}`, {}), stored: () => all(origin) })
}

/** For the two that take OTLP: order `i` is a span, a log record and a point, each in a request of its own. */
function takesOtlp(name, sender, at) {
  const service = `${run}-${name}`
  const resource = { attributes: [{ key: 'service.name', value: { stringValue: service } }] }
  const sent = []
  const send = async (i) => {
    const t = `${Date.now()}000000`
    const bodies = {
      traces: { resourceSpans: [{ resource, scopeSpans: [{ spans: [{ traceId: randomBytes(16).toString('hex'), spanId: randomBytes(8).toString('hex'), name: `order ${i}`, kind: 1, startTimeUnixNano: t, endTimeUnixNano: t }] }] }] },
      logs: { resourceLogs: [{ resource, scopeLogs: [{ logRecords: [{ timeUnixNano: t, body: { stringValue: `order ${i}` } }] }] }] },
      metrics: { resourceMetrics: [{ resource, scopeMetrics: [{ metrics: [{ name: 'order', gauge: { dataPoints: [{ asInt: String(i), timeUnixNano: t }] } }] }] }] },
    }
    for (const [signal, body] of Object.entries(bodies)) {
      const r = await fetch(`${at}/v1/${signal}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch((e) => ({ status: e.message }))
      if (r.status === 200) sent.push(`${signal} order ${i}`)
      else console.log(`${sender}: did not take ${signal} ${i}: ${r.status}`)
    }
  }
  const stored = async () => [
    ...(await spans(service)).map((n) => `traces ${n}`),
    ...(await logs(`{service_name="${service}"}`)).map((l) => `logs ${l}`),
    ...(await samples(origin, `order{job="${service}"}`, inSeconds(Date.now()) + 1)).map((s) => `metrics order ${s.value}`),
  ]
  senders.push({ name: sender, what: 'spans, records and points', send, sent: () => sent, stored })
}
if (has('otelcol')) {
  const config = await printed('yaml', /otlp_http\/viz/, 'OpenTelemetry Collector')
  const ours = `receivers: { otlp: { protocols: { grpc: { endpoint: '127.0.0.1:0' }, http: { endpoint: '127.0.0.1:${port.otelcol}' } } } }\nservice: { telemetry: { metrics: { level: none } } }\n`
  start('otelcol', join(programs, 'otelcol'), ['--config', file('otelcol.yaml', config), '--config', file('ours.yaml', ours)])
  takesOtlp('otelcol', 'OpenTelemetry Collector', `http://127.0.0.1:${port.otelcol}`)
}
const readsLines = (sender, job) => senders.push({ name: sender, what: 'log lines', sent: () => readFileSync(lines, 'utf8').split('\n').slice(0, -1), stored: () => logs(`{job="${job}"}`) })
if (has('alloy')) {
  file('alloy/metrics.alloy', await printed('alloy', /prometheus\.remote_write/, 'Alloy, prometheus.remote_write'))
  file('alloy/otlp.alloy', await printed('alloy', /otelcol\.exporter\.otlphttp/, 'Alloy, otelcol.exporter.otlphttp'))
  file('alloy/logs.alloy', await printed('alloy', /loki\.write/, 'Alloy, loki.write'))
  file('alloy/ours.alloy', `
prometheus.scrape "self" {
  targets         = [{ __address__ = "127.0.0.1:${port.alloy}", job = "${run}-alloy" }]
  scrape_interval = "2s"
  scrape_timeout  = "1s"
  forward_to      = [prometheus.remote_write.viz.receiver]
}
otelcol.receiver.otlp "in" {
  http { endpoint = "127.0.0.1:${port.alloyOtlp}" }
  output {
    metrics = [otelcol.exporter.otlphttp.viz.input]
    logs    = [otelcol.exporter.otlphttp.viz.input]
    traces  = [otelcol.exporter.otlphttp.viz.input]
  }
}
loki.source.file "app" {
  targets    = [{ __path__ = "${lines}", job = "${run}-alloy" }]
  forward_to = [loki.write.viz.receiver]
}
`)
  start('alloy', join(programs, 'alloy'), ['run', '--disable-reporting', `--server.http.listen-addr=127.0.0.1:${port.alloy}`, `--storage.path=${join(work, 'alloy-data')}`, join(work, 'alloy')])
  takesOtlp('alloy-otlp', 'Alloy, otelcol.exporter.otlphttp', `http://127.0.0.1:${port.alloyOtlp}`)
  readsLines('Alloy, loki.write', `${run}-alloy`)
  // Alloy keeps no samples to compare with. It scrapes every 2 s, so one that is missing leaves a gap in `up`.
  senders.push({ name: 'Alloy, prometheus.remote_write', what: 'scrapes, by the gaps in `up`', scrapes: () => samples(origin, `up{job="${run}-alloy"}`, inSeconds(Date.now()) + 1) })
}
if (has('promtail')) {
  const clients = await printed('yaml', /\/loki\/api\/v1\/push/, 'Promtail')
  start('promtail', join(programs, 'promtail'), [`-config.file=${file('promtail.yaml', `server: { http_listen_address: 127.0.0.1, http_listen_port: ${port.promtail}, grpc_listen_address: 127.0.0.1, grpc_listen_port: 0 }
positions: { filename: ${join(work, 'positions.yaml')} }
scrape_configs: [{ job_name: files, static_configs: [{ targets: [localhost], labels: { job: ${run}-promtail, __path__: '${lines}' } }] }]
${clients.replace('/etc/promtail/viz-key', keyAt)}`)}`])
  readsLines('Promtail', `${run}-promtail`)
}

const EVERY_MS = 400
const count = Math.ceil((seconds * 1000) / EVERY_MS)
/** An application with an SDK: started as its documentation says, with the variables that name where to send. */
async function application(sender, name, command, args, env) {
  const service = `${run}-${name}`
  start(name, command, [...args, String(count), String(EVERY_MS)], {
    ...env, OTEL_SERVICE_NAME: service, OTEL_EXPORTER_OTLP_ENDPOINT: await wayTo(sender), OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
    OTEL_EXPORTER_OTLP_HEADERS: `Authorization=Bearer%20${key}`, OTEL_METRIC_EXPORT_INTERVAL: '5000',
  })
  const orders = (list, signal) => list.filter((x) => /^order \d+$/.test(x)).map((x) => `${signal} ${x}`)
  senders.push({
    name: sender, what: 'spans and lines, and their count',
    sent: () => [...Array(count).keys()].flatMap((i) => [`traces order ${i}`, `logs order ${i}`]).concat(`count ${count}`),
    stored: async () => [
      ...orders(await spans(service), 'traces'), ...orders(await logs(`{service_name="${service}"}`), 'logs'),
      ...(await samples(origin, `shop_orders_total{job="${service}"}`, inSeconds(Date.now()) + 1)).map((s) => s.value).sort((a, b) => a - b).slice(-1).filter((n) => n >= count).map((n) => `count ${n}`),
    ],
  })
}
if (process.env.NODE_PATH) await application('Node.js SDK', 'node', process.execPath, ['--require', '@opentelemetry/auto-instrumentations-node/register', join(here, 'app.cjs')], { NODE_PATH: process.env.NODE_PATH, OTEL_LOG_LEVEL: 'warn', OTEL_NODE_RESOURCE_DETECTORS: 'env' })
else console.log('Node.js SDK: NODE_PATH is not set, left out')
if (process.env.PYTHON) await application('Python SDK', 'python', join(dirname(process.env.PYTHON), 'opentelemetry-instrument'), [process.env.PYTHON, join(here, 'app.py')], {})
else console.log('Python SDK: PYTHON is not set, left out')

// ── the floods: in the first 5 of every 12 seconds, eight senders of each signal push about 256 KiB at a time, again until viz takes it ──
const pad = () => randomBytes(2_000).toString('hex')
const attribute = (key, stringValue) => ({ key, value: { stringValue } })
const times64 = (f) => Array.from({ length: 64 }, (_, k) => f(k))
// The same series in every request: a batch holds their labels again, which fills the buffer, and the tenant's active series stay few.
// One text in every span: it fills the buffer as well, and the files that are searched for the senders' spans stay small.
const pads = times64(pad)
const FLOODS = {
  metrics: ['/v1/metrics', (job, t) => ({ resourceMetrics: [{ resource: { attributes: [attribute('service.name', job)] }, scopeMetrics: [{ metrics: [{ name: 'flood', gauge: { dataPoints: times64((k) => ({ attributes: [attribute('pad', pads[k])], asInt: '1', timeUnixNano: `${t}000000` })) } }] }] }] })],
  spans: ['/v1/traces', (job, t) => ({ resourceSpans: [{ resource: { attributes: [attribute('service.name', job)] }, scopeSpans: [{ spans: times64(() => ({ traceId: randomBytes(16).toString('hex'), spanId: randomBytes(8).toString('hex'), name: 'flood', kind: 1, startTimeUnixNano: `${t}000000`, endTimeUnixNano: `${t}000000`, attributes: [attribute('pad', pads[0])] })) }] }] })],
  'log lines': ['/loki/api/v1/push', (job, t) => ({ streams: [{ stream: { job }, values: times64((k) => [`${t}${String(k).padStart(6, '0')}`, pad()]) }] })],
}
const flood = Object.fromEntries(Object.keys(FLOODS).map((what) => [what, { stored: 0, full: 0 }]))
const beginning = Date.now()
const flooders = Object.entries(FLOODS).flatMap(([what, [path, body]]) => Array.from({ length: 8 }, async (_, j) => {
  while (bad) {
    while (bad && (Date.now() - beginning) % 12_000 > 5_000) await sleep(100)
    const push = { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body(`${run}-flood-${j}`, Date.now())) }
    for (;;) {
      const status = await fetch(`${origin}${path}`, push).then(async (r) => (await r.text(), r.status), () => 0)
      if (status === 200 || status === 204) break
      if (status === 503) flood[what].full++
      await sleep(200)
    }
    flood[what].stored++
  }
}))

// ── the bad time ──
await sleep(5_000)
const from = Date.now()
for (let i = 0; i < count; i++) {
  appendFileSync(lines, `order ${i}\n`)
  await Promise.all(senders.filter((s) => s.send).map((s) => s.send(i)))
  await sleep(Math.max(0, from + (i + 1) * EVERY_MS - Date.now()))
}
bad = false
await Promise.all(flooders)
const over = Date.now()

// ── what each had, and what viz has ──
const tally = (list) => list.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map())
async function compare(s) {
  if (s.scrapes) {
    const at = (await s.scrapes()).map((x) => x.ms).sort((a, b) => a - b)
    const missing = at.slice(1).reduce((n, t, i) => n + Math.round((t - at[i]) / 2_000) - 1, 0)
    return { sent: at.length + missing, missing, twice: at.length - new Set(at).size, waiting: !(at.at(-1) > over) }
  }
  const [sent, stored] = [tally(await s.sent()), tally(await s.stored())]
  const missing = [...sent.keys()].filter((x) => !stored.has(x))
  return { sent: sent.size, missing: missing.length, first: missing.slice(0, 3), twice: [...stored].filter(([x, n]) => n > (sent.get(x) ?? 0)).length, waiting: missing.length > 0 }
}
const rows = []
for (const s of senders) {
  let r
  for (const end = Date.now() + 120_000; ; await sleep(3_000)) {
    r = await compare(s).catch((e) => ({ sent: '?', missing: '?', twice: '?', error: e.message, waiting: true }))
    if (!r.waiting || Date.now() > end) break
  }
  rows.push({ sender: s.name, what: s.what, ...r, way: ways[s.name] })
}
for (const p of running) p.kill()
await sleep(3_000)
for (const p of running) if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL')
for (const s of servers) {
  s.closeAllConnections()
  s.close()
}
writeFileSync(join(work, 'trial.json'), JSON.stringify({ seconds, flood, rows }, null, 1))
console.log(`the floods, in requests of about 256 KiB: ${Object.entries(flood).map(([what, n]) => `${what} ${n.stored} stored, ${n.full} times 503`).join('; ')}\n`)
console.log('| Sender | It had | Requests | 503, buffer full | 429 | Cut | Answer lost | Missing in viz | There twice |\n|---|---|---|---|---|---|---|---|---|')
for (const r of rows) console.log(`| ${r.sender} | ${r.sent} ${r.what} | ${r.way.requests} | ${r.way.full} | ${r.way[429]} | ${r.way.cut} | ${r.way.lost} | ${r.missing} | ${r.twice} |`)
for (const r of rows) if (r.missing || r.twice || r.error || Object.keys(r.way.other).length) console.log(`${r.sender}: ${JSON.stringify({ first: r.first, error: r.error, otherAnswers: r.way.other })}`)
process.exitCode = rows.length > 0 && rows.every((r) => r.missing === 0 && r.twice === 0) ? 0 : 1
