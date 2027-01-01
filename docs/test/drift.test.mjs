// The docs and the code cannot drift apart unnoticed (docs/README.md, "What is checked"). Each test reads both sides: what the
// code defines (lib/sources.mjs, the MCP server's own tools/list) and what the pages say (their Markdown, as built).
//   - every route, tool, scope and limit the code has is documented;
//   - every path, scope, tool, field and error code the pages name exists in the code;
// /openapi.json and the tables made from it: openapi.test.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, loadFacts, liveMcp } from '../lib/sources.mjs'

const HERE = new URL('..', import.meta.url).pathname
const site = JSON.parse(readFileSync(join(HERE, 'site.json'), 'utf8'))
const f = await loadFacts()
const live = await liveMcp()
const md = Object.fromEntries(Object.entries(site.files).filter(([p, x]) => x.kind === 'markdown').map(([p, x]) => [p, x.text]))
const all = Object.values(md).join('\n')
const spans = (text) => [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1])

/** A documented path as routeOf would see it: parameters filled, no query, no trailing ellipsis. */
const concrete = (p) => p.replace(/\{[^}]+\}/g, 'x').replace(/<[^>]+>/g, 'x').replace(/[?#].*$/, '').replace(/…$/, '')

test('every route of every service is on a page', () => {
  const want = [
    ...f.control.routes.map((r) => r.path),
    ...f.ruler.routes.map((r) => r.path),
    ...f.mcp.restRoutes.map((r) => r.path),
    ...f.gateway.ingestPaths,
    ...f.gateway.queryPaths,
    ...f.gateway.signalQueryPaths,
    f.gateway.mcpPath,
    ...f.gateway.mcpOauthPaths,
    ...f.gateway.controlOauthPaths,
  ]
  const named = (text) => (p) => text.includes(`\`${p}\``) || text.includes(`${p}\``) || text.includes(` ${p}`)
  assert.deepEqual(want.filter((p) => !named(all)(p)), [], 'routes no page names')
  // The reference is the one page that lists them all: a route the guides name but the reference dropped is still a gap.
  assert.deepEqual(want.filter((p) => !named(md['/docs/reference.md'])(p)), [], 'routes the reference does not name')
})

// Paths the pages name only to say viz does not serve them (query.md, "Not supported"). If one starts being routed, the page is stale.
const UNSERVED = ['/api/v1/query_exemplars', '/api/v1/targets']

test('every API path a page names is one viz answers', () => {
  for (const p of UNSERVED) assert.equal(f.gateway.routeOf(p), null, `${p} is routed now: update query.md`)
  const known = [...f.gateway.ingestPaths, ...f.gateway.queryPaths, ...f.gateway.signalQueryPaths, f.gateway.mcpPath, ...f.mcp.restRoutes.map((r) => r.path), ...Object.keys(site.files)]
  const roots = /^\/(api|v1|loki|oauth|\.well-known|mcp|healthz)(\/|$)/
  // The gateway hands on whatever begins with these two; only the service behind it knows its paths.
  const behind = { '/api/v1/control': [...f.control.routes, { path: '/api/v1/control/openapi.json' }], '/api/v1/monitors': f.ruler.routes }
  const routes = (list) => list.map((r) => new RegExp(`^${r.path.replace(/[.]/g, '\\$&').replace(/\{[^}]+\}/g, '[^/]+')}$`))
  const ofService = (p) => {
    const root = Object.keys(behind).find((r) => p.startsWith(`${r}/`))
    return root === undefined || routes(behind[root]).some((r) => r.test(p))
  }
  let n = 0
  const bad = []
  for (const [page, text] of Object.entries(md)) {
    for (const s of spans(text)) {
      for (const tok of s.split(/[\s,]+/)) {
        const path = tok.replace(/^(GET|POST|PUT|PATCH|DELETE)$/, '')
        if (!path.startsWith('/') || !roots.test(path)) continue
        const p = concrete(path)
        // A path ending in / names a prefix ("everything under /api/v1/"): something under it must be answered.
        // A path ending in / (or a bare /loki) names a prefix: something viz answers must be under it.
        const prefix = p.endsWith('/') ? p : `${p}/`
        const answered = site.files[p] !== undefined || UNSERVED.includes(p) || known.some((k) => k.startsWith(prefix)) || (p.endsWith('/') ? f.gateway.routeOf(`${prefix}x`) !== null : ofService(p) && (f.gateway.routeOf(p) !== null || f.gateway.routeOf(`${prefix}x`) !== null))
        if (!answered) bad.push(`${page}: ${path}`)
        n++
      }
    }
  }
  assert.deepEqual(bad, [], 'paths the pages name that viz does not answer')
  assert.ok(n > 100, `only ${n} paths checked`)
})

test('every tool is documented, and every tool a page names exists', () => {
  const names = live.tools.map((t) => t.name)
  const catalog = md['/docs/mcp/tools.md']
  assert.deepEqual(names.filter((n) => !catalog.includes(`{#${n}}`)), [], 'tools the catalog has no entry for')
  // A snake_case code span is a tool, an argument of one, a field the code defines, or one of the few words below.
  const known = new Set([
    ...names,
    ...live.tools.flatMap((t) => Object.keys(t.inputSchema.properties ?? {})),
    ...live.tools.flatMap((t) => Object.values(t.inputSchema.properties ?? {}).flatMap((s) => Object.keys(s.properties ?? {}))),
    ...live.prompts.map((p) => p.name.replace(/-/g, '_')),
    ...f.limits.tenantFields,
    ...f.settings.retentionKeys,
    ...f.errors.query.map((e) => e.errorType),
    ...f.errors.monitors.map((e) => e.code),
    'remote_write', // Prometheus's name for it
    ...['shop_orders_total', 'shop_cart_size_bytes', 'shop_queue_length_ratio', 'http_server_request_duration_seconds_bucket', 'payment_kind'], // what an application's metrics and attributes are called in viz
    'send_resolved', // Alertmanager's name for it
    ...['max_series', 'max_step_points', 'max_samples', 'max_label_bytes', 'max_tail_read_parts', 'max_query_bytes'], // the engine's limits, as a refusal names them (engine/query/src/error.rs)
    'no_data', // the state of a monitor (contracts/rules.ts)
    ...['service_name', 'service_red', 'http_server_requests_total', 'demo_temperature_celsius', 'demo_temperature', 'p_latency', 'bearer_token_env_var', 'mcp_servers', 'partial_success', 'token_endpoint_auth_method', 'insufficient_scope', 'rename_latency_panel', 'dry_run', 'max_tokens', 'resource_metadata', 'has_secret', 'viz_truncated', 'repeat_interval', 'group_by', 'https_required', 'group_interval', 'group_wait'],
    // The OpenTelemetry Collector's settings, and the metric of the HTTP conventions, now and before.
    ...['delta_to_cumulative', 'otlp_http', 'sending_queue', 'min_size', 'max_size', 'send_batch_size', 'send_batch_max_size', 'http_server_request_duration_seconds', 'http_server_duration_milliseconds'],
    // The labels edge gives an OTLP histogram for its instrumentation scope, and Prometheus' setting for the same.
    ...['otel_scope_name', 'otel_scope_version', 'otel_scope_schema_url', 'promote_scope_metadata'],
    // What an OTLP log record is found under (contracts/LOGS.md), and an OpenTelemetry attribute's second half.
    ...['severity_text', 'severity_number', 'trace_id', 'span_id', 'unknown_service', 'availability_zone', 'service_namespace', 'deployment_environment_name', 'scope_name', 'scope_version', 'event_name', 'dropped_attributes_count'],
    'forward_to', // Alloy's
    ...['jobs_per_second', 'jobs_1_per_second'], // the changelog's metric in `1/s`, now and before
    // The metric Python's instrumentations still send, and the label with its route.
    ...['http_server_duration_milliseconds_bucket', 'http_target'],
    // The query languages' own functions, and those of Prometheus and Loki that the query page says viz does not have.
    ...['count_over_time', 'bytes_over_time', 'bytes_rate', 'sum_over_time', 'min_over_time', 'max_over_time'],
    ...['limit_ratio', 'histogram_avg', 'histogram_count', 'histogram_sum', 'histogram_stddev', 'histogram_stdvar', 'histogram_fraction', 'histogram_quantiles', 'approx_topk', 'lookback_delta'],
  ])
  const unknown = new Set()
  for (const text of Object.values(md)) for (const s of spans(text).filter((x) => !x.includes('/'))) for (const m of s.matchAll(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g)) if (!known.has(m[0]) && !/^[a-z]+_(total|seconds|bytes|celsius)$/.test(m[0])) unknown.add(m[0])
  assert.deepEqual([...unknown], [], 'snake_case names on the pages that the code does not define')
})

test('the page on sending data names every label of a log stream that the contract does', () => {
  const contract = readFileSync(join(import.meta.dirname, '../../contracts/LOGS.md'), 'utf8')
  const list = contract.slice(contract.indexOf('- **Stream labels** are the resource attributes'), contract.indexOf("This is Loki's documented default list"))
  const keys = new Set([...list.matchAll(/`([a-z0-9]+(?:\.[a-z_]+)+)`/g)].map((m) => m[1]))
  assert.equal(keys.size, 15)
  const told = md['/docs/ingest.md'].split('\n').find((l) => l.startsWith('These attributes of the resource become labels: ')) ?? ''
  assert.deepEqual([...told.matchAll(/`([^`]+)`/g)].map((m) => m[1]).sort(), [...keys].sort())
})

test('every scope a page names is a scope, and every scope is explained', () => {
  for (const s of f.control.scopes) assert.ok(md['/docs/keys-and-scopes.md'].includes(`| \`${s}\` |`), `keys-and-scopes does not explain ${s}`)
  for (const text of Object.values(md)) {
    for (const s of spans(text)) {
      for (const m of s.matchAll(/\b([a-z]+):([a-z]+)\b/g)) {
        if (['https', 'http', 'viz', 'env', 'input', 'mcp'].includes(m[1])) continue
        assert.ok(f.control.scopes.includes(m[0]), `a page names the scope ${m[0]}, which is not one`)
      }
    }
  }
  for (const s of f.oauth.scopes) assert.ok(f.control.scopes.includes(s), `OAuth offers ${s}, which control does not have`)
})

test('no error of the monitors API escapes the scan of its source', () => {
  const codes = f.errors.monitors.map((e) => e.code)
  const src = join(HERE, '../ruler/src')
  let seen = 0
  for (const file of readdirSync(src).filter((n) => n.endsWith('.ts'))) {
    const text = readFileSync(join(src, file), 'utf8')
    for (const m of text.matchAll(/new ApiError\(([^,]*),([^,]*),/g)) {
      assert.match(`${m[1]},${m[2]}`, /^\d{3}, '[a-z_]+'$/, `ruler/src/${file}: an error whose status or code the scan cannot read`)
      seen++
    }
    for (const [, code] of text.matchAll(/\bcode(?:: | = )'([a-z_]+)'/g)) assert.ok(codes.includes(code), `ruler/src/${file}: ${code}`)
  }
  assert.ok(seen >= 12, `only ${seen}`)
  // What a key that is refused gets, which no ApiError carries.
  for (const [status, code] of [[401, 'unauthorized'], [403, 'forbidden']]) assert.deepEqual(f.errors.monitors.find((e) => e.code === code)?.statuses, [status], code)
})

test('every error code a page names is one the code raises, and every one is listed', () => {
  const codes = new Set([...f.errors.control, ...f.errors.mcp].map((e) => e.code))
  const prompts = new Set(live.prompts.map((p) => p.name))
  for (const c of codes) assert.ok(md['/docs/errors-and-limits.md'].includes(`\`${c}\``), `errors-and-limits does not list ${c}`)
  for (const e of f.errors.query) assert.ok(md['/docs/errors-and-limits.md'].includes(`\`${e.errorType}\``), `no ${e.errorType}`)
  for (const e of f.errors.monitors) assert.ok(md['/docs/errors-and-limits.md'].includes(`\`${e.code}\` | \`${e.statuses.join('`, `')}\``), `no ${e.code} of the monitors API`)
  // A kebab-case code span is an error code, or one of these words that are not.
  const words = new Set(['streamable-http', 'server-card', 'api-catalog', 'claude-readonly', 'viz-data', 'viz-key', 'service-doc', 'service-desc', 'getting-started', 'insufficient-scope', 'x-www-form-urlencoded', 'x-protobuf', 'mcp-server-card', 'linkset-json'])
  // The rules a warning in `lint` can name for a query (control/src/querycheck.ts).
  for (const [, rule] of readFileSync(join(HERE, '../control/src/querycheck.ts'), 'utf8').matchAll(/'(query-[a-z]+)'/g)) words.add(rule)
  const bad = new Set()
  for (const [page, text] of Object.entries(md)) {
    for (const s of spans(text)) {
      if (/^[a-z]+(-[a-z]+)+$/.test(s) && !codes.has(s) && !words.has(s) && !prompts.has(s)) bad.add(s)
    }
  }
  assert.deepEqual([...bad], [], 'kebab-case names on the pages that are not error codes')
})

test('the messages that Troubleshooting quotes are in the services\' source, word for word', () => {
  // Every code span of a heading, and the whole sentences in the text. A word that the source fills in (a scope, a number, a plural) may stand for a
  // placeholder there, and an ellipsis on the page for anything. That a deployment sends them: DOC-46.
  const NOT_OURS = ['PERMISSION_DENIED'] // what an SDK prints
  const page = md['/docs/troubleshooting.md'].replace(/```[^]*?```/g, '')
  const quoted = new Set([...page.matchAll(/^### .*$/gm)].flatMap((h) => spans(h[0].replace(/ \{#[^}]*\}$/, ''))))
  for (const s of spans(page)) if (s.split(' ').length > 3 && !/^(GET|POST|PUT|DELETE) /.test(s)) quoted.add(s)
  const source = ['edge', 'query', 'mcp', 'control', 'ruler', 'deploy/gateway', 'contracts', 'engine/logql', 'engine/promql', 'engine/traceql', 'engine/wasm-query']
    .flatMap((d) => { const at = join(ROOT, d, existsSync(join(ROOT, d, 'src')) ? 'src' : ''); return readdirSync(at, { recursive: true }).filter((n) => /\.(ts|rs|mjs)$/.test(n) && !/node_modules|test/.test(n)).map((n) => readFileSync(join(at, n), 'utf8')) })
    .join('\n').replace(/\\(['"`])/g, '$1')
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const filled = String.raw`'?(?:\$?\{[^\n]{0,80}?\}[a-zA-Z]*)'?`
  const said = (message) => message.split('…').map((x) => x.trim()).filter(Boolean).every((part) => {
    if (source.includes(part)) return true
    const words = part.split(' ')
    for (let i = 0; i < words.length; i++) for (let n = 1; n <= 2 && i + n < words.length + (i > 0); n++) {
      const around = [words.slice(0, i), words.slice(i + n)].map((w) => esc(w.join(' ')))
      if (around.join('').length > 8 && new RegExp([around[0], filled, around[1]].filter(Boolean).join(' ?')).test(source)) return true
    }
    return false
  })
  assert.ok(quoted.size > 30, `${quoted.size} messages read`)
  assert.deepEqual([...quoted].filter((m) => !NOT_OURS.includes(m) && !said(m)), [], 'quoted, and nothing in viz says it')
})

test('the address that an error gives as its type leads to the row of its code, for every code that the services raise', () => {
  const { prefix, page } = f.site.problems
  // what the services write into `type` is the address that the contract gives
  for (const file of ['control/src/errors.ts', 'mcp/src/index.ts', 'mcp/src/rest.ts']) {
    const types = [...readFileSync(join(ROOT, file), 'utf8').matchAll(/\btype: (`[^`]*`|'[^']*')/g)].map((m) => m[1]).filter((t) => t.includes('http'))
    assert.ok(types.length >= 1, `${file} writes no type`)
    for (const t of types) assert.match(t, new RegExp(`^\`${site.origin}${prefix}\\$\\{[a-z.]+\\}\`$`), `${file}: ${t}`)
  }
  const codes = [...new Set([...f.errors.control, ...f.errors.mcp].map((e) => e.code))].sort()
  assert.deepEqual(Object.keys(site.problems), codes)
  for (const code of codes) {
    assert.equal(site.problems[code], `${page}#code-${code}`)
    const row = site.files[page].text.split(`<tr id="code-${code}">`)
    assert.equal(row.length, 2, `${page} has one row with the id code-${code}`)
    assert.match(row[1].split('</tr>')[0], new RegExp(`^<td data-key><code>${code}</code></td>.*<td data-label="What to do">[A-Z].{15,}</td>$`), code)
    assert.doesNotMatch(row[1].split('</tr>')[0], /\{message\}/, `${code}: what the error says is named as it is called there`)
  }
})

test('the numbers on the pages are the code\'s: limits, lifetimes and rate limits come from tables generated from it', () => {
  const mcpPage = md['/docs/mcp.md']
  for (const r of f.oauth.rateLimits) assert.ok(mcpPage.includes(`| ${r.limit.toLocaleString('en-US')} | ${r.period} s |`), r.name)
  const ingest = md['/docs/ingest.md']
  for (const k of Object.keys(f.limits.ingest)) assert.ok(ingest.includes(`\`${k}\``), `ingest does not document ${k}`)
  for (const k of Object.keys(f.mcp.limits)) assert.ok(mcpPage.includes(`\`${k}\``), `mcp does not document ${k}`)
  for (const k of Object.keys(f.oauth.lifetimes)) assert.ok(mcpPage.includes(`\`${k}\``), `mcp does not document ${k}`)
  for (const k of f.limits.tenantFields) assert.ok(md['/docs/control.md'].includes(`\`${k}\``), `control does not document ${k}`)
  assert.ok(md['/docs/control.md'].includes(f.settings.defaultActiveSeries.toLocaleString('en-US')))
  assert.ok(mcpPage.includes(f.oauth.defaultScopes.join(' ')), 'the default scopes')
  for (const v of live.versions) assert.ok(mcpPage.includes(`\`${v}\``), `the protocol revision ${v}`)
})

test('Send data divides a tenant\'s limits as the product\'s own configuration does', () => {
  const spread = Number(/^ *"DEFAULT_POOL": ".*\\"spread\\":(\d+)/m.exec(readFileSync(join(ROOT, 'stack/wrangler.jsonc'), 'utf8'))[1])
  const words = { 2: 'two parts, each with half the limit' }[spread]
  assert.ok(words, `a tenant's data is spread over ${spread} shards: say so on Send data and on Settings, and here`)
  assert.ok(md['/docs/ingest.md'].includes(words) && md['/docs/control.md'].includes('at most half of the active series'))
})

test('every link of the app into the documentation leads to a page, and to a part of it that is there', () => {
  const links = []
  for (const file of readdirSync(join(HERE, '../app/src'), { recursive: true }).filter((n) => n.endsWith('.tsx'))) {
    const text = readFileSync(join(HERE, '../app/src', file), 'utf8')
    for (const [, page] of text.matchAll(/href="(\/docs[^"]*)"/g)) links.push([file, page])
    // The approval page's own component: `<Doc to="mcp#approve">`.
    for (const [, to] of text.matchAll(/<Doc to="([^"]*)"/g)) links.push([file, `/docs/${to}`])
  }
  assert.ok(links.some(([, l]) => l === '/docs/mcp#approve-remote') && links.some(([, l]) => l === '/docs'), 'the app links to the documentation')
  const leads = (link) => {
    const [page, part] = link.split('#')
    const html = site.files[page]?.text
    return html !== undefined && (part === undefined || html.includes(` id="${part}"`))
  }
  assert.deepEqual(links.filter(([, l]) => !leads(l)), [])
})

test('the server card and the catalog name the endpoints as they are', () => {
  const card = JSON.parse(site.files['/mcp/server-card'].text)
  assert.equal(card.remotes[0].url, `${site.origin}${f.mcp.path}`)
  assert.deepEqual(card.remotes[0].supportedProtocolVersions, live.versions)
  assert.ok(card.description.length <= 100)
  const tools = JSON.parse(site.files['/docs/mcp/tools.json'].text)
  assert.deepEqual(tools.tools.map((t) => t.name), live.tools.map((t) => t.name))
  for (const t of tools.tools) assert.deepEqual(t.annotations, live.tools.find((x) => x.name === t.name).annotations, t.name)
})

test('every $id a JSON Schema of viz carries is an address of this site, and that schema is what the address answers', () => {
  const kinds = f.dashboard.schemaKinds
  assert.ok(kinds.length > 10, 'the whole schema and its parts')
  for (const kind of kinds) {
    const { schema } = f.dashboard.getSchema(kind)
    assert.ok(schema.$id.startsWith(`${site.origin}/`), `${kind}: ${schema.$id} is not on ${site.origin}`)
    const file = site.files[new URL(schema.$id).pathname]
    assert.ok(file, `${kind}: nothing at ${schema.$id}`)
    assert.equal(file.type, 'application/schema+json')
    assert.deepEqual(JSON.parse(file.text), schema, kind)
  }
  // An `$id` that has been handed out keeps answering (contracts/site.json): this one is in dashboards people have saved.
  assert.ok(site.files['/schema/dashboard/v1.json'], 'the address of viz.dashboard/v1')
})
