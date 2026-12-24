// What released senders do with each answer (README, "What senders do with each status").
//
//   node scripts/senders/statuses.mjs <programs dir> <work dir> [seconds, default 60]
//
// A local server answers the first request of every destination with the status that the
// destination's path names, and every later one with success; a body that comes again is a retry.
// Every sender runs with its default settings and has one destination per status. Prints one row
// per sender and signal: the seconds until the same body came again, or `dropped`.
//
// The programs dir holds `prometheus`, `otelcol` (an OpenTelemetry Collector), `alloy` and
// `promtail`, as released; one that is missing is left out, and said so. The SDKs run when PYTHON
// names a Python that has the opentelemetry packages, and NODE_PATH a node_modules that has
// @opentelemetry's. The programs are run, never read: some are AGPL. The work dir is replaced.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as tcp } from 'node:net'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const [programs, workArg, secondsArg] = process.argv.slice(2)
if (!programs || !workArg) {
  console.error('usage: node scripts/senders/statuses.mjs <programs dir> <work dir> [seconds]')
  process.exit(2)
}
const work = resolve(workArg)
const seconds = Number(secondsArg ?? 60)
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })

/** The answers: a status with `Retry-After: 5`, `n` without the header (as 4xx but 429 are), `cut` a connection closed instead of an answer. */
const STATUSES = ['400', '401', '404', '413', '429', '429n', '500', '502', '503', '503n', '504', 'cut']
/** Answered so every time, not only the first: how long a sender goes on. The digits after `for` are the `Retry-After`. */
const FOR_EVER = ['503for5', '503for30']

// ── the server ──
const log = join(work, 'requests.jsonl')
const seen = new Map()
const answers = createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const hash = createHash('sha256').update(Buffer.concat(chunks)).digest('hex')
  const [, status, ...rest] = req.url.split('/')
  const dest = `${status} ${rest.join('/')}`
  const at = Date.now()
  const d = seen.get(dest) ?? { first: { hash, at }, requests: [] }
  seen.set(dest, d)
  const again = d.requests.length > 0 && hash === d.first.hash
  d.requests.push({ at, again })
  appendFileSync(log, `${JSON.stringify({ dest, at, afterFirstMs: at - d.first.at, again, agent: req.headers['user-agent'] })}\n`)
  if (d.requests.length === 1 || status.includes('for')) {
    if (status === 'cut') return req.socket.destroy()
    const wait = status.includes('for') ? status.split('for')[1] : status.endsWith('n') || /^4(?!29)/.test(status) ? null : '5'
    res.writeHead(Number.parseInt(status, 10), wait === null ? {} : { 'Retry-After': wait })
    return res.end('answered by the test\n')
  }
  const json = String(req.headers['content-type'] ?? '').includes('json')
  if (/^v1\//.test(rest.slice(1).join('/'))) res.writeHead(200, { 'Content-Type': json ? 'application/json' : 'application/x-protobuf' })
  else res.writeHead(204)
  res.end(json ? '{}' : undefined)
})
await new Promise((ok) => answers.listen(0, '127.0.0.1', ok))
const base = `http://127.0.0.1:${answers.address().port}`

const freePort = () =>
  new Promise((ok) => {
    const s = tcp().listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => ok(port))
    })
  })
const port = {}
for (const name of ['prometheus', 'otelcol', 'alloy', 'alloyOtlp', 'promtail']) port[name] = await freePort()

// ── the senders' files: one destination per status, everything else left at each sender's default ──
const each = (f, by = '\n') => STATUSES.map(f).join(by)
const file = (name, text) => {
  writeFileSync(join(work, name), text)
  return join(work, name)
}
const lines = file('app.log', '')
const SENDERS = {
  prometheus: () => ['prometheus', [`--config.file=${file('prometheus.yml', `
scrape_configs: [{ job_name: self, static_configs: [{ targets: ['127.0.0.1:${port.prometheus}'] }] }]
global: { scrape_interval: 15s }
remote_write:
${each((s) => `  - { name: 's${s}', url: '${base}/${s}/prometheus/write' }`)}
`)}`, `--storage.tsdb.path=${join(work, 'tsdb')}`, `--web.listen-address=127.0.0.1:${port.prometheus}`]],
  otelcol: () => ['otelcol', ['--config', file('otelcol.yaml', `
receivers: { otlp: { protocols: { http: { endpoint: '127.0.0.1:${port.otelcol}' } } } }
exporters:
${each((s) => `  otlp_http/s${s}: { endpoint: '${base}/${s}/collector' }`)}
service:
  telemetry: { metrics: { level: none } }
  pipelines:
${['metrics', 'traces', 'logs'].map((x) => `    ${x}: { receivers: [otlp], exporters: [${each((s) => `otlp_http/s${s}`, ', ')}] }`).join('\n')}
`)]],
  alloy: () => ['alloy', ['run', '--disable-reporting', `--server.http.listen-addr=127.0.0.1:${port.alloy}`, `--storage.path=${join(work, 'alloy')}`, file('alloy.alloy', `
prometheus.scrape "self" {
  targets    = [{ __address__ = "127.0.0.1:${port.alloy}", job = "alloy" }]
  forward_to = [${each((s) => `prometheus.remote_write.s${s}.receiver`, ', ')}]
}
${each((s) => `prometheus.remote_write "s${s}" { endpoint { url = "${base}/${s}/alloy/write" } }`)}
otelcol.receiver.otlp "in" {
  http { endpoint = "127.0.0.1:${port.alloyOtlp}" }
  output {
${['metrics', 'traces', 'logs'].map((x) => `    ${x} = [${each((s) => `otelcol.exporter.otlphttp.s${s}.input`, ', ')}]`).join('\n')}
  }
}
${each((s) => `otelcol.exporter.otlphttp "s${s}" { client { endpoint = "${base}/${s}/alloy" } }`)}
loki.source.file "f" {
  targets    = [{ __path__ = "${lines}", job = "alloy" }]
  forward_to = [${each((s) => `loki.write.s${s}.receiver`, ', ')}]
}
${each((s) => `loki.write "s${s}" { endpoint { url = "${base}/${s}/alloy/push" } }`)}
`)]],
  promtail: () => ['promtail', [`-config.file=${file('promtail.yaml', `
server: { http_listen_address: 127.0.0.1, http_listen_port: ${port.promtail}, grpc_listen_address: 127.0.0.1, grpc_listen_port: 0 }
positions: { filename: ${join(work, 'positions.yaml')} }
clients:
${each((s) => `  - { name: 's${s}', url: '${base}/${s}/promtail/push' }`)}
scrape_configs: [{ job_name: files, static_configs: [{ targets: [localhost], labels: { job: p, __path__: '${lines}' } }] }]
`)}`]],
}

const running = []
function start(name, command, args) {
  const out = openSync(join(work, `${name}.log`), 'w')
  const p = spawn(command, args, { stdio: ['ignore', out, out] })
  p.on('error', (e) => console.log(`${name}: did not start (${e.message})`))
  p.on('exit', (code) => {
    if (code) console.log(`${name}: ended with ${code}; see ${join(work, `${name}.log`)}`)
  })
  running.push(p)
}
for (const [name, plan] of Object.entries(SENDERS)) {
  if (!existsSync(join(programs, name))) console.log(`${name}: not in ${programs}, left out`)
  else {
    const [program, args] = plan()
    start(name, join(programs, program), args)
  }
}
const here = new URL('.', import.meta.url).pathname
const all = [...STATUSES, ...FOR_EVER].join(',')
if (process.env.PYTHON) start('python', process.env.PYTHON, [join(here, 'sdk.py'), base, all, String(seconds)])
else console.log('python SDK: PYTHON is not set, left out')
if (process.env.NODE_PATH) start('node', process.execPath, [join(here, 'sdk.cjs'), base, all, String(seconds)])
else console.log('node SDK: NODE_PATH is not set, left out')

// One item of each signal for the two that receive OTLP, and one line for the two that read a file.
await sleep(8000)
appendFileSync(lines, 'one line\n')
const now = `${Date.now()}000000`
const items = {
  traces: { resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: '5b8efff798038103d269b633813fc60c', spanId: 'eee19b7ec3c1b174', name: 'x', kind: 1, startTimeUnixNano: now, endTimeUnixNano: now }] }] }] },
  logs: { resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: now, body: { stringValue: 'x' } }] }] }] },
  metrics: { resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: 'g', gauge: { dataPoints: [{ asDouble: 1, timeUnixNano: now }] } }] }] }] },
}
for (const [name, p] of [['otelcol', port.otelcol], ['alloy', port.alloyOtlp]]) {
  if (!existsSync(join(programs, name))) continue
  for (const [signal, body] of Object.entries(items)) {
    const r = await fetch(`http://127.0.0.1:${p}/v1/${signal}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch((e) => ({ status: e.message }))
    if (r.status !== 200) console.log(`${name}: did not take ${signal}: ${r.status}`)
  }
}
await sleep(seconds * 1000)
for (const p of running) p.kill()
await sleep(3000)
for (const p of running) if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL')
answers.closeAllConnections()
answers.close()

// ── the table ──
const table = new Map()
for (const [dest, d] of seen) {
  const [status, sender] = dest.split(' ')
  const row = table.get(sender) ?? {}
  table.set(sender, row)
  const first = d.requests[0].at
  const again = d.requests.filter((r) => r.again)
  if (status.includes('for')) row[status] = `${again.length + 1} requests in ${((d.requests.at(-1).at - first) / 1000).toFixed(1)} s`
  else row[status] = again.length > 0 ? `${((again[0].at - first) / 1000).toFixed(1)} s` : 'dropped'
}
const columns = [...STATUSES, ...FOR_EVER]
console.log(`| Sender | ${columns.join(' | ')} |`)
console.log(`|---|${columns.map(() => '---').join('|')}|`)
for (const [sender, row] of [...table].sort()) console.log(`| ${sender} | ${columns.map((s) => row[s] ?? '').join(' | ')} |`)
writeFileSync(join(work, 'table.json'), JSON.stringify(Object.fromEntries(table), null, 1))
if (table.size === 0) process.exitCode = 1
