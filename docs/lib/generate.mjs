// The parts of the pages that are generated from what the code defines (docs/README.md, "What is generated"): a page writes
// {{block:<name>}} on a line of its own for a block, and {{n:<path>}} or {{v:<path>}} inside a sentence for one value (a number
// with thousands separators, or the value as it is; {{codes:<path>}} for a list of names, each as code), where <path> is a
// dotted path into lib/sources.mjs's facts. A name or a path that does not exist fails the build, and so does a field of a limit
// table that has no description here, or a description here for a field the code does not have: the words below are the only
// hand-written part, and they are held to the code.

/** A number as the pages print it: thousands separated by commas. */
export const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('en-US') : String(n))

const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ')
const code = (s) => '`' + String(s).replace(/`/g, '') + '`'
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n')
const bytes = (n) => (n % 1048576 === 0 ? `${fmt(n / 1048576)} MiB` : n % 1024 === 0 ? `${fmt(n / 1024)} KiB` : `${fmt(n)} bytes`)
const duration = (ms) => (ms % 3600000 === 0 ? `${fmt(ms / 3600000)} h` : ms % 60000 === 0 ? `${fmt(ms / 60000)} min` : ms % 1000 === 0 ? `${fmt(ms / 1000)} s` : `${fmt(ms)} ms`)
const seconds = (s) => duration(s * 1000)

/**
 * Each limit's meaning, by field, in three groups by what is refused past it: the request, one series, or what is too
 * old or too new. A field missing here, or one here that the code lacks, fails the build.
 */
const INGEST_LIMITS = {
  request: {
    maxBodyBytes: ['One request body, as sent (compressed)', bytes],
    maxDecompressedBytes: ['One body after decompression', bytes],
    maxDecodedBytes: ['One request decoded: the labels of its series, its spans or its log records', bytes],
    maxLabelBytes: ["Labels in one OTLP metrics request, a resource's counted again for each series", bytes],
    maxAppendBytes: ['One request as it is stored, all its batches together', bytes],
    maxJsonTokens: ['Tokens in one JSON body (OTLP/JSON, Loki JSON)', fmt],
    maxSeries: ['Distinct series in one request', fmt],
    maxSamples: ['Samples in one request', fmt],
    maxSpans: ['Spans in one request', fmt],
    maxLogRecords: ['Log records in one request', fmt],
  },
  series: {
    maxLabelsPerSeries: ['Labels on one series', fmt],
    maxLabelNameBytes: ['One label name', bytes],
    maxLabelValueBytes: ['One label value', bytes],
  },
  age: {
    acceptBackMs: ['How old a sample may be', duration],
    acceptAheadMs: ['How far in the future a sample may be', duration],
    spanAcceptBackMs: ['How old a span may be', duration],
    spanAcceptAheadMs: ['How far in the future a span may start', duration],
    logAcceptBackMs: ['How old a log record may be', duration],
    logAcceptAheadMs: ['How far in the future a log record may be', duration],
  },
  // No sender can break it: a sentence on the page has it.
  own: {
    maxBatchBytes: ['One stored batch', bytes],
  },
}
const OTEL_LIMITS = {
  maxAttrs: ['Attributes on one resource, scope, span, event, link or record', fmt],
  maxKeyBytes: ['One attribute key', bytes],
  maxValueBytes: ['One attribute value, except of a log record (above)', bytes],
  maxDepth: ['Nesting of array and map values', fmt],
  maxValues: ['Values in all attributes of one span, record, resource or scope, array elements counted', fmt],
}
const SPAN_LIMITS = {
  maxRowBytes: ['One span with its events, links and attributes', bytes],
  maxEntryBytes: ['Its resource and scope', bytes],
  maxString: ['Its name, its status message, or the name of an event', bytes],
  maxEvents: ['Its events', fmt],
  maxLinks: ['Its links', fmt],
}
const LOG_LIMITS = {
  maxLine: ['One log line (the body of an OTLP record)', bytes],
  maxLabels: ['Labels on one Loki stream, which needs at least one', fmt],
  maxNameBytes: ['The name of a label, or of a metadata entry', bytes],
  maxValueBytes: ['The value of a label, or of a metadata entry', bytes],
  maxMetadata: ['Structured metadata entries on one record. For OTLP these are its attributes, and those of its resource and scope that are not labels', fmt],
  maxMetadataBytes: ['All of that metadata, names and values', bytes],
  maxSeverityText: ['The severity text of an OTLP record', bytes],
}
const MCP_LIMITS = {
  maxSeries: ['Series one query may return to a tool', fmt],
  maxPanels: ['Panels read_dashboard reads in one call', fmt],
  maxParallel: ['Queries one tool call runs at once', fmt],
  deadlineMs: ['Time one tool call may take', duration],
  queryTimeoutMs: ['Time one query inside a tool call may take', duration],
  maxPoints: ['Points per series one query may return', fmt],
  maxDescribed: ['Metrics search_telemetry describes in one call', fmt],
  namesTtlMs: ['How long a tenant\'s metric names are reused before they are read again', duration],
  backtestTimeoutMs: ['Time backtest_monitor may take', duration],
}
const OAUTH_LIFETIMES = {
  codeSeconds: ['An authorization code', seconds],
  accessSeconds: ['An access token', seconds],
  refreshSeconds: ['A refresh token (each use returns a new one)', seconds],
  grantDays: ['A grant: after this the person approves again', (d) => `${fmt(d)} days`],
  unboundRegistrationSeconds: ['A registered client no grant has used yet', seconds],
  clientIdleDays: ['A client without a live grant, before it is deleted', (d) => `${fmt(d)} days`],
  rotatedRefreshKeepSeconds: ['How long a replaced refresh token is remembered, so that its reuse revokes the grant', seconds],
}
const OAUTH_LIMITS = {
  clientsPerTenant: ['Registered clients per tenant: at the bound, the least recently used one with no live grant gives way to a new one', fmt],
  clientEvictableAfterDays: ['At the client bound, how long a registered client is kept in preference after its last grant ended', (d) => `${fmt(d)} days`],
  liveGrantsPerTenant: ['Live grants per tenant', fmt],
  approvalsPerHour: ['Approvals per tenant per hour', fmt],
  redirectUrisPerClient: ['Redirect URIs per client', fmt],
  redirectUriLength: ['Characters in one redirect URI', fmt],
  clientNameLength: ['Characters in a client name', fmt],
  stateLength: ['Characters in the state parameter', fmt],
  registrationBytes: ['One registration request', bytes],
  refreshesPerGrantPerMinute: ['Refreshes of one grant per minute', fmt],
}
const OAUTH_RATE_LIMITS = {
  OAUTH_RL_SOURCE: 'Registrations from one network (an IPv4 address or an IPv6 /64), and authorization requests from it, each by itself',
  OAUTH_RL_SOURCE_48: 'The same, from one IPv6 /48',
  OAUTH_RL_CREDENTIAL: 'Token and revocation requests with one code or refresh token',
  OAUTH_RL_TENANT: 'Token and revocation requests for one tenant',
  OAUTH_RL_BEARER: 'Calls with one OAuth access token',
  OAUTH_RL_BEARER_TENANT: 'Calls with the OAuth access tokens of one tenant',
}
const TENANT_LIMITS = {
  active_series: 'Active series. Read by ingest: past it, new series are refused (Remote Write 400, OTLP partial_success) and the series the tenant has keep being written',
  samples_per_second: 'Samples a second',
  query_max_series: 'Series one query may touch',
  query_max_samples: 'Samples one query may read',
  query_timeout_seconds: 'Time one query may run',
  query_max_range_days: 'Range one query may cover',
  query_concurrency: 'Queries at once',
  trace_ingest_bytes_per_second: 'Trace bytes a second. Read by ingest; absent means not limited',
  log_ingest_bytes_per_second: 'Log bytes a second. Read by ingest; absent means not limited',
  trace_query_max_spans: 'Spans one trace query may read (lowers the deployment\'s limit)',
  trace_query_max_bytes: 'Bytes one trace query may read (lowers the deployment\'s limit)',
  log_query_max_rows: 'Rows one log query may read (lowers the deployment\'s limit)',
  log_query_max_bytes: 'Bytes one log query may read (lowers the deployment\'s limit)',
}
const sized = (n) => (n % (1024 * 1024) === 0 ? `${fmt(n / 1024 / 1024)} MiB` : `${fmt(n / 1024)} KiB`)
/** What there may be, and what happens past it. Each line names the caps it states. */
const CAPS = [
  ['Dashboards', ['maxDashboards'], (c) => fmt(c.maxDashboards), 'One more is refused. A deleted one does not count'],
  ['Deleted dashboards that can be restored', ['maxDeletedDashboards'], (c) => fmt(c.maxDeletedDashboards), 'Those that had existed for the shortest time go before their 30 days are over'],
  ['One dashboard, as JSON', ['maxSpecBytes'], (c) => sized(c.maxSpecBytes), 'Refused with 413'],
  ['Operations in one patch or proposal', ['maxOpsPerRequest'], (c) => fmt(c.maxOpsPerRequest), 'Refused'],
  ['Revisions of one dashboard', ['maxRevisionsPerDashboard', 'newestRevisions'], (c) => fmt(c.maxRevisionsPerDashboard), (c) => `Older ones go, so that what is left is spread over the whole history; the newest ${fmt(c.newestRevisions)} go last`],
  ['All revisions of all dashboards', ['maxTenantBytes'], (c) => sized(c.maxTenantBytes), 'Older revisions go. When none may go, the change is refused. Deleted dashboards may hold as much again'],
  ['Open proposals for one dashboard', ['maxOpenProposalsPerDashboard'], (c) => fmt(c.maxOpenProposalsPerDashboard), 'One more is refused'],
  ['Open proposals of one key', ['maxOpenProposalsPerKey', 'maxOpenProposalBytesPerKey'], (c) => `${fmt(c.maxOpenProposalsPerKey)}, and ${sized(c.maxOpenProposalBytesPerKey)}`, 'One more is refused'],
  ['Open proposals', ['maxOpenProposals', 'maxOpenProposalBytes'], (c) => `${fmt(c.maxOpenProposals)}, and ${sized(c.maxOpenProposalBytes)}`, 'One more is refused'],
  ['Closed proposals', ['maxClosedProposals', 'maxClosedProposalBytes'], (c) => `${fmt(c.maxClosedProposals)}, and ${sized(c.maxClosedProposalBytes)}`, 'Those closed first go before their 30 days are over'],
  ['Keys, with those of OAuth grants', ['maxKeys'], (c) => fmt(c.maxKeys), 'One more is refused'],
]
const RETENTION = {
  metric_samples_days: 'Raw metric samples',
  log_days: 'Log records',
  trace_days: 'Spans',
}

function described(name, values, words) {
  const have = Object.keys(values)
  const missing = have.filter((k) => !(k in words))
  const extra = Object.keys(words).filter((k) => !have.includes(k))
  if (missing.length || extra.length) throw new Error(`docs/lib/generate.mjs ${name}: ${missing.length ? `no words for ${missing.join(', ')}` : ''}${missing.length && extra.length ? '; ' : ''}${extra.length ? `words for ${extra.join(', ')}, which the code does not have` : ''}`)
}

/** One part of a table of words that is printed in parts; together they have words for every limit. */
function limitPart(name, values, parts, part) {
  described(name, values, Object.assign({}, ...Object.values(parts)))
  return limitTable(`${name} ${part}`, Object.fromEntries(Object.keys(parts[part]).map((k) => [k, values[k]])), parts[part])
}

/** One row for the value of a label and of a metadata entry while they have one limit, two when they do not. */
function logLimits({ maxMetadataValue, ...values }) {
  if (maxMetadataValue === values.maxValueBytes) return itemLimits('log', values, LOG_LIMITS)
  const words = Object.entries(LOG_LIMITS).flatMap(([k, w]) => (k === 'maxValueBytes' ? [[k, ['The value of a label', bytes]], ['maxMetadataValue', ['The value of a metadata entry', bytes]]] : [[k, w]]))
  return itemLimits('log', { ...values, maxMetadataValue }, Object.fromEntries(words))
}

function limitTable(name, values, words) {
  described(name, values, words)
  return table(['Limit', 'Value', 'Field'], Object.entries(words).map(([k, [what, f]]) => [what, f(values[k]), code(k)]))
}

/** The same without the fields' names: for limits that no setting has and no answer names. */
function itemLimits(name, values, words) {
  described(name, values, words)
  return table(['Limit', 'Value'], Object.entries(words).map(([k, [what, f]]) => [what, f(values[k])]))
}

const schemaType = (s) => {
  if (!s) return 'any'
  if (s.enum) return s.enum.map((x) => code(JSON.stringify(x))).join(', ') // values a reader copies, in mono (review 2, N13)
  if (Array.isArray(s.type)) return s.type.join(' or ')
  if (s.type === 'array') return `array of ${schemaType(s.items)}`
  if (s.oneOf || s.anyOf) return (s.oneOf ?? s.anyOf).map(schemaType).join(' or ')
  return s.type ?? 'any'
}

const HINTS = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']

/** The tool catalog: every tool as tools/list gives it, its scopes from the registry, and the example from docs/examples/tools.json. */
function toolCatalog(f, live, examples) {
  const out = []
  for (const t of live.tools) {
    const reg = f.mcp.tools.find((x) => x.name === t.name)
    if (!reg) throw new Error(`tools/list has ${t.name}, which mcp/src/registry.ts does not`)
    // A tool without an example yet is documented all the same, from its schema (docs/test/examples.test.mjs marks it as to do):
    // the catalog follows the server's code, so regenerating is enough when a tool is added.
    const ex = examples[t.name]
    const props = t.inputSchema.properties ?? {}
    const required = new Set(t.inputSchema.required ?? [])
    out.push(`### ${t.title ?? t.name} {#${t.name}}`)
    out.push(`${code(t.name)}. ${t.description}`)
    out.push(table(['Needs', 'Annotations', 'Default max_tokens'], [[reg.scopes.length ? reg.scopes.map(code).join(', ') : 'any key or token', HINTS.filter((h) => t.annotations?.[h] !== undefined).map((h) => code(`${h}: ${t.annotations[h]}`)).join(', ') || 'none', fmt(reg.defaultTokens)]]))
    // words between the two tables, so the arguments do not run on from the one above (review 2, N10)
    if (Object.keys(props).length) {
      out.push('Arguments:')
      out.push(table(['Argument', 'Type', 'Required', 'What it is'], Object.entries(props).map(([k, s]) => [code(k), schemaType(s), required.has(k) ? 'yes' : 'no', s.description ?? ''])))
    } else out.push('It takes no arguments.')
    if (ex) {
      out.push(`Example arguments (${ex.why}):`)
      out.push('```json title=Arguments\n' + JSON.stringify(ex.arguments, null, 2) + '\n```')
    }
    out.push('```json fold=Show_the_input_schema_(JSON)\n' + JSON.stringify(t.inputSchema, null, 2) + '\n```')
  }
  return out.join('\n\n')
}

function scopeTable(f, live) {
  const rows = f.oauth.scopes.map((s) => {
    const tools = live.tools.filter((t) => f.mcp.tools.find((x) => x.name === t.name).scopes.includes(s)).map((t) => code(t.name))
    return [code(s), f.oauth.defaultScopes.includes(s) ? 'yes' : 'no', tools.join(', ') || 'none alone: it changes what other tools may do ([Keys and scopes](/docs/keys-and-scopes#scopes))']
  })
  return table(['Scope', 'Asked for by default', 'Tools that need it'], rows)
}

function routeTable(routes, scopeOf) {
  return table(['Method', 'Path', 'Scope (any one is enough)'], routes.map((r) => [r.method, code(r.path), scopeOf(r)]))
}

function errorTable(list) {
  return table(['Code', 'HTTP status'], list.map((e) => [code(e.code), e.statuses.length ? e.statuses.map(code).join(', ') : 'a tool result (isError) on MCP']))
}

/**
 * What to do about each code of the monitors API (ruler/src/http.ts), whose answers have no `fix` as the control plane's do. A code
 * without words here fails the build, and so do words for a code that is gone.
 */
const MONITOR_CODES = {
  bad_request: 'Change what the message names',
  evaluation_failed: "The backtest's query failed: the message says why",
  forbidden: 'Use a key with the scope that the message names',
  internal: 'Send it once more. If it fails again, report the time of the call',
  invalid: 'Nothing was saved. Change what `problems` names: each says how',
  method_not_allowed: 'The path has other methods: see [its routes](/docs/dashboards-and-monitors#monitor-routes)',
  not_a_monitor: 'The rule was saved as part of a group. Change the group, at `/api/v1/monitors/groups/{name}`',
  not_found: 'Check the id, the name or the path',
  over_budget: 'Shorten the range of the backtest, lengthen its step, or narrow the expression',
  reserved: "The group is viz's own and cannot be deleted",
  schema_too_new: 'viz is being updated, and nothing was changed. Send it again after `Retry-After`',
  too_large: 'Send less at once: the message says how much a body may have',
  unauthorized: 'Check the key: it is missing, wrong, disabled or expired',
  undo_expired: 'The time to undo is over. End the silence instead, with `DELETE /api/v1/monitors/silences/{silenceId}`',
}
function monitorTable(list) {
  const without = list.filter((e) => !(e.code in MONITOR_CODES)).map((e) => e.code)
  const gone = Object.keys(MONITOR_CODES).filter((c) => !list.some((e) => e.code === c))
  if (without.length || gone.length) throw new Error(`docs/lib/generate.mjs, MONITOR_CODES: ${[...without.map((c) => `no words for ${c}`), ...gone.map((c) => `the monitors API has no ${c}`)].join(', ')}`)
  return table(['Code', 'HTTP status', 'What to do'], list.map((e) => [code(e.code), e.statuses.map(code).join(', '), MONITOR_CODES[e.code]]))
}

/**
 * What the control plane may refuse of a dashboard or a proposal: the codes that reach an agent through a tool (mcp/src/tools/common.ts,
 * controlError), and those that no tool can meet, with why. A code of these files that stands in neither list fails the build.
 */
const DASHBOARD_FILES = ['ops-dashboards.ts', 'ops-proposals.ts', 'kept.ts', 'errors.ts'].map((f) => `control/src/${f}`)
const PASSED_ON = ['agents-may-not-apply', 'dashboard-deleted', 'dashboard-exists', 'invalid', 'proposal-too-large', 'schema-too-new', 'spec-too-large', 'stale-revision', 'tenant-storage-full', 'too-many-dashboards', 'too-many-proposals']
const NO_TOOL_MEETS = {
  'bad-status': 'no tool lists proposals',
  'bad-view': 'a tool asks for a view there is',
  'base-mismatch': 'a tool names the revision once',
  'needs-rebase': 'a person applies proposals',
  'not-deleted': 'no tool restores',
  'not-yours': 'no tool declines',
  'nothing-to-apply': 'a person applies proposals',
  'proposal-closed': 'a person applies proposals',
  'selection-invalid': 'a person applies proposals',
  'self-apply': 'a person applies proposals',
}
/** The codes a tool passes on, without those the tools' own table has already. */
export function passedOn(control, own) {
  const met = control.filter((e) => e.files.some((f) => DASHBOARD_FILES.includes(f)) && !own.some((o) => o.code === e.code))
  const undecided = met.filter((e) => !PASSED_ON.includes(e.code) && !(e.code in NO_TOOL_MEETS)).map((e) => e.code)
  const gone = [...PASSED_ON, ...Object.keys(NO_TOOL_MEETS)].filter((c) => !met.some((e) => e.code === c))
  if (undecided.length || gone.length) throw new Error(`docs/lib/generate.mjs, what a tool passes on: ${undecided.length ? `no word on ${undecided.join(', ')}` : ''}${undecided.length && gone.length ? '; ' : ''}${gone.length ? `the control plane has no ${gone.join(', ')}` : ''}`)
  return met.filter((e) => PASSED_ON.includes(e.code))
}

/** What each ingest path takes, and which signal. A path the gateway routes without words here fails the build, and so do words for a path it does not have. */
const INGEST_PATHS = {
  '/api/v1/write': ['Prometheus Remote Write 1.0', 'metrics'],
  '/api/v1/push': ['The same, at the path that senders to Mimir and Cortex use', 'metrics'],
  '/v1/metrics': ['OTLP/HTTP', 'metrics'],
  '/v1/traces': ['OTLP/HTTP', 'traces'],
  '/v1/logs': ['OTLP/HTTP', 'logs'],
  '/loki/api/v1/push': ['Loki push', 'logs'],
}
/** The ingest paths in the order of the words above. `routes`: with each one's scope and condition, as the Reference lists every route; Send data says both in its text. */
function ingestPaths(f, routes) {
  described('ingest paths', Object.fromEntries(f.gateway.ingestPaths.map((p) => [p, true])), INGEST_PATHS)
  const optional = (p) => (routes && f.gateway.signalIngestPaths.includes(p) ? ' (when the deployment enables them)' : '')
  return table(['Path', 'What it takes', 'Signal', ...(routes ? ['Scope'] : [])], Object.entries(INGEST_PATHS).map(([p, [what, signal]]) => [code(p), what, signal + optional(p), ...(routes ? [code(f.gateway.ingestScope)] : [])]))
}

/** What each path of MCP's sign-in is. A path the code routes without words here fails the build; words for a path it no longer has are left out. */
const AUTH_PATHS = {
  '/.well-known/oauth-protected-resource/mcp': ['GET', 'RFC 9728 metadata of the MCP endpoint'],
  '/.well-known/oauth-protected-resource': ['GET', 'Answers 404 naming the path form (ending /mcp), the only place the metadata is served (D103)'],
  '/.well-known/oauth-authorization-server': ['GET', 'RFC 8414 metadata of the authorization server'],
  '/oauth/register': ['POST', 'Dynamic client registration (RFC 7591), for a client that does not publish a metadata document'],
  '/oauth/authorize': ['GET', 'The authorization request: a page to approve it on in a browser, plain text for any other client. The client id may be the https URL of a client ID metadata document'],
  '/oauth/token': ['POST', 'Codes and refresh tokens for tokens'],
  '/oauth/revoke': ['POST', 'Token revocation (RFC 7009)'],
}
function authRoutes(f) {
  const paths = [...f.gateway.mcpOauthPaths, ...f.gateway.controlOauthPaths]
  const missing = paths.filter((p) => !(p in AUTH_PATHS))
  if (missing.length) throw new Error(`docs/lib/generate.mjs AUTH_PATHS: no words for ${missing.join(', ')}`)
  return table(['Method', 'Path', 'What it is'], [['POST', code(f.gateway.mcpPath), 'The MCP endpoint ([MCP](/docs/mcp))'], ...paths.map((p) => [AUTH_PATHS[p][0], code(p), AUTH_PATHS[p][1]])])
}

/** Every block a page may name, built on demand. */
export function blocks(f, live, examples) {
  return {
    'tool-catalog': () => toolCatalog(f, live, examples),
    'tool-index': () => table(['Tool', 'What it does', 'Needs'], live.tools.map((t) => [`[${t.name}](/docs/mcp/tools#${t.name})`, t.title, f.mcp.tools.find((x) => x.name === t.name).scopes.map(code).join(', ') || 'any'])),
    'oauth-scopes': () => scopeTable(f, live),
    'resources': () => table(['URI', 'What it is'], [...live.resources.map((r) => [code(r.uri), r.description ?? r.title ?? r.name]), ...live.templates.map((r) => [code(r.uriTemplate), r.description ?? r.title])]),
    'prompts': () => table(['Prompt', 'Arguments', 'What it does'], live.prompts.map((p) => [code(p.name), (p.arguments ?? []).map((a) => code(a.name) + (a.required ? '' : ' (optional)')).join(', '), p.description ?? ''])),
    'agent-routes': () => table(['Method', 'Path', 'What it does'], f.mcp.restRoutes.map((r) => [r.method, code(r.path), r.what])),
    'control-routes': () => routeTable(f.control.routes, (r) => r.scopes.length === f.control.scopes.length ? 'any' : r.scopes.map(code).join(', ')),
    'ruler-routes': () => routeTable(f.ruler.routes, (r) => code(r.scope)),
    'request-limits': () => limitPart('ingest', f.limits.ingest, INGEST_LIMITS, 'request'),
    'series-limits': () => limitPart('ingest', f.limits.ingest, INGEST_LIMITS, 'series'),
    'age-limits': () => limitPart('ingest', f.limits.ingest, INGEST_LIMITS, 'age'),
    'otel-limits': () => limitTable('otel', f.limits.otel, OTEL_LIMITS),
    'span-limits': () => itemLimits('span', f.limits.span, SPAN_LIMITS),
    'log-limits': () => logLimits(f.limits.log),
    'mcp-limits': () => limitTable('mcp', f.mcp.limits, MCP_LIMITS),
    'oauth-lifetimes': () => limitTable('oauth lifetimes', f.oauth.lifetimes, OAUTH_LIFETIMES),
    'oauth-limits': () => limitTable('oauth limits', f.oauth.limits, OAUTH_LIMITS),
    'oauth-rate-limits': () => {
      described('oauth rate limits', Object.fromEntries(f.oauth.rateLimits.map((r) => [r.name, r])), OAUTH_RATE_LIMITS)
      return table(['What is counted', 'Requests', 'Per'], f.oauth.rateLimits.map((r) => [OAUTH_RATE_LIMITS[r.name], fmt(r.limit), `${r.period} s`]))
    },
    'tenant-limits': () => {
      described('tenant limits', f.settings.limitRanges, TENANT_LIMITS)
      if (f.limits.tenantFields.join() !== Object.keys(f.settings.limitRanges).join()) throw new Error('contracts/limits.mjs LIMIT_FIELDS and control/src/ops-settings.ts LIMIT_KEYS differ')
      return table(['Field', 'Allowed values', 'What it limits'], Object.entries(TENANT_LIMITS).map(([k, w]) => [code(k), `${fmt(f.settings.limitRanges[k][0])} to ${fmt(f.settings.limitRanges[k][1])}`, f.settings.limitsNotApplied.includes(k) ? `${w}. **Stored, and not applied yet**` : w]))
    },
    'tenant-caps': () => {
      const c = f.settings.caps
      described('tenant caps', c, Object.fromEntries(CAPS.flatMap(([, names]) => names.map((n) => [n, true]))))
      return table(['What', 'The most', 'Past it'], CAPS.map(([what, , most, past]) => [what, most(c), typeof past === 'function' ? past(c) : past]))
    },
    'retention': () => {
      described('retention', f.settings.retentionWhenAbsent, RETENTION)
      return table(['Field', 'What it keeps', 'When unset'], Object.entries(RETENTION).map(([k, w]) => [code(k), w, `${fmt(f.settings.retentionWhenAbsent[k])} days`]))
    },
    'errors-control': () => errorTable(f.errors.control),
    'errors-mcp': () => errorTable(f.errors.mcp),
    'errors-mcp-passed-on': () => errorTable(passedOn(f.errors.control, f.errors.mcp)),
    'errors-monitors': () => monitorTable(f.errors.monitors),
    'errors-query': () => table(['errorType', 'HTTP status'], f.errors.query.map((e) => [code(e.errorType), e.status])),
    'install-links': () => {
      const url = `${f.mcp.defaultPublicUrl.replace(/\/$/, '')}${f.mcp.path}`
      const vscode = `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: 'viz', type: 'http', url }))}`
      const cursor = `cursor://anysphere.cursor-deeplink/mcp/install?name=viz&config=${Buffer.from(JSON.stringify({ url })).toString('base64')}`
      return [`[Install in VS Code](https://vscode.dev/redirect?url=${encodeURIComponent(vscode)}) opens VS Code on a review screen; nothing is installed until you confirm.`, `The Cursor install link (paste it in the browser's address bar):`, '```text title=Cursor_install_link\n' + cursor + '\n```'].join('\n\n')
    },
    'ingest-paths': () => ingestPaths(f, false),
    'ingest-routes': () => ingestPaths(f, true),
    'query-paths': () => table(['Path', 'Signal', 'Scope'], [
      ...f.gateway.queryPaths.map((p) => [code(p), 'metrics (PromQL)', code(f.gateway.queryScope)]),
      ...f.gateway.signalQueryPaths.map((p) => [code(p), p.startsWith('/loki/') ? 'logs (when the deployment enables them)' : 'traces (when the deployment enables them)', code(f.gateway.queryScope)]),
    ]),
    'auth-routes': () => authRoutes(f),
  }
}

/** A value at a dotted path of the facts; a path that leads nowhere fails the build. */
export function factAt(f, path) {
  let v = f
  for (const k of path.split('.')) {
    if (v === null || typeof v !== 'object' || !(k in v)) throw new Error(`no fact at ${path}`)
    v = v[k]
  }
  return v
}

/** A list of names in a sentence, each as code: `a`, `a` and `b`, `a`, `b` and `c`. */
function codes(path, v) {
  if (!Array.isArray(v) || !v.length) throw new Error(`{{codes:${path}}} needs a list that is not empty`)
  const c = v.map(code)
  return c.length === 1 ? c[0] : `${c.slice(0, -1).join(', ')} and ${c.at(-1)}`
}

/** A page's Markdown with every {{…}} filled in. */
export function expand(md, f, all) {
  return md
    .replace(/^\{\{block:([a-z-]+)\}\}$/gm, (_, name) => {
      if (!all[name]) throw new Error(`no generated block ${name}`)
      return all[name]()
    })
    .replace(/\{\{(n|v|bytes|duration|seconds|codes):([A-Za-z0-9_.]+)\}\}/g, (_, kind, path) => {
      const v = factAt(f, path)
      return kind === 'n' ? fmt(v) : kind === 'bytes' ? bytes(v) : kind === 'duration' ? duration(v) : kind === 'seconds' ? seconds(v) : kind === 'codes' ? codes(path, v) : String(v)
    })
    .replace(/\{\{[^}]*\}\}/g, (m) => {
      throw new Error(`unknown substitution ${m}`)
    })
}
