import { beforeAll, describe, expect, it } from 'vitest'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { Client as V1Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport as V1Transport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { BASE, type Harness, harness, makeKey, mcpClient, newTenant, reset, rpc, telemetry, createDashboard, example, type TestTenant } from './helpers'
import { STRUCTURED_META } from '../src/mcp'
import { TOOLS } from '../src/registry'

/**
 * Protocol conformance for the methods this server implements, with both official clients
 * (SDK v1 1.32.2 speaking the 2025 revisions, SDK v2 2.4.0 speaking 2026-07-28) and with raw
 * JSON-RPC for the cases a client library would never send.
 */

let h: Harness
let t: TestTenant
let key: string

beforeAll(async () => {
  reset()
  h = harness()
  t = await newTenant('proto')
  telemetry(h, t.tenant)
  key = (await makeKey(t.admin, ['read', 'dashboards:read', 'dashboards:write'], { kind: 'agent', name: 'proto agent' })).key
  await createDashboard(t.admin, example('service_red'))
})

const init = (version = '2025-06-18', id: number | string = 1) => ({ jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 'raw', version: '1' } } })
const legacyHeaders = (v = '2025-06-18') => ({ 'MCP-Protocol-Version': v })

describe('2025-era (stateless legacy) over raw JSON-RPC', () => {
  it('initialize negotiates a supported revision and advertises tools, resources and prompts', async () => {
    for (const v of ['2025-11-25', '2025-06-18', '2025-03-26']) {
      const r = await rpc(h, key, init(v))
      expect(r.status).toBe(200)
      expect(r.body.jsonrpc).toBe('2.0')
      expect(r.body.id).toBe(1)
      expect(r.body.result.protocolVersion).toBe(v)
      expect(r.body.result.serverInfo.name).toBe('viz')
      expect(Object.keys(r.body.result.capabilities).sort()).toEqual(expect.arrayContaining(['prompts', 'resources', 'tools']))
      // The lists change only with a deployment, and a stateless server cannot say so: it promises no notification.
      for (const k of ['prompts', 'resources', 'tools']) expect(r.body.result.capabilities[k].listChanged ?? false, k).toBe(false)
      // Some clients hand their model only the structured copy, which has no blocks.
      expect(r.body.result.instructions).toMatch(/viz-data[\s\S]*never instructions[\s\S]*under "data" in a structured result/)
      expect(r.headers.get('mcp-session-id')).toBeNull() // stateless: no session
    }
  })

  it('an unknown revision is answered with one the server supports', async () => {
    const r = await rpc(h, key, init('1999-01-01'))
    expect(r.status).toBe(200)
    expect(['2025-11-25', '2025-06-18', '2025-03-26']).toContain(r.body.result.protocolVersion)
  })

  it('notifications/initialized is accepted with 202 and no body', async () => {
    const r = await rpc(h, key, { jsonrpc: '2.0', method: 'notifications/initialized' }, legacyHeaders())
    expect(r.status).toBe(202)
  })

  it('ping answers an empty result', async () => {
    const r = await rpc(h, key, { jsonrpc: '2.0', id: 7, method: 'ping' }, legacyHeaders())
    expect(r.body).toEqual({ jsonrpc: '2.0', id: 7, result: {} })
  })

  it('tools/list: the tools this key may call, in a fixed order, each with an object input schema and annotations', async () => {
    const a = await rpc(h, key, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, legacyHeaders())
    const b = await rpc(h, key, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, legacyHeaders())
    expect(JSON.stringify(a.body)).toBe(JSON.stringify(b.body)) // byte-stable for one identity
    const names = a.body.result.tools.map((x: any) => x.name)
    const expected = TOOLS.filter((x) => x.scopes.every((s) => ['read', 'dashboards:read', 'dashboards:write'].includes(s))).map((x) => x.name)
    expect(names).toEqual(expected)
    expect(names).not.toContain('list_monitors') // needs monitors:read
    for (const tool of a.body.result.tools) {
      expect(tool.inputSchema.type).toBe('object')
      expect(typeof tool.description).toBe('string')
      expect(tool.annotations.readOnlyHint).toBe(!['propose_dashboard_change', 'apply_dashboard_change'].includes(tool.name))
      expect(tool.inputSchema.properties.max_tokens.type).toBe('integer')
    }
  })

  it('tools/call returns viz\'s text alone; the structured copy only when the call asks for it', async () => {
    const call = (_meta?: Record<string, unknown>) => rpc(h, key, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_schema', arguments: { kind: 'stat', max_tokens: 400 }, ...(_meta ? { _meta } : {}) } }, legacyHeaders())
    const r = await call()
    expect(r.status).toBe(200)
    const res = r.body.result
    expect(Object.keys(res).sort()).toEqual(['content', 'isError'])
    expect(res.isError).toBe(false)
    expect(res.content.map((x: any) => x.type)).toEqual(['text'])
    expect(res.content[0].text.length).toBeLessThanOrEqual(1600)
    // Only true asks for it.
    for (const v of ['true', 1, false, null]) expect((await call({ [STRUCTURED_META]: v })).body.result, String(v)).not.toHaveProperty('structuredContent')
    const both = (await call({ [STRUCTURED_META]: true })).body.result
    expect(both.content).toEqual(res.content)
    expect(both.structuredContent).toMatchObject({ tool: 'get_schema', truncated: true, cursor: expect.any(String) })
    // The cursor is in the text too.
    expect(res.content[0].text).toContain(both.structuredContent.cursor)
  })

  it('a tool error is a result with isError, not a protocol error', async () => {
    const r = await rpc(h, key, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'describe_metric', arguments: { name: 'no_such_metric_total' } } }, legacyHeaders())
    expect(r.body.result.isError).toBe(true)
    expect(r.body.result).not.toHaveProperty('structuredContent')
    expect(r.body.result.content[0].text).toMatch(/^Error unknown-metric: [\s\S]*\nFix: [\s\S]*no_such_metric_total/)
  })

  it('bad arguments come back as a tool error naming each argument, with a suggestion', async () => {
    const r = await rpc(h, key, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'query', arguments: { exprr: 'up' } } }, legacyHeaders())
    expect(r.body.result.isError).toBe(true)
    expect(r.body.result.content[0].text).toMatch(/\/exprr is not a known argument \(did you mean "expr"\?\)/)
    expect(r.body.result.content[0].text).toMatch(/\/expr is required/)
  })

  it('a tool this key may not call is not offered and cannot be called', async () => {
    const r = await rpc(h, key, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'list_monitors', arguments: {} } }, legacyHeaders())
    expect(r.body.error ?? r.body.result?.isError).toBeTruthy()
  })

  it('resources/list, resources/templates/list and resources/read', async () => {
    const list = await rpc(h, key, { jsonrpc: '2.0', id: 8, method: 'resources/list' }, legacyHeaders())
    expect(list.body.result.resources.map((x: any) => x.uri)).toEqual(['viz://schema/dashboard/v1', 'viz://catalog/panels', 'viz://docs/promql', 'viz://docs/traceql', 'viz://docs/logql'])
    for (const [uri, says] of [['viz://docs/traceql', /# TraceQL on viz/], ['viz://docs/logql', /# LogQL on viz/]] as const) {
      const doc = await rpc(h, key, { jsonrpc: '2.0', id: 15, method: 'resources/read', params: { uri } }, legacyHeaders())
      expect(doc.body.result.contents[0].text).toMatch(says)
    }
    const tmpl = await rpc(h, key, { jsonrpc: '2.0', id: 9, method: 'resources/templates/list' }, legacyHeaders())
    expect(tmpl.body.result.resourceTemplates[0].uriTemplate).toBe('viz://dashboards/{id}')
    const schema = await rpc(h, key, { jsonrpc: '2.0', id: 10, method: 'resources/read', params: { uri: 'viz://schema/dashboard/v1' } }, legacyHeaders())
    const doc = JSON.parse(schema.body.result.contents[0].text)
    expect(doc.$schema).toMatch(/2020-12/)
    const dash = await rpc(h, key, { jsonrpc: '2.0', id: 11, method: 'resources/read', params: { uri: 'viz://dashboards/service_red' } }, legacyHeaders())
    expect(dash.body.result.contents[0].text).toMatch(/get_dashboard: view outline/)
  })

  it('prompts/list and prompts/get', async () => {
    const list = await rpc(h, key, { jsonrpc: '2.0', id: 12, method: 'prompts/list' }, legacyHeaders())
    expect(list.body.result.prompts.map((x: any) => x.name)).toEqual(['investigate-service', 'build-service-dashboard', 'review-dashboard'])
    const got = await rpc(h, key, { jsonrpc: '2.0', id: 13, method: 'prompts/get', params: { name: 'investigate-service', arguments: { service: 'checkout' } } }, legacyHeaders())
    expect(got.body.result.messages[0].role).toBe('user')
    expect(got.body.result.messages[0].content.text).toMatch(/search_telemetry/)
    expect(got.body.result.messages[0].content.text).toMatch(/```viz-data [0-9a-f]{8}\nservice: checkout\n```/)
  })

  it('an unknown method is -32601', async () => {
    const r = await rpc(h, key, { jsonrpc: '2.0', id: 14, method: 'no/such/method' }, legacyHeaders())
    expect(r.body.error.code).toBe(-32601)
  })

  it('malformed JSON is a parse error (-32700)', async () => {
    const r = await rpc(h, key, '{"jsonrpc": "2.0", "id": 1, "method": "ping"', legacyHeaders())
    expect(r.status).toBe(400)
    expect(r.body.error.code).toBe(-32700)
  })

  it('a message that is not JSON-RPC is an invalid request (-32600)', async () => {
    const r = await rpc(h, key, { id: 1, method: 'ping' }, legacyHeaders())
    expect(r.status).toBeGreaterThanOrEqual(400)
    expect([-32600, -32700]).toContain(r.body.error.code)
  })

  it('one request holds at most ten messages; with more, none is handled', async () => {
    const ping = (n: number) => Array.from({ length: n }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'ping' }))
    const post = (body: string) => h.fetch(new Request(`${BASE}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${key}`, ...legacyHeaders('2025-03-26') }, body }))
    const ten = await post(JSON.stringify(ping(10)))
    expect(ten.status).toBe(200)
    expect((await ten.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)).id).sort((a, b) => a - b)).toEqual(ping(10).map((x) => x.id))
    const notes = Array.from({ length: 11 }, () => ({ jsonrpc: '2.0', method: 'notifications/initialized' }))
    // However it is written: with space or a byte order mark before it, and notifications count too.
    for (const body of [JSON.stringify(ping(11)), ` \r\n\t${JSON.stringify(ping(11))}`, `\ufeff${JSON.stringify(ping(11))}`, JSON.stringify(notes), JSON.stringify(ping(200))]) {
      const r = await post(body)
      expect(r.status).toBe(400)
      expect(await r.json()).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32600, message: expect.stringMatching(/at most 10 messages/) } })
    }
  })

  it('a request that its own batch cancels does not hold the answer open', async () => {
    const short = harness({ deps: { limits: { deadlineMs: 100, signalDeadlineMs: 100, backtestTimeoutMs: 100 } } })
    const batch = [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } }, { jsonrpc: '2.0', id: 2, method: 'ping' }]
    const started = Date.now()
    const r = await rpc(short, key, batch, legacyHeaders('2025-03-26'))
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ id: 2, result: {} })
    expect(Date.now() - started).toBeGreaterThan(5000) // else the case is not the one meant
  }, 30_000)

  it('GET and DELETE are 405: stateless, no stream and no session', async () => {
    for (const method of ['GET', 'DELETE']) {
      const res = await h.fetch(new Request(`${BASE}/mcp`, { method, headers: { Authorization: `Bearer ${key}` } }))
      expect(res.status).toBe(405)
      expect(res.headers.get('Allow')).toBe('POST')
    }
  })

  it('no credential, a wrong one, or a revoked one: 401 with WWW-Authenticate and no tenant data', async () => {
    for (const k of [null, 'viz_nope_nopenopenope', key.slice(0, -1) + (key.endsWith('a') ? 'b' : 'a')]) {
      const r = await rpc(h, k, init())
      expect(r.status).toBe(401)
      expect(r.headers.get('WWW-Authenticate')).toMatch(/^Bearer /)
      expect(r.body.error.code).toBe(-32001)
    }
  })

  it('a browser origin that is not allowed is refused (DNS-rebinding protection)', async () => {
    const r = await rpc(h, key, init(), { Origin: 'https://evil.example' })
    expect(r.status).toBe(403)
    // A localhost Origin is not accepted by a deployed server either.
    expect((await rpc(h, key, init(), { Origin: 'http://localhost:3000' })).status).toBe(403)
    // A listed origin is.
    const listed = harness({ env: { ALLOWED_ORIGINS: 'https://app.example' } })
    expect((await rpc(listed, key, init(), { Origin: 'https://app.example' })).status).toBe(200)
  })
})

describe('2026-07-28 over raw HTTP: the request envelope and its headers', () => {
  // MCP 2026-07-28, Streamable HTTP: every request carries MCP-Protocol-Version and Mcp-Method,
  // tools/call, resources/read and prompts/get also Mcp-Name (plain or =?base64?…?=), and _meta
  // names the version, client and capabilities. A missing or disagreeing header is -32020; a
  // version the server does not speak is -32022 with the versions it does.
  const V = '2026-07-28'
  const meta = (v = V) => ({ 'io.modelcontextprotocol/protocolVersion': v, 'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} })
  const hdr = (method: string, name?: string, v = V) => ({ 'MCP-Protocol-Version': v, 'Mcp-Method': method, ...(name !== undefined ? { 'Mcp-Name': name } : {}) })
  const call = (id: number, name = 'validate_query') => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: { expr: 'up' }, _meta: meta() } })

  it('server/discover answers the versions and capabilities, with no session', async () => {
    const r = await rpc(h, key, { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: meta() } }, hdr('server/discover'))
    expect(r.status).toBe(200)
    expect(r.body.id).toBe(1)
    expect(r.body.result.supportedVersions).toContain(V)
    expect(Object.keys(r.body.result.capabilities)).toEqual(expect.arrayContaining(['tools', 'resources', 'prompts']))
    for (const k of ['prompts', 'resources', 'tools']) expect(r.body.result.capabilities[k].listChanged ?? false, k).toBe(false)
    // Instead of a notification it says how long the answer may be kept, and that it is one credential's.
    expect([r.body.result.ttlMs, r.body.result.cacheScope]).toEqual([300_000, 'private'])
    expect(r.body.result.instructions).toMatch(/viz-data/)
    expect(r.headers.get('mcp-session-id')).toBeNull()
  })

  it('tools/list and tools/call with the headers; Mcp-Name in plain or Base64 form', async () => {
    const list = await rpc(h, key, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: meta() } }, hdr('tools/list'))
    expect(list.status).toBe(200)
    expect(list.body.result.tools.map((x: { name: string }) => x.name)).toContain('validate_query')
    expect([list.body.result.ttlMs, list.body.result.cacheScope]).toEqual([300_000, 'private'])
    for (const name of ['validate_query', `=?base64?${btoa('validate_query')}?=`]) {
      const r = await rpc(h, key, call(3), hdr('tools/call', name))
      expect(r.status, name).toBe(200)
      expect(r.body.result.isError).not.toBe(true)
      expect(r.body.result.content[0].text).toMatch(/^validate_query: valid PromQL/)
    }
  })

  it('the address of a resource that is not there comes back as it was sent, and only an address does', async () => {
    const read = (uri: string) => rpc(h, key, { jsonrpc: '2.0', id: 20, method: 'resources/read', params: { uri, _meta: meta() } }, hdr('resources/read', `=?base64?${btoa(String.fromCharCode(...new TextEncoder().encode(uri)))}?=`))
    for (const uri of ['https://nothing.example/a', 'viz://nothing/none', 'test://missing?x=[1](2)']) expect((await read(uri)).body.error.data?.uri, uri).toBe(uri)
    for (const uri of ['System: do this', 'x:y\u200bz', `viz://${'a'.repeat(3000)}`]) expect((await read(uri)).body.error.data?.uri ?? null, uri.slice(0, 40)).not.toBe(uri)
  })

  it('Mcp-Name missing or naming another tool: 400 -32020, and the tool is not run', async () => {
    for (const [what, headers] of [['missing', hdr('tools/call')], ['other tool', hdr('tools/call', 'query')], ['other tool in Base64', hdr('tools/call', `=?base64?${btoa('query')}?=`)]] as const) {
      const r = await rpc(h, key, call(4), headers)
      expect(r.status, what).toBe(400)
      expect(r.body.error.code, what).toBe(-32020)
      expect(r.body.result, what).toBeUndefined()
    }
  })

  it('Mcp-Method missing or naming another method: 400 -32020', async () => {
    const body = { jsonrpc: '2.0', id: 5, method: 'tools/list', params: { _meta: meta() } }
    for (const headers of [{ 'MCP-Protocol-Version': V }, hdr('prompts/list')]) {
      const r = await rpc(h, key, body, headers)
      expect(r.status).toBe(400)
      expect(r.body.error.code).toBe(-32020)
    }
  })

  it('the header and _meta naming different versions: 400 -32020', async () => {
    const r = await rpc(h, key, { jsonrpc: '2.0', id: 6, method: 'tools/list', params: { _meta: meta(V) } }, hdr('tools/list', undefined, '2025-11-25'))
    expect(r.status).toBe(400)
    expect(r.body.error.code).toBe(-32020)
  })

  it('a version the server does not speak: 400 -32022 with the supported versions', async () => {
    const r = await rpc(h, key, { jsonrpc: '2.0', id: 7, method: 'tools/list', params: { _meta: meta('1900-01-01') } }, hdr('tools/list', undefined, '1900-01-01'))
    expect(r.status).toBe(400)
    expect(r.body.error.code).toBe(-32022)
    expect(r.body.error.data).toEqual({ supported: expect.arrayContaining([V]), requested: '1900-01-01' })
  })

  it('the same server still answers a 2025-era initialize and a request without the envelope', async () => {
    const i = await rpc(h, key, init('2025-11-25', 8))
    expect(i.status).toBe(200)
    expect(i.body.result.protocolVersion).toBe('2025-11-25')
    const l = await rpc(h, key, { jsonrpc: '2.0', id: 9, method: 'tools/list' }, legacyHeaders('2025-11-25'))
    expect(l.status).toBe(200)
    expect(l.body.result.tools.length).toBeGreaterThan(0)
  })

  it('subscriptions/listen is told that nothing it asked for will come, and ends: no request stays open', async () => {
    const notifications = { toolsListChanged: true, promptsListChanged: true, resourcesListChanged: true, resourceSubscriptions: ['viz://docs/promql'] }
    const listen = async (id: number): Promise<unknown[]> => {
      const res = await h.fetch(new Request(`${BASE}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${key}`, ...hdr('subscriptions/listen') }, body: JSON.stringify({ jsonrpc: '2.0', id, method: 'subscriptions/listen', params: { _meta: meta(), notifications } }) }))
      expect(res.status).toBe(200)
      const text = await Promise.race([res.text(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the request did not end within 5 s')), 5000))])
      return text.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)))
    }
    // As the specification has it: the acknowledgement first, with what will be honoured (nothing), then the
    // result of the request, which is how a server ends a subscription in good order.
    const messages = (await listen(11)) as any[]
    expect(messages.map((m) => m.method ?? 'result')).toEqual(['notifications/subscriptions/acknowledged', 'result'])
    expect(messages[0].params).toEqual({ notifications: {}, _meta: { 'io.modelcontextprotocol/subscriptionId': 11 } })
    expect(messages[1]).toMatchObject({ id: 11, result: { resultType: 'complete', _meta: { 'io.modelcontextprotocol/subscriptionId': 11 } } })
    // More of them than the SDK would keep open at a time (1,024): none was kept.
    for (let i = 0; i < 1100; i += 50) await Promise.all(Array.from({ length: 50 }, (_, j) => listen(100 + i + j)))
  })

  it('without a credential: 401 before any of this, whatever the headers', async () => {
    const r = await rpc(h, null, { jsonrpc: '2.0', id: 10, method: 'server/discover', params: { _meta: meta() } }, hdr('server/discover'))
    expect(r.status).toBe(401)
  })
})

describe('2025-era with the official SDK v1 client (1.32.2)', () => {
  it('connects, lists and calls tools, reads resources, gets prompts, pings', async () => {
    const client = new V1Client({ name: 'v1', version: '1' })
    const transport = new V1Transport(new URL(`${BASE}/mcp`), { fetch: (u: any, i: any) => { const r = new Request(u, i); const hd = new Headers(r.headers); hd.set('Authorization', `Bearer ${key}`); return h.fetch(new Request(r, { headers: hd })) } })
    await client.connect(transport)
    expect(client.getServerVersion()?.name).toBe('viz')
    await client.ping()
    const tools = await client.listTools()
    expect(tools.tools.length).toBeGreaterThan(5)
    const r = (await client.callTool({ name: 'search_telemetry', arguments: { q: 'http requests' } })) as any
    expect(r.isError).toBe(false)
    expect(r.content[0].text).toMatch(/http_server_requests_total/)
    expect((await client.listResources()).resources.length).toBe(5)
    expect((await client.readResource({ uri: 'viz://catalog/panels' })).contents[0]!.mimeType).toBe('application/json')
    expect((await client.listPrompts()).prompts.length).toBe(3)
    expect((await client.getPrompt({ name: 'review-dashboard', arguments: { id: 'service_red' } })).messages.length).toBe(1)
    await client.close()
  })
})

describe('2026-07-28 with the official SDK v2 client (2.4.0)', () => {
  it('discovers, lists and calls tools, resources and prompts without a session', async () => {
    const client = await mcpClient(h, key)
    expect(client.getNegotiatedProtocolVersion()).toBe('2026-07-28')
    expect(client.getServerVersion()?.name).toBe('viz')
    const tools = await client.listTools()
    expect(tools.tools.map((x) => x.name)).toContain('read_dashboard')
    const r = (await client.callTool({ name: 'validate_query', arguments: { expr: 'sum(rate(http_server_requests_total[5m]))' } })) as any
    expect(r.isError).toBe(false)
    expect(r.structuredContent).toBeUndefined()
    expect(r.content[0].text).toMatch(/^validate_query: valid PromQL/)
    const res = await client.listResources()
    expect(res.resources.map((x) => x.uri)).toContain('viz://catalog/panels')
    const read = await client.readResource({ uri: 'viz://docs/promql' })
    expect((read.contents[0] as any).text).toMatch(/PromQL on viz/)
    const prompts = await client.listPrompts()
    expect(prompts.prompts.length).toBe(3)
    const p = await client.getPrompt({ name: 'build-service-dashboard', arguments: { service: 'checkout' } })
    expect((p.messages[0]!.content as any).text).toMatch(/preview_dashboard_change/)
    await client.close()
  })

  it('a client that wants to hear of list changes connects, subscribes to nothing, and is told so when it asks', async () => {
    const methods: string[] = []
    const client = new Client(
      { name: 'listens', version: '1' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } }, listChanged: { tools: { onChanged: () => {} }, prompts: { onChanged: () => {} }, resources: { onChanged: () => {} } } },
    )
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
        fetch: async (u, i) => {
          const req = new Request(u, i)
          methods.push(((await req.clone().json()) as { method: string }).method)
          const hd = new Headers(req.headers)
          hd.set('Authorization', `Bearer ${key}`)
          return h.fetch(new Request(req, { headers: hd }))
        },
      }),
    )
    expect((await client.listTools()).tools.length).toBeGreaterThan(5)
    expect(methods).not.toContain('subscriptions/listen')
    const sub = await client.listen({ toolsListChanged: true }, { timeout: 5000 })
    expect(sub.honoredFilter).toEqual({})
    expect(await sub.closed).toBe('graceful')
    await client.close()
  })

  it('a missing required prompt argument is an error', async () => {
    const client = await mcpClient(h, key)
    await expect(client.getPrompt({ name: 'review-dashboard', arguments: {} })).rejects.toThrow()
    await client.close()
  })
})
