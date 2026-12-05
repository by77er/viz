// Drives spike S20 (retention and physical deletion on a stage) from outside Cloudflare.
//
//   export VIZ_TREE=<checkout deployed from> STATE=<scratch dir> SPIKE_STAGE=s20
//   node driver.mjs probe-up --expires ISO     deploy viz-<stage>-probe (probe.mjs), PROBE_KEY on stdin
//   node driver.mjs probe-down                 delete it
//   node driver.mjs probe '<json>'             one probe operation, printed
//   node driver.mjs write --run R --age old|new [--days-back 3]
//                                              metrics (Remote Write), spans (OTLP/JSON), log records
//                                              (OTLP/JSON) through the stage's gateway, tagged run=R
//   node driver.mjs query --run R --age old|new   PromQL, Tempo (trace by id, search) and Loki for that batch
//   node driver.mjs retention '<json>' [--confirm] [--dry-run]   PUT /api/v1/control/settings/retention
//   node driver.mjs r2list [--prefix P]        objects in the stage's bucket (REST listing)
//   node driver.mjs r2put <key> <text>         write one object (the orphans)
//   node driver.mjs fetch <out dir>            local copy of the Iceberg metadata and every stage tenant's data files
//
// Keys: STATE/keys/admin.key (control) and STATE/keys/rw.key (write and read), from
// deploy/bootstrap.mjs --key-file / --smoke-key-file, mode 0600; never printed. Results go to
// STATE/results/<phase>-<time>.json; what was written to STATE/written.json.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const TREE = process.env.VIZ_TREE
const STATE = process.env.STATE
if (!TREE || !STATE) throw new Error('VIZ_TREE and STATE must be set')
const STAGE = process.env.SPIKE_STAGE ?? 's20'
if (!/^s[0-9]+$/.test(STAGE)) throw new Error('SPIKE_STAGE: a spike stage name such as s20')
const TENANT = process.env.SPIKE_TENANT ?? `${STAGE}-ret`
const PROBE = `viz-${STAGE}-probe`
const BUCKET = `viz-${STAGE}-lake`
const HERE = new URL('.', import.meta.url).pathname
const cfm = await import(pathToFileURL(join(TREE, 'deploy', 'lib', 'cf.mjs')).href)
const { wrangler } = await import(pathToFileURL(join(TREE, 'deploy', 'lib', 'wrangler.mjs')).href)
const { remoteWrite } = await import(pathToFileURL(join(TREE, 'deploy', 'lib', 'prw.mjs')).href)
mkdirSync(join(STATE, 'results'), { recursive: true })

const DAY = 86_400_000
const key = (name) => readFileSync(join(STATE, 'keys', `${name}.key`), 'utf8').trim()
function save(phase, data) {
  const f = join(STATE, 'results', `${phase}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  writeFileSync(f, JSON.stringify(data, null, 1) + '\n')
  return f
}
let sub
const subdomain = async () => (sub ??= await cfm.workersSubdomain())
const gateway = async () => `https://viz-${STAGE}-gateway.${await subdomain()}.workers.dev`

// ───────────────────────────── the probe Worker ─────────────────────────────

async function probeUp(expires) {
  if (!(Date.parse(expires) > Date.now()) || Date.parse(expires) - Date.now() > 5 * 3_600_000) throw new Error('--expires: an ISO time at most 5 hours ahead')
  const cfg = {
    name: PROBE,
    main: join(HERE, 'probe.mjs'),
    compatibility_date: '2026-10-01',
    workers_dev: true,
    preview_urls: false,
    durable_objects: {
      bindings: [
        { name: 'PUBLISHER', class_name: 'Publisher', script_name: `viz-${STAGE}-publisher` },
        { name: 'LEDGER', class_name: 'Ledger', script_name: `viz-${STAGE}-ingest` },
      ],
    },
    queues: { producers: [{ binding: 'MAINT', queue: `viz-${STAGE}-maint` }] },
    vars: { DEADLINE: expires, CELL: 'cell-0' },
    observability: { enabled: false },
  }
  const file = join(STATE, 'probe-wrangler.json')
  writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n')
  await wrangler(['deploy', '-c', file], { label: 'probe deploy' })
  if (!existsSync(join(STATE, 'probe.key'))) writeFileSync(join(STATE, 'probe.key'), randomBytes(32).toString('hex') + '\n', { mode: 0o600 })
  await wrangler(['secret', 'put', 'PROBE_KEY', '--name', PROBE], { input: readFileSync(join(STATE, 'probe.key'), 'utf8').trim(), label: 'secret PROBE_KEY', quiet: true })
  console.log(`${PROBE} deployed; PROBE_KEY set on stdin; deadline ${expires}`)
}

async function probeDown() {
  const gone = await cfm.deleteScript(PROBE)
  console.log(`${PROBE}: ${gone ? 'deleted' : 'not there'}; still listed: ${(await cfm.listScripts()).some((s) => s.id === PROBE)}`)
}

export async function probe(op) {
  const url = `https://${PROBE}.${await subdomain()}.workers.dev/`
  const res = await fetch(url, { method: 'POST', headers: { 'x-key': readFileSync(join(STATE, 'probe.key'), 'utf8').trim(), 'content-type': 'application/json' }, body: JSON.stringify({ tenant: TENANT, ...op }) })
  const text = await res.text()
  try {
    return { status: res.status, body: JSON.parse(text) }
  } catch {
    return { status: res.status, body: text.slice(0, 500) }
  }
}

// ───────────────────────────── data ─────────────────────────────

const hex = (n) => randomBytes(n).toString('hex')
const attrs = (o) => Object.entries(o).map(([k, v]) => ({ key: k, value: { stringValue: v } }))

/** One batch of each signal, at `t0` (ms), tagged with run and age. */
async function write(run, age, daysBack) {
  const base = await gateway()
  const rw = key('rw')
  const t0 = age === 'old' ? Date.now() - daysBack * DAY : Date.now() - 60_000
  const service = `${STAGE}-${age}-${run}`
  const series = [0, 1, 2].map((i) => ({ labels: { __name__: `${STAGE}_retention_probe`, run, age, series: String(i), job: service, instance: `i-${i}` }, samples: [0, 15_000, 30_000].map((d, k) => [t0 + d, i * 10 + k]) }))
  const m = await remoteWrite(base, rw, series)
  const traceId = hex(16)
  const spans = [0, 1, 2].map((i) => ({ traceId, spanId: hex(8), name: `op-${i}`, kind: 2, startTimeUnixNano: String(BigInt(t0 + i * 1000) * 1_000_000n), endTimeUnixNano: String(BigInt(t0 + i * 1000 + 250) * 1_000_000n) }))
  const traces = { resourceSpans: [{ resource: { attributes: attrs({ 'service.name': service, 'service.instance.id': 'i-0' }) }, scopeSpans: [{ scope: { name: 's20' }, spans }] }] }
  const logRecords = [0, 1, 2].map((i) => ({ timeUnixNano: String(BigInt(t0 + i * 1000) * 1_000_000n), severityNumber: 9, severityText: 'INFO', body: { stringValue: `${age} line ${i} of ${run}` } }))
  const logs = { resourceLogs: [{ resource: { attributes: attrs({ 'service.name': service }) }, scopeLogs: [{ scope: { name: 's20' }, logRecords }] }] }
  const post = async (path, body) => {
    for (let a = 0; ; a++) {
      const res = await fetch(base + path, { method: 'POST', headers: { Authorization: `Bearer ${rw}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const text = await res.text()
      if (res.status < 300 || a >= 5 || ![429, 502, 503].includes(res.status)) return { status: res.status, text: text.slice(0, 300) }
      await new Promise((r) => setTimeout(r, 2000))
    }
  }
  const out = { run, age, at: new Date().toISOString(), t0, t0Iso: new Date(t0).toISOString(), service, traceId, metrics: { status: m.status, text: m.text?.slice(0, 300) }, traces: await post('/v1/traces', traces), logs: await post('/v1/logs', logs) }
  const f = join(STATE, 'written.json')
  const all = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : []
  all.push(out)
  writeFileSync(f, JSON.stringify(all, null, 1) + '\n')
  console.log(JSON.stringify(out))
}

/** What each read path answers for one written batch. */
async function query(run, age) {
  const w = JSON.parse(readFileSync(join(STATE, 'written.json'), 'utf8')).find((x) => x.run === run && x.age === age)
  if (!w) throw new Error(`nothing written for ${run}/${age}`)
  const base = await gateway()
  const h = { Authorization: `Bearer ${key('rw')}`, Accept: 'application/json' }
  const get = async (path) => {
    const res = await fetch(base + path, { headers: h })
    const text = await res.text()
    let body
    try {
      body = JSON.parse(text)
    } catch {
      body = text.slice(0, 300)
    }
    return { status: res.status, body }
  }
  const sec = (ms) => (ms / 1000).toFixed(3)
  const prom = await get(`/api/v1/query?${new URLSearchParams({ query: `${STAGE}_retention_probe{run="${run}",age="${age}"}[5m]`, time: sec(w.t0 + 60_000) })}`)
  const promSamples = prom.body?.data?.result?.reduce((a, r) => a + (r.values?.length ?? 0), 0) ?? null
  const tempo = await get(`/api/traces/${w.traceId}`)
  const tempoSpans = Array.isArray(tempo.body?.batches) ? tempo.body.batches.reduce((a, b) => a + (b.scopeSpans ?? b.instrumentationLibrarySpans ?? []).reduce((x, s) => x + (s.spans?.length ?? 0), 0), 0) : Array.isArray(tempo.body?.trace?.resourceSpans) ? tempo.body.trace.resourceSpans.reduce((a, b) => a + b.scopeSpans.reduce((x, s) => x + s.spans.length, 0), 0) : null
  const search = await get(`/api/search?${new URLSearchParams({ q: `{ resource.service.name = "${w.service}" }`, start: String(Math.floor((w.t0 - 600_000) / 1000)), end: String(Math.ceil((w.t0 + 600_000) / 1000)) })}`)
  const loki = await get(`/loki/api/v1/query_range?${new URLSearchParams({ query: `{service_name="${w.service}"}`, start: String(BigInt(w.t0 - 600_000) * 1_000_000n), end: String(BigInt(w.t0 + 600_000) * 1_000_000n), limit: '100' })}`)
  const lokiLines = loki.body?.data?.result?.reduce((a, r) => a + (r.values?.length ?? 0), 0) ?? null
  const out = {
    run, age, at: new Date().toISOString(), t0Iso: w.t0Iso,
    promql: { status: prom.status, samples: promSamples, error: prom.status === 200 ? undefined : prom.body },
    tempoTraceById: { status: tempo.status, spans: tempoSpans, error: tempo.status === 200 ? undefined : tempo.body },
    tempoSearch: { status: search.status, traces: search.body?.traces?.length ?? null, error: search.status === 200 ? undefined : search.body },
    loki: { status: loki.status, lines: lokiLines, error: loki.status === 200 ? undefined : loki.body },
  }
  console.log(JSON.stringify(out))
  save(`query-${run}-${age}`, out)
}

async function retention(value, confirm, dryRun) {
  const base = await gateway()
  const res = await fetch(`${base}/api/v1/control/settings/retention`, { method: 'PUT', headers: { Authorization: `Bearer ${key('admin')}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ value, ...(confirm ? { confirmShorter: true } : {}), ...(dryRun ? { dryRun: true } : {}) }) })
  const text = await res.text()
  const out = { at: new Date().toISOString(), request: { value, confirmShorter: confirm, dryRun }, status: res.status, body: (() => { try { return JSON.parse(text) } catch { return text.slice(0, 500) } })() }
  console.log(JSON.stringify(out, null, 1))
  save('retention', out)
}

// ───────────────────────────── R2 ─────────────────────────────

async function list(prefix = '') {
  const objs = []
  let cursor
  for (;;) {
    const p = new URLSearchParams({ per_page: '1000' })
    if (prefix) p.set('prefix', prefix)
    if (cursor) p.set('cursor', cursor)
    const j = await cfm.cf('GET', `/r2/buckets/${BUCKET}/objects?${p}`)
    for (const o of j.result ?? []) objs.push({ key: o.key, size: o.size, uploaded: o.last_modified })
    cursor = j.result_info?.cursor
    if (!cursor || !j.result_info?.is_truncated) break
  }
  return objs
}

async function r2put(k, text) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${cfm.account()}/r2/buckets/${BUCKET}/objects/${k.split('/').map(encodeURIComponent).join('/')}`, { method: 'PUT', headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, 'Content-Type': 'application/octet-stream' }, body: text })
  console.log(JSON.stringify({ key: k, status: res.status, at: new Date().toISOString() }))
}

async function fetchCopy(outDir) {
  const keys = (await list()).map((o) => o.key).filter((k) => k.startsWith('cell-0/iceberg/') || k.includes(`/tenant=${STAGE}-`))
  for (const k of keys) {
    const res = await cfm.cf('GET', `/r2/buckets/${BUCKET}/objects/${encodeURIComponent(k)}`, undefined, { raw: true })
    if (!res.ok) throw new Error(`GET ${k}: ${res.status}`)
    mkdirSync(join(outDir, k, '..'), { recursive: true })
    writeFileSync(join(outDir, k), new Uint8Array(await res.arrayBuffer()))
  }
  console.log(`fetched ${keys.length} objects into ${outDir}`)
}

const [cmd, ...rest] = process.argv.slice(2)
const flag = (k) => {
  const i = rest.indexOf(`--${k}`)
  return i >= 0 ? rest[i + 1] : undefined
}
if (cmd === 'probe-up') await probeUp(flag('expires'))
else if (cmd === 'probe-down') await probeDown()
else if (cmd === 'probe') console.log(JSON.stringify(await probe(JSON.parse(rest[0])), null, 1))
else if (cmd === 'write') await write(flag('run'), flag('age'), Number(flag('days-back') ?? 3))
else if (cmd === 'query') await query(flag('run'), flag('age'))
else if (cmd === 'retention') await retention(JSON.parse(rest[0]), rest.includes('--confirm'), rest.includes('--dry-run'))
else if (cmd === 'r2list') {
  const objs = await list(flag('prefix') ?? '')
  const f = save('r2list', objs)
  for (const o of objs) console.log(`${o.uploaded}  ${String(o.size).padStart(8)}  ${o.key}`)
  console.log(`${objs.length} objects; ${f}`)
} else if (cmd === 'r2put') await r2put(rest[0], rest[1])
else if (cmd === 'fetch') await fetchCopy(rest[0])
else throw new Error(`unknown command ${cmd}`)
