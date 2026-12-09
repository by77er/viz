#!/usr/bin/env node
// Mutation check for the gateway (AGENTS.md, "Tests must have teeth"): each mutant is one text
// replacement in gateway/src/index.ts (or the file its fourth field names, under gateway/src/); the
// gateway's tests must fail with it. The source is restored after every mutant, also on failure.
// Each run gets a module cache of its own (AGENTS.md, "Shared machine").
//
//   node gateway/scripts/mutants.mjs [name substring]       (from deploy/)
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEPLOY_DIR } from '../../lib/common.mjs'

const SRC_DIR = join(DEPLOY_DIR, 'gateway', 'src')
const MUTANTS = [
  ['bootstrap accepts any token', 'if (token === null || !match) return json(401', 'if (false) return json(401'],
  ['bootstrap ignores the expiry', 'if (now >= secret.expiresAt) return', 'if (false) return'],
  ['bootstrap accepts a body or query string', "if (url.search !== '' || body.byteLength > 0) {", 'if (false) {'],
  ['bootstrap exists without the secret', 'if (!env.VIZ_BOOTSTRAP) return notFound()', "if (!env.VIZ_BOOTSTRAP) env = { ...env, VIZ_BOOTSTRAP: '{}' }"],
  ['no x-viz-route on forwarded answers', "out.headers.set('x-viz-route', backend)", '// header dropped'],
  ['the response body is buffered', 'const out = new Response(res.body, res)', 'const out = new Response(await res.arrayBuffer(), res)'],
  ['status text is dropped', 'const out = new Response(res.body, res)', 'const out = new Response(res.body, { status: res.status, headers: res.headers })'],
  ['a query prefix is too wide', "const QUERY_PREFIXES = ['/api/v1/label/', '/api/v1/status/']", "const QUERY_PREFIXES = ['/api/v1/label', '/api/v1/status/']"],
  ['control prefix matches /api/v1/controls', 'path.startsWith(`${CONTROL_ROOT}/`)', 'path.startsWith(CONTROL_ROOT)'],
  ['healthy when any backend is', 'const healthy = results.every((r) => r.ok)', 'const healthy = results.some((r) => r.ok)'],
  ['control health probes the OpenAPI document again', "  control: '/healthz',", "  control: '/api/v1/control/openapi.json',"],
  ['bootstrap answers a schema_too_new refusal with 500', '    if (/^schema_too_new/.test(message)) {', '    if (false) {'],
  ["a document inside the API's roots is accepted where no route exists today (m-4)", "p.startsWith('/') && !underApiRoot(p) && routeOf(p) === null", "p.startsWith('/') && routeOf(p) === null"],
  ["an exact root does not cover what lies under it (/mcp/x is the app's to take)", 'API_ROOTS.exact.some((p) => path === p || path.startsWith(`${p}/`))', 'API_ROOTS.exact.some((p) => path === p)'],
  ["a prefix root does not cover itself without its slash (/api is the app's to take)", 'API_ROOTS.prefixes.some((p) => path.startsWith(p) || `${path}/` === p)', 'API_ROOTS.prefixes.some((p) => path.startsWith(p))'],
  ['a throwing backend crashes the gateway', 'res = await env[BINDING[backend]].fetch(req)\n  } catch (e) {', 'res = await env[BINDING[backend]].fetch(req)\n  } catch (e) {\n    throw e'],
  ['monitors prefix matches /api/v1/monitorsx', 'path.startsWith(`${MONITORS_ROOT}/`)', 'path.startsWith(MONITORS_ROOT)'],
  ['/mcp matched as a prefix (/mcpx, /mcp/x reach the agent surface)', 'if (path === MCP_PATH || path === AGENT_ROOT', 'if (path.startsWith(MCP_PATH) || path === AGENT_ROOT'],
  ['agent prefix matches /api/v1/agents', 'path.startsWith(`${AGENT_ROOT}/`)', 'path.startsWith(AGENT_ROOT)'],
  ['the ruler is left out of /healthz', "const names: Backend[] = ['ingest', 'query', 'control', 'ruler', 'mcp']", "const names: Backend[] = ['ingest', 'query', 'control', 'mcp']"],
  ['OAuth: the authorization server\'s paths are not routed (MCP clients cannot register or get tokens)', ' || CONTROL_OAUTH_PATHS.has(path)) return \'control\'', ") return 'control'"],
  ['OAuth: /oauth/ and the metadata matched as prefixes (/oauth/x, /.well-known/oauth-authorization-server/x reach control)', ' || CONTROL_OAUTH_PATHS.has(path)) return \'control\'', " || path.startsWith('/oauth/') || path.startsWith('/.well-known/oauth-authorization-server')) return 'control'"],
  ['OAuth: the protected resource metadata goes to control instead of mcp', ' || MCP_OAUTH_PATHS.has(path)) return \'mcp\'', ") return 'mcp'\n  if (MCP_OAUTH_PATHS.has(path)) return 'control'"],
  ['the ruler\'s paths go to the query service (both speak the Prometheus API)', "  if (RULER_PATHS.has(path) || path === MONITORS_ROOT || path.startsWith(`${MONITORS_ROOT}/`)) return 'ruler'", "  if (RULER_PATHS.has(path) || path === MONITORS_ROOT || path.startsWith(`${MONITORS_ROOT}/`)) return 'query'"],
  // Traces and logs, stage 3: the ingest and read paths of spans and logs
  ['a trace path goes to ingest (OTLP traces and Tempo share /api/traces/…)', "if (INGEST_PATHS.has(path) || SIGNAL_INGEST_PATHS.has(path)) return 'ingest'", "if (INGEST_PATHS.has(path) || SIGNAL_INGEST_PATHS.has(path) || path.startsWith('/api/traces/')) return 'ingest'"],
  ['every /loki/ path goes to ingest (where the push is served)', "if (INGEST_PATHS.has(path) || SIGNAL_INGEST_PATHS.has(path)) return 'ingest'", "if (INGEST_PATHS.has(path) || SIGNAL_INGEST_PATHS.has(path) || path.startsWith('/loki/')) return 'ingest'"],
  ['the span and log ingest paths are not routed', "if (INGEST_PATHS.has(path) || SIGNAL_INGEST_PATHS.has(path)) return 'ingest'", "if (INGEST_PATHS.has(path)) return 'ingest'"],
  ['the Tempo and Loki read paths are not routed', "  if (SIGNAL_QUERY_PATHS.has(path) || SIGNAL_QUERY_PATTERNS.some((p) => p.test(path))) return 'query'\n", ''],
  ['a trace id matched as a prefix (/api/traces/abc/x reaches query)', 'traces\\/[^/]+$/', 'traces\\//'],
  ['/api/v1/plan is not routed (the plan-only endpoint is unreachable from outside)', "'/api/v1/metadata', '/api/v1/plan'])", "'/api/v1/metadata'])"],
  ['Tempo\'s /api/echo is not routed (a Grafana data source\'s check gets 404)', "  '/api/echo',\n", ''],
  ['/api/echo matched as a prefix (/api/echo/x, /api/echox reach query)', "  if (SIGNAL_QUERY_PATHS.has(path) || SIGNAL_QUERY_PATTERNS", "  if (path.startsWith('/api/echo') || SIGNAL_QUERY_PATHS.has(path) || SIGNAL_QUERY_PATTERNS"],
  ['every /loki/ path goes to query (/loki/api/v1/tail, index, rules reach it)', "  if (SIGNAL_QUERY_PATHS.has(path) || SIGNAL_QUERY_PATTERNS", "  if (path.startsWith('/loki/') || SIGNAL_QUERY_PATHS.has(path) || SIGNAL_QUERY_PATTERNS"],
  // D75: hosts
  ['D75: a data path is redirected on vis', '  if (isDataPath(url.pathname)) {', '  if (false) {'],
  ['D75: OAuth (and its metadata) served on vis', "  return r === 'ingest' || r === 'query' || RULER_PATHS.has(path)", "  return r === 'ingest' || r === 'query' || RULER_PATHS.has(path) || CONTROL_OAUTH_PATHS.has(path) || MCP_OAUTH_PATHS.has(path)"],
  ['D75: the redirect drops the query string', 'const location = `${origin}${url.pathname}${url.search}`', 'const location = `${origin}${url.pathname}`'],
  ['D75: 302 instead of 308 (POST may become GET)', 'return json(308, {', 'return json(302, {'],
  ['D75: 301 instead of 308 (POST may become GET)', 'return json(308, {', 'return json(301, {'],
  ['D75: no Deprecation header on vis', "    res.headers.set('Deprecation', `@${alias.deprecated}`)\n", ''],
  ['D75: Link names the old host', "res.headers.append('Link', `<${origin}${url.pathname}>", "res.headers.append('Link', `<${url.origin}${url.pathname}>"],
  ['D75: Link replaces a backend\'s own Link', "res.headers.append('Link'", "res.headers.set('Link'"],
  ['D75: any non-canonical host is treated as an alias', 'if (alias && origin !== null && url.host !== new URL(origin).host) return onAlias(req, env, url, alias, origin)', 'if (origin !== null && url.host !== new URL(origin).host) return onAlias(req, env, url, alias ?? { host: url.hostname, deprecated: 0 }, origin)'],
  ['D75: unreadable aliases are taken as none', '  const aliases = hostAliases(env.VIZ_HOST_ALIASES)', '  const aliases = hostAliases(env.VIZ_HOST_ALIASES) ?? []'],
  // D75 with D74: the app is served on the canonical host only
  ['D75×D74: the app\'s documents are served on the alias', 'if (alias && origin !== null && url.host !== new URL(origin).host) return onAlias(req, env, url, alias, origin)', 'if (alias && origin !== null && url.host !== new URL(origin).host && appDocument(req, env, url.pathname) === null) return onAlias(req, env, url, alias, origin)'],
  ['D75×D74: a document on a host that may be an alias is served when the aliases are unreadable', '    if (origin === null || url.host !== new URL(origin).host) {', '    if ((origin === null || url.host !== new URL(origin).host) && appDocument(req, env, url.pathname) === null) {'],
  ['D75×D74: the app is routed before the hosts (documents and a missing asset never redirected)', '  const url = new URL(req.url)\n  const aliases = hostAliases(env.VIZ_HOST_ALIASES)', "  const url = new URL(req.url)\n  if (routeOf(url.pathname) === null) return appDocument(req, env, url.pathname) ?? notFound()\n  const aliases = hostAliases(env.VIZ_HOST_ALIASES)"],
  // The web app (D74): the documents, and what every other path gets
  ['app: an unknown path is answered with the document (a single-page fallback: an unknown API path, a missing asset get HTML)', '  if (route === null) return appDocument(req, env, path) ?? notFound()', "  if (route === null) return appDocument(req, env, path) ?? (appOf(env) && req.method === 'GET' ? new Response(appOf(env)!.document, { headers: appOf(env)!.headers }) : notFound())"],
  ['app: only an unknown path under /api/ keeps the JSON 404; any other unknown path gets the document', '  if (route === null) return appDocument(req, env, path) ?? notFound()', "  if (route === null) return appDocument(req, env, path) ?? (appOf(env) && req.method === 'GET' && !path.startsWith('/api') ? new Response(appOf(env)!.document, { headers: appOf(env)!.headers }) : notFound())"],
  ['app: the document is served without its Content-Security-Policy', "  headers.set('ETag', app.etag)\n", "  headers.set('ETag', app.etag)\n  headers.delete('Content-Security-Policy')\n"],
  ['app: the document is served to be kept for good (an asset\'s caching)', "  headers.set('ETag', app.etag)\n", "  headers.set('ETag', app.etag)\n  headers.set('Cache-Control', 'public, max-age=31536000, immutable')\n"],
  ['app: the document loses one of its other headers (X-Frame-Options)', "  headers.set('ETag', app.etag)\n", "  headers.set('ETag', app.etag)\n  headers.delete('X-Frame-Options')\n"],
  ['app: any method is served the document (POST, DELETE)', "  if (req.method !== 'GET' && req.method !== 'HEAD') return null\n", ''],
  ['app: a trailing slash is the document too (/explore/)', '  if (app === null || !app.documents.has(path)) return null', "  if (app === null || !app.documents.has(path.replace(/\\/+$/, '') || '/')) return null"],
  ['app: document paths compared without case (/Explore)', '  if (app === null || !app.documents.has(path)) return null', '  if (app === null || !app.documents.has(path.toLowerCase())) return null'],
  ['app: a path is decoded before it is compared (/%65xplore)', '  if (app === null || !app.documents.has(path)) return null', '  if (app === null || !app.documents.has(decodeURIComponent(path))) return null'],
  ['app: document paths matched as prefixes (/explorer, /explore/x, /index.html under /)', '  if (app === null || !app.documents.has(path)) return null', '  if (app === null || ![...app.documents].some((d) => path.startsWith(d))) return null'],
  ['app: a VIZ_APP without a Content-Security-Policy is served', "    if (!lower.get('content-security-policy') || !/^text", '    if (!/^text'],
  ['app: a VIZ_APP whose document a cache may keep is served', " || !/\\bno-cache\\b|\\bno-store\\b/.test(lower.get('cache-control') ?? '')) return null", ') return null'],
  ['app: a VIZ_APP that names an API path as a document is accepted', " && p.startsWith('/') && !underApiRoot(p) && routeOf(p) === null)) return null", " && p.startsWith('/'))) return null"],
  ['app: HEAD of a document answers with the body', "  return new Response(req.method === 'HEAD' ? null : app.document, { status: 200, headers })", '  return new Response(app.document, { status: 200, headers })'],
  ['app: any If-None-Match gets 304 (a page holding another build is told it is current)', "    return tag === '*' || tag === etag || tag === `W/${etag}`", '    return true'],
  ['app: a revalidation never gets 304', "  if (matchesEtag(req.headers.get('If-None-Match'), app.etag)) return new Response(null, { status: 304, headers })\n", ''],
  ['app: a weakened entity tag (a compressing proxy) is not recognised', "    return tag === '*' || tag === etag || tag === `W/${etag}`", "    return tag === '*' || tag === etag"],
  ['app: the document carries no entity tag', "  headers.set('ETag', app.etag)\n", ''],
  ['app: documents answer without x-viz-route', "  headers.set('x-viz-route', 'app')\n", ''],
  // D93: public read mode (src/public.ts and its use in src/index.ts)
  ['D93: a request with its own Authorization is given the public key', "  if (req.headers.has('Authorization')) return false\n", '', 'public.ts'],
  ['D93: a POST that is not a form gets the key', "    if (type !== 'application/x-www-form-urlencoded') return false", '    if (false) return false', 'public.ts'],
  ['D93: the reserved names under /monitors/ (backtest, notifier, …) get the key', '    if (c.monitor && (PUBLIC_MONITOR_RESERVED', '    if (false && (PUBLIC_MONITOR_RESERVED', 'public.ts'],
  ['D93: the method of an allowlisted path is not compared (a PUT or DELETE gets the key)', '    if (c.method !== method || !c.re.test(path)) return false', '    if (!c.re.test(path)) return false', 'public.ts'],
  ['D93: an allowlisted path matches as a prefix', "join('[^/]+')}$`)", "join('[^/]+')}`)", 'public.ts'],
  ['D93: a {} segment of an allowlisted path matches across slashes', "join('[^/]+')}$`)", "join('.+')}$`)", 'public.ts'],
  ['D93: the expiry is ignored', '  if (!cfg || now >= cfg.expiresAt) return null', '  if (!cfg) return null', 'public.ts'],
  ['D93: a key secret of any shape is used', '  if (!key || !KEY_SHAPE.test(key)) return null', '  if (!key) return null', 'public.ts'],
  ['D93: the mode is on without its limiter and budget bound', '  if (!env.PUBLIC_RATE || !env.PUBLIC_BUDGET) return null\n', '', 'public.ts'],
  ['D93: a budget above the ceiling is accepted', ' || perMinute < 1 || perMinute > MAX_PER_MINUTE) return null', ' || perMinute < 1) return null', 'public.ts'],
  ['D93: a lease outlives its minute', '  if (held.minute === minute && held.tokens > 0) {', '  if (held.tokens > 0) {', 'public.ts'],
  ['D93: a budget object that cannot be asked lets the request through', "String(e))\n    return false", "String(e))\n    return true", 'public.ts'],
  ['D93: the budget grants what is asked, whatever was granted before', '      const give = Math.max(0, Math.min(want, perMinute - used, total - spent))', '      const give = want', 'public.ts'],
  ['D93: the lifetime total is not enforced', '      const give = Math.max(0, Math.min(want, perMinute - used, total - spent))', '      const give = Math.max(0, Math.min(want, perMinute - used))', 'public.ts'],
  ['D93: the lifetime total is not kept (only the minute)', "        sql.exec('INSERT INTO spent", "        if (false) sql.exec('INSERT INTO spent", 'public.ts'],
  ['D93: the budget is kept in memory only (a grant is not written)', "        sql.exec('INSERT INTO granted", "        if (false) sql.exec('INSERT INTO granted", 'public.ts'],
  ['D93: the session document carries the key', '  return { readOnly: true, tenant: mode.tenant, expiresAt: new Date(mode.expiresAt).toISOString(), notice: NOTICE }', '  return { readOnly: true, tenant: mode.tenant, expiresAt: new Date(mode.expiresAt).toISOString(), notice: NOTICE, key: (mode as { key?: string }).key } as PublicSession', 'public.ts'],
  ['D93: the per-IP limit is not enforced', '    if (!ip.success) return json(429', '    if (false) return json(429'],
  ['D93: a limiter that fails lets the request through', '.catch(() => ({ success: false }))', '.catch(() => ({ success: true }))'],
  ['D93: the budget is not enforced', '    if (!(await takeToken(env, mode, now))) {', '    if (false) {'],
  ['D93: the limiter counts per path, not per client', '.limit({ key: clientIp(req) })', '.limit({ key: path })'],
  ['D93: /api/v1/public answers while the mode is off', '  if (mode === null) return notFound()\n  if (req.method', '  if (mode === null) return json(200, { readOnly: true }, \'public\')\n  if (req.method'],
  ['D93: answers given the key are not marked', "    res.headers.set('x-viz-public', 'read')\n", ''],
]

// It edits gateway/src/index.ts in place: run it in a copy outside any git work tree
// (AGENTS.md: a mutant caught in a commit ships). The copy needs deploy/ (with node_modules),
// control/{src,openapi.json}, edge/src, dashboard/src and contracts/, which the tests import, and
// app/serve.json, which the tests and vitest.config.ts read.
try {
  execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: DEPLOY_DIR, stdio: 'pipe' })
  console.error('Refusing to mutate sources inside a git work tree. Copy the tree first (see above).')
  process.exit(2)
} catch {
  // Not a work tree (or no git): a copy. Go on.
}

const originals = new Map()
const results = []
try {
  for (const [name, from, to, file = 'index.ts'] of MUTANTS) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue
    const SRC = join(SRC_DIR, file)
    if (!originals.has(SRC)) originals.set(SRC, readFileSync(SRC, 'utf8'))
    const original = originals.get(SRC)
    if (!original.includes(from)) throw new Error(`mutant "${name}": text not found in ${file}`)
    // A function, so that `$` in a mutant's text is not read as a replacement pattern ("$`" is).
    writeFileSync(SRC, original.replace(from, () => to))
    let killed = false
    let failed = ''
    const dir = mkdtempSync(join(tmpdir(), 'viz-mutant-'))
    const out = join(dir, 'report.json')
    try {
      execFileSync('npx', ['vitest', 'run', '--maxWorkers=2', '--reporter=json', `--outputFile=${out}`, '--fsModuleCachePath', join(dir, 'cache')], { cwd: DEPLOY_DIR, stdio: 'ignore', timeout: 600_000 })
    } catch {
      // Only a test that ran and failed kills a mutant. A suite that crashed, hung or wrote no
      // report gave no result: reported as such and counted as not killed (rerun it).
      try {
        const report = JSON.parse(readFileSync(out, 'utf8'))
        const titles = report.testResults.flatMap((f) => f.assertionResults.filter((a) => a.status === 'failed').map((a) => a.title))
        killed = titles.length > 0
        failed = killed ? `${titles.length} failed, e.g. "${titles[0]}"` : '(no test failed: the suite did not load or run)'
      } catch {
        failed = '(NO RESULT: the suite did not finish; rerun)'
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
      writeFileSync(SRC, original)
    }
    results.push({ name, killed, failed })
    console.log(`${killed ? 'killed  ' : 'SURVIVED'} ${name}${failed ? ` — ${failed}` : ''}`)
  }
} finally {
  for (const [src, text] of originals) writeFileSync(src, text)
}
const survived = results.filter((r) => !r.killed)
console.log(`${results.length - survived.length} of ${results.length} killed`)
process.exit(survived.length ? 1 : 0)
