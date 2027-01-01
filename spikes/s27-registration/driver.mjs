// Drives spike S27 (registration before writes, D111) from outside Cloudflare.
//
//   export VIZ_TREE=<checkout deployed from> STATE=<scratch dir>
//   node driver.mjs probe-up --expires ISO     deploy viz-reg-probe (probe.mjs); its key goes in on stdin
//   node driver.mjs probe-down                 delete it
//   node driver.mjs create --label L --n 25 [--paths a,b] [--slots 1] [--pause ms]
//        tenants reg-L-00…, one after another. Each: created (`provision`), a key for its senders made
//        through the control API, then at once the first request of one sender of every slot on every path,
//        all together, each sent again as the refusal says until it is stored. Prints what the first
//        attempts got and the times from the start of the creation.
//        --slots 1: only the tenant's first slot; --paths '': nothing is written, and no key made unless --key 1
//   node driver.mjs more --label L [--slots 1|all] [--paths …]     the same first requests, for tenants that exist
//   node driver.mjs writers --labels L1,L2 --seconds 600 [--every 2000]
//        keep writing: one sender per tenant, path and slot, a request every --every ms, sent again as told
//        until it is stored; every answer goes to STATE/writers-<start>.jsonl
//   node driver.mjs check --file STATE/writers-….jsonl    every stored request of that file is answered by a query, once
//   node driver.mjs streams --label L          what the shards and the ledger know of these tenants' streams
//   node driver.mjs spread --tenant T --slots 8 --spread 2    a pool of the tenant's own, through the control API
//   node driver.mjs open --label L --n 20      wakes n shards that no tenant has: what a new shard costs without
//        any registration (`usage.mjs --labels L`)
//   node driver.mjs burst --label L --n 300 [--calls 4]     one new shard gets n new tenants at once: how long until each stream
//        is registered; --calls sets how many ledgers it asks at once (`maxRegistrations`)
//   node driver.mjs ids                        STATE/ids.json for spikes/s10-signals-trial/analytics.mjs
//
// Keys: STATE/probe.key and STATE/tenants.json (each tenant's admin and senders' key), mode 0600, never
// printed. Results: STATE/results/<what>-<time>.json.
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const TREE = process.env.VIZ_TREE
const STATE = process.env.STATE
if (!TREE || !STATE) throw new Error('VIZ_TREE and STATE must be set')
const STAGE = 'reg'
const PROBE = `viz-${STAGE}-probe`
const HERE = new URL('.', import.meta.url).pathname
const lib = (f) => import(pathToFileURL(join(TREE, 'deploy', 'lib', f)).href)
const cfm = await lib('cf.mjs')
const { wrangler } = await lib('wrangler.mjs')
const { remoteWriteBody, remoteWriteHeaders, percentiles } = await lib('prw.mjs')
const { evaluateExports } = await lib('schemas.mjs')
// The deployment's own routing (shard/src/pool.ts), so a sender is made for a slot on purpose.
const { values: [slotFor, tenantSlots, signalPool, shardName] } = evaluateExports(['slotFor', 'tenantSlots', 'signalPool', 'shardName'].map((name) => ({ module: 'shard/src/pool.ts', name })))
mkdirSync(join(STATE, 'results'), { recursive: true })

const args = process.argv.slice(2)
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`)
  return i >= 0 ? args[i + 1] : d
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const DEFAULT_MAP = { pool: 'shared/c1', slots: 8, spread: 2, epoch: 1 }
let sub
const host = async (worker) => `https://${worker}.${(sub ??= await cfm.workersSubdomain())}.workers.dev`
const TENANTS = join(STATE, 'tenants.json')
const tenants = () => (existsSync(TENANTS) ? JSON.parse(readFileSync(TENANTS, 'utf8')) : {})
const remember = (name, patch) => {
  const all = tenants()
  all[name] = { ...all[name], ...patch }
  writeFileSync(TENANTS, JSON.stringify(all, null, 1) + '\n', { mode: 0o600 })
}
const labelled = (label) => Object.keys(tenants()).filter((t) => t.startsWith(`reg-${label}-`)).sort()
function save(what, data) {
  const f = join(STATE, 'results', `${what}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  writeFileSync(f, JSON.stringify(data, null, 1) + '\n')
  return f
}

// ───────────────────────────── the probe Worker ─────────────────────────────

async function probeUp(expires) {
  if (!(Date.parse(expires) > Date.now()) || Date.parse(expires) - Date.now() > 24 * 3_600_000) throw new Error('--expires: an ISO time at most 24 hours ahead')
  const cfg = {
    name: PROBE, main: join(HERE, 'probe.mjs'), compatibility_date: '2026-10-01', workers_dev: true, preview_urls: false,
    durable_objects: { bindings: [
      { name: 'TENANT', class_name: 'Tenant', script_name: `viz-${STAGE}-control` },
      { name: 'SHARD', class_name: 'Shard', script_name: `viz-${STAGE}-ingest` },
      { name: 'LEDGER', class_name: 'Ledger', script_name: `viz-${STAGE}-ingest` },
    ] },
    vars: { DEADLINE: expires },
    observability: { enabled: false },
  }
  const file = join(STATE, 'probe-wrangler.json')
  writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n')
  await wrangler(['deploy', '-c', file], { label: 'probe deploy' })
  if (!existsSync(join(STATE, 'probe.key'))) writeFileSync(join(STATE, 'probe.key'), randomBytes(32).toString('hex') + '\n', { mode: 0o600 })
  await wrangler(['secret', 'put', 'PROBE_KEY', '--name', PROBE], { input: readFileSync(join(STATE, 'probe.key'), 'utf8').trim(), label: 'secret PROBE_KEY', quiet: true })
  console.log(`${PROBE} deployed; its key set on stdin; deadline ${expires}`)
}
async function probeDown() {
  const gone = await cfm.deleteScript(PROBE)
  console.log(`${PROBE}: ${gone ? 'deleted' : 'not there'}; still listed: ${(await cfm.listScripts()).some((s) => s.id === PROBE)}`)
}
async function probe(op) {
  const res = await fetch(await host(PROBE), { method: 'POST', headers: { 'x-key': readFileSync(join(STATE, 'probe.key'), 'utf8').trim(), 'content-type': 'application/json' }, body: JSON.stringify(op) })
  const text = await res.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    body = text.slice(0, 300)
  }
  return { status: res.status, body }
}

// ───────────────────────────── the paths ─────────────────────────────

const attrs = (o) => Object.entries(o).map(([k, v]) => ({ key: k, value: { stringValue: v } }))
const nano = (ms) => String(BigInt(ms) * 1_000_000n)
const hex = (n) => randomBytes(n).toString('hex')
const JSON_TYPE = { 'Content-Type': 'application/json' }
const resource = (sender) => ({ attributes: attrs({ 'service.name': 'reg', 'service.instance.id': sender }) })
/** One small request of `sender` at `at` (ms), the same bytes each time it is sent. */
const PATHS = {
  prw: { signal: 'metrics', make: (sender, at) => ({ path: '/api/v1/write', headers: remoteWriteHeaders(''), body: remoteWriteBody([{ labels: { __name__: 'reg_up', job: 'reg', instance: sender }, samples: [[at, 1]] }]) }) },
  metrics: { signal: 'metrics', make: (sender, at) => ({ path: '/v1/metrics', headers: JSON_TYPE, body: JSON.stringify({ resourceMetrics: [{ resource: resource(sender), scopeMetrics: [{ metrics: [{ name: 'reg.gauge', gauge: { dataPoints: [{ timeUnixNano: nano(at), asDouble: 1 }] } }] }] }] }) }) },
  traces: { signal: 'traces', make: (sender, at) => { const traceId = hex(16); return { traceId, path: '/v1/traces', headers: JSON_TYPE, body: JSON.stringify({ resourceSpans: [{ resource: resource(sender), scopeSpans: [{ spans: [{ traceId, spanId: hex(8), name: 'op', kind: 2, startTimeUnixNano: nano(at), endTimeUnixNano: nano(at + 5) }] }] }] }) } } },
  logs: { signal: 'logs', make: (sender, at) => ({ path: '/v1/logs', headers: JSON_TYPE, body: JSON.stringify({ resourceLogs: [{ resource: resource(sender), scopeLogs: [{ logRecords: [{ timeUnixNano: nano(at), severityNumber: 9, body: { stringValue: `otlp ${at}` } }] }] }] }) }) },
  loki: { signal: 'logs', make: (sender, at) => ({ path: '/loki/api/v1/push', headers: JSON_TYPE, body: JSON.stringify({ streams: [{ stream: { job: 'reg', instance: sender, via: 'loki' }, values: [[nano(at), `loki ${at}`]] }] }) }) },
}
const pathsOf = (s) => (s === undefined ? Object.keys(PATHS) : s.split(',').filter(Boolean))
const mapOfPath = (p, map) => (PATHS[p].signal === 'metrics' ? map : signalPool(map, PATHS[p].signal))
/** A sender whose requests on this path go to `slot` (every path routes by job and instance). */
function senderOf(p, map, tenant, slot, prefix = 's') {
  for (let i = 0; i < 10_000; i++) if (slotFor(mapOfPath(p, map), tenant, `job=reg\u0000instance=${prefix}-${i}`) === slot) return `${prefix}-${i}`
  throw new Error(`no sender of ${tenant} routes to slot ${slot}`)
}
const slotsOf = (tenant, map, which) => (which === undefined || which === 'all' ? tenantSlots(map, tenant) : tenantSlots(map, tenant).slice(0, Number(which)))

/** Send one request until it is stored, waiting what each refusal says. 401: the key is not yet visible where the request arrived (KV); asked again after 200 ms. */
async function untilStored(base, key, req, t0, maxMs = 90_000) {
  const attempts = []
  for (;;) {
    const at = performance.now()
    let status = 0
    let retryAfter = null
    let text = ''
    try {
      const res = await fetch(base + req.path, { method: 'POST', headers: { ...req.headers, Authorization: `Bearer ${key}` }, body: req.body })
      status = res.status
      retryAfter = res.headers.get('Retry-After')
      text = (await res.text()).slice(0, 200)
    } catch (e) {
      text = String(e.cause?.code ?? e.message)
    }
    const end = performance.now()
    attempts.push({ status, startMs: Math.round(at - t0), endMs: Math.round(end - t0), ...(retryAfter ? { retryAfter } : {}), ...(status >= 300 || status === 0 ? { text } : {}) })
    if (status === 200 || status === 204) return { stored: true, attempts }
    if (end - t0 > maxMs || (status >= 400 && ![401, 429].includes(status) && status < 500)) return { stored: false, attempts }
    await sleep(status === 401 ? 200 : retryAfter ? Number(retryAfter) * 1000 : 1000)
  }
}

/** The first request of one sender of every chosen slot on every chosen path, all at once. */
async function firstWrites(base, tenant, map, key, paths, slots, t0) {
  const at = Date.now()
  return Promise.all(paths.flatMap((p) => slotsOf(tenant, map, slots).map(async (slot) => ({ path: p, slot, ...(await untilStored(base, key, PATHS[p].make(senderOf(p, map, tenant, slot), at), t0)) }))))
}

const summary = (rows) => {
  const writes = rows.flatMap((r) => r.writes)
  const first = {}
  for (const w of writes) first[`${w.path} ${w.attempts[0].status}`] = (first[`${w.path} ${w.attempts[0].status}`] ?? 0) + 1
  const refused = writes.filter((w) => w.attempts.some((a) => a.status !== 401 && !(a.status >= 200 && a.status < 300)))
  const ok = (w) => w.attempts.at(-1).endMs
  return {
    tenants: rows.length, firstRequests: writes.length, firstAnswers: first,
    refusedOtherThan401: refused.length, refusals: [...new Set(refused.flatMap((w) => w.attempts.filter((a) => a.status !== 401 && a.status >= 300).map((a) => `${a.status} retry ${a.retryAfter ?? '-'}: ${a.text}`)))].slice(0, 6),
    maxAttempts: Math.max(0, ...writes.map((w) => w.attempts.length)), notStored: writes.filter((w) => !w.stored).length,
    createMs: percentiles(rows.filter((r) => r.createMs !== undefined).map((r) => r.createMs)),
    keyMs: percentiles(rows.filter((r) => r.keyMs !== undefined).map((r) => r.keyMs)),
    firstStoredMs: percentiles(rows.filter((r) => r.writes.length).map((r) => Math.min(...r.writes.map(ok)))),
    allStoredMs: percentiles(rows.filter((r) => r.writes.length).map((r) => Math.max(...r.writes.map(ok)))),
  }
}

async function create(label, n, { paths, slots, pause, key }) {
  const base = await host(`viz-${STAGE}-gateway`)
  const rows = []
  const from = new Date().toISOString()
  const start = labelled(label).length
  for (let i = start; i < start + n; i++) {
    const tenant = `reg-${label}-${String(i).padStart(2, '0')}`
    const at = new Date().toISOString()
    const t0 = performance.now()
    const made = await probe({ op: 'provision', tenant })
    if (made.status !== 201) throw new Error(`provision ${tenant}: ${made.status} ${JSON.stringify(made.body).slice(0, 300)}`)
    const createMs = Math.round(performance.now() - t0)
    remember(tenant, { admin: made.body.key, map: DEFAULT_MAP })
    let writes = []
    let keyMs
    if (paths.length || key) {
      // The senders' key, as an operator makes it: through the control API with the first key.
      const t1 = performance.now()
      let res
      for (let a = 0; a < 100; a++) {
        res = await fetch(`${base}/api/v1/control/keys`, { method: 'POST', headers: { Authorization: `Bearer ${made.body.key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'senders', scopes: ['write', 'read'] }) })
        if (res.status !== 401) break
        await res.arrayBuffer()
        await sleep(200)
      }
      const body = await res.json()
      if (res.status !== 201) throw new Error(`key for ${tenant}: ${res.status} ${body.code ?? ''}`)
      keyMs = Math.round(performance.now() - t1)
      remember(tenant, { rw: body.secret })
      writes = await firstWrites(base, tenant, DEFAULT_MAP, body.secret, paths, slots, t0)
    }
    rows.push({ tenant, at, createMs, insideMs: made.body.ms, ...(keyMs === undefined ? {} : { keyMs }), writes })
    await sleep(pause)
  }
  const s = summary(rows)
  const f = save(`create-${label}`, { label, from, to: new Date().toISOString(), summary: s, rows })
  console.log(JSON.stringify({ label, from, to: new Date().toISOString(), ...s }, null, 1))
  console.log(f)
}

async function more(label, { paths, slots }) {
  const base = await host(`viz-${STAGE}-gateway`)
  const all = tenants()
  const rows = []
  for (const tenant of labelled(label)) {
    const t0 = performance.now()
    rows.push({ tenant, writes: await firstWrites(base, tenant, all[tenant].map, all[tenant].rw, paths, slots, t0) })
  }
  const s = summary(rows)
  console.log(JSON.stringify({ label, at: new Date().toISOString(), ...s }, null, 1))
  console.log(save(`more-${label}`, { label, summary: s, rows }))
}

// ───────────────────────────── senders that keep writing ─────────────────────────────

async function writers(labels, seconds, every) {
  const base = await host(`viz-${STAGE}-gateway`)
  const all = tenants()
  const file = join(STATE, `writers-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`)
  const until = Date.now() + seconds * 1000
  const names = labels.flatMap((l) => (all[l] ? [l] : labelled(l)))
  const senders = names.flatMap((tenant) => Object.keys(PATHS).flatMap((p) => tenantSlots(all[tenant].map, tenant).map((slot) => ({ tenant, p, slot, sender: senderOf(p, all[tenant].map, tenant, slot, 'w') }))))
  console.log(`${senders.length} senders of ${names.length} tenants, one request each every ${every} ms, until ${new Date(until).toISOString()}: ${file}`)
  let stop = false
  process.on('SIGTERM', () => (stop = true))
  await Promise.all(senders.map(async (s, i) => {
    await sleep((i * every) / senders.length)
    while (!stop && Date.now() < until) {
      const at = Date.now()
      const req = PATHS[s.p].make(s.sender, at)
      const r = await untilStored(base, all[s.tenant].rw, req, performance.now(), 180_000)
      appendFileSync(file, JSON.stringify({ at, tenant: s.tenant, path: s.p, slot: s.slot, sender: s.sender, ...(req.traceId ? { traceId: req.traceId } : {}), ...r }) + '\n')
      await sleep(Math.max(0, at + every - Date.now()))
    }
  }))
  console.log(JSON.stringify(readWriters(file).summary, null, 1))
}
function readWriters(file) {
  const rows = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  const answers = {}
  const refusals = {}
  const minutes = {}
  for (const r of rows) for (const a of r.attempts) {
    answers[`${r.path} ${a.status}`] = (answers[`${r.path} ${a.status}`] ?? 0) + 1
    if (a.status < 200 || a.status >= 300) {
      const k = `${a.status} ${a.text ?? ''}`.slice(0, 160)
      refusals[k] = (refusals[k] ?? 0) + 1
      const m = new Date(r.at + (a.endMs - r.attempts[0].startMs)).toISOString().slice(0, 16)
      minutes[m] = (minutes[m] ?? 0) + 1
    }
  }
  const waits = rows.map((r) => r.attempts.at(-1).endMs - r.attempts[0].startMs)
  return { rows, summary: { requests: rows.length, stored: rows.filter((r) => r.stored).length, sentAgain: rows.filter((r) => r.attempts.length > 1).length, maxAttempts: Math.max(...rows.map((r) => r.attempts.length)), answers, refusals, refusalsByMinute: minutes, storedAfterMs: percentiles(waits, [50, 90, 99]) } }
}

/** Every request the file says was stored is answered, once: metrics and log lines counted per sender, traces looked up by id (a sample of 200). */
async function check(file) {
  const { rows, summary: s } = readWriters(file)
  const base = await host(`viz-${STAGE}-gateway`)
  const all = tenants()
  const stored = rows.filter((r) => r.stored)
  const lo = Math.floor(Math.min(...stored.map((r) => r.at)) / 1000) - 5
  const hi = Math.ceil(Math.max(...stored.map((r) => r.at)) / 1000) + 5
  const get = async (tenant, path) => {
    for (let a = 0; ; a++) {
      const res = await fetch(base + path, { headers: { Authorization: `Bearer ${all[tenant].rw}` } })
      const text = await res.text()
      if (res.status === 200) return JSON.parse(text)
      if (a > 5 || res.status < 429) throw new Error(`${path}: ${res.status} ${text.slice(0, 200)}`)
      await sleep(2000)
    }
  }
  const out = { file, window: [lo, hi], ...s, expected: {}, answered: {}, wrong: [] }
  for (const tenant of [...new Set(stored.map((r) => r.tenant))]) {
    const mine = stored.filter((r) => r.tenant === tenant)
    for (const [p, metric] of [['prw', 'reg_up'], ['metrics', '{__name__=~"reg[._]gauge"}']]) {
      const got = await get(tenant, `/api/v1/query?${new URLSearchParams({ query: `count_over_time(${metric}[${hi - lo}s])`, time: String(hi) })}`)
      compare(tenant, p, mine, Object.fromEntries(got.data.result.map((r) => [r.metric.instance, Number(r.value[1])])))
    }
    for (const [p, sel] of [['logs', '{service_name="reg"}'], ['loki', '{job="reg", via="loki"}']]) {
      const got = await get(tenant, `/loki/api/v1/query?${new URLSearchParams({ query: `sum by (instance, service_instance_id) (count_over_time(${sel}[${hi - lo}s]))`, time: `${hi}000000000` })}`)
      const by = {}
      for (const r of got.data.result) { const k = r.metric.instance ?? r.metric.service_instance_id ?? '?'; by[k] = (by[k] ?? 0) + Number(r.value[1]) }
      compare(tenant, p, mine, by)
    }
  }
  function compare(tenant, p, mine, got) {
    const want = {}
    for (const r of mine.filter((x) => x.path === p)) want[r.sender] = (want[r.sender] ?? 0) + 1
    for (const [sender, n] of Object.entries(want)) {
      out.expected[p] = (out.expected[p] ?? 0) + n
      out.answered[p] = (out.answered[p] ?? 0) + (got[sender] ?? 0)
      if (got[sender] !== n) out.wrong.push({ tenant, path: p, sender, want: n, got: got[sender] ?? 0 })
    }
  }
  const traces = stored.filter((r) => r.path === 'traces')
  const sample = traces.filter((_, i) => i % Math.max(1, Math.floor(traces.length / 200)) === 0)
  let found = 0
  for (const r of sample) {
    const res = await fetch(`${base}/api/traces/${r.traceId}`, { headers: { Authorization: `Bearer ${all[r.tenant].rw}`, Accept: 'application/json' } })
    await res.arrayBuffer()
    if (res.status === 200) found++
    else out.wrong.push({ tenant: r.tenant, path: 'traces', traceId: r.traceId, status: res.status })
  }
  out.traces = { stored: traces.length, lookedUp: sample.length, found }
  console.log(JSON.stringify({ ...out, wrong: out.wrong.slice(0, 10), wrongCount: out.wrong.length }, null, 1))
  console.log(save('check', out))
}

// ───────────────────────────── what is known of the streams; maps; ids ─────────────────────────────

async function streams(label) {
  const all = tenants()
  const out = {}
  for (const tenant of labelled(label)) {
    const map = all[tenant].map
    const shards = ['metrics', 'traces', 'logs'].flatMap((s) => tenantSlots(map, tenant).map((slot) => shardName(s === 'metrics' ? map : signalPool(map, s), slot)))
    const d = await probe({ op: 'describe', tenant, shards })
    const l = await probe({ op: 'ledger', tenant })
    out[tenant] = { shards: d.body, ledger: (l.body.logged ?? []).map((w) => ({ shard: w.shard, incarnation: w.incarnation, loggedIncarnation: w.loggedIncarnation })) }
  }
  const rows = Object.values(out).flatMap((t) => Object.values(t.shards))
  console.log(JSON.stringify({ label, tenants: Object.keys(out).length, slots: rows.length, noStream: rows.filter((r) => !r).length, registered: rows.filter((r) => r?.registered).length, notRegistered: rows.filter((r) => r && !r.registered).length, inLedger: Object.values(out).reduce((a, t) => a + t.ledger.length, 0) }))
  console.log(save(`streams-${label}`, out))
}

async function spread(tenant, slots, n) {
  const base = await host(`viz-${STAGE}-gateway`)
  const t0 = performance.now()
  const res = await fetch(`${base}/api/v1/control/settings/pool`, { method: 'PUT', headers: { Authorization: `Bearer ${tenants()[tenant].admin}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ value: { pool: `tenant/${tenant}`, slots, spread: n } }) })
  const body = await res.json()
  console.log(res.status, body.outcome ?? body.code, JSON.stringify(body.value ?? body.detail), `kv: ${body.kv}`, `${Math.round(performance.now() - t0)} ms`)
  if (res.status === 200) remember(tenant, { map: body.value })
}

async function open(label, n) {
  const shards = Array.from({ length: n }, (_, i) => `tenant/reg-${label}-00/${i}`)
  const { status, body } = await probe({ op: 'describe', tenant: `reg-${label}-00`, shards })
  console.log(status, `${Object.values(body).filter((d) => d === null).length} of ${n} shards woken, none with a stream`)
}

async function ids() {
  const namespaces = Object.fromEntries((await cfm.listDurableObjectNamespaces()).filter((n) => n.script?.startsWith(`viz-${STAGE}-`)).map((n) => [n.id, `${n.script}:${n.class}`]))
  const scripts = (await cfm.listScripts()).map((s) => s.id).filter((s) => s.startsWith(`viz-${STAGE}-`))
  const queues = Object.fromEntries((await cfm.cfList('/queues')).filter((q) => q.queue_name.startsWith(`viz-${STAGE}-`)).map((q) => [q.queue_id, q.queue_name]))
  const kv = Object.fromEntries((await cfm.cfList('/storage/kv/namespaces')).filter((k) => k.title.startsWith(`viz-${STAGE}-`)).map((k) => [k.id, k.title]))
  writeFileSync(join(STATE, 'ids.json'), JSON.stringify({ scripts, namespaces, bucket: `viz-${STAGE}-lake`, queues, kv }, null, 1) + '\n')
  console.log(`${scripts.length} scripts, ${Object.keys(namespaces).length} namespaces, ${Object.keys(queues).length} queues, ${Object.keys(kv).length} KV: STATE/ids.json`)
}

const what = args[0]
const choice = () => ({ paths: pathsOf(opt('paths')), slots: opt('slots'), pause: Number(opt('pause', '300')), key: opt('key') === '1' })
async function burst(label, n, calls) {
  const from = new Date().toISOString()
  const r = await probe({ op: 'burst', tenant: 'reg-burst', label, n, ...(calls ? { calls: Number(calls) } : {}) })
  if (r.status !== 200) throw new Error(`burst: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`)
  const { rows } = r.body
  const s = { label, from, tenants: n, callsAtOnce: calls ? Number(calls) : 'default', registered: rows.filter((x) => x.ms !== null).length, ms: percentiles(rows.filter((x) => x.ms !== null).map((x) => x.ms)), asked: percentiles(rows.map((x) => x.asked)) }
  console.log(JSON.stringify(s))
  console.log(save(`burst-${label}`, { ...s, rows }))
}

if (what === 'probe-up') await probeUp(opt('expires'))
else if (what === 'probe-down') await probeDown()
else if (what === 'create') await create(opt('label'), Number(opt('n', '25')), choice())
else if (what === 'more') await more(opt('label'), choice())
else if (what === 'writers') await writers(opt('labels').split(','), Number(opt('seconds', '600')), Number(opt('every', '2000')))
else if (what === 'read-writers') console.log(JSON.stringify(readWriters(opt('file')).summary, null, 1))
else if (what === 'check') await check(opt('file'))
else if (what === 'streams') await streams(opt('label'))
else if (what === 'spread') await spread(opt('tenant'), Number(opt('slots')), Number(opt('spread')))
else if (what === 'open') await open(opt('label'), Number(opt('n', '20')))
else if (what === 'burst') await burst(opt('label'), Number(opt('n', '300')), opt('calls'))
else if (what === 'ids') await ids()
else throw new Error('see the header of this file')
