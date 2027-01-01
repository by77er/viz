// The parts of the pages that are generated from what the code defines (docs/README.md, "What is generated"): a page writes
// {{block:<name>}} on a line of its own for a block, and {{n:<path>}} or {{v:<path>}} inside a sentence for one value (a number
// with thousands separators, or the value as it is; {{codes:<path>}} for a list of names, each as code), where <path> is a
// dotted path into lib/sources.mjs's facts. A name or a path that does not exist fails the build, and so does a field of a limit
// table that has no description here, or a description here for a field the code does not have: the words below are the only
// hand-written part, and they are held to the code. The tables of routes come from /openapi.json (lib/openapi.mjs), whose own part is
// lib/routes.mjs.
import { operations } from './openapi.mjs'
import { ROUTES } from './routes.mjs'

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
  maxMetadataBytes: ['All of that metadata, names and values together', bytes],
  maxSeverityText: ['The severity text of an OTLP record', bytes],
}
const MCP_LIMITS = {
  maxSeries: ['Series one query may return to a tool', fmt],
  maxPanels: ['Panels read_dashboard reads in one call', fmt],
  maxParallel: ['Queries one tool call runs at once', fmt],
  deadlineMs: ['Time one tool call may take', duration],
  queryTimeoutMs: ['Time one PromQL query inside a tool call may take', duration],
  signalDeadlineMs: ['Time a tool call that reads traces or logs may take', duration],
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
const NO_MORE = 'The most that this viz allows'
/** What each limit is about, and what holds where it is left out. Those that viz stores and does not use have no row: the page names them. */
const TENANT_LIMITS = {
  active_series: ['Series at one time. Past it viz refuses new ones, and those that exist go on', (f) => fmt(f.settings.defaultActiveSeries)],
  trace_ingest_bytes_per_second: ['Bytes of traces that arrive in a second. Past it a request is refused with 429, and the sender tries again', () => 'No limit'],
  log_ingest_bytes_per_second: ['Bytes of logs that arrive in a second, in the same way', () => 'No limit'],
  trace_query_max_spans: ['Spans that one query reads', () => NO_MORE],
  trace_query_max_bytes: ['Bytes of traces that one query reads', () => NO_MORE],
  log_query_max_rows: ['Log lines that one query reads', () => NO_MORE],
  log_query_max_bytes: ['Bytes of logs that one query reads', () => NO_MORE],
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
  metric_samples_days: 'Metrics, every sample as it was sent',
  log_days: 'Logs',
  trace_days: 'Traces',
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
  const words = Object.entries(LOG_LIMITS).flatMap(([k, w]) => (k === 'maxValueBytes' ? [[k, ['The value of a label', bytes]], ['maxMetadataValue', ['The value of a metadata entry (in OTLP, an attribute)', bytes]]] : [[k, w]]))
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

/**
 * What to do about each code of the control plane and of the agents' tools, in a line: the address that an error gives as its
 * `type` leads to the code's row (contracts/site.json `problems`). The error's own `fix` says it for the case at hand. `{message}` is
 * what the error says went wrong, by the name it has where the table stands. A code without words here fails the build, and so do
 * words for a code that is gone.
 */
const PROBLEM_CODES = {
  'agents-may-not-apply': 'Propose the change, for a person to apply. An admin can allow agents to apply with the general setting `agentsMayApply`',
  'already-approved': 'Go back to the application. If it is not connected, connect again from there: nothing more was granted',
  'apply-refused': 'Propose the change, for a person to apply. Nothing was written',
  'approver-not-a-key': "Approve with a person's key that has the scope `admin`",
  'approver-not-a-person': "Approve with a person's key that has the scope `admin`: an agent's key may not",
  'backtest-failed': 'Change the query, shorten the range, or try again later: the message gives the reason',
  'approval-needed': 'Connect the application to viz again and approve it; until then ask about metrics only',
  'bad-cursor': 'Start again without a cursor, and then send only the one that the last page gave',
  'bad-if-match': 'Send `If-Match` with one revision in quotes: the `ETag` of your last read',
  'bad-json': 'Send a JSON object: the body is not valid JSON',
  'bad-limit': 'Send a `limit` from 1 to 200, and follow `next` for more',
  'bad-parameter': 'Send the parameter once, with a value that `fix` names',
  'bad-status': 'Send a `status` that `fix` names, or leave it out',
  'bad-time': 'Send the time in RFC 3339 with a zone: `2026-11-18T00:00:00Z`. In a query, write a `+` as `%2B`',
  'bad-view': 'Send `view` as `spec`, `outline` or `resolved`',
  'base-mismatch': 'Send the revision once, as `baseRevision` or as `If-Match`',
  'base-required': 'Send the revision of your last read: as `baseRevision` or `If-Match`, or to a tool as `base_revision`',
  'body-too-large': 'Send less at once: {message} says how much a body may have',
  'budget-exhausted': 'Wait as long as the message says, or stop and report what you have',
  'client-unknown': "Connect again from the application: viz does not know its registration, or the copy in the request is damaged",
  'confirmation-required': 'Read in `detail` which periods get shorter: one that you left out returns to its default. Send `"confirmShorter": true` only if the older data may be deleted for good',
  'dashboard-deleted': 'Restore the dashboard. To create one (409), you can also choose another id',
  'dashboard-exists': 'Choose another id, or change the dashboard that has this one',
  'grant-key': "Revoke the application's grant, or disable the key: it belongs to an application",
  'internal': 'Send it once more. If it fails again, tell whoever runs this viz, with the time and the address',
  'invalid': 'Change what `detail` names, as `fix` says',
  'invalid-arguments': "Correct each argument that the message names, by the tool's input schema",
  'invalid-dashboard': 'Correct each entry of `errors`: it has the place, and often a suggestion. A dry run checks without writing',
  'invalid-monitor': 'Correct each field that the message names. Nothing was run',
  'invalid-token': 'Refresh the access token, or connect the application again',
  'key-expired': 'Make a new key and delete this one',
  'last-admin-key': 'First make another key with the scope `admin` and without an end, or do as `fix` says: nobody could manage the tenant without one',
  'limit-ceilings-unusable': 'Tell whoever runs this viz: its setting `LIMIT_CEILINGS` cannot be read',
  'method-not-allowed': 'Use a method that the header `Allow` or {message} names',
  'missing-scope': 'Use a key with the scopes that {message} says are needed',
  'name-taken': 'Choose another name, or delete the key that has this one',
  'needs-rebase': 'Edit the proposal so that its changes fit the revision that the dashboard has now, or decline it',
  'no-change': 'Nothing to do: the dashboard is as you want it already',
  'no-scopes': 'Use a key that has at least one of the scopes that `fix` lists',
  'not-available': 'Ask about metrics instead: this viz does not answer queries of traces or logs',
  'not-available-yet': 'Do what `fix` says: this viz does not have it',
  'not-deleted': 'Nothing to restore: the dashboard is not deleted',
  'not-found': 'Check the path, and take the id from a list: an id of another tenant is never found',
  'not-json': 'Send the header `Content-Type: application/json`',
  'not-yours': 'Make a proposal of your own, or ask somebody who has the scope `dashboards:apply`',
  'nothing-to-apply': 'Decline the proposal: the dashboard has its changes already',
  'nothing-to-grant': 'Approve with a key that has the scopes that the application asks for',
  'oauth-unavailable': 'Use an API key, or ask whoever runs this viz to set up OAuth',
  'origin-not-allowed': 'Call from a server, or ask whoever runs this viz to add the origin of the page',
  'over-budget': 'Shorten the range, lengthen the step or narrow the expression',
  'pool-change-unsupported': 'Raise `spread` only, and send `pool` and `slots` as they are',
  'proposal-closed': 'Make a new proposal on the revision that the dashboard has now',
  'proposal-too-large': 'Split it into several proposals',
  'query-failed': 'Correct the query, or try again if the service did not answer: the message gives the reason',
  'rate-limited': 'Send it again after `Retry-After`',
  'registration-expired': 'Connect again from the application',
  'ruler-failed': 'Try again in a moment. If it fails again, tell whoever runs this viz, with the time',
  'ruler-refused': 'Use a key that is enabled and has the scope `monitors:read`',
  'ruler-timeout': 'Shorten the range, lengthen the step or narrow the query',
  'ruler-unavailable': 'Try again in a moment. Nothing was run',
  'schema-too-new': 'Send it again after `Retry-After`: viz is being updated, and nothing was changed',
  'selection-invalid': 'Choose also the changes that the chosen ones depend on, or edit the proposal',
  'self-apply': 'Ask a person to apply it: an agent may not apply what it wrote',
  'spec-too-large': 'Split the dashboard, or move repeated panels into a fragment',
  'stale-revision': 'Read the dashboard again, and make your change on that: it has changed since',
  'stale-version': 'Read the settings again, and send their `version`: they have changed since',
  'tenant-not-accepted': 'Leave the tenant out: it is always the one of your key',
  'tenant-storage-full': 'Delete a dashboard that is no longer needed, or ask whoever runs this viz for more room',
  'too-large': 'Shorten the range or narrow the query: the answer is larger than a tool may read',
  'too-many-approvals': 'Approve it again after `Retry-After`',
  'too-many-clients': 'Revoke the grants of an application that is no longer used',
  'too-many-dashboards': 'Delete a dashboard that is no longer needed',
  'too-many-grants': 'Revoke a grant that is no longer used',
  'too-many-keys': 'Delete a key that is no longer used',
  'too-many-proposals': 'Apply or decline some of the open proposals',
  'unauthenticated': 'Check the key: it is missing, wrong, disabled or expired. Send it as `Authorization: Bearer <key>`',
  'unavailable': 'Try again in a moment',
  'unknown-metric': 'Look for the name with the tool `search_telemetry`',
  'unknown-panel': "Take the panel's id from the tool `get_dashboard`",
  'unknown-parameter': 'Leave the parameter out: `fix` names those that the request takes',
  'unknown-tool': "Take the tool's name from the list of tools",
  'wrong-audience': 'Send an API key to this API: an access token works at `/mcp` only',
}
/** The words of each code, for the codes that are there: both a code without words and words without a code stop the build. */
function wordsFor(what, codes, words) {
  const without = codes.filter((c) => !Object.hasOwn(words, c))
  const gone = Object.keys(words).filter((c) => !codes.includes(c))
  if (without.length || gone.length) throw new Error(`docs/lib/generate.mjs, ${what}: ${[...without.map((c) => `no words for ${c}`), ...gone.map((c) => `no error has the code ${c}`)].join(', ')}`)
}
function errorTable(list, message) {
  return table(['Code', 'HTTP status', 'What to do'], list.map((e) => [code(e.code), e.statuses.length ? e.statuses.map(code).join(', ') : 'a tool result (isError) on MCP', PROBLEM_CODES[e.code].replace('{message}', message)]))
}

/** What to do about each code of the monitors API (ruler/src/http.ts), whose answers have no `fix` as the control plane's do. */
const MONITOR_CODES = {
  bad_request: 'Change what the message names',
  evaluation_failed: "The backtest's query failed: the message says why",
  forbidden: 'Use a key with the scope that the message names',
  internal: 'Send it once more. If it fails again, tell whoever runs this viz, with the time and the address',
  invalid: 'Nothing was saved. Change what `problems` names: each says how',
  method_not_allowed: 'The path has other methods: see [its routes](/docs/reference#monitors)',
  not_a_monitor: 'The rule was saved as part of a group. Change the group, at `/api/v1/monitors/groups/{name}`',
  not_found: 'Check the id, the name or the path',
  over_budget: 'Shorten the range of the backtest, lengthen its step, or narrow the expression',
  reserved: "The group is viz's own and cannot be deleted",
  schema_too_new: 'Send it again after `Retry-After`: viz is being updated, and nothing was changed',
  too_large: 'Send less at once: the message says how much a body may have',
  unauthorized: 'Check the key: it is missing, wrong, disabled or expired. Send it as `Authorization: Bearer <key>`',
  undo_expired: 'The time to undo is over. End the silence instead, with `DELETE /api/v1/monitors/silences/{silenceId}`',
}
function monitorTable(list) {
  wordsFor('MONITOR_CODES', list.map((e) => e.code), MONITOR_CODES)
  return table(['Code', 'HTTP status', 'What to do'], list.map((e) => [code(e.code), e.statuses.map(code).join(', '), MONITOR_CODES[e.code]]))
}

/** What to do about each errorType of the query API (query/src/index.ts, STATUS). */
const QUERY_TYPES = {
  bad_data: 'Correct what the text names: the query, a time or another parameter',
  unauthorized: 'Use another key: this one is missing, wrong, disabled or expired',
  forbidden: 'Use a key with the scope `read`',
  not_found: "Check the address, or the trace's id",
  method_not_allowed: 'Use a method that the header `Allow` names',
  execution: 'Ask for less, or correct the query: the text says which',
  unsupported: 'Leave out what the text names: viz does not have it',
  internal: 'Send it once more. If it fails again, tell whoever runs this viz, with the time and the address',
  unavailable: 'Send it again after `Retry-After`',
  timeout: 'Ask for a shorter time or fewer series, or send it again',
}
function queryErrorTable(list) {
  wordsFor('QUERY_TYPES', list.map((e) => e.errorType), QUERY_TYPES)
  return table(['errorType', 'HTTP status', 'What to do'], list.map((e) => [code(e.errorType), e.status, QUERY_TYPES[e.errorType]]))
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

/** What each path that takes data is for, on Send data. The Reference has them with every other route. */
const ingestPaths = () => table(['Path', 'What it takes', 'Signal'], ROUTES.filter((r) => r.tag === 'ingest').map((r) => [code(r.path), r.format, r.signal]))

/**
 * A section of the Reference: the operations of these groups of /openapi.json, read back from the document itself, so that a route is
 * on the page and in the document or in neither. The POST form of a route that has GET too is one row with it. The path comes first: on a
 * narrow screen the first cell is the row's heading.
 */
function routeTable(f, ...tags) {
  const rows = new Map()
  for (const o of tags.flatMap((t) => operations(f.openapi).filter((x) => x.tag === t))) {
    const key = `${o.path} ${o.summary}`
    if (rows.has(key)) rows.get(key).methods.push(o.method)
    else {
      const own = ROUTES.find((r) => r.id === o.id)
      rows.set(key, { ...o, methods: [o.method], what: own?.row ?? own?.what ?? o.summary, as: own?.scopeAs })
    }
  }
  if (!rows.size) throw new Error(`docs/lib/generate.mjs routeTable: /openapi.json has nothing in the groups ${tags.join(', ')}`)
  const scope = ({ scopes }) => (scopes === null ? 'no key' : !scopes.length || scopes.length === f.control.scopes.length ? 'any' : scopes.map(code).join(', '))
  return table(['Path', 'Method', 'What it does', 'Scope'], [...rows.values()].map((r) => [code(r.path), r.methods.join(', '), r.what, r.as ?? scope(r)]))
}

/**
 * One query API on the Query page: what each path does, what it needs, and what it may also have, in brackets what happens without it.
 * Where some of these belong together, the entry has the words for them (`also`), and they name each one. Below the table stands what
 * viz does not have of this API.
 */
function queryTable(tag) {
  const list = ROUTES.filter((r) => r.tag === tag)
  const params = (r, needed) => r.params.filter((x) => x.in === 'query' && !x.everywhere && (x.needs === true) === needed)
  const names = (r, needed) => params(r, needed).map((x) => code(x.name) + (x.gives ? ` (${x.gives})` : '')).join(', ')
  const may = (r) => {
    if (!r.also) return names(r, false)
    const [words, have] = [[...r.also.replace(/\([^)]*\)/g, '').matchAll(/`([^`]+)`/g)].map((m) => m[1]), params(r, false).map((x) => x.name)]
    if (words.sort().join() !== have.sort().join()) throw new Error(`docs/lib/routes.mjs, ${r.id}: \`also\` names ${words.join(', ')}, and the route may have ${have.join(', ')}`)
    return r.also
  }
  const lacks = [...new Set(list.map((r) => r.not).filter(Boolean))]
  const rows = table(['Path', 'Method', 'What it does', 'Needs', 'May also have (if left out)'], list.map((r) => [code(r.path), r.methods.join(', '), r.what, names(r, true), may(r)]))
  return lacks.length ? `${rows}\n\nNot supported: ${lacks.join('; ')}.` : rows
}

/** Every block a page may name, built on demand. */
export function blocks(f, live, examples) {
  wordsFor('PROBLEM_CODES', [...new Set([...f.errors.control, ...f.errors.mcp].map((e) => e.code))], PROBLEM_CODES)
  return {
    'tool-catalog': () => toolCatalog(f, live, examples),
    'tool-index': () => table(['Tool', 'What it does', 'Needs'], live.tools.map((t) => [`[${t.name}](/docs/mcp/tools#${t.name})`, t.title, f.mcp.tools.find((x) => x.name === t.name).scopes.map(code).join(', ') || 'any'])),
    'oauth-scopes': () => scopeTable(f, live),
    'resources': () => table(['URI', 'What it is'], [...live.resources.map((r) => [code(r.uri), r.description ?? r.title ?? r.name]), ...live.templates.map((r) => [code(r.uriTemplate), r.description ?? r.title])]),
    'prompts': () => table(['Prompt', 'Arguments', 'What it does'], live.prompts.map((p) => [code(p.name), (p.arguments ?? []).map((a) => code(a.name) + (a.required ? '' : ' (optional)')).join(', '), p.description ?? ''])),
    'ingest-paths': () => ingestPaths(),
    'routes-ingest': () => routeTable(f, 'ingest'),
    'routes-metrics': () => routeTable(f, 'metrics'),
    'routes-logs': () => routeTable(f, 'logs'),
    'routes-traces': () => routeTable(f, 'traces'),
    'routes-dashboards': () => routeTable(f, 'dashboards', 'proposals'),
    'routes-control': () => routeTable(f, ...f.control.openapi.tags.map((t) => t.name)),
    'routes-monitors': () => routeTable(f, ...f.ruler.openapi.tags.map((t) => t.name)),
    'routes-agent': () => routeTable(f, 'agent'),
    'routes-mcp': () => routeTable(f, 'mcp', 'sign-in'),
    'query-metrics': () => queryTable('metrics'),
    'query-logs': () => queryTable('logs'),
    'query-traces': () => queryTable('traces'),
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
      const { limitRanges, limitsNotApplied } = f.settings
      if (f.limits.tenantFields.join() !== Object.keys(limitRanges).join()) throw new Error('contracts/limits.mjs LIMIT_FIELDS and control/src/ops-settings.ts LIMIT_KEYS differ')
      described('tenant limits', Object.fromEntries(Object.entries(limitRanges).filter(([k]) => !limitsNotApplied.includes(k))), TENANT_LIMITS)
      return table(['Field', 'Allowed values', 'What it limits', 'If left out'], Object.entries(TENANT_LIMITS).map(([k, [what, absent]]) => [code(k), limitRanges[k].map(fmt).join(' to '), what, absent(f)]))
    },
    'tenant-caps': () => {
      const c = f.settings.caps
      described('tenant caps', c, Object.fromEntries(CAPS.flatMap(([, names]) => names.map((n) => [n, true]))))
      return table(['What', 'The most', 'Past it'], CAPS.map(([what, , most, past]) => [what, most(c), typeof past === 'function' ? past(c) : past]))
    },
    'retention': () => {
      described('retention', f.settings.retentionWhenAbsent, RETENTION)
      return table(['Field', 'What is kept that long', 'If left out'], Object.entries(RETENTION).map(([k, w]) => [code(k), w, `${fmt(f.settings.retentionWhenAbsent[k])} days`]))
    },
    'errors-control': () => errorTable(f.errors.control, '`detail`'),
    'errors-mcp': () => errorTable(f.errors.mcp, 'the message'),
    'errors-mcp-passed-on': () => errorTable(passedOn(f.errors.control, f.errors.mcp), 'the message'),
    'errors-monitors': () => monitorTable(f.errors.monitors),
    'errors-query': () => queryErrorTable(f.errors.query),
    'install-links': () => {
      const url = `${f.mcp.defaultPublicUrl.replace(/\/$/, '')}${f.mcp.path}`
      const vscode = `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: 'viz', type: 'http', url }))}`
      const cursor = `cursor://anysphere.cursor-deeplink/mcp/install?name=viz&config=${Buffer.from(JSON.stringify({ url })).toString('base64')}`
      return [`[Install in VS Code](https://vscode.dev/redirect?url=${encodeURIComponent(vscode)}) opens VS Code on a review screen; nothing is installed until you confirm.`, `The Cursor install link (paste it in the browser's address bar):`, '```text title=Cursor_install_link\n' + cursor + '\n```'].join('\n\n')
    },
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

/** One value in a sentence, as it is. A list would be printed with its commas and no spaces, and a record as [object Object]. */
function value(path, v) {
  if (v !== null && typeof v === 'object') throw new Error(`{{v:${path}}} needs one value; {{codes:…}} writes a list of names`)
  return String(v)
}

/** A list of names in a sentence, each as code: `a`, `a` and `b`, `a`, `b` and `c`. */
function codes(path, v) {
  if (!Array.isArray(v) || !v.length) throw new Error(`{{codes:${path}}} needs a list that is not empty`)
  const c = v.map(code)
  return c.length === 1 ? c[0] : `${c.slice(0, -1).join(', ')} and ${c.at(-1)}`
}

/** A page's Markdown with every {{…}} filled in, but for a template of Prometheus, such as `{{ $value }}`, which a page shows as it is. */
export function expand(md, f, all) {
  return md
    .replace(/^\{\{block:([a-z-]+)\}\}$/gm, (_, name) => {
      if (!all[name]) throw new Error(`no generated block ${name}`)
      return all[name]()
    })
    .replace(/\{\{(n|v|bytes|duration|seconds|codes):([A-Za-z0-9_.]+)\}\}/g, (_, kind, path) => {
      const v = factAt(f, path)
      return kind === 'n' ? fmt(v) : kind === 'bytes' ? bytes(v) : kind === 'duration' ? duration(v) : kind === 'seconds' ? seconds(v) : kind === 'codes' ? codes(path, v) : value(path, v)
    })
    .replace(/\{\{(?! \$)[^}]*\}\}/g, (m) => {
      throw new Error(`unknown substitution ${m}`)
    })
}
