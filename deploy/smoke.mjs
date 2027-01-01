#!/usr/bin/env node
// The post-deploy smoke test, through the public URL.
//
//   node deploy/smoke.mjs [--stage S] [--url https://…] [--health-timeout 180] [--expect-release SHA] [--no-hosts] [--no-app] [--no-docs]
//   node deploy/smoke.mjs [--stage S] --after-rollback [--health-timeout 180]
//   node deploy/smoke.mjs before [--stage S] [--url https://…]    what deploy.sh asks before it uploads anything (`before`, below)
//
// 1. GET /healthz until it says healthy (the gateway asks every backend, and each says whether it has its bindings) and, with
//    --expect-release, until the gateway and every Worker behind it serve the release just promoted: right after a promotion
//    some locations still run the previous version for a while. What /healthz notes without calling it unhealthy is printed.
// 2. With a key: does what is written come back, is it stored, and do the parts answer that a person, an agent and a rule
//    need (lib/checks.mjs: metrics, logs, traces, storage, control, agents, rules)? The key is SMOKE_KEY (scopes write and
//    read; monitors:read for the last check, and with monitors:write it evaluates a rule of its own). Without it the smoke
//    test passes on the rest and warns what nobody checked and how to give it a key (design/DECISIONS.md D120).
// 3. Production (D75): the public URL is the manifest's domain (viz.bitcru.sh), whose OAuth metadata
//    names it as issuer; each alias of the manifest (vis.bitcru.sh) answers a data-path request
//    itself (no redirect, x-viz-route ingest, Deprecation and Link headers) and answers
//    /.well-known/oauth-authorization-server with a 308 to the same path on the domain; where the
//    release serves the web app, each alias also answers its documents and a missing hashed asset
//    with a 308 to the domain (the app is served on the domain only; D75 with D74). On the domain
//    and on each alias, /mcp is a protected resource of that host (D102): asked without a
//    credential it answers 401 with a challenge that names that host's own metadata, the metadata
//    names <that host>/mcp as the resource and the domain as the one authorization server, and the
//    root form is the 404 that names the path form (D103); an alias serves all three itself, with
//    the same Deprecation and Link headers. Retried until the health timeout, as locations pick up
//    the new gateway. Not with --url or --no-hosts.
// 4. Where the release serves the web app (the manifest's viz-gateway has an app build; D74): the
//    app as app/serve.json says it is served, through the public URL: every document with its
//    headers and the released document's bytes; EVERY file of the version (the build's, also those
//    no document names, and the ones kept from earlier builds) with its headers, its content type
//    and the bytes the release staged (SHA-256; review of D74, m-7); a missing hashed asset and an
//    unknown API path as the JSON 404 (never the document, never stored); nothing but GET and HEAD
//    served. This is where what was only read in Cloudflare's documentation or seen in local
//    workerd is checked on Cloudflare, at every deploy. Whether the page draws anything takes a browser: that was looked at
//    when the build was made (lib/drawn.mjs), and what it drew, or that nobody looked, is printed here.
// 5. The public docs and the agents' way in (D98), without a key: /docs as a page with its Link header, its Markdown twin,
//    / asked for Markdown, /llms.txt naming the MCP endpoint, /openapi.json as OpenAPI 3.1, an unauthenticated POST to
//    /mcp answered 401 with a challenge that names the protected-resource metadata and the scopes, and the page a browser gets
//    at /oauth/authorize, whose script opens the approval page (D107). Not with --no-docs.
// Steps 2 to 5 all run whatever the others found, and every result is reported (m-8).
// --after-rollback: what answers is a release this checkout did not build, so steps 3 to 5, which compare with the manifest or
// ask for what an older release may not have, are left out; and step 1 expects the releases that rollback.json says were put back.
// --compare-before: a key that did not work before the deploy is asked again and not used if it is still refused, and a check of
// the data that had failed then is said to have. Exit 0 when everything ran and passed; 4 when only such checks failed; 1
// otherwise. A key is never printed.
// The result is also written to deploy/generated/<target>/smoke.json (no key, no body), not after a rollback.
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { documentHeaders, underApiRoot, underSiteRoot } from './lib/app.mjs'
import { workersSubdomain } from './lib/cf.mjs'
import { WITHIN_MS, askKey, checkData } from './lib/checks.mjs'
import { GENERATED_DIR, checkStage, log, parseArgs, readJson, readJsonc, targetName } from './lib/common.mjs'
import { drawnWords } from './lib/drawn.mjs'
import { loadManifest } from './release.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** `OAUTH_APPROVAL_PATH` of contracts/oauth.ts (test/smoke.test.mjs compares the two). */
export const APPROVAL_PAGE = '/connect'

export async function publicUrl(stage) {
  const m = loadManifest(stage)
  if (!stage) return `https://${m.domain}`
  const gw = m.workers.find((w) => w.public)
  return `https://${gw.name}.${await workersSubdomain()}.workers.dev`
}

const short = (release) => (/^[0-9a-f]{40}/.test(release ?? '') ? release.slice(0, 12) : release)

/**
 * The Workers behind the gateway that serve another release than expected, in words. `expected`: a release for all of them
 * (a deploy puts every Worker on one, and each says which it is), or `{ <backend>: release }` after a rollback, where a Worker
 * from before they said it is taken as it is. Nothing to compare when the gateway itself is from before that.
 */
export function wrongReleases(health, expected) {
  if (health.v === undefined || !expected) return []
  const out = []
  for (const [name, b] of Object.entries(health.backends ?? {})) {
    const want = typeof expected === 'string' ? expected : expected[name]
    if (want === undefined || want === null || b.release === want) continue
    if (typeof b.release === 'string') out.push(`${name} serves release ${short(b.release)}, not ${short(want)}`)
    else if (typeof expected === 'string') out.push(`${name} does not say which release it serves`)
  }
  return out
}

/** `expectRelease`: what the gateway must serve; `backends`: what the Workers behind it must (wrongReleases), by default the same. */
export async function waitHealthy(base, timeoutMs, expectRelease, backends = expectRelease) {
  const deadline = Date.now() + timeoutMs
  let last = 'no answer'
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(`${base}/healthz`, { headers: { 'User-Agent': 'viz-deploy-smoke/1' } })
      const body = await res.text()
      let parsed = null
      try {
        parsed = JSON.parse(body)
      } catch {}
      // 200 is what says that every request is served; the word beside it may be another one than "healthy" (contracts/health.ts).
      if (res.status === 200 && typeof parsed?.status === 'string') {
        const wrong = expectRelease && parsed.release !== expectRelease ? [`release ${parsed.release} is answering, not ${expectRelease}`] : wrongReleases(parsed, backends)
        if (wrong.length === 0) return { ok: true, attempts: i + 1, body: parsed, waitedMs: timeoutMs - (deadline - Date.now()) }
        last = `${parsed.status}, but ${wrong.join('; ')}`
      } else last = `${res.status} ${parsed?.notes?.length ? parsed.notes.join('; ') : body.slice(0, 300)}`
    } catch (e) {
      last = e.cause?.code ?? e.message
    }
    if (Date.now() >= deadline) return { ok: false, attempts: i + 1, last }
    await sleep(3000)
  }
}

/** An MCP client's first call, with no credential: `initialize`, which /mcp answers with its challenge. */
const MCP_INITIALIZE = {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'viz-deploy-smoke', version: '1' } } }),
}

/** What is wrong with the headers that tell a caller of an alias where the path has moved (D75 point 2), or null. */
function successorProblem(res, base, path) {
  const deprecation = res.headers.get('Deprecation')
  const link = res.headers.get('Link') ?? ''
  return /^@\d+$/.test(deprecation ?? '') && link.includes(`<${base}${path}>; rel="successor-version"`) ? null : `lacks Deprecation (${deprecation}) or the successor Link (${link})`
}

/**
 * /mcp as a protected resource of `host` (D102), asked as an MCP client discovers it (RFC 9728 §5.1 and §3): the
 * unauthenticated call, the metadata its challenge must name, and the root form of the metadata (D103). A client given
 * https://<host>/mcp drops metadata that names another resource (§3.3), so a redirect to the canonical host, or metadata that
 * names it, ends its sign-in; `base` is the one authorization server either way. Returns the problems found.
 */
async function mcpProblems(host, base, f, ua) {
  const problems = []
  const own = host === new URL(base).host ? base : `https://${host}`
  const PATH = '/.well-known/oauth-protected-resource/mcp'
  const ROOT = '/.well-known/oauth-protected-resource'
  const ask = async (path, init, check) => {
    const what = `${host}: ${init.method ?? 'GET'} ${path}`
    try {
      const r = await f(`${own}${path}`, { ...init, headers: { ...ua, ...init.headers }, redirect: 'manual' })
      const text = await r.text()
      if (r.status >= 300 && r.status < 400) return void problems.push(`${what} was redirected (${r.status} to ${r.headers.get('Location')}); an MCP client given ${own}/mcp must be served there`)
      let json = null
      try {
        json = JSON.parse(text)
      } catch {}
      for (const p of check(r, json)) problems.push(`${what} ${p}`)
      const moved = own === base ? null : successorProblem(r, base, path)
      if (moved) problems.push(`${what} ${moved}`)
    } catch (e) {
      problems.push(`${what}: ${e.cause?.code ?? e.message}`)
    }
  }
  await ask('/mcp', MCP_INITIALIZE, (r) => {
    const challenge = r.headers.get('WWW-Authenticate') ?? ''
    if (r.status !== 401) return [`without a credential answered ${r.status}, not 401`]
    return /^Bearer /.test(challenge) && challenge.includes(`resource_metadata="${own}${PATH}"`) && /scope="[^"]+"/.test(challenge) ? [] : [`answered a challenge that does not name ${own}${PATH} and the scopes (WWW-Authenticate ${JSON.stringify(challenge)})`]
  })
  await ask(PATH, {}, (r, json) => {
    if (r.status !== 200 || json === null) return [`answered ${r.status}${json === null ? ', not JSON' : ''}`]
    const out = []
    if (json.resource !== `${own}/mcp`) out.push(`names the resource ${JSON.stringify(json.resource)}, not ${own}/mcp`)
    if (JSON.stringify(json.authorization_servers) !== JSON.stringify([base])) out.push(`names the authorization servers ${JSON.stringify(json.authorization_servers)}, not ${base} alone: OAuth must have one issuer`)
    return out
  })
  await ask(ROOT, {}, (r, json) => (r.status === 404 && json?.resource_metadata === `${own}${PATH}` ? [] : [`answered ${r.status}, resource_metadata ${JSON.stringify(json?.resource_metadata ?? null)}, not 404 naming ${own}${PATH}`]))
  return problems
}

/**
 * D75's hosts, once: `{ ok, problems }`. `base` is the canonical origin; `aliases` the hostnames
 * kept for the transition. Unauthenticated requests only (a 401 from ingest is the data path served).
 */
export async function checkHostsOnce(base, aliases, f = fetch, { app = null } = {}) {
  const problems = []
  const ua = { 'User-Agent': 'viz-deploy-smoke/1' }
  const canonical = new URL(base).host
  try {
    const meta = await f(`${base}/.well-known/oauth-authorization-server`, { headers: ua, redirect: 'manual' })
    const body = await meta.text()
    let issuer = null
    try {
      issuer = JSON.parse(body).issuer ?? null
    } catch {}
    if (meta.status !== 200 || issuer !== base) problems.push(`${canonical}: OAuth metadata ${meta.status}, issuer ${JSON.stringify(issuer)}, not ${base}`)
  } catch (e) {
    problems.push(`${canonical}: OAuth metadata: ${e.cause?.code ?? e.message}`)
  }
  for (const host of [canonical, ...aliases]) problems.push(...(await mcpProblems(host, base, f, ua)))
  for (const host of aliases) {
    try {
      const w = await f(`https://${host}/api/v1/write`, { method: 'POST', headers: { ...ua, 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'snappy' }, body: new Uint8Array(0), redirect: 'manual' })
      await w.body?.cancel()
      const moved = successorProblem(w, base, '/api/v1/write')
      if (w.status >= 300 && w.status < 400) problems.push(`${host}: POST /api/v1/write was redirected (${w.status} to ${w.headers.get('Location')}); data senders must be served there`)
      else if (w.headers.get('x-viz-route') !== 'ingest') problems.push(`${host}: POST /api/v1/write answered ${w.status} without x-viz-route ingest`)
      else if (moved) problems.push(`${host}: POST /api/v1/write ${moved}`)
    } catch (e) {
      problems.push(`${host}: POST /api/v1/write: ${e.cause?.code ?? e.message}`)
    }
    try {
      const path = '/.well-known/oauth-authorization-server'
      const r = await f(`https://${host}${path}`, { headers: ua, redirect: 'manual' })
      await r.body?.cancel()
      if (r.status !== 308 || r.headers.get('Location') !== `${base}${path}`) problems.push(`${host}: GET ${path} answered ${r.status}${r.headers.get('Location') ? ` to ${r.headers.get('Location')}` : ''}, not 308 to ${base}${path}: OAuth must have one issuer`)
    } catch (e) {
      problems.push(`${host}: OAuth metadata: ${e.cause?.code ?? e.message}`)
    }
    // The web app is served on the domain only (D75 with D74): on an alias each document, and a
    // hashed asset the version does not hold (which reaches the Worker), is a 308 to the domain,
    // never the page and never a 404 kept for a year. An asset the version holds is answered by
    // Cloudflare's asset layer before the Worker runs, on every hostname, and is not asked here
    // (deploy/README.md, "The app on vis.bitcru.sh").
    if (app) {
      const paths = [...app.serve.documents, `${app.serve.assetsPrefix}viz-smoke-missing-00000000.js`]
      for (const path of paths) {
        try {
          const r = await f(`https://${host}${path}`, { headers: { ...ua, Accept: 'text/html,*/*;q=0.8' }, redirect: 'manual' })
          await r.body?.cancel()
          if (r.status !== 308 || r.headers.get('Location') !== `${base}${path}`) problems.push(`${host}: GET ${path} answered ${r.status}${r.headers.get('Location') ? ` to ${r.headers.get('Location')}` : ''}, not 308 to ${base}${path}: the web app is served on ${new URL(base).host} only`)
          else if (/immutable|max-age=[1-9]/.test(r.headers.get('cache-control') ?? '')) problems.push(`${host}: GET ${path}: the 308 may be kept (Cache-Control ${r.headers.get('cache-control')}); it must outlive no rollback`)
        } catch (e) {
          problems.push(`${host}: GET ${path}: ${e.cause?.code ?? e.message}`)
        }
      }
    }
  }
  return { ok: problems.length === 0, problems }
}

/** checkHostsOnce until it passes or `timeoutMs` is spent. */
export async function checkHosts(base, aliases, timeoutMs, f = fetch, pauseMs = 3000, opts = {}) {
  const deadline = Date.now() + timeoutMs
  for (let i = 1; ; i++) {
    const r = await checkHostsOnce(base, aliases, f, opts)
    if (r.ok || Date.now() > deadline) return { ...r, attempts: i }
    await sleep(pauseMs)
  }
}

/**
 * The web app as the release's manifest says it is served (`app`: the manifest's summary of the
 * build, with app/serve.json's rules), asked through `base`. Returns `{ ok, problems, checked }`.
 */
export async function checkApp(base, app, { fetchImpl = fetch } = {}) {
  const problems = []
  const serve = app.serve
  let checked = 0
  const ask = async (path, init = {}) => {
    const res = await fetchImpl(`${base}${path}`, { redirect: 'manual', ...init, headers: { 'User-Agent': 'viz-deploy-smoke/1', ...(init.headers ?? {}) } })
    return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) }
  }
  const expectHeaders = (what, r, want) => {
    for (const [name, value] of Object.entries(want)) if (r.headers.get(name) !== value) problems.push(`${what}: ${name} is ${JSON.stringify(r.headers.get(name))}, not ${JSON.stringify(value)}`)
  }
  const isJson404 = (r) => r.status === 404 && /^application\/json/.test(r.headers.get('content-type') ?? '') && !/<!doctype/i.test(r.body.toString()) && !/immutable|max-age=[1-9]/.test(r.headers.get('cache-control') ?? '')
  try {
    let document = null
    for (const path of serve.documents) {
      const r = await ask(path)
      checked++
      if (r.status !== 200) {
        problems.push(`GET ${path}: ${r.status}, not the document`)
        continue
      }
      expectHeaders(`GET ${path}`, r, documentHeaders(serve, path))
      // A document a web page may open in a window and wait for (D107): the policy must be absent there, not merely different.
      if ((serve.keepsOpener ?? []).includes(path) && r.headers.get('cross-origin-opener-policy') !== null) problems.push(`GET ${path}: it carries Cross-Origin-Opener-Policy, which cuts off the page that opened it (app/serve.json "keepsOpener")`)
      if (createHash('sha256').update(r.body).digest('hex') !== app.document.sha256) problems.push(`GET ${path}: the body is not the document of build ${app.build.slice(0, 12)} (another version answered, or something between here and the Worker rewrote the page)`)
      else document = r.body.toString()
    }
    const refs = document === null ? [] : [...new Set([...document.matchAll(/\b(?:src|href)="([^"]*)"/g)].map((m) => m[1]))]
    if (document !== null && !refs.some((p) => p.startsWith(serve.assetsPrefix))) problems.push(`the document asks for nothing under ${serve.assetsPrefix}`)
    for (const path of refs) {
      const isAsset = path.startsWith(serve.assetsPrefix)
      // The document also links to paths the gateway answers itself (app/serve.json "links", D98), by the same roots the gateway
      // routes by: the API's (gateway/src/api-roots.json) and the public site's (contracts/site.json). An API path such as /mcp is
      // not a file to GET (the MCP endpoint answers GET 405; checkDocs asks it as a client does). A site path is a page or file of
      // the docs, with the site's own headers: it must answer 200, and not with the app's document (the gateway's site routes come
      // before the app). A file of the build is never under either root (readServe refuses it), so this decides nothing for one.
      // The site comes first: an exact site path may lie under an API root (/.well-known/api-catalog under /.well-known/,
      // /mcp/server-card under /mcp) while the API routes it nowhere (contracts/site.json), and it is the site's to answer.
      if (!isAsset && underSiteRoot(path)) {
        const r = await ask(path)
        checked++
        if (r.status !== 200) problems.push(`GET ${path}: ${r.status}; the document links to it, and the gateway serves it as part of the public site`)
        else if (createHash('sha256').update(r.body).digest('hex') === app.document.sha256) problems.push(`GET ${path}: the app's document answered; the document links to it as a page of the public site, which the gateway answers before the app`)
        continue
      }
      if (!isAsset && underApiRoot(path)) continue
      const r = await ask(path)
      checked++
      if (r.status !== 200) {
        problems.push(`GET ${path}: ${r.status}; the document asks for it`)
        continue
      }
      expectHeaders(`GET ${path}`, r, { ...(isAsset ? serve.headers.asset : serve.headers.file), 'Content-Type': serve.contentTypes[extname(path)] })
      const post = await ask(path, { method: 'POST', body: 'x' })
      if (post.status === 200) problems.push(`POST ${path}: 200; only GET and HEAD are served`)
    }
    // Every file of the version, byte for byte: what the release hashed before the upload is what
    // Cloudflare serves after it (nothing changed the directory in between, and nothing between here
    // and the asset layer rewrites a script). The kept files of earlier builds too.
    const hashes = [...Object.entries(app.fileHashes ?? {}), ...(app.kept ?? []).filter((k) => k.sha256).map((k) => [k.path, k.sha256])]
    if (app.fileHashes === undefined) problems.push('the manifest names no file hashes for the web app (configured by an older deploy/configure.mjs): the files\' bytes cannot be compared')
    for (const [path, want] of hashes) {
      const r = await ask(path)
      checked++
      if (r.status !== 200) {
        problems.push(`GET ${path}: ${r.status}; it is a file of this version`)
        continue
      }
      if (!refs.includes(path)) expectHeaders(`GET ${path}`, r, { ...(path.startsWith(serve.assetsPrefix) ? serve.headers.asset : serve.headers.file), 'Content-Type': serve.contentTypes[extname(path)] })
      if (createHash('sha256').update(r.body).digest('hex') !== want) problems.push(`GET ${path}: the body is not the file the release staged (its SHA-256 differs: the directory changed before the upload, another version answered, or something between here and Cloudflare rewrote it)`)
    }
    // (Paths with dot segments are not asked here: this client's URL parser removes them before
    // sending. test/app-serve.test.mjs sends them raw to a local workerd.)
    const never = [
      [`${serve.assetsPrefix}viz-smoke-missing-00000000.js`, 'a hashed asset this version does not hold'],
      ['/index.html', 'index.html itself'],
      ['/api/v1/viz-smoke-unknown', 'an unknown API path'],
      [`${serve.documents.find((d) => d !== '/') ?? '/viz-smoke'}/`, 'a document path with a trailing slash'],
    ]
    for (const [path, what] of never) {
      const r = await ask(path, { headers: { Accept: 'text/html,*/*;q=0.8', 'Sec-Fetch-Mode': 'navigate' } })
      checked++
      if (!isJson404(r)) {
        problems.push(`GET ${path} (${what}): ${r.status} ${r.headers.get('content-type')}, cache-control ${JSON.stringify(r.headers.get('cache-control'))}; it must be the gateway's JSON 404, never a page, never kept`)
      }
    }
    const post = await ask(serve.documents[0], { method: 'POST', body: 'x' })
    checked++
    if (!isJson404(post)) problems.push(`POST ${serve.documents[0]}: ${post.status}; only GET and HEAD are the app's`)
  } catch (e) {
    problems.push(`no answer: ${e.cause?.code ?? e.message}`)
  }
  return { ok: problems.length === 0, problems, checked }
}

/** Step 5: the public docs and the discovery files (D98), as an agent with no key finds them. */
export async function checkDocs(base, { fetchImpl = fetch } = {}) {
  const problems = []
  let checked = 0
  const ask = async (path, init = {}) => {
    checked++
    // Never follows a redirect: a docs path that moved is a failure here, not a page somewhere else.
    const res = await fetchImpl(`${base}${path}`, { ...init, redirect: 'manual', headers: { 'User-Agent': 'viz-deploy-smoke/1', ...(init.headers ?? {}) } })
    return { status: res.status, headers: res.headers, text: await res.text() }
  }
  const want = (what, r, status, type) => {
    if (r.status !== status) problems.push(`${what}: ${r.status}, not ${status}`)
    else if (type && !(r.headers.get('content-type') ?? '').startsWith(type)) problems.push(`${what}: Content-Type ${JSON.stringify(r.headers.get('content-type'))}, not ${type}`)
    return r.status === status
  }
  try {
    const page = await ask('/docs', { headers: { Accept: 'text/html' } })
    if (want('GET /docs', page, 200, 'text/html')) {
      if (!/<h1[^>]*>/.test(page.text)) problems.push('GET /docs: no heading in the page')
      const link = page.headers.get('link') ?? ''
      for (const rel of ['alternate', 'describedby', 'service-desc', 'api-catalog']) if (!link.includes(`rel="${rel}"`)) problems.push(`GET /docs: the Link header has no rel="${rel}"`)
      if (!/frame-ancestors 'none'/.test(page.headers.get('content-security-policy') ?? '')) problems.push('GET /docs: no Content-Security-Policy with frame-ancestors \'none\'')
    }
    const twin = await ask('/docs.md')
    if (want('GET /docs.md', twin, 200, 'text/markdown') && !twin.text.startsWith('# ')) problems.push('GET /docs.md: not Markdown with a title')
    const root = await ask('/', { headers: { Accept: 'text/markdown' } })
    if (want('GET / (Accept: text/markdown)', root, 200, 'text/markdown') && !/\bAccept\b/i.test(root.headers.get('vary') ?? '')) problems.push('GET / (Accept: text/markdown): no Vary: Accept, so a cache may give a browser the Markdown')
    const llms = await ask('/llms.txt')
    if (want('GET /llms.txt', llms, 200, 'text/markdown')) {
      if (!llms.text.startsWith('# viz')) problems.push('GET /llms.txt: does not start with "# viz"')
      if (!/\/mcp\b/.test(llms.text.split('\n## ')[0])) problems.push('GET /llms.txt: its summary does not name the MCP endpoint')
    }
    const openapi = await ask('/openapi.json')
    if (want('GET /openapi.json', openapi, 200, 'application/json')) {
      try {
        const doc = JSON.parse(openapi.text)
        if (!String(doc.openapi).startsWith('3.1')) problems.push(`GET /openapi.json: openapi is ${JSON.stringify(doc.openapi)}, not 3.1`)
        if (!doc.paths?.['/mcp']) problems.push('GET /openapi.json: no /mcp')
      } catch {
        problems.push('GET /openapi.json: not JSON')
      }
    }
    // The MCP endpoint without a credential: the challenge an agent follows to sign in (mcp/; this only reads it).
    const mcp = await ask('/mcp', MCP_INITIALIZE)
    if (want('POST /mcp without a credential', mcp, 401)) {
      const challenge = mcp.headers.get('www-authenticate') ?? ''
      if (!/^Bearer /.test(challenge) || !/resource_metadata="[^"]+\/\.well-known\/oauth-protected-resource\/mcp"/.test(challenge) || !/scope="[^"]+"/.test(challenge)) problems.push(`POST /mcp without a credential: WWW-Authenticate ${JSON.stringify(challenge)} does not name the resource metadata and the scopes`)
    }
    // What a browser gets when an agent opens the sign-in there (D107): a page of viz-control whose one script opens the approval page, a
    // document of the app. Its policy allows that script by its hash, compared here as a browser does: rewritten on the way (a
    // zone feature), it would not run, and nobody could approve anything.
    const what = 'GET /oauth/authorize (Accept: text/html)'
    const door = await ask('/oauth/authorize', { headers: { Accept: 'text/html' } })
    if (want(what, door, 200, 'text/html')) {
      const script = /<script>([^<]*)<\/script>/.exec(door.text)?.[1] ?? ''
      const hash = createHash('sha256').update(script).digest('base64')
      if (!script.includes(`location.replace('${APPROVAL_PAGE}'+location.search)`)) problems.push(`${what}: no script that opens ${APPROVAL_PAGE}`)
      else if (!(door.headers.get('content-security-policy') ?? '').includes(`script-src 'sha256-${hash}'`)) problems.push(`${what}: its policy does not allow its script, so a browser stays there`)
    }
  } catch (e) {
    problems.push(`no answer: ${e.cause?.code ?? e.message}`)
  }
  return { ok: problems.length === 0, problems, checked }
}

/** The manifest's web app (the build its app Worker was configured with), or why there is none to check. */
export function manifestApp(manifest) {
  const w = (manifest.workers ?? []).find((x) => x.app)
  if (!w) return { app: null, why: 'no Worker of this manifest serves the web app' }
  if (w.app.withoutApp) return { app: null, why: `${w.name} was configured --without-app` }
  if (typeof w.app.build !== 'string') return { app: null, why: `the manifest holds no app build (${w.app.why ?? 'configured --ids-optional'})` }
  return { app: w.app }
}

/** What a rollback put back (generated/<target>/rollback.json): what the gateway must serve, and each Worker behind it. */
export function restoredReleases(record, manifest) {
  const role = new Map(manifest.workers.map((w) => [w.name, w.canonical.replace(/^viz-/, '')]))
  return { gateway: record.answers ?? undefined, backends: Object.fromEntries(record.workers.filter((w) => role.has(w.name)).map((w) => [role.get(w.name), w.release ?? null])) }
}

/** Which of logs and traces viz-ingest was configured to take, from its generated config; both when there is none to read. */
function signalsTaken(stage) {
  try {
    const on = String(readJsonc(join(GENERATED_DIR, targetName(stage), 'viz-ingest.jsonc')).vars?.INGEST_SIGNALS ?? '').split(',').map((x) => x.trim())
    return { logs: on.includes('logs'), traces: on.includes('traces') }
  } catch {
    return { logs: true, traces: true }
  }
}

/** What nobody checked where there is no key, and how to have it checked: for the log, the annotation and the summary. */
export const NOT_CHECKED = `nothing was written or read, so nobody knows whether this viz stores and answers: ${Object.keys(WITHIN_MS).join(', ')} were not checked`
export const SET_THE_KEY = 'To have it checked, give the smoke test a key with the scopes write, read and monitors:read: as the secret SMOKE_KEY of the GitHub environment "production", or in the variable SMOKE_KEY of the shell (deploy/README.md, "The key of the smoke test")'

/** What `before` found, in generated/<target>/. */
const BEFORE = 'smoke-before.json'
/** Exit code of a smoke test that failed only in checks of the data that had failed before the deploy. */
export const EXIT_AS_BEFORE = 4

/**
 * Asked by deploy.sh before anything is uploaded: does the key work, and which checks of the data fail already. A key that does
 * not work, then or after the deploy (`dataStep`), is treated as none, and a check that fails already is no reason to put the
 * release that serves now back: it fails it too, and may be what this one repairs. Everything has the time it has after the deploy, so that slow is not
 * taken for broken. Returns the record it writes for `--compare-before`, or null without a key.
 */
export async function before({ stage, url, key = process.env.SMOKE_KEY, check = checkData, tick }) {
  const file = join(GENERATED_DIR, targetName(stage), BEFORE)
  rmSync(file, { force: true })
  if (!key) {
    log('smoke: SMOKE_KEY is not set, so nothing was asked of the viz that serves now')
    return null
  }
  const base = url ?? (await publicUrl(stage))
  const known = await askKey({ base, key, tick })
  const asked = known.state === 'works' || known.state === 'unknown'
  // What serves may be from before logs or traces, whatever the next release takes.
  const checks = asked ? (await check({ base, key, mayBeOff: { logs: true, traces: true } })).checks : []
  const failed = checks.filter((c) => c.ok === false)
  const says = known.state === 'refused' ? `${known.why}: the smoke test asks again after the deploy, and goes on as without a key if it is still refused`
    : known.state === 'absent' ? known.why
      : failed.length ? `FAILED ALREADY: ${failed.map((c) => c.name).join(', ')}` : 'the data is written, stored and read'
  const record = { v: 1, at: new Date().toISOString(), key: known, says, checks: checks.map(({ name, ok, said }) => ({ name, ok, said })) }
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, JSON.stringify(record, null, 2) + '\n')
  log(`smoke: before the deploy, ${base}: ${says}`)
  for (const c of failed) log(`  ${c.name.padEnd(8)} FAILED      ${c.said}`)
  return record
}

/** The record of `before`, or null when there is none to compare with. */
function readBefore(stage) {
  try {
    return readJson(join(GENERATED_DIR, targetName(stage), BEFORE))
  } catch {
    return null
  }
}

/**
 * Step 2 (lib/checks.mjs) with the key in SMOKE_KEY. Returns `checkData`'s answer; or `{ why }` when nothing was checked, with
 * `keyRefused` when that is because the key was refused before the deploy and still is. What served then may have been the reason,
 * and not the key, so it is asked again.
 */
async function dataStep({ base, stage, afterRollback, key, check, earlier }) {
  if (!key) return { why: 'SMOKE_KEY is not set' }
  if (earlier?.key?.state === 'refused') {
    const now = await askKey({ base, key, when: `after the ${afterRollback ? 'rollback' : 'deploy'} too` })
    if (now.state === 'refused') return { why: now.why, keyRefused: true }
  }
  const taken = signalsTaken(stage)
  return check({ base, key, mayBeOff: { logs: afterRollback || !taken.logs, traces: afterRollback || !taken.traces } })
}

export async function smoke({ stage, url, healthTimeoutMs = 180_000, expectRelease, afterRollback = false, hosts: checkTheHosts = !afterRollback, appTimeoutMs = 60_000, checkWebApp = !afterRollback, checkTheDocs = !afterRollback, key = process.env.SMOKE_KEY, check = checkData, earlier = null, fetchImpl = fetch }) {
  const base = url ?? (await publicUrl(stage))
  const restored = afterRollback ? restoredReleases(readJson(join(GENERATED_DIR, targetName(stage), 'rollback.json')), loadManifest(stage)) : null
  const expected = restored ? restored.gateway : expectRelease
  log(`smoke: ${base}${expected ? ` (expecting release ${expected}${restored ? ', which a rollback put back' : ''})` : ''}`)
  const h = await waitHealthy(base, healthTimeoutMs, expected, restored ? restored.backends : expectRelease)
  if (!h.ok) {
    log(`smoke: /healthz did not report healthy within ${healthTimeoutMs / 1000} s (last: ${h.last})`)
    return { ok: false, health: h }
  }
  log(`smoke: /healthz ${h.body.status} after ${h.attempts} attempt(s) (release ${h.body.release}; ${Object.entries(h.body.backends).map(([k, v]) => `${k} ${v.status} ${v.ms} ms`).join(', ')})`)
  for (const note of h.body.notes ?? []) log(`smoke: /healthz notes: ${note}`)
  // Step 2 runs beside the others: it waits for a flush and a rule, and they wait for nothing it does.
  const checking = dataStep({ base, stage, afterRollback, key, check, earlier }).catch((e) => ({ ok: false, checks: [{ name: 'data', ok: false, said: `the check itself broke: ${e.message}`, ms: 0 }] }))
  // The web app (D74), where this release serves one.
  const { app, why } = checkWebApp ? manifestApp(loadManifest(stage)) : { app: null, why: afterRollback ? 'what serves is not the release of this manifest' : 'not asked (--no-app)' }
  // The hostnames (D75), production only. A failure here does not stop the checks after it: each is reported (m-8).
  let hosts = 'skipped'
  if (!stage && !url && checkTheHosts) {
    const m = loadManifest(stage)
    hosts = await checkHosts(base, m.domainAliases ?? [], healthTimeoutMs, fetch, 3000, { app })
    if (!hosts.ok) log(`smoke: FAILED on the hosts (D75) after ${hosts.attempts} attempt(s):\n  - ${hosts.problems.join('\n  - ')}`)
    else log(`smoke: hosts: ${new URL(base).host} is the issuer; ${(m.domainAliases ?? []).map((a) => `${a} serves the data path (deprecated) and 308s OAuth${app ? ' and the web app' : ''} to ${new URL(base).host}`).join('; ') || 'no aliases'}`)
  }
  const hostsOk = hosts === 'skipped' || hosts.ok
  // Another location may still run the previous version for some seconds after the one that
  // answered /healthz: the app is asked again until it passes.
  let web = 'skipped'
  if (!app) log(`smoke: the web app was not checked: ${why}`)
  else {
    const deadline = Date.now() + appTimeoutMs
    for (;;) {
      web = await checkApp(base, app)
      if (web.ok || Date.now() > deadline) break
      await sleep(3000)
    }
    if (!web.ok) {
      log(`smoke: FAILED at the web app (build ${app.build.slice(0, 12)}), ${web.problems.length} problem(s) after ${appTimeoutMs / 1000} s:`)
      for (const p of web.problems.slice(0, 20)) log(`  - ${p}`)
    } else log(`smoke: the web app (build ${app.build.slice(0, 12)}) is served as app/serve.json says: ${web.checked} requests, every file with the bytes the release staged`)
    // Only a browser can tell a page that draws from one that throws first. The build was opened in one before it was staged, and is served byte for byte.
    log(`smoke: ${app.draws?.ok ? '' : 'WARNING: '}${drawnWords(app.draws)}`)
  }
  // The docs (D98), retried like the app: another location may still run the previous gateway.
  let docs = 'skipped'
  if (!checkTheDocs) log(`smoke: the docs were not checked (${afterRollback ? 'the release put back may be from before them' : '--no-docs'})`)
  else {
    const deadline = Date.now() + appTimeoutMs
    for (;;) {
      docs = await checkDocs(base, { fetchImpl })
      if (docs.ok || Date.now() > deadline) break
      await sleep(3000)
    }
    if (!docs.ok) {
      log(`smoke: FAILED at the docs, ${docs.problems.length} problem(s):`)
      for (const p of docs.problems.slice(0, 20)) log(`  - ${p}`)
    } else log(`smoke: the docs, /llms.txt, /openapi.json, the MCP challenge and the way to the approval page answer as D98 and D107 say: ${docs.checked} requests`)
  }
  const docsOk = docs === 'skipped' || docs.ok
  // Step 2's result is reported whatever the others found: a broken page must not hide whether writes and reads work, least of
  // all after a release that cannot be rolled back (review of D74, m-8).
  const webOk = web === 'skipped' || web.ok
  const step2 = await checking
  // `already`: what this check said before the deploy, when it had failed then.
  const already = new Map((earlier?.checks ?? []).filter((c) => c.ok === false).map((c) => [c.name, c.said]))
  const data = step2.checks ? { ...step2, checks: step2.checks.map((c) => (c.ok === false && already.has(c.name) ? { ...c, already: already.get(c.name) } : c)) } : 'skipped'
  if (data === 'skipped') {
    log(`smoke: WARNING: ${step2.why}: ${NOT_CHECKED}. ${SET_THE_KEY}`)
    if (process.env.GITHUB_ACTIONS) log(`::warning title=Data not checked::${step2.why}: ${NOT_CHECKED}. ${SET_THE_KEY}`)
  } else {
    log('smoke: the data, with the key in SMOKE_KEY:')
    for (const c of data.checks) log(`  ${c.name.padEnd(8)} ${c.ok === true ? 'ok         ' : c.ok === false ? 'FAILED     ' : 'not checked'} ${c.said}${c.already ? ` (it had failed before the deploy: ${c.already})` : ''}`)
  }
  const dataOk = data === 'skipped' || data.ok
  if (!webOk) {
    log(`smoke: the web app FAILED; the data path ${data === 'skipped' ? 'was not checked (see above)' : data.ok ? 'PASSED (writes and reads work)' : 'FAILED too'}.`)
    log('  If the release cannot be rolled back as a whole (forward-only), viz-gateway alone can go back: release.mjs rollback --record <previous.json> --only viz-gateway, or the workflow\'s rollback_only.')
    log('  What that costs: the gateway of the previous release comes back WHOLE, not only without this page. Every route the gateway gained since that version answers 404 again (after the first release over the 2026-11-19 production: no web app at all, and routes such as /api/echo), while the backends stay on the new release. Read deploy/README.md, "Rolling viz-gateway back alone", before choosing between that and a fix forward.')
  }
  const asBefore = hostsOk && webOk && docsOk && !dataOk && data.checks.every((c) => c.ok !== false || c.already)
  if (asBefore) log('smoke: FAILED, and only in what had failed before the deploy')
  return { ok: hostsOk && webOk && docsOk && dataOk, asBefore, health: h, hosts, web: web === 'skipped' ? web : { ...web, draws: app.draws ?? null }, docs, data, ...(data === 'skipped' ? { dataWhy: step2.why, keyRefused: step2.keyRefused === true } : {}) }
}

/** Which checks of the data were made, in words for a deploy's summary. */
export function dataWords(result) {
  if (!result.data || result.data === 'skipped') return result.dataWhy ? `WARNING, DATA NOT CHECKED: ${result.dataWhy}: ${NOT_CHECKED}. ${SET_THE_KEY}` : 'WARNING, DATA NOT CHECKED: the smoke test ended before that'
  const names = (is) => (result.data.checks ?? []).filter(is).map((c) => c.name).join(', ')
  return [
    ['data checked: ', (c) => c.ok === true],
    ['FAILED: ', (c) => c.ok === false && !c.already],
    ['FAILED, as before the deploy: ', (c) => c.ok === false && c.already],
    ['not checked: ', (c) => c.ok === null],
  ].flatMap(([word, is]) => (names(is) ? [word + names(is)] : [])).join('; ')
}

/** What a smoke test found, for deploy.sh's summary, for the last good release, and for the record of a stage that went before production (no key, no response body). */
export function writeSmokeRecord(stage, result, { release = null, base = null, at = new Date().toISOString() } = {}) {
  const dir = join(GENERATED_DIR, targetName(stage))
  mkdirSync(dir, { recursive: true })
  const web = result.web && result.web !== 'skipped' ? { ok: result.web.ok, checked: result.web.checked, problems: result.web.problems.slice(0, 20), draws: result.web.draws ?? null } : 'skipped'
  const data = result.data && result.data !== 'skipped' ? { ok: result.data.ok, samples: result.data.samples ?? null, checks: (result.data.checks ?? []).map(({ name, ok, said, ms, already }) => ({ name, ok, said, ms, ...(already ? { already } : {}) })) } : (result.data ?? null)
  const hosts = result.hosts && result.hosts !== 'skipped' ? { ok: result.hosts.ok, problems: result.hosts.problems.slice(0, 20) } : 'skipped'
  const docs = result.docs && result.docs !== 'skipped' ? { ok: result.docs.ok, checked: result.docs.checked, problems: result.docs.problems.slice(0, 20) } : 'skipped'
  const record = { v: 1, at, target: targetName(stage), release: result.health?.body?.release ?? release, expected: release, base, ok: result.ok === true, healthy: result.health?.ok === true, hosts, web, docs, data, ...(result.dataWhy ? { dataWhy: result.dataWhy } : {}), ...(result.keyRefused ? { keyRefused: true } : {}), says: dataWords(result) }
  const file = join(dir, 'smoke.json')
  writeFileSync(file, JSON.stringify(record, null, 2) + '\n')
  return { file, record }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = parseArgs(process.argv.slice(2), { flags: ['no-hosts', 'no-app', 'no-docs', 'after-rollback', 'compare-before'], options: ['stage', 'url', 'health-timeout', 'expect-release'] })
    checkStage(args.stage)
    if (args._[0] === 'before') {
      await before({ stage: args.stage, url: args.url })
      process.exit(0)
    }
    const back = args['after-rollback'] === true
    if (back && args['expect-release']) throw new Error('--after-rollback expects what rollback.json says was put back; leave --expect-release out')
    const r = await smoke({ stage: args.stage, url: args.url, healthTimeoutMs: Number(args['health-timeout'] ?? 180) * 1000, expectRelease: args['expect-release'], afterRollback: back, hosts: !args['no-hosts'] && !back, checkWebApp: !args['no-app'] && !back, checkTheDocs: !args['no-docs'] && !back, earlier: args['compare-before'] ? readBefore(args.stage) : null })
    // Not after a rollback, or without the app: that run says nothing of the manifest's release as a whole.
    if (!args['no-app'] && !back) writeSmokeRecord(args.stage, r, { release: args['expect-release'] ?? null, base: args.url ?? null })
    process.exit(r.ok ? 0 : r.asBefore ? EXIT_AS_BEFORE : 1)
  } catch (e) {
    log(`smoke: ${e.message}`)
    process.exit(1)
  }
}
