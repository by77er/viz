// /openapi.json: one OpenAPI 3.1 document for every HTTP API of viz (D98, D124). Three parts make it: the control plane's own document
// and the monitors' (control/openapi.json and ruler/openapi.json, which those services hold their answers to), taken as they are, and
// lib/routes.mjs for the routes that no service describes.
//
// `operations(document)` reads the finished document back as a list. That list is the Reference's tables and the Query page's
// (lib/generate.mjs): a route is on the page and in the document, or in neither.
import { OAUTH_SCOPE_WORDS } from '../../contracts/oauth.ts'
import { ROUTES, SCHEMAS } from './routes.mjs'

const METHODS = ['get', 'post', 'put', 'patch', 'delete']

/** The groups of lib/routes.mjs, those before the services' groups and those after them. The services' documents name their own. */
const FIRST = [
  { name: 'ingest', description: 'Metrics, logs and traces in' },
  { name: 'metrics', description: 'Prometheus\' HTTP API' },
  { name: 'logs', description: 'Loki\'s HTTP API. Its errors are text. 404 where the deployment does not take logs' },
  { name: 'traces', description: 'Tempo\'s HTTP API. Its answers have no envelope and its errors are text. 404 where the deployment does not take traces' },
]
const LAST = [
  { name: 'agent', description: 'The tools of the MCP server as JSON' },
  { name: 'mcp', description: 'The MCP server' },
  { name: 'sign-in', description: 'OAuth 2.1 for clients of the MCP server' },
  { name: 'health', description: 'No key needed' },
]

/** viz's own records: whoever reads the document does not have them. */
export const INTERNAL = /\bD\d{2,3}\b|README|DESIGN\.md|DECISIONS|contract version|contracts\/|design §/

const unquoted = (s) => s.replace(/`/g, '')
const LEFT_OUT = (gives) => (gives ? ` Left out: ${unquoted(gives)}.` : '')

/** The operations of lib/routes.mjs, as OpenAPI writes them. */
function ownPaths() {
  const paths = {}
  for (const r of ROUTES) {
    const params = r.params.map((x) => ({ name: x.name, in: x.in, required: x.in === 'path' || x.needs === true, description: `${x.description}${LEFT_OUT(x.gives)}`, schema: x.schema }))
    const description = [r.more, r.not && `Not supported: ${unquoted(r.not)}.`].filter(Boolean)
    for (const method of r.methods) {
      // The POST form of a route that has GET too: the same parameters, in a form body.
      const form = method === 'POST' && r.methods.includes('GET')
      const inUrl = form ? params.filter((x) => x.in === 'path') : params
      const fields = params.filter((x) => x.in === 'query')
      const required = fields.filter((x) => x.required).map((x) => x.name)
      const about = [...description, ...(form ? ['The same as GET, with the parameters in the body.'] : [])].join(' ')
      ;(paths[r.path] ??= {})[method.toLowerCase()] = {
        operationId: form ? `${r.id}Post` : r.id,
        summary: unquoted(r.what),
        ...(about ? { description: about } : {}),
        tags: [r.tag],
        // A key as Bearer; the MCP endpoint also takes a token from the sign-in.
        security: r.scope === null ? [] : [{ apiKey: r.scope === 'any' ? [] : [r.scope] }, ...(r.tag === 'mcp' ? [{ oauth2: [] }] : [])],
        ...(inUrl.length ? { parameters: inUrl } : {}),
        ...(r.requestBody ? { requestBody: r.requestBody } : {}),
        ...(form ? { requestBody: { ...(required.length ? { required: true } : {}), content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', ...(required.length ? { required } : {}), properties: Object.fromEntries(fields.map((x) => [x.name, { ...x.schema, description: x.description }])) } } } } } : {}),
        responses: r.answers,
      }
    }
  }
  return paths
}

/** Rename one component everywhere in a document: its key and every $ref to it. */
function renameSchema(doc, from, to) {
  const out = JSON.parse(JSON.stringify(doc).split(`"#/components/schemas/${from}"`).join(`"#/components/schemas/${to}"`))
  out.components.schemas = Object.fromEntries(Object.entries(out.components.schemas).map(([k, v]) => [k === from ? to : k, v]))
  return out
}

/**
 * The document as a list, by group in the document's order of groups: `{ method, path, id, tag, summary, scopes }`. `scopes` are those
 * of which any one is enough: an empty list where every key will do, null where no key is needed.
 */
export function operations(document) {
  const all = Object.entries(document.paths).flatMap(([path, item]) =>
    METHODS.filter((m) => item[m]).map((m) => ({ method: m.toUpperCase(), path, id: item[m].operationId, tag: item[m].tags?.[0], summary: item[m].summary, scopes: item[m].security?.length ? (item[m].security.find((s) => s.apiKey)?.apiKey ?? []) : null })),
  )
  return document.tags.flatMap((t) => all.filter((o) => o.tag === t.name))
}

/** What a reader and a generated client rely on, held when the document is built, so that no service can take it away unnoticed. */
function checked(document) {
  const listed = operations(document)
  const ofPaths = Object.entries(document.paths).flatMap(([path, item]) => METHODS.filter((m) => item[m]).map((m) => `${m.toUpperCase()} ${path}`))
  const lost = ofPaths.filter((k) => !listed.some((o) => `${o.method} ${o.path}` === k))
  if (lost.length) throw new Error(`openapi: no group of the document has ${lost.join(', ')}`)
  const unnamed = listed.filter((o, i) => !o.id || listed.findIndex((x) => x.id === o.id) !== i)
  if (unnamed.length) throw new Error(`openapi: no name of its own for ${unnamed.map((o) => `${o.method} ${o.path}`).join(', ')}`)
  const long = listed.filter((o) => !o.summary || o.summary.length > 90)
  if (long.length) throw new Error(`openapi: a summary is one short line, and this is not: ${long.map((o) => `${o.id} (${o.summary?.length ?? 0})`).join(', ')}`)
  const cited = JSON.stringify(document).match(new RegExp(`.{0,60}(?:${INTERNAL.source}).{0,40}`))
  if (cited) throw new Error(`openapi: a description cites viz's own records, which its reader does not have: …${cited[0]}…`)
  return document
}

/** The whole document. `control` and `ruler` are the services' documents as they are committed. */
export function combinedOpenApi(control, ruler, origin) {
  // Both services have a schema named Problem, for different things: the monitors' becomes RulerProblem.
  const services = [control, renameSchema(ruler, 'Problem', 'RulerProblem')]
  const paths = {}
  for (const part of [ownPaths(), ...services.map((s) => s.paths)]) {
    for (const [k, v] of Object.entries(part)) {
      if (paths[k]) throw new Error(`openapi: ${k} is described twice`)
      paths[k] = v
    }
  }
  const components = {}
  for (const part of ['schemas', 'parameters', 'responses']) {
    components[part] = {}
    for (const from of [part === 'schemas' ? SCHEMAS : {}, ...services.map((s) => s.components[part] ?? {})]) {
      for (const [k, v] of Object.entries(from)) {
        if (components[part][k] && JSON.stringify(components[part][k]) !== JSON.stringify(v)) throw new Error(`openapi: components.${part}.${k} is defined twice, differently`)
        components[part][k] = v
      }
    }
  }
  return checked({
    openapi: '3.1.0',
    info: {
      title: 'viz',
      version: control.info.version,
      license: { name: 'Apache License 2.0', identifier: 'Apache-2.0' },
      description: `Every HTTP API of viz, at one address. A key goes into every request as "Authorization: Bearer <key>", and it alone decides whose data the request reads or writes. Where an operation lists several scopes, any one of them is enough. Beside the answers listed, any path can answer 500 when something went wrong in viz, and 502 when a part of viz did not answer: try again. Documentation: ${origin}/docs. For agents: ${origin}/llms.txt.`,
    },
    servers: [{ url: origin }],
    externalDocs: { description: 'viz documentation', url: `${origin}/docs` },
    tags: [...FIRST, ...services.flatMap((s) => s.tags), ...LAST],
    paths,
    webhooks: services[1].webhooks,
    components: {
      ...components,
      securitySchemes: {
        apiKey: { type: 'http', scheme: 'bearer', description: `A key, viz_<keyId>_<secret>. Every API but /mcp also takes it as the password of Basic auth, with any user name. Scopes: ${origin}/docs/keys-and-scopes.` },
        oauth2: { type: 'oauth2', description: 'For MCP clients, on /mcp alone: a code with PKCE (S256). The client registers itself, or is known by the https address of its metadata document. It finds everything from the 401 of /mcp.', flows: { authorizationCode: { authorizationUrl: `${origin}/oauth/authorize`, tokenUrl: `${origin}/oauth/token`, refreshUrl: `${origin}/oauth/token`, scopes: OAUTH_SCOPE_WORDS } } },
      },
    },
  })
}
