#!/usr/bin/env node
// Runs the load of worker.mjs against one stage and reports what the clients saw, whether anything was
// lost, and (from Cloudflare's analytics) what it cost. Needs the two Cloudflare variables, a stage
// deployed with deploy/deploy.sh and a key with the write and read scopes.
//
//   node e2e/ops/load/driver.mjs up      --stage <s> --key-file <f> --state <dir> --expires <ISO, at most 3 h ahead>
//   node e2e/ops/load/driver.mjs run     --stage <s> --state <dir> [--minutes 15] [--metrics 10] [--logs 10] [--traces 4] [--viewers 5]
//   node e2e/ops/load/driver.mjs collect --stage <s> --state <dir>     what every client recorded
//   node e2e/ops/load/driver.mjs verify  --stage <s> --key-file <f> --state <dir>     acknowledged against stored
//   node e2e/ops/load/driver.mjs down    --stage <s>                   deletes the load Worker
//
// The default plan is a small company: 50,000 active series scraped every 15 s, 1 MB of log lines and
// 200 spans a second, and five people with a dashboard of twelve panels open. The cost of the window is
// then read with
//   node e2e/ops/load/driver.mjs ids --stage <s> --state <dir>
//   node spikes/s10-signals-trial/analytics.mjs --from <ISO> --to <ISO> --state <dir>
// The load Worker is named viz-<stage>-load, so delete it (`down`) before `resources.mjs destroy`.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { cfList, deleteScript, listDurableObjectNamespaces, listScripts, workersSubdomain } from '../../../deploy/lib/cf.mjs'
import { wrangler } from '../../../deploy/lib/wrangler.mjs'
import { ns, redact, sleep } from '../../lib/viz.mjs'

const { values: a, positionals: [command] } = parseArgs({
  allowPositionals: true,
  options: {
    stage: { type: 'string' }, state: { type: 'string', default: '.' }, 'key-file': { type: 'string' }, expires: { type: 'string' }, minutes: { type: 'string', default: '15' },
    metrics: { type: 'string', default: '10' }, logs: { type: 'string', default: '10' }, traces: { type: 'string', default: '4' }, viewers: { type: 'string', default: '5' },
  },
})
if (!/^[a-z][a-z0-9]{1,15}$/.test(a.stage ?? '')) throw new Error('--stage: the name of a stage (never production)')
const LOAD = `viz-${a.stage}-load`
const STATE = resolve(a.state)
mkdirSync(STATE, { recursive: true })
const HERE = fileURLToPath(new URL('.', import.meta.url))
const file = (f) => join(STATE, f)
const read = (f) => JSON.parse(readFileSync(file(f), 'utf8'))
const origin = async (worker) => `https://${worker}.${await workersSubdomain()}.workers.dev`

let at
async function call(op) {
  at ??= await origin(LOAD)
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(at, { method: 'POST', headers: { 'x-key': readFileSync(file('load.key'), 'utf8').trim() }, body: JSON.stringify(op), signal: AbortSignal.timeout(120_000) })
      const text = await r.text()
      if (r.status === 200) return JSON.parse(text)
      if (i >= 5) throw new Error(`${op.op} ${op.client ?? ''}: ${r.status} ${text.slice(0, 200)}`)
    } catch (e) {
      if (i >= 5) throw e
    }
    await sleep(2000)
  }
}

async function up() {
  const ahead = Date.parse(a.expires) - Date.now()
  if (!(ahead > 0 && ahead <= 3 * 3_600_000 + 60_000)) throw new Error('--expires: an ISO time at most 3 hours ahead')
  const config = {
    name: LOAD, main: join(HERE, 'worker.mjs'), compatibility_date: '2026-10-01', workers_dev: true, preview_urls: false,
    // So that a Worker may ask another Worker of the account at its public address, as anybody else does.
    compatibility_flags: ['global_fetch_strictly_public'],
    durable_objects: { bindings: [{ name: 'CLIENT', class_name: 'Client' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['Client'] }],
    limits: { cpu_ms: 300_000 },
    vars: { DEADLINE: a.expires },
    alias: { snappyjs: fileURLToPath(new URL('../../../edge/node_modules/snappyjs/index.js', import.meta.url)) },
    observability: { enabled: false },
  }
  writeFileSync(file('wrangler.json'), JSON.stringify(config, null, 2) + '\n')
  await wrangler(['deploy', '-c', file('wrangler.json')], { label: 'load' })
  if (!existsSync(file('load.key'))) writeFileSync(file('load.key'), randomBytes(32).toString('hex') + '\n', { mode: 0o600 })
  const secrets = { LOAD_KEY: readFileSync(file('load.key'), 'utf8').trim(), TARGET: await origin(`viz-${a.stage}-gateway`), DATA_KEY: readFileSync(a['key-file'], 'utf8').trim() }
  for (const [name, value] of Object.entries(secrets)) await wrangler(['secret', 'put', name, '--name', LOAD], { input: value, label: `secret ${name}`, quiet: true })
  await sleep(5000)
  const p = await call({ op: 'probe' })
  console.log(`${LOAD} is up until ${a.expires}; it reaches the stage: ${p.status} ${p.body.slice(0, 60)}`)
}

async function run() {
  const startAt = Math.ceil((Date.now() + 10_000) / 15_000) * 15_000
  const plan = { run: `load${Date.now().toString(36)}`, startAt, endAt: startAt + Number(a.minutes) * 60_000 }
  const clients = ['metrics', 'logs', 'traces', 'viewer'].flatMap((kind) => {
    const of = Number(a[kind === 'viewer' ? 'viewers' : kind])
    return Array.from({ length: of }, (_, index) => ({ client: `${plan.run}-${kind}-${index}`, plan: { ...plan, kind, index, of } }))
  })
  writeFileSync(file('plan.json'), JSON.stringify({ ...plan, clients: clients.map((c) => ({ client: c.client, kind: c.plan.kind, index: c.plan.index })) }, null, 2) + '\n')
  await Promise.all(clients.map((c) => call({ op: 'start', ...c })))
  console.log(`${clients.length} clients start at ${new Date(startAt).toISOString()} and stop at ${new Date(plan.endAt).toISOString()} (run ${plan.run})`)
}

const pct = (xs, p) => (xs.length ? [...xs].sort((x, y) => x - y)[Math.min(xs.length - 1, Math.ceil(p * xs.length) - 1)] : null)
const times = (xs) => ({ n: xs.length, p50: pct(xs, 0.5), p90: pct(xs, 0.9), p99: pct(xs, 0.99), max: pct(xs, 1) })

async function collect() {
  const plan = read('plan.json')
  const clients = await Promise.all(plan.clients.map(async (c) => ({ ...c, ...(await call({ op: 'result', client: c.client })) })))
  writeFileSync(file('clients.json'), redact(JSON.stringify(clients)))
  const out = { run: plan.run, from: new Date(plan.startAt).toISOString(), to: new Date(plan.endAt).toISOString(), unfinished: clients.filter((c) => !c.finished).map((c) => c.client), errors: clients.filter((c) => c.error).map((c) => `${c.client}: ${c.error.slice(0, 200)}`) }
  const seconds = (Math.min(Date.now(), plan.endAt) - plan.startAt) / 1000
  for (const kind of ['metrics', 'logs', 'traces']) {
    const r = clients.filter((c) => c.kind === kind).flatMap((c) => c.records)
    const ok = r.filter((x) => x.status === 200 || x.status === 204)
    const refusals = r.flatMap((x) => x.refusals ?? [])
    out[kind] = {
      requests: r.length, acknowledged: ok.length, given_up: r.length - ok.length, not_wholly_taken: ok.filter((x) => x.text).map((x) => x.text).slice(0, 3), items: ok.reduce((s, x) => s + x.items, 0), itemsPerSecond: Math.round(ok.reduce((s, x) => s + x.items, 0) / seconds), wireBytesPerSecond: Math.round(ok.reduce((s, x) => s + x.bytes, 0) / seconds),
      refusals: Object.entries(Object.groupBy(refusals, ([, status, after, text]) => `${status}, Retry-After ${after}: ${text}`)).map(([k, v]) => `${v.length} × ${k}`), requestsRefusedAtLeastOnce: r.filter((x) => x.refusals).length,
      ackMs: times(ok.map((x) => x.ms)), firstAttemptToAcknowledgementMs: times(ok.map((x) => x.total)),
    }
  }
  const views = clients.filter((c) => c.kind === 'viewer').flatMap((c) => c.records)
  out.dashboards = {
    queries: views.length, perSecond: +(views.length / seconds).toFixed(1), byStatus: Object.fromEntries(Object.entries(Object.groupBy(views, (x) => x.status)).map(([k, v]) => [k, v.length])), ms: times(views.map((x) => x.ms)),
    panels: Object.fromEntries(Object.entries(Object.groupBy(views, (x) => x.name)).map(([k, v]) => [k, { ...times(v.map((x) => x.ms)), refused: v.filter((x) => x.status !== 200).length }])),
    refusals: Object.entries(Object.groupBy(views.filter((x) => x.status !== 200), (x) => `${x.name}: ${x.status} ${x.text}`)).map(([k, v]) => `${v.length} × ${k}`),
    activeSeries: Object.fromEntries(Object.entries(Object.groupBy(views.filter((x) => x.name === 'active series' && x.status === 200), (x) => x.value)).map(([k, v]) => [k, v.length])),
    // A page is loaded when its slowest panel is.
    pageMs: times(Object.values(Object.groupBy(clients.filter((c) => c.kind === 'viewer').flatMap((c) => c.records.map((x) => ({ ...x, page: `${c.client} ${x.k}` }))), (x) => x.page)).map((p) => Math.max(...p.map((x) => x.at + x.ms)) - Math.min(...p.map((x) => x.at)))),
  }
  writeFileSync(file('load-report.json'), redact(JSON.stringify(out, null, 2)) + '\n')
  console.log(redact(JSON.stringify(out, null, 2)))
}

/**
 * What was acknowledged against what queries count, for each writer. In small windows: viz refuses a
 * query that would hold more than 30,000 log rows or 18,000 spans, a count included.
 */
async function verify() {
  const plan = read('plan.json')
  const clients = read('clients.json')
  const base = await origin(`viz-${a.stage}-gateway`)
  const key = readFileSync(a['key-file'], 'utf8').trim()
  const ask = async (path, q) => {
    const url = new URL(base + path)
    for (const [k, v] of Object.entries(q)) url.searchParams.set(k, String(v))
    for (let i = 0; ; i++) {
      const r = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(60_000) }).catch((e) => ({ status: 0, text: async () => e.message }))
      const text = await r.text()
      if (r.status === 200) return JSON.parse(text)
      if (i >= 10 || r.status === 422 || r.status === 400) throw new Error(redact(`${path} ${JSON.stringify(q).slice(0, 200)}: ${r.status} ${text.slice(0, 300)}`))
      await sleep(1500)
    }
  }
  const first = (j) => Number(j.data.result[0]?.value[1] ?? 0)
  // kind: [window in ms, what a window ending at `t` (not included) holds]
  const count = {
    metrics: [180_000, async (c, t, w) => first(await ask('/api/v1/query', { query: `sum(count_over_time({run="${plan.run}",agent="a${c.index}"}[${w}ms]))`, time: (t - 1) / 1000 }))],
    logs: [10_000, async (c, t, w) => first(await ask('/loki/api/v1/query', { query: `sum(count_over_time({service_name="${plan.run}-svc-${c.index}"}[${w}ms]))`, time: ns(t) }))],
    traces: [60_000, async (c, t, w) => ((await ask('/api/metrics/query', { q: `{ resource.service.name = "${plan.run}-svc-${c.index}" } | count_over_time()`, start: (t - w) / 1000, end: t / 1000 })).series ?? []).reduce((s, x) => s + Number(x.value ?? x.samples?.reduce((p, y) => p + Number(y.value ?? 0), 0) ?? 0), 0)],
  }
  const rows = clients.filter((c) => c.kind !== 'viewer').map((c) => ({ c, client: `${c.kind}-${c.index}`, acknowledged: c.records.filter((r) => r.status === 200 || r.status === 204).reduce((s, r) => s + r.items, 0), stored: 0 }))
  const work = rows.flatMap((row) => {
    const [w, of] = count[row.c.kind]
    const begin = Math.floor((plan.startAt - 60_000) / w) * w
    return Array.from({ length: Math.ceil((plan.endAt + 120_000 - begin) / w) }, (_, i) => async () => {
      // Not `row.stored += await …`: that reads the sum before it waits, and loses what the others add meanwhile.
      const n = await of(row.c, begin + (i + 1) * w, w)
      row.stored += n
    })
  })
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let job = work.pop(); job; job = work.pop()) await job()
  }))
  const out = { run: plan.run, checkedAt: new Date().toISOString(), rows: rows.map(({ client, acknowledged, stored }) => ({ client, acknowledged, stored, difference: stored - acknowledged })) }
  out.exact = out.rows.every((r) => r.difference === 0)
  writeFileSync(file('load-verify.json'), JSON.stringify(out, null, 2) + '\n')
  console.log(JSON.stringify(out, null, 2))
  process.exitCode = out.exact ? 0 : 1
}

async function ids() {
  const [scripts, dos, queues, kv] = await Promise.all([listScripts(), listDurableObjectNamespaces(), cfList('/queues'), cfList('/storage/kv/namespaces')])
  const mine = (n) => typeof n === 'string' && n.startsWith(`viz-${a.stage}-`)
  writeFileSync(file('ids.json'), JSON.stringify({
    scripts: scripts.map((s) => s.id).filter(mine), namespaces: Object.fromEntries(dos.filter((d) => mine(d.script)).map((d) => [d.id, `${d.script}:${d.class}`])), bucket: `viz-${a.stage}-lake`,
    queues: Object.fromEntries(queues.filter((q) => mine(q.queue_name)).map((q) => [q.queue_id, q.queue_name])), kv: Object.fromEntries(kv.filter((n) => mine(n.title)).map((n) => [n.id, n.title])),
  }, null, 2) + '\n')
  console.log(`${file('ids.json')}: the stage's resources, for analytics.mjs`)
}

async function down() {
  await deleteScript(LOAD)
  console.log(`${LOAD}: ${(await listScripts()).some((s) => s.id === LOAD) ? 'STILL LISTED' : 'deleted'}`)
}

const commands = { up, run, collect, verify, ids, down }
if (!commands[command]) throw new Error(`usage: driver.mjs ${Object.keys(commands).join('|')} --stage <s> --state <dir> …`)
await commands[command]()
