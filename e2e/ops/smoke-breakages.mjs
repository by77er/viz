#!/usr/bin/env node
// What would a broken release pass? Breaks one thing at a time in a throwaway checkout, asks
// configure.mjs and `release.mjs plan` about it, deploys only the Worker concerned to a stage, and runs
// the deploy's own smoke test, without a key (as the production workflow runs it while the SMOKE_KEY
// secret is not set) and with one.
//
//   node e2e/ops/smoke-breakages.mjs --stage <s> --tree <throwaway checkout> --smoke-key-file <f> --out <dir> [--only <case>,…]
//
//   node e2e/ops/smoke-breakages.mjs --check    whether every case still applies to this checkout; touches nothing
//
// Needs the two Cloudflare variables. The stage must already serve the commit <tree> is at, deployed
// with the web app, and <tree>/deploy/generated/stage-<s>/ must be a copy of the one that deploy made.
// <tree> is reset (`git checkout -- .`) before every case: never give it a checkout somebody works in.
// One thing is broken at a time, and it ends by putting the unbroken Workers back. The case that
// changes a secret cannot be undone (nobody can read the old value), so it is last.
//
// With --leave the cases named are deployed together, not smoke-tested, and left: to watch what a
// broken deployment shows its operator. Put the Workers back with the record of the last whole release:
//   node deploy/release.mjs rollback --stage <s> --record deploy/generated/stage-<s>/release.json
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { redact, sleep } from '../lib/viz.mjs'

const { values: a } = parseArgs({ options: { stage: { type: 'string' }, tree: { type: 'string' }, 'smoke-key-file': { type: 'string' }, out: { type: 'string' }, only: { type: 'string' }, list: { type: 'boolean', default: false }, check: { type: 'boolean', default: false }, leave: { type: 'boolean', default: false } } })

/** `worker`: which one is deployed. `edits`: [file, text that occurs once, what replaces it]. */
const CASES = [
  { name: 'ingest-no-flush-queue', worker: 'viz-ingest', what: 'viz-ingest without its FLUSH_QUEUE binding', edits: [['stack/wrangler.jsonc', '{ "binding": "FLUSH_QUEUE", "queue": "viz-flush" },', '']] },
  { name: 'ingest-no-bucket', worker: 'viz-ingest', what: 'viz-ingest without its R2 binding: nothing can be flushed', edits: [['stack/wrangler.jsonc', '"r2_buckets": [{ "binding": "BUCKET", "bucket_name": "viz-lake" }],', '']] },
  { name: 'ingest-no-consumer', worker: 'viz-ingest', what: 'nobody consumes the flush queue', edits: [['stack/wrangler.jsonc', '{ "queue": "viz-flush", "max_batch_size": 50, "max_batch_timeout": 1, "max_retries": 8, "dead_letter_queue": "viz-flush-dlq" },', '']] },
  { name: 'ingest-no-cron', worker: 'viz-ingest', what: 'viz-ingest without its hourly cron', edits: [['stack/wrangler.jsonc', '"triggers": { "crons": ["7 * * * *"] },', '']] },
  { name: 'ingest-flush-throws', worker: 'viz-ingest', what: 'the flush consumer throws on every message', edits: [['stack/src/index.ts', '    const outcomes = await consumeFlushBatch(', "    throw new Error('broken on purpose')\n    const outcomes = await consumeFlushBatch("]] },
  { name: 'ingest-logs-500', worker: 'viz-ingest', what: 'every push of logs and traces answers 500', edits: [['edge/src/index.ts', '      if (signal !== null && signalEnabled(env, signal)) {', "      if (signal !== null) throw new Error('broken on purpose')\n      if (signal !== null && signalEnabled(env, signal)) {"]] },
  { name: 'query-no-ledger', worker: 'viz-query', what: 'viz-query without its LEDGER binding', edits: [['query/wrangler.jsonc', '{ "name": "SHARD", "class_name": "Shard", "script_name": "viz-edge" },', '{ "name": "SHARD", "class_name": "Shard", "script_name": "viz-edge" }'], ['query/wrangler.jsonc', '{ "name": "LEDGER", "class_name": "Ledger", "script_name": "viz-flush" }', '']] },
  { name: 'query-no-bucket', worker: 'viz-query', what: 'viz-query without its R2 binding: stored files cannot be read', edits: [['query/wrangler.jsonc', '"r2_buckets": [{ "binding": "BUCKET", "bucket_name": "viz-lake" }],', '']] },
  { name: 'query-nothing', worker: 'viz-query', what: 'every PromQL query answers "success" and nothing', edits: [['query/src/index.ts', '  const corsHeaders = cors(req, env)\n  // A preflight', "  if (path === '/api/v1/query' || path === '/api/v1/query_range') return Response.json({ status: 'success', data: { resultType: 'vector', result: [] } })\n  const corsHeaders = cors(req, env)\n  // A preflight"]] },
  { name: 'query-logs-500', worker: 'viz-query', what: 'every LogQL and TraceQL request answers 500', edits: [['query/src/index.ts', '  const corsHeaders = cors(req, env)\n  // A preflight', "  if (path.startsWith('/loki/') || path.startsWith('/api/search') || path.startsWith('/api/traces')) return new Response('broken on purpose', { status: 500 })\n  const corsHeaders = cors(req, env)\n  // A preflight"]] },
  { name: 'control-500', worker: 'viz-control', what: 'every route of the control API answers 500: no sign-in, no keys, no settings, no dashboards', edits: [['control/src/index.ts', '    const identity: Identity = await identify(req, env)\n', "    if (path !== '') throw new Error('broken on purpose')\n    const identity: Identity = await identify(req, env)\n"]] },
  { name: 'ruler-asleep', worker: 'viz-ruler', what: 'the ruler evaluates nothing', edits: [['ruler/src/ruler.ts', '  private async tick(): Promise<void> {\n', '  private async tick(): Promise<void> {\n    if (this.ctx) return\n']] },
  { name: 'publisher-throws', worker: 'viz-publisher', what: 'the publisher publishes nothing', edits: [['publisher/src/publisher.ts', '  async alarm(): Promise<void> {\n', "  async alarm(): Promise<void> {\n    if (this.ctx) throw new Error('broken on purpose')\n"]] },
  { name: 'mcp-tools-fail', worker: 'viz-mcp', what: 'every MCP tool call fails', edits: [['mcp/src/dispatch.ts', 'rawArgs: unknown): Promise<ToolResult> {\n', "rawArgs: unknown): Promise<ToolResult> {\n  if (name) throw new Error('broken on purpose')\n"]] },
  { name: 'gateway-no-mcp', worker: 'viz-gateway', what: 'the gateway without its MCP binding', edits: [['deploy/gateway/wrangler.jsonc', /\n[^\n]*"binding": "MCP"[^\n]*/, '']] },
  { name: 'gateway-no-ruler', worker: 'viz-gateway', what: 'the gateway without its RULER binding', edits: [['deploy/gateway/wrangler.jsonc', /\n[^\n]*"binding": "RULER"[^\n]*/, '']] },
  // Caught before anything is uploaded, or not at all: these deploy nothing.
  { name: 'app-stale', worker: null, what: 'the web app changed after it was built', edits: [['app/src/main.tsx', /$/, '\n// changed after the build\n']] },
  { name: 'control-other-oauth-key', worker: 'viz-control', secret: 'OAUTH_CLIENT_KEY', what: 'viz-control with another OAUTH_CLIENT_KEY: agents that registered before are unknown', edits: [] },
]
if (a.list) {
  for (const c of CASES) console.log(`${c.name.padEnd(24)} ${c.what}`)
  process.exit(0)
}
/** How often the text that an edit replaces is in the file: once, or the edit cannot be made. */
const occurs = (text, find) => (find instanceof RegExp ? (text.match(new RegExp(find.source, find.flags.includes('g') ? find.flags : `${find.flags}g`)) ?? []).length : text.split(find).length - 1)
if (a.check) {
  // Touches nothing and needs no stage: whether every case still applies to the checkout this file is in.
  const root = resolve(import.meta.dirname, '..', '..')
  const stale = CASES.flatMap((c) => c.edits.filter(([file, find]) => occurs(readFileSync(join(root, file), 'utf8'), find) !== 1).map(([file]) => `${c.name}: its text is not in ${file} exactly once`))
  for (const s of stale) console.log(s)
  console.log(`${CASES.length} cases, ${stale.length} that no longer apply`)
  process.exit(stale.length ? 1 : 0)
}
if (!/^[a-z][a-z0-9]{1,15}$/.test(a.stage ?? '')) throw new Error('--stage: the name of a stage (never production)')
const TREE = resolve(a.tree)
const OUT = resolve(a.out)
mkdirSync(OUT, { recursive: true, mode: 0o700 })
const GENERATED = join(TREE, 'deploy', 'generated', `stage-${a.stage}`)
if (!existsSync(join(GENERATED, 'manifest.json'))) throw new Error(`${GENERATED} is missing: copy the one the stage was deployed from`)
const RELEASE = JSON.parse(readFileSync(join(GENERATED, 'manifest.json'), 'utf8')).release

const clean = (s) => redact(s).replace(/https:\/\/(viz-[a-z0-9-]+)\.[a-z0-9.-]+/g, '<$1>').replace(/[a-z0-9-]+\.workers\.dev/g, '<subdomain>.workers.dev').replace(/[0-9a-f]{32}/g, '<id>')
const last = (text, n = 3) => clean(text).trim().split('\n').slice(-n).join(' | ').slice(0, 700)
/** The checks of the smoke test that failed or warned, or its last lines where it names none. */
const found = (text) => {
  const lines = clean(text).split('\n').filter((l) => /FAILED|WARNING|did not report healthy|notes:/.test(l))
  return lines.length ? lines.map((l) => l.trim()).join(' | ').slice(0, 1200) : last(text, 2)
}
/** Runs a tool of the tree; resolves to how it ended and what it said. `input` goes to its stdin. */
const sh = (args, env = {}, input = '') => new Promise((done) => {
  const t = Date.now()
  let out = ''
  const child = spawn(process.execPath, args, { cwd: TREE, timeout: 600_000, env: { ...process.env, VIZ_RELEASE_SHA: RELEASE, NO_COLOR: '1', ...env } })
  for (const s of [child.stdout, child.stderr]) s.on('data', (b) => (out += b))
  child.on('close', (code, signal) => done({ exit: code ?? signal, seconds: Math.round((Date.now() - t) / 1000), out }))
  child.stdin.end(input)
})
const git = (...args) => {
  const r = spawnSync('git', ['-C', TREE, ...args], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(r.stderr)
  return r.stdout
}
const configure = () => sh(['deploy/configure.mjs', '--stage', a.stage, ...(process.env.VIZ_STAGE_EXPIRES_AT ? ['--expires', process.env.VIZ_STAGE_EXPIRES_AT] : [])])
const configOf = (worker) => JSON.parse(readFileSync(join(GENERATED, 'manifest.json'), 'utf8')).workers.find((w) => (w.canonical ?? w.name) === worker || w.name === worker.replace('viz-', `viz-${a.stage}-`)).config
const deployed = (worker) => worker.replace('viz-', `viz-${a.stage}-`)
const WRANGLER = 'deploy/node_modules/wrangler/bin/wrangler.js'
const wranglerDeploy = (worker) => sh([WRANGLER, 'deploy', '--config', join(TREE, configOf(worker)), '--message', 'e2e/ops/smoke-breakages.mjs'])
const smoke = (key) => sh(['deploy/smoke.mjs', '--stage', a.stage, '--expect-release', RELEASE, '--health-timeout', '45'], { SMOKE_KEY: key ?? '' })

/** An agent that registers, and a function that says whether viz still knows it. */
async function agent() {
  const { workersSubdomain } = await import(join(TREE, 'deploy', 'lib', 'cf.mjs'))
  const origin = `https://${deployed('viz-gateway')}.${await workersSubdomain()}.workers.dev`
  const redirect_uri = 'http://127.0.0.1:33418/callback'
  const r = await fetch(`${origin}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'e2e ops', redirect_uris: [redirect_uri], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }) })
  if (r.status !== 201) return async () => `could not register: ${r.status}`
  const { client_id } = await r.json()
  return async () => {
    const u = new URL(`${origin}/oauth/authorize`)
    for (const [k, v] of Object.entries({ response_type: 'code', client_id, redirect_uri, code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', state: 's', resource: `${origin}/mcp` })) u.searchParams.set(k, v)
    const x = await fetch(u, { redirect: 'manual' })
    return `${x.status} ${clean((await x.text()).replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, ' ').replace(/\s+/g, ' ')).trim().slice(0, 160)}`
  }
}

const key = readFileSync(a['smoke-key-file'], 'utf8').trim()
/** The Worker that is broken now, if any. */
let broken = null
async function putBack() {
  git('checkout', '--', '.')
  const conf = await configure()
  const back = await wranglerDeploy(broken)
  if (conf.exit !== 0 || back.exit !== 0) throw new Error(`could not put ${broken} back: ${last(back.out, 6)}`)
  if (broken === 'viz-ruler') console.log(`rules are evaluated again ${await rulesAgain()} s after viz-ruler was put back`)
  broken = null
}
/**
 * How long after the ruler is whole again a rule is evaluated: the cases that follow ask for that too. A ruler that did
 * nothing set no alarm either, and its objects sleep until viz-ruler's cron, every 15 minutes, starts them again.
 */
async function rulesAgain() {
  const { workersSubdomain } = await import(join(TREE, 'deploy', 'lib', 'cf.mjs'))
  const url = `https://${deployed('viz-gateway')}.${await workersSubdomain()}.workers.dev/api/v1/monitors?filter=all`
  const since = Date.now()
  while (Date.now() - since < 20 * 60_000) {
    await sleep(10_000)
    const r = await fetch(url, { headers: { Authorization: `Bearer ${key}` } }).catch(() => null)
    const last = r?.ok ? (await r.json()).watchdog?.lastEvaluationMs : null
    if (last > since) return Math.round((last - since) / 1000)
  }
  throw new Error('no rule was evaluated within 20 minutes after viz-ruler was put back')
}
function edit(c) {
  for (const [file, find, replace] of c.edits) {
    const text = readFileSync(join(TREE, file), 'utf8')
    const n = occurs(text, find)
    if (n !== 1) throw new Error(`${c.name}: the text to change occurs ${n} times in ${file}`)
    writeFileSync(join(TREE, file), text.replace(find, replace))
  }
}
const chosen = CASES.filter((c) => !a.only || a.only.split(',').includes(c.name))
if (a.leave) {
  if (!a.only || chosen.some((c) => !c.worker || c.secret)) throw new Error('--leave: name with --only cases that break a Worker')
  git('checkout', '--', '.')
  chosen.forEach(edit)
  const conf = await configure()
  if (conf.exit !== 0) throw new Error(`configure refuses it: ${last(conf.out, 4)}`)
  for (const worker of new Set(chosen.map((c) => c.worker))) {
    const d = await wranglerDeploy(worker)
    console.log(`${new Date().toISOString()} ${worker}: ${d.exit === 0 ? `left broken (${chosen.filter((c) => c.worker === worker).map((c) => c.what).join('; ')})` : `not deployed: ${last(d.out, 6)}`}`)
  }
  git('checkout', '--', '.')
  process.exit(0)
}
for (const c of chosen) {
  // The next broken version of the same Worker replaces this one; another Worker needs it whole.
  if (broken && (broken !== c.worker || c.secret)) await putBack()
  git('checkout', '--', '.')
  edit(c)
  const v = { case: c.name, what: c.what }
  const known = c.secret ? await agent() : null
  if (known) v.agentBefore = await known()
  const conf = await configure()
  v.configure = conf.exit === 0 ? 'accepts it' : `refuses it: ${last(conf.out, 4)}`
  if (conf.exit === 0) {
    const plan = await sh(['deploy/release.mjs', 'plan', '--stage', a.stage])
    v.plan = plan.exit === 0 ? 'accepts it' : `exit ${plan.exit}: ${last(plan.out, 4)}`
    if (c.worker) {
      const d = c.secret ? await sh([WRANGLER, 'secret', 'put', c.secret, '--name', deployed(c.worker)], {}, randomBytes(32).toString('base64url')) : await wranglerDeploy(c.worker)
      if (d.exit !== 0) v.deploy = `refused by wrangler or Cloudflare: ${last(d.out, 6)}`
      else {
        if (!c.secret) broken = c.worker
        v.deploy = `deployed (${d.seconds} s)`
        // For some seconds after a deploy some locations still run the version before; a smoke test
        // that met only that one would say nothing about this one.
        await sleep(15_000)
        const [without, withKey] = await Promise.all([smoke(null), smoke(key)])
        v.smokeWithoutKey = { passes: without.exit === 0, seconds: without.seconds, said: found(without.out) }
        v.smokeWithKey = { passes: withKey.exit === 0, seconds: withKey.seconds, said: found(withKey.out) }
        if (known) v.agentAfter = await known()
      }
    }
  }
  v.at = new Date().toISOString()
  appendFileSync(join(OUT, 'verdicts.jsonl'), JSON.stringify(v) + '\n')
  console.log(JSON.stringify(v, null, 2))
}
if (broken) await putBack()
git('checkout', '--', '.')
const end = await smoke(key)
console.log(`the unbroken release again: smoke ${end.exit === 0 ? 'passes' : `FAILS: ${last(end.out, 4)}`}`)
process.exitCode = end.exit === 0 ? 0 : 1
