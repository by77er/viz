// S17 item 6: Grafana's Tempo and Loki data sources against the staged gateway, each answer
// compared with the same call made directly to the gateway. Keys and the admin password are read
// from 0600 files; nothing secret is printed. Grafana: 127.0.0.1:3317 (no proxy); the gateway:
// through the session's HTTPS proxy (curl).
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const [S, G] = [process.env.S, process.env.G]
const URL0 = readFileSync(join(G, 'secrets/url'), 'utf8').trim()
const curl = (args) => {
  const out = execFileSync('curl', ['-s', '-w', '\n%{http_code} %{time_total}', ...args], { maxBuffer: 1 << 28, env: { ...process.env, CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '' } }).toString()
  const i = out.lastIndexOf('\n')
  const [status, t] = out.slice(i + 1).split(' ')
  return { status: Number(status), ms: Math.round(Number(t) * 1000), body: out.slice(0, i) }
}
const direct = (who, path) => curl(['-H', `@${join(G, 'secrets', 'h-' + who)}`, URL0 + path])
const graf = (path, body) => curl(['-K', join(G, 'secrets/curlrc'), ...(body ? ['-H', 'content-type: application/json', '-d', JSON.stringify(body)] : []), 'http://127.0.0.1:3317' + path])
const j = (r) => { try { return JSON.parse(r.body) } catch { return null } }
const out = []
const log = (name, r, summary) => { const e = { name, status: r.status, ms: r.ms, ...summary }; out.push(e); console.log(JSON.stringify(e)) }

// The trace and time the load client recorded (s17-load2, its latest heavy2 run).
const files = readdirSync(join(S, 's17/results')).filter((f) => f.startsWith('heavy2-')).sort()
const h2 = JSON.parse(readFileSync(join(S, 's17/results', files.at(-1)), 'utf8'))
const rec = h2.find((v) => v.gen === 'traces').results.flatMap((r) => r.records ?? []).find((r) => r.status === 200 && r.info)
const traceId = rec.info.traceId
const st = Number(BigInt(rec.info.startNs) / 1_000_000n)
const now = Date.now()
const sec = (ms) => Math.floor(ms / 1000)
const enc = encodeURIComponent

// Health.
for (const uid of ['viz-tempo-load2', 'viz-loki-load2', 'viz-tempo-q', 'viz-loki-q']) log(`health ${uid}`, graf(`/api/datasources/uid/${uid}/health`), { body: j(graf(`/api/datasources/uid/${uid}/health`)) })

// Trace by ID: direct (v2, no hint) and through Grafana (its default: no time range sent).
const spansOf = (t) => (t?.trace?.batches ?? t?.trace?.resourceSpans ?? t?.batches ?? []).reduce((a, rs) => a + (rs.scopeSpans ?? rs.instrumentationLibrarySpans ?? []).reduce((b, ss) => b + (ss.spans?.length ?? 0), 0), 0)
const d1 = direct('load2', `/api/v2/traces/${traceId}`)
log('direct trace by id (no hint)', d1, { spans: spansOf(j(d1)), headers: undefined })
const g1 = graf('/api/ds/query', { queries: [{ refId: 'A', datasource: { uid: 'viz-tempo-load2', type: 'tempo' }, queryType: 'traceId', query: traceId }], from: String(now - 3600_000), to: String(now) })
const f1 = j(g1)?.results?.A?.frames ?? []
log('grafana trace by id', g1, { frames: f1.length, rows: f1.reduce((a, f) => a + (f.data?.values?.[0]?.length ?? 0), 0), error: j(g1)?.results?.A?.error })

// TraceQL search: the last 15 minutes and a 1-minute window around the recorded trace.
for (const [label, from, to, q] of [['last 15 min { }', now - 15 * 60_000, now, '{ }'], ['1 min window { }', st - 30_000, st + 30_000, '{ }'], ['10 s window filter', st - 5_000, st + 5_000, '{ resource.service.name = "svc-3" }']]) {
  const d = direct('load2', `/api/search?q=${enc(q)}&limit=20&start=${sec(from)}&end=${sec(to)}`)
  const dj = j(d)
  log(`direct search ${label}`, d, { traces: dj?.traces?.length, ids: (dj?.traces ?? []).map((t) => t.traceID).sort().join(','), error: d.status !== 200 ? d.body.slice(0, 200) : undefined })
  const g = graf('/api/ds/query', { queries: [{ refId: 'A', datasource: { uid: 'viz-tempo-load2', type: 'tempo' }, queryType: 'traceql', query: q, limit: 20, tableType: 'traces' }], from: String(from), to: String(to) })
  const gj = j(g)
  const fr = gj?.results?.A?.frames ?? []
  const idField = (f) => (f.schema?.fields ?? []).findIndex((x) => x.name === 'traceID' || x.name === 'traceIdHidden')
  const gids = fr.flatMap((f) => (idField(f) >= 0 ? f.data?.values?.[idField(f)] ?? [] : []))
  log(`grafana search ${label}`, g, { frames: fr.length, traces: gids.length, ids: [...new Set(gids)].sort().join(','), error: gj?.results?.A?.error })
}

// The query tenant's block A (12 spans a trace, 17,280 spans): search over its window, a trace by
// ID with 12 spans, through Grafana and directly.
{
  const qd = JSON.parse(readFileSync(join(S, 's17/qdata.json'), 'utf8'))
  const A = qd.A
  const aEnd = A.t0Ms + A.total * 50 + 1000
  for (const [label, q] of [['block A { }', '{ }'], ['block A filter', '{ resource.service.name = "svc-3" && span.http.response.status_code = 500 }']]) {
    const d = direct('q', `/api/search?q=${enc(q)}&limit=20&start=${sec(A.t0Ms)}&end=${sec(aEnd)}`)
    const dj = j(d)
    log(`direct search ${label}`, d, { traces: dj?.traces?.length, ids: (dj?.traces ?? []).map((t) => t.traceID).sort().join(','), error: d.status !== 200 ? d.body.slice(0, 200) : undefined })
    const g = graf('/api/ds/query', { queries: [{ refId: 'A', datasource: { uid: 'viz-tempo-q', type: 'tempo' }, queryType: 'traceql', query: q, limit: 20, tableType: 'traces' }], from: String(A.t0Ms), to: String(aEnd) })
    const gj = j(g)
    const fr = gj?.results?.A?.frames ?? []
    const idField = (f) => (f.schema?.fields ?? []).findIndex((x) => x.name === 'traceID' || x.name === 'traceIdHidden')
    const gids = [...new Set(fr.flatMap((f) => (idField(f) >= 0 ? f.data?.values?.[idField(f)] ?? [] : [])))].sort()
    log(`grafana search ${label}`, g, { frames: fr.length, traces: gids.length, ids: gids.join(','), sameIds: gids.join(',') === (dj?.traces ?? []).map((t) => t.traceID).sort().join(','), error: gj?.results?.A?.error })
  }
  const id = (1).toString(16).padStart(32, '0')
  const d = direct('q', `/api/v2/traces/${id}`)
  log('direct trace by id, block A trace 1', d, { spans: spansOf(j(d)) })
  const g = graf('/api/ds/query', { queries: [{ refId: 'A', datasource: { uid: 'viz-tempo-q', type: 'tempo' }, queryType: 'traceId', query: id }], from: String(A.t0Ms), to: String(aEnd) })
  const f = j(g)?.results?.A?.frames ?? []
  log('grafana trace by id, block A trace 1', g, { frames: f.length, rows: f.reduce((a, x) => a + (x.data?.values?.[0]?.length ?? 0), 0), error: j(g)?.results?.A?.error })
}

// TraceQL metrics over 10 minutes.
{
  const q = '{ } | rate()'
  const d = direct('load2', `/api/metrics/query_range?q=${enc(q)}&start=${sec(now - 600_000)}&end=${sec(now)}&step=60s`)
  log('direct traceql metrics rate 10 min', d, { series: j(d)?.series?.length, error: d.status !== 200 ? d.body.slice(0, 200) : undefined })
  const g = graf('/api/ds/query', { queries: [{ refId: 'A', datasource: { uid: 'viz-tempo-load2', type: 'tempo' }, queryType: 'traceql', query: q, step: '60s', metricsQueryType: 'range' }], from: String(now - 600_000), to: String(now) })
  log('grafana traceql metrics rate 10 min', g, { frames: (j(g)?.results?.A?.frames ?? []).length, error: j(g)?.results?.A?.error })
}

// Loki: query_range, labels, label values, series (s17-load2 and s17-q's block C).
const lines = (d) => (d?.data?.result ?? []).reduce((a, s) => a + (s.values?.length ?? 0), 0)
const logsAt = JSON.parse('[' + readFileSync(join(S, 's17/phases.jsonl'), 'utf8').trim().split('\n').join(',') + ']').find((p) => p.phase === 'heavy2logs-loki')
const lt = Date.parse(logsAt.from) + 5_000
for (const [who, uid, expr, from, to] of [['load2', 'viz-loki-load2', '{job="app-3"}', lt - 5_000, lt + 5_000], ['q', 'viz-loki-q', '{namespace="shop-prod"}', now - 90 * 60_000, now]]) {
  const d = direct(who, `/loki/api/v1/query_range?query=${enc(expr)}&start=${BigInt(from) * 1_000_000n}&end=${BigInt(to) * 1_000_000n}&limit=100`)
  log(`direct loki query_range ${who} ${expr}`, d, { lines: lines(j(d)), error: d.status !== 200 ? d.body.slice(0, 200) : undefined })
  const g = graf('/api/ds/query', { queries: [{ refId: 'A', datasource: { uid, type: 'loki' }, expr, queryType: 'range', maxLines: 100 }], from: String(from), to: String(to) })
  const fr = j(g)?.results?.A?.frames ?? []
  log(`grafana loki query_range ${who} ${expr}`, g, { frames: fr.length, rows: fr.reduce((a, f) => a + (f.data?.values?.[0]?.length ?? 0), 0), error: j(g)?.results?.A?.error })
  const r = `start=${BigInt(from) * 1_000_000n}&end=${BigInt(to) * 1_000_000n}`
  const dl = direct(who, `/loki/api/v1/labels?${r}`)
  const gl = graf(`/api/datasources/uid/${uid}/resources/labels?${r}`)
  log(`labels ${who}`, gl, { grafana: JSON.stringify(j(gl)?.data), direct: JSON.stringify(j(dl)?.data), same: JSON.stringify(j(gl)?.data) === JSON.stringify(j(dl)?.data) })
  const dv = direct(who, `/loki/api/v1/label/job/values?${r}`)
  const gv = graf(`/api/datasources/uid/${uid}/resources/label/job/values?${r}`)
  log(`label values job ${who}`, gv, { n: j(gv)?.data?.length, same: JSON.stringify(j(gv)?.data) === JSON.stringify(j(dv)?.data) })
  const ds = direct(who, `/loki/api/v1/series?match[]=${enc(expr)}&${r}`)
  const gs = graf(`/api/datasources/uid/${uid}/resources/series?match[]=${enc(expr)}&${r}`)
  log(`series ${who}`, gs, { n: j(gs)?.data?.length, same: JSON.stringify(j(gs)?.data) === JSON.stringify(j(ds)?.data) })
}
writeFileSync(join(S, 's17/results', `grafana-${new Date().toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify({ traceId: traceId.slice(0, 6) + '…', out }, null, 1))
