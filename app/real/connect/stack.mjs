#!/usr/bin/env node
// Connecting an MCP client, whole and locally: `wrangler dev --local` of worker.ts beside this file, serving the app's
// build (`npm run build` first) by serve.json's rules, as a release is staged (deploy/lib/app.mjs).
//
//   import { startConnectStack } from './real/connect/stack.mjs'      used by e2e/connect-flow.cjs
//   node real/connect/stack.mjs [--port 8861]                          to click through by hand; Ctrl-C stops it
//
// The state (Durable Object, KV), the staged files, the config with the document, and the OAuth signing key (mode 0600,
// made for the run, never on a command line) are in a directory of the run's own under real/.wrangler/, which git
// ignores and `stop` deletes. The Cloudflare credentials are removed from wrangler's environment: nothing reaches Cloudflare.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appVar, assetsConfig, readBuild, readServe, stageBuild } from '../../../deploy/lib/app.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '../..')
const WRANGLER = resolve(APP, '../query/node_modules/wrangler/bin/wrangler.js')
const NAME = 'viz-connect-local'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function startConnectStack({ port = 8861, dist = join(APP, 'dist') } = {}) {
  const base = `http://127.0.0.1:${port}`
  if (!existsSync(join(dist, 'index.html'))) throw new Error('dist/ missing: run `npm run build` first')
  if (await fetch(`${base}/healthz`).then(() => true, () => false)) throw new Error(`port ${port} is already in use`)
  mkdirSync(join(HERE, '../.wrangler'), { recursive: true })
  const dir = mkdtempSync(join(HERE, '../.wrangler/connect-'))
  const serve = readServe(join(APP, 'serve.json'))
  const build = readBuild(dist, serve)
  stageBuild({ dist, build, serve, outDir: join(dir, 'app') })
  const to = (entrypoint, props) => ({ service: NAME, entrypoint, ...(props ? { props } : {}) })
  const config = {
    name: NAME,
    main: join(HERE, 'worker.ts'),
    compatibility_date: '2026-10-01',
    durable_objects: { bindings: [{ name: 'TENANT', class_name: 'Tenant' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['Tenant'] }],
    kv_namespaces: [{ binding: 'CONFIG', id: NAME }],
    services: [
      { binding: 'INGEST', ...to('Nothing') },
      { binding: 'QUERY', ...to('FakeQuery') },
      { binding: 'RULER', ...to('FakeRuler') },
      { binding: 'CONTROL', ...to('Control') },
      { binding: 'MCP', ...to('Mcp') },
      { binding: 'OAUTH', ...to('OAuthIntrospection', { caller: 'viz-mcp' }) },
    ],
    assets: assetsConfig(join(dir, 'app')),
    vars: { DEFAULT_POOL: '{"pool":"shared/c1","slots":8,"spread":2,"epoch":1}', PUBLIC_URL: base, VIZ_HOST_ALIASES: '[]', VIZ_RELEASE: 'local', VIZ_APP: appVar(serve, build) },
  }
  writeFileSync(join(dir, 'wrangler.json'), JSON.stringify(config, null, 2))
  writeFileSync(join(dir, 'oauth.env'), `OAUTH_CLIENT_KEY=${randomBytes(32).toString('base64url')}\n`, { mode: 0o600 })
  const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1', CI: '1' }
  delete env.CLOUDFLARE_API_TOKEN
  delete env.CLOUDFLARE_ACCOUNT_ID
  const log = join(dir, 'wrangler.log')
  const out = openSync(log, 'w')
  // Its own process group, so that stopping it stops workerd too.
  const child = spawn(process.execPath, [WRANGLER, 'dev', '--local', '-c', join(dir, 'wrangler.json'), '--ip', '127.0.0.1', '--port', String(port), '--persist-to', join(dir, 'state'), '--env-file', join(dir, 'oauth.env'), '--show-interactive-dev-session=false', '--log-level', 'warn'], { cwd: dir, env, detached: true, stdio: ['ignore', out, out] })
  let exited = false
  child.on('exit', () => (exited = true))
  const signal = (s) => {
    try {
      process.kill(-child.pid, s)
      return true
    } catch {
      return false
    }
  }
  const stop = async () => {
    signal('SIGTERM')
    for (let i = 0; i < 20 && signal(0); i++) await sleep(250)
    signal('SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  }
  const lastWords = () => readFileSync(log, 'utf8').slice(-3000)
  for (let i = 0; ; i++) {
    // The gateway's /healthz asks ingest too, which is not here (503): any answer of it means the script runs.
    if (await fetch(`${base}/healthz`).then((r) => r.status === 200 || r.status === 503, () => false)) break
    if (exited || i > 360) {
      const words = lastWords()
      await stop()
      throw new Error(`wrangler dev did not start:\n${words}`)
    }
    await sleep(500)
  }
  const post = async (path, body) => {
    const res = await fetch(`${base}${path}`, { method: 'POST', body: JSON.stringify(body ?? {}) })
    if (!res.ok) throw new Error(`${path}: ${res.status} ${(await res.text()).slice(0, 300)}`)
    return res.status === 204 ? null : res.json()
  }
  return {
    base,
    stop,
    log: lastWords,
    /** A tenant with telemetry and its keys, by what each may do (worker.ts). */
    provision: () => post('/__local/provision'),
    /** What an https address outside viz answers from now on. */
    web: (url, body, { status = 200, type = 'application/json' } = {}) => post('/__local/web', { url, status, type, body: typeof body === 'string' ? body : JSON.stringify(body) }),
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--port')
  const stack = await startConnectStack({ port: i > 0 ? Number(process.argv[i + 1]) : 8861 })
  console.log(`connect stack: ${stack.base} (Ctrl-C stops it). Add ${stack.base}/mcp to an MCP client; POST ${stack.base}/__local/provision answers a tenant's keys.`)
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => void stack.stop().then(() => process.exit(0)))
}
