// The HTTP routes that no service of viz describes in an OpenAPI document of its own: what takes data in, the three query APIs, the
// agent API, MCP with its sign-in, and health. One entry here is the route's operation in /openapi.json (lib/openapi.mjs), its row in
// the Reference and, for a query route, its row of parameters on the Query page (lib/generate.mjs), so the three cannot differ.
// test/drift.test.mjs holds the paths to the gateway's own tables: a route added there without an entry here fails, and so does an
// entry for a path the gateway does not route.
//
// An entry: `id` is the operation's name for a generated client (the POST form of a route that also has GET is `<id>Post`); `tag` the
// group; `what` the words of the Reference and the operation's summary; `more` the rest of its description; `params` its parameters;
// `not` what the original API has here and viz does not; `answers` its responses by status.

const S = { type: 'string' }
const INT = { type: 'integer', minimum: 0 }
const list = (items) => ({ type: 'array', items })
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', ...(required.length ? { required } : {}), properties })
const ref = (name) => ({ $ref: `#/components/schemas/${name}` })
const map = (values) => ({ type: 'object', additionalProperties: values })

/** The answers' schemas. Each holds what an answer always has; a field an answer may leave out is not required. */
export const SCHEMAS = {
  // Prometheus' API, and Loki's, which has the same envelope.
  MetricAnswer: object({ status: { const: 'success' }, data: ref('MetricResult'), warnings: list(S) }, ['status', 'data']),
  MetricResult: object({
    resultType: { enum: ['vector', 'matrix', 'scalar', 'string'] },
    result: { ...list({}), description: 'vector: [{"metric": {labels}, "value": [seconds, "value"]}]. matrix: [{"metric": {labels}, "values": [[seconds, "value"], …]}]. scalar and string: [seconds, "value"]. A value is text, because a number in JSON cannot be NaN or +Inf.' },
  }),
  NamesAnswer: object({ status: { const: 'success' }, data: list(S), warnings: list(S) }, ['status', 'data']),
  SeriesAnswer: object({ status: { const: 'success' }, data: { ...list(map(S)), description: 'The labels of each one.' }, warnings: list(S) }, ['status', 'data']),
  ObjectAnswer: object({ status: { const: 'success' }, data: { type: 'object' } }),
  PlanAnswer: object({ status: { const: 'success' }, data: ref('QueryPlan') }),
  QueryPlan: object({
    execution: { enum: ['single', 'split', 'none'], description: 'In one place, split over several, or nothing to read.' },
    splitReason: { ...S, description: 'Why it is not split; empty when it is.' },
    leaves: { ...INT, description: 'Over how many places it would be split.' },
    filesListed: { ...INT, description: 'Files of the tenant that the time range touches.' },
    filesSkipped: { ...INT, description: 'Of those, the ones that hold nothing the query asks for.' },
    filesToRead: INT,
    bytesToRead: INT,
    scanSamples: { ...INT, description: 'At most this many samples would be read.' },
    seriesEstimate: { ...INT, description: 'About how many series.' },
    refusal: { oneOf: [{ type: 'null' }, object({ errorType: S, error: S })], description: 'What a limit would say to the query before anything is read, or null. A query without one can still go over a limit while it runs.' },
    ledgerVersion: INT,
  }, ['execution', 'filesToRead', 'bytesToRead', 'scanSamples', 'seriesEstimate', 'refusal']),
  LogAnswer: object({ status: { const: 'success' }, data: ref('LogResult') }),
  LogResult: object({
    resultType: { enum: ['streams', 'matrix', 'vector'] },
    result: { ...list({}), description: 'streams: [{"stream": {labels}, "values": [["nanoseconds", "line"], …]}]. matrix and vector: as Prometheus answers them.' },
    stats: { type: 'object', description: 'How much was read, in Loki\'s form.' },
  }, ['resultType', 'result']),

  // Tempo's API. Its answers have no envelope.
  Trace: object({ batches: list(ref('ResourceSpans')) }),
  TraceV2: object({ trace: ref('Trace') }),
  ResourceSpans: object({ resource: object({ attributes: list(ref('Attribute')) }, []), scopeSpans: list(object({ scope: object({ name: S, version: S, attributes: list(ref('Attribute')) }, []), spans: list(ref('Span')) }, ['spans'])) }, ['scopeSpans']),
  Span: object({
    traceId: { ...S, description: 'Base64, as in OpenTelemetry\'s protobuf form of JSON. A search answers ids in hexadecimal.' },
    spanId: { ...S, description: 'Base64.' },
    parentSpanId: { ...S, description: 'Base64; absent on a root span.' },
    name: S,
    kind: { ...S, description: 'SPAN_KIND_SERVER, SPAN_KIND_CLIENT, SPAN_KIND_INTERNAL, SPAN_KIND_PRODUCER or SPAN_KIND_CONSUMER.' },
    startTimeUnixNano: { ...S, description: 'Nanoseconds, as text.' },
    endTimeUnixNano: { ...S, description: 'Nanoseconds, as text.' },
    attributes: list(ref('Attribute')),
    events: list({ type: 'object' }),
    links: list({ type: 'object' }),
    status: object({ code: { ...S, description: 'STATUS_CODE_OK or STATUS_CODE_ERROR; absent when it was not set.' }, message: S }, []),
  }, ['traceId', 'spanId', 'name', 'startTimeUnixNano', 'endTimeUnixNano']),
  Attribute: object({ key: S, value: { type: 'object', description: 'One field, named by the type: stringValue, boolValue, intValue (as text), doubleValue, bytesValue (base64), arrayValue or kvlistValue.' } }),
  TraceSearch: object({ traces: list(ref('FoundTrace')), metrics: { type: 'object', description: 'How much was read.' } }, ['traces']),
  FoundTrace: object({
    traceID: { ...S, description: 'Hexadecimal: what /api/traces/{id} takes.' },
    rootServiceName: S,
    rootTraceName: S,
    startTimeUnixNano: { ...S, description: 'Nanoseconds, as text.' },
    durationMs: INT,
    spanSets: list(ref('SpanSet')),
    spanSet: ref('SpanSet'),
    serviceStats: map(object({ spanCount: INT, errorCount: INT }, [])),
  }, ['traceID', 'startTimeUnixNano']),
  SpanSet: object({ matched: { ...INT, description: 'How many spans of the trace match.' }, spans: { ...list({ type: 'object' }), description: 'The first of them; `spss` says how many.' } }, ['spans']),
  TagNames: object({ tagNames: list(S) }),
  TagNamesByScope: object({ scopes: list(object({ name: S, tags: list(S) })) }),
  TagValues: object({ tagValues: list(S) }),
  TypedTagValues: object({ tagValues: list(object({ type: S, value: S })) }),
  TraceMetrics: object({ series: list(object({ labels: list(ref('Attribute')), samples: list(object({ timestampMs: { ...S, description: 'Milliseconds, as text.' }, value: { type: 'number' } })) })) }),

  // What takes data in.
  OtlpMetricsAnswer: object({ partialSuccess: object({ rejectedDataPoints: { ...S, description: 'A count, as text.' }, errorMessage: S }, []) }, []),
  OtlpTracesAnswer: object({ partialSuccess: object({ rejectedSpans: { ...S, description: 'A count, as text.' }, errorMessage: S }, []) }, []),
  OtlpLogsAnswer: object({ partialSuccess: object({ rejectedLogRecords: { ...S, description: 'A count, as text.' }, errorMessage: S }, []) }, []),
  OtlpError: { ...object({ code: { type: 'integer' }, message: S }, ['message']), description: 'google.rpc.Status, as OTLP/HTTP asks for.' },
  LokiPush: { ...object({ streams: list(object({ stream: { ...map(S), description: 'The labels.' }, values: { ...list(list({})), description: '["nanoseconds as text", "line"], and a third member for metadata: {"name": "value"}.' } })) }), description: 'A Loki push.' },

  // The agent API.
  AgentIndex: object({ server: { type: 'object' }, instructions: S, tools: list(ref('AgentTool')), resources: list({ type: 'object' }), resourceTemplates: list({ type: 'object' }), prompts: list({ type: 'object' }) }, ['tools']),
  AgentTool: object({ name: S, title: S, description: S, scopes: list(S), readOnly: { type: 'boolean' }, destructive: { type: 'boolean' }, idempotent: { type: 'boolean' }, openWorld: { type: 'boolean' }, inputSchema: { type: 'object', description: 'The JSON Schema of the arguments.' } }, ['name', 'description', 'scopes', 'inputSchema']),
  ToolAnswer: { ...object({ tool: S, ok: { type: 'boolean' }, text: { ...S, description: 'The answer in words and tables, the same as over MCP.' }, data: { type: 'object', description: 'The answer as data. What it holds depends on the tool.' }, truncated: { type: 'boolean' }, cursor: { oneOf: [S, { type: 'null' }], description: 'Send it back as the argument "cursor" for the rest.' }, tokens: INT, usage: { type: 'object', description: 'What the call read.' }, error: object({ code: S, message: S, fix: S, status: { type: 'integer' } }) }, ['tool', 'ok', 'text']), additionalProperties: true },
}

/** The words for a parameter wherever it means the same. */
const TIME = 'Unix seconds or RFC 3339.'
const NAMES = {
  query: 'PromQL.',
  time: `${TIME} Now when left out.`,
  start: TIME,
  end: TIME,
  step: 'Seconds, or a duration such as 1m.',
  timeout: 'Seconds, or a duration. It can only shorten the time a query may take.',
  'match[]': 'A series selector such as up{job="api"}. It may be given several times.',
}
/** `needs`: without it the request is refused. `gives`: what a parameter left out stands for, as the pages print it in brackets. */
const p = (name, over = {}) => ({ name, in: 'query', description: NAMES[name], schema: name === 'match[]' ? list(S) : S, ...over })
const need = (name, over) => p(name, { ...over, needs: true })
const series = (what) => p('limit', { gives: 'all', schema: INT, description: `At most this many ${what}; 0 or left out is all. A cut answer carries a warning.` })
const inPath = (name, description) => ({ name, in: 'path', description, schema: S })
const NANOS = 'Unix seconds (at most ten digits), Unix nanoseconds, or RFC 3339.'
const logRange = (gives) => [p('start', { gives, description: NANOS }), p('end', { gives: 'now', description: NANOS }), p('since', { description: 'A duration before `end`, in place of `start`.' })]
const SECONDS = 'Unix seconds.'
const traceRange = [p('start', { gives: 'an hour ago', description: SECONDS }), p('end', { gives: 'now', description: SECONDS })]
const traceMetricsRange = [p('start', { gives: 'an hour ago', description: 'Unix seconds or nanoseconds, or RFC 3339; needs `end`.' }), p('end', { gives: 'now', description: 'Unix seconds or nanoseconds, or RFC 3339; needs `start`.' }), p('since', { description: 'A duration before now, in place of `start` and `end`.' })]
const every = p('limit', { gives: 'all', schema: INT, description: 'At most this many; 0 or left out is all.' })

const json = (description, schema) => ({ description, content: { 'application/json': { schema } } })
const plain = (description) => ({ description, content: { 'text/plain': { schema: S } } })
const empty = (description) => ({ description })

const PROTOBUF = 'application/x-protobuf'
/** One path that takes data. `otlp`: it answers 200 and counts what it refused; the others answer 204, or 400 when they refused a part. */
function takes(types, otlp) {
  const say = otlp ? (d) => ({ description: d, content: { 'application/json': { schema: ref('OtlpError') } } }) : plain
  return {
    requestBody: { required: true, content: Object.fromEntries(Object.entries(types).map(([t, schema]) => [t, { schema: schema ?? { type: 'string', format: 'binary' } }])) },
    answers: {
      ...(otlp ? { 200: json('Stored. `partialSuccess` counts what was refused, and says why.', ref(otlp)) } : { 204: empty('Stored.') }),
      400: say(otlp ? 'The body cannot be read; nothing was stored.' : 'The body cannot be read, or a part of it was refused: then the answer says how many and why, and the rest is stored.'),
      401: say('No key, or one that viz does not know.'),
      403: say('The key has no `write` scope.'),
      413: say('The body is over a limit; nothing was stored.'),
      415: say('A content type or an encoding this path does not take.'),
      429: say('Too much at once; nothing was stored. Send all of it again after `Retry-After`.'),
      503: say('viz cannot take it now. Send all of it again after `Retry-After`; what was stored is not counted twice.'),
    },
  }
}

const METRIC_ERRORS = {
  400: json('`bad_data`: the request cannot be read.', ref('PromError')),
  401: json('`unauthorized`: no key, or one that viz does not know.', ref('PromError')),
  403: json('`forbidden`: the key has no `read` scope.', ref('PromError')),
  422: json('`execution`: over a limit, or it cannot be computed. `unsupported`: viz does not do this.', ref('PromError')),
  503: json('`unavailable` or `timeout`: try again after a pause.', ref('PromError')),
}
/** Tempo's and Loki's errors are text. */
const TEXT_ERRORS = {
  400: plain('The request cannot be read; the text says why.'),
  401: plain('No key, or one that viz does not know.'),
  403: plain('The key has no `read` scope.'),
  422: plain('Over a limit, or viz does not do this.'),
  503: plain('Try again after a pause.'),
}

const metric = (id, path, methods, what, params, answer, extra = {}) => ({ id, tag: 'metrics', path, methods, scope: 'read', what, params, answers: { 200: json('The answer.', ref(answer)), ...METRIC_ERRORS }, ...extra })
const trace = (id, path, what, params, answer, extra = {}) => ({ id, tag: 'traces', path, methods: ['GET'], scope: 'read', what, params, answers: { 200: json('The answer, without an envelope.', ref(answer)), ...TEXT_ERRORS }, ...extra })
const log = (id, path, what, params, answer, extra = {}) => ({ id, tag: 'logs', path, methods: ['GET', 'POST'], scope: 'read', what, params, answers: { 200: json('The answer.', ref(answer)), ...TEXT_ERRORS }, ...extra })

const PROMQL_RANGE = [need('query'), need('start'), need('end'), need('step')]
const oneTrace = (answer) => ({
  not: '`q`, span pruning',
  more: 'With `Accept: application/protobuf` the answer is protobuf.',
  answers: { 200: { description: 'The trace.', content: { 'application/json': { schema: ref(answer) }, 'application/protobuf': { schema: { type: 'string', format: 'binary' } } } }, ...TEXT_ERRORS, 404: plain('No such trace in the time asked for.') },
})
const TRACE_ID = [inPath('id', 'The trace\'s id, in hexadecimal.'), p('start', { description: 'Unix seconds: look only from here. A hint that makes it faster.' }), p('end', { description: 'Unix seconds: look only up to here.' })]
const REPORT = [p('start', { gives: 'a day before `end`' }), p('end', { gives: 'now' }), p('range', { gives: '1d', description: 'A duration before `end`, in place of `start`.' }), p('limit', { gives: '10', schema: { type: 'integer', minimum: 1, maximum: 10000 }, description: 'Items per list.' })]

/** An error about the key itself has the fields of a problem; one from a tool is that tool's answer, with `ok` false. */
const keyError = (description) => json(description, ref('Problem'))
const agent = (id, method, path, what, answers, extra = {}) => ({ id, tag: 'agent', path, methods: [method], scope: 'any', what, params: [], answers: { ...answers, 401: keyError('No key, or one that viz does not know. A token from the sign-in is for /mcp only.') }, ...extra })
const ARGUMENTS = { required: true, content: { 'application/json': { schema: { type: 'object' } } } }
const signIn = (id, method, path, what, answers, extra = {}) => ({ id, tag: 'sign-in', path, methods: [method], scope: null, what, params: [], answers, ...extra })
const FORM = { required: true, content: { 'application/x-www-form-urlencoded': { schema: { type: 'object' } } } }

export const ROUTES = [
  // ── What takes data in ──
  { id: 'remoteWrite', tag: 'ingest', path: '/api/v1/write', methods: ['POST'], scope: 'write', what: 'Takes metrics, as Prometheus Remote Write 1.0', more: 'A snappy-compressed protobuf WriteRequest. Remote Write 2.0 is refused with 415.', params: [], ...takes({ [PROTOBUF]: null }) },
  { id: 'otlpMetrics', tag: 'ingest', path: '/v1/metrics', methods: ['POST'], scope: 'write', what: 'Takes metrics, as OTLP/HTTP', more: 'An ExportMetricsServiceRequest as protobuf or JSON, optionally gzip.', params: [], ...takes({ [PROTOBUF]: null, 'application/json': object({ resourceMetrics: list({ type: 'object' }) }) }, 'OtlpMetricsAnswer') },
  { id: 'otlpTraces', tag: 'ingest', path: '/v1/traces', methods: ['POST'], scope: 'write', what: 'Takes traces, as OTLP/HTTP', more: 'An ExportTraceServiceRequest as protobuf or JSON, optionally gzip.', params: [], ...takes({ [PROTOBUF]: null, 'application/json': object({ resourceSpans: list({ type: 'object' }) }) }, 'OtlpTracesAnswer') },
  { id: 'otlpLogs', tag: 'ingest', path: '/v1/logs', methods: ['POST'], scope: 'write', what: 'Takes logs, as OTLP/HTTP', more: 'An ExportLogsServiceRequest as protobuf or JSON, optionally gzip.', params: [], ...takes({ [PROTOBUF]: null, 'application/json': object({ resourceLogs: list({ type: 'object' }) }) }, 'OtlpLogsAnswer') },
  { id: 'lokiPush', tag: 'ingest', path: '/loki/api/v1/push', methods: ['POST'], scope: 'write', what: 'Takes logs, as a Loki push', more: 'JSON, or snappy-compressed protobuf.', params: [], ...takes({ 'application/json': ref('LokiPush'), [PROTOBUF]: null }) },

  // ── Metrics: Prometheus' HTTP API ──
  metric('query', '/api/v1/query', ['GET', 'POST'], 'PromQL at one time', [need('query'), p('time', { gives: 'now' }), p('timeout'), series('series')], 'MetricAnswer'),
  metric('queryRange', '/api/v1/query_range', ['GET', 'POST'], 'PromQL over a time range', [...PROMQL_RANGE, p('timeout'), series('series')], 'MetricAnswer'),
  metric('labels', '/api/v1/labels', ['GET', 'POST'], 'The names of labels', [p('match[]'), p('start'), p('end'), series('names')], 'NamesAnswer'),
  metric('labelValues', '/api/v1/label/{name}/values', ['GET'], 'The values of one label; those of `__name__` are the metrics', [inPath('name', 'The label.'), p('match[]'), p('start'), p('end'), series('values')], 'NamesAnswer'),
  metric('series', '/api/v1/series', ['GET', 'POST'], 'The series that match', [need('match[]'), p('start'), p('end'), series('series')], 'SeriesAnswer'),
  metric('metadata', '/api/v1/metadata', ['GET'], 'Always empty: viz keeps no metadata of metrics', [], 'ObjectAnswer'),
  metric('buildInfo', '/api/v1/status/buildinfo', ['GET'], 'A version, for a client that checks one', [], 'ObjectAnswer'),
  metric('tsdbStatus', '/api/v1/status/tsdb', ['GET'], 'How many series there are, by metric and by label', REPORT, 'ObjectAnswer'),
  metric('cardinality', '/api/v1/status/cardinality', ['GET'], 'The same in more detail, with the series that are new', [...REPORT, p('lookback', { gives: 'as long as the range', description: 'A duration: a series seen this long before `start` is not new.' })], 'ObjectAnswer'),
  metric('plan', '/api/v1/plan', ['GET', 'POST'], 'What a query would read, without running it', [need('query'), p('time', { gives: 'now' }), p('start', { description: `${TIME} With \`end\` and \`step\`, in place of \`time\`.` }), p('end'), p('step')], 'PlanAnswer', { more: 'Takes the parameters of an instant query, or of a range query.' }),

  // ── Traces: Tempo's HTTP API ──
  trace('trace', '/api/traces/{id}', 'One trace', TRACE_ID, 'Trace', oneTrace('Trace')),
  trace('traceV2', '/api/v2/traces/{id}', 'One trace, in the form of version 2', TRACE_ID, 'TraceV2', oneTrace('TraceV2')),
  trace('searchTraces', '/api/search', 'Traces that match a TraceQL query', [p('q', { gives: 'every trace', description: 'TraceQL.' }), ...traceRange, p('limit', { gives: '20', schema: INT, description: 'Traces.' }), p('spss', { gives: '3', schema: INT, description: 'Spans of each trace.' })], 'TraceSearch', { not: 'Search by tags (`tags`, `minDuration`, `maxDuration`)' }),
  trace('traceTags', '/api/search/tags', 'The names of attributes', [p('scope', { gives: 'all', description: 'resource, span, event, link, instrumentation or intrinsic.' }), ...traceRange, every], 'TagNames'),
  trace('traceTagsV2', '/api/v2/search/tags', 'The names of attributes, by scope', [p('scope', { gives: 'all', description: 'resource, span, event, link, instrumentation or intrinsic.' }), ...traceRange, every], 'TagNamesByScope'),
  trace('traceTagValues', '/api/search/tag/{tag}/values', 'The values of one attribute', [inPath('tag', 'The attribute.'), ...traceRange, every], 'TagValues'),
  trace('traceTagValuesV2', '/api/v2/search/tag/{tag}/values', 'The values of one attribute, with their types', [inPath('tag', 'The attribute, with its scope: resource.service.name.'), p('q', { gives: 'every trace', description: 'TraceQL: only the values in spans that match.' }), ...traceRange, every], 'TypedTagValues'),
  trace('traceMetricsRange', '/api/metrics/query_range', 'TraceQL metrics over a time range', [need('q', { description: 'A TraceQL metrics query, such as {} | rate().' }), ...traceMetricsRange, p('step', { gives: 'the range over 250', description: 'Seconds, or a duration.' })], 'TraceMetrics', { not: 'Exemplars' }),
  trace('traceMetrics', '/api/metrics/query', 'TraceQL metrics, one value for the whole range', [need('q', { description: 'A TraceQL metrics query, such as {} | rate().' }), ...traceMetricsRange], 'TraceMetrics', { not: 'Exemplars' }),
  { id: 'echo', tag: 'traces', path: '/api/echo', methods: ['GET'], scope: 'read', what: 'Answers `echo`, so that a data source can test its address and its key', params: [], answers: { 200: plain('echo'), 401: TEXT_ERRORS[401], 403: TEXT_ERRORS[403] } },

  // ── Logs: Loki's HTTP API ──
  log('queryLogs', '/loki/api/v1/query_range', 'LogQL over a time range: lines, or a metric', [need('query', { description: 'LogQL.' }), ...logRange('an hour before `end`'), p('step', { gives: 'the range over 250', description: 'For a metric: seconds, or a duration.' }), p('limit', { gives: '100', schema: INT, description: 'Lines.' }), p('direction', { gives: '`backward`', schema: { enum: ['backward', 'forward'] }, description: 'The newest lines first, or the oldest.' })], 'LogAnswer', { not: '`interval`' }),
  log('queryLogMetric', '/loki/api/v1/query', 'A LogQL metric at one time; a query for lines is refused, as in Loki', [need('query', { description: 'A LogQL metric query, such as sum(count_over_time({service_name="checkout"}[5m])).' }), p('time', { gives: 'now', description: NANOS })], 'LogAnswer'),
  log('logLabels', '/loki/api/v1/labels', 'The names of stream labels', [...logRange('6 hours before `end`'), p('query', { description: 'A stream selector: only the labels of these streams.' })], 'NamesAnswer'),
  log('logLabelValues', '/loki/api/v1/label/{name}/values', 'The values of one stream label', [inPath('name', 'The label.'), ...logRange('6 hours before `end`'), p('query', { description: 'A stream selector: only the values in these streams.' })], 'NamesAnswer'),
  log('logStreams', '/loki/api/v1/series', 'The streams that match', [need('match[]', { description: 'A stream selector such as {service_name="checkout"}. It may be given several times.' }), ...logRange('6 hours before `end`')], 'SeriesAnswer'),

  // ── The agent API ──
  agent('agentIndex', 'GET', '/api/v1/agent', 'The tools this key may call, with their arguments, the resources and the prompts', { 200: json('The index.', ref('AgentIndex')) }),
  agent('listTools', 'GET', '/api/v1/agent/tools', 'The tools alone', { 200: json('The tools.', object({ tools: list(ref('AgentTool')) })) }),
  agent('callTool', 'POST', '/api/v1/agent/tools/{name}', 'Calls a tool: its arguments are the body, a JSON object', { 200: json('What the tool answers.', ref('ToolAnswer')), 400: json('The arguments are wrong, or the query is; `error.fix` says what to change.', ref('ToolAnswer')), 403: json('The key lacks a scope the tool needs.', ref('ToolAnswer')), 404: json('No such tool, or nothing with this name.', ref('ToolAnswer')), 409: json('The dashboard or the proposal has moved on.', ref('ToolAnswer')), 422: json('The dashboard or the change is not valid.', ref('ToolAnswer')), 503: json('Try again after a pause.', ref('ToolAnswer')) }, { more: 'Every tool, its arguments and the scopes it needs: /docs/mcp/tools.', params: [inPath('name', 'The tool, such as query.')], requestBody: ARGUMENTS }),
  agent('listResources', 'GET', '/api/v1/agent/resources', 'The resources', { 200: json('The resources.', { type: 'object' }) }),
  agent('readResource', 'GET', '/api/v1/agent/resources/read', 'One resource', { 200: json('The resource.', object({ uri: S, mimeType: S, text: S })), 404: json('No such resource.', ref('ToolAnswer')) }, { params: [p('uri', { needs: true, description: 'Such as viz://catalog/panels.' })] }),
  agent('listPrompts', 'GET', '/api/v1/agent/prompts', 'The prompts', { 200: json('The prompts.', { type: 'object' }) }),
  agent('getPrompt', 'POST', '/api/v1/agent/prompts/{name}', 'Fills in a prompt: its arguments are the body', { 200: json('The prompt.', object({ description: S, messages: list({ type: 'object' }) })), 404: json('No such prompt.', ref('ToolAnswer')) }, { params: [inPath('name', 'The prompt, such as investigate-service.')], requestBody: ARGUMENTS }),

  // ── MCP and its sign-in ──
  { id: 'mcp', tag: 'mcp', path: '/mcp', methods: ['POST'], scope: 'any', what: 'The Model Context Protocol: Streamable HTTP, without sessions', more: 'One JSON-RPC message in the body. The answer is JSON, or one server-sent event. The credential is a key, or a token from the sign-in. See /docs/mcp.', params: [], requestBody: ARGUMENTS, answers: { 200: { description: 'A JSON-RPC answer.', content: { 'application/json': { schema: { type: 'object' } }, 'text/event-stream': { schema: S } } }, 202: empty('A notification, taken.'), 401: json('No key and no token, or one that viz does not know. `WWW-Authenticate` says where to sign in.', { type: 'object' }), 403: json('The token has not the scope that the call needs; `WWW-Authenticate` names it.', { type: 'object' }) } },
  signIn('mcpMetadata', 'GET', '/.well-known/oauth-protected-resource/mcp', 'Where a client of `/mcp` signs in (RFC 9728)', { 200: json('The metadata.', { type: 'object' }) }),
  signIn('signInMetadata', 'GET', '/.well-known/oauth-authorization-server', 'What the sign-in offers (RFC 8414)', { 200: json('The metadata.', { type: 'object' }) }),
  signIn('registerClient', 'POST', '/oauth/register', 'Registers a client (RFC 7591), if it has no metadata document of its own', { 201: json('The client, with its `client_id`.', { type: 'object' }), 400: json('The registration is not valid.', { type: 'object' }), 429: json('Too many; try again after `Retry-After`.', { type: 'object' }) }, { requestBody: ARGUMENTS }),
  signIn('authorize', 'GET', '/oauth/authorize', 'The page a person is sent to, to allow a client in', { 200: plain('A page that says who asks for what, and how to allow it.'), 400: plain('A page that says what is wrong.'), 429: plain('Too many; try again after `Retry-After`.'), 503: plain('The client\'s own description could not be read; try again.') }, { params: ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'resource', 'scope', 'state'].map((n) => p(n, { description: 'As in OAuth 2.1.', needs: ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method'].includes(n) })) }),
  signIn('token', 'POST', '/oauth/token', 'Gives a token for a code, or for a refresh token', { 200: json('The tokens.', { type: 'object' }), 400: json('The code or the token is not valid.', { type: 'object' }), 429: json('Too many; try again after `Retry-After`.', { type: 'object' }) }, { requestBody: FORM }),
  signIn('revoke', 'POST', '/oauth/revoke', 'Ends a token (RFC 7009)', { 200: empty('Ended, or it was not valid.'), 400: json('No token in the request.', { type: 'object' }) }, { requestBody: FORM }),

  // ── Health ──
  { id: 'health', tag: 'health', path: '/healthz', methods: ['GET'], scope: null, what: 'Whether each part of viz answers', params: [], answers: { 200: json('All of them do.', { type: 'object' }), 503: json('One does not.', { type: 'object' }) } },
]

/** Paths the gateway hands to a service that answers 404 there, on purpose or not yet, and what to use instead. On no table and not in the document. */
export const NOT_SERVED = {
  '/api/v1/push': '/api/v1/write',
  '/.well-known/oauth-protected-resource': '/.well-known/oauth-protected-resource/mcp',
}
