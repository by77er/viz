#!/usr/bin/env node
/**
 * The frozen demo's operator script (D97). Run from demo/frozen/.
 *
 *   snapshot  [--hours 24] [--if-missing] the metric snapshot: data/*.parquet, data/files.ts (scripts/snapshot.ts)
 *   recording --state <dir> --rest <dir> recording/recording.json from what record-*.sh fetched from the stage at T
 *   assets                               public/: a copy of app/dist (build the app first: npm run build in app/)
 *   config    [--domain] [--rate-id <n>] .build/wrangler.jsonc: wrangler.jsonc with the rate-limit id, and the
 *                                        custom domain when --domain (the move, D94)
 *   rate-id                              a free Rate Limiting namespace id (reads the account; deploy/resources.mjs)
 *   verify    <base url>                 anonymous checks of a deployed copy (no key is read or sent)
 *   destroy                              delete the custom domain (only if it is this Worker's) and the Worker
 *
 * `rate-id` and `destroy` use the Cloudflare credentials; nothing else does.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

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

/** As api.ts `canonical`: method, path, parameters sorted by name (repeats in order). test/recording.test.ts holds them equal. */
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
  const cfg = readJsonc(join(HERE, 'wrangler.jsonc'))
  const t0 = Date.now()
  const m = snapshot({ engineWasm: join(REPO, 'engine', 'wasm', 'js', 'viz_engine.wasm'), outDir: join(HERE, 'data'), frozenAt: Date.parse(cfg.vars.FROZEN_AT), hours: Number(opt('hours', '24')) })
  log(`snapshot: ${m.series} series, ${m.samples} samples, ${new Date(m.from).toISOString()} to ${new Date(m.to).toISOString()}, ${m.files.length} files, ${m.files.reduce((n, f) => n + f.bytes, 0)} bytes, ${Date.now() - t0} ms`)
}

/** The name control gives the key that seeded the stage (its dashboards' lastChangedBy.name). */
const SEED_NAME = 'demo seed'

/** state-<T>/*.json (record-state.sh) and rest/index.tsv (record-rest.sh) → recording/recording.json. */
function recording() {
  const cfg = readJsonc(join(HERE, 'wrangler.jsonc'))
  const at = cfg.vars.FROZEN_AT
  const state = opt('state')
  const rest = opt('rest')
  if (!state || !rest) throw new Error('recording --state <dir> --rest <dir>')
  const answers = {}
  const add = (path, status, type, body) => {
    if (KEY_RE.test(body)) throw new Error(`recording: ${path} holds something shaped like a viz key; refused`)
    // The ruler names who changed a monitor by the key's subject ("key:<id>"); control names the same key "demo seed", which is
    // what the dashboards show. A monitor's history gets that name too, so no key id is shown anywhere (review M3). The only key
    // that ever wrote to the stage is the seed's.
    if (path.startsWith('/api/v1/monitors')) {
      body = body.replace(/"by":"key:[A-Za-z0-9_-]+"/g, `"by":"${SEED_NAME}"`)
      if (/"key:/.test(body)) throw new Error(`recording: ${path} still names a key after the seed's was renamed; look at it`)
    }
    if (status !== 200) throw new Error(`recording: ${path} was ${status} when recorded; record it again`)
    answers[canonical('GET', new URL(path, 'https://x'))] = { status, type: type.split(';')[0].trim() || 'application/json', body }
  }
  const st = (name) => readFileSync(join(state, `${name}.json`), 'utf8')
  for (const f of ['all', 'attention', 'silenced']) add(`/api/v1/monitors?filter=${f}`, 200, 'application/json', st(`monitors-${f}`))
  for (const f of readdirSync(state).filter((x) => x.startsWith('monitor-mon_'))) add(`/api/v1/monitors/${f.slice('monitor-'.length, -'.json'.length)}`, 200, 'application/json', st(f.slice(0, -'.json'.length)))
  add('/api/v1/rules', 200, 'application/json', st('rules'))
  add('/api/v1/alerts', 200, 'application/json', st('alerts'))
  for (const line of readFileSync(join(rest, 'index.tsv'), 'utf8').split('\n').filter(Boolean)) {
    const [n, status, type, path] = line.split('\t')
    if (path === '/api/v1/metadata') continue // answered by the Worker, as viz-query does: {}
    add(path, Number(status), type, readFileSync(join(rest, `${n}.body`), 'utf8'))
  }
  const out = { frozenAt: at, source: `stage demo (release demo-r3), recorded at ${at} with its read-only key`, answers }
  mkdirSync(join(HERE, 'recording'), { recursive: true })
  writeFileSync(join(HERE, 'recording', 'recording.json'), JSON.stringify(out, null, 1) + '\n')
  log(`recording: ${Object.keys(answers).length} answers, ${JSON.stringify(out).length} bytes`)
}

function assets() {
  const dist = join(REPO, 'app', 'dist')
  if (!existsSync(join(dist, 'index.html'))) throw new Error('assets: app/dist has no build (npm run build in app/)')
  rmSync(join(HERE, 'public'), { recursive: true, force: true })
  cpSync(dist, join(HERE, 'public'), { recursive: true })
  // The ended page's sans (src/ended.ts): the design system's own file, at a name that does not change with a build.
  const tokens = JSON.parse(readFileSync(join(REPO, 'design-system', 'project', 'tokens.json'), 'utf8'))
  const sans = tokens.type.fonts.find((f) => f.family === 'Schibsted Grotesk')
  mkdirSync(join(HERE, 'public', 'ended'), { recursive: true })
  cpSync(join(REPO, 'design-system', 'project', sans.file), join(HERE, 'public', 'ended', 'sans.woff2'))
  log(`assets: public/ is app/dist (${readdirSync(join(HERE, 'public', 'assets')).length} assets) and the ended page's font`)
}

function config() {
  const cfg = readJsonc(join(HERE, 'wrangler.jsonc'))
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

async function verify(base) {
  if (!base) throw new Error('verify <base url>')
  const out = []
  const T = Date.parse(readJsonc(join(HERE, 'wrangler.jsonc')).vars.FROZEN_AT) / 1000
  const get = async (path, init = {}) => {
    const r = await fetch(new URL(path, base), { ...init, redirect: 'manual' })
    const text = await r.text()
    return { status: r.status, type: r.headers.get('content-type') ?? '', text, json: (() => { try { return JSON.parse(text) } catch { return null } })() }
  }
  const check = (name, ok, detail) => out.push({ name, ok: Boolean(ok), detail })
  const pub = await get('/api/v1/public')
  check('descriptor has frozenAt', pub.status === 200 && pub.json?.frozenAt === new Date(T * 1000).toISOString().replace('.000Z', 'Z'), pub.json)
  check('descriptor has heldFrom, 24 h before it', pub.json?.heldFrom === new Date((T - 86400) * 1000).toISOString().replace('.000Z', 'Z'), pub.json?.heldFrom)
  const font = await fetch(new URL('/ended/sans.woff2', base), { redirect: 'manual' })
  await font.body?.cancel()
  check('the ended page\'s font is not served before the end', font.status === 404, font.status)
  for (const doc of ['/', '/explore', '/dashboards', '/monitors', '/help', '/settings']) {
    const r = await get(doc)
    check(`document ${doc}`, r.status === 200 && r.type.startsWith('text/html'), r.status)
  }
  const q = (s) => encodeURIComponent(s)
  const range = await get(`/api/v1/query_range?query=${q('sum by (service) (rate(http_requests_total[5m]))')}&start=${T - 3 * 3600}&end=${T}&step=60`)
  check('Explore query (engine)', range.status === 200 && range.json?.data?.result?.length === 4, `${range.status} ${range.json?.data?.result?.length} series`)
  const inst = await get(`/api/v1/query?query=${q('max(checkout_orders_queue_depth)')}`)
  check('instant query at T, order queue backed up', inst.status === 200 && Number(inst.json?.data?.result?.[0]?.value?.[1]) > 100 && inst.json.data.result[0].value[0] === T, inst.json?.data?.result?.[0]?.value)
  const dash = await get('/api/v1/control/dashboards')
  check('three dashboards', dash.status === 200 && dash.json?.items?.length === 3, dash.json?.items?.map((d) => d.id))
  for (const id of ['shop_overview', 'service_drilldown', 'shop_infrastructure']) {
    const d = await get(`/api/v1/control/dashboards/${id}`)
    check(`dashboard ${id}`, d.status === 200 && d.json?.dashboard?.id === id, d.status)
  }
  const mons = await get('/api/v1/monitors?filter=all')
  const firing = (mons.json?.monitors ?? []).filter((m) => m.state === 'firing').map((m) => m.name)
  check('a monitor firing', mons.status === 200 && firing.length > 0, firing)
  const rules = await get('/api/v1/rules?type=alert')
  check('rules', rules.status === 200 && rules.json?.status === 'success', rules.status)
  const search = await get(`/api/search?q=${q('{ status = error }')}&start=${T - 3600}&end=${T}&limit=20`)
  const trace = search.json?.traces?.[0]?.traceID
  check('trace search (recorded)', search.status === 200 && Boolean(trace), search.json?.traces?.length)
  if (trace) {
    const t = await get(`/api/traces/${trace}`)
    check('a trace (recorded)', t.status === 200 && t.text.length > 100, `${t.status} ${t.text.length} bytes`)
  }
  const logs = await get(`/loki/api/v1/query_range?query=${q('{service_name="payments"} |= "card provider"')}&start=${(T - 3600) * 1e9}&end=${T * 1e9}&limit=50`)
  check('logs (recorded)', logs.status === 200 && logs.json?.data?.result?.length > 0, logs.status)
  const missing = await get('/api/search?q=%7B%7D&limit=1')
  check('unrecorded request: not_recorded 404', missing.status === 404 && missing.json?.errorType === 'not_recorded', missing.json)
  const write = await get('/api/v1/control/dashboards', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } })
  check('a write: read_only 405', write.status === 405 && write.json?.errorType === 'read_only', write.json)
  const who = await get('/api/v1/control/whoami')
  check('no sign-in behind it: whoami not recorded', who.status === 404 && who.json?.errorType === 'not_recorded', who.status)
  const all = JSON.stringify(out)
  check('no key-shaped string in any answer', !KEY_RE.test(all), '')
  console.log(JSON.stringify(out, null, 1))
  const failed = out.filter((c) => !c.ok)
  log(`verify: ${out.length - failed.length}/${out.length} pass${failed.length ? `; FAILED: ${failed.map((c) => c.name).join(', ')}` : ''}`)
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
    else if (cmd === 'recording') recording()
    else if (cmd === 'assets') assets()
    else if (cmd === 'config') config()
    else if (cmd === 'rate-id') await rateId()
    else if (cmd === 'verify') await verify(args[1])
    else if (cmd === 'destroy') await destroy()
    else throw new Error('usage: frozen.mjs snapshot|recording|assets|config|rate-id|verify|destroy')
  } catch (e) {
    log(`frozen: ${e.message}`)
    process.exit(1)
  }
}
