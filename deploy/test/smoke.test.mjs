// node --test deploy/test/: smoke.mjs: its D75 host checks and its checks of the docs, against a stub fetch; where it gets a key, what
// it expects after a deploy and after a rollback, and what it says when nobody checked the data, against a small viz in this process
// (fake-viz.mjs). Nothing outside this process is reached.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

// Before smoke.mjs loads: generated/ is this test's own (a production manifest is written there below).
const tmp = mkdtempSync(join(tmpdir(), 'viz-smoke-'))
process.env.VIZ_GENERATED_DIR = join(tmp, 'generated')
after(() => rmSync(tmp, { recursive: true, force: true }))
const { EXIT_AS_BEFORE, before, checkHosts, checkHostsOnce, keyForChecks, restoredReleases, smoke, wrongReleases, writeSmokeRecord } = await import('../smoke.mjs')
const { checkData } = await import('../lib/checks.mjs')
const { fakeViz } = await import('./fake-viz.mjs')

const VIZ = 'https://viz.bitcru.sh'
const VIS = 'https://vis.bitcru.sh'
const META = '/.well-known/oauth-authorization-server'
const PRM = '/.well-known/oauth-protected-resource/mcp'
const PRM_ROOT = '/.well-known/oauth-protected-resource'

/** The headers an alias adds to what it serves itself (D75 point 2). */
const moved = (path) => ({ Deprecation: '@1795824000', Link: `<${VIZ}${path}>; rel="successor-version"` })
/** /mcp and its metadata as viz-mcp answers them for the host it is reached on (D102, D103; mcp/src/oauth.ts). */
const mcpSite = (host, extra = () => ({})) => ({
  [`POST ${host}/mcp`]: () => Response.json({ error: 'unauthorized' }, { status: 401, headers: { 'WWW-Authenticate': `Bearer realm="viz", resource_metadata="${host}${PRM}", scope="read dashboards:read monitors:read"`, ...extra('/mcp') } }),
  [`GET ${host}${PRM}`]: () => Response.json({ resource: `${host}/mcp`, authorization_servers: [VIZ], scopes_supported: ['read'] }, { headers: extra(PRM) }),
  [`GET ${host}${PRM_ROOT}`]: () => Response.json({ error: 'not_found', resource_metadata: `${host}${PRM}` }, { status: 404, headers: extra(PRM_ROOT) }),
})

/** A production as D75 and D102 want it, with `over` replacing the answer for `METHOD url`. */
const site = (over = {}) => async (url, init = {}) => {
  const key = `${init.method ?? 'GET'} ${url}`
  assert.equal(init.redirect, 'manual', `${key} must not follow redirects`)
  if (over[key]) return over[key]()
  const mcp = { ...mcpSite(VIZ), ...mcpSite(VIS, moved) }[key]
  if (mcp) return mcp()
  if (key === `GET ${VIZ}${META}`) return Response.json({ issuer: VIZ })
  if (key === 'POST https://vis.bitcru.sh/api/v1/write') return new Response('unauthorized', { status: 401, headers: { 'x-viz-route': 'ingest', Deprecation: '@1795824000', Link: `<${VIZ}/api/v1/write>; rel="successor-version"` } })
  if (key === `GET https://vis.bitcru.sh${META}`) return new Response(null, { status: 308, headers: { Location: `${VIZ}${META}` } })
  throw new Error(`unexpected ${key}`)
}

test('passes on production as D75 wants it', async () => {
  assert.deepEqual(await checkHostsOnce(VIZ, ['vis.bitcru.sh'], site()), { ok: true, problems: [] })
})

test('fails when vis redirects the data path, serves OAuth itself, or the issuer is not viz', async () => {
  const cases = {
    'POST https://vis.bitcru.sh/api/v1/write': [() => new Response(null, { status: 308, headers: { Location: `${VIZ}/api/v1/write` } }), /was redirected \(308/],
    [`GET https://vis.bitcru.sh${META}`]: [() => Response.json({ issuer: 'https://vis.bitcru.sh' }), /answered 200, not 308/],
    [`GET ${VIZ}${META}`]: [() => Response.json({ issuer: 'https://vis.bitcru.sh' }), /issuer "https:\/\/vis\.bitcru\.sh", not https:\/\/viz\.bitcru\.sh/],
  }
  for (const [key, [answer, pattern]] of Object.entries(cases)) {
    const r = await checkHostsOnce(VIZ, ['vis.bitcru.sh'], site({ [key]: answer }))
    assert.equal(r.ok, false, key)
    assert.match(r.problems.join('\n'), pattern, key)
  }
  const noHeaders = await checkHostsOnce(VIZ, ['vis.bitcru.sh'], site({ 'POST https://vis.bitcru.sh/api/v1/write': () => new Response('x', { status: 401, headers: { 'x-viz-route': 'ingest' } }) }))
  assert.match(noHeaders.problems.join('\n'), /lacks Deprecation/)
  const wrongTarget = await checkHostsOnce(VIZ, ['vis.bitcru.sh'], site({ [`GET https://vis.bitcru.sh${META}`]: () => new Response(null, { status: 301, headers: { Location: `${VIZ}/` } }) }))
  assert.match(wrongTarget.problems.join('\n'), /answered 301 to https:\/\/viz\.bitcru\.sh\/, not 308/)
  // The right place, but 301 or 302 (a client may turn POST into GET) or 307 (temporary): not D75's 308.
  for (const status of [301, 302, 307]) {
    const r = await checkHostsOnce(VIZ, ['vis.bitcru.sh'], site({ [`GET https://vis.bitcru.sh${META}`]: () => new Response(null, { status, headers: { Location: `${VIZ}${META}` } }) }))
    assert.match(r.problems.join('\n'), new RegExp(`answered ${status} to .*, not 308`), String(status))
  }
  const down = await checkHostsOnce(VIZ, ['vis.bitcru.sh'], async () => { throw new Error('ENOTFOUND') })
  assert.equal(down.problems.length, 9)
})

test('on viz and on vis, /mcp is that host\'s own resource (D102): fails when vis redirects it, names viz\'s resource or a second issuer, or leaves out the headers of an alias', async () => {
  const redirect = (path, status = 308) => () => new Response(null, { status, headers: { Location: `${VIZ}${path}` } })
  const challenge = (metadata, scope = ', scope="read"') => () => new Response('{}', { status: 401, headers: { 'WWW-Authenticate': `Bearer realm="viz", resource_metadata="${metadata}"${scope}`, ...moved('/mcp') } })
  const prm = (body) => () => Response.json({ resource: `${VIS}/mcp`, authorization_servers: [VIZ], ...body }, { headers: moved(PRM) })
  const only = (name, value, more = {}) => () => Response.json({ resource: `${VIS}/mcp`, authorization_servers: [VIZ] }, { headers: { [name]: value, ...more } })
  const cases = [
    // as D75 had it before D102: an MCP client given https://vis.bitcru.sh/mcp could not sign in, and could not say why
    [`POST ${VIS}/mcp`, redirect('/mcp'), /vis\.bitcru\.sh: POST \/mcp was redirected \(308 to https:\/\/viz\.bitcru\.sh\/mcp\); an MCP client given https:\/\/vis\.bitcru\.sh\/mcp must be served there/],
    [`GET ${VIS}${PRM}`, redirect(PRM), /vis\.bitcru\.sh: GET \/\.well-known\/oauth-protected-resource\/mcp was redirected/],
    [`GET ${VIS}${PRM_ROOT}`, redirect(PRM_ROOT), /vis\.bitcru\.sh: GET \/\.well-known\/oauth-protected-resource was redirected/],
    // served on vis, but naming viz's resource: the same client drops it (RFC 9728 §3.3)
    [`POST ${VIS}/mcp`, challenge(`${VIZ}${PRM}`), /POST \/mcp answered a challenge that does not name https:\/\/vis\.bitcru\.sh\/\.well-known/],
    [`GET ${VIS}${PRM}`, prm({ resource: `${VIZ}/mcp` }), /names the resource "https:\/\/viz\.bitcru\.sh\/mcp", not https:\/\/vis\.bitcru\.sh\/mcp/],
    [`GET ${VIS}${PRM_ROOT}`, () => Response.json({ resource_metadata: `${VIZ}${PRM}` }, { status: 404, headers: moved(PRM_ROOT) }), /oauth-protected-resource answered 404, resource_metadata "https:\/\/viz\.bitcru\.sh/],
    // one issuer (D75 point 3): never vis, and never two
    [`GET ${VIS}${PRM}`, prm({ authorization_servers: [VIS] }), /names the authorization servers \["https:\/\/vis\.bitcru\.sh"\], not https:\/\/viz\.bitcru\.sh alone/],
    [`GET ${VIS}${PRM}`, prm({ authorization_servers: [VIZ, VIS] }), /not https:\/\/viz\.bitcru\.sh alone/],
    // no challenge to follow, no scopes, not JSON, a document at the root (D103)
    [`POST ${VIS}/mcp`, () => Response.json({}, { status: 200, headers: moved('/mcp') }), /POST \/mcp without a credential answered 200, not 401/],
    [`POST ${VIS}/mcp`, challenge(`${VIS}${PRM}`, ''), /and the scopes/],
    [`GET ${VIS}${PRM}`, () => new Response('<!doctype html>', { headers: moved(PRM) }), /answered 200, not JSON/],
    [`GET ${VIS}${PRM}`, () => Response.json({}, { status: 404, headers: moved(PRM) }), /oauth-protected-resource\/mcp answered 404/],
    [`GET ${VIS}${PRM_ROOT}`, () => Response.json({ resource: VIS }, { headers: moved(PRM_ROOT) }), /oauth-protected-resource answered 200, resource_metadata null, not 404/],
    // what tells the owner of a client to move
    [`POST ${VIS}/mcp`, mcpSite(VIS)[`POST ${VIS}/mcp`], /vis\.bitcru\.sh: POST \/mcp lacks Deprecation/],
    [`GET ${VIS}${PRM}`, mcpSite(VIS)[`GET ${VIS}${PRM}`], /oauth-protected-resource\/mcp lacks Deprecation/],
    [`GET ${VIS}${PRM_ROOT}`, mcpSite(VIS)[`GET ${VIS}${PRM_ROOT}`], /oauth-protected-resource lacks Deprecation/],
    // each of the two headers on its own, and a Link to another path
    [`GET ${VIS}${PRM}`, only('Link', moved(PRM).Link), /lacks Deprecation \(null\) or the successor Link \(<https/],
    [`GET ${VIS}${PRM}`, only('Deprecation', moved(PRM).Deprecation), /lacks Deprecation \(@\d+\) or the successor Link \(\)/],
    [`GET ${VIS}${PRM}`, only('Deprecation', moved(PRM).Deprecation, { Link: moved('/mcp').Link }), /lacks Deprecation \(@\d+\) or the successor Link \(<https:\/\/viz\.bitcru\.sh\/mcp>/],
    // the canonical host names itself
    [`POST ${VIZ}/mcp`, challenge(`${VIS}${PRM}`), /viz\.bitcru\.sh: POST \/mcp answered a challenge that does not name https:\/\/viz\.bitcru\.sh/],
    [`GET ${VIZ}${PRM}`, prm({}), /viz\.bitcru\.sh: GET .* names the resource "https:\/\/vis\.bitcru\.sh\/mcp", not https:\/\/viz\.bitcru\.sh\/mcp/],
  ]
  for (const [key, answer, pattern] of cases) {
    const r = await checkHostsOnce(VIZ, ['vis.bitcru.sh'], site({ [key]: answer }))
    assert.equal(r.ok, false, `${key} ${pattern}`)
    assert.equal(r.problems.length, 1, r.problems.join('\n')) // the one thing that is wrong, and nothing else
    assert.match(r.problems[0], pattern, key)
  }
  // The call is an MCP client's: JSON-RPC initialize, with no credential.
  const seen = []
  await checkHostsOnce(VIZ, ['vis.bitcru.sh'], async (url, init) => (seen.push([url, init]), site()(url, init)))
  const [, call] = seen.find(([url, init]) => url === `${VIS}/mcp` && init.method === 'POST')
  assert.equal(JSON.parse(call.body).method, 'initialize')
  assert.ok(!Object.keys(call.headers).some((h) => h.toLowerCase() === 'authorization'))
})

test('checkHosts retries until it passes, and gives up at its deadline', async () => {
  let n = 0
  const flaky = async (url, init) => (++n <= 3 ? new Response('old version', { status: 200 }) : site()(url, init))
  const r = await checkHosts(VIZ, ['vis.bitcru.sh'], 10_000, flaky, 1)
  assert.equal(r.ok, true)
  assert.ok(r.attempts >= 2)
  const never = await checkHosts(VIZ, ['vis.bitcru.sh'], 20, async () => new Response('no', { status: 404 }), 5)
  assert.equal(never.ok, false)
})

// D75 with D74: where the release serves the web app, its documents and a missing hashed asset on
// the alias are a 308 to viz (the app is served on viz only).
const APP = { serve: { documents: ['/', '/explore'], assetsPrefix: '/assets/' } }
const appSite = (over = {}) => {
  const base = site()
  return async (url, init = {}) => {
    const key = `${init.method ?? 'GET'} ${url}`
    if (over[key]) return over[key]()
    const m = /^GET https:\/\/vis\.bitcru\.sh(\/|\/explore|\/assets\/viz-smoke-missing-00000000\.js)$/.exec(key)
    if (m) return new Response('{"status":"moved"}', { status: 308, headers: { Location: `${VIZ}${m[1]}`, 'Cache-Control': 'no-store' } })
    return base(url, init)
  }
}

test('with the web app: passes when vis 308s its documents and a missing asset to viz; fails when vis serves the page, 404s, or lets the redirect be kept', async () => {
  assert.deepEqual(await checkHostsOnce(VIZ, ['vis.bitcru.sh'], appSite(), { app: APP }), { ok: true, problems: [] })
  // Without the app, nothing of it is asked (a stub that knows none of its paths still passes).
  assert.deepEqual(await checkHostsOnce(VIZ, ['vis.bitcru.sh'], site(), { app: null }), { ok: true, problems: [] })
  const page = () => new Response('<!doctype html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
  const cases = {
    'GET https://vis.bitcru.sh/': [page, /GET \/ answered 200, not 308 to https:\/\/viz\.bitcru\.sh\/: the web app is served on viz\.bitcru\.sh only/],
    'GET https://vis.bitcru.sh/explore': [() => new Response(null, { status: 308, headers: { Location: `${VIZ}/` } }), /GET \/explore answered 308 to https:\/\/viz\.bitcru\.sh\/, not 308 to https:\/\/viz\.bitcru\.sh\/explore/],
    'GET https://vis.bitcru.sh/assets/viz-smoke-missing-00000000.js': [() => Response.json({ errorType: 'not_found' }, { status: 404 }), /viz-smoke-missing-00000000\.js answered 404/],
  }
  for (const [key, [answer, pattern]] of Object.entries(cases)) {
    const r = await checkHostsOnce(VIZ, ['vis.bitcru.sh'], appSite({ [key]: answer }), { app: APP })
    assert.equal(r.ok, false, key)
    assert.match(r.problems.join('\n'), pattern, key)
  }
  for (const status of [301, 302, 307]) {
    const r = await checkHostsOnce(VIZ, ['vis.bitcru.sh'], appSite({ 'GET https://vis.bitcru.sh/': () => new Response(null, { status, headers: { Location: `${VIZ}/` } }) }), { app: APP })
    assert.match(r.problems.join('\n'), new RegExp(`GET / answered ${status} to .*, not 308`), String(status))
  }
  const kept = await checkHostsOnce(VIZ, ['vis.bitcru.sh'], appSite({ 'GET https://vis.bitcru.sh/': () => new Response(null, { status: 308, headers: { Location: `${VIZ}/`, 'Cache-Control': 'public, max-age=31536000' } }) }), { app: APP })
  assert.match(kept.problems.join('\n'), /the 308 may be kept/)
  // checkHosts passes the app on to every attempt.
  assert.equal((await checkHosts(VIZ, ['vis.bitcru.sh'], 10, appSite({ 'GET https://vis.bitcru.sh/': page }), 1, { app: APP })).ok, false)
  assert.equal((await checkHosts(VIZ, ['vis.bitcru.sh'], 10, appSite(), 1, { app: APP })).ok, true)
})

test('smoke() on production: the host checks ask the alias for the web app\'s documents, and a failure there fails the smoke test while the other checks still run (m-8)', async () => {
  const app = { build: 'b'.repeat(64), document: { sha256: '0'.repeat(64) }, fileHashes: {}, kept: [], serve: { documents: ['/', '/explore'], assetsPrefix: '/assets/', files: [], headers: { document: {}, asset: {}, file: {} }, contentTypes: {} } }
  mkdirSync(join(tmp, 'generated', 'production'), { recursive: true })
  writeFileSync(join(tmp, 'generated', 'production', 'manifest.json'), JSON.stringify({ target: 'production', stage: null, release: 'rel-s', domain: 'viz.bitcru.sh', domainAliases: ['vis.bitcru.sh'], workers: [{ name: 'viz-gateway', canonical: 'viz-gateway', public: true, deploy: true, app }] }))
  const run = async (over, opts = {}) => {
    const real = globalThis.fetch
    const asked = []
    const stub = appSite(over)
    globalThis.fetch = async (url, init = {}) => {
      asked.push(`${init.method ?? 'GET'} ${url}`)
      if (url === `${VIZ}/healthz`) return Response.json({ status: 'healthy', release: 'rel-s', backends: {} })
      if (/^https:\/\/vis\./.test(url) || [META, PRM, PRM_ROOT, '/mcp'].some((p) => url === `${VIZ}${p}`)) return stub(url, { redirect: 'manual', ...init })
      return new Response('not here', { status: 404 }) // the app's own check on viz: fails, and is not what this test is about
    }
    const saved = process.env.SMOKE_KEY
    delete process.env.SMOKE_KEY
    try {
      const write = console.error
      console.error = () => {}
      try {
        return { r: await smoke({ healthTimeoutMs: 0, appTimeoutMs: 0, expectRelease: 'rel-s', ...opts }), asked }
      } finally {
        console.error = write
      }
    } finally {
      globalThis.fetch = real
      if (saved !== undefined) process.env.SMOKE_KEY = saved
    }
  }
  const good = await run({})
  assert.equal(good.r.hosts.ok, true, JSON.stringify(good.r.hosts))
  for (const path of ['/', '/explore', '/assets/viz-smoke-missing-00000000.js']) assert.ok(good.asked.includes(`GET https://vis.bitcru.sh${path}`), path)
  const bad = await run({ 'GET https://vis.bitcru.sh/explore': () => new Response('<!doctype html>', { status: 200 }) })
  assert.equal(bad.r.hosts.ok, false)
  assert.match(bad.r.hosts.problems.join('\n'), /GET \/explore answered 200, not 308/)
  assert.equal(bad.r.ok, false)
  // The app's own check still ran after the host checks failed (and failed here: the stub serves no app on viz).
  assert.ok(bad.asked.includes(`GET ${VIZ}/explore`))
  assert.notEqual(bad.r.web, 'skipped')
  // A host failure alone fails the smoke test: here the app and the docs are not checked (--no-app --no-docs) and no key
  // is set, so the hosts are the only check that can fail (vis answers OAuth itself).
  const alone = await run({ [`GET https://vis.bitcru.sh${META}`]: () => Response.json({ issuer: 'https://vis.bitcru.sh' }) }, { checkWebApp: false, checkTheDocs: false })
  assert.deepEqual([alone.r.hosts.ok, alone.r.web, alone.r.data, alone.r.ok], [false, 'skipped', 'skipped', false])
  // --no-hosts --no-docs (after a rollback): nothing is asked of the alias.
  const real = globalThis.fetch
  globalThis.fetch = async (url) => (url === `${VIZ}/healthz` ? Response.json({ status: 'healthy', release: 'rel-s', backends: {} }) : new Response('x', { status: 404 }))
  const write = console.error
  console.error = () => {}
  try {
    const r = await smoke({ healthTimeoutMs: 0, appTimeoutMs: 0, hosts: false, checkWebApp: false, checkTheDocs: false })
    assert.deepEqual([r.hosts, r.web, r.ok], ['skipped', 'skipped', true])
  } finally {
    console.error = write
    globalThis.fetch = real
  }
})

// Step 5 (D98): the docs and the agents' way in. The stub answers with docs/site.json's own bodies, as the gateway serves them
// (deploy/gateway/test/site.test.ts holds the gateway to that); each case below breaks one answer, and the check must say so.
const SITE = JSON.parse(readFileSync(new URL('../../docs/site.json', import.meta.url), 'utf8'))
const LINK = '</llms.txt>; rel="describedby"; type="text/markdown", </docs/mcp>; rel="service-doc"; type="text/html", </openapi.json>; rel="service-desc"; type="application/json", </.well-known/api-catalog>; rel="api-catalog"'
const CHALLENGE = `Bearer realm="viz", resource_metadata="${VIZ}/.well-known/oauth-protected-resource/mcp", scope="read dashboards:read monitors:read"`
// The page viz-control gives a browser at /oauth/authorize (control/src/oauth-http.ts `door`; its own test holds it to this).
const doorPage = (script = "document.documentElement.hidden=true;location.replace('/connect'+location.search)", allowed = script) =>
  new Response(`<!doctype html><head><script>${script}</script></head>`, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': `default-src 'none'; script-src 'sha256-${createHash('sha256').update(allowed).digest('base64')}'` } })
const docsSite = (over = {}) => async (url, init = {}) => {
  assert.equal(init.redirect, 'manual')
  const path = new URL(url).pathname
  const key = `${init.method ?? 'GET'} ${path}`
  if (over[key]) return over[key](init)
  if (key === 'GET /oauth/authorize' && init.headers?.Accept === 'text/html') return doorPage()
  if (key === 'POST /mcp') return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json', 'WWW-Authenticate': CHALLENGE } })
  const md = path === '/' && /text\/markdown/.test(init.headers?.Accept ?? '')
  const f = SITE.files[md ? '/index.md' : path]
  if (!f) return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } })
  const headers = { 'Content-Type': f.type, Link: f.kind === 'page' ? `<${path}.md>; rel="alternate"; type="text/markdown", ${LINK}` : LINK }
  if (f.kind === 'page') headers['Content-Security-Policy'] = "default-src 'none'; frame-ancestors 'none'"
  if (path === '/') headers.Vary = 'Accept'
  return new Response(f.text, { headers })
}

test('the approval page the smoke test looks for is the contract\'s, and a document of the app', async () => {
  const { APPROVAL_PAGE } = await import('../smoke.mjs')
  assert.match(readFileSync(new URL('../../contracts/oauth.ts', import.meta.url), 'utf8'), new RegExp(`OAUTH_APPROVAL_PATH = '${APPROVAL_PAGE}'`))
  assert.ok(JSON.parse(readFileSync(new URL('../../app/serve.json', import.meta.url), 'utf8')).documents.includes(APPROVAL_PAGE))
})

test('checkDocs passes on the docs as built, and names each thing that is broken', async () => {
  const { checkDocs } = await import('../smoke.mjs')
  const good = await checkDocs(VIZ, { fetchImpl: docsSite() })
  assert.deepEqual(good.problems, [])
  assert.equal(good.checked, 7)
  const md = (text, extra = {}) => () => new Response(text, { headers: { 'Content-Type': 'text/markdown; charset=utf-8', ...extra } })
  const cases = [
    ['GET /docs', () => new Response('nope', { status: 404 }), /GET \/docs: 404, not 200/],
    ['GET /docs', () => new Response('<h1>x</h1>', { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "frame-ancestors 'none'", Link: LINK } }), /no rel="alternate"/],
    ['GET /docs', () => new Response('<h1>x</h1>', { headers: { 'Content-Type': 'text/html', Link: `</docs.md>; rel="alternate", ${LINK}` } }), /no Content-Security-Policy/],
    ['GET /docs.md', () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }), /GET \/docs.md: Content-Type "text\/html"/],
    ['GET /', md('# viz'), /no Vary: Accept/],
    ['GET /', () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html', Vary: 'Accept' } }), /GET \/ \(Accept: text\/markdown\): Content-Type "text\/html"/],
    ['GET /llms.txt', md('# viz\n\n> Observability.\n\n## Docs\n\n- [MCP](https://viz.bitcru.sh/docs/mcp)\n'), /summary does not name the MCP endpoint/],
    ['GET /llms.txt', md('# Something else'), /does not start with "# viz"/],
    ['GET /openapi.json', () => Response.json({ openapi: '3.0.3', paths: { '/mcp': {} } }), /not 3.1/],
    ['GET /openapi.json', () => Response.json({ openapi: '3.1.0', paths: {} }), /no \/mcp/],
    ['GET /openapi.json', () => new Response('{', { headers: { 'Content-Type': 'application/json' } }), /not JSON/],
    ['POST /mcp', () => new Response('{}', { status: 200 }), /POST \/mcp without a credential: 200, not 401/],
    ['POST /mcp', () => new Response('{}', { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="viz"' } }), /does not name the resource metadata/],
    ['POST /mcp', () => new Response('{}', { status: 401, headers: { 'WWW-Authenticate': `Bearer resource_metadata="${VIZ}/.well-known/oauth-protected-resource/mcp"` } }), /and the scopes/],
    ['GET /oauth/authorize', () => new Response('viz: an application asks to act on your tenant', { headers: { 'Content-Type': 'text/plain' } }), /GET \/oauth\/authorize .*: Content-Type "text\/plain"/],
    ['GET /oauth/authorize', () => doorPage("location.replace('/elsewhere'+location.search)"), /no script that opens \/connect/],
    ['GET /oauth/authorize', () => doorPage("location.replace('/connect'+location.search);/* added on the way */", "location.replace('/connect'+location.search)"), /its policy does not allow its script/],
  ]
  for (const [key, answer, pattern] of cases) {
    const r = await checkDocs(VIZ, { fetchImpl: docsSite({ [key]: answer }) })
    assert.equal(r.ok, false, `${key} ${pattern}`)
    assert.match(r.problems.join('\n'), pattern, key)
  }
  const down = await checkDocs(VIZ, { fetchImpl: async () => { throw new Error('ENOTFOUND') } })
  assert.match(down.problems.join('\n'), /no answer/)
})

test('smoke() fails when the docs fail, and --no-docs (a rollback to a release from before D98) skips them', async () => {
  const { smoke } = await import('../smoke.mjs')
  const healthy = (inner) => async (url, init) => (new URL(url).pathname === '/healthz' ? Response.json({ status: 'healthy', release: 'r', backends: {} }) : inner(url, init))
  const saved = process.env.SMOKE_KEY
  delete process.env.SMOKE_KEY
  const write = console.error
  console.error = () => {}
  const real = globalThis.fetch
  try {
    globalThis.fetch = healthy(docsSite())
    const ok = await smoke({ url: VIZ, healthTimeoutMs: 0, appTimeoutMs: 0, checkWebApp: false })
    assert.equal(ok.ok, true, JSON.stringify(ok.docs))
    const broken = healthy(docsSite({ 'GET /llms.txt': () => new Response('gone', { status: 404 }) }))
    globalThis.fetch = broken
    const bad = await smoke({ url: VIZ, healthTimeoutMs: 0, appTimeoutMs: 0, checkWebApp: false })
    assert.equal(bad.ok, false)
    assert.match(bad.docs.problems.join('\n'), /GET \/llms.txt: 404/)
    const skipped = await smoke({ url: VIZ, healthTimeoutMs: 0, appTimeoutMs: 0, checkWebApp: false, checkTheDocs: false })
    assert.equal(skipped.ok, true)
    assert.equal(skipped.docs, 'skipped')
  } finally {
    globalThis.fetch = real
    console.error = write
    if (saved !== undefined) process.env.SMOKE_KEY = saved
  }
})

test('the command line: --no-docs reaches smoke() (the rollbacks pass it), and without it a gateway with no docs fails', async () => {
  const { createServer } = await import('node:http')
  const { spawn } = await import('node:child_process')
  // a gateway from before D98: healthy, and 404 for everything else
  const server = createServer((req, res) => {
    if (req.url === '/healthz') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 'healthy', release: 'r', backends: {} }))
    res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"status":"error","errorType":"not_found"}')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${server.address().port}`
  const env = { ...process.env, CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '' }
  delete env.SMOKE_KEY
  const cli = (...flags) => new Promise((resolve) => {
    const p = spawn(process.execPath, [join(import.meta.dirname, '..', 'smoke.mjs'), '--url', url, '--health-timeout', '0', '--no-hosts', '--no-app', ...flags], { env })
    let err = ''
    p.stderr.on('data', (d) => (err += d))
    p.stdout.on('data', (d) => (err += d))
    p.on('close', (code) => resolve({ code, err }))
  })
  try {
    const skipped = await cli('--no-docs')
    assert.equal(skipped.code, 0, skipped.err)
    assert.match(skipped.err, /the docs were not checked \(--no-docs\)/)
    const checked = await cli()
    assert.equal(checked.code, 1, checked.err)
    assert.match(checked.err, /FAILED at the docs/)
  } finally {
    server.close()
  }
})

// ─────────────────────────────── the key, and what is expected of which release ───────────────────────────────

const KEY = `viz_${'O'.repeat(16)}_${'o'.repeat(40)}`
const SCOPES = ['write', 'read', 'monitors:read', 'monitors:write']
const STAGE = 'smoketest'
const stageDir = join(tmp, 'generated', `stage-${STAGE}`)
const ROLES = ['publisher', 'ingest', 'control', 'query', 'ruler', 'mcp', 'gateway']
const stageManifest = { target: `stage-${STAGE}`, stage: STAGE, release: 'fake-1', order: ROLES.map((r) => `viz-${STAGE}-${r}`), workers: ROLES.map((r) => ({ name: `viz-${STAGE}-${r}`, canonical: `viz-${r}`, public: r === 'gateway' })) }

/** Runs smoke() against a small viz that takes the key `KEY`, which this run is given. `{ r, log, asked }`: `asked` is what the check of the data was given. */
async function run({ health = {}, faults = {}, github = false, ingest = null, keys = { [KEY]: { tenant: 'smoke', scopes: SCOPES } }, ...opts } = {}) {
  mkdirSync(stageDir, { recursive: true })
  writeFileSync(join(stageDir, 'manifest.json'), JSON.stringify(stageManifest))
  if (ingest) writeFileSync(join(stageDir, 'viz-ingest.jsonc'), JSON.stringify(ingest))
  else rmSync(join(stageDir, 'viz-ingest.jsonc'), { force: true })
  const viz = await fakeViz({ keys, faults, health })
  const saved = { error: console.error, github: process.env.GITHUB_ACTIONS }
  const lines = []
  const asked = []
  console.error = (...a) => lines.push(a.join(' '))
  if (github) process.env.GITHUB_ACTIONS = 'true'
  else delete process.env.GITHUB_ACTIONS
  try {
    const r = await smoke({
      stage: STAGE, url: viz.url, healthTimeoutMs: 0, checkWebApp: false, checkTheDocs: false, hosts: false,
      key: KEY,
      check: (o) => (asked.push(o), checkData({ ...o, tick: 5, lines: 60, within: { control: 400, metrics: 400, logs: 400, traces: 400, storage: 400, agents: 400, rules: 400 } })),
      ...opts,
    })
    return { r, log: lines.join('\n'), asked: asked[0] }
  } finally {
    console.error = saved.error
    if (saved.github === undefined) delete process.env.GITHUB_ACTIONS
    else process.env.GITHUB_ACTIONS = saved.github
    await viz.close()
  }
}
const backends = (over = {}) => Object.fromEntries(['ingest', 'query', 'control', 'ruler', 'mcp', 'publisher'].map((n) => [n, { ok: true, status: 200, ms: 1, release: n in over ? over[n] : 'fake-1', missing: [], absent: [] }]))

test('with SMOKE_KEY, smoke() checks the data and says each result; the key is printed and written down nowhere', async () => {
  const good = await run({ expectRelease: 'fake-1' })
  assert.equal(good.r.ok, true, good.log)
  assert.match(good.log, /smoke: the data, with the key in SMOKE_KEY:\n {2}metrics {2}ok /)
  assert.equal(good.log.match(/^ {2}\w+ +ok /gm).length, 7)
  assert.ok(!good.log.includes('o'.repeat(40)))
  const bad = await run({ expectRelease: 'fake-1', faults: { neverFlushes: true } })
  assert.equal(bad.r.ok, false)
  assert.match(bad.log, /^ {2}storage {2}FAILED {6}/m)
  const { record } = writeSmokeRecord(STAGE, bad.r, { release: 'fake-1' })
  assert.deepEqual([record.ok, record.data.ok, record.data.checks.filter((c) => c.ok === false).map((c) => c.name)], [false, false, ['storage']])
  assert.equal(record.says, 'data checked: metrics, logs, traces, control, agents, rules; FAILED: storage')
  assert.equal(writeSmokeRecord(STAGE, good.r).record.says, 'data checked: metrics, logs, traces, storage, control, agents, rules')
  assert.ok(!JSON.stringify(record).includes(KEY))
  // A check that throws where nobody foresaw it is a failure, not a pass.
  const broke = await run({ expectRelease: 'fake-1', check: async () => { throw new Error('out of order') } })
  assert.equal(broke.r.ok, false)
  assert.match(broke.log, /data +FAILED +the check itself broke: out of order/)
})

test('without SMOKE_KEY the smoke test passes on the rest and warns, in the log, on the run\'s page and in its record, naming what nobody checked and how to set the key', async () => {
  const saved = process.env.SMOKE_KEY
  const WARNS = /SMOKE_KEY is not set: nothing was written or read, .*: control, metrics, logs, traces, storage, agents, rules were not checked\. To have it checked, give the smoke test a key with the scopes write, read and monitors:read: as the secret SMOKE_KEY of the GitHub environment "production"/
  try {
    for (const unset of [undefined, '']) {
      // '' is what a workflow gives for a secret that does not exist.
      if (unset === undefined) delete process.env.SMOKE_KEY
      else process.env.SMOKE_KEY = unset
      const r = await run({ expectRelease: 'fake-1', github: true, key: undefined })
      assert.deepEqual([r.r.ok, r.r.data, r.asked], [true, 'skipped', undefined])
      assert.match(r.log, new RegExp(`^smoke: WARNING: ${WARNS.source}`, 'm'))
      assert.match(r.log, new RegExp(`^::warning title=Data not checked::${WARNS.source}.*$`, 'm'), 'on one line, as a workflow command must be')
      const { record } = writeSmokeRecord(STAGE, r.r, { release: 'fake-1' })
      assert.deepEqual([record.ok, record.data, record.dataWhy], [true, 'skipped', 'SMOKE_KEY is not set'])
      assert.match(record.says, new RegExp(`^WARNING, DATA NOT CHECKED: ${WARNS.source}`), 'deploy.sh puts this in its summary')
      assert.doesNotMatch(record.says, /\n/)
    }
    assert.doesNotMatch((await run({ expectRelease: 'fake-1', key: undefined })).log, /::warning/)
    process.env.SMOKE_KEY = KEY
    assert.equal((await run({ expectRelease: 'fake-1', key: undefined })).asked.key, KEY)
  } finally {
    if (saved === undefined) delete process.env.SMOKE_KEY
    else process.env.SMOKE_KEY = saved
  }
  assert.equal(writeSmokeRecord(STAGE, { ok: false, health: { ok: false } }).record.says, 'WARNING, DATA NOT CHECKED: the smoke test ended before that')
})

test('after a deploy every Worker behind the gateway must serve the release, and one that does not say is wrong; what /healthz notes is printed', async () => {
  const mixed = await run({ expectRelease: 'fake-1', health: { backends: backends({ query: 'a'.repeat(40), mcp: null }) } })
  assert.equal(mixed.r.ok, false)
  assert.match(mixed.log, /last: healthy, but query serves release a{12}, not fake-1; mcp does not say which release it serves/)
  assert.equal(mixed.asked, undefined, 'nothing is written to a viz that is not the release')
  assert.match((await run({ expectRelease: 'fake-2' })).log, /last: healthy, but release fake-1 is answering, not fake-2/)
  const noted = await run({ expectRelease: 'fake-1', health: { status: 'degraded', notes: ['control runs without MAINT_QUEUE'] } })
  assert.equal(noted.r.ok, true, noted.log)
  assert.match(noted.log, /\/healthz degraded after 1 attempt/, 'a word beside 200 that this release does not know')
  assert.match(noted.log, /smoke: \/healthz notes: control runs without MAINT_QUEUE/)
  // Nothing was asked for, so nothing is compared; and a gateway from before /healthz said it is not asked.
  assert.equal((await run({ health: { backends: backends({ query: 'other' }) } })).r.ok, true)
  assert.deepEqual(wrongReleases({ status: 'healthy', release: 'r', backends: { query: { status: 200, ms: 1 } } }, 'r'), [])
})

test('a 503 from /healthz fails with what it notes, or with what it says', async () => {
  const { createServer } = await import('node:http')
  const answers = [JSON.stringify({ v: 1, status: 'unhealthy', release: 'r', backends: {}, notes: ['ingest lacks FLUSH_QUEUE', 'query did not answer (timeout)'] }), '{"status":"unhealthy","backends":{}}', '<html>']
  const server = createServer((_req, res) => res.writeHead(503).end(answers.shift()))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const { waitHealthy } = await import('../smoke.mjs')
  try {
    const url = `http://127.0.0.1:${server.address().port}`
    assert.equal((await waitHealthy(url, 0)).last, '503 ingest lacks FLUSH_QUEUE; query did not answer (timeout)')
    assert.equal((await waitHealthy(url, 0)).last, '503 {"status":"unhealthy","backends":{}}')
    assert.equal((await waitHealthy(url, 0)).last, '503 <html>')
  } finally {
    server.close()
  }
})

test('after a rollback it expects what the rollback put back, asks nothing of the manifest\'s release, and leaves out what an older release cannot do', async () => {
  const worker = (role, release) => ({ name: `viz-${STAGE}-${role}`, release, versionId: 'v' })
  const back = (record) => {
    mkdirSync(stageDir, { recursive: true })
    writeFileSync(join(stageDir, 'rollback.json'), JSON.stringify(record))
  }
  const rolled = (over) => run({ afterRollback: true, hosts: undefined, checkWebApp: undefined, checkTheDocs: undefined, ...over })
  back({ answers: 'fake-1', workers: [...['ingest', 'query', 'gateway'].map((r) => worker(r, 'fake-1')), worker('control', 'older'), worker('ruler', null)] })
  const good = await rolled({ health: { backends: backends({ control: 'older', ruler: 'whatever', mcp: null }) } })
  assert.equal(good.r.ok, true, good.log)
  assert.match(good.log, /expecting release fake-1, which a rollback put back/)
  assert.deepEqual([good.r.hosts, good.r.web, good.r.docs], ['skipped', 'skipped', 'skipped'])
  assert.deepEqual(good.asked.mayBeOff, { logs: true, traces: true })
  // The Worker put back is from before Workers said their release: there is nothing to compare, and it is taken as it is.
  const silent = await rolled({ health: { backends: backends({ control: null }) } })
  assert.equal(silent.r.ok, true, silent.log)
  // One Worker did not come back.
  const bad = await rolled({ health: { backends: backends({ control: 'fake-1' }) } })
  assert.equal(bad.r.ok, false)
  assert.match(bad.log, /control serves release fake-1, not older/)
  // The gateway did not.
  back({ answers: 'older', workers: [worker('gateway', 'older')] })
  assert.match((await rolled({})).log, /release fake-1 is answering, not older/)
  // What a record says of a Worker that this checkout does not know is no expectation.
  assert.deepEqual(restoredReleases({ answers: null, workers: [worker('gateway', 'x'), { name: 'viz-gone', release: 'y' }] }, stageManifest), { gateway: undefined, backends: { gateway: 'x' } })
})

test('a signal that this release was configured without may be off, and no other', async () => {
  const off = await run({ expectRelease: 'fake-1', ingest: { vars: { INGEST_SIGNALS: 'traces' } } })
  assert.deepEqual(off.asked.mayBeOff, { logs: true, traces: false })
  const on = await run({ expectRelease: 'fake-1', ingest: { vars: { INGEST_SIGNALS: 'traces,logs' } }, faults: { signalsOff: true } })
  assert.deepEqual([on.asked.mayBeOff, on.r.ok], [{ logs: false, traces: false }, false])
  assert.deepEqual((await run({ expectRelease: 'fake-1' })).asked.mayBeOff, { logs: false, traces: false }, 'no config to read: both are expected')
})

test('the command line: --after-rollback reads rollback.json, writes no smoke.json, and takes no --expect-release', async () => {
  const { existsSync } = await import('node:fs')
  const { spawn } = await import('node:child_process')
  const viz = await fakeViz({ keys: {} })
  mkdirSync(stageDir, { recursive: true })
  writeFileSync(join(stageDir, 'manifest.json'), JSON.stringify(stageManifest))
  writeFileSync(join(stageDir, 'rollback.json'), JSON.stringify({ answers: 'fake-1', workers: [{ name: `viz-${STAGE}-gateway`, release: 'fake-1' }] }))
  rmSync(join(stageDir, 'smoke.json'), { force: true })
  const env = { ...process.env, CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '', GITHUB_ACTIONS: '' }
  delete env.SMOKE_KEY
  const cli = (...flags) => new Promise((resolve) => {
    const p = spawn(process.execPath, [join(import.meta.dirname, '..', 'smoke.mjs'), '--stage', STAGE, '--url', viz.url, '--health-timeout', '0', '--after-rollback', ...flags], { env })
    let out = ''
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (out += d))
    p.on('close', (code) => resolve({ code, out }))
  })
  try {
    const good = await cli()
    assert.equal(good.code, 0, good.out)
    assert.match(good.out, /the web app was not checked: what serves is not the release of this manifest/)
    assert.match(good.out, /the docs were not checked \(the release put back may be from before them\)/)
    assert.equal(existsSync(join(stageDir, 'smoke.json')), false)
    const both = await cli('--expect-release', 'fake-1')
    assert.equal(both.code, 1)
    assert.match(both.out, /leave --expect-release out/)
  } finally {
    await viz.close()
  }
})

// ─────────────────────────────── what works before the deploy ───────────────────────────────

const beforeFile = join(stageDir, 'smoke-before.json')
const quick = (o) => checkData({ ...o, tick: 5, lines: 60, within: { control: 400, metrics: 400, logs: 400, traces: 400, storage: 400, agents: 400, rules: 400 } })
/** `before` against a small viz with `faults`: `{ record, log, asked, file }`. */
async function asked({ faults = {}, keys = { [KEY]: { tenant: 'smoke', scopes: SCOPES } }, key = KEY, close = false } = {}) {
  const { existsSync, readFileSync } = await import('node:fs')
  const viz = await fakeViz({ keys, faults })
  if (close) await viz.close()
  const lines = []
  const given = []
  const saved = console.error
  console.error = (...a) => lines.push(a.join(' '))
  try {
    const record = await before({ stage: STAGE, url: viz.url, key, tick: 5, check: (o) => (given.push(o), quick(o)) })
    return { record, log: lines.join('\n'), given, file: existsSync(beforeFile) ? JSON.parse(readFileSync(beforeFile, 'utf8')) : null }
  } finally {
    console.error = saved
    if (!close) await viz.close()
  }
}

test('a key that does not work is found before the deploy, and the smoke test, where it is still refused, goes on as without a key, with the warning', async () => {
  const b = await asked({ keys: {} })
  assert.deepEqual([b.file.key.state, b.given.length], ['refused', 0], 'nothing is written with it')
  assert.match(b.file.says, /does not work here \(whoami answered it 401 before the deploy\): the smoke test asks again after the deploy, and goes on as without a key if it is still refused$/)
  assert.ok(!JSON.stringify(b.file).includes(KEY) && !b.log.includes(KEY))
  const r = await run({ expectRelease: 'fake-1', github: true, earlier: b.file, keys: {} })
  assert.deepEqual([r.r.ok, r.r.asBefore, r.asked], [true, false, undefined])
  assert.match(r.log, /^::warning title=Data not checked::the key in SMOKE_KEY does not work here \(whoami answered it 401 after the deploy too\): nothing was written or read/m)
  const { record } = writeSmokeRecord(STAGE, r.r)
  assert.match(record.says, /^WARNING, DATA NOT CHECKED: the key in SMOKE_KEY does not work here/)
  assert.equal(record.keyRefused, true, 'deploy.sh reads it: over something that never passed, this is no pass')
  assert.equal('keyRefused' in writeSmokeRecord(STAGE, (await run({ expectRelease: 'fake-1', key: '' })).r).record, false, 'no key at all is not a key that is refused')
  // A key that worked before the deploy and does not after it is the release's doing.
  const worked = await asked()
  assert.deepEqual([worked.file.key.state, worked.file.says, worked.file.checks.length], ['works', 'the data is written, stored and read', 7])
  assert.deepEqual(worked.given[0].mayBeOff, { logs: true, traces: true })
  const broke = await run({ expectRelease: 'fake-1', earlier: worked.file, key: `${KEY}x` })
  assert.deepEqual([broke.r.ok, broke.r.asBefore], [false, false])
})

test('a key that was refused before the deploy is asked again after it, and the data is checked if it works by then', async () => {
  const b = await asked({ keys: {} })
  const well = await run({ expectRelease: 'fake-1', earlier: b.file })
  assert.deepEqual([well.r.ok, well.r.data.checks?.length], [true, 7], well.log)
  // What served refused every key, and the release answers no metrics query: nothing of that had failed before.
  const broken = await run({ expectRelease: 'fake-1', earlier: b.file, faults: { query500: true } })
  assert.deepEqual([broken.r.ok, broken.r.asBefore], [false, false], broken.log)
  const { record } = writeSmokeRecord(STAGE, broken.r)
  assert.match(record.says, /FAILED: [^;]*metrics/)
  assert.equal('keyRefused' in record, false)
  // whoami breaks: that is trouble, not a refusal.
  const mute = await run({ expectRelease: 'fake-1', earlier: b.file, faults: { control500: true } })
  assert.deepEqual([mute.r.ok, mute.r.data.checks.find((c) => c.name === 'control').ok], [false, false], mute.log)
})

test('a check that had failed before the deploy is told apart from one that fails since: only the first alone is no reason to go back', async () => {
  const b = await asked({ faults: { neverFlushes: true } })
  assert.equal(b.file.says, 'FAILED ALREADY: storage')
  assert.match(b.log, /^ {2}storage {2}FAILED +.*nothing has written them to R2/m)
  const same = await run({ expectRelease: 'fake-1', earlier: b.file, faults: { neverFlushes: true } })
  assert.deepEqual([same.r.ok, same.r.asBefore], [false, true], same.log)
  assert.match(same.log, /^ {2}storage {2}FAILED .*\(it had failed before the deploy: /m)
  const { record } = writeSmokeRecord(STAGE, same.r)
  assert.equal(record.says, 'data checked: metrics, logs, traces, control, agents, rules; FAILED, as before the deploy: storage')
  assert.equal(typeof record.data.checks.find((c) => c.name === 'storage').already, 'string')
  // Something else fails besides.
  const more = await run({ expectRelease: 'fake-1', earlier: b.file, faults: { neverFlushes: true, toolsFail: true } })
  assert.deepEqual([more.r.ok, more.r.asBefore], [false, false])
  assert.equal(writeSmokeRecord(STAGE, more.r).record.says, 'data checked: metrics, logs, traces, control, rules; FAILED: agents; FAILED, as before the deploy: storage')
  // The page fails besides: the checks of the data are not all there is.
  const page = await run({ expectRelease: 'fake-1', earlier: b.file, faults: { neverFlushes: true }, checkTheDocs: true, appTimeoutMs: 0, fetchImpl: async () => new Response('', { status: 404 }) })
  assert.deepEqual([page.r.ok, page.r.asBefore], [false, false])
  // It drained: the release passes.
  const well = await run({ expectRelease: 'fake-1', earlier: b.file })
  assert.deepEqual([well.r.ok, well.r.asBefore], [true, false])
})

test('before a first deployment, or without a key, nothing is found, and what an earlier deploy found is gone', async () => {
  assert.equal((await asked({ faults: { neverFlushes: true } })).file.checks.length, 7)
  const none = await asked({ key: '' })
  assert.deepEqual([none.record, none.file, none.given], [null, null, []])
  const first = await asked({ close: true })
  assert.deepEqual([first.file.key.state, first.file.checks, first.given.length], ['absent', [], 0])
  // A viz that answers, and not that, is in trouble: its checks are made.
  const sick = await asked({ faults: { control500: true } })
  assert.deepEqual([sick.file.key.state, sick.file.checks.find((c) => c.name === 'control').ok], ['unknown', false])
})

test('the command line: before, then --compare-before, with an exit code of its own for what had failed already', async () => {
  const { readFileSync } = await import('node:fs')
  const { spawn } = await import('node:child_process')
  mkdirSync(stageDir, { recursive: true })
  writeFileSync(join(stageDir, 'manifest.json'), JSON.stringify(stageManifest))
  const viz = await fakeViz({ keys: {} })
  const env = { ...process.env, CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '', GITHUB_ACTIONS: '', SMOKE_KEY: KEY }
  const cli = (...args) => new Promise((resolve) => {
    const p = spawn(process.execPath, [join(import.meta.dirname, '..', 'smoke.mjs'), ...args, '--stage', STAGE, '--url', viz.url], { env })
    let out = ''
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (out += d))
    p.on('close', (code) => resolve({ code, out }))
  })
  const after = ['--health-timeout', '0', '--no-app', '--no-docs', '--expect-release', 'fake-1']
  try {
    const b = await cli('before')
    assert.equal(b.code, 0, b.out)
    assert.equal(JSON.parse(readFileSync(beforeFile, 'utf8')).key.state, 'refused')
    const r = await cli(...after, '--compare-before')
    assert.equal(r.code, 0, r.out)
    assert.match(r.out, /WARNING: the key in SMOKE_KEY does not work here/)
  } finally {
    await viz.close()
  }
  assert.equal(EXIT_AS_BEFORE, 4, 'deploy.sh tells it from any other failure')
  assert.match(readFileSync(join(import.meta.dirname, '..', 'smoke.mjs'), 'utf8'), /process\.exit\(r\.ok \? 0 : r\.asBefore \? EXIT_AS_BEFORE : 1\)/)
})
