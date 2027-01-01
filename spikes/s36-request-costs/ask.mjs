#!/usr/bin/env node
// S36: what requests cost. One kind of request a minute, so that Cloudflare's analytics, read by the minute, say what each kind used.
//
//   node ask.mjs fill --url-file F --key-file F                       a small team's hour: 2,000 series, 20,000 log lines, 5,000 spans
//   node ask.mjs ask  --url-file F --key-file F --out phases.json     a quarter of an hour later, when it is in files
//
// The key needs the scopes write, read, monitors:read, dashboards:read. Nothing secret is printed. It ends by itself after about 30 minutes.
import { readFileSync, writeFileSync } from 'node:fs'

const [what, ...args] = process.argv.slice(2)
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i < 0 ? d : args[i + 1] }
const read = (k) => readFileSync(opt(k), 'utf8').trim()
const base = read('url-file').replace(/\/$/, ''), key = read('key-file')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function call(path, { method = 'GET', body, headers = {} } = {}) {
  const at = performance.now()
  for (let i = 0; ; i++) {
    const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) })
    const text = await r.text()
    if (r.status === 503 && i < 5 && what === 'fill') { await sleep(1500); continue }
    return { status: r.status, ms: performance.now() - at, text }
  }
}
const pool = async (n, width, one) => { let next = 0; const out = []; await Promise.all(Array.from({ length: width }, async () => { while (next < n) out.push(await one(next++)) })); return out }

const SERVICES = ['checkout', 'cart', 'search', 'login', 'payment', 'catalog', 'email', 'stock']
const attr = (o) => Object.entries(o).map(([k, v]) => ({ key: k, value: { stringValue: v } }))

async function fill() {
  const now = Date.now(), ns = (ms) => `${Math.round(ms)}000000`
  const resources = SERVICES.flatMap((s) => Array.from({ length: 5 }, (_, i) => ({ 'service.name': s, 'service.instance.id': `${s}-${i}` })))
  const metrics = await pool(resources.length, 4, (r) => call('/v1/metrics', { method: 'POST', body: { resourceMetrics: [{ resource: { attributes: attr(resources[r]) }, scopeMetrics: [{ metrics: Array.from({ length: 50 }, (_, m) => ({
    name: `cost_metric_${m}_total`,
    sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints: Array.from({ length: 56 }, (_, t) => ({ startTimeUnixNano: ns(now - 3600_000), timeUnixNano: ns(now - (56 - t) * 60_000), asDouble: t * (1 + m) + r })) },
  })) }] }] } }))
  const logs = await pool(40, 4, (n) => call('/v1/logs', { method: 'POST', body: { resourceLogs: [{ resource: { attributes: attr(resources[n]) }, scopeLogs: [{ logRecords: Array.from({ length: 500 }, (_, i) => ({
    timeUnixNano: ns(now - 50 * 60_000 + i * 6000), severityText: i % 50 === 0 ? 'ERROR' : 'INFO', body: { stringValue: `request ${n}-${i} took ${(i * 37) % 900} ms, ${i % 50 === 0 ? 'refused by the upstream' : 'done'}` }, attributes: attr({ order: `${n}${i}` }),
  })) }] }] } }))
  const hex = (n, len) => n.toString(16).padStart(len, '0')
  const traces = await pool(10, 4, (n) => call('/v1/traces', { method: 'POST', body: { resourceSpans: [{ resource: { attributes: attr(resources[n * 4]) }, scopeSpans: [{ spans: Array.from({ length: 500 }, (_, i) => {
    const start = now - 50 * 60_000 + i * 6000
    return { traceId: hex(1 + n * 1000 + (i - (i % 5)), 32), spanId: hex(1 + n * 1000 + i, 16), ...(i % 5 ? { parentSpanId: hex(1 + n * 1000 + (i - (i % 5)), 16) } : {}), name: `GET /item/${i % 20}`, kind: 2, startTimeUnixNano: ns(start), endTimeUnixNano: ns(start + 20 + (i % 300)), status: { code: i % 40 === 0 ? 2 : 0 } }
  }) }] }] } }))
  for (const [name, rs] of Object.entries({ metrics, logs, traces })) console.log(name, rs.length, 'requests', JSON.stringify(rs.reduce((n, r) => ({ ...n, [r.status]: (n[r.status] ?? 0) + 1 }), {})), rs.find((r) => r.status >= 300)?.text.slice(0, 200) ?? '')
}

async function ask() {
  const t0 = Math.floor(Date.now() / 1000)
  const q = (o) => new URLSearchParams(o).toString()
  const range = (expr, span, step, back = 0) => `/api/v1/query_range?${q({ query: expr, start: t0 - span - back, end: t0 - back, step })}`
  const rpc = (method, params = {}) => ({ method: 'POST', headers: { Accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: 1, method, params } })
  const expr = (i) => `sum by (service_name) (rate(cost_metric_${i % 50}_total[5m]))`
  const phases = [
    ['idle', 0],
    ['mcp ping', 600, () => ['/mcp', rpc('ping')]],
    ['mcp tools/list', 200, () => ['/mcp', rpc('tools/list')]],
    ['instant, now', 200, (i) => [`/api/v1/query?${q({ query: expr(i), time: t0 - i })}`]],
    ['range 1 h, each another', 200, (i) => [range(expr(i), 3600, 15, i)]],
    ['range 1 h, always the same', 200, () => [range(expr(7), 3600, 15, 600)]],
    ['range 24 h, each another', 200, (i) => [range(expr(i), 86400, 300, i)]],
    ['label values', 200, () => ['/api/v1/label/service_name/values']],
    ['logs 1 h, a filter', 100, (i) => [`/loki/api/v1/query_range?${q({ query: `{service_name="${SERVICES[i % 8]}"} |= "refused"`, start: `${t0 - 3600 - i}000000000`, end: `${t0 - i}000000000`, limit: 100 })}`]],
    ['logs 1 h, counted', 100, (i) => [`/loki/api/v1/query_range?${q({ query: `sum by (service_name) (count_over_time({service_name=~".+"}[5m]))`, start: `${t0 - 3600 - i}000000000`, end: `${t0 - i}000000000`, step: 60 })}`]],
    ['traces 1 h, a search', 100, (i) => [`/api/search?${q({ q: '{ status = error }', start: t0 - 3600 - i, end: t0 - i, limit: 20 })}`]],
    ['a dashboard of 20 panels, ten times', 200, (i) => [range(expr(i), 3600, 15, 1000 + Math.floor(i / 20))], 20],
    ['mcp: a query as a tool', 100, (i) => ['/mcp', rpc('tools/call', { name: 'query', arguments: { expr: expr(i), from: 'now-1h', to: 'now' } })]],
    ['control: list of dashboards', 200, () => ['/api/v1/control/dashboards']],
    ['metrics sent: 100 series', 300, (i) => ['/v1/metrics', { method: 'POST', body: { resourceMetrics: [{ resource: { attributes: attr({ 'service.name': 'checkout', 'service.instance.id': 'checkout-0' }) }, scopeMetrics: [{ metrics: Array.from({ length: 50 }, (_, m) => ({ name: `cost_metric_${m}_total`, sum: { aggregationTemporality: 2, isMonotonic: true, dataPoints: [0, 1].map((k) => ({ attributes: attr({ k: `${k}` }), timeUnixNano: `${Date.now()}000000`, asDouble: i })) } })) }] }] } }]],
    ['idle again', 0],
  ]
  const out = []
  for (const [name, n, make, width = 6] of phases) {
    await sleep(60_000 - (Date.now() % 60_000) + 300)
    const from = new Date().toISOString(), at = performance.now()
    const rs = n === 0 ? [] : await pool(n, width, (i) => call(...make(i)))
    const ms = rs.map((r) => r.ms).sort((a, b) => a - b), p = (x) => ms.length ? Math.round(ms[Math.min(ms.length - 1, Math.floor(ms.length * x))]) : null
    const row = { name, n, minute: from.slice(0, 16) + ':00Z', from, seconds: Math.round((performance.now() - at) / 100) / 10, statuses: rs.reduce((s, r) => ({ ...s, [r.status]: (s[r.status] ?? 0) + 1 }), {}), bytes: rs.length ? Math.round(rs.reduce((s, r) => s + r.text.length, 0) / rs.length) : 0, ms: { p50: p(0.5), p95: p(0.95) }, first: rs[0]?.status >= 300 || /"isError":true/.test(rs[0]?.text ?? '') ? rs[0].text.slice(0, 200) : undefined }
    out.push(row); console.log(JSON.stringify(row)); writeFileSync(opt('out'), JSON.stringify(out, null, 1))
    await sleep(60_000 - (Date.now() % 60_000) + 300) // one minute with nothing between two kinds
  }
}
await ({ fill, ask })[what]()
