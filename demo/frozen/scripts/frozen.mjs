#!/usr/bin/env node
/**
 * The frozen demo's operator script (design/DECISIONS.md D97; ../../README.md, "Record again"). Run from demo/frozen/. The instant
 * and the end are FROZEN_AT and EXPIRES_AT in wrangler.jsonc.
 *
 *   record    --state <dir> [--settle 90] wait for the instant and write recording/ from the stage (scripts/record.mjs)
 *   reword                                recording/ with the dashboards as src/catalog.ts has them now (scripts/reword.mjs)
 *   snapshot  [--hours 25] [--if-missing] the metric snapshot: data/*.parquet, data/files.ts (scripts/snapshot.ts)
 *   assets                                public/: a copy of app/dist (build the app first: npm run build in app/)
 *   config    --rate-id <n> [--domain]    .build/wrangler.jsonc: wrangler.jsonc with the rate limit's namespace id and, with
 *                                         --domain, the custom domain (D94)
 *   rate-id                               a free Rate Limiting namespace id (reads the account; deploy/resources.mjs)
 *   verify    <base url> [--all]          anonymous checks of a running copy; prints what failed, or with --all everything
 *   destroy                               delete the custom domain (only if it is this Worker's) and the Worker
 *
 * `rate-id` and `destroy` use the Cloudflare credentials, `record` the stage's keys; nothing else holds a secret.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const HERE = dirname(dirname(fileURLToPath(import.meta.url)))
const REPO = join(HERE, '..', '..')
export const WORKER = 'viz-demo-frozen'
export const HOSTNAME = 'demo.viz.bitcru.sh'
const KEY_RE = /viz_[A-Za-z0-9]{16}_[A-Za-z0-9]{40}/

const args = process.argv.slice(2)
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`)
  return i < 0 ? dflt : args[i + 1]
}
const flag = (name) => args.includes(`--${name}`)
const log = (s) => process.stderr.write(`${s}\n`)
const readJsonc = (p) => JSON.parse(readFileSync(p, 'utf8').replace(/^\s*\/\/.*$/gm, ''))
const configOf = () => readJsonc(join(HERE, 'wrangler.jsonc'))

/** As src/api.ts `canonical`: method, path, parameters sorted by name (repeats in order). The tests hold the recording's keys to it. */
export function canonical(method, url) {
  const params = [...url.searchParams].map(([k, v], i) => ({ k, v, i }))
  params.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.i - b.i))
  const q = params.map(({ k, v }) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
  return `${method} ${url.pathname}${q ? `?${q}` : ''}`
}

async function snapshot() {
  if (flag('if-missing') && existsSync(join(HERE, 'data', 'files.ts'))) return
  const esbuild = await import('esbuild')
  const out = join(HERE, '.build', 'snapshot.mjs')
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(join(HERE, '.build', 'stub-cf.mjs'), 'export class DurableObject {}\nexport class WorkerEntrypoint {}\nexport const env = {}\n')
  await esbuild.build({ entryPoints: [join(HERE, 'scripts', 'snapshot.ts')], bundle: true, platform: 'node', format: 'esm', outfile: out, alias: { 'cloudflare:workers': join(HERE, '.build', 'stub-cf.mjs') }, logLevel: 'warning' })
  const { snapshot } = await import(out)
  const cfg = configOf()
  const t0 = Date.now()
  const m = snapshot({ engineWasm: join(REPO, 'engine', 'wasm', 'js', 'viz_engine.wasm'), outDir: join(HERE, 'data'), frozenAt: Date.parse(cfg.vars.FROZEN_AT), hours: Number(opt('hours', '25')) })
  log(`snapshot: ${m.series} series, ${m.samples} samples, ${new Date(m.from).toISOString()} to ${new Date(m.to).toISOString()}, ${m.files.length} files, ${m.files.reduce((n, f) => n + f.bytes, 0)} bytes, ${Date.now() - t0} ms`)
}

/** The stage's answers at FROZEN_AT, into recording/ (scripts/record.mjs). */
async function takeRecording() {
  const state = opt('state')
  if (!state) throw new Error('record --state <dir>')
  const { record } = await import('./record.mjs')
  const { requests, liveQueries } = await import('../requests.mjs')
  await record({ at: configOf().vars.FROZEN_AT, state, settleMs: Number(opt('settle', '90')) * 1000, requests, liveQueries, canonical, outDir: join(HERE, 'recording'), log })
}

/** The recorded dashboards say what the catalogue says. */
async function rewordRecording() {
  const { DASHBOARDS } = await import('../../src/catalog.ts')
  const { reworded } = await import('./reword.mjs')
  const file = join(HERE, 'recording', 'recording.json')
  const before = JSON.parse(readFileSync(file, 'utf8'))
  const after = reworded(before, DASHBOARDS.map((d) => d.spec))
  const changed = Object.keys(after.answers).filter((k) => after.answers[k].body !== before.answers[k].body)
  // As record.mjs writes it.
  writeFileSync(file, JSON.stringify(after, null, 1) + '\n')
  log(`reword: ${changed.length ? `changed ${changed.join(', ')}` : 'nothing to change'}`)
}

function assets() {
  const dist = join(REPO, 'app', 'dist')
  if (!existsSync(join(dist, 'index.html'))) throw new Error('assets: app/dist has no build (npm run build in app/)')
  rmSync(join(HERE, 'public'), { recursive: true, force: true })
  cpSync(dist, join(HERE, 'public'), { recursive: true })
  // The sans of the Worker's own pages (src/pages.ts): the design system's own file, at a name that does not change with a build.
  const tokens = JSON.parse(readFileSync(join(REPO, 'design-system', 'project', 'tokens.json'), 'utf8'))
  const sans = tokens.type.fonts.find((f) => f.family === 'Schibsted Grotesk')
  mkdirSync(join(HERE, 'public', 'page'), { recursive: true })
  cpSync(join(REPO, 'design-system', 'project', sans.file), join(HERE, 'public', 'page', 'sans.woff2'))
  log(`assets: public/ is app/dist (${readdirSync(join(HERE, 'public', 'assets')).length} assets) and the font of the Worker's own pages`)
}

function config() {
  const cfg = configOf()
  const id = opt('rate-id')
  if (!id || !/^\d+$/.test(id)) throw new Error('config --rate-id <n> (from `rate-id`)')
  for (const r of cfg.ratelimits ?? []) r.namespace_id = id
  if (flag('domain')) cfg.routes = [{ pattern: HOSTNAME, custom_domain: true }]
  // Paths in the generated file are relative to .build/.
  cfg.main = '../src/worker.ts'
  cfg.assets.directory = '../public'
  mkdirSync(join(HERE, '.build'), { recursive: true })
  writeFileSync(join(HERE, '.build', 'wrangler.jsonc'), JSON.stringify(cfg, null, 2) + '\n')
  log(`config: .build/wrangler.jsonc (rate-limit id ${id}${flag('domain') ? `, custom domain ${HOSTNAME}` : ', workers.dev only'})`)
}

async function rateId() {
  const { rateLimitIdsInUse, allocateRateLimitIds } = await import(join(REPO, 'deploy', 'resources.mjs'))
  const cf = await import(join(REPO, 'deploy', 'lib', 'cf.mjs'))
  const plan = JSON.parse(readFileSync(join(REPO, 'deploy', 'workers.json'), 'utf8'))
  const recorded = JSON.parse(readFileSync(join(REPO, 'deploy', 'resources.json'), 'utf8')).ratelimit_namespaces ?? {}
  const inUse = await rateLimitIdsInUse({ listScripts: cf.listScripts, currentDeployment: cf.currentDeployment, listVersions: cf.listVersions, versionInfo: cf.versionInfo })
  const r = allocateRateLimitIds({ wanted: [{ key: `${WORKER}/QUERY_RATE`, worker: WORKER, name: 'QUERY_RATE' }], range: plan.resources.ratelimit_ids, inUse, recorded })
  for (const n of r.notes) log(`rate-id: ${n}`)
  console.log(r.ids[`${WORKER}/QUERY_RATE`])
}

/**
 * Anonymous checks of a running copy, here or deployed: it says what it is, answers what was recorded and nothing else, and
 * evaluates metric queries to what the stage answered. It reads no key and sends none. The engine's requests are few (the address
 * has 120 a minute).
 */
async function verify(base) {
  if (!base) throw new Error('verify <base url>')
  const out = []
  const check = (name, ok, detail) => out.push({ name, ok: Boolean(ok), ...(ok ? {} : { detail }) })
  const { vars } = configOf()
  const recording = JSON.parse(readFileSync(join(HERE, 'recording', 'recording.json'), 'utf8'))
  const live = JSON.parse(readFileSync(join(HERE, 'recording', 'live-queries.json'), 'utf8'))
  const from = JSON.parse(readFileSync(join(HERE, 'data', 'manifest.json'), 'utf8')).from
  const T = Date.parse(vars.FROZEN_AT) / 1000
  let keys = 0
  const get = async (path, init = {}) => {
    const r = await fetch(new URL(path, base), { ...init, redirect: 'manual' })
    const text = await r.text()
    if (KEY_RE.test(text)) keys++
    return { status: r.status, type: r.headers.get('content-type') ?? '', location: r.headers.get('location'), text, json: (() => { try { return JSON.parse(text) } catch { return null } })() }
  }
  const same = (a, b) => isDeepStrictEqual(a, b)

  // What it says it is: the same descriptor at its path and in every document the app starts from.
  const pub = await get('/api/v1/public')
  check('the descriptor names the instant, the start and the end', pub.status === 200 && pub.json?.frozenAt === vars.FROZEN_AT && Date.parse(pub.json?.heldFrom) === from && pub.json?.expiresAt === vars.EXPIRES_AT, pub.json)
  for (const doc of ['/', '/explore', '/dashboards', '/monitors', '/help', '/settings']) {
    const r = await get(doc)
    const said = /<meta name="viz-recording" content="([^"]*)">/.exec(r.text)?.[1]?.replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&amp;', '&')
    check(`document ${doc} says it is this recording`, r.status === 200 && r.type.startsWith('text/html') && same(JSON.parse(said ?? 'null'), pub.json), { status: r.status, said })
  }

  // What was recorded, every answer of it.
  for (const [key, a] of Object.entries(recording.answers)) {
    const r = await get(key.slice('GET '.length))
    check(`as recorded: ${key}`, r.status === a.status && (r.text === a.body || same(r.json, JSON.parse(a.body))), r.status)
  }
  const monitors = JSON.parse(recording.answers['GET /api/v1/monitors?filter=all'].body).monitors
  check('a monitor is firing, and every one has been evaluated', monitors.some((m) => m.state === 'firing') && monitors.every((m) => m.lastEvaluationMs !== null), monitors.map((m) => [m.name, m.state]))

  // What the engine answers over the snapshot: the stage's answers, and the instant when no time is given.
  for (const l of live) {
    const r = await get(l.path)
    check(`as the stage answered: ${decodeURIComponent(l.path)}`, r.status === 200 && same(r.json?.data, l.body.data), r.status)
  }
  const now = await get('/api/v1/query?query=sum(up)')
  check('a query without a time is of the instant', now.json?.data?.result?.[0]?.value?.[0] === T, now.json)

  // The largest questions a visitor can ask: past the engine's limits, a sentence; wide but inside them, an answer, within the CPU
  // time a request has (`limits.cpu_ms`). A Worker that runs out of either is ended by the platform, with a page of its own.
  const overDay = (query) => get(`/api/v1/query_range?query=${encodeURIComponent(query)}&start=${T - 86_400}&end=${T}&step=30`)
  const tooLarge = await overDay('sum(rate({__name__=~".+"}[5m]))')
  check('a query past the engine\'s limits is refused in words', tooLarge.status === 422 && /exceeded limit/.test(tooLarge.json?.error), { status: tooLarge.status, said: tooLarge.json?.error })
  const wide = await overDay('histogram_quantile(0.99, sum by (service, route, le) (rate(http_request_duration_seconds_bucket[5m])))')
  check('the p99 of every route, a day in steps of 30 s, is answered', wide.status === 200 && wide.json?.data?.result?.length === 9, { status: wide.status, series: wide.json?.data?.result?.length })

  // What it does not hold, does not do, and leaves to viz's own site.
  for (const path of ['/api/v1/control/whoami', '/api/search?q=%7B%7D&limit=1', '/api/v1/monitors/mon_0000000000000000']) {
    const r = await get(path)
    check(`not recorded: ${path}`, r.status === 404 && r.json?.errorType === 'not_recorded', r.json)
  }
  for (const [method, path] of [['POST', '/api/v1/control/dashboards'], ['POST', '/api/v1/monitors/x/acknowledge'], ['POST', '/api/v1/write']]) {
    const r = await get(path, { method, body: '{}', headers: { 'Content-Type': 'application/json' } })
    check(`read-only: ${method} ${path}`, r.status === 405 && r.json?.errorType === 'read_only', r.json)
  }
  const docs = await get('/docs/mcp')
  check('the documentation is viz\'s own', docs.status === 302 && docs.location === `${vars.DOCS_ORIGIN}/docs/mcp`, docs.location)
  check('it is not for indexing', (await get('/robots.txt')).text === 'User-agent: *\nDisallow: /\n')
  const nowhere = await get('/login')
  check('an address with no page leads to the demo, on a page of its own', nowhere.status === 404 && nowhere.type.startsWith('text/html') && nowhere.text.includes('<a href="/">') && (await get('/page/sans.woff2')).status === 200, { status: nowhere.status, type: nowhere.type })
  check('nothing shaped like a key in any answer', keys === 0, keys)

  const failed = out.filter((c) => !c.ok)
  console.log(JSON.stringify(flag('all') ? out : failed, null, 1))
  log(`verify: ${out.length - failed.length} of ${out.length} pass${failed.length ? `; FAILED: ${failed.map((c) => c.name).join('; ')}` : ''}`)
  if (failed.length) process.exit(1)
}

async function destroy() {
  const cf = await import(join(REPO, 'deploy', 'lib', 'cf.mjs'))
  for (const d of await cf.listCustomDomains()) {
    if (d.service !== WORKER) continue
    await cf.cf('DELETE', `/workers/domains/${d.id}`)
    log(`destroy: custom domain ${d.hostname} detached from ${WORKER} (its DNS record goes with it)`)
  }
  if (await cf.deleteScript(WORKER)) log(`destroy: Worker ${WORKER} deleted`)
  const left = (await cf.listScripts()).map((s) => s.id).filter((n) => n === WORKER)
  if (left.length) throw new Error(`destroy: ${WORKER} is still there`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = args[0]
  try {
    if (cmd === 'snapshot') await snapshot()
    else if (cmd === 'record') await takeRecording()
    else if (cmd === 'reword') await rewordRecording()
    else if (cmd === 'assets') assets()
    else if (cmd === 'config') config()
    else if (cmd === 'rate-id') await rateId()
    else if (cmd === 'verify') await verify(args[1])
    else if (cmd === 'destroy') await destroy()
    else throw new Error('usage: frozen.mjs record|reword|snapshot|assets|config|rate-id|verify|destroy')
  } catch (e) {
    log(`frozen: ${e.message}`)
    process.exit(1)
  }
}
