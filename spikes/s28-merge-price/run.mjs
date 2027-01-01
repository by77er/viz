// Drives S28 (README.md) from outside Cloudflare. Nothing here is timed: what a merge costs is
// Cloudflare's own `cpuTime` of the invocation that did it, read from `wrangler tail`.
//
//   export VIZ_TREE=<checkout deployed from> STATE=<scratch dir>
//   node run.mjs up --expires ISO     create viz-merge-lake, deploy viz-merge-probe, set its key (stdin)
//   node run.mjs make [shape …]       the flush files of the shapes, one per invocation, into R2
//   node run.mjs merge [--times N] [shape …]   the merges of them, one per invocation, each N times (2); both leave out what is done already
//   node run.mjs table <tail.json>    the merges with the CPU of their runs (writes STATE/measured.json, one line a merge; the one next to this file is S28's)
//
//   node run.mjs limit --cpu MS --expires ISO [--invocation-logs]    part 2: deploy viz-merge-maint with that CPU limit, and what it needs
//   node run.mjs ask <path> [name=value …]       one request to it (maint/worker.ts)
//   node run.mjs logs                            what Workers Logs has kept of it, and the bytes it counts for each line (writes STATE/logs.json)
//
//   node run.mjs down                 delete both Workers, the queues, the KV namespace and the bucket with everything in it
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { events } from '../s10-signals-trial/tails.mjs'

const { VIZ_TREE: TREE, STATE } = process.env
if (!TREE || !STATE) throw new Error('VIZ_TREE and STATE must be set')
mkdirSync(STATE, { recursive: true })
const PROBE = 'viz-merge-probe'
const MAINT = 'viz-merge-maint'
const LAKE = 'viz-merge-lake'
const CONFIG = 'viz-merge-config'
const QUEUES = ['viz-merge-maint', 'viz-merge-maint-dlq']
const HERE = new URL('.', import.meta.url).pathname
const RESULTS = join(STATE, 'results.jsonl')
const keyFile = (worker) => join(STATE, `${worker}.key`)
const { cf, cfList, deleteScript, listScripts, workersSubdomain } = await import(pathToFileURL(join(TREE, 'deploy', 'lib', 'cf.mjs')).href)
const { wrangler } = await import(pathToFileURL(join(TREE, 'deploy', 'lib', 'wrangler.mjs')).href)

/** Which files each shape has, and what is merged: `[out, inputs]`, inputs being file numbers or merges before. */
const FILES = { constant: 48, steady: 16, attributes12: 16, attributes128: 16, bare: 16, long: 16, incompressible: 12, lines: 16, short: 16, stacks: 16, noise: 12, events: 16, resources: 16, services: 16, metadata: 16, distinct: 16, pairs: 16, streams: 16 }
const KIND = { constant: 'metric', steady: 'metric', noisy: 'metric', churn: 'metric', labels: 'metric', attributes12: 'spans', attributes128: 'spans', bare: 'spans', long: 'spans', incompressible: 'spans', events: 'spans', links: 'spans', resources: 'spans', services: 'spans', typed: 'spans', distinct: 'spans', eventattrs: 'spans', lines: 'logs', short: 'logs', stacks: 'logs', noise: 'logs', words: 'logs', metadata: 'logs', pairs: 'logs', streams: 'logs' }
const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i)
function merges(shape) {
  const n = FILES[shape] ?? 8
  const out = [['four', range(0, 4)], ['eight', range(0, 8)]]
  if (n >= 12) out.push(['more', ['eight', ...range(8, 12)]])
  if (n >= 16) out.push(['eightb', range(8, 16)], ['both', ['eight', 'eightb']])
  if (n >= 48) out.push(...range(0, 8).map((h) => [`h${h}`, range(h * 6, h * 6 + 6)]), ['day', range(0, 8).map((h) => `h${h}`)], ['half', range(0, 4).map((h) => `h${h}`)])
  return out
}

async function call(path, params, worker = PROBE) {
  const base = `https://${worker}.${readFileSync(join(STATE, 'subdomain'), 'utf8').trim()}.workers.dev`
  const url = `${base}${path}?${new URLSearchParams(params)}`
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'x-key': readFileSync(keyFile(worker), 'utf8').trim() }, signal: AbortSignal.timeout(400_000) })
      const text = await res.text()
      if (res.ok) return JSON.parse(text)
      if (attempt >= 1) return { error: `HTTP ${res.status}: ${text.slice(0, 200).replaceAll(base, 'the stage')}` }
    } catch (e) {
      if (attempt >= 1) return { error: e.name }
    }
    await new Promise((r) => setTimeout(r, 2000))
  }
}

const results = () => (existsSync(RESULTS) ? readFileSync(RESULTS, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => !r.error) : [])
/** What the files made so far weigh, by `<name>/<table>`: a merge takes no more than a step may read. */
const MAX_INPUT = 16 << 20
function sizes() {
  const out = new Map()
  for (const r of results()) {
    if (r.did === 'make') for (const [t, f] of Object.entries(r.files)) out.set(`${r.shape}-${r.i}/${t}`, f.bytes)
    else for (const [t, f] of Object.entries(r.tables)) out.set(`${r.out}/${t}`, f.out.bytes)
  }
  return out
}

/** Runs the thunks, `width` at a time, in order of starting. */
async function pool(width, work) {
  let next = 0
  await Promise.all(range(0, width).map(async () => {
    while (next < work.length) await work[next++]()
  }))
}
const keep = (r) => {
  appendFileSync(RESULTS, JSON.stringify({ at: new Date().toISOString(), ...r }) + '\n')
  if (r.error) console.log(JSON.stringify(r))
}

/** Deploys a Worker of this spike, refusing everything after `--expires`, and sets its key on wrangler's stdin. */
async function deploy(name, main, cpuMs, more) {
  const expires = args[args.indexOf('--expires') + 1]
  const ahead = Date.parse(expires) - Date.now()
  if (!(ahead > 0 && ahead <= 24 * 3_600_000)) throw new Error('--expires: an ISO time at most 24 hours ahead')
  writeFileSync(join(STATE, 'subdomain'), `${await workersSubdomain()}\n`, { mode: 0o600 })
  if (!(await buckets()).some((b) => b.name === LAKE)) await cf('POST', '/r2/buckets', { name: LAKE })
  const config = join(STATE, `${name}-wrangler.json`)
  writeFileSync(config, JSON.stringify({
    name, main: join(HERE, main), compatibility_date: '2026-10-01', workers_dev: true, preview_urls: false,
    r2_buckets: [{ binding: 'BUCKET', bucket_name: LAKE }], observability: { enabled: false }, limits: { cpu_ms: cpuMs },
    ...more, vars: { DEADLINE: expires, ...more.vars },
  }, null, 2))
  // Quiet: wrangler prints the Worker's address, and the account's subdomain stays out of every log.
  const { entries } = await wrangler(['deploy', '-c', config], { label: name, quiet: true })
  if (!existsSync(keyFile(name))) {
    writeFileSync(keyFile(name), `${randomBytes(32).toString('hex')}\n`, { mode: 0o600 })
    await wrangler(['secret', 'put', 'KEY', '--name', name], { input: readFileSync(keyFile(name), 'utf8').trim(), label: 'key', quiet: true })
  }
  console.log(`${name} deployed with a CPU limit of ${cpuMs} ms, version ${entries.find((e) => e.version_id)?.version_id ?? '?'}; it refuses everything after ${expires}`)
}
const buckets = async () => (await cf('GET', '/r2/buckets?per_page=1000')).result?.buckets ?? []

const [cmd, ...args] = process.argv.slice(2)
const shapes = args.filter((a) => a in KIND)
const chosen = shapes.length ? shapes : Object.keys(KIND)

if (cmd === 'up') {
  // Longer than any invocation viz has, so that a merge past 30 s is measured and not stopped.
  await deploy(PROBE, 'probe/worker.ts', 200_000, {})
} else if (cmd === 'limit') {
  const have = new Set((await cfList('/queues')).map((q) => q.queue_name))
  for (const queue_name of QUEUES) if (!have.has(queue_name)) await cf('POST', '/queues', { queue_name })
  const ns = (await cfList('/storage/kv/namespaces')).find((n) => n.title === CONFIG) ?? (await cf('POST', '/storage/kv/namespaces', { title: CONFIG })).result
  await deploy(MAINT, 'maint/worker.ts', Number(args[args.indexOf('--cpu') + 1]), {
    vars: { CELL: 's28' },
    // As proposed for viz-ingest: every line it prints, and no log of the invocation itself (unless asked, to see its size).
    observability: { enabled: true, logs: { enabled: true, head_sampling_rate: 1, invocation_logs: args.includes('--invocation-logs') } },
    kv_namespaces: [{ binding: 'CONFIG', id: ns.id }],
    durable_objects: { bindings: [{ name: 'SHARD', class_name: 'Shard' }, { name: 'LEDGER', class_name: 'Ledger' }, { name: 'PUBLISHER', class_name: 'StandIn' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['Shard', 'Ledger', 'StandIn'] }],
    queues: {
      producers: [{ binding: 'MAINT_QUEUE', queue: QUEUES[0] }],
      // viz-ingest's (stack/wrangler.jsonc), but for the time a batch waits, so that messages sent together arrive together.
      consumers: [{ queue: QUEUES[0], max_batch_size: 20, max_batch_timeout: 5, max_retries: 5, dead_letter_queue: QUEUES[1] }],
    },
  })
} else if (cmd === 'ask') {
  console.log(JSON.stringify(await call(args[0], Object.fromEntries(args.slice(1).map((a) => a.split('='))), MAINT)))
} else if (cmd === 'make') {
  const done = new Set(results().filter((r) => r.did === 'make').map((r) => `${r.shape} ${r.i}`))
  await pool(4, chosen.flatMap((shape) => range(0, FILES[shape] ?? 8).filter((i) => !done.has(`${shape} ${i}`)).map((i) => async () => keep({ did: 'make', shape, i, ...(await call('/make', { shape, i })) }))))
} else if (cmd === 'merge') {
  const done = new Set(results().filter((r) => r.did === 'merge').map((r) => `${r.shape} ${r.name} ${r.kind} ${r.again}`))
  const times = args.includes('--times') ? Number(args[args.indexOf('--times') + 1]) : 2
  // Each shape's merges in order (some take the output of others), three shapes at a time.
  await pool(3, chosen.map((shape) => async () => {
    for (const [name, inputs] of merges(shape)) {
      const kinds = KIND[shape] === 'spans' ? ['spans', 'trace_index'] : [KIND[shape]]
      for (const kind of kinds) {
        const known = sizes()
        const files = inputs.map((x) => `${shape}-${x}`)
        const weigh = () => files.reduce((a, f) => a + (kind === 'metric' ? ['metric_samples', 'metric_series'] : [kind]).reduce((b, t) => b + (known.get(`${f}/${t}`) ?? Infinity), 0), 0)
        while (files.length > 0 && weigh() > MAX_INPUT) files.pop()
        if (files.length < 2) { console.log(`${shape} ${name} ${kind}: not two files within a step's input`); continue }
        for (const again of range(1, times + 1).filter((n) => !done.has(`${shape} ${name} ${kind} ${n}`))) keep({ did: 'merge', shape, name, again, ...(await call('/merge', { kind, in: files.join(','), out: `${shape}-${name}`, again })) })
      }
    }
  }))
} else if (cmd === 'table') {
  const cpu = new Map()
  for (const file of args) for (const e of events(readFileSync(file, 'utf8'))) {
    const u = e.event?.request?.url && new URL(e.event.request.url)
    if (u?.pathname === '/merge') cpu.set(`${u.searchParams.get('kind')} ${u.searchParams.get('out')} ${u.searchParams.get('again')}`, { ms: e.cpuTime, outcome: e.outcome })
  }
  // One line a merge: what its input files hold, by table, and the CPU of its runs, cheapest first.
  const merged = new Map()
  const nth = new Map()
  let runs = 0
  for (const r of results()) {
    if (r.did !== 'merge') continue
    const name = `${r.kind} ${r.shape} ${r.name}`
    if (!merged.has(name)) merged.set(name, { kind: r.kind, shape: r.shape, merge: r.name, files: r.inputs.length, holds: Object.fromEntries(Object.entries(r.tables).map(([t, x]) => [t, x.in])), cpuMs: [] })
    const c = cpu.get(`${r.kind} ${r.out} ${r.again}`)
    if (c && c.outcome !== 'ok') console.log(`${name} ${r.again}: ${c.outcome}`)
    if (c?.outcome === 'ok') (merged.get(name).cpuMs.push(c.ms), runs++)
    if (c?.outcome === 'ok' && r.nth) (nth.get(name) ?? nth.set(name, []).get(name)).push([r.nth, c.ms])
  }
  // What the first merge of an isolate costs more than the later ones, of the same files.
  const more = [...nth.values()].flatMap((l) => {
    const later = l.filter(([n]) => n > 3).map(([, ms]) => ms).sort((x, y) => x - y)
    return later.length < 3 ? [] : l.filter(([n]) => n === 1).map(([, ms]) => ms - later[later.length >> 1])
  }).sort((x, y) => x - y)
  if (more.length) console.log(`the first merge of an isolate cost more than the median of the later ones by ${more[0]} to ${more.at(-1)} ms, half of them by ${more[more.length >> 1]} or more (${more.length} merges)`)
  const lines = [...merged.values()].map((m) => ` ${JSON.stringify({ ...m, cpuMs: m.cpuMs.sort((x, y) => x - y) })}`)
  writeFileSync(join(STATE, 'measured.json'), `[\n${lines.join(',\n')}\n]\n`)
  console.log(`${merged.size} merges, ${runs} runs with their CPU`)
} else if (cmd === 'logs') {
  const now = Date.now()
  const { result } = await cf('POST', '/workers/observability/telemetry/query', {
    queryId: 's28', dry: true, view: 'events', limit: 2000, timeframe: { from: now - 24 * 3_600_000, to: now },
    parameters: { filters: [{ key: '$metadata.service', operation: 'eq', type: 'string', value: MAINT }] },
  })
  const kept = result?.events?.events ?? []
  writeFileSync(join(STATE, 'logs.json'), JSON.stringify(kept, null, 1) + '\n', { mode: 0o600 })
  const kinds = new Map()
  for (const e of kept) {
    const name = e.source?.event ?? e.source?.s28 ?? `(${e.$metadata?.type ?? 'other'})`
    const k = kinds.get(name) ?? { lines: 0, printed: 0, counted: 0 }
    kinds.set(name, { lines: k.lines + 1, printed: k.printed + JSON.stringify(e.source ?? '').length, counted: k.counted + (e.$metadata?.eventSize ?? NaN) })
  }
  for (const [name, k] of [...kinds].sort((a, b) => b[1].lines - a[1].lines)) console.log(`${name}: ${k.lines} lines, ${Math.round(k.printed / k.lines)} bytes printed and ${Math.round(k.counted / k.lines)} counted, each`)
} else if (cmd === 'down') {
  const queues = (await cfList('/queues')).filter((q) => QUEUES.includes(q.queue_name))
  // A Worker that consumes a queue cannot be deleted: its consumers go first.
  for (const q of queues) for (const c of (await cf('GET', `/queues/${q.queue_id}/consumers`)).result ?? []) await cf('DELETE', `/queues/${q.queue_id}/consumers/${c.consumer_id}`)
  for (const name of [PROBE, MAINT]) console.log(`Worker ${name}: ${(await deleteScript(name)) ? 'deleted' : 'not there'}`)
  for (const q of queues) (await cf('DELETE', `/queues/${q.queue_id}`), console.log(`queue ${q.queue_name}: deleted`))
  for (const n of (await cfList('/storage/kv/namespaces')).filter((x) => x.title === CONFIG)) (await cf('DELETE', `/storage/kv/namespaces/${n.id}`), console.log(`KV namespace ${CONFIG}: deleted`))
  if ((await buckets()).some((b) => b.name === LAKE)) {
    let objects = 0
    for (;;) {
      const page = (await cf('GET', `/r2/buckets/${LAKE}/objects?per_page=1000`)).result ?? []
      if (page.length === 0) break
      await pool(8, page.map((o) => async () => { await cf('DELETE', `/r2/buckets/${LAKE}/objects/${encodeURIComponent(o.key)}`); objects++ }))
    }
    await cf('DELETE', `/r2/buckets/${LAKE}`)
    console.log(`R2 bucket ${LAKE}: deleted with ${objects} objects`)
  }
  const left = (await listScripts()).map((s) => s.id).filter((id) => id.startsWith('viz-merge-'))
  console.log(`Workers of this spike left: ${left.length ? left.join(', ') : 'none'}`)
} else throw new Error('up, make, merge, table, limit, ask, logs or down')
