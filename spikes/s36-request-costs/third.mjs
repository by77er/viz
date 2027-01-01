#!/usr/bin/env node
// S36, third part: two kinds whose request was wrong in the second run.
// node third.mjs --url-file F --key-file F --out third.json --data-end <ISO: the newest sample of the filled hour>
import { readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf(`--${k}`); return i < 0 ? d : args[i + 1] }
const read = (k) => readFileSync(opt(k), 'utf8').trim(), base = read('url-file').replace(/\/$/, ''), key = read('key-file')
const end = Math.floor(Date.parse(opt('data-end')) / 1000), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), q = (o) => new URLSearchParams(o).toString()
async function call(path, { method = 'GET', body, headers = {} } = {}) {
  const at = performance.now()
  const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) })
  const text = await r.text()
  return { status: r.status, ms: performance.now() - at, text, heads: Object.fromEntries([...r.headers].filter(([k]) => k.startsWith('x-viz-'))) }
}
const pool = async (n, width, one) => { let next = 0; const out = []; await Promise.all(Array.from({ length: width }, async () => { while (next < n) out.push(await one(next++)) })); return out }
const expr = (i) => `sum by (job) (rate(cost_metric_${i % 50}_total[5m]))`
const range = (e, span, step, back) => `/api/v1/query_range?${q({ query: e, start: end - span - back, end: end - back, step })}`
const phases = [
  ['idle', 0],
  ['range 1 h over 50 names at once', 100, (i) => [range('sum by (job) (rate({__name__=~"cost_metric_.*"}[5m]))', 3600, 15, i)]],
  ['settings read', 200, () => ['/api/v1/control/settings/limits']],
  ['idle again', 0],
]
const out = []
for (const [name, n, make, width = 6] of phases) {
  await sleep(60_000 - (Date.now() % 60_000) + 300)
  const from = new Date().toISOString(), at = performance.now(), rs = n ? await pool(n, width, (i) => call(...make(i))) : []
  const ms = rs.map((r) => r.ms).sort((a, b) => a - b), p = (x) => ms.length ? Math.round(ms[Math.min(ms.length - 1, Math.floor(ms.length * x))]) : null
  const row = { name, n, minute: from.slice(0, 16) + ':00Z', from, seconds: Math.round((performance.now() - at) / 100) / 10, statuses: rs.reduce((s, r) => ({ ...s, [r.status]: (s[r.status] ?? 0) + 1 }), {}), bytes: rs.length ? Math.round(rs.reduce((s, r) => s + r.text.length, 0) / rs.length) : 0, ms: { p50: p(0.5), p95: p(0.95) }, heads: rs[0]?.heads, last: rs.at(-1)?.heads, first: rs[0]?.status >= 300 ? rs[0].text.slice(0, 200) : undefined }
  out.push(row); console.log(JSON.stringify(row)); writeFileSync(opt('out'), JSON.stringify(out, null, 1))
  await sleep(60_000 - (Date.now() % 60_000) + 300)
}
