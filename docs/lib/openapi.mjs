// /openapi.json: one OpenAPI 3.1 document for every HTTP API viz-gateway serves (D98). The control plane's and the ruler's
// documents are the services' own (control/openapi.json, ruler/openapi.json, which those services serve and test), taken whole
// and unchanged except where the two collide (the ruler's Problem schema becomes RulerProblem); the ingest, query, agent, MCP and
// OAuth operations, which no service describes in OpenAPI, are listed below and held to the gateway's routes by docs/test/drift.test.mjs.
// So there are not two documents that can diverge: /api/v1/control/openapi.json is a part of this one, compared in that test.

const KEY = [{ apiKey: [] }]
const text = (description) => ({ description })
// contracts/health.ts, DeploymentHealth
const health = (description) => ({ description, content: { 'application/json': { schema: { type: 'object', required: ['v', 'status', 'release', 'backends', 'notes', 'checkedMsAgo'], properties: {
  v: { const: 1 }, status: { enum: ['healthy', 'unhealthy'], description: 'healthy with 200. Take a word you do not know by the HTTP status.' },
  release: { type: ['string', 'null'], description: 'The commit the gateway was deployed from.' },
  backends: { type: 'object', additionalProperties: { type: 'object', required: ['ok', 'status', 'ms', 'release', 'missing', 'absent'], properties: {
    ok: { type: 'boolean' }, status: { type: ['integer', 'null'], description: 'What it answered; null without an answer.' }, ms: { type: 'number' }, release: { type: ['string', 'null'] },
    missing: { type: ['array', 'null'], items: { type: 'string' }, description: 'Bindings it cannot work without.' }, absent: { type: ['array', 'null'], items: { type: 'string' }, description: 'Bindings it does less without.' }, error: { type: 'string' } } } },
  notes: { type: 'array', items: { type: 'string' } }, checkedMsAgo: { type: 'integer', description: 'The answer is kept for a few seconds.' } } } } } })
const problem = (description) => ({ description, content: { 'application/json': { schema: { type: 'object', properties: { status: { const: 'error' }, errorType: { type: 'string' }, error: { type: 'string' } } } } } })
const promOk = { description: 'Prometheus API envelope: {"status":"success","data":…}. Headers named X-Viz-… (X-Viz-Series-Loaded, X-Viz-Samples-Loaded, X-Viz-Bytes-Read and others) say what the query read and how it ran; they are diagnostics and may change.', content: { 'application/json': { schema: { type: 'object', required: ['status'], properties: { status: { enum: ['success', 'error'] }, data: {}, warnings: { type: 'array', items: { type: 'string' } }, infos: { type: 'array', items: { type: 'string' } }, errorType: { type: 'string' }, error: { type: 'string' } } } } } }
const promErrors = { 400: problem('bad_data: the request is malformed.'), 401: problem('No key, or a key that is not valid.'), 403: problem('The key lacks the read scope.'), 422: problem('execution or unsupported: the query cannot be answered.'), 503: problem('unavailable or timeout: retry with backoff.') }
const q = (name, description, required = false, schema = { type: 'string' }) => ({ name, in: 'query', required, description, schema })
const p = (name, description) => ({ name, in: 'path', required: true, description, schema: { type: 'string' } })
const TIME = 'RFC 3339 or Unix seconds.'

function op(tag, summary, description, extra = {}) {
  return { tags: [tag], summary, description, security: KEY, ...extra }
}

/** An endpoint of the authorization server: no credential in a header, and refusals as RFC 6749 §5.2 has them. */
const oauth = (summary, description, responses, extra = {}) => op('oauth', summary, description, { security: [], ...extra, responses })
const tooMany = text('Too many requests from this network, or with this credential; Retry-After.')
const form = (properties, required) => ({ requestBody: { required: true, content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', required, properties: Object.fromEntries(Object.entries(properties).map(([k, description]) => [k, { type: 'string', description }])) } } } } })
/** What a grant can hold (contracts/oauth.ts OAUTH_SCOPES; the drift test holds the two together). */
const OAUTH_SCOPE_TEXT = {
  read: 'Query metrics, logs and traces.',
  'dashboards:read': 'Read dashboards, revisions and proposals.',
  'dashboards:write': 'Propose dashboard changes; includes dashboards:read.',
  'dashboards:apply': 'Change dashboards directly, if the tenant lets agents apply; includes the other two.',
  'monitors:read': 'Read monitors and their alerts, and run backtests.',
}
const refused = text('{"error", "error_description"}, as RFC 6749 §5.2 has them.')

const read = (summary, description, parameters) => op('query', summary, `${description} Needs the read scope.`, { parameters, responses: { 200: promOk, ...promErrors } })
const both = (summary, description, parameters) => {
  const get = read(summary, description, parameters)
  const form = { type: 'object', properties: Object.fromEntries(parameters.filter((x) => x.in === 'query').map((x) => [x.name, { type: 'string', description: x.description }])) }
  return { get, post: { ...get, parameters: parameters.filter((x) => x.in !== 'query'), requestBody: { content: { 'application/x-www-form-urlencoded': { schema: form } } } } }
}

/**
 * One ingest path. OTLP answers 200 and counts what it refused in the answer; the others answer 204, or 400 when they refused a
 * part. `rated` is the signal whose byte rate a tenant can have, the only thing that is answered 429 (contracts/BATCH.md).
 */
const ingest = (summary, description, types, { otlp = false, rated } = {}) =>
  op('ingest', summary, `${description} Needs the write scope; the key may also be the password of Basic auth.`, {
    requestBody: { required: true, content: Object.fromEntries(types.map((t) => [t, { schema: { type: 'string', format: 'binary' } }])) },
    responses: {
      ...(otlp ? { 200: text('Stored. The export response counts in partial_success what was refused, and says why.') } : { 204: text('Stored.') }),
      400: text(otlp ? 'The body cannot be read; nothing was stored.' : 'The body cannot be read, or a part of it was refused: then it says how many and why, and the rest is stored.'),
      401: text('No key, or a key that is not valid.'),
      403: text('The key lacks the write scope.'),
      ...(rated ? { 404: text(`This deployment does not take ${rated}.`) } : {}),
      413: text('Over a size limit; nothing was stored.'),
      415: text('A content type or encoding this path does not take.'),
      ...(rated ? { 429: text(`Over the tenant's rate for ${rated}; nothing was stored. Send all of it again after Retry-After.`) } : {}),
      503: text('viz cannot take it now. Send all of it again after Retry-After; what was stored is not counted twice.'),
    },
  })

/** The operations viz-gateway answers that no service's own OpenAPI document describes. Paths as OpenAPI writes them. */
export function gatewayPaths() {
  const range = [q('query', 'PromQL.', true), q('start', TIME, true), q('end', TIME, true), q('step', 'Seconds, or a duration such as 1m.', true), q('timeout', 'A duration.')]
  return {
    '/api/v1/write': { post: ingest('Prometheus Remote Write 1.0', 'Snappy-compressed protobuf WriteRequest (Remote Write 1.0). Remote Write 2.0 is refused with 415.', ['application/x-protobuf']) },
    '/api/v1/push': { post: ingest('Prometheus Remote Write 1.0, at the path of Mimir and Cortex', 'The same endpoint as /api/v1/write, for a sender whose configuration has the path that Mimir and Cortex use.', ['application/x-protobuf']) },
    '/v1/metrics': { post: ingest('OTLP/HTTP metrics', 'ExportMetricsServiceRequest as protobuf or JSON, optionally gzip.', ['application/x-protobuf', 'application/json'], { otlp: true }) },
    '/v1/traces': { post: ingest('OTLP/HTTP traces', 'ExportTraceServiceRequest as protobuf or JSON, optionally gzip; when the deployment enables traces.', ['application/x-protobuf', 'application/json'], { otlp: true, rated: 'traces' }) },
    '/v1/logs': { post: ingest('OTLP/HTTP logs', 'ExportLogsServiceRequest as protobuf or JSON, optionally gzip; when the deployment enables logs.', ['application/x-protobuf', 'application/json'], { otlp: true, rated: 'logs' }) },
    '/loki/api/v1/push': { post: ingest('Loki push', 'Loki PushRequest as JSON or snappy-compressed protobuf; when the deployment enables logs.', ['application/json', 'application/x-protobuf'], { rated: 'logs' }) },
    '/api/v1/query': both('Instant query', 'PromQL at one time.', [q('query', 'PromQL.', true), q('time', TIME), q('timeout', 'A duration.')]),
    '/api/v1/query_range': both('Range query', 'PromQL over a range, at a step.', range),
    '/api/v1/labels': both('Label names', 'Label names, optionally of the series that match.', [q('match[]', 'Series selector.'), q('start', TIME), q('end', TIME)]),
    '/api/v1/label/{name}/values': { get: read('Label values', 'Values of one label.', [p('name', 'Label name.'), q('match[]', 'Series selector.'), q('start', TIME), q('end', TIME)]) },
    '/api/v1/series': both('Series', 'The series that match.', [q('match[]', 'Series selector.', true), q('start', TIME), q('end', TIME)]),
    '/api/v1/metadata': { get: read('Metadata', 'Always an empty object: viz keeps no metric metadata.', []) },
    '/api/v1/status/buildinfo': { get: read('Build information', 'The version a Prometheus client expects to see.', []) },
    '/api/v1/status/tsdb': { get: read('Cardinality, as Prometheus lists it', 'The metrics, label names and label pairs with the most series in a window: the last day, unless `start`, `end` or `range` move it.', [q('start', TIME), q('end', TIME), q('range', 'A duration before `end`, in place of `start`.'), q('limit', 'Entries in each list, at most 10,000; 10 without it.')]) },
    '/api/v1/status/cardinality': { get: read('Cardinality, and what is new', "The metrics with the most series and the labels behind them, label names and pairs, and the series that came in the range.", [q('range', 'A duration before `end`; one day without it.'), q('end', TIME), q('lookback', 'A duration: a series is new when it was not seen this long before the range; as long as the range without it.'), q('limit', 'Entries in each list, at most 10,000; 10 without it.')]) },
    '/api/v1/plan': both('Plan a query', 'What a query would read (files, bytes, series or rows) and the refusal its limits would give, without running it: over a range (start, end, step) or at one time.', [q('query', 'The query, in the language that lang names.', true), q('lang', 'promql (the default), traceql or logql.'), q('start', TIME), q('end', TIME), q('step', 'Seconds, or a duration such as 1m. PromQL needs it with start and end.'), q('time', `${TIME} One time instead of a range; not for traceql.`)]),
    '/api/traces/{id}': { get: read('Trace by id (Tempo)', 'One trace, as Tempo answers it; when the deployment enables traces.', [p('id', 'Trace id, hex.')]) },
    '/api/v2/traces/{id}': { get: read('Trace by id (Tempo v2)', 'One trace, as Tempo v2 answers it.', [p('id', 'Trace id, hex.')]) },
    '/api/search': { get: read('Search traces (Tempo)', 'TraceQL search.', [q('q', 'TraceQL.'), q('start', 'Unix seconds.'), q('end', 'Unix seconds.'), q('limit', 'Traces.')]) },
    '/api/search/tags': { get: read('Tag names (Tempo)', 'Span and resource attribute names.', []) },
    '/api/v2/search/tags': { get: read('Tag names by scope (Tempo v2)', 'Attribute names by scope.', []) },
    '/api/search/tag/{tag}/values': { get: read('Tag values (Tempo)', 'Values of one attribute.', [p('tag', 'Attribute name.')]) },
    '/api/v2/search/tag/{tag}/values': { get: read('Tag values (Tempo v2)', 'Values of one attribute, typed.', [p('tag', 'Attribute name.')]) },
    '/api/metrics/query_range': { get: read('TraceQL metrics over a range', 'TraceQL metrics.', [q('q', 'TraceQL metrics query.', true), q('start', 'Unix seconds.'), q('end', 'Unix seconds.'), q('step', 'A duration.')]) },
    '/api/metrics/query': { get: read('TraceQL metrics at one time', 'TraceQL metrics, instant.', [q('q', 'TraceQL metrics query.', true)]) },
    '/api/echo': { get: op('query', 'Tempo echo', 'Answers "echo", as Tempo does, so a Tempo data source can test its connection.', { responses: { 200: text('echo') } }) },
    '/loki/api/v1/query': both('Log query at one time (Loki)', 'LogQL.', [q('query', 'LogQL.', true), q('time', TIME), q('limit', 'Lines.'), q('direction', 'forward or backward.')]),
    '/loki/api/v1/query_range': both('Log query over a range (Loki)', 'LogQL.', [q('query', 'LogQL.', true), q('start', TIME), q('end', TIME), q('limit', 'Lines.'), q('step', 'A duration.'), q('direction', 'forward or backward.')]),
    '/loki/api/v1/labels': both('Log label names (Loki)', 'Stream label names.', [q('start', TIME), q('end', TIME)]),
    '/loki/api/v1/label/{name}/values': both('Log label values (Loki)', 'Values of one stream label.', [p('name', 'Label name.'), q('start', TIME), q('end', TIME)]),
    '/loki/api/v1/series': both('Log streams (Loki)', 'Streams that match.', [q('match[]', 'Stream selector.', true), q('start', TIME), q('end', TIME)]),
    '/mcp': { post: op('agent', 'Model Context Protocol', 'Streamable HTTP, stateless. A JSON-RPC message in the body; the answer is JSON or one server-sent event. Authorization: an OAuth access token from this server, or an API key, as Bearer. Without one: 401 with WWW-Authenticate naming the protected resource metadata. See /docs/mcp.', { security: [{ apiKey: [] }, { oauth2: [] }], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: { 200: text('A JSON-RPC response.'), 202: text('A notification, accepted.'), 400: text('Not a JSON-RPC message, or a header that does not agree with it.'), 401: text('No credential, or one that is not valid; WWW-Authenticate says where to get one.'), 403: text('A credential without the scopes the call needs, or a request from a web page (Origin).'), 404: text('A method that the revision of the protocol does not have.'), 405: text('Only POST.'), 406: text('Accept must name application/json and text/event-stream.'), 413: text('Body over 4 MiB.'), 415: text('Not application/json.'), 429: text('Budget used up; Retry-After.') } }) },
    '/api/v1/agent': { get: op('agent', 'Agent API index', 'The tools this credential may call (with input schemas), the resources and the prompts.', { responses: { 200: text('The index.') } }) },
    '/api/v1/agent/tools': { get: op('agent', 'List tools', 'The tools this credential may call.', { responses: { 200: text('{"tools": [...]}') } }) },
    '/api/v1/agent/tools/{name}': { post: op('agent', 'Call a tool', 'The body is the arguments, as JSON; the answer is the structured result with its "text". The tools are the MCP tools, documented at /docs/mcp/tools.', { parameters: [p('name', 'Tool name.')], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object' } } } }, responses: { 200: text('The result (ok may be false: the tool refused, and error says why).'), 400: text('Not JSON, or not an object.'), 401: text('No credential.'), 403: text('Missing scope.'), 404: text('No such tool.'), 413: text('Body over 1 MiB.'), 415: text('Not application/json.'), 429: text('Budget used up; Retry-After.') } }) },
    '/api/v1/agent/resources': { get: op('agent', 'List resources', 'Resources and resource templates.', { responses: { 200: text('The list.') } }) },
    '/api/v1/agent/resources/read': { get: op('agent', 'Read a resource', 'One resource by URI.', { parameters: [q('uri', 'Resource URI, e.g. viz://catalog/panels.', true)], responses: { 200: text('The resource.'), 404: text('No such resource.') } }) },
    '/api/v1/agent/prompts': { get: op('agent', 'List prompts', 'The prompts.', { responses: { 200: text('The list.') } }) },
    '/api/v1/agent/prompts/{name}': { post: op('agent', 'Get a prompt', 'The body is the arguments; the answer is { description, messages }.', { parameters: [p('name', 'Prompt name.')], requestBody: { content: { 'application/json': { schema: { type: 'object' } } } }, responses: { 200: text('The prompt.'), 404: text('No such prompt.') } }) },
    '/.well-known/oauth-protected-resource/mcp': { get: oauth('What protects /mcp', 'Protected resource metadata (RFC 9728): the authorization server and the scopes.', { 200: text('The metadata.') }) },
    '/.well-known/oauth-authorization-server': { get: oauth('The authorization server', 'Its metadata (RFC 8414): the endpoints below, and what they take.', { 200: text('The metadata.') }) },
    '/oauth/register': { post: oauth('Register a client', 'Dynamic client registration (RFC 7591), for public clients only. Not needed by a client whose id is the https URL of its metadata document.', { 201: text('The registration, with its client_id.'), 400: refused, 429: tooMany, 503: refused }, { requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['redirect_uris'], properties: { redirect_uris: { type: 'array', items: { type: 'string' } }, client_name: { type: 'string' }, scope: { type: 'string' } } } } } } }) },
    '/oauth/authorize': { get: oauth('Ask a person to approve a client', 'Checks the request and answers the page for the person. It gives no code by itself: a person approves with an admin key of the tenant.', { 200: text('The page.'), 400: text('What is wrong with the request.'), 403: text('Another site asked for the page.'), 429: tooMany }, { parameters: [q('response_type', 'code', true), q('client_id', 'From registration, or the https URL of the metadata document.', true), q('redirect_uri', 'One the client registered.', true), q('code_challenge', 'PKCE (RFC 7636).', true), q('code_challenge_method', 'S256', true), q('scope', 'Separated by spaces; without it, what the metadata of /mcp asks for.'), q('state', 'Given back with the code.'), q('resource', `The MCP endpoint (RFC 8707).`)] }) },
    '/oauth/token': { post: oauth('Get an access token', 'Exchanges a code (with its PKCE verifier) or a refresh token. Each refresh token works once.', { 200: text('access_token, refresh_token, expires_in and scope.'), 400: refused, 401: refused, 429: tooMany, 503: refused }, form({ grant_type: 'authorization_code or refresh_token', client_id: 'As in the authorization request.', code: 'The code.', redirect_uri: 'As in the authorization request.', code_verifier: 'PKCE.', refresh_token: 'With grant_type refresh_token.', scope: 'With a refresh: fewer scopes than were approved.', resource: 'The MCP endpoint.' }, ['grant_type', 'client_id'])) },
    '/oauth/revoke': { post: oauth('Revoke a token', 'RFC 7009: an access token ends; a refresh token ends its grant, with every token of it.', { 200: text('Revoked, or not known.'), 400: refused, 429: tooMany, 503: refused }, form({ token: 'An access or refresh token.', client_id: 'The client it was given to.' }, ['token', 'client_id'])) },
    '/healthz': { get: { tags: ['health'], summary: 'Health', description: 'Whether each backend answers and has what it needs, and which release it runs. No key. It does not say that data is stored: send a sample and read it back for that. What a probe may rely on is the HTTP status.', security: [], responses: { 200: health('Every backend answers and has the bindings it needs.'), 503: health('One does not; `notes` says which and what it lacks.') } } },
  }
}

/** Rename one component everywhere in a document part: its key and every $ref to it. */
function renameRef(value, from, to) {
  return JSON.parse(JSON.stringify(value).split(`"#/components/schemas/${from}"`).join(`"#/components/schemas/${to}"`))
}

/** The whole document. `control` and `ruler` are the services' documents as they are committed. */
export function combinedOpenApi(control, ruler, origin) {
  const r = renameRef(ruler, 'Problem', 'RulerProblem')
  r.components.schemas = Object.fromEntries(Object.entries(r.components.schemas).map(([k, v]) => [k === 'Problem' ? 'RulerProblem' : k, v]))
  const paths = { ...control.paths }
  for (const [k, v] of Object.entries({ ...r.paths, ...gatewayPaths() })) {
    if (paths[k]) throw new Error(`openapi: ${k} is described twice`)
    paths[k] = v
  }
  const merged = {}
  for (const part of ['schemas', 'parameters', 'responses']) {
    merged[part] = { ...(control.components[part] ?? {}) }
    for (const [k, v] of Object.entries(r.components[part] ?? {})) {
      if (merged[part][k] && JSON.stringify(merged[part][k]) !== JSON.stringify(v)) throw new Error(`openapi: components.${part}.${k} differs between control and ruler`)
      merged[part][k] = v
    }
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'viz',
      version: control.info.version,
      description: `Every HTTP API of viz on one origin: ingest (Prometheus Remote Write, OTLP/HTTP, Loki push), the Prometheus-compatible, Tempo-compatible and Loki-compatible query APIs, the control plane (keys, dashboards, proposals, settings, audit; also at /api/v1/control/openapi.json), monitors and alerts (the ruler), the agent API (/api/v1/agent, the MCP tools as JSON), the MCP endpoint (/mcp) and the authorization server for its clients (/oauth). The tenant is always the credential's. Documentation: ${origin}/docs; for agents: ${origin}/llms.txt.`,
    },
    servers: [{ url: origin }],
    externalDocs: { description: 'viz documentation', url: `${origin}/docs` },
    tags: [{ name: 'ingest' }, { name: 'query', description: 'Prometheus-, Tempo- and Loki-compatible, read-only' }, ...(r.tags ?? []), { name: 'agent', description: 'MCP and the same tools as JSON' }, { name: 'oauth', description: 'Sign-in for MCP clients' }, { name: 'health' }],
    paths,
    webhooks: r.webhooks,
    components: {
      ...merged,
      securitySchemes: {
        apiKey: { type: 'http', scheme: 'bearer', description: 'An API key, viz_<keyId>_<secret>, as Bearer (or as the password of Basic auth). The key decides the tenant. Scopes: see /docs/keys-and-scopes. Where an operation lists several scopes, any one is enough.' },
        oauth2: { type: 'oauth2', description: 'For MCP clients: authorization code with PKCE (S256); the client registers itself or is named by the https URL of its metadata document. The token is for /mcp alone. Discovery: /.well-known/oauth-protected-resource/mcp, then /.well-known/oauth-authorization-server.', flows: { authorizationCode: { authorizationUrl: `${origin}/oauth/authorize`, tokenUrl: `${origin}/oauth/token`, refreshUrl: `${origin}/oauth/token`, scopes: OAUTH_SCOPE_TEXT } } },
      },
    },
  }
}
