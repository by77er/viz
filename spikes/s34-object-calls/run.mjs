// Spike S34's driver (README.md). Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, and STATE, a directory outside the repository.
//   node run.mjs up --expires ISO     the bucket and the Worker; its key goes in on stdin
//   node run.mjs measure [rounds] [beside|share]   the tables of README.md (one of them), as JSON lines in STATE/results.jsonl
//                                     and a summary here
//   node run.mjs down                 delete both, and say what is left
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as cf from '../../deploy/lib/cf.mjs'
import { wrangler } from '../../deploy/lib/wrangler.mjs'

const NAME = 'viz-s34-calls'
const STATE = process.env.STATE
if (!STATE) throw new Error('STATE must be set')
mkdirSync(STATE, { recursive: true })
const KEY = join(STATE, 'probe.key')
const [what, ...args] = process.argv.slice(2)

async function up() {
  const expires = args[args.indexOf('--expires') + 1]
  const ahead = Date.parse(expires) - Date.now()
  if (!(ahead > 0 && ahead <= 24 * 3_600_000)) throw new Error('--expires: an ISO time at most 24 hours ahead')
  if (!(await cf.cf('GET', '/r2/buckets?per_page=1000')).result.buckets.some((b) => b.name === NAME)) await cf.cf('POST', '/r2/buckets', { name: NAME })
  const file = join(STATE, 'wrangler.json')
  writeFileSync(file, JSON.stringify({
    name: NAME, main: new URL('worker.mjs', import.meta.url).pathname, compatibility_date: '2026-10-01', workers_dev: true, preview_urls: false,
    durable_objects: { bindings: [{ name: 'CALLER', class_name: 'Caller' }, { name: 'SLEEPER', class_name: 'Sleeper' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['Caller', 'Sleeper'] }],
    r2_buckets: [{ binding: 'BUCKET', bucket_name: NAME }],
    vars: { DEADLINE: expires }, observability: { enabled: false },
  }, null, 2))
  await wrangler(['deploy', '-c', file], { label: 'deploy' })
  if (!existsSync(KEY)) writeFileSync(KEY, randomBytes(32).toString('hex'), { mode: 0o600 })
  await wrangler(['secret', 'put', 'PROBE_KEY', '--name', NAME], { input: readFileSync(KEY, 'utf8'), label: 'secret PROBE_KEY', quiet: true })
  console.log(`${NAME} deployed; deadline ${expires}`)
}

const middle = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

let url
async function ask(o) {
  url ??= `https://${NAME}.${await cf.workersSubdomain()}.workers.dev`
  const res = await fetch(url, { method: 'POST', headers: { 'x-key': readFileSync(KEY, 'utf8'), 'content-type': 'application/json' }, body: JSON.stringify(o) })
  if (res.status !== 200) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`)
  const r = await res.json()
  appendFileSync(join(STATE, 'results.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...o, ...r }) + '\n')
  return r
}

async function measure(rounds, only) {
  const cases = []
  if (only !== 'share') for (const from of ['object', 'worker']) {
    cases.push({ from, kind: 'none', n: 0, ms: 0 })
    for (const kind of ['rpc', 'fetch']) for (const n of [4, 6, 12, 24, 48]) cases.push({ from, kind, n, ms: 2_000 })
    for (const n of [6, 48]) cases.push({ from, kind: 'put', n, ms: 0 })
  }
  if (only !== 'beside') for (const kind of ['put', 'get']) for (const n of [1, 2, 4, 8, 16]) cases.push({ share: n, n: 6, kind })
  const rows = cases.map((c) => ({ c, rs: [] }))
  for (let i = 0; i < rounds; i++) for (const r of rows) r.rs.push(await ask(r.c))
  if (only !== 'share') console.log('from   | kind  | calls | the read beside them, ms (middle, longest) | first call ended | last call ended')
  for (const { c, rs } of rows.filter((r) => !r.c.share)) {
    console.log([c.from.padEnd(6), c.kind.padEnd(5), String(c.n).padStart(5), `${middle(rs.map((r) => r.read))}, ${Math.max(...rs.map((r) => r.read))}`, c.n ? middle(rs.map((r) => r.ended[0])) : '-', c.n ? middle(rs.map((r) => r.ended.at(-1))) : '-'].join(' | '))
  }
  if (only !== 'beside') console.log('calls at once into one object | six of | the shortest call, ms (middle) | the longest call, ms (middle, longest)')
  for (const { c, rs } of rows.filter((r) => r.c.share)) console.log([c.share, c.kind, middle(rs.map((r) => r.took[0])), `${middle(rs.map((r) => r.took.at(-1)))}, ${Math.max(...rs.map((r) => r.took.at(-1)))}`].join(' | '))
}

async function down() {
  for (let r = { truncated: true }; r.truncated; ) r = await ask({ empty: true })
  console.log(`${NAME}: ${(await cf.deleteScript(NAME)) ? 'deleted' : 'not there'}; still listed: ${(await cf.listScripts()).some((s) => s.id === NAME)}`)
  await cf.cf('DELETE', `/r2/buckets/${NAME}`)
  console.log(`the bucket: ${(await cf.cf('GET', '/r2/buckets?per_page=1000')).result.buckets.some((b) => b.name === NAME) ? 'still there' : 'deleted'}`)
}

if (what === 'up') await up()
else if (what === 'measure') await measure(Number(args[0] ?? 5), args[1])
else if (what === 'down') await down()
else throw new Error('up, measure or down: see the header of this file')
