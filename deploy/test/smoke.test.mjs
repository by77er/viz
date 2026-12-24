// node --test deploy/test/: smoke.mjs: its D75 host checks and its checks of the docs, against a stub fetch; where it gets a key, what
// it expects after a deploy and after a rollback, and what it says when nobody checked the data, against a small viz in this process
// (fake-viz.mjs). Nothing outside this process is reached.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

// Before smoke.mjs loads: generated/ is this test's own (a production manifest is written there below).
const tmp = mkdtempSync(join(tmpdir(), 'viz-smoke-'))
process.env.VIZ_GENERATED_DIR = join(tmp, 'generated')
after(() => rmSync(tmp, { recursive: true, force: true }))
const { checkHosts, checkHostsOnce, keyForChecks, restoredReleases, smoke, wrongReleases, writeSmokeRecord } = await import('../smoke.mjs')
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
const SITE = JSON.parse((await import('node:fs')).readFileSync(new URL('../../docs/site.json', import.meta.url), 'utf8'))
const LINK = '</llms.txt>; rel="describedby"; type="text/markdown", </docs/mcp>; rel="service-doc"; type="text/html", </openapi.json>; rel="service-desc"; type="application/json", </.well-known/api-catalog>; rel="api-catalog"'
const CHALLENGE = `Bearer realm="viz", resource_metadata="${VIZ}/.well-known/oauth-protected-resource/mcp", scope="read dashboards:read monitors:read"`
const docsSite = (over = {}) => async (url, init = {}) => {
  assert.equal(init.redirect, 'manual')
  const path = new URL(url).pathname
  const key = `${init.method ?? 'GET'} ${path}`
  if (over[key]) return over[key](init)
  if (key === 'POST /mcp') return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json', 'WWW-Authenticate': CHALLENGE } })
  const md = path === '/' && /text\/markdown/.test(init.headers?.Accept ?? '')
  const f = SITE.files[md ? '/index.md' : path]
  if (!f) return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } })
  const headers = { 'Content-Type': f.type, Link: f.kind === 'page' ? `<${path}.md>; rel="alternate"; type="text/markdown", ${LINK}` : LINK }
  if (f.kind === 'page') headers['Content-Security-Policy'] = "default-src 'none'; frame-ancestors 'none'"
  if (path === '/') headers.Vary = 'Accept'
  return new Response(f.text, { headers })
}

test('checkDocs passes on the docs as built, and names each thing that is broken', async () => {
  const { checkDocs } = await import('../smoke.mjs')
  const good = await checkDocs(VIZ, { fetchImpl: docsSite() })
  assert.deepEqual(good.problems, [])
  assert.equal(good.checked, 6)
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

const OWN = `viz_${'O'.repeat(16)}_${'o'.repeat(40)}`
const SCOPES = ['write', 'read', 'monitors:read', 'monitors:write']
const STAGE = 'smoketest'
const stageDir = join(tmp, 'generated', `stage-${STAGE}`)
const ROLES = ['publisher', 'ingest', 'control', 'query', 'ruler', 'mcp', 'gateway']
const stageManifest = { target: `stage-${STAGE}`, stage: STAGE, release: 'fake-1', order: ROLES.map((r) => `viz-${STAGE}-${r}`), workers: ROLES.map((r) => ({ name: `viz-${STAGE}-${r}`, canonical: `viz-${r}`, public: r === 'gateway' })) }

/** Runs smoke() against a small viz that takes the key `OWN`, as a key this run made. `{ r, log, asked, ended }`. */
async function run({ health = {}, faults = {}, github = false, ingest = null, ...opts } = {}) {
  mkdirSync(stageDir, { recursive: true })
  writeFileSync(join(stageDir, 'manifest.json'), JSON.stringify(stageManifest))
  if (ingest) writeFileSync(join(stageDir, 'viz-ingest.jsonc'), JSON.stringify(ingest))
  else rmSync(join(stageDir, 'viz-ingest.jsonc'), { force: true })
  const viz = await fakeViz({ keys: { [OWN]: { tenant: 'smoke', scopes: SCOPES } }, faults, health })
  const saved = { error: console.error, github: process.env.GITHUB_ACTIONS }
  const lines = []
  let ended = 0
  const asked = []
  console.error = (...a) => lines.push(a.join(' '))
  if (github) process.env.GITHUB_ACTIONS = 'true'
  else delete process.env.GITHUB_ACTIONS
  try {
    const r = await smoke({
      stage: STAGE, url: viz.url, healthTimeoutMs: 0, checkWebApp: false, checkTheDocs: false, hosts: false,
      keyFor: async () => ({ key: OWN, own: true, end: async () => (ended++, null) }),
      check: (o) => (asked.push(o), checkData({ ...o, tick: 5, settleMs: 0, lines: 60, within: { control: 400, metrics: 400, logs: 400, traces: 400, storage: 400, agents: 400, rules: 400 } })),
      ...opts,
    })
    return { r, log: lines.join('\n'), asked: asked[0], ended }
  } finally {
    console.error = saved.error
    if (saved.github === undefined) delete process.env.GITHUB_ACTIONS
    else process.env.GITHUB_ACTIONS = saved.github
    await viz.close()
  }
}
const backends = (over = {}) => Object.fromEntries(['ingest', 'query', 'control', 'ruler', 'mcp', 'publisher'].map((n) => [n, { ok: true, status: 200, ms: 1, release: n in over ? over[n] : 'fake-1', missing: [], absent: [] }]))

test('with a key it made, smoke() checks the data as the deploy\'s own tenant, says each result, and deletes the key, also when a check fails', async () => {
  const good = await run({ expectRelease: 'fake-1' })
  assert.equal(good.r.ok, true, good.log)
  assert.deepEqual([good.asked.own, good.asked.tenant, good.asked.only], [true, 'smoke', undefined])
  assert.match(good.log, /smoke: the data, with a key made for this run \(tenant smoke\):\n {2}metrics {2}ok /)
  assert.equal(good.log.match(/^ {2}\w+ +ok /gm).length, 7)
  assert.equal(good.ended, 1)
  assert.ok(!good.log.includes('o'.repeat(40)))
  const bad = await run({ expectRelease: 'fake-1', faults: { neverFlushes: true } })
  assert.equal(bad.r.ok, false)
  assert.match(bad.log, /^ {2}storage {2}FAILED {6}/m)
  assert.equal(bad.ended, 1)
  const { record } = writeSmokeRecord(STAGE, bad.r, { release: 'fake-1' })
  assert.deepEqual([record.ok, record.data.ok, record.data.key, record.data.checks.filter((c) => c.ok === false).map((c) => c.name)], [false, false, 'made', ['storage']])
  assert.equal(record.says, 'data checked: metrics, logs, traces, control, agents, rules; FAILED: storage')
  assert.equal(writeSmokeRecord(STAGE, good.r).record.says, 'data checked: metrics, logs, traces, storage, control, agents, rules')
  assert.ok(!JSON.stringify(record).includes(OWN))
  // A check that throws where nobody foresaw it is a failure, not a pass, and the key still goes.
  const broke = await run({ expectRelease: 'fake-1', check: async () => { throw new Error('out of order') } })
  assert.equal(broke.r.ok, false)
  assert.match(broke.log, /data +FAILED +the check itself broke: out of order/)
  assert.equal(broke.ended, 1)
})

test('where nobody can check the data, the smoke test passes on the rest and warns: in the log, in the run\'s summary and in its record', async () => {
  const none = { keyFor: async () => ({ why: 'no key could be made for the check: Cloudflare API 403\n  the token' }) }
  const r = await run({ expectRelease: 'fake-1', github: true, ...none })
  assert.deepEqual([r.r.ok, r.r.data], [true, 'skipped'])
  assert.match(r.log, /smoke: WARNING: nobody checked whether this viz stores and answers anything: no key could be made/)
  assert.match(r.log, /^::warning title=Data not checked::Nobody checked whether this viz stores and answers anything: no key could be made for the check: Cloudflare API 403 the token$/m, 'on one line, as a workflow command must be')
  assert.doesNotMatch((await run({ expectRelease: 'fake-1', ...none })).log, /::warning/)
  const { record } = writeSmokeRecord(STAGE, r.r, { release: 'fake-1' })
  assert.deepEqual([record.ok, record.data], [true, 'skipped'])
  assert.match(record.dataWhy, /no key could be made/)
  assert.equal(record.says, 'WARNING: NOBODY CHECKED WHETHER DATA FLOWS (no key could be made for the check: Cloudflare API 403)', 'deploy.sh puts this in its summary')
  assert.match(writeSmokeRecord(STAGE, { ok: false, health: { ok: false } }).record.says, /the smoke test ended before that/)
})

test('the key is SMOKE_KEY where that is set, else one made with the deploy\'s credentials; without them, for a bare --url, or when making it fails, there is none and it says why', async () => {
  const made = []
  const make = async (plan, stage) => (made.push([plan.resources.kv.CONFIG, stage]), { key: OWN, end: async () => null })
  const cf = { CLOUDFLARE_API_TOKEN: 'x', CLOUDFLARE_ACCOUNT_ID: 'y' }
  const given = await keyForChecks({ stage: 's', make, env: { ...cf, SMOKE_KEY: 'viz_a_b' } })
  assert.deepEqual([given.key, given.own, await given.end(), made.length], ['viz_a_b', false, null, 0])
  const own = await keyForChecks({ stage: 's', make, env: { ...cf, SMOKE_KEY: '' } })
  assert.deepEqual([own.key, own.own, made], [OWN, true, [['viz-config', 's']]])
  assert.match((await keyForChecks({ url: 'https://x', make, env: cf })).why, /with --url no key is made/)
  for (const env of [{}, { CLOUDFLARE_API_TOKEN: 'x' }, { CLOUDFLARE_ACCOUNT_ID: 'y' }]) assert.match((await keyForChecks({ make, env })).why, /without CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID no key can be made/)
  const failed = await keyForChecks({ make: async () => { throw new Error('there is no KV namespace viz-config') }, env: cf })
  assert.deepEqual([failed.key, failed.why], [undefined, 'no key could be made for the check: there is no KV namespace viz-config'])
  assert.equal(made.length, 1)
})

test('after a deploy every Worker behind the gateway must serve the release, and one that does not say is wrong; what /healthz notes is printed', async () => {
  const mixed = await run({ expectRelease: 'fake-1', health: { backends: backends({ query: 'a'.repeat(40), mcp: null }) } })
  assert.equal(mixed.r.ok, false)
  assert.match(mixed.log, /last: healthy, but query serves release a{12}, not fake-1; mcp does not say which release it serves/)
  assert.equal(mixed.ended, 0, 'no key is made for a viz that is not the release')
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

test('a control from before it took on a deploy\'s key: the data path is checked with it, and what asks control is not', async () => {
  const back = await run({ health: { backends: backends({ control: null }) } })
  assert.equal(back.r.ok, true, back.log)
  assert.deepEqual(back.asked.only, ['metrics', 'logs', 'traces', 'storage'])
  assert.equal(writeSmokeRecord(STAGE, back.r).record.says, 'data checked: metrics, logs, traces, storage; not checked: control, agents, rules')
  assert.match(back.log, /^ {2}agents {3}not checked the control that serves is from before it took on the key a deploy makes$/m)
  // A key given to us is an ordinary one: every control knows it.
  const given = await run({ health: { backends: backends({ control: null }) }, keyFor: async () => ({ key: OWN, own: false, end: async () => null }) })
  assert.deepEqual([given.asked.only, given.asked.own, given.asked.tenant], [undefined, false, null])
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
