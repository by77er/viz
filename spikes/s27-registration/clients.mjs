// Real senders on slots a tenant never used (spike S27): Prometheus with `remote_write`, and the
// OpenTelemetry Collector with `otlphttp`, both with their default retry settings, writing to the stage.
//
//   export VIZ_TREE=… STATE=…    (as driver.mjs; the tenants are its own, in STATE/tenants.json)
//   node clients.mjs prometheus --bin <prometheus> --tenant T [--slot last] [--seconds 60]
//   node clients.mjs collector  --bin <otelcol-contrib> --tenant T [--slot last] [--seconds 60]
//
// Each chooses names that edge routes to that slot (default: the tenant's last one), runs the client for the
// given time, stops it, and compares what the client says it sent with what a query of the stage answers.
// Prometheus scrapes itself every 2 s; the Collector gets one OTLP request a second for each signal from
// here. The binaries are downloaded by whoever runs this and are never committed. Keys are read by the
// clients from 0600 files; neither is printed.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const TREE = process.env.VIZ_TREE
const STATE = process.env.STATE
if (!TREE || !STATE) throw new Error('VIZ_TREE and STATE must be set')
const lib = (f) => import(pathToFileURL(join(TREE, 'deploy', 'lib', f)).href)
const cfm = await lib('cf.mjs')
const { evaluateExports } = await lib('schemas.mjs')
const { values: [slotFor, tenantSlots, signalPool] } = evaluateExports(['slotFor', 'tenantSlots', 'signalPool'].map((name) => ({ module: 'shard/src/pool.ts', name })))

const args = process.argv.slice(2)
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`)
  return i >= 0 ? args[i + 1] : d
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const freePort = () => new Promise((ok) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address()
    s.close(() => ok(port))
  })
})
const seconds = Number(opt('seconds', '60'))
const tenant = opt('tenant')
const all = JSON.parse(readFileSync(join(STATE, 'tenants.json'), 'utf8'))
const map = all[tenant].map
const base = `https://viz-reg-gateway.${await cfm.workersSubdomain()}.workers.dev`
const slots = tenantSlots(map, tenant)
const slot = opt('slot', 'last') === 'last' ? slots.at(-1) : Number(opt('slot'))
/** Whether this job and instance go to the slot in every pool named. */
const routes = (job, instance, signals) => signals.every((s) => slotFor(s === 'metrics' ? map : signalPool(map, s), tenant, `job=${job}\u0000instance=${instance}`) === slot)

const dir = join(STATE, `client-${args[0]}-${tenant}`)
rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true, mode: 0o700 })
const keyFile = join(dir, 'key')
writeFileSync(keyFile, all[tenant].rw, { mode: 0o600 })

async function query(path) {
  for (let a = 0; ; a++) {
    const res = await fetch(base + path, { headers: { Authorization: `Bearer ${all[tenant].rw}` } })
    const text = await res.text()
    if (res.status === 200) return JSON.parse(text)
    if (a > 5) throw new Error(`${path}: ${res.status} ${text.slice(0, 200)}`)
    await sleep(2000)
  }
}
function start(bin, argv, log) {
  if (!existsSync(bin)) throw new Error(`${bin} is not there`)
  const out = openSync(log, 'w')
  // Without this shell's credentials: a client has no use for them.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLOUDFLARE_|CF_|WRANGLER_)|TOKEN|SECRET|PASSWORD/.test(k)))
  const child = spawn(bin, argv, { cwd: dir, env, stdio: ['ignore', out, out] })
  const gone = new Promise((r) => child.on('exit', (code, signal) => r(code ?? signal)))
  return { child, stop: async () => { child.kill('SIGTERM'); return gone } }
}
/** The client's own words about refusals, without the address. */
const words = (log, re) => readFileSync(log, 'utf8').split('\n').filter((l) => re.test(l)).map((l) => l.replace(/https?:\/\/[^\s"\\]+/g, '<stage>').slice(0, 420))

if (args[0] === 'prometheus') {
  const port = await freePort()
  const instance = `127.0.0.1:${port}`
  let job
  for (let i = 0; !job; i++) if (routes(`prom-${i}`, instance, ['metrics'])) job = `prom-${i}`
  writeFileSync(join(dir, 'prometheus.yml'), `global: { scrape_interval: 2s }
scrape_configs:
  - job_name: ${job}
    static_configs: [{ targets: ["${instance}"] }]
remote_write:
  - url: ${base}/api/v1/write
    authorization: { credentials_file: ${keyFile} }
`, { mode: 0o600 })
  const log = join(dir, 'prometheus.log')
  const from = Date.now()
  const p = start(opt('bin'), ['--config.file', join(dir, 'prometheus.yml'), '--storage.tsdb.path', join(dir, 'data'), '--web.listen-address', instance], log)
  const local = async (q) => Number((await (await fetch(`http://${instance}/api/v1/query?${new URLSearchParams({ query: q })}`)).json()).data.result[0]?.value[1] ?? 0)
  try {
    await sleep(seconds * 1000)
    const at = Math.floor(Date.now() / 1000) - 10 // what was scraped ten seconds ago has been sent
    // Every sample since the start, from its own storage and from the stage, compared one by one.
    const every = `/api/v1/query?${new URLSearchParams({ query: `{job="${job}"}[${at - Math.floor(from / 1000) + 1}s]`, time: String(at) })}`
    const samples = (r) => new Set(r.data.result.flatMap((x) => {
      const labels = JSON.stringify(Object.entries(x.metric).sort())
      return x.values.map(([t, v]) => `${labels} ${t} ${v}`)
    }))
    const here = samples(await (await fetch(`http://${instance}${every}`)).json())
    const there = samples(await query(every))
    const missing = [...here].filter((x) => !there.has(x))
    const extra = [...there].filter((x) => !here.has(x))
    const counters = {}
    for (const m of ['samples_total', 'samples_retried_total', 'samples_failed_total', 'samples_dropped_total']) counters[m] = await local(`sum(prometheus_remote_storage_${m})`)
    console.log(JSON.stringify({ client: 'prometheus', tenant, slot, seconds, samplesHere: here.size, samplesInViz: there.size, missing: missing.length, extra: extra.length, examples: [...missing, ...extra].slice(0, 3), counters, said: words(log, /level=(WARN|ERROR)|Failed to send|retry/i).slice(0, 6) }, null, 1))
  } finally {
    console.log('stopped:', await p.stop())
  }
} else if (args[0] === 'collector') {
  const port = await freePort()
  let service
  for (let i = 0; !service; i++) if (routes(`col-${i}`, 'c1', ['metrics', 'traces', 'logs'])) service = `col-${i}`
  writeFileSync(join(dir, 'collector.yaml'), `receivers:
  otlp:
    protocols:
      http: { endpoint: 127.0.0.1:${port} }
exporters:
  otlphttp/viz:
    endpoint: ${base}
    headers: { Authorization: "Bearer \${file:${keyFile}}" }
service:
  telemetry: { metrics: { level: none } }
  pipelines:
    metrics: { receivers: [otlp], exporters: [otlphttp/viz] }
    traces: { receivers: [otlp], exporters: [otlphttp/viz] }
    logs: { receivers: [otlp], exporters: [otlphttp/viz] }
`, { mode: 0o600 })
  const log = join(dir, 'collector.log')
  const c = start(opt('bin'), ['--config', join(dir, 'collector.yaml')], log)
  const attrs = (o) => Object.entries(o).map(([key, v]) => ({ key, value: { stringValue: v } }))
  const resource = { attributes: attrs({ 'service.name': service, 'service.instance.id': 'c1' }) }
  const give = async (path, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    await res.arrayBuffer()
    if (res.status !== 200) throw new Error(`the collector refused ${path}: ${res.status}`)
  }
  const given = { metrics: 0, traces: [], logs: 0 }
  try {
    for (let i = 0; i < 100; i++) {
      try {
        await fetch(`http://127.0.0.1:${port}/`)
        break
      } catch {
        await sleep(200)
      }
    }
    const from = Date.now()
    while (Date.now() < from + seconds * 1000) {
      const at = Date.now()
      const nano = String(BigInt(at) * 1_000_000n)
      const traceId = randomBytes(16).toString('hex')
      await Promise.all([
        give('/v1/metrics', { resourceMetrics: [{ resource, scopeMetrics: [{ metrics: [{ name: 'col.gauge', gauge: { dataPoints: [{ timeUnixNano: nano, asDouble: 1 }] } }] }] }] }),
        give('/v1/traces', { resourceSpans: [{ resource, scopeSpans: [{ spans: [{ traceId, spanId: randomBytes(8).toString('hex'), name: 'op', kind: 2, startTimeUnixNano: nano, endTimeUnixNano: nano }] }] }] }),
        give('/v1/logs', { resourceLogs: [{ resource, scopeLogs: [{ logRecords: [{ timeUnixNano: nano, body: { stringValue: `line ${at}` } }] }] }] }),
      ])
      given.metrics++
      given.logs++
      given.traces.push(traceId)
      await sleep(Math.max(0, at + 1000 - Date.now()))
    }
    await sleep(8000) // its queue and a retry
    const now = Math.ceil(Date.now() / 1000)
    const w = `[${now - Math.floor(from / 1000)}s]`
    const sum = (r) => r.data.result.reduce((a, x) => a + Number(x.value[1]), 0)
    const metrics = sum(await query(`/api/v1/query?${new URLSearchParams({ query: `count_over_time({__name__=~"col[._]gauge", job="${service}"}${w})`, time: String(now) })}`))
    const logs = sum(await query(`/loki/api/v1/query?${new URLSearchParams({ query: `count_over_time({service_name="${service}"}${w})`, time: `${now}000000000` })}`))
    let traces = 0
    for (const id of given.traces) {
      const res = await fetch(`${base}/api/traces/${id}`, { headers: { Authorization: `Bearer ${all[tenant].rw}`, Accept: 'application/json' } })
      await res.arrayBuffer()
      if (res.status === 200) traces++
    }
    console.log(JSON.stringify({ client: 'collector', tenant, slot, seconds, given: { metrics: given.metrics, traces: given.traces.length, logs: given.logs }, inViz: { metrics, traces, logs }, said: words(log, /retry|Exporting failed|dropp|error/i).slice(0, 8) }, null, 1))
  } finally {
    console.log('stopped:', await c.stop())
  }
} else throw new Error('see the header of this file')
