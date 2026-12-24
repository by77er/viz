// /openapi.json: one OpenAPI 3.1 document for every HTTP API of viz (D98, D124). Three parts make it: the control plane's own document
// and the monitors' (control/openapi.json and ruler/openapi.json, which those services serve and test), and lib/routes.mjs for the
// routes that no service describes. Paths, parameters and schemas of the first two are taken as they are; what is evened out so that
// one document reads as one: every operation has a name, a group and the scopes that open it, a summary is one short line, and a
// description does not cite viz's own records, which its reader does not have.
//
// `operations(document)` reads the same document back as a list, and that list is the Reference's tables: a route is in both or in
// neither (test/drift.test.mjs holds the document to the services' own route tables).
import { ROUTES, SCHEMAS } from './routes.mjs'

const METHODS = ['get', 'post', 'put', 'patch', 'delete']

/** The groups, in the Reference's order. `section` is the heading of the Reference that lists the group. */
export const TAGS = [
  { name: 'ingest', section: 'ingest', description: 'Metrics, logs and traces in' },
  { name: 'metrics', section: 'query', description: 'Prometheus\' HTTP API' },
  { name: 'traces', section: 'query', description: 'Tempo\'s HTTP API. Its answers have no envelope and its errors are text' },
  { name: 'logs', section: 'query', description: 'Loki\'s HTTP API. Its errors are text' },
  { name: 'keys', section: 'control', description: 'API keys' },
  { name: 'dashboards', section: 'control', description: 'Dashboards and their revisions' },
  { name: 'proposals', section: 'control', description: 'Changes that wait for a person' },
  { name: 'settings', section: 'control', description: 'The settings of the tenant' },
  { name: 'audit', section: 'control', description: 'Who changed what' },
  { name: 'connections', section: 'control', description: 'AI agents that signed in' },
  { name: 'monitors', section: 'monitors', description: 'Monitors, their alerts and backtests' },
  { name: 'groups', section: 'monitors', description: 'Rule groups and rule files' },
  { name: 'silences', section: 'monitors', description: 'Silences' },
  { name: 'notifier', section: 'monitors', description: 'Where alerts go' },
  { name: 'prometheus', section: 'monitors', description: 'Rules and alerts, as Prometheus answers them' },
  { name: 'agent', section: 'agent', description: 'The MCP server\'s tools as JSON' },
  { name: 'mcp', section: 'mcp', description: 'The MCP server' },
  { name: 'sign-in', section: 'mcp', description: 'OAuth 2.1 for MCP clients' },
  { name: 'health', section: 'site', description: 'No key needed' },
]

/** The group of a control plane operation, by the first part of its path below /api/v1/control/. */
const CONTROL_TAGS = { whoami: 'keys', keys: 'keys', dashboards: 'dashboards', proposals: 'proposals', settings: 'settings', audit: 'audit', oauth: 'connections' }

/** Summaries that say it better for a reader who has only this list, by operation. One for an operation that is gone fails the build. */
const SUMMARIES = {
  GET_whoami: 'What this key is: its tenant, its name and its scopes',
  POST_oauth_approve: 'Allow a client that asks to sign in',
  GET_oauth_grants: 'List connections (OAuth grants)',
  GET_oauth_grants_grant: 'One connection',
  POST_oauth_grants_grant_revoke: 'End a connection',
  listMonitors: 'List monitors',
  backtest: 'Try a rule on the past, before it exists',
  backtestMonitor: 'Try a saved monitor on the past',
  exportRuleFile: 'All groups as a Prometheus rule file (YAML)',
  prometheusRules: 'Rules, as Prometheus lists them',
  prometheusAlerts: 'Alerts that are pending or firing, as Prometheus lists them',
}
/** The first clause of a summary: what follows a colon, a semicolon or a full stop belongs to the description. */
const firstClause = (s) => s.split(/(?:[:;]| \(YAML,|\.) /)[0].replace(/\.$/, '')

/** viz's own records, cited in a service's description: the citation goes and the sentence stays. */
const CITED = [
  [/ \((?:design )?D\d{2,3}\)/g, ''],
  [/; (?:design )?D\d{2,3}\)/g, ')'],
  [/ \((?:contract version \d+|design §[\d.]+|(?:contracts|anomaly|control|ruler|edge|query)\/[^)]*)\)/g, ''],
  ['on the data path within the bound stated in the README (edge cache plus KV propagation)', 'everywhere else usually within a minute'],
  ['The YAML subset documented in ruler/README.md: no anchors', 'YAML without anchors'],
]
export const INTERNAL = /\bD\d{2,3}\b|README|DESIGN\.md|DECISIONS|contract version|contracts\/|design §/
const uncited = (text) => CITED.reduce((t, [from, to]) => t.replaceAll(from, to), text)

/** Every string of a value, changed. */
const strings = (v, f) => (typeof v === 'string' ? f(v) : Array.isArray(v) ? v.map((x) => strings(x, f)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strings(x, f)])) : v)

const scopesOf = (op) => op['x-scopes'] ?? [...new Set((op.security ?? []).flatMap((s) => s.apiKey ?? []))]

/** The operations of lib/routes.mjs, as OpenAPI writes them. */
function ownPaths() {
  const paths = {}
  for (const r of ROUTES) {
    const params = r.params.map(({ name, in: where, description, schema, needs, gives }) => ({ name, in: where, required: where === 'path' || needs === true, description: `${description}${gives && !/ when left out/.test(description) ? ` Left out: ${gives.replace(/`/g, '')}.` : ''}`, schema }))
    const op = {
      summary: r.what.replace(/`/g, ''),
      ...(r.more || r.not ? { description: [r.more, r.not ? `Not supported: ${r.not.replace(/`/g, '')}.` : ''].filter(Boolean).join(' ') } : {}),
      tags: [r.tag],
      // A key as Bearer; the MCP endpoint also takes a token from the sign-in. A route without a scope needs neither.
      security: r.scope === null ? [] : r.id === 'mcp' ? [{ apiKey: [] }, { oauth2: [] }] : [{ apiKey: r.scope === 'any' ? [] : [r.scope] }],
      ...(r.scope === null || r.scope === 'any' ? {} : { 'x-scopes': [r.scope] }),
    }
    for (const method of r.methods) {
      const form = method === 'POST' && r.methods.length > 1
      const fields = form ? params.filter((p) => p.in === 'query') : []
      const inUrl = form ? params.filter((p) => p.in !== 'query') : params
      ;(paths[r.path] ??= {})[method.toLowerCase()] = {
        operationId: form ? `${r.id}Post` : r.id,
        ...op,
        ...(form ? { description: `${op.description ? `${op.description} ` : ''}The same as GET, with the parameters in the body.` } : {}),
        ...(inUrl.length ? { parameters: inUrl } : {}),
        ...(r.requestBody ? { requestBody: r.requestBody } : {}),
        ...(form ? { requestBody: { content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', ...(fields.some((x) => x.required) ? { required: fields.filter((x) => x.required).map((x) => x.name) } : {}), properties: Object.fromEntries(fields.map((x) => [x.name, { ...x.schema, description: x.description }])) } } } } } : {}),
        responses: r.answers,
      }
    }
  }
  return paths
}

/** A service's document with its operations evened out: one tag, its scopes, a short summary (the long one moves to the description). */
function evened(doc, tagOf) {
  const out = strings(doc, uncited)
  for (const [path, item] of Object.entries(out.paths)) {
    for (const [method, op] of Object.entries(item)) {
      if (!METHODS.includes(method)) continue
      const whole = op.summary
      const summary = SUMMARIES[op.operationId] ?? firstClause(whole)
      const description = [whole.length > summary.length && whole.startsWith(summary) ? `${whole.replace(/\.$/, '')}.` : '', op.description ?? ''].filter(Boolean).join(' ')
      const { operationId, summary: _s, description: _d, tags, ...rest } = op
      item[method] = { operationId, summary, ...(description ? { description } : {}), tags: tags?.length ? [tags[0]] : [tagOf(path)], 'x-scopes': scopesOf(op), ...rest }
    }
  }
  return out
}

/** The document as a list, in the order of `TAGS` and then of the document: what the Reference prints. */
export function operations(document) {
  const all = Object.entries(document.paths).flatMap(([path, item]) =>
    METHODS.filter((m) => item[m]).map((m) => ({ method: m.toUpperCase(), path, id: item[m].operationId, tag: item[m].tags[0], summary: item[m].summary, scopes: item[m]['x-scopes'] ?? null, open: item[m].security?.length === 0 })),
  )
  return TAGS.flatMap((t) => all.filter((o) => o.tag === t.name))
}

/** The whole document. `control` and `ruler` are the services' documents as they are committed. */
export function combinedOpenApi(control, ruler, origin) {
  const c = evened(control, (path) => CONTROL_TAGS[path.split('/')[4]])
  // Both services have a schema named Problem, for different things: the monitors' becomes FieldProblem.
  const r = evened(JSON.parse(JSON.stringify(ruler).split('"#/components/schemas/Problem"').join('"#/components/schemas/FieldProblem"')), () => 'monitors')
  r.components.schemas = Object.fromEntries(Object.entries(r.components.schemas).map(([k, v]) => [k === 'Problem' ? 'FieldProblem' : k, v]))
  const paths = {}
  for (const part of [ownPaths(), c.paths, r.paths]) {
    for (const [k, v] of Object.entries(part)) {
      if (paths[k]) throw new Error(`openapi: ${k} is described twice`)
      paths[k] = v
    }
  }
  const components = {}
  for (const part of ['schemas', 'parameters', 'responses']) {
    components[part] = {}
    for (const from of [part === 'schemas' ? SCHEMAS : {}, c.components[part] ?? {}, r.components[part] ?? {}]) {
      for (const [k, v] of Object.entries(from)) {
        if (components[part][k] && JSON.stringify(components[part][k]) !== JSON.stringify(v)) throw new Error(`openapi: components.${part}.${k} is defined twice, differently`)
        components[part][k] = v
      }
    }
  }
  const document = {
    openapi: '3.1.0',
    info: {
      title: 'viz',
      version: control.info.version,
      description: `Every HTTP API of viz, at one address. A key (viz_…) goes into every request as "Authorization: Bearer <key>", and it alone decides whose data the request reads or writes. "x-scopes" lists the scopes that open an operation: any one of them is enough. Any path can also answer 502 (JSON, errorType "unavailable") when a part of viz did not answer: try again. Documentation: ${origin}/docs. For agents: ${origin}/llms.txt.`,
    },
    servers: [{ url: origin }],
    externalDocs: { description: 'viz documentation', url: `${origin}/docs` },
    tags: TAGS.map(({ name, description }) => ({ name, description })),
    paths,
    components: {
      ...components,
      securitySchemes: {
        apiKey: { type: 'http', scheme: 'bearer', description: `A key, viz_<16 letters and digits>_<40 letters and digits>. The paths that take data, the query paths and the monitors' also take it as the password of Basic auth. Scopes: ${origin}/docs/keys-and-scopes.` },
        oauth2: { type: 'oauth2', description: 'For MCP clients, on /mcp: a code with PKCE (S256). A client finds everything from the 401 of /mcp.', flows: { authorizationCode: { authorizationUrl: `${origin}/oauth/authorize`, tokenUrl: `${origin}/oauth/token`, refreshUrl: `${origin}/oauth/token`, scopes: {} } } },
      },
    },
  }
  // What a reader of the document relies on, held here so that a service's change cannot take it away unnoticed.
  const listed = operations(document)
  const count = Object.values(paths).flatMap((item) => METHODS.filter((m) => item[m])).length
  if (listed.length !== count) throw new Error(`openapi: ${count - listed.length} operations have a tag that is not in TAGS`)
  const twice = listed.map((o) => o.id).filter((id, i, a) => !id || a.indexOf(id) !== i)
  if (twice.length) throw new Error(`openapi: an operation without a name of its own (${twice.join(', ')})`)
  for (const id of Object.keys(SUMMARIES)) if (!listed.some((o) => o.id === id)) throw new Error(`openapi: SUMMARIES has words for ${id}, which no service has`)
  const cited = JSON.stringify(document).match(new RegExp(`.{0,60}(?:${INTERNAL.source}).{0,40}`))
  if (cited) throw new Error(`openapi: a description cites viz's own records, which its reader does not have: …${cited[0]}…`)
  return document
}
