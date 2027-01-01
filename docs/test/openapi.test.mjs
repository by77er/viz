// /openapi.json (lib/openapi.mjs, D98, D124) and the tables that are made from it: the services' own documents as they are, every other
// route from lib/routes.mjs, and the two held to what the code routes, in both directions. Whether an answer is as it is described is
// held where the answers are made: query, edge, mcp, ruler and control pass every answer of their tests through test/document.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { blocks } from '../lib/generate.mjs'
import { combinedOpenApi, operations } from '../lib/openapi.mjs'
import { NOT_SERVED, ROUTES } from '../lib/routes.mjs'
import { loadFacts } from '../lib/sources.mjs'
import { documented } from './document.mjs'

const HERE = new URL('..', import.meta.url).pathname
const site = JSON.parse(readFileSync(join(HERE, 'site.json'), 'utf8'))
const openapi = JSON.parse(site.files['/openapi.json'].text)
const f = await loadFacts()
const all = operations(openapi)
const filled = (p) => p.replace(/\{[^}]+\}/g, 'x')
/** The ruler's schema `Problem` has another name here: the control plane has one of that name too. */
const renamed = (x) => JSON.parse(JSON.stringify(x).split('"#/components/schemas/Problem"').join('"#/components/schemas/RulerProblem"'))

test('the control plane\'s and the monitors\' documents are in it unchanged, and describe what those services route', () => {
  for (const [service, same] of [[f.control, (x) => x], [f.ruler, renamed]]) {
    for (const [p, v] of Object.entries(service.openapi.paths)) assert.deepEqual(openapi.paths[p], same(v), p)
    const routed = service.routes.map((r) => `${r.method} ${r.path}`).sort()
    assert.deepEqual(Object.entries(service.openapi.paths).flatMap(([p, item]) => Object.keys(item).filter((m) => m !== 'parameters').map((m) => `${m.toUpperCase()} ${p}`)).sort(), routed)
  }
  assert.deepEqual(openapi.webhooks, renamed(f.ruler.openapi.webhooks), 'what viz sends')
})

test('it has an operation for every path the gateway routes, and none for a path that is not routed', () => {
  const g = f.gateway
  const templated = Object.keys(openapi.paths).map((p) => new RegExp(`^${p.replace(/\{[^}]+\}/g, '[^/]+')}$`))
  // The paths of the gateway's tables, and one of each kind that it knows by a pattern.
  const routed = [g.mcpPath, ...f.mcp.prmPaths, ...g.mcpOauthPaths, ...g.controlOauthPaths, ...g.ingestPaths, ...g.queryPaths, ...g.signalQueryPaths, '/api/v1/label/x/values', '/api/v1/status/buildinfo', '/api/v1/status/tsdb', '/api/v1/status/cardinality', '/api/traces/x', '/api/v2/traces/x', '/api/search/tag/x/values', '/api/v2/search/tag/x/values', '/loki/api/v1/label/x/values', '/healthz']
  const described = (p) => templated.some((re) => re.test(p))
  assert.deepEqual(routed.filter((p) => !described(p)), Object.keys(NOT_SERVED), 'routed and not described: only what is always answered 404')
  for (const there of Object.values(NOT_SERVED)) assert.ok(described(there), there)
  assert.deepEqual(Object.keys(openapi.paths).filter((p) => g.routeOf(filled(p)) === null), [], 'described and not routed')
  // The agent API's routes and methods, as its own source lists them (mcp/src/rest.ts).
  assert.deepEqual(all.filter((o) => o.tag === 'agent').map((o) => `${o.method} ${o.path}`).sort(), f.mcp.restRoutes.map((r) => `${r.method} ${r.path}`).sort())
})

test('a key needs the scope that the service asks for, and a client of the MCP server finds the sign-in and its scopes', () => {
  const scopes = Object.fromEntries(all.map((o) => [`${o.method} ${o.path}`, o.scopes]))
  for (const p of f.gateway.ingestPaths) assert.deepEqual(scopes[`POST ${p}`], [f.gateway.ingestScope], p)
  for (const p of [...f.gateway.queryPaths, ...f.gateway.signalQueryPaths]) assert.deepEqual(scopes[`GET ${p}`], [f.gateway.queryScope], p)
  for (const r of f.control.routes) assert.deepEqual([...scopes[`${r.method} ${r.path}`]].sort(), [...r.scopes].sort(), `${r.method} ${r.path}`)
  for (const r of f.ruler.routes) assert.deepEqual(scopes[`${r.method} ${r.path}`], [r.scope], `${r.method} ${r.path}`)
  assert.deepEqual(all.filter((o) => o.scopes === null).map((o) => o.path), ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server', '/oauth/register', '/oauth/authorize', '/oauth/token', '/oauth/revoke', '/healthz'], 'no key')
  assert.deepEqual(openapi.paths[f.gateway.mcpPath].post.security, [{ apiKey: [] }, { oauth2: [] }])
  assert.deepEqual(Object.keys(openapi.components.securitySchemes.oauth2.flows.authorizationCode.scopes), f.oauth.scopes)
})

test('/mcp takes a message, or a list of as many as the server handles in one request', () => {
  const { oneOf } = openapi.paths['/mcp'].post.requestBody.content['application/json'].schema
  const most = Number(/export const MAX_BATCH_MESSAGES = (\d+)/.exec(readFileSync(join(HERE, '../mcp/src/mcp.ts'), 'utf8'))[1])
  assert.deepEqual(oneOf, [{ $ref: '#/components/schemas/JsonRpcMessage' }, { type: 'array', items: { $ref: '#/components/schemas/JsonRpcMessage' }, minItems: 1, maxItems: most }])
  assert.ok(openapi.paths['/mcp'].post.description.includes(`a list of at most ${most}.`))
})

test('each ingest path has the statuses it answers: 200 for OTLP and 204 for the others, 429 where the tenant can have a rate', () => {
  const statuses = Object.fromEntries(f.gateway.ingestPaths.map((p) => [p, Object.keys(openapi.paths[p].post.responses)]))
  const rated = f.limits.ingestRateFields.map((k) => k.replace(/_ingest_bytes_per_second$/, ''))
  assert.deepEqual(rated, ['trace', 'log'], 'a new rate: which paths does it answer 429 on?')
  for (const [p, got] of Object.entries(statuses)) {
    assert.deepEqual(got.filter((s) => s < '300'), [p.startsWith('/v1/') ? '200' : '204'], p)
    for (const s of ['404', '429']) assert.equal(got.includes(s), f.gateway.signalIngestPaths.includes(p), `${p}: ${s} is for traces and logs (contracts/BATCH.md)`)
    assert.ok(got.includes('503'), p)
  }
})

test('/healthz is described as contracts/health.ts has it: every field of the deployment and of a backend', () => {
  const contract = readFileSync(join(HERE, '../contracts/health.ts'), 'utf8')
  const fields = (name) => [...contract.split(`export interface ${name} {`)[1].split('\n}')[0].replace(/\/\*\*.*?\*\//gs, '').matchAll(/^  (\w+)(\??):/gm)].map(([, k, optional]) => [k, optional === ''])
  const { schemas } = openapi.components
  for (const status of ['200', '503']) assert.deepEqual(openapi.paths['/healthz'].get.responses[status].content['application/json'].schema, { $ref: '#/components/schemas/DeploymentHealth' })
  assert.deepEqual(schemas.DeploymentHealth.properties.backends, { type: 'object', additionalProperties: { $ref: '#/components/schemas/BackendHealth' } })
  for (const name of ['DeploymentHealth', 'BackendHealth']) {
    assert.ok(fields(name).length > 5, `${name} is read from the contract`)
    assert.deepEqual(Object.keys(schemas[name].properties).sort(), fields(name).map(([k]) => k).sort(), name)
    assert.deepEqual([...schemas[name].required].sort(), fields(name).filter(([, always]) => always).map(([k]) => k).sort(), name)
  }
})

test('the build stops where a generated client or a reader would be lost', () => {
  const origin = 'https://viz.test'
  const control = (change) => {
    const doc = structuredClone(f.control.openapi)
    change(doc)
    return () => combinedOpenApi(doc, f.ruler.openapi, origin)
  }
  const KEYS = '/api/v1/control/keys'
  assert.doesNotThrow(control(() => {}))
  for (const [change, why] of [
    [(d) => delete d.paths[KEYS].get.operationId, /no name of its own for GET \/api\/v1\/control\/keys/],
    [(d) => (d.paths[KEYS].get.operationId = 'query'), /no name of its own for GET \/api\/v1\/control\/keys/],
    [(d) => delete d.paths[KEYS].get.tags, /no group of the document has GET \/api\/v1\/control\/keys/],
    [(d) => (d.paths[KEYS].get.tags = ['accounts']), /no group of the document has GET/],
    [(d) => delete d.paths[KEYS].get.summary, /a summary is one short line/],
    [(d) => (d.paths[KEYS].get.summary = 'List '.repeat(30)), /a summary is one short line/],
    [(d) => (d.paths[KEYS].get.description = 'See D114.'), /cites viz's own records/],
    [(d) => (d.components.schemas.Key.description = 'As control/README.md has it.'), /cites viz's own records/],
    [(d) => (d.paths['/healthz'] = { get: {} }), /\/healthz is described twice/],
    [(d) => (d.components.schemas.Trace = { type: 'object' }), /components\.schemas\.Trace is defined twice/],
  ]) assert.throws(control(change), why, String(change))
})

test('the check that the services\' tests pass their answers through lets a true answer by, and names what the document does not have', async () => {
  const ask = (path, init) => new Request(`https://viz.test${path}`, init)
  const answer = (status, body, type = 'application/json') => new Response(body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body), { status, headers: body === undefined ? {} : { 'content-type': type } })
  const names = { status: 'success', data: ['job'] }
  const traces = { batches: [] }
  const ID = '/api/traces/0123456789abcdef0123456789abcdef'
  for (const [request, response] of [
    [ask('/api/v1/labels?start=1&timeout=5s'), answer(200, names)],
    [ask('/api/v1/labels?tenant=other'), answer(200, names)], // it changes nothing, which those tests are there to see
    [ask('/api/v1/labels'), answer(405, 'anything')], // what the document says of every path at once
    [ask(ID), answer(200, traces)],
    [ask(ID), answer(200, '\u0000', 'application/protobuf')],
    [ask(ID), answer(404, 'trace not found', 'text/plain; charset=utf-8')],
    [ask('/api/v1/write', { method: 'POST', body: '\u0000', headers: { 'content-type': 'application/x-protobuf' } }), answer(204)],
  ]) assert.equal(await documented(request, response), response)
  const undo = (body) => ask('/api/v1/monitors/silences/undo', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
  for (const [request, response, why] of [
    [ask('/api/v1/labels'), answer(418, names), /418 is not listed/],
    [ask('/api/v1/labels'), answer(200, names, 'text/plain'), /200: no text\/plain listed/],
    [ask('/api/v1/labels'), answer(200, { status: 'success' }), /200: \/: no "data"/],
    [ask('/api/v1/labels'), answer(200, { ...names, more: 1 }), /200: \/more is not described/],
    [ask('/api/v1/labels?most=5'), answer(200, names), /query parameter most is not listed/],
    [ask(ID), answer(404, { status: 'error' }), /404: no application\/json listed/],
    [undo({ undoToken: 'x', twice: true }), answer(200, { dryRun: false }), /the request that was accepted: \/twice is not described/],
  ]) await assert.rejects(documented(request, response), (e) => why.test(e.message) || assert.fail(`${why}: ${e.message}`))
})

/** The rows of a page's Markdown that are about a route: `{ methods, path, scope }`, by the section they stand in. */
const rowsOf = (page) =>
  site.files[page].text.split(/\n(?=#{2,3} )/).flatMap((part) => {
    const section = /\{#([\w-]+)\}/.exec(part)?.[1]
    return [...part.matchAll(/^\| `([^`]+)` \| ((?:GET|POST|PUT|PATCH|DELETE)(?:, POST)?) \| (.+) \|$/gm)].map(([, path, methods, rest]) => ({ section, methods: methods.split(', '), path, cells: rest.split(' | ') }))
  })

test('the Reference has every operation of the document once, with the scope it needs, and nothing else', () => {
  const rows = rowsOf('/docs/reference.md')
  const listed = rows.flatMap((r) => r.methods.map((m) => `${m} ${r.path}`))
  assert.deepEqual([...listed, 'GET /healthz'].sort(), all.map((o) => `${o.method} ${o.path}`).sort())
  assert.ok(site.files['/docs/reference.md'].text.includes('| `/healthz` |'), 'with the site\'s own addresses')
  for (const r of rows) {
    const { id, scopes, summary } = all.find((o) => o.path === r.path && o.method === r.methods[0])
    const own = ROUTES.find((x) => x.id === id)
    const want = own?.scopeAs ?? (scopes === null ? 'no key' : !scopes.length || scopes.length === f.control.scopes.length ? 'any' : scopes.map((s) => `\`${s}\``).join(', '))
    assert.deepEqual(r.cells.slice(1), [want], r.path)
    // The summary, or more words where it is too short for the page: they begin with it.
    assert.ok(own?.row ? own.row.startsWith(own.what) && r.cells[0] === own.row : r.cells[0].replaceAll('`', '') === summary, `${r.path}: ${r.cells[0]}`)
  }
  // Words of its own for a scope are for what every key may ask for: what it then needs depends on the tool.
  for (const r of ROUTES.filter((x) => x.scopeAs)) assert.equal(r.scope, 'any', r.id)
  // What a call cannot do without is in the row, since no other page names it.
  for (const r of ROUTES.filter((x) => x.tag === 'agent')) for (const x of r.params.filter((y) => y.needs)) assert.ok(r.row?.includes(`\`${x.name}\``), `${r.id} needs ${x.name}`)
  assert.throws(() => blocks({ ...f, openapi: { ...openapi, tags: [] } }, { tools: [] }, {})['routes-ingest'](), /nothing in the groups ingest/)
})

test('the Query page has each query route with what it needs and what it may also have, as the document has them', () => {
  const rows = rowsOf('/docs/query.md')
  assert.deepEqual(rows.map((r) => r.path).sort(), ROUTES.filter((r) => ['metrics', 'logs', 'traces'].includes(r.tag)).map((r) => r.path).sort())
  const names = (cell) => [...cell.replace(/\([^)]*\)/g, '').matchAll(/`([^`]+)`/g)].map((m) => m[1]).sort()
  for (const r of rows) {
    const { parameters = [] } = openapi.paths[r.path].get
    const inQuery = parameters.filter((x) => x.in === 'query' && x.name !== 'timeout')
    const [, needs, may] = r.cells
    assert.deepEqual([r.path, names(needs), names(may)], [r.path, inQuery.filter((x) => x.required).map((x) => x.name).sort(), inQuery.filter((x) => !x.required).map((x) => x.name).sort()])
    assert.equal(r.methods.includes('POST'), 'post' in openapi.paths[r.path])
  }
  const text = site.files['/docs/query.md'].text
  assert.match(text, /Every query path takes .* and a `timeout`/, 'which the tables leave out')
  // What viz does not have of an API stands in one sentence below its table.
  for (const tag of ['metrics', 'logs', 'traces']) {
    const lacks = ROUTES.filter((r) => r.tag === tag && r.not).map((r) => r.not)
    const said = /^Not supported: (.+)\.$/m.exec(blocks(f, { tools: [] }, {})[`query-${tag}`]())?.[1].split('; ') ?? []
    assert.deepEqual(said, [...new Set(lacks)], tag)
    if (said.length) assert.ok(text.includes(`Not supported: ${said.join('; ')}.`), tag)
  }
  // Words for the parameters that belong together name each one that a path may have, or the build stops.
  const plan = ROUTES.find((r) => r.id === 'plan')
  const words = plan.also
  try {
    plan.also = '`time` (now), or `start` and `end` together'
    assert.throws(() => blocks(f, { tools: [] }, {})['query-metrics'](), /plan: `also` names end, start, time, and the route may have end, lang, start, step, time/)
  } finally {
    plan.also = words
  }
})

test('the POST form of a query takes in its body what GET takes in the address, and nothing twice', () => {
  const both = Object.values(openapi.paths).filter((x) => x.get && x.post?.operationId === `${x.get.operationId}Post`)
  assert.equal(both.length, ROUTES.filter((r) => r.methods.length === 2).length)
  for (const { get, post } of both) {
    const [inQuery, inPath] = ['query', 'path'].map((where) => (get.parameters ?? []).filter((x) => x.in === where))
    assert.deepEqual(post.parameters ?? [], inPath, post.operationId)
    const { properties, required = [] } = post.requestBody.content['application/x-www-form-urlencoded'].schema
    assert.deepEqual([Object.keys(properties), required], [inQuery.map((x) => x.name), inQuery.filter((x) => x.required).map((x) => x.name)], post.operationId)
  }
})
