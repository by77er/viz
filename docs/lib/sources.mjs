// What the code defines, read from the code (docs/README.md, "What is generated"). Nothing here is copied by hand: the tool
// catalog and its schemas, the scopes, the routes, the limits, the OAuth lifetimes and rate limits, and the error codes come
// from the modules and files that the Workers themselves are built from. Run under lib/hooks.mjs.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const ROOT = new URL('../../', import.meta.url).pathname.replace(/\/$/, '')

const read = (p) => readFileSync(join(ROOT, p), 'utf8')
const json = (p) => JSON.parse(read(p))
const imp = (p) => import(pathToFileURL(join(ROOT, p)).href)

/** JSON with comments (a wrangler.jsonc): line and block comments outside strings removed. */
export function jsonc(text) {
  let out = ''
  let inStr = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inStr) {
      out += c
      if (c === '\\') out += text[++i]
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') {
      inStr = true
      out += c
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1
    } else out += c
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
}

function filesUnder(dir) {
  const out = []
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...filesUnder(p))
    else if (/\.ts$/.test(e.name) && !/\.test\.ts$|\.d\.ts$/.test(e.name)) out.push(p)
  }
  return out.sort()
}

/** The text of the call whose opening parenthesis is at `open`, to its matching close (strings and template literals skipped). */
function callText(text, open) {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    const c = text[i]
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++
      continue
    }
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return text.slice(open, i + 1)
  }
  return text.slice(open)
}

/**
 * Error codes a component's source raises: each pattern matches the start of a call, with groups `status` and `code`, or `code` alone,
 * when the status is an option inside the call (`{ status: 404 }`), read from the rest of that call. A code raised without a status has
 * none listed (an MCP tool's error is a tool result, not an HTTP status).
 */
function scanCodes(dirs, patterns) {
  const found = new Map()
  for (const dir of dirs) {
    for (const f of filesUnder(dir)) {
      const text = read(f)
      for (const re of patterns) {
        for (const m of text.matchAll(re)) {
          const code = m.groups.code
          const status = m.groups.status ? Number(m.groups.status) : Number(/\bstatus:\s*(\d{3})\b/.exec(callText(text, m.index + m[0].indexOf('(')))?.[1] ?? NaN)
          const e = found.get(code) ?? { code, statuses: new Set(), files: new Set() }
          if (Number.isFinite(status)) e.statuses.add(status)
          e.files.add(f)
          found.set(code, e)
        }
      }
    }
  }
  return [...found.values()].map((e) => ({ code: e.code, statuses: [...e.statuses].sort(), files: [...e.files].sort() })).sort((a, b) => a.code.localeCompare(b.code))
}

/**
 * The MCP server's own answers, from mcp/src/mcp.ts's serveMcp with an identity that holds every scope the surface honours and no
 * backends: initialize, tools/list, resources/list, resources/templates/list and prompts/list exactly as a client gets them (the same
 * handler the Worker runs; only the transport is skipped). `calls` are tools/call requests whose results need no backend (an empty
 * tenant), answered the same way, for the examples.
 */
export async function liveMcp(calls = []) {
  const { serveMcp } = await imp('mcp/src/mcp.ts')
  const { SCOPES } = await imp('mcp/src/auth.ts')
  const { DEFAULT_LIMITS, newUsage, returnedCounters } = await imp('mcp/src/session.ts')
  const empty = { async query() { return { status: 'success', data: { resultType: 'vector', result: [] } } }, async labelValues() { return [] } }
  const session = {
    id: { tenant: 'example', keyId: 'docs', subject: 'docs', kind: 'agent', name: null, scopes: [...SCOPES], mayApply: null, source: 'edge' },
    query: empty, control: null, monitors: null, limits: { ...DEFAULT_LIMITS }, now: Date.UTC(2026, 0, 1), deadline: Number.MAX_SAFE_INTEGER,
    appUrl: 'https://viz.bitcru.sh', usage: newUsage(), metricNames: async () => [],
  }
  let id = 0
  const rpc = async (method, params, version = '2025-06-18') => {
    const res = await serveMcp(new Request('https://viz.bitcru.sh/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': version, ...(version >= '2026' ? { 'Mcp-Method': method } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, ...(params ? { params } : {}) }) }), { session, budget: returnedCounters })
    const text = await res.text()
    const body = JSON.parse(text.startsWith('event:') ? text.split('\n').find((l) => l.startsWith('data:')).slice(5) : text)
    if (body.error) throw new Error(`mcp ${method}: ${body.error.message}`)
    return body.result
  }
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'viz-docs', version: '1' } })
  // The revisions the server answers: each one a client names in initialize and gets back, and the stateless revision if
  // server/discover answers under it.
  const versions = []
  for (const v of ['2024-10-07', '2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25', '2026-07-28']) {
    const r = v < '2026' ? await rpc('initialize', { protocolVersion: v, capabilities: {}, clientInfo: { name: 'viz-docs', version: '1' } }, v).catch(() => null) : null
    if (r?.protocolVersion === v) versions.push(v)
    else if (await rpc('server/discover', { _meta: { 'io.modelcontextprotocol/protocolVersion': v, 'io.modelcontextprotocol/clientInfo': { name: 'viz-docs', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} } }, v).then(() => true, () => false)) versions.push(v)
  }
  return {
    initialize: init,
    versions,
    tools: (await rpc('tools/list')).tools,
    resources: (await rpc('resources/list')).resources,
    templates: (await rpc('resources/templates/list')).resourceTemplates,
    prompts: (await rpc('prompts/list')).prompts,
    calls: await Promise.all(calls.map(async (c) => ({ ...c, result: await rpc('tools/call', { name: c.name, arguments: c.arguments }) }))),
  }
}

/** The limits of an item that a sender can meet: without the size of what viz itself adds to a row. */
const received = ({ rowFixedBytes: _own, ...limits }) => ({ ...limits })

/**
 * What the names an OpenTelemetry sender uses are called in viz, asked of the code that changes them: metrics go through
 * edge's own decoder and are read back from the series it makes; log attributes through the two rules of edge/src/logs.ts.
 */
async function ingestNames(logs, limits) {
  const { Collector } = await imp('edge/src/batch.ts')
  const { decodeOtlpJson } = await imp('edge/src/otlp.ts')
  const attributes = (o) => Object.entries(o).map(([key, stringValue]) => ({ key, value: { stringValue } }))
  const now = Date.now()
  return {
    /** The labels of a gauge of one point sent with these attributes: `{ label: value }`, `__name__` among them. */
    series(resource, point = {}, { name = 'm', unit = '', kind = 'gauge' } = {}) {
      const data = { dataPoints: [{ asDouble: 1, timeUnixNano: `${now}000000`, attributes: attributes(point) }], ...(kind === 'gauge' ? {} : { aggregationTemporality: 2, isMonotonic: kind === 'counter' }) }
      const c = new Collector(limits, now)
      decodeOtlpJson(new TextEncoder().encode(JSON.stringify({ resourceMetrics: [{ resource: { attributes: attributes(resource) }, scopeMetrics: [{ metrics: [{ name, unit, [kind === 'gauge' ? 'gauge' : 'sum']: data }] }] }] })), c)
      if (c.nSeries !== 1 || c.rejectedTotal !== 0) throw new Error(`docs: edge refuses the example metric ${name}: ${c.rejectionSummary()}`)
      return labelsOf(c.entry(0))
    },
    /** An attribute of a log's resource or record: `{ label }` when it names the stream, `{ metadata }` when it stays with the line. */
    log: (key, of = 'resource') => ({ [of === 'resource' && logs.STREAM_LABEL_KEYS.has(key) ? 'label' : 'metadata']: logs.labelName(key) }),
    streamLabels: [...logs.STREAM_LABEL_KEYS],
  }
}

/** The labels of one entry of a batch's series table (contracts/BATCH.md): its id, a count, and pairs of a length and that many bytes. */
function labelsOf(entry) {
  const v = new DataView(entry.buffer, entry.byteOffset, entry.byteLength)
  let at = 12
  const text = () => {
    const n = v.getUint16(at, true)
    at += 2 + n
    return new TextDecoder().decode(entry.subarray(at - n, at))
  }
  return Object.fromEntries(Array.from({ length: v.getUint32(8, true) }, () => [text(), text()]))
}

/** Everything the docs state that the code defines. */
export async function loadFacts() {
  const registry = await imp('mcp/src/registry.ts')
  const mcpAuth = await imp('mcp/src/auth.ts')
  const mcpSession = await imp('mcp/src/session.ts')
  const mcpOauth = await imp('mcp/src/oauth.ts')
  const mcpIndex = await imp('mcp/src/index.ts')
  const oauth = await imp('contracts/oauth.ts')
  const controlRoutes = await imp('control/src/routes.ts')
  const ruler = await imp('ruler/src/http.ts')
  const gatewayModule = await imp('deploy/gateway/src/index.ts')
  const gateway = { ...gatewayModule, ...gatewayModule.ROUTE_TABLES }
  const edgeLimits = await imp('edge/src/limits.ts')
  const otel = await imp('edge/src/otel.ts')
  const logs = await imp('edge/src/logs.ts')
  const spans = await imp('edge/src/spans.ts')
  const limits = await imp('contracts/limits.mjs')
  const mcpSource = read('mcp/src/mcp.ts')
  const restSource = read('mcp/src/rest.ts')
  const quoted = (name) => {
    const m = new RegExp(`export const ${name} =\\s*((?:'(?:[^'\\\\]|\\\\.)*'\\s*\\+?\\s*)+)`).exec(mcpSource)
    if (!m) throw new Error(`mcp/src/mcp.ts: ${name} not found`)
    return [...m[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)].map((x) => x[1].replace(/\\'/g, "'")).join('')
  }
  const serverInfo = /export const SERVER_INFO = \{ name: '([^']+)', title: '([^']+)', version: '([^']+)' \}/.exec(mcpSource)
  // The JSON surface's routes, as rest.ts's own header lists them (its dispatch is held to that list by docs/test/drift.test.mjs).
  const restRoutes = [...restSource.matchAll(/^ \* {2,}(GET|POST) +(\/api\/v1\/agent\S*) +(.*)$/gm)].map((m) => ({ method: m[1], path: m[2], what: m[3].trim() }))
  const controlWrangler = jsonc(read('control/wrangler.jsonc'))
  const ingestVars = jsonc(read('stack/wrangler.jsonc')).vars
  // control/src/ops-settings.ts cannot be imported alone (it and the tenant object import each other), so its tables are read as text.
  const settingsSource = read('control/src/ops-settings.ts')
  const grab = (re, what) => {
    const m = re.exec(settingsSource)
    if (!m) throw new Error(`control/src/ops-settings.ts: ${what} not found`)
    return m[1]
  }
  const num = (t) => (t.trim() === 'MIN_INGEST_RATE' ? limits.MIN_INGEST_RATE : t.trim() === 'null' ? null : Number(t.trim().replace(/_/g, '')))
  const settings = {
    sections: [...grab(/export const SECTIONS = \[([^\]]*)\]/, 'SECTIONS').matchAll(/'([a-z]+)'/g)].map((m) => m[1]),
    limitRanges: Object.fromEntries([...grab(/const LIMIT_KEYS: Record<string, \[number, number\]> = \{([\s\S]*?)\n\}/, 'LIMIT_KEYS').matchAll(/^\s*([a-z_]+): \[([^,]+), ([^\]]+)\],$/gm)].map((m) => [m[1], [num(m[2]), num(m[3])]])),
    retentionKeys: [...grab(/const RETENTION_KEYS = \[([^\]]*)\]/, 'RETENTION_KEYS').matchAll(/'([a-z0-9_]+)'/g)].map((m) => m[1]),
    retentionWhenAbsent: Object.fromEntries([...grab(/const KEPT_WHEN_ABSENT: Record<RetentionKey, number \| null> = \{([^}]*)\}/, 'KEPT_WHEN_ABSENT').matchAll(/([a-z0-9_]+): (\w+)/g)].map((m) => [m[1], num(m[2])])),
    defaultActiveSeries: num(grab(/limits: \{ active_series: ([0-9_]+) \}/, 'the default active_series')),
  }
  // The scope each data service checks (edge/src/auth.ts `authenticate(req, kv, scope)`): one per service, read from its calls.
  const scopeOf = (file) => {
    const found = [...new Set([...read(file).matchAll(/authenticate\(req, env\.CONFIG, '([a-z:]+)'\)/g)].map((m) => m[1]))]
    if (found.length !== 1) throw new Error(`${file}: expected one scope in its authenticate() calls, found ${found.join(', ') || 'none'}`)
    return found[0]
  }
  const ingestScope = scopeOf('edge/src/index.ts')
  const queryScope = scopeOf('query/src/index.ts')
  const queryIndex = read('query/src/index.ts')
  const queryStatus = /const STATUS: Record<string, number> = \{([\s\S]*?)\n\}/.exec(queryIndex)
  if (!queryStatus) throw new Error('query/src/index.ts: STATUS not found')

  return {
    mcp: {
      tools: registry.TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, scopes: [...t.scopes], readOnly: t.readOnly, defaultTokens: t.defaultTokens, input: t.input })),
      /** The tools that change something, by the registry's own readOnly flag (the pages name them from here, never by hand). */
      writeTools: registry.TOOLS.filter((t) => !t.readOnly).map((t) => t.name),
      resources: registry.RESOURCES.map((r) => ({ ...r, scopes: [...r.scopes] })),
      template: registry.DASHBOARD_TEMPLATE,
      prompts: registry.PROMPTS.map(({ render: _r, ...p }) => p),
      scopes: [...mcpAuth.SCOPES],
      limits: { ...mcpSession.DEFAULT_LIMITS },
      stepUpMaxBytes: mcpIndex.STEP_UP_MAX_BYTES,
      path: mcpIndex.MCP_PATH,
      /** The metadata document's path; the root form answers 404 naming it (D103). */
      prmPaths: [mcpOauth.PRM_PATH],
      prmRoot: mcpOauth.PRM_ROOT,
      defaultPublicUrl: mcpOauth.DEFAULT_PUBLIC_URL,
      instructions: quoted('INSTRUCTIONS'),
      serverInfo: serverInfo ? { name: serverInfo[1], title: serverInfo[2], version: serverInfo[3] } : null,
      restRoutes,
    },
    oauth: {
      scopes: [...oauth.OAUTH_SCOPES],
      defaultScopes: [...oauth.OAUTH_DEFAULT_SCOPES],
      approverScope: oauth.OAUTH_APPROVER_SCOPE,
      adminImplies: [...oauth.ADMIN_IMPLIES],
      lifetimes: { ...oauth.OAUTH_LIFETIMES },
      limits: { ...oauth.OAUTH_LIMITS },
      rateLimits: (controlWrangler.ratelimits ?? []).map((r) => ({ name: r.name, limit: r.simple.limit, period: r.simple.period })),
    },
    control: {
      prefix: controlRoutes.PREFIX,
      scopes: [...controlRoutes.SCOPES],
      routes: controlRoutes.ROUTES.map((r) => ({ method: r.method, path: `${controlRoutes.PREFIX}${r.path}`, scopes: [...r.scopes], mutation: r.mutation })),
      openapi: json('control/openapi.json'),
    },
    ruler: {
      routes: ruler.ROUTES.map((r) => ({ method: r.method, path: r.path, scope: r.scope, dryRun: r.dryRun, prometheus: r.prometheus })),
      openapi: json('ruler/openapi.json'),
    },
    gateway: {
      routeOf: gateway.routeOf,
      underApiRoot: gateway.underApiRoot,
      apiRoots: json('deploy/gateway/src/api-roots.json'),
      entrypoints: gateway.ENTRYPOINTS,
      ingestPaths: [...gateway.INGEST_PATHS, ...gateway.SIGNAL_INGEST_PATHS],
      signalIngestPaths: [...gateway.SIGNAL_INGEST_PATHS],
      queryPaths: [...gateway.QUERY_PATHS],
      queryPrefixes: [...gateway.QUERY_PREFIXES],
      signalQueryPaths: [...gateway.SIGNAL_QUERY_PATHS],
      signalQueryPatterns: gateway.SIGNAL_QUERY_PATTERNS.map((r) => r.source),
      controlRoot: gateway.CONTROL_ROOT,
      controlOauthPaths: [...gateway.CONTROL_OAUTH_PATHS],
      rulerPaths: [...gateway.RULER_PATHS],
      monitorsRoot: gateway.MONITORS_ROOT,
      mcpPath: gateway.MCP_PATH,
      agentRoot: gateway.AGENT_ROOT,
      mcpOauthPaths: [...gateway.MCP_OAUTH_PATHS],
      ingestScope,
      queryScope,
    },
    site: json('contracts/site.json'),
    settings,
    limits: {
      tenantFields: [...limits.LIMIT_FIELDS],
      ingestRateFields: [...limits.INGEST_RATE_FIELDS],
      minIngestRate: limits.MIN_INGEST_RATE,
      ingest: { ...edgeLimits.DEFAULT_LIMITS },
      contract: { ...edgeLimits.CONTRACT },
      otel: { ...otel.LIMITS },
      span: received(spans.SPAN),
      // Two are the deployment's to say, and are what the product's own configuration gives: how long a metadata value may be, and
      // over how many shards a tenant's data and its limits are divided.
      log: { ...received(logs.LOG), metadataValueBytes: edgeLimits.metadataValueBytes(ingestVars.INGEST_LOG_VALUE_BYTES) },
      shards: JSON.parse(ingestVars.DEFAULT_POOL).spread,
    },
    names: await ingestNames(logs, edgeLimits.DEFAULT_LIMITS),
    errors: {
      // control: new Problem(status, 'code', …); mcp: problem(status, 'code', …), new AuthError(status, 'code', …) and
      // new ToolError('code', …, { status }); query: its STATUS map (Prometheus errorType → HTTP status).
      control: scanCodes(['control/src'], [/new Problem\(\s*(?<status>\d{3}),\s*'(?<code>[a-z][a-z0-9-]*)'/g]),
      mcp: scanCodes(['mcp/src'], [/\bproblem\(\s*(?<status>\d{3}),\s*'(?<code>[a-z][a-z0-9-]*)'/g, /new AuthError\(\s*(?<status>\d{3}),\s*'(?<code>[a-z][a-z0-9-]*)'/g, /new ToolError\(\s*'(?<code>[a-z][a-z0-9-]*)'/g]),
      query: [...queryStatus[1].matchAll(/^\s*([a-z_]+): (\d{3}),/gm)].map((m) => ({ errorType: m[1], status: Number(m[2]) })),
    },
  }
}
