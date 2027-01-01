// The HTTP routes that no service of viz describes in an OpenAPI document of its own: what takes data in, the three query APIs, the
// agent API, MCP with its sign-in, and health. One entry is the route's operation in /openapi.json (lib/openapi.mjs), its row in the
// Reference and, for a query route, its parameters on the Query page (lib/generate.mjs), so the three cannot differ (D124).
// test/openapi.test.mjs holds the list to the gateway's own tables, in both directions, and query/test/routes.test.ts the methods and
// parameters of the query routes to the service. The answers are held where they are made: the tests of query, edge, mcp and control
// pass each answer through test/document.mjs, and e2e/suites/docs.e2e.mjs asks a deployment.
//
// An entry: `id` is the operation's name for a generated client (the POST form of a route that also has GET is `<id>Post`); `tag` the
// group; `what` the summary, a verb first, and the words of the tables; `row` those of the Reference where the summary is too short for
// them: it begins with it; `more` the rest of the description; `not` what the original API has here and viz does not; `params` the
// parameters; `also` the optional ones in the words of the Query page, where some belong together; `answers` the responses by status;
// `scope` the scope a key needs, 'any' for every key that viz knows, null where no key is asked for; `scopeAs` the Reference's words for it.
import { OAUTH_LIMITS, OAUTH_REQUEST_TYPE } from '../../contracts/oauth.ts'

const S = { type: 'string' }
const INT = { type: 'integer', minimum: 0 }
const BOOL = { type: 'boolean' }
const ANY = { type: 'object' }
const list = (items) => ({ type: 'array', items })
const said = (schema, description) => ({ ...schema, description })
/** An object with these fields. `optional` names the ones an answer may leave out. */
const object = (properties, optional = []) => {
  const required = Object.keys(properties).filter((k) => !optional.includes(k))
  return { type: 'object', ...(required.length ? { required } : {}), properties }
}
const ref = (name) => ({ $ref: `#/components/schemas/${name}` })
const map = (values) => ({ type: 'object', additionalProperties: values })
/** A list of fixed length whose members have types of their own. */
const tuple = (description, ...members) => ({ type: 'array', prefixItems: members, minItems: members.length, maxItems: members.length, description })
/** One of several schemas, told apart by a field: `{vector: 'MetricVector'}`. */
const byField = (propertyName, names) => ({ oneOf: Object.values(names).map(ref), discriminator: { propertyName, mapping: Object.fromEntries(Object.entries(names).map(([k, v]) => [k, `#/components/schemas/${v}`])) } })
const named = (items) => list(object(items))

const SAMPLE = tuple('Unix seconds, and the value as text: a number in JSON cannot be NaN or infinite.', { type: 'number' }, S)
const COUNTS = (what) => said(named({ name: S, value: INT }), what)
const AS_TEXT = 'Nanoseconds, as text.'

/** The schemas of the answers. Each requires what an answer always has; what one may leave out is described and not required. */
export const SCHEMAS = {
  // ── Prometheus' API, and Loki's, which has the same envelope ──
  MetricAnswer: object({ status: { const: 'success' }, data: ref('MetricResult'), warnings: list(S) }, ['warnings']),
  MetricResult: byField('resultType', { vector: 'MetricVector', matrix: 'MetricMatrix', scalar: 'MetricScalar', string: 'MetricString' }),
  MetricVector: object({ resultType: { const: 'vector' }, result: named({ metric: said(map(S), 'The labels.'), value: SAMPLE }) }),
  MetricMatrix: object({ resultType: { const: 'matrix' }, result: named({ metric: said(map(S), 'The labels.'), values: list(SAMPLE) }) }),
  MetricScalar: object({ resultType: { const: 'scalar' }, result: SAMPLE }),
  MetricString: object({ resultType: { const: 'string' }, result: SAMPLE }),
  NamesAnswer: object({ status: { const: 'success' }, data: list(S), warnings: list(S) }, ['warnings']),
  SeriesAnswer: object({ status: { const: 'success' }, data: said(list(map(S)), 'The labels of each one.'), warnings: list(S) }, ['warnings']),
  MetadataAnswer: object({ status: { const: 'success' }, data: said(ANY, 'Empty.') }),
  BuildInfoAnswer: object({ status: { const: 'success' }, data: object(Object.fromEntries(['version', 'revision', 'branch', 'buildUser', 'buildDate', 'goVersion'].map((k) => [k, S]))) }),
  TsdbStatusAnswer: object({
    status: { const: 'success' },
    data: object({
      headStats: object({ numSeries: INT, numLabelPairs: INT, chunkCount: said({ type: 'null' }, 'viz has no chunks.'), minTime: said({ type: ['integer', 'null'] }, 'Unix milliseconds; null without data.'), maxTime: { type: ['integer', 'null'] } }),
      seriesCountByMetricName: COUNTS('The metrics with the most series.'),
      labelValueCountByLabelName: COUNTS('The labels with the most different values.'),
      memoryInBytesByLabelName: COUNTS('The labels whose values are the most text, in bytes.'),
      seriesCountByLabelValuePair: COUNTS('The pairs `label=value` on the most series.'),
    }),
  }),
  CardinalityAnswer: object({
    status: { const: 'success' },
    data: object({
      start: said({ type: 'integer' }, 'The window, in Unix milliseconds.'),
      end: { type: 'integer' },
      lookbackStart: said({ type: 'integer' }, 'From here to `start` is where a series has to be seen not to count as new.'),
      minTime: said({ type: ['integer', 'null'] }, 'The oldest sample in the window, in Unix milliseconds; null without data.'),
      maxTime: { type: ['integer', 'null'] },
      numSeries: INT,
      numLabelPairs: INT,
      seriesCreated: said(INT, 'Series that are new in the window.'),
      metrics: said(named({ name: S, series: INT, created: INT, labels: said(named({ name: S, values: INT }), 'How many different values each label has on this metric.') }), 'The metrics with the most series.'),
      labelNames: named({ name: S, values: INT, bytes: INT }),
      labelPairs: named({ name: S, value: S, series: INT }),
      createdByMetric: said(named({ name: S, created: INT }), 'The metrics with the most new series.'),
      counting: object({ method: S, maxSeries: INT, maxPairs: INT }),
    }),
  }),
  PlanAnswer: object({ status: { const: 'success' }, data: { oneOf: [ref('QueryPlan'), ref('SignalPlan')] } }),
  // query/src/coordinator.ts, QueryPlan
  QueryPlan: object({
    execution: said({ enum: ['single', 'split', 'none'] }, 'In one place, split over several, or nothing to read.'),
    splitReason: said(S, 'Why it is not split; empty when it is.'),
    leaves: said(INT, 'Over how many places it would be split.'),
    filesListed: said(INT, 'The files that the time range touches.'),
    filesSkipped: said(INT, 'Of those, the ones that hold nothing the query asks for.'),
    filesToRead: INT,
    bytesToRead: INT,
    scanSamples: said(INT, 'At most this many samples would be read.'),
    seriesEstimate: said(INT, 'How many series it would load.'),
    refusal: { oneOf: [{ type: 'null' }, object({ errorType: S, error: S })], description: 'What a limit would answer the query, or null. Only the limits of `limitsChecked` are compared: any other can still refuse it.' },
    warnings: said(list(S), 'Limits it may pass: only running it tells.'),
    limitsChecked: list(S),
    ledgerVersion: INT,
  }),
  // contracts/engine.ts, SignalPlan: the plan of a TraceQL or LogQL query
  SignalPlan: object({
    lang: { enum: ['traceql', 'logql'] },
    returns: said({ enum: ['traces', 'lines', 'numbers'] }, 'What the query answers.'),
    ledgerVersion: INT,
    filesListed: said(INT, 'The files that the time range touches.'),
    filesSkipped: said(INT, 'Of those, the ones that hold nothing the query asks for.'),
    filesToRead: INT,
    bytesToRead: INT,
    rowsAtLeast: said(INT, 'The query holds at least this many spans or log lines.'),
    rowsAtMost: { type: ['integer', 'null'], description: 'It holds at most this many of those that are in files; null when `partial`.' },
    rowsLimit: said(INT, 'How many one query may hold.'),
    partial: said(BOOL, 'The query reads whole traces: what they have outside the range comes on top.'),
    refusal: { oneOf: [{ type: 'null' }, object({ errorType: S, error: S })], description: 'The refusal it is sure to get, or null. What is not in files yet is not counted, and can still have it refused.' },
  }),
  LogAnswer: object({ status: { const: 'success' }, data: ref('LogResult') }),
  LogResult: byField('resultType', { streams: 'LogStreams', vector: 'LogVector', matrix: 'LogMatrix' }),
  LogStreams: object({ resultType: { const: 'streams' }, result: named({ stream: said(map(S), 'The labels, those that a parser made included.'), values: list(tuple('Unix nanoseconds as text, and the line.', S, S)) }), stats: ref('LogStats') }),
  LogVector: object({ resultType: { const: 'vector' }, result: named({ metric: map(S), value: SAMPLE }), stats: ref('LogStats') }),
  LogMatrix: object({ resultType: { const: 'matrix' }, result: named({ metric: map(S), values: list(SAMPLE) }), stats: ref('LogStats') }),
  LogStats: said(ANY, 'How much was read, in the form Loki gives it.'),

  // ── Tempo's API: its answers have no envelope ──
  Trace: object({ batches: list(ref('ResourceSpans')) }),
  TraceV2: object({ trace: ref('Trace') }),
  ResourceSpans: object({ resource: object({ attributes: list(ref('Attribute')) }, ['attributes']), scopeSpans: list(ref('ScopeSpans')) }, ['resource']),
  ScopeSpans: object({ scope: object({ name: S, version: S, attributes: list(ref('Attribute')) }, ['name', 'version', 'attributes']), spans: list(ref('Span')) }, ['scope']),
  Span: object(
    {
      traceId: said(S, 'Base64, as protobuf is written in JSON. A search answers ids in hexadecimal.'),
      spanId: said(S, 'Base64.'),
      parentSpanId: said(S, 'Base64. A root span has none.'),
      name: S,
      kind: said(S, '`SPAN_KIND_SERVER`, `SPAN_KIND_CLIENT`, `SPAN_KIND_INTERNAL`, `SPAN_KIND_PRODUCER` or `SPAN_KIND_CONSUMER`.'),
      startTimeUnixNano: said(S, AS_TEXT),
      endTimeUnixNano: said(S, AS_TEXT),
      attributes: list(ref('Attribute')),
      droppedAttributesCount: INT,
      events: list(object({ name: S, timeUnixNano: said(S, AS_TEXT), attributes: list(ref('Attribute')) }, ['name', 'timeUnixNano', 'attributes'])),
      droppedEventsCount: INT,
      links: list(object({ traceId: said(S, 'Base64.'), spanId: said(S, 'Base64.'), traceState: S, attributes: list(ref('Attribute')) }, ['traceState', 'attributes'])),
      droppedLinksCount: INT,
      status: object({ code: said(S, '`STATUS_CODE_OK` or `STATUS_CODE_ERROR`; absent when it was not set.'), message: S }, ['code', 'message']),
      traceState: S,
      flags: INT,
    },
    ['parentSpanId', 'kind', 'attributes', 'droppedAttributesCount', 'events', 'droppedEventsCount', 'links', 'droppedLinksCount', 'status', 'traceState', 'flags'],
  ),
  Attribute: object({ key: S, value: ref('AttributeValue') }),
  AttributeValue: said(
    object({ stringValue: S, boolValue: BOOL, intValue: said(S, 'As text.'), doubleValue: ref('Double'), bytesValue: said(S, 'Base64.'), arrayValue: object({ values: list(ref('AttributeValue')) }, ['values']), kvlistValue: object({ values: list(ref('Attribute')) }, ['values']) }, ['stringValue', 'boolValue', 'intValue', 'doubleValue', 'bytesValue', 'arrayValue', 'kvlistValue']),
    'One field, named after the type; none for an empty value.',
  ),
  Double: { oneOf: [{ type: 'number' }, { type: 'string', enum: ['NaN', 'Infinity', '-Infinity'] }], description: 'A number, or one of the three that JSON has no number for.' },
  TraceSearch: object({ traces: list(ref('FoundTrace')), metrics: ref('TraceStats') }),
  TraceStats: object({ inspectedTraces: INT, inspectedSpans: said(S, 'A count, as text.') }, ['inspectedTraces', 'inspectedSpans']),
  FoundTrace: object(
    {
      traceID: said(S, 'Hexadecimal: what `/api/traces/{id}` takes.'),
      rootServiceName: S,
      rootTraceName: said(S, 'The name of the root span.'),
      startTimeUnixNano: said(S, AS_TEXT),
      durationMs: INT,
      spanSets: said(list(ref('SpanSet')), 'The spans that match; more than one set when the query groups them with `by()`.'),
      spanSet: said(ref('SpanSet'), 'The first of `spanSets`.'),
      serviceStats: said(map(object({ spanCount: INT, errorCount: INT }, ['errorCount'])), 'By service.'),
    },
    ['rootServiceName', 'rootTraceName', 'durationMs', 'spanSets', 'spanSet', 'serviceStats'],
  ),
  SpanSet: object({ matched: said(INT, 'How many spans of the trace match.'), spans: said(list(ref('FoundSpan')), 'The first of them: `spss` says how many.'), attributes: said(list(ref('Attribute')), 'What the query counted or grouped by.') }, ['attributes']),
  FoundSpan: object({ spanID: said(S, 'Hexadecimal.'), name: S, startTimeUnixNano: said(S, AS_TEXT), durationNanos: said(S, AS_TEXT), attributes: said(list(ref('Attribute')), 'Those the query names.') }, ['name', 'attributes']),
  TagNames: object({ tagNames: list(S), metrics: ref('TraceStats') }),
  TagNamesByScope: object({ scopes: named({ name: S, tags: list(S) }), metrics: ref('TraceStats') }),
  TagValues: object({ tagValues: list(S), metrics: ref('TraceStats') }),
  TypedTagValues: object({ tagValues: named({ type: S, value: S }), metrics: ref('TraceStats') }),
  TraceMetricsRange: object({ series: named({ labels: list(ref('Attribute')), samples: named({ timestampMs: said(S, 'Unix milliseconds, as text.'), value: ref('Double') }) }), metrics: ref('TraceStats') }, ['metrics']),
  TraceMetricsInstant: object({ series: named({ labels: list(ref('Attribute')), value: ref('Double') }), metrics: ref('TraceStats') }, ['metrics']),

  // ── What takes data in ──
  OtlpMetricsAnswer: object({ partialSuccess: object({ rejectedDataPoints: said(S, 'A count, as text.'), errorMessage: S }, ['rejectedDataPoints', 'errorMessage']) }, ['partialSuccess']),
  OtlpTracesAnswer: object({ partialSuccess: object({ rejectedSpans: said(S, 'A count, as text.'), errorMessage: S }, ['rejectedSpans', 'errorMessage']) }, ['partialSuccess']),
  OtlpLogsAnswer: object({ partialSuccess: object({ rejectedLogRecords: said(S, 'A count, as text.'), errorMessage: S }, ['rejectedLogRecords', 'errorMessage']) }, ['partialSuccess']),
  OtlpError: said(object({ code: { type: 'integer' }, message: S }), 'A google.rpc.Status, in the encoding of the request.'),
  LokiPush: object({ streams: named({ stream: said(map(S), 'The labels.'), values: said(list(list({})), '`["nanoseconds as text", "line"]`, and as a third member, where there is some, the metadata: `{"name": "value"}`.') }) }),

  // ── The agent API ──
  AgentIndex: object({ server: object({ name: S, title: S, version: S }), instructions: S, tools: list(ref('AgentTool')), resources: list(ref('AgentResource')), resourceTemplates: list(ref('AgentResourceTemplate')), prompts: list(ref('AgentPrompt')) }),
  AgentTool: object({ name: S, title: S, description: S, scopes: said(list(S), 'All of these are needed.'), readOnly: BOOL, destructive: BOOL, idempotent: BOOL, openWorld: BOOL, inputSchema: said(ANY, 'The JSON Schema of its arguments.') }),
  AgentResource: object({ uri: S, name: S, title: S, description: S, mimeType: S }, ['title', 'description', 'mimeType']),
  AgentResourceTemplate: object({ uriTemplate: S, name: S }),
  AgentPrompt: object({ name: S, title: S, description: S, arguments: list(object({ name: S, description: S, required: BOOL }, ['description', 'required'])) }, ['title', 'description', 'arguments']),
  ToolAnswer: {
    ...object({ tool: S, ok: { const: true }, text: said(S, 'The answer in words and tables, as over MCP.'), truncated: said(BOOL, 'There is more: call again with `cursor`.'), cursor: { type: ['string', 'null'] }, tokens: INT, usage: ref('ToolUsage') }),
    additionalProperties: true,
    description: 'Beside these fields an answer has those of its tool.',
  },
  ToolUsage: object({ queries: INT, series: INT, points: INT, upstreamCalls: INT, ms: { type: 'number' } }),

  // ── MCP and its sign-in ──
  JsonRpcMessage: { ...object({ jsonrpc: { const: '2.0' }, id: { type: ['string', 'integer', 'null'] }, method: S, params: ANY, result: ANY, error: object({ code: { type: 'integer' }, message: S, data: {} }, ['data']) }, ['id', 'method', 'params', 'result', 'error']), description: 'A message of JSON-RPC 2.0.' },
  ProtectedResource: { ...object({ resource: S, authorization_servers: list(S), scopes_supported: list(S), bearer_methods_supported: list(S), resource_name: S }, ['resource_name']), description: 'RFC 9728.' },
  SignInMetadata: {
    ...object({ issuer: S, authorization_endpoint: S, token_endpoint: S, registration_endpoint: S, revocation_endpoint: S, response_types_supported: list(S), grant_types_supported: list(S), code_challenge_methods_supported: list(S), token_endpoint_auth_methods_supported: list(S), scopes_supported: list(S) }),
    additionalProperties: true,
    description: 'RFC 8414.',
  },
  ClientMetadata: { ...object({ redirect_uris: { ...list(S), minItems: 1, maxItems: OAUTH_LIMITS.redirectUrisPerClient }, client_name: S, scope: said(S, 'Separated by spaces.') }, ['client_name', 'scope']), additionalProperties: true },
  RegisteredClient: { ...object({ client_id: S, client_id_issued_at: INT, redirect_uris: list(S), client_name: S, grant_types: list(S), response_types: list(S), token_endpoint_auth_method: S }, ['client_name']), additionalProperties: true },
  Tokens: object({ access_token: S, token_type: S, expires_in: said(INT, 'Seconds.'), refresh_token: S, scope: said(S, 'What was granted, separated by spaces.') }),
  SignInError: said(object({ error: S, error_description: S }, ['error_description']), 'As OAuth 2.0 has it (RFC 6749, section 5.2).'),
  // contracts/oauth.ts, OAuthRequestView
  SignInRequest: object({
    v: { const: 1 },
    request: said(S, 'What `POST /api/v1/control/oauth/approve` takes.'),
    client: object({
      name: said(S, 'What the client calls itself: nobody has checked it.'),
      publishedOn: { oneOf: [{ type: 'null' }, object({ host: S, uri: S, readAt: S, stale: said(BOOL, 'It could not be read again just now.') })], description: 'Where its metadata document was read; null for a client that registered itself.' },
    }),
    returnsTo: said(object({ host: S, uri: S, loopback: said(BOOL, 'A program on the device of the person.'), otherHost: said(BOOL, 'Not the host that published the metadata document.') }), 'Where the code goes.'),
    scopes: said(list(S), 'What was asked for. An approval may grant less.'),
    words: said(map(S), 'What each scope allows.'),
    resource: S,
    checkedAt: S,
    approveBefore: said({ type: ['string', 'null'] }, 'An approval after this is refused.'),
    decline: said(S, 'The address that tells the client that the person said no.'),
  }),

  // ── Health: contracts/health.ts, DeploymentHealth and BackendHealth ──
  DeploymentHealth: object({
    v: { const: 1 },
    status: said({ enum: ['healthy', 'unhealthy'] }, '`healthy` with 200. Take a word you do not know by the HTTP status.'),
    release: said({ type: ['string', 'null'] }, 'The commit the gateway was deployed from.'),
    backends: map(ref('BackendHealth')),
    notes: list(S),
    checkedMsAgo: said({ type: 'integer' }, 'The answer is kept for a few seconds.'),
  }),
  BackendHealth: object(
    {
      ok: BOOL,
      status: said({ type: ['integer', 'null'] }, 'What it answered; null without an answer.'),
      ms: { type: 'number' },
      release: { type: ['string', 'null'] },
      missing: said({ type: ['array', 'null'], items: S }, 'Bindings it cannot work without, and settings it refuses, by name.'),
      absent: said({ type: ['array', 'null'], items: S }, 'Bindings it does less without.'),
      error: S,
    },
    ['error'],
  ),
}

// ─────────────────────────────── parameters ───────────────────────────────

/** The words for a parameter wherever it means the same. */
const TIME = 'Unix seconds or RFC 3339.'
const DURATION = 'Seconds, or a duration such as 1m.'
const WORDS = {
  query: 'PromQL.',
  time: TIME,
  start: TIME,
  end: TIME,
  step: DURATION,
  timeout: 'Seconds, or a duration. It can only shorten the time a query may take.',
  'match[]': 'A series selector such as up{job="api"}. It may be given several times.',
}
/**
 * `needs`: without it the request is refused. `gives`: what stands for it when it is left out, as the Query page prints it in brackets.
 * `everywhere`: every path of the query service takes it, which the page says once.
 */
const p = (name, over = {}) => ({ name, in: 'query', description: WORDS[name], schema: name === 'match[]' ? list(S) : S, ...over })
const need = (name, over) => p(name, { ...over, needs: true })
const inPath = (name, description) => ({ name, in: 'path', description, schema: S })
const atMost = (gives, description, schema = INT) => p('limit', { gives, schema, description })
/** Prometheus' `limit`: 0 is no limit, and a cut answer says so. */
const cut = (what) => atMost('all', `At most this many ${what}; 0 is all. An answer that was cut carries a warning.`)
const every = atMost('all', 'At most this many; 0 is all.')

const ALL_DATA = [p('start', { gives: 'the oldest data' }), p('end', { gives: 'the newest' })]
const PROMQL_RANGE = [need('query'), need('start'), need('end'), need('step')]
const REPORT = [p('start', { gives: 'a day before `end`' }), p('end', { gives: 'now' }), p('range', { gives: '1d', description: 'A duration before end, in place of start.' }), atMost('10', 'Items in each list.', { type: 'integer', minimum: 1, maximum: 10000 })]

const SECONDS = 'Unix seconds.'
const TEMPO_RANGE = [p('start', { gives: 'an hour before `end`', description: SECONDS }), p('end', { gives: 'now', description: SECONDS })]
const TEMPO_TIME = 'Unix seconds or nanoseconds, or RFC 3339.'
const TEMPO_METRICS_RANGE = [p('start', { gives: 'an hour ago', description: `${TEMPO_TIME} Only together with end.` }), p('end', { gives: 'now', description: `${TEMPO_TIME} Only together with start.` }), p('since', { description: 'A duration before now, in place of start and end.' })]
const TRACE_ID = [inPath('id', 'The trace\'s id: up to 32 hexadecimal digits.'), p('start', { description: 'Unix seconds: look only from here on. A hint that makes it faster.' }), p('end', { description: 'Unix seconds: look only up to here.' })]
const TAG_SCOPE = p('scope', { gives: 'all', description: 'resource, span, event, link, instrumentation or intrinsic.' })
const TRACEQL_METRICS = need('q', { description: 'A TraceQL metrics query such as {} | rate().' })

const LOKI_TIME = 'Unix seconds (at most ten digits), Unix nanoseconds, or RFC 3339.'
const lokiRange = (gives) => [p('start', { gives, description: LOKI_TIME }), p('end', { gives: 'now', description: LOKI_TIME }), p('since', { description: 'A duration before end, in place of start.' })]
const LINES = [atMost('100', 'At most this many lines.'), p('direction', { gives: 'backward', schema: { type: 'string', enum: ['backward', 'forward'] }, description: 'The newest lines first, or the oldest.' })]

// ─────────────────────────────── answers ───────────────────────────────

const json = (description, schema, type = 'application/json') => ({ description, content: { [type]: { schema } } })
const plain = (description) => json(description, S, 'text/plain')
const empty = (description) => ({ description })
const problem = (description) => json(description, ref('Problem'), 'application/problem+json')
const BINARY = { type: 'string', format: 'binary' }

const NO_KEY = 'No key, or one that viz does not know.'
const metricErrors = {
  400: json('`bad_data`: the request cannot be read.', ref('PromError')),
  401: json(`\`unauthorized\`: ${NO_KEY[0].toLowerCase()}${NO_KEY.slice(1)}`, ref('PromError')),
  403: json('`forbidden`: the key has no `read` scope.', ref('PromError')),
  422: json('`execution`: it is over a limit, or cannot be computed. `unsupported`: viz does not do this.', ref('PromError')),
  503: json('`unavailable` or `timeout`: try again after a pause.', ref('PromError')),
}
/** Tempo's and Loki's errors are text. */
const textErrors = {
  400: plain('The request cannot be read; the text says why.'),
  401: plain(NO_KEY),
  403: plain('The key has no `read` scope.'),
  422: plain('It is over a limit, or viz does not do this.'),
  503: plain('Try again after a pause.'),
}

// ─────────────────────────────── kinds of routes ───────────────────────────────

const PROTOBUF = 'application/x-protobuf'
const TYPE = 'A content type or an encoding that this path does not take.'
/**
 * A path that takes data. `format` and `signal` are also the words of the table on Send data. `otlp` names the schema of the answer:
 * OTLP is answered 200 and told what was refused, the others 204, or 400 when a part was refused. `rated`: a tenant can have a byte
 * rate for this signal, the only thing that is answered 429 (contracts/BATCH.md), and a deployment can be without it.
 */
function takes(id, path, signal, format, more, types, { otlp, rated = false } = {}) {
  const say = otlp ? (d) => ({ description: d, content: { 'application/json': { schema: ref('OtlpError') }, [PROTOBUF]: { schema: BINARY } } }) : plain
  return {
    id,
    tag: 'ingest',
    path,
    methods: ['POST'],
    scope: 'write',
    signal,
    format,
    what: `Take ${signal}: ${format}`,
    more,
    params: [],
    requestBody: { required: true, content: Object.fromEntries(Object.entries(types).map(([t, schema]) => [t, { schema: schema ?? BINARY }])) },
    answers: {
      ...(otlp ? { 200: { description: 'Stored. `partialSuccess` counts what was refused, and says why.', content: { 'application/json': { schema: ref(otlp) }, [PROTOBUF]: { schema: BINARY } } } } : { 204: empty('Stored.') }),
      400: say(otlp ? 'The body cannot be read; nothing was stored.' : 'The body cannot be read, or a part of it was refused: then the text says how many and why, and the rest is stored.'),
      401: say(NO_KEY),
      403: say('The key has no `write` scope.'),
      ...(rated ? { 404: plain(`This deployment does not take ${signal}.`) } : {}),
      413: say('The body is over a limit; nothing was stored.'),
      415: otlp ? { description: TYPE, content: { ...say('').content, 'text/plain': { schema: S } } } : plain(TYPE),
      ...(rated ? { 429: say(`Over the tenant's rate for ${signal}; nothing was stored. Send all of it again after \`Retry-After\`.`) } : {}),
      503: say('viz cannot take it now. Send all of it again after `Retry-After`; what was stored already is not counted twice.'),
    },
  }
}
const otlpBody = (field) => ({ [PROTOBUF]: null, 'application/json': object({ [field]: list(ANY) }) })

const TIMEOUT = p('timeout', { everywhere: true })
const query = (tag, errors, done) => (id, path, methods, what, params, answer, extra = {}) => {
  const { answers, ...rest } = extra
  return { id, tag, path, methods, scope: 'read', what, params: [...params, TIMEOUT], answers: { 200: json(done, ref(answer)), ...errors, ...answers }, ...rest }
}
const metrics = query('metrics', metricErrors, 'The answer.')
const logs = query('logs', textErrors, 'The answer.')
const traces = query('traces', textErrors, 'The answer. It has no envelope.')
const BOTH = ['GET', 'POST']
const GET = ['GET']
/** A trace by its id: as JSON or as protobuf, and 404 when there is none. */
const oneTrace = (answer) => ({
  not: '`q` and span pruning for one trace',
  also: '`start`, `end` (a hint, to find it faster)',
  more: 'With `Accept: application/protobuf` the answer is protobuf.',
  answers: { 200: { description: 'The trace.', content: { 'application/json': { schema: ref(answer) }, 'application/protobuf': { schema: BINARY } } }, 404: plain('No such trace in the time asked for.') },
})

const ARGUMENTS = { required: true, content: { 'application/json': { schema: ANY } } }
const FROM_A_PAGE = 'the request comes from a web page (`Origin`) that is not allowed.'
const agent = (id, method, path, what, answers, extra = {}) => ({ id, tag: 'agent', path, methods: [method], scope: 'any', what, params: [], answers: { 401: problem(`${NO_KEY} A token from the sign-in is for \`/mcp\` only.`), 403: problem(`Refused: ${FROM_A_PAGE}`), 503: problem('Try again after a pause.'), ...answers }, ...extra })
const signIn = (id, method, path, what, answers, extra = {}) => ({ id, tag: 'sign-in', path, methods: [method], scope: null, what, params: [], answers, ...extra })
const refused = (description) => json(description, ref('SignInError'))
const TOO_MANY = refused('Too many requests from this network, or with this credential; try again after `Retry-After`.')
const LATER = refused('Try again after a pause; nothing was changed.')
const form = (fields, required) => ({ required: true, content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', required, properties: Object.fromEntries(Object.entries(fields).map(([k, d]) => [k, said(S, d)])) } } } })
/** What a browser and a terminal get from the sign-in's page, and a program that asks for its own type. */
const page = (description, type, schema) => ({ description, content: { 'text/html': { schema: S }, 'text/plain': { schema: S }, [type]: { schema } } })
const notApproved = (description) => page(description, 'application/problem+json', ref('Problem'))
/** An error of MCP: a message of the protocol, or a problem where viz refuses the request before it reads the message. */
const rpc = (description) => json(description, ref('JsonRpcMessage'))
const rpcOrProblem = (description) => ({ description, content: { 'application/json': { schema: ref('JsonRpcMessage') }, 'application/problem+json': { schema: ref('Problem') } } })

// ─────────────────────────────── the list ───────────────────────────────

export const ROUTES = [
  takes('remoteWrite', '/api/v1/write', 'metrics', 'Prometheus Remote Write 1.0', 'A snappy-compressed protobuf WriteRequest. Remote Write 2.0 is refused with 415.', { [PROTOBUF]: null }),
  takes('remoteWritePush', '/api/v1/push', 'metrics', 'Prometheus Remote Write 1.0, at the path of Mimir and Cortex', 'The same endpoint as `/api/v1/write`, for a sender whose configuration has the path that Mimir and Cortex use.', { [PROTOBUF]: null }),
  takes('otlpMetrics', '/v1/metrics', 'metrics', 'OTLP/HTTP', 'An ExportMetricsServiceRequest as protobuf or JSON, optionally compressed with gzip.', otlpBody('resourceMetrics'), { otlp: 'OtlpMetricsAnswer' }),
  takes('otlpTraces', '/v1/traces', 'traces', 'OTLP/HTTP', 'An ExportTraceServiceRequest as protobuf or JSON, optionally compressed with gzip.', otlpBody('resourceSpans'), { otlp: 'OtlpTracesAnswer', rated: true }),
  takes('otlpLogs', '/v1/logs', 'logs', 'OTLP/HTTP', 'An ExportLogsServiceRequest as protobuf or JSON, optionally compressed with gzip.', otlpBody('resourceLogs'), { otlp: 'OtlpLogsAnswer', rated: true }),
  takes('lokiPush', '/loki/api/v1/push', 'logs', 'Loki push', 'JSON, optionally compressed with gzip, or snappy-compressed protobuf.', { 'application/json': ref('LokiPush'), [PROTOBUF]: null }, { rated: true }),

  // Prometheus' HTTP API. Where the parameters are read: query/src/index.ts and query/src/params.ts.
  metrics('query', '/api/v1/query', BOTH, 'Run PromQL at one time', [need('query'), p('time', { gives: 'now' }), cut('series')], 'MetricAnswer'),
  metrics('queryRange', '/api/v1/query_range', BOTH, 'Run PromQL over a time range', [...PROMQL_RANGE, cut('series')], 'MetricAnswer'),
  metrics('labels', '/api/v1/labels', BOTH, 'List the names of labels', [p('match[]'), ...ALL_DATA, cut('names')], 'NamesAnswer'),
  metrics('labelValues', '/api/v1/label/{name}/values', GET, 'List the values of one label; those of `__name__` are the metrics', [inPath('name', 'The label.'), p('match[]'), ...ALL_DATA, cut('values')], 'NamesAnswer'),
  metrics('series', '/api/v1/series', BOTH, 'List the series that match', [need('match[]'), ...ALL_DATA, cut('series')], 'SeriesAnswer'),
  metrics('metadata', '/api/v1/metadata', GET, 'Answer an empty object: viz keeps no metadata of metrics', [], 'MetadataAnswer'),
  metrics('buildInfo', '/api/v1/status/buildinfo', GET, 'Name a version, for a client that checks one', [], 'BuildInfoAnswer'),
  metrics('tsdbStatus', '/api/v1/status/tsdb', GET, 'Count the series, by metric and by label', REPORT, 'TsdbStatusAnswer'),
  metrics('cardinality', '/api/v1/status/cardinality', GET, 'Count the series in more detail, and the new ones', [...REPORT, p('lookback', { gives: 'as long as the range', description: 'A duration: a series seen this long before start is not new.' })], 'CardinalityAnswer', { more: 'viz\'s own; Prometheus has no such path.' }),
  metrics('plan', '/api/v1/plan', BOTH, 'Say what a query would read, without running it', [need('query', { description: 'The query, in the language that `lang` names.' }), p('lang', { gives: '`promql`', schema: { enum: ['promql', 'traceql', 'logql'] }, description: 'The language of the query.' }), p('time', { gives: 'now' }), p('start', { description: `${TIME} With end and step, in place of time.` }), p('end'), p('step')], 'PlanAnswer', { more: 'viz\'s own; Prometheus has no such path. It takes the parameters of an instant query, or those of a range query. For TraceQL and LogQL the answer is a SignalPlan.', also: '`lang` (`promql`); `time` (now), or `start`, `end` and `step` together' }),

  // Tempo's HTTP API: query/src/sigroutes.ts.
  traces('searchTraces', '/api/search', GET, 'Find the traces that match a TraceQL query', [p('q', { gives: 'every trace', description: 'TraceQL.' }), ...TEMPO_RANGE, atMost('20', 'At most this many traces.'), p('spss', { gives: '3', schema: INT, description: 'At most this many spans of each trace.' })], 'TraceSearch', { not: 'search by tags (`tags`, `minDuration`, `maxDuration`)' }),
  traces('trace', '/api/traces/{id}', GET, 'Read one trace', TRACE_ID, 'Trace', oneTrace('Trace')),
  traces('traceV2', '/api/v2/traces/{id}', GET, 'Read one trace, in the form of version 2', TRACE_ID, 'TraceV2', oneTrace('TraceV2')),
  traces('traceTags', '/api/search/tags', GET, 'List the names of attributes', [TAG_SCOPE, ...TEMPO_RANGE, every], 'TagNames'),
  traces('traceTagsV2', '/api/v2/search/tags', GET, 'List the names of attributes, by scope', [TAG_SCOPE, ...TEMPO_RANGE, every], 'TagNamesByScope'),
  traces('traceTagValues', '/api/search/tag/{tag}/values', GET, 'List the values of one attribute', [inPath('tag', 'The attribute.'), ...TEMPO_RANGE, every], 'TagValues'),
  traces('traceTagValuesV2', '/api/v2/search/tag/{tag}/values', GET, 'List the values of one attribute, with their types', [inPath('tag', 'The attribute with its scope, such as resource.service.name.'), p('q', { gives: 'every trace', description: 'TraceQL: only the values in spans that match.' }), ...TEMPO_RANGE, every], 'TypedTagValues'),
  traces('traceMetricsRange', '/api/metrics/query_range', GET, 'Run TraceQL metrics over a time range', [TRACEQL_METRICS, ...TEMPO_METRICS_RANGE, p('step', { gives: 'a 250th of the range', description: DURATION })], 'TraceMetricsRange', { not: 'exemplars', also: '`start` and `end` together (the last hour), or `since`; `step` (a 250th of the range)' }),
  traces('traceMetrics', '/api/metrics/query', GET, 'Run TraceQL metrics, one value for the whole range', [TRACEQL_METRICS, ...TEMPO_METRICS_RANGE], 'TraceMetricsInstant', { not: 'exemplars', also: '`start` and `end` together (the last hour), or `since`' }),
  { id: 'echo', tag: 'traces', path: '/api/echo', methods: GET, scope: 'read', what: 'Answer `echo`, so that a data source can test its address and its key', params: [TIMEOUT], answers: { 200: plain('echo'), 401: textErrors[401], 403: textErrors[403] } },

  // Loki's HTTP API: query/src/sigroutes.ts.
  logs('queryLogs', '/loki/api/v1/query_range', BOTH, 'Run LogQL over a time range: lines, or a metric', [need('query', { description: 'LogQL.' }), ...lokiRange('an hour before `end`'), p('step', { gives: 'a 250th of the range', description: `For a metric. ${DURATION}` }), ...LINES], 'LogAnswer', { not: '`interval`' }),
  logs('queryLogMetric', '/loki/api/v1/query', BOTH, 'Run a LogQL metric at one time', [need('query', { description: 'A LogQL metric query such as sum(count_over_time({service_name="checkout"}[5m])).' }), p('time', { gives: 'now', description: LOKI_TIME })], 'LogAnswer', { not: 'a log query at `/loki/api/v1/query` (400, as in Loki)' }),
  logs('logLabels', '/loki/api/v1/labels', BOTH, 'List the names of stream labels', [p('query', { description: 'A stream selector: only the labels of these streams.' }), ...lokiRange('6 hours before `end`')], 'NamesAnswer'),
  logs('logLabelValues', '/loki/api/v1/label/{name}/values', BOTH, 'List the values of one stream label', [inPath('name', 'The label.'), p('query', { description: 'A stream selector: only the values in these streams.' }), ...lokiRange('6 hours before `end`')], 'NamesAnswer'),
  logs('logStreams', '/loki/api/v1/series', BOTH, 'List the streams that match', [need('match[]', { description: 'A stream selector such as {service_name="checkout"}. It may be given several times.' }), ...lokiRange('6 hours before `end`')], 'SeriesAnswer'),

  // The tools of MCP as JSON: mcp/src/rest.ts.
  agent('agentIndex', 'GET', '/api/v1/agent', 'List the tools this key may call, with their arguments, the resources and the prompts', { 200: json('The index.', ref('AgentIndex')) }),
  agent('listTools', 'GET', '/api/v1/agent/tools', 'List the tools alone', { 200: json('The tools.', object({ tools: list(ref('AgentTool')) })) }),
  agent('callTool', 'POST', '/api/v1/agent/tools/{name}', 'Call a tool: its arguments are the body, a JSON object', {
    200: json('What the tool answers.', ref('ToolAnswer')),
    400: problem('The arguments are wrong, or the query is; `fix` says what to change.'),
    403: problem(`The key has not every scope the tool needs, or ${FROM_A_PAGE}`),
    404: problem('No such tool, or nothing of that name.'),
    409: problem('The dashboard or the proposal has changed since it was read, or may not be changed this way.'),
    413: problem('The body is over 1 MiB, or what it describes is too large.'),
    415: problem('The body is not sent as application/json.'),
    422: problem('The dashboard, the change or the monitor is not valid, or the query cannot be computed.'),
    428: problem('The change has to name the revision that it was made from; the answer has the current one.'),
    429: problem('The budget of this key is used up.'),
    501: problem('This deployment does not have what the tool needs.'),
    504: problem('The monitors took too long over a backtest: ask for a shorter range, or a longer step.'),
  }, { row: 'Call a tool: its arguments are the body, a JSON object. The answer has the structured result, and `text`', scopeAs: 'the tool\'s', more: 'Every tool with its arguments and the scopes it needs: /docs/mcp/tools. A refusal by the tool has the fields of a problem, and beside them those of an answer: `ok` (false), `tool`, `text` and `usage`.', params: [inPath('name', 'The tool, such as query.')], requestBody: ARGUMENTS }),
  agent('listResources', 'GET', '/api/v1/agent/resources', 'List the resources', { 200: json('The resources.', object({ resources: list(ref('AgentResource')), resourceTemplates: list(ref('AgentResourceTemplate')) })) }),
  agent('readResource', 'GET', '/api/v1/agent/resources/read', 'Read one resource', { 200: json('The resource.', object({ uri: S, mimeType: S, text: S })), 404: problem('No such resource.') }, { row: 'Read one resource, named by the parameter `uri`, such as `viz://catalog/panels`', params: [need('uri', { description: 'Such as viz://catalog/panels.' })] }),
  agent('listPrompts', 'GET', '/api/v1/agent/prompts', 'List the prompts', { 200: json('The prompts.', object({ prompts: list(ref('AgentPrompt')) })) }),
  agent('getPrompt', 'POST', '/api/v1/agent/prompts/{name}', 'Fill in a prompt: its arguments are the body, a JSON object', { 200: json('The prompt.', object({ description: S, messages: list(object({ role: S, content: object({ type: S, text: S }) })) })), 400: problem('An argument is missing or not one of the prompt\'s, or the body is not a JSON object.'), 404: problem('No such prompt.'), 413: problem('The body is over 1 MiB.'), 415: problem('The body is not sent as application/json.') }, { row: 'Fill in a prompt: its arguments are the body, a JSON object. The answer has `description` and `messages`', scopeAs: 'the prompt\'s', params: [inPath('name', 'The prompt, such as investigate-service.')], requestBody: ARGUMENTS }),

  {
    id: 'mcp', tag: 'mcp', path: '/mcp', methods: ['POST'], scope: 'any', scopeAs: 'any; each tool has its own', what: 'Take messages of the Model Context Protocol: Streamable HTTP, without sessions',
    more: 'One JSON-RPC message in the body; with revision 2025-03-26 of the protocol also a list of at most 10. The answer is server-sent events, one for each message that asks for an answer, or JSON. The credential is a key, or a token from the sign-in. See /docs/mcp.', params: [],
    requestBody: { required: true, content: { 'application/json': { schema: { oneOf: [ref('JsonRpcMessage'), { type: 'array', items: ref('JsonRpcMessage'), minItems: 1, maxItems: 10 }] } } } },
    answers: {
      200: { description: 'The answer to the message, an error of the protocol included.', content: { 'application/json': { schema: ref('JsonRpcMessage') }, 'text/event-stream': { schema: said(S, 'Events whose data is a JSON-RPC message each.') } } },
      202: empty('A notification, taken.'),
      400: rpcOrProblem('Not a JSON-RPC message, or a header that does not agree with it.'),
      401: rpc('No credential, or one that is not valid. `WWW-Authenticate` says where to sign in.'),
      403: rpcOrProblem(`The credential has not every scope the call needs, or ${FROM_A_PAGE}`),
      404: rpc('A method that this revision of the protocol does not have.'),
      405: rpc('Only POST.'),
      406: rpc('`Accept` has to name application/json and text/event-stream.'),
      413: rpc('The body is over 4 MiB.'),
      415: rpc('The body is not sent as application/json.'),
      429: rpc('Too many requests with this token; try again after `Retry-After`.'),
      503: rpcOrProblem('The credential could not be checked; try again after a pause.'),
    },
  },
  signIn('mcpMetadata', 'GET', '/.well-known/oauth-protected-resource/mcp', 'Say where a client of `/mcp` signs in (RFC 9728)', { 200: json('The metadata.', ref('ProtectedResource')) }, { more: 'Without `/mcp` at the end the address answers 404, and names this one.' }),
  signIn('signInMetadata', 'GET', '/.well-known/oauth-authorization-server', 'Say what the sign-in offers (RFC 8414)', { 200: json('The metadata.', ref('SignInMetadata')) }),
  signIn('registerClient', 'POST', '/oauth/register', 'Register a client (RFC 7591)', { 201: json('The client, with its `client_id`.', ref('RegisteredClient')), 400: refused('The registration is not valid.'), 429: TOO_MANY, 503: LATER }, { more: 'Only public clients. One whose id is the https address of its metadata document has no need to.', requestBody: { required: true, content: { 'application/json': { schema: ref('ClientMetadata') } } } }),
  signIn('authorize', 'GET', '/oauth/authorize', 'Ask a person to let a client in', {
    200: page('The page for the person: who asks, and for what.', OAUTH_REQUEST_TYPE, ref('SignInRequest')),
    400: notApproved('What is wrong with the request.'),
    403: plain('A page of another site asked for it.'),
    429: notApproved('Too many requests from this network; try again after `Retry-After`.'),
    503: notApproved('The client\'s metadata document could not be read; try again.'),
  }, {
    more: `A page to approve on in a browser, plain text for any other client, and JSON with \`Accept: ${OAUTH_REQUEST_TYPE}\`. It gives no code by itself: a person approves, with a key that has the scope admin.`,
    params: [
      need('response_type', { schema: { const: 'code' }, description: 'code' }),
      need('client_id', { description: 'From the registration, or the https address of the client\'s metadata document.' }),
      need('redirect_uri', { description: 'One of the client\'s.' }),
      need('code_challenge', { description: 'PKCE (RFC 7636).' }),
      need('code_challenge_method', { schema: { const: 'S256' }, description: 'S256' }),
      p('scope', { gives: 'what the metadata of /mcp names', description: 'Separated by spaces.' }),
      p('state', { description: 'Comes back with the code.' }),
      p('resource', { description: 'The address of the MCP endpoint (RFC 8707).' }),
    ],
  }),
  signIn('token', 'POST', '/oauth/token', 'Get tokens for a code, or for a refresh token', { 200: json('The tokens.', ref('Tokens')), 400: refused('The code or the refresh token is not valid, or a field is missing.'), 401: refused('The client is not known.'), 429: TOO_MANY, 503: LATER }, {
    more: 'A refresh token works once: the answer has the next one.',
    requestBody: form({ grant_type: 'authorization_code or refresh_token.', client_id: 'As in the authorization request.', code: 'With grant_type authorization_code.', redirect_uri: 'As in the authorization request.', code_verifier: 'PKCE.', refresh_token: 'With grant_type refresh_token.', scope: 'With a refresh token: fewer scopes than were approved.', resource: 'The address of the MCP endpoint.' }, ['grant_type', 'client_id']),
  }),
  signIn('revoke', 'POST', '/oauth/revoke', 'End a token (RFC 7009)', { 200: empty('It is not valid any more, or never was.'), 400: refused('A field is missing.'), 429: TOO_MANY, 503: LATER }, { more: 'An access token ends by itself; a refresh token ends the connection, with every token of it.', requestBody: form({ token: 'An access token or a refresh token.', client_id: 'The client it was given to.' }, ['token', 'client_id']) }),

  { id: 'health', tag: 'health', path: '/healthz', methods: GET, scope: null, what: 'Say whether each part of viz answers and has what it needs', more: 'It does not say that data is stored: send a sample and read it back for that. What a probe may rely on is the HTTP status.', params: [], answers: { 200: json('Every part answers and has the bindings it needs.', ref('DeploymentHealth')), 503: json('One does not; `notes` says which, and what it lacks.', ref('DeploymentHealth')) } },
]

/** Addresses the gateway passes on and that are answered 404, and the address that answers in place of each. In no table and not in the document. */
export const NOT_SERVED = { '/.well-known/oauth-protected-resource': '/.well-known/oauth-protected-resource/mcp' }
