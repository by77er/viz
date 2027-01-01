#!/usr/bin/env node
// Mutation check for the gateway (AGENTS.md, "Tests must have teeth"): each mutant is one text
// replacement in gateway/src/index.ts, or in the file it names: gateway/src/site.ts (the public site,
// D98), gateway/src/health.ts (/healthz). The gateway's tests must fail with it. The source is
// restored after every mutant, also on failure.
//
//   node gateway/scripts/mutants.mjs [name substring]       (from deploy/, in a copy)
//   node gateway/scripts/mutants.mjs --check                (anywhere: lists the mutants whose text is not in
//                                                            their file exactly once; exits 1 if there is one)
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEPLOY_DIR } from '../../lib/common.mjs'

const SRC_DIR = join(DEPLOY_DIR, 'gateway', 'src')
const SITE = 'site.ts'
const HEALTH = 'health.ts'
const MUTANTS = [
  ['bootstrap accepts any token', 'if (token === null || !match) return json(401', 'if (false) return json(401'],
  ['bootstrap ignores the expiry', 'if (now >= secret.expiresAt) return', 'if (false) return'],
  ['bootstrap accepts a body or query string', "if (url.search !== '' || (await readCapped(req, 0)) === null) {", 'if (false) {'],
  ['bootstrap exists without the secret', 'if (!env.VIZ_BOOTSTRAP) return notFound()', "if (!env.VIZ_BOOTSTRAP) env = { ...env, VIZ_BOOTSTRAP: '{}' }"],
  ['no x-viz-route on forwarded answers', "out.headers.set('x-viz-route', backend)", '// header dropped'],
  ['the response body is buffered', 'const out = new Response(res.body, res)', 'const out = new Response(await res.arrayBuffer(), res)'],
  ['status text is dropped', 'const out = new Response(res.body, res)', 'const out = new Response(res.body, { status: res.status, headers: res.headers })'],
  ['a query prefix is too wide', "const QUERY_PREFIXES = ['/api/v1/label/', '/api/v1/status/']", "const QUERY_PREFIXES = ['/api/v1/label', '/api/v1/status/']"],
  ['control prefix matches /api/v1/controls', 'path.startsWith(`${CONTROL_ROOT}/`)', 'path.startsWith(CONTROL_ROOT)'],
  ['health: healthy when any Worker is', "status: found.every((b) => b.ok) ? 'healthy'", "status: found.some((b) => b.ok) ? 'healthy'", HEALTH],
  ['health: a Worker is asked for a public document instead (which needs none of its bindings)', 'https://gateway.internal${HEALTH_PATH}', 'https://gateway.internal/api/v1/control/openapi.json', HEALTH],
  ['health: the publisher is not asked', ", mcp: 'MCP', publisher: 'PUBLISHER' }", ", mcp: 'MCP' }", HEALTH],
  ['health: another release is not named', "    if (release === null || b.release === release) continue\n", '    continue\n', HEALTH],
  ['health: a Worker of another release is unhealthy (every deploy would be, half-way)', "status: found.every((b) => b.ok) ? 'healthy'", "status: found.every((b) => b.ok && b.release === release) ? 'healthy'", HEALTH],
  ['health: a missing binding is not named', "    if (b.missing?.length) out.push(`${name} lacks ${b.missing.join(', ')}`)\n    else if", '    if', HEALTH],
  ['health: a binding a Worker runs without is not named', "    if (b.absent?.length) out.push(`${name} runs without ${b.absent.join(', ')}`)\n", '', HEALTH],
  ['health: what was found is not kept (every call asks every Worker)', 'if (kept.found && age < KEPT_MS) return', 'if (false) return', HEALTH],
  ['health: what was found is kept for good', 'if (kept.found && age < KEPT_MS) return', 'if (kept.found) return', HEALTH],
  ['health: callers that come together each ask', 'if (kept.asking === null || Date.now() - kept.asking > TIMEOUT_MS + 1_000) break', 'break', HEALTH],
  ['health: a check that was cut off holds every later caller for good', 'if (kept.asking === null || Date.now() - kept.asking > TIMEOUT_MS + 1_000) break', 'if (kept.asking === null) break', HEALTH],
  ['health: one answer for every version (kept by isolate, not by env)', 'const isolate = new WeakMap<object, Kept>()', 'const one = new Map<string, Kept>()\nconst isolate = { get: (_: object) => one.get(\'x\'), set: (_: object, k: Kept) => void one.set(\'x\', k) }', HEALTH],
  ['health: all a Worker says of itself is passed on', '...(said ?? unsaid) }', "...(said ?? unsaid), ...(said ? { says: 'OAUTH_RL_TENANT: absent' } : {}) }", HEALTH],
  ['bootstrap answers a schema_too_new refusal with 500', '    if (/^schema_too_new/.test(message)) {', '    if (false) {'],
  ["a document inside the API's roots is accepted where no route exists today (m-4)", "p.startsWith('/') && !underApiRoot(p) && !underSiteRoot(p) && routeOf(p) === null", "p.startsWith('/') && !underSiteRoot(p) && routeOf(p) === null"],
  ["an exact root does not cover what lies under it (/mcp/x is the app's to take)", 'API_ROOTS.exact.some((p) => path === p || path.startsWith(`${p}/`))', 'API_ROOTS.exact.some((p) => path === p)'],
  ["a prefix root does not cover itself without its slash (/api is the app's to take)", 'API_ROOTS.prefixes.some((p) => path.startsWith(p) || `${path}/` === p)', 'API_ROOTS.prefixes.some((p) => path.startsWith(p))'],
  ['a throwing backend crashes the gateway', 'res = await env[BINDING[backend]].fetch(req)\n  } catch (e) {', 'res = await env[BINDING[backend]].fetch(req)\n  } catch (e) {\n    throw e'],
  ['a service\'s answer passes without nosniff', "  out.headers.set('X-Content-Type-Options', 'nosniff')\n", ''],
  ['the gateway\'s own JSON has no nosniff', "'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'x-viz-route': route", "'Cache-Control': 'no-store', 'x-viz-route': route"],
  ['monitors prefix matches /api/v1/monitorsx', 'path.startsWith(`${MONITORS_ROOT}/`)', 'path.startsWith(MONITORS_ROOT)'],
  ['/mcp matched as a prefix (/mcpx, /mcp/x reach the agent surface)', 'if (path === MCP_PATH || path === AGENT_ROOT', 'if (path.startsWith(MCP_PATH) || path === AGENT_ROOT'],
  ['agent prefix matches /api/v1/agents', 'path.startsWith(`${AGENT_ROOT}/`)', 'path.startsWith(AGENT_ROOT)'],
  ['the ruler is left out of /healthz', " ruler: 'RULER', mcp: 'MCP', publisher:", " mcp: 'MCP', publisher:", HEALTH],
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
  // D137: schemes, and what /healthz costs
  ['D137: HSTS on an alias host too', "url.origin === origin && !url.hostname.endsWith('.workers.dev')", "!url.hostname.endsWith('.workers.dev')"],
  ['D137: HSTS on a workers.dev name', "url.origin === origin && !url.hostname.endsWith('.workers.dev')", 'url.origin === origin'],
  ['D137: no HSTS', '  if (saysHsts(url, origin)) res', '  if (false) res'],
  ['D137: HSTS for the whole zone', "const HSTS = 'max-age=86400'", "const HSTS = 'max-age=86400; includeSubDomains'"],
  ['D137: plain http is served', '  if (refused) return refused\n', ''],
  ['D137: a loopback host is refused like any other', "if (url.protocol !== 'http:' || LOOPBACK.has(url.hostname)) return null", "if (url.protocol !== 'http:') return null"],
  ['D137: the API is redirected over plain http, not refused', 'if (credential || underApiRoot(url.pathname) || (req', 'if (credential || (req'],
  ['D137: a page asked with a credential is redirected over plain http', 'if (credential || underApiRoot(url.pathname) || (req', 'if (underApiRoot(url.pathname) || (req'],
  ['D137: a cookie counts as a credential over plain http', "const credential = req.headers.has('Authorization')\n", "const credential = req.headers.has('Authorization') || req.headers.has('Cookie')\n"],
  // D75: hosts
  ['D75: a data path is redirected on vis', '  if (isDataPath(url.pathname) || isAliasMcpPath(url.pathname)) {', '  if (isAliasMcpPath(url.pathname)) {'],
  // D102: /mcp and its metadata are served on an alias, the authorization server is not
  ['D102: /mcp redirected on vis', 'return path === MCP_PATH || MCP_OAUTH_PATHS.has(path)', 'return MCP_OAUTH_PATHS.has(path)'],
  ['D102: the authorization server served on vis', 'return path === MCP_PATH || MCP_OAUTH_PATHS.has(path)', 'return path === MCP_PATH || MCP_OAUTH_PATHS.has(path) || CONTROL_OAUTH_PATHS.has(path)'],
  ['D75: OAuth (and its metadata) served on vis', "  return r === 'ingest' || r === 'query' || RULER_PATHS.has(path)", "  return r === 'ingest' || r === 'query' || RULER_PATHS.has(path) || CONTROL_OAUTH_PATHS.has(path) || MCP_OAUTH_PATHS.has(path)"],
  ['D75: the redirect drops the query string', 'const location = `${origin}${url.pathname}${url.search}`', 'const location = `${origin}${url.pathname}`'],
  ['D75: 302 instead of 308 (POST may become GET)', "return json(308, { status: 'moved', error: `${url.host} has moved", "return json(302, { status: 'moved', error: `${url.host} has moved"],
  ['D75: 301 instead of 308 (POST may become GET)', "return json(308, { status: 'moved', error: `${url.host} has moved", "return json(301, { status: 'moved', error: `${url.host} has moved"],
  ['D116: an unusable alias configuration answered 500 (OpenTelemetry senders drop that)', "return json(503, { status: 'error', errorType: 'unavailable', error: 'the gateway\\'s host", "return json(500, { status: 'error', errorType: 'unavailable', error: 'the gateway\\'s host"],
  ['D75: no Deprecation header on vis', "    res.headers.set('Deprecation', `@${alias.deprecated}`)\n", ''],
  ['D75: Link names the old host', "res.headers.append('Link', `<${origin}${url.pathname}>", "res.headers.append('Link', `<${url.origin}${url.pathname}>"],
  ['D75: Link replaces a backend\'s own Link', "res.headers.append('Link'", "res.headers.set('Link'"],
  ['D75: any non-canonical host is treated as an alias', 'if (alias && origin !== null && url.host !== new URL(origin).host) return onAlias(req, env, url, alias, origin)', 'if (origin !== null && url.host !== new URL(origin).host) return onAlias(req, env, url, alias ?? { host: url.hostname, deprecated: 0 }, origin)'],
  ['D75: unreadable aliases are taken as none', '  const aliases = hostAliases(env.VIZ_HOST_ALIASES)', '  const aliases = hostAliases(env.VIZ_HOST_ALIASES) ?? []'],
  // D75 with D74: the app is served on the canonical host only
  ['D75×D74: the app\'s documents are served on the alias', 'if (alias && origin !== null && url.host !== new URL(origin).host) return onAlias(req, env, url, alias, origin)', 'if (alias && origin !== null && url.host !== new URL(origin).host && appDocument(req, env, url.pathname) === null) return onAlias(req, env, url, alias, origin)'],
  ['D75×D74: a document on a host that may be an alias is served when the aliases are unreadable', '    if (origin === null || url.host !== new URL(origin).host) {', '    if ((origin === null || url.host !== new URL(origin).host) && appDocument(req, env, url.pathname) === null) {'],
  ['D75×D74: the app is routed before the hosts (documents and a missing asset never redirected)', '  const aliases = hostAliases(env.VIZ_HOST_ALIASES)', "  if (routeOf(url.pathname) === null) return appDocument(req, env, url.pathname) ?? notFound()\n  const aliases = hostAliases(env.VIZ_HOST_ALIASES)"],
  // The web app (D74): the documents, and what every other path gets
  ['app: an unknown path is answered with the document (a single-page fallback: an unknown API path, a missing asset get HTML)', '    if (doc === null) return notFound()', "    if (doc === null) return appOf(env) && req.method === 'GET' ? new Response(appOf(env)!.document, { headers: appOf(env)!.headers }) : notFound()"],
  ['app: only an unknown path under /api/ keeps the JSON 404; any other unknown path gets the document', '    if (doc === null) return notFound()', "    if (doc === null) return appOf(env) && req.method === 'GET' && !path.startsWith('/api') ? new Response(appOf(env)!.document, { headers: appOf(env)!.headers }) : notFound()"],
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
  ['app: a VIZ_APP that names an API path as a document is accepted', " && p.startsWith('/') && !underApiRoot(p) && !underSiteRoot(p) && routeOf(p) === null)) return null", " && p.startsWith('/') && !underSiteRoot(p))) return null"],
  ['app: HEAD of a document answers with the body', "  return new Response(req.method === 'HEAD' ? null : app.document, { status: 200, headers })", '  return new Response(app.document, { status: 200, headers })'],
  ['app: any If-None-Match gets 304 (a page holding another build is told it is current)', "    return tag === '*' || tag === etag || tag === `W/${etag}`", '    return true'],
  ['app: a revalidation never gets 304', "  if (matchesEtag(req.headers.get('If-None-Match'), app.etag)) return new Response(null, { status: 304, headers })\n", ''],
  ['app: a weakened entity tag (a compressing proxy) is not recognised', "    return tag === '*' || tag === etag || tag === `W/${etag}`", "    return tag === '*' || tag === etag"],
  // D107: a document another site may open in a window and wait for.
  ['app: the approval page carries the opener policy (a client that waits for its window is cut off)', "  if (app.keepsOpener.has(path)) headers.delete('Cross-Origin-Opener-Policy')\n", ''],
  ['app: every document goes without the opener policy', '  if (app.keepsOpener.has(path)) headers.delete(', '  if (app.documents.has(path)) headers.delete('],
  ['app: the approval page loses its policy with the opener policy', "  if (app.keepsOpener.has(path)) headers.delete('Cross-Origin-Opener-Policy')\n", "  if (app.keepsOpener.has(path)) for (const h of ['Cross-Origin-Opener-Policy', 'Content-Security-Policy']) headers.delete(h)\n"],
  ['app: the approval page may be framed', "  if (app.keepsOpener.has(path)) headers.delete('Cross-Origin-Opener-Policy')\n", "  if (app.keepsOpener.has(path)) for (const h of ['Cross-Origin-Opener-Policy', 'X-Frame-Options']) headers.delete(h)\n"],
  ['app: a VIZ_APP whose opener list names something else is taken', '    if (!Array.isArray(keepsOpener) || !keepsOpener.every((p) => (v.documents as unknown[]).includes(p))) return null\n', ''],
  ['app: the document carries no entity tag', "  headers.set('ETag', app.etag)\n", ''],
  ['app: documents answer without x-viz-route', "  headers.set('x-viz-route', 'app')\n", ''],
  // The public site (D98), in gateway/src/site.ts unless it says index.ts. G1-G8 are the first review's; the rest came with the
  // review of D98 (design/REVIEW.md: S2-S6, and design R6).
  ['site G1: Markdown is preferred whenever it is listed at all', "return qualityOf(accept, 'text/markdown') > qualityOf(accept, 'text/html')", "return qualityOf(accept, 'text/markdown') > 0", SITE],
  ['site G2: negotiation off (Markdown never answered by Accept)', "  if (!accept) return false\n  return qualityOf(accept, 'text/markdown')", "  if (!accept || accept) return false\n  return qualityOf(accept, 'text/markdown')", SITE],
  ['site G3: the page policy allows inline script', "script-src 'self'; img-src", "script-src 'self' 'unsafe-inline'; img-src", SITE],
  ['site G4: the page policy loses frame-ancestors', "; form-action 'none'; frame-ancestors 'none'\"", "; form-action 'none'\"", SITE],
  ['site G5: underSiteRoot ignores the exact paths', ' || PATHS.exact.includes(path)', '', SITE],
  ['site G6: / does not vary by Accept for a browser (index.ts)', '{ ...negotiatedDocumentHeaders(path), ', '{ '],
  ['site G7: a route table is exported by name, which workerd refuses as an entrypoint (index.ts)', 'export const ROUTE_TABLES = {', "export const MCP_PATH_NAME = '/mcp'\nexport const ROUTE_TABLES = {"],
  ['site G8: a VIZ_APP may name a document inside the site (index.ts)', '!underApiRoot(p) && !underSiteRoot(p) && routeOf(p) === null', '!underApiRoot(p) && routeOf(p) === null'],
  ['site S2: any If-None-Match gets 304', "    return tag === '*' || tag === etag || tag === `W/${etag}`", '    return true', SITE],
  ['site S2: the origin is the request\'s host, not PUBLIC_URL (index.ts)', '    const site = siteResponse(req, path, origin)', '    const site = siteResponse(req, path, url.origin)'],
  ['site S2: / answers Markdown to any method', "    if ((req.method !== 'GET' && req.method !== 'HEAD') || !prefersMarkdown(req.headers.get('Accept'))) return null", "    if (!prefersMarkdown(req.headers.get('Accept'))) return null", SITE],
  ['site S2: a 304 does not vary by Accept', "  if (matches(req.headers.get('If-None-Match'), etag)) return new Response(null, { status: 304, headers })", "  if (matches(req.headers.get('If-None-Match'), etag)) { headers.delete('Vary'); return new Response(null, { status: 304, headers }) }", SITE],
  ['site S3: no preflight (OPTIONS is 405)', "  if (req.method === 'OPTIONS' && 'Access-Control-Allow-Origin' in HEADERS[file.kind]) {", '  if (false) {', SITE],
  ['site S3: the preflight does not allow If-None-Match', "'Access-Control-Allow-Headers': 'Content-Type, If-None-Match, Accept'", "'Access-Control-Allow-Headers': 'Content-Type, Accept'", SITE],
  ['site S3: a page answers a preflight too', "  if (req.method === 'OPTIONS' && 'Access-Control-Allow-Origin' in HEADERS[file.kind]) {", "  if (req.method === 'OPTIONS') {", SITE],
  ['site S4: a stage serves the canonical robots.txt', "    else if (path === '/robots.txt') out =", "    else if (false) out =", SITE],
  ['site S4: no noindex off the canonical origin', "const NOINDEX = { 'X-Robots-Tag': 'noindex' }", 'const NOINDEX = {}', SITE],
  ['site S4: a stage rewrites the canonical link to itself', '  return text.split(CANONICAL).map((part) => part.split(DATA.origin).join(origin)).join(CANONICAL)', '  return text.split(DATA.origin).join(origin)', SITE],
  ['site S4: the twin\'s canonical Link names the stage', "headers.set('Link', `<${DATA.origin}${path.slice(0, -3)}>; rel=\"canonical\"", "headers.set('Link', `<${origin}${path.slice(0, -3)}>; rel=\"canonical\"", SITE],
  ['site S5: the files carry no policy', "const FILE = { 'Content-Security-Policy': FILE_CSP, 'X-Frame-Options': 'DENY' }", 'const FILE = {}', SITE],
  ['site S5: the files\' policy is not sandboxed', "\"default-src 'none'; frame-ancestors 'none'; sandbox\"", "\"default-src 'none'; frame-ancestors 'none'\"", SITE],
  ['site S6: an answer chosen by Accept is public', "export const NEGOTIATED_CACHE = 'private, max-age=300'", "export const NEGOTIATED_CACHE = 'public, max-age=300'", SITE],
  ['site S6: an answer chosen by Accept keeps its file\'s caching', "  if (negotiated) headers.set('Cache-Control', NEGOTIATED_CACHE)\n", '', SITE],
  ['site R6: no HTML 404 (a browser gets JSON)', "  if ((req.method !== 'GET' && req.method !== 'HEAD') || !prefersHtml(req.headers.get('Accept'))) return null", '  return null', SITE],
  ['site R6: the HTML 404 for anyone (curl gets HTML)', "  if ((req.method !== 'GET' && req.method !== 'HEAD') || !prefersHtml(req.headers.get('Accept'))) return null", "  if (req.method !== 'GET' && req.method !== 'HEAD') return null", SITE],
  ['site R6: the 404 draws the asked path unescaped', "    .replace('<!--viz:path-->', escapeHtml(shown))", "    .replace('<!--viz:path-->', shown)", SITE],
  ['site R6: the 404 may be cached', "...HEADERS.page, 'Cache-Control': 'no-store'", '...HEADERS.page', SITE],
  ['site N1: the 404 names the nearest page by its path', "escapeHtml(DATA.notFound.titles[near] ?? near)", 'escapeHtml(near)', SITE],
  // The address that an error gives as its `type` (contracts/site.json `problems`).
  ['site P1: the address of an error is a 404', '  if (row !== undefined) {', '  if (false) {', SITE],
  ['site P2: a name that every object has passes for a code (toString)', '  return Object.hasOwn(DATA.problems, code) ? DATA.problems[code] : undefined', '  return DATA.problems[code]', SITE],
  ['site P3: a browser keeps the redirect for good', "status: 302, headers: { Location: row, 'Cache-Control': 'public, max-age=300'", "status: 301, headers: { Location: row, 'Cache-Control': 'public, max-age=31536000, immutable'", SITE],
  ['site P4: the 404 of an unknown code does not offer the page of the errors', 'path.startsWith(PATHS.problems.prefix) ? PATHS.problems.page : nearestPage(path)', 'nearestPage(path)', SITE],
  ['site P6: the app\'s pages of a stage are for indexing', "...crawlerHeaders(origin) })) doc.headers", '})) doc.headers'],
  ['site P5: the address of an error answers any method', "    if (req.method !== 'GET' && req.method !== 'HEAD') return wrongMethod(path, elsewhereHeaders)\n    return new Response(null, { status: 302", "    return new Response(null, { status: 302", SITE],
  ['site R6: the 404 is a 200', '  return new Response(req.method === \'HEAD\' ? null : text, { status: 404, headers })', '  return new Response(req.method === \'HEAD\' ? null : text, { status: 200, headers })', SITE],
  ['site: a page is served without nosniff', "'X-Content-Type-Options': 'nosniff', 'x-viz-route': 'site', ...HEADERS[file.kind]", "'x-viz-route': 'site', ...HEADERS[file.kind]", SITE],
  ['site: the body cache is keyed by path only (a stage\'s body reaches the canonical host)', '  const key = `${origin} ${path}`', '  const key = path', SITE],
]

// It edits gateway/src/index.ts in place: run it in a copy outside any git work tree
// (AGENTS.md: a mutant caught in a commit ships). The copy needs deploy/ (with node_modules),
// control/{src,openapi.json}, edge/src, shard/src, dashboard/src and contracts/, which the tests import,
// and app/serve.json and docs/site.json, which the tests, the sources and vitest.config.ts read.
const FILES = ['index.ts', SITE, HEALTH]
const originals = Object.fromEntries(FILES.map((f) => [f, readFileSync(join(SRC_DIR, f), 'utf8')]))
// Every mutant's text must be in its file exactly once, before anything runs: a mutant that no longer applies is reported, never skipped.
const stale = MUTANTS.filter(([, from, , file = 'index.ts']) => originals[file].split(from).length !== 2)
if (stale.length || process.argv[2] === '--check') {
  for (const [name, , , file = 'index.ts'] of stale) console.log(`NOT APPLIED  ${name} (its text is not in ${file} exactly once)`)
  console.log(`${MUTANTS.length - stale.length} of ${MUTANTS.length} mutants apply`)
  process.exit(stale.length ? 1 : 0)
}
try {
  execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: DEPLOY_DIR, stdio: 'pipe' })
  console.error('Refusing to mutate sources inside a git work tree. Copy the tree first (see above).')
  process.exit(2)
} catch {
  // Not a work tree (or no git): a copy. Go on.
}

/** Runs the gateway's suite: whether it passed, whether a test that ran failed, and in words. */
const suite = () => {
  const dir = mkdtempSync(join(tmpdir(), 'viz-mutant-'))
  const out = join(dir, 'report.json')
  try {
    // A module cache of its own per run (AGENTS.md): a shared one can serve the previous mutant's code.
    execFileSync('npx', ['vitest', 'run', '--maxWorkers=2', `--fsModuleCachePath=${join(dir, 'cache')}`, '--reporter=json', `--outputFile=${out}`], { cwd: DEPLOY_DIR, stdio: 'ignore', timeout: 600_000 })
    return { ok: true, killed: false, failed: '' }
  } catch {
    // Only a test that ran and failed kills a mutant. A suite that crashed, hung or wrote no
    // report gave no result: reported as such and counted as not killed (rerun it).
    try {
      const report = JSON.parse(readFileSync(out, 'utf8'))
      const titles = report.testResults.flatMap((f) => f.assertionResults.filter((a) => a.status === 'failed').map((a) => a.title))
      if (titles.length) return { ok: false, killed: true, failed: `${titles.length} failed, e.g. "${titles[0]}"` }
      const why = report.testResults.find((f) => f.message)?.message.split('\n')[0] ?? ''
      return { ok: false, killed: false, failed: `(no test failed: the suite did not load or run) ${why}`.trim() }
    } catch {
      return { ok: false, killed: false, failed: '(NO RESULT: the suite did not finish; rerun)' }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// The suite must pass before the first mutant: a test that fails anyway, or cannot start, says nothing about any of them.
const unmutated = suite()
if (!unmutated.ok) {
  console.error(`the unmutated tests fail: ${unmutated.failed}`)
  process.exit(2)
}
const results = []
try {
  for (const [name, from, to, file = 'index.ts'] of MUTANTS) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue
    const original = originals[file]
    writeFileSync(join(SRC_DIR, file), original.replace(from, () => to)) // literal: a $& in a replacement is text, not the match
    const { killed, failed } = suite()
    results.push({ name, killed, failed })
    console.log(`${killed ? 'killed  ' : 'SURVIVED'} ${name}${failed ? ` — ${failed}` : ''}`)
  }
} finally {
  for (const f of FILES) writeFileSync(join(SRC_DIR, f), originals[f])
}
const survived = results.filter((r) => !r.killed)
console.log(`${results.length - survived.length} of ${results.length} killed`)
process.exit(survived.length ? 1 : 0)
