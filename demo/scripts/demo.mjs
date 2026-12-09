#!/usr/bin/env node
// The demo stage's operator script. Run with Node 22's type stripping (it imports ../src/*.ts):
//
//   node --experimental-strip-types demo/scripts/demo.mjs <command> --state DIR [--url https://…]
//
//   keys        with DIR/owner.key (bootstrap.mjs --key-file), create the demo's keys through
//               control, each into a new 0600 file of DIR: feeder.key (write), seed.key
//               (dashboards:apply, monitors:write, monitors:read), reader.key (read,
//               dashboards:read, monitors:read). A file that exists is kept and its key not made again.
//   seed        dashboards and monitors (src/catalog.ts) through control and the ruler, with
//               seed.key; idempotent: what exists and is equal is left, what differs is updated
//   backfill    the recent past with feeder.key, inside what ingest accepts: metrics for the last
//               --metrics-minutes (default 55; edge's accept window is 60), spans and log records
//               for the last --signals-hours (default 6; their window is 24 hours)
//   feeder-up   deploy viz-demo-feeder (cron every minute, no workers.dev route) with VIZ_URL,
//               EXPIRES_AT (--expires, required) and the secret INGEST_KEY from feeder.key on
//               wrangler's stdin. Needs the Cloudflare credentials.
//   feeder-down delete viz-demo-feeder. Needs the Cloudflare credentials.
//   verify      read back through the public API with reader.key (or none with --anonymous):
//               series, dashboards, monitors, a trace, logs; prints JSON, never a key
//   probe       public read mode (D93), with no key: what must be refused is (ingest, OTLP, /mcp,
//               the agent API, OAuth, control and ruler writes, keys, an unlisted path), what must
//               answer does, and the public key (DIR/public.key, compared, never printed) is in no
//               answer's body or headers. Exit 1 on any failure.
//
// The stage's URL comes from --url or DIR/url. Keys are read from DIR only, sent only as an
// Authorization header to that URL, and never printed or logged.
import { chmodSync, existsSync, openSync, readFileSync, writeSync, closeSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DASHBOARDS, MONITORS } from '../src/catalog.ts'
import { accepted, push } from '../src/push.ts'
import { MINUTE, windowsBetween } from '../src/schedule.ts'
import { DEFAULT_SEED } from '../src/shop.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..')
const FEEDER = 'viz-demo-feeder'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.error(new Date().toISOString().slice(11, 19), ...a)

function args(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const k = a.slice(2)
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[k] = argv[++i]
      else out[k] = true
    } else out._.push(a)
  }
  return out
}

const readKey = (state, name) => {
  const v = readFileSync(join(state, name), 'utf8').trim()
  if (!/^viz_[A-Za-z0-9]+_[A-Za-z0-9]+$/.test(v)) throw new Error(`${name} does not hold a viz key`)
  return v
}
/** A new file, 0600, never over an existing one or a link. */
function writeKeyFile(path, value) {
  const fd = openSync(path, 'wx', 0o600)
  try {
    writeSync(fd, `${value}\n`)
  } finally {
    closeSync(fd)
  }
  chmodSync(path, 0o600)
}

function baseUrl(a) {
  const u = a.url ?? (existsSync(join(a.state, 'url')) ? readFileSync(join(a.state, 'url'), 'utf8').trim() : '')
  if (!/^https:\/\/[^/]+$/.test(u)) throw new Error('give --url https://<host> or write it to DIR/url')
  return u
}

async function api(base, key, method, path, body, headers = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), 'User-Agent': 'viz-demo/1', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: res.status, json, text, headers: res.headers }
}

/** Retry while a new key travels through KV (401) or the stage is busy (429, 5xx). */
async function settled(fn, what, ok = [200, 201, 204], timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const r = await fn()
    if (ok.includes(r.status)) return r
    if (Date.now() > deadline || ![401, 429, 500, 502, 503].includes(r.status)) throw new Error(`${what}: HTTP ${r.status} ${r.text.slice(0, 300)}`)
    await sleep(r.status === 401 ? 5000 : 2000)
  }
}

// ───────────────────────── keys ─────────────────────────

export const KEYS = [
  ['feeder.key', 'demo feeder', ['write']],
  ['seed.key', 'demo seed', ['dashboards:apply', 'monitors:write', 'monitors:read']],
  ['reader.key', 'demo reader', ['read', 'dashboards:read', 'monitors:read']],
]

async function keys(a) {
  const base = baseUrl(a)
  const owner = readKey(a.state, 'owner.key')
  for (const [file, name, scopes] of KEYS) {
    const path = join(a.state, file)
    if (existsSync(path)) {
      log(`keys: ${file} exists; kept`)
      continue
    }
    const r = await settled(() => api(base, owner, 'POST', '/api/v1/control/keys', { name, scopes, kind: 'key' }), `create key ${name}`, [201])
    writeKeyFile(path, r.json.secret)
    log(`keys: "${name}" (${scopes.join(', ')}) written to ${file}`)
  }
}

// ───────────────────────── seed ─────────────────────────

const canonical = (v) => (Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v)
const same = (x, y) => JSON.stringify(canonical(x)) === JSON.stringify(canonical(y))

/** A duration as the ruler takes it ("90s", "2m", "1h") in milliseconds. */
const durationMs = (d) => {
  const m = /^(\d+)(ms|s|m|h)$/.exec(String(d))
  return m ? Number(m[1]) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[m[2]] : NaN
}
/** Whether `want` (a value of the catalog) is in `got` (the ruler's answer): objects by their keys, recursively. */
const within = (got, want) =>
  want !== null && typeof want === 'object' && !Array.isArray(want) ? got !== null && typeof got === 'object' && Object.keys(want).every((k) => within(got[k], want[k])) : same(got, want)
/**
 * Whether the ruler's monitor (its list form: durations in ms, defaults filled in) is the catalog's.
 * A PUT of an unchanged monitor is not sent: it would start its evaluation state again.
 */
function monitorIsAsSeeded(have, m) {
  const ms = { for: 'forMs', interval: 'intervalMs', keepFiringFor: 'keepFiringForMs', noDataFor: 'noDataForMs' }
  return Object.keys(m).every((k) => (ms[k] ? have[ms[k]] === durationMs(m[k]) : within(have[k], m[k])))
}

async function seed(a) {
  const base = baseUrl(a)
  const key = readKey(a.state, 'seed.key')
  const report = { dashboards: [], monitors: [] }
  for (const spec of DASHBOARDS) {
    const id = spec.metadata.id
    const got = await settled(() => api(base, key, 'GET', `/api/v1/control/dashboards/${id}`), `read dashboard ${id}`, [200, 404])
    if (got.status === 404) {
      const r = await settled(() => api(base, key, 'POST', '/api/v1/control/dashboards', { spec, message: 'created by demo/scripts/demo.mjs seed' }), `create dashboard ${id}`, [201])
      report.dashboards.push({ id, action: 'created', lint: r.json?.lint ?? [] })
    } else if (same(got.json.spec, spec)) {
      report.dashboards.push({ id, action: 'unchanged' })
    } else {
      const ops = []
      for (const k of Object.keys(got.json.spec)) if (!(k in spec)) ops.push({ op: 'remove', path: `/${k}` })
      for (const k of Object.keys(spec)) if (!same(got.json.spec[k], spec[k])) ops.push({ op: k in got.json.spec ? 'replace' : 'add', path: `/${k}`, value: spec[k] })
      await settled(() => api(base, key, 'PATCH', `/api/v1/control/dashboards/${id}`, { ops, baseRevision: got.json.revision, message: 'updated by demo/scripts/demo.mjs seed' }), `update dashboard ${id}`)
      report.dashboards.push({ id, action: 'updated', ops: ops.length })
    }
  }
  const list = await settled(() => api(base, key, 'GET', '/api/v1/monitors'), 'list monitors')
  const existing = new Map((list.json?.monitors ?? []).map((m) => [m.name, m]))
  for (const m of MONITORS) {
    const have = existing.get(m.name)
    if (have && monitorIsAsSeeded(have, m)) {
      report.monitors.push({ name: m.name, id: have.id, action: 'unchanged' })
    } else if (have) {
      const r = await settled(() => api(base, key, 'PUT', `/api/v1/monitors/${have.id}`, m), `update monitor ${m.name}`)
      report.monitors.push({ name: m.name, id: have.id, action: 'put', status: r.status })
    } else {
      const r = await settled(() => api(base, key, 'POST', '/api/v1/monitors', m), `create monitor ${m.name}`, [200, 201])
      report.monitors.push({ name: m.name, id: r.json?.id, action: 'created', status: r.status })
    }
  }
  console.log(JSON.stringify(report, null, 2))
}

// ───────────────────────── backfill ─────────────────────────

async function backfill(a) {
  const base = baseUrl(a)
  const key = readKey(a.state, 'feeder.key')
  const seedNum = DEFAULT_SEED
  const now = Math.floor(Date.now() / MINUTE) * MINUTE
  const metricsFrom = now - Number(a['metrics-minutes'] ?? 55) * MINUTE
  const signalsFrom = now - Number(a['signals-hours'] ?? 6) * 60 * MINUTE
  // Up to the minute before the current one: the feeder sends each minute at its end.
  const to = now - MINUTE
  const results = []
  // Metrics in 5-minute requests (about 450 kB each, literal snappy).
  results.push(...(await push({ base, key, seed: seedNum, from: metricsFrom, to, signals: ['metrics'], chunkMinutes: 5 })))
  for (let m = signalsFrom; m < to; m += 30 * MINUTE) {
    results.push(...(await push({ base, key, seed: seedNum, from: m, to: Math.min(to, m + 30 * MINUTE), signals: ['traces', 'logs'] })))
    log(`backfill: spans and logs up to ${new Date(Math.min(to, m + 30 * MINUTE)).toISOString()}`)
  }
  const by = {}
  for (const r of results) {
    const k = `${r.signal} ${r.status}`
    by[k] = (by[k] ?? 0) + 1
  }
  const refused = results.filter((r) => !accepted(r) || r.detail)
  console.log(JSON.stringify({ metrics: [new Date(metricsFrom).toISOString(), new Date(to).toISOString()], signals: [new Date(signalsFrom).toISOString(), new Date(to).toISOString()], requests: by, items: results.reduce((n, r) => n + r.items, 0), bytes: results.reduce((n, r) => n + r.bytes, 0), refused: refused.slice(0, 5).map((r) => ({ signal: r.signal, from: new Date(r.from).toISOString(), status: r.status, detail: r.detail })), incidents: windowsBetween(signalsFrom, to).map((w) => `${w.kind} ${new Date(w.start).toISOString().slice(11, 16)}–${new Date(w.end).toISOString().slice(11, 16)}`) }, null, 2))
  if (refused.some((r) => !accepted(r))) process.exitCode = 1
}

// ───────────────────────── the feeder Worker ─────────────────────────

async function feederUp(a) {
  if (!a.expires || !Number.isFinite(Date.parse(a.expires))) throw new Error('--expires <ISO time> is required')
  const base = baseUrl(a)
  const { wrangler } = await import('../../deploy/lib/wrangler.mjs')
  const dir = join(REPO, 'deploy', 'generated', 'stage-demo')
  mkdirSync(dir, { recursive: true })
  const config = join(dir, 'feeder.jsonc')
  writeFileSync(
    config,
    JSON.stringify(
      {
        name: FEEDER,
        main: join(REPO, 'demo', 'src', 'feeder.ts'),
        compatibility_date: '2026-10-01',
        // A fetch to the stage's workers.dev URL from a Worker of the same account goes out as a public request.
        compatibility_flags: ['global_fetch_strictly_public'],
        workers_dev: false,
        preview_urls: false,
        triggers: { crons: ['* * * * *'] },
        vars: { VIZ_URL: base, EXPIRES_AT: new Date(a.expires).toISOString() },
        observability: { enabled: true, head_sampling_rate: 1 },
      },
      null,
      2,
    ),
  )
  await wrangler(['deploy', '--config', config], { label: FEEDER })
  await wrangler(['secret', 'put', 'INGEST_KEY', '--name', FEEDER], { input: readKey(a.state, 'feeder.key'), label: `${FEEDER} secret`, quiet: true })
  log(`feeder-up: ${FEEDER} deployed (cron every minute, no workers.dev route), EXPIRES_AT ${new Date(a.expires).toISOString()}, INGEST_KEY set from feeder.key`)
}

async function feederDown() {
  const { deleteScript } = await import('../../deploy/lib/cf.mjs')
  log(`feeder-down: ${(await deleteScript(FEEDER)) ? `${FEEDER} deleted` : 'nothing to delete'}`)
}

// ───────────────────────── verify ─────────────────────────

async function verify(a) {
  const base = baseUrl(a)
  const key = a.anonymous ? null : readKey(a.state, 'reader.key')
  const out = {}
  const now = Math.floor(Date.now() / 1000)
  const qr = async (expr, range = 3600) => {
    const r = await api(base, key, 'GET', `/api/v1/query_range?query=${encodeURIComponent(expr)}&start=${now - range}&end=${now}&step=60`)
    return { status: r.status, series: r.json?.data?.result?.length ?? null, points: (r.json?.data?.result ?? []).reduce((n, s) => n + s.values.length, 0), error: r.json?.error }
  }
  out.labels = await api(base, key, 'GET', '/api/v1/label/__name__/values').then((r) => ({ status: r.status, names: r.json?.data?.length ?? null }))
  out.requests = await qr('sum by (service) (rate(http_requests_total[5m]))')
  out.checkoutErrorRatio = await qr('sum(rate(http_requests_total{service="checkout",status=~"5.."}[5m])) / sum(rate(http_requests_total{service="checkout"}[5m]))')
  out.paymentsP99 = await qr('histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{service="payments"}[5m])))')
  out.dashboards = []
  for (const d of DASHBOARDS) {
    const r = await api(base, key, 'GET', `/api/v1/control/dashboards/${d.metadata.id}?view=resolved`)
    out.dashboards.push({ id: d.metadata.id, status: r.status, panels: r.json?.resolved ? Object.keys(r.json.resolved.panels ?? {}).length : null })
  }
  const mons = await api(base, key, 'GET', '/api/v1/monitors')
  out.monitors = { status: mons.status, list: (mons.json?.monitors ?? []).map((m) => ({ name: m.name, state: m.state, health: m.health })) }
  const alerts = await api(base, key, 'GET', '/api/v1/alerts')
  out.alerts = { status: alerts.status, firing: (alerts.json?.data?.alerts ?? []).map((x) => `${x.labels?.alertname} ${x.state}`) }
  // One hour: a search holds every span of the window, and 6 hours of this shop is over query's max_spans (18,000).
  const search = await api(base, key, 'GET', `/api/search?q=${encodeURIComponent('{ status = error }')}&start=${now - 3600}&end=${now}&limit=5`)
  const traceId = search.json?.traces?.[0]?.traceID
  out.traceSearch = { status: search.status, found: search.json?.traces?.length ?? null, error: search.json?.error ?? (search.status === 200 ? undefined : search.text.slice(0, 200)) }
  if (traceId) {
    const t = await api(base, key, 'GET', `/api/traces/${traceId}`)
    const spans = (t.json?.batches ?? t.json?.resourceSpans ?? []).flatMap((b) => (b.scopeSpans ?? b.instrumentationLibrarySpans ?? []).flatMap((s) => s.spans ?? []))
    out.trace = { status: t.status, id: traceId, spans: spans.length, errors: spans.filter((s) => s.status?.code === 2 || s.status?.code === 'STATUS_CODE_ERROR').length }
  }
  const logs = await api(base, key, 'GET', `/loki/api/v1/query_range?query=${encodeURIComponent('{service_name="payments"} |= "card provider"')}&start=${(now - 6 * 3600) * 1e9}&end=${now * 1e9}&limit=20`)
  const streams = logs.json?.data?.result ?? []
  out.logs = { status: logs.status, streams: streams.length, lines: streams.reduce((n, s) => n + s.values.length, 0), withTraceId: streams.reduce((n, s) => n + s.values.filter((v) => /trace_id/.test(JSON.stringify(v)) || s.stream?.trace_id).length, 0) }
  console.log(JSON.stringify(out, null, 2))
}

// ───────────────────────── probe ─────────────────────────

async function probe(a) {
  const base = baseUrl(a)
  // The key the gateway lends (the reader key, unless DIR/public.key names another), to look for in every answer.
  const secret = existsSync(join(a.state, 'public.key')) ? readKey(a.state, 'public.key') : readKey(a.state, 'reader.key')
  const now = Math.floor(Date.now() / 1000)
  const form = { 'Content-Type': 'application/x-www-form-urlencoded' }
  const cases = [
    // [what, method, path, body, headers, expect: 'ok' | 'refused']
    ['public session', 'GET', '/api/v1/public', undefined, {}, 'ok'],
    ['whoami', 'GET', '/api/v1/control/whoami', undefined, {}, 'ok'],
    ['instant query', 'GET', `/api/v1/query?query=${encodeURIComponent('sum(up)')}`, undefined, {}, 'ok'],
    ['range query, form POST', 'POST', '/api/v1/query_range', `query=${encodeURIComponent('sum(rate(http_requests_total[5m]))')}&start=${now - 3600}&end=${now}&step=60`, form, 'ok'],
    ['dashboards list', 'GET', '/api/v1/control/dashboards', undefined, {}, 'ok'],
    ['monitors list', 'GET', '/api/v1/monitors', undefined, {}, 'ok'],
    ['alerts', 'GET', '/api/v1/alerts', undefined, {}, 'ok'],
    ['trace search', 'GET', `/api/search?start=${now - 3600}&end=${now}&limit=3`, undefined, {}, 'ok'],
    ['loki labels', 'GET', '/loki/api/v1/labels', undefined, {}, 'ok'],
    ['remote write', 'POST', '/api/v1/write', 'x', { 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'snappy' }, 'refused'],
    ['OTLP traces', 'POST', '/v1/traces', '{}', { 'Content-Type': 'application/json' }, 'refused'],
    ['OTLP logs', 'POST', '/v1/logs', '{}', { 'Content-Type': 'application/json' }, 'refused'],
    ['OTLP metrics', 'POST', '/v1/metrics', '{}', { 'Content-Type': 'application/json' }, 'refused'],
    ['loki push', 'POST', '/loki/api/v1/push', '{}', { 'Content-Type': 'application/json' }, 'refused'],
    ['MCP', 'POST', '/mcp', '{"jsonrpc":"2.0","id":1,"method":"tools/list"}', { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, 'refused'],
    ['agent API', 'GET', '/api/v1/agent/tools', undefined, {}, 'refused'],
    ['OAuth register', 'POST', '/oauth/register', '{}', { 'Content-Type': 'application/json' }, 'refused'],
    ['dashboard PUT', 'PUT', '/api/v1/control/dashboards/shop_overview', '{}', { 'Content-Type': 'application/json' }, 'refused'],
    ['dashboard DELETE', 'DELETE', '/api/v1/control/dashboards/shop_overview', undefined, {}, 'refused'],
    ['dashboard create', 'POST', '/api/v1/control/dashboards', '{}', { 'Content-Type': 'application/json' }, 'refused'],
    ['keys list', 'GET', '/api/v1/control/keys', undefined, {}, 'refused'],
    ['key create', 'POST', '/api/v1/control/keys', '{"name":"x","scopes":["write"]}', { 'Content-Type': 'application/json' }, 'refused'],
    ['settings', 'GET', '/api/v1/control/settings', undefined, {}, 'refused'],
    ['monitor create', 'POST', '/api/v1/monitors', '{}', { 'Content-Type': 'application/json' }, 'refused'],
    ['monitor backtest', 'POST', '/api/v1/monitors/backtest', '{}', { 'Content-Type': 'application/json' }, 'refused'],
    ['query plan', 'GET', `/api/v1/plan?query=${encodeURIComponent('up')}`, undefined, {}, 'refused'],
    ['query as JSON POST', 'POST', '/api/v1/query', '{"query":"up"}', { 'Content-Type': 'application/json' }, 'refused'],
    ['bootstrap', 'POST', '/api/v1/bootstrap', '{}', { 'Content-Type': 'application/json' }, 'refused'],
  ]
  const out = []
  let failed = 0
  let leaked = 0
  for (const [what, method, path, body, headers, expect] of cases) {
    const res = await fetch(`${base}${path}`, { method, headers: { 'User-Agent': 'viz-demo/1', ...headers }, body })
    const text = await res.text()
    const head = [...res.headers].map(([k, v]) => `${k}: ${v}`).join('\n')
    const leak = text.includes(secret) || head.includes(secret) || /viz_[A-Za-z0-9]{16}_[A-Za-z0-9]{40}/.test(text + head)
    const ok = res.status >= 200 && res.status < 300
    // Refused means: not answered 2xx, and not lent the key (no x-viz-public), so not even a 429 of the mode's own.
    const pass = !leak && (expect === 'ok' ? ok : !ok && res.headers.get('x-viz-public') === null && res.status !== 429)
    if (!pass) failed++
    if (leak) leaked++
    out.push({ what, method, path: path.split('?')[0], status: res.status, public: res.headers.get('x-viz-public'), expect, pass, leak })
  }
  console.log(JSON.stringify({ cases: out, failed, leaked }, null, 2))
  if (failed) process.exitCode = 1
}

const COMMANDS = { keys, seed, backfill, 'feeder-up': feederUp, 'feeder-down': feederDown, verify, probe }

if (process.argv[1] && import.meta.url === `file://${resolve(process.argv[1])}`) {
  const a = args(process.argv.slice(2))
  const cmd = COMMANDS[a._[0]]
  try {
    if (!cmd) throw new Error(`usage: demo.mjs ${Object.keys(COMMANDS).join('|')} --state DIR [--url https://…]`)
    if (a._[0] !== 'feeder-down' && typeof a.state !== 'string') throw new Error('--state DIR is required')
    await cmd(a)
  } catch (e) {
    log(`demo: ${e.message}`)
    process.exit(1)
  }
}
