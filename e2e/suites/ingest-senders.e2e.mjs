// Real senders, configured with the snippets of the served "Send data" page as they stand there (only
// where the key is kept is ours), each sending for a while; what is stored is compared with what the
// sender had. They are programs this repository does not carry: name a directory with those you have.
//   VIZ_E2E_SENDERS=~/senders node e2e/run.mjs … --only ingest-senders
// It may hold `prometheus` (3.x), `otelcol` (any build of the OpenTelemetry Collector with the otlp
// receiver and the otlp_http exporter, 0.144 or newer), `alloy` and `promtail`. A missing one is skipped. They are only
// run here, never copied from (AGENTS.md, "Licensing").
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { attrs, cleanup, eventually, hexId, http, mint, ns, ok, onCleanup, prom, redact, runId, sleep, target, tempo } from '../lib/viz.mjs'
import { linesOf, logsOf, metricsOf, spansOf, tracesOf } from '../lib/ingest.mjs'

after(cleanup)

const programs = process.env.VIZ_E2E_SENDERS
const needs = (name) => (programs && existsSync(join(programs, name)) ? false : `needs VIZ_E2E_SENDERS to name a directory with ${name}`)
let key, dir, page
before(async () => {
  if (!programs) return
  dir = mkdtempSync(join(tmpdir(), 'viz-e2e-senders-')) // mode 0700
  onCleanup('the senders\' files', () => rmSync(dir, { recursive: true, force: true }))
  key = (await mint(['write', 'read'], { name: `e2e senders ${runId}` })).key
  writeFileSync(join(dir, 'viz-key'), key, { mode: 0o600 })
  page = ok(await http('GET', '/docs/ingest.md'), 200).text
})

/** The snippets of the page that name one of its paths or exporters, as a reader would copy them. */
const documented = (language, containing) => {
  const found = [...page.matchAll(new RegExp(`\`\`\`${language}[^\\n]*\\n([\\s\\S]*?)\`\`\``, 'g'))].map((m) => m[1]).filter((s) => containing.test(s))
  assert.equal(found.length, 1, `one ${language} snippet on the page with ${containing}`)
  assert.ok(found[0].includes(target().url), 'the snippet names this deployment')
  return found[0]
}
const freePort = () => new Promise((done) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)) }) })
const file = (name, text) => { const path = join(dir, name); writeFileSync(path, text); return path }
/** Starts a program with the key where the page says it is (`VIZ_KEY`), and stops it at the end. */
async function start(name, args, readyUrl) {
  const log = join(dir, `${name}.log`)
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('VIZ_E2E_')))
  const child = spawn(join(programs, name), args, { cwd: dir, env: { ...env, VIZ_KEY: key }, stdio: ['ignore', openSync(log, 'a'), openSync(log, 'a')] })
  const ended = new Promise((r) => child.on('exit', r))
  onCleanup(name, async () => {
    const late = setTimeout(() => child.kill('SIGKILL'), 10_000)
    child.kill('SIGTERM')
    await ended
    clearTimeout(late)
  })
  const said = () => redact(readFileSync(log, 'utf8')).replaceAll(target().hostname, '<the deployment>').split('\n').slice(-15).join('\n')
  await eventually(`${name} to be ready`, async () => {
    if (child.exitCode !== null) throw new Error(`it ended with ${child.exitCode}: ${said()}`)
    return (await fetch(readyUrl)).status < 500
  }, { within: 30_000, every: 500 })
  return { said }
}

const number = (s) => (s === '+Inf' ? Infinity : s === '-Inf' ? -Infinity : Number(s))
const series = (result) => Object.fromEntries(result.map(({ metric, values }) => [JSON.stringify(Object.entries(metric).sort()), values.map(([t, v]) => [Math.round(t * 1000), number(v)])]).sort(([a], [b]) => (a < b ? -1 : 1)))

/** One export of each signal through a Collector or Alloy, as a program behind it would send them; then the same three read from viz. */
async function throughOtlp(receiver, service) {
  const resource = attrs({ 'service.name': service, run: runId })
  const t = Date.now() - 2_000
  const at = (i) => `${BigInt(t) * 1_000_000n + BigInt(i)}`
  const traceId = hexId(16)
  const root = hexId(8)
  const spans = [{ traceId, spanId: root, name: 'GET /a', kind: 2, startTimeUnixNano: at(1), endTimeUnixNano: at(9), attributes: attrs({ 'http.route': '/a', ok: true, n: 5 }) }, { traceId, spanId: hexId(8), parentSpanId: root, name: 'db', kind: 3, startTimeUnixNano: at(2), endTimeUnixNano: at(3), status: { code: 2, message: 'zażółć' }, events: [{ timeUnixNano: at(2), name: 'retry', attributes: attrs({ n: 1 }) }] }]
  const traces = tracesOf(resource, spans, { name: 'lib', version: '1' })
  const records = Array.from({ length: 5 }, (_, i) => ({ timeUnixNano: at(i), severityNumber: 9, severityText: 'INFO', body: { stringValue: `line ${i} 🚀` }, attributes: attrs({ i }), traceId, spanId: root }))
  const metrics = [{ name: 'e2e.orders', unit: '{order}', sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints: [1, 2, 3].map((v) => ({ asInt: String(v), timeUnixNano: at(v * 1_000_000), attributes: attrs({ plan: 'pro' }) })) } }, { name: 'e2e.temperature', unit: 'Cel', gauge: { dataPoints: [{ asDouble: 21.5, timeUnixNano: at(0) }] } }]
  for (const [signal, json] of Object.entries({ metrics: metricsOf(resource, metrics), traces, logs: logsOf(resource, records) })) ok(await http('POST', `${receiver}/v1/${signal}`, { json }), 200)

  const { value: trace } = await eventually('the trace', async () => { const res = await tempo.trace(key, traceId); return res.status === 200 && res.json }, { within: 45_000 })
  assert.deepEqual(spansOf(trace), spansOf(traces))
  const { value: lines } = await eventually('the log records', async () => { const l = await linesOf(key, `{service_name="${service}"} | run="${runId}"`); return l.length === 5 && l }, { within: 45_000 })
  assert.deepEqual(lines.map((l) => [l.ns, l.line, l.labels.i, l.labels.severity_text, l.labels.trace_id]), records.map((r, i) => [r.timeUnixNano, r.body.stringValue, String(i), 'INFO', traceId]))
  const { value: points } = await eventually('the metrics', async () => { const { result } = await prom.query(key, `{job="${service}",run="${runId}"}[5m]`); return result.length === 2 && result }, { within: 45_000 })
  assert.deepEqual(points.map((r) => [r.metric.__name__, r.values.map(([s, v]) => [Math.round(s * 1000), v])]).sort(), [['e2e_orders_total', [[t + 1, '1'], [t + 2, '2'], [t + 3, '3']]], ['e2e_temperature_celsius', [[t, '21.5']]]])
}

/** A Prometheus that scrapes itself: every sample it kept over 25 seconds, read from it and from viz. */
async function sameSamples(local, job) {
  await sleep(35_000)
  const time = String(Math.floor(Date.now() / 1000) - 3)
  const query = `{job="${job}"}[25s]`
  const had = series(ok(await http('GET', `${local}/api/v1/query`, { query: { query, time } }), 200).json.data.result)
  const count = (s) => Object.values(s).reduce((n, v) => n + v.length, 0)
  assert.ok(count(had) > 1_000, `it kept ${count(had)} samples`)
  let stored
  await eventually('every sample to be stored', async () => { stored = series((await prom.query(key, query, { time })).result); return count(stored) >= count(had) }, { within: 30_000, every: 2_000 }).catch(() => {})
  const lost = Object.entries(had).flatMap(([labels, samples]) => {
    const got = new Map(stored[labels])
    return samples.filter(([t, v]) => !Object.is(got.get(t), v)).map(([t, v]) => `${labels} ${v} at ${t}`)
  })
  assert.deepEqual({ lost: lost.length, first: lost.slice(0, 3), stored: count(stored) }, { lost: 0, first: [], stored: count(had) })
}

/** Prometheus with the page's `remote_write`, scraping itself; `through` stands in for the deployment in its URL. */
async function documentedPrometheus(name, through = target().url) {
  const port = await freePort()
  const remoteWrite = documented('yaml', /remote_write:/).replace(target().url, through).replace('/etc/prometheus/viz-key', join(dir, 'viz-key'))
  const path = file(`prometheus-${name}.yml`, `global: { scrape_interval: 2s, scrape_timeout: 1s }\nscrape_configs: [{ job_name: e2e-${name}-${runId}, static_configs: [{ targets: ['127.0.0.1:${port}'] }] }]\n${remoteWrite}`)
  await start('prometheus', [`--config.file=${path}`, `--storage.tsdb.path=${join(dir, `prometheus-${name}`)}`, `--web.listen-address=127.0.0.1:${port}`], `http://127.0.0.1:${port}/-/ready`)
  return `http://127.0.0.1:${port}`
}

describe('real senders with the documented configuration', { concurrency: true }, () => {
  test('ING-95 Prometheus: every sample it scrapes is stored, with its labels, value and millisecond', { skip: needs('prometheus') }, async () => {
    await sameSamples(await documentedPrometheus('plain'), `e2e-plain-${runId}`)
  })

  test('ING-96 the OpenTelemetry Collector: spans, log records and metrics sent through it are stored as they were', { skip: needs('otelcol') }, async () => {
    const port = await freePort()
    const snippet = file('otelcol.yaml', documented('yaml', /otlp_?http\/viz/))
    const ours = file('otelcol-receiver.yaml', `receivers: { otlp: { protocols: { http: { endpoint: '127.0.0.1:${port}' } } } }\nservice: { telemetry: { metrics: { level: none } } }\n`)
    await start('otelcol', ['--config', snippet, '--config', ours], `http://127.0.0.1:${port}/`)
    await throughOtlp(`http://127.0.0.1:${port}`, 'e2e-otelcol')
  })

  test('ING-97 Grafana Alloy: what goes through its OTLP exporter and its remote_write is stored as it was', { skip: needs('alloy') }, async () => {
    const [port, ui] = [await freePort(), await freePort()]
    const config = join(dir, 'alloy')
    mkdirSync(config)
    writeFileSync(join(config, 'metrics.alloy'), documented('alloy', /prometheus\.remote_write/))
    writeFileSync(join(config, 'otlp.alloy'), documented('alloy', /otelcol\.exporter\.otlphttp/))
    writeFileSync(join(config, 'ours.alloy'), `
prometheus.scrape "self" {
  targets         = [{ __address__ = "127.0.0.1:${ui}", job = "e2e-alloy", run = "${runId}" }]
  scrape_interval = "2s"
  scrape_timeout  = "1s"
  forward_to      = [prometheus.remote_write.viz.receiver]
}
otelcol.receiver.otlp "in" {
  http { endpoint = "127.0.0.1:${port}" }
  output {
    metrics = [otelcol.exporter.otlphttp.viz.input]
    logs    = [otelcol.exporter.otlphttp.viz.input]
    traces  = [otelcol.exporter.otlphttp.viz.input]
  }
}
`)
    await start('alloy', ['run', '--disable-reporting', `--server.http.listen-addr=127.0.0.1:${ui}`, `--storage.path=${join(dir, 'alloy-data')}`, config], `http://127.0.0.1:${ui}/-/ready`)
    await throughOtlp(`http://127.0.0.1:${port}`, 'e2e-alloy-otlp')
    const { value } = await eventually('five scrapes of Alloy itself', async () => { const { result } = await prom.query(key, `up{job="e2e-alloy",run="${runId}"}[5m]`); return result[0]?.values.length >= 5 && result }, { within: 60_000 })
    assert.ok(value.length === 1 && value[0].values.every(([, v]) => v === '1'), 'one series, always up')
  })

  test('ING-99 a Prometheus that is told to wait, as viz says it (503) and as a proxy may (429), sends again, and nothing is lost', { skip: needs('prometheus') }, async () => {
    // Stands between the two. For six seconds it refuses, by turns as viz does when a buffer is full (edge/src/index.ts) and with the 429 of a proxy; the rest it passes on.
    let refuse = 0
    let refused = 0
    const between = createHttpServer(async (req, res) => {
      const body = Buffer.concat(await req.toArray())
      if (Date.now() < refuse) return res.writeHead(refused++ % 2 ? 429 : 503, { 'Content-Type': 'text/plain', 'Retry-After': '1' }).end('ingest buffer is full; retry the whole request\n')
      const { authorization, ...rest } = req.headers
      const headers = Object.fromEntries(Object.entries({ Authorization: authorization, ...rest }).filter(([h]) => /^(authorization|content-type|content-encoding|user-agent|x-prometheus-.*)$/i.test(h)))
      const answer = await http('POST', req.url, { body, headers })
      res.writeHead(answer.status, { 'Content-Type': 'text/plain' }).end(answer.status === 204 ? undefined : answer.text)
    })
    const port = await new Promise((r) => between.listen(0, '127.0.0.1', () => r(between.address().port)))
    onCleanup('the server between', () => { between.closeAllConnections(); between.close() })
    const local = await documentedPrometheus('told429', `http://127.0.0.1:${port}`)
    setTimeout(() => (refuse = Date.now() + 6_000), 12_000)
    await sameSamples(local, `e2e-told429-${runId}`)
    assert.ok(refused >= 2, `it was refused ${refused} times`)
  })

  test('ING-98 Promtail: every line of a file is stored, blank ones, long ones and bytes that are not UTF-8 included', { skip: needs('promtail') }, async () => {
    const port = await freePort()
    const log = file('app.log', '')
    const config = documented('yaml', /\/loki\/api\/v1\/push/).replace('/etc/promtail/viz-key', join(dir, 'viz-key'))
    const path = file('promtail.yaml', `server: { http_listen_address: 127.0.0.1, http_listen_port: ${port}, grpc_listen_address: 127.0.0.1, grpc_listen_port: 0 }
positions: { filename: ${join(dir, 'positions.yaml')} }
scrape_configs: [{ job_name: files, static_configs: [{ targets: [localhost], labels: { job: e2e-promtail, run: ${runId}, __path__: '${log}' } }] }]
${config}`)
    await start('promtail', [`-config.file=${path}`], `http://127.0.0.1:${port}/ready`)
    const lines = Array.from({ length: 300 }, (_, i) => `${i} ${i % 50 === 7 ? 'long '.repeat(4_000) : i % 60 === 11 ? '' : `level=info msg="zażółć 🚀 \\"q\\"\t"`}`)
    for (let i = 0; i < lines.length; i += 50) {
      appendFileSync(log, lines.slice(i, i + 50).join('\n') + '\n')
      await sleep(1_000)
    }
    appendFileSync(log, Buffer.concat([Buffer.from('300 '), Buffer.of(0xff), Buffer.from('\n')]))
    const read = () => linesOf(key, `{job="e2e-promtail",run="${runId}"}`)
    const { value } = await eventually('every line', async () => { const got = await read(); return got.length >= 301 && got }, { within: 60_000 })
    const byNumber = (a, b) => parseInt(a, 10) - parseInt(b, 10)
    assert.deepEqual(value.map((l) => l.line).sort(byNumber), [...lines, '300 \ufffd'])
  })
})
