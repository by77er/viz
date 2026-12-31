// What the control-plane suites (control.e2e.mjs, control-tenant.e2e.mjs, control-soak.e2e.mjs)
// share: a client that holds every answer against the OpenAPI document the deployment serves, keys
// made once and used by many tests, and dashboards and proposals that are taken away again.
import { eventually, http, ok, onCleanup, runId, sleep, target } from './viz.mjs'

export const CONTROL = '/api/v1/control'

// ───────────────────────── the OpenAPI document as a contract ─────────────────────────

let served
/** The OpenAPI document of every API, as the deployment serves it; asked for once. */
export const openapi = () => (served ??= http('GET', '/openapi.json').then((r) => ok(r, 200).json))

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const TYPES = {
  object: isObject,
  array: Array.isArray,
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number',
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === 'boolean',
  null: (v) => v === null,
}
/** RFC 3339 with a zone; `Date.parse` alone would take "2028" and "Jan 5 2028". */
export const isDateTime = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/i.test(v) && !Number.isNaN(Date.parse(v))
const FORMATS = { 'date-time': isDateTime, uri: (v) => URL.canParse(v), binary: () => true }
const SAYS_NOTHING = new Set(['description', 'title', 'default', 'example', 'examples', 'deprecated', '$comment'])

/** The schema a `$ref` stands for; any other schema as it is. */
export const deref = (doc, schema) => {
  let s = schema
  while (s?.$ref) s = s.$ref.replace(/^#\//, '').split('/').reduce((o, k) => o[k], doc)
  return s
}

/**
 * What is wrong with `value` by a JSON Schema of `doc`: `['/items/0/at: not a date-time']`, or `[]`.
 * It knows the keywords the document uses today and throws on any other, so a rule the document
 * gains later is never passed over in silence.
 */
export function schemaErrors(doc, schema, value, at = '') {
  const s = deref(doc, schema)
  const out = []
  const here = at || '/'
  for (const [k, rule] of Object.entries(s)) {
    if (SAYS_NOTHING.has(k)) continue
    if (k === 'type') {
      const types = Array.isArray(rule) ? rule : [rule]
      if (!types.some((t) => TYPES[t](value))) out.push(`${here}: not ${types.join(' or ')}`)
    } else if (k === 'enum') {
      if (!rule.includes(value)) out.push(`${here}: not one of ${rule.join(', ')}`)
    } else if (k === 'const') {
      if (rule !== value) out.push(`${here}: not ${JSON.stringify(rule)}`)
    } else if (k === 'format') {
      if (!FORMATS[rule]) throw new Error(`the OpenAPI document uses a format this reader does not know: ${rule}`)
      if (typeof value === 'string' && !FORMATS[rule](value)) out.push(`${here}: not a ${rule}`)
    } else if (k === 'required') {
      if (isObject(value)) for (const f of rule) if (!Object.hasOwn(value, f)) out.push(`${here}: no "${f}"`)
    } else if (k === 'properties') {
      if (isObject(value)) for (const [f, sub] of Object.entries(rule)) if (Object.hasOwn(value, f)) out.push(...schemaErrors(doc, sub, value[f], `${at}/${f}`))
    } else if (k === 'additionalProperties') {
      if (!isObject(value) || rule === true) continue
      for (const f of Object.keys(value)) {
        if (Object.hasOwn(s.properties ?? {}, f)) continue
        if (rule === false) out.push(`${at}/${f}: not a field of this object`)
        else out.push(...schemaErrors(doc, rule, value[f], `${at}/${f}`))
      }
    } else if (k === 'items') {
      if (Array.isArray(value)) value.forEach((v, i) => out.push(...schemaErrors(doc, rule, v, `${at}/${i}`)))
    } else if (k === 'allOf') {
      for (const sub of rule) out.push(...schemaErrors(doc, sub, value, at))
    } else if (k === 'anyOf' || k === 'oneOf') {
      const tries = rule.map((sub) => schemaErrors(doc, sub, value, at))
      const fits = tries.filter((e) => e.length === 0).length
      if (fits === 0) out.push(`${here}: fits none of ${rule.length} alternatives (${tries.sort((a, b) => a.length - b.length)[0].slice(0, 2).join('; ')})`)
      else if (k === 'oneOf' && fits > 1) out.push(`${here}: fits ${fits} alternatives, not one`)
    } else {
      throw new Error(`the OpenAPI document uses a keyword this reader does not know: ${k} (at ${here})`)
    }
  }
  return out
}

/**
 * The fields of `value` that the schema says nothing about, as `/items/[]/usage`, wherever the schema
 * does describe the object they are in (an object given only as `type: object` describes nothing, so
 * nothing in it is reported).
 */
export function undescribed(doc, schema, value, at = '') {
  /** Every schema that applies to the value: through `$ref`, `allOf`, and the alternative that fits. */
  const applying = (one) => {
    const s = deref(doc, one)
    const fit = (s.anyOf ?? s.oneOf)?.find((sub) => schemaErrors(doc, sub, value).length === 0)
    return [s, ...(s.allOf ?? []).flatMap(applying), ...(fit ? applying(fit) : [])]
  }
  const shapes = applying(schema)
  if (Array.isArray(value)) return shapes.flatMap((s) => (s.items ? value.flatMap((v) => undescribed(doc, s.items, v, `${at}/[]`)) : []))
  if (!isObject(value) || !shapes.some((s) => s.properties) || shapes.some((s) => s.additionalProperties)) return []
  return Object.entries(value).flatMap(([k, v]) => {
    const subs = shapes.map((s) => s.properties?.[k]).filter(Boolean)
    return subs.length ? subs.flatMap((sub) => undescribed(doc, sub, v, `${at}/${k}`)) : [`${at}/${k}`]
  })
}

/** The document's operation for a method and a path: `{ name, op }`, or null. Fixed segments win over `{parameters}`. */
export function operationOf(doc, method, path) {
  const want = path.split('?')[0].split('/')
  let best = null
  for (const [template, item] of Object.entries(doc.paths)) {
    const op = item[method.toLowerCase()]
    const parts = template.split('/')
    if (!op || parts.length !== want.length) continue
    if (!parts.every((p, i) => p === want[i] || (/^\{[^}]+\}$/.test(p) && want[i] !== ''))) continue
    const fixed = parts.filter((p) => !p.startsWith('{')).length
    if (!best || fixed > best.fixed) best = { fixed, op, name: `${method} ${template.replace(CONTROL, '')}` }
  }
  return best
}

const mediaType = (res) => (res.headers.get('content-type') ?? '').split(';')[0].trim()

/** What the document does not say, or says otherwise, about one exchange: a list of sentences, `[]` when it agrees. */
export function contractProblems(doc, method, path, sent, res) {
  const found = operationOf(doc, method, path)
  if (!found) return []
  const { op } = found
  const out = []
  const listed = deref(doc, op.responses[String(res.status)])
  if (!listed) out.push(`${res.status} is not listed`)
  else {
    const body = listed.content?.[mediaType(res)]
    if (!body) out.push(`${res.status}: no ${mediaType(res) || 'empty body'} listed`)
    else {
      for (const e of schemaErrors(doc, body.schema, res.json)) out.push(`${res.status}: ${e}`)
      for (const f of new Set(undescribed(doc, body.schema, res.json))) out.push(`${res.status}: ${f} is not described`)
    }
  }
  // A request that was accepted must be one the document allows, too.
  if (res.status < 300) {
    const request = deref(doc, op.requestBody)
    const schema = request?.content?.['application/json']?.schema
    if (sent.json !== undefined && !schema) out.push('a request body was accepted; none is listed')
    else if (sent.json !== undefined) {
      for (const e of schemaErrors(doc, schema, sent.json)) out.push(`the request that was accepted: ${e}`)
      for (const f of new Set(undescribed(doc, schema, sent.json))) out.push(`the request that was accepted: ${f} is not described`)
    } else if (request?.required && sent.body === undefined) out.push('a request without a body was accepted; the document requires one')
    const parameters = (op.parameters ?? []).map((p) => deref(doc, p))
    for (const q of Object.keys(sent.query ?? {})) {
      if (!parameters.some((p) => p.in === 'query' && (p.name === q || (p.name === 'var.{name}' && q.startsWith('var.'))))) out.push(`query parameter ${q} is not listed`)
    }
  }
  return out
}

/** Every exchange made through `control`: `{ operation, status, problems }`. The contract test reads it. */
export const exchanges = []

/**
 * One request to the control plane, with the owner key unless `key` says otherwise (`key: null`
 * sends none). What the served OpenAPI document does not say about the answer goes to `exchanges`.
 */
export async function control(method, path, { key = target().owner, ...opts } = {}) {
  const [doc, res] = await Promise.all([openapi(), http(method, `${CONTROL}${path}`, { key: key ?? undefined, ...opts })])
  const operation = operationOf(doc, method, `${CONTROL}${path}`)?.name
  if (operation) exchanges.push({ operation, status: res.status, code: res.json?.code ?? null, problems: contractProblems(doc, method, `${CONTROL}${path}`, opts, res) })
  return res
}

/** All items of a list, page by page: `{ items, pages, sizes }`. */
export async function wholeList(path, query = {}, key) {
  const items = []
  const sizes = []
  let cursor
  do {
    const page = ok(await control('GET', path, { key, query: { ...query, cursor } }), 200).json
    items.push(...page.items)
    sizes.push(page.items.length)
    cursor = page.next
  } while (cursor)
  return { items, pages: sizes.length, sizes }
}

// ───────────────────────── every API that takes a key ─────────────────────────

export const bearer = (key) => ({ Authorization: `Bearer ${key}` })
export const basic = (key) => ({ Authorization: `Basic ${Buffer.from(`anyone:${key}`).toString('base64')}` })
/** A key of the right form that no tenant has. */
export const UNKNOWN_KEY = `viz_${'a'.repeat(16)}_${'b'.repeat(40)}`

/**
 * One cheap request to each API that takes a key, given the `Authorization` header: it stores
 * nothing, and a key with `write`, `read` and `monitors:read` gets a 2xx from every one.
 */
export const apis = {
  'Remote Write': (headers) => http('POST', '/api/v1/write', { headers: { 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'snappy', ...headers }, body: new Uint8Array([0]) }),
  OTLP: (headers) => http('POST', '/v1/metrics', { headers, json: { resourceMetrics: [] } }),
  'Loki push': (headers) => http('POST', '/loki/api/v1/push', { headers, json: { streams: [] } }),
  Prometheus: (headers) => http('GET', '/api/v1/query', { headers, query: { query: '1' } }),
  Loki: (headers) => http('GET', '/loki/api/v1/labels', { headers }),
  Tempo: (headers) => http('GET', '/api/search', { headers, query: { limit: 1 } }),
  monitors: (headers) => http('GET', '/api/v1/monitors', { headers }),
  'control plane': (headers) => http('GET', `${CONTROL}/whoami`, { headers }),
  'agent JSON': (headers) => http('GET', '/api/v1/agent/tools', { headers }),
  MCP: (headers) => http('POST', '/mcp', { headers: { Accept: 'application/json, text/event-stream', ...headers }, json: { jsonrpc: '2.0', id: 1, method: 'tools/list' } }),
}

// ───────────────────────── keys, dashboards, proposals ─────────────────────────

let nextDeletion = 0
/**
 * Deletes a key: `{ id, name }`, as the owner. At most one starts every 1.2 s, however many are asked
 * for at once, as `mint` in viz.mjs does: a clean-up shares the tenant with suites that still run.
 */
export async function deleteKey({ id, name }) {
  const at = Math.max(Date.now(), nextDeletion)
  nextDeletion = at + 1_200
  await sleep(at - Date.now())
  return ok(await http('DELETE', `${CONTROL}/keys/${id}`, { key: target().owner, json: { confirmName: name } }), 200, 404)
}

/**
 * Makes a key, without using it, and deletes it at the end. Resolves to the 201's body.
 *
 * A key whose answer says `"kv": "pending"` is refused on and off for a minute or more (CTL-F3), and a
 * test that used one would fail for that reason alone. Such a key is put aside: once the answer to
 * another change says "published", a fresh one is made.
 */
export async function makeKey(name, scopes = ['read'], more = {}) {
  for (let attempt = 1; ; attempt++) {
    const made = ok(await control('POST', '/keys', { json: { name: `ctl ${runId} ${name}`, scopes, ...more } }), 201).json
    onCleanup(`key ${made.key.name}`, () => deleteKey(made.key))
    if (made.kv === 'published') return made
    if (attempt === 3) throw new Error(`three new keys in a row were not published: "kv": ${JSON.stringify(made.kv)}`)
    await eventually('a change to a key to be published', async () => ok(await control('POST', `/keys/${made.key.id}/enable`), 200).json.kv === 'published', { within: 300_000, every: 5_000 })
    await deleteKey(made.key)
  }
}

const ring = new Map()
/** The key of a kind (`key` for a person's or program's, `agent`) with exactly these scopes, made once a file: `{ id, key, name, scopes }`. */
export function keyOf(kind, ...scopes) {
  const name = `${kind} ${scopes.join('+')}`
  if (!ring.has(name)) ring.set(name, makeKey(name, scopes, { kind }).then((m) => ({ id: m.key.id, key: m.secret, name: m.key.name, scopes })))
  return ring.get(name)
}

/** The smallest dashboard a person would write: one stat of one query. */
export const small = (id, title = 'Targets', metadata = {}) => ({
  apiVersion: 'viz.dashboard/v1',
  metadata: { id, title, intent: 'Used by the end-to-end tests of the control plane; safe to delete.', ...metadata },
  queries: { up: { lang: 'promql', expr: 'sum(up)' } },
  panels: { up: { kind: 'stat', title: 'Targets up', description: 'How many targets are up; fewer than usual is bad.', unit: 'count', queries: ['up'] } },
  layout: { kind: 'rows', rows: [{ items: ['up'] }] },
})

/** A dashboard with every kind of panel, variable, layout and option that viz.dashboard/v1 has, a fragment used twice, and text that is hard to carry. */
export const everything = (id) => ({
  apiVersion: 'viz.dashboard/v1',
  metadata: { id, title: 'Everything the schema allows', intent: 'Every kind of panel, variable, option and layout, for the end-to-end tests.', tags: ['e2e', 'every-kind', '0.start:ok_x-y'] },
  time: { from: 'now-6h', to: '2026-12-24T00:00:00.5+02:00', refresh: '1m30s' },
  variables: {
    env: { kind: 'enum', label: 'Environment', description: 'Where it runs.', values: ['prod', 'staging', 'dev'], default: 'prod' },
    region: { kind: 'enum', values: ['iad', 'fra'], multi: true, includeAll: true, default: ['iad', 'fra'] },
    service: { kind: 'query', label: 'Service', description: 'From the metrics.', query: { lang: 'promql', expr: 'label_values(up{env="$env"}, job)' }, default: 'api' },
    route: { kind: 'query', query: { lang: 'promql', expr: 'label_values(up{job="$service"}, route)' }, multi: true, includeAll: true, default: '*' },
    needle: { kind: 'text', label: 'Search', description: 'A substring of a log line.', default: '' },
    step: { kind: 'interval', label: 'Step', description: 'Rate window.', values: ['30s', '5m', '1h30m'], default: '5m' },
  },
  queries: {
    rate: { lang: 'promql', expr: 'sum by (route) (rate(http_requests_total{env="$env",region=~"$region",job="$service",route=~"$route"}[$step]))', legend: '{{route}}' },
    errors: { lang: 'promql', expr: 'sum(rate(http_requests_total{env="${env}",code=~"5.."}[$__rate]))', instant: true },
    spread: { lang: 'promql', expr: 'sum by (le) (rate(http_request_duration_seconds_bucket{env="$env"}[$__rate]))' },
    range: { lang: 'promql', expr: 'max_over_time(up{env="$env"}[$__range])' },
    slow: { lang: 'traceql', expr: '{ resource.service.name = "$service" && duration > 2s } | count() by (name)' },
    lines: { lang: 'logql', expr: 'sum(count_over_time({service_name="$service"} |= "$needle" [$__interval]))' },
  },
  panels: {
    p_line: {
      kind: 'timeseries', title: 'Requests', description: 'Requests per second by route; a drop is bad.', unit: 'req/s', queries: ['rate', 'errors'],
      options: { style: 'area', stack: true, yScale: 'linear', yMin: 0, yMax: 1000, maxSeries: 20, legend: 'table' },
      thresholds: [{ above: 100, level: 'warn', label: 'busy' }, { above: 500, level: 'crit' }],
    },
    p_stat: { kind: 'stat', title: 'Errors', description: 'Errors per second; above 1 is bad.', unit: 'errors/s', queries: ['errors'], options: { reduce: 'max', sparkline: true, decimals: 2 }, thresholds: [{ above: 1, level: 'crit' }] },
    p_table: {
      kind: 'table', title: 'By route', description: 'Rate and errors by route.', unit: 'req/s', queries: ['rate', 'errors'],
      options: { reduce: 'mean', columns: [{ query: 'rate', title: 'Rate', unit: 'req/s' }, { query: 'errors', title: 'Errors', unit: 'errors/s' }], sortBy: 'rate', sortDir: 'desc', limit: 50 },
      thresholds: [{ below: 1, level: 'info', label: 'quiet' }],
    },
    p_heat: { kind: 'heatmap', title: 'Latency', description: 'Spread of durations; a second band is bad.', unit: 's', queries: ['spread'], options: { yScale: 'log', colorScale: 'sqrt', exemplars: true } },
    p_text: { kind: 'text', title: 'Notes', description: 'What to do.', content: '# Runbook\n\nCall the **owner**. `a | b` "quotes" \\ backslash, unicode: ü 漢字 🙂' },
    p_traces: { kind: 'table', title: 'Slow spans', description: 'Spans over 2 s by name; any is bad.', queries: ['slow'] },
    p_logs: { kind: 'timeseries', title: 'Log lines', description: 'Matching lines per interval.', unit: 'count', queries: ['lines'], options: { style: 'bars', legend: 'hidden' } },
    p_range: { kind: 'timeseries', title: 'Up', description: 'Up over the range; 0 is bad.', unit: 'none', queries: ['range'], options: { style: 'line', yScale: 'log', legend: 'list' } },
  },
  fragments: {
    node: {
      description: 'CPU of one node; use it once per node.',
      params: { node: { description: 'Its name.', default: 'n1' }, mode: { description: 'CPU mode.' } },
      queries: { cpu: { lang: 'promql', expr: 'sum(rate(node_cpu_seconds_total{node="$node",mode="$mode"}[$__rate]))' } },
      panels: { cpu: { kind: 'timeseries', title: 'CPU of $node', description: 'Cores used; near the limit is bad.', unit: 'cores', queries: ['cpu'] } },
      layout: { kind: 'rows', rows: [{ items: ['cpu'] }] },
    },
  },
  layout: {
    kind: 'rows',
    rows: [
      { title: 'Now', height: 120, items: [{ panel: 'p_stat', span: 4 }, { panel: 'p_line', span: 8 }] },
      { title: 'Detail', items: ['p_table', { kind: 'grid', columns: 24, items: [{ panel: 'p_heat', x: 0, y: 0, w: 12, h: 8 }, { panel: 'p_text', x: 12, y: 0, w: 12, h: 8 }] }] },
      { items: [{ kind: 'rows', rows: [{ items: ['p_traces', 'p_logs', 'p_range'] }] }, { fragment: 'node', as: 'n_one', with: { node: 'n1', mode: 'user' }, span: 6 }] },
      { title: 'Second node', items: [{ fragment: 'node', as: 'n_two', with: { node: '$service', mode: 'system' } }] },
    ],
  },
})

/** One RFC 6902 operation that renames a dashboard. */
export const titled = (value) => [{ op: 'replace', path: '/metadata/title', value }]

/**
 * Makes a dashboard and deletes it at the end. A deleted dashboard holds its id, and its place in the
 * tenant's count of 2,000, for 30 days, so a suite makes few and shares them. Resolves to
 * `{ id, revision, number }`.
 */
export async function makeDashboard(name, { spec = small(`${name}_${runId}`), ...rest } = {}) {
  const id = spec.metadata.id
  const made = ok(await control('POST', '/dashboards', { json: { spec, ...rest } }), 201).json
  onCleanup(`dashboard ${id}`, async () => ok(await http('DELETE', `${CONTROL}/dashboards/${id}`, { key: target().owner }), 200, 404))
  return { id, revision: made.revision, number: made.number }
}

/** The dashboard as it is now: `{ revision, number, spec, dashboard }`. */
export const current = async (id) => ok(await control('GET', `/dashboards/${id}`), 200).json

/** Registers a proposal to be declined at the end if it is still open then. */
export function closeAtEnd(id) {
  onCleanup(`proposal ${id}`, async () => ok(await http('POST', `${CONTROL}/proposals/${id}/decline`, { key: target().owner, json: { reason: 'The end-to-end test that made it is over.' } }), 200, 404, 409))
  return id
}

/** Proposes a change to a dashboard with `key`, against its current revision; closed at the end. Resolves to the 202's body. */
export async function propose(key, dashboard, ops, more = {}) {
  const { revision } = await current(dashboard)
  const body = { baseRevision: revision, message: `asked by ${runId}`, ...(Array.isArray(ops) ? { ops } : ops), ...more }
  const { proposal, ...rest } = ok(await control('POST', `/dashboards/${dashboard}/proposals`, { key, json: body }), 202).json
  closeAtEnd(proposal.id)
  return { proposal, ...rest }
}

/** The audit entries of one target, newest first. */
export const auditOf = async (targetId, more = {}) => ok(await control('GET', '/audit', { query: { targetId, limit: 200, ...more } }), 200).json.items
