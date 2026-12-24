#!/usr/bin/env node
// The demo stage's operator script. Run with Node 22's type stripping (it imports ../src/*.ts):
//
//   node --experimental-strip-types demo/scripts/demo.mjs <command> --state DIR [--url https://…]
//
//   keys        with DIR/owner.key (bootstrap.mjs --key-file), create the demo's keys through
//               control, each into a new 0600 file of DIR: feeder.key (write), seed.key
//               (dashboards:apply, monitors:write, monitors:read), oncall.key (monitors:read,
//               monitors:ack), reader.key (read, dashboards:read, monitors:read). A file that
//               exists is kept and its key not made again.
//   seed        dashboards, on-call channels and monitors (src/catalog.ts) through control and the
//               ruler, with seed.key; idempotent: what exists and is equal is left, what differs is
//               updated
//   backfill    the recent past with feeder.key, inside what ingest accepts: metrics for the last
//               --metrics-minutes (default 55; edge's accept window is 60), spans and log records
//               for the last --signals-hours (default 6; their window is 24 hours)
//   up          deploy the stage's two helpers, each stopping by itself at --expires (required):
//               viz-demo-feeder (cron every minute, no workers.dev route) with VIZ_URL and the secret
//               INGEST_KEY from feeder.key on wrangler's stdin, and viz-demo-receiver (workers.dev, no
//               secret), which answers the monitors' notifications. Needs the Cloudflare credentials.
//   down        delete both. Needs the Cloudflare credentials.
//   acknowledge --monitor <name> [--at <ISO time>]: acknowledge its firing alerts with oncall.key, as
//               someone on call would; the monitor page then says who has it. With --at, wait until
//               then, and ask again every 5 s for up to 3 minutes while nothing is firing yet
//   verify      read back through the public API with reader.key: series, dashboards, monitors, a
//               trace, logs; prints JSON, never a key
//
// The stage's URL comes from --url or DIR/url. Keys are read from DIR only, sent only as an
// Authorization header to that URL, and never printed or logged.
import { chmodSync, existsSync, openSync, readFileSync, writeSync, closeSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DASHBOARDS, MONITORS, notifier } from '../src/catalog.ts'
import { accepted, push } from '../src/push.ts'
import { MINUTE, windowsBetween } from '../src/schedule.ts'
import { DEFAULT_SEED } from '../src/shop.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..')
const FEEDER = 'viz-demo-feeder'
const RECEIVER = 'viz-demo-receiver'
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

/** The stand-in for the shop's chat service, next to the stage's gateway on workers.dev. */
function receiverUrl(base) {
  const url = base.replace('://viz-demo-gateway.', `://${RECEIVER}.`)
  if (url === base) throw new Error(`the stage's URL must be viz-demo-gateway's on workers.dev, to know ${RECEIVER}'s`)
  return url
}

// ───────────────────────── keys ─────────────────────────

/** Their names are what the dashboards and the monitors' histories show for who did something. */
export const KEYS = [
  ['feeder.key', 'demo feeder', ['write']],
  ['seed.key', 'shop-ci', ['dashboards:apply', 'monitors:write', 'monitors:read']],
  ['oncall.key', 'payments on call', ['monitors:read', 'monitors:ack']],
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
  const report = { dashboards: [], notifier: null, monitors: [] }
  for (const { owner, spec } of DASHBOARDS) {
    const id = spec.metadata.id
    const got = await settled(() => api(base, key, 'GET', `/api/v1/control/dashboards/${id}`), `read dashboard ${id}`, [200, 404])
    if (got.status === 404) {
      const r = await settled(() => api(base, key, 'POST', '/api/v1/control/dashboards', { spec, owner, message: 'created by demo/scripts/demo.mjs seed' }), `create dashboard ${id}`, [201])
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
  // Whom the monitors tell, before the monitors that name them. The ruler shows a stored URL redacted, so it is always put.
  const channels = await settled(() => api(base, key, 'PUT', '/api/v1/monitors/notifier', notifier(receiverUrl(base))), 'set the on-call channels')
  report.notifier = channels.status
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

// ───────────────────────── the stage's helpers ─────────────────────────

async function up(a) {
  if (!a.expires || !Number.isFinite(Date.parse(a.expires))) throw new Error('--expires <ISO time> is required')
  const base = baseUrl(a)
  const EXPIRES_AT = new Date(a.expires).toISOString()
  const { wrangler } = await import('../../deploy/lib/wrangler.mjs')
  const dir = join(REPO, 'deploy', 'generated', 'stage-demo')
  mkdirSync(dir, { recursive: true })
  const common = {
    compatibility_date: '2026-10-01',
    // A fetch to the stage's workers.dev URL from a Worker of the same account goes out as a public request.
    compatibility_flags: ['global_fetch_strictly_public'],
    preview_urls: false,
    observability: { enabled: true, head_sampling_rate: 1 },
  }
  const deploy = async (name, config) => {
    const path = join(dir, `${name}.jsonc`)
    writeFileSync(path, JSON.stringify({ name, ...common, ...config }, null, 2))
    await wrangler(['deploy', '--config', path], { label: name })
  }
  await deploy(RECEIVER, { main: join(REPO, 'demo', 'src', 'receiver.ts'), workers_dev: true, vars: { EXPIRES_AT } })
  await deploy(FEEDER, { main: join(REPO, 'demo', 'src', 'feeder.ts'), workers_dev: false, triggers: { crons: ['* * * * *'] }, vars: { VIZ_URL: base, EXPIRES_AT } })
  await wrangler(['secret', 'put', 'INGEST_KEY', '--name', FEEDER], { input: readKey(a.state, 'feeder.key'), label: `${FEEDER} secret`, quiet: true })
  log(`up: ${RECEIVER} (workers.dev, no secret) and ${FEEDER} (cron every minute, no workers.dev route, INGEST_KEY from feeder.key) deployed; both stop at ${EXPIRES_AT}`)
}

async function down() {
  const { deleteScript } = await import('../../deploy/lib/cf.mjs')
  for (const name of [FEEDER, RECEIVER]) log(`down: ${(await deleteScript(name)) ? `${name} deleted` : `${name}: nothing to delete`}`)
}

// ───────────────────────── on call ─────────────────────────

async function acknowledge(a) {
  if (typeof a.monitor !== 'string') throw new Error('--monitor <name> is required')
  const base = baseUrl(a)
  const key = readKey(a.state, 'oncall.key')
  const list = await settled(() => api(base, key, 'GET', '/api/v1/monitors'), 'list monitors')
  const m = (list.json?.monitors ?? []).find((x) => x.name === a.monitor)
  if (!m) throw new Error(`no monitor named ${JSON.stringify(a.monitor)}`)
  const at = a.at === undefined ? 0 : Date.parse(a.at)
  if (!Number.isFinite(at)) throw new Error('--at <ISO time>')
  if (at > Date.now()) {
    log(`acknowledge: waiting until ${new Date(at).toISOString()}`)
    await sleep(at - Date.now())
  }
  for (const until = Date.now() + (at ? 3 * MINUTE : 0); ; await sleep(5000)) {
    const r = await settled(() => api(base, key, 'POST', `/api/v1/monitors/${m.id}/acknowledge`, {}), `acknowledge ${m.name}`)
    const acknowledged = r.json?.acknowledged?.length ?? 0
    if (acknowledged === 0 && Date.now() < until) continue
    console.log(JSON.stringify({ monitor: m.name, acknowledged, at: new Date().toISOString(), status: r.status, ...(acknowledged ? {} : { said: r.text.slice(0, 300) }) }))
    if (acknowledged === 0) process.exitCode = 1
    return
  }
}

// ───────────────────────── verify ─────────────────────────

async function verify(a) {
  const base = baseUrl(a)
  const key = readKey(a.state, 'reader.key')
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
  for (const { spec } of DASHBOARDS) {
    const r = await api(base, key, 'GET', `/api/v1/control/dashboards/${spec.metadata.id}?view=resolved`)
    out.dashboards.push({ id: spec.metadata.id, status: r.status, panels: r.json?.resolved ? Object.keys(r.json.resolved.panels ?? {}).length : null })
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

const COMMANDS = { keys, seed, backfill, up, down, acknowledge, verify }

if (process.argv[1] && import.meta.url === `file://${resolve(process.argv[1])}`) {
  const a = args(process.argv.slice(2))
  const cmd = COMMANDS[a._[0]]
  try {
    if (!cmd) throw new Error(`usage: demo.mjs ${Object.keys(COMMANDS).join('|')} --state DIR [--url https://…]`)
    if (a._[0] !== 'down' && typeof a.state !== 'string') throw new Error('--state DIR is required')
    await cmd(a)
  } catch (e) {
    log(`demo: ${e.message}`)
    process.exit(1)
  }
}
